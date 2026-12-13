import type {
  BotRankComparison, BotRankEdge, BotRankObjective, BotRankPlan, BotRankWeights,
} from "@botcamp/contracts";
import { cmp, finite, integer, invalid, keys, label, record } from "./market-validation.js";

const objectives: readonly BotRankObjective[] = ["costMinor", "deliveryDays", "quality", "risk", "reliability"];
const minimizes = (d: BotRankObjective) => d === "costMinor" || d === "deliveryDays" || d === "risk";

/** Only comparable evidence participates. An unsupported assertion does not win a dimension. */
function value(plan: BotRankPlan, d: BotRankObjective): number | undefined {
  if (d === "costMinor" && !plan.currency) return undefined;
  if (d !== "deliveryDays" && d !== "costMinor" && !plan.verified?.includes(d)) return undefined;
  return plan[d];
}

export function dominates(a: BotRankPlan, b: BotRankPlan): boolean {
  if (a.status !== "SATISFIED" || b.status !== "SATISFIED") return false;
  let strictlyBetter = false;
  for (const d of objectives) {
    if (a[d] === undefined && b[d] === undefined) continue;
    if (d === "costMinor" && a.currency !== b.currency) return false;
    const x = value(a, d), y = value(b, d);
    if (x === undefined || y === undefined) return false;
    const improvement = minimizes(d) ? y - x : x - y;
    if (improvement < 0) return false;
    if (improvement > 0) strictlyBetter = true;
  }
  return strictlyBetter;
}

function checkPlan(plan: BotRankPlan) {
  record(plan);
  if (label(plan.id) !== plan.id) invalid("方案编号不能含首尾空白。");
  if (plan.costMinor !== undefined) integer(plan.costMinor, 0, Number.MAX_SAFE_INTEGER, "金额");
  if (plan.currency !== undefined && (typeof plan.currency !== "string" || !/^[A-Z]{3}$/.test(plan.currency))) {
    invalid("请使用三字母货币代码。");
  }
  if (plan.deliveryDays !== undefined) finite(plan.deliveryDays, 0, 1e6, "交期");
  for (const d of ["quality", "reliability", "risk"] as const) {
    if (plan[d] !== undefined) finite(plan[d], 0, 1, d);
  }
  if (plan.verified !== undefined && !Array.isArray(plan.verified)) invalid("核验维度必须为列表。");
}

