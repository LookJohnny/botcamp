import type { ContentModality, ImplicitMatchCriteria } from "@botcamp/contracts";
import { DISTRICT_PARENT_MAP } from "./fast-enricher.js";
import { cosineSimilarity256 } from "./steward-and-embed.js";
import type {
  CirclePairEvaluation,
  CircleStreamScoreInput,
  DiscoveryRerankOptions,
  DiscoveryRerankOutput,
  DiscoveryScoreInput,
  GroupDedupInput,
  KnownCircleSignature,
  ModalityFreshnessInput,
  PairablePostInput,
  RankedDiscoveryCandidate,
} from "./types.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const ALERT_GROUP_WINDOW_MS = 6 * HOUR_MS;
const MAX_OVERFLOW_IDS = 280;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function clamp01(val: number): number {
  return clamp(val, 0, 1);
}

function round4(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

/**
 * Gaussian time-decay curve:
 * G(dt; offset, scale, d) = exp(-max(0, dt - offset)^2 / (2 * sigma^2)),
 * where sigma = scale / sqrt(-2 * ln(d)).
 */
function gaussianDecay(
  ageMs: number,
  offsetMs: number,
  scaleMs: number,
  decayAtScale: number,
): number {
  const effectiveAge = Math.max(0, ageMs - offsetMs);
  if (effectiveAge === 0) {
    return 1;
  }
  const sigma = scaleMs / Math.sqrt(-2 * Math.log(decayAtScale));
  const exponent = -(effectiveAge * effectiveAge) / (2 * sigma * sigma);
  return Math.exp(exponent);
}

/**
 * Modality-aware semantic group resolution:
 * - `story`: collapses across authors when cosine >= 0.88 (viral repost dedup while keeping personal diaries separate)
 * - `supply` / `demand`: NEVER collapses across different authors; same-author reposts collapse at >= 0.84
 * - `event`: collapses only for same author + same circle at >= 0.84
 * - `alert`: collapses across authors when cosine >= 0.86 within a 6-hour window
 */
export function resolveModalitySemanticGroupId(input: GroupDedupInput): string {
  const candidates = input.neighbors
    .filter((n) => n.post_id !== input.post_id)
    .slice()
    .sort(
      (a, b) =>
        b.cosine - a.cosine ||
        a.created_at_ms - b.created_at_ms ||
        a.post_id.localeCompare(b.post_id),
    );

  for (const neighbor of candidates) {
    if (neighbor.primary_circle_id !== input.primary_circle_id ||
        neighbor.content_modality !== input.content_modality) {
      continue;
    }

    switch (input.content_modality) {
      case "story": {
        if (neighbor.cosine >= 0.88) {
          return neighbor.semantic_group_id;
        }
        break;
      }
      case "supply":
      case "demand":
      case "event": {
        if (
          neighbor.author_actor_id === input.author_actor_id &&
          neighbor.cosine >= 0.84
        ) {
          return neighbor.semantic_group_id;
        }
        break;
      }
      case "alert": {
        const timeDiff = Math.abs(input.created_at_ms - neighbor.created_at_ms);
        if (neighbor.cosine >= 0.86 && timeDiff <= ALERT_GROUP_WINDOW_MS) {
          return neighbor.semantic_group_id;
        }
        break;
      }
    }
  }

  return input.post_id;
}

/**
 * Modality-aware freshness curves (Gaussian decay + urgency/event boost + hard expiry).
 * Supports both positional parameters and an input object.
 */
export function computeModalityFreshness(
  modality: ContentModality,
  createdAtMs: number,
  nowMs: number,
  expiresAtMs?: number | null,
  eventStartAtMs?: number | null,
): number;
export function computeModalityFreshness(input: ModalityFreshnessInput): number;
export function computeModalityFreshness(
  modalityOrInput: ContentModality | ModalityFreshnessInput,
  createdAtMsArg?: number,
  nowMsArg?: number,
  expiresAtMsArg?: number | null,
  eventStartAtMsArg?: number | null,
): number {
  const modality: ContentModality =
    typeof modalityOrInput === "string"
      ? modalityOrInput
      : modalityOrInput.content_modality;
  const createdAtMs =
    typeof modalityOrInput === "string"
      ? (createdAtMsArg ?? 0)
      : modalityOrInput.created_at_ms;
  const nowMs =
    typeof modalityOrInput === "string"
      ? (nowMsArg ?? Date.now())
      : modalityOrInput.now_ms;
  const expiresAtMs =
    typeof modalityOrInput === "string"
      ? (expiresAtMsArg ?? null)
      : (modalityOrInput.expires_at_ms ?? null);
  const eventStartAtMs =
    typeof modalityOrInput === "string"
      ? (eventStartAtMsArg ?? null)
      : (modalityOrInput.event_start_at_ms ?? null);

  const ageMs = Math.max(0, nowMs - createdAtMs);

  switch (modality) {
    case "alert": {
      if (ageMs > 12 * HOUR_MS || (expiresAtMs !== null && nowMs >= expiresAtMs)) {
        return 0;
      }
      return round4(gaussianDecay(ageMs, 2 * HOUR_MS, 12 * HOUR_MS, 0.5));
    }

    case "demand": {
      if (expiresAtMs !== null && nowMs >= expiresAtMs) {
        return 0;
      }
      const base = gaussianDecay(ageMs, 12 * HOUR_MS, 7 * DAY_MS, 0.8);
      const urgency =
        expiresAtMs !== null
          ? Math.max(0, 1 - (expiresAtMs - nowMs) / (24 * HOUR_MS))
          : 0;
      const urgencyMultiplier = (1 + 0.35 * urgency) / 1.35;
      return round4(clamp01(base * urgencyMultiplier));
    }

    case "event": {
      if (
        (eventStartAtMs !== null && nowMs >= eventStartAtMs + 2 * HOUR_MS) ||
        (eventStartAtMs === null && expiresAtMs !== null && nowMs >= expiresAtMs)
      ) {
        return 0.05;
      }
      const base = gaussianDecay(ageMs, 24 * HOUR_MS, 7 * DAY_MS, 0.85);
      const isUpcoming72h =
        eventStartAtMs !== null &&
        eventStartAtMs > nowMs &&
        eventStartAtMs - nowMs <= 72 * HOUR_MS;
      return round4(clamp01(base * (isUpcoming72h ? 1.25 : 1.0)));
    }

    case "story": {
      return round4(gaussianDecay(ageMs, 24 * HOUR_MS, 14 * DAY_MS, 0.75));
    }

    case "supply": {
      if (expiresAtMs !== null && nowMs >= expiresAtMs) {
        return 0;
      }
      return round4(gaussianDecay(ageMs, 48 * HOUR_MS, 30 * DAY_MS, 0.8));
    }
  }
}

/**
 * Wheel 1 — Public Discovery Feed scoring formula.
 * Combines dynamic-weight multi-channel relevance, quality, modality freshness,
 * Bayesian engagement/screening prior, complementary intent boost, and draft dampening.
 */
export function scoreDiscoveryCandidate(input: DiscoveryScoreInput): number {
  let weightedSum = 0;
  let activeWeights = 0;

  if (input.semantic_cosine !== null) {
    const semNorm = clamp01((input.semantic_cosine - 0.25) / 0.75);
    weightedSum += 0.4 * semNorm;
    activeWeights += 0.4;
  }
  if (input.lexical_bm25_norm !== null) {
    weightedSum += 0.3 * clamp01(input.lexical_bm25_norm);
    activeWeights += 0.3;
  }
  if (input.circle_affinity !== null) {
    weightedSum += 0.15 * clamp01(input.circle_affinity);
    activeWeights += 0.15;
  }
  if (input.geo_match !== null) {
    weightedSum += 0.15 * clamp01(input.geo_match);
    activeWeights += 0.15;
  }

  const relevance = activeWeights > 0 ? weightedSum / activeWeights : 0.5;
  const quality = clamp01(input.quality_score);
  const freshness = clamp01(input.freshness);

  const impr = Math.max(0, input.consumed_count);
  const posSignal =
    Math.max(0, input.useful_count) +
    2.2 * Math.max(0, input.high_value_count) +
    1.5 * Math.max(0, input.matched_screening_count);
  const negSignal = 1.8 * Math.max(0, input.negative_count);
  const engage = clamp(1 + 0.18 * ((posSignal - negSignal) / (impr + 12)), 0.72, 1.35);

  const gamma = 0.35;
  const freshnessFactor = 1 - gamma + gamma * freshness;
  const modalityBoost = input.complements_viewer_intent ? 1.15 : 1.0;
  const draftDampening = input.is_draft ? 0.85 : 1.0;

  const rawScore =
    (0.7 * relevance + 0.3 * quality) *
    freshnessFactor *
    engage *
    modalityBoost *
    draftDampening;

  return round4(Math.max(0, rawScore));
}

/**
 * Discovery Rerank & Diversity Policy Chain:
 * 1. Collapse duplicates sharing `semantic_group_id` (keep highest score)
 * 2. Filter 7-day seen groups via `seen_group_checker`
 * 3. Enforce eligibility threshold (`>= 0.18`, bypassed by cold-start & following)
 * 4. Inject 1 unexposed cold-start post at slot index 1 (2nd card)
 * 5. Enforce author cap (max 1/page), circle cap (max 2 per 10 slots),
 *    and source-mix caps (following <= 1/2, joined_circles <= 1/2, swing_i2i <= 1/4)
 * 6. Return top `limit` as `page_ids` and up to 280 remaining IDs as `overflow_ids`
 */
export function applyDiscoveryRerankAndDiversity(
  candidates: readonly RankedDiscoveryCandidate[],
  options: DiscoveryRerankOptions,
): DiscoveryRerankOutput {
  const limit = Math.max(0, Math.floor(options.limit));
  if (limit === 0 || candidates.length === 0) {
    return Object.freeze({
      page_ids: Object.freeze([]),
      overflow_ids: Object.freeze([]),
      injected_cold_start_id: null,
    });
  }

  const minThreshold = options.min_score_threshold ?? 0.18;

  // Step 1: Sort descending by score (deterministic tie-breaks) and collapse by semantic_group_id
  const sorted = candidates
    .slice()
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.created_at_ms - a.created_at_ms ||
        a.post_id.localeCompare(b.post_id),
    );

  const grouped: RankedDiscoveryCandidate[] = [];
  const seenGroupsInPool = new Set<string>();
  for (const item of sorted) {
    const groupKey = item.semantic_group_id || item.post_id;
    if (seenGroupsInPool.has(groupKey)) {
      continue;
    }
    seenGroupsInPool.add(groupKey);
    grouped.push(item);
  }

  // Step 2 & 3: 7-day seen filter + Eligibility gate
  const eligible: RankedDiscoveryCandidate[] = [];
  for (const item of grouped) {
    const groupKey = item.semantic_group_id || item.post_id;
    if (options.seen_group_checker && options.seen_group_checker(groupKey)) {
      continue;
    }
    const bypassesGate = item.is_cold_start_unexposed || item.is_following_author;
    if (!bypassesGate && item.score < minThreshold) {
      continue;
    }
    eligible.push(item);
  }

  if (eligible.length === 0) {
    return Object.freeze({
      page_ids: Object.freeze([]),
      overflow_ids: Object.freeze([]),
      injected_cold_start_id: null,
    });
  }

  // Step 4: Identify cold-start injection candidate (slot index 1 = 2nd card)
  const coldStartPool = eligible.filter((c) => c.is_cold_start_unexposed);
  const nonSelfColdStart = coldStartPool.find(
    (c) => c.author_actor_id !== options.viewer_actor_id,
  );
  let injectedCandidate: RankedDiscoveryCandidate | null =
    nonSelfColdStart ?? coldStartPool[0] ?? null;

  // If limit >= 2 and there is another eligible candidate that will take slot 0,
  // avoid picking a cold-start candidate with the exact same author as slot 0 if an alternative exists.
  const firstGeneral = eligible.find((c) => c.post_id !== injectedCandidate?.post_id);
  if (
    limit >= 2 &&
    injectedCandidate &&
    firstGeneral &&
    injectedCandidate.author_actor_id === firstGeneral.author_actor_id
  ) {
    const altColdStart = coldStartPool.find(
      (c) =>
        c.author_actor_id !== firstGeneral.author_actor_id &&
        c.author_actor_id !== options.viewer_actor_id,
    ) ?? coldStartPool.find((c) => c.author_actor_id !== firstGeneral.author_actor_id);
    if (altColdStart) {
      injectedCandidate = altColdStart;
    }
  }

  const maxFollowing = Math.max(1, Math.floor(limit / 2));
  const maxJoinedCircle = Math.max(1, Math.floor(limit / 2));
  const maxSwingI2i = Math.max(1, Math.floor(limit / 4));
  const maxPerCircle = Math.max(2, Math.ceil((limit / 10) * 2));

  const authorCounts = new Map<string, number>();
  const circleCounts = new Map<string, number>();
  let followingCount = 0;
  let joinedCircleCount = 0;
  let swingCount = 0;

  const canTakeStrict = (item: RankedDiscoveryCandidate): boolean => {
    if ((authorCounts.get(item.author_actor_id) ?? 0) >= 1) {
      return false;
    }
    if (
      item.primary_circle_id !== null &&
      (circleCounts.get(item.primary_circle_id) ?? 0) >= maxPerCircle
    ) {
      return false;
    }
    if (item.is_following_author && followingCount >= maxFollowing) {
      return false;
    }
    if (item.is_joined_circle && joinedCircleCount >= maxJoinedCircle) {
      return false;
    }
    if (item.is_swing_i2i && swingCount >= maxSwingI2i) {
      return false;
    }
    return true;
  };

  const canTakeAuthorCircleOnly = (item: RankedDiscoveryCandidate): boolean => {
    if ((authorCounts.get(item.author_actor_id) ?? 0) >= 1) {
      return false;
    }
    if (
      item.primary_circle_id !== null &&
      (circleCounts.get(item.primary_circle_id) ?? 0) >= maxPerCircle
    ) {
      return false;
    }
    return true;
  };

  const commitItem = (item: RankedDiscoveryCandidate): void => {
    authorCounts.set(
      item.author_actor_id,
      (authorCounts.get(item.author_actor_id) ?? 0) + 1,
    );
    if (item.primary_circle_id !== null) {
      circleCounts.set(
        item.primary_circle_id,
        (circleCounts.get(item.primary_circle_id) ?? 0) + 1,
      );
    }
    if (item.is_following_author) followingCount += 1;
    if (item.is_joined_circle) joinedCircleCount += 1;
    if (item.is_swing_i2i) swingCount += 1;
  };

  const pickedIds = new Set<string>();
  const nonInjectedPage: RankedDiscoveryCandidate[] = [];
  const softDeferred: RankedDiscoveryCandidate[] = [];
  const capDeferred: RankedDiscoveryCandidate[] = [];

  // Reserve injected candidate's budget if we will inject it
  let willInject = false;
  if (injectedCandidate !== null) {
    willInject = true;
    pickedIds.add(injectedCandidate.post_id);
    commitItem(injectedCandidate);
  }

  const targetNonInjectedCount = willInject ? Math.max(0, limit - 1) : limit;

  // Primary strict pass (author, circle, following, joined_circle, swing_i2i)
  for (const item of eligible) {
    if (pickedIds.has(item.post_id)) {
      continue;
    }
    if (nonInjectedPage.length < targetNonInjectedCount && canTakeStrict(item)) {
      nonInjectedPage.push(item);
      pickedIds.add(item.post_id);
      commitItem(item);
    } else if (canTakeAuthorCircleOnly(item)) {
      softDeferred.push(item);
    } else {
      capDeferred.push(item);
    }
  }

  // Secondary pass: if strict source-mix caps left page under-filled because no alternative
  // sources exist in the pool, relax source-mix while STILL strictly enforcing author & circle caps.
  if (nonInjectedPage.length < targetNonInjectedCount) {
    const stillDeferred: RankedDiscoveryCandidate[] = [];
    for (const item of softDeferred) {
      if (
        nonInjectedPage.length < targetNonInjectedCount &&
        canTakeAuthorCircleOnly(item)
      ) {
        nonInjectedPage.push(item);
        pickedIds.add(item.post_id);
        commitItem(item);
      } else {
        stillDeferred.push(item);
      }
    }
    softDeferred.length = 0;
    softDeferred.push(...stillDeferred);
  }

  // Assemble final page with cold-start injected cleanly at slot index 1 (2nd card)
  const finalPage: RankedDiscoveryCandidate[] = [];
  if (willInject && injectedCandidate) {
    if (nonInjectedPage.length === 0) {
      finalPage.push(injectedCandidate);
    } else {
      const slot0 = nonInjectedPage[0] as RankedDiscoveryCandidate;
      finalPage.push(slot0);
      finalPage.push(injectedCandidate);
      for (let i = 1; i < nonInjectedPage.length; i += 1) {
        const nextItem = nonInjectedPage[i];
        if (nextItem) {
          finalPage.push(nextItem);
        }
      }
    }
  } else {
    finalPage.push(...nonInjectedPage);
  }

  const pageIds = finalPage.slice(0, limit).map((c) => c.post_id);
  const pageIdSet = new Set(pageIds);

  // Overflow keeps all remaining eligible candidates in ranked order (up to 280)
  const overflowIds: string[] = [];
  for (const item of eligible) {
    if (pageIdSet.has(item.post_id)) {
      continue;
    }
    overflowIds.push(item.post_id);
    if (overflowIds.length >= MAX_OVERFLOW_IDS) {
      break;
    }
  }

  const injectedResultId =
    willInject && injectedCandidate && pageIdSet.has(injectedCandidate.post_id)
      ? injectedCandidate.post_id
      : null;

  return Object.freeze({
    page_ids: Object.freeze(pageIds),
    overflow_ids: Object.freeze(overflowIds),
    injected_cold_start_id: injectedResultId,
  });
}

