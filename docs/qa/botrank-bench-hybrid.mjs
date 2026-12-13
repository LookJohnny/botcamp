/** Supplemental measurements for schema-free retrieval only. No match outcome is inferred here. */
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { URL, fileURLToPath, pathToFileURL } from "node:url";

const dist = process.argv[2] || fileURLToPath(new URL("../../services/api/dist", import.meta.url));
const { BotRankIndex } = await import(pathToFileURL(resolve(dist, "botrank/retrieval.js")).href);

function doc(i, role) {
  const id = role + i;
  const model = i % 1000;
  const text = role === "demand" ? "Need insulated flasks, SKU" + model + " custom packaging" :
    "保温杯 SKU" + model + " 供应，可定制包装";
  return { id, ownerId: id, role, domain: "trade", scope: "rank:synthetic", text, expiresAt: 4102444800000 };
}

function* offers(size) {
  for (let i = 0; i < size; i++) yield doc(i, "supply");
}

async function bench(path, size) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL");
  const start = performance.now();
  const index = new BotRankIndex(db);
  await index.putBatches(offers(size), 500);
  const buildMs = performance.now() - start;
  db.close();
  const reopen = performance.now();
  const file = new DatabaseSync(path);
  const reader = new BotRankIndex(file);
  const reopenMs = performance.now() - reopen;
  const watch = performance.now(), cpu = process.cpuUsage();
  const times = [], cache = [];
  let resultCount = 0, recall = 0, top1 = 0;
  const ids = [];
  for (let i = 0; i < 100; i++) {
    const q = doc(i * 53, "demand");
    const t = performance.now();
    const results = reader.search(q, 20);
    times.push(performance.now() - t);
    const rightSku = row => Number(row.id.slice("supply".length)) % 1000 === (i * 53) % 1000;
    if (results[0] && rightSku(results[0])) top1++;
    recall += results.filter(rightSku).length / Math.min(20, size / 1000);
    resultCount += results.length;
    ids.push(results);
  }
  const used = process.cpuUsage(cpu);
  const elapsed = performance.now() - watch, cpuMs = (used.user + used.system) / 1000;
  for (let i = 0; i < 100; i++) {
    const q = doc(i * 53, "demand");
    const t = performance.now();
    const repeat = reader.search(q, 20);
    cache.push(performance.now() - t);
    assert.deepEqual(repeat, ids[i]);
  }
  times.sort((a,b) => a-b);
  cache.sort((a,b) => a-b);
  file.close();
  return {
    node: process.version, size, queries: times.length, limit: 20, returned: resultCount, top1,
    cappedSkuRecall20: recall / times.length, buildMs, reopenMs,
    p50: times[49], p95: times[94], p99: times[98], repeatP95: cache[94],
    queriesPerSecond: times.length * 1000 / elapsed, cpuMs, cpuOneCorePct: 100 * cpuMs / elapsed,
    peakRssMiB: process.resourceUsage().maxRSS / 1024, fileMiB: statSync(path).size / 2 ** 20,
  };
}

if (process.argv[3]) {
  const dir = mkdtempSync(join(tmpdir(), "botrank-hybrid-"));
  try {
    const record = await bench(join(dir, "bench.sqlite"), Number(process.argv[3]));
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
