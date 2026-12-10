import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import {
  API_ERROR_CODES,
  BotCampApiError,
  OAR_RUNTIME_CATALOG,
  connectorIdForOarFamily,
  isOarRuntimeFamily,
  parseOarFamilyFromConnectorId,
  resolveOarRuntimeCatalogEntry,
  type OarRuntimeFamily,
} from "@botcamp/contracts";
import type { PlatformEventHub } from "./platform-events.js";
import {
  computeNextScheduleRunAt,
  isValidIanaTimeZone,
  parseAndValidateCronExpr,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleView,
  type PlatformMessageAttachment,
  type PlatformMessageView,
  type PlatformStore,
  type PublicActorView,
  type RunnerBotJobView,
  type WorkspaceArtifactInput,
} from "./platform-store.js";

export const BOTCAMP_MEMORY_FILENAME = "BOTCAMP_MEMORY.md" as const;
export const BOTCAMP_MEMORY_INDEX_START =
  "<!-- BOTCAMP_MEMORY_INDEX_START -->" as const;
export const BOTCAMP_MEMORY_INDEX_END =
  "<!-- BOTCAMP_MEMORY_INDEX_END -->" as const;
export const CLI_MEMORY_CALLBACK_THREAD_TITLE =
  "灵犀记忆 · CLI 需求脉冲" as const;

export type CliIntentKind = "explicit" | "latent";
export type CliIntentPriority = "high" | "medium" | "low";
export type CliIntentStatus =
  | "new"
  | "active"
  | "scheduled"
  | "completed"
  | "dismissed";
export type CliMemoryCadenceKind =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval"
  | "cron";
export type CliIntentRecommendedCadence =
  | "daily"
  | "weekdays"
  | "weekly"
  | "interval";
export type CliMemoryPulseMode = "discover" | "feedback";
export type CliMemoryActivePulseStatus =
  | "idle"
  | "queued"
  | "running"
  | "completed"
  | "failed";

export interface CliDiscoveredIntent {
  readonly intent_id: string;
  readonly kind: CliIntentKind;
  readonly title: string;
  readonly summary: string;
  readonly evidence_note: string;
  readonly source_cli_family: string;
  readonly suggested_prompt: string;
  readonly recommended_cadence: CliIntentRecommendedCadence;
  readonly recommended_run_time_local: string;
  readonly priority: CliIntentPriority;
  readonly status: CliIntentStatus;
  readonly linked_schedule_id: string | null;
  readonly discovered_at: string;
  readonly updated_at: string;
}

export interface CliMemoryPulseJobPayload {
  readonly pulse_mode: CliMemoryPulseMode;
  readonly existing_memory_markdown?: string;
  readonly user_feedback_text?: string;
  readonly connected_cli_families?: readonly string[];
  readonly dismissed_intent_ids?: readonly string[];
  readonly completed_intent_ids?: readonly string[];
}

export interface CliMemoryPulseReceipt {
  readonly memory_markdown: string;
  readonly memory_file_path: string;
  readonly source_cli_family: string;
  readonly inspected_sources: readonly string[];
  readonly intents: readonly CliDiscoveredIntent[];
  readonly pulse_mode: CliMemoryPulseMode;
  readonly callback_summary_zh: string;
  readonly updated_at: string;
}

export interface CliConnectedRuntimeBotView {
  readonly bot_actor_id: string;
  readonly bot_handle: string;
  readonly display_name: string;
  readonly oar_runtime_family: OarRuntimeFamily;
  readonly connector_id: string;
  readonly ready: boolean;
  readonly state: string;
  readonly runtime_version: string | null;
}

export interface CliMemoryPulseScheduleView {
  readonly schedule_id: string;
  readonly enabled: boolean;
  readonly cadence_kind: CliMemoryCadenceKind;
  readonly run_time_local: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly interval_hours: number | null;
  readonly cron_expr: string | null;
  readonly preferred_cli_family: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
}

export interface CliMemoryOverviewResponse {
  readonly auto_connect_enabled: boolean;
  readonly bootstrapped: boolean;
  readonly memory_thread_id: string | null;
  readonly memory_filename: typeof BOTCAMP_MEMORY_FILENAME;
  readonly memory_file_path: string | null;
  readonly memory_markdown: string;
  readonly last_pulsed_at: string | null;
  readonly active_pulse_job_id: string | null;
  readonly active_pulse_status: CliMemoryActivePulseStatus;
  readonly connected_clis: readonly CliConnectedRuntimeBotView[];
  readonly pulse_schedule: CliMemoryPulseScheduleView;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly counts: {
    readonly total: number;
    readonly explicit_count: number;
    readonly latent_count: number;
    readonly scheduled_count: number;
  };
}

