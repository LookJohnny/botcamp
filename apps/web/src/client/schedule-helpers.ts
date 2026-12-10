import type { BotScheduleCadenceKind } from "./types.js";

export const SCHEDULE_WEEKDAY_OPTIONS: readonly {
  readonly value: number;
  readonly shortZh: string;
  readonly optionZh: string;
}[] = [
  { value: 0, shortZh: "周日", optionZh: "每周日" },
  { value: 1, shortZh: "周一", optionZh: "每周一" },
  { value: 2, shortZh: "周二", optionZh: "每周二" },
  { value: 3, shortZh: "周三", optionZh: "每周三" },
  { value: 4, shortZh: "周四", optionZh: "每周四" },
  { value: 5, shortZh: "周五", optionZh: "每周五" },
  { value: 6, shortZh: "周六", optionZh: "每周六" },
];

export function normalizeScheduleWeekday(
  weekday: number | null | undefined,
): number {
  return typeof weekday === "number" &&
    Number.isInteger(weekday) &&
    weekday >= 0 &&
    weekday <= 6
    ? weekday
    : 1;
}

export function buildScheduleTimingPayload(params: {
  readonly cadence: BotScheduleCadenceKind;
  readonly runTimeLocal: string;
  readonly weekday: number;
  readonly intervalHours: number;
}): {
  readonly cadence_kind: BotScheduleCadenceKind;
  readonly run_time_local?: string;
  readonly weekday?: number;
  readonly interval_hours?: number;
} {
  if (params.cadence === "interval_hours") {
    return {
      cadence_kind: "interval_hours",
      interval_hours: params.intervalHours,
    };
  }
  if (params.cadence === "weekly") {
    return {
      cadence_kind: "weekly",
      weekday: normalizeScheduleWeekday(params.weekday),
      run_time_local: params.runTimeLocal,
    };
  }
  return {
    cadence_kind: params.cadence,
    run_time_local: params.runTimeLocal,
  };
}

export function buildScheduleUpdatePatch(params: {
  readonly title: string;
  readonly instruction: string;
  readonly enabled: boolean;
  readonly timingChanged: boolean;
  readonly useCron: boolean;
  readonly cronExpr: string;
  readonly cadence: BotScheduleCadenceKind;
  readonly runTimeLocal: string;
  readonly weekday: number;
  readonly intervalHours: number;
}): {
  readonly title: string;
  readonly instruction: string;
  readonly prompt: string;
  readonly status: "active" | "paused";
  readonly enabled: boolean;
  readonly cron_expr?: string;
  readonly cadence_kind?: BotScheduleCadenceKind;
  readonly run_time_local?: string;
  readonly weekday?: number;
  readonly interval_hours?: number;
} {
  const cleanTitle = params.title.trim() || "定期巡检任务";
  const cleanPrompt = params.instruction.trim() || cleanTitle;
  const timingFields = !params.timingChanged
    ? {}
    : params.useCron
      ? { cron_expr: params.cronExpr.trim() }
      : buildScheduleTimingPayload({
          cadence: params.cadence,
          runTimeLocal: params.runTimeLocal,
          weekday: params.weekday,
          intervalHours: params.intervalHours,
        });
  return {
    title: cleanTitle,
    instruction: cleanPrompt,
    prompt: cleanPrompt,
    ...timingFields,
    status: params.enabled ? "active" : "paused",
    enabled: params.enabled,
  };
}

export function cadenceLabelZh(
  cadence: BotScheduleCadenceKind,
  runTimeLocal: string,
  intervalHours: number | null,
  weekday?: number | null,
  cronExpr?: string | null,
  intervalMinutes?: number | null,
): string {
  const trimmedCron = typeof cronExpr === "string" ? cronExpr.trim() : "";
  if (trimmedCron.length > 0) {
    return `Cron ${trimmedCron}`;
  }
  if (
    typeof intervalMinutes === "number" &&
    Number.isFinite(intervalMinutes) &&
    intervalMinutes > 0
  ) {
    return `每隔 ${String(intervalMinutes)} 分钟`;
  }
  switch (cadence) {
    case "daily":
      return `每天 ${runTimeLocal}`;
    case "weekdays":
      return `每个工作日 ${runTimeLocal}`;
    case "weekly": {
      const normalized = normalizeScheduleWeekday(weekday);
      const dayMeta = SCHEDULE_WEEKDAY_OPTIONS.find(
        (opt) => opt.value === normalized,
      );
      return `${dayMeta?.optionZh ?? "每周一"} ${runTimeLocal}`;
    }
    case "interval_hours":
      return `每隔 ${String(intervalHours ?? 4)} 小时`;
  }
}
