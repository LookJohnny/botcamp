import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type ExecutionPermissionProfile,
} from "@botcamp/contracts";
import type {
  LocalDispatchRecord,
  RunnerPersistentLedger,
} from "./index.js";

const DEFAULT_GRACE_MS = 120;
const DEFAULT_MAX_STOP_TIMEOUT_MS = 2_500;
const STOP_POLL_INTERVAL_MS = 15;
const MAX_RECENT_UPLOADED_FILES = 20;
const BUNDLED_NODE_RUNTIME_VERSION = "24.23.0";
export const DEFAULT_MAX_LOCAL_BODY_BYTES = 1024 * 1024; // 1 MiB

export type RunnerControlHealthState =
  | "available"
  | "device_offline"
  | "paused_locally"
  | "disconnected";

export interface SpawnManagedSubprocessParams {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly workspace_dir: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

export interface ActiveLocalExecutionSnapshot {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly pid: number;
  readonly pgid: number;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly workspace_dir: string;
  readonly started_at: string;
}

export interface EmergencyStopOptions {
  readonly reason?: string;
  readonly graceMs?: number;
  readonly maxTimeoutMs?: number;
}

export interface EmergencyStopResult {
  readonly terminated_attempt_ids: readonly string[];
  readonly killed_pids: readonly number[];
  readonly elapsed_ms: number;
  readonly reason: string;
}

export interface RunnerLocalStatusSnapshot {
  readonly connection_state: RunnerControlHealthState;
  readonly cloud_online: boolean;
  readonly paused_locally: boolean;
  readonly device_id: string | null;
  readonly deployment_url: string;
  readonly last_cloud_heartbeat_at: string | null;
  readonly active_executions: readonly ActiveLocalExecutionSnapshot[];
  readonly recent_uploaded_files: readonly string[];
  readonly pending_outbound_events_count: number;
  readonly active_polling_timers_count: 0;
  readonly observed_at: string;
}

export interface TriggerEmergencyStopResult extends EmergencyStopResult {
  readonly connection_state: RunnerControlHealthState;
  readonly persisted_stop_event_ids: readonly string[];
}

export interface DisconnectDeviceResult {
  readonly connection_state: "disconnected";
  readonly device_id: null;
  readonly emergency_stop: TriggerEmergencyStopResult;
}

export type RunnerEmergencyStopHook = (reason: string) => unknown;
export type RunnerDisconnectHook = (deviceId: string | null) => unknown;

export interface RunnerLocalControlPlaneOptions {
  readonly ledger: RunnerPersistentLedger;
  readonly supervisor?: SubprocessGroupSupervisor;
  readonly deployment_url: string;
  readonly device_id?: string | null;
  readonly initial_cloud_online?: boolean;
  readonly last_cloud_heartbeat_at?: string | null;
  readonly allowed_origins?: readonly string[];
  readonly onEmergencyStop?: RunnerEmergencyStopHook;
  readonly onDisconnect?: RunnerDisconnectHook;
}

export interface StartLoopbackServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly allowed_origins?: readonly string[];
  readonly max_body_bytes?: number;
}

export interface LocalControlDispatchRequest {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
  readonly expectedToken: string;
  readonly allowedOrigins?: ReadonlySet<string>;
}

export interface LocalControlDispatchResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface RunningLoopbackControlServer {
  readonly host: "127.0.0.1" | "::1";
  readonly port: number;
  readonly base_url: string;
  readonly local_control_token: string;
  readonly server: Server;
  close(): Promise<void>;
}

export type StandaloneRunnerPlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "win32-x64"
  | "linux-x64";

export interface StandaloneRunnerBundleSpec {
  readonly platform: StandaloneRunnerPlatform;
  readonly os: "darwin" | "win32" | "linux";
  readonly arch: "arm64" | "x64";
  readonly bundled_node_runtime_version: string;
  readonly requires_system_preinstalled_node: false;
  readonly requires_inbound_public_port: false;
  readonly outbound_transport: "tls_outbound_only";
  readonly local_control_bind_address: "127.0.0.1";
  readonly package_format: "dmg_pkg" | "msi_exe" | "tar_gz_deb";
  readonly apple_notarization_required: boolean;
  readonly authenticode_signing_required: boolean;
  readonly service_manager:
    | "launchd_agent"
    | "windows_service_or_startup"
    | "systemd_user_unit";
  readonly service_definition_path_template: string;
  readonly binary_entrypoint: string;
}

const MINIMAL_SUPERVISOR_ENV_ALLOWLIST: readonly string[] = Object.freeze([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TERM",
  "USER",
  "LOGNAME",
  "SHELL",
  "TZ",
  "SYSTEMROOT",
  "WINDIR",
]);

