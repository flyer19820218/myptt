# MyPTT｜Mo PTT 風格網頁版 PTT

支援完整帳號登入、我的最愛、即時熱門看板、直達看板、看板搜尋、文章閱讀（自動開圖、YouTube 預覽、樓層與原 PO 標記、指定 ID 推文篩選）、推文／噓文／箭頭、發表新文章，以及隨時可一鍵切換的 **即時 80×24 BBS 終端機**。

同時支援 **Mac 本機實測** 與 **一鍵部署到 Cloudflare Workers**（支援 PWA，可加入 iPhone / Android 主畫面當成 App 使用）。

## 主要功能

- **雙模式切換**：
  - **完整登入模式（WebSocket 加密直連）**：直連 `wss://ws.ptt.cc/bbs`（代理端覆寫 `Origin: https://term.ptt.cc` 並純透傳位元組，**不儲存任何帳號密碼**），支援我的最愛同步、推文、發文與即時終端機。
  - **免帳號直接逛模式（PTT 網頁版唯讀）**：因 PTT BBS 已停用 `guest` 連線，一鍵切換免登入模式即可直接瀏覽即時熱門看板、本機收藏看板、文章與自動開圖。
- **UTF-8 / Big5 混合解碼**：預設以帳號結尾加 `,` 啟用 PTT UTF-8 模式，遇舊版 Big5 進板畫面自動 fallback，不亂碼；亦支援 `guest` 免帳號試逛。
- **重複登入處理**：偵測到其他連線時跳出視窗讓你選擇「踢掉 (Y)」或「保留 (N)」。
- **我的最愛 & 熱門看板**：即時篩選看板、顯示人氣（爆 / HOT / 人數）與未讀藍點、支援新增收藏。
- **Mo PTT 閱讀體驗**：
  - 自動串流翻頁讀取整篇文章，進文立刻看到內容
  - 自動展開圖片（支援 Imgur 與常見圖床，內建 `/api/img` 防盜鏈代理與全螢幕燈箱）與 YouTube 預覽卡
  - 一鍵切換 **ANSI 原色模式**（看進板圖／表格不跑版）
  - 推文自動標註 **樓層（1F, 2F…）**、**原 PO 徽章**、點任一 ID 只看該 ID 推文
  - 底部固定推文列（一鍵切換 `推` / `噓` / `→`）
- **發表文章**：自動讀取該看板真實文章分類，填標題與內文一鍵送出。
- **即時 BBS 終端機安全網**：右上角點 `>_` 可隨時切換回真實 80×24 彩色終端畫面（附手機虛擬按鍵列），處理收信、投票或特殊公告完全不卡關。
- **三種主題與字級**：經典暗黑 / 純黑 OLED / 日間明亮，字體大小自由調整。

---

## 本機執行（Mac + 同 Wi-Fi 手機實測）

### 方法一：Python 零相依啟動（最推薦，Mac 內建直接跑！）

```bash
python3 server.py
```

### 方法二：Node.js 啟動（若本機有裝 Node）

```bash
npm install
npm start
```

啟動後終端機會顯示本機與區域網路網址：
- Mac 瀏覽器開啟：`http://localhost:3456`
- 同 Wi-Fi 的 iPhone / iPad 開啟：`http://<你的Mac區網IP>:3456`

---

## 一鍵部署到 Cloudflare Workers（出門手機 4G/5G 也能用）

Cloudflare Workers 免費方案提供每日 100,000 次請求，支援 WebSocket 代理與靜態網站託管，無需自架主機。

### 方法 A：網頁後台直接連動 GitHub（免裝 Node.js！）
1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)（免費註冊即可）。
2. 左側點 **Compute (Workers) → Workers & Pages → Create → Import a repository**。
3. 選擇 GitHub 倉庫 `flyer19820218/myptt`，其他維持預設（自動讀取 `wrangler.toml`），按下 **Deploy**！
4. 部署完成會拿到專屬 HTTPS 網址（例如 `https://myptt.<你的帳號>.workers.dev`）。
5. 在 iPhone Safari 開啟該網址 → 點底部「分享」→「加入主畫面」，即可像 Mo PTT 一樣全螢幕使用！

### 方法 B：本機 CLI 部署（需先安裝 Node.js）
```bash
npx wrangler login
npm run cf:deploy
```

> **注意**：Cloudflare Workers 免費版偶爾可能會因共享出口 IP 遇到 PTT 連線數上限；若發生連不上，可改跑本機 `npm start`（或搭配 Cloudflare Tunnel 指向自己的 Mac）。

---

## 專案結構

```text
myptt/
├── server.py                # 本機 Python 零相依伺服器（推薦直接 python3 server.py）
├── server.mjs               # 本機 Node.js 伺服器（/ws 代理 + /api/img + 靜態檔）
├── wrangler.toml            # Cloudflare Workers 設定（含 Static Assets）
├── worker/
│   └── index.js             # Cloudflare Worker 代理程式
└── public/
    ├── index.html           # 單頁式應用程式骨架
    ├── manifest.json        # PWA 設定
    ├── sw.js                # Service Worker
    ├── icon.svg             # App 圖示
    ├── css/style.css        # Mo PTT 暗黑／OLED／明亮主題樣式
    └── js/
        ├── vt100.js         # 80x24 VT100/ANSI 終端模擬器 + Telnet IAC + UTF-8/Big5 混合解碼
        ├── ptt-parser.js    # 畫面狀態偵測、看板/文章/推文/媒體解析器
        ├── ptt-client.js    # 非同步 PTT WebSocket 指令佇列控制器
        ├── web-ptt-client.js# 免帳號試逛模式（PTT 網頁版唯讀解析器）
        ├── terminal-view.js # 內建即時 ANSI 終端機視圖與虛擬鍵盤
        └── app.js           # Mo PTT 前端介面控制器
```
