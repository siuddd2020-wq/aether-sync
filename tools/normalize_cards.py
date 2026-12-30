#!/usr/bin/env python3
"""
Normalize all 35 card artworks in assets/cards/ to true 4:3 PNG files
matching every image_path in data/cards.json (tag_id 100..134).
"""
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CARDS_JSON = ROOT / "data" / "cards.json"
CARDS_DIR = ROOT / "assets" / "cards"
TARGET_RATIO = 4.0 / 3.0
MAX_WIDTH = 1600  # High-res for 300+ DPI at 55x38mm (~650px needed), keeps file size reasonable


def crop_to_4_3(img: Image.Image) -> Image.Image:
    w, h = img.size
    ratio = w / h
    if abs(ratio - TARGET_RATIO) < 0.005:
        return img
    if ratio > TARGET_RATIO:
        new_w = int(round(h * TARGET_RATIO))
        left = (w - new_w) // 2
        return img.crop((left, 0, left + new_w, h))
    else:
        new_h = int(round(w / TARGET_RATIO))
        top = (h - new_h) // 2
        return img.crop((0, top, w, top + new_h))


def main() -> None:
    data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    cards = data["cards"]
    print(f"Checking {len(cards)} cards from {CARDS_JSON} ...")

    missing = []
    normalized = 0

    for card in cards:
        tag_id = card["tag_id"]
        rel_path = card["image_path"]
        target_path = ROOT / rel_path

        # Find source file (.png, .jpg, .jpeg, .webp)
        src_path = None
        if target_path.exists():
            src_path = target_path
        else:
            for ext in (".jpg", ".jpeg", ".webp", ".PNG", ".JPG", ".JPEG"):
                cand = CARDS_DIR / f"card_{tag_id}{ext}"
                if cand.exists():
                    src_path = cand
                    break

        if src_path is None:
            missing.append((tag_id, rel_path))
            continue

        with Image.open(src_path) as im:
            orig_fmt = im.format
            orig_size = im.size
            im = im.convert("RGB")
            im = crop_to_4_3(im)
            if im.width > MAX_WIDTH:
                new_h = int(round(MAX_WIDTH / TARGET_RATIO))
                im = im.resize((MAX_WIDTH, new_h), Image.Resampling.LANCZOS)

            tmp_path = target_path.with_suffix(".tmp.png")
            im.save(tmp_path, format="PNG", optimize=True)
            new_size = im.size

        tmp_path.replace(target_path)
        if src_path.resolve() != target_path.resolve():
            src_path.unlink(missing_ok=True)

        normalized += 1
        print(
            f"  [OK] tag_{tag_id} ({card['name_zh']}): "
            f"{orig_fmt} {orig_size[0]}x{orig_size[1]} -> PNG {new_size[0]}x{new_size[1]}"
        )

    print(f"\nNormalized: {normalized}/{len(cards)}")
    if missing:
        print("MISSING:")
        for tag_id, rel in missing:
            print(f"  - tag_{tag_id}: {rel}")
        raise SystemExit(1)
    print("All 35 card artworks verified as true 4:3 PNGs.")


if __name__ == "__main__":
    main()
