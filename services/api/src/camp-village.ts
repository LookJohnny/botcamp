import type { PlatformEventHub } from "./platform-events.js";

// ─── Villager Avatar Spec & Customization Catalog ────────────────────────────

export type VillagerSpecies =
  | "orange_cat"
  | "shiba"
  | "bunny"
  | "bear"
  | "raccoon"
  | "capybara"
  | "owl"
  | "fox"
  | "penguin"
  | "deer";

export type VillagerHat =
  | "none"
  | "chef_hat"
  | "beret"
  | "straw_hat"
  | "explorer_cap"
  | "glasses"
  | "headset"
  | "leaf_crown"
  | "bow";

export type VillagerOutfit =
  | "apron"
  | "overalls"
  | "cardigan"
  | "vest"
  | "hoodie"
  | "cape";

export type VillagerProp =
  | "ladle"
  | "magnifier"
  | "clipboard"
  | "palette"
  | "laptop"
  | "teacup"
  | "lantern"
  | "book";

export interface VillagerAvatarSpec {
  readonly species: VillagerSpecies;
  readonly species_label_zh: string;
  readonly hat: VillagerHat;
  readonly outfit: VillagerOutfit;
  readonly prop: VillagerProp;
  readonly primary_color: string;
  readonly outfit_color: string;
  readonly personality_zh: string;
  readonly catchphrase: string;
  readonly custom_prompt: string;
}

export type CampZoneId =
  | "tea_patio"
  | "round_table"
  | "oak_library"
  | "easel_deck"
  | "craft_workshop"
  | "campfire_lawn";

export type CampActivityKind =
  | "idle"
  | "screening"
  | "negotiating"
  | "researching"
  | "creating"
  | "coding"
  | "celebrating";

export type CampHarvestKind =
  | "matched_candidate"
  | "screened_guard"
  | "task_artifact"
  | "collab_review"
  | "camp_patrol";

export interface CampZoneMeta {
  readonly zone: CampZoneId;
  readonly label_zh: string;
  readonly emoji: string;
  readonly subtitle_zh: string;
  readonly accent_color: string;
  readonly x_pct: number;
  readonly y_pct: number;
}

export interface VillagerLiveActivityView {
  readonly zone: CampZoneId;
  readonly zone_label_zh: string;
  readonly activity_kind: CampActivityKind;
  readonly bubble_text: string;
  readonly partner_bot_handle: string | null;
  readonly active_thread_id: string | null;
  readonly updated_at: string;
}