/**
 * Wheel 2 — Circle Space Stream scoring formula.
 * Prioritizes pinned posts (+100), rewards quality, active discussion, viewer pair fit,
 * and author Circle trust, with gentle activity decay and unread-activity soft prioritization.
 */
export function scoreCircleStreamCandidate(
  input: CircleStreamScoreInput,
): number {
  const pinnedBonus = input.is_pinned ? 100 : 0;
  const essenceBonus = input.is_essence ? 0.12 : 0;
  const quality = clamp01(input.quality_score);
  const discussHeat = Math.tanh(
    (Math.max(0, input.unique_repliers) +
      1.5 * Math.max(0, input.verified_matches)) /
      6,
  );
  const pairFit = clamp01(input.pair_fit_for_viewer);
  const authorTrust = clamp(input.author_trust_score, 0.15, 1.0);

  const inactiveMs = Math.max(0, input.now_ms - input.last_active_at_ms);
  const activityDecay = gaussianDecay(
    inactiveMs,
    6 * HOUR_MS,
    10 * DAY_MS,
    0.75,
  );
  const unreadMultiplier = input.has_unread_activity ? 1.0 : 0.78;

  const streamScore =
    (0.32 * quality +
      0.28 * discussHeat +
      0.22 * pairFit +
      0.18 * authorTrust +
      essenceBonus) *
    activityDecay *
    unreadMultiplier;

  return round4(pinnedBonus + Math.max(0, streamScore));
}

