# 02: 標題列的 New database 按鈕與面板

**What to build:** 在分頁的標題列按 New database，右欄出現面板，打名稱後按建立，資料庫就建在選定項目所屬的連線上，樹上出現並選定它。面板的結構與規則沿用 Export、Import 面板。細節見 spec「新增資料庫（第四版加入）」的 Q34 到 Q37、Q40 到 Q43 與「面板」一段，用語見 `GLOSSARY.md` 的「新增資料庫」。

**Blocked by:** 01

**Status:** resolved

實作的 agent 驗：

- [x] `herdr-app check` 通過
- [x] `RECIPE.md` 的標題列、面板、Done when 都寫了新增資料庫；`README.md` 與 `README.zh-TW.md` 兩份都更新；分頁程式的檔頭註解也更新
- [x] 既有的單元測試全部通過

使用者在真的視窗裡看（agent 不要打勾，在 Answer 列出這份清單交給主 session）：

- [ ] 按鈕在標題列左邊、Import 之後，寫「New database」；視窗寬度不到 900 時寫「Create」，tooltip 寫「New database」
- [ ] 沒有選定項目時按鈕淡化，tooltip 寫「Pick a connection first」；選定連線、資料庫、資料表或檢視時都能按
- [ ] 開啟面板時游標在名稱欄，欄位標「New database name」；名稱欄是空的時候建立鈕淡化；按 enter 等同按建立
- [ ] 建立成功：樹上那條連線的清單重讀，新資料庫被選定並展開；面板留著，顯示「Created *name*」，名稱欄清空
- [ ] 建立中：按鈕寫「Creating…」並淡化，Close 與 escape 無效
- [ ] 建立中點到別的連線：建好後選定項目沒有被搶回來，原本那條連線的清單有重讀
- [ ] 唯讀連線：面板寫「*連線* is read-only: no database is created on it」，沒有建立鈕
- [ ] 面板開著時點到另一條連線：對象換過去，已打的名稱、結果框與錯誤都清掉；在同一條連線裡改點資料庫或資料表，什麼都不清
- [ ] 建一個已經存在的名稱：資料庫回的錯誤以紅色等寬字原樣顯示
- [ ] 選定一條沒有預設資料庫的連線，也建得出資料庫
- [ ] 和 Export、Import 面板、連線表單互相切換，以及按 escape 關閉，行為和原本的面板一致

注意：

- 改動只在 repo 裡。把檔案複製到 app 的 mod 資料夾由主 session 在合併後做，agent 不要碰那個資料夾。
- 動手前先讀 `RECIPE.md` 的 Watch out 一節。

## Answer

**tdd skill：** 已載入。這張票的邏輯全在 `main.js` 的畫面狀態，spec 的 `Testing Decisions` 已定 `main.js` 沒有自動測試，沒有一段純邏輯自然屬於 `lib.mjs`（名稱驗證在票 01 已進 `lib.mjs`），所以沒有 red 測試可寫，也沒有為了測試而搬邏輯。突變測試由主 session 在合併後跑，本票跳過。

**做法**（`mods/db-client/main.js`，行號為 1-based）

- 第三種面板重用 `this.panel`，`kind: "create"`。範圍 `createScope()`（290 行）只放連線 id，沒有選定項目回 `{ why: "Pick a connection first" }`；`panelScope(kind)`（296 行）統一三種面板的範圍，`follow()`（302 行）改用它。
- `follow()`：create 面板換連線時一律清結果、錯誤與名稱欄（含建立中途換走、結束後才追上的情形）；同連線內改點資料庫或資料表，範圍 JSON 不變，什麼都不清。
- 名稱欄是 `this.fields.newdb`（105-107 行，`typing()` 包過，enter 呼叫 `createNow`，change 重繪以淡化或點亮建立鈕），用既有的 `field()` 畫。
- `openPanel`（386 行）：開 create 面板時清名稱欄並 focus 它（非唯讀時）；忙碌中的面板不可被取代（新加的 guard，否則建立中再按標題列按鈕會換掉面板）。`closePanel`（399 行）關閉時把 focus 還給 view、`typing=false`，因為名稱欄有 focus 時 escape 之後不能卡在輸入狀態。
- `createNow`（406 行）：帶 `confirmed: true`、逾時 120000；成功用回傳的 `name`；`loadDatabases` 加了選用的 `after(list)` 回呼（179 行），清單回來才選定並展開。只有 `this.panel === p` 且 `this.sel.id` 還是那條連線時才選，否則只重讀清單。
- 標題列按鈕 914 行；面板畫面在 `panelView` 的 `p.kind === "create"` 分支（677-689 行）。

