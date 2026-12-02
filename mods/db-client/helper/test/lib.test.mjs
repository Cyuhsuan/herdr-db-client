import { test } from "node:test";
import assert from "node:assert/strict";
import { blank, statements, batches, readOnly, ident, pageSql, mssqlText, cap, connection, MAX_CELL, goSplitter, mssqlColumn, mssqlLiteral, mssqlType, mssqlCreateTable, mssqlIndexes, mssqlForeignKey, dependencyOrder, lineAt, exportName, linesOf, createDatabase } from "../lib.mjs";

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

const split = (text) => { const s = goSplitter(), out = []; for (const line of text.split("\n")) { const b = s.push(line); if (b) out.push(b); } const last = s.end(); if (last) out.push(last); return out; };

test("goSplitter cuts on GO lines and remembers where each batch starts", () => {
  assert.deepEqual(split("SELECT 1\nGO\n\nSELECT 2\nSELECT 3\ngo ; -- done\nSELECT 4"), [
    { text: "SELECT 1", line: 1 }, { text: "\nSELECT 2\nSELECT 3", line: 3 }, { text: "SELECT 4", line: 7 },
  ]);
});

test("goSplitter leaves a GO inside a string or a comment alone", () => {
  assert.equal(split("INSERT INTO t VALUES (N'a\nGO\nb');\nGO\n/* x\nGO\n*/ SELECT 'it''s'\nGO").length, 2);
  assert.equal(split("SELECT 1 -- it's\nGO\nSELECT 2").length, 2);
});

test("mssqlColumn picks how a column is read and skips what cannot be inserted", () => {
  assert.deepEqual(mssqlColumn({ name: "a", type: "int" }), { read: "[a]", kind: "number" });
  assert.equal(mssqlColumn({ name: "a", type: "decimal" }).read, "CONVERT(varchar(60), [a])");
  assert.equal(mssqlColumn({ name: "a", type: "datetime" }).read, "CONVERT(varchar(40), [a], 126)");
  assert.equal(mssqlColumn({ name: "a", type: "datetime2" }).read, "CONVERT(varchar(40), [a], 121)");
  assert.equal(mssqlColumn({ name: "a", type: "nvarchar" }).kind, "ntext");
  assert.equal(mssqlColumn({ name: "a", type: "varbinary" }).kind, "binary");
  assert.equal(mssqlColumn({ name: "a", type: "xml" }).read, "CONVERT(nvarchar(max), [a])");
  assert.equal(mssqlColumn({ name: "a", type: "timestamp" }), null);
  assert.equal(mssqlColumn({ name: "a", type: "int", computed: "([b]+1)" }), null);
});

test("mssqlLiteral writes each kind of value", () => {
  assert.equal(mssqlLiteral(null, "ntext"), "NULL");
  assert.equal(mssqlLiteral("it's", "ntext"), "N'it''s'");
  assert.equal(mssqlLiteral("2026-01-05", "text"), "'2026-01-05'");
  assert.equal(mssqlLiteral(true, "number"), "1");
  assert.equal(mssqlLiteral("12.50", "number"), "12.50");
  assert.equal(mssqlLiteral(Buffer.from([1, 171]), "binary"), "0x01AB");
  assert.equal(mssqlLiteral(Buffer.alloc(0), "binary"), "0x");
});

test("mssqlType writes lengths the way CREATE TABLE wants them", () => {
  assert.equal(mssqlType({ type: "nvarchar", length: 300 }), "nvarchar(150)");
  assert.equal(mssqlType({ type: "nvarchar", length: -1 }), "nvarchar(max)");
  assert.equal(mssqlType({ type: "varchar", length: 20 }), "varchar(20)");
  assert.equal(mssqlType({ type: "decimal", precision: 18, scale: 2 }), "decimal(18,2)");
  assert.equal(mssqlType({ type: "datetime2", scale: 7 }), "datetime2(7)");
  assert.equal(mssqlType({ type: "int" }), "int");
});

const sample = {
  schema: "dbo", name: "orders",
  columns: [
    { name: "id", type: "int", nullable: false, identity: true, seed: "1", increment: "1" },
    { name: "note", type: "nvarchar", length: 100, nullable: true, default: "(N'x')" },
    { name: "total", type: "decimal", precision: 10, scale: 2, nullable: false },
    { name: "twice", type: "decimal", computed: "([total]*(2))", persisted: true },
  ],
  indexes: [
    { name: "PK_orders", primary: true, clustered: true, columns: [{ name: "id" }] },
    { name: "IX_note", unique: false, clustered: false, filter: "([note] IS NOT NULL)", columns: [{ name: "note", descending: true }, { name: "total", included: true }] },
    { name: "UQ_total", constraint: true, unique: true, clustered: false, columns: [{ name: "total" }] },
  ],
};

test("mssqlCreateTable writes columns, identity, defaults, computed columns and the key", () => {
  assert.equal(mssqlCreateTable(sample), [
    "CREATE TABLE [dbo].[orders] (",
    "  [id] int IDENTITY(1,1) NOT NULL,",
    "  [note] nvarchar(50) NULL DEFAULT (N'x'),",
    "  [total] decimal(10,2) NOT NULL,",
    "  [twice] AS ([total]*(2)) PERSISTED,",
    "  CONSTRAINT [PK_orders] PRIMARY KEY CLUSTERED ([id])",
    ");",
  ].join("\n"));
});

