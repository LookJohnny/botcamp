import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";

export interface RelayConfig {
  readonly region: "cn" | "us";
  readonly peerUrl: string;
  /** A single randomly generated 256-bit key for this pair, in hex. Never persisted. */
  readonly secret: string;
}

type Region = RelayConfig["region"];
type Status = "pending" | "delivered" | "rejected";
type Operation = "deliver" | "cancel" | "query" | "ack";
interface Frame {
  readonly op: Operation;
  readonly id: string;
  readonly seq: number;
  readonly nonce: string;
  readonly body: unknown;
}

const route = "/v1/regions/exchange";
const maxBody = 4 * 1024 * 1024;
const maxPacket = 6 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/i;
const isRecord = (data: unknown): data is Record<string, unknown> =>
  typeof data === "object" && data !== null && !Array.isArray(data);

function badConfig(): never {
  throw new Error("Incomplete or invalid BotCamp region configuration. Check the region, peer origin and key file.");
}

function validate(config: RelayConfig): string {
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
  const { BOTCAMP_REGION: region, BOTCAMP_PEER_URL: peerUrl, BOTCAMP_RELAY_SECRET_FILE: file } = env;
  if (region === undefined && peerUrl === undefined && file === undefined) return;
  if ((region !== "cn" && region !== "us") || !peerUrl || !file) badConfig();
  let secret: string;
  try {
    secret = readFileSync(file, "utf8").trim();
  } catch {
    badConfig();
  }
  const config: RelayConfig = { region, peerUrl, secret };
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
  if (!config || !lock || lock.region !== config.region || lock.peer_origin !== peer) {
    throw new Error("BotCamp region mismatch. Check the local database, region and peer origin before starting.");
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

/** Exactly one peer per database and one writer for the outbound stream. A
 * committed receipt, never a socket write or HTTP 200, completes an event. */
export class RegionRelay {
  readonly region: Region;
  readonly peer: Region;
  readonly #db: DatabaseSync;
  readonly #endpoint: string;
  readonly #key: Buffer;
  readonly #receive: (body: unknown) => unknown;
  readonly #stop = new AbortController();
  #flight: Promise<void> | undefined;

  constructor(db: DatabaseSync, config: RelayConfig, receive: (body: unknown) => unknown) {
    assertRegionLock(db, config);
    this.region = config.region;
    this.peer = this.region === "cn" ? "us" : "cn";
    this.#endpoint = validate(config) + route;
    this.#key = Buffer.from(config.secret, "hex");
    this.#db = db;
    this.#receive = receive;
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
  }

  enqueue(body: unknown): string {
    const id = randomUUID();
    this.#db.prepare("INSERT INTO region_outbox(id,payload) VALUES (?,?)").run(id, serialize(body));
    return id;
  }

  status(id: string): Status {
    const state = this.#db.prepare("SELECT state FROM region_outbox WHERE id=?").get(id)?.state;
    return state === "pending" || state === "delivered" ? state : "rejected";
  }

  // Keep a content-free cancellation in sequence. If a request already committed
  // but its response was lost, the peer returns the original receipt.
  cancel(id: string): void {
    this.#db.prepare(`UPDATE region_outbox SET payload=NULL, state='rejected', retry_after=0
      WHERE id=? AND state='pending'`).run(id);
  }

  close(): void {
    this.#stop.abort();
  }

  #mac(message: string): Buffer {
    return createHmac("sha256", this.#key).update("botcamp.regions.v1\n").update(message).digest();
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
        !["deliver", "cancel", "query", "ack"].includes(String(decoded.op)) ||
        typeof decoded.op !== "string") invalidPacket();
    return { op: decoded.op as Operation, id: decoded.id, seq: decoded.seq, nonce: decoded.nonce, body: decoded.body };
  }

  handle(packet: unknown): unknown {
    const frame = this.#open(packet);
    if (frame.op === "ack" || (frame.op === "query") !== (frame.seq === 0)) invalidPacket();
    let body: unknown;
    if (frame.op === "query") {
      assertQuery(frame.body);
      body = savepoint(this.#db, "region_apply", () => this.#receive(frame.body));
      serialize(body);
    } else {
      body = savepoint(this.#db, "region_frame", () => this.#apply(frame));
    }
    return this.#seal({ ...frame, op: "ack", body });
  }

  #apply(frame: Frame): Status {
    const { seq, id, op, body } = frame;
    const digest = op === "cancel" ? null : createHash("sha256").update(serialize(body)).digest("hex");
    const seen = this.#db.prepare("SELECT * FROM region_inbox WHERE seq=?").get(seq);
    if (seen) {
      if (seen.id !== id || (digest && seen.digest && seen.digest !== digest)) invalidPacket();
      return seen.state === "delivered" ? "delivered" : "rejected";
    }
    const last = this.#db.prepare("SELECT max(seq) AS seq FROM region_inbox").get()?.seq;
    if (seq !== Number(last ?? 0) + 1) unavailable();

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
    this.#db.prepare("INSERT INTO region_inbox(seq,id,digest,state) VALUES (?,?,?,?)")
      .run(seq, id, digest, state);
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
    if (ack.op !== "ack" || ack.id !== frame.id || ack.seq !== frame.seq || ack.nonce !== frame.nonce) unavailable();
    return ack.body;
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

  flush(): Promise<void> {
    this.#flight ??= this.#drain().finally(() => { this.#flight = undefined; });
    return this.#flight;
  }

  async #drain(): Promise<void> {
    const db = this.#db;
    for (let n = 0; n < 64 && !this.#stop.signal.aborted && db.isOpen; n++) {
      const row = db.prepare("SELECT * FROM region_outbox WHERE done=0 ORDER BY seq LIMIT 1").get();
      if (!row || Number(row.retry_after) > Date.now()) break;
      const id = String(row.id);
      const seq = Number(row.seq);
      const cancelled = row.payload === null;
      let state: unknown;
      try {
        state = await this.#exchange({
          op: cancelled ? "cancel" : "deliver", seq, id, nonce: randomUUID(),
          body: cancelled ? null : JSON.parse(String(row.payload)),
        });
        if (state !== "delivered" && state !== "rejected") unavailable();
      } catch {
        if (!db.isOpen || this.#stop.signal.aborted) return;
        const backoff = Number(row.attempts) === 0 ? 0 : Math.min(60_000, 500 * 2 ** Number(row.attempts));
        db.prepare("UPDATE region_outbox SET attempts=attempts+1,retry_after=? WHERE id=? AND done=0")
          .run(Date.now() + backoff, id);
        break;
      }
      if (!db.isOpen || this.#stop.signal.aborted) return;
      db.prepare("UPDATE region_outbox SET payload=NULL,state=?,done=1 WHERE id=? AND done=0").run(state, id);
    }
  }
}
