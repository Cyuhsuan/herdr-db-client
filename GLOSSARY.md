# db-client

Herdr App 裡瀏覽 PostgreSQL 與 SQL Server、執行 SQL 的分頁。這份詞彙表定下畫面上「對誰操作」的說法。

## Language

**選定項目**（selection）:
樹上反白的那一個，可能是一條連線、一個資料庫，或一張資料表或檢視。同一時間只有一個，所有操作的對象都由它決定。
_Avoid_: 目標、target、開著的資料表、scope

**執行目標**（run target）:
SQL 會跑在哪條連線的哪個資料庫，由選定項目推得：選定資料庫或資料表時是它所在的資料庫，選定連線時是那條連線的預設資料庫。連線沒有預設資料庫時就沒有執行目標。
_Avoid_: 目標、target

**連線**（connection）:
一組登入某台資料庫伺服器的設定，是樹的最上層；底下才是資料庫。
_Avoid_: db、資料庫

**新增連線**（New connection）:
建立一條連線的操作，和選定項目無關。
_Avoid_: New、新增

**匯出**（Export）:
把選定項目寫成 `.sql` 檔：選定資料表就是那一張，選定資料庫就是整個資料庫。

**匯入**（Import）:
把 `.sql` 檔跑進選定項目所在的資料庫。對象永遠是資料庫，不是單一資料表。
_Avoid_: 匯入連線（那是「從 VS Code 匯入連線」）

**從 VS Code 匯入連線**:
一次性把 VS Code Database Client 套件的連線設定搬進來，和匯入 `.sql` 檔無關。
_Avoid_: 匯入、import
