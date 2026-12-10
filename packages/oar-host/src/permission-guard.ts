import fs from "node:fs";
import path from "node:path";
import type {
  ExecutionPermissionProfile,
  OarRuntimeFamily,
} from "@botcamp/contracts";

/**
 * Permission policy guard for @botcamp/oar-host.
 *
 * This module is the sole permitted location for referencing forbidden upstream
 * bypass flags so BotCamp can reject them before any runtime process spawns.
 */
export const FORBIDDEN_PERMISSION_BYPASS_LITERALS = Object.freeze([
  "danger-full-access",
  "dangerously-skip-permissions",
] as const);

export type ForbiddenPermissionBypassLiteral =
  (typeof FORBIDDEN_PERMISSION_BYPASS_LITERALS)[number];

export interface ControlledOarLaunchConfig {
  readonly cwd: string;
  readonly runtimeFamily?: OarRuntimeFamily | "scripted";
  readonly sessionMode?: "new" | "resume" | "fork";
  readonly permissionProfile?: ExecutionPermissionProfile;
  /**
   * Runner-managed isolated workspace root (required when `permissionProfile === "managed_workspace"`).
   * `cwd` must resolve strictly inside or equal to this directory (symlink-aware).
   */
  readonly managedWorkspaceRoot?: string;
  /**
   * Original user source project directory; used to guarantee `read_only_probe` and
   * `managed_workspace` never expose the live original source tree as a writable `cwd`.
   */
  readonly sourceProjectDir?: string;
  /**
   * When true under `read_only_probe`, verifies that an existing `cwd` directory has
   * OS write permission bits cleared (`(mode & 0o222) === 0`).
   */
  readonly requireOsReadOnlyCwd?: boolean;
  /**
   * Must be strictly `true` (backed by connector `verified_live` evidence) to launch
   * under `interactive_native_approval`.
   */
  readonly nativeApprovalVerifiedLive?: boolean;
  readonly nativePermissions?: "inherit";
  readonly claudePermissionMode?: "dontAsk" | "plan" | "acceptEdits";
  readonly claudeUserQuestions?: "host" | "disabled";
  readonly osSandboxEnforced?: boolean;
  readonly launchArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string | null>>;
}

export class OarPermissionPolicyError extends Error {
  readonly violationToken: string;
  readonly sourceField: "launchArgs" | "env" | "runtimePolicy";

  constructor(
    violationToken: string,
    sourceField: "launchArgs" | "env" | "runtimePolicy",
    customMessage?: string,
  ) {
    super(
      customMessage ??
        `Blocked forbidden OAR permission bypass "${violationToken}" in ${sourceField}.`,
    );
    this.name = "OarPermissionPolicyError";
    this.violationToken = violationToken;
    this.sourceField = sourceField;
  }
}

function findForbiddenLiteral(
  value: string,
): ForbiddenPermissionBypassLiteral | null {
  const normalized = value.toLowerCase();
  for (const token of FORBIDDEN_PERMISSION_BYPASS_LITERALS) {
    if (normalized.includes(token)) {
      return token;
    }
  }
  return null;
}

function resolveCanonicalPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs)) {
    return fs.realpathSync(abs);
  }
  // Walk up to the nearest existing ancestor so symlinked parent prefixes are resolved too
  const tailSegments: string[] = [];
  let cursor = abs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    tailSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.join(fs.realpathSync(cursor), ...tailSegments);
}

