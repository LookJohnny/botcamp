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

/**
 * 3-tier notebook taxonomy:
 * - an **event** (`CliMemoryEventGroup`) is one real project / matter in the user's life,
 * - a **todo** (`entry_tier: "todo"`) is one individually schedulable item under an event,
 * - a **preference** (`entry_tier: "preference"`) is a tool / collaboration habit or background
 *   guardrail that is remembered but never shown as a standalone event.
 */
export type CliEntryTier = "todo" | "preference";
export type CliEventCategory =
  | "product_dev"
  | "business_research"
  | "fundraising_strategy"
  | "site_ops"
  | "daily_routine"
  | "general";

export const CLI_ENTRY_TIERS: readonly CliEntryTier[] = Object.freeze(["todo", "preference"]);
export const CLI_EVENT_CATEGORIES: readonly CliEventCategory[] = Object.freeze([
  "product_dev",
  "business_research",
  "fundraising_strategy",
  "site_ops",
  "daily_routine",
  "general",
]);
export const CLI_EVENT_CATEGORY_LABEL_ZH: Readonly<Record<CliEventCategory, string>> =
  Object.freeze({
    product_dev: "产品研发",
    business_research: "业务与调研",
    fundraising_strategy: "融资与商业",
    site_ops: "网站与发布",
    daily_routine: "日常习惯",
    general: "其他事项",
  });

export function isCliEntryTier(value: unknown): value is CliEntryTier {
  return value === "todo" || value === "preference";
}

export function isCliEventCategory(value: unknown): value is CliEventCategory {
  return typeof value === "string" && (CLI_EVENT_CATEGORIES as readonly string[]).includes(value);
}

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
  /** `todo` (shown under an event) or `preference` (remembered habit, never a standalone event). */
  readonly entry_tier?: CliEntryTier;
  /** Stable key shared by every todo of the same project / matter (e.g. `evt_botcamp`). */
  readonly event_key?: string;
  /** Human headline of the event this todo belongs to (e.g. 「BotCamp 产品打磨与发布」). */
  readonly event_title?: string;
  readonly event_category?: CliEventCategory;
}

/** One real project / matter, grouping its individually schedulable todos. */
export interface CliMemoryEventGroup {
  readonly event_key: string;
  readonly event_title: string;
  readonly event_category: CliEventCategory;
  readonly category_label_zh: string;
  readonly summary: string;
  readonly source_cli_families: readonly string[];
  readonly why_grouped_note: string;
  readonly todos: readonly CliDiscoveredIntent[];
  readonly scheduled_todo_count: number;
  readonly completed_todo_count: number;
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

/** Keep Runner completion summaries and API receipt verification byte-for-byte identical. */
export function buildCliMemoryCallbackSummaryZh(params: {
  readonly family: string;
  readonly pulseMode: CliMemoryPulseMode;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly newCount: number;
  readonly inspectedCount: number;
  readonly channel: "workspace_file" | "assistant_stdout";
  readonly unchanged?: boolean;
}): string {
  const explicitOpen = params.intents.filter(
    (i) => i.kind === "explicit" && i.status !== "completed" && i.status !== "dismissed",
  ).length;
  const latentOpen = params.intents.filter(
    (i) => i.kind === "latent" && i.status !== "completed" && i.status !== "dismissed",
  ).length;
  const lead =
    params.pulseMode === "feedback"
      ? `已按你说的改好小本本（${BOTCAMP_MEMORY_FILENAME}）`
      : `已顺手帮你整理好小本本（${BOTCAMP_MEMORY_FILENAME}）`;
  const top = params.intents
    .filter((i) => i.status === "new" || i.status === "active")
    .slice(0, 3)
    .map((i) => `「${i.title}」`)
    .join("、");
  return [
    ...(params.unchanged === true ? ["这次没发现什么新变化。"] : []),
    `${lead}：手头在忙 ${String(explicitOpen)} 件、帮你留心 ${String(latentOpen)} 件。`,
    `这次新记下 ${String(params.newCount)} 件，${params.family} 翻看了 ${String(params.inspectedCount)} 处电脑上的助手记录${params.channel === "assistant_stdout" ? "（内容从助手回复里带回）" : ""}。`,
    ...(top.length > 0 ? [`可以先看看：${top}。`] : []),
  ].join("");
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
    .replace(/(?:bcsync|bcs|bcrm)_[A-Za-z0-9_-]{6,}/gi, "[REDACTED_TOKEN]")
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
    ...normalizeCliIntentTaxonomyFields(obj),
  });
}

