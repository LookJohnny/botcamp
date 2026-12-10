/**
 * v5.0 Generative UI for CLI-discovered intents.
 *
 * Pure, DOM-free helpers that turn a `CliDiscoveredIntentView` into the data a
 * 4-layer TaskPost card needs: attribution row, editorial headline + status
 * pill, a per-intent *visual archetype* preview (each with its own canvas and
 * interaction), and a humanised private relevance strip.
 */
import {
  formatCliCadenceSummaryZh,
  formatCliFamilyLabel,
  isValidCliRunTimeLocal,
} from "./cli-memory-helpers.js";
import type {
  CliDiscoveredIntentView,
  CliIntentStatus,
  CliMemoryCadenceKind,
} from "./types.js";

// ─── Archetypes ─────────────────────────────────────────────────────────────

export type IntentVisualArchetype =
  | "conversation_sketch"
  | "schedule_dial"
  | "milestone_board"
  | "site_health"
  | "strategy_compare";

export const INTENT_VISUAL_ARCHETYPES: readonly IntentVisualArchetype[] = [
  "conversation_sketch",
  "schedule_dial",
  "milestone_board",
  "site_health",
  "strategy_compare",
];

export interface IntentArchetypeMeta {
  readonly archetype: IntentVisualArchetype;
  /** Eyebrow shown top-left in the canvas figcaption, e.g. `到点提醒`. */
  readonly eyebrowZh: string;
  /** Second half of the figcaption, e.g. `几点你说了算`. */
  readonly captionZh: string;
  /** Default soft-pill capability tag for the attribution row. */
  readonly agentRoleZh: string;
  readonly ariaLabelZh: string;
}

export const INTENT_ARCHETYPE_META: Readonly<
  Record<IntentVisualArchetype, IntentArchetypeMeta>
> = {
  conversation_sketch: {
    archetype: "conversation_sketch",
    eyebrowZh: "聊聊想法",
    captionZh: "顺手往下推",
    agentRoleZh: "理思路帮手",
    ariaLabelZh: "聊聊想法并顺手往下推的对话卡片",
  },
  schedule_dial: {
    archetype: "schedule_dial",
    eyebrowZh: "到点提醒",
    captionZh: "几点你说了算",
    agentRoleZh: "早报小帮手",
    ariaLabelZh: "挑选提醒时间与频率的定时面板",
  },
  milestone_board: {
    archetype: "milestone_board",
    eyebrowZh: "手头进度",
    captionZh: "下一步做啥",
    agentRoleZh: "写代码帮手",
    ariaLabelZh: "三步手头进度与下一步安排",
  },
  site_health: {
    archetype: "site_health",
    eyebrowZh: "日常盯梢",
    captionZh: "状态一览",
    agentRoleZh: "盯网站帮手",
    ariaLabelZh: "网站与工作区日常盯梢状态一览",
  },
  strategy_compare: {
    archetype: "strategy_compare",
    eyebrowZh: "两种思路",
    captionZh: "帮你比比看",
    agentRoleZh: "理思路帮手",
    ariaLabelZh: "两种思路帮你比比看",
  },
};

type WeightedPattern = readonly [RegExp, number];

const ARCHETYPE_SIGNALS: Readonly<
  Record<IntentVisualArchetype, readonly WeightedPattern[]>