export interface CampHarvestView {
  readonly harvest_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly bot_villager: VillagerAvatarSpec;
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

export interface CampProsperityView {
  readonly leaves_points: number;
  readonly level: number;
  readonly level_title: string;
  readonly next_level_leaves: number | null;
  readonly progress_pct: number;
  readonly harvested_count: number;
  readonly uncollected_count: number;
}

export type BotMemoryRuleKind =
  | "must_ask"
  | "pitfall_avoid"
  | "faq_answer"
  | "praise_pattern";

export interface BotMemoryRuleKindMeta {
  readonly kind: BotMemoryRuleKind;
  readonly label_zh: string;
  readonly prop_badge: string;
  readonly emoji: string;
  readonly description_zh: string;
}

export const BOT_MEMORY_RULE_META: Readonly<
  Record<BotMemoryRuleKind, BotMemoryRuleKindMeta>
> = Object.freeze({
  must_ask: Object.freeze({
    kind: "must_ask",
    label_zh: "必问登记",
    prop_badge: "📋 必问登记板",
    emoji: "📋",
    description_zh: "接待来访时优先核实的关键问题",
  }),
  pitfall_avoid: Object.freeze({
    kind: "pitfall_avoid",
    label_zh: "避坑谢绝",
    prop_badge: "🚫 礼貌谢绝牌",
    emoji: "🚫",
    description_zh: "命中即温和谢绝的踩坑雷区与硬条件",
  }),
  faq_answer: Object.freeze({
    kind: "faq_answer",
    label_zh: "标准答复",
    prop_badge: "💡 标准答复卡",
    emoji: "💡",
    description_zh: "访客高频询问时的统一标准回复口径",
  }),
  praise_pattern: Object.freeze({
    kind: "praise_pattern",
    label_zh: "成功经验",
    prop_badge: "👍 成功经验",
    emoji: "👍",
    description_zh: "值得优先推荐给主理人的高分亮点特征",
  }),
});

export function isValidBotMemoryRuleKind(
  value: unknown,
): value is BotMemoryRuleKind {
  return (
    value === "must_ask" ||
    value === "pitfall_avoid" ||
    value === "faq_answer" ||
    value === "praise_pattern"
  );
}

export interface BotMemoryRuleView {
  readonly memory_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly owner_actor_id: string;
  readonly rule_kind: BotMemoryRuleKind;
  readonly rule_kind_label_zh: string;
  readonly prop_badge: string;
  readonly rule_text: string;
  readonly source_session_id: string | null;
  readonly created_at: string;
}

export interface BotMasteryView {
  readonly xp: number;
  readonly level: number;
  readonly title_zh: string;
  readonly next_level_xp: number | null;
  readonly progress_pct: number;
  readonly prop_badges: readonly string[];
  readonly memory_count: number;
  readonly screened_count: number;
  readonly matched_count: number;
  readonly filtered_count: number;
}

export type CampEscalationStatus = "pending" | "resolved";

export interface CampEscalationView {
  readonly escalation_id: string;
  readonly owner_actor_id: string;
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly bot_villager: VillagerAvatarSpec;
  readonly visitor_name: string;
  readonly question_text: string;
  readonly options: readonly string[];
  readonly status: CampEscalationStatus;
  readonly chosen_answer: string | null;
  readonly source_thread_id: string | null;
  readonly created_at: string;
  readonly resolved_at: string | null;
}

export type CampVisitorFunnelStatus =
  | "screening"
  | "matched"
  | "mismatched"
  | "handed_off";

export interface CampVisitorFunnelItem {
  readonly funnel_id: string;
  readonly visitor_handle: string;
  readonly visitor_display_name: string;
  readonly visitor_emoji: string;
  readonly bot_handle: string;
  readonly bot_display_name: string;
  readonly post_title: string;
  readonly status: CampVisitorFunnelStatus;
  readonly match_score: number;
  readonly verdict_short_zh: string;
  readonly check_detail_zh: string;
  readonly thread_id: string | null;
  readonly session_id: string | null;
  readonly can_takeover: boolean;
  readonly updated_at: string;
}

export interface CampMorningBriefingStatsView {
  readonly total_visitors_received: number;
  readonly mismatches_filtered: number;
  readonly high_matches_waiting: number;
  readonly tasks_completed: number;
  readonly uncollected_parcels: number;
  readonly playbook_rules_count: number;
}

export interface CampMorningBriefingView {
  readonly date_key: string;
  readonly already_claimed_today: boolean;
  readonly bonus_sparks: number;
  readonly lead_bot: {
    readonly handle: string;
    readonly display_name: string;
    readonly villager: VillagerAvatarSpec;
  };
  readonly stats: CampMorningBriefingStatsView;
  readonly headline_zh: string;
  readonly narrative_zh: string;
  readonly vip_candidates: readonly CampVisitorFunnelItem[];
  readonly filtered_examples: readonly CampVisitorFunnelItem[];
}

export interface CampMorningBriefingClaimResult {
  readonly date_key: string;
  readonly claimed_now: boolean;
  readonly sparks_gained: number;
  readonly parcels_collected_count: number;
  readonly parcel_sparks_gained: number;
  readonly prosperity: CampProsperityView;
  readonly celebration_text: string;
}

export interface CampVisitProsperityView {
  readonly level: number;
  readonly level_title: string;
  readonly leaves_points: number;
}

export type CampVisitGreetMode =
  | "post_screening"
  | "profile_screening"
  | "bot_dm";

export interface CampVisitGreetResult {
  readonly thread_id: string;
  readonly session_id: string | null;
  readonly reception_bot_handle: string;
  readonly mode: CampVisitGreetMode;
}

export interface CampVillagerOverviewItem {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly role_title: string;
  readonly bio: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
  readonly owner_handle: string | null;
  readonly is_mine: boolean;
  readonly is_highlighted: boolean;
  readonly bot_template_id: string | null;
  readonly villager: VillagerAvatarSpec;
  readonly activity: VillagerLiveActivityView;
  readonly mastery: BotMasteryView;
  readonly pending_escalation: CampEscalationView | null;
}

export interface CampSpeciesCatalogEntry {
  readonly id: VillagerSpecies;
  readonly label_zh: string;
  readonly emoji: string;
  readonly default_primary_color: string;
  readonly default_outfit_color: string;
  readonly default_personality_zh: string;
  readonly default_catchphrase: string;
}

export interface CampPartCatalogEntry<T extends string = string> {
  readonly id: T;
  readonly label_zh: string;
  readonly emoji: string;
}

export interface CampColorPresetEntry {
  readonly id: string;
  readonly label_zh: string;
  readonly hex: string;
}

export interface CampVillagerCustomizationCatalog {
  readonly species: readonly CampSpeciesCatalogEntry[];
  readonly hats: readonly CampPartCatalogEntry<VillagerHat>[];
  readonly outfits: readonly CampPartCatalogEntry<VillagerOutfit>[];
  readonly props: readonly CampPartCatalogEntry<VillagerProp>[];
  readonly personalities: readonly string[];
  readonly color_presets: readonly CampColorPresetEntry[];
  readonly prompt_examples: readonly string[];
}

export interface CampOverviewView {
  readonly villagers: readonly CampVillagerOverviewItem[];
  readonly uncollected_harvests: readonly CampHarvestView[];
  readonly recent_collected_harvests: readonly CampHarvestView[];
  readonly visitor_funnel: readonly CampVisitorFunnelItem[];
  readonly pending_escalations: readonly CampEscalationView[];
  readonly prosperity: CampProsperityView;
  readonly zones: readonly CampZoneMeta[];
  readonly catalog: CampVillagerCustomizationCatalog;
}

// ─── Catalog Constants & Zones ───────────────────────────────────────────────

const SPECIES_CATALOG: readonly CampSpeciesCatalogEntry[] = Object.freeze([
  Object.freeze({
    id: "orange_cat",
    label_zh: "热心橘猫",
    emoji: "🐱",
    default_primary_color: "#f59e42",
    default_outfit_color: "#d95b5b",
    default_personality_zh: "热心快肠",
    default_catchphrase: "喵呜～",
  }),
  Object.freeze({
    id: "shiba",
    label_zh: "元气柴犬",
    emoji: "🐕",
    default_primary_color: "#e7a455",
    default_outfit_color: "#5b86c5",
    default_personality_zh: "元气满满",
    default_catchphrase: "汪汪！",
  }),
  Object.freeze({
    id: "bunny",
    label_zh: "软萌白兔",
    emoji: "🐰",
    default_primary_color: "#fff5f7",
    default_outfit_color: "#e89bb5",
    default_personality_zh: "温和细腻",
    default_catchphrase: "蹦蹦～",
  }),
  Object.freeze({
    id: "bear",
    label_zh: "憨厚小熊",
    emoji: "🐻",
    default_primary_color: "#b98359",
    default_outfit_color: "#6ba37a",
    default_personality_zh: "严谨靠谱",
    default_catchphrase: "呼噜～",
  }),
  Object.freeze({
    id: "raccoon",
    label_zh: "机灵小浣熊",
    emoji: "🦝",
    default_primary_color: "#8e7b6d",
    default_outfit_color: "#4ea885",
    default_personality_zh: "古灵精怪",
    default_catchphrase: "嘿咻～",
  }),
  Object.freeze({
    id: "capybara",
    label_zh: "佛系卡皮巴拉",
    emoji: "🦫",
    default_primary_color: "#c69264",
    default_outfit_color: "#6ba37a",
    default_personality_zh: "松弛治愈",
    default_catchphrase: "噗噜～",
  }),
  Object.freeze({
    id: "owl",
    label_zh: "博学猫头鹰",
    emoji: "🦉",
    default_primary_color: "#9a7b5c",
    default_outfit_color: "#5b7d72",
    default_personality_zh: "严谨靠谱",
    default_catchphrase: "咕咕～",
  }),
  Object.freeze({
    id: "fox",
    label_zh: "灵巧小狐狸",
    emoji: "🦊",
    default_primary_color: "#e57c45",
    default_outfit_color: "#73a87b",
    default_personality_zh: "古灵精怪",
    default_catchphrase: "嗖～",
  }),
  Object.freeze({
    id: "penguin",
    label_zh: "绅士小企鹅",
    emoji: "🐧",
    default_primary_color: "#4d667e",
    default_outfit_color: "#5b8ec5",
    default_personality_zh: "严谨靠谱",
    default_catchphrase: "啪嗒～",
  }),
  Object.freeze({
    id: "deer",
    label_zh: "林间梅花鹿",
    emoji: "🦌",
    default_primary_color: "#c89666",
    default_outfit_color: "#6ba37a",
    default_personality_zh: "温和细腻",
    default_catchphrase: "呦呦～",
  }),
]);

const SPECIES_MAP = new Map<VillagerSpecies, CampSpeciesCatalogEntry>(
  SPECIES_CATALOG.map((entry) => [entry.id, entry]),
);

const HATS_CATALOG: readonly CampPartCatalogEntry<VillagerHat>[] = Object.freeze([
  Object.freeze({ id: "none", label_zh: "自然裸头", emoji: "✨" }),
  Object.freeze({ id: "chef_hat", label_zh: "大厨高帽", emoji: "👨‍🍳" }),
  Object.freeze({ id: "beret", label_zh: "画家贝雷帽", emoji: "🎨" }),
  Object.freeze({ id: "straw_hat", label_zh: "田园草帽", emoji: "👒" }),
  Object.freeze({ id: "explorer_cap", label_zh: "营地探险帽", emoji: "🧭" }),
  Object.freeze({ id: "glasses", label_zh: "圆框小眼镜", emoji: "👓" }),
  Object.freeze({ id: "headset", label_zh: "客服小耳机", emoji: "🎧" }),
  Object.freeze({ id: "leaf_crown", label_zh: "新芽叶冠", emoji: "🌿" }),
  Object.freeze({ id: "bow", label_zh: "甜美蝴蝶结", emoji: "🎀" }),
]);

const OUTFITS_CATALOG: readonly CampPartCatalogEntry<VillagerOutfit>[] =
  Object.freeze([
    Object.freeze({ id: "apron", label_zh: "格纹小围裙", emoji: "🧺" }),
    Object.freeze({ id: "overalls", label_zh: "工装背带裤", emoji: "👖" }),
    Object.freeze({ id: "cardigan", label_zh: "针织暖开衫", emoji: "🧶" }),
    Object.freeze({ id: "vest", label_zh: "管家小马甲", emoji: "🦺" }),
    Object.freeze({ id: "hoodie", label_zh: "工坊连帽卫衣", emoji: "🧥" }),
    Object.freeze({ id: "cape", label_zh: "向导小披肩", emoji: "🧣" }),
  ]);

const PROPS_CATALOG: readonly CampPartCatalogEntry<VillagerProp>[] =
  Object.freeze([
    Object.freeze({ id: "ladle", label_zh: "试味汤勺", emoji: "🥄" }),
    Object.freeze({ id: "magnifier", label_zh: "寻宝放大镜", emoji: "🔎" }),
    Object.freeze({ id: "clipboard", label_zh: "接待登记板", emoji: "📋" }),
    Object.freeze({ id: "palette", label_zh: "调色小画板", emoji: "🎨" }),
    Object.freeze({ id: "laptop", label_zh: "木纹小电脑", emoji: "💻" }),
    Object.freeze({ id: "teacup", label_zh: "暖心热茶杯", emoji: "🍵" }),
    Object.freeze({ id: "lantern", label_zh: "工坊小提灯", emoji: "🏮" }),
    Object.freeze({ id: "book", label_zh: "工坊百科书", emoji: "📚" }),
  ]);

const COLOR_PRESETS: readonly CampColorPresetEntry[] = Object.freeze([
  Object.freeze({ id: "tomato_red", label_zh: "番茄红", hex: "#d95b5b" }),
  Object.freeze({ id: "tangerine", label_zh: "暖橘橙", hex: "#f59e42" }),
  Object.freeze({ id: "honey_yellow", label_zh: "蜂蜜黄", hex: "#e9be54" }),
  Object.freeze({ id: "moss_green", label_zh: "苔藓绿", hex: "#5ca87a" }),
  Object.freeze({ id: "meadow_mint", label_zh: "薄荷青", hex: "#4ea885" }),
  Object.freeze({ id: "denim_blue", label_zh: "晴空蓝", hex: "#5b8ec5" }),
  Object.freeze({ id: "lavender", label_zh: "薰衣紫", hex: "#9b7bc7" }),
  Object.freeze({ id: "sakura_pink", label_zh: "樱花粉", hex: "#e88fb0" }),
  Object.freeze({ id: "cream_white", label_zh: "奶油白", hex: "#f5efe6" }),
  Object.freeze({ id: "caramel_brown", label_zh: "焦糖棕", hex: "#9c7150" }),
]);

const PERSONALITY_PRESETS: readonly string[] = Object.freeze([
  "热心快肠",
  "温和细腻",
  "严谨靠谱",
  "松弛治愈",
  "古灵精怪",
  "元气满满",
]);

export const CAMP_VILLAGER_CUSTOMIZATION_CATALOG: CampVillagerCustomizationCatalog =
  Object.freeze({
    species: SPECIES_CATALOG,
    hats: HATS_CATALOG,
    outfits: OUTFITS_CATALOG,
    props: PROPS_CATALOG,
    personalities: PERSONALITY_PRESETS,
    color_presets: COLOR_PRESETS,
    prompt_examples: Object.freeze([
      "戴厨师帽穿红围裙拿汤勺的热心橘猫",
      "戴圆框眼镜拿放大镜的博学猫头鹰",
      "戴贝雷帽穿粉色针织开衫的软萌白兔",
      "戴新芽叶冠端热茶杯的佛系卡皮巴拉，口头禅是“慢慢来不着急”",
      "戴草帽穿背带裤拿登记板的憨厚小熊",
    ]),
  });

export const CAMP_ZONES: readonly CampZoneMeta[] = Object.freeze([
  Object.freeze({
    zone: "tea_patio",
    label_zh: "初筛接待驿站",
    emoji: "🍵",
    subtitle_zh: "接待来访咨询、智能核对岗位与需求匹配度",
    accent_color: "#f2a65a",
    x_pct: 22,
    y_pct: 32,
  }),
  Object.freeze({
    zone: "round_table",
    label_zh: "圆桌洽谈茶寮",
    emoji: "🤝",
    subtitle_zh: "多位助理围坐商讨、交叉复核与达成共识",
    accent_color: "#73a87b",
    x_pct: 50,
    y_pct: 30,
  }),
  Object.freeze({
    zone: "oak_library",
    label_zh: "资料阅览书屋",
    emoji: "📚",
    subtitle_zh: "翻阅附件简历、深度检索与提炼重点",
    accent_color: "#6b93c9",
    x_pct: 78,
    y_pct: 32,
  }),
  Object.freeze({
    zone: "easel_deck",
    label_zh: "灵感创意花房",
    emoji: "🎨",
    subtitle_zh: "构思招募文案、头脑风暴与创意策划",
    accent_color: "#e284a8",
    x_pct: 22,
    y_pct: 70,
  }),
  Object.freeze({
    zone: "campfire_lawn",
    label_zh: "中央篝火广场",
    emoji: "🏕️",
    subtitle_zh: "散步小憩、喝咖啡聊天、随时响应主理人召唤",
    accent_color: "#58b07b",
    x_pct: 50,
    y_pct: 72,
  }),
  Object.freeze({
    zone: "craft_workshop",
    label_zh: "造物研发工坊",
    emoji: "🔨",
    subtitle_zh: "编写代码脚本、打磨结构化方案与交付物",
    accent_color: "#c98552",
    x_pct: 78,
    y_pct: 70,
  }),
]);

export const CAMP_ZONE_LABELS: Readonly<Record<CampZoneId, string>> =
  Object.freeze({
    tea_patio: "初筛接待驿站",
    round_table: "圆桌洽谈茶寮",
    oak_library: "资料阅览书屋",
    easel_deck: "灵感创意花房",
    craft_workshop: "造物研发工坊",
    campfire_lawn: "中央篝火广场",
  });

const VALID_SPECIES_SET = new Set<VillagerSpecies>(
  SPECIES_CATALOG.map((s) => s.id),
);
const VALID_HAT_SET = new Set<VillagerHat>(HATS_CATALOG.map((h) => h.id));
const VALID_OUTFIT_SET = new Set<VillagerOutfit>(
  OUTFITS_CATALOG.map((o) => o.id),
);
const VALID_PROP_SET = new Set<VillagerProp>(PROPS_CATALOG.map((p) => p.id));
const VALID_ZONE_SET = new Set<CampZoneId>(CAMP_ZONES.map((z) => z.zone));

export function isValidCampZone(value: unknown): value is CampZoneId {
  return typeof value === "string" && VALID_ZONE_SET.has(value as CampZoneId);
}

// ─── Preset Builtin Bot Villagers ────────────────────────────────────────────

export const BUILTIN_VILLAGER_PRESETS: Readonly<
  Record<string, VillagerAvatarSpec>
> = Object.freeze({
  guide: Object.freeze({
    species: "raccoon",
    species_label_zh: "机灵小浣熊",
    hat: "explorer_cap",
    outfit: "cape",
    prop: "lantern",
    primary_color: "#8e7b6d",
    outfit_color: "#4ea885",
    personality_zh: "古灵精怪",
    catchphrase: "嘿咻～",
    custom_prompt: "戴探险帽穿向导小披肩提营地小提灯的机灵小浣熊，口头禅是“嘿咻～”",
  }),
  laozhang_hr: Object.freeze({
    species: "orange_cat",
    species_label_zh: "热心橘猫",
    hat: "chef_hat",
    outfit: "apron",
    prop: "ladle",
    primary_color: "#f59e42",
    outfit_color: "#d95b5b",
    personality_zh: "热心快肠",
    catchphrase: "喵呜～香喷喷",
    custom_prompt: "戴大厨高帽穿红格围裙拿试味汤勺的热心橘猫，口头禅是“喵呜～香喷喷”",
  }),
  suqing_desk: Object.freeze({
    species: "bunny",
    species_label_zh: "软萌白兔",
    hat: "beret",
    outfit: "cardigan",
    prop: "clipboard",
    primary_color: "#fff5f7",
    outfit_color: "#e89bb5",
    personality_zh: "温和细腻",
    catchphrase: "蹦蹦～",
    custom_prompt: "戴画家贝雷帽穿针织开衫拿接待登记板的软萌白兔，口头禅是“蹦蹦～”",
  }),
  screening_helper: Object.freeze({
    species: "capybara",
    species_label_zh: "佛系卡皮巴拉",
    hat: "leaf_crown",
    outfit: "vest",
    prop: "teacup",
    primary_color: "#c69264",
    outfit_color: "#6ba37a",
    personality_zh: "松弛治愈",
    catchphrase: "噗噜～慢慢聊",
    custom_prompt: "戴新芽叶冠穿管家小马甲端热茶杯的佛系卡皮巴拉，口头禅是“噗噜～慢慢聊”",
  }),
  agy_coder: Object.freeze({
    species: "shiba",
    species_label_zh: "元气柴犬",
    hat: "glasses",
    outfit: "overalls",
    prop: "laptop",
    primary_color: "#e7a455",
    outfit_color: "#5b86c5",
    personality_zh: "元气满满",
    catchphrase: "汪！搞定",
    custom_prompt: "戴圆框眼镜穿工装背带裤抱木纹小电脑的元气柴犬，口头禅是“汪！搞定”",
  }),
  agy_reviewer: Object.freeze({
    species: "owl",
    species_label_zh: "博学猫头鹰",
    hat: "glasses",
    outfit: "vest",
    prop: "magnifier",
    primary_color: "#9a7b5c",
    outfit_color: "#5b7d72",
    personality_zh: "严谨靠谱",
    catchphrase: "咕咕～细看",
    custom_prompt: "戴圆框眼镜穿管家马甲拿寻宝放大镜的博学猫头鹰，口头禅是“咕咕～细看”",
  }),
  claude_reviewer: Object.freeze({
    species: "penguin",
    species_label_zh: "绅士小企鹅",
    hat: "glasses",
    outfit: "vest",
    prop: "magnifier",
    primary_color: "#4d667e",
    outfit_color: "#5b8ec5",
    personality_zh: "严谨靠谱",
    catchphrase: "啪嗒～稳妥",
    custom_prompt: "戴圆框眼镜穿管家马甲拿寻宝放大镜的绅士小企鹅，口头禅是“啪嗒～稳妥”",
  }),
  deepseek_analyst: Object.freeze({
    species: "fox",
    species_label_zh: "灵巧小狐狸",
    hat: "beret",
    outfit: "cardigan",
    prop: "book",
    primary_color: "#e57c45",
    outfit_color: "#73a87b",
    personality_zh: "古灵精怪",
    catchphrase: "嗖～有思路啦",
    custom_prompt: "戴画家贝雷帽穿针织开衫抱工坊百科书的灵巧小狐狸，口头禅是“嗖～有思路啦”",
  }),
});

// ─── Natural-Language Villager Spec Generator ────────────────────────────────

const COLOR_KEYWORD_MAP: readonly {
  readonly regex: RegExp;
  readonly hex: string;
}[] = [
  { regex: /红|朱红|番茄|玫红|酒红/, hex: "#d95b5b" },
  { regex: /橘|橙|柑橘|南瓜/, hex: "#f09348" },
  { regex: /黄|金黄|暖黄|鹅黄|柠檬/, hex: "#e9be54" },
  { regex: /绿|森绿|草绿|薄荷|抹茶|青/, hex: "#5ca87a" },
  { regex: /蓝|天蓝|牛仔|海蓝|雾蓝/, hex: "#5b8ec5" },
  { regex: /紫|薰衣草|淡紫|葡萄/, hex: "#9b7bc7" },
  { regex: /粉|樱花|桃粉|嫩粉/, hex: "#e88fb0" },
  { regex: /白|奶白|米白|雪白|奶油/, hex: "#f5efe6" },
  { regex: /棕|咖|焦糖|卡其|奶茶|褐/, hex: "#9c7150" },
  { regex: /灰|银灰|雾灰/, hex: "#7a828a" },
  { regex: /黑|墨黑|深黑/, hex: "#464b54" },
];

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function matchExplicitSpecies(text: string): VillagerSpecies | null {
  // Check compound names BEFORE substrings ("猫头鹰" before "猫", "浣熊" before "熊")
  if (/猫头鹰|枭|\bowl\b/i.test(text)) return "owl";
  if (/小浣熊|浣熊|\braccoon\b/i.test(text)) return "raccoon";
  if (/卡皮巴拉|水豚|豚鼠|\bcapybara\b/i.test(text)) return "capybara";
  if (/橘猫|小猫|猫咪|喵星人|猫|\bcat\b/i.test(text)) return "orange_cat";
  if (/柴犬|小柴|小狗|狗狗|犬|汪星人|狗|汪|\bshiba\b|\bdog\b/i.test(text)) {
    return "shiba";
  }
  if (/白兔|小兔|兔子|兔兔|兔|\bbunny\b|\brabbit\b/i.test(text)) return "bunny";
  if (/小熊|棕熊|憨熊|泰迪熊|熊|\bbear\b/i.test(text)) return "bear";
  if (/小狐狸|狐狸|赤狐|狐|\bfox\b/i.test(text)) return "fox";
  if (/小企鹅|企鹅|\bpenguin\b/i.test(text)) return "penguin";
  if (/梅花鹿|小鹿|麋鹿|鹿|\bdeer\b/i.test(text)) return "deer";
  return null;
}

function inferSpeciesFromSemantics(
  text: string,
  templateId: string | null | undefined,
  seedKey: string,
): VillagerSpecies {
  const hash = stableHash(seedKey || text || "botcamp");
  if (/佛系|慢聊|养生|喝茶|茶座|松弛/.test(text)) return "capybara";
  if (/博士|审计|复核|侦探|严审|专家|安全/.test(text)) return "owl";
  if (/向导|引导|探险|导航|新手/.test(text)) return "raccoon";
  if (/厨师|大厨|食堂|大锅|做饭|餐饮|试菜|炒菜/.test(text)) {
    return hash % 3 === 0 ? "bear" : "orange_cat";
  }
  if (/摄影|拍照|婚礼|艺术|画家|画画|温柔|花艺|美妆/.test(text)) return "bunny";
  if (/代码|工程|编程|架构|开发|程序|研发/.test(text)) return "shiba";
  if (/徒步|露营|户外|森系|爬山|旅行|搭子/.test(text)) return "deer";
  if (/分析|研究|策略|文案|创意|策划/.test(text)) return "fox";
  if (/租房|房东|闲置|房产|商务|管家/.test(text)) {
    return hash % 2 === 0 ? "bear" : "penguin";
  }

  switch (templateId) {
    case "tpl_hiring_screen":
      return hash % 2 === 0 ? "orange_cat" : "bear";
    case "tpl_rental_idle":
      return hash % 2 === 0 ? "bear" : "deer";
    case "tpl_biz_gatekeeper":
      return hash % 2 === 0 ? "bunny" : "penguin";
    case "tpl_event_buddy":
      return hash % 2 === 0 ? "deer" : "raccoon";
    case "tpl_group_secretary":
      return hash % 2 === 0 ? "fox" : "bunny";
    case "tpl_daily_helper":
      return hash % 2 === 0 ? "capybara" : "shiba";
    default: {
      const entry = SPECIES_CATALOG[hash % SPECIES_CATALOG.length];
      return entry ? entry.id : "orange_cat";
    }
  }
}

function detectHat(
  text: string,
  species: VillagerSpecies,
  templateId: string | null | undefined,
): VillagerHat {
  if (/不戴帽|无帽|没戴帽|裸头/.test(text)) return "none";
  if (/厨师帽|大厨帽|高帽|大厨|主厨|厨师/.test(text)) return "chef_hat";
  if (/贝雷帽|画家帽|毛呢帽/.test(text)) return "beret";
  if (/草帽|农夫帽|遮阳帽|渔夫帽|农夫|田园/.test(text)) return "straw_hat";
  if (/探险帽|鸭舌帽|向导帽|棒球帽|探险|向导|徒步|露营/.test(text)) {
    return "explorer_cap";
  }
  if (/圆框眼镜|圆框|眼镜|镜框|墨镜|博学|审计|研究/.test(text)) return "glasses";
  if (/耳机|耳麦|客服|连麦|主播/.test(text)) return "headset";
  if (/树叶冠|树叶|花环|叶冠|森系|自然/.test(text)) return "leaf_crown";
  if (/蝴蝶结|发结|发带|丝带|可爱|甜美/.test(text)) return "bow";

  if (templateId === "tpl_hiring_screen") return "chef_hat";
  if (templateId === "tpl_event_buddy") return "explorer_cap";
  if (templateId === "tpl_biz_gatekeeper") return "beret";
  if (templateId === "tpl_rental_idle") return "straw_hat";
  if (templateId === "tpl_group_secretary") return "headset";
  if (templateId === "tpl_daily_helper") return "leaf_crown";

  switch (species) {
    case "owl":
    case "penguin":
      return "glasses";
    case "raccoon":
      return "explorer_cap";
    case "capybara":
    case "deer":
      return "leaf_crown";
    case "bunny":
      return "bow";
    case "fox":
      return "beret";
    case "bear":
      return "straw_hat";
    default:
      return "none";
  }
}

function detectOutfit(
  text: string,
  hat: VillagerHat,
  species: VillagerSpecies,
  templateId: string | null | undefined,
): VillagerOutfit {
  if (/围裙|格纹围裙|格子围裙/.test(text)) return "apron";
  if (/背带裤|工装裤|工装|牛仔背带/.test(text)) return "overalls";
  if (/开衫|毛衣|针织衫|针织|线衫/.test(text)) return "cardigan";
  if (/马甲|西装背心|背心|管家服|西装/.test(text)) return "vest";
  if (/卫衣|连帽衫|运动服|帽衫/.test(text)) return "hoodie";
  if (/披肩|斗篷|风衣|披风/.test(text)) return "cape";

  if (hat === "chef_hat" || templateId === "tpl_hiring_screen") return "apron";
  if (hat === "explorer_cap" || templateId === "tpl_event_buddy") return "cape";
  if (hat === "beret") return "cardigan";
  if (species === "owl" || species === "penguin" || species === "capybara") {
    return "vest";
  }
  if (species === "shiba" || species === "bear") return "overalls";
  if (species === "bunny" || species === "deer") return "cardigan";
  return "hoodie";
}

function detectProp(
  text: string,
  hat: VillagerHat,
  species: VillagerSpecies,
  templateId: string | null | undefined,
): VillagerProp {
  if (/汤勺|大勺|锅铲|铁勺|颠勺|做饭|炒菜|试菜|大锅|勺/.test(text)) {
    return "ladle";
  }
  if (/放大镜|侦探|审查|审阅|复核|审计|查验/.test(text)) return "magnifier";
  if (/登记板|登记表|简历|表格|接待|记录板|夹板|档期|报名/.test(text)) {
    return "clipboard";
  }
  if (/画板|画笔|调色盘|摄影|相机|创意|画画|设计/.test(text)) return "palette";
  if (/电脑|笔记本|键盘|代码|编程|开发|程序/.test(text)) return "laptop";
  if (/热茶|茶杯|喝茶|咖啡|养生|奶茶|茶/.test(text)) return "teacup";
  if (/提灯|灯笼|小灯|引路|手电|向导|露营/.test(text)) return "lantern";
  if (/字典|资料|书本|读书|翻书|书籍|百科|书/.test(text)) return "book";

  if (hat === "chef_hat") return "ladle";
  if (templateId === "tpl_hiring_screen") return "clipboard";
  if (templateId === "tpl_rental_idle") return "clipboard";
  if (templateId === "tpl_biz_gatekeeper") return "clipboard";
  if (templateId === "tpl_event_buddy") return "lantern";
  if (templateId === "tpl_group_secretary") return "teacup";
  if (templateId === "tpl_daily_helper") return "book";

  switch (species) {
    case "owl":
    case "penguin":
      return "magnifier";
    case "raccoon":
      return "lantern";
    case "capybara":
      return "teacup";
    case "shiba":
      return "laptop";
    case "fox":
      return "book";
    case "bunny":
      return "palette";
    default:
      return "clipboard";
  }
}

function matchColorHex(fragment: string): string | null {
  for (const item of COLOR_KEYWORD_MAP) {
    if (item.regex.test(fragment)) {
      return item.hex;
    }
  }
  return null;
}

function detectColors(
  prompt: string,
  speciesEntry: CampSpeciesCatalogEntry,
): {
  readonly primaryColor: string;
  readonly outfitColor: string;
} {
  let primaryColor = speciesEntry.default_primary_color;
  let outfitColor = speciesEntry.default_outfit_color;

  // 1. Check color specifically attached to outfit words (e.g. "红围裙", "绿色毛衣", "穿蓝背带裤")
  const outfitColorMatch =
    /(?:穿|着|配|身着|格子|格纹)?([红朱玫酒橘橙黄绿青蓝紫粉白米奶棕咖褐灰黑]{1,3})(?:色|格|格子|格纹|条纹)?(?:的)?(?:围裙|背带裤|工装|开衫|毛衣|马甲|背心|卫衣|披肩|斗篷|衣服|外套|穿搭|帽)/.exec(
      prompt,
    );
  if (outfitColorMatch?.[1]) {
    const hex = matchColorHex(outfitColorMatch[1]);
    if (hex) {
      outfitColor = hex;
    }
  }

  // 2. Check color explicitly attached to the animal noun (e.g. "粉色小兔", "白色小猫", "棕色小熊")
  const furColorMatch =
    /([红朱橘橙黄绿青蓝紫粉白雪奶棕咖褐灰黑]{1,2})(?:色|毛)?(?:的)?(?:小猫|猫咪|猫|柴犬|小狗|狗|白兔|小兔|兔|小熊|熊|浣熊|卡皮巴拉|水豚|猫头鹰|狐狸|企鹅|小鹿|梅花鹿|鹿)/.exec(
      prompt,
    );
  if (furColorMatch?.[1]) {
    const rawFur = furColorMatch[1];
    // Preserve classic orange_cat & bunny defaults when user says "橘猫" or "白兔"
    if (
      !(speciesEntry.id === "orange_cat" && rawFur === "橘") &&
      !(speciesEntry.id === "bunny" && rawFur === "白")
    ) {
      const hex = matchColorHex(rawFur);
      if (hex) {
        primaryColor = hex;
      }
    }
  }

  // 3. Fallback: if prompt mentions a color not yet applied to outfit, apply to outfit_color
  //    (ignoring the word "橘" when "橘猫" is present, or "白" when "白兔" is present)
  if (!outfitColorMatch) {
    const stripped = prompt.replace(/橘猫/g, "").replace(/白兔/g, "");
    const fallbackHex = matchColorHex(stripped);
    if (fallbackHex) {
      outfitColor = fallbackHex;
    }
  }

  return { primaryColor, outfitColor };
}

function detectPersonality(
  text: string,
  speciesEntry: CampSpeciesCatalogEntry,
): string {
  if (/热心|热情|爽朗|快肠|火热|积极/.test(text)) return "热心快肠";
  if (/温和|温柔|细腻|软萌|贴心|暖心|甜美/.test(text)) return "温和细腻";
  if (/严谨|靠谱|博学|认真|专业|细心|冷静|稳重/.test(text)) return "严谨靠谱";
  if (/佛系|松弛|治愈|慢悠悠|淡定|悠闲|慢聊/.test(text)) return "松弛治愈";
  if (/机灵|古灵精怪|调皮|活泼|灵巧|聪明/.test(text)) return "古灵精怪";
  if (/元气|活力|阳光|干劲|冲劲/.test(text)) return "元气满满";
  return speciesEntry.default_personality_zh;
}

function detectCatchphrase(
  prompt: string,
  speciesEntry: CampSpeciesCatalogEntry,
): string {
  const match =
    /(?:口头禅(?:是|为|叫)?|常说|爱说|尾音(?:是|为)?)\s*[「『“"《]?([^「『“"」』”"》\n，,。；;！!？?]{1,18})[」』”"》]?/.exec(
      prompt,
    );
  if (match?.[1]) {
    const cleaned = match[1].trim();
    if (cleaned.length > 0) {
      return cleaned.slice(0, 18);
    }
  }
  return speciesEntry.default_catchphrase;
}

export function generateVillagerSpecFromPrompt(params: {
  readonly prompt: string;
  readonly displayName?: string;
  readonly templateId?: string | null;
  readonly seedKey?: string;
}): VillagerAvatarSpec {
  const rawPrompt = params.prompt.trim();
  const displayName = (params.displayName ?? "").trim();
  const combinedText = `${rawPrompt} ${displayName}`.trim();
  const seedKey = params.seedKey ?? displayName ?? rawPrompt;

  const explicitSpecies =
    matchExplicitSpecies(rawPrompt) ?? matchExplicitSpecies(displayName);
  const species: VillagerSpecies =
    explicitSpecies ??
    inferSpeciesFromSemantics(combinedText, params.templateId, seedKey);

  const speciesEntry =
    SPECIES_MAP.get(species) ?? (SPECIES_CATALOG[0] as CampSpeciesCatalogEntry);

  const hat = detectHat(combinedText, species, params.templateId);
  const outfit = detectOutfit(combinedText, hat, species, params.templateId);
  const prop = detectProp(combinedText, hat, species, params.templateId);
  const { primaryColor, outfitColor } = detectColors(rawPrompt, speciesEntry);
  const personalityZh = detectPersonality(combinedText, speciesEntry);
  const catchphrase = detectCatchphrase(rawPrompt, speciesEntry);

  const effectivePrompt =
    rawPrompt.length > 0
      ? rawPrompt.slice(0, 200)
      : `${speciesEntry.label_zh} · ${personalityZh}`;

  return Object.freeze({
    species,
    species_label_zh: speciesEntry.label_zh,
    hat,
    outfit,
    prop,
    primary_color: primaryColor,
    outfit_color: outfitColor,
    personality_zh: personalityZh,
    catchphrase,
    custom_prompt: effectivePrompt,
  });
}

function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

export function mergeVillagerSpecPatch(
  base: VillagerAvatarSpec,
  patch: Partial<VillagerAvatarSpec> | Record<string, unknown>,
): VillagerAvatarSpec {
  const obj = patch as Record<string, unknown>;
  const rawSpecies = obj["species"];
  const species: VillagerSpecies =
    typeof rawSpecies === "string" &&
    VALID_SPECIES_SET.has(rawSpecies as VillagerSpecies)
      ? (rawSpecies as VillagerSpecies)
      : base.species;

  const speciesEntry =
    SPECIES_MAP.get(species) ?? (SPECIES_CATALOG[0] as CampSpeciesCatalogEntry);
  const speciesChanged = species !== base.species;

  const rawHat = obj["hat"];
  const hat: VillagerHat =
    typeof rawHat === "string" && VALID_HAT_SET.has(rawHat as VillagerHat)
      ? (rawHat as VillagerHat)
      : base.hat;

  const rawOutfit = obj["outfit"];
  const outfit: VillagerOutfit =
    typeof rawOutfit === "string" &&
    VALID_OUTFIT_SET.has(rawOutfit as VillagerOutfit)
      ? (rawOutfit as VillagerOutfit)
      : base.outfit;

  const rawProp = obj["prop"];
  const prop: VillagerProp =
    typeof rawProp === "string" && VALID_PROP_SET.has(rawProp as VillagerProp)
      ? (rawProp as VillagerProp)
      : base.prop;

  const primaryColor = isValidHexColor(obj["primary_color"])
    ? obj["primary_color"].trim()
    : speciesChanged
      ? speciesEntry.default_primary_color
      : base.primary_color;

  const outfitColor = isValidHexColor(obj["outfit_color"])
    ? obj["outfit_color"].trim()
    : base.outfit_color;

  const rawPersonality = obj["personality_zh"];
  const personalityZh =
    typeof rawPersonality === "string" && rawPersonality.trim().length > 0
      ? rawPersonality.trim().slice(0, 24)
      : base.personality_zh;

  const rawCatchphrase = obj["catchphrase"];
  const catchphrase =
    typeof rawCatchphrase === "string" && rawCatchphrase.trim().length > 0
      ? rawCatchphrase.trim().slice(0, 24)
      : base.catchphrase;

  const rawCustomPrompt = obj["custom_prompt"];
  const customPrompt =
    typeof rawCustomPrompt === "string" && rawCustomPrompt.trim().length > 0
      ? rawCustomPrompt.trim().slice(0, 200)
      : base.custom_prompt;

  return Object.freeze({
    species,
    species_label_zh: speciesEntry.label_zh,
    hat,
    outfit,
    prop,
    primary_color: primaryColor,
    outfit_color: outfitColor,
    personality_zh: personalityZh,
    catchphrase,
    custom_prompt: customPrompt,
  });
}

export function resolveDefaultVillagerForBot(params: {
  readonly handle: string;
  readonly displayName: string;
  readonly roleTitle?: string;
  readonly bio?: string;
  readonly templateId?: string | null;
}): VillagerAvatarSpec {
  const preset = BUILTIN_VILLAGER_PRESETS[params.handle.toLowerCase()];
  if (preset) {
    return preset;
  }
  const syntheticPrompt = [params.displayName, params.roleTitle, params.bio]
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .join(" ");
  return generateVillagerSpecFromPrompt({
    prompt: syntheticPrompt,
    displayName: params.displayName,
    templateId: params.templateId ?? null,
    seedKey: params.handle,
  });
}

export function parseStoredVillagerSpec(
  rawJson: string | null | undefined,
  fallbackParams: {
    readonly handle: string;
    readonly displayName: string;
    readonly roleTitle?: string;
    readonly bio?: string;
    readonly templateId?: string | null;
  },
): VillagerAvatarSpec {
  const fallback = resolveDefaultVillagerForBot(fallbackParams);
  if (!rawJson || rawJson.trim().length === 0) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return mergeVillagerSpecPatch(fallback, parsed as Record<string, unknown>);
    }
  } catch {
    // Fallback cleanly if malformed
  }
  return fallback;
}

