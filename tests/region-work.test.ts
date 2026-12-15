import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/bot-job-worker.js";
import goals from "../docs/qa/v56-model-goals.json" with { type: "json" };
import { RegionWork, regionDraftPrompt } from "../services/api/src/a2a/region-work.js";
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
    if (!prompts[0]) throw new Error("Missing device-local model request");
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

// Reconstructed from the V56 acceptance report. Neither the original prompts
// nor the exact model outputs were archived.
const reconstructedGoal = goals["Q1-A"];
const agenda = "流程共90分钟。签到10分钟，制作60分钟，展示20分钟。";
const rules = "报名请现场登记，限20人。验收要求为每人交1件作品。";

describe("Regional co-delivery using isolated member stores", () => {
  it("preserves the agreed scope without assigning extra responsibilities to either writer", () => {
    const { a, b, grantBoth } = setup(reconstructedGoal);
    grantBoth();
    for (const [owner, role] of [[a, "发起方"], [b, "受邀方"]] as const) {
      const prompt = owner.claim()?.prompt;
      expect(prompt).toContain("你是" + role);
      expect(prompt).toContain(reconstructedGoal);
      expect(prompt).toContain("现场登记，限20人，每人交1件作品");
      expect(prompt).toContain("主体、动作、数字、单位和限定条件");
      expect(prompt).toContain("不得把限定条件移到其他动作或主体");
      expect(prompt).toContain("未定的事项保持未定");
      expect(prompt).not.toMatch(/负责方案与具体实施|负责配套细节、验证方法与风险/);
      expect(prompt).toContain("不得自行指定责任人");
    }
  });

  it("emphasizes only an unambiguous assignment, preserving the entire original goal", () => {
    const goal = "受邀方只写开场白，时长未定。发起方写嘉宾介绍。";
    expect(regionDraftPrompt(goal, true)).toContain(JSON.stringify({ 本方分工原文: "嘉宾介绍" }));
    expect(regionDraftPrompt(goal, false)).toContain(JSON.stringify({ 本方分工原文: "开场白，时长未定" }));
    for (const other of [
      goal + "双方不超过一百字。", "发起方写正文。发起方写序言。",
      "发起方写正文，受邀方写序言。受邀方写结尾。", "一起创作。",
    ]) {
      const prompt = regionDraftPrompt(other, false);
      expect(prompt).toContain(JSON.stringify({ 目标: other }));
      expect(prompt).not.toContain("本方分工原文");
    }
  });

  it("keeps supplied rules distinct from an open request for original content", () => {
    const goal = "受邀方只写出借规则，限借2册，归还期限未定。发起方创作一则书展邀请。";
    const { a, b, grantBoth } = setup(goal);
    grantBoth();
    for (const [owner, role] of [[a, "发起方"], [b, "受邀方"]] as const) {
      const prompt = owner.claim()?.prompt;
      expect(prompt).toContain(JSON.stringify({ 目标: goal }));
      expect(prompt).toContain("忠实摘录");
      expect(prompt).toContain("不要扩写、重复或推导新规则");
      expect(prompt).toContain("在本方分工内起草");
      expect(prompt).toContain(`给出${role}的正文`);
      expect(prompt).not.toMatch(/现场登记|验收地点|签到|20人/);
    }
  });

  it.each([
    ["Q1-A", reconstructedGoal, "报名登记，限20人。每人交1件作品，现场完成验收。"],
    ["Q1-A extra procedure", reconstructedGoal, "现场登记，核实报名人员身份及作品数量。"],
    ["Q1-C2 missing unresolved condition", goals["Q1-C2"], "现场登记。"],
  ])("%s leaves an incorrect draft private for owner rejection, without rewriting or retry", async (_id, goal, incorrect) => {
    const { a, b, grantBoth } = setup(goal);
    grantBoth();
    await b.run(incorrect);
    expect(b.view()).toMatchObject({
      goal, phase: "preview", draft: { text: incorrect }, myShared: false, myApproved: false,
    });
    expect(b.events).toEqual([]);
    expect(b.claim()).toBeNull();
    expect(JSON.stringify(a.view())).not.toContain(incorrect);
    b.act("stop", 1);
    a.receive(b.take());
    expect(a.view()).toMatchObject({ phase: "stopped", peerShared: false, artifact: null });
    expect(b.view()?.draft).toBeNull();
  });

  it.each([
    ["Q1-A", reconstructedGoal, agenda, rules],
    ["Q1-B", goals["Q1-B"], rules, agenda],
    ["Q1-C1", goals["Q1-C1"], agenda, "线上报名。验收在现场进行。"],
    ["Q1-C2", goals["Q1-C2"], agenda, "请现场登记。验收地点未定。"],
    ["Q1-C3", goals["Q1-C3"], "到场后登记。验收地点待定。", agenda],
  ])("%s keeps each owner's complete fixture contribution bound to its role", async (_id, goal, hostText, peerText) => {
    const { a, b, grantBoth } = setup(goal);
    grantBoth();
    for (const [owner, role, text] of [[a, "发起方", hostText], [b, "受邀方", peerText]] as const) {
      const body = JSON.parse(await owner.run(text)) as { messages: { role: string; content: string }[] };
      const prompt = body.messages.find(m => m.role === "user")?.content;
      expect(prompt).toContain("你是" + role);
      expect(prompt).toContain(JSON.stringify({ 目标: goal }));
      expect(owner.view()).toMatchObject({ goal, phase: "preview", draft: { text } });
      expect(owner.events).toEqual([]);
    }
    for (const [owner, peer] of [[a, b], [b, a]] as const) {
      owner.act("share", 1, { hash: owner.view()?.draft?.hash });
      peer.receive(owner.take());
    }
    // The goal also contains the keywords. Check the exact contribution bodies
    // separately so a lost or transposed qualifier cannot hide behind the goal.
    const artifact = a.view()?.artifact;
    expect(artifact?.text.split(/\n\n## [^\n]+\n\n/).slice(1)).toEqual([goal, hostText, peerText]);
    expect(b.view()?.artifact).toEqual(artifact);
    expect(b.view()).toMatchObject({ phase: "review", myApproved: false, peerApproved: false });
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

  it("Q1-D fences offline work and late receipts through revision and both new signatures", async () => {
    const { a, b, grantBoth } = setup();
    grantBoth();
    const job = a.claim();
    if (!job) throw new Error("Missing claim");
    await b.run("未共享旧稿");
    const oldDraft = b.view()?.draft;
    b.act("stop", 1);
    const delayedStop = b.take();
    expect(b.events).toEqual([]);
    expect(() => b.act("share", 1, { hash: oldDraft?.hash })).toThrow();
    a.restart();
    a.receive(delayedStop);
    expect(a.store.listStopRequestedJobIds(a.selection.deviceId)).toContain(job.job_id);
    expect(() => a.store.completeRunnerJob({
      jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText: "late",
    })).toThrow();
    expect(a.view()).toMatchObject({ phase: "stopped", draft: null, artifact: null });
    expect(b.claim()).toBeNull();
    expect(a.claim()).toBeNull();
    a.act("propose", 1, { goal: "改为线上报名，现场验收。" });
    b.receive(a.take());
    a.grant(2);
    b.receive(a.take());
    expect(a.claim()).toBeNull();
    expect(b.claim()).toBeNull();
    b.grant(2);
    a.receive(b.take());
    await a.run("线上报名。");
    await b.run("现场验收。");
    a.receive(delayedStop);
    expect(() => a.store.completeRunnerJob({
      jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText: "late",
    })).toThrow();
    expect(a.view()?.draft?.text).toBe("线上报名。");
    expect(() => b.act("share", 2, { hash: oldDraft?.hash })).toThrow();
    for (const [owner, peer] of [[a, b], [b, a]] as const) {
      owner.act("share", 2, { hash: owner.view()?.draft?.hash });
      peer.receive(owner.take());
    }
    const hash = a.view()?.artifact?.hash;
    expect(hash).toHaveLength(64);
    for (const [owner, peer] of [[a, b], [b, a]] as const) {
      owner.act("approve", 2, { hash });
      peer.receive(owner.take());
    }
    for (const owner of [a, b]) {
      expect(owner.view()).toMatchObject({ round: 2, phase: "delivered", artifact: { hash } });
      expect(owner.view()?.artifact?.text).not.toMatch(/未共享旧稿|late/);
      expect(owner.claim()).toBeNull();
    }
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

  it.each(["pending", "delivered"])("reports the new stop receipt when a %s grant expires during a home read", async state => {
    vi.useFakeTimers();
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:", cleanWorkspaceBootstrap: true, autoSeedPlatform: false,
      regionConfig: { region: "cn", admission: "open", peerUrl: "https://us.invalid", secret: randomBytes(32).toString("hex") },
    });
    gateways.push(gateway);
    const service = gateway.regions;
    if (!service) throw Error("Missing regional service");
    const store = gateway.platformStore;
    const db = store.getDatabaseHandle();
    const owner = store.registerHumanAccount({
      handle: "region_owner", home_region: "cn", display_name: "Owner", password: "WorkLocalTest!2026",
    }).actor.actor_id;
    const bot = store.createBotActor({
      ownerActorId: owner, displayName: "本地助手", botEngine: "local_oar",
      oarRuntimeFamily: "codex", systemPrompt: "PRIVATE", a2aCardVisibility: "private",
    });
    const device = store.exchangeRunnerPairCode({ shortCode: store.createRunnerPairIntent({ ownerActorId: owner }).short_code });
    const id = "cn:" + randomUUID();
    db.prepare(`INSERT INTO region_projects(id,owner,local,peer,title,host,state,updated)
      VALUES (?,?,?,?,?,1,'active',?)`).run(id, owner, service.identity(owner).globalId, "us:" + randomUUID(), "Test", Date.now());
    const request = (args: object) => service.request(owner, { projectId: id, consentTo: "us", ...args });
    await request({ kind: "propose", round: 0, goal: "制作手册" });
    const grant = await request({ kind: "grant", round: 1, deviceId: device.device_id, botId: bot.actor_id });
    const expires = Date.parse(grant.projects[0]?.work?.expiresAt ?? "");
    expect(expires).toBeGreaterThan(Date.now());
    if (state === "delivered") db.exec("UPDATE region_outbox SET state='delivered',done=1,payload=NULL");
    const before = await service.sync(owner);
    expect(before).toMatchObject({ projects: [{ delivery: state, work: { myGranted: true } }] });

    // Do not fire the pump. The next legacy home read must advance the work,
    // persist a stop and return the receipt of that same new event.
    vi.setSystemTime(expires);
    const home = await service.request(owner);
    expect(db.prepare(`SELECT d.action,o.state FROM region_projects p
      JOIN region_dispatch d ON d.event=p.last_event JOIN region_outbox o ON o.id=d.event
      WHERE p.id=?`).get(id)).toEqual({ action: "stop", state: "pending" });
    const stopped = { projects: [{ delivery: "pending", work: { phase: "stopped", myGranted: false } }] };
    expect(await service.sync(owner, before.cursor)).toMatchObject({ mode: "delta", ...stopped });
    expect(home).toMatchObject(stopped);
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
