import { createHmac, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

export const TELEMETRY_SCHEMA_VERSION = "1.0" as const;

export const TELEMETRY_EVENT_NAMES = [
  "onboarding.step",
  "content.viewed",
  "content.saved",
  "content.reused",
  "task.submitted",
  "task.accepted",
  "task_completed",
  "outcome_confirmed",
  "handoff.created",
  "share.created",
  "share.opened",
  "invite.collaboration_completed",
  "usage.recorded",
] as const;

export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

export const TELEMETRY_ENVIRONMENTS = [
  "test",
  "sandbox",
  "local_dev",
  "self_hosted",
  "saas_prod",
] as const;

export type TelemetryEnvironment = (typeof TELEMETRY_ENVIRONMENTS)[number];

export const REAL_KPI_ENVIRONMENTS: readonly TelemetryEnvironment[] = [
  "self_hosted",
  "saas_prod",
];

export const TELEMETRY_SPACE_DOMAINS = ["personal", "team"] as const;
export type TelemetrySpaceDomain = (typeof TELEMETRY_SPACE_DOMAINS)[number];

export const TELEMETRY_OUTCOMES = [
  "succeeded",
  "failed",
  "canceled",
  "pending",
  "blocked_precondition",
] as const;
export type TelemetryOutcome = (typeof TELEMETRY_OUTCOMES)[number];

export const TELEMETRY_SOURCES = ["client", "server", "runner"] as const;
export type TelemetrySource = (typeof TELEMETRY_SOURCES)[number];

export const TELEMETRY_ACTOR_KINDS = ["human", "bot", "system"] as const;
export type TelemetryActorKind = (typeof TELEMETRY_ACTOR_KINDS)[number];

export const TELEMETRY_BILLING_MODES = [
  "not_applicable",
  "no_platform_charge",
  "external_unobserved",
  "platform_metered",
] as const;
export type TelemetryBillingMode = (typeof TELEMETRY_BILLING_MODES)[number];

export const TELEMETRY_COST_STATUSES = [
  "reconciled",
  "estimated",
  "unknown",
  "external_unobserved",
  "no_platform_charge",
  "not_applicable",
] as const;
export type TelemetryCostStatus = (typeof TELEMETRY_COST_STATUSES)[number];

export const ONBOARDING_STEPS = [
  "setup_started",
  "prerequisite_ready",
  "auth_verified",
  "connection_verified",
  "first_outcome_confirmed",
] as const;
export type OnboardingStepName = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_DROP_OFF_REASONS = [
  "no_account",
  "connect_failed",
  "no_value",
  "other",
] as const;
export type OnboardingDropOffReason =
  (typeof ONBOARDING_DROP_OFF_REASONS)[number];

export const EFFECTIVE_COLLABORATION_ACTIONS = [
  "comment_after_view",
  "task_takeover",
  "template_delivery",
  "artifact_review",
] as const;
export type EffectiveCollaborationAction =
  (typeof EFFECTIVE_COLLABORATION_ACTIONS)[number];

export type TelemetryScalar = string | number | boolean | null;
export type TelemetryProperties = Readonly<Record<string, TelemetryScalar>>;

export interface PrivacyViolationDetail {
  readonly path: string;
  readonly rule: string;
  readonly reason: string;
}

export class TelemetryPrivacyViolationError extends Error {
  readonly code = "TELEMETRY_PRIVACY_VIOLATION" as const;
  readonly httpStatus = 422 as const;
  readonly violations: readonly PrivacyViolationDetail[];

  constructor(violations: readonly PrivacyViolationDetail[]) {
    const summary = violations
      .map((v) => `${v.path} (${v.rule})`)
      .join("; ");
    super(`Telemetry payload rejected by privacy guard: ${summary}`);
    this.name = "TelemetryPrivacyViolationError";
    this.violations = Object.freeze([...violations]);
  }
}

export type TelemetryValidationErrorCode =
  | "TELEMETRY_VALIDATION_FAILED"
  | "BOT_SELF_EVAL_FORBIDDEN"
  | "OUTCOME_CONFIRMATION_UNVERIFIED";

export class TelemetryValidationError extends Error {
  readonly code: TelemetryValidationErrorCode;
  readonly httpStatus = 400 as const;

  constructor(code: TelemetryValidationErrorCode, message: string) {
    super(message);
    this.name = "TelemetryValidationError";
    this.code = code;
  }
}

export const FORBIDDEN_TELEMETRY_KEYS: readonly string[] = [
  "body",
  "message_body",
  "raw_body",
  "content_body",
  "content",
  "raw_content",
  "message_content",
  "text_content",
  "file_content",
  "file_body",
  "file_data",
  "system_prompt",
  "prompt",
  "user_prompt",
  "raw_prompt",
  "prompt_text",
  "chain_of_thought",
  "reasoning_trace",
  "api_key",
  "apikey",
  "password",
  "passwd",
  "passphrase",
  "token",
  "access_token",
  "refresh_token",
  "session_token",
  "id_token",
  "auth_token",
  "bearer_token",
  "grant_token",
  "secret",
  "client_secret",
  "webhook_secret",
  "private_key",
  "signing_key",
  "authorization",
  "cookie",
  "set_cookie",
  "credential",
  "credentials",
  "email",
  "raw_email",
  "phone",
  "phone_number",
  "ip_address",
];

const FORBIDDEN_KEY_SET = new Set<string>(FORBIDDEN_TELEMETRY_KEYS);

const SAFE_NUMERIC_TOKEN_METRIC_KEYS = new Set<string>([
  "token_count",
  "input_tokens",
  "output_tokens",
  "total_tokens",
  "cached_tokens",
]);

const FORBIDDEN_KEY_SUBSTRING_REGEX =
  /(?:^|_)(?:message_?body|raw_?body|file_?content|system_?prompt|user_?prompt|raw_?prompt|task_?prompt|prompt_?text|api_?key|password|passwd|passphrase|secret|private_?key|authorization|cookie|credential|chain_of_thought)(?:$|_)/i;

const FORBIDDEN_TOKEN_KEY_REGEX = /(?:^|_)token(?:$|_)/i;

const FORBIDDEN_VALUE_PATTERNS: readonly {
  readonly rule: string;
  readonly regex: RegExp;
  readonly reason: string;
}[] = [
  {
    rule: "SECRET_PREFIX_SK",
    regex: /(?:^|[^A-Za-z0-9_])sk-[A-Za-z0-9_-]*/i,
    reason: "Matches provider API key prefix (sk-).",
  },
  {
    rule: "SCOPED_GRANT_TOKEN",
    regex: /bc_pgrant_[A-Za-z0-9_-]*/i,
    reason: "Matches BotCamp scoped data-plane grant token (bc_pgrant_).",
  },
  {
    rule: "SESSION_TOKEN",
    regex: /bc_sess_[A-Za-z0-9_-]*/i,
    reason: "Matches BotCamp session token (bc_sess_).",
  },
  {
    rule: "BEARER_CREDENTIAL",
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/i,
    reason: "Matches HTTP Bearer authorization header value.",
  },
  {
    rule: "GITHUB_OR_CLOUD_KEY",
    regex: /\b(?:ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{8,})\b/,
    reason: "Matches third-party credential or access key format.",
  },
  {
    rule: "PEM_PRIVATE_KEY",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    reason: "Matches PEM private key block.",
  },
  {
    rule: "JWT_TOKEN",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    reason: "Matches raw JWT credential format.",
  },
  {
    rule: "RAW_EMAIL_PII",
    regex: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
    reason: "Matches raw email address; use subject_pseudonym_id instead.",
  },
];

const MAX_TELEMETRY_STRING_LENGTH = 256;

const EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);
const ENVIRONMENT_SET = new Set<string>(TELEMETRY_ENVIRONMENTS);
const SPACE_DOMAIN_SET = new Set<string>(TELEMETRY_SPACE_DOMAINS);
const OUTCOME_SET = new Set<string>(TELEMETRY_OUTCOMES);
const SOURCE_SET = new Set<string>(TELEMETRY_SOURCES);
const ACTOR_KIND_SET = new Set<string>(TELEMETRY_ACTOR_KINDS);
const BILLING_MODE_SET = new Set<string>(TELEMETRY_BILLING_MODES);
const COST_STATUS_SET = new Set<string>(TELEMETRY_COST_STATUSES);
const EFFECTIVE_COLLAB_ACTION_SET = new Set<string>(
  EFFECTIVE_COLLABORATION_ACTIONS,
);

const DEFAULT_PSEUDONYM_SALT = "botcamp-bc02-telemetry-default-salt-v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TASK_COMPLETION_WINDOW_MS = DAY_MS;
const DEFAULT_CONTENT_REUSE_MIN_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_INVITE_COLLAB_WINDOW_MS = 7 * DAY_MS;
const DEFAULT_MAX_ARRIVAL_LAG_MS = 5 * 60 * 1000;
const DEFAULT_MAX_CLOCK_SKEW_MS = 1_000;

function normalizeKeyForPrivacyCheck(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function inspectStringValueForSecrets(
  value: string,
  fieldPath: string,
  violations: PrivacyViolationDetail[],
  enforceLengthLimit: boolean,
): void {
  for (const pattern of FORBIDDEN_VALUE_PATTERNS) {
    if (pattern.regex.test(value)) {
      violations.push({
        path: fieldPath,
        rule: pattern.rule,
        reason: pattern.reason,
      });
    }
  }
  if (enforceLengthLimit && value.length > MAX_TELEMETRY_STRING_LENGTH) {
    violations.push({
      path: fieldPath,
      rule: "MAX_STRING_LENGTH_EXCEEDED",
      reason: `String exceeds ${String(MAX_TELEMETRY_STRING_LENGTH)} chars; carry reference IDs instead of inline text or file payloads.`,
    });
  }
}

function inspectUnknownForPrivacy(
  value: unknown,
  fieldPath: string,
  violations: PrivacyViolationDetail[],
): void {
  if (value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    inspectStringValueForSecrets(value, fieldPath, violations, true);
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      inspectUnknownForPrivacy(value[i], `${fieldPath}[${String(i)}]`, violations);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [rawKey, entryValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const normalized = normalizeKeyForPrivacyCheck(rawKey);
      const childPath = fieldPath ? `${fieldPath}.${rawKey}` : rawKey;

      const isSafeNumericTokenMetric =
        SAFE_NUMERIC_TOKEN_METRIC_KEYS.has(normalized) &&
        typeof entryValue === "number";

      if (
        !isSafeNumericTokenMetric &&
        (FORBIDDEN_KEY_SET.has(normalized) ||
          FORBIDDEN_KEY_SUBSTRING_REGEX.test(normalized) ||
          FORBIDDEN_TOKEN_KEY_REGEX.test(normalized))
      ) {
        violations.push({
          path: childPath,
          rule: "FORBIDDEN_SENSITIVE_KEY",
          reason: `Key "${rawKey}" is forbidden in telemetry payloads to prevent leaking raw text, prompts, file content, PII, or credentials.`,
        });
      }

      inspectUnknownForPrivacy(entryValue, childPath, violations);
    }
  }
}

/**
 * Recursively inspects any telemetry payload (or envelope fields) for forbidden keys,
 * secret token patterns (`sk-`, `bc_pgrant_`, `bc_sess_`, `Bearer`, JWT, PEM),
 * raw email addresses, and oversized inline content strings.
 * Throws `TelemetryPrivacyViolationError` without echoing any secret values.
 */
export function assertPrivacySafeTelemetryPayload(
  payload: unknown,
  pathPrefix = "properties",
): void {
  const violations: PrivacyViolationDetail[] = [];
  inspectUnknownForPrivacy(payload, pathPrefix, violations);
  if (violations.length > 0) {
    throw new TelemetryPrivacyViolationError(violations);
  }
}

/**
 * Produces a deterministic HMAC-SHA256 pseudonymized actor identifier (`psid_<64 hex>`)
 * so telemetry never persists raw emails, handles, or session credentials.
 */
export function pseudonymizeSubjectId(
  rawSubjectId: string,
  salt = DEFAULT_PSEUDONYM_SALT,
): string {
  const trimmed = rawSubjectId.trim();
  if (trimmed.length === 0) {
    throw new TelemetryValidationError(
      "TELEMETRY_VALIDATION_FAILED",
      "rawSubjectId must be a non-empty string.",
    );
  }
  const digest = createHmac("sha256", salt).update(trimmed).digest("hex");
  return `psid_${digest}`;
}

function parseIsoTimestampMs(value: string, fieldName: string): number {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TelemetryValidationError(
      "TELEMETRY_VALIDATION_FAILED",
      `${fieldName} must be a non-empty ISO-8601 timestamp.`,
    );
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new TelemetryValidationError(
      "TELEMETRY_VALIDATION_FAILED",
      `${fieldName} is not a valid ISO-8601 timestamp: "${value}".`,
    );
  }
  return parsed;
}

function assertNonEmptyField(value: string, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TelemetryValidationError(
      "TELEMETRY_VALIDATION_FAILED",
      `${fieldName} must be a non-empty string.`,
    );
  }
  return value.trim();
}

function assertEnvelopeStringPrivacy(value: string, fieldName: string): void {
  const violations: PrivacyViolationDetail[] = [];
  inspectStringValueForSecrets(value, fieldName, violations, true);
  if (violations.length > 0) {
    throw new TelemetryPrivacyViolationError(violations);
  }
}