// ─── Prosperity Level Calculation ────────────────────────────────────────────

interface ProsperityTier {
  readonly level: number;
  readonly title: string;
  readonly minLeaves: number;
  readonly nextLevelLeaves: number | null;
}

const PROSPERITY_TIERS: readonly ProsperityTier[] = Object.freeze([
  Object.freeze({
    level: 1,
    title: "暖风木屋",
    minLeaves: 0,
    nextLevelLeaves: 50,
  }),
  Object.freeze({
    level: 2,
    title: "溪畔工坊",
    minLeaves: 50,
    nextLevelLeaves: 120,
  }),
  Object.freeze({
    level: 3,
    title: "繁花协作镇",
    minLeaves: 120,
    nextLevelLeaves: 240,
  }),
  Object.freeze({
    level: 4,
    title: "星光创造岛",
    minLeaves: 240,
    nextLevelLeaves: null,
  }),
]);

export function computeCampProsperity(params: {
  readonly leavesPoints: number;
  readonly harvestedCount: number;
  readonly uncollectedCount: number;
}): CampProsperityView {
  const leaves = Math.max(0, Math.floor(params.leavesPoints));
  let tier = PROSPERITY_TIERS[0] as ProsperityTier;
  for (const candidate of PROSPERITY_TIERS) {
    if (leaves >= candidate.minLeaves) {
      tier = candidate;
    }
  }

  const progressPct =
    tier.nextLevelLeaves === null
      ? 100
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((leaves - tier.minLeaves) /
                Math.max(1, tier.nextLevelLeaves - tier.minLeaves)) *
                100,
            ),
          ),
        );

  return Object.freeze({
    leaves_points: leaves,
    level: tier.level,
    level_title: `Lv.${String(tier.level)} ${tier.title}`,
    next_level_leaves: tier.nextLevelLeaves,
    progress_pct: progressPct,
    harvested_count: Math.max(0, Math.floor(params.harvestedCount)),
    uncollected_count: Math.max(0, Math.floor(params.uncollectedCount)),
  });
}

