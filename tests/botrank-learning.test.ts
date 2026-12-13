import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RANK_FEEDBACK, RANK_OUTCOMES } from "../packages/contracts/src/botrank-learning.js";
import { LearningStore } from "../services/api/src/botrank/learning.js";
import { nodeKey, ScopedGraph, type RankNode, type RankEdge } from "../services/api/src/botrank/graph.js";
import { DAY, betaPosterior, reputationPosterior } from "../services/api/src/botrank/reputation.js";
import { collectSamples, trainFromSnapshot } from "../services/api/src/botrank/learning-dataset.js";
import { FEATURE_VERSION, RULES, readModelConfig, validateModel, temporalSplit, pointwise } from "../services/api/src/botrank/learning-ranker.js";

const viewer = "user0", scope = "circle:trade", peer = "seller1";
const ctx = { viewerId: viewer, peerId: peer, intentId: "buy1", matchId: "pair1", scope, domain: "trade", task: "goods" };
const card = { ...ctx, candidateId: "sell1", features: { base: 0.4, coverage: 0.8 }, position: 1, reason: "可定制" };
const receipt = { ...ctx, kind: "delivered" as const, evidenceId: "receipt-1" };
const human = (id: string): RankNode => ({ id, kind: "human" });
let now: number;
let db: DatabaseSync;
let store: LearningStore;
beforeEach(() => {
  now = 1_700_000_000_000;
  db = new DatabaseSync(":memory:");
  store = new LearningStore(db, () => now, { mode: "rules" });
});
afterEach(() => db.close());

