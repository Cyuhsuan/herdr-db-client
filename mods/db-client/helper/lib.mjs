// Pure helpers: no database, no files. Covered by test/lib.test.mjs.

export const MAX_ROWS = 1000; // rows shown per result set
export const MAX_CELL = 20000; // characters kept per cell
export const MAX_BYTES = 6 * 1024 * 1024; // the mod's exec reads at most 8 MiB of output

const READ_FIRST = new Set(["SELECT", "WITH", "SHOW", "EXPLAIN", "VALUES", "TABLE", "DECLARE", "PRINT"]);
const WRITE_WORDS = new Set([
  "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "DROP", "ALTER", "CREATE", "TRUNCATE", "GRANT", "REVOKE", "DENY",
  "EXEC", "EXECUTE", "CALL", "INTO", "COPY", "DO", "REINDEX", "VACUUM", "CLUSTER", "REFRESH", "COMMENT", "LOCK",
  "BACKUP", "RESTORE", "DBCC", "KILL", "SHUTDOWN", "BULK", "RECONFIGURE", "IMPORT", "LOAD", "RENAME", "DISCARD", "RESET",
]);

// Replaces comments, strings and quoted names with spaces, so what is left is only
// keywords, bare names and punctuation. Positions are kept: the output is as long as the input.
export function blank(sql, type) {
  const out = sql.split("");
  const n = sql.length;
  const wipe = (from, to) => { for (let k = from; k < to && k < n; k++) if (out[k] !== "\n") out[k] = " "; };
  let i = 0;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === "-" && d === "-") {
      let j = sql.indexOf("\n", i); if (j < 0) j = n;
      wipe(i, j); i = j;
    } else if (c === "/" && d === "*") {
      let depth = 1, j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") { depth++; j += 2; }
        else if (sql[j] === "*" && sql[j + 1] === "/") { depth--; j += 2; }
        else j++;
      }
      wipe(i, j); i = j;
    } else if (c === "'") {
      // PostgreSQL E'..' strings take backslash escapes; '' is a quote in both.
      const escapes = type === "postgres" && i > 0 && /[eE]/.test(sql[i - 1]) && !/[A-Za-z0-9_]/.test(sql[i - 2] ?? " ");
      let j = i + 1;
      while (j < n) {
        if (escapes && sql[j] === "\\") { j += 2; continue; }
        if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 2; continue; } j++; break; }
        j++;
      }
      wipe(i, j); i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < n) { if (sql[j] === '"') { if (sql[j + 1] === '"') { j += 2; continue; } j++; break; } j++; }
      wipe(i, j); i = j;
    } else if (c === "[" && type === "mssql") {
      let j = i + 1;
      while (j < n) { if (sql[j] === "]") { if (sql[j + 1] === "]") { j += 2; continue; } j++; break; } j++; }
      wipe(i, j); i = j;
    } else if (c === "$" && type === "postgres") {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 64));
      if (tag && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? " ")) {
        let j = sql.indexOf(tag[0], i + tag[0].length);
        j = j < 0 ? n : j + tag[0].length;
        wipe(i, j); i = j;
      } else i++;
    } else i++;
  }
  return out.join("");
}

// Splits on top-level semicolons. Empty statements are dropped.
export function statements(sql, type) {
  const clean = blank(sql, type), out = [];
  let from = 0;
  for (let i = 0; i <= clean.length; i++) {
    if (i === clean.length || clean[i] === ";") {
      if (clean.slice(from, i).trim()) out.push({ text: sql.slice(from, i).trim(), clean: clean.slice(from, i) });
      from = i + 1;
    }
  }
  return out;
}

// SQL Server tools split a script into batches on lines that say only GO; the server itself does not know the word.
export function batches(sql, type) {
  if (type !== "mssql") return [sql];
  const clean = blank(sql, type).split("\n"), lines = sql.split("\n"), out = [];
  let current = [];
  lines.forEach((line, i) => {
    if (/^\s*GO\s*;?\s*$/i.test(clean[i])) { out.push(current.join("\n")); current = []; }
    else current.push(line);
  });
  out.push(current.join("\n"));
  return out.filter((b) => b.trim());
}

