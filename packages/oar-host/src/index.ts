import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_ERROR_CODES,
  BotCampApiError,
  OAR_RUNTIME_CATALOG,
  OAR_RUNTIME_FAMILIES,
  connectorIdForOarFamily,
  definePackageBoundary,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  validatePermissionProfileForConnector,
  type CapabilityDeclaration,
  type CapabilityKey,
  type ConnectorCapabilityManifest,
  type ExecutionPermissionProfile,
  type OarRuntimeCatalogEntry,
  type OarRuntimeFamily,
} from "@botcamp/contracts";
import {
  assertAdapterCapability,
  redactSensitiveDiagnostics,
  type AgentAdapter,
  type ConnectionInspection,
  type ExecutionHandle,
  type ExecutionObservationEvent,
  type OpenExecutionRequest,
  type PrepareConnectionPlan,
  type ReconciliationOutcome,
  type StopRequestOutcome,
} from "@botcamp/agent-adapter";
import {
  createRuntimeRegistry,
  defaultRuntimes,
  orient,
  type AuthStatus,
  type FailureClass,
  type InstallationSnapshot,
  type OrientOptions,
  type Runtime,
  type SessionOptions,
  type TurnOutcome,
} from "@botiverse/oar";
import {
  initialStatus,
  promptAndWait,
  reduceStatus,
  statusOf,
} from "@botiverse/oar/observe";
import { scriptedRuntime } from "@botiverse/oar/testing";
import {
  assertSafeOarLaunchConfig,
  type ControlledOarLaunchConfig,
} from "./permission-guard.js";
import {
  AGENT_CLI_USER_AUTH_ENV_KEYS,
  buildAugmentedHostProbeEnv,
  clearHostAgentCliEnvCache,
  collectKnownHostCliBinDirs,
  createExtendedMainstreamCliRuntimes,
  evaluateSupplementalRuntimeAuth,
  mergeAugmentedCliPath,
  readCachedUserLoginShellEnv,
} from "./host-cli-discovery.js";

export {
  OAR_RUNTIME_CATALOG,
  OAR_RUNTIME_FAMILIES,
  connectorIdForOarFamily,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type OarRuntimeCatalogEntry,
  type OarRuntimeFamily,
};

export {
  AGENT_CLI_USER_AUTH_ENV_KEYS,
  buildAugmentedHostProbeEnv,
  clearHostAgentCliEnvCache,
  collectKnownHostCliBinDirs,
  evaluateSupplementalRuntimeAuth,
  mergeAugmentedCliPath,
  readCachedUserLoginShellEnv,
};

export {
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  isPathEqualOrInside,
  type ControlledOarLaunchConfig,
  type ForbiddenPermissionBypassLiteral,
} from "./permission-guard.js";

export type { Runtime as OarRuntime } from "@botiverse/oar";

export {
  CLI_MEMORY_UNCHANGED_MARKER,
  buildCliMemoryMaintenancePrompt,
  discoverLocalCliMemoryPointers,
  isSensitiveCliMemoryPathName,
  type BuildCliMemoryMaintenancePromptParams,
  type CliMemoryPointer,
  type DiscoverLocalCliMemoryPointersOptions,
} from "./cli-memory-probe.js";

export const OAR_HOST_PACKAGE = definePackageBoundary({
  name: "@botcamp/oar-host",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Controlled Node.js host wrapper over Apache-2.0 @botiverse/oar; enforces 3-tier ExecutionPermissionProfile, blocks unsafe permission defaults, and hides raw process handles.",
});

export const OAR_UPSTREAM_BASELINE = Object.freeze({
  packageName: "@botiverse/oar",
  version: "0.143.0",
  license: "Apache-2.0",
  repository: "https://github.com/botiverse/oar",
  brandsNoticePath: "assets/brands/NOTICE.md",
} as const);

export type ControlledProbeOuterKind =
  | "ok"
  | "failed"
  | "timed_out"
  | "skipped"
  | "unsupported";

export type ControlledInstallationKind =
  | "available"
  | "not_found"
  | "unsupported"
  | "failed"
  | "timed_out"
  | "skipped";

export type ControlledAuthKind =
  | "logged_in"
  | "logged_out"
  | "unknown"
  | "skipped"
  | "failed"
  | "timed_out"
  | "unsupported";

export type ControlledAuthSkippedReason =
  | "not_installed"
  | "logged_out"
  | "depth";

export type ControlledOarRuntimeFamily = OarRuntimeFamily;

export const botcampRuntimesRegistry = createRuntimeRegistry([
  ...defaultRuntimes.list(),
  ...createExtendedMainstreamCliRuntimes(),
]);

export type OrientationProbeInput<T> =
  | {
      readonly kind: "ok";
      readonly value: T;
      readonly observedAt?: string;
    }
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly observedAt?: string;
    }
  | {
      readonly kind: "timed_out";
      readonly observedAt?: string;
    }
  | {
      readonly kind: "skipped";
      readonly because: ControlledAuthSkippedReason;
    }
  | {
      readonly kind: "unsupported";
    };

export interface RuntimeOrientationInput {
  readonly id: string;
  readonly installation: OrientationProbeInput<InstallationSnapshot>;
  readonly auth: OrientationProbeInput<AuthStatus>;
}

export interface OrientationInput {
  readonly observedAt: string;
  readonly depth: "local" | "account" | "models";
  readonly runtimes: readonly RuntimeOrientationInput[];
}

export interface ControlledRuntimeProbeSummary {
  readonly id: string;
  readonly installationProbeKind: ControlledProbeOuterKind;
  readonly installationKind: ControlledInstallationKind;
  readonly installed: boolean;
  readonly installationVia: "executable" | "bundled" | null;
  readonly executableCommand: string | null;
  readonly detectedVersion: string | null;
  readonly installationReason: string | null;
  readonly authProbeKind: ControlledProbeOuterKind;
  readonly authKind: ControlledAuthKind;
  readonly authenticated: boolean;
  readonly authSkippedBecause: ControlledAuthSkippedReason | null;
  readonly authDetail: string | null;
}

export interface ControlledOrientationSnapshot {
  readonly observedAt: string;
  readonly depth: "local" | "account" | "models";
  readonly runtimes: readonly ControlledRuntimeProbeSummary[];
}

export interface ControlledLocalOrientOptions {
  readonly runtimes?: readonly string[];
  readonly depth?: "local" | "account" | "models";
  readonly env?: Readonly<Record<string, string | null>>;
  readonly timeoutMs?: number;
  readonly forceShellRefresh?: boolean;
}

export interface ControlledScriptedSmokeInput {
  readonly prompt: string;
  readonly scriptedReply: string;
  readonly launchConfig: ControlledOarLaunchConfig;
  /**
   * Optional deterministic turn action executed inside the validated `launchConfig.cwd`
   * during the OAR `scriptedRuntime` turn (used to verify real filesystem reads/writes
   * under `managed_workspace` or `read_only_probe`).
   */
  readonly onTurnExecute?: (ctx: {
    readonly cwd: string;
    readonly prompt: string;
  }) => string | undefined;
}

export interface ControlledScriptedSmokeSummary {
  readonly runtimeId: string;
  readonly turnKind: "ended" | "handled" | "rejected" | "interrupted";
  readonly assistantText: string;
  readonly finalStatusKind: "idle" | "running";
  readonly observedRecordCount: number;
  readonly effectiveCwd: string;
  readonly permissionProfile: ExecutionPermissionProfile | null;
}

