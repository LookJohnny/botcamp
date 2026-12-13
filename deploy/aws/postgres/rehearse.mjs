#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, createReadStream, existsSync, mkdtempSync,
  openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";
import { parseArgs } from "node:util";

// Only these names enter SQL. No source DDL, table names or user data are executed.
const tables = {
  region_home: "singleton region peer_origin",
  region_accounts: "actor gid alias summary",
  region_outbox: "seq id payload state done attempts retry_after enqueued_at lane",
  region_inbox: "seq id digest state lane",
  region_projects: "id owner local peer title host state last_event updated",
  region_messages: "id project outbound body sent",
  region_requests: "owner request fingerprint",
  region_suggestions: "id project body",
  region_dispatch: "event project action round",
  region_decisions: "owner destination action project fingerprint decided",
  region_work_rounds: "project_id round owner_id host state due",
};
const verifier = resolve(import.meta.dirname, "../../../services/api/dist/cli.js");
let stage = "arguments";
function check(ok) {
  if (!ok) throw new Error(stage);
}
function run(cmd, args, cwd, input) {
  const proc = spawnSync(cmd, args, {
    cwd, encoding: "utf8", input, timeout: 120_000,
    env: { HOME: cwd, PATH: process.env.PATH, LC_ALL: "C" },
  });
  // Never echo a COPY error, SQL, file path, user data or an inherited environment.
  if (proc.status !== 0 && stage === "initdb" && /shmget|shared memory segment/.test(proc.stderr)) {
    stage = "initdb_shared_memory";
  }
  check(proc.status === 0);
  return proc.stdout.trim();
}

function validate(db, region, origin, protocol) {
  stage = "schema";
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'region_*'").all();
  check(names.length === Object.keys(tables).length && names.every(({ name }) => Object.hasOwn(tables, name)));
  for (const [name, columns] of Object.entries(tables)) {
    check(db.prepare(`PRAGMA table_xinfo(${name})`).all().map(c => c.name).join(" ") === columns);
  }
  stage = "region_binding";
  const home = db.prepare("SELECT * FROM region_home").all();
  check(home.length === 1 && home[0].singleton === 1 && home[0].region === region &&
    home[0].peer_origin === (protocol === "v2" ? "v2:" : "") + origin);
  stage = "identity";
  const peer = region === "us" ? "cn" : "us";
  check(db.prepare("SELECT 1 FROM region_accounts LIMIT 1").get());
  check(!db.prepare(`SELECT 1 FROM region_accounts a LEFT JOIN platform_actors p ON p.actor_id=a.actor
    WHERE p.kind IS NOT 'human' OR substr(a.gid,1,2) <> ? LIMIT 1`).get(region));
  check(!db.prepare("SELECT 1 FROM region_decisions WHERE destination <> ? LIMIT 1").get(peer));
  check(!db.prepare(`SELECT 1 FROM region_messages WHERE substr(id,1,2) <>
    CASE WHEN outbound IS NULL THEN ? ELSE ? END LIMIT 1`).get(peer, region));
  check(!db.prepare(`SELECT 1 FROM region_projects p LEFT JOIN region_accounts a ON p.owner=a.actor
    WHERE a.gid IS NOT p.local OR substr(p.peer,1,2) <> ? LIMIT 1`).get(peer));
  stage = "relay";
  const legacy = protocol === "v1";
  // The source never drops outbox receipts. Do not silently reset or reuse a
  // missing sequence. Inbound v2 lanes, in contrast, can legitimately have gaps.
  const journal = db.prepare(`SELECT count(*) AS n,coalesce(max(seq),0) AS last_seq,
    coalesce((SELECT seq FROM main.sqlite_sequence WHERE name='region_outbox'),0) AS cursor
    FROM region_outbox`).get();
  check(journal.n === journal.last_seq && journal.cursor === journal.last_seq);
  check(!db.prepare(`SELECT 1 FROM region_messages m LEFT JOIN region_dispatch d ON m.outbound=d.event
    WHERE m.outbound IS NOT NULL AND (d.project IS NOT m.project OR d.action IS NOT 'message') LIMIT 1`).get());
  check(!db.prepare(legacy
    ? "SELECT 1 FROM region_outbox WHERE lane<>'' UNION ALL SELECT 1 FROM region_inbox WHERE lane<>'' LIMIT 1"
    : "SELECT 1 FROM region_outbox WHERE done=0 AND lane='' LIMIT 1").get());
  for (const row of db.prepare(`SELECT o.payload,o.lane,d.project,p.local,p.peer FROM region_outbox o
    LEFT JOIN region_dispatch d ON d.event=o.id LEFT JOIN region_projects p ON p.id=d.project
    WHERE o.payload IS NOT NULL`).iterate()) {
    const packet = JSON.parse(row.payload);
    check(row.project && packet.projectId === row.project && packet.from === row.local && packet.to === row.peer);
    if (!legacy) check(row.lane === createHash("sha256").update(JSON.stringify(row.project)).digest("hex"));
  }
}