> = {
  site_health: [
    [/https|ssl|tls|证书/i, 3],
    [/域名|dns/i, 3],
    [/盯梢|体检|健康检查|健康度|检查状态/i, 3],
    [/磁盘|存储空间|内存占用|cpu|负载/i, 2],
    [/宕机|可用性|uptime|响应时间|延迟|告警|监控/i, 2],
    [/站点|服务器|网站|线上环境|部署状态/i, 2],
    [/clean-?room|构建产物|依赖漂移/i, 2],
  ],
  strategy_compare: [
    [/定价|价格|收费|订阅制|pricing/i, 3],
    [/\bbp\b|商业计划|融资|投资人|估值/i, 3],
    [/市场|竞品|赛道|用户画像|需求验证|商业化/i, 2],
    [/对比|权衡|还是|\bvs\b|方案选择|取舍|比比看/i, 2],
    [/增长|转化|获客|营收/i, 1],
  ],
  milestone_board: [
    [/发布|release|上线|发版|版本/i, 2],
    [/交付|里程碑|milestone|验收/i, 2],
    [/重构|迁移|实现|开发|修复|bug/i, 2],
    [/提交|commit|\bpr\b|merge|分支/i, 1],
    [/\bui\b|组件|前端|界面|样式|原型/i, 1],
    [/测试|test|typecheck|构建/i, 1],
  ],
  schedule_dial: [
    [/晨报|日报|周报|早报|简报|briefing/i, 3],
    [/每天|每日|每周|工作日|定时|例行|定期/i, 2],
    [/汇总|摘要|总结|复盘|回顾/i, 1],
    [/小本本|记事贴|提醒|到点/i, 2],
  ],
  conversation_sketch: [
    [/追问|问题|讨论|聊聊|想法|灵感|请教|咨询/i, 2],
    [/怎么|为什么|如何|调研|研究|梳理/i, 1],
  ],
};

/** Tie-break order: more specific canvases win over generic ones. */
const ARCHETYPE_PRIORITY: readonly IntentVisualArchetype[] = [
  "site_health",
  "strategy_compare",
  "milestone_board",
  "schedule_dial",
  "conversation_sketch",
];

function intentCorpus(intent: CliDiscoveredIntentView): string {
  return [intent.title, intent.summary, intent.suggested_prompt, intent.evidence_note]
    .filter((part) => typeof part === "string" && part.trim().length > 0)
    .join(" \n ");
}

export function scoreIntentArchetypes(
  intent: CliDiscoveredIntentView,
): Readonly<Record<IntentVisualArchetype, number>> {
  const corpus = intentCorpus(intent);
  // Title + summary carry twice the weight of the prompt / evidence.
  const headline = `${intent.title} ${intent.summary}`;
  const scores: Record<IntentVisualArchetype, number> = {
    conversation_sketch: 0,
    schedule_dial: 0,
    milestone_board: 0,
    site_health: 0,
    strategy_compare: 0,
  };
  for (const archetype of INTENT_VISUAL_ARCHETYPES) {
    for (const [pattern, weight] of ARCHETYPE_SIGNALS[archetype]) {
      if (pattern.test(headline)) scores[archetype] += weight * 2;
      else if (pattern.test(corpus)) scores[archetype] += weight;
    }
  }
  return scores;
}

export function classifyIntentArchetype(
  intent: CliDiscoveredIntentView,
): IntentVisualArchetype {
  const scores = scoreIntentArchetypes(intent);
  let best: IntentVisualArchetype | null = null;
  let bestScore = 0;
  for (const archetype of ARCHETYPE_PRIORITY) {
    const score = scores[archetype];
    if (score > bestScore) {
      best = archetype;
      bestScore = score;
    }
  }
  if (best) return best;
  const recurring =
    intent.recommended_cadence === "daily" ||
    intent.recommended_cadence === "weekdays" ||
    intent.recommended_cadence === "interval";
  return intent.kind === "latent" && recurring
    ? "schedule_dial"
    : "conversation_sketch";
}

// ─── Text helpers ───────────────────────────────────────────────────────────