function projectRuntimeOrientation(
  runtime: RuntimeOrientationInput,
): ControlledRuntimeProbeSummary {
  const installationProbe = runtime.installation;
  const installationProbeKind: ControlledProbeOuterKind = installationProbe.kind;

  let installationKind: ControlledInstallationKind;
  let installed = false;
  let installationVia: "executable" | "bundled" | null = null;
  let executableCommand: string | null = null;
  let detectedVersion: string | null = null;
  let installationReason: string | null = null;

  if (installationProbe.kind === "ok") {
    const snap = installationProbe.value;
    installationKind = snap.kind;
    if (snap.kind === "available") {
      installed = true;
      installationVia = snap.via;
      if (snap.via === "executable") {
        executableCommand = snap.command;
        detectedVersion = snap.version ?? null;
      }
    } else if (snap.kind === "unsupported") {
      installed = false;
      installationVia = "via" in snap ? snap.via : null;
      executableCommand = "command" in snap ? snap.command : null;
      detectedVersion =
        "installedVersion" in snap ? (snap.installedVersion ?? null) : null;
      const rawReason = snap.reason.trim().length > 0 ? snap.reason : snap.code;
      installationReason = redactSensitiveDiagnostics(rawReason);
    } else {
      installed = false;
    }
  } else if (installationProbe.kind === "failed") {
    installationKind = "failed";
    installationReason = redactSensitiveDiagnostics(installationProbe.reason);
  } else {
    installationKind = installationProbe.kind;
  }

  const authProbe = runtime.auth;
  const authProbeKind: ControlledProbeOuterKind = authProbe.kind;

  let authKind: ControlledAuthKind;
  let authenticated = false;
  let authSkippedBecause: ControlledAuthSkippedReason | null = null;
  let authDetail: string | null = null;

  if (authProbe.kind === "ok") {
    const status = authProbe.value;
    authKind = status.kind;
    if (status.kind === "logged_in") {
      authenticated = installed;
      const methodSuffix = status.account?.method
        ? ` (${status.account.method})`
        : "";
      const rawDetail = `${status.source}${methodSuffix}`.trim();
      authDetail =
        rawDetail.length > 0 ? redactSensitiveDiagnostics(rawDetail) : null;
    } else if (status.kind === "logged_out") {
      const rawDetail =
        status.detail && status.detail.trim().length > 0
          ? status.detail
          : status.source;
      authDetail =
        rawDetail.trim().length > 0
          ? redactSensitiveDiagnostics(rawDetail)
          : null;
    } else {
      const rawDetail =
        status.detail && status.detail.trim().length > 0
          ? status.detail
          : (status.source ?? "");
      authDetail =
        rawDetail.trim().length > 0
          ? redactSensitiveDiagnostics(rawDetail)
          : null;
    }
  } else if (authProbe.kind === "skipped") {
    authKind = "skipped";
    authSkippedBecause = authProbe.because;
  } else if (authProbe.kind === "failed") {
    authKind = "failed";
    authDetail = redactSensitiveDiagnostics(authProbe.reason);
  } else {
    authKind = authProbe.kind;
  }

  return Object.freeze({
    id: runtime.id,
    installationProbeKind,
    installationKind,
    installed,
    installationVia,
    executableCommand,
    detectedVersion,
    installationReason,
    authProbeKind,
    authKind,
    authenticated,
    authSkippedBecause,
    authDetail,
  });
}

/**
 * Pure projection from OAR `Orientation` (deep-unwrapping `Probe<InstallationSnapshot>`
 * and `Probe<AuthStatus>`) into a flat, redacted, serializable snapshot.
 */
export function projectOrientation(
  orientation: OrientationInput,
): ControlledOrientationSnapshot {
  return Object.freeze({
    observedAt: orientation.observedAt,
    depth: orientation.depth,
    runtimes: Object.freeze(
      orientation.runtimes.map((runtime) => projectRuntimeOrientation(runtime)),
    ),
  });
}

/**
 * Runs a bounded OAR `orient` probe (defaulting to `depth: "local"` with zero network I/O)
 * and returns a plain, redacted, serializable summary without leaking process or runtime handles.
 */
export async function probeLocalEnvironment(
  options?: ControlledLocalOrientOptions,
): Promise<ControlledOrientationSnapshot> {
  const effectiveEnv = await buildAugmentedHostProbeEnv(options?.env, {
    forceShellRefresh: options?.forceShellRefresh === true,
  });
  const orientOptions: OrientOptions = {
    depth: options?.depth ?? "local",
    ...(options?.runtimes ? { runtimes: options.runtimes } : {}),
    env: effectiveEnv,
    ...(options?.timeoutMs !== undefined
      ? { timeoutMs: options.timeoutMs }
      : {}),
  };

  const orientation = await orient(botcampRuntimesRegistry, orientOptions);
  return projectOrientation(orientation);
}

/**
 * Executes a deterministic, zero-binary controlled session against OAR's
 * `orient`, `observe`, and `testing/scriptedRuntime` public entrypoints after
 * passing `assertSafeOarLaunchConfig`.
 */
