import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";

export const BC_LEDGER_ERROR_CODES = Object.freeze({
  BILLING_ATTRIBUTION_REQUIRED: "BILLING_ATTRIBUTION_REQUIRED",
  APPROVAL_STALE_VERSION: "APPROVAL_STALE_VERSION",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  STALE_ATTEMPT_LEASE: "STALE_ATTEMPT_LEASE",
  QUOTA_EXHAUSTED: "QUOTA_EXHAUSTED",
  VERIFICATION_REQUIRED: "VERIFICATION_REQUIRED",
  ACCESS_REVOKED: "ACCESS_REVOKED",
} as const);

export type BcLedgerErrorCode =
  (typeof BC_LEDGER_ERROR_CODES)[keyof typeof BC_LEDGER_ERROR_CODES];

export interface BcLedgerErrorEnvelope {
  readonly error: {
    readonly code: BcLedgerErrorCode;
    readonly message: string;
    readonly http_status: number;
    readonly correlation_id: string;
    readonly retryable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export class BcLedgerError extends Error {
  readonly code: BcLedgerErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: BcLedgerErrorCode,
    httpStatus: number,
    message: string,
    options?: {
      readonly retryable?: boolean;
      readonly details?: Readonly<Record<string, unknown>>;
    },
  ) {
    super(message);
    this.name = "BcLedgerError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = options?.retryable ?? false;
    if (options?.details !== undefined) {
      this.details = Object.freeze({ ...options.details });
    }
  }

  toEnvelope(correlationId: string): BcLedgerErrorEnvelope {
    return Object.freeze({
      error: Object.freeze({
        code: this.code,
        message: this.message,
        http_status: this.httpStatus,
        correlation_id: correlationId,
        retryable: this.retryable,
        ...(this.details !== undefined ? { details: this.details } : {}),
      }),
    });
  }
}

export type BcResourceDomain = "personal" | "team";

export type BcBillingMode =
  | "not_applicable"
  | "no_platform_charge"
  | "external_unobserved"
  | "platform_metered";

export type BcVendorCostVisibility =
  | "not_applicable"
  | "no_vendor_charge"
  | "external_unobserved"
  | "platform_metered";

export type BcLedgerTaskState =
  | "queued"
  | "running"
  | "awaiting_decision"
  | "stop_requested"
  | "stop_confirmed"
  | "delivered"
  | "failed"
  | "verification_required";

export type BcRunnerConnectivity =
  | "not_applicable"
  | "online"
  | "online_awaiting_ack"
  | "offline_unconfirmed"
  | "offline_not_dispatched"
  | "lease_expired";

export type BcLedgerPermissionProfile = "read_only_probe" | "managed_workspace";

export type BcBillingAccountStatus = "active" | "suspended" | "quota_exhausted";

export type BcBillingMemberRole = "owner" | "payer" | "viewer";

export type BcDomainGrantResourceKind =
  | "thread"
  | "upload"
  | "task"
  | "artifact"
  | "share_link";

export type BcDomainGrantScope = "read" | "comment" | "execute";

export type BcApprovalActionKind = "writeback" | "execute" | "publish";

export type BcApprovalStatus = "active" | "consumed" | "invalidated" | "revoked";

export type BcReconcileAction =
  | "confirm_succeeded"
  | "confirm_not_executed_retry"
  | "mark_failed";

export const DEFAULT_IDEMPOTENCY_RETENTION_HOURS = 72;
export const DEFAULT_ATTEMPT_LEASE_TTL_MS = 30_000;
export const RUNNER_OFFLINE_HEARTBEAT_STALE_MS = 30_000;

export const BC_LEDGER_TASK_STATE_LABELS: Readonly<
  Record<BcLedgerTaskState, string>
> = Object.freeze({
  queued: "排队中",
  running: "执行中",
  awaiting_decision: "待用户决定",
  stop_requested: "已请求停止（待确认）",
  stop_confirmed: "已确认停止",
  delivered: "已交付",
  failed: "执行失败",
  verification_required: "待核对",
});

export interface BcBillingAccountView {
  readonly billing_account_id: string;
  readonly account_kind: BcResourceDomain;
  readonly domain_space_id: string;
  readonly owner_actor_id: string;
  readonly display_name: string;
  readonly status: BcBillingAccountStatus;
  readonly quota_limit_units: number | null;
  readonly used_units: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BcBillingAccountMemberView {
  readonly billing_account_id: string;
  readonly actor_id: string;
  readonly role: BcBillingMemberRole;
  readonly can_charge: boolean;
  readonly granted_by_actor_id: string;
  readonly granted_at: string;
  readonly revoked_at: string | null;
}

export interface BcDomainAccessGrantView {
  readonly grant_id: string;
  readonly resource_kind: BcDomainGrantResourceKind;
  readonly resource_id: string;
  readonly domain_space_id: string;
  readonly grantee_actor_id: string | null;
  readonly granted_by_actor_id: string;
  readonly scope: BcDomainGrantScope;
  readonly revoked_at: string | null;
  readonly revoked_by_actor_id: string | null;
  readonly revoke_reason: string | null;
  readonly created_at: string;
}

export interface BcCostDisclosureView {
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly external_vendor_account_ref: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly cost_disclosure_zh: string;
}

export interface BcArtifactFileEntry {
  readonly relative_path: string;
  readonly content_sha256: string;
  readonly byte_length: number;
  readonly summary?: string;
}

export interface BcArtifactVersionView {
  readonly artifact_version_id: string;
  readonly task_id: string;
  readonly attempt_id: string | null;
  readonly version_number: number;
  readonly title: string;
  readonly content_sha256: string;
  readonly target_scope_hash: string;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly files: readonly BcArtifactFileEntry[];
  readonly created_by_actor_id: string;
  readonly created_at: string;
}

export interface BcApprovalBindingView {
  readonly approval_id: string;
  readonly task_id: string;
  readonly artifact_version_id: string;
  readonly revision: number;
  readonly target_scope_hash: string;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly action_kind: BcApprovalActionKind;
  readonly approved_by_actor_id: string;
  readonly status: BcApprovalStatus;
  readonly invalidation_reason: string | null;
  readonly invalidated_at: string | null;
  readonly consumed_at: string | null;
  readonly created_at: string;
}

export interface BcTaskAttemptView {
  readonly attempt_id: string;
  readonly task_id: string;
  readonly attempt_number: number;
  readonly parent_attempt_id: string | null;
  readonly runner_job_id: string | null;
  readonly external_run_id: string | null;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly executor_actor_id: string;
  readonly target_device_id: string | null;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly revision: number;
  readonly lease_epoch: number;
  readonly runner_session_epoch: number;
  readonly lease_owner_device_id: string | null;
  readonly lease_expires_at: string | null;
  readonly state: BcLedgerTaskState;
  readonly state_label_zh: string;
  readonly stop_confirmed: boolean;
  readonly runner_connectivity: BcRunnerConnectivity;
  readonly error_message: string | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BcLedgerTaskView {
  readonly task_id: string;
  readonly workspace_task_id: string | null;
  readonly message_id: string | null;
  readonly thread_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly requested_by_actor_id: string;
  readonly executor_actor_id: string;
  readonly target_device_id: string | null;
  readonly connector_id: string | null;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly external_vendor_account_ref: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly cost_disclosure_zh: string;
  readonly revision: number;
  readonly target_scope_hash: string;
  readonly state: BcLedgerTaskState;
  readonly state_label_zh: string;
  readonly stop_confirmed: boolean;
  readonly runner_connectivity: BcRunnerConnectivity;
  readonly supports_remote_query: boolean;
  readonly has_external_side_effects: boolean;
  readonly active_attempt_id: string | null;
  readonly latest_artifact_version_id: string | null;
  readonly last_confirmed_at: string | null;
  readonly status_notice: string;
  readonly reconcile_action: BcReconcileAction | null;
  readonly reconciled_by_actor_id: string | null;
  readonly reconciled_at: string | null;
  readonly attempts: readonly BcTaskAttemptView[];
  readonly artifact_versions: readonly BcArtifactVersionView[];
  readonly approvals: readonly BcApprovalBindingView[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BcUsageLedgerRecordView {
  readonly usage_id: string;
  readonly idempotency_key: string;
  readonly actor_id: string;
  readonly task_id: string | null;
  readonly attempt_id: string | null;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly metric_name: string;
  readonly quantity: number;
  readonly unit: string;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly cost_disclosure_zh: string;
  readonly external_vendor_account_ref: string | null;
  readonly intent_fingerprint: string;
  readonly created_at: string;
}

export interface BcIdempotentResult<T = unknown> {
  readonly status: number;
  readonly body: T;
  readonly replayed: boolean;
  readonly intent_fingerprint: string;
  readonly retention_hours: number;
  readonly headers: Readonly<Record<string, string>>;
}

const BILLING_MICRO_UNIT_SCALE = 1_000_000;
const BILLING_MICRO_UNIT_SCALE_BIG = 1_000_000n;
const MAX_SINGLE_BILLING_UNITS = 1_000_000_000;
const MAX_CUMULATIVE_BILLING_UNITS = 1_000_000_000_000;
const MAX_CUMULATIVE_BILLING_MICRO = 1_000_000_000_000_000_000n;

function toBillingMicroUnits(
  value: number,
  fieldName: string,
  maxUnits: number = MAX_SINGLE_BILLING_UNITS,
): bigint {
  if (!Number.isFinite(value) || value < 0 || value > maxUnits) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid "${fieldName}": must be a finite number between 0 and ${String(maxUnits)}.`,
    );
  }
  if (value <= MAX_SINGLE_BILLING_UNITS) {
    return BigInt(Math.round(value * BILLING_MICRO_UNIT_SCALE));
  }
  // Exact decimal conversion for values in (1e9, 1e12] without float multiplication overflow
  const fixed = value.toFixed(6);
  const [wholePart = "0", fracPart = "000000"] = fixed.split(".");
  return BigInt(wholePart) * BILLING_MICRO_UNIT_SCALE_BIG + BigInt(fracPart.padEnd(6, "0").slice(0, 6));
}

function fromBillingMicroUnits(micro: bigint): number {
  const clamped = micro < 0n ? 0n : micro;
  const whole = clamped / BILLING_MICRO_UNIT_SCALE_BIG;
  const frac = clamped % BILLING_MICRO_UNIT_SCALE_BIG;
  if (frac === 0n) {
    return Number(whole);
  }
  return Number(`${whole.toString()}.${frac.toString().padStart(6, "0")}`);
}

function parseStoredMicroUnits(
  microText: string | null | undefined,
  fallbackFloat: number | null | undefined,
): bigint | null {
  if (typeof microText === "string" && /^\d+$/.test(microText.trim())) {
    return BigInt(microText.trim());
  }
  if (
    typeof fallbackFloat === "number" &&
    Number.isFinite(fallbackFloat) &&
    fallbackFloat >= 0
  ) {
    if (fallbackFloat > MAX_CUMULATIVE_BILLING_UNITS) {
      return MAX_CUMULATIVE_BILLING_MICRO;
    }
    if (fallbackFloat <= MAX_SINGLE_BILLING_UNITS) {
      return BigInt(Math.round(fallbackFloat * BILLING_MICRO_UNIT_SCALE));
    }
    const fixed = fallbackFloat.toFixed(6);
    const [wholePart = "0", fracPart = "000000"] = fixed.split(".");
    return BigInt(wholePart) * BILLING_MICRO_UNIT_SCALE_BIG + BigInt(fracPart.padEnd(6, "0").slice(0, 6));
  }
  return null;
}

interface BillingAccountRow {
  readonly billing_account_id: string;
  readonly account_kind: BcResourceDomain;
  readonly domain_space_id: string;
  readonly owner_actor_id: string;
  readonly display_name: string;
  readonly status: BcBillingAccountStatus;
  readonly quota_limit_units: number | null;
  readonly used_units: number;
  readonly quota_limit_micro_text?: string | null;
  readonly used_micro_text?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BillingAccountMemberRow {
  readonly billing_account_id: string;
  readonly actor_id: string;
  readonly role: BcBillingMemberRole;
  readonly can_charge: number;
  readonly granted_by_actor_id: string;
  readonly granted_at: string;
  readonly revoked_at: string | null;
}

interface DomainAccessGrantRow {
  readonly grant_id: string;
  readonly resource_kind: BcDomainGrantResourceKind;
  readonly resource_id: string;
  readonly domain_space_id: string;
  readonly grantee_actor_id: string | null;
  readonly granted_by_actor_id: string;
  readonly scope: BcDomainGrantScope;
  readonly share_token_sha256: string | null;
  readonly revoked_at: string | null;
  readonly revoked_by_actor_id: string | null;
  readonly revoke_reason: string | null;
  readonly created_at: string;
}

interface LedgerTaskRow {
  readonly task_id: string;
  readonly workspace_task_id: string | null;
  readonly message_id: string | null;
  readonly thread_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly requested_by_actor_id: string;
  readonly executor_actor_id: string;
  readonly target_device_id: string | null;
  readonly connector_id: string | null;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly external_vendor_account_ref: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly revision: number;
  readonly target_scope_hash: string;
  readonly state: BcLedgerTaskState;
  readonly stop_confirmed: number;
  readonly runner_connectivity: BcRunnerConnectivity;
  readonly supports_remote_query: number;
  readonly has_external_side_effects: number;
  readonly active_attempt_id: string | null;
  readonly latest_artifact_version_id: string | null;
  readonly last_confirmed_at: string | null;
  readonly status_notice: string;
  readonly reconcile_action: BcReconcileAction | null;
  readonly reconciled_by_actor_id: string | null;
  readonly reconciled_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskAttemptRow {
  readonly attempt_id: string;
  readonly task_id: string;
  readonly attempt_number: number;
  readonly parent_attempt_id: string | null;
  readonly runner_job_id: string | null;
  readonly external_run_id: string | null;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly executor_actor_id: string;
  readonly target_device_id: string | null;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly revision: number;
  readonly lease_epoch: number;
  readonly runner_session_epoch: number;
  readonly lease_owner_device_id: string | null;
  readonly lease_expires_at: string | null;
  readonly state: BcLedgerTaskState;
  readonly stop_confirmed: number;
  readonly runner_connectivity: BcRunnerConnectivity;
  readonly error_message: string | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ArtifactVersionRow {
  readonly artifact_version_id: string;
  readonly task_id: string;
  readonly attempt_id: string | null;
  readonly version_number: number;
  readonly title: string;
  readonly content_sha256: string;
  readonly target_scope_hash: string;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly files_json: string;
  readonly created_by_actor_id: string;
  readonly created_at: string;
}

interface ApprovalBindingRow {
  readonly approval_id: string;
  readonly task_id: string;
  readonly artifact_version_id: string;
  readonly revision: number;
  readonly target_scope_hash: string;
  readonly permission_profile: BcLedgerPermissionProfile;
  readonly source_project_dir: string | null;
  readonly action_kind: BcApprovalActionKind;
  readonly approved_by_actor_id: string;
  readonly status: BcApprovalStatus;
  readonly invalidation_reason: string | null;
  readonly invalidated_at: string | null;
  readonly consumed_at: string | null;
  readonly created_at: string;
}

interface UsageLedgerRow {
  readonly usage_id: string;
  readonly idempotency_key: string;
  readonly actor_id: string;
  readonly task_id: string | null;
  readonly attempt_id: string | null;
  readonly resource_domain: BcResourceDomain;
  readonly domain_space_id: string;
  readonly billing_mode: BcBillingMode;
  readonly billing_account_id: string | null;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly metric_name: string;
  readonly quantity: number;
  readonly unit: string;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly external_vendor_account_ref: string | null;
  readonly intent_fingerprint: string;
  readonly created_at: string;
}

interface IdempotencyKeyRow {
  readonly actor_id: string;
  readonly route_key: string;
  readonly idempotency_key: string;
  readonly intent_fingerprint: string;
  readonly status_code: number;
  readonly response_json: string;
  readonly resource_id: string | null;
  readonly retention_hours: number;
  readonly created_at: string;
  readonly expires_at: string;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function canonicalizeLedgerJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeLedgerJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeLedgerJson(v)}`)
    .join(",")}}`;
}

export function computeIntentFingerprint(params: {
  readonly method: string;
  readonly path: string;
  readonly businessParams: unknown;
}): string {
  const canonical = canonicalizeLedgerJson({
    method: params.method.toUpperCase(),
    path: params.path,
    params: params.businessParams,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function computeTargetScopeHash(params: {
  readonly sourceProjectDir: string | null;
  readonly permissionProfile: BcLedgerPermissionProfile;
  readonly artifactContentSha256?: string | null;
  readonly targetPaths?: readonly string[];
}): string {
  const normalizedPaths = [...(params.targetPaths ?? [])]
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .sort();
  return createHash("sha256")
    .update(
      canonicalizeLedgerJson({
        source_project_dir: params.sourceProjectDir,
        permission_profile: params.permissionProfile,
        artifact_content_sha256: params.artifactContentSha256 ?? null,
        target_paths: normalizedPaths,
      }),
      "utf8",
    )
    .digest("hex");
}

export function computeArtifactContentSha256(
  files: readonly BcArtifactFileEntry[],
): string {
  const normalized = [...files]
    .map((f) => ({
      relative_path: f.relative_path.trim(),
      content_sha256: f.content_sha256.trim().toLowerCase(),
      byte_length: f.byte_length,
    }))
    .sort((a, b) => a.relative_path.localeCompare(b.relative_path));
  return createHash("sha256")
    .update(canonicalizeLedgerJson(normalized), "utf8")
    .digest("hex");
}

export function buildCostDisclosureText(params: {
  readonly billingMode: BcBillingMode;
  readonly estimatedPlatformFeeCny: number;
  readonly billingAccountId: string | null;
  readonly externalVendorAccountRef: string | null;
}): string {
  if (params.billingMode === "not_applicable") {
    return "无需模型推理（not_applicable），不适用平台或第三方模型计费。";
  }
  if (params.billingMode === "no_platform_charge") {
    return "平台不收费（no_platform_charge），纯本地确定性动作或免费基础控制路径。";
  }
  if (params.billingMode === "external_unobserved") {
    const refNote = params.externalVendorAccountRef
      ? `（外部账户：${params.externalVendorAccountRef}）`
      : "";
    return `平台收费 ¥0；第三方厂商费用由用户自有账户直接结算${refNote}，平台不可观测（external_unobserved），不等同于零总成本。`;
  }
  const acctNote = params.billingAccountId
    ? `，记入授权账户 ${params.billingAccountId}`
    : "";
  return `平台托管计量收费（platform_metered），预估平台费用 ¥${params.estimatedPlatformFeeCny.toFixed(4)}${acctNote}。`;
}

export function isValidBillingMode(raw: unknown): raw is BcBillingMode {
  return (
    raw === "not_applicable" ||
    raw === "no_platform_charge" ||
    raw === "external_unobserved" ||
    raw === "platform_metered"
  );
}

export function isValidResourceDomain(raw: unknown): raw is BcResourceDomain {
  return raw === "personal" || raw === "team";
}

export function isValidLedgerTaskState(raw: unknown): raw is BcLedgerTaskState {
  return (
    raw === "queued" ||
    raw === "running" ||
    raw === "awaiting_decision" ||
    raw === "stop_requested" ||
    raw === "stop_confirmed" ||
    raw === "delivered" ||
    raw === "failed" ||
    raw === "verification_required"
  );
}

export interface BcTaskLedgerHostCallbacks {
  readonly isThreadMember: (threadId: string, actorId: string) => boolean;
  readonly isPublicChannel: (threadId: string) => boolean;
  readonly revokeTaskGrantsForJob: (jobId: string) => number;
  readonly canGrantResource?: (params: {
    readonly resourceKind: BcDomainGrantResourceKind;
    readonly resourceId: string;
    readonly domainSpaceId: string;
    readonly actorId: string;
  }) => boolean;
}

/**
 * BC05 + BC06 Core Reliability, Resource-Domain / Billing Attribution,
 * Parameter-Versioned Approval, Monotonic Lease & Idempotency Ledger.
 *
 * Persists all state into the shared WAL SQLite database managed by `PlatformStore`.
 */
export class BcTaskLedger {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: BcTaskLedgerHostCallbacks;
  private readonly inFlightIdempotent = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly promise: Promise<BcIdempotentResult<unknown>>;
    }
  >();

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: BcTaskLedgerHostCallbacks;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bc_billing_accounts (
        billing_account_id TEXT PRIMARY KEY,
        account_kind TEXT NOT NULL CHECK (account_kind IN ('personal', 'team')),
        domain_space_id TEXT NOT NULL,
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'quota_exhausted')),
        quota_limit_units REAL DEFAULT NULL,
        used_units REAL NOT NULL DEFAULT 0,
        quota_limit_micro_text TEXT DEFAULT NULL,
        used_micro_text TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_billing_accounts_domain ON bc_billing_accounts(domain_space_id);
      CREATE INDEX IF NOT EXISTS idx_bc_billing_accounts_owner ON bc_billing_accounts(owner_actor_id);

      CREATE TABLE IF NOT EXISTS bc_billing_account_members (
        billing_account_id TEXT NOT NULL REFERENCES bc_billing_accounts(billing_account_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'payer' CHECK (role IN ('owner', 'payer', 'viewer')),
        can_charge INTEGER NOT NULL DEFAULT 0 CHECK (can_charge IN (0, 1)),
        granted_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        granted_at TEXT NOT NULL,
        revoked_at TEXT DEFAULT NULL,
        PRIMARY KEY (billing_account_id, actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_billing_members_actor ON bc_billing_account_members(actor_id);

      CREATE TABLE IF NOT EXISTS bc_personal_devices (
        device_id TEXT PRIMARY KEY,
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_personal_devices_owner ON bc_personal_devices(owner_actor_id);

      CREATE TABLE IF NOT EXISTS bc_domain_access_grants (
        grant_id TEXT PRIMARY KEY,
        resource_kind TEXT NOT NULL CHECK (resource_kind IN ('thread', 'upload', 'task', 'artifact', 'share_link')),
        resource_id TEXT NOT NULL,
        domain_space_id TEXT NOT NULL,
        grantee_actor_id TEXT REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        granted_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        scope TEXT NOT NULL CHECK (scope IN ('read', 'comment', 'execute')),
        share_token_sha256 TEXT DEFAULT NULL,
        revoked_at TEXT DEFAULT NULL,
        revoked_by_actor_id TEXT DEFAULT NULL,
        revoke_reason TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_domain_grants_resource ON bc_domain_access_grants(resource_kind, resource_id);
      CREATE INDEX IF NOT EXISTS idx_bc_domain_grants_grantee ON bc_domain_access_grants(grantee_actor_id, revoked_at);

      CREATE TABLE IF NOT EXISTS bc_ledger_tasks (
        task_id TEXT PRIMARY KEY,
        workspace_task_id TEXT UNIQUE DEFAULT NULL,
        message_id TEXT DEFAULT NULL,
        thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        resource_domain TEXT NOT NULL CHECK (resource_domain IN ('personal', 'team')),
        domain_space_id TEXT NOT NULL,
        requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        executor_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        target_device_id TEXT DEFAULT NULL,
        connector_id TEXT DEFAULT NULL,
        permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        source_project_dir TEXT DEFAULT NULL,
        billing_mode TEXT NOT NULL CHECK (billing_mode IN ('not_applicable', 'no_platform_charge', 'external_unobserved', 'platform_metered')),
        billing_account_id TEXT DEFAULT NULL,
        external_vendor_account_ref TEXT DEFAULT NULL,
        vendor_cost_visibility TEXT NOT NULL CHECK (vendor_cost_visibility IN ('not_applicable', 'no_vendor_charge', 'external_unobserved', 'platform_metered')),
        estimated_platform_fee_cny REAL NOT NULL DEFAULT 0,
        estimated_total_cost_cny REAL DEFAULT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        target_scope_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'awaiting_decision', 'stop_requested', 'stop_confirmed', 'delivered', 'failed', 'verification_required')),
        stop_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (stop_confirmed IN (0, 1)),
        runner_connectivity TEXT NOT NULL DEFAULT 'not_applicable' CHECK (runner_connectivity IN ('not_applicable', 'online', 'online_awaiting_ack', 'offline_unconfirmed', 'offline_not_dispatched', 'lease_expired')),
        supports_remote_query INTEGER NOT NULL DEFAULT 0 CHECK (supports_remote_query IN (0, 1)),
        has_external_side_effects INTEGER NOT NULL DEFAULT 1 CHECK (has_external_side_effects IN (0, 1)),
        active_attempt_id TEXT DEFAULT NULL,
        latest_artifact_version_id TEXT DEFAULT NULL,
        last_confirmed_at TEXT DEFAULT NULL,
        status_notice TEXT NOT NULL DEFAULT '',
        reconcile_action TEXT DEFAULT NULL CHECK (reconcile_action IS NULL OR reconcile_action IN ('confirm_succeeded', 'confirm_not_executed_retry', 'mark_failed')),
        reconciled_by_actor_id TEXT DEFAULT NULL,
        reconciled_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_ledger_tasks_domain ON bc_ledger_tasks(domain_space_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bc_ledger_tasks_requester ON bc_ledger_tasks(requested_by_actor_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bc_ledger_tasks_thread ON bc_ledger_tasks(thread_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS bc_task_attempts (
        attempt_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES bc_ledger_tasks(task_id) ON DELETE CASCADE,
        attempt_number INTEGER NOT NULL,
        parent_attempt_id TEXT DEFAULT NULL REFERENCES bc_task_attempts(attempt_id),
        runner_job_id TEXT DEFAULT NULL,
        external_run_id TEXT DEFAULT NULL,
        resource_domain TEXT NOT NULL CHECK (resource_domain IN ('personal', 'team')),
        domain_space_id TEXT NOT NULL,
        executor_actor_id TEXT NOT NULL,
        target_device_id TEXT DEFAULT NULL,
        billing_mode TEXT NOT NULL CHECK (billing_mode IN ('not_applicable', 'no_platform_charge', 'external_unobserved', 'platform_metered')),
        billing_account_id TEXT DEFAULT NULL,
        vendor_cost_visibility TEXT NOT NULL CHECK (vendor_cost_visibility IN ('not_applicable', 'no_vendor_charge', 'external_unobserved', 'platform_metered')),
        estimated_platform_fee_cny REAL NOT NULL DEFAULT 0,
        estimated_total_cost_cny REAL DEFAULT NULL,
        permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        source_project_dir TEXT DEFAULT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        lease_epoch INTEGER NOT NULL DEFAULT 1,
        runner_session_epoch INTEGER NOT NULL DEFAULT 1,
        lease_owner_device_id TEXT DEFAULT NULL,
        lease_expires_at TEXT DEFAULT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'awaiting_decision', 'stop_requested', 'stop_confirmed', 'delivered', 'failed', 'verification_required')),
        stop_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (stop_confirmed IN (0, 1)),
        runner_connectivity TEXT NOT NULL DEFAULT 'not_applicable' CHECK (runner_connectivity IN ('not_applicable', 'online', 'online_awaiting_ack', 'offline_unconfirmed', 'offline_not_dispatched', 'lease_expired')),
        error_message TEXT DEFAULT NULL,
        started_at TEXT DEFAULT NULL,
        ended_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (task_id, attempt_number)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_task_attempts_task ON bc_task_attempts(task_id, attempt_number ASC);
      CREATE INDEX IF NOT EXISTS idx_bc_task_attempts_runner_job ON bc_task_attempts(runner_job_id);

      CREATE TABLE IF NOT EXISTS bc_artifact_versions (
        artifact_version_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES bc_ledger_tasks(task_id) ON DELETE CASCADE,
        attempt_id TEXT DEFAULT NULL REFERENCES bc_task_attempts(attempt_id) ON DELETE SET NULL,
        version_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        target_scope_hash TEXT NOT NULL,
        permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        source_project_dir TEXT DEFAULT NULL,
        files_json TEXT NOT NULL DEFAULT '[]',
        created_by_actor_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (task_id, version_number)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_artifact_versions_task ON bc_artifact_versions(task_id, version_number DESC);

      CREATE TABLE IF NOT EXISTS bc_approval_bindings (
        approval_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES bc_ledger_tasks(task_id) ON DELETE CASCADE,
        artifact_version_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        target_scope_hash TEXT NOT NULL,
        permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        source_project_dir TEXT DEFAULT NULL,
        action_kind TEXT NOT NULL DEFAULT 'writeback' CHECK (action_kind IN ('writeback', 'execute', 'publish')),
        approved_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'invalidated', 'revoked')),
        invalidation_reason TEXT DEFAULT NULL,
        invalidated_at TEXT DEFAULT NULL,
        consumed_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_approval_bindings_task ON bc_approval_bindings(task_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS bc_idempotent_usage_records (
        usage_id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        task_id TEXT DEFAULT NULL,
        attempt_id TEXT DEFAULT NULL,
        resource_domain TEXT NOT NULL CHECK (resource_domain IN ('personal', 'team')),
        domain_space_id TEXT NOT NULL,
        billing_mode TEXT NOT NULL CHECK (billing_mode IN ('not_applicable', 'no_platform_charge', 'external_unobserved', 'platform_metered')),
        billing_account_id TEXT DEFAULT NULL,
        vendor_cost_visibility TEXT NOT NULL CHECK (vendor_cost_visibility IN ('not_applicable', 'no_vendor_charge', 'external_unobserved', 'platform_metered')),
        metric_name TEXT NOT NULL,
        quantity REAL NOT NULL,
        unit TEXT NOT NULL,
        estimated_platform_fee_cny REAL NOT NULL DEFAULT 0,
        estimated_total_cost_cny REAL DEFAULT NULL,
        external_vendor_account_ref TEXT DEFAULT NULL,
        intent_fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (actor_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_usage_records_actor ON bc_idempotent_usage_records(actor_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bc_usage_records_domain ON bc_idempotent_usage_records(domain_space_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS bc_idempotency_keys (
        actor_id TEXT NOT NULL,
        route_key TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        intent_fingerprint TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        resource_id TEXT DEFAULT NULL,
        retention_hours INTEGER NOT NULL DEFAULT 72,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, route_key, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_idempotency_expires ON bc_idempotency_keys(expires_at);
    `);

