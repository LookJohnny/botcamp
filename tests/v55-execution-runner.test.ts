import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalBotJobWorker, type ClaimedRunnerBotJob } from "../apps/runner/src/bot-job-worker.js";
import { formatRunnerCliUsage, startRunnerControlServer } from "../apps/runner/src/cli.js";
import { RunnerLocalControlPlane, RunnerPersistentLedger } from "../apps/runner/src/index.js";
import { executeV55Text } from "../apps/runner/src/v55-text.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

let gateway: BotCampApiGateway;

function devices() {
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", allowDevImpersonation: false, autoSeedPlatform: false,
  });
  const store = gateway.platformStore;
  const execution = store.v55Execution;
  const make = (name: string) => {
    const ownerActorId = store.registerHumanAccount({
      handle: name, display_name: name, password: "ExampleFixture#2026",
    }).actor.actor_id;
    const botActorId = store.createBotActor({
      ownerActorId, botEngine: "local_oar", oarRuntimeFamily: "codex",
      displayName: name, a2aCardVisibility: "private", systemPrompt: "PRIVATE_TEXT",
    }).actor_id;
    const pair = store.createRunnerPairIntent({ ownerActorId });
    const device = store.exchangeRunnerPairCode({ shortCode: pair.short_code });
    return {
      token: device.credential_token,
      input: {
        botActorId, ownerActorId, deviceId: device.device_id, executionKey: "project/" + name,
        prompt: "项目资料 " + name, expiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
    };
  };
  const first = make("host_user");
  const second = make("guest_user");
  return { execution, first, second };
}

function worker(
  token: string, model: (body: unknown, signal?: AbortSignal | null) => Promise<string>,
  options: {
    configured?: boolean;
    v55TextTimeoutMs?: number;
    intercept?: (path: string) => Response | undefined;
  } = {},
) {
  const apiUrl = "https://platform.invalid";
  const sent: string[] = [];
  const { configured = true, intercept, v55TextTimeoutMs } = options;
  const fetchImpl: typeof fetch = async (url, options) => {
    const parsed = new URL(String(url));
    const headers = new Headers(options?.headers);
    const body = JSON.parse(String(options?.body ?? "{}")) as unknown;
    if (parsed.origin !== apiUrl) {
      expect(parsed.href).toBe("https://api.openai.com/v1/responses");
      expect(options?.redirect).toBe("error");
      expect([...headers.keys()].sort()).toEqual(["authorization", "content-type"]);
      const text = await model(body, options?.signal);
      return Response.json({
        status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
      });
    }
    sent.push(String(options?.body ?? ""));
    const intercepted = intercept?.(parsed.pathname);
    if (intercepted) return intercepted;
    const result = await gateway.dispatch({
      method: options?.method === "GET" ? "GET" : "POST",
      path: parsed.pathname, headers: Object.fromEntries(headers.entries()), body,
    });
    return Response.json(result.body, { status: result.status });
  };
  const instance = new LocalBotJobWorker({
    apiUrl, deviceCredential: token, fetchImpl,
    defaultSourceProjectDir: "/never/use/this",
    env: { OPENAI_API_KEY: "DO_NOT_INHERIT", HOME: "/never/use/this" },
    ...(v55TextTimeoutMs !== undefined ? { v55TextTimeoutMs } : {}),
    ...(configured ? { v55TextSettings: { openaiModel: "fixture", openaiKey: "model-key-test" } } : {}),
  });
  return { instance, sent };
}

function useTextClock() {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  // Node's native AbortSignal.timeout uses an internal clock outside Vitest's fake timers.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
}

function pendingModel(_body: unknown, signal?: AbortSignal | null) {
  return new Promise<string>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
  });
}

