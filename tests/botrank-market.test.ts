import { describe, expect, it } from "vitest";
import type {
  BotRankAllocation, BotRankEdge, BotRankMarketInput, BotRankPlan, BotRankVertex,
} from "../packages/contracts/src/botrank-market.js";
import { comparePlans, dominates, publicCompromise, solveMarket, weightedNash } from "../services/api/src/botrank/market.js";

const sat = "SATISFIED" as const;
const edge = (left: string, right: string, weight: number, capacity = 1): BotRankEdge =>
  ({ left, right, weight, capacity, status: sat });

/** Independent exhaustive oracle on small markets. Does not use a matching algorithm. */
function bruteForce(market: BotRankMarketInput) {
  const supplies = new Map(market.left.map(v => [v.id, v.capacity ?? 1]));
  const demands = new Map(market.right.map(v => [v.id, v.capacity ?? 1]));
  let maxSize = 0, maxValue = 0, bestAtMaxSize = 0;
  function visit(i: number, size: number, value: number) {
    const arc = market.edges[i];
    if (!arc) {
      if (size > maxSize) { bestAtMaxSize = value; maxSize = size; }
      if (size === maxSize) bestAtMaxSize = Math.max(bestAtMaxSize, value);
      maxValue = Math.max(value, maxValue);
      return;
    }
    const a = supplies.get(arc.left) ?? 0, b = demands.get(arc.right) ?? 0;
    const cap = arc.status === sat ? Math.min(a, b, arc.capacity ?? 1) : 0;
    for (let x = 0; x <= cap; x++) {
      supplies.set(arc.left, a - x);
      demands.set(arc.right, b - x);
      visit(i + 1, size + x, value + x * (arc.weight ?? 1));
    }
    supplies.set(arc.left, a);
    demands.set(arc.right, b);
  }
  visit(0, 0, 0);
  return { maxSize, maxValue, bestAtMaxSize };
}
function feasible(result: BotRankAllocation, market: BotRankMarketInput) {
  const assigned = new Set<string>();
  for (const assignment of result.assignments) {
    const arc = market.edges.find(e => e.left === assignment.left && e.right === assignment.right);
    expect(arc?.status).toBe(sat);
    expect(assignment.units).toBeGreaterThan(0);
    expect(assignment.units).toBeLessThanOrEqual(arc?.capacity ?? 1);
    assigned.add(assignment.left + "/" + assignment.right);
  }
  expect(assigned.size).toBe(result.assignments.length);
  for (const side of ["left", "right"] as const) {
    for (const { id, capacity } of market[side]) {
      const load = result.assignments.reduce((n, pair) => n + (pair[side] === id ? pair.units : 0), 0);
      expect(load).toBeLessThanOrEqual(capacity ?? 1);
    }
  }
}
function markets() {
  let seed = 35;
  function random(limit: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  }
  const group = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: prefix + i, capacity: 1 + random(2) }));
  return Array.from({ length: 100 }, () => {
    const left = group("A", 3), right = group("B", 3);
    const edges: BotRankEdge[] = left.flatMap(a => right.map(b => ({
      ...edge(a.id, b.id, random(15) - 3, random(2) + 1),
      status: random(4) === 0 ? "UNKNOWN" as const : random(6) === 0 ? "VIOLATED" as const : sat,
      leftUtility: random(5) / 4, rightUtility: random(5) / 4,
    })));
    return { left, right, edges };
  });
}
describe("BotRank market", () => {
  it("agrees with independent exhaustive allocation on random capacitated sparse markets", () => {
    for (const sample of markets()) {
      const oracle = bruteForce({ mode: "capacity", ...sample });
      for (const mode of ["cardinality", "weight", "capacity"] as const) {
        const market = { mode, ...sample };
        const result = solveMarket(market);
        feasible(result, market);
        if (mode !== "weight") expect(result.units).toBe(oracle.maxSize);
        if (mode === "capacity") expect(result.totalWeight).toBe(oracle.bestAtMaxSize);
        if (mode === "weight") expect(result.totalWeight).toBe(oracle.maxValue);
        expect(solveMarket({ mode, left: sample.left.toReversed(), right: sample.right.toReversed(),
          edges: sample.edges.toReversed() })).toEqual(result);
      }
    }
  });
  it("plans matches for doubles and one-to-many rosters without a strictly blocking pair", () => {
    for (const sample of markets()) {
      const market: BotRankMarketInput = {
        mode: "stable", ...sample, edges: sample.edges.map(e => ({ ...e, capacity: 1 })),
      };
      const result = solveMarket(market);
      feasible(result, market);
      const selected = market.edges.filter(e => result.assignments.some(a => a.left === e.left && a.right === e.right));
      for (const e of market.edges) {
        if (e.status !== sat || selected.includes(e)) continue;
        const wants = (s: "left" | "right", preference: "leftUtility" | "rightUtility") => {
          const current = selected.filter(chosen => chosen[s] === e[s]);
          const capacity = market[s].find(v => v.id === e[s])?.capacity ?? 1;
          return current.length < capacity || current.some(partner =>
            (partner[preference] ?? 0) < (e[preference] ?? 0));
        };
        expect(wants("left", "leftUtility") && wants("right", "rightUtility")).toBe(false);
      }
      expect(solveMarket({ ...market, edges: market.edges.toReversed() })).toEqual(result);
    }
  });
  it("distinguishes a single high-value contract from the maximum-volume outcome", () => {
    const left = [{ id: "buyer-1" }, { id: "buyer-2" }];
    const right = [{ id: "factory-1" }, { id: "factory-2" }];
    const edges = [edge("buyer-1", "factory-1", 100), edge("buyer-1", "factory-2", 20), edge("buyer-2", "factory-1", 25)];
    const market = { left, right, edges };
    expect(solveMarket({ mode: "weight", ...market })).toMatchObject({ units: 1, totalWeight: 100 });
    expect(solveMarket({ mode: "capacity", ...market })).toMatchObject({ units: 2, totalWeight: 45 });
    expect(solveMarket({ mode: "stable", ...market }).units).toBe(0);
    expect(() => solveMarket({ mode: "cardinality", ...market, edges: edges.concat(edges) })).toThrow();
  });
  it("preserves global optimality across independent local markets and large star components", () => {
    const regions = Array.from({ length: 2000 }, (_, i) => "region-" + i);
    const local = regions.flatMap(id => [{ id }, { id: id + "x" }]);
    const slots = Array.from({ length: 10_000 }, (_, i) => ({ id: "hour-" + i }));
    const left = [...local, { id: "agent", capacity: 5 }];
    const right = [...local, ...slots];
    const edges = regions.flatMap(id => [edge(id, id, 9), edge(id, id + "x", 3), edge(id + "x", id, 5)])
      .concat(slots.map((row, i) => edge("agent", row.id, i)));
    const top5 = 9999 + 9998 + 9997 + 9996 + 9995;
    expect(solveMarket({ mode: "weight", left, right, edges })).toMatchObject({
      totalWeight: 2000 * 9 + top5, units: 2005,
    });
    expect(solveMarket({ mode: "capacity", left, right, edges })).toMatchObject({
      totalWeight: 2000 * 8 + top5, units: 4005,
    });
  });
  it("matches a large sparse market without a dense matrix", () => {
    const vertices: BotRankVertex[] = Array.from({ length: 10_000 }, (_, i) => ({ id: String(i) }));
    const edges = vertices.flatMap((v, i) =>
      i ? [edge(v.id, String(i-1), 1), edge(v.id, v.id, 1)] : [edge("0", "0", 1)]);
    expect(solveMarket({ mode: "cardinality", left: vertices, right: vertices, edges }).units).toBe(10_000);
  });
});

