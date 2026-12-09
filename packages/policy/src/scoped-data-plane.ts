import { createHash, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type DeviceControlCredentialClaims,
  type ExecutionPermissionProfile,
  type TaskScopedGrantClaims,
} from "@botcamp/contracts";
import type { DomainObjectRecord, PolicyEngine } from "./index.js";

export type DeviceControlOperation =
  DeviceControlCredentialClaims["allowed_control_ops"][number];

const DEFAULT_DEVICE_CONTROL_OPS: readonly DeviceControlOperation[] =
  Object.freeze([
    "heartbeat",
    "claim_dispatch_envelope",
    "report_runner_status",
  ] as const);

const DEFAULT_TASK_GRANT_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SAFE_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

export interface IssueDeviceControlCredentialInput {
  readonly device_id: string;
  readonly owner_principal_id: string;
}

export interface IssuedDeviceControlCredential {
  readonly raw_token: string;
  readonly claims: DeviceControlCredentialClaims;
}

export interface MintTaskScopedGrantInput {
  readonly resource_domain_id: string;
  readonly grantee_principal_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly execution_generation: number;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly allowed_citation_ids: readonly string[];
  readonly ttl_ms?: number;
  readonly now_ms?: number;
}

export interface IssuedTaskScopedGrant {
  readonly raw_token: string;
  readonly claims: TaskScopedGrantClaims;
}

export interface AuthorizeCitationFetchInput {
  readonly raw_token: string;
  readonly citation_id: string;
  readonly current_latest_generation?: number;
  readonly now_ms?: number;
}

export interface AuthorizedCitationFetchResult {
  readonly claims: TaskScopedGrantClaims;
  readonly grantee_principal_id: string;
  readonly object: DomainObjectRecord;
}

export interface AuthorizeArtifactUploadInput {
  readonly raw_token: string;
  readonly relative_upload_path: string;
  readonly byte_length: number;
  readonly max_upload_bytes?: number;
  readonly current_latest_generation?: number;
  readonly now_ms?: number;
}

export interface AuthorizedArtifactUploadResult {
  readonly claims: TaskScopedGrantClaims;
  readonly grantee_principal_id: string;
  readonly safe_relative_path: string;
  readonly storage_object_key: string;
}

export interface VerifiedTaskScopedGrantContext {
  readonly claims: TaskScopedGrantClaims;
  readonly grantee_principal_id: string;
}

interface StoredDeviceControlRecord {
  readonly token_sha256: string;
  readonly claims: DeviceControlCredentialClaims;
  revoked_at: string | null;
}

interface StoredTaskScopedGrantRecord {
  readonly token_sha256: string;
  readonly grantee_principal_id: string;
  readonly claims: TaskScopedGrantClaims;
  revoked_at: string | null;
}

function sha256Hex(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function assertSafePathSegment(label: string, value: string): string {
  const trimmed = value.trim();
  if (
    !SAFE_SEGMENT_PATTERN.test(trimmed) ||
    trimmed === "." ||
    trimmed === ".."
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ${label} "${trimmed}" for scoped data-plane path prefix.`,
    );
  }
  return trimmed;
}

export function normalizeSafeUploadRelativePath(rawRelPath: string): string {
  if (rawRelPath.includes("\0")) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      "Upload relative path must not contain NUL bytes.",
    );
  }
  const posix = rawRelPath.replace(/\\/g, "/");
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Absolute upload path "${rawRelPath}" is forbidden.`,
    );
  }
  const rawSegments = posix.split("/");
  for (const segment of rawSegments) {
    if (segment === "..") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Path traversal "${rawRelPath}" is forbidden in artifact upload path.`,
      );
    }
  }
  const normalized = path.posix.normalize(posix);
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Invalid artifact upload relative path "${rawRelPath}".`,
    );
  }
  return normalized;
}

