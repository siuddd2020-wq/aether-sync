# 《裂界共鳴》（Aether Sync）v2.2 — Google Antigravity 專案啟動包

本壓縮檔已包含可直接交予 **Google Antigravity** 開工嘅完整專案骨架、單一資料庫、官方規則書、實體印刷與 AR 定位規格，以及兩張已鎖定畫風嘅王牌基準卡圖。

## 目錄結構

```text
aether-sync/
├── README.md                            # 本說明檔
├── data/
│   └── cards.json                       # 單一資料庫：全 35 款卡數值、AprilTag 36h11 ID、HEX 色碼、英文美術 Prompt
├── docs/
│   ├── rules_v2_2.md                    # 《裂界共鳴》官方規則書 v2.2（寫引擎與測試嘅唯一規則基準）
│   └── card_and_playmat_spec_v2_2.md    # 63×88mm 實體卡正反面佈局＋600×350mm AR 膠墊與 6 點錨點規格
├── prompts/
│   ├── STAGE_A_ART_PIPELINE.md          # Stage A：Nano Banana 3 分批生圖（33 張卡圖＋24 張 AR 透明去背立繪）
│   ├── STAGE_B_APRILTAG_PRINT.md        # Stage B：生成真實 AprilTag 36h11＋更新可列印卡紙與膠墊工具
│   ├── STAGE_C_WEBAR_COMPANION.md       # Stage C：WebAR 鏡頭掃描＋五行氣脈特效＋Cloud Firestore 雙機同步
│   └── STAGE_D_BALANCE_SIMULATOR.md     # Stage D：10,000 局 Headless AI 自動對戰平衡壓力測試
├── assets/
│   ├── ref/
│   │   ├── ref_fire_dragon.jpg          # 已內置：炎煌龍帝（火屬性基準風格圖，1152×864）
│   │   └── ref_yin_lord.jpg             # 已內置：冥夜魔王（陰屬性基準風格圖，1152×864）
│   ├── cards/
│   │   ├── card_110.png                 # 已預放：炎煌龍帝正式卡圖
│   │   └── card_127.png                 # 已預放：冥夜魔王正式卡圖
│   ├── ar_sprites/                      # 待 Stage A 生成 24 款戰靈透明背景 PNG
│   └── tags/                            # 待 Stage B 生成真實 AprilTag 36h11 SVG
├── tools/                               # 待 Stage B / D 放置列印工具與模擬器腳本
└── apps/                                # 待 Stage C 放置 WebAR 對戰輔助應用
```

## 快速開工步驟（Antigravity）

1. 解壓 `aether-sync-antigravity-starter-v2_2.zip`，喺 Google Antigravity 打開 `aether-sync/` 資料夾（或直接將整個 zip 上傳至工作區）。
2. **先跑 Stage A**：複製 `prompts/STAGE_A_ART_PIPELINE.md` 內嘅指令貼畀 Antigravity，先生成 Batch 1（7 張圖）驗收畫風，滿意後再一口氣完成 Batch 2–4 同 AR 透明立繪。
3. **再跑 Stage B**：複製 `prompts/STAGE_B_APRILTAG_PRINT.md`，生成真實可掃描嘅 `tag36h11` 編碼，並輸出最終高畫質 A4 可列印卡紙與 600×350mm 膠墊。
4. **最後按需要並行 Stage C（WebAR 實機掃描部署）及 Stage D（10,000 局 AI 平衡測試）**。

## AprilTag 36h11 ID 分配總覽（有效範圍 0–586）
* **膠墊 A 側（6 點防遮擋陣列）**：`10, 11, 12, 13, 14, 15`
* **膠墊 B 側（6 點防遮擋陣列）**：`20, 21, 22, 23, 24, 25`
* **能量卡正面**：`100`
* **卡組 A（焚林鎮岳・陽炎三才，17 款／40 張）**：`101–117`
* **卡組 B（玄影寒流・無極奇襲，17 款／40 張）**：`118–134`
* **統一防作弊主牌卡背**：`500`
* **統一能量卡背**：`501`
