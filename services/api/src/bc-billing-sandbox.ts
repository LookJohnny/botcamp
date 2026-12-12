import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

// ---------------------------------------------------------------------------
// Constants, Error Codes & Error Class
// ---------------------------------------------------------------------------

export const SANDBOX_REVENUE_RECOGNITION_CLASS =
  "sandbox_test_non_revenue" as const;

export const ALWAYS_ALLOWED_SAFETY_ACTIONS = Object.freeze([
  "stop_task",
  "revoke_grant",
  "status_receipt",
  "read_existing_history",
  "export_account_data",
] as const);

export type BcAlwaysAllowedSafetyAction =
  (typeof ALWAYS_ALLOWED_SAFETY_ACTIONS)[number];

export const SELF_HOSTED_CORE_ACTIONS = Object.freeze([
  ...ALWAYS_ALLOWED_SAFETY_ACTIONS,
  "chat_and_content",
  "local_runner_execute",
  "search_accessible_content",
  "manual_multi_agent_collab",
] as const);

export type BcPlanGuardedAction =
  | BcAlwaysAllowedSafetyAction
  | "chat_and_content"
  | "local_runner_execute"
  | "search_accessible_content"
  | "manual_multi_agent_collab"
  | "limited_comment"
  | "new_metered_cloud_task"
  | "new_cloud_storage_upload"
  | "public_cdn_distribution"
  | "team_member_edit"
  | "manage_billing"
  | "escalate_to_member";

export const BC_BILLING_ERROR_CODES = Object.freeze({
  BILLING_CONFIRMATION_REQUIRED: "BILLING_CONFIRMATION_REQUIRED",
  QUOTA_PAUSED_NO_AUTO_OVERAGE: "QUOTA_PAUSED_NO_AUTO_OVERAGE",
  GUEST_ROLE_ESCALATION_FORBIDDEN: "GUEST_ROLE_ESCALATION_FORBIDDEN",
  VAPORWARE_ENTITLEMENT_FORBIDDEN: "VAPORWARE_ENTITLEMENT_FORBIDDEN",
  REAL_PAYMENT_NOT_AUTHORIZED: "REAL_PAYMENT_NOT_AUTHORIZED",
  WEBHOOK_SIGNATURE_INVALID: "WEBHOOK_SIGNATURE_INVALID",
  WEBHOOK_IDEMPOTENCY_CONFLICT: "WEBHOOK_IDEMPOTENCY_CONFLICT",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  BILLING_ACCOUNT_NOT_FOUND: "BILLING_ACCOUNT_NOT_FOUND",
  SUBSCRIPTION_NOT_FOUND: "SUBSCRIPTION_NOT_FOUND",
  RESERVATION_NOT_FOUND: "RESERVATION_NOT_FOUND",
  RESERVATION_ALREADY_RESOLVED: "RESERVATION_ALREADY_RESOLVED",
  INVALID_BILLING_INPUT: "INVALID_BILLING_INPUT",
  PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED:
    "PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED",
} as const);

export type BcBillingErrorCode =
  (typeof BC_BILLING_ERROR_CODES)[keyof typeof BC_BILLING_ERROR_CODES];

export interface BcBillingErrorEnvelope {
  readonly error: {
    readonly code: BcBillingErrorCode;
    readonly message: string;
    readonly http_status: number;
    readonly correlation_id: string;
    readonly retryable: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export class BcBillingSandboxError extends Error {
  readonly code: BcBillingErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: BcBillingErrorCode,
    httpStatus: number,
    message: string,
    details?: Readonly<Record<string, unknown>>,
    retryable = false,
  ) {
    super(message);
    this.name = "BcBillingSandboxError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    if (details !== undefined) {
      this.details = Object.freeze({ ...details });
    }
  }

  toEnvelope(correlationId: string): BcBillingErrorEnvelope {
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

// ---------------------------------------------------------------------------
// Core Domain Types
// ---------------------------------------------------------------------------

export type BcDeploymentMode = "saas" | "private";
export type BcPlanId = "free" | "pro" | "team" | "self_hosted";
export type BcBillingCycle = "none" | "monthly" | "annual";
export type BcAccountKind = "personal" | "team";

export type BcSubscriptionStatus =
  | "active"
  | "trialing"
  | "past_due_grace"
  | "canceled_retention"
  | "expired"
  | "downgraded";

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

export type BcQuotaMetricKind =
  | "cloud_metered_units"
  | "storage_gb"
  | "public_cdn_distribution_gb";

export type BcQuotaReservationStatus =
  | "reserved"
  | "settled"
  | "released_failed"
  | "released_canceled"
  | "corrected";

export type BcTeamActorKind = "human" | "bot" | "service";

export type BcTeamMemberRole =
  | "owner"
  | "admin"
  | "member"
  | "read_only_guest"
  | "limited_comment_guest";

export type BcSandboxWebhookEventType =
  | "checkout.succeeded"
  | "payment.failed"
  | "payment.delayed_settled"
  | "subscription.upgraded"
  | "subscription.downgraded"
  | "subscription.canceled"
  | "seat.changed"
  | "trial.expired"
  | "refund.succeeded";

export type BcSandboxInvoiceKind =
  | "charge"
  | "upgrade_proration"
  | "seat_addition"
  | "refund"
  | "credit_adjustment";

export type BcSandboxInvoiceStatus =
  | "paid"
  | "failed"
  | "delayed_settled"
  | "refunded"
  | "partially_refunded"
  | "pending";

export type BcCostValuationBasis =
  | "verified_actual_invoice"
  | "parameterized_sensitivity_assumption"
  | "unknown";

// ---------------------------------------------------------------------------
// Configurable Entitlements Catalog Schema
// ---------------------------------------------------------------------------

export interface BcDeliveredCapability {
  readonly capability_id: string;
  readonly label_zh: string;
  readonly evidence_scope: string;
  readonly evidence_ref: string;
}

export interface BcProhibitedPaidPromise {
  readonly capability_id: string;
  readonly bc04_connector_id: string | null;
  readonly reason_zh: string;
}

export interface BcPlanPricingHypothesis {
  readonly currency: "CNY";
  readonly monthly_cny: number;
  readonly annual_cny: number;
  readonly monthly_amortized_cny: number;
  readonly billing_unit: "account" | "human_seat" | "instance";
  readonly min_seats: number;
  readonly price_status:
    | "baseline_free"
    | "unvalidated_hypothesis"
    | "core_free_hypothesis";
  readonly policy_status: string;
  readonly model_vendor_fees_included: boolean;
  readonly model_vendor_fee_note_zh: string;
  readonly optional_commercial_services?: readonly string[];
  readonly optional_commercial_pricing_mode?: string;
}

export interface BcPlanQuotaConfig {
  readonly quota_status: string;
  readonly enforces_saas_subscription_lockout: boolean;
  readonly cloud_metered_units_per_month: number | null;
  readonly storage_gb: number | null;
  readonly public_cdn_distribution_gb_per_month: number | null;
  readonly per_seat_pooled?: boolean;
  readonly max_paired_local_runners: number | null;
  readonly max_concurrent_cloud_tasks: number | null;
  readonly max_delegation_depth: number;
  readonly quota_warning_threshold_ratio: number;
  readonly quota_pause_threshold_ratio: number;
  readonly overage_policy: string;
  readonly post_cancellation_read_export_retention_days: number | null;
}

export interface BcSeatCountingPolicy {
  readonly billable_actor_kinds: readonly BcTeamActorKind[];
  readonly billable_roles: readonly BcTeamMemberRole[];
  readonly non_billable_actor_kinds: readonly BcTeamActorKind[];
  readonly non_billable_roles: readonly BcTeamMemberRole[];
  readonly deduplicate_by_human_within_team: boolean;
  readonly require_billing_admin_confirmation_on_seat_increase: boolean;
  readonly requires_pro_stacking_for_team_features: boolean;
  readonly personal_space_billed_separately: boolean;
  readonly guest_escalation_forbidden: boolean;
}

export interface BcDealOsEntitlementDescriptor {
  readonly local_byo_cli_wbs_and_compile_uncapped: true;
  readonly price_slot_parameterized: true;
  readonly active_public_intake_links_cap: number | null;
  readonly active_deal_rooms_cap: number | null;
  readonly escrow_vault_storage_cap_mb: number | null;
  readonly multi_tier_cpq_enabled: boolean;
  readonly change_order_and_escrow_enabled: boolean;
  readonly summary_zh: string;
}

export interface BcPlanEntitlementConfig {
  readonly plan_id: BcPlanId;
  readonly display_name_zh: string;
  readonly account_kinds: readonly BcAccountKind[];
  readonly pricing: BcPlanPricingHypothesis;
  readonly seat_counting_policy?: BcSeatCountingPolicy;
  readonly delivered_capabilities: readonly BcDeliveredCapability[];
  readonly configurable_quotas: BcPlanQuotaConfig;
  readonly deal_os_entitlements?: BcDealOsEntitlementDescriptor;
}

export interface BcEntitlementsConfig {
  readonly schema_version: string;
  readonly task_id: string;
  readonly updated_at: string;
  readonly timezone: string;
  readonly currency: "CNY";
  readonly evidence_scope: string;
  readonly notice_zh: string;
  readonly client_hardcoding_forbidden: boolean;
  readonly sandbox_guard: {
    readonly is_sandbox_default: true;
    readonly real_payment_authorized: false;
    readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
    readonly excluded_from_e4_revenue_dashboards: true;
  };
  readonly billing_modes_supported: readonly BcBillingMode[];
  readonly always_allowed_safety_and_exit_actions: readonly BcAlwaysAllowedSafetyAction[];
  readonly trial_policy: {
    readonly default_trial_days: number;
    readonly default_trial_quota_units: number;
    readonly auto_charge_on_trial_expiry: false;
    readonly post_expiry_behavior: string;
    readonly post_expiry_read_export_retention_days: number;
  };
  readonly public_distribution_policy: {
    readonly cost_owner: string;
    readonly charge_unauthorized_readers: false;
    readonly budget_attribution_authorizes_auto_overage: false;
    readonly auto_upgrade_plan_on_cap: false;
    readonly explicit_user_publish_consent_required: true;
    readonly auto_publish_private_chat_or_task_artifacts: false;
    readonly cap_reached_action: string;
  };
  readonly prohibited_unverified_paid_promises: readonly BcProhibitedPaidPromise[];
  readonly plans: Readonly<Record<BcPlanId, BcPlanEntitlementConfig>>;
}

export interface Bc04ConnectorSnapshotEntry {
  readonly connector_id: string;
  readonly native_office_agent: boolean;
  readonly qualification_state: string;
}

export interface Bc04CapabilitiesSnapshot {
  readonly connectors: readonly Bc04ConnectorSnapshotEntry[];
}

// ---------------------------------------------------------------------------
// Built-in Default Catalog (mirrors docs/botcamp/BC10/entitlements.json)
// ---------------------------------------------------------------------------

export const DEFAULT_ENTITLEMENTS_CONFIG: BcEntitlementsConfig = {
  schema_version: "1.0",
  task_id: "BC10",
  updated_at: "2026-12-06T00:00:00+08:00",
  timezone: "Asia/Shanghai",
  currency: "CNY",
  evidence_scope: "E0_E1_configurable_entitlement_catalog",
  notice_zh:
    "本文件将已交付能力与待验证价格/配额假设严格分离。Pro（¥39/月或¥390/年）与 Team（¥69/人/月或¥690/人/年）均为待验证报价假设；自托管核心免费为待验证可持续性假设。未在 BC04 通过真实验证的第三方原生办公 Agent 及无限资源承诺严禁进入收费权益。",
  client_hardcoding_forbidden: true,
  sandbox_guard: {
    is_sandbox_default: true,
    real_payment_authorized: false,
    revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
    excluded_from_e4_revenue_dashboards: true,
  },
  billing_modes_supported: [
    "not_applicable",
    "no_platform_charge",
    "external_unobserved",
    "platform_metered",
  ],
  always_allowed_safety_and_exit_actions: [
    "stop_task",
    "revoke_grant",
    "status_receipt",
    "read_existing_history",
    "export_account_data",
  ],
  trial_policy: {
    default_trial_days: 14,
    default_trial_quota_units: 300,
    auto_charge_on_trial_expiry: false,
    post_expiry_behavior:
      "downgrade_to_free_keep_read_export_and_safety_controls",
    post_expiry_read_export_retention_days: 90,
  },
  public_distribution_policy: {
    cost_owner: "publisher_or_team_budget",
    charge_unauthorized_readers: false,
    budget_attribution_authorizes_auto_overage: false,
    auto_upgrade_plan_on_cap: false,
    explicit_user_publish_consent_required: true,
    auto_publish_private_chat_or_task_artifacts: false,
    cap_reached_action: "throttle_or_pause_new_public_distribution_with_notice",
  },
  prohibited_unverified_paid_promises: [
    {
      capability_id: "native_office_agent_workbuddy",
      bc04_connector_id: "workbuddy-office",
      reason_zh:
        "BC04 状态为 pending_qualification / unverified，未获官方凭证与 E2 验证前禁止作为收费权益。",
    },
    {
      capability_id: "native_office_agent_qianwen_office",
      bc04_connector_id: "qianwen-office",
      reason_zh:
        "BC04 状态为 pending_qualification / unverified，未获官方凭证与 E2 验证前禁止作为收费权益。",
    },
    {
      capability_id: "native_office_agent_doubao_work",
      bc04_connector_id: "doubao-work",
      reason_zh:
        "BC04 状态为 pending_qualification / unverified，未获官方凭证与 E2 验证前禁止作为收费权益。",
    },
    {
      capability_id: "native_office_agent_qianwen_desktop_automation",
      bc04_connector_id: "qianwen-office-desktop",
      reason_zh:
        "BC04 状态为 pending_qualification / unverified 且高脆弱，禁止作为收费权益。",
    },
    {
      capability_id: "unlimited_model_calls",
      bc04_connector_id: null,
      reason_zh:
        "缺少实测成本基线，严禁承诺无限模型调用；平台订阅与第三方模型费用分开。",
    },
    {
      capability_id: "unlimited_storage",
      bc04_connector_id: null,
      reason_zh: "缺少压测与存储成本基线，严禁承诺无限存储。",
    },
    {
      capability_id: "unlimited_agent_concurrency",
      bc04_connector_id: null,
      reason_zh:
        "必须维持受控并发与委派层数上限（max_delegation_depth=1），严禁承诺无限 Agent 并发。",
    },
    {
      capability_id: "strict_zero_overage_third_party_vendor_spend",
      bc04_connector_id: null,
      reason_zh:
        "用户直付外部厂商的 external_unobserved 消费平台不可观测，不得宣称平台可严格零超支封顶第三方账单。",
    },
    {
      capability_id: "cloud_unattended_third_party_cli",
      bc04_connector_id: null,
      reason_zh:
        "本地受控 CLI 依赖本机 Runner 在线运行，尚未交付云端无人值守第三方 CLI 执行。",
    },
    {
      capability_id: "end_to_end_encryption",
      bc04_connector_id: null,
      reason_zh: "尚未实现并验证端到端加密（指南 §6.1），禁止写入权益承诺。",
    },
  ],
  plans: {
    free: {
      plan_id: "free",
      display_name_zh: "Free（免费基础版）",
      account_kinds: ["personal"],
      pricing: {
        currency: "CNY",
        monthly_cny: 0,
        annual_cny: 0,
        monthly_amortized_cny: 0,
        billing_unit: "account",
        min_seats: 1,
        price_status: "baseline_free",
        policy_status: "core_baseline",
        model_vendor_fees_included: false,
        model_vendor_fee_note_zh:
          "免费基础版 ¥0。第三方模型与本地 CLI 账号费用由用户直接向对应厂商承担（external_unobserved），不计入 BotCamp 收入或采购成本。",
      },
      delivered_capabilities: [
        {
          capability_id: "chat_and_content_reading",
          label_zh: "即时聊天、频道/广场阅读、收藏与检索（无需接入 Agent 即可使用）",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step3-rich-im-search-uploads.test.ts",
        },
        {
          capability_id: "manual_multi_agent_collaboration",
          label_zh: "手动多 Agent 协作与固定版本产物单层交接",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step2-multi-bot-handoff.test.ts",
        },
        {
          capability_id: "local_runner_and_deterministic_wizard",
          label_zh: "本地 Runner 连接控制与确定性设置向导（无模型亦可引导）",
          evidence_scope: "E1",
          evidence_ref:
            "docs/botcamp/BC04/capabilities.json#builtin-deterministic-wizard",
        },
        {
          capability_id: "stop_task",
          label_zh: "停止/取消任务（永不因配额耗尽或降级锁定）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "revoke_grant",
          label_zh: "撤销授权与成员移出（全入口即时生效，永不锁定）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "status_receipt",
          label_zh: "任务状态回执与离线实况查看（永不锁定）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "read_existing_history",
          label_zh: "基础历史记录与既有成果读取（保留期内永不锁定）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "export_account_data",
          label_zh: "账户完整 JSON 数据迁出导出（永不锁定）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
      ],
      configurable_quotas: {
        quota_status: "pilot_configurable_hypothesis",
        enforces_saas_subscription_lockout: true,
        cloud_metered_units_per_month: 100,
        storage_gb: 1,
        public_cdn_distribution_gb_per_month: 5,
        max_paired_local_runners: 1,
        max_concurrent_cloud_tasks: 1,
        max_delegation_depth: 1,
        quota_warning_threshold_ratio: 0.8,
        quota_pause_threshold_ratio: 1.0,
        overage_policy:
          "pause_new_metered_and_excess_distribution_no_auto_charge",
        post_cancellation_read_export_retention_days: 90,
      },
      deal_os_entitlements: {
        local_byo_cli_wbs_and_compile_uncapped: true,
        price_slot_parameterized: true,
        active_public_intake_links_cap: 3,
        active_deal_rooms_cap: 5,
        escrow_vault_storage_cap_mb: 100,
        multi_tier_cpq_enabled: true,
        change_order_and_escrow_enabled: true,
        summary_zh:
          "全档位本机 BYO-CLI 只读 WBS 探针与确定性报价编译不设平台推理次数限制；基础门神外链与客户合作空间容量按配置表参数化并事务级生效。",
      },
    },
    pro: {
      plan_id: "pro",
      display_name_zh: "Pro（个人进阶试点方案）",
      account_kinds: ["personal"],
      pricing: {
        currency: "CNY",
        monthly_cny: 39,
        annual_cny: 390,
        monthly_amortized_cny: 32.5,
        billing_unit: "account",
        min_seats: 1,
        price_status: "unvalidated_hypothesis",
        policy_status: "pilot_pricing_hypothesis",
        model_vendor_fees_included: false,
        model_vendor_fee_note_zh:
          "¥39/月或 ¥390/年（按 12 个月分摊 ¥32.50/月）仅为待验证价格假设；模型厂商调用费与第三方账号费用另计，不含无限模型调用。",
      },
      delivered_capabilities: [
        {
          capability_id: "chat_and_content_reading",
          label_zh: "包含 Free 全部基础聊天、内容阅读与收藏检索能力",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step3-rich-im-search-uploads.test.ts",
        },
        {
          capability_id: "manual_multi_agent_collaboration",
          label_zh: "手动多 Agent 协作与固定版本产物单层交接",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step2-multi-bot-handoff.test.ts",
        },
        {
          capability_id: "multi_device_local_runner_pairing",
          label_zh: "多台个人设备本地 Runner 配对与独立设备域隔离",
          evidence_scope: "E1",
          evidence_ref: "tests/bc05-bc06-isolation-and-idempotency.test.ts",
        },
        {
          capability_id: "higher_personal_cloud_and_distribution_quota",
          label_zh: "更充足的个人云计量额度、附件存储与公开分发预算上限（可配置）",
          evidence_scope: "E1",
          evidence_ref: "tests/bc10-entitlements-and-payment-sandbox.test.ts",
        },
        {
          capability_id: "stop_task",
          label_zh: "停止/取消任务（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "revoke_grant",
          label_zh: "撤销授权（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "status_receipt",
          label_zh: "状态回执查询（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "read_existing_history",
          label_zh: "既有历史与产物版本读取（保留期内永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "export_account_data",
          label_zh: "账户完整 JSON 数据迁出导出（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
      ],
      configurable_quotas: {
        quota_status: "pilot_configurable_hypothesis",
        enforces_saas_subscription_lockout: true,
        cloud_metered_units_per_month: 1000,
        storage_gb: 20,
        public_cdn_distribution_gb_per_month: 50,
        max_paired_local_runners: 5,
        max_concurrent_cloud_tasks: 3,
        max_delegation_depth: 1,
        quota_warning_threshold_ratio: 0.8,
        quota_pause_threshold_ratio: 1.0,
        overage_policy:
          "pause_new_metered_and_excess_distribution_no_auto_charge",
        post_cancellation_read_export_retention_days: 90,
      },
      deal_os_entitlements: {
        local_byo_cli_wbs_and_compile_uncapped: true,
        price_slot_parameterized: true,
        active_public_intake_links_cap: 10,
        active_deal_rooms_cap: 50,
        escrow_vault_storage_cap_mb: 5120,
        multi_tier_cpq_enabled: true,
        change_order_and_escrow_enabled: true,
        summary_zh:
          "全档位本机 BYO-CLI 推理不设平台次数限制；扩展多服务门神外链、三档 CPQ 合作空间、变更增补单与款清交付保险箱配额（价格槽位保持参数化开放）。",
      },
    },
    team: {
      plan_id: "team",
      display_name_zh: "Team（团队协作与治理试点方案）",
      account_kinds: ["team"],
      pricing: {
        currency: "CNY",
        monthly_cny: 69,
        annual_cny: 690,
        monthly_amortized_cny: 57.5,
        billing_unit: "human_seat",
        min_seats: 1,
        price_status: "unvalidated_hypothesis",
        policy_status: "pilot_pricing_hypothesis",
        model_vendor_fees_included: false,
        model_vendor_fee_note_zh:
          "¥69/真人席位/月或 ¥690/真人席位/年（分摊 ¥57.50/人/月，无最低席位数试点报价）仅为待验证价格假设；团队范围已购能力不要求成员叠加 Pro；个人私有空间权益与费用单独核算；模型费用另计。",
      },
      seat_counting_policy: {
        billable_actor_kinds: ["human"],
        billable_roles: ["member", "admin", "owner"],
        non_billable_actor_kinds: ["bot", "service"],
        non_billable_roles: ["read_only_guest", "limited_comment_guest"],
        deduplicate_by_human_within_team: true,
        require_billing_admin_confirmation_on_seat_increase: true,
        requires_pro_stacking_for_team_features: false,
        personal_space_billed_separately: true,
        guest_escalation_forbidden: true,
      },
      delivered_capabilities: [
        {
          capability_id: "chat_and_content_reading",
          label_zh: "包含 Free 全部基础聊天、内容与协作能力",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step3-rich-im-search-uploads.test.ts",
        },
        {
          capability_id: "shared_team_resource_domain_and_quota_pool",
          label_zh:
            "团队共享资源域、共享配额池与显式付款账户归属治理（can_charge 授权）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/resource-billing-contract.md",
        },
        {
          capability_id: "team_seat_governance_and_dedup",
          label_zh:
            "真人席位同团队跨频道去重计量、Bot/服务身份零席位、加席前计费管理员显式确认",
          evidence_scope: "E1",
          evidence_ref: "tests/bc10-entitlements-and-payment-sandbox.test.ts",
        },
        {
          capability_id: "free_guest_read_and_limited_comment",
          label_zh: "只读与受限评论访客免费（严禁绕过正式成员执行权限）",
          evidence_scope: "E1",
          evidence_ref: "tests/bc10-entitlements-and-payment-sandbox.test.ts",
        },
        {
          capability_id: "team_revocation_and_artifact_isolation",
          label_zh:
            "团队成员离职即时撤权（搜索/下载/派发/SSE 全入口阻断）与版本化批准",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "stop_task",
          label_zh: "停止/取消任务（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "revoke_grant",
          label_zh: "撤销授权与成员移出（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "status_receipt",
          label_zh: "状态回执查询（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "read_existing_history",
          label_zh: "既有历史与产物版本读取（保留期内永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "export_account_data",
          label_zh: "账户与团队完整 JSON 数据迁出导出（超额/降级/到期均永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
      ],
      configurable_quotas: {
        quota_status: "pilot_configurable_hypothesis",
        enforces_saas_subscription_lockout: true,
        cloud_metered_units_per_month: 1500,
        storage_gb: 30,
        public_cdn_distribution_gb_per_month: 100,
        per_seat_pooled: true,
        max_paired_local_runners: 5,
        max_concurrent_cloud_tasks: 5,
        max_delegation_depth: 1,
        quota_warning_threshold_ratio: 0.8,
        quota_pause_threshold_ratio: 1.0,
        overage_policy:
          "pause_new_metered_and_excess_distribution_no_auto_charge",
        post_cancellation_read_export_retention_days: 90,
      },
      deal_os_entitlements: {
        local_byo_cli_wbs_and_compile_uncapped: true,
        price_slot_parameterized: true,
        active_public_intake_links_cap: 50,
        active_deal_rooms_cap: 200,
        escrow_vault_storage_cap_mb: 20480,
        multi_tier_cpq_enabled: true,
        change_order_and_escrow_enabled: true,
        summary_zh:
          "全档位本机 BYO-CLI 推理不设平台次数限制；支持团队共享商机台账、主理人权限移交、多席位合作空间与托管资产治理（价格槽位保持参数化开放）。",
      },
    },
    self_hosted: {
      plan_id: "self_hosted",
      display_name_zh: "自托管（Self-Hosted / Private 核心软件免费）",
      account_kinds: ["personal", "team"],
      pricing: {
        currency: "CNY",
        monthly_cny: 0,
        annual_cny: 0,
        monthly_amortized_cny: 0,
        billing_unit: "instance",
        min_seats: 1,
        price_status: "core_free_hypothesis",
        policy_status: "unvalidated_sustainability_hypothesis",
        optional_commercial_services: [
          "managed_hosting",
          "operations_maintenance",
          "enterprise_implementation_support",
        ],
        optional_commercial_pricing_mode: "scoped_by_actual_delivery",
        model_vendor_fees_included: false,
        model_vendor_fee_note_zh:
          "自托管核心软件当前建议政策为 ¥0（可持续性仍待验证，不得据此擅自更改既有许可证或公开价格）；可选托管运维与企业实施支持按实际交付范围另行报价。",
      },
      delivered_capabilities: [
        {
          capability_id: "self_hosted_core_never_disabled",
          label_zh:
            "核心聊天、协作、本地 Runner、搜索与数据导出永不因缺少官方 SaaS 订阅而停用或降级",
          evidence_scope: "E1",
          evidence_ref: "tests/bc10-entitlements-and-payment-sandbox.test.ts",
        },
        {
          capability_id: "chat_and_content_reading",
          label_zh:
            "完整私有实例聊天、内容与权限隔离检索（默认关闭外部 SaaS 目录同步）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC00/current-state.md",
        },
        {
          capability_id: "manual_multi_agent_collaboration",
          label_zh: "手动多 Agent 协作与本地 Runner 受控执行",
          evidence_scope: "E1",
          evidence_ref: "tests/v09-step2-multi-bot-handoff.test.ts",
        },
        {
          capability_id: "stop_task",
          label_zh: "停止/取消任务（永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "revoke_grant",
          label_zh: "撤销授权与成员移出（永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "status_receipt",
          label_zh: "状态回执查询（永久可用）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "read_existing_history",
          label_zh: "既有历史与成果读取（实例持有者永久掌控）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
        {
          capability_id: "export_account_data",
          label_zh: "全量 JSON 数据迁出导出（永久不受 SaaS 配额限制）",
          evidence_scope: "E1",
          evidence_ref: "docs/botcamp/BC05/isolation-evidence.md",
        },
      ],
      configurable_quotas: {
        quota_status: "operator_managed",
        enforces_saas_subscription_lockout: false,
        cloud_metered_units_per_month: null,
        storage_gb: null,
        public_cdn_distribution_gb_per_month: null,
        max_paired_local_runners: null,
        max_concurrent_cloud_tasks: null,
        max_delegation_depth: 1,
        quota_warning_threshold_ratio: 0.8,
        quota_pause_threshold_ratio: 1.0,
        overage_policy: "operator_managed_never_locked_by_saas_plan",
        post_cancellation_read_export_retention_days: null,
      },
      deal_os_entitlements: {
        local_byo_cli_wbs_and_compile_uncapped: true,
        price_slot_parameterized: true,
        active_public_intake_links_cap: null,
        active_deal_rooms_cap: null,
        escrow_vault_storage_cap_mb: null,
        multi_tier_cpq_enabled: true,
        change_order_and_escrow_enabled: true,
        summary_zh:
          "私有自托管实例完整享有本机 BYO-CLI 推理、确定性商业编译器、变更增补单与交付物托管保险箱，容量由实例持有者自主管理，永不受 SaaS 套餐锁定。",
      },
    },
  },
};

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

export function roundCny(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function addDaysIso(baseIso: string, days: number): string {
  const baseMs = Date.parse(baseIso);
  const effectiveMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(effectiveMs + days * 24 * 60 * 60 * 1000).toISOString();
}

function toPeriodKey(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  const dt = Number.isFinite(parsed.getTime()) ? parsed : new Date();
  const year = String(dt.getUTCFullYear());
  const month = String(dt.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function isAlwaysAllowedSafetyAction(
  action: BcPlanGuardedAction,
): action is BcAlwaysAllowedSafetyAction {
  return (ALWAYS_ALLOWED_SAFETY_ACTIONS as readonly string[]).includes(action);
}

function isSelfHostedCoreAction(action: BcPlanGuardedAction): boolean {
  return (SELF_HOSTED_CORE_ACTIONS as readonly string[]).includes(action);
}

// ---------------------------------------------------------------------------
// Zero-Vaporware Entitlement Validator & Loader
// ---------------------------------------------------------------------------

const UNVERIFIED_VAPORWARE_PATTERNS: readonly RegExp[] = [
  /unlimited_/i,
  /unlimited\s+(model|storage|agent|concurrency|calls)/i,
  /workbuddy/i,
  /qianwen[-_]?office/i,
  /qwen[-_]?office/i,
  /doubao[-_]?work/i,
  /native_office_agent/i,
  /strict_zero_overage_third_party/i,
  /end_to_end_encryption/i,
];

export function assertNoVaporwarePaidEntitlements(
  config: BcEntitlementsConfig,
  bc04Capabilities?: Bc04CapabilitiesSnapshot,
): void {
  const prohibitedIds = new Set(
    config.prohibited_unverified_paid_promises.map((item) =>
      item.capability_id.toLowerCase(),
    ),
  );

  const unverifiedBc04ConnectorIds = new Set<string>();
  if (bc04Capabilities !== undefined) {
    for (const connector of bc04Capabilities.connectors) {
      if (
        connector.qualification_state !== "authorized_verified" &&
        connector.native_office_agent
      ) {
        unverifiedBc04ConnectorIds.add(connector.connector_id.toLowerCase());
      }
    }
  }

  for (const planId of ["pro", "team"] as const) {
    const plan = config.plans[planId];
    if (plan.pricing.price_status !== "unvalidated_hypothesis") {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
        422,
        `Paid plan "${planId}" must explicitly carry price_status="unvalidated_hypothesis".`,
        { plan_id: planId, price_status: plan.pricing.price_status },
      );
    }
    if (plan.pricing.model_vendor_fees_included) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
        422,
        `Paid plan "${planId}" must keep model vendor fees separate (model_vendor_fees_included=false).`,
        { plan_id: planId },
      );
    }

    for (const cap of plan.delivered_capabilities) {
      const capIdLower = cap.capability_id.toLowerCase();
      if (prohibitedIds.has(capIdLower)) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
          422,
          `Paid plan "${planId}" references prohibited unverified capability "${cap.capability_id}".`,
          { plan_id: planId, capability_id: cap.capability_id },
        );
      }
      for (const pattern of UNVERIFIED_VAPORWARE_PATTERNS) {
        if (pattern.test(cap.capability_id) || pattern.test(cap.label_zh)) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
            422,
            `Paid plan "${planId}" violates Zero Vaporware Rule via "${cap.capability_id}".`,
            {
              plan_id: planId,
              capability_id: cap.capability_id,
              matched_pattern: pattern.source,
            },
          );
        }
      }
      for (const connectorId of unverifiedBc04ConnectorIds) {
        if (
          capIdLower.includes(connectorId) ||
          cap.evidence_ref.toLowerCase().includes(connectorId)
        ) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
            422,
            `Paid plan "${planId}" cannot sell unverified BC04 native office agent "${connectorId}".`,
            { plan_id: planId, bc04_connector_id: connectorId },
          );
        }
      }
    }
  }