// Length-framed UTF-8 distinguishes NULL, empty strings, delimiters and multiline
// text. Hash rows in source rowid order on both engines, including that tie-breaker.
function writeTable(db, fd, table, columns) {
  const keys = ["source_rowid", ...columns.split(" ")];
  const hash = createHash("sha256");
  let rows = 0;
  writeFileSync(fd, `COPY ${table} (${keys.join(",")}) FROM STDIN;\n`);
  for (const row of db.prepare(`SELECT rowid AS source_rowid,* FROM ${table} ORDER BY rowid`).iterate()) {
    const sum = createHash("sha256");
    const fields = keys.map(key => {
      const v = row[key];
      if (v === null) { sum.update("-:"); return "\\N"; }
      check(typeof v === "string" || Number.isSafeInteger(v));
      const text = String(v);
      sum.update(Buffer.byteLength(text) + ":" + text);
      return text.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
    });
    hash.update(sum.digest("hex"));
    writeFileSync(fd, fields.join("\t") + "\n");
    rows++;
  }
  writeFileSync(fd, "\\.\n");
  const framed = keys.map(k => `coalesce(octet_length(${k}::text)::text||':'||${k}::text,'-:')`).join("||");
  const sql = `SELECT json_build_object('name','${table}','rows',count(*),'sha256',
    encode(sha256(convert_to(coalesce(string_agg(
      encode(sha256(convert_to(${framed},'UTF8')),'hex'),'' ORDER BY source_rowid),''),'UTF8')),'hex'))
    FROM ${table};`;
  return { sql, rows, sha256: hash.digest("hex") };
}

function drill(root, file, expected) {
  stage = "postgres_17";
  for (const bin of ["psql","initdb","pg_ctl"]) check(/PostgreSQL\) 17\./.test(run(bin, ["--version"], root)));
  const cluster = join(root, "cluster");
  const ctl = args => run("pg_ctl", ["-D", cluster, "-w", "-t", "30", ...args], root);
  const psql = (db, args, sql) => run("psql", ["-XqAtw", "-v", "ON_ERROR_STOP=1",
    "-h", root, "-p", "5432", "-U", "drill_admin", "-d", db, ...args], root, sql);
  stage = "initdb";
  run("initdb", ["--no-sync", "--auth-local=trust", "--auth-host=reject",
    "-E", "UTF8", "-U", "drill_admin", "-D", cluster], root);
  appendFileSync(join(cluster, "postgresql.conf"),
    `\nlisten_addresses=''\nunix_socket_directories='${root}'\nunix_socket_permissions=0700\n`);
  stage = "start";
  ctl(["-l", join(root, "pg.log"), "start"]);
  try {
    stage = "isolated_database";
    const version = psql("postgres", [], "SHOW server_version;");
    check(version.startsWith("17.") && realpathSync(psql("postgres", [], "SHOW data_directory;")) === cluster);
    psql("postgres", [], "CREATE DATABASE botcamp_rehearsal;");
    stage = "import";
    psql("botcamp_rehearsal", ["-1", "-f", file]);
    stage = "digests";
    const results = psql("botcamp_rehearsal", [], Object.values(expected).map(e => e.sql).join("\n"))
      .split("\n").map(line => JSON.parse(line));
    check(results.length === Object.keys(expected).length && results.every(({ name, rows, sha256 }, i) =>
      name === Object.keys(expected)[i] && expected[name].rows === rows && expected[name].sha256 === sha256));
    stage = "access";
    const [owned, member, outsider, revoked] = psql("botcamp_rehearsal",
      ["-1", "-f", join(import.meta.dirname, "access.sql")]).split("\n").map(line => JSON.parse(line));
    check(member.bound === 1 && member.accounts === 1 && member.limited &&
      member.projects === owned.projects && member.messages === owned.messages);
    for (const w of [outsider, revoked]) check(w.limited && !w.bound && !w.accounts && !w.projects && !w.messages);
    return { postgres: version, tables: results, access: { member: true, outsider_denied: true, revoked_denied: true } };
  } finally {
    const prior = stage;
    stage = "shutdown";
    ctl(["-m", "fast", "stop"]);
    stage = prior;
  }
}

async function main() {
  const opt = { type: "string" };
  const { values: { backup, region, peer, protocol } } = parseArgs({ options: { backup: opt, region: opt, peer: opt, protocol: opt } });
  check(backup && ["us","cn"].includes(region) && ["v1","v2"].includes(protocol));
  const origin = new URL(peer);
  check(origin.protocol === "https:" && origin.href === origin.origin + "/");
  const root = realpathSync(mkdtempSync("/tmp/bc-region-pg-"));
  try {
    stage = "backup_verification";
    const verified = JSON.parse(run(process.execPath, [verifier, "--verify-backup-dir", resolve(backup)], root));
    check(verified.ok && verified.valid && verified.event === "botcamp_backup_verified");
    const snapshot = join(root, "snapshot.sqlite");
    copyFileSync(join(resolve(backup), "botcamp.sqlite"), snapshot);
    const checksum = createHash("sha256");
    for await (const bytes of createReadStream(snapshot)) checksum.update(bytes);
    check(checksum.digest("hex") === verified.manifest.db_sha256);
    const db = new DatabaseSync(snapshot, { readOnly: true });
    const file = join(root, "copy.sql");
    const expected = {};
    try {
      db.exec("PRAGMA trusted_schema=OFF;");
      validate(db, region, origin.origin, protocol);
      stage = "export";
      const fd = openSync(file, "wx", 0o600);
      try {
        writeFileSync(fd, readFileSync(join(import.meta.dirname, "region.sql"), "utf8") + "\n");
        for (const [name, columns] of Object.entries(tables)) expected[name] = writeTable(db, fd, name, columns);
        writeFileSync(fd, "SELECT setval(pg_get_serial_sequence('region_outbox','seq'),coalesce(max(seq),1),count(*)>0) FROM region_outbox;\n");
      } finally { closeSync(fd); }
    } finally { db.close(); }
    return { ok: true, scope: "regional_tables_only", region, protocol,
      verified_blobs: verified.verified_blob_count, ...drill(root, file, expected) };
  } finally {
    if (!existsSync(join(root, "cluster", "postmaster.pid"))) rmSync(root, { recursive: true, force: true });
  }
}

process.umask(0o077);
try {
  console.log(JSON.stringify(await main()));
} catch {
  console.log(JSON.stringify({ ok: false, stage }));
  process.exitCode = 1;
}
