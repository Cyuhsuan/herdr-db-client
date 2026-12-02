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

## 新增資料庫（第四版加入）

起因：要建資料庫只能在編輯器手打 `CREATE DATABASE`，而選定的連線沒有預設資料庫時 Run 是停用的（Q30），這時完全建不了。用語見 `GLOSSARY.md`。

```
| PG local › appdb  [Export database][Import into database][New database]   | [New connection][Edit connection][Refresh] |
```

| 題 | 決定 |
|---|---|
| Q33 範圍 | 在選定項目所屬的連線上建立資料庫（`CREATE DATABASE`）；不是新增連線 |
| Q34 位置 | 標題列左邊，接在 Import 之後 |
| Q35 可按條件 | 選定連線、資料庫、資料表或檢視都能按，建在它所屬的連線；沒有選定項目時停用，tooltip 寫「Pick a connection first」 |
| Q36 介面 | 第三種面板，佔右欄，規則和 Export、Import 相同：跟著選定項目換連線，建立中不換 |
| Q37 按鈕文字 | 「New database」；視窗寬度不到 900 時寫「Create」，tooltip 寫「New database」。名稱欄標「New database name」 |
| Q38 名稱 | 照輸入保留，只去掉前後空白，一律加引號（理由見 `docs/adr/0001-keep-database-name-as-typed.md`）。擋掉空字串、NUL 字元與超長名稱：PostgreSQL 以 UTF-8 算 63 bytes，SQL Server 123 字元 |
| Q39 選項 | 不開放，全用伺服器預設 |
| Q40 唯讀連線 | 按鈕照常能按；面板寫「*連線* is read-only: no database is created on it」，不給建立鈕；小幫手另外回 `readonly` |
| Q41 確認 | 小幫手沒帶 `confirmed` 就回 `confirm`；面板的建立鈕直接帶 `confirmed: true`，不再多問 |
| Q42 成功後 | 重讀那條連線的資料庫清單，選定並展開新資料庫；面板留著，顯示「Created *name*」並清掉名稱欄 |
| Q43 錯誤 | 原樣顯示資料庫回的訊息，和 Export、Import 相同；不在畫面上先檢查重名 |
| Q44 測試 | `lib.mjs` 的一個函式負責驗證名稱並組出 `CREATE DATABASE` 文字，補測試；兩個 driver 的 `createDatabase` 只負責執行 |

小幫手：

- 指令 `create { id, name, confirmed? }`，逾時 120 秒。
- 檢查順序：名稱不合法回 `input`，唯讀連線回 `readonly`，沒帶 `confirmed` 回 `confirm`，都通過才開連線。
- 開連線的方式和 `databases` 相同，不指定資料庫：PostgreSQL 連到預設資料庫，沒設就連 `postgres`；SQL Server 連到登入帳號的預設資料庫。所以連線沒有預設資料庫也能建。
- 兩種資料庫都不准在交易裡執行 `CREATE DATABASE`。PostgreSQL 只送一句、不帶參數、不包 `BEGIN`；SQL Server 照一般查詢執行，不開交易。這點還沒對真的資料庫跑過，實作時要實測。
- SQL Server 的名稱上限是 123 而不是 128：沒指定 log 檔名稱時，伺服器會在資料庫名稱後面加字尾。

名稱不合法時的訊息：

- 空字串：`Name is required`
- PostgreSQL 超長：`Name is too long: PostgreSQL allows 63 bytes and this one is N (a non-ASCII character takes 2 to 4)`
- SQL Server 超長：`Name is too long: SQL Server allows 123 characters and this one is N`
- NUL 字元：`Name cannot contain a null character`

面板：

- 開啟時游標在名稱欄，按 enter 等同按建立；名稱欄是空的時候建立鈕淡化。
- 跟到另一條連線時，清掉已打的名稱、結果框與錯誤；在同一條連線裡改點資料庫或資料表，什麼都不清。例外：建立中點到別的連線，建立結束後面板跟上新的連線時只清名稱欄，剛跑完那一次的結果框或錯誤留著（和 Export、Import 相同），之後再換連線才清。
- 建立中：按鈕寫「Creating…」並淡化，Close 與 escape 無效，不能取消。
- 建立中點了別處：成功後只有在面板還是同一個、選定項目也還在那條連線裡時，才選定並展開新資料庫；否則只重讀清單，不搶選定項目。
- 結果框留到下一次按建立、換連線或關閉面板；錯誤留到下一次按建立。
- 那條連線的資料庫清單還沒載入時照樣能按，連不上就把錯誤顯示在面板上。
- 和 Export、Import 面板、連線表單之間的切換與 escape，沿用既有規則。忙碌中的面板一樣可以被另一個面板或連線表單換掉，被換掉的那次建立照常完成並重讀清單；三種面板都不另外擋。

不改的事：

- 新資料庫不會變成連線的預設資料庫。
- 不加快捷鍵。

### Testing Decisions

新增資料庫的驗證落在三個地方，票的驗收項目都對到其中一個：

| 落點 | 驗什麼 | 誰做 |
|---|---|---|
| `lib.mjs` 的單元測試（`node:test`） | 名稱驗證（空字串、NUL、兩種資料庫的長度上限、去前後空白）與組出的 `CREATE DATABASE` 文字（兩種引號、名稱裡含引號字元） | 實作的 agent |
| 命令列呼叫小幫手，對本機連線實測 | `create` 指令的三種拒絕代碼與檢查順序；PostgreSQL 與 SQL Server 各真的建出一個資料庫 | 實作的 agent |
| 真的視窗 | 按鈕、面板與樹的行為 | 使用者，照票上的清單看 |

- 實測用的資料庫叫 `db_client_ticket_test`，建在非唯讀的本機連線上，確認後用小幫手的 `query` 指令刪掉。使用者已同意這件事，只限這個名稱。
- `main.js` 沒有自動測試，`herdr-app check` 只確認 mod 載得起來，不算畫面驗證。
- 兩個 driver 不另外寫測試，維持很薄。

要同步的文件：`RECIPE.md`（標題列、指令表、面板、Done when）、`README.md` 與 `README.zh-TW.md`、`db.mjs` 與 `main.js` 的檔頭註解、`CLAUDE.md` 的 driver 函式清單。

## 不在範圍內

刪除資料庫、新增資料庫時的建立選項（owner、encoding、template、collation、資料檔位置）、新增與刪除列、CSV 匯出、勾選多張資料表匯出、匯入到單一資料表、樹列右鍵選單、查詢歷史、DDL 檢視、MySQL 等其他資料庫、SSH 通道、遠端機器（`on`）上執行。