function validateFlatProperties(
  properties: Record<string, unknown> | undefined,
): TelemetryProperties {
  if (properties === undefined) {
    return Object.freeze({});
  }
  if (
    properties === null ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  ) {
    throw new TelemetryValidationError(
      "TELEMETRY_VALIDATION_FAILED",
      "properties must be a plain object of flat scalar values.",
    );
  }
  assertPrivacySafeTelemetryPayload(properties, "properties");

  const clean: Record<string, TelemetryScalar> = {};
  for (const [k, v] of Object.entries(properties)) {
    if (
      v !== null &&
      typeof v !== "string" &&
      typeof v !== "number" &&
      typeof v !== "boolean"
    ) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `properties.${k} must be a primitive scalar (string | number | boolean | null).`,
      );
    }
    if (typeof v === "number" && !Number.isFinite(v)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `properties.${k} must be a finite number.`,
      );
    }
    clean[k] = v;
  }
  return Object.freeze(clean);
}

function computePercentileMs(
  sortedAsc: readonly number[],
  percentile: number,
): number | null {
  if (sortedAsc.length === 0) {
    return null;
  }
  const rank = Math.ceil((percentile / 100) * sortedAsc.length) - 1;
  const clampedIndex = Math.max(0, Math.min(sortedAsc.length - 1, rank));
  const value = sortedAsc[clampedIndex];
  return value ?? null;
}

function toUtcDateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function toIsoWeekStartDateKey(epochMs: number): string {
  const d = new Date(epochMs);
  const utcDay = d.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  const monday = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + diffToMonday),
  );
  return monday.toISOString().slice(0, 10);
}

