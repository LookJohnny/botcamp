import { randomUUID } from "node:crypto";

/**
 * BC04: Connector Capability Matrix & Adapter Contract Guard (`services/api/src/bc-capabilities.ts`).
 *
 * Implements BotCamp Improvement Guide §6.3 and Backlog BC04:
 * - Strictly restricts every capability cell to the 5 allowed Guide §6.3 statuses:
 *   `doc_declared` (文档声明), `mock_passed` (模拟通过), `real_passed` (真实通过),
 *   `unsupported` (不支持), and `unverified` (待核实).
 * - Separates integration channels (`authorized_cli_oar`, `official_model_api`,
 *   `native_office_agent_sdk`, `desktop_automation`, `builtin_deterministic`) so
 *   calling a generic Model API is NEVER conflated with native office agent integration.
 * - Separates `create_new_session` vs `takeover_existing_session`.
 * - Enforces server-side capability & qualification checks (`BotCampCapabilityError`, HTTP 422).
 * - Resolves truthful UI connection badges that NEVER report `"connected"` when Runner
 *   is offline, unauthenticated, missing API keys, or only mock-tested.
 */

export const BC_CAPABILITY_STATUSES = Object.freeze([
  "doc_declared",
  "mock_passed",
  "real_passed",
  "unsupported",
  "unverified",
] as const);

export type BcCapabilityStatus = (typeof BC_CAPABILITY_STATUSES)[number];

export const BC_CAPABILITY_STATUS_LABELS_ZH: Readonly<
  Record<BcCapabilityStatus, string>
> = Object.freeze({
  doc_declared: "文档声明",
  mock_passed: "模拟通过",
  real_passed: "真实通过",
  unsupported: "不支持",
  unverified: "待核实",
});

export const BC_EVIDENCE_SCOPES = Object.freeze(["E0", "E1", "E2"] as const);

export type BcEvidenceScope = (typeof BC_EVIDENCE_SCOPES)[number];

export const INTEGRATION_CHANNELS = Object.freeze([
  "authorized_cli_oar",
  "official_model_api",
  "native_office_agent_sdk",
  "desktop_automation",
  "builtin_deterministic",
] as const);

export type IntegrationChannel = (typeof INTEGRATION_CHANNELS)[number];

export const INTEGRATION_CHANNEL_LABELS_ZH: Readonly<
  Record<IntegrationChannel, string>
> = Object.freeze({
  authorized_cli_oar: "可授权本地 CLI（经受控 OAR 宿主）",
  official_model_api: "官方通用模型 HTTP API（非原生办公 Agent）",
  native_office_agent_sdk: "原生办公 Agent 官方 SDK / OpenAPI",
  desktop_automation: "桌面自动化 / 远控（脆弱，非通用无缝接入）",
  builtin_deterministic: "平台内置确定性模块（无模型依赖）",
});

export const BC_CAPABILITY_KEYS = Object.freeze([
  "launch",
  "streaming_output",
  "completion_status",
  "resume_or_query",
  "cancel",
  "file_access",
  "approval_request",
  "usage_reporting",
  "background_execution",
  "credential_storage",
  "clean_exit",
] as const);

export type BcCapabilityKey = (typeof BC_CAPABILITY_KEYS)[number];

export const BC_CAPABILITY_LABELS_ZH: Readonly<Record<BcCapabilityKey, string>> =
  Object.freeze({
    launch: "启动",
    streaming_output: "流式输出",
    completion_status: "结束状态",
    resume_or_query: "恢复/查询",
    cancel: "取消",
    file_access: "文件访问",
    approval_request: "授权请求",
    usage_reporting: "用量",
    background_execution: "后台运行",
    credential_storage: "凭据存储",
    clean_exit: "退出",
  });

export const BC_SESSION_MODE_KEYS = Object.freeze([
  "create_new_session",
  "takeover_existing_session",
] as const);

export type BcSessionModeKey = (typeof BC_SESSION_MODE_KEYS)[number];

export const TRUTHFUL_CONNECTION_BADGES = Object.freeze([
  "verified_ready",
  "needs_login",
  "not_installed",
  "missing_api_key",
  "runner_offline_unknown",
  "unverified_product",
] as const);

export type TruthfulConnectionBadge =
  (typeof TRUTHFUL_CONNECTION_BADGES)[number];

export const TRUTHFUL_CONNECTION_BADGE_LABELS_ZH: Readonly<
  Record<TruthfulConnectionBadge, string>
> = Object.freeze({
  verified_ready: "已验证可用",
  needs_login: "需在原客户端登录",
  not_installed: "未安装本地工具",
  missing_api_key: "缺少授权 API 密钥",
  runner_offline_unknown: "本机 Runner 离线（状态待确认）",
  unverified_product: "产品接入待核实（未开放）",
});

export type ConnectorQualificationStatus =
  | "authorized_verified"
  | "mock_only"
  | "pending_qualification"
  | "revoked";

export interface CapabilityCell {
  readonly status: BcCapabilityStatus;
  readonly status_label_zh: string;
  readonly evidence_scope: BcEvidenceScope;
  readonly verified_version: string;
  readonly evidence_ref: string;
  readonly verified_at: string | null;
  readonly notes: string;
  readonly blocker?: string;
}

export interface ConnectorSessionModes {
  readonly create_new_session: CapabilityCell;
  readonly takeover_existing_session: CapabilityCell;
}

export interface ConnectorProbeRecord {
  readonly status: BcCapabilityStatus;
  readonly status_label_zh: string;
  readonly evidence_scope: BcEvidenceScope;
  readonly observed_at: string;
  readonly environment: string;
  readonly host_installed: boolean | null;
  readonly host_authenticated: boolean | null;
  readonly detected_version: string | null;
  readonly evidence_ref: string;
  readonly notes: string;
}

export interface DesktopAutomationFragility {
  readonly supported_scope: string;
  readonly fragility_points: readonly string[];
  readonly seamless_integration_claim_forbidden: true;
}

export interface ConnectorCapabilityEntry {
  readonly connector_id: string;
  readonly display_name: string;
  readonly vendor: string;
  readonly integration_channel: IntegrationChannel;
  readonly integration_channel_label_zh: string;
  readonly native_office_agent: boolean;
  readonly model_api_not_native_office_note: string;
  readonly qualification_state: ConnectorQualificationStatus;
  readonly requires_local_runner: boolean;
  readonly requires_desktop_online: boolean;
  readonly target_platforms: readonly string[];
  readonly adapter_version: string;
  readonly runtime_version: string;
  readonly account_requirement: string;
  readonly probe_record: ConnectorProbeRecord;
  readonly session_modes: ConnectorSessionModes;
  readonly capabilities: Readonly<Record<BcCapabilityKey, CapabilityCell>>;
  readonly e2_blockers: readonly string[];
  readonly desktop_automation_risks?: DesktopAutomationFragility;
}

export interface CapabilityMatrixSnapshot {
  readonly schema_version: "1.0";
  readonly task_id: "BC04";
  readonly generated_at: string;
  readonly allowed_statuses: readonly BcCapabilityStatus[];
  readonly allowed_status_labels_zh: Readonly<Record<BcCapabilityStatus, string>>;
  readonly capability_keys: readonly BcCapabilityKey[];
  readonly integration_channels: readonly IntegrationChannel[];
  readonly truthful_connection_badges: readonly TruthfulConnectionBadge[];
  readonly connectors: readonly ConnectorCapabilityEntry[];
}

export type ConnectorGuardAction =
  | BcCapabilityKey
  | BcSessionModeKey
  | "dispatch_task"
  | "claim_native_office_integration";

export interface AssertConnectorActionOptions {
  readonly executionMode?: "live" | "simulation";
  readonly claimNativeOfficeAgent?: boolean;
  readonly requestedProductLabel?: string;
  readonly registry?: ConnectorCapabilityRegistry;
}

export interface ConnectorActionCheckResult {
  readonly allowed: true;
  readonly connector_id: string;
  readonly action: ConnectorGuardAction;
  readonly execution_mode: "live" | "simulation";
  readonly status: BcCapabilityStatus;
  readonly evidence_scope: BcEvidenceScope;
  readonly verified_version: string;
  readonly evidence_ref: string;
}

export interface BotCampCapabilityErrorEnvelope {
  readonly error: {
    readonly code: "CONNECTOR_CAPABILITY_UNSUPPORTED";
    readonly status_code: 422;
    readonly message: string;
    readonly connector_id: string;
    readonly action: ConnectorGuardAction;
    readonly capability_status: BcCapabilityStatus | "unknown_connector";
    readonly evidence_scope: BcEvidenceScope | null;
    readonly recovery_hint: string;
    readonly correlation_id: string;
  };
}

export class BotCampCapabilityError extends Error {
  readonly statusCode = 422 as const;
  readonly httpStatus = 422 as const;
  readonly code = "CONNECTOR_CAPABILITY_UNSUPPORTED" as const;
  readonly connectorId: string;
  readonly action: ConnectorGuardAction;
  readonly capabilityStatus: BcCapabilityStatus | "unknown_connector";
  readonly evidenceScope: BcEvidenceScope | null;
  readonly recoveryHint: string;

  constructor(params: {
    readonly connectorId: string;
    readonly action: ConnectorGuardAction;
    readonly capabilityStatus: BcCapabilityStatus | "unknown_connector";
    readonly evidenceScope: BcEvidenceScope | null;
    readonly message: string;
    readonly recoveryHint: string;
  }) {
    super(params.message);
    this.name = "BotCampCapabilityError";
    this.connectorId = params.connectorId;
    this.action = params.action;
    this.capabilityStatus = params.capabilityStatus;
    this.evidenceScope = params.evidenceScope;
    this.recoveryHint = params.recoveryHint;
  }

  toEnvelope(correlationId = `cap_${randomUUID()}`): BotCampCapabilityErrorEnvelope {
    return Object.freeze({
      error: Object.freeze({
        code: this.code,
        status_code: this.statusCode,
        message: this.message,
        connector_id: this.connectorId,
        action: this.action,
        capability_status: this.capabilityStatus,
        evidence_scope: this.evidenceScope,
        recovery_hint: this.recoveryHint,
        correlation_id: correlationId,
      }),
    });
  }
}

export interface ConnectionStateResolutionInput {
  readonly connectorId: string;
  readonly runnerOnline?: boolean;
  readonly runtimeInstalled?: boolean;
  readonly authenticated?: boolean;
  readonly apiKeyConfigured?: boolean;
  readonly apiKeyLiveVerified?: boolean;
  readonly desktopOnline?: boolean;
  readonly lastConfirmedAt?: string | null;
  readonly detectedVersion?: string | null;
  readonly probeFailureReason?: string | null;
  readonly verificationContext?: "live_probe" | "mock_only";
}

export interface TruthfulConnectionState {
  readonly connector_id: string;
  readonly badge: TruthfulConnectionBadge;
  readonly badge_label_zh: string;
  readonly integration_channel: IntegrationChannel | "unknown";
  readonly native_office_agent: boolean;
  readonly can_dispatch_live: boolean;
  readonly can_claim_connected: boolean;
  readonly is_mock_only: boolean;
  readonly last_confirmed_at: string | null;
  readonly detected_version: string | null;
  readonly reason: string;
  readonly recovery_hint: string;
}

/**
 * Structural subset of `@botcamp/oar-host`'s `ControlledRuntimeProbeSummary`
 * so `services/api` stays strictly decoupled from `@botcamp/oar-host` / Node child processes.
 */
export interface OarProbeSummaryLike {
  readonly id: string;
  readonly installationProbeKind: string;
  readonly installationKind: string;
  readonly installed: boolean;
  readonly detectedVersion: string | null;
  readonly installationReason: string | null;
  readonly authProbeKind: string;
  readonly authKind: string;
  readonly authenticated: boolean;
  readonly authDetail: string | null;
}

// ============================================================================
// Unified BC04 Adapter Contract Interfaces (`docs/botcamp/BC04/adapter-contract.md`)
// ============================================================================

export interface BcAdapterInspectResult {
  readonly connector_id: string;
  readonly connection_state: TruthfulConnectionState;
  readonly adapter_version: string;
  readonly runtime_version: string;
  readonly observed_at: string;
  readonly is_simulated: boolean;
}

export interface BcAdapterCreateSessionInput {
  readonly task_id: string;
  readonly attempt_id: string;
  readonly idempotency_key: string;
  readonly session_mode: BcSessionModeKey;
  readonly prompt: string;
  readonly workspace_dir?: string;
  readonly allow_file_access?: boolean;
  readonly claim_native_office_agent?: boolean;
}