  // Self-hosted invariants
  const selfHosted = config.plans.self_hosted;
  if (
    selfHosted.pricing.policy_status !== "unvalidated_sustainability_hypothesis"
  ) {
    throw new BcBillingSandboxError(
      BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
      422,
      `Self-hosted plan must carry policy_status="unvalidated_sustainability_hypothesis".`,
      { policy_status: selfHosted.pricing.policy_status },
    );
  }
  if (selfHosted.configurable_quotas.enforces_saas_subscription_lockout) {
    throw new BcBillingSandboxError(
      BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
      422,
      "Self-hosted core must NEVER enforce SaaS subscription lockout.",
    );
  }

  // Every plan must preserve all 5 safety & exit actions
  for (const planId of ["free", "pro", "team", "self_hosted"] as const) {
    const capIds = new Set(
      config.plans[planId].delivered_capabilities.map((c) => c.capability_id),
    );
    for (const safetyAction of ALWAYS_ALLOWED_SAFETY_ACTIONS) {
      if (!capIds.has(safetyAction)) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.VAPORWARE_ENTITLEMENT_FORBIDDEN,
          422,
          `Plan "${planId}" must preserve mandatory safety/exit capability "${safetyAction}".`,
          { plan_id: planId, missing_capability: safetyAction },
        );
      }
    }
  }
}

export function loadEntitlementsConfig(
  entitlementsPath?: string,
  bc04Capabilities?: Bc04CapabilitiesSnapshot,
): BcEntitlementsConfig {
  let config: BcEntitlementsConfig = DEFAULT_ENTITLEMENTS_CONFIG;
  const candidatePath =
    entitlementsPath ??
    path.resolve(process.cwd(), "docs/botcamp/BC10/entitlements.json");
  if (fs.existsSync(candidatePath)) {
    const raw = fs.readFileSync(candidatePath, "utf8");
    const parsed = JSON.parse(raw) as BcEntitlementsConfig;
    const freeDealOs =
      parsed.plans.free.deal_os_entitlements ??
      DEFAULT_ENTITLEMENTS_CONFIG.plans.free.deal_os_entitlements;
    const proDealOs =
      parsed.plans.pro.deal_os_entitlements ??
      DEFAULT_ENTITLEMENTS_CONFIG.plans.pro.deal_os_entitlements;
    const teamDealOs =
      parsed.plans.team.deal_os_entitlements ??
      DEFAULT_ENTITLEMENTS_CONFIG.plans.team.deal_os_entitlements;
    const selfHostedDealOs =
      parsed.plans.self_hosted.deal_os_entitlements ??
      DEFAULT_ENTITLEMENTS_CONFIG.plans.self_hosted.deal_os_entitlements;
    config = {
      ...parsed,
      plans: {
        free: {
          ...parsed.plans.free,
          ...(freeDealOs !== undefined
            ? { deal_os_entitlements: freeDealOs }
            : {}),
        },
        pro: {
          ...parsed.plans.pro,
          ...(proDealOs !== undefined
            ? { deal_os_entitlements: proDealOs }
            : {}),
        },
        team: {
          ...parsed.plans.team,
          ...(teamDealOs !== undefined
            ? { deal_os_entitlements: teamDealOs }
            : {}),
        },
        self_hosted: {
          ...parsed.plans.self_hosted,
          ...(selfHostedDealOs !== undefined
            ? { deal_os_entitlements: selfHostedDealOs }
            : {}),
        },
      },
    };
  }
  assertNoVaporwarePaidEntitlements(config, bc04Capabilities);
  return config;
}

// ---------------------------------------------------------------------------
// Pure Seat Counting Engine (`computeBillableTeamSeats`)
// ---------------------------------------------------------------------------

const BILLABLE_TEAM_ROLES = new Set<BcTeamMemberRole>([
  "owner",
  "admin",
  "member",
]);

const GUEST_TEAM_ROLES = new Set<BcTeamMemberRole>([
  "read_only_guest",
  "limited_comment_guest",
]);

export interface BcTeamSeatMemberInput {
  readonly team_id: string;
  readonly actor_id: string;
  readonly human_identity_id?: string | null;
  readonly actor_kind: BcTeamActorKind;
  readonly role: BcTeamMemberRole;
  readonly channel_or_group_id?: string;
  readonly status?: "active" | "removed" | "suspended";
}

export interface BcBillableHumanSeatEntry {
  readonly human_key: string;
  readonly actor_ids: readonly string[];
  readonly roles: readonly BcTeamMemberRole[];
  readonly channels_or_groups: readonly string[];
  readonly raw_membership_count: number;
}

export interface BcExcludedBotOrServiceEntry {
  readonly actor_id: string;
  readonly actor_kind: "bot" | "service";
  readonly seat_count: 0;
  readonly subject_to_resource_quotas: true;
}

export interface BcExcludedGuestEntry {
  readonly actor_id: string;
  readonly role: "read_only_guest" | "limited_comment_guest";
  readonly seat_count: 0;
  readonly can_escalate_to_formal_member: false;
}

export interface BcBillableTeamSeatsResult {
  readonly team_id: string;
  readonly billable_seat_count: number;
  readonly billable_humans: readonly BcBillableHumanSeatEntry[];
  readonly excluded_bots_and_services: readonly BcExcludedBotOrServiceEntry[];
  readonly excluded_guests: readonly BcExcludedGuestEntry[];
  readonly excluded_inactive_count: number;
  readonly raw_active_membership_rows: number;
  readonly deduplicated_duplicate_entries: number;
}

/**
 * Computes billable Team human seats strictly per Guide §8.1 & BC10:
 * - Only active human members with `member` / `admin` / `owner` roles count as billable seats.
 * - `bot` actors, `service` identities, and `read_only_guest` / `limited_comment_guest` count as 0 seats.
 * - The same human appearing across multiple channels/groups/roles within the same team counts as EXACTLY 1 seat.
 */
export function computeBillableTeamSeats(
  members: readonly BcTeamSeatMemberInput[],
  explicitTeamId?: string,
): BcBillableTeamSeatsResult {
  const firstTeamId = members[0]?.team_id ?? "unknown_team";
  const teamId = explicitTeamId ?? firstTeamId;

  const billableMap = new Map<
    string,
    {
      actorIds: Set<string>;
      roles: Set<BcTeamMemberRole>;
      channels: Set<string>;
      rawCount: number;
    }
  >();
  const botsMap = new Map<string, "bot" | "service">();
  const guestsMap = new Map<
    string,
    "read_only_guest" | "limited_comment_guest"
  >();

  let excludedInactiveCount = 0;
  let rawActiveRows = 0;

  for (const entry of members) {
    if (entry.team_id !== teamId) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
        400,
        `Mixed team_id detected in computeBillableTeamSeats: expected "${teamId}", got "${entry.team_id}".`,
        { expected_team_id: teamId, actual_team_id: entry.team_id },
      );
    }

    const status = entry.status ?? "active";
    if (status !== "active") {
      excludedInactiveCount += 1;
      continue;
    }

    rawActiveRows += 1;

    if (entry.actor_kind === "bot" || entry.actor_kind === "service") {
      botsMap.set(entry.actor_id, entry.actor_kind);
      continue;
    }

    const humanKey =
      entry.human_identity_id !== undefined &&
      entry.human_identity_id !== null &&
      entry.human_identity_id.trim().length > 0
        ? entry.human_identity_id.trim()
        : entry.actor_id;

    if (BILLABLE_TEAM_ROLES.has(entry.role)) {
      const existing = billableMap.get(humanKey);
      const channel = entry.channel_or_group_id ?? "team_root";
      if (existing === undefined) {
        billableMap.set(humanKey, {
          actorIds: new Set([entry.actor_id]),
          roles: new Set([entry.role]),
          channels: new Set([channel]),
          rawCount: 1,
        });
      } else {
        existing.actorIds.add(entry.actor_id);
        existing.roles.add(entry.role);
        existing.channels.add(channel);
        existing.rawCount += 1;
      }
      // If a human already has a formal billable role in this team, do not also list as guest
      guestsMap.delete(humanKey);
      continue;
    }

    if (GUEST_TEAM_ROLES.has(entry.role)) {
      if (!billableMap.has(humanKey)) {
        const guestRole = entry.role as
          | "read_only_guest"
          | "limited_comment_guest";
        guestsMap.set(humanKey, guestRole);
      }
    }
  }

  const billableHumans: BcBillableHumanSeatEntry[] = [];
  let totalBillableRawRows = 0;
  for (const [humanKey, data] of billableMap.entries()) {
    totalBillableRawRows += data.rawCount;
    billableHumans.push({
      human_key: humanKey,
      actor_ids: [...data.actorIds].sort(),
      roles: [...data.roles].sort(),
      channels_or_groups: [...data.channels].sort(),
      raw_membership_count: data.rawCount,
    });
  }
  billableHumans.sort((a, b) => a.human_key.localeCompare(b.human_key));

  const excludedBotsAndServices: BcExcludedBotOrServiceEntry[] = [
    ...botsMap.entries(),
  ]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([actorId, actorKind]) => ({
      actor_id: actorId,
      actor_kind: actorKind,
      seat_count: 0 as const,
      subject_to_resource_quotas: true as const,
    }));

  const excludedGuests: BcExcludedGuestEntry[] = [...guestsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([actorId, role]) => ({
      actor_id: actorId,
      role,
      seat_count: 0 as const,
      can_escalate_to_formal_member: false as const,
    }));

  return {
    team_id: teamId,
    billable_seat_count: billableHumans.length,
    billable_humans: billableHumans,
    excluded_bots_and_services: excludedBotsAndServices,
    excluded_guests: excludedGuests,
    excluded_inactive_count: excludedInactiveCount,
    raw_active_membership_rows: rawActiveRows,
    deduplicated_duplicate_entries: Math.max(
      0,
      totalBillableRawRows - billableHumans.length,
    ),
  };
}

// ---------------------------------------------------------------------------
// Contribution Margin Engine (§8.3)
// ---------------------------------------------------------------------------

export interface BcCostLineInput {
  /** Verified actual invoice cost in CNY, or null when actual vendor/tax/channel rate is unknown. */
  readonly actual_cny: number | null;
  /** Optional parameterized sensitivity estimate in CNY for scenario modeling (never treated as verified actual). */
  readonly sensitivity_cny?: number;
  readonly valuation_basis: BcCostValuationBasis;
  readonly note?: string;
}

export interface BcUserDirectByokSpendInput {
  readonly amount_cny: number | null;
  readonly visibility:
    | "external_unobserved"
    | "user_reported_estimate"
    | "not_applicable";
  readonly note?: string;
}

export interface BcContributionAccountInput {
  readonly account_id: string;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly account_count?: number;
  readonly billable_human_seats?: number;
  /** Cash collected in this period (e.g. ¥390 for annual upfront, ¥39 for monthly). */
  readonly cash_collected_cny: number;
  /** Discounts applied to period gross billing. */
  readonly discount_cny?: number;
  /** Cash refunded in this period (positive number). */
  readonly refund_cny?: number;
  /**
   * Optional explicit amortized net revenue override for prorated/reconciled ledgers.
   * When omitted:
   * - free/self_hosted => 0
   * - annual => roundCny((cash_collected_cny - discount_cny - refund_cny) / 12)
   * - monthly => roundCny(cash_collected_cny - discount_cny - refund_cny)
   */
  readonly amortized_net_revenue_override_cny?: number;
  readonly tax: BcCostLineInput;
  readonly variable_costs: {
    readonly platform_paid_model_cost: BcCostLineInput;
    readonly compute_cost: BcCostLineInput;
    readonly storage_cost: BcCostLineInput;
    readonly distribution_cdn_cost: BcCostLineInput;
    readonly payment_channel_fee: BcCostLineInput;
    readonly support_labor_cost: BcCostLineInput;
    readonly retry_and_failure_cost: BcCostLineInput;
    readonly backup_and_monitoring_cost: BcCostLineInput;
    readonly export_egress_cost: BcCostLineInput;
  };
  readonly support_and_founder_labor_hours?: number;
  readonly user_direct_byok_spend?: BcUserDirectByokSpendInput;
  readonly quota_cap_or_guard_triggered?: string;
}

export interface BcAccountPeriodContribution {
  readonly account_id: string;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly account_count: number;
  readonly billable_human_seats: number;
  readonly cash_inflow_cny: number;
  readonly discount_cny: number;
  readonly refund_cny: number;
  readonly amortized_net_revenue_cny: number;
  readonly tax_actual_cny: number | null;
  readonly tax_sensitivity_cny: number;
  readonly variable_cost_actual_cny: number | null;
  readonly variable_cost_sensitivity_cny: number;
  readonly account_period_contribution_actual_cny: number | null;
  readonly account_period_contribution_sensitivity_cny: number;
  readonly support_and_founder_labor_hours: number;
  readonly external_user_direct_byok_spend: {
    readonly amount_cny: number | null;
    readonly visibility:
      | "external_unobserved"
      | "user_reported_estimate"
      | "not_applicable";
    readonly excluded_from_botcamp_revenue_and_cost: true;
  };
  readonly unknown_actual_cost_fields: readonly string[];
  readonly quota_cap_or_guard_triggered: string;
}

export interface BcPeriodContributionInput {
  readonly period_key: string;
  readonly scenario_id?: string;
  readonly scenario_name_zh?: string;
  readonly is_sandbox?: boolean;
  readonly evidence_scope?: "E0" | "E1" | "E2" | "E3" | "E4";
  readonly accounts: readonly BcContributionAccountInput[];
  readonly unallocated_shared_variable_cost: BcCostLineInput;
  readonly fixed_costs_separate?: {
    readonly fixed_rd_cny: BcCostLineInput;
    readonly fixed_ops_cny: BcCostLineInput;
    readonly cac_marketing_cny: BcCostLineInput;
  };
  readonly has_mature_renewal_data?: boolean;
  readonly has_attributable_acquisition_data?: boolean;
}

export interface BcPlatformContributionReport {
  readonly period_key: string;
  readonly scenario_id: string;
  readonly scenario_name_zh: string;
  readonly is_sandbox: boolean;
  readonly evidence_scope: "E0" | "E1" | "E2" | "E3" | "E4";
  readonly revenue_recognition_class:
    | typeof SANDBOX_REVENUE_RECOGNITION_CLASS
    | "external_verified_revenue";
  readonly account_contributions: readonly BcAccountPeriodContribution[];
  readonly platform_cash_inflow_cny: number;
  readonly platform_amortized_net_revenue_cny: number;
  readonly paid_accounts_variable_cost_actual_cny: number | null;
  readonly paid_accounts_variable_cost_sensitivity_cny: number;
  readonly free_accounts_variable_cost_actual_cny: number | null;
  readonly free_accounts_variable_cost_sensitivity_cny: number;
  /** Explicit breakdown line for Free-tier cost subsidy — ALREADY included in all_accounts_variable_cost, NEVER double-subtracted! */
  readonly free_tier_subsidy_actual_cny: number | null;
  readonly free_tier_subsidy_cny: number;
  readonly free_subsidy_double_deducted: false;
  readonly all_accounts_variable_cost_actual_cny: number | null;
  readonly all_accounts_variable_cost_sensitivity_cny: number;
  readonly unallocated_shared_variable_cost_actual_cny: number | null;
  readonly unallocated_shared_variable_cost_sensitivity_cny: number;
  readonly platform_period_contribution_actual_cny: number | null;
  readonly platform_period_contribution_sensitivity_cny: number;
  readonly platform_tax_actual_cny: number | null;
  readonly total_support_and_founder_labor_hours: number;
  readonly external_user_direct_byok_spend_summary: {
    readonly reported_estimate_total_cny: number;
    readonly unobserved_accounts_count: number;
    readonly excluded_from_botcamp_revenue_and_cost: true;
  };
  readonly fixed_costs_separate_note: {
    readonly is_net_profit: false;
    readonly fixed_rd_actual_cny: number | null;
    readonly fixed_ops_actual_cny: number | null;
    readonly cac_marketing_actual_cny: number | null;
  };
  readonly ltv_computable: boolean;
  readonly cac_computable: boolean;
  readonly unknown_actual_cost_fields: readonly string[];
  readonly profitability_verified: boolean;
}

function resolveSensitivityAmount(line: BcCostLineInput): number {
  if (line.actual_cny !== null) {
    return line.actual_cny;
  }
  return line.sensitivity_cny ?? 0;
}

function isVerifiedActualLine(line: BcCostLineInput): boolean {
  return (
    line.valuation_basis === "verified_actual_invoice" &&
    line.actual_cny !== null
  );
}

/**
 * Computes account-level and platform-level period contribution strictly per Guide §8.3:
 * - Account period contribution = amortized net revenue (net of discounts & refunds) - attributable variable cost
 * - Platform period contribution = platform net revenue - (paid + free accounts variable cost) - unallocated shared variable cost
 * - Keeps cash_inflow_cny vs amortized_net_revenue_cny strictly separate.
 * - Surfaces free_tier_subsidy_cny as an explicit breakdown without double-subtracting.
 * - Excludes user direct-to-vendor BYOK spend from BotCamp revenue & cost while surfacing it separately.
 * - Preserves `null` (unknown) whenever real vendor/tax/channel unit rates are unverified, never claiming verified profitability.
 */
