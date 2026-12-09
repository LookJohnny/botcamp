import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleMineralTone,
  type CircleSummaryView,
  type ConfigureSyncUpstreamRequest,
  type SyncBookmarkItem,
  type SyncBotMemoryRuleItem,
  type SyncBotMemoryRuleKind,
  type SyncCircleItem,
  type SyncCustomBotItem,
  type SyncDeltaBundle,
  type SyncDeploymentMode,
  type SyncEntityCounts,
  type SyncPreferencesItem,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type SyncReadCursorItem,
  type SyncReplicateResult,
  type SyncSavedNoteItem,
  type SyncStatusView,
  type SyncTaskArtifactItem,
  type SyncTaskItem,
  type SyncTaskVariantCandidateItem,
  type SyncUpstreamState,
  type SyncWorkspaceTaskStatus,
} from "@botcamp/contracts";

const VALID_MINERAL_TONES = new Set<CircleMineralTone>([
  "celadon",
  "terracotta",
  "slate",
  "ochre",
  "plum",
  "moss",
]);

const VALID_MEMORY_RULE_KINDS = new Set<SyncBotMemoryRuleKind>([
  "must_ask",
  "pitfall_avoid",
  "faq_answer",
  "praise_pattern",
]);

const VALID_TASK_STATUSES = new Set<SyncWorkspaceTaskStatus>([
  "queued",
  "running",
  "waiting_approval",
  "stop_requested",
  "delivered",
  "accepted",
  "failed",
  "stopped",
  "verification_required",
]);

