/**
 * BotCamp v0.5 Pixel-Fantasy Experience Contracts, Accessibility Palette,
 * Character/Summon/Presentation/Reward Schemas (PRD Chapter 17 & G0-07).
 */

export const BOTCAMP_PALETTE = Object.freeze({
  deepNightBlue: "#17243A",
  campfireOrange: "#F4A261",
  forestGreen: "#4F8062",
  magicPurple: "#8E79D6",
  parchmentWhite: "#F4E9CE",
  inkDark: "#121C2D",
  parchmentMutedInk: "#35465E",
  nightSecondaryText: "#C9D6EA",
  alertCrimson: "#FF8A80",
  alertInkOnLight: "#8E1B1B",
} as const);

export const BOTCAMP_TYPOGRAPHY_POLICY = Object.freeze({
  headingDisplayAllowsPixelAccent: true,
  bodyUsesStandardSans: true,
  codeUsesStandardMono: true,
  tablesUseStandardSans: true,
  permissionsAndFeesForbidPixelFont: true,
  wcagMinimumContrastBodyAA: 4.5,
  wcagMinimumContrastLargeTextAA: 3.0,
} as const);

export interface ContrastPairSpec {
  readonly id: string;
  readonly foregroundHex: string;
  readonly backgroundHex: string;
  readonly usage: "body" | "code" | "permission_notice" | "fee_badge" | "button";
  readonly minimumRatio: number;
}

export const BOTCAMP_ACCESSIBLE_PAIRS: readonly ContrastPairSpec[] =
  Object.freeze([
    {
      id: "night-body-parchment-on-deep-blue",
      foregroundHex: BOTCAMP_PALETTE.parchmentWhite,
      backgroundHex: BOTCAMP_PALETTE.deepNightBlue,
      usage: "body",
      minimumRatio: 4.5,
    },
    {
      id: "night-muted-on-deep-blue",
      foregroundHex: BOTCAMP_PALETTE.nightSecondaryText,
      backgroundHex: BOTCAMP_PALETTE.deepNightBlue,
      usage: "permission_notice",
      minimumRatio: 4.5,
    },
    {
      id: "night-campfire-accent-on-deep-blue",
      foregroundHex: BOTCAMP_PALETTE.campfireOrange,
      backgroundHex: BOTCAMP_PALETTE.deepNightBlue,
      usage: "fee_badge",
      minimumRatio: 4.5,
    },
    {
      id: "light-ink-on-parchment",
      foregroundHex: BOTCAMP_PALETTE.inkDark,
      backgroundHex: BOTCAMP_PALETTE.parchmentWhite,
      usage: "body",
      minimumRatio: 4.5,
    },
    {
      id: "light-muted-on-parchment",
      foregroundHex: BOTCAMP_PALETTE.parchmentMutedInk,
      backgroundHex: BOTCAMP_PALETTE.parchmentWhite,
      usage: "code",
      minimumRatio: 4.5,
    },
    {
      id: "campfire-cta-ink-on-orange",
      foregroundHex: BOTCAMP_PALETTE.inkDark,
      backgroundHex: BOTCAMP_PALETTE.campfireOrange,
      usage: "button",
      minimumRatio: 4.5,
    },
    {
      id: "light-alert-on-parchment",
      foregroundHex: BOTCAMP_PALETTE.alertInkOnLight,
      backgroundHex: BOTCAMP_PALETTE.parchmentWhite,
      usage: "permission_notice",
      minimumRatio: 4.5,
    },
  ]);

function parseHexChannel(hex: string, start: number): number {
  const value = Number.parseInt(hex.slice(start, start + 2), 16);
  if (Number.isNaN(value)) {
    throw new Error(`Invalid hex color "${hex}".`);
  }
  return value / 255;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : Math.pow((channel + 0.055) / 1.055, 2.4);
}

