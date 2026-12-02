# herdr-db-client

English | [繁體中文](README.zh-TW.md)

A mod for Herdr App: `db-client`. It is meant to replace the VS Code Database Client extension for everyday work.

It opens as a tab. A tree on the left goes connection → database → table; clicking a table shows its rows a page at a time, or its columns. An editor on the right runs SQL on the connection and database picked in the tree. A statement that changes data or the schema asks first, and a connection marked read-only refuses it. A database or a table can be exported to a `.sql` file (structure, data or both) and such a file imported back, and a new empty database can be created on a connection. PostgreSQL and SQL Server are supported.

## How it is put together

```mermaid
flowchart LR
  Mod["mods/db-client/main.js<br>the tab"] -- "exec: node db.mjs command JSON" --> Helper["mods/db-client/helper/db.mjs"]
  Helper --> PG[(PostgreSQL)]
  Helper --> MS[(SQL Server)]
  Conf["~/.config/db-client/connections.json"] --> Helper
  Key["macOS Keychain, service db-client"] --> Helper
```

A Herdr mod can run programs but cannot open a database connection itself, so a small Node helper does that work: one command in, one JSON object out.

## Requirements

- macOS (passwords are kept in the Keychain)
- Node.js 20 or newer, on the app's `PATH` or in your login shell
- `pg_dump`, only to export from PostgreSQL (`brew install libpq`)

## Install

```sh
cp -R mods/db-client ~/.config/herdr-app/mods/db-client
cd ~/.config/herdr-app/mods/db-client/helper && npm install
herdr-app check ~/.config/herdr-app/mods/db-client
```

If `~/.config/herdr-app/mods/db-client` already exists, back it up or rename it first. Don't overwrite it.

Before you add it, know what it does on your machine: it runs `node` (the helper), `security` (the Keychain) and, for a PostgreSQL export, `pg_dump`; the helper connects to the database servers you configure. It writes `~/.config/db-client/connections.json`, and export files into the folder you choose.

## Use

Open the command palette (`cmd-shift-p`) and search for **DB Client**.

The row you clicked last in the tree is the selection. The top of the tab spells it out (*connection* › *database* › *table*), and Run, Export, Import, New database and Edit connection all work on it. A button that cannot act on the selection is faded; hover over it to see why.

| To do this | Do this |
|---|---|
| Add a connection | **New connection**, fill in the form, **Save and connect** |
| Change or delete one | Click it, or anything under it, in the tree, then **Edit connection** |
| See a table | Open the connection and a database, click the table. **Data** / **Structure** switch at the bottom |
| Find a table | Type in **Filter tables** |
| Run SQL | Click a database or a table (the bar under the editor shows where it will run), write SQL, press **Run** or `cmd-enter`. A connection runs on its default database, if it has one. With text selected, only that text runs |
| Export | Click a database (all its tables) or a table, then **Export database** or **Export table**, choose **Structure**, **Data** or **Structure and data**, then a folder. The file is named after the database, the table, what is in it and the time |
| Import | Click the database to import into, or a table in it, **Import into database**, choose a `.sql` file, **Run it** |
| Create a database | Click the connection, or any database or table under it, **New database**, type a name, press **Create** or `enter`. The new database appears in the tree, selected. The name is kept as typed. A read-only connection cannot create one |
| Read a long value | Click the cell; the full value shows under the grid. **Copy** or `cmd-c` copies it. Arrow keys move the cell |

If `cmd-enter` does nothing while the editor has the keyboard, bind it in `~/.config/herdr-app/keys.json` (back the file up first):

```json
"mod:db-client": { "cmd-enter": "db-client.run" }
```

### A Database button in the tab bar

Clone the built-in `tabs` mod first (`herdr-app do mod.clone '{"name":"tabs","as":"my-tabs"}'`) and change `"mod": "tabs"` to `"mod": "my-tabs"` in your layout. Then, in `mods/my-tabs/main.js`, add this next to the other panel buttons:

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

Then add `.child(databaseButton())` to that row's chain of buttons. It shows this space's DB Client tab, or opens one. This is not part of the mod, because it changes your own copy of `tabs`.

### Importing from the VS Code extension

```sh
node scripts/import-vscode.mjs                # lists what the extension has saved
node scripts/import-vscode.mjs "name" "name"  # imports those
```

It reads the extension's saved connections from VS Code's storage, including their passwords, and writes them to the connections file and the Keychain. Nothing is printed but names.

### What an export holds

| | PostgreSQL | SQL Server |
|---|---|---|
| Made by | `pg_dump` | the helper, from the system catalog |
| Structure | tables, indexes, keys, sequences, views | tables, columns, defaults, primary keys, indexes, unique constraints, foreign keys. **Not** views, procedures, triggers or check constraints |
| Data | `INSERT` statements, 200 rows each | `INSERT` statements, 100 rows each. Computed and `rowversion` columns are left out; tables with an identity column are wrapped in `SET IDENTITY_INSERT` |
| Order | as `pg_dump` writes it | tables, then rows, then indexes and foreign keys |

An import runs in one transaction on both databases: if any statement fails, it stops, says which line, and everything it did is undone. A file goes back into the same kind of database it came from.

A SQL Server file that holds data only switches the tables' constraints off while the rows go in and back on, checking every row, at the end. A constraint that was switched off on purpose in the target is on afterwards.

## Limits

- Each result set shows at most 1,000 rows; table browsing shows 100 rows a page.
- Whether a statement only reads is judged from its text: it must start with `SELECT`, `WITH`, `SHOW`, `EXPLAIN`, `VALUES`, `TABLE`, `DECLARE` or `PRINT` and contain no writing keyword. Anything else asks first. A `SELECT` that calls a function with side effects is not caught. On PostgreSQL a read-only connection is also enforced by the server (`default_transaction_read_only`); on SQL Server only the text check applies.
- Each action opens a new connection, so session state (temp tables, `SET`, open transactions) does not carry from one run to the next.
- SQL Server `decimal` values lose trailing zeros (`12.50` shows as `12.5`).
- When a connection is saved, its password passes through the helper's command line for a moment, where other processes of your own user could see it.
- An export or an import may take up to 10 minutes, the longest the app lets a mod wait. A stopped export leaves a `.part` file; a stopped import is rolled back.
- A PostgreSQL import reads the whole file into memory, and cannot run a file that loads rows with `COPY … FROM stdin` (use `psql` for those).
- A SQL Server import cannot run statements that are not allowed inside a transaction, such as `CREATE DATABASE`.
- No in-grid editing, CSV export, choosing several tables to export, query history, or other databases.

## Herdr community

This repo follows the Herdr community layout:

| File | Purpose |
|---|---|
| `mods/db-client/` | The mod itself, with its helper |
| `RECIPE.md` | The brief an agent uses to build this mod from an empty folder |
| `scripts/import-vscode.mjs` | The one-time import from the VS Code extension |

There is no `preview.png` yet.

## Maintaining

Edit `mods/db-client/`, copy it into the config folder and run `herdr-app check`. The helper's pure logic has tests: `cd mods/db-client/helper && npm test`. When the behavior or the look changes, update `RECIPE.md` too.

## License

MIT; see `LICENSE`. `chevron-down.svg`, `chevron-right.svg`, `check.svg`, `copy.svg` and `database.svg` in `mods/db-client/` come from Lucide; their notice is in `mods/db-client/LICENSE-Lucide.txt`.
