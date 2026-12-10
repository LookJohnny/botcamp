/**
 * 「我的小本本」(`MEMORY.md`) contracts.
 *
 * BotCamp keeps a human-readable Markdown notebook, maintained by the user's connected
 * local Agent CLI (codex / claude / antigravity / gemini / ...) through its own native
 * memory, history, and file capabilities. Each card on it is a 「记事贴」. The file contains:
 * - human sections (最近在忙什么 / 手头在忙的事 / 帮你留心到的事 / 整理记录), and
 * - a machine-readable JSON index fenced between `BOTCAMP_MEMORY_INDEX_START/END` markers.
 *
 * Legacy documents (`BOTCAMP_MEMORY.md` with 工作上下文 / 显性需求 / 潜在需求 / 记忆进化日志
 * headings) are still parsed losslessly.
 *
 * Everything in this module is pure (no Node.js built-ins) so it is shared by the runner,
 * the API service, and the web client alike.
 */

export const BOTCAMP_MEMORY_FILENAME = "MEMORY.md";
/** Pre-「我的小本本」 filename, auto-migrated to {@link BOTCAMP_MEMORY_FILENAME}. */
export const LEGACY_BOTCAMP_MEMORY_FILENAME = "BOTCAMP_MEMORY.md";
/** Display name of the notebook feature and its pinned IM thread. */
export const BOTCAMP_MEMORY_DISPLAY_NAME_ZH = "我的小本本";
/** Top-level heading of a freshly serialized notebook. */
export const BOTCAMP_MEMORY_HEADING = `# ${BOTCAMP_MEMORY_DISPLAY_NAME_ZH} · ${BOTCAMP_MEMORY_FILENAME}`;
/** Everyday-Chinese labels for the wire intent kinds (wire values stay `explicit` / `latent`). */
export const CLI_INTENT_KIND_LABEL_ZH: Readonly<Record<"explicit" | "latent", string>> =
  Object.freeze({
    explicit: "手头在忙的事",
    latent: "帮你留心到的事",
  });
/** Matches a notebook title line: `# 我的小本本…`, `# MEMORY.md…`, or legacy `# BOTCAMP_MEMORY…`. */
const MEMORY_TITLE_LINE_RE = /^#\s+(?:我的小本本|MEMORY\.md|BOTCAMP_MEMORY(?:\.md)?)[^\n]*/i;
/** Matches the generated blockquote under the title (new and legacy wording). */
const MEMORY_BLURB_LINE_RE = /^>\s*(?:BotCamp\s|平时用电脑上的助手)/;
export const BOTCAMP_MEMORY_INDEX_START = "<!-- BOTCAMP_MEMORY_INDEX_START -->";
export const BOTCAMP_MEMORY_INDEX_END = "<!-- BOTCAMP_MEMORY_INDEX_END -->";
export const BOTCAMP_MEMORY_INDEX_SCHEMA = "botcamp.memory.v1";
export const BOTCAMP_MEMORY_MAX_INTENTS = 200;
export const BOTCAMP_MEMORY_MAX_EVOLUTION_LOG_ENTRIES = 30;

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
export type CliMemoryPulseMode = "discover" | "feedback";
export type CliIntentRecommendedCadence = Exclude<CliMemoryCadenceKind, "cron">;

export const CLI_INTENT_KINDS: readonly CliIntentKind[] = Object.freeze([
  "explicit",
  "latent",
]);
export const CLI_INTENT_PRIORITIES: readonly CliIntentPriority[] = Object.freeze([
  "high",
  "medium",
  "low",
]);
export const CLI_INTENT_STATUSES: readonly CliIntentStatus[] = Object.freeze([
  "new",
  "active",
  "scheduled",
  "completed",
  "dismissed",
]);
export const CLI_INTENT_RECOMMENDED_CADENCES: readonly CliIntentRecommendedCadence[] =
  Object.freeze(["daily", "weekdays", "weekly", "interval"]);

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

// ---------------------------------------------------------------------------
// Secret redaction (pure, dependency-free safety net)
// ---------------------------------------------------------------------------

const SECRET_KEY_NAME_PATTERN =
  "(?:[A-Za-z0-9_.-]*[_-])?(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|auth[_-]?token|oauth[_-]?token|bearer[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|access[_-]?key|device[_-]?credential|password|passwd|secret|token)";

