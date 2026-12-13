/** Measure the actual compiled circle publication path, not a JS stand-in.
 * Run once per revision, after pnpm build. No HTTP, model services or real data.
 * node docs/qa/botrank-bench.mjs [path to services/api/dist]
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { URL, fileURLToPath, pathToFileURL } from "node:url";

const dist = process.argv[2] || fileURLToPath(new URL("../../services/api/dist", import.meta.url));
const { CircleHub } = await import(pathToFileURL(resolve(dist, "circle-hub.js")).href);
const circle = { id: "catalog", policy: {
  autoMatch: true, template: "trade", admission: "open", moderate: false,
  kinds: ["demand", "supply"], city: "", region: "any", rules: "", tags: [],
  fields: [
    { name: "品类", match: "exact", required: true },
    { name: "目标市场", match: "exact", required: true },
    { name: "起订量", match: "display", required: false },
    { name: "数量", match: "display", required: false },
  ],
} };

// A changing mix of low-frequency models and one popular model. At every scale
// each 1,000 offers covers the exact same catalogue. Every 25th buyer is hot.
function draft(index, buyer) {
  const position = index % 1000;
  const sku = position % 25 === 0 ? 0 : 1 + ((buyer
    ? index * 43 : position - Math.floor(position / 25) - 1) % 960);
  const category = ["台灯", "保温杯", "文件夹", "纸箱", "雨伞", "水瓶"][sku % 6];
  const product = category + " SKU" + String(sku).padStart(4, "0");
  const market = ["北美", "欧盟", "东南亚", "日本"][sku % 4];
  const count = (buyer ? (index % 2 ? 500 : 800) : 100 * (1 + index % 8)) + "个";
  return {
    kind: buyer ? "demand" : "supply",
    city: buyer ? "上海" : "杭州",
    title: (buyer ? "采购" : "供应") + product,
    body: product + "，目标市场" + market + "，" + (buyer ? "数量" + count : count + "起订"),
    fields: { 品类: product, 目标市场: market, [buyer ? "数量" : "起订量"]: count },
  };
}
function cpu(start) {
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1e3;
}
function metrics(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.ceil(sorted.length * p / 100) - 1];
  return { p50: rank(50), p95: rank(95), p99: rank(99), max: rank(100) };
}
function bench(path, size) {
  const db = new DatabaseSync(path);
  // Only dependencies of CircleHub.matchOne. Isolate this path from signup,
  // creating synthetic memberships, full feed reads and unrelated services.
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    CREATE TABLE platform_actors (actor_id TEXT PRIMARY KEY);
    CREATE TABLE dist_circles (circle_id TEXT PRIMARY KEY);
    INSERT INTO dist_circles VALUES ('catalog');
  `);
  new CircleHub(db);
  db.prepare("INSERT INTO circle_policies(circle_id,policy_json) VALUES (?,?)")
    .run(circle.id, JSON.stringify(circle.policy));
  const insertOwner = db.prepare("INSERT INTO platform_actors VALUES (?)");
  const insert = db.prepare(`INSERT INTO circle_cards (id,circle,owner,draft,created,state,reason)
    VALUES (?,'catalog',?,?,?,'active','')`);
  function putCard(i, buyer) {
    const id = (buyer ? "buyer-" : "supply-") + i;
    const data = draft(i, buyer);
    insertOwner.run(id);
    insert.run(id, id, JSON.stringify(data), new Date(1700000000000 + (buyer ? size : 0) + i).toISOString());
    return id;
  }
  db.exec("BEGIN");
  for (let i = 0; i < size; i++) putCard(i, false);
  db.exec("COMMIT");
  // An upgraded build must index historic rows. A v1-only binary needs no
  // rematch, since the seed contains only supplies, hence no possible pairs.
  const version = db.prepare("SELECT version FROM circle_match_meta WHERE name='matcher'").get().version;
  if (version > 1) db.exec("UPDATE circle_match_meta SET version=1 WHERE name='matcher'");
  const migrationStart = performance.now(), migrationCpu = process.cpuUsage();
  new CircleHub(db);
  const migrateMs = performance.now() - migrationStart, migrateCpuMs = cpu(migrationCpu);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  const coldStart = performance.now();
  const file = new DatabaseSync(path);
  file.exec("PRAGMA synchronous=NORMAL");
  const hub = new CircleHub(file);
  const reopenMs = performance.now() - coldStart;
  const addOwner = file.prepare("INSERT INTO platform_actors VALUES (?)");
  const add = file.prepare(`INSERT INTO circle_cards (id,circle,owner,draft,created,state,reason)
    VALUES (?,'catalog',?,?,?,'active','')`);
  const select = file.prepare("SELECT COUNT(*) n FROM circle_suggestions WHERE circle=? AND a=?");
  const samples = [], held = [], head = [], matches = [];
  // Exactly 100 distinct incremental publications with committed, visible matches.
  const startCpu = process.cpuUsage(), start = performance.now();
  for (let i = 0; i < 100; i++) {
    const id = "buyer-" + i;
    const data = JSON.stringify(draft(i, true));
    const t = performance.now();
    file.exec("BEGIN IMMEDIATE");
    addOwner.run(id);
    add.run(id, id, data, new Date(1700000000000 + size + i).toISOString());
    const m = performance.now();
    hub.matchOne(circle, id);
    samples.push(performance.now() - m);
    file.exec("COMMIT");
    const count = select.get(circle.id, id).n;
    held.push(performance.now() - t);
    matches.push(count);
    if (i % 25 === 0) head.push(count);
  }
  const elapsed = performance.now() - start, cpuMs = cpu(startCpu);
  const rss = process.memoryUsage.rss(), peak = process.resourceUsage().maxRSS * 1024;
  const pairs = matches.reduce((a, b) => a + b, 0);
  const productive = matches.filter(n => n > 0).length;
  assert.ok(pairs > 0);
  const hash = createHash("sha256");
  for (const row of file.prepare("SELECT a,b FROM circle_suggestions ORDER BY circle,a,b").iterate()) {
    hash.update(JSON.stringify([row.a,row.b]));
  }
  const pairDigest = hash.digest("hex");
  file.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  file.close();
  return {
    node: process.version, version, size, publications: samples.length, productive, pairs, pairDigest, head,
    matchMs: metrics(samples), visibleMs: metrics(held), publicationsPerSecond: 1e5 / elapsed,
    elapsedMs: elapsed, cpuMs, cpuOneCorePct: 100 * cpuMs / elapsed, rssMiB: rss / 2 ** 20,
    peakRssMiB: peak / 2 ** 20, fileMiB: statSync(path).size / 2 ** 20,
    migrateMs, migrateCpuMs, reopenMs, llmTokensPerMatch: 0,
    cpuMsPerProducedPair: cpuMs / pairs, cpuMsPerProductivePublication: cpuMs / productive,
  };
}

// Isolate per-size peaks. This is a warm OS page cache benchmark.
if (process.argv[3]) {
  const dir = mkdtempSync(join(tmpdir(), "botrank-bench-"));
  try {
    const record = bench(join(dir, "bench.sqlite"), Number(process.argv[3]));
    process.stdout.write(JSON.stringify(record, (_, v) =>
      typeof v === "number" ? Number(v.toFixed(4)) : v) + "\n");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
} else {
  for (const size of [1000, 10000, 100000]) {
    process.stdout.write(execFileSync(process.execPath,
      [fileURLToPath(import.meta.url), dist, String(size)]));
  }
}
