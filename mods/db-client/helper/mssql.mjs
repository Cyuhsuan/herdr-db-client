import sql from "mssql";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { once } from "node:events";
import { cap, pageSql, batches, mssqlText, MAX_ROWS, ident, goSplitter, mssqlColumn, mssqlLiteral, mssqlCreateTable, mssqlIndexes, mssqlForeignKey, dependencyOrder, linesOf } from "./lib.mjs";

const LONG = 590000; // an export or import may run almost as long as the mod waits for the helper

async function using(conn, secret, database, work, requestTimeout = 100000) {
  const pool = new sql.ConnectionPool({
    server: conn.host, port: conn.port, user: conn.user, password: secret ?? "",
    database: database || conn.database || undefined,
    connectionTimeout: 8000, requestTimeout, pool: { max: 1, min: 0 },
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
function run(pool, text, inputs = {}, max = MAX_ROWS) {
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
      if (current.rows.length < max) current.rows.push(row.map((value, i) => mssqlText(value, current.kinds[i])));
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

// Every row of a catalog query, as text. For metadata, which is never large but can pass the display limit.
const all = async (pool, text, inputs) => (await run(pool, text, inputs, Infinity)).results.find((r) => r.columns)?.rows ?? [];

export const databases = (conn, secret) => using(conn, secret, null, async (pool) =>
  (await read(pool, "SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY CASE WHEN database_id > 4 THEN 0 ELSE 1 END, name")).map(([name]) => name));

// A plain batch with no transaction around it, as CREATE DATABASE requires.
export const createDatabase = (conn, secret, text) => using(conn, secret, null, async (pool) => {
  await run(pool, text);
  return null;
});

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

// ---- export ----

const ONE = "AND s.name = @schema AND t.name = @name";

// The user tables in scope, with their columns and indexes, and the foreign keys that start in them.
async function catalog(pool, scope) {
  const inputs = scope.table ? { schema: scope.schema, name: scope.table } : {}, only = scope.table ? ONE : "";
  const tables = new Map(), key = (schema, name) => `${schema}\u0000${name}`;
  const columns = await all(pool, `SELECT s.name, t.name, c.name, ty.name, c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity,
      CONVERT(varchar(40), ic.seed_value), CONVERT(varchar(40), ic.increment_value), dc.definition, cc.definition, cc.is_persisted
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id JOIN sys.columns c ON c.object_id = t.object_id
    JOIN sys.types ty ON ty.user_type_id = c.user_type_id
    LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
    LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
    LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
    WHERE t.is_ms_shipped = 0 ${only} ORDER BY s.name, t.name, c.column_id`, inputs);
  for (const [schema, name, column, type, length, precision, scale, nullable, identity, seed, increment, fallback, computed, persisted] of columns) {
    if (!tables.has(key(schema, name))) tables.set(key(schema, name), { schema, name, columns: [], indexes: [] });
    tables.get(key(schema, name)).columns.push({
      name: column, type, length: Number(length), precision: Number(precision), scale: Number(scale), nullable: nullable === "1",
      identity: identity === "1", seed, increment, default: fallback, computed, persisted: persisted === "1",
    });
  }
  const indexes = await all(pool, `SELECT s.name, t.name, i.name, i.type, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.filter_definition,
      c.name, ic.is_descending_key, ic.is_included_column
    FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id JOIN sys.schemas s ON s.schema_id = t.schema_id
    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE i.type IN (1, 2) AND i.is_hypothetical = 0 AND t.is_ms_shipped = 0 ${only}
    ORDER BY s.name, t.name, i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id`, inputs);
  for (const [schema, name, index, type, unique, primary, constraint, filter, column, descending, included] of indexes) {
    const table = tables.get(key(schema, name));
    if (!table) continue;
    let found = table.indexes.find((i) => i.name === index);
    if (!found) table.indexes.push(found = { name: index, clustered: type === "1", unique: unique === "1", primary: primary === "1", constraint: constraint === "1", filter, columns: [] });
    found.columns.push({ name: column, descending: descending === "1", included: included === "1" });
  }
  const keys = new Map();
  const foreign = await all(pool, `SELECT s.name, t.name, fk.name, rs.name, rt.name, pc.name, rc.name, fk.delete_referential_action_desc, fk.update_referential_action_desc
    FROM sys.foreign_keys fk JOIN sys.tables t ON t.object_id = fk.parent_object_id JOIN sys.schemas s ON s.schema_id = t.schema_id
    JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
    JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
    WHERE t.is_ms_shipped = 0 ${only} ORDER BY s.name, t.name, fk.name, fkc.constraint_column_id`, inputs);
  for (const [schema, table, name, refSchema, refTable, column, refColumn, onDelete, onUpdate] of foreign) {
    const id = `${key(schema, table)}\u0000${name}`;
    if (!keys.has(id)) keys.set(id, { schema, table, name, refSchema, refTable, columns: [], refColumns: [], onDelete, onUpdate });
    keys.get(id).columns.push(column); keys.get(id).refColumns.push(refColumn);
  }
  return { tables: [...tables.values()], keys: [...keys.values()] };
}

// Writes one table's rows as INSERT statements, 100 rows each, waiting whenever the file falls behind.
function dumpRows(pool, table, out) {
  const kept = table.columns.map((c) => ({ c, how: mssqlColumn(c) })).filter((x) => x.how);
  const target = `${ident("mssql", table.schema)}.${ident("mssql", table.name)}`;
  if (!kept.length) return Promise.resolve(0);
  const head = `INSERT INTO ${target} (${kept.map((x) => ident("mssql", x.c.name)).join(", ")}) VALUES\n`;
  const identity = table.columns.some((c) => c.identity);
  return new Promise((resolve, reject) => {
    const request = pool.request();
    request.stream = true; request.arrayRowMode = true;
    let pending = [], rows = 0, statements = 0, failed = null, opened = false;
    const flush = () => {
      if (!pending.length) return true;
      let text = "";
      if (!opened) { opened = true; if (identity) text += `SET IDENTITY_INSERT ${target} ON;\n`; }
      text += `${head}${pending.join(",\n")};\n`;
      pending = [];
      // A batch every 20 statements keeps any one batch small for the server that reads it back.
      // IDENTITY_INSERT lasts for the session, so it carries across them.
      if (++statements % 20 === 0) text += "GO\n";
      return out.write(text);
    };
    request.on("row", (row) => {
      rows++;
      pending.push(`(${row.map((value, i) => mssqlLiteral(value, kept[i].how.kind)).join(", ")})`);
      if (pending.length >= 100 && !flush()) { request.pause(); out.once("drain", () => request.resume()); }
    });
    request.on("error", (e) => { failed = failed ?? e; });
    request.on("done", () => {
      if (failed) return reject(failed);
      flush();
      if (opened && identity) out.write(`SET IDENTITY_INSERT ${target} OFF;\n`);
      if (opened) out.write("GO\n\n");
      resolve(rows);
    });
    request.query(`SELECT ${kept.map((x) => x.how.read).join(", ")} FROM ${target}`);
  });
}

// Writes the scope's structure, data, or both to `file` as a script of GO-separated batches.
export const exportTo = (conn, secret, scope, what, file) => using(conn, secret, scope.database, async (pool) => {
  const { tables, keys } = await catalog(pool, scope);
  if (!tables.length) throw new Error(scope.table ? "That table was not found (views are not exported)" : "This database has no tables to export");
  const structure = what !== "data", data = what !== "structure";
  const out = createWriteStream(`${file}.part`, { encoding: "utf8" });
  const failure = once(out, "error").then(([e]) => { throw e; });
  let rows = 0;
  const work = (async () => {
    out.write(`-- SQL Server export of ${scope.database}${scope.table ? `.${scope.schema}.${scope.table}` : ""}: ${what === "both" ? "structure and data" : what}\n-- Made by db-client. Batches are separated by GO.\n\n`);
    if (structure) {
      for (const schema of new Set(tables.map((t) => t.schema))) {
        if (schema !== "dbo") out.write(`IF SCHEMA_ID(N'${schema.replace(/'/g, "''")}') IS NULL EXEC(N'CREATE SCHEMA ${ident("mssql", schema).replace(/'/g, "''")}');\nGO\n`);
      }
      for (const table of tables) out.write(`${mssqlCreateTable(table)}\nGO\n\n`);
    }
    if (data) {
      // With the foreign keys already in place (a data-only file), a table must come after the ones it points to.
      const name = (schema, table) => `${schema}\u0000${table}`, byName = new Map(tables.map((t) => [name(t.schema, t.name), t]));
      const order = dependencyOrder([...byName.keys()], keys.map((k) => [name(k.schema, k.table), name(k.refSchema, k.refTable)]));
      // A data-only file goes into tables whose foreign keys exist, and ordering cannot satisfy keys that
      // form a cycle. So the keys are switched off while the rows go in, then switched back on with a
      // check of every row: a row that breaks one fails the import there, and the import rolls back.
      const guard = !structure && keys.length > 0, each = (clause) => order.map((id) => `ALTER TABLE ${ident("mssql", byName.get(id).schema)}.${ident("mssql", byName.get(id).name)} ${clause};`).join("\n");
      if (guard) out.write(`${each("NOCHECK CONSTRAINT ALL")}\nGO\n\n`);
      for (const id of order) rows += await dumpRows(pool, byName.get(id), out);
      if (guard) out.write(`${each("WITH CHECK CHECK CONSTRAINT ALL")}\nGO\n`);
    }
    if (structure) {
      // After the data: indexes build once, and foreign keys never see a half-filled table.
      for (const table of tables) { const list = mssqlIndexes(table); if (list.length) out.write(`${list.join("\n")}\nGO\n\n`); }
      if (keys.length) out.write(`${keys.map(mssqlForeignKey).join("\n")}\nGO\n`);
    }
    out.end();
    await once(out, "finish");
  })();
  try { await Promise.race([work, failure]); }
  catch (e) { out.destroy(); await rm(`${file}.part`, { force: true }); throw e; }
  await rename(`${file}.part`, file);
  return { file, tables: tables.length, rows: data ? rows : null, bytes: (await stat(file)).size };
}, LONG);

// ---- import ----

// Runs a script batch by batch on one session and stops at the first batch that fails.
// Batches already run stay: a script with GO in it cannot be one transaction.
export const importFrom = (conn, secret, database, file) => using(conn, secret, database, async (pool) => {
  const splitter = goSplitter();
  // One session for the whole script: temp tables and IDENTITY_INSERT carry from batch to batch.
  const transaction = new sql.Transaction(pool);
  let done = 0;
  const runBatch = async (batch) => {
    try { await new sql.Request(transaction).batch(batch.text); done++; }
    catch (e) {
      const first = e.precedingErrors?.[0] ?? e, line = batch.line + (first.lineNumber ? first.lineNumber - 1 : 0);
      const error = new Error(`Line ${line}: ${first.message || String(e)}`);
      error.partial = true;
      throw error;
    }
  };
  await transaction.begin();
  const source = createReadStream(file, { encoding: "utf8" });
  try {
    for await (const line of linesOf(source)) { const batch = splitter.push(line); if (batch) await runBatch(batch); }
    const last = splitter.end();
    if (last) await runBatch(last);
    await transaction.commit();
  } catch (e) {
    source.destroy();
    await transaction.rollback().catch(() => {});
    if (e.partial) throw new Error(`${e.message}\nNothing was changed: the import was rolled back.`);
    throw e;
  }
  return { batches: done };
}, LONG);