/**
 * Dual-Tier Credential Isolation & Scoped Data-Plane Authorizer (PRD v0.7 Ch 9.7,
 * `TASK-V07-STEP3`, `AT-04`, `AT-11`, `AT-20`, `AT-34`):
 *
 * - Control-plane `DeviceControlCredential`: strictly limited to runner control ops
 *   (`heartbeat`, `claim_dispatch_envelope`, `report_runner_status`); blocked (`403`)
 *   from touching any business data plane or search endpoint.
 * - Data-plane `TaskScopedGrantToken`: short-lived per-Attempt token bound to an exact
 *   `allowed_citation_ids` allowlist and isolated `artifact_upload_prefix`; re-verifies
 *   live object permissions via `PolicyEngine` on every fetch and supports immediate
 *   revocation by `attempt_id` or object/domain access loss.
 * - Stores ONLY SHA-256 digests of issued tokens — zero plaintext secrets retained (`AT-20`).
 */
export class ScopedDataPlaneAuthorizer {
  private readonly policy: PolicyEngine;
  private readonly deviceCredentialsByHash = new Map<
    string,
    StoredDeviceControlRecord
  >();
  private readonly taskGrantsByHash = new Map<
    string,
    StoredTaskScopedGrantRecord
  >();

  constructor(policy: PolicyEngine) {
    this.policy = policy;
    this.policy.onGrantRevoked((grant) => {
      const targetObjectId =
        grant.target_object_id === "*" ? undefined : grant.target_object_id;
      this.revokeMatchingTaskGrants({
        resourceDomainId: grant.resource_domain_id,
        granteePrincipalId: grant.grantee_principal_id,
        ...(targetObjectId !== undefined ? { objectId: targetObjectId } : {}),
        ...(grant.revoked_at !== null ? { revokedAtIso: grant.revoked_at } : {}),
      });
    });
  }

  /**
   * Issues a control-plane `DeviceControlCredential`. Only its SHA-256 digest is persisted.
   */
  issueDeviceControlCredential(
    params: IssueDeviceControlCredentialInput,
  ): IssuedDeviceControlCredential {
    const deviceId = params.device_id.trim();
    const ownerPrincipalId = params.owner_principal_id.trim();
    if (deviceId.length === 0 || ownerPrincipalId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "device_id and owner_principal_id are required to issue a device control credential.",
      );
    }

    const rawToken = `bc_dev_${randomBytes(32).toString("base64url")}`;
    const tokenSha256 = sha256Hex(rawToken);
    const claims: DeviceControlCredentialClaims = Object.freeze({
      credential_kind: "device_control",
      device_id: deviceId,
      owner_principal_id: ownerPrincipalId,
      can_access_business_data: false,
      allowed_control_ops: DEFAULT_DEVICE_CONTROL_OPS,
    });

    this.deviceCredentialsByHash.set(tokenSha256, {
      token_sha256: tokenSha256,
      claims,
      revoked_at: null,
    });