export interface BcAdapterSessionHandle {
  readonly execution_id: string;
  readonly connector_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly session_mode: BcSessionModeKey;
  readonly native_session_id: string;
  readonly session_epoch_id: string;
  readonly status: "running" | "outcome_unknown";
  readonly created_at: string;
  readonly is_simulated: boolean;
}

export interface BcAdapterEvent {
  readonly execution_id: string;
  readonly seq: number;
  readonly kind:
    | "started"
    | "text_delta"
    | "progress"
    | "approval_requested"
    | "artifact_ready"
    | "completed"
    | "failed"
    | "stopped";
  readonly summary: string;
  readonly text_delta?: string;
  readonly is_coarse_snapshot: boolean;
  readonly occurred_at: string;
}

export interface BcAdapterApprovalInput {
  readonly approval_id: string;
  readonly action_summary: string;
  readonly parameter_hash: string;
  readonly decision: "approve" | "deny";
}

export interface BcAdapterApprovalResult {
  readonly approval_id: string;
  readonly accepted: boolean;
  readonly mode: "platform_cooperative" | "native_bridge";
  readonly note: string;
}

export interface BcAdapterStopResult {
  readonly execution_id: string;
  readonly accepted: boolean;
  readonly confirmed_stopped_by_executor: boolean;
  readonly resulting_state: "stop_requested" | "stopped";
  readonly side_effect_disclaimer: string;
  readonly recorded_at: string;
}

export interface BcAdapterArtifact {
  readonly artifact_id: string;
  readonly execution_id: string;
  readonly filename: string;
  readonly media_type: string;
  readonly byte_length: number;
  readonly content_sha256: string;
  readonly version: number;
  readonly created_at: string;
}

export interface BcAdapterReconcileResult {
  readonly execution_id: string;
  readonly idempotency_key: string;
  readonly state:
    | "running"
    | "delivered"
    | "failed"
    | "stopped"
    | "outcome_unknown";
  readonly remote_execution_id: string | null;
  readonly safe_to_auto_retry: boolean;
  readonly reason: string;
  readonly verified_at: string;
}

export interface BcUnifiedAdapterContract {
  readonly connector_id: string;
  readonly adapter_version: string;
  inspect(): Promise<BcAdapterInspectResult>;
  createSession(
    input: BcAdapterCreateSessionInput,
  ): Promise<BcAdapterSessionHandle>;
  resumeSession(
    executionId: string,
    nativeSessionId: string,
  ): Promise<BcAdapterSessionHandle>;
  streamEvents(executionId: string): Promise<readonly BcAdapterEvent[]>;
  requestApproval(
    executionId: string,
    input: BcAdapterApprovalInput,
  ): Promise<BcAdapterApprovalResult>;
  requestStop(executionId: string): Promise<BcAdapterStopResult>;
  collectArtifacts(executionId: string): Promise<readonly BcAdapterArtifact[]>;
  reconcileAfterCrash(
    executionId: string,
    idempotencyKey: string,
  ): Promise<BcAdapterReconcileResult>;
}

// ============================================================================
// Cell Builder & Matrix Integrity Validator
// ============================================================================

const ALLOWED_STATUS_SET = new Set<string>(BC_CAPABILITY_STATUSES);
const ALLOWED_SCOPE_SET = new Set<string>(BC_EVIDENCE_SCOPES);

function cell(params: {
  readonly status: BcCapabilityStatus;
  readonly evidence_scope: BcEvidenceScope;
  readonly verified_version: string;
  readonly evidence_ref: string;
  readonly verified_at: string | null;
  readonly notes: string;
  readonly blocker?: string;
}): CapabilityCell {
  return Object.freeze({
    status: params.status,
    status_label_zh: BC_CAPABILITY_STATUS_LABELS_ZH[params.status],
    evidence_scope: params.evidence_scope,
    verified_version: params.verified_version,
    evidence_ref: params.evidence_ref,
    verified_at: params.verified_at,
    notes: params.notes,
    ...(params.blocker !== undefined ? { blocker: params.blocker } : {}),
  });
}

function probeRecord(params: {
  readonly status: BcCapabilityStatus;
  readonly evidence_scope: BcEvidenceScope;
  readonly observed_at: string;
  readonly environment: string;
  readonly host_installed: boolean | null;
  readonly host_authenticated: boolean | null;
  readonly detected_version: string | null;
  readonly evidence_ref: string;
  readonly notes: string;
}): ConnectorProbeRecord {
  return Object.freeze({
    ...params,
    status_label_zh: BC_CAPABILITY_STATUS_LABELS_ZH[params.status],
  });
}

export interface MatrixValidationIssue {
  readonly connector_id: string;
  readonly field: string;
  readonly message: string;
}

function validateCellIntegrity(
  connectorId: string,
  field: string,
  candidate: CapabilityCell,
  issues: MatrixValidationIssue[],
): void {
  if (!ALLOWED_STATUS_SET.has(candidate.status)) {
    issues.push({
      connector_id: connectorId,
      field,
      message: `Disallowed capability status "${String(candidate.status)}".`,
    });
  }
  if (!ALLOWED_SCOPE_SET.has(candidate.evidence_scope)) {
    issues.push({
      connector_id: connectorId,
      field,
      message: `Disallowed evidence_scope "${String(candidate.evidence_scope)}".`,
    });
  }
  const expectedZh = BC_CAPABILITY_STATUS_LABELS_ZH[candidate.status];
  if (candidate.status_label_zh !== expectedZh) {
    issues.push({
      connector_id: connectorId,
      field,
      message: `status_label_zh "${candidate.status_label_zh}" does not match status "${candidate.status}" (expected "${expectedZh}").`,
    });
  }
  if (candidate.evidence_ref.trim().length === 0) {
    issues.push({
      connector_id: connectorId,
      field,
      message: "evidence_ref must be non-empty.",
    });
  }
  if (candidate.verified_version.trim().length === 0) {
    issues.push({
      connector_id: connectorId,
      field,
      message: "verified_version must be non-empty.",
    });
  }
  if (candidate.status === "real_passed" && candidate.evidence_scope !== "E2") {
    issues.push({
      connector_id: connectorId,
      field,
      message: `Status "real_passed" requires evidence_scope "E2" (got "${candidate.evidence_scope}").`,
    });
  }
  if (candidate.status === "mock_passed" && candidate.evidence_scope !== "E1") {
    issues.push({
      connector_id: connectorId,
      field,
      message: `Status "mock_passed" requires evidence_scope "E1" (got "${candidate.evidence_scope}").`,
    });
  }
  if (
    (candidate.status === "doc_declared" || candidate.status === "unverified") &&
    candidate.evidence_scope !== "E0"
  ) {
    issues.push({
      connector_id: connectorId,
      field,
      message: `Status "${candidate.status}" must have evidence_scope "E0" (got "${candidate.evidence_scope}").`,
    });
  }
}

export function validateConnectorEntry(
  entry: ConnectorCapabilityEntry,
): readonly MatrixValidationIssue[] {
  const issues: MatrixValidationIssue[] = [];

  if (
    entry.integration_channel === "official_model_api" &&
    entry.native_office_agent
  ) {
    issues.push({
      connector_id: entry.connector_id,
      field: "native_office_agent",
      message:
        "official_model_api connectors must NEVER declare native_office_agent: true.",
    });
  }

  if (
    entry.integration_channel === "desktop_automation" &&
    (!entry.desktop_automation_risks ||
      entry.desktop_automation_risks.fragility_points.length === 0)
  ) {
    issues.push({
      connector_id: entry.connector_id,
      field: "desktop_automation_risks",
      message:
        "desktop_automation connectors must explicitly enumerate fragility_points and supported_scope.",
    });
  }

  if (!ALLOWED_STATUS_SET.has(entry.probe_record.status)) {
    issues.push({
      connector_id: entry.connector_id,
      field: "probe_record.status",
      message: `Disallowed probe status "${String(entry.probe_record.status)}".`,
    });
  }

  validateCellIntegrity(
    entry.connector_id,
    "session_modes.create_new_session",
    entry.session_modes.create_new_session,
    issues,
  );
  validateCellIntegrity(
    entry.connector_id,
    "session_modes.takeover_existing_session",
    entry.session_modes.takeover_existing_session,
    issues,
  );

  for (const key of BC_CAPABILITY_KEYS) {
    const capCell = entry.capabilities[key];
    if (!capCell) {
      issues.push({
        connector_id: entry.connector_id,
        field: `capabilities.${key}`,
        message: `Missing required Guide §6.3 capability "${key}".`,
      });
      continue;
    }
    validateCellIntegrity(
      entry.connector_id,
      `capabilities.${key}`,
      capCell,
      issues,
    );
  }

  return Object.freeze(issues);
}

// ============================================================================
// Default Verified BC04 Connector Matrix (2026-12-06 Audit Baseline)
// ============================================================================

const AUDIT_TS_E1 = "2026-12-05T20:33:29Z";
const AUDIT_TS_HOST_E2 = "2026-12-05T20:21:55Z";
const AUDIT_TS_BC07_LIVE_E2 = "2026-12-05T21:45:00Z";