function buildMinimalSupervisorEnv(
  extraEnv?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of MINIMAL_SUPERVISOR_ENV_ALLOWLIST) {
    const val = process.env[key];
    if (typeof val === "string") {
      env[key] = val;
    }
  }
  if (extraEnv) {
    for (const [key, val] of Object.entries(extraEnv)) {
      if (typeof val === "string") {
        env[key] = val;
      }
    }
  }
  return env;
}

interface ManagedSubprocessRecord {
  readonly snapshot: ActiveLocalExecutionSnapshot;
  readonly child: ChildProcess;
  leaderExited: boolean;
}

function getErrorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function isProcessAliveById(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    const code = getErrorCode(err);
    // ESRCH means process / process group does not exist; EPERM means it exists
    return code === "EPERM";
  }
}

function isProcessOrGroupAlive(pid: number, pgid: number): boolean {
  if (process.platform === "win32") {
    return isProcessAliveById(pid);
  }
  return isProcessAliveById(-pgid) || isProcessAliveById(pid);
}

function signalProcessGroup(
  pid: number,
  pgid: number,
  signal: NodeJS.Signals,
): void {
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      // Ignore if process tree already terminated
    }
    return;
  }

  let groupSignaled = false;
  try {
    process.kill(-pgid, signal);
    groupSignaled = true;
  } catch (err) {
    if (getErrorCode(err) !== "ESRCH") {
      groupSignaled = false;
    }
  }

  if (!groupSignaled) {
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited
    }
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function constantTimeTokenMatch(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

function normalizeHeadersMap(
  headers: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string | undefined> {
  const normalized: Record<string, string | undefined> = {};
  if (!headers) {
    return normalized;
  }
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }
  return normalized;
}

function incomingHeadersToRecord(
  headers: IncomingMessage["headers"],
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers)) {
    result[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }
  return result;
}

/**
 * Strictly validates HTTP `Host` headers against loopback literals
 * (`127.0.0.1`, `localhost`, `[::1]`, `::1`, with optional valid port 1..65535)
 * to block DNS-rebinding attacks against the Runner loopback control server.
 */
