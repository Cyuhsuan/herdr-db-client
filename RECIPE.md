# DB Client

A tab for looking at PostgreSQL and SQL Server databases and running SQL. A tree on the left goes connection → database → table. Clicking a table shows its rows a page at a time, or its columns. An editor on the right runs SQL on the connection and database picked in the tree and shows the results in a grid below it. A statement that changes data or the schema asks first, and a connection marked read-only refuses it. A database or a table can be exported to a `.sql` file, and such a file imported back.

There is no preview image yet.

## What you see

One block that fills its pane. All colors come from the theme. Base text is 13px.

1. **Header**, 40px high, bottom border: "DB Client" in semibold, a spacer, then "Export" (faded until a database or a table is picked) and "Import" (faded until a database is picked), a 1px divider, and "New", "Edit" (faded while no connection is picked) and "Refresh". Buttons are 26px high, bordered, 12px muted text.
2. **Tree column**, 270px wide until dragged (at least 160px, leaving the rest at least 320px).
   - A filter box, 26px high in a 36px band, placeholder "Filter tables".
   - A virtual list of 24px rows, indented 14px per level:
     - a connection: a chevron, a small tag ("PG" in `ansi4`, "MS" in `ansi1`, each on its own color at low opacity), the name in semibold, and "read-only" in dim 10px text when it is;
     - a database: a chevron and its name;
     - a table or view: its name, without the schema when that is `public` (PostgreSQL) or `dbo` (SQL Server), otherwise `schema.name`. A view is muted and says "view" at the right.
     - "Connecting…", "Loading…", "No tables", "No table matches" in dim text, or the database's error in red (first line only).
   - The picked row has the theme's `selected` background.
3. A 5px boundary with a 1px line, draggable left and right.
4. **Right column**, top to bottom:
   - the **editor** with SQL highlighting and line numbers, 32% of the height below the header until dragged (at least 70px, leaving the results at least 150px);
   - a 5px boundary, draggable up and down;
   - a **bar**, 36px high: a filled accent "Run" button ("Running…" and faded while busy), "⌘↵" in dim text, then "on *connection* › *database*" with a "read-only" pill when it applies, or "No connection picked"; at the right, a one-line note in red when something needs saying;
   - the **results**, which fill the rest.
5. **Results**, top to bottom:
   - when a query gave more than one result set or printed messages, a 28px strip of tabs: "Result 1 · 3" for a set with rows (a "+" after the count when it was cut), "2 · INSERT · 3 rows affected" for one without, and "Messages · 1";
   - the **grid**: column titles 26px high on the `chrome` color (name in semibold, type in dim 10px text after it), then 24px rows in the terminal font at 12px. The first column, 48px, is the row number. Every other row has a faint raised background. `NULL` is dim and italic. A column is as wide as its title and the first 60 rows need, between 56px and 340px; longer values end in an ellipsis. Line breaks in a value show as "↵". The grid scrolls sideways when the columns do not fit, titles and rows together;
   - when a cell is picked, a 62px strip: the column's name and type at the left (150px), the whole value in the terminal font (scrolls; cut at 5,000 characters), and a "Copy" button that reads "Copied" afterwards;
   - a 28px **status bar** on the `chrome` color. For a table: its name, "Data" and "Structure" tabs, then at the right "Rows 1–100 of 1,234", "‹ Prev" and "Next ›" (faded when there is no such page), and the time in ms. For a query: "40 rows", or "1,000 rows · only the first 1,000 are shown" in the `blocked` color, or what the statement did; the time in ms at the right.
   - With nothing to show: "Click a table to see its rows, or write SQL above and press Run." in dim text. An error from the database is shown whole, in red, in the terminal font.
