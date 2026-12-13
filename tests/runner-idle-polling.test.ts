import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalBotJobWorker, type LocalBotJobWorkerOptions } from "../apps/runner/src/bot-job-worker.js";
import { BotCampApiGateway, type RunnerBotJobView } from "../services/api/src/index.js";

let worker: LocalBotJobWorker | undefined;
let gateway: BotCampApiGateway | undefined;

afterEach(() => {
  worker?.stop();
  worker = undefined;
  gateway?.close();
  gateway = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function polling(options: Partial<LocalBotJobWorkerOptions> = {}) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const start = Date.now();
  const calls: number[] = [];
  const paths: string[] = [];
  const runner = new LocalBotJobWorker({
    apiUrl: "https://runner.invalid", deviceCredential: "test-credential", env: {},
    ...options,
    fetchImpl: async (url, init) => {
      calls.push(Date.now() - start);
      paths.push(new URL(String(url)).pathname);
      return options.fetchImpl?.(url, init) ?? Response.json({ job: null });
    },
  });
  worker = runner;
  runner.start();
  return { runner, calls, paths };
}

describe("Runner idle scheduling", () => {
  it("retains a fast start then bounds idle claims over ten minutes, including jitter", async () => {
    const { calls, runner, paths } = polling();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls.slice(0, 6)).toEqual([50, 850, 2290, 5170, 10930, 19930]);
    expect(calls).toHaveLength(70); // Fixed 800ms schedule issued 750 claims.
    expect(new Set(paths)).toEqual(new Set(["/v1/runner/jobs/claim"]));
    runner.stop();
    runner.wakeForQueuedJob();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toHaveLength(70);
  });

  it("coalesces heartbeat hints and immediately checks for more work after a claim", async () => {
    const { runner, calls } = polling();
    await vi.advanceTimersByTimeAsync(12_000);
    const poll = vi.spyOn(runner, "pollOnce").mockResolvedValueOnce({
      claimed: true, jobId: "test-job", status: "completed",
    });
    runner.wakeForQueuedJob();
    await vi.advanceTimersByTimeAsync(10);
    runner.wakeForQueuedJob();
    await vi.advanceTimersByTimeAsync(5);
    expect(poll).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(815);
    expect(calls.slice(-2)).toEqual([12030, 12830]);
  });

  it("backs off on transport and HTTP failures and respects a custom cap", async () => {
    let first = true;
    const { calls } = polling({
      pollIntervalMs: 100, maxPollIntervalMs: 250,
      fetchImpl: async () => {
        if (first) {
          first = false;
          throw new Error("offline");
        }
        return Response.json({ job: null }, { status: 503 });
      },
    });
    await vi.advanceTimersByTimeAsync(800);
    expect(calls).toEqual([50, 150, 330, 555, 780]);
  });

  it("keeps fixed polling available and rejects timer overflows", async () => {
    const { calls, runner } = polling({ pollIntervalMs: 2 ** 31, maxPollIntervalMs: 800 });
    expect(runner.pollIntervalMs).toBe(800);
    await vi.advanceTimersByTimeAsync(2500);
    expect(calls).toEqual([50, 850, 1650, 2450]);
  });

  it("only polls control while paused and resumes through an authenticated claim", async () => {
    let paused = true;
    let resume = false;
    const { runner, paths } = polling({
      isPaused: () => paused,
      fetchImpl: async () => Response.json({ job: null, control_directives: resume ? ["resume"] : [] }),
      onControlDirective: (directive) => { if (directive === "resume") paused = false; },
    });
    await vi.advanceTimersByTimeAsync(1650);
    runner.wakeForQueuedJob();
    await vi.advanceTimersByTimeAsync(799);
    expect(paths).toEqual(Array<string>(3).fill("/v1/runner/poll-control"));
    resume = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(paths.slice(-2)).toEqual(["/v1/runner/poll-control", "/v1/runner/jobs/claim"]);
  });
});

function platform() {
  const api = new BotCampApiGateway({ platformDbPath: ":memory:", autoSeedPlatform: false });
  gateway = api;
  const store = api.platformStore;
  const owner = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "Test.Polling.2026",
  }).actor.actor_id;
  const ownerActorId = owner("runner_owner");
  const bot = store.createBotActor({
    ownerActorId, displayName: "草稿", botEngine: "local_oar", oarRuntimeFamily: "codex",
    a2aCardVisibility: "private", systemPrompt: "Internal",
  });
  const pair = (actorId = ownerActorId) => {
    const intent = store.createRunnerPairIntent({ ownerActorId: actorId });
    return store.exchangeRunnerPairCode({ shortCode: intent.short_code });
  };
  const device = pair();
  const post = (path: string, body: unknown, credential = device.credential_token) =>
    api.dispatch({ method: "POST", path, headers: { "x-device-credential": credential }, body });
  return { api, store, owner, ownerActorId, bot, pair, device, post };
}

