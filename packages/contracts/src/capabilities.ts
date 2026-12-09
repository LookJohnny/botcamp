export const EVIDENCE_LEVELS = Object.freeze([
  "declared",
  "mock_passed",
  "probed",
  "verified_live",
] as const);

export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export const CONNECTOR_DISPLAY_TIERS = Object.freeze([
  "platform_verified",
  "connector_declared",
  "remote_self_reported",
  "unavailable",
] as const);

export type ConnectorDisplayTier = (typeof CONNECTOR_DISPLAY_TIERS)[number];

export const EXECUTION_MODES = Object.freeze([
  "local_runner",
  "cloud_worker",
  "desktop_remote",
] as const);

export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const CONNECTOR_QUALIFICATION_STATES = Object.freeze([
  "pending_qualification",
  "mock_only",
  "authorized_verified",
  "revoked",
] as const);

export type ConnectorQualificationState =
  (typeof CONNECTOR_QUALIFICATION_STATES)[number];

export const CAPABILITY_KEYS = Object.freeze([
  "auth",
  "new_session",
  "resume_session",
  "fork_session",
  "events",
  "user_question",
  "native_approval",
  "platform_approval_coop",
  "stop",
  "artifacts",
  "reconcile_status",
  "reverse_platform_tools",
  "idempotent_create",
] as const);

export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export interface CapabilityDeclaration {
  readonly capability: CapabilityKey;
  readonly support: "supported" | "partial" | "unsupported";
  readonly evidence_level: EvidenceLevel;
  readonly adapter_version: string;
  readonly runtime_version: string;
  readonly platform: string;
  readonly verified_at: string | null;
  readonly limitations: readonly string[];
}

export interface ConnectorCapabilityManifest {
  readonly connector_id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly mode: ExecutionMode;
  readonly qualification_state: ConnectorQualificationState;
  readonly display_tier: ConnectorDisplayTier;
  readonly requires_local_runner: boolean;
  readonly requires_desktop_online: boolean;
  readonly os_sandbox_enforced: boolean;
  readonly capabilities: Readonly<Record<CapabilityKey, CapabilityDeclaration>>;
}

/**
 * Determines whether a connector capability can be exposed as actionable in UI/API.
 * Only `authorized_verified` connectors with `verified_live` or `probed` support
 * (or controlled `mock_only` in explicit simulation sandboxes) may enable actions.
 */
export function isCapabilityActionable(
  manifest: ConnectorCapabilityManifest,
  capability: CapabilityKey,
  options?: { readonly allowSimulation?: boolean },
): boolean {
  const decl = manifest.capabilities[capability];
  if (decl.support === "unsupported") {
    return false;
  }
  if (manifest.qualification_state === "authorized_verified") {
    return decl.evidence_level === "verified_live" || decl.evidence_level === "probed";
  }
  if (
    options?.allowSimulation === true &&
    manifest.qualification_state === "mock_only"
  ) {
    return (
      decl.evidence_level === "mock_passed" ||
      decl.evidence_level === "probed" ||
      decl.evidence_level === "verified_live"
    );
  }
  return false;
}