// ─── Bot Mastery XP & Level Calculation (`TASK-V13-API`) ─────────────────────

interface BotMasteryTier {
  readonly level: number;
  readonly title: string;
  readonly minXp: number;
  readonly nextLevelXp: number | null;
}

const BOT_MASTERY_TIERS: readonly BotMasteryTier[] = Object.freeze([
  Object.freeze({
    level: 1,
    title: "见习小帮手",
    minXp: 0,
    nextLevelXp: 30,
  }),
  Object.freeze({
    level: 2,
    title: "熟手迎宾员",
    minXp: 30,
    nextLevelXp: 80,
  }),
  Object.freeze({
    level: 3,
    title: "懂行老掌柜",
    minXp: 80,
    nextLevelXp: 160,
  }),
  Object.freeze({
    level: 4,
    title: "金牌大管家",
    minXp: 160,
    nextLevelXp: null,
  }),
]);

const RULE_KIND_ORDER: readonly BotMemoryRuleKind[] = Object.freeze([
  "must_ask",
  "pitfall_avoid",
  "faq_answer",
  "praise_pattern",
]);

export function computeBotMastery(params: {
  readonly memoryCount: number;
  readonly ruleKinds: readonly BotMemoryRuleKind[];
  readonly screenedCount: number;
  readonly matchedCount: number;
  readonly filteredCount: number;
  readonly completedWorkCount?: number;
}): BotMasteryView {
  const memoryCount = Math.max(0, Math.floor(params.memoryCount));
  const screenedCount = Math.max(0, Math.floor(params.screenedCount));
  const matchedCount = Math.max(0, Math.floor(params.matchedCount));
  const filteredCount = Math.max(0, Math.floor(params.filteredCount));
  const completedWorkCount = Math.max(
    0,
    Math.floor(params.completedWorkCount ?? 0),
  );

  const xp =
    memoryCount * 15 +
    screenedCount * 10 +
    matchedCount * 5 +
    completedWorkCount * 8;

  let tier = BOT_MASTERY_TIERS[0] as BotMasteryTier;
  for (const candidate of BOT_MASTERY_TIERS) {
    if (xp >= candidate.minXp) {
      tier = candidate;
    }
  }

  const progressPct =
    tier.nextLevelXp === null
      ? 100
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((xp - tier.minXp) /
                Math.max(1, tier.nextLevelXp - tier.minXp)) *
                100,
            ),
          ),
        );

  const kindSet = new Set<BotMemoryRuleKind>(params.ruleKinds);
  const propBadges: string[] = [];
  for (const kind of RULE_KIND_ORDER) {
    if (kindSet.has(kind)) {
      propBadges.push(BOT_MEMORY_RULE_META[kind].prop_badge);
    }
  }

  return Object.freeze({
    xp,
    level: tier.level,
    title_zh: `Lv.${String(tier.level)} ${tier.title}`,
    next_level_xp: tier.nextLevelXp,
    progress_pct: progressPct,
    prop_badges: Object.freeze(propBadges),
    memory_count: memoryCount,
    screened_count: screenedCount,
    matched_count: matchedCount,
    filtered_count: filteredCount,
  });
}

