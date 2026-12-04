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
  readonly nativePermissions?: "inherit";
  readonly launchArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string | null>>;
}

export class OarPermissionPolicyError extends Error {
  readonly violationToken: ForbiddenPermissionBypassLiteral;
  readonly sourceField: "launchArgs" | "env";

  constructor(
    violationToken: ForbiddenPermissionBypassLiteral,
    sourceField: "launchArgs" | "env",
  ) {
    super(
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
}
