import type { BotRankPrivatePolicy, BotRankTerms } from "@botcamp/contracts";
import { canonicalJson } from "../a2a/a2a-schema.js";
import { weightedNash } from "./market-objectives.js";
import { integer, invalid, keys, label } from "./market-validation.js";

const currencies = ["CNY", "USD", "EUR", "GBP"];
const textFields = ["scope", "quality", "payment", "afterSales", "unit"] as const;
const termFields = [...textFields, "priceMinor", "currency", "quantity", "deliveryDays", "termDays", "agentCostMinor"] as const;
const policyFields = ["currency", "minPriceMinor", "maxPriceMinor", "minQuantity", "maxQuantity",
  "maxDeliveryDays", "maxAgentCostMinor", "required", "alternatives", "resource"];

function checkCurrency(currency: unknown, needsCurrency: boolean) {
  if ((currency !== undefined || needsCurrency) &&
    (typeof currency !== "string" || !currencies.includes(currency))) invalid("请指定支持的币种。");
}

function checkText(value: Partial<BotRankTerms>) {
  for (const key of textFields) {
    const part = value[key];
    if (part !== undefined && label(part, key === "scope" ? 1_000 : 240) !== part) {
      invalid("条款不能含首尾空白。");
    }
  }
  if (value.termDays !== undefined) integer(value.termDays, 1, 36_500, "合作期限");
}

function checkTerms(terms: BotRankTerms) {
  keys(terms, termFields);
  label(terms.scope, 1_000);
  checkText(terms);
  const { priceMinor, agentCostMinor, quantity, unit, deliveryDays, currency } = terms;
  checkCurrency(currency, priceMinor !== undefined || agentCostMinor !== undefined);
  if (quantity !== undefined) integer(quantity, 1, 1e9, "数量");
  if (deliveryDays !== undefined) integer(deliveryDays, 0, 36_500, "交期");
  if (priceMinor !== undefined) {
    integer(priceMinor, 0, Number.MAX_SAFE_INTEGER, "单价");
    if ((quantity ?? 1) > 1 && !unit) invalid("多件报价需注明计价单位。");
    if (!Number.isSafeInteger(priceMinor * (quantity ?? 1))) invalid("总额过大。");
  }
  if (agentCostMinor !== undefined) integer(agentCostMinor, 0, Number.MAX_SAFE_INTEGER, "助手费用");
}

export function validateProposals(terms: readonly BotRankTerms[]) {
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > 4) invalid("每轮请提供一至四个方案。");
  const unique = new Set<string>();
  for (const proposal of terms) {
    checkTerms(proposal);
    const id = canonicalJson(proposal);
    if (unique.has(id)) invalid("同一轮不能提交重复方案。");
    unique.add(id);
  }
}

export function validatePolicy(policy: BotRankPrivatePolicy) {
  keys(policy, policyFields);
  const { currency, minPriceMinor, maxPriceMinor, minQuantity, maxQuantity, maxAgentCostMinor,
    maxDeliveryDays, required, alternatives, resource } = policy;
  checkCurrency(currency, [minPriceMinor, maxPriceMinor, maxAgentCostMinor].some(x => x !== undefined));
  for (const limit of [minPriceMinor, maxPriceMinor, maxAgentCostMinor]) {
    if (limit !== undefined) integer(limit, 0, Number.MAX_SAFE_INTEGER, "金额限制");
  }
  for (const limit of [minQuantity, maxQuantity]) {
    if (limit !== undefined) integer(limit, 1, 1e9, "数量限制");
  }
  if ((minPriceMinor ?? 0) > (maxPriceMinor ?? Infinity) || (minQuantity ?? 0) > (maxQuantity ?? Infinity)) {
    invalid("下限不能超过上限。");
  }
  if (maxDeliveryDays !== undefined) integer(maxDeliveryDays, 0, 36_500, "最长交期");
  if (required !== undefined) {
    keys(required, [...textFields, "termDays"]);
    checkText(required);
  }
  if (resource !== undefined) {
    keys(resource, ["key", "capacity", "meter"]);
    if (label(resource.key, 128) !== resource.key) invalid("资源名称不能含首尾空白。");
    integer(resource.capacity, 1, 1e9, "资源容量");
    if (resource.meter !== "slot" && resource.meter !== "quantity") invalid("请选择名额或库存。");
  }
  if (alternatives !== undefined) validateProposals(alternatives);
}

/** Absence of required information is a veto. Do not expose which private bound was hit. */
export function allowed(t: BotRankTerms, p: BotRankPrivatePolicy): boolean {
  if (p.currency !== undefined && p.currency !== t.currency) return false;
  if (p.minPriceMinor !== undefined && (t.priceMinor === undefined || t.priceMinor < p.minPriceMinor)) return false;
  if (p.maxPriceMinor !== undefined && (t.priceMinor === undefined || t.priceMinor > p.maxPriceMinor)) return false;
  if (p.minQuantity !== undefined && (t.quantity === undefined || t.quantity < p.minQuantity)) return false;
  if (p.maxQuantity !== undefined && (t.quantity === undefined || t.quantity > p.maxQuantity)) return false;
  if (p.maxDeliveryDays !== undefined && (t.deliveryDays === undefined || t.deliveryDays > p.maxDeliveryDays)) return false;
  if (p.maxAgentCostMinor !== undefined && (t.agentCostMinor === undefined || t.agentCostMinor > p.maxAgentCostMinor)) return false;
  if (p.resource?.meter === "quantity" && (t.quantity === undefined || t.quantity > p.resource.capacity)) return false;
  return Object.entries(p.required ?? {}).every(([k, v]) => t[k as keyof BotRankTerms] === v);
}

function closeness(offer: BotRankTerms, reference: BotRankTerms): number {
  if (offer.currency && reference.currency && offer.currency !== reference.currency) return 0;
  if (offer.unit && reference.unit && offer.unit !== reference.unit) return 0;
  let agreement = 0, n = 0;
  for (const field of termFields) {
    const a = offer[field], b = reference[field];
    if (b === undefined) continue;
    n++;
    if (a === b) agreement++;
    else if (typeof a === "number" && typeof b === "number") {
      agreement += 1 - Math.abs(a - b) / Math.max(a, b, 1);
    }
  }
  return n ? agreement / n : 0;
}

/** A delegated counteroffer can only be selected, never synthesized. The other
 * side's utility is a public-offer similarity proxy, not a private reservation.
 * The owner's ordering on explicitly approved alternatives defines ordinal utility. */
export function delegatedCounteroffer(
  policy: BotRankPrivatePolicy, peer: readonly BotRankTerms[], sent: ReadonlySet<string>,
): BotRankTerms | undefined {
  const approved = policy.alternatives ?? [];
  const options = approved.map((terms, index) => {
    const id = canonicalJson(terms);
    return {
      id, terms, status: !sent.has(id) && allowed(terms, policy) ? "SATISFIED" as const : "VIOLATED" as const,
      utilityA: 1 - index / approved.length,
      utilityB: peer.length ? Math.max(...peer.map(ref => closeness(terms, ref))) : 1,
    };
  });
  return weightedNash(options)?.terms;
}
