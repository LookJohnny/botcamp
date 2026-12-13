import type { DatabaseSync } from "node:sqlite";
import {
  RANK_OUTCOMES, type RankDimension, type RankFeedback, type RankEvidence, type RankOutcome, type RankPosterior, type RankSubject,
} from "@botcamp/contracts";
import { ExposureLedger, invalidRank, rankInputs, type ExposureRow, type RankContext } from "./feedback.js";
import { nodeKey, ScopedGraph, type RankEdge, type RankNode, type Relation, type WalkResult, type WalkSeed } from "./graph.js";
import {
  decide, hashFraction, readModelConfig, RULES, validateModel,
  type Features, type ModelConfig, type RankDecision,
} from "./learning-ranker.js";
import { betaPosterior, DAY, evidenceWeight, reputationPosterior, type ReputationEvidence } from "./reputation.js";

export type VerifiedOutcome = {
  viewerId: string;
  matchId: string;
  scope: string;
  kind: RankOutcome;
  evidenceId: string;
  negotiationId?: string;
  transactionId?: string;
  source?: RankEvidence;
  /** Trusted event handlers supply only measured dimensions. Absence is not failure. */
  metrics?: Partial<Record<RankDimension, boolean>>;
  confidence?: number;
};

const dimensionWeights = {
  reliability: 0.45, punctuality: 0.12, quality: 0.15, accuracy: 0.08, response: 0.05,
  dispute: -0.06, refund: -0.06, repeat: 0.03,
};
const bounded = (n: number) => Math.max(0, Math.min(1, n));
const subject: RankSubject = "human";
type SignalInput = RankContext & { intentId?: string; agentId?: string };
type Signal = {
  hidden: boolean;
  latestFeedback: RankFeedback | undefined;
  reputation: number;
  samples: number;
  reliabilityLower: number | undefined;
  preference: number;
  affinity: number;
};
type Subject = Pick<RankContext, "scope" | "peerId" | "domain" | "task" | "subjectKind">;
function keys(context: Subject) {
  return [context.scope, context.subjectKind ?? subject, context.peerId, context.domain, context.task ?? ""] as const;
}

function facts(event: VerifiedOutcome) {
  const values = { ...event.metrics };
  switch (event.kind) {
    case "delivered": values.reliability = true; break;
    case "refunded": values.refund = true; values.reliability = false; break;
    case "disputed": values.dispute = true; break;
    case "repeated": values.repeat = true; break;
    // A cancellation may be caused by either party and does not automatically establish fault.
  }
  return Object.entries(values) as [RankDimension, boolean][];
}

type CachedWalk = { identity: string; graph: ScopedGraph; walk: WalkResult; until: number };

/** Server only. No mutable model or outcome is accepted from the product's feedback endpoint. */
export class LearningStore extends ExposureLedger {
  private config: ModelConfig;
  private readonly cache = new Map<string, CachedWalk>();

  constructor(db: DatabaseSync, now = Date.now, config = readModelConfig()) {
    super(db, now);
    this.config = config;
    if (config.model) validateModel(config.model);
  }

  /** Re-read a server-owned JSON artifact, or immediately return to the transparent baseline. */
  reload(config = readModelConfig()): void {
    if (config.model) validateModel(config.model);
    this.config = config;
  }

  /** Capture consent once per synchronous slate. A retained scorer falls back to live
   * checks outside its transaction, after an event loop turn or a consent change. */
  makeRescorer(viewerId: string, scope: string): (base: number, features: Features) => RankDecision {
    const config = this.config;
    let reusable = config.mode !== "rules" && this.db.isTransaction;
    const generation = this.consentGeneration;
    const authorized = reusable && this.consent(viewerId, scope);
    if (reusable) queueMicrotask(() => { reusable = false; });
    return (base, features) => {
      const ruleScore = bounded(base);
      const useModel = this.config.mode !== "rules" &&
        (reusable && this.db.isTransaction && generation === this.consentGeneration && config === this.config
          ? authorized : this.consent(viewerId, scope));
      const decision = useModel ? decide(this.config, viewerId, scope, base, features) :
        { score: ruleScore, modelVersion: RULES };
      // Train on the adjusted rule score used at serving, never the blended prediction.
      return features.base === ruleScore ? decision : { ...decision, ruleScore };
    };
  }

  rescore(viewerId: string, base: number, features: Features, _key: string, scope = ""): RankDecision {
    return this.makeRescorer(viewerId, scope)(base, features);
  }

