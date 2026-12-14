import { randomBytes, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { RegionHome } from "../packages/contracts/src/region.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { RegionService } from "../services/api/src/a2a/region.js";
import { openPostgres, pgNative } from "../services/api/src/storage/postgres.js";

const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function replica() {
  const worker = fork(new URL("pg-schema-region-worker.ts", import.meta.url), [], {
    execArgv: [], env: { BOTCAMP_TEST_POSTGRES_URL: url, NODE_ENV: "test" },
  });
  function run<T>(action: object): Promise<T> {
    return new Promise((resolve, reject) => {
      const done = () => {
        worker.off("exit", exited);
        worker.off("message", reply);
      };
      const exited = () => { done(); reject(new Error("Worker exited")); };
      const reply = (m: { ok: boolean; value: T; message: string }) => {
        done();
        if (m.ok) resolve(m.value);
        else reject(new Error(m.message));
      };
      worker.once("exit", exited);
      worker.once("message", reply);
      worker.send(action);
    });
  }
  const kill = async () => {
    if (worker.exitCode !== null || worker.signalCode !== null) return;
    const exit = once(worker, "exit");
    worker.kill("SIGKILL");
    await exit;
  };
  cleanup.push(kill);
  return { run, kill };
}

async function endpoint() {
  let gateway: BotCampApiGateway | undefined;
  let handler: ReturnType<BotCampApiGateway["createNodeHttpServer"]>;
  let requests = 0, latency = 0;
  let entered: (() => void) | undefined;
  const server = createServer((req, res) => {
    requests++;
    entered?.();
    entered = undefined;
    setTimeout(() => { if (!res.destroyed) handler.emit("request", req, res); }, latency);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local listener");
  const schema = "bc_relay_" + randomUUID().replaceAll("-", "");
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    gateway?.close();
    if (gateway) {
      const admin = openPostgres({ url: String(url), schema, createSchema: false, bootstrap: false });
      try { pgNative(admin, "DROP SCHEMA " + schema + " CASCADE"); } finally { admin.close(); }
    }
  });
  return {
    origin: "http://127.0.0.1:" + address.port, schema,
    hold(ms: number) {
      latency = ms;
      return new Promise<void>(resolve => { entered = resolve; });
    },
    count: () => requests,
    start(region: "cn" | "us", peerUrl: string, secret: string, concurrency: number) {
      const regionConfig = { region, peerUrl, secret, admission: "open", concurrency };
      gateway = new BotCampApiGateway({
        postgres: { url: String(url), schema, createSchema: "exclusive" },
        deploymentMode: "saas", autoSeedPlatform: false, allowDevImpersonation: false,
        cleanWorkspaceBootstrap: true, regionConfig,
      });
      handler = gateway.createNodeHttpServer();
      const service = gateway.regions;
      if (!service) throw new Error("Regional service missing");
      const store = gateway.platformStore;
      const { actor } = store.registerHumanAccount({
        handle: "host_" + region, display_name: "Regional owner", home_region: region, password: randomUUID() + "Az!",
      });
      const owner = actor.actor_id;
      const bot = store.createBotActor({
        ownerActorId: owner, displayName: "Writer", botEngine: "local_oar", oarRuntimeFamily: "codex",
        systemPrompt: "Private local information", a2aCardVisibility: "private",
      });
      const device = store.exchangeRunnerPairCode({
        shortCode: store.createRunnerPairIntent({ ownerActorId: owner }).short_code,
      }).device_id;
      store.v55Execution.notePoll(device);
      return {
        config: regionConfig, store, service, owner, device, target: { botId: bot.actor_id, deviceId: device },
        request: (action?: object) => service.request(owner, action),
        claim: () => store.claimNextRunnerBotJob(device, owner, false, true).job,
        pump: () => service.pump(),
      };
    },
  };
}
type Lease = { job_id: string; lease_epoch: number };
it.runIf(url).each([1, 4])("orders signed events across PostgreSQL processes with concurrency %i", async concurrency => {
  // Disable only the one-second interval. Every test calls the same real pump.
  vi.spyOn(RegionService.prototype, "start").mockImplementation(() => {});
  const cn = await endpoint(), us = await endpoint();
  const secret = randomBytes(32).toString("hex");
  const a = cn.start("cn", us.origin, secret, concurrency);
  const b = us.start("us", cn.origin, secret, concurrency);
  const other = replica();
  const pid = await other.run<number>({ kind: "open", schema: cn.schema, config: a.config });
  expect(pid).not.toBe(process.pid);
  const publish = (consentTo: string) => ({ kind: "publish", alias: "writer", summary: "Design", consentTo });
  await a.request(publish("us"));
  const peerId = (await b.request(publish("cn"))).globalId;
  const invite = { kind: "invite", title: "Shared launch", requestId: "new", peerId, consentTo: "us" };
  expect(() => a.store.runAtomicTransaction(() => {
    a.service.relay.enqueue({ type: "discard" });
    throw new Error("intentional rollback");
  })).toThrow("intentional rollback");
  const at = Date.now() + 100;
  const duplicate = other.run<RegionHome>({ kind: "request", owner: a.owner, action: invite, at });
  await delay(Math.max(0, at - Date.now()));
  const room = (await a.request(invite)).projects[0];
  if (!room) throw new Error("Missing local project");
  const projectId = room.id;
  expect((await duplicate).projects.map(project => project.id)).toEqual([projectId]);
  const db = a.store.getDatabaseHandle();
  expect(pgNative(db, `SELECT indexname FROM pg_indexes WHERE schemaname=current_schema()
    AND tablename='region_messages' AND indexname IN ('region_message_cursor','region_message_page')
    ORDER BY indexname`).rows).toEqual([{ indexname: "region_message_cursor" }, { indexname: "region_message_page" }]);
  expect(db.prepare("SELECT seq FROM region_outbox").all()).toEqual([{ seq: 1 }]);

  const firstRequest = us.hold(100);
  const pumping = other.run({ kind: "pump" });
  await Promise.race([firstRequest, pumping.then(() => { throw new Error("Sender did not contact peer"); })]);
  await a.pump();
  await pumping;
  expect(us.count()).toBe(1);
  expect(a.service.relay.backlog().pending).toBe(0);
  expect((await b.request()).projects.map(p => p.id)).toEqual([projectId]);
  await b.request({ kind: "join", projectId, consentTo: "cn" });
  await b.pump();
  const initial = await a.service.sync(a.owner);
  const action = { kind: "message", projectId, text: "One event", requestId: "m1", consentTo: "us" };
  await other.run({ kind: "request", owner: a.owner, action });
  const changed = await a.service.sync(a.owner, initial.cursor);
  expect(changed).toMatchObject({ mode: "delta", projects: [{ messages: [{ text: "One event" }] }] });
  await a.pump();
  expect((await b.request()).projects[0]?.messages).toHaveLength(1);
  expect(pgNative(db, `SELECT locktype FROM pg_locks WHERE pid=pg_backend_pid()
    AND locktype='advisory'`).rows).toEqual([]);

  const host = { projectId, round: 1, consentTo: "us" }, guest = { projectId, round: 1, consentTo: "cn" };
  await a.request({ ...host, kind: "propose", round: 0, goal: "Draft the launch plan" });
  await a.pump();
  await b.request({ ...guest, kind: "grant", ...b.target });
  await b.pump();
  await a.request({ ...host, kind: "grant", ...a.target });
  await a.pump();
  const start = Date.now() + 100;
  const rival = other.run<Lease | null>({ kind: "claim", device: a.device, owner: a.owner, at: start });
  await delay(Math.max(0, start - Date.now()));
  const leases = [a.claim(), await rival].filter(Boolean);
  expect(leases).toHaveLength(1);
  const lease = leases[0], remote = b.claim();
  if (!lease || !remote) throw new Error("Expected one lease per site");
  const submit = (epoch: number) => a.store.completeRunnerJob({ jobId: lease.job_id, leaseEpoch: epoch, assistantText: "Design" });
  expect(() => submit(lease.lease_epoch - 1)).toThrow();
  submit(lease.lease_epoch);
  b.store.completeRunnerJob({ jobId: remote.job_id, leaseEpoch: remote.lease_epoch, assistantText: "Artwork" });
  const mine = (await a.request()).projects[0]?.work;
  const theirs = (await b.request()).projects[0]?.work;
  expect(mine?.phase).toBe("preview");
  expect(theirs?.phase).toBe("preview");
  await a.request({ ...host, kind: "share", hash: mine?.draft?.hash });
  await b.request({ ...guest, kind: "share", hash: theirs?.draft?.hash });
  await a.pump();
  await b.pump();
  const artifact = (await a.request()).projects[0]?.work?.artifact;
  expect(artifact?.hash).toBeTruthy();
  expect((await b.request()).projects[0]?.work?.artifact).toEqual(artifact);
  await a.request({ ...host, kind: "approve", hash: artifact?.hash });
  await b.request({ ...guest, kind: "approve", hash: artifact?.hash });
  await a.pump();
  await b.pump();
  for (const site of [a, b]) expect((await site.request()).projects[0]?.work?.phase).toBe("delivered");

  // Lose a process while the HTTP call is in flight. No manual unlock is
  // necessary. The survivor must drain the same row, never a duplicate message.
  await a.request({ ...action, text: "Final receipt", requestId: "m2" });
  const inFlight = us.hold(180);
  const failedPump = other.run({ kind: "pump" }).catch(() => null);
  await inFlight;
  await other.kill();
  await failedPump;
  await a.pump();
  expect(a.service.relay.backlog().pending).toBe(0);
  expect((await b.request()).projects[0]?.messages.map(m => m.text)).toEqual(["One event", "Final receipt"]);

  if (concurrency > 1) {
    const rivalPump = replica();
    await rivalPump.run({ kind: "open", schema: cn.schema, config: a.config });
    const texts = ["a", "b", "c", "d", "e"];
    for (const text of texts) await a.request({ ...action, text, requestId: "batch-" + text });
    const before = us.count();
    const entering = us.hold(160);
    const draining = a.pump();
    await Promise.race([entering, draining.then(() => { throw Error("No delivery"); })]);
    await rivalPump.run({ kind: "pump" });
    await draining;
    expect(us.count() - before).toBe(1);
    expect(a.service.relay.backlog().pending).toBe(0);
    expect((await b.request()).projects[0]?.messages.map(m => m.text)).toEqual(["One event", "Final receipt", ...texts]);
    expect(pgNative(db, `SELECT locktype FROM pg_locks WHERE pid=pg_backend_pid()
      AND locktype='advisory'`).rows).toEqual([]);
  }
}, 60_000);
