import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  assertRegionLock, RegionRelay, relayConfigFromEnv, type RelayConfig,
} from "../services/api/src/a2a/region-relay.js";

const roots: string[] = [];
const databases: DatabaseSync[] = [];
const servers: Server[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "region-relay-"));
  roots.push(dir);
  return dir;
}
function open(file = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(file);
  databases.push(db);
  return db;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    if (server.listening) {
      server.close();
      await once(server, "close");
    }
  }
  for (const db of databases.splice(0)) if (db.isOpen) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function settings(): { cn: RelayConfig; us: RelayConfig } {
  const secret = randomBytes(32).toString("hex");
  return {
    cn: { region: "cn", peerUrl: "https://us.invalid", secret },
    us: { region: "us", peerUrl: "https://cn.invalid", secret },
  };
}

async function listen(handler: (body: unknown) => unknown): Promise<string> {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/regions/exchange") {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += String(chunk);
    try {
      const answer = handler(JSON.parse(raw));
      if (answer === undefined) res.destroy(); // peer committed, response lost
      else res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
    } catch {
      res.writeHead(503).end();
    }
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing loopback listener");
  return "http://127.0.0.1:" + String(addr.port);
}

describe("regional relay durability", () => {
  it("uses two actual HTTP origins, survives a lost receipt and both database restarts in FIFO order", async () => {
    const dir = scratch();
    const local = join(dir, "cn.sqlite");
    const remote = join(dir, "us.sqlite");
    const { cn, us } = settings();
    let loseFirst = true;
    let a: RegionRelay, b: RegionRelay;
    const cnUrl = await listen(body => a.handle(body));
    const usUrl = await listen(body => {
      const reply = b.handle(body);
      if (!loseFirst) return reply;
      loseFirst = false;
      return undefined;
    });
    const received: unknown[] = [];
    function start(home: DatabaseSync, peer: DatabaseSync) {
      a = new RegionRelay(home, { ...cn, peerUrl: usUrl }, body => received.push(body));
      b = new RegionRelay(peer, { ...us, peerUrl: cnUrl }, body => received.push(body));
      return { a, b };
    }
    const db1 = open(local), db2 = open(remote);
    const first = start(db1, db2);
    const one = first.a.enqueue({ text: "first" });
    const two = first.a.enqueue({ text: "second" });
    await Promise.all([first.a.flush(), first.a.flush()]);
    expect(received).toEqual([{ text: "first" }]);
    expect(first.a.status(one)).toBe("pending");
    first.a.close();
    first.b.close();
    db1.close();
    db2.close();
    const newHome = open(local);
    const restarted = start(newHome, open(remote));
    await restarted.a.flush();
    expect(restarted.a.status(one)).toBe("delivered");
    expect(restarted.a.status(two)).toBe("delivered");
    restarted.b.enqueue({ text: "reply" });
    await restarted.b.flush();
    expect(received).toEqual([{ text: "first" }, { text: "second" }, { text: "reply" }]);
    expect(newHome.prepare("SELECT count(*) AS n FROM region_outbox WHERE payload IS NOT NULL").get()?.n).toBe(0);
  });

  it("rolls back partial receiver changes, skips permanent rejections and retries temporary ones", async () => {
    const { cn, us } = settings();
    const db = open();
    db.exec("CREATE TABLE applied (body TEXT)");
    let offline = true;
    const b = new RegionRelay(db, us, body => {
      db.prepare("INSERT INTO applied VALUES (?)").run(String(body));
      // Exercise the same package’s typed 403 as production callbacks.
      if (body === "denied") b.handle(null);
      if (offline) throw new Error("Temporarily unavailable");
    });
    const url = await listen(body => b.handle(body));
    const a = new RegionRelay(open(), { ...cn, peerUrl: url }, () => null);
    const declined = a.enqueue("denied");
    const retry = a.enqueue("retry");
    const cancelled = a.enqueue("withdrawn while offline");
    const last = a.enqueue("last");
    await a.flush();
    expect(a.status(declined)).toBe("rejected");
    expect(a.status(retry)).toBe("pending");
    expect(db.prepare("SELECT body FROM applied").all()).toEqual([]);
    a.cancel(cancelled);
    offline = false;
    await a.flush();
    expect(a.status(cancelled)).toBe("rejected");
    expect(a.status(last)).toBe("delivered");
    expect(db.prepare("SELECT body FROM applied ORDER BY rowid").all()).toEqual([{ body: "retry" }, { body: "last" }]);
  });

  it("stores queue entries in the local business transaction and enforces the byte limit", () => {
    const db = open();
    const { cn } = settings();
    const a = new RegionRelay(db, cn, () => null);
    db.exec("BEGIN");
    a.enqueue({ text: "rollback" });
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT count(*) AS n FROM region_outbox").get()?.n).toBe(0);
    expect(() => a.enqueue("x".repeat(4 * 1024 * 1024 - 2))).not.toThrow();
    expect(() => a.enqueue("x".repeat(4 * 1024 * 1024 - 1))).toThrow(/oversized regional message/);
  });

  it("requires a confirmed receipt for this request and does not save live search terms", async () => {
    const { cn, us } = settings();
    const db = open(), peer = open();
    const events: unknown[] = [];
    const b = new RegionRelay(peer, us, body => {
      events.push(body);
      return { cards: ["公开"] };
    });
    let stale: unknown;
    let mismatch = false;
    const url = await listen(packet => {
      if (mismatch) return stale;
      stale = b.handle(packet);
      return stale;
    });
    const a = new RegionRelay(db, { ...cn, peerUrl: url }, () => null);
    const search = { type: "search", query: "公开" };
    expect(await a.query(search)).toEqual({ cards: ["公开"] });
    await expect(a.query({ ...search, extra: "omitted" })).rejects.toMatchObject({ httpStatus: 403, code: "FORBIDDEN_EXTERNAL_COLLABORATION" });
    expect(events).toEqual([search]);
    expect(db.prepare("SELECT * FROM region_outbox").all()).toEqual([]);
    expect(peer.prepare("SELECT * FROM region_inbox").all()).toEqual([]);
    mismatch = true;
    const msg = a.enqueue("commit only once");
    await a.flush();
    expect(a.status(msg)).toBe("pending");
    mismatch = false;
    await a.flush();
    expect(a.status(msg)).toBe("delivered");
    expect(events).toEqual([search, "commit only once"]);
  });

  it("keeps queued data local until the intended peer confirms, even after a configuration mismatch", async () => {
    const { cn, us } = settings();
    const apply = vi.fn();
    const b = new RegionRelay(open(), { ...us, secret: randomBytes(32).toString("hex") }, apply);
    const url = await listen(body => b.handle(body));
    const a = new RegionRelay(open(), { ...cn, peerUrl: url }, () => null);
    const id = a.enqueue("retry");
    await a.flush();
    expect(apply).not.toHaveBeenCalled();
    expect(a.status(id)).toBe("pending");
  });
});

