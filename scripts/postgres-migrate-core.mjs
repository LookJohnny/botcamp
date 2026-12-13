// The transfer format is the native SQLite schema, not a list of known product tables.
// Virtual FTS tables are logical rows. SQLite shadow B-trees and PG vector indexes are derived.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import { fractionalColumns } from "../services/api/dist/storage/pg-schema.js";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const pageSize = 128;
export const quote = name => '"' + name.replaceAll('"', '""') + '"';
const sha = () => createHash("sha256");
const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const types = new Set(["INTEGER", "REAL", "TEXT", "BLOB"]);

export function checkSQLite(db) {
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok", "SQLite integrity check failed");
  assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined, "SQLite foreign key check failed");
  assert.equal(db.prepare("PRAGMA application_id").get().application_id, 0, "Unexpected application id");
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0, "Unsupported SQLite version marker");
  assert.equal(db.prepare("PRAGMA encoding").get().encoding, "UTF-8", "Unsupported database encoding");
  const has = table => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  for (const table of ["platform_actors", "platform_uploads", "platform_meta"]) {
    assert.ok(has(table), "Not a BotCamp platform snapshot");
  }
  if (has("br_versions")) {
    const versions = db.prepare("SELECT name, version FROM br_versions").all();
    assert.ok(versions.length === 1 && versions[0].name === "core" && versions[0].version === 1,
      "Unsupported BotRank schema version");
  }
  if (has("circle_match_meta")) {
    const version = db.prepare("SELECT version FROM circle_match_meta WHERE name='matcher'").get()?.version;
    assert.ok([1, 2].includes(version), "Unsupported circle matcher version");
  }
}