    return Object.freeze({
      raw_token: rawToken,
      claims,
    });
  }

  /**
   * Registers an explicit bootstrap/development `DeviceControlCredential` (stores ONLY SHA-256).
   * Enables local `api` + `runner` daemons to share a configured credential while retaining
   * identical dual-tier control-plane vs data-plane isolation (`AT-34`).
   */
  registerBootstrapDeviceControlCredential(params: {
    readonly device_id: string;
    readonly owner_principal_id: string;
    readonly raw_token: string;
  }): DeviceControlCredentialClaims {
    const deviceId = params.device_id.trim();
    const ownerPrincipalId = params.owner_principal_id.trim();
    const rawToken = params.raw_token.trim();
    if (
      deviceId.length === 0 ||
      ownerPrincipalId.length === 0 ||
      rawToken.length < 12
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Bootstrap device control credential requires device_id, owner_principal_id, and raw_token (>= 12 chars).",
      );
    }

    const tokenSha256 = sha256Hex(rawToken);
    const claims: DeviceControlCredentialClaims = Object.freeze({
      credential_kind: "device_control",
      device_id: deviceId,
      owner_principal_id: ownerPrincipalId,
      can_access_business_data: false,
      allowed_control_ops: DEFAULT_DEVICE_CONTROL_OPS,
    });

    this.deviceCredentialsByHash.set(tokenSha256, {
      token_sha256: tokenSha256,
      claims,
      revoked_at: null,
    });

    return claims;
  }

  /**
   * Verifies a `DeviceControlCredential` for an explicit control-plane operation.
   * Rejects `TaskScopedGrantToken` or unknown/revoked credentials.
   */
  verifyDeviceControlOperation(
    rawToken: string,
    op: DeviceControlOperation,
  ): DeviceControlCredentialClaims {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Missing device control credential.",
      );
    }

    const digest = sha256Hex(trimmed);
    if (this.taskGrantsByHash.has(digest)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "Task-scoped data-plane grants cannot perform runner control-plane operations.",
      );
    }

    const record = this.deviceCredentialsByHash.get(digest);
    if (!record) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or unknown device control credential.",
      );
    }
    if (record.revoked_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Device control credential for device "${record.claims.device_id}" has been revoked.`,
      );
    }
    if (!record.claims.allowed_control_ops.includes(op)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Device control credential does not allow operation "${op}".`,
      );
    }

    return record.claims;
  }

  /**
   * Returns true if `rawToken` corresponds to a registered `DeviceControlCredential`.
   */
  isDeviceControlCredential(rawToken: string): boolean {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return false;
    }
    return this.deviceCredentialsByHash.has(sha256Hex(trimmed));
  }

  /**
   * Hard guard (`AT-34`): throws `403 FORBIDDEN_RESOURCE_DOMAIN` if a caller presents
   * a `DeviceControlCredential` on any business data-plane or search operation.
   */
  assertNotDeviceControlCredentialForDataPlane(rawToken: string): void {
    if (this.isDeviceControlCredential(rawToken)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Device control credentials cannot access business data plane.",
      );
    }
  }

  /**
   * Mints a short-lived `TaskScopedGrantToken` bound to a specific Attempt,
   * `allowed_citation_ids` allowlist, and isolated `artifact_upload_prefix`.
   */
  mintTaskScopedGrant(
    params: MintTaskScopedGrantInput,
  ): IssuedTaskScopedGrant {
    const resourceDomainId = assertSafePathSegment(
      "resource_domain_id",
      params.resource_domain_id,
    );
    const taskId = assertSafePathSegment("task_id", params.task_id);
    const attemptId = assertSafePathSegment("attempt_id", params.attempt_id);
    const granteePrincipalId = params.grantee_principal_id.trim();

    if (granteePrincipalId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "grantee_principal_id is required to mint a task-scoped grant.",
      );
    }
    if (
      !Number.isInteger(params.execution_generation) ||
      params.execution_generation < 1
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "execution_generation must be an integer >= 1.",
      );
    }

    const ttlMs = params.ttl_ms ?? DEFAULT_TASK_GRANT_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "ttl_ms must be a positive finite number.",
      );
    }

    // Verify principal and resource domain validity via PolicyEngine
    const principal = this.policy.getPrincipal(granteePrincipalId);
    if (!principal) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Unknown grantee principal "${granteePrincipalId}".`,
      );
    }
    const domain = this.policy.getResourceDomain(resourceDomainId);
    if (!domain) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Unknown or inaccessible ResourceDomain "${resourceDomainId}".`,
      );
    }

    const uniqueCitationIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of params.allowed_citation_ids) {
      const id = rawId.trim();
      if (id.length > 0 && !seen.has(id)) {
        seen.add(id);
        uniqueCitationIds.push(id);
      }
    }

    const nowMs = params.now_ms ?? Date.now();
    const expiresAtIso = new Date(nowMs + ttlMs).toISOString();
    const rawToken = `bc_tsg_${randomBytes(32).toString("base64url")}`;
    const tokenSha256 = sha256Hex(rawToken);
    const scopedGrantId = `tsg_${randomUUID()}`;
    const artifactUploadPrefix = `artifacts/${resourceDomainId}/${taskId}/${attemptId}/`;

    const claims: TaskScopedGrantClaims = Object.freeze({
      credential_kind: "task_scoped_grant",
      scoped_grant_id: scopedGrantId,
      resource_domain_id: resourceDomainId,
      task_id: taskId,
      attempt_id: attemptId,
      execution_generation: params.execution_generation,
      permission_profile: params.permission_profile,
      allowed_citation_ids: Object.freeze(uniqueCitationIds),
      artifact_upload_prefix: artifactUploadPrefix,
      expires_at: expiresAtIso,
    });

    this.taskGrantsByHash.set(tokenSha256, {
      token_sha256: tokenSha256,
      grantee_principal_id: granteePrincipalId,
      claims,
      revoked_at: null,
    });

    return Object.freeze({
      raw_token: rawToken,
      claims,
    });
  }

  private resolveActiveTaskGrant(params: {
    readonly raw_token: string;
    readonly current_latest_generation?: number;
    readonly now_ms?: number;
  }): StoredTaskScopedGrantRecord {
    const trimmed = params.raw_token.trim();
    if (trimmed.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Missing task-scoped grant token.",
      );
    }

    const digest = sha256Hex(trimmed);
    if (this.deviceCredentialsByHash.has(digest)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Device control credentials cannot access business data plane.",
      );
    }

    const record = this.taskGrantsByHash.get(digest);
    if (!record) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or unknown task-scoped grant token.",
      );
    }

    if (record.revoked_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Task-scoped grant "${record.claims.scoped_grant_id}" has been revoked.`,
      );
    }

    const nowMs = params.now_ms ?? Date.now();
    if (nowMs >= Date.parse(record.claims.expires_at)) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Task-scoped grant "${record.claims.scoped_grant_id}" has expired.`,
      );
    }

    if (
      params.current_latest_generation !== undefined &&
      record.claims.execution_generation < params.current_latest_generation
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.STALE_EXECUTION_GENERATION,
        409,
        `Task-scoped grant generation ${String(record.claims.execution_generation)} is stale (< ${String(params.current_latest_generation)}).`,
      );
    }

    return record;
  }

  /**
   * Verifies that `raw_token` is an active, unrevoked, unexpired `TaskScopedGrantToken`
   * permitted to upload artifacts (blocks `DeviceControlCredential` and `read_only_probe`).
   */
  verifyTaskScopedGrantForUpload(params: {
    readonly raw_token: string;
    readonly current_latest_generation?: number;
    readonly now_ms?: number;
  }): VerifiedTaskScopedGrantContext {
    const record = this.resolveActiveTaskGrant(params);
    if (record.claims.permission_profile === "read_only_probe") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        'Artifact upload is forbidden under "read_only_probe" permission profile.',
      );
    }
    return Object.freeze({
      claims: record.claims,
      grantee_principal_id: record.grantee_principal_id,
    });
  }

  /**
   * Authorizes a downstream citation fetch using a `TaskScopedGrantToken` (`AT-04`, `AT-11`, `AT-34`):
   * 1. Rejects `DeviceControlCredential` (`403 FORBIDDEN_RESOURCE_DOMAIN`).
   * 2. Validates token is unrevoked, unexpired, and not stale generation (`409`).
   * 3. Requires `citation_id` to be strictly present in `claims.allowed_citation_ids`.
   * 4. Re-verifies live access against `PolicyEngine` (catching mid-flight Grant revocation).
   */
  authorizeCitationFetch(
    params: AuthorizeCitationFetchInput,
  ): AuthorizedCitationFetchResult {
    const record = this.resolveActiveTaskGrant({
      raw_token: params.raw_token,
      ...(params.current_latest_generation !== undefined
        ? { current_latest_generation: params.current_latest_generation }
        : {}),
      ...(params.now_ms !== undefined ? { now_ms: params.now_ms } : {}),
    });

    const citationId = params.citation_id.trim();
    if (
      citationId.length === 0 ||
      !record.claims.allowed_citation_ids.includes(citationId)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Citation "${citationId}" is not in the task-scoped grant allowlist.`,
      );
    }

    const obj = this.policy.getDomainObject(citationId);
    if (!obj || obj.resource_domain_id !== record.claims.resource_domain_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Citation "${citationId}" is unavailable in resource domain "${record.claims.resource_domain_id}".`,
      );
    }

    const nowMs = params.now_ms ?? Date.now();
    // Live callback into PolicyEngine to enforce real-time Grant revocation (AT-11)
    this.policy.authorize({
      resolved_principal_id: record.grantee_principal_id,
      resource_domain_id: record.claims.resource_domain_id,
      action: "read",
      object_id: obj.object_id,
      object_version: obj.version,
      nowIso: new Date(nowMs).toISOString(),
    });

    return Object.freeze({
      claims: record.claims,
      grantee_principal_id: record.grantee_principal_id,
      object: obj,
    });
  }

  /**
   * Authorizes an upstream artifact upload and returns a controlled storage object key
   * scoped under `${claims.artifact_upload_prefix}${safeRelPath}` (never a public URL).
   */
  authorizeArtifactUpload(
    params: AuthorizeArtifactUploadInput,
  ): AuthorizedArtifactUploadResult {
    const verified = this.verifyTaskScopedGrantForUpload({
      raw_token: params.raw_token,
      ...(params.current_latest_generation !== undefined
        ? { current_latest_generation: params.current_latest_generation }
        : {}),
      ...(params.now_ms !== undefined ? { now_ms: params.now_ms } : {}),
    });

    if (!Number.isInteger(params.byte_length) || params.byte_length < 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "byte_length must be a non-negative integer.",
      );
    }

    if (
      params.max_upload_bytes !== undefined &&
      params.byte_length > params.max_upload_bytes
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        413,
        `Artifact "${params.relative_upload_path}" (${String(params.byte_length)} bytes) exceeds max upload size (${String(params.max_upload_bytes)} bytes).`,
      );
    }

    const safeRelPath = normalizeSafeUploadRelativePath(
      params.relative_upload_path,
    );
    const storageObjectKey = `${verified.claims.artifact_upload_prefix}${safeRelPath}`;

    return Object.freeze({
      claims: verified.claims,
      grantee_principal_id: verified.grantee_principal_id,
      safe_relative_path: safeRelPath,
      storage_object_key: storageObjectKey,
    });
  }

  /**
   * Immediately revokes all in-flight `TaskScopedGrantToken`s associated with `attemptId` (`AT-10`).
   */
  revokeByAttempt(
    attemptId: string,
    revokedAtIso = new Date().toISOString(),
  ): number {
    let revokedCount = 0;
    for (const record of this.taskGrantsByHash.values()) {
      if (record.revoked_at === null && record.claims.attempt_id === attemptId) {
        record.revoked_at = revokedAtIso;
        revokedCount += 1;
      }
    }
    return revokedCount;
  }

  /**
   * Immediately revokes all in-flight `TaskScopedGrantToken`s targeting a domain (and optionally
   * a specific `objectId`) upon mid-flight access revocation (`AT-11`).
   */
  revokeByObjectAccessLoss(
    resourceDomainId: string,
    objectId?: string,
    revokedAtIso = new Date().toISOString(),
  ): number {
    return this.revokeMatchingTaskGrants({
      resourceDomainId,
      ...(objectId !== undefined ? { objectId } : {}),
      revokedAtIso,
    });
  }

  /**
   * Revokes a `DeviceControlCredential` by `device_id`.
   */
  revokeDeviceControlCredential(
    deviceId: string,
    revokedAtIso = new Date().toISOString(),
  ): number {
    let revokedCount = 0;
    for (const record of this.deviceCredentialsByHash.values()) {
      if (record.revoked_at === null && record.claims.device_id === deviceId) {
        record.revoked_at = revokedAtIso;
        revokedCount += 1;
      }
    }
    return revokedCount;
  }

  /**
   * Returns true if `rawToken` is a registered `TaskScopedGrantToken` (regardless of revocation).
   */
  isTaskScopedGrantToken(rawToken: string): boolean {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return false;
    }
    return this.taskGrantsByHash.has(sha256Hex(trimmed));
  }

  private revokeMatchingTaskGrants(params: {
    readonly resourceDomainId: string;
    readonly objectId?: string;
    readonly granteePrincipalId?: string;
    readonly revokedAtIso?: string;
  }): number {
    const revokedAt = params.revokedAtIso ?? new Date().toISOString();
    let revokedCount = 0;
    for (const record of this.taskGrantsByHash.values()) {
      if (record.revoked_at !== null) continue;
      if (record.claims.resource_domain_id !== params.resourceDomainId) continue;
      if (
        params.granteePrincipalId !== undefined &&
        record.grantee_principal_id !== params.granteePrincipalId
      ) {
        continue;
      }
      if (
        params.objectId !== undefined &&
        !record.claims.allowed_citation_ids.includes(params.objectId)
      ) {
        continue;
      }
      record.revoked_at = revokedAt;
      revokedCount += 1;
    }
    return revokedCount;
  }
}