describe("V55 text-only Runner protocol", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    gateway?.close();
  });

  it("pins loopback text inference to the device role, chosen local model and port without credentials or redirects", async () => {
    const { execution, first, second } = devices();
    const id = execution.enqueue({ ...first.input, provider: "local", peer: second.input });
    const { job } = gateway.platformStore.claimNextRunnerBotJob(
      first.input.deviceId, first.input.ownerActorId, false, true,
    );
    if (!job) throw new Error("Expected a project execution");
    const claimed: ClaimedRunnerBotJob = job;
    const settings = {
      localPort: "11434", localModel: "local-fixture", openaiKey: "unused-secret",
      openaiModel: "never-send", anthropicKey: "also-unused",
    };
    const signal = new AbortController().signal;
    let calls = 0;
    const model: typeof fetch = async (url, options) => {
      calls++;
      expect(String(url)).toBe("http://127.0.0.1:11434/v1/chat/completions");
      expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
      expect([...new Headers(options?.headers).keys()]).toEqual(["content-type"]);
      const body = JSON.parse(String(options?.body)) as unknown;
      expect(body).toMatchObject({
        model: "local-fixture", tools: [], tool_choice: "none",
        messages: [{ role: "system" }, { role: "user", content: first.input.prompt }],
      });
      expect(JSON.stringify(body)).not.toMatch(/unused|never-send|PRIVATE_TEXT/);
      return Response.json({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "本机完成" } }],
      });
    };
    expect(job.job_id).toBe(id);
    for (const family of ["claude", "codex"] as const) {
      expect(await executeV55Text({ ...claimed, oar_runtime_family: family }, settings, signal, model, ""))
        .toBe("本机完成");
    }
    for (const port of ["", "65536", "0", "8000/foo", "9999@example.invalid"]) {
      await expect(executeV55Text(claimed, { ...settings, localPort: port }, signal, model, ""))
        .rejects.toThrow();
    }
    await expect(executeV55Text(claimed, { ...settings, localModel: "" }, signal, model, ""))
      .rejects.toThrow();
    await expect(executeV55Text({ ...claimed, source_project_dir: "/unexpected" }, settings, signal, model, ""))
      .rejects.toThrow();
    expect(calls).toBe(2);
  });

  it("runs both isolated workers through real gateway claim and receipt routes with no tool, memory or shared directory", async () => {
    const { execution, first, second } = devices();
    const jobs = [execution.enqueue(first.input), execution.enqueue(second.input)];
    const workers = [first, second].map((d) => worker(d.token, async (payload) => {
      expect(payload).toMatchObject({
        input: d.input.prompt, model: "fixture", tools: [], tool_choice: "none", store: false,
      });
      expect(JSON.stringify(payload)).not.toMatch(/PRIVATE_TEXT|never\/use|DO_NOT_INHERIT/);
      return d.input.prompt + " 已核对";
    }));
    const responses = await Promise.all(workers.map((w) => w.instance.pollOnce()));
    expect(responses.map((r) => r.status)).toEqual(["completed", "completed"]);
    expect(responses.map((r) => r.jobId)).toEqual(jobs);
    for (const [index, d] of [first, second].entries()) {
      expect(execution.read(jobs[index] ?? "")).toMatchObject({
        status: "completed", text: d.input.prompt + " 已核对", device_id: d.input.deviceId,
      });
      expect(workers[index]?.sent.join("")).not.toContain("model-key-test");
      expect(execution.listDevices(d.input.ownerActorId)[0]?.online).toBe(true);
    }
  });

  it("fails closed without an explicit text provider even if ambient keys exist", async () => {
    const { execution, first } = devices();
    const id = execution.enqueue(first.input);
    let calls = 0;
    const { instance } = worker(first.token, async () => { calls++; return "unexpected"; }, { configured: false });
    expect((await instance.pollOnce()).status).toBe("failed");
    expect(calls).toBe(0);
    expect(execution.read(id)).toMatchObject({ status: "failed", text: null });
  });

  it("finishes a long merge past the interactive timeout while heartbeats renew its lease", async () => {
    useTextClock();
    vi.stubEnv("BOTCAMP_V55_TEXT_TIMEOUT_MS", undefined);
    const { execution, first } = devices();
    const id = execution.enqueue({
      ...first.input, prompt: "甲".repeat(4_000) + "\n" + "乙".repeat(4_000),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    const { instance } = worker(first.token, () =>
      new Promise((resolve) => setTimeout(() => resolve("合并完成"), 65_000)));
    const run = instance.pollOnce();
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(gateway.platformStore.renewRunnerDeviceJobLeases({
        deviceId: first.input.deviceId, activeJobs: instance.getActiveJobLeases(),
      })).toBe(1);
    }
    expect(AbortSignal.timeout).toHaveBeenCalledWith(240_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await run).status).toBe("completed");
    expect(execution.read(id)).toMatchObject({ status: "completed", text: "合并完成" });
  });

  it.each([
    { setting: {}, grantMs: 30_000, expectedMs: 2_000, status: "failed" },
    { setting: { v55TextTimeoutMs: 3_000 }, grantMs: 30_000, expectedMs: 3_000, status: "failed" },
    { setting: { v55TextTimeoutMs: 3_000 }, grantMs: 1_000, expectedMs: 1_000, status: "stopped" },
  ])("ends inference at $expectedMs ms using worker, environment and grant limits", async ({
    setting, grantMs, expectedMs, status,
  }) => {
    useTextClock();
    vi.stubEnv("BOTCAMP_V55_TEXT_TIMEOUT_MS", "2000");
    const { execution, first } = devices();
    execution.enqueue({ ...first.input, expiresAt: new Date(Date.now() + grantMs).toISOString() });
    const { instance, sent } = worker(first.token, pendingModel, setting);
    const run = instance.pollOnce();
    await vi.advanceTimersByTimeAsync(expectedMs - 1);
    expect(instance.getActiveJobLeases()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).status).toBe(status);
    expect(sent.join("")).not.toContain("assistant_text");
  });

  it("resets the failure count on a healthy poll and stops on the third consecutive outage", async () => {
    useTextClock();
    const { execution, first } = devices();
    execution.enqueue(first.input);
    let checks = 0;
    const { instance, sent } = worker(first.token, pendingModel, {
      intercept: (path) => {
        if (!path.endsWith("/status")) return;
        checks++;
        if (checks === 1 || checks === 4) return Response.json({ status: "running" });
        if (checks === 2 || checks === 6) throw new Error("connection reset");
        return new Response(null, { status: 503 });
      },
    });
    const run = instance.pollOnce();
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await run).status).toBe("stopped");
    expect(checks).toBe(7);
    expect(sent.join("")).not.toContain("assistant_text");
  });

  it.each([401, 403, 404, 409, "stop_requested", "canceled"])(
    "interrupts inference on the first explicit %s response within a half second", async (reason) => {
      useTextClock();
      const { execution, first } = devices();
      execution.enqueue(first.input);
      let checks = 0;
      const { instance, sent } = worker(first.token, pendingModel, {
        intercept: (path) => {
          if (!path.endsWith("/status") || ++checks === 1) return;
          if (typeof reason === "number") return new Response(null, { status: reason });
          return Response.json(reason === "stop_requested" ? { stop_requested: true } : { status: reason });
        },
      });
      const run = instance.pollOnce();
      await vi.advanceTimersByTimeAsync(499);
      expect(instance.getActiveJobLeases()).toHaveLength(0);
      expect((await run).status).toBe("stopped");
      expect(checks).toBe(2);
      expect(sent.join("")).not.toContain("assistant_text");
    },
  );

  it("cancels completion backoff when the worker stops after a 503", async () => {
    const { execution, first } = devices();
    execution.enqueue(first.input);
    let attempts = 0;
    const { instance } = worker(first.token, async () => "已完成", {
      intercept: (path) => {
        if (!path.endsWith("/complete")) return;
        attempts++;
        setTimeout(() => instance.stop(), 10);
        return new Response(null, { status: 503 });
      },
    });
    expect((await instance.pollOnce()).status).toBe("stopped");
    expect(attempts).toBe(1);
    expect(instance.getActiveJobLeases()).toHaveLength(0);
  });

  it("interrupts an in-flight request on owner revocation and never submits the output", async () => {
    const { execution, first } = devices();
    const id = execution.enqueue(first.input);
    const { instance, sent } = worker(first.token, async (_body, signal) => {
      execution.cancel(id);
      return pendingModel(_body, signal);
    });
    expect((await instance.pollOnce()).status).toBe("stopped");
    expect(instance.getActiveJobLeases()).toHaveLength(0);
    expect(sent.join("")).not.toContain("assistant_text");
    expect(execution.read(id)).toMatchObject({ status: "canceled", text: null });
  });
});

