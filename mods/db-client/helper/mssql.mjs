import sql from "mssql";
import { cap, pageSql, batches, mssqlText, MAX_ROWS } from "./lib.mjs";

async function using(conn, secret, database, work) {
  const pool = new sql.ConnectionPool({
    server: conn.host, port: conn.port, user: conn.user, password: secret ?? "",
    database: database || conn.database || undefined,
    connectionTimeout: 8000, requestTimeout: 100000, pool: { max: 1, min: 0 },
    options: { encrypt: true, trustServerCertificate: conn.trustServerCertificate !== false, appName: "herdr-db-client", useUTC: true },
  });
  pool.on("error", () => {});
  await pool.connect();
  try { return await work(pool); } finally { await pool.close().catch(() => {}); }
}

const declared = (column) => {
  const name = column.type?.declaration ?? "";
  if (!name) return "";
  if (/char|binary/.test(name) && column.length) return `${name}(${column.length >= 65535 || column.length < 0 ? "max" : /^n/.test(name) ? column.length / 2 : column.length})`;
  if (/decimal|numeric/.test(name) && column.precision) return `${name}(${column.precision},${column.scale ?? 0})`;
  return name;
};

// Runs one batch as a stream: rows past the limit are counted, not kept.
function run(pool, text, inputs = {}) {
  return new Promise((resolve, reject) => {
    const request = pool.request();
    request.stream = true; request.arrayRowMode = true;
    for (const [name, value] of Object.entries(inputs)) request.input(name, value);
    const results = [], messages = [];
    let current = null, failed = null;
    request.on("recordset", (columns) => {
      const list = Array.isArray(columns) ? columns : Object.values(columns);
      current = { columns: list.map((c) => ({ name: c.name, type: declared(c) })), kinds: list.map((c) => c.type?.declaration ?? ""), rows: [], seen: 0 };
      results.push(current);
    });
    request.on("row", (row) => {
      if (!current) return;
      current.seen++;
      if (current.rows.length < MAX_ROWS) current.rows.push(row.map((value, i) => mssqlText(value, current.kinds[i])));
    });
    request.on("rowsaffected", (n) => { results.push({ affected: n }); current = null; });
    request.on("info", (info) => messages.push(info.message));
    request.on("error", (e) => { failed = failed ?? e; });
    request.on("done", () => (failed ? reject(failed) : resolve({ results, messages })));
    request.query(text);
  });
}

// Folds "rows affected" notes into the result set they belong to, and keeps the ones that stand alone.
function tidy(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (r.columns) {
      const capped = cap(r.rows);
      out.push({ columns: r.columns, rows: capped.rows, command: "", affected: null, truncated: capped.truncated || r.seen > MAX_ROWS });
      if (raw[i + 1] && !raw[i + 1].columns) i++; // the count of the rows just read
    } else out.push({ columns: [], rows: [], command: "", affected: r.affected, truncated: false });
  }
  return out;
}

const read = async (pool, text, inputs) => tidy((await run(pool, text, inputs)).results)[0]?.rows ?? [];

export const databases = (conn, secret) => using(conn, secret, null, async (pool) =>
  (await read(pool, "SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY CASE WHEN database_id > 4 THEN 0 ELSE 1 END, name")).map(([name]) => name));

export const tables = (conn, secret, database) => using(conn, secret, database, async (pool) =>
  (await read(pool, `SELECT s.name, o.name, o.type FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
    WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 ORDER BY CASE WHEN s.name = 'dbo' THEN 0 ELSE 1 END, s.name, o.name`))
    .map(([schema, name, kind]) => ({ schema, name, kind: String(kind).trim() === "V" ? "view" : "table" })));

const COLUMNS = `SELECT c.name,
    t.name + CASE WHEN t.name IN ('varchar', 'char', 'varbinary', 'binary') THEN '(' + IIF(c.max_length = -1, 'max', CAST(c.max_length AS varchar(10))) + ')'
                  WHEN t.name IN ('nvarchar', 'nchar') THEN '(' + IIF(c.max_length = -1, 'max', CAST(c.max_length / 2 AS varchar(10))) + ')'
                  WHEN t.name IN ('decimal', 'numeric') THEN '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')'
                  ELSE '' END,
    c.is_nullable, d.definition,
    CASE WHEN EXISTS (SELECT 1 FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                      WHERE i.is_primary_key = 1 AND i.object_id = c.object_id AND ic.column_id = c.column_id) THEN 1 ELSE 0 END
  FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
  JOIN sys.types t ON t.user_type_id = c.user_type_id LEFT JOIN sys.default_constraints d ON d.object_id = c.default_object_id
  WHERE s.name = @schema AND o.name = @name ORDER BY c.column_id`;

const describe = async (pool, schema, name) => (await read(pool, COLUMNS, { schema, name }))
  .map(([column, type, nullable, fallback, key]) => ({ name: column, type, nullable: nullable === "1", default: fallback, key: key === "1" }));

export const columns = (conn, secret, database, schema, name) => using(conn, secret, database, (pool) => describe(pool, schema, name));

export const rows = (conn, secret, database, schema, name, limit, offset) => using(conn, secret, database, async (pool) => {
  const keys = (await describe(pool, schema, name)).filter((c) => c.key).map((c) => c.name);
  const found = tidy((await run(pool, pageSql("mssql", schema, name, keys, limit, offset))).results)[0]
    ?? { columns: [], rows: [], command: "", affected: null, truncated: false };
  const more = found.rows.length > limit;
  return { ...found, rows: found.rows.slice(0, limit), truncated: false, more };
});

export const count = (conn, secret, database, schema, name) => using(conn, secret, database, async (pool) =>
  Number((await read(pool, `SELECT COUNT_BIG(*) FROM [${schema.replace(/]/g, "]]")}].[${name.replace(/]/g, "]]")}]`))[0][0]));

export const query = (conn, secret, database, text) => using(conn, secret, database, async (pool) => {
  const results = [], messages = [];
  for (const batch of batches(text, "mssql")) {
    const answer = await run(pool, batch);
    results.push(...tidy(answer.results)); messages.push(...answer.messages);
  }
  return { results, messages };
});

export const describeError = (e) => {
  const first = e.precedingErrors?.[0] ?? e;
  const line = first.lineNumber ? `\nLine ${first.lineNumber}` : "";
  if (e.code === "ESOCKET" || e.code === "ETIMEOUT") return `Cannot reach the server: ${e.message}`;
  return `${first.message || String(e)}${line}`;
};
