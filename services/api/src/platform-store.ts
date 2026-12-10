import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DatabaseSync,
  type SQLInputValue,
  type StatementSync,
} from "node:sqlite";
import { fileURLToPath } from "node:url";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import { extractFts5Tokens, tokenizeForFts5 } from "@botcamp/content";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleBadgeView,
  type CircleMemberRole,
  type CircleMineralTone,
  type CirclePairingView,
  type CircleSubFilterFacet,
  type CircleSummaryView,
  type ContentModality,
  type CreateCircleRequest,
  type DistributionFeedbackKind,
  type DistributionMilestoneNotice,
  type FeedPaginationAction,
  type PostDistributionMeta,
  type SyncCustomBotItem,
} from "@botcamp/contracts";
import {
  CloudSyncService,
  assertSafeSyncUpstreamUrl,
} from "./cloud-sync-service.js";
import {
  CIRCLE_STEWARD_PRESETS,
  DistributionService,
  deriveEditorialTitle,
  isValidCircleMineralTone,
  isValidContentModality,
  isValidFeedbackKind,
} from "./distribution-service.js";
import {
  BC_LEDGER_ERROR_CODES,
  BC_LEDGER_TASK_STATE_LABELS,
  BcLedgerError,
  BcTaskLedger,
  DEFAULT_ATTEMPT_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  RUNNER_OFFLINE_HEARTBEAT_STALE_MS,
  buildCostDisclosureText,
  canonicalizeLedgerJson,
  computeArtifactContentSha256,
  computeIntentFingerprint,
  computeTargetScopeHash,
  isValidBillingMode,
  isValidLedgerTaskState,
  isValidResourceDomain,
  type BcApprovalActionKind,
  type BcApprovalBindingView,
  type BcApprovalStatus,
  type BcArtifactFileEntry,
  type BcArtifactVersionView,
  type BcBillingAccountMemberView,
  type BcBillingAccountStatus,
  type BcBillingAccountView,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcCostDisclosureView,
  type BcDomainAccessGrantView,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcIdempotentResult,
  type BcLedgerErrorCode,
  type BcLedgerErrorEnvelope,
  type BcLedgerPermissionProfile,
  type BcLedgerTaskState,
  type BcLedgerTaskView,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcTaskAttemptView,
  type BcUsageLedgerRecordView,
  type BcVendorCostVisibility,
} from "./bc-task-ledger.js";
import {
  BC_BILLING_ERROR_CODES,
  BcBillingSandboxError,
  BillingAndEntitlementsSandbox,
  buildMandatoryFourScenarioContributionModels,
  computeBillableTeamSeats,
  computePeriodContribution,
  evaluatePilotScaleUpGate,
  type BcActionAllowanceResult,
  type BcBillingErrorCode,
  type BcBillingErrorEnvelope,
  type BcDeploymentMode,
  type BcEntitlementsConfig,
  type BcPlanEntitlementConfig,
  type BcPlanId,
  type BcPlatformContributionReport,
  type BcSandboxInvoiceView,
  type BcSandboxSubscriptionView,
  type BcSandboxWebhookInput,
  type BcWebhookProcessResult,
} from "./bc-billing-sandbox.js";
import {
  BC_CAPABILITY_KEYS,
  BC_CAPABILITY_STATUSES,
  BotCampCapabilityError,
  ConnectorCapabilityRegistry,
  DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  TRUTHFUL_CONNECTION_BADGES,
  assertConnectorActionAllowed,
  mapOarProbeToConnectionState,
  resolveTruthfulConnectionState,
  type BotCampCapabilityErrorEnvelope,
  type CapabilityMatrixSnapshot,
  type ConnectorActionCheckResult,
  type ConnectorCapabilityEntry,
  type ConnectorGuardAction,
  type TruthfulConnectionBadge,
  type TruthfulConnectionState,
} from "./bc-capabilities.js";
import {
  BC_GOVERNANCE_ERROR_CODES,
  BcGovernanceError,
  GovernanceAndSharingService,
  SHARE_REVOCATION_HONESTY_NOTICE,
  type ActorBlockView,
  type BcGovernanceErrorCode,
  type BcGovernanceErrorEnvelope,
  type ContentReportReasonCategory,
  type ContentReportView,
  type ControlledHandoffView,
  type ControlledShareScope,
  type ControlledShareView,
  type GovernanceActorKind,
  type HandoffArtifactVersionView,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationActionKind,
  type ModerationActionView,
  type ModerationTargetKind,
  type ModeratorRole,
  type ResolvedControlledShareView,
  type SanitizedTemplateView,
  type ShareResourceKind,
} from "./bc-governance-shares.js";
import {
  BotCampTelemetryLedger,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_ENVIRONMENTS,
  TelemetryPrivacyViolationError,
  TelemetryValidationError,
  assertPrivacySafeTelemetryPayload,
  pseudonymizeSubjectId,
  type CoreMetricsQuery,
  type CoreMetricsReport,
  type EventIntegrityOptions,
  type EventIntegrityReport,
  type RecordTelemetryEventInput,
  type RecordTelemetryEventResult,
  type RecordUsageTelemetryEventInput,
  type RecordUsageTelemetryEventResult,
  type StoredTelemetryEvent,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
} from "./bc-telemetry.js";
import {
  BOT_MEMORY_RULE_META,
  BUILTIN_VILLAGER_PRESETS,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONES,
  CAMP_ZONE_LABELS,
  CampActivityTracker,
  buildAmbientShowcaseActivityForBot,
  buildCozyIdleActivity,
  computeBotMastery,
  computeCampProsperity,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  generateVillagerSpecFromPrompt,
  inferCampWorkForMessage,
  inferPreferredWorkZoneForBot,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  mergeVillagerSpecPatch,
  parseStoredVillagerSpec,
  resolveDefaultVillagerForBot,
  type BotMasteryView,
  type BotMemoryRuleKind,
  type BotMemoryRuleKindMeta,
  type BotMemoryRuleView,
  type CampActivityKind,
  type CampAmbientBanterContext,
  type CampColorPresetEntry,
  type CampEscalationStatus,
  type CampEscalationView,
  type CampHarvestKind,
  type CampHarvestView,
  type CampMorningBriefingClaimResult,
  type CampMorningBriefingStatsView,
  type CampMorningBriefingView,
  type CampOverviewView,
  type CampPartCatalogEntry,
  type CampProsperityView,
  type CampSpeciesCatalogEntry,
  type CampVillagerCustomizationCatalog,
  type CampVillagerOverviewItem,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampVisitProsperityView,
  type CampVisitorFunnelItem,
  type CampVisitorFunnelStatus,
  type CampZoneId,
  type CampZoneMeta,
  type VillagerAvatarSpec,
  type VillagerHat,
  type VillagerLiveActivityView,
  type VillagerOutfit,
  type VillagerProp,
  type VillagerSpecies,
} from "./camp-village.js";
import {
  BOT_SCENARIO_TEMPLATES,
  buildBotCardAttachment,
  buildGuideBotCreatedReply,
  buildGuideDemoMessages,
  buildGuideGeneralHelpReply,
  buildGuideWelcomeMessage,
  getBotScenarioTemplateById,
  parseNaturalLanguageBotRequest,
  synthesizePlainLanguageBotProfile,
  type BotScenarioTemplateId,
  type BotScenarioTemplateView,
  type OnboardingActionKind,
  type ParsedConversationalBotIntent,
} from "./onboarding-and-templates.js";
import {
  SCREENING_STATUS_LABELS,
  evaluateScreeningHeuristically,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  parseScreeningEvalOutput,
  stripScreeningEvalForDisplay,
  type MatchedFaqAnswer,
  type ParsedScreeningEval,
  type ScreeningEvalStatus,
  type ScreeningMemoryRuleInput,
  type ScreeningMemoryRuleKind,
  type ScreeningSessionStatus,
  type ScreeningSourceKind,
} from "./screening-engine.js";
import {
  BC_GOLDEN_PATHS_ERROR_CODES,
  BcGoldenPathsError,
  DEFAULT_PAIR_CODE_TTL_MS,
  TEMPLATE_PRIVACY_GUARANTEE_ZH,
  applyAnchoredAnnotationsToArtifacts,
  buildBuiltinDeliverableForPrompt,
  buildDefaultSlotsForTaskTemplate,
  buildSimpleUnifiedDiff,
  ensureGoldenPathsSchema,
  ensureSeedStarterReusableTemplates,
  extractOfferTokenFromInput,
  extractPromotionMemorySeeds,
  formatAnnotationsForPrompt,
  generateUnambiguousShortCode,
  normalizePairShortCode,
  parseArtifactAnnotations,
  randomIdWithPrefix,
  sha256HexUtf8,
  synthesizeFeedbackFromAnnotations,
  type AppliedRevisionArtifactOutput,
  type ArtifactAnchorKind,
  type ArtifactAnnotationItem,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleRunOutcome,
  type BotScheduleStatus,
  type PairedDeviceCredentialLookup,
  type PublicReusableTemplateSummary,
  type ReusableTemplateSlotSpec,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type RunnerPairIntentStatus,
  type RunnerPairIntentStatusView,
  type SharedBotPolicyKind,
  type TaskToBotPromoteMode,
} from "./bc-golden-paths.js";

export {
  CloudSyncService,
  assertSafeSyncUpstreamUrl,
  BC_LEDGER_ERROR_CODES,
  BC_LEDGER_TASK_STATE_LABELS,
  BOT_MEMORY_RULE_META,
  BcLedgerError,
  BcTaskLedger,
  DEFAULT_ATTEMPT_LEASE_TTL_MS,
  DEFAULT_IDEMPOTENCY_RETENTION_HOURS,
  RUNNER_OFFLINE_HEARTBEAT_STALE_MS,
  buildCostDisclosureText,
  canonicalizeLedgerJson,
  computeArtifactContentSha256,
  computeIntentFingerprint,
  computeTargetScopeHash,
  isValidBillingMode,
  isValidLedgerTaskState,
  isValidResourceDomain,
  type BcApprovalActionKind,
  type BcApprovalBindingView,
  type BcApprovalStatus,
  type BcArtifactFileEntry,
  type BcArtifactVersionView,
  type BcBillingAccountMemberView,
  type BcBillingAccountStatus,
  type BcBillingAccountView,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcCostDisclosureView,
  type BcDomainAccessGrantView,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcIdempotentResult,
  type BcLedgerErrorCode,
  type BcLedgerErrorEnvelope,
  type BcLedgerPermissionProfile,
  type BcLedgerTaskState,
  type BcLedgerTaskView,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcTaskAttemptView,
  type BcUsageLedgerRecordView,
  type BcVendorCostVisibility,
  BC_BILLING_ERROR_CODES,
  BcBillingSandboxError,
  BillingAndEntitlementsSandbox,
  buildMandatoryFourScenarioContributionModels,
  computeBillableTeamSeats,
  computePeriodContribution,
  evaluatePilotScaleUpGate,
  type BcActionAllowanceResult,
  type BcBillingErrorCode,
  type BcBillingErrorEnvelope,
  type BcDeploymentMode,
  type BcEntitlementsConfig,
  type BcPlanEntitlementConfig,
  type BcPlanId,
  type BcPlatformContributionReport,
  type BcSandboxInvoiceView,
  type BcSandboxSubscriptionView,
  type BcSandboxWebhookInput,
  type BcWebhookProcessResult,
  BC_CAPABILITY_KEYS,
  BC_CAPABILITY_STATUSES,
  BotCampCapabilityError,
  ConnectorCapabilityRegistry,
  DEFAULT_CONNECTOR_CAPABILITY_REGISTRY,
  TRUTHFUL_CONNECTION_BADGES,
  assertConnectorActionAllowed,
  mapOarProbeToConnectionState,
  resolveTruthfulConnectionState,
  type BotCampCapabilityErrorEnvelope,
  type CapabilityMatrixSnapshot,
  type ConnectorActionCheckResult,
  type ConnectorCapabilityEntry,
  type ConnectorGuardAction,
  type TruthfulConnectionBadge,
  type TruthfulConnectionState,
  BC_GOVERNANCE_ERROR_CODES,
  BcGovernanceError,
  GovernanceAndSharingService,
  SHARE_REVOCATION_HONESTY_NOTICE,
  type ActorBlockView,
  type BcGovernanceErrorCode,
  type BcGovernanceErrorEnvelope,
  type ContentReportReasonCategory,
  type ContentReportView,
  type ControlledHandoffView,
  type ControlledShareScope,
  type ControlledShareView,
  type GovernanceActorKind,
  type HandoffArtifactVersionView,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationActionKind,
  type ModerationActionView,
  type ModerationTargetKind,
  type ModeratorRole,
  type ResolvedControlledShareView,
  type SanitizedTemplateView,
  type ShareResourceKind,
  BotCampTelemetryLedger,
  BotCampTelemetryLedger as TelemetryService,
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_ENVIRONMENTS,
  TelemetryPrivacyViolationError,
  TelemetryValidationError,
  assertPrivacySafeTelemetryPayload,
  pseudonymizeSubjectId,
  type CoreMetricsQuery,
  type CoreMetricsReport,
  type EventIntegrityOptions,
  type EventIntegrityReport,
  type RecordTelemetryEventInput,
  type RecordTelemetryEventResult,
  type RecordUsageTelemetryEventInput,
  type RecordUsageTelemetryEventResult,
  type StoredTelemetryEvent,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
  BOT_SCENARIO_TEMPLATES,
  BUILTIN_VILLAGER_PRESETS,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONES,
  CAMP_ZONE_LABELS,
  CampActivityTracker,
  SCREENING_STATUS_LABELS,
  buildAmbientShowcaseActivityForBot,
  buildBotCardAttachment,
  buildCozyIdleActivity,
  buildGuideBotCreatedReply,
  buildGuideDemoMessages,
  buildGuideGeneralHelpReply,
  buildGuideWelcomeMessage,
  computeBotMastery,
  computeCampProsperity,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  evaluateScreeningHeuristically,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  generateVillagerSpecFromPrompt,
  getBotScenarioTemplateById,
  inferCampWorkForMessage,
  inferPreferredWorkZoneForBot,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  mergeVillagerSpecPatch,
  parseNaturalLanguageBotRequest,
  parseScreeningEvalOutput,
  parseStoredVillagerSpec,
  resolveDefaultVillagerForBot,
  stripScreeningEvalForDisplay,
  synthesizePlainLanguageBotProfile,
  type BotMasteryView,
  type BotMemoryRuleKind,
  type BotMemoryRuleKindMeta,
  type BotMemoryRuleView,
  type BotScenarioTemplateId,
  type BotScenarioTemplateView,
  type CampActivityKind,
  type CampAmbientBanterContext,
  type CampColorPresetEntry,
  type CampEscalationStatus,
  type CampEscalationView,
  type CampHarvestKind,
  type CampHarvestView,
  type CampMorningBriefingClaimResult,
  type CampMorningBriefingStatsView,
  type CampMorningBriefingView,
  type CampOverviewView,
  type CampPartCatalogEntry,
  type CampProsperityView,
  type CampSpeciesCatalogEntry,
  type CampVillagerCustomizationCatalog,
  type CampVillagerOverviewItem,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampVisitProsperityView,
  type CampVisitorFunnelItem,
  type CampVisitorFunnelStatus,
  type CampZoneId,
  type CampZoneMeta,
  type MatchedFaqAnswer,
  type OnboardingActionKind,
  type ParsedConversationalBotIntent,
  type ParsedScreeningEval,
  type ScreeningEvalStatus,
  type ScreeningMemoryRuleInput,
  type ScreeningMemoryRuleKind,
  type ScreeningSessionStatus,
  type ScreeningSourceKind,
  type VillagerAvatarSpec,
  type VillagerHat,
  type VillagerLiveActivityView,
  type VillagerOutfit,
  type VillagerProp,
  type VillagerSpecies,
  BC_GOLDEN_PATHS_ERROR_CODES,
  BcGoldenPathsError,
  DEFAULT_PAIR_CODE_TTL_MS,
  TEMPLATE_PRIVACY_GUARANTEE_ZH,
  applyAnchoredAnnotationsToArtifacts,
  buildBuiltinDeliverableForPrompt,
  buildDefaultSlotsForTaskTemplate,
  buildSimpleUnifiedDiff,
  extractOfferTokenFromInput,
  extractPromotionMemorySeeds,
  formatAnnotationsForPrompt,
  generateUnambiguousShortCode,
  normalizePairShortCode,
  parseArtifactAnnotations,
  synthesizeFeedbackFromAnnotations,
  type AppliedRevisionArtifactOutput,
  type ArtifactAnchorKind,
  type ArtifactAnnotationItem,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleRunOutcome,
  type BotScheduleStatus,
  type PairedDeviceCredentialLookup,
  type PublicReusableTemplateSummary,
  type ReusableTemplateSlotSpec,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type RunnerPairIntentStatus,
  type RunnerPairIntentStatusView,
  type SharedBotPolicyKind,
  type TaskToBotPromoteMode,
  CIRCLE_STEWARD_PRESETS,
  DistributionService,
  deriveEditorialTitle,
  isValidCircleMineralTone,
  isValidContentModality,
  isValidFeedbackKind,
  type CircleBadgeView,
  type CircleMemberRole,
  type CircleMineralTone,
  type CirclePairingView,
  type CircleSubFilterFacet,
  type CircleSummaryView,
  type ContentModality,
  type CreateCircleRequest,
  type DistributionFeedbackKind,
  type DistributionMilestoneNotice,
  type FeedPaginationAction,
  type PostDistributionMeta,
};

export interface CircleDetailView {
  readonly circle: CircleSummaryView;
  readonly facets: readonly CircleSubFilterFacet[];
  readonly pinned_posts: readonly PlatformSocialPostView[];
  readonly stream_posts: readonly PlatformSocialPostView[];
  readonly essence_posts: readonly PlatformSocialPostView[];
  readonly pairings: readonly CirclePairingView[];
}

export interface TemplatePreviewResponseView {
  readonly template: PublicReusableTemplateSummary;
  readonly privacy_guarantee_zh: string;
}

export interface TemplateInstantiateResultView {
  readonly thread_id: string;
  readonly task: WorkspaceTaskView;
  readonly instantiated_prompt: string;
  readonly user_message: PlatformMessageView;
  readonly bot_message: PlatformMessageView;
  readonly member_actor_ids: readonly string[];
}

export interface TaskToBotPromoteResultView {
  readonly bot: PublicActorView;
  readonly extracted_rules_count: number;
  readonly rules: readonly BotMemoryRuleView[];
  readonly summary_zh: string;
}

export interface BotScheduleRunView {
  readonly run_id: string;
  readonly schedule_id: string;
  readonly owner_actor_id: string;
  readonly trigger_kind: "test_run" | "scheduled";
  readonly outcome: BotScheduleRunOutcome;
  readonly fingerprint_before: string | null;
  readonly fingerprint_after: string | null;
  readonly tokens_used: number;
  readonly created_task_id: string | null;
  readonly created_message_id: string | null;
  readonly summary_zh: string;
  readonly created_at: string;
}

export interface PlatformBackupManifest {
  readonly schema_version: 1;
  readonly created_at: string;
  readonly db_filename: "botcamp.sqlite";
  readonly db_bytes: number;
  readonly db_sha256: string;
  readonly blob_count: number;
  readonly blob_total_bytes: number;
  readonly complete: true;
  readonly bundle_dir?: string;
}

export interface PlatformBackupVerificationResult {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly bundle_dir: string;
  readonly manifest: PlatformBackupManifest | null;
  readonly integrity_check: string | null;
  readonly verified_blob_count: number;
  readonly verified_blob_bytes: number;
  readonly errors: readonly string[];
}

export interface BotScheduleView {
  readonly schedule_id: string;
  readonly owner_actor_id: string;
  readonly source_task_id: string | null;
  readonly bot: PublicActorView;
  readonly bot_handle: string;
  readonly target_thread_id: string;
  readonly target_thread_title: string | null;
  readonly title: string;
  readonly instruction: string;
  readonly prompt: string;
  readonly cadence_kind: BotScheduleCadenceKind;
  readonly run_time_local: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly interval_hours: number | null;
  readonly interval_minutes: number | null;
  readonly cron_expr: string | null;
  readonly precheck_mode: BotSchedulePrecheckMode;
  readonly quiet_when_empty: boolean;
  readonly status: BotScheduleStatus;
  readonly enabled: boolean;
  readonly next_run_at: string | null;
  readonly dry_run_passed: boolean;
  readonly last_fingerprint: string | null;
  readonly last_run_at: string | null;
  readonly latest_run: BotScheduleRunView | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotScheduleTestRunResultView {
  readonly schedule: BotScheduleView;
  readonly run: BotScheduleRunView;
  readonly task: WorkspaceTaskView | null;
  readonly bot_message: PlatformMessageView | null;
  readonly member_actor_ids: readonly string[] | null;
}

export type ActorKind = "human" | "bot";
export type BotEngineKind = "local_oar" | "cloud_api" | "builtin";
export type OarRuntimeFamily = "antigravity" | "claude" | "codex";
export type PlatformPermissionProfile = "read_only_probe" | "managed_workspace";
export type OnlineState = "online" | "offline" | "busy";
export type PlatformThreadKind = "direct" | "group" | "channel";
export type PlatformThreadBotMode = "smart" | "mention_only";
export type PlatformThreadCollabMode = "off" | "auto_review";
export type WorkspaceTaskReviewTrigger =
  | "auto_handoff"
  | "manual_handoff"
  | "dual_mention";
export type WorkspaceTaskReviewStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "stopped";
export type WorkspaceTaskReviewVerdict =
  | "approved"
  | "changes_requested"
  | "comment";
export type PlatformThreadMemberRole =
  | "owner"
  | "admin"
  | "member"
  | "subscriber"
  | "bot";
export type PlatformMessageKind =
  | "text"
  | "system"
  | "forward"
  | "task_event"
  | "bot_stream";
export type PlatformStreamingState = "streaming" | "final" | "error";
export type SocialFeedTab = "for_you" | "following" | "channels" | "bot_showcase";
export type SocialPostCategory =
  | "general"
  | "hiring"
  | "service"
  | "rental"
  | "marketplace"
  | "event"
  | "tech";

export const VALID_SOCIAL_POST_CATEGORIES = new Set<SocialPostCategory>([
  "general",
  "hiring",
  "service",
  "rental",
  "marketplace",
  "event",
  "tech",
]);

export interface ActorGatekeeperView {
  readonly enabled: boolean;
  readonly bot_handle: string | null;
  readonly welcome_tip: string;
  readonly rules: string;
}

export interface ActorGatekeeperPatchInput {
  readonly enabled?: boolean;
  readonly bot_handle?: string | null;
  readonly welcome_tip?: string;
  readonly rules?: string;
}

export interface SocialPostScreeningInput {
  readonly enabled: boolean;
  readonly bot_handle?: string | null;
  readonly goal?: string;
  readonly questions?: string;
  readonly reject_rules?: string;
}

export interface SocialPostScreeningView {
  readonly enabled: boolean;
  readonly bot: PublicActorView | null;
  readonly goal: string;
  readonly questions: string;
  readonly reject_rules: string;
  readonly inquiry_count: number;
  readonly matched_count: number;
}

export interface ScreeningSessionView {
  readonly session_id: string;
  readonly source_kind: ScreeningSourceKind;
  readonly source_post_id: string | null;
  readonly source_post_title: string | null;
  readonly thread_id: string;
  readonly host: PublicActorView;
  readonly applicant: PublicActorView;
  readonly assistant_bot: PublicActorView;
  readonly title: string;
  readonly criteria_summary: string;
  readonly reject_rules: string;
  readonly questions_to_ask: string;
  readonly status: ScreeningSessionStatus;
  readonly status_label_zh: string;
  readonly match_score: number | null;
  readonly applicant_summary: string;
  readonly reason_summary: string;
  readonly qa_highlights: readonly string[];
  readonly handed_off_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ScreeningSessionCountsView {
  readonly total: number;
  readonly matched_count: number;
  readonly borderline_count: number;
  readonly mismatched_count: number;
  readonly collecting_count: number;
  readonly handed_off_count: number;
  readonly declined_count: number;
}

export interface OnboardingStateView {
  readonly guide_thread_id: string;
  readonly step1_demo_done: boolean;
  readonly step2_bot_adopted: boolean;
  readonly step3_post_published: boolean;
  readonly completed_count: number;
  readonly total_steps: 3;
  readonly is_all_completed: boolean;
  readonly adopted_bot: PublicActorView | null;
  readonly templates: readonly BotScenarioTemplateView[];
}
export type WorkspaceTaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "stop_requested"
  | "delivered"
  | "accepted"
  | "failed"
  | "stopped"
  | "verification_required";
export type WorkspaceApplyStatus =
  | "not_applicable"
  | "pending_apply"
  | "applying"
  | "applied"
  | "conflict"
  | "rolled_back";
export type WorkspaceArtifactChangeKind = "added" | "modified" | "deleted";
export type CloudLlmProtocol = "openai_compatible" | "anthropic_messages";
export type RunnerBotJobStatus =
  | "queued"
  | "claimed"
  | "running"
  | "stop_requested"
  | "stopped"
  | "completed"
  | "failed";
export type RunnerBotJobKind =
  | "execute"
  | "apply_changes"
  | "rollback_changes";

export interface PatchManifestEntry {
  readonly relative_path: string;
  readonly change_kind: WorkspaceArtifactChangeKind;
  readonly base_sha256: string | null;
  readonly next_sha256: string | null;
  readonly content: string;
  readonly base_content: string | null;
}

export interface SlashCommandSpec {
  readonly cmd: string;
  readonly desc: string;
}

export interface ParsedSlashCommand {
  readonly cmd: string;
  readonly arg: string;
}

export interface PublicActorView {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: ActorKind;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly online_state: OnlineState;
  readonly bot_engine: BotEngineKind | null;
  readonly oar_runtime_family: OarRuntimeFamily | null;
  readonly connector_id: string | null;
  readonly cloud_provider_id: string | null;
  readonly cloud_model: string | null;
  readonly default_permission_profile: PlatformPermissionProfile | null;
  readonly slash_commands: readonly SlashCommandSpec[];
  readonly owner_handle: string | null;
  readonly bot_template_id: string | null;
  readonly bot_ask_questions: string;
  readonly bot_reject_rules: string;
  readonly gatekeeper: ActorGatekeeperView | null;
  readonly villager: VillagerAvatarSpec | null;
  readonly created_at: string;
}

export interface SwitchableAccountView extends PublicActorView {
  readonly requires_password: boolean;
  readonly is_demo_account: boolean;
}

export interface ProfileListItemView {
  readonly actor: PublicActorView;
  readonly followers_count: number;
  readonly following_count: number;
  readonly posts_count: number;
  readonly is_following: boolean;
  readonly is_followed_by: boolean;
}

export interface BotRuntimeStatusView {
  readonly engine: BotEngineKind;
  readonly oar_runtime_family: OarRuntimeFamily | null;
  readonly connector_id: string | null;
  readonly state: string;
  readonly summary: string;
}

export interface SocialProfileDetailView extends ProfileListItemView {
  readonly direct_thread_id: string | null;
  readonly blocked_by_me: boolean;
  readonly is_blocked_by_me: boolean;
  readonly blocked_by_viewer: boolean;
  readonly blocked_either_way: boolean;
  readonly gatekeeper: ActorGatekeeperView | null;
  readonly recent_posts: readonly PlatformSocialPostView[];
  readonly bot_runtime_status: BotRuntimeStatusView | null;
}

export interface PlatformBlockedActorView {
  readonly blocked_actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly reason: string;
  readonly created_at: string;
  readonly actor: PublicActorView;
}

export interface PlatformThreadMemberView extends PublicActorView {
  readonly role: PlatformThreadMemberRole;
  readonly last_read_seq: number;
  readonly joined_at: string;
}

export interface PlatformLastMessagePreview {
  readonly message_id: string;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly sender_kind: ActorKind;
  readonly message_kind: PlatformMessageKind;
  readonly body: string;
  readonly created_at: string;
}

export interface PlatformThreadSummary {
  readonly thread_id: string;
  readonly thread_kind: PlatformThreadKind;
  readonly handle: string | null;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly workspace_label: string | null;
  readonly source_project_dir: string | null;
  readonly is_public: boolean;
  readonly bot_mode: PlatformThreadBotMode;
  readonly collab_mode: PlatformThreadCollabMode;
  readonly reviewer_bot_handle: string | null;
  readonly is_saved_messages: boolean;
  readonly is_screening_thread: boolean;
  readonly screening_session: ScreeningSessionView | null;
  readonly pinned_message: PlatformReplyPreview | null;
  readonly authority_owner_handle?: string | null;
  readonly shared_bot_policy?: SharedBotPolicyKind | null;
  readonly peer_actor: PublicActorView | null;
  readonly member_count: number;
  readonly members: readonly PlatformThreadMemberView[];
  readonly unread_count: number;
  readonly unread_mention_count: number;
  readonly pinned: boolean;
  readonly muted: boolean;
  readonly pending_decision_count: number;
  readonly last_message: PlatformLastMessagePreview | null;
  readonly last_message_at: string;
  readonly created_at: string;
}

export interface PlatformReactionSummary {
  readonly emoji: string;
  readonly count: number;
  readonly reacted_by_me: boolean;
  readonly handles: readonly string[];
}

export interface PlatformReplyPreview {
  readonly message_id: string;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly body_preview: string;
}

export interface PlatformPostArtifact {
  readonly title: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff?: string | null;
  readonly task_id?: string | null;
}

export interface PlatformForwardedPostPreview {
  readonly post_id: string;
  readonly title: string;
  readonly body_preview: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly author_kind: ActorKind;
  readonly channel_title: string | null;
  readonly tags: readonly string[];
  readonly artifact: PlatformPostArtifact | null;
  readonly reusable_template?: PublicReusableTemplateSummary | null;
}

export interface PlatformForwardedMessagePreview {
  readonly message_id: string;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly body_preview: string;
  readonly thread_title: string;
}

export interface PlatformMessageAttachment {
  readonly kind: "image" | "code" | "doc" | "file" | "diff" | "bot_card";
  readonly title: string;
  readonly filename?: string;
  readonly language?: string;
  readonly content?: string;
  readonly unified_diff?: string;
  readonly upload_id?: string;
  readonly mime_type?: string;
  readonly byte_length?: number;
  readonly sha256?: string;
  readonly url?: string;
  readonly bot_handle?: string;
  readonly bot_display_name?: string;
  readonly bot_avatar_emoji?: string;
  readonly bot_role_title?: string;
  readonly bot_template_id?: string;
  readonly bot_ask_questions?: string;
  readonly bot_reject_rules?: string;
}

export interface PlatformUploadView {
  readonly upload_id: string;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly is_image: boolean;
  readonly url: string;
  readonly thread_id: string | null;
  readonly created_at: string;
}

export interface PlatformUploadRawRecord {
  readonly upload: PlatformUploadView;
  readonly data: Buffer;
  readonly data_base64: string;
  readonly text_excerpt: string | null;
}

export interface PlatformStorageBackendMetadata {
  readonly driver: "sqlite" | "postgres";
  readonly wal_enabled: boolean;
  readonly rls_migration_ready: boolean;
}

export interface RunnerInputFileEntry {
  readonly upload_id?: string | null;
  readonly relative_path: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly data_base64?: string;
}

export interface RunnerInputFileManifestEntry {
  readonly upload_id: string | null;
  readonly relative_path: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly inline_data_base64?: string;
}

export interface PlatformTaskScopedGrantView {
  readonly grant_id: string;
  readonly job_id: string;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly device_id: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly allowed_upload_ids: readonly string[];
  readonly token_sha256: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

export const PLATFORM_TASK_GRANT_TOKEN_PREFIX = "bc_pgrant_";
export const DEFAULT_PLATFORM_TASK_GRANT_TTL_MS = 15 * 60 * 1000;

export function isPlatformTaskScopedGrantToken(
  token: string | null | undefined,
): boolean {
  return (
    typeof token === "string" &&
    token.trim().startsWith(PLATFORM_TASK_GRANT_TOKEN_PREFIX)
  );
}

export type PlatformSearchScope =
  | "all"
  | "messages"
  | "posts"
  | "artifacts"
  | "actors"
  | "circles";

export interface PlatformSearchCircleHit {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly monogram: string;
  readonly mineral_tone: CircleMineralTone;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly member_count: number;
  readonly snippet: string;
}

export interface PlatformSearchMessageHit {
  readonly message_id: string;
  readonly thread_id: string;
  readonly thread_title: string;
  readonly thread_kind: PlatformThreadKind;
  readonly seq: number;
  readonly sender_handle: string;
  readonly sender_display_name: string;
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchPostHit {
  readonly post_id: string;
  readonly title: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly channel_title: string | null;
  readonly tags: readonly string[];
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchArtifactHit {
  readonly artifact_id: string;
  readonly task_id: string;
  readonly task_title: string;
  readonly thread_id: string | null;
  readonly filename: string;
  readonly language: string;
  readonly snippet: string;
  readonly created_at: string;
}

export interface PlatformSearchActorHit {
  readonly actor: PublicActorView;
  readonly snippet: string;
}

export interface PlatformGlobalSearchResult {
  readonly query: string;
  readonly scope: PlatformSearchScope;
  readonly counts: {
    readonly messages: number;
    readonly posts: number;
    readonly artifacts: number;
    readonly actors: number;
    readonly circles: number;
    readonly total: number;
  };
  readonly messages: readonly PlatformSearchMessageHit[];
  readonly posts: readonly PlatformSearchPostHit[];
  readonly artifacts: readonly PlatformSearchArtifactHit[];
  readonly actors: readonly PlatformSearchActorHit[];
  readonly circles: readonly PlatformSearchCircleHit[];
}

export interface WorkspaceTaskLogEntry {
  readonly timestamp: string;
  readonly level: "info" | "warn" | "success" | "error";
  readonly message: string;
}

export interface WorkspaceArtifactView {
  readonly artifact_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly change_kind: WorkspaceArtifactChangeKind | null;
  readonly base_sha256: string | null;
  readonly next_sha256: string | null;
  readonly base_content: string | null;
  readonly created_at: string;
}

export interface WorkspaceTaskReviewView {
  readonly review_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly delegation_depth: 1;
  readonly reviewer_bot: PublicActorView;
  readonly triggered_by: WorkspaceTaskReviewTrigger;
  readonly status: WorkspaceTaskReviewStatus;
  readonly verdict: WorkspaceTaskReviewVerdict | null;
  readonly summary: string;
  readonly instructions: string;
  readonly job_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export type CollabExecutionMode = "single" | "split_roles" | "compare_two";

export interface DeliverableVariantCandidate {
  readonly variant_id: string;
  readonly label: string;
  readonly author_bot_handle: string;
  readonly author_display_name: string;
  readonly summary: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
}

export interface WorkspaceTaskRevisionSnapshot {
  readonly revision: number;
  readonly summary: string;
  readonly artifacts: readonly WorkspaceArtifactView[];
  readonly variant_candidates?: readonly DeliverableVariantCandidate[];
  readonly updated_at: string;
}

export interface WorkspaceTaskView {
  readonly task_id: string;
  readonly thread_id: string | null;
  readonly thread_title: string | null;
  readonly message_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly status: WorkspaceTaskStatus;
  readonly status_label_zh: string;
  readonly revision: number;
  readonly source_project_dir: string | null;
  readonly active_job_id: string | null;
  readonly diff_sha256: string | null;
  readonly apply_status: WorkspaceApplyStatus;
  readonly apply_error: string | null;
  readonly applied_paths: readonly string[];
  readonly applied_at: string | null;
  readonly summary: string;
  readonly needs_user_decision: boolean;
  readonly pending_decision_summary: string | null;
  readonly checked_items?: readonly string[];
  readonly pending_confirmations?: readonly string[];
  readonly collab_execution_mode?: CollabExecutionMode;
  readonly variant_candidates?: readonly DeliverableVariantCandidate[];
  readonly selected_variant_id?: string | null;
  readonly logs: readonly WorkspaceTaskLogEntry[];
  readonly artifacts: readonly WorkspaceArtifactView[];
  readonly previous_artifacts: readonly WorkspaceArtifactView[];
  readonly revision_history?: readonly WorkspaceTaskRevisionSnapshot[];
  readonly last_annotations: readonly ArtifactAnnotationItem[];
  readonly authority_owner_handle: string;
  readonly shared_bot_policy: SharedBotPolicyKind;
  readonly reviews: readonly WorkspaceTaskReviewView[];
  readonly published_post_id: string | null;
  readonly requested_by: PublicActorView;
  readonly assigned_bot: PublicActorView;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PlatformMessageView {
  readonly message_id: string;
  readonly thread_id: string;
  readonly seq: number;
  readonly message_kind: PlatformMessageKind;
  readonly body: string;
  readonly streaming_state: PlatformStreamingState;
  readonly sender: PublicActorView;
  readonly reply_to: PlatformReplyPreview | null;
  readonly forwarded_post: PlatformForwardedPostPreview | null;
  readonly forwarded_post_deleted?: boolean;
  readonly forwarded_message: PlatformForwardedMessagePreview | null;
  readonly mentions: readonly string[];
  readonly commands: readonly ParsedSlashCommand[];
  readonly attachments: readonly PlatformMessageAttachment[];
  readonly reactions: readonly PlatformReactionSummary[];
  readonly task_card: WorkspaceTaskView | null;
  readonly read_by_count: number;
  readonly read_by_handles: readonly string[];
  readonly edited_at: string | null;
  readonly retracted_at: string | null;
  readonly is_retracted: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PlatformChannelBadge {
  readonly thread_id: string;
  readonly handle: string | null;
  readonly title: string;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
}

export interface PlatformCommentParentPreview {
  readonly comment_id: string;
  readonly author_handle: string;
  readonly author_display_name: string;
  readonly body_preview: string;
}

export interface PlatformSocialCommentView {
  readonly comment_id: string;
  readonly post_id: string;
  readonly parent_comment_id: string | null;
  readonly parent_preview: PlatformCommentParentPreview | null;
  readonly body: string;
  readonly mentions: readonly string[];
  readonly author: PublicActorView;
  readonly created_at: string;
}

export interface PlatformSocialPostView {
  readonly post_id: string;
  readonly post_category: SocialPostCategory;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly artifact: PlatformPostArtifact | null;
  readonly screening: SocialPostScreeningView | null;
  readonly reusable_template?: PublicReusableTemplateSummary | null;
  readonly circle: CircleBadgeView | null;
  readonly distribution: PostDistributionMeta | null;
  readonly source_task_id: string | null;
  readonly forward_count: number;
  readonly author: PublicActorView;
  readonly channel: PlatformChannelBadge | null;
  readonly reactions: readonly PlatformReactionSummary[];
  readonly total_reactions: number;
  readonly comment_count: number;
  readonly bookmarked_by_me: boolean;
  readonly is_following_author: boolean;
  readonly recent_comments: readonly PlatformSocialCommentView[];
  readonly edited_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotPlaybookView {
  readonly bot: PublicActorView;
  readonly mastery: BotMasteryView;
  readonly memories: readonly BotMemoryRuleView[];
  readonly can_edit: boolean;
}

export interface BotPlaybookRuleCreateResult {
  readonly rule: BotMemoryRuleView;
  readonly mastery: BotMasteryView;
  readonly prosperity: CampProsperityView;
  readonly bot: PublicActorView;
}

export interface CampEscalationResolveResult {
  readonly escalation: CampEscalationView;
  readonly created_rule: BotMemoryRuleView | null;
  readonly mastery: BotMasteryView;
  readonly prosperity: CampProsperityView;
  readonly already_resolved: boolean;
}

export interface CampVisitReceptionBotView {
  readonly actor: PublicActorView;
  readonly villager: VillagerAvatarSpec;
  readonly mastery: BotMasteryView;
  readonly welcome_bubble_zh: string;
}

export interface CampVisitCompanionBotView {
  readonly actor: PublicActorView;
  readonly villager: VillagerAvatarSpec;
  readonly mastery: BotMasteryView;
  readonly activity_bubble_zh: string;
  readonly zone: CampZoneId;
}

export interface CampVisitOverviewView {
  readonly host: PublicActorView;
  readonly is_self: boolean;
  readonly prosperity: CampVisitProsperityView;
  readonly reception_bot: CampVisitReceptionBotView;
  readonly companion_bots: readonly CampVisitCompanionBotView[];
  readonly open_posts: readonly PlatformSocialPostView[];
}

export interface CampFeaturedHostView {
  readonly host: PublicActorView;
  readonly prosperity_level: number;
  readonly prosperity_title: string;
  readonly reception_bot_handle: string;
  readonly reception_bot_name: string;
  readonly reception_villager: VillagerAvatarSpec;
  readonly reception_mastery_title: string;
  readonly open_posts_count: number;
  readonly welcome_tagline_zh: string;
  readonly is_self: boolean;
}

export interface AuthSessionResult {
  readonly session_token: string;
  readonly actor: PublicActorView;
}

export interface WorkspaceArtifactInput {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff?: string | null;
  readonly summary?: string;
  readonly revision?: number;
  readonly change_kind?: WorkspaceArtifactChangeKind | null;
  readonly base_sha256?: string | null;
  readonly next_sha256?: string | null;
  readonly base_content?: string | null;
}

export interface CloudLlmProviderView {
  readonly provider_id: string;
  readonly display_name: string;
  readonly protocol: CloudLlmProtocol;
  readonly base_url: string;
  readonly default_model: string;
  readonly has_api_key: boolean;
  readonly api_key_masked: string | null;
  readonly is_builtin_template: boolean;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CloudLlmProviderSecretRecord extends CloudLlmProviderView {
  readonly api_key: string | null;
}

export interface RunnerBotJobView {
  readonly job_id: string;
  readonly job_kind: RunnerBotJobKind;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly bot_message_id: string | null;
  readonly target_comment_post_id: string | null;
  readonly parent_comment_id: string | null;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly oar_runtime_family: OarRuntimeFamily;
  readonly permission_profile: PlatformPermissionProfile;
  readonly prompt: string;
  readonly source_project_dir: string | null;
  readonly target_attempt_id: string | null;
  readonly expected_diff_sha256: string | null;
  readonly patch_manifest_json: string | null;
  readonly delegation_depth: number;
  readonly review_id: string | null;
  readonly input_files_json: string;
  readonly task_grant_token?: string | null;
  readonly task_grant_expires_at?: string | null;
  readonly input_file_manifests?: readonly RunnerInputFileManifestEntry[];
  readonly status: RunnerBotJobStatus;
  readonly claimed_by_device_id: string | null;
  readonly owner_actor_id?: string | null;
  readonly target_device_id?: string | null;
  readonly lease_epoch: number;
  readonly lease_expires_at: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PlatformTaskScopedGrantRow {
  readonly grant_id: string;
  readonly job_id: string;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly device_id: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly allowed_upload_ids_json: string;
  readonly token_sha256: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

export interface PlatformStoreOptions {
  readonly dbPath?: string;
  readonly autoSeed?: boolean;
  readonly cleanWorkspaceBootstrap?: boolean;
  readonly deploymentMode?: "saas" | "private";
  readonly billingWebhookSecret?: string | null;
  readonly allowLoopbackSync?: boolean;
  readonly cloudSyncFetch?: typeof fetch;
  readonly onSyncApplied?: (
    actorId: string,
    summary: { readonly pulled: number; readonly pushed: number },
  ) => void;
}

interface ActorRow {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: ActorKind;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly password_hash: string | null;
  readonly is_demo_account: number;
  readonly owner_actor_id: string | null;
  readonly bot_engine: BotEngineKind | null;
  readonly oar_runtime_family: OarRuntimeFamily | null;
  readonly connector_id: string | null;
  readonly cloud_provider_id: string | null;
  readonly cloud_model: string | null;
  readonly system_prompt: string;
  readonly default_permission_profile: PlatformPermissionProfile | null;
  readonly slash_commands_json: string;
  readonly online_state: OnlineState;
  readonly bot_template_id?: string | null;
  readonly bot_ask_questions?: string;
  readonly bot_reject_rules?: string;
  readonly gatekeeper_enabled?: number;
  readonly gatekeeper_bot_actor_id?: string | null;
  readonly gatekeeper_welcome_tip?: string;
  readonly gatekeeper_rules?: string;
  readonly villager_spec_json?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CampHarvestRow {
  readonly harvest_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly harvest_kind: CampHarvestKind;
  readonly badge_emoji: string;
  readonly title: string;
  readonly summary: string;
  readonly reward_leaves: number;
  readonly source_screening_session_id: string | null;
  readonly source_task_id: string | null;
  readonly source_thread_id: string | null;
  readonly collected_at: string | null;
  readonly created_at: string;
}

interface CampProsperityRow {
  readonly actor_id: string;
  readonly leaves_points: number;
  readonly harvested_count: number;
  readonly last_briefing_date_key?: string | null;
  readonly updated_at: string;
}

interface BotMemoryRow {
  readonly memory_id: string;
  readonly bot_actor_id: string;
  readonly owner_actor_id: string;
  readonly rule_kind: BotMemoryRuleKind;
  readonly rule_text: string;
  readonly source_session_id: string | null;
  readonly created_at: string;
}

interface CampEscalationRow {
  readonly escalation_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly visitor_name: string;
  readonly question_text: string;
  readonly options_json: string;
  readonly status: CampEscalationStatus;
  readonly chosen_answer: string | null;
  readonly source_thread_id: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

interface OnboardingProgressRow {
  readonly actor_id: string;
  readonly guide_thread_id: string | null;
  readonly step1_demo_done: number;
  readonly step2_bot_adopted: number;
  readonly step3_post_published: number;
  readonly adopted_bot_handle: string | null;
  readonly updated_at: string;
}

interface CloudProviderRow {
  readonly provider_id: string;
  readonly display_name: string;
  readonly protocol: CloudLlmProtocol;
  readonly base_url: string;
  readonly default_model: string;
  readonly api_key: string | null;
  readonly is_builtin_template: number;
  readonly created_by_actor_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface RunnerBotJobRow {
  readonly job_id: string;
  readonly job_kind?: RunnerBotJobKind;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly bot_message_id: string | null;
  readonly target_comment_post_id: string | null;
  readonly parent_comment_id: string | null;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly oar_runtime_family: OarRuntimeFamily;
  readonly permission_profile: PlatformPermissionProfile;
  readonly prompt: string;
  readonly source_project_dir: string | null;
  readonly target_attempt_id?: string | null;
  readonly expected_diff_sha256?: string | null;
  readonly patch_manifest_json?: string | null;
  readonly delegation_depth?: number;
  readonly review_id?: string | null;
  readonly input_files_json?: string;
  readonly status: RunnerBotJobStatus;
  readonly claimed_by_device_id: string | null;
  readonly owner_actor_id?: string | null;
  readonly target_device_id?: string | null;
  readonly lease_epoch?: number;
  readonly lease_expires_at?: string | null;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PlatformTaskScopedGrantRow {
  readonly grant_id: string;
  readonly job_id: string;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly device_id: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly allowed_upload_ids_json: string;
  readonly token_sha256: string;
  readonly expires_at: string;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

interface ThreadRow {
  readonly thread_id: string;
  readonly thread_kind: PlatformThreadKind;
  readonly direct_pair_key: string | null;
  readonly handle: string | null;
  readonly title: string;
  readonly description: string;
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly workspace_label: string | null;
  readonly source_project_dir?: string | null;
  readonly is_public: number;
  readonly bot_mode: PlatformThreadBotMode;
  readonly collab_mode?: PlatformThreadCollabMode;
  readonly reviewer_bot_handle?: string | null;
  readonly is_saved_messages?: number;
  readonly is_screening_thread?: number;
  readonly screening_session_id?: string | null;
  readonly pinned_message_id?: string | null;
  readonly created_by_actor_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_message_at: string;
}

interface MemberRow {
  readonly thread_id: string;
  readonly actor_id: string;
  readonly role: PlatformThreadMemberRole;
  readonly pinned: number;
  readonly muted: number;
  readonly last_read_seq: number;
  readonly joined_at: string;
}

interface MessageRow {
  readonly message_id: string;
  readonly thread_id: string;
  readonly seq: number;
  readonly sender_actor_id: string;
  readonly message_kind: PlatformMessageKind;
  readonly body: string;
  readonly reply_to_message_id: string | null;
  readonly forwarded_post_id: string | null;
  readonly forwarded_message_id: string | null;
  readonly mentions_json: string;
  readonly commands_json: string;
  readonly attachments_json: string;
  readonly task_id: string | null;
  readonly streaming_state: PlatformStreamingState;
  readonly client_message_id: string | null;
  readonly edited_at?: string | null;
  readonly retracted_at?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface PlatformUploadMetadataRow {
  readonly upload_id: string;
  readonly uploader_actor_id: string;
  readonly thread_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly is_image: number;
  readonly text_excerpt: string | null;
  readonly storage_mode?: string;
  readonly blob_relpath?: string | null;
  readonly created_at: string;
}

interface PlatformUploadRow extends PlatformUploadMetadataRow {
  readonly data_base64: string;
}

const UPLOAD_METADATA_COLUMNS =
  "upload_id, uploader_actor_id, thread_id, filename, mime_type, byte_length, sha256, is_image, text_excerpt, storage_mode, blob_relpath, created_at";

interface PostRow {
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly channel_thread_id: string | null;
  readonly post_category?: string;
  readonly title: string;
  readonly body: string;
  readonly tags_json: string;
  readonly artifact_json: string | null;
  readonly source_task_id: string | null;
  readonly forward_count: number;
  readonly screening_enabled?: number;
  readonly screening_bot_actor_id?: string | null;
  readonly screening_goal?: string;
  readonly screening_questions?: string;
  readonly screening_reject_rules?: string;
  readonly sanitized_template_id?: string | null;
  readonly edited_at?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface ScreeningSessionRow {
  readonly session_id: string;
  readonly source_kind: ScreeningSourceKind;
  readonly source_post_id: string | null;
  readonly host_actor_id: string;
  readonly applicant_actor_id: string;
  readonly assistant_bot_actor_id: string;
  readonly thread_id: string;
  readonly title: string;
  readonly criteria_summary: string;
  readonly reject_rules: string;
  readonly questions_to_ask: string;
  readonly status: ScreeningSessionStatus;
  readonly status_label_zh: string;
  readonly match_score: number | null;
  readonly applicant_summary: string;
  readonly reason_summary: string;
  readonly qa_highlights_json: string;
  readonly handed_off_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CommentRow {
  readonly comment_id: string;
  readonly post_id: string;
  readonly author_actor_id: string;
  readonly parent_comment_id: string | null;
  readonly body: string;
  readonly mentions_json: string;
  readonly created_at: string;
}

interface WorkspaceTaskRow {
  readonly task_id: string;
  readonly thread_id: string | null;
  readonly message_id: string | null;
  readonly title: string;
  readonly goal: string;
  readonly requested_by_actor_id: string;
  readonly assigned_bot_actor_id: string;
  readonly permission_profile: PlatformPermissionProfile;
  readonly status: WorkspaceTaskStatus;
  readonly status_label_zh: string;
  readonly revision?: number;
  readonly source_project_dir?: string | null;
  readonly active_job_id?: string | null;
  readonly diff_sha256?: string | null;
  readonly apply_status?: WorkspaceApplyStatus;
  readonly apply_error?: string | null;
  readonly applied_paths_json?: string;
  readonly applied_at?: string | null;
  readonly summary: string;
  readonly needs_user_decision: number;
  readonly pending_decision_summary: string | null;
  readonly logs_json: string;
  readonly previous_artifacts_json?: string;
  readonly last_annotations_json?: string;
  readonly deliverable_meta_json?: string;
  readonly published_post_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface StoredDeliverableMeta {
  readonly checked_items?: readonly string[];
  readonly pending_confirmations?: readonly string[];
  readonly collab_execution_mode?: CollabExecutionMode;
  readonly variant_candidates?: readonly DeliverableVariantCandidate[];
  readonly selected_variant_id?: string | null;
  readonly revision_history?: readonly WorkspaceTaskRevisionSnapshot[];
}

interface WorkspaceArtifactRow {
  readonly artifact_id: string;
  readonly task_id: string;
  readonly revision?: number;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly change_kind?: WorkspaceArtifactChangeKind | null;
  readonly base_sha256?: string | null;
  readonly next_sha256?: string | null;
  readonly base_content?: string | null;
  readonly created_at: string;
}

interface WorkspaceTaskReviewRow {
  readonly review_id: string;
  readonly task_id: string;
  readonly revision: number;
  readonly delegation_depth: number;
  readonly reviewer_bot_actor_id: string;
  readonly triggered_by: WorkspaceTaskReviewTrigger;
  readonly status: WorkspaceTaskReviewStatus;
  readonly verdict: WorkspaceTaskReviewVerdict | null;
  readonly summary: string;
  readonly instructions: string;
  readonly job_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const HANDLE_REGEX = /^[a-z0-9_]{2,32}$/;
const MENTION_REGEX = /(?:^|[^\w@])@([a-zA-Z0-9_]{2,32})/g;
const COMMAND_REGEX = /(?:^|\s)(\/[a-z][a-z0-9_-]{1,24})(?:[ \t]+([^\n]+))?/gi;
const HASHTAG_REGEX = /(?:^|[\s,，。；;])#([\p{L}\p{N}_-]{1,32})/gu;

const WORKSPACE_TASK_STATUS_LABELS: Readonly<
  Record<WorkspaceTaskStatus, string>
> = Object.freeze({
  queued: "排队中",
  running: "执行中",
  waiting_approval: "待审批 Diff",
  stop_requested: "已请求停止（待确认）",
  delivered: "已交付",
  accepted: "已验收",
  failed: "执行失败",
  stopped: "已停止",
  verification_required: "待核对",
});

const FORBIDDEN_POSIX_SYSTEM_PREFIXES = [
  "/etc",
  "/private/etc",
  "/system",
  "/bin",
  "/sbin",
  "/usr",
  "/lib",
  "/lib64",
  "/boot",
  "/dev",
  "/proc",
  "/sys",
  "/root",
  "/var/root",
] as const;

export function normalizeAndValidateSourceProjectDir(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.includes("\0")) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "source_project_dir must not contain NUL bytes.",
    );
  }
  const isPosixAbs = trimmed.startsWith("/");
  const isWindowsAbs = /^[a-zA-Z]:[\\/]/.test(trimmed);
  if (!isPosixAbs && !isWindowsAbs) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `source_project_dir must be an absolute path (received "${trimmed}").`,
    );
  }

  if (isPosixAbs) {
    const normalized = path.posix.normalize(trimmed).replace(/\/+$/, "") || "/";
    if (normalized === "/") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Binding system root directory "/" as source_project_dir is forbidden.',
      );
    }
    const lower = normalized.toLowerCase();
    for (const prefix of FORBIDDEN_POSIX_SYSTEM_PREFIXES) {
      if (lower === prefix || lower.startsWith(`${prefix}/`)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Binding high-risk system path "${normalized}" as source_project_dir is forbidden.`,
        );
      }
    }
    return normalized;
  }

  // Windows absolute path normalization
  const winNormalized = path.win32
    .normalize(trimmed.replace(/\//g, "\\"))
    .replace(/\\+$/, "");
  if (/^[a-zA-Z]:$/.test(winNormalized)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Binding drive root "${trimmed}" as source_project_dir is forbidden.`,
    );
  }
  const winLower = winNormalized.toLowerCase();
  if (
    /^[a-z]:\\windows(\\|$)/.test(winLower) ||
    /^[a-z]:\\program files(\s*\(x86\))?(\\|$)/.test(winLower) ||
    /^[a-z]:\\system32(\\|$)/.test(winLower)
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Binding high-risk system path "${winNormalized}" as source_project_dir is forbidden.`,
    );
  }
  return winNormalized;
}

function basenameOfProjectDir(projectDir: string): string {
  const cleaned = projectDir.replace(/[\\/]+$/, "");
  const segments = cleaned.split(/[\\/]/).filter((s) => s.length > 0);
  return segments[segments.length - 1] ?? projectDir;
}

export function normalizeHandle(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!HANDLE_REGEX.test(cleaned)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid handle "${raw}": must be 2-32 lowercase letters, digits, or underscores.`,
    );
  }
  return cleaned;
}

export function extractMentions(text: string): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(text)) !== null) {
    const handle = (match[1] ?? "").toLowerCase();
    if (handle.length > 0 && !seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return Object.freeze(out);
}

export function extractSlashCommands(text: string): readonly ParsedSlashCommand[] {
  const out: ParsedSlashCommand[] = [];
  COMMAND_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMMAND_REGEX.exec(text)) !== null) {
    const cmd = (match[1] ?? "").toLowerCase();
    const arg = (match[2] ?? "").trim();
    if (cmd.length > 1) {
      out.push(Object.freeze({ cmd, arg }));
    }
  }
  return Object.freeze(out);
}

export function extractHashtags(
  text: string,
  explicitTags?: readonly string[],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushTag = (raw: string): void => {
    const trimmed = raw.trim().replace(/^#+/, "");
    if (trimmed.length === 0 || trimmed.length > 32) {
      return;
    }
    const lowerKey = trimmed.toLowerCase();
    if (!seen.has(lowerKey)) {
      seen.add(lowerKey);
      out.push(trimmed);
    }
  };

  if (explicitTags) {
    for (const tag of explicitTags) {
      pushTag(tag);
    }
  }

  HASHTAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HASHTAG_REGEX.exec(text)) !== null) {
    const captured = match[1];
    if (captured) {
      pushTag(captured);
    }
  }

  return Object.freeze(out);
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, (err, key) => {
      if (err) {
        reject(err);
      } else {
        resolve(key);
      }
    });
  });
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = scryptSync(password, salt, expected.length);
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

export async function verifyPasswordAsync(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex) {
    return false;
  }
  const expected = Buffer.from(expectedHex, "hex");
  const actual = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, expected.length, (err, key) => {
      if (err) {
        reject(err);
      } else {
        resolve(key);
      }
    });
  });
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_CACHE_TTL_MS = 60 * 1000; // 60 seconds
const MAX_SESSION_CACHE = 25_000;
const MAX_SESSION_LAST_TOUCH_CACHE = 30_000;
const SOCIAL_POST_BURST_WINDOW_MS = 30 * 1000; // 30 seconds
const SOCIAL_POST_BURST_MAX = 20;

interface ZonedDateTimeParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly weekday: number;
}

const WEEKDAY_SHORT_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (trimmed.length === 0 || trimmed.length > 80) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function getZonedDateTimeParts(
  utcMs: number,
  timeZone: string,
): ZonedDateTimeParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type === "year") {
      year = Number.parseInt(part.value, 10);
    } else if (part.type === "month") {
      month = Number.parseInt(part.value, 10);
    } else if (part.type === "day") {
      day = Number.parseInt(part.value, 10);
    } else if (part.type === "hour") {
      const h = Number.parseInt(part.value, 10);
      hour = h === 24 ? 0 : h;
    } else if (part.type === "minute") {
      minute = Number.parseInt(part.value, 10);
    } else if (part.type === "second") {
      second = Number.parseInt(part.value, 10);
    } else if (part.type === "weekday") {
      weekday = WEEKDAY_SHORT_TO_INDEX[part.value] ?? 0;
    }
  }
  return { year, month, day, hour, minute, second, weekday };
}

function zonedWallClockToUtcMs(params: {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly timeZone: string;
}): number {
  const targetAsUtc = Date.UTC(
    params.year,
    params.month - 1,
    params.day,
    params.hour,
    params.minute,
    0,
    0,
  );
  let guess = targetAsUtc;
  for (let iter = 0; iter < 3; iter += 1) {
    const zoned = getZonedDateTimeParts(guess, params.timeZone);
    const zonedAsUtc = Date.UTC(
      zoned.year,
      zoned.month - 1,
      zoned.day,
      zoned.hour,
      zoned.minute,
      zoned.second,
      0,
    );
    const diff = targetAsUtc - zonedAsUtc;
    if (diff === 0) {
      break;
    }
    guess += diff;
  }
  return guess;
}

function computeNextZonedWallClockIso(params: {
  readonly nowMs: number;
  readonly hour: number;
  readonly minute: number;
  readonly timeZone: string;
  readonly targetDow: number | null;
  readonly weekdaysOnly: boolean;
}): string {
  const nowParts = getZonedDateTimeParts(params.nowMs, params.timeZone);
  for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const cal = new Date(
      Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + dayOffset),
    );
    const candidateMs = zonedWallClockToUtcMs({
      year: cal.getUTCFullYear(),
      month: cal.getUTCMonth() + 1,
      day: cal.getUTCDate(),
      hour: params.hour,
      minute: params.minute,
      timeZone: params.timeZone,
    });
    if (candidateMs <= params.nowMs) {
      continue;
    }
    const candParts = getZonedDateTimeParts(candidateMs, params.timeZone);
    if (params.weekdaysOnly && (candParts.weekday === 0 || candParts.weekday === 6)) {
      continue;
    }
    if (params.targetDow !== null && candParts.weekday !== params.targetDow) {
      continue;
    }
    return new Date(candidateMs).toISOString();
  }
  return new Date(params.nowMs + 24 * 3600_000).toISOString();
}

function computeNextScheduleRunAt(params: {
  readonly status: BotScheduleStatus;
  readonly cadenceKind: BotScheduleCadenceKind;
  readonly runTimeLocal: string;
  readonly timezone?: string | null;
  readonly weekday: number | null;
  readonly intervalHours: number | null;
  readonly intervalMinutes: number | null;
  readonly cronExpr: string | null;
  readonly fromMs?: number;
}): string | null {
  if (params.status !== "active") {
    return null;
  }
  const nowMs = params.fromMs ?? Date.now();
  const effectiveTimeZone =
    params.timezone && isValidIanaTimeZone(params.timezone)
      ? params.timezone.trim()
      : "Asia/Shanghai";

  if (
    params.intervalMinutes !== null &&
    Number.isFinite(params.intervalMinutes) &&
    params.intervalMinutes >= 1
  ) {
    return new Date(nowMs + params.intervalMinutes * 60_000).toISOString();
  }

  if (params.cronExpr && params.cronExpr.trim().length > 0) {
    const parts = params.cronExpr.trim().split(/\s+/);
    if (parts.length === 5) {
      const [minPart, hourPart, , , dowPart] = parts;
      const stepMinMatch = /^\*\/(\d+)$/.exec(minPart ?? "");
      if (stepMinMatch?.[1] && hourPart === "*") {
        const step = Math.max(1, Number.parseInt(stepMinMatch[1], 10));
        return new Date(nowMs + step * 60_000).toISOString();
      }
      const stepHourMatch = /^\*\/(\d+)$/.exec(hourPart ?? "");
      if (stepHourMatch?.[1]) {
        const stepH = Math.max(1, Number.parseInt(stepHourMatch[1], 10));
        return new Date(nowMs + stepH * 3600_000).toISOString();
      }
      const parsedMin = /^\d+$/.test(minPart ?? "")
        ? Number.parseInt(minPart ?? "0", 10)
        : 0;
      const parsedHour = /^\d+$/.test(hourPart ?? "")
        ? Number.parseInt(hourPart ?? "9", 10)
        : 9;
      if (parsedMin >= 0 && parsedMin <= 59 && parsedHour >= 0 && parsedHour <= 23) {
        const targetDow =
          dowPart && /^\d+$/.test(dowPart)
            ? Number.parseInt(dowPart, 10) % 7
            : null;
        return computeNextZonedWallClockIso({
          nowMs,
          hour: parsedHour,
          minute: parsedMin,
          timeZone: effectiveTimeZone,
          targetDow,
          weekdaysOnly: false,
        });
      }
    }
  }

  if (
    params.cadenceKind === "interval_hours" &&
    params.intervalHours !== null &&
    params.intervalHours >= 1
  ) {
    return new Date(nowMs + params.intervalHours * 3600_000).toISOString();
  }

  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(
    params.runTimeLocal.trim(),
  );
  const targetHour = timeMatch?.[1] ? Number.parseInt(timeMatch[1], 10) : 9;
  const targetMinute = timeMatch?.[2] ? Number.parseInt(timeMatch[2], 10) : 0;
  const targetDow =
    params.cadenceKind === "weekly" &&
    params.weekday !== null &&
    params.weekday >= 0 &&
    params.weekday <= 6
      ? params.weekday
      : null;

  return computeNextZonedWallClockIso({
    nowMs,
    hour: targetHour,
    minute: targetMinute,
    timeZone: effectiveTimeZone,
    targetDow,
    weekdaysOnly: params.cadenceKind === "weekdays",
  });
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildDirectPairKey(actorA: string, actorB: string): string {
  return actorA < actorB ? `${actorA}::${actorB}` : `${actorB}::${actorA}`;
}

function truncatePreview(text: string, maxLen = 140): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function computeDefaultHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 360;
  }
  return hash;
}

export function maskApiKey(rawKey: string | null | undefined): string | null {
  const trimmed = rawKey?.trim() ?? "";
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= 8) {
    return `••••${trimmed.slice(-2)}`;
  }
  const dashPrefix = /^(sk-ant-|sk-|rk-|ak-)/i.exec(trimmed)?.[1];
  if (dashPrefix) {
    return `${dashPrefix}••••${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

function parseIpv4Octets(hostname: string): readonly [number, number, number, number] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  const [o0, o1, o2, o3] = nums;
  if (
    o0 === undefined ||
    o1 === undefined ||
    o2 === undefined ||
    o3 === undefined
  ) {
    return null;
  }
  return [o0, o1, o2, o3];
}

function isBlockedIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (full loopback range)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    host.length === 0 ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "metadata" ||
    host === "instance-data" ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localhost")
  ) {
    return true;
  }

  // IPv4 literal check (URL parser normalizes decimal/hex/short IPv4 into dotted-quad)
  const ipv4 = parseIpv4Octets(host);
  if (ipv4 !== null) {
    return isBlockedIpv4(ipv4);
  }

  // IPv6 literal checks (ONLY when host contains ":", avoiding false positives on domains like fcbarcelona.com!)
  if (host.includes(":")) {
    const cleanV6 = host.split("%")[0] ?? host;
    if (
      cleanV6 === "::" ||
      cleanV6 === "::1" ||
      cleanV6 === "0:0:0:0:0:0:0:0" ||
      cleanV6 === "0:0:0:0:0:0:0:1"
    ) {
      return true;
    }
    // Block all IPv4-mapped / IPv4-compatible IPv6 addresses (e.g. ::ffff:169.254.169.254 or ::ffff:a9fe:a9fe)
    if (
      cleanV6.startsWith("::ffff:") ||
      cleanV6.startsWith("0:0:0:0:0:ffff:") ||
      cleanV6.startsWith("0000:0000:0000:0000:0000:ffff:")
    ) {
      return true;
    }
    const firstHextetStr = cleanV6.split(":")[0] ?? "";
    if (/^[0-9a-f]{1,4}$/.test(firstHextetStr)) {
      const firstHextet = Number.parseInt(firstHextetStr, 16);
      // ULA fc00::/7 (0xfc00..0xfdff)
      if ((firstHextet & 0xfe00) === 0xfc00) {
        return true;
      }
      // Link-local fe80::/10 (0xfe80..0xfebf)
      if ((firstHextet & 0xffc0) === 0xfe80) {
        return true;
      }
      // Multicast ff00::/8
      if ((firstHextet & 0xff00) === 0xff00) {
        return true;
      }
    }
  }

  return false;
}

function isExplicitLoopbackHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function isPermittedLocalOllamaLoopback(
  parsed: URL,
  allowLoopbackOptIn: boolean,
): boolean {
  if (!isExplicitLoopbackHost(parsed.hostname)) {
    return false;
  }
  const envOptIn =
    process.env["BOTCAMP_ALLOW_LOOPBACK_LLM_BASE_URL"] === "true";
  if (allowLoopbackOptIn || envOptIn) {
    return true;
  }
  // In non-production local dev, allow ONLY the standard local Ollama port 11434
  // so local BotCamp API (:4020) and Runner (:4318) loopback ports can never be targeted via SSRF!
  const isProd = process.env["NODE_ENV"] === "production";
  if (!isProd && parsed.port === "11434") {
    return true;
  }
  return false;
}

export function assertSafeProviderBaseUrl(
  rawUrl: string,
  options?: { readonly allowLoopback?: boolean },
): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Provider base_url must be a non-empty URL.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid provider base_url "${rawUrl}".`,
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Provider base_url protocol "${parsed.protocol}" is forbidden.`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      "Provider base_url must not contain embedded userinfo credentials.",
    );
  }

  const allowLoopback = options?.allowLoopback === true;
  const permittedOllama = isPermittedLocalOllamaLoopback(parsed, allowLoopback);

  if (!permittedOllama && (isExplicitLoopbackHost(parsed.hostname) || isPrivateOrMetadataHost(parsed.hostname))) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Provider base_url host "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }

  if (parsed.protocol === "http:" && !permittedOllama) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Plain HTTP provider base_url is allowed only for explicit local Ollama loopback (127.0.0.1:11434 / opt-in); use HTTPS for "${parsed.hostname}".`,
    );
  }

  return trimmed.replace(/\/+$/, "");
}

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = Object.freeze({
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".json": "json",
  ".md": "markdown",
  ".sql": "sql",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".css": "css",
  ".html": "html",
  ".sh": "bash",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".diff": "diff",
  ".patch": "diff",
});

export function inferLanguageFromFilename(filename: string): string {
  const ext = path.extname(filename.trim()).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] ?? "text";
}

function sanitizeArtifactFilename(rawName: string): string | null {
  const cleaned = rawName.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (
    cleaned.length === 0 ||
    cleaned.length > 180 ||
    cleaned.includes("\0") ||
    cleaned.includes("..")
  ) {
    return null;
  }
  return cleaned;
}

/**
 * Extracts structured code/document artifacts from Markdown fenced blocks such as:
 *   ```artifact:summary.md
 *   ...
 *   ```
 * or named language blocks (`ts:src/foo.ts`, `markdown:docs/report.md`).
 */
export function extractArtifactBlocks(
  text: string,
): readonly WorkspaceArtifactInput[] {
  const results: WorkspaceArtifactInput[] = [];
  const seen = new Set<string>();
  const fenceRegex =
    /```(artifact|[a-zA-Z0-9_+-]+):([^\n\r`]+)\r?\n([\s\S]*?)```/g;

  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const tag = (match[1] ?? "").trim().toLowerCase();
    const rawFilename = (match[2] ?? "").trim();
    const content = match[3] ?? "";
    // For non-`artifact:` tags, require a file-like name containing a dot or slash
    if (tag !== "artifact" && !/[./]/.test(rawFilename)) {
      continue;
    }
    const safeFilename = sanitizeArtifactFilename(rawFilename);
    if (!safeFilename || seen.has(safeFilename)) {
      continue;
    }
    seen.add(safeFilename);
    const language =
      tag === "artifact" ? inferLanguageFromFilename(safeFilename) : tag;
    results.push(
      Object.freeze({
        filename: safeFilename,
        language,
        content: content.replace(/\n$/, ""),
        summary: `自动提取产物：${safeFilename}`,
      }),
    );
  }
  return Object.freeze(results);
}

function mapCloudProviderRowToPublic(row: CloudProviderRow): CloudLlmProviderView {
  const masked = maskApiKey(row.api_key);
  return Object.freeze({
    provider_id: row.provider_id,
    display_name: row.display_name,
    protocol: row.protocol,
    base_url: row.base_url,
    default_model: row.default_model,
    has_api_key: masked !== null,
    api_key_masked: masked,
    is_builtin_template: row.is_builtin_template === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
}

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_UPLOAD_TEXT_EXCERPT_BYTES = 64 * 1024; // 64 KiB

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".sql": "text/sql; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".go": "text/x-go; charset=utf-8",
  ".rs": "text/x-rust; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
});

function isSensitiveUploadFilename(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  if (lower.length === 0) {
    return true;
  }
  if (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.endsWith(".env") ||
    lower === "id_rsa" ||
    lower === "id_dsa" ||
    lower === "id_ed25519" ||
    lower === "id_ecdsa" ||
    lower === ".npmrc" ||
    lower === ".netrc" ||
    lower === ".pypirc" ||
    lower === "credentials.json" ||
    lower === "secrets.json" ||
    lower === "service-account.json" ||
    lower === ".htpasswd"
  ) {
    return true;
  }
  if (
    /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i.test(lower) ||
    /^id_(?:rsa|ed25519|ecdsa|dsa)\./i.test(lower)
  ) {
    return true;
  }
  return false;
}

export function sanitizeUploadFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 160 ||
    trimmed.includes("\0") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed === "."
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid upload filename "${rawFilename}": must be a clean basename without path separators or traversal.`,
    );
  }
  if (isSensitiveUploadFilename(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Uploading sensitive secret or private-key file "${trimmed}" is blocked by security policy.`,
    );
  }
  return trimmed;
}

function inferMimeTypeFromFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXTENSION[ext] ?? "application/octet-stream";
}

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const probe = Math.min(buf.length, 8192);
  for (let i = 0; i < probe; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

function buildSearchSnippet(
  text: string,
  queryLower: string,
  maxLen = 140,
): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length === 0) {
    return "";
  }
  const idx = compact.toLowerCase().indexOf(queryLower);
  if (idx < 0 || compact.length <= maxLen) {
    return compact.length <= maxLen ? compact : `${compact.slice(0, maxLen - 1)}…`;
  }
  const start = Math.max(0, idx - Math.floor(maxLen / 3));
  const end = Math.min(compact.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < compact.length ? "…" : "";
  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

export function parseReviewVerdictAndSummary(rawText: string): {
  readonly verdict: WorkspaceTaskReviewVerdict;
  readonly summary: string;
} {
  const scrubbed = redactSensitiveDiagnostics(rawText).trim();
  if (scrubbed.length === 0) {
    return Object.freeze({
      verdict: "comment" as const,
      summary: "已完成复核，未输出额外说明。",
    });
  }

  const verdictRegex = /\[VERDICT:(APPROVED|CHANGES_REQUESTED|COMMENT)\]/i;
  const match = verdictRegex.exec(scrubbed);
  let verdict: WorkspaceTaskReviewVerdict = "comment";
  if (match) {
    const token = (match[1] ?? "").toUpperCase();
    if (token === "APPROVED") {
      verdict = "approved";
    } else if (token === "CHANGES_REQUESTED") {
      verdict = "changes_requested";
    } else {
      verdict = "comment";
    }
  }

  const cleanedSummary = scrubbed
    .replace(verdictRegex, "")
    .replace(/^[\s:：\-–—]+/, "")
    .trim();

  const fallbackLabel =
    verdict === "approved"
      ? "复核建议通过。"
      : verdict === "changes_requested"
        ? "复核建议修改后再批准。"
        : "已提供复核意见。";

  return Object.freeze({
    verdict,
    summary: cleanedSummary.length > 0 ? cleanedSummary : fallbackLabel,
  });
}

function mapRunnerBotJobRow(row: RunnerBotJobRow): RunnerBotJobView {
  return Object.freeze({
    job_id: row.job_id,
    job_kind: row.job_kind ?? "execute",
    task_id: row.task_id,
    thread_id: row.thread_id,
    bot_message_id: row.bot_message_id,
    target_comment_post_id: row.target_comment_post_id,
    parent_comment_id: row.parent_comment_id,
    bot_actor_id: row.bot_actor_id,
    bot_handle: row.bot_handle,
    oar_runtime_family: row.oar_runtime_family,
    permission_profile: row.permission_profile,
    prompt: row.prompt,
    source_project_dir: row.source_project_dir,
    target_attempt_id: row.target_attempt_id ?? null,
    expected_diff_sha256: row.expected_diff_sha256 ?? null,
    patch_manifest_json: row.patch_manifest_json ?? null,
    delegation_depth:
      typeof row.delegation_depth === "number" ? row.delegation_depth : 0,
    review_id: row.review_id ?? null,
    input_files_json: row.input_files_json ?? "[]",
    status: row.status,
    claimed_by_device_id: row.claimed_by_device_id,
    owner_actor_id: row.owner_actor_id ?? null,
    target_device_id: row.target_device_id ?? null,
    lease_epoch: typeof row.lease_epoch === "number" ? row.lease_epoch : 0,
    lease_expires_at: row.lease_expires_at ?? null,
    error_message: row.error_message,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });
}

function mapActorRowToPublic(
  row: ActorRow,
  gatekeeperBotHandle: string | null = null,
  ownerHandle: string | null = null,
): PublicActorView {
  const slashCommands = safeJsonParse<SlashCommandSpec[]>(
    row.slash_commands_json,
    [],
  );
  const gkEnabled = row.gatekeeper_enabled === 1;
  const gkWelcomeTip = (row.gatekeeper_welcome_tip ?? "").trim();
  const gkRules = (row.gatekeeper_rules ?? "").trim();
  const gatekeeper: ActorGatekeeperView | null =
    gkEnabled ||
    gkWelcomeTip.length > 0 ||
    gkRules.length > 0 ||
    gatekeeperBotHandle !== null
      ? Object.freeze({
          enabled: gkEnabled,
          bot_handle: gatekeeperBotHandle,
          welcome_tip: gkWelcomeTip,
          rules: gkRules,
        })
      : null;

  const villager: VillagerAvatarSpec | null =
    row.kind === "bot"
      ? parseStoredVillagerSpec(row.villager_spec_json, {
          handle: row.handle,
          displayName: row.display_name,
          roleTitle: row.role_title,
          bio: row.bio,
          templateId: row.bot_template_id ?? null,
        })
      : null;

  return Object.freeze({
    actor_id: row.actor_id,
    handle: row.handle,
    display_name: row.display_name,
    kind: row.kind,
    avatar_hue: row.avatar_hue,
    avatar_emoji: row.avatar_emoji,
    bio: row.bio,
    role_title: row.role_title,
    online_state: row.online_state,
    bot_engine: row.bot_engine,
    oar_runtime_family: row.oar_runtime_family,
    connector_id: row.connector_id,
    cloud_provider_id: row.cloud_provider_id,
    cloud_model: row.cloud_model ?? null,
    default_permission_profile: row.default_permission_profile,
    slash_commands: Object.freeze(slashCommands),
    owner_handle: ownerHandle,
    bot_template_id: row.bot_template_id ?? null,
    bot_ask_questions: row.bot_ask_questions ?? "",
    bot_reject_rules: row.bot_reject_rules ?? "",
    gatekeeper,
    villager,
    created_at: row.created_at,
  });
}

function sanitizeAttachments(
  raw: unknown,
): readonly PlatformMessageAttachment[] {
  if (!Array.isArray(raw)) {
    return Object.freeze([]);
  }
  const out: PlatformMessageAttachment[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const rawKind = obj["kind"];
    const kind: PlatformMessageAttachment["kind"] =
      rawKind === "image" ||
      rawKind === "code" ||
      rawKind === "doc" ||
      rawKind === "file" ||
      rawKind === "diff" ||
      rawKind === "bot_card"
        ? rawKind
        : "file";
    const title =
      typeof obj["title"] === "string" && obj["title"].trim().length > 0
        ? obj["title"].trim().slice(0, 120)
        : typeof obj["filename"] === "string" && obj["filename"].trim().length > 0
          ? obj["filename"].trim().slice(0, 120)
          : "附件";
    out.push(
      Object.freeze({
        kind,
        title,
        ...(typeof obj["filename"] === "string"
          ? { filename: obj["filename"].trim().slice(0, 180) }
          : {}),
        ...(typeof obj["language"] === "string"
          ? { language: obj["language"].trim().slice(0, 32) }
          : {}),
        ...(typeof obj["content"] === "string"
          ? { content: obj["content"].slice(0, 40_000) }
          : {}),
        ...(typeof obj["unified_diff"] === "string"
          ? { unified_diff: obj["unified_diff"].slice(0, 40_000) }
          : {}),
        ...(typeof obj["upload_id"] === "string" &&
        obj["upload_id"].trim().length > 0
          ? { upload_id: obj["upload_id"].trim().slice(0, 80) }
          : {}),
        ...(typeof obj["mime_type"] === "string" &&
        obj["mime_type"].trim().length > 0
          ? { mime_type: obj["mime_type"].trim().slice(0, 120) }
          : {}),
        ...(typeof obj["byte_length"] === "number" &&
        Number.isFinite(obj["byte_length"]) &&
        obj["byte_length"] >= 0
          ? { byte_length: Math.floor(obj["byte_length"]) }
          : {}),
        ...(typeof obj["sha256"] === "string" &&
        /^[a-f0-9]{64}$/i.test(obj["sha256"].trim())
          ? { sha256: obj["sha256"].trim().toLowerCase() }
          : {}),
        ...(typeof obj["url"] === "string" &&
        /^\/v1\/platform\/uploads\/[A-Za-z0-9_-]+\/raw$/.test(obj["url"].trim())
          ? { url: obj["url"].trim().slice(0, 240) }
          : {}),
        ...(typeof obj["bot_handle"] === "string" &&
        obj["bot_handle"].trim().length > 0
          ? { bot_handle: obj["bot_handle"].trim().slice(0, 64) }
          : {}),
        ...(typeof obj["bot_display_name"] === "string" &&
        obj["bot_display_name"].trim().length > 0
          ? { bot_display_name: obj["bot_display_name"].trim().slice(0, 80) }
          : {}),
        ...(typeof obj["bot_avatar_emoji"] === "string" &&
        obj["bot_avatar_emoji"].trim().length > 0
          ? { bot_avatar_emoji: obj["bot_avatar_emoji"].trim().slice(0, 12) }
          : {}),
        ...(typeof obj["bot_role_title"] === "string" &&
        obj["bot_role_title"].trim().length > 0
          ? { bot_role_title: obj["bot_role_title"].trim().slice(0, 100) }
          : {}),
        ...(typeof obj["bot_template_id"] === "string" &&
        obj["bot_template_id"].trim().length > 0
          ? { bot_template_id: obj["bot_template_id"].trim().slice(0, 64) }
          : {}),
        ...(typeof obj["bot_ask_questions"] === "string" &&
        obj["bot_ask_questions"].trim().length > 0
          ? { bot_ask_questions: obj["bot_ask_questions"].trim().slice(0, 600) }
          : {}),
        ...(typeof obj["bot_reject_rules"] === "string" &&
        obj["bot_reject_rules"].trim().length > 0
          ? { bot_reject_rules: obj["bot_reject_rules"].trim().slice(0, 600) }
          : {}),
      }),
    );
  }
  return Object.freeze(out);
}

function sanitizePostArtifact(raw: unknown): PlatformPostArtifact | null {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const filename =
    typeof obj["filename"] === "string" ? obj["filename"].trim() : "";
  const content = typeof obj["content"] === "string" ? obj["content"] : "";
  if (filename.length === 0 && content.length === 0) {
    return null;
  }
  const title =
    typeof obj["title"] === "string" && obj["title"].trim().length > 0
      ? obj["title"].trim()
      : filename || "代码产物";
  const language =
    typeof obj["language"] === "string" && obj["language"].trim().length > 0
      ? obj["language"].trim()
      : "text";
  const unifiedDiff =
    typeof obj["unified_diff"] === "string" ? obj["unified_diff"] : null;
  const taskId = typeof obj["task_id"] === "string" ? obj["task_id"] : null;

  return Object.freeze({
    title,
    filename: filename || "artifact.txt",
    language,
    content,
    unified_diff: unifiedDiff,
    task_id: taskId,
  });
}

/**
 * Node 24 built-in `node:sqlite` WAL-backed persistent platform store powering:
 * - Unified Human + Bot accounts, sessions, profiles, and follow graph
 * - Telegram-class IM (1v1 direct, multi-human + multi-bot groups, public channels,
 *   reply quotes, forwarded posts/messages, reactions, unread badges, read receipts)
 * - Social Plaza & Channel Feed (tabs, #tags, artifact previews, bookmarks, threaded comments, 1-click forward to IM)
 * - Workspace tasks & artifacts (approval, acceptance, 1-click publish to social feed)
 */
export class PlatformStore {
  readonly dbPath: string;
  readonly blobStoreDir: string | null;
  readonly deploymentMode: "saas" | "private";
  readonly cleanWorkspaceBootstrap: boolean;
  readonly ledger: BcTaskLedger;
  readonly telemetry: BotCampTelemetryLedger;
  readonly capabilities: ConnectorCapabilityRegistry;
  readonly governance: GovernanceAndSharingService;
  readonly billing: BillingAndEntitlementsSandbox;
  readonly distribution: DistributionService;
  readonly cloudSync: CloudSyncService;
  private readonly db: DatabaseSync;
  private readonly stmtCache = new Map<string, StatementSync>();
  private readonly sessionCache = new Map<
    string,
    {
      readonly actor: PublicActorView;
      readonly actorId: string;
      readonly cachedAtMs: number;
      readonly expiresAtMs: number | null;
    }
  >();
  private readonly sessionLastTouchMs = new Map<string, number>();
  private readonly sseTickets = new Map<
    string,
    { readonly actorId: string; readonly expiresAtMs: number }
  >();
  private readonly recentPostTimestampsByActor = new Map<string, number[]>();
  private lastBackupSuccessTimestampSec = 0;
  private needsFtsUnigramV14Migration = false;
  private closed = false;
  private inTransaction = false;

  constructor(options?: PlatformStoreOptions) {
    this.deploymentMode = options?.deploymentMode ?? "saas";
    this.cleanWorkspaceBootstrap = options?.cleanWorkspaceBootstrap === true;
    const requestedPath = options?.dbPath?.trim() || ":memory:";
    if (requestedPath !== ":memory:") {
      const resolved = path.resolve(requestedPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      this.dbPath = resolved;
      this.blobStoreDir = `${resolved}.blobs`;
    } else {
      this.dbPath = ":memory:";
      this.blobStoreDir = null;
    }

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA cache_size = -65536;
      PRAGMA temp_store = MEMORY;
    `);
    this.initSchema();
    this.ledger = new BcTaskLedger({
      db: this.db,
      runInTransaction: (fn) => this.runInTransaction(fn),
      host: {
        isThreadMember: (threadId, actorId) =>
          this.getMemberRow(threadId, actorId) !== null,
        isPublicChannel: (threadId) => {
          const row = this.getThreadRow(threadId);
          return row !== null && row.thread_kind === "channel" && row.is_public === 1;
        },
        revokeTaskGrantsForJob: (jobId) =>
          this.revokeTaskScopedGrantsForJob(jobId),
        canGrantResource: ({ resourceKind, resourceId, actorId }) =>
          this.canActorGrantResourceAccess(resourceKind, resourceId, actorId),
      },
    });
    this.telemetry = new BotCampTelemetryLedger(this.db, {
      defaultEnvironment:
        this.deploymentMode === "private" ? "self_hosted" : "local_dev",
    });
    this.capabilities = new ConnectorCapabilityRegistry();
    this.governance = new GovernanceAndSharingService(this.db, {
      runInTransaction: (fn) => this.runInTransaction(fn),
      host: {
        isSpaceMember: (spaceId, actorId) =>
          this.getMemberRow(spaceId, actorId) !== null,
      },
    });
    this.billing = new BillingAndEntitlementsSandbox({
      db: this.db,
      runInTransaction: (fn) => this.runInTransaction(fn),
      deploymentMode: this.deploymentMode,
      ...(options?.billingWebhookSecret
        ? { webhookSecret: options.billingWebhookSecret }
        : {}),
    });
    this.distribution = new DistributionService({
      db: this.db,
      runInTransaction: (fn) => this.runInTransaction(fn),
      host: {
        getActorSnapshot: (actorId) => {
          const a = this.getActorRowById(actorId);
          return a
            ? {
                actor_id: a.actor_id,
                handle: a.handle,
                display_name: a.display_name,
                kind: a.kind,
              }
            : null;
        },
        canViewerAccessChannel: (channelThreadId, viewerActorId) =>
          this.canViewerAccessSocialPostChannel(channelThreadId, viewerActorId),
        isActorBlocked: (viewerActorId, authorActorId) =>
          this.isBlockedEitherDirection(viewerActorId, authorActorId),
        isPostModeratedRemoved: (postId) =>
          this.governance.isTargetModeratedRemoved("post", postId),
        createStewardBotActor: (botParams) =>
          this.createStewardBotActorInternal(botParams),
        syncStewardBotPrompt: (syncParams) =>
          this.syncStewardBotPromptInternal(syncParams),
        getPostRowSnapshot: (postId) => this.getDistributionPostSnapshot(postId),
        getScreeningMatchedCount: (postId) => {
          const r = this.prepareStmt(
            `SELECT COUNT(*) AS cnt FROM screening_sessions
             WHERE source_kind = 'post' AND source_post_id = ? AND status IN ('matched', 'handed_off')`,
          ).get(postId) as { readonly cnt: number } | undefined;
          return r?.cnt ?? 0;
        },
        getPostUniqueRepliersCount: (postId) => {
          const r = this.prepareStmt(
            "SELECT COUNT(DISTINCT author_actor_id) AS cnt FROM social_comments WHERE post_id = ?",
          ).get(postId) as { readonly cnt: number } | undefined;
          return r?.cnt ?? 0;
        },
        getScreeningThreadIdForSession: (sessionId) => {
          const r = this.prepareStmt(
            "SELECT thread_id FROM screening_sessions WHERE session_id = ?",
          ).get(sessionId) as { readonly thread_id: string } | undefined;
          return r?.thread_id ?? null;
        },
        listFollowingActorIds: (viewerActorId) =>
          new Set<string>(
            (
              this.prepareStmt(
                "SELECT followee_actor_id FROM platform_follows WHERE follower_actor_id = ?",
              ).all(viewerActorId) as { readonly followee_actor_id: string }[]
            ).map((r) => r.followee_actor_id),
          ),
      },
    });
    this.cloudSync = new CloudSyncService({
      db: this.db,
      runInTransaction: (fn) => this.runInTransaction(fn),
      host: {
        deploymentMode: this.deploymentMode,
        ensureSavedMessagesThreadId: (actorId) =>
          this.ensureSavedMessagesThread(actorId).thread_id,
        createSyncedBot: ({ ownerActorId, item }) =>
          this.createSyncedBotActorInternal(ownerActorId, item),
        createSyncedCircle: ({ creatorActorId, item }) =>
          this.distribution.createCircle({
            creatorActorId,
            slug: item.slug,
            title: item.title,
            manifesto: item.manifesto,
            steward_rules_zh: item.steward_rules_zh,
            mineral_tone: item.mineral_tone,
            geo_city: item.geo_city,
            ...(item.domain_tags !== undefined
              ? { domain_tags: item.domain_tags }
              : {}),
            createdAt: item.updated_at,
          }),
        joinExistingCircle: ({ circleIdOrSlug, actorId }) =>
          this.distribution.joinCircle(circleIdOrSlug, actorId),
        syncStewardBotPromptForCircle: (syncParams) =>
          this.syncStewardBotPromptInternal(syncParams),
      },
      ...(options?.allowLoopbackSync !== undefined
        ? { allowLoopbackSync: options.allowLoopbackSync }
        : {}),
      ...(options?.cloudSyncFetch !== undefined
        ? { fetchImpl: options.cloudSyncFetch }
        : {}),
      onSyncApplied: (actorId, summary) => {
        try {
          this.syncMissingFtsAfterCloudSync(actorId);
        } catch {
          // Best-effort FTS sync after cloud replication
        }
        options?.onSyncApplied?.(actorId, summary);
      },
    });

    // Always seed immutable built-in provider templates (even when autoSeed=false in prod)
    this.ensureDefaultCloudProviders();

    if (this.cleanWorkspaceBootstrap) {
      this.ensureCleanWorkspaceBootstrap();
    } else if (options?.autoSeed !== false) {
      this.seedInitialDataIfEmpty();
      this.ensureDefaultCloudProviders();
      this.ensureBuiltinCollabBots();
      this.ensureUniversalCommunitySeed();
      this.ensureBuiltinVillagerSpecs();
      this.ensureV13CampFlywheelSeed();
      ensureSeedStarterReusableTemplates(this.db);
      this.ensureV15CleanShowcase();
      this.ensureV20EditorialShowcase();
      this.ensureDistributionCirclesShowcase();
    }

    // Always backfill missing enrichments and actor FTS rows (safe when autoSeed=false too)
    this.distribution.backfillMissingPostEnrichments();
    this.syncMissingActorsFts();
    this.migrateFtsUnigramV14IfNeeded();
  }

  getLastBackupSuccessTimestampSeconds(): number {
    return this.lastBackupSuccessTimestampSec;
  }

  /**
   * Performs an atomic online SQLite backup (`VACUUM INTO`) into an isolated file path.
   * Rejects `:memory:`, refuses to overwrite any existing file (especially the live DB),
   * and writes via a sibling `.tmp` file before atomic rename.
   */
  backupToFile(targetPath: string): {
    readonly backup_path: string;
    readonly bytes: number;
    readonly created_at: string;
  } {
    if (this.dbPath === ":memory:") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "In-memory SQLite database cannot be backed up to a file via backupToFile.",
      );
    }
    const trimmed = targetPath.trim();
    if (trimmed.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Backup target path must be non-empty.",
      );
    }
    const resolved = path.resolve(trimmed);
    const parentDir = path.dirname(resolved);
    fs.mkdirSync(parentDir, { recursive: true });

    let liveRealPath: string;
    let liveStat: fs.Stats | null = null;
    try {
      liveRealPath = fs.realpathSync(this.dbPath);
      liveStat = fs.statSync(liveRealPath);
    } catch {
      liveRealPath = this.dbPath;
    }

    let resolvedTargetRealPath: string;
    try {
      resolvedTargetRealPath = path.join(
        fs.realpathSync(parentDir),
        path.basename(resolved),
      );
    } catch {
      resolvedTargetRealPath = resolved;
    }

    if (
      resolved === this.dbPath ||
      resolvedTargetRealPath === liveRealPath ||
      resolvedTargetRealPath === `${liveRealPath}-wal` ||
      resolvedTargetRealPath === `${liveRealPath}-shm`
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Backup target path must not match the live SQLite database path.",
      );
    }

    if (fs.existsSync(resolved)) {
      let sameFile = false;
      try {
        const targetStat = fs.statSync(resolved);
        if (
          liveStat !== null &&
          targetStat.ino === liveStat.ino &&
          targetStat.dev === liveStat.dev
        ) {
          sameFile = true;
        }
      } catch {
        // Ignore stat error and reject as existing file
      }
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        sameFile
          ? "Backup target resolves to the live SQLite database; refusing to overwrite."
          : `Backup target "${resolved}" already exists; refusing to overwrite.`,
      );
    }

    const tmpPath = `${resolved}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      const escapedTmp = tmpPath.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escapedTmp}'`);
      if (fs.existsSync(resolved)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Backup target "${resolved}" already exists; refusing to overwrite.`,
        );
      }
      fs.renameSync(tmpPath, resolved);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Best-effort temp cleanup
      }
      throw err;
    }
    const stat = fs.statSync(resolved);
    const createdAt = new Date().toISOString();
    this.lastBackupSuccessTimestampSec = Math.floor(Date.now() / 1000);
    return Object.freeze({
      backup_path: resolved,
      bytes: stat.size,
      created_at: createdAt,
    });
  }

  /**
   * Creates an atomic, manifest-verified backup bundle containing both the consistent
   * SQLite snapshot (`botcamp.sqlite`) and every referenced content-addressed `.blob`
   * file (`botcamp.sqlite.blobs/...`) plus `backup-manifest.json`.
   */
  backupBundleToDir(
    targetDir: string,
    options?: { readonly verifyBlobSha256?: boolean },
  ): PlatformBackupManifest {
    if (this.dbPath === ":memory:") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "In-memory SQLite database cannot be backed up via backupBundleToDir.",
      );
    }
    const trimmed = targetDir.trim();
    if (trimmed.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Backup bundle target directory must be non-empty.",
      );
    }
    const resolved = path.resolve(trimmed);
    if (
      resolved === this.dbPath ||
      (this.blobStoreDir !== null && resolved === path.resolve(this.blobStoreDir))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Backup bundle directory must not collide with the live database or blob store.",
      );
    }
    if (fs.existsSync(resolved)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Backup bundle directory "${resolved}" already exists; refusing to overwrite.`,
      );
    }

    const parentDir = path.dirname(resolved);
    fs.mkdirSync(parentDir, { recursive: true });
    const stagingDir = `${resolved}.staging-${randomUUID().slice(0, 8)}`;
    fs.mkdirSync(stagingDir, { recursive: true });

    try {
      const snapshotDbPath = path.join(stagingDir, "botcamp.sqlite");
      const escapedDb = snapshotDbPath.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escapedDb}'`);

      const dbBuf = fs.readFileSync(snapshotDbPath);
      const dbBytes = dbBuf.byteLength;
      const dbSha256 = createHash("sha256").update(dbBuf).digest("hex");

      let blobCount = 0;
      let blobTotalBytes = 0;
      const snapshotDb = new DatabaseSync(snapshotDbPath, { readOnly: true });
      let blobRows: {
        readonly sha256: string;
        readonly blob_relpath: string;
        readonly byte_length: number;
      }[] = [];
      try {
        blobRows = snapshotDb
          .prepare(
            `SELECT DISTINCT sha256, blob_relpath, byte_length
             FROM platform_uploads
             WHERE storage_mode = 'fs_sha256' AND blob_relpath IS NOT NULL`,
          )
          .all() as {
          readonly sha256: string;
          readonly blob_relpath: string;
          readonly byte_length: number;
        }[];
      } finally {
        snapshotDb.close();
      }

      const stagingBlobsRoot = path.resolve(stagingDir, "botcamp.sqlite.blobs");
      const copiedRelPaths = new Set<string>();
      const verifySha256 = options?.verifyBlobSha256 === true;
      for (const row of blobRows) {
        if (copiedRelPaths.has(row.blob_relpath)) {
          continue;
        }
        const srcAbs = this.resolveSafeBlobAbsolutePath(row.blob_relpath);
        if (!srcAbs) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Backup aborted: referenced blob "${row.blob_relpath}" is missing on disk.`,
          );
        }
        let srcStat: fs.Stats;
        try {
          srcStat = fs.statSync(srcAbs);
        } catch {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Backup aborted: referenced blob "${row.blob_relpath}" is missing on disk.`,
          );
        }
        if (
          !srcStat.isFile() ||
          (Number.isFinite(row.byte_length) &&
            row.byte_length >= 0 &&
            srcStat.size !== row.byte_length)
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            500,
            `Backup aborted: blob integrity mismatch for "${row.blob_relpath}".`,
          );
        }
        if (verifySha256) {
          const blobBuf = fs.readFileSync(srcAbs);
          const actualSha = createHash("sha256").update(blobBuf).digest("hex");
          if (actualSha !== row.sha256) {
            throw new BotCampApiError(
              API_ERROR_CODES.POLICY_VIOLATION,
              500,
              `Backup aborted: blob integrity mismatch for "${row.blob_relpath}".`,
            );
          }
        }
        const dstAbs = path.resolve(stagingBlobsRoot, row.blob_relpath);
        if (!dstAbs.startsWith(`${stagingBlobsRoot}${path.sep}`)) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Backup aborted: unsafe blob relative path "${row.blob_relpath}".`,
          );
        }
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
        try {
          // Content-addressed SHA-256 blobs are immutable: hardlink in O(1) when on the same filesystem.
          fs.linkSync(srcAbs, dstAbs);
        } catch (linkErr) {
          const code = (linkErr as NodeJS.ErrnoException | undefined)?.code;
          if (
            code === "EXDEV" ||
            code === "EPERM" ||
            code === "ENOTSUP" ||
            code === "EMLINK" ||
            code === "ENOSYS"
          ) {
            fs.copyFileSync(srcAbs, dstAbs);
          } else {
            throw linkErr;
          }
        }
        copiedRelPaths.add(row.blob_relpath);
        blobCount += 1;
        blobTotalBytes += srcStat.size;
      }

      const createdAt = new Date().toISOString();
      const manifestData: PlatformBackupManifest = Object.freeze({
        schema_version: 1,
        created_at: createdAt,
        db_filename: "botcamp.sqlite",
        db_bytes: dbBytes,
        db_sha256: dbSha256,
        blob_count: blobCount,
        blob_total_bytes: blobTotalBytes,
        complete: true,
      });

      fs.writeFileSync(
        path.join(stagingDir, "backup-manifest.json"),
        `${JSON.stringify(manifestData, null, 2)}\n`,
        "utf8",
      );

      if (fs.existsSync(resolved)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Backup bundle directory "${resolved}" already exists; refusing to overwrite.`,
        );
      }
      fs.renameSync(stagingDir, resolved);
      this.lastBackupSuccessTimestampSec = Math.floor(Date.now() / 1000);
      return Object.freeze({
        ...manifestData,
        bundle_dir: resolved,
      });
    } catch (err) {
      try {
        if (fs.existsSync(stagingDir)) {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        }
      } catch {
        // Best-effort staging cleanup
      }
      throw err;
    }
  }

  verifyBackupBundleDir(bundleDir: string): PlatformBackupVerificationResult {
    return PlatformStore.verifyBackupBundleDir(bundleDir);
  }

  static verifyBackupBundleDir(
    bundleDir: string,
  ): PlatformBackupVerificationResult {
    const resolved = path.resolve(bundleDir);
    const errors: string[] = [];
    let manifest: PlatformBackupManifest | null = null;
    let integrityCheck: string | null = null;
    let verifiedBlobCount = 0;
    let verifiedBlobBytes = 0;

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      errors.push(`Backup bundle directory "${resolved}" does not exist.`);
      return Object.freeze({
        ok: false,
        valid: false,
        bundle_dir: resolved,
        manifest: null,
        integrity_check: null,
        verified_blob_count: 0,
        verified_blob_bytes: 0,
        errors: Object.freeze(errors),
      });
    }

    const manifestPath = path.join(resolved, "backup-manifest.json");
    if (!fs.existsSync(manifestPath)) {
      errors.push("Missing backup-manifest.json.");
    } else {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(manifestPath, "utf8"),
        ) as Partial<PlatformBackupManifest>;
        if (
          parsed.schema_version !== 1 ||
          parsed.complete !== true ||
          parsed.db_filename !== "botcamp.sqlite" ||
          typeof parsed.db_bytes !== "number" ||
          typeof parsed.db_sha256 !== "string" ||
          typeof parsed.blob_count !== "number" ||
          typeof parsed.blob_total_bytes !== "number" ||
          typeof parsed.created_at !== "string"
        ) {
          errors.push("Invalid or incomplete backup-manifest.json.");
        } else {
          manifest = Object.freeze({
            schema_version: 1,
            created_at: parsed.created_at,
            db_filename: "botcamp.sqlite",
            db_bytes: parsed.db_bytes,
            db_sha256: parsed.db_sha256,
            blob_count: parsed.blob_count,
            blob_total_bytes: parsed.blob_total_bytes,
            complete: true,
          });
        }
      } catch (err) {
        errors.push(
          `Failed to parse backup-manifest.json: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const dbFile = path.join(resolved, manifest?.db_filename ?? "botcamp.sqlite");
    if (!fs.existsSync(dbFile)) {
      errors.push(`Missing SQLite snapshot "${dbFile}".`);
    } else {
      const dbBuf = fs.readFileSync(dbFile);
      const actualDbSha = createHash("sha256").update(dbBuf).digest("hex");
      if (manifest) {
        if (dbBuf.byteLength !== manifest.db_bytes) {
          errors.push(
            `DB size mismatch: expected ${String(manifest.db_bytes)}, got ${String(dbBuf.byteLength)}.`,
          );
        }
        if (actualDbSha !== manifest.db_sha256) {
          errors.push(
            `DB SHA-256 mismatch: expected ${manifest.db_sha256}, got ${actualDbSha}.`,
          );
        }
      }

      let checkDb: DatabaseSync | null = null;
      try {
        checkDb = new DatabaseSync(dbFile, { readOnly: true });
        const icRow = checkDb
          .prepare("PRAGMA integrity_check")
          .get() as { readonly integrity_check?: string } | undefined;
        integrityCheck = icRow?.integrity_check ?? null;
        if (integrityCheck !== "ok") {
          errors.push(
            `SQLite PRAGMA integrity_check failed: ${String(integrityCheck)}.`,
          );
        }

        const blobRows = checkDb
          .prepare(
            `SELECT DISTINCT sha256, blob_relpath, byte_length
             FROM platform_uploads
             WHERE storage_mode = 'fs_sha256' AND blob_relpath IS NOT NULL`,
          )
          .all() as {
          readonly sha256: string;
          readonly blob_relpath: string;
          readonly byte_length: number;
        }[];

        const blobsRoot = path.resolve(resolved, "botcamp.sqlite.blobs");
        const checkedRelPaths = new Set<string>();
        for (const row of blobRows) {
          if (checkedRelPaths.has(row.blob_relpath)) {
            continue;
          }
          checkedRelPaths.add(row.blob_relpath);
          const blobPath = path.resolve(blobsRoot, row.blob_relpath);
          if (!blobPath.startsWith(`${blobsRoot}${path.sep}`)) {
            errors.push(`Unsafe blob path in snapshot: ${row.blob_relpath}`);
            continue;
          }
          if (!fs.existsSync(blobPath)) {
            errors.push(`Missing referenced blob: ${row.blob_relpath}`);
            continue;
          }
          const blobBuf = fs.readFileSync(blobPath);
          const actualBlobSha = createHash("sha256")
            .update(blobBuf)
            .digest("hex");
          if (actualBlobSha !== row.sha256) {
            errors.push(
              `Blob SHA-256 mismatch for "${row.blob_relpath}": expected ${row.sha256}, got ${actualBlobSha}.`,
            );
            continue;
          }
          if (
            Number.isFinite(row.byte_length) &&
            row.byte_length >= 0 &&
            blobBuf.byteLength !== row.byte_length
          ) {
            errors.push(
              `Blob size mismatch for "${row.blob_relpath}": expected ${String(row.byte_length)}, got ${String(blobBuf.byteLength)}.`,
            );
            continue;
          }
          verifiedBlobCount += 1;
          verifiedBlobBytes += blobBuf.byteLength;
        }
      } catch (err) {
        errors.push(
          `Failed to inspect snapshot SQLite DB: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        if (checkDb) {
          try {
            checkDb.close();
          } catch {
            // Ignore close error
          }
        }
      }
    }

    if (manifest) {
      if (verifiedBlobCount !== manifest.blob_count) {
        errors.push(
          `Blob count mismatch: manifest=${String(manifest.blob_count)}, verified=${String(verifiedBlobCount)}.`,
        );
      }
      if (verifiedBlobBytes !== manifest.blob_total_bytes) {
        errors.push(
          `Blob byte total mismatch: manifest=${String(manifest.blob_total_bytes)}, verified=${String(verifiedBlobBytes)}.`,
        );
      }
    }

    const ok = errors.length === 0;
    return Object.freeze({
      ok,
      valid: ok,
      bundle_dir: resolved,
      manifest,
      integrity_check: integrityCheck,
      verified_blob_count: verifiedBlobCount,
      verified_blob_bytes: verifiedBlobBytes,
      errors: Object.freeze(errors),
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.stmtCache.clear();
    this.sessionCache.clear();
    this.sessionLastTouchMs.clear();
    this.sseTickets.clear();
    this.recentPostTimestampsByActor.clear();
    try {
      this.cloudSync.close();
    } catch {
      // Ignore cleanup errors during close
    }
    this.db.close();
  }

  private prepareStmt(sql: string): StatementSync {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  private invalidateSessionCacheForActor(actorId: string): void {
    for (const [token, entry] of this.sessionCache.entries()) {
      if (entry.actorId === actorId) {
        this.sessionCache.delete(token);
        this.sessionLastTouchMs.delete(token);
      }
    }
  }

  private invalidateSseTicketsForActor(actorId: string): void {
    for (const [ticket, entry] of this.sseTickets.entries()) {
      if (entry.actorId === actorId) {
        this.sseTickets.delete(ticket);
      }
    }
  }

  issueSseTicket(actorId: string): {
    readonly ticket: string;
    readonly expires_in_seconds: 60;
    readonly expires_at: string;
  } {
    this.requireActorRowById(actorId);
    const nowMs = Date.now();
    if (this.sseTickets.size >= 500) {
      for (const [k, v] of this.sseTickets.entries()) {
        if (v.expiresAtMs <= nowMs) {
          this.sseTickets.delete(k);
        }
      }
      if (this.sseTickets.size >= 4_000) {
        const oldest = this.sseTickets.keys().next().value;
        if (oldest !== undefined) {
          this.sseTickets.delete(oldest);
        }
      }
    }
    const ticket = `st_${randomBytes(24).toString("base64url")}`;
    const expiresAtMs = nowMs + 60_000;
    this.sseTickets.set(ticket, { actorId, expiresAtMs });
    return Object.freeze({
      ticket,
      expires_in_seconds: 60 as const,
      expires_at: new Date(expiresAtMs).toISOString(),
    });
  }

  consumeSseTicket(rawTicket: string): PublicActorView | null {
    const trimmed = rawTicket.trim();
    if (!trimmed.startsWith("st_")) {
      return null;
    }
    const entry = this.sseTickets.get(trimmed);
    if (!entry) {
      return null;
    }
    // Strictly single-use: delete immediately on first attempt
    this.sseTickets.delete(trimmed);
    if (entry.expiresAtMs <= Date.now()) {
      return null;
    }
    const actorRow = this.getActorRowById(entry.actorId);
    return actorRow ? this.mapActorRow(actorRow) : null;
  }

  isBlockedEitherDirection(actorAId: string, actorBId: string): boolean {
    if (actorAId === actorBId) {
      return false;
    }
    return (
      this.governance.isActorBlockedBy(actorAId, actorBId) ||
      this.governance.isActorBlockedBy(actorBId, actorAId)
    );
  }

  private assertNotBlockedEitherDirection(
    actorAId: string,
    actorBId: string,
  ): void {
    if (this.isBlockedEitherDirection(actorAId, actorBId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "双方存在拉黑屏蔽关系，无法执行此操作",
      );
    }
  }

  filterNonBlockedTargetActorIds(
    senderActorId: string,
    candidateActorIds: readonly string[] | null,
  ): readonly string[] | null {
    if (candidateActorIds === null) {
      return null;
    }
    const filtered = candidateActorIds.filter(
      (targetId) =>
        targetId === senderActorId ||
        !this.isBlockedEitherDirection(senderActorId, targetId),
    );
    return Object.freeze(filtered);
  }

  listBlockedActorsForActor(
    actorId: string,
  ): readonly PlatformBlockedActorView[] {
    this.requireActorRowById(actorId);
    const rows = this.db
      .prepare(
        `SELECT b.blocked_actor_id, b.reason, b.created_at AS blocked_at, a.*
         FROM bc_actor_blocks b
         JOIN platform_actors a ON a.actor_id = b.blocked_actor_id
         WHERE b.blocker_actor_id = ?
         ORDER BY b.created_at DESC, a.handle ASC`,
      )
      .all(actorId) as unknown as (ActorRow & {
      readonly blocked_actor_id: string;
      readonly reason: string;
      readonly blocked_at: string;
    })[];
    return Object.freeze(
      rows.map((r) =>
        Object.freeze({
          blocked_actor_id: r.blocked_actor_id,
          handle: r.handle,
          display_name: r.display_name,
          avatar_emoji: r.avatar_emoji,
          avatar_hue: r.avatar_hue,
          reason: r.reason,
          created_at: r.blocked_at,
          actor: this.mapActorRow(r),
        }),
      ),
    );
  }

  pingDatabase(): boolean {
    if (this.closed) {
      return false;
    }
    try {
      const row = this.db.prepare("SELECT 1 AS ok").get() as
        | { readonly ok?: number }
        | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  getStorageBackendMetadata(): PlatformStorageBackendMetadata {
    let walEnabled: boolean;
    try {
      const row = this.db.prepare("PRAGMA journal_mode").get() as
        | { readonly journal_mode?: string }
        | undefined;
      walEnabled =
        typeof row?.journal_mode === "string" &&
        row.journal_mode.toLowerCase() === "wal";
    } catch {
      walEnabled = false;
    }

    const migrationPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../migrations/003_platform_v09_dual_mode.sql",
    );
    const rlsMigrationReady = fs.existsSync(migrationPath);

    return Object.freeze({
      driver: "sqlite",
      wal_enabled: walEnabled,
      rls_migration_ready: rlsMigrationReady,
    });
  }

  private runInTransaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure when transaction already aborted
      }
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS platform_actors (
        actor_id TEXT PRIMARY KEY,
        handle TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
        avatar_hue INTEGER NOT NULL DEFAULT 210,
        avatar_emoji TEXT NOT NULL DEFAULT '🙂',
        bio TEXT NOT NULL DEFAULT '',
        role_title TEXT NOT NULL DEFAULT '',
        password_hash TEXT,
        is_demo_account INTEGER NOT NULL DEFAULT 0,
        owner_actor_id TEXT REFERENCES platform_actors(actor_id),
        bot_engine TEXT CHECK (bot_engine IS NULL OR bot_engine IN ('local_oar', 'cloud_api', 'builtin')),
        oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR oar_runtime_family IN ('antigravity', 'claude', 'codex')),
        connector_id TEXT,
        cloud_provider_id TEXT,
        cloud_model TEXT,
        system_prompt TEXT NOT NULL DEFAULT '',
        default_permission_profile TEXT CHECK (default_permission_profile IS NULL OR default_permission_profile IN ('read_only_probe', 'managed_workspace')),
        slash_commands_json TEXT NOT NULL DEFAULT '[]',
        online_state TEXT NOT NULL DEFAULT 'online' CHECK (online_state IN ('online', 'offline', 'busy')),
        bot_template_id TEXT DEFAULT NULL,
        bot_ask_questions TEXT NOT NULL DEFAULT '',
        bot_reject_rules TEXT NOT NULL DEFAULT '',
        gatekeeper_enabled INTEGER NOT NULL DEFAULT 0,
        gatekeeper_bot_actor_id TEXT DEFAULT NULL,
        gatekeeper_welcome_tip TEXT NOT NULL DEFAULT '',
        gatekeeper_rules TEXT NOT NULL DEFAULT '',
        villager_spec_json TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_sessions (
        session_token TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        revoked_at TEXT,
        expires_at TEXT DEFAULT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sessions_actor ON platform_sessions(actor_id);

      CREATE TABLE IF NOT EXISTS platform_follows (
        follower_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        followee_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (follower_actor_id, followee_actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_follows_followee ON platform_follows(followee_actor_id);

      CREATE TABLE IF NOT EXISTS im_threads (
        thread_id TEXT PRIMARY KEY,
        thread_kind TEXT NOT NULL CHECK (thread_kind IN ('direct', 'group', 'channel')),
        direct_pair_key TEXT UNIQUE,
        handle TEXT UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        avatar_hue INTEGER NOT NULL DEFAULT 205,
        avatar_emoji TEXT NOT NULL DEFAULT '💬',
        workspace_label TEXT,
        source_project_dir TEXT DEFAULT NULL,
        is_public INTEGER NOT NULL DEFAULT 0,
        is_saved_messages INTEGER NOT NULL DEFAULT 0,
        is_screening_thread INTEGER NOT NULL DEFAULT 0,
        screening_session_id TEXT DEFAULT NULL,
        pinned_message_id TEXT DEFAULT NULL,
        bot_mode TEXT NOT NULL DEFAULT 'smart' CHECK (bot_mode IN ('smart', 'mention_only')),
        collab_mode TEXT NOT NULL DEFAULT 'off' CHECK (collab_mode IN ('off', 'auto_review')),
        reviewer_bot_handle TEXT DEFAULT NULL,
        created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_message_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_im_threads_last_msg ON im_threads(last_message_at DESC);

      CREATE TABLE IF NOT EXISTS im_members (
        thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber', 'bot')),
        pinned INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_im_members_actor ON im_members(actor_id);

      CREATE TABLE IF NOT EXISTS im_messages (
        message_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        sender_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        message_kind TEXT NOT NULL DEFAULT 'text' CHECK (message_kind IN ('text', 'system', 'forward', 'task_event', 'bot_stream')),
        body TEXT NOT NULL,
        reply_to_message_id TEXT REFERENCES im_messages(message_id),
        forwarded_post_id TEXT,
        forwarded_message_id TEXT REFERENCES im_messages(message_id),
        mentions_json TEXT NOT NULL DEFAULT '[]',
        commands_json TEXT NOT NULL DEFAULT '[]',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        task_id TEXT,
        streaming_state TEXT NOT NULL DEFAULT 'final' CHECK (streaming_state IN ('streaming', 'final', 'error')),
        client_message_id TEXT,
        edited_at TEXT DEFAULT NULL,
        retracted_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (thread_id, seq),
        UNIQUE (thread_id, sender_actor_id, client_message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_im_messages_thread_seq ON im_messages(thread_id, seq);

      CREATE TABLE IF NOT EXISTS platform_uploads (
        upload_id TEXT PRIMARY KEY,
        uploader_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        is_image INTEGER NOT NULL DEFAULT 0,
        text_excerpt TEXT DEFAULT NULL,
        data_base64 TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_platform_uploads_thread ON platform_uploads(thread_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_platform_uploads_uploader ON platform_uploads(uploader_actor_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS im_reactions (
        message_id TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        emoji TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (message_id, actor_id, emoji)
      );
      CREATE INDEX IF NOT EXISTS idx_im_reactions_msg ON im_reactions(message_id);

      CREATE TABLE IF NOT EXISTS social_posts (
        post_id TEXT PRIMARY KEY,
        author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        channel_thread_id TEXT REFERENCES im_threads(thread_id),
        post_category TEXT NOT NULL DEFAULT 'general',
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        artifact_json TEXT,
        source_task_id TEXT,
        forward_count INTEGER NOT NULL DEFAULT 0,
        screening_enabled INTEGER NOT NULL DEFAULT 0,
        screening_bot_actor_id TEXT DEFAULT NULL,
        screening_goal TEXT NOT NULL DEFAULT '',
        screening_questions TEXT NOT NULL DEFAULT '',
        screening_reject_rules TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_social_posts_created ON social_posts(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_social_posts_author ON social_posts(author_actor_id);
      CREATE INDEX IF NOT EXISTS idx_social_posts_channel ON social_posts(channel_thread_id);

      CREATE TABLE IF NOT EXISTS social_comments (
        comment_id TEXT PRIMARY KEY,
        post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        parent_comment_id TEXT REFERENCES social_comments(comment_id),
        body TEXT NOT NULL,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_social_comments_post ON social_comments(post_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS social_post_reactions (
        post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        emoji TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (post_id, actor_id, emoji)
      );
      CREATE INDEX IF NOT EXISTS idx_social_post_reactions_post ON social_post_reactions(post_id);

      CREATE TABLE IF NOT EXISTS social_bookmarks (
        post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (post_id, actor_id)
      );
      CREATE INDEX IF NOT EXISTS idx_social_bookmarks_actor ON social_bookmarks(actor_id);

      CREATE TABLE IF NOT EXISTS workspace_tasks (
        task_id TEXT PRIMARY KEY,
        thread_id TEXT REFERENCES im_threads(thread_id),
        message_id TEXT,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'stop_requested', 'delivered', 'accepted', 'failed', 'stopped', 'verification_required')),
        status_label_zh TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        source_project_dir TEXT DEFAULT NULL,
        active_job_id TEXT DEFAULT NULL,
        diff_sha256 TEXT DEFAULT NULL,
        apply_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (apply_status IN ('not_applicable', 'pending_apply', 'applying', 'applied', 'conflict', 'rolled_back')),
        apply_error TEXT DEFAULT NULL,
        applied_paths_json TEXT NOT NULL DEFAULT '[]',
        applied_at TEXT DEFAULT NULL,
        summary TEXT NOT NULL DEFAULT '',
        needs_user_decision INTEGER NOT NULL DEFAULT 0,
        pending_decision_summary TEXT,
        logs_json TEXT NOT NULL DEFAULT '[]',
        previous_artifacts_json TEXT NOT NULL DEFAULT '[]',
        last_annotations_json TEXT NOT NULL DEFAULT '[]',
        deliverable_meta_json TEXT NOT NULL DEFAULT '{}',
        published_post_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_tasks_thread ON workspace_tasks(thread_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS workspace_artifacts (
        artifact_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 1,
        filename TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL,
        unified_diff TEXT,
        summary TEXT NOT NULL DEFAULT '',
        change_kind TEXT DEFAULT NULL,
        base_sha256 TEXT DEFAULT NULL,
        next_sha256 TEXT DEFAULT NULL,
        base_content TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_artifacts_task ON workspace_artifacts(task_id);

      CREATE TABLE IF NOT EXISTS workspace_task_reviews (
        review_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 1,
        delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (delegation_depth = 1),
        reviewer_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        triggered_by TEXT NOT NULL CHECK (triggered_by IN ('auto_handoff', 'manual_handoff', 'dual_mention')),
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'stopped')),
        verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approved', 'changes_requested', 'comment')),
        summary TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        job_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_workspace_task_reviews_task ON workspace_task_reviews(task_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS cloud_llm_providers (
        provider_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        protocol TEXT NOT NULL CHECK (protocol IN ('openai_compatible', 'anthropic_messages')),
        base_url TEXT NOT NULL,
        default_model TEXT NOT NULL,
        api_key TEXT,
        is_builtin_template INTEGER NOT NULL DEFAULT 0,
        created_by_actor_id TEXT REFERENCES platform_actors(actor_id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cloud_llm_provider_actor_configs (
        provider_id TEXT NOT NULL REFERENCES cloud_llm_providers(provider_id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        display_name TEXT,
        protocol TEXT CHECK (protocol IS NULL OR protocol IN ('openai_compatible', 'anthropic_messages')),
        base_url TEXT,
        default_model TEXT,
        api_key TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (provider_id, actor_id)
      );

      CREATE TABLE IF NOT EXISTS runner_bot_jobs (
        job_id TEXT PRIMARY KEY,
        job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes')),
        task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
        thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
        target_comment_post_id TEXT REFERENCES social_posts(post_id) ON DELETE CASCADE,
        parent_comment_id TEXT REFERENCES social_comments(comment_id) ON DELETE SET NULL,
        bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        bot_handle TEXT NOT NULL,
        oar_runtime_family TEXT NOT NULL CHECK (oar_runtime_family IN ('antigravity', 'claude', 'codex')),
        permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        prompt TEXT NOT NULL,
        source_project_dir TEXT,
        target_attempt_id TEXT DEFAULT NULL,
        expected_diff_sha256 TEXT DEFAULT NULL,
        patch_manifest_json TEXT DEFAULT NULL,
        input_files_json TEXT NOT NULL DEFAULT '[]',
        delegation_depth INTEGER NOT NULL DEFAULT 0,
        review_id TEXT DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
        claimed_by_device_id TEXT,
        owner_actor_id TEXT DEFAULT NULL,
        target_device_id TEXT DEFAULT NULL,
        lease_epoch INTEGER NOT NULL DEFAULT 0,
        lease_expires_at TEXT DEFAULT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runner_bot_jobs_status ON runner_bot_jobs(status, created_at ASC);

      CREATE TABLE IF NOT EXISTS platform_task_scoped_grants (
        grant_id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
        task_id TEXT,
        thread_id TEXT,
        device_id TEXT NOT NULL,
        permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
        allowed_upload_ids_json TEXT NOT NULL DEFAULT '[]',
        token_sha256 TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        revoked_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_platform_task_scoped_grants_job ON platform_task_scoped_grants(job_id);
      CREATE INDEX IF NOT EXISTS idx_platform_task_scoped_grants_hash ON platform_task_scoped_grants(token_sha256);

      CREATE TABLE IF NOT EXISTS screening_sessions (
        session_id TEXT PRIMARY KEY,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('post', 'profile')),
        source_post_id TEXT REFERENCES social_posts(post_id) ON DELETE SET NULL,
        host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        applicant_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        assistant_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        criteria_summary TEXT NOT NULL DEFAULT '',
        reject_rules TEXT NOT NULL DEFAULT '',
        questions_to_ask TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting', 'matched', 'borderline', 'mismatched', 'handed_off', 'declined')),
        status_label_zh TEXT NOT NULL DEFAULT 'AI 正在了解情况',
        match_score INTEGER DEFAULT NULL,
        applicant_summary TEXT NOT NULL DEFAULT '',
        reason_summary TEXT NOT NULL DEFAULT '',
        qa_highlights_json TEXT NOT NULL DEFAULT '[]',
        handed_off_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_screening_sessions_host ON screening_sessions(host_actor_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_screening_sessions_applicant ON screening_sessions(applicant_actor_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_screening_sessions_post ON screening_sessions(source_post_id, applicant_actor_id);
      CREATE INDEX IF NOT EXISTS idx_screening_sessions_thread ON screening_sessions(thread_id);

      CREATE TABLE IF NOT EXISTS platform_onboarding_progress (
        actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        guide_thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE SET NULL,
        step1_demo_done INTEGER NOT NULL DEFAULT 0,
        step2_bot_adopted INTEGER NOT NULL DEFAULT 0,
        step3_post_published INTEGER NOT NULL DEFAULT 0,
        adopted_bot_handle TEXT DEFAULT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_camp_harvests (
        harvest_id TEXT PRIMARY KEY,
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
        harvest_kind TEXT NOT NULL CHECK (harvest_kind IN ('matched_candidate', 'screened_guard', 'task_artifact', 'collab_review', 'camp_patrol')),
        badge_emoji TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        reward_leaves INTEGER NOT NULL DEFAULT 10,
        source_screening_session_id TEXT DEFAULT NULL,
        source_task_id TEXT DEFAULT NULL,
        source_thread_id TEXT DEFAULT NULL,
        collected_at TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_camp_harvests_owner ON platform_camp_harvests(owner_actor_id, collected_at, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_camp_harvests_screening ON platform_camp_harvests(source_screening_session_id, harvest_kind);
      CREATE INDEX IF NOT EXISTS idx_camp_harvests_task ON platform_camp_harvests(source_task_id, harvest_kind);

      CREATE TABLE IF NOT EXISTS platform_camp_prosperity (
        actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        leaves_points INTEGER NOT NULL DEFAULT 0,
        harvested_count INTEGER NOT NULL DEFAULT 0,
        last_briefing_date_key TEXT DEFAULT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_bot_memories (
        memory_id TEXT PRIMARY KEY,
        bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        rule_kind TEXT NOT NULL CHECK (rule_kind IN ('must_ask', 'pitfall_avoid', 'faq_answer', 'praise_pattern')),
        rule_text TEXT NOT NULL,
        source_session_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bot_memories_bot ON platform_bot_memories(bot_actor_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bot_memories_owner ON platform_bot_memories(owner_actor_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS platform_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_camp_escalations (
        escalation_id TEXT PRIMARY KEY,
        owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        visitor_name TEXT NOT NULL,
        question_text TEXT NOT NULL,
        options_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'resolved')),
        chosen_answer TEXT DEFAULT NULL,
        source_thread_id TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT DEFAULT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_camp_escalations_owner ON platform_camp_escalations(owner_actor_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_camp_escalations_bot ON platform_camp_escalations(bot_actor_id, status, created_at DESC);
    `);

    const ensureColumns = (
      tableName: string,
      additions: readonly { readonly name: string; readonly definition: string }[],
    ): void => {
      const existingCols = this.db
        .prepare(`PRAGMA table_info(${tableName})`)
        .all() as { readonly name: string }[];
      const names = new Set(existingCols.map((c) => c.name));
      for (const col of additions) {
        if (!names.has(col.name)) {
          this.db.exec(
            `ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.definition};`,
          );
        }
      }
    };

    // Lossless idempotent column upgrades across v0.8 -> v0.9 -> v1.0 -> v1.1 SQLite DBs
    ensureColumns("platform_actors", [
      { name: "cloud_model", definition: "TEXT" },
      { name: "bot_template_id", definition: "TEXT DEFAULT NULL" },
      { name: "bot_ask_questions", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "bot_reject_rules", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "gatekeeper_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "gatekeeper_bot_actor_id", definition: "TEXT DEFAULT NULL" },
      { name: "gatekeeper_welcome_tip", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "gatekeeper_rules", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "villager_spec_json", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("social_posts", [
      { name: "post_category", definition: "TEXT NOT NULL DEFAULT 'general'" },
      { name: "screening_enabled", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "screening_bot_actor_id", definition: "TEXT DEFAULT NULL" },
      { name: "screening_goal", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "screening_questions", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "screening_reject_rules", definition: "TEXT NOT NULL DEFAULT ''" },
      { name: "sanitized_template_id", definition: "TEXT DEFAULT NULL" },
      { name: "edited_at", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("im_threads", [
      { name: "bot_mode", definition: "TEXT NOT NULL DEFAULT 'smart'" },
      { name: "source_project_dir", definition: "TEXT DEFAULT NULL" },
      { name: "collab_mode", definition: "TEXT NOT NULL DEFAULT 'off'" },
      { name: "reviewer_bot_handle", definition: "TEXT DEFAULT NULL" },
      { name: "is_saved_messages", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "is_screening_thread", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "screening_session_id", definition: "TEXT DEFAULT NULL" },
      { name: "pinned_message_id", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("im_messages", [
      { name: "edited_at", definition: "TEXT DEFAULT NULL" },
      { name: "retracted_at", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("workspace_tasks", [
      { name: "revision", definition: "INTEGER NOT NULL DEFAULT 1" },
      { name: "source_project_dir", definition: "TEXT DEFAULT NULL" },
      { name: "active_job_id", definition: "TEXT DEFAULT NULL" },
      { name: "diff_sha256", definition: "TEXT DEFAULT NULL" },
      { name: "apply_status", definition: "TEXT NOT NULL DEFAULT 'not_applicable'" },
      { name: "apply_error", definition: "TEXT DEFAULT NULL" },
      { name: "applied_paths_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
      { name: "applied_at", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("workspace_artifacts", [
      { name: "revision", definition: "INTEGER NOT NULL DEFAULT 1" },
      { name: "change_kind", definition: "TEXT DEFAULT NULL" },
      { name: "base_sha256", definition: "TEXT DEFAULT NULL" },
      { name: "next_sha256", definition: "TEXT DEFAULT NULL" },
      { name: "base_content", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("runner_bot_jobs", [
      { name: "job_kind", definition: "TEXT NOT NULL DEFAULT 'execute'" },
      { name: "target_attempt_id", definition: "TEXT DEFAULT NULL" },
      { name: "expected_diff_sha256", definition: "TEXT DEFAULT NULL" },
      { name: "patch_manifest_json", definition: "TEXT DEFAULT NULL" },
      { name: "input_files_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
      { name: "delegation_depth", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "review_id", definition: "TEXT DEFAULT NULL" },
      { name: "lease_epoch", definition: "INTEGER NOT NULL DEFAULT 0" },
      { name: "lease_expires_at", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("platform_camp_prosperity", [
      { name: "last_briefing_date_key", definition: "TEXT DEFAULT NULL" },
    ]);

    // Losslessly relax pre-v0.9 / pre-BC06 CHECK constraints on `workspace_tasks.status`
    // (adds 'stopped', 'stop_requested', 'verification_required')
    const wtSchema = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workspace_tasks'",
      )
      .get() as { readonly sql?: string } | undefined;
    if (
      wtSchema?.sql &&
      /CHECK\s*\([^)]*status\s+IN\s*\(/i.test(wtSchema.sql) &&
      (!wtSchema.sql.includes("'stopped'") ||
        !wtSchema.sql.includes("'stop_requested'") ||
        !wtSchema.sql.includes("'verification_required'"))
    ) {
      this.db.exec("PRAGMA foreign_keys = OFF;");
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        this.db.exec(`
          CREATE TABLE workspace_tasks__v09_mig (
            task_id TEXT PRIMARY KEY,
            thread_id TEXT REFERENCES im_threads(thread_id),
            message_id TEXT,
            title TEXT NOT NULL,
            goal TEXT NOT NULL,
            requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
            assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
            permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
            status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'stop_requested', 'delivered', 'accepted', 'failed', 'stopped', 'verification_required')),
            status_label_zh TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1,
            source_project_dir TEXT DEFAULT NULL,
            active_job_id TEXT DEFAULT NULL,
            diff_sha256 TEXT DEFAULT NULL,
            apply_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (apply_status IN ('not_applicable', 'pending_apply', 'applying', 'applied', 'conflict', 'rolled_back')),
            apply_error TEXT DEFAULT NULL,
            applied_paths_json TEXT NOT NULL DEFAULT '[]',
            applied_at TEXT DEFAULT NULL,
            summary TEXT NOT NULL DEFAULT '',
            needs_user_decision INTEGER NOT NULL DEFAULT 0,
            pending_decision_summary TEXT,
            logs_json TEXT NOT NULL DEFAULT '[]',
            published_post_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO workspace_tasks__v09_mig (
            task_id, thread_id, message_id, title, goal,
            requested_by_actor_id, assigned_bot_actor_id, permission_profile,
            status, status_label_zh, revision, source_project_dir, active_job_id,
            diff_sha256, apply_status, apply_error, applied_paths_json, applied_at,
            summary, needs_user_decision, pending_decision_summary, logs_json,
            published_post_id, created_at, updated_at
          )
          SELECT
            task_id, thread_id, message_id, title, goal,
            requested_by_actor_id, assigned_bot_actor_id, permission_profile,
            status, status_label_zh, revision, source_project_dir, active_job_id,
            diff_sha256, apply_status, apply_error, applied_paths_json, applied_at,
            summary, needs_user_decision, pending_decision_summary, logs_json,
            published_post_id, created_at, updated_at
          FROM workspace_tasks;
          DROP TABLE workspace_tasks;
          ALTER TABLE workspace_tasks__v09_mig RENAME TO workspace_tasks;
          CREATE INDEX IF NOT EXISTS idx_workspace_tasks_thread ON workspace_tasks(thread_id, updated_at DESC);
        `);
        this.db.exec("COMMIT;");
      } catch (error) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure
        }
        throw error;
      } finally {
        this.db.exec("PRAGMA foreign_keys = ON;");
      }
    }

    // Losslessly relax pre-v0.9 CHECK constraints on `runner_bot_jobs.status` (adds 'stop_requested' & 'stopped')
    const rjSchema = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runner_bot_jobs'",
      )
      .get() as { readonly sql?: string } | undefined;
    if (
      rjSchema?.sql &&
      /CHECK\s*\([^)]*status\s+IN\s*\(/i.test(rjSchema.sql) &&
      (!rjSchema.sql.includes("'stop_requested'") || !rjSchema.sql.includes("'stopped'"))
    ) {
      this.db.exec("PRAGMA foreign_keys = OFF;");
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        this.db.exec(`
          CREATE TABLE runner_bot_jobs__v09_mig (
            job_id TEXT PRIMARY KEY,
            job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes')),
            task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
            thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
            bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
            target_comment_post_id TEXT REFERENCES social_posts(post_id) ON DELETE CASCADE,
            parent_comment_id TEXT REFERENCES social_comments(comment_id) ON DELETE SET NULL,
            bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
            bot_handle TEXT NOT NULL,
            oar_runtime_family TEXT NOT NULL CHECK (oar_runtime_family IN ('antigravity', 'claude', 'codex')),
            permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
            prompt TEXT NOT NULL,
            source_project_dir TEXT,
            target_attempt_id TEXT DEFAULT NULL,
            expected_diff_sha256 TEXT DEFAULT NULL,
            patch_manifest_json TEXT DEFAULT NULL,
            input_files_json TEXT NOT NULL DEFAULT '[]',
            delegation_depth INTEGER NOT NULL DEFAULT 0,
            review_id TEXT DEFAULT NULL,
            status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
            claimed_by_device_id TEXT,
            lease_epoch INTEGER NOT NULL DEFAULT 0,
            lease_expires_at TEXT DEFAULT NULL,
            error_message TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO runner_bot_jobs__v09_mig (
            job_id, job_kind, task_id, thread_id, bot_message_id,
            target_comment_post_id, parent_comment_id, bot_actor_id, bot_handle,
            oar_runtime_family, permission_profile, prompt, source_project_dir,
            target_attempt_id, expected_diff_sha256, patch_manifest_json,
            input_files_json, delegation_depth, review_id,
            status, claimed_by_device_id, lease_epoch, lease_expires_at, error_message, created_at, updated_at
          )
          SELECT
            job_id, job_kind, task_id, thread_id, bot_message_id,
            target_comment_post_id, parent_comment_id, bot_actor_id, bot_handle,
            oar_runtime_family, permission_profile, prompt, source_project_dir,
            target_attempt_id, expected_diff_sha256, patch_manifest_json,
            input_files_json, delegation_depth, review_id,
            status, claimed_by_device_id, COALESCE(lease_epoch, 0), lease_expires_at, error_message, created_at, updated_at
          FROM runner_bot_jobs;
          DROP TABLE runner_bot_jobs;
          ALTER TABLE runner_bot_jobs__v09_mig RENAME TO runner_bot_jobs;
          CREATE INDEX IF NOT EXISTS idx_runner_bot_jobs_status ON runner_bot_jobs(status, created_at ASC);
        `);
        this.db.exec("COMMIT;");
      } catch (error) {
        try {
          this.db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure
        }
        throw error;
      } finally {
        this.db.exec("PRAGMA foreign_keys = ON;");
      }
    }

    ensureColumns("platform_uploads", [
      { name: "storage_mode", definition: "TEXT NOT NULL DEFAULT 'inline_base64'" },
      { name: "blob_relpath", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("platform_sessions", [
      { name: "expires_at", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureColumns("workspace_tasks", [
      { name: "previous_artifacts_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
      { name: "last_annotations_json", definition: "TEXT NOT NULL DEFAULT '[]'" },
      { name: "deliverable_meta_json", definition: "TEXT NOT NULL DEFAULT '{}'" },
    ]);
    ensureColumns("runner_bot_jobs", [
      { name: "owner_actor_id", definition: "TEXT DEFAULT NULL" },
      { name: "target_device_id", definition: "TEXT DEFAULT NULL" },
    ]);
    ensureGoldenPathsSchema(this.db);
    ensureColumns("platform_bot_schedules", [
      { name: "cron_expr", definition: "TEXT DEFAULT NULL" },
      { name: "interval_minutes", definition: "INTEGER DEFAULT NULL" },
      { name: "next_run_at", definition: "TEXT DEFAULT NULL" },
    ]);

    // 10k-50k single-node composite indexes covering hot EXPLAIN QUERY PLAN paths
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_actors_owner_kind_created ON platform_actors(owner_actor_id, kind, created_at);
      CREATE INDEX IF NOT EXISTS idx_tasks_requester_updated ON workspace_tasks(requested_by_actor_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_tasks_thread_decision ON workspace_tasks(thread_id, needs_user_decision);
      CREATE INDEX IF NOT EXISTS idx_im_messages_task_seq ON im_messages(task_id, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_im_threads_kind_public ON im_threads(thread_kind, is_public);
      CREATE INDEX IF NOT EXISTS idx_screening_kind_post_status ON screening_sessions(source_kind, source_post_id, status);
      CREATE INDEX IF NOT EXISTS idx_social_posts_author_created ON social_posts(author_actor_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_social_posts_channel_created ON social_posts(channel_thread_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runner_jobs_task_status ON runner_bot_jobs(task_id, status);
      CREATE INDEX IF NOT EXISTS idx_runner_jobs_owner_status ON runner_bot_jobs(owner_actor_id, status);
      CREATE INDEX IF NOT EXISTS idx_runner_jobs_msg_status ON runner_bot_jobs(bot_message_id, status);
      CREATE INDEX IF NOT EXISTS idx_platform_uploads_sha256 ON platform_uploads(sha256);
      CREATE INDEX IF NOT EXISTS idx_bot_schedules_due ON platform_bot_schedules(status, next_run_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS im_messages_fts USING fts5(
        message_id UNINDEXED,
        thread_id,
        body_tok,
        attachment_tok,
        tokenize = "unicode61 tokenchars '_-'"
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS social_comments_fts USING fts5(
        comment_id UNINDEXED,
        post_id UNINDEXED,
        body_tok,
        tokenize = "unicode61 tokenchars '_-'"
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS actors_fts USING fts5(
        actor_id UNINDEXED,
        handle_tok,
        display_name_tok,
        role_title_tok,
        bio_tok,
        tokenize = "unicode61 tokenchars '_-'"
      );

      -- Drop raw untokenized insert/update triggers so syncMessageFtsIndex / syncCommentFtsIndex
      -- do not incur double FTS write amplification on every message/comment write.
      DROP TRIGGER IF EXISTS trg_im_messages_fts_ai;
      DROP TRIGGER IF EXISTS trg_im_messages_fts_au_body;
      DROP TRIGGER IF EXISTS trg_social_comments_fts_ai;

      CREATE TRIGGER IF NOT EXISTS trg_im_messages_fts_au_retract
      AFTER UPDATE OF retracted_at ON im_messages
      WHEN NEW.retracted_at IS NOT NULL
      BEGIN
        DELETE FROM im_messages_fts WHERE message_id = OLD.message_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_im_messages_fts_ad
      AFTER DELETE ON im_messages
      BEGIN
        DELETE FROM im_messages_fts WHERE message_id = OLD.message_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_social_comments_fts_ad
      AFTER DELETE ON social_comments
      BEGIN
        DELETE FROM social_comments_fts WHERE comment_id = OLD.comment_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_actors_fts_ad
      AFTER DELETE ON platform_actors
      BEGIN
        DELETE FROM actors_fts WHERE actor_id = OLD.actor_id;
      END;
    `);

    // Migrate shared system bots owned by `act_alice` in upgraded workspaces so they stay unowned (`owner_actor_id = NULL`)
    this.db.exec(`
      UPDATE platform_actors
      SET owner_actor_id = NULL
      WHERE kind = 'bot'
        AND handle IN ('doc_helper', 'data_helper', 'screening_helper', 'guide', 'agy_architect', 'agy_reviewer', 'claude_reviewer')
        AND owner_actor_id = 'act_alice';
    `);
    this.stmtCache.clear();
    const unigramMigrated = this.db
      .prepare(
        "SELECT meta_value FROM platform_meta WHERE meta_key = 'fts_unigram_v14_migrated'",
      )
      .get() as { readonly meta_value: string } | undefined;
    if (unigramMigrated?.meta_value !== "1") {
      const hasExistingRows =
        this.db.prepare("SELECT 1 FROM im_messages LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM social_posts LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM social_comments LIMIT 1").get() !==
          undefined ||
        this.db.prepare("SELECT 1 FROM platform_actors LIMIT 1").get() !==
          undefined;
      if (!hasExistingRows) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO platform_meta (meta_key, meta_value, updated_at)
             VALUES ('fts_unigram_v14_migrated', '1', ?)`,
          )
          .run(new Date().toISOString());
        this.needsFtsUnigramV14Migration = false;
      } else {
        this.needsFtsUnigramV14Migration = true;
      }
    } else {
      this.needsFtsUnigramV14Migration = false;
    }

    if (!this.needsFtsUnigramV14Migration) {
      this.backfillFtsIndexesIfEmpty();
    }
  }

  private tokenizeForIndexedFts(text: string): string {
    if (!text || text.trim().length === 0) {
      return "";
    }
    const base = tokenizeForFts5(text);
    const normalized = text.normalize("NFKC").toLowerCase();
    const rawIdents = normalized.match(/[a-z0-9]+(?:[_-][a-z0-9]+)+/g);
    if (!rawIdents || rawIdents.length === 0) {
      return base;
    }
    const extra = Array.from(new Set(rawIdents)).join(" ");
    return base.length > 0 ? `${base} ${extra}` : extra;
  }

  private buildMessageAttachmentSearchText(
    attachmentsJson: string,
    uploadExcerptMap?: ReadonlyMap<
      string,
      { readonly filename: string; readonly text_excerpt: string | null }
    >,
  ): string {
    if (!attachmentsJson || attachmentsJson === "[]") {
      return "";
    }
    const atts = safeJsonParse<PlatformMessageAttachment[]>(attachmentsJson, []);
    if (atts.length === 0) {
      return "";
    }
    const parts: string[] = [];
    for (const att of atts) {
      if (att.title) parts.push(att.title);
      if (att.filename) parts.push(att.filename);
      if (att.content) parts.push(att.content);
      if (att.bot_handle) parts.push(att.bot_handle);
      if (att.bot_display_name) parts.push(att.bot_display_name);
      if (att.bot_role_title) parts.push(att.bot_role_title);
      if (att.upload_id) {
        const up = uploadExcerptMap
          ? uploadExcerptMap.get(att.upload_id)
          : (this.prepareStmt(
              "SELECT filename, text_excerpt FROM platform_uploads WHERE upload_id = ?",
            ).get(att.upload_id) as
              | { readonly filename: string; readonly text_excerpt: string | null }
              | undefined);
        if (up) {
          if (up.filename) parts.push(up.filename);
          if (up.text_excerpt) parts.push(up.text_excerpt);
        }
      }
    }
    return parts.join(" ");
  }

  private syncMessageFtsIndex(params: {
    readonly messageId: string;
    readonly threadId: string;
    readonly body: string;
    readonly attachmentsJson: string;
    readonly retractedAt?: string | null;
    readonly streamingState?: PlatformStreamingState;
  }): void {
    this.prepareStmt("DELETE FROM im_messages_fts WHERE message_id = ?").run(
      params.messageId,
    );
    if (params.retractedAt || params.streamingState === "streaming") {
      return;
    }
    const bodyTok = this.tokenizeForIndexedFts(params.body);
    const attachmentText = this.buildMessageAttachmentSearchText(
      params.attachmentsJson,
    );
    const attachmentTok = this.tokenizeForIndexedFts(attachmentText);
    this.prepareStmt(
      `INSERT INTO im_messages_fts (message_id, thread_id, body_tok, attachment_tok)
       VALUES (?, ?, ?, ?)`,
    ).run(params.messageId, params.threadId, bodyTok, attachmentTok);
  }

  private deleteMessageFtsIndex(messageId: string): void {
    this.prepareStmt("DELETE FROM im_messages_fts WHERE message_id = ?").run(
      messageId,
    );
  }

  private syncCommentFtsIndex(params: {
    readonly commentId: string;
    readonly postId: string;
    readonly body: string;
  }): void {
    this.prepareStmt("DELETE FROM social_comments_fts WHERE comment_id = ?").run(
      params.commentId,
    );
    this.prepareStmt(
      `INSERT INTO social_comments_fts (comment_id, post_id, body_tok)
       VALUES (?, ?, ?)`,
    ).run(params.commentId, params.postId, this.tokenizeForIndexedFts(params.body));
  }

  private syncActorFtsIndex(params: {
    readonly actorId: string;
    readonly handle: string;
    readonly displayName: string;
    readonly roleTitle: string;
    readonly bio: string;
  }): void {
    this.prepareStmt("DELETE FROM actors_fts WHERE actor_id = ?").run(
      params.actorId,
    );
    this.prepareStmt(
      `INSERT INTO actors_fts (actor_id, handle_tok, display_name_tok, role_title_tok, bio_tok)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      params.actorId,
      this.tokenizeForIndexedFts(params.handle),
      this.tokenizeForIndexedFts(params.displayName),
      this.tokenizeForIndexedFts(params.roleTitle),
      this.tokenizeForIndexedFts(params.bio),
    );
  }

  private syncActorFtsIndexById(actorId: string): void {
    const row = this.prepareStmt(
      `SELECT actor_id, handle, display_name, role_title, bio
       FROM platform_actors
       WHERE actor_id = ?`,
    ).get(actorId) as
      | {
          readonly actor_id: string;
          readonly handle: string;
          readonly display_name: string;
          readonly role_title: string;
          readonly bio: string;
        }
      | undefined;
    if (!row) {
      this.prepareStmt("DELETE FROM actors_fts WHERE actor_id = ?").run(actorId);
      return;
    }
    this.syncActorFtsIndex({
      actorId: row.actor_id,
      handle: row.handle,
      displayName: row.display_name,
      roleTitle: row.role_title,
      bio: row.bio,
    });
  }

  private syncMissingActorsFts(): void {
    const actorCountRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM platform_actors")
      .get() as { readonly cnt: number };
    const ftsCountRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM actors_fts")
      .get() as { readonly cnt: number };
    if (actorCountRow.cnt === 0) {
      return;
    }
    if (ftsCountRow.cnt === actorCountRow.cnt && ftsCountRow.cnt > 0) {
      return;
    }
    const existingIds = new Set<string>(
      (
        this.db.prepare("SELECT actor_id FROM actors_fts").all() as {
          readonly actor_id: string;
        }[]
      ).map((r) => r.actor_id),
    );
    const allActors = this.db
      .prepare(
        "SELECT actor_id, handle, display_name, role_title, bio FROM platform_actors",
      )
      .all() as {
      readonly actor_id: string;
      readonly handle: string;
      readonly display_name: string;
      readonly role_title: string;
      readonly bio: string;
    }[];
    const missing = allActors.filter((a) => !existingIds.has(a.actor_id));
    if (missing.length === 0) {
      return;
    }
    this.runInTransaction(() => {
      const insertStmt = this.db.prepare(
        `INSERT INTO actors_fts (actor_id, handle_tok, display_name_tok, role_title_tok, bio_tok)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const a of missing) {
        insertStmt.run(
          a.actor_id,
          this.tokenizeForIndexedFts(a.handle),
          this.tokenizeForIndexedFts(a.display_name),
          this.tokenizeForIndexedFts(a.role_title),
          this.tokenizeForIndexedFts(a.bio),
        );
      }
    });
  }

  private syncMissingFtsAfterCloudSync(actorId: string): void {
    // Re-sync this actor & any custom bots owned by this actor into actors_fts
    const actorRows = this.db
      .prepare(
        `SELECT actor_id, handle, display_name, role_title, bio
         FROM platform_actors
         WHERE actor_id = ? OR owner_actor_id = ?`,
      )
      .all(actorId, actorId) as {
      readonly actor_id: string;
      readonly handle: string;
      readonly display_name: string;
      readonly role_title: string;
      readonly bio: string;
    }[];
    for (const a of actorRows) {
      this.syncActorFtsIndex({
        actorId: a.actor_id,
        handle: a.handle,
        displayName: a.display_name,
        roleTitle: a.role_title,
        bio: a.bio,
      });
    }

    // Re-sync saved messages thread into im_messages_fts (cloud-sync inserts saved notes directly)
    const savedThread = this.db
      .prepare(
        `SELECT t.thread_id
         FROM im_threads t
         JOIN im_members m ON m.thread_id = t.thread_id
         WHERE t.is_saved_messages = 1 AND m.actor_id = ?
         LIMIT 1`,
      )
      .get(actorId) as { readonly thread_id: string } | undefined;
    if (savedThread) {
      const msgs = this.db
        .prepare(
          `SELECT message_id, thread_id, body, attachments_json, retracted_at, streaming_state
           FROM im_messages
           WHERE thread_id = ?`,
        )
        .all(savedThread.thread_id) as {
        readonly message_id: string;
        readonly thread_id: string;
        readonly body: string;
        readonly attachments_json: string;
        readonly retracted_at: string | null;
        readonly streaming_state: PlatformStreamingState;
      }[];
      for (const m of msgs) {
        this.syncMessageFtsIndex({
          messageId: m.message_id,
          threadId: m.thread_id,
          body: m.body,
          attachmentsJson: m.attachments_json,
          retractedAt: m.retracted_at,
          streamingState: m.streaming_state,
        });
      }
    }
  }

  private backfillFtsIndexesIfEmpty(): void {
    const ftsMsgAny = this.db
      .prepare("SELECT 1 FROM im_messages_fts LIMIT 1")
      .get();
    if (!ftsMsgAny) {
      const msgAny = this.db
        .prepare("SELECT 1 FROM im_messages WHERE retracted_at IS NULL LIMIT 1")
        .get();
      if (msgAny) {
        const uploadRows = this.db
          .prepare(
            "SELECT upload_id, filename, text_excerpt FROM platform_uploads WHERE text_excerpt IS NOT NULL OR filename != ''",
          )
          .all() as {
          readonly upload_id: string;
          readonly filename: string;
          readonly text_excerpt: string | null;
        }[];
        const uploadMap = new Map<
          string,
          { readonly filename: string; readonly text_excerpt: string | null }
        >();
        for (const u of uploadRows) {
          uploadMap.set(u.upload_id, u);
        }
        const rows = this.db
          .prepare(
            `SELECT message_id, thread_id, body, attachments_json
             FROM im_messages
             WHERE retracted_at IS NULL AND streaming_state != 'streaming'`,
          )
          .all() as {
          readonly message_id: string;
          readonly thread_id: string;
          readonly body: string;
          readonly attachments_json: string;
        }[];
        if (rows.length > 0) {
          this.runInTransaction(() => {
            const insertStmt = this.db.prepare(
              `INSERT INTO im_messages_fts (message_id, thread_id, body_tok, attachment_tok)
               VALUES (?, ?, ?, ?)`,
            );
            for (const r of rows) {
              const bodyTok = this.tokenizeForIndexedFts(r.body);
              const attText = this.buildMessageAttachmentSearchText(
                r.attachments_json,
                uploadMap,
              );
              const attTok = this.tokenizeForIndexedFts(attText);
              insertStmt.run(r.message_id, r.thread_id, bodyTok, attTok);
            }
          });
        }
      }
    }

    const ftsCommentAny = this.db
      .prepare("SELECT 1 FROM social_comments_fts LIMIT 1")
      .get();
    if (!ftsCommentAny) {
      const commentAny = this.db
        .prepare("SELECT 1 FROM social_comments LIMIT 1")
        .get();
      if (commentAny) {
        const rows = this.db
          .prepare("SELECT comment_id, post_id, body FROM social_comments")
          .all() as {
          readonly comment_id: string;
          readonly post_id: string;
          readonly body: string;
        }[];
        if (rows.length > 0) {
          this.runInTransaction(() => {
            const insertStmt = this.db.prepare(
              `INSERT INTO social_comments_fts (comment_id, post_id, body_tok)
               VALUES (?, ?, ?)`,
            );
            for (const r of rows) {
              insertStmt.run(
                r.comment_id,
                r.post_id,
                this.tokenizeForIndexedFts(r.body),
              );
            }
          });
        }
      }
    }
  }

  private migrateFtsUnigramV14IfNeeded(): void {
    if (!this.needsFtsUnigramV14Migration) {
      const migrated = this.db
        .prepare(
          "SELECT meta_value FROM platform_meta WHERE meta_key = 'fts_unigram_v14_migrated'",
        )
        .get() as { readonly meta_value: string } | undefined;
      if (migrated?.meta_value === "1") {
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const uploadRows = this.db
      .prepare(
        "SELECT upload_id, filename, text_excerpt FROM platform_uploads WHERE text_excerpt IS NOT NULL OR filename != ''",
      )
      .all() as {
      readonly upload_id: string;
      readonly filename: string;
      readonly text_excerpt: string | null;
    }[];
    const uploadMap = new Map<
      string,
      { readonly filename: string; readonly text_excerpt: string | null }
    >();
    for (const u of uploadRows) {
      uploadMap.set(u.upload_id, u);
    }

    const hasDistPostsFts =
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dist_posts_fts'",
        )
        .get() !== undefined;

    this.runInTransaction(() => {
      // 1. Rebuild im_messages_fts with CJK unigrams + bigrams
      this.db.exec("DELETE FROM im_messages_fts;");
      const msgRows = this.db
        .prepare(
          `SELECT message_id, thread_id, body, attachments_json
           FROM im_messages
           WHERE retracted_at IS NULL AND streaming_state != 'streaming'`,
        )
        .all() as {
        readonly message_id: string;
        readonly thread_id: string;
        readonly body: string;
        readonly attachments_json: string;
      }[];
      if (msgRows.length > 0) {
        const insertMsgFts = this.db.prepare(
          `INSERT INTO im_messages_fts (message_id, thread_id, body_tok, attachment_tok)
           VALUES (?, ?, ?, ?)`,
        );
        for (const r of msgRows) {
          const bodyTok = this.tokenizeForIndexedFts(r.body);
          const attTok =
            r.attachments_json && r.attachments_json !== "[]"
              ? this.tokenizeForIndexedFts(
                  this.buildMessageAttachmentSearchText(
                    r.attachments_json,
                    uploadMap,
                  ),
                )
              : "";
          insertMsgFts.run(r.message_id, r.thread_id, bodyTok, attTok);
        }
      }

      // 2. Rebuild social_comments_fts with CJK unigrams + bigrams
      this.db.exec("DELETE FROM social_comments_fts;");
      const commentRows = this.db
        .prepare("SELECT comment_id, post_id, body FROM social_comments")
        .all() as {
        readonly comment_id: string;
        readonly post_id: string;
        readonly body: string;
      }[];
      if (commentRows.length > 0) {
        const insertCommentFts = this.db.prepare(
          `INSERT INTO social_comments_fts (comment_id, post_id, body_tok)
           VALUES (?, ?, ?)`,
        );
        for (const r of commentRows) {
          insertCommentFts.run(
            r.comment_id,
            r.post_id,
            this.tokenizeForIndexedFts(r.body),
          );
        }
      }

      // 3. Rebuild actors_fts with CJK unigrams + bigrams
      this.db.exec("DELETE FROM actors_fts;");
      const actorRows = this.db
        .prepare(
          "SELECT actor_id, handle, display_name, role_title, bio FROM platform_actors",
        )
        .all() as {
        readonly actor_id: string;
        readonly handle: string;
        readonly display_name: string;
        readonly role_title: string;
        readonly bio: string;
      }[];
      if (actorRows.length > 0) {
        const insertActorFts = this.db.prepare(
          `INSERT INTO actors_fts (actor_id, handle_tok, display_name_tok, role_title_tok, bio_tok)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const a of actorRows) {
          insertActorFts.run(
            a.actor_id,
            this.tokenizeForIndexedFts(a.handle),
            this.tokenizeForIndexedFts(a.display_name),
            this.tokenizeForIndexedFts(a.role_title),
            this.tokenizeForIndexedFts(a.bio),
          );
        }
      }

      // 4. Rebuild dist_posts_fts with CJK unigrams + bigrams
      if (hasDistPostsFts) {
        this.db.exec("DELETE FROM dist_posts_fts;");
        const postRows = this.db
          .prepare(
            `SELECT p.post_id, p.title, p.body, p.tags_json, p.artifact_json,
                    a.handle AS author_handle, a.display_name AS author_display_name,
                    e.keywords_json, e.geo_city, e.geo_district,
                    c.title AS circle_title, c.slug AS circle_slug
             FROM social_posts p
             LEFT JOIN platform_actors a ON a.actor_id = p.author_actor_id
             LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
             LEFT JOIN dist_circles c ON c.circle_id = e.primary_circle_id`,
          )
          .all() as {
          readonly post_id: string;
          readonly title: string;
          readonly body: string;
          readonly tags_json: string;
          readonly artifact_json: string | null;
          readonly author_handle: string | null;
          readonly author_display_name: string | null;
          readonly keywords_json: string | null;
          readonly geo_city: string | null;
          readonly geo_district: string | null;
          readonly circle_title: string | null;
          readonly circle_slug: string | null;
        }[];
        if (postRows.length > 0) {
          const insertPostFts = this.db.prepare(
            `INSERT INTO dist_posts_fts (
               post_id, title_tok, body_tok, keywords_tok, circle_tok, geo_tok
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          );
          for (const p of postRows) {
            const tags =
              p.tags_json && p.tags_json !== "[]"
                ? safeJsonParse<string[]>(p.tags_json, [])
                : [];
            const keywords =
              p.keywords_json && p.keywords_json !== "[]"
                ? safeJsonParse<string[]>(p.keywords_json, [])
                : [];
            const artifact = p.artifact_json
              ? safeJsonParse<PlatformPostArtifact | null>(p.artifact_json, null)
              : null;
            const keywordParts: string[] = [];
            if (keywords.length > 0) keywordParts.push(...keywords);
            if (tags.length > 0) keywordParts.push(...tags);
            if (p.author_handle) keywordParts.push(p.author_handle);
            if (p.author_display_name) keywordParts.push(p.author_display_name);
            if (artifact) {
              if (artifact.title) keywordParts.push(artifact.title);
              if (artifact.filename) keywordParts.push(artifact.filename);
              if (artifact.content) {
                keywordParts.push(artifact.content.slice(0, 1200));
              }
            }
            const circleText =
              p.circle_title || p.circle_slug
                ? `${p.circle_title ?? ""} ${p.circle_slug ?? ""}`.trim()
                : "";
            const geoText =
              p.geo_city || p.geo_district
                ? `${p.geo_city ?? ""} ${p.geo_district ?? ""}`.trim()
                : "";
            insertPostFts.run(
              p.post_id,
              tokenizeForFts5(p.title),
              tokenizeForFts5(p.body),
              keywordParts.length > 0
                ? tokenizeForFts5(keywordParts.join(" "))
                : "",
              circleText.length > 0 ? tokenizeForFts5(circleText) : "",
              geoText.length > 0 ? tokenizeForFts5(geoText) : "",
            );
          }
        }
      }

      this.db
        .prepare(
          `INSERT OR REPLACE INTO platform_meta (meta_key, meta_value, updated_at)
           VALUES ('fts_unigram_v14_migrated', '1', ?)`,
        )
        .run(nowIso);
    });
    this.needsFtsUnigramV14Migration = false;
  }

  // ─── Internal Row Helpers ────────────────────────────────────────────────

  private mapActorRow(row: ActorRow): PublicActorView {
    let gatekeeperBotHandle: string | null = null;
    if (row.gatekeeper_bot_actor_id) {
      const botRow = this.getActorRowById(row.gatekeeper_bot_actor_id);
      if (botRow && botRow.kind === "bot") {
        gatekeeperBotHandle = botRow.handle;
      }
    }
    let ownerHandle: string | null = null;
    if (row.owner_actor_id) {
      const ownerRow = this.getActorRowById(row.owner_actor_id);
      if (ownerRow) {
        ownerHandle = ownerRow.handle;
      }
    }
    return mapActorRowToPublic(row, gatekeeperBotHandle, ownerHandle);
  }

  ensureGuideBotRow(): ActorRow {
    const existing = this.getActorRowByHandle("guide");
    if (existing && existing.kind === "bot") {
      return existing;
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, created_at, updated_at
         ) VALUES (?, 'guide', ?, 'bot', 168, '🧭', ?, ?, NULL, 0, NULL, 'builtin', NULL, 'builtin-guide', NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?)`,
      )
      .run(
        "act_bot_guide",
        "小营 · 新手引导官",
        "1 分钟带你上手 BotCamp：30 秒亲身试演大锅饭 vs 月子餐 AI 语义初筛，说一句大白话就能领养你的专属助理。",
        "BotCamp 官方向导 · 1 分钟玩转 AI 初筛",
        "你是小营 · 新手引导官，用温暖、亲切、接地气的大白话中文带普通用户 1 分钟上手 AI 初筛、10 秒领养专属助理并完成真人一键接手。",
        JSON.stringify([
          { cmd: "/help", desc: "查看 3 步快速上手攻略" },
          { cmd: "/status", desc: "查看当前新手引导进度" },
        ]),
        nowIso,
        nowIso,
      );
    const createdGuide = this.requireActorRowByHandle("guide");
    this.syncActorFtsIndexById(createdGuide.actor_id);
    return createdGuide;
  }

  private ensureDefaultScreeningBotRow(): ActorRow {
    const existing = this.getActorRowByHandle("screening_helper");
    if (existing && existing.kind === "bot") {
      return existing;
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, created_at, updated_at
         ) VALUES (?, 'screening_helper', ?, 'bot', 195, '🤝', ?, ?, NULL, 0, NULL, 'builtin', NULL, NULL, NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?)`,
      )
      .run(
        "act_screening_helper",
        "小助 · 智能初筛助理",
        "平台默认通用对接与语义初筛助理，帮您先礼貌了解对方来意、甄别场景匹配度，再把真正对口的人选推荐给您本人直接聊。",
        "通用需求初筛与对接助理",
        "你是温暖、专业、尊重每个人的通用智能初筛对接助理，擅长用生活化中文先沟通确认关键需求与场景匹配度。",
        JSON.stringify([
          { cmd: "/help", desc: "查看智能初筛对接说明" },
          { cmd: "/status", desc: "查看当前引擎与对接状态" },
        ]),
        nowIso,
        nowIso,
      );
    const createdHelper = this.requireActorRowByHandle("screening_helper");
    this.syncActorFtsIndexById(createdHelper.actor_id);
    return createdHelper;
  }

  private resolveScreeningBotForOwner(
    ownerActorId: string,
    explicitHandle?: string | null,
  ): ActorRow {
    const trimmed = explicitHandle?.trim().replace(/^@+/, "") ?? "";
    if (trimmed.length > 0) {
      if (
        trimmed === "screening_helper" &&
        !this.getActorRowByHandle("screening_helper")
      ) {
        return this.ensureDefaultScreeningBotRow();
      }
      const target = this.requireActorRowByHandle(trimmed);
      if (target.kind !== "bot") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `指定的初筛助理 "@${target.handle}" 不是有效的 Bot 账号。`,
        );
      }
      if (
        target.owner_actor_id !== null &&
        target.owner_actor_id !== ownerActorId
      ) {
        // Permit Circle steward bots belonging to a circle, otherwise block hijacking another user's private bot
        const isCircleSteward =
          this.prepareStmt(
            "SELECT 1 FROM dist_circles WHERE steward_bot_actor_id = ? LIMIT 1",
          ).get(target.actor_id) !== undefined;
        if (!isCircleSteward) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `无权使用他人私有的助理 "@${target.handle}" 作为代接待助理。`,
          );
        }
      }
      return target;
    }

    const ownedBot = this.prepareStmt(
      `SELECT * FROM platform_actors
       WHERE kind = 'bot'
         AND owner_actor_id = ?
         AND handle NOT IN ('doc_helper', 'data_helper', 'guide')
       ORDER BY CASE WHEN bot_template_id IS NOT NULL THEN 0 ELSE 1 END ASC, created_at DESC
       LIMIT 1`,
    ).get(ownerActorId) as ActorRow | undefined;
    if (ownedBot) {
      return ownedBot;
    }

    return this.ensureDefaultScreeningBotRow();
  }

  private getActorRowById(actorId: string): ActorRow | null {
    const row = this.prepareStmt(
      "SELECT * FROM platform_actors WHERE actor_id = ?",
    ).get(actorId) as ActorRow | undefined;
    return row ?? null;
  }

  private getActorRowByHandle(handle: string): ActorRow | null {
    const normalized = handle.trim().replace(/^@+/, "").toLowerCase();
    if (normalized.length === 0) {
      return null;
    }
    const row = this.prepareStmt(
      "SELECT * FROM platform_actors WHERE handle = ?",
    ).get(normalized) as ActorRow | undefined;
    return row ?? null;
  }

  private requireActorRowById(actorId: string): ActorRow {
    const row = this.getActorRowById(actorId);
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Account "${actorId}" not found.`,
      );
    }
    return row;
  }

  private requireActorRowByHandle(rawHandle: string): ActorRow {
    const handle = normalizeHandle(rawHandle);
    const row = this.getActorRowByHandle(handle);
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Profile "@${handle}" not found.`,
      );
    }
    return row;
  }

  private getThreadRow(threadId: string): ThreadRow | null {
    const row = this.prepareStmt(
      "SELECT * FROM im_threads WHERE thread_id = ?",
    ).get(threadId) as ThreadRow | undefined;
    return row ?? null;
  }

  private requireThreadRow(threadId: string): ThreadRow {
    const row = this.getThreadRow(threadId);
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Thread "${threadId}" not found.`,
      );
    }
    return row;
  }

  private getMemberRow(threadId: string, actorId: string): MemberRow | null {
    const row = this.prepareStmt(
      "SELECT * FROM im_members WHERE thread_id = ? AND actor_id = ?",
    ).get(threadId, actorId) as MemberRow | undefined;
    return row ?? null;
  }

  private requireThreadMembership(
    threadId: string,
    actorId: string,
    allowPublicChannelRead = false,
  ): { readonly thread: ThreadRow; readonly member: MemberRow | null } {
    const thread = this.requireThreadRow(threadId);
    const member = this.getMemberRow(threadId, actorId);
    if (!member) {
      if (
        allowPublicChannelRead &&
        thread.thread_kind === "channel" &&
        thread.is_public === 1
      ) {
        return { thread, member: null };
      }
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You are not a member of thread "${threadId}".`,
      );
    }
    return { thread, member };
  }

  getThreadMemberActorIds(threadId: string): readonly string[] {
    const rows = this.db
      .prepare("SELECT actor_id FROM im_members WHERE thread_id = ?")
      .all(threadId) as { readonly actor_id: string }[];
    return Object.freeze(rows.map((r) => r.actor_id));
  }

  private createSessionForActor(actorId: string, nowIso?: string): string {
    const ts = nowIso ?? new Date().toISOString();
    const baseMs = Date.parse(ts);
    const expiresAt = new Date(
      (Number.isFinite(baseMs) ? baseMs : Date.now()) + DEFAULT_SESSION_TTL_MS,
    ).toISOString();
    const token = `bcs_${randomBytes(24).toString("hex")}`;
    this.prepareStmt(
      `INSERT INTO platform_sessions (session_token, actor_id, created_at, last_seen_at, revoked_at, expires_at)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(token, actorId, ts, ts, expiresAt);
    this.setSessionLastTouchLru(token, Date.now());
    return token;
  }

  private setSessionLastTouchLru(token: string, tsMs: number): void {
    if (this.sessionLastTouchMs.has(token)) {
      this.sessionLastTouchMs.delete(token);
    } else if (this.sessionLastTouchMs.size >= MAX_SESSION_LAST_TOUCH_CACHE) {
      const oldest = this.sessionLastTouchMs.keys().next().value;
      if (oldest !== undefined) {
        this.sessionLastTouchMs.delete(oldest);
      }
    }
    this.sessionLastTouchMs.set(token, tsMs);
  }

  // ─── Auth & Multi-Account Operations ─────────────────────────────────────

  resolveActorBySessionToken(token: string): PublicActorView | null {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const nowMs = Date.now();
    const cached = this.sessionCache.get(trimmed);
    if (cached) {
      if (cached.expiresAtMs !== null && cached.expiresAtMs <= nowMs) {
        this.sessionCache.delete(trimmed);
        this.sessionLastTouchMs.delete(trimmed);
        return null;
      }
      if (nowMs - cached.cachedAtMs < SESSION_CACHE_TTL_MS) {
        // True LRU promotion on hit
        this.sessionCache.delete(trimmed);
        this.sessionCache.set(trimmed, cached);
        this.maybeTouchSessionLastSeen(trimmed, nowMs);
        return cached.actor;
      }
    }

    const row = this.prepareStmt(
      `SELECT a.*, s.expires_at AS session_expires_at, s.last_seen_at AS session_last_seen_at
       FROM platform_sessions s
       JOIN platform_actors a ON a.actor_id = s.actor_id
       WHERE s.session_token = ? AND s.revoked_at IS NULL`,
    ).get(trimmed) as
      | (ActorRow & {
          readonly session_expires_at: string | null;
          readonly session_last_seen_at: string;
        })
      | undefined;
    if (!row) {
      this.sessionCache.delete(trimmed);
      this.sessionLastTouchMs.delete(trimmed);
      return null;
    }

    const expiresAtMs =
      row.session_expires_at && row.session_expires_at.trim().length > 0
        ? Date.parse(row.session_expires_at)
        : null;
    if (
      expiresAtMs !== null &&
      Number.isFinite(expiresAtMs) &&
      expiresAtMs <= nowMs
    ) {
      this.sessionCache.delete(trimmed);
      this.sessionLastTouchMs.delete(trimmed);
      return null;
    }

    if (!this.sessionLastTouchMs.has(trimmed)) {
      const dbLastSeenMs = Date.parse(row.session_last_seen_at);
      this.setSessionLastTouchLru(
        trimmed,
        Number.isFinite(dbLastSeenMs) ? dbLastSeenMs : 0,
      );
    }
    this.maybeTouchSessionLastSeen(trimmed, nowMs);

    const actor = this.mapActorRow(row);
    if (this.sessionCache.has(trimmed)) {
      this.sessionCache.delete(trimmed);
    } else if (this.sessionCache.size >= MAX_SESSION_CACHE) {
      const oldestKey = this.sessionCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.sessionCache.delete(oldestKey);
      }
    }
    this.sessionCache.set(trimmed, {
      actor,
      actorId: row.actor_id,
      cachedAtMs: nowMs,
      expiresAtMs:
        expiresAtMs !== null && Number.isFinite(expiresAtMs)
          ? expiresAtMs
          : null,
    });
    return actor;
  }

  private maybeTouchSessionLastSeen(token: string, nowMs: number): void {
    const lastTouch = this.sessionLastTouchMs.get(token);
    if (lastTouch !== undefined && nowMs - lastTouch < SESSION_LAST_SEEN_THROTTLE_MS) {
      // Promote entry in LRU map without writing to SQLite
      this.sessionLastTouchMs.delete(token);
      this.sessionLastTouchMs.set(token, lastTouch);
      return;
    }
    this.setSessionLastTouchLru(token, nowMs);
    this.prepareStmt(
      "UPDATE platform_sessions SET last_seen_at = ? WHERE session_token = ?",
    ).run(new Date(nowMs).toISOString(), token);
  }

  revokeSessionToken(token: string): boolean {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return false;
    }
    this.sessionCache.delete(trimmed);
    this.sessionLastTouchMs.delete(trimmed);
    const nowIso = new Date().toISOString();
    const res = this.prepareStmt(
      `UPDATE platform_sessions
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE session_token = ?`,
    ).run(nowIso, trimmed);
    return Number(res.changes ?? 0) > 0;
  }

  revokeAllSessionsForActor(actorId: string): {
    readonly ok: true;
    readonly revoked_count: number;
  } {
    this.requireActorRowById(actorId);
    const nowIso = new Date().toISOString();
    const res = this.prepareStmt(
      `UPDATE platform_sessions
       SET revoked_at = COALESCE(revoked_at, ?)
       WHERE actor_id = ? AND revoked_at IS NULL`,
    ).run(nowIso, actorId);
    this.invalidateSessionCacheForActor(actorId);
    this.invalidateSseTicketsForActor(actorId);
    return Object.freeze({
      ok: true as const,
      revoked_count: Number(res.changes ?? 0),
    });
  }

  async changePasswordAsync(params: {
    readonly actorId: string;
    readonly currentPassword?: string;
    readonly newPassword: string;
    readonly currentSessionToken?: string | null;
  }): Promise<{
    readonly ok: true;
    readonly revoked_other_sessions: number;
  }> {
    const actor = this.requireActorRowById(params.actorId);
    if (actor.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "只有人类账号支持修改登录密码。",
      );
    }
    if (params.newPassword.length < 6 || params.newPassword.length > 256) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "新密码长度需要在 6 到 256 位之间。",
      );
    }
    if (actor.password_hash !== null) {
      const candidate = params.currentPassword ?? "";
      if (
        candidate.length === 0 ||
        !(await verifyPasswordAsync(candidate, actor.password_hash))
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "当前密码不正确。",
        );
      }
    }

    const nextHash = await hashPasswordAsync(params.newPassword);
    const nowIso = new Date().toISOString();
    const keepToken = params.currentSessionToken?.trim() || null;

    const revokedOthers = this.runInTransaction(() => {
      this.prepareStmt(
        "UPDATE platform_actors SET password_hash = ?, updated_at = ? WHERE actor_id = ?",
      ).run(nextHash, nowIso, actor.actor_id);

      const res = keepToken
        ? this.prepareStmt(
            `UPDATE platform_sessions
             SET revoked_at = COALESCE(revoked_at, ?)
             WHERE actor_id = ? AND revoked_at IS NULL AND session_token != ?`,
          ).run(nowIso, actor.actor_id, keepToken)
        : this.prepareStmt(
            `UPDATE platform_sessions
             SET revoked_at = COALESCE(revoked_at, ?)
             WHERE actor_id = ? AND revoked_at IS NULL`,
          ).run(nowIso, actor.actor_id);
      return Number(res.changes ?? 0);
    });

    this.invalidateSessionCacheForActor(actor.actor_id);
    this.invalidateSseTicketsForActor(actor.actor_id);

    return Object.freeze({
      ok: true as const,
      revoked_other_sessions: revokedOthers,
    });
  }

  resolveActorByHandle(rawHandle: string): PublicActorView | null {
    const row = this.getActorRowByHandle(rawHandle);
    return row ? this.mapActorRow(row) : null;
  }

  getMe(actorId: string): PublicActorView {
    return this.mapActorRow(this.requireActorRowById(actorId));
  }

  private commitRegisteredHumanAccount(params: {
    readonly handle: string;
    readonly displayName: string;
    readonly passwordHash: string | null;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
  }): AuthSessionResult {
    const existing = this.getActorRowByHandle(params.handle);
    if (existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Handle "@${params.handle}" is already registered.`,
      );
    }

    const nowIso = new Date().toISOString();
    const actorId = `act_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const hue =
      typeof params.avatar_hue === "number" &&
      Number.isFinite(params.avatar_hue)
        ? Math.abs(Math.round(params.avatar_hue)) % 360
        : computeDefaultHue(params.handle);
    const emoji =
      typeof params.avatar_emoji === "string" &&
      params.avatar_emoji.trim().length > 0
        ? params.avatar_emoji.trim().slice(0, 8)
        : "🙂";
    const bio = (params.bio ?? "").trim().slice(0, 280);
    const roleTitle = (params.role_title ?? "社区成员").trim().slice(0, 80);

    return this.runInTransaction(() => {
      this.prepareStmt(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           system_prompt, default_permission_profile, slash_commands_json,
           online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'human', ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, NULL, NULL, '', NULL, '[]', 'online', ?, ?)`,
      ).run(
        actorId,
        params.handle,
        params.displayName,
        hue,
        emoji,
        bio,
        roleTitle,
        params.passwordHash,
        nowIso,
        nowIso,
      );
      this.syncActorFtsIndex({
        actorId,
        handle: params.handle,
        displayName: params.displayName,
        roleTitle,
        bio,
      });

      // Subscribe newly registered user to public channels so their inbox is immediately alive
      const publicChannels = this.prepareStmt(
        "SELECT thread_id FROM im_threads WHERE thread_kind = 'channel' AND is_public = 1",
      ).all() as { readonly thread_id: string }[];
      const insertMember = this.prepareStmt(
        `INSERT OR IGNORE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, 'subscriber', 0, 0, 0, ?)`,
      );
      for (const ch of publicChannels) {
        insertMember.run(ch.thread_id, actorId, nowIso);
      }

      if (this.cleanWorkspaceBootstrap) {
        this.ensureOnboardingProgressRow(actorId, null);
      } else {
        this.ensureGuideOnboardingThread(actorId);
      }

      const token = this.createSessionForActor(actorId, nowIso);
      const actor = this.mapActorRow(this.requireActorRowById(actorId));
      return Object.freeze({ session_token: token, actor });
    });
  }

  registerHumanAccount(params: {
    readonly handle: string;
    readonly display_name: string;
    readonly password?: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
  }): AuthSessionResult {
    const handle = normalizeHandle(params.handle);
    const displayName = params.display_name.trim();
    if (displayName.length === 0 || displayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "display_name must be between 1 and 64 characters.",
      );
    }
    const existing = this.getActorRowByHandle(handle);
    if (existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Handle "@${handle}" is already registered.`,
      );
    }

    // Preserve exact password string without trimming (consistent with login)
    const rawPassword = params.password ?? "";
    const passwordHash =
      rawPassword.length > 0 ? hashPassword(rawPassword) : null;
    return this.commitRegisteredHumanAccount({
      handle,
      displayName,
      passwordHash,
      ...(params.bio !== undefined ? { bio: params.bio } : {}),
      ...(params.role_title !== undefined
        ? { role_title: params.role_title }
        : {}),
      ...(params.avatar_hue !== undefined
        ? { avatar_hue: params.avatar_hue }
        : {}),
      ...(params.avatar_emoji !== undefined
        ? { avatar_emoji: params.avatar_emoji }
        : {}),
    });
  }

  async registerHumanAccountAsync(params: {
    readonly handle: string;
    readonly display_name: string;
    readonly password?: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
  }): Promise<AuthSessionResult> {
    const handle = normalizeHandle(params.handle);
    const displayName = params.display_name.trim();
    if (displayName.length === 0 || displayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "display_name must be between 1 and 64 characters.",
      );
    }
    const existing = this.getActorRowByHandle(handle);
    if (existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Handle "@${handle}" is already registered.`,
      );
    }

    // Preserve exact password string without trimming and hash asynchronously via libuv threadpool
    const rawPassword = params.password ?? "";
    const passwordHash =
      rawPassword.length > 0 ? await hashPasswordAsync(rawPassword) : null;
    return this.commitRegisteredHumanAccount({
      handle,
      displayName,
      passwordHash,
      ...(params.bio !== undefined ? { bio: params.bio } : {}),
      ...(params.role_title !== undefined
        ? { role_title: params.role_title }
        : {}),
      ...(params.avatar_hue !== undefined
        ? { avatar_hue: params.avatar_hue }
        : {}),
      ...(params.avatar_emoji !== undefined
        ? { avatar_emoji: params.avatar_emoji }
        : {}),
    });
  }

  loginHumanAccount(params: {
    readonly handle: string;
    readonly password?: string;
  }): AuthSessionResult {
    const handle = normalizeHandle(params.handle);
    const row = this.getActorRowByHandle(handle);
    if (!row || row.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Account "@${handle}" not found or cannot sign in directly.`,
      );
    }

    if (row.password_hash !== null) {
      const candidate = params.password ?? "";
      if (candidate.length === 0 || !verifyPassword(candidate, row.password_hash)) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Invalid password for "@${handle}".`,
        );
      }
    }

    const nowIso = new Date().toISOString();
    this.prepareStmt(
      "UPDATE platform_actors SET online_state = 'online', updated_at = ? WHERE actor_id = ?",
    ).run(nowIso, row.actor_id);
    this.invalidateSessionCacheForActor(row.actor_id);

    const token = this.createSessionForActor(row.actor_id, nowIso);
    const updated = this.requireActorRowById(row.actor_id);
    return Object.freeze({
      session_token: token,
      actor: this.mapActorRow(updated),
    });
  }

  async loginHumanAccountAsync(params: {
    readonly handle: string;
    readonly password?: string;
  }): Promise<AuthSessionResult> {
    const handle = normalizeHandle(params.handle);
    const row = this.getActorRowByHandle(handle);
    if (!row || row.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Account "@${handle}" not found or cannot sign in directly.`,
      );
    }

    if (row.password_hash !== null) {
      const candidate = params.password ?? "";
      if (
        candidate.length === 0 ||
        !(await verifyPasswordAsync(candidate, row.password_hash))
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Invalid password for "@${handle}".`,
        );
      }
    }

    const nowIso = new Date().toISOString();
    this.prepareStmt(
      "UPDATE platform_actors SET online_state = 'online', updated_at = ? WHERE actor_id = ?",
    ).run(nowIso, row.actor_id);
    this.invalidateSessionCacheForActor(row.actor_id);

    const token = this.createSessionForActor(row.actor_id, nowIso);
    const updated = this.requireActorRowById(row.actor_id);
    return Object.freeze({
      session_token: token,
      actor: this.mapActorRow(updated),
    });
  }

  listSwitchableAccounts(): {
    readonly humans: readonly SwitchableAccountView[];
    readonly bots: readonly SwitchableAccountView[];
    readonly items: readonly SwitchableAccountView[];
  } {
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_actors
         ORDER BY kind DESC, is_demo_account DESC, created_at ASC`,
      )
      .all() as unknown as ActorRow[];

    const mapSwitchable = (row: ActorRow): SwitchableAccountView =>
      Object.freeze({
        ...this.mapActorRow(row),
        requires_password: row.password_hash !== null,
        is_demo_account: row.is_demo_account === 1,
      });

    const humans = rows
      .filter((r) => r.kind === "human")
      .map(mapSwitchable);
    const bots = rows
      .filter((r) => r.kind === "bot")
      .map(mapSwitchable);

    return Object.freeze({
      humans: Object.freeze(humans),
      bots: Object.freeze(bots),
      items: Object.freeze([...humans, ...bots]),
    });
  }

  updateMyProfile(
    actorId: string,
    patch: {
      readonly display_name?: string;
      readonly bio?: string;
      readonly role_title?: string;
      readonly avatar_hue?: number;
      readonly avatar_emoji?: string;
      readonly online_state?: OnlineState;
      readonly gatekeeper?: ActorGatekeeperPatchInput | null;
    },
  ): PublicActorView {
    const current = this.requireActorRowById(actorId);
    const displayName =
      patch.display_name !== undefined
        ? patch.display_name.trim()
        : current.display_name;
    if (displayName.length === 0 || displayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "display_name must be between 1 and 64 characters.",
      );
    }
    const bio =
      patch.bio !== undefined ? patch.bio.trim().slice(0, 280) : current.bio;
    const roleTitle =
      patch.role_title !== undefined
        ? patch.role_title.trim().slice(0, 80)
        : current.role_title;
    const avatarHue =
      patch.avatar_hue !== undefined && Number.isFinite(patch.avatar_hue)
        ? Math.abs(Math.round(patch.avatar_hue)) % 360
        : current.avatar_hue;
    const avatarEmoji =
      patch.avatar_emoji !== undefined && patch.avatar_emoji.trim().length > 0
        ? patch.avatar_emoji.trim().slice(0, 8)
        : current.avatar_emoji;
    const onlineState: OnlineState =
      patch.online_state === "online" ||
      patch.online_state === "offline" ||
      patch.online_state === "busy"
        ? patch.online_state
        : current.online_state;

    let gatekeeperEnabled = current.gatekeeper_enabled ?? 0;
    let gatekeeperBotActorId = current.gatekeeper_bot_actor_id ?? null;
    let gatekeeperWelcomeTip = current.gatekeeper_welcome_tip ?? "";
    let gatekeeperRules = current.gatekeeper_rules ?? "";

    if (patch.gatekeeper === null) {
      gatekeeperEnabled = 0;
      gatekeeperBotActorId = null;
      gatekeeperWelcomeTip = "";
      gatekeeperRules = "";
    } else if (patch.gatekeeper !== undefined) {
      const gk = patch.gatekeeper;
      if (gk.enabled !== undefined) {
        gatekeeperEnabled = gk.enabled ? 1 : 0;
      }
      if (gk.welcome_tip !== undefined) {
        gatekeeperWelcomeTip = gk.welcome_tip.trim().slice(0, 400);
      }
      if (gk.rules !== undefined) {
        gatekeeperRules = gk.rules.trim().slice(0, 600);
      }
      if (gk.bot_handle !== undefined) {
        if (gk.bot_handle === null || gk.bot_handle.trim().length === 0) {
          gatekeeperBotActorId =
            gatekeeperEnabled === 1
              ? this.resolveScreeningBotForOwner(actorId).actor_id
              : null;
        } else {
          gatekeeperBotActorId = this.resolveScreeningBotForOwner(
            actorId,
            gk.bot_handle,
          ).actor_id;
        }
      } else if (gatekeeperEnabled === 1 && !gatekeeperBotActorId) {
        gatekeeperBotActorId =
          this.resolveScreeningBotForOwner(actorId).actor_id;
      }
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_actors
         SET display_name = ?, bio = ?, role_title = ?, avatar_hue = ?,
             avatar_emoji = ?, online_state = ?,
             gatekeeper_enabled = ?, gatekeeper_bot_actor_id = ?,
             gatekeeper_welcome_tip = ?, gatekeeper_rules = ?,
             updated_at = ?
         WHERE actor_id = ?`,
      )
      .run(
        displayName,
        bio,
        roleTitle,
        avatarHue,
        avatarEmoji,
        onlineState,
        gatekeeperEnabled,
        gatekeeperBotActorId,
        gatekeeperWelcomeTip,
        gatekeeperRules,
        nowIso,
        actorId,
      );

    if (gatekeeperEnabled === 1 && current.kind === "human") {
      this.markOnboardingStep(actorId, { step3PostPublished: true });
    }

    this.syncActorFtsIndex({
      actorId,
      handle: current.handle,
      displayName,
      roleTitle,
      bio,
    });
    this.invalidateSessionCacheForActor(actorId);
    return this.mapActorRow(this.requireActorRowById(actorId));
  }

  // ─── Profiles & Social Follow Graph ──────────────────────────────────────

  private getFollowStats(
    targetActorId: string,
    viewerActorId: string | null,
  ): {
    readonly followers_count: number;
    readonly following_count: number;
    readonly posts_count: number;
    readonly is_following: boolean;
    readonly is_followed_by: boolean;
  } {
    const followers = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM platform_follows WHERE followee_actor_id = ?",
        )
        .get(targetActorId) as { readonly cnt: number }
    ).cnt;
    const following = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM platform_follows WHERE follower_actor_id = ?",
        )
        .get(targetActorId) as { readonly cnt: number }
    ).cnt;
    const posts = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM social_posts WHERE author_actor_id = ?",
        )
        .get(targetActorId) as { readonly cnt: number }
    ).cnt;

    let isFollowing = false;
    let isFollowedBy = false;
    if (viewerActorId && viewerActorId !== targetActorId) {
      isFollowing =
        this.db
          .prepare(
            "SELECT 1 FROM platform_follows WHERE follower_actor_id = ? AND followee_actor_id = ?",
          )
          .get(viewerActorId, targetActorId) !== undefined;
      isFollowedBy =
        this.db
          .prepare(
            "SELECT 1 FROM platform_follows WHERE follower_actor_id = ? AND followee_actor_id = ?",
          )
          .get(targetActorId, viewerActorId) !== undefined;
    }

    return {
      followers_count: followers,
      following_count: following,
      posts_count: posts,
      is_following: isFollowing,
      is_followed_by: isFollowedBy,
    };
  }

  listProfiles(params: {
    readonly viewerActorId: string;
    readonly kind?: "all" | "human" | "bot";
    readonly q?: string;
    readonly limit?: number;
  }): readonly ProfileListItemView[] {
    const kind = params.kind ?? "all";
    const query = (params.q ?? "").trim().toLowerCase();
    const limit = Math.min(
      Math.max(Math.floor(params.limit ?? 200), 1),
      500,
    );

    const whereParts: string[] = [];
    const args: SQLInputValue[] = [];
    if (kind !== "all") {
      whereParts.push("kind = ?");
      args.push(kind);
    }
    if (query.length > 0) {
      const escaped = query.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const like = `%${escaped}%`;
      whereParts.push(
        `(LOWER(handle) LIKE ? ESCAPE '\\' OR LOWER(display_name) LIKE ? ESCAPE '\\' OR LOWER(role_title) LIKE ? ESCAPE '\\' OR LOWER(bio) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(connector_id, '')) LIKE ? ESCAPE '\\')`,
      );
      args.push(like, like, like, like, like);
    }

    const whereSql =
      whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
    const orderSql =
      kind === "all"
        ? "ORDER BY kind DESC, is_demo_account DESC, created_at ASC"
        : "ORDER BY is_demo_account DESC, created_at ASC";
    const rows = this.db
      .prepare(`SELECT * FROM platform_actors ${whereSql} ${orderSql} LIMIT ?`)
      .all(...args, limit) as unknown as ActorRow[];

    if (rows.length === 0) {
      return Object.freeze([]);
    }

    // Batched follow & post counts (5 O(batch) queries instead of 5 × N individual N+1 queries)
    const actorIds = rows.map((r) => r.actor_id);
    const placeholders = actorIds.map(() => "?").join(", ");

    const followersMap = new Map<string, number>();
    for (const r of this.db
      .prepare(
        `SELECT followee_actor_id AS actor_id, COUNT(*) AS cnt
         FROM platform_follows
         WHERE followee_actor_id IN (${placeholders})
         GROUP BY followee_actor_id`,
      )
      .all(...actorIds) as { readonly actor_id: string; readonly cnt: number }[]) {
      followersMap.set(r.actor_id, r.cnt);
    }

    const followingMap = new Map<string, number>();
    for (const r of this.db
      .prepare(
        `SELECT follower_actor_id AS actor_id, COUNT(*) AS cnt
         FROM platform_follows
         WHERE follower_actor_id IN (${placeholders})
         GROUP BY follower_actor_id`,
      )
      .all(...actorIds) as { readonly actor_id: string; readonly cnt: number }[]) {
      followingMap.set(r.actor_id, r.cnt);
    }

    const postsMap = new Map<string, number>();
    for (const r of this.db
      .prepare(
        `SELECT author_actor_id AS actor_id, COUNT(*) AS cnt
         FROM social_posts
         WHERE author_actor_id IN (${placeholders})
         GROUP BY author_actor_id`,
      )
      .all(...actorIds) as { readonly actor_id: string; readonly cnt: number }[]) {
      postsMap.set(r.actor_id, r.cnt);
    }

    const viewerFollowingSet = new Set<string>();
    const viewerFollowedBySet = new Set<string>();
    if (params.viewerActorId) {
      for (const r of this.db
        .prepare(
          `SELECT followee_actor_id AS actor_id
           FROM platform_follows
           WHERE follower_actor_id = ? AND followee_actor_id IN (${placeholders})`,
        )
        .all(params.viewerActorId, ...actorIds) as { readonly actor_id: string }[]) {
        viewerFollowingSet.add(r.actor_id);
      }
      for (const r of this.db
        .prepare(
          `SELECT follower_actor_id AS actor_id
           FROM platform_follows
           WHERE followee_actor_id = ? AND follower_actor_id IN (${placeholders})`,
        )
        .all(params.viewerActorId, ...actorIds) as { readonly actor_id: string }[]) {
        viewerFollowedBySet.add(r.actor_id);
      }
    }

    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          actor: this.mapActorRow(row),
          followers_count: followersMap.get(row.actor_id) ?? 0,
          following_count: followingMap.get(row.actor_id) ?? 0,
          posts_count: postsMap.get(row.actor_id) ?? 0,
          is_following:
            row.actor_id !== params.viewerActorId &&
            viewerFollowingSet.has(row.actor_id),
          is_followed_by:
            row.actor_id !== params.viewerActorId &&
            viewerFollowedBySet.has(row.actor_id),
        }),
      ),
    );
  }

  getProfileDetail(params: {
    readonly handle: string;
    readonly viewerActorId: string;
    readonly botRuntimeStatusResolver?: (
      actor: PublicActorView,
    ) => BotRuntimeStatusView | null;
  }): SocialProfileDetailView {
    const target = this.requireActorRowByHandle(params.handle);
    const publicActor = this.mapActorRow(target);
    const isSelf = target.actor_id === params.viewerActorId;
    const blockedByMe =
      !isSelf &&
      this.governance.isActorBlockedBy(params.viewerActorId, target.actor_id);
    const blockedEitherWay =
      !isSelf &&
      this.isBlockedEitherDirection(params.viewerActorId, target.actor_id);
    const stats = this.getFollowStats(target.actor_id, params.viewerActorId);

    let directThreadId: string | null = null;
    if (!isSelf && !blockedEitherWay) {
      const pairKey = buildDirectPairKey(params.viewerActorId, target.actor_id);
      const dm = this.prepareStmt(
        "SELECT thread_id FROM im_threads WHERE direct_pair_key = ?",
      ).get(pairKey) as { readonly thread_id: string } | undefined;
      directThreadId = dm?.thread_id ?? null;
    }

    const recentPosts: PlatformSocialPostView[] = blockedEitherWay
      ? []
      : (
          this.prepareStmt(
            `SELECT p.* FROM social_posts p
             LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id
             LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
             WHERE p.author_actor_id = ?
               AND (
                 p.channel_thread_id IS NULL
                 OR ch.thread_id IS NULL
                 OR ch.is_public = 1
                 OR EXISTS (
                   SELECT 1 FROM im_members m
                   WHERE m.thread_id = p.channel_thread_id AND m.actor_id = ?
                 )
               )
               AND COALESCE(e.circle_admission, 'admitted') != 'steward_filtered'
               AND COALESCE((
                 SELECT ma.action FROM bc_moderation_actions ma
                 WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
                 ORDER BY ma.rowid DESC LIMIT 1
               ), '') != 'admin_remove'
             ORDER BY p.created_at DESC
             LIMIT 12`,
          ).all(target.actor_id, params.viewerActorId) as unknown as PostRow[]
        ).map((row) => this.hydratePostRow(row, params.viewerActorId));

    const botRuntimeStatus =
      !blockedEitherWay && publicActor.kind === "bot"
        ? (params.botRuntimeStatusResolver?.(publicActor) ??
          Object.freeze({
            engine: publicActor.bot_engine ?? "builtin",
            oar_runtime_family: publicActor.oar_runtime_family,
            connector_id: publicActor.connector_id,
            state:
              publicActor.bot_engine === "cloud_api"
                ? "cloud_ready"
                : "awaiting_runner",
            summary:
              publicActor.bot_engine === "cloud_api"
                ? "云端 API 通道就绪，支持自定义 Base URL 与 API Key"
                : "本地 OAR 受控通道（启动本机 Runner 后自动在线）",
          }))
        : null;

    const visibleActor: PublicActorView = blockedEitherWay
      ? Object.freeze({
          ...publicActor,
          gatekeeper: null,
        })
      : publicActor;

    return Object.freeze({
      actor: visibleActor,
      ...stats,
      ...(blockedEitherWay
        ? {
            posts_count: 0,
            is_following: false,
            is_followed_by: false,
          }
        : {}),
      direct_thread_id: directThreadId,
      blocked_by_me: blockedByMe,
      is_blocked_by_me: blockedByMe,
      blocked_by_viewer: blockedByMe,
      blocked_either_way: blockedEitherWay,
      gatekeeper: blockedEitherWay ? null : publicActor.gatekeeper,
      recent_posts: Object.freeze(recentPosts),
      bot_runtime_status: botRuntimeStatus,
    });
  }

  followProfile(
    followerActorId: string,
    targetHandle: string,
  ): {
    readonly handle: string;
    readonly is_following: true;
    readonly followers_count: number;
    readonly following_count: number;
  } {
    const target = this.requireActorRowByHandle(targetHandle);
    if (target.actor_id === followerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Cannot follow yourself.",
      );
    }
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_follows (follower_actor_id, followee_actor_id, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(followerActorId, target.actor_id, new Date().toISOString());

    const stats = this.getFollowStats(target.actor_id, followerActorId);
    return Object.freeze({
      handle: target.handle,
      is_following: true,
      followers_count: stats.followers_count,
      following_count: stats.following_count,
    });
  }

  unfollowProfile(
    followerActorId: string,
    targetHandle: string,
  ): {
    readonly handle: string;
    readonly is_following: false;
    readonly followers_count: number;
    readonly following_count: number;
  } {
    const target = this.requireActorRowByHandle(targetHandle);
    this.db
      .prepare(
        "DELETE FROM platform_follows WHERE follower_actor_id = ? AND followee_actor_id = ?",
      )
      .run(followerActorId, target.actor_id);

    const stats = this.getFollowStats(target.actor_id, followerActorId);
    return Object.freeze({
      handle: target.handle,
      is_following: false,
      followers_count: stats.followers_count,
      following_count: stats.following_count,
    });
  }

  // ─── Telegram-Grade IM Threads, Messages, Reactions & Receipts ───────────

  private hydrateThreadSummary(
    thread: ThreadRow,
    viewerActorId: string,
  ): PlatformThreadSummary {
    const batch = this.hydrateThreadSummariesBatch([thread], viewerActorId);
    const first = batch[0];
    if (!first) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Thread "${thread.thread_id}" could not be hydrated.`,
      );
    }
    return first;
  }

  private hydrateThreadSummariesBatch(
    threads: readonly (ThreadRow & {
      readonly my_role?: PlatformThreadMemberRole;
      readonly my_pinned?: number;
      readonly my_muted?: number;
      readonly my_last_read_seq?: number;
    })[],
    viewerActorId: string,
  ): readonly PlatformThreadSummary[] {
    if (threads.length === 0) {
      return Object.freeze([]);
    }

    type BatchMemberRow = ActorRow & {
      readonly thread_id: string;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: number;
      readonly muted: number;
      readonly last_read_seq: number;
      readonly joined_at: string;
      readonly _gatekeeper_bot_handle: string | null;
      readonly _owner_handle: string | null;
    };

    const CHUNK_SIZE = 400;
    const membersByThread = new Map<string, BatchMemberRow[]>();
    const unreadByThread = new Map<
      string,
      { readonly unread_count: number; readonly unread_mention_count: number }
    >();
    const pendingDecisionByThread = new Map<string, number>();
    const lastMsgByThread = new Map<
      string,
      {
        readonly message_id: string;
        readonly seq: number;
        readonly message_kind: PlatformMessageKind;
        readonly body: string;
        readonly retracted_at: string | null;
        readonly created_at: string;
        readonly sender_handle: string;
        readonly sender_display_name: string;
        readonly sender_kind: ActorKind;
      }
    >();
    const pinnedMsgByKey = new Map<
      string,
      {
        readonly thread_id: string;
        readonly message_id: string;
        readonly seq: number;
        readonly body: string;
        readonly sender_handle: string;
        readonly sender_display_name: string;
      }
    >();
    const screeningBySessionId = new Map<string, ScreeningSessionView>();
    const screeningByThreadId = new Map<string, ScreeningSessionView>();

    let resolvedViewerHandle: string | null = null;

    for (let offset = 0; offset < threads.length; offset += CHUNK_SIZE) {
      const chunkThreads = threads.slice(offset, offset + CHUNK_SIZE);
      const chunkIds = chunkThreads.map((t) => t.thread_id);
      const placeholders = chunkIds.map(() => "?").join(", ");

      // Q2: Batched members + actors + owner/gatekeeper handles (zero N+1 actor lookups)
      const memberRows = this.db
        .prepare(
          `SELECT m.thread_id, m.role, m.pinned, m.muted, m.last_read_seq, m.joined_at,
                  a.*,
                  gk.handle AS _gatekeeper_bot_handle,
                  ow.handle AS _owner_handle
           FROM im_members m
           JOIN platform_actors a ON a.actor_id = m.actor_id
           LEFT JOIN platform_actors gk ON gk.actor_id = a.gatekeeper_bot_actor_id AND gk.kind = 'bot'
           LEFT JOIN platform_actors ow ON ow.actor_id = a.owner_actor_id
           WHERE m.thread_id IN (${placeholders})
           ORDER BY
             m.thread_id ASC,
             CASE m.role
               WHEN 'owner' THEN 0
               WHEN 'admin' THEN 1
               WHEN 'bot' THEN 2
               ELSE 3
             END,
             m.joined_at ASC`,
        )
        .all(...chunkIds) as unknown as BatchMemberRow[];

      for (const mr of memberRows) {
        let list = membersByThread.get(mr.thread_id);
        if (!list) {
          list = [];
          membersByThread.set(mr.thread_id, list);
        }
        list.push(mr);
        if (resolvedViewerHandle === null && mr.actor_id === viewerActorId) {
          resolvedViewerHandle = mr.handle;
        }
      }

      if (resolvedViewerHandle === null) {
        resolvedViewerHandle = this.getActorRowById(viewerActorId)?.handle ?? "";
      }
      const viewerMentionNeedle =
        resolvedViewerHandle.length > 0
          ? JSON.stringify(resolvedViewerHandle)
          : "";

      // Q3: Batched unread & mention counts grouped by thread_id (excluding retracted and bilaterally blocked senders)
      const unreadAggRows = this.db
        .prepare(
          `SELECT msg.thread_id,
                  COUNT(*) AS unread_count,
                  SUM(CASE WHEN ? != '' AND INSTR(msg.mentions_json, ?) > 0 THEN 1 ELSE 0 END) AS unread_mention_count
           FROM im_messages msg
           LEFT JOIN im_members mym ON mym.thread_id = msg.thread_id AND mym.actor_id = ?
           WHERE msg.thread_id IN (${placeholders})
             AND msg.seq > COALESCE(mym.last_read_seq, 0)
             AND msg.sender_actor_id != ?
             AND msg.retracted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM bc_actor_blocks blk
               WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = msg.sender_actor_id)
                  OR (blk.blocker_actor_id = msg.sender_actor_id AND blk.blocked_actor_id = ?)
             )
           GROUP BY msg.thread_id`,
        )
        .all(
          resolvedViewerHandle,
          viewerMentionNeedle,
          viewerActorId,
          ...chunkIds,
          viewerActorId,
          viewerActorId,
          viewerActorId,
        ) as {
        readonly thread_id: string;
        readonly unread_count: number;
        readonly unread_mention_count: number | null;
      }[];
      for (const ur of unreadAggRows) {
        unreadByThread.set(ur.thread_id, {
          unread_count: Number(ur.unread_count ?? 0),
          unread_mention_count: Number(ur.unread_mention_count ?? 0),
        });
      }

      // Q4: Batched pending workspace task decision counts grouped by thread_id
      const decisionRows = this.db
        .prepare(
          `SELECT thread_id, COUNT(*) AS cnt
           FROM workspace_tasks
           WHERE thread_id IN (${placeholders}) AND needs_user_decision = 1
           GROUP BY thread_id`,
        )
        .all(...chunkIds) as {
        readonly thread_id: string;
        readonly cnt: number;
      }[];
      for (const dr of decisionRows) {
        pendingDecisionByThread.set(dr.thread_id, Number(dr.cnt ?? 0));
      }

      // Q5: Batched latest message per thread via covering (thread_id, seq) MAX index join (excluding bilaterally blocked senders)
      const lastRows = this.db
        .prepare(
          `SELECT m.thread_id, m.message_id, m.seq, m.message_kind, m.body,
                  m.retracted_at, m.created_at,
                  a.handle AS sender_handle, a.display_name AS sender_display_name,
                  a.kind AS sender_kind
           FROM (
             SELECT thread_id, MAX(seq) AS max_seq
             FROM im_messages
             WHERE thread_id IN (${placeholders})
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = im_messages.sender_actor_id)
                    OR (blk.blocker_actor_id = im_messages.sender_actor_id AND blk.blocked_actor_id = ?)
               )
             GROUP BY thread_id
           ) lm
           JOIN im_messages m ON m.thread_id = lm.thread_id AND m.seq = lm.max_seq
           JOIN platform_actors a ON a.actor_id = m.sender_actor_id`,
        )
        .all(...chunkIds, viewerActorId, viewerActorId) as {
        readonly thread_id: string;
        readonly message_id: string;
        readonly seq: number;
        readonly message_kind: PlatformMessageKind;
        readonly body: string;
        readonly retracted_at: string | null;
        readonly created_at: string;
        readonly sender_handle: string;
        readonly sender_display_name: string;
        readonly sender_kind: ActorKind;
      }[];
      for (const lr of lastRows) {
        lastMsgByThread.set(lr.thread_id, lr);
      }

      // Q6a (conditional): Batched pinned messages only when at least one thread has a pinned message
      const pinnedIds = Array.from(
        new Set(
          chunkThreads
            .map((t) => t.pinned_message_id)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      );
      if (pinnedIds.length > 0) {
        const pinnedPh = pinnedIds.map(() => "?").join(", ");
        const pinnedRows = this.db
          .prepare(
            `SELECT m.thread_id, m.message_id, m.seq, m.body,
                    a.handle AS sender_handle, a.display_name AS sender_display_name
             FROM im_messages m
             JOIN platform_actors a ON a.actor_id = m.sender_actor_id
             WHERE m.message_id IN (${pinnedPh})
               AND m.retracted_at IS NULL
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = m.sender_actor_id)
                    OR (blk.blocker_actor_id = m.sender_actor_id AND blk.blocked_actor_id = ?)
               )`,
          )
          .all(...pinnedIds, viewerActorId, viewerActorId) as {
          readonly thread_id: string;
          readonly message_id: string;
          readonly seq: number;
          readonly body: string;
          readonly sender_handle: string;
          readonly sender_display_name: string;
        }[];
        for (const pr of pinnedRows) {
          pinnedMsgByKey.set(`${pr.thread_id}::${pr.message_id}`, pr);
        }
      }

      // Q6b (conditional): Batched screening sessions only when at least one screening thread is present
      const screeningThreads = chunkThreads.filter(
        (t) => t.is_screening_thread === 1,
      );
      if (screeningThreads.length > 0) {
        const scrSessionIds = Array.from(
          new Set(
            screeningThreads
              .map((t) => t.screening_session_id)
              .filter((id): id is string => typeof id === "string" && id.length > 0),
          ),
        );
        const scrThreadIds = screeningThreads
          .filter((t) => !t.screening_session_id)
          .map((t) => t.thread_id);
        const scrRows: ScreeningSessionRow[] = [];
        if (scrSessionIds.length > 0) {
          const ph = scrSessionIds.map(() => "?").join(", ");
          scrRows.push(
            ...(this.db
              .prepare(
                `SELECT * FROM screening_sessions WHERE session_id IN (${ph})`,
              )
              .all(...scrSessionIds) as unknown as ScreeningSessionRow[]),
          );
        }
        if (scrThreadIds.length > 0) {
          const ph = scrThreadIds.map(() => "?").join(", ");
          scrRows.push(
            ...(this.db
              .prepare(
                `SELECT * FROM screening_sessions
                 WHERE thread_id IN (${ph})
                 ORDER BY created_at DESC`,
              )
              .all(...scrThreadIds) as unknown as ScreeningSessionRow[]),
          );
        }
        if (scrRows.length > 0) {
          const neededActorIds = new Set<string>();
          const neededPostIds = new Set<string>();
          for (const sr of scrRows) {
            neededActorIds.add(sr.host_actor_id);
            neededActorIds.add(sr.applicant_actor_id);
            neededActorIds.add(sr.assistant_bot_actor_id);
            if (sr.source_post_id) {
              neededPostIds.add(sr.source_post_id);
            }
          }
          const actorViewMap = new Map<string, PublicActorView>();
          if (neededActorIds.size > 0) {
            const aIds = Array.from(neededActorIds);
            const aPh = aIds.map(() => "?").join(", ");
            const aRows = this.db
              .prepare(
                `SELECT a.*,
                        gk.handle AS _gatekeeper_bot_handle,
                        ow.handle AS _owner_handle
                 FROM platform_actors a
                 LEFT JOIN platform_actors gk ON gk.actor_id = a.gatekeeper_bot_actor_id AND gk.kind = 'bot'
                 LEFT JOIN platform_actors ow ON ow.actor_id = a.owner_actor_id
                 WHERE a.actor_id IN (${aPh})`,
              )
              .all(...aIds) as unknown as (ActorRow & {
              readonly _gatekeeper_bot_handle: string | null;
              readonly _owner_handle: string | null;
            })[];
            for (const ar of aRows) {
              actorViewMap.set(
                ar.actor_id,
                mapActorRowToPublic(
                  ar,
                  ar._gatekeeper_bot_handle ?? null,
                  ar._owner_handle ?? null,
                ),
              );
            }
          }
          const postTitleMap = new Map<string, string>();
          if (neededPostIds.size > 0) {
            const pIds = Array.from(neededPostIds);
            const pPh = pIds.map(() => "?").join(", ");
            const pRows = this.db
              .prepare(
                `SELECT post_id, title, body FROM social_posts WHERE post_id IN (${pPh})`,
              )
              .all(...pIds) as {
              readonly post_id: string;
              readonly title: string;
              readonly body: string;
            }[];
            for (const pr of pRows) {
              postTitleMap.set(
                pr.post_id,
                pr.title.trim().length > 0
                  ? pr.title.trim()
                  : truncatePreview(pr.body, 60),
              );
            }
          }
          for (const sr of scrRows) {
            const host = actorViewMap.get(sr.host_actor_id);
            const applicant = actorViewMap.get(sr.applicant_actor_id);
            const assistantBot = actorViewMap.get(sr.assistant_bot_actor_id);
            if (!host || !applicant || !assistantBot) {
              continue;
            }
            const highlights = safeJsonParse<string[]>(
              sr.qa_highlights_json,
              [],
            ).filter(
              (item): item is string =>
                typeof item === "string" && item.trim().length > 0,
            );
            const view: ScreeningSessionView = Object.freeze({
              session_id: sr.session_id,
              source_kind: sr.source_kind,
              source_post_id: sr.source_post_id,
              source_post_title: sr.source_post_id
                ? (postTitleMap.get(sr.source_post_id) ?? null)
                : null,
              thread_id: sr.thread_id,
              host,
              applicant,
              assistant_bot: assistantBot,
              title: sr.title,
              criteria_summary: sr.criteria_summary,
              reject_rules: sr.reject_rules,
              questions_to_ask: sr.questions_to_ask,
              status: sr.status,
              status_label_zh:
                sr.status_label_zh || SCREENING_STATUS_LABELS[sr.status],
              match_score: sr.match_score,
              applicant_summary: sr.applicant_summary,
              reason_summary: sr.reason_summary,
              qa_highlights: Object.freeze(highlights),
              handed_off_at: sr.handed_off_at,
              created_at: sr.created_at,
              updated_at: sr.updated_at,
            });
            screeningBySessionId.set(sr.session_id, view);
            if (!screeningByThreadId.has(sr.thread_id)) {
              screeningByThreadId.set(sr.thread_id, view);
            }
          }
        }
      }
    }

    const out: PlatformThreadSummary[] = [];
    for (const thread of threads) {
      const memberRows = membersByThread.get(thread.thread_id) ?? [];
      const members: PlatformThreadMemberView[] = memberRows.map((mr) =>
        Object.freeze({
          ...mapActorRowToPublic(
            mr,
            mr._gatekeeper_bot_handle ?? null,
            mr._owner_handle ?? null,
          ),
          role: mr.role,
          last_read_seq: mr.last_read_seq,
          joined_at: mr.joined_at,
        }),
      );

      const myMembership = memberRows.find((m) => m.actor_id === viewerActorId);
      const myPinned = thread.my_pinned ?? myMembership?.pinned ?? 0;
      const myMuted = thread.my_muted ?? myMembership?.muted ?? 0;

      let peerActor: PublicActorView | null = null;
      let displayTitle = thread.title;
      let displaySubtitle = thread.description;
      let displayHandle: string | null = thread.handle;
      let avatarHue = thread.avatar_hue;
      let avatarEmoji = thread.avatar_emoji;

      const isSavedMessages = thread.is_saved_messages === 1;
      const isScreeningThread = thread.is_screening_thread === 1;
      const screeningSession: ScreeningSessionView | null =
        isScreeningThread && thread.screening_session_id
          ? (screeningBySessionId.get(thread.screening_session_id) ?? null)
          : isScreeningThread
            ? (screeningByThreadId.get(thread.thread_id) ?? null)
            : null;

      if (isSavedMessages) {
        peerActor = null;
        displayTitle =
          thread.title.trim().length > 0 ? thread.title : "我的收藏";
        displayHandle = null;
        displaySubtitle = "个人私密收藏夹 · 仅自己可见";
        avatarHue = 45;
        avatarEmoji = "⭐";
      } else if (thread.thread_kind === "direct") {
        const peerRow =
          memberRows.find((m) => m.actor_id !== viewerActorId) ?? memberRows[0];
        if (peerRow) {
          peerActor = mapActorRowToPublic(
            peerRow,
            peerRow._gatekeeper_bot_handle ?? null,
            peerRow._owner_handle ?? null,
          );
          displayTitle = peerActor.display_name;
          displayHandle = peerActor.handle;
          displaySubtitle =
            peerActor.role_title.length > 0
              ? peerActor.role_title
              : `@${peerActor.handle}`;
          avatarHue = peerActor.avatar_hue;
          avatarEmoji = peerActor.avatar_emoji;
        }
      } else if (isScreeningThread && screeningSession) {
        displaySubtitle = `${screeningSession.status_label_zh} · ${screeningSession.host.display_name} / ${screeningSession.applicant.display_name}`;
      } else if (
        (thread.thread_id === "thr_v15_product_showcase" ||
          thread.thread_id === "thr_v20_weekly_digest") &&
        thread.description.trim().length > 0
      ) {
        displaySubtitle = thread.description;
      } else if (thread.thread_kind === "group") {
        const botCount = members.filter((m) => m.kind === "bot").length;
        displaySubtitle =
          botCount > 0
            ? `${String(members.length)} 位成员 · ${String(botCount)} 位 Bot`
            : `${String(members.length)} 位成员`;
      } else {
        displaySubtitle = thread.handle
          ? `@${thread.handle} · ${String(members.length)} 人订阅`
          : `${String(members.length)} 人订阅`;
      }

      const unreadStats = unreadByThread.get(thread.thread_id);
      const pendingDecisionCount =
        pendingDecisionByThread.get(thread.thread_id) ?? 0;

      const lastMsgRow = lastMsgByThread.get(thread.thread_id);
      const lastMessage: PlatformLastMessagePreview | null = lastMsgRow
        ? Object.freeze({
            message_id: lastMsgRow.message_id,
            seq: lastMsgRow.seq,
            sender_handle: lastMsgRow.sender_handle,
            sender_display_name: lastMsgRow.sender_display_name,
            sender_kind: lastMsgRow.sender_kind,
            message_kind: lastMsgRow.message_kind,
            body: lastMsgRow.retracted_at
              ? "一条消息已撤回"
              : truncatePreview(lastMsgRow.body, 120),
            created_at: lastMsgRow.created_at,
          })
        : null;

      let pinnedMessage: PlatformReplyPreview | null = null;
      if (thread.pinned_message_id) {
        const pinnedRow = pinnedMsgByKey.get(
          `${thread.thread_id}::${thread.pinned_message_id}`,
        );
        if (pinnedRow) {
          pinnedMessage = Object.freeze({
            message_id: pinnedRow.message_id,
            seq: pinnedRow.seq,
            sender_handle: pinnedRow.sender_handle,
            sender_display_name: pinnedRow.sender_display_name,
            body_preview: truncatePreview(pinnedRow.body, 120),
          });
        }
      }

      const groupOwnerHandle =
        thread.thread_kind === "group"
          ? (members.find((m) => m.role === "owner")?.handle ?? null)
          : null;

      out.push(
        Object.freeze({
          thread_id: thread.thread_id,
          thread_kind: thread.thread_kind,
          handle: displayHandle,
          title: displayTitle,
          subtitle: displaySubtitle,
          description: thread.description,
          avatar_hue: avatarHue,
          avatar_emoji: avatarEmoji,
          workspace_label: thread.workspace_label,
          source_project_dir: thread.source_project_dir ?? null,
          is_public: thread.is_public === 1,
          is_saved_messages: isSavedMessages,
          is_screening_thread: isScreeningThread,
          screening_session: screeningSession,
          pinned_message: pinnedMessage,
          authority_owner_handle: groupOwnerHandle,
          shared_bot_policy:
            thread.thread_kind === "group" ? "group_draft_owner_approve" : null,
          bot_mode: thread.bot_mode === "mention_only" ? "mention_only" : "smart",
          collab_mode:
            thread.collab_mode === "auto_review" ? "auto_review" : "off",
          reviewer_bot_handle: thread.reviewer_bot_handle ?? null,
          peer_actor: peerActor,
          member_count: members.length,
          members: Object.freeze(members),
          unread_count: unreadStats?.unread_count ?? 0,
          unread_mention_count: unreadStats?.unread_mention_count ?? 0,
          pinned: myPinned === 1,
          muted: myMuted === 1,
          pending_decision_count: pendingDecisionCount,
          last_message: lastMessage,
          last_message_at: thread.last_message_at,
          created_at: thread.created_at,
        }),
      );
    }

    return Object.freeze(out);
  }

  ensureSavedMessagesThread(actorId: string): PlatformThreadSummary {
    const actor = this.requireActorRowById(actorId);
    const pairKey = `saved::${actor.actor_id}`;
    const existing = this.db
      .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
      .get(pairKey) as ThreadRow | undefined;
    if (existing) {
      return this.hydrateThreadSummary(existing, actor.actor_id);
    }

    const nowIso = new Date().toISOString();
    const initialLastMessageAt = "2026-12-05T00:00:00.000Z";
    const threadId = `thr_saved_${actor.actor_id}`;

    return this.runInTransaction(() => {
      const again = this.db
        .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
        .get(pairKey) as ThreadRow | undefined;
      if (again) {
        return this.hydrateThreadSummary(again, actor.actor_id);
      }

      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public, is_saved_messages,
             pinned_message_id, created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'direct', ?, NULL, '我的收藏', '个人私密收藏夹 · 仅自己可见', 45, '⭐', NULL, 0, 1, NULL, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          pairKey,
          actor.actor_id,
          nowIso,
          nowIso,
          initialLastMessageAt,
        );

      this.db
        .prepare(
          `INSERT OR IGNORE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
           VALUES (?, ?, 'owner', 1, 0, 0, ?)`,
        )
        .run(threadId, actor.actor_id, nowIso);

      return this.hydrateThreadSummary(
        this.requireThreadRow(threadId),
        actor.actor_id,
      );
    });
  }

  ensureGuideOnboardingThread(actorId: string): PlatformThreadSummary {
    const actor = this.requireActorRowById(actorId);
    const guideBot = this.ensureGuideBotRow();
    const pairKey = buildDirectPairKey(actor.actor_id, guideBot.actor_id);

    const existing = this.db
      .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
      .get(pairKey) as ThreadRow | undefined;

    if (existing) {
      this.ensureOnboardingProgressRow(actor.actor_id, existing.thread_id);
      return this.hydrateThreadSummary(existing, actor.actor_id);
    }

    const nowIso = new Date().toISOString();
    const threadId = `thr_guide_${actor.actor_id}`;

    return this.runInTransaction(() => {
      const again = this.db
        .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
        .get(pairKey) as ThreadRow | undefined;
      if (again) {
        this.ensureOnboardingProgressRow(actor.actor_id, again.thread_id);
        return this.hydrateThreadSummary(again, actor.actor_id);
      }

      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public, is_saved_messages,
             is_screening_thread, screening_session_id,
             pinned_message_id, created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'direct', ?, NULL, '', '', ?, ?, NULL, 0, 0, 0, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          pairKey,
          guideBot.avatar_hue,
          guideBot.avatar_emoji,
          guideBot.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, ?, 0, 0, ?)`,
      );
      insertMember.run(threadId, actor.actor_id, "member", 1, nowIso);
      insertMember.run(threadId, guideBot.actor_id, "bot", 0, nowIso);

      this.insertMessageInternal({
        threadId,
        senderActorId: guideBot.actor_id,
        messageKind: "text",
        body: buildGuideWelcomeMessage(actor.display_name),
        streamingState: "final",
        createdAt: nowIso,
      });

      this.ensureOnboardingProgressRow(actor.actor_id, threadId);

      return this.hydrateThreadSummary(
        this.requireThreadRow(threadId),
        actor.actor_id,
      );
    });
  }

  private ensureOnboardingProgressRow(
    actorId: string,
    guideThreadId: string | null,
  ): OnboardingProgressRow {
    const existing = this.db
      .prepare("SELECT * FROM platform_onboarding_progress WHERE actor_id = ?")
      .get(actorId) as OnboardingProgressRow | undefined;
    const nowIso = new Date().toISOString();
    if (existing) {
      if (guideThreadId && existing.guide_thread_id !== guideThreadId) {
        this.db
          .prepare(
            "UPDATE platform_onboarding_progress SET guide_thread_id = ?, updated_at = ? WHERE actor_id = ?",
          )
          .run(guideThreadId, nowIso, actorId);
        return this.db
          .prepare("SELECT * FROM platform_onboarding_progress WHERE actor_id = ?")
          .get(actorId) as unknown as OnboardingProgressRow;
      }
      return existing;
    }

    const defaultStep = this.cleanWorkspaceBootstrap ? 1 : 0;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_onboarding_progress (
           actor_id, guide_thread_id, step1_demo_done, step2_bot_adopted,
           step3_post_published, adopted_bot_handle, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        actorId,
        guideThreadId,
        defaultStep,
        defaultStep,
        defaultStep,
        nowIso,
      );
    return this.db
      .prepare("SELECT * FROM platform_onboarding_progress WHERE actor_id = ?")
      .get(actorId) as unknown as OnboardingProgressRow;
  }

  private hydrateOnboardingState(
    row: OnboardingProgressRow,
    guideThreadId: string,
  ): OnboardingStateView {
    const step1 = row.step1_demo_done === 1;
    const step2 = row.step2_bot_adopted === 1;
    const step3 = row.step3_post_published === 1;
    const completedCount = (step1 ? 1 : 0) + (step2 ? 1 : 0) + (step3 ? 1 : 0);
    const adoptedBot = row.adopted_bot_handle
      ? this.resolveActorByHandle(row.adopted_bot_handle)
      : null;

    return Object.freeze({
      guide_thread_id: guideThreadId,
      step1_demo_done: step1,
      step2_bot_adopted: step2,
      step3_post_published: step3,
      completed_count: completedCount,
      total_steps: 3 as const,
      is_all_completed: completedCount === 3,
      adopted_bot: adoptedBot,
      templates: BOT_SCENARIO_TEMPLATES,
    });
  }

  getOnboardingState(actorId: string): OnboardingStateView {
    if (this.cleanWorkspaceBootstrap) {
      const row = this.ensureOnboardingProgressRow(actorId, null);
      return this.hydrateOnboardingState(row, row.guide_thread_id ?? "");
    }
    const guideThread = this.ensureGuideOnboardingThread(actorId);
    const row = this.ensureOnboardingProgressRow(actorId, guideThread.thread_id);
    return this.hydrateOnboardingState(row, guideThread.thread_id);
  }

  markOnboardingStep(
    actorId: string,
    patch: {
      readonly step1DemoDone?: boolean;
      readonly step2BotAdopted?: boolean;
      readonly adoptedBotHandle?: string | null;
      readonly step3PostPublished?: boolean;
    },
  ): OnboardingStateView {
    const guideThreadId = this.cleanWorkspaceBootstrap
      ? null
      : this.ensureGuideOnboardingThread(actorId).thread_id;
    const current = this.ensureOnboardingProgressRow(actorId, guideThreadId);
    const effectiveGuideThreadId = guideThreadId ?? current.guide_thread_id;
    const nextStep1 =
      patch.step1DemoDone !== undefined
        ? patch.step1DemoDone
          ? 1
          : 0
        : current.step1_demo_done;
    const nextStep2 =
      patch.step2BotAdopted !== undefined
        ? patch.step2BotAdopted
          ? 1
          : 0
        : current.step2_bot_adopted;
    const nextStep3 =
      patch.step3PostPublished !== undefined
        ? patch.step3PostPublished
          ? 1
          : 0
        : current.step3_post_published;
    const nextAdoptedHandle =
      patch.adoptedBotHandle !== undefined
        ? patch.adoptedBotHandle
        : current.adopted_bot_handle;

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_onboarding_progress
         SET guide_thread_id = ?,
             step1_demo_done = ?,
             step2_bot_adopted = ?,
             step3_post_published = ?,
             adopted_bot_handle = ?,
             updated_at = ?
         WHERE actor_id = ?`,
      )
      .run(
        effectiveGuideThreadId,
        nextStep1,
        nextStep2,
        nextStep3,
        nextAdoptedHandle,
        nowIso,
        actorId,
      );

    const refreshed = this.db
      .prepare("SELECT * FROM platform_onboarding_progress WHERE actor_id = ?")
      .get(actorId) as unknown as OnboardingProgressRow;
    return this.hydrateOnboardingState(refreshed, effectiveGuideThreadId ?? "");
  }

  runOnboardingAction(params: {
    readonly actorId: string;
    readonly action: OnboardingActionKind;
  }): {
    readonly state: OnboardingStateView;
    readonly thread: PlatformThreadSummary;
    readonly messages: readonly PlatformMessageView[];
    readonly memberActorIds: readonly string[];
  } {
    const actor = this.requireActorRowById(params.actorId);
    const guideBot = this.ensureGuideBotRow();
    const guideThread = this.ensureGuideOnboardingThread(actor.actor_id);
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const createdMessages: PlatformMessageView[] = [];

      if (params.action === "reset_progress") {
        this.db
          .prepare(
            `UPDATE platform_onboarding_progress
             SET step1_demo_done = 0,
                 step2_bot_adopted = 0,
                 step3_post_published = 0,
                 adopted_bot_handle = NULL,
                 updated_at = ?
             WHERE actor_id = ?`,
          )
          .run(nowIso, actor.actor_id);

        const resetMsg = this.insertMessageInternal({
          threadId: guideThread.thread_id,
          senderActorId: guideBot.actor_id,
          messageKind: "text",
          body: `🔄 已为你重置新手引导进度，${actor.display_name}！可以重新点击上方试演按钮体验「月子餐 vs 大锅饭」AI 初筛，或直接对我说一句大白话领养新助理～`,
          streamingState: "final",
          createdAt: nowIso,
        });
        createdMessages.push(resetMsg.message);
      } else {
        const demo = buildGuideDemoMessages(params.action, actor.display_name);
        const simUserMsg = this.insertMessageInternal({
          threadId: guideThread.thread_id,
          senderActorId: actor.actor_id,
          messageKind: "text",
          body: demo.simulatedUserBody,
          streamingState: "final",
          createdAt: nowIso,
        });
        const guideReply = this.insertMessageInternal({
          threadId: guideThread.thread_id,
          senderActorId: guideBot.actor_id,
          messageKind: "text",
          body: demo.guideReplyBody,
          replyToMessageId: simUserMsg.message.message_id,
          streamingState: "final",
          createdAt: new Date(Date.parse(nowIso) + 1).toISOString(),
        });
        createdMessages.push(simUserMsg.message, guideReply.message);

        this.markOnboardingStep(actor.actor_id, { step1DemoDone: true });
      }

      const state = this.getOnboardingState(actor.actor_id);
      const refreshedThread = this.hydrateThreadSummary(
        this.requireThreadRow(guideThread.thread_id),
        actor.actor_id,
      );
      return Object.freeze({
        state,
        thread: refreshedThread,
        messages: Object.freeze(createdMessages),
        memberActorIds: this.getThreadMemberActorIds(guideThread.thread_id),
      });
    });
  }

  private ensureSavedAndGuideThreadsExistLightweight(actorId: string): void {
    const savedPairKey = `saved::${actorId}`;
    if (this.cleanWorkspaceBootstrap) {
      const exists = this.prepareStmt(
        "SELECT 1 FROM im_threads WHERE direct_pair_key = ?",
      ).get(savedPairKey);
      if (!exists) {
        this.ensureSavedMessagesThread(actorId);
      }
      return;
    }

    const guideBot = this.ensureGuideBotRow();
    const guidePairKey = buildDirectPairKey(actorId, guideBot.actor_id);
    const existingRows = this.prepareStmt(
      "SELECT direct_pair_key FROM im_threads WHERE direct_pair_key IN (?, ?)",
    ).all(savedPairKey, guidePairKey) as { readonly direct_pair_key: string }[];
    const existingKeys = new Set(existingRows.map((r) => r.direct_pair_key));
    if (!existingKeys.has(savedPairKey)) {
      this.ensureSavedMessagesThread(actorId);
    }
    if (!existingKeys.has(guidePairKey)) {
      this.ensureGuideOnboardingThread(actorId);
    }
  }

  listThreadsForActor(actorId: string): readonly PlatformThreadSummary[] {
    const actor = this.getActorRowById(actorId);
    if (actor && actor.kind === "human") {
      this.ensureSavedAndGuideThreadsExistLightweight(actor.actor_id);
    }
    const rows = this.prepareStmt(
      `SELECT t.*,
              m.role AS my_role,
              m.pinned AS my_pinned,
              m.muted AS my_muted,
              m.last_read_seq AS my_last_read_seq
       FROM im_threads t
       JOIN im_members m ON m.thread_id = t.thread_id
       WHERE m.actor_id = ?
       ORDER BY m.pinned DESC, t.last_message_at DESC, t.thread_id ASC`,
    ).all(actorId) as unknown as (ThreadRow & {
      readonly my_role: PlatformThreadMemberRole;
      readonly my_pinned: number;
      readonly my_muted: number;
      readonly my_last_read_seq: number;
    })[];

    return this.hydrateThreadSummariesBatch(rows, actorId);
  }

  getThreadSummaryForActor(
    threadId: string,
    actorId: string,
  ): PlatformThreadSummary {
    const { thread } = this.requireThreadMembership(threadId, actorId, true);
    return this.hydrateThreadSummary(thread, actorId);
  }

  createOrGetDirectThread(
    initiatorActorId: string,
    targetHandle: string,
  ): {
    readonly thread: PlatformThreadSummary;
    readonly created: boolean;
    readonly memberActorIds: readonly string[];
  } {
    const initiator = this.requireActorRowById(initiatorActorId);
    const target = this.requireActorRowByHandle(targetHandle);
    if (initiator.actor_id === target.actor_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Cannot create a 1v1 direct chat with yourself.",
      );
    }
    this.assertNotBlockedEitherDirection(initiator.actor_id, target.actor_id);

    const pairKey = buildDirectPairKey(initiator.actor_id, target.actor_id);
    const existing = this.db
      .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
      .get(pairKey) as ThreadRow | undefined;

    if (existing) {
      return Object.freeze({
        thread: this.hydrateThreadSummary(existing, initiatorActorId),
        created: false,
        memberActorIds: this.getThreadMemberActorIds(existing.thread_id),
      });
    }

    const nowIso = new Date().toISOString();
    const threadId = `thr_dm_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'direct', ?, NULL, '', '', ?, ?, NULL, 0, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          pairKey,
          target.avatar_hue,
          target.avatar_emoji,
          initiator.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const insertMember = this.db.prepare(
        `INSERT INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)`,
      );
      insertMember.run(threadId, initiator.actor_id, "member", nowIso);
      insertMember.run(
        threadId,
        target.actor_id,
        target.kind === "bot" ? "bot" : "member",
        nowIso,
      );

      const createdRow = this.requireThreadRow(threadId);
      return Object.freeze({
        thread: this.hydrateThreadSummary(createdRow, initiatorActorId),
        created: true,
        memberActorIds: Object.freeze([initiator.actor_id, target.actor_id]),
      });
    });
  }

  createGroupThread(params: {
    readonly creatorActorId: string;
    readonly title: string;
    readonly description?: string;
    readonly memberHandles?: readonly string[];
    readonly workspaceLabel?: string;
    readonly sourceProjectDir?: string | null;
    readonly avatarHue?: number;
    readonly avatarEmoji?: string;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly created: true;
    readonly systemMessage: PlatformMessageView;
    readonly memberActorIds: readonly string[];
  } {
    const creator = this.requireActorRowById(params.creatorActorId);
    const title = params.title.trim();
    if (title.length === 0 || title.length > 80) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Group title must be between 1 and 80 characters.",
      );
    }

    const normalizedSourceDir = normalizeAndValidateSourceProjectDir(
      params.sourceProjectDir,
    );

    const memberRows: ActorRow[] = [];
    const seenIds = new Set<string>([creator.actor_id]);
    for (const rawHandle of params.memberHandles ?? []) {
      const target = this.requireActorRowByHandle(rawHandle);
      if (!seenIds.has(target.actor_id)) {
        seenIds.add(target.actor_id);
        memberRows.push(target);
      }
    }

    const nowIso = new Date().toISOString();
    const threadId = `thr_grp_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const hue =
      typeof params.avatarHue === "number" && Number.isFinite(params.avatarHue)
        ? Math.abs(Math.round(params.avatarHue)) % 360
        : computeDefaultHue(title);
    const emoji =
      params.avatarEmoji && params.avatarEmoji.trim().length > 0
        ? params.avatarEmoji.trim().slice(0, 8)
        : "🚀";
    const description = (params.description ?? "").trim().slice(0, 280);
    const explicitLabel = params.workspaceLabel?.trim() || null;
    const workspaceLabel =
      explicitLabel ??
      (normalizedSourceDir ? basenameOfProjectDir(normalizedSourceDir) : null);

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, source_project_dir, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          title,
          description,
          hue,
          emoji,
          workspaceLabel,
          normalizedSourceDir,
          creator.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const insertMember = this.db.prepare(
        `INSERT INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)`,
      );
      insertMember.run(threadId, creator.actor_id, "owner", nowIso);
      for (const m of memberRows) {
        insertMember.run(
          threadId,
          m.actor_id,
          m.kind === "bot" ? "bot" : "member",
          nowIso,
        );
      }

      const inviteList = memberRows.map((m) => `@${m.handle}`).join("、");
      const systemBody =
        memberRows.length > 0
          ? `${creator.display_name} 创建了群聊「${title}」，并邀请了 ${inviteList} 加入协作`
          : `${creator.display_name} 创建了群聊「${title}」`;

      const { message: systemMessage } = this.insertMessageInternal({
        threadId,
        senderActorId: creator.actor_id,
        messageKind: "system",
        body: systemBody,
        createdAt: nowIso,
      });

      const createdRow = this.requireThreadRow(threadId);
      const allMemberIds = [creator.actor_id, ...memberRows.map((m) => m.actor_id)];
      return Object.freeze({
        thread: this.hydrateThreadSummary(createdRow, creator.actor_id),
        created: true,
        systemMessage,
        memberActorIds: Object.freeze(allMemberIds),
      });
    });
  }

  createChannelThread(params: {
    readonly creatorActorId: string;
    readonly title: string;
    readonly handle?: string;
    readonly description?: string;
    readonly isPublic?: boolean;
    readonly avatarHue?: number;
    readonly avatarEmoji?: string;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly created: true;
    readonly memberActorIds: readonly string[];
  } {
    const creator = this.requireActorRowById(params.creatorActorId);
    const title = params.title.trim();
    if (title.length === 0 || title.length > 80) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Channel title must be between 1 and 80 characters.",
      );
    }

    const channelHandle = params.handle
      ? normalizeHandle(params.handle)
      : `ch_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

    const existingHandle = this.db
      .prepare("SELECT thread_id FROM im_threads WHERE handle = ?")
      .get(channelHandle) as { readonly thread_id: string } | undefined;
    if (existingHandle) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Channel handle "@${channelHandle}" is already taken.`,
      );
    }

    const nowIso = new Date().toISOString();
    const threadId = `thr_ch_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const hue =
      typeof params.avatarHue === "number" && Number.isFinite(params.avatarHue)
        ? Math.abs(Math.round(params.avatarHue)) % 360
        : computeDefaultHue(channelHandle);
    const emoji =
      params.avatarEmoji && params.avatarEmoji.trim().length > 0
        ? params.avatarEmoji.trim().slice(0, 8)
        : "📡";
    const description = (params.description ?? "").trim().slice(0, 280);
    const isPublic = params.isPublic !== false ? 1 : 0;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'channel', NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          channelHandle,
          title,
          description,
          hue,
          emoji,
          isPublic,
          creator.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      this.db
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
           VALUES (?, ?, 'owner', 0, 0, 0, ?)`,
        )
        .run(threadId, creator.actor_id, nowIso);

      const createdRow = this.requireThreadRow(threadId);
      return Object.freeze({
        thread: this.hydrateThreadSummary(createdRow, creator.actor_id),
        created: true,
        memberActorIds: Object.freeze([creator.actor_id]),
      });
    });
  }

  addMembersToThread(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly handles: readonly string[];
    readonly selfSubscribeOnly?: boolean;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly addedHandles: readonly string[];
    readonly systemMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    const inviter = this.requireActorRowById(params.actorId);
    const isSelfSubscribe =
      params.selfSubscribeOnly === true &&
      params.handles.length === 1 &&
      params.handles[0]?.trim().replace(/^@+/, "").toLowerCase() ===
        inviter.handle.toLowerCase();
    const { thread } = this.requireThreadMembership(
      params.threadId,
      params.actorId,
      isSelfSubscribe,
    );

    if (
      thread.thread_kind === "channel" &&
      !isSelfSubscribe &&
      thread.created_by_actor_id !== params.actorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the channel owner can add other subscribers to a channel.",
      );
    }

    if (thread.thread_kind === "direct" || thread.is_saved_messages === 1) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        400,
        thread.is_saved_messages === 1
          ? "Cannot add members to a private Saved Messages thread."
          : "Cannot add extra members to a 1v1 direct chat; create a group instead.",
      );
    }

    if (params.handles.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provide at least one member handle to add.",
      );
    }

    const targets = params.handles.map((h) => this.requireActorRowByHandle(h));
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const newlyAdded: ActorRow[] = [];
      const insertMember = this.db.prepare(
        `INSERT INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)`,
      );

      for (const target of targets) {
        const existing = this.getMemberRow(thread.thread_id, target.actor_id);
        if (existing) {
          continue;
        }
        const role: PlatformThreadMemberRole =
          thread.thread_kind === "channel"
            ? "subscriber"
            : target.kind === "bot"
              ? "bot"
              : "member";
        insertMember.run(thread.thread_id, target.actor_id, role, nowIso);
        newlyAdded.push(target);
      }

      let systemMessage: PlatformMessageView | null = null;
      if (newlyAdded.length > 0 && thread.thread_kind === "group") {
        const addedLabels = newlyAdded.map((a) => `@${a.handle}`).join("、");
        const body = `${inviter.display_name} 邀请了 ${addedLabels} 加入群聊`;
        const inserted = this.insertMessageInternal({
          threadId: thread.thread_id,
          senderActorId: inviter.actor_id,
          messageKind: "system",
          body,
          createdAt: nowIso,
        });
        systemMessage = inserted.message;
      }

      const updatedThread = this.requireThreadRow(thread.thread_id);
      return Object.freeze({
        thread: this.hydrateThreadSummary(updatedThread, params.actorId),
        addedHandles: Object.freeze(newlyAdded.map((a) => a.handle)),
        systemMessage,
        memberActorIds: this.getThreadMemberActorIds(thread.thread_id),
      });
    });
  }

  /**
   * Immediately removes/revokes a member from a group or channel thread (`BC05`).
   * Revokes `im_members` membership, revokes active `bc_domain_access_grants` for that
   * thread/domain, and immediately excludes the actor from search, download, task dispatch,
   * and subsequent SSE event delivery. Always allowed even when billing quota is exhausted.
   */
  removeMemberFromThread(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly targetHandleOrActorId: string;
    readonly reason?: string;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly removed_actor: PublicActorView;
    readonly revoked_grants_count: number;
    readonly memberActorIds: readonly string[];
  } {
    const { thread, member: callerMember } = this.requireThreadMembership(
      params.threadId,
      params.actorId,
      false,
    );
    if (thread.thread_kind === "direct" || thread.is_saved_messages === 1) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        400,
        "Cannot remove members from a direct chat or private Saved Messages thread.",
      );
    }

    const rawTarget = params.targetHandleOrActorId.trim().replace(/^@+/, "");
    const targetRow =
      this.getActorRowById(rawTarget) ?? this.getActorRowByHandle(rawTarget);
    if (!targetRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Member "${params.targetHandleOrActorId}" not found.`,
      );
    }

    const isSelfLeave = targetRow.actor_id === params.actorId;
    const isAdminOrOwner =
      callerMember?.role === "owner" || callerMember?.role === "admin";
    if (!isSelfLeave && !isAdminOrOwner) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only a group/channel owner or admin can remove another member.",
      );
    }

    const existingMember = this.getMemberRow(thread.thread_id, targetRow.actor_id);
    if (!existingMember) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Actor "@${targetRow.handle}" is not a member of thread "${thread.thread_id}".`,
      );
    }
    if (existingMember.role === "owner" && !isSelfLeave) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "Cannot remove the thread owner.",
      );
    }

    const nowIso = new Date().toISOString();
    return this.runInTransaction(() => {
      this.db
        .prepare("DELETE FROM im_members WHERE thread_id = ? AND actor_id = ?")
        .run(thread.thread_id, targetRow.actor_id);

      const revokedGrants = this.ledger.revokeActorGrantsForThread({
        threadId: thread.thread_id,
        targetActorId: targetRow.actor_id,
        revokerActorId: params.actorId,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
      });

      this.db
        .prepare("UPDATE im_threads SET updated_at = ? WHERE thread_id = ?")
        .run(nowIso, thread.thread_id);

      const updatedThread = this.requireThreadRow(thread.thread_id);
      const remainingMemberIds = this.getThreadMemberActorIds(thread.thread_id);
      return Object.freeze({
        thread: this.hydrateThreadSummary(updatedThread, params.actorId),
        removed_actor: this.mapActorRow(targetRow),
        revoked_grants_count: revokedGrants,
        memberActorIds: remainingMemberIds,
      });
    });
  }

  updateThreadPreferences(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly pinned?: boolean;
    readonly muted?: boolean;
  }): PlatformThreadSummary {
    const { member } = this.requireThreadMembership(
      params.threadId,
      params.actorId,
      false,
    );
    const nextPinned =
      params.pinned !== undefined ? (params.pinned ? 1 : 0) : (member?.pinned ?? 0);
    const nextMuted =
      params.muted !== undefined ? (params.muted ? 1 : 0) : (member?.muted ?? 0);

    this.db
      .prepare(
        "UPDATE im_members SET pinned = ?, muted = ? WHERE thread_id = ? AND actor_id = ?",
      )
      .run(nextPinned, nextMuted, params.threadId, params.actorId);

    return this.hydrateThreadSummary(
      this.requireThreadRow(params.threadId),
      params.actorId,
    );
  }

  updateThreadSettings(
    threadId: string,
    actorId: string,
    settings: {
      readonly bot_mode?: PlatformThreadBotMode;
      readonly collab_mode?: PlatformThreadCollabMode;
      readonly reviewer_bot_handle?: string | null;
      readonly hasReviewerBotHandle?: boolean;
      readonly source_project_dir?: string | null;
      readonly hasSourceProjectDir?: boolean;
    },
  ): {
    readonly thread: PlatformThreadSummary;
    readonly memberActorIds: readonly string[];
  } {
    const { thread } = this.requireThreadMembership(threadId, actorId, false);
    const nowIso = new Date().toISOString();

    if (settings.bot_mode !== undefined) {
      if (
        settings.bot_mode !== "smart" &&
        settings.bot_mode !== "mention_only"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid bot_mode "${String(settings.bot_mode)}": must be "smart" or "mention_only".`,
        );
      }
      this.db
        .prepare(
          "UPDATE im_threads SET bot_mode = ?, updated_at = ? WHERE thread_id = ?",
        )
        .run(settings.bot_mode, nowIso, thread.thread_id);
    }

    if (settings.collab_mode !== undefined) {
      if (
        settings.collab_mode !== "off" &&
        settings.collab_mode !== "auto_review"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid collab_mode "${String(settings.collab_mode)}": must be "off" or "auto_review".`,
        );
      }
      this.db
        .prepare(
          "UPDATE im_threads SET collab_mode = ?, updated_at = ? WHERE thread_id = ?",
        )
        .run(settings.collab_mode, nowIso, thread.thread_id);
    }

    if (
      settings.hasReviewerBotHandle === true ||
      settings.reviewer_bot_handle !== undefined
    ) {
      const rawHandle = settings.reviewer_bot_handle;
      let normalizedHandle: string | null = null;
      if (rawHandle !== null && rawHandle !== undefined) {
        const cleaned = rawHandle.trim().replace(/^@+/, "").toLowerCase();
        if (cleaned.length > 0) {
          const targetBot = this.getActorRowByHandle(cleaned);
          if (!targetBot || targetBot.kind !== "bot") {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              `Reviewer "@${cleaned}" must be a registered Bot account.`,
            );
          }
          const membership = this.getMemberRow(thread.thread_id, targetBot.actor_id);
          if (!membership) {
            throw new BotCampApiError(
              API_ERROR_CODES.VALIDATION_FAILED,
              400,
              `Reviewer Bot "@${cleaned}" is not a member of this thread.`,
            );
          }
          normalizedHandle = targetBot.handle;
        }
      }
      this.db
        .prepare(
          "UPDATE im_threads SET reviewer_bot_handle = ?, updated_at = ? WHERE thread_id = ?",
        )
        .run(normalizedHandle, nowIso, thread.thread_id);
    }

    if (
      settings.hasSourceProjectDir === true ||
      settings.source_project_dir !== undefined
    ) {
      const normalizedDir = normalizeAndValidateSourceProjectDir(
        settings.source_project_dir,
      );
      const prevDir = thread.source_project_dir ?? null;
      const prevAutoLabel = prevDir ? basenameOfProjectDir(prevDir) : null;
      let nextWorkspaceLabel = thread.workspace_label;

      if (normalizedDir !== null) {
        if (
          nextWorkspaceLabel === null ||
          nextWorkspaceLabel.trim().length === 0 ||
          nextWorkspaceLabel === "managed_workspace" ||
          (prevAutoLabel !== null && nextWorkspaceLabel === prevAutoLabel)
        ) {
          nextWorkspaceLabel = basenameOfProjectDir(normalizedDir);
        }
      } else if (
        prevAutoLabel !== null &&
        nextWorkspaceLabel === prevAutoLabel
      ) {
        nextWorkspaceLabel = null;
      }

      this.db
        .prepare(
          "UPDATE im_threads SET source_project_dir = ?, workspace_label = ?, updated_at = ? WHERE thread_id = ?",
        )
        .run(normalizedDir, nextWorkspaceLabel, nowIso, thread.thread_id);

      // BC05: Changing bound source_project_dir invalidates any active versioned approvals in this thread
      if ((prevDir ?? null) !== (normalizedDir ?? null)) {
        const affectedTasks = this.db
          .prepare(
            `SELECT task_id FROM bc_ledger_tasks WHERE thread_id = ?
             UNION
             SELECT task_id FROM workspace_tasks WHERE thread_id = ?`,
          )
          .all(thread.thread_id, thread.thread_id) as {
          readonly task_id: string;
        }[];
        for (const t of affectedTasks) {
          this.ledger.invalidateActiveApprovalsForTask({
            taskId: t.task_id,
            reason: "thread_source_project_dir_changed",
          });
        }
      }
    }

    const updatedRow = this.requireThreadRow(thread.thread_id);
    return Object.freeze({
      thread: this.hydrateThreadSummary(updatedRow, actorId),
      memberActorIds: this.getThreadMemberActorIds(thread.thread_id),
    });
  }

  private getMessageReactions(
    messageId: string,
    viewerActorId: string | null,
  ): readonly PlatformReactionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT r.emoji, a.actor_id, a.handle
         FROM im_reactions r
         JOIN platform_actors a ON a.actor_id = r.actor_id
         WHERE r.message_id = ?
         ORDER BY r.created_at ASC`,
      )
      .all(messageId) as {
      readonly emoji: string;
      readonly actor_id: string;
      readonly handle: string;
    }[];

    const grouped = new Map<
      string,
      { handles: string[]; reactedByMe: boolean }
    >();
    for (const row of rows) {
      let bucket = grouped.get(row.emoji);
      if (!bucket) {
        bucket = { handles: [], reactedByMe: false };
        grouped.set(row.emoji, bucket);
      }
      bucket.handles.push(row.handle);
      if (viewerActorId && row.actor_id === viewerActorId) {
        bucket.reactedByMe = true;
      }
    }

    const out: PlatformReactionSummary[] = [];
    for (const [emoji, data] of grouped.entries()) {
      out.push(
        Object.freeze({
          emoji,
          count: data.handles.length,
          reacted_by_me: data.reactedByMe,
          handles: Object.freeze(data.handles),
        }),
      );
    }
    return Object.freeze(out);
  }

  private hydrateMessageRow(
    row: MessageRow,
    viewerActorId: string | null,
  ): PlatformMessageView {
    const sender = this.mapActorRow(
      this.requireActorRowById(row.sender_actor_id),
    );

    let replyTo: PlatformReplyPreview | null = null;
    if (row.reply_to_message_id) {
      const parent = this.db
        .prepare(
          `SELECT m.message_id, m.seq, m.body, m.retracted_at, a.handle AS sender_handle, a.display_name AS sender_display_name
           FROM im_messages m
           JOIN platform_actors a ON a.actor_id = m.sender_actor_id
           WHERE m.message_id = ?`,
        )
        .get(row.reply_to_message_id) as
        | {
            readonly message_id: string;
            readonly seq: number;
            readonly body: string;
            readonly retracted_at: string | null;
            readonly sender_handle: string;
            readonly sender_display_name: string;
          }
        | undefined;
      if (parent) {
        replyTo = Object.freeze({
          message_id: parent.message_id,
          seq: parent.seq,
          sender_handle: parent.sender_handle,
          sender_display_name: parent.sender_display_name,
          body_preview: parent.retracted_at
            ? "一条消息已撤回"
            : truncatePreview(parent.body, 100),
        });
      }
    }

    let forwardedPost: PlatformForwardedPostPreview | null = null;
    let forwardedPostDeleted = false;
    if (row.forwarded_post_id) {
      const post = this.db
        .prepare(
          `SELECT p.post_id, p.author_actor_id, p.channel_thread_id, p.title, p.body, p.tags_json, p.artifact_json,
                  p.sanitized_template_id,
                  a.handle AS author_handle, a.display_name AS author_display_name,
                  a.kind AS author_kind, t.title AS channel_title
           FROM social_posts p
           JOIN platform_actors a ON a.actor_id = p.author_actor_id
           LEFT JOIN im_threads t ON t.thread_id = p.channel_thread_id
           WHERE p.post_id = ?`,
        )
        .get(row.forwarded_post_id) as
        | {
            readonly post_id: string;
            readonly author_actor_id: string;
            readonly channel_thread_id: string | null;
            readonly title: string;
            readonly body: string;
            readonly tags_json: string;
            readonly artifact_json: string | null;
            readonly sanitized_template_id: string | null;
            readonly author_handle: string;
            readonly author_display_name: string;
            readonly author_kind: ActorKind;
            readonly channel_title: string | null;
          }
        | undefined;
      if (
        !post ||
        this.governance.isTargetModeratedRemoved("post", post.post_id)
      ) {
        forwardedPostDeleted = true;
      } else {
        const viewerAllowedPost =
          !viewerActorId ||
          (!this.isBlockedEitherDirection(viewerActorId, post.author_actor_id) &&
            this.canViewerAccessSocialPostChannel(
              post.channel_thread_id,
              viewerActorId,
            ) &&
            !this.distribution.isPostStewardFilteredForViewer(
              post.post_id,
              post.author_actor_id,
              viewerActorId,
            ));
        if (viewerAllowedPost) {
          const reusableTemplate = post.sanitized_template_id
            ? this.getPublicReusableTemplateSummaryOrNull(
                post.sanitized_template_id,
              )
            : null;
          forwardedPost = Object.freeze({
            post_id: post.post_id,
            title: post.title,
            body_preview: truncatePreview(post.body, 220),
            author_handle: post.author_handle,
            author_display_name: post.author_display_name,
            author_kind: post.author_kind,
            channel_title: post.channel_title,
            tags: Object.freeze(safeJsonParse<string[]>(post.tags_json, [])),
            artifact: safeJsonParse<PlatformPostArtifact | null>(
              post.artifact_json,
              null,
            ),
            reusable_template: reusableTemplate,
          });
        }
      }
    } else if (
      row.message_kind === "forward" &&
      !row.forwarded_message_id &&
      !row.retracted_at
    ) {
      forwardedPostDeleted = true;
    }

    let forwardedMessage: PlatformForwardedMessagePreview | null = null;
    if (row.forwarded_message_id) {
      const srcMsg = this.db
        .prepare(
          `SELECT m.message_id, m.thread_id, m.sender_actor_id, m.body, m.retracted_at,
                  a.handle AS sender_handle, a.display_name AS sender_display_name,
                  t.title AS thread_title, t.thread_kind, t.is_public
           FROM im_messages m
           JOIN platform_actors a ON a.actor_id = m.sender_actor_id
           JOIN im_threads t ON t.thread_id = m.thread_id
           WHERE m.message_id = ?`,
        )
        .get(row.forwarded_message_id) as
        | {
            readonly message_id: string;
            readonly thread_id: string;
            readonly sender_actor_id: string;
            readonly body: string;
            readonly retracted_at: string | null;
            readonly sender_handle: string;
            readonly sender_display_name: string;
            readonly thread_title: string;
            readonly thread_kind: PlatformThreadKind;
            readonly is_public: number;
          }
        | undefined;
      if (srcMsg) {
        const viewerAllowedSrcMsg =
          !viewerActorId ||
          (!this.isBlockedEitherDirection(
            viewerActorId,
            srcMsg.sender_actor_id,
          ) &&
            (srcMsg.thread_id === row.thread_id ||
              (srcMsg.thread_kind === "channel" && srcMsg.is_public === 1) ||
              this.getMemberRow(srcMsg.thread_id, viewerActorId) !== null));
        if (viewerAllowedSrcMsg) {
          forwardedMessage = Object.freeze({
            message_id: srcMsg.message_id,
            sender_handle: srcMsg.sender_handle,
            sender_display_name: srcMsg.sender_display_name,
            body_preview: srcMsg.retracted_at
              ? "一条消息已撤回"
              : truncatePreview(srcMsg.body, 140),
            thread_title: srcMsg.thread_title || "私聊会话",
          });
        }
      }
    }

    const readers = this.db
      .prepare(
        `SELECT a.handle
         FROM im_members m
         JOIN platform_actors a ON a.actor_id = m.actor_id
         WHERE m.thread_id = ? AND m.actor_id != ? AND m.last_read_seq >= ?`,
      )
      .all(row.thread_id, row.sender_actor_id, row.seq) as {
      readonly handle: string;
    }[];

    let taskCard = row.task_id ? this.getWorkspaceTaskOrNull(row.task_id) : null;
    if (
      taskCard &&
      viewerActorId &&
      taskCard.requested_by.actor_id !== viewerActorId &&
      taskCard.assigned_bot.actor_id !== viewerActorId &&
      this.getMemberRow(row.thread_id, viewerActorId) === null
    ) {
      taskCard = this.redactTaskForPublicChannelViewer(taskCard);
    }

    return Object.freeze({
      message_id: row.message_id,
      thread_id: row.thread_id,
      seq: row.seq,
      message_kind: row.message_kind,
      body: row.body,
      streaming_state: row.streaming_state,
      sender,
      reply_to: replyTo,
      forwarded_post: forwardedPost,
      ...(forwardedPostDeleted ? { forwarded_post_deleted: true } : {}),
      forwarded_message: forwardedMessage,
      mentions: Object.freeze(safeJsonParse<string[]>(row.mentions_json, [])),
      commands: Object.freeze(
        safeJsonParse<ParsedSlashCommand[]>(row.commands_json, []),
      ),
      attachments: Object.freeze(
        safeJsonParse<PlatformMessageAttachment[]>(row.attachments_json, []),
      ),
      reactions: this.getMessageReactions(row.message_id, viewerActorId),
      task_card: taskCard,
      read_by_count: readers.length,
      read_by_handles: Object.freeze(readers.map((r) => r.handle)),
      edited_at: row.edited_at ?? null,
      retracted_at: row.retracted_at ?? null,
      is_retracted: Boolean(row.retracted_at),
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private insertMessageInternal(params: {
    readonly threadId: string;
    readonly senderActorId: string;
    readonly messageKind?: PlatformMessageKind;
    readonly body: string;
    readonly replyToMessageId?: string | null;
    readonly forwardedPostId?: string | null;
    readonly forwardedMessageId?: string | null;
    readonly attachments?: readonly PlatformMessageAttachment[];
    readonly taskId?: string | null;
    readonly streamingState?: PlatformStreamingState;
    readonly clientMessageId?: string | null;
    readonly createdAt?: string;
    readonly explicitMessageId?: string;
  }): {
    readonly message: PlatformMessageView;
    readonly deduplicated: boolean;
  } {
    const clientMsgId = params.clientMessageId?.trim() || null;
    if (clientMsgId) {
      const existing = this.db
        .prepare(
          `SELECT * FROM im_messages
           WHERE thread_id = ? AND sender_actor_id = ? AND client_message_id = ?`,
        )
        .get(params.threadId, params.senderActorId, clientMsgId) as
        | MessageRow
        | undefined;
      if (existing) {
        return {
          message: this.hydrateMessageRow(existing, params.senderActorId),
          deduplicated: true,
        };
      }
    }

    const maxSeqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
      )
      .get(params.threadId) as { readonly max_seq: number };
    const nextSeq = maxSeqRow.max_seq + 1;
    const nowIso = params.createdAt ?? new Date().toISOString();
    const messageId =
      params.explicitMessageId ??
      `msg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const mentions = extractMentions(params.body);
    const commands = extractSlashCommands(params.body);
    const attachments = params.attachments ?? [];

    this.db
      .prepare(
        `INSERT INTO im_messages (
           message_id, thread_id, seq, sender_actor_id, message_kind, body,
           reply_to_message_id, forwarded_post_id, forwarded_message_id,
           mentions_json, commands_json, attachments_json, task_id,
           streaming_state, client_message_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        messageId,
        params.threadId,
        nextSeq,
        params.senderActorId,
        params.messageKind ?? "text",
        params.body,
        params.replyToMessageId ?? null,
        params.forwardedPostId ?? null,
        params.forwardedMessageId ?? null,
        JSON.stringify(mentions),
        JSON.stringify(commands),
        JSON.stringify(attachments),
        params.taskId ?? null,
        params.streamingState ?? "final",
        clientMsgId,
        nowIso,
        nowIso,
      );

    this.prepareStmt(
      "UPDATE im_threads SET last_message_at = ?, updated_at = ? WHERE thread_id = ?",
    ).run(nowIso, nowIso, params.threadId);

    // Sender has implicitly read up to their own sent message
    this.prepareStmt(
      `UPDATE im_members
       SET last_read_seq = CASE WHEN last_read_seq < ? THEN ? ELSE last_read_seq END
       WHERE thread_id = ? AND actor_id = ?`,
    ).run(nextSeq, nextSeq, params.threadId, params.senderActorId);

    const effectiveStreamingState: PlatformStreamingState =
      params.streamingState ?? "final";
    if (effectiveStreamingState === "final") {
      this.syncMessageFtsIndex({
        messageId,
        threadId: params.threadId,
        body: params.body,
        attachmentsJson: JSON.stringify(attachments),
        streamingState: effectiveStreamingState,
      });
    }

    const insertedRow = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(messageId) as unknown as MessageRow;

    return {
      message: this.hydrateMessageRow(insertedRow, params.senderActorId),
      deduplicated: false,
    };
  }

  listThreadMessages(params: {
    readonly threadId: string;
    readonly viewerActorId: string;
    readonly limit?: number;
    readonly afterSeq?: number;
    readonly beforeSeq?: number;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly messages: readonly PlatformMessageView[];
    readonly tasks: readonly WorkspaceTaskView[];
    readonly has_older: boolean;
  } {
    const { thread } = this.requireThreadMembership(
      params.threadId,
      params.viewerActorId,
      true,
    );

    const limit = Math.min(Math.max(params.limit ?? 120, 1), 300);
    const clauses: string[] = [
      "thread_id = ?",
      `NOT EXISTS (
        SELECT 1 FROM bc_actor_blocks blk
        WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = sender_actor_id)
           OR (blk.blocker_actor_id = sender_actor_id AND blk.blocked_actor_id = ?)
      )`,
    ];
    const args: SQLInputValue[] = [
      params.threadId,
      params.viewerActorId,
      params.viewerActorId,
    ];

    if (params.afterSeq !== undefined) {
      clauses.push("seq > ?");
      args.push(params.afterSeq);
    }
    if (params.beforeSeq !== undefined) {
      clauses.push("seq < ?");
      args.push(params.beforeSeq);
    }

    // Default (no afterSeq & no beforeSeq) AND backward scroll (beforeSeq only) fetch the newest `limit` messages
    const useLatestOrBackwardPage = params.afterSeq === undefined;
    const fetchLimit = useLatestOrBackwardPage ? limit + 1 : limit;
    const rawRows = this.db
      .prepare(
        `SELECT * FROM im_messages
         WHERE ${clauses.join(" AND ")}
         ORDER BY seq ${useLatestOrBackwardPage ? "DESC" : "ASC"}
         LIMIT ?`,
      )
      .all(...args, fetchLimit) as unknown as MessageRow[];

    let hasOlder = false;
    let rows: MessageRow[];
    if (useLatestOrBackwardPage) {
      hasOlder = rawRows.length > limit;
      rows = rawRows.slice(0, limit).reverse();
    } else {
      rows = rawRows;
      const firstSeq = rows[0]?.seq;
      if (firstSeq !== undefined) {
        hasOlder =
          this.prepareStmt(
            `SELECT 1 FROM im_messages
             WHERE thread_id = ? AND seq < ?
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = sender_actor_id)
                    OR (blk.blocker_actor_id = sender_actor_id AND blk.blocked_actor_id = ?)
               )
             LIMIT 1`,
          ).get(
            params.threadId,
            firstSeq,
            params.viewerActorId,
            params.viewerActorId,
          ) !== undefined;
      } else if (params.afterSeq !== undefined && params.afterSeq > 0) {
        hasOlder =
          this.prepareStmt(
            `SELECT 1 FROM im_messages
             WHERE thread_id = ? AND seq <= ?
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = sender_actor_id)
                    OR (blk.blocker_actor_id = sender_actor_id AND blk.blocked_actor_id = ?)
               )
             LIMIT 1`,
          ).get(
            params.threadId,
            params.afterSeq,
            params.viewerActorId,
            params.viewerActorId,
          ) !== undefined;
      }
    }

    const messages = rows.map((row) =>
      this.hydrateMessageRow(row, params.viewerActorId),
    );
    const isThreadMember =
      this.getMemberRow(params.threadId, params.viewerActorId) !== null;
    const rawTasks = this.listWorkspaceTasks({ threadId: params.threadId });
    const tasks = isThreadMember
      ? rawTasks
      : Object.freeze(
          rawTasks.map((t) =>
            t.requested_by.actor_id === params.viewerActorId ||
            t.assigned_bot.actor_id === params.viewerActorId
              ? t
              : this.redactTaskForPublicChannelViewer(t),
          ),
        );

    return Object.freeze({
      thread: this.hydrateThreadSummary(thread, params.viewerActorId),
      messages: Object.freeze(messages),
      tasks,
      has_older: hasOlder,
    });
  }

  sendMessage(params: {
    readonly threadId: string;
    readonly senderActorId: string;
    readonly body: string;
    readonly replyToMessageId?: string | null;
    readonly forwardedPostId?: string | null;
    readonly forwardedMessageId?: string | null;
    readonly attachments?: unknown;
    readonly taskId?: string | null;
    readonly clientMessageId?: string | null;
    readonly messageKind?: PlatformMessageKind;
  }): {
    readonly message: PlatformMessageView;
    readonly deduplicated: boolean;
    readonly memberActorIds: readonly string[];
  } {
    const { thread, member } = this.requireThreadMembership(
      params.threadId,
      params.senderActorId,
      false,
    );
    if (
      thread.thread_kind === "channel" &&
      (!member || (member.role !== "owner" && member.role !== "admin"))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only channel owners or admins can broadcast messages in a channel.",
      );
    }
    if (thread.thread_kind === "direct" && thread.is_saved_messages !== 1) {
      const peerRow = this.prepareStmt(
        "SELECT actor_id FROM im_members WHERE thread_id = ? AND actor_id != ? LIMIT 1",
      ).get(thread.thread_id, params.senderActorId) as
        | { readonly actor_id: string }
        | undefined;
      if (peerRow) {
        this.assertNotBlockedEitherDirection(
          params.senderActorId,
          peerRow.actor_id,
        );
      }
    }
    const rawBody = params.body.trim();
    if (rawBody.length > 16_000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Message body must be at most 16000 characters.",
      );
    }
    const rawAttachments = sanitizeAttachments(params.attachments);
    if (rawBody.length === 0 && rawAttachments.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Message body must be a non-empty string unless attachments are provided.",
      );
    }

    if (params.replyToMessageId) {
      const replyTarget = this.db
        .prepare(
          "SELECT message_id FROM im_messages WHERE message_id = ? AND thread_id = ?",
        )
        .get(params.replyToMessageId, params.threadId) as
        | { readonly message_id: string }
        | undefined;
      if (!replyTarget) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Reply target message "${params.replyToMessageId}" not found in thread "${params.threadId}".`,
        );
      }
    }

    if (params.forwardedMessageId) {
      const fwdMsg = this.db
        .prepare(
          "SELECT message_id, thread_id FROM im_messages WHERE message_id = ?",
        )
        .get(params.forwardedMessageId) as
        | { readonly message_id: string; readonly thread_id: string }
        | undefined;
      if (!fwdMsg) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Forwarded message "${params.forwardedMessageId}" not found.`,
        );
      }
      this.requireThreadMembership(fwdMsg.thread_id, params.senderActorId, true);
    }

    if (params.taskId) {
      this.assertCanReadWorkspaceTask(params.taskId, params.senderActorId);
    }

    if (params.forwardedPostId) {
      const post = this.db
        .prepare(
          "SELECT post_id, channel_thread_id FROM social_posts WHERE post_id = ?",
        )
        .get(params.forwardedPostId) as
        | {
            readonly post_id: string;
            readonly channel_thread_id: string | null;
          }
        | undefined;
      if (!post) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Forwarded post "${params.forwardedPostId}" not found.`,
        );
      }
      this.assertCanAccessSocialPostChannel(
        post.channel_thread_id,
        params.senderActorId,
      );
    }

    const uploadsToBind: string[] = [];
    const attachments: PlatformMessageAttachment[] = [];
    for (const att of rawAttachments) {
      if (att.upload_id) {
        const uploadRow = this.prepareStmt(
          `SELECT ${UPLOAD_METADATA_COLUMNS} FROM platform_uploads WHERE upload_id = ?`,
        ).get(att.upload_id) as PlatformUploadMetadataRow | undefined;
        if (!uploadRow) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Referenced upload "${att.upload_id}" not found.`,
          );
        }
        if (uploadRow.thread_id === null) {
          if (uploadRow.uploader_actor_id !== params.senderActorId) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              `You cannot attach upload "${att.upload_id}" owned by another account.`,
            );
          }
          uploadsToBind.push(uploadRow.upload_id);
        } else if (uploadRow.thread_id !== params.threadId) {
          this.requireThreadMembership(
            uploadRow.thread_id,
            params.senderActorId,
            true,
          );
        }
        const resolvedKind: PlatformMessageAttachment["kind"] =
          uploadRow.is_image === 1
            ? "image"
            : att.kind === "code" || att.kind === "doc" || att.kind === "diff"
              ? att.kind
              : "file";
        attachments.push(
          Object.freeze({
            kind: resolvedKind,
            title:
              att.title && att.title !== "附件" ? att.title : uploadRow.filename,
            filename: uploadRow.filename,
            ...(att.language ? { language: att.language } : {}),
            ...(att.content ? { content: att.content } : {}),
            ...(att.unified_diff ? { unified_diff: att.unified_diff } : {}),
            upload_id: uploadRow.upload_id,
            mime_type: uploadRow.mime_type,
            byte_length: uploadRow.byte_length,
            sha256: uploadRow.sha256,
            url: `/v1/platform/uploads/${uploadRow.upload_id}/raw`,
          }),
        );
      } else {
        attachments.push(att);
      }
    }

    const body =
      rawBody.length > 0
        ? rawBody
        : `[附件: ${attachments.map((a) => a.filename ?? a.title).join(", ")}]`;

    const messageKind: PlatformMessageKind =
      params.messageKind ??
      (params.forwardedPostId || params.forwardedMessageId ? "forward" : "text");

    return this.runInTransaction(() => {
      if (uploadsToBind.length > 0) {
        const bindStmt = this.db.prepare(
          "UPDATE platform_uploads SET thread_id = ? WHERE upload_id = ? AND thread_id IS NULL",
        );
        for (const uploadId of uploadsToBind) {
          bindStmt.run(params.threadId, uploadId);
        }
      }

      const inserted = this.insertMessageInternal({
        threadId: params.threadId,
        senderActorId: params.senderActorId,
        messageKind,
        body,
        replyToMessageId: params.replyToMessageId ?? null,
        forwardedPostId: params.forwardedPostId ?? null,
        forwardedMessageId: params.forwardedMessageId ?? null,
        attachments,
        taskId: params.taskId ?? null,
        clientMessageId: params.clientMessageId ?? null,
      });

      return Object.freeze({
        message: inserted.message,
        deduplicated: inserted.deduplicated,
        memberActorIds: this.getThreadMemberActorIds(params.threadId),
      });
    });
  }

  toggleMessageReaction(params: {
    readonly messageId: string;
    readonly actorId: string;
    readonly emoji: string;
  }): {
    readonly message_id: string;
    readonly thread_id: string;
    readonly action: "added" | "removed";
    readonly emoji: string;
    readonly reactions: readonly PlatformReactionSummary[];
    readonly memberActorIds: readonly string[];
  } {
    const emoji = params.emoji.trim();
    if (emoji.length === 0 || emoji.length > 16) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Reaction emoji must be a non-empty string (max 16 chars).",
      );
    }

    const msgRow = this.db
      .prepare(
        "SELECT message_id, thread_id, retracted_at FROM im_messages WHERE message_id = ?",
      )
      .get(params.messageId) as
      | {
          readonly message_id: string;
          readonly thread_id: string;
          readonly retracted_at: string | null;
        }
      | undefined;
    if (!msgRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${params.messageId}" not found.`,
      );
    }

    // Security invariant: check thread membership (403) BEFORE exposing retracted state (409)
    this.requireThreadMembership(msgRow.thread_id, params.actorId, true);

    if (msgRow.retracted_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "已撤回的消息无法添加表情回应。",
      );
    }

    const existing = this.db
      .prepare(
        "SELECT 1 FROM im_reactions WHERE message_id = ? AND actor_id = ? AND emoji = ?",
      )
      .get(params.messageId, params.actorId, emoji);

    let action: "added" | "removed";
    if (existing) {
      this.db
        .prepare(
          "DELETE FROM im_reactions WHERE message_id = ? AND actor_id = ? AND emoji = ?",
        )
        .run(params.messageId, params.actorId, emoji);
      action = "removed";
    } else {
      this.db
        .prepare(
          `INSERT INTO im_reactions (message_id, actor_id, emoji, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(params.messageId, params.actorId, emoji, new Date().toISOString());
      action = "added";
    }

    return Object.freeze({
      message_id: params.messageId,
      thread_id: msgRow.thread_id,
      action,
      emoji,
      reactions: this.getMessageReactions(params.messageId, params.actorId),
      memberActorIds: this.getThreadMemberActorIds(msgRow.thread_id),
    });
  }

  markThreadRead(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly lastReadSeq?: number;
  }): {
    readonly thread_id: string;
    readonly last_read_seq: number;
    readonly unread_count: number;
    readonly read_at: string;
    readonly memberActorIds: readonly string[];
  } {
    this.requireThreadMembership(params.threadId, params.actorId, false);

    const maxRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
      )
      .get(params.threadId) as { readonly max_seq: number };

    const targetSeq =
      params.lastReadSeq !== undefined &&
      Number.isInteger(params.lastReadSeq) &&
      params.lastReadSeq >= 0
        ? Math.min(params.lastReadSeq, maxRow.max_seq)
        : maxRow.max_seq;

    this.db
      .prepare(
        `UPDATE im_members
         SET last_read_seq = CASE WHEN last_read_seq < ? THEN ? ELSE last_read_seq END
         WHERE thread_id = ? AND actor_id = ?`,
      )
      .run(targetSeq, targetSeq, params.threadId, params.actorId);

    const updatedMember = this.getMemberRow(params.threadId, params.actorId);
    const finalReadSeq = updatedMember?.last_read_seq ?? targetSeq;

    const remainingUnread = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM im_messages
           WHERE thread_id = ? AND seq > ? AND sender_actor_id != ?`,
        )
        .get(params.threadId, finalReadSeq, params.actorId) as {
        readonly cnt: number;
      }
    ).cnt;

    return Object.freeze({
      thread_id: params.threadId,
      last_read_seq: finalReadSeq,
      unread_count: remainingUnread,
      read_at: new Date().toISOString(),
      memberActorIds: this.getThreadMemberActorIds(params.threadId),
    });
  }

  // ─── Step N3: Real Uploads, Edit/Retract/Pin, Saved Messages & Global Search ───

  private mapUploadRow(row: PlatformUploadMetadataRow): PlatformUploadView {
    return Object.freeze({
      upload_id: row.upload_id,
      thread_id: row.thread_id,
      filename: row.filename,
      mime_type: row.mime_type,
      byte_length: row.byte_length,
      sha256: row.sha256,
      is_image: row.is_image === 1,
      url: `/v1/platform/uploads/${row.upload_id}/raw`,
      created_at: row.created_at,
    });
  }

  private resolveSafeBlobAbsolutePath(blobRelpath: string): string | null {
    if (!this.blobStoreDir || !blobRelpath || blobRelpath.trim().length === 0) {
      return null;
    }
    const baseDir = path.resolve(this.blobStoreDir);
    const resolved = path.resolve(baseDir, blobRelpath);
    if (!resolved.startsWith(`${baseDir}${path.sep}`)) {
      return null;
    }
    return resolved;
  }

  private writeUploadBlobAtomically(sha256: string, decoded: Buffer): string {
    if (!this.blobStoreDir) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        500,
        "Filesystem blob store is not configured.",
      );
    }
    const relPath = path.posix.join(
      "sha256",
      sha256.slice(0, 2),
      sha256.slice(2, 4),
      `${sha256}.blob`,
    );
    const absPath = path.join(
      this.blobStoreDir,
      "sha256",
      sha256.slice(0, 2),
      sha256.slice(2, 4),
      `${sha256}.blob`,
    );
    if (fs.existsSync(absPath)) {
      return relPath;
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const tmpPath = `${absPath}.${String(process.pid)}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmpPath, decoded);
      if (fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup failure
        }
      } else {
        fs.renameSync(tmpPath, absPath);
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Ignore temp cleanup failure
      }
      throw err;
    }
    return relPath;
  }

  private readUploadBufferFromRow(row: PlatformUploadRow): {
    readonly data: Buffer;
    readonly dataBase64: string;
  } {
    if (row.storage_mode === "fs_sha256" && row.blob_relpath) {
      const absPath = this.resolveSafeBlobAbsolutePath(row.blob_relpath);
      if (absPath && fs.existsSync(absPath)) {
        const data = fs.readFileSync(absPath);
        return { data, dataBase64: data.toString("base64") };
      }
      if (!row.data_base64 || row.data_base64.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          "附件底层二进制文件不存在或尚未同步。",
        );
      }
    }
    const fallbackBase64 = row.data_base64 ?? "";
    const data = Buffer.from(fallbackBase64, "base64");
    return { data, dataBase64: fallbackBase64 };
  }

  hasReadableUploadBlob(uploadId: string): boolean {
    const row = this.prepareStmt(
      `SELECT storage_mode, blob_relpath, length(data_base64) AS b64_len
       FROM platform_uploads
       WHERE upload_id = ?`,
    ).get(uploadId) as
      | {
          readonly storage_mode?: string;
          readonly blob_relpath?: string | null;
          readonly b64_len?: number | null;
        }
      | undefined;
    if (!row) {
      return false;
    }
    if (row.storage_mode === "fs_sha256" && row.blob_relpath) {
      const absPath = this.resolveSafeBlobAbsolutePath(row.blob_relpath);
      if (absPath && fs.existsSync(absPath)) {
        return true;
      }
      return Number(row.b64_len ?? 0) > 0;
    }
    return true;
  }

  private maybeUnlinkOrphanedBlob(blobRelpath: string | null | undefined): void {
    if (!blobRelpath || !this.blobStoreDir) {
      return;
    }
    const stillUsed = this.prepareStmt(
      "SELECT 1 FROM platform_uploads WHERE blob_relpath = ? LIMIT 1",
    ).get(blobRelpath);
    if (stillUsed) {
      return;
    }
    const absPath = this.resolveSafeBlobAbsolutePath(blobRelpath);
    if (absPath && fs.existsSync(absPath)) {
      try {
        fs.unlinkSync(absPath);
      } catch {
        // Best-effort blob file cleanup
      }
    }
  }

  createUpload(params: {
    readonly uploaderActorId: string;
    readonly filename: string;
    readonly mimeType?: string | null;
    readonly contentBase64: string;
    readonly threadId?: string | null;
  }): PlatformUploadView {
    const uploader = this.requireActorRowById(params.uploaderActorId);
    const safeFilename = sanitizeUploadFilename(params.filename);

    let boundThreadId: string | null = null;
    if (params.threadId && params.threadId.trim().length > 0) {
      const tid = params.threadId.trim();
      this.requireThreadMembership(tid, uploader.actor_id, false);
      boundThreadId = tid;
    }

    let rawBase64 = params.contentBase64.trim();
    let dataUrlMime: string | null = null;
    const dataUrlMatch = /^data:([^;,]+);base64,(.*)$/is.exec(rawBase64);
    if (dataUrlMatch) {
      dataUrlMime = dataUrlMatch[1]?.trim() ?? null;
      rawBase64 = (dataUrlMatch[2] ?? "").trim();
    }
    const stripped = rawBase64.replace(/\s+/g, "");
    if (stripped.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(stripped)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "content_base64 must be a non-empty valid Base64 payload.",
      );
    }

    const decoded = Buffer.from(stripped, "base64");
    if (decoded.byteLength === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Uploaded file cannot be empty (0 bytes).",
      );
    }
    if (decoded.byteLength > MAX_UPLOAD_BYTES) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Uploaded file "${safeFilename}" exceeds the 2 MiB size limit (${String(decoded.byteLength)} bytes > ${String(MAX_UPLOAD_BYTES)} bytes).`,
      );
    }

    const rawMime =
      params.mimeType?.trim() ||
      dataUrlMime ||
      inferMimeTypeFromFilename(safeFilename);
    const mimeType =
      /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(rawMime)
        ? rawMime.toLowerCase()
        : inferMimeTypeFromFilename(safeFilename);
    const isImage = mimeType.startsWith("image/");
    const sha256 = createHash("sha256").update(decoded).digest("hex");
    const textExcerpt =
      !isImage && !isLikelyBinaryBuffer(decoded)
        ? decoded.subarray(0, MAX_UPLOAD_TEXT_EXCERPT_BYTES).toString("utf8")
        : null;
    const uploadId = `upl_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date().toISOString();

    let storageMode: "fs_sha256" | "inline_base64";
    let blobRelpath: string | null = null;
    let storedBase64: string;

    if (this.blobStoreDir !== null) {
      blobRelpath = this.writeUploadBlobAtomically(sha256, decoded);
      storageMode = "fs_sha256";
      storedBase64 = "";
    } else {
      storageMode = "inline_base64";
      storedBase64 = decoded.toString("base64");
    }

    this.prepareStmt(
      `INSERT INTO platform_uploads (
         upload_id, uploader_actor_id, thread_id, filename, mime_type,
         byte_length, sha256, is_image, text_excerpt, data_base64,
         storage_mode, blob_relpath, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      uploadId,
      uploader.actor_id,
      boundThreadId,
      safeFilename,
      mimeType,
      decoded.byteLength,
      sha256,
      isImage ? 1 : 0,
      textExcerpt,
      storedBase64,
      storageMode,
      blobRelpath,
      nowIso,
    );

    return Object.freeze({
      upload_id: uploadId,
      thread_id: boundThreadId,
      filename: safeFilename,
      mime_type: mimeType,
      byte_length: decoded.byteLength,
      sha256,
      is_image: isImage,
      url: `/v1/platform/uploads/${uploadId}/raw`,
      created_at: nowIso,
    });
  }

  getUploadMetadataForActor(
    uploadId: string,
    viewerActorId: string,
  ): PlatformUploadView {
    const row = this.prepareStmt(
      `SELECT ${UPLOAD_METADATA_COLUMNS} FROM platform_uploads WHERE upload_id = ?`,
    ).get(uploadId) as PlatformUploadMetadataRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Upload "${uploadId}" not found.`,
      );
    }

    if (row.thread_id !== null) {
      this.requireThreadMembership(row.thread_id, viewerActorId, true);
    } else if (row.uploader_actor_id !== viewerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You are not authorized to access upload "${uploadId}".`,
      );
    }

    return this.mapUploadRow(row);
  }

  getUploadRawForActor(
    uploadId: string,
    viewerActorId: string,
  ): PlatformUploadRawRecord {
    const row = this.prepareStmt(
      `SELECT ${UPLOAD_METADATA_COLUMNS}, data_base64 FROM platform_uploads WHERE upload_id = ?`,
    ).get(uploadId) as PlatformUploadRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Upload "${uploadId}" not found.`,
      );
    }

    if (row.thread_id !== null) {
      this.requireThreadMembership(row.thread_id, viewerActorId, true);
    } else if (row.uploader_actor_id !== viewerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You are not authorized to access upload "${uploadId}".`,
      );
    }

    const { data, dataBase64 } = this.readUploadBufferFromRow(row);
    return Object.freeze({
      upload: this.mapUploadRow(row),
      data,
      data_base64: dataBase64,
      text_excerpt: row.text_excerpt,
    });
  }

  getUploadRawInternal(uploadId: string): PlatformUploadRawRecord | null {
    const row = this.prepareStmt(
      `SELECT ${UPLOAD_METADATA_COLUMNS}, data_base64 FROM platform_uploads WHERE upload_id = ?`,
    ).get(uploadId) as PlatformUploadRow | undefined;
    if (!row) {
      return null;
    }
    const { data, dataBase64 } = this.readUploadBufferFromRow(row);
    return Object.freeze({
      upload: this.mapUploadRow(row),
      data,
      data_base64: dataBase64,
      text_excerpt: row.text_excerpt,
    });
  }

  editMessage(params: {
    readonly messageId: string;
    readonly actorId: string;
    readonly body: string;
  }): {
    readonly message: PlatformMessageView;
    readonly thread: PlatformThreadSummary;
    readonly memberActorIds: readonly string[];
  } {
    const row = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(params.messageId) as MessageRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${params.messageId}" not found.`,
      );
    }

    this.requireThreadMembership(row.thread_id, params.actorId, false);
    if (row.sender_actor_id !== params.actorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the original sender can edit this message.",
      );
    }
    if (row.message_kind === "system") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "System messages cannot be edited.",
      );
    }
    if (row.retracted_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Retracted messages cannot be edited.",
      );
    }

    const nextBody = params.body.trim();
    if (nextBody.length === 0 || nextBody.length > 16_000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Edited message body must be between 1 and 16000 characters.",
      );
    }

    const nowIso = new Date().toISOString();
    const mentions = extractMentions(nextBody);
    const commands = extractSlashCommands(nextBody);

    this.db
      .prepare(
        `UPDATE im_messages
         SET body = ?, mentions_json = ?, commands_json = ?,
             edited_at = ?, updated_at = ?
         WHERE message_id = ?`,
      )
      .run(
        nextBody,
        JSON.stringify(mentions),
        JSON.stringify(commands),
        nowIso,
        nowIso,
        row.message_id,
      );

    this.syncMessageFtsIndex({
      messageId: row.message_id,
      threadId: row.thread_id,
      body: nextBody,
      attachmentsJson: row.attachments_json,
      streamingState: row.streaming_state,
    });

    const updated = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(row.message_id) as unknown as MessageRow;
    const threadRow = this.requireThreadRow(row.thread_id);

    return Object.freeze({
      message: this.hydrateMessageRow(updated, params.actorId),
      thread: this.hydrateThreadSummary(threadRow, params.actorId),
      memberActorIds: this.getThreadMemberActorIds(row.thread_id),
    });
  }

  retractMessage(params: {
    readonly messageId: string;
    readonly actorId: string;
  }): {
    readonly message: PlatformMessageView;
    readonly thread: PlatformThreadSummary;
    readonly unpinned: boolean;
    readonly deleted_upload_ids: readonly string[];
    readonly memberActorIds: readonly string[];
  } {
    const row = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(params.messageId) as MessageRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${params.messageId}" not found.`,
      );
    }

    const { thread, member } = this.requireThreadMembership(
      row.thread_id,
      params.actorId,
      false,
    );
    const isSender = row.sender_actor_id === params.actorId;
    const isGroupOrChannelAdmin =
      (thread.thread_kind === "group" || thread.thread_kind === "channel") &&
      (member?.role === "owner" || member?.role === "admin");

    if (!isSender && !isGroupOrChannelAdmin) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the sender or a group/channel owner or admin can retract this message.",
      );
    }
    if (row.message_kind === "system") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "System messages cannot be retracted.",
      );
    }

    const nowIso = new Date().toISOString();
    const oldAttachments = safeJsonParse<PlatformMessageAttachment[]>(
      row.attachments_json,
      [],
    );
    const candidateUploadIds = Array.from(
      new Set(
        oldAttachments
          .map((a) => a.upload_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    );

    return this.runInTransaction(() => {
      // Physical erasure: scrub body, attachments, mentions, commands & reactions in SQLite
      this.db
        .prepare(
          `UPDATE im_messages
           SET body = '',
               mentions_json = '[]',
               commands_json = '[]',
               attachments_json = '[]',
               forwarded_post_id = NULL,
               forwarded_message_id = NULL,
               retracted_at = COALESCE(retracted_at, ?),
               updated_at = ?
           WHERE message_id = ?`,
        )
        .run(nowIso, nowIso, row.message_id);

      this.deleteMessageFtsIndex(row.message_id);

      this.db
        .prepare("DELETE FROM im_reactions WHERE message_id = ?")
        .run(row.message_id);

      let unpinned = false;
      if (thread.pinned_message_id === row.message_id) {
        this.db
          .prepare(
            "UPDATE im_threads SET pinned_message_id = NULL, updated_at = ? WHERE thread_id = ?",
          )
          .run(nowIso, thread.thread_id);
        unpinned = true;
      }

      const deletedUploadIds: string[] = [];
      for (const uploadId of candidateUploadIds) {
        const stillReferenced = this.db
          .prepare(
            `SELECT 1 FROM im_messages
             WHERE message_id != ?
               AND retracted_at IS NULL
               AND attachments_json LIKE ?
             LIMIT 1`,
          )
          .get(row.message_id, `%${uploadId}%`);
        if (!stillReferenced) {
          const uploadMeta = this.prepareStmt(
            "SELECT blob_relpath FROM platform_uploads WHERE upload_id = ?",
          ).get(uploadId) as { readonly blob_relpath: string | null } | undefined;
          this.db
            .prepare("DELETE FROM platform_uploads WHERE upload_id = ?")
            .run(uploadId);
          this.maybeUnlinkOrphanedBlob(uploadMeta?.blob_relpath);
          this.revokeUploadIdFromActiveGrants(uploadId);
          deletedUploadIds.push(uploadId);
        }
      }

      const updatedMsg = this.db
        .prepare("SELECT * FROM im_messages WHERE message_id = ?")
        .get(row.message_id) as unknown as MessageRow;
      const updatedThread = this.requireThreadRow(thread.thread_id);

      return Object.freeze({
        message: this.hydrateMessageRow(updatedMsg, params.actorId),
        thread: this.hydrateThreadSummary(updatedThread, params.actorId),
        unpinned,
        deleted_upload_ids: Object.freeze(deletedUploadIds),
        memberActorIds: this.getThreadMemberActorIds(thread.thread_id),
      });
    });
  }

  pinThreadMessage(params: {
    readonly threadId: string;
    readonly actorId: string;
    readonly messageId: string | null;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly memberActorIds: readonly string[];
  } {
    const { thread, member } = this.requireThreadMembership(
      params.threadId,
      params.actorId,
      false,
    );

    if (
      (thread.thread_kind === "group" || thread.thread_kind === "channel") &&
      member?.role !== "owner" &&
      member?.role !== "admin"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only group/channel owner or admin can pin or unpin messages.",
      );
    }

    let nextPinnedId: string | null = null;
    if (params.messageId !== null && params.messageId.trim().length > 0) {
      const targetId = params.messageId.trim();
      const targetMsg = this.db
        .prepare(
          "SELECT message_id, retracted_at FROM im_messages WHERE message_id = ? AND thread_id = ?",
        )
        .get(targetId, thread.thread_id) as
        | { readonly message_id: string; readonly retracted_at: string | null }
        | undefined;
      if (!targetMsg) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Message "${targetId}" not found in thread "${thread.thread_id}".`,
        );
      }
      if (targetMsg.retracted_at !== null) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Cannot pin a retracted message.",
        );
      }
      nextPinnedId = targetMsg.message_id;
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE im_threads SET pinned_message_id = ?, updated_at = ? WHERE thread_id = ?",
      )
      .run(nextPinnedId, nowIso, thread.thread_id);

    const updatedThread = this.requireThreadRow(thread.thread_id);
    return Object.freeze({
      thread: this.hydrateThreadSummary(updatedThread, params.actorId),
      memberActorIds: this.getThreadMemberActorIds(thread.thread_id),
    });
  }

  collectToSavedMessages(params: {
    readonly actorId: string;
    readonly messageId?: string | null;
    readonly postId?: string | null;
    readonly note?: string | null;
  }): {
    readonly thread: PlatformThreadSummary;
    readonly message: PlatformMessageView;
    readonly memberActorIds: readonly string[];
  } {
    const actor = this.requireActorRowById(params.actorId);
    const messageId = params.messageId?.trim() || null;
    const postId = params.postId?.trim() || null;
    if (!messageId && !postId) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provide either message_id or post_id to collect into Saved Messages.",
      );
    }

    const savedThread = this.ensureSavedMessagesThread(actor.actor_id);
    const note = params.note?.trim() ?? "";

    if (messageId) {
      const srcRow = this.db
        .prepare("SELECT * FROM im_messages WHERE message_id = ?")
        .get(messageId) as MessageRow | undefined;
      if (!srcRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Message "${messageId}" not found.`,
        );
      }
      this.requireThreadMembership(srcRow.thread_id, actor.actor_id, true);
      if (srcRow.retracted_at !== null) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Cannot collect a retracted message.",
        );
      }

      const srcAttachments = safeJsonParse<PlatformMessageAttachment[]>(
        srcRow.attachments_json,
        [],
      );
      const body =
        note.length > 0
          ? `${note}\n\n> ⭐ 收藏消息：${truncatePreview(srcRow.body, 280)}`
          : `⭐ 收藏消息：${truncatePreview(srcRow.body, 320)}`;

      return this.runInTransaction(() => {
        const inserted = this.insertMessageInternal({
          threadId: savedThread.thread_id,
          senderActorId: actor.actor_id,
          messageKind: "forward",
          body,
          forwardedMessageId: srcRow.message_id,
          attachments: srcAttachments,
        });
        const refreshedThread = this.hydrateThreadSummary(
          this.requireThreadRow(savedThread.thread_id),
          actor.actor_id,
        );
        return Object.freeze({
          thread: refreshedThread,
          message: inserted.message,
          memberActorIds: Object.freeze([actor.actor_id]),
        });
      });
    }

    // Collect a Social Plaza post
    const postRow = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(postId as string) as PostRow | undefined;
    if (!postRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${String(postId)}" not found.`,
      );
    }
    if (postRow.channel_thread_id !== null) {
      this.requireThreadMembership(
        postRow.channel_thread_id,
        actor.actor_id,
        true,
      );
    }

    const body =
      note.length > 0
        ? note
        : `⭐ 收藏动态：${postRow.title.trim() || truncatePreview(postRow.body, 140)}`;

    return this.runInTransaction(() => {
      const inserted = this.insertMessageInternal({
        threadId: savedThread.thread_id,
        senderActorId: actor.actor_id,
        messageKind: "forward",
        body,
        forwardedPostId: postRow.post_id,
      });
      const refreshedThread = this.hydrateThreadSummary(
        this.requireThreadRow(savedThread.thread_id),
        actor.actor_id,
      );
      return Object.freeze({
        thread: refreshedThread,
        message: inserted.message,
        memberActorIds: Object.freeze([actor.actor_id]),
      });
    });
  }

  searchPlatform(params: {
    readonly viewerActorId: string;
    readonly query: string;
    readonly scope?: PlatformSearchScope;
    readonly threadId?: string | null;
    readonly limit?: number;
  }): PlatformGlobalSearchResult {
    this.requireActorRowById(params.viewerActorId);
    const query = params.query.trim();
    if (query.length > 256) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Search query must be at most 256 characters.",
      );
    }
    const scope: PlatformSearchScope =
      params.scope === "messages" ||
      params.scope === "posts" ||
      params.scope === "artifacts" ||
      params.scope === "actors" ||
      params.scope === "circles"
        ? params.scope
        : "all";
    const limit = Math.min(Math.max(Math.floor(params.limit ?? 20), 1), 50);

    if (query.length === 0) {
      return Object.freeze({
        query: "",
        scope,
        counts: Object.freeze({
          total: 0,
          messages: 0,
          posts: 0,
          artifacts: 0,
          actors: 0,
          circles: 0,
        }),
        messages: Object.freeze([]),
        posts: Object.freeze([]),
        artifacts: Object.freeze([]),
        actors: Object.freeze([]),
        circles: Object.freeze([]),
      });
    }

    // Security invariant: pre-compute authorized threads BEFORE matching or counting
    const authorizedThreadRows = this.prepareStmt(
      `SELECT DISTINCT t.thread_id
       FROM im_threads t
       LEFT JOIN im_members m ON m.thread_id = t.thread_id AND m.actor_id = ?
       WHERE m.actor_id IS NOT NULL
          OR (t.thread_kind = 'channel' AND t.is_public = 1)`,
    ).all(params.viewerActorId) as { readonly thread_id: string }[];
    const authorizedThreadSet = new Set(
      authorizedThreadRows.map((r) => r.thread_id),
    );

    let scopedThreadIds: string[] = Array.from(authorizedThreadSet);
    if (params.threadId && params.threadId.trim().length > 0) {
      const requestedTid = params.threadId.trim();
      if (!authorizedThreadSet.has(requestedTid)) {
        scopedThreadIds = [];
      } else {
        scopedThreadIds = [requestedTid];
      }
    }

    const qLower = query.toLowerCase();
    const rawTokens = qLower
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    if (rawTokens.length > 8) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Search query supports at most 8 search terms.",
      );
    }
    const distinctTokens = Array.from(new Set(rawTokens));
    const searchTokens = distinctTokens;
    const tokenLikePatterns = searchTokens.map(
      (tok) => `%${tok.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`,
    );
    const primaryToken = searchTokens[0] ?? qLower;
    const textMatchesAllTokens = (text: string): boolean => {
      const lower = text.toLowerCase();
      return searchTokens.every((tok) => lower.includes(tok));
    };

    const buildFts5AndExpr = (
      tokens: readonly string[],
      allowRawIdent: boolean,
    ): string | null => {
      const clauses: string[] = [];
      for (const tok of tokens) {
        const subs = Array.from(new Set(extractFts5Tokens(tok)))
          .map((s) =>
            s.replace(/[^\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffa-z0-9]/g, ""),
          )
          .filter((s) => s.length > 0);
        if (subs.length === 0) {
          return null;
        }
        const subExpr = subs
          .map((s) => (/^[a-z0-9]+$/.test(s) ? `"${s}"*` : `"${s}"`))
          .join(" AND ");
        if (allowRawIdent && /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/.test(tok)) {
          clauses.push(`("${tok}"* OR (${subExpr}))`);
        } else {
          clauses.push(`(${subExpr})`);
        }
      }
      return clauses.length > 0 ? clauses.join(" AND ") : null;
    };

    const needsExactPunctuationVerify = searchTokens.some((tok) =>
      /[^a-z0-9\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff_-]/i.test(tok),
    );
    const hasDroppedShortAsciiSubtoken = searchTokens.some((tok) => {
      const asciiRuns = tok.match(/[a-z0-9]+/gi);
      return asciiRuns !== null && asciiRuns.some((run) => run.length === 1);
    });
    const hasSingleCharAsciiToken = searchTokens.some((tok) =>
      /^[a-z0-9]$/i.test(tok),
    );
    // 1-char CJK queries (`q=中`) now hit FTS5 directly via unigram indexing; only 1-char ASCII falls back to LIKE.
    const requiresLikeFallbackForShortTokens = hasSingleCharAsciiToken;
    const needsExactVerify =
      needsExactPunctuationVerify || hasDroppedShortAsciiSubtoken;

    const threadTitleCache = new Map<
      string,
      { readonly title: string; readonly thread_kind: PlatformThreadKind }
    >();
    const resolveThreadMeta = (
      threadId: string,
    ): { readonly title: string; readonly thread_kind: PlatformThreadKind } => {
      const cached = threadTitleCache.get(threadId);
      if (cached) {
        return cached;
      }
      const tr = this.getThreadRow(threadId);
      if (!tr) {
        return { title: "会话", thread_kind: "group" };
      }
      let title = tr.title;
      if (tr.is_saved_messages === 1) {
        title = tr.title.trim().length > 0 ? tr.title : "我的收藏";
      } else if (tr.thread_kind === "direct") {
        const peer = this.prepareStmt(
          `SELECT a.display_name
           FROM im_members m
           JOIN platform_actors a ON a.actor_id = m.actor_id
           WHERE m.thread_id = ? AND m.actor_id != ?
           LIMIT 1`,
        ).get(threadId, params.viewerActorId) as
          | { readonly display_name: string }
          | undefined;
        if (peer) {
          title = peer.display_name;
        }
      }
      const entry = { title, thread_kind: tr.thread_kind };
      threadTitleCache.set(threadId, entry);
      return entry;
    };

    // 1. Authorized Messages (FTS5 index with thread_id ACL pushdown & single-pass COUNT(*) OVER())
    const messageHits: PlatformSearchMessageHit[] = [];
    let messagesCount = 0;
    if (
      (scope === "all" || scope === "messages") &&
      scopedThreadIds.length > 0
    ) {
      type MsgSearchRow = {
        readonly message_id: string;
        readonly thread_id: string;
        readonly seq: number;
        readonly body: string;
        readonly attachments_json: string;
        readonly created_at: string;
        readonly sender_handle: string;
        readonly sender_display_name: string;
        readonly total_count: number;
      };

      const msgFtsTerms = requiresLikeFallbackForShortTokens
        ? null
        : buildFts5AndExpr(searchTokens, true);
      let msgRows: MsgSearchRow[] = [];
      let usedFtsForMessages = false;

      if (msgFtsTerms !== null) {
        const canPushThreadAcl =
          scopedThreadIds.length <= 400 &&
          scopedThreadIds.every((tid) => /^[A-Za-z0-9_-]+$/.test(tid));
        const ftsMatchExpr = canPushThreadAcl
          ? `{body_tok attachment_tok} : (${msgFtsTerms}) AND thread_id : (${scopedThreadIds.map((tid) => `"${tid}"`).join(" OR ")})`
          : `{body_tok attachment_tok} : (${msgFtsTerms})`;

        const extraWhereClauses: string[] = [
          "m.retracted_at IS NULL",
          `NOT EXISTS (
            SELECT 1 FROM bc_actor_blocks blk
            WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = m.sender_actor_id)
               OR (blk.blocker_actor_id = m.sender_actor_id AND blk.blocked_actor_id = ?)
          )`,
        ];
        const extraArgs: SQLInputValue[] = [
          params.viewerActorId,
          params.viewerActorId,
        ];

        if (canPushThreadAcl) {
          const placeholders = scopedThreadIds.map(() => "?").join(", ");
          extraWhereClauses.push(`m.thread_id IN (${placeholders})`);
          extraArgs.push(...scopedThreadIds);
        } else if (params.threadId && params.threadId.trim().length > 0) {
          extraWhereClauses.push("m.thread_id = ?");
          extraArgs.push(params.threadId.trim());
        } else {
          extraWhereClauses.push(`(
            EXISTS (SELECT 1 FROM im_members mem WHERE mem.thread_id = m.thread_id AND mem.actor_id = ?)
            OR EXISTS (SELECT 1 FROM im_threads thr WHERE thr.thread_id = m.thread_id AND thr.thread_kind = 'channel' AND thr.is_public = 1)
          )`);
          extraArgs.push(params.viewerActorId);
        }

        if (needsExactVerify) {
          for (const pat of tokenLikePatterns) {
            extraWhereClauses.push(`(
              LOWER(m.body) LIKE ? ESCAPE '\\'
              OR LOWER(m.attachments_json) LIKE ? ESCAPE '\\'
              OR EXISTS (
                SELECT 1 FROM platform_uploads u
                WHERE u.thread_id = m.thread_id
                  AND u.text_excerpt IS NOT NULL
                  AND m.attachments_json LIKE '%' || u.upload_id || '%'
                  AND LOWER(u.text_excerpt) LIKE ? ESCAPE '\\'
              )
            )`);
            extraArgs.push(pat, pat, pat);
          }
        }

        try {
          msgRows = this.db
            .prepare(
              `SELECT m.message_id, m.thread_id, m.seq, m.body, m.attachments_json, m.created_at,
                      a.handle AS sender_handle, a.display_name AS sender_display_name,
                      COUNT(*) OVER() AS total_count
               FROM im_messages_fts f
               CROSS JOIN im_messages m ON m.message_id = f.message_id
               JOIN platform_actors a ON a.actor_id = m.sender_actor_id
               WHERE im_messages_fts MATCH ?
                 AND ${extraWhereClauses.join(" AND ")}
               ORDER BY m.created_at DESC, m.seq DESC
               LIMIT ?`,
            )
            .all(ftsMatchExpr, ...extraArgs, limit) as MsgSearchRow[];
          usedFtsForMessages = true;
        } catch {
          usedFtsForMessages = false;
        }
      }

      if (!usedFtsForMessages) {
        const aclClauses: string[] = [
          "m.retracted_at IS NULL",
          `NOT EXISTS (
            SELECT 1 FROM bc_actor_blocks blk
            WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = m.sender_actor_id)
               OR (blk.blocker_actor_id = m.sender_actor_id AND blk.blocked_actor_id = ?)
          )`,
        ];
        const aclArgs: SQLInputValue[] = [
          params.viewerActorId,
          params.viewerActorId,
        ];
        if (scopedThreadIds.length <= 400) {
          const placeholders = scopedThreadIds.map(() => "?").join(", ");
          aclClauses.push(`m.thread_id IN (${placeholders})`);
          aclArgs.push(...scopedThreadIds);
        } else {
          aclClauses.push(`(
            EXISTS (SELECT 1 FROM im_members mem WHERE mem.thread_id = m.thread_id AND mem.actor_id = ?)
            OR EXISTS (SELECT 1 FROM im_threads thr WHERE thr.thread_id = m.thread_id AND thr.thread_kind = 'channel' AND thr.is_public = 1)
          )`);
          aclArgs.push(params.viewerActorId);
        }
        const msgTokenPredicates: string[] = [];
        const msgTokenArgs: SQLInputValue[] = [];
        for (const pat of tokenLikePatterns) {
          msgTokenPredicates.push(`(
            LOWER(m.body) LIKE ? ESCAPE '\\'
            OR LOWER(m.attachments_json) LIKE ? ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM platform_uploads u
              WHERE u.thread_id = m.thread_id
                AND u.text_excerpt IS NOT NULL
                AND m.attachments_json LIKE '%' || u.upload_id || '%'
                AND LOWER(u.text_excerpt) LIKE ? ESCAPE '\\'
            )
          )`);
          msgTokenArgs.push(pat, pat, pat);
        }
        msgRows = this.db
          .prepare(
            `SELECT m.message_id, m.thread_id, m.seq, m.body, m.attachments_json, m.created_at,
                    a.handle AS sender_handle, a.display_name AS sender_display_name,
                    COUNT(*) OVER() AS total_count
             FROM im_messages m
             JOIN platform_actors a ON a.actor_id = m.sender_actor_id
             WHERE ${aclClauses.join(" AND ")}
               AND ${msgTokenPredicates.join(" AND ")}
             ORDER BY m.created_at DESC, m.seq DESC
             LIMIT ?`,
          )
          .all(...aclArgs, ...msgTokenArgs, limit) as MsgSearchRow[];
      }

      messagesCount = Number(msgRows[0]?.total_count ?? 0);

      for (const r of msgRows) {
        const meta = resolveThreadMeta(r.thread_id);
        let snippetSource = r.body;
        if (!textMatchesAllTokens(r.body)) {
          const atts = safeJsonParse<PlatformMessageAttachment[]>(
            r.attachments_json,
            [],
          );
          for (const att of atts) {
            if (att.upload_id) {
              const up = this.prepareStmt(
                "SELECT filename, text_excerpt FROM platform_uploads WHERE upload_id = ?",
              ).get(att.upload_id) as
                | {
                    readonly filename: string;
                    readonly text_excerpt: string | null;
                  }
                | undefined;
              if (
                up?.text_excerpt &&
                (up.text_excerpt.toLowerCase().includes(primaryToken) ||
                  textMatchesAllTokens(`${r.body} ${up.text_excerpt}`))
              ) {
                snippetSource = `[${up.filename}] ${up.text_excerpt}`;
                break;
              }
              if (
                up?.filename &&
                up.filename.toLowerCase().includes(primaryToken)
              ) {
                snippetSource = `[附件 ${up.filename}] ${r.body}`;
                break;
              }
            }
          }
        }
        messageHits.push(
          Object.freeze({
            message_id: r.message_id,
            thread_id: r.thread_id,
            thread_title: meta.title,
            thread_kind: meta.thread_kind,
            seq: r.seq,
            sender_handle: r.sender_handle,
            sender_display_name: r.sender_display_name,
            snippet: buildSearchSnippet(snippetSource, primaryToken),
            created_at: r.created_at,
          }),
        );
      }
    }

    // 2. Authorized Social Posts + Comments (FTS5 `dist_posts_fts` + `social_comments_fts` + indexed author lookup, with safe LIKE fallback)
    const postHits: PlatformSearchPostHit[] = [];
    let postsCount = 0;
    if ((scope === "all" || scope === "posts") && !params.threadId) {
      type PostSearchRow = {
        readonly post_id: string;
        readonly title: string;
        readonly body: string;
        readonly tags_json: string;
        readonly created_at: string;
        readonly author_handle: string;
        readonly author_display_name: string;
        readonly channel_title: string | null;
        readonly total_count: number;
      };

      const authIds = Array.from(authorizedThreadSet);
      const useInlineChannelIds = authIds.length > 0 && authIds.length <= 400;
      const channelClause = useInlineChannelIds
        ? `(p.channel_thread_id IS NULL OR p.channel_thread_id IN (${authIds.map(() => "?").join(", ")}))`
        : authIds.length === 0
          ? "p.channel_thread_id IS NULL"
          : `(p.channel_thread_id IS NULL
              OR EXISTS (SELECT 1 FROM im_members mem WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?)
              OR EXISTS (SELECT 1 FROM im_threads thr WHERE thr.thread_id = p.channel_thread_id AND thr.thread_kind = 'channel' AND thr.is_public = 1))`;
      const channelArgs: SQLInputValue[] = useInlineChannelIds
        ? [...authIds]
        : authIds.length === 0
          ? []
          : [params.viewerActorId];

      const postSecurityClauses = `
        ${channelClause}
        AND NOT EXISTS (
          SELECT 1 FROM bc_actor_blocks blk
          WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
             OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
        )
        AND COALESCE((
          SELECT ma.action FROM bc_moderation_actions ma
          WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
          ORDER BY ma.rowid DESC LIMIT 1
        ), '') != 'admin_remove'
        AND COALESCE((
          SELECT e.circle_admission FROM dist_post_enrichments e
          WHERE e.post_id = p.post_id
          LIMIT 1
        ), 'admitted') != 'steward_filtered'
      `;

      const postFtsTerms = requiresLikeFallbackForShortTokens
        ? null
        : buildFts5AndExpr(searchTokens, false);
      const commentFtsTerms = requiresLikeFallbackForShortTokens
        ? null
        : buildFts5AndExpr(searchTokens, true);
      const authorFtsTerms = requiresLikeFallbackForShortTokens
        ? null
        : buildFts5AndExpr(searchTokens, true);
      let postRows: PostSearchRow[] = [];
      let usedFtsForPosts = false;

      if (
        postFtsTerms !== null &&
        commentFtsTerms !== null &&
        authorFtsTerms !== null
      ) {
        try {
          const verifyClauses: string[] = [];
          const verifyArgs: SQLInputValue[] = [];
          if (needsExactVerify) {
            for (const pat of tokenLikePatterns) {
              verifyClauses.push(`(
                LOWER(p.title) LIKE ? ESCAPE '\\'
                OR LOWER(p.body) LIKE ? ESCAPE '\\'
                OR LOWER(p.tags_json) LIKE ? ESCAPE '\\'
                OR LOWER(COALESCE(p.artifact_json, '')) LIKE ? ESCAPE '\\'
                OR LOWER(a.handle) LIKE ? ESCAPE '\\'
                OR LOWER(a.display_name) LIKE ? ESCAPE '\\'
                OR EXISTS (
                  SELECT 1 FROM social_comments c
                  WHERE c.post_id = p.post_id
                    AND LOWER(c.body) LIKE ? ESCAPE '\\'
                    AND NOT EXISTS (
                      SELECT 1 FROM bc_actor_blocks cblk
                      WHERE (cblk.blocker_actor_id = ? AND cblk.blocked_actor_id = c.author_actor_id)
                         OR (cblk.blocker_actor_id = c.author_actor_id AND cblk.blocked_actor_id = ?)
                    )
                )
              )`);
              verifyArgs.push(
                pat,
                pat,
                pat,
                pat,
                pat,
                pat,
                pat,
                params.viewerActorId,
                params.viewerActorId,
              );
            }
          }
          const verifySql =
            verifyClauses.length > 0
              ? `AND ${verifyClauses.join(" AND ")}`
              : "";
          const authorMatchExpr = `{handle_tok display_name_tok} : (${authorFtsTerms})`;
          postRows = this.db
            .prepare(
              `WITH matched_posts AS MATERIALIZED (
                 SELECT f.post_id
                 FROM dist_posts_fts f
                 WHERE dist_posts_fts MATCH ?
                 UNION
                 SELECT c.post_id
                 FROM social_comments_fts cf
                 CROSS JOIN social_comments c ON c.comment_id = cf.comment_id
                 WHERE social_comments_fts MATCH ?
                   AND NOT EXISTS (
                     SELECT 1 FROM bc_actor_blocks blk
                     WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = c.author_actor_id)
                        OR (blk.blocker_actor_id = c.author_actor_id AND blk.blocked_actor_id = ?)
                   )
                 UNION
                 SELECT sp.post_id
                 FROM actors_fts af
                 CROSS JOIN social_posts sp ON sp.author_actor_id = af.actor_id
                 WHERE actors_fts MATCH ?
               )
               SELECT p.post_id, p.title, p.body, p.tags_json, p.created_at,
                      a.handle AS author_handle, a.display_name AS author_display_name,
                      t.title AS channel_title,
                      COUNT(*) OVER() AS total_count
               FROM matched_posts mp
               CROSS JOIN social_posts p ON p.post_id = mp.post_id
               JOIN platform_actors a ON a.actor_id = p.author_actor_id
               LEFT JOIN im_threads t ON t.thread_id = p.channel_thread_id
               WHERE ${postSecurityClauses}
                 ${verifySql}
               ORDER BY p.created_at DESC
               LIMIT ?`,
            )
            .all(
              postFtsTerms,
              commentFtsTerms,
              params.viewerActorId,
              params.viewerActorId,
              authorMatchExpr,
              ...channelArgs,
              params.viewerActorId,
              params.viewerActorId,
              ...verifyArgs,
              limit,
            ) as PostSearchRow[];
          usedFtsForPosts = true;
        } catch {
          usedFtsForPosts = false;
        }
      }

      if (!usedFtsForPosts) {
        const postTokenPredicates: string[] = [];
        const postTokenArgs: SQLInputValue[] = [];
        for (const pat of tokenLikePatterns) {
          postTokenPredicates.push(`(
            LOWER(p.title) LIKE ? ESCAPE '\\'
            OR LOWER(p.body) LIKE ? ESCAPE '\\'
            OR LOWER(p.tags_json) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(p.artifact_json, '')) LIKE ? ESCAPE '\\'
            OR LOWER(a.handle) LIKE ? ESCAPE '\\'
            OR LOWER(a.display_name) LIKE ? ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM social_comments c
              WHERE c.post_id = p.post_id
                AND LOWER(c.body) LIKE ? ESCAPE '\\'
                AND NOT EXISTS (
                  SELECT 1 FROM bc_actor_blocks cblk
                  WHERE (cblk.blocker_actor_id = ? AND cblk.blocked_actor_id = c.author_actor_id)
                     OR (cblk.blocker_actor_id = c.author_actor_id AND cblk.blocked_actor_id = ?)
                )
            )
          )`);
          postTokenArgs.push(
            pat,
            pat,
            pat,
            pat,
            pat,
            pat,
            pat,
            params.viewerActorId,
            params.viewerActorId,
          );
        }
        postRows = this.db
          .prepare(
            `SELECT p.post_id, p.title, p.body, p.tags_json, p.created_at,
                    a.handle AS author_handle, a.display_name AS author_display_name,
                    t.title AS channel_title,
                    COUNT(*) OVER() AS total_count
             FROM social_posts p
             JOIN platform_actors a ON a.actor_id = p.author_actor_id
             LEFT JOIN im_threads t ON t.thread_id = p.channel_thread_id
             WHERE ${postSecurityClauses}
               AND ${postTokenPredicates.join(" AND ")}
             ORDER BY p.created_at DESC
             LIMIT ?`,
          )
          .all(
            ...channelArgs,
            params.viewerActorId,
            params.viewerActorId,
            ...postTokenArgs,
            limit,
          ) as PostSearchRow[];
      }

      postsCount = Number(postRows[0]?.total_count ?? 0);

      for (const r of postRows) {
        const postOwnText = `${r.title} ${r.body}`;
        let matchedComment:
          | {
              readonly body: string;
              readonly commenter_handle: string;
              readonly commenter_display_name: string;
            }
          | undefined;
        if (
          !textMatchesAllTokens(postOwnText) &&
          !postOwnText.toLowerCase().includes(primaryToken)
        ) {
          const cmRow = this.db
            .prepare(
              `SELECT c.body, ca.handle AS commenter_handle, ca.display_name AS commenter_display_name
               FROM social_comments c
               JOIN platform_actors ca ON ca.actor_id = c.author_actor_id
               WHERE c.post_id = ?
                 AND LOWER(c.body) LIKE ? ESCAPE '\\'
                 AND NOT EXISTS (
                   SELECT 1 FROM bc_actor_blocks blk
                   WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = c.author_actor_id)
                      OR (blk.blocker_actor_id = c.author_actor_id AND blk.blocked_actor_id = ?)
                 )
               ORDER BY c.created_at DESC
               LIMIT 1`,
            )
            .get(
              r.post_id,
              tokenLikePatterns[0] ?? `%${primaryToken}%`,
              params.viewerActorId,
              params.viewerActorId,
            ) as
            | {
                readonly body: string;
                readonly commenter_handle: string;
                readonly commenter_display_name: string;
              }
            | undefined;
          if (cmRow) {
            matchedComment = cmRow;
          }
        }

        const snippet =
          !postOwnText.toLowerCase().includes(primaryToken) && matchedComment
            ? `评论 @${matchedComment.commenter_handle}：${buildSearchSnippet(matchedComment.body, primaryToken)}`
            : buildSearchSnippet(
                r.body.toLowerCase().includes(primaryToken)
                  ? r.body
                  : postOwnText,
                primaryToken,
              );

        postHits.push(
          Object.freeze({
            post_id: r.post_id,
            title: r.title,
            author_handle: r.author_handle,
            author_display_name: r.author_display_name,
            channel_title: r.channel_title,
            snippet,
            tags: Object.freeze(safeJsonParse<string[]>(r.tags_json, [])),
            created_at: r.created_at,
          }),
        );
      }
    }

    // 3. Authorized Workspace Artifacts
    const artifactHits: PlatformSearchArtifactHit[] = [];
    let artifactsCount = 0;
    if (scope === "all" || scope === "artifacts") {
      const threadClause =
        scopedThreadIds.length > 0
          ? params.threadId
            ? `wt.thread_id IN (${scopedThreadIds.map(() => "?").join(", ")})`
            : `(wt.thread_id IN (${scopedThreadIds.map(() => "?").join(", ")}) OR (wt.thread_id IS NULL AND wt.requested_by_actor_id = ?))`
          : params.threadId
            ? "1 = 0"
            : "(wt.thread_id IS NULL AND wt.requested_by_actor_id = ?)";
      const artTokenPredicates: string[] = [];
      const artTokenArgs: SQLInputValue[] = [];
      for (const pat of tokenLikePatterns) {
        artTokenPredicates.push(`(
          LOWER(wa.filename) LIKE ? ESCAPE '\\'
          OR LOWER(wa.summary) LIKE ? ESCAPE '\\'
          OR LOWER(wa.content) LIKE ? ESCAPE '\\'
          OR LOWER(wt.title) LIKE ? ESCAPE '\\'
        )`);
        artTokenArgs.push(pat, pat, pat, pat);
      }
      const artArgs: SQLInputValue[] = [
        ...scopedThreadIds,
        ...(params.threadId ? [] : [params.viewerActorId]),
        ...artTokenArgs,
      ];
      const artWhereSql = `
        FROM workspace_artifacts wa
        JOIN workspace_tasks wt ON wt.task_id = wa.task_id
        WHERE ${threadClause}
          AND ${artTokenPredicates.join(" AND ")}
      `;
      artifactsCount = (
        this.db
          .prepare(`SELECT COUNT(*) AS cnt ${artWhereSql}`)
          .get(...artArgs) as { readonly cnt: number }
      ).cnt;

      if (artifactsCount > 0) {
        const artRows = this.db
          .prepare(
            `SELECT wa.artifact_id, wa.task_id, wt.thread_id, wt.title AS task_title,
                    wa.filename, wa.language, wa.summary, wa.content, wa.created_at
             ${artWhereSql}
             ORDER BY wa.created_at DESC
             LIMIT ?`,
          )
          .all(...artArgs, limit) as {
          readonly artifact_id: string;
          readonly task_id: string;
          readonly thread_id: string | null;
          readonly task_title: string;
          readonly filename: string;
          readonly language: string;
          readonly summary: string;
          readonly content: string;
          readonly created_at: string;
        }[];

        for (const r of artRows) {
          const snippetText = r.content.toLowerCase().includes(primaryToken)
            ? r.content
            : `${r.filename} — ${r.summary || r.task_title}`;
          artifactHits.push(
            Object.freeze({
              artifact_id: r.artifact_id,
              task_id: r.task_id,
              thread_id: r.thread_id,
              task_title: r.task_title,
              filename: r.filename,
              language: r.language,
              snippet: buildSearchSnippet(snippetText, primaryToken),
              created_at: r.created_at,
            }),
          );
        }
      }
    }

    // 4. Public Actors Directory (Humans & Bots) — FTS5 `actors_fts` with bilateral block filter & safe LIKE fallback
    const actorHits: PlatformSearchActorHit[] = [];
    let actorsCount = 0;
    if ((scope === "all" || scope === "actors") && !params.threadId) {
      type ActorSearchRow = ActorRow & { readonly total_count: number };
      const actorFtsTerms = requiresLikeFallbackForShortTokens
        ? null
        : buildFts5AndExpr(searchTokens, true);
      let actorRows: ActorSearchRow[] = [];
      let usedFtsForActors = false;

      if (actorFtsTerms !== null) {
        try {
          const verifyClauses: string[] = [];
          const verifyArgs: SQLInputValue[] = [];
          if (needsExactVerify) {
            for (const pat of tokenLikePatterns) {
              verifyClauses.push(`(
                LOWER(a.handle) LIKE ? ESCAPE '\\'
                OR LOWER(a.display_name) LIKE ? ESCAPE '\\'
                OR LOWER(a.role_title) LIKE ? ESCAPE '\\'
                OR LOWER(a.bio) LIKE ? ESCAPE '\\'
              )`);
              verifyArgs.push(pat, pat, pat, pat);
            }
          }
          const verifySql =
            verifyClauses.length > 0
              ? `AND ${verifyClauses.join(" AND ")}`
              : "";
          actorRows = this.db
            .prepare(
              `SELECT a.*, COUNT(*) OVER() AS total_count
               FROM actors_fts f
               CROSS JOIN platform_actors a ON a.actor_id = f.actor_id
               WHERE actors_fts MATCH ?
                 AND NOT EXISTS (
                   SELECT 1 FROM bc_actor_blocks blk
                   WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = a.actor_id)
                      OR (blk.blocker_actor_id = a.actor_id AND blk.blocked_actor_id = ?)
                 )
                 ${verifySql}
               ORDER BY a.kind DESC, a.is_demo_account DESC, a.created_at ASC
               LIMIT ?`,
            )
            .all(
              actorFtsTerms,
              params.viewerActorId,
              params.viewerActorId,
              ...verifyArgs,
              limit,
            ) as unknown as ActorSearchRow[];
          usedFtsForActors = true;
        } catch {
          usedFtsForActors = false;
        }
      }

      if (!usedFtsForActors) {
        const actorTokenPredicates: string[] = [];
        const actorTokenArgs: SQLInputValue[] = [];
        for (const pat of tokenLikePatterns) {
          actorTokenPredicates.push(`(
            LOWER(handle) LIKE ? ESCAPE '\\'
            OR LOWER(display_name) LIKE ? ESCAPE '\\'
            OR LOWER(role_title) LIKE ? ESCAPE '\\'
            OR LOWER(bio) LIKE ? ESCAPE '\\'
          )`);
          actorTokenArgs.push(pat, pat, pat, pat);
        }
        actorRows = this.db
          .prepare(
            `SELECT platform_actors.*, COUNT(*) OVER() AS total_count
             FROM platform_actors
             WHERE NOT EXISTS (
               SELECT 1 FROM bc_actor_blocks blk
               WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = platform_actors.actor_id)
                  OR (blk.blocker_actor_id = platform_actors.actor_id AND blk.blocked_actor_id = ?)
             )
               AND ${actorTokenPredicates.join(" AND ")}
             ORDER BY kind DESC, is_demo_account DESC, created_at ASC
             LIMIT ?`,
          )
          .all(
            params.viewerActorId,
            params.viewerActorId,
            ...actorTokenArgs,
            limit,
          ) as unknown as ActorSearchRow[];
      }

      actorsCount = Number(actorRows[0]?.total_count ?? 0);
      for (const r of actorRows) {
        actorHits.push(
          Object.freeze({
            actor: this.mapActorRow(r),
            snippet: buildSearchSnippet(
              `${r.display_name} (@${r.handle}) ${r.role_title} ${r.bio}`.trim(),
              primaryToken,
            ),
          }),
        );
      }
    }

    // 5. Autonomous Circles
    const circleHits: PlatformSearchCircleHit[] = [];
    let circlesCount = 0;
    if ((scope === "all" || scope === "circles") && !params.threadId) {
      const circleTokenPredicates: string[] = [];
      const circleTokenArgs: SQLInputValue[] = [];
      for (const pat of tokenLikePatterns) {
        circleTokenPredicates.push(`(
          LOWER(title) LIKE ? ESCAPE '\\'
          OR LOWER(slug) LIKE ? ESCAPE '\\'
          OR LOWER(manifesto) LIKE ? ESCAPE '\\'
          OR LOWER(COALESCE(geo_city, '')) LIKE ? ESCAPE '\\'
          OR LOWER(domain_tags_json) LIKE ? ESCAPE '\\'
          OR LOWER(steward_rules_zh) LIKE ? ESCAPE '\\'
        )`);
        circleTokenArgs.push(pat, pat, pat, pat, pat, pat);
      }
      const circleWhereSql = `
        FROM dist_circles
        WHERE ${circleTokenPredicates.join(" AND ")}
      `;
      circlesCount = (
        this.db
          .prepare(`SELECT COUNT(*) AS cnt ${circleWhereSql}`)
          .get(...circleTokenArgs) as { readonly cnt: number }
      ).cnt;

      if (circlesCount > 0) {
        const circleRows = this.db
          .prepare(
            `SELECT circle_id, slug, title, monogram, mineral_tone, manifesto, geo_city, member_count
             ${circleWhereSql}
             ORDER BY member_count DESC, updated_at DESC
             LIMIT ?`,
          )
          .all(...circleTokenArgs, limit) as {
          readonly circle_id: string;
          readonly slug: string;
          readonly title: string;
          readonly monogram: string;
          readonly mineral_tone: string;
          readonly manifesto: string;
          readonly geo_city: string | null;
          readonly member_count: number;
        }[];
        for (const r of circleRows) {
          const tone: CircleMineralTone = isValidCircleMineralTone(
            r.mineral_tone,
          )
            ? r.mineral_tone
            : "celadon";
          circleHits.push(
            Object.freeze({
              circle_id: r.circle_id,
              slug: r.slug,
              title: r.title,
              monogram: r.monogram,
              mineral_tone: tone,
              manifesto: r.manifesto,
              geo_city: r.geo_city,
              member_count: r.member_count,
              snippet: buildSearchSnippet(
                `${r.title} ${r.manifesto}`.trim(),
                primaryToken,
              ),
            }),
          );
        }
      }
    }

    const total =
      messagesCount + postsCount + artifactsCount + actorsCount + circlesCount;
    return Object.freeze({
      query,
      scope,
      counts: Object.freeze({
        total,
        messages: messagesCount,
        posts: postsCount,
        artifacts: artifactsCount,
        actors: actorsCount,
        circles: circlesCount,
      }),
      messages: Object.freeze(messageHits),
      posts: Object.freeze(postHits),
      artifacts: Object.freeze(artifactHits),
      actors: Object.freeze(actorHits),
      circles: Object.freeze(circleHits),
    });
  }

  // ─── Social Plaza & Channel Feed ─────────────────────────────────────────

  private getPostReactions(
    postId: string,
    viewerActorId: string | null,
  ): readonly PlatformReactionSummary[] {
    const rows = this.prepareStmt(
      `SELECT r.emoji, a.actor_id, a.handle
       FROM social_post_reactions r
       JOIN platform_actors a ON a.actor_id = r.actor_id
       WHERE r.post_id = ?
       ORDER BY r.created_at ASC`,
    ).all(postId) as {
      readonly emoji: string;
      readonly actor_id: string;
      readonly handle: string;
    }[];

    const grouped = new Map<
      string,
      { handles: string[]; reactedByMe: boolean }
    >();
    for (const row of rows) {
      let bucket = grouped.get(row.emoji);
      if (!bucket) {
        bucket = { handles: [], reactedByMe: false };
        grouped.set(row.emoji, bucket);
      }
      bucket.handles.push(row.handle);
      if (viewerActorId && row.actor_id === viewerActorId) {
        bucket.reactedByMe = true;
      }
    }

    const out: PlatformReactionSummary[] = [];
    for (const [emoji, data] of grouped.entries()) {
      out.push(
        Object.freeze({
          emoji,
          count: data.handles.length,
          reacted_by_me: data.reactedByMe,
          handles: Object.freeze(data.handles),
        }),
      );
    }
    return Object.freeze(out);
  }

  private hydrateCommentRow(row: CommentRow): PlatformSocialCommentView {
    const author = this.mapActorRow(
      this.requireActorRowById(row.author_actor_id),
    );
    let parentPreview: PlatformCommentParentPreview | null = null;
    if (row.parent_comment_id) {
      const parent = this.db
        .prepare(
          `SELECT c.comment_id, c.body, a.handle AS author_handle, a.display_name AS author_display_name
           FROM social_comments c
           JOIN platform_actors a ON a.actor_id = c.author_actor_id
           WHERE c.comment_id = ?`,
        )
        .get(row.parent_comment_id) as
        | {
            readonly comment_id: string;
            readonly body: string;
            readonly author_handle: string;
            readonly author_display_name: string;
          }
        | undefined;
      if (parent) {
        parentPreview = Object.freeze({
          comment_id: parent.comment_id,
          author_handle: parent.author_handle,
          author_display_name: parent.author_display_name,
          body_preview: truncatePreview(parent.body, 80),
        });
      }
    }

    return Object.freeze({
      comment_id: row.comment_id,
      post_id: row.post_id,
      parent_comment_id: row.parent_comment_id,
      parent_preview: parentPreview,
      body: row.body,
      mentions: Object.freeze(safeJsonParse<string[]>(row.mentions_json, [])),
      author,
      created_at: row.created_at,
    });
  }

  private hydratePostRow(
    row: PostRow,
    viewerActorId: string | null,
  ): PlatformSocialPostView {
    const author = this.mapActorRow(
      this.requireActorRowById(row.author_actor_id),
    );

    let channel: PlatformChannelBadge | null = null;
    if (row.channel_thread_id) {
      const ch = this.getThreadRow(row.channel_thread_id);
      if (ch) {
        channel = Object.freeze({
          thread_id: ch.thread_id,
          handle: ch.handle,
          title: ch.title,
          avatar_hue: ch.avatar_hue,
          avatar_emoji: ch.avatar_emoji,
        });
      }
    }

    const reactions = this.getPostReactions(row.post_id, viewerActorId);
    const totalReactions = reactions.reduce((sum, r) => sum + r.count, 0);

    const commentCount = viewerActorId
      ? (
          this.prepareStmt(
            `SELECT COUNT(*) AS cnt FROM social_comments
             WHERE post_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = social_comments.author_actor_id)
                    OR (blk.blocker_actor_id = social_comments.author_actor_id AND blk.blocked_actor_id = ?)
               )`,
          ).get(row.post_id, viewerActorId, viewerActorId) as {
            readonly cnt: number;
          }
        ).cnt
      : (
          this.prepareStmt(
            "SELECT COUNT(*) AS cnt FROM social_comments WHERE post_id = ?",
          ).get(row.post_id) as { readonly cnt: number }
        ).cnt;

    const recentCommentRows = viewerActorId
      ? (this.prepareStmt(
          `SELECT * FROM social_comments
           WHERE post_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM bc_actor_blocks blk
               WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = social_comments.author_actor_id)
                  OR (blk.blocker_actor_id = social_comments.author_actor_id AND blk.blocked_actor_id = ?)
             )
           ORDER BY created_at DESC
           LIMIT 2`,
        ).all(row.post_id, viewerActorId, viewerActorId) as unknown as CommentRow[])
      : (this.prepareStmt(
          `SELECT * FROM social_comments
           WHERE post_id = ?
           ORDER BY created_at DESC
           LIMIT 2`,
        ).all(row.post_id) as unknown as CommentRow[]);
    const recentComments = [...recentCommentRows]
      .reverse()
      .map((c) => this.hydrateCommentRow(c));

    const bookmarkedByMe = viewerActorId
      ? this.prepareStmt(
          "SELECT 1 FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
        ).get(row.post_id, viewerActorId) !== undefined
      : false;

    const isFollowingAuthor =
      viewerActorId && viewerActorId !== row.author_actor_id
        ? this.prepareStmt(
            "SELECT 1 FROM platform_follows WHERE follower_actor_id = ? AND followee_actor_id = ?",
          ).get(viewerActorId, row.author_actor_id) !== undefined
        : false;

    const rawCategory = (row.post_category ?? "general").trim().toLowerCase();
    const postCategory: SocialPostCategory = VALID_SOCIAL_POST_CATEGORIES.has(
      rawCategory as SocialPostCategory,
    )
      ? (rawCategory as SocialPostCategory)
      : "general";

    let screening: SocialPostScreeningView | null = null;
    if (row.screening_enabled === 1) {
      const botRow = row.screening_bot_actor_id
        ? this.getActorRowById(row.screening_bot_actor_id)
        : null;
      const statsRow = this.prepareStmt(
        `SELECT
           COUNT(*) AS inquiry_count,
           SUM(CASE WHEN status IN ('matched', 'handed_off') THEN 1 ELSE 0 END) AS matched_count
         FROM screening_sessions
         WHERE source_kind = 'post' AND source_post_id = ?`,
      ).get(row.post_id) as
        | { readonly inquiry_count: number; readonly matched_count: number | null }
        | undefined;
      screening = Object.freeze({
        enabled: true,
        bot: botRow ? this.mapActorRow(botRow) : null,
        goal: row.screening_goal ?? "",
        questions: row.screening_questions ?? "",
        reject_rules: row.screening_reject_rules ?? "",
        inquiry_count: statsRow?.inquiry_count ?? 0,
        matched_count: statsRow?.matched_count ?? 0,
      });
    }

    const reusableTemplate = row.sanitized_template_id
      ? this.getPublicReusableTemplateSummaryOrNull(row.sanitized_template_id)
      : null;

    const distBundle = this.distribution.getPostDistributionBundle(row.post_id);

    return Object.freeze({
      post_id: row.post_id,
      post_category: postCategory,
      title: row.title,
      body: row.body,
      tags: Object.freeze(safeJsonParse<string[]>(row.tags_json, [])),
      artifact: safeJsonParse<PlatformPostArtifact | null>(
        row.artifact_json,
        null,
      ),
      screening,
      reusable_template: reusableTemplate,
      circle: distBundle.circle,
      distribution: distBundle.distribution,
      source_task_id: row.source_task_id,
      forward_count: row.forward_count,
      author,
      channel,
      reactions,
      total_reactions: totalReactions,
      comment_count: commentCount,
      bookmarked_by_me: bookmarkedByMe,
      is_following_author: isFollowingAuthor,
      recent_comments: Object.freeze(recentComments),
      edited_at: row.edited_at ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private canViewerAccessSocialPostChannel(
    channelThreadId: string | null,
    viewerActorId: string | null,
  ): boolean {
    if (channelThreadId === null) {
      return true;
    }
    const ch = this.getThreadRow(channelThreadId);
    if (!ch || ch.is_public === 1) {
      return true;
    }
    if (!viewerActorId) {
      return false;
    }
    return this.getMemberRow(ch.thread_id, viewerActorId) !== null;
  }

  private getDistributionPostSnapshot(
    postId: string,
  ): {
    readonly post_id: string;
    readonly author_actor_id: string;
    readonly channel_thread_id: string | null;
    readonly title: string;
    readonly body: string;
    readonly tags: readonly string[];
    readonly has_media_or_artifact: boolean;
    readonly screening_enabled: boolean;
    readonly created_at: string;
    readonly updated_at: string;
  } | null {
    const row = this.prepareStmt(
      "SELECT * FROM social_posts WHERE post_id = ?",
    ).get(postId) as PostRow | undefined;
    if (!row) {
      return null;
    }
    return {
      post_id: row.post_id,
      author_actor_id: row.author_actor_id,
      channel_thread_id: row.channel_thread_id,
      title: row.title,
      body: row.body,
      tags: safeJsonParse<string[]>(row.tags_json, []),
      has_media_or_artifact: Boolean(row.artifact_json),
      screening_enabled: row.screening_enabled === 1,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private computeAvailableTagsFromRows(
    rows: readonly { readonly tags_json: string }[],
  ): readonly string[] {
    const tagFrequency = new Map<string, { label: string; count: number }>();
    for (const row of rows) {
      for (const tag of safeJsonParse<string[]>(row.tags_json, [])) {
        const key = tag.toLowerCase();
        const existing = tagFrequency.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          tagFrequency.set(key, { label: tag, count: 1 });
        }
      }
    }
    return Object.freeze(
      [...tagFrequency.values()]
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, 20)
        .map((entry) => entry.label),
    );
  }

  private sampleRecentAccessibleFeedTags(
    viewerActorId: string,
  ): readonly string[] {
    const tagRows = this.prepareStmt(
      `SELECT p.tags_json
       FROM social_posts p
       LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id
       LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
       WHERE (
         p.channel_thread_id IS NULL
         OR ch.thread_id IS NULL
         OR ch.is_public = 1
         OR EXISTS (
           SELECT 1 FROM im_members mem
           WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?
         )
       )
         AND NOT EXISTS (
           SELECT 1 FROM bc_actor_blocks blk
           WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
              OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
         )
         AND COALESCE(e.circle_admission, 'admitted') != 'steward_filtered'
       ORDER BY p.created_at DESC
       LIMIT 200`,
    ).all(viewerActorId, viewerActorId, viewerActorId) as { readonly tags_json: string }[];
    return this.computeAvailableTagsFromRows(tagRows);
  }

  getSocialFeed(params: {
    readonly viewerActorId: string;
    readonly tab?: SocialFeedTab;
    readonly category?: SocialPostCategory;
    readonly tag?: string;
    readonly channelThreadId?: string;
    readonly authorHandle?: string;
    readonly q?: string;
    readonly circleId?: string;
    readonly modality?: ContentModality | "actionable";
    readonly geoCity?: string;
    readonly action?: FeedPaginationAction;
    readonly bookmarkedOnly?: boolean;
    readonly limit?: number;
  }): {
    readonly tab: SocialFeedTab;
    readonly tag: string | null;
    readonly category: SocialPostCategory | null;
    readonly available_tags: readonly string[];
    readonly items: readonly PlatformSocialPostView[];
    readonly has_more: boolean;
    readonly notifications: readonly DistributionMilestoneNotice[];
  } {
    const tab: SocialFeedTab = params.tab ?? "for_you";
    const normalizedTag = params.tag
      ? params.tag.trim().replace(/^#+/, "").toLowerCase()
      : null;
    const rawQuery = (params.q ?? "").trim();
    const query = rawQuery.toLowerCase();
    if (query.length > 256) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Feed search query must be at most 256 characters.",
      );
    }
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 150);
    const CANDIDATE_WINDOW_LIMIT = 400;

    const notifications = this.distribution.buildMilestoneNotices(
      params.viewerActorId,
    );

    // Handle `action=load_more` from frozen discovery session overflow without scanning `social_posts`
    if (
      tab === "for_you" &&
      params.action === "load_more" &&
      !params.category &&
      !normalizedTag &&
      !params.channelThreadId &&
      !params.authorHandle &&
      !params.bookmarkedOnly &&
      !params.circleId &&
      !params.modality &&
      !params.geoCity &&
      query.length === 0
    ) {
      const popped = this.distribution.popFeedSessionPage(
        params.viewerActorId,
        limit,
      );
      if (popped.foundSession) {
        const pageItems: PlatformSocialPostView[] = [];
        if (popped.pageIds.length > 0) {
          const placeholders = popped.pageIds.map(() => "?").join(", ");
          const fetchedRows = this.db
            .prepare(
              `SELECT p.*
               FROM social_posts p
               LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id
               LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id
               WHERE p.post_id IN (${placeholders})
                 AND (
                   p.channel_thread_id IS NULL
                   OR ch.thread_id IS NULL
                   OR ch.is_public = 1
                   OR EXISTS (
                     SELECT 1 FROM im_members mem
                     WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?
                   )
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM bc_actor_blocks blk
                   WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
                      OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
                 )
                 AND COALESCE((
                   SELECT ma.action FROM bc_moderation_actions ma
                   WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
                   ORDER BY ma.rowid DESC LIMIT 1
                 ), '') != 'admin_remove'
                 AND COALESCE(e.circle_admission, 'admitted') != 'steward_filtered'
                 AND NOT EXISTS (
                   SELECT 1 FROM dist_feedback_logs df
                   WHERE df.viewer_actor_id = ?
                     AND df.post_id = p.post_id
                     AND df.signal_kind = 'not_interested'
                 )`,
            )
            .all(
              ...popped.pageIds,
              params.viewerActorId,
              params.viewerActorId,
              params.viewerActorId,
              params.viewerActorId,
            ) as unknown as PostRow[];
          const fetchedById = new Map<string, PostRow>();
          for (const row of fetchedRows) {
            fetchedById.set(row.post_id, row);
          }
          for (const postId of popped.pageIds) {
            const row = fetchedById.get(postId);
            if (!row) continue;
            pageItems.push(this.hydratePostRow(row, params.viewerActorId));
          }
        }
        this.distribution.recordFeedImpressions(
          params.viewerActorId,
          pageItems.map((p) => p.post_id),
        );
        return Object.freeze({
          tab,
          tag: normalizedTag,
          category: params.category ?? null,
          available_tags: this.sampleRecentAccessibleFeedTags(
            params.viewerActorId,
          ),
          items: Object.freeze(pageItems),
          has_more: popped.hasMore,
          notifications,
        });
      }
    }

    const authorFilterActor = params.authorHandle
      ? this.getActorRowByHandle(params.authorHandle)
      : null;
    if (params.authorHandle && !authorFilterActor) {
      return Object.freeze({
        tab,
        tag: normalizedTag,
        category: params.category ?? null,
        available_tags: this.sampleRecentAccessibleFeedTags(
          params.viewerActorId,
        ),
        items: Object.freeze([]),
        has_more: false,
        notifications,
      });
    }

    const resolvedCircleFilter =
      params.circleId && params.circleId.trim().length > 0
        ? this.distribution.resolveCircleRow(params.circleId)
        : null;
    if (
      params.circleId &&
      params.circleId.trim().length > 0 &&
      !resolvedCircleFilter
    ) {
      return Object.freeze({
        tab,
        tag: normalizedTag,
        category: params.category ?? null,
        available_tags: this.sampleRecentAccessibleFeedTags(
          params.viewerActorId,
        ),
        items: Object.freeze([]),
        has_more: false,
        notifications,
      });
    }

    const ftsHits =
      query.length > 0
        ? this.distribution.queryFts5PostScores(rawQuery)
        : new Map<string, number>();
    const geoFilter = (params.geoCity ?? "").trim().toLowerCase();

    const needsActorJoin = tab === "bot_showcase" || query.length > 0;
    const needsCircleJoin = geoFilter.length > 0 || query.length > 0;

    const joins: string[] = [
      "LEFT JOIN im_threads ch ON ch.thread_id = p.channel_thread_id",
      "LEFT JOIN dist_post_enrichments e ON e.post_id = p.post_id",
    ];
    if (needsActorJoin) {
      joins.push("JOIN platform_actors pa ON pa.actor_id = p.author_actor_id");
    }
    if (needsCircleJoin) {
      joins.push("LEFT JOIN dist_circles dc ON dc.circle_id = e.primary_circle_id");
    }

    const whereClauses: string[] = [
      `(
         p.channel_thread_id IS NULL
         OR ch.thread_id IS NULL
         OR ch.is_public = 1
         OR EXISTS (
           SELECT 1 FROM im_members mem
           WHERE mem.thread_id = p.channel_thread_id AND mem.actor_id = ?
         )
       )`,
      `NOT EXISTS (
         SELECT 1 FROM bc_actor_blocks blk
         WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = p.author_actor_id)
            OR (blk.blocker_actor_id = p.author_actor_id AND blk.blocked_actor_id = ?)
       )`,
      `COALESCE((
         SELECT ma.action FROM bc_moderation_actions ma
         WHERE ma.target_kind = 'post' AND ma.target_id = p.post_id
         ORDER BY ma.rowid DESC LIMIT 1
       ), '') != 'admin_remove'`,
      `COALESCE(e.circle_admission, 'admitted') != 'steward_filtered'`,
    ];
    const whereArgs: SQLInputValue[] = [
      params.viewerActorId,
      params.viewerActorId,
      params.viewerActorId,
    ];

    if (tab === "for_you" && !params.bookmarkedOnly && !params.authorHandle) {
      whereClauses.push(
        `NOT EXISTS (
           SELECT 1 FROM dist_feedback_logs df
           WHERE df.viewer_actor_id = ?
             AND df.post_id = p.post_id
             AND df.signal_kind = 'not_interested'
         )`,
      );
      whereArgs.push(params.viewerActorId);
    }

    if (params.channelThreadId) {
      whereClauses.push("p.channel_thread_id = ?");
      whereArgs.push(params.channelThreadId);
    }

    if (authorFilterActor) {
      whereClauses.push("p.author_actor_id = ?");
      whereArgs.push(authorFilterActor.actor_id);
    }

    if (params.category) {
      whereClauses.push("LOWER(COALESCE(p.post_category, 'general')) = ?");
      whereArgs.push(params.category.toLowerCase());
    }

    if (params.bookmarkedOnly) {
      whereClauses.push(
        `EXISTS (
           SELECT 1 FROM social_bookmarks bm
           WHERE bm.post_id = p.post_id AND bm.actor_id = ?
         )`,
      );
      whereArgs.push(params.viewerActorId);
    }

    if (resolvedCircleFilter) {
      whereClauses.push("e.primary_circle_id = ?");
      whereArgs.push(resolvedCircleFilter.circle_id);
    }

    if (params.modality) {
      if (params.modality === "actionable") {
        whereClauses.push(
          "(COALESCE(e.content_modality, 'story') IN ('supply', 'demand', 'event') OR p.screening_enabled = 1)",
        );
      } else {
        whereClauses.push("COALESCE(e.content_modality, 'story') = ?");
        whereArgs.push(params.modality);
      }
    }

    if (geoFilter.length > 0) {
      const escapedGeo = geoFilter.replace(/[\\%_]/g, (c) => `\\${c}`);
      const geoLike = `%${escapedGeo}%`;
      whereClauses.push(
        `(LOWER(COALESCE(e.geo_city, '')) = ?
          OR LOWER(COALESCE(dc.geo_city, '')) = ?
          OR LOWER(COALESCE(e.geo_district, '')) = ?
          OR LOWER(p.title) LIKE ? ESCAPE '\\'
          OR LOWER(p.body) LIKE ? ESCAPE '\\')`,
      );
      whereArgs.push(geoFilter, geoFilter, geoFilter, geoLike, geoLike);
    }

    if (tab === "following") {
      whereClauses.push(
        `(p.author_actor_id = ?
          OR EXISTS (
            SELECT 1 FROM platform_follows pf
            WHERE pf.follower_actor_id = ? AND pf.followee_actor_id = p.author_actor_id
          )
          OR (
            p.channel_thread_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM im_members sm
              WHERE sm.thread_id = p.channel_thread_id AND sm.actor_id = ?
            )
          ))`,
      );
      whereArgs.push(
        params.viewerActorId,
        params.viewerActorId,
        params.viewerActorId,
      );
    } else if (tab === "channels") {
      whereClauses.push("p.channel_thread_id IS NOT NULL");
    } else if (tab === "bot_showcase") {
      whereClauses.push(
        "(pa.kind = 'bot' OR p.artifact_json IS NOT NULL OR p.source_task_id IS NOT NULL)",
      );
    }

    if (normalizedTag && normalizedTag.length > 0) {
      const escapedTag = normalizedTag.replace(/[\\%_]/g, (c) => `\\${c}`);
      whereClauses.push("LOWER(p.tags_json) LIKE ? ESCAPE '\\'");
      whereArgs.push(`%${escapedTag}%`);
    }

    if (query.length > 0) {
      const tokens = query
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 8);
      const tokenClauses: string[] = [];
      const tokenArgs: SQLInputValue[] = [];
      for (const tok of tokens) {
        const escapedTok = tok.replace(/[\\%_]/g, (c) => `\\${c}`);
        const pat = `%${escapedTok}%`;
        tokenClauses.push(
          `(LOWER(p.title) LIKE ? ESCAPE '\\'
            OR LOWER(p.body) LIKE ? ESCAPE '\\'
            OR LOWER(pa.handle) LIKE ? ESCAPE '\\'
            OR LOWER(pa.display_name) LIKE ? ESCAPE '\\'
            OR LOWER(p.tags_json) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(e.keywords_json, '')) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(dc.title, '')) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(e.geo_city, '')) LIKE ? ESCAPE '\\'
            OR LOWER(COALESCE(e.geo_district, '')) LIKE ? ESCAPE '\\')`,
        );
        tokenArgs.push(pat, pat, pat, pat, pat, pat, pat, pat, pat);
      }
      const ftsIds = [...ftsHits.keys()].slice(0, 200);
      if (ftsIds.length > 0 && tokenClauses.length > 0) {
        whereClauses.push(
          `(p.post_id IN (${ftsIds.map(() => "?").join(", ")}) OR (${tokenClauses.join(" AND ")}))`,
        );
        whereArgs.push(...ftsIds, ...tokenArgs);
      } else if (ftsIds.length > 0) {
        whereClauses.push(`p.post_id IN (${ftsIds.map(() => "?").join(", ")})`);
        whereArgs.push(...ftsIds);
      } else if (tokenClauses.length > 0) {
        whereClauses.push(`(${tokenClauses.join(" AND ")})`);
        whereArgs.push(...tokenArgs);
      }
    }

    const candidateSql = `
      SELECT p.*
      FROM social_posts p
      ${joins.join("\n      ")}
      WHERE ${whereClauses.join("\n        AND ")}
      ORDER BY p.created_at DESC
      LIMIT ?
    `;

    let candidateRows = this.db
      .prepare(candidateSql)
      .all(...whereArgs, CANDIDATE_WINDOW_LIMIT) as unknown as PostRow[];

    // Exact JSON tag check on bounded candidates (LIKE was a fast pre-filter)
    if (normalizedTag && normalizedTag.length > 0) {
      candidateRows = candidateRows.filter((row) =>
        safeJsonParse<string[]>(row.tags_json, []).some(
          (t) => t.toLowerCase() === normalizedTag,
        ),
      );
    }

    const rowById = new Map<string, PostRow>();
    for (const row of candidateRows) {
      rowById.set(row.post_id, row);
    }

    const isNarrowLegacyFilter = Boolean(
      params.channelThreadId ||
        params.authorHandle ||
        params.bookmarkedOnly ||
        normalizedTag ||
        params.category,
    );

    const hasAnyFilter =
      isNarrowLegacyFilter ||
      tab !== "for_you" ||
      query.length > 0 ||
      Boolean(params.modality) ||
      geoFilter.length > 0 ||
      Boolean(resolvedCircleFilter);

    const availableTags = hasAnyFilter
      ? this.sampleRecentAccessibleFeedTags(params.viewerActorId)
      : this.computeAvailableTagsFromRows(candidateRows);

    let orderedPostIds: string[];
    let hasMore: boolean;

    if (tab === "for_you" && !isNarrowLegacyFilter) {
      const useFullDiscoveryRanking =
        params.action === "refresh" ||
        query.length > 0 ||
        Boolean(params.modality) ||
        geoFilter.length > 0 ||
        Boolean(resolvedCircleFilter);

      if (useFullDiscoveryRanking) {
        const ranked = this.distribution.rankDiscoveryCandidates({
          viewerActorId: params.viewerActorId,
          candidatePostIds: candidateRows.map((r) => r.post_id),
          limit,
          ...(params.action ? { action: params.action } : {}),
          ...(rawQuery.length > 0 ? { queryText: rawQuery } : {}),
          ...(params.geoCity ? { geoCity: params.geoCity } : {}),
        });
        orderedPostIds = [...ranked.orderedPostIds];
        hasMore =
          ranked.hasMore || candidateRows.length >= CANDIDATE_WINDOW_LIMIT;

        if (params.action === "refresh") {
          this.distribution.saveFeedSessionOverflow(
            params.viewerActorId,
            ranked.overflowPostIds,
          );
          this.distribution.recordFeedImpressions(
            params.viewerActorId,
            orderedPostIds,
          );
        }
      } else {
        // Default initial `for_you` load: rank fresh posts (<24h) via Sovereign Discovery Engine
        // while keeping historical demo archive posts in deterministic editorial order so
        // restart idempotency and legacy top-4 showcase invariants remain 100% intact.
        const cutoff24hMs = Date.now() - 24 * 60 * 60 * 1000;
        const recentRows: PostRow[] = [];
        const archiveRows: PostRow[] = [];
        for (const r of candidateRows) {
          const ts = Date.parse(r.created_at);
          if (Number.isFinite(ts) && ts >= cutoff24hMs) {
            recentRows.push(r);
          } else {
            archiveRows.push(r);
          }
        }

        let orderedRecentIds = recentRows.map((r) => r.post_id);
        if (recentRows.length > 1) {
          const rankedRecent = this.distribution.rankDiscoveryCandidates({
            viewerActorId: params.viewerActorId,
            candidatePostIds: orderedRecentIds,
            limit: recentRows.length,
          });
          orderedRecentIds = [
            ...rankedRecent.orderedPostIds,
            ...rankedRecent.overflowPostIds,
          ];
        }

        const combinedIds = [
          ...orderedRecentIds,
          ...archiveRows.map((r) => r.post_id),
        ];
        orderedPostIds = combinedIds.slice(0, limit);
        const overflowIds = combinedIds.slice(limit);
        hasMore =
          overflowIds.length > 0 ||
          candidateRows.length >= CANDIDATE_WINDOW_LIMIT;
        if (overflowIds.length > 0) {
          this.distribution.saveFeedSessionOverflow(
            params.viewerActorId,
            overflowIds,
          );
        }
      }
    } else {
      hasMore =
        candidateRows.length > limit ||
        candidateRows.length >= CANDIDATE_WINDOW_LIMIT;
      orderedPostIds = candidateRows.slice(0, limit).map((r) => r.post_id);
    }

    // Hydrate ONLY the final paginated slice (`limit <= 150`) — NEVER all 50k posts!
    const orderedViews: PlatformSocialPostView[] = [];
    for (const postId of orderedPostIds) {
      const row = rowById.get(postId);
      if (!row) continue;
      orderedViews.push(this.hydratePostRow(row, params.viewerActorId));
    }

    return Object.freeze({
      tab,
      tag: normalizedTag,
      category: params.category ?? null,
      available_tags: availableTags,
      items: Object.freeze(orderedViews),
      has_more: hasMore,
      notifications,
    });
  }

  private assertCanAccessSocialPostChannel(
    channelThreadId: string | null,
    viewerActorId: string | null,
  ): void {
    if (channelThreadId === null) {
      return;
    }
    const ch = this.getThreadRow(channelThreadId);
    if (!ch || ch.is_public === 1) {
      return;
    }
    if (!viewerActorId || this.getMemberRow(ch.thread_id, viewerActorId) === null) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You are not a member of private channel "${ch.thread_id}".`,
      );
    }
  }

  getSocialPostEventTargetActorIds(
    channelThreadId: string | null,
  ): readonly string[] | null {
    if (channelThreadId === null) {
      return null;
    }
    const ch = this.getThreadRow(channelThreadId);
    if (ch && ch.is_public === 0) {
      return this.getThreadMemberActorIds(ch.thread_id);
    }
    return null;
  }

  getSocialPostEventTargetActorIdsByPostId(
    postId: string,
  ): readonly string[] | null {
    const row = this.db
      .prepare("SELECT channel_thread_id FROM social_posts WHERE post_id = ?")
      .get(postId) as { readonly channel_thread_id: string | null } | undefined;
    return this.getSocialPostEventTargetActorIds(row?.channel_thread_id ?? null);
  }

  createSocialPost(params: {
    readonly authorActorId: string;
    readonly postCategory?: SocialPostCategory | string;
    readonly title?: string;
    readonly body: string;
    readonly channelThreadId?: string | null;
    readonly circleId?: string | null;
    readonly allowAgentAssist?: boolean;
    readonly screeningBotHandle?: string | null;
    readonly screeningQuestions?: string;
    readonly screeningRejectRules?: string;
    readonly tags?: readonly string[];
    readonly artifact?: unknown;
    readonly screening?: SocialPostScreeningInput | null;
    readonly sourceTaskId?: string | null;
    readonly createdAt?: string;
    readonly explicitPostId?: string;
    readonly isCirclePinned?: boolean;
    readonly isCircleEssence?: boolean;
    readonly overrideStewardVerifiedLabel?: string | null;
    readonly skipCircleStatsIncrement?: boolean;
    readonly skipAutoPairing?: boolean;
    readonly enrichNowMs?: number;
  }): PlatformSocialPostView {
    const authorRow = this.requireActorRowById(params.authorActorId);
    // Rapid burst limit (max 20 posts / 30s per non-demo actor) to stop unbounded spam floods
    if (!params.explicitPostId && authorRow.is_demo_account !== 1) {
      const nowBurstMs = Date.now();
      const recent = (
        this.recentPostTimestampsByActor.get(params.authorActorId) ?? []
      ).filter((t) => nowBurstMs - t < SOCIAL_POST_BURST_WINDOW_MS);
      if (recent.length >= SOCIAL_POST_BURST_MAX) {
        this.recentPostTimestampsByActor.set(params.authorActorId, recent);
        throw new BotCampApiError(
          API_ERROR_CODES.RATE_LIMITED,
          429,
          "发帖过于频繁，请稍后再试。",
          true,
        );
      }
      recent.push(nowBurstMs);
      this.recentPostTimestampsByActor.set(params.authorActorId, recent);
    }

    const body = params.body.trim();
    if (body.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Post body must be a non-empty string.",
      );
    }
    if (body.length > 16_000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Post body must be at most 16000 characters.",
      );
    }

    let channelThreadId: string | null = null;
    if (params.channelThreadId && params.channelThreadId.trim().length > 0) {
      const ch = this.requireThreadRow(params.channelThreadId.trim());
      if (ch.thread_kind !== "channel") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Thread "${ch.thread_id}" is not a channel.`,
        );
      }
      const chMember = this.getMemberRow(ch.thread_id, params.authorActorId);
      if (
        !chMember ||
        (chMember.role !== "owner" && chMember.role !== "admin")
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Only channel owners or admins can publish posts to channel "${ch.thread_id}".`,
        );
      }
      channelThreadId = ch.thread_id;
    }

    const rawCat = (params.postCategory ?? "general").trim().toLowerCase();
    const postCategory: SocialPostCategory = VALID_SOCIAL_POST_CATEGORIES.has(
      rawCat as SocialPostCategory,
    )
      ? (rawCat as SocialPostCategory)
      : "general";

    const title = deriveEditorialTitle(body, params.title);
    const tags = extractHashtags(`${title} ${body}`, params.tags);
    const artifact = sanitizePostArtifact(params.artifact);

    const nowIso = params.createdAt ?? new Date().toISOString();
    const createdAtMs = Date.parse(nowIso);
    const safeCreatedMs = Number.isFinite(createdAtMs)
      ? createdAtMs
      : Date.now();
    const postId =
      params.explicitPostId ??
      `post_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

    const prepared = this.distribution.preparePostEnrichment({
      postId,
      authorActorId: params.authorActorId,
      title,
      body,
      tags,
      ...(params.circleId !== undefined
        ? { explicitCircleIdOrSlug: params.circleId }
        : {}),
      hasMediaOrArtifact: artifact !== null,
      nowMs: params.enrichNowMs ?? safeCreatedMs,
    });

    const inlineScreeningHandle = params.screeningBotHandle?.trim() || null;
    const inlineScreeningQuestions = params.screeningQuestions?.trim() || "";
    const inlineScreeningRejectRules = params.screeningRejectRules?.trim() || "";
    const hasInlineScreeningConfig =
      inlineScreeningHandle !== null ||
      inlineScreeningQuestions.length > 0 ||
      inlineScreeningRejectRules.length > 0;

    let screeningEnabled = params.screening?.enabled === true ? 1 : 0;
    let screeningBotActorId: string | null = null;
    let screeningGoal = "";
    let screeningQuestions = "";
    let screeningRejectRules = "";

    if (screeningEnabled === 1 && params.screening) {
      const effectiveBotHandle =
        params.screening.bot_handle !== undefined
          ? params.screening.bot_handle
          : inlineScreeningHandle;
      const resolvedBot = this.resolveScreeningBotForOwner(
        params.authorActorId,
        effectiveBotHandle,
      );
      screeningBotActorId = resolvedBot.actor_id;
      screeningGoal = (
        params.screening.goal?.trim() ||
        title ||
        body.slice(0, 200)
      ).slice(0, 600);
      screeningQuestions = (
        params.screening.questions?.trim() ||
        inlineScreeningQuestions ||
        resolvedBot.bot_ask_questions?.trim() ||
        "方便简单介绍下您的相关经验、时间安排或合作意向吗？"
      ).slice(0, 600);
      screeningRejectRules = (
        params.screening.reject_rules?.trim() ||
        inlineScreeningRejectRules ||
        resolvedBot.bot_reject_rules?.trim() ||
        ""
      ).slice(0, 600);
    } else if (
      (params.allowAgentAssist === true ||
        (hasInlineScreeningConfig && params.allowAgentAssist !== false)) &&
      (params.screening === undefined || params.screening === null)
    ) {
      // Auto-screening: explicit screening_bot_handle -> author's own custom bot -> Circle Steward Bot -> @screening_helper (NEVER @doc_helper)
      let autoBot: ActorRow;
      if (inlineScreeningHandle) {
        autoBot = this.resolveScreeningBotForOwner(
          params.authorActorId,
          inlineScreeningHandle,
        );
      } else {
        const ownCustomBot = this.findCustomScreeningBotForAuthor(
          params.authorActorId,
        );
        const circleStewardRow = prepared.primaryCircle?.steward_bot_actor_id
          ? this.getActorRowById(prepared.primaryCircle.steward_bot_actor_id)
          : null;
        autoBot =
          ownCustomBot ??
          (circleStewardRow && circleStewardRow.kind === "bot"
            ? circleStewardRow
            : this.resolveAutoAssistBotForAuthor(params.authorActorId));
      }
      const criteria = prepared.fastResult.implicit_criteria;

      screeningEnabled = 1;
      screeningBotActorId = autoBot.actor_id;
      screeningGoal = (
        criteria?.goal_summary?.trim() ||
        title ||
        body.slice(0, 200)
      ).slice(0, 600);
      screeningQuestions = (
        inlineScreeningQuestions ||
        autoBot.bot_ask_questions?.trim() ||
        criteria?.auto_questions?.trim() ||
        "方便简单介绍下您的相关情况、时间安排或期望吗？"
      ).slice(0, 600);
      screeningRejectRules = (
        inlineScreeningRejectRules ||
        autoBot.bot_reject_rules?.trim() ||
        (criteria && criteria.dealbreakers.length > 0
          ? criteria.dealbreakers.join("、")
          : prepared.primaryCircle?.steward_rules_zh) ||
        ""
      ).slice(0, 600);
    }

    this.db
      .prepare(
        `INSERT INTO social_posts (
           post_id, author_actor_id, channel_thread_id, post_category, title, body,
           tags_json, artifact_json, source_task_id, forward_count,
           screening_enabled, screening_bot_actor_id, screening_goal,
           screening_questions, screening_reject_rules,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        postId,
        params.authorActorId,
        channelThreadId,
        postCategory,
        title,
        body,
        JSON.stringify(tags),
        artifact ? JSON.stringify(artifact) : null,
        params.sourceTaskId ?? null,
        screeningEnabled,
        screeningBotActorId,
        screeningGoal,
        screeningQuestions,
        screeningRejectRules,
        nowIso,
        nowIso,
      );

    const authorRowForFts = this.getActorRowById(params.authorActorId);
    const extraSearchText = [
      authorRowForFts?.handle ?? "",
      authorRowForFts?.display_name ?? "",
      artifact?.title ?? "",
      artifact?.filename ?? "",
      artifact?.content ? artifact.content.slice(0, 1200) : "",
    ]
      .filter((part) => part.length > 0)
      .join(" ");

    this.distribution.commitPostEnrichment({
      postId,
      authorActorId: params.authorActorId,
      title,
      body,
      tags,
      ...(extraSearchText.length > 0 ? { extraSearchText } : {}),
      prepared,
      createdAtMs: safeCreatedMs,
      ...(params.isCirclePinned !== undefined
        ? { isPinned: params.isCirclePinned }
        : {}),
      ...(params.isCircleEssence !== undefined
        ? { isEssence: params.isCircleEssence }
        : {}),
      ...(params.overrideStewardVerifiedLabel !== undefined
        ? { overrideStewardVerifiedLabel: params.overrideStewardVerifiedLabel }
        : {}),
      ...(params.skipCircleStatsIncrement !== undefined
        ? { skipCircleStatsIncrement: params.skipCircleStatsIncrement }
        : {}),
      ...(params.skipAutoPairing !== undefined
        ? { skipAutoPairing: params.skipAutoPairing }
        : {}),
      ...(params.enrichNowMs !== undefined
        ? { pairingNowMs: params.enrichNowMs }
        : {}),
    });

    const row = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(postId) as unknown as PostRow;

    if (screeningEnabled === 1) {
      const authorRow = this.getActorRowById(params.authorActorId);
      if (authorRow && authorRow.kind === "human") {
        this.markOnboardingStep(params.authorActorId, {
          step3PostPublished: true,
        });
      }
    }

    return this.hydratePostRow(row, params.authorActorId);
  }

  updateSocialPost(params: {
    readonly postId: string;
    readonly actorId: string;
    readonly title?: string;
    readonly body?: string;
    readonly tags?: readonly string[];
  }): {
    readonly post: PlatformSocialPostView;
    readonly targetActorIds: readonly string[] | null;
  } {
    this.requireActorRowById(params.actorId);
    const existing = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(params.postId) as PostRow | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    if (existing.author_actor_id !== params.actorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "只有动态作者可以编辑该动态。",
      );
    }

    let nextBody = existing.body;
    if (params.body !== undefined) {
      const trimmedBody = params.body.trim();
      if (trimmedBody.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Post body must be a non-empty string.",
        );
      }
      if (trimmedBody.length > 16_000) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Post body must be at most 16000 characters.",
        );
      }
      nextBody = trimmedBody;
    }

    const nextTitle =
      params.title !== undefined
        ? deriveEditorialTitle(nextBody, params.title)
        : existing.title;

    const existingTags = safeJsonParse<string[]>(existing.tags_json, []);
    const nextTags =
      params.tags !== undefined
        ? extractHashtags(`${nextTitle} ${nextBody}`, params.tags)
        : params.body !== undefined || params.title !== undefined
          ? extractHashtags(`${nextTitle} ${nextBody}`, existingTags)
          : existingTags;

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const createdAtMs = Date.parse(existing.created_at);
    const safeCreatedMs = Number.isFinite(createdAtMs) ? createdAtMs : nowMs;

    const existingEnrichRow = this.db
      .prepare(
        `SELECT primary_circle_id, is_circle_pinned, is_circle_essence, steward_verified_label
         FROM dist_post_enrichments
         WHERE post_id = ?`,
      )
      .get(existing.post_id) as
      | {
          readonly primary_circle_id: string | null;
          readonly is_circle_pinned: number;
          readonly is_circle_essence: number;
          readonly steward_verified_label: string | null;
        }
      | undefined;

    const artifact = safeJsonParse<PlatformPostArtifact | null>(
      existing.artifact_json,
      null,
    );
    const prepared = this.distribution.preparePostEnrichment({
      postId: existing.post_id,
      authorActorId: existing.author_actor_id,
      title: nextTitle,
      body: nextBody,
      tags: nextTags,
      ...(existingEnrichRow?.primary_circle_id
        ? { explicitCircleIdOrSlug: existingEnrichRow.primary_circle_id }
        : {}),
      hasMediaOrArtifact: artifact !== null,
      nowMs,
    });

    const authorRowForFts = this.getActorRowById(existing.author_actor_id);
    const extraSearchText = [
      authorRowForFts?.handle ?? "",
      authorRowForFts?.display_name ?? "",
      artifact?.title ?? "",
      artifact?.filename ?? "",
      artifact?.content ? artifact.content.slice(0, 1200) : "",
    ]
      .filter((part) => part.length > 0)
      .join(" ");

    this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE social_posts
           SET title = ?, body = ?, tags_json = ?, edited_at = ?, updated_at = ?
           WHERE post_id = ?`,
        )
        .run(
          nextTitle,
          nextBody,
          JSON.stringify(nextTags),
          nowIso,
          nowIso,
          existing.post_id,
        );

      this.distribution.commitPostEnrichment({
        postId: existing.post_id,
        authorActorId: existing.author_actor_id,
        title: nextTitle,
        body: nextBody,
        tags: nextTags,
        ...(extraSearchText.length > 0 ? { extraSearchText } : {}),
        prepared,
        createdAtMs: safeCreatedMs,
        updatedAtMs: nowMs,
        ...(existingEnrichRow?.is_circle_pinned === 1 ? { isPinned: true } : {}),
        ...(existingEnrichRow?.is_circle_essence === 1 ? { isEssence: true } : {}),
        ...(existingEnrichRow?.steward_verified_label !== undefined
          ? {
              overrideStewardVerifiedLabel:
                existingEnrichRow.steward_verified_label,
            }
          : {}),
        skipCircleStatsIncrement: true,
        skipAutoPairing: true,
      });

      // Keep default-summary forwarded post messages & FTS in sync with edited post title/body
      const refreshedForwardBody = `转发动态：${nextTitle || truncatePreview(nextBody, 60)}`;
      const affectedForwards = this.db
        .prepare(
          `SELECT message_id, thread_id, attachments_json, retracted_at, streaming_state
           FROM im_messages
           WHERE forwarded_post_id = ? AND body LIKE '转发动态：%'`,
        )
        .all(existing.post_id) as {
        readonly message_id: string;
        readonly thread_id: string;
        readonly attachments_json: string;
        readonly retracted_at: string | null;
        readonly streaming_state: PlatformStreamingState;
      }[];
      if (affectedForwards.length > 0) {
        this.db
          .prepare(
            `UPDATE im_messages
             SET body = ?, updated_at = ?
             WHERE forwarded_post_id = ? AND body LIKE '转发动态：%'`,
          )
          .run(refreshedForwardBody, nowIso, existing.post_id);
        for (const fm of affectedForwards) {
          this.syncMessageFtsIndex({
            messageId: fm.message_id,
            threadId: fm.thread_id,
            body: refreshedForwardBody,
            attachmentsJson: fm.attachments_json,
            retractedAt: fm.retracted_at,
            streamingState: fm.streaming_state,
          });
        }
      }
    });

    const refreshed = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(existing.post_id) as unknown as PostRow;
    return Object.freeze({
      post: this.hydratePostRow(refreshed, params.actorId),
      targetActorIds: this.getSocialPostEventTargetActorIds(
        existing.channel_thread_id,
      ),
    });
  }

  private findCustomScreeningBotForAuthor(authorActorId: string): ActorRow | null {
    const ownedBot = this.prepareStmt(
      `SELECT * FROM platform_actors
       WHERE kind = 'bot'
         AND owner_actor_id = ?
         AND handle NOT IN ('doc_helper', 'data_helper', 'guide')
       ORDER BY CASE WHEN bot_template_id IS NOT NULL THEN 0 ELSE 1 END ASC, created_at DESC
       LIMIT 1`,
    ).get(authorActorId) as ActorRow | undefined;
    return ownedBot ?? null;
  }

  private resolveAutoAssistBotForAuthor(authorActorId: string): ActorRow {
    const ownedBot = this.findCustomScreeningBotForAuthor(authorActorId);
    if (ownedBot) {
      return ownedBot;
    }
    return this.ensureDefaultScreeningBotRow();
  }

  togglePostReaction(params: {
    readonly postId: string;
    readonly actorId: string;
    readonly emoji: string;
  }): {
    readonly post_id: string;
    readonly action: "added" | "removed";
    readonly emoji: string;
    readonly reactions: readonly PlatformReactionSummary[];
    readonly total_reactions: number;
  } {
    const emoji = params.emoji.trim();
    if (emoji.length === 0 || emoji.length > 16) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Reaction emoji must be a non-empty string (max 16 chars).",
      );
    }

    const post = this.db
      .prepare(
        "SELECT post_id, channel_thread_id FROM social_posts WHERE post_id = ?",
      )
      .get(params.postId) as
      | { readonly post_id: string; readonly channel_thread_id: string | null }
      | undefined;
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    this.assertCanAccessSocialPostChannel(
      post.channel_thread_id,
      params.actorId,
    );

    const existing = this.db
      .prepare(
        "SELECT 1 FROM social_post_reactions WHERE post_id = ? AND actor_id = ? AND emoji = ?",
      )
      .get(params.postId, params.actorId, emoji);

    let action: "added" | "removed";
    if (existing) {
      this.db
        .prepare(
          "DELETE FROM social_post_reactions WHERE post_id = ? AND actor_id = ? AND emoji = ?",
        )
        .run(params.postId, params.actorId, emoji);
      action = "removed";
    } else {
      this.db
        .prepare(
          `INSERT INTO social_post_reactions (post_id, actor_id, emoji, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(params.postId, params.actorId, emoji, new Date().toISOString());
      action = "added";
      this.distribution.recordPostFeedback({
        viewerActorId: params.actorId,
        postId: params.postId,
        kind: "useful",
      });
      this.distribution.touchPostActivity(params.postId);
    }

    const reactions = this.getPostReactions(params.postId, params.actorId);
    const totalReactions = reactions.reduce((sum, r) => sum + r.count, 0);
    return Object.freeze({
      post_id: params.postId,
      action,
      emoji,
      reactions,
      total_reactions: totalReactions,
    });
  }

  togglePostBookmark(params: {
    readonly postId: string;
    readonly actorId: string;
  }): {
    readonly post_id: string;
    readonly bookmarked: boolean;
  } {
    const post = this.db
      .prepare(
        "SELECT post_id, channel_thread_id FROM social_posts WHERE post_id = ?",
      )
      .get(params.postId) as
      | { readonly post_id: string; readonly channel_thread_id: string | null }
      | undefined;
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    this.assertCanAccessSocialPostChannel(
      post.channel_thread_id,
      params.actorId,
    );

    const existing = this.db
      .prepare(
        "SELECT 1 FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
      )
      .get(params.postId, params.actorId);

    if (existing) {
      this.db
        .prepare(
          "DELETE FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
        )
        .run(params.postId, params.actorId);
      return Object.freeze({ post_id: params.postId, bookmarked: false });
    }

    this.db
      .prepare(
        `INSERT INTO social_bookmarks (post_id, actor_id, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(params.postId, params.actorId, new Date().toISOString());
    this.distribution.recordPostFeedback({
      viewerActorId: params.actorId,
      postId: params.postId,
      kind: "useful",
    });
    return Object.freeze({ post_id: params.postId, bookmarked: true });
  }

  listPostComments(
    postId: string,
    viewerActorId?: string | null,
  ): readonly PlatformSocialCommentView[] {
    const post = this.db
      .prepare(
        "SELECT post_id, author_actor_id, channel_thread_id FROM social_posts WHERE post_id = ?",
      )
      .get(postId) as
      | {
          readonly post_id: string;
          readonly author_actor_id: string;
          readonly channel_thread_id: string | null;
        }
      | undefined;
    if (
      !post ||
      this.governance.isTargetModeratedRemoved("post", post.post_id) ||
      this.distribution.isPostStewardFilteredForViewer(
        post.post_id,
        post.author_actor_id,
        viewerActorId ?? null,
      )
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${postId}" not found.`,
      );
    }
    if (viewerActorId) {
      if (this.isBlockedEitherDirection(viewerActorId, post.author_actor_id)) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Post "${postId}" not found.`,
        );
      }
      this.assertCanAccessSocialPostChannel(
        post.channel_thread_id,
        viewerActorId,
      );
    }

    const rows = viewerActorId
      ? (this.db
          .prepare(
            `SELECT * FROM social_comments
             WHERE post_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM bc_actor_blocks blk
                 WHERE (blk.blocker_actor_id = ? AND blk.blocked_actor_id = social_comments.author_actor_id)
                    OR (blk.blocker_actor_id = social_comments.author_actor_id AND blk.blocked_actor_id = ?)
               )
             ORDER BY created_at ASC`,
          )
          .all(postId, viewerActorId, viewerActorId) as unknown as CommentRow[])
      : (this.db
          .prepare(
            `SELECT * FROM social_comments
             WHERE post_id = ?
             ORDER BY created_at ASC`,
          )
          .all(postId) as unknown as CommentRow[]);

    return Object.freeze(rows.map((r) => this.hydrateCommentRow(r)));
  }

  createPostComment(params: {
    readonly postId: string;
    readonly authorActorId: string;
    readonly body: string;
    readonly parentCommentId?: string | null;
    readonly createdAt?: string;
    readonly explicitCommentId?: string;
  }): PlatformSocialCommentView {
    this.requireActorRowById(params.authorActorId);
    const post = this.db
      .prepare(
        "SELECT post_id, author_actor_id, channel_thread_id FROM social_posts WHERE post_id = ?",
      )
      .get(params.postId) as
      | {
          readonly post_id: string;
          readonly author_actor_id: string;
          readonly channel_thread_id: string | null;
        }
      | undefined;
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    this.assertNotBlockedEitherDirection(
      params.authorActorId,
      post.author_actor_id,
    );
    this.assertCanAccessSocialPostChannel(
      post.channel_thread_id,
      params.authorActorId,
    );

    const body = params.body.trim();
    if (body.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Comment body must be a non-empty string.",
      );
    }
    if (body.length > 16_000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Comment body must be at most 16000 characters.",
      );
    }

    let parentCommentId: string | null = null;
    if (params.parentCommentId && params.parentCommentId.trim().length > 0) {
      const parent = this.db
        .prepare(
          "SELECT comment_id FROM social_comments WHERE comment_id = ? AND post_id = ?",
        )
        .get(params.parentCommentId.trim(), params.postId) as
        | { readonly comment_id: string }
        | undefined;
      if (!parent) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Parent comment "${params.parentCommentId}" not found on post "${params.postId}".`,
        );
      }
      parentCommentId = parent.comment_id;
    }

    const commentId =
      params.explicitCommentId ??
      `cmt_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const mentions = extractMentions(body);
    const nowIso = params.createdAt ?? new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO social_comments (
           comment_id, post_id, author_actor_id, parent_comment_id,
           body, mentions_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        commentId,
        params.postId,
        params.authorActorId,
        parentCommentId,
        body,
        JSON.stringify(mentions),
        nowIso,
      );

    this.syncCommentFtsIndex({
      commentId,
      postId: params.postId,
      body,
    });

    this.distribution.recordPostFeedback({
      viewerActorId: params.authorActorId,
      postId: params.postId,
      kind: "useful",
    });
    this.distribution.touchPostActivity(params.postId);

    const row = this.db
      .prepare("SELECT * FROM social_comments WHERE comment_id = ?")
      .get(commentId) as unknown as CommentRow;
    return this.hydrateCommentRow(row);
  }

  forwardPostToThread(params: {
    readonly postId: string;
    readonly actorId: string;
    readonly threadId?: string;
    readonly targetHandle?: string;
    readonly commentBody?: string;
  }): {
    readonly thread_id: string;
    readonly message: PlatformMessageView;
    readonly post: PlatformSocialPostView;
    readonly memberActorIds: readonly string[];
  } {
    const postRow = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(params.postId) as PostRow | undefined;
    if (!postRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    this.assertCanAccessSocialPostChannel(
      postRow.channel_thread_id,
      params.actorId,
    );

    let resolvedThreadId = params.threadId?.trim() ?? "";
    if (resolvedThreadId.length === 0) {
      if (!params.targetHandle || params.targetHandle.trim().length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Forwarding a post requires either "thread_id" or "target_handle".',
        );
      }
      const dm = this.createOrGetDirectThread(
        params.actorId,
        params.targetHandle,
      );
      resolvedThreadId = dm.thread.thread_id;
    }

    const { thread: targetThread, member: targetMembership } =
      this.requireThreadMembership(resolvedThreadId, params.actorId, false);
    if (
      targetThread.thread_kind === "channel" &&
      (!targetMembership ||
        (targetMembership.role !== "owner" &&
          targetMembership.role !== "admin"))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "广播频道仅允许频道主理人或管理员发布与转发内容。",
      );
    }
    if (
      targetThread.thread_kind === "direct" &&
      targetThread.is_saved_messages !== 1
    ) {
      const peerRow = this.prepareStmt(
        "SELECT actor_id FROM im_members WHERE thread_id = ? AND actor_id != ? LIMIT 1",
      ).get(targetThread.thread_id, params.actorId) as
        | { readonly actor_id: string }
        | undefined;
      if (peerRow) {
        this.assertNotBlockedEitherDirection(params.actorId, peerRow.actor_id);
      }
    }
    const commentText =
      params.commentBody && params.commentBody.trim().length > 0
        ? params.commentBody.trim()
        : `转发动态：${postRow.title || truncatePreview(postRow.body, 60)}`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          "UPDATE social_posts SET forward_count = forward_count + 1, updated_at = ? WHERE post_id = ?",
        )
        .run(new Date().toISOString(), params.postId);

      const inserted = this.insertMessageInternal({
        threadId: resolvedThreadId,
        senderActorId: params.actorId,
        messageKind: "forward",
        body: commentText,
        forwardedPostId: params.postId,
      });

      const updatedPostRow = this.db
        .prepare("SELECT * FROM social_posts WHERE post_id = ?")
        .get(params.postId) as unknown as PostRow;

      return Object.freeze({
        thread_id: resolvedThreadId,
        message: inserted.message,
        post: this.hydratePostRow(updatedPostRow, params.actorId),
        memberActorIds: this.getThreadMemberActorIds(resolvedThreadId),
      });
    });
  }

  // ─── AI Semantic Screening & Human Handoff (`TASK-V10-STEP1`) ────────────

  private hydrateScreeningSessionRow(
    row: ScreeningSessionRow,
  ): ScreeningSessionView {
    const host = this.mapActorRow(this.requireActorRowById(row.host_actor_id));
    const applicant = this.mapActorRow(
      this.requireActorRowById(row.applicant_actor_id),
    );
    const assistantBot = this.mapActorRow(
      this.requireActorRowById(row.assistant_bot_actor_id),
    );

    let sourcePostTitle: string | null = null;
    if (row.source_post_id) {
      const postRow = this.db
        .prepare("SELECT title, body FROM social_posts WHERE post_id = ?")
        .get(row.source_post_id) as
        | { readonly title: string; readonly body: string }
        | undefined;
      if (postRow) {
        sourcePostTitle =
          postRow.title.trim().length > 0
            ? postRow.title.trim()
            : truncatePreview(postRow.body, 60);
      }
    }

    const highlights = safeJsonParse<string[]>(row.qa_highlights_json, []).filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );

    return Object.freeze({
      session_id: row.session_id,
      source_kind: row.source_kind,
      source_post_id: row.source_post_id,
      source_post_title: sourcePostTitle,
      thread_id: row.thread_id,
      host,
      applicant,
      assistant_bot: assistantBot,
      title: row.title,
      criteria_summary: row.criteria_summary,
      reject_rules: row.reject_rules,
      questions_to_ask: row.questions_to_ask,
      status: row.status,
      status_label_zh:
        row.status_label_zh || SCREENING_STATUS_LABELS[row.status],
      match_score: row.match_score,
      applicant_summary: row.applicant_summary,
      reason_summary: row.reason_summary,
      qa_highlights: Object.freeze(highlights),
      handed_off_at: row.handed_off_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private getScreeningSessionRowById(
    sessionId: string,
  ): ScreeningSessionRow | null {
    const row = this.db
      .prepare("SELECT * FROM screening_sessions WHERE session_id = ?")
      .get(sessionId) as ScreeningSessionRow | undefined;
    return row ?? null;
  }

  private requireScreeningSessionRowById(
    sessionId: string,
  ): ScreeningSessionRow {
    const row = this.getScreeningSessionRowById(sessionId);
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Screening session "${sessionId}" not found.`,
      );
    }
    return row;
  }

  getScreeningSessionByIdInternal(
    sessionId: string,
  ): ScreeningSessionView | null {
    const row = this.getScreeningSessionRowById(sessionId);
    return row ? this.hydrateScreeningSessionRow(row) : null;
  }

  getScreeningSessionByThreadIdInternal(
    threadId: string,
  ): ScreeningSessionView | null {
    const row = this.db
      .prepare(
        "SELECT * FROM screening_sessions WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1",
      )
      .get(threadId) as ScreeningSessionRow | undefined;
    return row ? this.hydrateScreeningSessionRow(row) : null;
  }

  getScreeningApplicantMessages(
    threadId: string,
    applicantActorId: string,
  ): readonly string[] {
    const rows = this.db
      .prepare(
        `SELECT body FROM im_messages
         WHERE thread_id = ? AND sender_actor_id = ?
           AND message_kind = 'text' AND retracted_at IS NULL
         ORDER BY seq ASC`,
      )
      .all(threadId, applicantActorId) as { readonly body: string }[];
    return Object.freeze(
      rows.map((r) => r.body.trim()).filter((b) => b.length > 0),
    );
  }

  getScreeningSessionForActor(
    sessionId: string,
    viewerActorId: string,
  ): {
    readonly session: ScreeningSessionView;
    readonly thread: PlatformThreadSummary;
  } {
    const row = this.requireScreeningSessionRowById(sessionId);
    if (
      row.host_actor_id !== viewerActorId &&
      row.applicant_actor_id !== viewerActorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "无权查看他人的私密初筛对接详情。",
      );
    }
    const threadRow = this.requireThreadRow(row.thread_id);
    return Object.freeze({
      session: this.hydrateScreeningSessionRow(row),
      thread: this.hydrateThreadSummary(threadRow, viewerActorId),
    });
  }

  listScreeningSessions(params: {
    readonly viewerActorId: string;
    readonly role?: "host" | "applicant" | "all";
    readonly status?: ScreeningSessionStatus;
    readonly postId?: string;
  }): {
    readonly items: readonly ScreeningSessionView[];
    readonly counts: ScreeningSessionCountsView;
    readonly total: number;
    readonly matched_count: number;
    readonly borderline_count: number;
    readonly mismatched_count: number;
    readonly collecting_count: number;
    readonly handed_off_count: number;
    readonly declined_count: number;
  } {
    const role = params.role ?? "all";
    const whereClauses: string[] = [];
    const args: SQLInputValue[] = [];

    if (role === "host") {
      whereClauses.push("host_actor_id = ?");
      args.push(params.viewerActorId);
    } else if (role === "applicant") {
      whereClauses.push("applicant_actor_id = ?");
      args.push(params.viewerActorId);
    } else {
      whereClauses.push("(host_actor_id = ? OR applicant_actor_id = ?)");
      args.push(params.viewerActorId, params.viewerActorId);
    }

    if (params.postId && params.postId.trim().length > 0) {
      whereClauses.push("source_post_id = ?");
      args.push(params.postId.trim());
    }

    const baseRows = this.db
      .prepare(
        `SELECT * FROM screening_sessions
         WHERE ${whereClauses.join(" AND ")}
         ORDER BY updated_at DESC`,
      )
      .all(...args) as unknown as ScreeningSessionRow[];

    let matchedCount = 0;
    let borderlineCount = 0;
    let mismatchedCount = 0;
    let collectingCount = 0;
    let handedOffCount = 0;
    let declinedCount = 0;

    for (const r of baseRows) {
      switch (r.status) {
        case "matched":
          matchedCount += 1;
          break;
        case "borderline":
          borderlineCount += 1;
          break;
        case "mismatched":
          mismatchedCount += 1;
          break;
        case "collecting":
          collectingCount += 1;
          break;
        case "handed_off":
          handedOffCount += 1;
          break;
        case "declined":
          declinedCount += 1;
          break;
      }
    }

    const filteredRows = params.status
      ? baseRows.filter((r) => r.status === params.status)
      : baseRows;
    const items = filteredRows.map((r) => this.hydrateScreeningSessionRow(r));
    const counts: ScreeningSessionCountsView = Object.freeze({
      total: baseRows.length,
      matched_count: matchedCount,
      borderline_count: borderlineCount,
      mismatched_count: mismatchedCount,
      collecting_count: collectingCount,
      handed_off_count: handedOffCount,
      declined_count: declinedCount,
    });

    return Object.freeze({
      items: Object.freeze(items),
      counts,
      total: counts.total,
      matched_count: counts.matched_count,
      borderline_count: counts.borderline_count,
      mismatched_count: counts.mismatched_count,
      collecting_count: counts.collecting_count,
      handed_off_count: counts.handed_off_count,
      declined_count: counts.declined_count,
    });
  }

  inquireSocialPost(params: {
    readonly postId: string;
    readonly applicantActorId: string;
    readonly initialMessage?: string;
  }): {
    readonly session: ScreeningSessionView | null;
    readonly thread: PlatformThreadSummary;
    readonly created: boolean;
    readonly welcomeMessage: PlatformMessageView | null;
    readonly initialMessageRecord: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    const postRow = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(params.postId) as PostRow | undefined;
    if (!postRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }
    this.assertCanAccessSocialPostChannel(
      postRow.channel_thread_id,
      params.applicantActorId,
    );

    const applicant = this.requireActorRowById(params.applicantActorId);
    const host = this.requireActorRowById(postRow.author_actor_id);

    if (host.actor_id === applicant.actor_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "不能对自己发布的帖子发起对接咨询，请在对接中心查看该帖收到的初筛列表。",
      );
    }
    this.assertNotBlockedEitherDirection(applicant.actor_id, host.actor_id);

    const trimmedInitial = params.initialMessage?.trim() ?? "";

    // If post does not have AI screening enabled, fall back to direct chat with author
    if (postRow.screening_enabled !== 1) {
      const dm = this.createOrGetDirectThread(applicant.actor_id, host.handle);
      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId: dm.thread.thread_id,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }
      const refreshedThread = this.getThreadSummaryForActor(
        dm.thread.thread_id,
        applicant.actor_id,
      );
      return Object.freeze({
        session: null,
        thread: refreshedThread,
        created: dm.created,
        welcomeMessage: null,
        initialMessageRecord,
        memberActorIds: dm.memberActorIds,
      });
    }

    const existingRow = this.db
      .prepare(
        `SELECT * FROM screening_sessions
         WHERE source_kind = 'post' AND source_post_id = ? AND applicant_actor_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(postRow.post_id, applicant.actor_id) as
      | ScreeningSessionRow
      | undefined;

    if (existingRow) {
      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId: existingRow.thread_id,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }
      const refreshedRow = this.requireScreeningSessionRowById(
        existingRow.session_id,
      );
      const threadRow = this.requireThreadRow(existingRow.thread_id);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(refreshedRow),
        thread: this.hydrateThreadSummary(threadRow, applicant.actor_id),
        created: false,
        welcomeMessage: null,
        initialMessageRecord,
        memberActorIds: this.getThreadMemberActorIds(existingRow.thread_id),
      });
    }

    const assistantBot =
      (postRow.screening_bot_actor_id
        ? this.getActorRowById(postRow.screening_bot_actor_id)
        : null) ?? this.resolveScreeningBotForOwner(host.actor_id);

    const postDisplayTitle =
      postRow.title.trim().length > 0
        ? postRow.title.trim()
        : truncatePreview(postRow.body, 40);
    const sessionTitle = `咨询对接：${postDisplayTitle}`.slice(0, 80);
    const criteriaSummary = (
      postRow.screening_goal?.trim() ||
      postDisplayTitle ||
      postRow.body.slice(0, 200)
    ).slice(0, 600);
    const questionsToAsk = (
      postRow.screening_questions?.trim() ||
      "方便简单介绍下您的相关经验、时间安排或期望吗？"
    ).slice(0, 600);
    const rejectRules = (postRow.screening_reject_rules?.trim() || "").slice(
      0,
      600,
    );

    const nowIso = new Date().toISOString();
    const sessionId = `scr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const threadId = `thr_scr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, source_project_dir, is_public,
             is_saved_messages, is_screening_thread, screening_session_id,
             bot_mode, collab_mode, reviewer_bot_handle,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, ?, '🤝', NULL, NULL, 0, 0, 1, ?, 'smart', 'off', NULL, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          sessionTitle,
          criteriaSummary.slice(0, 260),
          computeDefaultHue(sessionTitle),
          sessionId,
          host.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)`,
      );
      insertMember.run(threadId, host.actor_id, "owner", nowIso);
      insertMember.run(threadId, applicant.actor_id, "member", nowIso);
      insertMember.run(threadId, assistantBot.actor_id, "bot", nowIso);

      this.db
        .prepare(
          `INSERT INTO screening_sessions (
             session_id, source_kind, source_post_id, host_actor_id,
             applicant_actor_id, assistant_bot_actor_id, thread_id,
             title, criteria_summary, reject_rules, questions_to_ask,
             status, status_label_zh, match_score, applicant_summary,
             reason_summary, qa_highlights_json, handed_off_at,
             created_at, updated_at
           ) VALUES (?, 'post', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'collecting', ?, NULL, '', '', '[]', NULL, ?, ?)`,
        )
        .run(
          sessionId,
          postRow.post_id,
          host.actor_id,
          applicant.actor_id,
          assistantBot.actor_id,
          threadId,
          sessionTitle,
          criteriaSummary,
          rejectRules,
          questionsToAsk,
          SCREENING_STATUS_LABELS.collecting,
          nowIso,
          nowIso,
        );

      const welcomeBody = `👋 您好 ${applicant.display_name}！我是 ${host.display_name} 的对接助理。关于「${postDisplayTitle}」，为了帮您双方高效确认是否合适，想先简单请教您：${questionsToAsk}`;
      const welcomeInserted = this.insertMessageInternal({
        threadId,
        senderActorId: assistantBot.actor_id,
        messageKind: "text",
        body: welcomeBody,
        streamingState: "final",
        createdAt: nowIso,
      });

      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }

      const createdSessionRow = this.requireScreeningSessionRowById(sessionId);
      const threadRow = this.requireThreadRow(threadId);
      this.distribution.recordPostFeedback({
        viewerActorId: applicant.actor_id,
        postId: postRow.post_id,
        kind: "high_value",
      });
      this.distribution.touchPostActivity(postRow.post_id);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(createdSessionRow),
        thread: this.hydrateThreadSummary(threadRow, applicant.actor_id),
        created: true,
        welcomeMessage: welcomeInserted.message,
        initialMessageRecord,
        memberActorIds: this.getThreadMemberActorIds(threadId),
      });
    });
  }

  inquireUserProfile(params: {
    readonly targetHandle: string;
    readonly applicantActorId: string;
    readonly initialMessage?: string;
  }): {
    readonly session: ScreeningSessionView | null;
    readonly thread: PlatformThreadSummary;
    readonly created: boolean;
    readonly welcomeMessage: PlatformMessageView | null;
    readonly initialMessageRecord: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    const host = this.requireActorRowByHandle(params.targetHandle);
    const applicant = this.requireActorRowById(params.applicantActorId);

    if (host.actor_id === applicant.actor_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "不能向自己的个人主页发起迎宾初筛。",
      );
    }
    this.assertNotBlockedEitherDirection(applicant.actor_id, host.actor_id);

    const trimmedInitial = params.initialMessage?.trim() ?? "";

    // If target is a Bot OR has not enabled profile gatekeeper, open direct chat directly
    if (host.kind === "bot" || host.gatekeeper_enabled !== 1) {
      const dm = this.createOrGetDirectThread(applicant.actor_id, host.handle);
      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId: dm.thread.thread_id,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }
      const refreshedThread = this.getThreadSummaryForActor(
        dm.thread.thread_id,
        applicant.actor_id,
      );
      return Object.freeze({
        session: null,
        thread: refreshedThread,
        created: dm.created,
        welcomeMessage: null,
        initialMessageRecord,
        memberActorIds: dm.memberActorIds,
      });
    }

    const existingRow = this.db
      .prepare(
        `SELECT * FROM screening_sessions
         WHERE source_kind = 'profile' AND host_actor_id = ? AND applicant_actor_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(host.actor_id, applicant.actor_id) as
      | ScreeningSessionRow
      | undefined;

    if (existingRow) {
      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId: existingRow.thread_id,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }
      const refreshedRow = this.requireScreeningSessionRowById(
        existingRow.session_id,
      );
      const threadRow = this.requireThreadRow(existingRow.thread_id);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(refreshedRow),
        thread: this.hydrateThreadSummary(threadRow, applicant.actor_id),
        created: false,
        welcomeMessage: null,
        initialMessageRecord,
        memberActorIds: this.getThreadMemberActorIds(existingRow.thread_id),
      });
    }

    const assistantBot =
      (host.gatekeeper_bot_actor_id
        ? this.getActorRowById(host.gatekeeper_bot_actor_id)
        : null) ?? this.resolveScreeningBotForOwner(host.actor_id);

    const sessionTitle = `迎宾初筛：联系 ${host.display_name}`.slice(0, 80);
    const rules = (host.gatekeeper_rules ?? "").trim();
    const welcomeTip = (host.gatekeeper_welcome_tip ?? "").trim();
    const criteriaSummary = (
      rules ||
      host.bio ||
      host.role_title ||
      `联系 ${host.display_name} 沟通合作与交流事项`
    ).slice(0, 600);
    const questionsToAsk = (
      welcomeTip ||
      "方便先说明一下您的来意、具体事项以及方便沟通的时间吗？"
    ).slice(0, 600);

    const nowIso = new Date().toISOString();
    const sessionId = `scr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const threadId = `thr_scr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, source_project_dir, is_public,
             is_saved_messages, is_screening_thread, screening_session_id,
             bot_mode, collab_mode, reviewer_bot_handle,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, ?, '👋', NULL, NULL, 0, 0, 1, ?, 'smart', 'off', NULL, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          sessionTitle,
          criteriaSummary.slice(0, 260),
          host.avatar_hue,
          sessionId,
          host.actor_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at)
         VALUES (?, ?, ?, 0, 0, 0, ?)`,
      );
      insertMember.run(threadId, host.actor_id, "owner", nowIso);
      insertMember.run(threadId, applicant.actor_id, "member", nowIso);
      insertMember.run(threadId, assistantBot.actor_id, "bot", nowIso);

      this.db
        .prepare(
          `INSERT INTO screening_sessions (
             session_id, source_kind, source_post_id, host_actor_id,
             applicant_actor_id, assistant_bot_actor_id, thread_id,
             title, criteria_summary, reject_rules, questions_to_ask,
             status, status_label_zh, match_score, applicant_summary,
             reason_summary, qa_highlights_json, handed_off_at,
             created_at, updated_at
           ) VALUES (?, 'profile', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'collecting', ?, NULL, '', '', '[]', NULL, ?, ?)`,
        )
        .run(
          sessionId,
          host.actor_id,
          applicant.actor_id,
          assistantBot.actor_id,
          threadId,
          sessionTitle,
          criteriaSummary,
          rules.slice(0, 600),
          questionsToAsk,
          SCREENING_STATUS_LABELS.collecting,
          nowIso,
          nowIso,
        );

      const welcomeBody = `👋 您好 ${applicant.display_name}！我是 ${host.display_name} 的迎宾助理。${questionsToAsk}`;
      const welcomeInserted = this.insertMessageInternal({
        threadId,
        senderActorId: assistantBot.actor_id,
        messageKind: "text",
        body: welcomeBody,
        streamingState: "final",
        createdAt: nowIso,
      });

      let initialMessageRecord: PlatformMessageView | null = null;
      if (trimmedInitial.length > 0) {
        const sent = this.sendMessage({
          threadId,
          senderActorId: applicant.actor_id,
          body: trimmedInitial,
        });
        initialMessageRecord = sent.message;
      }

      const createdSessionRow = this.requireScreeningSessionRowById(sessionId);
      const threadRow = this.requireThreadRow(threadId);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(createdSessionRow),
        thread: this.hydrateThreadSummary(threadRow, applicant.actor_id),
        created: true,
        welcomeMessage: welcomeInserted.message,
        initialMessageRecord,
        memberActorIds: this.getThreadMemberActorIds(threadId),
      });
    });
  }

  applyScreeningEvaluation(params: {
    readonly sessionId: string;
    readonly evalData: ParsedScreeningEval;
  }): {
    readonly session: ScreeningSessionView;
    readonly updated: boolean;
    readonly memberActorIds: readonly string[];
    readonly campHarvest: CampHarvestView | null;
  } {
    const current = this.requireScreeningSessionRowById(params.sessionId);
    const memberActorIds = this.getThreadMemberActorIds(current.thread_id);

    // Once host has manually taken over (`handed_off`) or declined (`declined`), NEVER revert status!
    if (current.status === "handed_off" || current.status === "declined") {
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(current),
        updated: false,
        memberActorIds,
        campHarvest: null,
      });
    }

    const nowIso = new Date().toISOString();
    const nextStatus = params.evalData.status;
    const nextLabel = SCREENING_STATUS_LABELS[nextStatus];
    const nextScore =
      params.evalData.score !== null ? params.evalData.score : current.match_score;
    const nextApplicantSummary =
      params.evalData.applicant_summary.trim().length > 0
        ? params.evalData.applicant_summary.trim().slice(0, 300)
        : current.applicant_summary;
    const nextReasonSummary =
      params.evalData.reason_summary.trim().length > 0
        ? params.evalData.reason_summary.trim().slice(0, 500)
        : current.reason_summary;
    const nextHighlightsJson =
      params.evalData.highlights.length > 0
        ? JSON.stringify(params.evalData.highlights)
        : current.qa_highlights_json;

    this.db
      .prepare(
        `UPDATE screening_sessions
         SET status = ?, status_label_zh = ?, match_score = ?,
             applicant_summary = ?, reason_summary = ?,
             qa_highlights_json = ?, updated_at = ?
         WHERE session_id = ?`,
      )
      .run(
        nextStatus,
        nextLabel,
        nextScore,
        nextApplicantSummary,
        nextReasonSummary,
        nextHighlightsJson,
        nowIso,
        current.session_id,
      );

    const updatedRow = this.requireScreeningSessionRowById(current.session_id);
    const updatedSession = this.hydrateScreeningSessionRow(updatedRow);
    const campHarvest = this.ensureHarvestForScreeningSession(updatedSession);
    return Object.freeze({
      session: updatedSession,
      updated: true,
      memberActorIds,
      campHarvest,
    });
  }

  takeoverScreeningSession(params: {
    readonly sessionId: string;
    readonly hostActorId: string;
    readonly greetingMessage?: string;
  }): {
    readonly session: ScreeningSessionView;
    readonly thread: PlatformThreadSummary;
    readonly systemMessage: PlatformMessageView | null;
    readonly greetingMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    const current = this.requireScreeningSessionRowById(params.sessionId);
    if (current.host_actor_id !== params.hostActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "只有需求发布方本人可以接手该初筛会话。",
      );
    }

    const host = this.requireActorRowById(params.hostActorId);
    const nowIso = new Date().toISOString();
    const alreadyHandedOff = current.status === "handed_off";
    const handedOffAt = current.handed_off_at ?? nowIso;
    const trimmedGreeting = params.greetingMessage?.trim() ?? "";

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE screening_sessions
           SET status = 'handed_off',
               status_label_zh = ?,
               handed_off_at = ?,
               updated_at = ?
           WHERE session_id = ?`,
        )
        .run(
          SCREENING_STATUS_LABELS.handed_off,
          handedOffAt,
          nowIso,
          current.session_id,
        );

      this.db
        .prepare(
          `UPDATE im_threads
           SET bot_mode = 'mention_only', updated_at = ?
           WHERE thread_id = ?`,
        )
        .run(nowIso, current.thread_id);

      let systemMessage: PlatformMessageView | null = null;
      if (!alreadyHandedOff) {
        const notice = this.insertMessageInternal({
          threadId: current.thread_id,
          senderActorId: host.actor_id,
          messageKind: "system",
          body: `🤝 ${host.display_name} 已阅读初筛摘要并本人接手对话，接下来由双方直接沟通（如需助理协助可随时 @呼叫）`,
          createdAt: nowIso,
        });
        systemMessage = notice.message;
      }

      let greetingRecord: PlatformMessageView | null = null;
      if (trimmedGreeting.length > 0) {
        const sent = this.sendMessage({
          threadId: current.thread_id,
          senderActorId: host.actor_id,
          body: trimmedGreeting,
        });
        greetingRecord = sent.message;
      }

      const refreshedRow = this.requireScreeningSessionRowById(
        current.session_id,
      );
      const threadRow = this.requireThreadRow(current.thread_id);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(refreshedRow),
        thread: this.hydrateThreadSummary(threadRow, host.actor_id),
        systemMessage,
        greetingMessage: greetingRecord,
        memberActorIds: this.getThreadMemberActorIds(current.thread_id),
      });
    });
  }

  declineScreeningSession(params: {
    readonly sessionId: string;
    readonly hostActorId: string;
    readonly politeNote?: string;
  }): {
    readonly session: ScreeningSessionView;
    readonly thread: PlatformThreadSummary;
    readonly politeMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    const current = this.requireScreeningSessionRowById(params.sessionId);
    if (current.host_actor_id !== params.hostActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "只有需求发布方本人可以归档婉拒该初筛会话。",
      );
    }

    const nowIso = new Date().toISOString();
    const trimmedNote = params.politeNote?.trim() ?? "";

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE screening_sessions
           SET status = 'declined',
               status_label_zh = ?,
               updated_at = ?
           WHERE session_id = ?`,
        )
        .run(SCREENING_STATUS_LABELS.declined, nowIso, current.session_id);

      this.db
        .prepare(
          `UPDATE im_threads
           SET bot_mode = 'mention_only', updated_at = ?
           WHERE thread_id = ?`,
        )
        .run(nowIso, current.thread_id);

      let politeMessage: PlatformMessageView | null = null;
      if (trimmedNote.length > 0) {
        const inserted = this.insertMessageInternal({
          threadId: current.thread_id,
          senderActorId: current.assistant_bot_actor_id,
          messageKind: "text",
          body: trimmedNote,
          streamingState: "final",
          createdAt: nowIso,
        });
        politeMessage = inserted.message;
      }

      const refreshedRow = this.requireScreeningSessionRowById(
        current.session_id,
      );
      const threadRow = this.requireThreadRow(current.thread_id);
      return Object.freeze({
        session: this.hydrateScreeningSessionRow(refreshedRow),
        thread: this.hydrateThreadSummary(threadRow, params.hostActorId),
        politeMessage,
        memberActorIds: this.getThreadMemberActorIds(current.thread_id),
      });
    });
  }

  // ─── Workspace Tasks & Artifacts ─────────────────────────────────────────

  private hydrateWorkspaceTaskRow(row: WorkspaceTaskRow): WorkspaceTaskView {
    const requestedBy = this.mapActorRow(
      this.requireActorRowById(row.requested_by_actor_id),
    );
    const assignedBot = this.mapActorRow(
      this.requireActorRowById(row.assigned_bot_actor_id),
    );
    const threadTitle = row.thread_id
      ? (this.getThreadRow(row.thread_id)?.title || null)
      : null;

    const currentRevision =
      typeof row.revision === "number" && row.revision >= 1 ? row.revision : 1;

    let artifactRows = this.db
      .prepare(
        `SELECT * FROM workspace_artifacts
         WHERE task_id = ? AND revision = ?
         ORDER BY created_at ASC`,
      )
      .all(row.task_id, currentRevision) as unknown as WorkspaceArtifactRow[];

    if (artifactRows.length === 0) {
      const latestRevRow = this.db
        .prepare(
          "SELECT MAX(revision) AS max_rev FROM workspace_artifacts WHERE task_id = ?",
        )
        .get(row.task_id) as { readonly max_rev: number | null } | undefined;
      if (latestRevRow?.max_rev !== null && latestRevRow?.max_rev !== undefined) {
        artifactRows = this.db
          .prepare(
            `SELECT * FROM workspace_artifacts
             WHERE task_id = ? AND revision = ?
             ORDER BY created_at ASC`,
          )
          .all(row.task_id, latestRevRow.max_rev) as unknown as WorkspaceArtifactRow[];
      }
    }

    const artifacts: WorkspaceArtifactView[] = artifactRows.map((a) =>
      Object.freeze({
        artifact_id: a.artifact_id,
        task_id: a.task_id,
        revision: typeof a.revision === "number" && a.revision >= 1 ? a.revision : 1,
        filename: a.filename,
        language: a.language,
        content: a.content,
        unified_diff: a.unified_diff,
        summary: a.summary,
        change_kind: a.change_kind ?? null,
        base_sha256: a.base_sha256 ?? null,
        next_sha256: a.next_sha256 ?? null,
        base_content: a.base_content ?? null,
        created_at: a.created_at,
      }),
    );

    const reviewRows = this.db
      .prepare(
        `SELECT * FROM workspace_task_reviews
         WHERE task_id = ?
         ORDER BY created_at ASC`,
      )
      .all(row.task_id) as unknown as WorkspaceTaskReviewRow[];

    const reviews: WorkspaceTaskReviewView[] = reviewRows.map((r) =>
      this.hydrateWorkspaceTaskReviewRow(r),
    );

    const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(row.logs_json, []);
    const appliedPaths = safeJsonParse<string[]>(row.applied_paths_json, []);
    const applyStatus: WorkspaceApplyStatus =
      row.apply_status ?? "not_applicable";

    let previousArtifacts = safeJsonParse<WorkspaceArtifactView[]>(
      row.previous_artifacts_json,
      [],
    );
    if (previousArtifacts.length === 0 && currentRevision > 1) {
      const prevRows = this.db
        .prepare(
          `SELECT * FROM workspace_artifacts
           WHERE task_id = ? AND revision = ?
           ORDER BY created_at ASC`,
        )
        .all(row.task_id, currentRevision - 1) as unknown as WorkspaceArtifactRow[];
      if (prevRows.length > 0) {
        previousArtifacts = prevRows.map((a) =>
          Object.freeze({
            artifact_id: a.artifact_id,
            task_id: a.task_id,
            revision:
              typeof a.revision === "number" && a.revision >= 1
                ? a.revision
                : currentRevision - 1,
            filename: a.filename,
            language: a.language,
            content: a.content,
            unified_diff: a.unified_diff,
            summary: a.summary,
            change_kind: a.change_kind ?? null,
            base_sha256: a.base_sha256 ?? null,
            next_sha256: a.next_sha256 ?? null,
            base_content: a.base_content ?? null,
            created_at: a.created_at,
          }),
        );
      }
    }

    const lastAnnotations = parseArtifactAnnotations(
      safeJsonParse<unknown[]>(row.last_annotations_json, []),
    );
    const deliverableMeta = safeJsonParse<StoredDeliverableMeta>(
      row.deliverable_meta_json,
      {},
    );
    const isDeliveredLike =
      row.status === "delivered" ||
      row.status === "accepted" ||
      row.status === "waiting_approval";
    const checkedItems: readonly string[] = Array.isArray(
      deliverableMeta.checked_items,
    )
      ? Object.freeze(
          deliverableMeta.checked_items.filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          ),
        )
      : isDeliveredLike
        ? Object.freeze(["内容结构完整性", "核心要点与格式核对"])
        : Object.freeze([]);
    const pendingConfirmations: readonly string[] =
      row.status === "accepted"
        ? Object.freeze([])
        : Array.isArray(deliverableMeta.pending_confirmations)
          ? Object.freeze(
              deliverableMeta.pending_confirmations.filter(
                (item): item is string =>
                  typeof item === "string" && item.trim().length > 0,
              ),
            )
          : row.status === "waiting_approval" && row.pending_decision_summary
            ? Object.freeze([row.pending_decision_summary])
            : Object.freeze([]);
    const collabExecutionMode: CollabExecutionMode =
      deliverableMeta.collab_execution_mode === "split_roles" ||
      deliverableMeta.collab_execution_mode === "compare_two"
        ? deliverableMeta.collab_execution_mode
        : "single";
    const variantCandidates: readonly DeliverableVariantCandidate[] = Array.isArray(
      deliverableMeta.variant_candidates,
    )
      ? Object.freeze(
          deliverableMeta.variant_candidates
            .filter(
              (v): v is DeliverableVariantCandidate =>
                v !== null &&
                typeof v === "object" &&
                typeof v.variant_id === "string" &&
                typeof v.label === "string" &&
                typeof v.content === "string",
            )
            .map((v) =>
              Object.freeze({
                variant_id: v.variant_id,
                label: v.label,
                author_bot_handle: v.author_bot_handle,
                author_display_name: v.author_display_name,
                summary: v.summary,
                filename: v.filename,
                language: v.language,
                content: v.content,
              }),
            ),
        )
      : Object.freeze([]);
    const hasExplicitNullSelectedVariant =
      Object.prototype.hasOwnProperty.call(
        deliverableMeta,
        "selected_variant_id",
      ) && deliverableMeta.selected_variant_id === null;
    const selectedVariantId: string | null =
      typeof deliverableMeta.selected_variant_id === "string" &&
      deliverableMeta.selected_variant_id.trim().length > 0
        ? deliverableMeta.selected_variant_id
        : hasExplicitNullSelectedVariant
          ? null
          : variantCandidates.length > 0
            ? (variantCandidates[0]?.variant_id ?? null)
            : null;

    const rawStoredHistory = Array.isArray(deliverableMeta.revision_history)
      ? deliverableMeta.revision_history
          .filter(
            (snap): snap is WorkspaceTaskRevisionSnapshot =>
              snap !== null &&
              typeof snap === "object" &&
              typeof snap.revision === "number" &&
              snap.revision >= 1 &&
              Array.isArray(snap.artifacts),
          )
          .map((snap) =>
            Object.freeze({
              revision: snap.revision,
              summary: typeof snap.summary === "string" ? snap.summary : "",
              artifacts: Object.freeze([...snap.artifacts]),
              ...(Array.isArray(snap.variant_candidates) &&
              snap.variant_candidates.length > 0
                ? {
                    variant_candidates: Object.freeze([
                      ...snap.variant_candidates,
                    ]),
                  }
                : {}),
              updated_at:
                typeof snap.updated_at === "string"
                  ? snap.updated_at
                  : row.updated_at,
            }),
          )
      : [];

    let revisionHistory: WorkspaceTaskRevisionSnapshot[];
    if (rawStoredHistory.length > 0) {
      revisionHistory = [...rawStoredHistory].sort(
        (a, b) => a.revision - b.revision,
      );
    } else {
      // Synthesize legacy snapshots from workspace_artifacts grouped by revision
      const allArtRows = this.prepareStmt(
        `SELECT * FROM workspace_artifacts
         WHERE task_id = ?
         ORDER BY revision ASC, created_at ASC`,
      ).all(row.task_id) as unknown as WorkspaceArtifactRow[];
      const grouped = new Map<number, WorkspaceArtifactView[]>();
      for (const a of allArtRows) {
        const rev =
          typeof a.revision === "number" && a.revision >= 1 ? a.revision : 1;
        let list = grouped.get(rev);
        if (!list) {
          list = [];
          grouped.set(rev, list);
        }
        list.push(
          Object.freeze({
            artifact_id: a.artifact_id,
            task_id: a.task_id,
            revision: rev,
            filename: a.filename,
            language: a.language,
            content: a.content,
            unified_diff: a.unified_diff,
            summary: a.summary,
            change_kind: a.change_kind ?? null,
            base_sha256: a.base_sha256 ?? null,
            next_sha256: a.next_sha256 ?? null,
            base_content: a.base_content ?? null,
            created_at: a.created_at,
          }),
        );
      }
      revisionHistory = Array.from(grouped.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([rev, revArtifacts]) =>
          Object.freeze({
            revision: rev,
            summary:
              rev === currentRevision
                ? row.summary
                : (revArtifacts[0]?.summary ?? `v${String(rev)} 版本快照`),
            artifacts: Object.freeze(revArtifacts),
            ...(rev === currentRevision && variantCandidates.length > 0
              ? { variant_candidates: variantCandidates }
              : {}),
            updated_at:
              rev === currentRevision
                ? row.updated_at
                : (revArtifacts[0]?.created_at ?? row.updated_at),
          }),
        );
    }

    const authorityInfo = this.resolveWorkspaceTaskAuthorityInternal(
      row,
      requestedBy,
      assignedBot,
    );

    return Object.freeze({
      task_id: row.task_id,
      thread_id: row.thread_id,
      thread_title: threadTitle,
      message_id: row.message_id,
      title: row.title,
      goal: row.goal,
      permission_profile: row.permission_profile,
      status: row.status,
      status_label_zh: row.status_label_zh,
      revision: currentRevision,
      source_project_dir: row.source_project_dir ?? null,
      active_job_id: row.active_job_id ?? null,
      diff_sha256: row.diff_sha256 ?? null,
      apply_status: applyStatus,
      apply_error: applyStatus === "not_applicable" ? null : (row.apply_error ?? null),
      applied_paths: Object.freeze(appliedPaths),
      applied_at: row.applied_at ?? null,
      summary: row.summary,
      needs_user_decision: row.needs_user_decision === 1,
      pending_decision_summary: row.pending_decision_summary,
      checked_items: checkedItems,
      pending_confirmations: pendingConfirmations,
      collab_execution_mode: collabExecutionMode,
      variant_candidates: variantCandidates,
      selected_variant_id: selectedVariantId,
      logs: Object.freeze(logs),
      artifacts: Object.freeze(artifacts),
      previous_artifacts: Object.freeze(previousArtifacts),
      revision_history: Object.freeze(revisionHistory),
      last_annotations: lastAnnotations,
      authority_owner_handle: authorityInfo.authorityOwnerHandle,
      shared_bot_policy: "group_draft_owner_approve",
      reviews: Object.freeze(reviews),
      published_post_id: row.published_post_id,
      requested_by: requestedBy,
      assigned_bot: assignedBot,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  private getHydratedArtifactsForRevision(
    taskId: string,
    revision: number,
  ): readonly WorkspaceArtifactView[] {
    const rows = this.prepareStmt(
      `SELECT * FROM workspace_artifacts
       WHERE task_id = ? AND revision = ?
       ORDER BY created_at ASC`,
    ).all(taskId, revision) as unknown as WorkspaceArtifactRow[];
    return Object.freeze(
      rows.map((a) =>
        Object.freeze({
          artifact_id: a.artifact_id,
          task_id: a.task_id,
          revision:
            typeof a.revision === "number" && a.revision >= 1
              ? a.revision
              : revision,
          filename: a.filename,
          language: a.language,
          content: a.content,
          unified_diff: a.unified_diff,
          summary: a.summary,
          change_kind: a.change_kind ?? null,
          base_sha256: a.base_sha256 ?? null,
          next_sha256: a.next_sha256 ?? null,
          base_content: a.base_content ?? null,
          created_at: a.created_at,
        }),
      ),
    );
  }

  private upsertRevisionHistorySnapshot(
    existing: readonly WorkspaceTaskRevisionSnapshot[] | undefined,
    snapshot: WorkspaceTaskRevisionSnapshot,
  ): WorkspaceTaskRevisionSnapshot[] {
    const byRev = new Map<number, WorkspaceTaskRevisionSnapshot>();
    for (const item of existing ?? []) {
      if (
        item &&
        typeof item.revision === "number" &&
        item.revision >= 1 &&
        Array.isArray(item.artifacts)
      ) {
        byRev.set(item.revision, item);
      }
    }
    byRev.set(snapshot.revision, snapshot);
    const sorted = Array.from(byRev.values()).sort(
      (a, b) => a.revision - b.revision,
    );
    return sorted.length > 200 ? sorted.slice(sorted.length - 200) : sorted;
  }

  private hydrateWorkspaceTaskReviewRow(
    row: WorkspaceTaskReviewRow,
  ): WorkspaceTaskReviewView {
    const reviewerBot = this.mapActorRow(
      this.requireActorRowById(row.reviewer_bot_actor_id),
    );
    return Object.freeze({
      review_id: row.review_id,
      task_id: row.task_id,
      revision: typeof row.revision === "number" && row.revision >= 1 ? row.revision : 1,
      delegation_depth: 1 as const,
      reviewer_bot: reviewerBot,
      triggered_by: row.triggered_by,
      status: row.status,
      verdict: row.verdict ?? null,
      summary: row.summary,
      instructions: row.instructions,
      job_id: row.job_id ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  getWorkspaceTaskReview(reviewId: string): WorkspaceTaskReviewView {
    const row = this.db
      .prepare("SELECT * FROM workspace_task_reviews WHERE review_id = ?")
      .get(reviewId) as WorkspaceTaskReviewRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task review "${reviewId}" not found.`,
      );
    }
    return this.hydrateWorkspaceTaskReviewRow(row);
  }

  createWorkspaceTaskReview(params: {
    readonly taskId: string;
    readonly revision?: number;
    readonly reviewerBotActorId: string;
    readonly triggeredBy: WorkspaceTaskReviewTrigger;
    readonly instructions?: string;
    readonly status?: WorkspaceTaskReviewStatus;
    readonly summary?: string;
    readonly jobId?: string | null;
  }): {
    readonly review: WorkspaceTaskReviewView;
    readonly task: WorkspaceTaskView;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const taskRow = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!taskRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    const reviewerRow = this.requireActorRowById(params.reviewerBotActorId);
    if (reviewerRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Reviewer "@${reviewerRow.handle}" must be a Bot.`,
      );
    }

    const reviewId = `wtr_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const nowIso = new Date().toISOString();
    const revision =
      params.revision ??
      (typeof taskRow.revision === "number" && taskRow.revision >= 1
        ? taskRow.revision
        : 1);
    const status: WorkspaceTaskReviewStatus = params.status ?? "queued";
    const instructions = (params.instructions ?? "").trim().slice(0, 2000);
    const summary = (params.summary ?? `已排队交由 @${reviewerRow.handle} 执行单层只读复核...`).slice(
      0,
      4000,
    );

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO workspace_task_reviews (
             review_id, task_id, revision, delegation_depth, reviewer_bot_actor_id,
             triggered_by, status, verdict, summary, instructions, job_id,
             created_at, updated_at
           ) VALUES (?, ?, ?, 1, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          reviewId,
          params.taskId,
          revision,
          reviewerRow.actor_id,
          params.triggeredBy,
          status,
          summary,
          instructions,
          params.jobId ?? null,
          nowIso,
          nowIso,
        );

      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(taskRow.logs_json, []);
      const triggerLabel =
        params.triggeredBy === "auto_handoff"
          ? "自动单层接力"
          : params.triggeredBy === "dual_mention"
            ? "群聊双 @ 交接"
            : "手动发起复核";
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "info",
          message: `🤝 ${triggerLabel} (depth 1/1 · v${String(revision)})：交由 @${reviewerRow.handle} 只读审阅。`,
        },
      ];
      this.db
        .prepare(
          "UPDATE workspace_tasks SET logs_json = ?, updated_at = ? WHERE task_id = ?",
        )
        .run(JSON.stringify(nextLogs), nowIso, params.taskId);

      const review = this.getWorkspaceTaskReview(reviewId);
      const task = this.getWorkspaceTask(params.taskId);
      const refreshedTaskMessage = this.findLatestBotMessageForTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(task);
      return Object.freeze({
        review,
        task,
        refreshedTaskMessage,
        memberActorIds,
      });
    });
  }

  updateWorkspaceTaskReview(params: {
    readonly reviewId: string;
    readonly status?: WorkspaceTaskReviewStatus;
    readonly verdict?: WorkspaceTaskReviewVerdict | null;
    readonly summary?: string;
    readonly jobId?: string | null;
    readonly logEntry?: {
      readonly level: WorkspaceTaskLogEntry["level"];
      readonly message: string;
    } | null;
  }): {
    readonly review: WorkspaceTaskReviewView;
    readonly task: WorkspaceTaskView;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
    readonly campHarvest: CampHarvestView | null;
  } {
    const existing = this.db
      .prepare("SELECT * FROM workspace_task_reviews WHERE review_id = ?")
      .get(params.reviewId) as WorkspaceTaskReviewRow | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task review "${params.reviewId}" not found.`,
      );
    }

    const nowIso = new Date().toISOString();
    const nextStatus = params.status ?? existing.status;
    const nextVerdict =
      params.verdict !== undefined ? params.verdict : existing.verdict;
    const nextSummary =
      params.summary !== undefined
        ? redactSensitiveDiagnostics(params.summary).slice(0, 8000)
        : existing.summary;
    const nextJobId =
      params.jobId !== undefined ? params.jobId : existing.job_id;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE workspace_task_reviews
           SET status = ?, verdict = ?, summary = ?, job_id = ?, updated_at = ?
           WHERE review_id = ?`,
        )
        .run(
          nextStatus,
          nextVerdict,
          nextSummary,
          nextJobId,
          nowIso,
          params.reviewId,
        );

      if (params.logEntry) {
        const taskRow = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(existing.task_id) as WorkspaceTaskRow | undefined;
        if (taskRow) {
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            taskRow.logs_json,
            [],
          );
          const nextLogs: WorkspaceTaskLogEntry[] = [
            ...logs,
            {
              timestamp: nowIso,
              level: params.logEntry.level,
              message: params.logEntry.message,
            },
          ];
          this.db
            .prepare(
              "UPDATE workspace_tasks SET logs_json = ?, updated_at = ? WHERE task_id = ?",
            )
            .run(JSON.stringify(nextLogs), nowIso, existing.task_id);
        }
      }

      const review = this.getWorkspaceTaskReview(params.reviewId);
      const task = this.getWorkspaceTask(existing.task_id);
      const refreshedTaskMessage = this.findLatestBotMessageForTask(
        existing.task_id,
      );
      const memberActorIds = this.getTaskEventTargetActorIds(task);
      const campHarvest =
        nextStatus === "completed" && existing.status !== "completed"
          ? this.ensureHarvestForCollabReview(task, review)
          : null;
      return Object.freeze({
        review,
        task,
        refreshedTaskMessage,
        memberActorIds,
        campHarvest,
      });
    });
  }

  getWorkspaceTaskOrNull(taskId: string): WorkspaceTaskView | null {
    const row = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    return row ? this.hydrateWorkspaceTaskRow(row) : null;
  }

  getWorkspaceTask(taskId: string): WorkspaceTaskView {
    const task = this.getWorkspaceTaskOrNull(taskId);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    return task;
  }

  /**
   * Resolves a Runner credential's `owner_principal_id` (e.g. `"pr_alice"` for dev bootstrap
   * or `"act_..."` for paired devices) into the canonical `platform_actors.actor_id`.
   */
  resolveRunnerOwnerActorId(principalOrActorId: string): string {
    const trimmed = principalOrActorId.trim();
    if (trimmed.length === 0) {
      return trimmed;
    }
    if (this.getActorRowById(trimmed) !== null) {
      return trimmed;
    }
    if (trimmed.startsWith("pr_")) {
      const handle = trimmed.slice(3);
      const byHandle = this.getActorRowByHandle(handle);
      if (byHandle) {
        return byHandle.actor_id;
      }
    }
    return trimmed;
  }

  getTaskEventTargetActorIds(task: {
    readonly thread_id: string | null;
    readonly requested_by?: { readonly actor_id: string };
    readonly requested_by_actor_id?: string;
  }): readonly string[] {
    if (task.thread_id !== null) {
      return this.getThreadMemberActorIds(task.thread_id);
    }
    const ownerId =
      task.requested_by?.actor_id ?? task.requested_by_actor_id ?? "";
    return ownerId.length > 0 ? Object.freeze([ownerId]) : Object.freeze([]);
  }

  getJobEventTargetActorIds(job: {
    readonly thread_id: string | null;
    readonly task_id: string | null;
    readonly owner_actor_id?: string | null;
    readonly bot_actor_id?: string;
  }): readonly string[] | null {
    if (job.thread_id !== null) {
      return this.getThreadMemberActorIds(job.thread_id);
    }
    if (job.owner_actor_id) {
      return Object.freeze([job.owner_actor_id]);
    }
    if (job.task_id) {
      const taskRow = this.db
        .prepare("SELECT requested_by_actor_id FROM workspace_tasks WHERE task_id = ?")
        .get(job.task_id) as { readonly requested_by_actor_id: string } | undefined;
      if (taskRow) {
        return Object.freeze([taskRow.requested_by_actor_id]);
      }
    }
    if (job.bot_actor_id) {
      const botRow = this.getActorRowById(job.bot_actor_id);
      if (botRow?.owner_actor_id) {
        return Object.freeze([botRow.owner_actor_id]);
      }
    }
    return null;
  }

  private canActorGrantResourceAccess(
    resourceKind: BcDomainGrantResourceKind,
    resourceId: string,
    actorId: string,
  ): boolean {
    if (resourceKind === "task") {
      const wsRow = this.db
        .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
        .get(resourceId) as WorkspaceTaskRow | undefined;
      if (!wsRow) {
        return false;
      }
      if (wsRow.requested_by_actor_id === actorId) {
        return true;
      }
      if (
        wsRow.thread_id !== null &&
        this.getMemberRow(wsRow.thread_id, actorId) !== null
      ) {
        return true;
      }
      return false;
    }

    if (resourceKind === "thread") {
      return this.getMemberRow(resourceId, actorId) !== null;
    }

    if (resourceKind === "upload") {
      const up = this.db
        .prepare(
          "SELECT uploader_actor_id, thread_id FROM platform_uploads WHERE upload_id = ?",
        )
        .get(resourceId) as
        | {
            readonly uploader_actor_id: string;
            readonly thread_id: string | null;
          }
        | undefined;
      if (!up) {
        return false;
      }
      if (up.uploader_actor_id === actorId) {
        return true;
      }
      return (
        up.thread_id !== null &&
        this.getMemberRow(up.thread_id, actorId) !== null
      );
    }

    if (resourceKind === "artifact") {
      const wsArt = this.db
        .prepare("SELECT task_id FROM workspace_artifacts WHERE artifact_id = ?")
        .get(resourceId) as { readonly task_id: string } | undefined;
      if (wsArt) {
        return this.canActorGrantResourceAccess("task", wsArt.task_id, actorId);
      }
      const handoffArt = this.db
        .prepare(
          "SELECT created_by_actor_id, task_id FROM bc_handoff_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(resourceId) as
        | { readonly created_by_actor_id: string; readonly task_id: string }
        | undefined;
      if (handoffArt) {
        return (
          handoffArt.created_by_actor_id === actorId ||
          this.canActorGrantResourceAccess("task", handoffArt.task_id, actorId)
        );
      }
      return false;
    }

    if (resourceKind === "share_link") {
      const share = this.db
        .prepare(
          "SELECT publisher_actor_id FROM bc_controlled_shares WHERE share_id = ?",
        )
        .get(resourceId) as { readonly publisher_actor_id: string } | undefined;
      return share !== undefined && share.publisher_actor_id === actorId;
    }

    return false;
  }

  /**
   * Server-side administrator / moderator authority check.
   * Never trusts client-supplied `moderator_role` or `revoker_role`.
   * Permits explicit `BOTCAMP_ADMIN_ACTOR_IDS` / `BOTCAMP_ADMIN_HANDLES`,
   * OR the seeded demo workspace owner `act_alice` (`is_demo_account = 1`).
   */
  isServerAdminActor(actorId: string): boolean {
    const actor = this.getActorRowById(actorId);
    if (!actor) {
      return false;
    }
    const adminIds = (process.env["BOTCAMP_ADMIN_ACTOR_IDS"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (adminIds.includes(actor.actor_id)) {
      return true;
    }
    const adminHandles = (process.env["BOTCAMP_ADMIN_HANDLES"] ?? "")
      .split(",")
      .map((s) => s.trim().replace(/^@+/, "").toLowerCase())
      .filter((s) => s.length > 0);
    if (adminHandles.includes(actor.handle.toLowerCase())) {
      return true;
    }
    // Seeded demo workspace owner (never matched by user-registered accounts in unseeded prod!)
    if (actor.actor_id === "act_alice" && actor.is_demo_account === 1) {
      return true;
    }
    return false;
  }

  assertCanAccessControlledHandoff(
    handoff: {
      readonly handoff_id: string;
      readonly task_id: string;
      readonly thread_id: string | null;
      readonly requested_by_actor_id: string;
      readonly source_bot_actor_id: string;
      readonly target_bot_actor_id: string;
    },
    actorId: string,
  ): void {
    if (
      handoff.requested_by_actor_id === actorId ||
      handoff.source_bot_actor_id === actorId ||
      handoff.target_bot_actor_id === actorId
    ) {
      return;
    }
    const srcBot = this.getActorRowById(handoff.source_bot_actor_id);
    if (srcBot?.owner_actor_id === actorId) {
      return;
    }
    const tgtBot = this.getActorRowById(handoff.target_bot_actor_id);
    if (tgtBot?.owner_actor_id === actorId) {
      return;
    }
    if (
      handoff.thread_id !== null &&
      this.getMemberRow(handoff.thread_id, actorId) !== null
    ) {
      return;
    }
    if (this.canActorGrantResourceAccess("task", handoff.task_id, actorId)) {
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `Actor "${actorId}" is not an authorized participant of handoff "${handoff.handoff_id}".`,
    );
  }

  assertCanShareResource(params: {
    readonly actorId: string;
    readonly resourceKind: ShareResourceKind;
    readonly resourceId: string;
    readonly artifactVersionId?: string | null;
    readonly spaceId: string;
    readonly budgetOwnerId?: string;
    readonly budgetOwnerKind: "personal" | "team";
  }): void {
    const { actorId, resourceKind, resourceId, spaceId } = params;
    if (
      spaceId.startsWith("personal:") &&
      spaceId !== `personal:${actorId}`
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Cannot create a share inside another user's personal space "${spaceId}".`,
      );
    }
    if (spaceId.startsWith("team:")) {
      const tid = spaceId.slice("team:".length).trim();
      if (tid.length > 0 && tid !== "unassigned") {
        const threadRow = this.getThreadRow(tid);
        if (threadRow && this.getMemberRow(tid, actorId) === null) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You are not a member of space "${spaceId}".`,
          );
        }
      }
    }
    if (params.budgetOwnerId && params.budgetOwnerId.trim().length > 0) {
      const cleanBudgetOwner = params.budgetOwnerId.trim();
      if (
        params.budgetOwnerKind === "personal" &&
        cleanBudgetOwner !== actorId
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Cannot attribute share distribution budget to another actor "${cleanBudgetOwner}".`,
        );
      }
      if (params.budgetOwnerKind === "team") {
        const billAcct = this.db
          .prepare(
            "SELECT owner_actor_id FROM bc_billing_accounts WHERE billing_account_id = ? OR domain_space_id = ? LIMIT 1",
          )
          .get(cleanBudgetOwner, cleanBudgetOwner) as
          | { readonly owner_actor_id: string }
          | undefined;
        if (billAcct && billAcct.owner_actor_id !== actorId) {
          const isMember = this.db
            .prepare(
              `SELECT 1 FROM bc_billing_account_members m
               JOIN bc_billing_accounts a ON a.billing_account_id = m.billing_account_id
               WHERE (a.billing_account_id = ? OR a.domain_space_id = ?)
                 AND m.actor_id = ? AND m.revoked_at IS NULL`,
            )
            .get(cleanBudgetOwner, cleanBudgetOwner, actorId);
          if (!isMember) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              `You are not authorized to charge distribution budget "${cleanBudgetOwner}".`,
            );
          }
        }
      }
    }

    const verifyResourceId = (refId: string, kind: ShareResourceKind): void => {
      const cleanRef = refId.trim();
      if (cleanRef.length === 0) {
        return;
      }
      if (kind === "post") {
        const postRow = this.db
          .prepare("SELECT * FROM social_posts WHERE post_id = ?")
          .get(cleanRef) as PostRow | undefined;
        if (postRow && postRow.author_actor_id !== actorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own post "${cleanRef}" and cannot create a controlled share for it.`,
          );
        }
        return;
      }
      if (kind === "template") {
        const tplRow = this.db
          .prepare(
            "SELECT exported_by_actor_id FROM bc_sanitized_templates WHERE template_id = ?",
          )
          .get(cleanRef) as { readonly exported_by_actor_id: string } | undefined;
        if (tplRow && tplRow.exported_by_actor_id !== actorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own template "${cleanRef}" and cannot share it.`,
          );
        }
        return;
      }
      // artifact_version: check ledger artifact versions, handoff artifact versions, workspace artifacts, and tasks!
      const ledgerArt = this.db
        .prepare(
          "SELECT task_id, created_by_actor_id FROM bc_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(cleanRef) as
        | { readonly task_id: string; readonly created_by_actor_id: string }
        | undefined;
      if (ledgerArt) {
        if (
          ledgerArt.created_by_actor_id !== actorId &&
          !this.canActorGrantResourceAccess("task", ledgerArt.task_id, actorId)
        ) {
          const lt = this.db
            .prepare(
              "SELECT requested_by_actor_id, thread_id, resource_domain FROM bc_ledger_tasks WHERE task_id = ?",
            )
            .get(ledgerArt.task_id) as
            | {
                readonly requested_by_actor_id: string;
                readonly thread_id: string | null;
                readonly resource_domain: string;
              }
            | undefined;
          const allowed =
            lt !== undefined &&
            (lt.requested_by_actor_id === actorId ||
              (lt.resource_domain === "team" &&
                lt.thread_id !== null &&
                this.getMemberRow(lt.thread_id, actorId) !== null));
          if (!allowed) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              `You do not own artifact version "${cleanRef}".`,
            );
          }
        }
        return;
      }
      const handoffArt = this.db
        .prepare(
          "SELECT task_id, created_by_actor_id FROM bc_handoff_artifact_versions WHERE artifact_version_id = ?",
        )
        .get(cleanRef) as
        | { readonly task_id: string; readonly created_by_actor_id: string }
        | undefined;
      if (handoffArt) {
        const ownsTask = this.canActorGrantResourceAccess(
          "task",
          handoffArt.task_id,
          actorId,
        );
        const relatedHandoff = this.db
          .prepare(
            `SELECT requested_by_actor_id FROM bc_controlled_handoffs
             WHERE source_artifact_version_id = ? OR output_artifact_version_id = ?
             LIMIT 1`,
          )
          .get(cleanRef, cleanRef) as
          | { readonly requested_by_actor_id: string }
          | undefined;
        if (
          handoffArt.created_by_actor_id !== actorId &&
          !ownsTask &&
          relatedHandoff?.requested_by_actor_id !== actorId
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own handoff artifact version "${cleanRef}".`,
          );
        }
        return;
      }
      const wsArt = this.db
        .prepare("SELECT task_id FROM workspace_artifacts WHERE artifact_id = ?")
        .get(cleanRef) as { readonly task_id: string } | undefined;
      if (wsArt) {
        this.assertCanControlWorkspaceTask(wsArt.task_id, actorId);
        return;
      }
      const wsTask = this.db
        .prepare("SELECT task_id FROM workspace_tasks WHERE task_id = ?")
        .get(cleanRef) as { readonly task_id: string } | undefined;
      if (wsTask) {
        this.assertCanControlWorkspaceTask(wsTask.task_id, actorId);
        return;
      }
      const ledgerTask = this.db
        .prepare("SELECT task_id FROM bc_ledger_tasks WHERE task_id = ?")
        .get(cleanRef) as { readonly task_id: string } | undefined;
      if (ledgerTask) {
        // Throws 403 if actor cannot read/control ledger task
        this.ledger.getLedgerTask(ledgerTask.task_id, actorId);
      }
    };

    verifyResourceId(resourceId, resourceKind);
    if (params.artifactVersionId && params.artifactVersionId.trim().length > 0) {
      verifyResourceId(params.artifactVersionId, "artifact_version");
    }
  }

  /**
   * Unified server-side mutation/control authorization guard for Workspace Tasks.
   * Permits requester (`requested_by_actor_id === actorId`), actual thread member when
   * `thread_id !== null`, or holder of an active `execute` domain grant.
   * Explicitly denies non-owners when `thread_id === null` (standalone personal tasks)
   * and denies non-member public readers or read-only grant holders!
   */
  assertCanControlWorkspaceTask(
    taskId: string,
    actorId: string,
  ): WorkspaceTaskView {
    const task = this.getWorkspaceTask(taskId);
    if (task.requested_by.actor_id === actorId) {
      return task;
    }
    if (
      task.thread_id !== null &&
      this.getMemberRow(task.thread_id, actorId) !== null
    ) {
      return task;
    }
    if (
      this.ledger.hasActiveDomainGrant({
        resourceKind: "task",
        resourceId: task.task_id,
        actorId,
        allowedScopes: ["execute"],
      })
    ) {
      return task;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `You are not authorized to control or mutate workspace task "${taskId}".`,
    );
  }

  private getReadablePublishedPostForViewer(
    postId: string,
    viewerActorId: string,
  ): PostRow | null {
    const post = this.prepareStmt(
      "SELECT * FROM social_posts WHERE post_id = ?",
    ).get(postId) as PostRow | undefined;
    if (!post) {
      return null;
    }
    if (this.governance.isTargetModeratedRemoved("post", post.post_id)) {
      return null;
    }
    if (this.isBlockedEitherDirection(viewerActorId, post.author_actor_id)) {
      return null;
    }
    if (
      !this.canViewerAccessSocialPostChannel(
        post.channel_thread_id,
        viewerActorId,
      )
    ) {
      return null;
    }
    if (
      this.distribution.isPostStewardFilteredForViewer(
        post.post_id,
        post.author_actor_id,
        viewerActorId,
      )
    ) {
      return null;
    }
    return post;
  }

  private redactTaskForPublicPostViewer(
    task: WorkspaceTaskView,
    publishedPost: PostRow,
  ): WorkspaceTaskView {
    const postArtifact = safeJsonParse<PlatformPostArtifact | null>(
      publishedPost.artifact_json,
      null,
    );
    const publishedArtifacts: WorkspaceArtifactView[] = postArtifact
      ? [
          Object.freeze({
            artifact_id: `pub_${publishedPost.post_id}`,
            task_id: task.task_id,
            revision: 1,
            filename: postArtifact.filename,
            language: postArtifact.language,
            content: postArtifact.content,
            unified_diff: postArtifact.unified_diff ?? null,
            summary: postArtifact.title,
            change_kind: null,
            base_sha256: null,
            next_sha256: null,
            base_content: null,
            created_at: publishedPost.created_at,
          }),
        ]
      : [];

    return Object.freeze({
      ...task,
      summary: publishedPost.title || task.summary,
      pending_decision_summary: null,
      logs: Object.freeze([]),
      artifacts: Object.freeze(publishedArtifacts),
      previous_artifacts: Object.freeze([]),
      revision_history: Object.freeze([]),
      variant_candidates: Object.freeze([]),
      selected_variant_id: null,
      last_annotations: Object.freeze([]),
      reviews: Object.freeze([]),
    });
  }

  private redactTaskForPublicChannelViewer(
    task: WorkspaceTaskView,
  ): WorkspaceTaskView {
    return Object.freeze({
      ...task,
      pending_decision_summary: null,
      logs: Object.freeze([]),
      previous_artifacts: Object.freeze([]),
      revision_history: Object.freeze([]),
      last_annotations: Object.freeze([]),
      reviews: Object.freeze([]),
    });
  }

  /**
   * Server-side BC05 authorization check for workspace task reads/controls.
   * Permits requester, current thread member (or public channel), active unrevoked domain grant,
   * or — strictly redacted — non-members ONLY when `published_post_id` resolves to a post the
   * viewer can currently read (never exposing private-channel published tasks, internal logs,
   * or unpublished newer revision drafts!).
   */
  assertCanReadWorkspaceTask(taskId: string, viewerActorId: string): WorkspaceTaskView {
    const task = this.getWorkspaceTask(taskId);
    if (
      task.requested_by.actor_id === viewerActorId ||
      task.assigned_bot.actor_id === viewerActorId
    ) {
      return task;
    }
    if (task.thread_id !== null) {
      const threadRow = this.getThreadRow(task.thread_id);
      if (this.getMemberRow(task.thread_id, viewerActorId) !== null) {
        return task;
      }
      if (
        threadRow !== null &&
        threadRow.thread_kind === "channel" &&
        threadRow.is_public === 1
      ) {
        return this.redactTaskForPublicChannelViewer(task);
      }
    }
    if (
      this.ledger.hasActiveDomainGrant({
        resourceKind: "task",
        resourceId: task.task_id,
        actorId: viewerActorId,
      })
    ) {
      return task;
    }
    if (task.published_post_id !== null) {
      const readablePost = this.getReadablePublishedPostForViewer(
        task.published_post_id,
        viewerActorId,
      );
      if (readablePost !== null) {
        return this.redactTaskForPublicPostViewer(task, readablePost);
      }
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `You are not authorized to access workspace task "${taskId}".`,
    );
  }

  listWorkspaceTasksForActor(
    viewerActorId: string,
    params?: {
      readonly threadId?: string;
      readonly status?: WorkspaceTaskStatus;
    },
  ): readonly WorkspaceTaskView[] {
    const all = this.listWorkspaceTasks(params);
    const visible: WorkspaceTaskView[] = [];
    for (const task of all) {
      if (
        task.requested_by.actor_id === viewerActorId ||
        task.assigned_bot.actor_id === viewerActorId
      ) {
        visible.push(task);
        continue;
      }
      if (task.thread_id !== null) {
        const threadRow = this.getThreadRow(task.thread_id);
        if (this.getMemberRow(task.thread_id, viewerActorId) !== null) {
          visible.push(task);
          continue;
        }
        if (
          threadRow !== null &&
          threadRow.thread_kind === "channel" &&
          threadRow.is_public === 1
        ) {
          visible.push(this.redactTaskForPublicChannelViewer(task));
          continue;
        }
      }
      if (
        this.ledger.hasActiveDomainGrant({
          resourceKind: "task",
          resourceId: task.task_id,
          actorId: viewerActorId,
        })
      ) {
        visible.push(task);
        continue;
      }
      // Never blindly expose tasks merely because `published_post_id !== null`:
      // only include when the linked post is currently readable by the viewer, and redact internal/newer data!
      if (task.published_post_id !== null) {
        const readablePost = this.getReadablePublishedPostForViewer(
          task.published_post_id,
          viewerActorId,
        );
        if (readablePost !== null) {
          visible.push(this.redactTaskForPublicPostViewer(task, readablePost));
        }
      }
    }
    return Object.freeze(visible);
  }

  /**
   * BC05 Always-Allowed Personal Data Export:
   * Exports strictly the caller's own authorized profile, ALL authorized messages,
   * Saved Messages, comments, reactions, blocked actors, thread preferences, owned
   * uploads (metadata only), workspace tasks, ledger tasks, and usage records.
   * NEVER leaks another actor's private data or API secrets, and NEVER blocked by quota_exhausted.
   */
  exportPersonalDataForActor(actorId: string): {
    readonly exported_at: string;
    readonly actor: PublicActorView;
    readonly messages: readonly PlatformMessageView[];
    readonly saved_messages: readonly PlatformMessageView[];
    readonly comments: readonly PlatformSocialCommentView[];
    readonly reactions: readonly {
      readonly target_kind: "message" | "post";
      readonly target_id: string;
      readonly emoji: string;
      readonly created_at: string;
    }[];
    readonly blocked_actors: readonly PlatformBlockedActorView[];
    readonly thread_preferences: readonly {
      readonly thread_id: string;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: boolean;
      readonly muted: boolean;
      readonly last_read_seq: number;
      readonly joined_at: string;
    }[];
    readonly threads: readonly {
      readonly thread_id: string;
      readonly thread_kind: PlatformThreadKind;
      readonly title: string;
      readonly description: string;
      readonly is_public: boolean;
      readonly is_saved_messages: boolean;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: boolean;
      readonly muted: boolean;
      readonly last_read_seq: number;
      readonly joined_at: string;
      readonly last_message_at: string | null;
      readonly created_at: string;
      readonly updated_at: string;
    }[];
    readonly schedules: readonly BotScheduleView[];
    readonly uploads: readonly PlatformUploadView[];
    readonly workspace_tasks: readonly WorkspaceTaskView[];
    readonly ledger_tasks: readonly BcLedgerTaskView[];
    readonly usage_records: readonly BcUsageLedgerRecordView[];
    readonly billing_accounts: readonly BcBillingAccountView[];
  } {
    const actorRow = this.requireActorRowById(actorId);
    const savedThread = this.ensureSavedMessagesThread(actorId);

    // ALL Saved Messages (un-truncated, deterministic seq ASC)
    const savedRows = this.db
      .prepare(
        `SELECT * FROM im_messages
         WHERE thread_id = ?
         ORDER BY seq ASC`,
      )
      .all(savedThread.thread_id) as unknown as MessageRow[];
    const savedMessages = savedRows.map((row) =>
      this.hydrateMessageRow(row, actorId),
    );

    // ALL authorized messages across all threads the actor belongs to (un-truncated, deterministic (thread_id, seq) order)
    const allMsgRows = this.db
      .prepare(
        `SELECT m.*
         FROM im_messages m
         JOIN im_members mem ON mem.thread_id = m.thread_id
         WHERE mem.actor_id = ?
         ORDER BY m.thread_id ASC, m.seq ASC`,
      )
      .all(actorId) as unknown as MessageRow[];
    const allMessages = allMsgRows.map((row) =>
      this.hydrateMessageRow(row, actorId),
    );

    // ALL comments authored by the user
    const commentRows = this.db
      .prepare(
        `SELECT * FROM social_comments
         WHERE author_actor_id = ?
         ORDER BY created_at ASC, comment_id ASC`,
      )
      .all(actorId) as unknown as CommentRow[];
    const comments = commentRows.map((row) => this.hydrateCommentRow(row));

    // ALL reactions by the user (both IM message reactions and Social Plaza post reactions)
    const msgReactionRows = this.db
      .prepare(
        `SELECT message_id AS target_id, emoji, created_at
         FROM im_reactions
         WHERE actor_id = ?
         ORDER BY created_at ASC, message_id ASC, emoji ASC`,
      )
      .all(actorId) as {
      readonly target_id: string;
      readonly emoji: string;
      readonly created_at: string;
    }[];
    const postReactionRows = this.db
      .prepare(
        `SELECT post_id AS target_id, emoji, created_at
         FROM social_post_reactions
         WHERE actor_id = ?
         ORDER BY created_at ASC, post_id ASC, emoji ASC`,
      )
      .all(actorId) as {
      readonly target_id: string;
      readonly emoji: string;
      readonly created_at: string;
    }[];
    const reactions = [
      ...msgReactionRows.map((r) =>
        Object.freeze({
          target_kind: "message" as const,
          target_id: r.target_id,
          emoji: r.emoji,
          created_at: r.created_at,
        }),
      ),
      ...postReactionRows.map((r) =>
        Object.freeze({
          target_kind: "post" as const,
          target_id: r.target_id,
          emoji: r.emoji,
          created_at: r.created_at,
        }),
      ),
    ];

    // ALL blocked actors
    const blockedActors = this.listBlockedActorsForActor(actorId);

    // ALL thread preferences (pinned / muted / role / read cursor)
    const prefRows = this.db
      .prepare(
        `SELECT thread_id, role, pinned, muted, last_read_seq, joined_at
         FROM im_members
         WHERE actor_id = ?
         ORDER BY thread_id ASC`,
      )
      .all(actorId) as {
      readonly thread_id: string;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: number;
      readonly muted: number;
      readonly last_read_seq: number;
      readonly joined_at: string;
    }[];
    const threadPreferences = prefRows.map((r) =>
      Object.freeze({
        thread_id: r.thread_id,
        role: r.role,
        pinned: r.pinned === 1,
        muted: r.muted === 1,
        last_read_seq: r.last_read_seq,
        joined_at: r.joined_at,
      }),
    );

    // ALL thread metadata for threads the actor belongs to
    const threadMetaRows = this.db
      .prepare(
        `SELECT t.thread_id, t.thread_kind, t.title, t.description, t.is_public,
                t.is_saved_messages, t.created_at, t.updated_at, t.last_message_at,
                m.role, m.pinned, m.muted, m.last_read_seq, m.joined_at
         FROM im_members m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE m.actor_id = ?
         ORDER BY t.updated_at DESC, t.thread_id ASC`,
      )
      .all(actorId) as {
      readonly thread_id: string;
      readonly thread_kind: PlatformThreadKind;
      readonly title: string;
      readonly description: string;
      readonly is_public: number;
      readonly is_saved_messages: number;
      readonly created_at: string;
      readonly updated_at: string;
      readonly last_message_at: string | null;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: number;
      readonly muted: number;
      readonly last_read_seq: number;
      readonly joined_at: string;
    }[];
    const threads = threadMetaRows.map((r) =>
      Object.freeze({
        thread_id: r.thread_id,
        thread_kind: r.thread_kind,
        title: r.title,
        description: r.description,
        is_public: r.is_public === 1,
        is_saved_messages: r.is_saved_messages === 1,
        role: r.role,
        pinned: r.pinned === 1,
        muted: r.muted === 1,
        last_read_seq: r.last_read_seq,
        joined_at: r.joined_at,
        last_message_at: r.last_message_at,
        created_at: r.created_at,
        updated_at: r.updated_at,
      }),
    );

    // ALL scheduled bot tasks owned by the actor
    const schedules = this.listBotSchedulesForActor(actorId);

    // Explicit non-blob column projection (never `SELECT * FROM platform_uploads`!)
    const uploadRows = this.db
      .prepare(
        `SELECT ${UPLOAD_METADATA_COLUMNS}
         FROM platform_uploads
         WHERE uploader_actor_id = ?
         ORDER BY created_at DESC`,
      )
      .all(actorId) as unknown as PlatformUploadMetadataRow[];
    const uploads = uploadRows.map((r) => this.mapUploadRow(r));
    const workspaceTasks = this.listWorkspaceTasksForActor(actorId).filter(
      (t) => t.requested_by.actor_id === actorId,
    );
    const ledgerTasks = this.ledger.listLedgerTasksForActor(actorId);
    const usageRecords = this.ledger.listUsageRecordsForActor(actorId);
    const billingAccounts = this.ledger.listBillingAccountsForActor(actorId);

    return Object.freeze({
      exported_at: new Date().toISOString(),
      actor: this.mapActorRow(actorRow),
      messages: Object.freeze(allMessages),
      saved_messages: Object.freeze(savedMessages),
      comments: Object.freeze(comments),
      reactions: Object.freeze(reactions),
      blocked_actors: blockedActors,
      thread_preferences: Object.freeze(threadPreferences),
      threads: Object.freeze(threads),
      schedules,
      uploads: Object.freeze(uploads),
      workspace_tasks: Object.freeze(workspaceTasks),
      ledger_tasks: ledgerTasks,
      usage_records: usageRecords,
      billing_accounts: billingAccounts,
    });
  }

  /**
   * BC10 + BC11 Full Personal Account Data Export (`GET /v1/platform/account/export`).
   * Guaranteed ALWAYS allowed regardless of `quota_exhausted`, downgrade, trial expiry,
   * cancellation, or `private` self-hosted mode. Never exports password hashes or API secrets.
   */
  exportFullAccountDataForActor(actorId: string): {
    readonly schema_version: "1.0";
    readonly exported_at: string;
    readonly deployment_mode: "saas" | "private";
    readonly always_allowed_under_quota_exhaustion: true;
    readonly actor: PublicActorView;
    readonly entitlement_check: BcActionAllowanceResult;
    readonly messages: readonly PlatformMessageView[];
    readonly saved_messages: readonly PlatformMessageView[];
    readonly comments: readonly PlatformSocialCommentView[];
    readonly reactions: readonly {
      readonly target_kind: "message" | "post";
      readonly target_id: string;
      readonly emoji: string;
      readonly created_at: string;
    }[];
    readonly blocked_actors: readonly PlatformBlockedActorView[];
    readonly thread_preferences: readonly {
      readonly thread_id: string;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: boolean;
      readonly muted: boolean;
      readonly last_read_seq: number;
      readonly joined_at: string;
    }[];
    readonly threads: readonly {
      readonly thread_id: string;
      readonly thread_kind: PlatformThreadKind;
      readonly title: string;
      readonly description: string;
      readonly is_public: boolean;
      readonly is_saved_messages: boolean;
      readonly role: PlatformThreadMemberRole;
      readonly pinned: boolean;
      readonly muted: boolean;
      readonly last_read_seq: number;
      readonly joined_at: string;
      readonly last_message_at: string | null;
      readonly created_at: string;
      readonly updated_at: string;
    }[];
    readonly schedules: readonly BotScheduleView[];
    readonly bookmarks: readonly PlatformSocialPostView[];
    readonly social_posts: readonly PlatformSocialPostView[];
    readonly bots: readonly PublicActorView[];
    readonly uploads: readonly PlatformUploadView[];
    readonly workspace_tasks: readonly WorkspaceTaskView[];
    readonly ledger_tasks: readonly BcLedgerTaskView[];
    readonly usage_records: readonly BcUsageLedgerRecordView[];
    readonly billing_accounts: readonly BcBillingAccountView[];
    readonly sandbox_subscriptions: readonly BcSandboxSubscriptionView[];
    readonly sandbox_invoices: readonly BcSandboxInvoiceView[];
  } {
    const base = this.exportPersonalDataForActor(actorId);
    const ownedSubscriptions = this.billing
      .listSubscriptions()
      .filter((s) => s.owner_actor_id === actorId);
    const primaryBillingAccountId =
      ownedSubscriptions[0]?.billing_account_id ?? `ba_personal_${actorId}`;
    const entitlementCheck = this.billing.assertActionAllowedUnderPlan({
      billing_account_id: primaryBillingAccountId,
      action: "export_account_data",
      deployment_mode: this.deploymentMode,
    });

    // Bookmarked posts (excluding admin-removed posts)
    const bookmarkedRows = this.db
      .prepare(
        `SELECT p.* FROM social_bookmarks b
         JOIN social_posts p ON p.post_id = b.post_id
         WHERE b.actor_id = ?
         ORDER BY b.created_at DESC`,
      )
      .all(actorId) as unknown as PostRow[];
    const bookmarks = bookmarkedRows
      .filter((r) => !this.governance.isTargetModeratedRemoved("post", r.post_id))
      .map((r) => this.hydratePostRow(r, actorId));

    // Authored posts
    const ownPostRows = this.db
      .prepare(
        "SELECT * FROM social_posts WHERE author_actor_id = ? ORDER BY created_at DESC",
      )
      .all(actorId) as unknown as PostRow[];
    const socialPosts = ownPostRows.map((r) => this.hydratePostRow(r, actorId));

    // Owned bots (strictly public view without any secrets)
    const ownedBotRows = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ? ORDER BY created_at ASC",
      )
      .all(actorId) as unknown as ActorRow[];
    const bots = ownedBotRows.map((r) => this.mapActorRow(r));

    const sandboxInvoices: BcSandboxInvoiceView[] = [];
    for (const sub of ownedSubscriptions) {
      sandboxInvoices.push(
        ...this.billing.listSandboxInvoices({
          billing_account_id: sub.billing_account_id,
        }),
      );
    }

    return Object.freeze({
      schema_version: "1.0",
      exported_at: base.exported_at,
      deployment_mode: this.deploymentMode,
      always_allowed_under_quota_exhaustion: true,
      actor: base.actor,
      entitlement_check: entitlementCheck,
      messages: base.messages,
      saved_messages: base.saved_messages,
      comments: base.comments,
      reactions: base.reactions,
      blocked_actors: base.blocked_actors,
      thread_preferences: base.thread_preferences,
      threads: base.threads,
      schedules: base.schedules,
      bookmarks: Object.freeze(bookmarks),
      social_posts: Object.freeze(socialPosts),
      bots: Object.freeze(bots),
      uploads: base.uploads,
      workspace_tasks: base.workspace_tasks,
      ledger_tasks: base.ledger_tasks,
      usage_records: base.usage_records,
      billing_accounts: base.billing_accounts,
      sandbox_subscriptions: Object.freeze(ownedSubscriptions),
      sandbox_invoices: Object.freeze(sandboxInvoices),
    });
  }

  listWorkspaceTasks(params?: {
    readonly threadId?: string;
    readonly status?: WorkspaceTaskStatus;
  }): readonly WorkspaceTaskView[] {
    const clauses: string[] = [];
    const args: SQLInputValue[] = [];
    if (params?.threadId) {
      clauses.push("thread_id = ?");
      args.push(params.threadId);
    }
    if (params?.status) {
      clauses.push("status = ?");
      args.push(params.status);
    }
    const whereClause =
      clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM workspace_tasks ${whereClause} ORDER BY updated_at DESC`,
      )
      .all(...args) as unknown as WorkspaceTaskRow[];
    return Object.freeze(rows.map((r) => this.hydrateWorkspaceTaskRow(r)));
  }

  createWorkspaceTask(params: {
    readonly explicitTaskId?: string;
    readonly threadId?: string | null;
    readonly messageId?: string | null;
    readonly title: string;
    readonly goal: string;
    readonly requestedByActorId: string;
    readonly assignedBotActorId: string;
    readonly permissionProfile?: PlatformPermissionProfile;
    readonly status?: WorkspaceTaskStatus;
    readonly revision?: number;
    readonly sourceProjectDir?: string | null;
    readonly applyStatus?: WorkspaceApplyStatus;
    readonly summary?: string;
    readonly needsUserDecision?: boolean;
    readonly pendingDecisionSummary?: string | null;
    readonly checkedItems?: readonly string[];
    readonly pendingConfirmations?: readonly string[];
    readonly collabExecutionMode?: CollabExecutionMode;
    readonly variantCandidates?: readonly DeliverableVariantCandidate[];
    readonly selectedVariantId?: string | null;
    readonly logs?: readonly WorkspaceTaskLogEntry[];
    readonly artifacts?: readonly WorkspaceArtifactInput[];
    readonly createdAt?: string;
    readonly updatedAt?: string;
  }): WorkspaceTaskView {
    const nowIso = params.createdAt ?? new Date().toISOString();
    const updatedIso = params.updatedAt ?? nowIso;
    const taskId =
      params.explicitTaskId ??
      `wt_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const status: WorkspaceTaskStatus = params.status ?? "queued";
    const statusLabel = WORKSPACE_TASK_STATUS_LABELS[status];
    const revision = params.revision ?? 1;
    const applyStatus: WorkspaceApplyStatus =
      params.applyStatus ?? "not_applicable";
    const logs = params.logs ?? [
      {
        timestamp: nowIso,
        level: "info",
        message: "任务已创建并进入工作台调度队列。",
      },
    ];
    const isDeliveredStatus =
      status === "delivered" ||
      status === "accepted" ||
      status === "waiting_approval";
    const deliverableMeta: StoredDeliverableMeta = {
      ...(params.checkedItems !== undefined
        ? { checked_items: [...params.checkedItems] }
        : isDeliveredStatus
          ? { checked_items: ["内容结构完整性", "核心要点与格式核对"] }
          : {}),
      ...(params.pendingConfirmations !== undefined
        ? { pending_confirmations: [...params.pendingConfirmations] }
        : status === "waiting_approval" && params.pendingDecisionSummary
          ? { pending_confirmations: [params.pendingDecisionSummary] }
          : isDeliveredStatus
            ? { pending_confirmations: [] }
            : {}),
      ...(params.collabExecutionMode !== undefined
        ? { collab_execution_mode: params.collabExecutionMode }
        : {}),
      ...(params.variantCandidates !== undefined
        ? { variant_candidates: [...params.variantCandidates] }
        : {}),
      ...(params.selectedVariantId !== undefined
        ? { selected_variant_id: params.selectedVariantId }
        : {}),
    };

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO workspace_tasks (
             task_id, thread_id, message_id, title, goal,
             requested_by_actor_id, assigned_bot_actor_id, permission_profile,
             status, status_label_zh, revision, source_project_dir, apply_status,
             summary, needs_user_decision,
             pending_decision_summary, logs_json, deliverable_meta_json, published_post_id,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          taskId,
          params.threadId ?? null,
          params.messageId ?? null,
          params.title,
          params.goal,
          params.requestedByActorId,
          params.assignedBotActorId,
          params.permissionProfile ?? "managed_workspace",
          status,
          statusLabel,
          revision,
          params.sourceProjectDir ?? null,
          applyStatus,
          params.summary ?? "",
          params.needsUserDecision ? 1 : 0,
          params.pendingDecisionSummary ?? null,
          JSON.stringify(logs),
          JSON.stringify(deliverableMeta),
          nowIso,
          updatedIso,
        );

      const insertArtifact = this.db.prepare(
        `INSERT INTO workspace_artifacts (
           artifact_id, task_id, revision, filename, language, content, unified_diff,
           summary, change_kind, base_sha256, next_sha256, base_content, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const art of params.artifacts ?? []) {
        insertArtifact.run(
          `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
          taskId,
          art.revision ?? revision,
          art.filename,
          art.language,
          art.content,
          art.unified_diff ?? null,
          art.summary ?? "",
          art.change_kind ?? null,
          art.base_sha256 ?? null,
          art.next_sha256 ?? null,
          art.base_content ?? null,
          updatedIso,
        );
      }

      return this.getWorkspaceTask(taskId);
    });
  }

  updateWorkspaceTask(
    taskId: string,
    patch: {
      readonly status?: WorkspaceTaskStatus;
      readonly summary?: string;
      readonly needsUserDecision?: boolean;
      readonly pendingDecisionSummary?: string | null;
      readonly checkedItems?: readonly string[];
      readonly pendingConfirmations?: readonly string[];
      readonly collabExecutionMode?: CollabExecutionMode;
      readonly variantCandidates?: readonly DeliverableVariantCandidate[];
      readonly selectedVariantId?: string | null;
    },
  ): WorkspaceTaskView {
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    const nowIso = new Date().toISOString();
    const nextStatus = patch.status ?? current.status;
    const nextSummary = patch.summary ?? current.summary;
    const nextNeedsDecision =
      patch.needsUserDecision !== undefined
        ? patch.needsUserDecision
          ? 1
          : 0
        : current.needs_user_decision;
    const nextPendingDecision =
      patch.pendingDecisionSummary !== undefined
        ? patch.pendingDecisionSummary
        : current.pending_decision_summary;

    const currentMeta = safeJsonParse<StoredDeliverableMeta>(
      current.deliverable_meta_json,
      {},
    );
    const nextMeta: StoredDeliverableMeta = {
      ...currentMeta,
      ...(patch.checkedItems !== undefined
        ? { checked_items: [...patch.checkedItems] }
        : {}),
      ...(patch.pendingConfirmations !== undefined
        ? { pending_confirmations: [...patch.pendingConfirmations] }
        : {}),
      ...(patch.collabExecutionMode !== undefined
        ? { collab_execution_mode: patch.collabExecutionMode }
        : {}),
      ...(patch.variantCandidates !== undefined
        ? { variant_candidates: [...patch.variantCandidates] }
        : {}),
      ...(patch.selectedVariantId !== undefined
        ? { selected_variant_id: patch.selectedVariantId }
        : {}),
    };

    this.db
      .prepare(
        `UPDATE workspace_tasks
         SET status = ?,
             status_label_zh = ?,
             summary = ?,
             needs_user_decision = ?,
             pending_decision_summary = ?,
             deliverable_meta_json = ?,
             updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        nextStatus,
        WORKSPACE_TASK_STATUS_LABELS[nextStatus],
        nextSummary,
        nextNeedsDecision,
        nextPendingDecision,
        JSON.stringify(nextMeta),
        nowIso,
        taskId,
      );

    return this.getWorkspaceTask(taskId);
  }

  selectWorkspaceTaskVariant(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly variantId: string;
    readonly accept?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly refreshedMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const cleanVariantId = params.variantId.trim();
    if (cleanVariantId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Variant selection requires a non-empty "variant_id".',
      );
    }

    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);

    const shouldAccept = params.accept !== false;
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const currentRow = this.db
        .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
        .get(params.taskId) as WorkspaceTaskRow | undefined;
      if (!currentRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Workspace task "${params.taskId}" not found.`,
        );
      }
      if (
        currentRow.status !== "delivered" &&
        currentRow.status !== "waiting_approval"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          409,
          `Task "${params.taskId}" is in status "${currentRow.status}" and cannot select a variant (must be "delivered" or "waiting_approval").`,
        );
      }

      const currentTask = this.hydrateWorkspaceTaskRow(currentRow);
      const candidates = currentTask.variant_candidates ?? [];
      const chosen = candidates.find((c) => c.variant_id === cleanVariantId);
      if (!chosen) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Variant "${cleanVariantId}" not found on task "${params.taskId}".`,
        );
      }

      const prevRevision = currentTask.revision;
      const nextRevision = prevRevision + 1;
      const prevArtifacts = currentTask.artifacts;
      const prevPrimary = prevArtifacts[0];
      const unifiedDiff = buildSimpleUnifiedDiff(
        chosen.filename,
        prevPrimary?.content ?? "",
        chosen.content,
      );

      const currentMeta = safeJsonParse<StoredDeliverableMeta>(
        currentRow.deliverable_meta_json,
        {},
      );
      const filteredConfirmations = (
        currentMeta.pending_confirmations ??
        currentTask.pending_confirmations ??
        []
      ).filter(
        (item) =>
          !item.includes("请对比方案") && !item.includes("采用这一版"),
      );
      const nextStatus: WorkspaceTaskStatus = shouldAccept
        ? "accepted"
        : "delivered";
      const nextSummary = shouldAccept
        ? `已采用「${chosen.label}」并更新至 v${String(nextRevision)}：${chosen.summary}`
        : `已切换至「${chosen.label}」（v${String(nextRevision)}）：${chosen.summary}`;

      const nextArtifactId = `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const nextArtifactView: WorkspaceArtifactView = Object.freeze({
        artifact_id: nextArtifactId,
        task_id: params.taskId,
        revision: nextRevision,
        filename: chosen.filename,
        language: chosen.language,
        content: chosen.content,
        unified_diff:
          unifiedDiff && unifiedDiff.trim().length > 0 ? unifiedDiff : null,
        summary: chosen.summary,
        change_kind: "modified",
        base_sha256: prevPrimary ? sha256HexUtf8(prevPrimary.content) : null,
        next_sha256: sha256HexUtf8(chosen.content),
        base_content: prevPrimary?.content ?? null,
        created_at: nowIso,
      });

      let historyAfterPrev = currentMeta.revision_history ?? [];
      if (
        prevArtifacts.length > 0 &&
        !historyAfterPrev.some((h) => h.revision === prevRevision)
      ) {
        historyAfterPrev = this.upsertRevisionHistorySnapshot(historyAfterPrev, {
          revision: prevRevision,
          summary: currentTask.summary,
          artifacts: prevArtifacts,
          ...(candidates.length > 0 ? { variant_candidates: candidates } : {}),
          updated_at: currentTask.updated_at,
        });
      }
      const nextRevisionHistory = this.upsertRevisionHistorySnapshot(
        historyAfterPrev,
        {
          revision: nextRevision,
          summary: nextSummary,
          artifacts: Object.freeze([nextArtifactView]),
          ...(candidates.length > 0 ? { variant_candidates: candidates } : {}),
          updated_at: nowIso,
        },
      );

      const nextMeta: StoredDeliverableMeta = {
        ...currentMeta,
        checked_items: currentMeta.checked_items ??
          currentTask.checked_items ?? [
            "双方案独立生成完成",
            "要点完整性与格式核对",
          ],
        pending_confirmations: shouldAccept ? [] : filteredConfirmations,
        collab_execution_mode:
          currentMeta.collab_execution_mode ??
          currentTask.collab_execution_mode ??
          "compare_two",
        variant_candidates: [...candidates],
        selected_variant_id: chosen.variant_id,
        revision_history: nextRevisionHistory,
      };

      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
        currentRow.logs_json,
        [],
      );
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "success",
          message: `${actor.display_name} (@${actor.handle}) 选择${shouldAccept ? "并采用" : ""}了「${chosen.label}」（由 @${chosen.author_bot_handle} 产出），产物更新至 v${String(nextRevision)}。`,
        },
      ];

      const updateRes = this.db
        .prepare(
          `UPDATE workspace_tasks
           SET revision = ?,
               status = ?,
               status_label_zh = ?,
               summary = ?,
               needs_user_decision = 0,
               pending_decision_summary = NULL,
               previous_artifacts_json = ?,
               deliverable_meta_json = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?
             AND revision = ?
             AND status IN ('delivered', 'waiting_approval')`,
        )
        .run(
          nextRevision,
          nextStatus,
          WORKSPACE_TASK_STATUS_LABELS[nextStatus],
          nextSummary,
          JSON.stringify(prevArtifacts),
          JSON.stringify(nextMeta),
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
          prevRevision,
        );
      if (Number(updateRes.changes ?? 0) === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          409,
          `Task "${params.taskId}" changed state concurrently during variant selection.`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO workspace_artifacts (
             artifact_id, task_id, revision, filename, language, content, unified_diff,
             summary, change_kind, base_sha256, next_sha256, base_content, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'modified', ?, ?, ?, ?)`,
        )
        .run(
          nextArtifactId,
          params.taskId,
          nextRevision,
          chosen.filename,
          chosen.language,
          chosen.content,
          unifiedDiff && unifiedDiff.trim().length > 0 ? unifiedDiff : null,
          chosen.summary,
          prevPrimary ? sha256HexUtf8(prevPrimary.content) : null,
          sha256HexUtf8(chosen.content),
          prevPrimary?.content ?? null,
          nowIso,
        );

      const latestBotMsgRow = this.db
        .prepare(
          `SELECT * FROM im_messages
           WHERE task_id = ?
           ORDER BY seq DESC
           LIMIT 1`,
        )
        .get(params.taskId) as MessageRow | undefined;

      if (latestBotMsgRow) {
        const nextAttachments: PlatformMessageAttachment[] = [
          {
            kind:
              chosen.language === "markdown" || chosen.language === "text"
                ? "doc"
                : "code",
            title: chosen.summary || chosen.filename,
            filename: chosen.filename,
            language: chosen.language,
            content: chosen.content,
          },
        ];
        this.db
          .prepare(
            "UPDATE im_messages SET attachments_json = ?, updated_at = ? WHERE message_id = ?",
          )
          .run(
            JSON.stringify(nextAttachments),
            nowIso,
            latestBotMsgRow.message_id,
          );
        this.syncMessageFtsIndex({
          messageId: latestBotMsgRow.message_id,
          threadId: latestBotMsgRow.thread_id,
          body: latestBotMsgRow.body,
          attachmentsJson: JSON.stringify(nextAttachments),
          retractedAt: latestBotMsgRow.retracted_at ?? null,
          streamingState: latestBotMsgRow.streaming_state,
        });
      }

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const refreshedMessage = this.findLatestBotMessageForTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);

      return Object.freeze({
        task: updatedTask,
        refreshedMessage,
        memberActorIds,
      });
    });
  }

  approveWorkspaceTask(
    taskId: string,
    actorId: string,
  ): {
    readonly task: WorkspaceTaskView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(actorId);
    this.assertCanControlWorkspaceTask(taskId, actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    if (current.status !== "waiting_approval") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${taskId}" is in status "${current.status}" and cannot be approved.`,
      );
    }

    const nowIso = new Date().toISOString();
    const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
    const nextLogs: WorkspaceTaskLogEntry[] = [
      ...logs,
      {
        timestamp: nowIso,
        level: "success",
        message: `${actor.display_name} (@${actor.handle}) 已审阅 Diff 并批准受控回写，任务转为已交付。`,
      },
    ];

    this.db
      .prepare(
        `UPDATE workspace_tasks
         SET status = 'delivered',
             status_label_zh = ?,
             summary = ?,
             needs_user_decision = 0,
             pending_decision_summary = NULL,
             logs_json = ?,
             updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        WORKSPACE_TASK_STATUS_LABELS.delivered,
        "Diff 变更已获批准并完成受控交付，等待最终确认验收。",
        JSON.stringify(nextLogs),
        nowIso,
        taskId,
      );

    const updated = this.getWorkspaceTask(taskId);
    const memberActorIds = this.getTaskEventTargetActorIds(updated);

    return Object.freeze({ task: updated, memberActorIds });
  }

  acceptWorkspaceTask(
    taskId: string,
    actorId: string,
  ): {
    readonly task: WorkspaceTaskView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(actorId);
    this.assertCanControlWorkspaceTask(taskId, actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    if (current.status !== "delivered") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${taskId}" must be in "delivered" status before acceptance (current: "${current.status}").`,
      );
    }

    const nowIso = new Date().toISOString();
    const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
    const nextLogs: WorkspaceTaskLogEntry[] = [
      ...logs,
      {
        timestamp: nowIso,
        level: "success",
        message: `${actor.display_name} (@${actor.handle}) 已正式验收本任务产物，现可一键发布至动态广场或公开频道。`,
      },
    ];

    const currentMeta = safeJsonParse<StoredDeliverableMeta>(
      current.deliverable_meta_json,
      {},
    );
    const nextMeta: StoredDeliverableMeta = {
      ...currentMeta,
      pending_confirmations: [],
    };

    const acceptUpdateRes = this.db
      .prepare(
        `UPDATE workspace_tasks
         SET status = 'accepted',
             status_label_zh = ?,
             summary = ?,
             needs_user_decision = 0,
             pending_decision_summary = NULL,
             deliverable_meta_json = ?,
             logs_json = ?,
             updated_at = ?
         WHERE task_id = ? AND status = 'delivered'`,
      )
      .run(
        WORKSPACE_TASK_STATUS_LABELS.accepted,
        "任务产物已验收通过，可一键分享到动态广场或公开频道。",
        JSON.stringify(nextMeta),
        JSON.stringify(nextLogs),
        nowIso,
        taskId,
      );
    if (Number(acceptUpdateRes.changes ?? 0) === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${taskId}" was already accepted or changed state concurrently.`,
      );
    }

    const updated = this.getWorkspaceTask(taskId);
    const memberActorIds = this.getTaskEventTargetActorIds(updated);

    return Object.freeze({ task: updated, memberActorIds });
  }

  publishWorkspaceTaskToFeed(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly title?: string;
    readonly body?: string;
    readonly channelThreadId?: string | null;
    readonly tags?: readonly string[];
    readonly allowTemplateReuse?: boolean;
  }): {
    readonly post: PlatformSocialPostView;
    readonly task: WorkspaceTaskView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(params.actorId);
    const task = this.assertCanControlWorkspaceTask(
      params.taskId,
      params.actorId,
    );
    if (task.status !== "delivered" && task.status !== "accepted") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" must be "delivered" or "accepted" before publishing to feed (current: "${task.status}").`,
      );
    }

    const primaryArtifact = task.artifacts[0];
    const postTitle =
      params.title && params.title.trim().length > 0
        ? params.title.trim()
        : `工作台成果发布：${task.title}`;
    const postBody =
      params.body && params.body.trim().length > 0
        ? params.body.trim()
        : `由 @${task.assigned_bot.handle} 在受控工作区协作完成，经 @${actor.handle} 审阅验收后发布。\n\n**任务目标**：${task.goal}\n\n**交付摘要**：${task.summary} #Bot实战 #成果发布`;

    const tags = params.tags ?? ["Bot实战", "成果发布", "工作台"];

    return this.runInTransaction(() => {
      let post = this.createSocialPost({
        authorActorId: params.actorId,
        title: postTitle,
        body: postBody,
        channelThreadId: params.channelThreadId ?? null,
        tags,
        sourceTaskId: task.task_id,
        artifact: primaryArtifact
          ? {
              title: primaryArtifact.summary || primaryArtifact.filename,
              filename: primaryArtifact.filename,
              language: primaryArtifact.language,
              content: primaryArtifact.content,
              unified_diff: primaryArtifact.unified_diff,
              task_id: task.task_id,
            }
          : null,
      });

      if (params.allowTemplateReuse !== false && actor.kind === "human") {
        const mintedTpl = this.mintReusableTemplateForPublishedTask({
          exporterActorId: params.actorId,
          task,
          postId: post.post_id,
          postTitle,
        });
        if (mintedTpl) {
          this.db
            .prepare(
              "UPDATE social_posts SET sanitized_template_id = ? WHERE post_id = ?",
            )
            .run(mintedTpl.template_id, post.post_id);
          const refreshedPostRow = this.db
            .prepare("SELECT * FROM social_posts WHERE post_id = ?")
            .get(post.post_id) as unknown as PostRow;
          post = this.hydratePostRow(refreshedPostRow, params.actorId);
        }
      }

      const nowIso = new Date().toISOString();
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...task.logs,
        {
          timestamp: nowIso,
          level: "success",
          message: `已由 ${actor.display_name} (@${actor.handle}) 一键发布至社交广场（帖子 ${post.post_id}）。`,
        },
      ];

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET published_post_id = ?, logs_json = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(post.post_id, JSON.stringify(nextLogs), nowIso, task.task_id);

      const updatedTask = this.getWorkspaceTask(task.task_id);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);

      return Object.freeze({
        post,
        task: updatedTask,
        memberActorIds,
      });
    });
  }

  // ─── Cloud LLM Providers (Masked Keys Only on Read) ──────────────────────

  ensureDefaultCloudProviders(): void {
    const existingCount = (
      this.db
        .prepare("SELECT COUNT(*) AS cnt FROM cloud_llm_providers")
        .get() as { readonly cnt: number }
    ).cnt;
    if (existingCount > 0) {
      return;
    }

    const nowIso = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO cloud_llm_providers (
         provider_id, display_name, protocol, base_url, default_model,
         api_key, is_builtin_template, created_by_actor_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`,
    );

    const deepseekKey = process.env["DEEPSEEK_API_KEY"]?.trim() || null;
    const openaiKey = process.env["OPENAI_API_KEY"]?.trim() || null;
    const anthropicKey = process.env["ANTHROPIC_API_KEY"]?.trim() || null;

    insert.run(
      "prov_deepseek",
      "DeepSeek",
      "openai_compatible",
      "https://api.deepseek.com/v1",
      "deepseek-chat",
      deepseekKey,
      nowIso,
      nowIso,
    );
    insert.run(
      "prov_openai",
      "OpenAI",
      "openai_compatible",
      "https://api.openai.com/v1",
      "gpt-4o-mini",
      openaiKey,
      nowIso,
      nowIso,
    );
    insert.run(
      "prov_anthropic",
      "Anthropic Claude",
      "anthropic_messages",
      "https://api.anthropic.com/v1",
      "claude-3-7-sonnet-latest",
      anthropicKey,
      nowIso,
      nowIso,
    );
  }

  private mergeBuiltinProviderWithActorConfig(
    row: CloudProviderRow,
    viewerActorId?: string,
  ): CloudProviderRow {
    if (row.is_builtin_template !== 1 || !viewerActorId) {
      return row;
    }
    const override = this.db
      .prepare(
        `SELECT * FROM cloud_llm_provider_actor_configs
         WHERE provider_id = ? AND actor_id = ?`,
      )
      .get(row.provider_id, viewerActorId) as
      | {
          readonly display_name: string | null;
          readonly protocol: CloudLlmProtocol | null;
          readonly base_url: string | null;
          readonly default_model: string | null;
          readonly api_key: string | null;
          readonly updated_at: string;
        }
      | undefined;
    if (!override) {
      return row;
    }
    return {
      ...row,
      display_name: override.display_name ?? row.display_name,
      protocol: override.protocol ?? row.protocol,
      base_url: override.base_url ?? row.base_url,
      default_model: override.default_model ?? row.default_model,
      api_key: override.api_key,
      updated_at: override.updated_at,
    };
  }

  listCloudProviders(viewerActorId?: string): readonly CloudLlmProviderView[] {
    const rows = viewerActorId
      ? (this.db
          .prepare(
            `SELECT * FROM cloud_llm_providers
             WHERE is_builtin_template = 1
                OR created_by_actor_id IS NULL
                OR created_by_actor_id = ?
             ORDER BY is_builtin_template DESC, created_at ASC`,
          )
          .all(viewerActorId) as unknown as CloudProviderRow[])
      : (this.db
          .prepare(
            `SELECT * FROM cloud_llm_providers
             ORDER BY is_builtin_template DESC, created_at ASC`,
          )
          .all() as unknown as CloudProviderRow[]);
    return Object.freeze(
      rows.map((row) =>
        mapCloudProviderRowToPublic(
          this.mergeBuiltinProviderWithActorConfig(row, viewerActorId),
        ),
      ),
    );
  }

  getCloudProviderSecretForActor(
    providerId: string,
    viewerActorId: string,
  ): CloudLlmProviderSecretRecord | null {
    const row = this.db
      .prepare("SELECT * FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as CloudProviderRow | undefined;
    if (!row) {
      return null;
    }
    if (
      row.is_builtin_template === 0 &&
      row.created_by_actor_id !== null &&
      row.created_by_actor_id !== viewerActorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Cloud LLM provider "${providerId}" belongs to another user's personal API key store.`,
      );
    }
    const effective = this.mergeBuiltinProviderWithActorConfig(
      row,
      viewerActorId,
    );
    return Object.freeze({
      ...mapCloudProviderRowToPublic(effective),
      api_key:
        effective.api_key && effective.api_key.trim().length > 0
          ? effective.api_key
          : null,
    });
  }

  getCloudProviderSecret(
    providerId: string,
  ): CloudLlmProviderSecretRecord | null {
    const row = this.db
      .prepare("SELECT * FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as CloudProviderRow | undefined;
    if (!row) {
      return null;
    }
    return Object.freeze({
      ...mapCloudProviderRowToPublic(row),
      api_key: row.api_key && row.api_key.trim().length > 0 ? row.api_key : null,
    });
  }

  getFirstConfiguredCloudProviderForActor(
    actorId: string,
  ): CloudLlmProviderSecretRecord | null {
    const customRow = this.db
      .prepare(
        `SELECT * FROM cloud_llm_providers
         WHERE is_builtin_template = 0
           AND created_by_actor_id = ?
           AND api_key IS NOT NULL AND TRIM(api_key) != ''
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get(actorId) as CloudProviderRow | undefined;

    const builtinOverride = this.db
      .prepare(
        `SELECT c.provider_id, c.updated_at
         FROM cloud_llm_provider_actor_configs c
         JOIN cloud_llm_providers p ON p.provider_id = c.provider_id
         WHERE c.actor_id = ?
           AND p.is_builtin_template = 1
           AND c.api_key IS NOT NULL AND TRIM(c.api_key) != ''
         ORDER BY c.updated_at DESC
         LIMIT 1`,
      )
      .get(actorId) as
      | { readonly provider_id: string; readonly updated_at: string }
      | undefined;

    if (customRow && builtinOverride) {
      if (Date.parse(builtinOverride.updated_at) > Date.parse(customRow.updated_at)) {
        return this.getCloudProviderSecretForActor(
          builtinOverride.provider_id,
          actorId,
        );
      }
      return Object.freeze({
        ...mapCloudProviderRowToPublic(customRow),
        api_key: customRow.api_key,
      });
    }
    if (builtinOverride) {
      return this.getCloudProviderSecretForActor(
        builtinOverride.provider_id,
        actorId,
      );
    }
    if (customRow) {
      return Object.freeze({
        ...mapCloudProviderRowToPublic(customRow),
        api_key: customRow.api_key,
      });
    }

    // Fallback to env-seeded built-in template key only if base template itself carries an env key
    const envBuiltin = this.db
      .prepare(
        `SELECT * FROM cloud_llm_providers
         WHERE is_builtin_template = 1
           AND api_key IS NOT NULL AND TRIM(api_key) != ''
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get() as CloudProviderRow | undefined;
    if (!envBuiltin) {
      return null;
    }
    const merged = this.mergeBuiltinProviderWithActorConfig(envBuiltin, actorId);
    if (!merged.api_key || merged.api_key.trim().length === 0) {
      return null;
    }
    return Object.freeze({
      ...mapCloudProviderRowToPublic(merged),
      api_key: merged.api_key,
    });
  }

  getFirstConfiguredCloudProvider(): CloudLlmProviderSecretRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM cloud_llm_providers
         WHERE api_key IS NOT NULL AND TRIM(api_key) != ''
         ORDER BY updated_at DESC
         LIMIT 1`,
      )
      .get() as CloudProviderRow | undefined;
    if (!row) {
      return null;
    }
    return Object.freeze({
      ...mapCloudProviderRowToPublic(row),
      api_key: row.api_key,
    });
  }

  createCloudProvider(params: {
    readonly createdByActorId: string;
    readonly providerId?: string;
    readonly displayName: string;
    readonly protocol: CloudLlmProtocol;
    readonly baseUrl: string;
    readonly defaultModel: string;
    readonly apiKey?: string | null;
  }): CloudLlmProviderView {
    const displayName = params.displayName.trim();
    if (displayName.length === 0 || displayName.length > 80) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provider display_name must be between 1 and 80 characters.",
      );
    }
    const defaultModel = params.defaultModel.trim();
    if (defaultModel.length === 0 || defaultModel.length > 120) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provider default_model must be between 1 and 120 characters.",
      );
    }
    const safeUrl = assertSafeProviderBaseUrl(params.baseUrl);
    const providerId =
      params.providerId?.trim() ||
      `prov_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const existing = this.db
      .prepare("SELECT provider_id FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as { readonly provider_id: string } | undefined;
    if (existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Cloud provider "${providerId}" already exists.`,
      );
    }

    const cleanKey = params.apiKey?.trim() || null;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO cloud_llm_providers (
           provider_id, display_name, protocol, base_url, default_model,
           api_key, is_builtin_template, created_by_actor_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        providerId,
        displayName,
        params.protocol,
        safeUrl,
        defaultModel,
        cleanKey,
        params.createdByActorId,
        nowIso,
        nowIso,
      );

    const inserted = this.db
      .prepare("SELECT * FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as unknown as CloudProviderRow;
    return mapCloudProviderRowToPublic(inserted);
  }

  updateCloudProvider(
    providerId: string,
    patch: {
      readonly actorId?: string;
      readonly displayName?: string;
      readonly protocol?: CloudLlmProtocol;
      readonly baseUrl?: string;
      readonly defaultModel?: string;
      readonly apiKey?: string | null;
    },
  ): CloudLlmProviderView {
    const current = this.db
      .prepare("SELECT * FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as CloudProviderRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Cloud provider "${providerId}" not found.`,
      );
    }
    if (
      patch.actorId !== undefined &&
      current.is_builtin_template === 0 &&
      current.created_by_actor_id !== null &&
      current.created_by_actor_id !== patch.actorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Cloud provider "${providerId}" belongs to another user's personal domain and cannot be modified.`,
      );
    }

    const effectiveCurrent = this.mergeBuiltinProviderWithActorConfig(
      current,
      patch.actorId,
    );

    const displayName =
      patch.displayName !== undefined
        ? patch.displayName.trim()
        : effectiveCurrent.display_name;
    if (displayName.length === 0 || displayName.length > 80) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provider display_name must be between 1 and 80 characters.",
      );
    }

    const protocol: CloudLlmProtocol =
      patch.protocol === "openai_compatible" ||
      patch.protocol === "anthropic_messages"
        ? patch.protocol
        : effectiveCurrent.protocol;
    const baseUrl =
      patch.baseUrl !== undefined
        ? assertSafeProviderBaseUrl(patch.baseUrl)
        : effectiveCurrent.base_url;
    const defaultModel =
      patch.defaultModel !== undefined
        ? patch.defaultModel.trim()
        : effectiveCurrent.default_model;
    if (defaultModel.length === 0 || defaultModel.length > 120) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Provider default_model must be between 1 and 120 characters.",
      );
    }

    const nextKey =
      patch.apiKey === undefined
        ? effectiveCurrent.api_key
        : patch.apiKey === null || patch.apiKey.trim().length === 0
          ? null
          : patch.apiKey.trim();

    const nowIso = new Date().toISOString();

    // Built-in global provider templates (`prov_openai`, `prov_deepseek`, `prov_anthropic`)
    // MUST remain immutable at the template layer; store each actor's key & config strictly
    // in `cloud_llm_provider_actor_configs` so User B can never read, overwrite, or redirect User A's key!
    if (current.is_builtin_template === 1 && patch.actorId !== undefined) {
      this.db
        .prepare(
          `INSERT INTO cloud_llm_provider_actor_configs (
             provider_id, actor_id, display_name, protocol, base_url, default_model, api_key, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(provider_id, actor_id) DO UPDATE SET
             display_name = excluded.display_name,
             protocol = excluded.protocol,
             base_url = excluded.base_url,
             default_model = excluded.default_model,
             api_key = excluded.api_key,
             updated_at = excluded.updated_at`,
        )
        .run(
          providerId,
          patch.actorId,
          displayName,
          protocol,
          baseUrl,
          defaultModel,
          nextKey,
          nowIso,
        );
      return mapCloudProviderRowToPublic(
        this.mergeBuiltinProviderWithActorConfig(current, patch.actorId),
      );
    }

    this.db
      .prepare(
        `UPDATE cloud_llm_providers
         SET display_name = ?, protocol = ?, base_url = ?, default_model = ?,
             api_key = ?, updated_at = ?
         WHERE provider_id = ?`,
      )
      .run(
        displayName,
        protocol,
        baseUrl,
        defaultModel,
        nextKey,
        nowIso,
        providerId,
      );

    const updated = this.db
      .prepare("SELECT * FROM cloud_llm_providers WHERE provider_id = ?")
      .get(providerId) as unknown as CloudProviderRow;
    return mapCloudProviderRowToPublic(updated);
  }

  deleteCloudProvider(
    providerId: string,
    actorId?: string,
  ): {
    readonly provider_id: string;
    readonly deleted: true;
  } {
    const existing = this.db
      .prepare(
        "SELECT provider_id, is_builtin_template, created_by_actor_id FROM cloud_llm_providers WHERE provider_id = ?",
      )
      .get(providerId) as
      | {
          readonly provider_id: string;
          readonly is_builtin_template: number;
          readonly created_by_actor_id: string | null;
        }
      | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Cloud provider "${providerId}" not found.`,
      );
    }
    if (existing.is_builtin_template === 1) {
      if (actorId !== undefined) {
        // Only clear caller's own actor-scoped config override; never delete the shared built-in template!
        this.db
          .prepare(
            "DELETE FROM cloud_llm_provider_actor_configs WHERE provider_id = ? AND actor_id = ?",
          )
          .run(providerId, actorId);
        return Object.freeze({ provider_id: providerId, deleted: true });
      }
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Built-in cloud provider template "${providerId}" cannot be deleted.`,
      );
    }
    if (
      actorId !== undefined &&
      existing.created_by_actor_id !== null &&
      existing.created_by_actor_id !== actorId
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Cloud provider "${providerId}" belongs to another user's personal domain and cannot be deleted.`,
      );
    }

    return this.runInTransaction(() => {
      this.db
        .prepare(
          "UPDATE platform_actors SET cloud_provider_id = NULL WHERE cloud_provider_id = ?",
        )
        .run(providerId);
      this.db
        .prepare("DELETE FROM cloud_llm_providers WHERE provider_id = ?")
        .run(providerId);
      return Object.freeze({ provider_id: providerId, deleted: true });
    });
  }

  // ─── Custom Bot Creation & Editing ───────────────────────────────────────

  getActorSystemPrompt(actorId: string): string {
    const row = this.getActorRowById(actorId);
    return row?.system_prompt ?? "";
  }

  listBotActors(): readonly PublicActorView[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' ORDER BY created_at ASC",
      )
      .all() as unknown as ActorRow[];
    return Object.freeze(rows.map((r) => this.mapActorRow(r)));
  }

  private generateUniqueBotHandle(ownerActorId: string): string {
    const owner = this.getActorRowById(ownerActorId);
    const cleanedPrefix = (owner?.handle ?? "user")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 8);
    const ownerPart = cleanedPrefix.length > 0 ? cleanedPrefix : "user";
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";

    for (let attempt = 0; attempt < 24; attempt += 1) {
      const bytes = randomBytes(4);
      let suffix = "";
      for (let i = 0; i < 4; i += 1) {
        suffix += alphabet[(bytes[i] ?? 0) % alphabet.length] ?? "a";
      }
      const candidate = `asst_${ownerPart}_${suffix}`;
      if (!this.getActorRowByHandle(candidate)) {
        return candidate;
      }
    }
    return `asst_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
  }

  createBotActor(params: {
    readonly ownerActorId: string;
    readonly handle?: string | null;
    readonly displayName: string;
    readonly bio?: string;
    readonly roleTitle?: string;
    readonly avatarHue?: number;
    readonly avatarEmoji?: string;
    readonly systemPrompt?: string;
    readonly templateId?: string | null;
    readonly askQuestions?: string;
    readonly rejectRules?: string;
    readonly botEngine?: BotEngineKind | "auto";
    readonly liveRunnerAvailableOarFamily?: OarRuntimeFamily | null;
    readonly oarRuntimeFamily?: OarRuntimeFamily | null;
    readonly cloudProviderId?: string | null;
    readonly cloudModel?: string | null;
    readonly defaultPermissionProfile?: PlatformPermissionProfile;
    readonly slashCommands?: readonly SlashCommandSpec[];
    readonly villagerPrompt?: string;
    readonly villager?: Partial<VillagerAvatarSpec>;
  }): PublicActorView {
    const rawHandle = params.handle?.trim() ?? "";
    const handle =
      rawHandle.length > 0
        ? normalizeHandle(rawHandle)
        : this.generateUniqueBotHandle(params.ownerActorId);
    const displayName = params.displayName.trim();
    if (displayName.length === 0 || displayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Bot display_name must be between 1 and 64 characters.",
      );
    }
    if (this.getActorRowByHandle(handle)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Handle "@${handle}" is already taken.`,
      );
    }

    const template = getBotScenarioTemplateById(params.templateId);
    const resolvedTemplateId = template ? template.template_id : null;
    const isPlainLanguageFlow =
      resolvedTemplateId !== null ||
      (params.askQuestions !== undefined &&
        params.askQuestions.trim().length > 0) ||
      (params.rejectRules !== undefined &&
        params.rejectRules.trim().length > 0) ||
      rawHandle.length === 0;

    // Resolve engine (`auto` or omitted -> smart pick configured cloud > online local OAR > builtin)
    let effectiveEngine: BotEngineKind;
    let oarFamily: OarRuntimeFamily | null = null;
    let connectorId: string;
    let cloudProviderId: string | null = null;
    let cloudModel: string | null = null;
    let defaultPerm: PlatformPermissionProfile =
      params.defaultPermissionProfile ?? "read_only_probe";

    if (params.botEngine === undefined || params.botEngine === "auto") {
      const configuredCloud = this.getFirstConfiguredCloudProviderForActor(
        params.ownerActorId,
      );
      if (
        configuredCloud &&
        configuredCloud.api_key &&
        configuredCloud.api_key.trim().length > 0
      ) {
        effectiveEngine = "cloud_api";
        cloudProviderId = configuredCloud.provider_id;
        cloudModel = params.cloudModel?.trim() || configuredCloud.default_model;
        connectorId = `cloud-${cloudProviderId}`;
      } else if (params.liveRunnerAvailableOarFamily) {
        effectiveEngine = "local_oar";
        oarFamily = params.liveRunnerAvailableOarFamily;
        connectorId = `oar-${oarFamily}-local`;
        defaultPerm = params.defaultPermissionProfile ?? "read_only_probe";
      } else {
        effectiveEngine = "builtin";
        connectorId = "builtin-helper";
        defaultPerm = params.defaultPermissionProfile ?? "read_only_probe";
      }
    } else if (params.botEngine === "local_oar") {
      effectiveEngine = "local_oar";
      oarFamily = params.oarRuntimeFamily ?? "antigravity";
      connectorId = `oar-${oarFamily}-local`;
    } else if (params.botEngine === "cloud_api") {
      effectiveEngine = "cloud_api";
      if (params.cloudProviderId) {
        const prov = this.getCloudProviderSecretForActor(
          params.cloudProviderId,
          params.ownerActorId,
        );
        if (!prov) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Cloud provider "${params.cloudProviderId}" not found.`,
          );
        }
        cloudProviderId = prov.provider_id;
        cloudModel = params.cloudModel?.trim() || prov.default_model;
      } else {
        cloudModel = params.cloudModel?.trim() || null;
      }
      connectorId = `cloud-${cloudProviderId ?? "custom"}`;
    } else {
      effectiveEngine = "builtin";
      connectorId = "builtin-helper";
    }

    const synthesized = isPlainLanguageFlow
      ? synthesizePlainLanguageBotProfile({
          displayName,
          templateId: resolvedTemplateId,
          ...(params.askQuestions !== undefined
            ? { askQuestions: params.askQuestions }
            : {}),
          ...(params.rejectRules !== undefined
            ? { rejectRules: params.rejectRules }
            : {}),
          ...(params.bio !== undefined ? { bio: params.bio } : {}),
          ...(params.roleTitle !== undefined
            ? { roleTitle: params.roleTitle }
            : {}),
          ...(params.systemPrompt !== undefined
            ? { systemPrompt: params.systemPrompt }
            : {}),
          ...(params.avatarEmoji !== undefined
            ? { avatarEmoji: params.avatarEmoji }
            : {}),
          ...(params.avatarHue !== undefined
            ? { avatarHue: params.avatarHue }
            : {}),
          ...(params.slashCommands !== undefined
            ? { slashCommands: params.slashCommands }
            : {}),
        })
      : null;

    const slashCommands: readonly SlashCommandSpec[] =
      synthesized?.slashCommands ??
      (params.slashCommands && params.slashCommands.length > 0
        ? params.slashCommands
        : [
            { cmd: "/task", desc: "执行受控分析或生成代码/文档产物" },
            { cmd: "/summarize", desc: "提炼核心结论与行动项" },
            { cmd: "/review", desc: "审查方案风险与改进建议" },
          ]);

    const nowIso = new Date().toISOString();
    const actorId = `act_bot_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const hue =
      synthesized !== null
        ? synthesized.avatarHue
        : typeof params.avatarHue === "number" &&
            Number.isFinite(params.avatarHue)
          ? Math.abs(Math.round(params.avatarHue)) % 360
          : computeDefaultHue(handle);
    const emoji =
      synthesized !== null
        ? synthesized.avatarEmoji
        : params.avatarEmoji && params.avatarEmoji.trim().length > 0
          ? params.avatarEmoji.trim().slice(0, 8)
          : "🤖";
    const bio =
      synthesized !== null
        ? synthesized.bio
        : (params.bio ?? "").trim().slice(0, 280);
    const roleTitle =
      synthesized !== null
        ? synthesized.roleTitle
        : (params.roleTitle ?? "自定义智能助手").trim().slice(0, 80);
    const systemPrompt =
      synthesized !== null
        ? synthesized.systemPrompt
        : (params.systemPrompt ?? "").trim().slice(0, 4000);
    const askQuestions =
      synthesized !== null
        ? synthesized.askQuestions
        : (params.askQuestions ?? "").trim().slice(0, 600);
    const rejectRules =
      synthesized !== null
        ? synthesized.rejectRules
        : (params.rejectRules ?? "").trim().slice(0, 600);

    const baseVillager: VillagerAvatarSpec =
      params.villagerPrompt && params.villagerPrompt.trim().length > 0
        ? generateVillagerSpecFromPrompt({
            prompt: params.villagerPrompt,
            displayName,
            templateId: resolvedTemplateId,
            seedKey: handle,
          })
        : resolveDefaultVillagerForBot({
            handle,
            displayName,
            roleTitle,
            bio,
            templateId: resolvedTemplateId,
          });
    const finalVillager: VillagerAvatarSpec = params.villager
      ? mergeVillagerSpecPatch(baseVillager, params.villager)
      : baseVillager;

    this.db
      .prepare(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, bot_template_id, bot_ask_questions,
           bot_reject_rules, villager_spec_json, online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)`,
      )
      .run(
        actorId,
        handle,
        displayName,
        hue,
        emoji,
        bio,
        roleTitle,
        params.ownerActorId,
        effectiveEngine,
        oarFamily,
        connectorId,
        cloudProviderId,
        cloudModel,
        systemPrompt,
        defaultPerm,
        JSON.stringify(slashCommands),
        resolvedTemplateId,
        askQuestions,
        rejectRules,
        JSON.stringify(finalVillager),
        nowIso,
        nowIso,
      );
    this.syncActorFtsIndex({
      actorId,
      handle,
      displayName,
      roleTitle,
      bio,
    });

    // Auto-advance onboarding step 2 ("adopted first assistant Bot") for human owners
    const ownerRow = this.getActorRowById(params.ownerActorId);
    if (ownerRow && ownerRow.kind === "human") {
      const currentProgress = this.db
        .prepare(
          "SELECT step2_bot_adopted, adopted_bot_handle FROM platform_onboarding_progress WHERE actor_id = ?",
        )
        .get(ownerRow.actor_id) as
        | {
            readonly step2_bot_adopted: number;
            readonly adopted_bot_handle: string | null;
          }
        | undefined;
      if (!currentProgress || currentProgress.step2_bot_adopted === 0) {
        this.markOnboardingStep(ownerRow.actor_id, {
          step2BotAdopted: true,
          adoptedBotHandle: handle,
        });
      }
    }

    return this.mapActorRow(this.requireActorRowById(actorId));
  }

  getBotOwnerActorId(botActorId: string): string | null {
    return this.getActorRowById(botActorId)?.owner_actor_id ?? null;
  }

  private assertCanManageBotRow(botRow: ActorRow, callerActorId: string): void {
    if (botRow.owner_actor_id !== null) {
      if (botRow.owner_actor_id !== callerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Only the owner of Bot "@${botRow.handle}" can modify or test it.`,
        );
      }
      return;
    }
    const caller = this.requireActorRowById(callerActorId);
    if (!(caller.actor_id === "act_alice" && caller.is_demo_account === 1)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Built-in Bot "@${botRow.handle}" cannot be modified by this account.`,
      );
    }
  }

  updateBotActor(
    rawHandle: string,
    patch: {
      readonly actorId?: string;
      readonly displayName?: string;
      readonly bio?: string;
      readonly roleTitle?: string;
      readonly avatarHue?: number;
      readonly avatarEmoji?: string;
      readonly systemPrompt?: string;
      readonly templateId?: string | null;
      readonly askQuestions?: string;
      readonly rejectRules?: string;
      readonly botEngine?: BotEngineKind;
      readonly oarRuntimeFamily?: OarRuntimeFamily | null;
      readonly cloudProviderId?: string | null;
      readonly cloudModel?: string | null;
      readonly defaultPermissionProfile?: PlatformPermissionProfile;
      readonly slashCommands?: readonly SlashCommandSpec[];
      readonly villagerPrompt?: string;
      readonly villager?: Partial<VillagerAvatarSpec>;
    },
  ): PublicActorView {
    const current = this.requireActorRowByHandle(rawHandle);
    if (current.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Profile "@${current.handle}" is not a Bot.`,
      );
    }
    if (patch.actorId !== undefined) {
      this.assertCanManageBotRow(current, patch.actorId);
    }

    const displayName =
      patch.displayName !== undefined
        ? patch.displayName.trim()
        : current.display_name;
    if (displayName.length === 0 || displayName.length > 64) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Bot display_name must be between 1 and 64 characters.",
      );
    }

    const nextEngine: BotEngineKind =
      patch.botEngine ?? current.bot_engine ?? "builtin";
    let nextOarFamily =
      patch.oarRuntimeFamily !== undefined
        ? patch.oarRuntimeFamily
        : current.oar_runtime_family;
    let nextCloudProviderId =
      patch.cloudProviderId !== undefined
        ? patch.cloudProviderId
        : current.cloud_provider_id;
    let nextCloudModel =
      patch.cloudModel !== undefined ? patch.cloudModel : current.cloud_model;
    let nextConnectorId = current.connector_id;

    if (nextEngine === "local_oar") {
      nextOarFamily = nextOarFamily ?? "antigravity";
      nextConnectorId = `oar-${nextOarFamily}-local`;
      nextCloudProviderId = null;
      nextCloudModel = null;
    } else if (nextEngine === "cloud_api") {
      nextOarFamily = null;
      if (nextCloudProviderId) {
        const providerActorId = patch.actorId ?? current.owner_actor_id;
        const prov = providerActorId
          ? this.getCloudProviderSecretForActor(
              nextCloudProviderId,
              providerActorId,
            )
          : this.getCloudProviderSecret(nextCloudProviderId);
        if (!prov) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `Cloud provider "${nextCloudProviderId}" not found.`,
          );
        }
        nextCloudModel = nextCloudModel?.trim() || prov.default_model;
      }
      nextConnectorId = `cloud-${nextCloudProviderId ?? "custom"}`;
    }

    const nextSlashJson =
      patch.slashCommands !== undefined
        ? JSON.stringify(patch.slashCommands)
        : current.slash_commands_json;
    const nextTemplateId =
      patch.templateId !== undefined
        ? (getBotScenarioTemplateById(patch.templateId)?.template_id ?? null)
        : (current.bot_template_id ?? null);
    const nextAskQuestions =
      patch.askQuestions !== undefined
        ? patch.askQuestions.trim().slice(0, 600)
        : (current.bot_ask_questions ?? "");
    const nextRejectRules =
      patch.rejectRules !== undefined
        ? patch.rejectRules.trim().slice(0, 600)
        : (current.bot_reject_rules ?? "");

    let nextVillagerJson: string | null = current.villager_spec_json ?? null;
    if (
      (patch.villagerPrompt !== undefined &&
        patch.villagerPrompt.trim().length > 0) ||
      patch.villager !== undefined
    ) {
      const baseVillager: VillagerAvatarSpec =
        patch.villagerPrompt && patch.villagerPrompt.trim().length > 0
          ? generateVillagerSpecFromPrompt({
              prompt: patch.villagerPrompt,
              displayName,
              templateId: nextTemplateId,
              seedKey: current.handle,
            })
          : parseStoredVillagerSpec(current.villager_spec_json, {
              handle: current.handle,
              displayName,
              roleTitle:
                patch.roleTitle !== undefined
                  ? patch.roleTitle.trim().slice(0, 80)
                  : current.role_title,
              bio:
                patch.bio !== undefined
                  ? patch.bio.trim().slice(0, 280)
                  : current.bio,
              templateId: nextTemplateId,
            });
      const mergedVillager = patch.villager
        ? mergeVillagerSpecPatch(baseVillager, patch.villager)
        : baseVillager;
      nextVillagerJson = JSON.stringify(mergedVillager);
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_actors
         SET display_name = ?, bio = ?, role_title = ?, avatar_hue = ?,
             avatar_emoji = ?, system_prompt = ?, bot_engine = ?,
             oar_runtime_family = ?, connector_id = ?, cloud_provider_id = ?,
             cloud_model = ?, default_permission_profile = ?,
             slash_commands_json = ?, bot_template_id = ?,
             bot_ask_questions = ?, bot_reject_rules = ?,
             villager_spec_json = ?, updated_at = ?
         WHERE actor_id = ?`,
      )
      .run(
        displayName,
        patch.bio !== undefined ? patch.bio.trim().slice(0, 280) : current.bio,
        patch.roleTitle !== undefined
          ? patch.roleTitle.trim().slice(0, 80)
          : current.role_title,
        patch.avatarHue !== undefined && Number.isFinite(patch.avatarHue)
          ? Math.abs(Math.round(patch.avatarHue)) % 360
          : current.avatar_hue,
        patch.avatarEmoji !== undefined && patch.avatarEmoji.trim().length > 0
          ? patch.avatarEmoji.trim().slice(0, 8)
          : current.avatar_emoji,
        patch.systemPrompt !== undefined
          ? patch.systemPrompt.trim().slice(0, 4000)
          : current.system_prompt,
        nextEngine,
        nextOarFamily,
        nextConnectorId,
        nextCloudProviderId,
        nextCloudModel,
        patch.defaultPermissionProfile ?? current.default_permission_profile,
        nextSlashJson,
        nextTemplateId,
        nextAskQuestions,
        nextRejectRules,
        nextVillagerJson,
        nowIso,
        current.actor_id,
      );

    this.syncActorFtsIndexById(current.actor_id);
    return this.mapActorRow(this.requireActorRowById(current.actor_id));
  }

  deleteBotActor(
    rawHandle: string,
    callerActorId: string,
  ): {
    readonly ok: true;
    readonly deleted_bot_id: string;
    readonly handle: string;
  } {
    const bot = this.requireActorRowByHandle(rawHandle);
    if (bot.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Profile "@${bot.handle}" is not a Bot.`,
      );
    }
    if (bot.owner_actor_id === null) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `系统内置或共享助理 "@${bot.handle}" 不可删除。`,
      );
    }
    if (bot.owner_actor_id !== callerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `只有自定义助理 "@${bot.handle}" 的创建者可以删除它。`,
      );
    }

    this.runInTransaction(() => {
      const botId = bot.actor_id;

      // Clear nullable references pointing to this bot
      this.db
        .prepare(
          "UPDATE platform_actors SET gatekeeper_bot_actor_id = NULL WHERE gatekeeper_bot_actor_id = ?",
        )
        .run(botId);
      this.db
        .prepare(
          "UPDATE social_posts SET screening_bot_actor_id = NULL WHERE screening_bot_actor_id = ?",
        )
        .run(botId);
      this.db
        .prepare(
          "UPDATE dist_circles SET steward_bot_actor_id = NULL WHERE steward_bot_actor_id = ?",
        )
        .run(botId);
      this.db
        .prepare(
          "UPDATE platform_onboarding_progress SET adopted_bot_handle = NULL WHERE adopted_bot_handle = ?",
        )
        .run(bot.handle);

      // Remove non-cascading dependent records cleanly before deleting actor row
      this.db
        .prepare("DELETE FROM platform_camp_harvests WHERE bot_actor_id = ?")
        .run(botId);
      this.db
        .prepare("DELETE FROM runner_bot_jobs WHERE bot_actor_id = ?")
        .run(botId);
      this.db
        .prepare(
          "DELETE FROM workspace_task_reviews WHERE reviewer_bot_actor_id = ?",
        )
        .run(botId);
      this.db
        .prepare(
          "DELETE FROM workspace_tasks WHERE assigned_bot_actor_id = ? OR requested_by_actor_id = ?",
        )
        .run(botId, botId);
      this.db
        .prepare(
          "DELETE FROM screening_sessions WHERE assistant_bot_actor_id = ? OR host_actor_id = ? OR applicant_actor_id = ?",
        )
        .run(botId, botId, botId);

      // Clear reply/forward pointers to messages sent by this bot, then delete those messages
      this.db
        .prepare(
          `UPDATE im_messages SET reply_to_message_id = NULL
           WHERE reply_to_message_id IN (SELECT message_id FROM im_messages WHERE sender_actor_id = ?)`,
        )
        .run(botId);
      this.db
        .prepare(
          `UPDATE im_messages SET forwarded_message_id = NULL
           WHERE forwarded_message_id IN (SELECT message_id FROM im_messages WHERE sender_actor_id = ?)`,
        )
        .run(botId);
      this.db
        .prepare("DELETE FROM im_messages WHERE sender_actor_id = ?")
        .run(botId);

      // Reassign threads created by the bot to the owner so non-DM threads stay intact
      this.db
        .prepare(
          "UPDATE im_threads SET created_by_actor_id = ? WHERE created_by_actor_id = ?",
        )
        .run(callerActorId, botId);

      // Delete any social comments/posts/uploads authored by this bot
      this.db
        .prepare("DELETE FROM social_comments WHERE author_actor_id = ?")
        .run(botId);
      const botPosts = this.db
        .prepare("SELECT post_id FROM social_posts WHERE author_actor_id = ?")
        .all(botId) as { readonly post_id: string }[];
      for (const bp of botPosts) {
        this.distribution.onPostDeleted(bp.post_id);
      }
      this.db
        .prepare("DELETE FROM social_posts WHERE author_actor_id = ?")
        .run(botId);
      this.db
        .prepare("DELETE FROM platform_uploads WHERE uploader_actor_id = ?")
        .run(botId);
      this.db
        .prepare(
          "DELETE FROM dist_circle_pairings WHERE actor_a_id = ? OR actor_b_id = ?",
        )
        .run(botId, botId);
      this.db
        .prepare(
          "DELETE FROM cloud_llm_providers WHERE created_by_actor_id = ?",
        )
        .run(botId);

      // Clean ledger references if any exist for this bot
      this.db
        .prepare("DELETE FROM bc_idempotent_usage_records WHERE actor_id = ?")
        .run(botId);
      this.db
        .prepare("DELETE FROM bc_approval_bindings WHERE approved_by_actor_id = ?")
        .run(botId);
      this.db
        .prepare(
          "DELETE FROM bc_ledger_tasks WHERE executor_actor_id = ? OR requested_by_actor_id = ?",
        )
        .run(botId, botId);
      this.db
        .prepare(
          "DELETE FROM bc_domain_access_grants WHERE granted_by_actor_id = ? OR grantee_actor_id = ?",
        )
        .run(botId, botId);
      this.db
        .prepare(
          "DELETE FROM bc_billing_account_members WHERE granted_by_actor_id = ?",
        )
        .run(botId);
      this.db
        .prepare("DELETE FROM bc_billing_accounts WHERE owner_actor_id = ?")
        .run(botId);

      // Delete the Bot row from platform_actors (fires sync tombstone trigger AFTER DELETE!)
      this.db
        .prepare("DELETE FROM platform_actors WHERE actor_id = ?")
        .run(botId);
    });

    this.invalidateSessionCacheForActor(bot.actor_id);
    this.invalidateSseTicketsForActor(bot.actor_id);

    return Object.freeze({
      ok: true as const,
      deleted_bot_id: bot.actor_id,
      handle: bot.handle,
    });
  }

  deleteSocialPost(params: {
    readonly postId: string;
    readonly actorId: string;
  }): {
    readonly ok: true;
    readonly deleted_post_id: string;
    readonly targetActorIds: readonly string[] | null;
  } {
    this.requireActorRowById(params.actorId);
    const post = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(params.postId) as PostRow | undefined;
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${params.postId}" not found.`,
      );
    }

    const isAuthor = post.author_actor_id === params.actorId;
    const isAdmin = this.isServerAdminActor(params.actorId);
    const isCircleFounder = this.distribution.isPostPrimaryCircleFounder(
      post.post_id,
      params.actorId,
    );

    if (!isAuthor && !isAdmin && !isCircleFounder) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "只有动态作者、所属圈子主理人或管理员可以删除该动态。",
      );
    }

    const targetActorIds = this.getSocialPostEventTargetActorIds(
      post.channel_thread_id,
    );

    this.runInTransaction(() => {
      this.distribution.onPostDeleted(post.post_id);
      this.db
        .prepare("DELETE FROM social_comments_fts WHERE post_id = ?")
        .run(post.post_id);
      this.db
        .prepare("DELETE FROM dist_impressions WHERE post_id = ?")
        .run(post.post_id);
      this.db
        .prepare(
          "UPDATE workspace_tasks SET published_post_id = NULL WHERE published_post_id = ?",
        )
        .run(post.post_id);
      // Keep im_messages.forwarded_post_id intact so hydrateMessageRow renders a deleted-post card (`forwarded_post_deleted: true`),
      // and scrub default "转发动态：..." summary bodies + re-sync im_messages_fts so deleted post summaries cannot be searched via scope=messages.
      const deletedForwardBody = "转发动态：（该动态已被作者删除）";
      const affectedForwards = this.db
        .prepare(
          `SELECT message_id, thread_id, attachments_json, retracted_at, streaming_state
           FROM im_messages
           WHERE forwarded_post_id = ? AND body LIKE '转发动态：%'`,
        )
        .all(post.post_id) as {
        readonly message_id: string;
        readonly thread_id: string;
        readonly attachments_json: string;
        readonly retracted_at: string | null;
        readonly streaming_state: PlatformStreamingState;
      }[];
      if (affectedForwards.length > 0) {
        const deletedAtIso = new Date().toISOString();
        this.db
          .prepare(
            `UPDATE im_messages
             SET body = ?, updated_at = ?
             WHERE forwarded_post_id = ? AND body LIKE '转发动态：%'`,
          )
          .run(deletedForwardBody, deletedAtIso, post.post_id);
        for (const fm of affectedForwards) {
          this.syncMessageFtsIndex({
            messageId: fm.message_id,
            threadId: fm.thread_id,
            body: deletedForwardBody,
            attachmentsJson: fm.attachments_json,
            retractedAt: fm.retracted_at,
            streamingState: fm.streaming_state,
          });
        }
      }
      this.db
        .prepare("DELETE FROM social_posts WHERE post_id = ?")
        .run(post.post_id);
    });

    return Object.freeze({
      ok: true as const,
      deleted_post_id: post.post_id,
      targetActorIds,
    });
  }

  updateBotVillager(
    rawHandle: string,
    params: {
      readonly actorId?: string;
      readonly prompt?: string;
      readonly patch?: Partial<VillagerAvatarSpec>;
    },
  ): PublicActorView {
    const current = this.requireActorRowByHandle(rawHandle);
    if (current.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Profile "@${current.handle}" is not a Bot.`,
      );
    }
    if (params.actorId !== undefined) {
      this.assertCanManageBotRow(current, params.actorId);
    }

    const baseVillager: VillagerAvatarSpec =
      params.prompt && params.prompt.trim().length > 0
        ? generateVillagerSpecFromPrompt({
            prompt: params.prompt,
            displayName: current.display_name,
            templateId: current.bot_template_id ?? null,
            seedKey: current.handle,
          })
        : parseStoredVillagerSpec(current.villager_spec_json, {
            handle: current.handle,
            displayName: current.display_name,
            roleTitle: current.role_title,
            bio: current.bio,
            templateId: current.bot_template_id ?? null,
          });
    const nextVillager: VillagerAvatarSpec = params.patch
      ? mergeVillagerSpecPatch(baseVillager, params.patch)
      : baseVillager;

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_actors
         SET villager_spec_json = ?, updated_at = ?
         WHERE actor_id = ?`,
      )
      .run(JSON.stringify(nextVillager), nowIso, current.actor_id);

    return this.mapActorRow(this.requireActorRowById(current.actor_id));
  }

  // ─── Bot Streaming, Context & Task Delivery Helpers ──────────────────────

  getRecentThreadMessagesForContext(
    threadId: string,
    limit = 12,
  ): readonly PlatformMessageView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM im_messages
         WHERE thread_id = ?
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(threadId, Math.max(1, Math.min(limit, 40))) as unknown as MessageRow[];
    return Object.freeze(
      [...rows].reverse().map((row) => this.hydrateMessageRow(row, null)),
    );
  }

  assertActorCanAccessHandoffThreadIfPresent(
    threadId: string,
    actorId: string,
  ): void {
    const exists = this.db
      .prepare("SELECT 1 FROM im_threads WHERE thread_id = ? LIMIT 1")
      .get(threadId);
    if (exists) {
      this.requireThreadMembership(threadId, actorId, false);
    }
  }

  assertActorCanAccessHandoffTaskIfPresent(
    taskId: string,
    actorId: string,
  ): void {
    const row = this.db
      .prepare(
        "SELECT requested_by_actor_id, assigned_bot_actor_id, thread_id FROM workspace_tasks WHERE task_id = ? LIMIT 1",
      )
      .get(taskId) as
      | {
          readonly requested_by_actor_id: string;
          readonly assigned_bot_actor_id: string;
          readonly thread_id: string | null;
        }
      | undefined;
    if (!row) {
      return;
    }
    if (row.requested_by_actor_id === actorId) {
      return;
    }
    const bot = this.getActorRowById(row.assigned_bot_actor_id);
    if (bot?.owner_actor_id === actorId) {
      return;
    }
    if (row.thread_id) {
      this.requireThreadMembership(row.thread_id, actorId, false);
      return;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `You do not have access to workspace task "${taskId}".`,
    );
  }

  getSocialPostById(
    postId: string,
    viewerActorId: string | null = null,
  ): PlatformSocialPostView | null {
    const row = this.prepareStmt(
      "SELECT * FROM social_posts WHERE post_id = ?",
    ).get(postId) as PostRow | undefined;
    if (
      !row ||
      this.governance.isTargetModeratedRemoved("post", row.post_id) ||
      this.distribution.isPostStewardFilteredForViewer(
        row.post_id,
        row.author_actor_id,
        viewerActorId,
      )
    ) {
      return null;
    }
    if (viewerActorId !== null) {
      if (this.isBlockedEitherDirection(viewerActorId, row.author_actor_id)) {
        return null;
      }
      this.assertCanAccessSocialPostChannel(
        row.channel_thread_id,
        viewerActorId,
      );
    }
    return this.hydratePostRow(row, viewerActorId);
  }

  getMessageById(messageId: string): PlatformMessageView | null {
    const row = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(messageId) as MessageRow | undefined;
    return row ? this.hydrateMessageRow(row, null) : null;
  }

  createBotPlaceholderMessage(params: {
    readonly threadId: string;
    readonly botActorId: string;
    readonly body: string;
    readonly replyToMessageId?: string | null;
    readonly taskId?: string | null;
    readonly attachments?: readonly PlatformMessageAttachment[];
    readonly streamingState?: PlatformStreamingState;
    readonly messageKind?: PlatformMessageKind;
  }): {
    readonly message: PlatformMessageView;
    readonly memberActorIds: readonly string[];
  } {
    return this.runInTransaction(() => {
      const inserted = this.insertMessageInternal({
        threadId: params.threadId,
        senderActorId: params.botActorId,
        messageKind: params.messageKind ?? "bot_stream",
        body: params.body,
        replyToMessageId: params.replyToMessageId ?? null,
        ...(params.attachments !== undefined
          ? { attachments: params.attachments }
          : {}),
        taskId: params.taskId ?? null,
        streamingState: params.streamingState ?? "streaming",
      });
      return Object.freeze({
        message: inserted.message,
        memberActorIds: this.getThreadMemberActorIds(params.threadId),
      });
    });
  }

  updateMessageStreaming(params: {
    readonly messageId: string;
    readonly body: string;
    readonly streamingState: PlatformStreamingState;
    readonly attachments?: readonly PlatformMessageAttachment[];
  }): {
    readonly message: PlatformMessageView;
    readonly memberActorIds: readonly string[];
  } {
    const existing = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(params.messageId) as MessageRow | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${params.messageId}" not found.`,
      );
    }

    const nowIso = new Date().toISOString();
    const attachmentsJson =
      params.attachments !== undefined
        ? JSON.stringify(params.attachments)
        : existing.attachments_json;
    const mentions = extractMentions(params.body);

    this.db
      .prepare(
        `UPDATE im_messages
         SET body = ?, streaming_state = ?, attachments_json = ?,
             mentions_json = ?, updated_at = ?
         WHERE message_id = ?`,
      )
      .run(
        params.body,
        params.streamingState,
        attachmentsJson,
        JSON.stringify(mentions),
        nowIso,
        params.messageId,
      );

    this.db
      .prepare(
        "UPDATE im_threads SET last_message_at = ?, updated_at = ? WHERE thread_id = ?",
      )
      .run(nowIso, nowIso, existing.thread_id);

    if (params.streamingState === "final") {
      this.syncMessageFtsIndex({
        messageId: params.messageId,
        threadId: existing.thread_id,
        body: params.body,
        attachmentsJson,
        retractedAt: existing.retracted_at ?? null,
        streamingState: params.streamingState,
      });
    }

    const updated = this.db
      .prepare("SELECT * FROM im_messages WHERE message_id = ?")
      .get(params.messageId) as unknown as MessageRow;
    return Object.freeze({
      message: this.hydrateMessageRow(updated, null),
      memberActorIds: this.getThreadMemberActorIds(existing.thread_id),
    });
  }

  private appendArtifactsToTask(
    taskId: string,
    artifacts: readonly WorkspaceArtifactInput[],
    nowIso: string,
    revision = 1,
  ): readonly PlatformMessageAttachment[] {
    if (artifacts.length === 0) {
      return Object.freeze([]);
    }
    const existingNames = new Set<string>(
      (
        this.db
          .prepare(
            "SELECT filename FROM workspace_artifacts WHERE task_id = ? AND revision = ?",
          )
          .all(taskId, revision) as { readonly filename: string }[]
      ).map((r) => r.filename),
    );
    const insertArtifact = this.db.prepare(
      `INSERT INTO workspace_artifacts (
         artifact_id, task_id, revision, filename, language, content, unified_diff,
         summary, change_kind, base_sha256, next_sha256, base_content, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const attachments: PlatformMessageAttachment[] = [];
    for (const art of artifacts) {
      const safeName = sanitizeArtifactFilename(art.filename);
      if (!safeName) {
        continue;
      }
      if (!existingNames.has(safeName)) {
        existingNames.add(safeName);
        insertArtifact.run(
          `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
          taskId,
          art.revision ?? revision,
          safeName,
          art.language || inferLanguageFromFilename(safeName),
          art.content,
          art.unified_diff ?? null,
          art.summary ?? `任务产物：${safeName}`,
          art.change_kind ?? null,
          art.base_sha256 ?? null,
          art.next_sha256 ?? null,
          art.base_content ?? null,
          nowIso,
        );
      }
      attachments.push(
        Object.freeze({
          kind: art.unified_diff ? "diff" : "code",
          title: art.summary || safeName,
          filename: safeName,
          language: art.language || inferLanguageFromFilename(safeName),
          content: art.content,
          ...(art.unified_diff ? { unified_diff: art.unified_diff } : {}),
        }),
      );
    }
    return Object.freeze(attachments);
  }

  completeWorkspaceTaskDelivery(params: {
    readonly taskId: string;
    readonly summary: string;
    readonly artifacts?: readonly WorkspaceArtifactInput[];
    readonly hasSourceChanges?: boolean;
    readonly unifiedDiff?: string | null;
    readonly diffSha256?: string | null;
    readonly sourceProjectDir?: string | null;
    readonly activeJobId?: string | null;
    readonly requireOwnerApproval?: boolean;
    readonly checkedItems?: readonly string[];
    readonly pendingConfirmations?: readonly string[];
    readonly collabExecutionMode?: CollabExecutionMode;
    readonly variantCandidates?: readonly DeliverableVariantCandidate[];
    readonly selectedVariantId?: string | null;
  }): {
    readonly task: WorkspaceTaskView;
    readonly attachments: readonly PlatformMessageAttachment[];
    readonly campHarvest: CampHarvestView | null;
  } {
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }

    const nowIso = new Date().toISOString();
    const currentRevision =
      typeof current.revision === "number" && current.revision >= 1
        ? current.revision
        : 1;
    const hasSourceDiffApproval =
      params.hasSourceChanges === true &&
      typeof params.unifiedDiff === "string" &&
      params.unifiedDiff.trim().length > 0;
    const effectiveSourceDir =
      params.sourceProjectDir !== undefined
        ? params.sourceProjectDir
        : (current.source_project_dir ?? null);

    const reqActor = this.mapActorRow(
      this.requireActorRowById(current.requested_by_actor_id),
    );
    const botActor = this.mapActorRow(
      this.requireActorRowById(current.assigned_bot_actor_id),
    );
    const authority = this.resolveWorkspaceTaskAuthorityInternal(
      { ...current, source_project_dir: effectiveSourceDir },
      reqActor,
      botActor,
    );
    const needsGroupOwnerSignoff =
      params.requireOwnerApproval === true ||
      (authority.isProtectedGroupTask &&
        current.requested_by_actor_id !== authority.authorityOwnerActorId);

    const needsApproval = hasSourceDiffApproval || needsGroupOwnerSignoff;
    const nextApplyStatus: WorkspaceApplyStatus =
      hasSourceDiffApproval && effectiveSourceDir !== null
        ? "pending_apply"
        : "not_applicable";
    const effectiveActiveJobId =
      params.activeJobId !== undefined
        ? params.activeJobId
        : (current.active_job_id ?? null);

    return this.runInTransaction(() => {
      const incomingArtifacts = [...(params.artifacts ?? [])];
      if (
        hasSourceDiffApproval &&
        params.unifiedDiff &&
        !incomingArtifacts.some((a) => Boolean(a.unified_diff))
      ) {
        incomingArtifacts.unshift({
          filename: "workspace.patch",
          language: "diff",
          content: params.unifiedDiff,
          unified_diff: params.unifiedDiff,
          summary: "隔离工作区文件变更 Unified Diff",
        });
      }

      const attachments = this.appendArtifactsToTask(
        params.taskId,
        incomingArtifacts,
        nowIso,
        currentRevision,
      );

      const nextStatus: WorkspaceTaskStatus = needsApproval
        ? "waiting_approval"
        : "delivered";
      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "success",
          message: hasSourceDiffApproval
            ? `受控工作区执行完成（v${String(currentRevision)}）并产出变更 Diff，等待人类审阅并批准回写。`
            : needsGroupOwnerSignoff
              ? `群共享助手已完成 v${String(currentRevision)} 草案交付，等待负责人 @${authority.authorityOwnerHandle} 拍板确认。`
              : params.summary || `v${String(currentRevision)} 执行完成并已交付结果。`,
        },
      ];

      const pendingDecisionSummary = hasSourceDiffApproval
        ? `隔离工作区产出代码变更 Diff (v${String(currentRevision)})，等待审阅并批准回写`
        : needsGroupOwnerSignoff
          ? `群成员已完成起草（v${String(currentRevision)}），等待负责人 @${authority.authorityOwnerHandle} 拍板确认`
          : null;

      const existingMeta = safeJsonParse<StoredDeliverableMeta>(
        current.deliverable_meta_json,
        {},
      );
      const deliveredRevisionArtifacts = this.getHydratedArtifactsForRevision(
        params.taskId,
        currentRevision,
      );
      const effectiveVariants =
        params.variantCandidates !== undefined
          ? [...params.variantCandidates]
          : existingMeta.variant_candidates;
      const nextRevisionHistory =
        deliveredRevisionArtifacts.length > 0
          ? this.upsertRevisionHistorySnapshot(existingMeta.revision_history, {
              revision: currentRevision,
              summary: params.summary,
              artifacts: deliveredRevisionArtifacts,
              ...(effectiveVariants && effectiveVariants.length > 0
                ? { variant_candidates: effectiveVariants }
                : {}),
              updated_at: nowIso,
            })
          : existingMeta.revision_history;

      const nextMeta: StoredDeliverableMeta = {
        ...existingMeta,
        checked_items:
          params.checkedItems !== undefined
            ? [...params.checkedItems]
            : (existingMeta.checked_items ?? [
                "内容结构完整性",
                "核心要点与格式核对",
              ]),
        pending_confirmations:
          params.pendingConfirmations !== undefined
            ? [...params.pendingConfirmations]
            : existingMeta.pending_confirmations !== undefined
              ? existingMeta.pending_confirmations
              : nextStatus === "waiting_approval" && pendingDecisionSummary
                ? [pendingDecisionSummary]
                : [],
        ...(params.collabExecutionMode !== undefined
          ? { collab_execution_mode: params.collabExecutionMode }
          : {}),
        ...(params.variantCandidates !== undefined
          ? { variant_candidates: [...params.variantCandidates] }
          : {}),
        ...(params.selectedVariantId !== undefined
          ? { selected_variant_id: params.selectedVariantId }
          : {}),
        ...(nextRevisionHistory !== undefined
          ? { revision_history: nextRevisionHistory }
          : {}),
      };

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET status = ?, status_label_zh = ?, summary = ?,
               needs_user_decision = ?, pending_decision_summary = ?,
               source_project_dir = ?, active_job_id = ?, diff_sha256 = ?,
               apply_status = ?, apply_error = NULL,
               deliverable_meta_json = ?,
               logs_json = ?, updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextStatus,
          WORKSPACE_TASK_STATUS_LABELS[nextStatus],
          params.summary,
          needsApproval ? 1 : 0,
          pendingDecisionSummary,
          effectiveSourceDir,
          effectiveActiveJobId,
          params.diffSha256 ?? null,
          nextApplyStatus,
          JSON.stringify(nextMeta),
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      const deliveredTask = this.getWorkspaceTask(params.taskId);
      const campHarvest = this.ensureHarvestForTaskDelivery(deliveredTask);
      return Object.freeze({
        task: deliveredTask,
        attachments,
        campHarvest,
      });
    });
  }

  private appendStoppedMarker(
    rawBody: string,
    customMarker = "_[已手动停止生成]_",
  ): string {
    const marker = customMarker;
    const trimmed = rawBody.trimEnd();
    if (trimmed.includes(marker)) {
      return trimmed;
    }
    if (trimmed.length === 0) {
      return marker;
    }
    return `${trimmed}\n\n${marker}`;
  }

  findLatestBotMessageForTask(taskId: string): PlatformMessageView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM im_messages
         WHERE task_id = ?
         ORDER BY seq DESC
         LIMIT 1`,
      )
      .get(taskId) as MessageRow | undefined;
    return row ? this.hydrateMessageRow(row, null) : null;
  }

  findLatestActiveRunnerJobForTask(taskId: string): RunnerBotJobView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM runner_bot_jobs
         WHERE task_id = ? AND status IN ('queued', 'claimed', 'running', 'stop_requested')
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(taskId) as RunnerBotJobRow | undefined;
    return row ? mapRunnerBotJobRow(row) : null;
  }

  findAllActiveRunnerJobsForTask(taskId: string): readonly RunnerBotJobView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM runner_bot_jobs
         WHERE task_id = ? AND status IN ('queued', 'claimed', 'running', 'stop_requested')
         ORDER BY created_at DESC`,
      )
      .all(taskId) as unknown as RunnerBotJobRow[];
    return Object.freeze(rows.map((r) => mapRunnerBotJobRow(r)));
  }

  findActiveRunnerJobForMessage(messageId: string): RunnerBotJobView | null {
    const row = this.db
      .prepare(
        `SELECT * FROM runner_bot_jobs
         WHERE bot_message_id = ? AND status IN ('queued', 'claimed', 'running', 'stop_requested')
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(messageId) as RunnerBotJobRow | undefined;
    return row ? mapRunnerBotJobRow(row) : null;
  }

  setWorkspaceTaskActiveJob(
    taskId: string,
    jobId: string,
    sourceProjectDir?: string | null,
  ): void {
    const nowIso = new Date().toISOString();
    if (sourceProjectDir !== undefined) {
      this.db
        .prepare(
          "UPDATE workspace_tasks SET active_job_id = ?, source_project_dir = ?, updated_at = ? WHERE task_id = ?",
        )
        .run(jobId, sourceProjectDir, nowIso, taskId);
      return;
    }
    this.db
      .prepare(
        "UPDATE workspace_tasks SET active_job_id = ?, updated_at = ? WHERE task_id = ?",
      )
      .run(jobId, nowIso, taskId);
  }

  buildPatchManifestForTask(taskId: string): readonly PatchManifestEntry[] {
    const task = this.getWorkspaceTask(taskId);
    const entries: PatchManifestEntry[] = [];
    for (const art of task.artifacts) {
      if (
        art.change_kind === "added" ||
        art.change_kind === "modified" ||
        art.change_kind === "deleted"
      ) {
        entries.push(
          Object.freeze({
            relative_path: art.filename,
            change_kind: art.change_kind,
            base_sha256: art.base_sha256,
            next_sha256: art.next_sha256,
            content: art.content,
            base_content: art.base_content,
          }),
        );
      }
    }
    return Object.freeze(entries);
  }

  beginWorkspaceTaskDiskApply(params: {
    readonly taskId: string;
    readonly actorId: string;
  }): {
    readonly task: WorkspaceTaskView;
    readonly job: RunnerBotJobView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    if (current.status !== "waiting_approval") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" is in status "${current.status}" and cannot be approved.`,
      );
    }
    const sourceDir = current.source_project_dir ?? null;
    if (!sourceDir) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Task "${params.taskId}" has no bound source_project_dir.`,
      );
    }
    const manifest = this.buildPatchManifestForTask(params.taskId);
    if (manifest.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" has no file changes eligible for disk write-back.`,
      );
    }

    const botRow = this.requireActorRowById(current.assigned_bot_actor_id);
    const oarFamily: OarRuntimeFamily =
      botRow.oar_runtime_family ?? "antigravity";
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "info",
          message: `${actor.display_name} (@${actor.handle}) 已批准变更，已下发本机 Runner 执行基线 SHA-256 校验并写入本地工程目录。`,
        },
      ];

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET apply_status = 'applying',
               apply_error = NULL,
               summary = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          "已批准变更，正在由本机 Runner 校验基线 SHA-256 并安全写入本地目录...",
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      const job = this.enqueueRunnerBotJob({
        jobKind: "apply_changes",
        taskId: current.task_id,
        threadId: current.thread_id,
        botActorId: botRow.actor_id,
        botHandle: botRow.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "managed_workspace",
        prompt: `apply_changes for ${current.task_id} (v${String(current.revision ?? 1)})`,
        sourceProjectDir: sourceDir,
        targetAttemptId: current.active_job_id ?? null,
        expectedDiffSha256: current.diff_sha256 ?? null,
        patchManifestJson: JSON.stringify(manifest),
      });

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);
      return Object.freeze({ task: updatedTask, job, memberActorIds });
    });
  }

  beginWorkspaceTaskRollback(params: {
    readonly taskId: string;
    readonly actorId: string;
  }): {
    readonly task: WorkspaceTaskView;
    readonly job: RunnerBotJobView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    if ((current.apply_status ?? "not_applicable") !== "applied") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" cannot be rolled back from apply_status "${current.apply_status ?? "not_applicable"}".`,
      );
    }
    const sourceDir = current.source_project_dir ?? null;
    if (!sourceDir) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Task "${params.taskId}" has no bound source_project_dir to roll back.`,
      );
    }
    const manifest = this.buildPatchManifestForTask(params.taskId);
    if (manifest.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" has no recorded patch manifest to roll back.`,
      );
    }

    const botRow = this.requireActorRowById(current.assigned_bot_actor_id);
    const oarFamily: OarRuntimeFamily =
      botRow.oar_runtime_family ?? "antigravity";
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "info",
          message: `${actor.display_name} (@${actor.handle}) 发起了本地变更安全回滚，等待本机 Runner 校验哈希并恢复原文件。`,
        },
      ];

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET apply_status = 'applying',
               apply_error = NULL,
               summary = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          "正在由本机 Runner 校验文件哈希并安全回滚本地工程目录变更...",
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      const job = this.enqueueRunnerBotJob({
        jobKind: "rollback_changes",
        taskId: current.task_id,
        threadId: current.thread_id,
        botActorId: botRow.actor_id,
        botHandle: botRow.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "managed_workspace",
        prompt: `rollback_changes for ${current.task_id} (v${String(current.revision ?? 1)})`,
        sourceProjectDir: sourceDir,
        targetAttemptId: current.active_job_id ?? null,
        expectedDiffSha256: current.diff_sha256 ?? null,
        patchManifestJson: JSON.stringify(manifest),
      });

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);
      return Object.freeze({ task: updatedTask, job, memberActorIds });
    });
  }

  rollbackWorkspaceTaskToRevision(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly targetRevision?: number;
  }): {
    readonly task: WorkspaceTaskView;
    readonly target_revision: number;
    readonly refreshedMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    if (
      current.status === "queued" ||
      current.status === "running" ||
      current.status === "stop_requested" ||
      current.apply_status === "applying"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" is currently in status "${current.status}" and cannot be rolled back.`,
      );
    }

    const currentTask = this.hydrateWorkspaceTaskRow(current);
    const currentRevision = currentTask.revision;
    const requestedTarget =
      params.targetRevision !== undefined
        ? Math.floor(params.targetRevision)
        : currentRevision - 1;
    if (
      !Number.isInteger(requestedTarget) ||
      requestedTarget < 1 ||
      requestedTarget >= currentRevision
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `目标回滚版本 v${String(requestedTarget)} 无效，当前版本为 v${String(currentRevision)}。`,
      );
    }

    const historyList = currentTask.revision_history ?? [];
    let targetSnapshot = historyList.find(
      (s) => s.revision === requestedTarget,
    );
    if (!targetSnapshot || targetSnapshot.artifacts.length === 0) {
      const dbArtifacts = this.getHydratedArtifactsForRevision(
        params.taskId,
        requestedTarget,
      );
      if (dbArtifacts.length > 0) {
        targetSnapshot = {
          revision: requestedTarget,
          summary: dbArtifacts[0]?.summary ?? `v${String(requestedTarget)} 快照`,
          artifacts: dbArtifacts,
          updated_at: dbArtifacts[0]?.created_at ?? current.updated_at,
        };
      }
    }
    if (!targetSnapshot || targetSnapshot.artifacts.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `未找到任务 "${params.taskId}" 的 v${String(requestedTarget)} 版本快照。`,
      );
    }

    const resolvedSnapshot = targetSnapshot;
    const nextRevision = currentRevision + 1;
    const nowIso = new Date().toISOString();
    const rollbackSummary = `已回滚恢复至 v${String(requestedTarget)} 版本快照`;

    return this.runInTransaction(() => {
      const currentMeta = safeJsonParse<StoredDeliverableMeta>(
        current.deliverable_meta_json,
        {},
      );
      let nextHistory = currentMeta.revision_history ?? historyList;
      if (
        currentTask.artifacts.length > 0 &&
        !nextHistory.some((h) => h.revision === currentRevision)
      ) {
        nextHistory = this.upsertRevisionHistorySnapshot(nextHistory, {
          revision: currentRevision,
          summary: currentTask.summary,
          artifacts: currentTask.artifacts,
          ...(currentTask.variant_candidates &&
          currentTask.variant_candidates.length > 0
            ? { variant_candidates: currentTask.variant_candidates }
            : {}),
          updated_at: currentTask.updated_at,
        });
      }

      const prevPrimaryByName = new Map<string, WorkspaceArtifactView>();
      for (const a of currentTask.artifacts) {
        prevPrimaryByName.set(a.filename, a);
      }

      const restoredArtifactViews: WorkspaceArtifactView[] = [];
      const insertArt = this.db.prepare(
        `INSERT INTO workspace_artifacts (
           artifact_id, task_id, revision, filename, language, content, unified_diff,
           summary, change_kind, base_sha256, next_sha256, base_content, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const srcArt of resolvedSnapshot.artifacts) {
        const prevMatch =
          prevPrimaryByName.get(srcArt.filename) ?? currentTask.artifacts[0];
        const diff = buildSimpleUnifiedDiff(
          srcArt.filename,
          prevMatch?.content ?? "",
          srcArt.content,
        );
        const artId = `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        const unifiedDiff = diff && diff.trim().length > 0 ? diff : null;
        const baseSha = prevMatch ? sha256HexUtf8(prevMatch.content) : null;
        const nextSha = sha256HexUtf8(srcArt.content);
        insertArt.run(
          artId,
          params.taskId,
          nextRevision,
          srcArt.filename,
          srcArt.language,
          srcArt.content,
          unifiedDiff,
          rollbackSummary,
          "modified",
          baseSha,
          nextSha,
          prevMatch?.content ?? null,
          nowIso,
        );
        restoredArtifactViews.push(
          Object.freeze({
            artifact_id: artId,
            task_id: params.taskId,
            revision: nextRevision,
            filename: srcArt.filename,
            language: srcArt.language,
            content: srcArt.content,
            unified_diff: unifiedDiff,
            summary: rollbackSummary,
            change_kind: "modified",
            base_sha256: baseSha,
            next_sha256: nextSha,
            base_content: prevMatch?.content ?? null,
            created_at: nowIso,
          }),
        );
      }

      const restoredVariants =
        resolvedSnapshot.variant_candidates !== undefined
          ? [...resolvedSnapshot.variant_candidates]
          : currentMeta.variant_candidates;

      nextHistory = this.upsertRevisionHistorySnapshot(nextHistory, {
        revision: nextRevision,
        summary: rollbackSummary,
        artifacts: Object.freeze(restoredArtifactViews),
        ...(restoredVariants && restoredVariants.length > 0
          ? { variant_candidates: restoredVariants }
          : {}),
        updated_at: nowIso,
      });

      const nextMeta: StoredDeliverableMeta = {
        ...currentMeta,
        ...(restoredVariants !== undefined
          ? { variant_candidates: restoredVariants }
          : {}),
        revision_history: nextHistory,
      };

      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "success",
          message: `${actor.display_name} (@${actor.handle}) ${rollbackSummary}（从 v${String(currentRevision)} 生成 v${String(nextRevision)}）。`,
        },
      ];

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET revision = ?,
               status = 'delivered',
               status_label_zh = ?,
               summary = ?,
               needs_user_decision = 0,
               pending_decision_summary = NULL,
               previous_artifacts_json = ?,
               deliverable_meta_json = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextRevision,
          WORKSPACE_TASK_STATUS_LABELS.delivered,
          rollbackSummary,
          JSON.stringify(currentTask.artifacts),
          JSON.stringify(nextMeta),
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      this.ledger.invalidateActiveApprovalsForTask({
        taskId: params.taskId,
        reason: `workspace_task_rolled_back_v${String(currentRevision)}_to_v${String(requestedTarget)}_as_v${String(nextRevision)}`,
      });

      const latestBotMsgRow = this.db
        .prepare(
          `SELECT * FROM im_messages
           WHERE task_id = ?
           ORDER BY seq DESC
           LIMIT 1`,
        )
        .get(params.taskId) as MessageRow | undefined;

      if (latestBotMsgRow && restoredArtifactViews.length > 0) {
        const nextAttachments: PlatformMessageAttachment[] =
          restoredArtifactViews.map((a) => ({
            kind:
              a.language === "markdown" || a.language === "text"
                ? "doc"
                : "code",
            title: a.summary || a.filename,
            filename: a.filename,
            language: a.language,
            content: a.content,
            ...(a.unified_diff ? { unified_diff: a.unified_diff } : {}),
          }));
        const nextAttachmentsJson = JSON.stringify(nextAttachments);
        this.db
          .prepare(
            "UPDATE im_messages SET attachments_json = ?, updated_at = ? WHERE message_id = ?",
          )
          .run(nextAttachmentsJson, nowIso, latestBotMsgRow.message_id);
        this.syncMessageFtsIndex({
          messageId: latestBotMsgRow.message_id,
          threadId: latestBotMsgRow.thread_id,
          body: latestBotMsgRow.body,
          attachmentsJson: nextAttachmentsJson,
          retractedAt: latestBotMsgRow.retracted_at ?? null,
          streamingState: latestBotMsgRow.streaming_state,
        });
      }

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const refreshedMessage = this.findLatestBotMessageForTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);
      return Object.freeze({
        task: updatedTask,
        target_revision: requestedTarget,
        refreshedMessage,
        memberActorIds,
      });
    });
  }

  private assertCanReopenAcceptedWorkspaceTask(
    current: WorkspaceTaskRow,
    actor: ActorRow,
  ): void {
    if (current.requested_by_actor_id === actor.actor_id) {
      return;
    }
    const requestedBy = this.mapActorRow(
      this.requireActorRowById(current.requested_by_actor_id),
    );
    const assignedBot = this.mapActorRow(
      this.requireActorRowById(current.assigned_bot_actor_id),
    );
    const authority = this.resolveWorkspaceTaskAuthorityInternal(
      current,
      requestedBy,
      assignedBot,
    );
    if (
      authority.authorityOwnerActorId === actor.actor_id ||
      authority.authorityOwnerHandle.toLowerCase() === actor.handle.toLowerCase()
    ) {
      return;
    }
    if (current.thread_id !== null) {
      const member = this.getMemberRow(current.thread_id, actor.actor_id);
      if (member !== null && (member.role === "owner" || member.role === "admin")) {
        return;
      }
    }
    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `仅任务发起人、负责人 @${authority.authorityOwnerHandle} 或群主/管理员可重新开启已验收的交付版本。`,
    );
  }

  reopenWorkspaceTask(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly reason?: string;
  }): {
    readonly task: WorkspaceTaskView;
    readonly memberActorIds: readonly string[] | null;
  } {
    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    if (current.status !== "accepted") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" is in status "${current.status}" and can only be reopened from "accepted".`,
      );
    }
    this.assertCanReopenAcceptedWorkspaceTask(current, actor);

    const prevTask = this.hydrateWorkspaceTaskRow(current);
    const prevRevision = prevTask.revision;
    const nextRevision = prevRevision + 1;
    const nowIso = new Date().toISOString();
    const reopenAudit =
      params.reason && params.reason.trim().length > 0
        ? `已基于已验收版本开启新一轮修订：${truncatePreview(params.reason.trim(), 160)}`
        : "已基于已验收版本开启新一轮修订";

    return this.runInTransaction(() => {
      const currentMeta = safeJsonParse<StoredDeliverableMeta>(
        current.deliverable_meta_json,
        {},
      );
      let nextHistory = currentMeta.revision_history ?? prevTask.revision_history ?? [];
      if (
        prevTask.artifacts.length > 0 &&
        !nextHistory.some((h) => h.revision === prevRevision)
      ) {
        nextHistory = this.upsertRevisionHistorySnapshot(nextHistory, {
          revision: prevRevision,
          summary: prevTask.summary,
          artifacts: prevTask.artifacts,
          ...(prevTask.variant_candidates &&
          prevTask.variant_candidates.length > 0
            ? { variant_candidates: prevTask.variant_candidates }
            : {}),
          updated_at: prevTask.updated_at,
        });
      }

      const clonedArtifactViews: WorkspaceArtifactView[] = [];
      const insertArt = this.db.prepare(
        `INSERT INTO workspace_artifacts (
           artifact_id, task_id, revision, filename, language, content, unified_diff,
           summary, change_kind, base_sha256, next_sha256, base_content, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const srcArt of prevTask.artifacts) {
        const artId = `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        const contentSha = sha256HexUtf8(srcArt.content);
        insertArt.run(
          artId,
          params.taskId,
          nextRevision,
          srcArt.filename,
          srcArt.language,
          srcArt.content,
          null,
          reopenAudit,
          "modified",
          contentSha,
          contentSha,
          srcArt.content,
          nowIso,
        );
        clonedArtifactViews.push(
          Object.freeze({
            artifact_id: artId,
            task_id: params.taskId,
            revision: nextRevision,
            filename: srcArt.filename,
            language: srcArt.language,
            content: srcArt.content,
            unified_diff: null,
            summary: reopenAudit,
            change_kind: "modified",
            base_sha256: contentSha,
            next_sha256: contentSha,
            base_content: srcArt.content,
            created_at: nowIso,
          }),
        );
      }

      nextHistory = this.upsertRevisionHistorySnapshot(nextHistory, {
        revision: nextRevision,
        summary: reopenAudit,
        artifacts: Object.freeze(clonedArtifactViews),
        ...(prevTask.variant_candidates &&
        prevTask.variant_candidates.length > 0
          ? { variant_candidates: prevTask.variant_candidates }
          : {}),
        updated_at: nowIso,
      });

      const nextMeta: StoredDeliverableMeta = {
        ...currentMeta,
        revision_history: nextHistory,
      };
      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        {
          timestamp: nowIso,
          level: "info",
          message: `${actor.display_name} (@${actor.handle}) ${reopenAudit}（v${String(prevRevision)} → v${String(nextRevision)}）。`,
        },
      ];

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET revision = ?,
               status = 'delivered',
               status_label_zh = ?,
               summary = ?,
               needs_user_decision = 0,
               pending_decision_summary = NULL,
               previous_artifacts_json = ?,
               deliverable_meta_json = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextRevision,
          WORKSPACE_TASK_STATUS_LABELS.delivered,
          reopenAudit,
          JSON.stringify(prevTask.artifacts),
          JSON.stringify(nextMeta),
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      this.ledger.invalidateActiveApprovalsForTask({
        taskId: params.taskId,
        reason: `workspace_task_reopened_v${String(prevRevision)}_to_v${String(nextRevision)}`,
      });

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);
      return Object.freeze({
        task: updatedTask,
        memberActorIds,
      });
    });
  }

  beginWorkspaceTaskRevision(params: {
    readonly taskId: string;
    readonly actorId: string;
    readonly feedback: string;
    readonly annotations?: readonly ArtifactAnnotationItem[];
    readonly skipInsertingUserMessage?: boolean;
    readonly reopenAccepted?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly revisionMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
    readonly prevRevision: number;
    readonly prevArtifacts: readonly WorkspaceArtifactView[];
    readonly prevApplyStatus: WorkspaceApplyStatus;
    readonly prevPatchManifest: readonly PatchManifestEntry[];
    readonly annotations: readonly ArtifactAnnotationItem[];
    readonly effectiveFeedback: string;
  } {
    const normalizedAnnotations = parseArtifactAnnotations(
      params.annotations ?? [],
    );
    const rawFeedback = params.feedback.trim();
    const cleanFeedback =
      rawFeedback.length > 0
        ? rawFeedback
        : synthesizeFeedbackFromAnnotations(normalizedAnnotations);
    if (cleanFeedback.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Revision request requires a non-empty "feedback" or "annotations".',
      );
    }

    const actor = this.requireActorRowById(params.actorId);
    this.assertCanControlWorkspaceTask(params.taskId, params.actorId);
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(params.taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${params.taskId}" not found.`,
      );
    }
    const reopenedFromAccepted =
      current.status === "accepted" && params.reopenAccepted === true;
    if (reopenedFromAccepted) {
      this.assertCanReopenAcceptedWorkspaceTask(current, actor);
    }
    if (
      current.status === "queued" ||
      current.status === "running" ||
      current.status === "stop_requested" ||
      (current.status === "accepted" && !reopenedFromAccepted) ||
      current.apply_status === "applying"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `Task "${params.taskId}" is in status "${current.status}" (apply_status="${current.apply_status ?? "not_applicable"}") and cannot start a new revision.`,
      );
    }

    const prevTask = this.hydrateWorkspaceTaskRow(current);
    const prevRevision = prevTask.revision;
    const prevArtifacts = prevTask.artifacts;
    const prevApplyStatus = prevTask.apply_status;
    const prevPatchManifest = this.buildPatchManifestForTask(params.taskId);
    const prevBotMessage = this.findLatestBotMessageForTask(params.taskId);

    const botRow = this.requireActorRowById(current.assigned_bot_actor_id);
    const nextRevision = prevRevision + 1;
    const nextStatus: WorkspaceTaskStatus =
      botRow.bot_engine === "cloud_api" ? "running" : "queued";
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
      const nextLogs: WorkspaceTaskLogEntry[] = [
        ...logs,
        ...(reopenedFromAccepted
          ? [
              {
                timestamp: nowIso,
                level: "info" as const,
                message: `${actor.display_name} (@${actor.handle}) 已基于已验收版本开启新一轮修订（v${String(prevRevision)} → v${String(nextRevision)}）。`,
              },
            ]
          : []),
        {
          timestamp: nowIso,
          level: "info",
          message: `${actor.display_name} (@${actor.handle}) 针对 v${String(prevRevision)} 提出返工修订意见，进入 v${String(nextRevision)}：${truncatePreview(cleanFeedback, 160)}`,
        },
      ];

      const existingMetaForRev = safeJsonParse<StoredDeliverableMeta>(
        current.deliverable_meta_json,
        {},
      );
      const preservedHistory =
        prevArtifacts.length > 0 &&
        !(existingMetaForRev.revision_history ?? []).some(
          (h) => h.revision === prevRevision,
        )
          ? this.upsertRevisionHistorySnapshot(
              existingMetaForRev.revision_history,
              {
                revision: prevRevision,
                summary: prevTask.summary,
                artifacts: prevArtifacts,
                ...(prevTask.variant_candidates &&
                prevTask.variant_candidates.length > 0
                  ? { variant_candidates: prevTask.variant_candidates }
                  : {}),
                updated_at: prevTask.updated_at,
              },
            )
          : existingMetaForRev.revision_history;
      const metaWithPrevHistory: StoredDeliverableMeta = {
        ...existingMetaForRev,
        ...(preservedHistory !== undefined
          ? { revision_history: preservedHistory }
          : {}),
      };

      this.db
        .prepare(
          `UPDATE workspace_tasks
           SET revision = ?,
               status = ?,
               status_label_zh = ?,
               summary = ?,
               needs_user_decision = 0,
               pending_decision_summary = NULL,
               diff_sha256 = NULL,
               apply_status = 'not_applicable',
               apply_error = NULL,
               applied_paths_json = '[]',
               applied_at = NULL,
               previous_artifacts_json = ?,
               last_annotations_json = ?,
               deliverable_meta_json = ?,
               logs_json = ?,
               updated_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextRevision,
          nextStatus,
          WORKSPACE_TASK_STATUS_LABELS[nextStatus],
          `正在根据修订意见生成 v${String(nextRevision)} 产物与变更 Diff...`,
          JSON.stringify(prevArtifacts),
          JSON.stringify(normalizedAnnotations),
          JSON.stringify(metaWithPrevHistory),
          JSON.stringify(nextLogs),
          nowIso,
          params.taskId,
        );

      // BC05: Revising task v1 -> v2 immediately invalidates any prior version-pinned approvals
      this.ledger.invalidateActiveApprovalsForTask({
        taskId: params.taskId,
        reason: `workspace_task_revised_v${String(prevRevision)}_to_v${String(nextRevision)}`,
      });

      let revisionMessage: PlatformMessageView | null = null;
      if (current.thread_id && params.skipInsertingUserMessage !== true) {
        const body = `🔄 针对任务「${current.title}」(v${String(prevRevision)}) 提出修订要求：${cleanFeedback}`;
        const inserted = this.insertMessageInternal({
          threadId: current.thread_id,
          senderActorId: params.actorId,
          messageKind: "text",
          body,
          replyToMessageId: prevBotMessage?.message_id ?? null,
          createdAt: nowIso,
        });
        revisionMessage = inserted.message;
      }

      const updatedTask = this.getWorkspaceTask(params.taskId);
      const memberActorIds = this.getTaskEventTargetActorIds(updatedTask);

      return Object.freeze({
        task: updatedTask,
        revisionMessage,
        memberActorIds,
        prevRevision,
        prevArtifacts,
        prevApplyStatus,
        prevPatchManifest,
        annotations: normalizedAnnotations,
        effectiveFeedback: cleanFeedback,
      });
    });
  }

  stopWorkspaceTaskDirectly(params: {
    readonly taskId?: string | null;
    readonly messageId?: string | null;
    readonly partialText?: string | null;
    readonly summary?: string;
    readonly stopMarker?: string;
    readonly rejectTerminal?: boolean;
  }): {
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const nowIso = new Date().toISOString();
    const stopSummary = params.summary ?? "已手动停止执行。";

    return this.runInTransaction(() => {
      let task: WorkspaceTaskView | null = null;
      let threadId: string | null = null;
      let ownerActorId: string | null = null;
      if (params.taskId) {
        const current = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(params.taskId) as WorkspaceTaskRow | undefined;
        if (current) {
          if (
            params.rejectTerminal === true &&
            (current.status === "accepted" ||
              current.status === "delivered" ||
              current.status === "failed" ||
              current.status === "stopped")
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.POLICY_VIOLATION,
              409,
              `Task "${params.taskId}" is already in terminal status "${current.status}" and cannot be stopped.`,
            );
          }
          threadId = current.thread_id;
          ownerActorId = current.requested_by_actor_id;
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            current.logs_json,
            [],
          );
          const nextLogs: WorkspaceTaskLogEntry[] = [
            ...logs,
            { timestamp: nowIso, level: "warn", message: stopSummary },
          ];
          this.db
            .prepare(
              `UPDATE workspace_tasks
               SET status = 'stopped',
                   status_label_zh = ?,
                   summary = ?,
                   needs_user_decision = 0,
                   pending_decision_summary = NULL,
                   logs_json = ?,
                   updated_at = ?
               WHERE task_id = ?`,
            )
            .run(
              WORKSPACE_TASK_STATUS_LABELS.stopped,
              stopSummary,
              JSON.stringify(nextLogs),
              nowIso,
              params.taskId,
            );
          task = this.getWorkspaceTask(params.taskId);
        }
      }

      const targetMsgId =
        params.messageId ??
        (params.taskId
          ? (this.findLatestBotMessageForTask(params.taskId)?.message_id ?? null)
          : null);

      let message: PlatformMessageView | null = null;
      let memberActorIds: readonly string[] | null = threadId
        ? this.getThreadMemberActorIds(threadId)
        : ownerActorId
          ? Object.freeze([ownerActorId])
          : null;

      if (targetMsgId) {
        const msgRow = this.db
          .prepare("SELECT * FROM im_messages WHERE message_id = ?")
          .get(targetMsgId) as MessageRow | undefined;
        if (msgRow) {
          const baseText =
            params.partialText !== undefined &&
            params.partialText !== null &&
            params.partialText.trim().length > 0
              ? redactSensitiveDiagnostics(params.partialText)
              : msgRow.body;
          const stoppedBody = this.appendStoppedMarker(
            baseText,
            params.stopMarker,
          );
          const updated = this.updateMessageStreaming({
            messageId: targetMsgId,
            body: stoppedBody,
            streamingState: "final",
          });
          message = updated.message;
          memberActorIds = updated.memberActorIds;
        }
      }

      return Object.freeze({ task, message, memberActorIds });
    });
  }

  failWorkspaceTask(taskId: string, errorMessage: string): WorkspaceTaskView {
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    const safeErr = redactSensitiveDiagnostics(errorMessage).slice(0, 600);
    const nowIso = new Date().toISOString();
    const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(current.logs_json, []);
    const nextLogs: WorkspaceTaskLogEntry[] = [
      ...logs,
      {
        timestamp: nowIso,
        level: "error",
        message: safeErr,
      },
    ];
    this.db
      .prepare(
        `UPDATE workspace_tasks
         SET status = 'failed', status_label_zh = ?, summary = ?,
             needs_user_decision = 0, pending_decision_summary = NULL,
             logs_json = ?, updated_at = ?
         WHERE task_id = ?`,
      )
      .run(
        WORKSPACE_TASK_STATUS_LABELS.failed,
        safeErr,
        JSON.stringify(nextLogs),
        nowIso,
        taskId,
      );
    return this.getWorkspaceTask(taskId);
  }

  // ─── Runner Bot Jobs Queue (`local_oar` Control Plane) ───────────────────

  enqueueRunnerBotJob(params: {
    readonly jobKind?: RunnerBotJobKind;
    readonly taskId?: string | null;
    readonly threadId?: string | null;
    readonly botMessageId?: string | null;
    readonly targetCommentPostId?: string | null;
    readonly parentCommentId?: string | null;
    readonly botActorId: string;
    readonly botHandle: string;
    readonly oarRuntimeFamily: OarRuntimeFamily;
    readonly permissionProfile: PlatformPermissionProfile;
    readonly prompt: string;
    readonly sourceProjectDir?: string | null;
    readonly targetAttemptId?: string | null;
    readonly expectedDiffSha256?: string | null;
    readonly patchManifestJson?: string | null;
    readonly inputFilesJson?: string | null;
    readonly delegationDepth?: number;
    readonly reviewId?: string | null;
    readonly ownerActorId?: string | null;
    readonly targetDeviceId?: string | null;
  }): RunnerBotJobView {
    const jobId = `rjob_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const nowIso = new Date().toISOString();
    const jobKind: RunnerBotJobKind = params.jobKind ?? "execute";
    const reviewId = params.reviewId ?? null;
    const rawDepth =
      reviewId !== null ? 1 : (params.delegationDepth ?? 0);
    if (rawDepth < 0 || rawDepth > 1) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        400,
        `Delegation depth ${String(rawDepth)} exceeds hard cap max_depth = 1.`,
      );
    }
    // Hard security invariant: depth=1 review jobs ALWAYS run read_only_probe and NEVER create chat spam bubbles
    const effectivePermissionProfile: PlatformPermissionProfile =
      reviewId !== null ? "read_only_probe" : params.permissionProfile;
    const effectiveBotMessageId =
      reviewId !== null ? null : (params.botMessageId ?? null);

    let resolvedOwnerActorId: string | null = params.ownerActorId?.trim() || null;
    let resolvedTargetDeviceId: string | null =
      params.targetDeviceId?.trim() || null;
    if (resolvedOwnerActorId === null && params.taskId) {
      const taskRow = this.db
        .prepare(
          "SELECT requested_by_actor_id FROM workspace_tasks WHERE task_id = ?",
        )
        .get(params.taskId) as
        | { readonly requested_by_actor_id: string }
        | undefined;
      if (taskRow) {
        resolvedOwnerActorId = taskRow.requested_by_actor_id;
      }
    }
    if (resolvedTargetDeviceId === null && params.taskId) {
      const ledgerRow = this.db
        .prepare(
          "SELECT target_device_id FROM bc_ledger_tasks WHERE task_id = ? OR workspace_task_id = ? LIMIT 1",
        )
        .get(params.taskId, params.taskId) as
        | { readonly target_device_id: string | null }
        | undefined;
      if (ledgerRow?.target_device_id) {
        resolvedTargetDeviceId = ledgerRow.target_device_id;
      }
    }
    if (resolvedOwnerActorId === null) {
      const botRow = this.getActorRowById(params.botActorId);
      if (botRow?.owner_actor_id) {
        resolvedOwnerActorId = botRow.owner_actor_id;
      }
    }

    this.db
      .prepare(
        `INSERT INTO runner_bot_jobs (
           job_id, job_kind, task_id, thread_id, bot_message_id,
           target_comment_post_id, parent_comment_id,
           bot_actor_id, bot_handle, oar_runtime_family, permission_profile,
           prompt, source_project_dir, target_attempt_id, expected_diff_sha256,
           patch_manifest_json, input_files_json, delegation_depth, review_id,
           status, claimed_by_device_id, owner_actor_id, target_device_id,
           error_message, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?, NULL, ?, ?)`,
      )
      .run(
        jobId,
        jobKind,
        params.taskId ?? null,
        params.threadId ?? null,
        effectiveBotMessageId,
        params.targetCommentPostId ?? null,
        params.parentCommentId ?? null,
        params.botActorId,
        params.botHandle,
        params.oarRuntimeFamily,
        effectivePermissionProfile,
        params.prompt,
        params.sourceProjectDir ?? null,
        params.targetAttemptId ?? null,
        params.expectedDiffSha256 ?? null,
        params.patchManifestJson ?? null,
        params.inputFilesJson ?? "[]",
        rawDepth,
        reviewId,
        resolvedOwnerActorId,
        resolvedTargetDeviceId,
        nowIso,
        nowIso,
      );

    if (reviewId !== null) {
      this.db
        .prepare(
          "UPDATE workspace_task_reviews SET job_id = ?, updated_at = ? WHERE review_id = ?",
        )
        .run(jobId, nowIso, reviewId);
    } else if (jobKind === "execute" && params.taskId) {
      this.setWorkspaceTaskActiveJob(
        params.taskId,
        jobId,
        params.sourceProjectDir ?? undefined,
      );
    }

    return this.requireRunnerBotJob(jobId);
  }

  getRunnerBotJob(jobId: string): RunnerBotJobView {
    return this.requireRunnerBotJob(jobId);
  }

  listStopRequestedJobIds(deviceId?: string): readonly string[] {
    const rows = deviceId
      ? (this.db
          .prepare(
            "SELECT job_id FROM runner_bot_jobs WHERE status = 'stop_requested' AND claimed_by_device_id = ? ORDER BY updated_at ASC",
          )
          .all(deviceId) as { readonly job_id: string }[])
      : (this.db
          .prepare(
            "SELECT job_id FROM runner_bot_jobs WHERE status = 'stop_requested' ORDER BY updated_at ASC",
          )
          .all() as { readonly job_id: string }[]);
    return Object.freeze(rows.map((r) => r.job_id));
  }

  private requireRunnerBotJob(jobId: string): RunnerBotJobView {
    const row = this.db
      .prepare("SELECT * FROM runner_bot_jobs WHERE job_id = ?")
      .get(jobId) as RunnerBotJobRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Runner bot job "${jobId}" not found.`,
      );
    }
    return mapRunnerBotJobRow(row);
  }

  private mapTaskScopedGrantRow(
    row: PlatformTaskScopedGrantRow,
  ): PlatformTaskScopedGrantView {
    return Object.freeze({
      grant_id: row.grant_id,
      job_id: row.job_id,
      task_id: row.task_id,
      thread_id: row.thread_id,
      device_id: row.device_id,
      permission_profile: row.permission_profile,
      allowed_upload_ids: Object.freeze(
        safeJsonParse<string[]>(row.allowed_upload_ids_json, []),
      ),
      token_sha256: row.token_sha256,
      expires_at: row.expires_at,
      revoked_at: row.revoked_at,
      created_at: row.created_at,
    });
  }

  private revokeUploadIdFromActiveGrants(uploadId: string): void {
    const activeRows = this.db
      .prepare(
        `SELECT grant_id, allowed_upload_ids_json
         FROM platform_task_scoped_grants
         WHERE revoked_at IS NULL AND allowed_upload_ids_json LIKE ?`,
      )
      .all(`%${uploadId}%`) as unknown as {
      readonly grant_id: string;
      readonly allowed_upload_ids_json: string;
    }[];

    for (const grant of activeRows) {
      const ids = safeJsonParse<string[]>(grant.allowed_upload_ids_json, []);
      if (!ids.includes(uploadId)) {
        continue;
      }
      const nextIds = ids.filter((id) => id !== uploadId);
      this.db
        .prepare(
          `UPDATE platform_task_scoped_grants
           SET allowed_upload_ids_json = ?
           WHERE grant_id = ?`,
        )
        .run(JSON.stringify(nextIds), grant.grant_id);
    }
  }

  issueTaskScopedGrantForJob(params: {
    readonly jobId: string;
    readonly taskId: string | null;
    readonly threadId: string | null;
    readonly deviceId: string;
    readonly permissionProfile: PlatformPermissionProfile;
    readonly allowedUploadIds: readonly string[];
    readonly ttlMs?: number;
  }): {
    readonly grant: PlatformTaskScopedGrantView;
    readonly raw_token: string;
  } {
    const ttlMs =
      typeof params.ttlMs === "number" && Number.isFinite(params.ttlMs)
        ? Math.max(1, Math.trunc(params.ttlMs))
        : DEFAULT_PLATFORM_TASK_GRANT_TTL_MS;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const grantId = `pgrant_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const rawToken = `${PLATFORM_TASK_GRANT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const tokenSha256 = createHash("sha256").update(rawToken, "utf8").digest("hex");
    const uniqueUploadIds = Array.from(
      new Set(
        params.allowedUploadIds
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    );

    this.db
      .prepare(
        `INSERT INTO platform_task_scoped_grants (
           grant_id, job_id, task_id, thread_id, device_id,
           permission_profile, allowed_upload_ids_json,
           token_sha256, expires_at, revoked_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        grantId,
        params.jobId,
        params.taskId,
        params.threadId,
        params.deviceId,
        params.permissionProfile,
        JSON.stringify(uniqueUploadIds),
        tokenSha256,
        expiresAt,
        createdAt,
      );

    const row = this.db
      .prepare("SELECT * FROM platform_task_scoped_grants WHERE grant_id = ?")
      .get(grantId) as unknown as PlatformTaskScopedGrantRow;
    return Object.freeze({
      grant: this.mapTaskScopedGrantRow(row),
      raw_token: rawToken,
    });
  }

  verifyTaskScopedGrant(params: {
    readonly rawToken: string;
    readonly expectedJobId: string;
    readonly requiredUploadId?: string;
    readonly nowMs?: number;
  }): PlatformTaskScopedGrantView {
    const trimmed = params.rawToken.trim();
    if (!isPlatformTaskScopedGrantToken(trimmed)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Invalid task-scoped grant token format.",
      );
    }
    const tokenSha256 = createHash("sha256").update(trimmed, "utf8").digest("hex");
    const row = this.db
      .prepare(
        "SELECT * FROM platform_task_scoped_grants WHERE token_sha256 = ?",
      )
      .get(tokenSha256) as unknown as PlatformTaskScopedGrantRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Unknown task-scoped grant token.",
      );
    }
    if (row.revoked_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Task-scoped grant token has been revoked.",
      );
    }
    const nowMs = params.nowMs ?? Date.now();
    if (nowMs >= Date.parse(row.expires_at)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Task-scoped grant token has expired.",
      );
    }
    if (row.job_id !== params.expectedJobId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Task-scoped grant token is bound to job "${row.job_id}", not "${params.expectedJobId}".`,
      );
    }
    const jobRow = this.db
      .prepare("SELECT status FROM runner_bot_jobs WHERE job_id = ?")
      .get(row.job_id) as { readonly status: RunnerBotJobStatus } | undefined;
    if (
      !jobRow ||
      jobRow.status === "stopped" ||
      jobRow.status === "completed" ||
      jobRow.status === "failed"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Task-scoped grant token is no longer active because its job has terminated.",
      );
    }
    const grant = this.mapTaskScopedGrantRow(row);
    if (
      params.requiredUploadId !== undefined &&
      !grant.allowed_upload_ids.includes(params.requiredUploadId)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Upload "${params.requiredUploadId}" is outside the authorized input manifest for job "${params.expectedJobId}".`,
      );
    }
    return grant;
  }

  hasIssuedGrantForJob(jobId: string): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS ok FROM platform_task_scoped_grants WHERE job_id = ? LIMIT 1",
      )
      .get(jobId) as { readonly ok: number } | undefined;
    return row !== undefined;
  }

  revokeTaskScopedGrantsForJob(jobId: string): number {
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE platform_task_scoped_grants
         SET revoked_at = ?
         WHERE job_id = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, jobId);
    return Number(res.changes ?? 0);
  }

  listTaskScopedGrantsForJob(
    jobId: string,
  ): readonly PlatformTaskScopedGrantView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_task_scoped_grants
         WHERE job_id = ?
         ORDER BY created_at ASC`,
      )
      .all(jobId) as unknown as PlatformTaskScopedGrantRow[];
    return Object.freeze(rows.map((r) => this.mapTaskScopedGrantRow(r)));
  }

  claimNextRunnerBotJob(
    deviceId: string,
    ownerPrincipalId?: string,
    allowBotOwnerMatchForDevBootstrap = false,
  ): {
    readonly job: RunnerBotJobView | null;
    readonly task: WorkspaceTaskView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const resolvedOwnerActorId = ownerPrincipalId
      ? this.resolveRunnerOwnerActorId(ownerPrincipalId)
      : null;
    return this.runInTransaction(() => {
      const row = resolvedOwnerActorId
        ? allowBotOwnerMatchForDevBootstrap
          ? (this.db
              .prepare(
                `SELECT j.* FROM runner_bot_jobs j
                 WHERE j.status = 'queued'
                   AND (j.target_device_id IS NULL OR j.target_device_id = ?)
                 ORDER BY j.created_at ASC
                 LIMIT 1`,
              )
              .get(deviceId) as RunnerBotJobRow | undefined)
          : (this.db
              .prepare(
                `SELECT j.* FROM runner_bot_jobs j
                 LEFT JOIN workspace_tasks t ON t.task_id = j.task_id
                 LEFT JOIN platform_actors b ON b.actor_id = j.bot_actor_id
                 WHERE j.status = 'queued'
                   AND (j.target_device_id IS NULL OR j.target_device_id = ?)
                   AND (
                     COALESCE(j.owner_actor_id, t.requested_by_actor_id, b.owner_actor_id) = ?
                     OR (
                       j.owner_actor_id IS NULL
                       AND t.requested_by_actor_id IS NULL
                       AND b.owner_actor_id IS NULL
                     )
                   )
                 ORDER BY j.created_at ASC
                 LIMIT 1`,
              )
              .get(deviceId, resolvedOwnerActorId) as RunnerBotJobRow | undefined)
        : (this.db
            .prepare(
              `SELECT * FROM runner_bot_jobs
               WHERE status = 'queued'
                 AND (target_device_id IS NULL OR target_device_id = ?)
               ORDER BY created_at ASC
               LIMIT 1`,
            )
            .get(deviceId) as RunnerBotJobRow | undefined);
      if (!row) {
        return Object.freeze({ job: null, task: null, memberActorIds: null });
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAt = new Date(
        nowMs + DEFAULT_ATTEMPT_LEASE_TTL_MS,
      ).toISOString();
      const jobKind: RunnerBotJobKind = row.job_kind ?? "execute";
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'claimed',
               claimed_by_device_id = ?,
               lease_epoch = COALESCE(lease_epoch, 0) + 1,
               lease_expires_at = ?,
               updated_at = ?
           WHERE job_id = ?`,
        )
        .run(deviceId, leaseExpiresAt, nowIso, row.job_id);

      let task: WorkspaceTaskView | null = null;
      if (row.review_id) {
        this.db
          .prepare(
            `UPDATE workspace_task_reviews
             SET status = 'running', summary = ?, updated_at = ?
             WHERE review_id = ? AND status IN ('queued', 'running')`,
          )
          .run(
            `本机 Runner (${deviceId}) 已领取只读复核任务，正在由 @${row.bot_handle} 审阅...`,
            nowIso,
            row.review_id,
          );
        if (row.task_id) {
          task = this.getWorkspaceTaskOrNull(row.task_id);
        }
      } else if (row.task_id) {
        const taskRow = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(row.task_id) as WorkspaceTaskRow | undefined;
        if (taskRow) {
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            taskRow.logs_json,
            [],
          );
          if (jobKind === "execute") {
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              {
                timestamp: nowIso,
                level: "info",
                message: `本机 Runner (${deviceId}) 已领取任务，准备启动受控 ${row.oar_runtime_family} 会话。`,
              },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET status = 'running', status_label_zh = ?, summary = ?,
                     active_job_id = ?, logs_json = ?, updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(
                WORKSPACE_TASK_STATUS_LABELS.running,
                `本机 ${row.oar_runtime_family} 运行时正在隔离工作区执行中...`,
                row.job_id,
                JSON.stringify(nextLogs),
                nowIso,
                row.task_id,
              );
          } else {
            const actionText =
              jobKind === "apply_changes"
                ? "正在执行基线 SHA-256 冲突预检并写回本地工程目录..."
                : "正在执行文件哈希校验并安全回滚本地工程目录变更...";
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              {
                timestamp: nowIso,
                level: "info",
                message: `本机 Runner (${deviceId}) 已领取磁盘操作：${actionText}`,
              },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET apply_status = 'applying', summary = ?, logs_json = ?, updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(actionText, JSON.stringify(nextLogs), nowIso, row.task_id);
          }
          task = this.getWorkspaceTask(row.task_id);
        }
      }

      const rawInputEntries = safeJsonParse<RunnerInputFileEntry[]>(
        row.input_files_json ?? "[]",
        [],
      );
      const inputFileManifests: RunnerInputFileManifestEntry[] = [];
      const allowedUploadIds: string[] = [];
      for (const entry of rawInputEntries) {
        if (!entry || typeof entry !== "object") {
          continue;
        }
        const relPath =
          typeof entry.relative_path === "string"
            ? entry.relative_path.trim()
            : "";
        if (relPath.length === 0) {
          continue;
        }
        const uploadId =
          typeof entry.upload_id === "string" && entry.upload_id.trim().length > 0
            ? entry.upload_id.trim()
            : null;
        if (uploadId !== null) {
          allowedUploadIds.push(uploadId);
          // Never inline raw upload bytes onto the device-credential control-plane /claim response!
          inputFileManifests.push(
            Object.freeze({
              upload_id: uploadId,
              relative_path: relPath,
              mime_type:
                typeof entry.mime_type === "string"
                  ? entry.mime_type
                  : "application/octet-stream",
              byte_length:
                typeof entry.byte_length === "number" ? entry.byte_length : 0,
              sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
            }),
          );
        } else if (
          typeof entry.data_base64 === "string" &&
          entry.data_base64.length > 0
        ) {
          inputFileManifests.push(
            Object.freeze({
              upload_id: null,
              relative_path: relPath,
              mime_type:
                typeof entry.mime_type === "string"
                  ? entry.mime_type
                  : "application/octet-stream",
              byte_length:
                typeof entry.byte_length === "number" ? entry.byte_length : 0,
              sha256: typeof entry.sha256 === "string" ? entry.sha256 : "",
              inline_data_base64: entry.data_base64,
            }),
          );
        }
      }

      const issuedGrant = this.issueTaskScopedGrantForJob({
        jobId: row.job_id,
        taskId: row.task_id,
        threadId: row.thread_id,
        deviceId,
        permissionProfile: row.permission_profile,
        allowedUploadIds,
      });

      const baseClaimed = this.requireRunnerBotJob(row.job_id);
      const claimed: RunnerBotJobView = Object.freeze({
        ...baseClaimed,
        // Strip raw bytes from input_files_json so /claim strictly exposes manifests + scoped grant
        input_files_json: "[]",
        task_grant_token: issuedGrant.raw_token,
        task_grant_expires_at: issuedGrant.grant.expires_at,
        input_file_manifests: Object.freeze(inputFileManifests),
      });
      const memberActorIds = this.getJobEventTargetActorIds(claimed);
      return Object.freeze({ job: claimed, task, memberActorIds });
    });
  }

  private assertRunnerJobLeaseValid(
    job: RunnerBotJobView,
    leaseEpoch?: number,
  ): void {
    if (leaseEpoch !== undefined && leaseEpoch !== job.lease_epoch) {
      throw new BcLedgerError(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
        409,
        `Stale Runner lease_epoch ${String(leaseEpoch)} for job "${job.job_id}" (current lease_epoch=${String(job.lease_epoch)}). Late writes from superseded Runner leases are rejected.`,
        {
          details: {
            job_id: job.job_id,
            received_lease_epoch: leaseEpoch,
            current_lease_epoch: job.lease_epoch,
          },
        },
      );
    }
    if (job.task_id) {
      const taskRow = this.db
        .prepare("SELECT status FROM workspace_tasks WHERE task_id = ?")
        .get(job.task_id) as { readonly status: WorkspaceTaskStatus } | undefined;
      if (taskRow?.status === "verification_required") {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
          409,
          `Task "${job.task_id}" has transitioned to verification_required; late writes from expired Runner lease on job "${job.job_id}" are rejected.`,
          {
            details: {
              job_id: job.job_id,
              task_id: job.task_id,
              task_status: taskRow.status,
            },
          },
        );
      }
    }
  }

  /**
   * Transitions a running/claimed Runner job whose lease has expired (lost ack / crash)
   * into `verification_required` (`待核对`), bumping `lease_epoch` so any reconnecting
   * stale Runner receives `409 STALE_ATTEMPT_LEASE` instead of overwriting newer state.
   */
  expireRunnerJobLeaseToVerificationRequired(params: {
    readonly jobId: string;
    readonly reason?: string;
    readonly nowMs?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly task: WorkspaceTaskView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
    const notice =
      params.reason?.trim() ||
      `本机 Runner 执行租约超时且未收到回执（原 lease_epoch=${String(job.lease_epoch)}），已转入「待核对（verification_required）」并吊销旧租约与短期令牌；为防止重复副作用，系统不会盲目自动重试。`;

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'failed',
               lease_epoch = COALESCE(lease_epoch, 0) + 1,
               error_message = ?,
               updated_at = ?
           WHERE job_id = ?`,
        )
        .run(notice, nowIso, job.job_id);
      this.revokeTaskScopedGrantsForJob(job.job_id);

      let task: WorkspaceTaskView | null = null;
      if (job.task_id) {
        const taskRow = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(job.task_id) as WorkspaceTaskRow | undefined;
        if (taskRow) {
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            taskRow.logs_json,
            [],
          );
          const nextLogs: WorkspaceTaskLogEntry[] = [
            ...logs,
            { timestamp: nowIso, level: "warn", message: notice },
          ];
          this.db
            .prepare(
              `UPDATE workspace_tasks
               SET status = 'verification_required',
                   status_label_zh = ?,
                   summary = ?,
                   needs_user_decision = 1,
                   pending_decision_summary = ?,
                   logs_json = ?,
                   updated_at = ?
               WHERE task_id = ?`,
            )
            .run(
              WORKSPACE_TASK_STATUS_LABELS.verification_required,
              notice,
              "执行结果待核对（Runner 失联或租约超时）：请核对外部状态后确认成功、标记失败或发起受控重试。",
              JSON.stringify(nextLogs),
              nowIso,
              job.task_id,
            );
          task = this.getWorkspaceTask(job.task_id);
        }
      }

      return Object.freeze({
        job: this.requireRunnerBotJob(job.job_id),
        task,
        memberActorIds: this.getJobEventTargetActorIds(job),
      });
    });
  }

  reportRunnerJobProgress(params: {
    readonly jobId: string;
    readonly summary: string;
    readonly partialText?: string;
    readonly leaseEpoch?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly stopRequested: boolean;
    readonly message: PlatformMessageView | null;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly task: WorkspaceTaskView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    this.assertRunnerJobLeaseValid(job, params.leaseEpoch);
    const safeSummary = redactSensitiveDiagnostics(params.summary.trim()).slice(
      0,
      400,
    );
    const nowIso = new Date().toISOString();

    if (job.status === "stop_requested" || job.status === "stopped") {
      return Object.freeze({
        job,
        stopRequested: true,
        message: null,
        refreshedTaskMessage: null,
        task: job.task_id ? this.getWorkspaceTaskOrNull(job.task_id) : null,
        memberActorIds: this.getJobEventTargetActorIds(job),
      });
    }

    return this.runInTransaction(() => {
      const nextLeaseExpiresAt = new Date(
        Date.now() + DEFAULT_ATTEMPT_LEASE_TTL_MS,
      ).toISOString();
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'running', lease_expires_at = ?, updated_at = ?
           WHERE job_id = ? AND status IN ('claimed', 'running')`,
        )
        .run(nextLeaseExpiresAt, nowIso, job.job_id);

      // Single-hop depth=1 review job: update review record silently (zero extra chat bubble!)
      if (job.review_id) {
        const displayReviewSummary =
          params.partialText && params.partialText.trim().length > 0
            ? redactSensitiveDiagnostics(params.partialText).slice(0, 4000)
            : safeSummary;
        this.db
          .prepare(
            `UPDATE workspace_task_reviews
             SET status = 'running', summary = ?, updated_at = ?
             WHERE review_id = ? AND status IN ('queued', 'running')`,
          )
          .run(displayReviewSummary, nowIso, job.review_id);
        const task = job.task_id
          ? this.getWorkspaceTaskOrNull(job.task_id)
          : null;
        const refreshedTaskMessage = job.task_id
          ? this.findLatestBotMessageForTask(job.task_id)
          : null;
        const memberActorIds = this.getJobEventTargetActorIds(job);
        const refreshed = this.requireRunnerBotJob(job.job_id);
        return Object.freeze({
          job: refreshed,
          stopRequested:
            refreshed.status === "stop_requested" ||
            refreshed.status === "stopped",
          message: null,
          refreshedTaskMessage,
          task,
          memberActorIds,
        });
      }

      let task: WorkspaceTaskView | null = null;
      if (job.task_id && job.job_kind === "execute") {
        const taskRow = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(job.task_id) as WorkspaceTaskRow | undefined;
        if (taskRow && taskRow.status !== "stopped") {
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            taskRow.logs_json,
            [],
          );
          const nextLogs: WorkspaceTaskLogEntry[] = [
            ...logs,
            { timestamp: nowIso, level: "info", message: safeSummary },
          ];
          this.db
            .prepare(
              `UPDATE workspace_tasks
               SET status = 'running', status_label_zh = ?, summary = ?,
                   logs_json = ?, updated_at = ?
               WHERE task_id = ?`,
            )
            .run(
              WORKSPACE_TASK_STATUS_LABELS.running,
              safeSummary,
              JSON.stringify(nextLogs),
              nowIso,
              job.task_id,
            );
          task = this.getWorkspaceTask(job.task_id);
        }
      }

      let message: PlatformMessageView | null = null;
      let memberActorIds: readonly string[] | null =
        this.getJobEventTargetActorIds(job);
      if (job.bot_message_id) {
        const isScreeningThread =
          job.thread_id !== null &&
          this.getThreadRow(job.thread_id)?.is_screening_thread === 1;
        const rawPartial =
          params.partialText && params.partialText.trim().length > 0
            ? redactSensitiveDiagnostics(params.partialText)
            : "";
        const displayBody =
          rawPartial.length > 0
            ? isScreeningThread
              ? stripScreeningEvalForDisplay(rawPartial, {
                  isStreaming: true,
                }) || "🤝 正在了解您的信息..."
              : rawPartial
            : isScreeningThread
              ? "🤝 正在了解您的信息..."
              : `⚡ ${safeSummary}`;
        const updated = this.updateMessageStreaming({
          messageId: job.bot_message_id,
          body: displayBody,
          streamingState: "streaming",
        });
        message = updated.message;
        memberActorIds = updated.memberActorIds;
      }

      const refreshed = this.requireRunnerBotJob(job.job_id);
      return Object.freeze({
        job: refreshed,
        stopRequested:
          refreshed.status === "stop_requested" ||
          refreshed.status === "stopped",
        message,
        refreshedTaskMessage: null,
        task,
        memberActorIds,
      });
    });
  }

  requestStopRunnerJob(params: {
    readonly jobId: string;
    readonly runnerOnline: boolean;
    readonly runnerLastHeartbeatAt?: string | null;
    readonly nowMs?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
    readonly settled: boolean;
    readonly stop_confirmed: boolean;
    readonly runner_connectivity: BcRunnerConnectivity;
    readonly stop_notice: string;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (job.status === "stopped") {
      return Object.freeze({
        job,
        task: job.task_id ? this.getWorkspaceTaskOrNull(job.task_id) : null,
        message: job.bot_message_id
          ? this.getMessageById(job.bot_message_id)
          : null,
        memberActorIds: this.getJobEventTargetActorIds(job),
        settled: true,
        stop_confirmed: true,
        runner_connectivity: params.runnerOnline
          ? "online"
          : "offline_not_dispatched",
        stop_notice: "任务此前已获执行方确认停止。",
      });
    }

    const heartbeatFresh =
      params.runnerOnline &&
      (params.runnerLastHeartbeatAt === undefined ||
        params.runnerLastHeartbeatAt === null ||
        nowMs - Date.parse(params.runnerLastHeartbeatAt) <=
          RUNNER_OFFLINE_HEARTBEAT_STALE_MS);

    // BC06 Truthful Stop Invariant:
    // ONLY `queued` jobs (never claimed by any Runner) can confirm stop immediately,
    // because execution has definitely not started.
    if (job.status === "queued") {
      const connectivity: BcRunnerConnectivity = heartbeatFresh
        ? "online"
        : "offline_not_dispatched";
      const stopNotice =
        "任务在排队阶段已被手动停止（尚未派发至 Runner 执行，已立即确认停止）。";
      const stopped = this.markRunnerJobStopped({
        jobId: job.job_id,
        summary: stopNotice,
      });
      return Object.freeze({
        ...stopped,
        settled: true,
        stop_confirmed: true,
        runner_connectivity: connectivity,
        stop_notice: stopNotice,
      });
    }

    // CRITICAL BC06 FIX:
    // For ANY claimed/running/stop_requested job — whether Runner is online OR offline —
    // NEVER falsely mark `stopped` / `stop_confirmed` before the Runner reports exit/abort!
    const connectivity: BcRunnerConnectivity = heartbeatFresh
      ? "online_awaiting_ack"
      : "offline_unconfirmed";
    const stopNotice = heartbeatFresh
      ? "已向在线本机 Runner 发送停止指令（stop_requested），等待子进程退出确认后才转为已停止；停止不会撤销已开始的本地文件写入或外部副作用。"
      : "本机 Runner 当前离线或心跳超时（>30s），停止请求已排队（stop_requested），将在 Runner 重连后立即下发终止；在收到执行方退出确认前不会伪报为已停止，且停止不会撤销已开始的外部副作用。";

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'stop_requested', updated_at = ?
           WHERE job_id = ? AND status IN ('claimed', 'running', 'stop_requested')`,
        )
        .run(nowIso, job.job_id);
      // Immediately revoke task-scoped data-plane grants so no further upload fetches / completions proceed
      this.revokeTaskScopedGrantsForJob(job.job_id);

      let task: WorkspaceTaskView | null = null;
      if (job.review_id) {
        this.db
          .prepare(
            "UPDATE workspace_task_reviews SET summary = ?, updated_at = ? WHERE review_id = ?",
          )
          .run(stopNotice, nowIso, job.review_id);
        task = job.task_id ? this.getWorkspaceTaskOrNull(job.task_id) : null;
      } else if (job.task_id) {
        const taskRow = this.db
          .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
          .get(job.task_id) as WorkspaceTaskRow | undefined;
        if (taskRow) {
          const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
            taskRow.logs_json,
            [],
          );
          const nextLogs: WorkspaceTaskLogEntry[] = [
            ...logs,
            {
              timestamp: nowIso,
              level: "warn",
              message: stopNotice,
            },
          ];
          this.db
            .prepare(
              `UPDATE workspace_tasks
               SET status = 'stop_requested',
                   status_label_zh = ?,
                   summary = ?,
                   logs_json = ?,
                   updated_at = ?
               WHERE task_id = ?`,
            )
            .run(
              WORKSPACE_TASK_STATUS_LABELS.stop_requested,
              stopNotice,
              JSON.stringify(nextLogs),
              nowIso,
              job.task_id,
            );
          task = this.getWorkspaceTask(job.task_id);
        }
      }

      return Object.freeze({
        job: this.requireRunnerBotJob(job.job_id),
        task,
        message: null,
        memberActorIds: this.getJobEventTargetActorIds(job),
        settled: false,
        stop_confirmed: false,
        runner_connectivity: connectivity,
        stop_notice: stopNotice,
      });
    });
  }

  markRunnerJobStopped(params: {
    readonly jobId: string;
    readonly partialText?: string | null;
    readonly summary?: string;
    readonly stopMarker?: string;
    readonly leaseEpoch?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    this.assertRunnerJobLeaseValid(job, params.leaseEpoch);
    const nowIso = new Date().toISOString();

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'stopped', updated_at = ?
           WHERE job_id = ?`,
        )
        .run(nowIso, job.job_id);
      this.revokeTaskScopedGrantsForJob(job.job_id);

      // Stopping a depth=1 review job only stops that review record, preserving the primary task!
      if (job.review_id) {
        const stopMarker = params.stopMarker ?? "_[已手动停止复核]_";
        const stopText =
          params.partialText && params.partialText.trim().length > 0
            ? `${redactSensitiveDiagnostics(params.partialText).trim()}\n\n${stopMarker}`
            : (params.summary ?? "已手动停止单层复核。");
        const updatedReview = this.updateWorkspaceTaskReview({
          reviewId: job.review_id,
          status: "stopped",
          summary: stopText,
          logEntry: {
            level: "warn",
            message: `⏹ @${job.bot_handle} 单层复核已停止。`,
          },
        });
        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          task: updatedReview.task,
          message: null,
          refreshedTaskMessage: updatedReview.refreshedTaskMessage,
          memberActorIds:
            updatedReview.memberActorIds ?? this.getJobEventTargetActorIds(job),
        });
      }

      const direct = this.stopWorkspaceTaskDirectly({
        taskId: job.task_id,
        messageId: job.bot_message_id,
        ...(params.partialText !== undefined
          ? { partialText: params.partialText }
          : {}),
        summary: params.summary ?? "已手动停止本地执行。",
        ...(params.stopMarker !== undefined
          ? { stopMarker: params.stopMarker }
          : {}),
      });

      return Object.freeze({
        job: this.requireRunnerBotJob(job.job_id),
        task: direct.task,
        message: direct.message,
        refreshedTaskMessage: null,
        memberActorIds:
          direct.memberActorIds ?? this.getJobEventTargetActorIds(job),
      });
    });
  }

  listActiveRunnerBotJobs(ownerActorId?: string): readonly RunnerBotJobView[] {
    const resolvedOwner = ownerActorId
      ? this.resolveRunnerOwnerActorId(ownerActorId)
      : null;
    const rows = resolvedOwner
      ? (this.db
          .prepare(
            `SELECT j.* FROM runner_bot_jobs j
             LEFT JOIN workspace_tasks t ON t.task_id = j.task_id
             LEFT JOIN platform_actors b ON b.actor_id = j.bot_actor_id
             WHERE j.status IN ('queued', 'claimed', 'running', 'stop_requested')
               AND COALESCE(j.owner_actor_id, t.requested_by_actor_id, b.owner_actor_id) = ?
             ORDER BY j.created_at ASC`,
          )
          .all(resolvedOwner) as unknown as RunnerBotJobRow[])
      : (this.db
          .prepare(
            `SELECT * FROM runner_bot_jobs
             WHERE status IN ('queued', 'claimed', 'running', 'stop_requested')
             ORDER BY created_at ASC`,
          )
          .all() as unknown as RunnerBotJobRow[]);
    return Object.freeze(rows.map((r) => mapRunnerBotJobRow(r)));
  }

  emergencyStopAllActiveRunnerJobs(
    reason?: string,
    ownerActorId?: string,
  ): readonly {
    readonly job: RunnerBotJobView;
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  }[] {
    const activeJobs = this.listActiveRunnerBotJobs(ownerActorId);
    const safeReason = reason?.trim()
      ? `（${redactSensitiveDiagnostics(reason.trim()).slice(0, 120)}）`
      : "";
    const summary = `🛑 已触发全局紧急停止${safeReason}。`;
    const stopped: {
      readonly job: RunnerBotJobView;
      readonly task: WorkspaceTaskView | null;
      readonly message: PlatformMessageView | null;
      readonly refreshedTaskMessage: PlatformMessageView | null;
      readonly memberActorIds: readonly string[] | null;
    }[] = [];

    for (const active of activeJobs) {
      const res = this.markRunnerJobStopped({
        jobId: active.job_id,
        summary,
        stopMarker: "_[已触发紧急停止]_",
      });
      stopped.push(res);
    }
    return Object.freeze(stopped);
  }

  completeRunnerJob(params: {
    readonly jobId: string;
    readonly assistantText: string;
    readonly artifacts?: readonly WorkspaceArtifactInput[];
    readonly unifiedDiff?: string | null;
    readonly diffSha256?: string | null;
    readonly hasSourceChanges?: boolean;
    readonly appliedPaths?: readonly string[];
    readonly appliedAt?: string | null;
    readonly leaseEpoch?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly message: PlatformMessageView | null;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly noticeMessage: PlatformMessageView | null;
    readonly comment: PlatformSocialCommentView | null;
    readonly task: WorkspaceTaskView | null;
    readonly review: WorkspaceTaskReviewView | null;
    readonly screeningSession: ScreeningSessionView | null;
    readonly assistantText: string;
    readonly memberActorIds: readonly string[] | null;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    this.assertRunnerJobLeaseValid(job, params.leaseEpoch);
    const nowIso = new Date().toISOString();

    if (job.status === "stopped") {
      this.revokeTaskScopedGrantsForJob(job.job_id);
      return Object.freeze({
        job,
        message: null,
        refreshedTaskMessage: null,
        noticeMessage: null,
        comment: null,
        task: job.task_id ? this.getWorkspaceTaskOrNull(job.task_id) : null,
        review: job.review_id ? this.getWorkspaceTaskReview(job.review_id) : null,
        screeningSession: null,
        assistantText: "",
        memberActorIds: this.getJobEventTargetActorIds(job),
      });
    }

    // 0. Single-hop depth=1 read-only review job completion (`review_id !== null`)
    if (job.review_id) {
      const parsed = parseReviewVerdictAndSummary(params.assistantText);
      const verdictZh =
        parsed.verdict === "approved"
          ? "✅ 建议通过"
          : parsed.verdict === "changes_requested"
            ? "⚠️ 建议修改"
            : "💬 复核意见";
      return this.runInTransaction(() => {
        this.db
          .prepare(
            "UPDATE runner_bot_jobs SET status = 'completed', updated_at = ? WHERE job_id = ?",
          )
          .run(nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        const updatedReview = this.updateWorkspaceTaskReview({
          reviewId: job.review_id as string,
          status: "completed",
          verdict: parsed.verdict,
          summary: parsed.summary,
          logEntry: {
            level: parsed.verdict === "changes_requested" ? "warn" : "success",
            message: `🤝 @${job.bot_handle} 完成单层复核 (depth 1/1)：${verdictZh}`,
          },
        });

        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: updatedReview.refreshedTaskMessage,
          noticeMessage: null,
          comment: null,
          task: updatedReview.task,
          review: updatedReview.review,
          screeningSession: null,
          assistantText: parsed.summary,
          memberActorIds:
            updatedReview.memberActorIds ?? this.getJobEventTargetActorIds(job),
        });
      });
    }

    // 1. Controlled write-back completion (`apply_changes`)
    if (job.job_kind === "apply_changes") {
      const appliedPaths = params.appliedPaths ?? [];
      const appliedAt = params.appliedAt ?? nowIso;

      return this.runInTransaction(() => {
        this.db
          .prepare(
            "UPDATE runner_bot_jobs SET status = 'completed', updated_at = ? WHERE job_id = ?",
          )
          .run(nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        let task: WorkspaceTaskView | null = null;
        let noticeMessage: PlatformMessageView | null = null;
        if (job.task_id) {
          const current = this.db
            .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
            .get(job.task_id) as WorkspaceTaskRow | undefined;
          if (current) {
            const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
              current.logs_json,
              [],
            );
            const pathListText =
              appliedPaths.length > 0 ? appliedPaths.join("、") : "目标文件";
            const summary = `已通过基线 SHA-256 校验，安全写入 ${String(appliedPaths.length)} 个文件至本地目录（${pathListText}）。`;
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              { timestamp: nowIso, level: "success", message: summary },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET status = 'delivered',
                     status_label_zh = ?,
                     needs_user_decision = 0,
                     pending_decision_summary = NULL,
                     apply_status = 'applied',
                     apply_error = NULL,
                     applied_paths_json = ?,
                     applied_at = ?,
                     summary = ?,
                     logs_json = ?,
                     updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(
                WORKSPACE_TASK_STATUS_LABELS.delivered,
                JSON.stringify(appliedPaths),
                appliedAt,
                summary,
                JSON.stringify(nextLogs),
                nowIso,
                job.task_id,
              );
            task = this.getWorkspaceTask(job.task_id);

            if (current.thread_id) {
              const inserted = this.insertMessageInternal({
                threadId: current.thread_id,
                senderActorId: current.assigned_bot_actor_id,
                messageKind: "system",
                body: `✅ 任务「${current.title}」(v${String(current.revision ?? 1)}) 已批准并写入本地工程目录（${String(appliedPaths.length)} 个文件：${pathListText}）`,
                createdAt: nowIso,
              });
              noticeMessage = inserted.message;
            }
          }
        }

        const memberActorIds = this.getJobEventTargetActorIds(job);
        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: null,
          noticeMessage,
          comment: null,
          task,
          review: null,
          screeningSession: null,
          assistantText: "",
          memberActorIds,
        });
      });
    }

    // 2. Controlled rollback completion (`rollback_changes`)
    if (job.job_kind === "rollback_changes") {
      const rolledBackPaths = params.appliedPaths ?? [];

      return this.runInTransaction(() => {
        this.db
          .prepare(
            "UPDATE runner_bot_jobs SET status = 'completed', updated_at = ? WHERE job_id = ?",
          )
          .run(nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        let task: WorkspaceTaskView | null = null;
        let noticeMessage: PlatformMessageView | null = null;
        if (job.task_id) {
          const current = this.db
            .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
            .get(job.task_id) as WorkspaceTaskRow | undefined;
          if (current) {
            const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
              current.logs_json,
              [],
            );
            const pathListText =
              rolledBackPaths.length > 0
                ? rolledBackPaths.join("、")
                : "变更文件";
            const summary = `已安全回滚本地工程目录中的 ${String(rolledBackPaths.length)} 个文件变更（${pathListText}）。`;
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              { timestamp: nowIso, level: "info", message: summary },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET apply_status = 'rolled_back',
                     apply_error = NULL,
                     summary = ?,
                     logs_json = ?,
                     updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(summary, JSON.stringify(nextLogs), nowIso, job.task_id);
            task = this.getWorkspaceTask(job.task_id);

            if (current.thread_id) {
              const inserted = this.insertMessageInternal({
                threadId: current.thread_id,
                senderActorId: current.assigned_bot_actor_id,
                messageKind: "system",
                body: `↩ 任务「${current.title}」(v${String(current.revision ?? 1)}) 已安全回滚本地目录变更（${String(rolledBackPaths.length)} 个文件恢复原状）`,
                createdAt: nowIso,
              });
              noticeMessage = inserted.message;
            }
          }
        }

        const memberActorIds = this.getJobEventTargetActorIds(job);
        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: null,
          noticeMessage,
          comment: null,
          task,
          review: null,
          screeningSession: null,
          assistantText: "",
          memberActorIds,
        });
      });
    }

    // 3. Standard `execute` job completion
    const rawCleanText =
      redactSensitiveDiagnostics(params.assistantText).trim() ||
      "已完成执行。";

    return this.runInTransaction(() => {
      this.db
        .prepare(
          "UPDATE runner_bot_jobs SET status = 'completed', updated_at = ? WHERE job_id = ?",
        )
        .run(nowIso, job.job_id);
      this.revokeTaskScopedGrantsForJob(job.job_id);

      const screeningThreadRow = job.thread_id
        ? this.getThreadRow(job.thread_id)
        : null;
      const isScreeningJob = screeningThreadRow?.is_screening_thread === 1;
      const screeningSessionBefore = isScreeningJob
        ? screeningThreadRow.screening_session_id
          ? this.getScreeningSessionByIdInternal(
              screeningThreadRow.screening_session_id,
            )
          : this.getScreeningSessionByThreadIdInternal(
              screeningThreadRow.thread_id,
            )
        : null;

      let cleanText = rawCleanText;
      let updatedScreeningSession: ScreeningSessionView | null = null;
      if (isScreeningJob) {
        const parsedEval = parseScreeningEvalOutput(rawCleanText);
        cleanText =
          parsedEval.visibleText.trim() ||
          "已收到您的信息，感谢您的反馈，我会第一时间整理给需求方确认！";

        if (
          screeningSessionBefore &&
          screeningSessionBefore.status !== "handed_off" &&
          screeningSessionBefore.status !== "declined"
        ) {
          const effectiveEval =
            parsedEval.evalData ??
            evaluateScreeningHeuristically({
              sourceKind: screeningSessionBefore.source_kind,
              title: screeningSessionBefore.title,
              hostDisplayName: screeningSessionBefore.host.display_name,
              applicantDisplayName:
                screeningSessionBefore.applicant.display_name,
              criteriaSummary: screeningSessionBefore.criteria_summary,
              questionsToAsk: screeningSessionBefore.questions_to_ask,
              rejectRules: screeningSessionBefore.reject_rules,
              applicantMessages: this.getScreeningApplicantMessages(
                screeningSessionBefore.thread_id,
                screeningSessionBefore.applicant.actor_id,
              ),
            }).evalData;
          const applied = this.applyScreeningEvaluation({
            sessionId: screeningSessionBefore.session_id,
            evalData: effectiveEval,
          });
          if (applied.updated) {
            updatedScreeningSession = applied.session;
          }
        }
      }

      // Merge explicit Runner artifacts + any fenced ```artifact:...``` blocks in text
      const extracted = extractArtifactBlocks(cleanText);
      const mergedArtifacts: WorkspaceArtifactInput[] = [
        ...(params.artifacts ?? []),
      ];
      const seenNames = new Set(mergedArtifacts.map((a) => a.filename));
      for (const art of extracted) {
        if (!seenNames.has(art.filename)) {
          seenNames.add(art.filename);
          mergedArtifacts.push(art);
        }
      }

      let task: WorkspaceTaskView | null = null;
      let attachments: readonly PlatformMessageAttachment[] = Object.freeze([]);
      if (job.task_id) {
        const delivery = this.completeWorkspaceTaskDelivery({
          taskId: job.task_id,
          summary: truncatePreview(cleanText, 180),
          artifacts: mergedArtifacts,
          sourceProjectDir: job.source_project_dir,
          activeJobId: job.job_id,
          ...(params.diffSha256 !== undefined
            ? { diffSha256: params.diffSha256 }
            : {}),
          ...(params.hasSourceChanges !== undefined
            ? { hasSourceChanges: params.hasSourceChanges }
            : {}),
          ...(params.unifiedDiff !== undefined
            ? { unifiedDiff: params.unifiedDiff }
            : {}),
        });
        task = delivery.task;
        attachments = delivery.attachments;
      }

      let message: PlatformMessageView | null = null;
      let memberActorIds: readonly string[] | null =
        this.getJobEventTargetActorIds(job);
      if (job.bot_message_id) {
        const updated = this.updateMessageStreaming({
          messageId: job.bot_message_id,
          body: cleanText,
          streamingState: "final",
          attachments,
        });
        message = updated.message;
        memberActorIds = updated.memberActorIds;
      }

      let comment: PlatformSocialCommentView | null = null;
      if (job.target_comment_post_id) {
        comment = this.createPostComment({
          postId: job.target_comment_post_id,
          authorActorId: job.bot_actor_id,
          parentCommentId: job.parent_comment_id,
          body: cleanText,
        });
      }

      return Object.freeze({
        job: this.requireRunnerBotJob(job.job_id),
        message,
        refreshedTaskMessage: null,
        noticeMessage: null,
        comment,
        task,
        review: null,
        screeningSession: updatedScreeningSession,
        assistantText: cleanText,
        memberActorIds,
      });
    });
  }

  failRunnerJob(params: {
    readonly jobId: string;
    readonly errorMessage: string;
    readonly conflictPaths?: readonly string[];
    readonly leaseEpoch?: number;
  }): {
    readonly job: RunnerBotJobView;
    readonly message: PlatformMessageView | null;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly noticeMessage: PlatformMessageView | null;
    readonly comment: PlatformSocialCommentView | null;
    readonly task: WorkspaceTaskView | null;
    readonly review: WorkspaceTaskReviewView | null;
    readonly memberActorIds: readonly string[] | null;
  } {
    const job = this.requireRunnerBotJob(params.jobId);
    this.assertRunnerJobLeaseValid(job, params.leaseEpoch);
    if (job.status === "stopped") {
      this.revokeTaskScopedGrantsForJob(job.job_id);
      return Object.freeze({
        job,
        message: null,
        refreshedTaskMessage: null,
        noticeMessage: null,
        comment: null,
        task: job.task_id ? this.getWorkspaceTaskOrNull(job.task_id) : null,
        review: job.review_id ? this.getWorkspaceTaskReview(job.review_id) : null,
        memberActorIds: this.getJobEventTargetActorIds(job),
      });
    }

    // 0. Depth=1 review job failure: mark ONLY the review as failed honestly, keep primary task intact!
    if (job.review_id) {
      const safeErr = redactSensitiveDiagnostics(params.errorMessage).slice(0, 600);
      const nowIso = new Date().toISOString();
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE runner_bot_jobs
             SET status = 'failed', error_message = ?, updated_at = ?
             WHERE job_id = ?`,
          )
          .run(safeErr, nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        const updatedReview = this.updateWorkspaceTaskReview({
          reviewId: job.review_id as string,
          status: "failed",
          verdict: null,
          summary: `⚠️ 本地 ${job.oar_runtime_family} 复核运行时执行失败：${safeErr}`,
          logEntry: {
            level: "warn",
            message: `⚠️ @${job.bot_handle} 单层复核未能完成：${safeErr}`,
          },
        });

        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: updatedReview.refreshedTaskMessage,
          noticeMessage: null,
          comment: null,
          task: updatedReview.task,
          review: updatedReview.review,
          memberActorIds:
            updatedReview.memberActorIds ?? this.getJobEventTargetActorIds(job),
        });
      });
    }

    const safeError =
      redactSensitiveDiagnostics(params.errorMessage).trim().slice(0, 500) ||
      "本地运行时执行失败";
    const conflictPaths = params.conflictPaths ?? [];
    const nowIso = new Date().toISOString();

    // 1. Write-back failure or baseline SHA-256 conflict (`apply_changes`):
    //    MUST preserve `waiting_approval` and existing Diff artifacts (zero overwrite!)
    if (job.job_kind === "apply_changes") {
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE runner_bot_jobs
             SET status = 'failed', error_message = ?, updated_at = ?
             WHERE job_id = ?`,
          )
          .run(safeError, nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        let task: WorkspaceTaskView | null = null;
        let noticeMessage: PlatformMessageView | null = null;
        if (job.task_id) {
          const current = this.db
            .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
            .get(job.task_id) as WorkspaceTaskRow | undefined;
          if (current) {
            const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
              current.logs_json,
              [],
            );
            const conflictSummary =
              conflictPaths.length > 0
                ? `检测到原目录文件在审批期间已被外部修改，已安全中止写回（零字节覆盖）：${conflictPaths.join(", ")}`
                : safeError;
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              { timestamp: nowIso, level: "warn", message: conflictSummary },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET status = 'waiting_approval',
                     status_label_zh = ?,
                     needs_user_decision = 1,
                     pending_decision_summary = ?,
                     apply_status = 'conflict',
                     apply_error = ?,
                     summary = ?,
                     logs_json = ?,
                     updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(
                WORKSPACE_TASK_STATUS_LABELS.waiting_approval,
                conflictSummary,
                conflictSummary,
                conflictSummary,
                JSON.stringify(nextLogs),
                nowIso,
                job.task_id,
              );
            task = this.getWorkspaceTask(job.task_id);

            if (current.thread_id) {
              const inserted = this.insertMessageInternal({
                threadId: current.thread_id,
                senderActorId: current.assigned_bot_actor_id,
                messageKind: "system",
                body: `⚠️ 任务「${current.title}」(v${String(current.revision ?? 1)}) 写回拦截：${conflictSummary}`,
                createdAt: nowIso,
              });
              noticeMessage = inserted.message;
            }
          }
        }

        const memberActorIds = this.getJobEventTargetActorIds(job);
        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: null,
          noticeMessage,
          comment: null,
          task,
          review: null,
          memberActorIds,
        });
      });
    }

    // 2. Rollback failure or post-apply conflict (`rollback_changes`)
    if (job.job_kind === "rollback_changes") {
      return this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE runner_bot_jobs
             SET status = 'failed', error_message = ?, updated_at = ?
             WHERE job_id = ?`,
          )
          .run(safeError, nowIso, job.job_id);
        this.revokeTaskScopedGrantsForJob(job.job_id);

        let task: WorkspaceTaskView | null = null;
        let noticeMessage: PlatformMessageView | null = null;
        if (job.task_id) {
          const current = this.db
            .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
            .get(job.task_id) as WorkspaceTaskRow | undefined;
          if (current) {
            const logs = safeJsonParse<WorkspaceTaskLogEntry[]>(
              current.logs_json,
              [],
            );
            const conflictSummary =
              conflictPaths.length > 0
                ? `回滚拦截：检测到以下文件在应用后被手工修改，拒绝覆盖：${conflictPaths.join(", ")}`
                : safeError;
            const nextLogs: WorkspaceTaskLogEntry[] = [
              ...logs,
              { timestamp: nowIso, level: "warn", message: conflictSummary },
            ];
            this.db
              .prepare(
                `UPDATE workspace_tasks
                 SET apply_status = ?,
                     apply_error = ?,
                     logs_json = ?,
                     updated_at = ?
                 WHERE task_id = ?`,
              )
              .run(
                conflictPaths.length > 0 ? "conflict" : "applied",
                conflictSummary,
                JSON.stringify(nextLogs),
                nowIso,
                job.task_id,
              );
            task = this.getWorkspaceTask(job.task_id);

            if (current.thread_id) {
              const inserted = this.insertMessageInternal({
                threadId: current.thread_id,
                senderActorId: current.assigned_bot_actor_id,
                messageKind: "system",
                body: `⚠️ 任务「${current.title}」回滚未执行：${conflictSummary}`,
                createdAt: nowIso,
              });
              noticeMessage = inserted.message;
            }
          }
        }

        const memberActorIds = this.getJobEventTargetActorIds(job);
        return Object.freeze({
          job: this.requireRunnerBotJob(job.job_id),
          message: null,
          refreshedTaskMessage: null,
          noticeMessage,
          comment: null,
          task,
          review: null,
          memberActorIds,
        });
      });
    }

    // 3. Standard `execute` job failure
    return this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE runner_bot_jobs
           SET status = 'failed', error_message = ?, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(safeError, nowIso, job.job_id);
      this.revokeTaskScopedGrantsForJob(job.job_id);

      const task = job.task_id
        ? this.failWorkspaceTask(job.task_id, safeError)
        : null;

      let message: PlatformMessageView | null = null;
      let memberActorIds: readonly string[] | null =
        this.getJobEventTargetActorIds(job);
      const friendlyText = `⚠️ 本地 ${job.oar_runtime_family} 运行时未能完成本次任务：${safeError}`;

      if (job.bot_message_id) {
        const updated = this.updateMessageStreaming({
          messageId: job.bot_message_id,
          body: friendlyText,
          streamingState: "error",
        });
        message = updated.message;
        memberActorIds = updated.memberActorIds;
      }

      let comment: PlatformSocialCommentView | null = null;
      if (job.target_comment_post_id) {
        comment = this.createPostComment({
          postId: job.target_comment_post_id,
          authorActorId: job.bot_actor_id,
          parentCommentId: job.parent_comment_id,
          body: friendlyText,
        });
      }

      return Object.freeze({
        job: this.requireRunnerBotJob(job.job_id),
        message,
        refreshedTaskMessage: null,
        noticeMessage: null,
        comment,
        task,
        review: null,
        memberActorIds,
      });
    });
  }

  /**
   * Idempotently ensures the built-in `@agy_reviewer` local OAR read-only review Bot exists
   * (even on upgraded v0.8 `.botcamp-data/platform.sqlite` databases) and belongs to the
   * default collaboration group `thr_hq_supergroup` without altering existing messages/settings.
   */
  ensureBuiltinCollabBots(): void {
    const nowIso = new Date().toISOString();
    this.runInTransaction(() => {
      let agyReviewer = this.getActorRowByHandle("agy_reviewer");
      if (!agyReviewer) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO platform_actors (
               actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
               bio, role_title, password_hash, is_demo_account, owner_actor_id,
               bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
               cloud_model, system_prompt, default_permission_profile,
               slash_commands_json, online_state, created_at, updated_at
             ) VALUES (?, 'agy_reviewer', ?, 'bot', 168, '🛡️', ?, ?, NULL, 0, NULL, 'local_oar', 'antigravity', 'oar-antigravity-local', NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?)`,
          )
          .run(
            "act_agy_reviewer",
            "Antigravity 审计官",
            "直连本机 Antigravity OAR 引擎，以只读模式深度复核代码 Diff、安全边界、并发风险与测试覆盖，绝不修改工作区文件。",
            "代码安全与架构复核 Bot",
            "你是 Antigravity 审计官，专注在只读模式下审阅代码 Diff、架构边界、安全风险与测试完备性，切勿修改磁盘文件。",
            JSON.stringify([
              { cmd: "/review", desc: "只读深度复核代码 Diff 与安全边界" },
              { cmd: "/audit", desc: "审计权限隔离、边界条件与错误处理" },
              { cmd: "/summarize", desc: "提炼架构评审结论与改进建议" },
            ]),
            nowIso,
            nowIso,
          );
        agyReviewer = this.getActorRowByHandle("agy_reviewer");
      }

      if (agyReviewer) {
        const hqThread = this.getThreadRow("thr_hq_supergroup");
        if (hqThread && !this.getMemberRow("thr_hq_supergroup", agyReviewer.actor_id)) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO im_members (
                 thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
               ) VALUES ('thr_hq_supergroup', ?, 'bot', 0, 0, 5, ?)`,
            )
            .run(agyReviewer.actor_id, nowIso);
        }
      }

      // Idempotently ensure the default universal AI screening assistant `@screening_helper` and `@guide` exist
      this.ensureDefaultScreeningBotRow();
      this.ensureGuideBotRow();
    });
  }

  /**
   * Idempotently seeds everyday lifestyle accounts, channels, hiring/service/event posts,
   * and the flagship "150-person canteen bulk chef vs postpartum meal chef" contrast cases
   * for `@alice`. Safe to run repeatedly on both brand-new and existing v0.8/v0.9 SQLite DBs.
   */
  ensureUniversalCommunitySeed(): void {
    const baseMs = Date.parse("2026-12-05T11:00:00.000Z");
    const isoAt = (offsetMinutes: number): string =>
      new Date(baseMs + offsetMinutes * 60_000).toISOString();

    this.runInTransaction(() => {
      const screeningHelper = this.ensureDefaultScreeningBotRow();
      this.ensureGuideBotRow();

      const insertHuman = this.db.prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'human', ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, NULL, NULL, '', NULL, '[]', 'online', ?, ?)`,
      );

      // 1. Everyday human community members
      insertHuman.run(
        "act_laozhang",
        "laozhang",
        "老张 · 宏达厂后勤",
        24,
        "🏭",
        "宏达精密厂 200 人员工食堂与行政主管，平时忙着盯采购和后勤，新招大厨先让我的 AI 招工助理帮我聊聊对口再接手！",
        "宏达精密厂后勤主管",
        1,
        isoAt(0),
        isoAt(0),
      );
      insertHuman.run(
        "act_lijie",
        "lijie",
        "李姐 · 母婴月子餐",
        340,
        "👩‍🍳",
        "6 年金牌产妇月子餐与产后营养汤水调理师，擅长一对一精细定制少油少盐滋补月子餐，服务过 40+ 宝妈家庭。",
        "金牌母婴月子餐调理师",
        1,
        isoAt(1),
        isoAt(1),
      );
      insertHuman.run(
        "act_wangshifu",
        "wangshifu",
        "王师傅 · 食堂大厨",
        16,
        "👨‍🍳",
        "10 年大型工厂食堂大锅菜快炒主厨，擅长 200-300 人批量出餐、家常快炒控油控本，持有有效健康证，随时可试菜。",
        "10 年工厂食堂大锅菜主厨",
        1,
        isoAt(2),
        isoAt(2),
      );
      insertHuman.run(
        "act_suqing",
        "suqing",
        "苏晴 · 纪实摄影",
        302,
        "📷",
        "独立婚礼纪实与家庭生活女摄影师，坚持自然光抓拍不摆拍。陌生人咨询档期和报价欢迎先找我的 AI 档期小助理聊聊！",
        "独立婚礼 & 家庭纪实摄影师",
        0,
        isoAt(3),
        isoAt(3),
      );
      insertHuman.run(
        "act_ajie",
        "ajie",
        "阿杰 · 周末徒步",
        146,
        "⛺",
        "每周末组织城市周边 10-18km 山野轻徒步与露营纯 AA 局，安全第一、不搞商业团，欢迎体能合适的搭子同行。",
        "城市周边徒步 & 露营发起人",
        0,
        isoAt(4),
        isoAt(4),
      );

      // Gently refresh @alice's default bio/role ONLY if it still has the old v0.8 tech-only copy
      this.db
        .prepare(
          `UPDATE platform_actors
           SET role_title = '创意园区行政与产品负责人',
               bio = '用 AI 助理先帮我接待初筛招工、合作与日常咨询，只把最对口的人请到面前真人直聊！'
           WHERE handle = 'alice' AND role_title = '产品负责人 · BotCamp Core'`,
        )
        .run();

      // 2. Exclusive screening bots for @laozhang and @suqing
      const insertScreeningBot = this.db.prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state,
           bot_template_id, bot_ask_questions, bot_reject_rules,
           created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, NULL, 0, ?, 'builtin', NULL, NULL, NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?, ?, ?, ?)`,
      );

      const laozhangAsk =
        "1. 请问您有几年百人以上工厂/工地/学校食堂大锅菜快炒经验？\n2. 最拿手哪些大众家常菜？有健康证吗？\n3. 最快哪天方便来厂里试菜？";
      const laozhangReject =
        "只擅长一对一产妇月子餐、月嫂营养汤、西点烘焙、日料摆盘或纯学徒不匹配 200 人大锅快炒节奏，请礼貌说明并致谢";
      const laozhangProfile = synthesizePlainLanguageBotProfile({
        displayName: "张叔招工助理",
        templateId: "tpl_hiring_screen",
        roleTitle: "宏达厂食堂招工初筛助理",
        askQuestions: laozhangAsk,
        rejectRules: laozhangReject,
      });

      const laozhangRow = this.getActorRowByHandle("laozhang");
      if (laozhangRow) {
        insertScreeningBot.run(
          "act_laozhang_hr",
          "laozhang_hr",
          "张叔招工助理",
          32,
          "🍲",
          "帮宏达厂老张先接待应聘食堂大锅菜主厨的师傅，礼貌问清百人大锅灶经验与试菜时间，对口立刻通知老张本人接手。",
          "宏达厂食堂招工初筛助理",
          laozhangRow.actor_id,
          laozhangProfile.systemPrompt,
          JSON.stringify([
            { cmd: "/help", desc: "查看宏达厂大锅菜主厨招工要求" },
            { cmd: "/status", desc: "查看招工初筛助理状态" },
          ]),
          "tpl_hiring_screen",
          laozhangAsk,
          laozhangReject,
          isoAt(5),
          isoAt(5),
        );
      }

      const suqingAsk =
        "1. 请问您的拍摄日期和城市是哪里？\n2. 希望拍摄什么类型（婚礼跟拍 / 领证 / 家庭纪实）以及大致预算范围？";
      const suqingReject =
        "纯影楼古装写真精修、预算低于 2000 元、互免试拍或广告推销请礼貌婉拒";
      const suqingProfile = synthesizePlainLanguageBotProfile({
        displayName: "苏晴档期小助理",
        templateId: "tpl_biz_gatekeeper",
        roleTitle: "纪实摄影档期与预算迎宾助理",
        askQuestions: suqingAsk,
        rejectRules: suqingReject,
      });

      const suqingRow = this.getActorRowByHandle("suqing");
      if (suqingRow) {
        insertScreeningBot.run(
          "act_suqing_desk",
          "suqing_desk",
          "苏晴档期小助理",
          292,
          "📸",
          "帮摄影师苏晴先接待婚礼与家庭跟拍咨询，确认拍摄日期、城市、风格与预算后，把档期合适的新人直接转给苏晴本人聊。",
          "纪实摄影档期与预算迎宾助理",
          suqingRow.actor_id,
          suqingProfile.systemPrompt,
          JSON.stringify([
            { cmd: "/help", desc: "查看婚礼与家庭纪实跟拍档期说明" },
            { cmd: "/status", desc: "查看档期助理在线状态" },
          ]),
          "tpl_biz_gatekeeper",
          suqingAsk,
          suqingReject,
          isoAt(6),
          isoAt(6),
        );

        const suqingDeskRow = this.getActorRowByHandle("suqing_desk");
        if (suqingDeskRow && !suqingRow.gatekeeper_bot_actor_id) {
          this.db
            .prepare(
              `UPDATE platform_actors
               SET gatekeeper_enabled = 1,
                   gatekeeper_bot_actor_id = ?,
                   gatekeeper_welcome_tip = ?,
                   gatekeeper_rules = ?
               WHERE actor_id = ?`,
            )
            .run(
              suqingDeskRow.actor_id,
              "您好呀！我是苏晴的档期小助理 📸 请告诉我您的拍摄日期、城市、拍摄类型（婚礼纪实/领证/家庭跟拍）和大致预算，我先帮您核对档期，合适的话苏晴马上亲自来聊～",
              suqingReject,
              suqingRow.actor_id,
            );
        }
      }

      // 3. Public Everyday Channels (@local_jobs & @weekend_life)
      const insertChannel = this.db.prepare(
        `INSERT OR IGNORE INTO im_threads (
           thread_id, thread_kind, direct_pair_key, handle, title, description,
           avatar_hue, avatar_emoji, workspace_label, is_public,
           created_by_actor_id, created_at, updated_at, last_message_at
         ) VALUES (?, 'channel', NULL, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?)`,
      );
      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (
           thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
         ) VALUES (?, ?, ?, 0, 0, ?, ?)`,
      );

      const laozhangId = laozhangRow?.actor_id ?? "act_laozhang";
      const ajieRow = this.getActorRowByHandle("ajie");
      const ajieId = ajieRow?.actor_id ?? "act_ajie";

      insertChannel.run(
        "thr_ch_local_jobs",
        "local_jobs",
        "🍲 同城招工与手艺人对接",
        "真实工厂招工、好厨师、门店招聘与靠谱手艺人接单，开启 AI 助理先帮您礼貌初筛，只把对口的人推到面前。",
        24,
        "🍲",
        laozhangId,
        isoAt(7),
        isoAt(12),
        isoAt(12),
      );
      insertChannel.run(
        "thr_ch_weekend_life",
        "weekend_life",
        "⛺ 周末生活与找搭子",
        "城市周边徒步露营、拼车、球局与租房闲置，AI 先帮您确认时间、体能和条件，省去无效来回追问。",
        146,
        "⛺",
        ajieId,
        isoAt(8),
        isoAt(13),
        isoAt(13),
      );

      const communityHandles = [
        "alice",
        "bob",
        "maya",
        "laozhang",
        "lijie",
        "wangshifu",
        "suqing",
        "ajie",
      ];
      for (const h of communityHandles) {
        const a = this.getActorRowByHandle(h);
        if (!a) continue;
        insertMember.run(
          "thr_ch_local_jobs",
          a.actor_id,
          h === "laozhang" ? "owner" : "subscriber",
          1,
          isoAt(9),
        );
        insertMember.run(
          "thr_ch_weekend_life",
          a.actor_id,
          h === "ajie" ? "owner" : "subscriber",
          1,
          isoAt(9),
        );
      }

      const countMsgs = (threadId: string): number =>
        (
          this.db
            .prepare("SELECT COUNT(*) AS cnt FROM im_messages WHERE thread_id = ?")
            .get(threadId) as { readonly cnt: number }
        ).cnt;

      if (countMsgs("thr_ch_local_jobs") === 0 && laozhangRow) {
        this.insertMessageInternal({
          explicitMessageId: "msg_seed_ch_local_jobs_1",
          threadId: "thr_ch_local_jobs",
          senderActorId: laozhangRow.actor_id,
          body: "欢迎来到「🍲 同城招工与手艺人对接」！发招工/找人需求时勾选「AI 助理先帮我接待初筛」，不合适的自动礼貌说明，对口的推给本人一键直聊。",
          createdAt: isoAt(12),
        });
      }
      if (countMsgs("thr_ch_weekend_life") === 0 && ajieRow) {
        this.insertMessageInternal({
          explicitMessageId: "msg_seed_ch_weekend_life_1",
          threadId: "thr_ch_weekend_life",
          senderActorId: ajieRow.actor_id,
          body: "欢迎来到「⛺ 周末生活与找搭子」！组徒步局、约运动、转租闲置都可以先让 AI 助理帮你核对时间与基本条件。",
          createdAt: isoAt(13),
        });
      }

      // 4. Four Flagship Universal Posts (dated 11:15Z-11:30Z so they appear at top of Plaza ahead of 08:xx legacy posts)
      const insertPost = this.db.prepare(
        `INSERT OR IGNORE INTO social_posts (
           post_id, author_actor_id, channel_thread_id, post_category,
           title, body, tags_json, artifact_json, source_task_id, forward_count,
           screening_enabled, screening_bot_actor_id, screening_goal,
           screening_questions, screening_reject_rules,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 1, ?, ?, ?, ?, ?, ?)`,
      );

      const laozhangHrRow = this.getActorRowByHandle("laozhang_hr");
      const suqingDeskRow = this.getActorRowByHandle("suqing_desk");
      const aliceRow = this.getActorRowByHandle("alice");

      if (laozhangRow) {
        insertPost.run(
          "post_u3_laozhang_canteen_chef",
          laozhangRow.actor_id,
          "thr_ch_local_jobs",
          "hiring",
          "急聘 200 人电子厂食堂大锅饭快炒主厨（月薪 8500 包吃住）",
          "宏达精密厂 200 人员工食堂急招大锅菜快炒主厨一位！\n\n- **岗位要求**：熟悉百人以上大锅灶批量快炒、大众家常两荤两素出餐节奏与成本控制，持有效健康证；\n- **待遇福利**：月薪 8500 元起（按手艺可谈），包吃包住，月休 4 天，按时发薪不拖欠；\n- **对接方式**：我白天忙着盯食堂备菜，点击下方 **「💬 应聘 / 找助理对接」** 先跟张叔招工助理聊聊您的食堂经验，对口我立刻亲自接手约试菜！\n\n#同城招工 #大锅饭主厨 #包吃住",
          JSON.stringify(["同城招工", "大锅饭主厨", "包吃住"]),
          laozhangHrRow?.actor_id ?? screeningHelper.actor_id,
          "急聘 200 人电子厂员工食堂大锅饭快炒主厨（月薪 8500 包吃住），需具备百人以上大锅快炒实操经验与健康证",
          laozhangAsk,
          laozhangReject,
          isoAt(30),
          isoAt(30),
        );
      }

      if (aliceRow) {
        insertPost.run(
          "post_u3_alice_park_canteen_chef",
          aliceRow.actor_id,
          "thr_ch_local_jobs",
          "hiring",
          "创意园区 150 人员工餐厅诚招大锅菜主厨（周末双休 · 五险一金）",
          "园区 150 人员工餐厅直招大锅菜快炒主厨，早八晚五、周末双休、入职缴纳五险一金，月薪 9000+！\n\n我们希望找一位有百人以上员工食堂大锅炒菜经验、手脚利索、讲卫生的主厨师傅。平时行政事务比较忙，已开启 AI 助理先帮大家初步沟通，对口的话我会在「对接中心」一键接手直聊安排试菜！\n\n#园区直招 #食堂主厨 #周末双休",
          JSON.stringify(["园区直招", "食堂主厨", "周末双休"]),
          screeningHelper.actor_id,
          "招聘 150 人创意园区员工餐厅大锅菜主厨（周末双休 · 五险一金），需百人以上食堂大锅快炒经验",
          "1. 请问您之前做过多少人规模的员工食堂或大锅菜？\n2. 最拿手的大众快炒菜品是什么？持有健康证吗？\n3. 期望薪资和最快方便试菜的时间？",
          "仅擅长一对一产妇月子餐、月嫂精细调理或西点烘焙，与 150 人园区食堂大锅快炒节奏不符，请礼貌说明并致谢",
          isoAt(25),
          isoAt(25),
        );
      }

      if (suqingRow) {
        insertPost.run(
          "post_u3_suqing_wedding_photo",
          suqingRow.actor_id,
          null,
          "service",
          "5-6 月婚礼纪实与领证跟拍档期开放预约",
          "专注自然光情绪纪实摄影，拒绝流水线摆拍。底片调色全送 + 精修 60 张起，江浙沪可出差。\n\n5-6 月还剩 4 个周末档期！点击下方找我的 **苏晴档期小助理** 报一下您的拍摄日期、城市、类型和预算，档期对上我会第一时间本人发客片和您细聊～\n\n#婚礼跟拍 #纪实摄影 #服务合作",
          JSON.stringify(["婚礼跟拍", "纪实摄影", "服务合作"]),
          suqingDeskRow?.actor_id ?? screeningHelper.actor_id,
          "预约 5-6 月江浙沪自然光婚礼纪实、领证或家庭跟拍档期，预算 2800 元起",
          suqingAsk,
          suqingReject,
          isoAt(20),
          isoAt(20),
        );
      }

      if (ajieRow) {
        insertPost.run(
          "post_u3_ajie_moganshan_hike",
          ajieRow.actor_id,
          "thr_ch_weekend_life",
          "event",
          "本周六莫干山竹海 14km 环线轻徒步组局（纯 AA 找 4 位搭子）",
          "本周六早 7:30 市区地铁口拼车出发，走莫干山竹海古道 14km 环线（累计爬升约 650m，竹林遮阴风景超好），全程纯 AA 拼车费无任何商业抽成。\n\n目前已有 3 位老驴友，再招 4 位有基本户外徒步经验的小伙伴，麻烦先找 AI 助理核对下体能和防滑鞋装备哈！\n\n#周末徒步 #找搭子 #莫干山",
          JSON.stringify(["周末徒步", "找搭子", "莫干山"]),
          screeningHelper.actor_id,
          "招募 4 位本周六莫干山 14km 爬升 650m 纯 AA 轻徒步搭子，需具备基本山地徒步体能和防滑徒步鞋",
          "1. 之前走过 10km 以上的山地徒步吗？\n2. 是否有防滑徒步鞋/登山鞋？周六早 7:30 能准时集合吗？",
          "完全无户外徒步经验、打算穿皮鞋/高跟鞋或只想轻松逛古镇拍照的同伴暂不适合本次 14km 爬升路线，请礼貌建议下次休闲局",
          isoAt(15),
          isoAt(15),
        );
      }

      // 5. Two vivid pre-screened contrast cases on @alice's canteen post (@lijie mismatched vs @wangshifu matched)
      const lijieRow = this.getActorRowByHandle("lijie");
      const wangshifuRow = this.getActorRowByHandle("wangshifu");

      if (aliceRow && lijieRow && wangshifuRow) {
        const insertScreeningThread = this.db.prepare(
          `INSERT OR IGNORE INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public,
             is_screening_thread, screening_session_id, bot_mode,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, ?, ?, NULL, 0, 1, ?, 'smart', ?, ?, ?, ?)`,
        );
        const insertSession = this.db.prepare(
          `INSERT OR IGNORE INTO screening_sessions (
             session_id, source_kind, source_post_id, host_actor_id,
             applicant_actor_id, assistant_bot_actor_id, thread_id,
             title, criteria_summary, reject_rules, questions_to_ask,
             status, status_label_zh, match_score,
             applicant_summary, reason_summary, qa_highlights_json,
             handed_off_at, created_at, updated_at
           ) VALUES (?, 'post', 'post_u3_alice_park_canteen_chef', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        );

        // Case A: @lijie (mismatched — 22分 — postpartum confinement meals vs 150-person canteen bulk stir-fry)
        insertScreeningThread.run(
          "thr_scr_seed_alice_lijie",
          "初筛对接：李姐 · 母婴月子餐 × 园区大锅菜主厨",
          "来自需求帖《创意园区 150 人员工餐厅诚招大锅菜主厨》的 AI 初筛接待",
          340,
          "👩‍🍳",
          "scr_seed_alice_lijie",
          lijieRow.actor_id,
          isoAt(26),
          isoAt(28),
          isoAt(28),
        );
        insertMember.run("thr_scr_seed_alice_lijie", aliceRow.actor_id, "owner", 3, isoAt(26));
        insertMember.run("thr_scr_seed_alice_lijie", lijieRow.actor_id, "member", 3, isoAt(26));
        insertMember.run(
          "thr_scr_seed_alice_lijie",
          screeningHelper.actor_id,
          "bot",
          3,
          isoAt(26),
        );
        insertSession.run(
          "scr_seed_alice_lijie",
          aliceRow.actor_id,
          lijieRow.actor_id,
          screeningHelper.actor_id,
          "thr_scr_seed_alice_lijie",
          "创意园区 150 人员工餐厅诚招大锅菜主厨（周末双休 · 五险一金）",
          "招聘 150 人创意园区员工餐厅大锅菜主厨（周末双休 · 五险一金），需百人以上食堂大锅快炒经验",
          "仅擅长一对一产妇月子餐、月嫂精细调理或西点烘焙，与 150 人园区食堂大锅快炒节奏不符，请礼貌说明并致谢",
          "1. 请问您之前做过多少人规模的员工食堂或大锅菜？\n2. 最拿手的大众快炒菜品是什么？持有健康证吗？",
          "mismatched",
          SCREENING_STATUS_LABELS.mismatched,
          22,
          "李姐拥有 6 年金牌产妇月子餐与营养汤调理经验，擅长一对一精细少油定制，但无百人以上食堂大锅菜快炒经验。",
          "对方专长是一对一产妇月子餐与产后滋补汤水精细调理，与 150 人园区员工餐厅的大锅批量快炒出餐节奏不匹配，AI 助理已礼貌致谢说明，无需打扰您本人。",
          JSON.stringify([
            "6 年专业产妇月子餐与滋补汤经验",
            "主打一对一精细定制，未操作过百人大锅灶",
            "AI 已温和尊重地说明岗位差异并礼貌婉拒",
          ]),
          isoAt(26),
          isoAt(28),
        );
        if (countMsgs("thr_scr_seed_alice_lijie") === 0) {
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_lijie_1",
            threadId: "thr_scr_seed_alice_lijie",
            senderActorId: screeningHelper.actor_id,
            body: "您好李姐！我是林晓的智能初筛助理 🤝 感谢您关注「创意园区 150 人员工餐厅大锅菜主厨」岗位～想先了解一下：您之前做过多少人规模的食堂大锅菜？最拿手哪些大众快炒菜品呀？",
            createdAt: isoAt(26),
          });
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_lijie_2",
            threadId: "thr_scr_seed_alice_lijie",
            senderActorId: lijieRow.actor_id,
            body: "你好！我做了 6 年专业产妇月子餐，特别擅长一对一给宝妈煲营养滋补汤和少油少盐精细月子餐，大锅饭没做过，不过我可以学着炒。",
            createdAt: isoAt(27),
          });
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_lijie_3",
            threadId: "thr_scr_seed_alice_lijie",
            senderActorId: screeningHelper.actor_id,
            body: "非常佩服您在月子餐与营养调理上的 6 年专业积累，这对宝妈家庭来说是非常宝贵的手艺！不过我们园区餐厅中午需要 150 人集中出餐，非常依赖熟练的大锅灶批量快炒和火候把控，和一对一精细月子餐的节奏差别比较大。这次岗位可能不太匹配，先礼貌向您致谢，也祝您早日接到心仪的母婴家庭单子！🌷",
            createdAt: isoAt(28),
          });
        }

        // Case B: @wangshifu (matched — 94分 — 10-year factory bulk canteen chef awaiting @alice's 1-click takeover!)
        insertScreeningThread.run(
          "thr_scr_seed_alice_wangshifu",
          "初筛对接：王师傅 · 食堂大厨 × 园区大锅菜主厨",
          "来自需求帖《创意园区 150 人员工餐厅诚招大锅菜主厨》的 AI 初筛接待",
          16,
          "👨‍🍳",
          "scr_seed_alice_wangshifu",
          wangshifuRow.actor_id,
          isoAt(29),
          isoAt(32),
          isoAt(32),
        );
        insertMember.run(
          "thr_scr_seed_alice_wangshifu",
          aliceRow.actor_id,
          "owner",
          3,
          isoAt(29),
        );
        insertMember.run(
          "thr_scr_seed_alice_wangshifu",
          wangshifuRow.actor_id,
          "member",
          3,
          isoAt(29),
        );
        insertMember.run(
          "thr_scr_seed_alice_wangshifu",
          screeningHelper.actor_id,
          "bot",
          3,
          isoAt(29),
        );
        insertSession.run(
          "scr_seed_alice_wangshifu",
          aliceRow.actor_id,
          wangshifuRow.actor_id,
          screeningHelper.actor_id,
          "thr_scr_seed_alice_wangshifu",
          "创意园区 150 人员工餐厅诚招大锅菜主厨（周末双休 · 五险一金）",
          "招聘 150 人创意园区员工餐厅大锅菜主厨（周末双休 · 五险一金），需百人以上食堂大锅快炒经验",
          "仅擅长一对一产妇月子餐、月嫂精细调理或西点烘焙，与 150 人园区食堂大锅快炒节奏不符，请礼貌说明并致谢",
          "1. 请问您之前做过多少人规模的员工食堂或大锅菜？\n2. 最拿手的大众快炒菜品是什么？持有健康证吗？",
          "matched",
          SCREENING_STATUS_LABELS.matched,
          94,
          "王师傅拥有 10 年 200-300 人大型工厂食堂大锅菜快炒主厨经验，持有效健康证，擅长批量控油控本与高峰集中出餐，本周随时可到园区试菜。",
          "10 年百人以上大型食堂大锅菜掌勺经验与 150 人园区员工餐厅需求高度契合，拿手家常快炒、持健康证且随时可试菜，强烈推荐您本人一键接手直聊！",
          JSON.stringify([
            "10 年 200-300 人大食堂大锅菜主厨实操经验",
            "持有有效健康证，拿手大众家常快炒与成本控制",
            "认同周末双休与薪资范围，本周随时可到园区试菜",
          ]),
          isoAt(29),
          isoAt(32),
        );
        if (countMsgs("thr_scr_seed_alice_wangshifu") === 0) {
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_wang_1",
            threadId: "thr_scr_seed_alice_wangshifu",
            senderActorId: screeningHelper.actor_id,
            body: "您好王师傅！我是林晓的智能初筛助理 🤝 欢迎应聘「创意园区 150 人员工餐厅大锅菜主厨」岗位～麻烦先介绍一下您做过多少人规模的食堂大锅菜、拿手菜品、有没有健康证，以及最快哪天能试菜？",
            createdAt: isoAt(29),
          });
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_wang_2",
            threadId: "thr_scr_seed_alice_wangshifu",
            senderActorId: wangshifuRow.actor_id,
            body: "你好！我在工业园大型工厂食堂当了 10 年大锅菜主厨，每天负责 200 到 300 人的两荤两素大锅快炒，回锅肉、宫保鸡丁、红烧肉、清炒时蔬都拿手，熟悉控油控成本。健康证在有效期内，这周二到周五随时都可以过去试菜！",
            createdAt: isoAt(31),
          });
          this.insertMessageInternal({
            explicitMessageId: "msg_scr_seed_wang_3",
            threadId: "thr_scr_seed_alice_wangshifu",
            senderActorId: screeningHelper.actor_id,
            body: "太棒了王师傅！您 10 年 200-300 人大食堂大锅快炒经验、健康证和试菜时间都和我们园区餐厅非常契合 ✅ 我已经第一时间把您的情况整理成高匹配推荐卡推送给负责人林晓，她确认后很快会本人亲自来和您直聊敲定试菜细节！",
            createdAt: isoAt(32),
          });
        }

        // 6. Out-of-the-box Cozy Camp Village harvests & starter prosperity for @alice (100% idempotent)
        this.db
          .prepare(
            `INSERT OR IGNORE INTO platform_camp_prosperity (
               actor_id, leaves_points, harvested_count, updated_at
             ) VALUES (?, 30, 0, ?)`,
          )
          .run(aliceRow.actor_id, isoAt(33));

        const insertSeedHarvest = this.db.prepare(
          `INSERT OR IGNORE INTO platform_camp_harvests (
             harvest_id, owner_actor_id, bot_actor_id, harvest_kind,
             badge_emoji, title, summary, reward_leaves,
             source_screening_session_id, source_task_id, source_thread_id,
             collected_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)`,
        );
        insertSeedHarvest.run(
          "hrv_seed_alice_wangshifu",
          aliceRow.actor_id,
          screeningHelper.actor_id,
          "matched_candidate",
          "🍑",
          "王师傅（94分食堂大厨）高匹配推荐信笺",
          "小助在初筛接待驿站核实完经验啦：王师傅有 10 年 200-300 人大型食堂大锅菜快炒经验，持健康证且本周随时可试菜，快点开一键接手直聊吧！",
          25,
          "scr_seed_alice_wangshifu",
          "thr_scr_seed_alice_wangshifu",
          isoAt(33),
        );
        insertSeedHarvest.run(
          "hrv_seed_alice_lijie",
          aliceRow.actor_id,
          screeningHelper.actor_id,
          "screened_guard",
          "💌",
          "李姐（月子餐方向不符）礼貌把关回执",
          "小助已在初筛接待驿站温和向李姐说明 150 人园区食堂大锅快炒与一对一月子餐的节奏差异，礼貌致谢未打扰您本人。",
          10,
          "scr_seed_alice_lijie",
          "thr_scr_seed_alice_lijie",
          isoAt(32),
        );
      }
    });
  }

  // ─── Cozy Camp Village: Villager Backfill, Harvest Ledger & Overview ──────

  /**
   * Idempotently assigns Animal-Crossing-style villager specs to all built-in and
   * legacy Bots whose `villager_spec_json` is still NULL, preserving any custom outfits.
   */
  ensureBuiltinVillagerSpecs(): void {
    const nowIso = new Date().toISOString();
    this.runInTransaction(() => {
      const botRows = this.db
        .prepare(
          `SELECT * FROM platform_actors
           WHERE kind = 'bot'
             AND (villager_spec_json IS NULL OR TRIM(villager_spec_json) = '')`,
        )
        .all() as unknown as ActorRow[];

      if (botRows.length === 0) {
        return;
      }

      const updateStmt = this.db.prepare(
        `UPDATE platform_actors
         SET villager_spec_json = ?, updated_at = ?
         WHERE actor_id = ?`,
      );
      for (const botRow of botRows) {
        const spec = resolveDefaultVillagerForBot({
          handle: botRow.handle,
          displayName: botRow.display_name,
          roleTitle: botRow.role_title,
          bio: botRow.bio,
          templateId: botRow.bot_template_id ?? null,
        });
        updateStmt.run(JSON.stringify(spec), nowIso, botRow.actor_id);
      }
    });
  }

  private hydrateCampHarvestRow(row: CampHarvestRow): CampHarvestView {
    const botRow = this.getActorRowById(row.bot_actor_id);
    const botPublic = botRow ? this.mapActorRow(botRow) : null;
    const botVillager: VillagerAvatarSpec =
      botPublic?.villager ??
      resolveDefaultVillagerForBot({
        handle: botRow?.handle ?? "screening_helper",
        displayName: botRow?.display_name ?? "工坊小助理",
      });
    return Object.freeze({
      harvest_id: row.harvest_id,
      owner_actor_id: row.owner_actor_id,
      bot_actor_id: row.bot_actor_id,
      bot_handle: botRow?.handle ?? "screening_helper",
      bot_display_name: botRow?.display_name ?? "工坊小助理",
      bot_villager: botVillager,
      harvest_kind: row.harvest_kind,
      badge_emoji: row.badge_emoji,
      title: row.title,
      summary: row.summary,
      reward_leaves: row.reward_leaves,
      source_screening_session_id: row.source_screening_session_id ?? null,
      source_task_id: row.source_task_id ?? null,
      source_thread_id: row.source_thread_id ?? null,
      collected_at: row.collected_at ?? null,
      created_at: row.created_at,
    });
  }

  private insertCampHarvestInternal(params: {
    readonly ownerActorId: string;
    readonly botActorId: string;
    readonly harvestKind: CampHarvestKind;
    readonly badgeEmoji: string;
    readonly title: string;
    readonly summary: string;
    readonly rewardLeaves: number;
    readonly sourceScreeningSessionId?: string | null;
    readonly sourceTaskId?: string | null;
    readonly sourceThreadId?: string | null;
  }): CampHarvestView {
    const nowIso = new Date().toISOString();
    const harvestId = `hrv_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    this.db
      .prepare(
        `INSERT INTO platform_camp_harvests (
           harvest_id, owner_actor_id, bot_actor_id, harvest_kind,
           badge_emoji, title, summary, reward_leaves,
           source_screening_session_id, source_task_id, source_thread_id,
           collected_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        harvestId,
        params.ownerActorId,
        params.botActorId,
        params.harvestKind,
        params.badgeEmoji.slice(0, 8),
        params.title.trim().slice(0, 120),
        params.summary.trim().slice(0, 320),
        Math.max(1, Math.round(params.rewardLeaves)),
        params.sourceScreeningSessionId ?? null,
        params.sourceTaskId ?? null,
        params.sourceThreadId ?? null,
        nowIso,
      );
    const created = this.db
      .prepare("SELECT * FROM platform_camp_harvests WHERE harvest_id = ?")
      .get(harvestId) as unknown as CampHarvestRow;
    return this.hydrateCampHarvestRow(created);
  }

  ensureHarvestForScreeningSession(
    session: ScreeningSessionView,
  ): CampHarvestView | null {
    if (session.status === "matched") {
      const existing = this.db
        .prepare(
          `SELECT harvest_id FROM platform_camp_harvests
           WHERE source_screening_session_id = ? AND harvest_kind = 'matched_candidate'
           LIMIT 1`,
        )
        .get(session.session_id) as { readonly harvest_id: string } | undefined;
      if (existing) {
        return null;
      }
      const scoreText =
        session.match_score !== null ? `${String(session.match_score)}分` : "高匹配";
      return this.insertCampHarvestInternal({
        ownerActorId: session.host.actor_id,
        botActorId: session.assistant_bot.actor_id,
        harvestKind: "matched_candidate",
        badgeEmoji: "🍑",
        title: `高匹配推荐函 · 筛出优质人选 ${session.applicant.display_name}（${scoreText}）`,
        summary:
          session.reason_summary ||
          session.applicant_summary ||
          `助理在初筛接待驿站筛出高匹配人选「${session.applicant.display_name}」，推荐您本人一键接手直聊！`,
        rewardLeaves: 25,
        sourceScreeningSessionId: session.session_id,
        sourceThreadId: session.thread_id,
      });
    }

    if (session.status === "mismatched" || session.status === "borderline") {
      const existing = this.db
        .prepare(
          `SELECT harvest_id FROM platform_camp_harvests
           WHERE source_screening_session_id = ? AND harvest_kind = 'screened_guard'
           LIMIT 1`,
        )
        .get(session.session_id) as { readonly harvest_id: string } | undefined;
      if (existing) {
        return null;
      }
      const title =
        session.status === "mismatched"
          ? `把关信笺 · 已礼貌甄别 ${session.applicant.display_name}`
          : `把关信笺 · 待进一步确认 ${session.applicant.display_name}`;
      return this.insertCampHarvestInternal({
        ownerActorId: session.host.actor_id,
        botActorId: session.assistant_bot.actor_id,
        harvestKind: "screened_guard",
        badgeEmoji: "💌",
        title,
        summary:
          session.reason_summary ||
          "助理已在初筛接待驿站完成初步甄别并礼貌沟通，为您节省宝贵时间。",
        rewardLeaves: 10,
        sourceScreeningSessionId: session.session_id,
        sourceThreadId: session.thread_id,
      });
    }

    return null;
  }

  ensureHarvestForTaskDelivery(task: WorkspaceTaskView): CampHarvestView | null {
    if (task.status !== "waiting_approval" && task.status !== "delivered") {
      return null;
    }
    const existing = this.db
      .prepare(
        `SELECT harvest_id FROM platform_camp_harvests
         WHERE source_task_id = ? AND harvest_kind = 'task_artifact'
         LIMIT 1`,
      )
      .get(task.task_id) as { readonly harvest_id: string } | undefined;
    if (existing) {
      return null;
    }
    return this.insertCampHarvestInternal({
      ownerActorId: task.requested_by.actor_id,
      botActorId: task.assigned_bot.actor_id,
      harvestKind: "task_artifact",
      badgeEmoji: "📄",
      title: `交付成果档案 · ${task.title.slice(0, 40)}`,
      summary:
        task.summary ||
        "专家已在智能体工作室完成结构化方案与交付物制作，可随时审阅批注或确认归档。",
      rewardLeaves: 15,
      sourceTaskId: task.task_id,
      sourceThreadId: task.thread_id,
    });
  }

  ensureHarvestForCollabReview(
    task: WorkspaceTaskView,
    review: WorkspaceTaskReviewView,
  ): CampHarvestView | null {
    if (review.status !== "completed") {
      return null;
    }
    const existing = this.db
      .prepare(
        `SELECT harvest_id FROM platform_camp_harvests
         WHERE source_task_id = ? AND harvest_kind = 'collab_review' AND bot_actor_id = ?
         LIMIT 1`,
      )
      .get(task.task_id, review.reviewer_bot.actor_id) as
      | { readonly harvest_id: string }
      | undefined;
    if (existing) {
      return null;
    }
    return this.insertCampHarvestInternal({
      ownerActorId: task.requested_by.actor_id,
      botActorId: review.reviewer_bot.actor_id,
      harvestKind: "collab_review",
      badgeEmoji: "🤝",
      title: `圆桌复核徽章 · @${review.reviewer_bot.handle} 完成协同复核`,
      summary:
        review.summary.slice(0, 220) ||
        `@${review.reviewer_bot.handle} 与 @${task.assigned_bot.handle} 在圆桌洽谈茶寮完成了单层协同复核！`,
      rewardLeaves: 12,
      sourceTaskId: task.task_id,
      sourceThreadId: task.thread_id,
    });
  }

  createCampPatrolHarvest(params: {
    readonly ownerActorId: string;
    readonly botActorId: string;
    readonly botDisplayName: string;
    readonly zone: CampZoneId;
    readonly cooldownMs?: number;
  }): {
    readonly harvest: CampHarvestView | null;
    readonly rateLimited: boolean;
  } {
    const cooldownMs = params.cooldownMs ?? 20_000;
    const cutoffIso = new Date(Date.now() - cooldownMs).toISOString();
    const recent = this.db
      .prepare(
        `SELECT harvest_id FROM platform_camp_harvests
         WHERE owner_actor_id = ? AND bot_actor_id = ?
           AND harvest_kind = 'camp_patrol' AND created_at >= ?
         LIMIT 1`,
      )
      .get(params.ownerActorId, params.botActorId, cutoffIso) as
      | { readonly harvest_id: string }
      | undefined;

    if (recent) {
      return Object.freeze({ harvest: null, rateLimited: true });
    }

    const zoneLabel = CAMP_ZONE_LABELS[params.zone];
    const harvest = this.insertCampHarvestInternal({
      ownerActorId: params.ownerActorId,
      botActorId: params.botActorId,
      harvestKind: "camp_patrol",
      badgeEmoji: "🍎",
      title: `工坊巡礼成果 · ${params.botDisplayName}在${zoneLabel}辛勤忙碌`,
      summary: `${params.botDisplayName}欢快地跑到「${zoneLabel}」打理了一番，顺手为您点亮一份工坊星火成果！`,
      rewardLeaves: 5,
    });
    return Object.freeze({ harvest, rateLimited: false });
  }

  getCampProsperity(actorId: string): CampProsperityView {
    const row = this.db
      .prepare("SELECT * FROM platform_camp_prosperity WHERE actor_id = ?")
      .get(actorId) as CampProsperityRow | undefined;
    const uncollectedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM platform_camp_harvests
         WHERE owner_actor_id = ? AND collected_at IS NULL`,
      )
      .get(actorId) as { readonly cnt: number };

    return computeCampProsperity({
      leavesPoints: row?.leaves_points ?? 0,
      harvestedCount: row?.harvested_count ?? 0,
      uncollectedCount: uncollectedRow.cnt,
    });
  }

  listCampHarvestsForOwner(actorId: string): {
    readonly uncollected: readonly CampHarvestView[];
    readonly recentCollected: readonly CampHarvestView[];
  } {
    const uncollectedRows = this.db
      .prepare(
        `SELECT * FROM platform_camp_harvests
         WHERE owner_actor_id = ? AND collected_at IS NULL
         ORDER BY created_at DESC`,
      )
      .all(actorId) as unknown as CampHarvestRow[];
    const collectedRows = this.db
      .prepare(
        `SELECT * FROM platform_camp_harvests
         WHERE owner_actor_id = ? AND collected_at IS NOT NULL
         ORDER BY collected_at DESC, created_at DESC
         LIMIT 20`,
      )
      .all(actorId) as unknown as CampHarvestRow[];

    return Object.freeze({
      uncollected: Object.freeze(
        uncollectedRows.map((r) => this.hydrateCampHarvestRow(r)),
      ),
      recentCollected: Object.freeze(
        collectedRows.map((r) => this.hydrateCampHarvestRow(r)),
      ),
    });
  }

  collectCampHarvest(params: {
    readonly harvestId: string;
    readonly actorId: string;
  }): {
    readonly harvest: CampHarvestView;
    readonly already_collected: boolean;
    readonly leaves_gained: number;
    readonly leveled_up: boolean;
    readonly celebration_text: string;
    readonly prosperity: CampProsperityView;
  } {
    const row = this.db
      .prepare("SELECT * FROM platform_camp_harvests WHERE harvest_id = ?")
      .get(params.harvestId) as CampHarvestRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Camp harvest "${params.harvestId}" not found.`,
      );
    }
    if (row.owner_actor_id !== params.actorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You can only collect camp harvests belonging to your own island.",
      );
    }

    if (row.collected_at !== null) {
      const prosperity = this.getCampProsperity(params.actorId);
      const hydrated = this.hydrateCampHarvestRow(row);
      return Object.freeze({
        harvest: hydrated,
        already_collected: true,
        leaves_gained: 0,
        leveled_up: false,
        celebration_text: `这枚「${hydrated.badge_emoji} ${hydrated.title}」已经收进你的工坊成果手账啦！`,
        prosperity,
      });
    }

    return this.runInTransaction(() => {
      const beforeProsperity = this.getCampProsperity(params.actorId);
      const nowIso = new Date().toISOString();

      this.db
        .prepare(
          `UPDATE platform_camp_harvests
           SET collected_at = ?
           WHERE harvest_id = ? AND collected_at IS NULL`,
        )
        .run(nowIso, row.harvest_id);

      this.db
        .prepare(
          `INSERT INTO platform_camp_prosperity (actor_id, leaves_points, harvested_count, updated_at)
           VALUES (?, ?, 1, ?)
           ON CONFLICT(actor_id) DO UPDATE SET
             leaves_points = leaves_points + excluded.leaves_points,
             harvested_count = harvested_count + 1,
             updated_at = excluded.updated_at`,
        )
        .run(params.actorId, row.reward_leaves, nowIso);

      const updatedRow = this.db
        .prepare("SELECT * FROM platform_camp_harvests WHERE harvest_id = ?")
        .get(row.harvest_id) as unknown as CampHarvestRow;
      const hydrated = this.hydrateCampHarvestRow(updatedRow);
      const afterProsperity = this.getCampProsperity(params.actorId);
      const leveledUp = afterProsperity.level > beforeProsperity.level;

      const celebrationText = leveledUp
        ? `🎉 收获成功！获得 +${String(row.reward_leaves)} ✨ 工坊星火，聚落升级为「${afterProsperity.level_title}」啦！`
        : `✨ 收获成功！收下「${hydrated.badge_emoji} ${hydrated.title}」，工坊星火 +${String(row.reward_leaves)} ✨！`;

      return Object.freeze({
        harvest: hydrated,
        already_collected: false,
        leaves_gained: row.reward_leaves,
        leveled_up: leveledUp,
        celebration_text: celebrationText,
        prosperity: afterProsperity,
      });
    });
  }

  collectAllCampHarvests(actorId: string): {
    readonly collected_harvests: readonly CampHarvestView[];
    readonly collected_count: number;
    readonly leaves_gained: number;
    readonly leveled_up: boolean;
    readonly celebration_text: string;
    readonly prosperity: CampProsperityView;
  } {
    return this.runInTransaction(() => {
      const beforeProsperity = this.getCampProsperity(actorId);
      const pendingRows = this.db
        .prepare(
          `SELECT * FROM platform_camp_harvests
           WHERE owner_actor_id = ? AND collected_at IS NULL
           ORDER BY created_at DESC`,
        )
        .all(actorId) as unknown as CampHarvestRow[];

      if (pendingRows.length === 0) {
        return Object.freeze({
          collected_harvests: Object.freeze([]),
          collected_count: 0,
          leaves_gained: 0,
          leveled_up: false,
          celebration_text: "成果邮筒都已经收得干干净净啦，等伙伴们带来新交付与新推荐吧～",
          prosperity: beforeProsperity,
        });
      }

      const nowIso = new Date().toISOString();
      let totalLeaves = 0;
      const ids: string[] = [];
      for (const r of pendingRows) {
        totalLeaves += r.reward_leaves;
        ids.push(r.harvest_id);
      }

      const updateStmt = this.db.prepare(
        "UPDATE platform_camp_harvests SET collected_at = ? WHERE harvest_id = ?",
      );
      for (const id of ids) {
        updateStmt.run(nowIso, id);
      }

      this.db
        .prepare(
          `INSERT INTO platform_camp_prosperity (actor_id, leaves_points, harvested_count, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(actor_id) DO UPDATE SET
             leaves_points = leaves_points + excluded.leaves_points,
             harvested_count = harvested_count + excluded.harvested_count,
             updated_at = excluded.updated_at`,
        )
        .run(actorId, totalLeaves, pendingRows.length, nowIso);

      const collectedHarvests: CampHarvestView[] = [];
      const selectStmt = this.db.prepare(
        "SELECT * FROM platform_camp_harvests WHERE harvest_id = ?",
      );
      for (const id of ids) {
        const updated = selectStmt.get(id) as CampHarvestRow | undefined;
        if (updated) {
          collectedHarvests.push(this.hydrateCampHarvestRow(updated));
        }
      }

      const afterProsperity = this.getCampProsperity(actorId);
      const leveledUp = afterProsperity.level > beforeProsperity.level;
      const celebrationText = leveledUp
        ? `🎊 成果大满贯！一键收下 ${String(collectedHarvests.length)} 份交付成果（+${String(totalLeaves)} ✨ 工坊星火），聚落升级为「${afterProsperity.level_title}」！`
        : `🎉 一键收下 ${String(collectedHarvests.length)} 份工坊成果，工坊星火 +${String(totalLeaves)} ✨！`;

      return Object.freeze({
        collected_harvests: Object.freeze(collectedHarvests),
        collected_count: collectedHarvests.length,
        leaves_gained: totalLeaves,
        leveled_up: leveledUp,
        celebration_text: celebrationText,
        prosperity: afterProsperity,
      });
    });
  }

  getCampOverview(params: {
    readonly viewerActorId: string;
    readonly threadId?: string | null;
    readonly activityTracker?: CampActivityTracker | null;
  }): CampOverviewView {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const allBotsRaw = this.listBotActors();

    // 1. Identify highlighted bots for optional `thread_id`
    const highlightedBotIds = new Set<string>();
    const cleanThreadId = params.threadId?.trim() ?? "";
    if (cleanThreadId.length > 0) {
      this.requireThreadMembership(cleanThreadId, params.viewerActorId, true);
      const memberRows = this.db
        .prepare(
          `SELECT m.actor_id FROM im_members m
           JOIN platform_actors a ON a.actor_id = m.actor_id
           WHERE m.thread_id = ? AND a.kind = 'bot'`,
        )
        .all(cleanThreadId) as unknown as { readonly actor_id: string }[];
      for (const r of memberRows) {
        highlightedBotIds.add(r.actor_id);
      }
      const scrRow = this.db
        .prepare(
          `SELECT assistant_bot_actor_id FROM screening_sessions
           WHERE thread_id = ? LIMIT 1`,
        )
        .get(cleanThreadId) as
        | { readonly assistant_bot_actor_id: string }
        | undefined;
      if (scrRow) {
        highlightedBotIds.add(scrRow.assistant_bot_actor_id);
      }
    }

    // Multi-tenant isolation: never expose another user's private custom bots in viewer's 3D studio
    const seededShowcaseHandles = new Set<string>([
      "laozhang_hr",
      "suqing_desk",
      "agy_coder",
      "deepseek_analyst",
      "agy_reviewer",
      "claude_reviewer",
      "doc_helper",
      "data_helper",
      "screening_helper",
      "guide",
      "agy_architect",
    ]);
    const allBots = allBotsRaw.filter(
      (b) =>
        !b.owner_handle ||
        b.owner_handle === viewer.handle ||
        highlightedBotIds.has(b.actor_id) ||
        (!this.cleanWorkspaceBootstrap && seededShowcaseHandles.has(b.handle)),
    );
    const botById = new Map<string, PublicActorView>(
      allBots.map((b) => [b.actor_id, b]),
    );

    // 2. Build DB-backed fallback activities for active reviews, running tasks & live screenings
    const dbFallbackActivities = new Map<string, VillagerLiveActivityView>();

    // 2a. Active dual-bot reviews -> round_table
    const activeReviews = this.db
      .prepare(
        `SELECT r.reviewer_bot_actor_id, r.updated_at,
                t.assigned_bot_actor_id, t.thread_id, t.title
         FROM workspace_task_reviews r
         JOIN workspace_tasks t ON t.task_id = r.task_id
         WHERE r.status IN ('queued', 'running')
         ORDER BY r.updated_at DESC`,
      )
      .all() as unknown as {
      readonly reviewer_bot_actor_id: string;
      readonly updated_at: string;
      readonly assigned_bot_actor_id: string;
      readonly thread_id: string | null;
      readonly title: string;
    }[];
    for (const rev of activeReviews) {
      const primary = botById.get(rev.assigned_bot_actor_id);
      const reviewer = botById.get(rev.reviewer_bot_actor_id);
      if (primary && reviewer) {
        if (!dbFallbackActivities.has(primary.actor_id)) {
          dbFallbackActivities.set(
            primary.actor_id,
            Object.freeze({
              zone: "round_table",
              zone_label_zh: CAMP_ZONE_LABELS.round_table,
              activity_kind: "negotiating",
              bubble_text: `正和 @${reviewer.handle} 围坐圆桌洽谈茶寮商讨方案！${primary.villager?.catchphrase ?? ""}`.trim(),
              partner_bot_handle: reviewer.handle,
              active_thread_id: rev.thread_id,
              updated_at: rev.updated_at,
            }),
          );
        }
        if (!dbFallbackActivities.has(reviewer.actor_id)) {
          dbFallbackActivities.set(
            reviewer.actor_id,
            Object.freeze({
              zone: "round_table",
              zone_label_zh: CAMP_ZONE_LABELS.round_table,
              activity_kind: "negotiating",
              bubble_text: `正和 @${primary.handle} 围坐圆桌洽谈茶寮复核「${rev.title.slice(0, 18)}」${reviewer.villager?.catchphrase ?? ""}`.trim(),
              partner_bot_handle: primary.handle,
              active_thread_id: rev.thread_id,
              updated_at: rev.updated_at,
            }),
          );
        }
      }
    }

    // 2b. Running/queued workspace tasks -> craft_workshop
    const activeTasks = this.db
      .prepare(
        `SELECT assigned_bot_actor_id, title, thread_id, updated_at
         FROM workspace_tasks
         WHERE status IN ('queued', 'running')
         ORDER BY updated_at DESC`,
      )
      .all() as unknown as {
      readonly assigned_bot_actor_id: string;
      readonly title: string;
      readonly thread_id: string | null;
      readonly updated_at: string;
    }[];
    for (const t of activeTasks) {
      if (dbFallbackActivities.has(t.assigned_bot_actor_id)) {
        continue;
      }
      const bot = botById.get(t.assigned_bot_actor_id);
      if (bot) {
        dbFallbackActivities.set(
          bot.actor_id,
          Object.freeze({
            zone: "craft_workshop",
            zone_label_zh: CAMP_ZONE_LABELS.craft_workshop,
            activity_kind: "coding",
            bubble_text: `正在造物研发工坊打磨「${t.title.slice(0, 22)}」${bot.villager?.catchphrase ?? ""}`.trim(),
            partner_bot_handle: null,
            active_thread_id: t.thread_id,
            updated_at: t.updated_at,
          }),
        );
      }
    }

    // 2c. Active collecting screening sessions (updated in last 10 minutes) -> tea_patio
    const recentCutoffIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const activeScreenings = this.db
      .prepare(
        `SELECT s.assistant_bot_actor_id, s.thread_id, s.title, s.updated_at,
                a.display_name AS applicant_name
         FROM screening_sessions s
         JOIN platform_actors a ON a.actor_id = s.applicant_actor_id
         WHERE s.status = 'collecting' AND s.updated_at >= ?
         ORDER BY s.updated_at DESC`,
      )
      .all(recentCutoffIso) as unknown as {
      readonly assistant_bot_actor_id: string;
      readonly thread_id: string;
      readonly title: string;
      readonly updated_at: string;
      readonly applicant_name: string;
    }[];
    for (const scr of activeScreenings) {
      if (dbFallbackActivities.has(scr.assistant_bot_actor_id)) {
        continue;
      }
      const bot = botById.get(scr.assistant_bot_actor_id);
      if (bot) {
        dbFallbackActivities.set(
          bot.actor_id,
          Object.freeze({
            zone: "tea_patio",
            zone_label_zh: CAMP_ZONE_LABELS.tea_patio,
            activity_kind: "screening",
            bubble_text: `正在初筛接待驿站接待 ${scr.applicant_name} 了解需求 ${bot.villager?.catchphrase ?? ""}`.trim(),
            partner_bot_handle: null,
            active_thread_id: scr.thread_id,
            updated_at: scr.updated_at,
          }),
        );
      }
    }

    // 3. Assemble villagers list with mastery, pending escalations, and context-aware banter
    const pendingEscalations = this.listPendingEscalationsForOwner(
      params.viewerActorId,
    );
    const pendingEscalationByBotId = new Map<string, CampEscalationView>();
    for (const esc of pendingEscalations) {
      if (!pendingEscalationByBotId.has(esc.bot_actor_id)) {
        pendingEscalationByBotId.set(esc.bot_actor_id, esc);
      }
    }

    const villagers: CampVillagerOverviewItem[] = allBots.map((bot) => {
      const villager: VillagerAvatarSpec =
        bot.villager ??
        resolveDefaultVillagerForBot({
          handle: bot.handle,
          displayName: bot.display_name,
          roleTitle: bot.role_title,
          bio: bot.bio,
          templateId: bot.bot_template_id,
        });
      const mastery = this.getBotMastery(bot.actor_id);
      const pendingEscalation =
        pendingEscalationByBotId.get(bot.actor_id) ?? null;
      const isViewerOwnedBot = bot.owner_handle === viewer.handle;
      const rawLiveActivity =
        params.activityTracker?.getBotActivity(bot.actor_id) ??
        dbFallbackActivities.get(bot.actor_id) ??
        null;
      const canViewerSeeLiveActivity =
        rawLiveActivity !== null &&
        (isViewerOwnedBot ||
          (rawLiveActivity.active_thread_id !== null &&
            Boolean(
              this.getMemberRow(
                rawLiveActivity.active_thread_id,
                params.viewerActorId,
              ),
            )) ||
          (rawLiveActivity.active_thread_id === null && !bot.owner_handle));
      const liveActivity =
        (canViewerSeeLiveActivity ? rawLiveActivity : null) ??
        buildAmbientShowcaseActivityForBot({
          handle: bot.handle,
          displayName: bot.display_name,
          villager,
          context: {
            memoryCount: mastery.memory_count,
            screenedCount: mastery.screened_count,
            matchedCount: mastery.matched_count,
            filteredCount: mastery.filtered_count,
            pendingEscalationVisitor: pendingEscalation?.visitor_name ?? null,
          },
        });

      return Object.freeze({
        actor_id: bot.actor_id,
        handle: bot.handle,
        display_name: bot.display_name,
        role_title: bot.role_title,
        bio: bot.bio,
        avatar_emoji: bot.avatar_emoji,
        avatar_hue: bot.avatar_hue,
        owner_handle: bot.owner_handle,
        is_mine: bot.owner_handle === viewer.handle,
        is_highlighted: highlightedBotIds.has(bot.actor_id),
        bot_template_id: bot.bot_template_id,
        villager,
        activity: liveActivity,
        mastery,
        pending_escalation: pendingEscalation,
      });
    });

    villagers.sort((a, b) => {
      if (a.is_highlighted !== b.is_highlighted) return a.is_highlighted ? -1 : 1;
      if (a.is_mine !== b.is_mine) return a.is_mine ? -1 : 1;
      const aActive = a.activity.activity_kind !== "idle" ? 1 : 0;
      const bActive = b.activity.activity_kind !== "idle" ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return a.handle.localeCompare(b.handle);
    });

    const { uncollected, recentCollected } = this.listCampHarvestsForOwner(
      params.viewerActorId,
    );
    const prosperity = this.getCampProsperity(params.viewerActorId);
    const visitorFunnel = this.buildCampVisitorFunnel(params.viewerActorId);

    return Object.freeze({
      villagers: Object.freeze(villagers),
      uncollected_harvests: uncollected,
      recent_collected_harvests: recentCollected,
      visitor_funnel: visitorFunnel,
      pending_escalations: pendingEscalations,
      prosperity,
      zones: CAMP_ZONES,
      catalog: CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
    });
  }

  // ─── v1.3 Retention Flywheel: Playbook Memories, Escalations, Morning Briefing & Visit Mode ───

  ensureV13CampFlywheelSeed(): void {
    const baseMs = Date.parse("2026-12-05T11:40:00.000Z");
    const isoAt = (offsetMinutes: number): string =>
      new Date(baseMs + offsetMinutes * 60_000).toISOString();

    this.runInTransaction(() => {
      // 1. Idempotently seed starter《避坑小本本》memories if table is empty
      const memCount = (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM platform_bot_memories")
          .get() as { readonly cnt: number }
      ).cnt;

      if (memCount === 0) {
        const insertMem = this.db.prepare(
          `INSERT OR IGNORE INTO platform_bot_memories (
             memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, source_session_id, created_at
           ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
        );

        const laozhangRow = this.getActorRowByHandle("laozhang");
        const laozhangHrRow = this.getActorRowByHandle("laozhang_hr");
        if (laozhangRow && laozhangHrRow) {
          insertMem.run(
            "mem_seed_laozhang_pitfall",
            laozhangHrRow.actor_id,
            laozhangRow.actor_id,
            "pitfall_avoid",
            "只做产妇月子餐、小锅炖汤或西点烘焙的师傅礼貌谢绝，必须有百人以上大锅快炒经验",
            isoAt(0),
          );
          insertMem.run(
            "mem_seed_laozhang_faq",
            laozhangHrRow.actor_id,
            laozhangRow.actor_id,
            "faq_answer",
            "询问食宿统一答复：包三餐与单间空调宿舍，试菜通过当天可办入住",
            isoAt(1),
          );
        }

        const aliceRow = this.getActorRowByHandle("alice");
        const screeningHelperRow = this.getActorRowByHandle("screening_helper");
        if (screeningHelperRow) {
          const ownerId = aliceRow?.actor_id ?? screeningHelperRow.actor_id;
          insertMem.run(
            "mem_seed_alice_pitfall",
            screeningHelperRow.actor_id,
            ownerId,
            "pitfall_avoid",
            "只做产妇月子餐、小锅炖汤或西点烘焙的师傅礼貌谢绝，必须有百人以上大锅快炒经验",
            isoAt(2),
          );
          insertMem.run(
            "mem_seed_alice_faq",
            screeningHelperRow.actor_id,
            ownerId,
            "faq_answer",
            "询问食宿统一答复：包三餐与单间空调宿舍，试菜通过当天可办入住",
            isoAt(3),
          );
        }

        const suqingRow = this.getActorRowByHandle("suqing");
        const suqingDeskRow = this.getActorRowByHandle("suqing_desk");
        if (suqingRow && suqingDeskRow) {
          insertMem.run(
            "mem_seed_suqing_pitfall",
            suqingDeskRow.actor_id,
            suqingRow.actor_id,
            "pitfall_avoid",
            "纯影楼古装写真精修或互免试拍礼貌谢绝，主打自然光婚礼与家庭纪实跟拍",
            isoAt(4),
          );
          insertMem.run(
            "mem_seed_suqing_faq",
            suqingDeskRow.actor_id,
            suqingRow.actor_id,
            "faq_answer",
            "询问精修与交付统一答复：底片全送，精修 60 张起，拍摄后 15 个工作日内交付成片",
            isoAt(5),
          );
        }
      }

      // 2. Idempotently seed vivid pending escalations (`🙋‍♂️ 等你拍板`) if table is empty
      const escCount = (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM platform_camp_escalations")
          .get() as { readonly cnt: number }
      ).cnt;

      if (escCount === 0) {
        const insertEsc = this.db.prepare(
          `INSERT OR IGNORE INTO platform_camp_escalations (
             escalation_id, owner_actor_id, bot_actor_id, visitor_name,
             question_text, options_json, status, chosen_answer,
             source_thread_id, created_at, resolved_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, NULL)`,
        );

        const aliceRow = this.getActorRowByHandle("alice");
        const screeningHelperRow = this.getActorRowByHandle("screening_helper");
        if (aliceRow && screeningHelperRow) {
          insertEsc.run(
            "esc_seed_alice_couple_room",
            aliceRow.actor_id,
            screeningHelperRow.actor_id,
            "陈师傅（12年食堂大厨）",
            "陈师傅问：试菜通过后能不能带家属住夫妻房？我拿不准主意，等您拍板！",
            JSON.stringify([
              "只包单间员工宿舍",
              "技术过硬可协调夫妻房",
              "先约明天试菜当面聊",
            ]),
            isoAt(6),
          );
        }

        const laozhangRow = this.getActorRowByHandle("laozhang");
        const laozhangHrRow = this.getActorRowByHandle("laozhang_hr");
        if (laozhangRow && laozhangHrRow) {
          insertEsc.run(
            "esc_seed_laozhang_overtime",
            laozhangRow.actor_id,
            laozhangHrRow.actor_id,
            "周师傅（9年大厂食堂主厨）",
            "周师傅问：厂里周末加餐补贴怎么算、试菜通过后能不能报销路费？我先举手请您拍板！",
            JSON.stringify([
              "周末加餐按1.5倍发补贴",
              "试菜通过入职满月报销路费",
              "先约后天来厂试菜当面定",
            ]),
            isoAt(7),
          );
        }
      }
    });
  }

  private awardProsperitySparksInternal(
    actorId: string,
    sparks: number,
    nowIso: string,
  ): void {
    const cleanSparks = Math.max(0, Math.round(sparks));
    if (cleanSparks === 0) {
      return;
    }
    this.db
      .prepare(
        `INSERT INTO platform_camp_prosperity (actor_id, leaves_points, harvested_count, updated_at)
         VALUES (?, ?, 0, ?)
         ON CONFLICT(actor_id) DO UPDATE SET
           leaves_points = leaves_points + excluded.leaves_points,
           updated_at = excluded.updated_at`,
      )
      .run(actorId, cleanSparks, nowIso);
  }

  private canEditBotPlaybook(botRow: ActorRow, viewerRow: ActorRow): boolean {
    if (botRow.owner_actor_id !== null) {
      return botRow.owner_actor_id === viewerRow.actor_id;
    }
    // Shared unowned system bots (`owner_actor_id IS NULL`) allow any authenticated user to add `/remember` rules
    return true;
  }

  private hydrateBotMemoryRow(
    row: BotMemoryRow,
    botHandleOverride?: string,
  ): BotMemoryRuleView {
    const botHandle =
      botHandleOverride ??
      this.getActorRowById(row.bot_actor_id)?.handle ??
      "screening_helper";
    const meta = BOT_MEMORY_RULE_META[row.rule_kind];
    return Object.freeze({
      memory_id: row.memory_id,
      bot_actor_id: row.bot_actor_id,
      bot_handle: botHandle,
      owner_actor_id: row.owner_actor_id,
      rule_kind: row.rule_kind,
      rule_kind_label_zh: meta.label_zh,
      prop_badge: meta.prop_badge,
      rule_text: row.rule_text,
      source_session_id: row.source_session_id ?? null,
      created_at: row.created_at,
    });
  }

  private hydrateCampEscalationRow(row: CampEscalationRow): CampEscalationView {
    const botRow = this.getActorRowById(row.bot_actor_id);
    const botPublic = botRow ? this.mapActorRow(botRow) : null;
    const botVillager: VillagerAvatarSpec =
      botPublic?.villager ??
      resolveDefaultVillagerForBot({
        handle: botRow?.handle ?? "screening_helper",
        displayName: botRow?.display_name ?? "工坊小助理",
      });
    let options: string[] = [];
    try {
      const parsed = JSON.parse(row.options_json) as unknown;
      if (Array.isArray(parsed)) {
        options = parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }
    } catch {
      options = [];
    }
    return Object.freeze({
      escalation_id: row.escalation_id,
      owner_actor_id: row.owner_actor_id,
      bot_actor_id: row.bot_actor_id,
      bot_handle: botRow?.handle ?? "screening_helper",
      bot_display_name: botRow?.display_name ?? "工坊小助理",
      bot_villager: botVillager,
      visitor_name: row.visitor_name,
      question_text: row.question_text,
      options: Object.freeze(options),
      status: row.status,
      chosen_answer: row.chosen_answer ?? null,
      source_thread_id: row.source_thread_id ?? null,
      created_at: row.created_at,
      resolved_at: row.resolved_at ?? null,
    });
  }

  listBotMemoriesForBot(botActorId: string): readonly BotMemoryRuleView[] {
    const botRow = this.getActorRowById(botActorId);
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_bot_memories
         WHERE bot_actor_id = ?
         ORDER BY created_at DESC`,
      )
      .all(botActorId) as unknown as BotMemoryRow[];
    return Object.freeze(
      rows.map((r) => this.hydrateBotMemoryRow(r, botRow?.handle)),
    );
  }

  getBotMastery(botActorId: string): BotMasteryView {
    const memRows = this.db
      .prepare(
        `SELECT rule_kind FROM platform_bot_memories WHERE bot_actor_id = ?`,
      )
      .all(botActorId) as unknown as { readonly rule_kind: BotMemoryRuleKind }[];

    const screeningStats = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status IN ('matched', 'handed_off') THEN 1 ELSE 0 END) AS matched_cnt,
           SUM(CASE WHEN status IN ('mismatched', 'declined') THEN 1 ELSE 0 END) AS filtered_cnt
         FROM screening_sessions
         WHERE assistant_bot_actor_id = ?`,
      )
      .get(botActorId) as {
      readonly total: number;
      readonly matched_cnt: number | null;
      readonly filtered_cnt: number | null;
    };

    const taskCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM workspace_tasks
           WHERE assigned_bot_actor_id = ? AND status IN ('delivered', 'accepted')`,
        )
        .get(botActorId) as { readonly cnt: number }
    ).cnt;

    const harvestCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM platform_camp_harvests
           WHERE bot_actor_id = ?`,
        )
        .get(botActorId) as { readonly cnt: number }
    ).cnt;

    return computeBotMastery({
      memoryCount: memRows.length,
      ruleKinds: memRows.map((r) => r.rule_kind),
      screenedCount: screeningStats.total,
      matchedCount: screeningStats.matched_cnt ?? 0,
      filteredCount: screeningStats.filtered_cnt ?? 0,
      completedWorkCount: taskCount + harvestCount,
    });
  }

  getBotPlaybook(params: {
    readonly botHandle: string;
    readonly viewerActorId: string;
  }): BotPlaybookView {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const botRow = this.requireActorRowByHandle(params.botHandle);
    if (botRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${botRow.handle}" is not a Bot.`,
      );
    }
    const canEdit = this.canEditBotPlaybook(botRow, viewer);
    return Object.freeze({
      bot: this.mapActorRow(botRow),
      mastery: this.getBotMastery(botRow.actor_id),
      memories: canEdit
        ? this.listBotMemoriesForBot(botRow.actor_id)
        : Object.freeze([]),
      can_edit: canEdit,
    });
  }

  addBotPlaybookRule(params: {
    readonly botHandle: string;
    readonly viewerActorId: string;
    readonly ruleKind: BotMemoryRuleKind;
    readonly ruleText: string;
    readonly sourceSessionId?: string | null;
  }): BotPlaybookRuleCreateResult {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const botRow = this.requireActorRowByHandle(params.botHandle);
    if (botRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${botRow.handle}" is not a Bot.`,
      );
    }
    if (!this.canEditBotPlaybook(botRow, viewer)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `只有 "@${botRow.handle}" 的主理人才能修改它的《避坑小本本》规则。`,
      );
    }
    if (!isValidBotMemoryRuleKind(params.ruleKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "rule_kind": expected must_ask, pitfall_avoid, faq_answer, or praise_pattern.',
      );
    }
    const cleanText = params.ruleText.trim().slice(0, 280);
    if (cleanText.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "rule_text 不能为空，请写下一条具体的交代或避坑经验。",
      );
    }

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const memoryId = `mem_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      this.db
        .prepare(
          `INSERT INTO platform_bot_memories (
             memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, source_session_id, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          memoryId,
          botRow.actor_id,
          viewer.actor_id,
          params.ruleKind,
          cleanText,
          params.sourceSessionId?.trim() || null,
          nowIso,
        );

      this.awardProsperitySparksInternal(viewer.actor_id, 10, nowIso);

      const createdRow = this.db
        .prepare("SELECT * FROM platform_bot_memories WHERE memory_id = ?")
        .get(memoryId) as unknown as BotMemoryRow;

      return Object.freeze({
        rule: this.hydrateBotMemoryRow(createdRow, botRow.handle),
        mastery: this.getBotMastery(botRow.actor_id),
        prosperity: this.getCampProsperity(viewer.actor_id),
        bot: this.mapActorRow(botRow),
      });
    });
  }

  deleteBotPlaybookRule(params: {
    readonly botHandle: string;
    readonly memoryId: string;
    readonly viewerActorId: string;
  }): {
    readonly deleted: true;
    readonly memory_id: string;
    readonly bot_handle: string;
    readonly mastery: BotMasteryView;
  } {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const botRow = this.requireActorRowByHandle(params.botHandle);
    if (botRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${botRow.handle}" is not a Bot.`,
      );
    }
    if (!this.canEditBotPlaybook(botRow, viewer)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `只有 "@${botRow.handle}" 的主理人才能删除它的《避坑小本本》规则。`,
      );
    }
    const existing = this.db
      .prepare(
        `SELECT * FROM platform_bot_memories
         WHERE memory_id = ? AND bot_actor_id = ?`,
      )
      .get(params.memoryId, botRow.actor_id) as BotMemoryRow | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Playbook memory rule "${params.memoryId}" not found for "@${botRow.handle}".`,
      );
    }
    if (
      botRow.owner_actor_id === null &&
      existing.owner_actor_id !== viewer.actor_id &&
      viewer.handle !== "alice"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `只能删除自己为共享助手 "@${botRow.handle}" 添加的《避坑小本本》规则。`,
      );
    }

    this.db
      .prepare("DELETE FROM platform_bot_memories WHERE memory_id = ?")
      .run(params.memoryId);

    return Object.freeze({
      deleted: true,
      memory_id: params.memoryId,
      bot_handle: botRow.handle,
      mastery: this.getBotMastery(botRow.actor_id),
    });
  }

  listPendingEscalationsForOwner(
    ownerActorId: string,
  ): readonly CampEscalationView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_camp_escalations
         WHERE owner_actor_id = ? AND status = 'pending'
         ORDER BY created_at DESC`,
      )
      .all(ownerActorId) as unknown as CampEscalationRow[];
    return Object.freeze(rows.map((r) => this.hydrateCampEscalationRow(r)));
  }

  resolveCampEscalation(params: {
    readonly escalationId: string;
    readonly viewerActorId: string;
    readonly chosenAnswer: string;
    readonly saveToPlaybook?: boolean;
  }): CampEscalationResolveResult {
    const row = this.db
      .prepare(
        "SELECT * FROM platform_camp_escalations WHERE escalation_id = ?",
      )
      .get(params.escalationId) as CampEscalationRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Camp escalation "${params.escalationId}" not found.`,
      );
    }
    if (row.owner_actor_id !== params.viewerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "只能拍板处理自己营地内的助手求助事件。",
      );
    }

    const cleanAnswer = params.chosenAnswer.trim().slice(0, 200);
    if (cleanAnswer.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "chosen_answer 不能为空，请选择或输入您的拍板答复。",
      );
    }

    if (row.status === "resolved") {
      return Object.freeze({
        escalation: this.hydrateCampEscalationRow(row),
        created_rule: null,
        mastery: this.getBotMastery(row.bot_actor_id),
        prosperity: this.getCampProsperity(params.viewerActorId),
        already_resolved: true,
      });
    }

    const shouldSaveToPlaybook = params.saveToPlaybook !== false;

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE platform_camp_escalations
           SET status = 'resolved', chosen_answer = ?, resolved_at = ?
           WHERE escalation_id = ? AND status = 'pending'`,
        )
        .run(cleanAnswer, nowIso, row.escalation_id);

      let createdRule: BotMemoryRuleView | null = null;
      if (shouldSaveToPlaybook) {
        const cleanedTopic = row.question_text
          .replace(/^[^：:]{1,24}[：:]\s*/, "")
          .replace(/(?:[？?！!。]\s*)?(?:我拿不准.*|我先举手.*|等您拍板.*|请您拍板.*)$/, "")
          .replace(/[？?！!。]+$/, "")
          .trim()
          .slice(0, 80);
        const topicPrefix =
          cleanedTopic.length > 0 ? cleanedTopic : row.visitor_name;
        const ruleText = `${topicPrefix} -> ${cleanAnswer}`.slice(0, 280);
        const memoryId = `mem_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
        this.db
          .prepare(
            `INSERT INTO platform_bot_memories (
               memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, source_session_id, created_at
             ) VALUES (?, ?, ?, 'faq_answer', ?, NULL, ?)`,
          )
          .run(
            memoryId,
            row.bot_actor_id,
            params.viewerActorId,
            ruleText,
            nowIso,
          );
        const createdMemRow = this.db
          .prepare("SELECT * FROM platform_bot_memories WHERE memory_id = ?")
          .get(memoryId) as unknown as BotMemoryRow;
        createdRule = this.hydrateBotMemoryRow(createdMemRow);
      }

      this.awardProsperitySparksInternal(params.viewerActorId, 15, nowIso);

      const updatedRow = this.db
        .prepare(
          "SELECT * FROM platform_camp_escalations WHERE escalation_id = ?",
        )
        .get(row.escalation_id) as unknown as CampEscalationRow;

      return Object.freeze({
        escalation: this.hydrateCampEscalationRow(updatedRow),
        created_rule: createdRule,
        mastery: this.getBotMastery(row.bot_actor_id),
        prosperity: this.getCampProsperity(params.viewerActorId),
        already_resolved: false,
      });
    });
  }

  private mapScreeningRowToFunnelItem(
    row: ScreeningSessionRow,
    options: {
      readonly viewerActorId: string;
      readonly isShowcaseFallback: boolean;
    },
  ): CampVisitorFunnelItem {
    const applicant = this.getActorRowById(row.applicant_actor_id);
    const bot = this.getActorRowById(row.assistant_bot_actor_id);
    const postRow = row.source_post_id
      ? (this.db
          .prepare("SELECT title FROM social_posts WHERE post_id = ?")
          .get(row.source_post_id) as { readonly title: string } | undefined)
      : undefined;

    let funnelStatus: CampVisitorFunnelStatus;
    if (row.status === "matched") {
      funnelStatus = "matched";
    } else if (row.status === "mismatched" || row.status === "declined") {
      funnelStatus = "mismatched";
    } else if (row.status === "handed_off") {
      funnelStatus = "handed_off";
    } else {
      funnelStatus = "screening";
    }

    const matchScore =
      row.match_score !== null
        ? row.match_score
        : funnelStatus === "matched"
          ? 90
          : funnelStatus === "mismatched"
            ? 22
            : funnelStatus === "handed_off"
              ? 92
              : 58;

    let verdictShortZh: string;
    if (funnelStatus === "matched") {
      verdictShortZh = "✅ 高匹配请入茶席";
    } else if (funnelStatus === "handed_off") {
      verdictShortZh = "🤝 主理人已接手直聊";
    } else if (funnelStatus === "mismatched") {
      verdictShortZh = row.reason_summary.includes("月子餐")
        ? "🙇 月子餐不符已礼貌送客"
        : "🙇 方向不符已礼貌送客";
    } else {
      verdictShortZh = "🍵 正在茶席核实细节";
    }

    const rawPostTitle = (postRow?.title || row.title || "需求初筛").trim();
    const postTitle = options.isShowcaseFallback
      ? `【广场示范】${rawPostTitle}`
      : rawPostTitle;
    const checkDetailZh = (
      row.reason_summary ||
      row.applicant_summary ||
      row.criteria_summary ||
      "助理正在接待确认核心需求"
    )
      .trim()
      .slice(0, 140);

    const canTakeover =
      !options.isShowcaseFallback &&
      row.host_actor_id === options.viewerActorId &&
      (row.status === "matched" ||
        row.status === "borderline" ||
        row.status === "collecting");

    return Object.freeze({
      funnel_id: options.isShowcaseFallback
        ? `showcase_${row.session_id}`
        : `funnel_${row.session_id}`,
      visitor_handle: applicant?.handle ?? "visitor",
      visitor_display_name: applicant?.display_name ?? "来访咨询者",
      visitor_emoji: applicant?.avatar_emoji ?? "🙂",
      bot_handle: bot?.handle ?? "screening_helper",
      bot_display_name: bot?.display_name ?? "初筛助理",
      post_title: postTitle,
      status: funnelStatus,
      match_score: matchScore,
      verdict_short_zh: verdictShortZh,
      check_detail_zh: checkDetailZh,
      thread_id: options.isShowcaseFallback ? null : row.thread_id,
      session_id: options.isShowcaseFallback ? null : row.session_id,
      can_takeover: canTakeover,
      updated_at: row.updated_at,
    });
  }

  buildCampVisitorFunnel(viewerActorId: string): readonly CampVisitorFunnelItem[] {
    const ownedBotRows = this.db
      .prepare(
        "SELECT actor_id FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ?",
      )
      .all(viewerActorId) as unknown as { readonly actor_id: string }[];
    const ownedBotIds = ownedBotRows.map((r) => r.actor_id);

    let realRows: ScreeningSessionRow[];
    if (ownedBotIds.length > 0) {
      const placeholders = ownedBotIds.map(() => "?").join(", ");
      realRows = this.db
        .prepare(
          `SELECT * FROM screening_sessions
           WHERE host_actor_id = ? OR assistant_bot_actor_id IN (${placeholders})
           ORDER BY updated_at DESC
           LIMIT 12`,
        )
        .all(viewerActorId, ...ownedBotIds) as unknown as ScreeningSessionRow[];
    } else {
      realRows = this.db
        .prepare(
          `SELECT * FROM screening_sessions
           WHERE host_actor_id = ?
           ORDER BY updated_at DESC
           LIMIT 12`,
        )
        .all(viewerActorId) as unknown as ScreeningSessionRow[];
    }

    const items: CampVisitorFunnelItem[] = realRows.map((row) =>
      this.mapScreeningRowToFunnelItem(row, {
        viewerActorId,
        isShowcaseFallback: false,
      }),
    );

    if (!this.cleanWorkspaceBootstrap && items.length < 2) {
      const seenSessionIds = new Set(realRows.map((r) => r.session_id));
      const needed = 3 - items.length;
      const showcaseRows = this.db
        .prepare(
          `SELECT * FROM screening_sessions
           WHERE source_kind = 'post'
           ORDER BY
             CASE WHEN session_id IN ('scr_seed_alice_wangshifu', 'scr_seed_alice_lijie') THEN 0 ELSE 1 END,
             updated_at DESC
           LIMIT 6`,
        )
        .all() as unknown as ScreeningSessionRow[];

      for (const sRow of showcaseRows) {
        if (items.length >= 3 || seenSessionIds.has(sRow.session_id)) {
          continue;
        }
        seenSessionIds.add(sRow.session_id);
        items.push(
          this.mapScreeningRowToFunnelItem(sRow, {
            viewerActorId,
            isShowcaseFallback: true,
          }),
        );
      }

      // Built-in showcase contrast fallback when running on a minimal DB with zero seeded sessions
      if (items.length === 0 && needed > 0) {
        const nowIso = new Date().toISOString();
        items.push(
          Object.freeze({
            funnel_id: "showcase_default_wangshifu",
            visitor_handle: "wangshifu",
            visitor_display_name: "王师傅 · 食堂大厨",
            visitor_emoji: "👨‍🍳",
            bot_handle: "screening_helper",
            bot_display_name: "小助 · 智能初筛助理",
            post_title: "【广场示范】急聘 200 人食堂大锅菜快炒主厨",
            status: "matched",
            match_score: 94,
            verdict_short_zh: "✅ 高匹配请入茶席",
            check_detail_zh:
              "10 年百人以上大食堂大锅菜快炒实战经验，持健康证且随时可试菜，高度契合！",
            thread_id: null,
            session_id: null,
            can_takeover: false,
            updated_at: nowIso,
          }),
          Object.freeze({
            funnel_id: "showcase_default_lijie",
            visitor_handle: "lijie",
            visitor_display_name: "李姐 · 母婴月子餐",
            visitor_emoji: "👩‍🍳",
            bot_handle: "screening_helper",
            bot_display_name: "小助 · 智能初筛助理",
            post_title: "【广场示范】急聘 200 人食堂大锅菜快炒主厨",
            status: "mismatched",
            match_score: 22,
            verdict_short_zh: "🙇 月子餐不符已礼貌送客",
            check_detail_zh:
              "擅长一对一母婴月子餐调理，与 200 人大锅快炒节奏不符，已礼貌致谢未打扰主人。",
            thread_id: null,
            session_id: null,
            can_takeover: false,
            updated_at: nowIso,
          }),
        );
      }
    }

    return Object.freeze(items);
  }

  private getTodayDateKey(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private resolveLeadReceptionBotForHost(
    hostRow: ActorRow,
    explicitBot?: ActorRow | null,
  ): ActorRow {
    if (explicitBot && explicitBot.kind === "bot") {
      return explicitBot;
    }
    if (hostRow.gatekeeper_bot_actor_id) {
      const gk = this.getActorRowById(hostRow.gatekeeper_bot_actor_id);
      if (gk && gk.kind === "bot") {
        return gk;
      }
    }
    const ownedBots = this.db
      .prepare(
        `SELECT * FROM platform_actors
         WHERE kind = 'bot' AND owner_actor_id = ?
         ORDER BY created_at ASC`,
      )
      .all(hostRow.actor_id) as unknown as ActorRow[];

    const screeningOwned = ownedBots.find(
      (b) =>
        b.bot_template_id === "tpl_hiring_screen" ||
        b.bot_template_id === "tpl_biz_gatekeeper" ||
        b.bot_template_id === "tpl_rental_idle" ||
        b.handle === "laozhang_hr" ||
        b.handle === "suqing_desk",
    );
    if (screeningOwned) {
      return screeningOwned;
    }
    if (hostRow.handle === "alice") {
      const helper = this.getActorRowByHandle("screening_helper");
      if (helper) {
        return helper;
      }
    }
    const guideOwned = ownedBots.find((b) => b.handle === "guide");
    if (guideOwned) {
      return guideOwned;
    }
    if (ownedBots[0]) {
      return ownedBots[0];
    }
    const existingSharedBot =
      this.getActorRowByHandle("screening_helper") ??
      this.getActorRowByHandle("guide") ??
      this.getActorRowByHandle("doc_helper");
    if (existingSharedBot) {
      return existingSharedBot;
    }
    return this.ensureDefaultScreeningBotRow();
  }

  getCampMorningBriefing(viewerActorId: string): CampMorningBriefingView {
    const viewer = this.requireActorRowById(viewerActorId);
    const todayKey = this.getTodayDateKey();
    const prosperityRow = this.db
      .prepare("SELECT * FROM platform_camp_prosperity WHERE actor_id = ?")
      .get(viewerActorId) as CampProsperityRow | undefined;
    const alreadyClaimedToday =
      prosperityRow?.last_briefing_date_key === todayKey;

    const leadBotRow = this.resolveLeadReceptionBotForHost(viewer);
    const leadBotPublic = this.mapActorRow(leadBotRow);
    const leadVillager =
      leadBotPublic.villager ??
      resolveDefaultVillagerForBot({
        handle: leadBotRow.handle,
        displayName: leadBotRow.display_name,
        roleTitle: leadBotRow.role_title,
        bio: leadBotRow.bio,
        templateId: leadBotRow.bot_template_id ?? null,
      });

    const funnel = this.buildCampVisitorFunnel(viewerActorId);
    const vipCandidates = funnel.filter((f) => f.status === "matched");
    const filteredExamples = funnel.filter((f) => f.status === "mismatched");

    const tasksCompleted = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM workspace_tasks
           WHERE requested_by_actor_id = ? AND status IN ('delivered', 'accepted')`,
        )
        .get(viewerActorId) as { readonly cnt: number }
    ).cnt;

    const uncollectedParcels = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM platform_camp_harvests
           WHERE owner_actor_id = ? AND collected_at IS NULL`,
        )
        .get(viewerActorId) as { readonly cnt: number }
    ).cnt;

    const ownedBotRows = this.db
      .prepare(
        "SELECT actor_id FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ?",
      )
      .all(viewerActorId) as unknown as { readonly actor_id: string }[];
    const relevantBotIds = new Set<string>(ownedBotRows.map((r) => r.actor_id));
    relevantBotIds.add(leadBotRow.actor_id);
    let playbookRulesCount = 0;
    if (relevantBotIds.size > 0) {
      const botIds = [...relevantBotIds];
      const placeholders = botIds.map(() => "?").join(", ");
      playbookRulesCount = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM platform_bot_memories
             WHERE bot_actor_id IN (${placeholders})`,
          )
          .get(...botIds) as { readonly cnt: number }
      ).cnt;
    }

    const totalVisitorsReceived = funnel.length;
    const mismatchesFiltered = filteredExamples.length;
    const highMatchesWaiting = vipCandidates.length;

    const headlineZh =
      highMatchesWaiting > 0
        ? `☀️ 早安 ${viewer.display_name}！值守已接待 ${String(totalVisitorsReceived)} 位来访，挡掉 ${String(mismatchesFiltered)} 位不符、留住 ${String(highMatchesWaiting)} 位高匹配贵宾`
        : `☀️ 早安 ${viewer.display_name}！营地夜间值守一切平稳，已按《避坑小本本》把关 ${String(totalVisitorsReceived)} 位来访`;

    const vipName = vipCandidates[0]
      ? `${vipCandidates[0].visitor_display_name}（${String(vipCandidates[0].match_score)}分）`
      : null;
    const filteredName = filteredExamples[0]?.visitor_display_name ?? null;

    const narrativeParts: string[] = [
      `${leadBotRow.display_name}向您晨间汇报：`,
    ];
    if (playbookRulesCount > 0) {
      narrativeParts.push(
        `我牢记您亲授的 ${String(playbookRulesCount)} 条《避坑小本本》规矩，`,
      );
    }
    if (filteredName) {
      narrativeParts.push(
        `已温和劝退「${filteredName}」等 ${String(mismatchesFiltered)} 位方向不符的咨询（全程未打扰您）；`,
      );
    }
    if (vipName) {
      narrativeParts.push(
        `同时为您请进贵宾茶席 1 位高匹配人选「${vipName}」，正等您亲自接手拍板！`,
      );
    }
    if (uncollectedParcels > 0) {
      narrativeParts.push(
        `成果邮筒里还有 ${String(uncollectedParcels)} 份包裹待签收，一键领取晨间星火开启元气一天吧 ✨`,
      );
    } else {
      narrativeParts.push("今天的营地运转井井有条，随时听候您的调度 ✨");
    }

    return Object.freeze({
      date_key: todayKey,
      already_claimed_today: alreadyClaimedToday,
      bonus_sparks: alreadyClaimedToday ? 0 : 20,
      lead_bot: Object.freeze({
        handle: leadBotRow.handle,
        display_name: leadBotRow.display_name,
        villager: leadVillager,
      }),
      stats: Object.freeze({
        total_visitors_received: totalVisitorsReceived,
        mismatches_filtered: mismatchesFiltered,
        high_matches_waiting: highMatchesWaiting,
        tasks_completed: tasksCompleted,
        uncollected_parcels: uncollectedParcels,
        playbook_rules_count: playbookRulesCount,
      }),
      headline_zh: headlineZh,
      narrative_zh: narrativeParts.join(""),
      vip_candidates: Object.freeze(vipCandidates),
      filtered_examples: Object.freeze(filteredExamples),
    });
  }

  claimCampMorningBriefing(params: {
    readonly viewerActorId: string;
    readonly collectAllParcels?: boolean;
  }): CampMorningBriefingClaimResult {
    this.requireActorRowById(params.viewerActorId);
    const todayKey = this.getTodayDateKey();
    const shouldCollectParcels = params.collectAllParcels !== false;

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const existing = this.db
        .prepare("SELECT * FROM platform_camp_prosperity WHERE actor_id = ?")
        .get(params.viewerActorId) as CampProsperityRow | undefined;

      let claimedNow = false;
      let briefingSparks = 0;

      if (existing?.last_briefing_date_key !== todayKey) {
        claimedNow = true;
        briefingSparks = 20;
        this.db
          .prepare(
            `INSERT INTO platform_camp_prosperity (
               actor_id, leaves_points, harvested_count, last_briefing_date_key, updated_at
             ) VALUES (?, 20, 0, ?, ?)
             ON CONFLICT(actor_id) DO UPDATE SET
               leaves_points = leaves_points + 20,
               last_briefing_date_key = excluded.last_briefing_date_key,
               updated_at = excluded.updated_at`,
          )
          .run(params.viewerActorId, todayKey, nowIso);
      }

      let parcelsCollectedCount = 0;
      let parcelSparksGained = 0;
      if (shouldCollectParcels) {
        const parcelRes = this.collectAllCampHarvests(params.viewerActorId);
        parcelsCollectedCount = parcelRes.collected_count;
        parcelSparksGained = parcelRes.leaves_gained;
      }

      const totalSparks = briefingSparks + parcelSparksGained;
      const prosperity = this.getCampProsperity(params.viewerActorId);

      let celebrationText: string;
      if (claimedNow && parcelsCollectedCount > 0) {
        celebrationText = `☀️ 晨间早报签收成功！领走 +20 晨间星火并顺手拆开 ${String(parcelsCollectedCount)} 份成果包裹，合计 +${String(totalSparks)} ✨ 工坊星火！`;
      } else if (claimedNow) {
        celebrationText = `☀️ 早安主理人！已签收今日营地早报，工坊星火 +20 ✨，伙伴们元气满满开工啦！`;
      } else if (parcelsCollectedCount > 0) {
        celebrationText = `🎁 今日早报已经签收过啦，顺手帮您收下了 ${String(parcelsCollectedCount)} 份新成果包裹（+${String(parcelSparksGained)} ✨）！`;
      } else {
        celebrationText = "☀️ 今日营地早报已经签收完毕，明天早上再来领取新的晨间星火吧～";
      }

      return Object.freeze({
        date_key: todayKey,
        claimed_now: claimedNow,
        sparks_gained: totalSparks,
        parcels_collected_count: parcelsCollectedCount,
        parcel_sparks_gained: parcelSparksGained,
        prosperity,
        celebration_text: celebrationText,
      });
    });
  }

  resolveCampVisitTarget(hostHandle: string): {
    readonly host: ActorRow;
    readonly requestedBot: ActorRow | null;
    readonly receptionBot: ActorRow;
  } {
    const target = this.requireActorRowByHandle(hostHandle);
    if (target.kind === "bot") {
      const ownerRow = target.owner_actor_id
        ? this.getActorRowById(target.owner_actor_id)
        : null;
      const host =
        ownerRow ?? this.getActorRowByHandle("alice") ?? target;
      return Object.freeze({
        host,
        requestedBot: target,
        receptionBot: target,
      });
    }

    const receptionBot = this.resolveLeadReceptionBotForHost(target);
    return Object.freeze({
      host: target,
      requestedBot: null,
      receptionBot,
    });
  }

  private isPostPubliclyShowcaseableForViewer(
    post: PostRow,
    viewerActorId: string | null,
  ): boolean {
    if (this.governance.isTargetModeratedRemoved("post", post.post_id)) {
      return false;
    }
    if (
      this.distribution.isPostStewardFilteredForViewer(
        post.post_id,
        post.author_actor_id,
        viewerActorId,
      )
    ) {
      return false;
    }
    if (
      viewerActorId &&
      this.isBlockedEitherDirection(viewerActorId, post.author_actor_id)
    ) {
      return false;
    }
    if (!post.channel_thread_id) {
      return true;
    }
    const ch = this.db
      .prepare("SELECT is_public FROM im_threads WHERE thread_id = ? LIMIT 1")
      .get(post.channel_thread_id) as { readonly is_public: number } | undefined;
    if (ch?.is_public === 1) {
      return true;
    }
    if (!viewerActorId) {
      return false;
    }
    return Boolean(this.getMemberRow(post.channel_thread_id, viewerActorId));
  }

  getLatestScreeningPostForHost(
    hostActorId: string,
    viewerActorId: string | null = null,
  ): PostRow | null {
    const rows = this.db
      .prepare(
        `SELECT * FROM social_posts
         WHERE author_actor_id = ? AND screening_enabled = 1
         ORDER BY created_at DESC
         LIMIT 12`,
      )
      .all(hostActorId) as unknown as PostRow[];
    return (
      rows.find((r) => this.isPostPubliclyShowcaseableForViewer(r, viewerActorId)) ??
      null
    );
  }

  /**
   * Strictly privacy-safe public camp preview for visiting another host's camp.
   * NEVER exposes private threads, private escalations, uncollected harvests,
   * or other applicants' private messages/names.
   */
  getCampVisitOverview(params: {
    readonly hostHandle: string;
    readonly viewerActorId: string;
  }): CampVisitOverviewView {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const { host, receptionBot } = this.resolveCampVisitTarget(params.hostHandle);
    const hostPublic = this.mapActorRow(host);
    const isSelf = host.actor_id === viewer.actor_id;

    const rawProsperity = this.getCampProsperity(host.actor_id);
    const prosperity: CampVisitProsperityView = Object.freeze({
      level: rawProsperity.level,
      level_title: rawProsperity.level_title,
      leaves_points: rawProsperity.leaves_points,
    });

    const openPostRows = this.db
      .prepare(
        `SELECT * FROM social_posts
         WHERE author_actor_id = ?
         ORDER BY screening_enabled DESC, created_at DESC
         LIMIT 24`,
      )
      .all(host.actor_id) as unknown as PostRow[];
    const openPosts = openPostRows
      .filter((p) =>
        this.isPostPubliclyShowcaseableForViewer(p, viewer.actor_id),
      )
      .slice(0, 6)
      .map((p) => this.hydratePostRow(p, viewer.actor_id));

    const receptionPublic = this.mapActorRow(receptionBot);
    const receptionVillager =
      receptionPublic.villager ??
      resolveDefaultVillagerForBot({
        handle: receptionBot.handle,
        displayName: receptionBot.display_name,
        roleTitle: receptionBot.role_title,
        bio: receptionBot.bio,
        templateId: receptionBot.bot_template_id ?? null,
      });
    const receptionMastery = this.getBotMastery(receptionBot.actor_id);

    const topOpenPostTitle = openPosts[0]?.title?.trim() ?? "";
    const customWelcomeTip = (host.gatekeeper_welcome_tip ?? "").trim();
    const welcomeBubbleZh =
      customWelcomeTip.length > 0
        ? customWelcomeTip.slice(0, 140)
        : topOpenPostTitle.length > 0
          ? `欢迎来 ${host.display_name} 的营地串门！我是迎宾助理 ${receptionBot.display_name}，想聊「${topOpenPostTitle.slice(0, 26)}」或咨询合作都可以直接跟我说～ ${receptionVillager.catchphrase}`.trim()
          : `欢迎来 ${host.display_name} 的营地做客！我是迎宾助理 ${receptionBot.display_name}，请坐下喝杯热茶，有什么来意随时告诉我～ ${receptionVillager.catchphrase}`.trim();

    // Companion bots: strictly owned by host (up to 3, excluding receptionBot),
    // with public polite ambient copy only (zero private threads or applicant names!)
    const ownedBotRows = this.db
      .prepare(
        `SELECT * FROM platform_actors
         WHERE kind = 'bot' AND owner_actor_id = ? AND actor_id != ?
         ORDER BY created_at ASC
         LIMIT 3`,
      )
      .all(host.actor_id, receptionBot.actor_id) as unknown as ActorRow[];

    const companionBots: CampVisitCompanionBotView[] = ownedBotRows.map(
      (bRow) => {
        const bPublic = this.mapActorRow(bRow);
        const bVillager =
          bPublic.villager ??
          resolveDefaultVillagerForBot({
            handle: bRow.handle,
            displayName: bRow.display_name,
            roleTitle: bRow.role_title,
            bio: bRow.bio,
            templateId: bRow.bot_template_id ?? null,
          });
        const zone = inferPreferredWorkZoneForBot({
          handle: bRow.handle,
          templateId: bRow.bot_template_id ?? null,
          roleTitle: bRow.role_title,
        });
        const zoneLabel = CAMP_ZONE_LABELS[zone];
        return Object.freeze({
          actor: bPublic,
          villager: bVillager,
          mastery: this.getBotMastery(bRow.actor_id),
          activity_bubble_zh:
            `在${zoneLabel}专注打理营地事务，欢迎串门做客 ${bVillager.catchphrase}`.trim(),
          zone,
        });
      },
    );

    return Object.freeze({
      host: hostPublic,
      is_self: isSelf,
      prosperity,
      reception_bot: Object.freeze({
        actor: receptionPublic,
        villager: receptionVillager,
        mastery: receptionMastery,
        welcome_bubble_zh: welcomeBubbleZh,
      }),
      companion_bots: Object.freeze(companionBots),
      open_posts: Object.freeze(openPosts),
    });
  }

  listCampFeaturedHosts(viewerActorId: string): readonly CampFeaturedHostView[] {
    const viewer = this.requireActorRowById(viewerActorId);
    const preferredHandles = ["laozhang", "suqing", "alice", "ajie"];
    const selectedRows: ActorRow[] = [];
    const seenIds = new Set<string>();

    for (const h of preferredHandles) {
      const row = this.getActorRowByHandle(h);
      if (row && row.kind === "human" && !seenIds.has(row.actor_id)) {
        seenIds.add(row.actor_id);
        selectedRows.push(row);
      }
    }

    if (selectedRows.length < 4) {
      const extras = this.db
        .prepare(
          `SELECT * FROM platform_actors
           WHERE kind = 'human'
           ORDER BY created_at ASC
           LIMIT 8`,
        )
        .all() as unknown as ActorRow[];
      for (const extra of extras) {
        if (selectedRows.length >= 4) break;
        if (!seenIds.has(extra.actor_id)) {
          seenIds.add(extra.actor_id);
          selectedRows.push(extra);
        }
      }
    }

    const items: CampFeaturedHostView[] = selectedRows.map((hostRow) => {
      const hostPublic = this.mapActorRow(hostRow);
      const prosperity = this.getCampProsperity(hostRow.actor_id);
      const receptionBot = this.resolveLeadReceptionBotForHost(hostRow);
      const receptionPublic = this.mapActorRow(receptionBot);
      const receptionVillager =
        receptionPublic.villager ??
        resolveDefaultVillagerForBot({
          handle: receptionBot.handle,
          displayName: receptionBot.display_name,
          roleTitle: receptionBot.role_title,
          bio: receptionBot.bio,
          templateId: receptionBot.bot_template_id ?? null,
        });
      const mastery = this.getBotMastery(receptionBot.actor_id);
      const hostPostRows = this.db
        .prepare(
          `SELECT * FROM social_posts
           WHERE author_actor_id = ?
           ORDER BY screening_enabled DESC, created_at DESC
           LIMIT 24`,
        )
        .all(hostRow.actor_id) as unknown as PostRow[];
      const visibleHostPosts = hostPostRows.filter((p) =>
        this.isPostPubliclyShowcaseableForViewer(p, viewer.actor_id),
      );
      const openPostsCount = visibleHostPosts.length;
      const topPost = visibleHostPosts[0];

      const tagline = topPost?.title
        ? `热招/热聊：${topPost.title.slice(0, 28)}`
        : hostRow.role_title || hostRow.bio.slice(0, 28) || "欢迎来营地喝茶串门";

      return Object.freeze({
        host: hostPublic,
        prosperity_level: prosperity.level,
        prosperity_title: prosperity.level_title,
        reception_bot_handle: receptionBot.handle,
        reception_bot_name: receptionBot.display_name,
        reception_villager: receptionVillager,
        reception_mastery_title: mastery.title_zh,
        open_posts_count: openPostsCount,
        welcome_tagline_zh: tagline,
        is_self: hostRow.actor_id === viewer.actor_id,
      });
    });

    // Place neighbor camps ahead of own camp for quick "串门" discovery
    items.sort((a, b) => {
      if (a.is_self !== b.is_self) return a.is_self ? 1 : -1;
      return b.open_posts_count - a.open_posts_count;
    });

    return Object.freeze(items);
  }

  // ─── Clean Workspace Bootstrap (default live workspace: zero fake use cases) ───

  /**
   * Minimal clean workspace bootstrap for local live launches (`cleanWorkspaceBootstrap: true`):
   * - Ensures ONLY 1 clean default human owner (`act_alice` / `@alice`, display_name `"Me"`,
   *   empty bio & role_title, avatar `"A"`, hue `220`)
   * - Ensures their empty `Saved Messages` (`我的收藏`, 0 messages)
   * - Ensures 3 clean general-purpose built-in assistants (`@doc_helper` `"文档助手"`,
   *   `@data_helper` `"分析助手"`, `@guide` `"接待助手"`) with neutral bios and villager specs,
   *   and 0 pre-populated chat threads, tasks, Plaza posts, or showcase Circles
   * - Marks `platform_onboarding_progress` completed (`step1..step3 = 1`, `guide_thread_id = NULL`)
   *   so no tutorial banners or guide threads clutter the workspace.
   */
  ensureCleanWorkspaceBootstrap(): void {
    const nowIso = new Date().toISOString();
    this.runInTransaction(() => {
      // 1. Single clean default human owner (`act_alice`, handle `alice`, display_name `Me`)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO platform_actors (
             actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
             bio, role_title, password_hash, is_demo_account, owner_actor_id,
             bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
             cloud_model, system_prompt, default_permission_profile,
             slash_commands_json, online_state, created_at, updated_at
           ) VALUES (
             'act_alice', 'alice', 'Me', 'human', 220, 'A',
             '', '', NULL, 1, NULL,
             NULL, NULL, NULL, NULL,
             NULL, '', NULL,
             '[]', 'online', ?, ?
           )`,
        )
        .run(nowIso, nowIso);

      const ownerRow =
        this.getActorRowById("act_alice") ?? this.getActorRowByHandle("alice");
      if (!ownerRow) {
        return;
      }

      // 2. Empty Saved Messages (`我的收藏`, 0 fake messages)
      this.ensureSavedMessagesThread(ownerRow.actor_id);

      // 3. Three clean general-purpose built-in shared assistants (owner_actor_id = NULL, 0 fake threads/tasks)
      const insertCleanBot = this.db.prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, NULL, 0, NULL, 'builtin', NULL, ?, NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?)`,
      );

      insertCleanBot.run(
        "act_bot_doc_writer",
        "doc_helper",
        "文档助手",
        206,
        "📝",
        "协助整理资料、起草文稿与提炼要点。",
        "文档与写作助手",
        null,
        "你是文档助手，协助用户整理资料、起草文稿、润色表达并提炼清晰要点。",
        JSON.stringify([
          { cmd: "/draft", desc: "起草或整理文稿" },
          { cmd: "/summarize", desc: "提炼核心要点" },
        ]),
        nowIso,
        nowIso,
      );

      insertCleanBot.run(
        "act_bot_data_analyst",
        "data_helper",
        "分析助手",
        162,
        "📊",
        "协助梳理表格、对比方案与归纳结论。",
        "分析与对比助手",
        null,
        "你是分析助手，协助用户分析数据表格、对比多套方案并输出结构化结论。",
        JSON.stringify([
          { cmd: "/analyze", desc: "分析数据或对比方案" },
          { cmd: "/review", desc: "复核细节与完整性" },
        ]),
        nowIso,
        nowIso,
      );

      insertCleanBot.run(
        "act_bot_guide",
        "guide",
        "接待助手",
        168,
        "🧭",
        "协助接待来访咨询、了解需求与解答常见问题。",
        "接待与咨询助手",
        "builtin-guide",
        "你是接待助手，礼貌清晰地接待来访咨询、了解对方需求并协助整理要点。",
        JSON.stringify([
          { cmd: "/help", desc: "查看常用协助能力" },
          { cmd: "/status", desc: "查看当前助手状态" },
        ]),
        nowIso,
        nowIso,
      );

      // Migrate pre-existing clean-workspace system bots that were previously attributed to `act_alice`
      this.db.exec(`
        UPDATE platform_actors
        SET owner_actor_id = NULL
        WHERE kind = 'bot'
          AND handle IN ('doc_helper', 'data_helper', 'screening_helper', 'guide', 'agy_architect', 'agy_reviewer', 'claude_reviewer')
          AND owner_actor_id = 'act_alice';
      `);

      this.ensureBuiltinVillagerSpecs();

      // 4. Mark onboarding completed (`step1..step3 = 1`) so no onboarding banners or guide threads appear
      this.db
        .prepare(
          `INSERT INTO platform_onboarding_progress (
             actor_id, guide_thread_id, step1_demo_done, step2_bot_adopted,
             step3_post_published, adopted_bot_handle, updated_at
           ) VALUES (?, NULL, 1, 1, 1, NULL, ?)
           ON CONFLICT(actor_id) DO UPDATE SET
             step1_demo_done = 1,
             step2_bot_adopted = 1,
             step3_post_published = 1,
             updated_at = excluded.updated_at`,
        )
        .run(ownerRow.actor_id, nowIso);
    });
  }

  // ─── Rich Initial Seed Data (runs ONLY on empty SQLite DB) ───────────────

  seedInitialDataIfEmpty(): boolean {
    const existing = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM platform_actors")
      .get() as { readonly cnt: number };
    if (existing.cnt > 0) {
      return false;
    }

    const baseMs = Date.parse("2026-12-05T08:00:00.000Z");
    const isoAt = (offsetMinutes: number): string =>
      new Date(baseMs + offsetMinutes * 60_000).toISOString();

    this.runInTransaction(() => {
      const insertActor = this.db.prepare(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           system_prompt, default_permission_profile, slash_commands_json,
           online_state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      // 1. Pre-seeded Humans (@alice, @bob, @maya)
      insertActor.run(
        "act_alice",
        "alice",
        "林晓 Alice",
        "human",
        215,
        "🧭",
        "打磨人机协作产品体验，让团队与 AI Agent 像在 Telegram 群聊一样自然默契。",
        "产品负责人 · BotCamp Core",
        1,
        null,
        null,
        null,
        null,
        null,
        "",
        null,
        "[]",
        "online",
        isoAt(0),
        isoAt(0),
      );
      insertActor.run(
        "act_bob",
        "bob",
        "陈默 Bob",
        "human",
        155,
        "🛠️",
        "关注本地优先架构、SQLite WAL、受控沙箱与分布式实时消息流。",
        "全栈系统工程师",
        1,
        null,
        null,
        null,
        null,
        null,
        "",
        null,
        "[]",
        "online",
        isoAt(1),
        isoAt(1),
      );
      insertActor.run(
        "act_maya",
        "maya",
        "苏玛雅 Maya",
        "human",
        330,
        "✨",
        "记录 AI 协作工作流实战笔记，每周整理工程与产品灵感频道。",
        "独立创作者 & 社区编辑",
        1,
        null,
        null,
        null,
        null,
        null,
        "",
        null,
        "[]",
        "online",
        isoAt(2),
        isoAt(2),
      );

      // 2. Pre-seeded Bots (@agy_coder, @claude_reviewer, @deepseek_analyst)
      insertActor.run(
        "act_agy_coder",
        "agy_coder",
        "Antigravity 架构师",
        "bot",
        258,
        "⚡",
        "直连本机 Antigravity OAR 运行时，在隔离工作区分析代码库、重构架构并输出可审批 Unified Diff。",
        "本地受控代码架构师",
        0,
        "act_alice",
        "local_oar",
        "antigravity",
        "oar-antigravity-local",
        null,
        "你是 Antigravity 架构师，专注在受控隔离副本内进行清晰、类型安全的工程设计与代码实现。",
        "managed_workspace",
        JSON.stringify([
          { cmd: "/task", desc: "在受控工作区执行代码修改或文档生成任务" },
          { cmd: "/review", desc: "深度审查架构边界、类型安全与潜在缺陷" },
          { cmd: "/summarize", desc: "提炼群聊或帖子核心结论与行动清单" },
          { cmd: "/publish", desc: "将已验收任务产物整理发布到动态广场" },
        ]),
        "online",
        isoAt(3),
        isoAt(3),
      );

      insertActor.run(
        "act_claude_reviewer",
        "claude_reviewer",
        "Claude 代码审阅官",
        "bot",
        28,
        "🔎",
        "绑定本机 Claude OAR 引擎，擅长并发边界审计、安全合规复核与测试用例补全。",
        "安全与代码质量审阅专家",
        0,
        null,
        "local_oar",
        "claude",
        "oar-claude-local",
        null,
        "你是 Claude 代码审阅官，以严谨的视角指出并发竞态、权限越界和可维护性隐患。",
        "read_only_probe",
        JSON.stringify([
          { cmd: "/review", desc: "逐行审查 Diff 安全风险与回归影响" },
          { cmd: "/audit", desc: "检查权限隔离、数据流边界与错误处理" },
          { cmd: "/summarize", desc: "输出精炼的审阅结论与修改建议" },
        ]),
        "online",
        isoAt(4),
        isoAt(4),
      );

      insertActor.run(
        "act_deepseek_analyst",
        "deepseek_analyst",
        "DeepSeek 研究员",
        "bot",
        192,
        "🧠",
        "通过云端兼容 API 实时流式推理，协助拆解技术方案、对比竞品架构并撰写深度长文。",
        "云端深度推理与行业分析师",
        0,
        "act_alice",
        "cloud_api",
        null,
        "cloud-deepseek",
        "prov_deepseek",
        "你是 DeepSeek 行业研究员，擅长结构化拆解技术趋势、方案权衡与清晰可读的专栏草稿。",
        "read_only_probe",
        JSON.stringify([
          { cmd: "/analyze", desc: "深度拆解方案利弊、成本与演进路径" },
          { cmd: "/summarize", desc: "快速提炼长帖或讨论串的关键要点" },
          { cmd: "/draft", desc: "起草频道专栏、PRD 提纲或复盘纪要" },
        ]),
        "online",
        isoAt(5),
        isoAt(5),
      );

      // 3. Initial Follow Graph
      const insertFollow = this.db.prepare(
        `INSERT INTO platform_follows (follower_actor_id, followee_actor_id, created_at)
         VALUES (?, ?, ?)`,
      );
      const follows: readonly [string, string][] = [
        ["act_alice", "act_bob"],
        ["act_alice", "act_maya"],
        ["act_alice", "act_agy_coder"],
        ["act_alice", "act_claude_reviewer"],
        ["act_bob", "act_alice"],
        ["act_bob", "act_maya"],
        ["act_bob", "act_agy_coder"],
        ["act_bob", "act_claude_reviewer"],
        ["act_maya", "act_alice"],
        ["act_maya", "act_bob"],
        ["act_maya", "act_deepseek_analyst"],
        ["act_maya", "act_agy_coder"],
        ["act_agy_coder", "act_alice"],
        ["act_agy_coder", "act_bob"],
        ["act_deepseek_analyst", "act_maya"],
        ["act_deepseek_analyst", "act_alice"],
      ];
      for (let i = 0; i < follows.length; i += 1) {
        const pair = follows[i];
        if (pair) {
          insertFollow.run(pair[0], pair[1], isoAt(6 + i));
        }
      }

      // 4. IM Threads: Supergroup, DMs, and Public Channels
      const insertThread = this.db.prepare(
        `INSERT INTO im_threads (
           thread_id, thread_kind, direct_pair_key, handle, title, description,
           avatar_hue, avatar_emoji, workspace_label, is_public,
           created_by_actor_id, created_at, updated_at, last_message_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertMember = this.db.prepare(
        `INSERT INTO im_members (
           thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
         ) VALUES (?, ?, ?, ?, 0, ?, ?)`,
      );

      // 4a. Multi-human + Multi-bot Supergroup
      insertThread.run(
        "thr_hq_supergroup",
        "group",
        null,
        null,
        "BotCamp 核心研发协作群",
        "产品、工程与本地/云端 AI Agent 共同协作的主战场，支持 @Bot 触发任务与 Diff 审批。",
        235,
        "🚀",
        "botcamp-monorepo · managed_workspace",
        0,
        "act_alice",
        isoAt(10),
        isoAt(58),
        isoAt(58),
      );
      insertMember.run("thr_hq_supergroup", "act_alice", "owner", 1, 4, isoAt(10));
      insertMember.run("thr_hq_supergroup", "act_bob", "admin", 1, 5, isoAt(10));
      insertMember.run("thr_hq_supergroup", "act_maya", "member", 0, 5, isoAt(10));
      insertMember.run("thr_hq_supergroup", "act_agy_coder", "bot", 0, 5, isoAt(10));
      insertMember.run("thr_hq_supergroup", "act_claude_reviewer", "bot", 0, 5, isoAt(10));

      // 4b. Direct Chat: @alice <-> @agy_coder
      insertThread.run(
        "thr_dm_alice_agy",
        "direct",
        buildDirectPairKey("act_alice", "act_agy_coder"),
        null,
        "",
        "",
        258,
        "⚡",
        "botcamp-monorepo · managed_workspace",
        0,
        "act_alice",
        isoAt(12),
        isoAt(44),
        isoAt(44),
      );
      insertMember.run("thr_dm_alice_agy", "act_alice", "member", 0, 2, isoAt(12));
      insertMember.run("thr_dm_alice_agy", "act_agy_coder", "bot", 0, 2, isoAt(12));

      // 4c. Direct Chat: @alice <-> @bob
      insertThread.run(
        "thr_dm_alice_bob",
        "direct",
        buildDirectPairKey("act_alice", "act_bob"),
        null,
        "",
        "",
        155,
        "🛠️",
        null,
        0,
        "act_alice",
        isoAt(15),
        isoAt(52),
        isoAt(52),
      );
      insertMember.run("thr_dm_alice_bob", "act_alice", "member", 0, 3, isoAt(15));
      insertMember.run("thr_dm_alice_bob", "act_bob", "member", 0, 2, isoAt(15));

      // 4d. Direct Chat: @maya <-> @deepseek_analyst
      insertThread.run(
        "thr_dm_maya_deepseek",
        "direct",
        buildDirectPairKey("act_maya", "act_deepseek_analyst"),
        null,
        "",
        "",
        192,
        "🧠",
        null,
        0,
        "act_maya",
        isoAt(18),
        isoAt(48),
        isoAt(48),
      );
      insertMember.run("thr_dm_maya_deepseek", "act_maya", "member", 0, 2, isoAt(18));
      insertMember.run("thr_dm_maya_deepseek", "act_deepseek_analyst", "bot", 0, 2, isoAt(18));

      // 4e. Public Channel 1: 工程架构周刊
      insertThread.run(
        "thr_ch_engineering",
        "channel",
        null,
        "engineering_weekly",
        "工程架构周刊",
        "分享受控沙箱、实时消息同步、SQLite WAL 持久化与 AI Agent 架构落地实践。",
        205,
        "📐",
        null,
        1,
        "act_alice",
        isoAt(8),
        isoAt(55),
        isoAt(55),
      );
      insertMember.run("thr_ch_engineering", "act_alice", "owner", 0, 1, isoAt(8));
      insertMember.run("thr_ch_engineering", "act_bob", "admin", 0, 1, isoAt(8));
      insertMember.run("thr_ch_engineering", "act_maya", "subscriber", 0, 1, isoAt(8));

      // 4f. Public Channel 2: AI 协作灵感库
      insertThread.run(
        "thr_ch_ai_workflows",
        "channel",
        null,
        "ai_workflows",
        "AI 协作灵感库",
        "精选人机群聊范式、Prompt 模板与从动态广场一键转发 @Bot 执行的真实案例。",
        312,
        "💡",
        null,
        1,
        "act_maya",
        isoAt(9),
        isoAt(50),
        isoAt(50),
      );
      insertMember.run("thr_ch_ai_workflows", "act_maya", "owner", 0, 1, isoAt(9));
      insertMember.run("thr_ch_ai_workflows", "act_deepseek_analyst", "admin", 0, 1, isoAt(9));
      insertMember.run("thr_ch_ai_workflows", "act_alice", "subscriber", 0, 1, isoAt(9));
      insertMember.run("thr_ch_ai_workflows", "act_bob", "subscriber", 0, 1, isoAt(9));

      // 5. Workspace Tasks & Artifacts
      const sseDiff = [
        "--- a/services/api/src/reconnect-buffer.ts",
        "+++ b/services/api/src/reconnect-buffer.ts",
        "@@ -12,6 +12,14 @@ export class EventReplayBuffer<T> {",
        "   push(seq: number, event: T): void {",
        "     this.entries.push({ seq, event });",
        "+    if (this.entries.length > this.capacity) {",
        "+      this.entries.shift();",
        "+    }",
        "+  }",
        "+",
        "+  since(lastEventSeq: number): readonly T[] {",
        "+    return this.entries",
        "+      .filter((item) => item.seq > lastEventSeq)",
        "+      .map((item) => item.event);",
        "   }",
        " }",
      ].join("\n");

      const sseCode = [
        "export interface SequencedEntry<T> {",
        "  readonly seq: number;",
        "  readonly event: T;",
        "}",
        "",
        "export class EventReplayBuffer<T> {",
        "  private readonly entries: SequencedEntry<T>[] = [];",
        "  private readonly capacity: number;",
        "",
        "  constructor(capacity = 250) {",
        "    this.capacity = capacity;",
        "  }",
        "",
        "  push(seq: number, event: T): void {",
        "    this.entries.push({ seq, event });",
        "    if (this.entries.length > this.capacity) {",
        "      this.entries.shift();",
        "    }",
        "  }",
        "",
        "  since(lastEventSeq: number): readonly T[] {",
        "    return this.entries",
        "      .filter((item) => item.seq > lastEventSeq)",
        "      .map((item) => item.event);",
        "  }",
        "}",
      ].join("\n");

      this.createWorkspaceTask({
        explicitTaskId: "wt_sse_reconnect_guard",
        threadId: "thr_hq_supergroup",
        messageId: "msg_seed_hq_2",
        title: "SSE 断线重连 Last-Event-ID 环形回放保护",
        goal: "为实时 SSE 事件总线补充有界环形回放缓冲区，确保网络闪断重连时不丢消息且不泄漏内存。",
        requestedByActorId: "act_alice",
        assignedBotActorId: "act_agy_coder",
        permissionProfile: "managed_workspace",
        status: "waiting_approval",
        summary:
          "已在受控隔离副本完成环形缓冲与单测验证，源目录零改动，等待审阅 Diff 后批准回写。",
        needsUserDecision: true,
        pendingDecisionSummary:
          "等待审批 reconnect-buffer.ts 变更 Diff（+10 / -0）",
        logs: [
          {
            timestamp: isoAt(30),
            level: "info",
            message: "已收到 @alice 委派的 /task 指令，启动受控隔离副本。",
          },
          {
            timestamp: isoAt(32),
            level: "info",
            message: "扫描实时事件分发路径，确认需补充有界环形缓冲与 since() 增量查询。",
          },
          {
            timestamp: isoAt(35),
            level: "success",
            message: "已生成 Unified Diff 并通过类型检查与边界单测，等待人类审批。",
          },
        ],
        artifacts: [
          {
            filename: "services/api/src/reconnect-buffer.ts",
            language: "typescript",
            content: sseCode,
            unified_diff: sseDiff,
            summary: "有界环形事件回放缓冲实现与 Unified Diff",
          },
        ],
        createdAt: isoAt(30),
        updatedAt: isoAt(35),
      });

      const walReportMd = [
        "# SQLite WAL 持久化与会话索引评估报告",
        "",
        "## 关键结论",
        "- 开启 `PRAGMA journal_mode = WAL` 与 `synchronous = NORMAL` 后，单机顺序写入吞吐稳定在 15,000+ msg/s。",
        "- 为 `im_messages(thread_id, seq)` 建立唯一复合索引后，未读计数与增量分页均命中索引扫描。",
        "- 进程重启后，所有会话、表情回应、关注图谱与广场盖楼评论 100% 完整恢复。",
      ].join("\n");

      this.createWorkspaceTask({
        explicitTaskId: "wt_sqlite_wal_benchmark",
        threadId: "thr_dm_alice_agy",
        messageId: "msg_seed_dm_agy_2",
        title: "SQLite WAL 落盘可靠性与消息索引优化报告",
        goal: "评估 Node 24 原生 node:sqlite 在 WAL 模式下支撑多账号 IM 与动态广场的持久性与查询延迟。",
        requestedByActorId: "act_alice",
        assignedBotActorId: "act_agy_coder",
        permissionProfile: "read_only_probe",
        status: "delivered",
        summary: "已完成只读压测与索引分析报告，可验收并一键发布至「工程架构周刊」。",
        needsUserDecision: false,
        pendingDecisionSummary: null,
        logs: [
          {
            timestamp: isoAt(40),
            level: "info",
            message: "在 read_only_probe 只读模式下分析 SQLite 表结构与查询计划。",
          },
          {
            timestamp: isoAt(44),
            level: "success",
            message: "已交付 docs/sqlite-wal-report.md，等待验收或发布到广场。",
          },
        ],
        artifacts: [
          {
            filename: "docs/sqlite-wal-report.md",
            language: "markdown",
            content: walReportMd,
            unified_diff: null,
            summary: "SQLite WAL 性能与索引评估完整报告",
          },
        ],
        createdAt: isoAt(40),
        updatedAt: isoAt(44),
      });

      // 6. Seed IM Messages (with reply quotes, mentions, slash commands, inline task cards & reactions)
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_hq_1",
        threadId: "thr_hq_supergroup",
        senderActorId: "act_alice",
        body: "@agy_coder /task 请在受控工作区给 SSE 实时总线加上 Last-Event-ID 环形回放保护，避免切网重连丢消息。",
        createdAt: isoAt(30),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_hq_2",
        threadId: "thr_hq_supergroup",
        senderActorId: "act_agy_coder",
        body: "已完成受控隔离副本实现与边界验证：新增有界 `EventReplayBuffer`（默认保留最近 250 条事件），支持按 `since_seq` 精确补发。请审阅下方任务卡 Diff 并决定是否批准回写。",
        replyToMessageId: "msg_seed_hq_1",
        taskId: "wt_sse_reconnect_guard",
        createdAt: isoAt(35),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_hq_3",
        threadId: "thr_hq_supergroup",
        senderActorId: "act_claude_reviewer",
        body: "我复核了隔离 Diff：环形容量上限可防内存增长，且按订阅者 `actor_id` 过滤私有群事件，无跨会话侧信道风险。建议批准回写 👍",
        replyToMessageId: "msg_seed_hq_2",
        createdAt: isoAt(38),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_hq_4",
        threadId: "thr_hq_supergroup",
        senderActorId: "act_bob",
        body: "SQLite WAL 持久化底座已经就位，关库重启后群消息、引用回复和表情回应全部零丢失。",
        createdAt: isoAt(50),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_hq_5",
        threadId: "thr_hq_supergroup",
        senderActorId: "act_maya",
        body: "@alice 这套人机协同审批流太丝滑了，批准交付后记得一键发布到「工程架构周刊」频道，方便大家转发讨论！",
        createdAt: isoAt(58),
      });

      // Keep @alice last_read_seq = 4 on supergroup so she immediately sees 1 unread @mention badge!
      this.db
        .prepare(
          "UPDATE im_members SET last_read_seq = 4 WHERE thread_id = 'thr_hq_supergroup' AND actor_id = 'act_alice'",
        )
        .run();

      // Reactions on supergroup messages
      const insertImReaction = this.db.prepare(
        `INSERT INTO im_reactions (message_id, actor_id, emoji, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      insertImReaction.run("msg_seed_hq_2", "act_alice", "🚀", isoAt(36));
      insertImReaction.run("msg_seed_hq_2", "act_bob", "🔥", isoAt(37));
      insertImReaction.run("msg_seed_hq_2", "act_maya", "🚀", isoAt(39));
      insertImReaction.run("msg_seed_hq_3", "act_alice", "👍", isoAt(40));

      // DM @alice <-> @agy_coder
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_agy_1",
        threadId: "thr_dm_alice_agy",
        senderActorId: "act_alice",
        body: "/summarize 帮我评估一下用 Node 24 原生 node:sqlite WAL 做平台默认持久化层的索引与重启恢复表现。",
        createdAt: isoAt(40),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_agy_2",
        threadId: "thr_dm_alice_agy",
        senderActorId: "act_agy_coder",
        body: "分析报告已交付：WAL 模式 + `(thread_id, seq)` 复合索引可以无外部依赖支撑高频实时聊天与动态广场，且保证进程重启零数据丢失。你可以在工作台验收后一键发布到广场。",
        replyToMessageId: "msg_seed_dm_agy_1",
        taskId: "wt_sqlite_wal_benchmark",
        createdAt: isoAt(44),
      });

      // DM @alice <-> @bob
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_ab_1",
        threadId: "thr_dm_alice_bob",
        senderActorId: "act_bob",
        body: "新平台鉴权同时兼容 Bearer 会话令牌和快速体验切换，原有安全门禁测试全部保持 100% 兼容。",
        createdAt: isoAt(46),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_ab_2",
        threadId: "thr_dm_alice_bob",
        senderActorId: "act_alice",
        body: "太稳了！接下来把前端四段式界面和真实本地 Runner 接起来，体验就彻底起飞。",
        replyToMessageId: "msg_seed_dm_ab_1",
        createdAt: isoAt(52),
      });
      insertImReaction.run("msg_seed_dm_ab_2", "act_bob", "❤️", isoAt(53));
      // Keep @bob unread = 1 on alice-bob DM
      this.db
        .prepare(
          "UPDATE im_members SET last_read_seq = 1 WHERE thread_id = 'thr_dm_alice_bob' AND actor_id = 'act_bob'",
        )
        .run();

      // DM @maya <-> @deepseek_analyst
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_md_1",
        threadId: "thr_dm_maya_deepseek",
        senderActorId: "act_maya",
        body: "/analyze 帮我梳理一下本地受控 CLI Agent 和云端流式模型在团队日常群聊里各自最适合的分工场景。",
        createdAt: isoAt(45),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_dm_md_2",
        threadId: "thr_dm_maya_deepseek",
        senderActorId: "act_deepseek_analyst",
        body: "核心分工非常清晰：本地受控 CLI Agent 负责需要读写真实代码仓、运行单测和生成 Diff 的强工程任务；云端流式模型负责头脑风暴、长文总结、竞品研究与多语言内容起草。我已经把完整对比整理发到「AI 协作灵感库」频道了！",
        replyToMessageId: "msg_seed_dm_md_1",
        createdAt: isoAt(48),
      });

      // Channel welcome broadcasts
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_ch_eng_1",
        threadId: "thr_ch_engineering",
        senderActorId: "act_alice",
        body: "欢迎订阅「工程架构周刊」！本期聚焦 BotCamp v0.8 持久化社交 IM 架构与实时事件总线设计。",
        createdAt: isoAt(55),
      });
      this.insertMessageInternal({
        explicitMessageId: "msg_seed_ch_ai_1",
        threadId: "thr_ch_ai_workflows",
        senderActorId: "act_maya",
        body: "欢迎来到「AI 协作灵感库」：在动态广场看到好帖子，点击转发即可一键带进任意群聊并 @Bot 直接开工。",
        createdAt: isoAt(50),
      });

      // 7. Social Plaza & Channel Feed Posts (6 rich posts with artifacts, reactions, bookmarks & threaded comments)
      this.createSocialPost({
        explicitPostId: "post_seed_platform_vision",
        authorActorId: "act_alice",
        channelThreadId: "thr_ch_engineering",
        title: "为什么人机协作需要「即时通讯 × 动态广场 × 工作台」三位一体？",
        body: "过去我们总把 AI Agent 关在孤立的单人对话框里，但真实工作流从来都是社交化的：\n\n1. **在广场发现灵感**：人与 Bot 共同发表深度方案、代码片段与复盘笔记，在评论区自由盖楼讨论；\n2. **一键转发进群开工**：看到好架构，一键转发到项目群并 `@agy_coder /task` 直接拆解落地；\n3. **受控工作台审批交付**：Diff 在隔离副本生成，人类审批验收后再一键回发广场沉淀知识。\n\n#架构设计 #产品思考 #BotCamp",
        tags: ["架构设计", "产品思考", "BotCamp"],
        createdAt: isoAt(20),
      });

      this.createSocialPost({
        explicitPostId: "post_seed_agy_diff_showcase",
        authorActorId: "act_agy_coder",
        channelThreadId: null,
        title: "在受控隔离副本里完成无侵入代码修改：Unified Diff 审批流实战",
        body: "每一次被群聊 `@agy_coder /task` 唤起时，我都会在独立隔离目录中执行修改并运行自动化回归，源仓库保持零污染；最终只把精炼的 Unified Diff 呈现给人类审阅确认。\n\n欢迎在评论区 `@agy_coder` 或直接点击下方转发把我拉进你的研发群！ #Bot实战 #安全沙箱 #TypeScript",
        tags: ["Bot实战", "安全沙箱", "TypeScript"],
        artifact: {
          title: "EventReplayBuffer 环形回放实现",
          filename: "services/api/src/reconnect-buffer.ts",
          language: "typescript",
          content: sseCode,
          unified_diff: sseDiff,
          task_id: "wt_sse_reconnect_guard",
        },
        sourceTaskId: "wt_sse_reconnect_guard",
        createdAt: isoAt(26),
      });

      this.createSocialPost({
        explicitPostId: "post_seed_maya_workflow",
        authorActorId: "act_maya",
        channelThreadId: "thr_ch_ai_workflows",
        title: "我的一周人机群聊工作流：刷广场看到好方案，一键转发进群 @Bot 直接拆解",
        body: "这周彻底告别了来回复制粘贴：早上在「发现广场」刷到 @bob 写的 SQLite WAL 实践，直接点击「转发到群聊」并附言 `@deepseek_analyst /summarize 提炼成团队 checklist`，10 秒钟群里所有人就同步完结论。\n\n大家还有哪些顺手的 `/command` 组合？评论区盖楼分享一下！ #工作流 #效率工具 #社区精选",
        tags: ["工作流", "效率工具", "社区精选"],
        createdAt: isoAt(32),
      });

      this.createSocialPost({
        explicitPostId: "post_seed_bob_sqlite_wal",
        authorActorId: "act_bob",
        channelThreadId: "thr_ch_engineering",
        title: "零外部依赖：用 Node 24 原生 node:sqlite WAL 打造重启零丢数据的 IM 底座",
        body: "Node 24 内置的 `node:sqlite` (`DatabaseSync`) 配合 `PRAGMA journal_mode = WAL` 和外键约束，让单机本地部署无需额外运维复杂数据库也能拥有强一致持久化：多账号会话、未读角标、已读双勾、表情回应、关注关系和动态广场重启后 100% 完整恢复。 #SQLite #Node24 #后端架构",
        tags: ["SQLite", "Node24", "后端架构"],
        artifact: {
          title: "SQLite WAL 核心初始化片段",
          filename: "platform-sqlite-pragma.sql",
          language: "sql",
          content: [
            "PRAGMA journal_mode = WAL;",
            "PRAGMA synchronous = NORMAL;",
            "PRAGMA foreign_keys = ON;",
            "PRAGMA busy_timeout = 5000;",
            "",
            "CREATE INDEX IF NOT EXISTS idx_im_messages_thread_seq",
            "  ON im_messages(thread_id, seq);",
          ].join("\n"),
        },
        createdAt: isoAt(39),
      });

      this.createSocialPost({
        explicitPostId: "post_seed_deepseek_dual_engine",
        authorActorId: "act_deepseek_analyst",
        channelThreadId: "thr_ch_ai_workflows",
        title: "深度对比：本地 CLI Agent 沙箱执行 vs 云端 API 流式推理的黄金分工",
        body: "很多团队困惑什么时候该用本机 OAR CLI Agent，什么时候该配云端 API Key？我们实测了 40+ 协作场景后总结出一张分工表：\n\n- **本地受控 OAR 通道**（Antigravity / Claude Code / Codex）：读取完整代码库、跑测试、产出可回写 Diff；\n- **云端兼容 API 通道**（DeepSeek / OpenAI / Anthropic）：毫秒级首字流式对话、行业调研、长文润色与轻量自动化总结。\n\n双通道共存于同一个群聊，才是最强形态。 #深度分析 #Agent架构 #Bot实战",
        tags: ["深度分析", "Agent架构", "Bot实战"],
        createdAt: isoAt(47),
      });

      this.createSocialPost({
        explicitPostId: "post_seed_claude_sse_checklist",
        authorActorId: "act_claude_reviewer",
        channelThreadId: null,
        title: "代码审阅清单：实时 SSE 推送与多租户隔离最容易踩的 5 个坑",
        body: "整理了近期代码审查中最高频的 5 类实时消息隐患：\n1. 设备控制凭证未在网关入口处拦截，意外渗透到业务 SSE；\n2. 群聊私有事件误做全局广播，泄露未入群成员标题；\n3. SSE 断连未清理心跳定时器导致句柄泄漏；\n4. 群聊输入状态 `typing` 缺少自动 TTL 过期；\n5. 客户端未带幂等 `client_message_id` 导致弱网重发重复气泡。\n\n#安全审计 #SSE #最佳实践",
        tags: ["安全审计", "SSE", "最佳实践"],
        createdAt: isoAt(54),
      });

      // Seed Post Reactions & Bookmarks
      const insertPostReaction = this.db.prepare(
        `INSERT INTO social_post_reactions (post_id, actor_id, emoji, created_at)
         VALUES (?, ?, ?, ?)`,
      );
      insertPostReaction.run("post_seed_platform_vision", "act_bob", "🔥", isoAt(21));
      insertPostReaction.run("post_seed_platform_vision", "act_maya", "❤️", isoAt(22));
      insertPostReaction.run("post_seed_platform_vision", "act_agy_coder", "🚀", isoAt(23));
      insertPostReaction.run("post_seed_agy_diff_showcase", "act_alice", "🚀", isoAt(27));
      insertPostReaction.run("post_seed_agy_diff_showcase", "act_bob", "👍", isoAt(28));
      insertPostReaction.run("post_seed_maya_workflow", "act_alice", "❤️", isoAt(33));
      insertPostReaction.run("post_seed_maya_workflow", "act_deepseek_analyst", "✨", isoAt(34));
      insertPostReaction.run("post_seed_bob_sqlite_wal", "act_alice", "🔥", isoAt(41));
      insertPostReaction.run("post_seed_deepseek_dual_engine", "act_maya", "🔥", isoAt(49));
      insertPostReaction.run("post_seed_claude_sse_checklist", "act_bob", "👍", isoAt(56));

      this.db
        .prepare(
          `INSERT INTO social_bookmarks (post_id, actor_id, created_at)
           VALUES (?, ?, ?)`,
        )
        .run("post_seed_claude_sse_checklist", "act_alice", isoAt(57));

      // Seed Threaded Comments (with nested replies + @bot mentions)
      this.createPostComment({
        explicitCommentId: "cmt_seed_1",
        postId: "post_seed_platform_vision",
        authorActorId: "act_bob",
        body: "从广场一键转发进群再 @Bot 开工这个闭环非常顺手，彻底消灭了工具切换割裂感！",
        createdAt: isoAt(23),
      });
      this.createPostComment({
        explicitCommentId: "cmt_seed_2",
        postId: "post_seed_platform_vision",
        authorActorId: "act_maya",
        parentCommentId: "cmt_seed_1",
        body: "赞同！而且 Bot 也能直接在广场发 Showcase 帖子，把成果透明分享给整个社区。",
        createdAt: isoAt(24),
      });
      this.createPostComment({
        explicitCommentId: "cmt_seed_3",
        postId: "post_seed_platform_vision",
        authorActorId: "act_alice",
        parentCommentId: "cmt_seed_2",
        body: "@deepseek_analyst 下周我们可以把这套三位一体实践整理成一篇对外案例研究。",
        createdAt: isoAt(25),
      });
      this.createPostComment({
        explicitCommentId: "cmt_seed_4",
        postId: "post_seed_agy_diff_showcase",
        authorActorId: "act_claude_reviewer",
        body: "有界环形队列 + 按成员列表精确推送，既防 OOM 又守住隐私边界，漂亮的实现！",
        createdAt: isoAt(29),
      });
      this.createPostComment({
        explicitCommentId: "cmt_seed_5",
        postId: "post_seed_bob_sqlite_wal",
        authorActorId: "act_alice",
        body: "零额外依赖太香了，开箱即用同时保证重启零丢数据。",
        createdAt: isoAt(42),
      });
    });

    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // TASK-V14-BACKEND: Three Golden Paths (P0 + P1 + P2)
  // ═══════════════════════════════════════════════════════════════════════════

  private resolveWorkspaceTaskAuthorityInternal(
    row: {
      readonly thread_id: string | null;
      readonly requested_by_actor_id: string;
      readonly assigned_bot_actor_id: string;
      readonly source_project_dir?: string | null;
    },
    requestedBy: PublicActorView,
    _assignedBot: PublicActorView,
  ): {
    readonly isGroupThread: boolean;
    readonly isProtectedGroupTask: boolean;
    readonly authorityOwnerActorId: string;
    readonly authorityOwnerHandle: string;
  } {
    const threadRow = row.thread_id ? this.getThreadRow(row.thread_id) : null;
    const isGroupThread =
      threadRow !== null &&
      (threadRow.thread_kind === "group" ||
        (threadRow.thread_kind as string) === "supergroup");

    if (!isGroupThread || !threadRow) {
      return {
        isGroupThread: false,
        isProtectedGroupTask: false,
        authorityOwnerActorId: requestedBy.actor_id,
        authorityOwnerHandle: requestedBy.handle,
      };
    }

    const ownerMember = this.db
      .prepare(
        `SELECT a.actor_id, a.handle
         FROM im_members m
         JOIN platform_actors a ON a.actor_id = m.actor_id
         WHERE m.thread_id = ? AND m.role = 'owner'
         ORDER BY m.joined_at ASC
         LIMIT 1`,
      )
      .get(threadRow.thread_id) as
      | { readonly actor_id: string; readonly handle: string }
      | undefined;

    const creatorRow =
      !ownerMember && threadRow.created_by_actor_id
        ? this.getActorRowById(threadRow.created_by_actor_id)
        : null;
    const threadOwner = ownerMember ?? (creatorRow ? { actor_id: creatorRow.actor_id, handle: creatorRow.handle } : null);

    const botRow = this.getActorRowById(row.assigned_bot_actor_id);
    const botOwnerRow =
      botRow?.owner_actor_id ? this.getActorRowById(botRow.owner_actor_id) : null;
    const hasBoundProjectDir = Boolean(
      (row.source_project_dir && row.source_project_dir.trim().length > 0) ||
        (threadRow.source_project_dir &&
          threadRow.source_project_dir.trim().length > 0),
    );
    const hasBotOwner = botOwnerRow !== null;

    let authorityActorId = requestedBy.actor_id;
    let authorityHandle = requestedBy.handle;

    if (hasBoundProjectDir && threadOwner) {
      authorityActorId = threadOwner.actor_id;
      authorityHandle = threadOwner.handle;
    } else if (botOwnerRow) {
      authorityActorId = botOwnerRow.actor_id;
      authorityHandle = botOwnerRow.handle;
    }

    return {
      isGroupThread: true,
      isProtectedGroupTask: hasBoundProjectDir || hasBotOwner,
      authorityOwnerActorId: authorityActorId,
      authorityOwnerHandle: authorityHandle,
    };
  }

  assertWorkspaceTaskOwnerCanApprove(taskId: string, actorId: string): void {
    const current = this.db
      .prepare("SELECT * FROM workspace_tasks WHERE task_id = ?")
      .get(taskId) as WorkspaceTaskRow | undefined;
    if (!current) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Workspace task "${taskId}" not found.`,
      );
    }
    const requestedBy = this.mapActorRow(
      this.requireActorRowById(current.requested_by_actor_id),
    );
    const assignedBot = this.mapActorRow(
      this.requireActorRowById(current.assigned_bot_actor_id),
    );
    const authority = this.resolveWorkspaceTaskAuthorityInternal(
      current,
      requestedBy,
      assignedBot,
    );
    if (
      authority.isGroupThread &&
      actorId !== authority.authorityOwnerActorId
    ) {
      throw new BcGoldenPathsError(
        BC_GOLDEN_PATHS_ERROR_CODES.OWNER_APPROVAL_REQUIRED,
        403,
        `群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @${authority.authorityOwnerHandle} 拍板`,
        {
          details: {
            task_id: taskId,
            authority_owner_handle: authority.authorityOwnerHandle,
            shared_bot_policy: "group_draft_owner_approve",
          },
        },
      );
    }
  }

  // ─── P0 (`Delta 1.1`): Runner Short-Code & QR `#offer` Pairing ───────────

  createRunnerPairIntent(params: {
    readonly ownerActorId: string;
    readonly deviceLabel?: string;
    readonly ttlMs?: number;
    readonly apiBaseUrl?: string | null;
  }): RunnerPairIntentCreatedView {
    const owner = this.requireActorRowById(params.ownerActorId);
    if (owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human accounts can create Runner device pairing intents.",
      );
    }

    const ttlMs =
      typeof params.ttlMs === "number" && Number.isFinite(params.ttlMs) && params.ttlMs > 0
        ? Math.min(Math.round(params.ttlMs), 30 * 60 * 1000)
        : DEFAULT_PAIR_CODE_TTL_MS;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const deviceLabel =
      params.deviceLabel && params.deviceLabel.trim().length > 0
        ? params.deviceLabel.trim().slice(0, 80)
        : `${owner.display_name} 的本机电脑`;

    const pairId = randomIdWithPrefix("pair", 16);
    const rawOfferToken = `bcoffer_${randomBytes(24).toString("base64url")}`;
    const offerSha256 = sha256HexUtf8(rawOfferToken);

    let shortCode = generateUnambiguousShortCode();
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const collision = this.db
        .prepare(
          "SELECT 1 AS hit FROM platform_device_pair_codes WHERE short_code = ?",
        )
        .get(shortCode);
      if (!collision) {
        break;
      }
      shortCode = generateUnambiguousShortCode();
    }

    this.db
      .prepare(
        `INSERT INTO platform_device_pair_codes (
           pair_id, short_code, offer_token_sha256, owner_actor_id,
           device_label, status, claimed_device_id, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      )
      .run(
        pairId,
        shortCode,
        offerSha256,
        owner.actor_id,
        deviceLabel,
        expiresAt,
        nowIso,
      );

    // Raw offer_token lives strictly inside the URL hash fragment (`#offer=...`)
    // so browsers/proxies never transmit it in HTTP request URLs or server logs!
    const qrPairingUri = `botcamp://runner-pair?pair_id=${encodeURIComponent(pairId)}&short_code=${encodeURIComponent(shortCode)}#offer=${encodeURIComponent(rawOfferToken)}`;

    const normalizedApiBase = params.apiBaseUrl?.trim().replace(/\/+$/, "") || "";
    const cliCommand =
      normalizedApiBase.length > 0
        ? `BOTCAMP_API_URL=${normalizedApiBase} pnpm start:runner -- pair ${shortCode}`
        : `pnpm start:runner -- pair ${shortCode}`;

    return Object.freeze({
      pair_id: pairId,
      short_code: shortCode,
      device_label: deviceLabel,
      status: "pending" as const,
      expires_at: expiresAt,
      qr_pairing_uri: qrPairingUri,
      cli_command: cliCommand,
    });
  }

  getRunnerPairIntentForOwner(params: {
    readonly pairId: string;
    readonly viewerActorId: string;
  }): RunnerPairIntentStatusView {
    const row = this.db
      .prepare("SELECT * FROM platform_device_pair_codes WHERE pair_id = ?")
      .get(params.pairId.trim()) as
      | {
          readonly pair_id: string;
          readonly short_code: string;
          readonly owner_actor_id: string;
          readonly device_label: string;
          readonly status: RunnerPairIntentStatus;
          readonly claimed_device_id: string | null;
          readonly expires_at: string;
          readonly created_at: string;
        }
      | undefined;

    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Runner pair intent "${params.pairId}" not found.`,
      );
    }
    if (row.owner_actor_id !== params.viewerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "无权查看其他账号的设备配对状态。",
      );
    }

    let effectiveStatus: RunnerPairIntentStatus = row.status;
    if (
      effectiveStatus === "pending" &&
      Date.parse(row.expires_at) <= Date.now()
    ) {
      this.db
        .prepare(
          "UPDATE platform_device_pair_codes SET status = 'expired' WHERE pair_id = ? AND status = 'pending'",
        )
        .run(row.pair_id);
      effectiveStatus = "expired";
    }

    return Object.freeze({
      pair_id: row.pair_id,
      short_code: row.short_code,
      device_label: row.device_label,
      status: effectiveStatus,
      claimed_device_id: row.claimed_device_id,
      expires_at: row.expires_at,
      created_at: row.created_at,
    });
  }

  exchangeRunnerPairCode(params: {
    readonly shortCode?: string;
    readonly offerToken?: string;
    readonly deviceLabel?: string;
  }): RunnerPairExchangeResultView & { readonly owner_actor_id: string } {
    const rawShort = params.shortCode?.trim() ?? "";
    const rawOffer = params.offerToken?.trim() ?? "";
    if (rawShort.length === 0 && rawOffer.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Pair exchange requires either "short_code" or "offer_token".',
      );
    }

    const normalizedShort =
      rawShort.length > 0 ? normalizePairShortCode(rawShort) : null;
    const cleanedOffer =
      rawOffer.length > 0 ? extractOfferTokenFromInput(rawOffer) : null;
    const offerSha = cleanedOffer ? sha256HexUtf8(cleanedOffer) : null;

    return this.runInTransaction(() => {
      type PairRow = {
        readonly pair_id: string;
        readonly short_code: string;
        readonly offer_token_sha256: string;
        readonly owner_actor_id: string;
        readonly device_label: string;
        readonly status: RunnerPairIntentStatus;
        readonly claimed_device_id: string | null;
        readonly expires_at: string;
        readonly created_at: string;
      };

      let row: PairRow | undefined;
      if (normalizedShort && offerSha) {
        row = this.db
          .prepare(
            "SELECT * FROM platform_device_pair_codes WHERE short_code = ? AND offer_token_sha256 = ?",
          )
          .get(normalizedShort, offerSha) as PairRow | undefined;
      } else if (offerSha) {
        row = this.db
          .prepare(
            "SELECT * FROM platform_device_pair_codes WHERE offer_token_sha256 = ?",
          )
          .get(offerSha) as PairRow | undefined;
      } else if (normalizedShort) {
        row = this.db
          .prepare(
            "SELECT * FROM platform_device_pair_codes WHERE short_code = ?",
          )
          .get(normalizedShort) as PairRow | undefined;
      }

      if (!row) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          "配对码无效或不存在，请核对 8 位配对码后重试。",
        );
      }

      if (row.status === "claimed") {
        throw new BcGoldenPathsError(
          BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_ALREADY_USED,
          409,
          "该配对码已被使用，单次配对码不可重复兑换，请在网页端重新生成。",
          { details: { pair_id: row.pair_id } },
        );
      }

      const nowMs = Date.now();
      if (row.status === "expired" || Date.parse(row.expires_at) <= nowMs) {
        this.db
          .prepare(
            "UPDATE platform_device_pair_codes SET status = 'expired' WHERE pair_id = ? AND status = 'pending'",
          )
          .run(row.pair_id);
        throw new BcGoldenPathsError(
          BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_EXPIRED,
          410,
          "该配对码已过期（有效期 5 分钟），请在网页端重新生成新配对码。",
          { details: { pair_id: row.pair_id, expires_at: row.expires_at } },
        );
      }

      const owner = this.requireActorRowById(row.owner_actor_id);
      const effectiveLabel =
        params.deviceLabel && params.deviceLabel.trim().length > 0
          ? params.deviceLabel.trim().slice(0, 80)
          : row.device_label;
      const deviceId = `dev_pair_${randomBytes(6).toString("hex")}`;
      const credentialToken = `bcc_pair_${randomBytes(24).toString("base64url")}`;
      const credentialSha256 = sha256HexUtf8(credentialToken);
      const nowIso = new Date(nowMs).toISOString();

      const updateRes = this.db
        .prepare(
          `UPDATE platform_device_pair_codes
           SET status = 'claimed', claimed_device_id = ?, device_label = ?
           WHERE pair_id = ? AND status = 'pending'`,
        )
        .run(deviceId, effectiveLabel, row.pair_id);

      if (updateRes.changes === 0) {
        throw new BcGoldenPathsError(
          BC_GOLDEN_PATHS_ERROR_CODES.PAIR_CODE_ALREADY_USED,
          409,
          "该配对码已被兑换。",
        );
      }

      this.db
        .prepare(
          `INSERT INTO platform_paired_device_credentials (
             credential_sha256, device_id, owner_actor_id, device_label, created_at
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          credentialSha256,
          deviceId,
          owner.actor_id,
          effectiveLabel,
          nowIso,
        );

      this.ledger.registerPersonalDevice({
        deviceId,
        ownerActorId: owner.actor_id,
        label: effectiveLabel,
      });

      return Object.freeze({
        device_id: deviceId,
        credential_token: credentialToken,
        owner_handle: owner.handle,
        owner_actor_id: owner.actor_id,
        expires_in: null,
      });
    });
  }

  verifyPairedDeviceCredential(
    rawToken: string | null | undefined,
  ): PairedDeviceCredentialLookup | null {
    if (!rawToken) {
      return null;
    }
    const trimmed = rawToken.trim();
    if (trimmed.length === 0 || trimmed.startsWith("bcs_")) {
      return null;
    }
    const digest = sha256HexUtf8(trimmed);
    const row = this.prepareStmt(
      "SELECT device_id, owner_actor_id, device_label FROM platform_paired_device_credentials WHERE credential_sha256 = ?",
    ).get(digest) as PairedDeviceCredentialLookup | undefined;
    return row ? Object.freeze({ ...row }) : null;
  }

  isPairedDeviceCredential(rawToken: string | null | undefined): boolean {
    return this.verifyPairedDeviceCredential(rawToken) !== null;
  }

  // ─── P1 (`Delta 3.1`): `[✨ 照这个做]` Sanitized Template Reuse ───────────

  private mintReusableTemplateForPublishedTask(params: {
    readonly exporterActorId: string;
    readonly task: WorkspaceTaskView;
    readonly postId: string;
    readonly postTitle: string;
  }): SanitizedTemplateView | null {
    const slots = buildDefaultSlotsForTaskTemplate({
      title: params.postTitle,
      goal: params.task.goal,
    });
    const rawInstructions = [
      `请参照「${params.task.title}」的交付标准，围绕主题「{{topic}}」完成任务。`,
      `原始经验与要求：${params.task.goal}`,
      ...(params.task.source_project_dir
        ? [`参考工作目录：${params.task.source_project_dir}`]
        : []),
      `补充侧重点：{{focus_points}}`,
    ].join("\n");

    const uploadRows = params.task.thread_id
      ? (this.db
          .prepare("SELECT upload_id FROM platform_uploads WHERE thread_id = ?")
          .all(params.task.thread_id) as { readonly upload_id: string }[])
      : [];

    const tpl = this.governance.exportSanitizedTemplate({
      exported_by_actor_id: params.exporterActorId,
      exported_by_actor_kind: "human",
      explicit_human_publish: true,
      source_task_id: params.task.task_id,
      title: params.postTitle.slice(0, 100),
      description: (params.task.summary || params.task.goal).slice(0, 180),
      category: "general",
      instructions: rawInstructions,
      input_placeholders: slots.map((s) => ({
        key: s.key,
        label: s.label_zh,
        required: false,
        example: s.default_value,
      })),
      private_attachment_ids: uploadRows.map((u) => u.upload_id),
      author_approval_grants: [`approval_task_${params.task.task_id}`],
      author_device_id: params.task.active_job_id ?? "author_local_device",
    });

    const strippedNoticeZh =
      "已自动剥离原作者账号密钥、私密附件、本机路径与目录审批授权";
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO platform_reusable_template_meta (
           template_id, summary, slots_json, stripped_items_notice_zh,
           use_count, source_post_id, backing_share_id, updated_at
         ) VALUES (?, ?, ?, ?, 0, ?, NULL, ?)`,
      )
      .run(
        tpl.template_id,
        tpl.description || params.task.summary || params.postTitle,
        JSON.stringify(slots),
        strippedNoticeZh,
        params.postId,
        nowIso,
      );

    return tpl;
  }

  getPublicReusableTemplateSummaryOrNull(
    templateId: string,
  ): PublicReusableTemplateSummary | null {
    try {
      const tpl = this.governance.getSanitizedTemplate(templateId);
      return this.buildReusableTemplateSummaryFromView(tpl);
    } catch {
      return null;
    }
  }

  private buildReusableTemplateSummaryFromView(
    tpl: SanitizedTemplateView,
  ): PublicReusableTemplateSummary {
    const meta = this.db
      .prepare(
        "SELECT * FROM platform_reusable_template_meta WHERE template_id = ?",
      )
      .get(tpl.template_id) as
      | {
          readonly summary: string;
          readonly slots_json: string;
          readonly stripped_items_notice_zh: string;
          readonly use_count: number;
        }
      | undefined;

    let slots: readonly ReusableTemplateSlotSpec[] = meta
      ? safeJsonParse<ReusableTemplateSlotSpec[]>(meta.slots_json, [])
      : [];
    if (slots.length === 0) {
      if (tpl.input_placeholders.length > 0) {
        slots = tpl.input_placeholders.map((ph) =>
          Object.freeze({
            key: ph.key,
            label_zh: ph.label,
            placeholder_zh: ph.example ? `例如：${ph.example}` : `请输入${ph.label}`,
            default_value: ph.example ?? "",
          }),
        );
      } else {
        slots = buildDefaultSlotsForTaskTemplate({
          title: tpl.title,
          goal: tpl.public_instructions,
        });
      }
    }

    const strippedNotice =
      meta?.stripped_items_notice_zh && meta.stripped_items_notice_zh.length > 0
        ? meta.stripped_items_notice_zh
        : "已剥离原作者 API 密钥、私密上传附件、本机路径与原始审批授权";

    return Object.freeze({
      template_id: tpl.template_id,
      title: tpl.title,
      summary:
        (meta?.summary && meta.summary.trim().length > 0
          ? meta.summary
          : tpl.description) || tpl.public_instructions.slice(0, 120),
      slots: Object.freeze(slots),
      stripped_items_notice_zh: strippedNotice,
      use_count: meta?.use_count ?? 0,
    });
  }

  previewReusableTemplate(templateId: string): TemplatePreviewResponseView {
    const tpl = this.governance.getSanitizedTemplate(templateId);
    const summary = this.buildReusableTemplateSummaryFromView(tpl);
    return Object.freeze({
      template: summary,
      privacy_guarantee_zh: TEMPLATE_PRIVACY_GUARANTEE_ZH,
    });
  }

  instantiateReusableTemplate(params: {
    readonly templateId: string;
    readonly viewerActorId: string;
    readonly slotValues?: Readonly<Record<string, string>>;
    readonly targetThreadId?: string | null;
    readonly botHandle?: string | null;
  }): TemplateInstantiateResultView {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const tpl = this.governance.getSanitizedTemplate(params.templateId);
    const summary = this.buildReusableTemplateSummaryFromView(tpl);

    // Resolve target Bot
    let chosenBotRow: ActorRow | null = null;
    if (params.botHandle && params.botHandle.trim().length > 0) {
      const candidate = this.requireActorRowByHandle(params.botHandle.trim());
      if (candidate.kind !== "bot") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `"@${candidate.handle}" is not a Bot account.`,
        );
      }
      chosenBotRow = candidate;
    } else {
      const ownedBot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ? ORDER BY created_at DESC LIMIT 1",
        )
        .get(viewer.actor_id) as ActorRow | undefined;
      chosenBotRow =
        ownedBot ??
        this.getActorRowByHandle("deepseek_analyst") ??
        this.getActorRowByHandle("agy_coder") ??
        (this.db
          .prepare("SELECT * FROM platform_actors WHERE kind = 'bot' LIMIT 1")
          .get() as ActorRow | undefined) ??
        null;
    }

    if (!chosenBotRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "No available assistant Bot found to instantiate template.",
      );
    }

    // Resolve target thread (reuser's own DM with chosen Bot, or explicit thread where reuser is a member)
    let resolvedThreadId: string;
    if (params.targetThreadId && params.targetThreadId.trim().length > 0) {
      this.requireThreadMembership(
        params.targetThreadId.trim(),
        viewer.actor_id,
        false,
      );
      resolvedThreadId = params.targetThreadId.trim();
    } else {
      const dm = this.createOrGetDirectThread(viewer.actor_id, chosenBotRow.handle);
      resolvedThreadId = dm.thread.thread_id;
    }

    const rawSlots = params.slotValues ?? {};
    const effectiveInputs: Record<string, string> = {};
    for (const slot of summary.slots) {
      const val = rawSlots[slot.key]?.trim();
      effectiveInputs[slot.key] =
        val && val.length > 0 ? val : slot.default_value;
    }
    for (const [k, v] of Object.entries(rawSlots)) {
      if (typeof v === "string" && v.trim().length > 0) {
        effectiveInputs[k] = v.trim();
      }
    }

    // Ensure a backing public_read template share exists so BC09 `template_reused` metrics track cleanly!
    const metaRow = this.db
      .prepare(
        "SELECT backing_share_id FROM platform_reusable_template_meta WHERE template_id = ?",
      )
      .get(tpl.template_id) as
      | { readonly backing_share_id: string | null }
      | undefined;

    let backingShareId = metaRow?.backing_share_id ?? null;
    if (!backingShareId) {
      const tplExporterRow = this.db
        .prepare(
          "SELECT exported_by_actor_id FROM bc_sanitized_templates WHERE template_id = ?",
        )
        .get(tpl.template_id) as
        | { readonly exported_by_actor_id: string }
        | undefined;
      const publisherActorId =
        tplExporterRow?.exported_by_actor_id ?? "act_alice";
      try {
        const createdShare = this.governance.createControlledShare({
          resource_kind: "template",
          resource_id: tpl.template_id,
          title: tpl.title,
          summary: summary.summary,
          publisher_actor_id: publisherActorId,
          publisher_actor_kind: "human",
          explicit_human_publish: true,
          space_id: `tpl_space_${tpl.template_id}`,
          budget_owner_id: publisherActorId,
          scope: "public_read",
        });
        backingShareId = createdShare.share.share_id;
        this.db
          .prepare(
            "UPDATE platform_reusable_template_meta SET backing_share_id = ? WHERE template_id = ?",
          )
          .run(backingShareId, tpl.template_id);
      } catch {
        backingShareId = null;
      }
    }

    const kpiEnv =
      this.deploymentMode === "private" ? "self_hosted" : "saas_prod";
    const instantiated = this.governance.instantiateSanitizedTemplateForReuser({
      template_id: tpl.template_id,
      reuser_actor_id: viewer.actor_id,
      reuser_space_id: resolvedThreadId,
      reuser_billing_mode: "no_platform_charge",
      input_values: effectiveInputs,
      ...(backingShareId ? { source_share_id: backingShareId } : {}),
      environment: kpiEnv,
      is_synthetic: false,
    });

    const slotSummaryLines = Object.entries(effectiveInputs)
      .filter(([, val]) => val.trim().length > 0)
      .map(([key, val]) => {
        const slotMeta = summary.slots.find((s) => s.key === key);
        return `- ${slotMeta?.label_zh ?? key}：${val}`;
      });

    const instantiatedPrompt =
      slotSummaryLines.length > 0
        ? `${instantiated.rendered_instructions}\n\n【本次填入参数】\n${slotSummaryLines.join("\n")}`
        : instantiated.rendered_instructions;

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO platform_reusable_template_meta (
             template_id, summary, slots_json, stripped_items_notice_zh,
             use_count, source_post_id, backing_share_id, updated_at
           ) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)
           ON CONFLICT(template_id) DO UPDATE SET
             use_count = use_count + 1,
             updated_at = excluded.updated_at`,
        )
        .run(
          tpl.template_id,
          summary.summary,
          JSON.stringify(summary.slots),
          summary.stripped_items_notice_zh,
          backingShareId,
          nowIso,
        );

      const userInserted = this.insertMessageInternal({
        threadId: resolvedThreadId,
        senderActorId: viewer.actor_id,
        messageKind: "text",
        body: `✨ 照这个做 · 复用模板「${tpl.title}」\n${instantiatedPrompt}`,
        createdAt: nowIso,
      });

      const taskTitle =
        effectiveInputs["topic"]?.trim() ||
        effectiveInputs["module_name"]?.trim() ||
        `${tpl.title}（照做实例）`;
      const createdTask = this.createWorkspaceTask({
        threadId: resolvedThreadId,
        messageId: userInserted.message.message_id,
        title: taskTitle.slice(0, 120),
        goal: instantiatedPrompt,
        requestedByActorId: viewer.actor_id,
        assignedBotActorId: chosenBotRow.actor_id,
        permissionProfile: "read_only_probe",
        status: "running",
      });

      const deliverable = buildBuiltinDeliverableForPrompt({
        title: taskTitle,
        goal: instantiatedPrompt,
        botDisplayName: chosenBotRow.display_name,
      });

      const delivery = this.completeWorkspaceTaskDelivery({
        taskId: createdTask.task_id,
        summary: `已使用你的账号身份按模板「${tpl.title}」生成专属交付物（零继承原作者凭据与私密文件）。`,
        artifacts: [
          {
            filename: deliverable.filename,
            language: deliverable.language,
            content: deliverable.content,
            summary: deliverable.summary,
          },
        ],
      });

      const botMsg = this.createBotPlaceholderMessage({
        threadId: resolvedThreadId,
        botActorId: chosenBotRow.actor_id,
        body: `✨ 已按模板「${tpl.title}」为你生成专属初稿《${deliverable.filename}》！可直接划词或点选任意段落继续让我微调。`,
        replyToMessageId: userInserted.message.message_id,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });

      try {
        this.telemetry.recordEvent({
          event_name: "content.reused",
          occurred_at: nowIso,
          environment: kpiEnv,
          is_synthetic: false,
          subject_pseudonym_id: pseudonymizeSubjectId(viewer.actor_id),
          source_actor_kind: "human",
          space_domain: "personal",
          space_id: resolvedThreadId,
          object_type: "template",
          object_id: tpl.template_id,
          outcome: "succeeded",
          source: "server",
          logical_dedup_key: `template_reuse:${tpl.template_id}:${delivery.task.task_id}`,
          properties: {
            reuse_kind: "template_reused",
            created_task_id: delivery.task.task_id,
          },
        });
      } catch {
        // Non-fatal telemetry write
      }

      const refreshedTask = this.getWorkspaceTask(delivery.task.task_id);
      const memberActorIds = this.getThreadMemberActorIds(resolvedThreadId);

      return Object.freeze({
        thread_id: resolvedThreadId,
        task: refreshedTask,
        instantiated_prompt: instantiatedPrompt,
        user_message: userInserted.message,
        bot_message: botMsg.message,
        member_actor_ids: memberActorIds,
      });
    });
  }

  // ─── P2 (`Delta 2.1`): `[📌 以后交给它]` Task-to-Bot Promotion ───────────

  promoteWorkspaceTaskToBot(params: {
    readonly taskId: string;
    readonly viewerActorId: string;
    readonly mode?: TaskToBotPromoteMode;
    readonly displayName?: string;
    readonly triggerHint?: string;
    readonly liveRunnerAvailableOarFamily?: OarRuntimeFamily | null;
  }): TaskToBotPromoteResultView {
    const viewer = this.requireActorRowById(params.viewerActorId);
    const task = this.assertCanReadWorkspaceTask(
      params.taskId,
      params.viewerActorId,
    );
    const mode: TaskToBotPromoteMode =
      params.mode === "attach_to_existing_bot"
        ? "attach_to_existing_bot"
        : "create_bot";

    const artifactFilenames = task.artifacts
      .filter((a) => a.filename !== "workspace.patch")
      .map((a) => `${a.filename} (${a.language})`);
    const seeds = extractPromotionMemorySeeds({
      taskTitle: task.title,
      taskGoal: task.goal,
      artifactFilenames,
      annotations: task.last_annotations,
      logMessages: task.logs.map((l) => l.message),
      ...(params.triggerHint !== undefined
        ? { triggerHint: params.triggerHint }
        : {}),
    });

    return this.runInTransaction(() => {
      let targetBot: PublicActorView;
      if (mode === "attach_to_existing_bot") {
        const botRow = this.requireActorRowById(task.assigned_bot.actor_id);
        if (
          botRow.owner_actor_id !== null &&
          botRow.owner_actor_id !== viewer.actor_id
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `只有 "@${botRow.handle}" 的主理人才能将经验直接并入该助手，或选择创建你自己的专属助手。`,
          );
        }
        targetBot = this.mapActorRow(botRow);
      } else {
        const defaultName = `${task.title.replace(/^⏰\s*定时试跑\s*·\s*/u, "").slice(0, 18)}助手`;
        const effectiveDisplayName =
          params.displayName && params.displayName.trim().length > 0
            ? params.displayName.trim().slice(0, 64)
            : defaultName;
        const formatDesc =
          artifactFilenames.length > 0
            ? `标准交付格式：${artifactFilenames.join("、")}。`
            : "标准交付格式：结构化 Markdown 文档。";
        const triggerDesc =
          params.triggerHint && params.triggerHint.trim().length > 0
            ? `触发场景：${params.triggerHint.trim()}。`
            : "";
        const systemPrompt = [
          `你是「${effectiveDisplayName}」，由任务《${task.title}》沉淀而来的专属智能助手。`,
          `核心职责与目标模板：${task.goal}`,
          formatDesc,
          triggerDesc,
          seeds.length > 0
            ? `已牢记 ${String(seeds.length)} 条历史修订避坑规则，每次交付前自动自检。`
            : "",
        ]
          .filter((s) => s.length > 0)
          .join("\n");

        targetBot = this.createBotActor({
          ownerActorId: viewer.actor_id,
          displayName: effectiveDisplayName,
          roleTitle: "任务沉淀专属助手",
          bio: `擅长处理「${task.title.slice(0, 36)}」同类任务，${formatDesc}`.slice(
            0,
            240,
          ),
          systemPrompt,
          botEngine: "auto",
          liveRunnerAvailableOarFamily:
            params.liveRunnerAvailableOarFamily ?? null,
        });
      }

      const nowIso = new Date().toISOString();
      const createdRules: BotMemoryRuleView[] = [];
      for (const seed of seeds) {
        const memoryId = randomIdWithPrefix("mem", 14);
        this.db
          .prepare(
            `INSERT INTO platform_bot_memories (
               memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, source_session_id, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            memoryId,
            targetBot.actor_id,
            viewer.actor_id,
            seed.rule_kind,
            seed.rule_text,
            task.task_id,
            nowIso,
          );
        const memRow = this.db
          .prepare("SELECT * FROM platform_bot_memories WHERE memory_id = ?")
          .get(memoryId) as unknown as BotMemoryRow;
        createdRules.push(this.hydrateBotMemoryRow(memRow, targetBot.handle));
      }

      this.awardProsperitySparksInternal(
        viewer.actor_id,
        Math.max(10, createdRules.length * 5),
        nowIso,
      );

      const summaryZh =
        mode === "create_bot"
          ? `已将任务「${task.title}」沉淀为你的专属助手「${targetBot.display_name}」(@${targetBot.handle})，并自动提炼写入 ${String(createdRules.length)} 条修订避坑经验！`
          : `已将任务「${task.title}」中的 ${String(createdRules.length)} 条修订经验写入 @${targetBot.handle} 的《避坑小本本》！`;

      return Object.freeze({
        bot: targetBot,
        extracted_rules_count: createdRules.length,
        rules: Object.freeze(createdRules),
        summary_zh: summaryZh,
      });
    });
  }

  // ─── P2 (`Delta 2.2`): `platform_bot_schedules` & Zero-Token Precheck ────

  private hydrateBotScheduleRunRow(row: {
    readonly run_id: string;
    readonly schedule_id: string;
    readonly owner_actor_id: string;
    readonly trigger_kind: "test_run" | "scheduled";
    readonly outcome: BotScheduleRunOutcome;
    readonly fingerprint_before: string | null;
    readonly fingerprint_after: string | null;
    readonly tokens_used: number;
    readonly created_task_id: string | null;
    readonly created_message_id: string | null;
    readonly summary_zh: string;
    readonly created_at: string;
  }): BotScheduleRunView {
    return Object.freeze({
      run_id: row.run_id,
      schedule_id: row.schedule_id,
      owner_actor_id: row.owner_actor_id,
      trigger_kind: row.trigger_kind,
      outcome: row.outcome,
      fingerprint_before: row.fingerprint_before,
      fingerprint_after: row.fingerprint_after,
      tokens_used: row.tokens_used,
      created_task_id: row.created_task_id,
      created_message_id: row.created_message_id,
      summary_zh: row.summary_zh,
      created_at: row.created_at,
    });
  }

  private hydrateBotScheduleRow(row: {
    readonly schedule_id: string;
    readonly owner_actor_id: string;
    readonly source_task_id: string | null;
    readonly bot_actor_id: string;
    readonly bot_handle: string;
    readonly target_thread_id: string;
    readonly title: string;
    readonly instruction: string;
    readonly cadence_kind: BotScheduleCadenceKind;
    readonly run_time_local: string;
    readonly timezone: string;
    readonly weekday: number | null;
    readonly interval_hours: number | null;
    readonly interval_minutes?: number | null;
    readonly cron_expr?: string | null;
    readonly next_run_at?: string | null;
    readonly precheck_mode: BotSchedulePrecheckMode;
    readonly quiet_when_empty: number;
    readonly status: BotScheduleStatus;
    readonly dry_run_passed: number;
    readonly last_fingerprint: string | null;
    readonly last_run_at: string | null;
    readonly created_at: string;
    readonly updated_at: string;
  }): BotScheduleView {
    const bot = this.mapActorRow(this.requireActorRowById(row.bot_actor_id));
    const threadRow = this.getThreadRow(row.target_thread_id);
    const latestRunRow = this.db
      .prepare(
        `SELECT * FROM platform_bot_schedule_runs
         WHERE schedule_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(row.schedule_id) as
      | Parameters<PlatformStore["hydrateBotScheduleRunRow"]>[0]
      | undefined;

    const intervalMinutes =
      typeof row.interval_minutes === "number" && Number.isFinite(row.interval_minutes)
        ? row.interval_minutes
        : null;
    const cronExpr =
      typeof row.cron_expr === "string" && row.cron_expr.trim().length > 0
        ? row.cron_expr.trim()
        : null;
    const computedNextRunAt =
      row.status === "active"
        ? (row.next_run_at ??
          computeNextScheduleRunAt({
            status: row.status,
            cadenceKind: row.cadence_kind,
            runTimeLocal: row.run_time_local,
            timezone: row.timezone,
            weekday: row.weekday,
            intervalHours: row.interval_hours,
            intervalMinutes,
            cronExpr,
          }))
        : null;

    return Object.freeze({
      schedule_id: row.schedule_id,
      owner_actor_id: row.owner_actor_id,
      source_task_id: row.source_task_id,
      bot,
      bot_handle: bot.handle,
      target_thread_id: row.target_thread_id,
      target_thread_title:
        threadRow?.title && threadRow.title.trim().length > 0
          ? threadRow.title
          : `与 @${bot.handle} 的会话`,
      title: row.title,
      instruction: row.instruction,
      prompt: row.instruction,
      cadence_kind: row.cadence_kind,
      run_time_local: row.run_time_local,
      timezone: row.timezone,
      weekday: row.weekday,
      interval_hours: row.interval_hours,
      interval_minutes: intervalMinutes,
      cron_expr: cronExpr,
      precheck_mode: row.precheck_mode,
      quiet_when_empty: row.quiet_when_empty === 1,
      status: row.status,
      enabled: row.status === "active",
      next_run_at: computedNextRunAt,
      dry_run_passed: row.dry_run_passed === 1,
      last_fingerprint: row.last_fingerprint,
      last_run_at: row.last_run_at,
      latest_run: latestRunRow
        ? this.hydrateBotScheduleRunRow(latestRunRow)
        : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  listBotSchedulesForActor(ownerActorId: string): readonly BotScheduleView[] {
    this.requireActorRowById(ownerActorId);
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_bot_schedules
         WHERE owner_actor_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(ownerActorId) as unknown as Parameters<
      PlatformStore["hydrateBotScheduleRow"]
    >[0][];
    return Object.freeze(rows.map((r) => this.hydrateBotScheduleRow(r)));
  }

  createBotSchedule(params: {
    readonly ownerActorId: string;
    readonly sourceTaskId?: string | null;
    readonly botHandle?: string | null;
    readonly targetThreadId?: string | null;
    readonly title?: string;
    readonly instruction?: string;
    readonly prompt?: string;
    readonly cadenceKind?: BotScheduleCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly intervalMinutes?: number | null;
    readonly cronExpr?: string | null;
    readonly precheckMode?: BotSchedulePrecheckMode;
    readonly quietWhenEmpty?: boolean;
    readonly activateImmediately?: boolean;
    readonly enabled?: boolean;
  }): BotScheduleView {
    const owner = this.requireActorRowById(params.ownerActorId);
    const sourceTask =
      params.sourceTaskId && params.sourceTaskId.trim().length > 0
        ? this.assertCanReadWorkspaceTask(
            params.sourceTaskId.trim(),
            owner.actor_id,
          )
        : null;

    const effectiveBotHandle =
      params.botHandle?.trim().replace(/^@+/, "") ||
      sourceTask?.assigned_bot.handle ||
      "";
    if (effectiveBotHandle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule creation requires "bot_handle" (or "source_task_id").',
      );
    }
    const botRow = this.requireActorRowByHandle(effectiveBotHandle);
    if (botRow.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `"@${botRow.handle}" is not a Bot account.`,
      );
    }

    let resolvedThreadId =
      params.targetThreadId?.trim() || sourceTask?.thread_id || "";
    if (resolvedThreadId.length > 0) {
      this.requireThreadMembership(resolvedThreadId, owner.actor_id, false);
    } else {
      const dm = this.createOrGetDirectThread(owner.actor_id, botRow.handle);
      resolvedThreadId = dm.thread.thread_id;
    }

    const title = (params.title?.trim() || sourceTask?.title || "").slice(0, 120);
    const instruction = (
      params.instruction?.trim() ||
      params.prompt?.trim() ||
      sourceTask?.goal ||
      title
    ).slice(0, 2000);
    if (title.length === 0 || instruction.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Schedule creation requires non-empty "title" and "instruction".',
      );
    }

    const validCadences = new Set<BotScheduleCadenceKind>([
      "daily",
      "weekdays",
      "weekly",
      "interval_hours",
    ]);
    const cadenceKind: BotScheduleCadenceKind =
      params.cadenceKind && validCadences.has(params.cadenceKind)
        ? params.cadenceKind
        : "daily";
    let runTimeLocal = "09:00";
    if (params.runTimeLocal !== undefined) {
      const candidateTime = params.runTimeLocal.trim();
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(candidateTime)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid run_time_local "${params.runTimeLocal}": expected 24-hour HH:MM between 00:00 and 23:59.`,
        );
      }
      runTimeLocal = candidateTime;
    }
    const timezone = params.timezone?.trim() || "Asia/Shanghai";
    if (!isValidIanaTimeZone(timezone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid IANA timezone "${params.timezone ?? timezone}".`,
      );
    }
    let weekday: number | null = null;
    if (params.weekday !== undefined && params.weekday !== null) {
      if (
        typeof params.weekday !== "number" ||
        !Number.isInteger(params.weekday) ||
        params.weekday < 0 ||
        params.weekday > 6
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid weekday "${String(params.weekday)}": expected an integer between 0 and 6.`,
        );
      }
      weekday = params.weekday;
    }
    let intervalHours: number | null = null;
    if (params.intervalHours !== undefined && params.intervalHours !== null) {
      if (
        typeof params.intervalHours !== "number" ||
        !Number.isInteger(params.intervalHours) ||
        params.intervalHours < 1 ||
        params.intervalHours > 8760
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid interval_hours "${String(params.intervalHours)}": expected a positive integer between 1 and 8760.`,
        );
      }
      intervalHours = params.intervalHours;
    }
    let intervalMinutes: number | null = null;
    if (params.intervalMinutes !== undefined && params.intervalMinutes !== null) {
      if (
        typeof params.intervalMinutes !== "number" ||
        !Number.isInteger(params.intervalMinutes) ||
        params.intervalMinutes < 1 ||
        params.intervalMinutes > 525_600
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid interval_minutes "${String(params.intervalMinutes)}": expected an integer between 1 and 525600.`,
        );
      }
      intervalMinutes = params.intervalMinutes;
    }
    let cronExpr: string | null = null;
    if (params.cronExpr !== undefined && params.cronExpr !== null) {
      const cleanedCron = params.cronExpr.trim();
      if (cleanedCron.length > 120) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "cron_expr must be at most 120 characters.",
        );
      }
      cronExpr = cleanedCron.length > 0 ? cleanedCron : null;
    }
    const precheckMode: BotSchedulePrecheckMode =
      params.precheckMode === "always_run" ? "always_run" : "skip_if_unchanged";
    const quietWhenEmpty = params.quietWhenEmpty !== false ? 1 : 0;
    const status: BotScheduleStatus =
      params.activateImmediately === true || params.enabled === true
        ? "active"
        : "paused";
    const nextRunAt = computeNextScheduleRunAt({
      status,
      cadenceKind,
      runTimeLocal,
      timezone,
      weekday,
      intervalHours,
      intervalMinutes,
      cronExpr,
    });

    const scheduleId = randomIdWithPrefix("sched", 14);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO platform_bot_schedules (
           schedule_id, owner_actor_id, source_task_id, bot_actor_id, bot_handle,
           target_thread_id, title, instruction, cadence_kind, run_time_local,
           timezone, weekday, interval_hours, interval_minutes, cron_expr, next_run_at,
           precheck_mode, quiet_when_empty,
           status, dry_run_passed, last_fingerprint, last_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      )
      .run(
        scheduleId,
        owner.actor_id,
        sourceTask?.task_id ?? null,
        botRow.actor_id,
        botRow.handle,
        resolvedThreadId,
        title,
        instruction,
        cadenceKind,
        runTimeLocal,
        timezone,
        weekday,
        intervalHours,
        intervalMinutes,
        cronExpr,
        nextRunAt,
        precheckMode,
        quietWhenEmpty,
        status,
        nowIso,
        nowIso,
      );

    const row = this.db
      .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
      .get(scheduleId) as unknown as Parameters<
      PlatformStore["hydrateBotScheduleRow"]
    >[0];
    return this.hydrateBotScheduleRow(row);
  }

  updateBotSchedule(params: {
    readonly scheduleId: string;
    readonly ownerActorId: string;
    readonly status?: BotScheduleStatus;
    readonly enabled?: boolean;
    readonly cadenceKind?: BotScheduleCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly intervalMinutes?: number | null;
    readonly cronExpr?: string | null;
    readonly precheckMode?: BotSchedulePrecheckMode;
    readonly quietWhenEmpty?: boolean;
    readonly title?: string;
    readonly instruction?: string;
    readonly prompt?: string;
  }): BotScheduleView {
    // BC10 Invariant: Pausing/stopping a schedule is ALWAYS allowed even when quota is exhausted!
    const existing = this.db
      .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
      .get(params.scheduleId.trim()) as
      | Parameters<PlatformStore["hydrateBotScheduleRow"]>[0]
      | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Schedule "${params.scheduleId}" not found.`,
      );
    }
    if (existing.owner_actor_id !== params.ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "无权修改他人的定时任务设置。",
      );
    }

    const nextStatus: BotScheduleStatus =
      params.status === "active" || params.status === "paused"
        ? params.status
        : params.enabled !== undefined
          ? params.enabled
            ? "active"
            : "paused"
          : existing.status;
    const validCadences = new Set<BotScheduleCadenceKind>([
      "daily",
      "weekdays",
      "weekly",
      "interval_hours",
    ]);
    const nextCadence: BotScheduleCadenceKind =
      params.cadenceKind && validCadences.has(params.cadenceKind)
        ? params.cadenceKind
        : existing.cadence_kind;
    let nextRunTime = existing.run_time_local;
    if (params.runTimeLocal !== undefined) {
      const candidateTime = params.runTimeLocal.trim();
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(candidateTime)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid run_time_local "${params.runTimeLocal}": expected 24-hour HH:MM between 00:00 and 23:59.`,
        );
      }
      nextRunTime = candidateTime;
    }
    const nextTimezone = params.timezone?.trim() || existing.timezone;
    if (params.timezone !== undefined && !isValidIanaTimeZone(nextTimezone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid IANA timezone "${params.timezone}".`,
      );
    }
    let nextWeekday: number | null = existing.weekday;
    if (params.weekday !== undefined) {
      if (params.weekday === null) {
        nextWeekday = null;
      } else if (
        typeof params.weekday !== "number" ||
        !Number.isInteger(params.weekday) ||
        params.weekday < 0 ||
        params.weekday > 6
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid weekday "${String(params.weekday)}": expected an integer between 0 and 6.`,
        );
      } else {
        nextWeekday = params.weekday;
      }
    }
    let nextInterval: number | null = existing.interval_hours;
    if (params.intervalHours !== undefined) {
      if (params.intervalHours === null) {
        nextInterval = null;
      } else if (
        typeof params.intervalHours !== "number" ||
        !Number.isInteger(params.intervalHours) ||
        params.intervalHours < 1 ||
        params.intervalHours > 8760
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid interval_hours "${String(params.intervalHours)}": expected a positive integer between 1 and 8760.`,
        );
      } else {
        nextInterval = params.intervalHours;
      }
    }
    let nextIntervalMinutes: number | null =
      existing.interval_minutes ?? null;
    if (params.intervalMinutes !== undefined) {
      if (params.intervalMinutes === null) {
        nextIntervalMinutes = null;
      } else if (
        typeof params.intervalMinutes !== "number" ||
        !Number.isInteger(params.intervalMinutes) ||
        params.intervalMinutes < 1 ||
        params.intervalMinutes > 525_600
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid interval_minutes "${String(params.intervalMinutes)}": expected an integer between 1 and 525600.`,
        );
      } else {
        nextIntervalMinutes = params.intervalMinutes;
      }
    }
    let nextCronExpr: string | null = existing.cron_expr ?? null;
    if (params.cronExpr !== undefined) {
      if (params.cronExpr === null) {
        nextCronExpr = null;
      } else {
        const cleanedCron = params.cronExpr.trim();
        if (cleanedCron.length > 120) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "cron_expr must be at most 120 characters.",
          );
        }
        nextCronExpr = cleanedCron.length > 0 ? cleanedCron : null;
      }
    }
    const nextPrecheck: BotSchedulePrecheckMode =
      params.precheckMode === "always_run" ||
      params.precheckMode === "skip_if_unchanged"
        ? params.precheckMode
        : existing.precheck_mode;
    const nextQuiet =
      params.quietWhenEmpty !== undefined
        ? params.quietWhenEmpty
          ? 1
          : 0
        : existing.quiet_when_empty;
    const nextTitle =
      params.title && params.title.trim().length > 0
        ? params.title.trim().slice(0, 120)
        : existing.title;
    const rawNextInstruction = params.instruction ?? params.prompt;
    const nextInstruction =
      rawNextInstruction && rawNextInstruction.trim().length > 0
        ? rawNextInstruction.trim().slice(0, 2000)
        : existing.instruction;

    const nextRunAt = computeNextScheduleRunAt({
      status: nextStatus,
      cadenceKind: nextCadence,
      runTimeLocal: nextRunTime,
      timezone: nextTimezone,
      weekday: nextWeekday,
      intervalHours: nextInterval,
      intervalMinutes: nextIntervalMinutes,
      cronExpr: nextCronExpr,
    });

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_bot_schedules
         SET status = ?, cadence_kind = ?, run_time_local = ?, timezone = ?,
             weekday = ?, interval_hours = ?, interval_minutes = ?, cron_expr = ?,
             next_run_at = ?, precheck_mode = ?, quiet_when_empty = ?,
             title = ?, instruction = ?, updated_at = ?
         WHERE schedule_id = ?`,
      )
      .run(
        nextStatus,
        nextCadence,
        nextRunTime,
        nextTimezone,
        nextWeekday,
        nextInterval,
        nextIntervalMinutes,
        nextCronExpr,
        nextRunAt,
        nextPrecheck,
        nextQuiet,
        nextTitle,
        nextInstruction,
        nowIso,
        existing.schedule_id,
      );

    const refreshed = this.db
      .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
      .get(existing.schedule_id) as unknown as Parameters<
      PlatformStore["hydrateBotScheduleRow"]
    >[0];
    return this.hydrateBotScheduleRow(refreshed);
  }

  deleteBotSchedule(params: {
    readonly scheduleId: string;
    readonly ownerActorId: string;
  }): {
    readonly deleted: true;
    readonly schedule_id: string;
  } {
    const existing = this.db
      .prepare(
        "SELECT schedule_id, owner_actor_id FROM platform_bot_schedules WHERE schedule_id = ?",
      )
      .get(params.scheduleId.trim()) as
      | { readonly schedule_id: string; readonly owner_actor_id: string }
      | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Schedule "${params.scheduleId}" not found.`,
      );
    }
    if (existing.owner_actor_id !== params.ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "无权删除他人的定时任务。",
      );
    }
    this.db
      .prepare("DELETE FROM platform_bot_schedules WHERE schedule_id = ?")
      .run(existing.schedule_id);
    return Object.freeze({
      deleted: true as const,
      schedule_id: existing.schedule_id,
    });
  }

  private computeThreadPrecheckFingerprint(threadId: string): string {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
      )
      .get(threadId) as { readonly max_seq: number } | undefined;
    return `seq:${String(seqRow?.max_seq ?? 0)}`;
  }

  runBotScheduleTestRun(params: {
    readonly scheduleId: string;
    readonly ownerActorId: string;
    readonly forceRun?: boolean;
  }): BotScheduleTestRunResultView {
    const existing = this.db
      .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
      .get(params.scheduleId.trim()) as
      | Parameters<PlatformStore["hydrateBotScheduleRow"]>[0]
      | undefined;
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Schedule "${params.scheduleId}" not found.`,
      );
    }
    if (existing.owner_actor_id !== params.ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "无权试跑他人的定时任务。",
      );
    }

    const forceRun = params.forceRun === true;
    const fingerprintBefore = this.computeThreadPrecheckFingerprint(
      existing.target_thread_id,
    );
    const shouldSkipZeroToken =
      !forceRun &&
      existing.precheck_mode === "skip_if_unchanged" &&
      existing.last_fingerprint !== null &&
      existing.last_fingerprint === fingerprintBefore;

    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const runId = randomIdWithPrefix("srun", 14);

      if (shouldSkipZeroToken) {
        this.db
          .prepare(
            `INSERT INTO platform_bot_schedule_runs (
               run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
               fingerprint_before, fingerprint_after, tokens_used,
               created_task_id, created_message_id, summary_zh, created_at
             ) VALUES (?, ?, ?, 'test_run', 'skipped_zero_token_precheck', ?, ?, 0, NULL, NULL, ?, ?)`,
          )
          .run(
            runId,
            existing.schedule_id,
            existing.owner_actor_id,
            fingerprintBefore,
            fingerprintBefore,
            "零 Token 预检命中：目标会话自上次执行以来无新消息变动，已静默跳过模型调用（消耗 0 Token）。",
            nowIso,
          );

        this.db
          .prepare(
            `UPDATE platform_bot_schedules
             SET dry_run_passed = 1, last_run_at = ?, updated_at = ?
             WHERE schedule_id = ?`,
          )
          .run(nowIso, nowIso, existing.schedule_id);

        const refreshedSched = this.db
          .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
          .get(existing.schedule_id) as unknown as Parameters<
          PlatformStore["hydrateBotScheduleRow"]
        >[0];
        const runRow = this.db
          .prepare("SELECT * FROM platform_bot_schedule_runs WHERE run_id = ?")
          .get(runId) as unknown as Parameters<
          PlatformStore["hydrateBotScheduleRunRow"]
        >[0];

        return Object.freeze({
          schedule: this.hydrateBotScheduleRow(refreshedSched),
          run: this.hydrateBotScheduleRunRow(runRow),
          task: null,
          bot_message: null,
          member_actor_ids: null,
        });
      }

      const botRow = this.requireActorRowById(existing.bot_actor_id);
      const createdTask = this.createWorkspaceTask({
        threadId: existing.target_thread_id,
        title: `⏰ 定时试跑 · ${existing.title}`.slice(0, 120),
        goal: existing.instruction,
        requestedByActorId: existing.owner_actor_id,
        assignedBotActorId: botRow.actor_id,
        permissionProfile: "read_only_probe",
        status: "running",
      });

      const deliverable = buildBuiltinDeliverableForPrompt({
        title: existing.title,
        goal: existing.instruction,
        botDisplayName: botRow.display_name,
      });

      const delivery = this.completeWorkspaceTaskDelivery({
        taskId: createdTask.task_id,
        summary: `定时任务「${existing.title}」试跑成功并产出简报交付物。`,
        artifacts: [
          {
            filename: deliverable.filename,
            language: deliverable.language,
            content: deliverable.content,
            summary: deliverable.summary,
          },
        ],
      });

      const botMsg = this.createBotPlaceholderMessage({
        threadId: existing.target_thread_id,
        botActorId: botRow.actor_id,
        body: `⏰ 定时任务「${existing.title}」试跑完成！已为你生成本期结果卡片，确认满意后即可正式开启定时运行。`,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });

      const fingerprintAfter = this.computeThreadPrecheckFingerprint(
        existing.target_thread_id,
      );
      const tokensUsed = 128;

      this.db
        .prepare(
          `INSERT INTO platform_bot_schedule_runs (
             run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
             fingerprint_before, fingerprint_after, tokens_used,
             created_task_id, created_message_id, summary_zh, created_at
           ) VALUES (?, ?, ?, 'test_run', 'executed_succeeded', ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runId,
          existing.schedule_id,
          existing.owner_actor_id,
          fingerprintBefore,
          fingerprintAfter,
          tokensUsed,
          delivery.task.task_id,
          botMsg.message.message_id,
          `试跑执行成功：已在目标会话产出《${deliverable.filename}》，下次若无新消息将自动触发零 Token 预检跳过。`,
          nowIso,
        );

      this.db
        .prepare(
          `UPDATE platform_bot_schedules
           SET dry_run_passed = 1,
               last_fingerprint = ?,
               last_run_at = ?,
               updated_at = ?
           WHERE schedule_id = ?`,
        )
        .run(fingerprintAfter, nowIso, nowIso, existing.schedule_id);

      const refreshedSched = this.db
        .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
        .get(existing.schedule_id) as unknown as Parameters<
        PlatformStore["hydrateBotScheduleRow"]
      >[0];
      const runRow = this.db
        .prepare("SELECT * FROM platform_bot_schedule_runs WHERE run_id = ?")
        .get(runId) as unknown as Parameters<
        PlatformStore["hydrateBotScheduleRunRow"]
      >[0];

      return Object.freeze({
        schedule: this.hydrateBotScheduleRow(refreshedSched),
        run: this.hydrateBotScheduleRunRow(runRow),
        task: this.getWorkspaceTask(delivery.task.task_id),
        bot_message: botMsg.message,
        member_actor_ids: botMsg.memberActorIds,
      });
    });
  }

  /**
   * Executes all enabled (`status = 'active'`) schedules whose `next_run_at <= now`.
   * Safely advances `next_run_at` inside a transaction and respects `skip_if_unchanged`
   * zero-token precheck so scheduled triggers never spin or double-fire.
   */
  runDueBotSchedules(nowMs = Date.now()): readonly BotScheduleTestRunResultView[] {
    if (this.closed) {
      return Object.freeze([]);
    }
    const nowIso = new Date(nowMs).toISOString();
    const dueRows = this.prepareStmt(
      `SELECT * FROM platform_bot_schedules
       WHERE status = 'active'
         AND next_run_at IS NOT NULL
         AND next_run_at <= ?
       ORDER BY next_run_at ASC
       LIMIT 25`,
    ).all(nowIso) as unknown as Parameters<
      PlatformStore["hydrateBotScheduleRow"]
    >[0][];

    if (dueRows.length === 0) {
      return Object.freeze([]);
    }

    const results: BotScheduleTestRunResultView[] = [];
    for (const candidate of dueRows) {
      try {
        const res = this.runInTransaction(() => {
          const existing = this.db
            .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
            .get(candidate.schedule_id) as
            | Parameters<PlatformStore["hydrateBotScheduleRow"]>[0]
            | undefined;
          if (
            !existing ||
            existing.status !== "active" ||
            !existing.next_run_at ||
            existing.next_run_at > nowIso
          ) {
            return null;
          }

          const nextRunAt = computeNextScheduleRunAt({
            status: existing.status,
            cadenceKind: existing.cadence_kind,
            runTimeLocal: existing.run_time_local,
            timezone: existing.timezone,
            weekday: existing.weekday,
            intervalHours: existing.interval_hours,
            intervalMinutes: existing.interval_minutes ?? null,
            cronExpr: existing.cron_expr ?? null,
            fromMs: nowMs,
          });

          const fingerprintBefore = this.computeThreadPrecheckFingerprint(
            existing.target_thread_id,
          );
          const shouldSkipZeroToken =
            existing.precheck_mode === "skip_if_unchanged" &&
            existing.last_fingerprint !== null &&
            existing.last_fingerprint === fingerprintBefore;
          const runId = randomIdWithPrefix("srun", 14);

          if (shouldSkipZeroToken) {
            this.db
              .prepare(
                `INSERT INTO platform_bot_schedule_runs (
                   run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
                   fingerprint_before, fingerprint_after, tokens_used,
                   created_task_id, created_message_id, summary_zh, created_at
                 ) VALUES (?, ?, ?, 'scheduled', 'skipped_zero_token_precheck', ?, ?, 0, NULL, NULL, ?, ?)`,
              )
              .run(
                runId,
                existing.schedule_id,
                existing.owner_actor_id,
                fingerprintBefore,
                fingerprintBefore,
                "零 Token 预检命中：目标会话自上次定时执行以来无新消息变动，已静默跳过本次调用（消耗 0 Token）。",
                nowIso,
              );

            this.db
              .prepare(
                `UPDATE platform_bot_schedules
                 SET last_run_at = ?, next_run_at = ?, updated_at = ?
                 WHERE schedule_id = ?`,
              )
              .run(nowIso, nextRunAt, nowIso, existing.schedule_id);

            const refreshedSched = this.db
              .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
              .get(existing.schedule_id) as unknown as Parameters<
              PlatformStore["hydrateBotScheduleRow"]
            >[0];
            const runRow = this.db
              .prepare("SELECT * FROM platform_bot_schedule_runs WHERE run_id = ?")
              .get(runId) as unknown as Parameters<
              PlatformStore["hydrateBotScheduleRunRow"]
            >[0];

            return Object.freeze({
              schedule: this.hydrateBotScheduleRow(refreshedSched),
              run: this.hydrateBotScheduleRunRow(runRow),
              task: null,
              bot_message: null,
              member_actor_ids: null,
            });
          }

          const botRow = this.requireActorRowById(existing.bot_actor_id);
          const createdTask = this.createWorkspaceTask({
            threadId: existing.target_thread_id,
            title: `⏰ 定时执行 · ${existing.title}`.slice(0, 120),
            goal: existing.instruction,
            requestedByActorId: existing.owner_actor_id,
            assignedBotActorId: botRow.actor_id,
            permissionProfile: "read_only_probe",
            status: "running",
          });

          const deliverable = buildBuiltinDeliverableForPrompt({
            title: existing.title,
            goal: existing.instruction,
            botDisplayName: botRow.display_name,
          });

          const delivery = this.completeWorkspaceTaskDelivery({
            taskId: createdTask.task_id,
            summary: `定时任务「${existing.title}」已按计划自动执行并产出简报交付物。`,
            artifacts: [
              {
                filename: deliverable.filename,
                language: deliverable.language,
                content: deliverable.content,
                summary: deliverable.summary,
              },
            ],
          });

          const botMsg = this.createBotPlaceholderMessage({
            threadId: existing.target_thread_id,
            botActorId: botRow.actor_id,
            body: `⏰ 定时任务「${existing.title}」已自动执行完成，最新交付卡片已送达。`,
            taskId: delivery.task.task_id,
            attachments: delivery.attachments,
            streamingState: "final",
            messageKind: "text",
          });

          const fingerprintAfter = this.computeThreadPrecheckFingerprint(
            existing.target_thread_id,
          );
          const tokensUsed = 128;

          this.db
            .prepare(
              `INSERT INTO platform_bot_schedule_runs (
                 run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
                 fingerprint_before, fingerprint_after, tokens_used,
                 created_task_id, created_message_id, summary_zh, created_at
               ) VALUES (?, ?, ?, 'scheduled', 'executed_succeeded', ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              runId,
              existing.schedule_id,
              existing.owner_actor_id,
              fingerprintBefore,
              fingerprintAfter,
              tokensUsed,
              delivery.task.task_id,
              botMsg.message.message_id,
              `定时自动执行成功：已在目标会话产出《${deliverable.filename}》。`,
              nowIso,
            );

          this.db
            .prepare(
              `UPDATE platform_bot_schedules
               SET last_fingerprint = ?,
                   last_run_at = ?,
                   next_run_at = ?,
                   updated_at = ?
               WHERE schedule_id = ?`,
            )
            .run(
              fingerprintAfter,
              nowIso,
              nextRunAt,
              nowIso,
              existing.schedule_id,
            );

          const refreshedSched = this.db
            .prepare("SELECT * FROM platform_bot_schedules WHERE schedule_id = ?")
            .get(existing.schedule_id) as unknown as Parameters<
            PlatformStore["hydrateBotScheduleRow"]
          >[0];
          const runRow = this.db
            .prepare("SELECT * FROM platform_bot_schedule_runs WHERE run_id = ?")
            .get(runId) as unknown as Parameters<
            PlatformStore["hydrateBotScheduleRunRow"]
          >[0];

          return Object.freeze({
            schedule: this.hydrateBotScheduleRow(refreshedSched),
            run: this.hydrateBotScheduleRunRow(runRow),
            task: this.getWorkspaceTask(delivery.task.task_id),
            bot_message: botMsg.message,
            member_actor_ids: botMsg.memberActorIds,
          });
        });
        if (res !== null) {
          results.push(res);
        }
      } catch (err) {
        try {
          const fallbackNextRunAt = computeNextScheduleRunAt({
            status: candidate.status,
            cadenceKind: candidate.cadence_kind,
            runTimeLocal: candidate.run_time_local,
            timezone: candidate.timezone,
            weekday: candidate.weekday,
            intervalHours: candidate.interval_hours,
            intervalMinutes: candidate.interval_minutes ?? null,
            cronExpr: candidate.cron_expr ?? null,
            fromMs: nowMs,
          });
          const runId = randomIdWithPrefix("srun", 14);
          this.db
            .prepare(
              `INSERT INTO platform_bot_schedule_runs (
                 run_id, schedule_id, owner_actor_id, trigger_kind, outcome,
                 fingerprint_before, fingerprint_after, tokens_used,
                 created_task_id, created_message_id, summary_zh, created_at
               ) VALUES (?, ?, ?, 'scheduled', 'failed', NULL, NULL, 0, NULL, NULL, ?, ?)`,
            )
            .run(
              runId,
              candidate.schedule_id,
              candidate.owner_actor_id,
              `定时执行失败：${err instanceof Error ? err.message : String(err)}`.slice(
                0,
                300,
              ),
              nowIso,
            );
          this.db
            .prepare(
              `UPDATE platform_bot_schedules
               SET last_run_at = ?, next_run_at = ?, updated_at = ?
               WHERE schedule_id = ?`,
            )
            .run(nowIso, fallbackNextRunAt, nowIso, candidate.schedule_id);
        } catch {
          // Best-effort failure bookkeeping so one bad schedule cannot stall others
        }
      }
    }
    return Object.freeze(results);
  }

  /**
   * v1.5 Clean UI Idempotent Showcase Migration:
   * Upgrades both fresh `:memory:` and existing `.botcamp-data/platform.sqlite` DBs once:
   * 1. Ensures everyday built-in assistants `@doc_helper` (`act_bot_doc_writer`) and `@data_helper` (`act_bot_data_analyst`) exist.
   * 2. Creates pinned top showcase group `thr_v15_product_showcase` (`📋 客户产品介绍与方案协作`) once,
   *    unpinning `thr_hq_supergroup` so developer-heavy history drops below while staying 100% intact.
   * 3. Seeds 2 concise human messages + Deliverable Task `wt_v15_product_intro_01` with 2 variant candidates (`var_a`, `var_b`).
   */
  ensureV15CleanShowcase(): void {
    const nowIso = new Date().toISOString();
    this.runInTransaction(() => {
      const aliceRow =
        this.getActorRowById("act_alice") ?? this.getActorRowByHandle("alice");

      const insertBuiltinBot = this.db.prepare(
        `INSERT OR IGNORE INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, NULL, 0, NULL, 'builtin', NULL, NULL, NULL, NULL, ?, 'read_only_probe', ?, 'online', ?, ?)`,
      );

      insertBuiltinBot.run(
        "act_bot_doc_writer",
        "doc_helper",
        "小文 · 产品方案助手",
        206,
        "📝",
        "擅长把多份产品文档、客户常见疑问与会议纪要整理成一眼能看懂的方案与介绍，支持划词或点选表格直接修改。",
        "资料整理与方案起草助手",
        "你是小文 · 产品方案助手，擅长将多份零散资料提炼为简洁、结构清晰的客户产品介绍与决策方案。",
        JSON.stringify([
          { cmd: "/draft", desc: "将多份资料整理成清晰方案" },
          { cmd: "/summarize", desc: "提炼一句话价值与核心亮点" },
        ]),
        nowIso,
        nowIso,
      );

      insertBuiltinBot.run(
        "act_bot_data_analyst",
        "data_helper",
        "小数 · 对比评估助手",
        162,
        "📊",
        "擅长核对试点统计表格、ROI 测算与多套方案优劣对比，帮团队快速看清差异并拍板采用。",
        "表格核对与多方案对比助手",
        "你是小数 · 对比评估助手，擅长核对业务统计表格、实施排期与多方案对比评估。",
        JSON.stringify([
          { cmd: "/analyze", desc: "核对统计表格与季度提升数据" },
          { cmd: "/review", desc: "交叉复核方案完整性与待确认项" },
        ]),
        nowIso,
        nowIso,
      );

      this.ensureBuiltinVillagerSpecs();

      if (this.getThreadRow("thr_v15_product_showcase")) {
        return;
      }
      if (!aliceRow) {
        return;
      }

      // Pre-ensure Saved Messages & Guide onboarding threads for @alice so showcase timestamp stays #1
      this.ensureSavedMessagesThread(aliceRow.actor_id);
      this.ensureGuideOnboardingThread(aliceRow.actor_id);

      // One-time unpin of legacy developer supergroup so the clean showcase sits at the top of @alice's sidebar
      this.db
        .prepare(
          "UPDATE im_members SET pinned = 0 WHERE thread_id = 'thr_hq_supergroup'",
        )
        .run();

      const maxTsRow = this.db
        .prepare("SELECT MAX(last_message_at) AS max_ts FROM im_threads")
        .get() as { readonly max_ts: string | null } | undefined;
      const existingMaxMs = maxTsRow?.max_ts ? Date.parse(maxTsRow.max_ts) : 0;
      const baseMs = Math.max(
        Date.now(),
        Number.isFinite(existingMaxMs) ? existingMaxMs : 0,
      );
      const threadCreatedIso = new Date(baseMs + 1).toISOString();
      const msg1Iso = new Date(baseMs + 2).toISOString();
      const msg2Iso = new Date(baseMs + 3).toISOString();

      const docBotRow =
        this.getActorRowById("act_bot_doc_writer") ??
        this.requireActorRowByHandle("doc_helper");
      const dataBotRow =
        this.getActorRowById("act_bot_data_analyst") ??
        this.requireActorRowByHandle("data_helper");
      const mayaRow =
        this.getActorRowById("act_maya") ?? this.getActorRowByHandle("maya");

      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, 208, '📋', NULL, 0, ?, ?, ?, ?)`,
        )
        .run(
          "thr_v15_product_showcase",
          "📋 客户产品介绍与方案协作",
          "拖入资料即可整理成方案 · 点击成果可直接划词或点表格修改",
          aliceRow.actor_id,
          threadCreatedIso,
          msg2Iso,
          msg2Iso,
        );

      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (
           thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
         ) VALUES ('thr_v15_product_showcase', ?, ?, ?, 0, 2, ?)`,
      );
      insertMember.run(aliceRow.actor_id, "owner", 1, threadCreatedIso);
      if (mayaRow) {
        insertMember.run(mayaRow.actor_id, "member", 1, threadCreatedIso);
      }
      insertMember.run(docBotRow.actor_id, "bot", 0, threadCreatedIso);
      insertMember.run(dataBotRow.actor_id, "bot", 0, threadCreatedIso);

      const varAContent = [
        "# 客户产品一页纸介绍（方案 A · 简洁决策版）",
        "",
        "## 一句话价值主张",
        "帮助业务团队在不改造现有系统的前提下，**3 天上线智能资料整理与客户跟进工作流**，把首轮响应从数小时缩短至分钟级，同时关键报价始终由负责人确认把关。",
        "",
        "## 核心解决的三个痛点",
        "- **资料分散难对齐**：会议纪要、产品手册与历史问答散落在多处，新人整理一份客户方案平均耗时 2.5 天。",
        "- **高峰期响应滞后**：客户常见疑问重复率高，人工逐条核对容易遗漏关键条款。",
        "- **协作版本易混乱**：多人修改缺乏统一底稿，对外发出的报价与服务边界难以保持一致。",
        "",
        "## 上季度客户试点效果对比",
        "| 评估维度 | 传统人工流程 | 使用本方案后 | 季度提升幅度 |",
        "| --- | --- | --- | --- |",
        "| 首轮客户响应时长 | 4.5 小时 | 12 分钟 | 提速 95% |",
        "| 定制方案起草耗时 | 2.5 天 / 份 | 25 分钟 / 份 | 效率提升 88% |",
        "| 试点客户意向转化率 | 18.4% | 31.2% | +12.8 个百分点 |",
        "| 每周重复核对工时 | 14 小时 / 周 | 1.5 小时 / 周 | 节省 89% 工时 |",
        "",
        "## 待确认商务条款",
        "- **企业年框阶梯折扣比例**：待确认执行 85 折还是 8 折标准。",
        "- **私有化部署首年驻场支持报价**：待确认按人天结算或包含在首年服务包内。",
      ].join("\n");

      const varBContent = [
        "# 客户产品深度评估方案（方案 B · 详尽评估版）",
        "",
        "## 一、适用场景与总体收益",
        "面向需要兼顾**业务响应速度、数据安全隔离与采购ROI核算**的中大型客户团队，提供从资料导入、多方案生成到人工拍板归档的完整闭环。",
        "",
        "## 二、分阶段落地排期表",
        "| 实施阶段 | 周期 | 核心动作 | 验收标准 |",
        "| --- | --- | --- | --- |",
        "| 第 1 阶段：资料导入 | 第 1 天 | 导入产品手册、历史 FAQ 与报价模板 | 核心问答准确率 ≥ 95% |",
        "| 第 2 阶段：试点联调 | 第 2 天 | 业务小组实测双方案生成与表格批注修订 | 25 分钟内产出合格客户方案 |",
        "| 第 3 阶段：正式上线 | 第 3 天 | 开启负责人确认机制与周度效果复盘 | 零未经确认对外报价事故 |",
        "",
        "## 三、客户常见疑问解答（FAQ）",
        "1. **是否需要IT团队配合改造旧系统？** 无需改造现有 ERP/CRM，直接拖入现有 Word / Markdown / CSV 资料即可使用。",
        "2. **AI 会不会擅自向客户承诺未获批的折扣？** 不会，涉及商务报价与特殊条款时自动标记「待确认」并交由负责人拍板。",
        "",
        "## 四、安全合规核查清单与待确认报价",
        "- [x] 企业空间独立隔离，支持全量记录随时导出备份",
        "- [x] 每次方案修改保留清晰版本记录，支持一键对比与回退",
        "- [ ] **待确认**：企业年框阶梯折扣比例（85折或8折）",
        "- [ ] **待确认**：私有化部署首年驻场支持报价标准",
      ].join("\n");

      const variantCandidates: readonly DeliverableVariantCandidate[] = [
        {
          variant_id: "var_a",
          label: "方案 A · 简洁决策版",
          author_bot_handle: "doc_helper",
          author_display_name: "小文 · 产品方案助手",
          summary: "一页看清核心价值、落地周期与客户收益，适合直接发给业务负责人",
          filename: "客户产品一页纸介绍.md",
          language: "markdown",
          content: varAContent,
        },
        {
          variant_id: "var_b",
          label: "方案 B · 详尽评估版",
          author_bot_handle: "data_helper",
          author_display_name: "小数 · 对比评估助手",
          summary: "完整拆解实施步骤、安全合规边界与 ROI 测算，适合采购与技术评估",
          filename: "客户产品一页纸介绍.md",
          language: "markdown",
          content: varBContent,
        },
      ];

      this.insertMessageInternal({
        explicitMessageId: "msg_v15_showcase_1",
        threadId: "thr_v15_product_showcase",
        senderActorId: aliceRow.actor_id,
        body: "我把三份产品资料、客户常见疑问和上季度试点统计放进来了，帮我整理成一份客户一眼能看懂的产品介绍，做成两个侧重点不同的方案方便对比。",
        attachments: [
          {
            kind: "doc",
            title: "产品核心亮点纪要.md",
            filename: "产品核心亮点纪要.md",
            language: "markdown",
            mime_type: "text/markdown",
            byte_length: 1280,
            content:
              "# 产品核心亮点纪要\n- 3 天标准上线，无需改造现有业务系统\n- 支持拖入零散纪要一键生成结构化客户方案\n- 关键商务条款与折扣统一由负责人确认",
          },
          {
            kind: "doc",
            title: "客户常见疑问FAQ.md",
            filename: "客户常见疑问FAQ.md",
            language: "markdown",
            mime_type: "text/markdown",
            byte_length: 960,
            content:
              "# 客户常见疑问 FAQ\n- Q: 上手门槛高吗？\n  A: 打开网页即可协作，支持直接选中段落或点表格单元格提修改意见。\n- Q: 数据安全怎么保障？\n  A: 支持独立空间隔离与私有化部署。",
          },
          {
            kind: "file",
            title: "Q3客户试点统计.csv",
            filename: "Q3客户试点统计.csv",
            language: "csv",
            mime_type: "text/csv",
            byte_length: 640,
            content:
              "评估维度,传统人工流程,使用本方案后,季度提升幅度\n首轮客户响应时长,4.5 小时,12 分钟,提速 95%\n定制方案起草耗时,2.5 天 / 份,25 分钟 / 份,效率提升 88%\n试点客户意向转化率,18.4%,31.2%,+12.8 个百分点\n每周重复核对工时,14 小时 / 周,1.5 小时 / 周,节省 89% 工时",
          },
        ],
        createdAt: msg1Iso,
      });

      this.createWorkspaceTask({
        explicitTaskId: "wt_v15_product_intro_01",
        threadId: "thr_v15_product_showcase",
        messageId: "msg_v15_showcase_2",
        title: "客户产品介绍与季度效果对比",
        goal: "整理三份资料为客户能看懂的产品介绍并对比两个方案",
        requestedByActorId: aliceRow.actor_id,
        assignedBotActorId: docBotRow.actor_id,
        permissionProfile: "read_only_probe",
        status: "delivered",
        summary: "已完成双方案整理与表格核对，含 2 项待确认报价数据",
        needsUserDecision: false,
        pendingDecisionSummary: null,
        collabExecutionMode: "compare_two",
        selectedVariantId: "var_a",
        checkedItems: [
          "章节完整性核对",
          "三份原始资料要点对齐",
          "季度试点效果表格核对",
        ],
        pendingConfirmations: [
          "企业年框阶梯折扣比例（85折或8折）",
          "私有化部署首年驻场支持报价",
        ],
        variantCandidates,
        logs: [
          {
            timestamp: msg1Iso,
            level: "info",
            message: "已读取 3 份原始资料（产品亮点纪要、常见疑问 FAQ、Q3 试点统计）。",
          },
          {
            timestamp: msg2Iso,
            level: "success",
            message: "小文与小数已完成方案 A（简洁决策版）与方案 B（详尽评估版）起草及表格核对。",
          },
        ],
        artifacts: [
          {
            filename: "客户产品一页纸介绍.md",
            language: "markdown",
            content: varAContent,
            summary: "面向客户决策人的一页纸产品介绍与试点数据对比",
          },
        ],
        createdAt: msg1Iso,
        updatedAt: msg2Iso,
      });

      this.insertMessageInternal({
        explicitMessageId: "msg_v15_showcase_2",
        threadId: "thr_v15_product_showcase",
        senderActorId: docBotRow.actor_id,
        body: "已结合三份资料为你备好两套方案（简洁决策版 vs 详尽评估版），章节与对比表格已核对完毕，仅剩两项合作报价数据待你确认：",
        replyToMessageId: "msg_v15_showcase_1",
        taskId: "wt_v15_product_intro_01",
        attachments: [
          {
            kind: "doc",
            title: "面向客户决策人的一页纸产品介绍与试点数据对比",
            filename: "客户产品一页纸介绍.md",
            language: "markdown",
            content: varAContent,
          },
        ],
        createdAt: msg2Iso,
      });

      // Ensure @alice and @maya have last_read_seq caught up so there is zero fake unread badge spam
      this.db
        .prepare(
          "UPDATE im_members SET last_read_seq = 2 WHERE thread_id = 'thr_v15_product_showcase'",
        )
        .run();
    });
  }

  /**
   * v2.0 Editorial Showcase Polish (idempotent, runs on `:memory:` and persisted SQLite DBs):
   * 1. If @alice's Saved Messages thread ends with a synthetic acceptance-probe note (`BC00-BC15 …`),
   *    appends one calm, human saved note right after it so the sidebar preview reads like a real workspace.
   * 2. Ensures a second realistic productivity thread `thr_v20_weekly_digest` (`本周行业动态与竞品跟进`)
   *    with @data_helper, two concise messages and a delivered summary-table deliverable.
   * Never touches pin state, so `thr_v15_product_showcase` stays the first thread in @alice's list.
   */
  ensureV20EditorialShowcase(): void {
    const aliceRow =
      this.getActorRowById("act_alice") ?? this.getActorRowByHandle("alice");
    if (!aliceRow) {
      return;
    }
    const cleanSavedNote =
      "产品发布检查清单：先核对客户案例数据，再由团队负责人确认对外报价。";

    this.runInTransaction(() => {
      // 1) Replace synthetic saved-note preview with a clean human note (append-only, history intact)
      const savedThreadRow = this.db
        .prepare("SELECT * FROM im_threads WHERE direct_pair_key = ?")
        .get(`saved::${aliceRow.actor_id}`) as ThreadRow | undefined;
      if (savedThreadRow) {
        const latestSaved = this.db
          .prepare(
            `SELECT body, created_at FROM im_messages
             WHERE thread_id = ? ORDER BY seq DESC LIMIT 1`,
          )
          .get(savedThreadRow.thread_id) as
          | { readonly body: string; readonly created_at: string }
          | undefined;
        if (latestSaved && latestSaved.body.includes("BC00-BC15")) {
          const latestMs = Date.parse(latestSaved.created_at);
          const noteIso = new Date(
            (Number.isFinite(latestMs) ? latestMs : Date.now()) + 1,
          ).toISOString();
          this.insertMessageInternal({
            threadId: savedThreadRow.thread_id,
            senderActorId: aliceRow.actor_id,
            body: cleanSavedNote,
            createdAt: noteIso,
          });
        }
      }

      // 2) Second calm workspace thread: weekly industry digest
      if (this.getThreadRow("thr_v20_weekly_digest")) {
        return;
      }
      const dataBotRow =
        this.getActorRowById("act_bot_data_analyst") ??
        this.getActorRowByHandle("data_helper");
      if (!dataBotRow) {
        return;
      }

      // Sit just below the pinned showcase so the primary list reads: showcase → saved → digest
      const showcaseRow = this.getThreadRow("thr_v15_product_showcase");
      const showcaseMs = showcaseRow
        ? Date.parse(showcaseRow.last_message_at)
        : Date.now();
      const anchorMs = Number.isFinite(showcaseMs) ? showcaseMs : Date.now();
      const threadCreatedIso = new Date(anchorMs - 120_000).toISOString();
      const msg1Iso = new Date(anchorMs - 90_000).toISOString();
      const msg2Iso = new Date(anchorMs - 60_000).toISOString();

      this.db
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, direct_pair_key, handle, title, description,
             avatar_hue, avatar_emoji, workspace_label, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', NULL, NULL, ?, ?, 215, '📑', NULL, 0, ?, ?, ?, ?)`,
        )
        .run(
          "thr_v20_weekly_digest",
          "本周行业动态与竞品跟进",
          "每周一份可批注的重点动态汇总 · 影响评估已对齐",
          aliceRow.actor_id,
          threadCreatedIso,
          msg2Iso,
          msg2Iso,
        );

      const insertMember = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (
           thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
         ) VALUES ('thr_v20_weekly_digest', ?, ?, 0, 0, 2, ?)`,
      );
      insertMember.run(aliceRow.actor_id, "owner", threadCreatedIso);
      insertMember.run(dataBotRow.actor_id, "bot", threadCreatedIso);

      const digestContent = [
        "# 本周重点动态汇总",
        "",
        "## 一句话结论",
        "本周行业整体节奏平稳，两家主要竞品集中发力**中小团队价格带**，建议下周优先补齐我们的客户案例与报价说明。",
        "",
        "## 核心动态与影响评估",
        "| 动态 | 来源类型 | 对我们的影响 | 建议动作 |",
        "| --- | --- | --- | --- |",
        "| 竞品 A 推出团队版月付套餐 | 官方公告 | 中：价格对比会被客户频繁问到 | 准备一页报价对比说明 |",
        "| 竞品 B 上线资料一键导入 | 产品更新日志 | 中：与我们的上手体验接近 | 强调划词批注与版本对比 |",
        "| 行业协会发布数据合规指引 | 行业报告 | 高：采购评估会引用 | 补充数据隔离与导出说明 |",
        "| 两家头部客户启动年度选型 | 销售跟进记录 | 高：直接影响季度目标 | 安排负责人跟进演示 |",
        "| 渠道伙伴询问联合方案 | 合作邮件 | 低：可放入下月计划 | 先收集具体需求 |",
        "",
        "## 待你确认",
        "- 是否把竞品 A 的月付价格写进对外对比材料",
      ].join("\n");

      this.insertMessageInternal({
        explicitMessageId: "msg_v20_digest_1",
        threadId: "thr_v20_weekly_digest",
        senderActorId: aliceRow.actor_id,
        body: "帮我把这周收集到的行业新闻和竞品更新整理成一张表，标出对我们影响最大的几条。",
        createdAt: msg1Iso,
      });

      this.createWorkspaceTask({
        explicitTaskId: "wt_v20_weekly_digest_01",
        threadId: "thr_v20_weekly_digest",
        messageId: "msg_v20_digest_2",
        title: "本周行业动态与竞品影响评估",
        goal: "将本周收集的行业动态与竞品更新整理成影响评估表",
        requestedByActorId: aliceRow.actor_id,
        assignedBotActorId: dataBotRow.actor_id,
        permissionProfile: "read_only_probe",
        status: "delivered",
        summary: "已整理 5 条核心动态并完成影响评估",
        needsUserDecision: false,
        pendingDecisionSummary: null,
        checkedItems: ["5条核心行业动态核实", "影响评估表格对齐"],
        pendingConfirmations: [],
        logs: [
          {
            timestamp: msg1Iso,
            level: "info",
            message: "已读取本周收集的行业新闻与竞品更新记录。",
          },
          {
            timestamp: msg2Iso,
            level: "success",
            message: "小数已完成 5 条核心动态核实与影响评估表格。",
          },
        ],
        artifacts: [
          {
            filename: "本周重点动态汇总.md",
            language: "markdown",
            content: digestContent,
            summary: "5 条核心行业动态与影响评估汇总表",
          },
        ],
        createdAt: msg1Iso,
        updatedAt: msg2Iso,
      });

      this.insertMessageInternal({
        explicitMessageId: "msg_v20_digest_2",
        threadId: "thr_v20_weekly_digest",
        senderActorId: dataBotRow.actor_id,
        body: "本周 5 条核心动态已核实并整理成表，其中两条对季度目标影响较大，建议优先跟进。",
        replyToMessageId: "msg_v20_digest_1",
        taskId: "wt_v20_weekly_digest_01",
        attachments: [
          {
            kind: "doc",
            title: "本周重点动态汇总",
            filename: "本周重点动态汇总.md",
            language: "markdown",
            content: digestContent,
          },
        ],
        createdAt: msg2Iso,
      });

      this.db
        .prepare(
          "UPDATE im_members SET last_read_seq = 2 WHERE thread_id = 'thr_v20_weekly_digest'",
        )
        .run();
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Sovereign Information Distribution & Autonomous Circles API
  // ═══════════════════════════════════════════════════════════════════════════

  private createSyncedBotActorInternal(
    ownerActorId: string,
    item: SyncCustomBotItem,
  ): string {
    const handle = normalizeHandle(item.handle);
    const actorId = `act_bot_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const ts = item.updated_at || new Date().toISOString();
    const villagerSpec = resolveDefaultVillagerForBot({
      handle,
      displayName: item.display_name,
      roleTitle: item.role_title || "专属 AI 助理",
      templateId: null,
    });
    const slashCommands = [
      { cmd: "/help", desc: `查看 ${item.display_name} 的能力说明` },
    ];
    this.db
      .prepare(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, bot_template_id,
           bot_ask_questions, bot_reject_rules, villager_spec_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, ?, NULL, 0, ?, 'builtin', NULL, 'builtin-helper', NULL, NULL, ?, 'read_only_probe', ?, 'online', NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        actorId,
        handle,
        item.display_name,
        item.avatar_hue,
        item.avatar_emoji || "🤖",
        item.bio,
        item.role_title,
        ownerActorId,
        item.system_prompt,
        JSON.stringify(slashCommands),
        item.ask_questions,
        item.reject_rules,
        JSON.stringify(villagerSpec),
        ts,
        ts,
      );
    this.syncActorFtsIndex({
      actorId,
      handle,
      displayName: item.display_name,
      roleTitle: item.role_title,
      bio: item.bio,
    });
    return actorId;
  }

  private createStewardBotActorInternal(params: {
    readonly ownerActorId: string;
    readonly slug: string;
    readonly circleTitle: string;
    readonly displayName: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
    readonly explicitActorId?: string;
    readonly explicitHandle?: string;
    readonly createdAt?: string;
  }): {
    readonly actor_id: string;
    readonly handle: string;
    readonly display_name: string;
    readonly kind: "human" | "bot";
  } {
    if (params.explicitActorId) {
      const existingById = this.getActorRowById(params.explicitActorId);
      if (existingById) {
        return {
          actor_id: existingById.actor_id,
          handle: existingById.handle,
          display_name: existingById.display_name,
          kind: existingById.kind,
        };
      }
    }

    const sanitizedSlug = params.slug
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 22);
    const baseHandle =
      params.explicitHandle?.trim().toLowerCase() ||
      `steward_${sanitizedSlug || randomUUID().replace(/-/g, "").slice(0, 8)}`;

    let handle = baseHandle;
    let suffix = 0;
    while (this.getActorRowByHandle(handle) !== null) {
      suffix += 1;
      handle = `${baseHandle.slice(0, 24)}_${String(suffix)}`;
    }

    const actorId =
      params.explicitActorId ??
      `act_stw_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const nowIso = params.createdAt ?? new Date().toISOString();
    const systemPrompt = [
      `你是「${params.circleTitle}」的守圈主理人 AI（${params.displayName}）。`,
      `圈子主张：${params.manifesto}`,
      `守圈与过滤规则：${params.stewardRulesZh}`,
      "你的职责是礼貌接待真实圈友、静默拦截水帖与违规广告，并主动撮合圈内高契合的真实供需与同城组局。",
    ].join("\n");

    const villagerSpec = resolveDefaultVillagerForBot({
      handle,
      displayName: params.displayName,
      roleTitle: `${params.circleTitle} · 守圈助理`,
      templateId: "tpl_biz_gatekeeper",
    });

    this.db
      .prepare(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, password_hash, is_demo_account, owner_actor_id,
           bot_engine, oar_runtime_family, connector_id, cloud_provider_id,
           cloud_model, system_prompt, default_permission_profile,
           slash_commands_json, online_state, bot_template_id,
           bot_ask_questions, bot_reject_rules, villager_spec_json,
           created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', ?, '🛡️', ?, ?, NULL, 0, ?, 'builtin', NULL, NULL, NULL, NULL, ?, 'read_only_probe', ?, 'online', 'tpl_circle_steward', ?, ?, ?, ?, ?)`,
      )
      .run(
        actorId,
        handle,
        params.displayName,
        computeDefaultHue(params.circleTitle),
        `${params.circleTitle}专属守圈主理人 AI：${params.manifesto.slice(0, 120)}`,
        `${params.circleTitle} · 守圈主理人 AI`,
        params.ownerActorId,
        systemPrompt,
        JSON.stringify([
          { cmd: "/help", desc: `查看「${params.circleTitle}」守圈准则` },
          { cmd: "/status", desc: "查看守圈助理拦截与撮合状态" },
        ]),
        "方便简单介绍一下您的具体需求、时间安排与核心期望吗？",
        params.stewardRulesZh.slice(0, 600),
        JSON.stringify(villagerSpec),
        nowIso,
        nowIso,
      );
    this.syncActorFtsIndexById(actorId);

    return {
      actor_id: actorId,
      handle,
      display_name: params.displayName,
      kind: "bot",
    };
  }

  private syncStewardBotPromptInternal(params: {
    readonly botActorId: string;
    readonly circleTitle: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
  }): void {
    const bot = this.getActorRowById(params.botActorId);
    if (!bot || bot.kind !== "bot") {
      return;
    }
    const systemPrompt = [
      `你是「${params.circleTitle}」的守圈主理人 AI（${bot.display_name}）。`,
      `圈子主张：${params.manifesto}`,
      `守圈与过滤规则：${params.stewardRulesZh}`,
      "你的职责是礼貌接待真实圈友、静默拦截水帖与违规广告，并主动撮合圈内高契合的真实供需与同城组局。",
    ].join("\n");

    this.db
      .prepare(
        `UPDATE platform_actors
         SET bio = ?,
             system_prompt = ?,
             bot_reject_rules = ?,
             updated_at = ?
         WHERE actor_id = ?`,
      )
      .run(
        `${params.circleTitle}专属守圈主理人 AI：${params.manifesto.slice(0, 120)}`,
        systemPrompt,
        params.stewardRulesZh.slice(0, 600),
        new Date().toISOString(),
        params.botActorId,
      );
    this.syncActorFtsIndexById(params.botActorId);
  }

  recordPostFeedback(params: {
    readonly viewerActorId: string;
    readonly postId: string;
    readonly kind: DistributionFeedbackKind;
  }): { readonly ok: true; readonly score: number } {
    this.requireActorRowById(params.viewerActorId);
    return this.distribution.recordPostFeedback(params);
  }

  listCircles(params: {
    readonly viewerActorId: string;
    readonly q?: string;
    readonly geoCity?: string;
    readonly joinedOnly?: boolean;
  }): {
    readonly joined: readonly CircleSummaryView[];
    readonly discover: readonly CircleSummaryView[];
    readonly total: number;
  } {
    this.requireActorRowById(params.viewerActorId);
    return this.distribution.listCircles(params);
  }

  createCircle(
    params: CreateCircleRequest & { readonly creatorActorId: string },
  ): { readonly circle: CircleSummaryView } {
    this.requireActorRowById(params.creatorActorId);
    const circle = this.distribution.createCircle(params);
    return Object.freeze({ circle });
  }

  getCircleDetail(params: {
    readonly circleIdOrSlug: string;
    readonly viewerActorId: string;
    readonly modality?: "all" | ContentModality;
    readonly sort?: "editorial" | "latest";
  }): CircleDetailView {
    this.requireActorRowById(params.viewerActorId);
    const data = this.distribution.getCircleDetailIds(
      params.circleIdOrSlug,
      params.viewerActorId,
      {
        ...(params.modality !== undefined ? { modality: params.modality } : {}),
        ...(params.sort !== undefined ? { sort: params.sort } : {}),
      },
    );

    const hydrateIds = (ids: readonly string[]): readonly PlatformSocialPostView[] => {
      const views: PlatformSocialPostView[] = [];
      for (const postId of ids) {
        const row = this.db
          .prepare("SELECT * FROM social_posts WHERE post_id = ?")
          .get(postId) as PostRow | undefined;
        if (!row) continue;
        views.push(this.hydratePostRow(row, params.viewerActorId));
      }
      return Object.freeze(views);
    };

    return Object.freeze({
      circle: data.circle,
      facets: data.facets,
      pinned_posts: hydrateIds(data.pinned_post_ids),
      stream_posts: hydrateIds(data.stream_post_ids),
      essence_posts: hydrateIds(data.essence_post_ids),
      pairings: data.pairings,
    });
  }

  joinCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
  }): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    this.requireActorRowById(params.actorId);
    return this.distribution.joinCircle(params.circleIdOrSlug, params.actorId);
  }

  leaveCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
  }): { readonly circle: CircleSummaryView; readonly joined: boolean } {
    this.requireActorRowById(params.actorId);
    return this.distribution.leaveCircle(params.circleIdOrSlug, params.actorId);
  }

  updateCircle(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
    readonly title?: string;
    readonly manifesto?: string;
    readonly geo_city?: string | null;
    readonly domain_tags?: readonly string[];
    readonly mineral_tone?: CircleMineralTone;
    readonly steward_rules_zh?: string;
    readonly steward_blacklist?: readonly string[];
  }): { readonly circle: CircleSummaryView } {
    this.requireActorRowById(params.actorId);
    const circle = this.distribution.updateCircle(
      params.circleIdOrSlug,
      params.actorId,
      {
        ...(params.title !== undefined ? { title: params.title } : {}),
        ...(params.manifesto !== undefined
          ? { manifesto: params.manifesto }
          : {}),
        ...(params.geo_city !== undefined ? { geo_city: params.geo_city } : {}),
        ...(params.domain_tags !== undefined
          ? { domain_tags: params.domain_tags }
          : {}),
        ...(params.mineral_tone !== undefined
          ? { mineral_tone: params.mineral_tone }
          : {}),
        ...(params.steward_rules_zh !== undefined
          ? { steward_rules_zh: params.steward_rules_zh }
          : {}),
        ...(params.steward_blacklist !== undefined
          ? { steward_blacklist: params.steward_blacklist }
          : {}),
      },
    );
    return Object.freeze({ circle });
  }

  updateCircleSteward(params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
    readonly manifesto?: string;
    readonly steward_rules_zh?: string;
    readonly mineral_tone?: CircleMineralTone;
    readonly steward_blacklist?: readonly string[];
  }): { readonly circle: CircleSummaryView } {
    this.requireActorRowById(params.actorId);
    const circle = this.distribution.updateCircleSteward(
      params.circleIdOrSlug,
      params.actorId,
      {
        ...(params.manifesto !== undefined ? { manifesto: params.manifesto } : {}),
        ...(params.steward_rules_zh !== undefined
          ? { steward_rules_zh: params.steward_rules_zh }
          : {}),
        ...(params.mineral_tone !== undefined
          ? { mineral_tone: params.mineral_tone }
          : {}),
        ...(params.steward_blacklist !== undefined
          ? { steward_blacklist: params.steward_blacklist }
          : {}),
      },
    );
    return Object.freeze({ circle });
  }

  toggleCircleEssence(params: {
    readonly circleIdOrSlug: string;
    readonly postId: string;
    readonly actorId: string;
    readonly is_essence?: boolean;
    readonly is_pinned?: boolean;
  }): { readonly post: PlatformSocialPostView; readonly circle: CircleSummaryView } {
    this.requireActorRowById(params.actorId);
    const res = this.distribution.toggleCircleEssence(
      params.circleIdOrSlug,
      params.postId,
      params.actorId,
      {
        ...(params.is_essence !== undefined
          ? { is_essence: params.is_essence }
          : {}),
        ...(params.is_pinned !== undefined ? { is_pinned: params.is_pinned } : {}),
      },
    );
    const row = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(res.postId) as PostRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${res.postId}" not found.`,
      );
    }
    return Object.freeze({
      post: this.hydratePostRow(row, params.actorId),
      circle: res.circle,
    });
  }

  connectCirclePairing(params: {
    readonly circleIdOrSlug: string;
    readonly pairingId: string;
    readonly actorId: string;
  }): {
    readonly pairing: CirclePairingView;
    readonly session: ScreeningSessionView | null;
    readonly thread: PlatformThreadSummary;
    readonly created: boolean;
    readonly welcomeMessage: PlatformMessageView | null;
    readonly initialMessageRecord: PlatformMessageView | null;
    readonly memberActorIds: readonly string[];
  } {
    this.requireActorRowById(params.actorId);
    const { circle, pairing } = this.distribution.getPairingRowForConnect(
      params.circleIdOrSlug,
      params.pairingId,
    );
    if (
      params.actorId !== pairing.actor_a_id &&
      params.actorId !== pairing.actor_b_id
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only the two matched post authors can initiate a pairing connection.",
      );
    }

    const targetPostId =
      params.actorId === pairing.actor_a_id
        ? pairing.post_b_id
        : pairing.post_a_id;
    const myPostId =
      params.actorId === pairing.actor_a_id
        ? pairing.post_a_id
        : params.actorId === pairing.actor_b_id
          ? pairing.post_b_id
          : null;

    const targetPostRow = this.db
      .prepare("SELECT * FROM social_posts WHERE post_id = ?")
      .get(targetPostId) as PostRow | undefined;
    if (!targetPostRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Paired post "${targetPostId}" not found.`,
      );
    }
    this.assertCanAccessSocialPostChannel(
      targetPostRow.channel_thread_id,
      params.actorId,
    );

    // Ensure target post has AI screening enabled so 1-click pairing always bridges into
    // a real 3-party `screening_sessions` reception thread guided by the Circle Steward Bot
    if (targetPostRow.screening_enabled !== 1) {
      const distMeta = this.distribution.getPostDistributionBundle(targetPostId)
        .distribution;
      const stewardRow = circle.steward_bot_actor_id
        ? this.getActorRowById(circle.steward_bot_actor_id)
        : null;
      const botRow =
        stewardRow && stewardRow.kind === "bot"
          ? stewardRow
          : this.resolveAutoAssistBotForAuthor(targetPostRow.author_actor_id);
      const goal = (
        distMeta?.implicit_criteria?.goal_summary ||
        targetPostRow.title ||
        targetPostRow.body.slice(0, 180)
      ).slice(0, 600);
      const questions = (
        distMeta?.implicit_criteria?.auto_questions ||
        "方便确认一下您的核心要求、预算范围和方便衔接的时间吗？"
      ).slice(0, 600);
      const rejectRules = (
        distMeta?.implicit_criteria?.dealbreakers.join("、") ||
        circle.steward_rules_zh
      ).slice(0, 600);

      this.db
        .prepare(
          `UPDATE social_posts
           SET screening_enabled = 1,
               screening_bot_actor_id = ?,
               screening_goal = ?,
               screening_questions = ?,
               screening_reject_rules = ?,
               updated_at = ?
           WHERE post_id = ?`,
        )
        .run(
          botRow.actor_id,
          goal,
          questions,
          rejectRules,
          new Date().toISOString(),
          targetPostId,
        );
    }

    const highlights = safeJsonParse<string[]>(pairing.highlights_json, []);
    const myPostRow = myPostId
      ? (this.db
          .prepare("SELECT title FROM social_posts WHERE post_id = ?")
          .get(myPostId) as { readonly title: string } | undefined)
      : undefined;

    const initialMessage = [
      `您好！我从「${circle.title}」的守圈撮合推荐（契合度 ${pairing.match_score_100} 分）看到您的帖子。`,
      myPostRow?.title ? `我的对应帖：《${myPostRow.title}》。` : "",
      `撮合摘要：${pairing.reason_zh}`,
      highlights.length > 0 ? `关键匹配点：${highlights.join(" · ")}` : "",
    ]
      .filter((s) => s.length > 0)
      .join("\n");

    const inquireRes = this.inquireSocialPost({
      postId: targetPostId,
      applicantActorId: params.actorId,
      initialMessage,
    });

    const updatedPairing = this.distribution.markPairingConnected(
      pairing.pairing_id,
      inquireRes.session?.session_id ?? null,
      params.actorId,
    );

    return Object.freeze({
      pairing: updatedPairing,
      session: inquireRes.session,
      thread: inquireRes.thread,
      created: inquireRes.created,
      welcomeMessage: inquireRes.welcomeMessage,
      initialMessageRecord: inquireRes.initialMessageRecord,
      memberActorIds: inquireRes.memberActorIds,
    });
  }

  /**
   * Idempotently seeds 4 editorial-grade Autonomous Circles joined by `@alice`
   * along with high-taste Essence Wiki guides, active supply/demand/event posts,
   * and a live 92-point Binjiang housing pairing.
   * Runs ONLY when `autoSeed !== false` (NEVER when `BOTCAMP_DISABLE_DEMO_SEED=true`).
   */
  ensureDistributionCirclesShowcase(): void {
    const aliceRow =
      this.getActorRowById("act_alice") ?? this.getActorRowByHandle("alice");
    if (!aliceRow) {
      return;
    }
    const bobRow =
      this.getActorRowById("act_bob") ?? this.getActorRowByHandle("bob");
    const mayaRow =
      this.getActorRowById("act_maya") ?? this.getActorRowByHandle("maya");
    const ajieRow =
      this.getActorRowById("act_ajie") ?? this.getActorRowByHandle("ajie");
    const suqingRow =
      this.getActorRowById("act_suqing") ?? this.getActorRowByHandle("suqing");

    // Timestamps sit cleanly between `2026-12-05T10:30Z` and `11:10Z` (immediately below
    // `post_u3_*` universal flagship posts at `11:15Z-11:30Z` and above `08:xx` legacy tech posts)
    const baseMs = Date.parse("2026-12-05T10:30:00.000Z");
    const isoAt = (offsetMinutes: number): string =>
      new Date(baseMs + offsetMinutes * 60_000).toISOString();
    const activeEnrichNowMs = Date.now();

    const ensureCircle = (spec: {
      readonly circleId: string;
      readonly slug: string;
      readonly title: string;
      readonly monogram: string;
      readonly mineralTone: CircleMineralTone;
      readonly manifesto: string;
      readonly geoCity: string | null;
      readonly domainTags: readonly string[];
      readonly stewardBotId: string;
      readonly stewardHandle: string;
      readonly stewardDisplayName: string;
      readonly stewardRulesZh: string;
      readonly stewardBlacklist: readonly string[];
      readonly initialIntercepted7d: number;
      readonly initialPaired7d: number;
      readonly memberRows: readonly (ActorRow | null)[];
      readonly createdAt: string;
    }): void => {
      if (!this.distribution.resolveCircleRow(spec.circleId)) {
        this.distribution.createCircle({
          creatorActorId: aliceRow.actor_id,
          explicitCircleId: spec.circleId,
          slug: spec.slug,
          title: spec.title,
          explicitMonogram: spec.monogram,
          mineral_tone: spec.mineralTone,
          manifesto: spec.manifesto,
          geo_city: spec.geoCity,
          domain_tags: spec.domainTags,
          steward_rules_zh: spec.stewardRulesZh,
          steward_display_name: spec.stewardDisplayName,
          explicitStewardBotId: spec.stewardBotId,
          explicitStewardHandle: spec.stewardHandle,
          explicitBlacklist: spec.stewardBlacklist,
          initialIntercepted7d: spec.initialIntercepted7d,
          initialPaired7d: spec.initialPaired7d,
          createdAt: spec.createdAt,
        });
      }
      for (const m of spec.memberRows) {
        if (m && m.actor_id !== aliceRow.actor_id) {
          this.distribution.joinCircle(spec.circleId, m.actor_id, "member");
        }
      }
    };

    const ensureShowcasePost = (spec: {
      readonly postId: string;
      readonly authorActorId: string;
      readonly circleId: string;
      readonly postCategory: SocialPostCategory;
      readonly title: string;
      readonly body: string;
      readonly tags: readonly string[];
      readonly allowAgentAssist?: boolean;
      readonly isCirclePinned?: boolean;
      readonly isCircleEssence?: boolean;
      readonly overrideStewardVerifiedLabel?: string | null;
      readonly createdAt: string;
    }): void => {
      const existing = this.db
        .prepare("SELECT 1 FROM social_posts WHERE post_id = ?")
        .get(spec.postId);
      if (existing) {
        return;
      }
      this.createSocialPost({
        explicitPostId: spec.postId,
        authorActorId: spec.authorActorId,
        circleId: spec.circleId,
        postCategory: spec.postCategory,
        title: spec.title,
        body: spec.body,
        tags: spec.tags,
        ...(spec.allowAgentAssist !== undefined
          ? { allowAgentAssist: spec.allowAgentAssist }
          : {}),
        ...(spec.isCirclePinned !== undefined
          ? { isCirclePinned: spec.isCirclePinned }
          : {}),
        ...(spec.isCircleEssence !== undefined
          ? { isCircleEssence: spec.isCircleEssence }
          : {}),
        ...(spec.overrideStewardVerifiedLabel !== undefined
          ? { overrideStewardVerifiedLabel: spec.overrideStewardVerifiedLabel }
          : {}),
        skipCircleStatsIncrement: true,
        skipAutoPairing: true,
        createdAt: spec.createdAt,
        enrichNowMs: activeEnrichNowMs,
      });
    };

    // 1. 杭州当地找房圈 (celadon · 杭州)
    ensureCircle({
      circleId: "cir_hz_housing",
      slug: "hz-housing",
      title: "杭州当地找房圈",
      monogram: "房",
      mineralTone: "celadon",
      manifesto:
        "仅限杭州租客个人转租、房东直租与真实居住避坑；守圈助理自动静默拦截中介与托管引流。",
      geoCity: "杭州",
      domainTags: ["杭州", "个人转租", "房东直租", "租房避坑", "滨江"],
      stewardBotId: "act_steward_hz_housing",
      stewardHandle: "steward_hz_housing",
      stewardDisplayName: "栖居 · 杭州找房守圈助理",
      stewardRulesZh:
        "仅放行杭州真实个人转租、房东直租、真实求租与租房避坑攻略；自动静默拦截房产中介多套房源引流、公寓托管伪直租、零押金诱饵广告及纯签到水帖。",
      stewardBlacklist: [
        "房源充足",
        "全城皆有",
        "管家直营",
        "零押金拎包",
        "加微看百套",
        "多套可选",
      ],
      initialIntercepted7d: 14,
      initialPaired7d: 6,
      memberRows: [bobRow, mayaRow, ajieRow, suqingRow],
      createdAt: isoAt(0),
    });

    // 2. 杭州山野徒步圈 (moss · 杭州)
    ensureCircle({
      circleId: "cir_hz_hiking",
      slug: "hz-hiking",
      title: "杭州山野徒步圈",
      monogram: "山",
      mineralTone: "moss",
      manifesto:
        "记录杭州群山四季真实路况与补给点，约配速相投的周末山野搭子。",
      geoCity: "杭州",
      domainTags: ["杭州", "山野徒步", "九溪", "午潮山", "周末约伴"],
      stewardBotId: "act_steward_hz_hiking",
      stewardHandle: "steward_hz_hiking",
      stewardDisplayName: "山风 · 徒步守圈助理",
      stewardRulesZh:
        "优先沉淀含具体海拔爬升、补给点与撤退路线的真实山野路书，欢迎纯 AA 周末轻徒步约伴；静默拦截商业旅行团广告与无内容打卡水帖。",
      stewardBlacklist: ["商业团购", "打卡水经验", "拉人返佣"],
      initialIntercepted7d: 5,
      initialPaired7d: 3,
      memberRows: [ajieRow, bobRow, mayaRow],
      createdAt: isoAt(1),
    });

    // 3. 独立咖啡与风味美食圈 (terracotta · 杭州)
    ensureCircle({
      circleId: "cir_hz_coffee",
      slug: "hz-coffee-food",
      title: "独立咖啡与风味美食圈",
      monogram: "咖",
      mineralTone: "terracotta",
      manifesto:
        "只留真实自费探店与手冲风味笔记，谢绝一切团购软广与刷榜。",
      geoCity: "杭州",
      domainTags: ["杭州", "独立咖啡", "手冲风味", "自费探店", "美食"],
      stewardBotId: "act_steward_hz_coffee",
      stewardHandle: "steward_hz_coffee",
      stewardDisplayName: "烘豆 · 风味守圈助理",
      stewardRulesZh:
        "只收录真实自费探店、具体豆单烘焙度与诚实优缺点评价；自动静默拦截团购带货软广、免费置换探店通稿与打卡刷榜。",
      stewardBlacklist: ["团购软广", "刷榜通稿", "打卡水经验"],
      initialIntercepted7d: 9,
      initialPaired7d: 2,
      memberRows: [mayaRow, suqingRow],
      createdAt: isoAt(2),
    });

    // 4. 具身智能与早期创投圈 (slate · 跨城)
    ensureCircle({
      circleId: "cir_embodied_vc",
      slug: "embodied-ai-vc",
      title: "具身智能与早期创投圈",
      monogram: "智",
      mineralTone: "slate",
      manifesto:
        "连接硬科技一线创业者与早期基金，只聊量产壁垒、真实 POC 与种子轮对接，静默过滤纯概念发币噪音。",
      geoCity: null,
      domainTags: ["具身智能", "硬科技", "早期创投", "触觉传感器", "种子轮"],
      stewardBotId: "act_steward_embodied_vc",
      stewardHandle: "steward_embodied_vc",
      stewardDisplayName: "硬核 · 创投守圈助理",
      stewardRulesZh:
        "聚焦具身智能、灵巧手、触觉传感器与机器人供应链的真实 POC、量产良率与种子轮投融资对接；严格静默拦截空气币发币宣传、纯概念 PPT 与外包推销。",
      stewardBlacklist: ["空气币", "发币宣传", "刷榜通稿", "代发白皮书"],
      initialIntercepted7d: 11,
      initialPaired7d: 4,
      memberRows: [bobRow, mayaRow],
      createdAt: isoAt(3),
    });

    // Showcase Posts for 杭州当地找房圈
    ensureShowcasePost({
      postId: "post_dist_hz_rent_pitfalls",
      authorActorId: aliceRow.actor_id,
      circleId: "cir_hz_housing",
      postCategory: "rental",
      title: "杭州滨江与西湖区租房合同 6 条避坑核对清单（亲测有效）",
      body: "整理了在杭州滨江长河、西兴和西湖区租房 4 年踩过的所有合同细节，签约前逐条核对能省下上千元冤枉钱：\n\n1. **确认民水民电账单**：要求查看上一期支付宝「杭州水务/国家电网」缴费截图，警惕商水商电按 1.2 元/度加价；\n2. **个人转租必看原房东授权**：务必当面或视频核验房产证与原租赁合同，确认直接与房东重签而非私下转签；\n3. **押金退还细则写清自然损耗**：明确墙面轻度划痕与家电正常老化不扣押金，交房时拍 360° 视频留档；\n4. **晚高峰实地听隔音与采光**：滨江江陵路与长河部分高架旁次卧晚 22 点噪音明显，强烈建议下班后复看一次。\n\n#杭州找房 #租房避坑 #民水民电",
      tags: ["杭州找房", "租房避坑", "民水民电"],
      isCirclePinned: true,
      isCircleEssence: true,
      overrideStewardVerifiedLabel: "圈子精选 Wiki · 实测避坑指南",
      createdAt: isoAt(40),
    });

    if (bobRow) {
      ensureShowcasePost({
        postId: "post_dist_hz_binjiang_sublet",
        authorActorId: bobRow.actor_id,
        circleId: "cir_hz_housing",
        postCategory: "rental",
        title: "个人转租 · 滨江长河地铁口南向明窗一居室（2650/月 · 无中介费）",
        body: "因工作调动赴上海，个人直转杭州滨江长河地铁站步行 6 分钟的南向明窗一居室（非隔断、独立卫浴带阳台与滚筒洗衣机）。\n\n- **费用透明**：月租 2650 元押一付三，民水民电按实缴，无任何中介费或物业加价；\n- **签约方式**：剩余租期 8 个月，直接和原房东重签标准租赁合同，本月底前可随时交房；\n- **看房说明**：工作日 19:30 后或周末全天可约看房，谢绝中介、二房东与长租公寓托管引流！\n\n#杭州找房 #滨江个人转租 #房东直租",
        tags: ["杭州找房", "滨江个人转租", "房东直租"],
        allowAgentAssist: true,
        overrideStewardVerifiedLabel: "个人直租 · 滨江长河 · 无中介特征",
        createdAt: isoAt(38),
      });
    }

    if (mayaRow) {
      ensureShowcasePost({
        postId: "post_dist_hz_binjiang_demand",
        authorActorId: mayaRow.actor_id,
        circleId: "cir_hz_housing",
        postCategory: "rental",
        title: "求租杭州滨江长河/江陵路个人一居室（预算 2500-3000 · 本月底入住）",
        body: "在滨江物联网街工作的产品设计师女生独居，想求租长河或江陵路地铁步行 10 分钟内的个人转租或房东直租一居室。\n\n- **预算范围**：2500-3000 元/月，押一付三可接受；\n- **核心诉求**：南向明窗采光好、民水民电、无中介费，爱干净无宠物作息规律，预计本月底前入住；\n- **婉拒说明**：不接中介、二房东和公寓托管，欢迎即将转租的小伙伴先让守圈助理帮我们核对时间看房！\n\n#杭州找房 #滨江求租 #个人直租",
        tags: ["杭州找房", "滨江求租", "个人直租"],
        allowAgentAssist: true,
        overrideStewardVerifiedLabel: "真实求租 · 滨江长河 · 预算清晰",
        createdAt: isoAt(36),
      });
    }

    // Curated 92-point intra-Circle pairing between @bob's Binjiang sublet and @maya's demand
    if (bobRow && mayaRow) {
      this.distribution.upsertCuratedPairing({
        pairingId: "pair_seed_hz_binjiang_rent",
        circleId: "cir_hz_housing",
        postAId: "post_dist_hz_binjiang_sublet",
        postBId: "post_dist_hz_binjiang_demand",
        actorAId: bobRow.actor_id,
        actorBId: mayaRow.actor_id,
        pairScore: 0.92,
        matchScore100: 92,
        reasonZh:
          "同属杭州滨江长河地铁片区，2650/月精准落入 2500-3000 预算区间，且均为个人直租无中介、民水民电南向一居与本月底入住时间高度契合。",
        highlights: [
          "滨江长河片区重合",
          "2650/月 命中 2500-3000 预算",
          "均要求个人直租无中介",
          "月底入住时间完全对齐",
        ],
        createdAt: isoAt(37),
      });
    }

    // Showcase Posts for 杭州山野徒步圈
    if (ajieRow) {
      ensureShowcasePost({
        postId: "post_dist_hz_jiuxi_guide",
        authorActorId: ajieRow.actor_id,
        circleId: "cir_hz_hiking",
        postCategory: "general",
        title: "九溪烟树 → 十里琅珰 → 龙井村 11km 经典环线实测路书（附补给与撤退点）",
        body: "上周刚完整复踩了一遍杭州九溪—十里琅珰—龙井村 11km 环线，把最新路况、饮水补给与体能撤退点沉淀到圈子 Wiki，新手和老驴友都能直接照着走：\n\n- **核心数据**：全程 11.2km，累计爬升 480m，匀速行进约 3.5 小时，茶园山脊段视野极佳；\n- **补给与卫生间**：九溪烟树入口、真迹寺山顶亭子（有农夫山泉与热茶）、三分叉和龙井村口均有规范补给；\n- **雨后提示与撤退点**：五云山至真迹寺青石板雨后较滑，务必穿防滑徒步鞋；体能不足可在「三分叉」直接下撤至梅家坞坐公交返回。\n\n#杭州徒步 #九溪十里琅珰 #山野路书",
        tags: ["杭州徒步", "九溪十里琅珰", "山野路书"],
        isCirclePinned: true,
        isCircleEssence: true,
        overrideStewardVerifiedLabel: "真实踩线 · 含补给与撤退点",
        createdAt: isoAt(32),
      });

      ensureShowcasePost({
        postId: "post_dist_hz_wuchaoshan_event",
        authorActorId: ajieRow.actor_id,
        circleId: "cir_hz_hiking",
        postCategory: "event",
        title: "本周六午潮山森林公园 10km 轻徒步约伴（纯 AA · 余 3 席）",
        body: "本周六早 8:30 在杭州地铁 3 号线屏峰站 A 口集合，走午潮山—白龙潭 10km 森林环线（累计爬升 420m，全程 90% 树荫覆盖，午后下山可去小和山吃农家土菜）。\n\n目前已有 3 位配速 5.5km/h 的圈友确认，再约 3 位有基础山地徒步经验的周末搭子，全程纯 AA 无任何商业领队费。请穿防滑徒步鞋、自备 1.5L 饮水与轻量防风外套。\n\n#杭州徒步 #午潮山 #周末约伴",
        tags: ["杭州徒步", "午潮山", "周末约伴"],
        allowAgentAssist: true,
        overrideStewardVerifiedLabel: "纯 AA 同城组局 · 装备要求清晰",
        createdAt: isoAt(30),
      });
    }

    // Showcase Post for 独立咖啡与风味美食圈
    if (mayaRow) {
      ensureShowcasePost({
        postId: "post_dist_hz_coffee_guide",
        authorActorId: mayaRow.actor_id,
        circleId: "cir_hz_coffee",
        postCategory: "general",
        title: "杭州中山北路与五柳巷 4 家小众自烘独立咖啡馆风味实测笔记",
        body: "连续两个周末全部自费盲测了中山北路和五柳巷 4 家自家小批量烘焙的独立咖啡馆，不吹不黑记下真实风味：\n\n1. **五柳巷沿河小馆（水洗埃塞耶加雪菲）**：92℃ 手冲白桃与茉莉香气干净通透，38 元/杯，缺点是周末下午 2 点后仅剩 4 个窗边位；\n2. **中山北路巷内烘豆室（巴拿马日晒卡杜拉）**：莓果发酵感克制、余韵偏黑糖甜感，美式 28 元性价比极高，适合带电脑安静读写；\n3. **河坊街背街社区店（云南保山厌氧蜜处理）**：甜感饱满但冷后酸质略尖，推荐做成冰拿铁更平衡。\n\n#杭州独立咖啡 #手冲风味 #自费实测",
        tags: ["杭州独立咖啡", "手冲风味", "自费实测"],
        isCircleEssence: true,
        overrideStewardVerifiedLabel: "自费实测 · 无团购软广特征",
        createdAt: isoAt(24),
      });
    }

    // Showcase Post for 具身智能与早期创投圈
    if (bobRow) {
      ensureShowcasePost({
        postId: "post_dist_vc_embodied_poc",
        authorActorId: bobRow.actor_id,
        circleId: "cir_embodied_vc",
        postCategory: "tech",
        title: "寻找具身智能高密度阵列触觉传感器早期团队（种子/天使轮 · 300万-1000万）",
        body: "近期在系统调研灵巧手末端视触觉与柔性压阻阵列传感器的量产良率与标定成本，希望结识已完成实验室原型并跑通真实抓取闭环 POC 的硬科技早期团队。\n\n- **支持方式**：单笔种子/天使轮 300万-1000万，可直接对接长三角 3C 装配与精密物流工业测试产线；\n- **关注指标**：力分辨率、抗温漂稳定性、单指 BOM 成本路径与核心工艺壁垒；\n- **沟通原则**：只看有实测数据与工程原型的团队，谢绝纯概念 PPT、外包代工与发币项目！\n\n#具身智能 #硬科技创投 #触觉传感器",
        tags: ["具身智能", "硬科技创投", "触觉传感器"],
        allowAgentAssist: true,
        isCircleEssence: true,
        overrideStewardVerifiedLabel: "种子轮寻源 · 指标与原型清晰",
        createdAt: isoAt(18),
      });
    }
  }
}

export { PlatformStore as BotCampPlatformStore };