describe("Runner CLI loopback startup", () => {
  it("falls back only for an implicit busy port and returns the actual loopback address", async () => {
    const ledger = new RunnerPersistentLedger(":memory:");
    const control = new RunnerLocalControlPlane({
      ledger, deployment_url: "https://platform.invalid", device_id: "test",
    });
    const busy = Object.assign(new Error("busy"), { code: "EADDRINUSE" });
    const start = vi.spyOn(control, "startLoopbackServer").mockRejectedValueOnce(busy);
    try {
      const server = await startRunnerControlServer(control, undefined);
      try {
        expect(start.mock.calls).toEqual([
          [{ host: "127.0.0.1", port: 4318 }], [{ host: "127.0.0.1", port: 0 }],
        ]);
        expect(server.port).toBeGreaterThan(0);
        expect(server.base_url).toBe("http://127.0.0.1:" + String(server.port));
      } finally {
        await server.close();
      }
      start.mockRejectedValueOnce(busy);
      await expect(startRunnerControlServer(control, "4318")).rejects.toBe(busy);
      const denied = Object.assign(new Error("denied"), { code: "EACCES" });
      start.mockRejectedValueOnce(denied);
      await expect(startRunnerControlServer(control, undefined)).rejects.toBe(denied);
      expect(start).toHaveBeenCalledTimes(4);
    } finally {
      start.mockRestore();
      ledger.close();
    }
    expect(formatRunnerCliUsage()).toMatch(/BOTCAMP_OAR_ORIENT_DEPTH\s+'account' \(default\) or 'local'/);
    expect(formatRunnerCliUsage()).toMatch(/BOTCAMP_V55_TEXT_TIMEOUT_MS.*240000/);
  });
});
