// DB Client: browse PostgreSQL and SQL Server databases and run SQL, in a tab.
//
// The tree on the left goes connection → database → table. Exactly one of its rows is the
// selection, and the header names it. Every action works on the selection: Run uses its
// database, Export writes it (one table, or the whole database), Import runs a file on its
// database, and Edit connection changes its connection. Clicking a table also shows its rows a
// page at a time, or its columns. A statement that changes data or the schema asks first, and a
// connection marked read-only refuses it.
//
// A mod cannot open a database connection, so all of that work is done by helper/db.mjs, run
// with Node: one command in, one JSON object out. Connections are kept in
// ~/.config/db-client/connections.json and their passwords in the macOS Keychain.
//
// Export writes the selected database or table to a .sql file (structure, data or both) and
// Import runs such a file on the selection's database, all of it or none of it. New database
// creates an empty database on the selection's connection, named in a panel.
//
// Open it with `tab.new {mod: "db-client"}`. Bind a key to `db-client.run` to run the editor's SQL.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, appHome, theme, settings, checking, nextCommand, pickFolder, pickFiles } from "herdr";

const NAME = "db-client", ICONS = `mods/${NAME}`;
const CONTEXT = "DbClient", RUN = "db-client::run"; // the key context of this view, and the action cmd-enter sends in it
const KEEP = "db-client.state"; // localStorage: what was open, the editor's text, the two boundaries
const PAGE = 100; // rows per page when browsing a table
const NARROW = 900; // below this width the header's buttons lose their second word
const HEADER = 40, BAR = 36, STATUS = 28, TABS = 28, DETAIL = 62, FILTER = 36; // fixed heights
const ROW = 24, GROW = 24, GHEAD = 26; // a tree row, a grid row, the grid's column titles
const NUM_W = 48, COL_MIN = 56, COL_MAX = 340, CHAR = 7.3; // the row-number column, a column's limits, one character's width at 12px
const TREE_W = 270, TREE_MIN = 160, RIGHT_MIN = 320, SPLIT = 0.32, EDITOR_MIN = 70, RESULT_MIN = 150, GRIP = 5;
const KINDS = { postgres: "PostgreSQL", mssql: "SQL Server" };
const TAGS = { postgres: "PG", mssql: "MS" };

// How many columns of text a value takes: wide characters (Chinese, kana) count as two.
function span(text) {
  let n = 0;
  for (const ch of text) n += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return n;
}

// A cell's value on one line.
const flat = (value) => (value.length > 300 ? value.slice(0, 300) + "…" : value).replace(/\r?\n/g, "↵").replace(/\t/g, "  ");

// Gives a result its column widths, from the titles and the first rows.
function measure(result) {
  if (!result?.columns?.length) return result;
  result.widths = result.columns.map((column, i) => {
    let widest = Math.max(span(column.name) + span(column.type ?? "") * 0.8 + 2, 4);
    for (const row of result.rows.slice(0, 60)) {
      const value = row[i];
      widest = Math.max(widest, value === null ? 4 : span(flat(value).slice(0, 60)));
    }
    return Math.round(Math.min(COL_MAX, Math.max(COL_MIN, widest * CHAR + 18)));
  });
  result.total = NUM_W + result.widths.reduce((a, b) => a + b, 0);
  return result;
}