describe("Alternatives, Pareto evidence and bargaining", () => {
  const plan = (id: string, costMinor: number, deliveryDays: number): BotRankPlan =>
    ({ id, costMinor, currency: "CNY", deliveryDays, status: sat });
  it("shows quantified tradeoffs with constraints and different preferences", () => {
    const candidates = [plan("rush", 250000, 3), plan("normal", 100000, 20), plan("costly", 300000, 25),
      { ...plan("unknown", 10, 1), status: "UNKNOWN" as const }, { ...plan("no", 1, 1), status: "VIOLATED" as const }];
    expect(comparePlans(candidates, { deliveryDays: 2, costMinor: 1 })).toMatchObject({
      frontier: ["normal", "rush"], dominated: ["costly"], pending: ["unknown"],
      choices: [{ id: "rush", reasons: ["balanced", "fastest"] },
        { id: "normal", reasons: ["cheapest"], extraCostMinor: -150000, extraDays: 17 }],
    });
    expect(comparePlans(candidates, { costMinor: 1 }).choices[0]?.id).toBe("normal");
  });
  it("does not compare cross-currency costs or promote self-reported quality to evidence", () => {
    const a = plan("A", 100, 4), b = plan("B", 150, 4);
    expect(dominates({ ...a, quality: 1 }, { ...b, quality: 0.5 })).toBe(false);
    expect(dominates({ ...a, quality: 1, verified: ["quality"] }, { ...b, quality: 0.5, verified: ["quality"] })).toBe(true);
    expect(dominates(a, { ...b, currency: "USD" })).toBe(false);
    expect(comparePlans([a, { ...b, currency: "USD" }]).choices[0]?.reasons).not.toContain("cheapest");
    expect(comparePlans([]).choices).toEqual([]);
  });
  it("solves discrete Nash, including outside options, weights and no feasible agreement", () => {
    const offers = [{ id: "bad", status: "VIOLATED" as const, utilityA: 1, utilityB: 1 },
      { id: "middle", status: sat, utilityA: 0.6, utilityB: 0.6 },
      { id: "buyer", status: sat, utilityA: 0.95, utilityB: 0.25 }];
    expect(weightedNash(offers)?.id).toBe("middle");
    expect(weightedNash(offers, 0.8)?.id).toBe("buyer");
    expect(weightedNash(offers, 0.8, 0, 0.3)?.id).toBe("middle");
    expect(weightedNash(offers, 0.5, 0, 0.61)).toBeUndefined();
    expect(publicCompromise(100, 200, 0.8)).toBe(120);
    expect(publicCompromise(100, 101)).toBeUndefined();
    expect(() => weightedNash([], 1.1)).toThrow();
  });
});