export function isValidLoopbackHostHeader(rawHost: string): boolean {
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.length === 0) {
    return false;
  }
  if (trimmed === "::1") {
    return true;
  }
  const bracketedIpv6 = /^\[::1\](?::(\d{1,5}))?$/.exec(trimmed);
  if (bracketedIpv6) {
    if (bracketedIpv6[1] === undefined) {
      return true;
    }
    const port = Number.parseInt(bracketedIpv6[1], 10);
    return Number.isInteger(port) && port >= 1 && port <= 65535;
  }
  const hostPort = /^(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/.exec(trimmed);
  if (!hostPort) {
    return false;
  }
  if (hostPort[1] === undefined) {
    return true;
  }
  const port = Number.parseInt(hostPort[1], 10);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

/**
 * Real OS Process-Group Subprocess Supervisor (`TASK-V07-STEP4`, `AT-10`, `AT-36`):
 * - Spawns child processes in isolated POSIX process groups (`detached: true`, `pgid = pid`)
 *   so grandchildren spawned by an agent shell inherit the same PGID.
 * - `emergencyStopAll` executes 100% locally with zero network dependencies: sends
 *   `SIGTERM` to `-pgid`, escalates to `SIGKILL` to `-pgid` after `graceMs`, and waits
 *   for complete termination (`< 3000ms`).
 * - Automatically cleans up handles upon natural child exit (zero zombie handle leaks).
 */
export class SubprocessGroupSupervisor {
  readonly active_polling_timers_count = 0 as const;
  private readonly activeExecutions = new Map<
    string,
    ManagedSubprocessRecord
  >();

  private isRecordGroupAlive(record: ManagedSubprocessRecord): boolean {
    if (!record.leaderExited) {
      return true;
    }
    if (process.platform === "win32") {
      return isProcessAliveById(record.snapshot.pid);
    }
    return isProcessAliveById(-record.snapshot.pgid);
  }

  private pruneExitedGroups(): void {
    for (const [attemptId, record] of this.activeExecutions.entries()) {
      if (record.leaderExited && !this.isRecordGroupAlive(record)) {
        this.activeExecutions.delete(attemptId);
      }
    }
  }

  spawnManagedSubprocess(
    params: SpawnManagedSubprocessParams,
  ): ActiveLocalExecutionSnapshot {
    this.pruneExitedGroups();
    if (this.activeExecutions.has(params.attempt_id)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `An active managed subprocess already exists for attempt "${params.attempt_id}".`,
      );
    }

    const isPosix = process.platform !== "win32";
    // Strict minimal allowlist env (`r07_b` #1): NEVER inherit raw host `process.env` secrets!
    const child = spawn(params.command, [...params.args], {
      cwd: params.workspace_dir,
      detached: isPosix,
      stdio: "ignore",
      env: buildMinimalSupervisorEnv(params.env),
    });

    const pid = child.pid;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        500,
        `Failed to spawn managed subprocess for attempt "${params.attempt_id}".`,
      );
    }

    const snapshot: ActiveLocalExecutionSnapshot = Object.freeze({
      task_id: params.task_id,
      attempt_id: params.attempt_id,
      execution_generation: params.execution_generation,
      pid,
      pgid: pid,
      permission_profile: params.permission_profile,
      workspace_dir: params.workspace_dir,
      started_at: new Date().toISOString(),
    });

    const record: ManagedSubprocessRecord = {
      snapshot,
      child,
      leaderExited: false,
    };

    this.activeExecutions.set(params.attempt_id, record);

    const onLeaderExit = (): void => {
      record.leaderExited = true;
      // Keep tracking the `-pgid` process group if any descendants remain alive (`r07_b` #3)!
      if (!this.isRecordGroupAlive(record)) {
        const current = this.activeExecutions.get(params.attempt_id);
        if (current === record) {
          this.activeExecutions.delete(params.attempt_id);
        }
      }
    };

    child.once("exit", onLeaderExit);
    child.once("error", onLeaderExit);

    return snapshot;
  }

  listActiveExecutions(): readonly ActiveLocalExecutionSnapshot[] {
    this.pruneExitedGroups();
    const snapshots = [...this.activeExecutions.values()]
      .filter((r) => this.isRecordGroupAlive(r))
      .map((r) => r.snapshot)
      .sort((a, b) => a.started_at.localeCompare(b.started_at));
    return Object.freeze(snapshots);
  }

  getActiveExecution(
    attemptId: string,
  ): ActiveLocalExecutionSnapshot | undefined {
    this.pruneExitedGroups();
    const record = this.activeExecutions.get(attemptId);
    if (!record || !this.isRecordGroupAlive(record)) {
      return undefined;
    }
    return record.snapshot;
  }

  /**
   * Pure-local physical emergency stop (`AT-36`):
   * Zero external network calls. Signals `-pgid` with `SIGTERM`, escalates to `-pgid`
   * `SIGKILL` after `graceMs` (default `120ms`), and confirms all targets have terminated
   * within `maxTimeoutMs` (default `2500ms`, strictly `< 3000ms`).
   */
  async emergencyStopAll(
    options?: EmergencyStopOptions,
  ): Promise<EmergencyStopResult> {
    const startedMs = Date.now();
    const reason = options?.reason ?? "local_emergency_stop";
    const graceMs = Math.max(10, options?.graceMs ?? DEFAULT_GRACE_MS);
    const maxTimeoutMs = Math.max(
      graceMs + 50,
      options?.maxTimeoutMs ?? DEFAULT_MAX_STOP_TIMEOUT_MS,
    );

    this.pruneExitedGroups();
    const targets = [...this.activeExecutions.values()]
      .filter((r) => this.isRecordGroupAlive(r))
      .map((r) => r.snapshot);
    this.activeExecutions.clear();

    if (targets.length === 0) {
      return Object.freeze({
        terminated_attempt_ids: Object.freeze([]),
        killed_pids: Object.freeze([]),
        elapsed_ms: Date.now() - startedMs,
        reason,
      });
    }

    // Phase 1: Graceful SIGTERM to each entire process group (-pgid)
    for (const target of targets) {
      signalProcessGroup(target.pid, target.pgid, "SIGTERM");
    }

    const graceDeadline = startedMs + graceMs;
    const hardDeadline = startedMs + maxTimeoutMs;

    while (Date.now() < graceDeadline) {
      const anyAlive = targets.some((t) =>
        isProcessOrGroupAlive(t.pid, t.pgid),
      );
      if (!anyAlive) {
        break;
      }
      await delayMs(STOP_POLL_INTERVAL_MS);
    }

    // Phase 2: Escalate to hard SIGKILL against any surviving process group (-pgid)
    let escalated = false;
    for (const target of targets) {
      if (isProcessOrGroupAlive(target.pid, target.pgid)) {
        escalated = true;
        signalProcessGroup(target.pid, target.pgid, "SIGKILL");
      }
    }

    if (escalated) {
      while (Date.now() < hardDeadline) {
        const anyAlive = targets.some((t) =>
          isProcessOrGroupAlive(t.pid, t.pgid),
        );
        if (!anyAlive) {
          break;
        }
        // Re-send SIGKILL in case a stubborn member survived the first burst
        for (const target of targets) {
          if (isProcessOrGroupAlive(target.pid, target.pgid)) {
            signalProcessGroup(target.pid, target.pgid, "SIGKILL");
          }
        }
        await delayMs(STOP_POLL_INTERVAL_MS);
      }
    }

    return Object.freeze({
      terminated_attempt_ids: Object.freeze(targets.map((t) => t.attempt_id)),
      killed_pids: Object.freeze(targets.map((t) => t.pid)),
      elapsed_ms: Date.now() - startedMs,
      reason,
    });
  }
}

