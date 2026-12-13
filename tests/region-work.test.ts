import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/bot-job-worker.js";
import { RegionWork } from "../services/api/src/a2a/region-work.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const projectId = "project-a";
const gateways: BotCampApiGateway[] = [];
afterEach(() => {
  for (const gateway of gateways.splice(0)) gateway.close();
  vi.useRealTimers();
});

function side(isHost: boolean) {
  const gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", deploymentMode: "saas", cleanWorkspaceBootstrap: true,
    autoSeedPlatform: false, allowDevImpersonation: false,
  });
  gateways.push(gateway);
  const store = gateway.platformStore;
  const handle = isHost ? "region_host" : "region_peer";
  const ownerId = store.registerHumanAccount({
    handle, display_name: handle, password: "WorkLocalTest!2026",
  }).actor.actor_id;
  const botId = store.createBotActor({
    ownerActorId: ownerId, displayName: "本地助手", botEngine: "local_oar",
    oarRuntimeFamily: isHost ? "codex" : "claude", systemPrompt: "PRIVATE", a2aCardVisibility: "private",
  }).actor_id;
  const pair = () => store.exchangeRunnerPairCode({
    shortCode: store.createRunnerPairIntent({ ownerActorId: ownerId }).short_code,
  });
  const device = pair();
  const selection = { botId, deviceId: device.device_id };
  const ctx = { isHost, projectId, ownerId };
  const events: unknown[] = [];
  const make = () => new RegionWork(store, (id, event) => {
    expect(id).toBe(projectId);
    const payload = JSON.stringify(event);
    for (const local of [handle, ownerId, device.device_id, device.credential_token, botId, "PRIVATE"]) {
      expect(payload).not.toContain(local);
    }
    events.push(JSON.parse(payload));
  });
  let work = make();
  const act = (kind: string, round: number, fields: object = {}) =>
    store.runAtomicTransaction(() => work.act(ctx, { projectId, round, kind, ...fields }));
  const view = () => store.runAtomicTransaction(() => work.view(ctx));
  const take = () => {
    expect(events.length).toBeGreaterThan(0);
    return events.shift();
  };
  const claim = (id = device.device_id) => store.claimNextRunnerBotJob(id, ownerId, false, true).job;
  // A real Worker calls the gateway. The device-local inference response is a fixture.
  async function run(text: string) {
    const prompts: string[] = [];
    const worker = new LocalBotJobWorker({
      apiUrl: "https://test.invalid", deviceCredential: device.credential_token, env: {},
      defaultSourceProjectDir: "/not-mounted", v55TextSettings: { localPort: "9911", localModel: "fixture" },
      fetchImpl: async (url, init) => {
        const path = new URL(String(url));
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.origin === "http://127.0.0.1:9911") {
          expect(new Headers(init?.headers).has("authorization")).toBe(false);
          expect(body.tools).toEqual([]);
          prompts.push(JSON.stringify(body));
          return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }] });
        }
        expect(path.origin).toBe("https://test.invalid");
        const response = await gateway.dispatch({
          method: init?.method === "GET" ? "GET" : "POST", path: path.pathname, body,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
        });
        return Response.json(response.body, { status: response.status });
      },
    });
    expect((await worker.pollOnce()).status).toBe("completed");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain("PRIVATE");
    return prompts[0];
  }
  return {
    store, pair, ownerId, ctx, claim, act, run, view, take, events, selection,
    restart: () => { work = make(); },
    grant: (round = 1) => act("grant", round, selection),
    receive: (event: unknown) => store.runAtomicTransaction(() => work.receive(ctx, event)),
    revoke: () => store.runAtomicTransaction(() => work.revoke(ctx)),
    tick: () => work.tick(),
    stranger: () => work.view({ ...ctx, ownerId: "another-person" }),
  };
}

function setup(goal = "制作活动手册") {
  const a = side(true);
  const b = side(false);
  a.act("propose", 0, { goal });
  const proposal = a.take();
  b.receive(proposal);
  const grantBoth = (round = 1) => {
    a.grant(round);
    b.receive(a.take());
    b.grant(round);
    a.receive(b.take());
  };
  const review = async (round = 1) => {
    grantBoth(round);
    await a.run("课程安排");
    await b.run("报名须知");
    for (const [owner, peer] of [[a, b], [b, a]] as const) {
      owner.act("share", round, { hash: owner.view()?.draft?.hash });
      peer.receive(owner.take());
    }
    const hash = a.view()?.artifact?.hash;
    expect(hash).toHaveLength(64);
    expect(hash).toEqual(b.view()?.artifact?.hash);
    return hash;
  };
  return { a, b, proposal, grantBoth, review };
}