/**
 * Removes API keys, OAuth/Bearer tokens, PEM private keys, cloud access keys and
 * `secret=...` style assignments from free text destined for `MEMORY.md`.
 */
export function redactBotcampMemorySecrets(text: string): string {
  if (text.length === 0) {
    return text;
  }
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[REDACTED_PRIVATE_KEY]")
    .replace(
      /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}|rk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|glpat-[A-Za-z0-9_-]{8,}|ya29\.[A-Za-z0-9._-]{8,}|AIza[0-9A-Za-z_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
      "[REDACTED_API_KEY]",
    )
    .replace(/\b(Bearer|Basic)\s+(?!\[REDACTED_)[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [REDACTED_TOKEN]")
    .replace(
      new RegExp(
        `\\b(${SECRET_KEY_NAME_PATTERN})(\\s*[:=]\\s*)(["']?)(?!\\[REDACTED_)([^\\s"'\`,;)\\]}]{4,})\\3`,
        "gi",
      ),
      (_full, key: string, sep: string, quote: string) =>
        `${key}${sep}${quote}[REDACTED_SECRET]${quote}`,
    );
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

function asTrimmedString(value: unknown, maxLength: number): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.replace(/\r\n?/g, "\n").trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function pickEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  if (typeof value !== "string") {
    return fallback;
  }
  const lowered = value.trim().toLowerCase();
  return allowed.find((item) => item === lowered) ?? fallback;
}

function normalizeRunTimeLocal(value: unknown): string {
  if (typeof value !== "string") {
    return "09:00";
  }
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) {
    return "09:00";
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return "09:00";
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function normalizeIsoTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    return fallback;
  }
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

/** 32-bit FNV-1a, rendered twice with different seeds for a compact 16-hex digest. */
function stableDigestHex(input: string): string {
  const fnv = (seed: number): string => {
    let hash = seed >>> 0;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  };
  return `${fnv(0x811c9dc5)}${fnv(0x01000193 ^ 0x5bd1e995)}`;
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .slice(0, 160);
}

/** Deterministic intent id derived from kind + normalized title. */
export function buildCliIntentId(kind: CliIntentKind, title: string): string {
  return `intent_${stableDigestHex(`${kind}:${normalizeTitleKey(title)}`)}`;
}

function sanitizeIntentId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = value.trim().replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 96);
  return cleaned.length > 0 ? cleaned : null;
}

export interface NormalizeCliIntentDefaults {
  readonly sourceCliFamily?: string;
  readonly now?: string;
}

/**
 * Validates and normalizes an untrusted intent object (from CLI JSON output or a parsed
 * memory index) into a strict `CliDiscoveredIntent`, redacting secrets in every text field.
 * Returns `null` if the object has no usable title.
 */
export function normalizeCliDiscoveredIntent(
  raw: unknown,
  defaults: NormalizeCliIntentDefaults = {},
): CliDiscoveredIntent | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const now = normalizeIsoTimestamp(defaults.now, new Date().toISOString());
  const title = redactBotcampMemorySecrets(asTrimmedString(obj["title"], 160)).replace(
    /\s+/g,
    " ",
  );
  if (title.length === 0) {
    return null;
  }
  const kindRaw = typeof obj["kind"] === "string" ? obj["kind"].trim().toLowerCase() : "";
  const kind: CliIntentKind =
    kindRaw === "latent" ||
    kindRaw === "潜在" ||
    kindRaw === "潜在需求" ||
    kindRaw === "留心" ||
    kindRaw === "帮你留心到的事"
      ? "latent"
      : "explicit";
  const discoveredAt = normalizeIsoTimestamp(obj["discovered_at"], now);
  const linkedScheduleRaw = obj["linked_schedule_id"];
  const linkedScheduleId =
    typeof linkedScheduleRaw === "string" && linkedScheduleRaw.trim().length > 0
      ? linkedScheduleRaw.trim().slice(0, 128)
      : null;
  const sourceFamily =
    asTrimmedString(obj["source_cli_family"], 48) ||
    asTrimmedString(defaults.sourceCliFamily, 48) ||
    "unknown";

  return Object.freeze({
    intent_id: sanitizeIntentId(obj["intent_id"]) ?? buildCliIntentId(kind, title),
    kind,
    title,
    summary: redactBotcampMemorySecrets(asTrimmedString(obj["summary"], 1200)),
    evidence_note: redactBotcampMemorySecrets(asTrimmedString(obj["evidence_note"], 800)),
    source_cli_family: sourceFamily,
    suggested_prompt: redactBotcampMemorySecrets(
      asTrimmedString(obj["suggested_prompt"], 2000),
    ),
    recommended_cadence: pickEnum(
      obj["recommended_cadence"],
      CLI_INTENT_RECOMMENDED_CADENCES,
      kind === "latent" ? "weekly" : "weekdays",
    ),
    recommended_run_time_local: normalizeRunTimeLocal(obj["recommended_run_time_local"]),
    priority: pickEnum(obj["priority"], CLI_INTENT_PRIORITIES, "medium"),
    status: pickEnum(obj["status"], CLI_INTENT_STATUSES, "new"),
    linked_schedule_id: linkedScheduleId,
    discovered_at: discoveredAt,
    updated_at: normalizeIsoTimestamp(obj["updated_at"], discoveredAt),
  });
}

