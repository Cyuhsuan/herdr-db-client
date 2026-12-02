# db-client：Herdr mod 規格（第一版）

目的：在 Herdr App 裡看資料、跑 SQL，取代 VS Code 的 Database Client 套件。

## 架構

```mermaid
flowchart LR
  subgraph Mod["mods/db-client/main.js（Herdr 分頁）"]
    Tree["左：連線 → 資料庫 → 資料表"]
    Editor["右上：SQL 編輯器"]
    Grid["右下：結果表格"]
  end
  Mod -- "exec node db.mjs 指令 JSON" --> Helper["mods/db-client/helper/db.mjs"]
  Helper --> PG[(PostgreSQL：pg)]
  Helper --> MS[(SQL Server：mssql)]
  Conf["~/.config/db-client/connections.json"] --> Helper
  Key["macOS Keychain（service：db-client）"] --> Helper
```

Herdr mod 只能 `exec` 外部程式，不能自己開資料庫連線，所以連線、查詢都交給 Node 小幫手，一次呼叫做一件事，結果以 JSON 印到 stdout。

## 已定案的決策

| 題 | 決定 |
|---|---|
| Q1 範圍 | 連線清單、資料庫／資料表樹、點資料表看資料（分頁）、看欄位結構、SQL 編輯器執行、結果表格、複製儲存格。**不做**表格內編輯、匯出、查詢歷史、DDL 檢視 |
| Q2 連線方式 | Node 小幫手（`pg`、`mssql` 套件），mod 用 `exec` 呼叫 |
| Q3 資料庫 | PostgreSQL 與 SQL Server |
| Q4 設定與密碼 | 設定檔 `~/.config/db-client/connections.json`（不含密碼），密碼放 macOS Keychain |
| Q5 匯入 | 一次性腳本，只匯入 `mssql local` 與 `pg local`；`pg test` 不匯入 |
| Q6 畫面 | 獨立分頁，從命令面板開啟 |
| Q7 寫入 | 會改資料的語句執行前跳確認；連線可標唯讀，唯讀連線直接擋 |
| Q8 repo | 社群格式：`mods/db-client/`、`RECIPE.md`、`preview.png`、中英 README、MIT |

## 行為

### 連線

- 設定檔每條連線：`id`、`name`、`type`（`postgres`｜`mssql`）、`host`、`port`、`user`、`database`（選填）、`readonly`、`trustServerCertificate`（mssql）、`ssl`（postgres）。
- mod 內可新增、修改、刪除連線；密碼只寫進 Keychain，不落檔、不顯示。
- 修改時密碼欄留空代表不變。

### 樹

- 連線 → 資料庫 → 資料表與檢視（顯示 `schema.name`，預設 schema `public`／`dbo` 省略）。
- 展開時才向資料庫查詢；有篩選框可過濾資料表名稱。
- 點資料表：右下顯示資料，每頁 100 列，可上下頁；另可切到「結構」看欄位（名稱、型別、可否為空、預設值、主鍵）。

### SQL 編輯器

- 執行目標由選定項目決定（見「選定項目與版面」），顯示在編輯器下方的工具列。
- `cmd-enter` 或 Run 按鈕執行；有選取文字就只跑選取的部分，否則跑全部。
- 每個結果集最多顯示 1000 列，超過時註明已截斷。
- 多個結果集以分頁切換。
- 顯示列數、影響列數、耗時；錯誤顯示資料庫回的訊息。

### 寫入保護

- 小幫手判斷語句是否只讀：去掉註解與字串後，每句的第一個關鍵字須為 `SELECT`、`WITH`、`SHOW`、`EXPLAIN`、`VALUES`、`TABLE`，且全句不含寫入關鍵字（`INSERT`、`UPDATE`、`DELETE`、`MERGE`、`DROP`、`ALTER`、`CREATE`、`TRUNCATE`、`GRANT`、`REVOKE`、`EXEC`、`EXECUTE`、`CALL`、`INTO`、`COPY`、`DO` 等）。判斷不出來一律當成寫入。
- 非只讀：唯讀連線拒絕執行；其他連線先顯示確認列，按下確認才執行。
- PostgreSQL 的唯讀連線另外以 `default_transaction_read_only` 由資料庫把關。

### 結果表格

- 欄寬依內容估算，有上限；可左右捲動。
- 點儲存格選取，下方顯示完整內容；`cmd-c` 或 Copy 按鈕複製。
- `NULL` 以淡色顯示，與字串 `NULL` 區分。

## 匯出與匯入（第二版加入）

| 題 | 決定 |
|---|---|
| Q12 格式 | `.sql` 檔：結構是 `CREATE TABLE`，資料是 `INSERT INTO`；匯入就是把檔案跑一遍 |
| Q13 對象 | 樹上選到的一個資料庫（全部資料表）或一張資料表 |
| Q14 結構來源 | PostgreSQL 用 `pg_dump`；SQL Server 由小幫手從系統表組出，涵蓋資料表、欄位、預設值、主鍵、外鍵、索引，不含檢視、預存程序、觸發程序 |
| Q15 匯入 | 選一個 `.sql` 檔跑在樹上選到的連線與資料庫；執行前確認，唯讀連線拒絕；遇到第一個錯誤就停並回報位置。兩種資料庫都包在一個交易裡，失敗整批還原（實作時發現 SQL Server 的交易可以跨 `GO` 批次，所以比原先定案的「已執行的批次不會還原」更好） |
| Q16 跨種類 | 不支援 |
| Q17 按鈕 | 標題列加 Export 與 Import，作用在選定項目；選項面板出現在右側。按鈕的位置與文字已由第三版 Q20、Q21 修訂 |
| Q18 上限 | 不設列數上限，資料以串流寫檔；匯出與匯入各最長 10 分鐘 |

