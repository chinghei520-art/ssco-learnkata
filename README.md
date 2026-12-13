# SSCO LearnKata (iPhone PWA + 私有登入鎖死架構)

專為港鐵 SSCO 晉升 Stage 1 廣度掃描＋核心分支對比而設嘅輕量 LearnKata Web App。

## 功能
- **路線圖（Skill Tree）**：一眼睇清 6 份 MVP 單元（`SMO 2D4`、`EAL004`、`EAL005`、`EAL030`、`EAL113`、`EAL101`）嘅過關狀態（≥80% 綠燈）。
- **① 概念速覽卡＋橫向決策對比表**：30 秒掌握觸發條件、角色、關鍵數字、考試陷阱同官方條款出處。
- **② Stage 1 陷阱 MCQ 闖關**：26 條根據 SecondBrain 語料庫原文編製嘅四選一選擇題，答完即時講解。
- **跨單元混合 MCQ & 錯題本**：自動收集錯題並統計陷阱弱位，答啱即清。
- **一鍵複製戰報**：貼返給 SSCO Trainer 同步進度。
- **讀音**：生字熱身同背句打字各有一粒「🔊 讀音」。生字讀出填好正確答案嘅完整英文句；背句讀出而家練習緊嗰句（全段連打就讀全段）。如果「📋 戰報/雲」已經儲存 Gemini API Key，就用 Gemini TTS（`gemini-3.8-flash-lite-tts`，聲線預設 Iapetus，可喺讀音按鈕下面揀其他預設聲）讀出，同一句同一個聲線喺呢個分頁會暫存、唔會重複呼叫 API。轉聲之後唔會重播上一個聲線嘅暫存。冇金鑰、或者語音請求失敗，就退回瀏覽器 Web Speech。撳一下開始，讀緊或者載入緊再撳一下就停止，唔會自動重播，轉題亦唔會自動朗讀。瀏覽器冇 Speech 又冇金鑰就顯示一句提示，唔會當機。

## 即時試玩（Mac ＋ 屋企 Wi-Fi iPhone）
喺呢個資料夾執行：
```bash
python3 -m http.server 8787
```
- **Mac 瀏覽器打開**：`http://localhost:8787`
- **同一個 Wi-Fi 下 iPhone Safari 打開**：`http://<你部Mac區網IP>:8787`，並可撳 Safari「分享 → 加入主畫面」體驗全螢幕手感。

## 切換成「私有 Google 登入鎖死版」（出街搭車離線都用到）
1. 喺你嘅 Firebase 專案套用 `firestore.rules`（鎖死只准 `chinghei02@gmail.com` 本人存取 `learnkata_packs` 同 `learnkata_progress`）。
2. 複製 `firebase-config.example.js` 為 `firebase-config.js` 並填入設定。
3. 喺本機登入後，到 App 嘅「戰報/同步」撳「上傳本機題庫到我私有雲」，之後部署公開外殼時**移除 `data/pack-mvp.json`**（外殼零公司資料，登入後自動下載並快取喺 iPhone 離線使用）。