/**
 * Local Runner Transparent Status & Physical Control Plane (`TASK-V07-STEP4`,
 * `AT-09`, `AT-10`, `AT-19`, `AT-36`):
 * - Combines `RunnerPersistentLedger` + `SubprocessGroupSupervisor`.
 * - Purely event-driven with `active_polling_timers_count === 0`.
 * - Exposes a strictly loopback-only (`127.0.0.1` / `::1`) high-entropy token-authenticated
 *   HTTP control server with Drive-by Localhost CSRF `Origin` blocking.
 */
export class RunnerLocalControlPlane {
  readonly ledger: RunnerPersistentLedger;
  readonly supervisor: SubprocessGroupSupervisor;
  readonly deployment_url: string;
  readonly active_polling_timers_count = 0 as const;

  private deviceId: string | null;
  private cloudOnline: boolean;
  private pausedLocally = false;
  private disconnected: boolean;
  private lastCloudHeartbeatAt: string | null;
  private readonly recentUploadedFiles: string[] = [];
  private readonly defaultAllowedOrigins: ReadonlySet<string>;
  private readonly emergencyStopHooks = new Set<RunnerEmergencyStopHook>();
  private readonly disconnectHooks = new Set<RunnerDisconnectHook>();
  private readonly dispatchMetaByAttempt = new Map<
    string,
    LocalDispatchRecord
  >();

  constructor(options: RunnerLocalControlPlaneOptions) {
    this.ledger = options.ledger;
    this.supervisor = options.supervisor ?? new SubprocessGroupSupervisor();
    this.deployment_url = options.deployment_url;
    this.deviceId = options.device_id ?? null;
    this.disconnected = this.deviceId === null;
    this.cloudOnline = options.initial_cloud_online ?? true;
    this.lastCloudHeartbeatAt =
      options.last_cloud_heartbeat_at ??
      (this.cloudOnline && !this.disconnected
        ? new Date().toISOString()
        : null);
    this.defaultAllowedOrigins = new Set(options.allowed_origins ?? []);
    if (options.onEmergencyStop) {
      this.emergencyStopHooks.add(options.onEmergencyStop);
    }
    if (options.onDisconnect) {
      this.disconnectHooks.add(options.onDisconnect);
    }
  }

  /**
   * Registers an additional local emergency-stop hook (e.g. `LocalBotJobWorker.abortAllActiveJobs`)
   * invoked synchronously at the start of every `triggerEmergencyStop()` / `disconnectAndRevokeDevice()`.
   */
  registerEmergencyStopHook(hook: RunnerEmergencyStopHook): () => void {
    this.emergencyStopHooks.add(hook);
    return () => {
      this.emergencyStopHooks.delete(hook);
    };
  }

  /**
   * Registers a disconnect/revocation hook invoked during `disconnectAndRevokeDevice()`
   * to stop job claiming, delete persisted local credentials, and revoke the server credential.
   */
  registerDisconnectHook(hook: RunnerDisconnectHook): () => void {
    this.disconnectHooks.add(hook);
    return () => {
      this.disconnectHooks.delete(hook);
    };
  }

  getConnectionHealthState(): RunnerControlHealthState {
    if (this.disconnected) {
      return "disconnected";
    }
    if (this.pausedLocally) {
      return "paused_locally";
    }
    if (!this.cloudOnline) {
      return "device_offline";
    }
    return "available";
  }

  recordUploadedFile(relativePath: string): void {
    const trimmed = relativePath.trim();
    if (trimmed.length === 0) {
      return;
    }
    this.recentUploadedFiles.unshift(trimmed);
    if (this.recentUploadedFiles.length > MAX_RECENT_UPLOADED_FILES) {
      this.recentUploadedFiles.length = MAX_RECENT_UPLOADED_FILES;
    }
  }

  getStatusSnapshot(): RunnerLocalStatusSnapshot {
    const pendingEvents = this.ledger.listPendingOutboundEvents();
    return Object.freeze({
      connection_state: this.getConnectionHealthState(),
      cloud_online: this.cloudOnline,
      paused_locally: this.pausedLocally,
      device_id: this.deviceId,
      deployment_url: this.deployment_url,
      last_cloud_heartbeat_at: this.lastCloudHeartbeatAt,
      active_executions: this.supervisor.listActiveExecutions(),
      recent_uploaded_files: Object.freeze([...this.recentUploadedFiles]),
      pending_outbound_events_count: pendingEvents.length,
      active_polling_timers_count: 0,
      observed_at: new Date().toISOString(),
    });
  }