export function computePeriodContribution(
  input: BcPeriodContributionInput,
): BcPlatformContributionReport {
  const isSandbox = input.is_sandbox ?? true;
  const evidenceScope = input.evidence_scope ?? "E1";
  const unknownFields = new Set<string>();

  const accountResults: BcAccountPeriodContribution[] = [];

  let platformCashInflow = 0;
  let platformAmortizedRevenue = 0;

  let paidSensitivityVarCost = 0;
  let paidActualVarCostSum = 0;
  let allPaidActualKnown = true;

  let freeSensitivityVarCost = 0;
  let freeActualVarCostSum = 0;
  let allFreeActualKnown = true;

  let platformTaxActualSum = 0;
  let allTaxActualKnown = true;

  let totalSupportHours = 0;
  let reportedByokTotal = 0;
  let unobservedByokAccounts = 0;

  for (const acct of input.accounts) {
    const accountCount = acct.account_count ?? 1;
    const billableSeats = acct.billable_human_seats ?? 1;
    const discountCny = acct.discount_cny ?? 0;
    const refundCny = acct.refund_cny ?? 0;

    // Cash inflow in period = gross billed minus discounts and cash refunds
    const cashInflow = roundCny(
      acct.cash_collected_cny - discountCny - refundCny,
    );

    // Amortized net revenue for this 1-month service period
    let amortizedNetRevenue: number;
    if (acct.amortized_net_revenue_override_cny !== undefined) {
      amortizedNetRevenue = roundCny(acct.amortized_net_revenue_override_cny);
    } else if (acct.plan_id === "free" || acct.plan_id === "self_hosted") {
      amortizedNetRevenue = 0;
    } else if (acct.billing_cycle === "annual") {
      amortizedNetRevenue = roundCny(
        (acct.cash_collected_cny - discountCny - refundCny) / 12,
      );
    } else {
      amortizedNetRevenue = roundCny(
        acct.cash_collected_cny - discountCny - refundCny,
      );
    }

    const acctUnknownFields: string[] = [];

    if (!isVerifiedActualLine(acct.tax)) {
      allTaxActualKnown = false;
      acctUnknownFields.push("tax");
      unknownFields.add(`${acct.account_id}.tax`);
    } else {
      platformTaxActualSum += acct.tax.actual_cny ?? 0;
    }

    const costEntries: readonly (readonly [string, BcCostLineInput])[] = [
      ["platform_paid_model_cost", acct.variable_costs.platform_paid_model_cost],
      ["compute_cost", acct.variable_costs.compute_cost],
      ["storage_cost", acct.variable_costs.storage_cost],
      ["distribution_cdn_cost", acct.variable_costs.distribution_cdn_cost],
      ["payment_channel_fee", acct.variable_costs.payment_channel_fee],
      ["support_labor_cost", acct.variable_costs.support_labor_cost],
      ["retry_and_failure_cost", acct.variable_costs.retry_and_failure_cost],
      [
        "backup_and_monitoring_cost",
        acct.variable_costs.backup_and_monitoring_cost,
      ],
      ["export_egress_cost", acct.variable_costs.export_egress_cost],
    ];

    let acctActualKnown = true;
    let acctActualVarSum = 0;
    let acctSensitivityVarSum = 0;

    for (const [fieldName, line] of costEntries) {
      acctSensitivityVarSum += resolveSensitivityAmount(line);
      if (isVerifiedActualLine(line)) {
        acctActualVarSum += line.actual_cny ?? 0;
      } else {
        acctActualKnown = false;
        acctUnknownFields.push(fieldName);
        unknownFields.add(`${acct.account_id}.${fieldName}`);
      }
    }

    const acctVarActual = acctActualKnown ? roundCny(acctActualVarSum) : null;
    const acctVarSensitivity = roundCny(acctSensitivityVarSum);

    const acctContributionActual =
      acctVarActual !== null
        ? roundCny(amortizedNetRevenue - acctVarActual)
        : null;
    const acctContributionSensitivity = roundCny(
      amortizedNetRevenue - acctVarSensitivity,
    );

    const laborHours = acct.support_and_founder_labor_hours ?? 0;
    totalSupportHours += laborHours;

    // User direct BYOK spend: strictly excluded from BotCamp revenue & cost, surfaced separately!
    const byokVisibility =
      acct.user_direct_byok_spend?.visibility ?? "not_applicable";
    const byokAmount = acct.user_direct_byok_spend?.amount_cny ?? null;
    if (byokVisibility === "external_unobserved") {
      unobservedByokAccounts += accountCount;
    } else if (
      byokVisibility === "user_reported_estimate" &&
      byokAmount !== null
    ) {
      reportedByokTotal += byokAmount;
    }

    platformCashInflow += cashInflow;
    platformAmortizedRevenue += amortizedNetRevenue;

    if (acct.plan_id === "free") {
      freeSensitivityVarCost += acctVarSensitivity;
      if (acctVarActual !== null) {
        freeActualVarCostSum += acctVarActual;
      } else {
        allFreeActualKnown = false;
      }
    } else {
      paidSensitivityVarCost += acctVarSensitivity;
      if (acctVarActual !== null) {
        paidActualVarCostSum += acctVarActual;
      } else {
        allPaidActualKnown = false;
      }
    }

    accountResults.push({
      account_id: acct.account_id,
      plan_id: acct.plan_id,
      billing_cycle: acct.billing_cycle,
      account_count: accountCount,
      billable_human_seats: billableSeats,
      cash_inflow_cny: cashInflow,
      discount_cny: roundCny(discountCny),
      refund_cny: roundCny(refundCny),
      amortized_net_revenue_cny: amortizedNetRevenue,
      tax_actual_cny: isVerifiedActualLine(acct.tax)
        ? roundCny(acct.tax.actual_cny ?? 0)
        : null,
      tax_sensitivity_cny: roundCny(resolveSensitivityAmount(acct.tax)),
      variable_cost_actual_cny: acctVarActual,
      variable_cost_sensitivity_cny: acctVarSensitivity,
      account_period_contribution_actual_cny: acctContributionActual,
      account_period_contribution_sensitivity_cny: acctContributionSensitivity,
      support_and_founder_labor_hours: roundCny(laborHours),
      external_user_direct_byok_spend: {
        amount_cny: byokAmount,
        visibility: byokVisibility,
        excluded_from_botcamp_revenue_and_cost: true,
      },
      unknown_actual_cost_fields: acctUnknownFields,
      quota_cap_or_guard_triggered:
        acct.quota_cap_or_guard_triggered ?? "none",
    });
  }

  const sharedActualKnown = isVerifiedActualLine(
    input.unallocated_shared_variable_cost,
  );
  if (!sharedActualKnown) {
    unknownFields.add("platform.unallocated_shared_variable_cost");
  }
  const sharedActual = sharedActualKnown
    ? roundCny(input.unallocated_shared_variable_cost.actual_cny ?? 0)
    : null;
  const sharedSensitivity = roundCny(
    resolveSensitivityAmount(input.unallocated_shared_variable_cost),
  );

  const paidActual = allPaidActualKnown ? roundCny(paidActualVarCostSum) : null;
  const freeActual = allFreeActualKnown ? roundCny(freeActualVarCostSum) : null;
  const allAccountsActual =
    paidActual !== null && freeActual !== null
      ? roundCny(paidActual + freeActual)
      : null;

  const paidSensitivity = roundCny(paidSensitivityVarCost);
  const freeSensitivity = roundCny(freeSensitivityVarCost);
  const allAccountsSensitivity = roundCny(paidSensitivity + freeSensitivity);

  const platformNetRev = roundCny(platformAmortizedRevenue);

  // NOTE: free_tier_subsidy_cny is ALREADY included inside allAccountsSensitivity (paid + free).
  // It is NEVER subtracted a second time!
  const platformContributionActual =
    allAccountsActual !== null && sharedActual !== null
      ? roundCny(platformNetRev - allAccountsActual - sharedActual)
      : null;
  const platformContributionSensitivity = roundCny(
    platformNetRev - allAccountsSensitivity - sharedSensitivity,
  );

  const unknownList = [...unknownFields].sort();

  const profitabilityVerified =
    !isSandbox &&
    evidenceScope === "E4" &&
    unknownList.length === 0 &&
    allTaxActualKnown &&
    platformContributionActual !== null &&
    platformContributionActual > 0;

  return {
    period_key: input.period_key,
    scenario_id: input.scenario_id ?? "custom_period",
    scenario_name_zh: input.scenario_name_zh ?? "自定义期间核算",
    is_sandbox: isSandbox,
    evidence_scope: evidenceScope,
    revenue_recognition_class: isSandbox
      ? SANDBOX_REVENUE_RECOGNITION_CLASS
      : "external_verified_revenue",
    account_contributions: accountResults,
    platform_cash_inflow_cny: roundCny(platformCashInflow),
    platform_amortized_net_revenue_cny: platformNetRev,
    paid_accounts_variable_cost_actual_cny: paidActual,
    paid_accounts_variable_cost_sensitivity_cny: paidSensitivity,
    free_accounts_variable_cost_actual_cny: freeActual,
    free_accounts_variable_cost_sensitivity_cny: freeSensitivity,
    free_tier_subsidy_actual_cny: freeActual,
    free_tier_subsidy_cny: freeSensitivity,
    free_subsidy_double_deducted: false,
    all_accounts_variable_cost_actual_cny: allAccountsActual,
    all_accounts_variable_cost_sensitivity_cny: allAccountsSensitivity,
    unallocated_shared_variable_cost_actual_cny: sharedActual,
    unallocated_shared_variable_cost_sensitivity_cny: sharedSensitivity,
    platform_period_contribution_actual_cny: platformContributionActual,
    platform_period_contribution_sensitivity_cny:
      platformContributionSensitivity,
    platform_tax_actual_cny: allTaxActualKnown
      ? roundCny(platformTaxActualSum)
      : null,
    total_support_and_founder_labor_hours: roundCny(totalSupportHours),
    external_user_direct_byok_spend_summary: {
      reported_estimate_total_cny: roundCny(reportedByokTotal),
      unobserved_accounts_count: unobservedByokAccounts,
      excluded_from_botcamp_revenue_and_cost: true,
    },
    fixed_costs_separate_note: {
      is_net_profit: false,
      fixed_rd_actual_cny:
        input.fixed_costs_separate !== undefined &&
        isVerifiedActualLine(input.fixed_costs_separate.fixed_rd_cny)
          ? roundCny(input.fixed_costs_separate.fixed_rd_cny.actual_cny ?? 0)
          : null,
      fixed_ops_actual_cny:
        input.fixed_costs_separate !== undefined &&
        isVerifiedActualLine(input.fixed_costs_separate.fixed_ops_cny)
          ? roundCny(input.fixed_costs_separate.fixed_ops_cny.actual_cny ?? 0)
          : null,
      cac_marketing_actual_cny:
        input.fixed_costs_separate !== undefined &&
        isVerifiedActualLine(input.fixed_costs_separate.cac_marketing_cny)
          ? roundCny(
              input.fixed_costs_separate.cac_marketing_cny.actual_cny ?? 0,
            )
          : null,
    },
    ltv_computable: input.has_mature_renewal_data === true,
    cac_computable: input.has_attributable_acquisition_data === true,
    unknown_actual_cost_fields: unknownList,
    profitability_verified: profitabilityVerified,
  };
}

function unknownCostLine(
  sensitivityCny: number,
  note: string,
): BcCostLineInput {
  return {
    actual_cny: null,
    sensitivity_cny: sensitivityCny,
    valuation_basis: "unknown",
    note,
  };
}

/**
 * Generates the 4 mandatory §8.3 unit-cost contribution scenarios:
 * 1) normal_usage (正常使用)
 * 2) maxed_plan_quota (用满套餐配额)
 * 3) viral_public_content_forwarding (公共内容被大量转发 — publisher cap triggered, zero reader charge, zero auto-overage)
 * 4) bulk_migration_or_export (集中迁移或数据导出)
 */
export function buildMandatoryFourScenarioContributionModels(
  periodKey = "2026-12",
): readonly BcPlatformContributionReport[] {
  // Scenario 1: normal_usage (正常使用)
  const normalUsage = computePeriodContribution({
    period_key: periodKey,
    scenario_id: "normal_usage",
    scenario_name_zh: "正常使用",
    is_sandbox: true,
    evidence_scope: "E1",
    unallocated_shared_variable_cost: unknownCostLine(
      18.0,
      "Unverified shared infra/observability variable pool; sensitivity assumes ¥18.00/mo for pilot cohort.",
    ),
    accounts: [
      {
        account_id: "cohort_free_normal_20accts",
        plan_id: "free",
        billing_cycle: "none",
        account_count: 20,
        billable_human_seats: 20,
        cash_collected_cny: 0,
        tax: unknownCostLine(0, "Free tier ¥0 revenue; tax N/A."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Free uses local Runner/BYOK."),
          compute_cost: unknownCostLine(8.0, "20 Free accts * ¥0.40 sensitivity."),
          storage_cost: unknownCostLine(2.0, "20 Free accts * ¥0.10 sensitivity."),
          distribution_cdn_cost: unknownCostLine(3.0, "Normal public reads."),
          payment_channel_fee: unknownCostLine(0, "No payment collected."),
          support_labor_cost: unknownCostLine(12.0, "0.2h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(1.2, "Retries/canceled tasks."),
          backup_and_monitoring_cost: unknownCostLine(2.0, "WAL backup & logs."),
          export_egress_cost: unknownCostLine(0.8, "Routine JSON exports."),
        },
        support_and_founder_labor_hours: 0.2,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
          note: "Users pay OpenAI/Anthropic/local CLI directly; excluded from BotCamp revenue & cost.",
        },
        quota_cap_or_guard_triggered: "none",
      },
      {
        account_id: "acct_pro_monthly_normal",
        plan_id: "pro",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 39,
        tax: unknownCostLine(2.34, "Real tax rate unknown; sensitivity models 6% VAT."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "BYOK separate; ¥0 platform proxy model."),
          compute_cost: unknownCostLine(2.8, "Normal cloud task orchestration."),
          storage_cost: unknownCostLine(0.9, "2 GB active storage sensitivity."),
          distribution_cdn_cost: unknownCostLine(0.8, "5 GB public share views."),
          payment_channel_fee: unknownCostLine(0.23, "Real channel rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(3.0, "0.05h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(0.35, "Normal retry overhead."),
          backup_and_monitoring_cost: unknownCostLine(0.5, "Snapshots & telemetry."),
          export_egress_cost: unknownCostLine(0.12, "Occasional artifact export."),
        },
        support_and_founder_labor_hours: 0.05,
        user_direct_byok_spend: {
          amount_cny: 45,
          visibility: "user_reported_estimate",
          note: "User direct vendor spend excluded from BotCamp P&L.",
        },
        quota_cap_or_guard_triggered: "none",
      },
      {
        account_id: "acct_pro_annual_normal",
        plan_id: "pro",
        billing_cycle: "annual",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 390,
        tax: unknownCostLine(1.95, "Real tax rate unknown; sensitivity models 6% VAT on amortized ¥32.50."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "BYOK separate."),
          compute_cost: unknownCostLine(2.8, "Normal cloud task orchestration."),
          storage_cost: unknownCostLine(0.9, "2 GB active storage sensitivity."),
          distribution_cdn_cost: unknownCostLine(0.8, "5 GB public share views."),
          payment_channel_fee: unknownCostLine(0.2, "Amortized 0.6% sensitivity on ¥390/12."),
          support_labor_cost: unknownCostLine(3.0, "0.05h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(0.35, "Normal retry overhead."),
          backup_and_monitoring_cost: unknownCostLine(0.5, "Snapshots & telemetry."),
          export_egress_cost: unknownCostLine(0.12, "Occasional artifact export."),
        },
        support_and_founder_labor_hours: 0.05,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered: "none",
      },
      {
        account_id: "acct_team_monthly_3seats_normal",
        plan_id: "team",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 207,
        tax: unknownCostLine(12.42, "Real tax rate unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Team uses BYOK/local Runner."),
          compute_cost: unknownCostLine(11.4, "3 seats normal multi-agent orchestration."),
          storage_cost: unknownCostLine(3.6, "12 GB shared artifacts."),
          distribution_cdn_cost: unknownCostLine(2.4, "15 GB team share traffic."),
          payment_channel_fee: unknownCostLine(1.24, "Real channel rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(15.0, "0.25h * ¥60/h founder/support sensitivity."),
          retry_and_failure_cost: unknownCostLine(1.5, "Task retries & verification."),
          backup_and_monitoring_cost: unknownCostLine(2.1, "Team snapshots & RLS audit logs."),
          export_egress_cost: unknownCostLine(0.46, "Periodic compliance export."),
        },
        support_and_founder_labor_hours: 0.25,
        user_direct_byok_spend: {
          amount_cny: 180,
          visibility: "user_reported_estimate",
        },
        quota_cap_or_guard_triggered: "none",
      },
      {
        account_id: "acct_team_annual_3seats_normal",
        plan_id: "team",
        billing_cycle: "annual",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 2070,
        tax: unknownCostLine(10.35, "Real tax rate unknown; 6% VAT on amortized ¥172.50."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Team uses BYOK/local Runner."),
          compute_cost: unknownCostLine(11.4, "3 seats normal multi-agent orchestration."),
          storage_cost: unknownCostLine(3.6, "12 GB shared artifacts."),
          distribution_cdn_cost: unknownCostLine(2.4, "15 GB team share traffic."),
          payment_channel_fee: unknownCostLine(1.04, "Amortized 0.6% sensitivity on ¥2070/12."),
          support_labor_cost: unknownCostLine(15.0, "0.25h * ¥60/h founder/support sensitivity."),
          retry_and_failure_cost: unknownCostLine(1.5, "Task retries & verification."),
          backup_and_monitoring_cost: unknownCostLine(2.1, "Team snapshots & RLS audit logs."),
          export_egress_cost: unknownCostLine(0.46, "Periodic compliance export."),
        },
        support_and_founder_labor_hours: 0.25,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered: "none",
      },
      {
        account_id: "acct_self_hosted_core_normal",
        plan_id: "self_hosted",
        billing_cycle: "none",
        account_count: 1,
        billable_human_seats: 5,
        cash_collected_cny: 0,
        tax: unknownCostLine(0, "Core software ¥0; commercial support not contracted."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Operator self-hosts."),
          compute_cost: unknownCostLine(0, "Operator infrastructure."),
          storage_cost: unknownCostLine(0, "Operator infrastructure."),
          distribution_cdn_cost: unknownCostLine(0, "Operator infrastructure."),
          payment_channel_fee: unknownCostLine(0, "No SaaS payment."),
          support_labor_cost: unknownCostLine(6.0, "0.1h community issue triage sensitivity."),
          retry_and_failure_cost: unknownCostLine(0, "Operator infrastructure."),
          backup_and_monitoring_cost: unknownCostLine(0, "Operator infrastructure."),
          export_egress_cost: unknownCostLine(0, "Operator infrastructure."),
        },
        support_and_founder_labor_hours: 0.1,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered: "self_hosted_never_locked",
      },
    ],
  });

  // Scenario 2: maxed_plan_quota (用满套餐配额)
  const maxedPlanQuota = computePeriodContribution({
    period_key: periodKey,
    scenario_id: "maxed_plan_quota",
    scenario_name_zh: "用满套餐配额",
    is_sandbox: true,
    evidence_scope: "E1",
    unallocated_shared_variable_cost: unknownCostLine(
      32.0,
      "Peak queue/monitoring shared variable overhead sensitivity.",
    ),
    accounts: [
      {
        account_id: "cohort_free_maxed_20accts",
        plan_id: "free",
        billing_cycle: "none",
        account_count: 20,
        billable_human_seats: 20,
        cash_collected_cny: 0,
        tax: unknownCostLine(0, "Free tier ¥0 revenue."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Free does not subsidize cloud model calls."),
          compute_cost: unknownCostLine(24.0, "20 Free accts hitting 100-unit cap then paused."),
          storage_cost: unknownCostLine(6.0, "20 GB total capped at 1 GB/acct."),
          distribution_cdn_cost: unknownCostLine(12.0, "100 GB total capped at 5 GB/acct."),
          payment_channel_fee: unknownCostLine(0, "No payment collected."),
          support_labor_cost: unknownCostLine(18.0, "0.3h * ¥60/h quota-help sensitivity."),
          retry_and_failure_cost: unknownCostLine(4.5, "Failed task retries before cap pause."),
          backup_and_monitoring_cost: unknownCostLine(3.5, "High-volume WAL backup."),
          export_egress_cost: unknownCostLine(2.0, "Exports after hitting 100% pause."),
        },
        support_and_founder_labor_hours: 0.3,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered:
          "quota_warning_80pct + quota_paused_100pct_no_auto_overage",
      },
      {
        account_id: "acct_pro_monthly_maxed",
        plan_id: "pro",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 39,
        tax: unknownCostLine(2.34, "Real tax unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Model vendor spend separate."),
          compute_cost: unknownCostLine(14.0, "Full 1000 cloud units consumed then paused."),
          storage_cost: unknownCostLine(3.2, "Full 20 GB storage cap."),
          distribution_cdn_cost: unknownCostLine(6.0, "Full 50 GB CDN cap."),
          payment_channel_fee: unknownCostLine(0.23, "Real rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(9.0, "0.15h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(2.4, "Heavy retry load before cap."),
          backup_and_monitoring_cost: unknownCostLine(1.5, "Full storage snapshot backup."),
          export_egress_cost: unknownCostLine(1.2, "Full archive export."),
        },
        support_and_founder_labor_hours: 0.15,
        user_direct_byok_spend: {
          amount_cny: 260,
          visibility: "user_reported_estimate",
        },
        quota_cap_or_guard_triggered:
          "quota_warning_80pct + quota_paused_100pct_no_auto_overage",
      },
      {
        account_id: "acct_pro_annual_maxed",
        plan_id: "pro",
        billing_cycle: "annual",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 390,
        tax: unknownCostLine(1.95, "Real tax unknown; 6% VAT on ¥32.50."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Model vendor spend separate."),
          compute_cost: unknownCostLine(14.0, "Full 1000 cloud units consumed then paused."),
          storage_cost: unknownCostLine(3.2, "Full 20 GB storage cap."),
          distribution_cdn_cost: unknownCostLine(6.0, "Full 50 GB CDN cap."),
          payment_channel_fee: unknownCostLine(0.2, "Amortized 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(9.0, "0.15h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(2.4, "Heavy retry load before cap."),
          backup_and_monitoring_cost: unknownCostLine(1.5, "Full storage snapshot backup."),
          export_egress_cost: unknownCostLine(1.2, "Full archive export."),
        },
        support_and_founder_labor_hours: 0.15,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered:
          "quota_warning_80pct + quota_paused_100pct_no_auto_overage (negative sensitivity margin -> tune quota before scale-up)",
      },
      {
        account_id: "acct_team_monthly_3seats_maxed",
        plan_id: "team",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 207,
        tax: unknownCostLine(12.42, "Real tax unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Model vendor spend separate."),
          compute_cost: unknownCostLine(54.0, "Full 4500 pooled units consumed then paused."),
          storage_cost: unknownCostLine(14.4, "Full 90 GB pooled storage cap."),
          distribution_cdn_cost: unknownCostLine(36.0, "Full 300 GB pooled CDN cap."),
          payment_channel_fee: unknownCostLine(1.24, "Real rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(30.0, "0.5h * ¥60/h founder/support sensitivity."),
          retry_and_failure_cost: unknownCostLine(8.5, "Heavy multi-agent retries."),
          backup_and_monitoring_cost: unknownCostLine(6.5, "90 GB backup & telemetry."),
          export_egress_cost: unknownCostLine(4.5, "Full team export."),
        },
        support_and_founder_labor_hours: 0.5,
        user_direct_byok_spend: {
          amount_cny: 900,
          visibility: "user_reported_estimate",
        },
        quota_cap_or_guard_triggered:
          "quota_warning_80pct + quota_paused_100pct_no_auto_overage",
      },
      {
        account_id: "acct_team_annual_3seats_maxed",
        plan_id: "team",
        billing_cycle: "annual",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 2070,
        tax: unknownCostLine(10.35, "Real tax unknown; 6% VAT on ¥172.50."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Model vendor spend separate."),
          compute_cost: unknownCostLine(54.0, "Full 4500 pooled units consumed then paused."),
          storage_cost: unknownCostLine(14.4, "Full 90 GB pooled storage cap."),
          distribution_cdn_cost: unknownCostLine(36.0, "Full 300 GB pooled CDN cap."),
          payment_channel_fee: unknownCostLine(1.04, "Amortized 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(30.0, "0.5h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(8.5, "Heavy multi-agent retries."),
          backup_and_monitoring_cost: unknownCostLine(6.5, "90 GB backup & telemetry."),
          export_egress_cost: unknownCostLine(4.5, "Full team export."),
        },
        support_and_founder_labor_hours: 0.5,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered:
          "quota_warning_80pct + quota_paused_100pct_no_auto_overage",
      },
    ],
  });

  // Scenario 3: viral_public_content_forwarding (公共内容被大量转发)
  // Publisher/team budget cap triggers pause/throttle on excess CDN egress — ZERO reader charge, ZERO auto-overage!
  const viralPublicForwarding = computePeriodContribution({
    period_key: periodKey,
    scenario_id: "viral_public_content_forwarding",
    scenario_name_zh: "公共内容被大量转发",
    is_sandbox: true,
    evidence_scope: "E1",
    unallocated_shared_variable_cost: unknownCostLine(
      26.0,
      "Abuse-rate-limiter & WAF spike shared variable sensitivity.",
    ),
    accounts: [
      {
        account_id: "acct_free_viral_publisher",
        plan_id: "free",
        billing_cycle: "none",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 0,
        tax: unknownCostLine(0, "Free publisher ¥0 revenue."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Public artifact read requires no model."),
          compute_cost: unknownCostLine(1.2, "Edge cache miss & moderation checks."),
          storage_cost: unknownCostLine(0.15, "Published attachment storage."),
          distribution_cdn_cost: unknownCostLine(0.6, "5 GB publisher cap hit -> excess paused (readers NOT charged)."),
          payment_channel_fee: unknownCostLine(0, "No overage charge authorized."),
          support_labor_cost: unknownCostLine(6.0, "0.1h viral cap support inquiry."),
          retry_and_failure_cost: unknownCostLine(0.4, "Rate-limit 429/402 rejections."),
          backup_and_monitoring_cost: unknownCostLine(0.45, "Traffic spike logs."),
          export_egress_cost: unknownCostLine(0.1, "Author archive export."),
        },
        support_and_founder_labor_hours: 0.1,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "not_applicable",
        },
        quota_cap_or_guard_triggered:
          "public_distribution_budget_capped_5gb_no_reader_charge_no_auto_overage",
      },
      {
        account_id: "acct_pro_monthly_viral_publisher",
        plan_id: "pro",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 39,
        tax: unknownCostLine(2.34, "Real tax unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "No model calls on read."),
          compute_cost: unknownCostLine(3.2, "Preview & share link verification."),
          storage_cost: unknownCostLine(1.0, "Shared artifacts storage."),
          distribution_cdn_cost: unknownCostLine(6.0, "50 GB publisher cap hit -> excess paused (no auto-upgrade)."),
          payment_channel_fee: unknownCostLine(0.23, "Real rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(9.0, "0.15h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(0.9, "Burst throttle handling."),
          backup_and_monitoring_cost: unknownCostLine(0.8, "Abuse & traffic monitoring."),
          export_egress_cost: unknownCostLine(0.2, "Publisher export."),
        },
        support_and_founder_labor_hours: 0.15,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered:
          "public_distribution_budget_capped_50gb_no_reader_charge_no_auto_overage",
      },
      {
        account_id: "acct_team_monthly_3seats_viral_publisher",
        plan_id: "team",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 207,
        tax: unknownCostLine(12.42, "Real tax unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "No model calls on public read."),
          compute_cost: unknownCostLine(12.0, "Team share previews & abuse guard."),
          storage_cost: unknownCostLine(4.5, "Published assets."),
          distribution_cdn_cost: unknownCostLine(36.0, "300 GB team cap hit -> excess paused (no auto-overage, readers free)."),
          payment_channel_fee: unknownCostLine(1.24, "Real rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(18.0, "0.3h * ¥60/h sensitivity."),
          retry_and_failure_cost: unknownCostLine(2.8, "Burst throttling."),
          backup_and_monitoring_cost: unknownCostLine(3.2, "Audit & CDN metrics."),
          export_egress_cost: unknownCostLine(0.6, "Team export."),
        },
        support_and_founder_labor_hours: 0.3,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "external_unobserved",
        },
        quota_cap_or_guard_triggered:
          "public_distribution_budget_capped_300gb_no_reader_charge_no_auto_overage",
      },
    ],
  });

  // Scenario 4: bulk_migration_or_export (集中迁移或数据导出)
  // Full export is ALWAYS allowed even on free/canceled/downgraded/over-quota accounts!
  const bulkMigrationOrExport = computePeriodContribution({
    period_key: periodKey,
    scenario_id: "bulk_migration_or_export",
    scenario_name_zh: "集中迁移或数据导出",
    is_sandbox: true,
    evidence_scope: "E1",
    unallocated_shared_variable_cost: unknownCostLine(
      24.0,
      "Export worker queue & snapshot I/O shared variable sensitivity.",
    ),
    accounts: [
      {
        account_id: "cohort_free_bulk_export_10accts",
        plan_id: "free",
        billing_cycle: "none",
        account_count: 10,
        billable_human_seats: 10,
        cash_collected_cny: 0,
        tax: unknownCostLine(0, "Free tier ¥0 revenue."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Export requires no model."),
          compute_cost: unknownCostLine(4.0, "JSON packaging & SHA-256 manifest compute."),
          storage_cost: unknownCostLine(1.5, "Temp archive staging before GC."),
          distribution_cdn_cost: unknownCostLine(0, "Private export egress accounted under export_egress_cost."),
          payment_channel_fee: unknownCostLine(0, "No payment."),
          support_labor_cost: unknownCostLine(12.0, "0.2h migration guidance sensitivity."),
          retry_and_failure_cost: unknownCostLine(1.0, "Resumed interrupted downloads."),
          backup_and_monitoring_cost: unknownCostLine(1.2, "Export audit logs."),
          export_egress_cost: unknownCostLine(4.8, "10 accts * ~1 GB full archive egress sensitivity."),
        },
        support_and_founder_labor_hours: 0.2,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "not_applicable",
        },
        quota_cap_or_guard_triggered:
          "export_always_allowed_never_locked",
      },
      {
        account_id: "acct_pro_canceled_retention_export",
        plan_id: "pro",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 1,
        cash_collected_cny: 39,
        refund_cny: 39,
        tax: unknownCostLine(0, "Full refund in period -> ¥0 net revenue."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Export requires no model."),
          compute_cost: unknownCostLine(2.5, "20 GB archive packaging compute."),
          storage_cost: unknownCostLine(3.2, "90-day retention window storage."),
          distribution_cdn_cost: unknownCostLine(0, "Private export."),
          payment_channel_fee: unknownCostLine(0.23, "Non-refundable channel fee sensitivity (actual unknown)."),
          support_labor_cost: unknownCostLine(12.0, "0.2h refund + export assistance."),
          retry_and_failure_cost: unknownCostLine(0.8, "Large zip retry."),
          backup_and_monitoring_cost: unknownCostLine(0.9, "Retention snapshot."),
          export_egress_cost: unknownCostLine(9.6, "20 GB full export egress sensitivity."),
        },
        support_and_founder_labor_hours: 0.2,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "not_applicable",
        },
        quota_cap_or_guard_triggered:
          "canceled_retention_90d_export_always_allowed",
      },
      {
        account_id: "acct_team_3seats_bulk_migration_to_self_hosted",
        plan_id: "team",
        billing_cycle: "monthly",
        account_count: 1,
        billable_human_seats: 3,
        cash_collected_cny: 207,
        tax: unknownCostLine(12.42, "Real tax unknown; 6% VAT sensitivity."),
        variable_costs: {
          platform_paid_model_cost: unknownCostLine(0, "Migration requires no model."),
          compute_cost: unknownCostLine(14.0, "90 GB team archive packaging + checksums."),
          storage_cost: unknownCostLine(14.4, "Active + staging retention."),
          distribution_cdn_cost: unknownCostLine(0, "Private migration export."),
          payment_channel_fee: unknownCostLine(1.24, "Real rate unknown; 0.6% sensitivity."),
          support_labor_cost: unknownCostLine(45.0, "0.75h * ¥60/h founder migration support."),
          retry_and_failure_cost: unknownCostLine(3.5, "Resumable chunk retries."),
          backup_and_monitoring_cost: unknownCostLine(4.0, "Migration audit snapshots."),
          export_egress_cost: unknownCostLine(43.2, "90 GB full migration egress sensitivity."),
        },
        support_and_founder_labor_hours: 0.75,
        user_direct_byok_spend: {
          amount_cny: null,
          visibility: "not_applicable",
        },
        quota_cap_or_guard_triggered:
          "bulk_export_always_allowed_to_self_hosted",
      },
    ],
  });

  return [
    normalUsage,
    maxedPlanQuota,
    viralPublicForwarding,
    bulkMigrationOrExport,
  ];
}

