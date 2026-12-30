#!/usr/bin/env python3
"""
Extract transparent PNG AR sprites for unit cards in data/cards.json
and save to assets/ar_sprites/sprite_{tag_id}.png.

Supports:
- Single-model shadow-lift + hole-fill mode (`--model isnet-anime` or `birefnet-general`)
- Dual-Model Union + Soft Edge Recovery mode (`--dual-union`):
  1. Runs BOTH `birefnet-general` and `isnet-anime` with `only_mask=True` on the
     shadow-lifted (`gamma=0.65`) copy and computes `fused = np.maximum(mask_birefnet, mask_isnet)`.
  2. Smooth soft-edge remap: <=35 -> 0, >=145 -> 255, linear in between.
  3. Small dilation (3x3 ellipse, 1 iter) + closing (7x7 ellipse) + `binary_fill_holes`.
  4. Keeps main character contour + any disconnected foreground parts > 0.2% of image area.
  5. Subtle 1px Gaussian feather ONLY on outer boundary; interior stays 100% opaque (255).
  6. Applies final mask back to ORIGINAL unmodified RGB card artwork.
"""
import argparse
import json
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageEnhance
from scipy.ndimage import binary_fill_holes

ROOT = Path(__file__).resolve().parent.parent
CARDS_JSON = ROOT / "data" / "cards.json"
SPRITES_DIR = ROOT / "assets" / "ar_sprites"
SPRITE_MAX_DIM = 1024


def make_shadow_lifted_copy(rgb_img: Image.Image, gamma: float = 0.65, contrast: float = 1.12) -> Image.Image:
    """Create a temporary gamma-brightened + slight contrast-boosted copy ONLY for mask prediction."""
    arr = np.asarray(rgb_img, dtype=np.float32) / 255.0
    lifted = np.power(np.clip(arr, 0.0, 1.0), gamma)
    lifted_u8 = np.clip(lifted * 255.0, 0, 255).astype(np.uint8)
    pil_lifted = Image.fromarray(lifted_u8, mode="RGB")
    pil_lifted = ImageEnhance.Contrast(pil_lifted).enhance(contrast)
    return pil_lifted


def clean_foreground_mask(raw_alpha: np.ndarray) -> np.ndarray:
    """Standard single-model mask cleanup with 7x7 closing + internal hole filling."""
    h, w = raw_alpha.shape[:2]
    frame_area = h * w

    fg = (raw_alpha >= 96).astype(np.uint8)
    close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, close_kernel)
    fg = binary_fill_holes(fg > 0).astype(np.uint8)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if num_labels > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        max_area = int(areas.max())
        min_keep = min(max(int(max_area * 0.008), 150), int(frame_area * 0.004))
        kept = np.zeros_like(fg)
        for lbl in range(1, num_labels):
            if stats[lbl, cv2.CC_STAT_AREA] >= min_keep:
                kept[labels == lbl] = 1
        fg = binary_fill_holes(kept > 0).astype(np.uint8)

    erode_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    core = cv2.erode(fg, erode_kernel, iterations=1)
    edge_band = (fg == 1) & (core == 0)

    final_alpha = np.zeros((h, w), dtype=np.uint8)
    final_alpha[core == 1] = 255
    feathered = cv2.GaussianBlur(fg.astype(np.float32) * 255.0, (3, 3), 0).astype(np.uint8)
    final_alpha[edge_band] = np.maximum(raw_alpha[edge_band], feathered[edge_band])
    return final_alpha