export function clipZh(text: string, maxChars: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join("");
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("").trimEnd()}…`;
}

function firstClause(text: string): string {
  const parts = text
    .split(/[，。；;！!？?\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts[0] ?? text.trim();
}

function stripImperativeLead(text: string): string {
  return text
    .trim()
    .replace(/^(?:请你|请帮我|帮我|麻烦|请|需要|想要|希望|自动)\s*/u, "")
    .trim();
}

/**
 * Strip noisy internal identifiers (hex UUIDs, session hashes, dot-file paths)
 * so the private strip reads like a natural human sentence.
 */
export function humanizeIntentEvidenceZh(note: string): string {
  let text = note.trim();
  if (!text) return "";
  text = text.replace(
    /(?:会话|对话|线程|thread|session)\s*[#:：]?\s*[0-9a-f]{6,}(?:-[0-9a-f]{2,})*\s*(?:[（(][^）)]*[）)])?/giu,
    "最近一次会话",
  );
  text = text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    "",
  );
  text = text.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi, "");
  text = text.replace(/~(?:\/[\w.@-]+)+\/?|(?:\/[\w.@-]+){2,}\/?/g, "本机历史记录");
  text = text.replace(/[（(]\s*[）)]/g, "");
  text = text
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([，。、；：！？])/g, "$1")
    .replace(/^[，。、；：\s]+/, "")
    .trim();
  if (!text) return "";
  if (!/[。！？.!?]$/.test(text)) text = `${text}。`;
  return text;
}

export function formatIntentRelativeTimeZh(
  isoTimestamp: string,
  nowMs: number = Date.now(),
): string {
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return "刚刚";
  const diffMin = Math.floor((nowMs - ts) / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${String(diffMin)} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${String(diffHours)} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${String(diffDays)} 天前`;
  const date = new Date(ts);
  return `${String(date.getMonth() + 1)} 月 ${String(date.getDate())} 日`;
}

export function resolveCliMonogram(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toUpperCase() : "C";
}

export function resolveIntentKindChipZh(intent: CliDiscoveredIntentView): string {
  return intent.kind === "explicit" ? "手头在忙" : "帮你留心";
}

export function resolveIntentAgentRoleZh(
  intent: CliDiscoveredIntentView,
  archetype: IntentVisualArchetype = classifyIntentArchetype(intent),
): string {
  const headline = `${intent.title} ${intent.summary}`;
  const productish = /\bui\b|界面|设计|交互|产品|原型|体验/i.test(headline);
  const releaseish = /发布|release|上线|发版|版本|部署/i.test(headline);
  if (archetype === "milestone_board") {
    if (productish) return "做产品帮手";
    if (releaseish) return "管发布帮手";
    return "写代码帮手";
  }
  if (archetype === "conversation_sketch" && productish) {
    return "做产品帮手";
  }
  return INTENT_ARCHETYPE_META[archetype].agentRoleZh;
}

// ─── Status pill & private strip ────────────────────────────────────────────

export type IntentStatusTone = "scheduled" | "done" | "muted" | "pending";

export interface IntentStatusPill {
  readonly labelZh: string;
  readonly tone: IntentStatusTone;
}

export function recommendedCadenceSummaryZh(
  intent: CliDiscoveredIntentView,
): string {
  return formatCliCadenceSummaryZh({
    cadence_kind: intent.recommended_cadence || "daily",
    run_time_local: intent.recommended_run_time_local || "09:00",
  });
}

export function isIntentScheduled(intent: CliDiscoveredIntentView): boolean {
  return intent.status === "scheduled" || Boolean(intent.linked_schedule_id);
}

export function resolveIntentStatusPill(
  intent: CliDiscoveredIntentView,
  scheduledSummaryZh?: string | null,
): IntentStatusPill {
  if (intent.status === "completed") return { labelZh: "这件事办完啦", tone: "done" };
  if (intent.status === "dismissed") return { labelZh: "已擦掉收起", tone: "muted" };
  if (scheduledSummaryZh) {
    return { labelZh: `已定好 ${scheduledSummaryZh} 替你盯着`, tone: "scheduled" };
  }
  if (isIntentScheduled(intent)) {
    return {
      labelZh: `已定好 ${recommendedCadenceSummaryZh(intent)} 替你盯着`,
      tone: "scheduled",
    };
  }
  return {
    labelZh: `还没定时间 · 建议 ${recommendedCadenceSummaryZh(intent)} 盯一下`,
    tone: "pending",
  };
}