/** Statuses decided by the user (or by scheduling) that a CLI pass must never reset. */
const STICKY_STATUS_RANK: Readonly<Record<CliIntentStatus, number>> = Object.freeze({
  new: 0,
  active: 1,
  scheduled: 2,
  completed: 3,
  dismissed: 4,
});

function isStickyStatus(status: CliIntentStatus): boolean {
  return status === "scheduled" || status === "completed" || status === "dismissed";
}

function mergeIntentPair(
  previous: CliDiscoveredIntent,
  next: CliDiscoveredIntent,
): CliDiscoveredIntent {
  let status: CliIntentStatus = next.status;
  if (isStickyStatus(previous.status) || isStickyStatus(next.status)) {
    status =
      STICKY_STATUS_RANK[previous.status] >= STICKY_STATUS_RANK[next.status]
        ? previous.status
        : next.status;
  } else if (previous.status === "active" && next.status === "new") {
    status = "active";
  }
  const earliestDiscovered =
    Date.parse(previous.discovered_at) <= Date.parse(next.discovered_at)
      ? previous.discovered_at
      : next.discovered_at;
  const latestUpdated =
    Date.parse(previous.updated_at) >= Date.parse(next.updated_at)
      ? previous.updated_at
      : next.updated_at;
  return Object.freeze({
    ...next,
    intent_id: previous.intent_id,
    summary: next.summary || previous.summary,
    evidence_note: next.evidence_note || previous.evidence_note,
    suggested_prompt: next.suggested_prompt || previous.suggested_prompt,
    status,
    linked_schedule_id: next.linked_schedule_id ?? previous.linked_schedule_id,
    discovered_at: earliestDiscovered,
    updated_at: latestUpdated,
  });
}

export interface MergeCliIntentsOptions {
  readonly dismissedIntentIds?: readonly string[];
  readonly completedIntentIds?: readonly string[];
  readonly now?: string;
}

/**
 * Deduplicates intents by `intent_id` and by `kind + normalized title`, merging later
 * entries into earlier ones while preserving sticky user statuses (`scheduled`,
 * `completed`, `dismissed`) and linked schedules. Explicit dismissed/completed id lists
 * are applied last and always win.
 */