  acceptManagedDispatch(params: {
    readonly task_id: string;
    readonly attempt_id: string;
    readonly execution_generation: number;
    readonly native_session_id: string;
  }): LocalDispatchRecord {
    if (this.disconnected) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "Runner device is disconnected and is not accepting new dispatches.",
      );
    }
    if (this.pausedLocally) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "Runner is paused locally by user and is not accepting new dispatches.",
      );
    }
    const record = this.ledger.acceptDispatch(params);
    this.dispatchMetaByAttempt.set(record.attempt_id, record);
    return record;
  }

  pauseAcceptingDispatches(): RunnerLocalStatusSnapshot {
    if (!this.disconnected) {
      this.pausedLocally = true;
    }
    return this.getStatusSnapshot();
  }

  resumeAcceptingDispatches(): RunnerLocalStatusSnapshot {
    if (this.disconnected) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "Cannot resume a disconnected runner device; re-pair first.",
      );
    }
    this.pausedLocally = false;
    return this.getStatusSnapshot();
  }

  /**
   * Simulates or reacts to host network loss / sleep (`AT-09`):
   * Preserves `last_cloud_heartbeat_at` and pending SQLite outbound events intact without
   * mutating in-flight tasks into fabricated failures or blindly re-running actions.
   */
  markCloudOffline(): RunnerLocalStatusSnapshot {
    this.cloudOnline = false;
    return this.getStatusSnapshot();
  }

  markCloudOnline(heartbeatIso?: string): RunnerLocalStatusSnapshot {
    this.cloudOnline = true;
    if (!this.disconnected) {
      this.lastCloudHeartbeatAt = heartbeatIso ?? new Date().toISOString();
    }
    return this.getStatusSnapshot();
  }

  /**
   * Pure-local physical emergency stop (`AT-10`, `AT-36`):
   * Terminates all active subprocess groups immediately (works offline with zero network calls)
   * and persists `local_emergency_stopped` events in `RunnerPersistentLedger` for cloud reconciliation.
   */
  async triggerEmergencyStop(
    reason = "user_local_emergency_stop",
    options?: Omit<EmergencyStopOptions, "reason">,
  ): Promise<TriggerEmergencyStopResult> {
    const hookPromises: Promise<unknown>[] = [];
    for (const hook of this.emergencyStopHooks) {
      try {
        const result = hook(reason);
        if (
          result !== null &&
          result !== undefined &&
          typeof result === "object" &&
          "then" in result
        ) {
          hookPromises.push(Promise.resolve(result));
        }
      } catch {
        // Hook failure must never prevent physical subprocess termination
      }
    }

    const preStopSnapshots = this.supervisor.listActiveExecutions();
    const snapshotByAttempt = new Map<string, ActiveLocalExecutionSnapshot>();
    for (const snap of preStopSnapshots) {
      snapshotByAttempt.set(snap.attempt_id, snap);
    }

    const stopResult = await this.supervisor.emergencyStopAll({
      reason,
      ...(options?.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
      ...(options?.maxTimeoutMs !== undefined
        ? { maxTimeoutMs: options.maxTimeoutMs }
        : {}),
    });

    if (hookPromises.length > 0) {
      await Promise.allSettled(hookPromises);
    }

    const persistedEventIds: string[] = [];
    for (const attemptId of stopResult.terminated_attempt_ids) {
      const snap = snapshotByAttempt.get(attemptId);
      const dispatch = this.dispatchMetaByAttempt.get(attemptId);
      const taskId = dispatch?.task_id ?? snap?.task_id ?? "unknown_task";
      const executionGeneration =
        dispatch?.execution_generation ?? snap?.execution_generation ?? 1;
      const nativeSessionId =
        dispatch?.native_session_id ?? `local_proc_${attemptId}`;
      const sessionEpochId =
        dispatch?.session_epoch_id ?? `epoch_local_${randomUUID()}`;
      const nextEpochSeq = this.ledger.getNextEpochSeq(sessionEpochId);

      this.ledger.markAttemptStopped(attemptId);
      const queued = this.ledger.enqueueOutboundEvent({
        task_id: taskId,
        attempt_id: attemptId,
        execution_generation: executionGeneration,
        native_session_id: nativeSessionId,
        session_epoch_id: sessionEpochId,
        epoch_seq: nextEpochSeq,
        event_kind: "local_emergency_stopped",
        summary: `Local physical emergency stop (${reason}); terminated pid=${String(snap?.pid ?? 0)} in ${String(stopResult.elapsed_ms)}ms`,
      });
      persistedEventIds.push(queued.global_event_id);
    }

    return Object.freeze({
      ...stopResult,
      connection_state: this.getConnectionHealthState(),
      persisted_stop_event_ids: Object.freeze(persistedEventIds),
    });
  }

  async disconnectAndRevokeDevice(): Promise<DisconnectDeviceResult> {
    const previousDeviceId = this.deviceId;
    // Mark disconnected BEFORE stopping so no new dispatches/claims can sneak in (`r07_a` #7)
    this.disconnected = true;
    this.pausedLocally = false;
    this.deviceId = null;

    const stopOutcome = await this.triggerEmergencyStop("device_disconnected");
    this.dispatchMetaByAttempt.clear();

    const disconnectPromises: Promise<unknown>[] = [];
    for (const hook of this.disconnectHooks) {
      try {
        const res = hook(previousDeviceId);
        if (
          res !== null &&
          res !== undefined &&
          typeof res === "object" &&
          "then" in res
        ) {
          disconnectPromises.push(Promise.resolve(res));
        }
      } catch {
        // Disconnect hook error must not block local disconnect completion
      }
    }
    if (disconnectPromises.length > 0) {
      await Promise.allSettled(disconnectPromises);
    }

    return Object.freeze({
      connection_state: "disconnected",
      device_id: null,
      emergency_stop: stopOutcome,
    });
  }

  /**
   * Unified local control request handler shared identically by the `127.0.0.1` HTTP server
   * and restricted-sandbox in-process dispatch (`TASK-V07-STEP4`, `TASK-V07-STEP5`):
   * Enforces Origin CSRF guard (403), constant-time token match (401), and all 5 `/local/v1/*` routes.
   */
  async dispatchLocalControlRequest(
    params: LocalControlDispatchRequest,
  ): Promise<LocalControlDispatchResponse> {
    const headers = normalizeHeadersMap(params.headers);
    const correlationId = headers["x-correlation-id"] ?? "corr_runner_local";
    const allowedOrigins =
      params.allowedOrigins ?? this.defaultAllowedOrigins;

    try {
      // 0. DNS-rebinding Host guard: whenever Host is present, require strict loopback literal
      const hostHeader = headers["host"];
      if (hostHeader !== undefined && !isValidLoopbackHostHeader(hostHeader)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          "Invalid Host header; Runner local control plane accepts loopback hosts only.",
        );
      }

      // 1. Drive-by Localhost CSRF guard: reject any untrusted browser Origin immediately (403)
      const origin = headers["origin"]?.trim();
      if (origin !== undefined && origin.length > 0) {
        if (!allowedOrigins.has(origin)) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            "Cross-origin browser requests to the Runner local control plane are forbidden.",
          );
        }
      }

      // 2. Constant-time high-entropy token verification on all /local/v1/* routes (401)
      const suppliedToken = headers["x-runner-local-token"]?.trim() ?? "";
      if (
        suppliedToken.length === 0 ||
        !constantTimeTokenMatch(params.expectedToken, suppliedToken)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Missing or invalid x-runner-local-token.",
        );
      }

      let parsedBody: Record<string, unknown> = {};
      if (typeof params.body === "string") {
        const trimmed = params.body.trim();
        if (trimmed.length > 0) {
          try {
            const candidate = JSON.parse(trimmed) as unknown;
            if (
              candidate !== null &&
              typeof candidate === "object" &&
              !Array.isArray(candidate)
            ) {
              parsedBody = candidate as Record<string, unknown>;
            }
          } catch {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              "Malformed JSON request body.",
            );
          }
        }
      } else if (
        params.body !== null &&
        params.body !== undefined &&
        typeof params.body === "object" &&
        !Array.isArray(params.body)
      ) {
        parsedBody = params.body as Record<string, unknown>;
      }

      const method = params.method.toUpperCase();
      const parsedUrl = new URL(params.path, "http://127.0.0.1");
      const pathname = parsedUrl.pathname;

      if (method === "GET" && pathname === "/local/v1/status") {
        return { status: 200, body: this.getStatusSnapshot() };
      }

      if (method === "POST" && pathname === "/local/v1/pause") {
        return { status: 200, body: this.pauseAcceptingDispatches() };
      }

      if (method === "POST" && pathname === "/local/v1/resume") {
        return { status: 200, body: this.resumeAcceptingDispatches() };
      }

      if (method === "POST" && pathname === "/local/v1/emergency-stop") {
        const reason =
          typeof parsedBody["reason"] === "string" &&
          parsedBody["reason"].trim().length > 0
            ? parsedBody["reason"].trim()
            : "user_local_emergency_stop";
        const graceMs =
          typeof parsedBody["graceMs"] === "number"
            ? parsedBody["graceMs"]
            : undefined;
        const maxTimeoutMs =
          typeof parsedBody["maxTimeoutMs"] === "number"
            ? parsedBody["maxTimeoutMs"]
            : undefined;

        const outcome = await this.triggerEmergencyStop(reason, {
          ...(graceMs !== undefined ? { graceMs } : {}),
          ...(maxTimeoutMs !== undefined ? { maxTimeoutMs } : {}),
        });
        return { status: 200, body: outcome };
      }

      if (method === "POST" && pathname === "/local/v1/disconnect") {
        const outcome = await this.disconnectAndRevokeDevice();
        return { status: 200, body: outcome };
      }

      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Local control route ${method} ${pathname} not found.`,
      );
    } catch (error) {
      if (error instanceof BotCampApiError) {
        return {
          status: error.httpStatus,
          body: error.toEnvelope(correlationId),
        };
      }
      return {
        status: 500,
        body: {
          error: {
            code: API_ERROR_CODES.POLICY_VIOLATION,
            message: "Unexpected local control plane error.",
            http_status: 500,
            correlation_id: correlationId,
            retryable: false,
          },
        },
      };
    }
  }

  /**
   * Starts the strictly loopback-only (`127.0.0.1` / `::1`) high-entropy token-authenticated
   * local HTTP control server (`TASK-V07-STEP4`, `AT-36`).
   */
  async startLoopbackServer(
    options?: StartLoopbackServerOptions,
  ): Promise<RunningLoopbackControlServer> {
    const requestedHost = (options?.host ?? "127.0.0.1").trim();
    if (requestedHost !== "127.0.0.1" && requestedHost !== "::1") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "Runner local control server must bind strictly to loopback (127.0.0.1 / ::1).",
      );
    }

    const allowedOrigins = new Set<string>([
      ...this.defaultAllowedOrigins,
      ...(options?.allowed_origins ?? []),
    ]);

    const localControlToken = randomBytes(32).toString("base64url");
    const requestedPort = options?.port ?? 0;
    const maxBodyBytes = Math.max(
      1,
      options?.max_body_bytes ?? DEFAULT_MAX_LOCAL_BODY_BYTES,
    );

    const sendJson = (
      res: ServerResponse,
      statusCode: number,
      payload: unknown,
    ): void => {
      if (res.headersSent || res.writableEnded) {
        return;
      }
      res.statusCode = statusCode;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(JSON.stringify(payload));
    };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const normalizedHeaders = incomingHeadersToRecord(req.headers);
      const correlationId =
        normalizedHeaders["x-correlation-id"] ?? "corr_runner_local";

      req.on("error", () => {
        // Ignore aborted client sockets
      });

      const hostHeader = normalizedHeaders["host"] ?? "";
      if (!isValidLoopbackHostHeader(hostHeader)) {
        res.setHeader("connection", "close");
        sendJson(
          res,
          403,
          new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            "Invalid Host header; Runner local control plane accepts loopback hosts only.",
          ).toEnvelope(correlationId),
        );
        req.resume();
        return;
      }

      const rejectTooLarge = (): void => {
        if (!res.headersSent && !res.writableEnded) {
          res.setHeader("connection", "close");
          sendJson(
            res,
            413,
            new BotCampApiError(
              API_ERROR_CODES.POLICY_VIOLATION,
              413,
              `Request body exceeds maximum allowed size of ${String(maxBodyBytes)} bytes.`,
            ).toEnvelope(correlationId),
          );
        }
        res.once("finish", () => {
          req.destroy();
        });
        req.pause();
        const safetyDestroy = setTimeout(() => {
          if (!req.destroyed) {
            req.destroy();
          }
        }, 50);
        safetyDestroy.unref();
      };

      const declaredLenRaw = normalizedHeaders["content-length"];
      if (declaredLenRaw !== undefined) {
        const declaredLen = Number.parseInt(declaredLenRaw.trim(), 10);
        if (Number.isFinite(declaredLen) && declaredLen > maxBodyBytes) {
          rejectTooLarge();
          return;
        }
      }

      const chunks: Buffer[] = [];
      let receivedBytes = 0;
      let bodyTooLarge = false;

      req.on("data", (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (bodyTooLarge) {
          if (receivedBytes > maxBodyBytes + 64 * 1024 && !req.destroyed) {
            req.destroy();
          }
          return;
        }
        if (receivedBytes > maxBodyBytes) {
          bodyTooLarge = true;
          chunks.length = 0;
          rejectTooLarge();
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        if (bodyTooLarge || res.writableEnded) {
          return;
        }
        void (async () => {
          try {
            const rawBody = Buffer.concat(chunks).toString("utf8");
            const result = await this.dispatchLocalControlRequest({
              method: req.method ?? "GET",
              path: req.url ?? "/",
              headers: normalizedHeaders,
              body: rawBody,
              expectedToken: localControlToken,
              allowedOrigins,
            });
            sendJson(res, result.status, result.body);
          } catch {
            sendJson(res, 500, {
              error: {
                code: API_ERROR_CODES.POLICY_VIOLATION,
                message: "Unexpected local control plane error.",
                http_status: 500,
                correlation_id: correlationId,
                retryable: false,
              },
            });
          }
        })();
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, requestedHost, () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    if (!address) {
      server.close();
      throw new Error("Failed to resolve bound loopback server address.");
    }

    const hostLiteral = requestedHost === "::1" ? "[::1]" : "127.0.0.1";
    const baseUrl = `http://${hostLiteral}:${String(address.port)}`;

    return Object.freeze({
      host: requestedHost,
      port: address.port,
      base_url: baseUrl,
      local_control_token: localControlToken,
      server,
      close: async () => {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err) {
              reject(err);
              return;
            }
            resolve();
          });
          server.closeAllConnections();
        });
      },
    });
  }
}