export async function runControlledScriptedSmoke(
  input: ControlledScriptedSmokeInput,
): Promise<ControlledScriptedSmokeSummary> {
  assertSafeOarLaunchConfig(input.launchConfig);

  let actionError: unknown = null;
  const runtime = scriptedRuntime({
    id: "botcamp-scripted-smoke",
    model: "scripted-smoke-1",
    turn(turn) {
      if (input.onTurnExecute) {
        try {
          const overrideReply = input.onTurnExecute({
            cwd: input.launchConfig.cwd,
            prompt: input.prompt,
          });
          turn.say(
            typeof overrideReply === "string" && overrideReply.length > 0
              ? overrideReply
              : input.scriptedReply,
          );
        } catch (err) {
          actionError = err;
          turn.say(
            `Controlled turn failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return;
      }
      turn.say(input.scriptedReply);
    },
  });

  const registry = createRuntimeRegistry([runtime]);
  const orientation = await orient(registry, {
    depth: "local",
    timeoutMs: 5_000,
  });
  const probed = projectOrientation(orientation);
  const firstProbed = probed.runtimes[0];
  if (!firstProbed || firstProbed.id !== runtime.id) {
    throw new Error("Controlled scripted runtime failed OAR orient registration.");
  }

  const installation = await runtime.installation?.();
  if (!installation || installation.kind !== "available") {
    throw new Error("Scripted runtime installation must report available.");
  }

  const session = await runtime.session(installation, {
    cwd: input.launchConfig.cwd,
    ...(input.launchConfig.env ? { env: input.launchConfig.env } : {}),
  });

  try {
    let observedState = initialStatus;
    let observedRecordCount = 0;

    const unsubscribe = session.rawEvents((record) => {
      observedRecordCount += 1;
      observedState = reduceStatus(observedState, record, session.id);
    });

    try {
      const run = await promptAndWait(session, input.prompt, {
        timeoutMs: 5_000,
      });

      if (actionError !== null) {
        throw actionError;
      }

      const foldedStatus = statusOf(session.records(), session.id);
      const finalStatusKind =
        observedState.kind === foldedStatus.value.kind
          ? observedState.kind
          : foldedStatus.value.kind;
      const assistantText =
        run.kind === "ended" || run.kind === "interrupted" ? run.text : "";

      return Object.freeze({
        runtimeId: runtime.id,
        turnKind: run.kind,
        assistantText,
        finalStatusKind,
        observedRecordCount,
        effectiveCwd: input.launchConfig.cwd,
        permissionProfile: input.launchConfig.permissionProfile ?? null,
      });
    } finally {
      unsubscribe();
    }
  } finally {
    await session.dispose();
  }
}

export interface ManagedWorkspaceSmokeInput {
  readonly workspaceDir: string;
  readonly prompt: string;
  readonly scriptedReply?: string;
  readonly launchConfig: Omit<ControlledOarLaunchConfig, "cwd" | "permissionProfile">;
  /**
   * Callback executed inside the validated isolated `workspaceDir` during the
   * OAR `scriptedRuntime` turn to perform real file creation/modification/verification.
   */
  readonly executeWorkspaceTask: (workspaceDir: string) => string | undefined;
}

/**
 * Controlled `managed_workspace` smoke entrypoint (`TASK-V07-STEP2`, `AT-17`, `AT-33`):
 * Enforces `assertSafeOarLaunchConfig` with `permissionProfile: "managed_workspace"`
 * before opening an OAR `scriptedRuntime` + `observe` session and running real file edits
 * inside the isolated `workspaceDir` with zero permission bypasses.
 */
export async function runManagedWorkspaceSmoke(
  input: ManagedWorkspaceSmokeInput,
): Promise<ControlledScriptedSmokeSummary> {
  return runControlledScriptedSmoke({
    prompt: input.prompt,
    scriptedReply:
      input.scriptedReply ?? "Completed controlled managed_workspace execution.",
    launchConfig: {
      ...input.launchConfig,
      cwd: input.workspaceDir,
      permissionProfile: "managed_workspace",
    },
    onTurnExecute: ({ cwd }) => input.executeWorkspaceTask(cwd),
  });
}

export interface ControlledScriptedRuntimeInput {
  readonly id: ControlledOarRuntimeFamily;
  readonly model?: string;
  readonly onTurn: (ctx: {
    readonly cwd: string;
    readonly prompt: string;
    readonly signal: AbortSignal;
    readonly say: (text: string) => void;
    readonly env?: Readonly<Record<string, string>>;
  }) => string | Promise<string>;
}

/**
 * Controlled deterministic runtime factory for offline BotCamp E2E tests
 * without leaking upstream OAR `scriptedRuntime` primitives directly.
 */
export function createControlledScriptedRuntime(
  input: ControlledScriptedRuntimeInput,
): Runtime {
  return scriptedRuntime({
    id: input.id,
    model: input.model ?? `${input.id}-scripted-test`,
    async turn(turn) {
      let cleanEnv: Readonly<Record<string, string>> | undefined;
      if (turn.options.env !== undefined) {
        const resolved: Record<string, string> = {};
        for (const [key, value] of Object.entries(turn.options.env)) {
          if (typeof value === "string") {
            resolved[key] = value;
          }
        }
        cleanEnv = Object.freeze(resolved);
      }
      const reply = await input.onTurn({
        cwd: turn.options.cwd,
        prompt: turn.input,
        signal: turn.signal,
        say: turn.say,
        ...(cleanEnv !== undefined ? { env: cleanEnv } : {}),
      });
      if (!turn.signal.aborted && typeof reply === "string" && reply.length > 0) {
        turn.say(reply);
      }
    },
  });
}

/**
 * Maximum permitted output payload per live OAR turn (8 MiB), bounding both
 * single-line subprocess stdout frames and accumulated multi-frame turn text/events.
 */
export const MAX_LIVE_OAR_TURN_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * Thrown by `runLiveOarTurn` when the caller's `AbortSignal` fires before or during a turn.
 */
export class OarTurnAbortedError extends Error {
  readonly runtimeId: string;
  readonly partialText: string;

  constructor(runtimeId: string, partialText = "") {
    super(`OAR turn for runtime "${runtimeId}" was aborted by caller signal.`);
    this.name = "OarTurnAbortedError";
    this.runtimeId = runtimeId;
    this.partialText = partialText;
  }
}

/**
 * Thrown by `runLiveOarTurn` when the unified end-to-end turn deadline (`timeoutMs`) expires
 * during installation probing, session startup, or prompt execution.
 */
export class OarTurnTimeoutError extends Error {
  readonly runtimeId: string;
  readonly timeoutMs: number;
  readonly partialText: string;

  constructor(runtimeId: string, timeoutMs: number, partialText = "") {
    super(
      `OAR turn for runtime "${runtimeId}" exceeded timeout of ${String(timeoutMs)}ms.`,
    );
    this.name = "OarTurnTimeoutError";
    this.runtimeId = runtimeId;
    this.timeoutMs = timeoutMs;
    this.partialText = partialText;
  }
}

/**
 * Thrown by `runLiveOarTurn` when a single stdout frame or accumulated turn output
 * exceeds `MAX_LIVE_OAR_TURN_OUTPUT_BYTES` (8 MiB).
 */
export class OarTurnOutputLimitError extends Error {
  readonly runtimeId: string;
  readonly maxBytes: number;
  readonly partialText: string;

  constructor(
    runtimeId: string,
    maxBytes = MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
    partialText = "",
  ) {
    super(
      `OAR turn for runtime "${runtimeId}" exceeded maximum output limit (${String(maxBytes)} bytes).`,
    );
    this.name = "OarTurnOutputLimitError";
    this.runtimeId = runtimeId;
    this.maxBytes = maxBytes;
    this.partialText = partialText;
  }
}

export interface LiveOarTurnProgressEvent {
  readonly kind: "started" | "progress";
  readonly summary: string;
  readonly observedRecordCount: number;
  readonly partialText?: string;
}

export interface LiveOarTurnInput {
  readonly runtimeFamily: ControlledOarRuntimeFamily;
  readonly prompt: string;
  readonly launchConfig: ControlledOarLaunchConfig;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onProgress?: (evt: LiveOarTurnProgressEvent) => void;
  /**
   * Optional custom `@botiverse/oar` `Runtime` override (e.g. `scriptedRuntime`
   * in deterministic tests); defaults to the matching entry in `defaultRuntimes.list()`.
   */
  readonly customRuntime?: Runtime;
}

export type LiveOarTurnOptions = LiveOarTurnInput;

export interface LiveOarTurnResult {
  readonly runtimeId: string;
  readonly turnKind: "ended" | "handled" | "rejected" | "interrupted";
  /** An ended turn may have failed after producing text or staging file edits. */
  readonly turnOutcome: TurnOutcome["kind"] | null;
  readonly failureClass?: FailureClass;
  readonly assistantText: string;
  readonly observedRecordCount: number;
  readonly effectiveCwd: string;
  readonly permissionProfile: ExecutionPermissionProfile | null;
}

const DEFAULT_LIVE_OAR_TURN_TIMEOUT_MS = 60_000;

interface BoundedStdoutExecutableShim {
  readonly commandPath: string;
  readonly hasExceededLimit: () => boolean;
  readonly killProcessGroupBounded: (graceMs: number) => Promise<void>;
  readonly cleanup: () => void;
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function isPosixGroupOrPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    return false;
  }
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      // Fall through to direct PID check
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalPosixGroupAndPid(
  pid: number,
  signal: NodeJS.Signals,
): void {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    return;
  }
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
    } catch {
      // Group may already have exited
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Process may already have exited
  }
}

let cachedGuardCoreExecutablePath: string | null = null;

function ensureBoundedStdoutGuardCoreExecutable(): string {
  if (
    cachedGuardCoreExecutablePath !== null &&
    fs.existsSync(cachedGuardCoreExecutablePath)
  ) {
    return cachedGuardCoreExecutablePath;
  }

  const guardBody = `"use strict";
if (process.argv[2] === "--bc-oar-guard-warmup") {
  process.exit(0);
}
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const shimDir = process.env.BOTCAMP_OAR_SHIM_DIR || path.dirname(process.argv[1]);
delete process.env.BOTCAMP_OAR_SHIM_DIR;
const configPath = path.join(shimDir, "config.json");
const pgidPath = path.join(shimDir, "pgid");
const limitMarkerPath = path.join(shimDir, "frame_limit_exceeded");

try {
  fs.writeFileSync(pgidPath, String(process.pid), { mode: 0o600 });
} catch {}

let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
} catch (err) {
  try {
    fs.writeSync(2, "Failed to read OAR guard config: " + String(err) + "\\n");
  } catch {}
  process.exit(126);
}

const TARGET_COMMAND = cfg.targetCommand;
const MAX_FRAME_BYTES = cfg.maxFrameBytes;

const child = spawn(TARGET_COMMAND, process.argv.slice(2), {
  stdio: ["inherit", "pipe", "inherit"],
  detached: false,
});

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {}
  });
}

child.on("error", (err) => {
  try {
    fs.writeSync(2, String(err && err.message ? err.message : err) + "\\n");
  } catch {}
  process.exit(127);
});

process.stdout.on("error", () => {
  try {
    child.kill("SIGKILL");
  } catch {}
  process.exit(1);
});

let currentLineBytes = 0;
let limitTriggered = false;

child.stdout.on("data", (chunk) => {
  if (limitTriggered) {
    return;
  }
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) {
      currentLineBytes += buf.length - offset;
      if (currentLineBytes > MAX_FRAME_BYTES) {
        limitTriggered = true;
        break;
      }
      offset = buf.length;
    } else {
      currentLineBytes += nl - offset;
      if (currentLineBytes > MAX_FRAME_BYTES) {
        limitTriggered = true;
        break;
      }
      currentLineBytes = 0;
      offset = nl + 1;
    }
  }
  if (limitTriggered) {
    try {
      fs.writeFileSync(limitMarkerPath, String(currentLineBytes), { mode: 0o600 });
    } catch {}
    try {
      fs.writeSync(
        2,
        "OAR stdout frame exceeded maximum allowed size (" +
          String(MAX_FRAME_BYTES) +
          " bytes); terminating session.\\n",
      );
    } catch {}
    try {
      child.kill("SIGKILL");
    } catch {}
    try {
      process.kill(-process.pid, "SIGKILL");
    } catch {}
    process.exit(137);
    return;
  }
  if (!process.stdout.write(buf)) {
    child.stdout.pause();
    process.stdout.once("drain", () => {
      child.stdout.resume();
    });
  }
});

child.on("close", (code, signal) => {
  if (signal) {
    const sigNum =
      (os.constants && os.constants.signals && os.constants.signals[signal]) || 1;
    process.exit(128 + sigNum);
  }
  process.exit(code === null || code === undefined ? 0 : code);
});
`;

  const hasWhitespaceInNode = /\s/.test(process.execPath);
  const hash = createHash("sha256")
    .update(process.execPath)
    .update("\0")
    .update(guardBody)
    .digest("hex")
    .slice(0, 16);

  const coreDir = path.join(os.tmpdir(), `bc-oar-guard-core-${hash}`);
  fs.mkdirSync(coreDir, { recursive: true, mode: 0o700 });
  const coreCjsPath = path.join(coreDir, "guard-core.cjs");

  let executablePath = coreCjsPath;
  if (hasWhitespaceInNode) {
    if (!fs.existsSync(coreCjsPath)) {
      fs.writeFileSync(coreCjsPath, guardBody, { mode: 0o600 });
    }
    const launcherShPath = path.join(coreDir, "guard-core.sh");
    if (!fs.existsSync(launcherShPath)) {
      const esc = (p: string): string => p.replace(/(["\\$`])/g, "\\$1");
      fs.writeFileSync(
        launcherShPath,
        [
          "#!/bin/sh",
          'if [ -z "${BOTCAMP_OAR_SHIM_DIR:-}" ]; then',
          '  case "$0" in',
          '    */*) BOTCAMP_OAR_SHIM_DIR="${0%/*}" ;;',
          '    *) BOTCAMP_OAR_SHIM_DIR="." ;;',
          "  esac",
          "  export BOTCAMP_OAR_SHIM_DIR",
          "fi",
          `exec "${esc(process.execPath)}" "${esc(coreCjsPath)}" "$@"`,
          "",
        ].join("\n"),
        { mode: 0o700 },
      );
      spawnSync(launcherShPath, ["--bc-oar-guard-warmup"], { timeout: 2_000 });
    }
    executablePath = launcherShPath;
  } else {
    if (!fs.existsSync(coreCjsPath)) {
      fs.writeFileSync(coreCjsPath, `#!${process.execPath}\n${guardBody}`, {
        mode: 0o700,
      });
      spawnSync(coreCjsPath, ["--bc-oar-guard-warmup"], { timeout: 2_000 });
    }
  }

  cachedGuardCoreExecutablePath = executablePath;
  return executablePath;
}

