import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { isPostgres, pgNative } from "../storage/postgres.js";

export interface RelayConfig {
  readonly region: "cn" | "us";
  readonly peerUrl: string;
  /** Maximum local registration policy. Missing and unknown values fail closed. */
  readonly admission?: string;
  /** A single randomly generated 256-bit key for this pair, in hex. Never persisted. */
  readonly secret: string;
  /** 1 keeps the original wire format. Both peers must opt into project FIFO (2–16). */
  readonly concurrency?: number;
  /** Optional, read-only projection maintained by the local backup operator. */
  readonly checkpointFile?: string;
}

type Region = RelayConfig["region"];
type Status = "pending" | "delivered" | "rejected";
type QueueRow = Record<string, SQLOutputValue>;
type Operation = "deliver" | "cancel" | "query" | "probe" | "ack";
interface Frame {
  readonly op: Operation;
  readonly id: string;
  readonly seq: number;
  readonly nonce: string;
  readonly body: unknown;
  readonly lane?: string;
  readonly previous?: number;
}

// Keep the ordering key after discarding the payload, including for cancellations.
// Unscoped events share a fallback lane. No project identifier enters the receipt.
function projectLane(body: unknown): string {
  const project = isRecord(body) && typeof body.projectId === "string" ? body.projectId : null;
  return createHash("sha256").update(JSON.stringify(project)).digest("hex");
}

const route = "/v1/regions/exchange";
const maxBody = 4 * 1024 * 1024;
const maxPacket = 6 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/i;
const isRecord = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

// Neither application records nor S3 metadata belongs in a heartbeat. Enforce
// this projection on both sides even if the operator points at the wrong file.
function checkpointProof(value: unknown) {
  if (!isRecord(value) || Object.keys(value).length !== 4 ||
      !(value.matched === null || (typeof value.matched === "string" && hex.test(value.matched))) ||
      typeof value.id !== "string" || !hex.test(value.id) ||
      typeof value.proof !== "string" || !hex.test(value.proof) ||
      typeof value.at !== "number" || !Number.isSafeInteger(value.at) || value.at <= 0) return null;
  return { id: value.id, proof: value.proof, at: value.at, matched: value.matched };
}

function badConfig(): never {
  throw new Error("Incomplete or invalid BotCamp region configuration. Check the region, peer origin and key file.");
}

function validate(config: RelayConfig): string {
  if (config.concurrency !== undefined &&
      (!Number.isInteger(config.concurrency) || config.concurrency < 1 || config.concurrency > 16)) {
    throw new Error("BOTCAMP_RELAY_CONCURRENCY must be an integer from 1 to 16.");
  }
  if ((config.region !== "cn" && config.region !== "us") ||
      !hex.test(config.secret) || typeof config.peerUrl !== "string" ||
      !URL.canParse(config.peerUrl)) badConfig();
  const url = new URL(config.peerUrl);
  const local = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) badConfig();
  // Exactly one administratively selected origin. No paths, credentials or redirects.
  if (url.href !== url.origin + "/" || url.username || url.password) badConfig();
  return url.origin;
}

export function relayConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RelayConfig | undefined {
  const {
    BOTCAMP_REGION: region, BOTCAMP_PEER_URL: peerUrl,
    BOTCAMP_RELAY_SECRET_FILE: file, BOTCAMP_RELAY_CONCURRENCY: concurrency,
  } = env;
  // Fargate can inject the pair key directly, without an EFS copy. Do not
  // silently prefer either source when a deployment supplies both.
  const injected = env.BOTCAMP_RELAY_SECRET;
  if (region === undefined && peerUrl === undefined && file === undefined &&
      injected === undefined && concurrency === undefined) return;
  if ((region !== "cn" && region !== "us") || !peerUrl) badConfig();
  let secret: string;
  if (injected !== undefined) {
    if (file !== undefined) badConfig();
    secret = injected;
  } else {
    if (!file) badConfig();
    try {
      secret = readFileSync(file, "utf8").trim();
    } catch {
      badConfig();
    }
  }
  const config: RelayConfig = { region, peerUrl, secret,
    ...(env.BOTCAMP_REGION_ADMISSION === undefined ? {} : {admission: env.BOTCAMP_REGION_ADMISSION}),
    ...(env.BOTCAMP_PAIRED_CHECKPOINTS === "1" && env.BOTCAMP_REGION_CHECKPOINT_FILE
      ? { checkpointFile: env.BOTCAMP_REGION_CHECKPOINT_FILE } : {}),
    ...(concurrency === undefined ? {} : { concurrency: /^\d+$/.test(concurrency) ? Number(concurrency) : NaN }),
  };
  validate(config);
  return config;
}