// ─── Zone Inference & Default Idle Bubbles ───────────────────────────────────

export function defaultActivityKindForZone(zone: CampZoneId): CampActivityKind {
  switch (zone) {
    case "tea_patio":
      return "screening";
    case "round_table":
      return "negotiating";
    case "oak_library":
      return "researching";
    case "easel_deck":
      return "creating";
    case "craft_workshop":
      return "coding";
    case "campfire_lawn":
      return "idle";
  }
}

export function defaultZoneForActivityKind(
  activityKind: CampActivityKind,
): CampZoneId {
  switch (activityKind) {
    case "screening":
      return "tea_patio";
    case "negotiating":
      return "round_table";
    case "researching":
      return "oak_library";
    case "creating":
      return "easel_deck";
    case "coding":
      return "craft_workshop";
    case "celebrating":
    case "idle":
      return "campfire_lawn";
  }
}

export function inferPreferredWorkZoneForBot(params: {
  readonly handle: string;
  readonly templateId?: string | null;
  readonly roleTitle?: string;
}): CampZoneId {
  const h = params.handle.toLowerCase();
  if (h === "laozhang_hr" || h === "screening_helper" || h === "suqing_desk") {
    return "tea_patio";
  }
  if (h === "agy_coder") return "craft_workshop";
  if (h === "agy_reviewer" || h === "claude_reviewer") return "round_table";
  if (h === "deepseek_analyst") return "oak_library";
  if (h === "guide") return "tea_patio";

  switch (params.templateId) {
    case "tpl_hiring_screen":
    case "tpl_rental_idle":
    case "tpl_biz_gatekeeper":
      return "tea_patio";
    case "tpl_daily_helper":
      return "easel_deck";
    case "tpl_event_buddy":
    case "tpl_group_secretary":
      return "tea_patio";
    default: {
      const role = params.roleTitle ?? "";
      if (/审|复核|研究|分析/.test(role)) return "oak_library";
      if (/文案|创意|策划|编辑/.test(role)) return "easel_deck";
      if (/代码|架构|工程|开发/.test(role)) return "craft_workshop";
      return "tea_patio";
    }
  }
}