  /** Adjacent pairs are fixed before drawing. Never move a pending card above a verified one. */
  explore<T>(viewerId: string, scope: string, requestId: string, rows: readonly T[],
    score: (row: T) => number, group: (row: T) => string) {
    const result = rows.map(row => ({ row, propensity: 1 }));
    const p = this.config.exploration ?? 0;
    if (this.config.mode === "shadow" || !(p > 0 && p <= 0.05) || !this.consent(viewerId, scope)) return result;
    for (let i = 0; i < result.length - 1; i += 2) {
      const left = result[i], right = result[i + 1];
      if (!left || !right || group(left.row) !== group(right.row)
        || !(Math.abs(score(left.row) - score(right.row)) <= 0.03)) continue;
      const swap = hashFraction([viewerId, scope, requestId, String(i)]) < p;
      left.propensity = right.propensity = swap ? p : 1 - p;
      if (swap) [result[i], result[i + 1]] = [right, left];
    }
    return result;
  }

  private refresh(subject: Subject, dimension: RankDimension): RankPosterior {
    const key = keys(subject);
    const now = this.now();
    const evidence = this.sql(`SELECT viewer AS counterparty,transaction_id AS tx,source,success,at,confidence
      FROM botrank_proofs WHERE scope=? AND subject=? AND peer=? AND domain=? AND task=? AND dimension=?`)
      .all(...key, dimension).map(row => ({
        counterparty: String(row.counterparty), transaction: String(row.tx), source: row.source as RankEvidence,
        success: !!row.success, at: Number(row.at), confidence: Number(row.confidence),
      } satisfies ReputationEvidence));
    const post = reputationPosterior(evidence, now);
    this.sql("INSERT OR REPLACE INTO botrank_reputation VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(...key, dimension, now, post.alpha, post.beta, post.samples,
        post.mean, post.variance, post.interval[0], post.interval[1]);
    return post;
  }

  posterior(subject: Subject, dimension: RankDimension): RankPosterior {
    const row = this.sql(`SELECT alpha,beta,as_of,samples FROM botrank_reputation
      WHERE scope=? AND subject=? AND peer=? AND domain=? AND task=? AND dimension=?`).get(...keys(subject), dimension);
    if (!row) return betaPosterior(0, 0);
    const decay = 2 ** (-Math.max(0, this.now() - Number(row.as_of)) / (180 * DAY));
    return betaPosterior((Number(row.alpha) - 2) * decay, (Number(row.beta) - 2) * decay, Number(row.samples));
  }