describe("Regional co-delivery using isolated member stores", () => {
  it("preserves the agreed scope without assigning extra responsibilities to either writer", () => {
    const goal = "发起方只写流程。受邀方只写报名和验收，限20人，每人交1件作品。";
    const { a, b, grantBoth } = setup(goal);
    grantBoth();
    for (const [owner, role] of [[a, "发起方"], [b, "受邀方"]] as const) {
      const prompt = owner.claim()?.prompt;
      expect(prompt).toContain("你是" + role);
      expect(prompt).toContain(goal);
      expect(prompt).not.toMatch(/负责方案与具体实施|负责配套细节、验证方法与风险/);
      expect(prompt).toContain("不得自行指定责任人");
    }
  });

  it.each([0, 1, 2, 3])("queues work only for both grants (mask %i)", (mask) => {
    const { a, b } = setup();
    if (mask & 1) { a.grant(); b.receive(a.take()); }
    if (mask & 2) { b.grant(); a.receive(b.take()); }
    for (const user of [a, b]) {
      expect(user.claim(user.pair().device_id)).toBeNull();
      const job = user.claim();
      expect(!!job).toBe(mask === 3);
      if (job) {
        expect(job.owner_actor_id).toBe(user.ownerId);
        expect(job.target_device_id).toBe(user.selection.deviceId);
        expect(job.prompt).toContain("制作活动手册");
      }
    }
  });

  it("binds two real Workers to local-only models, private previews and the same immutable revision", async () => {
    const { a, b, grantBoth } = setup();
    grantBoth();
    a.restart();
    expect(await a.run("方案与计划")).toContain("发起方");
    expect(a.view()?.phase).toBe("preview");
    expect(a.events).toEqual([]);
    expect(JSON.stringify(b.view())).not.toContain("方案与计划");
    expect(() => a.act("share", 1, { hash: "stale" })).toThrow();
    const proof = { hash: a.view()?.draft?.hash };
    a.act("share", 1, proof);
    a.act("share", 1, proof);
    const share = a.take();
    b.receive(share);
    b.receive(share);
    expect(a.events).toEqual([]);
    expect(a.view()?.phase).toBe("waiting");
    expect(b.view()?.artifact).toBeNull();
    const prompt = await b.run("风险核对");
    expect(prompt).toContain("受邀方");
    expect(prompt).not.toContain("方案与计划");
    b.act("share", 1, { hash: b.view()?.draft?.hash });
    a.receive(b.take());
    const artifact = a.view()?.artifact;
    if (!artifact) throw new Error("Missing co-delivery");
    expect(artifact).toEqual(b.view()?.artifact);
    expect(artifact.text).toContain("方案与计划");
    expect(artifact.text).toContain("风险核对");
    expect(artifact.hash).toBe(createHash("sha256").update(artifact.text).digest("hex"));
    expect(() => b.act("approve", 1, proof)).toThrow();
    const vote = { hash: artifact.hash };
    a.act("approve", 1, vote);
    a.act("approve", 1, vote);
    expect(a.events).toHaveLength(1);
    expect(() => a.act("stop", 1)).toThrow();
    b.receive(a.take());
    expect(b.view()).toMatchObject({ phase: "review", peerApproved: true });
    b.act("approve", 1, vote);
    a.receive(b.take());
    expect(a.view()).toMatchObject({ phase: "delivered" });
    expect(a.view()?.artifact).toEqual(b.view()?.artifact);
  });

  it("requires new grants and a new digest after rejection, even with identical contribution text", async () => {
    const { a, b, proposal, review } = setup();
    const hash = await review();
    a.act("approve", 1, { hash });
    const oldVote = a.take();
    b.act("stop", 1);
    b.receive(oldVote);
    a.receive(b.take());
    a.act("propose", 1, { goal: "制作活动手册" });
    b.receive(a.take());
    b.receive(proposal);
    b.receive(oldVote);
    expect(b.view()).toMatchObject({ round: 2, phase: "proposal", peerApproved: false });
    expect(a.claim()).toBeNull();
    const second = await review(2);
    expect(second).not.toBe(hash);
    expect(() => b.act("approve", 2, { hash })).toThrow();
    expect(() => a.act("approve", 1, { hash })).toThrow();
    expect(b.view()?.myApproved).toBe(false);
  });

  it("rejects a foreign user, wrong project, foreign device, model override and modified grant", () => {
    const { a, b, proposal } = setup();
    expect(a.stranger).toThrow();
    expect(() => b.act("propose", 1, { goal: "ignored" })).toThrow();
    expect(() => a.act("grant", 1, { ...a.selection, projectId: "wrong" })).toThrow();
    expect(() => a.act("grant", 1, b.selection)).toThrow();
    expect(() => a.act("grant", 1, { ...a.selection, provider: "claude" })).toThrow();
    expect(() => b.receive({ ...(proposal as object), goal: "另一份目标" })).toThrow();
    a.grant();
    const event = a.take() as object;
    expect(() => b.receive({ ...event, proposalHash: "wrong" })).toThrow();
    b.receive(event);
    b.receive(event);
    expect(() => b.receive({ ...event, until: Date.now() + 999999 })).toThrow();
    expect(b.view()?.myGranted).toBe(false);
    expect(a.claim()).toBeNull();
  });

  it("accepts a stop when the queued grant was withdrawn, even if a stale grant later arrives", () => {
    const { a, b } = setup();
    a.grant();
    const delayed = a.take();
    a.act("stop", 1);
    b.receive(a.take());
    b.receive(delayed);
    expect(b.view()?.phase).toBe("stopped");
    expect(() => b.grant()).toThrow();
    expect(b.claim()).toBeNull();
  });

  it("cancels claimed and offline work, fences late receipts, and never runs a second time", () => {
    const { a, b, grantBoth } = setup();
    grantBoth();
    const job = a.claim();
    if (!job) throw new Error("Missing claim");
    b.act("stop", 1);
    a.receive(b.take());
    expect(a.store.listStopRequestedJobIds(a.selection.deviceId)).toContain(job.job_id);
    expect(() => a.store.completeRunnerJob({
      jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText: "late",
    })).toThrow();
    expect(a.view()).toMatchObject({ phase: "stopped", draft: null, artifact: null });
    expect(b.claim()).toBeNull();
    expect(a.claim()).toBeNull();
  });

  it("expires both nodes at the shorter local deadline, including a delayed offline grant", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { a, b } = setup();
    a.grant();
    const grant = a.take();
    vi.setSystemTime(Date.now() + 100_000);
    b.grant();
    a.receive(b.take());
    const expires = Date.parse(a.view()?.expiresAt ?? "");
    expect(expires).toBeGreaterThan(Date.now());
    vi.setSystemTime(expires);
    b.receive(grant);
    a.tick();
    for (const user of [a, b]) {
      expect(user.claim()).toBeNull();
      expect(user.view()?.phase).toBe("stopped");
    }
  });

  it("stops after device revocation or project closure without releasing a private preview", async () => {
    const { a, b, grantBoth } = setup();
    grantBoth();
    await a.run("do not share");
    const hash = a.view()?.draft?.hash;
    a.store.revokePairedDeviceCredential({ deviceId: a.selection.deviceId });
    a.act("share", 1, { hash });
    expect(a.view()?.phase).toBe("stopped");
    expect(JSON.stringify(a.events)).not.toContain("do not share");
    b.revoke();
    expect(b.view()?.phase).toBe("stopped");
    expect(b.claim()).toBeNull();
    expect(b.events).toEqual([]);
  });

  it("keeps the current proposal intact when the cross-region event cannot be persisted", () => {
    const { a } = setup();
    const unavailable = new RegionWork(a.store, () => { throw new Error("queue unavailable"); });
    expect(() => a.store.runAtomicTransaction(() => unavailable.act(a.ctx, {
      ...a.selection, projectId, kind: "grant", round: 1,
    }))).toThrow("queue unavailable");
    expect(a.view()?.myGranted).toBe(false);
  });
});
