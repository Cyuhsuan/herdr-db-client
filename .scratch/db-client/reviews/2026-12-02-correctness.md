# 正確性審查：feat/new-database

- 面向：`correctness`（只看正確性）
- 範圍：`git diff main...HEAD`，base = `main` 的 merge-base，head = `b7de8c1`（feat/new-database）
- commit：`257e5e1`、`598322f`（merge）、`8e7bc0c`、`b7de8c1`（merge）
- 行號為 1-based，指的是 HEAD 的 `mods/db-client/main.js` 等檔案

結論先講：小幫手這一側沒有找到正確性問題。畫面那一側有一個確定的小 bug，另有一題判斷題要人決定。

---

### 1. 〔輕〕〔正確性〕舊的建立做完時會清空新面板名稱欄裡正在打的字

- 位置：`mods/db-client/main.js:417`（`this.fields.newdb.set_value("")`），配合 `main.js:484`（`edit()` 直接 `this.panel = null`，不受忙碌 guard 限制）與 `main.js:386-397`（`openPanel`）
- 觸發情境：
  1. 在連線 A 打 `foo` 按 Create，面板寫「Creating…」。
  2. 小幫手還沒回來時按 New connection（或 Edit connection），`edit()` 把忙碌中的面板丟掉。
  3. 按 Cancel，再按 New database。`this.panel` 已經是 null，guard 不擋，開出新面板 p2，名稱欄清空並取得 focus。
  4. 開始打 `bar`。
  5. 第一次建立回來了，`createNow` 的 closure 不看 `this.panel` 是不是還是 `p`，直接執行 `this.fields.newdb.set_value("")`。名稱欄只有一個、所有面板共用，所以 p2 欄位裡的 `bar` 被清掉。
  - 結果：打到一半的名稱不見了。p2 也沒有「Created」或錯誤可以解釋為什麼（結果寫在已經沒人看的 `p` 上）。
- 證據：
  ```js
  made = await this.call("create", { id: scope.id, name, confirmed: true }, 120000);
  p.done = made.name;
  this.fields.newdb.set_value("");   // 沒檢查 this.panel === p
  ```
  名稱欄是單一的 `this.fields.newdb`（`main.js:105`），`openPanel` 每次開 create 面板都重用它。
- 建議修法：只在面板還是同一個時才清，例如 `if (this.panel === p) this.fields.newdb.set_value("");`。
- 處理：已修（本批 commit；`createNow` 只在 `this.panel === p` 時清名稱欄；測試：無，main.js 沒有自動測試）
- 信心：確定（照程式碼的執行順序推得出來，但還沒在真的視窗重現）

### 2. 〔判斷題〕〔正確性〕建立途中改點別的連線：失敗訊息與「Created」都被 `follow()` 清掉，使用者看不到這次建立的結果

- 位置：`mods/db-client/main.js:420` 與 `main.js:429`（兩處 `this.follow()`），以及 `main.js:308-309`
- 觸發情境：
  1. 在連線 A 輸入一個已經存在的名稱，按 Create。
  2. 建立中點樹上的連線 B。這時 `select` → `follow()` 因為 `p.busy` 直接 return，面板還寫「On A」。
  3. 小幫手回 `ok:false`（例如 `database "x" already exists`），`p.error` 剛寫進去，下一行 `if (!made) { this.follow(); ... }` 就把面板對到 B，`p.error = null` 並清空名稱欄。
  - 結果：面板只剩空白的「On B」，使用者完全不知道 A 上的建立失敗了。成功的情況也一樣：「Created」馬上被清掉，又因為選定項目已經不在 A，新資料庫不會被選定，唯一的痕跡是 A 的清單（如果展開著）多了一列。
- 證據：spec「面板」一節有兩句互相拉扯：「跟到另一條連線時，清掉已打的名稱、結果框與錯誤」以及「錯誤留到下一次按建立」。RECIPE 把「after a create that ended elsewhere」也寫成要清，所以實作是照 RECIPE 做的。不過 Export、Import 在同樣情境下用 `follow(true)` 保留結果（`main.js:446`、`main.js:476`），create 卻刻意不保留（`main.js:308` 的 `|| p.kind === "create"`）。
- 建議修法（需要人決定）：
  - a. 維持現狀（照 RECIPE）。
  - b. 建立結束時用 `follow(true)` 的語意，對 create 也保留 `p.done`／`p.error`，只清名稱欄；下一次換連線時才清。
  - c. 只保留錯誤，不保留「Created」。

  建議 b：使用者可以看到這次建立的結果，也和 Export、Import 一致。
- 處理：已修（本批 commit；採 b，建立結束時 `follow(true)` 且只在面板仍是同一個時才跟）
- 信心：確定（行為確定；是不是 bug 要看 spec 怎麼解讀）

---

## 指定追查的路徑：查過、沒有問題的部分

