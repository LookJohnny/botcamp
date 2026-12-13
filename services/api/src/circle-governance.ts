import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { deriveCircleMonogram } from "@botcamp/content";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleGovernanceView,
  type CircleHubAction,
  type CircleMemberRole,
  type CirclePolicy, type CircleBotRankPolicy,
} from "@botcamp/contracts";

/** A policy row marks a managed circle. Legacy, publicly synced circles have no such row. */
export function ensureCirclePolicyTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS circle_policies (
      circle_id TEXT PRIMARY KEY REFERENCES dist_circles(circle_id) ON DELETE CASCADE,
      policy_json TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1
    );
  `);
}

function invalid(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

function forbidden(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, message);
}

function conflict(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, message);
}

function text(value: unknown, label: string, limit: number, min = 1): string {
  if (typeof value !== "string" || value.includes("\0")) invalid(`请检查${label}。`);
  const result = value.trim();
  if (result.length < min || result.length > limit) invalid(`${label}应为 ${min} 至 ${limit} 个字符。`);
  return result;
}

export class CircleGovernance {
  private readonly db: DatabaseSync;
  private readonly onLeave: ((circleId: string, actorId: string) => void) | undefined;

  constructor(db: DatabaseSync, onLeave?: (circleId: string, actorId: string) => void) {
    this.db = db;
    this.onLeave = onLeave;
    ensureCirclePolicyTable(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS circle_sanctions (
        circle_id TEXT NOT NULL REFERENCES circle_policies(circle_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        muted INTEGER NOT NULL DEFAULT 0,
        removed INTEGER NOT NULL DEFAULT 0,
        last_joined_at TEXT,
        PRIMARY KEY (circle_id, actor_id)
      );
      CREATE TABLE IF NOT EXISTS circle_pending (
        circle_id TEXT NOT NULL REFERENCES circle_policies(circle_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('apply', 'invite', 'transfer')),
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        issuer TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (circle_id, actor_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS circle_one_transfer ON circle_pending(circle_id)
        WHERE kind='transfer';
      CREATE INDEX IF NOT EXISTS circle_pending_actor ON circle_pending(actor_id, kind);
      CREATE TABLE IF NOT EXISTS circle_audit (
        id INTEGER PRIMARY KEY,
        circle_id TEXT NOT NULL REFERENCES circle_policies(circle_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS circle_audit_history ON circle_audit(circle_id, id DESC);
    `);
  }

  private role(actorId: string, circleId: string): CircleMemberRole | null {
    const row = this.db.prepare("SELECT role FROM dist_circle_members WHERE circle_id=? AND actor_id=?")
      .get(circleId, actorId);
    return row ? row.role as CircleMemberRole : null;
  }

  canPost(actorId: string, circleId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM dist_circle_members m
      JOIN circle_policies p ON p.circle_id=m.circle_id
      LEFT JOIN circle_sanctions s ON s.circle_id=m.circle_id AND s.actor_id=m.actor_id
      WHERE m.circle_id=? AND m.actor_id=? AND p.archived=0
        AND COALESCE(s.muted,0)=0 AND COALESCE(s.removed,0)=0`).get(circleId, actorId);
  }

  record(actorId: string, circleId: string, action: string, target: string | null = null): void {
    this.db.prepare("INSERT INTO circle_audit(circle_id,actor_id,action,target,created_at) VALUES(?,?,?,?,?)")
      .run(circleId, actorId, action, target, new Date().toISOString());
  }

  private recount(circleId: string): void {
    this.db.prepare(`UPDATE dist_circles SET member_count=(
      SELECT COUNT(*) FROM dist_circle_members WHERE circle_id=?
    ), updated_at=? WHERE circle_id=?`).run(circleId, new Date().toISOString(), circleId);
  }

  private admit(circleId: string, actorId: string): void {
    // joined_at participates in the disclosure grant. Never reuse it when a user
    // leaves and rejoins, even on the same tick or after a clock correction.
    const row = this.db.prepare("SELECT last_joined_at FROM circle_sanctions WHERE circle_id=? AND actor_id=?")
      .get(circleId, actorId);
    const prev = typeof row?.last_joined_at === "string" ? Date.parse(row.last_joined_at) : 0;
    const joinedAt = new Date(Math.max(Date.now(), prev + 1)).toISOString();
    this.db.prepare(`INSERT INTO dist_circle_members(circle_id,actor_id,role,last_visited_at,joined_at)
      VALUES(?,?,'member',?,?)`).run(circleId, actorId, joinedAt, joinedAt);
    this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND actor_id=?").run(circleId, actorId);
    this.recount(circleId);
  }

  private depart(circleId: string, actorId: string, removed: boolean): void {
    this.db.prepare(`INSERT INTO circle_sanctions(circle_id,actor_id,removed,last_joined_at)
      SELECT circle_id, actor_id, ?, joined_at FROM dist_circle_members WHERE circle_id=? AND actor_id=?
      ON CONFLICT(circle_id, actor_id) DO UPDATE SET removed=excluded.removed, last_joined_at=excluded.last_joined_at`)
      .run(Number(removed), circleId, actorId);
    this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND (actor_id=? OR issuer=?)")
      .run(circleId, actorId, actorId);
    this.db.prepare("DELETE FROM dist_circle_members WHERE circle_id=? AND actor_id=?").run(circleId, actorId);
    this.onLeave?.(circleId, actorId);
    this.recount(circleId);
  }

  private create(actorId: string, action: Extract<CircleHubAction, { kind: "create" }>): string {
    const { name, description, policy } = settings(action);
    const id = `cir_${randomUUID().replace(/-/g, "")}`;
    const now = new Date().toISOString();
    // Keep private community metadata out of public steward accounts and public slugs.
    this.db.prepare(`INSERT INTO dist_circles(circle_id,slug,title,monogram,manifesto,geo_city,
      domain_tags_json,creator_actor_id,steward_rules_zh,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, `hub-${id.slice(4)}`, name, deriveCircleMonogram(name), description, policy.city || null,
      JSON.stringify(policy.tags), actorId, policy.rules, now, now,
    );
    this.db.prepare("INSERT INTO circle_policies(circle_id,policy_json) VALUES(?,?)")
      .run(id, JSON.stringify(policy));
    this.db.prepare(`INSERT INTO dist_circle_members(circle_id,actor_id,role,reputation_score,last_visited_at,joined_at)
      VALUES(?,?,'founder',0.85,?,?)`).run(id, actorId, now, now);
    this.record(actorId, id, "create");
    return id;
  }

  private configure(action: Extract<CircleHubAction, { kind: "configure" }>, previous: CirclePolicy): void {
    const { name, description, policy } = settings(action);
    // Older clients do not know these fields. Only an explicit object ({} to
    // restore defaults) may replace a founder's existing sharing restrictions.
    if (previous.botRank && policy.botRank === undefined) policy.botRank = previous.botRank;
    const { circleId, version } = action;
    if (!Number.isSafeInteger(version) || version < 1) invalid("请指定当前圈子版本。");
    const changed = this.db.prepare(`UPDATE circle_policies SET policy_json=?, version=version+1
      WHERE circle_id=? AND version=?`).run(JSON.stringify(policy), circleId, version);
    if (!changed.changes) conflict("圈子设置已有变更，请刷新后重新确认。");
    this.db.prepare(`UPDATE dist_circles SET title=?, monogram=?, manifesto=?, geo_city=?, domain_tags_json=?,
      steward_rules_zh=?, updated_at=? WHERE circle_id=?`).run(
      name, deriveCircleMonogram(name), description, policy.city || null,
      JSON.stringify(policy.tags), policy.rules, new Date().toISOString(), circleId,
    );
    if (policy.admission !== "review") {
      this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND kind='apply'").run(circleId);
    }
  }

  private pending(circleId: string, actorId: string): string | undefined {
    const row = this.db.prepare("SELECT kind FROM circle_pending WHERE circle_id=? AND actor_id=?")
      .get(circleId, actorId);
    return row ? String(row.kind) : undefined;
  }

  private request(circleId: string, kind: "apply" | "invite" | "transfer", actorId: string, issuer: string): void {
    this.db.prepare(`INSERT INTO circle_pending(circle_id,kind,actor_id,issuer,created_at)
      VALUES(?,?,?,?,?)`).run(circleId, kind, actorId, issuer, new Date().toISOString());
  }

  private sanction(circleId: string, actorId: string): { removed: boolean; muted: boolean } {
    const record = this.db.prepare("SELECT removed, muted FROM circle_sanctions WHERE circle_id=? AND actor_id=?")
      .get(circleId, actorId);
    return { removed: record?.removed === 1, muted: record?.muted === 1 };
  }

  private revokeInvites(circleId: string, issuer: string): void {
    this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND kind='invite' AND issuer=?")
      .run(circleId, issuer);
  }

  /** Called by CircleHub inside the same transaction as its leave cleanup and refreshed view. */
  handle(actorId: string, action: CircleHubAction): string {
    if (!("confirmed" in action) || action.confirmed !== true) invalid("请本人确认圈子操作。");
    if (!this.db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND kind='human'").get(actorId)) {
      forbidden("请由本人执行圈子操作。");
    }
    if (action.kind === "create") return this.create(actorId, action);

    const circleId = text(action.circleId, "圈子标识", 128);
    const row = this.db.prepare(`SELECT p.policy_json,p.archived,c.creator_actor_id
      FROM circle_policies p JOIN dist_circles c USING(circle_id) WHERE p.circle_id=?`).get(circleId);
    if (!row) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "没有找到该圈子。");
    const policy = JSON.parse(String(row.policy_json)) as CirclePolicy;
    const role = this.role(actorId, circleId);
    const founder = role === "founder" && row.creator_actor_id === actorId;
    const manager = founder || role === "moderator";
    const pending = this.pending(circleId, actorId);
    if (row.archived && action.kind !== "leave") conflict("该圈已归档。");
    let target: string | null = null;
    let event: string = action.kind;

    if (action.kind === "join") {
      if (role) return circleId;
      if (this.sanction(circleId, actorId).removed) forbidden("被移除后需管理员允许才能重新加入。");
      // An old invitation must not be usable while its issuer and recipient have blocked contact.
      // Public membership does not rely on an invitation.
      if (pending === "invite" && policy.admission !== "open" && this.db.prepare(`SELECT 1
          FROM circle_pending i JOIN bc_actor_blocks b ON
            (b.blocker_actor_id=i.actor_id AND b.blocked_actor_id=i.issuer)
            OR (b.blocker_actor_id=i.issuer AND b.blocked_actor_id=i.actor_id)
          WHERE i.circle_id=? AND i.actor_id=? AND i.kind='invite'`).get(circleId,actorId)) {
        forbidden("当前无法接受这份邀请。");
      }
      if (pending === "invite" || policy.admission === "open") {
        this.admit(circleId, actorId);
      } else if (policy.admission === "review") {
        if (pending === "apply") return circleId;
        this.request(circleId, "apply", actorId, actorId);
        event = "apply";
      } else {
        forbidden("此圈仅接受已获邀请的成员。");
      }
    } else if (action.kind === "leave") {
      if (role === "founder") conflict("请完成圈主移交后再退出。");
      if (role) {
        this.depart(circleId, actorId, false);
      } else if (pending) {
        this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND actor_id=?").run(circleId, actorId);
        event = pending === "invite" ? "declineInvite" : "withdraw";
      } else {
        return circleId;
      }
    } else if (action.kind === "acceptTransfer" || action.kind === "cancelTransfer") {
      const transfer = this.db.prepare(`SELECT actor_id,issuer FROM circle_pending
        WHERE circle_id=? AND kind='transfer'`).get(circleId);
      if (!transfer) conflict("暂无待确认的圈主移交。");
      target = String(transfer.actor_id);
      if (!role || (target !== actorId && !(founder && action.kind === "cancelTransfer"))) {
        forbidden("仅指定成员可接受移交，圈主或接收人可取消。");
      }
      if (action.kind === "acceptTransfer") {
        const oldOwner = String(transfer.issuer);
        if (row.creator_actor_id !== oldOwner || this.role(oldOwner, circleId) !== "founder" ||
            !this.canPost(actorId, circleId)) conflict("移交双方的成员状态已变更。");
        this.db.prepare(`UPDATE dist_circle_members SET role=CASE WHEN actor_id=? THEN 'founder' ELSE 'member' END
          WHERE circle_id=? AND actor_id IN (?,?)`).run(actorId, circleId, oldOwner, actorId);
        this.db.prepare("UPDATE dist_circles SET creator_actor_id=?, updated_at=? WHERE circle_id=?")
          .run(actorId, new Date().toISOString(), circleId);
        this.revokeInvites(circleId, oldOwner);
      }
      this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND kind='transfer'").run(circleId);
    } else if (action.kind === "configure" || action.kind === "archive") {
      if (!founder) forbidden("仅圈主可以调整设置或归档。");
      if (action.kind === "configure") this.configure(action, policy);
      else {
        this.db.prepare("UPDATE circle_policies SET archived=1,version=version+1 WHERE circle_id=?").run(circleId);
        this.db.prepare("DELETE FROM circle_pending WHERE circle_id=?").run(circleId);
      }
    } else if ("handle" in action) {
      if (!manager || !this.canPost(actorId, circleId)) forbidden("需要圈主或管理员权限。");
      const handle = text(action.handle, "成员账号", 128).replace(/^@/, "");
      const actor = this.db.prepare("SELECT actor_id FROM platform_actors WHERE handle=? COLLATE NOCASE AND kind='human'")
        .get(handle);
      if (!actor) throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "未找到该用户。");
      target = String(actor.actor_id);
      if (target === actorId) invalid("不能对本人执行这项管理操作。");
      this.manage(circleId, actorId, founder, target, action.kind);
    } else {
      invalid("不支持该圈子操作。");
    }
    this.record(actorId, circleId, event, target);
    return circleId;
  }

  private manage(
    circleId: string, actorId: string, founder: boolean, target: string,
    kind: Extract<CircleHubAction, { handle: string }>["kind"],
  ): void {
    const role = this.role(target, circleId);
    const pending = this.pending(circleId, target);
    const { removed, muted } = this.sanction(circleId, target);
    if (role === "founder" || (role === "moderator" && !founder)) {
      forbidden("管理员只能管理普通成员。");
    }
    if (!founder && (kind === "promote" || kind === "demote" || kind === "transfer")) {
      forbidden("仅圈主可任免管理员和移交圈子。");
    }

    switch (kind) {
      case "approve":
      case "reject":
        if (role || removed || pending !== "apply") conflict("申请已处理或不存在。");
        if (kind === "approve") this.admit(circleId, target);
        else this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND actor_id=?").run(circleId, target);
        return;
      case "invite":
        if (role || removed || pending) conflict("已加入、待处理或已被移除的用户不能重复邀请。");
        if (this.db.prepare(`SELECT 1 FROM bc_actor_blocks WHERE
          (blocker_actor_id=? AND blocked_actor_id=?) OR (blocker_actor_id=? AND blocked_actor_id=?)`)
          .get(actorId, target, target, actorId)) forbidden("无法邀请该用户。");
        this.request(circleId, "invite", target, actorId);
        return;
      case "revokeInvite":
        if (pending !== "invite") conflict("邀请已失效。");
        this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND actor_id=?").run(circleId, target);
        return;
      case "restore":
        if (!removed) conflict("该用户未被移除。");
        this.db.prepare("UPDATE circle_sanctions SET removed=0,muted=0 WHERE circle_id=? AND actor_id=?")
          .run(circleId, target);
        return;
    }

    if (!role) conflict("该用户不是本圈成员。");
    switch (kind) {
      case "promote":
      case "demote": {
        const promote = kind === "promote";
        if (muted || (promote ? role !== "member" : role !== "moderator")) conflict("请核对成员角色和禁言状态。");
        this.db.prepare("UPDATE dist_circle_members SET role=? WHERE circle_id=? AND actor_id=?")
          .run(promote ? "moderator" : "member", circleId, target);
        if (!promote) this.revokeInvites(circleId, target);
        return;
      }
      case "mute":
      case "unmute":
        if (role !== "member") conflict("请先解除管理员职务。");
        this.db.prepare(`INSERT INTO circle_sanctions(circle_id,actor_id,muted) VALUES (?,?,?)
          ON CONFLICT(circle_id,actor_id) DO UPDATE SET muted=excluded.muted`)
          .run(circleId, target, Number(kind === "mute"));
        if (kind === "mute" && pending === "transfer") {
          this.db.prepare("DELETE FROM circle_pending WHERE circle_id=? AND actor_id=?").run(circleId, target);
        }
        return;
      case "remove":
        this.depart(circleId, target, true);
        return;
      case "transfer":
        if (muted) conflict("不能移交给禁言中的成员。");
        if (this.db.prepare("SELECT 1 FROM circle_pending WHERE circle_id=? AND kind='transfer'").get(circleId)) {
          conflict("请先处理已有的移交。");
        }
        this.request(circleId, "transfer", target, actorId);
        return;
      default:
        invalid("不支持该圈子操作。");
    }
  }

  governance(actorId: string, circleId: string): CircleGovernanceView {
    const role = this.role(actorId, circleId);
    if (!role || !this.db.prepare("SELECT 1 FROM circle_policies WHERE circle_id=?").get(circleId)) {
      forbidden("请先加入该圈子。");
    }
    const manager = role === "founder" || role === "moderator";
    const view: CircleGovernanceView = { members: [], pending: [], invited: [], removed: [], audit: [] };
    const requests = this.db.prepare(`SELECT p.kind,a.handle FROM circle_pending p
      JOIN platform_actors a ON a.actor_id=p.actor_id
      WHERE p.circle_id=? AND (?=1 OR (p.kind='transfer' AND p.actor_id=?))
      ORDER BY p.created_at,a.handle`).all(circleId, Number(manager), actorId);
    for (const r of requests) {
      if (r.kind === "transfer") view.transferTo = String(r.handle);
      else if (r.kind === "apply") view.pending.push(String(r.handle));
      else view.invited.push(String(r.handle));
    }
    if (!manager) return view;
    view.members = this.db.prepare(`SELECT a.handle,m.role,s.muted FROM dist_circle_members m
      JOIN platform_actors a ON a.actor_id=m.actor_id
      LEFT JOIN circle_sanctions s ON s.circle_id=m.circle_id AND s.actor_id=m.actor_id
      WHERE m.circle_id=? ORDER BY m.joined_at,a.handle`).all(circleId).map(m => ({
        handle: String(m.handle), role: m.role as CircleGovernanceView["members"][number]["role"], muted: m.muted === 1,
      }));
    view.removed = this.db.prepare(`SELECT a.handle FROM circle_sanctions s
      JOIN platform_actors a ON a.actor_id=s.actor_id
      WHERE s.circle_id=? AND s.removed=1 ORDER BY a.handle`).all(circleId).map(row => String(row.handle));
    view.audit = this.db.prepare(`SELECT log.created_at AS at,log.action,a.handle AS operator,t.handle AS target
      FROM circle_audit log LEFT JOIN platform_actors a ON a.actor_id=log.actor_id
      LEFT JOIN platform_actors t ON t.actor_id=log.target
      WHERE log.circle_id=? ORDER BY log.id DESC LIMIT 100`).all(circleId).map(log => ({
        at: String(log.at), action: String(log.action), operator: String(log.operator ?? ""), target: String(log.target ?? ""),
      }));
    return view;
  }
}

