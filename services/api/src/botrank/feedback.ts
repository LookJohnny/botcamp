import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError, RANK_FEEDBACK,
  type RankEvent, type RankFeedback, type RankSubject, type RankTrace,
} from "@botcamp/contracts";
import { FEATURE_VERSION, RULES, snapshot, type Features } from "./learning-ranker.js";
import { DAY } from "./reputation.js";

export interface RankContext {
  viewerId: string;
  scope: string;
  peerId: string;
  domain: string;
  task?: string;
  subjectKind?: RankSubject;
  matchId: string;
}

export interface RankExposure extends RankContext {
  intentId: string;
  candidateId: string;
  peerOwnerId?: string;
  requestId?: string;
  position: number;
  reason: string;
  features: Features;
  ruleScore?: number;
  modelVersion?: string;
  propensity?: number;
  negotiationId?: string;
  shadowScore?: number;
  shadowVersion?: string;
  cohort?: string;
  expiresAt?: number;
}

export type ExposureRow = {
  id: string; viewer: string; scope: string; domain: string; task: string; subject: RankSubject;
  peer: string; intent: string; match_id: string; candidate: string; model: string; position: number;
  reason: string; exposed: number; expires: number; session: string | null;
};

export function invalidRank(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "无效的推荐记录或反馈。");
}

/** Positional inputs give a stable projection even when PostgreSQL returns a different row order.
 * Only column names from this module and learning.ts are interpolated. All data remains bound. */
export function rankInputs(count: number, columns: readonly string[]) {
  const bind = columns.map(() => "CAST(? AS TEXT)").join(",");
  const rows = Array.from({ length: count }, (_, index) => "(" + index + "," + bind + ")");
  return "WITH inputs(ordinal," + columns.join(",") + ") AS (VALUES " + rows.join(",") + ") ";
}

const consentVersions = new WeakMap<DatabaseSync, number>();

/** This server-side ledger stores only a minimal reason safe for the viewer, never a draft or raw evidence.
 * Callers must validate the live visibility of each underlying post before returning a trace or accepting feedback. */
export class ExposureLedger {
  protected readonly db: DatabaseSync;
  protected readonly now: () => number;
  protected get consentGeneration(): number { return consentVersions.get(this.db) ?? 0; }
  private readonly queries = new Map<string, StatementSync>();