export const DEFAULT_BC04_CONNECTOR_MATRIX: readonly ConnectorCapabilityEntry[] =
  Object.freeze([
    // ------------------------------------------------------------------------
    // 1. oar-antigravity-local (Authorized Local CLI via Controlled OAR Host)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "oar-antigravity-local",
      display_name: "Antigravity CLI (Local Controlled OAR)",
      vendor: "Google",
      integration_channel: "authorized_cli_oar",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.authorized_cli_oar,
      native_office_agent: false,
      model_api_not_native_office_note:
        "本地受控 CLI 执行通道（非办公套件原生集成）。",
      qualification_state: "authorized_verified",
      requires_local_runner: true,
      requires_desktop_online: true,
      target_platforms: Object.freeze(["darwin-arm64", "darwin-x64", "linux-x64"]),
      adapter_version: "0.2.0",
      runtime_version: "0.143.0 (antigravity/1.5.21)",
      account_requirement:
        "用户本机需已安装官方 agy CLI 并完成账号登录；由本机 Runner 驱动，不向平台上传 CLI 密钥。",
      probe_record: probeRecord({
        status: "real_passed",
        evidence_scope: "E2",
        observed_at: AUDIT_TS_BC07_LIVE_E2,
        environment:
          "macOS Darwin (Node v24.23.0, @botiverse/oar@0.143.0); host Runner dev_local_runner_01 outside sandbox",
        host_installed: true,
        host_authenticated: true,
        detected_version: "0.143.0 (antigravity/1.5.21)",
        evidence_ref:
          "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; docs/botcamp/BC04/integration-evidence.md#e2-oar-antigravity-local",
        notes:
          "非沙盒宿主 Runner (dev_local_runner_01) 实测 depth='account' 返回 state='available', authenticated=true，并在受控隔离工作区（0o555 / read_only_probe）成功完成 2 次真实 @agy_coder /task 端到端交付（thr_dm_alice_agy t_accept=360ms, t_complete=25,667ms；thr_hq_supergroup t_accept=456ms, t_complete~19,000ms），无幻觉伪造文件内容。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; tests/bc04-capabilities-and-adapter.test.ts#mock-adapter-lifecycle",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "宿主 Runner (dev_local_runner_01) 经真实 agy 1.5.21 CLI 为 thr_dm_alice_agy 与 thr_hq_supergroup 新建受控会话并端到端完成（E2 real_passed）；ControlledOarAdapter E1 模拟生命周期同步通过。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "packages/oar-host/src/index.ts#L1096-L1105; docs/botcamp/BC04/adapter-contract.md#session-modes",
          verified_at: AUDIT_TS_E1,
          notes:
            "不支持接管用户在外部 IDE 或终端创建的既有会话；仅允许续接 BotCamp 自身登记的 native_session_id，缺失目标时返回 404。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; docs/botcamp/BC04/integration-evidence.md#e2-oar-antigravity-local",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "非沙盒宿主 Runner (dev_local_runner_01) 经受控权限守卫（assertSafeOarLaunchConfig）真实拉起 agy 1.5.21 子进程并受理 2 次 /task 任务（t_accept=360ms / 456ms，HTTP 201），通过 E2 真实交付验证。",
        }),
        streaming_output: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "packages/oar-host/src/index.ts#L699-L726; tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "runLiveOarTurn 帧级 text_delta 与进度节流经受控 scriptedRuntime 验证通过（E1）；宿主实盘完成整段结果回传，帧级增量切片统计待专项 E2 留档。",
        }),
        completion_status: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; packages/oar-host/src/index.ts#L783-L797",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "宿主 Runner (dev_local_runner_01) 实测 2 次真实 agy 回合均准确收敛至完成态（Task 1: t_complete=25,667ms; Task 2: ~19,000ms）并回写交付状态（E2 real_passed）；断流转 outcome_unknown 经 E1 验证。",
        }),
        resume_or_query: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "packages/oar-host/src/index.ts#L1096-L1105; packages/oar-host/src/index.ts#L1221-L1250",
          verified_at: AUDIT_TS_E1,
          notes:
            "支持 BotCamp 已追踪会话的状态核对与显式 404 拒绝对不存在会话的静默新建；上游 OAR 0.143.0 声明 antigravity 拒绝 fork。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "packages/oar-host/src/index.ts#L728-L781; docs/botcamp/BC04/integration-evidence.md",
          verified_at: AUDIT_TS_E1,
          notes:
            "AbortSignal 中断与 session.abort()/dispose 经 E1 验证；上游 OAR 0.143.0 明确提示 endTurnProcessesOnAbort 在 Antigravity 未经核实，停止不代表撤销已写文件或第三方计费。",
        }),
        file_access: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; packages/oar-host/src/index.ts#L456-L470",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "非沙盒宿主 Runner 实测在隔离受控工作区（0o555 / read_only_probe）内运行真实 agy CLI 子进程，如实读取并回报工作区实际内容且未越权改动原工程树（E2 real_passed）。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "packages/oar-host/src/index.ts#L938-L948; packages/oar-host/src/permission-guard.ts#L231-L238",
          verified_at: AUDIT_TS_E1,
          notes:
            "上游 OAR 0.143.0 明确拒绝 Antigravity 的 nativePermissions 与 userQuestions；BotCamp 硬阻断未获 verified_live 证据的原生交互审批（仅使用平台合作审批卡）。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "oar@0.143.0 / antigravity@1.5.21",
          evidence_ref:
            "docs/botcamp/BC04/integration-evidence.md#oar-refused-options",
          verified_at: null,
          notes:
            "上游 OAR 0.143.0 声明 refusedSessionOptions.modelRequests（无已验证的供应商请求捕获），账单归属必须标为 external_unobserved。",
        }),
        background_execution: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / runner@0.1.0",
          evidence_ref:
            "apps/runner/src/cli.ts; tests/v09-step4-runner-control-and-self-test.test.ts",
          verified_at: AUDIT_TS_E1,
          notes:
            "通过本地 Runner 后台轮询与 10s 心跳维持执行；用户电脑休眠或离线时进入 runner_offline_unknown，不支持云端无人值守后台续跑。",
        }),
        credential_storage: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; docs/botcamp/BC04/integration-evidence.md#e2-oar-antigravity-local; packages/oar-host/src/index.ts#L630-L655",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "已在真实本机核实 CLI 凭据保留于原厂本地存储（不进入 BotCamp SQLite/日志），runLiveOarTurn 剥离全部 BOTCAMP_* 宿主凭据，且 OAR 0.143.0 拒绝将 MCP 密钥明文写入 Antigravity 会话库。",
        }),
        clean_exit: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "0.143.0 (antigravity/1.5.21)",
          evidence_ref:
            "docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner; packages/oar-host/src/index.ts#L672-L682",
          verified_at: AUDIT_TS_BC07_LIVE_E2,
          notes:
            "非沙盒宿主 Runner (dev_local_runner_01) 连续完成 2 次真实 agy 回合后子进程干净退出且 finally 块幂等释放 session.dispose()，无僵尸进程或锁残留（E2 real_passed）。",
        }),
      }),
      e2_blockers: Object.freeze([
        "基础单 Agent 真实启动、隔离文件访问、终态完成与干净退出已完成宿主 Runner E2 实测（BC07）；上游 OAR 0.143.0 仍拒绝 modelRequests/nativePermissions/fork，故用量统计保持 unverified（external_unobserved），流式切片与中途取消 E2 留待后续专项核验。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 2. oar-claude-local (Claude Code CLI via Controlled OAR Host)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "oar-claude-local",
      display_name: "Claude Code CLI (Local Controlled OAR)",
      vendor: "Anthropic",
      integration_channel: "authorized_cli_oar",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.authorized_cli_oar,
      native_office_agent: false,
      model_api_not_native_office_note:
        "本地受控 Claude Code CLI 通道（独立于云端 Anthropic Messages API，非办公套件原生集成）。",
      qualification_state: "mock_only",
      requires_local_runner: true,
      requires_desktop_online: true,
      target_platforms: Object.freeze(["darwin-arm64", "darwin-x64", "linux-x64"]),
      adapter_version: "0.2.0",
      runtime_version: "oar@0.143.0 / claude@2.1.318",
      account_requirement:
        "需本机安装 Claude Code CLI 并由用户在终端完成合法 `claude auth login` 订阅登录。",
      probe_record: probeRecord({
        status: "real_passed",
        evidence_scope: "E2",
        observed_at: AUDIT_TS_HOST_E2,
        environment:
          "macOS host Runner (depth='account') detected claude/2.1.318 (authenticated=false); sandbox probe returns installationKind='failed'",
        host_installed: true,
        host_authenticated: false,
        detected_version: "2.1.318",
        evidence_ref:
          "docs/botcamp/BC00/current-state.md#L99; docs/botcamp/BC04/integration-evidence.md#e2-oar-claude-local",
        notes:
          "宿主 Runner 实测探测通过（E2）：识别到 claude/2.1.318 已安装但 authenticated=false（state='needs_login'），实盘调用被门禁以 409 CONNECTOR_NOT_VERIFIED 阻断。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref:
            "tests/step8-live-oar-probe.test.ts; tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes:
            "受控启动与显式 claudePermissionMode 守卫通过 E1；E2 阻塞于本机未完成 claude auth login。",
          blocker: "BLK-02：缺少已登录的合法 Claude Code 测试账号（authenticated=false）。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref:
            "packages/oar-host/src/index.ts#L1096-L1105; docs/botcamp/BC04/adapter-contract.md#session-modes",
          verified_at: AUDIT_TS_E1,
          notes:
            "禁止静默接管非 BotCamp 管理的外部终端 Claude 会话；缺失已追踪 native_session_id 时返回 404。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref:
            "tests/step8-live-oar-probe.test.ts; tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 模拟启动通过；宿主实盘因 authenticated=false 正确返回 needs_login / 409。",
          blocker: "BLK-02：需在测试机完成 `claude auth login`。",
        }),
        streaming_output: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "OAR 帧级流式回调经 E1 模拟验证；E2 阻塞于账号未登录。",
          blocker: "BLK-02：缺少已登录 Claude Code 账号。",
        }),
        completion_status: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "终态归约与断流 outcome_unknown 经 E1 验证；E2 阻塞于账号未登录。",
        }),
        resume_or_query: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "packages/oar-host/src/index.ts#L1096-L1105",
          verified_at: AUDIT_TS_E1,
          notes: "支持已追踪会话核对，拒绝静默新建；E2 阻塞于账号未登录。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "packages/oar-host/src/index.ts#L728-L781",
          verified_at: AUDIT_TS_E1,
          notes:
            "E1 信号中止验证通过；上游 OAR 0.143.0 注明 endTurnProcessesOnAbort 在 Claude 未核实。",
          blocker: "BLK-02：待已登录账号执行真实中止验证（E2）。",
        }),
        file_access: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "packages/oar-host/src/permission-guard.ts#L290-L312",
          verified_at: AUDIT_TS_E1,
          notes:
            "强制校验 claudePermissionMode（plan/dontAsk，或仅在 managed_workspace 下允许 acceptEdits）；E2 阻塞于账号未登录。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref:
            "packages/oar-host/src/index.ts#L943-L948; packages/oar-host/src/permission-guard.ts#L305-L311",
          verified_at: AUDIT_TS_E1,
          notes:
            "上游 OAR 0.143.0 拒绝 Claude nativePermissions，且显式 permissionMode 下禁止 userQuestions='host'；仅支持平台合作审批卡。",
        }),
        usage_reporting: cell({
          status: "doc_declared",
          evidence_scope: "E0",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "docs/botcamp/BC04/integration-evidence.md#e2-oar-claude-local",
          verified_at: null,
          notes: "文档声明 CLI 会话可输出用量，但在 BotCamp 尚未完成已登录账号实测，计费归属标为 external_unobserved。",
        }),
        background_execution: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / runner@0.1.0",
          evidence_ref: "apps/runner/src/cli.ts",
          verified_at: AUDIT_TS_E1,
          notes: "依赖本机 Runner 在线运行；电脑休眠时进入 runner_offline_unknown。",
        }),
        credential_storage: cell({
          status: "real_passed",
          evidence_scope: "E2",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref:
            "docs/botcamp/BC00/current-state.md#L99; docs/botcamp/BC04/integration-evidence.md#e2-oar-claude-local",
          verified_at: AUDIT_TS_HOST_E2,
          notes:
            "已在宿主实测验证 BotCamp 不收集或持久化 Claude 凭据，未登录时准确上报 needs_login 且绝不在聊天框索要密钥。",
        }),
        clean_exit: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / claude@2.1.318",
          evidence_ref: "packages/oar-host/src/index.ts#L672-L682",
          verified_at: AUDIT_TS_E1,
          notes: "session.dispose() 释放经 E1 验证；实盘退出待账号登录后复核（E2）。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-02：本机 claude/2.1.318 处于 authenticated=false（未登录状态），阻塞全部 E2 真实任务、流式与取消验收。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 3. oar-codex-local (Codex CLI via Controlled OAR Host)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "oar-codex-local",
      display_name: "Codex CLI (Local Controlled OAR)",
      vendor: "OpenAI",
      integration_channel: "authorized_cli_oar",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.authorized_cli_oar,
      native_office_agent: false,
      model_api_not_native_office_note:
        "本地受控 Codex CLI 通道（独立于云端 OpenAI 兼容模型 API，非办公套件原生集成）。",
      qualification_state: "mock_only",
      requires_local_runner: true,
      requires_desktop_online: true,
      target_platforms: Object.freeze(["darwin-arm64", "darwin-x64", "linux-x64"]),
      adapter_version: "0.2.0",
      runtime_version: "oar@0.143.0 / codex@not_installed",
      account_requirement:
        "需本机安装官方 Codex CLI 并完成 `codex login` 合法账号认证。",
      probe_record: probeRecord({
        status: "real_passed",
        evidence_scope: "E2",
        observed_at: AUDIT_TS_E1,
        environment: "macOS Darwin (Node v24.23.0, @botiverse/oar@0.143.0)",
        host_installed: false,
        host_authenticated: false,
        detected_version: null,
        evidence_ref:
          "docs/botcamp/BC04/integration-evidence.md#e2-oar-codex-local",
        notes:
          "实测 probeLocalEnvironment(runtimes=['codex']) 准确返回 installationKind='not_found', installed=false, authSkippedBecause='not_installed'，未伪报可用。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/step8-live-oar-probe.test.ts; tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 模拟契约强制要求 nativePermissions='inherit'；E2 阻塞于本机未安装 codex CLI 与未登录。",
          blocker: "BLK-02：本机未安装 codex CLI，且缺少已登录测试账号。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "packages/oar-host/src/index.ts#L1096-L1105",
          verified_at: AUDIT_TS_E1,
          notes: "仅允许续接 BotCamp 已记录的 native_session_id，不支持接管外部独立终端会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/step8-live-oar-probe.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "assertSafeOarLaunchConfig 强制 nativePermissions='inherit'，通过 E1；E2 阻塞于未安装 CLI。",
          blocker: "BLK-02：需安装 codex CLI 并完成登录。",
        }),
        streaming_output: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 模拟流式帧通过；E2 阻塞于 CLI 安装与账号。",
        }),
        completion_status: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 终态归约通过；E2 阻塞于 CLI 安装与账号。",
        }),
        resume_or_query: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "packages/oar-host/src/index.ts#L930-L936",
          verified_at: AUDIT_TS_E1,
          notes: "E1 支持已登记会话续接与 fork 契约；E2 阻塞于 CLI 安装与账号。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 中断信号与两阶段停止契约通过；E2 阻塞于 CLI 安装与账号。",
        }),
        file_access: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "tests/step2-managed-workspace.test.ts",
          verified_at: AUDIT_TS_E1,
          notes: "E1 受控工作区副本读写与只读探测通过；E2 阻塞于 CLI 安装与账号。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "packages/oar-host/src/index.ts#L943-L948",
          verified_at: AUDIT_TS_E1,
          notes: "未获 verified_live 证据前硬阻断原生审批回环，仅支持平台合作审批卡。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "oar@0.143.0 / codex@not_installed",
          evidence_ref: "docs/botcamp/BC04/integration-evidence.md#oar-refused-options",
          verified_at: null,
          notes: "上游 OAR 0.143.0 拒绝 Codex modelRequests 捕获；本机未安装 CLI，用量归属标为 external_unobserved。",
        }),
        background_execution: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / runner@0.1.0",
          evidence_ref: "apps/runner/src/cli.ts",
          verified_at: AUDIT_TS_E1,
          notes: "通过本机 Runner 后台作业轮询；主机离线时标为 runner_offline_unknown。",
        }),
        credential_storage: cell({
          status: "doc_declared",
          evidence_scope: "E0",
          verified_version: "oar@0.143.0 / codex@not_installed",
          evidence_ref: "docs/botcamp/BC04/integration-evidence.md#e2-oar-codex-local",
          verified_at: null,
          notes: "按 OAR 文档由本机 Codex CLI 保管用户凭据；因本机未安装 CLI，尚未实测账号存储路径。",
        }),
        clean_exit: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "oar@0.143.0 / codex@mock",
          evidence_ref: "packages/oar-host/src/index.ts#L672-L682",
          verified_at: AUDIT_TS_E1,
          notes: "E1 session.dispose() 清理验证通过；E2 阻塞于 CLI 安装与账号。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-02：本机未安装 codex CLI 二进制文件（installationKind='not_found'），且缺少已登录测试账号。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 4. cloud-openai-compatible (Official Model HTTP API — NOT Native Office Agent)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "cloud-openai-compatible",
      display_name: "OpenAI-Compatible Model API (HTTP SSE)",
      vendor: "Multi-Vendor (OpenAI / DeepSeek / Qwen DashScope / Doubao Ark / Ollama)",
      integration_channel: "official_model_api",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.official_model_api,
      native_office_agent: false,
      model_api_not_native_office_note:
        "严格声明：此连接器仅调用通用大模型 Chat Completions HTTP 接口（如 Qwen/Doubao/OpenAI 兼容端点），绝不等同于接入“千问办公”“豆包工作”或“WorkBuddy”原生办公 Agent！",
      qualification_state: "mock_only",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["cloud-http", "self-hosted-http"]),
      adapter_version: "0.1.0",
      runtime_version: "cloud-llm-driver@0.1.0 (openai_compatible SSE)",
      account_requirement:
        "需用户或团队管理员显式配置已获授权的供应商 API Key 与预算上限；默认模板无密钥。",
      probe_record: probeRecord({
        status: "mock_passed",
        evidence_scope: "E1",
        observed_at: AUDIT_TS_E1,
        environment:
          "Local Node 24 in-process HTTP SSE fetch mock (text/event-stream ReadableStream)",
        host_installed: null,
        host_authenticated: false,
        detected_version: "cloud-llm-driver@0.1.0",
        evidence_ref:
          "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
        notes:
          "对本机进程内 HTTP SSE 流式测试桩完成流式解析、产物提取、AbortController 取消、SSRF 拦截与密钥脱敏验证（E1）；因缺少已授权外部 API Key，E2 明确阻塞。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "本地 HTTP SSE 服务测试通过（E1）；E2 需已授权外部 API Key。",
          blocker: "BLK-01：缺少已获授权的外部模型测试 API Key 与调用预算授权。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L167-L246",
          verified_at: AUDIT_TS_E1,
          notes: "无状态 /chat/completions HTTP 请求，不存在可接管的远端交互会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "含 SSRF 地址守卫与 SSE 请求发起，在本地 HTTP SSE 服务通过 E1；E2 阻塞于外部 API Key。",
          blocker: "BLK-01：缺少已获授权外部 API Key。",
        }),
        streaming_output: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "增量 SSE `data:` 解析、60ms 节流与 JSON 回退在本地测试服务通过 E1。",
        }),
        completion_status: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "`[DONE]` 终结帧、非 2xx HTTP 状态码与产物块解析通过 E1。",
        }),
        resume_or_query: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L178-L298",
          verified_at: AUDIT_TS_E1,
          notes: "通用 Chat Completions 为无状态流式接口，不支持按外部任务 ID 查询或恢复中断请求。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes:
            "通过 AbortController 与 reader.cancel() 立即中止本地消费（E1）；不保证远端推理服务器免收已生成 token 费用。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref:
            "services/api/src/cloud-llm-driver.ts; tests/bc04-capabilities-and-adapter.test.ts#guard-enforcement",
          verified_at: AUDIT_TS_E1,
          notes:
            "纯云端模型 HTTP API 无本机文件系统读写能力；任何直接文件访问请求必须由服务端以 422 拒绝。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts",
          verified_at: AUDIT_TS_E1,
          notes: "纯模型补全通道不含工具执行与原生审批回环。",
        }),
        usage_reporting: cell({
          status: "doc_declared",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L212-L224",
          verified_at: null,
          notes:
            "协议文档支持 `stream_options.include_usage`，但当前 `CloudLlmDriver` 尚未解析并返回 token 用量字段；未实测前计费口径保持估算/待核对。",
        }),
        background_execution: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L178-L436",
          verified_at: AUDIT_TS_E1,
          notes: "单次同步 HTTP 长连接，进程重启后无法脱离当前请求在远端后台续跑与查询。",
        }),
        credential_storage: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref:
            "services/api/src/cloud-llm-driver.ts#L57-L61; tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "Authorization Bearer 密钥经 scrubSecretKey + redactSensitiveDiagnostics 全量脱敏，不泄露至异常文本与诊断日志（E1）。",
        }),
        clean_exit: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L432-L435",
          verified_at: AUDIT_TS_E1,
          notes: "finally 块确定性清理定时器与 AbortSignal 监听器，无悬挂句柄（E1）。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-01：缺少已获授权的外部供应商（OpenAI / DeepSeek / DashScope 等）测试 API Key 与调用预算授权，E2 未验证。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 5. cloud-anthropic-messages (Official Anthropic Messages HTTP API)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "cloud-anthropic-messages",
      display_name: "Anthropic Messages Model API (HTTP SSE)",
      vendor: "Anthropic",
      integration_channel: "official_model_api",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.official_model_api,
      native_office_agent: false,
      model_api_not_native_office_note:
        "严格声明：此连接器仅调用官方 Anthropic Messages 通用模型 HTTP API，不等同于本地 Claude Code CLI 或任何原生办公 Agent。",
      qualification_state: "mock_only",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["cloud-http", "self-hosted-http"]),
      adapter_version: "0.1.0",
      runtime_version: "cloud-llm-driver@0.1.0 (anthropic_messages 2023-06-01 SSE)",
      account_requirement:
        "需显式配置已获授权的 Anthropic `x-api-key` 与预算上限；默认模板无密钥。",
      probe_record: probeRecord({
        status: "mock_passed",
        evidence_scope: "E1",
        observed_at: AUDIT_TS_E1,
        environment:
          "Local Node 24 in-process HTTP SSE fetch mock (text/event-stream ReadableStream)",
        host_installed: null,
        host_authenticated: false,
        detected_version: "cloud-llm-driver@0.1.0",
        evidence_ref:
          "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
        notes:
          "对本机进程内 HTTP SSE 流式测试桩完成 `content_block_delta` 流式解析、错误帧处理、AbortController 取消与密钥脱敏验证（E1）；E2 阻塞于缺少外部 API Key。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "本地 HTTP SSE 服务测试通过（E1）；E2 需已授权 Anthropic API Key。",
          blocker: "BLK-01：缺少已获授权 Anthropic API Key 与预算授权。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L186-L246",
          verified_at: AUDIT_TS_E1,
          notes: "无状态 POST /messages 请求，不支持接管既有会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "通过本地 HTTP SSE 测试服务验证请求头（x-api-key、anthropic-version）与 SSRF 校验（E1）。",
          blocker: "BLK-01：缺少已获授权 Anthropic API Key。",
        }),
        streaming_output: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "`content_block_delta` / `text_delta` 增量解析与非流式 JSON 回退通过 E1。",
        }),
        completion_status: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "正常流结束与 `type: 'error'` 流内错误检测通过 E1。",
        }),
        resume_or_query: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L178-L298",
          verified_at: AUDIT_TS_E1,
          notes: "无状态 Messages 接口不支持外部任务 ID 查询或中断续接。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "AbortController 本地断流通过 E1；不保证撤销远端已消耗的输入/输出 token 费用。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref:
            "services/api/src/cloud-llm-driver.ts; tests/bc04-capabilities-and-adapter.test.ts#guard-enforcement",
          verified_at: AUDIT_TS_E1,
          notes: "纯云端模型 API 无本机文件访问权限；服务端强制以 422 拒绝。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts",
          verified_at: AUDIT_TS_E1,
          notes: "纯模型流式补全通道无原生审批回环。",
        }),
        usage_reporting: cell({
          status: "doc_declared",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L108-L158",
          verified_at: null,
          notes: "Anthropic 文档声明 message_start/message_delta 含 usage 字段，当前驱动尚未提取并返回实测用量。",
        }),
        background_execution: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts",
          verified_at: AUDIT_TS_E1,
          notes: "同步 HTTP 流受限于当前 API 进程生命周期，无远端后台任务调度。",
        }),
        credential_storage: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "tests/bc04-capabilities-and-adapter.test.ts#cloud-sse-e1",
          verified_at: AUDIT_TS_E1,
          notes: "异常路径对 `x-api-key` 实施双层脱敏（E1）。",
        }),
        clean_exit: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "cloud-llm-driver@0.1.0",
          evidence_ref: "services/api/src/cloud-llm-driver.ts#L432-L435",
          verified_at: AUDIT_TS_E1,
          notes: "finally 确定性清理超时句柄与中断监听（E1）。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-01：缺少已获授权的 Anthropic 测试 API Key 与调用预算授权，E2 未验证。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 6. workbuddy-office (Native Office Agent — UNVERIFIED / BLOCKED)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "workbuddy-office",
      display_name: "WorkBuddy（原生办公 Agent — 待核实）",
      vendor: "Tencent / WorkBuddy",
      integration_channel: "native_office_agent_sdk",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.native_office_agent_sdk,
      native_office_agent: true,
      model_api_not_native_office_note:
        "原生办公产品接入通道：必须核实 WorkBuddy 官方开放接口、产品版本与合作凭证；严禁以通用模型 API 冒充已接入。",
      qualification_state: "pending_qualification",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["cloud-vendor-openapi"]),
      adapter_version: "0.1.0-skeleton",
      runtime_version: "unverified-vendor-api",
      account_requirement:
        "缺官方开放 API 文档、合作应用 client_id/client_secret 与合法测试账号；严禁使用非官方抓包或规避授权方式。",
      probe_record: probeRecord({
        status: "unverified",
        evidence_scope: "E0",
        observed_at: AUDIT_TS_E1,
        environment: "Static code & qualification audit only (no vendor credentials)",
        host_installed: null,
        host_authenticated: false,
        detected_version: null,
        evidence_ref:
          "packages/runtime-extensions/src/index.ts#L96-L97; docs/botcamp/BC00/blockers.md#BLK-03",
        notes:
          "仅存在 pending_qualification 状态机骨架；真实产品形态、开放接口与授权资格均未核实，UI 与 API 一律阻断派发。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "尚未核实 WorkBuddy 官方创建任务 API 与 OAuth 范围。",
          blocker: "BLK-03：缺少官方开放接口文档、合作应用资质与测试账号。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L165",
          verified_at: null,
          notes: "无官方接管既有 WorkBuddy 会话的能力声明或验证。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "无官方接入凭证与接口实测；@botcamp/runtime-extensions 默认返回 403。",
          blocker: "BLK-03：缺少官方 OpenAPI 规范与合作应用凭证。",
        }),
        streaming_output: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L167-L169",
          verified_at: null,
          notes: "未核实厂商是否支持实时流或仅支持粗粒度轮询。",
        }),
        completion_status: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "终态枚举与错误码待官方接口核实。",
        }),
        resume_or_query: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L408-L462",
          verified_at: null,
          notes: "幂等查询骨架未经真实厂商端点验证。",
        }),
        cancel: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L174-L178",
          verified_at: null,
          notes: "未核实远端任务取消语义与终态回执。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L159",
          verified_at: null,
          notes: "无直接本机文件系统访问能力；云端产物导入亦未经官方 OAuth 范围核实。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L171",
          verified_at: null,
          notes: "未见官方原生审批回环接口。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "用量与计费归属字段待官方 API 核实。",
        }),
        background_execution: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "远端异步执行与回调机制未核实。",
        }),
        credential_storage: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "OAuth 令牌签发、刷新与撤权机制待官方合作资质到位后核实。",
        }),
        clean_exit: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "远端资源回收机制未核实。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-03：缺少 WorkBuddy 官方开放接口文档、合作应用资质、OAuth 客户端密钥与测试账号。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 7. qianwen-office (Native Office Agent — UNVERIFIED / BLOCKED)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "qianwen-office",
      display_name: "千问办公（原生办公 Agent — 待核实）",
      vendor: "Alibaba / Qwen Office",
      integration_channel: "native_office_agent_sdk",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.native_office_agent_sdk,
      native_office_agent: true,
      model_api_not_native_office_note:
        "严格区分：调用阿里云百炼/通义千问通用大模型 API（cloud-openai-compatible）绝不等同于接入“千问办公”原生办公 Agent！",
      qualification_state: "pending_qualification",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["cloud-vendor-openapi"]),
      adapter_version: "0.1.0-skeleton",
      runtime_version: "unverified-vendor-api",
      account_requirement:
        "需核实“千问办公”对应的实际产品名称、版本、官方开放接口与企业/个人测试账号。",
      probe_record: probeRecord({
        status: "unverified",
        evidence_scope: "E0",
        observed_at: AUDIT_TS_E1,
        environment: "Static code & qualification audit only (no vendor credentials)",
        host_installed: null,
        host_authenticated: false,
        detected_version: null,
        evidence_ref:
          "packages/runtime-extensions/src/index.ts#L96-L97; docs/botcamp/BC00/blockers.md#BLK-03",
        notes:
          "尚无官方开放接口核实记录与合作凭证；UI/API 强制展示 unverified_product 并拒绝派发任务。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "待核实官方任务创建 API；不可用通义千问 LLM 补全接口冒充。",
          blocker: "BLK-03：缺少千问办公官方 OpenAPI/OAuth 规范与测试账号。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L165",
          verified_at: null,
          notes: "不支持接管千问办公既有会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "未核实官方任务启动接口。",
          blocker: "BLK-03：缺少官方资质与测试账号。",
        }),
        streaming_output: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L167-L169",
          verified_at: null,
          notes: "未核实流式事件或轮询快照格式。",
        }),
        completion_status: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "终态定义待官方接口核实。",
        }),
        resume_or_query: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L408-L462",
          verified_at: null,
          notes: "幂等任务查询未经厂商真实接口验证。",
        }),
        cancel: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L174-L178",
          verified_at: null,
          notes: "远端取消支持范围未核实。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L159",
          verified_at: null,
          notes: "云端办公通道无直接本机磁盘访问权限；文档/云盘读写范围待官方 OAuth 核实。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L171",
          verified_at: null,
          notes: "无已核实的原生审批回调通道。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "用量计量接口未核实。",
        }),
        background_execution: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "云端异步任务状态同步未核实。",
        }),
        credential_storage: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "官方 OAuth2 令牌存储与刷新未核实。",
        }),
        clean_exit: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "远端会话清理未核实。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-03：缺少千问办公官方产品接入文档、合作应用资质、OAuth 密钥与测试账号。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 8. doubao-work (Native Office Agent — UNVERIFIED / BLOCKED)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "doubao-work",
      display_name: "豆包工作（原生办公 Agent — 待核实）",
      vendor: "ByteDance / Doubao",
      integration_channel: "native_office_agent_sdk",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.native_office_agent_sdk,
      native_office_agent: true,
      model_api_not_native_office_note:
        "严格区分：调用火山方舟 Doubao 通用模型 API（cloud-openai-compatible）绝不等同于接入“豆包工作”原生办公 Agent！",
      qualification_state: "pending_qualification",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["cloud-vendor-openapi"]),
      adapter_version: "0.1.0-skeleton",
      runtime_version: "unverified-vendor-api",
      account_requirement:
        "需核实“豆包工作”对应的实际产品、开放平台接口、OAuth 授权与测试账号。",
      probe_record: probeRecord({
        status: "unverified",
        evidence_scope: "E0",
        observed_at: AUDIT_TS_E1,
        environment: "Static code & qualification audit only (no vendor credentials)",
        host_installed: null,
        host_authenticated: false,
        detected_version: null,
        evidence_ref:
          "packages/runtime-extensions/src/index.ts#L96-L97; docs/botcamp/BC00/blockers.md#BLK-03",
        notes:
          "尚未核实官方开放接口与合作应用资格，UI/API 一律拒绝派发并禁止以通用模型演示替代。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "待核实官方任务创建 API；不可用豆包通用 LLM 接口冒充。",
          blocker: "BLK-03：缺少豆包工作官方开放接口与测试账号。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L165",
          verified_at: null,
          notes: "不支持接管豆包既有会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "官方启动接口未核实。",
          blocker: "BLK-03：缺少官方资质与测试账号。",
        }),
        streaming_output: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L167-L169",
          verified_at: null,
          notes: "流式/轮询输出格式未核实。",
        }),
        completion_status: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "终态定义未核实。",
        }),
        resume_or_query: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L408-L462",
          verified_at: null,
          notes: "幂等对账查询未经真实厂商接口验证。",
        }),
        cancel: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L174-L178",
          verified_at: null,
          notes: "远端取消语义未核实。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L159",
          verified_at: null,
          notes: "无直接本机文件系统访问能力。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L171",
          verified_at: null,
          notes: "无已核实的原生审批回调接口。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "用量归属与回执接口未核实。",
        }),
        background_execution: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "后台执行生命周期未核实。",
        }),
        credential_storage: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "官方 OAuth 令牌机制未核实。",
        }),
        clean_exit: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "远端清理行为未核实。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-03：缺少豆包工作官方开放接口文档、合作应用资质、OAuth 密钥与测试账号。",
      ]),
    }),

    // ------------------------------------------------------------------------
    // 9. qianwen-office-desktop (Desktop Automation — Explicit Fragility Listing)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "qianwen-office-desktop",
      display_name: "千问办公（桌面远控/自动化 — 待核实且高脆弱）",
      vendor: "Alibaba / Qwen Office Desktop",
      integration_channel: "desktop_automation",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.desktop_automation,
      native_office_agent: true,
      model_api_not_native_office_note:
        "桌面远控/自动化独立于云端 API，严禁继承云端取消或产物保证，也绝不能作为跨厂商“无缝接入”证明。",
      qualification_state: "pending_qualification",
      requires_local_runner: false,
      requires_desktop_online: true,
      target_platforms: Object.freeze(["darwin-desktop-unverified", "win32-desktop-unverified"]),
      adapter_version: "0.1.0-skeleton",
      runtime_version: "unverified-desktop-remote",
      account_requirement:
        "需官方桌面远控授权与目标桌面在线；当前无官方协议与测试账号，禁止使用非官方 UI 自动化绕过授权。",
      probe_record: probeRecord({
        status: "unverified",
        evidence_scope: "E0",
        observed_at: AUDIT_TS_E1,
        environment: "Static code & fragility audit only",
        host_installed: null,
        host_authenticated: false,
        detected_version: null,
        evidence_ref:
          "packages/runtime-extensions/src/index.ts#L173-L185; docs/botcamp/BC04/adapter-contract.md#desktop-automation",
        notes: "桌面模式显式隔离于云端模式，未验证前不可派发。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L173-L185",
          verified_at: null,
          notes: "桌面远控任务创建未核实。",
          blocker: "BLK-03：缺少官方桌面远控协议与测试环境。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L165",
          verified_at: null,
          notes: "禁止在未经核实的情况下接管用户正在操作的桌面窗口会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L173-L185",
          verified_at: null,
          notes: "依赖目标桌面在线与官方远控授权，未核实。",
        }),
        streaming_output: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L167-L169",
          verified_at: null,
          notes: "桌面端无可靠流式事件验证。",
        }),
        completion_status: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L173-L185",
          verified_at: null,
          notes: "锁屏或窗口遮挡可能导致终态未知。",
        }),
        resume_or_query: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L408-L462",
          verified_at: null,
          notes: "桌面离线时无法核对远端状态。",
        }),
        cancel: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L174-L178",
          verified_at: null,
          notes: "桌面远控取消契约明确不支持，严禁继承云端取消声明。",
        }),
        file_access: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L179-L185",
          verified_at: null,
          notes: "桌面文件导出依赖目标设备在线且无安全目录隔离验证。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L171",
          verified_at: null,
          notes: "无可靠原生审批回环。",
        }),
        usage_reporting: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "未核实。",
        }),
        background_execution: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "packages/runtime-extensions/src/index.ts#L228-L242",
          verified_at: null,
          notes: "桌面锁屏、休眠或切换窗口即中断，不支持可靠后台运行。",
        }),
        credential_storage: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "未核实。",
        }),
        clean_exit: cell({
          status: "unverified",
          evidence_scope: "E0",
          verified_version: "unverified",
          evidence_ref: "docs/botcamp/BC00/blockers.md#BLK-03",
          verified_at: null,
          notes: "桌面 GUI 异常退出后易残留未保存状态。",
        }),
      }),
      e2_blockers: Object.freeze([
        "BLK-03：缺少官方桌面远控授权与测试环境；桌面自动化存在高脆弱性，未验证前严禁开放。",
      ]),
      desktop_automation_risks: Object.freeze({
        supported_scope: "none_unverified（当前零支持范围，仅保留契约占位）",
        fragility_points: Object.freeze([
          "客户端版本升级导致的 UI 布局/控件树漂移",
          "操作系统辅助功能/录屏权限弹窗阻塞执行",
          "锁屏、屏保、休眠或焦点被用户切换导致中途失败",
          "无法原子化取消已触发的桌面鼠标/键盘副作用",
          "严禁继承云端模式的取消与产物导出能力声明",
        ]),
        seamless_integration_claim_forbidden: true,
      }),
    }),

    // ------------------------------------------------------------------------
    // 10. builtin-deterministic-wizard (Deterministic Setup Wizard — No LLM)
    // ------------------------------------------------------------------------
    Object.freeze({
      connector_id: "builtin-deterministic-wizard",
      display_name: "BotCamp 确定性设置向导（无模型依赖）",
      vendor: "BotCamp",
      integration_channel: "builtin_deterministic",
      integration_channel_label_zh:
        INTEGRATION_CHANNEL_LABELS_ZH.builtin_deterministic,
      native_office_agent: false,
      model_api_not_native_office_note:
        "平台内置确定性引导状态机，不调用任何大模型，也不伪装成已连接的 AI 助手。",
      qualification_state: "authorized_verified",
      requires_local_runner: false,
      requires_desktop_online: false,
      target_platforms: Object.freeze(["universal"]),
      adapter_version: "0.1.0",
      runtime_version: "botcamp-setup-machine@0.1.0",
      account_requirement: "无需第三方账号或 API 密钥；计费归属为 not_applicable。",
      probe_record: probeRecord({
        status: "mock_passed",
        evidence_scope: "E1",
        observed_at: AUDIT_TS_E1,
        environment: "In-process deterministic unit & integration suite",
        host_installed: true,
        host_authenticated: true,
        detected_version: "0.1.0",
        evidence_ref:
          "packages/agent-adapter/src/index.ts#L254-L429; tests/step8-live-oar-probe.test.ts#L316-L350",
        notes: "确定性设置状态机经 E1 自动化验证，严格拒绝未过探针前伪标就绪。",
      }),
      session_modes: Object.freeze({
        create_new_session: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L254-L296",
          verified_at: AUDIT_TS_E1,
          notes: "可随时启动、跳过与恢复设置向导，不依赖外部模型。",
        }),
        takeover_existing_session: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L254-L429",
          verified_at: AUDIT_TS_E1,
          notes: "仅管理 BotCamp 自身设置会话，不接管外部工具会话。",
        }),
      }),
      capabilities: Object.freeze({
        launch: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "tests/step8-live-oar-probe.test.ts#L316-L350",
          verified_at: AUDIT_TS_E1,
          notes: "进程内瞬时启动，不依赖网络或模型。",
        }),
        streaming_output: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L298-L325",
          verified_at: AUDIT_TS_E1,
          notes: "确定性模板同步返回，不伪造流式打字机动画。",
        }),
        completion_status: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L377-L428",
          verified_at: AUDIT_TS_E1,
          notes: "仅全部 5 项探针通过并注册 Bot 后才切换为 conversational_agent_ready。",
        }),
        resume_or_query: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L407-L428",
          verified_at: AUDIT_TS_E1,
          notes: "支持快照恢复当前步骤，切换设备自动失效旧设备绑定检查。",
        }),
        cancel: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L291-L296",
          verified_at: AUDIT_TS_E1,
          notes: "支持随时选择 browse_content_first 或 setup_later 跳过退出。",
        }),
        file_access: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L254-L429",
          verified_at: AUDIT_TS_E1,
          notes: "设置向导无本机文件读写权限。",
        }),
        approval_request: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L254-L429",
          verified_at: AUDIT_TS_E1,
          notes: "不执行外部副作用任务。",
        }),
        usage_reporting: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L298-L325",
          verified_at: AUDIT_TS_E1,
          notes: "零模型消耗（billing_mode = not_applicable）。",
        }),
        background_execution: cell({
          status: "unsupported",
          evidence_scope: "E0",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L254-L429",
          verified_at: AUDIT_TS_E1,
          notes: "纯前台同步交互状态机。",
        }),
        credential_storage: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L304-L311",
          verified_at: AUDIT_TS_E1,
          notes: "主动拦截聊天框内粘贴 API Key 或密码的行为，并脱敏诊断导出。",
        }),
        clean_exit: cell({
          status: "mock_passed",
          evidence_scope: "E1",
          verified_version: "botcamp-setup-machine@0.1.0",
          evidence_ref: "packages/agent-adapter/src/index.ts#L291-L296",
          verified_at: AUDIT_TS_E1,
          notes: "无外部子进程，跳过退出零残留。",
        }),
      }),
      e2_blockers: Object.freeze([]),
    }),
  ]);

