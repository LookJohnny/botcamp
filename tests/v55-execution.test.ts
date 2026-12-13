import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  changeShelf, emptyShelf, type V55Artifact, type V55Home, type V55IntentInput, type V55Project,
} from "../packages/contracts/src/index.js";
import { LocalReverseMcpBridge, REVERSE_MCP_TOOL_NAMES } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";

// Vitest’s Node resolver can select the previous dist export during parallel work.
// Point that entry at the actual contracts source, including the shared shelf.
vi.mock("../packages/contracts/dist/index.js", () => import("../packages/contracts/src/index.js"));

let store: PlatformStore;

afterEach(() => {
  vi.useRealTimers();
  store?.close();
});

function pair(ownerActorId: string) {
  const { short_code } = store.createRunnerPairIntent({ ownerActorId });
  return store.exchangeRunnerPairCode({ shortCode: short_code }).device_id;
}

function setup() {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  const owner = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "TestCollab!2026",
  }).actor.actor_id;
  const ownerActorId = owner("collab_one");
  const botActorId = store.createBotActor({
    ownerActorId, displayName: "青禾", botEngine: "local_oar",
    oarRuntimeFamily: "codex", a2aCardVisibility: "private",
    systemPrompt: "PRIVATE_SYSTEM_PROMPT",
  }).actor_id;
  const deviceId = pair(ownerActorId);
  const input = {
    ownerActorId, botActorId, deviceId, executionKey: "project-1/grant-1/step-1",
    prompt: "获准的资料快照", expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const claim = () => {
    const { job } = store.claimNextRunnerBotJob(deviceId, ownerActorId, false, true);
    if (!job) throw new Error("Expected a job");
    return job;
  };
  return { input, claim, owner, execution: store.v55Execution };
}