  constructor(db: DatabaseSync, now = Date.now) {
    this.db = db;
    this.now = now;
    this.atomic(() => db.exec(`
      CREATE TABLE IF NOT EXISTS botrank_consent(
        viewer TEXT NOT NULL, scope TEXT NOT NULL, session TEXT NOT NULL, granted INTEGER NOT NULL,
        PRIMARY KEY(viewer,scope)
      );
      CREATE TABLE IF NOT EXISTS botrank_subject_owners(
        scope TEXT NOT NULL, owner TEXT NOT NULL, subject TEXT NOT NULL, peer TEXT NOT NULL,
        PRIMARY KEY(scope,owner,subject,peer)
      );
      CREATE TABLE IF NOT EXISTS botrank_recommendations(
        id TEXT PRIMARY KEY, viewer TEXT NOT NULL, scope TEXT NOT NULL, request_id TEXT NOT NULL,
        intent TEXT NOT NULL, match_id TEXT NOT NULL, candidate TEXT NOT NULL, peer TEXT NOT NULL,
        domain TEXT NOT NULL, task TEXT NOT NULL, subject TEXT NOT NULL,
        feature_schema TEXT NOT NULL, features TEXT NOT NULL, model TEXT NOT NULL, position INTEGER NOT NULL,
        reason TEXT NOT NULL, exposed INTEGER NOT NULL, expires INTEGER NOT NULL, propensity REAL NOT NULL,
        negotiation TEXT, session TEXT, shadow REAL, shadow_version TEXT, cohort TEXT,
        UNIQUE(viewer,scope,request_id,intent,match_id,candidate)
      );
      CREATE INDEX IF NOT EXISTS br_match_thread ON botrank_recommendations(viewer,scope,match_id,exposed DESC);
      CREATE INDEX IF NOT EXISTS br_scope_history ON botrank_recommendations(scope,exposed);
      CREATE INDEX IF NOT EXISTS br_peer_history ON botrank_recommendations(scope,peer);
      CREATE INDEX IF NOT EXISTS br_preference ON botrank_recommendations(viewer,scope,subject,peer,domain,task,session);
      CREATE TABLE IF NOT EXISTS botrank_events(
        id TEXT PRIMARY KEY, recommendation TEXT NOT NULL REFERENCES botrank_recommendations(id) ON DELETE CASCADE,
        viewer TEXT NOT NULL, scope TEXT NOT NULL, match_id TEXT NOT NULL, actor TEXT NOT NULL, source TEXT NOT NULL,
        kind TEXT NOT NULL, at INTEGER NOT NULL, evidence TEXT, negotiation TEXT, dedup TEXT NOT NULL,
        UNIQUE(viewer,scope,dedup)
      );
      CREATE INDEX IF NOT EXISTS br_event_thread ON botrank_events(viewer,scope,match_id,source,at DESC);
      CREATE INDEX IF NOT EXISTS br_event_trace ON botrank_events(recommendation,at);
      CREATE INDEX IF NOT EXISTS br_event_evidence ON botrank_events(viewer,scope,evidence,source,kind);
      CREATE TABLE IF NOT EXISTS botrank_relationships(
        viewer TEXT NOT NULL, scope TEXT NOT NULL, origin TEXT NOT NULL, dest TEXT NOT NULL,
        relation TEXT NOT NULL, evidence TEXT NOT NULL, at INTEGER NOT NULL, expires INTEGER NOT NULL,
        weight REAL NOT NULL, confidence REAL NOT NULL,
        PRIMARY KEY(viewer,scope,origin,dest,relation,evidence)
      );
      CREATE INDEX IF NOT EXISTS br_rel_history ON botrank_relationships(viewer,scope,at DESC);
      CREATE TABLE IF NOT EXISTS botrank_graph_epoch(scope TEXT PRIMARY KEY, stamp TEXT NOT NULL);
      ${(["INSERT", "UPDATE", "DELETE"] as const).map(op => `
        CREATE TRIGGER IF NOT EXISTS br_graph_${op} AFTER ${op} ON botrank_relationships
        BEGIN
          INSERT INTO botrank_graph_epoch VALUES(${op === "DELETE" ? "OLD" : "NEW"}.scope,hex(randomblob(16)))
          ON CONFLICT(scope) DO UPDATE SET stamp=excluded.stamp;
        END;`).join("")}
      CREATE TABLE IF NOT EXISTS botrank_proofs(
        scope TEXT NOT NULL, subject TEXT NOT NULL, peer TEXT NOT NULL, domain TEXT NOT NULL,
        task TEXT NOT NULL, dimension TEXT NOT NULL, transaction_id TEXT NOT NULL, viewer TEXT NOT NULL,
        source TEXT NOT NULL, evidence TEXT NOT NULL, at INTEGER NOT NULL, success INTEGER NOT NULL,
        confidence REAL NOT NULL,
        PRIMARY KEY(scope,subject,peer,domain,task,dimension,transaction_id)
      );
      CREATE INDEX IF NOT EXISTS br_proof_viewer ON botrank_proofs(viewer,scope);
      CREATE TABLE IF NOT EXISTS botrank_reputation(
        scope TEXT NOT NULL, subject TEXT NOT NULL, peer TEXT NOT NULL, domain TEXT NOT NULL,
        task TEXT NOT NULL, dimension TEXT NOT NULL, as_of INTEGER NOT NULL,
        alpha REAL NOT NULL, beta REAL NOT NULL, samples INTEGER NOT NULL, mean REAL NOT NULL,
        variance REAL NOT NULL, low REAL NOT NULL, high REAL NOT NULL,
        PRIMARY KEY(scope,subject,peer,domain,task,dimension)
      );
    `));
  }

  protected sql(text: string): StatementSync {
    let stmt = this.queries.get(text);
    if (!stmt) {
      stmt = this.db.prepare(text);
      this.queries.set(text, stmt);
    }
    return stmt;
  }

  protected atomic<T>(operation: () => T): T {
    this.db.exec("SAVEPOINT br_learning");
    try {
      const out = operation();
      this.db.exec("RELEASE br_learning");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK TO br_learning; RELEASE br_learning");
      throw err;
    }
  }

  protected session(viewerId: string, scope: string): string | null {
    const row = this.sql("SELECT session FROM botrank_consent WHERE viewer=? AND scope=?").get(viewerId, scope);
    return row ? String(row.session) : null;
  }

  consent(viewerId: string, scope: string): boolean {
    return this.session(viewerId, scope) !== null;
  }

