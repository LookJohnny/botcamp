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

/** This server-side ledger stores only a minimal reason safe for the viewer, never a draft or raw evidence.
 * Callers must validate the live visibility of each underlying post before returning a trace or accepting feedback. */
export class ExposureLedger {
  protected readonly db: DatabaseSync;
  protected readonly now: () => number;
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
    const { viewerId, scope, intentId, matchId, peerId, candidateId, domain, reason, position } = input;
    const now = this.now();
    const expires = input.expiresAt ?? now + 365 * DAY;
    const propensity = input.propensity ?? 1;
    if (!viewerId || !peerId || !intentId || !candidateId || !matchId || !domain ||
      !Number.isInteger(position) || position < 1 || !(propensity > 0 && propensity <= 1)
      || !Number.isSafeInteger(expires) || expires <= now || typeof reason !== "string") invalidRank();
    const id = randomUUID();
    const request = input.requestId ?? id;
    const features = input.ruleScore === undefined ? input.features : { ...input.features, base: input.ruleScore };
    const changes = this.sql(`INSERT INTO botrank_recommendations(
      id,viewer,scope,request_id,intent,match_id,candidate,peer,domain,task,subject,feature_schema,features,
      model,position,reason,exposed,expires,propensity,negotiation,session,shadow,shadow_version,cohort)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(viewer,scope,request_id,intent,match_id,candidate) DO NOTHING`)
      .run(id, viewerId, scope, request, intentId, matchId, candidateId, peerId, domain, input.task ?? "",
        input.subjectKind ?? "human", FEATURE_VERSION, JSON.stringify(snapshot(features)),
        input.modelVersion ?? RULES, position, reason.slice(0, 512), now, expires, propensity,
        input.negotiationId ?? null, this.session(viewerId, scope), input.shadowScore ?? null,
        input.shadowVersion ?? null, input.cohort ?? null).changes;
    if (changes && input.peerOwnerId && input.subjectKind && input.subjectKind !== "human") {
      this.sql("INSERT OR IGNORE INTO botrank_subject_owners VALUES(?,?,?,?)")
        .run(scope, input.peerOwnerId, input.subjectKind, peerId);
    }
    if (changes) return id;
    const previous = this.sql(`SELECT id,peer,domain,subject,task FROM botrank_recommendations
      WHERE viewer=? AND scope=? AND request_id=? AND intent=? AND match_id=? AND candidate=?`)
      .get(viewerId, scope, request, intentId, matchId, candidateId);
    if (!previous || previous.peer !== peerId || previous.domain !== domain ||
      previous.subject !== (input.subjectKind ?? "human") || previous.task !== (input.task ?? "")) invalidRank();
    return String(previous.id);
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