export function resolvePrivateHookZh(
  intent: CliDiscoveredIntentView,
  archetype: IntentVisualArchetype = classifyIntentArchetype(intent),
): string {
  const status: CliIntentStatus = intent.status;
  if (status === "completed") return "这件事办完收尾啦，留张记事贴方便回头看";
  if (status === "dismissed") return "这张记事贴已擦掉收起，需要时随时放回小本本";
  if (isIntentScheduled(intent)) return "已按你定的时间替你盯着，到点自动去办";
  if (intent.kind === "explicit") {
    if (archetype === "strategy_compare") return "这事还没拍板，不妨让助手帮你把两种思路比比看";
    if (archetype === "site_health") return "这事不用每次自己惦记，定个点让助手替你盯";
    return "你上次忙到这儿还没收尾";
  }
  switch (archetype) {
    case "schedule_dial":
    case "site_health":
      return "这事不用每次自己惦记，定个点让助手替你盯";
    case "strategy_compare":
      return "你前两天一直在琢磨怎么选，让助手帮你比比看";
    default:
      return "顺着你前两天的想法往下走一步";
  }
}

export function resolvePrimaryActionLabelZh(intent: CliDiscoveredIntentView): string {
  if (intent.status === "completed" || intent.status === "dismissed") {
    return "定个时间 / 交办 →";
  }
  return isIntentScheduled(intent) ? "改时间 / 交办 →" : "定个时间 / 交办 →";
}

// ─── Per-archetype preview models ───────────────────────────────────────────

export type QuickCadenceKind = Extract<
  CliMemoryCadenceKind,
  "daily" | "weekdays" | "weekly"
>;

export const QUICK_CADENCE_OPTIONS: readonly {
  readonly value: QuickCadenceKind;
  readonly labelZh: string;
}[] = [
  { value: "daily", labelZh: "每天" },
  { value: "weekdays", labelZh: "工作日" },
  { value: "weekly", labelZh: "每周" },
];

export const SCHEDULE_DIAL_PRESET_TIMES: readonly string[] = [
  "07:30",
  "09:30",
  "18:00",
  "21:00",
];

export type MilestoneStepState = "done" | "current" | "todo";
export type HealthCheckState = "pending" | "guarded" | "passed";

export interface ConversationSketchModel {
  readonly archetype: "conversation_sketch";
  readonly questionZh: string;
  readonly replyZh: string;
}

export interface ScheduleDialModel {
  readonly archetype: "schedule_dial";
  readonly presetTimes: readonly string[];
  readonly defaultTime: string;
  readonly defaultCadence: QuickCadenceKind;
}

export interface MilestoneBoardModel {
  readonly archetype: "milestone_board";
  readonly steps: readonly {
    readonly labelZh: string;
    readonly state: MilestoneStepState;
  }[];
  readonly currentLabelZh: string;
  readonly allDone: boolean;
}

export interface SiteHealthModel {
  readonly archetype: "site_health";
  readonly targetLabel: string;
  readonly checks: readonly {
    readonly labelZh: string;
    readonly state: HealthCheckState;
  }[];
}

export interface StrategyCompareModel {
  readonly archetype: "strategy_compare";
  readonly questionZh: string;
  readonly options: readonly [
    { readonly labelZh: string; readonly noteZh: string },
    { readonly labelZh: string; readonly noteZh: string },
  ];
}

export type IntentPreviewModel =
  | ConversationSketchModel
  | ScheduleDialModel
  | MilestoneBoardModel
  | SiteHealthModel
  | StrategyCompareModel;

function buildConversationSketch(
  intent: CliDiscoveredIntentView,
): ConversationSketchModel {
  const questionSource = [intent.title, intent.summary]
    .flatMap((text) => text.split(/(?<=[？?])/))
    .find((clause) => /[？?]$/.test(clause.trim()));
  const titleClause = firstClause(intent.title);
  const questionZh = questionSource
    ? clipZh(questionSource.trim(), 18)
    : Array.from(titleClause).length <= 12
      ? `${titleClause}，怎么推进？`
      : `${clipZh(titleClause, 17)}？`;
  const move = stripImperativeLead(
    firstClause(intent.suggested_prompt || intent.summary || intent.title),
  );
  const replyZh = `交给我：${clipZh(move || "先梳理上下文", 16)}`;
  return { archetype: "conversation_sketch", questionZh, replyZh };
}

