import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES, BotCampApiError,
  type RegionCard, type RegionCode, type RegionHome, type RegionMessagePage, type RegionProject, type RegionSyncResult,
} from "@botcamp/contracts";
import type { PlatformStore } from "../platform-store.js";
import { RegionRelay, type RelayConfig } from "./region-relay.js";
import { RegionRevisions } from "./region-sync.js";
import { RegionWork, type WorkContext } from "./region-work.js";

type Input = Record<string, unknown>;
interface Room {
  id: string;
  owner: string;
  local: string;
  peer: string;
  title: string;
  host: number;
  state: RegionProject["state"];
  last_event: string | null;
}
const object = (v: unknown): v is Input => !!v && typeof v === "object" && !Array.isArray(v);
function invalid(): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "请核对跨区操作、目标、正文或请求编号。");
}
function deny(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "无权访问该跨区项目或名片已撤回。");
}
function conflict(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 409, "项目状态已改变，请刷新后确认。");
}
function field(v: unknown, limit: number, optional = false) {
  if (typeof v !== "string" || (!optional && !v.trim()) || v.length > limit || /[\uD800-\uDFFF]/u.test(v) || v.includes("\0")) invalid();
  return v.trim();
}
function globalRef(v: unknown, region: RegionCode) {
  if (typeof v !== "string" || !v.startsWith(region + ":") ||
      !/^(cn|us):[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)) invalid();
  return v;
}
const context = (r: Room): WorkContext => ({projectId:r.id, ownerId:r.owner, isHost:!!r.host});
const digest = (payload: unknown) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export class RegionService {
  readonly relay: RegionRelay;
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly work: RegionWork;
  private readonly revisions: RegionRevisions;
  private timer?: ReturnType<typeof setInterval>;
  private readonly notifyOwner: ((actorId: string) => void) | undefined;
  constructor(store: PlatformStore, config: RelayConfig, notifyOwner?: (actorId: string) => void) {
    if (store.deploymentMode !== "saas") throw new Error("Regional exchange is disabled in private mode.");
    this.store = store;
    this.notifyOwner = notifyOwner;
    this.db = store.getDatabaseHandle();
    this.relay = new RegionRelay(this.db, config, body => this.receive(body), () => store.isBackupInProgress());
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS region_projects(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES region_accounts(actor),
        local TEXT NOT NULL, peer TEXT NOT NULL, title TEXT NOT NULL,
        host INTEGER NOT NULL, state TEXT NOT NULL, last_event TEXT, updated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS region_membership ON region_projects(owner,updated DESC);
      CREATE TABLE IF NOT EXISTS region_messages(
        id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES region_projects(id),
        outbound TEXT, body TEXT NOT NULL, sent TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS region_chat ON region_messages(project,sent);
      CREATE TABLE IF NOT EXISTS region_requests(
        owner TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(owner,request)
      );
      CREATE TABLE IF NOT EXISTS region_suggestions(
        id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES region_projects(id), body TEXT NOT NULL,
        UNIQUE(project,body)
      );
      CREATE TABLE IF NOT EXISTS region_dispatch(
        event TEXT PRIMARY KEY, project TEXT NOT NULL, action TEXT NOT NULL, round INTEGER
      );
      CREATE INDEX IF NOT EXISTS region_dispatch_project ON region_dispatch(project,round);
      CREATE TABLE IF NOT EXISTS region_decisions(
        owner TEXT NOT NULL, destination TEXT NOT NULL, action TEXT NOT NULL,
        project TEXT, fingerprint TEXT NOT NULL, decided INTEGER NOT NULL
      );
    `);
    this.work = new RegionWork(store, (id, event) => {
      if (!object(event)) invalid();
      const room = this.room(id);
      if (event.kind === "stop") this.cancelOutstanding(id, Number(event.round));
      this.send(room, "work", {event});
    });
    this.revisions = new RegionRevisions(this.db);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pump().catch(() => {
        // Never include user payloads, device details or configuration in diagnostics.
        console.warn("Regional delivery deferred. Check local storage and peer availability.");
      });
    }, 1_000);
    this.timer.unref();
  }

  close() {
    clearInterval(this.timer);
    this.relay.close();
  }

  async pump() {
    if (this.store.isBackupInProgress()) return;
    this.store.runAtomicTransaction(() => this.work.tick());
    if (this.notifyOwner) this.revisions.notifyOwners(this.notifyOwner);
    await this.relay.flush();
  }

  exchange(packet: unknown) {
    // During backup the relay only serves signed probes and directory reads.
    if (this.store.isBackupInProgress()) return this.relay.handle(packet);
    return this.store.runAtomicTransaction(() => this.relay.handle(packet));
  }

  identity(actor: string) {
    const existing = this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(actor);
    if (!existing) {
      if (this.store.isBackupInProgress()) conflict();
      this.db.prepare(`INSERT OR IGNORE INTO region_accounts(actor,gid)
        SELECT actor_id,? FROM platform_actors WHERE actor_id=? AND kind='human'`)
        .run(this.relay.region + ":" + randomUUID(), actor);
    }
    const row = existing ?? this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(actor);
    if (!row) deny();
    return {globalId: String(row.gid), homeRegion: this.relay.region};
  }

  private room(id: unknown): Room {
    const row = this.db.prepare("SELECT * FROM region_projects WHERE id=?").get(field(id, 64));
    if (!row) deny();
    return row as unknown as Room;
  }

  private create(room: Omit<Room, "state" | "last_event">) {
    this.db.prepare(`INSERT INTO region_projects(id,owner,local,peer,title,host,state,updated)
      VALUES (?,?,?,?,?,?,'invited',?)`).run(room.id,room.owner,room.local,room.peer,room.title,room.host,Date.now());
    return this.room(room.id);
  }

  private send(room: Room, type: string, data: Input = {}) {
    const id = this.relay.enqueue({type, projectId: room.id, from: room.local, to: room.peer, ...data});
    const event = object(data.event) ? data.event : null;
    this.db.prepare("INSERT INTO region_dispatch VALUES (?,?,?,?)")
      .run(id,room.id,String(event?.kind ?? type),event ? Number(event.round) : null);
    this.db.prepare("UPDATE region_projects SET last_event=?,updated=? WHERE id=?").run(id,Date.now(),room.id);
    return id;
  }

  private cancelOutstanding(project: string, round?: number) {
    // Preserve the proposal itself when stopping a round. The remote journal needs
    // its round number even if the first grant has not yet left this node.
    const rows = this.db.prepare(`SELECT d.event FROM region_dispatch d JOIN region_outbox o ON d.event=o.id
      WHERE d.project=? AND o.state='pending' AND (? IS NULL OR
      (d.round=? AND d.action IN ('grant','share','approve')))`).all(project,round ?? null,round ?? null);
    for (const row of rows) this.relay.cancel(String(row.event));
  }

  private end(room: Room) {
    this.work.revoke(context(room));
    this.cancelOutstanding(room.id);
    this.db.prepare("DELETE FROM region_suggestions WHERE project=?").run(room.id);
    this.db.prepare("UPDATE region_projects SET state='closed',updated=? WHERE id=?").run(Date.now(),room.id);
  }

  private receive(raw: unknown) {
    if (!object(raw)) invalid();
    if (raw.type === "search") {
      const query = field(raw.query, 80, true);
      const cards = this.db.prepare(`SELECT gid AS globalId,alias,summary FROM region_accounts
        WHERE alias IS NOT NULL AND (instr(unicode_lower(alias || ' ' || summary),unicode_lower(?))>0 OR gid=?)
        ORDER BY gid LIMIT 50`).all(query,query);
      return {cards};
    }
    const from = globalRef(raw.from, this.relay.peer);
    const to = globalRef(raw.to, this.relay.region);
    if (raw.type === "invite") {
      const id = globalRef(raw.projectId, this.relay.peer);
      const recipient = this.db.prepare("SELECT actor FROM region_accounts WHERE gid=? AND alias IS NOT NULL").get(to);
      if (!recipient) deny();
      if (this.db.prepare("SELECT 1 FROM region_projects WHERE id=?").get(id)) conflict();
      this.create({id, owner:String(recipient.actor), local:to, peer:from, title:field(raw.title,120), host:0});
      return;
    }
    const room = this.room(raw.projectId);
    if (room.local !== to || room.peer !== from) deny();
    if (raw.type === "close") {
      if (room.state !== "closed") this.end(room);
      return;
    }
    if (raw.type === "join") {
      if (!room.host || room.state !== "invited") conflict();
      this.db.prepare("UPDATE region_projects SET state='active' WHERE id=?").run(room.id);
    } else {
      if (room.state !== "active") deny();
      if (raw.type === "message") {
        const id = globalRef(raw.id, this.relay.peer);
        const at = field(raw.at, 32);
        if (!Number.isFinite(Date.parse(at))) invalid();
        const text = field(raw.text, 4000);
        const inserted = this.db.prepare("INSERT INTO region_messages VALUES (?,?,NULL,?,?) ON CONFLICT(id) DO NOTHING")
          .run(id,room.id,text,at);
        if (!inserted.changes) {
          const previous = this.db.prepare("SELECT project,body,sent FROM region_messages WHERE id=?").get(id);
          if (!previous || previous.project !== room.id || previous.body !== text || previous.sent !== at) conflict();
        }
      } else if (raw.type === "work") {
        this.work.receive(context(room), raw.event);
        if (object(raw.event) && raw.event.kind === "stop") this.cancelOutstanding(room.id, Number(raw.event.round));
      } else invalid();
    }
    this.db.prepare("UPDATE region_projects SET updated=? WHERE id=?").run(Date.now(),room.id);
  }

  private duplicate(owner: string, key: unknown, content: unknown) {
    const request = field(key, 128);
    const fingerprint = digest(content);
    const inserted = this.db.prepare("INSERT INTO region_requests VALUES (?,?,?) ON CONFLICT(owner,request) DO NOTHING")
      .run(owner,request,fingerprint);
    if (inserted.changes) return false;
    const found = this.db.prepare("SELECT fingerprint FROM region_requests WHERE owner=? AND request=?")
      .get(owner, request);
    if (found?.fingerprint !== fingerprint) {
      throw new BotCampApiError(API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT, 409, "请求编号已经用于其他内容。");
    }
    return true;
  }

  private act(owner: string, input: Input) {
    const {kind, consentTo, ...fields} = input;
    const {globalId} = this.identity(owner);
    if (typeof kind !== "string") invalid();
    if (!["unpublish","close","stop","suggest","dismiss"].includes(kind) && consentTo !== this.relay.peer) {
      throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 403, "请本人核对跨区内容及接收地区后确认。");
    }
    const recordDecision = () => {
      this.db.prepare("INSERT INTO region_decisions VALUES (?,?,?,?,?,?)")
        .run(owner,this.relay.peer,kind,typeof fields.projectId === "string" ? fields.projectId : null,digest(fields),Date.now());
    };
    // A retry with the original request ID replays an existing decision. Only
    // record consent once, after validating both the key and its content.
    if (!["suggest","dismiss","invite","message"].includes(kind)) recordDecision();
    if (kind === "search") return;
    if (kind === "publish" || kind === "unpublish") {
      this.db.prepare("UPDATE region_accounts SET alias=?,summary=? WHERE actor=?")
        .run(kind === "publish" ? field(fields.alias,40) : null,
          kind === "publish" ? field(fields.summary,240,true) : null, owner);
      return;
    }
    if (kind === "invite") {
      const peer = globalRef(fields.peerId, this.relay.peer);
      const title = field(fields.title,120);
      if (this.duplicate(owner,fields.requestId,[kind,peer,title])) return;
      recordDecision();
      const room = this.create({id:this.relay.region+":"+randomUUID(),owner,local:globalId,peer,title,host:1});
      this.send(room,"invite",{title});
      return;
    }
    const room = this.room(fields.projectId);
    if (room.owner !== owner || room.local !== globalId) deny();
    if (room.state === "closed") deny();
    if (kind === "close") {
      this.end(room);
      this.send(room,"close");
      return;
    }
    if (kind === "join") {
      if (room.host || room.state !== "invited") conflict();
      this.db.prepare("UPDATE region_projects SET state='active' WHERE id=?").run(room.id);
      this.send(room,"join");
      return;
    }
    if (room.state !== "active") conflict();
    if (kind === "message") {
      const text = field(fields.text,4000);
      if (this.duplicate(owner,fields.requestId,[kind,room.id,text])) return;
      recordDecision();
      const id = this.relay.region+":"+randomUUID();
      const at = new Date().toISOString();
      const event = this.send(room,"message",{id,at,text});
      this.db.prepare("INSERT INTO region_messages VALUES (?,?,?,?,?)").run(id,room.id,event,text,at);
    } else if (kind === "suggest") {
      const text = field(fields.text,4000);
      if (Number(this.db.prepare("SELECT COUNT(*) AS n FROM region_suggestions WHERE project=?").get(room.id)?.n) >= 20) {
        throw new BotCampApiError(API_ERROR_CODES.RATE_LIMITED, 429, "请本人先处理已有的本地建议。");
      }
      this.db.prepare("INSERT OR IGNORE INTO region_suggestions VALUES (?,?,?)").run(randomUUID(),room.id,text);
    } else if (kind === "dismiss") {
      this.db.prepare("DELETE FROM region_suggestions WHERE project=? AND id=?").run(room.id,field(fields.proposalId,64));
    } else if (["propose","grant","share","stop","approve"].includes(kind)) {
      this.work.act(context(room),{kind,...fields});
    } else invalid();
  }

  private assertWritable() {
    if (this.store.isBackupInProgress()) {
      throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 503,
        "本站正在备份，跨区操作暂时只读。请在备份结束后重试。", true);
    }
  }

  private async dispatch(owner: string, input?: unknown): Promise<RegionCard[]> {
    let cards: RegionCard[] = [];
    if (input !== undefined) {
      if (!object(input)) invalid();
      this.assertWritable();
      this.store.runAtomicTransaction(() => this.act(owner,input));
      if (input.kind === "search") {
        const query = field(input.query,80,true);
        const result = await this.relay.query({type:"search",query});
        if (!object(result) || !Array.isArray(result.cards) || result.cards.length > 50) invalid();
        cards = result.cards.map((card: unknown) => {
          if (!object(card)) invalid();
          return {globalId:globalRef(card.globalId,this.relay.peer),
            alias:field(card.alias,40),summary:field(card.summary,240,true)};
        });
      }
    }
    return cards;
  }

  private metadata(owner: string) {
    const row = this.db.prepare("SELECT gid,alias,summary FROM region_accounts WHERE actor=?").get(owner);
    if (!row) deny();
    const globalId = String(row.gid);
    return {
      globalId, region:this.relay.region, peerRegion:this.relay.peer,
      profile: row.alias ? {globalId,alias:String(row.alias),summary:String(row.summary)} : null,
      devices:this.store.v55Execution.listDevices(owner), bots:this.store.v55Execution.listBots(owner),
    };
  }

  async request(owner: string, input?: unknown): Promise<RegionHome> {
    const home = (cards: RegionCard[]) => {
      // act has already ensured the identity in the write path.
      if (input === undefined) this.identity(owner);
      const rooms = this.db.prepare("SELECT * FROM region_projects WHERE owner=? ORDER BY updated DESC,id").all(owner);
      return {
        ...this.metadata(owner), cards,
        projects:rooms.map(r => this.view(r as unknown as Room)),
      };
    };
    // Send and render the committed view under the same writer lock. Remote
    // searches still cross an await and must never keep a transaction open.
    if (object(input) && input.kind === "message") {
      this.assertWritable();
      return this.store.runAtomicTransaction(() => {
        this.act(owner,input);
        return home([]);
      });
    }
    const cards = await this.dispatch(owner, input);
    // Legacy reads ordinarily advance work. In backup mode they only render
    // committed state and must not acquire a BEGIN IMMEDIATE writer lock.
    return this.store.isBackupInProgress() ? home(cards) : this.store.runAtomicTransaction(() => home(cards));
  }

  async sync(owner: string, cursor?: string, input?: unknown): Promise<RegionSyncResult> {
    if (cursor !== undefined && !/^[a-f0-9]{64}$/.test(cursor)) invalid();
    const cards = input === undefined ? undefined : await this.dispatch(owner, input);
    return this.revisions.read(owner, this.metadata(owner), cursor, cards, id => this.view(this.room(id), true));
  }

  messages(owner: string, projectId: string, before?: string, limit = 50): RegionMessagePage {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
    const room = this.room(projectId);
    const account = this.db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(owner);
    if (room.owner !== owner || room.local !== account?.gid) deny();
    return {region:this.relay.region, globalId:room.local, projectId:room.id, ...this.page(room.id, limit, before)};
  }

  private page(id: string, limit: number, before?: string): Pick<RegionMessagePage, "messages" | "before"> {
    const anchor = before === undefined ? null : this.db.prepare(
      "SELECT sent,rowid AS position FROM region_messages WHERE project=? AND id=?",
    ).get(id,field(before,64));
    if (before !== undefined && !anchor) invalid();
    // Timestamps can tie. Use the existing local order, and expose only the
    // oldest visible message ID so an anchor cannot be moved across projects.
    // Bound receipt lookups by the requested page, including on a long-lived
    // hot project. The secondary order is also the pagination tie breaker.
    const rows = this.db.prepare(`SELECT m.id,m.outbound,m.body,m.sent,o.state
      FROM (SELECT id,outbound,body,sent,rowid AS position FROM region_messages
        WHERE project=? ${anchor ? "AND (sent,rowid)<(?,?)" : ""}
        ORDER BY sent DESC,rowid DESC LIMIT ?) m
      LEFT JOIN region_outbox o ON o.id=m.outbound
      ORDER BY m.sent DESC,m.position DESC`)
      .all(id,...(anchor ? [String(anchor.sent),Number(anchor.position)] : []),limit+1);
    const more = rows.length > limit;
    if (more) rows.pop();
    return {
      before: more ? String(rows.at(-1)?.id) : null,
      messages:rows.reverse().map(m => ({
        id:String(m.id),from:m.outbound ? "me" : "peer",text:String(m.body),at:String(m.sent),
        status:!m.outbound || m.state === "delivered" ? "delivered" : m.state === "pending" ? "pending" : "rejected",
      })),
    };
  }

  private view(r: Room, incremental = false): RegionProject {
    const work = r.state === "closed" ? null : this.work.view(context(r), !incremental && !this.store.isBackupInProgress());
    const {messages, before} = this.page(r.id, incremental ? 50 : 200);
    return {
      id:r.id, title:r.title, isHost:!!r.host, peerId:r.peer, state:r.state, work,
      delivery:r.last_event ? this.relay.status(r.last_event) : "delivered",
      messages, ...(incremental ? {before} : {}),
      proposals:this.db.prepare("SELECT id,body FROM region_suggestions WHERE project=? ORDER BY rowid").all(r.id)
        .map(s => ({id:String(s.id),text:String(s.body)})),
    };
  }
}