// ---------------------------------------------------------------------------
// Scale-Up / Pilot Stop-Gate Evaluator (§8.3)
// ---------------------------------------------------------------------------

export interface BcPilotScaleUpGateDecision {
  readonly decision: "hold_controlled_pilot" | "eligible_for_authorized_review";
  readonly auto_scale_authorized: false;
  readonly blocking_reasons: readonly string[];
  readonly free_tier_subsidy_cny: number;
  readonly subsidy_budget_cap_cny: number;
  readonly subsidy_within_budget: boolean;
  readonly negative_contribution_accounts: readonly string[];
}

export function evaluatePilotScaleUpGate(
  report: BcPlatformContributionReport,
  options: {
    readonly subsidy_budget_cap_cny: number;
    readonly reconciliation_ok: boolean;
    readonly safety_controls_healthy: boolean;
  },
): BcPilotScaleUpGateDecision {
  const blockingReasons: string[] = [];

  if (report.is_sandbox || report.evidence_scope !== "E4") {
    blockingReasons.push(
      "Evidence is sandbox/non-E4; real external revenue & actual bills are not verified.",
    );
  }
  if (report.unknown_actual_cost_fields.length > 0) {
    blockingReasons.push(
      `Unverified/unknown actual cost fields remain (${String(report.unknown_actual_cost_fields.length)} fields).`,
    );
  }
  if (!options.reconciliation_ok) {
    blockingReasons.push("Ledger reconciliation failed.");
  }
  if (!options.safety_controls_healthy) {
    blockingReasons.push(
      "Critical safety/isolation controls unhealthy — never disable safety controls to cut cost.",
    );
  }

  const subsidyWithinBudget =
    report.free_tier_subsidy_cny <= options.subsidy_budget_cap_cny;
  if (!subsidyWithinBudget) {
    blockingReasons.push(
      `Free-tier subsidy (¥${String(report.free_tier_subsidy_cny)}) exceeds pilot budget cap (¥${String(options.subsidy_budget_cap_cny)}).`,
    );
  }

  const negativeAccounts = report.account_contributions
    .filter(
      (acct) =>
        acct.plan_id !== "free" &&
        acct.plan_id !== "self_hosted" &&
        acct.account_period_contribution_sensitivity_cny < 0,
    )
    .map((acct) => acct.account_id);

  if (negativeAccounts.length > 0) {
    blockingReasons.push(
      `Negative contribution detected in heavy paid scenarios (${negativeAccounts.join(", ")}); fix quotas, efficiency, or pricing before scaling.`,
    );
  }

  return {
    decision:
      blockingReasons.length === 0
        ? "eligible_for_authorized_review"
        : "hold_controlled_pilot",
    auto_scale_authorized: false,
    blocking_reasons: blockingReasons,
    free_tier_subsidy_cny: report.free_tier_subsidy_cny,
    subsidy_budget_cap_cny: options.subsidy_budget_cap_cny,
    subsidy_within_budget: subsidyWithinBudget,
    negative_contribution_accounts: negativeAccounts,
  };
}

// ---------------------------------------------------------------------------
// Database View Interfaces
// ---------------------------------------------------------------------------

export interface BcSandboxSubscriptionView {
  readonly subscription_id: string;
  readonly billing_account_id: string;
  readonly owner_actor_id: string;
  readonly account_kind: BcAccountKind;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly status: BcSubscriptionStatus;
  readonly billable_seats: number;
  readonly price_status: string;
  readonly monthly_list_price_cny: number;
  readonly annual_list_price_cny: number;
  readonly monthly_amortized_revenue_cny: number;
  readonly trial_quota_limit_units: number | null;
  readonly trial_expires_at: string | null;
  readonly grace_until: string | null;
  readonly retention_window_ends_at: string | null;
  readonly quota_limit_units: number | null;
  readonly storage_limit_gb: number | null;
  readonly public_distribution_limit_gb: number | null;
  readonly used_units: number;
  readonly reserved_units: number;
  readonly used_storage_gb: number;
  readonly reserved_storage_gb: number;
  readonly used_public_distribution_gb: number;
  readonly reserved_public_distribution_gb: number;
  readonly public_distribution_paused: boolean;
  readonly is_sandbox: true;
  readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
  readonly last_webhook_seq: number;
  readonly last_event_occurred_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BcSandboxInvoiceView {
  readonly invoice_id: string;
  readonly subscription_id: string;
  readonly billing_account_id: string;
  readonly webhook_event_id: string;
  readonly invoice_kind: BcSandboxInvoiceKind;
  readonly status: BcSandboxInvoiceStatus;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly billable_seats: number;
  readonly service_period_start: string;
  readonly service_period_end: string;
  readonly period_key: string;
  readonly gross_amount_cny: number;
  readonly discount_cny: number;
  readonly cash_collected_cny: number;
  readonly refunded_cny: number;
  readonly net_cash_cny: number;
  readonly monthly_recognized_revenue_cny: number;
  readonly tax_cny: number | null;
  readonly tax_status: string;
  readonly payment_channel_fee_cny: number | null;
  readonly payment_channel_fee_status: string;
  readonly original_invoice_id: string | null;
  readonly is_sandbox: true;
  readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
  readonly occurred_at: string;
  readonly settled_at: string | null;
  readonly created_at: string;
}

export interface BcSandboxWebhookEventView {
  readonly webhook_event_id: string;
  readonly provider: string;
  readonly event_type: BcSandboxWebhookEventType;
  readonly subscription_id: string | null;
  readonly billing_account_id: string;
  readonly payload_sha256: string;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly processed_status:
    | "applied"
    | "duplicate_ignored"
    | "out_of_order_reconciled"
    | "rejected";
  readonly result_invoice_id: string | null;
  readonly replay_count: number;
  readonly is_sandbox: true;
  readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
}

export interface BcQuotaReservationView {
  readonly reservation_id: string;
  readonly idempotency_key: string;
  readonly billing_account_id: string;
  readonly actor_id: string;
  readonly task_id: string | null;
  readonly metric_kind: BcQuotaMetricKind;
  readonly billing_mode: BcBillingMode;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly reserved_quantity: number;
  readonly settled_quantity: number | null;
  readonly status: BcQuotaReservationStatus;
  readonly warning_emitted: "quota_warning_80pct" | null;
  readonly external_vendor_account_ref: string | null;
  readonly release_reason: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

export interface BcQuotaAuditEventView {
  readonly event_id: string;
  readonly billing_account_id: string;
  readonly event_kind: string;
  readonly metric_kind: BcQuotaMetricKind | null;
  readonly usage_ratio: number | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly is_sandbox: true;
  readonly created_at: string;
}

export interface BcActionAllowanceResult {
  readonly allowed: true;
  readonly action: BcPlanGuardedAction;
  readonly deployment_mode: BcDeploymentMode;
  readonly plan_id: BcPlanId | "self_hosted_unsubscribed";
  readonly subscription_status: BcSubscriptionStatus | "none";
  readonly reason: string;
  readonly saas_lockout_bypassed: boolean;
  readonly billing_mode: BcBillingMode;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: boolean;
  readonly retention_window_ends_at: string | null;
  readonly data_deleted: false;
  readonly requires_pro_stacking: false;
}

export interface BcQuotaReservationResult {
  readonly reservation: BcQuotaReservationView;
  readonly idempotent_replay: boolean;
  readonly warnings: readonly ("quota_warning_80pct")[];
  readonly usage_ratio: number | null;
  readonly subscription: BcSandboxSubscriptionView | null;
}

export interface BcAddTeamMemberResult {
  readonly membership_entry_id: string;
  readonly team_id: string;
  readonly seat_delta: number;
  readonly previous_billable_seats: number;
  readonly new_billable_seats: number;
  readonly billing_admin_confirmed: boolean;
  readonly seats: BcBillableTeamSeatsResult;
}

export interface BcSandboxWebhookInput {
  readonly webhook_event_id: string;
  readonly event_type: BcSandboxWebhookEventType;
  readonly billing_account_id: string;
  readonly subscription_id?: string;
  readonly owner_actor_id?: string;
  readonly account_kind?: BcAccountKind;
  readonly plan_id?: BcPlanId;
  readonly billing_cycle?: BcBillingCycle;
  readonly billable_seats?: number;
  readonly billing_admin_confirmed?: boolean;
  readonly confirmed_by_actor_id?: string;
  readonly gross_amount_cny?: number;
  readonly discount_cny?: number;
  readonly refund_amount_cny?: number;
  readonly original_invoice_id?: string;
  readonly tax_cny?: number | null;
  readonly tax_status?: "unknown" | "verified_invoice" | "estimated";
  readonly payment_channel_fee_cny?: number | null;
  readonly payment_channel_fee_status?: "unknown" | "verified_rate" | "estimated";
  readonly occurred_at?: string;
  readonly grace_days?: number;
  readonly retention_days?: number;
  readonly is_sandbox?: boolean;
  readonly revenue_recognition_class?: string;
  readonly signature?: {
    readonly timestamp_ms: number;
    readonly signature_hex: string;
    readonly raw_body: string;
  };
}

export interface BcWebhookProcessResult {
  readonly webhook_event_id: string;
  readonly event_type: BcSandboxWebhookEventType;
  readonly status: "applied" | "duplicate_ignored" | "out_of_order_reconciled";
  readonly idempotent_replay: boolean;
  readonly replay_count: number;
  readonly is_sandbox: true;
  readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
  readonly excluded_from_e4_revenue: true;
  readonly subscription: BcSandboxSubscriptionView;
  readonly invoice: BcSandboxInvoiceView | null;
}

export interface BcSandboxReconciliationReport {
  readonly is_sandbox: true;
  readonly revenue_recognition_class: typeof SANDBOX_REVENUE_RECOGNITION_CLASS;
  readonly excluded_from_e4_revenue: true;
  readonly total_webhook_events: number;
  readonly total_replays_suppressed: number;
  readonly unique_invoices_count: number;
  readonly paid_or_settled_invoices_count: number;
  readonly failed_invoices_count: number;
  readonly refund_invoices_count: number;
  readonly gross_cash_collected_cny: number;
  readonly total_discounts_cny: number;
  readonly total_refunded_cny: number;
  readonly net_cash_inflow_cny: number;
  readonly monthly_amortized_net_revenue_cny: number;
  readonly tax_cny: number | null;
  readonly payment_channel_fee_cny: number | null;
  readonly unknown_rate_invoices_count: number;
  readonly reconciliation_ok: boolean;
  readonly discrepancies: readonly string[];
}

// ---------------------------------------------------------------------------
// Internal DB Row Shapes
// ---------------------------------------------------------------------------

interface SubscriptionRow {
  readonly subscription_id: string;
  readonly billing_account_id: string;
  readonly owner_actor_id: string;
  readonly account_kind: BcAccountKind;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly status: BcSubscriptionStatus;
  readonly billable_seats: number;
  readonly price_status: string;
  readonly monthly_list_price_cny: number;
  readonly annual_list_price_cny: number;
  readonly monthly_amortized_revenue_cny: number;
  readonly trial_quota_limit_units: number | null;
  readonly trial_expires_at: string | null;
  readonly grace_until: string | null;
  readonly retention_window_ends_at: string | null;
  readonly quota_limit_units: number | null;
  readonly storage_limit_gb: number | null;
  readonly public_distribution_limit_gb: number | null;
  readonly used_units: number;
  readonly reserved_units: number;
  readonly used_storage_gb: number;
  readonly reserved_storage_gb: number;
  readonly used_public_distribution_gb: number;
  readonly reserved_public_distribution_gb: number;
  readonly public_distribution_paused: number;
  readonly is_sandbox: number;
  readonly revenue_recognition_class: string;
  readonly last_webhook_seq: number;
  readonly last_event_occurred_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface InvoiceRow {
  readonly invoice_id: string;
  readonly subscription_id: string;
  readonly billing_account_id: string;
  readonly webhook_event_id: string;
  readonly invoice_kind: BcSandboxInvoiceKind;
  readonly status: BcSandboxInvoiceStatus;
  readonly plan_id: BcPlanId;
  readonly billing_cycle: BcBillingCycle;
  readonly billable_seats: number;
  readonly service_period_start: string;
  readonly service_period_end: string;
  readonly period_key: string;
  readonly gross_amount_cny: number;
  readonly discount_cny: number;
  readonly cash_collected_cny: number;
  readonly refunded_cny: number;
  readonly net_cash_cny: number;
  readonly monthly_recognized_revenue_cny: number;
  readonly tax_cny: number | null;
  readonly tax_status: string;
  readonly payment_channel_fee_cny: number | null;
  readonly payment_channel_fee_status: string;
  readonly original_invoice_id: string | null;
  readonly is_sandbox: number;
  readonly revenue_recognition_class: string;
  readonly occurred_at: string;
  readonly settled_at: string | null;
  readonly created_at: string;
}

interface WebhookEventRow {
  readonly webhook_event_id: string;
  readonly provider: string;
  readonly event_type: BcSandboxWebhookEventType;
  readonly subscription_id: string | null;
  readonly billing_account_id: string;
  readonly payload_sha256: string;
  readonly payload_json: string;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly processed_status:
    | "applied"
    | "duplicate_ignored"
    | "out_of_order_reconciled"
    | "rejected";
  readonly result_invoice_id: string | null;
  readonly result_summary_json: string;
  readonly replay_count: number;
  readonly is_sandbox: number;
  readonly revenue_recognition_class: string;
}

interface QuotaReservationRow {
  readonly reservation_id: string;
  readonly idempotency_key: string;
  readonly billing_account_id: string;
  readonly actor_id: string;
  readonly task_id: string | null;
  readonly metric_kind: BcQuotaMetricKind;
  readonly billing_mode: BcBillingMode;
  readonly vendor_cost_visibility: BcVendorCostVisibility;
  readonly estimated_platform_fee_cny: number;
  readonly estimated_total_cost_cny: number | null;
  readonly total_cost_known: number;
  readonly reserved_quantity: number;
  readonly settled_quantity: number | null;
  readonly status: BcQuotaReservationStatus;
  readonly warning_emitted: "quota_warning_80pct" | null;
  readonly external_vendor_account_ref: string | null;
  readonly release_reason: string | null;
  readonly intent_fingerprint: string;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface QuotaEventRow {
  readonly event_id: string;
  readonly billing_account_id: string;
  readonly event_kind: string;
  readonly metric_kind: BcQuotaMetricKind | null;
  readonly usage_ratio: number | null;
  readonly details_json: string;
  readonly is_sandbox: number;
  readonly created_at: string;
}

interface TeamMembershipRow {
  readonly membership_entry_id: string;
  readonly team_id: string;
  readonly billing_account_id: string;
  readonly actor_id: string;
  readonly human_identity_id: string | null;
  readonly actor_kind: BcTeamActorKind;
  readonly role: BcTeamMemberRole;
  readonly channel_or_group_id: string;
  readonly status: "active" | "removed" | "suspended";
  readonly billing_admin_confirmed: number;
  readonly confirmed_by_actor_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

// ---------------------------------------------------------------------------
// BillingAndEntitlementsSandbox Main Class
// ---------------------------------------------------------------------------

export interface BillingAndEntitlementsSandboxOptions {
  readonly db: DatabaseSync;
  readonly runInTransaction?: <T>(fn: () => T) => T;
  readonly deploymentMode?: BcDeploymentMode;
  readonly entitlementsConfig?: BcEntitlementsConfig;
  readonly entitlementsPath?: string;
  readonly bc04Capabilities?: Bc04CapabilitiesSnapshot;
  readonly webhookSecret?: string;
  readonly webhookMaxSkewMs?: number;
  readonly nowFn?: () => Date;
}

/**
 * BC10 standalone module attaching to `node:sqlite` `DatabaseSync`:
 * - Configurable entitlements & zero-vaporware pricing hypotheses
 * - Team human seat counting, deduplication & billing-admin confirmation guard
 * - Self-hosted never-disabled guarantee
 * - Quota guard (80% warning / 100% pause), reservation settlement & release on failure
 * - Always-allowed safety & exit actions (stop, revoke, status receipt, history read, full export)
 * - Strictly sandbox payment lifecycle & idempotent webhook reconciliation
 * - Contribution margin ledger reconciliation
 */
export class BillingAndEntitlementsSandbox {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly deploymentMode: BcDeploymentMode;
  private readonly entitlements: BcEntitlementsConfig;
  private readonly webhookSecret: string | null;
  private readonly webhookMaxSkewMs: number;
  private readonly nowFn: () => Date;
  private savepointSeq = 0;