// ============================================================================
// ConnectorCapabilityRegistry
// ============================================================================

export class ConnectorCapabilityRegistry {
  private readonly entries = new Map<string, ConnectorCapabilityEntry>();

  constructor(
    initialEntries: readonly ConnectorCapabilityEntry[] = DEFAULT_BC04_CONNECTOR_MATRIX,
  ) {
    for (const entry of initialEntries) {
      this.register(entry);
    }
  }

  register(entry: ConnectorCapabilityEntry): void {
    const issues = validateConnectorEntry(entry);
    if (issues.length > 0) {
      const details = issues
        .map((issue) => `${issue.connector_id}.${issue.field}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid connector capability entry: ${details}`);
    }
    this.entries.set(entry.connector_id, entry);
  }

  get(connectorId: string): ConnectorCapabilityEntry | undefined {
    return this.entries.get(connectorId);
  }

  getOrThrow(connectorId: string): ConnectorCapabilityEntry {
    const entry = this.entries.get(connectorId);
    if (!entry) {
      throw new BotCampCapabilityError({
        connectorId,
        action: "dispatch_task",
        capabilityStatus: "unknown_connector",
        evidenceScope: null,
        message: `Unknown connector "${connectorId}" is not registered in BC04 capability matrix.`,
        recoveryHint:
          "请先在设置页选择已登记的连接器，或核对 connector_id 拼写。",
      });
    }
    return entry;
  }

