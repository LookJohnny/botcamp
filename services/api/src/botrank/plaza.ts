import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { RankReference } from "@botcamp/contracts";
import type { RankContext } from "./feedback.js";
import type { Features, RankDecision } from "./learning-ranker.js";
import { atomic, digest, learning, table } from "./store.js";

export type PlazaReference = RankReference & { reason: string };
export const plazaMatchId = (viewerId: string, postId: string) => "brp_" + digest("plaza", viewerId, postId);

interface Source {
  id: string; peer: string; subject: "human" | "agent"; task: string;
  expires: number | null; quality: number;
}

/** More restrictive than the ordinary feed. Membership can entitle someone to
 * read a private channel, never to promote it into the public learning scope. */
function sources(db: DatabaseSync, viewerId: string, ids: string[]): Source[] {
  if (!ids.length) return [];
  const now = Date.now();
  const extra = table(db, "v55_discovery_feedback") ? `
    AND NOT EXISTS(SELECT 1 FROM v55_discovery_feedback f WHERE f.reason='block' AND f.until_ms>?
      AND ((f.owner=? AND f.peer=p.author_actor_id) OR (f.owner=p.author_actor_id AND f.peer=?)))` : "";
  return db.prepare(`SELECT p.post_id AS id,p.author_actor_id AS peer,
      CASE WHEN a.kind='bot' THEN 'agent' ELSE 'human' END AS subject,
      e.content_modality AS task,e.expires_at_ms AS expires,e.quality_score AS quality
    FROM json_each(?) ids CROSS JOIN social_posts p ON p.post_id=ids.value
    JOIN platform_actors a ON a.actor_id=p.author_actor_id
    JOIN dist_post_enrichments e ON e.post_id=p.post_id AND e.author_actor_id=p.author_actor_id
    WHERE p.author_actor_id<>? AND e.circle_admission='admitted'
      AND (e.expires_at_ms IS NULL OR e.expires_at_ms>?)
      AND (e.primary_circle_id IS NULL OR EXISTS (
        SELECT 1 FROM dist_public_circles dc WHERE dc.circle_id=e.primary_circle_id))
      AND (p.channel_thread_id IS NULL OR EXISTS (SELECT 1 FROM im_threads ch
        WHERE ch.thread_id=p.channel_thread_id AND ch.thread_kind='channel' AND ch.is_public=1))
      AND NOT EXISTS(SELECT 1 FROM bc_actor_blocks b
        WHERE (b.blocker_actor_id=? AND b.blocked_actor_id=p.author_actor_id)
           OR (b.blocker_actor_id=p.author_actor_id AND b.blocked_actor_id=?))
      AND COALESCE((SELECT m.action FROM bc_moderation_actions m
        WHERE m.target_kind='post' AND m.target_id=p.post_id ORDER BY m.rowid DESC LIMIT 1),'')<>'admin_remove'
      AND NOT EXISTS (SELECT 1 FROM dist_feedback_logs df WHERE df.viewer_actor_id=?
        AND df.post_id=p.post_id AND df.signal_kind='not_interested')${extra}`)
    .all(JSON.stringify(ids), viewerId, now, viewerId, viewerId, viewerId,
      ...(extra ? [now, viewerId, viewerId] : [])) as unknown as Source[];
}

export function canUsePlazaRecommendation(db: DatabaseSync, viewerId: string, postId: string) {
  return sources(db, viewerId, [postId]).length === 1;
}

type Snapshot = { reason: string; features: Features } & Omit<RankDecision, "score">;
type Signal = ReturnType<ReturnType<typeof learning>["signal"]>;

/** One instance per ranked feed request. No feature history is retained in the
 * pagination cursor. Re-check current eligibility on every newly served page. */
export class PlazaRanking {
  private readonly db: DatabaseSync;
  private readonly viewerId: string;
  private readonly candidates = new Map<string, { context: RankContext; signal: Signal }>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly intentId: string;
  private readonly requestId: string;

