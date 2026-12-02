# 規範審查：feat/new-database（standards）

### 1. 〔輕〕〔規範〕逾時清單沒寫進 create 的 120 秒
- 位置：CLAUDE.md:56、RECIPE.md:86（程式在 mods/db-client/main.js:415）
- 證據：CLAUDE.md「Documents that must stay in step」規定 RECIPE 要跟著行為改；兩處都只列 lists／rows 和 queries／export 和 import。spec 第 162 行定了 create 用 120 秒。
- 建議修法：兩處都改成「120 s for rows, queries and creating a database」。
- 信心：確定（硬性）
- 處理：已修（本批 commit；CLAUDE.md 與 RECIPE.md 補上 create 的 120 秒）

### 2. 〔判斷題〕〔規範〕RECIPE 用了詞彙表要避開的「scope」
- 位置：RECIPE.md:71「The New database panel's scope is only the connection」
- 證據：GLOSSARY「選定項目 _Avoid_: … scope」；docs/agents/domain.md「Don't drift to synonyms the glossary explicitly avoids」。這裡指的是面板作用的對象，不是選定項目本身，所以列為判斷題。
- 建議修法：改成「The New database panel acts only on the connection」。
- 處理：已修（本批 commit；RECIPE.md 改為 acts only on the connection）

### 3. 〔判斷題〕〔規範〕Repeated Switches：每多一種面板就多一組 kind 分支
- 位置：main.js:296（panelScope 的三元串）、308-309（follow 裡連續兩次 `p.kind === "create"`）、393（openPanel）、677（panelView）
- 建議修法：至少把 follow 的兩個判斷合成一個 if；要再加面板時，改用一張 `kind -> { scope, onOpen, onFollow }` 對照表。
- 處理：未修，主 session 已和使用者定案：只有三種面板，抽共用結構是 spec 沒要求的重構

### 4. 〔判斷題〕〔規範〕Mysterious Name：`mk`
- 位置：main.js:846、914
- 證據：旁邊的 `exp`、`imp` 看得出是 export／import，`mk` 看不出它是 createScope 的結果。
- 建議修法：改名為 `mkdb` 或 `newDb`。
- 處理：已修（本批 commit；改名為 `newDb`）

## 檢查過、沒問題的部分
README 中英兩份同步更新；db.mjs 檔頭、CLAUDE.md driver 清單、RECIPE 指令表都有 create；兩個 driver 都匯出 createDatabase；名稱驗證放在 lib.mjs，也有測試；做法符合 ADR 0001（去掉前後空白、一律加引號）；註解用英文；commit 用繁中加 feat:。
- 刻意不報：兩個 driver 的 createDatabase 寫法幾乎相同，以及唯讀訊息在 db.mjs 和 main.js 各寫一次。前者是 CLAUDE.md 要求兩個 driver 成對，後者是 main.js 不能 import 小幫手，都是 repo 規範造成的。功能散在多個檔案（Shotgun Surgery）同樣是架構規定的，不報。
- 待確認：分支上有兩個 `merge:` commit。個人層規則是「用 rebase，不用 merge commit」，conventional prefix 也沒有 merge:。如果進 main 前會在本機 squash，這兩個 commit 會消失，就不算問題。
- 處理：未修，整合分支最後會在本機 squash，這兩個 `merge:` commit 會消失。

## 審查範圍
base main，head feat/new-database，改動 12 個檔案。只看規範面向，正確性和 spec 不在這次範圍。

## 結論
可以 merge。沒有中以上的問題；第 1 項改兩行文件就好。