export function mergeCliDiscoveredIntents(
  existing: readonly CliDiscoveredIntent[],
  incoming: readonly CliDiscoveredIntent[] = [],
  options: MergeCliIntentsOptions = {},
): readonly CliDiscoveredIntent[] {
  const ordered: CliDiscoveredIntent[] = [];
  const byId = new Map<string, number>();
  const byTitle = new Map<string, number>();

  for (const intent of [...existing, ...incoming]) {
    const titleKey = `${intent.kind}:${normalizeTitleKey(intent.title)}`;
    const existingIndex = byId.get(intent.intent_id) ?? byTitle.get(titleKey);
    if (existingIndex === undefined) {
      byId.set(intent.intent_id, ordered.length);
      byTitle.set(titleKey, ordered.length);
      ordered.push(intent);
      continue;
    }
    const prev = ordered[existingIndex];
    if (prev === undefined) {
      continue;
    }
    const merged = mergeIntentPair(prev, intent);
    ordered[existingIndex] = merged;
    byId.set(intent.intent_id, existingIndex);
    byTitle.set(titleKey, existingIndex);
  }

  const dismissed = new Set(options.dismissedIntentIds ?? []);
  const completed = new Set(options.completedIntentIds ?? []);
  const now = options.now;
  const result = ordered.map((intent) => {
    if (dismissed.has(intent.intent_id) && intent.status !== "dismissed") {
      return Object.freeze({
        ...intent,
        status: "dismissed" as const,
        ...(now !== undefined ? { updated_at: now } : {}),
      });
    }
    if (
      completed.has(intent.intent_id) &&
      intent.status !== "completed" &&
      intent.status !== "dismissed"
    ) {
      return Object.freeze({
        ...intent,
        status: "completed" as const,
        ...(now !== undefined ? { updated_at: now } : {}),
      });
    }
    return intent;
  });
  return Object.freeze(result.slice(0, BOTCAMP_MEMORY_MAX_INTENTS));
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function stripJsonFence(text: string): string {
  return text
    .trim()
    .replace(/^```[a-zA-Z0-9_-]*\s*\r?\n?/, "")
    .replace(/\r?\n?```\s*$/, "")
    .trim();
}

function extractIntentArray(parsed: unknown): readonly unknown[] | null {
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (parsed !== null && typeof parsed === "object") {
    const intents = (parsed as Record<string, unknown>)["intents"];
    if (Array.isArray(intents)) {
      return intents;
    }
  }
  return null;
}

function readIndexMeta(parsed: unknown): {
  readonly updatedAt?: string;
  readonly sourceCliFamily?: string;
} {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const obj = parsed as Record<string, unknown>;
  return {
    ...(typeof obj["updated_at"] === "string" ? { updatedAt: obj["updated_at"] } : {}),
    ...(typeof obj["source_cli_family"] === "string"
      ? { sourceCliFamily: obj["source_cli_family"] }
      : {}),
  };
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Parses a `MEMORY.md` (or legacy `BOTCAMP_MEMORY.md`) document into its human Markdown (index block removed) and
 * the normalized, deduplicated `CliDiscoveredIntent[]` from the fenced JSON index.
 * Falls back to the last fenced ```json block containing an `intents` array when the
 * index markers are missing (e.g. CLI stdout without markers).
 */
export function parseBotcampMemoryMarkdown(markdown: string): {
  readonly cleanMarkdown: string;
  readonly intents: readonly CliDiscoveredIntent[];
} {
  const source = typeof markdown === "string" ? markdown.replace(/\r\n?/g, "\n") : "";
  let cleanMarkdown = source;
  let rawIntents: readonly unknown[] | null = null;
  let meta: { readonly updatedAt?: string; readonly sourceCliFamily?: string } = {};

  const startIdx = source.lastIndexOf(BOTCAMP_MEMORY_INDEX_START);
  const endIdx =
    startIdx >= 0
      ? source.indexOf(BOTCAMP_MEMORY_INDEX_END, startIdx + BOTCAMP_MEMORY_INDEX_START.length)
      : -1;
  if (startIdx >= 0) {
    const innerEnd = endIdx >= 0 ? endIdx : source.length;
    const inner = source.slice(startIdx + BOTCAMP_MEMORY_INDEX_START.length, innerEnd);
    const parsed = tryParseJson(stripJsonFence(inner));
    rawIntents = extractIntentArray(parsed);
    meta = readIndexMeta(parsed);
    const tailStart =
      endIdx >= 0 ? endIdx + BOTCAMP_MEMORY_INDEX_END.length : source.length;
    cleanMarkdown = `${source.slice(0, startIdx)}${source.slice(tailStart)}`;
  } else {
    const fenceRegex = /```json[^\n]*\n([\s\S]*?)```/g;
    let match: RegExpExecArray | null;
    let lastMatch: { readonly full: string; readonly intents: readonly unknown[]; readonly parsed: unknown } | null =
      null;
    while ((match = fenceRegex.exec(source)) !== null) {
      const parsed = tryParseJson((match[1] ?? "").trim());
      const intents = extractIntentArray(parsed);
      if (intents !== null) {
        lastMatch = { full: match[0], intents, parsed };
      }
    }
    if (lastMatch !== null) {
      rawIntents = lastMatch.intents;
      meta = readIndexMeta(lastMatch.parsed);
      cleanMarkdown = source.replace(lastMatch.full, "");
    }
  }

  const normalized: CliDiscoveredIntent[] = [];
  for (const raw of rawIntents ?? []) {
    const intent = normalizeCliDiscoveredIntent(raw, {
      ...(meta.sourceCliFamily !== undefined ? { sourceCliFamily: meta.sourceCliFamily } : {}),
      ...(meta.updatedAt !== undefined ? { now: meta.updatedAt } : {}),
    });
    if (intent !== null) {
      normalized.push(intent);
    }
  }

  return Object.freeze({
    cleanMarkdown: cleanMarkdown.replace(/\n{3,}/g, "\n\n").trim(),
    intents: mergeCliDiscoveredIntents(normalized),
  });
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

type SectionKey = "context" | "explicit" | "latent" | "evolution" | "other";

function classifyHeading(heading: string): SectionKey {
  if (/最近在忙什么|工作上下文|working context/i.test(heading)) {
    return "context";
  }
  if (/手头在忙|显性需求|explicit needs?/i.test(heading)) {
    return "explicit";
  }
  if (/帮你留心|潜在需求|latent needs?/i.test(heading)) {
    return "latent";
  }
  if (/整理记录|记忆进化日志|进化日志|evolution log/i.test(heading)) {
    return "evolution";
  }
  return "other";
}

export interface BotcampMemorySections {
  /** User / CLI-authored working-context Markdown (no generated intent lists). */
  readonly contextMarkdown: string;
  /** Previous evolution log bullet entries (without the leading `- `), newest first. */
  readonly evolutionLog: readonly string[];
}

/**
 * Splits a (clean or full) memory Markdown body into the free-form working-context
 * section and the evolution-log entries, dropping regenerated intent sections and the
 * document title. Unknown `##` sections are kept inside the working context.
 */
export function extractBotcampMemorySections(markdown: string): BotcampMemorySections {
  const source = parseBotcampMemoryMarkdown(markdown).cleanMarkdown;
  const lines = source.split("\n");
  const looksStructured = lines.some(
    (line) => /^##\s+/.test(line) && classifyHeading(line) !== "other",
  );
  if (!looksStructured) {
    const withoutTitle = source.replace(new RegExp(`${MEMORY_TITLE_LINE_RE.source}\\n?`, "i"), "");
    return Object.freeze({
      contextMarkdown: withoutTitle
        .replace(/^>\s*(?:BotCamp|平时用电脑上的助手)[^\n]*\n?/m, "")
        .trim(),
      evolutionLog: Object.freeze([]),
    });
  }

  const contextLines: string[] = [];
  const evolution: string[] = [];
  let current: SectionKey | "preamble" = "preamble";
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      const key = classifyHeading(line);
      current = key;
      if (key === "other") {
        contextLines.push(line.replace(/^##\s+/, "### "));
      }
      continue;
    }
    if (current === "preamble") {
      if (!MEMORY_TITLE_LINE_RE.test(line) && !MEMORY_BLURB_LINE_RE.test(line)) {
        contextLines.push(line);
      }
      continue;
    }
    if (current === "context" || current === "other") {
      contextLines.push(line);
    } else if (current === "evolution") {
      const entry = /^\s*[-*]\s+(.+)$/.exec(line);
      if (entry?.[1] !== undefined) {
        evolution.push(entry[1].trim());
      }
    }
  }
  const contextMarkdown = contextLines
    .join("\n")
    .replace(/^\s*_（(?:暂无工作上下文|还没记下最近在忙什么)[^\n]*）_\s*$/m, "")
    .trim();
  return Object.freeze({
    contextMarkdown,
    evolutionLog: Object.freeze(sortEvolutionLog(evolution)),
  });
}

const LEADING_ISO_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)/;

/** Deduplicates evolution entries and orders timestamped ones newest-first (stable). */
function sortEvolutionLog(entries: readonly string[]): readonly string[] {
  const unique = [...new Set(entries)];
  const stamp = (entry: string): number => {
    const match = LEADING_ISO_RE.exec(entry);
    const parsed = match?.[1] !== undefined ? Date.parse(match[1]) : Number.NaN;
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  return unique
    .map((entry, index) => ({ entry, index, ts: stamp(entry) }))
    .sort((a, b) => (b.ts === a.ts ? a.index - b.index : b.ts > a.ts ? 1 : -1))
    .map((item) => item.entry);
}

// ---------------------------------------------------------------------------
// Serialize
// ---------------------------------------------------------------------------

const PRIORITY_LABEL_ZH: Readonly<Record<CliIntentPriority, string>> = Object.freeze({
  high: "高",
  medium: "中",
  low: "低",
});

const STATUS_LABEL_ZH: Readonly<Record<CliIntentStatus, string>> = Object.freeze({
  new: "新发现",
  active: "进行中",
  scheduled: "已排程",
  completed: "已完成",
  dismissed: "已忽略",
});

const CADENCE_LABEL_ZH: Readonly<Record<CliIntentRecommendedCadence, string>> =
  Object.freeze({
    daily: "每天",
    weekdays: "工作日",
    weekly: "每周",
    interval: "定时间隔",
  });

function singleLine(text: string): string {
  return neutralizeIndexMarkers(text.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim());
}

/** Prevents human-section text from ever forging the machine index markers. */
function neutralizeIndexMarkers(text: string): string {
  return text.replace(/<!--/g, "&lt;!--");
}

function renderIntentBlock(intent: CliDiscoveredIntent): string {
  const checkbox = intent.status === "completed" ? "[x]" : "[ ]";
  const titleText =
    intent.status === "dismissed" ? `~~${singleLine(intent.title)}~~` : `**${singleLine(intent.title)}**`;
  const meta = [
    `优先级 ${PRIORITY_LABEL_ZH[intent.priority]}`,
    `状态 ${STATUS_LABEL_ZH[intent.status]}`,
    `建议节奏 ${CADENCE_LABEL_ZH[intent.recommended_cadence]} ${intent.recommended_run_time_local}`,
    `来源 ${singleLine(intent.source_cli_family)}`,
  ].join(" · ");
  const lines = [`- ${checkbox} ${titleText} — ${meta} \`${intent.intent_id}\``];
  if (intent.summary.length > 0) {
    lines.push(`  - 摘要：${singleLine(intent.summary)}`);
  }
  if (intent.evidence_note.length > 0) {
    lines.push(`  - 证据：${singleLine(intent.evidence_note)}`);
  }
  if (intent.suggested_prompt.length > 0) {
    lines.push(`  - 建议指令：${singleLine(intent.suggested_prompt)}`);
  }
  if (intent.linked_schedule_id !== null) {
    lines.push(`  - 关联排程：\`${singleLine(intent.linked_schedule_id)}\``);
  }
  return lines.join("\n");
}

const STATUS_SORT_ORDER: Readonly<Record<CliIntentStatus, number>> = Object.freeze({
  active: 0,
  new: 1,
  scheduled: 2,
  completed: 3,
  dismissed: 4,
});
const PRIORITY_SORT_ORDER: Readonly<Record<CliIntentPriority, number>> = Object.freeze({
  high: 0,
  medium: 1,
  low: 2,
});

function sortIntentsForDisplay(
  intents: readonly CliDiscoveredIntent[],
): readonly CliDiscoveredIntent[] {
  return [...intents].sort(
    (a, b) =>
      STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status] ||
      PRIORITY_SORT_ORDER[a.priority] - PRIORITY_SORT_ORDER[b.priority],
  );
}

function redactIntent(intent: CliDiscoveredIntent): CliDiscoveredIntent {
  return Object.freeze({
    ...intent,
    title: redactBotcampMemorySecrets(intent.title),
    summary: redactBotcampMemorySecrets(intent.summary),
    evidence_note: redactBotcampMemorySecrets(intent.evidence_note),
    suggested_prompt: redactBotcampMemorySecrets(intent.suggested_prompt),
  });
}

export interface SerializeBotcampMemoryParams {
  readonly bodyMarkdown?: string;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly updatedAt: string;
  readonly sourceCliFamily: string;
  readonly inspectedSources?: readonly string[];
}

/**
 * Renders a clean, structured 「我的小本本」`MEMORY.md`:
 * title + 最近在忙什么 + 手头在忙的事 + 帮你留心到的事 + 整理记录 + fenced JSON index.
 * `bodyMarkdown` may be free-form context or a previous full memory document; previous
 * generated sections are regenerated (not duplicated) and the evolution log is carried
 * forward with a new entry prepended. Intents are deduplicated with sticky statuses
 * preserved and every text field is secret-redacted.
 */
export function serializeBotcampMemoryMarkdown(params: SerializeBotcampMemoryParams): string {
  const updatedAt = normalizeIsoTimestamp(params.updatedAt, new Date().toISOString());
  const sourceCliFamily = singleLine(params.sourceCliFamily) || "unknown";
  const sections = extractBotcampMemorySections(params.bodyMarkdown ?? "");
  const contextMarkdown = neutralizeIndexMarkers(
    redactBotcampMemorySecrets(sections.contextMarkdown),
  );
  const intents = mergeCliDiscoveredIntents(params.intents.map(redactIntent));
  const explicit = sortIntentsForDisplay(intents.filter((i) => i.kind === "explicit"));
  const latent = sortIntentsForDisplay(intents.filter((i) => i.kind === "latent"));
  const inspected = (params.inspectedSources ?? [])
    .map((s) => singleLine(redactBotcampMemorySecrets(s)))
    .filter((s) => s.length > 0);

  const openCount = (list: readonly CliDiscoveredIntent[]): number =>
    list.filter((i) => i.status !== "completed" && i.status !== "dismissed").length;

  const newLogEntry = [
    updatedAt,
    `记录助手 ${sourceCliFamily}`,
    `手头在忙 ${String(explicit.length)} 件（还没做完 ${String(openCount(explicit))}）`,
    `帮你留心 ${String(latent.length)} 件（还要跟进 ${String(openCount(latent))}）`,
    ...(inspected.length > 0
      ? [`翻看了：${inspected.slice(0, 8).join("、")}${inspected.length > 8 ? " 等" : ""}`]
      : []),
  ].join(" · ");
  const evolutionLog = [
    newLogEntry,
    ...sections.evolutionLog
      .map((entry) =>
        neutralizeIndexMarkers(redactBotcampMemorySecrets(entry).replace(/\s*\n\s*/g, " ")),
      )
      .filter((entry) => !entry.startsWith(updatedAt)),
  ].slice(0, BOTCAMP_MEMORY_MAX_EVOLUTION_LOG_ENTRIES);

  const index = {
    schema: BOTCAMP_MEMORY_INDEX_SCHEMA,
    updated_at: updatedAt,
    source_cli_family: sourceCliFamily,
    inspected_sources: inspected,
    intents,
  };
  // Escape `<` so no string value can ever forge the closing index marker.
  const indexJson = JSON.stringify(index, null, 2).replace(/</g, "\\u003c");

  const out = [
    BOTCAMP_MEMORY_HEADING,
    "",
    `> 平时用电脑上的助手做过的事，顺手帮你记在小本本上，到点替你盯着。最近整理 ${updatedAt} · 记录助手：${sourceCliFamily}（可直接手动编辑；绝不记录任何密钥 / Token / 凭据）。`,
    "",
    "## 最近在忙什么",
    "",
    contextMarkdown.length > 0
      ? contextMarkdown
      : "_（还没记下最近在忙什么，等电脑上的助手第一次顺手整理后补上）_",
    "",
    "## 手头在忙的事",
    "",
    explicit.length > 0
      ? explicit.map(renderIntentBlock).join("\n")
      : "_（手头暂时没有在忙的事）_",
    "",
    "## 帮你留心到的事",
    "",
    latent.length > 0
      ? latent.map(renderIntentBlock).join("\n")
      : "_（暂时没有需要帮你留心的事）_",
    "",
    "## 整理记录",
    "",
    evolutionLog.map((entry) => `- ${entry}`).join("\n"),
    "",
    BOTCAMP_MEMORY_INDEX_START,
    "```json",
    indexJson,
    "```",
    BOTCAMP_MEMORY_INDEX_END,
    "",
  ];
  return out.join("\n");
}
