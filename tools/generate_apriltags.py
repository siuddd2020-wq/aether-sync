#!/usr/bin/env python3
"""
Generate mathematically valid AprilTag 36h11 SVGs for all required IDs in
Aether Sync (裂界共鳴) using OpenCV's verified DICT_APRILTAG_36h11 dictionary.

Required IDs (49 total):
  - Playmat Side A: 10..15 (6)
  - Playmat Side B: 20..25 (6)
  - Cards (Energy + Deck A + Deck B): 100..134 (35)
  - Card Backs: 500 (Main), 501 (Energy) (2)

Each SVG uses a 10x10 integer coordinate grid:
  - 1-bit white quiet zone border on all 4 sides
  - 8x8 AprilTag 36h11 marker (1-bit black border + 6x6 payload)
"""
import json
from pathlib import Path
import cv2

ROOT = Path(__file__).resolve().parent.parent
CARDS_JSON = ROOT / "data" / "cards.json"
TAGS_DIR = ROOT / "assets" / "tags"


def get_required_ids() -> list[int]:
    data = json.loads(CARDS_JSON.read_text(encoding="utf-8"))
    alloc = data["meta"]["tag_allocation"]
    ids = set()
    ids.update(alloc["playmat_side_a"])
    ids.update(alloc["playmat_side_b"])
    ids.add(alloc["energy_front"])
    ids.add(alloc["main_card_back"])
    ids.add(alloc["energy_card_back"])
    for card in data["cards"]:
        ids.add(int(card["tag_id"]))
    return sorted(ids)


def build_tag_svg(tag_id: int, dictionary) -> str:
    # DICT_APRILTAG_36h11 has markerSize=6; borderBits=1 yields the canonical 8x8 marker
    # (1-bit black outer ring + 6x6 interior data bits).
    # Adding 1-bit white quiet zone around all 4 sides yields a 10x10 SVG grid.
    grid = cv2.aruco.generateImageMarker(dictionary, tag_id, 8, borderBits=1)
    assert grid.shape == (8, 8), f"Unexpected grid shape {grid.shape}"

    rects = []
    for r in range(8):
        for c in range(8):
            if grid[r, c] == 0:  # black cell
                rects.append(f'  <rect x="{c + 1}" y="{r + 1}" width="1" height="1" fill="#000000"/>')

    svg = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" '
        f'shape-rendering="crispEdges" data-family="tag36h11" data-id="{tag_id}">\n'
        '  <rect x="0" y="0" width="10" height="10" fill="#FFFFFF"/>\n'
        + "\n".join(rects)
        + "\n</svg>\n"
    )
    return svg


def main() -> None:
    TAGS_DIR.mkdir(parents=True, exist_ok=True)
    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
    ids = get_required_ids()

    for tag_id in ids:
        svg = build_tag_svg(tag_id, dictionary)
        out_path = TAGS_DIR / f"tag36h11_{tag_id}.svg"
        out_path.write_text(svg, encoding="utf-8")

    print(f"Generated {len(ids)} verified tag36h11 SVGs in {TAGS_DIR.relative_to(ROOT)}:")
    print(f"  IDs: {ids}")


if __name__ == "__main__":
    main()