describe("V55 project execution", () => {
  it("keeps a device online while a long text job holds a live lease without new polls", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { execution, input, claim } = setup();
    const { ownerActorId, deviceId } = input;
    const idle = pair(ownerActorId);
    const online = (id: string) => execution.listDevices(ownerActorId).find((d) => d.device_id === id)?.online;
    const start = Date.now();
    execution.enqueue({ ...input, expiresAt: new Date(start + 120_000).toISOString() });
    expect(online(deviceId)).toBe(false);
    const job = claim();
    for (const elapsed of [20_000, 40_000, 60_000]) {
      vi.setSystemTime(start + elapsed);
      expect(store.renewRunnerDeviceJobLeases({ deviceId, activeJobs: [job] })).toBe(1);
    }
    expect(online(deviceId)).toBe(true);
    expect(online(idle)).toBe(false);

    // Isolate the lease signal for devices whose last heartbeat was not persisted.
    store.getDatabaseHandle().prepare(
      "UPDATE platform_paired_device_credentials SET last_seen_at = NULL WHERE device_id = ?",
    ).run(deviceId);
    expect(online(deviceId)).toBe(true);
    const leaseExpiry = store.getRunnerBotJob(job.job_id).lease_expires_at;
    if (!leaseExpiry) throw new Error("Expected a renewed lease");
    vi.setSystemTime(Date.parse(leaseExpiry));
    expect(online(deviceId)).toBe(false);
  });

  it("uses recent heartbeats even without a job and drops stale or revoked devices", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { execution, input } = setup();
    const { ownerActorId, deviceId } = input;
    const devices = () => execution.listDevices(ownerActorId);
    const start = Date.now();
    expect(store.renewRunnerDeviceJobLeases({ deviceId, activeJobs: [] })).toBe(0);
    vi.setSystemTime(start + 44_999);
    expect(devices()[0]?.online).toBe(true);
    vi.setSystemTime(start + 45_000);
    expect(devices()[0]?.online).toBe(false);
    store.renewRunnerDeviceJobLeases({ deviceId });
    store.revokePairedDeviceCredential({ deviceId });
    expect(devices()).toEqual([]);
  });

  it("keeps private assistants bound to the approving owner and one explicitly paired, compatible device", () => {
    const { input, claim, owner, execution } = setup();
    const other = owner("collab_two");
    const second = pair(input.ownerActorId);
    const foreign = pair(other);
    expect(execution.listDevices(input.ownerActorId).map((d) => d.device_id).sort())
      .toEqual([input.deviceId, second].sort());
    expect(execution.listBots(other).map((b) => b.actor_id)).not.toContain(input.botActorId);
    expect(() => execution.enqueue({ ...input, deviceId: foreign })).toThrow();
    expect(() => execution.enqueue({ ...input, deviceId: foreign, ownerActorId: other })).toThrow();
    const id = execution.enqueue(input);
    expect(execution.enqueue(input)).toBe(id);
    expect(() => execution.enqueue({ ...input, prompt: "新版资料" })).toThrow();
    expect(execution.read(id).status).toBe("pending");
    expect(store.claimNextRunnerBotJob(input.deviceId, other, false, true).job).toBeNull();
    expect(store.claimNextRunnerBotJob(second, input.ownerActorId, false, true).job).toBeNull();
    expect(store.claimNextRunnerBotJob(input.deviceId, input.ownerActorId, true, true).job).toBeNull();
    expect(store.claimNextRunnerBotJob(input.deviceId, input.ownerActorId).job).toBeNull();
    const job = claim();
    expect(job).toMatchObject({
      job_kind: "v55_text", job_id: id, prompt: input.prompt, v55_expires_at: input.expiresAt,
      task_id: null, thread_id: null, owner_actor_id: input.ownerActorId,
      permission_profile: "read_only_probe", source_project_dir: null, input_file_manifests: [],
    });
    expect(job.reverse_mcp_token).toBeUndefined();
    expect(execution.read(id).status).toBe("running");
    const text = "## 分工与验收\n" + "任务及结果。\n".repeat(2_000);
    const receipt = { jobId: id, assistantText: text, leaseEpoch: job.lease_epoch };
    expect(() => store.completeRunnerJob({ ...receipt, hasSourceChanges: true })).toThrow();
    expect(() => store.completeRunnerJob({ ...receipt, leaseEpoch: 0 })).toThrow();
    expect(store.completeRunnerJob(receipt).replayed).toBe(false);
    expect(store.completeRunnerJob(receipt).replayed).toBe(true);
    expect(() => store.completeRunnerJob({ ...receipt, assistantText: "替换结果" })).toThrow();
    expect(execution.read(id)).toMatchObject({
      status: "completed", text, error: null, device_id: input.deviceId, completed_at: expect.any(String),
    });
  });

  it("fences queued and claimed work after cancellation or authorization expiry", () => {
    const { execution, input, claim } = setup();
    const first = execution.enqueue(input);
    execution.cancel(first);
    const second = execution.enqueue({ ...input, executionKey: "second" });
    const active = claim();
    expect(active.job_id).toBe(second);
    execution.cancel(second);
    expect(store.listStopRequestedJobIds(input.deviceId)).toContain(second);
    expect(() => store.completeRunnerJob({
      jobId: second, leaseEpoch: active.lease_epoch, assistantText: "迟到内容",
    })).toThrow();
    const third = execution.enqueue({ ...input, executionKey: "third" });
    const late = claim();
    const fourth = execution.enqueue({ ...input, executionKey: "fourth" });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(input.expiresAt) + 1);
    expect(() => store.completeRunnerJob({
      jobId: third, leaseEpoch: late.lease_epoch, assistantText: "过期内容",
    })).toThrow();
    expect(store.claimNextRunnerBotJob(input.deviceId, input.ownerActorId, false, true).job).toBeNull();
    for (const id of [first, second, third, fourth]) {
      expect(execution.read(id)).toMatchObject({ status: "canceled", text: null });
    }
  });

  it("rechecks device ownership and never exposes raw Runner diagnostics to the project", () => {
    const { execution, input, claim } = setup();
    const first = execution.enqueue(input);
    const job = claim();
    store.failRunnerJob({ jobId: first, leaseEpoch: job.lease_epoch, errorMessage: "PRIVATE_ERROR" });
    expect(execution.read(first)).toMatchObject({ status: "failed", text: null });
    expect(execution.read(first).error).not.toContain("PRIVATE_ERROR");
    const other = execution.enqueue({ ...input, executionKey: "after-revoke" });
    store.revokePairedDeviceCredential({ deviceId: input.deviceId });
    expect(execution.listDevices(input.ownerActorId)).toHaveLength(0);
    expect(execution.read(other).status).toBe("canceled");
    expect(() => execution.assertTarget(input)).toThrow();
  });

  it("retains owner emergency stop for both pending and active jobs while fencing unversioned receipts", () => {
    const { execution, input, claim } = setup();
    const id = execution.enqueue(input);
    const current = claim();
    const queued = execution.enqueue({ ...input, executionKey: "pending" });
    expect(() => store.completeRunnerJob({ jobId: id, assistantText: "没有租约" })).toThrow();
    store.emergencyStopAllActiveRunnerJobs("测试停止", input.ownerActorId);
    expect(execution.read(id).status).toBe("canceled");
    expect(execution.read(queued).status).toBe("canceled");
    expect(() => store.completeRunnerJob({
      jobId: id, leaseEpoch: current.lease_epoch, assistantText: "迟到内容",
    })).toThrow();
  });

  it("binds the selected provider and rechecks both grants and blocks before claim and receipt", () => {
    const { execution, input, owner, claim } = setup();
    const peerOwner = owner("collab_peer");
    const peer = {
      ownerActorId: peerOwner,
      deviceId: pair(peerOwner),
      botActorId: store.createBotActor({
        ownerActorId: peerOwner, displayName: "海星", botEngine: "local_oar",
        oarRuntimeFamily: "claude", a2aCardVisibility: "private",
      }).actor_id,
    };
    const step = { ...input, peer, provider: "local" as const };
    expect(() => execution.enqueue({ ...step, provider: "claude" })).toThrow();
    const id = execution.enqueue(step);
    expect(() => execution.enqueue({ ...step, provider: "codex" })).toThrow();
    const job = claim();
    expect(job.v55_provider).toBe("local");
    expect(JSON.stringify(job)).not.toContain(peer.deviceId);
    const queued = execution.enqueue({ ...step, executionKey: "another" });
    store.governance.blockActor({
      blocker_actor_id: peerOwner, blocked_actor_id: input.ownerActorId,
    });
    expect(() => store.completeRunnerJob({
      jobId: id, assistantText: "不应接收", leaseEpoch: job.lease_epoch,
    })).toThrow();
    expect(store.claimNextRunnerBotJob(input.deviceId, input.ownerActorId, false, true).job).toBeNull();
    expect(execution.read(queued).status).toBe("canceled");
    expect(execution.read(id)).toMatchObject({ status: "canceled", text: null });
    store.governance.unblockActor({
      blocker_actor_id: peerOwner, blocked_actor_id: input.ownerActorId,
    });
    const revoked = execution.enqueue({ ...step, executionKey: "device-revoked" });
    store.revokePairedDeviceCredential({ deviceId: peer.deviceId });
    expect(execution.read(revoked).status).toBe("canceled");
  });
});