  setConsent(viewerId: string, scope: string, enabled: boolean): void {
    if (typeof enabled !== "boolean") invalidRank();
    consentVersions.set(this.db, this.consentGeneration + 1);
    if (enabled) {
      this.sql("INSERT OR IGNORE INTO botrank_consent VALUES(?,?,?,?)").run(viewerId, scope, randomUUID(), this.now());
      return;
    }
    this.atomic(() => {
      this.sql("DELETE FROM botrank_consent WHERE viewer=? AND scope=?").run(viewerId, scope);
      this.sql("DELETE FROM botrank_relationships WHERE viewer=? AND scope=?").run(viewerId, scope);
    });
  }

  recordRecommendation(input: RankExposure): string {
    return this.recordRecommendations([input])[0] ?? invalidRank();
  }

  /** One round trip per slate for ordinary new exposures. Keep retries, subject-owner mappings,
   * and all chunks of a single page atomic. Never infer which row was inserted by result order. */
  recordRecommendations(inputs: readonly RankExposure[]): string[] {
    if (!inputs.length) return [];
    const write = () => {
      const now = this.now();
      const result: string[] = [];
      for (let start = 0; start < inputs.length; start += 32) {
        const batch = inputs.slice(start, start + 32).map(input => ({ ...input, id: randomUUID() }));
        const ids: string[] = batch.map(x => x.id);
        const bound = batch.flatMap(input => {
          const { viewerId, scope, intentId, matchId, peerId, candidateId, domain, reason, position } = input;
          const expires = input.expiresAt ?? now + 365 * DAY;
          const propensity = input.propensity ?? 1;
          if (!viewerId || !peerId || !intentId || !candidateId || !matchId || !domain ||
            !Number.isInteger(position) || position < 1 || !(propensity > 0 && propensity <= 1)
            || !Number.isSafeInteger(expires) || expires <= now || typeof reason !== "string") invalidRank();
          const features = input.ruleScore === undefined ? input.features : { ...input.features, base: input.ruleScore };
          return [input.id, viewerId, scope, input.requestId ?? input.id, intentId, matchId, candidateId, peerId,
            domain, input.task ?? "", input.subjectKind ?? "human", FEATURE_VERSION, JSON.stringify(snapshot(features)),
            input.modelVersion ?? RULES, position, reason.slice(0, 512), now, expires, propensity,
            input.negotiationId ?? null, viewerId, scope, input.shadowScore ?? null,
            input.shadowVersion ?? null, input.cohort ?? null];
        });
        const values = "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT session FROM botrank_consent WHERE viewer=? AND scope=?),?,?,?)";
        const inserted = this.sql(`INSERT INTO botrank_recommendations(
          id,viewer,scope,request_id,intent,match_id,candidate,peer,domain,task,subject,feature_schema,features,
          model,position,reason,exposed,expires,propensity,negotiation,session,shadow,shadow_version,cohort)
          VALUES ${batch.map(() => values).join(",")}
          ON CONFLICT(viewer,scope,request_id,intent,match_id,candidate) DO NOTHING RETURNING id`).all(...bound);
        const created = new Set(inserted.map(row => String(row.id)));
        const owners = batch.flatMap(item => item.peerOwnerId && item.subjectKind && item.subjectKind !== "human"
          && created.has(item.id) ? [[item.scope, item.peerOwnerId, item.subjectKind, item.peerId]] : []);
        if (owners.length) this.sql(`INSERT INTO botrank_subject_owners(scope,owner,subject,peer)
          VALUES ${owners.map(() => "(?,?,?,?)").join(",")} ON CONFLICT DO NOTHING`).run(...owners.flat());

        if (created.size !== batch.length) {
          const cte = rankInputs(batch.length, ["viewer", "scope", "request_id", "intent", "match_id", "candidate"]);
          const prior = this.sql(cte + `SELECT x.ordinal,r.id,r.peer,r.domain,r.subject,r.task
            FROM inputs x JOIN botrank_recommendations r ON r.viewer=x.viewer AND r.scope=x.scope
            AND r.request_id=x.request_id AND r.intent=x.intent AND r.match_id=x.match_id AND r.candidate=x.candidate`)
            .all(...batch.flatMap(x => [x.viewerId, x.scope, x.requestId ?? x.id, x.intentId, x.matchId, x.candidateId]));
          if (prior.length !== batch.length) invalidRank();
          for (const row of prior) {
            const index = Number(row.ordinal), item = batch[index];
            if (!item || item.domain !== row.domain || item.peerId !== row.peer ||
              (item.subjectKind ?? "human") !== row.subject || (item.task ?? "") !== row.task) invalidRank();
            ids[index] = String(row.id);
          }
        }
        result.push(...ids);
      }
      return result;
    };
    return inputs.length === 1 && !inputs[0]?.peerOwnerId ? write() : this.atomic(write);
  }

