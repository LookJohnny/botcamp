import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError, type MobileNotifyView } from "@botcamp/contracts";
import type { PlatformStore } from "./platform-store.js";
import { collaborationFor } from "./a2a/v55-projects.js";
import { browserEndpoint, MobileVapid } from "./mobile-notify-vapid.js";

type Subscription = {
  id: string; owner: string; session_digest: string; sealed: string; application_key: string;
  due: number; seen: string; failures: number; stamp: string;
};
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const binding = (id: string, owner: string, session: string) => JSON.stringify([id, owner, session]);
const pollMs = 30_000;
const services = new WeakMap<PlatformStore, MobileNotifyService>();

function forbidden(message = "请使用本人当前登录的浏览器确认。"): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, message);
}
function invalid(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}

export function mobileNotifyFor(store: PlatformStore) {
  let service = services.get(store);
  if (!service) {
    service = new MobileNotifyService(store);
    services.set(store, service);
  }
  return service;
}
export function tickMobileNotifications(store: PlatformStore) {
  if (!process.env["BOTCAMP_WEB_PUSH_PRIVATE_KEY"]) return;
  void mobileNotifyFor(store).sweep().catch(() => {
    process.emitWarning("Mobile notification sweep unavailable");
  });
}
export function stopMobileNotifications(store: PlatformStore) {
  services.get(store)?.stop();
  services.delete(store);
}

class MobileNotifyService {
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly vapid = MobileVapid.configured();
  private readonly inflight = new Map<string, AbortController>();
  private busy = false;
  private stopped = false;