describe("Intake overview", () => {
  it("preserves follow-ups ahead of 200 newer archives and counts the host's entire non-sample funnel", () => {
    const { input, owner } = setup();
    const host = input.ownerActorId;
    const db = store.getDatabaseHandle();
    const insert = db.prepare(`INSERT INTO public_intake_sessions
      (intake_session_id, host_actor_id, link_id, slug, status, host_action_status,
       guest_contact_value, linked_proposal_task_id, is_sample, created_at, updated_at)
      VALUES (?, ?, 'pasted', 'pasted', ?, ?, ?, ?, ?, ?, ?)`);
    const older = "2026-01-01T00:00:00.000Z";
    const newer = "2026-01-02T00:00:00.000Z";
    insert.run("pending", host, "matched", "shortlisted", "buyer@example.com", null, 0, older, older);
    insert.run("review", host, "borderline", "unread", "", null, 0, older, older);
    insert.run("linked", host, "matched", "unread", "", "proposal", 0, newer, newer);
    insert.run("draft", host, "handed_off", "proposal_drafted", "", null, 0, newer, newer);
    insert.run("declined", host, "declined", "unread", "", null, 0, newer, newer);
    insert.run("mismatch", host, "mismatched", "unread", "", null, 0, newer, newer);
    insert.run("sample", host, "matched", "unread", "example", null, 1, newer, newer);
    insert.run("foreign", owner("other_host"), "matched", "unread", "", null, 0, newer, newer);
    for (let i = 0; i < 200; i++) {
      insert.run(`archive-${i}`, host, "matched", "archived", "", null, 0, newer, newer);
    }
    const { sessions, funnel } = store.getIntakeLinksOverview(host);
    expect(sessions).toHaveLength(200);
    expect(sessions.slice(0, 2).map((s) => s.intake_session_id).sort()).toEqual(["pending", "review"]);
    expect(funnel).toEqual({
      total_views: 0, total_sessions: 206, shielded_mismatched_count: 2,
      high_intent_matched_count: 203, borderline_count: 1, submitted_contact_count: 1,
      proposals_drafted_count: 2, estimated_saved_minutes: 2 * 12 + 203 * 15 + 2 * 25,
    });
  });
});