export interface CliMemoryBootstrapResult {
  readonly auto_adopted_bots: readonly PublicActorView[];
  readonly pulse_enqueued: boolean;
  readonly job_id: string | null;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemoryPulseEnqueueResult {
  readonly job_id: string;
  readonly pulse_status: CliMemoryActivePulseStatus;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemoryIntentScheduleResult {
  readonly schedule: BotScheduleView;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemoryBatchScheduleResult {
  readonly schedules: readonly BotScheduleView[];
  readonly scheduled_count: number;
  readonly overview: CliMemoryOverviewResponse;
}

export interface CliMemoryServiceLiveRunnerStatus {
  readonly runnerOnline: boolean;
  readonly inspections: readonly ConnectionInspection[];
}

export interface CliMemoryServiceOptions {
  readonly store: PlatformStore;
  readonly events: PlatformEventHub;
  readonly getLiveRunnerStatus: (
    ownerActorId?: string,
  ) => CliMemoryServiceLiveRunnerStatus;
}

interface CliMemoryStateRow {
  readonly owner_actor_id: string;
  readonly auto_connect_enabled: number;
  readonly bootstrapped: number;
  readonly memory_thread_id: string | null;
  readonly memory_file_path: string | null;
  readonly memory_markdown: string;
  readonly last_pulsed_at: string | null;
  readonly active_pulse_job_id: string | null;
  readonly active_pulse_status: CliMemoryActivePulseStatus;
  readonly pulse_schedule_id: string;
  readonly pulse_schedule_enabled: number;
  readonly pulse_cadence_kind: CliMemoryCadenceKind;
  readonly pulse_run_time_local: string;
  readonly pulse_timezone: string;
  readonly pulse_weekday: number | null;
  readonly pulse_interval_hours: number | null;
  readonly pulse_cron_expr: string | null;
  readonly pulse_preferred_cli_family: string;
  readonly pulse_next_run_at: string | null;
  readonly pulse_last_run_at: string | null;
  readonly pending_feedback_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CliMemoryIntentRow {
  readonly owner_actor_id: string;
  readonly intent_id: string;
  readonly kind: CliIntentKind;
  readonly title: string;
  readonly summary: string;
  readonly evidence_note: string;
  readonly source_cli_family: string;
  readonly suggested_prompt: string;
  readonly recommended_cadence: CliIntentRecommendedCadence;
  readonly recommended_run_time_local: string;
  readonly priority: CliIntentPriority;
  readonly status: CliIntentStatus;
  readonly linked_schedule_id: string | null;
  readonly discovered_at: string;
  readonly updated_at: string;
}

const VALID_TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const VALID_CLI_CADENCES = new Set<CliMemoryCadenceKind>([
  "daily",
  "weekdays",
  "weekly",
  "interval",
  "cron",
]);
const VALID_INTENT_STATUSES = new Set<CliIntentStatus>([
  "new",
  "active",
  "scheduled",
  "completed",
  "dismissed",
]);
const VALID_RECOMMENDED_CADENCES = new Set<CliIntentRecommendedCadence>([
  "daily",
  "weekdays",
  "weekly",
  "interval",
]);
const VALID_PRIORITIES = new Set<CliIntentPriority>(["high", "medium", "low"]);
const DEFAULT_TIMEZONE = "Asia/Shanghai";
const DEFAULT_RUN_TIME_LOCAL = "09:00";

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

function sanitizeText(raw: string, maxLen: number): string {
  const cleaned = redactSensitiveDiagnostics(raw).trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function deterministicIntentId(kind: CliIntentKind, title: string): string {
  const hash = createHash("sha256")
    .update(`${kind}:${title.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 12);
  return `int_${kind === "explicit" ? "exp" : "lat"}_${hash}`;
}

function normalizeIntentInput(
  raw: unknown,
  fallbackCliFamily: string,
  nowIso: string,
): CliDiscoveredIntent | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const rawTitle =
    typeof obj["title"] === "string" ? sanitizeText(obj["title"], 160) : "";
  if (rawTitle.length === 0) {
    return null;
  }
  const rawKind = obj["kind"];
  const kind: CliIntentKind = rawKind === "latent" ? "latent" : "explicit";

  const rawId =
    typeof obj["intent_id"] === "string" ? obj["intent_id"].trim() : "";
  const intentId =
    rawId.length > 0 && rawId.length <= 80 && /^[a-zA-Z0-9._-]+$/.test(rawId)
      ? rawId
      : deterministicIntentId(kind, rawTitle);

  const summary =
    typeof obj["summary"] === "string"
      ? sanitizeText(obj["summary"], 800)
      : rawTitle;
  const evidenceNote =
    typeof obj["evidence_note"] === "string"
      ? sanitizeText(obj["evidence_note"], 400)
      : "";
  const rawFamily =
    typeof obj["source_cli_family"] === "string" &&
    obj["source_cli_family"].trim().length > 0
      ? obj["source_cli_family"].trim().toLowerCase()
      : fallbackCliFamily;
  const sourceCliFamily = isOarRuntimeFamily(rawFamily)
    ? rawFamily
    : fallbackCliFamily;

  const suggestedPrompt =
    typeof obj["suggested_prompt"] === "string" &&
    obj["suggested_prompt"].trim().length > 0
      ? sanitizeText(obj["suggested_prompt"], 2000)
      : summary || rawTitle;

  const rawRecCadence = obj["recommended_cadence"];
  const recommendedCadence: CliIntentRecommendedCadence =
    typeof rawRecCadence === "string" &&
    VALID_RECOMMENDED_CADENCES.has(rawRecCadence as CliIntentRecommendedCadence)
      ? (rawRecCadence as CliIntentRecommendedCadence)
      : kind === "latent"
        ? "weekly"
        : "weekdays";

  const rawRecTime =
    typeof obj["recommended_run_time_local"] === "string"
      ? obj["recommended_run_time_local"].trim()
      : "";
  const recommendedRunTimeLocal = VALID_TIME_HHMM_REGEX.test(rawRecTime)
    ? rawRecTime
    : DEFAULT_RUN_TIME_LOCAL;

  const rawPriority = obj["priority"];
  const priority: CliIntentPriority =
    typeof rawPriority === "string" &&
    VALID_PRIORITIES.has(rawPriority as CliIntentPriority)
      ? (rawPriority as CliIntentPriority)
      : kind === "explicit"
        ? "high"
        : "medium";

  const rawStatus = obj["status"];
  const status: CliIntentStatus =
    typeof rawStatus === "string" &&
    VALID_INTENT_STATUSES.has(rawStatus as CliIntentStatus)
      ? (rawStatus as CliIntentStatus)
      : "new";

  const linkedScheduleId =
    typeof obj["linked_schedule_id"] === "string" &&
    obj["linked_schedule_id"].trim().length > 0
      ? obj["linked_schedule_id"].trim()
      : null;

  const discoveredAt =
    typeof obj["discovered_at"] === "string" &&
    !Number.isNaN(Date.parse(obj["discovered_at"]))
      ? obj["discovered_at"]
      : nowIso;
  const updatedAt =
    typeof obj["updated_at"] === "string" &&
    !Number.isNaN(Date.parse(obj["updated_at"]))
      ? obj["updated_at"]
      : nowIso;

  return Object.freeze({
    intent_id: intentId,
    kind,
    title: rawTitle,
    summary,
    evidence_note: evidenceNote,
    source_cli_family: sourceCliFamily,
    suggested_prompt: suggestedPrompt,
    recommended_cadence: recommendedCadence,
    recommended_run_time_local: recommendedRunTimeLocal,
    priority,
    status,
    linked_schedule_id: linkedScheduleId,
    discovered_at: discoveredAt,
    updated_at: updatedAt,
  });
}

function stripMemoryIndexBlock(markdown: string): string {
  const startIdx = markdown.indexOf(BOTCAMP_MEMORY_INDEX_START);
  const endIdx = markdown.indexOf(BOTCAMP_MEMORY_INDEX_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = markdown.slice(0, startIdx).trimEnd();
    const after = markdown
      .slice(endIdx + BOTCAMP_MEMORY_INDEX_END.length)
      .trimStart();
    return after.length > 0 ? `${before}\n\n${after}`.trim() : before.trim();
  }
  return markdown.trim();
}

function extractHeuristicIntentsFromMarkdown(
  markdown: string,
  fallbackCliFamily: string,
  nowIso: string,
): readonly CliDiscoveredIntent[] {
  const lines = markdown.split(/\r?\n/);
  let currentKind: CliIntentKind | null = null;
  const intents: CliDiscoveredIntent[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#{1,3}\s+/.test(trimmed)) {
      const lower = trimmed.toLowerCase();
      if (lower.includes("显性需求") || lower.includes("explicit")) {
        currentKind = "explicit";
      } else if (lower.includes("潜在需求") || lower.includes("latent")) {
        currentKind = "latent";
      } else {
        currentKind = null;
      }
      continue;
    }
    if (currentKind === null) {
      continue;
    }
    const bulletMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (!bulletMatch?.[1]) {
      continue;
    }
    const rawItem = bulletMatch[1].trim();
    if (rawItem.length < 3 || /^暂无/.test(rawItem)) {
      continue;
    }
    const boldTitleMatch = /^\*\*([^*]+)\*\*\s*(?:[:：\-—]\s*(.*))?$/.exec(
      rawItem,
    );
    const title = sanitizeText(
      boldTitleMatch?.[1]?.trim() || rawItem.slice(0, 80),
      160,
    );
    const summary = sanitizeText(
      boldTitleMatch?.[2]?.trim() || rawItem,
      800,
    );
    const key = `${currentKind}:${title.toLowerCase()}`;
    if (title.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    intents.push(
      Object.freeze({
        intent_id: deterministicIntentId(currentKind, title),
        kind: currentKind,
        title,
        summary,
        evidence_note: "解析自 BOTCAMP_MEMORY.md Markdown 列表",
        source_cli_family: fallbackCliFamily,
        suggested_prompt: summary || title,
        recommended_cadence: currentKind === "latent" ? "weekly" : "weekdays",
        recommended_run_time_local: DEFAULT_RUN_TIME_LOCAL,
        priority: currentKind === "explicit" ? "high" : "medium",
        status: "new",
        linked_schedule_id: null,
        discovered_at: nowIso,
        updated_at: nowIso,
      }),
    );
  }

  return Object.freeze(intents);
}

/**
 * Fallback parser compatible with `@botcamp/contracts` `parseBotcampMemoryMarkdown`.
 * Extracts intents from the fenced `<!-- BOTCAMP_MEMORY_INDEX_START -->` JSON block
 * (accepting either a raw JSON array or `{ intents: [...] }`), falling back gracefully
 * to Markdown section bullets when the index comment is absent.
 */
export function parseBotcampMemoryMarkdown(
  markdown: string,
  fallbackCliFamily = "codex",
): {
  readonly cleanMarkdown: string;
  readonly intents: readonly CliDiscoveredIntent[];
} {
  const safeMarkdown = redactSensitiveDiagnostics(markdown ?? "");
  const cleanMarkdown = stripMemoryIndexBlock(safeMarkdown);
  const nowIso = new Date().toISOString();

  const startIdx = safeMarkdown.indexOf(BOTCAMP_MEMORY_INDEX_START);
  const endIdx = safeMarkdown.indexOf(BOTCAMP_MEMORY_INDEX_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    let rawBlock = safeMarkdown
      .slice(startIdx + BOTCAMP_MEMORY_INDEX_START.length, endIdx)
      .trim();
    const fenceMatch = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(rawBlock);
    if (fenceMatch?.[1]) {
      rawBlock = fenceMatch[1].trim();
    }
    try {
      const parsed: unknown = JSON.parse(rawBlock);
      const rawList: readonly unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed !== null &&
            typeof parsed === "object" &&
            Array.isArray((parsed as Record<string, unknown>)["intents"])
          ? ((parsed as Record<string, unknown>)["intents"] as unknown[])
          : [];
      const deduped: CliDiscoveredIntent[] = [];
      const seenIds = new Set<string>();
      for (const item of rawList) {
        const normalized = normalizeIntentInput(
          item,
          fallbackCliFamily,
          nowIso,
        );
        if (normalized && !seenIds.has(normalized.intent_id)) {
          seenIds.add(normalized.intent_id);
          deduped.push(normalized);
        }
      }
      return Object.freeze({
        cleanMarkdown,
        intents: Object.freeze(deduped),
      });
    } catch {
      // Fall through to heuristic markdown parser
    }
  }

  return Object.freeze({
    cleanMarkdown,
    intents: extractHeuristicIntentsFromMarkdown(
      cleanMarkdown,
      fallbackCliFamily,
      nowIso,
    ),
  });
}

export function serializeBotcampMemoryMarkdown(params: {
  readonly bodyMarkdown?: string;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly updatedAt: string;
  readonly sourceCliFamily: string;
  readonly inspectedSources?: readonly string[];
}): string {
  const explicitIntents = params.intents.filter(
    (i) => i.kind === "explicit" && i.status !== "dismissed",
  );
  const latentIntents = params.intents.filter(
    (i) => i.kind === "latent" && i.status !== "dismissed",
  );

  const existingCleanBody = params.bodyMarkdown
    ? stripMemoryIndexBlock(redactSensitiveDiagnostics(params.bodyMarkdown))
    : "";

  let body: string;
  if (existingCleanBody.length > 0) {
    body = existingCleanBody;
  } else {
    const sourcesText =
      params.inspectedSources && params.inspectedSources.length > 0
        ? params.inspectedSources.join("、")
        : `本机 ${params.sourceCliFamily} CLI 记忆源`;
    const formatIntentLine = (item: CliDiscoveredIntent): string => {
      const statusTag =
        item.status === "scheduled"
          ? "已定时"
          : item.status === "completed"
            ? "已完成"
            : item.status === "active"
              ? "跟进中"
              : "新发现";
      const evidence =
        item.evidence_note.length > 0 ? `（溯源：${item.evidence_note}）` : "";
      return `- **[${statusTag}] ${item.title}**：${item.summary}${evidence}`;
    };

    const lines: string[] = [
      `# ${BOTCAMP_MEMORY_FILENAME}`,
      "",
      "## 工作上下文",
      `- 最近维护 CLI：\`${params.sourceCliFamily}\``,
      `- 更新时间：${params.updatedAt}`,
      `- 检索来源：${sourcesText}`,
      "",
      "## 显性需求清单",
      ...(explicitIntents.length > 0
        ? explicitIntents.map(formatIntentLine)
        : ["- 暂无待处理显性需求。"]),
      "",
      "## 潜在需求洞察",
      ...(latentIntents.length > 0
        ? latentIntents.map(formatIntentLine)
        : ["- 暂无新识别的潜在需求。"]),
      "",
      "## 记忆进化日志",
      `- ${params.updatedAt}：由 \`${params.sourceCliFamily}\` 同步维护记忆账本（显性 ${String(explicitIntents.length)} 项 / 潜在 ${String(latentIntents.length)} 项）。`,
    ];
    body = lines.join("\n");
  }

  const indexPayload = {
    version: 1,
    updated_at: params.updatedAt,
    source_cli_family: params.sourceCliFamily,
    intents: params.intents,
  };

  return [
    body.trimEnd(),
    "",
    BOTCAMP_MEMORY_INDEX_START,
    "```json",
    JSON.stringify(indexPayload, null, 2),
    "```",
    BOTCAMP_MEMORY_INDEX_END,
    "",
  ].join("\n");
}

export function ensureCliMemoryTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS platform_cli_memory_state (
      owner_actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      auto_connect_enabled INTEGER NOT NULL DEFAULT 1,
      bootstrapped INTEGER NOT NULL DEFAULT 0,
      memory_thread_id TEXT DEFAULT NULL REFERENCES im_threads(thread_id) ON DELETE SET NULL,
      memory_file_path TEXT DEFAULT NULL,
      memory_markdown TEXT NOT NULL DEFAULT '',
      last_pulsed_at TEXT DEFAULT NULL,
      active_pulse_job_id TEXT DEFAULT NULL,
      active_pulse_status TEXT NOT NULL DEFAULT 'idle' CHECK (active_pulse_status IN ('idle', 'queued', 'running', 'completed', 'failed')),
      pulse_schedule_id TEXT NOT NULL,
      pulse_schedule_enabled INTEGER NOT NULL DEFAULT 1,
      pulse_cadence_kind TEXT NOT NULL DEFAULT 'daily' CHECK (pulse_cadence_kind IN ('daily', 'weekdays', 'weekly', 'interval', 'cron')),
      pulse_run_time_local TEXT NOT NULL DEFAULT '09:00',
      pulse_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      pulse_weekday INTEGER DEFAULT NULL,
      pulse_interval_hours INTEGER DEFAULT NULL,
      pulse_cron_expr TEXT DEFAULT NULL,
      pulse_preferred_cli_family TEXT NOT NULL DEFAULT 'auto',
      pulse_next_run_at TEXT DEFAULT NULL,
      pulse_last_run_at TEXT DEFAULT NULL,
      pending_feedback_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cli_memory_state_due
      ON platform_cli_memory_state(pulse_schedule_enabled, pulse_next_run_at);
    CREATE INDEX IF NOT EXISTS idx_cli_memory_state_thread
      ON platform_cli_memory_state(memory_thread_id);

    CREATE TABLE IF NOT EXISTS platform_cli_memory_intents (
      owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
      intent_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('explicit', 'latent')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      evidence_note TEXT NOT NULL DEFAULT '',
      source_cli_family TEXT NOT NULL DEFAULT 'codex',
      suggested_prompt TEXT NOT NULL DEFAULT '',
      recommended_cadence TEXT NOT NULL DEFAULT 'daily' CHECK (recommended_cadence IN ('daily', 'weekdays', 'weekly', 'interval')),
      recommended_run_time_local TEXT NOT NULL DEFAULT '09:00',
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'active', 'scheduled', 'completed', 'dismissed')),
      linked_schedule_id TEXT DEFAULT NULL REFERENCES platform_bot_schedules(schedule_id) ON DELETE SET NULL,
      discovered_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_actor_id, intent_id)
    );
    CREATE INDEX IF NOT EXISTS idx_cli_memory_intents_owner_status
      ON platform_cli_memory_intents(owner_actor_id, status, updated_at DESC);
  `);
}

function validateRunTimeLocal(raw: string): string {
  const trimmed = raw.trim();
  if (!VALID_TIME_HHMM_REGEX.test(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid run_time_local "${raw}": expected 24-hour HH:mm between 00:00 and 23:59.`,
    );
  }
  return trimmed;
}

function validateCadenceKind(raw: string): CliMemoryCadenceKind {
  if (!VALID_CLI_CADENCES.has(raw as CliMemoryCadenceKind)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid cadence_kind "${raw}": expected daily, weekdays, weekly, interval, or cron.`,
    );
  }
  return raw as CliMemoryCadenceKind;
}

function validateTimezone(raw: string): string {
  const trimmed = raw.trim();
  if (!isValidIanaTimeZone(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid IANA timezone "${raw}".`,
    );
  }
  return trimmed;
}

function validateWeekday(raw: number): number {
  if (!Number.isInteger(raw) || raw < 0 || raw > 6) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid weekday "${String(raw)}": expected an integer between 0 and 6.`,
    );
  }
  return raw;
}

function validateIntervalHours(raw: number): number {
  if (!Number.isInteger(raw) || raw < 1 || raw > 8760) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid interval_hours "${String(raw)}": expected an integer between 1 and 8760.`,
    );
  }
  return raw;
}

function computeNextPulseRunIso(params: {
  readonly enabled: boolean;
  readonly cadenceKind: CliMemoryCadenceKind;
  readonly runTimeLocal: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly intervalHours: number | null;
  readonly cronExpr: string | null;
  readonly fromMs?: number;
}): string | null {
  if (!params.enabled) {
    return null;
  }
  const effectiveCadence: BotScheduleCadenceKind =
    params.cadenceKind === "interval"
      ? "interval_hours"
      : params.cadenceKind === "cron"
        ? "daily"
        : params.cadenceKind;
  const effectiveCron =
    params.cadenceKind === "cron" ? params.cronExpr : null;
  const effectiveInterval =
    params.cadenceKind === "interval" ? (params.intervalHours ?? 6) : null;
  const effectiveWeekday =
    params.cadenceKind === "weekly" ? (params.weekday ?? 1) : null;

  return computeNextScheduleRunAt({
    status: "active",
    cadenceKind: effectiveCadence,
    runTimeLocal: params.runTimeLocal,
    timezone: params.timezone,
    weekday: effectiveWeekday,
    intervalHours: effectiveInterval,
    intervalMinutes: null,
    cronExpr: effectiveCron,
    ...(params.fromMs !== undefined ? { fromMs: params.fromMs } : {}),
  });
}