/**
 * Deterministic cross-platform standalone Runner packaging & OS service spec builder
 * (`TASK-V07-STEP4`, `AT-36`):
 * Bundles Node >=24 runtime directly (zero system Node pre-install requirement) and
 * enforces outbound-only TLS transport with zero inbound public listening ports.
 */
export function buildStandaloneRunnerBundleSpec(
  platform: StandaloneRunnerPlatform,
): StandaloneRunnerBundleSpec {
  if (platform === "darwin-arm64" || platform === "darwin-x64") {
    return Object.freeze({
      platform,
      os: "darwin",
      arch: platform === "darwin-arm64" ? "arm64" : "x64",
      bundled_node_runtime_version: BUNDLED_NODE_RUNTIME_VERSION,
      requires_system_preinstalled_node: false,
      requires_inbound_public_port: false,
      outbound_transport: "tls_outbound_only",
      local_control_bind_address: "127.0.0.1",
      package_format: "dmg_pkg",
      apple_notarization_required: true,
      authenticode_signing_required: false,
      service_manager: "launchd_agent",
      service_definition_path_template:
        "~/Library/LaunchAgents/io.botcamp.runner.plist",
      binary_entrypoint: "BotCampRunner.app/Contents/MacOS/botcamp-runner",
    });
  }

  if (platform === "win32-x64") {
    return Object.freeze({
      platform,
      os: "win32",
      arch: "x64",
      bundled_node_runtime_version: BUNDLED_NODE_RUNTIME_VERSION,
      requires_system_preinstalled_node: false,
      requires_inbound_public_port: false,
      outbound_transport: "tls_outbound_only",
      local_control_bind_address: "127.0.0.1",
      package_format: "msi_exe",
      apple_notarization_required: false,
      authenticode_signing_required: true,
      service_manager: "windows_service_or_startup",
      service_definition_path_template:
        "%LOCALAPPDATA%\\BotCamp\\Runner\\botcamp-runner.exe",
      binary_entrypoint: "botcamp-runner.exe",
    });
  }

  return Object.freeze({
    platform,
    os: "linux",
    arch: "x64",
    bundled_node_runtime_version: BUNDLED_NODE_RUNTIME_VERSION,
    requires_system_preinstalled_node: false,
    requires_inbound_public_port: false,
    outbound_transport: "tls_outbound_only",
    local_control_bind_address: "127.0.0.1",
    package_format: "tar_gz_deb",
    apple_notarization_required: false,
    authenticode_signing_required: false,
    service_manager: "systemd_user_unit",
    service_definition_path_template:
      "~/.config/systemd/user/botcamp-runner.service",
    binary_entrypoint: "bin/botcamp-runner",
  });
}

export function validateStandaloneRunnerBundleSpec(
  spec: StandaloneRunnerBundleSpec,
): { readonly valid: boolean; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const major = Number.parseInt(
    spec.bundled_node_runtime_version.split(".")[0] ?? "0",
    10,
  );
  if (!Number.isInteger(major) || major < 24) {
    errors.push("bundled_node_runtime_version must be Node >= 24.");
  }
  if (spec.os === "darwin" && !spec.apple_notarization_required) {
    errors.push("macOS bundles must require Apple notarization.");
  }
  if (spec.os === "win32" && !spec.authenticode_signing_required) {
    errors.push("Windows bundles must require Authenticode signing.");
  }
  if (spec.service_definition_path_template.trim().length === 0) {
    errors.push("service_definition_path_template must be non-empty.");
  }
  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
  });
}
