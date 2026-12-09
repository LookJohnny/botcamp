import {
  isCapabilityActionable,
  type ConnectorCapabilityManifest,
} from "./capabilities.js";
import { API_ERROR_CODES, BotCampApiError } from "./errors.js";

/**
 * BotCamp v0.7 Core Execution Permission Profiles, Dual-Tier Credential Claims,
 * Lean AgentProfile, and Scoped Data-Plane Schemas (PRD v0.7 Chapters 5, 6, 9.5, 9.6, 9.7, 9.9).
 */

export const EXECUTION_PERMISSION_PROFILES = Object.freeze([
  "read_only_probe",
  "managed_workspace",
  "interactive_native_approval",
] as const);

export type ExecutionPermissionProfile =
  (typeof EXECUTION_PERMISSION_PROFILES)[number];

export const BUILTIN_DEFAULT_AVATARS = Object.freeze([
  "builtin:bot-default-01",
  "builtin:bot-default-02",
  "builtin:bot-default-03",
  "builtin:bot-default-04",
] as const);

export type BuiltinDefaultAvatarRef = (typeof BUILTIN_DEFAULT_AVATARS)[number];

/**
 * P0 default single-layer controlled subtask delegation limit (PRD v0.7 Chapter 6, AT-05, AT-12).
 */
export const P0_DEFAULT_MAX_DELEGATION_DEPTH = 1;

export interface PermissionProfileValidationResult {
  readonly connector_id: string;
  readonly profile: ExecutionPermissionProfile;
  readonly allowed: true;
  readonly os_sandbox_enforced: boolean;
  readonly isolation_disclosure:
    | "read_only_mounted_inputs"
    | "managed_workspace_copy_without_os_sandbox"
    | "os_kernel_sandbox_enforced"
    | "verified_live_native_approval_bridge";
}

/**
 * Validates whether a connector can safely execute under the requested `ExecutionPermissionProfile`
 * without falling back to unsafe permission bypasses or rendering fake native approval controls
 * (`AT-17`, `AT-18`, `AT-33`).
 */
export function validatePermissionProfileForConnector(
  manifest: ConnectorCapabilityManifest,
  profile: ExecutionPermissionProfile,
  options?: { readonly allowSimulation?: boolean },
): PermissionProfileValidationResult {
  if (manifest.qualification_state === "pending_qualification") {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      403,
      `Connector "${manifest.connector_id}" is pending vendor qualification.`,
    );
  }
  if (manifest.qualification_state === "revoked") {
    throw new BotCampApiError(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
      403,
      `Connector "${manifest.connector_id}" authorization has been revoked.`,
    );
  }
  if (!isCapabilityActionable(manifest, "new_session", options)) {
    throw new BotCampApiError(
      API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
      400,
      `Connector "${manifest.connector_id}" cannot open actionable execution sessions.`,
    );
  }

  if (profile === "interactive_native_approval") {
    const nativeApprovalDecl = manifest.capabilities.native_approval;
    if (
      nativeApprovalDecl.support !== "supported" ||
      nativeApprovalDecl.evidence_level !== "verified_live"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
        400,
        `Connector "${manifest.connector_id}" does not have verified_live native_approval support; use "managed_workspace" or "read_only_probe" instead.`,
      );
    }
    return Object.freeze({
      connector_id: manifest.connector_id,
      profile,
      allowed: true,
      os_sandbox_enforced: manifest.os_sandbox_enforced,
      isolation_disclosure: "verified_live_native_approval_bridge",
    });
  }

  if (profile === "read_only_probe") {
    return Object.freeze({
      connector_id: manifest.connector_id,
      profile,
      allowed: true,
      os_sandbox_enforced: manifest.os_sandbox_enforced,
      isolation_disclosure: "read_only_mounted_inputs",
    });
  }

  return Object.freeze({
    connector_id: manifest.connector_id,
    profile: "managed_workspace",
    allowed: true,
    os_sandbox_enforced: manifest.os_sandbox_enforced,
    isolation_disclosure: manifest.os_sandbox_enforced
      ? "os_kernel_sandbox_enforced"
      : "managed_workspace_copy_without_os_sandbox",
  });
}

/**
 * Control-plane credential held by the local Runner daemon (`AT-34`).
 * Strictly barred from reading business conversations, channels, search indexes, or attachments.
 */
export interface DeviceControlCredentialClaims {
  readonly credential_kind: "device_control";
  readonly device_id: string;
  readonly owner_principal_id: string;
  readonly can_access_business_data: false;
  readonly allowed_control_ops: readonly (
    | "heartbeat"
    | "claim_dispatch_envelope"
    | "report_runner_status"
  )[];
}

/**
 * Short-lived data-plane token dynamically minted per `Attempt` (`AT-34`).
 * Bound to exact `allowed_citation_ids` and an isolated `artifact_upload_prefix`.
 */
export interface TaskScopedGrantClaims {
  readonly credential_kind: "task_scoped_grant";
  readonly scoped_grant_id: string;
  readonly resource_domain_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly allowed_citation_ids: readonly string[];
  readonly artifact_upload_prefix: string;
  readonly expires_at: string;
}

export interface AgentProfile {
  readonly agent_id: string;
  readonly owner_principal_id: string;
  readonly resource_domain_id: string;
  readonly display_name: string;
  readonly avatar_ref: string;
  readonly duty_version: number;
  readonly duty_summary: string;
  readonly connector_id: string;
  readonly default_permission_profile: ExecutionPermissionProfile;
  readonly connection_verified: boolean;
  readonly updated_at: string;
}

export interface AgentDutyVersionRecord {
  readonly agent_id: string;
  readonly duty_version: number;
  readonly duty_summary: string;
  readonly created_by_principal_id: string;
  readonly created_at: string;
}

export interface StagingFileEntry {
  readonly relative_path: string;
  readonly content_sha256: string;
  readonly byte_length: number;
  readonly source_citation_id?: string;
}

export interface StagingManifestRecord {
  readonly manifest_id: string;
  readonly resource_domain_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly direction: "input_staging" | "output_collection";
  readonly files: readonly StagingFileEntry[];
  readonly filtered_sensitive_count: number;
  readonly total_bytes: number;
  readonly created_at: string;
}