// A theme color with some transparency. One that already carries its own alpha is left as it is.
const fade = (color, alpha) => (/^#[0-9a-fA-F]{6}$/.test(color ?? "") ? color + alpha : color);

const WHATS = [["structure", "Structure"], ["data", "Data"], ["both", "Structure and data"]];
const LONG = 600000; // the longest a mod may wait for a program: an export or import gets all of it

const size = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

const number = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export default class DbClient extends View {
  init(_props, cx) {
    let kept = {};
    try { kept = JSON.parse(localStorage.getItem(KEEP) ?? "{}") ?? {}; } catch { }
    this.conns = []; this.dbs = {}; this.tables = {}; this.open = new Set(kept.open ?? []);
    // The selection: the one tree row every action works on. { kind: "conn", id },
    // { kind: "db", id, database } or { kind: "table", id, database, schema, name, label, key, view }.
    this.sel = kept.sel ?? (kept.target ? (kept.target.database ? { kind: "db", id: kept.target.id, database: kept.target.database } : { kind: "conn", id: kept.target.id }) : null);
    this.table = null; // the table whose rows the results show. It can be an earlier selection.
    this.mode = "data"; this.out = null; this.cell = null; this.count = null;
    this.treeW = kept.treeW; this.split = kept.split; this.query = ""; this.turn = 0;
    this.handle = cx.focus_handle();
    this.treeScroll = VirtualListScrollHandle.new();
    this.gridScroll = VirtualListScrollHandle.new();
    const typing = (state) => {
      state.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
      state.on("blur", (_e, cx) => { this.typing = false; this.keep(); cx.notify(); });
      return state;
    };
    this.filter = typing(InputState.new({ placeholder: "Filter tables" }));
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); cx.notify(); });
    const t = theme(), look = settings() ?? {};
    this.editor = typing(EditorState.new({
      language: "sql", value: typeof kept.sql === "string" ? kept.sql : "", folding: false,
      font_family: look.font_family ?? look.font ?? "JetBrains Mono", font_size: 13,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    }));
    this.fields = {};
    for (const [key, placeholder] of [["name", "Name"], ["host", "127.0.0.1"], ["port", "Default"], ["user", "User"], ["password", "Password"], ["database", "Optional"]]) {
      this.fields[key] = typing(InputState.new({ placeholder }));
      this.fields[key].on("submit", (_e, cx) => this.save(cx));
    }
    this.fields.password.set_masked(true);
    // The New database panel's name field. Enter creates, and typing fades or lights the button.
    this.fields.newdb = typing(InputState.new({ placeholder: "Database name" }));
    this.fields.newdb.on("submit", (_e, cx) => this.createNow(cx));
    this.fields.newdb.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    // The editor is a text input with key bindings of its own, and it takes cmd-enter before a key
    // handler on this view sees it. Binding the chord to an action, also inside an input, runs
    // the SQL from wherever the keyboard is.
    cx.bind_keys(["cmd-enter", "ctrl-enter"].flatMap((keystroke) => [CONTEXT, `${CONTEXT} > Input`].map((context) => ({ keystroke, action: RUN, context }))));
    this.refresh(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (command === "run") this.run(cx);
        cx.notify();
      }
    });
  }

  keep() {
    try {
      localStorage.setItem(KEEP, JSON.stringify({ open: [...this.open], sel: this.sel, treeW: this.treeW, split: this.split, sql: this.editor.value().slice(0, 200000) }));
    } catch { }
  }

  helperFolder() { return `${appHome()}/mods/${NAME}/helper`; }

  // Finds Node once: on the app's PATH, else where the login shell has it (nvm, mise).
  async findNode() {
    if (this.node) return;
    try { if ((await exec("node", ["-v"])).code === 0) { this.node = "node"; return; } } catch { }
    try {
      const r = await exec("/bin/zsh", ["-lic", "command -v node"]);
      const path = r.stdout.trim().split("\n").pop() ?? "";
      if (r.code === 0 && path.startsWith("/")) { this.node = path; return; }
    } catch { }
    throw new Error("Node.js was not found. Install it, then press Refresh.");
  }

  // Asks the helper for one thing. Rejects with the helper's own words; `code` is "confirm" or "readonly" when it refused.
  async call(command, args, timeout = 30000) {
    await this.findNode();
    const r = await exec(this.node, [`${this.helperFolder()}/db.mjs`, command, JSON.stringify(args ?? {})], { timeout });
    let reply;
    try { reply = JSON.parse(r.stdout); }
    catch {
      const said = r.stderr.trim();
      if (/ERR_MODULE_NOT_FOUND|Cannot find (package|module)/.test(said)) throw new Error(`The helper's packages are missing. Run "npm install" in ${this.helperFolder()}`);
      throw new Error(said.split("\n").slice(0, 4).join("\n") || `The helper stopped without an answer (exit code ${r.code})`);
    }
    if (!reply.ok) { const e = new Error(reply.error); e.code = reply.code; throw e; }
    return reply.data;
  }

  // Reads the connections again and forgets what was listed under them.
  refresh(cx) {
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        this.conns = await this.call("list");
        this.fatal = null;
        if (this.sel && !this.conns.some((c) => c.id === this.sel.id)) this.select(null);
        this.dbs = {}; this.tables = {};
        for (const c of this.conns) {
          if (!this.open.has(`c:${c.id}`)) continue;
          this.loadDatabases(c, cx);
        }
      } catch (e) { this.fatal = e.message; this.node = null; }
      this.ready = true;
      cx.notify();
    });
  }

  // `after` runs once the list is in, with the list.
  loadDatabases(conn, cx, after = null) {
    this.dbs[conn.id] = { loading: true };
    cx.spawn(async (cx) => {
      try {
        const list = await this.call("databases", { id: conn.id });
        this.dbs[conn.id] = { list };
        // A selected database that is gone leaves its connection selected.
        if (this.sel?.id === conn.id && this.sel.database && !list.includes(this.sel.database)) this.select({ kind: "conn", id: conn.id });
        for (const name of list) if (this.open.has(`d:${conn.id}/${name}`) && !this.tables[`d:${conn.id}/${name}`]) this.loadTables(conn, name, cx);
        if (after) after(list);
      } catch (e) { this.dbs[conn.id] = { error: e.message }; }
      cx.notify();
    });
  }

  loadTables(conn, database, cx) {
    const key = `d:${conn.id}/${database}`;
    this.tables[key] = { loading: true };
    cx.spawn(async (cx) => {
      try {
        const list = await this.call("tables", { id: conn.id, database });
        this.tables[key] = { list };
        // A selected table that is gone leaves its database selected.
        const s = this.sel;
        if (s?.kind === "table" && s.id === conn.id && s.database === database && !list.some((item) => item.schema === s.schema && item.name === s.name)) this.select({ kind: "db", id: conn.id, database });
      } catch (e) { this.tables[key] = { error: e.message }; }
      cx.notify();
    });
  }

  // The tree as the rows it shows now.
  tree() {
    const rows = [], q = this.query;
    const info = (key, depth, text, bad = false) => rows.push({ key, kind: "info", depth, text, bad });
    for (const conn of this.conns) {
      const ck = `c:${conn.id}`, opened = this.open.has(ck);
      rows.push({ key: ck, kind: "conn", depth: 0, conn, opened });
      if (!opened) continue;
      const d = this.dbs[conn.id];
      if (!d || d.loading) { info(`${ck}:wait`, 1, "Connecting…"); continue; }
      if (d.error) { info(`${ck}:error`, 1, d.error, true); continue; }
      for (const database of d.list) {
        const dk = `d:${conn.id}/${database}`, shown = this.open.has(dk);
        rows.push({ key: dk, kind: "db", depth: 1, conn, database, opened: shown });
        if (!shown) continue;
        const found = this.tables[dk];
        if (!found || found.loading) { info(`${dk}:wait`, 2, "Loading…"); continue; }
        if (found.error) { info(`${dk}:error`, 2, found.error, true); continue; }
        const plain = conn.type === "mssql" ? "dbo" : "public";
        const list = found.list.map((item) => ({ item, label: item.schema === plain ? item.name : `${item.schema}.${item.name}` }))
          .filter((x) => !q || x.label.toLowerCase().includes(q));
        if (!list.length) info(`${dk}:none`, 2, q ? "No table matches" : "No tables");
        for (const { item, label } of list) rows.push({ key: `t:${conn.id}/${database}/${item.schema}/${item.name}`, kind: "table", depth: 2, conn, database, item, label });
      }
    }
    return rows;
  }

  click(row, cx) {
    this.handle.focus();
    if (row.kind === "info") { if (row.bad) this.note = { ok: false, text: row.text }; return; }
    if (row.kind === "conn") {
      if (row.opened) this.open.delete(row.key); else { this.open.add(row.key); if (!this.dbs[row.conn.id]?.list) this.loadDatabases(row.conn, cx); }
      this.select({ kind: "conn", id: row.conn.id });
    } else if (row.kind === "db") {
      if (row.opened) this.open.delete(row.key); else { this.open.add(row.key); if (!this.tables[row.key]?.list) this.loadTables(row.conn, row.database, cx); }
      this.select({ kind: "db", id: row.conn.id, database: row.database });
    } else {
      this.table = { key: row.key, id: row.conn.id, database: row.database, schema: row.item.schema, name: row.item.name, label: row.label };
      this.select({ kind: "table", ...this.table, view: row.item.kind === "view" });
      this.mode = "data"; this.count = null; this.structure = null;
      this.page(0, cx);
    }
  }

  // Changes the selection. An open Export or Import panel follows it.
  select(sel) {
    this.sel = sel;
    this.follow();
    this.keep();
  }

  // Where the editor's SQL runs: the selection's database, or a selected connection's default
  // database. null when there is neither, and then nothing runs.
  runTarget() {
    const s = this.sel;
    if (!s) return null;
    if (s.database) return { id: s.id, database: s.database };
    const database = this.conns.find((c) => c.id === s.id)?.database;
    return database ? { id: s.id, database } : null;
  }

  // What Export would write: the selected table, or the whole selected database.
  // { why } when the selection cannot be exported.
  exportScope() {
    const s = this.sel, conn = s ? this.conns.find((c) => c.id === s.id) : null;
    if (!conn || !s.database) return { why: "Pick a database or a table first" };
    if (s.kind !== "table") return { id: s.id, database: s.database };
    if (s.view && conn.type === "mssql") return { why: "Views are not exported on SQL Server" };
    return { id: s.id, database: s.database, schema: s.schema, table: s.name, label: s.label, view: s.view };
  }

  // What Import would run a file on: the selection's database, never one table. { why } when there is none.
  importScope() {
    const s = this.sel;
    if (!s?.database || !this.conns.some((c) => c.id === s.id)) return { why: "Pick a database first" };
    return { id: s.id, database: s.database };
  }

  // Where New database creates: the connection of the selection, whatever row is selected.
  // { why } when nothing is selected.
  createScope() {
    const s = this.sel;
    if (!s || !this.conns.some((c) => c.id === s.id)) return { why: "Pick a connection first" };
    return { id: s.id };
  }

  panelScope(kind) { return kind === "export" ? this.exportScope() : kind === "import" ? this.importScope() : this.createScope(); }

  // Points the open panel at the selection. A chosen file and the last outcome belong to the
  // old one, so they go, unless `keep` (the work just ended and its outcome is still news).
  // New database also drops the name typed: it belongs to the connection left.
  // A panel that is working keeps what it started with.
  follow(keep = false) {
    const p = this.panel;
    if (!p || p.busy) return;
    const scope = this.panelScope(p.kind);
    if (JSON.stringify(scope) === JSON.stringify(p.scope)) return;
    p.scope = scope; p.file = null;
    if (!keep) { p.done = null; p.error = null; }
    if (p.kind === "create") this.fields.newdb.set_value("");
  }

  // One page of the open table. The row count is asked for separately: on a big table it is the slow part.
  page(offset, cx) {
    const table = this.table, turn = ++this.turn;
    if (!table) return;
    this.busy = "Loading…"; this.pending = null; this.note = null;
    if (this.out?.key !== table.key) this.out = null;
    const where = { id: table.id, database: table.database, schema: table.schema, table: table.name };
    cx.spawn(async (cx) => {
      try {
        const data = await this.call("rows", { ...where, limit: PAGE, offset }, 120000);
        if (this.turn !== turn) return;
        this.out = { from: "table", key: table.key, results: [measure(data)], messages: [], active: 0, ms: data.ms, offset, more: data.more };
        this.cell = null;
      } catch (e) {
        if (this.turn !== turn) return;
        this.out = { from: "table", key: table.key, results: [], messages: [], active: 0, error: e.message, offset };
      } finally { if (this.turn === turn) this.busy = null; cx.notify(); }
      if (this.turn !== turn || this.count !== null) return;
      try { const n = await this.call("count", where, 120000); if (this.table?.key === table.key) { this.count = n; cx.notify(); } } catch { }
    });
    cx.notify();
  }

  showStructure(cx) {
    const table = this.table;
    if (!table) return;
    this.mode = "structure"; this.cell = null;
    if (this.structure) { cx.notify(); return; }
    cx.spawn(async (cx) => {
      try {
        const list = await this.call("columns", { id: table.id, database: table.database, schema: table.schema, table: table.name });
        if (this.table?.key !== table.key) return;
        this.structure = measure({
          columns: ["Column", "Type", "Nullable", "Default", "Key"].map((name) => ({ name, type: "" })),
          rows: list.map((c) => [c.name, c.type, c.nullable ? "yes" : "no", c.default, c.key ? "primary key" : ""]),
        });
      } catch (e) { if (this.table?.key === table.key) this.structure = { error: e.message }; }
      cx.notify();
    });
    cx.notify();
  }

  // Runs the editor's selection, or all of it. `confirmed` is the person's yes to a statement that writes.
  run(cx, confirmed = null) {
    if (this.busy || this.form || this.panel) return;
    const target = confirmed?.target ?? this.runTarget();
    if (!target) { this.note = { ok: false, text: "Pick a database in the tree first" }; cx.notify(); return; }
    let sql = confirmed?.sql;
    if (sql === undefined) {
      const all = this.editor.value(), range = this.editor.selected_range();
      sql = range && range.end > range.start ? all.slice(range.start, range.end) : all;
    }
    if (!sql.trim()) return;
    const turn = ++this.turn;
    this.busy = "Running…"; this.pending = null; this.note = null; this.keep();
    cx.spawn(async (cx) => {
      try {
        const data = await this.call("query", { id: target.id, database: target.database, sql, confirmed: Boolean(confirmed) }, 120000);
        if (this.turn !== turn) return;
        data.results.forEach(measure);
        const first = data.results.findIndex((r) => r.columns.length);
        this.table = null; this.cell = null; this.mode = "data";
        this.out = { from: "query", results: data.results, messages: data.messages ?? [], ms: data.ms, active: first < 0 ? 0 : first };
      } catch (e) {
        if (this.turn !== turn) return;
        if (e.code === "confirm") this.pending = { sql, target };
        else { this.table = null; this.cell = null; this.out = { from: "query", results: [], messages: [], active: 0, error: e.message }; }
      } finally { if (this.turn === turn) this.busy = null; cx.notify(); }
    });
    cx.notify();
  }

  // Opens the Export, Import or New database panel in the place of the editor and the results.
  // A panel that is working can be replaced: its work still finishes in the background.
  openPanel(kind) {
    const scope = this.panelScope(kind);
    if (scope.why) { this.note = { ok: false, text: scope.why }; return; }
    this.form = null; this.note = null;
    this.panel = { kind, scope, what: "both", file: null, busy: null, error: null, done: null };
    this.typing = false; this.handle.focus();
    if (kind === "create") {
      this.fields.newdb.set_value("");
      if (!this.conns.find((c) => c.id === scope.id)?.readonly) this.fields.newdb.focus();
    }
  }

  closePanel() {
    if (this.panel?.busy) return;
    this.panel = null; this.typing = false; this.handle.focus();
  }

  // Creates the named database. The button and enter that call this are the person's yes, so
  // the helper is told `confirmed`.
  createNow(cx) {
    const p = this.panel, scope = p?.scope;
    if (p?.kind !== "create" || p.busy || scope.why) return;
    const conn = this.conns.find((c) => c.id === scope.id), name = this.fields.newdb.value().trim();
    if (!conn || conn.readonly || !name) return;
    p.busy = "Creating…"; p.error = null; p.done = null;
    cx.spawn(async (cx) => {
      let made = null;
      try {
        made = await this.call("create", { id: scope.id, name, confirmed: true }, 120000);
        p.done = made.name;
        // The field is shared by every New database panel: empty it only if this one is still shown.
        if (this.panel === p) this.fields.newdb.set_value("");
      } catch (e) { p.error = e.message; }
      p.busy = null;
      if (!made) { if (this.panel === p) this.follow(true); cx.notify(); return; }
      // The connection's list is read again. The new database is selected and opened only if
      // the person is still on this panel and on this connection: they may have clicked away while it ran.
      this.loadDatabases(conn, cx, (list) => {
        if (this.panel !== p || this.sel?.id !== conn.id || !list.includes(made.name)) return;
        this.open.add(`c:${conn.id}`); this.open.add(`d:${conn.id}/${made.name}`);
        if (!this.tables[`d:${conn.id}/${made.name}`]) this.loadTables(conn, made.name, cx);
        this.select({ kind: "db", id: conn.id, database: made.name });
      });
      if (this.panel === p) this.follow(true);
      cx.notify();
    });
    cx.notify();
  }

  exportNow(cx) {
    const p = this.panel, scope = p?.scope;
    if (!p || p.busy || scope.why) return;
    cx.spawn(async (cx) => {
      try {
        const folder = await pickFolder({ prompt: "Export here" });
        // The selection may have changed while the folder picker was up: then this was not asked for.
        if (!folder || this.panel !== p || p.scope !== scope) return;
        p.busy = "Exporting…"; p.error = null; p.done = null; cx.notify();
        const { id, database, schema, table } = scope;
        p.done = await this.call("export", { id, database, schema, table, what: p.what, folder }, LONG);
      } catch (e) { p.error = e.message; }
      p.busy = null; this.follow(true); cx.notify();
    });
  }

  chooseFile(cx) {
    const p = this.panel, scope = p?.scope;
    if (!p || p.busy || scope.why) return;
    cx.spawn(async (cx) => {
      try {
        const files = await pickFiles({ prompt: "Import" });
        if (files?.length && this.panel === p && p.scope === scope) { p.file = files[0]; p.error = null; p.done = null; }
      } catch (e) { p.error = e.message; }
      cx.notify();
    });
  }

  // Runs the chosen file. The button that calls this is the person's yes.
  importNow(cx) {
    const p = this.panel, scope = p?.scope;
    if (!p?.file || p.busy || scope.why) return;
    p.busy = "Importing…"; p.error = null; p.done = null;
    cx.spawn(async (cx) => {
      try {
        p.done = await this.call("import", { id: scope.id, database: scope.database, file: p.file, confirmed: true }, LONG);
        p.file = null;
        // The tree may have new tables now.
        const key = `d:${scope.id}/${scope.database}`, conn = this.conns.find((c) => c.id === scope.id);
        delete this.tables[key];
        if (conn && this.open.has(key)) this.loadTables(conn, scope.database, cx);
      } catch (e) { p.error = e.message; }
      p.busy = null; this.follow(true); cx.notify();
    });
    cx.notify();
  }

  // The connection form: a new one, or one to change.
  edit(conn) {
    const c = conn ?? { type: "postgres", readonly: false, ssl: false, trustServerCertificate: true };
    this.panel = null;
    this.form = { id: c.id ?? "", type: c.type, readonly: Boolean(c.readonly), ssl: Boolean(c.ssl), trust: c.trustServerCertificate !== false, error: null, sure: false };
    for (const key of ["name", "host", "user", "database"]) this.fields[key].set_value(c[key] ?? "");
    this.fields.port.set_value(c.port ? String(c.port) : "");
    this.fields.password.set_value("");
    this.fields.name.focus();
  }

  closeForm() {
    this.form = null; this.fields.password.set_value("");
    this.typing = false; this.handle.focus();
  }

  save(cx) {
    const f = this.form;
    if (!f || f.saving) return;
    const value = (key) => this.fields[key].value().trim();
    const connection = { id: f.id, type: f.type, name: value("name"), host: value("host"), port: value("port"), user: value("user"), database: value("database"), readonly: f.readonly, ssl: f.ssl, trustServerCertificate: f.trust };
    const password = this.fields.password.value();
    f.saving = true; f.error = null;
    cx.spawn(async (cx) => {
      try {
        const saved = await this.call("save", { connection, ...(password ? { password } : {}) });
        this.conns = await this.call("list");
        this.closeForm();
        // Opening it is the test: the tree shows its databases, or why it cannot connect.
        this.open.add(`c:${saved.id}`);
        for (const key of Object.keys(this.tables)) if (key.startsWith(`d:${saved.id}/`)) delete this.tables[key];
        if (this.sel?.id !== saved.id) this.select({ kind: "conn", id: saved.id });
        this.loadDatabases(saved, cx); this.keep();
      } catch (e) { f.saving = false; f.error = e.message; }
      cx.notify();
    });
    cx.notify();
  }

  remove(cx) {
    const f = this.form;
    if (!f?.id) return;
    if (!f.sure) { f.sure = true; cx.notify(); return; }
    cx.spawn(async (cx) => {
      try {
        await this.call("remove", { id: f.id });
        this.conns = await this.call("list");
        for (const key of [...this.open]) if (key === `c:${f.id}` || key.startsWith(`d:${f.id}/`)) this.open.delete(key);
        if (this.sel?.id === f.id) this.select(null);
        if (this.table?.id === f.id) { this.table = null; this.out = null; }
        this.closeForm(); this.keep();
      } catch (e) { f.error = e.message; f.sure = false; }
      cx.notify();
    });
  }

  // The result on screen: the open table's columns, or the picked result set.
  shown() {
    if (this.table && this.mode === "structure") return this.structure?.columns ? this.structure : null;
    return this.out?.results?.[this.out.active] ?? null;
  }

  copy(cx) {
    const r = this.shown(), c = this.cell;
    if (!r || !c) return;
    const value = r.rows[c.row]?.[c.col];
    cx.write_to_clipboard(value === null || value === undefined ? "NULL" : value);
    this.copied = `${c.row}:${c.col}`;
    cx.notify();
  }

  move(dRow, dCol, cx) {
    const r = this.shown(), c = this.cell;
    if (!r?.rows?.length || !c) return;
    const row = Math.min(r.rows.length - 1, Math.max(0, c.row + dRow)), col = Math.min(r.columns.length - 1, Math.max(0, c.col + dCol));
    this.cell = { row, col }; this.copied = null;
    this.gridScroll.scroll_to_item(row);
    cx.notify();
  }

  // `tip` is what a hover says: why a faded button does nothing, or what a short label left out.
  button(id, label, t, action, { primary = false, danger = false, off = false, tip = null } = {}) {
    return div().id(id).h(26).px(10).flex().flex_none().whitespace_nowrap().items_center().justify_center().rounded(6).border_1().text_size(12)
      .border_color(primary ? t.accent : danger ? t.ansi1 : t.border)
      .when(primary, (e) => e.bg(t.accent).text_color(t.accent_foreground))
      .when(!primary, (e) => e.text_color(danger ? t.ansi1 : t.muted))
      .when(off, (e) => e.opacity(0.45))
      .when(Boolean(tip), (e) => e.tooltip(tip))
      .when(!off, (e) => e.cursor_pointer().hover((s) => (primary ? s.opacity(0.85) : s.bg(t.hover))).on_click(action))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(label);
  }

  // A boundary to drag: "col" between the tree and the rest, "row" between the editor and the results.
  grip(axis, now, t) {
    const row = axis === "row", active = this.drag?.axis === axis;
    return div().id(`dbc-grip-${axis}`).flex_none()
      .when(row, (e) => e.w_full().h(GRIP).border_t(1).cursor_row_resize())
      .when(!row, (e) => e.h_full().w(GRIP).border_l(1).cursor_col_resize())
      .border_color(active ? t.accent : t.border).when(active, (e) => e.bg(t.hover)).hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (e, cx) => {
        this.drag = { axis, at: row ? e.position.y : e.position.x, from: now };
        cx.stop_propagation(); cx.notify();
      });
  }

  treeRow(row, t) {
    const s = this.sel;
    const chosen = row.kind === "table" ? s?.kind === "table" && s.key === row.key
      : row.kind === "db" ? s?.kind === "db" && s.id === row.conn.id && s.database === row.database
      : row.kind === "conn" ? s?.kind === "conn" && s.id === row.conn.id : false;
    const base = h_flex().id(`dbc-${row.key}`).w_full().h(ROW).flex_none().items_center().gap(5).pl(8 + row.depth * 14).pr(8);
    if (row.kind === "info") return base.text_size(12).text_color(row.bad ? t.ansi1 : t.dim).child(div().w(12).flex_none()).child(div().flex_1().min_w(0).truncate().child(row.text.split("\n")[0]));
    const chevron = row.kind === "table" ? div().w(12).flex_none()
      : svg(`${ICONS}/${row.opened ? "chevron-down" : "chevron-right"}.svg`).size(12).flex_none().text_color(t.dim);
    return base.cursor_pointer().when(chosen, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(chevron)
      .when(row.kind === "conn", (e) => e
        .child(div().flex_none().px(4).h(15).flex().items_center().rounded(3).text_size(9).font_semibold().bg(row.conn.type === "mssql" ? fade(t.ansi1, "30") : fade(t.ansi4, "30")).text_color(row.conn.type === "mssql" ? t.ansi1 : t.ansi4).child(TAGS[row.conn.type] ?? "?"))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(row.conn.name))
        .when(row.conn.readonly, (x) => x.child(div().flex_none().text_size(10).text_color(t.dim).child("read-only"))))
      .when(row.kind === "db", (e) => e.child(div().flex_1().min_w(0).truncate().child(row.database)))
      .when(row.kind === "table", (e) => e
        .child(div().flex_1().min_w(0).truncate().text_color(row.item.kind === "view" ? t.muted : t.foreground).child(row.label))
        .when(row.item.kind === "view", (x) => x.child(div().flex_none().text_size(10).text_color(t.dim).child("view"))));
  }

  field(key, label, t, width) {
    return v_flex().gap(4).when(Boolean(width), (e) => e.w(width).flex_none()).when(!width, (e) => e.flex_1().min_w(0))
      .child(div().text_size(11).text_color(t.muted).child(label))
      .child(div().id(`dbc-field-${key}`).h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.input ?? t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(this.fields[key]).h_full().text_size(12).text_color(t.foreground)));
  }

  toggle(id, label, on, t, action) {
    return h_flex().id(id).h(24).gap(8).items_center().cursor_pointer().on_click(action)
      .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1().border_color(on ? t.accent : t.border).when(on, (e) => e.bg(t.accent))
        .when(on, (e) => e.child(svg(`${ICONS}/check.svg`).size(10).text_color(t.accent_foreground))))
      .child(div().text_size(12).child(label));
  }

  formView(t) {
    const f = this.form;
    const kind = (type) => div().id(`dbc-type-${type}`).h(26).px(12).flex().items_center().rounded(6).border_1().text_size(12).cursor_pointer()
      .border_color(f.type === type ? t.accent : t.border).when(f.type === type, (e) => e.bg(t.selected)).text_color(f.type === type ? t.foreground : t.muted)
      .on_click((_e, cx) => { f.type = type; cx.notify(); }).child(KINDS[type]);
    return v_flex().id("dbc-form").size_full().overflow_y_scroll().p(20).child(v_flex().w_full().max_w(520).gap(12)
      .child(div().text_size(15).font_semibold().child(f.id ? "Edit connection" : "New connection"))
      .child(h_flex().gap(8).child(kind("postgres")).child(kind("mssql")))
      .child(this.field("name", "Name", t))
      .child(h_flex().gap(10).child(this.field("host", "Host", t)).child(this.field("port", `Port (default ${f.type === "mssql" ? 1433 : 5432})`, t, 150)))
      .child(h_flex().gap(10).child(this.field("user", "User", t)).child(this.field("password", f.id ? "Password (empty keeps the saved one)" : "Password", t)))
      .child(this.field("database", f.type === "mssql" ? "Database (optional)" : "Database (optional, default postgres)", t))
      .child(this.toggle("dbc-readonly", "Read-only: refuse statements that change data or the schema", f.readonly, t, (_e, cx) => { f.readonly = !f.readonly; cx.notify(); }))
      .child(f.type === "mssql"
        ? this.toggle("dbc-trust", "Trust the server's certificate (needed for a local or self-signed server)", f.trust, t, (_e, cx) => { f.trust = !f.trust; cx.notify(); })
        : this.toggle("dbc-ssl", "Use SSL", f.ssl, t, (_e, cx) => { f.ssl = !f.ssl; cx.notify(); }))
      .child(div().text_size(11).text_color(t.dim).child("The password is kept in the macOS Keychain, not in the connections file."))
      .when(Boolean(f.error), (e) => e.child(div().text_size(12).text_color(t.ansi1).child(f.error ?? "")))
      .child(h_flex().gap(8).pt(4)
        .child(this.button("dbc-save", f.saving ? "Saving…" : "Save and connect", t, (_e, cx) => this.save(cx), { primary: true, off: Boolean(f.saving) }))
        .child(this.button("dbc-cancel", "Cancel", t, (_e, cx) => { this.closeForm(); cx.notify(); }))
        .child(div().flex_1())
        .when(Boolean(f.id), (e) => e.child(this.button("dbc-delete", f.sure ? "Click again to delete" : "Delete", t, (_e, cx) => this.remove(cx), { danger: true })))));
  }

  // The Export, Import or New database panel.
  panelView(t, mono) {
    const p = this.panel, why = p.scope.why, conn = this.conns.find((c) => c.id === p.scope.id), busy = Boolean(p.busy);
    const where = why ? null : `${conn?.name ?? "?"} › ${p.scope.database}${p.scope.table ? " › " + p.scope.label : ""}`;
    const choice = ([value, label]) => div().id(`dbc-what-${value}`).h(26).px(12).flex().items_center().rounded(6).border_1().text_size(12).cursor_pointer()
      .border_color(p.what === value ? t.accent : t.border).when(p.what === value, (e) => e.bg(t.selected)).text_color(p.what === value ? t.foreground : t.muted)
      .on_click((_e, cx) => { if (!busy) { p.what = value; p.done = null; cx.notify(); } }).child(label);
    const line = (text, color = t.muted) => div().text_size(12).text_color(color).child(text);
    const path = (text) => div().font_family(mono).text_size(12).child(text);
    let body = v_flex().w_full().max_w(640).gap(12);
    if (p.kind === "export") {
      body = body
        .child(div().text_size(15).font_semibold().child("Export"))
        .child(why ? line(why, t.blocked) : v_flex().gap(3).child(line(p.scope.table ? (p.scope.view ? "One view" : "One table") : "The whole database: every table")).child(div().child(where)))
        .child(h_flex().gap(8).children(WHATS.map(choice)))
        .child(line(conn?.type === "mssql"
          ? "Writes tables with their columns, defaults, primary keys, indexes and foreign keys. Views, procedures and triggers are not included."
          : "Made with pg_dump, so indexes, keys, sequences and views come along. Needs pg_dump on this machine."))
        .child(line("The file is plain SQL: CREATE TABLE for structure, INSERT for rows. Import reads it back into the same kind of database.", t.dim))
        .child(h_flex().gap(8).pt(4)
          .child(this.button("dbc-export-go", p.busy ?? "Choose a folder and export", t, (_e, cx) => this.exportNow(cx), { primary: true, off: busy || Boolean(why), tip: why }))
          .child(this.button("dbc-panel-close", "Close", t, (_e, cx) => { this.closePanel(); cx.notify(); }, { off: busy })))
        .when(Boolean(p.done), (e) => {
          const d = p.done, copied = this.copied === d.file;
          const facts = [size(d.bytes), d.tables !== null ? `${number(d.tables)} table${d.tables === 1 ? "" : "s"}` : null, d.rows !== null ? `${number(d.rows)} row${d.rows === 1 ? "" : "s"}` : null, `${number(d.ms)} ms`].filter(Boolean).join(" · ");
          return e.child(v_flex().p(12).gap(6).rounded(8).border_1().border_color(t.ansi2)
            .child(div().font_semibold().child("Exported"))
            .child(path(d.file)).child(line(facts))
            .child(h_flex().pt(2).child(this.button("dbc-export-copy", copied ? "Copied" : "Copy path", t, (_e, cx) => { cx.write_to_clipboard(d.file); this.copied = d.file; cx.notify(); }))));
        });
    } else if (p.kind === "create") {
      const name = this.fields.newdb.value().trim();
      body = body
        .child(div().text_size(15).font_semibold().child("New database"))
        .child(why ? line(why, t.blocked) : v_flex().gap(3).child(line("On")).child(div().child(conn?.name ?? "?")))
        .child(line("Creates an empty database with the server's defaults. The name is kept as typed; only spaces at either end are dropped.", t.dim));
      if (conn?.readonly) body = body.child(line(`${conn.name} is read-only: no database is created on it`, t.ansi1));
      else if (!why) body = body.child(this.field("newdb", "New database name", t))
        .child(h_flex().gap(8).pt(4).child(this.button("dbc-create-go", p.busy ?? "Create", t, (_e, cx) => this.createNow(cx), { primary: true, off: busy || !name })));
      body = body
        .when(Boolean(p.done), (e) => e.child(h_flex().p(12).gap(6).rounded(8).border_1().border_color(t.ansi2)
          .child(div().child("Created")).child(div().font_semibold().child(p.done ?? ""))))
        .child(h_flex().child(this.button("dbc-panel-close", "Close", t, (_e, cx) => { this.closePanel(); cx.notify(); }, { off: busy })));
    } else {
      body = body
        .child(div().text_size(15).font_semibold().child("Import"))
        .child(why ? line(why, t.blocked) : v_flex().gap(3).child(line("Into")).child(div().child(where)))
        .child(line(conn?.type === "mssql"
          ? "Runs a .sql file made for SQL Server, batch by batch (GO separates them), in one transaction."
          : "Runs a .sql file made for PostgreSQL in one transaction. A file that loads rows with COPY … FROM stdin needs psql instead."))
        .child(line("If any statement fails the import stops there and everything it did is undone.", t.dim));
      if (conn?.readonly) body = body.child(line(`${conn.name} is read-only: nothing is imported into it.`, t.ansi1));
      else if (p.file) body = body.child(v_flex().p(12).gap(8).rounded(8).border_1().border_color(t.blocked)
        .child(div().font_semibold().child(`Run every statement in this file on ${conn?.name ?? "?"} › ${p.scope.database}?`))
        .child(path(p.file))
        .child(h_flex().gap(8)
          .child(this.button("dbc-import-go", p.busy ?? "Run it", t, (_e, cx) => this.importNow(cx), { danger: true, off: busy }))
          .child(this.button("dbc-import-other", "Choose another file", t, (_e, cx) => this.chooseFile(cx), { off: busy }))));
      else body = body.child(h_flex().gap(8).pt(4).child(this.button("dbc-import-choose", "Choose a .sql file", t, (_e, cx) => this.chooseFile(cx), { primary: true, off: Boolean(why), tip: why })));
      body = body
        .when(Boolean(p.done), (e) => {
          const d = p.done, ran = d.batches !== undefined ? `${number(d.batches)} batch${d.batches === 1 ? "" : "es"}` : `${number(d.statements)} statement${d.statements === 1 ? "" : "s"}`;
          return e.child(v_flex().p(12).gap(6).rounded(8).border_1().border_color(t.ansi2)
            .child(div().font_semibold().child("Imported")).child(line(`${ran} · ${number(d.ms)} ms`)));
        })
        .child(h_flex().child(this.button("dbc-panel-close", "Close", t, (_e, cx) => { this.closePanel(); cx.notify(); }, { off: busy })));
    }
    return v_flex().id("dbc-panel").size_full().overflow_y_scroll().p(20).child(body
      .when(Boolean(p.error), (e) => e.child(v_flex().font_family(mono).text_size(12).text_color(t.ansi1).children((p.error ?? "").split("\n").map((part) => div().min_h(18).child(part || " "))))));
  }

  // The rows and columns of one result, `height` tall.
  grid(r, t, height, zoom, mono, base) {
    const rows = r.rows, widths = r.widths, cell = this.cell;
    const head = h_flex().h(GHEAD).w_full().flex_none().items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(11)
      .child(div().w(NUM_W).flex_none())
      .children(r.columns.map((column, i) => h_flex().w(widths[i]).h_full().flex_none().px(8).gap(6).items_center().border_l(1).border_color(t.border)
        .child(div().flex_none().max_w(widths[i] - 16).truncate().font_semibold().child(column.name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).text_size(10).child(column.type ?? ""))));
    const line = (i) => h_flex().id(`dbc-row-${i}`).w_full().h(GROW).flex_none().when(i % 2 === 1, (e) => e.bg(fade(t.raised, "66"))).hover((s) => s.bg(t.hover))
      .child(div().w(NUM_W).h_full().flex_none().px(6).flex().items_center().justify_end().text_color(t.dim).text_size(10).child(String(base + i + 1)))
      .children(rows[i].map((value, c) => {
        const picked = cell && cell.row === i && cell.col === c;
        return div().w(widths[c]).h_full().flex_none().px(8).flex().items_center().border_l(1).border_color(picked ? t.accent : fade(t.border, "70"))
          .when(picked, (e) => e.bg(t.selected).border_1())
          .child(div().w_full().truncate().when(value === null, (e) => e.text_color(t.dim).italic()).child(value === null ? "NULL" : flat(value)));
      }));
    return div().h(height).w_full().flex_none().relative().font_family(mono).text_size(12)
      .child(div().id("dbc-grid-x").size_full().overflow_x_scrollbar()
        .child(v_flex().id("dbc-grid-in").w_full().min_w(r.total).h_full()
          // Rows in a virtual list report only which row was clicked: the column comes from where the press landed.
          .on_mouse_down("left", (e) => { this.pressX = e.local_position ? e.local_position.x / zoom : null; })
          .child(head)
          .child(div().h(Math.max(GROW, height - GHEAD)).w_full().flex_none()
            .child(v_virtual_list("dbc-rows", rows.length, GROW, (i) => String(i), (range) => {
              const out = [];
              for (let i = range.start; i < range.end; i++) out.push(line(i));
              return out;
            }).track_scroll(this.gridScroll).size_full()
              .on_item_click((key, cx) => {
                let x = (this.pressX ?? -1) - NUM_W, col = -1;
                for (let i = 0; i < widths.length && x >= 0; i++) { if (x < widths[i]) { col = i; break; } x -= widths[i]; }
                this.handle.focus(); this.copied = null;
                this.cell = col < 0 ? null : { row: Number(key), col };
                cx.notify();
              })))))
      .child(Scrollbar.vertical("dbc-rows").viewport_from_layout().absolute().top(GHEAD).right_0().bottom_0().left_0());
  }

  // What a result that has no rows to show says instead.
  said(r) {
    if (!r) return "";
    if (r.affected !== null && r.affected !== undefined) return `${r.command ? r.command + " · " : ""}${number(r.affected)} row${r.affected === 1 ? "" : "s"} affected`;
    return r.command ? `${r.command} · done` : "Done";
  }

  results(t, width, height, zoom, mono) {
    const out = this.out, ask = this.pending, name = (target) => {
      const conn = this.conns.find((c) => c.id === target.id);
      return `${conn?.name ?? "?"}${target.database ? " › " + target.database : ""}`;
    };
    if (ask) return v_flex().h(height).w_full().flex_none().p(14).gap(10)
      .child(v_flex().p(12).gap(8).rounded(8).border_1().border_color(t.blocked)
        .child(div().font_semibold().child(`This changes data or the schema on ${name(ask.target)}. Run it?`))
        .child(div().id("dbc-ask-sql").max_h(Math.max(40, height - 150)).overflow_y_scroll().font_family(mono).text_size(12).text_color(t.muted).child(ask.sql.trim().slice(0, 4000)))
        .child(h_flex().gap(8)
          .child(this.button("dbc-ask-run", "Run it", t, (_e, cx) => this.run(cx, ask), { danger: true }))
          .child(this.button("dbc-ask-cancel", "Cancel", t, (_e, cx) => { this.pending = null; cx.notify(); }))));
    const empty = (text, bad = false) => div().id("dbc-empty").h(height).w_full().flex_none().p(14).overflow_y_scroll().text_size(12).text_color(bad ? t.ansi1 : t.dim)
      .when(bad, (e) => e.font_family(mono)).children(text.split("\n").map((part) => div().min_h(18).child(part || " ")));
    if (!out) return empty(this.busy ?? (this.conns.length ? "Click a table to see its rows, or write SQL above and press Run." : "No connections yet. Press New connection to add one."));

    const table = out.from === "table" ? this.table : null, structure = Boolean(table) && this.mode === "structure";
    const tabs = !table && out.results.length + (out.messages.length ? 1 : 0) > 1;
    const r = this.shown(), cell = r && this.cell ? r.rows[this.cell.row]?.[this.cell.col] : undefined;
    const detail = cell !== undefined, bodyHeight = Math.max(GHEAD + GROW, height - STATUS - (tabs ? TABS : 0) - (detail ? DETAIL : 0));

    let body;
    if (structure && !this.structure) body = empty("Loading…");
    else if (structure && this.structure.error) body = empty(this.structure.error, true);
    else if (!structure && out.error) body = empty(out.error, true);
    else if (!structure && out.active === -1) body = empty(out.messages.join("\n"));
    else if (!r) body = empty("Nothing to show");
    else if (!r.columns.length) body = empty(this.said(r));
    else if (!r.rows.length) body = v_flex().h(bodyHeight).w_full().flex_none().child(this.grid(r, t, GHEAD + GROW, zoom, mono, 0)).child(div().p(14).text_size(12).text_color(t.dim).child("No rows"));
    else body = this.grid(r, t, bodyHeight, zoom, mono, table && !structure ? out.offset : 0);

    const tab = (id, label, on, action) => div().id(id).h(22).px(9).flex().flex_none().items_center().rounded(5).text_size(11).cursor_pointer()
      .when(on, (e) => e.bg(t.selected).text_color(t.foreground)).when(!on, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover))).on_click(action).child(label);

    let status = h_flex().h(STATUS).w_full().flex_none().px(10).gap(8).items_center().border_t(1).border_color(t.border).bg(t.chrome).text_size(11).text_color(t.muted);
    if (table) {
      const shownRows = out.results[0]?.rows.length ?? 0;
      const range = shownRows ? `${number(out.offset + 1)}–${number(out.offset + shownRows)}` : "0";
      status = status
        .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.foreground).child(`${this.conns.find((c) => c.id === table.id)?.name ?? "?"} › ${table.database} › ${table.label}`))
        .child(tab("dbc-mode-data", "Data", !structure, (_e, cx) => { this.mode = "data"; this.cell = null; cx.notify(); }))
        .child(tab("dbc-mode-structure", "Structure", structure, (_e, cx) => this.showStructure(cx)))
        .child(div().flex_1())
        .when(!structure, (e) => e
          .child(div().flex_none().child(`Rows ${range}${this.count !== null ? ` of ${number(this.count)}` : ""}`))
          .child(this.button("dbc-prev", "‹ Prev", t, (_e, cx) => this.page(Math.max(0, out.offset - PAGE), cx), { off: out.offset === 0 || Boolean(this.busy) }).h(20))
          .child(this.button("dbc-next", "Next ›", t, (_e, cx) => this.page(out.offset + PAGE, cx), { off: !out.more || Boolean(this.busy) }).h(20)));
    } else {
      const text = out.error ? "Failed" : out.active === -1 ? `${out.messages.length} message${out.messages.length === 1 ? "" : "s"}`
        : !r ? "" : r.columns.length ? `${number(r.rows.length)} row${r.rows.length === 1 ? "" : "s"}${r.truncated ? ` · only the first ${number(r.rows.length)} are shown` : ""}` : this.said(r);
      status = status.child(div().flex_shrink(1).min_w(0).truncate().when(Boolean(r?.truncated), (e) => e.text_color(t.blocked)).child(text)).child(div().flex_1());
    }
    if (out.ms !== undefined && !structure) status = status.child(div().flex_none().text_color(t.dim).child(`${number(out.ms)} ms`));

    return v_flex().h(height).w_full().flex_none()
      .when(tabs, (e) => e.child(h_flex().id("dbc-tabs").h(TABS).w_full().flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).overflow_x_scroll()
        .children(out.results.map((x, i) => tab(`dbc-tab-${i}`, x.columns.length ? `Result ${i + 1} · ${number(x.rows.length)}${x.truncated ? "+" : ""}` : `${i + 1} · ${this.said(x)}`, out.active === i,
          (_e, cx) => { out.active = i; this.cell = null; cx.notify(); })))
        .when(out.messages.length > 0, (x) => x.child(tab("dbc-tab-messages", `Messages · ${out.messages.length}`, out.active === -1, (_e, cx) => { out.active = -1; this.cell = null; cx.notify(); })))))
      .child(div().h(bodyHeight).w_full().flex_none().overflow_hidden().child(body))
      .when(detail, (e) => {
        const column = r.columns[this.cell.col], done = this.copied === `${this.cell.row}:${this.cell.col}`;
        return e.child(h_flex().h(DETAIL).w_full().flex_none().px(10).py(6).gap(10).items_start().border_t(1).border_color(t.border)
          .child(v_flex().w(150).flex_none().gap(2)
            .child(div().truncate().text_size(11).font_semibold().child(column.name))
            .child(div().truncate().text_size(10).text_color(t.dim).child(column.type || `row ${this.cell.row + 1}`)))
          .child(div().id("dbc-detail").flex_1().min_w(0).h_full().overflow_y_scroll().font_family(mono).text_size(12)
            .when(cell === null, (x) => x.text_color(t.dim).italic()).child(cell === null ? "NULL" : cell.length > 5000 ? cell.slice(0, 5000) + "…" : cell))
          .child(this.button("dbc-copy", done ? "Copied" : "Copy", t, (_e, cx) => this.copy(cx))));
      })
      .child(status);
  }

  render(cx) {
    const t = theme(), look = settings() ?? {}, zoom = Number(look.zoom) || 1, mono = look.font_family ?? look.font ?? "JetBrains Mono";
    const width = (this.size?.width ?? 1000) / zoom, height = (this.size?.height ?? 640) / zoom;
    const body = Math.max(200, height - HEADER);
    const treeW = Math.max(TREE_MIN, Math.min(this.treeW ?? TREE_W, width - GRIP - RIGHT_MIN));
    const rightW = Math.max(100, width - treeW - GRIP);
    const editorH = Math.max(EDITOR_MIN, Math.min(Math.round(body * (this.split ?? SPLIT)), body - BAR - GRIP - RESULT_MIN));
    const resultH = Math.max(60, body - editorH - BAR - GRIP);
    const rows = this.tree(), index = new Map(rows.map((row) => [row.key, row]));
    const sel = this.sel, conn = sel ? this.conns.find((c) => c.id === sel.id) : null;
    const target = this.runTarget(), exp = this.exportScope(), imp = this.importScope(), newDb = this.createScope();
    const narrow = width < NARROW, sep = () => div().flex_none().text_color(t.dim).child("›");
    const part = (text) => div().flex_shrink(1).min_w(0).truncate().child(text);
    const exportLabel = sel?.kind === "table" ? (sel.view ? "Export view" : "Export table") : sel?.kind === "db" ? "Export database" : "Export";
    const noRun = target ? null : "Pick a database first";

    const right = this.form
      ? div().w(rightW).h(body).flex_none().child(this.formView(t))
      : this.panel ? div().w(rightW).h(body).flex_none().child(this.panelView(t, mono))
      : v_flex().w(rightW).h(body).flex_none()
        .child(div().id("dbc-editor").h(editorH).w_full().flex_none().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Editor.new(this.editor).size_full()))
        .child(this.grip("row", editorH, t))
        .child(h_flex().h(BAR).w_full().flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
          .child(this.button("dbc-run", this.busy === "Running…" ? "Running…" : "Run", t, (_e, cx) => this.run(cx), { primary: true, off: Boolean(this.busy) || !target, tip: noRun }))
          .child(div().flex_none().text_size(10).text_color(t.dim).child("⌘↵"))
          .child(conn && target
            ? h_flex().flex_shrink(1).min_w(0).gap(6).items_center().text_size(12)
              .child(div().flex_none().text_color(t.dim).child("on"))
              .child(div().flex_shrink(1).min_w(0).truncate().child(`${conn.name} › ${target.database}`))
              .when(conn.readonly, (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child("read-only")))
            : div().text_size(12).text_color(t.dim).child(conn ? "No database picked" : "Nothing selected"))
          .child(div().flex_1())
          .when(Boolean(this.note), (e) => e.child(div().flex_shrink(1).min_w(0).max_w(520).truncate().text_size(11).text_color(this.note.ok ? t.ansi2 : t.ansi1).child(this.note.text.split("\n")[0]))))
        .child(this.results(t, rightW, resultH, zoom, mono));

    return v_flex().id("db-client").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .key_context(CONTEXT)
      .on_action(RUN, (_e, cx) => { this.run(cx); cx.notify(); })
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_window_mouse_move((e, cx) => {
        const d = this.drag;
        if (!d) return;
        if (e.pressed_button !== "left") { this.drag = null; this.keep(); cx.notify(); return; }
        if (d.axis === "col") this.treeW = d.from + (e.position.x - d.at) / zoom;
        else this.split = Math.min(0.9, Math.max(0.05, (d.from + (e.position.y - d.at) / zoom) / Math.max(1, body)));
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => { if (this.drag) { this.drag = null; this.keep(); cx.notify(); } })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") { this.run(cx); cx.stop_propagation(); return; }
        if (e.key === "escape") {
          if (this.form) this.closeForm();
          else if (this.panel) this.closePanel();
          else if (this.typing) { this.typing = false; this.handle.focus(); }
          else if (this.pending) this.pending = null;
          else this.cell = null;
          cx.stop_propagation(); cx.notify(); return;
        }
        if (this.typing || this.form || this.panel) return;
        if (e.keystroke === "cmd-c" || e.keystroke === "ctrl-c") { this.copy(cx); cx.stop_propagation(); }
        else if (e.key === "down") { this.move(1, 0, cx); cx.stop_propagation(); }
        else if (e.key === "up") { this.move(-1, 0, cx); cx.stop_propagation(); }
        else if (e.key === "left") { this.move(0, -1, cx); cx.stop_propagation(); }
        else if (e.key === "right") { this.move(0, 1, cx); cx.stop_propagation(); }
      })
      .child(h_flex().h(HEADER).w_full().flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        // The selection, spelled out, with the two actions that work on it right beside it.
        .child(conn
          ? h_flex().id("dbc-selection").flex_shrink(1).min_w(0).gap(6).items_center()
            .child(div().flex_none().px(4).h(15).flex().items_center().rounded(3).text_size(9).font_semibold().bg(conn.type === "mssql" ? fade(t.ansi1, "30") : fade(t.ansi4, "30")).text_color(conn.type === "mssql" ? t.ansi1 : t.ansi4).child(TAGS[conn.type] ?? "?"))
            .child(part(conn.name).font_semibold())
            .when(Boolean(conn.readonly), (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child("read-only")))
            .when(Boolean(sel.database), (e) => e.child(sep()).child(part(sel.database)))
            .when(sel.kind === "table", (e) => e.child(sep()).child(part(sel.label)))
          : div().flex_shrink(1).min_w(0).truncate().text_color(t.dim).child(this.conns.length ? "Nothing selected: click a row in the tree" : "DB Client"))
        .child(this.button("dbc-export", narrow ? "Export" : exportLabel, t, (_e, cx) => { this.openPanel("export"); cx.notify(); }, { off: Boolean(exp.why), tip: exp.why ?? (narrow ? exportLabel : null) }))
        .child(this.button("dbc-import", narrow ? "Import" : "Import into database", t, (_e, cx) => { this.openPanel("import"); cx.notify(); }, { off: Boolean(imp.why), tip: imp.why ?? `Runs a .sql file on ${imp.database}` }))
        .child(this.button("dbc-create", narrow ? "Create" : "New database", t, (_e, cx) => { this.openPanel("create"); cx.notify(); }, { off: Boolean(newDb.why), tip: newDb.why ?? (narrow ? "New database" : null) }))
        .child(div().flex_1())
        .child(div().w(1).h(16).flex_none().bg(t.border))
        .child(this.button("dbc-new", narrow ? "New" : "New connection", t, (_e, cx) => { this.edit(null); cx.notify(); }, { tip: narrow ? "New connection" : null }))
        .child(this.button("dbc-edit", narrow ? "Edit" : "Edit connection", t, (_e, cx) => { if (conn) { this.edit(conn); cx.notify(); } }, { off: !conn, tip: conn ? (narrow ? "Edit connection" : null) : "Pick a connection first" }))
        .child(this.button("dbc-refresh", "Refresh", t, (_e, cx) => { this.refresh(cx); cx.notify(); })))
      .child(h_flex().h(body).w_full().flex_none()
        .child(v_flex().w(treeW).h(body).flex_none()
          .child(div().h(FILTER).w_full().flex_none().px(8).flex().items_center()
            .child(div().id("dbc-filter").w_full().h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.filter).h_full().text_size(12).text_color(t.foreground))))
          .child(v_flex().h(body - FILTER).w_full().flex_none().relative()
            .when(Boolean(this.fatal), (e) => e.child(div().p(12).text_size(12).text_color(t.ansi1).child(this.fatal ?? "")))
            .when(!this.fatal && rows.length === 0, (e) => e.child(div().p(12).text_size(12).text_color(t.dim).child(this.ready ? "No connections yet" : "Loading…")))
            .when(!this.fatal && rows.length > 0, (e) => e
              .child(v_virtual_list("dbc-tree", rows.length, ROW, (i) => rows[i].key, (range) => rows.slice(range.start, range.end).map((row) => this.treeRow(row, t)))
                .track_scroll(this.treeScroll).size_full()
                .on_item_click((key, cx) => { const row = index.get(key); if (row) this.click(row, cx); cx.notify(); }))
              .child(Scrollbar.vertical("dbc-tree").viewport_from_layout().absolute().inset_0()))))
        .child(this.grip("col", treeW, t))
        .child(right));
  }
}