export function calculateRelativeLuminance(hexColor: string): number {
  const normalized = hexColor.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) {
    throw new Error(`Expected 6-digit #RRGGBB hex color, received "${hexColor}".`);
  }
  const r = srgbToLinear(parseHexChannel(normalized, 1));
  const g = srgbToLinear(parseHexChannel(normalized, 3));
  const b = srgbToLinear(parseHexChannel(normalized, 5));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function calculateContrastRatio(
  foregroundHex: string,
  backgroundHex: string,
): number {
  const lumA = calculateRelativeLuminance(foregroundHex);
  const lumB = calculateRelativeLuminance(backgroundHex);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export const CORE_CHARACTER_CLASSES = Object.freeze([
  "knight",
  "ranger",
  "mage",
] as const);

export type CoreCharacterClass = (typeof CORE_CHARACTER_CLASSES)[number];

export const CHARACTER_ACTIONS = Object.freeze([
  "idle",
  "acting",
  "waiting",
  "blocked",
  "delivered",
  "victory",
] as const);

export type CharacterAction = (typeof CHARACTER_ACTIONS)[number];

export const SPRITE_SIZES = Object.freeze([64, 96] as const);
export type SpriteSize = (typeof SPRITE_SIZES)[number];

export const PAPER_DOLL_SLOTS = Object.freeze([
  "body",
  "outfit",
  "main_hand",
  "off_hand",
  "accessory",
] as const);

export type PaperDollSlot = (typeof PAPER_DOLL_SLOTS)[number];

export interface SpriteAnimationSpec {
  readonly action: CharacterAction;
  readonly minFrames: 8;
  readonly maxFrames: 12;
  readonly defaultFrameCount: number;
  readonly loops: boolean;
}

export const SPRITE_ANIMATION_SPECS: Readonly<
  Record<CharacterAction, SpriteAnimationSpec>
> = Object.freeze({
  idle: { action: "idle", minFrames: 8, maxFrames: 12, defaultFrameCount: 8, loops: true },
  acting: { action: "acting", minFrames: 8, maxFrames: 12, defaultFrameCount: 10, loops: true },
  waiting: { action: "waiting", minFrames: 8, maxFrames: 12, defaultFrameCount: 8, loops: true },
  blocked: { action: "blocked", minFrames: 8, maxFrames: 12, defaultFrameCount: 8, loops: false },
  delivered: { action: "delivered", minFrames: 8, maxFrames: 12, defaultFrameCount: 10, loops: false },
  victory: { action: "victory", minFrames: 8, maxFrames: 12, defaultFrameCount: 12, loops: false },
});

export const AUTHORITATIVE_TASK_STATES = Object.freeze([
  "queued",
  "waiting_device",
  "running",
  "waiting_input",
  "waiting_approval",
  "reconciling",
  "outcome_unknown",
  "stop_requested",
  "stopped",
  "failed",
  "delivered",
  "accepted",
] as const);

export type AuthoritativeTaskState =
  (typeof AUTHORITATIVE_TASK_STATES)[number];

export interface TaskVisualMapping {
  readonly taskState: AuthoritativeTaskState;
  readonly characterAction: CharacterAction;
  readonly sceneDimmed: boolean;
  readonly realtimeAttackAllowed: boolean;
  readonly statusLabelZh: string;
}

export const TASK_STATE_TO_VISUAL_MAPPING: Readonly<
  Record<AuthoritativeTaskState, TaskVisualMapping>
> = Object.freeze({
  queued: {
    taskState: "queued",
    characterAction: "idle",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "营火旁整备排队",
  },
  waiting_device: {
    taskState: "waiting_device",
    characterAction: "idle",
    sceneDimmed: true,
    realtimeAttackAllowed: false,
    statusLabelZh: "等待设备上线",
  },
  running: {
    taskState: "running",
    characterAction: "acting",
    sceneDimmed: false,
    realtimeAttackAllowed: true,
    statusLabelZh: "执行中",
  },
  waiting_input: {
    taskState: "waiting_input",
    characterAction: "waiting",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "等待你补充信息",
  },
  waiting_approval: {
    taskState: "waiting_approval",
    characterAction: "waiting",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "等待你审批",
  },
  reconciling: {
    taskState: "reconciling",
    characterAction: "waiting",
    sceneDimmed: true,
    realtimeAttackAllowed: false,
    statusLabelZh: "状态核对中",
  },
  outcome_unknown: {
    taskState: "outcome_unknown",
    characterAction: "blocked",
    sceneDimmed: true,
    realtimeAttackAllowed: false,
    statusLabelZh: "结果待核对",
  },
  stop_requested: {
    taskState: "stop_requested",
    characterAction: "waiting",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "已请求停止（等待执行方确认）",
  },
  stopped: {
    taskState: "stopped",
    characterAction: "idle",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "已确认停止",
  },
  failed: {
    taskState: "failed",
    characterAction: "blocked",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "任务未完成",
  },
  delivered: {
    taskState: "delivered",
    characterAction: "delivered",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "已交付（待审阅成果箱）",
  },
  accepted: {
    taskState: "accepted",
    characterAction: "victory",
    sceneDimmed: false,
    realtimeAttackAllowed: false,
    statusLabelZh: "已验收（胜利结算）",
  },
});

export interface CharacterProfile {
  readonly bot_id: string;
  readonly owner_principal_id: string;
  readonly resource_domain_id: string;
  readonly duty_version: number;
  readonly duty_summary: string;
  readonly recommended_class: CoreCharacterClass;
  readonly display_class: CoreCharacterClass;
  readonly display_name: string;
  readonly palette_id: string;
  readonly equipment: Readonly<Record<PaperDollSlot, string>>;
  readonly active_asset_version_id: string | null;
  readonly cosmetic_revision: number;
  readonly updated_at: string;
}

export interface CharacterAssetVersion {
  readonly asset_version_id: string;
  readonly bot_id: string;
  readonly resource_domain_id: string;
  readonly source: "preset_layered" | "ai_generated";
  readonly provider_id: string | null;
  readonly content_sha256: string;
  readonly sprite_size: SpriteSize;
  readonly placement: "avatar" | "card_portrait" | "camp_standee";
  readonly created_at: string;
}

export interface CharacterGenerationJob {
  readonly job_id: string;
  readonly bot_id: string;
  readonly resource_domain_id: string;
  readonly sanitized_duty_prompt: string;
  readonly base_cosmetic_revision: number;
  readonly provider_id: string;
  readonly estimated_fee_display: string;
  readonly user_authorized: boolean;
  readonly status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  readonly candidate_asset_version_id: string | null;
  readonly failure_reason: string | null;
}

export interface SummonSession {
  readonly summon_session_id: string;
  readonly idempotency_key: string;
  readonly owner_principal_id: string;
  readonly setup_session_id: string | null;
  readonly bot_id: string;
  readonly draft_profile: CharacterProfile;
  readonly connection_verified: boolean;
  readonly minimal_task_verified: boolean;
  readonly status:
    | "draft_created"
    | "awaiting_connection"
    | "ready_for_ceremony"
    | "enlisted";
  readonly ceremony_duration_ms: number;
  readonly skippable_from_frame_one: true;
}

export interface PresentationCheckpointSummary {
  readonly checkpoint_version: number;
  readonly passed_count: number;
  readonly total_count: number;
  readonly added_checkpoint_ids: readonly string[];
}

export interface PresentationEvent {
  readonly presentation_event_id: string;
  readonly source_business_event_id: string;
  readonly resource_domain_id: string;
  readonly task_id: string;
  readonly task_version: number;
  readonly bot_id: string;
  readonly authoritative_state: AuthoritativeTaskState;
  readonly action: CharacterAction;
  readonly generic_opaque_execution: boolean;
  readonly scene_dimmed: boolean;
  readonly checkpoint_summary: PresentationCheckpointSummary | null;
  readonly approved_artifact_ref: string | null;
  readonly last_confirmed_at: string;
}

export const REWARD_KINDS = Object.freeze([
  "root_task_xp",
  "milestone_campfire_badge",
  "milestone_squad_banner",
  "milestone_tent_palette",
] as const);

export type RewardKind = (typeof REWARD_KINDS)[number];

export interface RewardPolicy {
  readonly rule_version: string;
  readonly xp_per_accepted_root_task: number;
  readonly badge_threshold_roots: number;
  readonly banner_threshold_roots: number;
  readonly tent_palette_threshold_roots: number;
}

export const DEFAULT_P0_REWARD_POLICY: RewardPolicy = Object.freeze({
  rule_version: "p0.v1",
  xp_per_accepted_root_task: 10,
  badge_threshold_roots: 1,
  banner_threshold_roots: 5,
  tent_palette_threshold_roots: 20,
});

export interface RewardLedgerEntry {
  readonly entry_id: string;
  readonly entry_type: "grant" | "reversal";
  readonly claim_key: string;
  readonly reward_root_id: string;
  readonly recipient_bot_id: string;
  readonly reward_kind: RewardKind;
  readonly rule_version: string;
  readonly acceptance_id: string;
  readonly acceptance_version: number;
  readonly xp_delta: number;
  readonly correction_of_entry_id: string | null;
  readonly recorded_at: string;
}

/**
 * Frozen public API write-surface registry for v0.5 experience modules (G0-07):
 * Explicitly omits any client endpoint to mutate RewardLedger balances or
 * inject unverified PresentationEvents.
 */
export const EXPERIENCE_CLIENT_API_ENDPOINTS = Object.freeze([
  "POST /v1/characters/drafts",
  "PATCH /v1/characters/{botId}/cosmetics",
  "PATCH /v1/characters/{botId}/duty",
  "POST /v1/characters/{botId}/portrait-jobs",
  "POST /v1/characters/{botId}/assets/{assetVersionId}/activate",
  "POST /v1/summon-sessions",
  "GET /v1/tasks/{taskId}/battle-projection",
  "GET /v1/rewards/ledger",
  "POST /v1/camp/decorations/equip",
] as const);
