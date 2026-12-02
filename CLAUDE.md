# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Herdr App mod, `db-client`: a tab that browses PostgreSQL and SQL Server databases and runs SQL. There is no build step and no linter. The repo follows the Herdr community layout (`mods/<name>/`, `RECIPE.md`, `scripts/`).

## Commands

```sh
# Helper tests (pure logic only; node:test, no database needed)
cd mods/db-client/helper && npm install && npm test
node --test --test-name-pattern="readOnly" test/lib.test.mjs   # one test, run from helper/

# Check the mod loads
herdr-app check mods/db-client

# Call the helper directly: one command in, one JSON object out
node mods/db-client/helper/db.mjs list
node mods/db-client/helper/db.mjs tables '{"id":"<connection id>","database":"<name>"}'
DB_CLIENT_CONFIG=/path/to/connections.json node mods/db-client/helper/db.mjs list   # use another connections file

# One-time import from the VS Code Database Client extension
node scripts/import-vscode.mjs            # lists names
node scripts/import-vscode.mjs "name"     # imports those
```

The app loads the mod from `~/.config/herdr-app/mods/db-client`, which is a separate copy, not a link to this repo. An edit here does nothing in the app until the changed files are copied there (that copy has its own `helper/node_modules`).

`herdr-app check` does not lay the mod out: it passes while the grid draws nothing. A change to what `main.js` draws has to be looked at in a real window.

## Architecture

Two halves, joined by a process boundary, because a Herdr mod can run programs but cannot open a database connection:

```
mods/db-client/main.js  --exec: node db.mjs <command> '<json>'-->  mods/db-client/helper/db.mjs
   (the tab, one View class)                                          |-- store.mjs     connections.json + macOS Keychain
                                                                      |-- postgres.mjs  driver (pg, pg-cursor, pg_dump)
                                                                      |-- mssql.mjs     driver (mssql)
                                                                      `-- lib.mjs       pure helpers, the only tested file
```

- **`helper/db.mjs`** is the whole contract: the command list is in its header comment. It always prints `{ ok: true, data }` or `{ ok: false, error, code? }` and exits 0. The refusal codes `confirm`, `readonly` and `input` are decided here, not in the drivers; `main.js` reacts to `confirm` by asking the person and calling again with `confirmed: true`.
- **The two drivers export the same functions** (`databases`, `tables`, `columns`, `rows`, `count`, `query`, `exportTo`, `importFrom`, `createDatabase`, `describeError`). A feature added to one needs its counterpart in the other.
- **`helper/lib.mjs` has no database and no file access**, which is what makes it testable. Logic worth testing (SQL text analysis, identifier quoting, SQL Server script generation, output caps) goes there; the drivers stay thin.
- **`helper/store.mjs`** keeps connections in `~/.config/db-client/connections.json` and passwords in the Keychain (service `db-client`, account = connection id). `scripts/import-vscode.mjs` imports this module directly.
- **`main.js`** imports only from `gpui-kit`, `gpui-base` and `herdr`. It keeps its UI state in `localStorage` under `db-client.state`. `gpui-kit.d.ts` and `jsconfig.json` are written into the mod folder by Herdr on load and are gitignored.

Constraints that shape the code:

- `exec` gives the helper no stdin and reads at most 8 MiB of output. So SQL and a new password travel as command-line arguments, and `lib.mjs` caps results (`MAX_ROWS`, `MAX_CELL`, `MAX_BYTES`).
- Every helper call opens its own connection. Session state does not carry between calls, and an import must do all its work inside one call and one transaction.
- Whether SQL only reads is judged from its text (`readOnly` in `lib.mjs`), after comments, strings and quoted names are blanked. Only PostgreSQL also enforces read-only on the server.
- Timeouts are set in `main.js`: 30 s for lists, 120 s for rows, queries and creating a database, 600 s (the app's maximum) for export and import.

## Documents that must stay in step

- **`RECIPE.md`** is the brief an agent uses to rebuild the mod from an empty folder. When behavior or the look changes, update it. Read its "Watch out" section before touching the grid, key bindings, script splitting or file streaming: each item there is a bug already met once.
- **`README.md` and `README.zh-TW.md`** are the same document in two languages; change both.
- **`.scratch/db-client/spec.md`** is the spec, in Traditional Chinese, with the decisions already made.

Code comments, `RECIPE.md` and `README.md` are in English. Commit messages are in Traditional Chinese with a conventional prefix (`feat:`, `fix:`).

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default role names, recorded as a `Status:` line in each issue file. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root, created when first needed. See `docs/agents/domain.md`.