6. **The connection form** takes the right column's place: a title ("New connection" or "Edit connection"), two type buttons ("PostgreSQL", "SQL Server"), fields for Name, Host, Port (150px, the label gives the default), User, Password (masked; when editing its label says an empty one keeps the saved one) and Database (optional), a "Read-only" checkbox, then "Trust the server's certificate" for SQL Server or "Use SSL" for PostgreSQL, a line saying the password goes to the Keychain, any error in red, and the buttons "Save and connect" (filled accent), "Cancel" and, when editing, a red "Delete" at the right. The form is at most 520px wide.

7. **The Export panel** takes the right column's place, at most 640px wide: the title "Export"; "One table" or "The whole database: every table" over *connection* › *database* › *table*; three choices, "Structure", "Data" and "Structure and data" (the last one picked at first; the picked one has an accent border); a line saying what the file will hold for this kind of database; "Choose a folder and export" (filled accent, reads "Exporting…" meanwhile) and "Close". Afterwards a green-bordered box: "Exported", the file's path in the terminal font, its size, tables, rows and time, and "Copy path".
8. **The Import panel**, in the same place: the title "Import"; "Into" over *connection* › *database*; what kind of file it runs; a line saying a failure undoes everything; "Choose a .sql file" (filled accent). Once a file is chosen, a box with the `blocked` border asks "Run every statement in this file on *connection* › *database*?", shows the path, and has "Run it" (red, "Importing…" meanwhile) and "Choose another file". Afterwards a green-bordered box: "Imported" with the number of statements or batches and the time. An error is shown whole in red in the terminal font. On a read-only connection it says so and offers no file button.

## How it behaves

It shows no agent status.

- **Connections** come from the helper's `list`. "Refresh" reads them again and forgets every loaded list.
- **Click a connection:** opens or closes it and makes it the SQL target (with its own default database). Opening it asks for its databases; that is also the connection test.
- **Click a database:** opens or closes it and makes it the target. Opening it asks for its tables and views.
- **Click a table:** makes its database the target and shows its first 100 rows, ordered by its primary key when it has one. The total is asked for separately and appears when it arrives. "Next ›" and "‹ Prev" move a page. "Structure" shows one row per column: Column, Type, Nullable, Default, Key.
- **Filter:** hides tables whose shown name does not contain the text, ignoring case. Connections and databases stay.
- **Run** (the button, `cmd-enter` or `ctrl-enter`, or the mod command `db-client.run`): runs the editor's selection, or all of it when nothing is selected, on the target. With no target it says "Pick a connection in the tree first".
- **A statement that is not plainly a read:** nothing runs. A red-bordered box shows "This changes data or the schema on *connection* › *database*. Run it?", the SQL, and "Run it" and "Cancel". On a read-only connection the helper refuses instead, and the refusal is shown as an error.
- **Click a cell:** picks it (accent border, `selected` background) and opens the value strip. Arrow keys move it; `cmd-c` or `ctrl-c` copies the value (`NULL` for a null); `escape` unpicks it.
- **Escape:** leaves a text box; else cancels the question; else unpicks the cell. In the form it closes the form.
- **Drag a boundary:** follows the pointer anywhere in the window and ends on release.
- **Save and connect:** saves through the helper, closes the form, opens the connection in the tree and makes it the target. `enter` in any field does the same.
- **Delete:** the button first changes to "Click again to delete"; the second click removes the connection and its Keychain password.
- **Export:** writes the open table, or else the picked database, after the system's folder picker. The helper names the file `database[.schema.table]-structure|data|both-YYYYMMDD-HHMMSS.sql`.
- **Import:** after the system's file picker and "Run it", runs the file on the picked database in one transaction. Then the database's table list is read again.
- **Kept between runs** (in `localStorage`, key `db-client.state`): which tree rows are open, the target, the editor's text, and where the two boundaries are.

## Built from

One mod, `mods/db-client/`, with no layout of its own:

- `mod.json`: `"place": "none"`, `"focusable": true`, and one palette entry, "DB Client", that runs `tab.new { name: "db", mod: "db-client" }`.
- `main.js`: one `View` class.
- Five Lucide stroke icons with `LICENSE-Lucide.txt`: `chevron-right.svg`, `chevron-down.svg`, `check.svg`, `copy.svg`, and `database.svg`, which the mod itself does not draw; it is for a button that opens the tab.
- `helper/`: a Node program (ES modules) with the packages `pg`, `pg-cursor` and `mssql`. It needs `npm install` once.

