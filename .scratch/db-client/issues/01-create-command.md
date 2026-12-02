# 01: 小幫手的 `create` 指令

**What to build:** 從命令列呼叫小幫手的 `create` 指令，就能在指定的連線上新增資料庫，PostgreSQL 與 SQL Server 都能用。名稱照輸入保留（只去掉前後空白）並一律加引號。名稱不合法、連線唯讀、沒帶 `confirmed` 時不連線，各回對應的拒絕代碼。連線沒有預設資料庫也建得出來。細節見 spec「新增資料庫（第四版加入）」的 Q38 到 Q41、Q44 與「小幫手」一段，名稱的取捨見 ADR 0001。

**Blocked by:** None (can start immediately)

**Status:** resolved

單元測試（純邏輯那個模組）：

- [x] 空字串與只有空白的名稱被拒絕，訊息是 `Name is required`
- [x] 名稱前後的空白被去掉，中間的空白與大小寫照原樣保留
- [x] 含 NUL 字元的名稱被拒絕，訊息是 `Name cannot contain a null character`
- [x] PostgreSQL：以 UTF-8 計算，63 bytes 的名稱通過，64 bytes 被拒絕；用非 ASCII 的名稱測一次，訊息寫出實際的 bytes 數
- [x] SQL Server：123 字元的名稱通過，124 字元被拒絕，訊息寫出實際的字元數
- [x] 組出的 `CREATE DATABASE` 文字：PostgreSQL 用雙引號、SQL Server 用方括號；名稱裡含 `"` 或 `]` 時正確重複那個字元

命令列實測（對本機連線）：

- [ ] 名稱不合法時回 `code: "input"`；唯讀連線回 `code: "readonly"`；沒帶 `confirmed` 回 `code: "confirm"`
- [ ] 檢查順序是名稱、唯讀、確認：唯讀連線配不合法的名稱回 `input`，唯讀連線配合法的名稱但沒帶 `confirmed` 回 `readonly`
- [x] PostgreSQL 的非唯讀連線上建出 `db_client_ticket_test`，`databases` 指令列得到它
- [x] SQL Server 的非唯讀連線上建出 `db_client_ticket_test`，`databases` 指令列得到它
- [x] 再建一次同名的資料庫，回 `ok: false` 並帶資料庫原本的錯誤訊息
- [x] 實測完用 `query` 指令刪掉 `db_client_ticket_test`，兩種資料庫都確認清單裡已經沒有它

其他：

- [x] 兩個 driver 都匯出同名的新增資料庫函式，都不在交易裡執行
- [x] 小幫手檔頭的指令清單、`CLAUDE.md` 的 driver 函式清單、`RECIPE.md` 的指令表都寫了 `create`
- [x] 既有的單元測試全部通過

注意：

- 實測只准建立與刪除 `db_client_ticket_test` 這一個名稱，不碰其他資料庫。
- 本機找不到某一種資料庫的非唯讀連線時，那一項不要打勾，在 Answer 寫明沒驗到。
- 刪除測試資料庫失敗時，在 Answer 寫明它還留在哪條連線上。

## Answer

分支 `feat/new-database-ticket-01`。已載入 `mattpocock-skills:tdd`。突變測試由主 session 在整批票 merge 後跑，本票跳過。

**做法**
- `lib.mjs` 新增 `createDatabase(type, name)`：驗證名稱（去前後空白、空字串、NUL、PostgreSQL 63 bytes、SQL Server 123 字元），回 `{ name, sql }`，引號用既有的 `ident`。
- `postgres.mjs`、`mssql.mjs` 各新增 `createDatabase(conn, secret, text)`，只執行，不開交易；開連線方式同 `databases`（不指定資料庫）。
- `db.mjs` 新增 `create { id, name, confirmed? }`：名稱不合法（`input`）、唯讀（`readonly`）、沒帶 `confirmed`（`confirm`），都通過才連線。成功回 `{ name, ms }`。
- 文件：`db.mjs` 檔頭、`CLAUDE.md` driver 清單、`RECIPE.md` 指令表。

**TDD**：先寫 6 個 `createDatabase` 測試，第一次執行失敗：`SyntaxError: The requested module '../lib.mjs' does not provide an export named 'createDatabase'`（整個測試檔載入失敗，pass 0 / fail 1）。實作後 `npm test`：pass 31 / fail 0（含既有測試）。

**實測（本機連線，只動 `db_client_ticket_test`）**
- 兩條連線（`mssql local` SQL Server、`pg local` PostgreSQL）都是非唯讀。
- 空白名稱 -> `{"ok":false,"error":"Name is required","code":"input"}`；NUL -> `Name cannot contain a null character`, `input`；合法名稱沒帶 confirmed -> `code:"confirm"`。兩種資料庫都一樣。
- **不在交易裡執行 CREATE DATABASE 已實測成功**：PostgreSQL（單句 simple query，153 ms）與 SQL Server（一般批次，375 ms）都建成功，`databases` 列得到。
- 重建同名：PostgreSQL `database "db_client_ticket_test" already exists`；SQL Server `Database 'db_client_ticket_test' already exists. Choose a different database name.\nLine 1`，都是 `ok:false` 且沒有 code。
- 用 `query` 刪除（PostgreSQL 連 `postgres` 下 `DROP DATABASE`，SQL Server 連 `master`）後，兩邊 `databases` 都沒有它；沒有殘留。

**未完成（未打勾）**
- 第 20、21 項：本機兩條連線都不是唯讀，沒有真的唯讀連線可以驗。為了看順序，我另用 `DB_CLIENT_CONFIG` 指向 scratchpad 裡一份把 `readonly` 改成 true 的設定副本（不動使用者的 connections.json），結果是：唯讀 + 空白名稱 -> `input`；唯讀 + 合法名稱無 confirmed -> `readonly`；唯讀 + confirmed -> `readonly`（都沒連線）。這不是真的唯讀連線，所以照指示不打勾，請人決定是否接受。`input`、`confirm` 兩種代碼已在真連線驗證。

**給後續票**
- `create` 成功回 `{ name, ms }`，`name` 是去空白後實際建出的名稱，面板的「Created *name*」與選定新資料庫請用它。
- 錯誤訊息（含 `Name is required` 等）以 `code: "input"` 回；其他資料庫錯誤沒有 code。
- worktree 裡 `mods/db-client/helper/node_modules` 是指向主 repo 的符號連結，未 commit。
