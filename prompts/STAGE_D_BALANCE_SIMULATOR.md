# Stage D（選配）— 10,000 局 Headless AI 平衡壓力測試模擬器

> 可隨時獨立交畀 Antigravity 跑數值體檢：

```text
Role: Game Balance & Simulation Engineer for "Aether Sync (裂界共鳴)".

Context:
- Implement the exact rules from `docs/rules_v2_2.md` using `data/cards.json`.

Tasks for Stage D:
1. Build a fast, deterministic headless game engine in Python or TypeScript under `tools/balance-sim/` covering all v2.2 rules:
   - First/second player turn-1 asymmetry, 1-cost Ambush (1/2 shadow), no evolution on summon turn, draw 1 on evolution, Wu Xing generation (Qi-Flow heal + Tri-Element active Sync bonus), Wu Xing counter (+1 ATK / -1 DMG + 1 Sync), Yin/Yang mutual counter (+2 ATK + 1 Sync), energy injection (max 3 per unit), direct shield attack + active intercept, Guard targeting, ⚡Trigger effects, Sync Overdrive (4 points), and 7-card hand limit.
2. Implement heuristic AI agents for Deck A (焚林鎮岳・陽炎三才) and Deck B (玄影寒流・無極奇襲).
3. Run 10,000 simulated games (5,000 with Deck A going first, 5,000 with Deck B going first) and output a comprehensive markdown + CSV report `tools/balance-sim/balance_report.md` analyzing:
   - Overall First-Player vs. Second-Player win rate (target: 47%–53%).
   - Deck A vs. Deck B win rate.
   - Average game length in turns, average hand size per turn (checking if "draw 1 on evolution" causes hand overflow), and average Sync Overdrives triggered per match.
   - Per-card drawn/played win-rate impact (highlighting any overpowered or dead-draw cards) with concrete v2.3 tuning suggestions.
```