    const billingCols = new Set(
      (
        this.db
          .prepare("PRAGMA table_info(bc_billing_accounts)")
          .all() as { readonly name: string }[]
      ).map((c) => c.name),
    );
    if (!billingCols.has("quota_limit_micro_text")) {
      this.db.exec(
        "ALTER TABLE bc_billing_accounts ADD COLUMN quota_limit_micro_text TEXT DEFAULT NULL;",
      );
    }
    if (!billingCols.has("used_micro_text")) {
      this.db.exec(
        "ALTER TABLE bc_billing_accounts ADD COLUMN used_micro_text TEXT DEFAULT NULL;",
      );
    }
    const legacyAccounts = this.db
      .prepare(
        `SELECT billing_account_id, status, quota_limit_units, used_units, quota_limit_micro_text, used_micro_text
         FROM bc_billing_accounts
         WHERE used_micro_text IS NULL
            OR (quota_limit_units IS NOT NULL AND quota_limit_micro_text IS NULL)`,
      )
      .all() as unknown as BillingAccountRow[];
    if (legacyAccounts.length > 0) {
      const updStmt = this.db.prepare(
        `UPDATE bc_billing_accounts
         SET quota_limit_units = ?,
             used_units = ?,
             quota_limit_micro_text = ?,
             used_micro_text = ?,
             status = ?
         WHERE billing_account_id = ?`,
      );
      for (const acct of legacyAccounts) {
        const usedMicro =
          parseStoredMicroUnits(acct.used_micro_text, acct.used_units) ?? 0n;
        const limitMicro =
          acct.quota_limit_units !== null || acct.quota_limit_micro_text != null
            ? parseStoredMicroUnits(
                acct.quota_limit_micro_text,
                acct.quota_limit_units,
              )
            : null;
        const nextStatus: BcBillingAccountStatus =
          acct.status === "active" &&
          limitMicro !== null &&
          usedMicro >= limitMicro
            ? "quota_exhausted"
            : acct.status;
        updStmt.run(
          limitMicro !== null ? fromBillingMicroUnits(limitMicro) : null,
          fromBillingMicroUnits(usedMicro),
          limitMicro !== null ? limitMicro.toString() : null,
          usedMicro.toString(),
          nextStatus,
          acct.billing_account_id,
        );
      }
    }
  }

  // ─── Durable Concurrency-Safe Idempotency Engine (`bc_idempotency_keys`) ───