// True only when every statement plainly reads. Anything unrecognized counts as a write.
export function readOnly(sql, type) {
  const list = batches(sql, type).flatMap((b) => statements(b, type));
  if (!list.length) return true;
  return list.every(({ clean }) => {
    const words = (clean.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((w) => w.toUpperCase());
    return words.length > 0 && READ_FIRST.has(words[0]) && !words.some((w) => WRITE_WORDS.has(w));
  });
}

export function ident(type, name) {
  return type === "mssql" ? `[${String(name).replace(/]/g, "]]")}]` : `"${String(name).replace(/"/g, '""')}"`;
}

// Checks a new database's name and builds the CREATE DATABASE text. The name is kept as typed
// (only the ends are trimmed) and always quoted. See docs/adr/0001-keep-database-name-as-typed.md.
// SQL Server stops at 123, not 128: without a log file name the server appends a suffix to the name.
export function createDatabase(type, input) {
  const name = String(input ?? "").trim();
  if (!name) throw new Error("Name is required");
  if (name.includes("\0")) throw new Error("Name cannot contain a null character");
  if (type === "mssql") {
    if (name.length > 123) throw new Error(`Name is too long: SQL Server allows 123 characters and this one is ${name.length}`);
  } else {
    const bytes = new TextEncoder().encode(name).length;
    if (bytes > 63) throw new Error(`Name is too long: PostgreSQL allows 63 bytes and this one is ${bytes} (a non-ASCII character takes 2 to 4)`);
  }
  return { name, sql: `CREATE DATABASE ${ident(type, name)}` };
}

// One page of a table, ordered by its primary key when it has one. Asks for one row
// more than the page, so the caller knows whether another page follows.
export function pageSql(type, schema, table, keys, limit, offset) {
  const from = `${ident(type, schema)}.${ident(type, table)}`;
  const n = Math.max(1, Math.floor(limit)) + 1, skip = Math.max(0, Math.floor(offset));
  const order = keys.length ? keys.map((k) => ident(type, k)).join(", ") : null;
  if (type === "mssql") return `SELECT * FROM ${from} ORDER BY ${order ?? "(SELECT NULL)"} OFFSET ${skip} ROWS FETCH NEXT ${n} ROWS ONLY`;
  return `SELECT * FROM ${from}${order ? ` ORDER BY ${order}` : ""} LIMIT ${n} OFFSET ${skip}`;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");

// A SQL Server value as text. The driver reads date and time types as UTC Dates holding the stored wall time.
export function mssqlText(value, declaration) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "Invalid date";
    const date = `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`;
    const ms = value.getUTCMilliseconds();
    const time = `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}${ms ? "." + pad(ms, 3) : ""}`;
    if (declaration === "date") return date;
    if (declaration === "time") return time;
    if (declaration === "datetimeoffset") return `${date} ${time} +00:00`;
    return `${date} ${time}`;
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value instanceof Uint8Array) return "0x" + Buffer.from(value).toString("hex").toUpperCase();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function clip(text) {
  if (text === null || text === undefined) return null;
  const s = String(text);
  return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + "…" : s;
}

// Keeps at most `max` rows and stays under the output size the mod can read.
export function cap(rows, max = MAX_ROWS, budget = MAX_BYTES) {
  const out = [];
  let bytes = 0, truncated = rows.length > max;
  for (const row of rows.slice(0, max)) {
    const cells = row.map(clip);
    bytes += cells.reduce((sum, cell) => sum + (cell === null ? 5 : cell.length * 3 + 3), 2);
    if (bytes > budget) { truncated = true; break; }
    out.push(cells);
  }
  return { rows: out, truncated };
}

// Checks what the mod's form sends before it is saved. Returns the cleaned connection.
export function connection(input) {
  const type = input?.type;
  if (type !== "postgres" && type !== "mssql") throw new Error("type must be postgres or mssql");
  const name = String(input.name ?? "").trim(), host = String(input.host ?? "").trim(), user = String(input.user ?? "").trim();
  if (!name) throw new Error("Name is required");
  if (!host) throw new Error("Host is required");
  if (!user) throw new Error("User is required");
  const port = input.port === "" || input.port === undefined || input.port === null ? (type === "mssql" ? 1433 : 5432) : Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port must be a number from 1 to 65535");
  const out = { id: String(input.id ?? ""), name, type, host, port, user, database: String(input.database ?? "").trim(), readonly: Boolean(input.readonly) };
  if (type === "mssql") out.trustServerCertificate = input.trustServerCertificate !== false;
  else out.ssl = Boolean(input.ssl);
  return out;
}

// ---- export and import ----

// Splits a SQL Server script into batches on lines that say only GO, a line at a time, so a
// big file never has to be held whole. A GO inside a string or a block comment is not one.
export function goSplitter() {
  let lines = [], first = 1, at = 0, inString = false, depth = 0;
  const flush = () => {
    const text = lines.join("\n"), from = first;
    lines = []; first = at + 1;
    return text.trim() ? { text, line: from } : null;
  };
  return {
    // Gives a finished batch when this line ends one, else null.
    push(line) {
      at++;
      const plain = !inString && depth === 0;
      if (plain && /^\s*GO\s*;?\s*(--.*)?$/i.test(line)) return flush();
      for (let i = 0; i < line.length; i++) {
        const c = line[i], d = line[i + 1];
        if (inString) { if (c === "'") { if (d === "'") i++; else inString = false; } }
        else if (depth > 0) { if (c === "*" && d === "/") { depth--; i++; } else if (c === "/" && d === "*") { depth++; i++; } }
        else if (c === "'") inString = true;
        else if (c === "/" && d === "*") { depth++; i++; }
        else if (c === "-" && d === "-") break;
      }
      lines.push(line);
      return null;
    },
    end() { return flush(); },
  };
}

// How each SQL Server column is read for an export and written back as a literal.
// `read` is the expression to select; `kind` says how its value becomes SQL text. null: left out.
export function mssqlColumn(column) {
  const name = ident("mssql", column.name), type = column.type;
  if (column.computed || type === "timestamp" || type === "rowversion") return null;
  if (["tinyint", "smallint", "int", "bigint", "bit"].includes(type)) return { read: name, kind: "number" };
  if (["decimal", "numeric"].includes(type)) return { read: `CONVERT(varchar(60), ${name})`, kind: "number" };
  if (["money", "smallmoney"].includes(type)) return { read: `CONVERT(varchar(60), ${name}, 2)`, kind: "number" };
  if (["float", "real"].includes(type)) return { read: `CONVERT(varchar(60), ${name}, 3)`, kind: "number" };
  // The ISO form with a T is read the same under every language setting; the older datetime types need it.
  if (["datetime", "smalldatetime"].includes(type)) return { read: `CONVERT(varchar(40), ${name}, 126)`, kind: "text" };
  if (["date", "time", "datetime2", "datetimeoffset"].includes(type)) return { read: `CONVERT(varchar(40), ${name}, 121)`, kind: "text" };
  if (["binary", "varbinary", "image"].includes(type)) return { read: name, kind: "binary" };
  if (["char", "varchar", "text"].includes(type)) return { read: name, kind: "text" };
  if (type === "uniqueidentifier") return { read: `CONVERT(char(36), ${name})`, kind: "text" };
  if (["nchar", "nvarchar", "ntext", "sysname"].includes(type)) return { read: name, kind: "ntext" };
  return { read: `CONVERT(nvarchar(max), ${name})`, kind: "ntext" }; // xml, and anything else that has a text form
}

export function mssqlLiteral(value, kind) {
  if (value === null || value === undefined) return "NULL";
  if (kind === "binary") return "0x" + Buffer.from(value).toString("hex").toUpperCase();
  if (kind === "number") return typeof value === "boolean" ? (value ? "1" : "0") : String(value).trim();
  const quoted = "'" + String(value).replace(/'/g, "''") + "'";
  return kind === "ntext" ? "N" + quoted : quoted;
}

// A column's type as CREATE TABLE writes it. `length` is in bytes, as sys.columns keeps it.
export function mssqlType(c) {
  const t = c.type, size = (n) => (n < 0 ? "max" : String(n));
  if (["varchar", "char", "varbinary", "binary"].includes(t)) return `${t}(${size(c.length)})`;
  if (["nvarchar", "nchar"].includes(t)) return `${t}(${c.length < 0 ? "max" : c.length / 2})`;
  if (["decimal", "numeric"].includes(t)) return `${t}(${c.precision},${c.scale})`;
  if (["datetime2", "time", "datetimeoffset"].includes(t)) return `${t}(${c.scale})`;
  return t;
}

// CREATE TABLE with its columns and primary key. `table` is { schema, name, columns, indexes }.
export function mssqlCreateTable(table) {
  const lines = table.columns.map((c) => {
    if (c.computed) return `  ${ident("mssql", c.name)} AS ${c.computed}${c.persisted ? " PERSISTED" : ""}`;
    return `  ${ident("mssql", c.name)} ${mssqlType(c)}${c.identity ? ` IDENTITY(${c.seed ?? 1},${c.increment ?? 1})` : ""} ${c.nullable ? "NULL" : "NOT NULL"}${c.default ? ` DEFAULT ${c.default}` : ""}`;
  });
  const key = table.indexes.find((i) => i.primary);
  if (key) lines.push(`  CONSTRAINT ${ident("mssql", key.name)} PRIMARY KEY ${key.clustered ? "CLUSTERED" : "NONCLUSTERED"} (${keyColumns(key)})`);
  return `CREATE TABLE ${ident("mssql", table.schema)}.${ident("mssql", table.name)} (\n${lines.join(",\n")}\n);`;
}

const keyColumns = (index) => index.columns.filter((c) => !c.included).map((c) => `${ident("mssql", c.name)}${c.descending ? " DESC" : ""}`).join(", ");

// The table's other indexes and unique constraints, one statement each.
export function mssqlIndexes(table) {
  const on = `${ident("mssql", table.schema)}.${ident("mssql", table.name)}`;
  return table.indexes.filter((i) => !i.primary).map((i) => {
    if (i.constraint) return `ALTER TABLE ${on} ADD CONSTRAINT ${ident("mssql", i.name)} UNIQUE ${i.clustered ? "CLUSTERED" : "NONCLUSTERED"} (${keyColumns(i)});`;
    const included = i.columns.filter((c) => c.included).map((c) => ident("mssql", c.name));
    return `CREATE ${i.unique ? "UNIQUE " : ""}${i.clustered ? "CLUSTERED" : "NONCLUSTERED"} INDEX ${ident("mssql", i.name)} ON ${on} (${keyColumns(i)})`
      + `${included.length ? ` INCLUDE (${included.join(", ")})` : ""}${i.filter ? ` WHERE ${i.filter}` : ""};`;
  });
}

export function mssqlForeignKey(k) {
  const q = (n) => ident("mssql", n), action = (a) => String(a).replace(/_/g, " ");
  return `ALTER TABLE ${q(k.schema)}.${q(k.table)} ADD CONSTRAINT ${q(k.name)} FOREIGN KEY (${k.columns.map(q).join(", ")})`
    + ` REFERENCES ${q(k.refSchema)}.${q(k.refTable)} (${k.refColumns.map(q).join(", ")})`
    + `${k.onDelete !== "NO_ACTION" ? ` ON DELETE ${action(k.onDelete)}` : ""}${k.onUpdate !== "NO_ACTION" ? ` ON UPDATE ${action(k.onUpdate)}` : ""};`;
}

// Orders tables so one that others point to comes first, for a data-only import into
// tables whose foreign keys already exist. A cycle is broken at its first table.
export function dependencyOrder(names, edges) {
  const waits = new Map(names.map((n) => [n, new Set()]));
  for (const [from, to] of edges) if (from !== to && waits.has(from) && waits.has(to)) waits.get(from).add(to);
  const out = [], left = new Set(names);
  while (left.size) {
    const ready = [...left].filter((n) => [...waits.get(n)].every((d) => !left.has(d)));
    // Nothing is free: a cycle. Walk the waits until a table comes round again; that one is on
    // the cycle, so let it through and carry on. The tables waiting on the cycle still come after it.
    let pick = ready;
    if (!pick.length) {
      const seen = new Set();
      let at = [...left][0];
      while (!seen.has(at)) { seen.add(at); at = [...waits.get(at)].find((d) => left.has(d)); }
      pick = [at];
    }
    for (const n of pick) { out.push(n); left.delete(n); }
  }
  return out;
}

// The line a character position falls on, from 1.
export function lineAt(text, position) {
  let line = 1;
  for (let i = 0; i < position && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const safe = (name) => String(name).replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 80);

// "shop.public.users-data-20261201-183000.sql"
export function exportName(scope, what, now = new Date()) {
  const stamp = `${pad(now.getFullYear(), 4)}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const parts = [scope.database, ...(scope.table ? [scope.schema, scope.table] : [])].map(safe);
  return `${parts.join(".")}-${what}-${stamp}.sql`;
}

// The lines of a text stream, split on \n only. A \r stays where it is: inside a string
// literal it is data, and a line reader that drops it would change the value.
export async function* linesOf(stream) {
  let rest = "";
  for await (const chunk of stream) {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop();
    for (const part of parts) yield part;
  }
  if (rest) yield rest;
}
