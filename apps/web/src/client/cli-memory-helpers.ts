import {
  SCHEDULE_WEEKDAY_OPTIONS,
  normalizeScheduleWeekday,
} from "./schedule-helpers.js";
import {
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type CliDiscoveredIntentView,
  type CliIntentScheduleInput,
  type CliMemoryCadenceKind,
} from "./types.js";

export type CliIntentFilterTab = "all" | "explicit" | "latent" | "scheduled";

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

export function stripBotcampMemoryIndexBlock(markdown: string): string {
  return markdown
    .replace(
      /<!--\s*BOTCAMP_MEMORY_INDEX_START\s*-->[\s\S]*?<!--\s*BOTCAMP_MEMORY_INDEX_END\s*-->/g,
      "",
    )
    .trim();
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
      (item.status === "new" || item.status === "active") &&
      !item.linked_schedule_id,
  ).length;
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
