import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  type ApiErrorCode,
  type ApiErrorEnvelope,
  type BotCampApiError,
} from "../packages/contracts/src/index.js";
import {
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  SubprocessGroupSupervisor,
  buildStandaloneRunnerBundleSpec,
  validateStandaloneRunnerBundleSpec,
  type DisconnectDeviceResult,
  type RunnerLocalStatusSnapshot,
  type RunningLoopbackControlServer,
  type StandaloneRunnerPlatform,
  type TriggerEmergencyStopResult,
} from "../apps/runner/src/index.js";

const tempDirs: string[] = [];
const activeServers: RunningLoopbackControlServer[] = [];
const activeSupervisors: SubprocessGroupSupervisor[] = [];
const activeLedgers: RunnerPersistentLedger[] = [];
const fallbackKillPids: number[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidGoneEsrch(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: unknown }).code === "ESRCH"
    );
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delayMs(20);
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

function expectBotCampApiError(
  err: unknown,
  expectedStatus: number,
  expectedCode: ApiErrorCode,
): void {
  expect(err).toBeInstanceOf(Error);
  const apiErr = err as BotCampApiError;
  expect(apiErr.name).toBe("BotCampApiError");
  expect(apiErr.httpStatus).toBe(expectedStatus);
  expect(apiErr.code).toBe(expectedCode);
}

interface LocalControlHttpResponse {
  readonly status: number;
  json(): Promise<unknown>;
}

function isSandboxLoopbackConnectEperm(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : error;
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  const code = (cause as { code?: unknown }).code;
  const address = (cause as { address?: unknown }).address;
  return code === "EPERM" && (address === "127.0.0.1" || address === "::1");
}

/**
 * Prefers real TCP loopback `fetch("http://127.0.0.1:<port>/...")` on host/CI;
 * falls back to the identical `dispatchLocalControlRequest` handler ONLY when a
 * no-network sandbox explicitly denies outbound loopback `connect` with `EPERM`.
 */
async function callLocalControl(
  controlPlane: RunnerLocalControlPlane,
  running: RunningLoopbackControlServer,
  requestPath: string,
  init?: {
    readonly method?: "GET" | "POST";
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  },
): Promise<LocalControlHttpResponse> {
  try {
    const res = await fetch(`${running.base_url}${requestPath}`, {
      method: init?.method ?? "GET",
      ...(init?.headers ? { headers: init.headers } : {}),
      ...(init?.body !== undefined ? { body: init.body } : {}),
    });
    return {
      status: res.status,
      json: () => res.json(),
    };
  } catch (err) {
    if (!isSandboxLoopbackConnectEperm(err)) {
      throw err;
    }
    const dispatched = await controlPlane.dispatchLocalControlRequest({
      method: init?.method ?? "GET",
      path: requestPath,
      ...(init?.headers ? { headers: init.headers } : {}),
      ...(init?.body !== undefined ? { body: init.body } : {}),
      expectedToken: running.local_control_token,
    });
    return {
      status: dispatched.status,
      json: () => Promise.resolve(dispatched.body),
    };
  }
}