  constructor(options: BillingAndEntitlementsSandboxOptions) {
    this.db = options.db;
    this.deploymentMode = options.deploymentMode ?? "saas";
    this.webhookSecret = options.webhookSecret ?? null;
    this.webhookMaxSkewMs = options.webhookMaxSkewMs ?? 5 * 60 * 1000;
    this.nowFn = options.nowFn ?? (() => new Date());

    if (options.entitlementsConfig !== undefined) {
      assertNoVaporwarePaidEntitlements(
        options.entitlementsConfig,
        options.bc04Capabilities,
      );
      this.entitlements = options.entitlementsConfig;
    } else {
      this.entitlements = loadEntitlementsConfig(
        options.entitlementsPath,
        options.bc04Capabilities,
      );
    }

    this.runInTransaction =
      options.runInTransaction ??
      (<T>(fn: () => T): T => {
        this.savepointSeq += 1;
        const sp = `bc10_sp_${String(this.savepointSeq)}`;
        this.db.exec(`SAVEPOINT ${sp}`);
        try {
          const result = fn();
          this.db.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (error) {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          this.db.exec(`RELEASE SAVEPOINT ${sp}`);
          throw error;
        }
      });

    this.initSchema();
  }

  private nowIso(): string {
    return this.nowFn().toISOString();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bc_sandbox_subscriptions (
        subscription_id TEXT PRIMARY KEY,
        billing_account_id TEXT NOT NULL UNIQUE,
        owner_actor_id TEXT NOT NULL,
        account_kind TEXT NOT NULL CHECK (account_kind IN ('personal', 'team')),
        plan_id TEXT NOT NULL CHECK (plan_id IN ('free', 'pro', 'team', 'self_hosted')),
        billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('none', 'monthly', 'annual')),
        status TEXT NOT NULL CHECK (status IN ('active', 'trialing', 'past_due_grace', 'canceled_retention', 'expired', 'downgraded')),
        billable_seats INTEGER NOT NULL DEFAULT 1 CHECK (billable_seats >= 1),
        price_status TEXT NOT NULL,
        monthly_list_price_cny REAL NOT NULL DEFAULT 0,
        annual_list_price_cny REAL NOT NULL DEFAULT 0,
        monthly_amortized_revenue_cny REAL NOT NULL DEFAULT 0,
        trial_quota_limit_units REAL DEFAULT NULL,
        trial_expires_at TEXT DEFAULT NULL,
        grace_until TEXT DEFAULT NULL,
        retention_window_ends_at TEXT DEFAULT NULL,
        quota_limit_units REAL DEFAULT NULL,
        storage_limit_gb REAL DEFAULT NULL,
        public_distribution_limit_gb REAL DEFAULT NULL,
        used_units REAL NOT NULL DEFAULT 0,
        reserved_units REAL NOT NULL DEFAULT 0,
        used_storage_gb REAL NOT NULL DEFAULT 0,
        reserved_storage_gb REAL NOT NULL DEFAULT 0,
        used_public_distribution_gb REAL NOT NULL DEFAULT 0,
        reserved_public_distribution_gb REAL NOT NULL DEFAULT 0,
        public_distribution_paused INTEGER NOT NULL DEFAULT 0 CHECK (public_distribution_paused IN (0, 1)),
        is_sandbox INTEGER NOT NULL DEFAULT 1 CHECK (is_sandbox = 1),
        revenue_recognition_class TEXT NOT NULL DEFAULT 'sandbox_test_non_revenue' CHECK (revenue_recognition_class = 'sandbox_test_non_revenue'),
        last_webhook_seq INTEGER NOT NULL DEFAULT 0,
        last_event_occurred_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_sandbox_subs_account ON bc_sandbox_subscriptions(billing_account_id);
      CREATE INDEX IF NOT EXISTS idx_bc_sandbox_subs_owner ON bc_sandbox_subscriptions(owner_actor_id);

      CREATE TABLE IF NOT EXISTS bc_sandbox_invoices (
        invoice_id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL REFERENCES bc_sandbox_subscriptions(subscription_id) ON DELETE CASCADE,
        billing_account_id TEXT NOT NULL,
        webhook_event_id TEXT NOT NULL UNIQUE,
        invoice_kind TEXT NOT NULL CHECK (invoice_kind IN ('charge', 'upgrade_proration', 'seat_addition', 'refund', 'credit_adjustment')),
        status TEXT NOT NULL CHECK (status IN ('paid', 'failed', 'delayed_settled', 'refunded', 'partially_refunded', 'pending')),
        plan_id TEXT NOT NULL CHECK (plan_id IN ('free', 'pro', 'team', 'self_hosted')),
        billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('none', 'monthly', 'annual')),
        billable_seats INTEGER NOT NULL DEFAULT 1,
        service_period_start TEXT NOT NULL,
        service_period_end TEXT NOT NULL,
        period_key TEXT NOT NULL,
        gross_amount_cny REAL NOT NULL,
        discount_cny REAL NOT NULL DEFAULT 0,
        cash_collected_cny REAL NOT NULL,
        refunded_cny REAL NOT NULL DEFAULT 0,
        net_cash_cny REAL NOT NULL,
        monthly_recognized_revenue_cny REAL NOT NULL,
        tax_cny REAL DEFAULT NULL,
        tax_status TEXT NOT NULL DEFAULT 'unknown',
        payment_channel_fee_cny REAL DEFAULT NULL,
        payment_channel_fee_status TEXT NOT NULL DEFAULT 'unknown',
        original_invoice_id TEXT DEFAULT NULL,
        is_sandbox INTEGER NOT NULL DEFAULT 1 CHECK (is_sandbox = 1),
        revenue_recognition_class TEXT NOT NULL DEFAULT 'sandbox_test_non_revenue' CHECK (revenue_recognition_class = 'sandbox_test_non_revenue'),
        occurred_at TEXT NOT NULL,
        settled_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_sandbox_inv_account_period ON bc_sandbox_invoices(billing_account_id, period_key);
      CREATE INDEX IF NOT EXISTS idx_bc_sandbox_inv_sub ON bc_sandbox_invoices(subscription_id);

      CREATE TABLE IF NOT EXISTS bc_sandbox_webhook_events (
        webhook_event_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL DEFAULT 'botcamp_payment_sandbox',
        event_type TEXT NOT NULL,
        subscription_id TEXT DEFAULT NULL,
        billing_account_id TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        received_at TEXT NOT NULL,
        processed_status TEXT NOT NULL CHECK (processed_status IN ('applied', 'duplicate_ignored', 'out_of_order_reconciled', 'rejected')),
        result_invoice_id TEXT DEFAULT NULL,
        result_summary_json TEXT NOT NULL,
        replay_count INTEGER NOT NULL DEFAULT 0,
        is_sandbox INTEGER NOT NULL DEFAULT 1 CHECK (is_sandbox = 1),
        revenue_recognition_class TEXT NOT NULL DEFAULT 'sandbox_test_non_revenue' CHECK (revenue_recognition_class = 'sandbox_test_non_revenue')
      );
      CREATE INDEX IF NOT EXISTS idx_bc_sandbox_wh_account ON bc_sandbox_webhook_events(billing_account_id);

      CREATE TABLE IF NOT EXISTS bc_quota_reservations (
        reservation_id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        billing_account_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        task_id TEXT DEFAULT NULL,
        metric_kind TEXT NOT NULL CHECK (metric_kind IN ('cloud_metered_units', 'storage_gb', 'public_cdn_distribution_gb')),
        billing_mode TEXT NOT NULL CHECK (billing_mode IN ('not_applicable', 'no_platform_charge', 'external_unobserved', 'platform_metered')),
        vendor_cost_visibility TEXT NOT NULL CHECK (vendor_cost_visibility IN ('not_applicable', 'no_vendor_charge', 'external_unobserved', 'platform_metered')),
        estimated_platform_fee_cny REAL NOT NULL DEFAULT 0,
        estimated_total_cost_cny REAL DEFAULT NULL,
        total_cost_known INTEGER NOT NULL DEFAULT 1 CHECK (total_cost_known IN (0, 1)),
        reserved_quantity REAL NOT NULL CHECK (reserved_quantity >= 0),
        settled_quantity REAL DEFAULT NULL,
        status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released_failed', 'released_canceled', 'corrected')),
        warning_emitted TEXT DEFAULT NULL,
        external_vendor_account_ref TEXT DEFAULT NULL,
        release_reason TEXT DEFAULT NULL,
        intent_fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT DEFAULT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_quota_res_account ON bc_quota_reservations(billing_account_id, status);

      CREATE TABLE IF NOT EXISTS bc_billing_quota_events (
        event_id TEXT PRIMARY KEY,
        billing_account_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        metric_kind TEXT DEFAULT NULL,
        usage_ratio REAL DEFAULT NULL,
        details_json TEXT NOT NULL,
        is_sandbox INTEGER NOT NULL DEFAULT 1 CHECK (is_sandbox = 1),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bc_billing_quota_events_acct ON bc_billing_quota_events(billing_account_id, created_at);

      CREATE TABLE IF NOT EXISTS bc_team_memberships_sandbox (
        membership_entry_id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        billing_account_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        human_identity_id TEXT DEFAULT NULL,
        actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'bot', 'service')),
        role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'read_only_guest', 'limited_comment_guest')),
        channel_or_group_id TEXT NOT NULL DEFAULT 'team_root',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed', 'suspended')),
        billing_admin_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (billing_admin_confirmed IN (0, 1)),
        confirmed_by_actor_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(team_id, actor_id, channel_or_group_id, role)
      );
      CREATE INDEX IF NOT EXISTS idx_bc_team_memberships_team ON bc_team_memberships_sandbox(team_id, status);
    `);
  }

  // -------------------------------------------------------------------------
  // Entitlements Catalog Accessors
  // -------------------------------------------------------------------------

  getDeploymentMode(): BcDeploymentMode {
    return this.deploymentMode;
  }

  getEntitlementsCatalog(): BcEntitlementsConfig {
    return this.entitlements;
  }

  getPlanEntitlement(planId: BcPlanId): BcPlanEntitlementConfig {
    return this.entitlements.plans[planId];
  }

  private resolvePlanQuotaLimits(
    planId: BcPlanId,
    seats: number,
  ): {
    readonly quota_limit_units: number | null;
    readonly storage_limit_gb: number | null;
    readonly public_distribution_limit_gb: number | null;
  } {
    const quotas = this.entitlements.plans[planId].configurable_quotas;
    const multiplier = quotas.per_seat_pooled === true ? Math.max(1, seats) : 1;
    return {
      quota_limit_units:
        quotas.cloud_metered_units_per_month !== null
          ? quotas.cloud_metered_units_per_month * multiplier
          : null,
      storage_limit_gb:
        quotas.storage_gb !== null ? quotas.storage_gb * multiplier : null,
      public_distribution_limit_gb:
        quotas.public_cdn_distribution_gb_per_month !== null
          ? quotas.public_cdn_distribution_gb_per_month * multiplier
          : null,
    };
  }

  // -------------------------------------------------------------------------
  // Row Mappers
  // -------------------------------------------------------------------------

  private mapSubscriptionRow(row: SubscriptionRow): BcSandboxSubscriptionView {
    return {
      subscription_id: row.subscription_id,
      billing_account_id: row.billing_account_id,
      owner_actor_id: row.owner_actor_id,
      account_kind: row.account_kind,
      plan_id: row.plan_id,
      billing_cycle: row.billing_cycle,
      status: row.status,
      billable_seats: row.billable_seats,
      price_status: row.price_status,
      monthly_list_price_cny: row.monthly_list_price_cny,
      annual_list_price_cny: row.annual_list_price_cny,
      monthly_amortized_revenue_cny: row.monthly_amortized_revenue_cny,
      trial_quota_limit_units: row.trial_quota_limit_units,
      trial_expires_at: row.trial_expires_at,
      grace_until: row.grace_until,
      retention_window_ends_at: row.retention_window_ends_at,
      quota_limit_units: row.quota_limit_units,
      storage_limit_gb: row.storage_limit_gb,
      public_distribution_limit_gb: row.public_distribution_limit_gb,
      used_units: row.used_units,
      reserved_units: row.reserved_units,
      used_storage_gb: row.used_storage_gb,
      reserved_storage_gb: row.reserved_storage_gb,
      used_public_distribution_gb: row.used_public_distribution_gb,
      reserved_public_distribution_gb: row.reserved_public_distribution_gb,
      public_distribution_paused: row.public_distribution_paused === 1,
      is_sandbox: true,
      revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
      last_webhook_seq: row.last_webhook_seq,
      last_event_occurred_at: row.last_event_occurred_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private mapInvoiceRow(row: InvoiceRow): BcSandboxInvoiceView {
    return {
      invoice_id: row.invoice_id,
      subscription_id: row.subscription_id,
      billing_account_id: row.billing_account_id,
      webhook_event_id: row.webhook_event_id,
      invoice_kind: row.invoice_kind,
      status: row.status,
      plan_id: row.plan_id,
      billing_cycle: row.billing_cycle,
      billable_seats: row.billable_seats,
      service_period_start: row.service_period_start,
      service_period_end: row.service_period_end,
      period_key: row.period_key,
      gross_amount_cny: row.gross_amount_cny,
      discount_cny: row.discount_cny,
      cash_collected_cny: row.cash_collected_cny,
      refunded_cny: row.refunded_cny,
      net_cash_cny: row.net_cash_cny,
      monthly_recognized_revenue_cny: row.monthly_recognized_revenue_cny,
      tax_cny: row.tax_cny,
      tax_status: row.tax_status,
      payment_channel_fee_cny: row.payment_channel_fee_cny,
      payment_channel_fee_status: row.payment_channel_fee_status,
      original_invoice_id: row.original_invoice_id,
      is_sandbox: true,
      revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
      occurred_at: row.occurred_at,
      settled_at: row.settled_at,
      created_at: row.created_at,
    };
  }

  private mapWebhookEventRow(row: WebhookEventRow): BcSandboxWebhookEventView {
    return {
      webhook_event_id: row.webhook_event_id,
      provider: row.provider,
      event_type: row.event_type,
      subscription_id: row.subscription_id,
      billing_account_id: row.billing_account_id,
      payload_sha256: row.payload_sha256,
      occurred_at: row.occurred_at,
      received_at: row.received_at,
      processed_status: row.processed_status,
      result_invoice_id: row.result_invoice_id,
      replay_count: row.replay_count,
      is_sandbox: true,
      revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
    };
  }

  private mapReservationRow(row: QuotaReservationRow): BcQuotaReservationView {
    return {
      reservation_id: row.reservation_id,
      idempotency_key: row.idempotency_key,
      billing_account_id: row.billing_account_id,
      actor_id: row.actor_id,
      task_id: row.task_id,
      metric_kind: row.metric_kind,
      billing_mode: row.billing_mode,
      vendor_cost_visibility: row.vendor_cost_visibility,
      estimated_platform_fee_cny: row.estimated_platform_fee_cny,
      estimated_total_cost_cny: row.estimated_total_cost_cny,
      total_cost_known: row.total_cost_known === 1,
      reserved_quantity: row.reserved_quantity,
      settled_quantity: row.settled_quantity,
      status: row.status,
      warning_emitted: row.warning_emitted,
      external_vendor_account_ref: row.external_vendor_account_ref,
      release_reason: row.release_reason,
      created_at: row.created_at,
      resolved_at: row.resolved_at,
    };
  }

  private mapQuotaEventRow(row: QuotaEventRow): BcQuotaAuditEventView {
    let parsedDetails: Readonly<Record<string, unknown>>;
    try {
      parsedDetails = JSON.parse(row.details_json) as Record<string, unknown>;
    } catch {
      parsedDetails = {};
    }
    return {
      event_id: row.event_id,
      billing_account_id: row.billing_account_id,
      event_kind: row.event_kind,
      metric_kind: row.metric_kind,
      usage_ratio: row.usage_ratio,
      details: parsedDetails,
      is_sandbox: true,
      created_at: row.created_at,
    };
  }

  private recordQuotaEvent(params: {
    readonly billing_account_id: string;
    readonly event_kind: string;
    readonly metric_kind?: BcQuotaMetricKind | null;
    readonly usage_ratio?: number | null;
    readonly details: Readonly<Record<string, unknown>>;
  }): void {
    const eventId = `bqe_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO bc_billing_quota_events (
          event_id, billing_account_id, event_kind, metric_kind, usage_ratio, details_json, is_sandbox, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        eventId,
        params.billing_account_id,
        params.event_kind,
        params.metric_kind ?? null,
        params.usage_ratio ?? null,
        JSON.stringify(params.details),
        this.nowIso(),
      );
  }

  // -------------------------------------------------------------------------
  // Subscription Provisioning & Query
  // -------------------------------------------------------------------------

  createSandboxSubscription(input: {
    readonly billing_account_id: string;
    readonly owner_actor_id: string;
    readonly account_kind: BcAccountKind;
    readonly plan_id: BcPlanId;
    readonly billing_cycle?: BcBillingCycle;
    readonly status?: BcSubscriptionStatus;
    readonly billable_seats?: number;
    readonly trial_quota_limit_units?: number | null;
    readonly trial_days?: number;
    readonly quota_limit_units_override?: number | null;
    readonly storage_limit_gb_override?: number | null;
    readonly public_distribution_limit_gb_override?: number | null;
    readonly is_sandbox?: boolean;
    readonly revenue_recognition_class?: string;
  }): BcSandboxSubscriptionView {
    if (input.is_sandbox === false) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.REAL_PAYMENT_NOT_AUTHORIZED,
        403,
        "BC10 billing module is strictly sandbox-only; non-sandbox subscriptions are not authorized.",
      );
    }
    if (
      input.revenue_recognition_class !== undefined &&
      input.revenue_recognition_class !== SANDBOX_REVENUE_RECOGNITION_CLASS
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.REAL_PAYMENT_NOT_AUTHORIZED,
        403,
        `Sandbox subscriptions must use revenue_recognition_class="${SANDBOX_REVENUE_RECOGNITION_CLASS}".`,
      );
    }

    const plan = this.getPlanEntitlement(input.plan_id);
    const seats = Math.max(1, Math.floor(input.billable_seats ?? 1));
    const billingCycle: BcBillingCycle =
      input.billing_cycle ??
      (input.plan_id === "free" || input.plan_id === "self_hosted"
        ? "none"
        : "monthly");
    const status: BcSubscriptionStatus = input.status ?? "active";
    const now = this.nowIso();

    const defaultLimits = this.resolvePlanQuotaLimits(input.plan_id, seats);
    const quotaLimitUnits =
      input.quota_limit_units_override !== undefined
        ? input.quota_limit_units_override
        : defaultLimits.quota_limit_units;
    const storageLimitGb =
      input.storage_limit_gb_override !== undefined
        ? input.storage_limit_gb_override
        : defaultLimits.storage_limit_gb;
    const publicDistLimitGb =
      input.public_distribution_limit_gb_override !== undefined
        ? input.public_distribution_limit_gb_override
        : defaultLimits.public_distribution_limit_gb;

    const monthlyList = roundCny(plan.pricing.monthly_cny * seats);
    const annualList = roundCny(plan.pricing.annual_cny * seats);
    const monthlyAmortized =
      status === "trialing" || billingCycle === "none"
        ? 0
        : billingCycle === "annual"
          ? roundCny(annualList / 12)
          : monthlyList;

    const trialQuotaLimit =
      status === "trialing"
        ? (input.trial_quota_limit_units ??
          this.entitlements.trial_policy.default_trial_quota_units)
        : null;
    const trialExpiresAt =
      status === "trialing"
        ? addDaysIso(
            now,
            input.trial_days ?? this.entitlements.trial_policy.default_trial_days,
          )
        : null;

    const subscriptionId = `sub_sbx_${randomUUID()}`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO bc_sandbox_subscriptions (
            subscription_id, billing_account_id, owner_actor_id, account_kind,
            plan_id, billing_cycle, status, billable_seats, price_status,
            monthly_list_price_cny, annual_list_price_cny, monthly_amortized_revenue_cny,
            trial_quota_limit_units, trial_expires_at, grace_until, retention_window_ends_at,
            quota_limit_units, storage_limit_gb, public_distribution_limit_gb,
            used_units, reserved_units, used_storage_gb, reserved_storage_gb,
            used_public_distribution_gb, reserved_public_distribution_gb,
            public_distribution_paused, is_sandbox, revenue_recognition_class,
            last_webhook_seq, last_event_occurred_at, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL,
            ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 1, 'sandbox_test_non_revenue',
            0, NULL, ?, ?
          )`,
        )
        .run(
          subscriptionId,
          input.billing_account_id,
          input.owner_actor_id,
          input.account_kind,
          input.plan_id,
          billingCycle,
          status,
          seats,
          plan.pricing.price_status,
          monthlyList,
          annualList,
          monthlyAmortized,
          trialQuotaLimit,
          trialExpiresAt,
          quotaLimitUnits,
          storageLimitGb,
          publicDistLimitGb,
          now,
          now,
        );

      const created = this.getSubscription(input.billing_account_id);
      if (created === null) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
          500,
          "Failed to load newly created sandbox subscription.",
        );
      }
      return created;
    });
  }

  getSubscription(billingAccountId: string): BcSandboxSubscriptionView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM bc_sandbox_subscriptions WHERE billing_account_id = ?`,
      )
      .get(billingAccountId) as SubscriptionRow | undefined;
    return row !== undefined ? this.mapSubscriptionRow(row) : null;
  }

  listSubscriptions(): readonly BcSandboxSubscriptionView[] {
    const rows = this.db
      .prepare(`SELECT * FROM bc_sandbox_subscriptions ORDER BY created_at ASC`)
      .all() as unknown as SubscriptionRow[];
    return rows.map((row) => this.mapSubscriptionRow(row));
  }

  // -------------------------------------------------------------------------
  // Team Membership, Seat Deduplication & Billing Admin Confirmation Guard
  // -------------------------------------------------------------------------