export interface TelemetryLedgerOptions {
  readonly pseudonymSalt?: string | undefined;
  readonly defaultEnvironment?: TelemetryEnvironment | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface RecordTelemetryEventInput {
  readonly event_id?: string | undefined;
  readonly schema_version?: typeof TELEMETRY_SCHEMA_VERSION | undefined;
  readonly event_name: TelemetryEventName;
  readonly occurred_at: string;
  readonly received_at?: string | undefined;
  readonly environment?: TelemetryEnvironment | undefined;
  readonly is_synthetic: boolean;
  readonly is_internal?: boolean | undefined;
  readonly subject_pseudonym_id: string;
  readonly source_actor_kind?: TelemetryActorKind | undefined;
  readonly space_domain: TelemetrySpaceDomain;
  readonly space_id: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly outcome: TelemetryOutcome;
  readonly source: TelemetrySource;
  readonly logical_dedup_key: string;
  readonly correlation_id?: string | null | undefined;
  readonly cohort_vendor?: string | null | undefined;
  readonly cohort_os?: string | null | undefined;
  readonly cohort_device?: string | null | undefined;
  readonly properties?: Record<string, unknown> | undefined;
}

export interface StoredTelemetryEvent {
  readonly seq: number;
  readonly event_id: string;
  readonly schema_version: typeof TELEMETRY_SCHEMA_VERSION;
  readonly event_name: TelemetryEventName;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly environment: TelemetryEnvironment;
  readonly is_synthetic: boolean;
  readonly is_internal: boolean;
  readonly subject_pseudonym_id: string;
  readonly source_actor_kind: TelemetryActorKind;
  readonly space_domain: TelemetrySpaceDomain;
  readonly space_id: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly outcome: TelemetryOutcome;
  readonly source: TelemetrySource;
  readonly logical_dedup_key: string;
  readonly correlation_id: string | null;
  readonly cohort_vendor: string | null;
  readonly cohort_os: string | null;
  readonly cohort_device: string | null;
  readonly properties: TelemetryProperties;
  readonly duplicate_count: number;
}

export interface RecordTelemetryEventResult {
  readonly inserted: boolean;
  readonly duplicate: boolean;
  readonly event: StoredTelemetryEvent;
}

export interface RecordUsageTelemetryEventInput {
  readonly usage_event_id?: string | undefined;
  readonly schema_version?: typeof TELEMETRY_SCHEMA_VERSION | undefined;
  readonly occurred_at: string;
  readonly received_at?: string | undefined;
  readonly environment?: TelemetryEnvironment | undefined;
  readonly is_synthetic: boolean;
  readonly is_internal?: boolean | undefined;
  readonly subject_pseudonym_id: string;
  readonly space_domain: TelemetrySpaceDomain;
  readonly space_id: string;
  readonly billing_account_id: string | null;
  readonly billing_mode: TelemetryBillingMode;
  readonly resource_kind: string;
  readonly quantity: number | null;
  readonly unit: string;
  readonly cost_status: TelemetryCostStatus;
  readonly reconciliation_ref: string;
  readonly logical_dedup_key: string;
  readonly object_id?: string | undefined;
  readonly correlation_id?: string | null | undefined;
  readonly source?: TelemetrySource | undefined;
  readonly properties?: Record<string, unknown> | undefined;
  readonly emit_envelope_event?: boolean | undefined;
}

export interface StoredUsageTelemetryEvent {
  readonly seq: number;
  readonly usage_event_id: string;
  readonly linked_event_id: string | null;
  readonly schema_version: typeof TELEMETRY_SCHEMA_VERSION;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly environment: TelemetryEnvironment;
  readonly is_synthetic: boolean;
  readonly is_internal: boolean;
  readonly subject_pseudonym_id: string;
  readonly space_domain: TelemetrySpaceDomain;
  readonly space_id: string;
  readonly billing_account_id: string | null;
  readonly billing_mode: TelemetryBillingMode;
  readonly resource_kind: string;
  readonly quantity: number | null;
  readonly unit: string;
  readonly cost_status: TelemetryCostStatus;
  readonly reconciliation_ref: string;
  readonly logical_dedup_key: string;
  readonly properties: TelemetryProperties;
  readonly duplicate_count: number;
}

export interface RecordUsageTelemetryEventResult {
  readonly inserted: boolean;
  readonly duplicate: boolean;
  readonly usage_event: StoredUsageTelemetryEvent;
  readonly telemetry_event: StoredTelemetryEvent | null;
}

export interface ListTelemetryEventsFilter {
  readonly environment?: TelemetryEnvironment | undefined;
  readonly event_name?: TelemetryEventName | undefined;
  readonly subject_pseudonym_id?: string | undefined;
  readonly object_id?: string | undefined;
  readonly correlation_id?: string | undefined;
  readonly include_synthetic?: boolean | undefined;
  readonly include_internal?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface ListUsageEventsFilter {
  readonly environment?: TelemetryEnvironment | undefined;
  readonly billing_account_id?: string | undefined;
  readonly billing_mode?: TelemetryBillingMode | undefined;
  readonly resource_kind?: string | undefined;
  readonly include_synthetic?: boolean | undefined;
  readonly include_internal?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface ActionChainQuery {
  readonly object_id?: string | undefined;
  readonly correlation_id?: string | undefined;
  readonly subject_pseudonym_id?: string | undefined;
}

export interface ActionChainReport {
  readonly total_events: number;
  readonly arrival_order_matched_causal_order: boolean;
  readonly events_causal_order: readonly StoredTelemetryEvent[];
  readonly events_arrival_order: readonly StoredTelemetryEvent[];
  readonly distinct_event_names: readonly TelemetryEventName[];
}

export interface EventIntegrityOptions {
  readonly environment?: TelemetryEnvironment | undefined;
  readonly include_synthetic?: boolean | undefined;
  readonly include_internal?: boolean | undefined;
  readonly max_acceptable_arrival_lag_ms?: number | undefined;
  readonly max_clock_skew_ms?: number | undefined;
}

export interface MissingPrerequisiteIssue {
  readonly event_id: string;
  readonly event_name: TelemetryEventName;
  readonly object_id: string;
  readonly subject_pseudonym_id: string;
  readonly missing_prerequisites: readonly TelemetryEventName[];
  readonly occurred_at: string;
}

export interface OutOfOrderIssue {
  readonly kind: "causal_timestamp_inversion" | "late_arrival_out_of_order";
  readonly object_id: string;
  readonly event_id: string;
  readonly event_name: TelemetryEventName;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly reference_event_id: string;
  readonly reference_event_name: TelemetryEventName;
  readonly reference_occurred_at: string;
  readonly reference_received_at: string;
}

export interface ArrivalTimingIssue {
  readonly kind: "late_arrival" | "future_clock_skew";
  readonly event_id: string;
  readonly event_name: TelemetryEventName;
  readonly object_id: string;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly lag_ms: number;
}

export interface ClientServerEventDivergence {
  readonly event_name: TelemetryEventName;
  readonly client_count: number;
  readonly server_count: number;
  readonly runner_count: number;
  readonly delta_client_minus_server: number;
  readonly client_only_object_ids: readonly string[];
  readonly server_only_object_ids: readonly string[];
  readonly diverged: boolean;
}

export interface TaskSubmissionReconciliation {
  readonly client_submitted_task_count: number;
  readonly server_accepted_task_count: number;
  readonly submitted_without_server_accept: readonly string[];
  readonly accepted_without_client_submit: readonly string[];
  readonly diverged: boolean;
}

export interface EventIntegrityReport {
  readonly healthy: boolean;
  readonly inspected_event_count: number;
  readonly total_duplicate_deliveries_suppressed: number;
  readonly missing_prerequisites: readonly MissingPrerequisiteIssue[];
  readonly out_of_order_events: readonly OutOfOrderIssue[];
  readonly arrival_timing_issues: readonly ArrivalTimingIssue[];
  readonly client_vs_server_divergence: readonly ClientServerEventDivergence[];
  readonly task_submission_reconciliation: TaskSubmissionReconciliation;
}

export interface CoreMetricsCohortFilter {
  readonly space_domain?: TelemetrySpaceDomain | undefined;
  readonly vendor?: string | undefined;
  readonly os?: string | undefined;
  readonly device?: string | undefined;
}

export interface CoreMetricsQuery {
  readonly as_of?: string | undefined;
  readonly window_start?: string | undefined;
  readonly window_end?: string | undefined;
  readonly allowed_environments?: readonly TelemetryEnvironment[] | undefined;
  readonly cohort_filter?: CoreMetricsCohortFilter | undefined;
  readonly task_completion_window_ms?: number | undefined;
  readonly content_reuse_min_delay_ms?: number | undefined;
  readonly invite_collab_window_ms?: number | undefined;
}

export interface OnboardingFunnelStageMetric {
  readonly step: OnboardingStepName;
  readonly users: number;
  readonly conversion_from_start: number | null;
  readonly conversion_from_previous: number | null;
}

export interface OnboardingFunnelMetric {
  readonly denominator_started_users: number;
  readonly stages: readonly OnboardingFunnelStageMetric[];
  readonly drop_off_reasons: {
    readonly no_account: number;
    readonly connect_failed: number;
    readonly no_value: number;
    readonly other: number;
  };
}

export interface TimeToFirstValueMetric {
  readonly cohort_users: number;
  readonly succeeded_users: number;
  readonly incomplete_or_abandoned_users: number;
  readonly explicitly_abandoned_users: number;
  readonly still_incomplete_users: number;
  readonly completion_rate: number | null;
  readonly p50_ms: number | null;
  readonly p95_ms: number | null;
  readonly min_ms: number | null;
  readonly max_ms: number | null;
  readonly sample_size: number;
}

export interface WeeklyDeliveryBucket {
  readonly week_start: string;
  readonly effective_delivery_users: number;
  readonly confirmed_outcomes: number;
}

export interface WeeklyEffectiveDeliveryUsersMetric {
  readonly active_7d_window_start: string;
  readonly active_7d_window_end: string;
  readonly effective_delivery_users: number;
  readonly confirmed_outcomes_count: number;
  readonly task_completed_only_users_excluded: number;
  readonly weekly_buckets: readonly WeeklyDeliveryBucket[];
}

export interface ContentReuseMetric {
  readonly viewed_users: number;
  readonly saved_users_denominator: number;
  readonly reused_users: number;
  readonly non_agent_only_reused_users: number;
  readonly reuse_rate: number | null;
  readonly min_delay_ms_applied: number;
  readonly ignored_immediate_refreshes: number;
  readonly reuse_paths: Readonly<Record<string, number>>;
}

export interface DeliveryCohortBatchMetric {
  readonly cohort_date: string;
  readonly is_mature: boolean;
  readonly accepted_tasks: number;
  readonly succeeded: number;
  readonly confirmed_succeeded: number;
  readonly failed: number;
  readonly canceled: number;
  readonly timed_out: number;
  readonly immature_pending: number;
  readonly delivery_rate: number | null;
  readonly confirmed_delivery_rate: number | null;
}

export interface EndToEndDeliveryRateMetric {
  readonly completion_window_ms: number;
  readonly blocked_precondition_count: number;
  readonly mature_denominator: number;
  readonly succeeded: number;
  readonly confirmed_succeeded: number;
  readonly failed: number;
  readonly canceled: number;
  readonly timed_out: number;
  readonly immature_cohort_count: number;
  readonly delivery_rate: number | null;
  readonly confirmed_delivery_rate: number | null;
  readonly cohorts_by_date: readonly DeliveryCohortBatchMetric[];
}

export interface RepeatValueTrackMetric {
  readonly mature_cohort_users: number;
  readonly immature_cohort_users: number;
  readonly repeat_value_users_d7_d13: number;
  readonly repeat_value_rate: number | null;
}

export interface RepeatValueMetric {
  readonly window_note: string;
  readonly agent: RepeatValueTrackMetric;
  readonly content: RepeatValueTrackMetric;
}

export interface EffectiveInvitedCollaborationMetric {
  readonly collaboration_window_ms: number;
  readonly shares_created: number;
  readonly share_link_opens: number;
  readonly distinct_external_openers: number;
  readonly invite_signups_separate: number;
  readonly effective_collaborations: number;
  readonly shares_with_effective_collaboration: number;
  readonly effective_collaboration_rate: number | null;
  readonly self_action_excluded_count: number;
  readonly actions_breakdown: Readonly<Record<string, number>>;
}

export interface BusinessAndReliabilityMetric {
  readonly gross_revenue_cents: number;
  readonly refunds_cents: number;
  readonly net_revenue_cents: number;
  readonly renewal_revenue_cents: number;
  readonly renewal_count: number;
  readonly reconciled_variable_cost_cents: number;
  readonly free_subsidy_cents: number;
  readonly has_unknown_costs: boolean;
  readonly unknown_cost_event_count: number;
  readonly external_unobserved_event_count: number;
  readonly no_platform_charge_event_count: number;
  readonly not_applicable_event_count: number;
  readonly reconciled_usage_records: number;
  readonly account_contribution_cents: number | null;
  readonly contribution_status: "complete" | "incomplete_unknown_costs";
  readonly excluded_sandbox_or_synthetic_usage_events: number;
  readonly platform_task_acceptance_sli: number | null;
  readonly end_to_end_failure_count: number;
  readonly blocked_precondition_count: number;
  readonly recovered_task_count: number;
}

export interface ExcludedTrafficSummary {
  readonly synthetic_events: number;
  readonly internal_events: number;
  readonly non_kpi_environment_events: number;
  readonly bot_actor_events: number;
  readonly total_excluded_events: number;
}

export interface CohortSegmentSummary {
  readonly segment: string;
  readonly total_events: number;
  readonly confirmed_outcomes: number;
  readonly accepted_tasks: number;
}

export interface CoreMetricsReport {
  readonly schema_version: typeof TELEMETRY_SCHEMA_VERSION;
  readonly computed_at: string;
  readonly allowed_environments: readonly TelemetryEnvironment[];
  readonly included_real_events: number;
  readonly excluded_traffic: ExcludedTrafficSummary;
  readonly onboarding_funnel: OnboardingFunnelMetric;
  readonly time_to_first_value: TimeToFirstValueMetric;
  readonly weekly_effective_delivery_users: WeeklyEffectiveDeliveryUsersMetric;
  readonly content_reuse: ContentReuseMetric;
  readonly end_to_end_delivery_rate: EndToEndDeliveryRateMetric;
  readonly repeat_value: RepeatValueMetric;
  readonly effective_invited_collaboration: EffectiveInvitedCollaborationMetric;
  readonly business_and_reliability: BusinessAndReliabilityMetric;
  readonly cohort_breakdowns: {
    readonly by_space_domain: readonly CohortSegmentSummary[];
    readonly by_vendor: readonly CohortSegmentSummary[];
    readonly by_os: readonly CohortSegmentSummary[];
    readonly by_device: readonly CohortSegmentSummary[];
  };
}

interface RawTelemetryRow {
  readonly seq: number;
  readonly event_id: string;
  readonly schema_version: string;
  readonly event_name: string;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly environment: string;
  readonly is_synthetic: number;
  readonly is_internal: number;
  readonly subject_pseudonym_id: string;
  readonly source_actor_kind: string;
  readonly space_domain: string;
  readonly space_id: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly outcome: string;
  readonly source: string;
  readonly logical_dedup_key: string;
  readonly correlation_id: string | null;
  readonly cohort_vendor: string | null;
  readonly cohort_os: string | null;
  readonly cohort_device: string | null;
  readonly properties_json: string;
  readonly duplicate_count: number;
}

interface RawUsageRow {
  readonly seq: number;
  readonly usage_event_id: string;
  readonly linked_event_id: string | null;
  readonly schema_version: string;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly environment: string;
  readonly is_synthetic: number;
  readonly is_internal: number;
  readonly subject_pseudonym_id: string;
  readonly space_domain: string;
  readonly space_id: string;
  readonly billing_account_id: string | null;
  readonly billing_mode: string;
  readonly resource_kind: string;
  readonly quantity: number | null;
  readonly unit: string;
  readonly cost_status: string;
  readonly reconciliation_ref: string;
  readonly logical_dedup_key: string;
  readonly properties_json: string;
  readonly duplicate_count: number;
}

function hydrateTelemetryRow(row: RawTelemetryRow): StoredTelemetryEvent {
  let parsedProps: Record<string, TelemetryScalar>;
  try {
    parsedProps = JSON.parse(row.properties_json) as Record<
      string,
      TelemetryScalar
    >;
  } catch {
    parsedProps = {};
  }
  return Object.freeze({
    seq: row.seq,
    event_id: row.event_id,
    schema_version: TELEMETRY_SCHEMA_VERSION,
    event_name: row.event_name as TelemetryEventName,
    occurred_at: row.occurred_at,
    received_at: row.received_at,
    environment: row.environment as TelemetryEnvironment,
    is_synthetic: row.is_synthetic === 1,
    is_internal: row.is_internal === 1,
    subject_pseudonym_id: row.subject_pseudonym_id,
    source_actor_kind: row.source_actor_kind as TelemetryActorKind,
    space_domain: row.space_domain as TelemetrySpaceDomain,
    space_id: row.space_id,
    object_type: row.object_type,
    object_id: row.object_id,
    outcome: row.outcome as TelemetryOutcome,
    source: row.source as TelemetrySource,
    logical_dedup_key: row.logical_dedup_key,
    correlation_id: row.correlation_id,
    cohort_vendor: row.cohort_vendor,
    cohort_os: row.cohort_os,
    cohort_device: row.cohort_device,
    properties: Object.freeze(parsedProps),
    duplicate_count: row.duplicate_count,
  });
}

function hydrateUsageRow(row: RawUsageRow): StoredUsageTelemetryEvent {
  let parsedProps: Record<string, TelemetryScalar>;
  try {
    parsedProps = JSON.parse(row.properties_json) as Record<
      string,
      TelemetryScalar
    >;
  } catch {
    parsedProps = {};
  }
  return Object.freeze({
    seq: row.seq,
    usage_event_id: row.usage_event_id,
    linked_event_id: row.linked_event_id,
    schema_version: TELEMETRY_SCHEMA_VERSION,
    occurred_at: row.occurred_at,
    received_at: row.received_at,
    environment: row.environment as TelemetryEnvironment,
    is_synthetic: row.is_synthetic === 1,
    is_internal: row.is_internal === 1,
    subject_pseudonym_id: row.subject_pseudonym_id,
    space_domain: row.space_domain as TelemetrySpaceDomain,
    space_id: row.space_id,
    billing_account_id: row.billing_account_id,
    billing_mode: row.billing_mode as TelemetryBillingMode,
    resource_kind: row.resource_kind,
    quantity: row.quantity,
    unit: row.unit,
    cost_status: row.cost_status as TelemetryCostStatus,
    reconciliation_ref: row.reconciliation_ref,
    logical_dedup_key: row.logical_dedup_key,
    properties: Object.freeze(parsedProps),
    duplicate_count: row.duplicate_count,
  });
}

/**
 * BC02 Metrics Contract & Event Telemetry Ledger.
 * Attaches idempotently to a `node:sqlite` `DatabaseSync` instance and enforces:
 * - Strict privacy & secret blocking before any SQLite persistence
 * - Logical action deduplication via `UNIQUE(subject_pseudonym_id, event_name, logical_dedup_key)`
 * - Strict separation between `task_completed` and `outcome_confirmed` (no bot self-eval)
 * - Out-of-order arrival handling, sequence gap inspection, and client/server reconciliation
 * - Exact §7.2 KPI calculation with synthetic/internal/test traffic isolation
 */
export class BotCampTelemetryLedger {
  private readonly db: DatabaseSync;
  private readonly pseudonymSalt: string;
  private readonly defaultEnvironment: TelemetryEnvironment;
  private readonly nowFn: () => Date;

  constructor(db: DatabaseSync, options: TelemetryLedgerOptions = {}) {
    this.db = db;
    this.pseudonymSalt = options.pseudonymSalt ?? DEFAULT_PSEUDONYM_SALT;
    this.defaultEnvironment = options.defaultEnvironment ?? "local_dev";
    this.nowFn = options.now ?? (() => new Date());
    this.ensureSchema();
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bc_telemetry_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        schema_version TEXT NOT NULL,
        event_name TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        environment TEXT NOT NULL,
        is_synthetic INTEGER NOT NULL DEFAULT 0,
        is_internal INTEGER NOT NULL DEFAULT 0,
        subject_pseudonym_id TEXT NOT NULL,
        source_actor_kind TEXT NOT NULL DEFAULT 'human',
        space_domain TEXT NOT NULL,
        space_id TEXT NOT NULL,
        object_type TEXT NOT NULL,
        object_id TEXT NOT NULL,
        outcome TEXT NOT NULL,
        source TEXT NOT NULL,
        logical_dedup_key TEXT NOT NULL,
        correlation_id TEXT,
        cohort_vendor TEXT,
        cohort_os TEXT,
        cohort_device TEXT,
        properties_json TEXT NOT NULL DEFAULT '{}',
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(subject_pseudonym_id, event_name, logical_dedup_key)
      );

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_env_synth
        ON bc_telemetry_events(environment, is_synthetic, is_internal);

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_event_time
        ON bc_telemetry_events(event_name, occurred_at);

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_object
        ON bc_telemetry_events(object_type, object_id, occurred_at);

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_subject_time
        ON bc_telemetry_events(subject_pseudonym_id, occurred_at);

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_correlation
        ON bc_telemetry_events(correlation_id);

      CREATE INDEX IF NOT EXISTS idx_bc_telemetry_space
        ON bc_telemetry_events(space_domain, space_id);

      CREATE TABLE IF NOT EXISTS bc_usage_telemetry_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        usage_event_id TEXT NOT NULL UNIQUE,
        linked_event_id TEXT,
        schema_version TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        environment TEXT NOT NULL,
        is_synthetic INTEGER NOT NULL DEFAULT 0,
        is_internal INTEGER NOT NULL DEFAULT 0,
        subject_pseudonym_id TEXT NOT NULL,
        space_domain TEXT NOT NULL,
        space_id TEXT NOT NULL,
        billing_account_id TEXT,
        billing_mode TEXT NOT NULL,
        resource_kind TEXT NOT NULL,
        quantity REAL,
        unit TEXT NOT NULL,
        cost_status TEXT NOT NULL,
        reconciliation_ref TEXT NOT NULL,
        logical_dedup_key TEXT NOT NULL,
        properties_json TEXT NOT NULL DEFAULT '{}',
        duplicate_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(subject_pseudonym_id, resource_kind, logical_dedup_key)
      );

      CREATE INDEX IF NOT EXISTS idx_bc_usage_env_synth
        ON bc_usage_telemetry_events(environment, is_synthetic, is_internal);

      CREATE INDEX IF NOT EXISTS idx_bc_usage_billing
        ON bc_usage_telemetry_events(billing_account_id, billing_mode, occurred_at);

      CREATE INDEX IF NOT EXISTS idx_bc_usage_resource
        ON bc_usage_telemetry_events(resource_kind, cost_status);
    `);
  }

  pseudonymizeSubject(rawSubjectId: string): string {
    return pseudonymizeSubjectId(rawSubjectId, this.pseudonymSalt);
  }

  recordEvent(input: RecordTelemetryEventInput): RecordTelemetryEventResult {
    const schemaVersion = input.schema_version ?? TELEMETRY_SCHEMA_VERSION;
    if (schemaVersion !== TELEMETRY_SCHEMA_VERSION) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported schema_version: expected "${TELEMETRY_SCHEMA_VERSION}".`,
      );
    }