describe("Private collaboration shelf", () => {
  const at = (time: number) => new Date(time).toISOString();
  const artifact: V55Artifact = {
    version: 2, hash: "hash", text: "PRIVATE", review: "PRIVATE", createdAt: at(20),
    mineAccepted: true, peerAccepted: true,
    contributions: [{ from: "青禾", text: "PRIVATE", hash: "abcdef123456", receipt: "PRIVATE" }],
  };
  const project: V55Project = {
    id: "project", opportunityId: "op", side: "host", peerKey: "alias-key", peerName: "伙伴", title: "试用",
    goal: "", invitation: "", plan: "", round: 2, updatedAt: at(30), phase: "delivered", messages: [],
    artifact, previous: [], deliveredAt: at(30), inviteExpiresAt: at(15), peerGranted: false, myGrant: null,
  };
  const enabled = changeShelf(emptyShelf(), { kind: "enable", value: true }, 10);
  const record = (projects: V55Project[]) => ({ kind: "history" as const, projects });

  it("records every eligible project on the first sync for a partner", () => {
    const shelf = changeShelf(enabled, record([
      project, { ...project, id: "older", deliveredAt: at(20) },
      { ...project, id: "before-consent", deliveredAt: at(5) },
    ]), 100);
    expect(shelf.notes).toHaveLength(1);
    expect(shelf.notes[0]?.projects.map(p => p.projectId).sort()).toEqual(["older", "project"]);
    expect(JSON.stringify(shelf)).not.toContain("PRIVATE");
  });

  it("pauses reminders without losing a delivery made while muted", () => {
    const start = changeShelf(enabled, record([project]), 40);
    const mute = { kind: "mute", peerKey: project.peerKey, value: true } as const;
    const muted = changeShelf(start, mute, 50);
    const resumed = changeShelf(muted, { ...mute, value: false }, 80);
    expect(muted.notes[0]).toEqual({ ...start.notes[0], muted: true });
    expect(resumed).toEqual({ ...start, notes: [{ ...start.notes[0], remindersSince: 80 }] });
    const shelf = changeShelf(resumed, record([{ ...project, id: "during-mute", deliveredAt: at(60) }]), 90);
    expect(shelf.notes[0]?.projects[0]).toMatchObject({ projectId: "during-mute", stage: "共同交付过" });
  });

  it("retains the latest contribution references across revision proposals", () => {
    const shelf = changeShelf(enabled, record([{
      ...project, phase: "proposal", artifact: null, deliveredAt: null,
      previous: [artifact, { ...artifact, version: 1, contributions: [] }],
    }]), 40);
    expect(shelf.notes[0]?.projects[0]).toMatchObject({
      stage: "一起做过", version: 2, contributions: ["青禾 · abcdef1234"],
    });
  });
});

