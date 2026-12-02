import pg from "pg";
import Cursor from "pg-cursor";
import { spawn, execFileSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { readFile, rename, rm, stat } from "node:fs/promises";
import { once } from "node:events";
import { cap, pageSql, statements, lineAt, linesOf, MAX_ROWS } from "./lib.mjs";

// Every value arrives as the text the server wrote, as psql shows it.
const raw = { getTypeParser: () => (value) => value };
const BOOL = 16;

async function open(conn, secret, database, timeout = 100000) {
  const client = new pg.Client({
    host: conn.host, port: conn.port, user: conn.user, password: secret ?? undefined,
    database: database || conn.database || "postgres",
    ssl: conn.ssl ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 8000, statement_timeout: timeout, application_name: "herdr-db-client", types: raw,
  });
  await client.connect();
  // The server refuses writes on a read-only connection, whatever the statement looks like.
  if (conn.readonly) await client.query("SET default_transaction_read_only = on");
  return client;
}

async function using(conn, secret, database, work, timeout) {
  const client = await open(conn, secret, database, timeout);
  try { return await work(client); } finally { await client.end().catch(() => {}); }
}

const table = (client, text, values = []) => client.query({ text, values, rowMode: "array" }).then((r) => r.rows);

async function typeNames(client, fields) {
  const ids = [...new Set(fields.map((f) => f.dataTypeID))].filter(Boolean);
  if (!ids.length) return new Map();
  const rows = await table(client, "SELECT oid::text, format_type(oid, NULL) FROM pg_type WHERE oid = ANY($1::oid[])", [ids]);
  return new Map(rows.map(([oid, name]) => [Number(oid), name]));
}

async function shape(client, result, rows, more) {
  const fields = result.fields ?? [];
  if (!fields.length) return { columns: [], rows: [], command: result.command ?? "", affected: result.rowCount ?? null, truncated: false };
  const names = await typeNames(client, fields);
  const bools = fields.map((f) => f.dataTypeID === BOOL);
  const cells = rows.map((row) => row.map((v, i) => (bools[i] && v !== null ? (v === "t" ? "true" : "false") : v)));
  const capped = cap(cells);
  return {
    columns: fields.map((f) => ({ name: f.name, type: names.get(f.dataTypeID) ?? "" })),
    rows: capped.rows, command: result.command ?? "", affected: null, truncated: capped.truncated || more,
  };
}

export const databases = (conn, secret) => using(conn, secret, null, async (client) =>
  (await table(client, "SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname")).map(([name]) => name));

// CREATE DATABASE cannot run inside a transaction block, so this sends one plain statement:
// no parameters (a simple query) and no BEGIN.
export const createDatabase = (conn, secret, text) => using(conn, secret, null, async (client) => {
  await client.query(text);
  return null;
});

export const tables = (conn, secret, database) => using(conn, secret, database, async (client) =>
  (await table(client, `SELECT n.nspname, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
    ORDER BY (n.nspname <> 'public'), n.nspname, c.relname`))
    .map(([schema, name, kind]) => ({ schema, name, kind: kind === "v" || kind === "m" ? "view" : "table" })));

const COLUMNS = `SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
    EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey))
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`;

const describe = async (client, schema, name) => (await table(client, COLUMNS, [schema, name]))
  .map(([column, type, nullable, fallback, key]) => ({ name: column, type, nullable: nullable === "t", default: fallback, key: key === "t" }));

export const columns = (conn, secret, database, schema, name) => using(conn, secret, database, (client) => describe(client, schema, name));

export const rows = (conn, secret, database, schema, name, limit, offset) => using(conn, secret, database, async (client) => {
  const keys = (await describe(client, schema, name)).filter((c) => c.key).map((c) => c.name);
  const result = await client.query({ text: pageSql("postgres", schema, name, keys, limit, offset), rowMode: "array" });
  const more = result.rows.length > limit;
  const out = await shape(client, result, result.rows.slice(0, limit), false);
  return { ...out, more };
});

export const count = (conn, secret, database, schema, name) => using(conn, secret, database, async (client) =>
  Number((await table(client, `SELECT count(*) FROM "${schema.replace(/"/g, '""')}"."${name.replace(/"/g, '""')}"`))[0][0]));

// One statement goes through a cursor, so a huge table costs only the rows shown.
function viaCursor(client, text) {
  return new Promise((resolve, reject) => {
    const cursor = client.query(new Cursor(text, [], { rowMode: "array", types: raw }));
    cursor.read(MAX_ROWS + 1, (error, list, result) => {
      cursor.close(() => (error ? reject(error) : resolve({ result, list })));
    });
  });
}

export const query = (conn, secret, database, sql) => using(conn, secret, database, async (client) => {
  const notices = [];
  client.on("notice", (n) => notices.push(n.message));
  const list = statements(sql, "postgres");
  const results = [];
  if (list.length === 1) {
    const { result, list: found } = await viaCursor(client, list[0].text);
    const out = await shape(client, result, found.slice(0, MAX_ROWS), found.length > MAX_ROWS);
    if (!out.columns.length) out.affected = result.rowCount ?? null;
    results.push(out);
  } else if (list.length > 1) {
    const answer = await client.query({ text: sql, rowMode: "array" });
    for (const result of Array.isArray(answer) ? answer : [answer]) {
      const out = await shape(client, result, result.rows ?? [], false);
      if (!out.columns.length) out.affected = result.rowCount ?? null;
      results.push(out);
    }
  }
  return { results, messages: notices };
});

export const describeError = (e) => {
  const parts = [e.message || String(e)];
  if (e.detail) parts.push(e.detail);
  if (e.hint) parts.push(`Hint: ${e.hint}`);
  if (e.position) parts.push(`At character ${e.position}`);
  if (e.code === "ECONNREFUSED") return `Cannot reach the server: ${e.message}`;
  return parts.join("\n");
};

// ---- export ----

// pg_dump, from PATH or where Homebrew and Postgres.app put it.
function findDump() {
  const places = ["pg_dump", "/opt/homebrew/opt/libpq/bin/pg_dump", "/opt/homebrew/bin/pg_dump", "/usr/local/opt/libpq/bin/pg_dump", "/usr/local/bin/pg_dump", "/Applications/Postgres.app/Contents/Versions/latest/bin/pg_dump"];
  for (const place of places) {
    if (place.includes("/") && !existsSync(place)) continue;
    try { return { path: place, help: execFileSync(place, ["--help"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) }; } catch { }
  }
  throw new Error("pg_dump was not found. Install it (brew install libpq) to export from PostgreSQL.");
}

// Writes the scope's structure, data, or both to `file` with pg_dump, rows as INSERT statements.
export async function exportTo(conn, secret, scope, what, file) {
  const dump = findDump();
  const args = ["--host", conn.host, "--port", String(conn.port), "--username", conn.user, "--dbname", scope.database, "--no-password", "--no-owner", "--no-privileges"];
  if (what === "structure") args.push("--schema-only");
  else { args.push("--rows-per-insert=200"); if (what === "data") args.push("--data-only"); }
  if (dump.help.includes("--no-statistics")) args.push("--no-statistics");
  const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
  if (scope.table) args.push("--table", `${quote(scope.schema)}.${quote(scope.table)}`);
  const child = spawn(dump.path, args, { env: { ...process.env, PGPASSWORD: secret ?? "", PGSSLMODE: conn.ssl ? "require" : "prefer", PGCONNECT_TIMEOUT: "8" }, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stderr.on("data", (chunk) => { if (said.length < 8000) said += chunk; });
  const out = createWriteStream(`${file}.part`, { encoding: "utf8" });
  try {
    const exited = once(child, "close");
    // pg_dump wraps its output in psql's \restrict and \unrestrict commands, which only psql understands.
    child.stdout.setEncoding("utf8");
    for await (const line of linesOf(child.stdout)) {
      if (/^\\(un)?restrict\b/.test(line)) continue;
      if (!out.write(line + "\n")) await once(out, "drain");
    }
    const [code] = await exited;
    if (code !== 0) throw new Error(said.trim().split("\n").filter((l) => !/^pg_dump: (warning|detail|hint):/.test(l)).slice(0, 4).join("\n") || `pg_dump stopped with code ${code}`);
    out.end();
    await once(out, "finish");
  } catch (e) { child.kill(); out.destroy(); await rm(`${file}.part`, { force: true }); throw e; }
  await rename(`${file}.part`, file);
  return { file, tables: null, rows: null, bytes: (await stat(file)).size };
}

// ---- import ----

// Runs the whole file in one transaction: it all applies, or none of it does.
export const importFrom = (conn, secret, database, file) => using(conn, secret, database, async (client) => {
  const text = await readFile(file, "utf8");
  await client.query("BEGIN");
  try {
    const answer = await client.query(text);
    await client.query("COMMIT");
    return { statements: Array.isArray(answer) ? answer.length : 1 };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    const where = e.position ? `Line ${lineAt(text, Number(e.position) - 1)}: ` : "";
    throw new Error(`${where}${e.message}${e.detail ? `\n${e.detail}` : ""}\nNothing was changed: the import was rolled back.`);
  }
}, 590000);