function areModalitiesComplementary(
  a: ContentModality,
  b: ContentModality,
): "supply_demand" | "event_buddy" | null {
  if (
    (a === "supply" && b === "demand") ||
    (a === "demand" && b === "supply")
  ) {
    return "supply_demand";
  }
  if (
    (a === "event" && b === "demand") ||
    (a === "demand" && b === "event")
  ) {
    return "event_buddy";
  }
  return null;
}

function evaluateBudgetCompatibility(
  critA: ImplicitMatchCriteria | null,
  critB: ImplicitMatchCriteria | null,
): { readonly compatible: boolean; readonly score: number; readonly highlight: string | null } {
  const hasA =
    critA !== null && (critA.budget_min !== null || critA.budget_max !== null);
  const hasB =
    critB !== null && (critB.budget_min !== null || critB.budget_max !== null);

  if (!hasA && !hasB) {
    return { compatible: true, score: 0.65, highlight: null };
  }
  if (!hasA || !hasB) {
    return { compatible: true, score: 0.72, highlight: null };
  }

  const loA = critA.budget_min ?? 0;
  const hiA = critA.budget_max ?? Number.POSITIVE_INFINITY;
  const loB = critB.budget_min ?? 0;
  const hiB = critB.budget_max ?? Number.POSITIVE_INFINITY;

  if (hiA < loB || hiB < loA) {
    return { compatible: false, score: 0, highlight: null };
  }

  return { compatible: true, score: 1.0, highlight: "预算与报价区间吻合" };
}