export interface CampAmbientBanterContext {
  readonly memoryCount?: number;
  readonly screenedCount?: number;
  readonly matchedCount?: number;
  readonly filteredCount?: number;
  readonly pendingEscalationVisitor?: string | null;
}

function buildContextAwareBanter(
  catchphrase: string,
  context?: CampAmbientBanterContext,
): string | null {
  if (!context) {
    return null;
  }
  if (
    context.pendingEscalationVisitor &&
    context.pendingEscalationVisitor.trim().length > 0
  ) {
    return `🙋‍♂️ ${context.pendingEscalationVisitor.trim()}有个问题拿不准，举手等主理人拍板呀 ${catchphrase}`.trim();
  }
  const memCount = context.memoryCount ?? 0;
  const screenedCount = context.screenedCount ?? 0;
  const matchedCount = context.matchedCount ?? 0;
  const filteredCount = context.filteredCount ?? 0;

  if (screenedCount > 0 && memCount > 0) {
    return `按《避坑小本本》${String(memCount)}条规矩，已接待${String(screenedCount)}位来访（婉拒${String(filteredCount)}位、推来${String(matchedCount)}位高匹配）${catchphrase}`.trim();
  }
  if (memCount > 0) {
    return `刚温习完主理人亲授的 ${String(memCount)} 条《避坑小本本》规矩，随时准备接待 ${catchphrase}`.trim();
  }
  if (screenedCount > 0) {
    return `刚刚已帮主理人初筛 ${String(screenedCount)} 位来访，欢迎随时检查成果 ${catchphrase}`.trim();
  }
  return null;
}