/** Small post-retrieval slate. Supply total amounts with an identical pricing basis. */
export function comparePlans(plans: readonly BotRankPlan[], weights: BotRankWeights = {}): BotRankComparison {
  if (!Array.isArray(plans) || plans.length > 1_000) invalid("每次最多比较一千个方案。");
  keys(weights, objectives);
  const custom = Object.keys(weights).length > 0;
  for (const w of Object.values(weights)) finite(w, 0, 1e6, "偏好权重");
  if (custom && !Object.values(weights).some(w => w > 0)) invalid("请设置至少一项正权重。");
  const seen = new Set<string>();
  const valid: BotRankPlan[] = [], pending: string[] = [];
  for (const plan of plans as readonly BotRankPlan[]) {
    checkPlan(plan);
    if (seen.has(plan.id)) invalid("方案编号不能重复。");
    seen.add(plan.id);
    if (plan.status === "SATISFIED") valid.push(plan);
    else if (plan.status === "UNKNOWN") pending.push(plan.id);
  }
  valid.sort((a, b) => cmp(a.id, b.id));
  pending.sort(cmp);
  const frontier: BotRankPlan[] = [], dominated: string[] = [];
  for (const plan of valid) {
    if (valid.some(other => other !== plan && dominates(other, plan))) dominated.push(plan.id);
    else frontier.push(plan);
  }
  const currencySet = new Set(frontier.filter(p => p.costMinor !== undefined).map(p => p.currency));
  const comparable = currencySet.size === 1 && !currencySet.has(undefined);
  const results = frontier.map(plan => ({ plan, score: 0 }));
  for (const d of objectives) {
    if (d === "costMinor" && !comparable) continue;
    const values = frontier.map(p => value(p, d)).filter(v => v !== undefined);
    if (!values.length) continue;
    const min = Math.min(...values), max = Math.max(...values);
    if (min === max) continue;
    const weight = weights[d] ?? (custom ? 0 : 1);
    for (const row of results) {
      const x = value(row.plan, d);
      // Missing evidence earns no credit, but never removes a potentially useful alternative.
      if (x !== undefined) row.score += weight * (minimizes(d) ? max - x : x - min) / (max - min);
    }
  }
  results.sort((a, b) => b.score - a.score || cmp(a.plan.id, b.plan.id));
  type Reason = BotRankComparison["choices"][number]["reasons"][number];
  const best = results[0]?.plan;
  const choices = new Map<BotRankPlan, Reason[]>();
  if (best) {
    choices.set(best, ["balanced"]);
    for (const [d, reason] of [
      ["costMinor", "cheapest"], ["deliveryDays", "fastest"], ["risk", "safest"],
    ] as const) {
      if (d === "costMinor" && !comparable) continue;
      let winner: BotRankPlan | undefined, min = Infinity;
      for (const { plan } of results) {
        const x = value(plan, d);
        if (x !== undefined && x < min) { min = x; winner = plan; }
      }
      if (winner) choices.set(winner, [...choices.get(winner) ?? [], reason]);
    }
  }
  return {
    frontier: frontier.map(p => p.id), dominated, pending,
    choices: [...choices].map(([p, reasons]) => ({
      id: p.id, reasons,
      ...(best?.costMinor !== undefined && p.costMinor !== undefined && p.currency && best.currency === p.currency
        ? { extraCostMinor: p.costMinor - best.costMinor } : {}),
      ...(best?.deliveryDays !== undefined && p.deliveryDays !== undefined
        ? { extraDays: p.deliveryDays - best.deliveryDays } : {}),
    })),
  };
}

export interface BargainingOption {
  id: string;
  status: BotRankEdge["status"];
  utilityA: number;
  utilityB: number;
}

/** Centralized experiment only. Operates on an explicitly shared finite utility table.
 * Refuse an agreement if the best available outcome does not improve both outside options. */
export function weightedNash<T extends BargainingOption>(
  options: readonly T[], alpha = 0.5, disagreementA = 0, disagreementB = 0,
): T | undefined {
  finite(alpha, 0, 1, "议价权重");
  finite(disagreementA, -1e9, 1e9, "A 的保留效用");
  finite(disagreementB, -1e9, 1e9, "B 的保留效用");
  let choice: T | undefined, score = -Infinity;
  for (const option of options) {
    if (option.status !== "SATISFIED") continue;
    const gainA = finite(option.utilityA, -1e9, 1e9, "A 的效用") - disagreementA;
    const gainB = finite(option.utilityB, -1e9, 1e9, "B 的效用") - disagreementB;
    if (!(gainA > 0 && gainB > 0)) continue;
    const candidate = alpha * Math.log(gainA) + (1 - alpha) * Math.log(gainB);
    if (candidate > score || (candidate === score && choice && cmp(option.id, choice.id) < 0)) {
      score = candidate;
      choice = option;
    }
  }
  return choice;
}

/** Distributed counteroffer proxy, using public anchors only. With linear surplus
 * on [bid, ask], the continuous weighted Nash maximum is ask - alpha*(ask-bid).
 * Test both neighboring integer prices since monetary amounts are minor units. */
export function publicCompromise(bid: number, ask: number, buyerWeight = 0.5): number | undefined {
  integer(bid, 0, Number.MAX_SAFE_INTEGER, "公开出价");
  integer(ask, 0, Number.MAX_SAFE_INTEGER, "公开要价");
  finite(buyerWeight, 0, 1, "议价权重");
  if (ask - bid < 2) return undefined;
  const p = ask - buyerWeight * (ask - bid);
  return weightedNash([Math.floor(p), Math.ceil(p), bid + 1, ask - 1].map(price => ({
    id: String(price), price, status: "SATISFIED" as const,
    utilityA: (ask - price) / (ask - bid), utilityB: (price - bid) / (ask - bid),
  })), buyerWeight)?.price;
}