function buildBotScheduleTimingParams(params: {
  readonly cadenceKind: CliMemoryCadenceKind;
  readonly runTimeLocal: string;
  readonly timezone: string;
  readonly weekday: number | null;
  readonly intervalHours: number | null;
  readonly cronExpr: string | null;
}): {
  readonly cadenceKind?: BotScheduleCadenceKind;
  readonly runTimeLocal?: string;
  readonly timezone: string;
  readonly weekday?: number | null;
  readonly intervalHours?: number | null;
  readonly cronExpr?: string | null;
} {
  if (params.cadenceKind === "cron") {
    if (!params.cronExpr || params.cronExpr.trim().length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Cron schedule requires a non-empty 5-field "cron_expr".',
      );
    }
    parseAndValidateCronExpr(params.cronExpr.trim());
    return {
      timezone: params.timezone,
      cronExpr: params.cronExpr.trim(),
    };
  }
  if (params.cadenceKind === "interval") {
    const hours =
      params.intervalHours !== null
        ? validateIntervalHours(params.intervalHours)
        : 6;
    return {
      cadenceKind: "interval_hours",
      timezone: params.timezone,
      intervalHours: hours,
    };
  }
  if (params.cadenceKind === "weekly") {
    const dow =
      params.weekday !== null ? validateWeekday(params.weekday) : 1;
    return {
      cadenceKind: "weekly",
      runTimeLocal: validateRunTimeLocal(params.runTimeLocal),
      timezone: params.timezone,
      weekday: dow,
    };
  }
  return {
    cadenceKind: params.cadenceKind,
    runTimeLocal: validateRunTimeLocal(params.runTimeLocal),
    timezone: params.timezone,
  };
}

function mapIntentRow(row: CliMemoryIntentRow): CliDiscoveredIntent {
  return Object.freeze({
    intent_id: row.intent_id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    evidence_note: row.evidence_note,
    source_cli_family: row.source_cli_family,
    suggested_prompt: row.suggested_prompt,
    recommended_cadence: row.recommended_cadence,
    recommended_run_time_local: row.recommended_run_time_local,
    priority: row.priority,
    status: row.status,
    linked_schedule_id: row.linked_schedule_id,
    discovered_at: row.discovered_at,
    updated_at: row.updated_at,
  });
}

function extractReadyOarFamilies(
  inspections: readonly ConnectionInspection[],
): readonly {
  readonly family: OarRuntimeFamily;
  readonly inspection: ConnectionInspection;
}[] {
  const seen = new Set<OarRuntimeFamily>();
  const out: {
    readonly family: OarRuntimeFamily;
    readonly inspection: ConnectionInspection;
  }[] = [];
  for (const insp of inspections) {
    if (insp.state !== "available" || insp.authenticated !== true) {
      continue;
    }
    const family =
      parseOarFamilyFromConnectorId(insp.connector_id) ??
      resolveOarRuntimeCatalogEntry(insp.connector_id)?.family ??
      null;
    if (family !== null && !seen.has(family)) {
      seen.add(family);
      out.push({ family, inspection: insp });
    }
  }
  return out;
}

function buildDefaultPulsePrompt(params: {
  readonly mode: CliMemoryPulseMode;
  readonly family: OarRuntimeFamily;
  readonly feedbackText?: string;
}): string {
  if (params.mode === "feedback" && params.feedbackText) {
    return `请使用本机 ${params.family} CLI 能力根据用户最新反馈更新 ${BOTCAMP_MEMORY_FILENAME} 并同步显性/潜在需求清单：\n${params.feedbackText}`;
  }
  return `请使用本机 ${params.family} CLI 自身记忆检索能力，扫描近期工作上下文与历史会话，发现全部显性需求（explicit）与潜在需求（latent），并维护更新 ${BOTCAMP_MEMORY_FILENAME}。`;
}

export class CliMemoryService {
  private readonly store: PlatformStore;
  private readonly db: DatabaseSync;
  private readonly events: PlatformEventHub;
  private readonly getLiveRunnerStatus: (
    ownerActorId?: string,
  ) => CliMemoryServiceLiveRunnerStatus;

  constructor(options: CliMemoryServiceOptions) {
    this.store = options.store;
    this.db = options.store.getDatabaseHandle();
    this.events = options.events;
    this.getLiveRunnerStatus = options.getLiveRunnerStatus;
    ensureCliMemoryTables(this.db);
  }

  private getStateRowOrNull(ownerActorId: string): CliMemoryStateRow | null {
    const row = this.db
      .prepare(
        "SELECT * FROM platform_cli_memory_state WHERE owner_actor_id = ?",
      )
      .get(ownerActorId) as CliMemoryStateRow | undefined;
    return row ?? null;
  }