function hasDealbreakerCollision(
  postWithRule: PairablePostInput,
  counterpart: PairablePostInput,
): boolean {
  const dealbreakers = postWithRule.implicit_criteria?.dealbreakers ?? [];
  if (dealbreakers.length === 0) {
    return false;
  }
  const counterpartText = `${counterpart.title}\n${counterpart.body}`.normalize("NFKC");

  for (const rule of dealbreakers) {
    if (rule.includes("中介")) {
      const pitchesBroker =
        /(?:房产中介|公寓管家直营|收取中介费|半个月中介费|多套可选|全城皆有)/.test(
          counterpartText,
        );
      if (pitchesBroker) {
        return true;
      }
    }
    if (rule.includes("外包")) {
      const pitchesOutsource =
        /(?:承接外包|软件外包|专业外包团队|外包开发)/.test(counterpartText) &&
        !/(?:谢绝外包|不接外包|非外包)/.test(counterpartText);
      if (pitchesOutsource) {
        return true;
      }
    }
    if (rule.includes("纯概念") || rule.includes("无原型")) {
      const admitsNoPrototype =
        /(?:暂无原型|仅有想法|纯概念阶段|只有PPT)/i.test(counterpartText);
      if (admitsNoPrototype) {
        return true;
      }
    }
    if (rule.includes("黄牛") || rule.includes("溢价")) {
      const pitchesScalper =
        /(?:溢价出|高价出|加价转|代拍押金)/.test(counterpartText) &&
        !/(?:无溢价|原价转|谢绝溢价)/.test(counterpartText);
      if (pitchesScalper) {
        return true;
      }
    }
  }

  return false;
}

