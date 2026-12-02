#!/usr/bin/env node
// The db-client mod's hands: `node db.mjs <command> '<json>'` does one thing and prints
// one JSON object, { ok: true, data } or { ok: false, error, code? }.
//
//   list                                              the saved connections, without passwords
//   save      { connection, password? }               adds or replaces one; no password keeps the old one
//   remove    { id }
//   test      { id }                                  connects and lists the databases
//   databases { id }
//   tables    { id, database }
//   columns   { id, database, schema, table }
//   rows      { id, database, schema, table, limit, offset }
//   count     { id, database, schema, table }
//   query     { id, database, sql, confirmed? }       code "confirm" asks the person first, "readonly" refuses
//   export    { id, database, schema?, table?, what, folder }   what: "structure" | "data" | "both"; writes a .sql file there
//   import    { id, database, file, confirmed? }      runs a .sql file; the same two codes as query
//   create    { id, name, confirmed? }                makes a database; "input" for a bad name, then "readonly", then "confirm"

import * as store from "./store.mjs";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { readOnly, exportName, createDatabase } from "./lib.mjs";

const drivers = { postgres: () => import("./postgres.mjs"), mssql: () => import("./mssql.mjs") };

class Refusal extends Error { constructor(code, message) { super(message); this.code = code; } }

async function main(command, a) {
  if (command === "list") return store.list();
  if (command === "save") return store.save(a.connection, a.password);
  if (command === "remove") return store.remove(a.id);

  const conn = store.find(a.id);
  const driver = await drivers[conn.type]();
  const secret = store.password(conn.id);
  const started = Date.now();
  try {
    if (command === "test" || command === "databases") return await driver.databases(conn, secret);
    if (command === "tables") return await driver.tables(conn, secret, a.database);
    if (command === "columns") return await driver.columns(conn, secret, a.database, a.schema, a.table);
    if (command === "rows") return { ...(await driver.rows(conn, secret, a.database, a.schema, a.table, a.limit ?? 100, a.offset ?? 0)), ms: Date.now() - started };
    if (command === "count") return await driver.count(conn, secret, a.database, a.schema, a.table);
    if (command === "query") {
      if (!readOnly(a.sql, conn.type)) {
        if (conn.readonly) throw new Refusal("readonly", `${conn.name} is read-only: only statements that read are run on it`);
        if (!a.confirmed) throw new Refusal("confirm", "This changes data or the schema");
      }
      return { ...(await driver.query(conn, secret, a.database, a.sql)), ms: Date.now() - started };
    }
    if (command === "export") {
      if (!["structure", "data", "both"].includes(a.what)) throw new Refusal("input", "Choose structure, data or both");
      if (!a.database) throw new Refusal("input", "Pick a database to export");
      if (!a.folder || !existsSync(a.folder) || !statSync(a.folder).isDirectory()) throw new Refusal("input", "That folder does not exist");
      const scope = { database: a.database, schema: a.schema, table: a.table };
      return { ...(await driver.exportTo(conn, secret, scope, a.what, join(a.folder, exportName(scope, a.what)))), ms: Date.now() - started };
    }
    if (command === "create") {
      let made;
      try { made = createDatabase(conn.type, a.name); } catch (e) { throw new Refusal("input", e.message); }
      if (conn.readonly) throw new Refusal("readonly", `${conn.name} is read-only: no database is created on it`);
      if (!a.confirmed) throw new Refusal("confirm", "This creates a database");
      await driver.createDatabase(conn, secret, made.sql);
      return { name: made.name, ms: Date.now() - started };
    }
    if (command === "import") {
      if (!a.file || !existsSync(a.file) || !statSync(a.file).isFile()) throw new Refusal("input", "That file does not exist");
      if (conn.readonly) throw new Refusal("readonly", `${conn.name} is read-only: nothing is imported into it`);
      if (!a.confirmed) throw new Refusal("confirm", "An import changes data or the schema");
      return { ...(await driver.importFrom(conn, secret, a.database, a.file)), ms: Date.now() - started };
    }
  } catch (e) {
    if (e instanceof Refusal || /rolled back\.$/.test(e.message ?? "")) throw e;
    throw new Error(driver.describeError(e));
  }
  throw new Error(`Unknown command: ${command}`);
}

const [command, json] = process.argv.slice(2);
let reply;
try { reply = { ok: true, data: await main(command, json ? JSON.parse(json) : {}) }; }
catch (e) { reply = { ok: false, error: e.message || String(e), ...(e.code && e instanceof Refusal ? { code: e.code } : {}) }; }
process.stdout.write(JSON.stringify(reply), () => process.exit(0));