describe("regional configuration", () => {
  it("requires complete, origin-only settings and keeps the key out of the regional database", () => {
    expect(relayConfigFromEnv({})).toBeUndefined();
    expect(() => relayConfigFromEnv({ BOTCAMP_REGION: "cn" })).toThrow();
    const { cn } = settings();
    const path = join(scratch(), "key");
    writeFileSync(path, cn.secret + "\n", { mode: 0o600 });
    const env = { BOTCAMP_REGION: "cn", BOTCAMP_RELAY_SECRET_FILE: path, BOTCAMP_PEER_URL: cn.peerUrl };
    expect(relayConfigFromEnv(env)).toEqual(cn);
    const task = { BOTCAMP_REGION: "cn", BOTCAMP_PEER_URL: cn.peerUrl, BOTCAMP_RELAY_SECRET: cn.secret };
    expect(relayConfigFromEnv(task)).toEqual(cn);
    expect(() => relayConfigFromEnv({ ...task, BOTCAMP_RELAY_SECRET: "" })).toThrow();
    expect(() => relayConfigFromEnv({ ...env, ...task })).toThrow();
    expect(() => relayConfigFromEnv({ BOTCAMP_RELAY_SECRET: cn.secret })).toThrow();
    expect(relayConfigFromEnv({ ...env, BOTCAMP_RELAY_CONCURRENCY: "4" })).toEqual({ ...cn, concurrency: 4 });
    for (const value of ["", "-1", "0", "2.5", "17", "four"]) {
      expect(() => relayConfigFromEnv({ ...env, BOTCAMP_RELAY_CONCURRENCY: value })).toThrow(/CONCURRENCY/);
    }
    const db = open();
    for (const peerUrl of ["http://other.invalid", "https://us.invalid/route", "https://us.invalid/?a=1", ""]) {
      expect(() => assertRegionLock(db, { ...cn, peerUrl })).toThrow();
    }
    assertRegionLock(db);
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='region_home'").get()).toBeUndefined();
    assertRegionLock(db, cn);
    expect(db.prepare("SELECT * FROM region_home").get()).toEqual({
      singleton: 1, region: "cn", peer_origin: cn.peerUrl,
    });
  });

  it("never converts existing accounts into a regional installation on first startup", () => {
    const legacy = open();
    legacy.exec("CREATE TABLE platform_actors (actor_id TEXT); INSERT INTO platform_actors VALUES ('existing')");
    expect(() => assertRegionLock(legacy, settings().us)).toThrow(/require migration/);
    expect(legacy.prepare("SELECT 1 FROM sqlite_master WHERE name='region_home'").get()).toBeUndefined();
    expect(legacy.prepare("SELECT actor_id FROM platform_actors").all()).toEqual([{ actor_id: "existing" }]);
    expect(() => assertRegionLock(legacy)).not.toThrow();
  });

  it("refuses a restored snapshot in standalone mode, another region or another peer origin", () => {
    const root = scratch();
    const { cn, us } = settings();
    const original = open(join(root, "cn.sqlite"));
    assertRegionLock(original, cn);
    const backup = join(root, "snapshot.sqlite");
    original.prepare("VACUUM INTO ?").run(backup);
    const restored = open(backup);
    expect(() => assertRegionLock(restored)).toThrow(/region mismatch/);
    expect(() => assertRegionLock(restored, us)).toThrow(/region mismatch/);
    expect(() => assertRegionLock(restored, { ...cn, peerUrl: "https://us2.invalid" })).toThrow(/region mismatch/);
    expect(() => assertRegionLock(restored, { ...cn, secret: settings().cn.secret })).not.toThrow();
  });

  it("scopes Compose storage, logs and relay material to the matching host", () => {
    const source = readFileSync(join(import.meta.dirname, "../deploy/docker-compose.region.yml"), "utf8");
    const stack = parse(source);
    expect(stack.name).toContain("BOTCAMP_REGION");
    expect(stack.volumes.local_data.name).toContain("BOTCAMP_REGION");
    expect(stack.services.api.secrets).toEqual(["region_key"]);
    expect(stack.services.api.environment.BOTCAMP_PLATFORM_DB_PATH).toBe("/app/.botcamp-data/platform.sqlite");
    expect(stack.services.api.environment.BOTCAMP_DISABLE_DEMO_SEED).toBe("true");
    expect(stack.services.api.ports).toBeUndefined();
    expect(stack.services.worker.secrets).toBeUndefined();
    expect(stack.services.caddy.secrets).toBeUndefined();
    for (const service of Object.values(stack.services)) expect(service).toMatchObject({ logging: { driver: "local" } });
  });
});
