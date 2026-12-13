/** Run after pnpm build, e.g. node tests/botrank-market-benchmark.ts weight 100000 10. */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type * as Market from "../services/api/src/botrank/market.js";
import type { BotRankEdge, BotRankMarketInput } from "../packages/contracts/src/botrank-market.js";

const [mode, size, count] = process.argv.slice(2);
assert(mode === "cardinality" || mode === "weight" || mode === "capacity" || mode === "stable");
const n = Number(size), repeats = Number(count);
assert(Number.isInteger(n) && n % 2 === 0 && n > 0 && n <= 100_000);
assert(Number.isInteger(repeats) && repeats >= 1 && repeats <= 100);
const built = new URL("../services/api/dist/botrank/market.js", import.meta.url).href;
const { solveMarket } = await import(built) as typeof Market;

// Each independent region has two time slots and two individuals. The first
// pair strongly prefer each other. The fourth arc has an unresolved constraint.
const left = Array.from({ length: n }, (_, i) => ({ id: "A" + i }));
const right = Array.from({ length: n }, (_, i) => ({ id: "B" + i }));
const edges: BotRankEdge[] = [];
function pair(a: number, b: number, weight: number, status: BotRankEdge["status"] = "SATISFIED") {
  edges.push({ left: "A" + a, right: "B" + b, weight, leftUtility: weight / 10, rightUtility: weight / 10, status });
}
for (let i = 0; i < n; i += 2) {
  pair(i, i, 9);
  pair(i, i + 1, 3);
  pair(i + 1, i, 5);
  pair(i + 1, i + 1, 10, "UNKNOWN");
}
const input: BotRankMarketInput = { mode, left, right, edges };
const maxVolume = mode === "capacity" || mode === "cardinality";
const expectedUnits = maxVolume ? n : n / 2;
const expectedWeight = (maxVolume ? 8 : 9) * n / 2;
const durations: number[] = [];
const start = performance.now(), cpu = process.cpuUsage();
for (let i = 0; i < repeats; i++) {
  const before = performance.now();
  const result = solveMarket(input);
  durations.push(performance.now() - before);
  assert.equal(result.units, expectedUnits);
  assert.equal(result.totalWeight, expectedWeight);
}
const elapsed = performance.now() - start, usage = process.cpuUsage(cpu);
const cpuMs = (usage.user + usage.system) / 1000;
const firstMs = durations[0];
durations.sort((a, b) => a - b);
const percentile = (p: number) => durations[Math.ceil(p * repeats) - 1];
console.log(JSON.stringify({
  node: process.version, mode, n, repeats, edges: edges.length, units: expectedUnits,
  firstMs, p50: percentile(.50), p95: percentile(.95), p99: percentile(.99),
  cpuPercent: 100 * cpuMs / elapsed, cpuMsPerPair: cpuMs / (repeats * expectedUnits),
  pairsPerSecond: expectedUnits * repeats * 1000 / elapsed, peakRSSMiB: process.resourceUsage().maxRSS / 1024,
}));