describe("Runner gateway polling", () => {
  it("hints only to a capable, authorized target without issuing a lease or exposing private data", async () => {
    const { store, ownerActorId, owner, pair, device, bot, post } = platform();
    const jobId = store.v55Execution.enqueue({
      deviceId: device.device_id, ownerActorId, botActorId: bot.actor_id,
      executionKey: "project/round/work", prompt: "private draft",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const heartbeat = (fields = {}, credential = device.credential_token) =>
      post("/v1/runner/heartbeat", { active_jobs: [], ...fields }, credential);
    const compatible = { v55_text_only: true };
    expect((await heartbeat()).body).toMatchObject({ job_available: false });
    expect((await heartbeat(compatible, pair().credential_token)).body).toMatchObject({ job_available: false });
    expect((await heartbeat(compatible, pair(owner("other_owner")).credential_token)).body)
      .toMatchObject({ job_available: false });
    expect((await heartbeat({ ...compatible, paused_locally: true })).body).toMatchObject({ job_available: false });
    const ready = await heartbeat(compatible);
    expect(ready.body).toMatchObject({ job_available: true, renewed_job_leases: 0 });
    expect(JSON.stringify(ready.body)).not.toContain("private draft");
    expect(JSON.stringify(ready.body)).not.toContain(jobId);
    expect(store.getRunnerBotJob(jobId).status).toBe("queued");
    store.revokePairedDeviceCredential({ deviceId: device.device_id });
    expect((await heartbeat(compatible)).status).toBe(403);
    expect((await post("/v1/runner/jobs/claim", compatible)).status).toBe(403);
  });

  it("sweeps once per claim, honors lease renewal and notifies exactly once on expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { store, api, ownerActorId, bot, post } = platform();
    const threadId = store.ensureSavedMessagesThread(ownerActorId).thread_id;
    const task = store.createWorkspaceTask({
      threadId, title: "lease", goal: "check renewal", requestedByActorId: ownerActorId,
      assignedBotActorId: bot.actor_id,
    });
    store.enqueueRunnerBotJob({
      taskId: task.task_id, threadId, botActorId: bot.actor_id, botHandle: bot.handle,
      oarRuntimeFamily: "codex", permissionProfile: "read_only_probe", prompt: "work",
    });
    const expiredEvents: string[] = [];
    api.platformEvents.subscribe(ownerActorId, (event) => {
      if (event.type === "workspace.task.updated" &&
          (event.payload as { action: string }).action === "verification_required") {
        expiredEvents.push(store.getWorkspaceTask(task.task_id).status);
      }
    });
    const sweep = vi.spyOn(store, "sweepExpiredRunnerJobLeases");
    const claim = async () => {
      sweep.mockClear();
      const result = await post("/v1/runner/jobs/claim", {});
      expect(result.status).toBe(200);
      expect(sweep).toHaveBeenCalledTimes(1);
      return (result.body as { job: RunnerBotJobView | null }).job;
    };
    const job = await claim();
    if (!job?.lease_expires_at) throw new Error("Expected a leased job");
    const expiry = Date.parse(job.lease_expires_at);
    vi.setSystemTime(expiry - 1000);
    const hb = await post("/v1/runner/heartbeat", {
      active_jobs: [{ job_id: job.job_id, lease_epoch: job.lease_epoch }],
    });
    expect(hb.body).toMatchObject({ renewed_job_leases: 1, job_available: false });
    vi.setSystemTime(expiry);
    expect(await claim()).toBeNull();
    expect(expiredEvents).toEqual([]);
    const renewed = store.getRunnerBotJob(job.job_id);
    if (!renewed.lease_expires_at) throw new Error("Expected a renewed lease");
    vi.setSystemTime(Date.parse(renewed.lease_expires_at));
    expect(await claim()).toBeNull();
    expect(await claim()).toBeNull();
    expect(expiredEvents).toEqual(["verification_required"]);
    expect(store.getRunnerBotJob(job.job_id).lease_epoch).toBe(job.lease_epoch + 1);
    expect(() => store.reportRunnerJobProgress({
      jobId: job.job_id, leaseEpoch: job.lease_epoch, summary: "late",
    })).toThrow(/Stale Runner/);
  });
});
