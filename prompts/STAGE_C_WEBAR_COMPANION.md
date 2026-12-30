# Stage C — WebAR 鏡頭掃描輔助 App ＋ Cloud Firestore 雙機同步

> 實體卡與膠墊印好（或螢幕測試）後，貼以下指令到 Google Antigravity：

```text
Role: Full-Stack WebAR & Realtime Sync Engineer for "Aether Sync (裂界共鳴)".

Context:
- Game rules: `docs/rules_v2_2.md`
- Card metadata & AprilTag IDs: `data/cards.json`
- Physical geometry & 6-point playmat anchors: `docs/card_and_playmat_spec_v2_2.md`
- Card art & transparent AR sprites: `assets/cards/` and `assets/ar_sprites/`

Tasks for Stage C:
1. Build a mobile-first WebAR companion web app under `apps/web-ar-companion/`:
   - Uses WebRTC rear camera + lightweight browser AprilTag `tag36h11` detector (WASM/JS) + Three.js overlay canvas.
   - Locks tabletop homography/pose using any visible subset (≥2) of the playmat's 6 anchors (Side A `10–15` / Side B `20–25`) so hand occlusion never breaks tracking.
   - Detects face-up card IDs (`100–134`), rotation state (0° upright vs. 90° rested), and stacked energy count beneath each front-row unit (max 3).
   - Renders 2.5D upright transparent AR sprites (`assets/ar_sprites/sprite_{tag_id}.png`) anchored to each unit card, plus floating real-time ATK/HP HUD bars, element counter popups (Wu Xing +1/-1 & +1 Sync, Yin/Yang +2 & +1 Sync), and glowing animated **Wu Xing Qi-Flow ribbons** between adjacent generating front-row units (`wood→fire→earth→metal→water→wood`).
   - Handles face-down cards (`tag_id: 500`): renders swirling dark-mist "Shadow 1/2" silhouette on front-row unit slots and glowing "?" cube on back-row tactical slots.
2. Implement dual-device room sync (4-digit room code) using Cloud Firestore:
   - Supports the "0.5s Private Peek Scan" for Ambush/Bluff cards: the local player's device records the real face-down card ID in a private owner-only subcollection/field, while syncing only `{ state: "ambush_shadow" }` or `{ state: "face_down_trap" }` to the opponent until the physical card is flipped face-up and scanned.
   - Syncs Sync Points (0–6), Shield count (5→0), unit HP damage counters, Overdrive activation, and active Field card overlay across both phones.
   - Include a "Demo / Virtual Tabletop Simulator Mode" toggle so the AR overlays and dual-device sync can also be tested in desktop browsers without a physical camera.
3. Test end-to-end with the browser agent and deploy over HTTPS (e.g., Cloud Run `.cloud.run`) so mobile browsers can immediately access the rear camera.
```
