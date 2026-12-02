# 02: 標題列的 New database 按鈕與面板

**What to build:** 在分頁的標題列按 New database，右欄出現面板，打名稱後按建立，資料庫就建在選定項目所屬的連線上，樹上出現並選定它。面板的結構與規則沿用 Export、Import 面板。細節見 spec「新增資料庫（第四版加入）」的 Q34 到 Q37、Q40 到 Q43 與「面板」一段，用語見 `GLOSSARY.md` 的「新增資料庫」。

**Blocked by:** 01

**Status:** ready-for-agent

實作的 agent 驗：

- [ ] `herdr-app check` 通過
- [ ] `RECIPE.md` 的標題列、面板、Done when 都寫了新增資料庫；`README.md` 與 `README.zh-TW.md` 兩份都更新；分頁程式的檔頭註解也更新
- [ ] 既有的單元測試全部通過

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