def clean_dual_union_mask(fused_alpha: np.ndarray) -> np.ndarray:
    """
    Dual-Model Union + Soft Edge Recovery cleanup:
    1. Smooth remap: <=35 -> 0, >=145 -> 255, linear in between.
    2. 3x3 ellipse dilation (1 iter) + 7x7 ellipse closing + binary_fill_holes.
    3. Keep main contour + any foreground components > 0.2% of image area.
    4. Subtle 1px Gaussian feather ONLY on outer boundary; interior stays 100% opaque.
    """
    h, w = fused_alpha.shape[:2]
    frame_area = h * w

    # 1. Soft edge recovery remap (<=35 -> 0, >=145 -> 255, linear in between)
    f = fused_alpha.astype(np.float32)
    remapped = np.clip((f - 35.0) / (145.0 - 35.0), 0.0, 1.0) * 255.0
    remapped_u8 = remapped.astype(np.uint8)

    # 2. Foreground silhouette from boosted soft mask + 3x3 dilation + 7x7 closing + hole fill
    fg = (remapped_u8 >= 64).astype(np.uint8)
    dilate_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    fg = cv2.dilate(fg, dilate_kernel, iterations=1)

    close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, close_kernel)
    fg = binary_fill_holes(fg > 0).astype(np.uint8)

    # 3. Keep main character contour + any disconnected foreground parts > 0.2% of image area
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if num_labels > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        largest_lbl = int(np.argmax(areas)) + 1
        min_part_area = int(frame_area * 0.002)
        kept = np.zeros_like(fg)
        for lbl in range(1, num_labels):
            if lbl == largest_lbl or stats[lbl, cv2.CC_STAT_AREA] >= min_part_area:
                kept[labels == lbl] = 1
        fg = binary_fill_holes(kept > 0).astype(np.uint8)

    # 4. Subtle 1px Gaussian feather ONLY on outer boundary; interior remains 100% opaque (255)
    erode_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    interior = cv2.erode(fg, erode_kernel, iterations=1)
    outer_rim = (fg == 1) & (interior == 0)

    # Combine binary mask with soft remapped alpha on the rim, then apply subtle 1px feather
    base_alpha = np.zeros((h, w), dtype=np.uint8)
    base_alpha[interior == 1] = 255
    base_alpha[outer_rim] = np.maximum(remapped_u8[outer_rim], 160)

    blurred = cv2.GaussianBlur(base_alpha.astype(np.float32), (3, 3), sigmaX=0.8).astype(np.uint8)

    final_alpha = np.zeros((h, w), dtype=np.uint8)
    final_alpha[interior == 1] = 255
    # Outer 1px ring gets feathered alpha; exterior stays 0 except 1px anti-aliased halo
    outer_halo = cv2.dilate(fg, erode_kernel, iterations=1) - interior
    final_alpha[outer_halo == 1] = blurred[outer_halo == 1]

    return final_alpha


def trim_transparent_with_padding(img: Image.Image, pad: int = 16) -> Image.Image:
    bbox = img.getbbox()
    if not bbox:
        return img
    cropped = img.crop(bbox)
    w, h = cropped.size
    canvas = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
    canvas.paste(cropped, (pad, pad))
    if max(canvas.size) > SPRITE_MAX_DIM:
        scale = SPRITE_MAX_DIM / max(canvas.size)
        canvas = canvas.resize(
            (int(round(canvas.width * scale)), int(round(canvas.height * scale))),
            Image.Resampling.LANCZOS,
        )
    return canvas


def extract_single(src: Path, session, gamma: float, contrast: float) -> tuple[Image.Image, float]:
    from rembg import remove

    with Image.open(src) as orig_im:
        orig_rgb = orig_im.convert("RGB")
        lifted = make_shadow_lifted_copy(orig_rgb, gamma=gamma, contrast=contrast)
        raw_mask_img = remove(lifted, session=session, only_mask=True, post_process_mask=False)
        raw_alpha = np.asarray(raw_mask_img.convert("L"), dtype=np.uint8)

        cleaned_alpha = clean_foreground_mask(raw_alpha)
        coverage_pct = float((cleaned_alpha > 128).mean() * 100.0)
        rgba = np.dstack([np.asarray(orig_rgb, dtype=np.uint8), cleaned_alpha])
        out_img = trim_transparent_with_padding(Image.fromarray(rgba, mode="RGBA"))
    return out_img, coverage_pct