function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== "string" || !choices.includes(value as T)) invalid("请检查圈子设置的选项。");
  return value as T;
}

// A field may be absent in older drafts. Its lookup must not resolve to an inherited method.
const reservedFields = new Set([
  ...Object.getOwnPropertyNames(Object.prototype).map(name => name.toLowerCase()),
  "prototype",
]);

function rankSettings(input: CircleBotRankPolicy): CircleBotRankPolicy {
  const switches = ["allowExchange", "requireSample", "requireReceiptHistory"] as const;
  const accepted = new Set<string>(["strategy", ...switches]);
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(k => !accepted.has(k))) invalid("请检查圈内智能匹配设置。");
  const out: CircleBotRankPolicy = {};
  if (input.strategy !== undefined) {
    out.strategy = choice(input.strategy, ["harmonic", "geometric", "minimum"] as const);
  }
  for (const key of switches) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean") invalid("请检查圈内智能匹配开关。");
    out[key] = value;
  }
  return out;
}

function settings(action: Extract<CircleHubAction, { policy: CirclePolicy }>) {
  const raw = action.policy;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.kinds) || !raw.kinds.length || raw.kinds.length > 5 ||
      !Array.isArray(raw.tags) || raw.tags.length > 8 || !Array.isArray(raw.fields) || raw.fields.length > 12 ||
      typeof raw.autoMatch !== "boolean" || typeof raw.moderate !== "boolean") {
    invalid("请设置 1 至 5 种发布类型、最多 8 个标签、12 项字段和助手开关。");
  }
  const city = text(raw.city, "城市", 32, raw.region === "only" ? 1 : 0);
  if (raw.region === "only" && !city.normalize("NFKC").replace(/\s+/g, "").replace(/市$/, "")) {
    invalid("请填写限定城市。");
  }
  const fields = new Set<string>();
  const policy: CirclePolicy = {
    template: choice(raw.template, ["buddy", "trade", "community", "project"]),
    region: choice(raw.region, ["any", "prefer", "only"]),
    city,
    tags: [...new Set(raw.tags.map(t => text(t, "标签", 24)))],
    admission: choice(raw.admission, ["open", "review", "invite"]),
    rules: text(raw.rules, "圈规", 600, 0),
    kinds: [...new Set(raw.kinds.map(k => choice(k, ["buddy", "event", "supply", "demand", "discussion"] as const)))],
    autoMatch: raw.autoMatch,
    moderate: raw.moderate,
    ...(raw.botRank !== undefined ? { botRank: rankSettings(raw.botRank) } : {}),
    fields: raw.fields.map(field => {
      if (!field || typeof field.required !== "boolean") invalid("请检查自定义字段。");
      const name = text(field.name, "字段名", 24);
      const key = name.normalize("NFKC").toLowerCase();
      if (fields.has(key) || reservedFields.has(key)) {
        invalid("请勿使用重复或保留的字段名。");
      }
      fields.add(key);
      const match = choice(field.match, ["exact", "prefer", "display", "range"] as const);
      if (field.counterpart === undefined) return { name, required: field.required, match };
      if (!field.required || (match !== "exact" && match !== "range")) {
        invalid("只有必填的“必须相符”或“区间重叠”字段可以指定配对项。");
      }
      return { name, required: true, match, counterpart: text(field.counterpart, "配对字段名", 24) };
    }),
  };

  // Resolve links after parsing both ends. Only unlinked display fields can be
  // targets, so this also prevents self-references, chains and cycles.
  const targets = new Set(policy.fields.filter(f => f.required && f.match === "display").map(f => f.name));
  for (const field of policy.fields) {
    if (field.counterpart !== undefined && !targets.delete(field.counterpart)) {
      invalid(`“${field.name}”的配对项必须是另一个未被配对的必填展示字段。`);
    }
  }
  return {
    policy,
    name: text(action.name, "圈名", 48, 2),
    description: text(action.description, "简介", 300, 0),
  };
}