export function isPathEqualOrInside(
  candidatePath: string,
  parentDir: string,
): boolean {
  const canonicalCandidate = resolveCanonicalPath(candidatePath);
  const canonicalParent = resolveCanonicalPath(parentDir);
  const rel = path.relative(canonicalParent, canonicalCandidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function pathsOverlap(dirA: string, dirB: string): boolean {
  return isPathEqualOrInside(dirA, dirB) || isPathEqualOrInside(dirB, dirA);
}

const READ_ONLY_FORBIDDEN_WRITE_ARG_PATTERNS: readonly RegExp[] = [
  /^workspace-write$/i,
  /^--?accept-?edits?$/i,
  /^acceptEdits$/,
  /^--write$/i,
];

function validatePermissionProfileRules(
  config: ControlledOarLaunchConfig,
): void {
  const profile = config.permissionProfile;
  if (!profile) {
    return;
  }

  if (profile === "read_only_probe") {
    if (
      config.sourceProjectDir !== undefined &&
      config.sourceProjectDir.trim().length > 0 &&
      isPathEqualOrInside(config.cwd, config.sourceProjectDir)
    ) {
      throw new OarPermissionPolicyError(
        "read-only-probe-source-dir-exposed",
        "runtimePolicy",
        `read_only_probe refuses to expose original source directory "${config.sourceProjectDir}" directly as cwd "${config.cwd}"; mount a read-only inputs/workspace directory instead.`,
      );
    }

    if (config.claudePermissionMode === "acceptEdits") {
      throw new OarPermissionPolicyError(
        "read-only-probe-write-mode",
        "runtimePolicy",
        'read_only_probe forbids claudePermissionMode: "acceptEdits"; use "plan" or "dontAsk".',
      );
    }

    if (config.launchArgs) {
      for (const arg of config.launchArgs) {
        if (READ_ONLY_FORBIDDEN_WRITE_ARG_PATTERNS.some((p) => p.test(arg.trim()))) {
          throw new OarPermissionPolicyError(
            "read-only-probe-write-arg",
            "launchArgs",
            `read_only_probe forbids write-enabling launch argument "${arg}".`,
          );
        }
      }
    }

    if (config.requireOsReadOnlyCwd === true) {
      if (!fs.existsSync(config.cwd)) {
        throw new OarPermissionPolicyError(
          "read-only-cwd-missing",
          "runtimePolicy",
          `read_only_probe requires an existing OS read-only directory at "${config.cwd}".`,
        );
      }
      const stat = fs.statSync(config.cwd);
      if (!stat.isDirectory()) {
        throw new OarPermissionPolicyError(
          "read-only-cwd-not-directory",
          "runtimePolicy",
          `read_only_probe cwd "${config.cwd}" must be a directory.`,
        );
      }
      if ((stat.mode & 0o222) !== 0) {
        throw new OarPermissionPolicyError(
          "read-only-cwd-writable",
          "runtimePolicy",
          `read_only_probe cwd "${config.cwd}" still has OS write bits enabled (mode 0o${(stat.mode & 0o777).toString(8)}); expected read-only directory.`,
        );
      }
    }
    return;
  }

  if (profile === "managed_workspace") {
    const managedRoot = config.managedWorkspaceRoot?.trim() ?? "";
    if (managedRoot.length === 0) {
      throw new OarPermissionPolicyError(
        "missing-managed-workspace-root",
        "runtimePolicy",
        'managed_workspace requires an explicit Runner-created managedWorkspaceRoot.',
      );
    }

    if (!isPathEqualOrInside(config.cwd, managedRoot)) {
      throw new OarPermissionPolicyError(
        "cwd-outside-managed-workspace",
        "runtimePolicy",
        `managed_workspace cwd "${config.cwd}" escapes controlled workspace root "${managedRoot}".`,
      );
    }

    if (
      config.sourceProjectDir !== undefined &&
      config.sourceProjectDir.trim().length > 0
    ) {
      if (pathsOverlap(managedRoot, config.sourceProjectDir)) {
        throw new OarPermissionPolicyError(
          "managed-workspace-overlaps-source",
          "runtimePolicy",
          `managedWorkspaceRoot "${managedRoot}" must be strictly isolated from original sourceProjectDir "${config.sourceProjectDir}".`,
        );
      }
      if (isPathEqualOrInside(config.cwd, config.sourceProjectDir)) {
        throw new OarPermissionPolicyError(
          "cwd-targets-original-source",
          "runtimePolicy",
          `managed_workspace cwd "${config.cwd}" must not point into original sourceProjectDir "${config.sourceProjectDir}".`,
        );
      }
    }
    return;
  }

  // profile === "interactive_native_approval"
  if (config.nativeApprovalVerifiedLive !== true) {
    throw new OarPermissionPolicyError(
      "native-approval-not-verified-live",
      "runtimePolicy",
      'interactive_native_approval cannot launch without verified_live native_approval bridge evidence; use "managed_workspace" or "read_only_probe".',
    );
  }
}

/**
 * Validates OAR launch options before any process/session spawns (Step G0-05 & Step 2, AT-17, AT-33):
 * 1. Always blocks `danger-full-access` and `dangerously-skip-permissions` in args and env.
 * 2. Enforces 3-tier `ExecutionPermissionProfile` boundaries (`read_only_probe`, `managed_workspace`,
 *    `interactive_native_approval`).
 * 3. Requires explicit `nativePermissions: "inherit"` for Codex (`new` / `resume` / `fork`).
 * 4. Requires explicit controlled `claudePermissionMode` for Claude (`acceptEdits` permitted ONLY
 *    inside a verified `managed_workspace` isolated copy) and blocks conflicting `claudeUserQuestions: "host"`.
 */
export function assertSafeOarLaunchConfig(
  config: ControlledOarLaunchConfig,
): void {
  if (config.launchArgs) {
    for (const arg of config.launchArgs) {
      const hit = findForbiddenLiteral(arg);
      if (hit !== null) {
        throw new OarPermissionPolicyError(hit, "launchArgs");
      }
    }
  }

  if (config.env) {
    for (const [key, value] of Object.entries(config.env)) {
      const keyHit = findForbiddenLiteral(key);
      if (keyHit !== null) {
        throw new OarPermissionPolicyError(keyHit, "env");
      }
      if (typeof value === "string") {
        const valueHit = findForbiddenLiteral(value);
        if (valueHit !== null) {
          throw new OarPermissionPolicyError(valueHit, "env");
        }
      }
    }
  }

  validatePermissionProfileRules(config);

  if (
    config.runtimeFamily === "codex" &&
    config.nativePermissions !== "inherit"
  ) {
    throw new OarPermissionPolicyError(
      "missing-codex-inherit",
      "runtimePolicy",
      `Codex (${config.sessionMode ?? "new"}) must explicitly pass nativePermissions: "inherit" rather than falling back to upstream defaults.`,
    );
  }

  if (config.runtimeFamily === "claude") {
    const mode = config.claudePermissionMode;
    const isAllowedClaudeMode =
      mode === "dontAsk" ||
      mode === "plan" ||
      (mode === "acceptEdits" &&
        config.permissionProfile === "managed_workspace");

    if (!isAllowedClaudeMode) {
      throw new OarPermissionPolicyError(
        "missing-claude-permission-mode",
        "runtimePolicy",
        'Claude Code must explicitly configure controlled claudePermissionMode ("dontAsk", "plan", or "acceptEdits" exclusively under "managed_workspace").',
      );
    }
    if (config.claudeUserQuestions === "host") {
      throw new OarPermissionPolicyError(
        "claude-host-questions-conflict",
        "runtimePolicy",
        "Claude adapter forbids combining userQuestions: 'host' with explicit permission-mode.",
      );
    }
  }
}