/** Normalizes a free-form event key into `evt_<slug>` (or `null` when unusable). */
export function normalizeCliEventKey(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/^evt[_-]/, "")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return slug.length > 0 ? `evt_${slug}` : null;
}

/**
 * Extracts the optional taxonomy fields (`entry_tier`, `event_key`, `event_title`,
 * `event_category`) from an untrusted object. Only valid fields are returned, so intents
 * without taxonomy data stay byte-for-byte identical to the pre-taxonomy shape.
 */
export function normalizeCliIntentTaxonomyFields(obj: Readonly<Record<string, unknown>>): {
  readonly entry_tier?: CliEntryTier;
  readonly event_key?: string;
  readonly event_title?: string;
  readonly event_category?: CliEventCategory;
} {
  const tierRaw =
    typeof obj["entry_tier"] === "string" ? obj["entry_tier"].trim().toLowerCase() : "";
  const categoryRaw =
    typeof obj["event_category"] === "string" ? obj["event_category"].trim().toLowerCase() : "";
  const eventKey = normalizeCliEventKey(obj["event_key"]);
  const eventTitle = redactBotcampMemorySecrets(asTrimmedString(obj["event_title"], 80)).replace(
    /\s+/g,
    " ",
  );
  return {
    ...(isCliEntryTier(tierRaw) ? { entry_tier: tierRaw } : {}),
    ...(eventKey !== null ? { event_key: eventKey } : {}),
    ...(eventTitle.length > 0 ? { event_title: eventTitle } : {}),
    ...(isCliEventCategory(categoryRaw) ? { event_category: categoryRaw } : {}),
  };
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
    ...pickDefinedTaxonomy(next, previous),
  });
}

