import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalBotJobWorker,
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  type RunnerControlDirective,
} from "../apps/runner/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  type BotSelfTestResult,
  type CloudProviderTestResult,
  type PlatformMessageView,
  type PlatformRunnerControlResult,
  type PlatformRunnerStatusView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];
const activeLedgers: RunnerPersistentLedger[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v09-s4-${prefix}-`),
  );
  tempDirs.push(dir);
  return dir;
}

function createGatewayBridgeFetch(gateway: BotCampApiGateway): typeof fetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body !== undefined && init?.body !== null
          ? String(init.body)
          : undefined;
    const out = await gateway.handleRawHttpRequest({
      method: (init?.method ?? "GET").toUpperCase(),
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      ...(rawBody !== undefined ? { rawBody } : {}),
    });
    return new Response(
      typeof out.body === "string" ? out.body : JSON.stringify(out.body),
      {
        status: out.status,
        headers: {
          "content-type": out.contentType ?? "application/json; charset=utf-8",
        },
      },
    );
  };
}

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
  options?: {
    readonly pausedLocally?: boolean;
    readonly inspections?: readonly {
      readonly family: "antigravity" | "claude" | "codex";
      readonly state: "available" | "needs_login" | "disconnected";
      readonly version?: string;
    }[];
  },
): Promise<{ readonly control_directives: readonly RunnerControlDirective[] }> {
  const nowIso = new Date().toISOString();
  const specs = options?.inspections ?? [
    { family: "antigravity", state: "available", version: "1.6.0" },
  ];
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      paused_locally: options?.pausedLocally ?? false,
      runtime_inspections: specs.map((spec) => ({
        connector_id: `oar-${spec.family}-local`,
        state: spec.state,
        runtime_installed: spec.state !== "disconnected",
        authenticated: spec.state === "available",
        model_ready: spec.state === "available",
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: spec.version ?? "1.6.0",
        observed_at: nowIso,
      })),
    },
  });
  expect(res.status).toBe(200);
  return res.body as {
    readonly control_directives: readonly RunnerControlDirective[];
  };
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (activeLedgers.length > 0) {
    activeLedgers.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v0.9 Step N4 (TASK-V09-STEP4): Runner Physical Control Center & Provider/Bot Connectivity Self-Test", () => {
  it("1) completes Web control pause -> queued -> resume loop with LocalBotJobWorker and RunnerLocalControlPlane without breaking offline control contract", async () => {
    const workspacesDir = createTempDir("pause-resume-ws");
    const devCred = "bcc_v09_s4_pause_resume";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s4_01",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred);

    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      deployment_url: "http://botcamp.local",
      device_id: "dev_v09_s4_01",
      initial_cloud_online: true,
    });

    const receivedDirectives: RunnerControlDirective[] = [];
    const worker = new LocalBotJobWorker({
      apiUrl: "http://botcamp.local",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      isPaused: () => controlPlane.getStatusSnapshot().paused_locally,
      onControlDirective: (directive) => {
        receivedDirectives.push(directive);
        if (directive === "pause") {
          controlPlane.pauseAcceptingDispatches();
        } else if (directive === "resume") {
          controlPlane.resumeAcceptingDispatches();
        }
      },
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-v09-s4",
          onTurn: () => "恢复接单后已顺利完成排队任务！",
        }),
      },
    });

    // 1. Trigger pause from Web control plane
    const pauseRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: { "x-actor-handle": "alice" },
      body: { action: "pause" },
    });
    expect(pauseRes.status).toBe(200);
    const pauseBody = pauseRes.body as PlatformRunnerControlResult;
    expect(pauseBody.ok).toBe(true);
    expect(pauseBody.action).toBe("pause");
    expect(pauseBody.paused).toBe(true);
    expect(pauseBody.runner_status.runner_online).toBe(true);
    expect(pauseBody.runner_status.paused).toBe(true);

    // 2. Enqueue a new local_oar Bot task while paused -> must remain queued
    const msgRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
      headers: { "x-actor-handle": "alice" },
      body: { body: "/task 暂停期间排队任务验证" },
    });
    expect(msgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    // Worker pollOnce receives "pause" directive, enters local paused state, and refuses to claim
    const pausedPoll = await worker.pollOnce();
    expect(pausedPoll.claimed).toBe(false);
    expect(pausedPoll.status).toBe("paused");
    expect(receivedDirectives).toContain("pause");
    expect(controlPlane.getStatusSnapshot().paused_locally).toBe(true);
    expect(controlPlane.getStatusSnapshot().active_polling_timers_count).toBe(0);

    const statusWhilePaused = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/runner/status",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformRunnerStatusView;
    expect(statusWhilePaused.paused).toBe(true);
    expect(statusWhilePaused.active_jobs.some((j) => j.status === "queued")).toBe(
      true,
    );

    // 3. Trigger resume from Web control plane
    const resumeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: { "x-actor-handle": "alice" },
      body: { action: "resume" },
    });
    expect(resumeRes.status).toBe(200);
    expect((resumeRes.body as PlatformRunnerControlResult).paused).toBe(false);

    // Worker pollOnce polls lightweight /poll-control, syncs "resume", and immediately claims & runs queued job!
    const resumedPoll = await worker.pollOnce();
    expect(receivedDirectives).toContain("resume");
    expect(controlPlane.getStatusSnapshot().paused_locally).toBe(false);
    expect(resumedPoll.claimed).toBe(true);
    expect(resumedPoll.status).toBe("completed");

    const threadMsgs = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as { messages: readonly PlatformMessageView[] };
    expect(
      threadMsgs.messages.some((m) =>
        m.body.includes("恢复接单后已顺利完成排队任务！"),
      ),
    ).toBe(true);
  });

  it("2) executes global emergency_stop in <1.5s, simultaneously aborting active local OAR turn, slow Cloud SSE stream, and notifying local supervisor", async () => {
    const workspacesDir = createTempDir("estop-ws");
    const devCred = "bcc_v09_s4_estop";

    let resolveCloudStarted!: () => void;
    const cloudStartedPromise = new Promise<void>((resolve) => {
      resolveCloudStarted = resolve;
    });
    let cloudSignalAborted = false;

    const slowCloudFetch: typeof fetch = (_input, init) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"content":"云端部分输出..."}}]}\n\n',
            ),
          );
          resolveCloudStarted();
          init?.signal?.addEventListener(
            "abort",
            () => {
              cloudSignalAborted = true;
              try {
                controller.error(new DOMException("Aborted", "AbortError"));
              } catch {
                // Stream already closed
              }
            },
            { once: true },
          );
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
      );
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: slowCloudFetch,
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s4_estop",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred);

    // Configure DeepSeek provider so @deepseek_analyst runs live slow SSE stream
    const cfgProv = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_deepseek",
      headers: { "x-actor-handle": "alice" },
      body: { api_key: "sk-test-estop-cloud-key" },
    });
    expect(cfgProv.status).toBe(200);

    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      deployment_url: "http://botcamp.local",
      device_id: "dev_v09_s4_estop",
      initial_cloud_online: true,
    });

    let resolveLocalEntered!: () => void;
    const localEnteredPromise = new Promise<void>((resolve) => {
      resolveLocalEntered = resolve;
    });
    let localTurnAborted = false;
    let supervisorEmergencyStopped = false;

    const worker = new LocalBotJobWorker({
      apiUrl: "http://botcamp.local",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      onControlDirective: async (directive) => {
        if (directive === "emergency_stop") {
          worker.abortAllActiveJobs("remote_emergency_stop");
          await controlPlane.triggerEmergencyStop("remote_emergency_stop");
          supervisorEmergencyStopped = true;
        }
      },
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-v09-s4-slow",
          onTurn: ({ signal }) =>
            new Promise<string>((resolve) => {
              resolveLocalEntered();
              signal?.addEventListener(
                "abort",
                () => {
                  localTurnAborted = true;
                  resolve("aborted");
                },
                { once: true },
              );
            }),
        }),
      },
    });

    // Launch BOTH a local OAR task and a slow cloud API SSE stream in parallel
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
      headers: { "x-actor-handle": "alice" },
      body: { body: "/task 耗时本地分析任务" },
    });

    const dmDeepseek = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: { "x-actor-handle": "alice" },
        body: { thread_kind: "direct", target_handle: "deepseek_analyst" },
      })
    ).body as { thread: { thread_id: string } };

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${dmDeepseek.thread.thread_id}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "请输出一份长篇调研报告" },
    });

    // Start claiming the local OAR job while the cloud SSE stream is open
    const workerPollPromise = worker.pollOnce();
    await Promise.all([localEnteredPromise, cloudStartedPromise]);

    // Trigger global emergency_stop!
    const startedAt = Date.now();
    const estopRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: { "x-actor-handle": "alice" },
      body: { action: "emergency_stop", reason: "operator_kill_switch" },
    });
    expect(estopRes.status).toBe(200);
    const estopBody = estopRes.body as PlatformRunnerControlResult;
    expect(estopBody.ok).toBe(true);
    expect(estopBody.action).toBe("emergency_stop");
    expect(estopBody.stopped_job_count).toBeGreaterThanOrEqual(1);
    expect(estopBody.stopped_cloud_count).toBeGreaterThanOrEqual(1);

    const workerOutcome = await workerPollPromise;
    await gateway.botOrchestrator.waitForIdle();
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1_500);
    expect(workerOutcome.status).toBe("stopped");
    expect(localTurnAborted).toBe(true);
    expect(cloudSignalAborted).toBe(true);
    expect(supervisorEmergencyStopped).toBe(true);

    // Verify both workspace tasks converged to `stopped` and messages converged to `final` with emergency marker
    const wsTasks = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/workspace/tasks",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as { items: readonly WorkspaceTaskView[] };
    const stoppedTasks = wsTasks.items.filter((t) => t.status === "stopped");
    expect(stoppedTasks.length).toBeGreaterThanOrEqual(2);

    const cloudMsgs = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${dmDeepseek.thread.thread_id}/messages`,
        headers: { "x-actor-handle": "alice" },
      })
    ).body as { messages: readonly PlatformMessageView[] };
    const cloudBotMsg = cloudMsgs.messages.find(
      (m) => m.sender.handle === "deepseek_analyst",
    );
    expect(cloudBotMsg?.streaming_state).toBe("final");
    expect(cloudBotMsg?.body).toContain("_[已触发紧急停止]_");
  });

  it("3) dispatches reprobe directive to online Runner and updates runtime inspection state (and honestly reports queued=false when offline)", async () => {
    const workspacesDir = createTempDir("reprobe-ws");
    const devCred = "bcc_v09_s4_reprobe";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s4_reprobe",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    // Offline reprobe honestly reports queued = false
    const offlineReprobe = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/runner/control",
        headers: { "x-actor-handle": "alice" },
        body: { action: "reprobe" },
      })
    ).body as PlatformRunnerControlResult;
    expect(offlineReprobe.ok).toBe(true);
    expect(offlineReprobe.queued).toBe(false);

    // Runner comes online with claude = needs_login
    await sendRunnerHeartbeat(gateway, devCred, {
      inspections: [
        { family: "antigravity", state: "available", version: "1.6.0" },
        { family: "claude", state: "needs_login", version: "2.1.0" },
      ],
    });

    const onlineReprobe = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/runner/control",
        headers: { "x-actor-handle": "alice" },
        body: { action: "reprobe" },
      })
    ).body as PlatformRunnerControlResult;
    expect(onlineReprobe.ok).toBe(true);
    expect(onlineReprobe.queued).toBe(true);

    let reprobed = false;
    const worker = new LocalBotJobWorker({
      apiUrl: "http://botcamp.local",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      onControlDirective: async (directive) => {
        if (directive === "reprobe") {
          reprobed = true;
          await sendRunnerHeartbeat(gateway, devCred, {
            inspections: [
              { family: "antigravity", state: "available", version: "1.6.0" },
              { family: "claude", state: "available", version: "2.1.0" },
            ],
          });
        }
      },
    });

    await worker.pollOnce();
    expect(reprobed).toBe(true);

    const statusAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/runner/status",
        headers: { "x-actor-handle": "alice" },
      })
    ).body as PlatformRunnerStatusView;
    const claudeInsp = statusAfter.local_oar_runtimes.find(
      (r) => r.connector_id === "oar-claude-local",
    );
    expect(claudeInsp?.state).toBe("available");
  });

  it("4) verifies provider & bot one-click connectivity self-test with zero plaintext API key leakage and accurate local_oar diagnostics", async () => {
    const devCred = "bcc_v09_s4_selftest";
    let cloudMode: "auth_error" | "ok" = "auth_error";

    const mockCloudFetch: typeof fetch = async () => {
      await delayMs(8);
      if (cloudMode === "auth_error") {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Incorrect API key provided: sk-secret-xyz-99887766 (Authorization: Bearer sk-secret-xyz-99887766)",
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: mockCloudFetch,
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s4_selftest",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    // 4a. Missing API key -> structured 200 missing_api_key (never 500)
    const missingKeyRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers/prov_deepseek/test",
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(missingKeyRes.status).toBe(200);
    const missingKeyBody = missingKeyRes.body as CloudProviderTestResult;
    expect(missingKeyBody.ok).toBe(false);
    expect(missingKeyBody.state).toBe("missing_api_key");
    expect(missingKeyBody.latency_ms).toBe(0);

    // 4b. Upstream 401 echoing secret API key -> MUST be 100% masked/redacted!
    await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_deepseek",
      headers: { "x-actor-handle": "alice" },
      body: { api_key: "sk-secret-xyz-99887766" },
    });

    const authErrProv = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers/prov_deepseek/test",
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(authErrProv.status).toBe(200);
    const authErrProvBody = authErrProv.body as CloudProviderTestResult;
    expect(authErrProvBody.ok).toBe(false);
    expect(authErrProvBody.state).toBe("error");
    expect(authErrProvBody.latency_ms).toBeGreaterThanOrEqual(1);
    const serializedProvErr = JSON.stringify(authErrProvBody);
    expect(serializedProvErr).not.toContain("sk-secret-xyz");
    expect(serializedProvErr).not.toContain("99887766");

    const authErrBot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/deepseek_analyst/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as BotSelfTestResult;
    expect(authErrBot.ok).toBe(false);
    expect(authErrBot.engine).toBe("cloud_api");
    expect(JSON.stringify(authErrBot)).not.toContain("sk-secret-xyz");

    // 4c. Live Cloud Success (both saved provider, unsaved /providers/test, and Cloud Bot)
    cloudMode = "ok";
    const okProv = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/ai/providers/prov_deepseek/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as CloudProviderTestResult;
    expect(okProv.ok).toBe(true);
    expect(okProv.state).toBe("available");
    expect(okProv.latency_ms).toBeGreaterThanOrEqual(1);
    expect(okProv.reply_preview).toBe("OK");

    const okPrecheck = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/ai/providers/test",
        headers: { "x-actor-handle": "alice" },
        body: {
          protocol: "openai_compatible",
          base_url: "https://api.example.com/v1",
          default_model: "gpt-4o-mini",
          api_key: "sk-precheck-key-12345",
        },
      })
    ).body as CloudProviderTestResult;
    expect(okPrecheck.ok).toBe(true);
    expect(okPrecheck.latency_ms).toBeGreaterThanOrEqual(1);

    const okCloudBot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/deepseek_analyst/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as BotSelfTestResult;
    expect(okCloudBot.ok).toBe(true);
    expect(okCloudBot.engine).toBe("cloud_api");
    expect(okCloudBot.reply_preview).toBe("OK");

    // 4d. Local OAR Bot Self-Test across offline -> needs_login -> available
    const offlineBot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/agy_coder/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as BotSelfTestResult;
    expect(offlineBot.ok).toBe(false);
    expect(offlineBot.engine).toBe("local_oar");
    expect(offlineBot.state).toBe("device_offline");
    expect(offlineBot.action_hint).toContain("pnpm start:runner");

    await sendRunnerHeartbeat(gateway, devCred, {
      inspections: [
        { family: "antigravity", state: "needs_login", version: "1.6.0" },
      ],
    });
    const needsLoginBot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/agy_coder/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as BotSelfTestResult;
    expect(needsLoginBot.ok).toBe(false);
    expect(needsLoginBot.state).toBe("needs_login");
    expect(needsLoginBot.action_hint).toContain("agy login");

    await sendRunnerHeartbeat(gateway, devCred, {
      inspections: [
        { family: "antigravity", state: "available", version: "1.6.0" },
      ],
    });
    const readyBot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/agy_coder/test",
        headers: { "x-actor-handle": "alice" },
        body: {},
      })
    ).body as BotSelfTestResult;
    expect(readyBot.ok).toBe(true);
    expect(readyBot.state).toBe("available");
    expect(readyBot.runtime_version).toBe("1.6.0");
  });

  it("5) exposes all Step N4 React UI data-testid anchors and freshly built web bundle", () => {
    const railRaw = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps",
        "web",
        "src",
        "client",
        "components",
        "GlobalRail.tsx",
      ),
      "utf8",
    );
    const modalsRaw = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps",
        "web",
        "src",
        "client",
        "components",
        "Modals.tsx",
      ),
      "utf8",
    );
    const dirRaw = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps",
        "web",
        "src",
        "client",
        "components",
        "DirectoryStage.tsx",
      ),
      "utf8",
    );
    const drawerRaw = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps",
        "web",
        "src",
        "client",
        "components",
        "InspectorDrawer.tsx",
      ),
      "utf8",
    );

    expect(railRaw).toContain('data-testid="runner-indicator"');
    for (const id of [
      "runner-control-modal",
      "runner-toggle-pause-btn",
      "runner-emergency-stop-btn",
      "runner-reprobe-btn",
    ]) {
      expect(modalsRaw).toContain(`data-testid="${id}"`);
    }
    expect(dirRaw).toContain('data-testid="test-provider-btn"');
    expect(dirRaw).toContain('data-testid="test-bot-btn"');
    expect(drawerRaw).toContain('data-testid="test-bot-btn"');
    expect(
      fs.existsSync(
        path.join(REPO_ROOT, "apps", "web", "dist", "client", "index.html"),
      ),
    ).toBe(true);
  });
});