export function schema(db) {
  const catalog = new Map(db.prepare("PRAGMA main.table_list").all().map(t => [t.name, t]));
  const definitions = db.prepare(`SELECT type AS kind,name,tbl_name,sql AS ddl FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY rowid`).all()
    .filter(d => catalog.get(d.tbl_name)?.type !== "shadow");
  const tables = [];
  for (const def of definitions) {
    assert.ok(identifier.test(def.name) && !def.name.startsWith("__bc_"), "Unsupported SQLite object name");
    if (def.kind !== "table") continue;
    const table = catalog.get(def.name);
    const name = def.name;
    const virtual = table.type === "virtual";
    assert.ok(!virtual || /USING\s+fts5\s*\(/i.test(def.ddl), "Unsupported virtual table");
    const cols = db.prepare(`PRAGMA main.table_info(${quote(name)})`).all();
    const pk = cols.filter(c => c.pk).sort((x, y) => x.pk - y.pk);
    for (const col of cols) {
      if (virtual && !col.type) col.type = "TEXT";
      col.type = col.type.toUpperCase();
      if (col.type === "INTEGER" && fractionalColumns.includes(col.name)) col.type = "REAL";
      assert.ok(identifier.test(col.name) && !col.name.startsWith("__bc_") && types.has(col.type),
        "Unsupported column in " + name);
    }
    assert.ok(virtual || cols.length === table.ncol, "Unexpected hidden SQLite columns in " + name);
    const alias = !table.wr && pk.length === 1 && pk[0].type === "INTEGER" ? pk[0].name : null;
    if (!alias && !table.wr) cols.unshift({ name: "__bc_rowid", type: "INTEGER" });
    const sort = table.wr ? pk : [cols.find(c => c.name === (alias ?? "__bc_rowid"))];
    const sequence = /\bAUTOINCREMENT\b/i.test(def.ddl);
    const dependencies = db.prepare(`PRAGMA main.foreign_key_list(${quote(name)})`).all()
      .map(row => row.table).filter(other => other !== name);
    tables.push({ name, cols, alias, sort, sequence, dependencies, def });
  }
  // PG requires all referenced relations to exist when a table is created.
  const ready = new Set();
  const ordered = [];
  while (ordered.length < tables.length) {
    const item = tables.find(t => !ready.has(t.name) && t.dependencies.every(d => ready.has(d)));
    assert.ok(item, "Unresolved or cyclic cross-table foreign keys");
    ordered.push(item);
    ready.add(item.name);
  }
  const rest = definitions.filter(d => d.kind !== "table");
  return { tables: ordered, rest, definitions };
}

const sqlName = col => col.name === "__bc_rowid" ? "rowid" : quote(col.name);

function select(table, pg) {
  const columns = table.cols.map(col => {
    const id = quote(col.name);
    if (pg) return id;
    // Node SQLite truncates text at a NUL. Reading bytes first allows a lossless UTF-8 check.
    if (col.type === "TEXT") return `CAST(${id} AS BLOB) AS ${id}`;
    return sqlName(col) + " AS " + id;
  });
  const order = table.sort.map(col => {
    const suffix = col.type === "TEXT" ? (pg ? ' COLLATE "C"' : " COLLATE BINARY") : "";
    return (pg ? quote(col.name) : sqlName(col)) + suffix;
  });
  return `SELECT ${columns.join(",")} FROM ${quote(table.name)} ORDER BY ${order.join(",")}`;
}

function* sqliteRows(db, table) {
  const statement = db.prepare(select(table, false));
  statement.setReadBigInts(true);
  for (const row of statement.iterate()) yield row;
}

function* pgRows(run, table) {
  run("DECLARE bc_transfer NO SCROLL CURSOR FOR " + select(table, true));
  for (;;) {
    const rows = run("FETCH FORWARD " + pageSize + " FROM bc_transfer");
    yield* rows;
    if (rows.length < pageSize) break;
  }
  run("CLOSE bc_transfer");
}

function values(row, table, pg) {
  return table.cols.map(col => {
    let value = row[col.name];
    if (value === null) return null;
    if (col.type === "TEXT" && !pg) value = utf8.decode(value);
    if (col.type === "REAL" && typeof value === "bigint" && Number.isSafeInteger(Number(value))) value = Number(value);
    if (col.type === "INTEGER" && typeof value === "number" && Number.isSafeInteger(value)) value = BigInt(value);
    const valid =
      (col.type === "BLOB" && value instanceof Uint8Array) ||
      (col.type === "TEXT" && typeof value === "string" && !value.includes("\0")) ||
      (col.type === "INTEGER" && typeof value === "bigint") ||
      (col.type === "REAL" && Number.isFinite(value));
    assert.ok(valid, "Unsupported or lossy value at " + table.name + "." + col.name);
    return value;
  });
}

// Prefix each field with its byte length. NULL, empty buffers and empty strings stay distinct.
function hashRow(hash, cells) {
  let bytes = 0;
  for (const value of cells) {
    if (value === null) {
      hash.update("-1:");
      continue;
    }
    const data = value instanceof Uint8Array ? value : String(value);
    const length = Buffer.byteLength(data);
    bytes += length;
    hash.update(length + ":").update(data);
  }
  return bytes;
}

function hashTable(table) {
  return sha().update(JSON.stringify([table.name, table.cols.map(c => [c.name, c.type])]));
}

function writePage(run, table, rows) {
  const cols = table.cols.map(col => quote(col.name));
  const alias = table.alias && table.cols.findIndex(c => c.name === table.alias);
  if (table.alias) cols.push('"__bc_rowid"');
  const params = [];
  const groups = rows.map(cells => {
    if (table.alias) cells.push(cells[alias]);
    return "(" + cells.map(v => "$" + params.push(v)).join(",") + ")";
  });
  run(`INSERT INTO ${quote(table.name)} (${cols.join(",")}) VALUES ${groups.join(",")}`, params);
}

function transferTable(db, run, table, mode) {
  const fromPg = mode === "export";
  const insert = fromPg ? db.prepare(`INSERT INTO ${quote(table.name)}
    (${table.cols.map(sqlName).join(",")}) VALUES (${table.cols.map(() => "?").join(",")})`) : null;
  let count = 0, bytes = 0;
  const sourceHash = hashTable(table), targetHash = hashTable(table);
  const pending = [];
  for (const row of fromPg ? pgRows(run, table) : sqliteRows(db, table)) {
    const cells = values(row, table, fromPg);
    bytes += hashRow(sourceHash, cells);
    count++;
    if (fromPg) insert.run(...cells);
    if (mode === "import") {
      pending.push(cells);
      if (pending.length >= pageSize || bytes >= 2_000_000) {
        writePage(run, table, pending);
        pending.length = 0;
        bytes = 0;
      }
    }
  }
  if (pending.length) writePage(run, table, pending);
  let copied = 0;
  for (const row of fromPg ? sqliteRows(db, table) : pgRows(run, table)) {
    hashRow(targetHash, values(row, table, !fromPg));
    copied++;
  }
  const digest = sourceHash.digest("hex");
  assert.equal(count, copied, "Row count mismatch in " + table.name);
  assert.equal(digest, targetHash.digest("hex"), "Row digest mismatch in " + table.name);
  return { name: table.name, count, digest };
}

export function transfer(db, run, tables, mode) {
  const rows = tables.map(t => transferTable(db, run, t, mode)).sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { tableCount: rows.length, rowCount: rows.reduce((all, t) => all + t.count, 0),
    dataSha256: sha().update(JSON.stringify(rows)).digest("hex"), tables: rows };
}

export function checkPgSchema(run, tables) {
  // Refuse silent partial restores if a new PG feature has no corresponding SQLite DDL.
  const actual = run(`SELECT c.relname AS name,a.attname AS col,format_type(a.atttypid,a.atttypmod) AS type
    FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind IN ('r','p')
      AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`);
  const columns = new Map();
  for (const { name, col, type } of actual) {
    if (name.startsWith("__bc_") || name === "botrank_vectors" || name === "region_revisions") continue;
    if (!columns.has(name)) columns.set(name, new Map());
    columns.get(name).set(col, type);
  }
  assert.equal(columns.size, tables.length, "Unmapped PostgreSQL tables");
  const typeMap = { INTEGER: "bigint", REAL: "double precision", BLOB: "bytea", TEXT: "text" };
  for (const t of tables) {
    const current = columns.get(t.name);
    assert.ok(current, "Missing PG table " + t.name);
    assert.equal(current.get("__bc_rowid"), "bigint", "Missing row identity on " + t.name);
    for (const c of t.cols) {
      assert.equal(current.get(c.name), typeMap[c.type], "Incompatible PG column " + t.name + "." + c.name);
      current.delete(c.name);
    }
    current.delete("__bc_rowid");
    current.delete("__bc_fts");
    assert.equal(current.size, 0, "Unmapped PG columns in " + t.name);
  }
}

export function checkSequences(db, run, tables, mode) {
  const identities = run(`SELECT t.relname AS name, a.attname AS col, s.relname AS seq
    FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
    JOIN pg_class s ON s.oid=pg_get_serial_sequence(format('%I.%I',current_schema(),t.relname),a.attname)::regclass
    WHERE t.relnamespace=current_schema()::regnamespace AND t.relkind='r' AND a.attidentity<>''`);
  const names = new Map(identities.map(i => [i.name + "." + i.col, i.seq]));
  let checked = 0;
  for (const t of tables) {
    for (const col of t.alias ? ["__bc_rowid", t.alias] : ["__bc_rowid"]) {
      const seq = names.get(t.name + "." + col);
      assert.ok(seq, "Missing identity sequence for " + t.name + "." + col);
      const highest = BigInt(run(`SELECT greatest(coalesce(max(${quote(col)}),0),0) AS n FROM ${quote(t.name)}`)[0].n);
      let required = highest;
      const auto = col === t.alias && t.sequence;
      if (auto && mode !== "export") {
        const statement = db.prepare("SELECT seq FROM sqlite_sequence WHERE name=?");
        statement.setReadBigInts(true);
        const cursor = statement.get(t.name)?.seq ?? 0n;
        assert.ok(cursor >= highest, "SQLite sequence behind rows in " + t.name);
        required = cursor;
      }
      if (mode === "import") {
        run("SELECT setval($1::regclass, $2::bigint, $3::boolean)",
          [quote(seq), required || 1n, required ? "true" : "false"]);
      }
      const position = run(`SELECT last_value,is_called FROM ${quote(seq)}`)[0];
      // Relay v1 requires contiguous committed sequence numbers. PG nextval() advances
      // even when a transaction rolls back. Regional inbox ids and singleton keys are also explicit.
      const explicit = col === t.alias && (t.name.startsWith("region_") || col === "singleton");
      const last = explicit ? highest : position.is_called ? BigInt(position.last_value) : 0n;
      assert.ok(last >= required && last < 9223372036854775807n, "Invalid or exhausted sequence for " + t.name);
      // AUTOINCREMENT remembers deleted ids. A rollback must not reuse them.
      if (auto && mode === "export" && last) {
        db.prepare("DELETE FROM sqlite_sequence WHERE name=?").run(t.name);
        db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)").run(t.name, last);
      }
      checked++;
    }
  }
  return checked;
}

export function checkCatalog(run, model) {
  const registry = run(`SELECT kind,name,tbl_name,ddl FROM __bc_sqlite_schema ORDER BY kind,name`);
  const key = entry => entry.kind + "." + entry.name.toLowerCase();
  const required = model.definitions.map(key).sort();
  assert.deepEqual(registry.map(key).sort(), required, "Incomplete SQLite schema registry");
  const actual = new Set(run(`SELECT CASE c.relkind WHEN 'v' THEN 'view' WHEN 'i' THEN 'index'
      ELSE 'table' END AS kind,c.relname AS name FROM pg_class c
    WHERE c.relnamespace=current_schema()::regnamespace AND c.relkind IN ('r','v','i')
    UNION ALL SELECT 'trigger',t.tgname FROM pg_trigger t JOIN pg_class c ON t.tgrelid=c.oid
    WHERE c.relnamespace=current_schema()::regnamespace AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')`).map(key));
  for (const object of required) assert.ok(actual.has(object), "Missing or disabled PG object " + object);
  return { objects: required.length, ddlSha256: sha().update(JSON.stringify(registry)).digest("hex") };
}