test("mssqlIndexes writes the other indexes and unique constraints", () => {
  assert.deepEqual(mssqlIndexes(sample), [
    "CREATE NONCLUSTERED INDEX [IX_note] ON [dbo].[orders] ([note] DESC) INCLUDE ([total]) WHERE ([note] IS NOT NULL);",
    "ALTER TABLE [dbo].[orders] ADD CONSTRAINT [UQ_total] UNIQUE NONCLUSTERED ([total]);",
  ]);
});

test("mssqlForeignKey writes the reference and its actions", () => {
  assert.equal(mssqlForeignKey({ schema: "dbo", table: "items", name: "FK_a", columns: ["order_id"], refSchema: "dbo", refTable: "orders", refColumns: ["id"], onDelete: "SET_NULL", onUpdate: "NO_ACTION" }),
    "ALTER TABLE [dbo].[items] ADD CONSTRAINT [FK_a] FOREIGN KEY ([order_id]) REFERENCES [dbo].[orders] ([id]) ON DELETE SET NULL;");
});

test("dependencyOrder puts referenced tables first and survives a cycle", () => {
  assert.deepEqual(dependencyOrder(["items", "orders", "users"], [["items", "orders"], ["orders", "users"], ["users", "users"]]), ["users", "orders", "items"]);
  assert.deepEqual(dependencyOrder(["a", "b"], [["a", "b"], ["b", "a"]]), ["a", "b"]);
  // c and d wait on a cycle; once it is broken they still come after what they point to.
  assert.deepEqual(dependencyOrder(["d", "c", "a", "b"], [["a", "b"], ["b", "a"], ["c", "a"], ["d", "c"]]), ["a", "c", "b", "d"]);
});

test("lineAt counts lines up to a position", () => {
  assert.equal(lineAt("a\nb\nc", 0), 1);
  assert.equal(lineAt("a\nb\nc", 4), 3);
});

test("exportName names the file after what is in it", () => {
  const at = new Date(2026, 11, 1, 18, 30, 5);
  assert.equal(exportName({ database: "shop" }, "structure", at), "shop-structure-20261201-183005.sql");
  assert.equal(exportName({ database: "my db", schema: "dbo", table: "訂單/a" }, "both", at), "my_db.dbo.訂單_a-both-20261201-183005.sql");
});

test("linesOf splits on newlines across chunks and keeps carriage returns", async () => {
  const out = [];
  for await (const line of linesOf(["a\r\nb", "b\n", "c\rc\n\nlast"])) out.push(line);
  assert.deepEqual(out, ["a\r", "bb", "c\rc", "", "last"]);
});

test("goSplitter keeps a carriage return inside a string and still sees GO before one", () => {
  assert.deepEqual(split("SELECT N'a\r\nb'\r\nGO\r\nSELECT 2").map((b) => b.text), ["SELECT N'a\r\nb'\r", "SELECT 2"]);
});

test("createDatabase refuses an empty or blank name", () => {
  for (const type of ["postgres", "mssql"]) {
    assert.throws(() => createDatabase(type, ""), { message: "Name is required" });
    assert.throws(() => createDatabase(type, " \t "), { message: "Name is required" });
  }
});

test("createDatabase trims the ends and keeps inner spaces and case", () => {
  const out = createDatabase("postgres", "  My App  ");
  assert.equal(out.name, "My App");
  assert.equal(out.sql, 'CREATE DATABASE "My App"');
});

test("createDatabase refuses a null character", () => {
  assert.throws(() => createDatabase("postgres", "a\0b"), { message: "Name cannot contain a null character" });
  assert.throws(() => createDatabase("mssql", "a\0b"), { message: "Name cannot contain a null character" });
});

test("createDatabase counts PostgreSQL names in UTF-8 bytes, up to 63", () => {
  assert.doesNotThrow(() => createDatabase("postgres", "a".repeat(63)));
  assert.throws(() => createDatabase("postgres", "a".repeat(64)), /allows 63 bytes and this one is 64 /);
  // 22 three-byte characters are 66 bytes, though only 22 characters
  assert.throws(() => createDatabase("postgres", "資".repeat(22)), /this one is 66 /);
  assert.doesNotThrow(() => createDatabase("postgres", "資".repeat(21)));
});

test("createDatabase counts SQL Server names in characters, up to 123", () => {
  assert.doesNotThrow(() => createDatabase("mssql", "a".repeat(123)));
  assert.throws(() => createDatabase("mssql", "a".repeat(124)), { message: "Name is too long: SQL Server allows 123 characters and this one is 124" });
  assert.doesNotThrow(() => createDatabase("mssql", "資".repeat(123)));
});

test("createDatabase quotes the name and doubles the quote character", () => {
  assert.equal(createDatabase("postgres", 'we"ird').sql, 'CREATE DATABASE "we""ird"');
  assert.equal(createDatabase("mssql", "we]ird").sql, "CREATE DATABASE [we]]ird]");
  assert.equal(createDatabase("mssql", "plain").sql, "CREATE DATABASE [plain]");
});