  private recordProof(row: ExposureRow, event: VerifiedOutcome, source: RankEvidence) {
    const target = { peerId: row.peer, subjectKind: row.subject, scope: row.scope, domain: row.domain, task: row.task };
    const transaction = event.transactionId ?? row.match_id;
    for (const [dimension, success] of facts(event)) {
      if (!Object.hasOwn(dimensionWeights, dimension) || typeof success !== "boolean") invalidRank();
      const key = [...keys(target), dimension, transaction];
      const old = this.sql(`SELECT source,viewer,success FROM botrank_proofs WHERE scope=? AND subject=?
        AND peer=? AND domain=? AND task=? AND dimension=? AND transaction_id=?`).get(...key);
      if (old) {
        if (old.viewer !== row.viewer) invalidRank();
        if (evidenceWeight[old.source as RankEvidence] > evidenceWeight[source]) continue;
        // Replays and later optimistic claims must not erase a refund or dispute on the same order.
        if (old.source === source && (Boolean(old.success) === success || success === (dimensionWeights[dimension] > 0))) continue;
      }
      this.sql("INSERT OR REPLACE INTO botrank_proofs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(...key, row.viewer, source, event.evidenceId, this.now(), Number(success), event.confidence ?? 1);
      this.refresh(target, dimension);
    }
  }

  /** Attribute repeat cooperation to the earlier delivery. Never manufacture a negative
   * for a first-time buyer, or carry history across a revocation / new grant. */
  private repeat(row: ExposureRow, event: VerifiedOutcome, source: RankEvidence, at: number) {
    if (!row.session || row.session !== this.session(row.viewer, row.scope)) return false;
    const key = [row.scope, row.subject, row.peer, row.domain, row.task];
    const transaction = event.transactionId ?? row.match_id;
    if (this.sql(`SELECT 1 FROM botrank_proofs WHERE scope=? AND subject=? AND peer=? AND domain=?
      AND task=? AND dimension='reliability' AND transaction_id=?`).get(...key, transaction)) return false;
    const previous = this.sql(`SELECT r.*,p.transaction_id FROM botrank_proofs p
      JOIN botrank_events e ON e.viewer=p.viewer AND e.scope=p.scope AND e.source=p.source
        AND e.evidence=p.evidence AND e.kind='delivered'
      JOIN botrank_recommendations r ON r.id=e.recommendation
      WHERE p.scope=? AND p.subject=? AND p.peer=? AND p.domain=? AND p.task=?
        AND p.dimension='reliability' AND p.success=1 AND p.viewer=? AND p.at<=? AND r.session=?
      ORDER BY p.at DESC,p.rowid DESC LIMIT 1`).get(...key, row.viewer, at, row.session) as
        (ExposureRow & { transaction_id: string }) | undefined;
    if (!previous) return false;
    // The same order can have a valid attribution in a public feed and a commerce inbox.
    const evidenceId = JSON.stringify(["repeat", ...key, previous.transaction_id, transaction]);
    this.append(previous, { kind: "repeated", by: source, at },
      JSON.stringify([source, "repeated", evidenceId]), source, evidenceId);
    this.recordProof(previous, { ...event, matchId: previous.match_id, kind: "repeated", metrics: {},
      transactionId: previous.transaction_id, evidenceId }, source);
    return true;
  }

  outcome(event: VerifiedOutcome): string | undefined {
    const source = event.source ?? "platform";
    if (!RANK_OUTCOMES.includes(event.kind) || !event.evidenceId || !["bilateral", "platform", "external"].includes(source)
      || (event.confidence !== undefined && !(event.confidence > 0 && event.confidence <= 1))) invalidRank();
    return this.atomic(() => {
      const row = this.latest(event.viewerId, event.scope, event.matchId);
      if (!row || row.viewer === row.peer) return;
      const at = this.now();
      const entry = this.append(row, { kind: event.kind, by: source, at,
        ...(event.negotiationId ? { negotiationId: event.negotiationId } : {}) },
      JSON.stringify([source, event.kind, event.evidenceId]), source, event.evidenceId);
      if (!entry.inserted) return entry.id;
      const repeated = event.kind === "delivered" && this.repeat(row, event, source, at);
      this.recordProof(row, event, source);
      const relation: Partial<Record<RankOutcome, Relation>> = {
        accepted: "ACCEPTED", confirmed: "COLLABORATED_WITH", delivered: "COMPLETED",
        repeated: "REPEAT_PURCHASE", disputed: "DISPUTED", refunded: "DISPUTED",
      };
      const verb = repeated ? "REPEAT_PURCHASE" : relation[event.kind];
      if (verb && row.session && row.session === this.session(row.viewer, row.scope)) {
        const peer = { kind: row.subject, id: row.peer };
        const edge: RankEdge = {
          viewerId: row.viewer, scope: row.scope, from: { kind: "human", id: row.viewer },
          to: peer, relation: verb, at, expiresAt: at + 365 * DAY, weight: 1,
          confidence: evidenceWeight[source] * (event.confidence ?? 1),
          evidence: event.transactionId ?? row.match_id,
        };
        this.link(edge);
        this.link({ ...edge, from: { kind: "intent", id: row.intent }, expiresAt: Math.min(row.expires, edge.expiresAt) });
      }
      return entry.id;
    });
  }

  /** Trusted callers project only edges whose source permissions cover this viewer and scope. */
  link(edge: RankEdge): boolean {
    if (!this.consent(edge.viewerId, edge.scope) || edge.at > this.now() || edge.expiresAt <= this.now()
      || !(edge.weight > 0 && edge.weight <= 1 && edge.confidence > 0 && edge.confidence <= 1)
      || !edge.evidence || !Number.isSafeInteger(edge.expiresAt)) return false;
    this.sql(`INSERT INTO botrank_relationships VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(viewer,scope,origin,dest,relation,evidence) DO UPDATE SET
      at=excluded.at,expires=excluded.expires,weight=excluded.weight,confidence=excluded.confidence
      WHERE excluded.at > at`)
      .run(edge.viewerId, edge.scope, nodeKey(edge.from), nodeKey(edge.to), edge.relation, edge.evidence,
        edge.at, edge.expiresAt, edge.weight, edge.confidence);
    return true;
  }

  private affinity(input: SignalInput, session: string, version: string): number {
    const now = this.now();
    const { viewerId, scope } = input;
    const actor = { kind: "human", id: viewerId } satisfies RankNode;
    // The revision lives in the same savepoint as an edge change. A concurrent write or a
    // rollback therefore invalidates stale walks without discarding all walks after every card.
    const identity = JSON.stringify([session, input.intentId, input.agentId, version]);
    let cached = this.cache.get(identity);
    if (!cached || cached.until <= now) {
      const rows = this.sql(`SELECT * FROM botrank_relationships WHERE viewer=? AND scope=? AND expires>?
        ORDER BY at DESC,rowid DESC LIMIT 2000`).all(viewerId, scope, now);
      let until = now + 60_000;
      const edges = rows.map(row => {
        const [kind, id] = JSON.parse(String(row.origin)) as [RankNode["kind"], string];
        const [toKind, toId] = JSON.parse(String(row.dest)) as [RankNode["kind"], string];
        until = Math.min(until, Number(row.expires));
        return {
          viewerId, scope, from: { kind, id }, to: { kind: toKind, id: toId },
          at: Number(row.at), expiresAt: Number(row.expires), relation: row.relation as Relation,
          evidence: String(row.evidence), weight: Number(row.weight), confidence: Number(row.confidence),
        };
      });
      const graph = new ScopedGraph(viewerId, scope, edges, now);
      const seed: WalkSeed[] = [{ node: actor, mass: 0.5 }];
      if (input.intentId) seed.push({ node: { kind: "intent", id: input.intentId }, mass: 0.35 });
      if (input.agentId) seed.push({ node: { kind: "agent", id: input.agentId }, mass: 0.15 });
      cached = { identity, graph, walk: graph.walk(seed), until };
      if (this.cache.size >= 16) {
        const oldest = this.cache.keys().next();
        if (!oldest.done) this.cache.delete(oldest.value);
      }
    }
    this.cache.delete(identity);
    this.cache.set(identity, cached);
    const target = { kind: input.subjectKind ?? subject, id: input.peerId };
    const link = cached.graph.score(actor, target, cached.walk);
    return 0.5 + 0.5 * link.probabilityScore;
  }

  signal(input: SignalInput): Signal {
    return this.signals([input])[0] ?? invalidRank();
  }

  /** Both sides of a slate share two indexed reads per chunk. A preference is considered
   * only if the exposure bears the current viewer's exact learning grant. */
  signals(inputs: readonly SignalInput[]): Signal[] {
    const result: Signal[] = [];
    const now = this.now();
    for (let start = 0; start < inputs.length; start += 128) {
      const batch = inputs.slice(start, start + 128);
      const cte = rankInputs(batch.length, ["viewer", "match_id", "scope", "subject", "peer", "domain", "task"]);
      const bound = batch.flatMap(x => [x.viewerId, x.matchId, ...keys(x)]);
      const rows = this.sql(cte + `SELECT x.ordinal,c.session,h.kind AS feedback,h.at AS feedback_at,
          p.kind AS prior,p.source AS prior_source,p.at AS prior_at,
          CASE WHEN c.session IS NOT NULL AND EXISTS(SELECT 1 FROM botrank_relationships g
            WHERE g.viewer=x.viewer AND g.scope=x.scope AND g.expires>?) THEN v.stamp ELSE NULL END AS stamp
        FROM inputs x LEFT JOIN botrank_consent c ON c.viewer=x.viewer AND c.scope=x.scope
        LEFT JOIN botrank_graph_epoch v ON v.scope=x.scope
        LEFT JOIN botrank_events h ON h.id=(
          SELECT a.id FROM botrank_events a JOIN botrank_recommendations r ON r.id=a.recommendation
          WHERE a.viewer=x.viewer AND a.scope=x.scope AND a.match_id=x.match_id AND a.source='human'
            AND a.kind<>'viewed' AND r.subject=x.subject AND r.peer=x.peer AND r.domain=x.domain AND r.task=x.task
          ORDER BY a.at DESC,a.rowid DESC LIMIT 1)
        LEFT JOIN botrank_events p ON p.id=(
          SELECT b.id FROM botrank_recommendations t JOIN botrank_events b ON b.recommendation=t.id
          WHERE c.session IS NOT NULL AND t.viewer=x.viewer AND t.scope=x.scope AND t.session=c.session
            AND t.subject=x.subject AND t.peer=x.peer AND t.domain=x.domain AND t.task=x.task
            AND b.source IN ('human','agent') AND b.kind NOT IN ('viewed','later')
          ORDER BY b.at DESC,b.rowid DESC LIMIT 1)
        ORDER BY x.ordinal`).all(...bound, now);
      for (const row of rows) {
        const input = batch[Number(row.ordinal)];
        if (!input) invalidRank();
        const latestFeedback = (row.feedback ?? undefined) as RankFeedback | undefined;
        const hidden = latestFeedback === "mismatch" ||
          (latestFeedback === "later" && now - Number(row.feedback_at) < 7 * DAY);
        const effect = !row.prior ? 0 : (row.prior === "mismatch" ? -1 : 1) * (row.prior_source === "agent" ? 0.08 : 0.25)
          * 2 ** (-Math.max(0, now - Number(row.prior_at)) / (30 * DAY));
        const affinity = row.session && row.stamp ? this.affinity(input, String(row.session), String(row.stamp)) : 0.5;
        result.push({ hidden, latestFeedback, reputation: 0.5, samples: 0, reliabilityLower: undefined,
          preference: 0.5 + effect, affinity });
      }
      const metrics = this.sql(cte + `SELECT x.ordinal,m.dimension,m.as_of,m.alpha,m.beta,m.samples
        FROM inputs x JOIN botrank_reputation m ON m.scope=x.scope AND m.subject=x.subject AND m.peer=x.peer
          AND m.domain=x.domain AND m.task=x.task ORDER BY x.ordinal,m.dimension`).all(...bound);
      for (const metric of metrics) {
        const signal = result[start + Number(metric.ordinal)];
        if (!signal) invalidRank();
        const decay = 2 ** (-Math.max(0, now - Number(metric.as_of)) / (180 * DAY));
        const a = (Number(metric.alpha) - 2) * decay;
        const b = (Number(metric.beta) - 2) * decay;
        const key = metric.dimension as RankDimension;
        signal.reputation += dimensionWeights[key] * ((2 + a) / (4 + a + b) - 0.5);
        if (key === "reliability" && Number(metric.samples) > 0) {
          signal.samples = Number(metric.samples);
          signal.reliabilityLower = betaPosterior(a, b, signal.samples).interval[0];
        }
      }
    }
    return result;
  }

  /** Leaving a scope removes both directions of personal history and recomputes affected posteriors. */
  revoke(viewerId: string, scope: string): void {
    this.atomic(() => {
      this.setConsent(viewerId, scope, false);
      const rows = this.sql(`SELECT DISTINCT subject,peer,domain,task,dimension FROM botrank_proofs
        WHERE scope=? AND viewer=? AND NOT (subject='human' AND peer=?)`).all(scope, viewerId, viewerId);
      this.sql("DELETE FROM botrank_proofs WHERE scope=? AND viewer=?").run(scope, viewerId);
      const owned = this.sql("SELECT subject,peer FROM botrank_subject_owners WHERE scope=? AND owner=?").all(scope, viewerId);
      this.sql("DELETE FROM botrank_subject_owners WHERE scope=? AND owner=?").run(scope, viewerId);
      this.sql(`DELETE FROM botrank_events WHERE recommendation IN
        (SELECT id FROM botrank_recommendations WHERE scope=? AND viewer=?)`).run(scope, viewerId);
      this.sql("DELETE FROM botrank_recommendations WHERE scope=? AND viewer=?").run(scope, viewerId);
      for (const account of [{ subject: "human", peer: viewerId }, ...owned]) {
        const subject = account.subject as RankSubject, peer = String(account.peer);
        const node = nodeKey({ kind: subject, id: peer });
        this.sql("DELETE FROM botrank_relationships WHERE scope=? AND (origin=? OR dest=?)").run(scope, node, node);
        this.sql("DELETE FROM botrank_proofs WHERE scope=? AND subject=? AND peer=?").run(scope, subject, peer);
        this.sql("DELETE FROM botrank_reputation WHERE scope=? AND subject=? AND peer=?").run(scope, subject, peer);
        this.sql(`DELETE FROM botrank_events WHERE recommendation IN
          (SELECT id FROM botrank_recommendations WHERE scope=? AND subject=? AND peer=?)`).run(scope, subject, peer);
        this.sql("DELETE FROM botrank_recommendations WHERE scope=? AND subject=? AND peer=?").run(scope, subject, peer);
      }
      for (const row of rows) this.refresh({ scope, subjectKind: row.subject as RankSubject, peerId: String(row.peer),
        domain: String(row.domain), task: String(row.task) }, row.dimension as RankDimension);
      this.cache.clear();
    });
  }
}