/** The lock travels in a full SQLite backup. Refuse a switch to a different home
 * or peer, including accidentally starting a bound database in standalone mode. */
export function assertRegionLock(db: DatabaseSync, config?: RelayConfig): void {
  const peer = config ? validate(config) : null;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='region_home'").get()) {
    if (!config) return;
    savepoint(db, "region_frame", () => {
      // Enabling this service must never assign existing accounts to a region
      // by inference. Their location and transfer terms need explicit migration.
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='platform_actors'").get() &&
          db.prepare("SELECT 1 FROM platform_actors LIMIT 1").get()) {
        throw new Error("Existing accounts require migration before regional exchange can start.");
      }
      db.exec(`CREATE TABLE IF NOT EXISTS region_home (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        region TEXT NOT NULL CHECK(region IN ('cn','us')), peer_origin TEXT NOT NULL
      )`);
      db.prepare("INSERT OR IGNORE INTO region_home VALUES (1,?,?)").run(config.region, peer);
    });
  }
  const lock = db.prepare("SELECT region, peer_origin FROM region_home WHERE singleton=1").get();
  const parallel = (config?.concurrency ?? 1) > 1;
  // Prefixing the existing binding also makes old binaries refuse an upgraded DB.
  if (!parallel && lock?.peer_origin === "v2:" + peer) {
    throw new Error("BotCamp region mismatch. This v2 database requires BOTCAMP_RELAY_CONCURRENCY from 2 to 16.");
  }
  if (!config || !lock || lock.region !== config.region ||
      (lock.peer_origin !== peer && !(parallel && lock.peer_origin === "v2:" + peer))) {
    throw new Error("BotCamp region mismatch. Check the local database, region and peer origin before starting.");
  }
  if (parallel && lock.peer_origin === peer &&
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='region_outbox'").get() &&
      db.prepare("SELECT 1 FROM region_outbox WHERE done=0 LIMIT 1").get()) {
    throw new Error("Drain the v1 relay on both sites before enabling parallel regional delivery.");
  }
}

function invalidPacket(): never {
  throw new BotCampApiError(API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION, 403,
    "Regional exchange refused.");
}

function unavailable(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVALID_STATE_TRANSITION, 503,
    "The regional exchange could not be confirmed. Retry later.", true);
}

function serialize(body: unknown): string {
  const payload = JSON.stringify(body);
  if (!payload || Buffer.byteLength(payload) > maxBody) {
    throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, "Invalid or oversized regional message.");
  }
  return payload;
}

function assertQuery(body: unknown): void {
  if (!isRecord(body) || body.type !== "search" || typeof body.query !== "string" ||
      Object.keys(body).length !== 2) invalidPacket();
}

// The caller may already hold the platform transaction when applying a remote
// event. Roll back partial business writes independently of a final rejection.
function savepoint<T>(db: DatabaseSync, name: "region_frame" | "region_apply", fn: () => T): T {
  db.exec("SAVEPOINT " + name);
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("Regional handlers must complete synchronously.");
    db.exec("RELEASE " + name);
    return result;
  } catch (error) {
    db.exec("ROLLBACK TO " + name + "; RELEASE " + name);
    throw error;
  }
}

/** Exactly one peer per database and one writer per outbound lane. A
 * committed receipt, never a socket write or HTTP 200, completes an event. */
export class RegionRelay {
  readonly region: Region;
  readonly peer: Region;
  readonly #db: DatabaseSync;
  readonly #endpoint: string;
  readonly #key: Buffer;
  readonly #receive: (body: unknown) => unknown;
  readonly #stop = new AbortController();
  readonly #concurrency: number;
  readonly #checkpointFile: string | undefined;
  readonly #paused: () => boolean;
  readonly #workers = new Set<Promise<void>>();
  readonly #busy = new Set<string>();
  readonly #failed = new Set<string>();

