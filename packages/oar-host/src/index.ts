import { definePackageBoundary } from "@botcamp/contracts";
import {
  createRuntimeRegistry,
  defaultRuntimes,
  orient,
  type OrientOptions,
  type Orientation,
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
  type ControlledOarLaunchConfig,
  type ForbiddenPermissionBypassLiteral,
} from "./permission-guard.js";

export const OAR_HOST_PACKAGE = definePackageBoundary({
  name: "@botcamp/oar-host",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Controlled Node.js host wrapper over Apache-2.0 @botiverse/oar; blocks unsafe permission defaults and hides raw process handles.",
});

export const OAR_UPSTREAM_BASELINE = Object.freeze({
  packageName: "@botiverse/oar",
  version: "0.143.0",
  license: "Apache-2.0",
  repository: "https://github.com/botiverse/oar",
  brandsNoticePath: "assets/brands/NOTICE.md",
} as const);

export interface ControlledRuntimeProbeSummary {
  readonly id: string;
  readonly installationKind: string;
  readonly authKind: string;
}

export interface ControlledOrientationSnapshot {
  readonly observedAt: string;
  readonly depth: "local" | "account" | "models";
  readonly runtimes: readonly ControlledRuntimeProbeSummary[];
}

export interface ControlledLocalOrientOptions {
  readonly runtimes?: readonly string[];
  readonly timeoutMs?: number;
}

export interface ControlledScriptedSmokeInput {
  readonly prompt: string;
  readonly scriptedReply: string;
  readonly launchConfig: ControlledOarLaunchConfig;
}

export interface ControlledScriptedSmokeSummary {
  readonly runtimeId: string;
  readonly turnKind: "ended" | "handled" | "rejected" | "interrupted";
  readonly assistantText: string;
  readonly finalStatusKind: "idle" | "running";
  readonly observedRecordCount: number;
}

function projectOrientation(
  orientation: Orientation,
): ControlledOrientationSnapshot {
  return Object.freeze({
    observedAt: orientation.observedAt,
    depth: orientation.depth,
    runtimes: Object.freeze(
      orientation.runtimes.map((runtime) =>
        Object.freeze({
          id: runtime.id,
          installationKind: runtime.installation.kind,
          authKind: runtime.auth.kind,
        }),
      ),
    ),
  });
}

/**
 * Runs a bounded local-only OAR `orient` probe and returns a plain,
 * serializable summary without leaking Node process or runtime handles.
 */
export async function probeLocalEnvironment(
  options?: ControlledLocalOrientOptions,
): Promise<ControlledOrientationSnapshot> {
  const orientOptions: OrientOptions = {
    depth: "local",
    ...(options?.runtimes ? { runtimes: options.runtimes } : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };

  const orientation = await orient(defaultRuntimes, orientOptions);
  return projectOrientation(orientation);
}

/**
 * Executes a deterministic, zero-binary smoke check against OAR's
 * `orient`, `observe`, and `testing/scriptedRuntime` public entrypoints.
 */
export async function runControlledScriptedSmoke(
  input: ControlledScriptedSmokeInput,
): Promise<ControlledScriptedSmokeSummary> {
  assertSafeOarLaunchConfig(input.launchConfig);

  const runtime = scriptedRuntime({
    id: "botcamp-scripted-smoke",
    model: "scripted-smoke-1",
    turn(turn) {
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
      });
    } finally {
      unsubscribe();
    }
  } finally {
    await session.dispose();
  }
}