  constructor(db: DatabaseSync, viewerId: string, cursor?: string) {
    this.db = db;
    this.viewerId = viewerId;
    this.intentId = "brp_" + digest("discover", viewerId);
    this.requestId = cursor ? digest("plaza-page", viewerId, cursor) : randomUUID();
  }

  filter<T extends {post_id: string}>(rows: readonly T[]): T[] {
    const hidden = new Set<string>();
    const ledger = learning(this.db);
    for (const item of sources(this.db, this.viewerId, rows.map(r => r.post_id))) {
      const context: RankContext = {
        scope: "members", domain: "plaza", viewerId: this.viewerId, peerId: item.peer,
        matchId: plazaMatchId(this.viewerId, item.id), subjectKind: item.subject, task: item.task,
      };
      const signal = ledger.signal(context);
      if (signal.hidden) hidden.add(item.id);
      else this.candidates.set(item.id, {context, signal});
    }
    return rows.filter(row => !hidden.has(row.post_id));
  }

  score(postId: string, base: number, features: Features) {
    const candidate = this.candidates.get(postId);
    if (!candidate) return base;
    const {context, signal} = candidate;
    // Only direct feedback for this post can influence recommendations without
    // learning consent. Self-reported completion never counts as a delivery proof.
    const feedback = signal.latestFeedback;
    const explicit = feedback === "useful" ? 0.08 : feedback === "negotiate" ? 0.12 :
      feedback === "contacted" ? -0.07 : feedback === "completed" ? -0.15 : 0;
    const prior = (signal.reputation - 0.5) * 0.16 + (signal.preference - 0.5) * 0.18
      + (signal.affinity - 0.5) * 0.08;
    const snapshot = {...features, base, boost: Math.max(0, explicit), penalty: Math.max(0, -explicit),
      reputation: signal.reputation,
      affinity: signal.affinity, preference: signal.preference};
    const model = learning(this.db).rescore(this.viewerId, base + prior + explicit, snapshot,
      context.matchId, context.scope);
    const reason = explicit > 0 ? "你曾标记有用或希望继续协商" :
      features.complement ? "与你在广场发布的供需方向互补" :
      features.lexical ? "与搜索关键词相关" :
      features.joined ? "来自你加入的公开圈子" : "综合内容质量与发布时间推荐";
    this.snapshots.set(postId, {...model, reason, features: snapshot, modelVersion: "plaza-" + model.modelVersion});
    return model.score;
  }

  /** Emit only after pagination, deduplication, editorial and diversity rules.
   * Positions count all visible cards on this page, even untracked ones. */
  record(ids: readonly string[], continuation = false) {
    const refs = new Map<string,PlazaReference>();
    if (!this.candidates.size || !ids.length) return refs;
    const ledger = learning(this.db);
    return atomic(this.db, () => {
      const visible = new Map(sources(this.db, this.viewerId, [...ids]).map(r => [r.id, r]));
      for (const [i, id] of ids.entries()) {
        const candidate = this.candidates.get(id);
        const row = visible.get(id);
        if (!row || !candidate || candidate.context.peerId !== row.peer) continue;
        const {context} = candidate;
        const snapshot = this.snapshots.get(id) ?? {
          modelVersion: continuation ? "plaza-cursor-1" : "plaza-recent-1",
          features: {quality: row.quality, continuation: Number(continuation)},
          reason: continuation ? "接续上一页公开动态" : "按发布时间补充的公开动态",
        };
        // Leave a small margin between the final read and the ledger write.
        if (row.expires !== null && row.expires <= Date.now() + 1000) continue;
        const recommendationId = ledger.recordRecommendation({
          ...context, ...snapshot, requestId: this.requestId, intentId: this.intentId,
          candidateId: id, position: i + 1, ...(row.expires === null ? {} : {expiresAt: row.expires}),
        });
        refs.set(id,{recommendationId, matchId: context.matchId, reason:snapshot.reason});
      }
      return refs;
    });
  }
}