**11 項「真視窗」對應（都未打勾，交主 session）**

1. 按鈕位置與文字：914 行，在 Import 之後、flex_1 之前；`narrow ? "Create" : "New database"`，窄版 tooltip「New database」。
2. 停用：`off: Boolean(mk.why)`，tooltip `mk.why`（「Pick a connection first」）；任何選定列（連線、資料庫、資料表、檢視）`createScope` 都回 `{ id }`。
3. 游標與欄位：`openPanel` 內 `fields.newdb.focus()`；標籤「New database name」（684 行）；空名稱建立鈕 `off: busy || !name`；enter 走 105-107 行的 submit。
4. 成功：`createNow` 的 `loadDatabases` 回呼（open 加連線與新資料庫、`loadTables`、`select`）；面板留著，「Created」加粗體名稱，名稱欄 `set_value("")`。
5. 建立中：`p.busy = "Creating…"`，按鈕文字 `p.busy ?? "Create"` 且 off；`closePanel` 在 busy 時直接返回，escape 也走 `closePanel`。
6. 建立中點別處：回呼內檢查 `this.panel !== p || this.sel?.id !== conn.id`；`loadDatabases(conn…)` 無論如何都執行。
7. 唯讀：`conn?.readonly` 時面板寫「*連線* is read-only: no database is created on it」，不畫欄位與建立鈕；`createNow` 也再擋一次。
8. 換連線清除：`follow()` 的 create 分支，見上。
9. 重名錯誤：`p.error` 沿用面板底部既有的紅色等寬顯示。
10. 無預設資料庫：`createScope` 不看 `conn.database`；helper 的 `create` 由票 01 負責不指定資料庫。
11. 切換與 escape：create 走和 Export、Import 同一組 `openPanel`（會清 `this.form`）、`edit()`（清 `this.panel`）與 escape 順序。

**驗收**

- [x] `herdr-app check mods/db-client`：`check passed`
- [x] 文件：`RECIPE.md`（概述、標題列、第 9 項面板、行為、Done when 三條）、`README.md`、`README.zh-TW.md`、`main.js` 檔頭註解已更新；`CLAUDE.md` 的 driver 清單與 `RECIPE.md` 指令表票 01 已完成。
- [x] `cd mods/db-client/helper && npm test`：31 通過、0 失敗

**和 spec 的出入或沒把握**

- 沒有對真的視窗看過，也沒有對資料庫呼叫 `create`。
- 建立中途換連線、結束後 `follow()` 會清掉「Created」結果框（spec 說換連線清結果框，這裡照做，和 Export 的「保留結果」不同）。
- 建立中面板被連線表單取代（`edit()`）時，名稱欄會在成功後被清空，面板不再存在，只重讀清單。
- 新加 guard：忙碌中的面板不能被標題列的 Export、Import、New database 按鈕取代。
- `escape` 在名稱欄有 focus 時能否到達 view 的 `on_key_down` 沒實測（連線表單同樣依賴這點）；若不行，真視窗會看到 escape 無效。

**給後續票：** 無後續票依賴本票。App 的 mod 資料夾要由主 session 複製檔案後驗畫面。
