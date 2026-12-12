import {
  SCHEDULE_WEEKDAY_OPTIONS,
  normalizeScheduleWeekday,
} from "./schedule-helpers.js";
import {
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type CliDiscoveredIntentView,
  type CliEventCategory,
  type CliIntentScheduleInput,
  type CliMemoryCadenceKind,
  type CliMemoryEventGroupView,
  type CliMemoryOverviewResponse,
  type MessageAttachment,
} from "./types.js";
import { formatShortTime } from "./utils.js";

export type CliIntentFilterTab = "all" | "explicit" | "latent" | "scheduled";

export type CliEventFilterTab = "all" | "scheduled" | CliEventCategory;

export const CLI_EVENT_CATEGORY_ORDER: readonly CliEventCategory[] = [
  "product_dev",
  "business_research",
  "fundraising_strategy",
  "site_ops",
  "daily_routine",
  "general",
];

export const CLI_EVENT_CATEGORY_LABELS_ZH: Readonly<
  Record<CliEventCategory, string>
> = {
  product_dev: "产品研发",
  business_research: "业务与调研",
  fundraising_strategy: "融资与商业",
  site_ops: "网站与发布",
  daily_routine: "日常习惯",
  general: "日常事项",
};

export interface CliTriggerTimingDraft {
  readonly cadenceKind: CliMemoryCadenceKind;
  readonly runTimeLocal: string;
  readonly weekday: number;
  readonly intervalHours: number;
  readonly cronExpr: string;
}

export const CLI_MEMORY_CADENCE_OPTIONS: readonly {
  readonly value: CliMemoryCadenceKind;
  readonly labelZh: string;
  readonly shortZh: string;
}[] = [
  { value: "daily", labelZh: "每天固定时间", shortZh: "每天" },
  { value: "weekdays", labelZh: "工作日", shortZh: "工作日" },
  { value: "weekly", labelZh: "每周", shortZh: "每周" },
  { value: "interval", labelZh: "每隔 N 小时", shortZh: "每 N 小时" },
  { value: "cron", labelZh: "自定义 Cron", shortZh: "Cron" },
];

const CLI_FRIENDLY_LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  antigravity: "Antigravity",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  cursor: "Cursor",
  opencode: "OpenCode",
  qwen: "Qwen Code",
  kimi: "Kimi CLI",
  aider: "Aider",
  copilot: "GitHub Copilot",
  goose: "Goose",
  cline: "Cline",
  codebuddy: "CodeBuddy",
  qoder: "Qoder",
  factory: "Factory Droid",
  grok: "Grok CLI",
  dsh: "DSH",
  devin: "Devin CLI",
};

export function formatCliFamilyLabel(rawFamilyOrConnector: string): string {
  const trimmed = rawFamilyOrConnector.trim();
  if (!trimmed) return "本机 CLI";
  const lower = trimmed.toLowerCase();
  const parsedFromConnector = parseOarFamilyFromConnectorId(lower);
  const candidate = parsedFromConnector ?? lower.replace(/^oar-|-local$/g, "");
  const direct = CLI_FRIENDLY_LABELS[candidate];
  if (direct) return direct;
  if (isOarRuntimeFamily(candidate)) {
    const entry = resolveOarRuntimeCatalogEntry(candidate);
    if (entry?.displayName) return entry.displayName;
  }
  return candidate.charAt(0).toUpperCase() + candidate.slice(1);
}

/** Keep the conversation and all notebook tabs on the same job state. */
export function describeCliMemoryPulse(
  overview: CliMemoryOverviewResponse | null | undefined,
  submitting = false,
) {
  const phase = submitting ? "submitting" : overview?.active_pulse_status;
  if (phase === "submitting") {
    return { phase, title: "正在提交整理请求", detail: "", button: "提交中", busy: true };
  }
  if (phase !== "queued" && phase !== "running" && phase !== "failed") return null;
  const family = overview?.active_pulse_cli_family?.trim();
  const assistant = family ? formatCliFamilyLabel(family) : "本机助手";
  if (phase === "failed") {
    return {
      phase,
      title: `${assistant} 整理失败`,
      detail: overview?.active_pulse_error?.trim() || "请检查助手是否在线后重试。",
      button: "重试整理",
      busy: false,
    };
  }
  // The timestamp is the job creation time, including time spent in the queue.
  const time = formatShortTime(overview?.active_pulse_started_at ?? "");
  return {
    phase,
    title: phase === "queued" ? `已排队，等待 ${assistant} 接收` : `${assistant} 正在整理小本本`,
    detail: time ? `${time} 提交` : "",
    button: phase === "queued" ? "排队中" : "整理中",
    busy: true,
  };
}

