#!/usr/bin/env python3
"""
Automated Stage B verification script:
1. Parses every SVG in assets/tags/tag36h11_{id}.svg, rasterizes the exact SVG
   <rect> geometry onto a high-res white canvas, and decodes it using OpenCV's
   real AprilTag detector (cv2.aruco.DICT_APRILTAG_36h11) to confirm 100% exact
   integer ID recovery.
2. Verifies every card in data/cards.json has:
   - valid 4:3 PNG at image_path
   - valid transparent RGBA PNG at ar_sprite_path (for all unit cards)
   - valid tag SVG at assets/tags/tag36h11_{tag_id}.svg
3. Verifies playmat & card back tag SVGs exist (10..15, 20..25, 500, 501).
"""
import json
import xml.etree.ElementTree as ET
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CARDS_JSON = ROOT / "data" / "cards.json"
TAGS_DIR = ROOT / "assets" / "tags"


def rasterize_tag_svg(svg_path: Path, cell_px: int = 30, extra_margin_cells: int = 2) -> np.ndarray:
    tree = ET.parse(svg_path)
    root = tree.getroot()
    total_cells = 10 + extra_margin_cells * 2
    img = np.full((total_cells * cell_px, total_cells * cell_px), 255, dtype=np.uint8)

    for elem in root.iter():
        if elem.tag.endswith("rect"):
            fill = (elem.attrib.get("fill") or "").strip().lower()
            if fill in ("#000", "#000000", "black"):
                x = int(float(elem.attrib["x"])) + extra_margin_cells
                y = int(float(elem.attrib["y"])) + extra_margin_cells
                w = int(float(elem.attrib["width"]))
                h = int(float(elem.attrib["height"]))
                img[y * cell_px : (y + h) * cell_px, x * cell_px : (x + w) * cell_px] = 0
    return img


def main() -> None:
    data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    alloc = data["meta"]["tag_allocation"]

    expected_ids = sorted(
        set(alloc["playmat_side_a"])
        | set(alloc["playmat_side_b"])
        | {alloc["energy_front"], alloc["main_card_back"], alloc["energy_card_back"]}
        | {int(c["tag_id"]) for c in data["cards"]}
    )

    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
    detector = cv2.aruco.ArucoDetector(dictionary, cv2.aruco.DetectorParameters())

    errors = []

    # 1. Verify all 49 AprilTag SVGs decode to exact integer ID
    decoded_ok = 0
    for tag_id in expected_ids:
        svg_path = TAGS_DIR / f"tag36h11_{tag_id}.svg"
        if not svg_path.exists():
            errors.append(f"Missing tag SVG: {svg_path}")
            continue
        img = rasterize_tag_svg(svg_path)
        corners, ids, _ = detector.detectMarkers(img)
        decoded_ids = [] if ids is None else [int(v) for v in np.asarray(ids).flatten()]
        if decoded_ids != [tag_id]:
            errors.append(f"Tag {tag_id} failed decode: got {decoded_ids}")
        else:
            decoded_ok += 1

    print(f"[Tags] Verified {decoded_ok}/{len(expected_ids)} tag36h11 SVGs via OpenCV ArucoDetector.")

    # 2. Verify all 35 card images & 24 AR sprites
    cards_ok = 0
    sprites_ok = 0
    expected_sprites = sum(1 for c in data["cards"] if c.get("ar_sprite_path"))

    for card in data["cards"]:
        tag_id = card["tag_id"]
        img_path = ROOT / card["image_path"]
        if not img_path.exists():
            errors.append(f"Missing card image: {img_path}")
        else:
            with Image.open(img_path) as im:
                ratio = im.width / im.height
                if im.format != "PNG":
                    errors.append(f"Card {tag_id} is not PNG (format={im.format})")
                elif abs(ratio - 4 / 3) > 0.01:
                    errors.append(f"Card {tag_id} is not 4:3 ({im.width}x{im.height})")
                else:
                    cards_ok += 1

        if card.get("ar_sprite_path"):
            sp_path = ROOT / card["ar_sprite_path"]
            if not sp_path.exists():
                errors.append(f"Missing AR sprite: {sp_path}")
            else:
                with Image.open(sp_path) as sp:
                    if sp.format != "PNG" or sp.mode != "RGBA":
                        errors.append(f"Sprite {tag_id} is not RGBA PNG ({sp.format}, {sp.mode})")
                    else:
                        alpha = np.array(sp)[:, :, 3]
                        if alpha.min() == 255:
                            errors.append(f"Sprite {tag_id} has no transparent pixels")
                        else:
                            sprites_ok += 1

    print(f"[Cards] Verified {cards_ok}/{len(data['cards'])} card artworks (true 4:3 PNG).")
    print(f"[AR Sprites] Verified {sprites_ok}/{expected_sprites} transparent RGBA PNG sprites.")

    # 3. Verify print tools exist
    for rel in ("tools/print_cards.html", "tools/print_playmat.html", "tools/serve.py", "tools/art_review.html"):
        if not (ROOT / rel).exists():
            errors.append(f"Missing tool file: {rel}")

    if errors:
        print("\nVERIFICATION FAILED:")
        for e in errors:
            print(f"  - {e}")
        raise SystemExit(1)

    print("\nALL STAGE B CHECKS PASSED (100% exact tag36h11 decode, 0 broken paths).")


if __name__ == "__main__":
    main()
