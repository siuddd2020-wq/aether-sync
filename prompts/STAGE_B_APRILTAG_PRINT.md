# Stage B — 真實 AprilTag 36h11 編碼與終極可列印實體套件

> Stage A 圖片齊全後，貼以下指令到 Google Antigravity：

```text
Role: Computer Vision & Print-Ready Asset Engineer for "Aether Sync (裂界共鳴)".

Context:
- `data/cards.json` is the single source of truth for all 35 unique cards (v2.2 rules) and exact AprilTag `tag36h11` IDs (`10–15`, `20–25`, `100–134`, `500`, `501`).
- Layout and physical dimensions are defined in `docs/card_and_playmat_spec_v2_2.md`.
- High-res artworks are stored in `assets/cards/card_{tag_id}.png`.

Tasks for Stage B:
1. Write a script `tools/generate_apriltags.py` (or Node script) using a verified standard `tag36h11` dictionary to generate crisp, mathematically valid SVG files for every required ID (`10–15`, `20–25`, `100–134`, `500`, `501`) with a proper 1-bit white quiet zone border, saved into `assets/tags/tag36h11_{id}.svg`.
2. Build a print-ready card generator web app `tools/print_cards.html` (with a lightweight local server script `tools/serve.py` so fetch works without CORS issues) that dynamically loads `data/cards.json`, `assets/cards/`, and real `assets/tags/`:
   - Exact physical size: 63mm × 88mm (9 cards per A4 page, 100% scale, optional corner crop marks & ink-saver toggle).
   - Full v2.2 layout per `docs/card_and_playmat_spec_v2_2.md`: top-left vertical info column, top-right 10mm × 10mm real AprilTag with 1.5mm white quiet zone, 55mm × 38mm artwork box, title bar, effect box + yellow-black ⚡Trigger bottom strip when `trigger_zh` is non-null, bottom-left ATK/HP, bottom-right Guard shield (hidden if 0).
   - Energy card (`tag_id: 100`): bottom 12mm strip with `+1 ATK` and scannable tag for stacked energy injection readability.
   - Include 180° symmetrical Main Card Back (`tag_id: 500`, 26mm × 26mm tag) and Energy Card Back (`tag_id: 501`).
   - Support tabs: Complete 2-Player Set (100 fronts: Deck A 40 + Deck B 40 + Energy 20), Deck A Only (40), Deck B Only (40), Energy Only (20), 35-Card Gallery, and Card Backs.
3. Build `tools/print_playmat.html` for the 600mm × 350mm playmat per `docs/card_and_playmat_spec_v2_2.md` using real `tag36h11` SVGs for Side A (`10–15`) and Side B (`20–25`), supporting:
   - Single-mat preview, 600×700mm 2-player head-to-head preview, ink-saver white tabletop mode, and dark fabric print mode.
   - 4-sheet A4 tiled printing & 6-sheet 100% true-scale A4 tiled printing with 10mm glue tabs and alignment crosshairs.
   - 1-click raw 600×350mm SVG export for professional fabric printing.
4. Run an automated verification script that decodes every generated SVG/rasterized tag in `assets/tags/` with a real AprilTag detector (e.g., `pupil-apriltags` or `opencv-contrib-python` ArUco `DICT_APRILTAG_36h11`) to confirm 100% exact integer ID recovery and zero broken image/tag paths.
```