export function stripBotcampMemoryIndexBlock(markdown: string): string {
  return markdown
    .replace(
      /<!--\s*(?:BOTCAMP_)?MEMORY_INDEX_START\s*-->[\s\S]*?<!--\s*(?:BOTCAMP_)?MEMORY_INDEX_END\s*-->/g,
      "",
    )
    .trim();
}

/**
 * Matches the pinned notebook thread title ("我的小本本") as well as legacy DB rows.
 */
export function isCliMemoryThreadTitle(
  title: string | null | undefined,
): boolean {
  const trimmed = (title ?? "").trim();
  if (!trimmed) return false;
  return (
    trimmed.includes("我的小本本") ||
    trimmed.includes("灵犀记忆") ||
    trimmed.includes("CLI 需求脉冲")
  );
}

export function isValidCliRunTimeLocal(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

export function resolveLocalTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 0 ? tz.trim() : "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

export function formatCliCadenceSummaryZh(params: {
  readonly cadence_kind: CliMemoryCadenceKind;
  readonly run_time_local: string;
  readonly weekday?: number | null;
  readonly interval_hours?: number | null;
  readonly cron_expr?: string | null;
}): string {
  const timeText = isValidCliRunTimeLocal(params.run_time_local)
    ? params.run_time_local.trim()
    : "09:00";
  switch (params.cadence_kind) {
    case "daily":
      return `每天 ${timeText}`;
    case "weekdays":
      return `工作日 ${timeText}`;
    case "weekly": {
      const normalizedDay = normalizeScheduleWeekday(params.weekday);
      const dayOption = SCHEDULE_WEEKDAY_OPTIONS.find(
        (d) => d.value === normalizedDay,
      );
      return `${dayOption?.optionZh ?? "每周一"} ${timeText}`;
    }
    case "interval": {
      const hours =
        typeof params.interval_hours === "number" &&
        Number.isFinite(params.interval_hours) &&
        params.interval_hours >= 1
          ? Math.round(params.interval_hours)
          : 4;
      return `每隔 ${String(hours)} 小时`;
    }
    case "cron": {
      const expr = (params.cron_expr ?? "").trim() || "0 9 * * 1-5";
      return `Cron (${expr})`;
    }
  }
}

export function countUnscheduledActionableIntents(
  intents: readonly CliDiscoveredIntentView[],
): number {
  return intents.filter(
    (item) =>
      item.entry_tier !== "preference" &&
      (item.status === "new" || item.status === "active") &&
      !item.linked_schedule_id,
  ).length;
}

export function isCliEventGroupScheduled(
  event: Pick<CliMemoryEventGroupView, "scheduled_todo_count" | "todos">,
): boolean {
  if (event.scheduled_todo_count > 0) return true;
  return event.todos.some(
    (todo) =>
      todo.status === "scheduled" || Boolean(todo.linked_schedule_id),
  );
}

export function filterCliEventGroups(
  events: readonly CliMemoryEventGroupView[],
  filter: CliEventFilterTab,
): readonly CliMemoryEventGroupView[] {
  if (filter === "all") {
    return events;
  }
  if (filter === "scheduled") {
    return events.filter((event) => isCliEventGroupScheduled(event));
  }
  return events.filter((event) => event.event_category === filter);
}

export function filterCliDiscoveredIntents(
  intents: readonly CliDiscoveredIntentView[],
  filter: CliIntentFilterTab,
): readonly CliDiscoveredIntentView[] {
  if (filter === "explicit") {
    return intents.filter(
      (item) => item.kind === "explicit" && item.status !== "dismissed",
    );
  }
  if (filter === "latent") {
    return intents.filter(
      (item) => item.kind === "latent" && item.status !== "dismissed",
    );
  }
  if (filter === "scheduled") {
    return intents.filter(
      (item) =>
        item.status === "scheduled" || Boolean(item.linked_schedule_id),
    );
  }
  const nonDismissed = intents.filter((item) => item.status !== "dismissed");
  return nonDismissed.length > 0 ? nonDismissed : intents;
}

export function buildCliIntentSchedulePayload(
  draft: CliTriggerTimingDraft,
  timezone = resolveLocalTimezone(),
): CliIntentScheduleInput {
  const cleanTime = isValidCliRunTimeLocal(draft.runTimeLocal)
    ? draft.runTimeLocal.trim()
    : "09:00";
  const clampedHours = Math.max(
    1,
    Math.min(168, Math.round(draft.intervalHours || 4)),
  );
  const cleanCron = draft.cronExpr.trim() || "0 9 * * 1-5";
  return {
    cadence_kind: draft.cadenceKind,
    run_time_local: cleanTime,
    timezone,
    ...(draft.cadenceKind === "weekly"
      ? { weekday: normalizeScheduleWeekday(draft.weekday) }
      : {}),
    ...(draft.cadenceKind === "interval"
      ? { interval_hours: clampedHours }
      : {}),
    ...(draft.cadenceKind === "cron" ? { cron_expr: cleanCron } : {}),
    enabled: true,
  };
}

export interface CliPulseMessageSenderLike {
  readonly handle: string;
  readonly display_name?: string | undefined;
  readonly kind: "human" | "bot";
}

export interface CliPulseMessageLike {
  readonly body: string;
  readonly attachments: readonly Pick<
    MessageAttachment,
    "filename" | "title" | "content"
  >[];
  readonly sender: CliPulseMessageSenderLike;
  readonly is_retracted?: boolean | undefined;
}

export function isBotcampMemoryAttachment(
  att: Pick<MessageAttachment, "filename" | "title">,
): boolean {
  const candidates = [att.filename ?? "", att.title ?? ""];
  return candidates.some((raw) => {
    const lower = raw.trim().toLowerCase();
    return (
      lower === "memory.md" ||
      lower.endsWith("/memory.md") ||
      lower === "botcamp_memory.md" ||
      lower.endsWith("/botcamp_memory.md")
    );
  });
}

export const isMemoryLedgerAttachment = isBotcampMemoryAttachment;

export function isCliMemoryPulseCallbackMessage(
  msg: CliPulseMessageLike,
  isCliMemoryThread: boolean,
): boolean {
  if (msg.is_retracted === true) return false;
  if (msg.attachments.some((att) => isBotcampMemoryAttachment(att))) {
    return true;
  }
  if (!isCliMemoryThread || msg.sender.kind !== "bot") {
    return false;
  }
  const trimmed = msg.body.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("⏳") ||
    trimmed.startsWith("⚠️")
  ) {
    return false;
  }
  if (trimmed.startsWith("📒") || trimmed.startsWith("🧠")) {
    return true;
  }
  if (
    trimmed.includes("顺手帮你整理") ||
    trimmed.includes("顺手整理出") ||
    trimmed.includes("顺手翻了翻") ||
    trimmed.includes("按你说的改好小本本") ||
    trimmed.includes("更新了你的小本本") ||
    trimmed.includes("记进了小本本") ||
    (trimmed.includes("小本本") && trimmed.includes("记事贴")) ||
    trimmed.includes("已完成本机 CLI 记忆检索") ||
    trimmed.includes("完成 CLI 记忆维护") ||
    (trimmed.includes("记忆") &&
      (trimmed.includes("意图卡片") || trimmed.includes("记事贴")))
  ) {
    return true;
  }
  return false;
}