describe("BotRank learning ledger", () => {
  it("preserves feature snapshots, exposure positions and stable request ids across restart", () => {
    const item = { ...card, requestId: "load1", negotiationId: "talk1", propensity: 0.05 };
    const id = store.recordRecommendation(item);
    const other = new LearningStore(db, () => now);
    expect(other.recordRecommendation(item)).toBe(id);
    expect(other.recordRecommendation({ ...item, requestId: "load2" })).not.toBe(id);
    const row = db.prepare("SELECT * FROM botrank_recommendations WHERE id=?").get(id);
    expect(row).toMatchObject({ exposed: now, position: 1, model: RULES, feature_schema: FEATURE_VERSION,
      features: JSON.stringify(card.features), propensity: 0.05, negotiation: "talk1" });
    const trace = other.trace(viewer, id);
    expect(trace).toMatchObject({ reason: card.reason, events: [], intentId: card.intentId, candidateId: card.candidateId });
    expect(trace).not.toHaveProperty("peer");
    expect(trace).not.toHaveProperty("features");
    expect(other.trace("trespasser", id)).toBeUndefined();
    expect(() => other.recordFeedback(peer, id, "useful")).toThrow();
    expect(() => other.recordFeedback(viewer, id, "paid" as "useful")).toThrow();
    expect(() => other.recordRecommendation({ ...item, features: { raw: NaN } })).toThrow();
    expect(() => other.recordRecommendation({ ...item, position: 0 })).toThrow();
    expect(() => other.recordRecommendation({ ...item, propensity: 0 })).toThrow();
    now += 366 * DAY;
    expect(other.trace(viewer, id)).toBeUndefined();
    expect(() => other.recordFeedback(viewer, id, "later")).toThrow();
  });

  it("distinguishes silence, explicit rejection, postponement and a personal completion report", () => {
    const id = store.recordRecommendation(card);
    expect(store.signal(ctx)).toMatchObject({ hidden: false, preference: 0.5, affinity: 0.5, samples: 0 });
    const postpone = store.recordFeedback(viewer, id, "later");
    expect(store.recordFeedback(viewer, id, "later")).toBe(postpone);
    expect(store.signal(ctx).hidden).toBe(true);
    now += 7 * DAY;
    expect(store.signal(ctx).hidden).toBe(false);
    store.recordFeedback(viewer, id, "mismatch");
    expect(store.signal(ctx).hidden).toBe(true);
    expect(store.signal({ ...ctx, scope: "other" }).hidden).toBe(false);
    expect(store.signal({ ...ctx, matchId: "another" }).hidden).toBe(false);
    expect(store.signal(ctx).preference).toBe(0.5);
    store.recordFeedback(viewer, id, "completed");
    expect(store.signal(ctx)).toMatchObject({ hidden: false, reputation: 0.5, samples: 0 });
  });

  it("keeps assistant responses separate from human feedback and platform receipts", () => {
    const id = store.recordRecommendation(card);
    for (const kind of RANK_FEEDBACK) store.recordFeedback(viewer, id, kind);
    store.recordFeedback(viewer, id, "useful", "assistant");
    store.recordFeedback(viewer, id, "mismatch", "assistant");
    expect(store.signal(ctx).hidden).toBe(false);
    expect(() => store.recordFeedback(viewer, id, "completed", "assistant")).toThrow();
    for (const kind of RANK_OUTCOMES) {
      const verified = { ...receipt, kind, evidenceId: kind + "1", negotiationId: "talk1" };
      const event = store.outcome(verified);
      expect(event).toBeTruthy();
      expect(store.outcome(verified)).toBe(event);
    }
    const events = store.trace(viewer, id)?.events ?? [];
    expect(events.filter(e => e.by === "agent")).toHaveLength(2);
    expect(events.filter(e => e.by === "human")).toHaveLength(RANK_FEEDBACK.length);
    expect(events.filter(e => e.by === "platform")).toHaveLength(RANK_OUTCOMES.length);
    expect(events.at(-1)).toMatchObject({ kind: "repeated", negotiationId: "talk1" });
    expect(events.at(-1)).not.toHaveProperty("evidenceId");
  });

  it("learns only inside authorized sessions and removes the actor's data when leaving", () => {
    const first = store.recordRecommendation(card);
    store.recordFeedback(viewer, first, "useful");
    store.setConsent(viewer, scope, true);
    expect(store.signal(ctx).preference).toBe(0.5);
    const next = store.recordRecommendation(card);
    store.recordFeedback(viewer, next, "useful");
    store.outcome(receipt);
    expect(store.signal(ctx).preference).toBeGreaterThan(0.5);
    expect(store.signal(ctx).affinity).toBeGreaterThan(0.5);
    store.setConsent(viewer, scope, false);
    expect(store.signal(ctx)).toMatchObject({ preference: 0.5, affinity: 0.5 });
    store.setConsent(viewer, scope, true);
    expect(store.signal(ctx)).toMatchObject({ preference: 0.5, affinity: 0.5 });
    store.revoke(viewer, scope);
    expect(store.trace(viewer, next)).toBeUndefined();
    expect(store.signal(ctx).samples).toBe(0);
    expect(store.consent(viewer, scope)).toBe(false);
  });

  it("rolls back exposure and outcome atomically with enclosing business changes", () => {
    db.exec("BEGIN");
    const id = store.recordRecommendation(card);
    store.outcome(receipt);
    expect(store.signal(ctx).samples).toBe(1);
    db.exec("ROLLBACK");
    expect(store.signal(ctx).samples).toBe(0);
    expect(store.trace(viewer, id)).toBeUndefined();
    expect(store.outcome(receipt)).toBeUndefined();
    expect(store.outcome({ ...receipt, scope: "wrong" })).toBeUndefined();
  });
});