function buildScheduleDial(intent: CliDiscoveredIntentView): ScheduleDialModel {
  const recommended = isValidCliRunTimeLocal(intent.recommended_run_time_local)
    ? intent.recommended_run_time_local.trim()
    : "09:30";
  const presetTimes = Array.from(
    new Set([...SCHEDULE_DIAL_PRESET_TIMES, recommended]),
  ).sort();
  const cadence = intent.recommended_cadence;
  const defaultCadence: QuickCadenceKind =
    cadence === "weekdays" || cadence === "weekly" ? cadence : "daily";
  return {
    archetype: "schedule_dial",
    presetTimes,
    defaultTime: recommended,
    defaultCadence,
  };
}

function buildMilestoneBoard(intent: CliDiscoveredIntentView): MilestoneBoardModel {
  const core = clipZh(
    stripImperativeLead(firstClause(intent.suggested_prompt || intent.title)) ||
      "执行核心改动",
    12,
  );
  const labels = ["对齐上下文", core, "验收 · 回执"] as const;
  const currentIndex =
    intent.status === "completed"
      ? labels.length
      : intent.status === "active" || isIntentScheduled(intent)
        ? 1
        : 0;
  const steps = labels.map((labelZh, index) => ({
    labelZh,
    state: (index < currentIndex
      ? "done"
      : index === currentIndex
        ? "current"
        : "todo") as MilestoneStepState,
  }));
  return {
    archetype: "milestone_board",
    steps,
    currentLabelZh: labels[Math.min(currentIndex, labels.length - 1)] ?? core,
    allDone: currentIndex >= labels.length,
  };
}

const HEALTH_CHECK_CATALOG: readonly (readonly [RegExp, string])[] = [
  [/https|ssl|tls|证书/i, "HTTPS 证书有效期"],
  [/域名|dns/i, "域名解析"],
  [/部署|上线|发布/i, "部署状态"],
  [/磁盘|存储空间/i, "磁盘空间"],
  [/clean-?room/i, "Clean-Room 规范"],
  [/构建|build|typecheck|产物/i, "构建产物"],
  [/延迟|响应|uptime|可用性/i, "响应可用性"],
  [/内存|cpu|负载/i, "资源负载"],
  [/依赖|漂移/i, "依赖漂移"],
];

const HEALTH_CHECK_DEFAULTS: readonly string[] = [
  "响应可用性",
  "HTTPS 证书有效期",
  "磁盘空间",
];

function buildSiteHealth(intent: CliDiscoveredIntentView): SiteHealthModel {
  const corpus = intentCorpus(intent);
  const labels: string[] = [];
  for (const [pattern, label] of HEALTH_CHECK_CATALOG) {
    if (labels.length >= 3) break;
    if (pattern.test(corpus)) labels.push(label);
  }
  for (const fallback of HEALTH_CHECK_DEFAULTS) {
    if (labels.length >= 3) break;
    if (!labels.includes(fallback)) labels.push(fallback);
  }
  const domainMatch = corpus.match(
    /\b(?:[a-z0-9-]+\.)+(?:com|cn|io|dev|app|net|org|ai|co|site|xyz|tech)\b/i,
  );
  const state: HealthCheckState =
    intent.status === "completed"
      ? "passed"
      : isIntentScheduled(intent)
        ? "guarded"
        : "pending";
  return {
    archetype: "site_health",
    targetLabel: domainMatch ? domainMatch[0].toLowerCase() : "本机工作区",
    checks: labels.map((labelZh) => ({ labelZh, state })),
  };
}