// Legacy public posts have free text only. Require an explicit, shared
// leisure activity on both sides before considering two seeker posts.
function buddyActivity(a: PairablePostInput, b: PairablePostInput): string | null {
  if (a.content_modality !== "demand" || b.content_modality !== "demand") return null;
  const texts = [a, b].map(p => (p.title + " " + p.body).normalize("NFKC")
    .replace(/(?:星期|礼拜)/g, "周").replace(/周天/g, "周日")
    .replace(/周末/g, "周六周日").replace(/早上/g, "上午").replace(/夜间/g, "晚上"));
  if (!texts.every(text => /(?:找|寻|求|约)[^。！？,，]{0,10}搭子/.test(text) &&
      !/(?:不|别|无需|谢绝)(?:再|想)?(?:找|寻|求|约)|求购|采购|求租/.test(text))) return null;
  const [left, right] = texts;
  if (!left || !right) return null;
  const activity = [
    "网球", "乒乓球", "羽毛球", "篮球", "足球", "排球", "跑步", "骑行", "游泳", "徒步", "爬山", "健身", "桌游", "滑雪", "露营",
  ].find(name => left.includes(name) && right.includes(name));
  if (!activity) return null;
  for (const pattern of [/周[一二三四五六日]/g, /上午|下午|晚上/g, /单打|双打/g, /(?<!\d)[1-6]\.[05](?!\d)/g]) {
    const lhs = left.match(pattern);
    const rhs = right.match(pattern);
    if (lhs && rhs && !lhs.some(v => rhs.includes(v))) return null;
  }
  return activity;
}