From `gpui-kit`: `View`, `div`, `svg`. From `gpui-base`: `v_flex`, `h_flex`, `InputState`, `Input`, `EditorState`, `Editor`, `Scrollbar`, `v_virtual_list`, `VirtualListScrollHandle`. From `herdr`: `exec`, `appHome`, `theme`, `settings`, `checking`, `nextCommand`, `pickFolder`, `pickFiles`.

It runs `node <appHome>/mods/db-client/helper/db.mjs <command> '<json>'` through `exec` (30 s for lists, 120 s for rows and queries, 600 s for an export or import) and reads one JSON object from its output: `{ ok: true, data }` or `{ ok: false, error, code? }`. It first tries `node`; if the app cannot start that, it asks `/bin/zsh -lic "command -v node"` for the path once.

| Command | Arguments | Gives |
|---|---|---|
| `list` | | the connections, without passwords |
| `save` | `connection`, `password?` | the saved connection; no password keeps the old one |
| `remove` | `id` | |
| `databases` | `id` | names |
| `tables` | `id`, `database` | `{ schema, name, kind: "table" \| "view" }` |
| `columns` | `id`, `database`, `schema`, `table` | `{ name, type, nullable, default, key }` |
| `rows` | the same, `limit`, `offset` | one result, with `more` and `ms` |
| `count` | the same | a number |
| `query` | `id`, `database`, `sql`, `confirmed?` | `{ results, messages, ms }`; `code: "confirm"` asks the person, `code: "readonly"` refuses |
| `export` | `id`, `database`, `schema?`, `table?`, `what`, `folder` | `{ file, tables, rows, bytes, ms }`; `what` is `structure`, `data` or `both` |
| `import` | `id`, `database`, `file`, `confirmed?` | `{ statements }` or `{ batches }`, and `ms`; the same two codes as `query` |

A result is `{ columns: [{ name, type }], rows: [[text or null]], command, affected, truncated }`. Every value is text: PostgreSQL's as the server wrote it (booleans as `true`/`false`), SQL Server's formatted by the helper (dates as `YYYY-MM-DD HH:MM:SS.mmm`, bits as `1`/`0`, binary as `0x…`).

The helper keeps connections in `~/.config/db-client/connections.json` (`id`, `name`, `type`, `host`, `port`, `user`, `database`, `readonly`, and `ssl` or `trustServerCertificate`) and each password in the macOS Keychain as a generic password, service `db-client`, account the connection's id, through `/usr/bin/security`.

Whether SQL only reads is decided from its text, after comments, strings and quoted names are blanked: every statement must start with `SELECT`, `WITH`, `SHOW`, `EXPLAIN`, `VALUES`, `TABLE`, `DECLARE` or `PRINT` and contain none of the writing words (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, `DROP`, `ALTER`, `CREATE`, `TRUNCATE`, `GRANT`, `REVOKE`, `EXEC`, `EXECUTE`, `CALL`, `INTO`, `COPY`, `DO` and the like). On PostgreSQL a read-only connection also sets `default_transaction_read_only`.

A PostgreSQL export runs `pg_dump --no-owner --no-privileges --rows-per-insert=200` (with `--schema-only` or `--data-only`, `--table` for one table, `--no-statistics` when that version has it), found on `PATH` or in Homebrew's and Postgres.app's folders, with the password in `PGPASSWORD`. Lines starting `\restrict` and `\unrestrict` are dropped: only psql understands them. A PostgreSQL import sends the whole file as one query between `BEGIN` and `COMMIT`.

