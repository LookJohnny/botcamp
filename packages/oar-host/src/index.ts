import { randomUUID } from "node:crypto";
import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
  validatePermissionProfileForConnector,
  type CapabilityDeclaration,
  type CapabilityKey,
  type ConnectorCapabilityManifest,
  type ExecutionPermissionProfile,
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
  type InstallationSnapshot,
  type OrientOptions,
  type Runtime,
  type SessionOptions,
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

export {
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  isPathEqualOrInside,
  type ControlledOarLaunchConfig,
  type ForbiddenPermissionBypassLiteral,
} from "./permission-guard.js";

export type { Runtime as OarRuntime } from "@botiverse/oar";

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

export type ControlledOarRuntimeFamily = "codex" | "claude" | "antigravity";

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
  const orientOptions: OrientOptions = {
    depth: options?.depth ?? "local",
    ...(options?.runtimes ? { runtimes: options.runtimes } : {}),
    ...(options?.env ? { env: options.env } : {}),
    ...(options?.timeoutMs !== undefined
      ? { timeoutMs: options.timeoutMs }
      : {}),
  };

  const orientation = await orient(defaultRuntimes, orientOptions);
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
 * Thrown by `runLiveOarTurn` when the caller's `AbortSignal` fires mid-turn.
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
  readonly assistantText: string;
  readonly observedRecordCount: number;
  readonly effectiveCwd: string;
  readonly permissionProfile: ExecutionPermissionProfile | null;
}

const DEFAULT_LIVE_OAR_TURN_TIMEOUT_MS = 60_000;

/**
 * Runs a single real controlled OAR session turn (`TASK-V08-STEP2`, `TASK-V09-STEP1`):
 * 1. Enforces `assertSafeOarLaunchConfig` before touching any runtime binary.
 * 2. Resolves installation via `runtime.installation(...)` and rejects unavailable runtimes.
 * 3. Respects `runtime.refusedSessionOptions` (including `env` / `nativePermissions` / `launchArgs`).
 * 4. Streams record progress & partial text via `onProgress`, supports immediate `AbortSignal`
 *    cancellation via `OarTurnAbortedError`, and ALWAYS disposes the session in `finally`.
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
    defaultRuntimes.list().find((entry) => entry.id === input.runtimeFamily);
  if (!runtime) {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      409,
      `OAR runtime "${input.runtimeFamily}" is not registered in defaultRuntimes.`,
    );
  }

  const installation = await runtime.installation?.(
    effectiveLaunchConfig.env ? { env: effectiveLaunchConfig.env } : undefined,
  );
  if (!installation || installation.kind !== "available") {
    const detail =
      installation && "reason" in installation && typeof installation.reason === "string"
        ? redactSensitiveDiagnostics(installation.reason)
        : installation?.kind ?? "unavailable";
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      409,
      `OAR runtime "${runtime.id}" is not available on this host (${detail}).`,
    );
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
    if (effectiveLaunchConfig.env) {
      for (const [key, value] of Object.entries(effectiveLaunchConfig.env)) {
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

  const session = await runtime.session(installation, sessionOptions);
  let sessionDisposed = false;
  const disposeOnce = async (): Promise<void> => {
    if (sessionDisposed) {
      return;
    }
    sessionDisposed = true;
    try {
      await session.dispose();
    } catch {
      // Ignore disposal errors on already-exited sessions
    }
  };

  try {
    if (input.signal?.aborted) {
      throw new OarTurnAbortedError(runtime.id, "");
    }

    let observedRecordCount = 0;
    let lastProgressReportMs = 0;
    let accumulatedPartialText = "";

    input.onProgress?.({
      kind: "started",
      summary: `已启动 ${runtime.id} 受控会话，正在思考与执行...`,
      observedRecordCount: 0,
    });

    const unsubscribe = session.rawEvents((record) => {
      observedRecordCount += 1;
      let textUpdated = false;
      if (record.kind === "frame") {
        for (const evt of record.body.events) {
          if (evt.kind === "text_delta" && evt.text.length > 0) {
            accumulatedPartialText += evt.text;
            textUpdated = true;
          }
        }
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

    let abortTimer: ReturnType<typeof setTimeout> | null = null;
    let triggerAbortRef: (() => void) | null = null;
    const abortRace = new Promise<never>((_resolve, reject) => {
      const triggerAbort = (): void => {
        void session.abort().catch(() => {
          // Fallback to forced session disposal below
        });
        abortTimer = setTimeout(() => {
          void disposeOnce();
          reject(
            new OarTurnAbortedError(
              runtime.id,
              redactSensitiveDiagnostics(accumulatedPartialText),
            ),
          );
        }, 250);
        abortTimer.unref();
      };
      triggerAbortRef = triggerAbort;
      if (input.signal) {
        if (input.signal.aborted) {
          triggerAbort();
        } else {
          input.signal.addEventListener("abort", triggerAbort, { once: true });
        }
      }
    });
    // Prevent unhandled rejection if promptAndWait settles before abortRace
    abortRace.catch(() => undefined);

    try {
      const run = await Promise.race([
        promptAndWait(session, input.prompt, {
          timeoutMs: input.timeoutMs ?? DEFAULT_LIVE_OAR_TURN_TIMEOUT_MS,
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        }),
        abortRace,
      ]);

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

      const rawAssistantText =
        run.kind === "ended" || run.kind === "interrupted"
          ? run.text
          : run.kind === "rejected"
            ? `运行时拒绝了本次请求：${run.reason}`
            : "";

      return Object.freeze({
        runtimeId: runtime.id,
        turnKind: run.kind,
        assistantText: redactSensitiveDiagnostics(rawAssistantText),
        observedRecordCount,
        effectiveCwd: effectiveLaunchConfig.cwd,
        permissionProfile: effectiveLaunchConfig.permissionProfile ?? null,
      });
    } finally {
      if (abortTimer !== null) {
        clearTimeout(abortTimer);
      }
      if (input.signal && triggerAbortRef) {
        input.signal.removeEventListener("abort", triggerAbortRef);
      }
      unsubscribe();
    }
  } finally {
    await disposeOnce();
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

    const displayName =
      this.runtimeFamily === "codex"
        ? "Codex (Local Controlled Host)"
        : this.runtimeFamily === "claude"
          ? "Claude Code (Local Controlled Host)"
          : "Antigravity (Local Controlled Host)";

    const vendor =
      this.runtimeFamily === "codex"
        ? "OpenAI"
        : this.runtimeFamily === "claude"
          ? "Anthropic"
          : "Google";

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
    const probe = this.probeRuntimeFn
      ? await this.probeRuntimeFn()
      : (
          await probeLocalEnvironment({
            runtimes: [this.runtimeFamily],
            depth: this.orientDepth,
            ...(this.baseLaunchConfig.env
              ? { env: this.baseLaunchConfig.env }
              : {}),
            timeoutMs: 10_000,
          })
        ).runtimes.find((entry) => entry.id === this.runtimeFamily) ?? null;

    const osEnforced = this.baseLaunchConfig.osSandboxEnforced === true;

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
    } else if (!probe.authenticated) {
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