  async executeIdempotent<T>(params: {
    readonly actorId: string;
    readonly routeKey: string;
    readonly method: string;
    readonly path: string;
    readonly idempotencyKey: string;
    readonly businessParams: unknown;
    readonly retentionHours?: number;
    readonly nowMs?: number;
    readonly handler: () => Promise<{
      readonly status: number;
      readonly body: T;
      readonly resourceId?: string | null;
    }> | {
      readonly status: number;
      readonly body: T;
      readonly resourceId?: string | null;
    };
  }): Promise<BcIdempotentResult<T>> {
    const cleanKey = params.idempotencyKey.trim();
    if (cleanKey.length === 0 || cleanKey.length > 200) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "Idempotency-Key must be a non-empty string (max 200 characters).",
      );
    }

    const retentionHours =
      params.retentionHours !== undefined &&
      Number.isFinite(params.retentionHours) &&
      params.retentionHours > 0
        ? Math.floor(params.retentionHours)
        : DEFAULT_IDEMPOTENCY_RETENTION_HOURS;
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(
      nowMs + retentionHours * 60 * 60 * 1000,
    ).toISOString();

    const intentFingerprint = computeIntentFingerprint({
      method: params.method,
      path: params.path,
      businessParams: params.businessParams,
    });
    const compositeKey = `${params.actorId}::${params.routeKey}::${cleanKey}`;

    // 1. Check durable SQLite ledger first (fast path + survives restart)
    const existing = this.db
      .prepare(
        `SELECT * FROM bc_idempotency_keys
         WHERE actor_id = ? AND route_key = ? AND idempotency_key = ?`,
      )
      .get(params.actorId, params.routeKey, cleanKey) as
      | IdempotencyKeyRow
      | undefined;

    if (existing) {
      if (Date.parse(existing.expires_at) > nowMs) {
        if (existing.intent_fingerprint !== intentFingerprint) {
          throw new BcLedgerError(
            BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            409,
            `Idempotency-Key "${cleanKey}" was already used with a different request intent/payload.`,
            {
              details: {
                idempotency_key: cleanKey,
                route_key: params.routeKey,
                expected_fingerprint: existing.intent_fingerprint,
                received_fingerprint: intentFingerprint,
              },
            },
          );
        }
        const parsedBody = JSON.parse(existing.response_json) as T;
        return Object.freeze({
          status: existing.status_code,
          body: parsedBody,
          replayed: true,
          intent_fingerprint: existing.intent_fingerprint,
          retention_hours: existing.retention_hours,
          headers: Object.freeze({
            "Idempotency-Replayed": "true",
            "X-Idempotency-Retention-Hours": String(existing.retention_hours),
          }),
        });
      }
      // Expired outside retention window -> purge so key can be cleanly reused
      this.db
        .prepare(
          `DELETE FROM bc_idempotency_keys
           WHERE actor_id = ? AND route_key = ? AND idempotency_key = ?`,
        )
        .run(params.actorId, params.routeKey, cleanKey);
    }

    // 2. Coalesce concurrent in-flight callers sharing the exact same key
    const inflight = this.inFlightIdempotent.get(compositeKey);
    if (inflight) {
      if (inflight.fingerprint !== intentFingerprint) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT,
          409,
          `Concurrent Idempotency-Key "${cleanKey}" conflict with different request intent/payload.`,
          {
            details: {
              idempotency_key: cleanKey,
              route_key: params.routeKey,
            },
          },
        );
      }
      const settled = (await inflight.promise) as BcIdempotentResult<T>;
      return Object.freeze({
        ...settled,
        replayed: true,
        headers: Object.freeze({
          "Idempotency-Replayed": "true",
          "X-Idempotency-Retention-Hours": String(settled.retention_hours),
        }),
      });
    }

    // 3. Execute handler once and persist idempotency key durably
    const executionPromise: Promise<BcIdempotentResult<T>> = (async () => {
      const outcome = await params.handler();
      const serialized = JSON.stringify(outcome.body);

      const finalResult = this.runInTransaction((): BcIdempotentResult<T> => {
        const raceRow = this.db
          .prepare(
            `SELECT * FROM bc_idempotency_keys
             WHERE actor_id = ? AND route_key = ? AND idempotency_key = ?`,
          )
          .get(params.actorId, params.routeKey, cleanKey) as
          | IdempotencyKeyRow
          | undefined;
        if (raceRow && Date.parse(raceRow.expires_at) > nowMs) {
          if (raceRow.intent_fingerprint !== intentFingerprint) {
            throw new BcLedgerError(
              BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT,
              409,
              `Idempotency-Key "${cleanKey}" conflicted during commit.`,
            );
          }
          return Object.freeze({
            status: raceRow.status_code,
            body: JSON.parse(raceRow.response_json) as T,
            replayed: true,
            intent_fingerprint: raceRow.intent_fingerprint,
            retention_hours: raceRow.retention_hours,
            headers: Object.freeze({
              "Idempotency-Replayed": "true",
              "X-Idempotency-Retention-Hours": String(raceRow.retention_hours),
            }),
          });
        }

        this.db
          .prepare(
            `INSERT OR REPLACE INTO bc_idempotency_keys (
               actor_id, route_key, idempotency_key, intent_fingerprint,
               status_code, response_json, resource_id, retention_hours,
               created_at, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            params.actorId,
            params.routeKey,
            cleanKey,
            intentFingerprint,
            outcome.status,
            serialized,
            outcome.resourceId ?? null,
            retentionHours,
            nowIso,
            expiresAtIso,
          );

        return Object.freeze({
          status: outcome.status,
          body: outcome.body,
          replayed: false,
          intent_fingerprint: intentFingerprint,
          retention_hours: retentionHours,
          headers: Object.freeze({
            "Idempotency-Replayed": "false",
            "X-Idempotency-Retention-Hours": String(retentionHours),
          }),
        });
      });

      return finalResult;
    })();

    this.inFlightIdempotent.set(compositeKey, {
      fingerprint: intentFingerprint,
      promise: executionPromise as Promise<BcIdempotentResult<unknown>>,
    });

    try {
      return await executionPromise;
    } finally {
      this.inFlightIdempotent.delete(compositeKey);
    }
  }

  /**
   * Batch-deletes expired rows from `bc_idempotency_keys` (`r07_c` #3).
   */
  pruneExpiredIdempotencyKeys(params?: {
    readonly nowMs?: number;
    readonly batchLimit?: number;
  }): number {
    const nowIso = new Date(params?.nowMs ?? Date.now()).toISOString();
    const limit = Math.max(
      1,
      Math.min(5_000, Math.trunc(params?.batchLimit ?? 500)),
    );
    const res = this.db
      .prepare(
        `DELETE FROM bc_idempotency_keys
         WHERE rowid IN (
           SELECT rowid FROM bc_idempotency_keys
           WHERE expires_at <= ?
           LIMIT ?
         )`,
      )
      .run(nowIso, limit);
    return Number(res.changes ?? 0);
  }

  // ─── Personal Device Ownership Registry (`bc_personal_devices`) ───────────

  registerPersonalDevice(params: {
    readonly deviceId: string;
    readonly ownerActorId: string;
    readonly label?: string;
  }): {
    readonly device_id: string;
    readonly owner_actor_id: string;
    readonly label: string;
  } {
    const deviceId = params.deviceId.trim();
    if (deviceId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "device_id must be a non-empty string.",
      );
    }
    const existing = this.db
      .prepare("SELECT owner_actor_id FROM bc_personal_devices WHERE device_id = ?")
      .get(deviceId) as { readonly owner_actor_id: string } | undefined;
    if (existing && existing.owner_actor_id !== params.ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Runner device "${deviceId}" is already bound to another owner.`,
      );
    }
    const nowIso = new Date().toISOString();
    const label = params.label?.trim() ?? deviceId;
    this.db
      .prepare(
        `INSERT INTO bc_personal_devices (device_id, owner_actor_id, label, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET label = excluded.label, updated_at = excluded.updated_at`,
      )
      .run(deviceId, params.ownerActorId, label, nowIso, nowIso);
    return Object.freeze({
      device_id: deviceId,
      owner_actor_id: params.ownerActorId,
      label,
    });
  }

  assertActorCanUseDevice(deviceId: string | null, actorId: string): void {
    if (!deviceId) {
      return;
    }
    const row = this.db
      .prepare("SELECT owner_actor_id FROM bc_personal_devices WHERE device_id = ?")
      .get(deviceId) as { readonly owner_actor_id: string } | undefined;
    if (row && row.owner_actor_id !== actorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Runner device "${deviceId}" belongs to another user's personal domain and cannot be targeted by actor "${actorId}".`,
      );
    }
  }

  // ─── Billing Accounts & Explicit Payer Authorization (`BC05`) ─────────────

  private mapBillingAccountRow(row: BillingAccountRow): BcBillingAccountView {
    const usedMicro =
      parseStoredMicroUnits(row.used_micro_text, row.used_units) ?? 0n;
    const limitMicro =
      row.quota_limit_micro_text != null || row.quota_limit_units !== null
        ? parseStoredMicroUnits(row.quota_limit_micro_text, row.quota_limit_units)
        : null;
    return Object.freeze({
      billing_account_id: row.billing_account_id,
      account_kind: row.account_kind,
      domain_space_id: row.domain_space_id,
      owner_actor_id: row.owner_actor_id,
      display_name: row.display_name,
      status: row.status,
      quota_limit_units:
        limitMicro !== null ? fromBillingMicroUnits(limitMicro) : null,
      used_units: fromBillingMicroUnits(usedMicro),
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private mapBillingMemberRow(
    row: BillingAccountMemberRow,
  ): BcBillingAccountMemberView {
    return Object.freeze({
      billing_account_id: row.billing_account_id,
      actor_id: row.actor_id,
      role: row.role,
      can_charge: row.can_charge === 1,
      granted_by_actor_id: row.granted_by_actor_id,
      granted_at: row.granted_at,
      revoked_at: row.revoked_at,
    });
  }

  createBillingAccount(params: {
    readonly billingAccountId?: string;
    readonly accountKind: BcResourceDomain;
    readonly domainSpaceId?: string;
    readonly ownerActorId: string;
    readonly displayName: string;
    readonly status?: BcBillingAccountStatus;
    readonly quotaLimitUnits?: number | null;
  }): BcBillingAccountView {
    const displayName = params.displayName.trim();
    if (displayName.length === 0 || displayName.length > 100) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Billing account display_name must be 1..100 characters.",
      );
    }
    const domainSpaceId =
      params.domainSpaceId?.trim() ||
      (params.accountKind === "personal"
        ? `personal:${params.ownerActorId}`
        : `team:org_${randomUUID().replace(/-/g, "").slice(0, 10)}`);

    if (
      params.accountKind === "personal" &&
      domainSpaceId !== `personal:${params.ownerActorId}`
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Personal billing account must use domain_space_id "personal:${params.ownerActorId}".`,
      );
    }
    if (params.accountKind === "team" && !domainSpaceId.startsWith("team:")) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Team billing account domain_space_id must start with "team:".',
      );
    }

    const billingAccountId =
      params.billingAccountId?.trim() ||
      `bill_${params.accountKind}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const status: BcBillingAccountStatus = params.status ?? "active";
    const quotaLimitMicro =
      params.quotaLimitUnits !== undefined && params.quotaLimitUnits !== null
        ? toBillingMicroUnits(
            params.quotaLimitUnits,
            "quota_limit_units",
            MAX_CUMULATIVE_BILLING_UNITS,
          )
        : null;
    const quotaLimit =
      quotaLimitMicro !== null ? fromBillingMicroUnits(quotaLimitMicro) : null;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO bc_billing_accounts (
             billing_account_id, account_kind, domain_space_id, owner_actor_id,
             display_name, status, quota_limit_units, used_units,
             quota_limit_micro_text, used_micro_text, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, '0', ?, ?)`,
        )
        .run(
          billingAccountId,
          params.accountKind,
          domainSpaceId,
          params.ownerActorId,
          displayName,
          status,
          quotaLimit,
          quotaLimitMicro !== null ? quotaLimitMicro.toString() : null,
          nowIso,
          nowIso,
        );

      this.db
        .prepare(
          `INSERT INTO bc_billing_account_members (
             billing_account_id, actor_id, role, can_charge,
             granted_by_actor_id, granted_at, revoked_at
           ) VALUES (?, ?, 'owner', 1, ?, ?, NULL)`,
        )
        .run(billingAccountId, params.ownerActorId, params.ownerActorId, nowIso);

      const row = this.db
        .prepare(
          "SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?",
        )
        .get(billingAccountId) as unknown as BillingAccountRow;
      return this.mapBillingAccountRow(row);
    });
  }

  getBillingAccount(billingAccountId: string): BcBillingAccountView | null {
    const row = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(billingAccountId) as BillingAccountRow | undefined;
    return row ? this.mapBillingAccountRow(row) : null;
  }

  listBillingAccountsForActor(actorId: string): readonly BcBillingAccountView[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT a.*
         FROM bc_billing_accounts a
         LEFT JOIN bc_billing_account_members m
           ON m.billing_account_id = a.billing_account_id
          AND m.actor_id = ?
          AND m.revoked_at IS NULL
         WHERE a.owner_actor_id = ? OR m.actor_id IS NOT NULL
         ORDER BY a.created_at ASC`,
      )
      .all(actorId, actorId) as unknown as BillingAccountRow[];
    return Object.freeze(rows.map((r) => this.mapBillingAccountRow(r)));
  }

  setBillingAccountMember(params: {
    readonly billingAccountId: string;
    readonly granterActorId: string;
    readonly targetActorId: string;
    readonly role: BcBillingMemberRole;
    readonly canCharge: boolean;
  }): BcBillingAccountMemberView {
    const acct = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(params.billingAccountId) as BillingAccountRow | undefined;
    if (!acct) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Billing account "${params.billingAccountId}" not found.`,
      );
    }
    if (acct.owner_actor_id !== params.granterActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the billing account owner can authorize or modify payers.",
      );
    }
    if (
      acct.account_kind === "personal" &&
      params.targetActorId !== acct.owner_actor_id
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Personal billing accounts cannot be shared with other actors.",
      );
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO bc_billing_account_members (
           billing_account_id, actor_id, role, can_charge,
           granted_by_actor_id, granted_at, revoked_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(billing_account_id, actor_id) DO UPDATE SET
           role = excluded.role,
           can_charge = excluded.can_charge,
           granted_by_actor_id = excluded.granted_by_actor_id,
           granted_at = excluded.granted_at,
           revoked_at = NULL`,
      )
      .run(
        params.billingAccountId,
        params.targetActorId,
        params.role,
        params.canCharge ? 1 : 0,
        params.granterActorId,
        nowIso,
      );
    const row = this.db
      .prepare(
        `SELECT * FROM bc_billing_account_members
         WHERE billing_account_id = ? AND actor_id = ?`,
      )
      .get(
        params.billingAccountId,
        params.targetActorId,
      ) as unknown as BillingAccountMemberRow;
    return this.mapBillingMemberRow(row);
  }

  revokeBillingAccountMember(params: {
    readonly billingAccountId: string;
    readonly revokerActorId: string;
    readonly targetActorId: string;
  }): BcBillingAccountMemberView {
    const acct = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(params.billingAccountId) as BillingAccountRow | undefined;
    if (!acct) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Billing account "${params.billingAccountId}" not found.`,
      );
    }
    if (
      acct.owner_actor_id !== params.revokerActorId &&
      params.targetActorId !== params.revokerActorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the billing account owner or the member themselves can revoke billing authorization.",
      );
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bc_billing_account_members
         SET can_charge = 0, revoked_at = ?
         WHERE billing_account_id = ? AND actor_id = ?`,
      )
      .run(nowIso, params.billingAccountId, params.targetActorId);
    const row = this.db
      .prepare(
        `SELECT * FROM bc_billing_account_members
         WHERE billing_account_id = ? AND actor_id = ?`,
      )
      .get(params.billingAccountId, params.targetActorId) as
      | BillingAccountMemberRow
      | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Billing account member "${params.targetActorId}" not found.`,
      );
    }
    return this.mapBillingMemberRow(row);
  }

  updateBillingAccountQuota(params: {
    readonly billingAccountId: string;
    readonly actorId: string;
    readonly isAdmin?: boolean;
    readonly status?: BcBillingAccountStatus;
    readonly quotaLimitUnits?: number | null;
    readonly usedUnits?: number;
  }): BcBillingAccountView {
    const acct = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(params.billingAccountId) as BillingAccountRow | undefined;
    if (!acct) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Billing account "${params.billingAccountId}" not found.`,
      );
    }
    if (params.isAdmin !== true) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only billing administrators can update quota limits, reset used_units, or lift quota restrictions.",
      );
    }
    if (acct.owner_actor_id !== params.actorId && params.isAdmin !== true) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the billing account owner can update quota or account status.",
      );
    }
    const nextLimitMicro =
      params.quotaLimitUnits !== undefined
        ? params.quotaLimitUnits === null
          ? null
          : toBillingMicroUnits(
              params.quotaLimitUnits,
              "quota_limit_units",
              MAX_CUMULATIVE_BILLING_UNITS,
            )
        : parseStoredMicroUnits(
            acct.quota_limit_micro_text,
            acct.quota_limit_units,
          );
    const nextUsedMicro =
      params.usedUnits !== undefined
        ? toBillingMicroUnits(
            params.usedUnits,
            "used_units",
            MAX_CUMULATIVE_BILLING_UNITS,
          )
        : (parseStoredMicroUnits(acct.used_micro_text, acct.used_units) ?? 0n);
    const nextStatus =
      params.status ??
      (acct.status === "active" &&
      nextLimitMicro !== null &&
      nextUsedMicro >= nextLimitMicro
        ? "quota_exhausted"
        : acct.status);
    const nextLimit =
      nextLimitMicro !== null ? fromBillingMicroUnits(nextLimitMicro) : null;
    const nextUsed = fromBillingMicroUnits(nextUsedMicro);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bc_billing_accounts
         SET status = ?,
             quota_limit_units = ?,
             used_units = ?,
             quota_limit_micro_text = ?,
             used_micro_text = ?,
             updated_at = ?
         WHERE billing_account_id = ?`,
      )
      .run(
        nextStatus,
        nextLimit,
        nextUsed,
        nextLimitMicro !== null ? nextLimitMicro.toString() : null,
        nextUsedMicro.toString(),
        nowIso,
        params.billingAccountId,
      );
    const updated = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(params.billingAccountId) as unknown as BillingAccountRow;
    return this.mapBillingAccountRow(updated);
  }

  resolveBillingAttribution(params: {
    readonly actorId: string;
    readonly resourceDomain: BcResourceDomain;
    readonly domainSpaceId: string;
    readonly billingMode: BcBillingMode;
    readonly billingAccountId?: string | null;
    readonly externalVendorAccountRef?: string | null;
    readonly estimatedPlatformFeeCny?: number | null;
    readonly checkQuota?: boolean;
  }): BcCostDisclosureView {
    if (
      params.resourceDomain === "personal" &&
      params.domainSpaceId !== `personal:${params.actorId}`
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Personal resource domain must be "personal:${params.actorId}", got "${params.domainSpaceId}".`,
      );
    }
    if (
      params.resourceDomain === "team" &&
      !params.domainSpaceId.startsWith("team:")
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Team resource domain_space_id must start with "team:", got "${params.domainSpaceId}".`,
      );
    }

    const externalRef = params.externalVendorAccountRef?.trim() || null;

    if (params.billingMode === "not_applicable") {
      return Object.freeze({
        billing_mode: "not_applicable",
        billing_account_id: null,
        external_vendor_account_ref: null,
        vendor_cost_visibility: "not_applicable",
        estimated_platform_fee_cny: 0,
        estimated_total_cost_cny: 0,
        total_cost_known: true,
        cost_disclosure_zh: buildCostDisclosureText({
          billingMode: "not_applicable",
          estimatedPlatformFeeCny: 0,
          billingAccountId: null,
          externalVendorAccountRef: null,
        }),
      });
    }

    if (params.billingMode === "no_platform_charge") {
      return Object.freeze({
        billing_mode: "no_platform_charge",
        billing_account_id: null,
        external_vendor_account_ref: externalRef,
        vendor_cost_visibility: "no_vendor_charge",
        estimated_platform_fee_cny: 0,
        estimated_total_cost_cny: 0,
        total_cost_known: true,
        cost_disclosure_zh: buildCostDisclosureText({
          billingMode: "no_platform_charge",
          estimatedPlatformFeeCny: 0,
          billingAccountId: null,
          externalVendorAccountRef: externalRef,
        }),
      });
    }

    if (params.billingMode === "external_unobserved") {
      // CRITICAL BC05 INVARIANT: Platform fee is 0, but total cost is NEVER 0 (strictly null / unobserved)!
      return Object.freeze({
        billing_mode: "external_unobserved",
        billing_account_id: null,
        external_vendor_account_ref: externalRef,
        vendor_cost_visibility: "external_unobserved",
        estimated_platform_fee_cny: 0,
        estimated_total_cost_cny: null,
        total_cost_known: false,
        cost_disclosure_zh: buildCostDisclosureText({
          billingMode: "external_unobserved",
          estimatedPlatformFeeCny: 0,
          billingAccountId: null,
          externalVendorAccountRef: externalRef,
        }),
      });
    }

    // billing_mode === "platform_metered":
    // STRICTLY require explicit authorized billing_account_id — NEVER silently charge a team account!
    const billingAccountId = params.billingAccountId?.trim() || "";
    if (billingAccountId.length === 0) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        "platform_metered execution requires an explicit authorized billing_account_id; platform will NEVER silently charge a team account.",
        {
          details: {
            resource_domain: params.resourceDomain,
            domain_space_id: params.domainSpaceId,
            billing_mode: params.billingMode,
          },
        },
      );
    }

    const acct = this.db
      .prepare("SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?")
      .get(billingAccountId) as BillingAccountRow | undefined;
    if (!acct) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        `Billing account "${billingAccountId}" does not exist or is not authorized.`,
        { details: { billing_account_id: billingAccountId } },
      );
    }

    if (params.resourceDomain === "personal" && acct.account_kind === "team") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        `Personal-domain task ("${params.domainSpaceId}") cannot charge team billing account "${billingAccountId}".`,
        {
          details: {
            billing_account_id: billingAccountId,
            resource_domain: params.resourceDomain,
          },
        },
      );
    }

    if (
      acct.account_kind === "team" &&
      acct.domain_space_id !== params.domainSpaceId
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        `Team billing account "${billingAccountId}" belongs to "${acct.domain_space_id}", not "${params.domainSpaceId}".`,
      );
    }

    const memberRow = this.db
      .prepare(
        `SELECT * FROM bc_billing_account_members
         WHERE billing_account_id = ? AND actor_id = ? AND revoked_at IS NULL`,
      )
      .get(billingAccountId, params.actorId) as
      | BillingAccountMemberRow
      | undefined;
    const isAuthorizedPayer =
      acct.owner_actor_id === params.actorId ||
      (memberRow !== undefined && memberRow.can_charge === 1);

    if (!isAuthorizedPayer) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        `Actor "${params.actorId}" is not authorized to charge billing account "${billingAccountId}". Group membership does not grant billing authority.`,
        {
          details: {
            billing_account_id: billingAccountId,
            actor_id: params.actorId,
          },
        },
      );
    }

    if (acct.status === "suspended") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED,
        403,
        `Billing account "${billingAccountId}" is suspended.`,
      );
    }

    const acctUsedMicro =
      parseStoredMicroUnits(acct.used_micro_text, acct.used_units) ?? 0n;
    const acctLimitMicro =
      acct.quota_limit_micro_text != null || acct.quota_limit_units !== null
        ? parseStoredMicroUnits(
            acct.quota_limit_micro_text,
            acct.quota_limit_units,
          )
        : null;

    if (
      params.checkQuota !== false &&
      (acct.status === "quota_exhausted" ||
        (acctLimitMicro !== null && acctUsedMicro >= acctLimitMicro))
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.QUOTA_EXHAUSTED,
        402,
        `Billing account "${billingAccountId}" quota is exhausted; new platform_metered execution is paused, while stop/cancel, revoke, status receipt, and personal data export remain available.`,
        {
          details: {
            billing_account_id: billingAccountId,
            status: acct.status,
            used_units: fromBillingMicroUnits(acctUsedMicro),
            quota_limit_units:
              acctLimitMicro !== null
                ? fromBillingMicroUnits(acctLimitMicro)
                : null,
            always_allowed_operations: [
              "stop_cancel",
              "revoke_grant",
              "status_receipt",
              "personal_data_export",
            ],
          },
        },
      );
    }

    const feeCny =
      typeof params.estimatedPlatformFeeCny === "number" &&
      Number.isFinite(params.estimatedPlatformFeeCny) &&
      params.estimatedPlatformFeeCny >= 0
        ? params.estimatedPlatformFeeCny
        : 0;

    return Object.freeze({
      billing_mode: "platform_metered",
      billing_account_id: billingAccountId,
      external_vendor_account_ref: externalRef,
      vendor_cost_visibility: "platform_metered",
      estimated_platform_fee_cny: feeCny,
      estimated_total_cost_cny: feeCny,
      total_cost_known: true,
      cost_disclosure_zh: buildCostDisclosureText({
        billingMode: "platform_metered",
        estimatedPlatformFeeCny: feeCny,
        billingAccountId,
        externalVendorAccountRef: externalRef,
      }),
    });
  }

  // ─── Scoped Domain Access Grants & Instant Revocation (`BC05`) ────────────

  private mapDomainGrantRow(row: DomainAccessGrantRow): BcDomainAccessGrantView {
    return Object.freeze({
      grant_id: row.grant_id,
      resource_kind: row.resource_kind,
      resource_id: row.resource_id,
      domain_space_id: row.domain_space_id,
      grantee_actor_id: row.grantee_actor_id,
      granted_by_actor_id: row.granted_by_actor_id,
      scope: row.scope,
      revoked_at: row.revoked_at,
      revoked_by_actor_id: row.revoked_by_actor_id,
      revoke_reason: row.revoke_reason,
      created_at: row.created_at,
    });
  }

  createDomainAccessGrant(params: {
    readonly resourceKind: BcDomainGrantResourceKind;
    readonly resourceId: string;
    readonly domainSpaceId: string;
    readonly granteeActorId?: string | null;
    readonly grantedByActorId: string;
    readonly scope: BcDomainGrantScope;
    readonly rawShareToken?: string | null;
  }): BcDomainAccessGrantView {
    const domainSpace = params.domainSpaceId.trim();
    if (
      domainSpace.startsWith("personal:") &&
      domainSpace !== `personal:${params.grantedByActorId}`
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Actor "${params.grantedByActorId}" cannot issue domain access grants for personal domain "${domainSpace}".`,
      );
    }
    if (domainSpace.startsWith("team:")) {
      const teamThreadId = domainSpace.slice("team:".length).trim();
      if (
        teamThreadId.length > 0 &&
        teamThreadId !== "unassigned" &&
        !this.host.isThreadMember(teamThreadId, params.grantedByActorId)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Actor "${params.grantedByActorId}" is not a member of team space "${domainSpace}".`,
        );
      }
    }

    // Strictly verify caller owns or controls the target resource before issuing any grant!
    let authorizedByLedger = false;
    if (params.resourceKind === "task") {
      const ledgerTask = this.db
        .prepare(
          "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
        )
        .get(params.resourceId, params.resourceId) as LedgerTaskRow | undefined;
      if (ledgerTask) {
        this.assertCanControlTaskRow(ledgerTask, params.grantedByActorId);
        authorizedByLedger = true;
      }
    } else if (params.resourceKind === "artifact") {
      const artVer = this.db
        .prepare(
          "SELECT task_id, created_by_actor_id FROM bc_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(params.resourceId) as
        | { readonly task_id: string; readonly created_by_actor_id: string }
        | undefined;
      if (artVer) {
        const parentTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(artVer.task_id) as LedgerTaskRow | undefined;
        if (parentTask) {
          this.assertCanControlTaskRow(parentTask, params.grantedByActorId);
        } else if (artVer.created_by_actor_id !== params.grantedByActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Actor "${params.grantedByActorId}" does not own artifact "${params.resourceId}".`,
          );
        }
        authorizedByLedger = true;
      }
    } else if (params.resourceKind === "thread") {
      if (!this.host.isThreadMember(params.resourceId, params.grantedByActorId)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Actor "${params.grantedByActorId}" is not a member of thread "${params.resourceId}".`,
        );
      }
      authorizedByLedger = true;
    }

    if (!authorizedByLedger) {
      if (this.host.canGrantResource) {
        const allowed = this.host.canGrantResource({
          resourceKind: params.resourceKind,
          resourceId: params.resourceId,
          domainSpaceId: domainSpace,
          actorId: params.grantedByActorId,
        });
        if (!allowed) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Actor "${params.grantedByActorId}" does not own or control ${params.resourceKind} "${params.resourceId}".`,
          );
        }
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Actor "${params.grantedByActorId}" cannot grant access to unverified ${params.resourceKind} "${params.resourceId}".`,
        );
      }
    }

    const grantId = `dgrant_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const nowIso = new Date().toISOString();
    const shareSha =
      params.rawShareToken && params.rawShareToken.trim().length > 0
        ? createHash("sha256")
            .update(params.rawShareToken.trim(), "utf8")
            .digest("hex")
        : null;

    this.db
      .prepare(
        `INSERT INTO bc_domain_access_grants (
           grant_id, resource_kind, resource_id, domain_space_id,
           grantee_actor_id, granted_by_actor_id, scope, share_token_sha256,
           revoked_at, revoked_by_actor_id, revoke_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
      )
      .run(
        grantId,
        params.resourceKind,
        params.resourceId,
        params.domainSpaceId,
        params.granteeActorId ?? null,
        params.grantedByActorId,
        params.scope,
        shareSha,
        nowIso,
      );

    const row = this.db
      .prepare("SELECT * FROM bc_domain_access_grants WHERE grant_id = ?")
      .get(grantId) as unknown as DomainAccessGrantRow;
    return this.mapDomainGrantRow(row);
  }

  revokeDomainAccessGrant(params: {
    readonly grantId: string;
    readonly revokerActorId: string;
    readonly reason?: string;
  }): BcDomainAccessGrantView {
    const row = this.db
      .prepare("SELECT * FROM bc_domain_access_grants WHERE grant_id = ?")
      .get(params.grantId) as DomainAccessGrantRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Domain access grant "${params.grantId}" not found.`,
      );
    }
    if (
      row.granted_by_actor_id !== params.revokerActorId &&
      row.grantee_actor_id !== params.revokerActorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the grantor or grantee can revoke this access grant.",
      );
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bc_domain_access_grants
         SET revoked_at = COALESCE(revoked_at, ?),
             revoked_by_actor_id = COALESCE(revoked_by_actor_id, ?),
             revoke_reason = COALESCE(revoke_reason, ?)
         WHERE grant_id = ?`,
      )
      .run(
        nowIso,
        params.revokerActorId,
        params.reason?.trim() || "revoked_by_actor",
        params.grantId,
      );
    const updated = this.db
      .prepare("SELECT * FROM bc_domain_access_grants WHERE grant_id = ?")
      .get(params.grantId) as unknown as DomainAccessGrantRow;
    return this.mapDomainGrantRow(updated);
  }

  revokeActorGrantsForThread(params: {
    readonly threadId: string;
    readonly targetActorId: string;
    readonly revokerActorId: string;
    readonly reason?: string;
  }): number {
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE bc_domain_access_grants
         SET revoked_at = ?, revoked_by_actor_id = ?, revoke_reason = ?
         WHERE grantee_actor_id = ?
           AND revoked_at IS NULL
           AND (
             (resource_kind = 'thread' AND resource_id = ?)
             OR domain_space_id = ?
           )`,
      )
      .run(
        nowIso,
        params.revokerActorId,
        params.reason?.trim() || "thread_member_removed",
        params.targetActorId,
        params.threadId,
        `team:${params.threadId}`,
      );
    return Number(res.changes ?? 0);
  }

  hasActiveDomainGrant(params: {
    readonly resourceKind: BcDomainGrantResourceKind;
    readonly resourceId: string;
    readonly actorId: string;
    readonly allowedScopes?: readonly BcDomainGrantScope[];
  }): boolean {
    const scopes = params.allowedScopes ?? ["read", "comment", "execute"];
    const placeholders = scopes.map(() => "?").join(", ");
    const row = this.db
      .prepare(
        `SELECT 1 AS ok FROM bc_domain_access_grants
         WHERE resource_kind = ?
           AND resource_id = ?
           AND grantee_actor_id = ?
           AND scope IN (${placeholders})
           AND revoked_at IS NULL
         LIMIT 1`,
      )
      .get(
        params.resourceKind,
        params.resourceId,
        params.actorId,
        ...scopes,
      ) as { readonly ok: number } | undefined;
    return row !== undefined;
  }

  // ─── Task, Attempt, ArtifactVersion & Approval Ledger (`BC05` + `BC06`) ───

  private mapAttemptRow(row: TaskAttemptRow): BcTaskAttemptView {
    return Object.freeze({
      attempt_id: row.attempt_id,
      task_id: row.task_id,
      attempt_number: row.attempt_number,
      parent_attempt_id: row.parent_attempt_id,
      runner_job_id: row.runner_job_id,
      external_run_id: row.external_run_id,
      resource_domain: row.resource_domain,
      domain_space_id: row.domain_space_id,
      executor_actor_id: row.executor_actor_id,
      target_device_id: row.target_device_id,
      billing_mode: row.billing_mode,
      billing_account_id: row.billing_account_id,
      vendor_cost_visibility: row.vendor_cost_visibility,
      estimated_platform_fee_cny: row.estimated_platform_fee_cny,
      estimated_total_cost_cny: row.estimated_total_cost_cny,
      total_cost_known: row.billing_mode !== "external_unobserved",
      permission_profile: row.permission_profile,
      source_project_dir: row.source_project_dir,
      revision: row.revision,
      lease_epoch: row.lease_epoch,
      runner_session_epoch: row.runner_session_epoch,
      lease_owner_device_id: row.lease_owner_device_id,
      lease_expires_at: row.lease_expires_at,
      state: row.state,
      state_label_zh: BC_LEDGER_TASK_STATE_LABELS[row.state],
      stop_confirmed: row.stop_confirmed === 1,
      runner_connectivity: row.runner_connectivity,
      error_message: row.error_message,
      started_at: row.started_at,
      ended_at: row.ended_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private mapArtifactVersionRow(row: ArtifactVersionRow): BcArtifactVersionView {
    const files = safeParseJson<BcArtifactFileEntry[]>(row.files_json, []);
    return Object.freeze({
      artifact_version_id: row.artifact_version_id,
      task_id: row.task_id,
      attempt_id: row.attempt_id,
      version_number: row.version_number,
      title: row.title,
      content_sha256: row.content_sha256,
      target_scope_hash: row.target_scope_hash,
      permission_profile: row.permission_profile,
      source_project_dir: row.source_project_dir,
      files: Object.freeze(files),
      created_by_actor_id: row.created_by_actor_id,
      created_at: row.created_at,
    });
  }

  private mapApprovalRow(row: ApprovalBindingRow): BcApprovalBindingView {
    return Object.freeze({
      approval_id: row.approval_id,
      task_id: row.task_id,
      artifact_version_id: row.artifact_version_id,
      revision: row.revision,
      target_scope_hash: row.target_scope_hash,
      permission_profile: row.permission_profile,
      source_project_dir: row.source_project_dir,
      action_kind: row.action_kind,
      approved_by_actor_id: row.approved_by_actor_id,
      status: row.status,
      invalidation_reason: row.invalidation_reason,
      invalidated_at: row.invalidated_at,
      consumed_at: row.consumed_at,
      created_at: row.created_at,
    });
  }

  private hydrateLedgerTaskRow(row: LedgerTaskRow): BcLedgerTaskView {
    const attemptRows = this.db
      .prepare(
        `SELECT * FROM bc_task_attempts
         WHERE task_id = ?
         ORDER BY attempt_number ASC`,
      )
      .all(row.task_id) as unknown as TaskAttemptRow[];
    const artifactRows = this.db
      .prepare(
        `SELECT * FROM bc_artifact_versions
         WHERE task_id = ?
         ORDER BY version_number ASC`,
      )
      .all(row.task_id) as unknown as ArtifactVersionRow[];
    const approvalRows = this.db
      .prepare(
        `SELECT * FROM bc_approval_bindings
         WHERE task_id = ?
         ORDER BY created_at ASC`,
      )
      .all(row.task_id) as unknown as ApprovalBindingRow[];

    return Object.freeze({
      task_id: row.task_id,
      workspace_task_id: row.workspace_task_id,
      message_id: row.message_id,
      thread_id: row.thread_id,
      title: row.title,
      goal: row.goal,
      resource_domain: row.resource_domain,
      domain_space_id: row.domain_space_id,
      requested_by_actor_id: row.requested_by_actor_id,
      executor_actor_id: row.executor_actor_id,
      target_device_id: row.target_device_id,
      connector_id: row.connector_id,
      permission_profile: row.permission_profile,
      source_project_dir: row.source_project_dir,
      billing_mode: row.billing_mode,
      billing_account_id: row.billing_account_id,
      external_vendor_account_ref: row.external_vendor_account_ref,
      vendor_cost_visibility: row.vendor_cost_visibility,
      estimated_platform_fee_cny: row.estimated_platform_fee_cny,
      estimated_total_cost_cny: row.estimated_total_cost_cny,
      total_cost_known: row.billing_mode !== "external_unobserved",
      cost_disclosure_zh: buildCostDisclosureText({
        billingMode: row.billing_mode,
        estimatedPlatformFeeCny: row.estimated_platform_fee_cny,
        billingAccountId: row.billing_account_id,
        externalVendorAccountRef: row.external_vendor_account_ref,
      }),
      revision: row.revision,
      target_scope_hash: row.target_scope_hash,
      state: row.state,
      state_label_zh: BC_LEDGER_TASK_STATE_LABELS[row.state],
      stop_confirmed: row.stop_confirmed === 1,
      runner_connectivity: row.runner_connectivity,
      supports_remote_query: row.supports_remote_query === 1,
      has_external_side_effects: row.has_external_side_effects === 1,
      active_attempt_id: row.active_attempt_id,
      latest_artifact_version_id: row.latest_artifact_version_id,
      last_confirmed_at: row.last_confirmed_at,
      status_notice: row.status_notice,
      reconcile_action: row.reconcile_action,
      reconciled_by_actor_id: row.reconciled_by_actor_id,
      reconciled_at: row.reconciled_at,
      attempts: Object.freeze(attemptRows.map((a) => this.mapAttemptRow(a))),
      artifact_versions: Object.freeze(
        artifactRows.map((v) => this.mapArtifactVersionRow(v)),
      ),
      approvals: Object.freeze(
        approvalRows.map((ap) => this.mapApprovalRow(ap)),
      ),
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private assertCanReadTaskRow(
    row: LedgerTaskRow,
    viewerActorId: string,
  ): void {
    if (
      row.requested_by_actor_id === viewerActorId ||
      row.executor_actor_id === viewerActorId
    ) {
      return;
    }
    if (
      row.resource_domain === "team" &&
      row.thread_id !== null &&
      this.host.isThreadMember(row.thread_id, viewerActorId)
    ) {
      return;
    }
    if (
      this.hasActiveDomainGrant({
        resourceKind: "task",
        resourceId: row.task_id,
        actorId: viewerActorId,
      })
    ) {
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `Actor "${viewerActorId}" is not authorized to access task "${row.task_id}" in domain "${row.domain_space_id}".`,
    );
  }

  private assertCanControlTaskRow(
    row: LedgerTaskRow,
    actorId: string,
  ): void {
    if (row.requested_by_actor_id === actorId) {
      return;
    }
    if (
      row.resource_domain === "team" &&
      row.thread_id !== null &&
      this.host.isThreadMember(row.thread_id, actorId)
    ) {
      return;
    }
    if (
      this.hasActiveDomainGrant({
        resourceKind: "task",
        resourceId: row.task_id,
        actorId,
        allowedScopes: ["execute"],
      })
    ) {
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `Actor "${actorId}" does not have control/execution permission for task "${row.task_id}".`,
    );
  }

  createLedgerTask(params: {
    readonly explicitTaskId?: string;
    readonly workspaceTaskId?: string | null;
    readonly messageId?: string | null;
    readonly threadId?: string | null;
    readonly title: string;
    readonly goal: string;
    readonly resourceDomain: BcResourceDomain;
    readonly domainSpaceId?: string;
    readonly requestedByActorId: string;
    readonly executorActorId: string;
    readonly targetDeviceId?: string | null;
    readonly connectorId?: string | null;
    readonly permissionProfile?: BcLedgerPermissionProfile;
    readonly sourceProjectDir?: string | null;
    readonly billingMode: BcBillingMode;
    readonly billingAccountId?: string | null;
    readonly externalVendorAccountRef?: string | null;
    readonly estimatedPlatformFeeCny?: number | null;
    readonly supportsRemoteQuery?: boolean;
    readonly hasExternalSideEffects?: boolean;
    readonly runnerJobId?: string | null;
    readonly initialState?: BcLedgerTaskState;
    readonly initialFiles?: readonly BcArtifactFileEntry[];
    readonly nowMs?: number;
  }): BcLedgerTaskView {
    const title = params.title.trim();
    const goal = params.goal.trim();
    if (title.length === 0 || goal.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Task creation requires non-empty "title" and "goal".',
      );
    }

    const threadId = params.threadId?.trim() || null;
    if (threadId !== null) {
      if (!this.host.isThreadMember(threadId, params.requestedByActorId)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Actor "${params.requestedByActorId}" is not an active member of thread "${threadId}".`,
        );
      }
    }

    const domainSpaceId =
      params.domainSpaceId?.trim() ||
      (params.resourceDomain === "personal"
        ? `personal:${params.requestedByActorId}`
        : `team:${threadId ?? "unassigned"}`);

    // Check personal Runner device isolation
    const targetDeviceId = params.targetDeviceId?.trim() || null;
    this.assertActorCanUseDevice(targetDeviceId, params.requestedByActorId);

    // Strictly validate billing attribution & quota (never silently charge a team account!)
    const billing = this.resolveBillingAttribution({
      actorId: params.requestedByActorId,
      resourceDomain: params.resourceDomain,
      domainSpaceId,
      billingMode: params.billingMode,
      billingAccountId: params.billingAccountId ?? null,
      externalVendorAccountRef: params.externalVendorAccountRef ?? null,
      estimatedPlatformFeeCny: params.estimatedPlatformFeeCny ?? null,
      checkQuota: true,
    });

    const permissionProfile: BcLedgerPermissionProfile =
      params.permissionProfile ?? "managed_workspace";
    const sourceProjectDir = params.sourceProjectDir?.trim() || null;
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const taskId =
      params.explicitTaskId?.trim() ||
      `lgt_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const attemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const initialState: BcLedgerTaskState = params.initialState ?? "queued";

    const initialFiles = params.initialFiles ?? [];
    const initialArtifactContentSha =
      initialFiles.length > 0
        ? computeArtifactContentSha256(initialFiles)
        : null;
    const targetScopeHash = computeTargetScopeHash({
      sourceProjectDir,
      permissionProfile,
      artifactContentSha256: initialArtifactContentSha,
      targetPaths: initialFiles.map((f) => f.relative_path),
    });

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO bc_ledger_tasks (
             task_id, workspace_task_id, message_id, thread_id, title, goal,
             resource_domain, domain_space_id, requested_by_actor_id, executor_actor_id,
             target_device_id, connector_id, permission_profile, source_project_dir,
             billing_mode, billing_account_id, external_vendor_account_ref,
             vendor_cost_visibility, estimated_platform_fee_cny, estimated_total_cost_cny,
             revision, target_scope_hash, state, stop_confirmed, runner_connectivity,
             supports_remote_query, has_external_side_effects, active_attempt_id,
             latest_artifact_version_id, last_confirmed_at, status_notice,
             reconcile_action, reconciled_by_actor_id, reconciled_at,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          taskId,
          params.workspaceTaskId ?? null,
          params.messageId ?? null,
          threadId,
          title,
          goal,
          params.resourceDomain,
          domainSpaceId,
          params.requestedByActorId,
          params.executorActorId,
          targetDeviceId,
          params.connectorId ?? null,
          permissionProfile,
          sourceProjectDir,
          billing.billing_mode,
          billing.billing_account_id,
          billing.external_vendor_account_ref,
          billing.vendor_cost_visibility,
          billing.estimated_platform_fee_cny,
          billing.estimated_total_cost_cny,
          targetScopeHash,
          initialState,
          targetDeviceId ? "online" : "not_applicable",
          params.supportsRemoteQuery ? 1 : 0,
          params.hasExternalSideEffects === false ? 0 : 1,
          attemptId,
          nowIso,
          "任务已进入账本队列，等待执行尝试领取。",
          nowIso,
          nowIso,
        );

      this.db
        .prepare(
          `INSERT INTO bc_task_attempts (
             attempt_id, task_id, attempt_number, parent_attempt_id,
             runner_job_id, external_run_id, resource_domain, domain_space_id,
             executor_actor_id, target_device_id, billing_mode, billing_account_id,
             vendor_cost_visibility, estimated_platform_fee_cny, estimated_total_cost_cny,
             permission_profile, source_project_dir, revision,
             lease_epoch, runner_session_epoch, lease_owner_device_id, lease_expires_at,
             state, stop_confirmed, runner_connectivity, error_message,
             started_at, ended_at, created_at, updated_at
           ) VALUES (?, ?, 1, NULL, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, NULL, NULL, ?, 0, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          attemptId,
          taskId,
          params.runnerJobId ?? null,
          params.resourceDomain,
          domainSpaceId,
          params.executorActorId,
          targetDeviceId,
          billing.billing_mode,
          billing.billing_account_id,
          billing.vendor_cost_visibility,
          billing.estimated_platform_fee_cny,
          billing.estimated_total_cost_cny,
          permissionProfile,
          sourceProjectDir,
          initialState,
          targetDeviceId ? "online" : "not_applicable",
          nowIso,
          nowIso,
        );

      if (initialFiles.length > 0 && initialArtifactContentSha !== null) {
        const versionId = `artv_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        this.db
          .prepare(
            `INSERT INTO bc_artifact_versions (
               artifact_version_id, task_id, attempt_id, version_number, title,
               content_sha256, target_scope_hash, permission_profile,
               source_project_dir, files_json, created_by_actor_id, created_at
             ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            versionId,
            taskId,
            attemptId,
            `${title} (v1)`,
            initialArtifactContentSha,
            targetScopeHash,
            permissionProfile,
            sourceProjectDir,
            JSON.stringify(initialFiles),
            params.executorActorId,
            nowIso,
          );
        this.db
          .prepare(
            "UPDATE bc_ledger_tasks SET latest_artifact_version_id = ? WHERE task_id = ?",
          )
          .run(versionId, taskId);
      }

      const row = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(taskId) as unknown as LedgerTaskRow;
      return this.hydrateLedgerTaskRow(row);
    });
  }

  getLedgerTask(
    taskId: string,
    viewerActorId?: string,
  ): BcLedgerTaskView {
    const row = this.db
      .prepare(
        `SELECT * FROM bc_ledger_tasks
         WHERE task_id = ? OR workspace_task_id = ?
         LIMIT 1`,
      )
      .get(taskId, taskId) as LedgerTaskRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${taskId}" not found.`,
      );
    }
    if (viewerActorId !== undefined) {
      this.assertCanReadTaskRow(row, viewerActorId);
    }
    return this.hydrateLedgerTaskRow(row);
  }

  getLedgerTaskOrNull(taskId: string): BcLedgerTaskView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM bc_ledger_tasks
         WHERE task_id = ? OR workspace_task_id = ?
         LIMIT 1`,
      )
      .get(taskId, taskId) as LedgerTaskRow | undefined;
    return row ? this.hydrateLedgerTaskRow(row) : null;
  }

  listLedgerTasksForActor(
    viewerActorId: string,
    filters?: {
      readonly resourceDomain?: BcResourceDomain;
      readonly state?: BcLedgerTaskState;
      readonly threadId?: string;
    },
  ): readonly BcLedgerTaskView[] {
    const clauses: string[] = [];
    const args: SQLInputValue[] = [];
    if (filters?.resourceDomain) {
      clauses.push("resource_domain = ?");
      args.push(filters.resourceDomain);
    }
    if (filters?.state) {
      clauses.push("state = ?");
      args.push(filters.state);
    }
    if (filters?.threadId) {
      clauses.push("thread_id = ?");
      args.push(filters.threadId);
    }
    const whereSql =
      clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_ledger_tasks ${whereSql} ORDER BY updated_at DESC`,
      )
      .all(...args) as unknown as LedgerTaskRow[];

    const visible: BcLedgerTaskView[] = [];
    for (const row of rows) {
      try {
        this.assertCanReadTaskRow(row, viewerActorId);
        visible.push(this.hydrateLedgerTaskRow(row));
      } catch {
        // Filter out unauthorized cross-domain tasks silently
      }
    }
    return Object.freeze(visible);
  }

  // ─── Artifact Versions & Parameter-Versioned Approvals (`BC05`) ──────────

  invalidateActiveApprovalsForTask(params: {
    readonly taskId: string;
    readonly reason: string;
    readonly nowMs?: number;
  }): number {
    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const res = this.db
      .prepare(
        `UPDATE bc_approval_bindings
         SET status = 'invalidated',
             invalidation_reason = ?,
             invalidated_at = ?
         WHERE task_id = ? AND status = 'active'`,
      )
      .run(params.reason, nowIso, params.taskId);
    return Number(res.changes ?? 0);
  }

  recordArtifactVersion(params: {
    readonly taskId: string;
    readonly attemptId?: string | null;
    readonly actorId: string;
    readonly title?: string;
    readonly files: readonly BcArtifactFileEntry[];
    readonly permissionProfile?: BcLedgerPermissionProfile;
    readonly sourceProjectDir?: string | null;
    readonly moveToAwaitingDecision?: boolean;
    readonly nowMs?: number;
  }): {
    readonly artifact_version: BcArtifactVersionView;
    readonly invalidated_approvals_count: number;
    readonly task: BcLedgerTaskView;
  } {
    const row = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    if (row.executor_actor_id !== params.actorId) {
      this.assertCanControlTaskRow(row, params.actorId);
    }
    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const nextPerm = params.permissionProfile ?? row.permission_profile;
    const nextDir =
      params.sourceProjectDir !== undefined
        ? params.sourceProjectDir
        : row.source_project_dir;

    return this.runInTransaction(() => {
      const maxVer = (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM bc_artifact_versions WHERE task_id = ?",
          )
          .get(row.task_id) as { readonly max_ver: number }
      ).max_ver;
      const versionNumber = maxVer + 1;
      const versionId = `artv_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const contentSha = computeArtifactContentSha256(params.files);
      const scopeHash = computeTargetScopeHash({
        sourceProjectDir: nextDir,
        permissionProfile: nextPerm,
        artifactContentSha256: contentSha,
        targetPaths: params.files.map((f) => f.relative_path),
      });

      this.db
        .prepare(
          `INSERT INTO bc_artifact_versions (
             artifact_version_id, task_id, attempt_id, version_number, title,
             content_sha256, target_scope_hash, permission_profile,
             source_project_dir, files_json, created_by_actor_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          versionId,
          row.task_id,
          params.attemptId ?? row.active_attempt_id,
          versionNumber,
          params.title?.trim() || `${row.title} (v${String(versionNumber)})`,
          contentSha,
          scopeHash,
          nextPerm,
          nextDir,
          JSON.stringify(params.files),
          params.actorId,
          nowIso,
        );

      // Invalidate any prior approvals whenever a new artifact version or scope is produced!
      const invalidatedCount = this.invalidateActiveApprovalsForTask({
        taskId: row.task_id,
        reason: `artifact_version_updated_to_v${String(versionNumber)}`,
        ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
      });

      const nextState: BcLedgerTaskState =
        params.moveToAwaitingDecision !== false
          ? "awaiting_decision"
          : row.state;
      const nextRevision = Math.max(row.revision, versionNumber);

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET revision = ?,
               permission_profile = ?,
               source_project_dir = ?,
               target_scope_hash = ?,
               latest_artifact_version_id = ?,
               state = ?,
               last_confirmed_at = ?,
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextRevision,
          nextPerm,
          nextDir,
          scopeHash,
          versionId,
          nextState,
          nowIso,
          `已产出固定成果版本 v${String(versionNumber)}，等待按版本审批。`,
          nowIso,
          row.task_id,
        );

      const artRow = this.db
        .prepare(
          "SELECT * FROM bc_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(versionId) as unknown as ArtifactVersionRow;
      const updatedRow = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(row.task_id) as unknown as LedgerTaskRow;

      return Object.freeze({
        artifact_version: this.mapArtifactVersionRow(artRow),
        invalidated_approvals_count: invalidatedCount,
        task: this.hydrateLedgerTaskRow(updatedRow),
      });
    });
  }

  reviseLedgerTask(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly feedback?: string;
    readonly sourceProjectDir?: string | null;
    readonly permissionProfile?: BcLedgerPermissionProfile;
    readonly files?: readonly BcArtifactFileEntry[];
    readonly nowMs?: number;
  }): {
    readonly task: BcLedgerTaskView;
    readonly invalidated_approvals_count: number;
    readonly artifact_version: BcArtifactVersionView | null;
  } {
    const row = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    this.assertCanControlTaskRow(row, params.actorId);

    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextRevision = row.revision + 1;
    const nextDir =
      params.sourceProjectDir !== undefined
        ? params.sourceProjectDir
        : row.source_project_dir;
    const nextPerm = params.permissionProfile ?? row.permission_profile;

    return this.runInTransaction(() => {
      const reasons: string[] = [`task_revised_v${String(row.revision)}_to_v${String(nextRevision)}`];
      if (nextDir !== row.source_project_dir) {
        reasons.push("source_project_dir_changed");
      }
      if (nextPerm !== row.permission_profile) {
        reasons.push("permission_profile_changed");
      }
      const invalidatedCount = this.invalidateActiveApprovalsForTask({
        taskId: row.task_id,
        reason: reasons.join(";"),
        nowMs,
      });

      let latestArtifactVersionId = row.latest_artifact_version_id;
      let createdVersion: BcArtifactVersionView | null = null;
      let contentSha: string | null = null;
      let targetPaths: string[] = [];

      if (params.files && params.files.length > 0) {
        contentSha = computeArtifactContentSha256(params.files);
        targetPaths = params.files.map((f) => f.relative_path);
      } else if (row.latest_artifact_version_id) {
        const prevArt = this.db
          .prepare(
            "SELECT * FROM bc_artifact_versions WHERE artifact_version_id = ?",
          )
          .get(row.latest_artifact_version_id) as
          | ArtifactVersionRow
          | undefined;
        if (prevArt) {
          contentSha = prevArt.content_sha256;
          targetPaths = safeParseJson<BcArtifactFileEntry[]>(
            prevArt.files_json,
            [],
          ).map((f) => f.relative_path);
        }
      }

      const nextScopeHash = computeTargetScopeHash({
        sourceProjectDir: nextDir,
        permissionProfile: nextPerm,
        artifactContentSha256: contentSha,
        targetPaths,
      });

      if (params.files && params.files.length > 0 && contentSha !== null) {
        const maxVer = (
          this.db
            .prepare(
              "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM bc_artifact_versions WHERE task_id = ?",
            )
            .get(row.task_id) as { readonly max_ver: number }
        ).max_ver;
        const versionNumber = Math.max(nextRevision, maxVer + 1);
        const versionId = `artv_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        this.db
          .prepare(
            `INSERT INTO bc_artifact_versions (
               artifact_version_id, task_id, attempt_id, version_number, title,
               content_sha256, target_scope_hash, permission_profile,
               source_project_dir, files_json, created_by_actor_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            versionId,
            row.task_id,
            row.active_attempt_id,
            versionNumber,
            `${row.title} (v${String(versionNumber)})`,
            contentSha,
            nextScopeHash,
            nextPerm,
            nextDir,
            JSON.stringify(params.files),
            params.actorId,
            nowIso,
          );
        latestArtifactVersionId = versionId;
        const artRow = this.db
          .prepare(
            "SELECT * FROM bc_artifact_versions WHERE artifact_version_id = ?",
          )
          .get(versionId) as unknown as ArtifactVersionRow;
        createdVersion = this.mapArtifactVersionRow(artRow);
      }

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET revision = ?,
               source_project_dir = ?,
               permission_profile = ?,
               target_scope_hash = ?,
               latest_artifact_version_id = ?,
               state = 'awaiting_decision',
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextRevision,
          nextDir,
          nextPerm,
          nextScopeHash,
          latestArtifactVersionId,
          params.feedback?.trim()
            ? `任务已修订至 v${String(nextRevision)}（${params.feedback.trim().slice(0, 120)}），旧批准已失效。`
            : `任务已修订至 v${String(nextRevision)}，旧批准已自动失效。`,
          nowIso,
          row.task_id,
        );

      const updatedRow = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(row.task_id) as unknown as LedgerTaskRow;

      return Object.freeze({
        task: this.hydrateLedgerTaskRow(updatedRow),
        invalidated_approvals_count: invalidatedCount,
        artifact_version: createdVersion,
      });
    });
  }

  grantVersionedApproval(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly artifactVersionId?: string | null;
    readonly actionKind?: BcApprovalActionKind;
    readonly nowMs?: number;
  }): {
    readonly approval: BcApprovalBindingView;
    readonly task: BcLedgerTaskView;
  } {
    const row = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    this.assertCanControlTaskRow(row, params.actorId);

    const effectiveArtId =
      params.artifactVersionId?.trim() ||
      row.latest_artifact_version_id ||
      `rev_${String(row.revision)}`;

    if (
      params.artifactVersionId &&
      row.latest_artifact_version_id &&
      params.artifactVersionId.trim() !== row.latest_artifact_version_id
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
        409,
        `Cannot approve stale artifact_version_id "${params.artifactVersionId}"; current version is "${row.latest_artifact_version_id}".`,
        {
          details: {
            requested_artifact_version_id: params.artifactVersionId,
            current_artifact_version_id: row.latest_artifact_version_id,
          },
        },
      );
    }

    const approvalId = `apv_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const actionKind: BcApprovalActionKind = params.actionKind ?? "writeback";

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO bc_approval_bindings (
             approval_id, task_id, artifact_version_id, revision,
             target_scope_hash, permission_profile, source_project_dir,
             action_kind, approved_by_actor_id, status,
             invalidation_reason, invalidated_at, consumed_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, NULL, NULL, ?)`,
        )
        .run(
          approvalId,
          row.task_id,
          effectiveArtId,
          row.revision,
          row.target_scope_hash,
          row.permission_profile,
          row.source_project_dir,
          actionKind,
          params.actorId,
          nowIso,
        );

      const approvalRow = this.db
        .prepare("SELECT * FROM bc_approval_bindings WHERE approval_id = ?")
        .get(approvalId) as unknown as ApprovalBindingRow;
      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(row.task_id) as unknown as LedgerTaskRow;

      return Object.freeze({
        approval: this.mapApprovalRow(approvalRow),
        task: this.hydrateLedgerTaskRow(updatedTask),
      });
    });
  }

  verifyAndConsumeApproval(params: {
    readonly taskId: string;
    readonly approvalId: string;
    readonly actorId: string;
    readonly consume?: boolean;
    readonly nowMs?: number;
  }): {
    readonly approval: BcApprovalBindingView;
    readonly task: BcLedgerTaskView;
  } {
    const taskRow = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!taskRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    this.assertCanControlTaskRow(taskRow, params.actorId);

    const apvRow = this.db
      .prepare(
        "SELECT * FROM bc_approval_bindings WHERE approval_id = ? AND task_id = ?",
      )
      .get(params.approvalId, taskRow.task_id) as
      | ApprovalBindingRow
      | undefined;
    if (!apvRow) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
        409,
        `Approval "${params.approvalId}" not found for task "${taskRow.task_id}".`,
      );
    }

    if (apvRow.status !== "active") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
        409,
        `Approval "${apvRow.approval_id}" is no longer valid (status="${apvRow.status}", reason="${apvRow.invalidation_reason ?? "stale"}"). Re-approval on current version is required.`,
        {
          details: {
            approval_id: apvRow.approval_id,
            approval_status: apvRow.status,
            invalidation_reason: apvRow.invalidation_reason,
          },
        },
      );
    }

    const currentArtId =
      taskRow.latest_artifact_version_id ?? `rev_${String(taskRow.revision)}`;
    const mismatches: string[] = [];
    if (apvRow.artifact_version_id !== currentArtId) {
      mismatches.push(
        `artifact_version_id (${apvRow.artifact_version_id} != ${currentArtId})`,
      );
    }
    if (apvRow.revision !== taskRow.revision) {
      mismatches.push(
        `revision (v${String(apvRow.revision)} != v${String(taskRow.revision)})`,
      );
    }
    if (apvRow.target_scope_hash !== taskRow.target_scope_hash) {
      mismatches.push("target_scope_hash changed");
    }
    if (apvRow.permission_profile !== taskRow.permission_profile) {
      mismatches.push(
        `permission_profile (${apvRow.permission_profile} != ${taskRow.permission_profile})`,
      );
    }
    if ((apvRow.source_project_dir ?? null) !== (taskRow.source_project_dir ?? null)) {
      mismatches.push("source_project_dir changed");
    }

    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    if (mismatches.length > 0) {
      this.db
        .prepare(
          `UPDATE bc_approval_bindings
           SET status = 'invalidated',
               invalidation_reason = ?,
               invalidated_at = ?
           WHERE approval_id = ?`,
        )
        .run(mismatches.join("; "), nowIso, apvRow.approval_id);
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
        409,
        `Approval "${apvRow.approval_id}" is stale because task scope or revision changed: ${mismatches.join(", ")}.`,
        {
          details: {
            approval_id: apvRow.approval_id,
            mismatches,
          },
        },
      );
    }

    return this.runInTransaction(() => {
      if (params.consume !== false) {
        this.db
          .prepare(
            `UPDATE bc_approval_bindings
             SET status = 'consumed', consumed_at = ?
             WHERE approval_id = ?`,
          )
          .run(nowIso, apvRow.approval_id);
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'delivered',
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(
            nowIso,
            `已按固定版本批准 (${apvRow.approval_id}) 完成受控执行与交付。`,
            nowIso,
            taskRow.task_id,
          );
      }
      const updatedApv = this.db
        .prepare("SELECT * FROM bc_approval_bindings WHERE approval_id = ?")
        .get(apvRow.approval_id) as unknown as ApprovalBindingRow;
      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(taskRow.task_id) as unknown as LedgerTaskRow;
      return Object.freeze({
        approval: this.mapApprovalRow(updatedApv),
        task: this.hydrateLedgerTaskRow(updatedTask),
      });
    });
  }

  // ─── Monotonic Lease Claim, Stale-Lease Guard, Truthful Stop & Reconcile (`BC06`) ─

  claimAttemptLease(params: {
    readonly attemptId: string;
    readonly deviceId: string;
    readonly actorId?: string;
    readonly runnerSessionEpoch?: number;
    readonly leaseTtlMs?: number;
    readonly nowMs?: number;
  }): {
    readonly attempt: BcTaskAttemptView;
    readonly task: BcLedgerTaskView;
  } {
    const attRow = this.db
      .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
      .get(params.attemptId) as TaskAttemptRow | undefined;
    if (!attRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt "${params.attemptId}" not found.`,
      );
    }
    if (params.actorId !== undefined) {
      const taskRow = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(attRow.task_id) as LedgerTaskRow | undefined;
      if (!taskRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Parent ledger task "${attRow.task_id}" not found.`,
        );
      }
      if (taskRow.executor_actor_id !== params.actorId) {
        this.assertCanControlTaskRow(taskRow, params.actorId);
      }
      this.assertActorCanUseDevice(params.deviceId, params.actorId);
    }
    if (attRow.state !== "queued") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Attempt "${params.attemptId}" cannot be claimed from state "${attRow.state}".`,
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const leaseTtlMs =
      params.leaseTtlMs !== undefined && params.leaseTtlMs > 0
        ? params.leaseTtlMs
        : DEFAULT_ATTEMPT_LEASE_TTL_MS;
    const leaseExpiresAt = new Date(nowMs + leaseTtlMs).toISOString();
    const nextLeaseEpoch = attRow.lease_epoch + 1;
    const nextSessionEpoch =
      params.runnerSessionEpoch !== undefined && params.runnerSessionEpoch >= 1
        ? params.runnerSessionEpoch
        : attRow.runner_session_epoch;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE bc_task_attempts
           SET state = 'running',
               lease_epoch = ?,
               runner_session_epoch = ?,
               lease_owner_device_id = ?,
               lease_expires_at = ?,
               runner_connectivity = 'online',
               started_at = COALESCE(started_at, ?),
               updated_at = ?
           WHERE attempt_id = ?`,
        )
        .run(
          nextLeaseEpoch,
          nextSessionEpoch,
          params.deviceId,
          leaseExpiresAt,
          nowIso,
          nowIso,
          attRow.attempt_id,
        );

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET state = 'running',
               target_device_id = COALESCE(target_device_id, ?),
               runner_connectivity = 'online',
               active_attempt_id = ?,
               last_confirmed_at = ?,
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          params.deviceId,
          attRow.attempt_id,
          nowIso,
          `设备 ${params.deviceId} 已领取执行租约（lease_epoch=${String(nextLeaseEpoch)}），正在运行中。`,
          nowIso,
          attRow.task_id,
        );

      const updatedAtt = this.db
        .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
        .get(attRow.attempt_id) as unknown as TaskAttemptRow;
      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(attRow.task_id) as unknown as LedgerTaskRow;

      return Object.freeze({
        attempt: this.mapAttemptRow(updatedAtt),
        task: this.hydrateLedgerTaskRow(updatedTask),
      });
    });
  }

  reportAttemptLifecycle(params: {
    readonly attemptId: string;
    readonly action: "heartbeat" | "confirm_stopped" | "complete" | "fail";
    readonly leaseEpoch: number;
    readonly actorId?: string;
    readonly deviceId?: string | null;
    readonly runnerSessionEpoch?: number;
    readonly summary?: string;
    readonly errorMessage?: string;
    readonly files?: readonly BcArtifactFileEntry[];
    readonly leaseTtlMs?: number;
    readonly nowMs?: number;
  }): {
    readonly attempt: BcTaskAttemptView;
    readonly task: BcLedgerTaskView;
    readonly artifact_version: BcArtifactVersionView | null;
  } {
    const attRow = this.db
      .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
      .get(params.attemptId) as TaskAttemptRow | undefined;
    if (!attRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt "${params.attemptId}" not found.`,
      );
    }

    const taskRow = this.db
      .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
      .get(attRow.task_id) as LedgerTaskRow | undefined;
    if (!taskRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Parent ledger task "${attRow.task_id}" not found.`,
      );
    }
    if (
      params.actorId !== undefined &&
      taskRow.executor_actor_id !== params.actorId
    ) {
      this.assertCanControlTaskRow(taskRow, params.actorId);
    }

    // Strict Stale-Runner Lease Epoch Guard (`409 STALE_ATTEMPT_LEASE`):
    if (
      taskRow.active_attempt_id !== null &&
      taskRow.active_attempt_id !== attRow.attempt_id
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Attempt "${attRow.attempt_id}" has been superseded by newer active attempt "${taskRow.active_attempt_id}"; late Runner write rejected.`,
        {
          details: {
            attempt_id: attRow.attempt_id,
            active_attempt_id: taskRow.active_attempt_id,
            received_lease_epoch: params.leaseEpoch,
            current_lease_epoch: attRow.lease_epoch,
          },
        },
      );
    }

    if (params.leaseEpoch !== attRow.lease_epoch) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Stale Runner lease_epoch ${String(params.leaseEpoch)} for attempt "${attRow.attempt_id}" (current authoritative lease_epoch=${String(attRow.lease_epoch)}).`,
        {
          details: {
            attempt_id: attRow.attempt_id,
            received_lease_epoch: params.leaseEpoch,
            current_lease_epoch: attRow.lease_epoch,
          },
        },
      );
    }

    if (
      params.runnerSessionEpoch !== undefined &&
      params.runnerSessionEpoch !== attRow.runner_session_epoch
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Stale runner_session_epoch ${String(params.runnerSessionEpoch)} for attempt "${attRow.attempt_id}" (expected ${String(attRow.runner_session_epoch)}).`,
      );
    }

    if (
      params.deviceId &&
      attRow.lease_owner_device_id &&
      params.deviceId !== attRow.lease_owner_device_id
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Attempt "${attRow.attempt_id}" lease belongs to device "${attRow.lease_owner_device_id}", not "${params.deviceId}".`,
      );
    }

    if (
      attRow.state === "verification_required" ||
      attRow.state === "stop_confirmed" ||
      attRow.state === "delivered" ||
      attRow.state === "failed"
    ) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Attempt "${attRow.attempt_id}" is already in state "${attRow.state}" and cannot accept late writes.`,
        { details: { attempt_id: attRow.attempt_id, state: attRow.state } },
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (params.action === "heartbeat") {
      const leaseTtlMs =
        params.leaseTtlMs !== undefined && params.leaseTtlMs > 0
          ? params.leaseTtlMs
          : DEFAULT_ATTEMPT_LEASE_TTL_MS;
      const nextExpiry = new Date(nowMs + leaseTtlMs).toISOString();
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE bc_task_attempts
             SET lease_expires_at = ?,
                 runner_connectivity = CASE WHEN state = 'stop_requested' THEN 'online_awaiting_ack' ELSE 'online' END,
                 updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(nextExpiry, nowIso, attRow.attempt_id);
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET last_confirmed_at = ?,
                 runner_connectivity = CASE WHEN state = 'stop_requested' THEN 'online_awaiting_ack' ELSE 'online' END,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(nowIso, nowIso, taskRow.task_id);
        const updatedAtt = this.db
          .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
          .get(attRow.attempt_id) as unknown as TaskAttemptRow;
        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        return Object.freeze({
          attempt: this.mapAttemptRow(updatedAtt),
          task: this.hydrateLedgerTaskRow(updatedTask),
          artifact_version: null,
        });
      });
    }

    if (params.action === "confirm_stopped") {
      const notice =
        params.summary?.trim() ||
        "已收到执行方子进程退出确认（stop_confirmed）。注意：停止仅确认本地进程终止，不代表自动撤销已写入文件或已发往第三方的外部调用与费用。";
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE bc_task_attempts
             SET state = 'stop_confirmed',
                 stop_confirmed = 1,
                 runner_connectivity = 'online',
                 ended_at = ?,
                 updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(nowIso, nowIso, attRow.attempt_id);
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'stop_confirmed',
                 stop_confirmed = 1,
                 runner_connectivity = 'online',
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(nowIso, notice, nowIso, taskRow.task_id);
        if (attRow.runner_job_id) {
          this.host.revokeTaskGrantsForJob(attRow.runner_job_id);
        }
        const updatedAtt = this.db
          .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
          .get(attRow.attempt_id) as unknown as TaskAttemptRow;
        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        return Object.freeze({
          attempt: this.mapAttemptRow(updatedAtt),
          task: this.hydrateLedgerTaskRow(updatedTask),
          artifact_version: null,
        });
      });
    }

    if (params.action === "fail") {
      const safeErr = (params.errorMessage ?? "执行失败").trim().slice(0, 600);
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE bc_task_attempts
             SET state = 'failed',
                 error_message = ?,
                 ended_at = ?,
                 updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(safeErr, nowIso, nowIso, attRow.attempt_id);
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'failed',
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(nowIso, safeErr, nowIso, taskRow.task_id);
        const updatedAtt = this.db
          .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
          .get(attRow.attempt_id) as unknown as TaskAttemptRow;
        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        return Object.freeze({
          attempt: this.mapAttemptRow(updatedAtt),
          task: this.hydrateLedgerTaskRow(updatedTask),
          artifact_version: null,
        });
      });
    }

    // action === "complete"
    if (attRow.state === "stop_requested") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Attempt "${attRow.attempt_id}" has a pending stop_requested directive; report confirm_stopped instead of complete.`,
      );
    }

    return this.runInTransaction(() => {
      let createdArt: BcArtifactVersionView | null = null;
      const nextState: BcLedgerTaskState =
        params.files && params.files.length > 0
          ? "awaiting_decision"
          : "delivered";

      if (params.files && params.files.length > 0) {
        const rec = this.recordArtifactVersion({
          taskId: taskRow.task_id,
          attemptId: attRow.attempt_id,
          actorId: attRow.executor_actor_id,
          files: params.files,
          moveToAwaitingDecision: true,
          nowMs,
        });
        createdArt = rec.artifact_version;
      }

      this.db
        .prepare(
          `UPDATE bc_task_attempts
           SET state = ?,
               ended_at = ?,
               updated_at = ?
           WHERE attempt_id = ?`,
        )
        .run(nextState, nowIso, nowIso, attRow.attempt_id);

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET state = ?,
               last_confirmed_at = ?,
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextState,
          nowIso,
          params.summary?.trim() ||
            (nextState === "awaiting_decision"
              ? "执行已完成并生成固定成果版本，等待人工审批。"
              : "执行已完成并交付结果。"),
          nowIso,
          taskRow.task_id,
        );

      const updatedAtt = this.db
        .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
        .get(attRow.attempt_id) as unknown as TaskAttemptRow;
      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(taskRow.task_id) as unknown as LedgerTaskRow;
      return Object.freeze({
        attempt: this.mapAttemptRow(updatedAtt),
        task: this.hydrateLedgerTaskRow(updatedTask),
        artifact_version: createdArt,
      });
    });
  }

  /**
   * BC06 Truthful Stop:
   * - ALWAYS allowed even when billing account is `quota_exhausted`.
   * - `queued` (never claimed) -> confirms stop immediately (`stop_confirmed: true`).
   * - `running` / `stop_requested` -> NEVER falsely marks `stop_confirmed`!
   *   When Runner is offline (heartbeat stale > 30s or disconnected), transitions to
   *   `stop_requested` with `stop_confirmed: false` and `runner_connectivity: "offline_unconfirmed"`.
   */
  requestStopLedgerTask(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly runnerOnline: boolean;
    readonly runnerLastHeartbeatAt?: string | null;
    readonly nowMs?: number;
  }): {
    readonly task: BcLedgerTaskView;
    readonly attempt: BcTaskAttemptView | null;
    readonly stop_confirmed: boolean;
    readonly stopped_immediately: boolean;
    readonly runner_connectivity: BcRunnerConnectivity;
    readonly message: string;
  } {
    const taskRow = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!taskRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    this.assertCanControlTaskRow(taskRow, params.actorId);

    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const activeAttempt = taskRow.active_attempt_id
      ? (this.db
          .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
          .get(taskRow.active_attempt_id) as TaskAttemptRow | undefined)
      : undefined;

    if (taskRow.state === "stop_confirmed") {
      return Object.freeze({
        task: this.hydrateLedgerTaskRow(taskRow),
        attempt: activeAttempt ? this.mapAttemptRow(activeAttempt) : null,
        stop_confirmed: true,
        stopped_immediately: true,
        runner_connectivity: taskRow.runner_connectivity,
        message: "任务此前已获执行方确认停止（stop_confirmed）。",
      });
    }

    // Heartbeat freshness check (> 30s stale => offline)
    const heartbeatFresh =
      params.runnerOnline &&
      (params.runnerLastHeartbeatAt === undefined ||
        params.runnerLastHeartbeatAt === null ||
        nowMs - Date.parse(params.runnerLastHeartbeatAt) <=
          RUNNER_OFFLINE_HEARTBEAT_STALE_MS);

    // Case 1: Task is still `queued` (never claimed by any Runner) -> safe immediate stop_confirmed!
    if (
      taskRow.state === "queued" &&
      (!activeAttempt || activeAttempt.state === "queued")
    ) {
      const connectivity: BcRunnerConnectivity = heartbeatFresh
        ? "online"
        : "offline_not_dispatched";
      const notice =
        "任务尚在排队阶段（未被任何 Runner 领取执行），已安全取消并确认停止（stop_confirmed）。";
      return this.runInTransaction(() => {
        if (activeAttempt) {
          this.db
            .prepare(
              `UPDATE bc_task_attempts
               SET state = 'stop_confirmed',
                   stop_confirmed = 1,
                   runner_connectivity = ?,
                   ended_at = ?,
                   updated_at = ?
               WHERE attempt_id = ?`,
            )
            .run(connectivity, nowIso, nowIso, activeAttempt.attempt_id);
        }
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'stop_confirmed',
                 stop_confirmed = 1,
                 runner_connectivity = ?,
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(connectivity, nowIso, notice, nowIso, taskRow.task_id);

        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        const updatedAtt = activeAttempt
          ? (this.db
              .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
              .get(activeAttempt.attempt_id) as unknown as TaskAttemptRow)
          : null;
        return Object.freeze({
          task: this.hydrateLedgerTaskRow(updatedTask),
          attempt: updatedAtt ? this.mapAttemptRow(updatedAtt) : null,
          stop_confirmed: true,
          stopped_immediately: true,
          runner_connectivity: connectivity,
          message: notice,
        });
      });
    }

    // Case 2: Already claimed/running or stop_requested -> NEVER falsely confirm stop!
    const connectivity: BcRunnerConnectivity = heartbeatFresh
      ? "online_awaiting_ack"
      : "offline_unconfirmed";
    const notice = heartbeatFresh
      ? "已向在线本机 Runner 发送停止请求（stop_requested），等待子进程退出回执后才变更为 stop_confirmed；停止不会撤销已开始的本地写入或外部副作用。"
      : "本机 Runner 当前离线或心跳超时（>30s），停止请求已排队（stop_requested），将在 Runner 重连后立即下发终止；未收到执行方退出确认前绝不伪报已停止，且停止不会撤销已开始的外部副作用。";

    return this.runInTransaction(() => {
      if (activeAttempt) {
        this.db
          .prepare(
            `UPDATE bc_task_attempts
             SET state = 'stop_requested',
                 stop_confirmed = 0,
                 runner_connectivity = ?,
                 updated_at = ?
             WHERE attempt_id = ? AND state IN ('running', 'stop_requested')`,
          )
          .run(connectivity, nowIso, activeAttempt.attempt_id);
        if (activeAttempt.runner_job_id) {
          this.host.revokeTaskGrantsForJob(activeAttempt.runner_job_id);
        }
      }

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET state = 'stop_requested',
               stop_confirmed = 0,
               runner_connectivity = ?,
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(connectivity, notice, nowIso, taskRow.task_id);

      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(taskRow.task_id) as unknown as LedgerTaskRow;
      const updatedAtt = activeAttempt
        ? (this.db
            .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
            .get(activeAttempt.attempt_id) as unknown as TaskAttemptRow)
        : null;

      return Object.freeze({
        task: this.hydrateLedgerTaskRow(updatedTask),
        attempt: updatedAtt ? this.mapAttemptRow(updatedAtt) : null,
        stop_confirmed: false,
        stopped_immediately: false,
        runner_connectivity: connectivity,
        message: notice,
      });
    });
  }

  /**
   * BC06 Lost-Ack / Lease Timeout Detection:
   * Transitions expired `running` side-effecting attempts without remote query support
   * to `verification_required` (`待核对`) instead of blindly auto-retrying, AND bumps
   * `lease_epoch` so any reconnecting old Runner receives `409 STALE_ATTEMPT_LEASE`.
   */
  checkAttemptLeaseTimeout(params: {
    readonly taskId?: string;
    readonly attemptId?: string;
    readonly nowMs?: number;
  }): {
    readonly transitioned_count: number;
    readonly tasks: readonly BcLedgerTaskView[];
    readonly attempts: readonly BcTaskAttemptView[];
  } {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const clauses: string[] = [
      "a.state = 'running'",
      "a.lease_expires_at IS NOT NULL",
    ];
    const args: SQLInputValue[] = [];
    if (params.taskId) {
      clauses.push("(t.task_id = ? OR t.workspace_task_id = ?)");
      args.push(params.taskId, params.taskId);
    }
    if (params.attemptId) {
      clauses.push("a.attempt_id = ?");
      args.push(params.attemptId);
    }

    const candidates = this.db
      .prepare(
        `SELECT a.*
         FROM bc_task_attempts a
         JOIN bc_ledger_tasks t ON t.task_id = a.task_id
         WHERE ${clauses.join(" AND ")}`,
      )
      .all(...args) as unknown as TaskAttemptRow[];

    const transitionedTasks: BcLedgerTaskView[] = [];
    const transitionedAttempts: BcTaskAttemptView[] = [];

    return this.runInTransaction(() => {
      for (const att of candidates) {
        if (!att.lease_expires_at || Date.parse(att.lease_expires_at) > nowMs) {
          continue;
        }
        const taskRow = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(att.task_id) as LedgerTaskRow | undefined;
        if (!taskRow) {
          continue;
        }

        const nextEpoch = att.lease_epoch + 1;
        const requiresManualVerification =
          taskRow.has_external_side_effects === 1 &&
          taskRow.supports_remote_query === 0;
        const nextState: BcLedgerTaskState = requiresManualVerification
          ? "verification_required"
          : "failed";
        const notice = requiresManualVerification
          ? `执行租约已超时且连接器不支持远端结果查询，已转入「待核对（verification_required）」并失效旧租约（epoch=${String(att.lease_epoch)} -> ${String(nextEpoch)}）；为防止重复副作用，系统绝不盲目自动重试，请先核对外部结果后执行 reconcile。`
          : `只读任务执行租约已超时（epoch=${String(att.lease_epoch)}），已失效旧租约。`;

        this.db
          .prepare(
            `UPDATE bc_task_attempts
             SET state = ?,
                 lease_epoch = ?,
                 runner_connectivity = 'lease_expired',
                 error_message = ?,
                 ended_at = ?,
                 updated_at = ?
             WHERE attempt_id = ?`,
          )
          .run(nextState, nextEpoch, notice, nowIso, nowIso, att.attempt_id);

        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = ?,
                 runner_connectivity = 'lease_expired',
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(nextState, notice, nowIso, taskRow.task_id);

        if (att.runner_job_id) {
          this.host.revokeTaskGrantsForJob(att.runner_job_id);
        }

        const updatedAtt = this.db
          .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
          .get(att.attempt_id) as unknown as TaskAttemptRow;
        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        transitionedAttempts.push(this.mapAttemptRow(updatedAtt));
        transitionedTasks.push(this.hydrateLedgerTaskRow(updatedTask));
      }

      return Object.freeze({
        transitioned_count: transitionedAttempts.length,
        tasks: Object.freeze(transitionedTasks),
        attempts: Object.freeze(transitionedAttempts),
      });
    });
  }

  /**
   * BC06 Reconcile `verification_required` (`待核对`):
   * Preserves original immutable `resource_domain`, `domain_space_id`,
   * `executor_actor_id`, `target_device_id`, `billing_mode`, `billing_account_id`,
   * `vendor_cost_visibility`, and cost snapshot across reconcile & retry!
   */
  reconcileVerificationRequiredTask(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly action: BcReconcileAction;
    readonly note?: string;
    readonly externalEvidence?: string;
    readonly nowMs?: number;
  }): {
    readonly task: BcLedgerTaskView;
    readonly new_attempt: BcTaskAttemptView | null;
  } {
    const taskRow = this.db
      .prepare(
        "SELECT * FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
      )
      .get(params.taskId, params.taskId) as LedgerTaskRow | undefined;
    if (!taskRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Ledger task "${params.taskId}" not found.`,
      );
    }
    this.assertCanControlTaskRow(taskRow, params.actorId);

    if (taskRow.state !== "verification_required") {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.VERIFICATION_REQUIRED,
        409,
        `Task "${taskRow.task_id}" is in state "${taskRow.state}"; reconcile is only allowed from "verification_required".`,
        { details: { task_id: taskRow.task_id, state: taskRow.state } },
      );
    }

    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const noteText = [params.note?.trim(), params.externalEvidence?.trim()]
      .filter((s): s is string => Boolean(s && s.length > 0))
      .join(" | ");

    return this.runInTransaction(() => {
      if (params.action === "confirm_succeeded") {
        const summary = noteText
          ? `人工核对确认外部已成功执行（${noteText}）。`
          : "人工核对确认外部已成功执行，任务转为已交付。";
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'delivered',
                 reconcile_action = 'confirm_succeeded',
                 reconciled_by_actor_id = ?,
                 reconciled_at = ?,
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(params.actorId, nowIso, nowIso, summary, nowIso, taskRow.task_id);

        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        return Object.freeze({
          task: this.hydrateLedgerTaskRow(updatedTask),
          new_attempt: null,
        });
      }

      if (params.action === "mark_failed") {
        const summary = noteText
          ? `人工核对确认为执行失败（${noteText}）。`
          : "人工核对确认为执行失败。";
        this.db
          .prepare(
            `UPDATE bc_ledger_tasks
             SET state = 'failed',
                 reconcile_action = 'mark_failed',
                 reconciled_by_actor_id = ?,
                 reconciled_at = ?,
                 last_confirmed_at = ?,
                 status_notice = ?,
                 updated_at = ?
             WHERE task_id = ?`,
          )
          .run(params.actorId, nowIso, nowIso, summary, nowIso, taskRow.task_id);

        const updatedTask = this.db
          .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
          .get(taskRow.task_id) as unknown as LedgerTaskRow;
        return Object.freeze({
          task: this.hydrateLedgerTaskRow(updatedTask),
          new_attempt: null,
        });
      }

      // action === "confirm_not_executed_retry":
      // Re-verify original billing attribution (must still be valid, NEVER silently switch!)
      this.resolveBillingAttribution({
        actorId: taskRow.requested_by_actor_id,
        resourceDomain: taskRow.resource_domain,
        domainSpaceId: taskRow.domain_space_id,
        billingMode: taskRow.billing_mode,
        billingAccountId: taskRow.billing_account_id,
        externalVendorAccountRef: taskRow.external_vendor_account_ref,
        estimatedPlatformFeeCny: taskRow.estimated_platform_fee_cny,
        checkQuota: true,
      });

      const stats = this.db
        .prepare(
          `SELECT COALESCE(MAX(attempt_number), 0) AS max_num,
                  COALESCE(MAX(lease_epoch), 0) AS max_epoch
           FROM bc_task_attempts
           WHERE task_id = ?`,
        )
        .get(taskRow.task_id) as {
        readonly max_num: number;
        readonly max_epoch: number;
      };
      const nextAttemptNumber = stats.max_num + 1;
      const nextLeaseEpoch = stats.max_epoch + 1;
      const newAttemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

      // Strictly clone original attribution & billing snapshot onto the retry Attempt!
      this.db
        .prepare(
          `INSERT INTO bc_task_attempts (
             attempt_id, task_id, attempt_number, parent_attempt_id,
             runner_job_id, external_run_id, resource_domain, domain_space_id,
             executor_actor_id, target_device_id, billing_mode, billing_account_id,
             vendor_cost_visibility, estimated_platform_fee_cny, estimated_total_cost_cny,
             permission_profile, source_project_dir, revision,
             lease_epoch, runner_session_epoch, lease_owner_device_id, lease_expires_at,
             state, stop_confirmed, runner_connectivity, error_message,
             started_at, ended_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, 'queued', 0, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          newAttemptId,
          taskRow.task_id,
          nextAttemptNumber,
          taskRow.active_attempt_id,
          taskRow.resource_domain,
          taskRow.domain_space_id,
          taskRow.executor_actor_id,
          taskRow.target_device_id,
          taskRow.billing_mode,
          taskRow.billing_account_id,
          taskRow.vendor_cost_visibility,
          taskRow.estimated_platform_fee_cny,
          taskRow.estimated_total_cost_cny,
          taskRow.permission_profile,
          taskRow.source_project_dir,
          taskRow.revision,
          nextLeaseEpoch,
          taskRow.target_device_id ? "online" : "not_applicable",
          nowIso,
          nowIso,
        );

      const retrySummary = noteText
        ? `人工核对确认外部未执行（${noteText}），已沿用原域与原付款快照创建新尝试 #${String(nextAttemptNumber)}（lease_epoch=${String(nextLeaseEpoch)}）。`
        : `人工核对确认外部未执行，已沿用原域与原付款快照创建新尝试 #${String(nextAttemptNumber)}（lease_epoch=${String(nextLeaseEpoch)}）。`;

      this.db
        .prepare(
          `UPDATE bc_ledger_tasks
           SET state = 'queued',
               active_attempt_id = ?,
               reconcile_action = 'confirm_not_executed_retry',
               reconciled_by_actor_id = ?,
               reconciled_at = ?,
               last_confirmed_at = ?,
               status_notice = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          newAttemptId,
          params.actorId,
          nowIso,
          nowIso,
          retrySummary,
          nowIso,
          taskRow.task_id,
        );

      const newAttRow = this.db
        .prepare("SELECT * FROM bc_task_attempts WHERE attempt_id = ?")
        .get(newAttemptId) as unknown as TaskAttemptRow;
      const updatedTask = this.db
        .prepare("SELECT * FROM bc_ledger_tasks WHERE task_id = ?")
        .get(taskRow.task_id) as unknown as LedgerTaskRow;

      return Object.freeze({
        task: this.hydrateLedgerTaskRow(updatedTask),
        new_attempt: this.mapAttemptRow(newAttRow),
      });
    });
  }

  // ─── Idempotent Usage Ledger (`bc_idempotent_usage_records`) ──────────────

  private mapUsageRow(row: UsageLedgerRow): BcUsageLedgerRecordView {
    return Object.freeze({
      usage_id: row.usage_id,
      idempotency_key: row.idempotency_key,
      actor_id: row.actor_id,
      task_id: row.task_id,
      attempt_id: row.attempt_id,
      resource_domain: row.resource_domain,
      domain_space_id: row.domain_space_id,
      billing_mode: row.billing_mode,
      billing_account_id: row.billing_account_id,
      vendor_cost_visibility: row.vendor_cost_visibility,
      metric_name: row.metric_name,
      quantity: row.quantity,
      unit: row.unit,
      estimated_platform_fee_cny: row.estimated_platform_fee_cny,
      estimated_total_cost_cny: row.estimated_total_cost_cny,
      total_cost_known: row.billing_mode !== "external_unobserved",
      cost_disclosure_zh: buildCostDisclosureText({
        billingMode: row.billing_mode,
        estimatedPlatformFeeCny: row.estimated_platform_fee_cny,
        billingAccountId: row.billing_account_id,
        externalVendorAccountRef: row.external_vendor_account_ref,
      }),
      external_vendor_account_ref: row.external_vendor_account_ref,
      intent_fingerprint: row.intent_fingerprint,
      created_at: row.created_at,
    });
  }

  async recordIdempotentUsage(params: {
    readonly actorId: string;
    readonly idempotencyKey: string;
    readonly method?: string;
    readonly path?: string;
    readonly taskId?: string | null;
    readonly attemptId?: string | null;
    readonly resourceDomain: BcResourceDomain;
    readonly domainSpaceId?: string;
    readonly billingMode: BcBillingMode;
    readonly billingAccountId?: string | null;
    readonly externalVendorAccountRef?: string | null;
    readonly metricName: string;
    readonly quantity: number;
    readonly unit: string;
    readonly estimatedPlatformFeeCny?: number | null;
    readonly nowMs?: number;
  }): Promise<BcIdempotentResult<{ readonly usage: BcUsageLedgerRecordView }>> {
    const metricName = params.metricName.trim();
    const unit = params.unit.trim();
    if (metricName.length === 0 || unit.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Usage record requires non-empty "metric_name" and "unit".',
      );
    }
    const quantityMicro = toBillingMicroUnits(
      params.quantity,
      "quantity",
      MAX_SINGLE_BILLING_UNITS,
    );
    const normalizedQuantity = fromBillingMicroUnits(quantityMicro);

    const domainSpaceId =
      params.domainSpaceId?.trim() ||
      (params.resourceDomain === "personal"
        ? `personal:${params.actorId}`
        : "team:unassigned");

    const method = params.method ?? "POST";
    const routePath = params.path ?? "/v1/platform/ledger/usage";
    const businessParams = {
      task_id: params.taskId ?? null,
      attempt_id: params.attemptId ?? null,
      resource_domain: params.resourceDomain,
      domain_space_id: domainSpaceId,
      billing_mode: params.billingMode,
      billing_account_id: params.billingAccountId ?? null,
      external_vendor_account_ref: params.externalVendorAccountRef ?? null,
      metric_name: metricName,
      quantity: params.quantity,
      unit,
      estimated_platform_fee_cny: params.estimatedPlatformFeeCny ?? null,
    };

    return this.executeIdempotent({
      actorId: params.actorId,
      routeKey: "POST:/v1/platform/ledger/usage",
      method,
      path: routePath,
      idempotencyKey: params.idempotencyKey,
      businessParams,
      ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
      handler: () => {
        // Validate billing attribution (allow recording usage facts even if recording finishes at quota edge)
        const billing = this.resolveBillingAttribution({
          actorId: params.actorId,
          resourceDomain: params.resourceDomain,
          domainSpaceId,
          billingMode: params.billingMode,
          billingAccountId: params.billingAccountId ?? null,
          externalVendorAccountRef: params.externalVendorAccountRef ?? null,
          estimatedPlatformFeeCny: params.estimatedPlatformFeeCny ?? null,
          checkQuota: false,
        });

        const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
        const usageId = `usg_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        const fingerprint = computeIntentFingerprint({
          method,
          path: routePath,
          businessParams,
        });

        const usage = this.runInTransaction(() => {
          if (
            billing.billing_mode === "platform_metered" &&
            billing.billing_account_id !== null
          ) {
            const acctRow = this.db
              .prepare(
                "SELECT * FROM bc_billing_accounts WHERE billing_account_id = ?",
              )
              .get(billing.billing_account_id) as BillingAccountRow | undefined;
            if (!acctRow) {
              throw new BotCampApiError(
                API_ERROR_CODES.NOT_FOUND,
                404,
                `Billing account "${billing.billing_account_id}" not found.`,
              );
            }
            const currentUsedMicro =
              parseStoredMicroUnits(acctRow.used_micro_text, acctRow.used_units) ??
              0n;
            const nextUsedMicro = currentUsedMicro + quantityMicro;
            if (nextUsedMicro > MAX_CUMULATIVE_BILLING_MICRO) {
              throw new BotCampApiError(
                API_ERROR_CODES.VALIDATION_FAILED,
                400,
                `Billing account "${billing.billing_account_id}" cumulative usage would exceed maximum safe limit (${String(MAX_CUMULATIVE_BILLING_UNITS)} units).`,
              );
            }
            const quotaLimitMicro =
              acctRow.quota_limit_micro_text != null ||
              acctRow.quota_limit_units !== null
                ? parseStoredMicroUnits(
                    acctRow.quota_limit_micro_text,
                    acctRow.quota_limit_units,
                  )
                : null;
            const nextStatus: BcBillingAccountStatus =
              acctRow.status !== "suspended" &&
              quotaLimitMicro !== null &&
              nextUsedMicro >= quotaLimitMicro
                ? "quota_exhausted"
                : acctRow.status;

            this.db
              .prepare(
                `UPDATE bc_billing_accounts
                 SET used_units = ?,
                     used_micro_text = ?,
                     status = ?,
                     updated_at = ?
                 WHERE billing_account_id = ?`,
              )
              .run(
                fromBillingMicroUnits(nextUsedMicro),
                nextUsedMicro.toString(),
                nextStatus,
                nowIso,
                billing.billing_account_id,
              );
          }

          this.db
            .prepare(
              `INSERT INTO bc_idempotent_usage_records (
                 usage_id, idempotency_key, actor_id, task_id, attempt_id,
                 resource_domain, domain_space_id, billing_mode, billing_account_id,
                 vendor_cost_visibility, metric_name, quantity, unit,
                 estimated_platform_fee_cny, estimated_total_cost_cny,
                 external_vendor_account_ref, intent_fingerprint, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              usageId,
              params.idempotencyKey.trim(),
              params.actorId,
              params.taskId ?? null,
              params.attemptId ?? null,
              params.resourceDomain,
              domainSpaceId,
              billing.billing_mode,
              billing.billing_account_id,
              billing.vendor_cost_visibility,
              metricName,
              normalizedQuantity,
              unit,
              billing.estimated_platform_fee_cny,
              billing.estimated_total_cost_cny,
              billing.external_vendor_account_ref,
              fingerprint,
              nowIso,
            );

          const row = this.db
            .prepare(
              "SELECT * FROM bc_idempotent_usage_records WHERE usage_id = ?",
            )
            .get(usageId) as unknown as UsageLedgerRow;
          return this.mapUsageRow(row);
        });

        return {
          status: 201,
          body: Object.freeze({ usage }),
          resourceId: usage.usage_id,
        };
      },
    });
  }

  listUsageRecordsForActor(
    actorId: string,
    filters?: { readonly taskId?: string; readonly billingAccountId?: string },
  ): readonly BcUsageLedgerRecordView[] {
    const clauses: string[] = ["actor_id = ?"];
    const args: SQLInputValue[] = [actorId];
    if (filters?.taskId) {
      clauses.push("task_id = ?");
      args.push(filters.taskId);
    }
    if (filters?.billingAccountId) {
      clauses.push("billing_account_id = ?");
      args.push(filters.billingAccountId);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_idempotent_usage_records
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at DESC`,
      )
      .all(...args) as unknown as UsageLedgerRow[];
    return Object.freeze(rows.map((r) => this.mapUsageRow(r)));
  }

  countLedgerTasksByTitleOrActor(actorId: string): number {
    return (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bc_ledger_tasks WHERE requested_by_actor_id = ?",
        )
        .get(actorId) as { readonly cnt: number }
    ).cnt;
  }

  countAttemptsForTask(taskId: string): number {
    return (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bc_task_attempts WHERE task_id = ?",
        )
        .get(taskId) as { readonly cnt: number }
    ).cnt;
  }

  syncLedgerTaskFromWorkspaceTask(params: {
    readonly workspaceTaskId: string;
    readonly workspaceStatus:
      | "queued"
      | "running"
      | "waiting_approval"
      | "stop_requested"
      | "delivered"
      | "accepted"
      | "failed"
      | "stopped"
      | "verification_required";
    readonly revision?: number;
    readonly summary?: string;
    readonly updatedAt?: string;
  }): void {
    const ledgerRow = this.db
      .prepare(
        `SELECT task_id, active_attempt_id, revision
         FROM bc_ledger_tasks
         WHERE task_id = ? OR workspace_task_id = ?
         LIMIT 1`,
      )
      .get(params.workspaceTaskId, params.workspaceTaskId) as
      | {
          readonly task_id: string;
          readonly active_attempt_id: string | null;
          readonly revision: number;
        }
      | undefined;
    if (!ledgerRow) {
      return;
    }

    const mappedState: BcLedgerTaskState =
      params.workspaceStatus === "waiting_approval"
        ? "awaiting_decision"
        : params.workspaceStatus === "accepted"
          ? "delivered"
          : params.workspaceStatus === "stopped"
            ? "stop_confirmed"
            : params.workspaceStatus;
    const stopConfirmed = mappedState === "stop_confirmed" ? 1 : 0;
    const nowIso = params.updatedAt ?? new Date().toISOString();
    const nextRevision =
      typeof params.revision === "number" && params.revision >= 1
        ? params.revision
        : ledgerRow.revision;
    const statusNotice = (params.summary ?? "").slice(0, 600);
    const isTerminal =
      mappedState === "delivered" ||
      mappedState === "failed" ||
      mappedState === "stop_confirmed";

    this.db
      .prepare(
        `UPDATE bc_ledger_tasks
         SET state = ?,
             revision = ?,
             stop_confirmed = ?,
             status_notice = CASE WHEN ? != '' THEN ? ELSE status_notice END,
             last_confirmed_at = CASE WHEN ? = 1 THEN ? ELSE last_confirmed_at END,
             updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        mappedState,
        nextRevision,
        stopConfirmed,
        statusNotice,
        statusNotice,
        isTerminal ? 1 : 0,
        nowIso,
        nowIso,
        ledgerRow.task_id,
      );

    if (ledgerRow.active_attempt_id) {
      this.db
        .prepare(
          `UPDATE bc_task_attempts
           SET state = ?,
               revision = ?,
               stop_confirmed = ?,
               ended_at = CASE WHEN ? = 1 THEN COALESCE(ended_at, ?) ELSE ended_at END,
               updated_at = ?
           WHERE attempt_id = ?`,
        )
        .run(
          mappedState,
          nextRevision,
          stopConfirmed,
          isTerminal ? 1 : 0,
          nowIso,
          nowIso,
          ledgerRow.active_attempt_id,
        );
    }
  }

  countUsageRecordsForActor(actorId: string): number {
    return (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM bc_idempotent_usage_records WHERE actor_id = ?",
        )
        .get(actorId) as { readonly cnt: number }
    ).cnt;
  }
}