describe("Scoped posterior reliability", () => {
  it("matches exact Beta(1,1) quantiles and downweights two perfect outcomes against 990/1000", () => {
    const flat = betaPosterior(0, 0, 0, [1, 1]);
    expect(flat.interval[0]).toBeCloseTo(0.025, 9);
    expect(flat.interval[1]).toBeCloseTo(0.975, 9);
    const few = betaPosterior(2, 0);
    const many = betaPosterior(990, 10);
    expect(few.mean).toBeCloseTo(4 / 6);
    expect(few.variance).toBeCloseTo(8 / 252);
    expect(few.mean).toBeLessThan(many.mean);
    expect(few.interval[0]).toBeLessThan(many.interval[0]);
    expect(few.variance).toBeGreaterThan(many.variance);
    expect(many.interval[0]).toBeLessThan(many.mean);
    expect(many.interval[1]).toBeGreaterThan(many.mean);
  });
  it("separates identity, industry, task and scope, retains credibility and decays to a neutral prior", () => {
    store.recordRecommendation(card);
    store.outcome({ ...receipt, source: "external", metrics: { quality: true, punctuality: false, accuracy: true, response: false } });
    expect(store.posterior(ctx, "quality").alpha).toBeCloseTo(2.6);
    expect(store.posterior(ctx, "punctuality").mean).toBeLessThan(0.5);
    expect(store.posterior(ctx, "response").mean).toBeLessThan(0.5);
    expect(store.posterior(ctx, "accuracy").mean).toBeGreaterThan(0.5);
    for (const changed of [{ scope: "other" }, { domain: "sport" }, { task: "service" },
      { subjectKind: "agent" as const }, { subjectKind: "organization" as const }]) {
      expect(store.signal({ ...ctx, ...changed }).samples).toBe(0);
    }
    expect(store.signal(ctx).samples).toBe(1);
    now += 180 * DAY;
    expect(store.posterior(ctx, "quality").alpha).toBeCloseTo(2.3);
    store.outcome({ ...receipt, kind: "refunded", evidenceId: "refund1" });
    expect(store.posterior(ctx, "reliability").mean).toBeLessThan(0.5);
    expect(store.posterior(ctx, "refund").mean).toBeGreaterThan(0.5);
    store.outcome({ ...receipt, evidenceId: "replayed" });
    expect(store.posterior(ctx, "reliability").mean).toBeLessThan(0.5);
    expect(store.signal(ctx).samples).toBe(1);
  });
  it("ignores self claims, duplicated receipts and limits the influence of repeat counterparties", () => {
    const observation = { transaction: "one", at: now, success: true, source: "platform" as const, counterparty: "a" };
    const claims = reputationPosterior([{ ...observation, source: "agent" }, { ...observation, source: "human" }], now);
    expect(claims.samples).toBe(0);
    expect(reputationPosterior([observation, observation], now).samples).toBe(1);
    const repeats = Array.from({ length: 100 }, (_, i) => ({ ...observation, transaction: String(i) }));
    expect(reputationPosterior(repeats, now).effectiveSamples).toBeLessThanOrEqual(4);
    expect(reputationPosterior(repeats.map(r => ({ ...r, counterparty: r.transaction })), now).effectiveSamples).toBe(100);
  });
});