function buildStrategyCompare(intent: CliDiscoveredIntentView): StrategyCompareModel {
  const headline = `${intent.title} ${intent.summary}`;
  const versus = headline.match(
    /([^\s，。、；;：:？?！!「」]{2,10})\s*(?:还是|vs\.?|或者|对比)\s*([^\s，。、；;：:？?！!「」]{2,10})/i,
  );
  let left = "稳妥方案";
  let right = "激进方案";
  if (versus?.[1] && versus[2]) {
    left = clipZh(versus[1], 8);
    right = clipZh(versus[2], 8);
  } else if (/定价|价格|收费|订阅|pricing/i.test(headline)) {
    left = "订阅制";
    right = "按量计费";
  } else if (/\bbp\b|商业计划|融资|投资人/i.test(headline)) {
    left = "稳健版叙事";
    right = "增长版叙事";
  } else if (/市场|竞品|验证|调研/i.test(headline)) {
    left = "小范围验证";
    right = "直接全量推广";
  }
  return {
    archetype: "strategy_compare",
    questionZh: clipZh(firstClause(intent.title), 22),
    options: [
      { labelZh: left, noteZh: "风险低 · 见效稳" },
      { labelZh: right, noteZh: "见效快 · 需验证" },
    ],
  };
}

export function buildIntentPreviewModel(
  intent: CliDiscoveredIntentView,
  archetype: IntentVisualArchetype = classifyIntentArchetype(intent),
): IntentPreviewModel {
  switch (archetype) {
    case "conversation_sketch":
      return buildConversationSketch(intent);
    case "schedule_dial":
      return buildScheduleDial(intent);
    case "milestone_board":
      return buildMilestoneBoard(intent);
    case "site_health":
      return buildSiteHealth(intent);
    case "strategy_compare":
      return buildStrategyCompare(intent);
  }
}

// ─── Delegation prompt builders ─────────────────────────────────────────────

export function buildMilestoneAdvancePrompt(
  intent: CliDiscoveredIntentView,
  currentStepZh: string,
): string {
  const base = intent.suggested_prompt.trim() || intent.title;
  return `${base}\n\n目前进度：${currentStepZh}。请顺手推进下一步，办完跟我说一声进展。`;
}

export function buildStrategyFocusPrompt(
  intent: CliDiscoveredIntentView,
  optionZh: string,
): string {
  const base = intent.suggested_prompt.trim() || intent.title;
  return `${base}\n\n请重点帮我看看「${optionZh}」这条思路：说说关键前提、要注意的坑和下一步怎么试。`;
}

// ─── Aggregate card model ───────────────────────────────────────────────────

export interface IntentTaskPostModel {
  readonly archetype: IntentVisualArchetype;
  readonly meta: IntentArchetypeMeta;
  readonly cliLabel: string;
  readonly monogram: string;
  readonly agentRoleZh: string;
  readonly kindChipZh: string;
  readonly relativeTimeZh: string;
  readonly statusPill: IntentStatusPill;
  readonly privateHookZh: string;
  /** Humanised evidence; empty string means the private strip is omitted. */
  readonly privateReasonZh: string;
  readonly primaryActionZh: string;
  readonly preview: IntentPreviewModel;
}

export function buildIntentTaskPostModel(
  intent: CliDiscoveredIntentView,
  options: {
    readonly nowMs?: number;
    readonly scheduledSummaryZh?: string | null;
  } = {},
): IntentTaskPostModel {
  const archetype = classifyIntentArchetype(intent);
  const cliLabel = formatCliFamilyLabel(intent.source_cli_family);
  return {
    archetype,
    meta: INTENT_ARCHETYPE_META[archetype],
    cliLabel,
    monogram: resolveCliMonogram(cliLabel),
    agentRoleZh: resolveIntentAgentRoleZh(intent, archetype),
    kindChipZh: resolveIntentKindChipZh(intent),
    relativeTimeZh: formatIntentRelativeTimeZh(
      intent.updated_at || intent.discovered_at,
      options.nowMs,
    ),
    statusPill: resolveIntentStatusPill(intent, options.scheduledSummaryZh),
    privateHookZh: resolvePrivateHookZh(intent, archetype),
    privateReasonZh: humanizeIntentEvidenceZh(intent.evidence_note),
    primaryActionZh: resolvePrimaryActionLabelZh(intent),
    preview: buildIntentPreviewModel(intent, archetype),
  };
}