- 匯出時選「結構」「資料」或「結構與資料」，再選存放的資料夾；檔名自動帶資料庫、資料表、內容與時間。
- SQL Server 的資料匯出略過計算欄位與 `rowversion` 欄位；有識別欄位的表會包 `SET IDENTITY_INSERT`。
- SQL Server 只含資料的匯出檔，寫入期間先停用這些資料表的條件約束，結束時再啟用並逐列檢查：外鍵互相循環參照時，光靠排順序匯不進去。

## 選定項目與版面（第三版加入）

起因：畫面有兩個各自獨立的選取（SQL 跑在哪、開著哪張表），Export、Import、Run 各看各的，按鈕只寫動詞又離樹很遠，常常不確定操作的對象。用語見 `GLOSSARY.md`。

```
+----------------------------------------------------------------------------------------------+
| PG local › appdb › users  [Export table][Import into database]   | [New connection][Edit connection][Refresh] |
+------------------------+---------------------------------------------------------------------+
| [Filter tables       ] |  SQL 編輯器                                                         |
| v PG local             |---------------------------------------------------------------------|
|   v appdb              | [Run] ⌘↵  on PG local › appdb                                       |
|       users  ← 反白    |---------------------------------------------------------------------|
|   > postgres           |  結果表格                                                           |
|                        |  PG local › appdb › users [Data][Structure]     Rows 1–100 of N ‹ › |
+------------------------+---------------------------------------------------------------------+
```

| 題 | 決定 |
|---|---|
| Q19 選取模型 | 樹上只有一個選定項目（連線、資料庫，或資料表／檢視），反白只在它身上，所有操作依它。只有點樹會改變它，跑 SQL 不會 |
| Q20 位置 | 標題列左邊是選定項目的路徑（取代「DB Client」字樣），Export、Import 緊接其後；New connection、Edit connection、Refresh 在最右，以分隔線隔開 |
| Q21 按鈕文字 | 帶出對象種類：「Export table」「Export view」「Export database」「Import into database」；名稱只寫在路徑上 |
| Q22 連線按鈕 | 改名「New connection」「Edit connection」，位置不變 |
| Q23 選定連線 | Export、Import 停用，不沿用預設資料庫 |
| Q24 面板開著時點樹 | 面板跟著選定項目換對象，清掉已選的檔案與上次結果；執行中不換 |
| Q25 停用說明 | 停用的按鈕用 tooltip 說明原因 |
| Q26 右鍵選單 | 不做 |
| Q27 檢視 | SQL Server 的檢視停用 Export 並說明；PostgreSQL 照常匯出，文字寫「view」 |
| Q28 結果區 | 改選資料庫或連線後保留先前那張表的列，狀態列寫完整路徑「連線 › 資料庫 › 表」 |
| Q29 Run 列 | 編輯器下方的「on 連線 › 資料庫」保留，它寫的是執行目標 |
| Q30 沒有執行目標 | 選定連線而它沒有預設資料庫時 Run 停用，不交給伺服器決定資料庫 |
| Q31 匯入說明 | 「Import into database」文字不變，tooltip 寫出會匯進哪個資料庫 |
| Q32 面板遇到不能做的項目 | 面板留著，對象那一行換成原因，主按鈕停用；選回合格的項目就恢復 |

各操作的對象：

| 選定項目 | Run | Export | Import | Edit connection |
|---|---|---|---|---|
| 資料表 | 它所在的資料庫 | 那一張 | 它所在的資料庫 | 它所屬的連線 |
| 檢視 | 它所在的資料庫 | PostgreSQL 可以；SQL Server 停用 | 它所在的資料庫 | 它所屬的連線 |
| 資料庫 | 這個資料庫 | 整個資料庫 | 這個資料庫 | 它所屬的連線 |
| 連線 | 預設資料庫；沒設就停用 | 停用 | 停用 | 這條連線 |

- 重開分頁還原整個選定項目，包含資料表，但不自動載入它的列。
- 跑完 SQL 後結果區顯示查詢結果，Data／Structure 與分頁藏起來；再點一次那張表就回到它的列。
- 面板執行中點樹：選定項目照換，面板保留原本的對象到執行結束，之後跟上並保留結果。
- 選定的資料表在 Refresh 或匯入後不見了，退回它所在的資料庫；資料庫不見了退回連線；連線被刪除就清空。
- 路徑太長時名稱以「…」截斷，資料庫種類標籤、read-only 標示與按鈕不截。視窗寬度不到 900 時按鈕改回短字（Export、Import、New、Edit），tooltip 寫完整文字。
- 連線表單開著時點樹，表單不跟著換。
- 篩選框把選定項目藏起來時不特別處理，路徑仍寫出它是誰。

## 不在範圍內

表格內編輯、新增與刪除列、CSV 匯出、勾選多張資料表匯出、匯入到單一資料表、樹列右鍵選單、查詢歷史、DDL 檢視、MySQL 等其他資料庫、SSH 通道、遠端機器（`on`）上執行。