  constructor(db: DatabaseSync, config: RelayConfig, receive: (body: unknown) => unknown,
    paused: () => boolean = () => false) {
    this.#paused = paused;
    assertRegionLock(db, config);
    this.region = config.region;
    this.peer = this.region === "cn" ? "us" : "cn";
    this.#endpoint = validate(config) + route;
    this.#key = Buffer.from(config.secret, "hex");
    this.#db = db;
    this.#receive = receive;
    this.#concurrency = config.concurrency ?? 1;
    this.#checkpointFile = config.checkpointFile;
    savepoint(db, "region_frame", () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS region_outbox (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, payload TEXT,
          state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','delivered','rejected')),
          done INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, retry_after INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS region_pending ON region_outbox(seq) WHERE done=0;
        CREATE TABLE IF NOT EXISTS region_inbox (
          seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, digest TEXT,
          state TEXT NOT NULL CHECK(state IN ('delivered','rejected'))
        );
      `);
      // v1 receipts and rows keep their original global sequence and empty lane.
      // An unknown legacy timestamp must not look like a freshly queued event.
      const columns = db.prepare("PRAGMA table_info(region_outbox)").all();
      if (!columns.some(col => col.name === "enqueued_at")) {
        db.exec("ALTER TABLE region_outbox ADD COLUMN enqueued_at INTEGER");
      }
      if (!columns.some(col => col.name === "lane")) {
        db.exec(`
          ALTER TABLE region_outbox ADD COLUMN lane TEXT NOT NULL DEFAULT '';
          ALTER TABLE region_inbox ADD COLUMN lane TEXT NOT NULL DEFAULT '';
        `);
      }
      if (this.#concurrency > 1) {
        assertRegionLock(db, config);
        db.exec(`
          CREATE INDEX IF NOT EXISTS region_lane_pending ON region_outbox(lane,seq) WHERE done=0;
          CREATE INDEX IF NOT EXISTS region_lane_out ON region_outbox(lane,seq);
          CREATE INDEX IF NOT EXISTS region_lane_in ON region_inbox(lane,seq);
          UPDATE region_home SET peer_origin='v2:' || peer_origin WHERE singleton=1 AND peer_origin NOT LIKE 'v2:%';
        `);
      }
    });
  }

  enqueue(body: unknown): string {
    const id = randomUUID();
    const db = this.#db;
    const fields = [id, serialize(body), Date.now(), this.#concurrency > 1 ? projectLane(body) : ""] as const;
    if (isPostgres(db)) {
      // V1 requires contiguous committed numbers. PostgreSQL sequences advance on
      // rollback. Serialize assignment with the enclosing transaction and use
      // the retained outbox (including cancellations) as the committed cursor.
      savepoint(db, "region_frame", () => {
        pgNative(db, "SELECT pg_advisory_xact_lock(hashtextextended('relay-enqueue:' || current_schema(),0))");
        pgNative(db, `INSERT INTO region_outbox(seq,id,payload,enqueued_at,lane)
          SELECT coalesce(max(seq),0)+1,$1,$2,$3,$4 FROM region_outbox
          RETURNING nextval(pg_get_serial_sequence('region_outbox','seq'))`, [...fields]);
      });
    } else {
      db.prepare("INSERT INTO region_outbox(id,payload,enqueued_at,lane) VALUES (?,?,?,?)").run(...fields);
    }
    return id;
  }

  backlog(): { pending: number; oldestAgeMs: number | null; maxAttempts: number } {
    const row = this.#db.prepare(`SELECT count(*) AS pending, max(attempts) AS retries,
      CASE WHEN count(enqueued_at)=count(*) THEN min(enqueued_at) END AS oldest
      FROM region_outbox WHERE done=0`).get();
    if (!row) throw new Error("Cannot read regional relay backlog.");
    return {
      pending: Number(row.pending), maxAttempts: Number(row.retries ?? 0),
      oldestAgeMs: !row.pending ? 0 : row.oldest === null ? null : Math.max(0, Date.now() - Number(row.oldest)),
    };
  }

  status(id: string): Status {
    const state = this.#db.prepare("SELECT state FROM region_outbox WHERE id=?").get(id)?.state;
    return state === "pending" || state === "delivered" ? state : "rejected";
  }

  // Revision cursors advance by a high-water mark. Standalone receipts must
  // join the same PG writer order as project edits, so a lower revision cannot
  // commit behind an already visible higher one. Never hold it across fetch.
  #recordReceipt(write: () => void) {
    if (isPostgres(this.#db) && !this.#db.isTransaction) savepoint(this.#db, "region_frame", write);
    else write();
  }

  // Keep a content-free cancellation in sequence. If a request already committed
  // but its response was lost, the peer returns the original receipt.
  cancel(id: string): void {
    this.#recordReceipt(() => {
      this.#db.prepare(`UPDATE region_outbox SET payload=NULL, state='rejected', retry_after=0
        WHERE id=? AND state='pending'`).run(id);
    });
  }

  close(): void {
    this.#stop.abort();
  }

  #mac(message: string): Buffer {
    const domain = this.#concurrency > 1 ? "botcamp.regions.v2\n" : "botcamp.regions.v1\n";
    return createHmac("sha256", this.#key).update(domain).update(message).digest();
  }

  #seal(frame: Frame) {
    const message = Buffer.from(JSON.stringify({
      from: this.region, to: this.peer, sent: Date.now(), ...frame,
    })).toString("base64");
    return { message, mac: this.#mac(message).toString("hex") };
  }

  #open(packet: unknown): Frame {
    if (!isRecord(packet) || typeof packet.message !== "string" ||
        packet.message.length > maxPacket || typeof packet.mac !== "string" ||
        !hex.test(packet.mac) || !timingSafeEqual(this.#mac(packet.message), Buffer.from(packet.mac, "hex"))) {
      invalidPacket();
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(packet.message, "base64").toString("utf8"));
    } catch {
      invalidPacket();
    }
    if (!isRecord(decoded) || decoded.from !== this.peer || decoded.to !== this.region ||
        typeof decoded.sent !== "number" || Math.abs(Date.now() - decoded.sent) > 120_000 ||
        typeof decoded.id !== "string" || decoded.id.length !== 36 ||
        typeof decoded.nonce !== "string" || decoded.nonce.length !== 36 ||
        typeof decoded.seq !== "number" || !Number.isSafeInteger(decoded.seq) || decoded.seq < 0 ||
        !["deliver", "cancel", "query", "probe", "ack"].includes(String(decoded.op)) ||
        typeof decoded.op !== "string") invalidPacket();
    const frame = { op: decoded.op as Operation, id: decoded.id, seq: decoded.seq, nonce: decoded.nonce, body: decoded.body };
    if (this.#concurrency > 1 && decoded.seq > 0) {
      const { lane, previous } = decoded;
      if (typeof lane !== "string" || !hex.test(lane) || typeof previous !== "number" ||
          !Number.isSafeInteger(previous) || previous < 0 || previous >= frame.seq ||
          (frame.op === "deliver" && lane !== projectLane(frame.body))) invalidPacket();
      return { ...frame, lane, previous };
    }
    return frame;
  }

  handle(packet: unknown): unknown {
    const frame = this.#open(packet);
    if (frame.op === "ack" || (frame.op === "query" || frame.op === "probe") !== (frame.seq === 0)) invalidPacket();
    let body: unknown;
    if (frame.op === "probe") {
      if (typeof frame.body !== "boolean") invalidPacket();
      let checkpoint = null;
      if (frame.body && this.#checkpointFile) {
        try {
          checkpoint = checkpointProof(JSON.parse(readFileSync(this.#checkpointFile, "utf8")));
        } catch {
          // Absent/invalid checkpoint is a separate alert from transport availability.
        }
      }
      body = { reachable: true, checkpoint };
    } else if (frame.op === "query") {
      assertQuery(frame.body);
      body = savepoint(this.#db, "region_apply", () => this.#receive(frame.body));
      serialize(body);
    } else {
      if (this.#paused()) unavailable();
      body = savepoint(this.#db, "region_frame", () => this.#apply(frame));
    }
    return this.#seal({ ...frame, op: "ack", body });
  }

  #apply(frame: Frame): Status {
    const { seq, id, op, body } = frame;
    const digest = op === "cancel" ? null : createHash("sha256").update(serialize(body)).digest("hex");
    const seen = this.#db.prepare("SELECT * FROM region_inbox WHERE seq=?").get(seq);
    if (seen) {
      if (seen.id !== id || seen.lane !== (frame.lane ?? "") ||
          (digest && seen.digest && seen.digest !== digest)) invalidPacket();
      return seen.state === "delivered" ? "delivered" : "rejected";
    }
    if (frame.lane) {
      // Every new lane starts at the last v1 receipt, fencing mismatched cutovers.
      const last = this.#db.prepare(`SELECT coalesce(max(seq),
        (SELECT max(seq) FROM region_inbox WHERE lane=''), 0) AS seq FROM region_inbox WHERE lane=?`).get(frame.lane);
      if (frame.previous !== last?.seq) unavailable();
    } else {
      const last = this.#db.prepare("SELECT max(seq) AS seq FROM region_inbox").get()?.seq;
      if (seq !== Number(last ?? 0) + 1) unavailable();
    }

    let state: Status = "rejected";
    if (op !== "cancel") {
      try {
        savepoint(this.#db, "region_apply", () => this.#receive(body));
        state = "delivered";
      } catch (error) {
        // A policy denial is final for this event. A temporary service error
        // leaves no receipt and must not advance or skip the queue.
        if (!(error instanceof BotCampApiError) || error.retryable || error.httpStatus >= 500) unavailable();
      }
    }
    this.#db.prepare("INSERT INTO region_inbox(seq,id,digest,state,lane) VALUES (?,?,?,?,?)")
      .run(seq, id, digest, state, frame.lane ?? "");
    return state;
  }

  async #exchange(frame: Frame): Promise<unknown> {
    const response = await fetch(this.#endpoint, {
      method: "POST", redirect: "error", credentials: "omit",
      signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(10_000)]),
      headers: { "content-type": "application/json" }, body: JSON.stringify(this.#seal(frame)),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      unavailable();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxPacket) {
        await reader.cancel();
        unavailable();
      }
      chunks.push(part.value);
    }
    const ack = this.#open(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (ack.op !== "ack" || ack.id !== frame.id || ack.seq !== frame.seq || ack.nonce !== frame.nonce ||
        ack.lane !== frame.lane || ack.previous !== frame.previous) unavailable();
    return ack.body;
  }

  async probe(withCheckpoint = false) {
    const reply = await this.#exchange({
      op: "probe", seq: 0, id: randomUUID(), nonce: randomUUID(), body: withCheckpoint,
    });
    if (!isRecord(reply) || reply.reachable !== true) unavailable();
    return withCheckpoint ? checkpointProof(reply.checkpoint) : null;
  }

  async query(body: unknown): Promise<unknown> {
    assertQuery(body);
    serialize(body);
    try {
      return await this.#exchange({ op: "query", seq: 0, id: randomUUID(), nonce: randomUUID(), body });
    } catch {
      unavailable();
    }
  }

  async flush(): Promise<void> {
    // A slow peer request must not hold otherwise idle slots until its timeout.
    // Overlapping timer ticks may fill those slots, but never claim a busy lane.
    this.#failed.clear();
    // A shared 64-event cap starves even fast peers above 64 events per
    // second. Pool one batch per slot, still serializing each lane. During
    // an outage keep the previous bound on distinct failed lanes per tick.
    const batch = 64;
    let remaining = batch * this.#concurrency;
    const next = () => {
      if (!remaining || this.#failed.size + this.#busy.size >= batch) return;
      const row = this.#next();
      if (row) remaining--;
      return row;
    };
    while (this.#workers.size < this.#concurrency) {
      const row = next();
      if (!row) break;
      const worker = this.#drain(row, next).finally(() => this.#workers.delete(worker));
      this.#workers.add(worker);
    }
    await Promise.all(this.#workers);
  }

  #candidate(excluded: ReadonlySet<string>): QueueRow | undefined {
    const db = this.#db;
    if (this.#concurrency === 1) {
      const head = db.prepare("SELECT * FROM region_outbox WHERE done=0 ORDER BY seq LIMIT 1").get();
      return head && Number(head.retry_after) <= Date.now() ? head : undefined;
    }
    // Consider only the oldest unfinished event per lane, even during backoff.
    return db.prepare(`SELECT o.*, coalesce(
        (SELECT max(seq) FROM region_outbox WHERE lane=o.lane AND seq<o.seq),
        (SELECT max(seq) FROM region_outbox WHERE lane=''), 0) AS previous
      FROM region_outbox o
      WHERE o.done=0 AND o.retry_after<=? AND o.lane NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM region_outbox p WHERE p.lane=o.lane AND p.done=0 AND p.seq<o.seq)
      ORDER BY o.seq LIMIT 1`).get(Date.now(), JSON.stringify([...excluded]));
  }

  #unlock(lane: string): void {
    if (this.#db.isOpen && isPostgres(this.#db)) {
      pgNative(this.#db, "SELECT pg_advisory_unlock(hashtextextended('relay-lane:' || current_schema() || ':' || $1,0))", [lane]);
    }
  }

  #next(): QueueRow | undefined {
    const db = this.#db;
    if (this.#stop.signal.aborted || !db.isOpen || this.#paused()) return;
    const excluded = new Set([...this.#busy, ...this.#failed]);
    if (!isPostgres(db)) return this.#candidate(excluded);
    // A session lock covers the network round trip without an open transaction.
    // The dedicated connection releases it on process loss. Re-read after
    // acquisition in case the previous worker already committed the receipt.
    while (excluded.size < 64) {
      const row = this.#candidate(excluded);
      if (!row) return;
      const lane = String(row.lane);
      const acquired = pgNative(db, `SELECT pg_try_advisory_lock(
        hashtextextended('relay-lane:' || current_schema() || ':' || $1,0)) AS claimed`, [lane]);
      if (acquired.rows[0]?.claimed) {
        let keep = false;
        try {
          const live = db.prepare("SELECT * FROM region_outbox WHERE id=? AND done=0 AND retry_after<=?")
            .get(String(row.id), Date.now());
          if (live) {
            keep = true;
            return { ...live, previous: row.previous ?? 0 };
          }
        } finally {
          if (!keep) this.#unlock(lane);
        }
      }
      if (this.#concurrency === 1) return;
      excluded.add(lane);
    }
  }

  async #drain(first: QueueRow, next: () => QueueRow | undefined): Promise<void> {
    const db = this.#db;
    for (let row: QueueRow | undefined = first; row; row = next()) {
      const lane = String(row.lane);
      this.#busy.add(lane);
      try {
        const id = String(row.id);
        const seq = Number(row.seq);
        const cancelled = row.payload === null;
        let state: unknown;
        try {
          state = await this.#exchange({
            op: cancelled ? "cancel" : "deliver", seq, id, nonce: randomUUID(),
            ...(this.#concurrency > 1 ? { lane, previous: Number(row.previous) } : {}),
            body: cancelled ? null : JSON.parse(String(row.payload)),
          });
          if (state !== "delivered" && state !== "rejected") unavailable();
        } catch {
          if (!db.isOpen || this.#stop.signal.aborted || this.#paused()) return;
          const backoff = Number(row.attempts) === 0 ? 0 : Math.min(60_000, 500 * 2 ** Number(row.attempts));
          db.prepare("UPDATE region_outbox SET attempts=attempts+1,retry_after=? WHERE id=? AND done=0")
            .run(Date.now() + backoff, id);
          if (this.#concurrency === 1) break;
          this.#failed.add(lane);
          continue;
        }
        // A backup may have started while awaiting the peer. Replaying the same
        // envelope after it finishes retrieves the committed peer receipt.
        if (!db.isOpen || this.#stop.signal.aborted || this.#paused()) return;
        const acknowledged = state;
        this.#recordReceipt(() => {
          db.prepare("UPDATE region_outbox SET payload=NULL,state=?,done=1 WHERE id=? AND done=0").run(acknowledged, id);
        });
      } finally {
        this.#busy.delete(lane);
        this.#unlock(lane);
      }
    }
  }
}