    if (!EVENT_NAME_SET.has(input.event_name)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported event_name: "${String(input.event_name)}".`,
      );
    }

    const environment = input.environment ?? this.defaultEnvironment;
    if (!ENVIRONMENT_SET.has(environment)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported environment: "${String(environment)}".`,
      );
    }

    if (!SPACE_DOMAIN_SET.has(input.space_domain)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported space_domain: "${String(input.space_domain)}".`,
      );
    }

    if (!OUTCOME_SET.has(input.outcome)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported outcome: "${String(input.outcome)}".`,
      );
    }

    if (!SOURCE_SET.has(input.source)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported source: "${String(input.source)}".`,
      );
    }

    const sourceActorKind: TelemetryActorKind =
      input.source_actor_kind ?? "human";
    if (!ACTOR_KIND_SET.has(sourceActorKind)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported source_actor_kind: "${String(sourceActorKind)}".`,
      );
    }

    if (typeof input.is_synthetic !== "boolean") {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        "is_synthetic must be an explicit boolean.",
      );
    }

    const eventId =
      input.event_id !== undefined
        ? assertNonEmptyField(input.event_id, "event_id")
        : `tevt_${randomUUID()}`;
    const subjectPseudonymId = assertNonEmptyField(
      input.subject_pseudonym_id,
      "subject_pseudonym_id",
    );
    const spaceId = assertNonEmptyField(input.space_id, "space_id");
    const objectType = assertNonEmptyField(input.object_type, "object_type");
    const objectId = assertNonEmptyField(input.object_id, "object_id");
    const logicalDedupKey = assertNonEmptyField(
      input.logical_dedup_key,
      "logical_dedup_key",
    );
    const occurredAtMs = parseIsoTimestampMs(input.occurred_at, "occurred_at");
    const receivedAtRaw = input.received_at ?? this.nowFn().toISOString();
    const receivedAtMs = parseIsoTimestampMs(receivedAtRaw, "received_at");

    // Envelope privacy & secret check
    assertEnvelopeStringPrivacy(eventId, "event_id");
    assertEnvelopeStringPrivacy(subjectPseudonymId, "subject_pseudonym_id");
    assertEnvelopeStringPrivacy(spaceId, "space_id");
    assertEnvelopeStringPrivacy(objectType, "object_type");
    assertEnvelopeStringPrivacy(objectId, "object_id");
    assertEnvelopeStringPrivacy(logicalDedupKey, "logical_dedup_key");
    if (input.correlation_id !== undefined && input.correlation_id !== null) {
      assertEnvelopeStringPrivacy(input.correlation_id, "correlation_id");
    }

    const cleanProps = validateFlatProperties(input.properties);

    // Strict separation of task_completed vs outcome_confirmed (§7.1)
    if (input.event_name === "outcome_confirmed") {
      if (
        sourceActorKind === "bot" ||
        cleanProps["confirmation_method"] === "bot_self_eval" ||
        cleanProps["confirmed_by"] === "bot"
      ) {
        throw new TelemetryValidationError(
          "BOT_SELF_EVAL_FORBIDDEN",
          "Bot self-evaluation is forbidden from emitting outcome_confirmed; use task_completed for execution completion.",
        );
      }
      if (cleanProps["confirmation_method"] === "artifact_opened_only") {
        throw new TelemetryValidationError(
          "OUTCOME_CONFIRMATION_UNVERIFIED",
          "Opening an artifact is a view signal and does not qualify as outcome_confirmed.",
        );
      }
      if (sourceActorKind === "system") {
        const method = cleanProps["confirmation_method"];
        const specId = cleanProps["objective_check_spec_id"];
        if (
          method !== "objective_check" ||
          typeof specId !== "string" ||
          specId.trim().length === 0
        ) {
          throw new TelemetryValidationError(
            "OUTCOME_CONFIRMATION_UNVERIFIED",
            "System-emitted outcome_confirmed requires confirmation_method=\"objective_check\" and a pre-declared non-empty objective_check_spec_id.",
          );
        }
      }
    }

    const isInternal = input.is_internal === true ? 1 : 0;
    const isSynthetic = input.is_synthetic ? 1 : 0;
    const occurredAtIso = new Date(occurredAtMs).toISOString();
    const receivedAtIso = new Date(receivedAtMs).toISOString();
    const propsJson = JSON.stringify(cleanProps);

    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO bc_telemetry_events (
        event_id,
        schema_version,
        event_name,
        occurred_at,
        received_at,
        environment,
        is_synthetic,
        is_internal,
        subject_pseudonym_id,
        source_actor_kind,
        space_domain,
        space_id,
        object_type,
        object_id,
        outcome,
        source,
        logical_dedup_key,
        correlation_id,
        cohort_vendor,
        cohort_os,
        cohort_device,
        properties_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const runResult = insertStmt.run(
      eventId,
      schemaVersion,
      input.event_name,
      occurredAtIso,
      receivedAtIso,
      environment,
      isSynthetic,
      isInternal,
      subjectPseudonymId,
      sourceActorKind,
      input.space_domain,
      spaceId,
      objectType,
      objectId,
      input.outcome,
      input.source,
      logicalDedupKey,
      input.correlation_id ?? null,
      input.cohort_vendor ?? null,
      input.cohort_os ?? null,
      input.cohort_device ?? null,
      propsJson,
    );

    if (Number(runResult.changes) === 0) {
      // Deduplicated by either event_id or (subject_pseudonym_id, event_name, logical_dedup_key)
      const existingRow = this.db
        .prepare(
          `
          SELECT * FROM bc_telemetry_events
          WHERE event_id = ?
             OR (subject_pseudonym_id = ? AND event_name = ? AND logical_dedup_key = ?)
          LIMIT 1
        `,
        )
        .get(
          eventId,
          subjectPseudonymId,
          input.event_name,
          logicalDedupKey,
        ) as unknown as RawTelemetryRow | undefined;

      if (!existingRow) {
        throw new TelemetryValidationError(
          "TELEMETRY_VALIDATION_FAILED",
          "Failed to resolve existing deduplicated telemetry event.",
        );
      }

      this.db
        .prepare(
          `UPDATE bc_telemetry_events SET duplicate_count = duplicate_count + 1 WHERE seq = ?`,
        )
        .run(existingRow.seq);

      const updatedRow = this.db
        .prepare(`SELECT * FROM bc_telemetry_events WHERE seq = ?`)
        .get(existingRow.seq) as unknown as RawTelemetryRow;

      return Object.freeze({
        inserted: false,
        duplicate: true,
        event: hydrateTelemetryRow(updatedRow),
      });
    }

    const insertedRow = this.db
      .prepare(`SELECT * FROM bc_telemetry_events WHERE event_id = ?`)
      .get(eventId) as unknown as RawTelemetryRow;

    return Object.freeze({
      inserted: true,
      duplicate: false,
      event: hydrateTelemetryRow(insertedRow),
    });
  }

  recordUsageEvent(
    input: RecordUsageTelemetryEventInput,
  ): RecordUsageTelemetryEventResult {
    const schemaVersion = input.schema_version ?? TELEMETRY_SCHEMA_VERSION;
    if (schemaVersion !== TELEMETRY_SCHEMA_VERSION) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported schema_version: expected "${TELEMETRY_SCHEMA_VERSION}".`,
      );
    }

    const environment = input.environment ?? this.defaultEnvironment;
    if (!ENVIRONMENT_SET.has(environment)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported environment: "${String(environment)}".`,
      );
    }
    if (!SPACE_DOMAIN_SET.has(input.space_domain)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported space_domain: "${String(input.space_domain)}".`,
      );
    }
    if (!BILLING_MODE_SET.has(input.billing_mode)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported billing_mode: "${String(input.billing_mode)}".`,
      );
    }
    if (!COST_STATUS_SET.has(input.cost_status)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        `Unsupported cost_status: "${String(input.cost_status)}".`,
      );
    }
    if (typeof input.is_synthetic !== "boolean") {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        "is_synthetic must be an explicit boolean.",
      );
    }
    if (
      input.billing_mode === "platform_metered" &&
      (input.billing_account_id === null ||
        input.billing_account_id.trim().length === 0)
    ) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        "billing_account_id is required when billing_mode is platform_metered.",
      );
    }
    if (input.quantity !== null && !Number.isFinite(input.quantity)) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        "quantity must be a finite number or null (for unknown/unobserved).",
      );
    }

    const usageEventId =
      input.usage_event_id !== undefined
        ? assertNonEmptyField(input.usage_event_id, "usage_event_id")
        : `uevt_${randomUUID()}`;
    const subjectPseudonymId = assertNonEmptyField(
      input.subject_pseudonym_id,
      "subject_pseudonym_id",
    );
    const spaceId = assertNonEmptyField(input.space_id, "space_id");
    const resourceKind = assertNonEmptyField(
      input.resource_kind,
      "resource_kind",
    );
    const unit = assertNonEmptyField(input.unit, "unit");
    const reconciliationRef = assertNonEmptyField(
      input.reconciliation_ref,
      "reconciliation_ref",
    );
    const logicalDedupKey = assertNonEmptyField(
      input.logical_dedup_key,
      "logical_dedup_key",
    );
    const occurredAtMs = parseIsoTimestampMs(input.occurred_at, "occurred_at");
    const receivedAtRaw = input.received_at ?? this.nowFn().toISOString();
    const receivedAtMs = parseIsoTimestampMs(receivedAtRaw, "received_at");

    assertEnvelopeStringPrivacy(usageEventId, "usage_event_id");
    assertEnvelopeStringPrivacy(subjectPseudonymId, "subject_pseudonym_id");
    assertEnvelopeStringPrivacy(spaceId, "space_id");
    assertEnvelopeStringPrivacy(resourceKind, "resource_kind");
    assertEnvelopeStringPrivacy(reconciliationRef, "reconciliation_ref");
    assertEnvelopeStringPrivacy(logicalDedupKey, "logical_dedup_key");
    if (input.billing_account_id !== null) {
      assertEnvelopeStringPrivacy(
        input.billing_account_id,
        "billing_account_id",
      );
    }

    const cleanProps = validateFlatProperties(input.properties);
    const occurredAtIso = new Date(occurredAtMs).toISOString();
    const receivedAtIso = new Date(receivedAtMs).toISOString();
    const emitEnvelope = input.emit_envelope_event !== false;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      let linkedTelemetry: StoredTelemetryEvent | null = null;
      if (emitEnvelope) {
        const envelopeRes = this.recordEvent({
          event_name: "usage.recorded",
          occurred_at: occurredAtIso,
          received_at: receivedAtIso,
          environment,
          is_synthetic: input.is_synthetic,
          is_internal: input.is_internal === true,
          subject_pseudonym_id: subjectPseudonymId,
          source_actor_kind: "system",
          space_domain: input.space_domain,
          space_id: spaceId,
          object_type: "usage",
          object_id: input.object_id ?? usageEventId,
          outcome: "succeeded",
          source: input.source ?? "server",
          logical_dedup_key: `usage:${resourceKind}:${logicalDedupKey}`,
          correlation_id: input.correlation_id ?? null,
          properties: {
            ...cleanProps,
            billing_mode: input.billing_mode,
            resource_kind: resourceKind,
            cost_status: input.cost_status,
            unit,
            reconciliation_ref: reconciliationRef,
          },
        });
        linkedTelemetry = envelopeRes.event;
      }

      const insertResult = this.db
        .prepare(
          `
          INSERT OR IGNORE INTO bc_usage_telemetry_events (
            usage_event_id,
            linked_event_id,
            schema_version,
            occurred_at,
            received_at,
            environment,
            is_synthetic,
            is_internal,
            subject_pseudonym_id,
            space_domain,
            space_id,
            billing_account_id,
            billing_mode,
            resource_kind,
            quantity,
            unit,
            cost_status,
            reconciliation_ref,
            logical_dedup_key,
            properties_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          usageEventId,
          linkedTelemetry?.event_id ?? null,
          schemaVersion,
          occurredAtIso,
          receivedAtIso,
          environment,
          input.is_synthetic ? 1 : 0,
          input.is_internal === true ? 1 : 0,
          subjectPseudonymId,
          input.space_domain,
          spaceId,
          input.billing_account_id,
          input.billing_mode,
          resourceKind,
          input.quantity,
          unit,
          input.cost_status,
          reconciliationRef,
          logicalDedupKey,
          JSON.stringify(cleanProps),
        );

      if (Number(insertResult.changes) === 0) {
        const existingRow = this.db
          .prepare(
            `
            SELECT * FROM bc_usage_telemetry_events
            WHERE usage_event_id = ?
               OR (subject_pseudonym_id = ? AND resource_kind = ? AND logical_dedup_key = ?)
            LIMIT 1
          `,
          )
          .get(
            usageEventId,
            subjectPseudonymId,
            resourceKind,
            logicalDedupKey,
          ) as unknown as RawUsageRow;

        this.db
          .prepare(
            `UPDATE bc_usage_telemetry_events SET duplicate_count = duplicate_count + 1 WHERE seq = ?`,
          )
          .run(existingRow.seq);

        const refreshed = this.db
          .prepare(`SELECT * FROM bc_usage_telemetry_events WHERE seq = ?`)
          .get(existingRow.seq) as unknown as RawUsageRow;

        this.db.exec("COMMIT");
        return Object.freeze({
          inserted: false,
          duplicate: true,
          usage_event: hydrateUsageRow(refreshed),
          telemetry_event: linkedTelemetry,
        });
      }

      const insertedRow = this.db
        .prepare(
          `SELECT * FROM bc_usage_telemetry_events WHERE usage_event_id = ?`,
        )
        .get(usageEventId) as unknown as RawUsageRow;

      this.db.exec("COMMIT");
      return Object.freeze({
        inserted: true,
        duplicate: false,
        usage_event: hydrateUsageRow(insertedRow),
        telemetry_event: linkedTelemetry,
      });
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getEventById(eventId: string): StoredTelemetryEvent | null {
    const row = this.db
      .prepare(`SELECT * FROM bc_telemetry_events WHERE event_id = ?`)
      .get(eventId) as unknown as RawTelemetryRow | undefined;
    return row ? hydrateTelemetryRow(row) : null;
  }

  listEvents(
    filter: ListTelemetryEventsFilter = {},
  ): readonly StoredTelemetryEvent[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.environment !== undefined) {
      clauses.push("environment = ?");
      params.push(filter.environment);
    }
    if (filter.event_name !== undefined) {
      clauses.push("event_name = ?");
      params.push(filter.event_name);
    }
    if (filter.subject_pseudonym_id !== undefined) {
      clauses.push("subject_pseudonym_id = ?");
      params.push(filter.subject_pseudonym_id);
    }
    if (filter.object_id !== undefined) {
      clauses.push("object_id = ?");
      params.push(filter.object_id);
    }
    if (filter.correlation_id !== undefined) {
      clauses.push("correlation_id = ?");
      params.push(filter.correlation_id);
    }
    if (filter.include_synthetic === false) {
      clauses.push("is_synthetic = 0");
    }
    if (filter.include_internal === false) {
      clauses.push("is_internal = 0");
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql =
      filter.limit !== undefined
        ? `LIMIT ${String(Math.max(1, Math.floor(filter.limit)))}`
        : "";

    const rows = this.db
      .prepare(
        `SELECT * FROM bc_telemetry_events ${whereSql} ORDER BY occurred_at ASC, seq ASC ${limitSql}`,
      )
      .all(...params) as unknown as RawTelemetryRow[];

    return Object.freeze(rows.map(hydrateTelemetryRow));
  }

  listUsageEvents(
    filter: ListUsageEventsFilter = {},
  ): readonly StoredUsageTelemetryEvent[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (filter.environment !== undefined) {
      clauses.push("environment = ?");
      params.push(filter.environment);
    }
    if (filter.billing_account_id !== undefined) {
      clauses.push("billing_account_id = ?");
      params.push(filter.billing_account_id);
    }
    if (filter.billing_mode !== undefined) {
      clauses.push("billing_mode = ?");
      params.push(filter.billing_mode);
    }
    if (filter.resource_kind !== undefined) {
      clauses.push("resource_kind = ?");
      params.push(filter.resource_kind);
    }
    if (filter.include_synthetic === false) {
      clauses.push("is_synthetic = 0");
    }
    if (filter.include_internal === false) {
      clauses.push("is_internal = 0");
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql =
      filter.limit !== undefined
        ? `LIMIT ${String(Math.max(1, Math.floor(filter.limit)))}`
        : "";

    const rows = this.db
      .prepare(
        `SELECT * FROM bc_usage_telemetry_events ${whereSql} ORDER BY occurred_at ASC, seq ASC ${limitSql}`,
      )
      .all(...params) as unknown as RawUsageRow[];

    return Object.freeze(rows.map(hydrateUsageRow));
  }

  reconstructActionChain(query: ActionChainQuery): ActionChainReport {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (query.object_id !== undefined) {
      clauses.push("object_id = ?");
      params.push(query.object_id);
    }
    if (query.correlation_id !== undefined) {
      clauses.push("correlation_id = ?");
      params.push(query.correlation_id);
    }
    if (query.subject_pseudonym_id !== undefined) {
      clauses.push("subject_pseudonym_id = ?");
      params.push(query.subject_pseudonym_id);
    }

    if (clauses.length === 0) {
      throw new TelemetryValidationError(
        "TELEMETRY_VALIDATION_FAILED",
        "reconstructActionChain requires at least one of object_id, correlation_id, or subject_pseudonym_id.",
      );
    }

    const whereSql = `WHERE ${clauses.join(" AND ")}`;
    const arrivalRows = this.db
      .prepare(
        `SELECT * FROM bc_telemetry_events ${whereSql} ORDER BY received_at ASC, seq ASC`,
      )
      .all(...params) as unknown as RawTelemetryRow[];

    const arrivalEvents = arrivalRows.map(hydrateTelemetryRow);
    const causalEvents = [...arrivalEvents].sort((a, b) => {
      const diff = Date.parse(a.occurred_at) - Date.parse(b.occurred_at);
      if (diff !== 0) return diff;
      return a.seq - b.seq;
    });

    let matched = true;
    for (let i = 0; i < arrivalEvents.length; i += 1) {
      if (arrivalEvents[i]?.event_id !== causalEvents[i]?.event_id) {
        matched = false;
        break;
      }
    }

    const distinctNames: TelemetryEventName[] = [];
    const seen = new Set<TelemetryEventName>();
    for (const evt of causalEvents) {
      if (!seen.has(evt.event_name)) {
        seen.add(evt.event_name);
        distinctNames.push(evt.event_name);
      }
    }

    return Object.freeze({
      total_events: causalEvents.length,
      arrival_order_matched_causal_order: matched,
      events_causal_order: Object.freeze(causalEvents),
      events_arrival_order: Object.freeze(arrivalEvents),
      distinct_event_names: Object.freeze(distinctNames),
    });
  }

  inspectEventIntegrity(
    options: EventIntegrityOptions = {},
  ): EventIntegrityReport {
    const maxLagMs =
      options.max_acceptable_arrival_lag_ms ?? DEFAULT_MAX_ARRIVAL_LAG_MS;
    const maxClockSkewMs = options.max_clock_skew_ms ?? DEFAULT_MAX_CLOCK_SKEW_MS;

    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options.environment !== undefined) {
      clauses.push("environment = ?");
      params.push(options.environment);
    }
    if (options.include_synthetic === false) {
      clauses.push("is_synthetic = 0");
    }
    if (options.include_internal === false) {
      clauses.push("is_internal = 0");
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    const rawRows = this.db
      .prepare(
        `SELECT * FROM bc_telemetry_events ${whereSql} ORDER BY seq ASC`,
      )
      .all(...params) as unknown as RawTelemetryRow[];

    const events = rawRows.map(hydrateTelemetryRow);

    let totalDuplicatesSuppressed = 0;
    const missingPrerequisites: MissingPrerequisiteIssue[] = [];
    const outOfOrderEvents: OutOfOrderIssue[] = [];
    const arrivalTimingIssues: ArrivalTimingIssue[] = [];

    // Group events by object_id (in arrival seq order) and track per-subject content events
    const byObjectId = new Map<string, StoredTelemetryEvent[]>();
    const contentSignalsBySubjectObject = new Map<
      string,
      StoredTelemetryEvent[]
    >();

    // Track per event_name client vs server counts & object sets
    const sourceStats = new Map<
      TelemetryEventName,
      {
        clientCount: number;
        serverCount: number;
        runnerCount: number;
        clientObjects: Set<string>;
        serverObjects: Set<string>;
      }
    >();

    const clientSubmittedTasks = new Set<string>();
    const serverAcceptedTasks = new Set<string>();

    for (const evt of events) {
      totalDuplicatesSuppressed += evt.duplicate_count;

      const objList = byObjectId.get(evt.object_id) ?? [];
      objList.push(evt);
      byObjectId.set(evt.object_id, objList);

      if (
        evt.event_name === "content.viewed" ||
        evt.event_name === "content.saved" ||
        evt.event_name === "content.reused"
      ) {
        const key = `${evt.subject_pseudonym_id}::${evt.object_id}`;
        const list = contentSignalsBySubjectObject.get(key) ?? [];
        list.push(evt);
        contentSignalsBySubjectObject.set(key, list);
      }

      const occurredMs = Date.parse(evt.occurred_at);
      const receivedMs = Date.parse(evt.received_at);
      const lagMs = receivedMs - occurredMs;
      if (lagMs > maxLagMs) {
        arrivalTimingIssues.push({
          kind: "late_arrival",
          event_id: evt.event_id,
          event_name: evt.event_name,
          object_id: evt.object_id,
          occurred_at: evt.occurred_at,
          received_at: evt.received_at,
          lag_ms: lagMs,
        });
      } else if (lagMs < -maxClockSkewMs) {
        arrivalTimingIssues.push({
          kind: "future_clock_skew",
          event_id: evt.event_id,
          event_name: evt.event_name,
          object_id: evt.object_id,
          occurred_at: evt.occurred_at,
          received_at: evt.received_at,
          lag_ms: lagMs,
        });
      }

      const stat = sourceStats.get(evt.event_name) ?? {
        clientCount: 0,
        serverCount: 0,
        runnerCount: 0,
        clientObjects: new Set<string>(),
        serverObjects: new Set<string>(),
      };
      if (evt.source === "client") {
        stat.clientCount += 1;
        stat.clientObjects.add(evt.object_id);
      } else if (evt.source === "server") {
        stat.serverCount += 1;
        stat.serverObjects.add(evt.object_id);
      } else {
        stat.runnerCount += 1;
      }
      sourceStats.set(evt.event_name, stat);

      if (evt.event_name === "task.submitted" && evt.source === "client") {
        clientSubmittedTasks.add(evt.object_id);
      }
      if (evt.event_name === "task.accepted" && evt.source === "server") {
        serverAcceptedTasks.add(evt.object_id);
      }
    }

    // 1. Check arrival out-of-order and causal prerequisites per object_id
    const prerequisiteRules: Readonly<
      Partial<Record<TelemetryEventName, readonly TelemetryEventName[]>>
    > = {
      "task.accepted": ["task.submitted"],
      task_completed: ["task.accepted"],
      outcome_confirmed: ["task.submitted", "task.accepted", "task_completed"],
      "share.opened": ["share.created"],
      "invite.collaboration_completed": ["share.created", "share.opened"],
    };

    for (const [objectId, objEvents] of byObjectId.entries()) {
      // Arrival out-of-order check: compare each arrival against max occurred_at seen so far
      let maxOccurredSeenMs = -Infinity;
      let maxOccurredSeenEvt: StoredTelemetryEvent | null = null;
      for (const evt of objEvents) {
        const occMs = Date.parse(evt.occurred_at);
        if (maxOccurredSeenEvt !== null && occMs < maxOccurredSeenMs) {
          outOfOrderEvents.push({
            kind: "late_arrival_out_of_order",
            object_id: objectId,
            event_id: evt.event_id,
            event_name: evt.event_name,
            occurred_at: evt.occurred_at,
            received_at: evt.received_at,
            reference_event_id: maxOccurredSeenEvt.event_id,
            reference_event_name: maxOccurredSeenEvt.event_name,
            reference_occurred_at: maxOccurredSeenEvt.occurred_at,
            reference_received_at: maxOccurredSeenEvt.received_at,
          });
        } else {
          maxOccurredSeenMs = occMs;
          maxOccurredSeenEvt = evt;
        }
      }

      // Build earliest occurrence map per event_name for this object
      const earliestByName = new Map<TelemetryEventName, StoredTelemetryEvent>();
      for (const evt of objEvents) {
        const existing = earliestByName.get(evt.event_name);
        if (
          !existing ||
          Date.parse(evt.occurred_at) < Date.parse(existing.occurred_at)
        ) {
          earliestByName.set(evt.event_name, evt);
        }
      }

      // Check handoff.created prerequisite against source_task_id (or object_id)
      for (const evt of objEvents) {
        if (evt.event_name === "handoff.created") {
          const sourceTaskRef = evt.properties["source_task_id"];
          const targetTaskId =
            typeof sourceTaskRef === "string" && sourceTaskRef.trim().length > 0
              ? sourceTaskRef.trim()
              : evt.object_type === "task"
                ? evt.object_id
                : null;
          if (targetTaskId !== null) {
            const sourceEvents = byObjectId.get(targetTaskId) ?? [];
            const hasAccepted = sourceEvents.some(
              (se) => se.event_name === "task.accepted",
            );
            if (!hasAccepted) {
              missingPrerequisites.push({
                event_id: evt.event_id,
                event_name: evt.event_name,
                object_id: evt.object_id,
                subject_pseudonym_id: evt.subject_pseudonym_id,
                missing_prerequisites: Object.freeze(["task.accepted"]),
                occurred_at: evt.occurred_at,
              });
            }
          }
          continue;
        }
        const required = prerequisiteRules[evt.event_name];
        if (!required) {
          continue;
        }
        const missing: TelemetryEventName[] = [];
        for (const reqName of required) {
          const prereqEvt = earliestByName.get(reqName);
          if (!prereqEvt) {
            // For invite.collaboration_completed, allow checking properties.share_id if object_id is an invite id
            const shareRef = evt.properties["share_id"];
            if (
              evt.event_name === "invite.collaboration_completed" &&
              typeof shareRef === "string"
            ) {
              const shareEvents = byObjectId.get(shareRef) ?? [];
              const matchingSharePrereq = shareEvents.find(
                (se) => se.event_name === reqName,
              );
              if (matchingSharePrereq) {
                if (
                  Date.parse(matchingSharePrereq.occurred_at) >
                  Date.parse(evt.occurred_at)
                ) {
                  outOfOrderEvents.push({
                    kind: "causal_timestamp_inversion",
                    object_id: objectId,
                    event_id: evt.event_id,
                    event_name: evt.event_name,
                    occurred_at: evt.occurred_at,
                    received_at: evt.received_at,
                    reference_event_id: matchingSharePrereq.event_id,
                    reference_event_name: matchingSharePrereq.event_name,
                    reference_occurred_at: matchingSharePrereq.occurred_at,
                    reference_received_at: matchingSharePrereq.received_at,
                  });
                }
                continue;
              }
            }
            missing.push(reqName);
          } else if (
            Date.parse(prereqEvt.occurred_at) > Date.parse(evt.occurred_at)
          ) {
            outOfOrderEvents.push({
              kind: "causal_timestamp_inversion",
              object_id: objectId,
              event_id: evt.event_id,
              event_name: evt.event_name,
              occurred_at: evt.occurred_at,
              received_at: evt.received_at,
              reference_event_id: prereqEvt.event_id,
              reference_event_name: prereqEvt.event_name,
              reference_occurred_at: prereqEvt.occurred_at,
              reference_received_at: prereqEvt.received_at,
            });
          }
        }
        if (missing.length > 0) {
          missingPrerequisites.push({
            event_id: evt.event_id,
            event_name: evt.event_name,
            object_id: evt.object_id,
            subject_pseudonym_id: evt.subject_pseudonym_id,
            missing_prerequisites: Object.freeze(missing),
            occurred_at: evt.occurred_at,
          });
        }
      }
    }

    // 2. Content reuse prerequisite check (must have prior content.saved or content.viewed by same subject)
    for (const list of contentSignalsBySubjectObject.values()) {
      const sorted = [...list].sort(
        (a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at),
      );
      let sawDiscoveryOrSave = false;
      for (const evt of sorted) {
        if (
          evt.event_name === "content.viewed" ||
          evt.event_name === "content.saved"
        ) {
          sawDiscoveryOrSave = true;
        } else if (evt.event_name === "content.reused" && !sawDiscoveryOrSave) {
          missingPrerequisites.push({
            event_id: evt.event_id,
            event_name: evt.event_name,
            object_id: evt.object_id,
            subject_pseudonym_id: evt.subject_pseudonym_id,
            missing_prerequisites: Object.freeze(["content.saved"]),
            occurred_at: evt.occurred_at,
          });
        }
      }
    }

    // 3. Client vs Server count divergence
    const clientVsServerDivergence: ClientServerEventDivergence[] = [];
    for (const [eventName, stat] of sourceStats.entries()) {
      const clientOnly: string[] = [];
      const serverOnly: string[] = [];
      if (stat.clientCount > 0 && stat.serverCount > 0) {
        for (const oid of stat.clientObjects) {
          if (!stat.serverObjects.has(oid)) clientOnly.push(oid);
        }
        for (const oid of stat.serverObjects) {
          if (!stat.clientObjects.has(oid)) serverOnly.push(oid);
        }
      }
      const diverged =
        stat.clientCount > 0 &&
        stat.serverCount > 0 &&
        (stat.clientCount !== stat.serverCount ||
          clientOnly.length > 0 ||
          serverOnly.length > 0);
      clientVsServerDivergence.push({
        event_name: eventName,
        client_count: stat.clientCount,
        server_count: stat.serverCount,
        runner_count: stat.runnerCount,
        delta_client_minus_server: stat.clientCount - stat.serverCount,
        client_only_object_ids: Object.freeze(clientOnly.sort()),
        server_only_object_ids: Object.freeze(serverOnly.sort()),
        diverged,
      });
    }

    const submittedWithoutAccept: string[] = [];
    for (const tid of clientSubmittedTasks) {
      if (!serverAcceptedTasks.has(tid)) {
        submittedWithoutAccept.push(tid);
      }
    }
    const acceptedWithoutSubmit: string[] = [];
    for (const tid of serverAcceptedTasks) {
      if (!clientSubmittedTasks.has(tid)) {
        acceptedWithoutSubmit.push(tid);
      }
    }
    const taskReconDiverged =
      (clientSubmittedTasks.size > 0 || serverAcceptedTasks.size > 0) &&
      (submittedWithoutAccept.length > 0 || acceptedWithoutSubmit.length > 0);

    const hasAnyDivergence =
      taskReconDiverged || clientVsServerDivergence.some((d) => d.diverged);

    const healthy =
      missingPrerequisites.length === 0 &&
      outOfOrderEvents.length === 0 &&
      !hasAnyDivergence;

    return Object.freeze({
      healthy,
      inspected_event_count: events.length,
      total_duplicate_deliveries_suppressed: totalDuplicatesSuppressed,
      missing_prerequisites: Object.freeze(missingPrerequisites),
      out_of_order_events: Object.freeze(outOfOrderEvents),
      arrival_timing_issues: Object.freeze(arrivalTimingIssues),
      client_vs_server_divergence: Object.freeze(clientVsServerDivergence),
      task_submission_reconciliation: Object.freeze({
        client_submitted_task_count: clientSubmittedTasks.size,
        server_accepted_task_count: serverAcceptedTasks.size,
        submitted_without_server_accept: Object.freeze(
          submittedWithoutAccept.sort(),
        ),
        accepted_without_client_submit: Object.freeze(
          acceptedWithoutSubmit.sort(),
        ),
        diverged: taskReconDiverged,
      }),
    });
  }

  computeCoreMetrics(query: CoreMetricsQuery = {}): CoreMetricsReport {
    const asOfMs =
      query.as_of !== undefined
        ? parseIsoTimestampMs(query.as_of, "as_of")
        : this.nowFn().getTime();
    const asOfIso = new Date(asOfMs).toISOString();

    const windowStartMs =
      query.window_start !== undefined
        ? parseIsoTimestampMs(query.window_start, "window_start")
        : null;
    const windowEndMs =
      query.window_end !== undefined
        ? parseIsoTimestampMs(query.window_end, "window_end")
        : asOfMs;

    const allowedEnvs = query.allowed_environments ?? REAL_KPI_ENVIRONMENTS;
    const allowedEnvSet = new Set<TelemetryEnvironment>(allowedEnvs);

    const completionWindowMs =
      query.task_completion_window_ms ?? DEFAULT_TASK_COMPLETION_WINDOW_MS;
    const contentReuseMinDelayMs =
      query.content_reuse_min_delay_ms ?? DEFAULT_CONTENT_REUSE_MIN_DELAY_MS;
    const inviteCollabWindowMs =
      query.invite_collab_window_ms ?? DEFAULT_INVITE_COLLAB_WINDOW_MS;

    const allRawRows = this.db
      .prepare(
        `SELECT * FROM bc_telemetry_events ORDER BY occurred_at ASC, seq ASC`,
      )
      .all() as unknown as RawTelemetryRow[];

    let syntheticExcluded = 0;
    let internalExcluded = 0;
    let nonKpiEnvExcluded = 0;
    let botActorExcluded = 0;
    let totalExcluded = 0;

    const realEvents: StoredTelemetryEvent[] = [];
    const cohortFilter = query.cohort_filter;

    for (const raw of allRawRows) {
      const evt = hydrateTelemetryRow(raw);
      const occMs = Date.parse(evt.occurred_at);
      if (windowStartMs !== null && occMs < windowStartMs) {
        continue;
      }
      if (occMs > windowEndMs) {
        continue;
      }

      let excluded = false;
      if (evt.is_synthetic) {
        syntheticExcluded += 1;
        excluded = true;
      }
      if (evt.is_internal) {
        internalExcluded += 1;
        excluded = true;
      }
      if (!allowedEnvSet.has(evt.environment)) {
        nonKpiEnvExcluded += 1;
        excluded = true;
      }
      if (evt.source_actor_kind === "bot" && evt.event_name !== "task_completed") {
        botActorExcluded += 1;
        excluded = true;
      }

      if (excluded) {
        totalExcluded += 1;
        continue;
      }

      if (cohortFilter) {
        if (
          cohortFilter.space_domain !== undefined &&
          evt.space_domain !== cohortFilter.space_domain
        ) {
          continue;
        }
        if (
          cohortFilter.vendor !== undefined &&
          evt.cohort_vendor !== cohortFilter.vendor
        ) {
          continue;
        }
        if (
          cohortFilter.os !== undefined &&
          evt.cohort_os !== cohortFilter.os
        ) {
          continue;
        }
        if (
          cohortFilter.device !== undefined &&
          evt.cohort_device !== cohortFilter.device
        ) {
          continue;
        }
      }

      realEvents.push(evt);
    }

    // -------------------------------------------------------------------------
    // 1. Onboarding Funnel (§7.2 #1)
    // -------------------------------------------------------------------------
    const onboardingStageUsers = new Map<OnboardingStepName, Set<string>>();
    for (const step of ONBOARDING_STEPS) {
      onboardingStageUsers.set(step, new Set<string>());
    }
    const onboardingDropReasonsByUser = new Map<
      string,
      OnboardingDropOffReason
    >();
    const humanOutcomeConfirmedUsers = new Set<string>();

    for (const evt of realEvents) {
      if (
        evt.event_name === "outcome_confirmed" &&
        evt.outcome === "succeeded"
      ) {
        humanOutcomeConfirmedUsers.add(evt.subject_pseudonym_id);
      }
      if (evt.event_name !== "onboarding.step") {
        continue;
      }
      const step = evt.properties["step"];
      if (
        typeof step === "string" &&
        onboardingStageUsers.has(step as OnboardingStepName) &&
        (evt.outcome === "succeeded" ||
          (step === "setup_started" && evt.outcome !== "failed"))
      ) {
        onboardingStageUsers
          .get(step as OnboardingStepName)
          ?.add(evt.subject_pseudonym_id);
      }
      const rawDropReason = evt.properties["drop_off_reason"];
      if (
        rawDropReason === "no_account" ||
        rawDropReason === "connect_failed" ||
        rawDropReason === "no_value" ||
        rawDropReason === "other"
      ) {
        onboardingDropReasonsByUser.set(evt.subject_pseudonym_id, rawDropReason);
      } else if (evt.outcome === "blocked_precondition") {
        onboardingDropReasonsByUser.set(evt.subject_pseudonym_id, "no_account");
      } else if (evt.outcome === "failed") {
        onboardingDropReasonsByUser.set(
          evt.subject_pseudonym_id,
          "connect_failed",
        );
      }
    }

    const startedUsers =
      onboardingStageUsers.get("setup_started") ?? new Set<string>();
    const firstOutcomeStage =
      onboardingStageUsers.get("first_outcome_confirmed") ?? new Set<string>();
    for (const uid of startedUsers) {
      if (humanOutcomeConfirmedUsers.has(uid)) {
        firstOutcomeStage.add(uid);
      }
    }

    const connectionVerifiedUsers =
      onboardingStageUsers.get("connection_verified") ?? new Set<string>();

    let dropNoAccount = 0;
    let dropConnectFailed = 0;
    let dropNoValue = 0;
    let dropOther = 0;

    for (const uid of startedUsers) {
      if (firstOutcomeStage.has(uid)) {
        continue;
      }
      const explicitReason = onboardingDropReasonsByUser.get(uid);
      if (explicitReason === "no_account") {
        dropNoAccount += 1;
      } else if (explicitReason === "connect_failed") {
        dropConnectFailed += 1;
      } else if (explicitReason === "no_value") {
        dropNoValue += 1;
      } else if (connectionVerifiedUsers.has(uid)) {
        dropNoValue += 1;
      } else {
        dropOther += 1;
      }
    }

    const onboardingStages: OnboardingFunnelStageMetric[] = [];
    let prevStageCount = startedUsers.size;
    for (let i = 0; i < ONBOARDING_STEPS.length; i += 1) {
      const step = ONBOARDING_STEPS[i];
      if (!step) continue;
      const stageSet = onboardingStageUsers.get(step) ?? new Set<string>();
      // Restrict downstream stages to users in setup_started denominator
      let count = 0;
      for (const uid of stageSet) {
        if (startedUsers.has(uid)) {
          count += 1;
        }
      }
      onboardingStages.push({
        step,
        users: count,
        conversion_from_start:
          startedUsers.size > 0 ? count / startedUsers.size : null,
        conversion_from_previous:
          i === 0
            ? startedUsers.size > 0
              ? 1
              : null
            : prevStageCount > 0
              ? count / prevStageCount
              : null,
      });
      prevStageCount = count;
    }

    const onboardingFunnel: OnboardingFunnelMetric = Object.freeze({
      denominator_started_users: startedUsers.size,
      stages: Object.freeze(onboardingStages),
      drop_off_reasons: Object.freeze({
        no_account: dropNoAccount,
        connect_failed: dropConnectFailed,
        no_value: dropNoValue,
        other: dropOther,
      }),
    });

    // -------------------------------------------------------------------------
    // 2. Time-to-First-Value (§7.2 #2)
    // -------------------------------------------------------------------------
    const userStartMs = new Map<string, number>();
    const userFirstConfirmedMs = new Map<string, number>();
    const userHasExplicitAbandon = new Set<string>();

    for (const evt of realEvents) {
      if (evt.source_actor_kind === "bot") continue;
      const occMs = Date.parse(evt.occurred_at);
      const uid = evt.subject_pseudonym_id;

      const isStartSignal =
        (evt.event_name === "onboarding.step" &&
          evt.properties["step"] === "setup_started") ||
        evt.event_name === "task.submitted" ||
        evt.event_name === "task.accepted" ||
        evt.event_name === "content.viewed";

      if (isStartSignal) {
        const prev = userStartMs.get(uid);
        if (prev === undefined || occMs < prev) {
          userStartMs.set(uid, occMs);
        }
      }

      if (
        evt.outcome === "failed" ||
        evt.outcome === "canceled" ||
        evt.outcome === "blocked_precondition"
      ) {
        userHasExplicitAbandon.add(uid);
      }

      if (
        evt.event_name === "outcome_confirmed" &&
        evt.outcome === "succeeded"
      ) {
        const startMs = userStartMs.get(uid);
        if (startMs !== undefined && occMs >= startMs) {
          const prevConf = userFirstConfirmedMs.get(uid);
          if (prevConf === undefined || occMs < prevConf) {
            userFirstConfirmedMs.set(uid, occMs);
          }
        }
      }
    }

    const ttfvDurationsMs: number[] = [];
    let explicitlyAbandoned = 0;
    let stillIncomplete = 0;

    for (const [uid, startMs] of userStartMs.entries()) {
      const confirmedMs = userFirstConfirmedMs.get(uid);
      if (confirmedMs !== undefined) {
        ttfvDurationsMs.push(confirmedMs - startMs);
      } else if (userHasExplicitAbandon.has(uid)) {
        explicitlyAbandoned += 1;
      } else {
        stillIncomplete += 1;
      }
    }

    ttfvDurationsMs.sort((a, b) => a - b);
    const ttfvCohortUsers = userStartMs.size;
    const ttfvSucceeded = ttfvDurationsMs.length;
    const ttfvIncompleteOrAbandoned = ttfvCohortUsers - ttfvSucceeded;

    const timeToFirstValue: TimeToFirstValueMetric = Object.freeze({
      cohort_users: ttfvCohortUsers,
      succeeded_users: ttfvSucceeded,
      incomplete_or_abandoned_users: ttfvIncompleteOrAbandoned,
      explicitly_abandoned_users: explicitlyAbandoned,
      still_incomplete_users: stillIncomplete,
      completion_rate:
        ttfvCohortUsers > 0 ? ttfvSucceeded / ttfvCohortUsers : null,
      p50_ms: computePercentileMs(ttfvDurationsMs, 50),
      p95_ms: computePercentileMs(ttfvDurationsMs, 95),
      min_ms: ttfvDurationsMs[0] ?? null,
      max_ms:
        ttfvDurationsMs.length > 0
          ? (ttfvDurationsMs[ttfvDurationsMs.length - 1] ?? null)
          : null,
      sample_size: ttfvSucceeded,
    });

    // -------------------------------------------------------------------------
    // 3. Weekly Effective Delivery Users (§7.2 #3)
    // -------------------------------------------------------------------------
    const active7dStartMs = asOfMs - 7 * DAY_MS;
    const active7dConfirmedUsers = new Set<string>();
    let active7dConfirmedOutcomes = 0;
    const active7dTaskCompletedUsers = new Set<string>();
    const weeklyMap = new Map<
      string,
      { users: Set<string>; outcomes: number }
    >();

    for (const evt of realEvents) {
      const occMs = Date.parse(evt.occurred_at);
      if (
        evt.event_name === "outcome_confirmed" &&
        evt.outcome === "succeeded"
      ) {
        const weekKey = toIsoWeekStartDateKey(occMs);
        const bucket = weeklyMap.get(weekKey) ?? {
          users: new Set<string>(),
          outcomes: 0,
        };
        bucket.users.add(evt.subject_pseudonym_id);
        bucket.outcomes += 1;
        weeklyMap.set(weekKey, bucket);

        if (occMs > active7dStartMs && occMs <= asOfMs) {
          active7dConfirmedUsers.add(evt.subject_pseudonym_id);
          active7dConfirmedOutcomes += 1;
        }
      } else if (
        evt.event_name === "task_completed" &&
        evt.outcome === "succeeded" &&
        occMs > active7dStartMs &&
        occMs <= asOfMs
      ) {
        active7dTaskCompletedUsers.add(evt.subject_pseudonym_id);
      }
    }

    let taskCompletedOnlyExcluded = 0;
    for (const uid of active7dTaskCompletedUsers) {
      if (!active7dConfirmedUsers.has(uid)) {
        taskCompletedOnlyExcluded += 1;
      }
    }

    const weeklyBuckets: WeeklyDeliveryBucket[] = [...weeklyMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([weekStart, bucket]) => ({
        week_start: weekStart,
        effective_delivery_users: bucket.users.size,
        confirmed_outcomes: bucket.outcomes,
      }));

    const weeklyEffectiveDeliveryUsers: WeeklyEffectiveDeliveryUsersMetric =
      Object.freeze({
        active_7d_window_start: new Date(active7dStartMs).toISOString(),
        active_7d_window_end: asOfIso,
        effective_delivery_users: active7dConfirmedUsers.size,
        confirmed_outcomes_count: active7dConfirmedOutcomes,
        task_completed_only_users_excluded: taskCompletedOnlyExcluded,
        weekly_buckets: Object.freeze(weeklyBuckets),
      });

    // -------------------------------------------------------------------------
    // 4. Content Reuse (§7.2 #4 — strictly separate from Agent metrics)
    // -------------------------------------------------------------------------
    const contentViewedUsers = new Set<string>();
    const contentSavedUsers = new Set<string>();
    const savedAtBySubjectObject = new Map<string, number>();
    const contentReusedUsers = new Set<string>();
    const agentTaskUsers = new Set<string>();
    const reusePathCounts: Record<string, number> = {};
    let ignoredImmediateRefreshes = 0;

    for (const evt of realEvents) {
      if (evt.event_name === "task.submitted" || evt.event_name === "task.accepted") {
        agentTaskUsers.add(evt.subject_pseudonym_id);
      }
      if (evt.event_name === "content.viewed" && evt.outcome === "succeeded") {
        contentViewedUsers.add(evt.subject_pseudonym_id);
      } else if (
        evt.event_name === "content.saved" &&
        evt.outcome === "succeeded"
      ) {
        contentSavedUsers.add(evt.subject_pseudonym_id);
        const key = `${evt.subject_pseudonym_id}::${evt.object_id}`;
        const occMs = Date.parse(evt.occurred_at);
        const existing = savedAtBySubjectObject.get(key);
        if (existing === undefined || occMs < existing) {
          savedAtBySubjectObject.set(key, occMs);
        }
      }
    }

    for (const evt of realEvents) {
      if (evt.event_name !== "content.reused" || evt.outcome !== "succeeded") {
        continue;
      }
      const key = `${evt.subject_pseudonym_id}::${evt.object_id}`;
      const savedMs = savedAtBySubjectObject.get(key);
      if (savedMs === undefined) {
        continue;
      }
      const occMs = Date.parse(evt.occurred_at);
      if (occMs - savedMs < contentReuseMinDelayMs) {
        ignoredImmediateRefreshes += 1;
        continue;
      }
      contentReusedUsers.add(evt.subject_pseudonym_id);
      const rawPath = evt.properties["reuse_path"];
      const pathLabel =
        typeof rawPath === "string" && rawPath.trim().length > 0
          ? rawPath.trim()
          : "unspecified";
      reusePathCounts[pathLabel] = (reusePathCounts[pathLabel] ?? 0) + 1;
    }

    let nonAgentOnlyReusedUsers = 0;
    for (const uid of contentReusedUsers) {
      if (!agentTaskUsers.has(uid)) {
        nonAgentOnlyReusedUsers += 1;
      }
    }

    const contentReuse: ContentReuseMetric = Object.freeze({
      viewed_users: contentViewedUsers.size,
      saved_users_denominator: contentSavedUsers.size,
      reused_users: contentReusedUsers.size,
      non_agent_only_reused_users: nonAgentOnlyReusedUsers,
      reuse_rate:
        contentSavedUsers.size > 0
          ? contentReusedUsers.size / contentSavedUsers.size
          : null,
      min_delay_ms_applied: contentReuseMinDelayMs,
      ignored_immediate_refreshes: ignoredImmediateRefreshes,
      reuse_paths: Object.freeze(reusePathCounts),
    });

    // -------------------------------------------------------------------------
    // 5. End-to-End Delivery Rate by Cohort Window (§7.2 #5)
    // -------------------------------------------------------------------------
    interface TaskLifecycleState {
      readonly taskId: string;
      readonly acceptedAtMs: number;
      readonly cohortDate: string;
      terminalStatus: "succeeded" | "failed" | "canceled" | "timed_out" | null;
      confirmedSucceeded: boolean;
      hadFailureOrPendingBeforeRecovery: boolean;
      recovered: boolean;
    }

    const acceptedTasks = new Map<string, TaskLifecycleState>();
    let blockedPreconditionCount = 0;
    let platformRejectedNonPreconditionCount = 0;

    for (const evt of realEvents) {
      if (
        (evt.event_name === "task.submitted" ||
          evt.event_name === "task.accepted") &&
        evt.outcome === "blocked_precondition"
      ) {
        blockedPreconditionCount += 1;
        continue;
      }
      if (evt.event_name === "task.accepted") {
        if (evt.outcome === "failed") {
          platformRejectedNonPreconditionCount += 1;
          continue;
        }
        const occMs = Date.parse(evt.occurred_at);
        if (!acceptedTasks.has(evt.object_id)) {
          acceptedTasks.set(evt.object_id, {
            taskId: evt.object_id,
            acceptedAtMs: occMs,
            cohortDate: toUtcDateKey(occMs),
            terminalStatus: null,
            confirmedSucceeded: false,
            hadFailureOrPendingBeforeRecovery: false,
            recovered: false,
          });
        }
      }
    }

    for (const evt of realEvents) {
      const taskState = acceptedTasks.get(evt.object_id);
      if (!taskState) continue;
      const occMs = Date.parse(evt.occurred_at);
      const withinWindow =
        occMs >= taskState.acceptedAtMs &&
        occMs <= taskState.acceptedAtMs + completionWindowMs;
      if (!withinWindow) {
        continue;
      }

      if (evt.outcome === "pending" || evt.outcome === "failed") {
        taskState.hadFailureOrPendingBeforeRecovery = true;
      }

      if (evt.event_name === "task_completed") {
        if (evt.outcome === "canceled") {
          taskState.terminalStatus = "canceled";
        } else if (evt.outcome === "failed") {
          taskState.terminalStatus =
            evt.properties["failure_reason"] === "timed_out"
              ? "timed_out"
              : "failed";
        } else if (evt.outcome === "succeeded") {
          taskState.terminalStatus = "succeeded";
          if (taskState.hadFailureOrPendingBeforeRecovery) {
            taskState.recovered = true;
          }
        }
      } else if (
        evt.event_name === "outcome_confirmed" &&
        evt.outcome === "succeeded"
      ) {
        taskState.confirmedSucceeded = true;
        if (taskState.terminalStatus === null) {
          taskState.terminalStatus = "succeeded";
        }
      }
    }

    let matureDenominator = 0;
    let matureSucceeded = 0;
    let matureConfirmedSucceeded = 0;
    let matureFailed = 0;
    let matureCanceled = 0;
    let matureTimedOut = 0;
    let immatureCohortCount = 0;
    let recoveredTaskCount = 0;

    const batchMap = new Map<
      string,
      {
        isMature: boolean;
        accepted: number;
        succeeded: number;
        confirmedSucceeded: number;
        failed: number;
        canceled: number;
        timedOut: number;
        immaturePending: number;
      }
    >();

    for (const taskState of acceptedTasks.values()) {
      const isMature = asOfMs >= taskState.acceptedAtMs + completionWindowMs;
      const batch = batchMap.get(taskState.cohortDate) ?? {
        isMature: true,
        accepted: 0,
        succeeded: 0,
        confirmedSucceeded: 0,
        failed: 0,
        canceled: 0,
        timedOut: 0,
        immaturePending: 0,
      };
      batch.accepted += 1;
      if (!isMature) {
        batch.isMature = false;
        batch.immaturePending += 1;
        immatureCohortCount += 1;
      } else {
        matureDenominator += 1;
        if (taskState.recovered) {
          recoveredTaskCount += 1;
        }
        if (taskState.terminalStatus === "succeeded") {
          matureSucceeded += 1;
          batch.succeeded += 1;
          if (taskState.confirmedSucceeded) {
            matureConfirmedSucceeded += 1;
            batch.confirmedSucceeded += 1;
          }
        } else if (taskState.terminalStatus === "failed") {
          matureFailed += 1;
          batch.failed += 1;
        } else if (taskState.terminalStatus === "canceled") {
          matureCanceled += 1;
          batch.canceled += 1;
        } else {
          // timed_out or no terminal event within declared completion window
          matureTimedOut += 1;
          batch.timedOut += 1;
        }
      }
      batchMap.set(taskState.cohortDate, batch);
    }

    const cohortsByDate: DeliveryCohortBatchMetric[] = [...batchMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cohortDate, b]) => {
        const matureCount = b.succeeded + b.failed + b.canceled + b.timedOut;
        return {
          cohort_date: cohortDate,
          is_mature: b.isMature,
          accepted_tasks: b.accepted,
          succeeded: b.succeeded,
          confirmed_succeeded: b.confirmedSucceeded,
          failed: b.failed,
          canceled: b.canceled,
          timed_out: b.timedOut,
          immature_pending: b.immaturePending,
          delivery_rate: matureCount > 0 ? b.succeeded / matureCount : null,
          confirmed_delivery_rate:
            matureCount > 0 ? b.confirmedSucceeded / matureCount : null,
        };
      });

    const endToEndDeliveryRate: EndToEndDeliveryRateMetric = Object.freeze({
      completion_window_ms: completionWindowMs,
      blocked_precondition_count: blockedPreconditionCount,
      mature_denominator: matureDenominator,
      succeeded: matureSucceeded,
      confirmed_succeeded: matureConfirmedSucceeded,
      failed: matureFailed,
      canceled: matureCanceled,
      timed_out: matureTimedOut,
      immature_cohort_count: immatureCohortCount,
      delivery_rate:
        matureDenominator > 0 ? matureSucceeded / matureDenominator : null,
      confirmed_delivery_rate:
        matureDenominator > 0
          ? matureConfirmedSucceeded / matureDenominator
          : null,
      cohorts_by_date: Object.freeze(cohortsByDate),
    });

    // -------------------------------------------------------------------------
    // 6. Repeat Value: Day 7-13 Mature Cohort Only, Split Content vs Agent (§7.2 #6)
    // -------------------------------------------------------------------------
    const agentFirstValueMs = new Map<string, number>();
    const agentAllValueTimes = new Map<string, number[]>();
    const contentFirstValueMs = new Map<string, number>();
    const contentAllValueTimes = new Map<string, number[]>();

    for (const evt of realEvents) {
      if (evt.outcome !== "succeeded") continue;
      const occMs = Date.parse(evt.occurred_at);
      const uid = evt.subject_pseudonym_id;

      if (evt.event_name === "outcome_confirmed") {
        const first = agentFirstValueMs.get(uid);
        if (first === undefined || occMs < first) {
          agentFirstValueMs.set(uid, occMs);
        }
        const times = agentAllValueTimes.get(uid) ?? [];
        times.push(occMs);
        agentAllValueTimes.set(uid, times);
      } else if (
        evt.event_name === "content.saved" ||
        evt.event_name === "content.reused"
      ) {
        const first = contentFirstValueMs.get(uid);
        if (first === undefined || occMs < first) {
          contentFirstValueMs.set(uid, occMs);
        }
        const times = contentAllValueTimes.get(uid) ?? [];
        times.push(occMs);
        contentAllValueTimes.set(uid, times);
      } else if (evt.event_name === "content.viewed") {
        // Return visit viewing counts as repeat value ONLY if user already had an earlier content first value
        const times = contentAllValueTimes.get(uid) ?? [];
        times.push(occMs);
        contentAllValueTimes.set(uid, times);
      }
    }

    function computeRepeatTrack(
      firstMap: Map<string, number>,
      allTimesMap: Map<string, number[]>,
    ): RepeatValueTrackMetric {
      let matureUsers = 0;
      let immatureUsers = 0;
      let repeatUsers = 0;

      for (const [uid, t0] of firstMap.entries()) {
        // Full day 7-13 window finishes at t0 + 14 days
        if (asOfMs < t0 + 14 * DAY_MS) {
          immatureUsers += 1;
          continue;
        }
        matureUsers += 1;
        const winStart = t0 + 7 * DAY_MS;
        const winEnd = t0 + 14 * DAY_MS;
        const times = allTimesMap.get(uid) ?? [];
        const hasRepeat = times.some((t) => t >= winStart && t < winEnd);
        if (hasRepeat) {
          repeatUsers += 1;
        }
      }

      return Object.freeze({
        mature_cohort_users: matureUsers,
        immature_cohort_users: immatureUsers,
        repeat_value_users_d7_d13: repeatUsers,
        repeat_value_rate: matureUsers > 0 ? repeatUsers / matureUsers : null,
      });
    }

    const repeatValue: RepeatValueMetric = Object.freeze({
      window_note:
        "Custom day 7-13 repeat-value window ([t0 + 7d, t0 + 14d)) computed strictly over mature cohorts (as_of >= t0 + 14d); do not compare directly against standard D7 retention.",
      agent: computeRepeatTrack(agentFirstValueMs, agentAllValueTimes),
      content: computeRepeatTrack(contentFirstValueMs, contentAllValueTimes),
    });

    // -------------------------------------------------------------------------
    // 7. Effective Invited Collaboration (§7.2 #7)
    // -------------------------------------------------------------------------
    const sharesCreated = new Map<
      string,
      { readonly creator: string; readonly createdAtMs: number }
    >();
    let shareLinkOpens = 0;
    const distinctExternalOpeners = new Set<string>();
    let inviteSignupsSeparate = 0;
    let effectiveCollaborations = 0;
    const sharesWithEffectiveCollab = new Set<string>();
    let selfActionExcludedCount = 0;
    const collabActionsBreakdown: Record<string, number> = {};

    for (const evt of realEvents) {
      if (evt.event_name === "share.created" && evt.outcome === "succeeded") {
        if (!sharesCreated.has(evt.object_id)) {
          sharesCreated.set(evt.object_id, {
            creator: evt.subject_pseudonym_id,
            createdAtMs: Date.parse(evt.occurred_at),
          });
        }
      }
    }

    for (const evt of realEvents) {
      if (evt.event_name === "share.opened" && evt.outcome === "succeeded") {
        const shareMeta = sharesCreated.get(evt.object_id);
        if (shareMeta && shareMeta.creator === evt.subject_pseudonym_id) {
          selfActionExcludedCount += 1;
          continue;
        }
        shareLinkOpens += 1;
        distinctExternalOpeners.add(evt.subject_pseudonym_id);
        if (evt.properties["resulted_in_signup"] === true) {
          inviteSignupsSeparate += 1;
        }
      } else if (
        evt.event_name === "invite.collaboration_completed" &&
        evt.outcome === "succeeded"
      ) {
        if (evt.source_actor_kind !== "human") {
          continue;
        }
        const shareIdProp = evt.properties["share_id"];
        const shareId =
          typeof shareIdProp === "string" && shareIdProp.trim().length > 0
            ? shareIdProp.trim()
            : evt.object_id;
        const shareMeta = sharesCreated.get(shareId);
        const inviterProp = evt.properties["inviter_pseudonym_id"];
        const inviterId =
          shareMeta?.creator ??
          (typeof inviterProp === "string" ? inviterProp : null);

        if (inviterId !== null && inviterId === evt.subject_pseudonym_id) {
          selfActionExcludedCount += 1;
          continue;
        }

        if (shareMeta) {
          const occMs = Date.parse(evt.occurred_at);
          if (
            occMs < shareMeta.createdAtMs ||
            occMs > shareMeta.createdAtMs + inviteCollabWindowMs
          ) {
            continue;
          }
        }

        const action = evt.properties["collaboration_action"];
        if (
          typeof action !== "string" ||
          !EFFECTIVE_COLLAB_ACTION_SET.has(action)
        ) {
          continue;
        }

        effectiveCollaborations += 1;
        sharesWithEffectiveCollab.add(shareId);
        collabActionsBreakdown[action] =
          (collabActionsBreakdown[action] ?? 0) + 1;
      }
    }

    const effectiveInvitedCollaboration: EffectiveInvitedCollaborationMetric =
      Object.freeze({
        collaboration_window_ms: inviteCollabWindowMs,
        shares_created: sharesCreated.size,
        share_link_opens: shareLinkOpens,
        distinct_external_openers: distinctExternalOpeners.size,
        invite_signups_separate: inviteSignupsSeparate,
        effective_collaborations: effectiveCollaborations,
        shares_with_effective_collaboration: sharesWithEffectiveCollab.size,
        effective_collaboration_rate:
          sharesCreated.size > 0
            ? sharesWithEffectiveCollab.size / sharesCreated.size
            : null,
        self_action_excluded_count: selfActionExcludedCount,
        actions_breakdown: Object.freeze(collabActionsBreakdown),
      });

    // -------------------------------------------------------------------------
    // 8. Business & Reliability (§7.2 #8)
    // -------------------------------------------------------------------------
    const rawUsageRows = this.db
      .prepare(
        `SELECT * FROM bc_usage_telemetry_events ORDER BY occurred_at ASC, seq ASC`,
      )
      .all() as unknown as RawUsageRow[];

    let grossRevenueCents = 0;
    let refundsCents = 0;
    let renewalRevenueCents = 0;
    let renewalCount = 0;
    let reconciledVariableCostCents = 0;
    let freeSubsidyCents = 0;
    let unknownCostEventCount = 0;
    let externalUnobservedEventCount = 0;
    let noPlatformChargeEventCount = 0;
    let notApplicableEventCount = 0;
    let reconciledUsageRecords = 0;
    let excludedSandboxOrSyntheticUsage = 0;

    for (const raw of rawUsageRows) {
      const u = hydrateUsageRow(raw);
      const occMs = Date.parse(u.occurred_at);
      if (windowStartMs !== null && occMs < windowStartMs) {
        continue;
      }
      if (occMs > windowEndMs) {
        continue;
      }
      if (
        u.is_synthetic ||
        u.is_internal ||
        !allowedEnvSet.has(u.environment)
      ) {
        excludedSandboxOrSyntheticUsage += 1;
        continue;
      }
      if (
        cohortFilter?.space_domain !== undefined &&
        u.space_domain !== cohortFilter.space_domain
      ) {
        continue;
      }

      if (u.billing_mode === "external_unobserved") {
        externalUnobservedEventCount += 1;
      } else if (u.billing_mode === "no_platform_charge") {
        noPlatformChargeEventCount += 1;
      } else if (u.billing_mode === "not_applicable") {
        notApplicableEventCount += 1;
      }

      if (u.cost_status === "unknown" || (u.quantity === null && u.billing_mode === "platform_metered")) {
        unknownCostEventCount += 1;
        continue;
      }

      if (u.cost_status === "reconciled" && u.quantity !== null) {
        reconciledUsageRecords += 1;
        if (u.resource_kind === "payment_revenue_cents") {
          grossRevenueCents += u.quantity;
          if (u.properties["billing_cycle"] === "renewal") {
            renewalRevenueCents += u.quantity;
            renewalCount += 1;
          }
        } else if (u.resource_kind === "subscription_renewal_cents") {
          grossRevenueCents += u.quantity;
          renewalRevenueCents += u.quantity;
          renewalCount += 1;
        } else if (u.resource_kind === "refund_cents") {
          refundsCents += u.quantity;
        } else if (u.resource_kind === "variable_cost_cents") {
          reconciledVariableCostCents += u.quantity;
        } else if (u.resource_kind === "free_subsidy_cents") {
          freeSubsidyCents += u.quantity;
        }
      }
    }

    const netRevenueCents = grossRevenueCents - refundsCents;
    const hasUnknownCosts = unknownCostEventCount > 0;
    const totalAcceptanceAttempts =
      acceptedTasks.size + platformRejectedNonPreconditionCount;

    const businessAndReliability: BusinessAndReliabilityMetric = Object.freeze({
      gross_revenue_cents: grossRevenueCents,
      refunds_cents: refundsCents,
      net_revenue_cents: netRevenueCents,
      renewal_revenue_cents: renewalRevenueCents,
      renewal_count: renewalCount,
      reconciled_variable_cost_cents: reconciledVariableCostCents,
      free_subsidy_cents: freeSubsidyCents,
      has_unknown_costs: hasUnknownCosts,
      unknown_cost_event_count: unknownCostEventCount,
      external_unobserved_event_count: externalUnobservedEventCount,
      no_platform_charge_event_count: noPlatformChargeEventCount,
      not_applicable_event_count: notApplicableEventCount,
      reconciled_usage_records: reconciledUsageRecords,
      account_contribution_cents: hasUnknownCosts
        ? null
        : netRevenueCents - reconciledVariableCostCents,
      contribution_status: hasUnknownCosts
        ? "incomplete_unknown_costs"
        : "complete",
      excluded_sandbox_or_synthetic_usage_events:
        excludedSandboxOrSyntheticUsage,
      platform_task_acceptance_sli:
        totalAcceptanceAttempts > 0
          ? acceptedTasks.size / totalAcceptanceAttempts
          : null,
      end_to_end_failure_count: matureFailed + matureTimedOut,
      blocked_precondition_count: blockedPreconditionCount,
      recovered_task_count: recoveredTaskCount,
    });

    // -------------------------------------------------------------------------
    // Cohort Breakdowns (§7.2: personal/team, vendor, OS, device)
    // -------------------------------------------------------------------------
    function buildCohortSummary(
      extractor: (e: StoredTelemetryEvent) => string,
    ): readonly CohortSegmentSummary[] {
      const map = new Map<
        string,
        { total: number; confirmed: number; accepted: number }
      >();
      for (const evt of realEvents) {
        const seg = extractor(evt);
        const cur = map.get(seg) ?? { total: 0, confirmed: 0, accepted: 0 };
        cur.total += 1;
        if (
          evt.event_name === "outcome_confirmed" &&
          evt.outcome === "succeeded"
        ) {
          cur.confirmed += 1;
        }
        if (
          evt.event_name === "task.accepted" &&
          evt.outcome !== "blocked_precondition" &&
          evt.outcome !== "failed"
        ) {
          cur.accepted += 1;
        }
        map.set(seg, cur);
      }
      return Object.freeze(
        [...map.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([segment, s]) => ({
            segment,
            total_events: s.total,
            confirmed_outcomes: s.confirmed,
            accepted_tasks: s.accepted,
          })),
      );
    }

    return Object.freeze({
      schema_version: TELEMETRY_SCHEMA_VERSION,
      computed_at: asOfIso,
      allowed_environments: Object.freeze([...allowedEnvs]),
      included_real_events: realEvents.length,
      excluded_traffic: Object.freeze({
        synthetic_events: syntheticExcluded,
        internal_events: internalExcluded,
        non_kpi_environment_events: nonKpiEnvExcluded,
        bot_actor_events: botActorExcluded,
        total_excluded_events: totalExcluded,
      }),
      onboarding_funnel: onboardingFunnel,
      time_to_first_value: timeToFirstValue,
      weekly_effective_delivery_users: weeklyEffectiveDeliveryUsers,
      content_reuse: contentReuse,
      end_to_end_delivery_rate: endToEndDeliveryRate,
      repeat_value: repeatValue,
      effective_invited_collaboration: effectiveInvitedCollaboration,
      business_and_reliability: businessAndReliability,
      cohort_breakdowns: Object.freeze({
        by_space_domain: buildCohortSummary((e) => e.space_domain),
        by_vendor: buildCohortSummary((e) => e.cohort_vendor ?? "unspecified"),
        by_os: buildCohortSummary((e) => e.cohort_os ?? "unspecified"),
        by_device: buildCohortSummary((e) => e.cohort_device ?? "unspecified"),
      }),
    });
  }
}

export { BotCampTelemetryLedger as TelemetryService };