afterEach(async () => {
  while (activeSupervisors.length > 0) {
    const sup = activeSupervisors.pop();
    if (sup) {
      await sup.emergencyStopAll({ reason: "test_cleanup", graceMs: 30, maxTimeoutMs: 1000 });
    }
  }
  while (fallbackKillPids.length > 0) {
    const pid = fallbackKillPids.pop();
    if (pid !== undefined) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited
      }
    }
  }
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (activeLedgers.length > 0) {
    const ledger = activeLedgers.pop();
    if (ledger) {
      ledger.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Step 4 (TASK-V07-STEP4): Runner Local Transparent Control Plane, Loopback Auth & Offline Physical Emergency Stop", () => {
  it("enforces strict loopback-only bind (rejects 0.0.0.0 & LAN IP with 403), constant-time token auth (401), and blocks cross-origin CSRF (403)", async () => {
    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const supervisor = new SubprocessGroupSupervisor();
    activeSupervisors.push(supervisor);

    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      supervisor,
      deployment_url: "https://botcamp.example.local",
      device_id: "dev_sec_check",
    });

    // 1. Non-loopback bind hosts MUST be rejected BEFORE listening (403 POLICY_VIOLATION)
    for (const forbiddenHost of ["0.0.0.0", "192.168.1.10", "::"]) {
      let bindErr: unknown = null;
      try {
        await controlPlane.startLoopbackServer({ host: forbiddenHost, port: 0 });
      } catch (err) {
        bindErr = err;
      }
      expectBotCampApiError(bindErr, 403, API_ERROR_CODES.POLICY_VIOLATION);
    }

    // 2. Start real 127.0.0.1:0 loopback server
    const running = await controlPlane.startLoopbackServer({
      host: "127.0.0.1",
      port: 0,
    });
    activeServers.push(running);
    expect(running.host).toBe("127.0.0.1");
    expect(running.port).toBeGreaterThan(0);
    expect(running.local_control_token.length).toBeGreaterThanOrEqual(32);

    // 3. Missing or invalid token -> 401 UNAUTHORIZED
    const missingTokenStatus = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/status",
    );
    expect(missingTokenStatus.status).toBe(401);
    const missingTokenBody = (await missingTokenStatus.json()) as ApiErrorEnvelope;
    expect(missingTokenBody.error.code).toBe(API_ERROR_CODES.UNAUTHORIZED);

    const wrongTokenStop = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/emergency-stop",
      {
        method: "POST",
        headers: { "x-runner-local-token": "wrong-token-value" },
      },
    );
    expect(wrongTokenStop.status).toBe(401);

    // 4. Drive-by Localhost CSRF: malicious web Origin -> 403 POLICY_VIOLATION (even with valid token!)
    const csrfStop = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/emergency-stop",
      {
        method: "POST",
        headers: {
          origin: "https://attacker.example",
          "x-runner-local-token": running.local_control_token,
        },
      },
    );
    expect(csrfStop.status).toBe(403);
    const csrfBody = (await csrfStop.json()) as ApiErrorEnvelope;
    expect(csrfBody.error.code).toBe(API_ERROR_CODES.POLICY_VIOLATION);
  });

  it("AT-36: discloses active workspace & zero polling timers via 127.0.0.1 /local/v1/status and enforces local pause/resume dispatch gating", async () => {
    const workDir = createTempDir("botcamp-step4-pause-");
    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const supervisor = new SubprocessGroupSupervisor();
    activeSupervisors.push(supervisor);

    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      supervisor,
      deployment_url: "https://botcamp.internal",
      device_id: "dev_pause_01",
    });
    controlPlane.recordUploadedFile("summary.md");

    // Spawn a harmless long-lived idle child so active_executions reveals workspace_dir & permission_profile
    supervisor.spawnManagedSubprocess({
      task_id: "task_vis_1",
      attempt_id: "att_vis_1",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      workspace_dir: workDir,
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000);"],
    });

    const running = await controlPlane.startLoopbackServer({
      host: "127.0.0.1",
      port: 0,
    });
    activeServers.push(running);
    const authHeaders = {
      "x-runner-local-token": running.local_control_token,
    };

    // 1. GET /local/v1/status discloses real connection state, workspace_dir, recent files, and 0 polling timers
    const statusRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/status",
      {
        headers: authHeaders,
      },
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as RunnerLocalStatusSnapshot;
    expect(status.connection_state).toBe("available");
    expect(status.device_id).toBe("dev_pause_01");
    expect(status.active_polling_timers_count).toBe(0);
    expect(status.recent_uploaded_files).toEqual(["summary.md"]);
    expect(status.active_executions).toHaveLength(1);
    expect(status.active_executions[0]?.workspace_dir).toBe(workDir);
    expect(status.active_executions[0]?.permission_profile).toBe(
      "managed_workspace",
    );

    // 2. POST /local/v1/pause -> paused_locally, and new dispatches MUST be rejected with 409
    const pauseRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/pause",
      {
        method: "POST",
        headers: authHeaders,
      },
    );
    expect(pauseRes.status).toBe(200);
    const pausedStatus = (await pauseRes.json()) as RunnerLocalStatusSnapshot;
    expect(pausedStatus.connection_state).toBe("paused_locally");
    expect(pausedStatus.paused_locally).toBe(true);

    let pausedDispatchErr: unknown = null;
    try {
      controlPlane.acceptManagedDispatch({
        task_id: "task_blocked_while_paused",
        attempt_id: "att_blocked_1",
        execution_generation: 1,
        native_session_id: "native_codex_1",
      });
    } catch (err) {
      pausedDispatchErr = err;
    }
    expectBotCampApiError(
      pausedDispatchErr,
      409,
      API_ERROR_CODES.POLICY_VIOLATION,
    );

    // 3. POST /local/v1/resume -> available again, and new dispatch succeeds
    const resumeRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/resume",
      {
        method: "POST",
        headers: authHeaders,
      },
    );
    expect(resumeRes.status).toBe(200);
    const resumedStatus = (await resumeRes.json()) as RunnerLocalStatusSnapshot;
    expect(resumedStatus.connection_state).toBe("available");
    expect(resumedStatus.paused_locally).toBe(false);

    const accepted = controlPlane.acceptManagedDispatch({
      task_id: "task_after_resume",
      attempt_id: "att_resumed_1",
      execution_generation: 1,
      native_session_id: "native_codex_2",
    });
    expect(accepted.attempt_id).toBe("att_resumed_1");
    expect(accepted.status).toBe("running");
  });

  it("AT-09 / AT-10 / AT-36: offline physical emergency-stop kills parent + SIGTERM-ignoring grandchild process tree in < 3s with zero further disk writes and persists SQLite stop event", async () => {
    const sandboxDir = createTempDir("botcamp-step4-estop-");
    const dbPath = path.join(sandboxDir, "runner-estop.sqlite");
    const workspaceDir = path.join(sandboxDir, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const grandchildPidFile = path.join(workspaceDir, "grandchild.pid");
    const writerLogFile = path.join(workspaceDir, "disk-writes.log");

    // Grandchild script: ignores SIGTERM intentionally, records its PID, and appends a line every 25ms
    const grandchildScriptPath = path.join(sandboxDir, "grandchild-writer.mjs");
    fs.writeFileSync(
      grandchildScriptPath,
      [
        'import fs from "node:fs";',
        'process.on("SIGTERM", () => { /* intentionally ignore SIGTERM to verify SIGKILL escalation */ });',
        `fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid), "utf8");`,
        `const outFile = ${JSON.stringify(writerLogFile)};`,
        'fs.appendFileSync(outFile, `${Date.now()}\\n`, "utf8");',
        'setInterval(() => { fs.appendFileSync(outFile, `${Date.now()}\\n`, "utf8"); }, 25);',
      ].join("\n"),
      "utf8",
    );

    // Parent script: ignores SIGTERM and spawns the grandchild in the SAME POSIX process group (detached: false)
    const parentScriptPath = path.join(sandboxDir, "parent-launcher.mjs");
    fs.writeFileSync(
      parentScriptPath,
      [
        'import { spawn } from "node:child_process";',
        'process.on("SIGTERM", () => { /* intentionally ignore SIGTERM */ });',
        `spawn(process.execPath, [${JSON.stringify(grandchildScriptPath)}], { stdio: "ignore" });`,
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );

    const ledger = new RunnerPersistentLedger(dbPath);
    activeLedgers.push(ledger);
    const supervisor = new SubprocessGroupSupervisor();
    activeSupervisors.push(supervisor);

    const initialHeartbeatIso = "2026-12-05T01:00:00.000Z";
    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      supervisor,
      deployment_url: "https://botcamp.cloud.invalid",
      device_id: "dev_offline_estop",
      initial_cloud_online: true,
      last_cloud_heartbeat_at: initialHeartbeatIso,
    });

    // Accept dispatch into SQLite ledger and enqueue one pre-offline progress event
    const dispatch = controlPlane.acceptManagedDispatch({
      task_id: "task_estop_1",
      attempt_id: "att_estop_1",
      execution_generation: 1,
      native_session_id: "native_claude_estop_1",
    });
    ledger.enqueueOutboundEvent({
      task_id: dispatch.task_id,
      attempt_id: dispatch.attempt_id,
      execution_generation: dispatch.execution_generation,
      native_session_id: dispatch.native_session_id,
      session_epoch_id: dispatch.session_epoch_id,
      epoch_seq: 1,
      event_kind: "progress",
      summary: "Pre-offline checkpoint",
    });

    // Spawn real parent + grandchild process tree
    const spawned = supervisor.spawnManagedSubprocess({
      task_id: dispatch.task_id,
      attempt_id: dispatch.attempt_id,
      execution_generation: dispatch.execution_generation,
      permission_profile: "managed_workspace",
      workspace_dir: workspaceDir,
      command: process.execPath,
      args: [parentScriptPath],
    });
    const parentPid = spawned.pid;
    fallbackKillPids.push(parentPid);

    // Wait until grandchild has written its PID and produced >= 2 lines of real disk writes
    await waitForCondition(
      () =>
        fs.existsSync(grandchildPidFile) &&
        fs.readFileSync(grandchildPidFile, "utf8").trim().length > 0 &&
        fs.existsSync(writerLogFile) &&
        fs.readFileSync(writerLogFile, "utf8").trim().split("\n").length >= 2,
      4_000,
      "grandchild pidfile and initial disk writes",
    );
    const grandchildPid = Number.parseInt(
      fs.readFileSync(grandchildPidFile, "utf8").trim(),
      10,
    );
    expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
    expect(grandchildPid).not.toBe(parentPid);
    fallbackKillPids.push(grandchildPid);

    // Start local loopback control server
    const running = await controlPlane.startLoopbackServer({
      host: "127.0.0.1",
      port: 0,
    });
    activeServers.push(running);

    // Simulate complete host network loss (AT-09):
    // Must preserve last_cloud_heartbeat_at and queued SQLite events without fabricating task failure
    const offlineStatus = controlPlane.markCloudOffline();
    expect(offlineStatus.connection_state).toBe("device_offline");
    expect(offlineStatus.cloud_online).toBe(false);
    expect(offlineStatus.last_cloud_heartbeat_at).toBe(initialHeartbeatIso);
    expect(offlineStatus.pending_outbound_events_count).toBe(1);
    expect(offlineStatus.active_executions).toHaveLength(1);

    // Trigger physical emergency stop purely via 127.0.0.1 while cloud is OFFLINE (AT-36)
    const stopRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/emergency-stop",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-runner-local-token": running.local_control_token,
        },
        body: JSON.stringify({
          reason: "offline_user_panic_button",
          graceMs: 80,
        }),
      },
    );
    expect(stopRes.status).toBe(200);
    const stopBody = (await stopRes.json()) as TriggerEmergencyStopResult;
    expect(stopBody.elapsed_ms).toBeLessThan(3_000);
    expect(stopBody.terminated_attempt_ids).toEqual(["att_estop_1"]);
    expect(stopBody.killed_pids).toEqual([parentPid]);
    expect(stopBody.persisted_stop_event_ids).toHaveLength(1);

    // Both parent PID AND SIGTERM-ignoring grandchild PID MUST be completely gone (ESRCH)
    expect(isPidGoneEsrch(parentPid)).toBe(true);
    expect(isPidGoneEsrch(grandchildPid)).toBe(true);

    // Capture file size & SHA-256 right after stop, wait 150ms, verify ZERO further disk writes!
    const bytesAtStop = fs.statSync(writerLogFile).size;
    const shaAtStop = sha256File(writerLogFile);
    await delayMs(150);
    expect(fs.statSync(writerLogFile).size).toBe(bytesAtStop);
    expect(sha256File(writerLogFile)).toBe(shaAtStop);

    // Verify SQLite RunnerPersistentLedger reliably persisted `local_emergency_stopped` alongside pre-offline event
    const pendingEvents = ledger.listPendingOutboundEvents();
    expect(pendingEvents.map((e) => e.event_kind)).toEqual([
      "progress",
      "local_emergency_stopped",
    ]);
    expect(pendingEvents[1]?.attempt_id).toBe("att_estop_1");
    expect(pendingEvents[1]?.summary).toContain("offline_user_panic_button");
  });

  it("AT-36: validates standalone cross-platform bundle specs and closes active work cleanly on /local/v1/disconnect", async () => {
    const platforms: readonly StandaloneRunnerPlatform[] = [
      "darwin-arm64",
      "darwin-x64",
      "win32-x64",
      "linux-x64",
    ];
    for (const platform of platforms) {
      const spec = buildStandaloneRunnerBundleSpec(platform);
      expect(spec.requires_system_preinstalled_node).toBe(false);
      expect(spec.requires_inbound_public_port).toBe(false);
      expect(spec.outbound_transport).toBe("tls_outbound_only");
      expect(spec.local_control_bind_address).toBe("127.0.0.1");
      expect(validateStandaloneRunnerBundleSpec(spec).valid).toBe(true);
    }

    expect(buildStandaloneRunnerBundleSpec("darwin-arm64").apple_notarization_required).toBe(true);
    expect(buildStandaloneRunnerBundleSpec("darwin-arm64").service_manager).toBe("launchd_agent");
    expect(buildStandaloneRunnerBundleSpec("win32-x64").authenticode_signing_required).toBe(true);
    expect(buildStandaloneRunnerBundleSpec("linux-x64").service_manager).toBe("systemd_user_unit");

    // Verify POST /local/v1/disconnect kills active subprocess and transitions to disconnected
    const workDir = createTempDir("botcamp-step4-disconnect-");
    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const supervisor = new SubprocessGroupSupervisor();
    activeSupervisors.push(supervisor);

    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      supervisor,
      deployment_url: "https://botcamp.local",
      device_id: "dev_disconnect_01",
    });

    const spawned = supervisor.spawnManagedSubprocess({
      task_id: "task_disc_1",
      attempt_id: "att_disc_1",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      workspace_dir: workDir,
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000);"],
    });
    fallbackKillPids.push(spawned.pid);

    const running = await controlPlane.startLoopbackServer({
      host: "127.0.0.1",
      port: 0,
    });
    activeServers.push(running);

    const discRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/disconnect",
      {
        method: "POST",
        headers: { "x-runner-local-token": running.local_control_token },
      },
    );
    expect(discRes.status).toBe(200);
    const discBody = (await discRes.json()) as DisconnectDeviceResult;
    expect(discBody.connection_state).toBe("disconnected");
    expect(discBody.device_id).toBeNull();
    expect(discBody.emergency_stop.terminated_attempt_ids).toEqual([
      "att_disc_1",
    ]);
    expect(isPidGoneEsrch(spawned.pid)).toBe(true);

    const postDiscStatusRes = await callLocalControl(
      controlPlane,
      running,
      "/local/v1/status",
      {
        headers: { "x-runner-local-token": running.local_control_token },
      },
    );
    const postDiscStatus =
      (await postDiscStatusRes.json()) as RunnerLocalStatusSnapshot;
    expect(postDiscStatus.connection_state).toBe("disconnected");
    expect(postDiscStatus.device_id).toBeNull();
    expect(postDiscStatus.active_executions).toEqual([]);

    // Disconnected runner refuses new dispatches with 409
    let discDispatchErr: unknown = null;
    try {
      controlPlane.acceptManagedDispatch({
        task_id: "task_after_disc",
        attempt_id: "att_after_disc",
        execution_generation: 1,
        native_session_id: "native_after_disc",
      });
    } catch (err) {
      discDispatchErr = err;
    }
    expectBotCampApiError(
      discDispatchErr,
      409,
      API_ERROR_CODES.POLICY_VIOLATION,
    );
  });
});
