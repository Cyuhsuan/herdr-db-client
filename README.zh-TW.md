# herdr-db-client

[English](README.md) | 繁體中文

給 Herdr App 用的 mod：`db-client`，目的是在日常工作上取代 VS Code 的 Database Client 套件。

它開成一個分頁。左邊的樹是「連線 → 資料庫 → 資料表」，點資料表可以一頁一頁看資料，或看欄位結構。右邊的編輯器把 SQL 跑在樹上選到的連線與資料庫。會改資料或結構的語句執行前會先問，標成唯讀的連線則直接拒絕。支援 PostgreSQL 與 SQL Server。

## 架構

```mermaid
flowchart LR
  Mod["mods/db-client/main.js<br>分頁畫面"] -- "exec：node db.mjs 指令 JSON" --> Helper["mods/db-client/helper/db.mjs"]
  Helper --> PG[(PostgreSQL)]
  Helper --> MS[(SQL Server)]
  Conf["~/.config/db-client/connections.json"] --> Helper
  Key["macOS Keychain，service 為 db-client"] --> Helper
```

Herdr mod 可以執行外部程式，但不能自己開資料庫連線，所以連線與查詢交給一支 Node 小幫手：一次一個指令，回一個 JSON。

## 需求

- macOS（密碼存在 Keychain）
- Node.js 20 以上，在 App 的 `PATH` 或你的登入 shell 找得到

## 安裝

```sh
cp -R mods/db-client ~/.config/herdr-app/mods/db-client
cd ~/.config/herdr-app/mods/db-client/helper && npm install
herdr-app check ~/.config/herdr-app/mods/db-client
```

`~/.config/herdr-app/mods/db-client` 已經存在時先備份或改名，不要直接蓋掉。

安裝前請知道它會在你的機器上做什麼：執行 `node`（小幫手）與 `security`（Keychain），小幫手會連到你設定的資料庫伺服器，並寫入 `~/.config/db-client/connections.json`。

## 使用

開命令面板（`cmd-shift-p`）搜尋 **DB Client**。

| 想做的事 | 做法 |
|---|---|
| 新增連線 | **New**，填表單，**Save and connect** |
| 修改或刪除連線 | 在樹上點它，再按 **Edit** |
| 看資料表 | 展開連線與資料庫，點資料表；底部可切 **Data**／**Structure** |
| 找資料表 | 在 **Filter tables** 輸入 |
| 跑 SQL | 點連線或資料庫（編輯器下方那一列會顯示目標），寫 SQL，按 **Run** 或 `cmd-enter`。有選取文字時只跑選取的部分 |
| 看很長的值 | 點儲存格，完整內容顯示在表格下方；**Copy** 或 `cmd-c` 複製，方向鍵移動儲存格 |

如果游標在編輯器裡時 `cmd-enter` 沒反應，在 `~/.config/herdr-app/keys.json` 綁定（先備份該檔）：

```json
"mod:db-client": { "cmd-enter": "db-client.run" }
```

### 分頁列上的 Database 按鈕

先複製內建的 `tabs` mod（`herdr-app do mod.clone '{"name":"tabs","as":"my-tabs"}'`），並把版面裡的 `"mod": "tabs"` 改成 `"mod": "my-tabs"`。接著在 `mods/my-tabs/main.js` 其他面板按鈕旁邊加上：

```js
// Database: this space's DB Client tab. Shows it, or opens one.
const databaseButton = () => {
  const ids = (space?.tabs ?? []).map(tab => tab.id);
  const pane = panes().find(p => p.mod === "db-client" && ids.includes(p.tab));
  const on = Boolean(pane) && space.tabs.some(tab => tab.id === pane.tab && tab.active);
  // Its own tint behind it: faint while another tab shows, stronger while the DB Client tab does.
  const tint = alpha => /^#[0-9a-fA-F]{6}$/.test(t.ansi4 ?? "") ? t.ansi4 + alpha : t.selected;
  return h_flex().id("panel-database").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
    .text_size(12).bg(tint(on ? "D0" : "80")).text_color(t.foreground)
    .hover(s => s.bg(tint("A8"))).on_mouse_down("left", stop)
    .on_click(() => {
      if (pane) run("tab.select", { id: pane.tab });
      else run("tab.new", { name: "db", mod: "db-client", space: space.id });
    }).child(svg("mods/db-client/database.svg").size(14)).child("Database");
};
```

再把 `.child(databaseButton())` 接到那一列按鈕的鏈上。它會切到這個 space 的 DB Client 分頁，沒有就開一個。這段不屬於 mod 本體，因為改的是你自己的 `tabs` 複本。

### 從 VS Code 套件匯入

```sh
node scripts/import-vscode.mjs                # 列出套件存了哪些連線
node scripts/import-vscode.mjs "名稱" "名稱"   # 匯入指定的連線
```

它從 VS Code 的儲存區讀出套件存的連線（含密碼），寫進連線設定檔與 Keychain。除了名稱以外不會印出任何內容。

## 限制

- 每個結果集最多顯示 1,000 列；瀏覽資料表時每頁 100 列。
- 語句是否只讀是從文字判斷的：開頭必須是 `SELECT`、`WITH`、`SHOW`、`EXPLAIN`、`VALUES`、`TABLE`、`DECLARE` 或 `PRINT`，且不含寫入關鍵字，其餘一律先問。`SELECT` 裡呼叫有副作用的函式抓不到。PostgreSQL 的唯讀連線另外由伺服器把關（`default_transaction_read_only`）；SQL Server 只有文字判斷。
- 每個動作各開一條新連線，所以工作階段的狀態（暫存表、`SET`、未結束的交易）不會留到下一次執行。
- SQL Server 的 `decimal` 尾端的零會被去掉（`12.50` 顯示成 `12.5`）。
- 儲存連線時，密碼會短暫出現在小幫手的命令列參數，同一個使用者的其他程序看得到。
- 沒有表格內編輯、匯出、查詢歷史，也不支援其他資料庫。

## Herdr 社群

這個 repo 照 Herdr 社群的格式擺放：

| 檔案 | 用途 |
|---|---|
| `mods/db-client/` | mod 本體與小幫手 |
| `RECIPE.md` | 讓 agent 從空資料夾重建這個 mod 的說明 |
| `scripts/import-vscode.mjs` | 從 VS Code 套件的一次性匯入 |

目前還沒有 `preview.png`。

## 維護

直接改 `mods/db-client/`，複製到設定目錄後跑 `herdr-app check`。小幫手的純邏輯有測試：`cd mods/db-client/helper && npm test`。行為或外觀有變時一併更新 `RECIPE.md`。

## 授權

MIT，見 `LICENSE`。`mods/db-client/` 裡的 `chevron-down.svg`、`chevron-right.svg`、`check.svg`、`copy.svg`、`database.svg` 來自 Lucide，授權聲明在 `mods/db-client/LICENSE-Lucide.txt`。
