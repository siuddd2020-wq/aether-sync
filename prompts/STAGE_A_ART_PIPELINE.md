# Stage A — Antigravity 批量生圖與 AR 去背立繪指令

> 貼以下指令到 Google Antigravity（確保已開啟 `aether-sync/` 工作區）：

```text
Role: Art Pipeline & Asset Generation Agent for TCG project "Aether Sync (裂界共鳴)".

Context:
- Read `data/cards.json` as the single source of truth.
- Reference style images are already placed in:
  1. `assets/ref/ref_fire_dragon.jpg` (tag_id 110: 炎煌龍帝 — already copied to `assets/cards/card_110.png`)
  2. `assets/ref/ref_yin_lord.jpg` (tag_id 127: 冥夜魔王 — already copied to `assets/cards/card_127.png`)

Tasks for Stage A (Step 1 — Batch 1 Verification):
1. Verify `assets/cards/card_110.png` and `assets/cards/card_127.png` exist. Do NOT regenerate their card art.
2. Generate **Batch 1 ONLY** (`tag_id` 100 to 106, total 7 card artworks) using Nano Banana 3:
   - Strictly match the Eastern cyber-ink painterly style, black sumi-e splashes, glowing Bagua/circuit talismans, and high-contrast rim lighting of `assets/ref/ref_fire_dragon.jpg` and `assets/ref/ref_yin_lord.jpg`.
   - Combine `meta.art_style_anchor.global_style_prompt` with each card's `art_prompt` and emphasize its element HEX color from `elements`.
   - Output 4:3 landscape PNGs saved exactly to each card's `image_path` (e.g. `assets/cards/card_100.png`).
   - Strictly NO text, NO borders, NO frames, NO watermarks inside the artwork.
3. Create a local gallery preview page `tools/art_review.html` that loads `data/cards.json` and displays all 35 cards (generated vs. pending) side-by-side with element badges so I can inspect style consistency.
4. STOP after Batch 1 and wait for my visual approval before continuing.
```

---

## Batch 1 驗收滿意後，繼續貼呢段完成剩餘圖庫：

```text
Style approved! Please proceed sequentially to complete all remaining assets:
1. Batch 2: generate card art for tag_id 107–117 (skipping 110 which already exists).
2. Batch 3: generate card art for tag_id 118–126.
3. Batch 4: generate card art for tag_id 128–134 (skipping 127 which already exists).
4. Stage A-2 (AR Transparent Sprites): for all 24 cards where `type === "unit"`, generate clean transparent-background PNG standing character/creature sprites matching each card's artwork, saved to `ar_sprite_path` (`assets/ar_sprites/sprite_{tag_id}.png`), centered at bottom-mid anchor for 2.5D AR tabletop projection.
5. Update `tools/art_review.html` with a tab to inspect both Card Art and AR Transparent Sprites (on a checkerboard background) and confirm 0 missing files.
```
