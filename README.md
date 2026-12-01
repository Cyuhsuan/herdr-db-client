# herdr-db-client

English | [繁體中文](README.zh-TW.md)

A mod for Herdr App: `db-client`. It is meant to replace the VS Code Database Client extension for everyday work.

It opens as a tab. A tree on the left goes connection → database → table; clicking a table shows its rows a page at a time, or its columns. An editor on the right runs SQL on the connection and database picked in the tree. A statement that changes data or the schema asks first, and a connection marked read-only refuses it. PostgreSQL and SQL Server are supported.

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

## Install

```sh
cp -R mods/db-client ~/.config/herdr-app/mods/db-client
cd ~/.config/herdr-app/mods/db-client/helper && npm install
herdr-app check ~/.config/herdr-app/mods/db-client
```

If `~/.config/herdr-app/mods/db-client` already exists, back it up or rename it first. Don't overwrite it.

Before you add it, know what it does on your machine: it runs `node` (the helper) and `security` (the Keychain), and the helper connects to the database servers you configure. It writes `~/.config/db-client/connections.json`.

## Use

Open the command palette (`cmd-shift-p`) and search for **DB Client**.

| To do this | Do this |
|---|---|
| Add a connection | **New**, fill in the form, **Save and connect** |
| Change or delete one | Click it in the tree, then **Edit** |
| See a table | Open the connection and a database, click the table. **Data** / **Structure** switch at the bottom |
| Find a table | Type in **Filter tables** |
| Run SQL | Click a connection or database (the bar under the editor shows the target), write SQL, press **Run** or `cmd-enter`. With text selected, only the selection runs |
| Read a long value | Click the cell; the full value shows under the grid. **Copy** or `cmd-c` copies it. Arrow keys move the cell |

If `cmd-enter` does nothing while the editor has the keyboard, bind it in `~/.config/herdr-app/keys.json` (back the file up first):

```json
"mod:db-client": { "cmd-enter": "db-client.run" }
```

### Importing from the VS Code extension

```sh
node scripts/import-vscode.mjs                # lists what the extension has saved
node scripts/import-vscode.mjs "name" "name"  # imports those
```

It reads the extension's saved connections from VS Code's storage, including their passwords, and writes them to the connections file and the Keychain. Nothing is printed but names.

## Limits

- Each result set shows at most 1,000 rows; table browsing shows 100 rows a page.
- Whether a statement only reads is judged from its text: it must start with `SELECT`, `WITH`, `SHOW`, `EXPLAIN`, `VALUES`, `TABLE`, `DECLARE` or `PRINT` and contain no writing keyword. Anything else asks first. A `SELECT` that calls a function with side effects is not caught. On PostgreSQL a read-only connection is also enforced by the server (`default_transaction_read_only`); on SQL Server only the text check applies.
- Each action opens a new connection, so session state (temp tables, `SET`, open transactions) does not carry from one run to the next.
- SQL Server `decimal` values lose trailing zeros (`12.50` shows as `12.5`).
- When a connection is saved, its password passes through the helper's command line for a moment, where other processes of your own user could see it.
- No in-grid editing, export, query history, or other databases.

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

MIT; see `LICENSE`. `chevron-down.svg`, `chevron-right.svg`, `check.svg` and `copy.svg` in `mods/db-client/` come from Lucide; their notice is in `mods/db-client/LICENSE-Lucide.txt`.