function edge(a: string, b: string, extra: Partial<RankEdge> = {}): RankEdge {
  return { from: human(a), to: human(b), relation: "COMPLETED", evidence: a + b, at: now, expiresAt: now + DAY,
    weight: 1, confidence: 1, viewerId: viewer, scope, ...extra };
}
describe("Permission-scoped graph learning", () => {
  it("conserves restart mass for isolated and dangling nodes, omits unauthorized, future and expired evidence", () => {
    const graph = new ScopedGraph(viewer, scope, [
      edge("a", "b"), edge("a", "c", { scope: "x" }), edge("a", "c", { viewerId: "x" }),
      edge("a", "c", { at: now + 1 }), edge("a", "c", { expiresAt: now }), edge("a", "c", { relation: "RECOMMENDED" }),
    ], now);
    const seed = [{ node: human("a"), mass: 0.8 }, { node: human("z"), mass: 0.2 }];
    const walk = graph.walk(seed);
    expect([...walk.values.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(walk.residual).toBeLessThan(1e-7);
    expect(walk.values.has(nodeKey(human("c")))).toBe(false);
    expect(graph.walk([{ node: human("z"), mass: 1 }]).values.get(nodeKey(human("z")))).toBeCloseTo(1);
    expect(graph.walk(seed, 1, 1).values.get(nodeKey(human("b")))).toBeCloseTo(0.8);
  });
  it("makes two-hop recommendations from authorized common work and excludes disputed pairs", () => {
    const links = [edge("a", "x"), edge("a", "b"), edge("b", "x"), edge("b", "c"), edge("a", "d", { at: now - 365 * DAY })];
    const graph = new ScopedGraph(viewer, scope, links, now);
    const walk = graph.walk([{ node: human("a"), mass: 1 }]);
    const ranked = (id: string) => graph.score(human("a"), human(id), walk);
    expect(ranked("b").commonNeighbors).toBeGreaterThan(0);
    expect(ranked("c").collaborative).toBeGreaterThan(0);
    expect(ranked("c").probabilityScore).toBeGreaterThan(ranked("z").probabilityScore);
    expect(ranked("b").pageRank).toBeGreaterThan(ranked("d").pageRank);
    const negative = new ScopedGraph(viewer, scope, [...links, edge("a", "b", { relation: "DISPUTED" })], now);
    expect(negative.score(human("a"), human("b"), walk).probabilityScore).toBe(0);
  });
  it("rechecks permissions and expiration in persistent graph traversal", () => {
    expect(store.link(edge(viewer, peer))).toBe(false);
    store.setConsent(viewer, scope, true);
    expect(store.link(edge(viewer, peer))).toBe(true);
    expect(store.signal(ctx).affinity).toBeGreaterThan(0.5);
    now += DAY;
    expect(store.signal(ctx).affinity).toBe(0.5);
  });
});

function trainingFixture() {
  const before = now;
  const options = { scope, trainEnd: before + 20 * DAY, validationEnd: before + 40 * DAY,
    testEnd: before + 60 * DAY, horizon: 7 * DAY, version: "pilot.1" };
  store.setConsent(viewer, scope, true);
  for (let period = 0; period < 3; period++) {
    now = before + 20 * DAY * period;
    for (let i = 0; i < 24; i++) {
      const n = period * 24 + i;
      const positive = i % 2 === 1;
      const matchId = "pair" + n;
      const recommendationId = store.recordRecommendation({
        ...card, matchId, requestId: "query" + Math.floor(n / 2),
        position: positive ? 2 : 1, features: { base: 0.5, coverage: Number(positive) },
      });
      store.recordFeedback(viewer, recommendationId, "viewed");
      store.outcome({ ...receipt, matchId, evidenceId: "receipt" + n, kind: positive ? "delivered" : "refunded" });
    }
  }
  return options;
}

describe("Offline ranking, consent and model safety", () => {
  it("separates weak labels, unknowns and verified outcomes, embargoes split boundaries", () => {
    const options = trainingFixture();
    const id = store.recordRecommendation({ ...card, matchId: "extra" });
    store.recordRecommendation({ ...card, matchId: "no-reply" });
    store.recordFeedback(viewer, id, "useful", "agent");
    expect(collectSamples(db, options)).toHaveLength(72);
    expect(collectSamples(db, { ...options, allowWeak: true })).toHaveLength(73);
    const samples = collectSamples(db, options);
    const split = temporalSplit(samples, options.trainEnd - 15 * DAY, options.validationEnd, options.testEnd, options.horizon);
    expect(split.excluded).toBe(24);
    expect(split.train).toHaveLength(0);
    store.setConsent(viewer, scope, false);
    expect(collectSamples(db, options)).toHaveLength(0);
    expect(() => trainFromSnapshot(db, options)).toThrow();
    store.setConsent(viewer, scope, true);
    expect(collectSamples(db, options)).toHaveLength(0);
  });
  it("trains a reproducible artifact, checks shadow scores, stable cohorts and immediate rollback", () => {
    const options = trainingFixture();
    const { report, model } = trainFromSnapshot(db, options);
    expect(trainFromSnapshot(db, options).model).toEqual(model);
    expect(model.examples).toBe(24);
    expect(report.test.learned.ndcg).toBeCloseTo(1);
    expect(report.test.rules.ndcg).toBeLessThan(1);
    const feature = { coverage: 1, base: 0.5 };
    expect(pointwise.predict(model, feature)).toBeGreaterThan(pointwise.predict(model, { coverage: 0, base: 0.5 }));
    const score = () => store.rescore(viewer, 0.5, feature, "pair", scope);
    store.reload({ mode: "shadow", model });
    expect(score()).toMatchObject({ score: 0.5, shadowVersion: model.version, modelVersion: RULES });
    expect(score().shadowScore).toBeGreaterThan(0.5);
    store.reload({ mode: "ab", model, percent: 0 });
    expect(score().cohort).toBe("control");
    store.reload({ mode: "ab", model, percent: 100 });
    expect(score().cohort).toBe("treatment");
    expect(score().score).toBeGreaterThan(0.5);
    store.setConsent(viewer, "other", true);
    expect(store.rescore(viewer, 0.5, feature, "pair", "other").modelVersion).toBe(RULES);
    store.reload({ mode: "rules" });
    expect(score()).toEqual({ score: 0.5, modelVersion: RULES });
    expect(() => validateModel({ ...model, featureVersion: FEATURE_VERSION + "!" })).toThrow();
    expect(() => validateModel({ ...model, weights: [NaN] })).toThrow();
    const dir = mkdtempSync(join(tmpdir(), "botrank-model-"));
    try {
      const config = { BOTRANK_MODEL_MODE: "live", BOTRANK_MODEL_FILE: join(dir, "model.json") };
      expect(readModelConfig(config).mode).toBe("rules");
      writeFileSync(config.BOTRANK_MODEL_FILE, JSON.stringify(model));
      expect(readModelConfig(config).model).toEqual(model);
      writeFileSync(config.BOTRANK_MODEL_FILE, "invalid");
      expect(readModelConfig(config).mode).toBe("rules");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("limits exploration to near-ties in one eligibility class and records assignment probabilities", () => {
    store.reload({ mode: "rules", exploration: 0.05 });
    const rows = [1, 0.99, 0.89, 0.88, 0.86, 0.5];
    const explore = (q: string) => store.explore(viewer, scope, q, rows, x => x, x => x > 0.88 ? "ready" : "pending");
    expect(explore("abc").every(r => r.propensity === 1)).toBe(true);
    store.setConsent(viewer, scope, true);
    const variations = Array.from({ length: 300 }, (_, i) => explore(String(i)));
    expect(variations.some(v => v[0]?.propensity === 0.05)).toBe(true);
    for (const v of variations) {
      expect(v.slice(2).every(r => r.propensity === 1)).toBe(true);
      expect(v.slice(2).map(r => r.row)).toEqual(rows.slice(2));
    }
    expect(explore("abc")).toEqual(explore("abc"));
  });
});

describe("Rollback and revocation boundaries", () => {
  it("cannot reuse cached walks from a rolled back savepoint or another database caller", () => {
    store.setConsent(viewer, scope, true);
    db.exec("SAVEPOINT temporary_grant");
    store.link(edge(viewer, peer));
    expect(store.signal(ctx).affinity).toBeGreaterThan(0.5);
    db.exec("ROLLBACK TO temporary_grant; RELEASE temporary_grant");
    expect(store.signal(ctx).affinity).toBe(0.5);
    const second = new LearningStore(db, () => now);
    second.link(edge(viewer, peer));
    expect(store.signal(ctx).affinity).toBeGreaterThan(0.5);
    second.revoke(peer, scope);
    expect(store.signal(ctx).affinity).toBe(0.5);
  });

  it("removes an exiting member's service identity while preserving unrelated scope history", () => {
    const agent = { ...card, subjectKind: "agent" as const, peerOwnerId: "operator" };
    const id = store.recordRecommendation(agent);
    store.outcome(receipt);
    expect(store.signal(agent).samples).toBe(1);
    const other = store.recordRecommendation({ ...agent, scope: "other" });
    store.outcome({ ...receipt, scope: "other" });
    store.revoke("operator", scope);
    expect(store.trace(viewer, id)).toBeUndefined();
    expect(store.signal(agent).samples).toBe(0);
    expect(store.signal({ ...agent, scope: "other" }).samples).toBe(1);
    expect(store.trace(viewer, other)?.events).toHaveLength(1);
  });
});

it("attributes repeat cooperation to an earlier verified delivery, not to an impression or replay", () => {
  store.setConsent(viewer, scope, true);
  const original = store.recordRecommendation(card);
  now++;
  const refresh = store.recordRecommendation(card);
  store.recordFeedback(viewer, refresh, "useful");
  store.outcome({ ...receipt, transactionId: "order-1" });
  expect(store.trace(viewer, original)?.events.map(e => e.kind)).toEqual(["delivered"]);
  now++;
  store.outcome({ ...receipt, transactionId: "order-1", evidenceId: "same-order" });
  expect(store.posterior(ctx, "repeat").samples).toBe(0);
  const next = { ...card, intentId: "buy2", matchId: "pair2" };
  const second = store.recordRecommendation(next);
  store.recordFeedback(viewer, second, "completed");
  expect(store.posterior(ctx, "repeat").samples).toBe(0);
  now++;
  const event = { ...receipt, matchId: next.matchId, transactionId: "order-2", evidenceId: "receipt-2" };
  store.outcome(event);
  store.outcome(event);
  expect(store.posterior(ctx, "repeat").samples).toBe(1);
  expect(store.trace(viewer, original)?.events.filter(e => e.kind === "repeated")).toHaveLength(1);
  expect(store.trace(viewer, second)?.events.map(e => e.kind)).toEqual(["completed", "delivered"]);
  store.setConsent(viewer, scope, false);
  store.setConsent(viewer, scope, true);
  now++;
  store.recordRecommendation({ ...card, intentId: "buy3", matchId: "pair3" });
  store.outcome({ ...receipt, matchId: "pair3", transactionId: "order-3", evidenceId: "receipt-3" });
  expect(store.trace(viewer, second)?.events.some(e => e.kind === "repeated")).toBe(false);
});

it("does not link agents, humans, organizations, tasks, other audiences or grants through repeated deliveries", () => {
  store.setConsent(viewer, scope, true);
  store.setConsent(viewer, "other", true);
  const original = { ...card, subjectKind: "agent" as const, peerOwnerId: "staff" };
  const id = store.recordRecommendation(original);
  store.outcome({ ...receipt, transactionId: "one" });
  const others = [
    { subjectKind: "human" as const },
    { subjectKind: "organization" as const },
    { peerId: "another-agent" },
    { peerId: "team-2-agent", peerOwnerId: "another-team" },
    { scope: "other" },
    { task: "translation" },
    { domain: "service" },
  ];
  for (const [i, diff] of others.entries()) {
    now += DAY;
    const changed = { ...original, ...diff, matchId: "p" + i };
    store.recordRecommendation(changed);
    store.outcome({ ...receipt, scope: changed.scope, matchId: changed.matchId,
      transactionId: changed.matchId, evidenceId: changed.matchId });
    expect(store.posterior(changed, "repeat").samples).toBe(0);
  }
  expect(store.posterior(original, "repeat").samples).toBe(0);
  expect(store.trace(viewer, id)?.events.map(e => e.kind)).toEqual(["delivered"]);
  expect(store.posterior(original, "reliability").samples).toBe(1);
});

it("keeps a shared receipt in its own channel when both a public post and an A2A result contributed", () => {
  store.setConsent(viewer, scope, true);
  const history: string[] = [];
  for (const n of [1, 2]) {
    now += DAY;
    for (const domain of ["plaza", "commerce"]) {
      const item = { ...card, domain, matchId: domain + n };
      const id = store.recordRecommendation(item);
      if (n === 1) history.push(id);
      store.outcome({ ...receipt, matchId: item.matchId, transactionId: "order" + n,
        evidenceId: domain + "-delivery" + n });
    }
  }
  for (const id of history) {
    expect(store.trace(viewer, id)?.events.map(e => e.kind)).toEqual(["delivered", "repeated"]);
  }
});

it("uses insertion order for distinct deliveries in the same millisecond and rejects a changed recipient on retry", () => {
  store.setConsent(viewer, scope, true);
  const one = { ...card, subjectKind: "agent" as const, requestId: "batch-1", peerOwnerId: "operator" };
  const id = store.recordRecommendation(one);
  expect(() => store.recordRecommendation({ ...one, peerId: "other", peerOwnerId: "other-owner" })).toThrow();
  expect(db.prepare("SELECT * FROM botrank_subject_owners WHERE owner='other-owner'").all()).toEqual([]);
  store.outcome({ ...receipt, transactionId: "o1" });
  const two = { ...card, subjectKind: "agent" as const, matchId: "later", peerOwnerId: "operator" };
  store.recordRecommendation(two);
  store.outcome({ ...receipt, matchId: "later", transactionId: "o2", evidenceId: "delivery2" });
  expect(store.trace(viewer, id)?.events.map(r => r.kind)).toEqual(["delivered", "repeated"]);
  expect(store.posterior(one, "repeat").samples).toBe(1);
});

it("trains on the exact rule score used for serving, isolating shared request ids from other users", () => {
  const model = validateModel({ kind: "logistic", featureVersion: FEATURE_VERSION, version: "pilot", scope,
    fields: ["base"], weights: [2], intercept: 0, trainedThrough: 1, examples: 24 });
  store.reload({ mode: "live", model });
  for (const who of [viewer, "another-user"]) {
    store.setConsent(who, scope, true);
    const decision = store.rescore(who, 0.65, card.features, ctx.matchId, scope);
    const expected = 0.8 * 0.65 + 0.2 * pointwise.predict(model, { base: 0.65 });
    expect(decision.score).toBeCloseTo(expected);
    store.recordRecommendation({ ...card, viewerId: who, ...decision, requestId: "shared" });
    store.outcome({ ...receipt, viewerId: who, evidenceId: who, transactionId: who });
  }
  const rows = collectSamples(db, {scope, version:"pilot.2", trainEnd:now + 5 * DAY,
    validationEnd:now + 10 * DAY, testEnd:now + 15 * DAY, horizon:DAY});
  expect(rows).toHaveLength(2);
  expect(rows[0]?.query).not.toEqual(rows[1]?.query);
  expect(rows.map(row => row.features.base)).toEqual([0.65, 0.65]);
  expect(readModelConfig({BOTRANK_MODEL_MODE:"shadow",BOTRANK_EXPLORE_PROBABILITY:"0.05"}).exploration).toBe(0);
});

describe("Bounded multi-viewer slate reads and writes", () => {
  function item<T>(rows: T[], index: number): T {
    const value = rows[index];
    if (value === undefined) throw Error("Missing slate item");
    return value;
  }
  it("keeps arbitrary input order, duplicate keys, scopes, task-specific feedback and posterior limits across chunks", () => {
    const cards = Array.from({ length: 290 }, (_, n) => ({
      ...card, viewerId: "u" + (n % 5), peerId: "peer" + n, subjectKind: n % 2 ? "agent" as const : "human" as const,
      peerOwnerId: "owner" + n, matchId: "match" + n, task: n % 2 ? "audio" : "video",
      position: n + 1, requestId: "slate", scope: n % 3 ? scope : "members",
    }));
    for (const event of cards) if (event.viewerId === "u0") store.setConsent(event.viewerId, event.scope, true);
    const ids = store.recordRecommendations([...cards, item(cards, 1), item(cards, 1)]);
    expect(ids.slice(-2)).toEqual([ids[1], ids[1]]);
    expect(store.recordRecommendations(cards)).toEqual(ids.slice(0, cards.length));
    expect(store.recordRecommendations([])).toEqual([]);
    expect(store.signals([])).toEqual([]);
    for (const i of [0, 1, 5, 30, 32, 128, 150, 258, 289]) {
      const current = item(cards, i);
      store.recordFeedback(current.viewerId, item(ids, i), i % 2 ? "mismatch" : "useful");
      store.outcome({ ...current, kind: "delivered", evidenceId: "receipt" + i });
    }
    const changed = [...cards, { ...item(cards, 1), peerId: "other" }, { ...item(cards, 5), task: "translation" }].reverse();
    now += DAY;
    const signals = store.signals(changed);
    expect(signals).toEqual(changed.map(x => store.signal(x)));
    expect(signals.slice(0, 2).every(x => x.samples === 0 && !x.hidden && x.reliabilityLower === undefined)).toBe(true);
    expect(signals.at(-1)).toMatchObject({ samples: 1, latestFeedback: "useful", hidden: false,
      reliabilityLower: store.posterior(item(cards, 0), "reliability").interval[0] });
    expect(signals.at(-1)?.preference).toBeGreaterThan(0.5);
    expect(signals.at(-2)).toMatchObject({ samples: 1, latestFeedback: "mismatch", hidden: true, preference: 0.5 });
    expect(db.prepare("SELECT COUNT(*) n FROM botrank_subject_owners").get()?.n).toBe(145);
  });

  it("rolls back every previous chunk if a retry changes the configured subject", () => {
    const exposures = Array.from({ length: 70 }, (_, n) => ({
      ...card, subjectKind: "agent" as const, peerOwnerId: "org", requestId: "query" + n,
    }));
    expect(() => store.recordRecommendations([...exposures, { ...item(exposures, 0), peerId: "another" }])).toThrow();
    for (const name of ["botrank_recommendations", "botrank_subject_owners"]) {
      expect(db.prepare("SELECT COUNT(*) n FROM " + name).get()?.n).toBe(0);
    }
  });
});

it("limits shared model consent to the original synchronous slate and reacts to revocation", () => {
  const model = validateModel({ kind: "logistic", featureVersion: FEATURE_VERSION, version: "batch.1", scope,
    fields: ["base"], weights: [1], intercept: 0, trainedThrough: 10, examples: 48 });
  store.reload({ mode: "live", model });
  store.setConsent(viewer, scope, true);
  db.exec("BEGIN");
  const rescore = store.makeRescorer(viewer, scope);
  for (const base of [0.1, 0.5, 0.7]) {
    expect(rescore(base, { base })).toEqual(store.rescore(viewer, base, { base }, ctx.matchId, scope));
    expect(rescore(base, { base }).modelVersion).toBe("batch.1");
  }
  new LearningStore(db, () => now).setConsent(viewer, scope, false);
  expect(rescore(0.5, { base: 0.5 }).modelVersion).toBe(RULES);
  db.exec("ROLLBACK");
  expect(rescore(0.5, { base: 0.5 }).modelVersion).toBe("batch.1");
  new LearningStore(db, () => now).setConsent(viewer, scope, false);
  expect(rescore(0.5, { base: 0.5 }).modelVersion).toBe(RULES);
});