export function buildCliMemoryPulseReceiptSummary(
  msg: CliPulseMessageLike,
  overview?: Pick<CliMemoryOverviewResponse, "counts" | "intents"> | null,
): string {
  const body = msg.body ?? "";
  let sourceLabel = "CLI";
  const sourceTagMatch = /(?:来源|来自|助手)[：:]\s*`?([a-zA-Z0-9_-]+)`?/.exec(
    body,
  );
  const inlineSourceMatch =
    /(?:本机|助手)\s+([A-Za-z0-9_.-]+(?:\s+Code|\s+CLI)?)\s+(?:记忆|小本本|顺手)/.exec(
      body,
    ) ?? /翻了翻\s*`?([A-Za-z0-9_.-]+)`?\s*的记录/.exec(body);
  if (sourceTagMatch?.[1]) {
    sourceLabel = formatCliFamilyLabel(sourceTagMatch[1]);
  } else if (
    inlineSourceMatch?.[1] &&
    inlineSourceMatch[1].trim().toUpperCase() !== "CLI"
  ) {
    sourceLabel = formatCliFamilyLabel(inlineSourceMatch[1]);
  } else if (msg.sender.handle) {
    const cleanedHandle = msg.sender.handle.replace(/_cli$/i, "");
    const candidate = formatCliFamilyLabel(cleanedHandle);
    if (
      candidate !== "本机 CLI" &&
      candidate.toLowerCase() !== cleanedHandle.toLowerCase()
    ) {
      sourceLabel = candidate;
    }
  }
  const sourceDisplay =
    sourceLabel === "本机 CLI" || !sourceLabel.trim() ? "CLI" : sourceLabel;

  let totalCards: number | null = null;
  const directCardsMatch = /(?:整理出|记下)\s*(\d+)\s*张(?:记事贴|意图卡片)/.exec(
    body,
  );
  if (directCardsMatch?.[1]) {
    totalCards = Number.parseInt(directCardsMatch[1], 10);
  } else {
    const expMatch =
      /(?:手头在忙|显性)(?:的事|需求|任务)?[^0-9\n]*(\d+)\s*[件项张]/.exec(body);
    const latMatch =
      /(?:帮你留心|潜在)(?:到的事|需求|机会)?[^0-9\n]*(\d+)\s*[件项张]/.exec(body);
    if (expMatch?.[1] || latMatch?.[1]) {
      const exp = expMatch?.[1] ? Number.parseInt(expMatch[1], 10) : 0;
      const lat = latMatch?.[1] ? Number.parseInt(latMatch[1], 10) : 0;
      totalCards = exp + lat;
    }
  }
  if (totalCards === null) {
    const memoryAtt = msg.attachments.find((att) =>
      isBotcampMemoryAttachment(att),
    );
    if (memoryAtt?.content) {
      const idMatches = memoryAtt.content.match(/"intent_id"\s*:/g);
      if (idMatches && idMatches.length > 0) {
        totalCards = idMatches.length;
      }
    }
  }
  if (totalCards === null && overview) {
    totalCards =
      overview.counts.total ??
      overview.intents.filter((item) => item.status !== "dismissed").length;
  }

  const isFeedbackMode =
    body.includes("根据你的反馈") ||
    body.includes("按你说的") ||
    body.includes("根据你说的") ||
    body.includes("改好小本本") ||
    body.includes("记进了小本本") ||
    body.includes("记忆维护") ||
    body.includes("小本本维护");
  const resolvedCount =
    typeof totalCards === "number" && Number.isFinite(totalCards)
      ? Math.max(0, totalCards)
      : 0;
  const sourceSuffix = sourceDisplay !== "CLI" ? ` · ${sourceDisplay}` : "";

  if (isFeedbackMode) {
    return resolvedCount > 0
      ? `已按你说的话记进小本本，已顺手帮你整理出 ${String(resolvedCount)} 张记事贴${sourceSuffix}`
      : `已按你说的话更新小本本${sourceSuffix}`;
  }
  return resolvedCount > 0
    ? `已顺手帮你整理出 ${String(resolvedCount)} 张记事贴${sourceSuffix}`
    : `已顺手帮你整理好小本本${sourceSuffix}`;
}

export function buildCleanDocAttachmentExcerpt(
  rawContent: string,
  maxChars = 108,
): string {
  const withoutIndex = stripBotcampMemoryIndexBlock(rawContent)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\s\S]*?```/g, " ");
  const cleanLines = withoutIndex
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*>\s*/, "")
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/[#*`_~]+/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(
      (line) =>
        line.length > 0 &&
        !/^[-=]{3,}$/.test(line) &&
        !/^\|[-:\s|]+\|$/.test(line) &&
        line.toLowerCase() !== "memory.md" &&
        line.toLowerCase() !== "我的小本本 (memory.md)" &&
        line.toLowerCase() !== "botcamp_memory.md",
    );
  const merged = cleanLines.slice(0, 3).join(" · ");
  if (!merged) {
    return "点击展开阅读完整文档内容";
  }
  return merged.length > maxChars
    ? `${merged.slice(0, maxChars - 1).trimEnd()}…`
    : merged;
}