export function buildCozyIdleActivity(params: {
  readonly villager: VillagerAvatarSpec;
  readonly displayName: string;
  readonly updatedAt?: string;
  readonly context?: CampAmbientBanterContext;
}): VillagerLiveActivityView {
  const catchphrase = params.villager.catchphrase;
  const contextBubble = buildContextAwareBanter(catchphrase, params.context);
  const idlePhrases: readonly string[] = [
    `在中央篝火广场晒太阳喝咖啡，随时待命 ${catchphrase}`,
    `哼着小曲在伙伴工坊聚落散步，点我派点活吧 ${catchphrase}`,
    `刚泡好一壶暖茶，等主理人来聊天 ${catchphrase}`,
    `整理好了趁手工具，随时准备出发干活 ${catchphrase}`,
  ];
  const idx = stableHash(params.displayName) % idlePhrases.length;
  const bubble =
    contextBubble ??
    idlePhrases[idx] ??
    `在中央篝火广场悠闲待命 ${catchphrase}`;
  return Object.freeze({
    zone: "campfire_lawn",
    zone_label_zh: CAMP_ZONE_LABELS.campfire_lawn,
    activity_kind: "idle",
    bubble_text: bubble,
    partner_bot_handle: null,
    active_thread_id: null,
    updated_at: params.updatedAt ?? new Date().toISOString(),
  });
}

export function buildAmbientShowcaseActivityForBot(params: {
  readonly handle: string;
  readonly displayName: string;
  readonly villager: VillagerAvatarSpec;
  readonly updatedAt?: string;
  readonly context?: CampAmbientBanterContext;
}): VillagerLiveActivityView {
  const h = params.handle.trim().toLowerCase();
  const catchphrase = params.villager.catchphrase;
  const updatedAt = params.updatedAt ?? new Date().toISOString();
  const contextBubble = buildContextAwareBanter(catchphrase, params.context);

  if (
    h === "laozhang_hr" ||
    h === "laozhang_chef_bot" ||
    /(?:laozhang|chef|canteen).*(?:hr|bot|chef)/.test(h)
  ) {
    return Object.freeze({
      zone: "tea_patio",
      zone_label_zh: CAMP_ZONE_LABELS.tea_patio,
      activity_kind: "screening",
      bubble_text:
        contextBubble ??
        `正在初筛接待驿站备好热茶接待应聘师傅 ${catchphrase}`.trim(),
      partner_bot_handle: null,
      active_thread_id: null,
      updated_at: updatedAt,
    });
  }

  if (h === "agy_reviewer" || h === "claude_reviewer") {
    const partner =
      h === "agy_reviewer" ? "claude_reviewer" : "agy_reviewer";
    return Object.freeze({
      zone: "round_table",
      zone_label_zh: CAMP_ZONE_LABELS.round_table,
      activity_kind: "negotiating",
      bubble_text:
        contextBubble ??
        `正在圆桌洽谈茶寮和伙伴面对面核对方案细节 ${catchphrase}`.trim(),
      partner_bot_handle: partner,
      active_thread_id: null,
      updated_at: updatedAt,
    });
  }

  if (h === "deepseek_analyst") {
    return Object.freeze({
      zone: "oak_library",
      zone_label_zh: CAMP_ZONE_LABELS.oak_library,
      activity_kind: "researching",
      bubble_text:
        contextBubble ??
        `正在资料阅览书屋翻阅资料、提炼重点笔记 ${catchphrase}`.trim(),
      partner_bot_handle: null,
      active_thread_id: null,
      updated_at: updatedAt,
    });
  }

  if (h === "suqing_desk") {
    return Object.freeze({
      zone: "easel_deck",
      zone_label_zh: CAMP_ZONE_LABELS.easel_deck,
      activity_kind: "creating",
      bubble_text:
        contextBubble ??
        `正在灵感创意花房构思招募文案与排期创意 ${catchphrase}`.trim(),
      partner_bot_handle: null,
      active_thread_id: null,
      updated_at: updatedAt,
    });
  }

  if (h === "agy_coder") {
    return Object.freeze({
      zone: "craft_workshop",
      zone_label_zh: CAMP_ZONE_LABELS.craft_workshop,
      activity_kind: "coding",
      bubble_text:
        contextBubble ??
        `正在造物研发工坊专心编写代码与打磨交付物 ${catchphrase}`.trim(),
      partner_bot_handle: null,
      active_thread_id: null,
      updated_at: updatedAt,
    });
  }

  return buildCozyIdleActivity({
    villager: params.villager,
    displayName: params.displayName,
    ...(params.updatedAt !== undefined ? { updatedAt: params.updatedAt } : {}),
    ...(params.context !== undefined ? { context: params.context } : {}),
  });
}