  list(): readonly ConnectorCapabilityEntry[] {
    return Object.freeze([...this.entries.values()]);
  }

  listByChannel(channel: IntegrationChannel): readonly ConnectorCapabilityEntry[] {
    return Object.freeze(
      [...this.entries.values()].filter(
        (entry) => entry.integration_channel === channel,
      ),
    );
  }

  listNativeOfficeAgents(): readonly ConnectorCapabilityEntry[] {
    return Object.freeze(
      [...this.entries.values()].filter((entry) => entry.native_office_agent),
    );
  }

  listModelApis(): readonly ConnectorCapabilityEntry[] {
    return Object.freeze(
      [...this.entries.values()].filter(
        (entry) => entry.integration_channel === "official_model_api",
      ),
    );
  }

  validateAll(): readonly MatrixValidationIssue[] {
    const allIssues: MatrixValidationIssue[] = [];
    for (const entry of this.entries.values()) {
      allIssues.push(...validateConnectorEntry(entry));
    }
    return Object.freeze(allIssues);
  }

  exportMatrixSnapshot(generatedAt = AUDIT_TS_E1): CapabilityMatrixSnapshot {
    return Object.freeze({
      schema_version: "1.0",
      task_id: "BC04",
      generated_at: generatedAt,
      allowed_statuses: BC_CAPABILITY_STATUSES,
      allowed_status_labels_zh: BC_CAPABILITY_STATUS_LABELS_ZH,
      capability_keys: BC_CAPABILITY_KEYS,
      integration_channels: INTEGRATION_CHANNELS,
      truthful_connection_badges: TRUTHFUL_CONNECTION_BADGES,
      connectors: this.list(),
    });
  }
}