function pickDefinedTaxonomy(
  next: CliDiscoveredIntent,
  previous: CliDiscoveredIntent,
): Partial<Pick<CliDiscoveredIntent, "entry_tier" | "event_key" | "event_title" | "event_category">> {
  const entryTier = next.entry_tier ?? previous.entry_tier;
  const eventKey = next.event_key ?? previous.event_key;
  const eventTitle = next.event_title ?? previous.event_title;
  const eventCategory = next.event_category ?? previous.event_category;
  return {
    ...(entryTier !== undefined ? { entry_tier: entryTier } : {}),
    ...(eventKey !== undefined ? { event_key: eventKey } : {}),
    ...(eventTitle !== undefined ? { event_title: eventTitle } : {}),
    ...(eventCategory !== undefined ? { event_category: eventCategory } : {}),
  };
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

// ---------------------------------------------------------------------------
// 3-tier taxonomy: event → todo, plus non-event preferences
// ---------------------------------------------------------------------------

/** Meta memory-system self-reference (the notebook maintaining itself). */
const META_MEMORY_PREFERENCE_RES: readonly RegExp[] = Object.freeze([
  /跨\s*CLI\s*(?:的)?记忆.*(?:防遗忘|收敛)/i,
  /(?:防遗忘|收敛).*跨\s*CLI\s*(?:的)?记忆/i,
  /自动整理.*小本本|小本本.*自动整理/,
  /维护\s*(?:BOTCAMP_)?MEMORY\.md/i,
]);

/** Meta AI / CLI execution friction and interaction habits. */
const META_TOOL_FRICTION_PREFERENCE_RES: readonly RegExp[] = Object.freeze([
  /(?:长耗时|Swarm|Codex|Claude|Gemini|Antigravity|Agent|CLI).*(?:进度心跳|卡顿超时|超时护栏|黑盒等待|卡住|卡死)/i,
  /(?:进度心跳|卡顿超时|黑盒等待).*(?:长耗时|Swarm|Codex|Agent|CLI|任务)/i,
  /是卡住了吗|为什么.{0,24}(?:这么|那么|好)?慢/,
  /(?:代码风格|回复风格|回答风格|汇报方式|输出格式).*(?:偏好|习惯)/,
]);

/** Background local-machine / architecture guardrails (only for unscheduled latent items). */
const META_GUARDRAIL_PREFERENCE_RES: readonly RegExp[] = Object.freeze([
  /磁盘空间.*(?:体检|清理|巡检)/,
  /凭据安全|防泄漏提醒|密钥轮换提醒/,
  /容量基线|架构演进债务/,
  /发版前.*实机回归.*体检|发版前实机回归/,
]);

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

/**
 * Decides whether an intent is a real todo (shown under an event) or a remembered
 * preference / background guardrail (never a standalone event).
 *
 * - An explicit `entry_tier` always wins (users and CLIs can promote / demote).
 * - Without one, anything the user scheduled stays a visible `todo`.
 * - Otherwise meta memory self-reference, AI / CLI friction habits, and latent
 *   local-machine / architecture guardrails are demoted to `preference`.
 */
export function inferCliEntryTier(intent: CliDiscoveredIntent): CliEntryTier {
  if (intent.entry_tier !== undefined) {
    return intent.entry_tier;
  }
  if (intent.status === "scheduled" || Boolean(intent.linked_schedule_id)) {
    return "todo";
  }
  const title = intent.title;
  const haystack = intent.kind === "latent" ? `${title}\n${intent.summary}` : title;
  if (matchesAny(title, META_MEMORY_PREFERENCE_RES)) {
    return "preference";
  }
  if (matchesAny(haystack, META_TOOL_FRICTION_PREFERENCE_RES)) {
    return "preference";
  }
  if (intent.kind === "latent" && matchesAny(title, META_GUARDRAIL_PREFERENCE_RES)) {
    return "preference";
  }
  return "todo";
}

interface KnownCliEventRule {
  readonly event_key: string;
  readonly event_title: string;
  readonly event_category: CliEventCategory;
  /** Short project name used in the grouping note. */
  readonly project_label: string;
  readonly title_re: RegExp;
  readonly summary_re: RegExp;
}

/** Projects observed on this machine, matched before the generic proper-noun fallback. */
const KNOWN_CLI_EVENT_RULES: readonly KnownCliEventRule[] = Object.freeze([
  {
    event_key: "evt_botcamp",
    event_title: "BotCamp 产品打磨与发布",
    event_category: "product_dev",
    project_label: "BotCamp",
    title_re: /botcamp/i,
    summary_re: /\bbotcamp\b/i,
  },
  {
    event_key: "evt_chinadoctorlink",
    event_title: "ChinaDoctorLink 北美赴华医疗",
    event_category: "business_research",
    project_label: "ChinaDoctorLink",
    title_re: /chinadoctorlink|北美赴华|赴华.*医疗|跨境医疗|种植牙|关节置换/i,
    summary_re: /北美赴华|赴华.*医疗|跨境医疗|种植牙|关节置换/i,
  },
  {
    event_key: "evt_nous_oversight",
    event_title: "Nous Oversight 融资 BP 定稿",
    event_category: "fundraising_strategy",
    project_label: "Nous Oversight",
    title_re: /nous\s*oversight|AI\s*安全.*(?:融资|BP)|(?:融资|BP).*AI\s*安全/i,
    summary_re: /nous\s*oversight/i,
  },
  {
    event_key: "evt_lovelyjoy",
    event_title: "LovelyJoy 多语言官网上线",
    event_category: "site_ops",
    project_label: "LovelyJoy",
    title_re: /lovely\s*joy/i,
    summary_re: /lovely\s*joy/i,
  },
  {
    event_key: "evt_morning_brief",
    event_title: "工作日晨间简报",
    event_category: "daily_routine",
    project_label: "晨间简报",
    title_re: /晨间简报|早报|07:30/,
    summary_re: /晨间简报|早报/,
  },
]);

const KNOWN_CLI_EVENT_RULES_BY_KEY: ReadonlyMap<string, KnownCliEventRule> = new Map(
  KNOWN_CLI_EVENT_RULES.map((rule) => [rule.event_key, rule]),
);

/** Summary-level matching order: multi-site drift notes that mention LovelyJoy land there. */
const SUMMARY_MATCH_ORDER: readonly string[] = Object.freeze([
  "evt_lovelyjoy",
  "evt_nous_oversight",
  "evt_chinadoctorlink",
  "evt_morning_brief",
  "evt_botcamp",
]);

/** Generic technology / vendor words that never name a user project. */
const GENERIC_PROJECT_STOPWORDS: ReadonlySet<string> = new Set(
  [
    "cli", "agent", "agents", "github", "vercel", "https", "http", "ssl", "macos", "sqlite",
    "cron", "api", "app", "apps", "dmg", "pdf", "json", "yaml", "markdown", "readme",
    "memory.md", "botcamp_memory.md", "agents.md", "claude.md", "gemini.md", "codex",
    "claude", "gemini", "antigravity", "cursor", "swarm", "openai", "anthropic", "slack",
    "gmail", "whatsapp", "icloud", "google", "apple", "windows", "linux", "ios", "android",
    "pnpm", "npm", "node", "react", "typescript", "javascript", "python", "postgresql",
    "redis", "cdn", "sse", "dns", "www", "url", "sdk", "oauth", "token", "docker", "ui",
    "ux", "release", "pitch", "deck", "demo", "todo", "bug", "pr", "mvp", "saas", "hub",
  ].map((word) => word.toLowerCase()),
);

const PROJECT_TOKEN_RE = /[A-Za-z][A-Za-z0-9._-]{2,}/g;
const DOMAIN_TLD_RE = /\.(?:com|cn|io|ai|net|org|app|dev|co|me|xyz)$/i;

interface ProjectToken {
  readonly key: string;
  readonly display: string;
}

function extractProjectTokens(title: string): readonly ProjectToken[] {
  const tokens: ProjectToken[] = [];
  const seen = new Set<string>();
  for (const match of title.matchAll(PROJECT_TOKEN_RE)) {
    const display = match[0].replace(/[._-]+$/, "").replace(DOMAIN_TLD_RE, "");
    const key = display.toLowerCase();
    if (display.length < 3 || GENERIC_PROJECT_STOPWORDS.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    tokens.push({ key, display });
  }
  return tokens;
}

const CATEGORY_INFERENCE_RULES: readonly {
  readonly category: CliEventCategory;
  readonly re: RegExp;
}[] = Object.freeze([
  { category: "fundraising_strategy", re: /融资|\bBP\b|pitch\s*deck|估值|商业计划|投资协议|定价策略|商业化/i },
  { category: "daily_routine", re: /晨间|早报|简报|日报|周报|每日例行|每天例行|作息|习惯|打卡/ },
  { category: "site_ops", re: /官网|网站|站点|域名|\bSSL\b|HTTPS|证书|部署|DNS|Vercel|上线验收/i },
  { category: "business_research", re: /市场|调研|竞品|客户|渠道|访谈|研究|验证.*(?:需求|模式)|医疗/ },
  { category: "product_dev", re: /产品|功能|发版|版本|发布|界面|\bUI\b|打磨|开发|修复|接入|重构|测试|代码|性能|视频/i },
]);

function inferCliEventCategory(text: string): CliEventCategory {
  for (const rule of CATEGORY_INFERENCE_RULES) {
    if (rule.re.test(text)) {
      return rule.category;
    }
  }
  return "general";
}

const TODO_STATUS_RANK: Readonly<Record<CliIntentStatus, number>> = Object.freeze({
  active: 0,
  scheduled: 1,
  new: 2,
  completed: 3,
  dismissed: 4,
});

function isOpenStatus(status: CliIntentStatus): boolean {
  return status !== "completed" && status !== "dismissed";
}

function compareTodos(a: CliDiscoveredIntent, b: CliDiscoveredIntent): number {
  const openA = isOpenStatus(a.status) ? 0 : 1;
  const openB = isOpenStatus(b.status) ? 0 : 1;
  if (openA !== openB) {
    return openA - openB;
  }
  const kindA = a.kind === "explicit" ? 0 : 1;
  const kindB = b.kind === "explicit" ? 0 : 1;
  if (kindA !== kindB) {
    return kindA - kindB;
  }
  return (
    TODO_STATUS_RANK[a.status] - TODO_STATUS_RANK[b.status] ||
    PRIORITY_SORT_ORDER[a.priority] - PRIORITY_SORT_ORDER[b.priority] ||
    (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) ||
    a.intent_id.localeCompare(b.intent_id)
  );
}

/** Removes UUIDs / long hex ids from human-facing grouping copy. */
function scrubIdsForDisplay(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\b(?:intent|int|evt)_[A-Za-z0-9_]{6,}\b/g, "")
    .replace(/\b[0-9a-f]{8,}\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/「\s*」/g, "")
    .trim();
}

function shortTodoTitle(title: string): string {
  const clean = scrubIdsForDisplay(title);
  return clean.length > 32 ? `${clean.slice(0, 31)}…` : clean;
}

type GroupOrigin =
  | { readonly kind: "explicit_key" }
  | { readonly kind: "known"; readonly rule: KnownCliEventRule }
  | { readonly kind: "generic"; readonly display: string }
  | { readonly kind: "solo" };

interface PendingEventGroup {
  readonly event_key: string;
  readonly origin: GroupOrigin;
  readonly members: CliDiscoveredIntent[];
}

function matchKnownRule(intent: CliDiscoveredIntent): KnownCliEventRule | null {
  for (const rule of KNOWN_CLI_EVENT_RULES) {
    if (rule.title_re.test(intent.title)) {
      return rule;
    }
  }
  for (const key of SUMMARY_MATCH_ORDER) {
    const rule = KNOWN_CLI_EVENT_RULES_BY_KEY.get(key);
    if (rule !== undefined && rule.summary_re.test(intent.summary)) {
      return rule;
    }
  }
  return null;
}

function soloEventKey(intent: CliDiscoveredIntent): string {
  return `evt_${stableDigestHex(`solo:${normalizeTitleKey(intent.title)}`).slice(0, 12)}`;
}

function buildEventGroup(pending: PendingEventGroup): CliMemoryEventGroup {
  const todos = [...pending.members].sort(compareTodos);
  const first = todos[0];
  const origin = pending.origin;
  const knownRule =
    origin.kind === "known" ? origin.rule : KNOWN_CLI_EVENT_RULES_BY_KEY.get(pending.event_key);
  const explicitTitle = todos.find((todo) => todo.event_title !== undefined)?.event_title;
  const explicitCategory = todos.find((todo) => todo.event_category !== undefined)?.event_category;
  const corpus = todos.map((todo) => `${todo.title}\n${todo.summary}`).join("\n");

  const eventTitle =
    explicitTitle ??
    knownRule?.event_title ??
    (origin.kind === "generic" ? `${origin.display} 相关推进` : (first?.title ?? "其他事项"));
  const eventCategory: CliEventCategory =
    explicitCategory ?? knownRule?.event_category ?? inferCliEventCategory(corpus);

  const scheduledCount = todos.filter((todo) => todo.status === "scheduled").length;
  const completedCount = todos.filter((todo) => todo.status === "completed").length;
  const openCount = todos.filter((todo) => isOpenStatus(todo.status)).length;
  const families = [...new Set(todos.map((todo) => todo.source_cli_family))]
    .filter((family) => family.length > 0)
    .sort();
  const updatedAt = todos.reduce((latest, todo) => {
    const ts = Date.parse(todo.updated_at);
    return Number.isFinite(ts) && ts > Date.parse(latest) ? todo.updated_at : latest;
  }, first?.updated_at ?? new Date(0).toISOString());

  const nextTodo = todos.find((todo) => isOpenStatus(todo.status) && todo.status !== "scheduled") ??
    todos.find((todo) => isOpenStatus(todo.status));
  const progress = [
    `手头 ${String(openCount - scheduledCount)} 项`,
    ...(scheduledCount > 0 ? [`到点自动盯 ${String(scheduledCount)} 项`] : []),
    ...(completedCount > 0 ? [`已办完 ${String(completedCount)} 项`] : []),
  ].join(" · ");
  const summary = scrubIdsForDisplay(
    openCount === 0
      ? `${eventTitle}：共 ${String(todos.length)} 项待办，已经全部办完。`
      : `${eventTitle}：共 ${String(todos.length)} 项待办（${progress}）${
          nextTodo !== undefined ? `，眼下先推进「${shortTodoTitle(nextTodo.title)}」` : ""
        }。`,
  );

  const familyText = families.length > 0 ? families.join(" · ") : "电脑上的助手";
  let whyGrouped: string;
  if (todos.length <= 1) {
    whyGrouped = `这件事目前只有 1 项待办，来自 ${familyText} 的记录；以后同一件事的新待办会自动收进来。`;
  } else if (origin.kind === "explicit_key") {
    whyGrouped = `助手把这 ${String(todos.length)} 项待办标成了同一件事，所以收在一起；每项仍可单独定时间或交办。`;
  } else {
    const label =
      knownRule?.project_label ?? (origin.kind === "generic" ? origin.display : eventTitle);
    whyGrouped = `这 ${String(todos.length)} 项待办都围绕「${label}」，来自 ${familyText} 的记录，所以收进同一件事里；每项仍可单独定时间或交办。`;
  }

  return Object.freeze({
    event_key: pending.event_key,
    event_title: eventTitle,
    event_category: eventCategory,
    category_label_zh: CLI_EVENT_CATEGORY_LABEL_ZH[eventCategory],
    summary,
    source_cli_families: Object.freeze(families),
    why_grouped_note: scrubIdsForDisplay(whyGrouped),
    todos: Object.freeze(
      todos.map((todo) =>
        Object.freeze({
          ...todo,
          entry_tier: "todo" as const,
          event_key: pending.event_key,
          event_title: eventTitle,
          event_category: eventCategory,
        }),
      ),
    ),
    scheduled_todo_count: scheduledCount,
    completed_todo_count: completedCount,
    updated_at: updatedAt,
  });
}

function compareEvents(a: CliMemoryEventGroup, b: CliMemoryEventGroup): number {
  const openA = a.todos.filter((todo) => isOpenStatus(todo.status));
  const openB = b.todos.filter((todo) => isOpenStatus(todo.status));
  const hasOpenA = openA.length > 0 ? 0 : 1;
  const hasOpenB = openB.length > 0 ? 0 : 1;
  if (hasOpenA !== hasOpenB) {
    return hasOpenA - hasOpenB;
  }
  const topPriority = (list: readonly CliDiscoveredIntent[]): number =>
    list.reduce((best, todo) => Math.min(best, PRIORITY_SORT_ORDER[todo.priority]), 3);
  return (
    topPriority(openA) - topPriority(openB) ||
    b.todos.length - a.todos.length ||
    (Date.parse(b.updated_at) || 0) - (Date.parse(a.updated_at) || 0) ||
    a.event_key.localeCompare(b.event_key)
  );
}

/**
 * Pure, deterministic 3-tier classification of notebook intents:
 *
 * 1. **Step A** — every intent gets an `entry_tier` ({@link inferCliEntryTier}); meta
 *    memory / AI-tool friction / background guardrails become `preferences`.
 * 2. **Step B** — remaining non-dismissed todos are clustered into one
 *    {@link CliMemoryEventGroup} per project / matter: explicit `event_key` first, then the
 *    known projects (BotCamp / ChinaDoctorLink / Nous Oversight / LovelyJoy / 晨间简报), then a
 *    generic shared proper-noun fallback (`<Project> 相关推进`), else a single-todo event.
 *
 * `enrichedIntents` keeps the input order and carries the resolved taxonomy fields on
 * every intent (dismissed ones included) for backwards-compatible flat consumers.
 */
export function classifyAndGroupCliIntents(intents: readonly CliDiscoveredIntent[]): {
  readonly events: readonly CliMemoryEventGroup[];
  readonly preferences: readonly CliDiscoveredIntent[];
  readonly enrichedIntents: readonly CliDiscoveredIntent[];
} {
  const tiers = new Map<string, CliEntryTier>();
  for (const intent of intents) {
    tiers.set(intent.intent_id, inferCliEntryTier(intent));
  }

  const groups = new Map<string, PendingEventGroup>();
  const groupKeyByIntent = new Map<string, string>();
  const addToGroup = (key: string, origin: GroupOrigin, intent: CliDiscoveredIntent): void => {
    const existing = groups.get(key);
    if (existing !== undefined) {
      existing.members.push(intent);
    } else {
      groups.set(key, { event_key: key, origin, members: [intent] });
    }
    groupKeyByIntent.set(intent.intent_id, key);
  };

  // Every non-preference intent (dismissed ones too, for enrichment) gets a group key;
  // only non-dismissed todos are surfaced in `events`.
  const todoCandidates = intents.filter((intent) => tiers.get(intent.intent_id) === "todo");
  const unassigned: CliDiscoveredIntent[] = [];
  for (const intent of todoCandidates) {
    const explicitKey = intent.event_key !== undefined ? normalizeCliEventKey(intent.event_key) : null;
    if (explicitKey !== null) {
      const known = KNOWN_CLI_EVENT_RULES_BY_KEY.get(explicitKey);
      addToGroup(
        explicitKey,
        known !== undefined ? { kind: "known", rule: known } : { kind: "explicit_key" },
        intent,
      );
      continue;
    }
    const rule = matchKnownRule(intent);
    if (rule !== null) {
      addToGroup(rule.event_key, { kind: "known", rule }, intent);
      continue;
    }
    unassigned.push(intent);
  }

  // Generic fallback: the most widely shared project token among still-unassigned todos.
  const tokensByIntent = new Map<string, readonly ProjectToken[]>();
  const tokenFrequency = new Map<string, number>();
  for (const intent of unassigned) {
    const tokens = extractProjectTokens(intent.title);
    tokensByIntent.set(intent.intent_id, tokens);
    if (intent.status === "dismissed") {
      continue;
    }
    for (const token of tokens) {
      tokenFrequency.set(token.key, (tokenFrequency.get(token.key) ?? 0) + 1);
    }
  }
  const displayByToken = new Map<string, string>();
  for (const intent of unassigned) {
    for (const token of tokensByIntent.get(intent.intent_id) ?? []) {
      if (!displayByToken.has(token.key)) {
        displayByToken.set(token.key, token.display);
      }
    }
  }
  for (const intent of unassigned) {
    let best: ProjectToken | null = null;
    let bestCount = 1;
    for (const token of tokensByIntent.get(intent.intent_id) ?? []) {
      const count = tokenFrequency.get(token.key) ?? 0;
      if (count > bestCount) {
        best = token;
        bestCount = count;
      }
    }
    if (best !== null) {
      const display = displayByToken.get(best.key) ?? best.display;
      addToGroup(
        normalizeCliEventKey(best.key) ?? soloEventKey(intent),
        { kind: "generic", display },
        intent,
      );
    } else {
      addToGroup(soloEventKey(intent), { kind: "solo" }, intent);
    }
  }

  // Build visible events from non-dismissed members; keep resolved metadata for every member.
  const resolvedMeta = new Map<
    string,
    { readonly event_key: string; readonly event_title: string; readonly event_category: CliEventCategory }
  >();
  const events: CliMemoryEventGroup[] = [];
  for (const pending of groups.values()) {
    const visible = pending.members.filter((member) => member.status !== "dismissed");
    const built = buildEventGroup(
      visible.length > 0 ? { ...pending, members: visible } : pending,
    );
    resolvedMeta.set(pending.event_key, {
      event_key: built.event_key,
      event_title: built.event_title,
      event_category: built.event_category,
    });
    if (visible.length > 0) {
      events.push(built);
    }
  }
  events.sort(compareEvents);

  const enrichedIntents = intents.map((intent) => {
    const tier = tiers.get(intent.intent_id) ?? "todo";
    const key = groupKeyByIntent.get(intent.intent_id);
    const meta = key !== undefined ? resolvedMeta.get(key) : undefined;
    if (tier === "todo" && meta !== undefined) {
      return Object.freeze({ ...intent, entry_tier: tier, ...meta });
    }
    return Object.freeze({ ...intent, entry_tier: tier });
  });

  const preferences = enrichedIntents
    .filter((intent) => intent.entry_tier === "preference" && intent.status !== "dismissed")
    .sort(compareTodos);

  return Object.freeze({
    events: Object.freeze(events),
    preferences: Object.freeze(preferences),
    enrichedIntents: Object.freeze(enrichedIntents),
  });
}