function createBoundedStdoutExecutableShim(
  targetCommand: string,
  maxFrameBytes: number,
): BoundedStdoutExecutableShim | null {
  if (process.platform === "win32") {
    return null;
  }
  const coreExecutable = ensureBoundedStdoutGuardCoreExecutable();
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-oar-shim-"));
  fs.chmodSync(shimDir, 0o700);
  const pgidPath = path.join(shimDir, "pgid");
  const limitMarkerPath = path.join(shimDir, "frame_limit_exceeded");
  const configPath = path.join(shimDir, "config.json");
  const commandPath = path.join(
    shimDir,
    coreExecutable.endsWith(".cjs") ? "launch.cjs" : "launch.sh",
  );

  fs.writeFileSync(
    configPath,
    JSON.stringify({ targetCommand, maxFrameBytes }),
    { mode: 0o600 },
  );
  fs.symlinkSync(coreExecutable, commandPath);

  let cleaned = false;
  const readSpawnedPgid = (): number | null => {
    try {
      if (!fs.existsSync(pgidPath)) {
        return null;
      }
      const parsed = Number.parseInt(fs.readFileSync(pgidPath, "utf8").trim(), 10);
      return Number.isSafeInteger(parsed) && parsed > 1 ? parsed : null;
    } catch {
      return null;
    }
  };

  return {
    commandPath,
    hasExceededLimit: () => {
      try {
        return fs.existsSync(limitMarkerPath);
      } catch {
        return false;
      }
    },
    killProcessGroupBounded: async (graceMs: number): Promise<void> => {
      let pgid = readSpawnedPgid();
      if (pgid === null) {
        // Brief 5ms poll in case spawn is completing concurrently
        await delayMs(5);
        pgid = readSpawnedPgid();
      }
      if (pgid === null || !isPosixGroupOrPidAlive(pgid)) {
        return;
      }
      if (graceMs > 0) {
        signalPosixGroupAndPid(pgid, "SIGTERM");
        const deadline = Date.now() + graceMs;
        while (Date.now() < deadline) {
          if (!isPosixGroupOrPidAlive(pgid)) {
            return;
          }
          await delayMs(5);
        }
      }
      if (isPosixGroupOrPidAlive(pgid)) {
        signalPosixGroupAndPid(pgid, "SIGKILL");
        const killWaitDeadline = Date.now() + 25;
        while (Date.now() < killWaitDeadline && isPosixGroupOrPidAlive(pgid)) {
          await delayMs(5);
        }
      }
    },
    cleanup: () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      try {
        fs.rmSync(shimDir, { recursive: true, force: true });
      } catch {
        // Ignore temp dir cleanup errors
      }
    },
  };
}

function estimateStringBytesBounded(
  value: unknown,
  budgetBytes: number,
  depth = 0,
  seen?: WeakSet<object>,
): number {
  if (budgetBytes <= 0 || depth > 7 || value === null || value === undefined) {
    return 0;
  }
  if (typeof value === "string") {
    return Buffer.byteLength(value, "utf8");
  }
  if (typeof value !== "object") {
    return 0;
  }
  const tracker = seen ?? new WeakSet<object>();
  if (tracker.has(value)) {
    return 0;
  }
  tracker.add(value);

  let total = 0;
  if (Array.isArray(value)) {
    for (const item of value) {
      total += estimateStringBytesBounded(
        item,
        budgetBytes - total,
        depth + 1,
        tracker,
      );
      if (total > budgetBytes) {
        return total;
      }
    }
    return total;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    total += Buffer.byteLength(k, "utf8");
    if (total > budgetBytes) {
      return total;
    }
    total += estimateStringBytesBounded(
      v,
      budgetBytes - total,
      depth + 1,
      tracker,
    );
    if (total > budgetBytes) {
      return total;
    }
  }
  return total;
}

/**
 * Runs a single real controlled OAR session turn (`TASK-V08-STEP2`, `TASK-V09-STEP1`):
 * 1. Enforces `assertSafeOarLaunchConfig` before touching any runtime binary.
 * 2. Wraps installation probing, `session()` creation, and `prompt()` execution inside
 *    a unified end-to-end deadline (`timeoutMs`) + `AbortSignal` race, disposing any
 *    late-resolving session and bounding subprocess tree termination.
 * 3. Respects `runtime.refusedSessionOptions` (including `env` / `nativePermissions` / `launchArgs`).
 * 4. Caps both single-line subprocess stdout frames and accumulated turn text/events
 *    at `MAX_LIVE_OAR_TURN_OUTPUT_BYTES` (8 MiB) so runaway output cannot exhaust host RAM.
 */