A SQL Server export is written by the helper from `sys.tables`, `sys.columns`, `sys.indexes` and `sys.foreign_keys`: `CREATE TABLE` with columns, identity, defaults, computed columns and the primary key; then rows as `INSERT … VALUES` of 100 rows, a `GO` every 20 statements, inside `SET IDENTITY_INSERT` when the table has an identity column; then the other indexes, unique constraints and foreign keys. Values are read through `CONVERT` so they survive as text: decimals and money as written, floats in style 3, `datetime` in style 126, the newer date types in style 121, binary as `0x…`. Computed and `rowversion` columns are not written. A data-only file orders tables so a referenced one comes first, and wraps the rows in `NOCHECK CONSTRAINT ALL` … `WITH CHECK CHECK CONSTRAINT ALL`, because keys that form a cycle cannot be satisfied by order alone. A SQL Server import reads the file a line at a time, cuts it at lines that say only `GO` (not inside a string or a block comment), and runs each batch in one transaction on one session.

Both write to `<file>.part` and rename it when done.

## Watch out

- Theme colors may already carry their own alpha (`#rrggbbaa`). Adding two more hex digits to one makes an invalid color, and a virtual list row holding it draws nothing at all, with no error. Add alpha only to a six-digit color.
- A virtual list's row renderer may not hold click handlers, and `on_item_click` reports only the row. The clicked column comes from an `on_mouse_down` on the element around the list: its `local_position.x`, divided by `settings().zoom`, walked across the column widths.
- A virtual list needs a definite height. Every region here gets a height computed from `on_size_change`, divided by the zoom.
- `herdr-app check` does not lay the mod out, so it passes while the grid draws nothing. Look at a real window.
- `exec` gives the helper no input stream, so SQL and a new password travel as command-line arguments. `exec` reads at most 8 MiB, so the helper keeps 1,000 rows per result, 20,000 characters per cell and about 6 MB in all.
- Each helper call opens its own connection. Temp tables, `SET` and open transactions do not last from one run to the next.
- One PostgreSQL statement goes through a cursor, so only the rows shown are fetched. Several statements go as one simple query and are fetched whole before being cut.
- SQL Server scripts are split on lines that say only `GO`.
- The read check cannot see a function with side effects called from a `SELECT`. On SQL Server nothing else enforces read-only.
- The SQL Server driver reads `decimal` as a number, so trailing zeros are lost.
- Read a script's lines by splitting on `\n` only. A line reader that also drops `\r` turns a CRLF inside a string literal into LF and changes the data.
- Open a file's stream after any `await` that comes before reading it. Node's readline, made first and iterated later, reads ahead in the gap and the loop never ends.
- `pg_dump`'s default `COPY … FROM stdin` cannot be sent through the driver; ask for `INSERT`s.
- macOS only: the Keychain holds the passwords.
- The editor is a text input with key bindings of its own and takes `cmd-enter` before an `on_key_down` on the view sees it. The view declares `key_context("DbClient")`, binds `cmd-enter` and `ctrl-enter` with `cx.bind_keys` to the action `db-client::run` in the contexts `DbClient` and `DbClient > Input`, and handles it with `on_action`. `Input` as the editor's context name was read from the app's binary, not from its documentation. If the chord still does nothing, bind `"mod:db-client": { "cmd-enter": "db-client.run" }` in `keys.json`.

## Done when

- `herdr-app check mods/db-client` passes and `npm test` in `helper/` passes.
- With a connection saved, opening it lists its databases, opening a database lists its tables, and clicking a table shows rows with the right count.
- `SELECT 1 AS a; SELECT 2 AS b` shows two result tabs.
- `SELECT * FROM no_such_table` shows the database's own error.
- A `CREATE TABLE` on a temp table shows the question first and runs only after "Run it".
- On a connection marked read-only, the same statement is refused.
- A query of 5,000 rows shows 1,000 and says so.
- Clicking a cell shows its whole value, and Copy puts it on the clipboard.
- Exporting a database as "Structure and data" and importing the file into an empty database gives the same number of tables, indexes, foreign keys and rows.
- Importing a file whose last statement fails leaves nothing behind, and the error names the line.
