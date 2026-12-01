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