const TASK_STATUS_LABELS: Readonly<Record<SyncWorkspaceTaskStatus, string>> =
  Object.freeze({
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

const SAVED_THREAD_CURSOR_ALIAS = "saved_messages";
const DEFAULT_AUTO_SYNC_INTERVAL_MS = 60_000;
const SYNC_HTTP_TIMEOUT_MS = 15_000;
const MAX_PULL_PAGES = 200;
const MAX_PUSH_ARRAY_ITEMS = 500;
const OUTBOUND_PUSH_CHUNK_SIZE = 200;
const SELF_LOOP_ERROR_MESSAGE = "不能将当前服务器自身绑定为上游云端服务器";

const ISO_8601_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface CloudSyncServiceHost {
  readonly deploymentMode: SyncDeploymentMode;
  readonly ensureSavedMessagesThreadId: (actorId: string) => string;
  readonly createSyncedBot: (params: {
    readonly ownerActorId: string;
    readonly item: SyncCustomBotItem;
  }) => string;
  readonly createSyncedCircle: (params: {
    readonly creatorActorId: string;
    readonly item: SyncCircleItem;
  }) => CircleSummaryView;
  readonly joinExistingCircle: (params: {
    readonly circleIdOrSlug: string;
    readonly actorId: string;
  }) => { readonly joined: boolean };
  readonly syncStewardBotPromptForCircle: (params: {
    readonly botActorId: string;
    readonly circleTitle: string;
    readonly manifesto: string;
    readonly stewardRulesZh: string;
  }) => void;
}

export interface CloudSyncServiceOptions {
  readonly db: DatabaseSync;
  readonly runInTransaction: <T>(fn: () => T) => T;
  readonly host: CloudSyncServiceHost;
  readonly fetchImpl?: typeof fetch;
  readonly allowLoopbackSync?: boolean;
  readonly autoSyncIntervalMs?: number;
}

interface SyncUpstreamRow {
  readonly actor_id: string;
  readonly upstream_url: string;
  readonly remote_handle: string;
  readonly remote_token: string;
  readonly auto_sync: number;
  readonly last_pulled_seq: number;
  readonly last_pushed_seq: number;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SyncIdempotencyRow {
  readonly actor_id: string;
  readonly idempotency_key: string;
  readonly client_device_id: string;
  readonly bundle_hash: string;
  readonly applied_count: number;
  readonly latest_seq: number;
  readonly created_at: string;
}

interface SyncEntitySeqRow {
  readonly actor_id: string;
  readonly entity_kind: string;
  readonly entity_key: string;
  readonly content_hash: string;
  readonly sync_seq: number;
  readonly updated_at: string;
}

interface SyncTombstoneRow {
  readonly actor_id: string;
  readonly entity_kind: string;
  readonly entity_key: string;
  readonly deleted_at: string;
  readonly sync_seq: number;
  readonly payload_json: string;
}

interface BookmarkSyncRow {
  readonly post_id: string;
  readonly created_at: string;
}

interface ActorSyncRow {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: "human" | "bot";
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly owner_actor_id: string | null;
  readonly system_prompt: string;
  readonly bot_template_id: string | null;
  readonly bot_ask_questions: string;
  readonly bot_reject_rules: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SavedMessageSyncRow {
  readonly message_id: string;
  readonly thread_id: string;
  readonly seq: number;
  readonly sender_actor_id: string;
  readonly message_kind: string;
  readonly body: string;
  readonly client_message_id: string | null;
  readonly retracted_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface BotMemorySyncRow {
  readonly memory_id: string;
  readonly bot_actor_id: string;
  readonly rule_kind: string;
  readonly rule_text: string;
  readonly created_at: string;
}

interface TaskSyncRow {
  readonly task_id: string;
  readonly title: string;
  readonly goal: string;
  readonly requested_by_actor_id: string;
  readonly assigned_bot_actor_id: string;
  readonly status: string;
  readonly revision: number;
  readonly summary: string;
  readonly deliverable_meta_json: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskArtifactSyncRow {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff: string | null;
  readonly summary: string;
  readonly revision: number;
}

interface CircleSyncRow {
  readonly circle_id: string;
  readonly slug: string;
  readonly title: string;
  readonly mineral_tone: string;
  readonly manifesto: string;
  readonly geo_city: string | null;
  readonly domain_tags_json: string;
  readonly creator_actor_id: string;
  readonly steward_bot_actor_id: string | null;
  readonly steward_rules_zh: string;
  readonly updated_at: string;
  readonly joined_at?: string;
}

interface ReadCursorSyncRow {
  readonly thread_id: string;
  readonly is_saved_messages: number;
  readonly last_read_seq: number;
  readonly updated_at: string;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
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

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeSyncHandle(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function parseIpv4Octets(
  hostname: string,
): readonly [number, number, number, number] | null {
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
  const [a, b, c, d] = nums;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return null;
  }
  return [a, b, c, d];
}

function isBlockedIpv4NonLoopback(
  octets: readonly [number, number, number, number],
): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT + Alibaba 100.100.100.200)
  if (a === 127) return true; // 127.0.0.0/8 (loopback checked explicitly before this)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (AWS/GCP/Azure metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast + reserved + broadcast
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

function isMetadataOrPrivateHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    host.length === 0 ||
    host === "169.254.169.254" ||
    host === "100.100.100.200" ||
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

  const ipv4 = parseIpv4Octets(host);
  if (ipv4 !== null) {
    return isBlockedIpv4NonLoopback(ipv4);
  }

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
      if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
      if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
      if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8
    }
  }

  return false;
}

function isLocalServerLoopbackDev(): boolean {
  if (process.env["NODE_ENV"] === "production") {
    return false;
  }
  const boundHost = (process.env["HOST"] ?? "127.0.0.1").trim().toLowerCase();
  return (
    boundHost === "" ||
    boundHost === "127.0.0.1" ||
    boundHost === "localhost" ||
    boundHost === "::1"
  );
}

/**
 * Strictly validates a remote BotCamp Cloud Sync upstream URL against SSRF:
 * - Always blocks cloud metadata IPs (169.254.169.254, 100.100.100.200), link-local,
 *   RFC1918 private networks, IPv6 ULA/mapped addresses, and non-HTTP(S) schemes.
 * - Requires `https://` for all non-loopback hosts.
 * - Permits explicit loopback (`127.0.0.1`, `localhost`, `::1`) ONLY when
 *   `BOTCAMP_ALLOW_LOOPBACK_SYNC === "true"`, `options.allowLoopback === true`,
 *   or the server itself is running in local loopback dev mode.
 */
export function assertSafeSyncUpstreamUrl(
  rawUrl: string,
  options?: { readonly allowLoopback?: boolean },
): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "upstream_url must be a non-empty URL.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid upstream_url "${rawUrl}".`,
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url protocol "${parsed.protocol}" is forbidden.`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      "Sync upstream_url must not contain embedded userinfo credentials.",
    );
  }

  const isLoopback = isExplicitLoopbackHost(parsed.hostname);
  const loopbackPermitted =
    options?.allowLoopback === true ||
    process.env["BOTCAMP_ALLOW_LOOPBACK_SYNC"] === "true" ||
    isLocalServerLoopbackDev();

  if (isLoopback) {
    if (!loopbackPermitted) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        400,
        `Loopback sync upstream "${parsed.hostname}" is blocked in production unless BOTCAMP_ALLOW_LOOPBACK_SYNC=true.`,
      );
    }
    return parsed.origin;
  }

  if (isMetadataOrPrivateHost(parsed.hostname)) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url host "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }

  if (parsed.protocol !== "https:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Sync upstream_url must use https:// for non-loopback host "${parsed.hostname}".`,
    );
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function scrubSyncError(raw: string, secretToken?: string | null): string {
  let cleaned = raw;
  if (secretToken && secretToken.trim().length > 0) {
    cleaned = cleaned.split(secretToken.trim()).join("[REDACTED_TOKEN]");
  }
  cleaned = cleaned.replace(/\bbcs_[A-Za-z0-9._-]{6,}/gi, "[REDACTED_TOKEN]");
  return cleaned.slice(0, 320);
}

function isValidIsoTimestamp(raw: string): boolean {
  const match = ISO_8601_TIMESTAMP_RE.exec(raw);
  if (!match) {
    return false;
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const hour = Number.parseInt(match[4] ?? "", 10);
  const minute = Number.parseInt(match[5] ?? "", 10);
  const second = Number.parseInt(match[6] ?? "", 10);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return false;
  }
  const checkUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    checkUtc.getUTCFullYear() !== year ||
    checkUtc.getUTCMonth() !== month - 1 ||
    checkUtc.getUTCDate() !== day
  ) {
    return false;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms);
}

function validateOptionalIsoTimestamp(
  raw: unknown,
  fieldPath: string,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ISO-8601 timestamp at "${fieldPath}": expected string.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !isValidIsoTimestamp(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid ISO-8601 timestamp at "${fieldPath}": "${raw.slice(0, 64)}".`,
    );
  }
  return trimmed;
}

function validateNullableIsoTimestamp(
  raw: unknown,
  fieldPath: string,
): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  return validateOptionalIsoTimestamp(raw, fieldPath);
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return Number.NEGATIVE_INFINITY;
  }
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function compareTimestamps(
  a: string | null | undefined,
  b: string | null | undefined,
  tieBreakerA?: string,
  tieBreakerB?: string,
): number {
  const aMs = parseTimestampMs(a);
  const bMs = parseTimestampMs(b);
  if (aMs !== bMs) {
    return aMs > bMs ? 1 : -1;
  }
  if (
    tieBreakerA !== undefined &&
    tieBreakerB !== undefined &&
    tieBreakerA !== tieBreakerB
  ) {
    return tieBreakerA > tieBreakerB ? 1 : -1;
  }
  return 0;
}

function toCanonicalIso(raw: string): string {
  const ms = parseTimestampMs(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : raw;
}

function assertArrayWithinLimit(
  raw: unknown,
  fieldPath: string,
  maxItems = MAX_PUSH_ARRAY_ITEMS,
): readonly unknown[] {
  if (raw === undefined || raw === null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Sync bundle "${fieldPath}" must be an array.`,
    );
  }
  if (raw.length > maxItems) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Sync bundle "${fieldPath}" exceeds maximum of ${String(maxItems)} items (got ${String(raw.length)}).`,
    );
  }
  return raw;
}

function emptyBundle(): SyncDeltaBundle {
  return Object.freeze({
    preferences: null,
    saved_notes: Object.freeze([]),
    bookmarks: Object.freeze([]),
    custom_bots: Object.freeze([]),
    tasks: Object.freeze([]),
    circles: Object.freeze([]),
    read_cursors: Object.freeze([]),
  });
}

function countBundleItems(bundle: SyncDeltaBundle): number {
  return (
    (bundle.preferences ? 1 : 0) +
    bundle.saved_notes.length +
    (bundle.bookmarks?.length ?? 0) +
    bundle.custom_bots.length +
    bundle.tasks.length +
    bundle.circles.length +
    bundle.read_cursors.length
  );
}

/**
 * Computes a stable, immutable client_sync_id for a Saved Note row in SQLite.
 * NEVER hashes mutable `body` so editing a note via PATCH /im/messages/:id
 * updates the same `client_sync_id` in place without creating duplicates.
 */
function computeNativeSavedNoteSyncId(
  clientMessageId: string | null,
  messageId: string,
): string {
  const trimmed = clientMessageId?.trim();
  if (trimmed && trimmed.length > 0) {
    return trimmed;
  }
  return `sync_note_${messageId}`;
}

/**
 * Fallback deterministic ID ONLY for incoming push items whose caller omitted
 * `client_sync_id` completely.
 */
function computeFallbackIncomingSavedNoteSyncId(
  body: string,
  createdAt: string,
): string {
  return `sync_note_${sha256Hex(`${body.trim()}\n${createdAt}`).slice(0, 24)}`;
}

function computeSavedNoteContentHash(body: string): string {
  return sha256Hex(body.trim());
}

function computePreferencesHash(pref: {
  readonly display_name: string;
  readonly bio: string;
  readonly role_title: string;
  readonly avatar_emoji: string;
  readonly avatar_hue: number;
}): string {
  return sha256Hex(
    canonicalJson({
      display_name: pref.display_name,
      bio: pref.bio,
      role_title: pref.role_title,
      avatar_emoji: pref.avatar_emoji,
      avatar_hue: pref.avatar_hue,
    }),
  );
}

function computeSavedNoteEntityHash(item: SyncSavedNoteItem): string {
  if (item.deleted === true) {
    return sha256Hex(
      canonicalJson({
        client_sync_id: item.client_sync_id,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      client_sync_id: item.client_sync_id,
      content_hash: item.content_hash,
      body: item.body,
      message_kind: item.message_kind ?? "text",
      created_at: item.created_at,
      deleted: false,
    }),
  );
}

function computeBookmarkEntityHash(item: SyncBookmarkItem): string {
  if (item.deleted === true) {
    return sha256Hex(
      canonicalJson({
        post_id: item.post_id,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      post_id: item.post_id,
      deleted: false,
    }),
  );
}

function computeCustomBotEntityHash(item: SyncCustomBotItem): string {
  const normalizedMemoryKeys = item.memory_rules
    .map((m) => `${m.rule_kind}::${m.rule_text.trim()}`)
    .sort();
  return sha256Hex(
    canonicalJson({
      handle: item.handle,
      display_name: item.display_name,
      bio: item.bio,
      role_title: item.role_title,
      avatar_emoji: item.avatar_emoji,
      avatar_hue: item.avatar_hue,
      system_prompt: item.system_prompt,
      ask_questions: item.ask_questions,
      reject_rules: item.reject_rules,
      memory_rules: normalizedMemoryKeys,
    }),
  );
}

function computeTaskEntityHash(item: SyncTaskItem): string {
  return sha256Hex(
    canonicalJson({
      task_id: item.task_id,
      title: item.title,
      goal: item.goal,
      status: item.status,
      revision: item.revision,
      summary: item.summary,
      artifacts: item.artifacts,
      variant_candidates: item.variant_candidates,
      selected_variant_id: item.selected_variant_id,
    }),
  );
}

function computeCircleEntityHash(item: SyncCircleItem): string {
  if (item.deleted === true || item.joined === false) {
    return sha256Hex(
      canonicalJson({
        slug: item.slug.toLowerCase(),
        joined: false,
        deleted: true,
        deleted_at: item.deleted_at ?? item.updated_at,
      }),
    );
  }
  return sha256Hex(
    canonicalJson({
      slug: item.slug.toLowerCase(),
      title: item.title,
      manifesto: item.manifesto,
      steward_rules_zh: item.steward_rules_zh,
      mineral_tone: item.mineral_tone,
      geo_city: item.geo_city,
      joined: true,
    }),
  );
}

function computeReadCursorEntityHash(
  threadId: string,
  lastReadSeq: number,
): string {
  return sha256Hex(
    canonicalJson({
      thread_id: threadId,
      last_read_seq: lastReadSeq,
    }),
  );
}

function sanitizeIncomingBundleWithDigest(raw: unknown): {
  readonly bundle: SyncDeltaBundle;
  readonly requestDigest: string;
} {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Sync push request requires a valid bundle object.",
    );
  }
  const obj = raw as Record<string, unknown>;

  // Stage 1: Validate structure, limits (<= 500), timestamps, and numeric fields
  // WITHOUT injecting `new Date().toISOString()` so `requestDigest` is 100%
  // deterministic across idempotent retries that omit timestamps.

  interface NormalizedPreferencesRaw {
    readonly display_name: string;
    readonly bio: string;
    readonly role_title: string;
    readonly avatar_hue?: number;
    readonly avatar_emoji?: string;
    readonly updated_at?: string;
  }

  let normalizedPref: NormalizedPreferencesRaw | null = null;
  if (
    obj["preferences"] !== null &&
    obj["preferences"] !== undefined &&
    typeof obj["preferences"] === "object" &&
    !Array.isArray(obj["preferences"])
  ) {
    const p = obj["preferences"] as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      p["updated_at"],
      "bundle.preferences.updated_at",
    );
    const displayName =
      typeof p["display_name"] === "string"
        ? p["display_name"].trim().slice(0, 64)
        : "";
    if (displayName.length > 0) {
      normalizedPref = Object.freeze({
        display_name: displayName,
        bio:
          typeof p["bio"] === "string" ? p["bio"].trim().slice(0, 280) : "",
        role_title:
          typeof p["role_title"] === "string"
            ? p["role_title"].trim().slice(0, 80)
            : "",
        ...(typeof p["avatar_hue"] === "number" &&
        Number.isFinite(p["avatar_hue"])
          ? { avatar_hue: Math.abs(Math.round(p["avatar_hue"])) % 360 }
          : {}),
        ...(typeof p["avatar_emoji"] === "string" &&
        p["avatar_emoji"].trim().length > 0
          ? { avatar_emoji: p["avatar_emoji"].trim().slice(0, 8) }
          : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      });
    }
  } else if (
    obj["preferences"] !== null &&
    obj["preferences"] !== undefined
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Sync bundle "preferences" must be an object or null.',
    );
  }

  interface NormalizedSavedNoteRaw {
    readonly client_sync_id?: string;
    readonly content_hash?: string;
    readonly body: string;
    readonly message_kind: "text" | "forward";
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const rawSavedNotes = assertArrayWithinLimit(
    obj["saved_notes"],
    "saved_notes",
  );
  const normalizedSavedNotes: NormalizedSavedNoteRaw[] = [];
  for (let i = 0; i < rawSavedNotes.length; i += 1) {
    const rawNote = rawSavedNotes[i];
    if (!rawNote || typeof rawNote !== "object" || Array.isArray(rawNote)) {
      continue;
    }
    const n = rawNote as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      n["created_at"],
      `bundle.saved_notes[${String(i)}].created_at`,
    );
    const updatedAt = validateOptionalIsoTimestamp(
      n["updated_at"],
      `bundle.saved_notes[${String(i)}].updated_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      n["deleted_at"],
      `bundle.saved_notes[${String(i)}].deleted_at`,
    );
    const deleted = n["deleted"] === true;
    const body = typeof n["body"] === "string" ? n["body"].trim() : "";
    const explicitSyncId =
      typeof n["client_sync_id"] === "string" &&
      n["client_sync_id"].trim().length > 0
        ? n["client_sync_id"].trim().slice(0, 128)
        : undefined;

    if (deleted) {
      if (!explicitSyncId) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `bundle.saved_notes[${String(i)}] with deleted=true requires client_sync_id.`,
        );
      }
    } else if (body.length === 0) {
      continue;
    }

    const explicitContentHash =
      typeof n["content_hash"] === "string" &&
      n["content_hash"].trim().length > 0
        ? n["content_hash"].trim().slice(0, 128)
        : undefined;
    const messageKind: "text" | "forward" =
      n["message_kind"] === "forward" ? "forward" : "text";

    normalizedSavedNotes.push(
      Object.freeze({
        ...(explicitSyncId !== undefined
          ? { client_sync_id: explicitSyncId }
          : {}),
        ...(explicitContentHash !== undefined
          ? { content_hash: explicitContentHash }
          : {}),
        body: body.slice(0, 16_000),
        message_kind: messageKind,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
      }),
    );
  }

  interface NormalizedBookmarkRaw {
    readonly post_id: string;
    readonly created_at?: string;
    readonly updated_at?: string;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
  }

  const rawBookmarks = assertArrayWithinLimit(obj["bookmarks"], "bookmarks");
  const normalizedBookmarks: NormalizedBookmarkRaw[] = [];
  for (let i = 0; i < rawBookmarks.length; i += 1) {
    const rawBm = rawBookmarks[i];
    if (!rawBm || typeof rawBm !== "object" || Array.isArray(rawBm)) {
      continue;
    }
    const bm = rawBm as Record<string, unknown>;
    const createdAt = validateOptionalIsoTimestamp(
      bm["created_at"],
      `bundle.bookmarks[${String(i)}].created_at`,
    );
    const updatedAt = validateOptionalIsoTimestamp(
      bm["updated_at"],
      `bundle.bookmarks[${String(i)}].updated_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      bm["deleted_at"],
      `bundle.bookmarks[${String(i)}].deleted_at`,
    );
    const postId =
      typeof bm["post_id"] === "string"
        ? bm["post_id"].trim().slice(0, 128)
        : "";
    if (postId.length === 0) {
      continue;
    }
    const deleted = bm["deleted"] === true;
    normalizedBookmarks.push(
      Object.freeze({
        post_id: postId,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
        ...(deleted ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
      }),
    );
  }

  interface NormalizedMemoryRuleRaw {
    readonly rule_kind: SyncBotMemoryRuleKind;
    readonly rule_text: string;
    readonly created_at?: string;
  }

  interface NormalizedCustomBotRaw {
    readonly handle: string;
    readonly display_name: string;
    readonly bio: string;
    readonly role_title: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
    readonly system_prompt: string;
    readonly ask_questions: string;
    readonly reject_rules: string;
    readonly memory_rules: readonly NormalizedMemoryRuleRaw[];
    readonly updated_at?: string;
  }

  const rawCustomBots = assertArrayWithinLimit(
    obj["custom_bots"],
    "custom_bots",
  );
  const normalizedCustomBots: NormalizedCustomBotRaw[] = [];
  for (let i = 0; i < rawCustomBots.length; i += 1) {
    const rawBot = rawCustomBots[i];
    if (!rawBot || typeof rawBot !== "object" || Array.isArray(rawBot)) {
      continue;
    }
    const b = rawBot as Record<string, unknown>;
    const botUpdatedAt = validateOptionalIsoTimestamp(
      b["updated_at"],
      `bundle.custom_bots[${String(i)}].updated_at`,
    );
    const handle =
      typeof b["handle"] === "string"
        ? normalizeSyncHandle(b["handle"])
        : null;
    const displayName =
      typeof b["display_name"] === "string"
        ? b["display_name"].trim().slice(0, 64)
        : "";
    const rawRules = assertArrayWithinLimit(
      b["memory_rules"],
      `custom_bots[${String(i)}].memory_rules`,
    );
    const memoryRules: NormalizedMemoryRuleRaw[] = [];
    for (let j = 0; j < rawRules.length; j += 1) {
      const rawRule = rawRules[j];
      if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
        continue;
      }
      const r = rawRule as Record<string, unknown>;
      const ruleCreatedAt = validateOptionalIsoTimestamp(
        r["created_at"],
        `bundle.custom_bots[${String(i)}].memory_rules[${String(j)}].created_at`,
      );
      const kind = r["rule_kind"];
      const text =
        typeof r["rule_text"] === "string"
          ? r["rule_text"].trim().slice(0, 280)
          : "";
      if (
        typeof kind !== "string" ||
        !VALID_MEMORY_RULE_KINDS.has(kind as SyncBotMemoryRuleKind) ||
        text.length === 0
      ) {
        continue;
      }
      memoryRules.push(
        Object.freeze({
          rule_kind: kind as SyncBotMemoryRuleKind,
          rule_text: text,
          ...(ruleCreatedAt !== undefined
            ? { created_at: ruleCreatedAt }
            : {}),
        }),
      );
    }
    if (!handle || displayName.length === 0) {
      continue;
    }
    normalizedCustomBots.push(
      Object.freeze({
        handle,
        display_name: displayName,
        bio:
          typeof b["bio"] === "string" ? b["bio"].trim().slice(0, 280) : "",
        role_title:
          typeof b["role_title"] === "string"
            ? b["role_title"].trim().slice(0, 80)
            : "",
        avatar_emoji:
          typeof b["avatar_emoji"] === "string" &&
          b["avatar_emoji"].trim().length > 0
            ? b["avatar_emoji"].trim().slice(0, 8)
            : "🤖",
        avatar_hue:
          typeof b["avatar_hue"] === "number" &&
          Number.isFinite(b["avatar_hue"])
            ? Math.abs(Math.round(b["avatar_hue"])) % 360
            : 210,
        system_prompt:
          typeof b["system_prompt"] === "string"
            ? b["system_prompt"].trim().slice(0, 8000)
            : "",
        ask_questions:
          typeof b["ask_questions"] === "string"
            ? b["ask_questions"].trim().slice(0, 1000)
            : "",
        reject_rules:
          typeof b["reject_rules"] === "string"
            ? b["reject_rules"].trim().slice(0, 1000)
            : "",
        memory_rules: Object.freeze(memoryRules),
        ...(botUpdatedAt !== undefined ? { updated_at: botUpdatedAt } : {}),
      }),
    );
  }

  interface NormalizedTaskRaw {
    readonly task_id: string;
    readonly title: string;
    readonly goal: string;
    readonly status: SyncWorkspaceTaskStatus;
    readonly revision: number;
    readonly summary: string;
    readonly assigned_bot_handle: string | null;
    readonly artifacts: readonly SyncTaskArtifactItem[];
    readonly variant_candidates: readonly SyncTaskVariantCandidateItem[];
    readonly selected_variant_id: string | null;
    readonly created_at?: string;
    readonly updated_at?: string;
  }

  const rawTasks = assertArrayWithinLimit(obj["tasks"], "tasks");
  const normalizedTasks: NormalizedTaskRaw[] = [];
  for (let i = 0; i < rawTasks.length; i += 1) {
    const rawTask = rawTasks[i];
    if (!rawTask || typeof rawTask !== "object" || Array.isArray(rawTask)) {
      continue;
    }
    const t = rawTask as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      t["updated_at"],
      `bundle.tasks[${String(i)}].updated_at`,
    );
    const createdAt = validateOptionalIsoTimestamp(
      t["created_at"],
      `bundle.tasks[${String(i)}].created_at`,
    );
    const taskId =
      typeof t["task_id"] === "string"
        ? t["task_id"].trim().slice(0, 128)
        : "";
    const title =
      typeof t["title"] === "string" ? t["title"].trim().slice(0, 200) : "";
    const goal =
      typeof t["goal"] === "string" ? t["goal"].trim().slice(0, 4000) : "";
    if (taskId.length === 0 || title.length === 0) {
      continue;
    }
    const rawStatus =
      typeof t["status"] === "string" ? t["status"] : "delivered";
    const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
      rawStatus as SyncWorkspaceTaskStatus,
    )
      ? (rawStatus as SyncWorkspaceTaskStatus)
      : "delivered";
    const revision =
      typeof t["revision"] === "number" &&
      Number.isInteger(t["revision"]) &&
      t["revision"] >= 1
        ? t["revision"]
        : 1;
    const rawArtifacts = assertArrayWithinLimit(
      t["artifacts"],
      `tasks[${String(i)}].artifacts`,
    );
    const artifacts: SyncTaskArtifactItem[] = [];
    for (const rawArt of rawArtifacts) {
      if (!rawArt || typeof rawArt !== "object" || Array.isArray(rawArt)) {
        continue;
      }
      const a = rawArt as Record<string, unknown>;
      const filename =
        typeof a["filename"] === "string"
          ? a["filename"].trim().slice(0, 200)
          : "";
      if (filename.length === 0) continue;
      artifacts.push(
        Object.freeze({
          filename,
          language:
            typeof a["language"] === "string" &&
            a["language"].trim().length > 0
              ? a["language"].trim().slice(0, 40)
              : "text",
          content: typeof a["content"] === "string" ? a["content"] : "",
          unified_diff:
            typeof a["unified_diff"] === "string" ? a["unified_diff"] : null,
          summary:
            typeof a["summary"] === "string"
              ? a["summary"].slice(0, 1000)
              : "",
          revision:
            typeof a["revision"] === "number" &&
            Number.isInteger(a["revision"]) &&
            a["revision"] >= 1
              ? a["revision"]
              : revision,
        }),
      );
    }
    const rawVariants = assertArrayWithinLimit(
      t["variant_candidates"],
      `tasks[${String(i)}].variant_candidates`,
    );
    const variants: SyncTaskVariantCandidateItem[] = [];
    for (const rawVar of rawVariants) {
      if (!rawVar || typeof rawVar !== "object" || Array.isArray(rawVar)) {
        continue;
      }
      const v = rawVar as Record<string, unknown>;
      const variantId =
        typeof v["variant_id"] === "string"
          ? v["variant_id"].trim().slice(0, 80)
          : "";
      const label =
        typeof v["label"] === "string" ? v["label"].trim().slice(0, 120) : "";
      if (variantId.length === 0 || label.length === 0) continue;
      variants.push(
        Object.freeze({
          variant_id: variantId,
          label,
          author_bot_handle:
            typeof v["author_bot_handle"] === "string"
              ? v["author_bot_handle"].trim().slice(0, 64)
              : "assistant",
          author_display_name:
            typeof v["author_display_name"] === "string"
              ? v["author_display_name"].trim().slice(0, 64)
              : "AI 助理",
          summary:
            typeof v["summary"] === "string" ? v["summary"].slice(0, 500) : "",
          filename:
            typeof v["filename"] === "string"
              ? v["filename"].trim().slice(0, 200)
              : "deliverable.md",
          language:
            typeof v["language"] === "string"
              ? v["language"].trim().slice(0, 40)
              : "markdown",
          content: typeof v["content"] === "string" ? v["content"] : "",
        }),
      );
    }
    normalizedTasks.push(
      Object.freeze({
        task_id: taskId,
        title,
        goal: goal || title,
        status,
        revision,
        summary:
          typeof t["summary"] === "string" ? t["summary"].slice(0, 4000) : "",
        assigned_bot_handle:
          typeof t["assigned_bot_handle"] === "string" &&
          t["assigned_bot_handle"].trim().length > 0
            ? t["assigned_bot_handle"].trim().slice(0, 64)
            : null,
        artifacts: Object.freeze(artifacts),
        variant_candidates: Object.freeze(variants),
        selected_variant_id:
          typeof t["selected_variant_id"] === "string" &&
          t["selected_variant_id"].trim().length > 0
            ? t["selected_variant_id"].trim().slice(0, 80)
            : null,
        ...(createdAt !== undefined ? { created_at: createdAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  interface NormalizedCircleRaw {
    readonly slug: string;
    readonly title: string;
    readonly manifesto: string;
    readonly steward_rules_zh: string;
    readonly mineral_tone: CircleMineralTone;
    readonly geo_city: string | null;
    readonly domain_tags?: readonly string[];
    readonly joined: boolean;
    readonly deleted?: boolean;
    readonly deleted_at?: string | null;
    readonly updated_at?: string;
  }

  const rawCircles = assertArrayWithinLimit(obj["circles"], "circles");
  const normalizedCircles: NormalizedCircleRaw[] = [];
  for (let i = 0; i < rawCircles.length; i += 1) {
    const rawCircle = rawCircles[i];
    if (
      !rawCircle ||
      typeof rawCircle !== "object" ||
      Array.isArray(rawCircle)
    ) {
      continue;
    }
    const c = rawCircle as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      c["updated_at"],
      `bundle.circles[${String(i)}].updated_at`,
    );
    const deletedAt = validateNullableIsoTimestamp(
      c["deleted_at"],
      `bundle.circles[${String(i)}].deleted_at`,
    );
    const slug =
      typeof c["slug"] === "string"
        ? c["slug"].trim().toLowerCase().slice(0, 64)
        : "";
    if (slug.length === 0) {
      continue;
    }
    const isLeaveOrDelete = c["joined"] === false || c["deleted"] === true;
    const rawTitle =
      typeof c["title"] === "string" ? c["title"].trim().slice(0, 48) : "";
    if (!isLeaveOrDelete && rawTitle.length < 2) {
      continue;
    }
    const title = rawTitle.length >= 2 ? rawTitle : slug;
    const manifesto =
      typeof c["manifesto"] === "string" && c["manifesto"].trim().length >= 2
        ? c["manifesto"].trim().slice(0, 300)
        : isLeaveOrDelete
          ? ""
          : `${title} 真实同好交流圈`;
    const stewardRules =
      typeof c["steward_rules_zh"] === "string" &&
      c["steward_rules_zh"].trim().length >= 2
        ? c["steward_rules_zh"].trim().slice(0, 600)
        : isLeaveOrDelete
          ? ""
          : "守住圈子真实交流氛围，静默过滤纯水帖与硬广。";
    const rawTone = c["mineral_tone"];
    const mineralTone: CircleMineralTone =
      typeof rawTone === "string" &&
      VALID_MINERAL_TONES.has(rawTone as CircleMineralTone)
        ? (rawTone as CircleMineralTone)
        : "slate";
    const rawDomainTags =
      c["domain_tags"] !== undefined
        ? assertArrayWithinLimit(
            c["domain_tags"],
            `circles[${String(i)}].domain_tags`,
          )
        : undefined;
    const domainTags =
      rawDomainTags !== undefined
        ? Object.freeze(
            rawDomainTags
              .filter(
                (x): x is string =>
                  typeof x === "string" && x.trim().length > 0,
              )
              .map((x) => x.trim().slice(0, 32))
              .slice(0, 10),
          )
        : undefined;

    normalizedCircles.push(
      Object.freeze({
        slug,
        title,
        manifesto,
        steward_rules_zh: stewardRules,
        mineral_tone: mineralTone,
        geo_city:
          typeof c["geo_city"] === "string" && c["geo_city"].trim().length > 0
            ? c["geo_city"].trim().slice(0, 32)
            : null,
        ...(domainTags !== undefined ? { domain_tags: domainTags } : {}),
        joined: !isLeaveOrDelete,
        ...(isLeaveOrDelete ? { deleted: true } : {}),
        ...(deletedAt !== undefined ? { deleted_at: deletedAt } : {}),
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  const rawReadCursors = assertArrayWithinLimit(
    obj["read_cursors"],
    "read_cursors",
  );
  const readCursors: SyncReadCursorItem[] = [];
  for (let i = 0; i < rawReadCursors.length; i += 1) {
    const rawCur = rawReadCursors[i];
    if (!rawCur || typeof rawCur !== "object" || Array.isArray(rawCur)) {
      continue;
    }
    const rc = rawCur as Record<string, unknown>;
    const updatedAt = validateOptionalIsoTimestamp(
      rc["updated_at"],
      `bundle.read_cursors[${String(i)}].updated_at`,
    );
    const threadId =
      typeof rc["thread_id"] === "string"
        ? rc["thread_id"].trim().slice(0, 128)
        : "";
    const lastReadSeq = rc["last_read_seq"];
    if (
      typeof lastReadSeq !== "number" ||
      !Number.isFinite(lastReadSeq) ||
      !Number.isInteger(lastReadSeq) ||
      lastReadSeq < 0
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid read_cursors[${String(i)}].last_read_seq: must be a non-negative integer.`,
      );
    }
    if (threadId.length === 0) {
      continue;
    }
    readCursors.push(
      Object.freeze({
        thread_id: threadId,
        last_read_seq: lastReadSeq,
        ...(updatedAt !== undefined ? { updated_at: updatedAt } : {}),
      }),
    );
  }

  // Compute deterministic request digest BEFORE injecting `new Date().toISOString()` fallbacks
  const requestDigest = sha256Hex(
    canonicalJson({
      preferences: normalizedPref,
      saved_notes: normalizedSavedNotes,
      bookmarks: normalizedBookmarks,
      custom_bots: normalizedCustomBots,
      tasks: normalizedTasks,
      circles: normalizedCircles,
      read_cursors: readCursors,
    }),
  );

  // Stage 2: Materialize fallback ISO timestamps for omitted timestamp fields
  const fallbackNowIso = new Date().toISOString();

  const preferences: SyncPreferencesItem | null = normalizedPref
    ? Object.freeze({
        display_name: normalizedPref.display_name,
        bio: normalizedPref.bio,
        role_title: normalizedPref.role_title,
        ...(normalizedPref.avatar_hue !== undefined
          ? { avatar_hue: normalizedPref.avatar_hue }
          : {}),
        ...(normalizedPref.avatar_emoji !== undefined
          ? { avatar_emoji: normalizedPref.avatar_emoji }
          : {}),
        updated_at: normalizedPref.updated_at ?? fallbackNowIso,
      })
    : null;

  const savedNotes: SyncSavedNoteItem[] = normalizedSavedNotes.map((n) => {
    const isDeleted = n.deleted === true;
    const effectiveDeletedAt = isDeleted
      ? (n.deleted_at ?? n.updated_at ?? fallbackNowIso)
      : n.deleted_at;
    const createdAt =
      n.created_at ??
      (isDeleted ? effectiveDeletedAt ?? fallbackNowIso : fallbackNowIso);
    const updatedAt =
      n.updated_at ??
      (isDeleted ? effectiveDeletedAt ?? createdAt : createdAt);
    const clientSyncId =
      n.client_sync_id ??
      computeFallbackIncomingSavedNoteSyncId(n.body, createdAt);
    const contentHash = n.content_hash ?? computeSavedNoteContentHash(n.body);
    return Object.freeze({
      client_sync_id: clientSyncId,
      content_hash: contentHash,
      body: n.body,
      message_kind: n.message_kind,
      created_at: createdAt,
      updated_at: updatedAt,
      ...(isDeleted ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt } : {}),
    });
  });

  const bookmarks: SyncBookmarkItem[] = normalizedBookmarks.map((bm) => {
    const isDeleted = bm.deleted === true;
    const effectiveDeletedAt = isDeleted
      ? (bm.deleted_at ?? bm.updated_at ?? fallbackNowIso)
      : bm.deleted_at;
    const updatedAt =
      bm.updated_at ??
      (isDeleted
        ? effectiveDeletedAt ?? fallbackNowIso
        : bm.created_at ?? fallbackNowIso);
    const createdAt = bm.created_at ?? updatedAt;
    return Object.freeze({
      post_id: bm.post_id,
      created_at: createdAt,
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const customBots: SyncCustomBotItem[] = normalizedCustomBots.map((b) =>
    Object.freeze({
      handle: b.handle,
      display_name: b.display_name,
      bio: b.bio,
      role_title: b.role_title,
      avatar_emoji: b.avatar_emoji,
      avatar_hue: b.avatar_hue,
      system_prompt: b.system_prompt,
      ask_questions: b.ask_questions,
      reject_rules: b.reject_rules,
      memory_rules: Object.freeze(
        b.memory_rules.map((r) =>
          Object.freeze({
            rule_kind: r.rule_kind,
            rule_text: r.rule_text,
            created_at: r.created_at ?? fallbackNowIso,
          }),
        ),
      ),
      updated_at: b.updated_at ?? fallbackNowIso,
    }),
  );

  const tasks: SyncTaskItem[] = normalizedTasks.map((t) => {
    const updatedAt = t.updated_at ?? fallbackNowIso;
    const createdAt = t.created_at ?? updatedAt;
    return Object.freeze({
      task_id: t.task_id,
      title: t.title,
      goal: t.goal,
      status: t.status,
      revision: t.revision,
      summary: t.summary,
      assigned_bot_handle: t.assigned_bot_handle,
      artifacts: t.artifacts,
      variant_candidates: t.variant_candidates,
      selected_variant_id: t.selected_variant_id,
      created_at: createdAt,
      updated_at: updatedAt,
    });
  });

  const circles: SyncCircleItem[] = normalizedCircles.map((c) => {
    const isDeleted = c.deleted === true || c.joined === false;
    const effectiveDeletedAt = isDeleted
      ? (c.deleted_at ?? c.updated_at ?? fallbackNowIso)
      : c.deleted_at;
    const updatedAt =
      c.updated_at ?? (isDeleted ? effectiveDeletedAt ?? fallbackNowIso : fallbackNowIso);
    return Object.freeze({
      slug: c.slug,
      title: c.title,
      manifesto: c.manifesto,
      steward_rules_zh: c.steward_rules_zh,
      mineral_tone: c.mineral_tone,
      geo_city: c.geo_city,
      ...(c.domain_tags !== undefined ? { domain_tags: c.domain_tags } : {}),
      joined: !isDeleted,
      updated_at: updatedAt,
      ...(isDeleted
        ? { deleted: true, deleted_at: effectiveDeletedAt ?? updatedAt }
        : {}),
    });
  });

  const bundle: SyncDeltaBundle = Object.freeze({
    preferences,
    saved_notes: Object.freeze(savedNotes),
    bookmarks: Object.freeze(bookmarks),
    custom_bots: Object.freeze(customBots),
    tasks: Object.freeze(tasks),
    circles: Object.freeze(circles),
    read_cursors: Object.freeze(readCursors),
  });

  return { bundle, requestDigest };
}

export class CloudSyncService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: CloudSyncServiceHost;
  private readonly fetchImpl: typeof fetch;
  private readonly allowLoopbackSync: boolean;
  private readonly autoSyncIntervalMs: number;
  private readonly serverInstanceId: string;
  private readonly inFlightReplications = new Set<string>();
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: CloudSyncServiceOptions) {
    this.db = options.db;
    this.runInTransaction = options.runInTransaction;
    this.host = options.host;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.allowLoopbackSync = options.allowLoopbackSync === true;
    this.autoSyncIntervalMs =
      options.autoSyncIntervalMs ??
      parsePositiveInt(
        process.env["BOTCAMP_CLOUD_SYNC_INTERVAL_MS"],
        DEFAULT_AUTO_SYNC_INTERVAL_MS,
      );

    this.initSchema();
    this.serverInstanceId = this.ensureServerInstanceId();
    this.ensureAutoSyncTimerState();
  }

  close(): void {
    this.closed = true;
    if (this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
    this.inFlightReplications.clear();
  }

  getServerInstanceId(): string {
    return this.serverInstanceId;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS platform_sync_meta (
        meta_key TEXT PRIMARY KEY,
        meta_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_sync_upstreams (
        actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        upstream_url TEXT NOT NULL,
        remote_handle TEXT NOT NULL,
        remote_token TEXT NOT NULL,
        auto_sync INTEGER NOT NULL DEFAULT 0,
        last_pulled_seq INTEGER NOT NULL DEFAULT 0,
        last_pushed_seq INTEGER NOT NULL DEFAULT 0,
        last_synced_at TEXT DEFAULT NULL,
        last_error TEXT DEFAULT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_sync_idempotency (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        client_device_id TEXT NOT NULL,
        bundle_hash TEXT NOT NULL,
        applied_count INTEGER NOT NULL DEFAULT 0,
        latest_seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS platform_sync_entity_seq (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        entity_kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        sync_seq INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (actor_id, entity_kind, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_entity_seq_actor
        ON platform_sync_entity_seq(actor_id, sync_seq ASC);

      CREATE TABLE IF NOT EXISTS platform_sync_tombstones (
        actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
        entity_kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        sync_seq INTEGER NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (actor_id, entity_kind, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_platform_sync_tombstones_actor
        ON platform_sync_tombstones(actor_id, sync_seq ASC);

      CREATE INDEX IF NOT EXISTS idx_im_messages_thread_client_msg
        ON im_messages(thread_id, client_message_id);
      CREATE INDEX IF NOT EXISTS idx_im_messages_thread_created
        ON im_messages(thread_id, created_at);

      CREATE TRIGGER IF NOT EXISTS trg_sync_saved_note_retracted
      AFTER UPDATE OF retracted_at ON im_messages
      WHEN NEW.retracted_at IS NOT NULL
        AND OLD.retracted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM im_threads t
          WHERE t.thread_id = NEW.thread_id AND t.is_saved_messages = 1
        )
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        )
        SELECT
          t.created_by_actor_id,
          'saved_note',
          CASE
            WHEN NEW.client_message_id IS NOT NULL AND TRIM(NEW.client_message_id) != ''
            THEN TRIM(NEW.client_message_id)
            ELSE 'sync_note_' || NEW.message_id
          END,
          NEW.retracted_at,
          0,
          json_object(
            'created_at', NEW.created_at,
            'message_kind', CASE WHEN NEW.message_kind = 'forward' THEN 'forward' ELSE 'text' END
          )
        FROM im_threads t
        WHERE t.thread_id = NEW.thread_id
          AND t.is_saved_messages = 1
          AND EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = t.created_by_actor_id)
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bookmark_deleted
      AFTER DELETE ON social_bookmarks
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.actor_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        ) VALUES (
          OLD.actor_id,
          'bookmark',
          OLD.post_id,
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          0,
          json_object('created_at', OLD.created_at)
        )
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_bookmark_inserted
      AFTER INSERT ON social_bookmarks
      BEGIN
        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.actor_id
          AND entity_kind = 'bookmark'
          AND entity_key = NEW.post_id;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_circle_left
      AFTER DELETE ON dist_circle_members
      WHEN EXISTS (SELECT 1 FROM platform_actors WHERE actor_id = OLD.actor_id)
        AND EXISTS (SELECT 1 FROM dist_circles WHERE circle_id = OLD.circle_id)
      BEGIN
        INSERT INTO platform_sync_tombstones (
          actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
        )
        SELECT
          OLD.actor_id,
          'circle',
          LOWER(c.slug),
          strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
          0,
          json_object(
            'slug', c.slug,
            'title', c.title,
            'manifesto', c.manifesto,
            'steward_rules_zh', c.steward_rules_zh,
            'mineral_tone', c.mineral_tone,
            'geo_city', c.geo_city
          )
        FROM dist_circles c
        WHERE c.circle_id = OLD.circle_id
        ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
          deleted_at = CASE
            WHEN excluded.deleted_at > platform_sync_tombstones.deleted_at
            THEN excluded.deleted_at
            ELSE platform_sync_tombstones.deleted_at
          END,
          sync_seq = 0,
          payload_json = excluded.payload_json;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_sync_circle_joined
      AFTER INSERT ON dist_circle_members
      BEGIN
        DELETE FROM platform_sync_tombstones
        WHERE actor_id = NEW.actor_id
          AND entity_kind = 'circle'
          AND entity_key = (
            SELECT LOWER(c.slug) FROM dist_circles c WHERE c.circle_id = NEW.circle_id
          );
      END;
    `);
  }

  private ensureServerInstanceId(): string {
    const existing = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'server_instance_id'",
      )
      .get() as { readonly meta_value: string } | undefined;
    if (existing && existing.meta_value.trim().length > 0) {
      return existing.meta_value.trim();
    }
    const id = `srv_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('server_instance_id', ?, ?)`,
      )
      .run(id, nowIso);
    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('sync_seq', '0', ?)`,
      )
      .run(nowIso);
    const reloaded = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'server_instance_id'",
      )
      .get() as { readonly meta_value: string };
    return reloaded.meta_value;
  }

  private getCurrentGlobalSeq(): number {
    const row = this.db
      .prepare(
        "SELECT meta_value FROM platform_sync_meta WHERE meta_key = 'sync_seq'",
      )
      .get() as { readonly meta_value: string } | undefined;
    const parsed = row ? Number.parseInt(row.meta_value, 10) : 0;
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  private nextGlobalSeq(): number {
    const next = this.getCurrentGlobalSeq() + 1;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO platform_sync_meta (meta_key, meta_value, updated_at)
         VALUES ('sync_seq', ?, ?)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value, updated_at = excluded.updated_at`,
      )
      .run(String(next), nowIso);
    return next;
  }

  private ensureAutoSyncTimerState(): void {
    if (this.closed) {
      return;
    }
    let autoCount: number;
    try {
      const row = this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM platform_sync_upstreams WHERE auto_sync = 1",
        )
        .get() as { readonly cnt: number } | undefined;
      autoCount = row?.cnt ?? 0;
    } catch {
      return;
    }

    if (autoCount > 0 && this.autoSyncTimer === null) {
      this.autoSyncTimer = setInterval(() => {
        if (this.closed) {
          return;
        }
        let actorRows: { readonly actor_id: string }[];
        try {
          actorRows = this.db
            .prepare(
              "SELECT actor_id FROM platform_sync_upstreams WHERE auto_sync = 1",
            )
            .all() as { readonly actor_id: string }[];
        } catch {
          return;
        }
        for (const row of actorRows) {
          if (this.inFlightReplications.has(row.actor_id)) {
            continue;
          }
          void this.replicateWithUpstream(row.actor_id).catch(() => {
            // Errors are persisted into platform_sync_upstreams.last_error
          });
        }
      }, this.autoSyncIntervalMs);
      this.autoSyncTimer.unref();
    } else if (autoCount === 0 && this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  private requireActorRow(actorId: string): ActorSyncRow {
    const row = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
      .get(actorId) as unknown as ActorSyncRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Actor "${actorId}" not found.`,
      );
    }
    return row;
  }

  private computeActorCounts(actorId: string): SyncEntityCounts {
    const savedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM im_messages m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE t.direct_pair_key = ? AND m.retracted_at IS NULL`,
      )
      .get(`saved::${actorId}`) as { readonly cnt: number } | undefined;

    const bookmarkRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM social_bookmarks WHERE actor_id = ?")
      .get(actorId) as { readonly cnt: number } | undefined;

    const botRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM platform_actors
         WHERE kind = 'bot'
           AND owner_actor_id = ?
           AND actor_id != 'act_bot_guide'
           AND COALESCE(connector_id, '') != 'builtin-guide'
           AND COALESCE(bot_template_id, '') != 'tpl_circle_steward'`,
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    const taskRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM workspace_tasks WHERE requested_by_actor_id = ?",
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    const circleRow = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM dist_circle_members WHERE actor_id = ?",
      )
      .get(actorId) as { readonly cnt: number } | undefined;

    return Object.freeze({
      saved_messages: savedRow?.cnt ?? 0,
      bookmarks: bookmarkRow?.cnt ?? 0,
      custom_bots: botRow?.cnt ?? 0,
      tasks: taskRow?.cnt ?? 0,
      circles_joined: circleRow?.cnt ?? 0,
    });
  }

  private readUpstreamState(actorId: string): SyncUpstreamState {
    const row = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;
    if (!row) {
      return Object.freeze({
        configured: false,
        upstream_url: null,
        remote_handle: null,
        auto_sync: false,
        last_pulled_seq: 0,
        last_pushed_seq: 0,
        last_synced_at: null,
        last_error: null,
      });
    }
    return Object.freeze({
      configured: true,
      upstream_url: row.upstream_url,
      remote_handle: row.remote_handle,
      auto_sync: row.auto_sync === 1,
      last_pulled_seq: row.last_pulled_seq,
      last_pushed_seq: row.last_pushed_seq,
      last_synced_at: row.last_synced_at,
      last_error: row.last_error,
    });
  }

  private getActorMaxSeq(actorId: string): number {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(sync_seq), 0) AS max_seq FROM platform_sync_entity_seq WHERE actor_id = ?",
      )
      .get(actorId) as { readonly max_seq: number } | undefined;
    const tombRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(sync_seq), 0) AS max_seq FROM platform_sync_tombstones WHERE actor_id = ?",
      )
      .get(actorId) as { readonly max_seq: number } | undefined;
    return Math.max(seqRow?.max_seq ?? 0, tombRow?.max_seq ?? 0);
  }

  private buildSavedNoteTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncSavedNoteItem {
    const payload = safeJsonParse<{
      readonly created_at?: string;
      readonly message_kind?: string;
    }>(tombstone.payload_json, {});
    const createdAt =
      typeof payload.created_at === "string" &&
      isValidIsoTimestamp(payload.created_at)
        ? payload.created_at
        : tombstone.deleted_at;
    return Object.freeze({
      client_sync_id: tombstone.entity_key,
      content_hash: computeSavedNoteContentHash(""),
      body: "",
      message_kind: payload.message_kind === "forward" ? "forward" : "text",
      created_at: createdAt,
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private buildBookmarkTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncBookmarkItem {
    const payload = safeJsonParse<{ readonly created_at?: string }>(
      tombstone.payload_json,
      {},
    );
    const createdAt =
      typeof payload.created_at === "string" &&
      isValidIsoTimestamp(payload.created_at)
        ? payload.created_at
        : undefined;
    return Object.freeze({
      post_id: tombstone.entity_key,
      ...(createdAt !== undefined ? { created_at: createdAt } : {}),
      updated_at: tombstone.deleted_at,
      deleted: true,
      deleted_at: tombstone.deleted_at,
    });
  }

  private buildCircleTombstoneItem(
    tombstone: SyncTombstoneRow,
  ): SyncCircleItem {
    const payload = safeJsonParse<{
      readonly slug?: string;
      readonly title?: string;
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: string;
      readonly geo_city?: string | null;
    }>(tombstone.payload_json, {});
    const circleRow = this.db
      .prepare("SELECT * FROM dist_circles WHERE LOWER(slug) = LOWER(?)")
      .get(tombstone.entity_key) as unknown as CircleSyncRow | undefined;
    const slug = circleRow?.slug ?? payload.slug ?? tombstone.entity_key;
    const title = circleRow?.title ?? payload.title ?? slug;
    const manifesto = circleRow?.manifesto ?? payload.manifesto ?? "";
    const stewardRules =
      circleRow?.steward_rules_zh ?? payload.steward_rules_zh ?? "";
    const rawTone = circleRow?.mineral_tone ?? payload.mineral_tone;
    const mineralTone: CircleMineralTone =
      typeof rawTone === "string" &&
      VALID_MINERAL_TONES.has(rawTone as CircleMineralTone)
        ? (rawTone as CircleMineralTone)
        : "slate";
    const geoCity = circleRow?.geo_city ?? payload.geo_city ?? null;
    return Object.freeze({
      slug,
      title,
      manifesto,
      steward_rules_zh: stewardRules,
      mineral_tone: mineralTone,
      geo_city: geoCity,
      joined: false,
      deleted: true,
      deleted_at: tombstone.deleted_at,
      updated_at: tombstone.deleted_at,
    });
  }

  private collectCurrentActorEntities(actorId: string): {
    readonly preferences: {
      readonly item: SyncPreferencesItem;
      readonly hash: string;
    };
    readonly savedNotes: readonly {
      readonly key: string;
      readonly item: SyncSavedNoteItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly retractedSavedNotes: readonly {
      readonly key: string;
      readonly deletedAt: string;
      readonly payloadJson: string;
    }[];
    readonly bookmarks: readonly {
      readonly key: string;
      readonly item: SyncBookmarkItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly customBots: readonly {
      readonly key: string;
      readonly item: SyncCustomBotItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly tasks: readonly {
      readonly key: string;
      readonly item: SyncTaskItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly circles: readonly {
      readonly key: string;
      readonly item: SyncCircleItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
    readonly readCursors: readonly {
      readonly key: string;
      readonly item: SyncReadCursorItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[];
  } {
    const actor = this.requireActorRow(actorId);

    // 1. Preferences (hash includes avatar_emoji & avatar_hue; ignores online_state)
    const existingPrefSeq = this.db
      .prepare(
        `SELECT content_hash, updated_at FROM platform_sync_entity_seq
         WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
      )
      .get(actorId) as
      | { readonly content_hash: string; readonly updated_at: string }
      | undefined;
    const prefHash = computePreferencesHash({
      display_name: actor.display_name,
      bio: actor.bio,
      role_title: actor.role_title,
      avatar_emoji: actor.avatar_emoji,
      avatar_hue: actor.avatar_hue,
    });
    const prefUpdatedAt =
      existingPrefSeq && existingPrefSeq.content_hash === prefHash
        ? existingPrefSeq.updated_at
        : actor.updated_at;
    const preferences: SyncPreferencesItem = Object.freeze({
      display_name: actor.display_name,
      bio: actor.bio,
      role_title: actor.role_title,
      avatar_hue: actor.avatar_hue,
      avatar_emoji: actor.avatar_emoji,
      updated_at: prefUpdatedAt,
    });

    // 2. Saved Messages notes (live + retracted for tombstone propagation)
    const allSavedRows = this.db
      .prepare(
        `SELECT m.message_id, m.thread_id, m.seq, m.sender_actor_id,
                m.message_kind, m.body, m.client_message_id, m.retracted_at,
                m.created_at, m.updated_at
         FROM im_messages m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE t.direct_pair_key = ?
         ORDER BY m.seq ASC`,
      )
      .all(`saved::${actorId}`) as unknown as SavedMessageSyncRow[];
    const savedNotes: {
      readonly key: string;
      readonly item: SyncSavedNoteItem;
      readonly hash: string;
      readonly updatedAt: string;
    }[] = [];
    const retractedSavedNotes: {
      readonly key: string;
      readonly deletedAt: string;
      readonly payloadJson: string;
    }[] = [];
    for (const row of allSavedRows) {
      const syncId = computeNativeSavedNoteSyncId(
        row.client_message_id,
        row.message_id,
      );
      if (row.retracted_at !== null) {
        retractedSavedNotes.push({
          key: syncId,
          deletedAt: row.retracted_at,
          payloadJson: JSON.stringify({
            created_at: row.created_at,
            message_kind: row.message_kind === "forward" ? "forward" : "text",
          }),
        });
        continue;
      }
      const contentHash = computeSavedNoteContentHash(row.body);
      const item: SyncSavedNoteItem = Object.freeze({
        client_sync_id: syncId,
        content_hash: contentHash,
        body: row.body,
        message_kind: row.message_kind === "forward" ? "forward" : "text",
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      savedNotes.push({
        key: syncId,
        item,
        hash: computeSavedNoteEntityHash(item),
        updatedAt: row.updated_at,
      });
    }

    // 2b. Social Bookmarks
    const bookmarkRows = this.db
      .prepare(
        `SELECT post_id, created_at
         FROM social_bookmarks
         WHERE actor_id = ?
         ORDER BY created_at ASC`,
      )
      .all(actorId) as unknown as BookmarkSyncRow[];
    const bookmarks = bookmarkRows.map((row) => {
      const item: SyncBookmarkItem = Object.freeze({
        post_id: row.post_id,
        created_at: row.created_at,
        updated_at: row.created_at,
      });
      return {
        key: row.post_id,
        item,
        hash: computeBookmarkEntityHash(item),
        updatedAt: row.created_at,
      };
    });

    // 3. Custom Bots + Memory Rules (excluding auto-generated circle stewards & system @guide)
    const botRows = this.db
      .prepare(
        `SELECT * FROM platform_actors
         WHERE kind = 'bot'
           AND owner_actor_id = ?
           AND actor_id != 'act_bot_guide'
           AND COALESCE(connector_id, '') != 'builtin-guide'
           AND COALESCE(bot_template_id, '') != 'tpl_circle_steward'
         ORDER BY created_at ASC`,
      )
      .all(actorId) as unknown as ActorSyncRow[];
    const memStmt = this.db.prepare(
      `SELECT memory_id, bot_actor_id, rule_kind, rule_text, created_at
       FROM platform_bot_memories
       WHERE bot_actor_id = ?
       ORDER BY created_at ASC`,
    );
    const customBots = botRows.map((bot) => {
      const memRows = memStmt.all(bot.actor_id) as unknown as BotMemorySyncRow[];
      const memoryRules: SyncBotMemoryRuleItem[] = memRows
        .filter((m) =>
          VALID_MEMORY_RULE_KINDS.has(m.rule_kind as SyncBotMemoryRuleKind),
        )
        .map((m) =>
          Object.freeze({
            rule_kind: m.rule_kind as SyncBotMemoryRuleKind,
            rule_text: m.rule_text,
            created_at: m.created_at,
          }),
        );
      let effectiveUpdatedAt = bot.updated_at;
      for (const r of memoryRules) {
        if (compareTimestamps(r.created_at, effectiveUpdatedAt) > 0) {
          effectiveUpdatedAt = r.created_at;
        }
      }
      const item: SyncCustomBotItem = Object.freeze({
        handle: bot.handle,
        display_name: bot.display_name,
        bio: bot.bio,
        role_title: bot.role_title,
        avatar_emoji: bot.avatar_emoji,
        avatar_hue: bot.avatar_hue,
        system_prompt: bot.system_prompt,
        ask_questions: bot.bot_ask_questions,
        reject_rules: bot.bot_reject_rules,
        memory_rules: Object.freeze(memoryRules),
        updated_at: effectiveUpdatedAt,
      });
      return {
        key: bot.handle,
        item,
        hash: computeCustomBotEntityHash(item),
        updatedAt: effectiveUpdatedAt,
      };
    });

    // 4. Deliverable Workspace Tasks
    const taskRows = this.db
      .prepare(
        `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                status, revision, summary, deliverable_meta_json, created_at, updated_at
         FROM workspace_tasks
         WHERE requested_by_actor_id = ?
         ORDER BY updated_at ASC`,
      )
      .all(actorId) as unknown as TaskSyncRow[];
    const artByRevStmt = this.db.prepare(
      `SELECT filename, language, content, unified_diff, summary, revision
       FROM workspace_artifacts
       WHERE task_id = ? AND revision = ?
       ORDER BY created_at ASC`,
    );
    const artLatestRevStmt = this.db.prepare(
      "SELECT MAX(revision) AS max_rev FROM workspace_artifacts WHERE task_id = ?",
    );
    const actorHandleByIdStmt = this.db.prepare(
      "SELECT handle FROM platform_actors WHERE actor_id = ?",
    );

    const tasks = taskRows.map((row) => {
      const revision =
        typeof row.revision === "number" && row.revision >= 1
          ? row.revision
          : 1;
      let artRows = artByRevStmt.all(
        row.task_id,
        revision,
      ) as unknown as TaskArtifactSyncRow[];
      if (artRows.length === 0) {
        const latest = artLatestRevStmt.get(row.task_id) as
          | { readonly max_rev: number | null }
          | undefined;
        if (latest?.max_rev !== null && latest?.max_rev !== undefined) {
          artRows = artByRevStmt.all(
            row.task_id,
            latest.max_rev,
          ) as unknown as TaskArtifactSyncRow[];
        }
      }
      const artifacts: SyncTaskArtifactItem[] = artRows.map((a) =>
        Object.freeze({
          filename: a.filename,
          language: a.language,
          content: a.content,
          unified_diff: a.unified_diff,
          summary: a.summary,
          revision: a.revision,
        }),
      );
      const meta = safeJsonParse<{
        readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
        readonly selected_variant_id?: string | null;
      }>(row.deliverable_meta_json, {});
      const variantCandidates: SyncTaskVariantCandidateItem[] = Array.isArray(
        meta.variant_candidates,
      )
        ? meta.variant_candidates.map((v) =>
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
          )
        : [];
      const selectedVariantId =
        typeof meta.selected_variant_id === "string" &&
        meta.selected_variant_id.trim().length > 0
          ? meta.selected_variant_id.trim()
          : null;
      const botHandleRow = actorHandleByIdStmt.get(
        row.assigned_bot_actor_id,
      ) as { readonly handle: string } | undefined;
      const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
        row.status as SyncWorkspaceTaskStatus,
      )
        ? (row.status as SyncWorkspaceTaskStatus)
        : "delivered";

      const item: SyncTaskItem = Object.freeze({
        task_id: row.task_id,
        title: row.title,
        goal: row.goal,
        status,
        revision,
        summary: row.summary,
        assigned_bot_handle: botHandleRow?.handle ?? null,
        artifacts: Object.freeze(artifacts),
        variant_candidates: Object.freeze(variantCandidates),
        selected_variant_id: selectedVariantId,
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      return {
        key: row.task_id,
        item,
        hash: computeTaskEntityHash(item),
        updatedAt: row.updated_at,
      };
    });

    // 5. Joined Circles
    const circleRows = this.db
      .prepare(
        `SELECT c.circle_id, c.slug, c.title, c.mineral_tone, c.manifesto,
                c.geo_city, c.domain_tags_json, c.creator_actor_id,
                c.steward_bot_actor_id, c.steward_rules_zh, c.updated_at,
                m.joined_at
         FROM dist_circles c
         JOIN dist_circle_members m ON m.circle_id = c.circle_id
         WHERE m.actor_id = ?
         ORDER BY c.updated_at ASC`,
      )
      .all(actorId) as unknown as CircleSyncRow[];
    const circles = circleRows.map((c) => {
      const mineralTone: CircleMineralTone = VALID_MINERAL_TONES.has(
        c.mineral_tone as CircleMineralTone,
      )
        ? (c.mineral_tone as CircleMineralTone)
        : "slate";
      const domainTags = safeJsonParse<string[]>(c.domain_tags_json, []);
      const effectiveUpdatedAt =
        c.joined_at && compareTimestamps(c.joined_at, c.updated_at) > 0
          ? c.joined_at
          : c.updated_at;
      const item: SyncCircleItem = Object.freeze({
        slug: c.slug,
        title: c.title,
        manifesto: c.manifesto,
        steward_rules_zh: c.steward_rules_zh,
        mineral_tone: mineralTone,
        geo_city: c.geo_city,
        domain_tags: Object.freeze(domainTags),
        joined: true,
        updated_at: effectiveUpdatedAt,
      });
      return {
        key: c.slug.toLowerCase(),
        item,
        hash: computeCircleEntityHash(item),
        updatedAt: effectiveUpdatedAt,
      };
    });

    // 6. Read Cursors
    const cursorRows = this.db
      .prepare(
        `SELECT m.thread_id, t.is_saved_messages, m.last_read_seq, t.updated_at
         FROM im_members m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE m.actor_id = ? AND m.last_read_seq > 0
         ORDER BY m.thread_id ASC`,
      )
      .all(actorId) as unknown as ReadCursorSyncRow[];
    const readCursors = cursorRows.map((rc) => {
      const portableThreadId =
        rc.is_saved_messages === 1 ? SAVED_THREAD_CURSOR_ALIAS : rc.thread_id;
      const item: SyncReadCursorItem = Object.freeze({
        thread_id: portableThreadId,
        last_read_seq: rc.last_read_seq,
        updated_at: rc.updated_at,
      });
      return {
        key: portableThreadId,
        item,
        hash: computeReadCursorEntityHash(item.thread_id, item.last_read_seq),
        updatedAt: rc.updated_at,
      };
    });

    return {
      preferences: { item: preferences, hash: prefHash },
      savedNotes,
      retractedSavedNotes,
      bookmarks,
      customBots,
      tasks,
      circles,
      readCursors,
    };
  }

  /**
   * Computes current entity hashes and tombstones using read-only queries first.
   * Only acquires a `BEGIN IMMEDIATE` write transaction when the actor's baseline
   * is not yet initialized OR one or more entities/tombstones actually changed,
   * keeping `GET /sync/status` and `GET /sync/pull` non-blocking for readers.
   */
  private refreshActorEntitySeqs(actorId: string): {
    readonly entities: ReturnType<
      CloudSyncService["collectCurrentActorEntities"]
    >;
    readonly seqMap: Map<string, SyncEntitySeqRow>;
    readonly tombstoneMap: Map<string, SyncTombstoneRow>;
    readonly actorMaxSeq: number;
  } {
    const entities = this.collectCurrentActorEntities(actorId);
    const existingRows = this.db
      .prepare("SELECT * FROM platform_sync_entity_seq WHERE actor_id = ?")
      .all(actorId) as unknown as SyncEntitySeqRow[];
    const seqMap = new Map<string, SyncEntitySeqRow>();
    for (const row of existingRows) {
      seqMap.set(`${row.entity_kind}::${row.entity_key}`, row);
    }

    const existingTombstones = this.db
      .prepare("SELECT * FROM platform_sync_tombstones WHERE actor_id = ?")
      .all(actorId) as unknown as SyncTombstoneRow[];
    const tombstoneMap = new Map<string, SyncTombstoneRow>();
    for (const row of existingTombstones) {
      tombstoneMap.set(`${row.entity_kind}::${row.entity_key}`, row);
    }

    const liveKeys = new Set<string>();

    interface PendingSeqUpsert {
      readonly entityKind: string;
      readonly entityKey: string;
      readonly contentHash: string;
      readonly updatedAt: string;
      readonly tombstone?: {
        readonly deletedAt: string;
        readonly payloadJson: string;
      };
    }

    const pendingUpserts: PendingSeqUpsert[] = [];
    const pendingTombstoneDeletes: {
      readonly entityKind: string;
      readonly entityKey: string;
    }[] = [];

    const checkLive = (
      entityKind: string,
      entityKey: string,
      contentHash: string,
      updatedAt: string,
    ): void => {
      const mapKey = `${entityKind}::${entityKey}`;
      liveKeys.add(mapKey);
      if (tombstoneMap.has(mapKey)) {
        pendingTombstoneDeletes.push({ entityKind, entityKey });
      }
      const existing = seqMap.get(mapKey);
      if (!existing || existing.content_hash !== contentHash) {
        pendingUpserts.push({
          entityKind,
          entityKey,
          contentHash,
          updatedAt,
        });
      }
    };

    checkLive(
      "preferences",
      "self",
      entities.preferences.hash,
      entities.preferences.item.updated_at,
    );
    for (const n of entities.savedNotes) {
      checkLive("saved_note", n.key, n.hash, n.updatedAt);
    }
    for (const bm of entities.bookmarks) {
      checkLive("bookmark", bm.key, bm.hash, bm.updatedAt);
    }
    for (const b of entities.customBots) {
      checkLive("custom_bot", b.key, b.hash, b.updatedAt);
    }
    for (const t of entities.tasks) {
      checkLive("task", t.key, t.hash, t.updatedAt);
    }
    for (const c of entities.circles) {
      checkLive("circle", c.key, c.hash, c.updatedAt);
    }
    for (const r of entities.readCursors) {
      checkLive("read_cursor", r.key, r.hash, r.updatedAt);
    }

    // Track locally retracted saved notes into persistent tombstones
    const scheduledTombstoneKeys = new Set<string>();
    const scheduleTombstone = (
      entityKind: "saved_note" | "bookmark" | "circle",
      entityKey: string,
      deletedAt: string,
      payloadJson: string,
    ): void => {
      const mapKey = `${entityKind}::${entityKey}`;
      if (liveKeys.has(mapKey) || scheduledTombstoneKeys.has(mapKey)) {
        return;
      }
      const existingTomb = tombstoneMap.get(mapKey);
      const effectiveDeletedAt =
        existingTomb &&
        compareTimestamps(existingTomb.deleted_at, deletedAt) > 0
          ? existingTomb.deleted_at
          : deletedAt;
      const stubTombstone: SyncTombstoneRow = {
        actor_id: actorId,
        entity_kind: entityKind,
        entity_key: entityKey,
        deleted_at: effectiveDeletedAt,
        sync_seq: existingTomb?.sync_seq ?? 0,
        payload_json: payloadJson || existingTomb?.payload_json || "{}",
      };
      const tombHash =
        entityKind === "saved_note"
          ? computeSavedNoteEntityHash(
              this.buildSavedNoteTombstoneItem(stubTombstone),
            )
          : entityKind === "bookmark"
            ? computeBookmarkEntityHash(
                this.buildBookmarkTombstoneItem(stubTombstone),
              )
            : computeCircleEntityHash(
                this.buildCircleTombstoneItem(stubTombstone),
              );
      const existingSeq = seqMap.get(mapKey);
      const needsTombstoneWrite =
        !existingTomb ||
        existingTomb.sync_seq <= 0 ||
        compareTimestamps(effectiveDeletedAt, existingTomb.deleted_at) > 0;
      const needsSeqWrite =
        !existingSeq || existingSeq.content_hash !== tombHash;

      if (needsTombstoneWrite || needsSeqWrite) {
        scheduledTombstoneKeys.add(mapKey);
        pendingUpserts.push({
          entityKind,
          entityKey,
          contentHash: tombHash,
          updatedAt: effectiveDeletedAt,
          tombstone: {
            deletedAt: effectiveDeletedAt,
            payloadJson: stubTombstone.payload_json,
          },
        });
      }
    };

    for (const ret of entities.retractedSavedNotes) {
      scheduleTombstone(
        "saved_note",
        ret.key,
        ret.deletedAt,
        ret.payloadJson,
      );
    }

    for (const tomb of tombstoneMap.values()) {
      if (
        tomb.entity_kind === "saved_note" ||
        tomb.entity_kind === "bookmark" ||
        tomb.entity_kind === "circle"
      ) {
        scheduleTombstone(
          tomb.entity_kind,
          tomb.entity_key,
          tomb.deleted_at,
          tomb.payload_json,
        );
      }
    }

    // Fallback detection if any previously synced deletable entity vanished without trigger
    const fallbackNowIso = new Date().toISOString();
    for (const row of seqMap.values()) {
      if (
        row.entity_kind !== "saved_note" &&
        row.entity_kind !== "bookmark" &&
        row.entity_kind !== "circle"
      ) {
        continue;
      }
      const mapKey = `${row.entity_kind}::${row.entity_key}`;
      if (liveKeys.has(mapKey) || tombstoneMap.has(mapKey)) {
        continue;
      }
      scheduleTombstone(
        row.entity_kind,
        row.entity_key,
        fallbackNowIso,
        "{}",
      );
    }

    if (pendingUpserts.length > 0 || pendingTombstoneDeletes.length > 0) {
      this.runInTransaction(() => {
        const deleteTombStmt = this.db.prepare(
          `DELETE FROM platform_sync_tombstones
           WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
        );
        for (const del of pendingTombstoneDeletes) {
          deleteTombStmt.run(actorId, del.entityKind, del.entityKey);
          tombstoneMap.delete(`${del.entityKind}::${del.entityKey}`);
        }

        const upsertSeqStmt = this.db.prepare(
          `INSERT INTO platform_sync_entity_seq (
             actor_id, entity_kind, entity_key, content_hash, sync_seq, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
             content_hash = excluded.content_hash,
             sync_seq = excluded.sync_seq,
             updated_at = excluded.updated_at`,
        );
        const upsertTombStmt = this.db.prepare(
          `INSERT INTO platform_sync_tombstones (
             actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
             deleted_at = excluded.deleted_at,
             sync_seq = excluded.sync_seq,
             payload_json = excluded.payload_json`,
        );

        for (const item of pendingUpserts) {
          const mapKey = `${item.entityKind}::${item.entityKey}`;
          const seq = this.nextGlobalSeq();
          upsertSeqStmt.run(
            actorId,
            item.entityKind,
            item.entityKey,
            item.contentHash,
            seq,
            item.updatedAt,
          );
          seqMap.set(mapKey, {
            actor_id: actorId,
            entity_kind: item.entityKind,
            entity_key: item.entityKey,
            content_hash: item.contentHash,
            sync_seq: seq,
            updated_at: item.updatedAt,
          });
          if (item.tombstone) {
            upsertTombStmt.run(
              actorId,
              item.entityKind,
              item.entityKey,
              item.tombstone.deletedAt,
              seq,
              item.tombstone.payloadJson,
            );
            tombstoneMap.set(mapKey, {
              actor_id: actorId,
              entity_kind: item.entityKind,
              entity_key: item.entityKey,
              deleted_at: item.tombstone.deletedAt,
              sync_seq: seq,
              payload_json: item.tombstone.payloadJson,
            });
          }
        }
      });
    }

    let actorMaxSeq = 0;
    for (const row of seqMap.values()) {
      if (row.sync_seq > actorMaxSeq) {
        actorMaxSeq = row.sync_seq;
      }
    }
    for (const row of tombstoneMap.values()) {
      if (row.sync_seq > actorMaxSeq) {
        actorMaxSeq = row.sync_seq;
      }
    }
    return { entities, seqMap, tombstoneMap, actorMaxSeq };
  }

  getStatus(actorId: string): SyncStatusView {
    const actor = this.requireActorRow(actorId);
    const { actorMaxSeq } = this.refreshActorEntitySeqs(actorId);
    return Object.freeze({
      deployment_mode: this.host.deploymentMode,
      server_instance_id: this.serverInstanceId,
      latest_sync_seq: actorMaxSeq,
      actor_handle: actor.handle,
      upstream: this.readUpstreamState(actorId),
      counts: this.computeActorCounts(actorId),
    });
  }

  pullDelta(
    actorId: string,
    sinceSeqRaw = 0,
    limitRaw = 200,
  ): SyncPullResponse {
    this.requireActorRow(actorId);
    const fromSeq =
      Number.isInteger(sinceSeqRaw) && sinceSeqRaw >= 0 ? sinceSeqRaw : 0;
    const limit = Math.min(
      Math.max(Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : 200, 1),
      500,
    );

    const { entities, seqMap, tombstoneMap, actorMaxSeq } =
      this.refreshActorEntitySeqs(actorId);

    type TaggedDelta =
      | {
          readonly kind: "preferences";
          readonly seq: number;
          readonly item: SyncPreferencesItem;
        }
      | {
          readonly kind: "saved_note";
          readonly seq: number;
          readonly item: SyncSavedNoteItem;
        }
      | {
          readonly kind: "bookmark";
          readonly seq: number;
          readonly item: SyncBookmarkItem;
        }
      | {
          readonly kind: "custom_bot";
          readonly seq: number;
          readonly item: SyncCustomBotItem;
        }
      | {
          readonly kind: "task";
          readonly seq: number;
          readonly item: SyncTaskItem;
        }
      | {
          readonly kind: "circle";
          readonly seq: number;
          readonly item: SyncCircleItem;
        }
      | {
          readonly kind: "read_cursor";
          readonly seq: number;
          readonly item: SyncReadCursorItem;
        };

    const deltas: TaggedDelta[] = [];
    const liveSavedKeys = new Set<string>();
    const liveBookmarkKeys = new Set<string>();
    const liveCircleKeys = new Set<string>();

    const prefSeq = seqMap.get("preferences::self")?.sync_seq ?? 0;
    if (prefSeq > fromSeq) {
      deltas.push({
        kind: "preferences",
        seq: prefSeq,
        item: entities.preferences.item,
      });
    }
    for (const n of entities.savedNotes) {
      liveSavedKeys.add(n.key);
      const seq = seqMap.get(`saved_note::${n.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "saved_note", seq, item: n.item });
      }
    }
    for (const bm of entities.bookmarks) {
      liveBookmarkKeys.add(bm.key);
      const seq = seqMap.get(`bookmark::${bm.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "bookmark", seq, item: bm.item });
      }
    }
    for (const b of entities.customBots) {
      const seq = seqMap.get(`custom_bot::${b.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "custom_bot", seq, item: b.item });
      }
    }
    for (const t of entities.tasks) {
      const seq = seqMap.get(`task::${t.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "task", seq, item: t.item });
      }
    }
    for (const c of entities.circles) {
      liveCircleKeys.add(c.key);
      const seq = seqMap.get(`circle::${c.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "circle", seq, item: c.item });
      }
    }
    for (const r of entities.readCursors) {
      const seq = seqMap.get(`read_cursor::${r.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "read_cursor", seq, item: r.item });
      }
    }

    // Expose tombstones / deletions (deleted: true or joined: false)
    for (const tomb of tombstoneMap.values()) {
      const seq = Math.max(
        tomb.sync_seq,
        seqMap.get(`${tomb.entity_kind}::${tomb.entity_key}`)?.sync_seq ?? 0,
      );
      if (seq <= fromSeq) {
        continue;
      }
      if (tomb.entity_kind === "saved_note" && !liveSavedKeys.has(tomb.entity_key)) {
        deltas.push({
          kind: "saved_note",
          seq,
          item: this.buildSavedNoteTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "bookmark" &&
        !liveBookmarkKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "bookmark",
          seq,
          item: this.buildBookmarkTombstoneItem(tomb),
        });
      } else if (
        tomb.entity_kind === "circle" &&
        !liveCircleKeys.has(tomb.entity_key)
      ) {
        deltas.push({
          kind: "circle",
          seq,
          item: this.buildCircleTombstoneItem(tomb),
        });
      }
    }

    deltas.sort((a, b) => a.seq - b.seq);
    const hasMore = deltas.length > limit;
    const page = hasMore ? deltas.slice(0, limit) : deltas;

    let preferences: SyncPreferencesItem | null = null;
    const savedNotes: SyncSavedNoteItem[] = [];
    const bookmarks: SyncBookmarkItem[] = [];
    const customBots: SyncCustomBotItem[] = [];
    const tasks: SyncTaskItem[] = [];
    const circles: SyncCircleItem[] = [];
    const readCursors: SyncReadCursorItem[] = [];

    for (const entry of page) {
      switch (entry.kind) {
        case "preferences":
          preferences = entry.item;
          break;
        case "saved_note":
          savedNotes.push(entry.item);
          break;
        case "bookmark":
          bookmarks.push(entry.item);
          break;
        case "custom_bot":
          customBots.push(entry.item);
          break;
        case "task":
          tasks.push(entry.item);
          break;
        case "circle":
          circles.push(entry.item);
          break;
        case "read_cursor":
          readCursors.push(entry.item);
          break;
      }
    }

    const pageMaxSeq =
      page.length > 0 ? (page[page.length - 1]?.seq ?? fromSeq) : fromSeq;
    const latestSeq = hasMore ? pageMaxSeq : Math.max(fromSeq, actorMaxSeq);

    return Object.freeze({
      server_instance_id: this.serverInstanceId,
      from_seq: fromSeq,
      latest_seq: latestSeq,
      has_more: hasMore,
      bundle: Object.freeze({
        preferences,
        saved_notes: Object.freeze(savedNotes),
        bookmarks: Object.freeze(bookmarks),
        custom_bots: Object.freeze(customBots),
        tasks: Object.freeze(tasks),
        circles: Object.freeze(circles),
        read_cursors: Object.freeze(readCursors),
      }),
    });
  }

  private resolveTaskBotActorId(
    actorId: string,
    assignedBotHandle: string | null | undefined,
  ): string {
    const normalized = assignedBotHandle
      ? normalizeSyncHandle(assignedBotHandle)
      : null;
    if (normalized) {
      const ownBot = this.db
        .prepare(
          `SELECT actor_id FROM platform_actors
           WHERE LOWER(handle) = LOWER(?) AND kind = 'bot' AND owner_actor_id = ?`,
        )
        .get(normalized, actorId) as { readonly actor_id: string } | undefined;
      if (ownBot) return ownBot.actor_id;

      // Never assign a synced task to another user's private Bot!
      const sharedOrOwnNamedBot = this.db
        .prepare(
          `SELECT actor_id FROM platform_actors
           WHERE LOWER(handle) = LOWER(?)
             AND kind = 'bot'
             AND (owner_actor_id IS NULL OR owner_actor_id = ?)`,
        )
        .get(normalized, actorId) as { readonly actor_id: string } | undefined;
      if (sharedOrOwnNamedBot) return sharedOrOwnNamedBot.actor_id;
    }

    const firstOwnBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot' AND owner_actor_id = ?
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(actorId) as { readonly actor_id: string } | undefined;
    if (firstOwnBot) return firstOwnBot.actor_id;

    // Fallback only to system/shared bots (owner_actor_id IS NULL), never another user's private Bot
    const sharedBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot' AND (owner_actor_id IS NULL OR owner_actor_id = ?)
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(actorId) as { readonly actor_id: string } | undefined;
    if (sharedBot) return sharedBot.actor_id;

    return actorId;
  }

  private applyBundleInternal(
    actorId: string,
    bundle: SyncDeltaBundle,
  ): {
    readonly appliedCount: number;
    readonly appliedEntityVersions: Map<string, string>;
  } {
    let appliedCount = 0;
    const appliedEntityVersions = new Map<string, string>();

    this.runInTransaction(() => {
      const upsertSeqStmt = this.db.prepare(
        `INSERT INTO platform_sync_entity_seq (
           actor_id, entity_kind, entity_key, content_hash, sync_seq, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
           content_hash = excluded.content_hash,
           sync_seq = excluded.sync_seq,
           updated_at = excluded.updated_at`,
      );
      const upsertTombstoneStmt = this.db.prepare(
        `INSERT INTO platform_sync_tombstones (
           actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
           deleted_at = excluded.deleted_at,
           sync_seq = excluded.sync_seq,
           payload_json = excluded.payload_json`,
      );
      const deleteTombstoneStmt = this.db.prepare(
        `DELETE FROM platform_sync_tombstones
         WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
      );
      const findTombstoneStmt = this.db.prepare(
        `SELECT actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json
         FROM platform_sync_tombstones
         WHERE actor_id = ? AND entity_kind = ? AND entity_key = ?`,
      );

      const recordAppliedEntity = (
        entityKind: string,
        entityKey: string,
        contentHash: string,
        updatedAt: string,
      ): number => {
        const seq = this.nextGlobalSeq();
        upsertSeqStmt.run(
          actorId,
          entityKind,
          entityKey,
          contentHash,
          seq,
          updatedAt,
        );
        appliedEntityVersions.set(
          `${entityKind}::${entityKey}`,
          `${contentHash}::${updatedAt}`,
        );
        return seq;
      };

      const recordAppliedTombstone = (
        entityKind: string,
        entityKey: string,
        deletedAt: string,
        payloadJson: string,
        tombstoneHash: string,
      ): number => {
        const seq = this.nextGlobalSeq();
        upsertTombstoneStmt.run(
          actorId,
          entityKind,
          entityKey,
          deletedAt,
          seq,
          payloadJson,
        );
        upsertSeqStmt.run(
          actorId,
          entityKind,
          entityKey,
          tombstoneHash,
          seq,
          deletedAt,
        );
        appliedEntityVersions.set(
          `${entityKind}::${entityKey}`,
          `${tombstoneHash}::${deletedAt}`,
        );
        return seq;
      };

      // 1. Preferences (LWW on numeric epoch-ms updated_at; includes avatar_emoji & avatar_hue)
      if (bundle.preferences !== null) {
        const pref = bundle.preferences;
        const localActor = this.requireActorRow(actorId);
        const prefSeqRow = this.db
          .prepare(
            `SELECT content_hash, updated_at FROM platform_sync_entity_seq
             WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
          )
          .get(actorId) as
          | { readonly content_hash: string; readonly updated_at: string }
          | undefined;
        const localPrefHash = computePreferencesHash({
          display_name: localActor.display_name,
          bio: localActor.bio,
          role_title: localActor.role_title,
          avatar_emoji: localActor.avatar_emoji,
          avatar_hue: localActor.avatar_hue,
        });
        const localPrefUpdatedAt =
          prefSeqRow && prefSeqRow.content_hash === localPrefHash
            ? prefSeqRow.updated_at
            : localActor.updated_at;

        const nextAvatarEmoji =
          pref.avatar_emoji !== undefined && pref.avatar_emoji.length > 0
            ? pref.avatar_emoji
            : localActor.avatar_emoji;
        const nextAvatarHue =
          pref.avatar_hue !== undefined ? pref.avatar_hue : localActor.avatar_hue;
        const incomingPrefHash = computePreferencesHash({
          display_name: pref.display_name,
          bio: pref.bio,
          role_title: pref.role_title,
          avatar_emoji: nextAvatarEmoji,
          avatar_hue: nextAvatarHue,
        });

        const differs =
          localActor.display_name !== pref.display_name ||
          localActor.bio !== pref.bio ||
          localActor.role_title !== pref.role_title ||
          localActor.avatar_emoji !== nextAvatarEmoji ||
          localActor.avatar_hue !== nextAvatarHue;

        if (
          differs &&
          compareTimestamps(
            pref.updated_at,
            localPrefUpdatedAt,
            incomingPrefHash,
            localPrefHash,
          ) > 0
        ) {
          this.db
            .prepare(
              `UPDATE platform_actors
               SET display_name = ?, bio = ?, role_title = ?,
                   avatar_emoji = ?, avatar_hue = ?, updated_at = ?
               WHERE actor_id = ?`,
            )
            .run(
              pref.display_name,
              pref.bio,
              pref.role_title,
              nextAvatarEmoji,
              nextAvatarHue,
              pref.updated_at,
              actorId,
            );
          recordAppliedEntity(
            "preferences",
            "self",
            incomingPrefHash,
            pref.updated_at,
          );
          appliedCount += 1;
        }
      }

      // 2. Custom Bots (applied BEFORE tasks so synced tasks can bind to synced bots!)
      for (const bot of bundle.custom_bots) {
        const existing = this.db
          .prepare("SELECT * FROM platform_actors WHERE LOWER(handle) = LOWER(?)")
          .get(bot.handle) as unknown as ActorSyncRow | undefined;

        let targetBotActorId: string | null = null;
        let botMutated = false;

        if (!existing) {
          targetBotActorId = this.host.createSyncedBot({
            ownerActorId: actorId,
            item: bot,
          });
          botMutated = true;
        } else if (
          existing.kind === "bot" &&
          existing.owner_actor_id === actorId
        ) {
          targetBotActorId = existing.actor_id;
          const fieldsDiffer =
            existing.display_name !== bot.display_name ||
            existing.bio !== bot.bio ||
            existing.role_title !== bot.role_title ||
            existing.avatar_emoji !== bot.avatar_emoji ||
            existing.avatar_hue !== bot.avatar_hue ||
            existing.system_prompt !== bot.system_prompt ||
            existing.bot_ask_questions !== bot.ask_questions ||
            existing.bot_reject_rules !== bot.reject_rules;
          const existingBotHash = sha256Hex(
            canonicalJson({
              display_name: existing.display_name,
              bio: existing.bio,
              role_title: existing.role_title,
              avatar_emoji: existing.avatar_emoji,
              avatar_hue: existing.avatar_hue,
              system_prompt: existing.system_prompt,
              ask_questions: existing.bot_ask_questions,
              reject_rules: existing.bot_reject_rules,
            }),
          );
          const incomingBotHash = sha256Hex(
            canonicalJson({
              display_name: bot.display_name,
              bio: bot.bio,
              role_title: bot.role_title,
              avatar_emoji: bot.avatar_emoji,
              avatar_hue: bot.avatar_hue,
              system_prompt: bot.system_prompt,
              ask_questions: bot.ask_questions,
              reject_rules: bot.reject_rules,
            }),
          );
          if (
            fieldsDiffer &&
            compareTimestamps(
              bot.updated_at,
              existing.updated_at,
              incomingBotHash,
              existingBotHash,
            ) > 0
          ) {
            this.db
              .prepare(
                `UPDATE platform_actors
                 SET display_name = ?, bio = ?, role_title = ?,
                     avatar_emoji = ?, avatar_hue = ?, system_prompt = ?,
                     bot_ask_questions = ?, bot_reject_rules = ?, updated_at = ?
                 WHERE actor_id = ?`,
              )
              .run(
                bot.display_name,
                bot.bio,
                bot.role_title,
                bot.avatar_emoji,
                bot.avatar_hue,
                bot.system_prompt,
                bot.ask_questions,
                bot.reject_rules,
                bot.updated_at,
                existing.actor_id,
              );
            botMutated = true;
          }
        }

        if (targetBotActorId !== null && bot.memory_rules.length > 0) {
          const existingRules = this.db
            .prepare(
              "SELECT rule_kind, rule_text FROM platform_bot_memories WHERE bot_actor_id = ?",
            )
            .all(targetBotActorId) as {
            readonly rule_kind: string;
            readonly rule_text: string;
          }[];
          const existingSet = new Set(
            existingRules.map((r) => `${r.rule_kind}::${r.rule_text.trim()}`),
          );
          const insertMem = this.db.prepare(
            `INSERT INTO platform_bot_memories (
               memory_id, bot_actor_id, owner_actor_id, rule_kind, rule_text, source_session_id, created_at
             ) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
          );
          for (const rule of bot.memory_rules) {
            const key = `${rule.rule_kind}::${rule.rule_text.trim()}`;
            if (existingSet.has(key)) {
              continue;
            }
            insertMem.run(
              `mem_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
              targetBotActorId,
              actorId,
              rule.rule_kind,
              rule.rule_text.trim(),
              rule.created_at,
            );
            existingSet.add(key);
            botMutated = true;
          }
        }

        if (botMutated && targetBotActorId !== null) {
          const persistedBot = this.db
            .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
            .get(targetBotActorId) as unknown as ActorSyncRow | undefined;
          if (persistedBot) {
            const memRows = this.db
              .prepare(
                `SELECT memory_id, bot_actor_id, rule_kind, rule_text, created_at
                 FROM platform_bot_memories
                 WHERE bot_actor_id = ?
                 ORDER BY created_at ASC`,
              )
              .all(persistedBot.actor_id) as unknown as BotMemorySyncRow[];
            const memItems: SyncBotMemoryRuleItem[] = memRows
              .filter((m) =>
                VALID_MEMORY_RULE_KINDS.has(
                  m.rule_kind as SyncBotMemoryRuleKind,
                ),
              )
              .map((m) =>
                Object.freeze({
                  rule_kind: m.rule_kind as SyncBotMemoryRuleKind,
                  rule_text: m.rule_text,
                  created_at: m.created_at,
                }),
              );
            let effectiveUpdatedAt = persistedBot.updated_at;
            for (const r of memItems) {
              if (compareTimestamps(r.created_at, effectiveUpdatedAt) > 0) {
                effectiveUpdatedAt = r.created_at;
              }
            }
            const persistedItem: SyncCustomBotItem = Object.freeze({
              handle: persistedBot.handle,
              display_name: persistedBot.display_name,
              bio: persistedBot.bio,
              role_title: persistedBot.role_title,
              avatar_emoji: persistedBot.avatar_emoji,
              avatar_hue: persistedBot.avatar_hue,
              system_prompt: persistedBot.system_prompt,
              ask_questions: persistedBot.bot_ask_questions,
              reject_rules: persistedBot.bot_reject_rules,
              memory_rules: Object.freeze(memItems),
              updated_at: effectiveUpdatedAt,
            });
            recordAppliedEntity(
              "custom_bot",
              persistedBot.handle,
              computeCustomBotEntityHash(persistedItem),
              effectiveUpdatedAt,
            );
          }
          appliedCount += 1;
        }
      }

      // 3. Autonomous Circles (join, leave tombstone, non-resurrection & LWW metadata)
      for (const circle of bundle.circles) {
        const slugKey = circle.slug.toLowerCase();
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "circle",
          slugKey,
        ) as unknown as SyncTombstoneRow | undefined;
        const existing = this.db
          .prepare("SELECT * FROM dist_circles WHERE LOWER(slug) = LOWER(?)")
          .get(circle.slug) as unknown as CircleSyncRow | undefined;

        const isLeaveOrDelete =
          circle.joined === false || circle.deleted === true;

        if (isLeaveOrDelete) {
          const effectiveDeletedAt = circle.deleted_at ?? circle.updated_at;
          const payloadJson = JSON.stringify({
            slug: existing?.slug ?? circle.slug,
            title: existing?.title ?? circle.title,
            manifesto: existing?.manifesto ?? circle.manifesto,
            steward_rules_zh:
              existing?.steward_rules_zh ?? circle.steward_rules_zh,
            mineral_tone: existing?.mineral_tone ?? circle.mineral_tone,
            geo_city: existing?.geo_city ?? circle.geo_city,
          });
          const tombstoneItem: SyncCircleItem = Object.freeze({
            slug: existing?.slug ?? circle.slug,
            title: existing?.title ?? circle.title,
            manifesto: existing?.manifesto ?? circle.manifesto,
            steward_rules_zh:
              existing?.steward_rules_zh ?? circle.steward_rules_zh,
            mineral_tone: circle.mineral_tone,
            geo_city: existing?.geo_city ?? circle.geo_city,
            joined: false,
            deleted: true,
            deleted_at: effectiveDeletedAt,
            updated_at: effectiveDeletedAt,
          });
          const tombstoneHash = computeCircleEntityHash(tombstoneItem);

          const memberRow = existing
            ? (this.db
                .prepare(
                  "SELECT role, joined_at FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
                )
                .get(existing.circle_id, actorId) as
                | { readonly role: string; readonly joined_at: string }
                | undefined)
            : undefined;

          if (existing && memberRow) {
            if (compareTimestamps(effectiveDeletedAt, memberRow.joined_at) < 0) {
              continue;
            }
            this.db
              .prepare(
                "DELETE FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
              )
              .run(existing.circle_id, actorId);
            const cntRow = this.db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM dist_circle_members WHERE circle_id = ?",
              )
              .get(existing.circle_id) as { readonly cnt: number };
            this.db
              .prepare(
                "UPDATE dist_circles SET member_count = ?, updated_at = ? WHERE circle_id = ?",
              )
              .run(Math.max(1, cntRow.cnt), effectiveDeletedAt, existing.circle_id);
            recordAppliedTombstone(
              "circle",
              slugKey,
              effectiveDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(effectiveDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "circle",
              slugKey,
              effectiveDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          }
          continue;
        }

        // Prevent pre-leave cached bundles from resurrecting left circle membership
        if (
          existingTombstone &&
          compareTimestamps(circle.updated_at, existingTombstone.deleted_at) <= 0
        ) {
          continue;
        }

        if (existingTombstone) {
          deleteTombstoneStmt.run(actorId, "circle", slugKey);
        }

        if (!existing) {
          this.host.createSyncedCircle({
            creatorActorId: actorId,
            item: circle,
          });
          const createdRow = this.db
            .prepare(
              `SELECT c.*, m.joined_at
               FROM dist_circles c
               JOIN dist_circle_members m ON m.circle_id = c.circle_id
               WHERE LOWER(c.slug) = LOWER(?) AND m.actor_id = ?`,
            )
            .get(circle.slug, actorId) as unknown as CircleSyncRow | undefined;
          if (createdRow) {
            const mineralTone: CircleMineralTone = VALID_MINERAL_TONES.has(
              createdRow.mineral_tone as CircleMineralTone,
            )
              ? (createdRow.mineral_tone as CircleMineralTone)
              : "slate";
            const effectiveUpdatedAt =
              createdRow.joined_at &&
              compareTimestamps(createdRow.joined_at, createdRow.updated_at) > 0
                ? createdRow.joined_at
                : createdRow.updated_at;
            const persistedItem: SyncCircleItem = Object.freeze({
              slug: createdRow.slug,
              title: createdRow.title,
              manifesto: createdRow.manifesto,
              steward_rules_zh: createdRow.steward_rules_zh,
              mineral_tone: mineralTone,
              geo_city: createdRow.geo_city,
              joined: true,
              updated_at: effectiveUpdatedAt,
            });
            recordAppliedEntity(
              "circle",
              slugKey,
              computeCircleEntityHash(persistedItem),
              effectiveUpdatedAt,
            );
          }
          appliedCount += 1;
          continue;
        }

        let circleMutated = false;
        const memberRow = this.db
          .prepare(
            "SELECT 1 FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
          )
          .get(existing.circle_id, actorId);
        if (!memberRow) {
          this.host.joinExistingCircle({
            circleIdOrSlug: existing.circle_id,
            actorId,
          });
          circleMutated = true;
        }

        if (existing.creator_actor_id === actorId) {
          const differs =
            existing.title !== circle.title ||
            existing.manifesto !== circle.manifesto ||
            existing.steward_rules_zh !== circle.steward_rules_zh ||
            existing.mineral_tone !== circle.mineral_tone ||
            (existing.geo_city ?? null) !== (circle.geo_city ?? null);
          const existingCircleHash = sha256Hex(
            canonicalJson({
              title: existing.title,
              manifesto: existing.manifesto,
              steward_rules_zh: existing.steward_rules_zh,
              mineral_tone: existing.mineral_tone,
              geo_city: existing.geo_city ?? null,
            }),
          );
          const incomingCircleHash = sha256Hex(
            canonicalJson({
              title: circle.title,
              manifesto: circle.manifesto,
              steward_rules_zh: circle.steward_rules_zh,
              mineral_tone: circle.mineral_tone,
              geo_city: circle.geo_city ?? null,
            }),
          );
          if (
            differs &&
            compareTimestamps(
              circle.updated_at,
              existing.updated_at,
              incomingCircleHash,
              existingCircleHash,
            ) > 0
          ) {
            this.db
              .prepare(
                `UPDATE dist_circles
                 SET title = ?, manifesto = ?, steward_rules_zh = ?,
                     mineral_tone = ?, geo_city = ?, updated_at = ?
                 WHERE circle_id = ?`,
              )
              .run(
                circle.title,
                circle.manifesto,
                circle.steward_rules_zh,
                circle.mineral_tone,
                circle.geo_city,
                circle.updated_at,
                existing.circle_id,
              );
            if (existing.steward_bot_actor_id) {
              this.host.syncStewardBotPromptForCircle({
                botActorId: existing.steward_bot_actor_id,
                circleTitle: circle.title,
                manifesto: circle.manifesto,
                stewardRulesZh: circle.steward_rules_zh,
              });
            }
            circleMutated = true;
          }
        }

        if (circleMutated) {
          const persistedRow = this.db
            .prepare(
              `SELECT c.*, m.joined_at
               FROM dist_circles c
               JOIN dist_circle_members m ON m.circle_id = c.circle_id
               WHERE c.circle_id = ? AND m.actor_id = ?`,
            )
            .get(existing.circle_id, actorId) as unknown as
            | CircleSyncRow
            | undefined;
          if (persistedRow) {
            const mineralTone: CircleMineralTone = VALID_MINERAL_TONES.has(
              persistedRow.mineral_tone as CircleMineralTone,
            )
              ? (persistedRow.mineral_tone as CircleMineralTone)
              : "slate";
            const effectiveUpdatedAt =
              persistedRow.joined_at &&
              compareTimestamps(persistedRow.joined_at, persistedRow.updated_at) >
                0
                ? persistedRow.joined_at
                : persistedRow.updated_at;
            const persistedItem: SyncCircleItem = Object.freeze({
              slug: persistedRow.slug,
              title: persistedRow.title,
              manifesto: persistedRow.manifesto,
              steward_rules_zh: persistedRow.steward_rules_zh,
              mineral_tone: mineralTone,
              geo_city: persistedRow.geo_city,
              joined: true,
              updated_at: effectiveUpdatedAt,
            });
            recordAppliedEntity(
              "circle",
              slugKey,
              computeCircleEntityHash(persistedItem),
              effectiveUpdatedAt,
            );
          }
          appliedCount += 1;
        }
      }

      // 4. Deliverable Workspace Tasks (LWW on revision then numeric updated_at)
      const reloadTaskAndRecordSeq = (taskId: string): void => {
        const persisted = this.db
          .prepare(
            `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                    status, revision, summary, deliverable_meta_json, created_at, updated_at
             FROM workspace_tasks WHERE task_id = ?`,
          )
          .get(taskId) as unknown as TaskSyncRow | undefined;
        if (!persisted) return;
        const rev =
          typeof persisted.revision === "number" && persisted.revision >= 1
            ? persisted.revision
            : 1;
        let artRows = this.db
          .prepare(
            `SELECT filename, language, content, unified_diff, summary, revision
             FROM workspace_artifacts
             WHERE task_id = ? AND revision = ?
             ORDER BY created_at ASC`,
          )
          .all(persisted.task_id, rev) as unknown as TaskArtifactSyncRow[];
        if (artRows.length === 0) {
          const latest = this.db
            .prepare(
              "SELECT MAX(revision) AS max_rev FROM workspace_artifacts WHERE task_id = ?",
            )
            .get(persisted.task_id) as
            | { readonly max_rev: number | null }
            | undefined;
          if (latest?.max_rev !== null && latest?.max_rev !== undefined) {
            artRows = this.db
              .prepare(
                `SELECT filename, language, content, unified_diff, summary, revision
                 FROM workspace_artifacts
                 WHERE task_id = ? AND revision = ?
                 ORDER BY created_at ASC`,
              )
              .all(
                persisted.task_id,
                latest.max_rev,
              ) as unknown as TaskArtifactSyncRow[];
          }
        }
        const meta = safeJsonParse<{
          readonly variant_candidates?: readonly SyncTaskVariantCandidateItem[];
          readonly selected_variant_id?: string | null;
        }>(persisted.deliverable_meta_json, {});
        const variantCandidates: SyncTaskVariantCandidateItem[] = Array.isArray(
          meta.variant_candidates,
        )
          ? meta.variant_candidates.map((v) =>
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
            )
          : [];
        const selectedVariantId =
          typeof meta.selected_variant_id === "string" &&
          meta.selected_variant_id.trim().length > 0
            ? meta.selected_variant_id.trim()
            : null;
        const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
          persisted.status as SyncWorkspaceTaskStatus,
        )
          ? (persisted.status as SyncWorkspaceTaskStatus)
          : "delivered";
        const persistedItem: SyncTaskItem = Object.freeze({
          task_id: persisted.task_id,
          title: persisted.title,
          goal: persisted.goal,
          status,
          revision: rev,
          summary: persisted.summary,
          assigned_bot_handle: null,
          artifacts: Object.freeze(
            artRows.map((a) =>
              Object.freeze({
                filename: a.filename,
                language: a.language,
                content: a.content,
                unified_diff: a.unified_diff,
                summary: a.summary,
                revision: a.revision,
              }),
            ),
          ),
          variant_candidates: Object.freeze(variantCandidates),
          selected_variant_id: selectedVariantId,
          created_at: persisted.created_at,
          updated_at: persisted.updated_at,
        });
        recordAppliedEntity(
          "task",
          persisted.task_id,
          computeTaskEntityHash(persistedItem),
          persisted.updated_at,
        );
      };

      for (const task of bundle.tasks) {
        const existing = this.db
          .prepare(
            `SELECT task_id, title, goal, requested_by_actor_id, assigned_bot_actor_id,
                    status, revision, summary, deliverable_meta_json, created_at, updated_at
             FROM workspace_tasks WHERE task_id = ?`,
          )
          .get(task.task_id) as unknown as TaskSyncRow | undefined;

        if (!existing) {
          const botActorId = this.resolveTaskBotActorId(
            actorId,
            task.assigned_bot_handle,
          );
          const createdAt = task.created_at ?? task.updated_at;
          const statusLabel = TASK_STATUS_LABELS[task.status];
          const deliverableMeta = {
            ...(task.variant_candidates.length > 0
              ? { variant_candidates: task.variant_candidates }
              : {}),
            ...(task.selected_variant_id !== null
              ? { selected_variant_id: task.selected_variant_id }
              : {}),
          };
          this.db
            .prepare(
              `INSERT INTO workspace_tasks (
                 task_id, thread_id, message_id, title, goal,
                 requested_by_actor_id, assigned_bot_actor_id, permission_profile,
                 status, status_label_zh, revision, source_project_dir, apply_status,
                 summary, needs_user_decision, pending_decision_summary, logs_json,
                 deliverable_meta_json, published_post_id, created_at, updated_at
               ) VALUES (?, NULL, NULL, ?, ?, ?, ?, 'managed_workspace', ?, ?, ?, NULL, 'not_applicable', ?, ?, NULL, '[]', ?, NULL, ?, ?)`,
            )
            .run(
              task.task_id,
              task.title,
              task.goal,
              actorId,
              botActorId,
              task.status,
              statusLabel,
              task.revision,
              task.summary,
              task.status === "waiting_approval" ? 1 : 0,
              JSON.stringify(deliverableMeta),
              createdAt,
              task.updated_at,
            );

          const insertArt = this.db.prepare(
            `INSERT INTO workspace_artifacts (
               artifact_id, task_id, revision, filename, language, content, unified_diff,
               summary, change_kind, base_sha256, next_sha256, base_content, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
          );
          for (const art of task.artifacts) {
            insertArt.run(
              `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
              task.task_id,
              art.revision ?? task.revision,
              art.filename,
              art.language,
              art.content,
              art.unified_diff,
              art.summary,
              task.updated_at,
            );
          }

          reloadTaskAndRecordSeq(task.task_id);
          appliedCount += 1;
          continue;
        }

        if (existing.requested_by_actor_id !== actorId) {
          continue;
        }

        const incomingNewer =
          task.revision > existing.revision ||
          (task.revision === existing.revision &&
            compareTimestamps(task.updated_at, existing.updated_at) > 0);
        if (!incomingNewer) {
          continue;
        }

        const currentMeta = safeJsonParse<Record<string, unknown>>(
          existing.deliverable_meta_json,
          {},
        );
        const nextMeta: Record<string, unknown> = {
          ...currentMeta,
          ...(task.variant_candidates.length > 0
            ? { variant_candidates: task.variant_candidates }
            : {}),
          ...(task.selected_variant_id !== null
            ? { selected_variant_id: task.selected_variant_id }
            : {}),
        };
        const statusLabel = TASK_STATUS_LABELS[task.status];

        this.db
          .prepare(
            `UPDATE workspace_tasks
             SET title = ?, goal = ?, status = ?, status_label_zh = ?,
                 revision = ?, summary = ?, needs_user_decision = ?,
                 deliverable_meta_json = ?, updated_at = ?
             WHERE task_id = ?`,
          )
          .run(
            task.title,
            task.goal,
            task.status,
            statusLabel,
            task.revision,
            task.summary,
            task.status === "waiting_approval" ? 1 : 0,
            JSON.stringify(nextMeta),
            task.updated_at,
            task.task_id,
          );

        if (task.artifacts.length > 0) {
          this.db
            .prepare(
              "DELETE FROM workspace_artifacts WHERE task_id = ? AND revision = ?",
            )
            .run(task.task_id, task.revision);
          const insertArt = this.db.prepare(
            `INSERT INTO workspace_artifacts (
               artifact_id, task_id, revision, filename, language, content, unified_diff,
               summary, change_kind, base_sha256, next_sha256, base_content, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
          );
          for (const art of task.artifacts) {
            insertArt.run(
              `art_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
              task.task_id,
              art.revision ?? task.revision,
              art.filename,
              art.language,
              art.content,
              art.unified_diff,
              art.summary,
              task.updated_at,
            );
          }
        }

        reloadTaskAndRecordSeq(task.task_id);
        appliedCount += 1;
      }

      // 5. Saved Messages Notes — O(batch_size) indexed lookup, tombstone non-resurrection,
      //    and immediate in-memory `bySyncId` update for same-batch LWW `[2029, 2028]`.
      if (bundle.saved_notes.length > 0) {
        const savedThreadId = this.host.ensureSavedMessagesThreadId(actorId);

        const findByClientMsgIdStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE thread_id = ? AND client_message_id = ?
           LIMIT 1`,
        );
        const findByMessageIdStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE message_id = ? AND thread_id = ?
           LIMIT 1`,
        );
        const findByCreatedAtStmt = this.db.prepare(
          `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                  body, client_message_id, retracted_at, created_at, updated_at
           FROM im_messages
           WHERE thread_id = ? AND created_at = ? AND retracted_at IS NULL`,
        );

        const bySyncId = new Map<string, SavedMessageSyncRow>();
        const tombstoneCache = new Map<string, SyncTombstoneRow | null>();

        const lookupExistingNote = (
          clientSyncId: string,
        ): SavedMessageSyncRow | undefined => {
          const cached = bySyncId.get(clientSyncId);
          if (cached !== undefined) {
            return cached;
          }
          const byClient = findByClientMsgIdStmt.get(
            savedThreadId,
            clientSyncId,
          ) as unknown as SavedMessageSyncRow | undefined;
          if (byClient) {
            bySyncId.set(clientSyncId, byClient);
            const nativeId = computeNativeSavedNoteSyncId(
              byClient.client_message_id,
              byClient.message_id,
            );
            bySyncId.set(nativeId, byClient);
            return byClient;
          }
          if (clientSyncId.startsWith("sync_note_")) {
            const candidateMsgId = clientSyncId.slice("sync_note_".length);
            if (candidateMsgId.length > 0) {
              const byMsgId = findByMessageIdStmt.get(
                candidateMsgId,
                savedThreadId,
              ) as unknown as SavedMessageSyncRow | undefined;
              if (byMsgId) {
                bySyncId.set(clientSyncId, byMsgId);
                const nativeId = computeNativeSavedNoteSyncId(
                  byMsgId.client_message_id,
                  byMsgId.message_id,
                );
                bySyncId.set(nativeId, byMsgId);
                return byMsgId;
              }
            }
          }
          return undefined;
        };

        const lookupSavedNoteTombstone = (
          clientSyncId: string,
        ): SyncTombstoneRow | null => {
          if (tombstoneCache.has(clientSyncId)) {
            return tombstoneCache.get(clientSyncId) ?? null;
          }
          const row =
            (findTombstoneStmt.get(actorId, "saved_note", clientSyncId) as
              | SyncTombstoneRow
              | undefined) ?? null;
          tombstoneCache.set(clientSyncId, row);
          return row;
        };

        const maxSeqDb = this.db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
          )
          .get(savedThreadId) as { readonly max_seq: number };
        let maxSeq = maxSeqDb.max_seq;

        const insertMsg = this.db.prepare(
          `INSERT INTO im_messages (
             message_id, thread_id, seq, sender_actor_id, message_kind, body,
             reply_to_message_id, forwarded_post_id, forwarded_message_id,
             mentions_json, commands_json, attachments_json, task_id,
             streaming_state, client_message_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, '[]', '[]', '[]', NULL, 'final', ?, ?, ?)`,
        );

        let latestMsgAt: string | null = null;
        for (const note of bundle.saved_notes) {
          let existing = lookupExistingNote(note.client_sync_id);
          const tombstone = lookupSavedNoteTombstone(note.client_sync_id);

          let effectiveTombstoneAt: string | null = tombstone?.deleted_at ?? null;
          if (existing?.retracted_at) {
            if (
              effectiveTombstoneAt === null ||
              compareTimestamps(existing.retracted_at, effectiveTombstoneAt) > 0
            ) {
              effectiveTombstoneAt = existing.retracted_at;
            }
          }

          if (note.deleted === true) {
            const incomingDeletedAt = note.deleted_at ?? note.updated_at;
            const targetKey = existing
              ? computeNativeSavedNoteSyncId(
                  existing.client_message_id,
                  existing.message_id,
                )
              : note.client_sync_id;
            const payloadJson = JSON.stringify({
              created_at: existing?.created_at ?? note.created_at,
              message_kind:
                (existing?.message_kind ?? note.message_kind) === "forward"
                  ? "forward"
                  : "text",
            });
            const tombstoneItem: SyncSavedNoteItem = Object.freeze({
              client_sync_id: targetKey,
              content_hash: computeSavedNoteContentHash(""),
              body: "",
              message_kind:
                (existing?.message_kind ?? note.message_kind) === "forward"
                  ? "forward"
                  : "text",
              created_at: existing?.created_at ?? note.created_at,
              updated_at: incomingDeletedAt,
              deleted: true,
              deleted_at: incomingDeletedAt,
            });
            const tombstoneHash = computeSavedNoteEntityHash(tombstoneItem);

            if (existing && existing.retracted_at === null) {
              if (compareTimestamps(incomingDeletedAt, existing.updated_at) < 0) {
                continue;
              }
              this.db
                .prepare(
                  `UPDATE im_messages
                   SET body = '',
                       mentions_json = '[]',
                       commands_json = '[]',
                       attachments_json = '[]',
                       forwarded_post_id = NULL,
                       forwarded_message_id = NULL,
                       retracted_at = ?,
                       updated_at = ?
                   WHERE message_id = ?`,
                )
                .run(incomingDeletedAt, incomingDeletedAt, existing.message_id);
              const retractedStub: SavedMessageSyncRow = {
                ...existing,
                body: "",
                retracted_at: incomingDeletedAt,
                updated_at: incomingDeletedAt,
              };
              const nativeKey = computeNativeSavedNoteSyncId(
                retractedStub.client_message_id,
                retractedStub.message_id,
              );
              bySyncId.set(note.client_sync_id, retractedStub);
              bySyncId.set(nativeKey, retractedStub);
              const seq = recordAppliedTombstone(
                "saved_note",
                nativeKey,
                incomingDeletedAt,
                payloadJson,
                tombstoneHash,
              );
              const nextTomb: SyncTombstoneRow = {
                actor_id: actorId,
                entity_kind: "saved_note",
                entity_key: nativeKey,
                deleted_at: incomingDeletedAt,
                sync_seq: seq,
                payload_json: payloadJson,
              };
              tombstoneCache.set(note.client_sync_id, nextTomb);
              tombstoneCache.set(nativeKey, nextTomb);
              appliedCount += 1;
            } else if (
              effectiveTombstoneAt === null ||
              compareTimestamps(incomingDeletedAt, effectiveTombstoneAt) > 0
            ) {
              const targetKey = existing
                ? computeNativeSavedNoteSyncId(
                    existing.client_message_id,
                    existing.message_id,
                  )
                : note.client_sync_id;
              const seq = recordAppliedTombstone(
                "saved_note",
                targetKey,
                incomingDeletedAt,
                payloadJson,
                tombstoneHash,
              );
              const nextTomb: SyncTombstoneRow = {
                actor_id: actorId,
                entity_kind: "saved_note",
                entity_key: targetKey,
                deleted_at: incomingDeletedAt,
                sync_seq: seq,
                payload_json: payloadJson,
              };
              tombstoneCache.set(note.client_sync_id, nextTomb);
              tombstoneCache.set(targetKey, nextTomb);
              appliedCount += 1;
            }
            continue;
          }

          // Live note: prevent pre-delete cached bundles (`updated_at <= tombstone.deleted_at`)
          // from resurrecting deleted notes!
          if (
            effectiveTombstoneAt !== null &&
            compareTimestamps(note.updated_at, effectiveTombstoneAt) <= 0
          ) {
            continue;
          }

          // Fallback dedup by (created_at, content_hash) using indexed lookup ONLY when ID missed
          if (!existing) {
            const incomingBodyHash = computeSavedNoteContentHash(note.body);
            const sameCreatedAtRows = findByCreatedAtStmt.all(
              savedThreadId,
              note.created_at,
            ) as unknown as SavedMessageSyncRow[];
            for (const candidate of sameCreatedAtRows) {
              const candHash = computeSavedNoteContentHash(candidate.body);
              if (candHash === incomingBodyHash || candHash === note.content_hash) {
                existing = candidate;
                bySyncId.set(note.client_sync_id, candidate);
                break;
              }
            }
          }

          if (existing) {
            if (existing.retracted_at !== null) {
              // Strictly newer live update after tombstone: restore & clear tombstone
              this.db
                .prepare(
                  `UPDATE im_messages
                   SET body = ?, retracted_at = NULL, edited_at = ?, updated_at = ?
                   WHERE message_id = ?`,
                )
                .run(
                  note.body,
                  note.updated_at,
                  note.updated_at,
                  existing.message_id,
                );
              const nativeKey = computeNativeSavedNoteSyncId(
                existing.client_message_id,
                existing.message_id,
              );
              deleteTombstoneStmt.run(actorId, "saved_note", nativeKey);
              if (nativeKey !== note.client_sync_id) {
                deleteTombstoneStmt.run(
                  actorId,
                  "saved_note",
                  note.client_sync_id,
                );
              }
              tombstoneCache.set(note.client_sync_id, null);
              tombstoneCache.set(nativeKey, null);
              const restoredStub: SavedMessageSyncRow = {
                ...existing,
                body: note.body,
                retracted_at: null,
                updated_at: note.updated_at,
              };
              bySyncId.set(note.client_sync_id, restoredStub);
              bySyncId.set(nativeKey, restoredStub);
              const persistedItem: SyncSavedNoteItem = Object.freeze({
                client_sync_id: nativeKey,
                content_hash: computeSavedNoteContentHash(restoredStub.body),
                body: restoredStub.body,
                message_kind:
                  restoredStub.message_kind === "forward" ? "forward" : "text",
                created_at: restoredStub.created_at,
                updated_at: restoredStub.updated_at,
              });
              recordAppliedEntity(
                "saved_note",
                nativeKey,
                computeSavedNoteEntityHash(persistedItem),
                restoredStub.updated_at,
              );
              appliedCount += 1;
              continue;
            }

            const incomingContentHash = computeSavedNoteContentHash(note.body);
            const existingContentHash = computeSavedNoteContentHash(
              existing.body,
            );
            if (
              existing.body.trim() !== note.body.trim() &&
              compareTimestamps(
                note.updated_at,
                existing.updated_at,
                incomingContentHash,
                existingContentHash,
              ) > 0
            ) {
              this.db
                .prepare(
                  "UPDATE im_messages SET body = ?, edited_at = ?, updated_at = ? WHERE message_id = ?",
                )
                .run(
                  note.body,
                  note.updated_at,
                  note.updated_at,
                  existing.message_id,
                );
              const updatedStub: SavedMessageSyncRow = {
                ...existing,
                body: note.body,
                updated_at: note.updated_at,
              };
              const nativeKey = computeNativeSavedNoteSyncId(
                updatedStub.client_message_id,
                updatedStub.message_id,
              );
              // Update in-memory `bySyncId` immediately so same-batch `[NEWEST@2029, OLDER@2028]` keeps NEWEST!
              bySyncId.set(note.client_sync_id, updatedStub);
              bySyncId.set(nativeKey, updatedStub);
              const persistedItem: SyncSavedNoteItem = Object.freeze({
                client_sync_id: nativeKey,
                content_hash: incomingContentHash,
                body: updatedStub.body,
                message_kind:
                  updatedStub.message_kind === "forward" ? "forward" : "text",
                created_at: updatedStub.created_at,
                updated_at: updatedStub.updated_at,
              });
              recordAppliedEntity(
                "saved_note",
                nativeKey,
                computeSavedNoteEntityHash(persistedItem),
                updatedStub.updated_at,
              );
              appliedCount += 1;
            }
            continue;
          }

          if (tombstone) {
            deleteTombstoneStmt.run(actorId, "saved_note", note.client_sync_id);
            tombstoneCache.set(note.client_sync_id, null);
          }

          maxSeq += 1;
          const messageId = `msg_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
          insertMsg.run(
            messageId,
            savedThreadId,
            maxSeq,
            actorId,
            note.message_kind === "forward" ? "forward" : "text",
            note.body,
            note.client_sync_id,
            note.created_at,
            note.updated_at,
          );
          const insertedStub: SavedMessageSyncRow = {
            message_id: messageId,
            thread_id: savedThreadId,
            seq: maxSeq,
            sender_actor_id: actorId,
            message_kind: note.message_kind ?? "text",
            body: note.body,
            client_message_id: note.client_sync_id,
            retracted_at: null,
            created_at: note.created_at,
            updated_at: note.updated_at,
          };
          bySyncId.set(note.client_sync_id, insertedStub);
          const persistedItem: SyncSavedNoteItem = Object.freeze({
            client_sync_id: note.client_sync_id,
            content_hash: computeSavedNoteContentHash(note.body),
            body: note.body,
            message_kind: note.message_kind === "forward" ? "forward" : "text",
            created_at: note.created_at,
            updated_at: note.updated_at,
          });
          recordAppliedEntity(
            "saved_note",
            note.client_sync_id,
            computeSavedNoteEntityHash(persistedItem),
            note.updated_at,
          );
          if (
            latestMsgAt === null ||
            compareTimestamps(note.created_at, latestMsgAt) > 0
          ) {
            latestMsgAt = note.created_at;
          }
          appliedCount += 1;
        }

        if (latestMsgAt !== null) {
          const canonicalLatest = toCanonicalIso(latestMsgAt);
          this.db
            .prepare(
              `UPDATE im_threads
               SET last_message_at = CASE WHEN last_message_at < ? THEN ? ELSE last_message_at END,
                   updated_at = CASE WHEN updated_at < ? THEN ? ELSE updated_at END
               WHERE thread_id = ?`,
            )
            .run(
              canonicalLatest,
              canonicalLatest,
              canonicalLatest,
              canonicalLatest,
              savedThreadId,
            );
          const prevMember = this.db
            .prepare(
              "SELECT last_read_seq FROM im_members WHERE thread_id = ? AND actor_id = ?",
            )
            .get(savedThreadId, actorId) as
            | { readonly last_read_seq: number }
            | undefined;
          if (prevMember && maxSeq > prevMember.last_read_seq) {
            this.db
              .prepare(
                "UPDATE im_members SET last_read_seq = ? WHERE thread_id = ? AND actor_id = ?",
              )
              .run(maxSeq, savedThreadId, actorId);
            const threadRow = this.db
              .prepare("SELECT updated_at FROM im_threads WHERE thread_id = ?")
              .get(savedThreadId) as { readonly updated_at: string } | undefined;
            recordAppliedEntity(
              "read_cursor",
              SAVED_THREAD_CURSOR_ALIAS,
              computeReadCursorEntityHash(SAVED_THREAD_CURSOR_ALIAS, maxSeq),
              threadRow?.updated_at ?? canonicalLatest,
            );
          }
        }
      }

      // 6. Bookmarks (with first-class tombstone & non-resurrection)
      for (const bm of bundle.bookmarks ?? []) {
        const existingTombstone = findTombstoneStmt.get(
          actorId,
          "bookmark",
          bm.post_id,
        ) as unknown as SyncTombstoneRow | undefined;
        const existingBm = this.db
          .prepare(
            "SELECT post_id, created_at FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
          )
          .get(bm.post_id, actorId) as unknown as BookmarkSyncRow | undefined;

        if (bm.deleted === true) {
          const incomingDeletedAt = bm.deleted_at ?? bm.updated_at;
          const payloadJson = JSON.stringify({
            created_at: existingBm?.created_at ?? bm.created_at ?? incomingDeletedAt,
          });
          const tombstoneItem: SyncBookmarkItem = Object.freeze({
            post_id: bm.post_id,
            updated_at: incomingDeletedAt,
            deleted: true,
            deleted_at: incomingDeletedAt,
          });
          const tombstoneHash = computeBookmarkEntityHash(tombstoneItem);

          if (existingBm) {
            if (compareTimestamps(incomingDeletedAt, existingBm.created_at) < 0) {
              continue;
            }
            this.db
              .prepare(
                "DELETE FROM social_bookmarks WHERE post_id = ? AND actor_id = ?",
              )
              .run(bm.post_id, actorId);
            recordAppliedTombstone(
              "bookmark",
              bm.post_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          } else if (
            !existingTombstone ||
            compareTimestamps(incomingDeletedAt, existingTombstone.deleted_at) >
              0
          ) {
            recordAppliedTombstone(
              "bookmark",
              bm.post_id,
              incomingDeletedAt,
              payloadJson,
              tombstoneHash,
            );
            appliedCount += 1;
          }
          continue;
        }

        if (
          existingTombstone &&
          compareTimestamps(bm.updated_at, existingTombstone.deleted_at) <= 0
        ) {
          continue;
        }

        if (!existingBm) {
          const postExists = this.db
            .prepare("SELECT 1 FROM social_posts WHERE post_id = ?")
            .get(bm.post_id);
          if (!postExists) {
            continue;
          }
          if (existingTombstone) {
            deleteTombstoneStmt.run(actorId, "bookmark", bm.post_id);
          }
          const createdAt = bm.created_at ?? bm.updated_at;
          this.db
            .prepare(
              `INSERT OR IGNORE INTO social_bookmarks (post_id, actor_id, created_at)
               VALUES (?, ?, ?)`,
            )
            .run(bm.post_id, actorId, createdAt);
          recordAppliedEntity(
            "bookmark",
            bm.post_id,
            computeBookmarkEntityHash({
              post_id: bm.post_id,
              created_at: createdAt,
              updated_at: createdAt,
            }),
            createdAt,
          );
          appliedCount += 1;
        }
      }

      // 7. Read Cursors (monotonic MAX CRDT clamped to actual thread max seq)
      for (const cursor of bundle.read_cursors) {
        const targetThreadId =
          cursor.thread_id === SAVED_THREAD_CURSOR_ALIAS
            ? this.host.ensureSavedMessagesThreadId(actorId)
            : cursor.thread_id;
        const member = this.db
          .prepare(
            "SELECT last_read_seq FROM im_members WHERE thread_id = ? AND actor_id = ?",
          )
          .get(targetThreadId, actorId) as
          | { readonly last_read_seq: number }
          | undefined;
        if (!member) {
          continue;
        }
        const maxSeqRow = this.db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
          )
          .get(targetThreadId) as { readonly max_seq: number } | undefined;
        const currentThreadMaxSeq = maxSeqRow?.max_seq ?? 0;
        const clampedSeq = Math.min(cursor.last_read_seq, currentThreadMaxSeq);
        if (clampedSeq <= member.last_read_seq) {
          continue;
        }
        this.db
          .prepare(
            "UPDATE im_members SET last_read_seq = ? WHERE thread_id = ? AND actor_id = ?",
          )
          .run(clampedSeq, targetThreadId, actorId);
        const threadRow = this.db
          .prepare("SELECT updated_at FROM im_threads WHERE thread_id = ?")
          .get(targetThreadId) as { readonly updated_at: string } | undefined;
        recordAppliedEntity(
          "read_cursor",
          cursor.thread_id,
          computeReadCursorEntityHash(cursor.thread_id, clampedSeq),
          threadRow?.updated_at ?? cursor.updated_at ?? new Date().toISOString(),
        );
        appliedCount += 1;
      }
    });

    return { appliedCount, appliedEntityVersions };
  }

  pushDelta(actorId: string, req: SyncPushRequest): SyncPushResponse {
    this.requireActorRow(actorId);
    const clientDeviceId =
      typeof req.client_device_id === "string"
        ? req.client_device_id.trim().slice(0, 128)
        : "";
    const idempotencyKey =
      typeof req.idempotency_key === "string"
        ? req.idempotency_key.trim().slice(0, 160)
        : "";

    if (clientDeviceId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "client_device_id is required for sync push.",
      );
    }
    if (idempotencyKey.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "idempotency_key is required for sync push.",
      );
    }

    // Validate & compute requestDigest BEFORE injecting fallback timestamps!
    const { bundle: sanitizedBundle, requestDigest } =
      sanitizeIncomingBundleWithDigest(req.bundle);

    const existingIdem = this.db
      .prepare(
        `SELECT * FROM platform_sync_idempotency
         WHERE actor_id = ? AND idempotency_key = ?`,
      )
      .get(actorId, idempotencyKey) as unknown as SyncIdempotencyRow | undefined;

    if (existingIdem) {
      if (existingIdem.bundle_hash !== requestDigest) {
        throw new BotCampApiError(
          API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT,
          409,
          `Sync idempotency_key "${idempotencyKey}" was already used with a different bundle payload.`,
        );
      }
      const actorMaxSeq = this.getActorMaxSeq(actorId);
      return Object.freeze({
        accepted: true,
        applied_count: 0,
        latest_seq: Math.max(actorMaxSeq, existingIdem.latest_seq),
      });
    }

    const { appliedCount } = this.applyBundleInternal(actorId, sanitizedBundle);
    const actorMaxSeq = this.getActorMaxSeq(actorId);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO platform_sync_idempotency (
           actor_id, idempotency_key, client_device_id, bundle_hash,
           applied_count, latest_seq, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        actorId,
        idempotencyKey,
        clientDeviceId,
        requestDigest,
        appliedCount,
        actorMaxSeq,
        new Date().toISOString(),
      );

    return Object.freeze({
      accepted: true,
      applied_count: appliedCount,
      latest_seq: actorMaxSeq,
    });
  }

  private persistUpstreamError(
    actorId: string,
    error: unknown,
    secretToken?: string | null,
  ): void {
    const msg = scrubSyncError(
      error instanceof Error ? error.message : String(error),
      secretToken,
    );
    try {
      this.db
        .prepare(
          "UPDATE platform_sync_upstreams SET last_error = ?, updated_at = ? WHERE actor_id = ?",
        )
        .run(msg, new Date().toISOString(), actorId);
    } catch {
      // Ignore DB error if closed concurrently
    }
  }

  private async fetchUpstreamJson<T>(
    url: string,
    init: {
      readonly method: "GET" | "POST";
      readonly token?: string | null;
      readonly body?: unknown;
    },
  ): Promise<{ readonly status: number; readonly data: T | null; readonly rawError: string | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SYNC_HTTP_TIMEOUT_MS);
    timer.unref();
    try {
      const headers: Record<string, string> = {
        accept: "application/json",
      };
      if (init.token) {
        headers["authorization"] = `Bearer ${init.token}`;
      }
      let serializedBody: string | undefined;
      if (init.body !== undefined) {
        headers["content-type"] = "application/json; charset=utf-8";
        serializedBody = JSON.stringify(init.body);
      }
      const resp = await this.fetchImpl(url, {
        method: init.method,
        headers,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      const text = await resp.text();
      let parsed: unknown = null;
      if (text.trim().length > 0) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          parsed = null;
        }
      }
      if (!resp.ok) {
        const errObj =
          parsed && typeof parsed === "object" && "error" in parsed
            ? (parsed as { readonly error?: { readonly message?: string } }).error
            : null;
        const msg =
          typeof errObj?.message === "string" && errObj.message.length > 0
            ? errObj.message
            : `Upstream HTTP ${String(resp.status)}`;
        return { status: resp.status, data: null, rawError: msg };
      }
      return { status: resp.status, data: parsed as T, rawError: null };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        502,
        `Failed to reach sync upstream: ${scrubSyncError(message, init.token)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async configureUpstream(
    actorId: string,
    input: ConfigureSyncUpstreamRequest,
  ): Promise<SyncStatusView> {
    const localActor = this.requireActorRow(actorId);

    if (
      this.host.deploymentMode === "private" &&
      process.env["BOTCAMP_EXTERNAL_SAAS_SYNC"] === "false"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "External cloud sync is disabled in air-gapped private deployment mode.",
      );
    }

    const safeUpstreamUrl = assertSafeSyncUpstreamUrl(input.upstream_url ?? "", {
      allowLoopback: this.allowLoopbackSync,
    });

    const explicitToken = input.remote_token?.trim() || null;
    const rawHandle = input.remote_handle?.trim() || "";
    const password = input.password;
    const autoSync = input.auto_sync === true;

    let remoteToken = "";
    let remoteHandle: string;

    try {
      // 1. Pre-auth health probe: immediately block self-loop binding by server_instance_id
      const healthResp = await this.fetchUpstreamJson<{
        readonly server_instance_id?: string;
      }>(`${safeUpstreamUrl}/healthz`, {
        method: "GET",
      });
      if (
        typeof healthResp.data?.server_instance_id === "string" &&
        healthResp.data.server_instance_id.trim() === this.serverInstanceId
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          SELF_LOOP_ERROR_MESSAGE,
        );
      }
      if (healthResp.status >= 500) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          502,
          `Upstream health probe failed: ${scrubSyncError(healthResp.rawError ?? "upstream unhealthy")}`,
        );
      }

      // 2. Authenticate with remote upstream
      if (explicitToken !== null) {
        const meResp = await this.fetchUpstreamJson<{
          readonly actor?: { readonly handle?: string };
        }>(`${safeUpstreamUrl}/v1/platform/auth/me`, {
          method: "GET",
          token: explicitToken,
        });
        if (!meResp.data?.actor?.handle) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Upstream token validation failed: ${scrubSyncError(meResp.rawError ?? "invalid token", explicitToken)}`,
          );
        }
        remoteToken = explicitToken;
        remoteHandle = meResp.data.actor.handle;
      } else {
        const normalizedHandle = normalizeSyncHandle(rawHandle);
        if (!normalizedHandle) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            "Provide either a valid remote_handle or remote_token to bind Cloud Sync upstream.",
          );
        }

        let loginResp = await this.fetchUpstreamJson<{
          readonly session_token?: string;
          readonly actor?: { readonly handle?: string };
        }>(`${safeUpstreamUrl}/v1/platform/auth/login`, {
          method: "POST",
          body: {
            handle: normalizedHandle,
            ...(password !== undefined ? { password } : {}),
          },
        });

        if (
          !loginResp.data?.session_token &&
          loginResp.status === 401 &&
          input.register_if_missing === true
        ) {
          loginResp = await this.fetchUpstreamJson<{
            readonly session_token?: string;
            readonly actor?: { readonly handle?: string };
          }>(`${safeUpstreamUrl}/v1/platform/auth/register`, {
            method: "POST",
            body: {
              handle: normalizedHandle,
              display_name:
                input.display_name?.trim() ||
                localActor.display_name ||
                normalizedHandle,
              ...(password !== undefined ? { password } : {}),
            },
          });
        }

        if (!loginResp.data?.session_token || !loginResp.data.actor?.handle) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Upstream authentication failed: ${scrubSyncError(loginResp.rawError ?? "invalid credentials")}`,
          );
        }
        remoteToken = loginResp.data.session_token;
        remoteHandle = loginResp.data.actor.handle;
      }

      // 3. Authenticated sync status probe (secondary self-loop + sync capability check)
      const statusResp = await this.fetchUpstreamJson<SyncStatusView>(
        `${safeUpstreamUrl}/v1/platform/sync/status`,
        {
          method: "GET",
          token: remoteToken,
        },
      );
      if (!statusResp.data) {
        throw new BotCampApiError(
          statusResp.status === 401
            ? API_ERROR_CODES.UNAUTHORIZED
            : API_ERROR_CODES.POLICY_VIOLATION,
          statusResp.status === 401 ? 401 : 502,
          `Upstream sync status probe failed: ${scrubSyncError(statusResp.rawError ?? "status probe failed", remoteToken)}`,
        );
      }
      if (statusResp.data.server_instance_id === this.serverInstanceId) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          SELF_LOOP_ERROR_MESSAGE,
        );
      }
    } catch (error) {
      this.persistUpstreamError(actorId, error, remoteToken || explicitToken);
      throw error;
    }

    const nowIso = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;

    const sameTarget =
      existing !== undefined &&
      existing.upstream_url === safeUpstreamUrl &&
      existing.remote_handle === remoteHandle;

    this.db
      .prepare(
        `INSERT INTO platform_sync_upstreams (
           actor_id, upstream_url, remote_handle, remote_token, auto_sync,
           last_pulled_seq, last_pushed_seq, last_synced_at, last_error,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(actor_id) DO UPDATE SET
           upstream_url = excluded.upstream_url,
           remote_handle = excluded.remote_handle,
           remote_token = excluded.remote_token,
           auto_sync = excluded.auto_sync,
           last_pulled_seq = excluded.last_pulled_seq,
           last_pushed_seq = excluded.last_pushed_seq,
           last_synced_at = excluded.last_synced_at,
           last_error = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(
        actorId,
        safeUpstreamUrl,
        remoteHandle,
        remoteToken,
        autoSync ? 1 : 0,
        sameTarget ? existing.last_pulled_seq : 0,
        sameTarget ? existing.last_pushed_seq : 0,
        sameTarget ? existing.last_synced_at : null,
        existing?.created_at ?? nowIso,
        nowIso,
      );

    this.ensureAutoSyncTimerState();
    return this.getStatus(actorId);
  }

  removeUpstream(actorId: string): SyncStatusView {
    this.requireActorRow(actorId);
    this.db
      .prepare("DELETE FROM platform_sync_upstreams WHERE actor_id = ?")
      .run(actorId);
    this.ensureAutoSyncTimerState();
    return this.getStatus(actorId);
  }

  async replicateWithUpstream(actorId: string): Promise<SyncReplicateResult> {
    this.requireActorRow(actorId);
    const upstream = this.db
      .prepare("SELECT * FROM platform_sync_upstreams WHERE actor_id = ?")
      .get(actorId) as unknown as SyncUpstreamRow | undefined;

    if (!upstream) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Cloud Sync upstream is not configured for this account.",
      );
    }

    if (this.inFlightReplications.has(actorId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        409,
        "A Cloud Sync replication is already in progress for this account.",
      );
    }

    this.inFlightReplications.add(actorId);
    try {
      const safeUpstreamUrl = assertSafeSyncUpstreamUrl(upstream.upstream_url, {
        allowLoopback: this.allowLoopbackSync,
      });

      // 1. Pull remote delta pages from upstream
      let pullCursor = upstream.last_pulled_seq;
      let pulledItems = 0;
      const pulledEntityVersions = new Map<string, string>();

      for (let pageIdx = 0; pageIdx < MAX_PULL_PAGES; pageIdx += 1) {
        const pullUrl = `${safeUpstreamUrl}/v1/platform/sync/pull?since_seq=${String(pullCursor)}&limit=200`;
        const pullResp = await this.fetchUpstreamJson<SyncPullResponse>(
          pullUrl,
          {
            method: "GET",
            token: upstream.remote_token,
          },
        );
        if (!pullResp.data) {
          throw new BotCampApiError(
            pullResp.status === 401
              ? API_ERROR_CODES.UNAUTHORIZED
              : API_ERROR_CODES.POLICY_VIOLATION,
            pullResp.status === 401 ? 401 : 502,
            `Upstream pull failed: ${scrubSyncError(pullResp.rawError ?? "unknown error", upstream.remote_token)}`,
          );
        }
        if (pullResp.data.server_instance_id === this.serverInstanceId) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            SELF_LOOP_ERROR_MESSAGE,
          );
        }

        const { bundle: sanitizedIncoming } = sanitizeIncomingBundleWithDigest(
          pullResp.data.bundle ?? emptyBundle(),
        );
        const applied = this.applyBundleInternal(actorId, sanitizedIncoming);
        pulledItems += applied.appliedCount;
        for (const [k, version] of applied.appliedEntityVersions.entries()) {
          pulledEntityVersions.set(k, version);
        }

        const nextSeq =
          typeof pullResp.data.latest_seq === "number" &&
          Number.isInteger(pullResp.data.latest_seq)
            ? Math.max(pullCursor, pullResp.data.latest_seq)
            : pullCursor;
        if (nextSeq > pullCursor) {
          pullCursor = nextSeq;
          this.db
            .prepare(
              "UPDATE platform_sync_upstreams SET last_pulled_seq = ?, updated_at = ? WHERE actor_id = ?",
            )
            .run(pullCursor, new Date().toISOString(), actorId);
        }

        if (!pullResp.data.has_more) {
          break;
        }
      }

      // 2. Refresh local entity sequence tracking and collect outbound delta (incl. tombstones)
      const { entities, seqMap, tombstoneMap, actorMaxSeq } =
        this.refreshActorEntitySeqs(actorId);
      let persistedLastPushedSeq = upstream.last_pushed_seq;

      const shouldPush = (
        entityKey: string,
        currentHash: string,
        currentUpdatedAt: string,
      ): number | null => {
        const pulledVersion = pulledEntityVersions.get(entityKey);
        const currentVersion = `${currentHash}::${currentUpdatedAt}`;
        if (pulledVersion !== undefined && pulledVersion === currentVersion) {
          return null;
        }
        const seq = seqMap.get(entityKey)?.sync_seq ?? 0;
        return seq > persistedLastPushedSeq ? seq : null;
      };

      type OutboundEntry =
        | {
            readonly kind: "preferences";
            readonly seq: number;
            readonly item: SyncPreferencesItem;
          }
        | {
            readonly kind: "saved_note";
            readonly seq: number;
            readonly item: SyncSavedNoteItem;
          }
        | {
            readonly kind: "bookmark";
            readonly seq: number;
            readonly item: SyncBookmarkItem;
          }
        | {
            readonly kind: "custom_bot";
            readonly seq: number;
            readonly item: SyncCustomBotItem;
          }
        | {
            readonly kind: "task";
            readonly seq: number;
            readonly item: SyncTaskItem;
          }
        | {
            readonly kind: "circle";
            readonly seq: number;
            readonly item: SyncCircleItem;
          }
        | {
            readonly kind: "read_cursor";
            readonly seq: number;
            readonly item: SyncReadCursorItem;
          };

      const outboundEntries: OutboundEntry[] = [];
      const liveSavedKeys = new Set<string>();
      const liveBookmarkKeys = new Set<string>();
      const liveCircleKeys = new Set<string>();

      const prefSeq = shouldPush(
        "preferences::self",
        entities.preferences.hash,
        entities.preferences.item.updated_at,
      );
      if (prefSeq !== null) {
        outboundEntries.push({
          kind: "preferences",
          seq: prefSeq,
          item: entities.preferences.item,
        });
      }
      for (const n of entities.savedNotes) {
        liveSavedKeys.add(n.key);
        const seq = shouldPush(`saved_note::${n.key}`, n.hash, n.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "saved_note", seq, item: n.item });
        }
      }
      for (const bm of entities.bookmarks) {
        liveBookmarkKeys.add(bm.key);
        const seq = shouldPush(`bookmark::${bm.key}`, bm.hash, bm.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "bookmark", seq, item: bm.item });
        }
      }
      for (const b of entities.customBots) {
        const seq = shouldPush(`custom_bot::${b.key}`, b.hash, b.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "custom_bot", seq, item: b.item });
        }
      }
      for (const t of entities.tasks) {
        const seq = shouldPush(`task::${t.key}`, t.hash, t.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "task", seq, item: t.item });
        }
      }
      for (const c of entities.circles) {
        liveCircleKeys.add(c.key);
        const seq = shouldPush(`circle::${c.key}`, c.hash, c.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "circle", seq, item: c.item });
        }
      }
      for (const r of entities.readCursors) {
        const seq = shouldPush(`read_cursor::${r.key}`, r.hash, r.updatedAt);
        if (seq !== null) {
          outboundEntries.push({ kind: "read_cursor", seq, item: r.item });
        }
      }

      for (const tomb of tombstoneMap.values()) {
        if (
          tomb.entity_kind === "saved_note" &&
          !liveSavedKeys.has(tomb.entity_key)
        ) {
          const item = this.buildSavedNoteTombstoneItem(tomb);
          const hash = computeSavedNoteEntityHash(item);
          const seq = shouldPush(
            `saved_note::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "saved_note", seq, item });
          }
        } else if (
          tomb.entity_kind === "bookmark" &&
          !liveBookmarkKeys.has(tomb.entity_key)
        ) {
          const item = this.buildBookmarkTombstoneItem(tomb);
          const hash = computeBookmarkEntityHash(item);
          const seq = shouldPush(
            `bookmark::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "bookmark", seq, item });
          }
        } else if (
          tomb.entity_kind === "circle" &&
          !liveCircleKeys.has(tomb.entity_key)
        ) {
          const item = this.buildCircleTombstoneItem(tomb);
          const hash = computeCircleEntityHash(item);
          const seq = shouldPush(
            `circle::${tomb.entity_key}`,
            hash,
            tomb.deleted_at,
          );
          if (seq !== null) {
            outboundEntries.push({ kind: "circle", seq, item });
          }
        }
      }

      // Sort by monotonic sync_seq ASC so per-chunk cursor advancement never skips lower seqs
      outboundEntries.sort((a, b) => a.seq - b.seq);

      // 3. Push outbound local delta in chunks of <= 200 items, advancing last_pushed_seq ONLY per acked chunk
      let pushedItems = 0;
      for (
        let offset = 0;
        offset < outboundEntries.length;
        offset += OUTBOUND_PUSH_CHUNK_SIZE
      ) {
        const chunk = outboundEntries.slice(
          offset,
          offset + OUTBOUND_PUSH_CHUNK_SIZE,
        );
        let preferences: SyncPreferencesItem | null = null;
        const savedNotes: SyncSavedNoteItem[] = [];
        const bookmarks: SyncBookmarkItem[] = [];
        const customBots: SyncCustomBotItem[] = [];
        const tasks: SyncTaskItem[] = [];
        const circles: SyncCircleItem[] = [];
        const readCursors: SyncReadCursorItem[] = [];

        for (const entry of chunk) {
          switch (entry.kind) {
            case "preferences":
              preferences = entry.item;
              break;
            case "saved_note":
              savedNotes.push(entry.item);
              break;
            case "bookmark":
              bookmarks.push(entry.item);
              break;
            case "custom_bot":
              customBots.push(entry.item);
              break;
            case "task":
              tasks.push(entry.item);
              break;
            case "circle":
              circles.push(entry.item);
              break;
            case "read_cursor":
              readCursors.push(entry.item);
              break;
          }
        }

        const chunkBundle: SyncDeltaBundle = Object.freeze({
          preferences,
          saved_notes: Object.freeze(savedNotes),
          bookmarks: Object.freeze(bookmarks),
          custom_bots: Object.freeze(customBots),
          tasks: Object.freeze(tasks),
          circles: Object.freeze(circles),
          read_cursors: Object.freeze(readCursors),
        });

        if (countBundleItems(chunkBundle) === 0) {
          continue;
        }

        const chunkMinSeq = chunk[0]?.seq ?? persistedLastPushedSeq;
        const chunkMaxSeq =
          chunk[chunk.length - 1]?.seq ?? persistedLastPushedSeq;
        const idempotencyKey = `sync_${this.serverInstanceId}_${sha256Hex(
          canonicalJson({
            actorId,
            chunkMinSeq,
            chunkMaxSeq,
            bundle: chunkBundle,
          }),
        ).slice(0, 24)}`;

        const pushReq: SyncPushRequest = {
          client_device_id: this.serverInstanceId,
          idempotency_key: idempotencyKey,
          bundle: chunkBundle,
        };
        const pushResp = await this.fetchUpstreamJson<SyncPushResponse>(
          `${safeUpstreamUrl}/v1/platform/sync/push`,
          {
            method: "POST",
            token: upstream.remote_token,
            body: pushReq,
          },
        );
        if (!pushResp.data || !pushResp.data.accepted) {
          throw new BotCampApiError(
            pushResp.status === 401
              ? API_ERROR_CODES.UNAUTHORIZED
              : API_ERROR_CODES.POLICY_VIOLATION,
            pushResp.status === 401 ? 401 : 502,
            `Upstream push failed: ${scrubSyncError(pushResp.rawError ?? "unknown error", upstream.remote_token)}`,
          );
        }
        pushedItems +=
          typeof pushResp.data.applied_count === "number" &&
          Number.isInteger(pushResp.data.applied_count) &&
          pushResp.data.applied_count >= 0
            ? pushResp.data.applied_count
            : 0;

        persistedLastPushedSeq = Math.max(persistedLastPushedSeq, chunkMaxSeq);
        this.db
          .prepare(
            "UPDATE platform_sync_upstreams SET last_pushed_seq = ?, updated_at = ? WHERE actor_id = ?",
          )
          .run(persistedLastPushedSeq, new Date().toISOString(), actorId);
      }

      const finalPushedSeq = Math.max(persistedLastPushedSeq, actorMaxSeq);
      const syncedAt = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE platform_sync_upstreams
           SET last_pulled_seq = ?, last_pushed_seq = ?,
               last_synced_at = ?, last_error = NULL, updated_at = ?
           WHERE actor_id = ?`,
        )
        .run(pullCursor, finalPushedSeq, syncedAt, syncedAt, actorId);

      return Object.freeze({
        status: this.getStatus(actorId),
        pulled_items: pulledItems,
        pushed_items: pushedItems,
        synced_at: syncedAt,
      });
    } catch (error) {
      this.persistUpstreamError(actorId, error, upstream.remote_token);
      throw error;
    } finally {
      this.inFlightReplications.delete(actorId);
    }
  }
}

export type { SQLInputValue };