export const DEFAULT_CONNECTOR_CAPABILITY_REGISTRY =
  new ConnectorCapabilityRegistry(DEFAULT_BC04_CONNECTOR_MATRIX);

// ============================================================================
// Server-Side Enforcement: assertConnectorActionAllowed & resolveTruthfulConnectionState
// ============================================================================

function isSessionModeAction(
  action: ConnectorGuardAction,
): action is BcSessionModeKey {
  return (
    action === "create_new_session" || action === "takeover_existing_session"
  );
}

function isCapabilityAction(
  action: ConnectorGuardAction,
): action is BcCapabilityKey {
  return (BC_CAPABILITY_KEYS as readonly string[]).includes(action);
}

function buildRecoveryHintForCell(
  entry: ConnectorCapabilityEntry,
  action: ConnectorGuardAction,
  capCell: CapabilityCell,
  executionMode: "live" | "simulation",
): string {
  if (entry.native_office_agent && entry.qualification_state !== "authorized_verified") {
    return `“${entry.display_name}”尚未取得官方合作接口资质与测试账号（当前状态：${capCell.status_label_zh}），严禁以通用模型 API 替代；请等待官方资质核实后再启用。`;
  }
  if (action === "takeover_existing_session") {
    return `连接器 "${entry.connector_id}" 不支持接管外部既有会话，请改用 create_new_session 新建 BotCamp 受控会话。`;
  }
  if (
    action === "file_access" &&
    entry.integration_channel === "official_model_api"
  ) {
    return `通用云端模型 API ("${entry.connector_id}") 无本机文件读写能力；如需操作工程文件，请改用经本机 Runner 隔离工作区受控运行的本地 CLI 连接器，或显式上传只读附件。`;
  }
  if (capCell.status === "mock_passed" && executionMode === "live") {
    return (
      capCell.blocker ??
      `能力 "${action}" 当前仅完成 E1 模拟通过，尚未完成授权环境 E2 真实通过；请先完成本机安装/登录或配置已授权密钥，或仅在显式 simulation 沙盒中演练。`
    );
  }
  return (
    capCell.blocker ??
    `连接器 "${entry.connector_id}" 的 "${action}" 能力当前为 ${capCell.status_label_zh}（${capCell.status}），不可执行此操作。`
  );
}

function evaluateCellOrThrow(
  entry: ConnectorCapabilityEntry,
  action: ConnectorGuardAction,
  capCell: CapabilityCell,
  executionMode: "live" | "simulation",
): ConnectorActionCheckResult {
  const isBuiltinDeterministic =
    entry.integration_channel === "builtin_deterministic" &&
    entry.qualification_state === "authorized_verified";

  if (
    capCell.status === "unsupported" ||
    capCell.status === "unverified" ||
    capCell.status === "doc_declared"
  ) {
    throw new BotCampCapabilityError({
      connectorId: entry.connector_id,
      action,
      capabilityStatus: capCell.status,
      evidenceScope: capCell.evidence_scope,
      message: `Connector "${entry.connector_id}" cannot perform "${action}" because capability status is "${capCell.status}" (${capCell.status_label_zh}).`,
      recoveryHint: buildRecoveryHintForCell(entry, action, capCell, executionMode),
    });
  }

  if (
    capCell.status === "mock_passed" &&
    executionMode === "live" &&
    !isBuiltinDeterministic
  ) {
    throw new BotCampCapabilityError({
      connectorId: entry.connector_id,
      action,
      capabilityStatus: capCell.status,
      evidenceScope: capCell.evidence_scope,
      message: `Connector "${entry.connector_id}" action "${action}" is only "mock_passed" (${capCell.evidence_scope}) and cannot execute in live mode without E2 verification.`,
      recoveryHint: buildRecoveryHintForCell(entry, action, capCell, executionMode),
    });
  }

  return Object.freeze({
    allowed: true,
    connector_id: entry.connector_id,
    action,
    execution_mode: executionMode,
    status: capCell.status,
    evidence_scope: capCell.evidence_scope,
    verified_version: capCell.verified_version,
    evidence_ref: capCell.evidence_ref,
  });
}

/**
 * Enforces BC04 server-side capability boundaries.
 * Throws `BotCampCapabilityError` (`statusCode: 422`, `code: "CONNECTOR_CAPABILITY_UNSUPPORTED"`)
 * whenever a caller attempts an unsupported, unverified, doc-only, mock-only-in-live,
 * or falsely conflated native-office action.
 */
export function assertConnectorActionAllowed(
  connectorId: string,
  action: ConnectorGuardAction,
  options?: AssertConnectorActionOptions,
): ConnectorActionCheckResult {
  const registry = options?.registry ?? DEFAULT_CONNECTOR_CAPABILITY_REGISTRY;
  const executionMode = options?.executionMode ?? "live";
  const entry = registry.get(connectorId);

  if (!entry) {
    throw new BotCampCapabilityError({
      connectorId,
      action,
      capabilityStatus: "unknown_connector",
      evidenceScope: null,
      message: `Connector "${connectorId}" is not registered in the BC04 capability matrix.`,
      recoveryHint:
        "请使用已登记的连接器 ID，禁止对未知或未核实的连接器发起执行。",
    });
  }

  // Strictly block disguising a generic Model API as a Native Office Agent!
  if (
    action === "claim_native_office_integration" ||
    options?.claimNativeOfficeAgent === true
  ) {
    if (!entry.native_office_agent) {
      const targetName = options?.requestedProductLabel ?? "原生办公 Agent";
      throw new BotCampCapabilityError({
        connectorId: entry.connector_id,
        action: "claim_native_office_integration",
        capabilityStatus: "unsupported",
        evidenceScope: "E0",
        message: `Connector "${entry.connector_id}" (${entry.integration_channel}) is NOT a native office agent and cannot be presented as "${targetName}".`,
        recoveryHint: entry.model_api_not_native_office_note,
      });
    }
    if (entry.qualification_state !== "authorized_verified") {
      throw new BotCampCapabilityError({
        connectorId: entry.connector_id,
        action: "claim_native_office_integration",
        capabilityStatus: "unverified",
        evidenceScope: "E0",
        message: `Native office agent "${entry.connector_id}" has qualification_state "${entry.qualification_state}" and is not verified for live claims.`,
        recoveryHint:
          "请先取得该办公产品的官方开放接口文档、合作应用资质及合法测试账号并完成 E2 验收。",
      });
    }
    return Object.freeze({
      allowed: true,
      connector_id: entry.connector_id,
      action: "claim_native_office_integration",
      execution_mode: executionMode,
      status: "real_passed",
      evidence_scope: "E2",
      verified_version: entry.runtime_version,
      evidence_ref: entry.probe_record.evidence_ref,
    });
  }

  // Unverified / pending_qualification / revoked native office agents are ALWAYS blocked from execution!
  if (
    entry.native_office_agent &&
    entry.qualification_state !== "authorized_verified"
  ) {
    const targetCell = isSessionModeAction(action)
      ? entry.session_modes[action]
      : isCapabilityAction(action)
        ? entry.capabilities[action]
        : entry.capabilities.launch;
    throw new BotCampCapabilityError({
      connectorId: entry.connector_id,
      action,
      capabilityStatus: targetCell.status,
      evidenceScope: targetCell.evidence_scope,
      message: `Unverified domestic/native office agent "${entry.connector_id}" (${entry.qualification_state}) is blocked from performing "${action}".`,
      recoveryHint: buildRecoveryHintForCell(
        entry,
        action,
        targetCell,
        executionMode,
      ),
    });
  }

  if (action === "dispatch_task") {
    evaluateCellOrThrow(
      entry,
      "create_new_session",
      entry.session_modes.create_new_session,
      executionMode,
    );
    return evaluateCellOrThrow(
      entry,
      "launch",
      entry.capabilities.launch,
      executionMode,
    );
  }

  if (isSessionModeAction(action)) {
    return evaluateCellOrThrow(
      entry,
      action,
      entry.session_modes[action],
      executionMode,
    );
  }

  return evaluateCellOrThrow(
    entry,
    action,
    entry.capabilities[action],
    executionMode,
  );
}