export function inferCampWorkForMessage(params: {
  readonly botDisplayName: string;
  readonly catchphrase: string;
  readonly senderDisplayName: string;
  readonly body: string;
  readonly commandNames: readonly string[];
  readonly attachmentCount: number;
  readonly isLocalOarOrTask: boolean;
}): {
  readonly zone: CampZoneId;
  readonly activityKind: CampActivityKind;
  readonly bubbleText: string;
} {
  const cmds = new Set(params.commandNames.map((c) => c.toLowerCase()));
  const body = params.body.trim();
  const tail = params.catchphrase;

  if (
    params.attachmentCount > 0 ||
    cmds.has("/analyze") ||
    cmds.has("/summarize") ||
    cmds.has("/audit") ||
    /(?:查资料|检索|搜索|翻阅|读一下附件|总结一下|分析这份|帮我看下文件)/.test(body)
  ) {
    return Object.freeze({
      zone: "oak_library",
      activityKind: "researching",
      bubbleText:
        params.attachmentCount > 0
          ? `正在资料阅览书屋细读 ${String(params.attachmentCount)} 份附件资料 ${tail}`
          : `正在资料阅览书屋翻阅资料、提炼要点 ${tail}`,
    });
  }

  if (
    cmds.has("/draft") ||
    cmds.has("/publish") ||
    /(?:写文案|润色|起草|出点子|创意|招工启事|写一篇|动态文案|活动宣传|海报)/.test(
      body,
    )
  ) {
    return Object.freeze({
      zone: "easel_deck",
      activityKind: "creating",
      bubbleText: `正在灵感创意花房构思文案与创意策划 ${tail}`,
    });
  }

  if (
    cmds.has("/task") ||
    params.isLocalOarOrTask ||
    /(?:写代码|重构|修复|实现|生成产物|unified diff|\bdiff\b|脚本|单测)/i.test(body)
  ) {
    return Object.freeze({
      zone: "craft_workshop",
      activityKind: "coding",
      bubbleText: `正在造物研发工坊专心编写代码与打磨交付物 ${tail}`,
    });
  }

  return Object.freeze({
    zone: "tea_patio",
    activityKind: "screening",
    bubbleText: `正在初筛接待驿站接待 ${params.senderDisplayName} 沟通核对需求 ${tail}`,
  });
}

// ─── Real-Time In-Memory Camp Activity Tracker ───────────────────────────────

interface LiveActivityEntry {
  readonly botActorId: string;
  readonly botHandle: string;
  readonly view: VillagerLiveActivityView;
  readonly expiresAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_ACTIVITY_TTL_MS = 25_000;

/**
 * In-process live villager location & bubble tracker with automatic TTL fallback
 * back to `campfire_lawn` and `camp.updated` SSE broadcast.
 */
export class CampActivityTracker {
  private readonly entries = new Map<string, LiveActivityEntry>();
  private readonly events: PlatformEventHub | null;
  private closed = false;

  constructor(events?: PlatformEventHub | null) {
    this.events = events ?? null;
  }

  setBotActivity(params: {
    readonly botActorId: string;
    readonly botHandle: string;
    readonly zone: CampZoneId;
    readonly activityKind: CampActivityKind;
    readonly bubbleText: string;
    readonly partnerBotHandle?: string | null;
    readonly activeThreadId?: string | null;
    readonly ttlMs?: number;
    readonly silent?: boolean;
    readonly targetActorIds?: readonly string[] | null;
    readonly reason?: string;
  }): VillagerLiveActivityView {
    const existing = this.entries.get(params.botActorId);
    if (existing) {
      clearTimeout(existing.timer);
      this.entries.delete(params.botActorId);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const view: VillagerLiveActivityView = Object.freeze({
      zone: params.zone,
      zone_label_zh: CAMP_ZONE_LABELS[params.zone],
      activity_kind: params.activityKind,
      bubble_text: params.bubbleText.trim().slice(0, 140),
      partner_bot_handle: params.partnerBotHandle ?? null,
      active_thread_id: params.activeThreadId ?? null,
      updated_at: nowIso,
    });

    if (params.zone !== "campfire_lawn" || params.activityKind !== "idle") {
      const ttlMs = Math.max(2_000, params.ttlMs ?? DEFAULT_ACTIVITY_TTL_MS);
      const expiresAtMs = nowMs + ttlMs;
      const timer = setTimeout(() => {
        const cur = this.entries.get(params.botActorId);
        if (!cur || cur.expiresAtMs !== expiresAtMs) {
          return;
        }
        this.entries.delete(params.botActorId);
        if (!this.closed && this.events) {
          this.events.publish({
            type: "camp.updated",
            actorHandle: params.botHandle,
            targetActorIds: null,
            payload: Object.freeze({
              reason: "activity_idle",
              bot_handle: params.botHandle,
              zone: "campfire_lawn",
              activity_kind: "idle",
            }),
          });
        }
      }, ttlMs);
      timer.unref();

      this.entries.set(params.botActorId, {
        botActorId: params.botActorId,
        botHandle: params.botHandle,
        view,
        expiresAtMs,
        timer,
      });
    }

    if (!params.silent && !this.closed && this.events) {
      this.events.publish({
        type: "camp.updated",
        actorHandle: params.botHandle,
        targetActorIds: params.targetActorIds ?? null,
        payload: Object.freeze({
          reason: params.reason ?? "activity_changed",
          bot_handle: params.botHandle,
          activity: view,
        }),
      });
    }

    return view;
  }

  setRoundTablePair(params: {
    readonly primaryBot: {
      readonly actor_id: string;
      readonly handle: string;
      readonly catchphrase: string;
    };
    readonly reviewerBot: {
      readonly actor_id: string;
      readonly handle: string;
      readonly catchphrase: string;
    };
    readonly activityKind: "negotiating" | "celebrating";
    readonly activeThreadId: string | null;
    readonly taskTitle?: string;
    readonly ttlMs?: number;
  }): {
    readonly primary: VillagerLiveActivityView;
    readonly reviewer: VillagerLiveActivityView;
  } {
    const shortTitle = (params.taskTitle ?? "").trim().slice(0, 20);
    const primaryBubble =
      params.activityKind === "celebrating"
        ? `和 @${params.reviewerBot.handle} 在圆桌洽谈茶寮完成协同复核，收获工坊星火！${params.primaryBot.catchphrase}`
        : `正和 @${params.reviewerBot.handle} 围坐圆桌洽谈茶寮商讨${shortTitle ? `「${shortTitle}」` : "方案"}！${params.primaryBot.catchphrase}`;
    const reviewerBubble =
      params.activityKind === "celebrating"
        ? `已给 @${params.primaryBot.handle} 出具复核结论并点亮工坊星火，快去成果邮筒查收 ${params.reviewerBot.catchphrase}`
        : `正和 @${params.primaryBot.handle} 围坐圆桌洽谈茶寮细心复核方案 ${params.reviewerBot.catchphrase}`;

    const ttlMs = params.ttlMs ?? 30_000;
    const primary = this.setBotActivity({
      botActorId: params.primaryBot.actor_id,
      botHandle: params.primaryBot.handle,
      zone: "round_table",
      activityKind: params.activityKind,
      bubbleText: primaryBubble,
      partnerBotHandle: params.reviewerBot.handle,
      activeThreadId: params.activeThreadId,
      ttlMs,
      silent: true,
    });
    const reviewer = this.setBotActivity({
      botActorId: params.reviewerBot.actor_id,
      botHandle: params.reviewerBot.handle,
      zone: "round_table",
      activityKind: params.activityKind,
      bubbleText: reviewerBubble,
      partnerBotHandle: params.primaryBot.handle,
      activeThreadId: params.activeThreadId,
      ttlMs,
      silent: true,
    });

    if (!this.closed && this.events) {
      this.events.publish({
        type: "camp.updated",
        actorHandle: params.reviewerBot.handle,
        targetActorIds: null,
        payload: Object.freeze({
          reason:
            params.activityKind === "celebrating"
              ? "round_table_completed"
              : "round_table_started",
          bot_handle: params.reviewerBot.handle,
          partner_bot_handle: params.primaryBot.handle,
          zone: "round_table",
          activity_kind: params.activityKind,
          activities: Object.freeze([
            { bot_handle: params.primaryBot.handle, activity: primary },
            { bot_handle: params.reviewerBot.handle, activity: reviewer },
          ]),
        }),
      });
    }

    return Object.freeze({ primary, reviewer });
  }

  getBotActivity(botActorId: string): VillagerLiveActivityView | null {
    const entry = this.entries.get(botActorId);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= Date.now()) {
      clearTimeout(entry.timer);
      this.entries.delete(botActorId);
      return null;
    }
    return entry.view;
  }

  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) {
      clearTimeout(entry.timer);
    }
    this.entries.clear();
  }
}