describe("Headless V55 entry points", () => {
  it("never exchanges a task credential for collaboration access", async () => {
    const request = vi.fn<typeof fetch>();
    const bridge = new LocalReverseMcpBridge({
      apiUrl: "https://example.invalid", reverseMcpToken: "task-only", fetchImpl: request,
    });
    for (const name of ["collaboration.status", "collaboration.propose"]) {
      expect(await bridge.handleMcpJsonRpcMessage({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} },
      })).toMatchObject({ error: { data: { http_status: 403, code: "FORBIDDEN_RESOURCE_DOMAIN" } } });
    }
    expect(request).not.toHaveBeenCalled();
    expect(() => new LocalReverseMcpBridge({
      apiUrl: "https://example.invalid", requireLocalSecret: false,
      collaboration: { sessionToken: "owner-only", projectIds: ["p"] },
    })).toThrow();
  });

  async function start() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v55-cli-"));
    const db = path.join(dir, "platform.sqlite");
    const gw = new BotCampApiGateway({
      platformDbPath: db, autoSeedPlatform: false, cleanWorkspaceBootstrap: true,
      allowDevImpersonation: false, deploymentMode: "saas",
    });
    const server = gw.createNodeHttpServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing test server address");
    const apiUrl = "http://127.0.0.1:" + addr.port;
    const person = (handle: string) => gw.platformStore.registerHumanAccount({
      handle, display_name: handle, password: "V55-Testing!2026",
    });
    const host = person("v55_cli_host");
    const guest = person("v55_cli_guest");
    const local = [...(gw.platformStore.getStorageBackendMetadata().driver==="postgres"?["--postgres"]:["--db-path",db]), "--token", host.session_token];
    const remote = ["--api-url", apiUrl, "--token", host.session_token];
    const peer = ["--api-url", apiUrl, "--token", guest.session_token];
    const cli = (auth: string[], action: string, input?: object) =>
      runCollabCli([action, ...auth, ...(input ? ["--json", JSON.stringify(input)] : [])]);
    const home = async (auth: string[], action = "home", input?: object) => {
      const result = await cli(auth, action, input);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.data as V55Home;
    };
    const cleanup = async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      gw.close();
      fs.rmSync(dir, { recursive: true, force: true });
    };
    return { dir, gw, apiUrl, host, local, remote, peer, cli, home, cleanup };
  }

  it("shares identity and state across SQLite, HTTP and scoped MCP, and fences revoked access", async () => {
    const { gw, apiUrl, host, local, remote, peer, cli, home, cleanup } = await start();
    const projectIds: string[] = [];
    const scope = { sessionToken: host.session_token, projectIds, readOpportunities: true, allowPropose: true };
    const intent = (mine: boolean): V55IntentInput => ({
      goal: "试用", alias: mine ? "产品方" : "活动方", modes: ["workshop"], term: "either",
      offers: mine ? ["试用产品"] : ["社群成员"], needs: mine ? ["试用团队"] : ["实操课题"],
      availability: "本周", confirmed: true, proof: "PRIVATE_PROOF",
      sharing: {
        audience: "members", relay: ["goal", "offers", "needs", "availability"],
        prechat: true, identity: "alias", expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      },
    });
    let bridge: LocalReverseMcpBridge | undefined;
    try {
      await home(local, "save", { intent: intent(true) });
      const listing = await home(peer, "save", { intent: intent(false) });
      const opportunityId = listing.discovery.opportunities[0]?.opportunityId;
      expect(opportunityId).toBeTruthy();
      await home(local, "feedback", { opportunityId, feedback: "check" });
      const invite = () => home(remote, "invite", { opportunityId, text: "PRIVATE_INVITATION" });
      await home(local, "withdraw", { projectId: (await invite()).projects[0]?.id });
      await home(peer, "decline", { projectId: (await invite()).projects[0]?.id });
      const projectId = (await invite()).projects[0]?.id;
      if (!projectId) throw new Error("Missing invitation");
      projectIds.push(projectId);
      bridge = new LocalReverseMcpBridge({ apiUrl, collaboration: scope });
      const rpc = (name: string, args: object) => bridge?.handleMcpJsonRpcMessage({
        jsonrpc: "2.0", id: 10, method: "tools/call", params: { name, arguments: args },
      });
      const propose = "collaboration.propose";
      const status = "collaboration.status";
      const text = "@青禾 @海星 请起草活动手册";
      const message = { projectId, text };
      expect(REVERSE_MCP_TOOL_NAMES).toEqual(expect.arrayContaining([status, propose]));
      await bridge.start();
      const agent = bridge.createLocalClient();
      expect((await agent.listTools()).map(tool => tool.name)).toEqual([status, propose]);
      expect(await rpc(propose, message)).toMatchObject({ error: { data: { http_status: 403 } } });
      expect(await cli(local, "accept", { projectId })).toMatchObject({ ok: false, error: { http_status: 403 } });
      await home(peer, "accept", { projectId });
      const readOnly = new LocalReverseMcpBridge({
        apiUrl, collaboration: { sessionToken: host.session_token, projectIds: ["unrelated"] },
      });
      expect(await readOnly.handleMcpJsonRpcMessage({
        jsonrpc: "2.0", id: 1, method: "tools/list",
      })).toMatchObject({ result: { tools: [{ name: status }] } });
      expect(await readOnly.handleMcpJsonRpcMessage({
        jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: status },
      })).toMatchObject({ result: { structuredContent: { projects: [], opportunities: [], nextCursor: null } } });
      expect(await readOnly.handleMcpJsonRpcMessage({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: propose, arguments: message },
      })).toMatchObject({ error: { data: { code: "FORBIDDEN_RESOURCE_DOMAIN" } } });
      for (const kind of ["grant", "accept", "approve", "save"]) {
        for (const [name, args] of [[propose, { ...message, kind }], ["collaboration." + kind, message]] as const) {
          expect(await rpc(name, args)).toMatchObject({ error: { data: { code: "HUMAN_CONFIRMATION_REQUIRED" } } });
        }
      }
      expect(await rpc(propose, { ...message, sharing: { audience: "public" } })).toMatchObject({
        error: { data: { code: "HUMAN_CONFIRMATION_REQUIRED" } },
      });
      expect(await rpc(propose, { ...message, projectId: "ungranted" })).toMatchObject({
        error: { data: { code: "FORBIDDEN_RESOURCE_DOMAIN" } },
      });
      expect((await home(local)).projects[0]?.messages).toHaveLength(1);
      const progress = await agent.callTool({ tool_name: propose, arguments: { projectId, text: "PRIVATE_PROGRESS" } });
      expect(progress.data).toMatchObject({ status: "message_sent", project: { phase: "chat" } });
      expect(await rpc(propose, message)).toMatchObject({ result: { structuredContent: {
        status: "pending_bilateral_grant", project: { id: projectId, phase: "proposal", round: 1, needsAction: true },
      } } });
      const mine = await home(local);
      expect((await home(remote)).projects).toEqual(mine.projects);
      expect(await cli(local, "home", { projectId })).toEqual({ ok: true, data: mine.projects[0] });
      expect(mine.projects[0]).toMatchObject({ goal: text, myGrant: null, peerGranted: false });
      const snapshot = await agent.callTool({ tool_name: status, arguments: {} });
      expect(snapshot.data).toMatchObject({
        projects: [{ id: projectId, phase: mine.projects[0]?.phase, pending: "pending_bilateral_grant" }],
        opportunities: [{ opportunityId, status: "verified" }],
      });
      expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE_|messages|sharing|devices/);
      expect(JSON.stringify(snapshot)).not.toContain(host.session_token);
      const ownerActorId = host.actor.actor_id;
      const botId = gw.platformStore.createBotActor({
        ownerActorId, displayName: "青禾", botEngine: "local_oar", oarRuntimeFamily: "codex", a2aCardVisibility: "private",
      }).actor_id;
      const { short_code } = gw.platformStore.createRunnerPairIntent({ ownerActorId });
      const deviceId = gw.platformStore.exchangeRunnerPairCode({ shortCode: short_code }).device_id;
      await home(local, "grant", { projectId, round: 1, botId, deviceId, provider: "codex" });
      expect(await rpc(status, {})).toMatchObject({ result: { structuredContent: {
        projects: [{ myGranted: true, peerGranted: false, needsAction: false }],
      } } });
      await home(remote, "stop", { projectId, round: 1 });
      const next = await home(local, "message", { projectId, text });
      expect(next.projects[0]).toMatchObject({ round: 2, phase: "proposal", myGrant: null });
      for (const action of ["approve", "revise"]) {
        expect(await cli(local, action, { projectId, round: 2, hash: "stale" })).toMatchObject({
          ok: false, error: { http_status: 409 },
        });
      }
      await home(remote, "remove", { intentId: mine.discovery.intents[0]?.intentId });
      expect(await rpc(status, {})).toMatchObject({ result: { structuredContent: { opportunities: [] } } });
      gw.platformStore.revokeSessionToken(host.session_token);
      for (const auth of [local, remote]) {
        expect(await cli(auth, "home")).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
      }
      await expect(agent.listTools()).rejects.toMatchObject({ statusCode: 401 });
      for (const name of [status, propose]) {
        expect(await rpc(name, name === status ? {} : message)).toMatchObject({
          error: { data: { code: "UNAUTHORIZED", http_status: 401 } },
        });
      }
    } finally {
      await bridge?.stop();
      await cleanup();
    }
  });

  it("stores a private JSON shelf locally and rejects other identities and malformed commands", async () => {
    const { dir, remote, peer, cli, cleanup } = await start();
    try {
      const file = path.join(dir, "shelf.json");
      const shelf = (auth: string[], change?: object) => cli([...auth, "--shelf-file", file], "shelf", change);
      expect(await shelf(remote)).toMatchObject({ ok: true, data: emptyShelf() });
      await shelf(remote, { kind: "enable", value: true });
      await shelf(remote, { kind: "note", peerKey: "key", alias: "伙伴", reason: "PRIVATE" });
      const draft = {
        id: "local", original: "本机草稿", goal: "试用", offers: "", needs: "", alias: "",
        availability: "", proof: "", modes: ["workshop"], term: "short",
      };
      await shelf(remote, { kind: "goal", goal: { ...draft, sharing: { audience: "public" } } });
      const saved = await shelf(remote);
      if (!saved.ok) throw new Error(saved.error.message);
      expect(saved.data).toHaveProperty("goals", [draft]);
      expect(await cli(remote, "home")).toMatchObject({ data: { discovery: { intents: [] } } });
      expect(await shelf(remote)).toMatchObject({ ok: true, data: { notes: [{ reason: "PRIVATE" }] } });
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(file, "utf8")).not.toContain(remote[3]);
      expect(await shelf(peer)).toMatchObject({ ok: false, error: { http_status: 403 } });
      expect(await cli(remote, "message", { kind: "grant" })).toMatchObject({ ok: false, error: { http_status: 400 } });
      expect(await shelf(remote, { kind: "enable", value: "no" })).toMatchObject({ ok: false });
    } finally {
      await cleanup();
    }
  });
});