/**
 * Resolves a truthful UI/API connection badge strictly within the 6 allowed BC04 values:
 * `verified_ready | needs_login | not_installed | missing_api_key | runner_offline_unknown | unverified_product`.
 *
 * Hard invariants:
 * - NEVER returns `"connected"` (removed from schema completely).
 * - NEVER returns `"verified_ready"` when Runner is offline (`runnerOnline === false`).
 * - NEVER returns `"verified_ready"` when evidence is `mock_only`.
 * - NEVER returns `"verified_ready"` for `pending_qualification` domestic office agents.
 */
export function resolveTruthfulConnectionState(
  input: ConnectionStateResolutionInput,
  registry: ConnectorCapabilityRegistry = DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
): TruthfulConnectionState {
  const entry = registry.get(input.connectorId);
  const lastConfirmedAt = input.lastConfirmedAt ?? null;
  const detectedVersion = input.detectedVersion ?? null;

  if (!entry) {
    return Object.freeze({
      connector_id: input.connectorId,
      badge: "unverified_product",
      badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.unverified_product,
      integration_channel: "unknown",
      native_office_agent: false,
      can_dispatch_live: false,
      can_claim_connected: false,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion,
      reason: `连接器 "${input.connectorId}" 未在 BC04 能力矩阵中登记。`,
      recovery_hint: "请选择已登记并核实的连接器。",
    });
  }

  // 1. Unverified native office agents & desktop automation ALWAYS resolve to unverified_product
  if (
    entry.native_office_agent &&
    entry.qualification_state !== "authorized_verified"
  ) {
    return Object.freeze({
      connector_id: entry.connector_id,
      badge: "unverified_product",
      badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.unverified_product,
      integration_channel: entry.integration_channel,
      native_office_agent: true,
      can_dispatch_live: false,
      can_claim_connected: false,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion,
      reason: `“${entry.display_name}”处于 ${entry.qualification_state}，尚缺厂商官方开放接口资质与测试账号。`,
      recovery_hint:
        entry.e2_blockers[0] ??
        "等待官方接口核实与合作资质完成后开放；严禁以通用模型 API 冒充已接入。",
    });
  }

  // 2. Builtin deterministic setup wizard (no model / runner required)
  if (entry.integration_channel === "builtin_deterministic") {
    return Object.freeze({
      connector_id: entry.connector_id,
      badge: "verified_ready",
      badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.verified_ready,
      integration_channel: entry.integration_channel,
      native_office_agent: false,
      can_dispatch_live: true,
      can_claim_connected: true,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion ?? entry.runtime_version,
      reason: "内置确定性设置向导就绪（无模型依赖，可随时跳过）。",
      recovery_hint: "无需配置外部账号即可进入内容阅读或引导流程。",
    });
  }

  // 3. Authorized Local CLI via OAR (requires online Runner + installed CLI + live login)
  if (entry.integration_channel === "authorized_cli_oar") {
    if (input.runnerOnline === false) {
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "runner_offline_unknown",
        badge_label_zh:
          TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.runner_offline_unknown,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: input.verificationContext === "mock_only",
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion,
        reason:
          "本机 Runner 当前离线或心跳超时，无法获取最新实时确认（离线不自动等同于任务失败或已停止）。",
        recovery_hint:
          "请唤醒电脑并确认本机 BotCamp Runner 正在运行后再重新探测状态。",
      });
    }

    if (input.runtimeInstalled !== true) {
      const detail = input.probeFailureReason
        ? `（探测详情：${input.probeFailureReason}）`
        : "";
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "not_installed",
        badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.not_installed,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: input.verificationContext === "mock_only",
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion,
        reason: `本机未检测到可用可执行程序（${entry.display_name}）${detail}。`,
        recovery_hint:
          "请在本机安装对应官方 CLI 并确保其位于 PATH（如 ~/.local/bin 或 /opt/homebrew/bin）后重试探测。",
      });
    }

    if (input.authenticated !== true) {
      const detail = input.probeFailureReason
        ? `（${input.probeFailureReason}）`
        : "";
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "needs_login",
        badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.needs_login,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: input.verificationContext === "mock_only",
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion,
        reason: `已检测到本地 CLI（版本 ${detectedVersion ?? "unknown"}），但尚未确认有效登录态${detail}。`,
        recovery_hint:
          "请回到该工具原官方客户端或本机终端完成登录（切勿在聊天框粘贴密码或令牌），完成后点击重新探测。",
      });
    }

    if (input.verificationContext === "mock_only") {
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "unverified_product",
        badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.unverified_product,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: true,
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion,
        reason:
          "当前结果仅来自 E1 模拟测试（mock_only），严禁将其显示为真实已连接。",
        recovery_hint:
          "请在在线本机 Runner 上执行真实环境探测（live_probe）以确认 E2 可用性。",
      });
    }

    return Object.freeze({
      connector_id: entry.connector_id,
      badge: "verified_ready",
      badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.verified_ready,
      integration_channel: entry.integration_channel,
      native_office_agent: false,
      can_dispatch_live: true,
      can_claim_connected: true,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion ?? entry.probe_record.detected_version,
      reason: `本机 Runner 在线，已实测安装并确认登录（${detectedVersion ?? entry.runtime_version}）。`,
      recovery_hint: "可选择受控权限档位发起最小验证任务。",
    });
  }

  // 4. Official Model HTTP API (OpenAI-compatible / Anthropic Messages)
  if (entry.integration_channel === "official_model_api") {
    if (input.apiKeyConfigured !== true) {
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "missing_api_key",
        badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.missing_api_key,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: input.verificationContext === "mock_only",
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion ?? entry.runtime_version,
        reason:
          "尚未配置已获授权的模型 API 密钥；同时请注意该通道仅为通用模型 API，不等同于原生办公 Agent。",
        recovery_hint:
          "请在“我 / 设置”中由授权负责人填写供应商 API Key 并设置费用提醒上限，再执行真实连通性检查。",
      });
    }

    if (
      input.verificationContext === "mock_only" ||
      input.apiKeyLiveVerified !== true
    ) {
      return Object.freeze({
        connector_id: entry.connector_id,
        badge: "unverified_product",
        badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.unverified_product,
        integration_channel: entry.integration_channel,
        native_office_agent: false,
        can_dispatch_live: false,
        can_claim_connected: false,
        is_mock_only: input.verificationContext === "mock_only",
        last_confirmed_at: lastConfirmedAt,
        detected_version: detectedVersion ?? entry.runtime_version,
        reason:
          "已配置 API 密钥或仅通过本地模拟流测试（E1），尚未完成真实外部供应商端点的 E2 连通验证。",
        recovery_hint:
          "请在获得调用预算授权后执行一次最小真实 API 探活检查，验证通过后方可进入 verified_ready。",
      });
    }

    return Object.freeze({
      connector_id: entry.connector_id,
      badge: "verified_ready",
      badge_label_zh: TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.verified_ready,
      integration_channel: entry.integration_channel,
      native_office_agent: false,
      can_dispatch_live: true,
      can_claim_connected: true,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion ?? entry.runtime_version,
      reason:
        "已通过官方通用模型 API 真实连通校验（仅支持文本/结构化推理，不支持直接读写本机文件，也不等同于同名办公 Agent）。",
      recovery_hint: "如需本机文件修改能力，请改选本地受控 CLI 连接器。",
    });
  }

  // Fallback for any verified native_office_agent_sdk / desktop_automation
  if (entry.requires_desktop_online && input.desktopOnline === false) {
    return Object.freeze({
      connector_id: entry.connector_id,
      badge: "runner_offline_unknown",
      badge_label_zh:
        TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.runner_offline_unknown,
      integration_channel: entry.integration_channel,
      native_office_agent: entry.native_office_agent,
      can_dispatch_live: false,
      can_claim_connected: false,
      is_mock_only: false,
      last_confirmed_at: lastConfirmedAt,
      detected_version: detectedVersion,
      reason: "桌面远控目标设备当前离线，无法获取实时执行确认。",
      recovery_hint: "请保持目标桌面在线并处于解锁状态后重试。",
    });
  }

  return Object.freeze({
    connector_id: entry.connector_id,
    badge:
      input.authenticated === true && input.verificationContext !== "mock_only"
        ? "verified_ready"
        : "needs_login",
    badge_label_zh:
      input.authenticated === true && input.verificationContext !== "mock_only"
        ? TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.verified_ready
        : TRUTHFUL_CONNECTION_BADGE_LABELS_ZH.needs_login,
    integration_channel: entry.integration_channel,
    native_office_agent: entry.native_office_agent,
    can_dispatch_live:
      input.authenticated === true && input.verificationContext !== "mock_only",
    can_claim_connected:
      input.authenticated === true && input.verificationContext !== "mock_only",
    is_mock_only: input.verificationContext === "mock_only",
    last_confirmed_at: lastConfirmedAt,
    detected_version: detectedVersion,
    reason:
      input.authenticated === true
        ? "官方授权已核验就绪。"
        : "需完成厂商官方 OAuth 登录授权。",
    recovery_hint: "按官方 OAuth 引导完成登录并重新探测。",
  });
}

/**
 * Projects a live `@botcamp/oar-host` `ControlledRuntimeProbeSummary` into a
 * truthful BC04 `TruthfulConnectionState`.
 */
export function mapOarProbeToConnectionState(
  connectorId: string,
  probe: OarProbeSummaryLike | null,
  options?: {
    readonly runnerOnline?: boolean;
    readonly lastConfirmedAt?: string | null;
    readonly registry?: ConnectorCapabilityRegistry;
  },
): TruthfulConnectionState {
  const registry = options?.registry ?? DEFAULT_CONNECTOR_CAPABILITY_REGISTRY;

  if (options?.runnerOnline === false) {
    return resolveTruthfulConnectionState(
      {
        connectorId,
        runnerOnline: false,
        lastConfirmedAt: options.lastConfirmedAt ?? null,
        detectedVersion: probe?.detectedVersion ?? null,
        verificationContext: "live_probe",
      },
      registry,
    );
  }

  if (!probe) {
    return resolveTruthfulConnectionState(
      {
        connectorId,
        runnerOnline: true,
        runtimeInstalled: false,
        authenticated: false,
        lastConfirmedAt: options?.lastConfirmedAt ?? null,
        probeFailureReason: "no_probe_entry_returned",
        verificationContext: "live_probe",
      },
      registry,
    );
  }

  const failureReason = !probe.installed
    ? probe.installationReason ?? probe.installationKind
    : !probe.authenticated
      ? probe.authDetail ?? probe.authKind
      : null;

  return resolveTruthfulConnectionState(
    {
      connectorId,
      runnerOnline: true,
      runtimeInstalled: probe.installed,
      authenticated: probe.authenticated,
      lastConfirmedAt: options?.lastConfirmedAt ?? null,
      detectedVersion: probe.detectedVersion,
      probeFailureReason: failureReason,
      verificationContext: "live_probe",
    },
    registry,
  );
}

// ============================================================================
// AdapterContractGuard & E1 SimulatedContractAdapter
// ============================================================================

export class AdapterContractGuard {
  readonly registry: ConnectorCapabilityRegistry;

  constructor(
    registry: ConnectorCapabilityRegistry = DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  ) {
    this.registry = registry;
  }

  assertActionAllowed(
    connectorId: string,
    action: ConnectorGuardAction,
    options?: Omit<AssertConnectorActionOptions, "registry">,
  ): ConnectorActionCheckResult {
    return assertConnectorActionAllowed(connectorId, action, {
      ...options,
      registry: this.registry,
    });
  }

  resolveConnectionState(
    input: ConnectionStateResolutionInput,
  ): TruthfulConnectionState {
    return resolveTruthfulConnectionState(input, this.registry);
  }

  mapOarProbe(
    connectorId: string,
    probe: OarProbeSummaryLike | null,
    options?: {
      readonly runnerOnline?: boolean;
      readonly lastConfirmedAt?: string | null;
    },
  ): TruthfulConnectionState {
    return mapOarProbeToConnectionState(connectorId, probe, {
      ...options,
      registry: this.registry,
    });
  }

