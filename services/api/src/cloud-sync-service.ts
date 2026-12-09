import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type CircleMineralTone,
  type CircleSummaryView,
  type ConfigureSyncUpstreamRequest,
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
const MAX_PULL_PAGES = 50;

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

function emptyBundle(): SyncDeltaBundle {
  return Object.freeze({
    preferences: null,
    saved_notes: Object.freeze([]),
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
    bundle.custom_bots.length +
    bundle.tasks.length +
    bundle.circles.length +
    bundle.read_cursors.length
  );
}

function computeSavedNoteSyncId(
  clientMessageId: string | null,
  body: string,
  createdAt: string,
): string {
  if (clientMessageId && clientMessageId.startsWith("sync_note_")) {
    return clientMessageId;
  }
  return `sync_note_${sha256Hex(`${body.trim()}\n${createdAt}`).slice(0, 24)}`;
}

function computeSavedNoteContentHash(body: string): string {
  return sha256Hex(body.trim());
}

function sanitizeIncomingBundle(raw: unknown): SyncDeltaBundle {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Sync push request requires a valid bundle object.",
    );
  }
  const obj = raw as Record<string, unknown>;

  let preferences: SyncPreferencesItem | null = null;
  if (
    obj["preferences"] !== null &&
    obj["preferences"] !== undefined &&
    typeof obj["preferences"] === "object" &&
    !Array.isArray(obj["preferences"])
  ) {
    const p = obj["preferences"] as Record<string, unknown>;
    const displayName =
      typeof p["display_name"] === "string" ? p["display_name"].trim().slice(0, 64) : "";
    const updatedAt =
      typeof p["updated_at"] === "string" && p["updated_at"].trim().length > 0
        ? p["updated_at"].trim()
        : new Date().toISOString();
    if (displayName.length > 0) {
      preferences = Object.freeze({
        display_name: displayName,
        bio: typeof p["bio"] === "string" ? p["bio"].trim().slice(0, 280) : "",
        role_title:
          typeof p["role_title"] === "string"
            ? p["role_title"].trim().slice(0, 80)
            : "",
        ...(typeof p["avatar_hue"] === "number" && Number.isFinite(p["avatar_hue"])
          ? { avatar_hue: Math.abs(Math.round(p["avatar_hue"])) % 360 }
          : {}),
        ...(typeof p["avatar_emoji"] === "string" && p["avatar_emoji"].trim().length > 0
          ? { avatar_emoji: p["avatar_emoji"].trim().slice(0, 8) }
          : {}),
        updated_at: updatedAt,
      });
    }
  }

  const savedNotes: SyncSavedNoteItem[] = [];
  if (Array.isArray(obj["saved_notes"])) {
    for (const rawNote of (obj["saved_notes"] as unknown[]).slice(0, 500)) {
      if (!rawNote || typeof rawNote !== "object" || Array.isArray(rawNote)) {
        continue;
      }
      const n = rawNote as Record<string, unknown>;
      const body = typeof n["body"] === "string" ? n["body"].trim() : "";
      if (body.length === 0) continue;
      const createdAt =
        typeof n["created_at"] === "string" && n["created_at"].trim().length > 0
          ? n["created_at"].trim()
          : new Date().toISOString();
      const updatedAt =
        typeof n["updated_at"] === "string" && n["updated_at"].trim().length > 0
          ? n["updated_at"].trim()
          : createdAt;
      const clientSyncId =
        typeof n["client_sync_id"] === "string" && n["client_sync_id"].trim().length > 0
          ? n["client_sync_id"].trim().slice(0, 128)
          : computeSavedNoteSyncId(null, body, createdAt);
      const contentHash =
        typeof n["content_hash"] === "string" && n["content_hash"].trim().length > 0
          ? n["content_hash"].trim().slice(0, 128)
          : computeSavedNoteContentHash(body);
      const messageKind: "text" | "forward" =
        n["message_kind"] === "forward" ? "forward" : "text";
      savedNotes.push(
        Object.freeze({
          client_sync_id: clientSyncId,
          content_hash: contentHash,
          body: body.slice(0, 16_000),
          message_kind: messageKind,
          created_at: createdAt,
          updated_at: updatedAt,
        }),
      );
    }
  }

  const customBots: SyncCustomBotItem[] = [];
  if (Array.isArray(obj["custom_bots"])) {
    for (const rawBot of (obj["custom_bots"] as unknown[]).slice(0, 100)) {
      if (!rawBot || typeof rawBot !== "object" || Array.isArray(rawBot)) {
        continue;
      }
      const b = rawBot as Record<string, unknown>;
      const handle =
        typeof b["handle"] === "string" ? normalizeSyncHandle(b["handle"]) : null;
      const displayName =
        typeof b["display_name"] === "string" ? b["display_name"].trim().slice(0, 64) : "";
      if (!handle || displayName.length === 0) continue;
      const memoryRules: SyncBotMemoryRuleItem[] = [];
      if (Array.isArray(b["memory_rules"])) {
        for (const rawRule of (b["memory_rules"] as unknown[]).slice(0, 100)) {
          if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
            continue;
          }
          const r = rawRule as Record<string, unknown>;
          const kind = r["rule_kind"];
          const text =
            typeof r["rule_text"] === "string" ? r["rule_text"].trim().slice(0, 280) : "";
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
              created_at:
                typeof r["created_at"] === "string" && r["created_at"].trim().length > 0
                  ? r["created_at"].trim()
                  : new Date().toISOString(),
            }),
          );
        }
      }
      customBots.push(
        Object.freeze({
          handle,
          display_name: displayName,
          bio: typeof b["bio"] === "string" ? b["bio"].trim().slice(0, 280) : "",
          role_title:
            typeof b["role_title"] === "string" ? b["role_title"].trim().slice(0, 80) : "",
          avatar_emoji:
            typeof b["avatar_emoji"] === "string" && b["avatar_emoji"].trim().length > 0
              ? b["avatar_emoji"].trim().slice(0, 8)
              : "🤖",
          avatar_hue:
            typeof b["avatar_hue"] === "number" && Number.isFinite(b["avatar_hue"])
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
          updated_at:
            typeof b["updated_at"] === "string" && b["updated_at"].trim().length > 0
              ? b["updated_at"].trim()
              : new Date().toISOString(),
        }),
      );
    }
  }

  const tasks: SyncTaskItem[] = [];
  if (Array.isArray(obj["tasks"])) {
    for (const rawTask of (obj["tasks"] as unknown[]).slice(0, 200)) {
      if (!rawTask || typeof rawTask !== "object" || Array.isArray(rawTask)) {
        continue;
      }
      const t = rawTask as Record<string, unknown>;
      const taskId =
        typeof t["task_id"] === "string" ? t["task_id"].trim().slice(0, 128) : "";
      const title =
        typeof t["title"] === "string" ? t["title"].trim().slice(0, 200) : "";
      const goal =
        typeof t["goal"] === "string" ? t["goal"].trim().slice(0, 4000) : "";
      if (taskId.length === 0 || title.length === 0) continue;
      const rawStatus = typeof t["status"] === "string" ? t["status"] : "delivered";
      const status: SyncWorkspaceTaskStatus = VALID_TASK_STATUSES.has(
        rawStatus as SyncWorkspaceTaskStatus,
      )
        ? (rawStatus as SyncWorkspaceTaskStatus)
        : "delivered";
      const revision =
        typeof t["revision"] === "number" && Number.isInteger(t["revision"]) && t["revision"] >= 1
          ? t["revision"]
          : 1;
      const artifacts: SyncTaskArtifactItem[] = [];
      if (Array.isArray(t["artifacts"])) {
        for (const rawArt of (t["artifacts"] as unknown[]).slice(0, 40)) {
          if (!rawArt || typeof rawArt !== "object" || Array.isArray(rawArt)) {
            continue;
          }
          const a = rawArt as Record<string, unknown>;
          const filename =
            typeof a["filename"] === "string" ? a["filename"].trim().slice(0, 200) : "";
          if (filename.length === 0) continue;
          artifacts.push(
            Object.freeze({
              filename,
              language:
                typeof a["language"] === "string" && a["language"].trim().length > 0
                  ? a["language"].trim().slice(0, 40)
                  : "text",
              content: typeof a["content"] === "string" ? a["content"] : "",
              unified_diff:
                typeof a["unified_diff"] === "string" ? a["unified_diff"] : null,
              summary: typeof a["summary"] === "string" ? a["summary"].slice(0, 1000) : "",
              revision:
                typeof a["revision"] === "number" && Number.isInteger(a["revision"]) && a["revision"] >= 1
                  ? a["revision"]
                  : revision,
            }),
          );
        }
      }
      const variants: SyncTaskVariantCandidateItem[] = [];
      if (Array.isArray(t["variant_candidates"])) {
        for (const rawVar of (t["variant_candidates"] as unknown[]).slice(0, 10)) {
          if (!rawVar || typeof rawVar !== "object" || Array.isArray(rawVar)) {
            continue;
          }
          const v = rawVar as Record<string, unknown>;
          const variantId =
            typeof v["variant_id"] === "string" ? v["variant_id"].trim().slice(0, 80) : "";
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
              summary: typeof v["summary"] === "string" ? v["summary"].slice(0, 500) : "",
              filename:
                typeof v["filename"] === "string" ? v["filename"].trim().slice(0, 200) : "deliverable.md",
              language:
                typeof v["language"] === "string" ? v["language"].trim().slice(0, 40) : "markdown",
              content: typeof v["content"] === "string" ? v["content"] : "",
            }),
          );
        }
      }
      const updatedAt =
        typeof t["updated_at"] === "string" && t["updated_at"].trim().length > 0
          ? t["updated_at"].trim()
          : new Date().toISOString();
      const createdAt =
        typeof t["created_at"] === "string" && t["created_at"].trim().length > 0
          ? t["created_at"].trim()
          : updatedAt;
      tasks.push(
        Object.freeze({
          task_id: taskId,
          title,
          goal: goal || title,
          status,
          revision,
          summary: typeof t["summary"] === "string" ? t["summary"].slice(0, 4000) : "",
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
          created_at: createdAt,
          updated_at: updatedAt,
        }),
      );
    }
  }

  const circles: SyncCircleItem[] = [];
  if (Array.isArray(obj["circles"])) {
    for (const rawCircle of (obj["circles"] as unknown[]).slice(0, 100)) {
      if (!rawCircle || typeof rawCircle !== "object" || Array.isArray(rawCircle)) {
        continue;
      }
      const c = rawCircle as Record<string, unknown>;
      const slug =
        typeof c["slug"] === "string" ? c["slug"].trim().toLowerCase().slice(0, 64) : "";
      const title =
        typeof c["title"] === "string" ? c["title"].trim().slice(0, 48) : "";
      if (slug.length === 0 || title.length < 2) continue;
      const manifesto =
        typeof c["manifesto"] === "string" && c["manifesto"].trim().length >= 2
          ? c["manifesto"].trim().slice(0, 300)
          : `${title} 真实同好交流圈`;
      const stewardRules =
        typeof c["steward_rules_zh"] === "string" &&
        c["steward_rules_zh"].trim().length >= 2
          ? c["steward_rules_zh"].trim().slice(0, 600)
          : "守住圈子真实交流氛围，静默过滤纯水帖与硬广。";
      const rawTone = c["mineral_tone"];
      const mineralTone: CircleMineralTone =
        typeof rawTone === "string" &&
        VALID_MINERAL_TONES.has(rawTone as CircleMineralTone)
          ? (rawTone as CircleMineralTone)
          : "slate";
      const domainTags = Array.isArray(c["domain_tags"])
        ? Object.freeze(
            (c["domain_tags"] as unknown[])
              .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
              .map((x) => x.trim().slice(0, 32))
              .slice(0, 10),
          )
        : undefined;
      circles.push(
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
          joined: c["joined"] !== false,
          updated_at:
            typeof c["updated_at"] === "string" && c["updated_at"].trim().length > 0
              ? c["updated_at"].trim()
              : new Date().toISOString(),
        }),
      );
    }
  }

  const readCursors: SyncReadCursorItem[] = [];
  if (Array.isArray(obj["read_cursors"])) {
    for (const rawCur of (obj["read_cursors"] as unknown[]).slice(0, 300)) {
      if (!rawCur || typeof rawCur !== "object" || Array.isArray(rawCur)) {
        continue;
      }
      const rc = rawCur as Record<string, unknown>;
      const threadId =
        typeof rc["thread_id"] === "string" ? rc["thread_id"].trim().slice(0, 128) : "";
      const lastReadSeq = rc["last_read_seq"];
      if (
        threadId.length === 0 ||
        typeof lastReadSeq !== "number" ||
        !Number.isInteger(lastReadSeq) ||
        lastReadSeq < 0
      ) {
        continue;
      }
      readCursors.push(
        Object.freeze({
          thread_id: threadId,
          last_read_seq: lastReadSeq,
          ...(typeof rc["updated_at"] === "string" && rc["updated_at"].trim().length > 0
            ? { updated_at: rc["updated_at"].trim() }
            : {}),
        }),
      );
    }
  }

  return Object.freeze({
    preferences,
    saved_notes: Object.freeze(savedNotes),
    custom_bots: Object.freeze(customBots),
    tasks: Object.freeze(tasks),
    circles: Object.freeze(circles),
    read_cursors: Object.freeze(readCursors),
  });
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

    // 1. Preferences (hash ignores online_state so login alone does not bump preference seq)
    const existingPrefSeq = this.db
      .prepare(
        `SELECT content_hash, updated_at FROM platform_sync_entity_seq
         WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
      )
      .get(actorId) as { readonly content_hash: string; readonly updated_at: string } | undefined;
    const prefHash = sha256Hex(
      canonicalJson({
        display_name: actor.display_name,
        bio: actor.bio,
        role_title: actor.role_title,
      }),
    );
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

    // 2. Saved Messages notes
    const savedRows = this.db
      .prepare(
        `SELECT m.message_id, m.thread_id, m.seq, m.sender_actor_id,
                m.message_kind, m.body, m.client_message_id,
                m.created_at, m.updated_at
         FROM im_messages m
         JOIN im_threads t ON t.thread_id = m.thread_id
         WHERE t.direct_pair_key = ?
           AND m.retracted_at IS NULL
         ORDER BY m.seq ASC`,
      )
      .all(`saved::${actorId}`) as unknown as SavedMessageSyncRow[];
    const savedNotes = savedRows.map((row) => {
      const syncId = computeSavedNoteSyncId(
        row.client_message_id,
        row.body,
        row.created_at,
      );
      const contentHash = computeSavedNoteContentHash(row.body);
      const item: SyncSavedNoteItem = Object.freeze({
        client_sync_id: syncId,
        content_hash: contentHash,
        body: row.body,
        message_kind: row.message_kind === "forward" ? "forward" : "text",
        created_at: row.created_at,
        updated_at: row.updated_at,
      });
      return {
        key: syncId,
        item,
        hash: sha256Hex(
          canonicalJson({
            client_sync_id: item.client_sync_id,
            content_hash: item.content_hash,
            body: item.body,
            message_kind: item.message_kind,
            created_at: item.created_at,
          }),
        ),
        updatedAt: row.updated_at,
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
        .filter((m) => VALID_MEMORY_RULE_KINDS.has(m.rule_kind as SyncBotMemoryRuleKind))
        .map((m) =>
          Object.freeze({
            rule_kind: m.rule_kind as SyncBotMemoryRuleKind,
            rule_text: m.rule_text,
            created_at: m.created_at,
          }),
        );
      let effectiveUpdatedAt = bot.updated_at;
      for (const r of memoryRules) {
        if (r.created_at > effectiveUpdatedAt) {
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
      const normalizedMemoryKeys = memoryRules
        .map((m) => `${m.rule_kind}::${m.rule_text.trim()}`)
        .sort();
      return {
        key: bot.handle,
        item,
        hash: sha256Hex(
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
        ),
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
        typeof row.revision === "number" && row.revision >= 1 ? row.revision : 1;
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
      const botHandleRow = actorHandleByIdStmt.get(row.assigned_bot_actor_id) as
        | { readonly handle: string }
        | undefined;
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
        hash: sha256Hex(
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
        ),
        updatedAt: row.updated_at,
      };
    });

    // 5. Joined Circles
    const circleRows = this.db
      .prepare(
        `SELECT c.circle_id, c.slug, c.title, c.mineral_tone, c.manifesto,
                c.geo_city, c.domain_tags_json, c.creator_actor_id,
                c.steward_bot_actor_id, c.steward_rules_zh, c.updated_at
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
      const item: SyncCircleItem = Object.freeze({
        slug: c.slug,
        title: c.title,
        manifesto: c.manifesto,
        steward_rules_zh: c.steward_rules_zh,
        mineral_tone: mineralTone,
        geo_city: c.geo_city,
        domain_tags: Object.freeze(domainTags),
        joined: true,
        updated_at: c.updated_at,
      });
      return {
        key: c.slug.toLowerCase(),
        item,
        hash: sha256Hex(
          canonicalJson({
            slug: item.slug.toLowerCase(),
            title: item.title,
            manifesto: item.manifesto,
            steward_rules_zh: item.steward_rules_zh,
            mineral_tone: item.mineral_tone,
            geo_city: item.geo_city,
          }),
        ),
        updatedAt: c.updated_at,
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
        hash: sha256Hex(
          canonicalJson({
            thread_id: item.thread_id,
            last_read_seq: item.last_read_seq,
          }),
        ),
        updatedAt: rc.updated_at,
      };
    });

    return {
      preferences: { item: preferences, hash: prefHash },
      savedNotes,
      customBots,
      tasks,
      circles,
      readCursors,
    };
  }

  private refreshActorEntitySeqs(actorId: string): {
    readonly entities: ReturnType<CloudSyncService["collectCurrentActorEntities"]>;
    readonly seqMap: Map<string, SyncEntitySeqRow>;
    readonly actorMaxSeq: number;
  } {
    return this.runInTransaction(() => {
      const entities = this.collectCurrentActorEntities(actorId);
      const existingRows = this.db
        .prepare("SELECT * FROM platform_sync_entity_seq WHERE actor_id = ?")
        .all(actorId) as unknown as SyncEntitySeqRow[];
      const seqMap = new Map<string, SyncEntitySeqRow>();
      for (const row of existingRows) {
        seqMap.set(`${row.entity_kind}::${row.entity_key}`, row);
      }

      const upsertStmt = this.db.prepare(
        `INSERT INTO platform_sync_entity_seq (
           actor_id, entity_kind, entity_key, content_hash, sync_seq, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(actor_id, entity_kind, entity_key) DO UPDATE SET
           content_hash = excluded.content_hash,
           sync_seq = excluded.sync_seq,
           updated_at = excluded.updated_at`,
      );

      const syncOne = (
        entityKind: string,
        entityKey: string,
        contentHash: string,
        updatedAt: string,
      ): void => {
        const mapKey = `${entityKind}::${entityKey}`;
        const existing = seqMap.get(mapKey);
        if (existing && existing.content_hash === contentHash) {
          return;
        }
        const seq = this.nextGlobalSeq();
        upsertStmt.run(actorId, entityKind, entityKey, contentHash, seq, updatedAt);
        seqMap.set(mapKey, {
          actor_id: actorId,
          entity_kind: entityKind,
          entity_key: entityKey,
          content_hash: contentHash,
          sync_seq: seq,
          updated_at: updatedAt,
        });
      };

      syncOne(
        "preferences",
        "self",
        entities.preferences.hash,
        entities.preferences.item.updated_at,
      );
      for (const n of entities.savedNotes) {
        syncOne("saved_note", n.key, n.hash, n.updatedAt);
      }
      for (const b of entities.customBots) {
        syncOne("custom_bot", b.key, b.hash, b.updatedAt);
      }
      for (const t of entities.tasks) {
        syncOne("task", t.key, t.hash, t.updatedAt);
      }
      for (const c of entities.circles) {
        syncOne("circle", c.key, c.hash, c.updatedAt);
      }
      for (const r of entities.readCursors) {
        syncOne("read_cursor", r.key, r.hash, r.updatedAt);
      }

      let actorMaxSeq = 0;
      for (const row of seqMap.values()) {
        if (row.sync_seq > actorMaxSeq) {
          actorMaxSeq = row.sync_seq;
        }
      }
      return { entities, seqMap, actorMaxSeq };
    });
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

    const { entities, seqMap, actorMaxSeq } = this.refreshActorEntitySeqs(actorId);

    type TaggedDelta =
      | { readonly kind: "preferences"; readonly seq: number; readonly item: SyncPreferencesItem }
      | { readonly kind: "saved_note"; readonly seq: number; readonly item: SyncSavedNoteItem }
      | { readonly kind: "custom_bot"; readonly seq: number; readonly item: SyncCustomBotItem }
      | { readonly kind: "task"; readonly seq: number; readonly item: SyncTaskItem }
      | { readonly kind: "circle"; readonly seq: number; readonly item: SyncCircleItem }
      | { readonly kind: "read_cursor"; readonly seq: number; readonly item: SyncReadCursorItem };

    const deltas: TaggedDelta[] = [];

    const prefSeq = seqMap.get("preferences::self")?.sync_seq ?? 0;
    if (prefSeq > fromSeq) {
      deltas.push({
        kind: "preferences",
        seq: prefSeq,
        item: entities.preferences.item,
      });
    }
    for (const n of entities.savedNotes) {
      const seq = seqMap.get(`saved_note::${n.key}`)?.sync_seq ?? 0;
      if (seq > fromSeq) {
        deltas.push({ kind: "saved_note", seq, item: n.item });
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

    deltas.sort((a, b) => a.seq - b.seq);
    const hasMore = deltas.length > limit;
    const page = hasMore ? deltas.slice(0, limit) : deltas;

    let preferences: SyncPreferencesItem | null = null;
    const savedNotes: SyncSavedNoteItem[] = [];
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

      const anyNamedBot = this.db
        .prepare(
          `SELECT actor_id FROM platform_actors
           WHERE LOWER(handle) = LOWER(?) AND kind = 'bot'`,
        )
        .get(normalized) as { readonly actor_id: string } | undefined;
      if (anyNamedBot) return anyNamedBot.actor_id;
    }

    const firstOwnBot = this.db
      .prepare(
        `SELECT actor_id FROM platform_actors
         WHERE kind = 'bot' AND owner_actor_id = ?
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(actorId) as { readonly actor_id: string } | undefined;
    if (firstOwnBot) return firstOwnBot.actor_id;

    const anyBot = this.db
      .prepare(
        "SELECT actor_id FROM platform_actors WHERE kind = 'bot' ORDER BY created_at ASC LIMIT 1",
      )
      .get() as { readonly actor_id: string } | undefined;
    if (anyBot) return anyBot.actor_id;

    return actorId;
  }

  private applyBundleInternal(
    actorId: string,
    bundle: SyncDeltaBundle,
  ): {
    readonly appliedCount: number;
    readonly appliedEntityKeys: Set<string>;
  } {
    let appliedCount = 0;
    const appliedEntityKeys = new Set<string>();

    // Ensure local entity timestamps are observed before LWW comparisons
    this.refreshActorEntitySeqs(actorId);

    this.runInTransaction(() => {
      // 1. Preferences (LWW on preference updated_at)
      if (bundle.preferences !== null) {
        const pref = bundle.preferences;
        const localActor = this.requireActorRow(actorId);
        const prefSeqRow = this.db
          .prepare(
            `SELECT updated_at FROM platform_sync_entity_seq
             WHERE actor_id = ? AND entity_kind = 'preferences' AND entity_key = 'self'`,
          )
          .get(actorId) as { readonly updated_at: string } | undefined;
        const localPrefUpdatedAt = prefSeqRow?.updated_at ?? localActor.updated_at;
        const differs =
          localActor.display_name !== pref.display_name ||
          localActor.bio !== pref.bio ||
          localActor.role_title !== pref.role_title;

        if (differs && pref.updated_at > localPrefUpdatedAt) {
          this.db
            .prepare(
              `UPDATE platform_actors
               SET display_name = ?, bio = ?, role_title = ?, updated_at = ?
               WHERE actor_id = ?`,
            )
            .run(
              pref.display_name,
              pref.bio,
              pref.role_title,
              pref.updated_at,
              actorId,
            );
          appliedCount += 1;
          appliedEntityKeys.add("preferences::self");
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
          if (fieldsDiffer && bot.updated_at > existing.updated_at) {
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

        if (botMutated) {
          appliedCount += 1;
          appliedEntityKeys.add(`custom_bot::${bot.handle}`);
        }
      }

      // 3. Autonomous Circles (create or join; LWW metadata update if creator)
      for (const circle of bundle.circles) {
        const existing = this.db
          .prepare("SELECT * FROM dist_circles WHERE LOWER(slug) = LOWER(?)")
          .get(circle.slug) as unknown as CircleSyncRow | undefined;

        if (!existing) {
          this.host.createSyncedCircle({
            creatorActorId: actorId,
            item: circle,
          });
          appliedCount += 1;
          appliedEntityKeys.add(`circle::${circle.slug.toLowerCase()}`);
          continue;
        }

        let circleMutated = false;
        const memberRow = this.db
          .prepare(
            "SELECT 1 FROM dist_circle_members WHERE circle_id = ? AND actor_id = ?",
          )
          .get(existing.circle_id, actorId);
        if (!memberRow && circle.joined !== false) {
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
          if (differs && circle.updated_at > existing.updated_at) {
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
          appliedCount += 1;
          appliedEntityKeys.add(`circle::${circle.slug.toLowerCase()}`);
        }
      }

      // 4. Deliverable Workspace Tasks (LWW on revision then updated_at)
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

          appliedCount += 1;
          appliedEntityKeys.add(`task::${task.task_id}`);
          continue;
        }

        if (existing.requested_by_actor_id !== actorId) {
          continue;
        }

        const incomingNewer =
          task.revision > existing.revision ||
          (task.revision === existing.revision &&
            task.updated_at > existing.updated_at);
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

        appliedCount += 1;
        appliedEntityKeys.add(`task::${task.task_id}`);
      }

      // 5. Saved Messages Notes (idempotent by client_sync_id OR content_hash + created_at)
      if (bundle.saved_notes.length > 0) {
        const savedThreadId = this.host.ensureSavedMessagesThreadId(actorId);
        const existingNotes = this.db
          .prepare(
            `SELECT message_id, thread_id, seq, sender_actor_id, message_kind,
                    body, client_message_id, created_at, updated_at
             FROM im_messages
             WHERE thread_id = ? AND retracted_at IS NULL`,
          )
          .all(savedThreadId) as unknown as SavedMessageSyncRow[];

        const bySyncId = new Map<string, SavedMessageSyncRow>();
        const byHashAndTime = new Map<string, SavedMessageSyncRow>();
        let maxSeq = 0;
        for (const row of existingNotes) {
          if (row.seq > maxSeq) maxSeq = row.seq;
          const computedId = computeSavedNoteSyncId(
            row.client_message_id,
            row.body,
            row.created_at,
          );
          bySyncId.set(computedId, row);
          if (row.client_message_id) {
            bySyncId.set(row.client_message_id, row);
          }
          byHashAndTime.set(
            `${computeSavedNoteContentHash(row.body)}::${row.created_at}`,
            row,
          );
        }

        // Also check actual max seq including any retracted rows to obey UNIQUE(thread_id, seq)
        const maxSeqDb = this.db
          .prepare(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM im_messages WHERE thread_id = ?",
          )
          .get(savedThreadId) as { readonly max_seq: number };
        maxSeq = Math.max(maxSeq, maxSeqDb.max_seq);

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
          const hashTimeKey = `${computeSavedNoteContentHash(note.body)}::${note.created_at}`;
          const existing =
            bySyncId.get(note.client_sync_id) ??
            byHashAndTime.get(hashTimeKey) ??
            byHashAndTime.get(`${note.content_hash}::${note.created_at}`);

          if (existing) {
            if (
              existing.body.trim() !== note.body.trim() &&
              note.updated_at > existing.updated_at
            ) {
              this.db
                .prepare(
                  "UPDATE im_messages SET body = ?, updated_at = ? WHERE message_id = ?",
                )
                .run(note.body, note.updated_at, existing.message_id);
              appliedCount += 1;
              appliedEntityKeys.add(`saved_note::${note.client_sync_id}`);
            }
            continue;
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
            created_at: note.created_at,
            updated_at: note.updated_at,
          };
          bySyncId.set(note.client_sync_id, insertedStub);
          byHashAndTime.set(hashTimeKey, insertedStub);
          if (latestMsgAt === null || note.created_at > latestMsgAt) {
            latestMsgAt = note.created_at;
          }
          appliedCount += 1;
          appliedEntityKeys.add(`saved_note::${note.client_sync_id}`);
        }

        if (latestMsgAt !== null) {
          this.db
            .prepare(
              `UPDATE im_threads
               SET last_message_at = CASE WHEN last_message_at < ? THEN ? ELSE last_message_at END,
                   updated_at = CASE WHEN updated_at < ? THEN ? ELSE updated_at END
               WHERE thread_id = ?`,
            )
            .run(latestMsgAt, latestMsgAt, latestMsgAt, latestMsgAt, savedThreadId);
          this.db
            .prepare(
              `UPDATE im_members
               SET last_read_seq = CASE WHEN last_read_seq < ? THEN ? ELSE last_read_seq END
               WHERE thread_id = ? AND actor_id = ?`,
            )
            .run(maxSeq, maxSeq, savedThreadId, actorId);
        }
      }

      // 6. Read Cursors (monotonic MAX CRDT)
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
        if (!member || cursor.last_read_seq <= member.last_read_seq) {
          continue;
        }
        this.db
          .prepare(
            "UPDATE im_members SET last_read_seq = ? WHERE thread_id = ? AND actor_id = ?",
          )
          .run(cursor.last_read_seq, targetThreadId, actorId);
        appliedCount += 1;
        appliedEntityKeys.add(`read_cursor::${cursor.thread_id}`);
      }
    });

    return { appliedCount, appliedEntityKeys };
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

    const sanitizedBundle = sanitizeIncomingBundle(req.bundle);
    const bundleHash = sha256Hex(canonicalJson(sanitizedBundle));

    const existingIdem = this.db
      .prepare(
        `SELECT * FROM platform_sync_idempotency
         WHERE actor_id = ? AND idempotency_key = ?`,
      )
      .get(actorId, idempotencyKey) as unknown as SyncIdempotencyRow | undefined;

    if (existingIdem) {
      if (existingIdem.bundle_hash !== bundleHash) {
        throw new BotCampApiError(
          API_ERROR_CODES.IDEMPOTENCY_PARAMETER_CONFLICT,
          409,
          `Sync idempotency_key "${idempotencyKey}" was already used with a different bundle payload.`,
        );
      }
      const { actorMaxSeq } = this.refreshActorEntitySeqs(actorId);
      return Object.freeze({
        accepted: true,
        applied_count: 0,
        latest_seq: Math.max(actorMaxSeq, existingIdem.latest_seq),
      });
    }

    const { appliedCount } = this.applyBundleInternal(actorId, sanitizedBundle);
    const { actorMaxSeq } = this.refreshActorEntitySeqs(actorId);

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
        bundleHash,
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

    let remoteToken: string;
    let remoteHandle: string;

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
              input.display_name?.trim() || localActor.display_name || normalizedHandle,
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

    const safeUpstreamUrl = assertSafeSyncUpstreamUrl(upstream.upstream_url, {
      allowLoopback: this.allowLoopbackSync,
    });

    this.inFlightReplications.add(actorId);
    try {
      // 1. Pull remote delta pages from upstream
      let pullCursor = upstream.last_pulled_seq;
      let pulledItems = 0;
      const pulledEntityKeys = new Set<string>();

      for (let pageIdx = 0; pageIdx < MAX_PULL_PAGES; pageIdx += 1) {
        const pullUrl = `${safeUpstreamUrl}/v1/platform/sync/pull?since_seq=${String(pullCursor)}&limit=200`;
        const pullResp = await this.fetchUpstreamJson<SyncPullResponse>(pullUrl, {
          method: "GET",
          token: upstream.remote_token,
        });
        if (!pullResp.data) {
          throw new BotCampApiError(
            pullResp.status === 401
              ? API_ERROR_CODES.UNAUTHORIZED
              : API_ERROR_CODES.POLICY_VIOLATION,
            pullResp.status === 401 ? 401 : 502,
            `Upstream pull failed: ${scrubSyncError(pullResp.rawError ?? "unknown error", upstream.remote_token)}`,
          );
        }

        const sanitizedIncoming = sanitizeIncomingBundle(
          pullResp.data.bundle ?? emptyBundle(),
        );
        const applied = this.applyBundleInternal(actorId, sanitizedIncoming);
        pulledItems += applied.appliedCount;
        for (const k of applied.appliedEntityKeys) {
          pulledEntityKeys.add(k);
        }

        const nextSeq =
          typeof pullResp.data.latest_seq === "number" &&
          Number.isInteger(pullResp.data.latest_seq)
            ? Math.max(pullCursor, pullResp.data.latest_seq)
            : pullCursor;
        pullCursor = nextSeq;

        if (!pullResp.data.has_more) {
          break;
        }
      }

      // 2. Refresh local entity sequence tracking and collect outbound delta
      const { entities, seqMap, actorMaxSeq } = this.refreshActorEntitySeqs(actorId);
      const lastPushedSeq = upstream.last_pushed_seq;

      const shouldPush = (entityKey: string): boolean => {
        if (pulledEntityKeys.has(entityKey)) {
          return false;
        }
        const seq = seqMap.get(entityKey)?.sync_seq ?? 0;
        return seq > lastPushedSeq;
      };

      const outboundBundle: SyncDeltaBundle = Object.freeze({
        preferences: shouldPush("preferences::self")
          ? entities.preferences.item
          : null,
        saved_notes: Object.freeze(
          entities.savedNotes
            .filter((n) => shouldPush(`saved_note::${n.key}`))
            .map((n) => n.item),
        ),
        custom_bots: Object.freeze(
          entities.customBots
            .filter((b) => shouldPush(`custom_bot::${b.key}`))
            .map((b) => b.item),
        ),
        tasks: Object.freeze(
          entities.tasks
            .filter((t) => shouldPush(`task::${t.key}`))
            .map((t) => t.item),
        ),
        circles: Object.freeze(
          entities.circles
            .filter((c) => shouldPush(`circle::${c.key}`))
            .map((c) => c.item),
        ),
        read_cursors: Object.freeze(
          entities.readCursors
            .filter((r) => shouldPush(`read_cursor::${r.key}`))
            .map((r) => r.item),
        ),
      });

      // 3. Push outbound local delta to upstream when non-empty
      let pushedItems = 0;
      if (countBundleItems(outboundBundle) > 0) {
        const idempotencyKey = `sync_${this.serverInstanceId}_${sha256Hex(
          canonicalJson({
            actorId,
            lastPushedSeq,
            bundle: outboundBundle,
          }),
        ).slice(0, 24)}`;
        const pushReq: SyncPushRequest = {
          client_device_id: this.serverInstanceId,
          idempotency_key: idempotencyKey,
          bundle: outboundBundle,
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
        pushedItems =
          typeof pushResp.data.applied_count === "number" &&
          Number.isInteger(pushResp.data.applied_count) &&
          pushResp.data.applied_count >= 0
            ? pushResp.data.applied_count
            : 0;
      }

      const syncedAt = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE platform_sync_upstreams
           SET last_pulled_seq = ?, last_pushed_seq = ?,
               last_synced_at = ?, last_error = NULL, updated_at = ?
           WHERE actor_id = ?`,
        )
        .run(pullCursor, actorMaxSeq, syncedAt, syncedAt, actorId);

      return Object.freeze({
        status: this.getStatus(actorId),
        pulled_items: pulledItems,
        pushed_items: pushedItems,
        synced_at: syncedAt,
      });
    } catch (error) {
      const msg = scrubSyncError(
        error instanceof Error ? error.message : String(error),
        upstream.remote_token,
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
      throw error;
    } finally {
      this.inFlightReplications.delete(actorId);
    }
  }
}

export type { SQLInputValue };