  private ensureStateRow(ownerActorId: string): CliMemoryStateRow {
    const existing = this.getStateRowOrNull(ownerActorId);
    if (existing) {
      return existing;
    }
    const nowIso = new Date().toISOString();
    const scheduleId = `cmsched_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const nextRunAt = computeNextPulseRunIso({
      enabled: true,
      cadenceKind: "daily",
      runTimeLocal: DEFAULT_RUN_TIME_LOCAL,
      timezone: DEFAULT_TIMEZONE,
      weekday: null,
      intervalHours: null,
      cronExpr: null,
    });

    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_cli_memory_state (
           owner_actor_id, auto_connect_enabled, bootstrapped, memory_thread_id,
           memory_file_path, memory_markdown, last_pulsed_at,
           active_pulse_job_id, active_pulse_status,
           pulse_schedule_id, pulse_schedule_enabled, pulse_cadence_kind,
           pulse_run_time_local, pulse_timezone, pulse_weekday,
           pulse_interval_hours, pulse_cron_expr, pulse_preferred_cli_family,
           pulse_next_run_at, pulse_last_run_at, pending_feedback_json,
           created_at, updated_at
         ) VALUES (?, 1, 0, NULL, NULL, '', NULL, NULL, 'idle', ?, 1, 'daily', ?, ?, NULL, NULL, NULL, 'auto', ?, NULL, '[]', ?, ?)`,
      )
      .run(
        ownerActorId,
        scheduleId,
        DEFAULT_RUN_TIME_LOCAL,
        DEFAULT_TIMEZONE,
        nextRunAt,
        nowIso,
        nowIso,
      );
    const created = this.getStateRowOrNull(ownerActorId);
    if (!created) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Actor "${ownerActorId}" not found for CLI memory state.`,
      );
    }
    return created;
  }

  private listOwnedLocalOarBots(ownerActorId: string): readonly PublicActorView[] {
    const rows = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot'
           AND owner_actor_id = ?
           AND bot_engine = 'local_oar'
           AND oar_runtime_family IS NOT NULL
         ORDER BY created_at ASC`,
      )
      .all(ownerActorId) as { readonly actor_id: string }[];
    const bots: PublicActorView[] = [];
    for (const row of rows) {
      const actor = this.store.getActorById(row.actor_id);
      if (actor && actor.kind === "bot" && actor.oar_runtime_family) {
        bots.push(actor);
      }
    }
    return Object.freeze(bots);
  }

  private generateUniqueCliBotHandle(
    ownerHandle: string,
    family: OarRuntimeFamily,
  ): string {
    const ownerSlug = ownerHandle
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 8);
    const famSlug = family.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 11);
    const base = `cli_${famSlug}_${ownerSlug || "user"}`.slice(0, 26);
    if (!this.store.resolveActorByHandle(base)) {
      return base;
    }
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const bytes = randomBytes(4);
      let suffix = "";
      for (let i = 0; i < 4; i += 1) {
        suffix += alphabet[(bytes[i] ?? 0) % alphabet.length] ?? "a";
      }
      const candidate = `${base.slice(0, 26)}_${suffix}`;
      if (!this.store.resolveActorByHandle(candidate)) {
        return candidate;
      }
    }
    return `cli_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  private autoAdoptReadyClisForOwner(params: {
    readonly ownerActorId: string;
    readonly inspections: readonly ConnectionInspection[];
    readonly skipOnboardingAdvance: boolean;
  }): readonly PublicActorView[] {
    const ownerActor = this.store.getActorById(params.ownerActorId);
    if (!ownerActor || ownerActor.kind !== "human") {
      return Object.freeze([]);
    }
    const existingState = this.getStateRowOrNull(params.ownerActorId);
    if (existingState && existingState.auto_connect_enabled === 0) {
      return Object.freeze([]);
    }

    const readyEntries = extractReadyOarFamilies(params.inspections);
    if (readyEntries.length === 0) {
      return Object.freeze([]);
    }

    const adopted: PublicActorView[] = [];
    this.store.runAtomicTransaction(() => {
      for (const { family } of readyEntries) {
        const existingBot = this.db
          .prepare(
            `SELECT actor_id FROM platform_actors
             WHERE kind = 'bot'
               AND owner_actor_id = ?
               AND bot_engine = 'local_oar'
               AND oar_runtime_family = ?
             LIMIT 1`,
          )
          .get(params.ownerActorId, family) as
          | { readonly actor_id: string }
          | undefined;
        if (existingBot) {
          continue;
        }
        const catalog = resolveOarRuntimeCatalogEntry(family);
        const shortName = catalog?.shortName ?? family;
        const fullName = catalog?.displayName ?? family;
        const handle = this.generateUniqueCliBotHandle(
          ownerActor.handle,
          family,
        );
        const created = this.store.createBotActor({
          ownerActorId: params.ownerActorId,
          handle,
          displayName: `${shortName} 本机助手`,
          roleTitle: `本机 ${shortName} Agent CLI 记忆与执行助手`,
          bio: `已自动直连本机 ${fullName}，支持检索本机 CLI 记忆、发现显性与潜在需求、维护 ${BOTCAMP_MEMORY_FILENAME} 及定时执行任务。`,
          systemPrompt: `你是直连本机 ${fullName} 的灵犀记忆与执行助手。请使用本机 CLI 自身能力检索记忆、发现显性与潜在需求，并严谨维护 ${BOTCAMP_MEMORY_FILENAME}，绝不读取或泄露任何密钥与凭据。`,
          botEngine: "local_oar",
          oarRuntimeFamily: family,
          defaultPermissionProfile: "managed_workspace",
          skipOnboardingAdvance: params.skipOnboardingAdvance,
        });
        adopted.push(created);
      }
    });

    if (adopted.length > 0 && existingState?.memory_thread_id) {
      this.ensureBotsInMemoryThread(
        existingState.memory_thread_id,
        adopted.map((b) => b.actor_id),
      );
    }

    for (const bot of adopted) {
      this.events.publish({
        type: "profile.updated",
        actorHandle: bot.handle,
        targetActorIds: Object.freeze([params.ownerActorId]),
        payload: Object.freeze({ kind: "bot_created", actor: bot }),
      });
    }

    return Object.freeze(adopted);
  }

  private ensureBotsInMemoryThread(
    threadId: string,
    botActorIds: readonly string[],
  ): void {
    if (botActorIds.length === 0) {
      return;
    }
    const nowIso = new Date().toISOString();
    this.store.runAtomicTransaction(() => {
      const threadRow = this.db
        .prepare("SELECT thread_id FROM im_threads WHERE thread_id = ?")
        .get(threadId) as { readonly thread_id: string } | undefined;
      if (!threadRow) {
        return;
      }
      const stmt = this.db.prepare(
        `INSERT OR IGNORE INTO im_members (
           thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at
         ) VALUES (?, ?, 'member', 0, 0, 0, ?)`,
      );
      for (const botId of botActorIds) {
        stmt.run(threadId, botId, nowIso);
      }
    });
  }

  private ensureCallbackThread(
    ownerActorId: string,
    bots: readonly PublicActorView[],
  ): string {
    const state = this.ensureStateRow(ownerActorId);
    if (state.memory_thread_id) {
      const exists = this.db
        .prepare(
          `SELECT t.thread_id
           FROM im_threads t
           INNER JOIN im_members m ON m.thread_id = t.thread_id
           WHERE t.thread_id = ? AND m.actor_id = ?`,
        )
        .get(state.memory_thread_id, ownerActorId) as
        | { readonly thread_id: string }
        | undefined;
      if (exists) {
        this.ensureBotsInMemoryThread(
          exists.thread_id,
          bots.map((b) => b.actor_id),
        );
        return exists.thread_id;
      }
    }

    const created = this.store.createGroupThread({
      creatorActorId: ownerActorId,
      title: CLI_MEMORY_CALLBACK_THREAD_TITLE,
      description: `BotCamp 灵犀记忆回传与互动频道：由本机已连接的 Agent CLI 自主检索记忆、发现显性与潜在需求并维护 ${BOTCAMP_MEMORY_FILENAME}。`,
      memberHandles: bots.map((b) => b.handle),
      avatarEmoji: "🧠",
      avatarHue: 245,
    });
    this.store.updateThreadPreferences({
      threadId: created.thread.thread_id,
      actorId: ownerActorId,
      pinned: true,
    });
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET memory_thread_id = ?, updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(created.thread.thread_id, nowIso, ownerActorId);

    this.events.publish({
      type: "im.thread.updated",
      actorHandle: null,
      targetActorIds: Object.freeze([ownerActorId]),
      payload: Object.freeze({
        thread_id: created.thread.thread_id,
        reason: "cli_memory_thread_created",
      }),
    });

    return created.thread.thread_id;
  }

  private buildConnectedCliViews(
    ownerActorId: string,
  ): readonly CliConnectedRuntimeBotView[] {
    const live = this.getLiveRunnerStatus(ownerActorId);
    const ownedBots = this.listOwnedLocalOarBots(ownerActorId);
    const inspectionByFamily = new Map<OarRuntimeFamily, ConnectionInspection>();
    for (const insp of live.inspections) {
      const fam =
        parseOarFamilyFromConnectorId(insp.connector_id) ??
        resolveOarRuntimeCatalogEntry(insp.connector_id)?.family ??
        null;
      if (fam !== null && !inspectionByFamily.has(fam)) {
        inspectionByFamily.set(fam, insp);
      }
    }

    const catalogOrder = new Map<OarRuntimeFamily, number>(
      OAR_RUNTIME_CATALOG.map((entry, index) => [entry.family, index]),
    );

    const views: CliConnectedRuntimeBotView[] = [];
    for (const bot of ownedBots) {
      if (!bot.oar_runtime_family) {
        continue;
      }
      const fam = bot.oar_runtime_family;
      const insp = inspectionByFamily.get(fam);
      const ready =
        live.runnerOnline &&
        insp !== undefined &&
        insp.state === "available" &&
        insp.authenticated === true;
      views.push(
        Object.freeze({
          bot_actor_id: bot.actor_id,
          bot_handle: bot.handle,
          display_name: bot.display_name,
          oar_runtime_family: fam,
          connector_id: bot.connector_id ?? connectorIdForOarFamily(fam),
          ready,
          state: !live.runnerOnline
            ? "offline"
            : (insp?.state ?? "disconnected"),
          runtime_version: insp?.runtime_version ?? null,
        }),
      );
    }

    views.sort((a, b) => {
      if (a.ready !== b.ready) {
        return a.ready ? -1 : 1;
      }
      const orderA = catalogOrder.get(a.oar_runtime_family) ?? 999;
      const orderB = catalogOrder.get(b.oar_runtime_family) ?? 999;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return a.bot_handle.localeCompare(b.bot_handle);
    });

    return Object.freeze(views);
  }

  private resolveTargetReadyCliBot(params: {
    readonly ownerActorId: string;
    readonly requestedFamily?: string | null;
    readonly preferredFamily?: string | null;
  }): {
    readonly bot: PublicActorView;
    readonly family: OarRuntimeFamily;
    readonly connectedClis: readonly CliConnectedRuntimeBotView[];
  } | null {
    const connectedClis = this.buildConnectedCliViews(params.ownerActorId);
    const readyClis = connectedClis.filter((c) => c.ready);
    if (readyClis.length === 0) {
      return null;
    }

    const requested = params.requestedFamily?.trim().toLowerCase() ?? "";
    if (requested.length > 0 && requested !== "auto") {
      if (!isOarRuntimeFamily(requested)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported cli_family "${params.requestedFamily}".`,
        );
      }
      const matched = readyClis.find((c) => c.oar_runtime_family === requested);
      if (!matched) {
        return null;
      }
      const bot = this.store.getActorById(matched.bot_actor_id);
      return bot
        ? { bot, family: matched.oar_runtime_family, connectedClis }
        : null;
    }

    const preferred = params.preferredFamily?.trim().toLowerCase() ?? "";
    if (preferred.length > 0 && preferred !== "auto") {
      const preferredMatch = readyClis.find(
        (c) => c.oar_runtime_family === preferred,
      );
      if (preferredMatch) {
        const bot = this.store.getActorById(preferredMatch.bot_actor_id);
        if (bot) {
          return {
            bot,
            family: preferredMatch.oar_runtime_family,
            connectedClis,
          };
        }
      }
    }

    const primary = readyClis[0];
    if (!primary) {
      return null;
    }
    const primaryBot = this.store.getActorById(primary.bot_actor_id);
    return primaryBot
      ? { bot: primaryBot, family: primary.oar_runtime_family, connectedClis }
      : null;
  }

  private listIntentsForOwner(
    ownerActorId: string,
  ): readonly CliDiscoveredIntent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM platform_cli_memory_intents
         WHERE owner_actor_id = ?
         ORDER BY
           CASE status
             WHEN 'new' THEN 0
             WHEN 'active' THEN 1
             WHEN 'scheduled' THEN 2
             WHEN 'completed' THEN 3
             WHEN 'dismissed' THEN 4
             ELSE 5
           END ASC,
           CASE priority
             WHEN 'high' THEN 0
             WHEN 'medium' THEN 1
             WHEN 'low' THEN 2
             ELSE 3
           END ASC,
           updated_at DESC`,
      )
      .all(ownerActorId) as unknown as CliMemoryIntentRow[];
    return Object.freeze(rows.map(mapIntentRow));
  }

  private reconcileActivePulseStatus(
    state: CliMemoryStateRow,
  ): CliMemoryActivePulseStatus {
    if (!state.active_pulse_job_id) {
      return state.active_pulse_status;
    }
    const job = this.store.getRunnerBotJobOrNull(state.active_pulse_job_id);
    if (!job) {
      return state.active_pulse_status;
    }
    if (job.status === "queued") {
      return "queued";
    }
    if (
      job.status === "claimed" ||
      job.status === "running" ||
      job.status === "stop_requested"
    ) {
      return "running";
    }
    if (job.status === "completed") {
      return "completed";
    }
    if (job.status === "failed") {
      return "failed";
    }
    return "idle";
  }

  getOverview(ownerActorId: string): CliMemoryOverviewResponse {
    const state = this.ensureStateRow(ownerActorId);
    const connectedClis = this.buildConnectedCliViews(ownerActorId);
    const intents = this.listIntentsForOwner(ownerActorId);
    const activeIntents = intents.filter((i) => i.status !== "dismissed");
    const explicitCount = activeIntents.filter(
      (i) => i.kind === "explicit",
    ).length;
    const latentCount = activeIntents.filter((i) => i.kind === "latent").length;
    const scheduledCount = activeIntents.filter(
      (i) => i.status === "scheduled",
    ).length;

    const effectivePulseStatus = this.reconcileActivePulseStatus(state);

    return Object.freeze({
      auto_connect_enabled: state.auto_connect_enabled === 1,
      bootstrapped: state.bootstrapped === 1,
      memory_thread_id: state.memory_thread_id,
      memory_filename: BOTCAMP_MEMORY_FILENAME,
      memory_file_path: state.memory_file_path,
      memory_markdown: state.memory_markdown,
      last_pulsed_at: state.last_pulsed_at,
      active_pulse_job_id: state.active_pulse_job_id,
      active_pulse_status: effectivePulseStatus,
      connected_clis: connectedClis,
      pulse_schedule: Object.freeze({
        schedule_id: state.pulse_schedule_id,
        enabled: state.pulse_schedule_enabled === 1,
        cadence_kind: state.pulse_cadence_kind,
        run_time_local: state.pulse_run_time_local,
        timezone: state.pulse_timezone,
        weekday: state.pulse_weekday,
        interval_hours: state.pulse_interval_hours,
        cron_expr: state.pulse_cron_expr,
        preferred_cli_family: state.pulse_preferred_cli_family,
        next_run_at:
          state.pulse_schedule_enabled === 1 ? state.pulse_next_run_at : null,
        last_run_at: state.pulse_last_run_at,
      }),
      intents,
      counts: Object.freeze({
        total: explicitCount + latentCount,
        explicit_count: explicitCount,
        latent_count: latentCount,
        scheduled_count: scheduledCount,
      }),
    });
  }

  private publishMemoryUpdatedEvent(params: {
    readonly ownerActorId: string;
    readonly reason: string;
    readonly actorHandle?: string | null;
    readonly jobId?: string | null;
    readonly overview?: CliMemoryOverviewResponse;
  }): void {
    const overview = params.overview ?? this.getOverview(params.ownerActorId);
    this.events.publish({
      type: "cli.memory.updated",
      actorHandle: params.actorHandle ?? null,
      targetActorIds: Object.freeze([params.ownerActorId]),
      payload: Object.freeze({
        reason: params.reason,
        ...(params.jobId !== undefined ? { job_id: params.jobId } : {}),
        overview,
      }),
    });
  }

  onRunnerHeartbeat(params: {
    readonly ownerActorId: string;
    readonly inspections: readonly ConnectionInspection[];
  }): { readonly autoAdoptedBots: readonly PublicActorView[] } {
    const autoAdoptedBots = this.autoAdoptReadyClisForOwner({
      ownerActorId: params.ownerActorId,
      inspections: params.inspections,
      skipOnboardingAdvance: true,
    });
    if (autoAdoptedBots.length > 0) {
      this.publishMemoryUpdatedEvent({
        ownerActorId: params.ownerActorId,
        reason: "cli_auto_connected",
        actorHandle: autoAdoptedBots[0]?.handle ?? null,
      });
    }
    return Object.freeze({ autoAdoptedBots });
  }

  private enqueueMemoryPulseInternal(params: {
    readonly ownerActorId: string;
    readonly targetBot: PublicActorView;
    readonly family: OarRuntimeFamily;
    readonly mode: CliMemoryPulseMode;
    readonly feedbackText?: string;
    readonly markBootstrapped?: boolean;
  }): RunnerBotJobView {
    const state = this.ensureStateRow(params.ownerActorId);
    const ownedBots = this.listOwnedLocalOarBots(params.ownerActorId);
    const threadId = this.ensureCallbackThread(params.ownerActorId, ownedBots);

    const existingIntents = this.listIntentsForOwner(params.ownerActorId);
    const dismissedIds = existingIntents
      .filter((i) => i.status === "dismissed")
      .map((i) => i.intent_id);
    const completedIds = existingIntents
      .filter((i) => i.status === "completed")
      .map((i) => i.intent_id);

    const pendingFeedback = safeJsonParse<string[]>(
      state.pending_feedback_json,
      [],
    ).filter((item): item is string => typeof item === "string" && item.trim().length > 0);

    const feedbackParts: string[] = [...pendingFeedback];
    if (params.feedbackText && params.feedbackText.trim().length > 0) {
      feedbackParts.push(params.feedbackText.trim());
    }
    const mergedFeedback =
      feedbackParts.length > 0
        ? sanitizeText(feedbackParts.join("\n\n"), 4000)
        : undefined;

    const effectiveMode: CliMemoryPulseMode =
      mergedFeedback !== undefined ? "feedback" : params.mode;

    const connectedFamilies = [
      ...new Set(
        ownedBots
          .map((b) => b.oar_runtime_family)
          .filter((f): f is OarRuntimeFamily => Boolean(f)),
      ),
    ];

    const payloadObj: CliMemoryPulseJobPayload = {
      pulse_mode: effectiveMode,
      ...(state.memory_markdown.trim().length > 0
        ? { existing_memory_markdown: state.memory_markdown }
        : {}),
      ...(mergedFeedback !== undefined
        ? { user_feedback_text: mergedFeedback }
        : {}),
      ...(connectedFamilies.length > 0
        ? { connected_cli_families: connectedFamilies }
        : {}),
      ...(dismissedIds.length > 0
        ? { dismissed_intent_ids: dismissedIds }
        : {}),
      ...(completedIds.length > 0
        ? { completed_intent_ids: completedIds }
        : {}),
    };

    const prompt = buildDefaultPulsePrompt({
      mode: effectiveMode,
      family: params.family,
      ...(mergedFeedback !== undefined ? { feedbackText: mergedFeedback } : {}),
    });

    const job = this.store.enqueueRunnerBotJob({
      jobKind: "memory_pulse",
      threadId,
      botActorId: params.targetBot.actor_id,
      botHandle: params.targetBot.handle,
      oarRuntimeFamily: params.family,
      permissionProfile: "managed_workspace",
      prompt,
      memoryPulsePayloadJson: JSON.stringify(payloadObj),
      ownerActorId: params.ownerActorId,
    });

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET bootstrapped = CASE WHEN ? = 1 THEN 1 ELSE bootstrapped END,
             memory_thread_id = ?,
             active_pulse_job_id = ?,
             active_pulse_status = 'queued',
             pending_feedback_json = '[]',
             updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(
        params.markBootstrapped ? 1 : 0,
        threadId,
        job.job_id,
        nowIso,
        params.ownerActorId,
      );

    return job;
  }

  bootstrap(params: {
    readonly ownerActorId: string;
    readonly forcePulse?: boolean;
    readonly cliFamily?: string;
  }): CliMemoryBootstrapResult {
    const state = this.ensureStateRow(params.ownerActorId);
    const live = this.getLiveRunnerStatus(params.ownerActorId);
    const autoAdoptedBots = live.runnerOnline
      ? this.autoAdoptReadyClisForOwner({
          ownerActorId: params.ownerActorId,
          inspections: live.inspections,
          skipOnboardingAdvance: false,
        })
      : Object.freeze([]);

    const ownedBots = this.listOwnedLocalOarBots(params.ownerActorId);
    if (ownedBots.length > 0 || state.memory_thread_id !== null) {
      this.ensureCallbackThread(params.ownerActorId, ownedBots);
    }

    const refreshedState = this.ensureStateRow(params.ownerActorId);
    const currentStatus = this.reconcileActivePulseStatus(refreshedState);
    const hasInflightPulse =
      currentStatus === "queued" || currentStatus === "running";

    let pulseEnqueued = false;
    let jobId: string | null = null;
    const shouldPulse =
      (refreshedState.bootstrapped === 0 && !hasInflightPulse) ||
      params.forcePulse === true;

    if (shouldPulse && live.runnerOnline) {
      const target = this.resolveTargetReadyCliBot({
        ownerActorId: params.ownerActorId,
        ...(params.cliFamily !== undefined
          ? { requestedFamily: params.cliFamily }
          : {}),
        preferredFamily: refreshedState.pulse_preferred_cli_family,
      });
      if (target) {
        const job = this.enqueueMemoryPulseInternal({
          ownerActorId: params.ownerActorId,
          targetBot: target.bot,
          family: target.family,
          mode: "discover",
          markBootstrapped: true,
        });
        pulseEnqueued = true;
        jobId = job.job_id;
      }
    }

    const overview = this.getOverview(params.ownerActorId);
    if (autoAdoptedBots.length > 0 || pulseEnqueued) {
      this.publishMemoryUpdatedEvent({
        ownerActorId: params.ownerActorId,
        reason: pulseEnqueued ? "bootstrap_pulse_enqueued" : "bootstrap_synced",
        jobId,
        overview,
      });
    }

    return Object.freeze({
      auto_adopted_bots: autoAdoptedBots,
      pulse_enqueued: pulseEnqueued,
      job_id: jobId,
      overview,
    });
  }

  enqueuePulse(params: {
    readonly ownerActorId: string;
    readonly mode?: CliMemoryPulseMode;
    readonly feedbackText?: string;
    readonly cliFamily?: string;
  }): CliMemoryPulseEnqueueResult {
    const mode: CliMemoryPulseMode =
      params.mode === "feedback" ? "feedback" : "discover";
    if (
      params.mode !== undefined &&
      params.mode !== "discover" &&
      params.mode !== "feedback"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid pulse mode "${String(params.mode)}": expected "discover" or "feedback".`,
      );
    }

    const state = this.ensureStateRow(params.ownerActorId);
    const live = this.getLiveRunnerStatus(params.ownerActorId);
    if (live.runnerOnline) {
      this.autoAdoptReadyClisForOwner({
        ownerActorId: params.ownerActorId,
        inspections: live.inspections,
        skipOnboardingAdvance: true,
      });
    }

    const target = this.resolveTargetReadyCliBot({
      ownerActorId: params.ownerActorId,
      ...(params.cliFamily !== undefined
        ? { requestedFamily: params.cliFamily }
        : {}),
      preferredFamily: state.pulse_preferred_cli_family,
    });

    if (!live.runnerOnline || !target) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        params.cliFamily
          ? `本机 ${params.cliFamily} CLI 当前未就绪或 Runner 离线，无法发起记忆检索脉冲。`
          : "本机 Runner 当前离线或暂无已登录的 Agent CLI，无法立即发起记忆检索脉冲。",
      );
    }

    const job = this.enqueueMemoryPulseInternal({
      ownerActorId: params.ownerActorId,
      targetBot: target.bot,
      family: target.family,
      mode,
      ...(params.feedbackText !== undefined
        ? { feedbackText: params.feedbackText }
        : {}),
      markBootstrapped: true,
    });

    const overview = this.getOverview(params.ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId: params.ownerActorId,
      reason: "pulse_enqueued",
      actorHandle: target.bot.handle,
      jobId: job.job_id,
      overview,
    });

    return Object.freeze({
      job_id: job.job_id,
      pulse_status: overview.active_pulse_status,
      overview,
    });
  }

  updatePulseSchedule(params: {
    readonly ownerActorId: string;
    readonly enabled?: boolean;
    readonly cadenceKind?: CliMemoryCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly cronExpr?: string | null;
    readonly preferredCliFamily?: string;
    readonly autoConnectEnabled?: boolean;
  }): { readonly overview: CliMemoryOverviewResponse } {
    const existing = this.ensureStateRow(params.ownerActorId);

    const nextEnabled =
      params.enabled !== undefined
        ? params.enabled
        : existing.pulse_schedule_enabled === 1;
    const nextAutoConnect =
      params.autoConnectEnabled !== undefined
        ? params.autoConnectEnabled
        : existing.auto_connect_enabled === 1;

    const nextCadence: CliMemoryCadenceKind =
      params.cadenceKind !== undefined
        ? validateCadenceKind(params.cadenceKind)
        : existing.pulse_cadence_kind;

    const nextRunTimeLocal =
      params.runTimeLocal !== undefined
        ? validateRunTimeLocal(params.runTimeLocal)
        : existing.pulse_run_time_local;

    const nextTimezone =
      params.timezone !== undefined
        ? validateTimezone(params.timezone)
        : existing.pulse_timezone;

    let nextWeekday: number | null = existing.pulse_weekday;
    if (params.weekday !== undefined) {
      nextWeekday =
        params.weekday === null ? null : validateWeekday(params.weekday);
    }
    if (nextCadence === "weekly" && nextWeekday === null) {
      nextWeekday = 1;
    } else if (nextCadence !== "weekly") {
      nextWeekday = null;
    }

    let nextIntervalHours: number | null = existing.pulse_interval_hours;
    if (params.intervalHours !== undefined) {
      nextIntervalHours =
        params.intervalHours === null
          ? null
          : validateIntervalHours(params.intervalHours);
    }
    if (nextCadence === "interval" && nextIntervalHours === null) {
      nextIntervalHours = 6;
    } else if (nextCadence !== "interval") {
      nextIntervalHours = null;
    }

    let nextCronExpr: string | null = existing.pulse_cron_expr;
    if (params.cronExpr !== undefined) {
      if (params.cronExpr === null) {
        nextCronExpr = null;
      } else {
        const cleaned = params.cronExpr.trim();
        if (cleaned.length === 0) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid "cron_expr": expected a non-empty 5-field cron expression or null.',
          );
        }
        parseAndValidateCronExpr(cleaned);
        nextCronExpr = cleaned;
      }
    }
    if (nextCadence === "cron") {
      if (!nextCronExpr) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Cron cadence requires a valid 5-field "cron_expr".',
        );
      }
      parseAndValidateCronExpr(nextCronExpr);
    } else {
      nextCronExpr = null;
    }

    let nextPreferredCli = existing.pulse_preferred_cli_family;
    if (params.preferredCliFamily !== undefined) {
      const cleaned = params.preferredCliFamily.trim().toLowerCase();
      if (cleaned !== "auto" && !isOarRuntimeFamily(cleaned)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid preferred_cli_family "${params.preferredCliFamily}": expected "auto" or a supported CLI family.`,
        );
      }
      nextPreferredCli = cleaned;
    }

    const nextRunAt = computeNextPulseRunIso({
      enabled: nextEnabled,
      cadenceKind: nextCadence,
      runTimeLocal: nextRunTimeLocal,
      timezone: nextTimezone,
      weekday: nextWeekday,
      intervalHours: nextIntervalHours,
      cronExpr: nextCronExpr,
    });

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET auto_connect_enabled = ?,
             pulse_schedule_enabled = ?,
             pulse_cadence_kind = ?,
             pulse_run_time_local = ?,
             pulse_timezone = ?,
             pulse_weekday = ?,
             pulse_interval_hours = ?,
             pulse_cron_expr = ?,
             pulse_preferred_cli_family = ?,
             pulse_next_run_at = ?,
             updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(
        nextAutoConnect ? 1 : 0,
        nextEnabled ? 1 : 0,
        nextCadence,
        nextRunTimeLocal,
        nextTimezone,
        nextWeekday,
        nextIntervalHours,
        nextCronExpr,
        nextPreferredCli,
        nextRunAt,
        nowIso,
        params.ownerActorId,
      );

    const overview = this.getOverview(params.ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId: params.ownerActorId,
      reason: "pulse_schedule_updated",
      overview,
    });

    return Object.freeze({ overview });
  }

  private syncStoredMemoryMarkdownIndex(
    ownerActorId: string,
    sourceCliFamily?: string,
  ): void {
    const state = this.ensureStateRow(ownerActorId);
    const intents = this.listIntentsForOwner(ownerActorId);
    const nowIso = new Date().toISOString();
    const resolvedFamily =
      sourceCliFamily ??
      intents[0]?.source_cli_family ??
      (state.pulse_preferred_cli_family !== "auto"
        ? state.pulse_preferred_cli_family
        : "codex");

    const updatedMarkdown = serializeBotcampMemoryMarkdown({
      bodyMarkdown: state.memory_markdown,
      intents,
      updatedAt: nowIso,
      sourceCliFamily: resolvedFamily,
    });

    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET memory_markdown = ?, updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(updatedMarkdown, nowIso, ownerActorId);
  }

  updateIntent(params: {
    readonly ownerActorId: string;
    readonly intentId: string;
    readonly status?: CliIntentStatus;
    readonly title?: string;
    readonly summary?: string;
    readonly suggestedPrompt?: string;
    readonly syncViaCli?: boolean;
  }): {
    readonly intent: CliDiscoveredIntent;
    readonly overview: CliMemoryOverviewResponse;
    readonly cli_sync_job_id?: string | null;
  } {
    const trimmedId = params.intentId.trim();
    const existingRow = this.db
      .prepare(
        `SELECT * FROM platform_cli_memory_intents
         WHERE owner_actor_id = ? AND intent_id = ?`,
      )
      .get(params.ownerActorId, trimmedId) as CliMemoryIntentRow | undefined;
    if (!existingRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `CLI memory intent "${params.intentId}" not found.`,
      );
    }

    if (
      params.status !== undefined &&
      !VALID_INTENT_STATUSES.has(params.status)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid intent status "${String(params.status)}".`,
      );
    }

    const nextStatus = params.status ?? existingRow.status;
    const nextTitle =
      params.title !== undefined
        ? sanitizeText(params.title, 160)
        : existingRow.title;
    if (nextTitle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Intent "title" cannot be empty.',
      );
    }
    const nextSummary =
      params.summary !== undefined
        ? sanitizeText(params.summary, 800)
        : existingRow.summary;
    const nextSuggestedPrompt =
      params.suggestedPrompt !== undefined
        ? sanitizeText(params.suggestedPrompt, 2000)
        : existingRow.suggested_prompt;

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_intents
         SET status = ?, title = ?, summary = ?, suggested_prompt = ?, updated_at = ?
         WHERE owner_actor_id = ? AND intent_id = ?`,
      )
      .run(
        nextStatus,
        nextTitle,
        nextSummary,
        nextSuggestedPrompt,
        nowIso,
        params.ownerActorId,
        trimmedId,
      );

    // If user marks a scheduled need completed or dismissed, pause its linked schedule safely
    if (
      (nextStatus === "completed" || nextStatus === "dismissed") &&
      existingRow.linked_schedule_id !== null
    ) {
      try {
        this.store.updateBotSchedule({
          scheduleId: existingRow.linked_schedule_id,
          ownerActorId: params.ownerActorId,
          status: "paused",
        });
      } catch {
        // Linked schedule may have already been deleted
      }
    }

    this.syncStoredMemoryMarkdownIndex(
      params.ownerActorId,
      existingRow.source_cli_family,
    );

    let cliSyncJobId: string | null = null;
    if (params.syncViaCli === true) {
      const live = this.getLiveRunnerStatus(params.ownerActorId);
      if (live.runnerOnline) {
        const target = this.resolveTargetReadyCliBot({
          ownerActorId: params.ownerActorId,
          preferredFamily: existingRow.source_cli_family,
        });
        if (target) {
          const syncFeedback = `用户在 BotCamp 中更新了需求「${nextTitle}」（intent_id=${trimmedId}）的状态为「${nextStatus}」${nextSummary ? `，摘要：${nextSummary}` : ""}。请同步更新磁盘上的 ${BOTCAMP_MEMORY_FILENAME}。`;
          const job = this.enqueueMemoryPulseInternal({
            ownerActorId: params.ownerActorId,
            targetBot: target.bot,
            family: target.family,
            mode: "feedback",
            feedbackText: syncFeedback,
          });
          cliSyncJobId = job.job_id;
        }
      }
    }

    const updatedRow = this.db
      .prepare(
        `SELECT * FROM platform_cli_memory_intents
         WHERE owner_actor_id = ? AND intent_id = ?`,
      )
      .get(params.ownerActorId, trimmedId) as unknown as
      | CliMemoryIntentRow
      | undefined;
    if (!updatedRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `CLI memory intent "${params.intentId}" not found.`,
      );
    }
    const intent = mapIntentRow(updatedRow);
    const overview = this.getOverview(params.ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId: params.ownerActorId,
      reason: "intent_updated",
      jobId: cliSyncJobId,
      overview,
    });

    return Object.freeze({
      intent,
      overview,
      ...(params.syncViaCli === true ? { cli_sync_job_id: cliSyncJobId } : {}),
    });
  }

  private resolveBotForIntentScheduling(params: {
    readonly ownerActorId: string;
    readonly botHandle?: string;
    readonly cliFamily?: string;
    readonly sourceCliFamily: string;
  }): PublicActorView {
    if (params.botHandle && params.botHandle.trim().length > 0) {
      const explicitBot = this.store.resolveActorByHandle(params.botHandle);
      if (!explicitBot || explicitBot.kind !== "bot") {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Bot "@${params.botHandle}" not found.`,
        );
      }
      const botOwner = this.store.getBotOwnerActorId(explicitBot.actor_id);
      if (botOwner !== null && botOwner !== params.ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "无权将他人的助手绑定到定时任务。",
        );
      }
      return explicitBot;
    }

    const live = this.getLiveRunnerStatus(params.ownerActorId);
    if (live.runnerOnline) {
      this.autoAdoptReadyClisForOwner({
        ownerActorId: params.ownerActorId,
        inspections: live.inspections,
        skipOnboardingAdvance: true,
      });
    }

    const ownedOarBots = this.listOwnedLocalOarBots(params.ownerActorId);
    if (params.cliFamily && params.cliFamily.trim().length > 0) {
      const fam = params.cliFamily.trim().toLowerCase();
      if (!isOarRuntimeFamily(fam)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Unsupported cli_family "${params.cliFamily}".`,
        );
      }
      const exact = ownedOarBots.find((b) => b.oar_runtime_family === fam);
      if (exact) {
        return exact;
      }
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        `尚未连接本机 ${fam} CLI 助手，请先启动 Runner 并登录该 CLI。`,
      );
    }

    const connectedViews = this.buildConnectedCliViews(params.ownerActorId);
    const readySource = connectedViews.find(
      (c) => c.ready && c.oar_runtime_family === params.sourceCliFamily,
    );
    if (readySource) {
      const bot = this.store.getActorById(readySource.bot_actor_id);
      if (bot) {
        return bot;
      }
    }
    const anySource = ownedOarBots.find(
      (b) => b.oar_runtime_family === params.sourceCliFamily,
    );
    if (anySource) {
      return anySource;
    }
    const firstReady = connectedViews.find((c) => c.ready);
    if (firstReady) {
      const bot = this.store.getActorById(firstReady.bot_actor_id);
      if (bot) {
        return bot;
      }
    }
    if (ownedOarBots[0]) {
      return ownedOarBots[0];
    }

    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      409,
      "暂无已连接的本机 Agent CLI 助手，请先启动本机 Runner 自动连接 CLI 后再开启定时任务。",
    );
  }

  private scheduleSingleIntentCore(params: {
    readonly ownerActorId: string;
    readonly intentRow: CliMemoryIntentRow;
    readonly cadenceKind?: CliMemoryCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly cronExpr?: string | null;
    readonly cliFamily?: string;
    readonly botHandle?: string;
    readonly title?: string;
    readonly instruction?: string;
    readonly precheckMode?: BotSchedulePrecheckMode;
    readonly enabled?: boolean;
  }): BotScheduleView {
    const state = this.ensureStateRow(params.ownerActorId);
    const bot = this.resolveBotForIntentScheduling({
      ownerActorId: params.ownerActorId,
      ...(params.botHandle !== undefined ? { botHandle: params.botHandle } : {}),
      ...(params.cliFamily !== undefined ? { cliFamily: params.cliFamily } : {}),
      sourceCliFamily: params.intentRow.source_cli_family,
    });

    const ownedBots = this.listOwnedLocalOarBots(params.ownerActorId);
    const threadId = this.ensureCallbackThread(params.ownerActorId, [
      ...ownedBots,
      bot,
    ]);

    const cadenceKind: CliMemoryCadenceKind =
      params.cadenceKind !== undefined
        ? validateCadenceKind(params.cadenceKind)
        : params.intentRow.recommended_cadence;
    const runTimeLocal =
      params.runTimeLocal !== undefined
        ? validateRunTimeLocal(params.runTimeLocal)
        : params.intentRow.recommended_run_time_local || DEFAULT_RUN_TIME_LOCAL;
    const timezone =
      params.timezone !== undefined
        ? validateTimezone(params.timezone)
        : state.pulse_timezone || DEFAULT_TIMEZONE;
    const weekday = params.weekday !== undefined ? params.weekday : null;
    const intervalHours =
      params.intervalHours !== undefined ? params.intervalHours : null;
    const cronExpr = params.cronExpr !== undefined ? params.cronExpr : null;

    const timing = buildBotScheduleTimingParams({
      cadenceKind,
      runTimeLocal,
      timezone,
      weekday,
      intervalHours,
      cronExpr,
    });

    const title = (params.title?.trim() || params.intentRow.title).slice(
      0,
      120,
    );
    const instruction = (
      params.instruction?.trim() ||
      params.intentRow.suggested_prompt.trim() ||
      params.intentRow.summary.trim() ||
      params.intentRow.title
    ).slice(0, 2000);
    const precheckMode: BotSchedulePrecheckMode =
      params.precheckMode ?? "always_run";
    const enabled = params.enabled !== false;

    const existingSchedule =
      params.intentRow.linked_schedule_id !== null
        ? this.store.getBotScheduleOrNull(
            params.intentRow.linked_schedule_id,
            params.ownerActorId,
          )
        : null;

    let schedule: BotScheduleView;
    if (existingSchedule) {
      schedule = this.store.updateBotSchedule({
        scheduleId: existingSchedule.schedule_id,
        ownerActorId: params.ownerActorId,
        status: enabled ? "active" : "paused",
        title,
        instruction,
        precheckMode,
        timezone: timing.timezone,
        ...(timing.cadenceKind !== undefined
          ? { cadenceKind: timing.cadenceKind }
          : {}),
        ...(timing.runTimeLocal !== undefined
          ? { runTimeLocal: timing.runTimeLocal }
          : {}),
        ...(timing.weekday !== undefined ? { weekday: timing.weekday } : {}),
        ...(timing.intervalHours !== undefined
          ? { intervalHours: timing.intervalHours }
          : {}),
        ...(timing.cronExpr !== undefined ? { cronExpr: timing.cronExpr } : {}),
      });
    } else {
      schedule = this.store.createBotSchedule({
        ownerActorId: params.ownerActorId,
        botHandle: bot.handle,
        targetThreadId: threadId,
        title,
        instruction,
        precheckMode,
        quietWhenEmpty: false,
        activateImmediately: enabled,
        enabled,
        timezone: timing.timezone,
        ...(timing.cadenceKind !== undefined
          ? { cadenceKind: timing.cadenceKind }
          : {}),
        ...(timing.runTimeLocal !== undefined
          ? { runTimeLocal: timing.runTimeLocal }
          : {}),
        ...(timing.weekday !== undefined ? { weekday: timing.weekday } : {}),
        ...(timing.intervalHours !== undefined
          ? { intervalHours: timing.intervalHours }
          : {}),
        ...(timing.cronExpr !== undefined ? { cronExpr: timing.cronExpr } : {}),
      });
    }

    const nowIso = new Date().toISOString();
    const nextIntentStatus: CliIntentStatus = enabled ? "scheduled" : "active";
    this.db
      .prepare(
        `UPDATE platform_cli_memory_intents
         SET linked_schedule_id = ?, status = ?, updated_at = ?
         WHERE owner_actor_id = ? AND intent_id = ?`,
      )
      .run(
        schedule.schedule_id,
        nextIntentStatus,
        nowIso,
        params.ownerActorId,
        params.intentRow.intent_id,
      );

    return schedule;
  }

  scheduleIntent(params: {
    readonly ownerActorId: string;
    readonly intentId: string;
    readonly cadenceKind?: CliMemoryCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly cronExpr?: string | null;
    readonly cliFamily?: string;
    readonly botHandle?: string;
    readonly title?: string;
    readonly instruction?: string;
    readonly precheckMode?: BotSchedulePrecheckMode;
    readonly enabled?: boolean;
  }): CliMemoryIntentScheduleResult {
    const trimmedId = params.intentId.trim();
    const intentRow = this.db
      .prepare(
        `SELECT * FROM platform_cli_memory_intents
         WHERE owner_actor_id = ? AND intent_id = ?`,
      )
      .get(params.ownerActorId, trimmedId) as CliMemoryIntentRow | undefined;
    if (!intentRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `CLI memory intent "${params.intentId}" not found.`,
      );
    }

    const schedule = this.scheduleSingleIntentCore({
      ownerActorId: params.ownerActorId,
      intentRow,
      ...(params.cadenceKind !== undefined
        ? { cadenceKind: params.cadenceKind }
        : {}),
      ...(params.runTimeLocal !== undefined
        ? { runTimeLocal: params.runTimeLocal }
        : {}),
      ...(params.timezone !== undefined ? { timezone: params.timezone } : {}),
      ...(params.weekday !== undefined ? { weekday: params.weekday } : {}),
      ...(params.intervalHours !== undefined
        ? { intervalHours: params.intervalHours }
        : {}),
      ...(params.cronExpr !== undefined ? { cronExpr: params.cronExpr } : {}),
      ...(params.cliFamily !== undefined ? { cliFamily: params.cliFamily } : {}),
      ...(params.botHandle !== undefined ? { botHandle: params.botHandle } : {}),
      ...(params.title !== undefined ? { title: params.title } : {}),
      ...(params.instruction !== undefined
        ? { instruction: params.instruction }
        : {}),
      ...(params.precheckMode !== undefined
        ? { precheckMode: params.precheckMode }
        : {}),
      ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
    });

    this.syncStoredMemoryMarkdownIndex(
      params.ownerActorId,
      intentRow.source_cli_family,
    );
    const overview = this.getOverview(params.ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId: params.ownerActorId,
      reason: "intent_scheduled",
      actorHandle: schedule.bot_handle,
      overview,
    });

    return Object.freeze({ schedule, overview });
  }

  batchScheduleIntents(params: {
    readonly ownerActorId: string;
    readonly intentIds?: readonly string[];
    readonly kind?: "all" | "explicit" | "latent";
    readonly cadenceKind?: CliMemoryCadenceKind;
    readonly runTimeLocal?: string;
    readonly timezone?: string;
    readonly weekday?: number | null;
    readonly intervalHours?: number | null;
    readonly cronExpr?: string | null;
    readonly cliFamily?: string;
    readonly precheckMode?: BotSchedulePrecheckMode;
    readonly enabled?: boolean;
  }): CliMemoryBatchScheduleResult {
    let targetRows: CliMemoryIntentRow[];
    if (params.intentIds && params.intentIds.length > 0) {
      targetRows = [];
      for (const rawId of params.intentIds) {
        const trimmed = rawId.trim();
        const row = this.db
          .prepare(
            `SELECT * FROM platform_cli_memory_intents
             WHERE owner_actor_id = ? AND intent_id = ?`,
          )
          .get(params.ownerActorId, trimmed) as CliMemoryIntentRow | undefined;
        if (!row) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            `CLI memory intent "${rawId}" not found.`,
          );
        }
        targetRows.push(row);
      }
    } else {
      const kindFilter =
        params.kind === "explicit" || params.kind === "latent"
          ? params.kind
          : null;
      targetRows = kindFilter
        ? (this.db
            .prepare(
              `SELECT * FROM platform_cli_memory_intents
               WHERE owner_actor_id = ?
                 AND status IN ('new', 'active')
                 AND kind = ?
               ORDER BY updated_at DESC`,
            )
            .all(
              params.ownerActorId,
              kindFilter,
            ) as unknown as CliMemoryIntentRow[])
        : (this.db
            .prepare(
              `SELECT * FROM platform_cli_memory_intents
               WHERE owner_actor_id = ?
                 AND status IN ('new', 'active')
               ORDER BY updated_at DESC`,
            )
            .all(params.ownerActorId) as unknown as CliMemoryIntentRow[]);
    }

    const schedules: BotScheduleView[] = [];
    for (const row of targetRows) {
      const sched = this.scheduleSingleIntentCore({
        ownerActorId: params.ownerActorId,
        intentRow: row,
        ...(params.cadenceKind !== undefined
          ? { cadenceKind: params.cadenceKind }
          : {}),
        ...(params.runTimeLocal !== undefined
          ? { runTimeLocal: params.runTimeLocal }
          : {}),
        ...(params.timezone !== undefined ? { timezone: params.timezone } : {}),
        ...(params.weekday !== undefined ? { weekday: params.weekday } : {}),
        ...(params.intervalHours !== undefined
          ? { intervalHours: params.intervalHours }
          : {}),
        ...(params.cronExpr !== undefined ? { cronExpr: params.cronExpr } : {}),
        ...(params.cliFamily !== undefined
          ? { cliFamily: params.cliFamily }
          : {}),
        ...(params.precheckMode !== undefined
          ? { precheckMode: params.precheckMode }
          : {}),
        ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
      });
      schedules.push(sched);
    }

    if (schedules.length > 0) {
      this.syncStoredMemoryMarkdownIndex(params.ownerActorId);
    }

    const overview = this.getOverview(params.ownerActorId);
    if (schedules.length > 0) {
      this.publishMemoryUpdatedEvent({
        ownerActorId: params.ownerActorId,
        reason: "intents_batch_scheduled",
        overview,
      });
    }

    return Object.freeze({
      schedules: Object.freeze(schedules),
      scheduled_count: schedules.length,
      overview,
    });
  }

  isMemoryCallbackThread(threadId: string, ownerActorId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT memory_thread_id FROM platform_cli_memory_state
         WHERE owner_actor_id = ? AND memory_thread_id = ?`,
      )
      .get(ownerActorId, threadId) as
      | { readonly memory_thread_id: string | null }
      | undefined;
    return row !== undefined;
  }

  handleCallbackThreadUserMessage(params: {
    readonly ownerActorId: string;
    readonly threadId: string;
    readonly message: PlatformMessageView;
  }): {
    readonly enqueued: boolean;
    readonly jobId: string | null;
    readonly offlineReplyMessage: PlatformMessageView | null;
  } {
    const feedbackText = params.message.body.trim();
    if (feedbackText.length === 0) {
      return Object.freeze({
        enqueued: false,
        jobId: null,
        offlineReplyMessage: null,
      });
    }

    const state = this.ensureStateRow(params.ownerActorId);
    const live = this.getLiveRunnerStatus(params.ownerActorId);
    if (live.runnerOnline) {
      this.autoAdoptReadyClisForOwner({
        ownerActorId: params.ownerActorId,
        inspections: live.inspections,
        skipOnboardingAdvance: true,
      });
    }

    // Check if user explicitly @mentioned a connected CLI bot in the callback thread
    let mentionedFamily: string | null = null;
    if (params.message.mentions.length > 0) {
      const ownedOarBots = this.listOwnedLocalOarBots(params.ownerActorId);
      for (const mention of params.message.mentions) {
        const matched = ownedOarBots.find(
          (b) => b.handle.toLowerCase() === mention.toLowerCase(),
        );
        if (matched?.oar_runtime_family) {
          mentionedFamily = matched.oar_runtime_family;
          break;
        }
      }
    }

    const target = live.runnerOnline
      ? this.resolveTargetReadyCliBot({
          ownerActorId: params.ownerActorId,
          ...(mentionedFamily !== null
            ? { requestedFamily: mentionedFamily }
            : {}),
          preferredFamily: state.pulse_preferred_cli_family,
        })
      : null;

    if (live.runnerOnline && target) {
      const job = this.enqueueMemoryPulseInternal({
        ownerActorId: params.ownerActorId,
        targetBot: target.bot,
        family: target.family,
        mode: "feedback",
        feedbackText,
      });
      this.publishMemoryUpdatedEvent({
        ownerActorId: params.ownerActorId,
        reason: "feedback_pulse_enqueued",
        actorHandle: target.bot.handle,
        jobId: job.job_id,
      });
      return Object.freeze({
        enqueued: true,
        jobId: job.job_id,
        offlineReplyMessage: null,
      });
    }

    // Runner offline or no ready CLI: persist feedback in queue and post honest status reply
    const existingPending = safeJsonParse<string[]>(
      state.pending_feedback_json,
      [],
    ).filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    const nextPending = [...existingPending, sanitizeText(feedbackText, 2000)].slice(
      -20,
    );
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET pending_feedback_json = ?, updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(JSON.stringify(nextPending), nowIso, params.ownerActorId);

    const ownedBots = this.listOwnedLocalOarBots(params.ownerActorId);
    const responderBot = ownedBots[0] ?? null;
    let offlineReplyMessage: PlatformMessageView | null = null;
    if (responderBot) {
      this.ensureBotsInMemoryThread(params.threadId, [responderBot.actor_id]);
      const inserted = this.store.createBotPlaceholderMessage({
        threadId: params.threadId,
        botActorId: responderBot.actor_id,
        body: `⏳ 本机 Runner 当前离线或 CLI 暂未就绪，你的反馈已安全排队（待同步反馈 ${String(nextPending.length)} 条）。待本机 Runner 重新上线并唤醒 CLI 时，会自动将该反馈合并进 ${BOTCAMP_MEMORY_FILENAME}。`,
        replyToMessageId: params.message.message_id,
        messageKind: "text",
        streamingState: "final",
      });
      offlineReplyMessage = inserted.message;
      this.events.publish({
        type: "im.message.created",
        actorHandle: responderBot.handle,
        targetActorIds: inserted.memberActorIds,
        payload: Object.freeze({
          thread_id: params.threadId,
          message: inserted.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: responderBot.handle,
        targetActorIds: inserted.memberActorIds,
        payload: Object.freeze({
          thread_id: params.threadId,
          last_message_seq: inserted.message.seq,
          last_message_at: inserted.message.created_at,
          reason: "cli_memory_feedback_queued_offline",
        }),
      });
    }

    this.publishMemoryUpdatedEvent({
      ownerActorId: params.ownerActorId,
      reason: "feedback_queued_offline",
      actorHandle: responderBot?.handle ?? null,
    });

    return Object.freeze({
      enqueued: false,
      jobId: null,
      offlineReplyMessage,
    });
  }

  private resolveJobOwnerActorId(job: RunnerBotJobView): string | null {
    if (job.owner_actor_id) {
      return job.owner_actor_id;
    }
    return this.store.getBotOwnerActorId(job.bot_actor_id);
  }

  handleMemoryPulseJobClaimed(job: RunnerBotJobView): void {
    const ownerActorId = this.resolveJobOwnerActorId(job);
    if (!ownerActorId) {
      return;
    }
    this.ensureStateRow(ownerActorId);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET active_pulse_job_id = ?, active_pulse_status = 'running', updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(job.job_id, nowIso, ownerActorId);

    this.publishMemoryUpdatedEvent({
      ownerActorId,
      reason: "pulse_running",
      actorHandle: job.bot_handle,
      jobId: job.job_id,
    });
  }

  handleMemoryPulseJobStopped(job: RunnerBotJobView): void {
    const ownerActorId = this.resolveJobOwnerActorId(job);
    if (!ownerActorId) {
      return;
    }
    this.ensureStateRow(ownerActorId);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET active_pulse_status = 'idle', updated_at = ?
         WHERE owner_actor_id = ? AND active_pulse_job_id = ?`,
      )
      .run(nowIso, ownerActorId, job.job_id);

    this.publishMemoryUpdatedEvent({
      ownerActorId,
      reason: "pulse_stopped",
      actorHandle: job.bot_handle,
      jobId: job.job_id,
    });
  }

  handleMemoryPulseJobFailed(params: {
    readonly job: RunnerBotJobView;
    readonly errorMessage: string;
  }): {
    readonly overview: CliMemoryOverviewResponse | null;
    readonly noticeMessage: PlatformMessageView | null;
  } {
    const ownerActorId = this.resolveJobOwnerActorId(params.job);
    if (!ownerActorId) {
      return Object.freeze({ overview: null, noticeMessage: null });
    }
    const state = this.ensureStateRow(ownerActorId);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE platform_cli_memory_state
         SET active_pulse_job_id = ?, active_pulse_status = 'failed', updated_at = ?
         WHERE owner_actor_id = ?`,
      )
      .run(params.job.job_id, nowIso, ownerActorId);

    const safeError = sanitizeText(params.errorMessage, 400);
    let noticeMessage: PlatformMessageView | null = null;
    const threadId = params.job.thread_id ?? state.memory_thread_id;
    if (threadId) {
      const botActor = this.store.getActorById(params.job.bot_actor_id);
      if (botActor) {
        this.ensureBotsInMemoryThread(threadId, [botActor.actor_id]);
        const inserted = this.store.createBotPlaceholderMessage({
          threadId,
          botActorId: botActor.actor_id,
          body: `⚠️ 本机 ${params.job.oar_runtime_family} CLI 记忆检索脉冲未能完成：${safeError}`,
          messageKind: "text",
          streamingState: "final",
        });
        noticeMessage = inserted.message;
        this.events.publish({
          type: "im.message.created",
          actorHandle: params.job.bot_handle,
          targetActorIds: inserted.memberActorIds,
          payload: Object.freeze({
            thread_id: threadId,
            message: inserted.message,
          }),
        });
        this.events.publish({
          type: "im.thread.updated",
          actorHandle: params.job.bot_handle,
          targetActorIds: inserted.memberActorIds,
          payload: Object.freeze({
            thread_id: threadId,
            last_message_seq: inserted.message.seq,
            last_message_at: inserted.message.created_at,
            reason: "cli_memory_pulse_failed",
          }),
        });
      }
    }

    const overview = this.getOverview(ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId,
      reason: "pulse_failed",
      actorHandle: params.job.bot_handle,
      jobId: params.job.job_id,
      overview,
    });

    return Object.freeze({ overview, noticeMessage });
  }

  private extractPulseCompletionData(params: {
    readonly job: RunnerBotJobView;
    readonly assistantText: string;
    readonly artifacts: readonly WorkspaceArtifactInput[];
    readonly rawReceipt?: unknown;
    readonly existingMarkdown: string;
    readonly existingFilePath: string | null;
  }): {
    readonly memoryMarkdown: string;
    readonly memoryFilePath: string | null;
    readonly sourceCliFamily: string;
    readonly inspectedSources: readonly string[];
    readonly incomingIntents: readonly CliDiscoveredIntent[];
    readonly pulseMode: CliMemoryPulseMode;
    readonly callbackSummaryZh: string;
  } {
    const nowIso = new Date().toISOString();
    const jobPayload = safeJsonParse<Partial<CliMemoryPulseJobPayload>>(
      params.job.memory_pulse_payload_json,
      {},
    );
    const defaultPulseMode: CliMemoryPulseMode =
      jobPayload.pulse_mode === "feedback" ? "feedback" : "discover";

    const memoryArtifact = params.artifacts.find((art) => {
      const lower = art.filename.trim().toLowerCase();
      return (
        lower === BOTCAMP_MEMORY_FILENAME.toLowerCase() ||
        lower.endsWith(`/${BOTCAMP_MEMORY_FILENAME.toLowerCase()}`)
      );
    });

    const receiptObj =
      params.rawReceipt !== null &&
      params.rawReceipt !== undefined &&
      typeof params.rawReceipt === "object" &&
      !Array.isArray(params.rawReceipt)
        ? (params.rawReceipt as Record<string, unknown>)
        : null;

    const rawFamily =
      receiptObj &&
      typeof receiptObj["source_cli_family"] === "string" &&
      receiptObj["source_cli_family"].trim().length > 0
        ? receiptObj["source_cli_family"].trim().toLowerCase()
        : params.job.oar_runtime_family;
    const sourceCliFamily = isOarRuntimeFamily(rawFamily)
      ? rawFamily
      : params.job.oar_runtime_family;

    const pulseMode: CliMemoryPulseMode =
      receiptObj?.["pulse_mode"] === "feedback"
        ? "feedback"
        : receiptObj?.["pulse_mode"] === "discover"
          ? "discover"
          : defaultPulseMode;

    const memoryFilePath =
      receiptObj &&
      typeof receiptObj["memory_file_path"] === "string" &&
      receiptObj["memory_file_path"].trim().length > 0
        ? sanitizeText(receiptObj["memory_file_path"], 400)
        : params.existingFilePath;

    const inspectedSources =
      receiptObj && Array.isArray(receiptObj["inspected_sources"])
        ? (receiptObj["inspected_sources"] as unknown[])
            .filter((item): item is string => typeof item === "string")
            .map((item) => sanitizeText(item, 200))
            .filter((item) => item.length > 0)
        : [];

    const receiptMarkdown =
      receiptObj && typeof receiptObj["memory_markdown"] === "string"
        ? redactSensitiveDiagnostics(receiptObj["memory_markdown"]).trim()
        : "";
    const artifactMarkdown = memoryArtifact
      ? redactSensitiveDiagnostics(memoryArtifact.content).trim()
      : "";
    const safeAssistantText = redactSensitiveDiagnostics(
      params.assistantText,
    ).trim();

    let incomingIntents: readonly CliDiscoveredIntent[] = [];
    if (receiptObj && Array.isArray(receiptObj["intents"])) {
      const normalized: CliDiscoveredIntent[] = [];
      const seen = new Set<string>();
      for (const rawItem of receiptObj["intents"] as unknown[]) {
        const parsed = normalizeIntentInput(rawItem, sourceCliFamily, nowIso);
        if (parsed && !seen.has(parsed.intent_id)) {
          seen.add(parsed.intent_id);
          normalized.push(parsed);
        }
      }
      incomingIntents = normalized;
    }

    const candidateMarkdown =
      receiptMarkdown.length > 0
        ? receiptMarkdown
        : artifactMarkdown.length > 0
          ? artifactMarkdown
          : safeAssistantText.includes(BOTCAMP_MEMORY_INDEX_START) ||
              safeAssistantText.includes(`# ${BOTCAMP_MEMORY_FILENAME}`)
            ? safeAssistantText
            : params.existingMarkdown;

    if (incomingIntents.length === 0) {
      const fromMarkdown = parseBotcampMemoryMarkdown(
        candidateMarkdown,
        sourceCliFamily,
      );
      if (fromMarkdown.intents.length > 0) {
        incomingIntents = fromMarkdown.intents;
      } else if (safeAssistantText.length > 0) {
        const fromAssistant = parseBotcampMemoryMarkdown(
          safeAssistantText,
          sourceCliFamily,
        );
        if (fromAssistant.intents.length > 0) {
          incomingIntents = fromAssistant.intents;
        }
      }
    }

    const callbackSummaryZh =
      receiptObj &&
      typeof receiptObj["callback_summary_zh"] === "string" &&
      receiptObj["callback_summary_zh"].trim().length > 0
        ? sanitizeText(receiptObj["callback_summary_zh"], 1200)
        : safeAssistantText.length > 0 &&
            !safeAssistantText.includes(BOTCAMP_MEMORY_INDEX_START)
          ? sanitizeText(safeAssistantText, 1200)
          : "";

    return {
      memoryMarkdown: candidateMarkdown,
      memoryFilePath,
      sourceCliFamily,
      inspectedSources,
      incomingIntents,
      pulseMode,
      callbackSummaryZh,
    };
  }

  handleMemoryPulseJobCompleted(params: {
    readonly job: RunnerBotJobView;
    readonly assistantText: string;
    readonly artifacts: readonly WorkspaceArtifactInput[];
    readonly rawReceipt?: unknown;
  }): {
    readonly overview: CliMemoryOverviewResponse | null;
    readonly callbackMessage: PlatformMessageView | null;
    readonly upsertedIntentsCount: number;
  } {
    const ownerActorId = this.resolveJobOwnerActorId(params.job);
    if (!ownerActorId) {
      return Object.freeze({
        overview: null,
        callbackMessage: null,
        upsertedIntentsCount: 0,
      });
    }

    const state = this.ensureStateRow(ownerActorId);
    const extracted = this.extractPulseCompletionData({
      job: params.job,
      assistantText: params.assistantText,
      artifacts: params.artifacts,
      rawReceipt: params.rawReceipt,
      existingMarkdown: state.memory_markdown,
      existingFilePath: state.memory_file_path,
    });

    const nowIso = new Date().toISOString();
    let upsertedIntentsCount = 0;

    this.store.runAtomicTransaction(() => {
      const existingRows = this.db
        .prepare(
          "SELECT * FROM platform_cli_memory_intents WHERE owner_actor_id = ?",
        )
        .all(ownerActorId) as unknown as CliMemoryIntentRow[];
      const existingById = new Map<string, CliMemoryIntentRow>();
      const existingByTitleKey = new Map<string, CliMemoryIntentRow>();
      for (const row of existingRows) {
        existingById.set(row.intent_id, row);
        existingByTitleKey.set(
          `${row.kind}:${row.title.trim().toLowerCase()}`,
          row,
        );
      }

      const upsertStmt = this.db.prepare(
        `INSERT INTO platform_cli_memory_intents (
           owner_actor_id, intent_id, kind, title, summary, evidence_note,
           source_cli_family, suggested_prompt, recommended_cadence,
           recommended_run_time_local, priority, status, linked_schedule_id,
           discovered_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_actor_id, intent_id) DO UPDATE SET
           kind = excluded.kind,
           title = excluded.title,
           summary = excluded.summary,
           evidence_note = excluded.evidence_note,
           source_cli_family = excluded.source_cli_family,
           suggested_prompt = excluded.suggested_prompt,
           recommended_cadence = excluded.recommended_cadence,
           recommended_run_time_local = excluded.recommended_run_time_local,
           priority = excluded.priority,
           status = excluded.status,
           linked_schedule_id = excluded.linked_schedule_id,
           updated_at = excluded.updated_at`,
      );

      for (const incoming of extracted.incomingIntents) {
        const titleKey = `${incoming.kind}:${incoming.title.trim().toLowerCase()}`;
        const existing =
          existingById.get(incoming.intent_id) ??
          existingByTitleKey.get(titleKey);

        const targetIntentId = existing ? existing.intent_id : incoming.intent_id;
        const linkedScheduleId =
          existing?.linked_schedule_id ?? incoming.linked_schedule_id ?? null;

        let effectiveStatus: CliIntentStatus = incoming.status;
        if (existing) {
          if (
            existing.status === "completed" ||
            existing.status === "dismissed"
          ) {
            // Preserve user's completed/dismissed state unless feedback mode explicitly changes it
            if (
              extracted.pulseMode === "feedback" &&
              incoming.status !== "new" &&
              incoming.status !== existing.status
            ) {
              effectiveStatus = incoming.status;
            } else {
              effectiveStatus = existing.status;
            }
          } else if (
            existing.status === "scheduled" ||
            linkedScheduleId !== null
          ) {
            if (
              extracted.pulseMode === "feedback" &&
              (incoming.status === "completed" ||
                incoming.status === "dismissed")
            ) {
              effectiveStatus = incoming.status;
            } else {
              effectiveStatus = "scheduled";
            }
          } else if (
            existing.status === "active" &&
            incoming.status === "new"
          ) {
            effectiveStatus = "active";
          }
        } else if (linkedScheduleId !== null) {
          effectiveStatus = "scheduled";
        }

        upsertStmt.run(
          ownerActorId,
          targetIntentId,
          incoming.kind,
          incoming.title,
          incoming.summary,
          incoming.evidence_note,
          incoming.source_cli_family,
          incoming.suggested_prompt,
          incoming.recommended_cadence,
          incoming.recommended_run_time_local,
          incoming.priority,
          effectiveStatus,
          linkedScheduleId,
          existing?.discovered_at ?? incoming.discovered_at,
          nowIso,
        );
        upsertedIntentsCount += 1;
      }

      const allIntents = this.listIntentsForOwner(ownerActorId);
      const finalMarkdown = serializeBotcampMemoryMarkdown({
        bodyMarkdown: extracted.memoryMarkdown,
        intents: allIntents,
        updatedAt: nowIso,
        sourceCliFamily: extracted.sourceCliFamily,
        inspectedSources: extracted.inspectedSources,
      });

      this.db
        .prepare(
          `UPDATE platform_cli_memory_state
           SET bootstrapped = 1,
               memory_markdown = ?,
               memory_file_path = ?,
               last_pulsed_at = ?,
               active_pulse_job_id = ?,
               active_pulse_status = 'completed',
               updated_at = ?
           WHERE owner_actor_id = ?`,
        )
        .run(
          finalMarkdown,
          extracted.memoryFilePath,
          nowIso,
          params.job.job_id,
          nowIso,
          ownerActorId,
        );
    });

    // Post rich callback message with BOTCAMP_MEMORY.md doc attachment into the callback thread
    const updatedState = this.ensureStateRow(ownerActorId);
    const ownedBots = this.listOwnedLocalOarBots(ownerActorId);
    const botActor =
      this.store.getActorById(params.job.bot_actor_id) ?? ownedBots[0] ?? null;
    const threadId = this.ensureCallbackThread(
      ownerActorId,
      botActor ? [...ownedBots, botActor] : ownedBots,
    );

    const allIntents = this.listIntentsForOwner(ownerActorId);
    const activeExplicit = allIntents.filter(
      (i) => i.kind === "explicit" && i.status !== "dismissed",
    );
    const activeLatent = allIntents.filter(
      (i) => i.kind === "latent" && i.status !== "dismissed",
    );

    let callbackMessage: PlatformMessageView | null = null;
    if (botActor) {
      const modeTitle =
        extracted.pulseMode === "feedback"
          ? "已根据你的反馈完成 CLI 记忆维护"
          : "已完成本机 CLI 记忆检索与需求发现";
      const summaryLines: string[] = [
        `🧠 **${modeTitle}**（来源：\`${extracted.sourceCliFamily}\`）`,
      ];
      if (extracted.callbackSummaryZh.length > 0) {
        summaryLines.push("", extracted.callbackSummaryZh);
      }
      summaryLines.push(
        "",
        `- **显性需求**：${String(activeExplicit.length)} 项${activeExplicit.length > 0 ? `（${activeExplicit.slice(0, 3).map((i) => i.title).join("、")}${activeExplicit.length > 3 ? " 等" : ""}）` : ""}`,
        `- **潜在需求**：${String(activeLatent.length)} 项${activeLatent.length > 0 ? `（${activeLatent.slice(0, 3).map((i) => i.title).join("、")}${activeLatent.length > 3 ? " 等" : ""}）` : ""}`,
      );
      if (updatedState.memory_file_path) {
        summaryLines.push(`- **记忆账本**：\`${updatedState.memory_file_path}\``);
      }
      summaryLines.push(
        "",
        `你可以直接在本会话回复补充或纠偏，我会唤醒本机 CLI 更新 \`${BOTCAMP_MEMORY_FILENAME}\`；也可在触发管理面板为任意需求设定你决定的定时触发时间。`,
      );

      const docAttachment: PlatformMessageAttachment = Object.freeze({
        kind: "doc",
        title: BOTCAMP_MEMORY_FILENAME,
        filename: BOTCAMP_MEMORY_FILENAME,
        language: "markdown",
        content: updatedState.memory_markdown,
        mime_type: "text/markdown",
        byte_length: Buffer.byteLength(updatedState.memory_markdown, "utf8"),
      });

      const inserted = this.store.createBotPlaceholderMessage({
        threadId,
        botActorId: botActor.actor_id,
        body: summaryLines.join("\n"),
        attachments: [docAttachment],
        messageKind: "text",
        streamingState: "final",
      });
      callbackMessage = inserted.message;

      this.events.publish({
        type: "im.message.created",
        actorHandle: botActor.handle,
        targetActorIds: inserted.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          message: inserted.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: botActor.handle,
        targetActorIds: inserted.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          last_message_seq: inserted.message.seq,
          last_message_at: inserted.message.created_at,
          reason: "cli_memory_pulse_completed",
        }),
      });
    }

    const overview = this.getOverview(ownerActorId);
    this.publishMemoryUpdatedEvent({
      ownerActorId,
      reason: "pulse_completed",
      actorHandle: params.job.bot_handle,
      jobId: params.job.job_id,
      overview,
    });

    return Object.freeze({
      overview,
      callbackMessage,
      upsertedIntentsCount,
    });
  }

  tickDueMemoryPulseSchedules(nowMs = Date.now()): number {
    const nowIso = new Date(nowMs).toISOString();
    const dueRows = this.db
      .prepare(
        `SELECT * FROM platform_cli_memory_state
         WHERE pulse_schedule_enabled = 1
           AND pulse_next_run_at IS NOT NULL
           AND pulse_next_run_at <= ?
         ORDER BY pulse_next_run_at ASC
         LIMIT 25`,
      )
      .all(nowIso) as unknown as CliMemoryStateRow[];

    if (dueRows.length === 0) {
      return 0;
    }

    let enqueuedCount = 0;
    for (const row of dueRows) {
      const nextRunAt = computeNextPulseRunIso({
        enabled: true,
        cadenceKind: row.pulse_cadence_kind,
        runTimeLocal: row.pulse_run_time_local,
        timezone: row.pulse_timezone,
        weekday: row.pulse_weekday,
        intervalHours: row.pulse_interval_hours,
        cronExpr: row.pulse_cron_expr,
        fromMs: nowMs,
      });

      const updatedRes = this.db
        .prepare(
          `UPDATE platform_cli_memory_state
           SET pulse_next_run_at = ?, pulse_last_run_at = ?, updated_at = ?
           WHERE owner_actor_id = ?
             AND pulse_schedule_enabled = 1
             AND pulse_next_run_at IS NOT NULL
             AND pulse_next_run_at <= ?`,
        )
        .run(nextRunAt, nowIso, nowIso, row.owner_actor_id, nowIso);
      if (Number(updatedRes.changes ?? 0) === 0) {
        continue;
      }

      // Skip duplicate enqueue if a pulse job is already queued/running for this owner
      const currentStatus = this.reconcileActivePulseStatus(row);
      if (currentStatus === "queued" || currentStatus === "running") {
        continue;
      }

      const live = this.getLiveRunnerStatus(row.owner_actor_id);
      if (!live.runnerOnline) {
        continue;
      }

      this.autoAdoptReadyClisForOwner({
        ownerActorId: row.owner_actor_id,
        inspections: live.inspections,
        skipOnboardingAdvance: true,
      });

      const target = this.resolveTargetReadyCliBot({
        ownerActorId: row.owner_actor_id,
        preferredFamily: row.pulse_preferred_cli_family,
      });
      if (!target) {
        continue;
      }

      const job = this.enqueueMemoryPulseInternal({
        ownerActorId: row.owner_actor_id,
        targetBot: target.bot,
        family: target.family,
        mode: "discover",
        markBootstrapped: true,
      });
      enqueuedCount += 1;

      this.publishMemoryUpdatedEvent({
        ownerActorId: row.owner_actor_id,
        reason: "scheduled_pulse_enqueued",
        actorHandle: target.bot.handle,
        jobId: job.job_id,
      });
    }

    return enqueuedCount;
  }

  getMemoryContextExcerptForOwner(
    ownerActorId: string,
    maxChars = 1200,
  ): string {
    const state = this.getStateRowOrNull(ownerActorId);
    if (!state || state.memory_markdown.trim().length === 0) {
      return "";
    }
    const clean = stripMemoryIndexBlock(state.memory_markdown);
    if (clean.length === 0) {
      return "";
    }
    return clean.length > maxChars ? `${clean.slice(0, maxChars).trimEnd()}…` : clean;
  }
}