  /**
   * Wraps any `BcUnifiedAdapterContract` implementation so every lifecycle call
   * passes server-side BC04 capability enforcement before invoking the underlying adapter.
   */
  wrapAdapter(
    adapter: BcUnifiedAdapterContract,
    executionMode: "live" | "simulation" = "live",
  ): BcUnifiedAdapterContract {
    return Object.freeze({
      connector_id: adapter.connector_id,
      adapter_version: adapter.adapter_version,
      inspect: () => adapter.inspect(),
      createSession: async (input: BcAdapterCreateSessionInput) => {
        if (input.claim_native_office_agent === true) {
          this.assertActionAllowed(
            adapter.connector_id,
            "claim_native_office_integration",
            { executionMode, claimNativeOfficeAgent: true },
          );
        }
        this.assertActionAllowed(adapter.connector_id, input.session_mode, {
          executionMode,
        });
        this.assertActionAllowed(adapter.connector_id, "launch", {
          executionMode,
        });
        if (input.allow_file_access === true) {
          this.assertActionAllowed(adapter.connector_id, "file_access", {
            executionMode,
          });
        }
        return adapter.createSession(input);
      },
      resumeSession: async (executionId: string, nativeSessionId: string) => {
        this.assertActionAllowed(adapter.connector_id, "resume_or_query", {
          executionMode,
        });
        return adapter.resumeSession(executionId, nativeSessionId);
      },
      streamEvents: async (executionId: string) => {
        this.assertActionAllowed(adapter.connector_id, "streaming_output", {
          executionMode,
        });
        return adapter.streamEvents(executionId);
      },
      requestApproval: async (
        executionId: string,
        input: BcAdapterApprovalInput,
      ) => {
        this.assertActionAllowed(adapter.connector_id, "approval_request", {
          executionMode,
        });
        return adapter.requestApproval(executionId, input);
      },
      requestStop: async (executionId: string) => {
        this.assertActionAllowed(adapter.connector_id, "cancel", {
          executionMode,
        });
        return adapter.requestStop(executionId);
      },
      collectArtifacts: async (executionId: string) => {
        this.assertActionAllowed(adapter.connector_id, "completion_status", {
          executionMode,
        });
        return adapter.collectArtifacts(executionId);
      },
      reconcileAfterCrash: async (
        executionId: string,
        idempotencyKey: string,
      ) => {
        this.assertActionAllowed(adapter.connector_id, "resume_or_query", {
          executionMode,
        });
        return adapter.reconcileAfterCrash(executionId, idempotencyKey);
      },
    });
  }
}

interface SimulatedExecutionRecord {
  readonly handle: BcAdapterSessionHandle;
  readonly idempotencyKey: string;
  readonly events: BcAdapterEvent[];
  readonly artifacts: BcAdapterArtifact[];
  crashedWithoutReceipt: boolean;
  stoppedConfirmed: boolean;
  completed: boolean;
}

/**
 * Deterministic E1 mock adapter implementing the full 8-method `BcUnifiedAdapterContract`
 * (`inspect -> createSession -> resumeSession -> streamEvents -> requestApproval -> requestStop -> collectArtifacts -> reconcileAfterCrash`).
 *
 * Always flags `is_simulated: true` so E1 contract verification can never masquerade as E2 live support.
 */
export class SimulatedContractAdapter implements BcUnifiedAdapterContract {
  readonly connector_id: string;
  readonly adapter_version: string;
  private readonly guard: AdapterContractGuard;
  private readonly executions = new Map<string, SimulatedExecutionRecord>();
  private readonly byIdempotencyKey = new Map<string, string>();
  private runnerOnline: boolean;

  constructor(options: {
    readonly connector_id: string;
    readonly adapter_version?: string;
    readonly runnerOnline?: boolean;
    readonly guard?: AdapterContractGuard;
  }) {
    this.connector_id = options.connector_id;
    this.adapter_version = options.adapter_version ?? "0.2.0-sim";
    this.runnerOnline = options.runnerOnline ?? true;
    this.guard = options.guard ?? new AdapterContractGuard();
  }

  setRunnerOnline(online: boolean): void {
    this.runnerOnline = online;
  }

  simulateCrashWithoutReceipt(executionId: string): void {
    const rec = this.executions.get(executionId);
    if (rec) {
      rec.crashedWithoutReceipt = true;
    }
  }

  async inspect(): Promise<BcAdapterInspectResult> {
    await Promise.resolve();
    const entry = this.guard.registry.getOrThrow(this.connector_id);
    const now = new Date().toISOString();
    const state = this.guard.resolveConnectionState({
      connectorId: this.connector_id,
      runnerOnline: this.runnerOnline,
      runtimeInstalled: entry.requires_local_runner ? true : false,
      authenticated: true,
      apiKeyConfigured: entry.integration_channel === "official_model_api",
      apiKeyLiveVerified: false,
      lastConfirmedAt: now,
      detectedVersion: entry.probe_record.detected_version ?? entry.runtime_version,
      verificationContext: "mock_only",
    });
    return Object.freeze({
      connector_id: this.connector_id,
      connection_state: state,
      adapter_version: this.adapter_version,
      runtime_version: entry.runtime_version,
      observed_at: now,
      is_simulated: true,
    });
  }

  async createSession(
    input: BcAdapterCreateSessionInput,
  ): Promise<BcAdapterSessionHandle> {
    await Promise.resolve();
    // Idempotent return if same idempotency_key was already created
    const existingId = this.byIdempotencyKey.get(input.idempotency_key);
    if (existingId) {
      const existing = this.executions.get(existingId);
      if (existing) {
        return existing.handle;
      }
    }

    const now = new Date().toISOString();
    const executionId = `sim_exec_${randomUUID()}`;
    const nativeSessionId = `sim_native_${this.connector_id}_${randomUUID()}`;
    const sessionEpochId = `sim_epoch_${randomUUID()}`;

    const handle: BcAdapterSessionHandle = Object.freeze({
      execution_id: executionId,
      connector_id: this.connector_id,
      task_id: input.task_id,
      attempt_id: input.attempt_id,
      session_mode: input.session_mode,
      native_session_id: nativeSessionId,
      session_epoch_id: sessionEpochId,
      status: "running",
      created_at: now,
      is_simulated: true,
    });

    const artifactBody = `# Simulated E1 Output\nconnector=${this.connector_id}\nprompt=${input.prompt}\n`;
    const record: SimulatedExecutionRecord = {
      handle,
      idempotencyKey: input.idempotency_key,
      events: [
        Object.freeze({
          execution_id: executionId,
          seq: 1,
          kind: "started",
          summary: `Simulated ${this.connector_id} session started`,
          is_coarse_snapshot: false,
          occurred_at: now,
        }),
        Object.freeze({
          execution_id: executionId,
          seq: 2,
          kind: "text_delta",
          summary: "Received simulated output delta",
          text_delta: `Simulated reply for: ${input.prompt}`,
          is_coarse_snapshot: false,
          occurred_at: now,
        }),
        Object.freeze({
          execution_id: executionId,
          seq: 3,
          kind: "artifact_ready",
          summary: "Simulated artifact emitted",
          is_coarse_snapshot: false,
          occurred_at: now,
        }),
      ],
      artifacts: [
        Object.freeze({
          artifact_id: `sim_art_${randomUUID()}`,
          execution_id: executionId,
          filename: "bc04-simulated-summary.md",
          media_type: "text/markdown",
          byte_length: Buffer.byteLength(artifactBody, "utf8"),
          content_sha256: "e1_simulated_sha256_placeholder",
          version: 1,
          created_at: now,
        }),
      ],
      crashedWithoutReceipt: false,
      stoppedConfirmed: false,
      completed: false,
    };

    this.executions.set(executionId, record);
    this.byIdempotencyKey.set(input.idempotency_key, executionId);
    return handle;
  }

  async resumeSession(
    executionId: string,
    nativeSessionId: string,
  ): Promise<BcAdapterSessionHandle> {
    await Promise.resolve();
    const rec = this.executions.get(executionId);
    if (!rec || rec.handle.native_session_id !== nativeSessionId) {
      throw new BotCampCapabilityError({
        connectorId: this.connector_id,
        action: "resume_or_query",
        capabilityStatus: "unsupported",
        evidenceScope: "E1",
        message: `Tracked session "${executionId}" / "${nativeSessionId}" not found; refusing to silently create a blank session.`,
        recoveryHint:
          "请确认 native_session_id 是否由 BotCamp 创建；若需开始新任务，请显式调用 create_new_session。",
      });
    }
    return rec.handle;
  }

  async streamEvents(executionId: string): Promise<readonly BcAdapterEvent[]> {
    await Promise.resolve();
    const rec = this.executions.get(executionId);
    if (!rec) {
      throw new Error(`Simulated execution "${executionId}" not found.`);
    }
    return Object.freeze([...rec.events]);
  }

  async requestApproval(
    executionId: string,
    input: BcAdapterApprovalInput,
  ): Promise<BcAdapterApprovalResult> {
    await Promise.resolve();
    const rec = this.executions.get(executionId);
    if (!rec) {
      throw new Error(`Simulated execution "${executionId}" not found.`);
    }
    return Object.freeze({
      approval_id: input.approval_id,
      accepted: input.decision === "approve",
      mode: "platform_cooperative",
      note: `Recorded ${input.decision} bound to parameter_hash=${input.parameter_hash}.`,
    });
  }

  async requestStop(executionId: string): Promise<BcAdapterStopResult> {
    await Promise.resolve();
    const rec = this.executions.get(executionId);
    if (!rec) {
      throw new Error(`Simulated execution "${executionId}" not found.`);
    }
    const now = new Date().toISOString();
    if (!this.runnerOnline || rec.crashedWithoutReceipt) {
      return Object.freeze({
        execution_id: executionId,
        accepted: true,
        confirmed_stopped_by_executor: false,
        resulting_state: "stop_requested",
        side_effect_disclaimer:
          "执行端当前离线或未返回终止回执；状态保持 stop_requested，不伪报已停止，亦不表示撤销已写入文件或已发生模型费用。",
        recorded_at: now,
      });
    }
    rec.stoppedConfirmed = true;
    rec.events.push(
      Object.freeze({
        execution_id: executionId,
        seq: rec.events.length + 1,
        kind: "stopped",
        summary: "Simulated executor confirmed local process termination",
        is_coarse_snapshot: false,
        occurred_at: now,
      }),
    );
    return Object.freeze({
      execution_id: executionId,
      accepted: true,
      confirmed_stopped_by_executor: true,
      resulting_state: "stopped",
      side_effect_disclaimer:
        "已获模拟执行端退出确认；停止仅覆盖本地子进程，不代表撤销已写文件、已发消息或已发生第三方费用。",
      recorded_at: now,
    });
  }

  async collectArtifacts(
    executionId: string,
  ): Promise<readonly BcAdapterArtifact[]> {
    await Promise.resolve();
    const rec = this.executions.get(executionId);
    if (!rec) {
      throw new Error(`Simulated execution "${executionId}" not found.`);
    }
    return Object.freeze([...rec.artifacts]);
  }

  async reconcileAfterCrash(
    executionId: string,
    idempotencyKey: string,
  ): Promise<BcAdapterReconcileResult> {
    await Promise.resolve();
    const now = new Date().toISOString();
    const rec = this.executions.get(executionId);
    if (!rec || rec.idempotencyKey !== idempotencyKey) {
      return Object.freeze({
        execution_id: executionId,
        idempotency_key: idempotencyKey,
        state: "outcome_unknown",
        remote_execution_id: null,
        safe_to_auto_retry: false,
        reason:
          "未检索到与 idempotency_key 匹配的远端执行记录；禁止盲目自动重派有副作用任务，请人工核对。",
        verified_at: now,
      });
    }
    if (!this.runnerOnline || rec.crashedWithoutReceipt) {
      return Object.freeze({
        execution_id: executionId,
        idempotency_key: idempotencyKey,
        state: "outcome_unknown",
        remote_execution_id: rec.handle.native_session_id,
        safe_to_auto_retry: false,
        reason:
          "执行端崩溃或离线导致缺少终态回执；保持 outcome_unknown（待核对），等待执行端重连或人工确认。",
        verified_at: now,
      });
    }
    if (rec.stoppedConfirmed) {
      return Object.freeze({
        execution_id: executionId,
        idempotency_key: idempotencyKey,
        state: "stopped",
        remote_execution_id: rec.handle.native_session_id,
        safe_to_auto_retry: false,
        reason: "执行端已确认进程终止。",
        verified_at: now,
      });
    }
    return Object.freeze({
      execution_id: executionId,
      idempotency_key: idempotencyKey,
      state: rec.completed ? "delivered" : "running",
      remote_execution_id: rec.handle.native_session_id,
      safe_to_auto_retry: false,
      reason: rec.completed
        ? "已核对终态交付记录。"
        : "已关联既有执行句柄，仍在进行中，无需重复创建。",
      verified_at: now,
    });
  }
}