def extract_dual_union(
    src: Path, session_birefnet, session_isnet, gamma: float, contrast: float
) -> tuple[Image.Image, float]:
    from rembg import remove

    with Image.open(src) as orig_im:
        orig_rgb = orig_im.convert("RGB")
        lifted = make_shadow_lifted_copy(orig_rgb, gamma=gamma, contrast=contrast)

        m_biref = np.asarray(
            remove(lifted, session=session_birefnet, only_mask=True, post_process_mask=False).convert("L"),
            dtype=np.uint8,
        )
        m_isnet = np.asarray(
            remove(lifted, session=session_isnet, only_mask=True, post_process_mask=False).convert("L"),
            dtype=np.uint8,
        )
        fused = np.maximum(m_biref, m_isnet)

        cleaned_alpha = clean_dual_union_mask(fused)
        coverage_pct = float((cleaned_alpha > 128).mean() * 100.0)
        rgba = np.dstack([np.asarray(orig_rgb, dtype=np.uint8), cleaned_alpha])
        out_img = trim_transparent_with_padding(Image.fromarray(rgba, mode="RGBA"))
    return out_img, coverage_pct


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract transparent AR unit sprites.")
    parser.add_argument("--model", default="isnet-anime", help="Single rembg model (default: isnet-anime)")
    parser.add_argument("--dual-union", action="store_true", help="Use Dual-Model Union (birefnet-general + isnet-anime) + Soft Edge Recovery")
    parser.add_argument("--gamma", type=float, default=0.65, help="Shadow-lift gamma (default: 0.65)")
    parser.add_argument("--contrast", type=float, default=1.12, help="Contrast boost (default: 1.12)")
    parser.add_argument("--ids", type=int, nargs="*", help="Optional list of tag_ids to process")
    args = parser.parse_args()

    SPRITES_DIR.mkdir(parents=True, exist_ok=True)
    data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    units = [c for c in data["cards"] if c.get("ar_sprite_path")]

    if args.ids:
        wanted = set(args.ids)
        units = [c for c in units if int(c["tag_id"]) in wanted]

    from rembg import new_session

    if args.dual_union:
        print(f"Loading Dual-Model Union (birefnet-general + isnet-anime, gamma={args.gamma}, contrast={args.contrast}) ...")
        session_biref = new_session("birefnet-general")
        session_isnet = new_session("isnet-anime")
    else:
        print(f"Loading rembg model '{args.model}' (gamma={args.gamma}, contrast={args.contrast}) ...")
        session = new_session(args.model)

    results = []
    for idx, card in enumerate(units, 1):
        tag_id = int(card["tag_id"])
        src = ROOT / card["image_path"]
        dst = ROOT / card["ar_sprite_path"]
        dst.parent.mkdir(parents=True, exist_ok=True)

        if not src.exists():
            raise FileNotFoundError(f"Missing source card image: {src}")

        if args.dual_union:
            sprite, coverage_pct = extract_dual_union(src, session_biref, session_isnet, args.gamma, args.contrast)
        else:
            sprite, coverage_pct = extract_single(src, session, args.gamma, args.contrast)

        sprite.save(dst, format="PNG", optimize=True)
        if coverage_pct > 65.0:
            flag = "HIGH (>65% LEAK?)"
        elif coverage_pct < 25.0:
            flag = "LOW (<25%)"
        else:
            flag = "OK"

        results.append((tag_id, card["name_zh"], sprite.width, sprite.height, coverage_pct, flag))
        print(
            f"  [{idx:02d}/{len(units)}] tag_{tag_id} ({card['name_zh']}) -> "
            f"{sprite.width}x{sprite.height} | coverage={coverage_pct:.1f}% [{flag}]",
            flush=True,
        )

    print("\n=== Foreground Opaque Coverage Summary (alpha > 128 on full card) ===")
    print(f"{'Tag ID':<8} {'Card Name':<14} {'Sprite Size':<12} {'Coverage %':>11}  {'Status'}")
    print("-" * 62)
    for tag_id, name, w, h, cov, flag in results:
        print(f"{tag_id:<8} {name:<14} {f'{w}x{h}':<12} {cov:>10.1f}%  {flag}")
    print("-" * 62)


if __name__ == "__main__":
    main()