function evaluateGeoFit(
  postA: PairablePostInput,
  postB: PairablePostInput,
): { readonly compatible: boolean; readonly score: number; readonly highlight: string | null } {
  if (
    postA.geo_city !== null &&
    postB.geo_city !== null &&
    postA.geo_city !== postB.geo_city
  ) {
    return { compatible: false, score: 0, highlight: null };
  }

  if (postA.geo_city !== null && postA.geo_city === postB.geo_city) {
    const dA = postA.geo_district;
    const dB = postB.geo_district;
    if (dA !== null && dB !== null) {
      if (dA === dB) {
        return {
          compatible: true,
          score: 1.0,
          highlight: `同区契合 · ${postA.geo_city}${dA}`,
        };
      }
      const parentA = DISTRICT_PARENT_MAP[dA] ?? dA;
      const parentB = DISTRICT_PARENT_MAP[dB] ?? dB;
      if (parentA === parentB) {
        return {
          compatible: true,
          score: 0.96,
          highlight: `相邻片区 · ${dA}/${dB}`,
        };
      }
      return {
        compatible: true,
        score: 0.64,
        highlight: `同城 · ${postA.geo_city}`,
      };
    }
    return {
      compatible: true,
      score: 0.85,
      highlight: `同城契合 · ${postA.geo_city}`,
    };
  }

  // Non-geo or open-region circle (e.g., hardtech VC or national fan circle)
  return { compatible: true, score: 0.78, highlight: null };
}