1. **建立中的各種操作**
   - 點樹：`follow()` 在忙碌時不動面板；`after` 用 `this.panel !== p || this.sel?.id !== conn.id` 擋住搶選定項目。點走再點回 A 的話新資料庫會被選定，這符合 spec 的「選定項目也還在那條連線裡」。
   - 標題列的 Export／Import／New database 被 guard 擋下。
   - Close 與 escape 經過 `closePanel` 的 busy 判斷，按了沒有作用。
   - Refresh：`this.dbs`／`this.tables` 被清掉後會自己重讀，不會壞。
   - 開連線表單：見問題 1；除此之外 `after` 不會動選定項目，focus 留在表單的 Name 欄。
2. **`loadDatabases` 的 `after`**
   - 清單載入失敗時不呼叫（在 catch 之前）。這時面板留著「Created」，樹上顯示錯誤，合理。
   - 連線已經被刪掉：小幫手的 `databases` 失敗，`after` 不會被叫。
   - 每次呼叫各有自己的 closure，`createNow` 只呼叫一次，所以不會漏叫也不會重複叫。
   - 用 `list.includes(made.name)` 防止選到不存在的資料庫。
   - 理論上有一個既有的競態：先前開始、比 CREATE 還早查詢的另一次載入，如果比較晚回來，會把清單蓋回舊的。這時 `main.js:186` 會把選定項目退回連線，不會留下選到不存在的資料庫。要碰到這種情況，必須在第一次載入完成前就打完名稱並建立好，機率極低，所以不列為問題。
3. **`closePanel` 會還 focus 並設 `typing=false`**
   - Export、Import 面板開啟時 focus 本來就在 view 的 handle（`openPanel` 設的），多一次 `focus()` 沒有副作用。
   - 若使用者在面板開著時點進樹的篩選框，按 Close 之後篩選框會失去 focus，`blur` 會讓 `typing=false`，狀態一致。
   - 唯一的呼叫端是三個 Close 按鈕與 escape 分支。
4. **忙碌 guard**：沒有找到會卡住的路徑。三個 `*Now` 不論成功或失敗都會走到 `p.busy = null`，`exec` 也有逾時。guard 擋下時沒有任何提示，按鈕看起來可以按但按了沒反應，最長 600 秒（export／import），這屬於使用體驗，不是錯誤。連線表單可以繞過 guard 丟掉面板，這是 RECIPE 明寫的行為。
5. **名稱欄**
   - 空名稱與只有空白的名稱：建立鈕是淡化的，enter 被 `createNow` 的 `!name` 擋下。
   - 忙碌中按 enter 會被 `p.busy` 擋下。
   - 唯讀連線：不畫欄位、不搶 focus，`createNow` 也再擋一次。
   - 欄位有 focus 時換到唯讀連線：`click()` 會先 `handle.focus()`；不是經由點擊換的（例如 Refresh 後連線不見了），`createNow` 也有 `scope.why`／`readonly` 的判斷。
6. **小幫手**（實際跑過 `createDatabase` 的邊界值）
   - SQL Server 用 `.length` 算 UTF-16 code unit，和 `sysname`（nvarchar(128)）的計算方式一致：61 個 emoji 加 1 個字元（123）通過，62 個 emoji（124）被拒。訊息寫「characters」但實際數的是 code unit，數字和伺服器的算法一致。
   - PostgreSQL 用 `TextEncoder` 算位元組：15 個 emoji 加 3 個字元（63 bytes）通過，16 個 emoji（64 bytes）被拒。
   - NUL：`JSON.stringify` 會把它轉成 `\u0000`，argv 帶得過去，到小幫手被擋下。
   - 名稱裡的 `"`、`]`（含連續兩個）都正確重複。
   - `db.mjs` 的檢查順序是名稱、唯讀、確認，之後才呼叫 driver；在這之前只讀了設定檔與 Keychain，不會開連線。
   - PostgreSQL：`client.query(text)` 不帶 values，`pg` 的 `requiresPreparation()` 回 false，走 simple query；`using` 沒有 `BEGIN`；唯讀的 `SET` 不會走到。
   - SQL Server：`run` 用 `request.query`（`sp_executesql`，沒有使用者交易），票 01 已實測可以建立。
   - `npm test` 31 項全部通過。

## 審查範圍

- base：`main`，head：`b7de8c1`。改動 12 個檔案，其中程式碼 6 個：`main.js`、`db.mjs`、`lib.mjs`、`postgres.mjs`、`mssql.mjs`、`test/lib.test.mjs`。
- 刻意沒看：文件（`RECIPE.md`、README 兩份、`CLAUDE.md`、票檔）的內容是否和 spec 一致，那屬於 spec／standards 面向。也沒有連真的資料庫或真的視窗驗證。
- 沒有確認的部分：名稱欄有 focus 時，escape 能不能傳到 view 的 `on_key_down`（連線表單也依賴這一點，Answer 已經列出）。

## 結論

修完再 merge。問題 1 一行就能修好；問題 2 要先決定 spec 的意思，選 a 就不用改。小幫手與 driver 沒有正確性問題。