  constructor(store: PlatformStore) {
    this.store = store;
    this.db = store.getDatabaseHandle();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mobile_subscriptions (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, session_digest TEXT NOT NULL UNIQUE,
        sealed TEXT NOT NULL, application_key TEXT NOT NULL, due INTEGER NOT NULL,
        seen TEXT NOT NULL, failures INTEGER NOT NULL, stamp TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS mobile_subscriptions_due ON mobile_subscriptions(due);
      CREATE INDEX IF NOT EXISTS mobile_subscriptions_owner ON mobile_subscriptions(owner);
    `);
  }

  private pending(owner: string) {
    return collaborationFor(this.store).links(owner)
      .filter(link => link.needsAction)
      .map(link => digest(JSON.stringify([owner, link.id, link.round, link.phase])));
  }

  request(owner: string, action: Record<string, unknown>, sessionToken: string): MobileNotifyView {
    const me = this.store.resolveActorBySessionToken(sessionToken);
    if (!me || me.kind !== "human" || owner !== me.actor_id) forbidden();
    const session = digest(sessionToken.trim());
    const kind = action["kind"];
    if (kind !== "status") {
      if (action["confirmed"] !== true || action["actorId"] !== owner) forbidden();
      if (kind === "subscribe") {
        const endpoint = action["endpoint"];
        if (!this.vapid || action["applicationKey"] !== this.vapid.publicKey) {
          forbidden("当前站点未开启推送或密钥已有变化，请刷新。");
        }
        if (!browserEndpoint(endpoint)) invalid("暂不支持此浏览器的推送服务。");
        this.subscribe(owner, session, endpoint, this.vapid);
      } else if (kind === "unsubscribe" || kind === "unsubscribe-all") {
        const removed = kind === "unsubscribe"
          ? this.db.prepare("DELETE FROM mobile_subscriptions WHERE owner=? AND session_digest=? RETURNING id")
            .all(owner, session)
          : this.db.prepare("DELETE FROM mobile_subscriptions WHERE owner=? RETURNING id").all(owner);
        for (const row of removed) this.inflight.get(String(row["id"]))?.abort();
      } else invalid("未知提醒操作。");
    }
    const rows = this.db.prepare("SELECT id, session_digest, application_key FROM mobile_subscriptions WHERE owner=?").all(owner);
    const key = this.vapid?.publicKey ?? null;
    const current = rows.find(r => r["session_digest"] === session && r["application_key"] === key);
    return {
      actorId: owner, publicKey: key, subscriptions: rows.length,
      subscriptionId: current ? String(current["id"]) : null,
      pendingCount: this.pending(owner).length,
    };
  }

  private subscribe(owner: string, session: string, endpoint: string, vapid: MobileVapid) {
    const id = digest(endpoint);
    this.db.exec("SAVEPOINT mobile_subscribe");
    try {
      const old = this.db.prepare("SELECT * FROM mobile_subscriptions WHERE id=?").get(id) as Subscription | undefined;
      if (old && old.owner !== owner) forbidden("此浏览器已有其他订阅，请先在浏览器设置中关闭本站通知。");
      this.db.prepare("DELETE FROM mobile_subscriptions WHERE owner=? AND session_digest=? AND id<>?").run(owner, session, id);
      if (!old && this.db.prepare("SELECT 1 FROM mobile_subscriptions WHERE owner=? LIMIT 1 OFFSET 7").get(owner)) {
        invalid("此账号已在 8 台设备开启，请先取消旧设备订阅。");
      }
      const sealed = vapid.seal(endpoint, binding(id, owner, session));
      const change = this.db.prepare(`INSERT INTO mobile_subscriptions
        (id, owner, session_digest, sealed, application_key, due, seen, failures, stamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
        ON CONFLICT(id) DO UPDATE SET session_digest=excluded.session_digest, sealed=excluded.sealed,
        application_key=excluded.application_key, stamp=excluded.stamp
        WHERE mobile_subscriptions.owner=excluded.owner`)
        .run(id, owner, session, sealed, vapid.publicKey, Date.now(), "[]", randomUUID());
      if (change.changes !== 1) forbidden();
      this.db.exec("RELEASE mobile_subscribe");
    } catch (err) {
      this.db.exec("ROLLBACK TO mobile_subscribe; RELEASE mobile_subscribe");
      throw err;
    }
  }

  // Do not renew a user's session activity in background work. No session token
  // is persisted in the push table, logged or sent to the browser broker.
  private live(row: Subscription) {
    return this.db.prepare(`SELECT s.session_token FROM platform_sessions s
        JOIN platform_actors a ON a.actor_id=s.actor_id
        WHERE s.actor_id=? AND a.kind='human' AND s.revoked_at IS NULL AND s.expires_at>?`)
      .all(row.owner, new Date().toISOString())
      .some(r => digest(String(r["session_token"])) === row.session_digest);
  }

  private async deliver(row: Subscription, vapid: MobileVapid) {
    const now = Date.now();
    const claim = randomUUID();
    const grabbed = this.db.prepare(`UPDATE mobile_subscriptions SET stamp=?,due=?
      WHERE id=? AND stamp=? AND due<=?`).run(claim, now + pollMs, row.id, row.stamp, now);
    if (grabbed.changes !== 1) return;
    const remove = () => this.db.prepare("DELETE FROM mobile_subscriptions WHERE id=? AND stamp=?")
      .run(row.id, claim);
    const target = vapid.open(row.sealed, binding(row.id, row.owner, row.session_digest));
    if (!target || digest(target) !== row.id || row.application_key !== vapid.publicKey || !this.live(row)) {
      remove();
      return;
    }
    const pending = this.pending(row.owner);
    const seen = new Set(JSON.parse(row.seen) as string[]);
    let failures = 0;
    if (pending.some(id => !seen.has(id))) {
      const controller = new AbortController();
      this.inflight.set(row.id, controller);
      let code = 0;
      try {
        code = await vapid.send(target, AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]));
      } catch {
        // No endpoint URL, JWT, or private project data in diagnostics.
      } finally {
        this.inflight.delete(row.id);
      }
      if (this.stopped || controller.signal.aborted) return;
      if (code === 404 || code === 410 || code === 400) {
        remove();
        return;
      }
      if (code < 200 || code >= 300) failures = Math.min(row.failures + 1, 7);
    }
    // Conserve only currently actionable stages. A retry, page refresh or chat
    // message in the same pending stage must not create a second notification.
    const next = failures ? row.seen : JSON.stringify(pending);
    if (failures || next !== row.seen || row.failures) {
      this.db.prepare(`UPDATE mobile_subscriptions SET seen=?,failures=?,due=? WHERE id=? AND stamp=?`)
        .run(next, failures, now + pollMs * 2 ** failures, row.id, claim);
    }
  }

  async sweep() {
    const vapid = this.vapid;
    if (!vapid || this.busy || this.stopped) return;
    this.busy = true;
    try {
      const rows = this.db.prepare("SELECT * FROM mobile_subscriptions WHERE due<=? ORDER BY due, id LIMIT 32")
        .all(Date.now()) as Subscription[];
      for (let i = 0; i < rows.length && !this.stopped; i += 8) {
        await Promise.all(rows.slice(i, i + 8).map(row => this.deliver(row, vapid)));
      }
    } finally {
      this.busy = false;
    }
  }

  stop() {
    this.stopped = true;
    for (const controller of this.inflight.values()) controller.abort();
  }
}