/**
 * Evaluates intra-circle supply, event and mutual activity matches.
 * Returns `null` if incompatible, same-author, cross-circle, expired, budget-disjoint,
 * geo-city-mismatched, dealbreaker-conflicted, or below the `0.62` pairing threshold.
 */
export function evaluateCirclePostPairing(
  postA: PairablePostInput,
  postB: PairablePostInput,
  nowMs: number,
  circle?: Pick<KnownCircleSignature, "title" | "domain_tags" | "geo_city">,
): CirclePairEvaluation | null {
  if (
    postA.post_id === postB.post_id ||
    postA.author_actor_id === postB.author_actor_id ||
    postA.circle_id !== postB.circle_id
  ) {
    return null;
  }

  if (
    (postA.expires_at_ms !== null && postA.expires_at_ms <= nowMs) ||
    (postB.expires_at_ms !== null && postB.expires_at_ms <= nowMs)
  ) {
    return null;
  }

  const activity = buddyActivity(postA, postB);
  const pairKind = areModalitiesComplementary(
    postA.content_modality,
    postB.content_modality,
  );
  if (!pairKind && !activity) return null;
  if (circle?.geo_city && [postA, postB].some(p => p.geo_city && p.geo_city !== circle.geo_city)) {
    return null;
  }

  // An exporter and a buyer can be based in different cities. Only bypass
  // distance for trade, never for a local circle or an in-person activity.
  const trade = /外贸|跨境|进出口|国际贸易/;
  const remote = !circle?.geo_city && pairKind === "supply_demand" && (
    (circle && trade.test([circle.title, ...circle.domain_tags].join(" "))) ||
    [postA, postB].every(p => trade.test(p.title + " " + p.body))
  );
  const geo = remote ? { compatible: true, score: 0.78, highlight: null } : evaluateGeoFit(postA, postB);
  if (!geo.compatible) {
    return null;
  }

  const budget = evaluateBudgetCompatibility(
    postA.implicit_criteria,
    postB.implicit_criteria,
  );
  if (!budget.compatible) {
    return null;
  }

  if (
    hasDealbreakerCollision(postA, postB) ||
    hasDealbreakerCollision(postB, postA)
  ) {
    return null;
  }

  const cosine = clamp01(cosineSimilarity256(postA.embedding, postB.embedding));

  // Keyword & implicit must-have tag overlap
  const tagsA = new Set(
    [
      ...postA.keywords,
      ...(postA.implicit_criteria?.must_have_tags ?? []),
    ].map((t) => t.toLowerCase()),
  );
  const tagsB = new Set(
    [
      ...postB.keywords,
      ...(postB.implicit_criteria?.must_have_tags ?? []),
    ].map((t) => t.toLowerCase()),
  );

  const sharedTags: string[] = [];
  for (const tag of postA.keywords) {
    if (tagsB.has(tag.toLowerCase()) && !sharedTags.includes(tag)) {
      sharedTags.push(tag);
    }
  }
  const unionSize = new Set([...tagsA, ...tagsB]).size;
  const tagOverlapRatio =
    unionSize > 0 ? Math.min(1, sharedTags.length / Math.min(4, unionSize)) : 0;

  // Mutual clean-direct / dealbreaker alignment bonus
  const textCombinedA = `${postA.title}\n${postA.body}`;
  const textCombinedB = `${postB.title}\n${postB.body}`;
  const mutualNoBroker =
    /(?:个人转租|房东直租|无中介费|直租|不接中介|谢绝中介|中介勿扰)/.test(
      textCombinedA,
    ) &&
    /(?:个人转租|房东直租|无中介费|直租|不接中介|谢绝中介|中介勿扰)/.test(
      textCombinedB,
    );

  const slotFit = clamp01(
    budget.score * 0.58 +
      tagOverlapRatio * 0.32 +
      (mutualNoBroker ? 0.16 : 0.05),
  );

  const freshA = computeModalityFreshness(
    postA.content_modality,
    postA.created_at_ms,
    nowMs,
    postA.expires_at_ms,
    null,
  );
  const freshB = computeModalityFreshness(
    postB.content_modality,
    postB.created_at_ms,
    nowMs,
    postB.expires_at_ms,
    null,
  );
  const freshFit = Math.sqrt(Math.max(0, freshA) * Math.max(0, freshB));

  const pairScore = round4(
    clamp01(0.45 * cosine + 0.25 * slotFit + 0.15 * geo.score + 0.15 * freshFit),
  );

  if (pairScore < 0.62) {
    return null;
  }

  const highlights: string[] = [];
  if (activity) highlights.push(`双方都在寻找${activity}搭子`);
  if (geo.highlight) {
    highlights.push(geo.highlight);
  }
  if (budget.highlight) {
    highlights.push(budget.highlight);
  }
  if (mutualNoBroker) {
    highlights.push("均支持直连免中介");
  }
  if (sharedTags.length > 0) {
    highlights.push(`核心要素重合：${sharedTags.slice(0, 3).join(" / ")}`);
  }
  if (highlights.length === 0) {
    highlights.push(
      pairKind === "event_buddy" ? "活动时间与约伴方向一致" : "供需方向高度互补",
    );
  }

  const prefix =
    activity ? "圈内约伴" : pairKind === "event_buddy" ? "同城组局与约伴高度契合" : "圈内供需高度互补";
  const reasonZh = `${prefix}：${highlights.slice(0, 3).join("，")}。`;

  return Object.freeze({
    pair_score: pairScore,
    match_score_100: Math.max(62, Math.min(99, Math.round(pairScore * 100))),
    reason_zh: reasonZh,
    highlights: Object.freeze(highlights.slice(0, 4)),
  });
}