  computeTeamSeats(teamId: string): BcBillableTeamSeatsResult {
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_team_memberships_sandbox WHERE team_id = ? ORDER BY created_at ASC`,
      )
      .all(teamId) as unknown as TeamMembershipRow[];

    const inputs: BcTeamSeatMemberInput[] = rows.map((row) => ({
      team_id: row.team_id,
      actor_id: row.actor_id,
      human_identity_id: row.human_identity_id,
      actor_kind: row.actor_kind,
      role: row.role,
      channel_or_group_id: row.channel_or_group_id,
      status: row.status,
    }));

    return computeBillableTeamSeats(inputs, teamId);
  }

  addTeamMemberWithSeatGuard(input: {
    readonly team_id: string;
    readonly billing_account_id: string;
    readonly actor_id: string;
    readonly human_identity_id?: string | null;
    readonly actor_kind: BcTeamActorKind;
    readonly role: BcTeamMemberRole;
    readonly channel_or_group_id?: string;
    readonly billing_admin_confirmed?: boolean;
    readonly confirmed_by_actor_id?: string;
    readonly deployment_mode?: BcDeploymentMode;
  }): BcAddTeamMemberResult {
    const effectiveMode = input.deployment_mode ?? this.deploymentMode;
    const channel = input.channel_or_group_id ?? "team_root";

    return this.runInTransaction(() => {
      const sub = this.getSubscription(input.billing_account_id);
      const beforeSeats = this.computeTeamSeats(input.team_id);

      const existingRows = this.db
        .prepare(
          `SELECT * FROM bc_team_memberships_sandbox WHERE team_id = ? ORDER BY created_at ASC`,
        )
        .all(input.team_id) as unknown as TeamMembershipRow[];

      const simulatedInputs: BcTeamSeatMemberInput[] = [
        ...existingRows.map((row) => ({
          team_id: row.team_id,
          actor_id: row.actor_id,
          human_identity_id: row.human_identity_id,
          actor_kind: row.actor_kind,
          role: row.role,
          channel_or_group_id: row.channel_or_group_id,
          status: row.status,
        })),
        {
          team_id: input.team_id,
          actor_id: input.actor_id,
          human_identity_id: input.human_identity_id ?? null,
          actor_kind: input.actor_kind,
          role: input.role,
          channel_or_group_id: channel,
          status: "active",
        },
      ];

      const projectedSeats = computeBillableTeamSeats(
        simulatedInputs,
        input.team_id,
      );
      const seatDelta =
        projectedSeats.billable_seat_count - beforeSeats.billable_seat_count;

      const isPaidTeamPlan =
        effectiveMode === "saas" &&
        sub !== null &&
        sub.plan_id === "team" &&
        sub.status !== "canceled_retention";

      // Adding a NEW billable human seat on a paid Team plan MUST have explicit billing admin confirmation!
      if (isPaidTeamPlan && seatDelta > 0) {
        if (input.billing_admin_confirmed !== true) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.BILLING_CONFIRMATION_REQUIRED,
            403,
            `Adding billable human seat for "${input.actor_id}" increases Team seats from ${String(beforeSeats.billable_seat_count)} to ${String(projectedSeats.billable_seat_count)} and requires explicit billing_admin_confirmed=true.`,
            {
              team_id: input.team_id,
              billing_account_id: input.billing_account_id,
              actor_id: input.actor_id,
              previous_billable_seats: beforeSeats.billable_seat_count,
              projected_billable_seats: projectedSeats.billable_seat_count,
              seat_delta: seatDelta,
              incremental_monthly_hypothesis_cny: roundCny(
                this.entitlements.plans.team.pricing.monthly_cny * seatDelta,
              ),
            },
          );
        }
      }

      const now = this.nowIso();
      const entryId = `tmem_${randomUUID()}`;

      this.db
        .prepare(
          `INSERT INTO bc_team_memberships_sandbox (
            membership_entry_id, team_id, billing_account_id, actor_id,
            human_identity_id, actor_kind, role, channel_or_group_id, status,
            billing_admin_confirmed, confirmed_by_actor_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
          ON CONFLICT(team_id, actor_id, channel_or_group_id, role) DO UPDATE SET
            status = 'active',
            human_identity_id = excluded.human_identity_id,
            billing_admin_confirmed = excluded.billing_admin_confirmed,
            confirmed_by_actor_id = excluded.confirmed_by_actor_id,
            updated_at = excluded.updated_at`,
        )
        .run(
          entryId,
          input.team_id,
          input.billing_account_id,
          input.actor_id,
          input.human_identity_id ?? null,
          input.actor_kind,
          input.role,
          channel,
          input.billing_admin_confirmed === true ? 1 : 0,
          input.confirmed_by_actor_id ?? null,
          now,
          now,
        );

      const afterSeats = this.computeTeamSeats(input.team_id);

      if (sub !== null && sub.plan_id === "team" && seatDelta > 0) {
        const effectiveSeats = Math.max(1, afterSeats.billable_seat_count);
        const limits = this.resolvePlanQuotaLimits("team", effectiveSeats);
        const plan = this.getPlanEntitlement("team");
        const monthlyList = roundCny(plan.pricing.monthly_cny * effectiveSeats);
        const annualList = roundCny(plan.pricing.annual_cny * effectiveSeats);
        const monthlyAmortized =
          sub.billing_cycle === "annual"
            ? roundCny(annualList / 12)
            : sub.billing_cycle === "monthly"
              ? monthlyList
              : 0;

        this.db
          .prepare(
            `UPDATE bc_sandbox_subscriptions
             SET billable_seats = ?,
                 monthly_list_price_cny = ?,
                 annual_list_price_cny = ?,
                 monthly_amortized_revenue_cny = ?,
                 quota_limit_units = ?,
                 storage_limit_gb = ?,
                 public_distribution_limit_gb = ?,
                 updated_at = ?
             WHERE billing_account_id = ?`,
          )
          .run(
            effectiveSeats,
            monthlyList,
            annualList,
            monthlyAmortized,
            limits.quota_limit_units,
            limits.storage_limit_gb,
            limits.public_distribution_limit_gb,
            now,
            input.billing_account_id,
          );

        this.recordQuotaEvent({
          billing_account_id: input.billing_account_id,
          event_kind: "seat_addition_confirmed",
          details: {
            team_id: input.team_id,
            actor_id: input.actor_id,
            confirmed_by_actor_id: input.confirmed_by_actor_id ?? null,
            previous_billable_seats: beforeSeats.billable_seat_count,
            new_billable_seats: effectiveSeats,
          },
        });
      }

      return {
        membership_entry_id: entryId,
        team_id: input.team_id,
        seat_delta: seatDelta,
        previous_billable_seats: beforeSeats.billable_seat_count,
        new_billable_seats: afterSeats.billable_seat_count,
        billing_admin_confirmed: input.billing_admin_confirmed === true,
        seats: afterSeats,
      };
    });
  }

  removeTeamMember(input: {
    readonly team_id: string;
    readonly actor_id: string;
  }): BcBillableTeamSeatsResult {
    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE bc_team_memberships_sandbox
           SET status = 'removed', updated_at = ?
           WHERE team_id = ? AND actor_id = ?`,
        )
        .run(this.nowIso(), input.team_id, input.actor_id);
      return this.computeTeamSeats(input.team_id);
    });
  }

  // -------------------------------------------------------------------------
  // Action Allowance Guard (`assertActionAllowedUnderPlan`)
  // -------------------------------------------------------------------------

  private resolveBillingAttributionSummary(
    billingMode: BcBillingMode,
    estimatedPlatformFeeCny = 0,
  ): {
    readonly vendor_cost_visibility: BcVendorCostVisibility;
    readonly estimated_platform_fee_cny: number;
    readonly estimated_total_cost_cny: number | null;
    readonly total_cost_known: boolean;
  } {
    switch (billingMode) {
      case "not_applicable":
        return {
          vendor_cost_visibility: "not_applicable",
          estimated_platform_fee_cny: 0,
          estimated_total_cost_cny: 0,
          total_cost_known: true,
        };
      case "no_platform_charge":
        return {
          vendor_cost_visibility: "no_vendor_charge",
          estimated_platform_fee_cny: 0,
          estimated_total_cost_cny: 0,
          total_cost_known: true,
        };
      case "external_unobserved":
        return {
          vendor_cost_visibility: "external_unobserved",
          estimated_platform_fee_cny: 0,
          estimated_total_cost_cny: null,
          total_cost_known: false,
        };
      case "platform_metered":
        return {
          vendor_cost_visibility: "platform_metered",
          estimated_platform_fee_cny: roundCny(estimatedPlatformFeeCny),
          estimated_total_cost_cny: roundCny(estimatedPlatformFeeCny),
          total_cost_known: true,
        };
    }
  }

  assertActionAllowedUnderPlan(params: {
    readonly billing_account_id: string;
    readonly action: BcPlanGuardedAction;
    readonly deployment_mode?: BcDeploymentMode;
    readonly billing_mode?: BcBillingMode;
    readonly actor_role?: BcTeamMemberRole;
    readonly requested_units?: number;
    readonly is_initial_publish?: boolean;
    readonly explicit_publish_consent?: boolean;
  }): BcActionAllowanceResult {
    const effectiveMode = params.deployment_mode ?? this.deploymentMode;
    const sub = this.getSubscription(params.billing_account_id);
    const defaultBillingMode: BcBillingMode =
      params.billing_mode ??
      (params.action === "new_metered_cloud_task" ||
      params.action === "new_cloud_storage_upload" ||
      params.action === "public_cdn_distribution"
        ? "platform_metered"
        : "no_platform_charge");
    const attribution =
      this.resolveBillingAttributionSummary(defaultBillingMode);

    // 1. Guest role privilege escalation check (guests NEVER escalate to formal member actions!)
    if (
      params.actor_role === "read_only_guest" ||
      params.actor_role === "limited_comment_guest"
    ) {
      const allowedForReadOnly = new Set<BcPlanGuardedAction>([
        "read_existing_history",
        "status_receipt",
        "chat_and_content",
        "search_accessible_content",
      ]);
      const allowedForCommentGuest = new Set<BcPlanGuardedAction>([
        ...allowedForReadOnly,
        "limited_comment",
      ]);
      const permitted =
        params.actor_role === "read_only_guest"
          ? allowedForReadOnly
          : allowedForCommentGuest;
      if (!permitted.has(params.action)) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.GUEST_ROLE_ESCALATION_FORBIDDEN,
          403,
          `Guest role "${params.actor_role}" cannot perform formal member action "${params.action}" or escalate permissions.`,
          {
            actor_role: params.actor_role,
            action: params.action,
            seat_count: 0,
          },
        );
      }
    }

    // 2. Non-lockout guarantee: safety & exit actions are 100% ALWAYS allowed!
    if (isAlwaysAllowedSafetyAction(params.action)) {
      return {
        allowed: true,
        action: params.action,
        deployment_mode: effectiveMode,
        plan_id:
          sub?.plan_id ??
          (effectiveMode === "private" ? "self_hosted_unsubscribed" : "free"),
        subscription_status: sub?.status ?? "none",
        reason: "safety_and_exit_always_allowed",
        saas_lockout_bypassed: true,
        billing_mode: defaultBillingMode,
        ...attribution,
        retention_window_ends_at: sub?.retention_window_ends_at ?? null,
        data_deleted: false,
        requires_pro_stacking: false,
      };
    }

    // 3. Self-hosted never-disabled guarantee!
    if (
      effectiveMode === "private" ||
      sub?.plan_id === "self_hosted"
    ) {
      if (
        params.action === "public_cdn_distribution" &&
        params.is_initial_publish === true &&
        params.explicit_publish_consent !== true
      ) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED,
          403,
          "Publishing private chat or task artifacts publicly requires explicit user publish consent.",
          { action: params.action },
        );
      }

      if (isSelfHostedCoreAction(params.action) || effectiveMode === "private") {
        return {
          allowed: true,
          action: params.action,
          deployment_mode: effectiveMode,
          plan_id: sub?.plan_id ?? "self_hosted_unsubscribed",
          subscription_status: sub?.status ?? "none",
          reason: "self_hosted_core_never_disabled",
          saas_lockout_bypassed: true,
          billing_mode: defaultBillingMode,
          ...attribution,
          retention_window_ends_at: null,
          data_deleted: false,
          requires_pro_stacking: false,
        };
      }
    }

    // 4. Explicit user consent check for public publishing (private chat & task artifacts NEVER auto-published!)
    if (
      params.action === "public_cdn_distribution" &&
      params.is_initial_publish === true &&
      params.explicit_publish_consent !== true
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED,
        403,
        "Publishing content publicly requires explicit user action (explicit_publish_consent=true); private chats and task artifacts are never auto-published.",
        { action: params.action },
      );
    }

    // 5. Non-metered local / deterministic / external BYOK actions remain usable on Free & Team without SaaS quota lockout!
    if (
      defaultBillingMode !== "platform_metered" &&
      params.action !== "new_metered_cloud_task" &&
      params.action !== "new_cloud_storage_upload" &&
      params.action !== "public_cdn_distribution"
    ) {
      return {
        allowed: true,
        action: params.action,
        deployment_mode: effectiveMode,
        plan_id: sub?.plan_id ?? "free",
        subscription_status: sub?.status ?? "none",
        reason: "non_metered_or_core_action_allowed",
        saas_lockout_bypassed: false,
        billing_mode: defaultBillingMode,
        ...attribution,
        retention_window_ends_at: sub?.retention_window_ends_at ?? null,
        data_deleted: false,
        requires_pro_stacking: false,
      };
    }

    // 6. Metered SaaS actions require subscription & available quota headroom (no auto-overage!)
    if (sub === null) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
        404,
        `Billing account "${params.billing_account_id}" has no sandbox subscription record.`,
        { billing_account_id: params.billing_account_id },
      );
    }

    const requested = Math.max(0, params.requested_units ?? 0);

    // Expired, canceled_retention, or past_due_grace pause ONLY new metered consumption / excess distribution
    if (
      sub.status === "expired" ||
      sub.status === "canceled_retention" ||
      sub.status === "past_due_grace"
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
        402,
        `New metered action "${params.action}" paused while subscription is "${sub.status}". No auto-overage charge attempted; safety & export controls remain fully allowed.`,
        {
          billing_account_id: sub.billing_account_id,
          subscription_status: sub.status,
          action: params.action,
          auto_overage_charge_attempted: false,
          auto_upgrade_attempted: false,
          readers_charged: false,
          data_deleted: false,
          retention_window_ends_at: sub.retention_window_ends_at,
          grace_until: sub.grace_until,
          always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
        },
      );
    }

    const metricInfo = this.getMetricUsageAndLimit(
      sub,
      params.action === "new_cloud_storage_upload"
        ? "storage_gb"
        : params.action === "public_cdn_distribution"
          ? "public_cdn_distribution_gb"
          : "cloud_metered_units",
    );

    if (
      metricInfo.limit !== null &&
      (metricInfo.effectiveUsed >= metricInfo.limit ||
        metricInfo.effectiveUsed + requested > metricInfo.limit)
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
        402,
        `Action "${params.action}" paused at 100% quota cap (${String(metricInfo.effectiveUsed)}/${String(metricInfo.limit)}). No auto-overage charge or silent plan upgrade performed.`,
        {
          billing_account_id: sub.billing_account_id,
          plan_id: sub.plan_id,
          subscription_status: sub.status,
          metric_kind: metricInfo.metricKind,
          used: metricInfo.used,
          reserved: metricInfo.reserved,
          requested,
          limit: metricInfo.limit,
          usage_ratio:
            metricInfo.limit > 0
              ? roundCny(
                  (metricInfo.effectiveUsed + requested) / metricInfo.limit,
                )
              : 1,
          auto_overage_charge_attempted: false,
          auto_upgrade_attempted: false,
          readers_charged: false,
          data_deleted: false,
          always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
        },
      );
    }

    return {
      allowed: true,
      action: params.action,
      deployment_mode: effectiveMode,
      plan_id: sub.plan_id,
      subscription_status: sub.status,
      reason: "within_plan_quota",
      saas_lockout_bypassed: false,
      billing_mode: defaultBillingMode,
      ...attribution,
      retention_window_ends_at: sub.retention_window_ends_at,
      data_deleted: false,
      requires_pro_stacking: false,
    };
  }

  private getMetricUsageAndLimit(
    sub: BcSandboxSubscriptionView,
    metricKind: BcQuotaMetricKind,
  ): {
    readonly metricKind: BcQuotaMetricKind;
    readonly used: number;
    readonly reserved: number;
    readonly effectiveUsed: number;
    readonly limit: number | null;
  } {
    if (metricKind === "storage_gb") {
      return {
        metricKind,
        used: sub.used_storage_gb,
        reserved: sub.reserved_storage_gb,
        effectiveUsed: roundCny(sub.used_storage_gb + sub.reserved_storage_gb),
        limit: sub.storage_limit_gb,
      };
    }
    if (metricKind === "public_cdn_distribution_gb") {
      return {
        metricKind,
        used: sub.used_public_distribution_gb,
        reserved: sub.reserved_public_distribution_gb,
        effectiveUsed: roundCny(
          sub.used_public_distribution_gb + sub.reserved_public_distribution_gb,
        ),
        limit: sub.public_distribution_limit_gb,
      };
    }
    const unitsLimit =
      sub.status === "trialing" && sub.trial_quota_limit_units !== null
        ? sub.trial_quota_limit_units
        : sub.quota_limit_units;
    return {
      metricKind,
      used: sub.used_units,
      reserved: sub.reserved_units,
      effectiveUsed: roundCny(sub.used_units + sub.reserved_units),
      limit: unitsLimit,
    };
  }

  // -------------------------------------------------------------------------
  // Quota Guard: Reserve -> Settle / Release on Failure / Correct
  // -------------------------------------------------------------------------

  reserveQuota(input: {
    readonly idempotency_key: string;
    readonly billing_account_id: string;
    readonly actor_id: string;
    readonly task_id?: string | null;
    readonly metric_kind: BcQuotaMetricKind;
    readonly billing_mode: BcBillingMode;
    readonly quantity: number;
    readonly estimated_platform_fee_cny?: number;
    readonly external_vendor_account_ref?: string | null;
    readonly deployment_mode?: BcDeploymentMode;
    readonly is_initial_publish?: boolean;
    readonly explicit_publish_consent?: boolean;
  }): BcQuotaReservationResult {
    if (!Number.isFinite(input.quantity) || input.quantity < 0) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
        400,
        "Quota reservation quantity must be a finite non-negative number.",
      );
    }

    const effectiveMode = input.deployment_mode ?? this.deploymentMode;
    const intentFingerprint = sha256Hex(
      canonicalJson({
        billing_account_id: input.billing_account_id,
        actor_id: input.actor_id,
        task_id: input.task_id ?? null,
        metric_kind: input.metric_kind,
        billing_mode: input.billing_mode,
        quantity: input.quantity,
      }),
    );

    const txOutcome = this.runInTransaction<
      | { readonly kind: "ok"; readonly result: BcQuotaReservationResult }
      | { readonly kind: "paused"; readonly error: BcBillingSandboxError }
    >(() => {
      // Idempotency replay check
      const existing = this.db
        .prepare(
          `SELECT * FROM bc_quota_reservations WHERE idempotency_key = ?`,
        )
        .get(input.idempotency_key) as QuotaReservationRow | undefined;

      if (existing !== undefined) {
        if (existing.intent_fingerprint !== intentFingerprint) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            409,
            `Quota reservation idempotency_key "${input.idempotency_key}" was already used with different parameters.`,
            {
              idempotency_key: input.idempotency_key,
              existing_reservation_id: existing.reservation_id,
            },
          );
        }
        const subAfter = this.getSubscription(input.billing_account_id);
        const mapped = this.mapReservationRow(existing);
        return {
          kind: "ok",
          result: {
            reservation: mapped,
            idempotent_replay: true,
            warnings:
              mapped.warning_emitted !== null ? [mapped.warning_emitted] : [],
            usage_ratio: null,
            subscription: subAfter,
          },
        };
      }

      // Explicit consent guard for initial public publishing
      if (
        input.metric_kind === "public_cdn_distribution_gb" &&
        input.is_initial_publish === true &&
        input.explicit_publish_consent !== true
      ) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED,
          403,
          "Public CDN distribution requires explicit user publish consent; private chat and task artifacts never auto-publish.",
        );
      }

      const attribution = this.resolveBillingAttributionSummary(
        input.billing_mode,
        input.estimated_platform_fee_cny ?? 0,
      );
      const sub = this.getSubscription(input.billing_account_id);
      const now = this.nowIso();
      const reservationId = `qres_${randomUUID()}`;

      // Non-metered OR self-hosted private mode never blocks on SaaS metered caps
      const bypassSaasMetering =
        effectiveMode === "private" ||
        sub?.plan_id === "self_hosted" ||
        input.billing_mode !== "platform_metered";

      if (bypassSaasMetering) {
        this.db
          .prepare(
            `INSERT INTO bc_quota_reservations (
              reservation_id, idempotency_key, billing_account_id, actor_id, task_id,
              metric_kind, billing_mode, vendor_cost_visibility,
              estimated_platform_fee_cny, estimated_total_cost_cny, total_cost_known,
              reserved_quantity, settled_quantity, status, warning_emitted,
              external_vendor_account_ref, release_reason, intent_fingerprint,
              created_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'reserved', NULL, ?, NULL, ?, ?, NULL)`,
          )
          .run(
            reservationId,
            input.idempotency_key,
            input.billing_account_id,
            input.actor_id,
            input.task_id ?? null,
            input.metric_kind,
            input.billing_mode,
            attribution.vendor_cost_visibility,
            attribution.estimated_platform_fee_cny,
            attribution.estimated_total_cost_cny,
            attribution.total_cost_known ? 1 : 0,
            input.quantity,
            input.external_vendor_account_ref ?? null,
            intentFingerprint,
            now,
          );

        const createdRow = this.db
          .prepare(
            `SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`,
          )
          .get(reservationId) as unknown as QuotaReservationRow;

        return {
          kind: "ok",
          result: {
            reservation: this.mapReservationRow(createdRow),
            idempotent_replay: false,
            warnings: [],
            usage_ratio: null,
            subscription: sub,
          },
        };
      }

      if (sub === null) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
          404,
          `Billing account "${input.billing_account_id}" not found for metered quota reservation.`,
          { billing_account_id: input.billing_account_id },
        );
      }

      if (
        sub.status === "expired" ||
        sub.status === "canceled_retention" ||
        sub.status === "past_due_grace"
      ) {
        this.recordQuotaEvent({
          billing_account_id: sub.billing_account_id,
          event_kind: "quota_paused_100pct",
          metric_kind: input.metric_kind,
          usage_ratio: 1,
          details: {
            reason: `subscription_${sub.status}`,
            auto_overage_charge_attempted: false,
            readers_charged: false,
            always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
          },
        });
        return {
          kind: "paused",
          error: new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
            402,
            `Metered quota paused while subscription status is "${sub.status}". No auto-overage charge attempted.`,
            {
              billing_account_id: sub.billing_account_id,
              subscription_status: sub.status,
              auto_overage_charge_attempted: false,
              auto_upgrade_attempted: false,
              readers_charged: false,
              retention_window_ends_at: sub.retention_window_ends_at,
              always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
            },
          ),
        };
      }

      const metricInfo = this.getMetricUsageAndLimit(sub, input.metric_kind);
      const projected = roundCny(metricInfo.effectiveUsed + input.quantity);
      const planQuotas = this.getPlanEntitlement(
        sub.plan_id,
      ).configurable_quotas;
      const warnRatio = planQuotas.quota_warning_threshold_ratio;
      const pauseRatio = planQuotas.quota_pause_threshold_ratio;

      if (metricInfo.limit !== null) {
        const currentRatio =
          metricInfo.limit > 0 ? metricInfo.effectiveUsed / metricInfo.limit : 1;
        const projectedRatio =
          metricInfo.limit > 0 ? projected / metricInfo.limit : 1;

        if (currentRatio >= pauseRatio || projected > metricInfo.limit) {
          const isPublicDist =
            input.metric_kind === "public_cdn_distribution_gb";
          if (isPublicDist) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET public_distribution_paused = 1, updated_at = ?
                 WHERE billing_account_id = ?`,
              )
              .run(now, sub.billing_account_id);
          }

          this.recordQuotaEvent({
            billing_account_id: sub.billing_account_id,
            event_kind: isPublicDist
              ? "public_distribution_capped"
              : "quota_paused_100pct",
            metric_kind: input.metric_kind,
            usage_ratio: roundCny(projectedRatio),
            details: {
              used: metricInfo.used,
              reserved: metricInfo.reserved,
              requested: input.quantity,
              limit: metricInfo.limit,
              auto_overage_charge_attempted: false,
              auto_upgrade_attempted: false,
              readers_charged: false,
              always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
            },
          });

          return {
            kind: "paused",
            error: new BcBillingSandboxError(
              BC_BILLING_ERROR_CODES.QUOTA_PAUSED_NO_AUTO_OVERAGE,
              402,
              isPublicDist
                ? `Publisher public distribution budget cap (${String(metricInfo.limit)} GB) reached; pausing new excess public distribution without charging readers or auto-billing overage.`
                : `Metered quota "${input.metric_kind}" paused at 100% cap (${String(metricInfo.effectiveUsed)} + ${String(input.quantity)} > ${String(metricInfo.limit)}). No auto-overage charge attempted.`,
              {
                billing_account_id: sub.billing_account_id,
                metric_kind: input.metric_kind,
                used: metricInfo.used,
                reserved: metricInfo.reserved,
                requested: input.quantity,
                limit: metricInfo.limit,
                usage_ratio: roundCny(projectedRatio),
                auto_overage_charge_attempted: false,
                auto_upgrade_attempted: false,
                readers_charged: false,
                always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
              },
            ),
          };
        }

        // Apply reservation atomically
        this.incrementReservedColumn(
          sub.billing_account_id,
          input.metric_kind,
          input.quantity,
          now,
        );

        const warningEmitted: "quota_warning_80pct" | null =
          projectedRatio >= warnRatio ? "quota_warning_80pct" : null;

        this.db
          .prepare(
            `INSERT INTO bc_quota_reservations (
              reservation_id, idempotency_key, billing_account_id, actor_id, task_id,
              metric_kind, billing_mode, vendor_cost_visibility,
              estimated_platform_fee_cny, estimated_total_cost_cny, total_cost_known,
              reserved_quantity, settled_quantity, status, warning_emitted,
              external_vendor_account_ref, release_reason, intent_fingerprint,
              created_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'reserved', ?, ?, NULL, ?, ?, NULL)`,
          )
          .run(
            reservationId,
            input.idempotency_key,
            input.billing_account_id,
            input.actor_id,
            input.task_id ?? null,
            input.metric_kind,
            input.billing_mode,
            attribution.vendor_cost_visibility,
            attribution.estimated_platform_fee_cny,
            attribution.estimated_total_cost_cny,
            attribution.total_cost_known ? 1 : 0,
            input.quantity,
            warningEmitted,
            input.external_vendor_account_ref ?? null,
            intentFingerprint,
            now,
          );

        if (warningEmitted !== null) {
          this.recordQuotaEvent({
            billing_account_id: sub.billing_account_id,
            event_kind: "quota_warning_80pct",
            metric_kind: input.metric_kind,
            usage_ratio: roundCny(projectedRatio),
            details: {
              reservation_id: reservationId,
              projected_effective_usage: projected,
              limit: metricInfo.limit,
              threshold_ratio: warnRatio,
            },
          });
        }

        const createdRow = this.db
          .prepare(
            `SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`,
          )
          .get(reservationId) as unknown as QuotaReservationRow;

        return {
          kind: "ok",
          result: {
            reservation: this.mapReservationRow(createdRow),
            idempotent_replay: false,
            warnings: warningEmitted !== null ? [warningEmitted] : [],
            usage_ratio: roundCny(projectedRatio),
            subscription: this.getSubscription(sub.billing_account_id),
          },
        };
      }

      // Unlimited operator-configured SaaS test override (limit === null)
      this.incrementReservedColumn(
        sub.billing_account_id,
        input.metric_kind,
        input.quantity,
        now,
      );
      this.db
        .prepare(
          `INSERT INTO bc_quota_reservations (
            reservation_id, idempotency_key, billing_account_id, actor_id, task_id,
            metric_kind, billing_mode, vendor_cost_visibility,
            estimated_platform_fee_cny, estimated_total_cost_cny, total_cost_known,
            reserved_quantity, settled_quantity, status, warning_emitted,
            external_vendor_account_ref, release_reason, intent_fingerprint,
            created_at, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'reserved', NULL, ?, NULL, ?, ?, NULL)`,
        )
        .run(
          reservationId,
          input.idempotency_key,
          input.billing_account_id,
          input.actor_id,
          input.task_id ?? null,
          input.metric_kind,
          input.billing_mode,
          attribution.vendor_cost_visibility,
          attribution.estimated_platform_fee_cny,
          attribution.estimated_total_cost_cny,
          attribution.total_cost_known ? 1 : 0,
          input.quantity,
          input.external_vendor_account_ref ?? null,
          intentFingerprint,
          now,
        );

      const createdRow = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(reservationId) as unknown as QuotaReservationRow;

      return {
        kind: "ok",
        result: {
          reservation: this.mapReservationRow(createdRow),
          idempotent_replay: false,
          warnings: [],
          usage_ratio: null,
          subscription: this.getSubscription(sub.billing_account_id),
        },
      };
    });

    if (txOutcome.kind === "paused") {
      throw txOutcome.error;
    }
    return txOutcome.result;
  }

  private incrementReservedColumn(
    billingAccountId: string,
    metricKind: BcQuotaMetricKind,
    delta: number,
    nowIso: string,
  ): void {
    const col =
      metricKind === "storage_gb"
        ? "reserved_storage_gb"
        : metricKind === "public_cdn_distribution_gb"
          ? "reserved_public_distribution_gb"
          : "reserved_units";
    this.db
      .prepare(
        `UPDATE bc_sandbox_subscriptions
         SET ${col} = MAX(0, ROUND(${col} + ?, 4)), updated_at = ?
         WHERE billing_account_id = ?`,
      )
      .run(delta, nowIso, billingAccountId);
  }

  private adjustUsedAndReservedColumns(
    billingAccountId: string,
    metricKind: BcQuotaMetricKind,
    usedDelta: number,
    reservedDelta: number,
    nowIso: string,
  ): void {
    const usedCol =
      metricKind === "storage_gb"
        ? "used_storage_gb"
        : metricKind === "public_cdn_distribution_gb"
          ? "used_public_distribution_gb"
          : "used_units";
    const resCol =
      metricKind === "storage_gb"
        ? "reserved_storage_gb"
        : metricKind === "public_cdn_distribution_gb"
          ? "reserved_public_distribution_gb"
          : "reserved_units";
    this.db
      .prepare(
        `UPDATE bc_sandbox_subscriptions
         SET ${usedCol} = MAX(0, ROUND(${usedCol} + ?, 4)),
             ${resCol} = MAX(0, ROUND(${resCol} + ?, 4)),
             updated_at = ?
         WHERE billing_account_id = ?`,
      )
      .run(usedDelta, reservedDelta, nowIso, billingAccountId);
  }

  settleQuota(input: {
    readonly reservation_id: string;
    readonly actual_quantity: number;
    readonly note?: string;
  }): BcQuotaReservationView {
    if (!Number.isFinite(input.actual_quantity) || input.actual_quantity < 0) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
        400,
        "actual_quantity must be a finite non-negative number.",
      );
    }

    return this.runInTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(input.reservation_id) as QuotaReservationRow | undefined;

      if (row === undefined) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_NOT_FOUND,
          404,
          `Quota reservation "${input.reservation_id}" not found.`,
        );
      }

      // Idempotent settle when called again with same actual_quantity
      if (row.status === "settled") {
        if (row.settled_quantity === input.actual_quantity) {
          return this.mapReservationRow(row);
        }
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_ALREADY_RESOLVED,
          409,
          `Quota reservation "${input.reservation_id}" was already settled with quantity ${String(row.settled_quantity)}.`,
        );
      }

      if (row.status !== "reserved") {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_ALREADY_RESOLVED,
          409,
          `Quota reservation "${input.reservation_id}" is already in status "${row.status}".`,
        );
      }

      const now = this.nowIso();
      if (row.billing_mode === "platform_metered") {
        const sub = this.getSubscription(row.billing_account_id);
        if (sub !== null && sub.plan_id !== "self_hosted") {
          this.adjustUsedAndReservedColumns(
            row.billing_account_id,
            row.metric_kind,
            input.actual_quantity,
            -row.reserved_quantity,
            now,
          );
        }
      }

      this.db
        .prepare(
          `UPDATE bc_quota_reservations
           SET status = 'settled', settled_quantity = ?, release_reason = ?, resolved_at = ?
           WHERE reservation_id = ?`,
        )
        .run(input.actual_quantity, input.note ?? null, now, row.reservation_id);

      const updated = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(row.reservation_id) as unknown as QuotaReservationRow;

      return this.mapReservationRow(updated);
    });
  }

  /**
   * Immediately releases reserved quota when a task fails or is canceled so capacity never leaks!
   */
  releaseQuotaOnFailure(input: {
    readonly reservation_id: string;
    readonly reason: "task_failed" | "task_canceled" | "timeout" | "upstream_error";
    readonly note?: string;
  }): BcQuotaReservationView {
    return this.runInTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(input.reservation_id) as QuotaReservationRow | undefined;

      if (row === undefined) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_NOT_FOUND,
          404,
          `Quota reservation "${input.reservation_id}" not found.`,
        );
      }

      // Idempotent release if already released
      if (
        row.status === "released_failed" ||
        row.status === "released_canceled"
      ) {
        return this.mapReservationRow(row);
      }

      if (row.status !== "reserved") {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_ALREADY_RESOLVED,
          409,
          `Cannot release reservation "${input.reservation_id}" in status "${row.status}"; use correctQuotaSettlement instead.`,
        );
      }

      const now = this.nowIso();
      const targetStatus: BcQuotaReservationStatus =
        input.reason === "task_canceled"
          ? "released_canceled"
          : "released_failed";

      if (row.billing_mode === "platform_metered") {
        const sub = this.getSubscription(row.billing_account_id);
        if (sub !== null && sub.plan_id !== "self_hosted") {
          this.adjustUsedAndReservedColumns(
            row.billing_account_id,
            row.metric_kind,
            0,
            -row.reserved_quantity,
            now,
          );
        }
      }

      this.db
        .prepare(
          `UPDATE bc_quota_reservations
           SET status = ?, settled_quantity = 0, release_reason = ?, resolved_at = ?
           WHERE reservation_id = ?`,
        )
        .run(
          targetStatus,
          input.note !== undefined ? `${input.reason}: ${input.note}` : input.reason,
          now,
          row.reservation_id,
        );

      this.recordQuotaEvent({
        billing_account_id: row.billing_account_id,
        event_kind: "quota_reservation_released",
        metric_kind: row.metric_kind,
        details: {
          reservation_id: row.reservation_id,
          released_quantity: row.reserved_quantity,
          reason: input.reason,
        },
      });

      const updated = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(row.reservation_id) as unknown as QuotaReservationRow;

      return this.mapReservationRow(updated);
    });
  }

  correctQuotaSettlement(input: {
    readonly reservation_id: string;
    readonly corrected_quantity: number;
    readonly reason: string;
  }): BcQuotaReservationView {
    if (
      !Number.isFinite(input.corrected_quantity) ||
      input.corrected_quantity < 0
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
        400,
        "corrected_quantity must be a finite non-negative number.",
      );
    }

    return this.runInTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(input.reservation_id) as QuotaReservationRow | undefined;

      if (row === undefined) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.RESERVATION_NOT_FOUND,
          404,
          `Quota reservation "${input.reservation_id}" not found.`,
        );
      }

      const now = this.nowIso();
      if (row.billing_mode === "platform_metered") {
        const sub = this.getSubscription(row.billing_account_id);
        if (sub !== null && sub.plan_id !== "self_hosted") {
          if (row.status === "reserved") {
            this.adjustUsedAndReservedColumns(
              row.billing_account_id,
              row.metric_kind,
              input.corrected_quantity,
              -row.reserved_quantity,
              now,
            );
          } else {
            const prevUsed = row.settled_quantity ?? 0;
            const delta = input.corrected_quantity - prevUsed;
            this.adjustUsedAndReservedColumns(
              row.billing_account_id,
              row.metric_kind,
              delta,
              0,
              now,
            );
          }
        }
      }

      this.db
        .prepare(
          `UPDATE bc_quota_reservations
           SET status = 'corrected', settled_quantity = ?, release_reason = ?, resolved_at = ?
           WHERE reservation_id = ?`,
        )
        .run(input.corrected_quantity, input.reason, now, row.reservation_id);

      const updated = this.db
        .prepare(`SELECT * FROM bc_quota_reservations WHERE reservation_id = ?`)
        .get(row.reservation_id) as unknown as QuotaReservationRow;

      return this.mapReservationRow(updated);
    });
  }

  listQuotaEvents(billingAccountId: string): readonly BcQuotaAuditEventView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_billing_quota_events WHERE billing_account_id = ? ORDER BY created_at ASC`,
      )
      .all(billingAccountId) as unknown as QuotaEventRow[];
    return rows.map((row) => this.mapQuotaEventRow(row));
  }

  listQuotaReservations(
    billingAccountId: string,
  ): readonly BcQuotaReservationView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_quota_reservations WHERE billing_account_id = ? ORDER BY created_at ASC`,
      )
      .all(billingAccountId) as unknown as QuotaReservationRow[];
    return rows.map((row) => this.mapReservationRow(row));
  }

  // -------------------------------------------------------------------------
  // Payment Sandbox & Webhook Replay Reconciliation (`processSandboxWebhook`)
  // -------------------------------------------------------------------------

  signSandboxWebhook(
    timestampMs: number,
    webhookEventId: string,
    rawBody: string,
  ): string {
    if (this.webhookSecret === null) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
        400,
        "webhookSecret is not configured on this BillingAndEntitlementsSandbox instance.",
      );
    }
    return createHmac("sha256", this.webhookSecret)
      .update(`${String(timestampMs)}.${webhookEventId}.${rawBody}`, "utf8")
      .digest("hex");
  }

  private verifyWebhookSignatureIfRequired(input: BcSandboxWebhookInput): void {
    if (this.webhookSecret === null && input.signature === undefined) {
      return;
    }
    if (this.webhookSecret === null) {
      return;
    }
    if (input.signature === undefined) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
        401,
        "Missing sandbox webhook HMAC signature.",
      );
    }

    const nowMs = this.nowFn().getTime();
    if (Math.abs(nowMs - input.signature.timestamp_ms) > this.webhookMaxSkewMs) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
        401,
        "Sandbox webhook timestamp outside allowed replay skew window.",
      );
    }

    const expectedHex = this.signSandboxWebhook(
      input.signature.timestamp_ms,
      input.webhook_event_id,
      input.signature.raw_body,
    );
    const providedBuf = Buffer.from(input.signature.signature_hex, "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");
    if (
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
        401,
        "Invalid sandbox webhook HMAC signature.",
      );
    }
  }

  processSandboxWebhook(input: BcSandboxWebhookInput): BcWebhookProcessResult {
    // 1. Strict sandbox-only enforcement — NEVER allow real live payment ingestion!
    if (input.is_sandbox === false) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.REAL_PAYMENT_NOT_AUTHORIZED,
        403,
        "Live non-sandbox payment webhooks are strictly rejected in BC10; real payment requires separate authorization (BC13).",
      );
    }
    if (
      input.revenue_recognition_class !== undefined &&
      input.revenue_recognition_class !== SANDBOX_REVENUE_RECOGNITION_CLASS
    ) {
      throw new BcBillingSandboxError(
        BC_BILLING_ERROR_CODES.REAL_PAYMENT_NOT_AUTHORIZED,
        403,
        `Webhook revenue_recognition_class must be "${SANDBOX_REVENUE_RECOGNITION_CLASS}".`,
      );
    }

    // 2. Optional HMAC verification
    this.verifyWebhookSignatureIfRequired(input);

    const canonicalPayload = canonicalJson({
      webhook_event_id: input.webhook_event_id,
      event_type: input.event_type,
      billing_account_id: input.billing_account_id,
      subscription_id: input.subscription_id ?? null,
      plan_id: input.plan_id ?? null,
      billing_cycle: input.billing_cycle ?? null,
      billable_seats: input.billable_seats ?? null,
      gross_amount_cny: input.gross_amount_cny ?? null,
      discount_cny: input.discount_cny ?? null,
      refund_amount_cny: input.refund_amount_cny ?? null,
      original_invoice_id: input.original_invoice_id ?? null,
      occurred_at: input.occurred_at ?? null,
    });
    const payloadSha256 = sha256Hex(canonicalPayload);

    return this.runInTransaction(() => {
      // 3. Idempotent duplicate webhook replay guard
      const existingEvent = this.db
        .prepare(
          `SELECT * FROM bc_sandbox_webhook_events WHERE webhook_event_id = ?`,
        )
        .get(input.webhook_event_id) as WebhookEventRow | undefined;

      if (existingEvent !== undefined) {
        if (existingEvent.payload_sha256 !== payloadSha256) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.WEBHOOK_IDEMPOTENCY_CONFLICT,
            409,
            `Webhook event "${input.webhook_event_id}" was replayed with a conflicting payload hash.`,
            {
              webhook_event_id: input.webhook_event_id,
              expected_payload_sha256: existingEvent.payload_sha256,
              actual_payload_sha256: payloadSha256,
            },
          );
        }

        const nextReplayCount = existingEvent.replay_count + 1;
        this.db
          .prepare(
            `UPDATE bc_sandbox_webhook_events
             SET replay_count = ?
             WHERE webhook_event_id = ?`,
          )
          .run(nextReplayCount, input.webhook_event_id);

        const sub = this.getSubscription(existingEvent.billing_account_id);
        if (sub === null) {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
            404,
            `Subscription missing for replayed webhook "${input.webhook_event_id}".`,
          );
        }
        const invoiceRow =
          existingEvent.result_invoice_id !== null
            ? (this.db
                .prepare(`SELECT * FROM bc_sandbox_invoices WHERE invoice_id = ?`)
                .get(existingEvent.result_invoice_id) as InvoiceRow | undefined)
            : undefined;

        return {
          webhook_event_id: input.webhook_event_id,
          event_type: existingEvent.event_type,
          status: "duplicate_ignored",
          idempotent_replay: true,
          replay_count: nextReplayCount,
          is_sandbox: true,
          revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
          excluded_from_e4_revenue: true,
          subscription: sub,
          invoice: invoiceRow !== undefined ? this.mapInvoiceRow(invoiceRow) : null,
        };
      }

      const receivedAt = this.nowIso();
      const occurredAt = input.occurred_at ?? receivedAt;
      const periodKey = toPeriodKey(occurredAt);

      // Ensure subscription exists for checkout.succeeded, or fetch existing for lifecycle transitions
      let sub = this.getSubscription(input.billing_account_id);
      if (sub === null) {
        if (input.event_type === "checkout.succeeded") {
          const initialPlan = input.plan_id ?? "pro";
          sub = this.createSandboxSubscription({
            billing_account_id: input.billing_account_id,
            owner_actor_id: input.owner_actor_id ?? `actor_${input.billing_account_id}`,
            account_kind:
              input.account_kind ?? (initialPlan === "team" ? "team" : "personal"),
            plan_id: initialPlan,
            billing_cycle: input.billing_cycle ?? "monthly",
            billable_seats: input.billable_seats ?? 1,
            status: "active",
          });
        } else {
          throw new BcBillingSandboxError(
            BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
            404,
            `No sandbox subscription exists for billing_account_id "${input.billing_account_id}".`,
            { billing_account_id: input.billing_account_id },
          );
        }
      }

      const lastOccurredMs =
        sub.last_event_occurred_at !== null
          ? Date.parse(sub.last_event_occurred_at)
          : -Infinity;
      const currentOccurredMs = Date.parse(occurredAt);
      const isOutOfOrder =
        Number.isFinite(lastOccurredMs) &&
        Number.isFinite(currentOccurredMs) &&
        currentOccurredMs < lastOccurredMs;

      let createdInvoice: BcSandboxInvoiceView | null = null;
      let processedStatus: "applied" | "out_of_order_reconciled" = isOutOfOrder
        ? "out_of_order_reconciled"
        : "applied";

      const nextWebhookSeq = sub.last_webhook_seq + 1;
      const effectiveLastOccurredAt = isOutOfOrder
        ? sub.last_event_occurred_at
        : occurredAt;

      switch (input.event_type) {
        case "checkout.succeeded": {
          const planId = input.plan_id ?? sub.plan_id;
          const plan = this.getPlanEntitlement(planId);
          const cycle: BcBillingCycle =
            input.billing_cycle ??
            (planId === "free" || planId === "self_hosted" ? "none" : "monthly");
          const seats = Math.max(1, input.billable_seats ?? sub.billable_seats);
          const defaultGross =
            cycle === "annual"
              ? roundCny(plan.pricing.annual_cny * seats)
              : cycle === "monthly"
                ? roundCny(plan.pricing.monthly_cny * seats)
                : 0;
          const gross = roundCny(input.gross_amount_cny ?? defaultGross);
          const discount = roundCny(input.discount_cny ?? 0);
          const cashCollected = roundCny(Math.max(0, gross - discount));
          const monthlyRecognized =
            cycle === "annual"
              ? roundCny(cashCollected / 12)
              : cashCollected;
          const limits = this.resolvePlanQuotaLimits(planId, seats);
          const serviceEnd = addDaysIso(
            occurredAt,
            cycle === "annual" ? 365 : 30,
          );

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET plan_id = ?, billing_cycle = ?, status = 'active',
                     billable_seats = ?, price_status = ?,
                     monthly_list_price_cny = ?, annual_list_price_cny = ?,
                     monthly_amortized_revenue_cny = ?,
                     grace_until = NULL, retention_window_ends_at = NULL,
                     quota_limit_units = ?, storage_limit_gb = ?, public_distribution_limit_gb = ?,
                     public_distribution_paused = 0,
                     last_webhook_seq = ?, last_event_occurred_at = ?, updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                planId,
                cycle,
                seats,
                plan.pricing.price_status,
                roundCny(plan.pricing.monthly_cny * seats),
                roundCny(plan.pricing.annual_cny * seats),
                monthlyRecognized,
                limits.quota_limit_units,
                limits.storage_limit_gb,
                limits.public_distribution_limit_gb,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          createdInvoice = this.insertSandboxInvoice({
            subscription_id: sub.subscription_id,
            billing_account_id: sub.billing_account_id,
            webhook_event_id: input.webhook_event_id,
            invoice_kind: "charge",
            status: "paid",
            plan_id: planId,
            billing_cycle: cycle,
            billable_seats: seats,
            service_period_start: occurredAt,
            service_period_end: serviceEnd,
            period_key: periodKey,
            gross_amount_cny: gross,
            discount_cny: discount,
            cash_collected_cny: cashCollected,
            refunded_cny: 0,
            net_cash_cny: cashCollected,
            monthly_recognized_revenue_cny: monthlyRecognized,
            tax_cny: input.tax_cny ?? null,
            tax_status: input.tax_status ?? "unknown",
            payment_channel_fee_cny: input.payment_channel_fee_cny ?? null,
            payment_channel_fee_status:
              input.payment_channel_fee_status ?? "unknown",
            original_invoice_id: null,
            occurred_at: occurredAt,
            settled_at: receivedAt,
            created_at: receivedAt,
          });
          break;
        }

        case "payment.failed": {
          const graceDays = input.grace_days ?? 7;
          const graceUntil = addDaysIso(occurredAt, graceDays);
          const plan = this.getPlanEntitlement(sub.plan_id);
          const attemptedGross = roundCny(
            input.gross_amount_cny ??
              (sub.billing_cycle === "annual"
                ? plan.pricing.annual_cny * sub.billable_seats
                : plan.pricing.monthly_cny * sub.billable_seats),
          );

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET status = 'past_due_grace',
                     grace_until = ?,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                graceUntil,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          createdInvoice = this.insertSandboxInvoice({
            subscription_id: sub.subscription_id,
            billing_account_id: sub.billing_account_id,
            webhook_event_id: input.webhook_event_id,
            invoice_kind: "charge",
            status: "failed",
            plan_id: sub.plan_id,
            billing_cycle: sub.billing_cycle,
            billable_seats: sub.billable_seats,
            service_period_start: occurredAt,
            service_period_end: addDaysIso(
              occurredAt,
              sub.billing_cycle === "annual" ? 365 : 30,
            ),
            period_key: periodKey,
            gross_amount_cny: attemptedGross,
            discount_cny: 0,
            cash_collected_cny: 0,
            refunded_cny: 0,
            net_cash_cny: 0,
            monthly_recognized_revenue_cny: 0,
            tax_cny: null,
            tax_status: "unknown",
            payment_channel_fee_cny: null,
            payment_channel_fee_status: "unknown",
            original_invoice_id: input.original_invoice_id ?? null,
            occurred_at: occurredAt,
            settled_at: null,
            created_at: receivedAt,
          });
          break;
        }

        case "payment.delayed_settled": {
          const planId = input.plan_id ?? sub.plan_id;
          const plan = this.getPlanEntitlement(planId);
          const cycle: BcBillingCycle =
            input.billing_cycle ??
            (sub.billing_cycle !== "none" ? sub.billing_cycle : "monthly");
          const seats = Math.max(1, input.billable_seats ?? sub.billable_seats);
          const defaultGross =
            cycle === "annual"
              ? roundCny(plan.pricing.annual_cny * seats)
              : roundCny(plan.pricing.monthly_cny * seats);
          const gross = roundCny(input.gross_amount_cny ?? defaultGross);
          const discount = roundCny(input.discount_cny ?? 0);
          const cashCollected = roundCny(Math.max(0, gross - discount));
          const monthlyRecognized =
            cycle === "annual"
              ? roundCny(cashCollected / 12)
              : cashCollected;

          // If settling a delayed payment after past_due_grace and not superseded by a newer cancellation/downgrade, restore active!
          const shouldRestoreActive =
            !isOutOfOrder || sub.status === "past_due_grace";
          if (shouldRestoreActive && sub.status !== "canceled_retention") {
            const limits = this.resolvePlanQuotaLimits(planId, seats);
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET status = 'active',
                     plan_id = ?,
                     billing_cycle = ?,
                     billable_seats = ?,
                     monthly_amortized_revenue_cny = ?,
                     grace_until = NULL,
                     quota_limit_units = ?,
                     storage_limit_gb = ?,
                     public_distribution_limit_gb = ?,
                     public_distribution_paused = 0,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                planId,
                cycle,
                seats,
                monthlyRecognized,
                limits.quota_limit_units,
                limits.storage_limit_gb,
                limits.public_distribution_limit_gb,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          } else {
            processedStatus = "out_of_order_reconciled";
          }

          createdInvoice = this.insertSandboxInvoice({
            subscription_id: sub.subscription_id,
            billing_account_id: sub.billing_account_id,
            webhook_event_id: input.webhook_event_id,
            invoice_kind: "charge",
            status: "delayed_settled",
            plan_id: planId,
            billing_cycle: cycle,
            billable_seats: seats,
            service_period_start: occurredAt,
            service_period_end: addDaysIso(
              occurredAt,
              cycle === "annual" ? 365 : 30,
            ),
            period_key: periodKey,
            gross_amount_cny: gross,
            discount_cny: discount,
            cash_collected_cny: cashCollected,
            refunded_cny: 0,
            net_cash_cny: cashCollected,
            monthly_recognized_revenue_cny: monthlyRecognized,
            tax_cny: input.tax_cny ?? null,
            tax_status: input.tax_status ?? "unknown",
            payment_channel_fee_cny: input.payment_channel_fee_cny ?? null,
            payment_channel_fee_status:
              input.payment_channel_fee_status ?? "unknown",
            original_invoice_id: input.original_invoice_id ?? null,
            occurred_at: occurredAt,
            settled_at: receivedAt,
            created_at: receivedAt,
          });
          break;
        }

        case "subscription.upgraded": {
          const targetPlanId = input.plan_id ?? "pro";
          const targetPlan = this.getPlanEntitlement(targetPlanId);
          const cycle: BcBillingCycle =
            input.billing_cycle ??
            (sub.billing_cycle !== "none" ? sub.billing_cycle : "monthly");
          const seats = Math.max(1, input.billable_seats ?? sub.billable_seats);
          const defaultGross =
            cycle === "annual"
              ? roundCny(targetPlan.pricing.annual_cny * seats)
              : roundCny(targetPlan.pricing.monthly_cny * seats);
          const prorationGross = roundCny(input.gross_amount_cny ?? defaultGross);
          const discount = roundCny(input.discount_cny ?? 0);
          const cashCollected = roundCny(Math.max(0, prorationGross - discount));
          const monthlyRecognized =
            cycle === "annual"
              ? roundCny(cashCollected / 12)
              : cashCollected;
          const limits = this.resolvePlanQuotaLimits(targetPlanId, seats);

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET plan_id = ?, billing_cycle = ?, status = 'active',
                     billable_seats = ?, price_status = ?,
                     monthly_list_price_cny = ?, annual_list_price_cny = ?,
                     monthly_amortized_revenue_cny = ?,
                     quota_limit_units = ?, storage_limit_gb = ?, public_distribution_limit_gb = ?,
                     public_distribution_paused = 0,
                     grace_until = NULL, retention_window_ends_at = NULL,
                     last_webhook_seq = ?, last_event_occurred_at = ?, updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                targetPlanId,
                cycle,
                seats,
                targetPlan.pricing.price_status,
                roundCny(targetPlan.pricing.monthly_cny * seats),
                roundCny(targetPlan.pricing.annual_cny * seats),
                cycle === "annual"
                  ? roundCny((targetPlan.pricing.annual_cny * seats) / 12)
                  : roundCny(targetPlan.pricing.monthly_cny * seats),
                limits.quota_limit_units,
                limits.storage_limit_gb,
                limits.public_distribution_limit_gb,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          if (cashCollected > 0) {
            createdInvoice = this.insertSandboxInvoice({
              subscription_id: sub.subscription_id,
              billing_account_id: sub.billing_account_id,
              webhook_event_id: input.webhook_event_id,
              invoice_kind: "upgrade_proration",
              status: "paid",
              plan_id: targetPlanId,
              billing_cycle: cycle,
              billable_seats: seats,
              service_period_start: occurredAt,
              service_period_end: addDaysIso(
                occurredAt,
                cycle === "annual" ? 365 : 30,
              ),
              period_key: periodKey,
              gross_amount_cny: prorationGross,
              discount_cny: discount,
              cash_collected_cny: cashCollected,
              refunded_cny: 0,
              net_cash_cny: cashCollected,
              monthly_recognized_revenue_cny: monthlyRecognized,
              tax_cny: input.tax_cny ?? null,
              tax_status: input.tax_status ?? "unknown",
              payment_channel_fee_cny: input.payment_channel_fee_cny ?? null,
              payment_channel_fee_status:
                input.payment_channel_fee_status ?? "unknown",
              original_invoice_id: null,
              occurred_at: occurredAt,
              settled_at: receivedAt,
              created_at: receivedAt,
            });
          }
          break;
        }

        case "subscription.downgraded": {
          const targetPlanId = input.plan_id ?? "free";
          const targetPlan = this.getPlanEntitlement(targetPlanId);
          const cycle: BcBillingCycle =
            targetPlanId === "free" || targetPlanId === "self_hosted"
              ? "none"
              : (input.billing_cycle ?? sub.billing_cycle);
          const seats = Math.max(1, input.billable_seats ?? sub.billable_seats);
          const limits = this.resolvePlanQuotaLimits(targetPlanId, seats);
          const retentionDays =
            input.retention_days ??
            targetPlan.configurable_quotas
              .post_cancellation_read_export_retention_days ??
            90;
          const retentionEndsAt = addDaysIso(occurredAt, retentionDays);

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET plan_id = ?, billing_cycle = ?, status = 'downgraded',
                     billable_seats = ?, price_status = ?,
                     monthly_list_price_cny = ?, annual_list_price_cny = ?,
                     monthly_amortized_revenue_cny = ?,
                     retention_window_ends_at = ?,
                     quota_limit_units = ?, storage_limit_gb = ?, public_distribution_limit_gb = ?,
                     last_webhook_seq = ?, last_event_occurred_at = ?, updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                targetPlanId,
                cycle,
                seats,
                targetPlan.pricing.price_status,
                roundCny(targetPlan.pricing.monthly_cny * seats),
                roundCny(targetPlan.pricing.annual_cny * seats),
                cycle === "annual"
                  ? roundCny((targetPlan.pricing.annual_cny * seats) / 12)
                  : cycle === "monthly"
                    ? roundCny(targetPlan.pricing.monthly_cny * seats)
                    : 0,
                retentionEndsAt,
                limits.quota_limit_units,
                limits.storage_limit_gb,
                limits.public_distribution_limit_gb,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          this.recordQuotaEvent({
            billing_account_id: sub.billing_account_id,
            event_kind: "subscription_downgraded",
            details: {
              previous_plan_id: sub.plan_id,
              new_plan_id: targetPlanId,
              retention_window_ends_at: retentionEndsAt,
              data_deleted: false,
              always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
            },
          });
          break;
        }

        case "seat.changed": {
          const newSeats = input.billable_seats;
          if (newSeats === undefined || !Number.isInteger(newSeats) || newSeats < 1) {
            throw new BcBillingSandboxError(
              BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
              400,
              "seat.changed webhook requires integer billable_seats >= 1.",
            );
          }
          const delta = newSeats - sub.billable_seats;
          if (delta > 0 && input.billing_admin_confirmed !== true) {
            throw new BcBillingSandboxError(
              BC_BILLING_ERROR_CODES.BILLING_CONFIRMATION_REQUIRED,
              403,
              `Increasing billable seats from ${String(sub.billable_seats)} to ${String(newSeats)} requires explicit billing_admin_confirmed=true.`,
              {
                previous_billable_seats: sub.billable_seats,
                requested_billable_seats: newSeats,
                seat_delta: delta,
              },
            );
          }

          const plan = this.getPlanEntitlement(sub.plan_id);
          const limits = this.resolvePlanQuotaLimits(sub.plan_id, newSeats);
          const monthlyList = roundCny(plan.pricing.monthly_cny * newSeats);
          const annualList = roundCny(plan.pricing.annual_cny * newSeats);
          const monthlyAmortized =
            sub.billing_cycle === "annual"
              ? roundCny(annualList / 12)
              : sub.billing_cycle === "monthly"
                ? monthlyList
                : 0;

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET billable_seats = ?,
                     monthly_list_price_cny = ?,
                     annual_list_price_cny = ?,
                     monthly_amortized_revenue_cny = ?,
                     quota_limit_units = ?,
                     storage_limit_gb = ?,
                     public_distribution_limit_gb = ?,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                newSeats,
                monthlyList,
                annualList,
                monthlyAmortized,
                limits.quota_limit_units,
                limits.storage_limit_gb,
                limits.public_distribution_limit_gb,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          if (delta > 0 && sub.billing_cycle !== "none") {
            const defaultAddGross =
              sub.billing_cycle === "annual"
                ? roundCny(plan.pricing.annual_cny * delta)
                : roundCny(plan.pricing.monthly_cny * delta);
            const gross = roundCny(input.gross_amount_cny ?? defaultAddGross);
            const discount = roundCny(input.discount_cny ?? 0);
            const cashCollected = roundCny(Math.max(0, gross - discount));
            const monthlyRec =
              sub.billing_cycle === "annual"
                ? roundCny(cashCollected / 12)
                : cashCollected;

            createdInvoice = this.insertSandboxInvoice({
              subscription_id: sub.subscription_id,
              billing_account_id: sub.billing_account_id,
              webhook_event_id: input.webhook_event_id,
              invoice_kind: "seat_addition",
              status: "paid",
              plan_id: sub.plan_id,
              billing_cycle: sub.billing_cycle,
              billable_seats: delta,
              service_period_start: occurredAt,
              service_period_end: addDaysIso(
                occurredAt,
                sub.billing_cycle === "annual" ? 365 : 30,
              ),
              period_key: periodKey,
              gross_amount_cny: gross,
              discount_cny: discount,
              cash_collected_cny: cashCollected,
              refunded_cny: 0,
              net_cash_cny: cashCollected,
              monthly_recognized_revenue_cny: monthlyRec,
              tax_cny: input.tax_cny ?? null,
              tax_status: input.tax_status ?? "unknown",
              payment_channel_fee_cny: input.payment_channel_fee_cny ?? null,
              payment_channel_fee_status:
                input.payment_channel_fee_status ?? "unknown",
              original_invoice_id: null,
              occurred_at: occurredAt,
              settled_at: receivedAt,
              created_at: receivedAt,
            });
          }
          break;
        }

        case "trial.expired": {
          const retentionDays =
            input.retention_days ??
            this.entitlements.trial_policy
              .post_expiry_read_export_retention_days;
          const retentionEndsAt = addDaysIso(occurredAt, retentionDays);

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET status = 'expired',
                     monthly_amortized_revenue_cny = 0,
                     retention_window_ends_at = ?,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                retentionEndsAt,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          this.recordQuotaEvent({
            billing_account_id: sub.billing_account_id,
            event_kind: "trial_expired",
            details: {
              auto_charge_on_trial_expiry: false,
              retention_window_ends_at: retentionEndsAt,
              data_deleted: false,
              always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
            },
          });
          break;
        }

        case "subscription.canceled": {
          const retentionDays =
            input.retention_days ??
            this.getPlanEntitlement(sub.plan_id).configurable_quotas
              .post_cancellation_read_export_retention_days ??
            90;
          const retentionEndsAt = addDaysIso(occurredAt, retentionDays);

          if (!isOutOfOrder) {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET status = 'canceled_retention',
                     retention_window_ends_at = ?,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                retentionEndsAt,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }

          this.recordQuotaEvent({
            billing_account_id: sub.billing_account_id,
            event_kind: "subscription_canceled_retention",
            details: {
              retention_window_ends_at: retentionEndsAt,
              data_deleted: false,
              always_allowed_actions: ALWAYS_ALLOWED_SAFETY_ACTIONS,
            },
          });
          break;
        }

        case "refund.succeeded": {
          const originalInv =
            input.original_invoice_id !== undefined
              ? (this.db
                  .prepare(
                    `SELECT * FROM bc_sandbox_invoices WHERE invoice_id = ? AND billing_account_id = ?`,
                  )
                  .get(input.original_invoice_id, sub.billing_account_id) as
                  | InvoiceRow
                  | undefined)
              : (this.db
                  .prepare(
                    `SELECT * FROM bc_sandbox_invoices
                     WHERE billing_account_id = ? AND invoice_kind != 'refund' AND status IN ('paid', 'delayed_settled', 'partially_refunded')
                     ORDER BY created_at DESC LIMIT 1`,
                  )
                  .get(sub.billing_account_id) as InvoiceRow | undefined);

          if (originalInv === undefined) {
            throw new BcBillingSandboxError(
              BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
              404,
              "Cannot process refund.succeeded: no refundable original sandbox invoice found.",
              {
                billing_account_id: sub.billing_account_id,
                original_invoice_id: input.original_invoice_id ?? null,
              },
            );
          }

          const remainingRefundable = roundCny(
            originalInv.cash_collected_cny - originalInv.refunded_cny,
          );
          const refundAmount = roundCny(
            input.refund_amount_cny ?? remainingRefundable,
          );
          if (refundAmount <= 0 || refundAmount > remainingRefundable + 0.001) {
            throw new BcBillingSandboxError(
              BC_BILLING_ERROR_CODES.INVALID_BILLING_INPUT,
              400,
              `Refund amount ¥${String(refundAmount)} exceeds refundable balance ¥${String(remainingRefundable)}.`,
              {
                refund_amount_cny: refundAmount,
                remaining_refundable_cny: remainingRefundable,
              },
            );
          }

          const newOriginalRefunded = roundCny(
            originalInv.refunded_cny + refundAmount,
          );
          const fullyRefunded =
            newOriginalRefunded >= originalInv.cash_collected_cny - 0.001;
          const updatedOriginalStatus: BcSandboxInvoiceStatus = fullyRefunded
            ? "refunded"
            : "partially_refunded";

          this.db
            .prepare(
              `UPDATE bc_sandbox_invoices
               SET refunded_cny = ?,
                   net_cash_cny = ?,
                   status = ?
               WHERE invoice_id = ?`,
            )
            .run(
              newOriginalRefunded,
              roundCny(originalInv.cash_collected_cny - newOriginalRefunded),
              updatedOriginalStatus,
              originalInv.invoice_id,
            );

          const monthlyReversal =
            originalInv.billing_cycle === "annual"
              ? -roundCny(refundAmount / 12)
              : -refundAmount;

          createdInvoice = this.insertSandboxInvoice({
            subscription_id: sub.subscription_id,
            billing_account_id: sub.billing_account_id,
            webhook_event_id: input.webhook_event_id,
            invoice_kind: "refund",
            status: "refunded",
            plan_id: originalInv.plan_id,
            billing_cycle: originalInv.billing_cycle,
            billable_seats: originalInv.billable_seats,
            service_period_start: originalInv.service_period_start,
            service_period_end: originalInv.service_period_end,
            period_key: periodKey,
            gross_amount_cny: 0,
            discount_cny: 0,
            cash_collected_cny: -refundAmount,
            refunded_cny: refundAmount,
            net_cash_cny: -refundAmount,
            monthly_recognized_revenue_cny: monthlyReversal,
            tax_cny: input.tax_cny ?? null,
            tax_status: input.tax_status ?? "unknown",
            payment_channel_fee_cny: input.payment_channel_fee_cny ?? null,
            payment_channel_fee_status:
              input.payment_channel_fee_status ?? "unknown",
            original_invoice_id: originalInv.invoice_id,
            occurred_at: occurredAt,
            settled_at: receivedAt,
            created_at: receivedAt,
          });

          // Reconcile amortized monthly revenue on subscription if fully refunded
          if (fullyRefunded && !isOutOfOrder) {
            const retentionDays =
              input.retention_days ??
              this.getPlanEntitlement(sub.plan_id).configurable_quotas
                .post_cancellation_read_export_retention_days ??
              90;
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET status = 'canceled_retention',
                     monthly_amortized_revenue_cny = 0,
                     retention_window_ends_at = ?,
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                addDaysIso(occurredAt, retentionDays),
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          } else {
            this.db
              .prepare(
                `UPDATE bc_sandbox_subscriptions
                 SET monthly_amortized_revenue_cny = MAX(0, ROUND(monthly_amortized_revenue_cny + ?, 2)),
                     last_webhook_seq = ?,
                     last_event_occurred_at = ?,
                     updated_at = ?
                 WHERE subscription_id = ?`,
              )
              .run(
                monthlyReversal,
                nextWebhookSeq,
                effectiveLastOccurredAt,
                receivedAt,
                sub.subscription_id,
              );
          }
          break;
        }
      }

      const updatedSub = this.getSubscription(sub.billing_account_id);
      if (updatedSub === null) {
        throw new BcBillingSandboxError(
          BC_BILLING_ERROR_CODES.SUBSCRIPTION_NOT_FOUND,
          500,
          "Updated sandbox subscription could not be loaded.",
        );
      }

      this.db
        .prepare(
          `INSERT INTO bc_sandbox_webhook_events (
            webhook_event_id, provider, event_type, subscription_id, billing_account_id,
            payload_sha256, payload_json, occurred_at, received_at,
            processed_status, result_invoice_id, result_summary_json, replay_count,
            is_sandbox, revenue_recognition_class
          ) VALUES (?, 'botcamp_payment_sandbox', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 'sandbox_test_non_revenue')`,
        )
        .run(
          input.webhook_event_id,
          input.event_type,
          updatedSub.subscription_id,
          updatedSub.billing_account_id,
          payloadSha256,
          canonicalPayload,
          occurredAt,
          receivedAt,
          processedStatus,
          createdInvoice?.invoice_id ?? null,
          JSON.stringify({
            subscription_status: updatedSub.status,
            plan_id: updatedSub.plan_id,
            invoice_id: createdInvoice?.invoice_id ?? null,
          }),
        );

      return {
        webhook_event_id: input.webhook_event_id,
        event_type: input.event_type,
        status: processedStatus,
        idempotent_replay: false,
        replay_count: 0,
        is_sandbox: true,
        revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
        excluded_from_e4_revenue: true,
        subscription: updatedSub,
        invoice: createdInvoice,
      };
    });
  }

  private insertSandboxInvoice(params: {
    readonly subscription_id: string;
    readonly billing_account_id: string;
    readonly webhook_event_id: string;
    readonly invoice_kind: BcSandboxInvoiceKind;
    readonly status: BcSandboxInvoiceStatus;
    readonly plan_id: BcPlanId;
    readonly billing_cycle: BcBillingCycle;
    readonly billable_seats: number;
    readonly service_period_start: string;
    readonly service_period_end: string;
    readonly period_key: string;
    readonly gross_amount_cny: number;
    readonly discount_cny: number;
    readonly cash_collected_cny: number;
    readonly refunded_cny: number;
    readonly net_cash_cny: number;
    readonly monthly_recognized_revenue_cny: number;
    readonly tax_cny: number | null;
    readonly tax_status: string;
    readonly payment_channel_fee_cny: number | null;
    readonly payment_channel_fee_status: string;
    readonly original_invoice_id: string | null;
    readonly occurred_at: string;
    readonly settled_at: string | null;
    readonly created_at: string;
  }): BcSandboxInvoiceView {
    const invoiceId = `inv_sbx_${randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO bc_sandbox_invoices (
          invoice_id, subscription_id, billing_account_id, webhook_event_id,
          invoice_kind, status, plan_id, billing_cycle, billable_seats,
          service_period_start, service_period_end, period_key,
          gross_amount_cny, discount_cny, cash_collected_cny, refunded_cny,
          net_cash_cny, monthly_recognized_revenue_cny,
          tax_cny, tax_status, payment_channel_fee_cny, payment_channel_fee_status,
          original_invoice_id, is_sandbox, revenue_recognition_class,
          occurred_at, settled_at, created_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'sandbox_test_non_revenue',
          ?, ?, ?
        )`,
      )
      .run(
        invoiceId,
        params.subscription_id,
        params.billing_account_id,
        params.webhook_event_id,
        params.invoice_kind,
        params.status,
        params.plan_id,
        params.billing_cycle,
        params.billable_seats,
        params.service_period_start,
        params.service_period_end,
        params.period_key,
        params.gross_amount_cny,
        params.discount_cny,
        params.cash_collected_cny,
        params.refunded_cny,
        params.net_cash_cny,
        params.monthly_recognized_revenue_cny,
        params.tax_cny,
        params.tax_status,
        params.payment_channel_fee_cny,
        params.payment_channel_fee_status,
        params.original_invoice_id,
        params.occurred_at,
        params.settled_at,
        params.created_at,
      );

    const row = this.db
      .prepare(`SELECT * FROM bc_sandbox_invoices WHERE invoice_id = ?`)
      .get(invoiceId) as unknown as InvoiceRow;
    return this.mapInvoiceRow(row);
  }

  listSandboxInvoices(filter?: {
    readonly billing_account_id?: string;
    readonly period_key?: string;
  }): readonly BcSandboxInvoiceView[] {
    const clauses: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter?.billing_account_id !== undefined) {
      clauses.push("billing_account_id = ?");
      args.push(filter.billing_account_id);
    }
    if (filter?.period_key !== undefined) {
      clauses.push("period_key = ?");
      args.push(filter.period_key);
    }
    const whereSql =
      clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_sandbox_invoices ${whereSql} ORDER BY created_at ASC`,
      )
      .all(...args) as unknown as InvoiceRow[];
    return rows.map((row) => this.mapInvoiceRow(row));
  }

  listSandboxWebhookEvents(filter?: {
    readonly billing_account_id?: string;
  }): readonly BcSandboxWebhookEventView[] {
    if (filter?.billing_account_id !== undefined) {
      const rows = this.db
        .prepare(
          `SELECT * FROM bc_sandbox_webhook_events WHERE billing_account_id = ? ORDER BY received_at ASC`,
        )
        .all(filter.billing_account_id) as unknown as WebhookEventRow[];
      return rows.map((row) => this.mapWebhookEventRow(row));
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM bc_sandbox_webhook_events ORDER BY received_at ASC`,
      )
      .all() as unknown as WebhookEventRow[];
    return rows.map((row) => this.mapWebhookEventRow(row));
  }

  reconcileSandboxLedger(filter?: {
    readonly billing_account_id?: string;
    readonly period_key?: string;
  }): BcSandboxReconciliationReport {
    const invoices = this.listSandboxInvoices(filter);
    const webhookEvents = this.listSandboxWebhookEvents(
      filter?.billing_account_id !== undefined
        ? { billing_account_id: filter.billing_account_id }
        : undefined,
    );

    const discrepancies: string[] = [];
    const seenWebhookOnInvoices = new Set<string>();

    let grossCashCollected = 0;
    let totalDiscounts = 0;
    let totalRefunded = 0;
    let monthlyAmortizedNetRevenue = 0;
    let paidOrSettledCount = 0;
    let failedCount = 0;
    let refundCount = 0;

    let taxSum = 0;
    let anyUnknownTax = false;
    let feeSum = 0;
    let anyUnknownFee = false;
    let unknownRateInvoicesCount = 0;

    for (const inv of invoices) {
      if (seenWebhookOnInvoices.has(inv.webhook_event_id)) {
        discrepancies.push(
          `Duplicate invoice detected for webhook_event_id "${inv.webhook_event_id}".`,
        );
      }
      seenWebhookOnInvoices.add(inv.webhook_event_id);

      if (inv.invoice_kind === "refund") {
        refundCount += 1;
        totalRefunded += inv.refunded_cny;
        monthlyAmortizedNetRevenue += inv.monthly_recognized_revenue_cny;
      } else if (inv.status === "failed") {
        failedCount += 1;
      } else {
        paidOrSettledCount += 1;
        grossCashCollected += inv.cash_collected_cny;
        totalDiscounts += inv.discount_cny;
        monthlyAmortizedNetRevenue += inv.monthly_recognized_revenue_cny;
      }

      let hasUnknownRate = false;
      if (inv.tax_cny === null || inv.tax_status === "unknown") {
        anyUnknownTax = true;
        hasUnknownRate = true;
      } else {
        taxSum += inv.tax_cny;
      }
      if (
        inv.payment_channel_fee_cny === null ||
        inv.payment_channel_fee_status === "unknown"
      ) {
        anyUnknownFee = true;
        hasUnknownRate = true;
      } else {
        feeSum += inv.payment_channel_fee_cny;
      }
      if (hasUnknownRate) {
        unknownRateInvoicesCount += 1;
      }
    }

    let totalReplaysSuppressed = 0;
    for (const ev of webhookEvents) {
      totalReplaysSuppressed += ev.replay_count;
      if (ev.result_invoice_id !== null) {
        const exists = invoices.some(
          (inv) => inv.invoice_id === ev.result_invoice_id,
        );
        if (!exists && filter?.period_key === undefined) {
          discrepancies.push(
            `Webhook "${ev.webhook_event_id}" references missing invoice "${ev.result_invoice_id}".`,
          );
        }
      }
    }

    const netCashInflow = roundCny(grossCashCollected - totalRefunded);

    return {
      is_sandbox: true,
      revenue_recognition_class: SANDBOX_REVENUE_RECOGNITION_CLASS,
      excluded_from_e4_revenue: true,
      total_webhook_events: webhookEvents.length,
      total_replays_suppressed: totalReplaysSuppressed,
      unique_invoices_count: invoices.length,
      paid_or_settled_invoices_count: paidOrSettledCount,
      failed_invoices_count: failedCount,
      refund_invoices_count: refundCount,
      gross_cash_collected_cny: roundCny(grossCashCollected),
      total_discounts_cny: roundCny(totalDiscounts),
      total_refunded_cny: roundCny(totalRefunded),
      net_cash_inflow_cny: netCashInflow,
      monthly_amortized_net_revenue_cny: roundCny(monthlyAmortizedNetRevenue),
      tax_cny: anyUnknownTax || invoices.length === 0 ? null : roundCny(taxSum),
      payment_channel_fee_cny:
        anyUnknownFee || invoices.length === 0 ? null : roundCny(feeSum),
      unknown_rate_invoices_count: unknownRateInvoicesCount,
      reconciliation_ok: discrepancies.length === 0,
      discrepancies,
    };
  }

  /**
   * Computes a reconciled contribution report directly from persisted sandbox invoices
   * (including discounts, annual amortization, delayed settlements, and refunds) combined
   * with attributable variable cost inputs.
   */
  computeAccountContributionFromSandboxLedger(params: {
    readonly period_key: string;
    readonly scenario_id?: string;
    readonly scenario_name_zh?: string;
    readonly accounts: readonly {
      readonly billing_account_id: string;
      readonly tax: BcCostLineInput;
      readonly variable_costs: BcContributionAccountInput["variable_costs"];
      readonly support_and_founder_labor_hours?: number;
      readonly user_direct_byok_spend?: BcUserDirectByokSpendInput;
      readonly quota_cap_or_guard_triggered?: string;
    }[];
    readonly unallocated_shared_variable_cost: BcCostLineInput;
  }): BcPlatformContributionReport {
    const accountInputs: BcContributionAccountInput[] = params.accounts.map(
      (item) => {
        const sub = this.getSubscription(item.billing_account_id);
        const reconciled = this.reconcileSandboxLedger({
          billing_account_id: item.billing_account_id,
          period_key: params.period_key,
        });

        return {
          account_id: item.billing_account_id,
          plan_id: sub?.plan_id ?? "free",
          billing_cycle: sub?.billing_cycle ?? "none",
          account_count: 1,
          billable_human_seats: sub?.billable_seats ?? 1,
          cash_collected_cny: roundCny(
            reconciled.gross_cash_collected_cny + reconciled.total_discounts_cny,
          ),
          discount_cny: reconciled.total_discounts_cny,
          refund_cny: reconciled.total_refunded_cny,
          amortized_net_revenue_override_cny:
            reconciled.monthly_amortized_net_revenue_cny,
          tax: item.tax,
          variable_costs: item.variable_costs,
          ...(item.support_and_founder_labor_hours !== undefined
            ? {
                support_and_founder_labor_hours:
                  item.support_and_founder_labor_hours,
              }
            : {}),
          ...(item.user_direct_byok_spend !== undefined
            ? { user_direct_byok_spend: item.user_direct_byok_spend }
            : {}),
          ...(item.quota_cap_or_guard_triggered !== undefined
            ? {
                quota_cap_or_guard_triggered: item.quota_cap_or_guard_triggered,
              }
            : {}),
        };
      },
    );

    return computePeriodContribution({
      period_key: params.period_key,
      ...(params.scenario_id !== undefined
        ? { scenario_id: params.scenario_id }
        : {}),
      ...(params.scenario_name_zh !== undefined
        ? { scenario_name_zh: params.scenario_name_zh }
        : {}),
      is_sandbox: true,
      evidence_scope: "E1",
      accounts: accountInputs,
      unallocated_shared_variable_cost: params.unallocated_shared_variable_cost,
    });
  }
}
