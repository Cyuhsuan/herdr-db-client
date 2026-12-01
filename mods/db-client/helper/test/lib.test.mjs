import { test } from "node:test";
import assert from "node:assert/strict";
import { blank, statements, batches, readOnly, ident, pageSql, mssqlText, cap, connection, MAX_CELL } from "../lib.mjs";

test("blank keeps length and removes comments, strings and quoted names", () => {
  const sql = "SELECT 'drop; table' AS \"update\", [delete] -- insert\n/* create /* nested */ x */ FROM t";
  const out = blank(sql, "mssql");
  assert.equal(out.length, sql.length);
  assert.equal(out.replace(/\s+/g, " ").trim(), "SELECT AS , FROM t");
});

test("blank handles doubled quotes, E strings and dollar quoting", () => {
  assert.equal(blank("SELECT 'it''s; x', 1", "postgres").replace(/\s+/g, " "), "SELECT , 1");
  assert.equal(blank("SELECT E'a\\'; drop', 2", "postgres").replace(/\s+/g, " "), "SELECT E , 2");
  assert.equal(blank("SELECT $tag$ delete; $x$ $tag$, 3", "postgres").replace(/\s+/g, " "), "SELECT , 3");
});

test("statements split on top-level semicolons only", () => {
  const list = statements("SELECT ';' ; ; UPDATE t SET a = 1;", "postgres");
  assert.deepEqual(list.map((s) => s.text), ["SELECT ';'", "UPDATE t SET a = 1"]);
});

test("batches split SQL Server scripts on GO lines", () => {
  assert.deepEqual(batches("SELECT 1\nGO\nSELECT 'x\nGO\ny'\n go ;\n", "mssql"), ["SELECT 1", "SELECT 'x\nGO\ny'"]);
  assert.deepEqual(batches("SELECT 1\nGO\nSELECT 2", "postgres"), ["SELECT 1\nGO\nSELECT 2"]);
});

test("readOnly accepts plain reads", () => {
  for (const sql of [
    "select * from t", "  -- note\nSELECT 1;", "WITH a AS (SELECT 1) SELECT * FROM a", "EXPLAIN ANALYZE SELECT 1",
    "SHOW search_path", "SELECT 'delete from t'", 'SELECT "update" FROM t', "DECLARE @n int = 3; SELECT @n", "",
    "SELECT updated_at, deleted FROM t",
  ]) assert.equal(readOnly(sql, sql.includes("@") ? "mssql" : "postgres"), true, sql);
});

test("readOnly treats writes and anything unknown as writes", () => {
  for (const sql of [
    "UPDATE t SET a = 1", "delete from t", "SELECT 1; DROP TABLE t", "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
    "EXPLAIN ANALYZE DELETE FROM t", "SELECT * INTO backup FROM t", "EXEC sp_who", "SET ROLE admin", "BEGIN; SELECT 1; COMMIT",
    "CALL refresh()", "TRUNCATE t", "SELECT 1\nGO\nDROP TABLE t",
  ]) assert.equal(readOnly(sql, sql.includes("GO") || sql.includes("EXEC") ? "mssql" : "postgres"), false, sql);
});

test("a bracketed name hides a write word only on SQL Server", () => {
  assert.equal(readOnly("SELECT [delete] FROM t", "mssql"), true);
});

test("ident quotes for each database", () => {
  assert.equal(ident("postgres", 'a"b'), '"a""b"');
  assert.equal(ident("mssql", "a]b"), "[a]]b]");
});

test("pageSql orders by the key and asks for one extra row", () => {
  assert.equal(pageSql("postgres", "public", "users", ["id"], 100, 200), 'SELECT * FROM "public"."users" ORDER BY "id" LIMIT 101 OFFSET 200');
  assert.equal(pageSql("postgres", "s", "t", [], 100, 0), 'SELECT * FROM "s"."t" LIMIT 101 OFFSET 0');
  assert.equal(pageSql("mssql", "dbo", "Orders", ["a", "b"], 50, 50), "SELECT * FROM [dbo].[Orders] ORDER BY [a], [b] OFFSET 50 ROWS FETCH NEXT 51 ROWS ONLY");
  assert.equal(pageSql("mssql", "dbo", "T", [], 100, 0), "SELECT * FROM [dbo].[T] ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY");
});

test("mssqlText formats by column type", () => {
  const d = new Date(Date.UTC(2026, 0, 5, 9, 3, 7, 120));
  assert.equal(mssqlText(d, "datetime"), "2026-01-05 09:03:07.120");
  assert.equal(mssqlText(new Date(Date.UTC(2026, 0, 5, 9, 3, 7)), "datetime2"), "2026-01-05 09:03:07");
  assert.equal(mssqlText(d, "date"), "2026-01-05");
  assert.equal(mssqlText(d, "time"), "09:03:07.120");
  assert.equal(mssqlText(true, "bit"), "1");
  assert.equal(mssqlText(Buffer.from([1, 171]), "varbinary"), "0x01AB");
  assert.equal(mssqlText(null, "int"), null);
  assert.equal(mssqlText(12.5, "decimal"), "12.5");
});

test("cap limits rows, cell length and total size", () => {
  const many = Array.from({ length: 5 }, (_, i) => [String(i), null]);
  assert.deepEqual(cap(many, 3), { rows: [["0", null], ["1", null], ["2", null]], truncated: true });
  assert.equal(cap(many, 5).truncated, false);
  const long = cap([["x".repeat(MAX_CELL + 10)]]).rows[0][0];
  assert.equal(long.length, MAX_CELL + 1);
  assert.equal(cap([["a".repeat(100)], ["b".repeat(100)]], 10, 400).rows.length, 1);
});

test("connection checks the form and fills defaults", () => {
  assert.deepEqual(connection({ type: "postgres", name: " a ", host: "h", user: "u", port: "" }),
    { id: "", name: "a", type: "postgres", host: "h", port: 5432, user: "u", database: "", readonly: false, ssl: false });
  assert.equal(connection({ type: "mssql", name: "a", host: "h", user: "u" }).port, 1433);
  assert.equal(connection({ type: "mssql", name: "a", host: "h", user: "u" }).trustServerCertificate, true);
  assert.throws(() => connection({ type: "mysql", name: "a", host: "h", user: "u" }), /type/);
  assert.throws(() => connection({ type: "postgres", name: "", host: "h", user: "u" }), /Name/);
  assert.throws(() => connection({ type: "postgres", name: "a", host: "h", user: "u", port: "abc" }), /Port/);
});