  private exposure(viewerId: string, recommendationId: string) {
    return this.sql("SELECT * FROM botrank_recommendations WHERE id=? AND viewer=? AND expires>?")
      .get(recommendationId, viewerId, this.now()) as ExposureRow | undefined;
  }

  protected latest(viewerId: string, scope: string, matchId: string): ExposureRow | undefined {
    return this.sql(`SELECT * FROM botrank_recommendations WHERE viewer=? AND scope=? AND match_id=?
      ORDER BY exposed DESC,rowid DESC LIMIT 1`).get(viewerId, scope, matchId) as ExposureRow | undefined;
  }

  trace(viewerId: string, recommendationId: string): RankTrace | undefined {
    const row = this.exposure(viewerId, recommendationId);
    if (!row) return;
    // Refreshes get fresh exposure ids. Keep direct feedback attached to its own exposure
    // but allow the original card to follow later verified steps on the exact same match.
    const events = this.sql(`SELECT e.id,e.kind,e.source,e.at,e.negotiation FROM botrank_events e
      JOIN botrank_recommendations r ON r.id=e.recommendation
      WHERE e.viewer=? AND e.scope=? AND e.match_id=? AND r.intent=? AND r.candidate=? AND r.peer=?
        AND r.subject=? AND r.domain=? AND r.task=?
        AND (e.recommendation=? OR (e.at>=? AND e.source IN ('platform','bilateral','external')))
      ORDER BY e.at,e.rowid`).all(viewerId, row.scope, row.match_id, row.intent, row.candidate,
        row.peer, row.subject, row.domain, row.task, recommendationId, row.exposed);
    return {
      recommendationId, intentId: row.intent, matchId: row.match_id, candidateId: row.candidate,
      scope: row.scope, domain: row.domain, modelVersion: row.model, position: row.position,
      reason: row.reason, exposedAt: row.exposed,
      events: events.map(event => ({
        eventId: String(event.id), kind: event.kind as RankEvent["kind"], by: event.source as RankEvent["by"],
        at: Number(event.at), ...(event.negotiation ? { negotiationId: String(event.negotiation) } : {}),
      })),
    };
  }

  protected append(row: ExposureRow, event: Omit<RankEvent, "eventId">,
    dedup: string, actor: string, evidence?: string): { id: string; inserted: boolean } {
    const id = randomUUID();
    const inserted = this.sql(`INSERT INTO botrank_events(
      id,recommendation,viewer,scope,match_id,actor,source,kind,at,evidence,negotiation,dedup)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(viewer,scope,dedup) DO NOTHING`)
      .run(id, row.id, row.viewer, row.scope, row.match_id, actor, event.by, event.kind, event.at,
        evidence ?? null, event.negotiationId ?? null, dedup).changes;
    if (inserted) return { id, inserted: true };
    const found = this.sql(`SELECT e.id FROM botrank_events e JOIN botrank_recommendations r ON r.id=e.recommendation
      WHERE e.viewer=? AND e.scope=? AND e.dedup=? AND e.match_id=? AND r.subject=? AND r.peer=?
        AND r.domain=? AND r.task=? AND r.candidate=? AND r.intent=?`)
      .get(row.viewer, row.scope, dedup, row.match_id, row.subject, row.peer, row.domain, row.task, row.candidate, row.intent);
    if (!found) invalidRank();
    return { id: String(found.id), inserted: false };
  }

  recordFeedback(viewerId: string, recommendationId: string, kind: RankFeedback, agentId?: string): string {
    if (!RANK_FEEDBACK.includes(kind) || (agentId !== undefined && (!agentId || agentId === viewerId))) invalidRank();
    if (agentId && kind !== "useful" && kind !== "viewed" && kind !== "mismatch" && kind !== "later") {
      throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "助手不能代替本人确认合作。");
    }
    return this.atomic(() => {
      const row = this.exposure(viewerId, recommendationId);
      if (!row) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "推荐不可用。");
      const by = agentId ? "agent" : "human";
      return this.append(row, { by, kind, at: this.now() },
        JSON.stringify([recommendationId, by, agentId, kind]), agentId ?? viewerId).id;
    });
  }
}