export async function runLiveOarTurn(
  input: LiveOarTurnInput,
): Promise<LiveOarTurnResult> {
  const effectiveLaunchConfig: ControlledOarLaunchConfig = {
    ...input.launchConfig,
    runtimeFamily: input.runtimeFamily,
  };
  assertSafeOarLaunchConfig(effectiveLaunchConfig);

  if (input.signal?.aborted) {
    throw new OarTurnAbortedError(input.runtimeFamily, "");
  }

  const runtime =
    input.customRuntime ??
    botcampRuntimesRegistry.list().find((entry) => entry.id === input.runtimeFamily);
  if (!runtime) {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      409,
      `OAR runtime "${input.runtimeFamily}" is not registered in botcampRuntimesRegistry.`,
    );
  }

  if (process.platform !== "win32" && input.customRuntime === undefined) {
    try {
      ensureBoundedStdoutGuardCoreExecutable();
    } catch {
      // Fallback gracefully if tmpdir is read-only
    }
  }

  const effectiveTimeoutMs = Math.max(
    1,
    input.timeoutMs ?? DEFAULT_LIVE_OAR_TURN_TIMEOUT_MS,
  );
  const deadlineMs = Date.now() + effectiveTimeoutMs;

  let activeSession: Awaited<ReturnType<Runtime["session"]>> | null = null;
  let sessionDisposed = false;
  let sessionSettled = true;
  let shim: BoundedStdoutExecutableShim | null = null;
  let accumulatedPartialText = "";
  let accumulatedTextBytes = 0;
  let accumulatedEventBytes = 0;
  let terminationError: Error | null = null;
  let rejectControlRace: ((err: Error) => void) | null = null;

  const disposeActiveSessionOnce = async (): Promise<void> => {
    if (sessionDisposed || activeSession === null) {
      return;
    }
    sessionDisposed = true;
    const sessionToDispose = activeSession;
    try {
      await sessionToDispose.dispose();
    } catch {
      // Ignore disposal errors on already-exited sessions
    }
  };

  const controlRace = new Promise<never>((_resolve, reject) => {
    rejectControlRace = reject;
  });
  // Prevent unhandled rejection when normal turn flow settles before controlRace
  controlRace.catch(() => undefined);

  const triggerTermination = (
    kind: "abort" | "timeout" | "output_limit",
  ): void => {
    if (terminationError !== null) {
      return;
    }
    const redactedPartial = redactSensitiveDiagnostics(accumulatedPartialText);
    const err =
      kind === "abort"
        ? new OarTurnAbortedError(runtime.id, redactedPartial)
        : kind === "output_limit"
          ? new OarTurnOutputLimitError(
              runtime.id,
              MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
              redactedPartial,
            )
          : new OarTurnTimeoutError(
              runtime.id,
              effectiveTimeoutMs,
              redactedPartial,
            );
    terminationError = err;

    void (async () => {
      if (activeSession !== null) {
        void activeSession.abort().catch(() => undefined);
      }
      if (shim !== null) {
        await shim.killProcessGroupBounded(kind === "output_limit" ? 0 : 20);
      }
      if (activeSession !== null) {
        await Promise.race([disposeActiveSessionOnce(), delayMs(35)]);
      }
      rejectControlRace?.(err);
    })();
  };

  const deadlineTimer = setTimeout(() => {
    triggerTermination("timeout");
  }, effectiveTimeoutMs);
  deadlineTimer.unref();

  const onSignalAbort = (): void => {
    triggerTermination("abort");
  };
  if (input.signal) {
    if (input.signal.aborted) {
      clearTimeout(deadlineTimer);
      throw new OarTurnAbortedError(runtime.id, "");
    }
    input.signal.addEventListener("abort", onSignalAbort, { once: true });
  }

  let unsubscribeRawEvents: (() => void) | null = null;

  try {
    const augmentedTurnEnv =
      input.customRuntime === undefined
        ? await buildAugmentedHostProbeEnv(effectiveLaunchConfig.env)
        : effectiveLaunchConfig.env;
    const installationPromise = runtime.installation
      ? runtime.installation(
          augmentedTurnEnv !== undefined ? { env: augmentedTurnEnv } : undefined,
        )
      : Promise.resolve(undefined);
    void installationPromise.catch(() => undefined);

    const installation = await Promise.race([installationPromise, controlRace]);
    if (!installation || installation.kind !== "available") {
      const detail =
        installation &&
        "reason" in installation &&
        typeof installation.reason === "string"
          ? redactSensitiveDiagnostics(installation.reason)
          : (installation?.kind ?? "unavailable");
      throw new BotCampApiError(
        API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        409,
        `OAR runtime "${runtime.id}" is not available on this host (${detail}).`,
      );
    }

    if (terminationError !== null) {
      throw terminationError;
    }
    if (input.signal?.aborted) {
      throw new OarTurnAbortedError(runtime.id, "");
    }

    const staticRefused = runtime.refusedSessionOptions ?? {};
    const dynamicRefused =
      runtime.sessionCapabilities?.(installation).refusedSessionOptions ?? {};
    const refusedEnv = Boolean(staticRefused.env || dynamicRefused.env);
    const refusedNativePermissions = Boolean(
      staticRefused.nativePermissions || dynamicRefused.nativePermissions,
    );
    const refusedLaunchArgs = Boolean(
      staticRefused.launchArgs || dynamicRefused.launchArgs,
    );

    const HOST_CREDENTIAL_UNSET_KEYS = [
      "BOTCAMP_DEVICE_CREDENTIAL",
      "BOTCAMP_DEV_DEVICE_CREDENTIAL",
      "BOTCAMP_TASK_GRANT_TOKEN",
      "BOTCAMP_RUNNER_LOCAL_TOKEN",
      "BOTCAMP_SESSION_TOKEN",
    ] as const;

    let effectiveSessionEnv: Record<string, string | null> | undefined;
    if (!refusedEnv) {
      const merged: Record<string, string | null> = {};
      if (augmentedTurnEnv) {
        for (const [key, value] of Object.entries(augmentedTurnEnv)) {
          merged[key] = value;
        }
      }
      // Explicitly unset host Runner/BotCamp credentials from inherited process.env
      for (const secretKey of HOST_CREDENTIAL_UNSET_KEYS) {
        if (!(secretKey in merged)) {
          merged[secretKey] = null;
        }
      }
      if (Object.keys(merged).length > 0) {
        effectiveSessionEnv = merged;
      }
    }

    const sessionOptions: SessionOptions = {
      cwd: effectiveLaunchConfig.cwd,
      ...(effectiveSessionEnv !== undefined ? { env: effectiveSessionEnv } : {}),
      ...(effectiveLaunchConfig.nativePermissions && !refusedNativePermissions
        ? { nativePermissions: effectiveLaunchConfig.nativePermissions }
        : {}),
      ...(effectiveLaunchConfig.launchArgs &&
      effectiveLaunchConfig.launchArgs.length > 0 &&
      !refusedLaunchArgs
        ? { launchArgs: effectiveLaunchConfig.launchArgs }
        : {}),
    };

    let guardedInstallation: InstallationSnapshot = installation;
    if (installation.via === "executable") {
      shim = createBoundedStdoutExecutableShim(
        installation.command,
        MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
      );
      if (shim !== null) {
        guardedInstallation = {
          ...installation,
          command: shim.commandPath,
        };
      }
    }

    sessionSettled = false;
    const sessionPromise = runtime.session(guardedInstallation, sessionOptions);
    void sessionPromise
      .then(async (lateSession) => {
        if (terminationError !== null && lateSession && !sessionDisposed) {
          sessionDisposed = true;
          try {
            await lateSession.dispose();
          } catch {
            // Ignore late-session disposal failures
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        sessionSettled = true;
        if (terminationError !== null) {
          shim?.cleanup();
        }
      });

    const session = await Promise.race([sessionPromise, controlRace]);
    activeSession = session;

    if (terminationError !== null) {
      throw terminationError;
    }
    if (input.signal?.aborted) {
      throw new OarTurnAbortedError(runtime.id, "");
    }

    let observedRecordCount = 0;
    let lastProgressReportMs = 0;

    input.onProgress?.({
      kind: "started",
      summary: `已启动 ${runtime.id} 受控会话，正在思考与执行...`,
      observedRecordCount: 0,
    });

    unsubscribeRawEvents = session.rawEvents((record) => {
      if (terminationError !== null) {
        return;
      }
      observedRecordCount += 1;
      let textUpdated = false;
      const remainingEventBudget =
        MAX_LIVE_OAR_TURN_OUTPUT_BYTES - accumulatedEventBytes + 1;

      if (record.kind === "frame") {
        let eventsDeltaBytes = 0;
        for (const evt of record.body.events) {
          if (evt.kind === "text_delta" && evt.text.length > 0) {
            const chunkBytes = Buffer.byteLength(evt.text, "utf8");
            accumulatedTextBytes += chunkBytes;
            eventsDeltaBytes += chunkBytes;
            if (accumulatedTextBytes > MAX_LIVE_OAR_TURN_OUTPUT_BYTES) {
              triggerTermination("output_limit");
              return;
            }
            accumulatedPartialText += evt.text;
            textUpdated = true;
          } else {
            eventsDeltaBytes += estimateStringBytesBounded(
              evt,
              Math.max(1, remainingEventBudget - eventsDeltaBytes),
            );
          }
          if (
            accumulatedEventBytes + eventsDeltaBytes >
            MAX_LIVE_OAR_TURN_OUTPUT_BYTES
          ) {
            accumulatedEventBytes += eventsDeltaBytes;
            triggerTermination("output_limit");
            return;
          }
        }
        const nativeBytes =
          "native" in record.body
            ? estimateStringBytesBounded(
                record.body.native,
                remainingEventBudget,
              )
            : 0;
        accumulatedEventBytes += Math.max(eventsDeltaBytes, nativeBytes);
      } else {
        accumulatedEventBytes += estimateStringBytesBounded(
          record.body,
          remainingEventBudget,
        );
      }

      if (accumulatedEventBytes > MAX_LIVE_OAR_TURN_OUTPUT_BYTES) {
        triggerTermination("output_limit");
        return;
      }

      const nowMs = Date.now();
      if (
        observedRecordCount === 1 ||
        textUpdated ||
        nowMs - lastProgressReportMs >= 400
      ) {
        lastProgressReportMs = nowMs;
        input.onProgress?.({
          kind: "progress",
          summary: `${runtime.id} 正在执行中（已观测 ${String(observedRecordCount)} 条运行时事件）...`,
          observedRecordCount,
          ...(accumulatedPartialText.length > 0
            ? { partialText: redactSensitiveDiagnostics(accumulatedPartialText) }
            : {}),
        });
      }
    });

    const remainingTimeoutMs = Math.max(1, deadlineMs - Date.now());
    const promptPromise = promptAndWait(session, input.prompt, {
      timeoutMs: remainingTimeoutMs,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    void promptPromise.catch(() => undefined);

    const run = await Promise.race([promptPromise, controlRace]);

    if (shim?.hasExceededLimit()) {
      throw new OarTurnOutputLimitError(
        runtime.id,
        MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
        redactSensitiveDiagnostics(accumulatedPartialText),
      );
    }
    if (terminationError !== null) {
      throw terminationError;
    }

    if (
      input.signal?.aborted ||
      (run.kind === "interrupted" && run.by === "signal")
    ) {
      const partial =
        accumulatedPartialText.length > 0
          ? accumulatedPartialText
          : run.kind === "interrupted"
            ? run.text
            : "";
      throw new OarTurnAbortedError(
        runtime.id,
        redactSensitiveDiagnostics(partial),
      );
    }

    if (run.kind === "interrupted" && run.by === "timeout") {
      const partial =
        accumulatedPartialText.length > 0 ? accumulatedPartialText : run.text;
      throw new OarTurnTimeoutError(
        runtime.id,
        effectiveTimeoutMs,
        redactSensitiveDiagnostics(partial),
      );
    }

    const rawAssistantText =
      run.kind === "ended" || run.kind === "interrupted"
        ? run.text
        : run.kind === "rejected"
          ? `运行时拒绝了本次请求：${run.reason}`
          : "";

    if (
      Buffer.byteLength(rawAssistantText, "utf8") >
      MAX_LIVE_OAR_TURN_OUTPUT_BYTES
    ) {
      throw new OarTurnOutputLimitError(
        runtime.id,
        MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
        redactSensitiveDiagnostics(accumulatedPartialText),
      );
    }

    return Object.freeze({
      runtimeId: runtime.id,
      turnKind: run.kind,
      turnOutcome: run.kind === "ended" ? run.outcome.kind : null,
      ...(run.kind === "ended" && run.outcome.kind === "failed"
        ? { failureClass: run.outcome.failure }
        : {}),
      assistantText: redactSensitiveDiagnostics(rawAssistantText),
      observedRecordCount,
      effectiveCwd: effectiveLaunchConfig.cwd,
      permissionProfile: effectiveLaunchConfig.permissionProfile ?? null,
    });
  } catch (err) {
    if (shim?.hasExceededLimit()) {
      throw new OarTurnOutputLimitError(
        runtime.id,
        MAX_LIVE_OAR_TURN_OUTPUT_BYTES,
        redactSensitiveDiagnostics(accumulatedPartialText),
      );
    }
    if (terminationError !== null) {
      throw terminationError;
    }
    throw err;
  } finally {
    clearTimeout(deadlineTimer);
    if (input.signal) {
      input.signal.removeEventListener("abort", onSignalAbort);
    }
    unsubscribeRawEvents?.();
    if (terminationError !== null) {
      if (shim !== null) {
        await shim.killProcessGroupBounded(15);
      }
      if (activeSession !== null) {
        await Promise.race([disposeActiveSessionOnce(), delayMs(50)]);
      }
    } else if (activeSession !== null) {
      await disposeActiveSessionOnce();
    }
    if (sessionSettled) {
      shim?.cleanup();
    }
  }
}

interface ManagedScriptedExecution {
  readonly handle: ExecutionHandle;
  readonly effectiveLaunchConfig: ControlledOarLaunchConfig;
  readonly events: ExecutionObservationEvent[];
  streamBroken: boolean;
  stopRequested: boolean;
  stoppedRemotely: boolean;
  completed: boolean;
}

/**
 * Controlled OAR AgentAdapter implementation (Step G0-05 & Step 2, AT-17, AT-18, AT-19, AT-33):
 * - Enforces 3-tier `ExecutionPermissionProfile` (`read_only_probe`, `managed_workspace`,
 *   `interactive_native_approval`) BEFORE spawning any session.
 * - Wraps OAR scriptedRuntime / local Codex & Claude launch configs with strict permission guards.
 * - Rejects missing resume targets instead of silently opening a fresh session.
 * - Hard-disables `native_approval` unless explicitly backed by `verified_live` evidence.
 * - Reports `outcome_unknown` on broken observation streams rather than fabricating completion.
 */
export class ControlledOarAdapter implements AgentAdapter {
  private readonly runtimeFamily: ControlledOarRuntimeFamily;
  private readonly baseLaunchConfig: Omit<
    ControlledOarLaunchConfig,
    "sessionMode"
  >;
  private readonly nativeApprovalVerifiedLive: boolean;
  private readonly orientDepth: "local" | "account";
  private readonly qualificationState: ConnectorCapabilityManifest["qualification_state"];
  private readonly probeRuntimeFn:
    | (() => Promise<ControlledRuntimeProbeSummary | null>)
    | undefined;
  private readonly knownNativeSessions = new Set<string>();
  private readonly executions = new Map<string, ManagedScriptedExecution>();

  constructor(options: {
    readonly runtimeFamily: ControlledOarRuntimeFamily;
    readonly launchConfig: Omit<ControlledOarLaunchConfig, "sessionMode">;
    readonly nativeApprovalVerifiedLive?: boolean;
    readonly existingNativeSessionIds?: readonly string[];
    readonly orientDepth?: "local" | "account";
    readonly qualificationState?: ConnectorCapabilityManifest["qualification_state"];
    readonly probeRuntime?: () => Promise<ControlledRuntimeProbeSummary | null>;
  }) {
    this.runtimeFamily = options.runtimeFamily;
    this.baseLaunchConfig = options.launchConfig;
    this.nativeApprovalVerifiedLive =
      options.nativeApprovalVerifiedLive ??
      options.launchConfig.nativeApprovalVerifiedLive === true;
    this.orientDepth = options.orientDepth ?? "local";
    this.qualificationState = options.qualificationState ?? "mock_only";
    this.probeRuntimeFn = options.probeRuntime;
    for (const id of options.existingNativeSessionIds ?? []) {
      this.knownNativeSessions.add(id);
    }
  }

  describe(): ConnectorCapabilityManifest {
    const defaultEvidenceLevel: CapabilityDeclaration["evidence_level"] =
      this.qualificationState === "authorized_verified"
        ? "probed"
        : "mock_passed";

    const decl = (
      capability: CapabilityKey,
      support: CapabilityDeclaration["support"],
      limitations: readonly string[] = [],
      evidenceOverride?: CapabilityDeclaration["evidence_level"],
    ): CapabilityDeclaration =>
      Object.freeze({
        capability,
        support,
        evidence_level: evidenceOverride ?? defaultEvidenceLevel,
        adapter_version: "0.2.0",
        runtime_version: OAR_UPSTREAM_BASELINE.version,
        platform: process.platform,
        verified_at: "2026-12-05T00:00:00.000Z",
        limitations,
      });

    const catalogEntry = resolveOarRuntimeCatalogEntry(this.runtimeFamily);
    const displayName = catalogEntry
      ? `${catalogEntry.shortName} (Local Controlled Host)`
      : `${this.runtimeFamily} (Local Controlled Host)`;

    const vendor = catalogEntry?.vendor ?? "Community";

    const userQuestionLimitations =
      this.runtimeFamily === "claude"
        ? ["Disabled when explicit non-interactive permissionMode is active."]
        : this.runtimeFamily === "antigravity"
          ? [
              "Upstream OAR 0.143.0 Antigravity adapter does not expose a verified host user_question channel.",
            ]
          : [];

    return Object.freeze({
      connector_id: `oar-${this.runtimeFamily}-local`,
      display_name: displayName,
      vendor,
      mode: "local_runner",
      qualification_state: this.qualificationState,
      display_tier:
        this.qualificationState === "authorized_verified"
          ? "platform_verified"
          : "connector_declared",
      requires_local_runner: true,
      requires_desktop_online: false,
      os_sandbox_enforced: this.baseLaunchConfig.osSandboxEnforced === true,
      capabilities: Object.freeze({
        auth: decl("auth", "supported"),
        new_session: decl("new_session", "supported"),
        resume_session: decl("resume_session", "supported", [
          "Fails explicitly if native session does not exist; never silently creates a blank session.",
        ]),
        fork_session: decl(
          "fork_session",
          this.runtimeFamily === "codex" ? "supported" : "unsupported",
        ),
        events: decl("events", "supported"),
        user_question: decl(
          "user_question",
          this.runtimeFamily === "codex" ? "supported" : "unsupported",
          userQuestionLimitations,
        ),
        native_approval: this.nativeApprovalVerifiedLive
          ? decl("native_approval", "supported", [], "verified_live")
          : decl("native_approval", "unsupported", [
              "Upstream OAR 0.143.0 lacks a verified universal interactive native tool approval loop.",
            ]),
        platform_approval_coop: decl("platform_approval_coop", "supported"),
        stop: decl("stop", "supported"),
        artifacts: decl("artifacts", "supported"),
        reconcile_status: decl("reconcile_status", "supported"),
        reverse_platform_tools: decl("reverse_platform_tools", "partial"),
        idempotent_create: decl("idempotent_create", "supported"),
      }),
    });
  }

  async inspectConnection(): Promise<ConnectionInspection> {
    const effectiveProbeEnv = this.probeRuntimeFn
      ? this.baseLaunchConfig.env
      : await buildAugmentedHostProbeEnv(this.baseLaunchConfig.env);
    const probe = this.probeRuntimeFn
      ? await this.probeRuntimeFn()
      : (
          await probeLocalEnvironment({
            runtimes: [this.runtimeFamily],
            depth: this.orientDepth,
            ...(effectiveProbeEnv ? { env: effectiveProbeEnv } : {}),
            timeoutMs: 10_000,
          })
        ).runtimes.find((entry) => entry.id === this.runtimeFamily) ?? null;

    const osEnforced = this.baseLaunchConfig.osSandboxEnforced === true;

    let isAuthenticated = probe?.authenticated === true;
    if (
      !this.probeRuntimeFn &&
      probe?.installed === true &&
      !isAuthenticated &&
      this.orientDepth === "account"
    ) {
      const supplemental = evaluateSupplementalRuntimeAuth(
        this.runtimeFamily,
        effectiveProbeEnv,
      );
      if (supplemental.authenticated) {
        isAuthenticated = true;
      }
    }

    let state: ConnectionInspection["state"];
    let runtimeInstalled: boolean;
    let authenticated: boolean;
    let modelReady: boolean;

    if (!probe || !probe.installed) {
      state =
        probe?.installationKind === "unsupported"
          ? "qualification_unsupported"
          : "disconnected";
      runtimeInstalled = false;
      authenticated = false;
      modelReady = false;
    } else if (!isAuthenticated) {
      state = "needs_login";
      runtimeInstalled = true;
      authenticated = false;
      modelReady = false;
    } else {
      state = "available";
      runtimeInstalled = true;
      authenticated = true;
      modelReady = true;
    }

    const runtimeVersion = probe?.detectedVersion
      ? `${OAR_UPSTREAM_BASELINE.version} (${this.runtimeFamily}/${probe.detectedVersion})`
      : OAR_UPSTREAM_BASELINE.version;

    return Object.freeze({
      connector_id: `oar-${this.runtimeFamily}-local`,
      state,
      runtime_installed: runtimeInstalled,
      authenticated,
      model_ready: modelReady,
      device_online: true,
      os_sandbox_enforced: osEnforced,
      permission_boundary_note: osEnforced
        ? "已启用操作系统级沙箱强制目录隔离"
        : "受控工作区副本隔离（未强制 OS 目录沙箱隔离；运行时以当前系统用户原生权限执行）",
      adapter_version: "0.2.0",
      runtime_version: runtimeVersion,
      observed_at: new Date().toISOString(),
    });
  }

  async prepareConnection(): Promise<PrepareConnectionPlan> {
    await Promise.resolve();
    return Object.freeze({
      connector_id: `oar-${this.runtimeFamily}-local`,
      steps: Object.freeze([
        "1. 配对本机 BotCamp Runner 服务",
        `2. 在本机终端完成 ${this.runtimeFamily} 官方登录`,
        "3. 选择执行权限档位（只读探测 / 受控工作区副本）并执行最小验证任务",
      ]),
      requires_user_action_in_vendor_app: true,
      oauth_authorize_url: null,
    });
  }

  async openExecution(req: OpenExecutionRequest): Promise<ExecutionHandle> {
    const manifest = this.describe();
    const capMap = {
      new: "new_session",
      resume: "resume_session",
      fork: "fork_session",
    } as const;
    const allowSimulation = req.allow_simulation ?? true;

    if (
      allowSimulation === false &&
      manifest.qualification_state !== "pending_qualification" &&
      manifest.qualification_state !== "revoked"
    ) {
      const conn = await this.inspectConnection();
      if (conn.state !== "available") {
        throw new BotCampApiError(
          API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
          409,
          `Connector "${manifest.connector_id}" is not ready for live execution (state: "${conn.state}", runtime_installed: ${String(conn.runtime_installed)}, authenticated: ${String(conn.authenticated)}).`,
        );
      }
    }

    assertAdapterCapability(manifest, capMap[req.session_mode], {
      allowSimulation,
    });

    const effectiveProfile =
      req.permission_profile ?? this.baseLaunchConfig.permissionProfile;
    const effectiveCwd = req.cwd ?? this.baseLaunchConfig.cwd;
    const effectiveManagedRoot =
      req.managed_workspace_root ?? this.baseLaunchConfig.managedWorkspaceRoot;
    const effectiveSourceDir =
      req.source_project_dir ?? this.baseLaunchConfig.sourceProjectDir;

    const effectiveLaunchConfig: ControlledOarLaunchConfig = {
      ...this.baseLaunchConfig,
      cwd: effectiveCwd,
      runtimeFamily: this.runtimeFamily,
      sessionMode: req.session_mode,
      nativeApprovalVerifiedLive: this.nativeApprovalVerifiedLive,
      ...(effectiveProfile !== undefined
        ? { permissionProfile: effectiveProfile }
        : {}),
      ...(effectiveManagedRoot !== undefined
        ? { managedWorkspaceRoot: effectiveManagedRoot }
        : {}),
      ...(effectiveSourceDir !== undefined
        ? { sourceProjectDir: effectiveSourceDir }
        : {}),
    };

    // Enforce strict permission policy BEFORE touching OAR session creation (G0-05, Step 2, AT-17, AT-33)
    assertSafeOarLaunchConfig(effectiveLaunchConfig);

    if (effectiveProfile !== undefined) {
      validatePermissionProfileForConnector(manifest, effectiveProfile, {
        allowSimulation,
      });
    }

    if (req.session_mode === "resume") {
      const targetNative = req.resume_native_session_id?.trim() ?? "";
      if (!targetNative || !this.knownNativeSessions.has(targetNative)) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Native session "${targetNative}" not found; refusing to silently create a new blank session.`,
        );
      }
    }

    const nativeSessionId =
      req.session_mode === "resume" && req.resume_native_session_id
        ? req.resume_native_session_id
        : `native_${this.runtimeFamily}_${randomUUID()}`;
    this.knownNativeSessions.add(nativeSessionId);

    const sessionEpochId = `epoch_${randomUUID()}`;
    const executionId = `exec_${randomUUID()}`;

    const handle: ExecutionHandle = Object.freeze({
      execution_id: executionId,
      task_id: req.task_id,
      attempt_id: req.attempt_id,
      execution_generation: req.execution_generation,
      native_session_id: nativeSessionId,
      session_epoch_id: sessionEpochId,
      ...(effectiveProfile !== undefined
        ? { permission_profile: effectiveProfile }
        : {}),
      effective_cwd: effectiveCwd,
      state: "running",
    });

    this.executions.set(executionId, {
      handle,
      effectiveLaunchConfig,
      events: [
        Object.freeze({
          session_epoch_id: sessionEpochId,
          local_seq: 1,
          kind: "started",
          summary: `Opened ${req.session_mode} controlled OAR session (${effectiveProfile ?? "legacy"})`,
          is_coarse_snapshot: false,
          occurred_at: new Date().toISOString(),
        }),
      ],
      streamBroken: false,
      stopRequested: false,
      stoppedRemotely: false,
      completed: false,
    });

    return handle;
  }

  simulateStreamInterruption(executionId: string): void {
    const managed = this.executions.get(executionId);
    if (managed) {
      managed.streamBroken = true;
    }
  }

  /**
   * Executes a controlled OAR scripted turn bound to the execution's validated
   * `effectiveLaunchConfig` (enforcing `permissionProfile` and `managedWorkspaceRoot`),
   * optionally running a deterministic workspace action inside `effectiveLaunchConfig.cwd`.
   */
  async executeControlledTurn(
    executionId: string,
    inputText: string,
    onTurnExecute?: (ctx: {
      readonly cwd: string;
      readonly prompt: string;
    }) => string | undefined,
  ): Promise<ControlledScriptedSmokeSummary> {
    const managed = this.executions.get(executionId);
    if (!managed) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }

    const smoke = await runControlledScriptedSmoke({
      prompt: inputText,
      scriptedReply: `Processed safely: ${redactSensitiveDiagnostics(inputText)}`,
      launchConfig: managed.effectiveLaunchConfig,
      ...(onTurnExecute !== undefined ? { onTurnExecute } : {}),
    });

    managed.events.push(
      Object.freeze({
        session_epoch_id: managed.handle.session_epoch_id,
        local_seq: managed.events.length + 1,
        kind: "completed",
        summary: smoke.assistantText,
        is_coarse_snapshot: false,
        occurred_at: new Date().toISOString(),
      }),
    );
    managed.completed = true;
    return smoke;
  }

  async deliverInput(executionId: string, inputText: string): Promise<void> {
    await this.executeControlledTurn(executionId, inputText);
  }

  async observeEvents(
    executionId: string,
  ): Promise<readonly ExecutionObservationEvent[]> {
    await Promise.resolve();
    const managed = this.executions.get(executionId);
    if (!managed) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }
    return Object.freeze([...managed.events]);
  }

  async reconcileExecution(executionId: string): Promise<ReconciliationOutcome> {
    await Promise.resolve();
    const managed = this.executions.get(executionId);
    const now = new Date().toISOString();
    if (!managed || managed.streamBroken) {
      return Object.freeze({
        state: "outcome_unknown",
        remote_task_id: managed ? managed.handle.native_session_id : null,
        reason:
          "Runtime event stream interrupted without authoritative terminal receipt; manual/receipt check required.",
        verified_at: now,
      });
    }
    if (managed.stoppedRemotely) {
      return Object.freeze({
        state: "stopped",
        remote_task_id: managed.handle.native_session_id,
        reason: "Execution stop confirmed by controlled host.",
        verified_at: now,
      });
    }
    return Object.freeze({
      state: managed.completed ? "delivered" : "running",
      remote_task_id: managed.handle.native_session_id,
      reason: managed.completed
        ? "Verified turn completion record."
        : "Session active.",
      verified_at: now,
    });
  }

  async requestStop(executionId: string): Promise<StopRequestOutcome> {
    await Promise.resolve();
    const managed = this.executions.get(executionId);
    if (!managed) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }
    managed.stopRequested = true;
    if (managed.streamBroken) {
      return Object.freeze({
        accepted_by_adapter: true,
        confirmed_stopped_remotely: false,
        resulting_state: "stop_requested",
        limitation_note: "设备连接中断，停止请求已记录，待进程恢复核对。",
      });
    }
    managed.stoppedRemotely = true;
    return Object.freeze({
      accepted_by_adapter: true,
      confirmed_stopped_remotely: true,
      resulting_state: "stopped",
      limitation_note: null,
    });
  }

  async resume(executionId: string): Promise<ExecutionHandle> {
    await Promise.resolve();
    const managed = this.executions.get(executionId);
    if (!managed) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Execution "${executionId}" not found.`,
      );
    }
    return managed.handle;
  }

  async answerUserQuestion(
    executionId: string,
    _questionId: string,
    answer: string,
  ): Promise<void> {
    assertAdapterCapability(this.describe(), "user_question", {
      allowSimulation: true,
    });
    await this.deliverInput(executionId, answer);
  }

  async answerNativeApproval(
    _executionId: string,
    _approvalId: string,
    _decision: "approve" | "deny",
  ): Promise<void> {
    await Promise.resolve();
    assertAdapterCapability(this.describe(), "native_approval", {
      allowSimulation: true,
    });
  }
}
