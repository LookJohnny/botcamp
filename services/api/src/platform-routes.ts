import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type SyncDeltaBundle,
} from "@botcamp/contracts";
import type { BotOrchestrator } from "./bot-orchestrator.js";
import type { CloudLlmDriver } from "./cloud-llm-driver.js";
import {
  formatSseFrame,
  type PlatformEventHub,
  type PlatformRealtimeEvent,
} from "./platform-events.js";
import {
  BC_LEDGER_ERROR_CODES,
  BOT_SCENARIO_TEMPLATES,
  BcLedgerError,
  CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
  CAMP_ZONE_LABELS,
  SHARE_REVOCATION_HONESTY_NOTICE,
  TELEMETRY_ENVIRONMENTS,
  TELEMETRY_EVENT_NAMES,
  VALID_SOCIAL_POST_CATEGORIES,
  assertConnectorActionAllowed,
  assertSafeProviderBaseUrl,
  buildMandatoryFourScenarioContributionModels,
  defaultActivityKindForZone,
  defaultZoneForActivityKind,
  evaluatePilotScaleUpGate,
  generateVillagerSpecFromPrompt,
  inferPreferredWorkZoneForBot,
  isValidBillingMode,
  isValidBotMemoryRuleKind,
  isValidCampZone,
  isValidCircleMineralTone,
  isValidContentModality,
  isValidFeedbackKind,
  isValidLedgerTaskState,
  isValidResourceDomain,
  parseArtifactAnnotations,
  resolveTruthfulConnectionState,
  type ActorGatekeeperPatchInput,
  type BcApprovalActionKind,
  type BcArtifactFileEntry,
  type BcBillingAccountStatus,
  type BcBillingMemberRole,
  type BcBillingMode,
  type BcDomainGrantResourceKind,
  type BcDomainGrantScope,
  type BcLedgerTaskState,
  type BcReconcileAction,
  type BcResourceDomain,
  type BcRunnerConnectivity,
  type BcSandboxWebhookInput,
  type BotEngineKind,
  type BotMemoryRuleKind,
  type BotRuntimeStatusView,
  type BotScheduleCadenceKind,
  type BotSchedulePrecheckMode,
  type BotScheduleStatus,
  type TaskToBotPromoteMode,
  type CampActivityKind,
  type CampActivityTracker,
  type CampVisitGreetMode,
  type CampVisitGreetResult,
  type CampZoneId,
  type CircleMineralTone,
  type CloudLlmProtocol,
  type CollabExecutionMode,
  type ConnectorGuardAction,
  type ContentModality,
  type ContentReportReasonCategory,
  type ControlledShareScope,
  type DistributionFeedbackKind,
  type FeedPaginationAction,
  type GovernanceActorKind,
  type HandoffBudgetCap,
  type HandoffPermissionProfile,
  type HandoffTriggerSource,
  type ModerationActionKind,
  type ModerationTargetKind,
  type ModeratorRole,
  type OarRuntimeFamily,
  type OnboardingActionKind,
  type OnlineState,
  type PlatformPermissionProfile,
  type PlatformSearchScope,
  type PlatformStorageBackendMetadata,
  type PlatformStore,
  type PlatformThreadBotMode,
  type PlatformThreadCollabMode,
  type PlatformThreadSummary,
  type PublicActorView,
  type RunnerBotJobView,
  type ScreeningSessionStatus,
  type ShareResourceKind,
  type SlashCommandSpec,
  type SocialFeedTab,
  type SocialPostCategory,
  type SocialPostScreeningInput,
  type TelemetryActorKind,
  type TelemetryEnvironment,
  type TelemetryEventName,
  type TelemetryOutcome,
  type TelemetrySource,
  type TelemetrySpaceDomain,
  type VillagerAvatarSpec,
  type WorkspaceTaskStatus,
} from "./platform-store.js";

export type RunnerControlDirective =
  | "pause"
  | "resume"
  | "emergency_stop"
  | "reprobe";

export interface PlatformRunnerStatusView {
  readonly runner_online: boolean;
  readonly device_id: string | null;
  readonly paused: boolean;
  readonly last_heartbeat_at: string | null;
  readonly active_workspace_roots: readonly string[];
  readonly active_jobs: readonly RunnerBotJobView[];
  readonly local_oar_runtimes: readonly ConnectionInspection[];
  readonly storage_backend: PlatformStorageBackendMetadata;
}

export interface PlatformRunnerControlResult {
  readonly ok: true;
  readonly action: RunnerControlDirective;
  readonly paused: boolean;
  readonly queued?: boolean;
  readonly stopped_job_count?: number;
  readonly stopped_cloud_count?: number;
  readonly runner_status: PlatformRunnerStatusView;
}

export interface CloudProviderTestResult {
  readonly ok: boolean;
  readonly state: "available" | "missing_api_key" | "invalid_config" | "error";
  readonly latency_ms: number;
  readonly model: string;
  readonly protocol: CloudLlmProtocol;
  readonly reply_preview?: string;
  readonly summary: string;
}

export interface BotSelfTestResult {
  readonly ok: boolean;
  readonly engine: BotEngineKind;
  readonly bot_handle: string;
  readonly state: string;
  readonly latency_ms: number;
  readonly model?: string | null;
  readonly protocol?: CloudLlmProtocol | null;
  readonly runtime_version?: string | null;
  readonly reply_preview?: string;
  readonly summary: string;
  readonly action_hint: string | null;
}

export interface PlatformRouteContext {
  readonly store: PlatformStore;
  readonly events: PlatformEventHub;
  readonly campActivityTracker?: CampActivityTracker;
  readonly orchestrator?: BotOrchestrator;
  readonly cloudLlmDriver?: CloudLlmDriver;
  readonly defaultDemoHandle: string | null;
  readonly allowDevImpersonation: boolean;
  readonly allowUnsignedSandboxWebhooks: boolean;
  readonly billingWebhookSecret?: string | null;
  readonly getLiveRuntimeInspections: (ownerActorId?: string) => {
    readonly runnerOnline: boolean;
    readonly inspections: readonly ConnectionInspection[];
  };
  readonly getRunnerStatus: (ownerActorId?: string) => PlatformRunnerStatusView;
  readonly controlRunner: (params: {
    readonly action: RunnerControlDirective;
    readonly reason?: string;
    readonly actorHandle: string;
    readonly actorId: string;
  }) => PlatformRunnerControlResult;
  readonly onBackupSuccess?: (timestampSec: number) => void;
}

export interface PlatformRouteRequest {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly body: unknown;
  readonly rawBody?: string;
  readonly isLoopbackRequest?: boolean;
}

export interface PlatformRouteResponse {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asOptionalVillagerPatch(
  value: unknown,
): Partial<VillagerAvatarSpec> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Partial<VillagerAvatarSpec>;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return Object.freeze(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

function decodeSegment(raw: string | undefined): string {
  try {
    return decodeURIComponent(raw ?? "");
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Malformed URI path parameter.",
    );
  }
}

function matchesIfNoneMatchHeader(
  ifNoneMatch: string | undefined,
  etag: string,
): boolean {
  const raw = ifNoneMatch?.trim() ?? "";
  if (raw.length === 0) {
    return false;
  }
  const normalizedTarget = etag.trim().replace(/^W\//i, "");
  const candidates = raw
    .split(",")
    .map((part) => part.trim().replace(/^W\//i, ""));
  return candidates.includes("*") || candidates.includes(normalizedTarget);
}

function buildConditionalJsonResponse(
  body: unknown,
  ifNoneMatch: string | undefined,
  viewerActorId?: string | null,
): PlatformRouteResponse {
  const principalScope =
    viewerActorId && viewerActorId.trim().length > 0
      ? viewerActorId.trim()
      : "anon";
  const serialized = JSON.stringify(body);
  const digest = createHash("sha256")
    .update(principalScope, "utf8")
    .update("\0", "utf8")
    .update(serialized, "utf8")
    .digest("hex");
  const etag = `"j-${digest.slice(0, 24)}"`;
  const headers = Object.freeze({
    etag,
    "cache-control": "private, max-age=0, must-revalidate",
    vary: "Authorization, Cookie",
  });
  if (matchesIfNoneMatchHeader(ifNoneMatch, etag)) {
    return {
      status: 304,
      headers,
      body: "",
    };
  }
  return {
    status: 200,
    headers,
    body,
  };
}

export const SESSION_COOKIE_NAME = "botcamp_session";
const SESSION_COOKIE_MAX_AGE_SECONDS = 2_592_000; // 30 days

export function extractSessionCookieToken(
  cookieHeader: string | undefined,
): string | null {
  if (!cookieHeader || cookieHeader.trim().length === 0) {
    return null;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    if (rawVal.length === 0) return null;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      return decoded.length > 0 ? decoded : null;
    } catch {
      return rawVal;
    }
  }
  return null;
}

export function buildSessionCookieHeader(
  token: string,
  reqHeaders?: Readonly<Record<string, string | undefined>>,
): string {
  const isHttps =
    reqHeaders?.["x-forwarded-proto"]?.split(",")[0]?.trim().toLowerCase() ===
    "https";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${String(SESSION_COOKIE_MAX_AGE_SECONDS)}${isHttps ? "; Secure" : ""}`;
}

export function buildClearSessionCookieHeader(
  reqHeaders?: Readonly<Record<string, string | undefined>>,
): string {
  const isHttps =
    reqHeaders?.["x-forwarded-proto"]?.split(",")[0]?.trim().toLowerCase() ===
    "https";
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps ? "; Secure" : ""}`;
}

/**
 * CSRF protection for cookie-authenticated requests:
 * - Safe methods (`GET`, `HEAD`) are always permitted to fall back to `botcamp_session`.
 * - Mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) permit cookie fallback ONLY when
 *   `Sec-Fetch-Site` is `same-origin` or `none` (when present) AND `Origin` (when present)
 *   matches the target `Host` (`x-forwarded-host` / `host`).
 */
export function isCookieAuthAllowedForRequest(
  method: string,
  headers: Readonly<Record<string, string | undefined>>,
): boolean {
  const upper = method.toUpperCase();
  if (upper === "GET" || upper === "HEAD") {
    return true;
  }

  const secFetchSite = headers["sec-fetch-site"]?.trim().toLowerCase();
  if (
    secFetchSite &&
    secFetchSite !== "same-origin" &&
    secFetchSite !== "none"
  ) {
    return false;
  }

  const requestHost = (
    headers["x-forwarded-host"]?.split(",")[0] ??
    headers["host"] ??
    ""
  )
    .trim()
    .toLowerCase();

  const origin = headers["origin"]?.trim();
  if (origin !== undefined && origin.length > 0) {
    if (origin.toLowerCase() === "null") {
      return false;
    }
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (requestHost.length > 0) {
        return originHost === requestHost;
      }
      return secFetchSite === "same-origin";
    } catch {
      return false;
    }
  }

  const referer = headers["referer"]?.trim();
  if (referer && requestHost.length > 0) {
    try {
      const refererHost = new URL(referer).host.toLowerCase();
      if (refererHost !== requestHost) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

const LOGIN_RATE_LIMIT_WINDOW_MS = 60_000;
const LOGIN_RATE_LIMIT_MAX_FAILURES = 15;
const failedLoginWindowsByStore = new WeakMap<
  PlatformStore,
  Map<string, number[]>
>();

function getFailedLoginStoreMap(store: PlatformStore): Map<string, number[]> {
  let map = failedLoginWindowsByStore.get(store);
  if (!map) {
    map = new Map<string, number[]>();
    failedLoginWindowsByStore.set(store, map);
  }
  return map;
}

function extractClientIpForRateLimit(
  headers: Readonly<Record<string, string | undefined>>,
): string {
  const xff = headers["x-forwarded-for"]?.split(",")[0]?.trim();
  if (xff) return xff;
  const realIp = headers["x-real-ip"]?.trim();
  if (realIp) return realIp;
  return "local";
}

function buildLoginRateLimitKeys(
  handle: string,
  headers: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const normHandle = handle.trim().replace(/^@+/, "").toLowerCase() || "_";
  const ip = extractClientIpForRateLimit(headers);
  return [`h:${normHandle}`, `ip_h:${ip}::${normHandle}`];
}

function assertLoginNotRateLimited(
  store: PlatformStore,
  handle: string,
  headers: Readonly<Record<string, string | undefined>>,
): void {
  const map = getFailedLoginStoreMap(store);
  const nowMs = Date.now();
  for (const key of buildLoginRateLimitKeys(handle, headers)) {
    const timestamps = map.get(key);
    if (!timestamps) continue;
    const recent = timestamps.filter(
      (ts) => nowMs - ts < LOGIN_RATE_LIMIT_WINDOW_MS,
    );
    if (recent.length === 0) {
      map.delete(key);
    } else {
      map.set(key, recent);
      if (recent.length >= LOGIN_RATE_LIMIT_MAX_FAILURES) {
        throw new BotCampApiError(
          API_ERROR_CODES.RATE_LIMITED,
          429,
          "Too many failed login attempts. Please wait 60 seconds and try again.",
          true,
        );
      }
    }
  }
}

function recordFailedLoginAttempt(
  store: PlatformStore,
  handle: string,
  headers: Readonly<Record<string, string | undefined>>,
): void {
  const map = getFailedLoginStoreMap(store);
  const nowMs = Date.now();
  if (map.size > 5_000) {
    for (const [k, list] of map.entries()) {
      const fresh = list.filter(
        (ts) => nowMs - ts < LOGIN_RATE_LIMIT_WINDOW_MS,
      );
      if (fresh.length === 0) {
        map.delete(k);
      } else {
        map.set(k, fresh);
      }
    }
  }
  for (const key of buildLoginRateLimitKeys(handle, headers)) {
    const recent = (map.get(key) ?? []).filter(
      (ts) => nowMs - ts < LOGIN_RATE_LIMIT_WINDOW_MS,
    );
    recent.push(nowMs);
    map.set(key, recent);
  }
}

function clearFailedLoginAttempts(
  store: PlatformStore,
  handle: string,
  headers: Readonly<Record<string, string | undefined>>,
): void {
  const map = getFailedLoginStoreMap(store);
  for (const key of buildLoginRateLimitKeys(handle, headers)) {
    map.delete(key);
  }
}

function parseOptionalPasswordStrict(
  payload: Record<string, unknown>,
): string | undefined {
  if (
    !Object.prototype.hasOwnProperty.call(payload, "password") ||
    payload["password"] === undefined
  ) {
    return undefined;
  }
  if (typeof payload["password"] !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "password": expected a string.',
    );
  }
  return payload["password"];
}

function parseCollabExecutionModeStrict(
  payload: Record<string, unknown>,
): CollabExecutionMode | undefined {
  if (
    !Object.prototype.hasOwnProperty.call(payload, "collab_execution_mode") ||
    payload["collab_execution_mode"] === undefined ||
    payload["collab_execution_mode"] === null
  ) {
    return undefined;
  }
  if (typeof payload["collab_execution_mode"] !== "string") {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Invalid "collab_execution_mode": expected "single", "split_roles", "lead_reviewer", or "compare_two".',
    );
  }
  const trimmed = payload["collab_execution_mode"].trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (
    trimmed === "single" ||
    trimmed === "split_roles" ||
    trimmed === "compare_two"
  ) {
    return trimmed;
  }
  if (trimmed === "lead_reviewer") {
    return "split_roles";
  }
  throw new BotCampApiError(
    API_ERROR_CODES.VALIDATION_FAILED,
    400,
    `Invalid "collab_execution_mode": "${trimmed}". Expected "single", "split_roles", "lead_reviewer", or "compare_two".`,
  );
}

function deriveRequestApiBaseUrl(
  headers: Readonly<Record<string, string | undefined>>,
): string | null {
  const host = (
    headers["x-forwarded-host"]?.split(",")[0] ??
    headers["host"] ??
    ""
  ).trim();
  if (host.length > 0 && !/[\s\r\n"'`\\]/.test(host)) {
    const xfProto = headers["x-forwarded-proto"]
      ?.split(",")[0]
      ?.trim()
      .toLowerCase();
    let proto = xfProto === "https" || xfProto === "http" ? xfProto : "";
    if (!proto) {
      const origin = headers["origin"]?.trim();
      if (origin) {
        try {
          const parsed = new URL(origin);
          if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            proto = parsed.protocol.slice(0, -1);
          }
        } catch {
          // Ignore malformed Origin header
        }
      }
    }
    return `${proto || "http"}://${host}`;
  }
  const origin = headers["origin"]?.trim();
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed Origin header
    }
  }
  return null;
}

export function resolvePlatformActor(params: {
  readonly ctx: PlatformRouteContext;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly searchParams?: URLSearchParams;
  readonly method?: string;
}): PublicActorView {
  const queryToken = params.searchParams?.get("token")?.trim() || null;
  const effectiveToken = params.bearerToken ?? queryToken;

  if (effectiveToken !== null) {
    const actor = params.ctx.store.resolveActorBySessionToken(effectiveToken);
    if (!actor) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or expired platform session token.",
      );
    }
    return actor;
  }

  const cookieToken = extractSessionCookieToken(params.headers["cookie"]);
  if (cookieToken !== null) {
    if (!isCookieAuthAllowedForRequest(params.method ?? "GET", params.headers)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Cross-site cookie request blocked by CSRF origin check.",
      );
    }
    const cookieActor = params.ctx.store.resolveActorBySessionToken(cookieToken);
    if (cookieActor) {
      return cookieActor;
    }
    if (!params.ctx.allowDevImpersonation) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or expired platform session cookie.",
      );
    }
  }

  // Fail-closed in production / disableDemoSeed mode: strictly reject x-actor-handle, ?handle=, and demo fallback!
  if (!params.ctx.allowDevImpersonation) {
    throw new BotCampApiError(
      API_ERROR_CODES.UNAUTHORIZED,
      401,
      "Authentication required: present a valid Bearer session token.",
    );
  }

  const headerHandle = params.headers["x-actor-handle"]?.trim() || null;
  const queryHandle = params.searchParams?.get("handle")?.trim() || null;
  const effectiveHandle = headerHandle ?? queryHandle;

  if (effectiveHandle !== null) {
    const actor = params.ctx.store.resolveActorByHandle(effectiveHandle);
    if (!actor) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Unknown actor handle "${effectiveHandle}".`,
      );
    }
    return actor;
  }

  if (params.ctx.defaultDemoHandle) {
    const fallback = params.ctx.store.resolveActorByHandle(
      params.ctx.defaultDemoHandle,
    );
    if (fallback) {
      return fallback;
    }
  }

  throw new BotCampApiError(
    API_ERROR_CODES.UNAUTHORIZED,
    401,
    "Missing platform authentication (Authorization: Bearer <session_token> or x-actor-handle).",
  );
}

function buildBotRuntimeStatusResolver(
  ctx: PlatformRouteContext,
  ownerActorId?: string,
): (actor: PublicActorView) => BotRuntimeStatusView | null {
  return (actor) => {
    if (actor.kind !== "bot") {
      return null;
    }
    const engine = actor.bot_engine ?? "builtin";
    if (engine === "cloud_api") {
      return Object.freeze({
        engine,
        oar_runtime_family: null,
        connector_id: actor.connector_id,
        state: "cloud_ready",
        summary: "云端兼容 API 驱动通道（支持配置 OpenAI / DeepSeek / Claude）",
      });
    }

    const { runnerOnline, inspections } =
      ctx.getLiveRuntimeInspections(ownerActorId);
    const matched = actor.connector_id
      ? inspections.find((item) => item.connector_id === actor.connector_id)
      : undefined;

    if (runnerOnline && matched) {
      return Object.freeze({
        engine,
        oar_runtime_family: actor.oar_runtime_family,
        connector_id: actor.connector_id,
        state: matched.state,
        summary:
          matched.state === "available"
            ? `本机 Runner 在线，${matched.connector_id} (${matched.runtime_version}) 已完成原生登录并就绪`
            : `本机 Runner 在线，运行时状态：${matched.state}`,
      });
    }

    return Object.freeze({
      engine,
      oar_runtime_family: actor.oar_runtime_family,
      connector_id: actor.connector_id,
      state: runnerOnline ? "disconnected" : "device_offline",
      summary: runnerOnline
        ? `本机 Runner 在线，未检测到 ${actor.connector_id ?? "对应 OAR 运行时"}`
        : "等待本机 Runner 心跳连接（启动 pnpm start:runner 后自动上线）",
    });
  };
}

function scrubProviderTestError(raw: string, apiKey: string): string {
  let cleaned = raw;
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    cleaned = cleaned.split(trimmedKey).join("[REDACTED_API_KEY]");
  }
  cleaned = cleaned.replace(/\bsk-[A-Za-z0-9._-]{3,}/gi, "[REDACTED_API_KEY]");
  return redactSensitiveDiagnostics(cleaned).slice(0, 400);
}

function loginCommandHintForRuntime(family: OarRuntimeFamily | null): string {
  if (family === "claude") return "claude auth login";
  if (family === "codex") return "codex login";
  return "agy login";
}

async function runCloudProviderConnectivityProbe(params: {
  readonly driver: CloudLlmDriver | undefined;
  readonly protocol: CloudLlmProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKey: string | null;
}): Promise<CloudProviderTestResult> {
  const apiKey = params.apiKey?.trim() ?? "";
  const model = params.defaultModel.trim() || "default";
  if (apiKey.length === 0) {
    return Object.freeze({
      ok: false,
      state: "missing_api_key",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: "尚未配置 API Key，请先填写密钥后再测试。",
    });
  }

  let safeBaseUrl: string;
  try {
    safeBaseUrl = assertSafeProviderBaseUrl(params.baseUrl);
  } catch (err) {
    return Object.freeze({
      ok: false,
      state: "invalid_config",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: scrubProviderTestError(
        err instanceof Error ? err.message : "Base URL 配置无效",
        apiKey,
      ),
    });
  }

  if (!params.driver) {
    return Object.freeze({
      ok: false,
      state: "error",
      latency_ms: 0,
      model,
      protocol: params.protocol,
      summary: "当前网关未初始化云端模型驱动。",
    });
  }

  const startedAt = Date.now();
  try {
    const result = await params.driver.streamCompletion({
      protocol: params.protocol,
      baseUrl: safeBaseUrl,
      apiKey,
      model,
      systemPrompt: "You are a connectivity probe. Reply concisely with OK.",
      messages: [{ role: "user", content: "Ping. Reply with OK." }],
      timeoutMs: 10_000,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const preview = scrubProviderTestError(
      result.fullText.trim() || "OK",
      apiKey,
    ).slice(0, 120);
    return Object.freeze({
      ok: true,
      state: "available",
      latency_ms: latencyMs,
      model: result.model || model,
      protocol: params.protocol,
      reply_preview: preview,
      summary: `连接正常（${String(latencyMs)} ms · 模型 ${result.model || model}）`,
    });
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const rawMsg = err instanceof Error ? err.message : String(err);
    return Object.freeze({
      ok: false,
      state: "error",
      latency_ms: latencyMs,
      model,
      protocol: params.protocol,
      summary: scrubProviderTestError(rawMsg, apiKey),
    });
  }
}

export async function handlePlatformRoute(
  req: PlatformRouteRequest,
  ctx: PlatformRouteContext,
): Promise<PlatformRouteResponse | null> {
  const { method, pathname, searchParams, headers, bearerToken } = req;

  if (method === "GET" && (pathname === "/healthz" || pathname === "/readyz")) {
    const dbOk = ctx.store.pingDatabase();
    return {
      status: dbOk ? 200 : 503,
      body: Object.freeze({
        status: dbOk ? "ok" : "unavailable",
        ok: dbOk,
        ready: dbOk,
        db_ok: dbOk,
        deployment_mode: ctx.store.deploymentMode,
        server_instance_id: ctx.store.cloudSync.getServerInstanceId(),
      }),
    };
  }

  if (!pathname.startsWith("/v1/platform/")) {
    return null;
  }

  // ─── Public Auth & Account Discovery Endpoints ───────────────────────────

  if (method === "GET" && pathname === "/v1/platform/auth/accounts") {
    if (!ctx.allowDevImpersonation) {
      const queryToken = searchParams.get("token")?.trim() || null;
      const cookieToken = isCookieAuthAllowedForRequest(method, headers)
        ? extractSessionCookieToken(headers["cookie"])
        : null;
      const effectiveToken = bearerToken ?? queryToken ?? cookieToken;
      if (
        effectiveToken === null ||
        !ctx.store.resolveActorBySessionToken(effectiveToken)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Unauthenticated account enumeration is disabled.",
        );
      }
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Account directory enumeration is disabled in production mode.",
      );
    }
    return {
      status: 200,
      body: ctx.store.listSwitchableAccounts(),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/register") {
    const payload = asObject(req.body);
    const handle = asOptionalString(payload["handle"]) ?? "";
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const password = parseOptionalPasswordStrict(payload);
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

    const result = await ctx.store.registerHumanAccountAsync({
      handle,
      display_name: displayName,
      ...(password !== undefined ? { password } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { role_title: roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatar_hue: avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatar_emoji: avatarEmoji } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: result.actor.handle,
      targetActorIds: null,
      payload: Object.freeze({
        kind: "registered",
        actor: result.actor,
      }),
    });

    return {
      status: 201,
      headers: Object.freeze({
        "set-cookie": buildSessionCookieHeader(result.session_token, headers),
      }),
      body: result,
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/login") {
    const payload = asObject(req.body);
    const handle = asOptionalString(payload["handle"]) ?? "";
    const password = parseOptionalPasswordStrict(payload);
    assertLoginNotRateLimited(ctx.store, handle, headers);
    try {
      const result = await ctx.store.loginHumanAccountAsync({
        handle,
        ...(password !== undefined ? { password } : {}),
      });
      clearFailedLoginAttempts(ctx.store, handle, headers);
      return {
        status: 200,
        headers: Object.freeze({
          "set-cookie": buildSessionCookieHeader(result.session_token, headers),
        }),
        body: result,
      };
    } catch (err) {
      if (err instanceof BotCampApiError && err.httpStatus === 401) {
        recordFailedLoginAttempt(ctx.store, handle, headers);
      }
      throw err;
    }
  }

  if (method === "POST" && pathname === "/v1/platform/auth/logout") {
    const queryToken = searchParams.get("token")?.trim() || null;
    const cookieToken = isCookieAuthAllowedForRequest(method, headers)
      ? extractSessionCookieToken(headers["cookie"])
      : null;
    const tokenToRevoke = bearerToken ?? queryToken ?? cookieToken;
    const revoked =
      tokenToRevoke !== null
        ? ctx.store.revokeSessionToken(tokenToRevoke)
        : false;
    return {
      status: 200,
      headers: Object.freeze({
        "set-cookie": buildClearSessionCookieHeader(headers),
      }),
      body: Object.freeze({ ok: true, revoked }),
    };
  }

  // Public / optionally authenticated share resolution (`GET /v1/platform/shares/:token`)
  // Placed before mandatory auth so `public_read` links work anonymously while still
  // enforcing `invited_viewer` / `space_members` / `410 SHARE_REVOKED` / `410 CONTENT_REMOVED`.
  const shareResolveMatch = /^\/v1\/platform\/shares\/([^/]+)$/.exec(pathname);
  if (method === "GET" && shareResolveMatch) {
    const shareToken = decodeSegment(shareResolveMatch[1]);
    let viewer: PublicActorView | null = null;
    const queryToken = searchParams.get("token")?.trim() || null;
    const cookieToken = isCookieAuthAllowedForRequest(method, headers)
      ? extractSessionCookieToken(headers["cookie"])
      : null;
    const effectiveToken = bearerToken ?? queryToken ?? cookieToken;
    const explicitHandle =
      headers["x-actor-handle"]?.trim() ||
      searchParams.get("handle")?.trim() ||
      null;
    if (effectiveToken !== null || explicitHandle !== null) {
      viewer = resolvePlatformActor({
        ctx,
        headers,
        bearerToken,
        searchParams,
        method,
      });
    }
    const viewerSpaceIds = viewer
      ? ctx.store.listThreadsForActor(viewer.actor_id).map((t) => t.thread_id)
      : undefined;
    const resolved = ctx.store.governance.resolveControlledShare({
      share_token: shareToken,
      viewer_actor_id: viewer?.actor_id ?? null,
      ...(viewerSpaceIds !== undefined ? { viewer_space_ids: viewerSpaceIds } : {}),
    });
    return { status: 200, body: resolved };
  }

  // Public / optionally authenticated reusable template preview (`GET /v1/platform/templates/:templateId`)
  const templatePreviewMatch = /^\/v1\/platform\/templates\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && templatePreviewMatch) {
    const templateId = decodeSegment(templatePreviewMatch[1]);
    return {
      status: 200,
      body: ctx.store.previewReusableTemplate(templateId),
    };
  }

  // Non-streaming snapshot fallback if `/v1/platform/events` is invoked via dispatch()
  // Handled before standard resolvePlatformActor so single-use `?ticket=st_*` works identically to live SSE.
  if (method === "GET" && pathname === "/v1/platform/events") {
    const sseTicket = searchParams.get("ticket")?.trim() || null;
    const sseActor =
      sseTicket !== null
        ? (() => {
            const consumed = ctx.store.consumeSseTicket(sseTicket);
            if (!consumed) {
              throw new BotCampApiError(
                API_ERROR_CODES.UNAUTHORIZED,
                401,
                "Invalid, expired, or already used SSE ticket.",
              );
            }
            return consumed;
          })()
        : resolvePlatformActor({
            ctx,
            headers,
            bearerToken,
            searchParams,
            method,
          });

    const rawSince =
      headers["last-event-id"] ?? searchParams.get("since_seq") ?? undefined;
    const sinceSeq =
      rawSince && /^\d+$/.test(rawSince.trim())
        ? Number.parseInt(rawSince.trim(), 10)
        : undefined;
    const lastEpoch = searchParams.get("last_epoch")?.trim() || null;
    const negotiation = ctx.events.computeSseNegotiation({
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      lastEpoch,
    });
    const missedEvents =
      negotiation.requestedSinceSeq !== null && !negotiation.resetRequired
        ? ctx.events.getEventsSince(
            negotiation.requestedSinceSeq,
            sseActor.actor_id,
          )
        : [];
    const welcome: PlatformRealtimeEvent = Object.freeze({
      id: "conn_snapshot",
      seq: negotiation.latestSeq,
      type: "connected",
      timestamp: new Date().toISOString(),
      actor_handle: sseActor.handle,
      payload: Object.freeze({
        handle: sseActor.handle,
        seq: negotiation.latestSeq,
        latest_seq: negotiation.latestSeq,
        server_epoch: ctx.events.getServerEpoch(),
        history_floor: negotiation.historyFloor,
        reset_required: negotiation.resetRequired,
      }),
    });
    const frames = [
      formatSseFrame(welcome, { omitId: missedEvents.length > 0 }),
    ];
    for (const evt of missedEvents) {
      frames.push(formatSseFrame(evt));
    }
    return {
      status: 200,
      contentType: "text/event-stream; charset=utf-8",
      headers: Object.freeze({
        "cache-control": "no-cache, no-transform",
      }),
      body: frames.join(""),
    };
  }

  // ─── All remaining /v1/platform/* routes require an authenticated actor ──

  const me = resolvePlatformActor({
    ctx,
    headers,
    bearerToken,
    searchParams,
    method,
  });

  if (method === "POST" && pathname === "/v1/platform/auth/sse-ticket") {
    return {
      status: 200,
      body: ctx.store.issueSseTicket(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/password") {
    const payload = asObject(req.body);
    let currentPassword: string | undefined;
    if (
      Object.prototype.hasOwnProperty.call(payload, "current_password") &&
      payload["current_password"] !== undefined &&
      payload["current_password"] !== null
    ) {
      if (typeof payload["current_password"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "current_password": expected a string.',
        );
      }
      currentPassword = payload["current_password"];
    }
    if (typeof payload["new_password"] !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "new_password": expected a string.',
      );
    }
    const newPassword = payload["new_password"];
    const queryToken = searchParams.get("token")?.trim() || null;
    const cookieToken = isCookieAuthAllowedForRequest(method, headers)
      ? extractSessionCookieToken(headers["cookie"])
      : null;
    const currentSessionToken = bearerToken ?? queryToken ?? cookieToken;

    const result = await ctx.store.changePasswordAsync({
      actorId: me.actor_id,
      ...(currentPassword !== undefined ? { currentPassword } : {}),
      newPassword,
      currentSessionToken,
    });
    return { status: 200, body: result };
  }

  if (method === "POST" && pathname === "/v1/platform/auth/logout-all") {
    const result = ctx.store.revokeAllSessionsForActor(me.actor_id);
    return {
      status: 200,
      headers: Object.freeze({
        "set-cookie": buildClearSessionCookieHeader(headers),
      }),
      body: result,
    };
  }

  // ─── Self Profile ────────────────────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/auth/me") {
    return {
      status: 200,
      body: Object.freeze({ actor: ctx.store.getMe(me.actor_id) }),
    };
  }

  if (
    method === "PATCH" &&
    (pathname === "/v1/platform/auth/me" ||
      pathname === "/v1/platform/profiles/me")
  ) {
    const payload = asObject(req.body);
    const displayName = asOptionalString(payload["display_name"]);
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);
    const rawOnline = asOptionalString(payload["online_state"]);
    const onlineState: OnlineState | undefined =
      rawOnline === "online" ||
      rawOnline === "offline" ||
      rawOnline === "busy"
        ? rawOnline
        : undefined;

    let gatekeeper: ActorGatekeeperPatchInput | null | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "gatekeeper")) {
      const rawGk = payload["gatekeeper"];
      if (rawGk === null) {
        gatekeeper = null;
      } else if (typeof rawGk === "object" && !Array.isArray(rawGk)) {
        const gkObj = rawGk as Record<string, unknown>;
        const enabled = asOptionalBoolean(gkObj["enabled"]);
        const welcomeTip = asOptionalString(gkObj["welcome_tip"]);
        const rules = asOptionalString(gkObj["rules"]);
        const botHandle =
          gkObj["bot_handle"] === null
            ? null
            : asOptionalString(gkObj["bot_handle"]);
        gatekeeper = {
          ...(enabled !== undefined ? { enabled } : {}),
          ...(botHandle !== undefined ? { bot_handle: botHandle } : {}),
          ...(welcomeTip !== undefined ? { welcome_tip: welcomeTip } : {}),
          ...(rules !== undefined ? { rules } : {}),
        };
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "gatekeeper" configuration: expected an object or null.',
        );
      }
    }

    const updated = ctx.store.updateMyProfile(me.actor_id, {
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { role_title: roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatar_hue: avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatar_emoji: avatarEmoji } : {}),
      ...(onlineState !== undefined ? { online_state: onlineState } : {}),
      ...(gatekeeper !== undefined ? { gatekeeper } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: updated.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "updated", actor: updated }),
    });

    if (updated.gatekeeper?.enabled && updated.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: updated.handle,
        targetActorIds: Object.freeze([updated.actor_id]),
        payload: Object.freeze({
          action: "gatekeeper_enabled",
          state: ctx.store.getOnboardingState(updated.actor_id),
        }),
      });
    }

    return { status: 200, body: Object.freeze({ actor: updated }) };
  }

  // ─── Profiles & Social Graph ─────────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/profiles") {
    const rawKind = searchParams.get("kind");
    const kind: "all" | "human" | "bot" =
      rawKind === "human" || rawKind === "bot" ? rawKind : "all";
    const q = searchParams.get("q") ?? undefined;
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;
    const items = ctx.store.listProfiles({
      viewerActorId: me.actor_id,
      kind,
      ...(q !== undefined ? { q } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return buildConditionalJsonResponse(
      Object.freeze({ items }),
      headers["if-none-match"],
      me.actor_id,
    );
  }

  const followMatch =
    /^\/v1\/platform\/profiles\/([^/]+)\/(follow|unfollow)$/.exec(pathname);
  if (method === "POST" && followMatch) {
    const targetHandle = decodeSegment(followMatch[1]);
    const action = followMatch[2] as "follow" | "unfollow";
    const result =
      action === "follow"
        ? ctx.store.followProfile(me.actor_id, targetHandle)
        : ctx.store.unfollowProfile(me.actor_id, targetHandle);

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: me.handle,
      targetActorIds: null,
      payload: Object.freeze({
        kind: action,
        follower_handle: me.handle,
        target_handle: result.handle,
        followers_count: result.followers_count,
      }),
    });

    return { status: 200, body: result };
  }

  const profileInquireMatch = /^\/v1\/platform\/profiles\/([^/]+)\/inquire$/.exec(
    pathname,
  );
  if (method === "POST" && profileInquireMatch) {
    const targetHandle = decodeSegment(profileInquireMatch[1]);
    const payload = asObject(req.body);
    const initialMessage = asOptionalString(payload["initial_message"]);

    const res = ctx.store.inquireUserProfile({
      targetHandle,
      applicantActorId: me.actor_id,
      ...(initialMessage !== undefined ? { initialMessage } : {}),
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
        });
        const asstBot = res.session.assistant_bot;
        ctx.campActivityTracker?.setBotActivity({
          botActorId: asstBot.actor_id,
          botHandle: asstBot.handle,
          zone: "tea_patio",
          activityKind: "screening",
          bubbleText: `正在初筛接待驿站热情接待 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
          activeThreadId: res.thread.thread_id,
          ttlMs: 30_000,
          reason: "screening_created",
        });
      }
    }

    if (res.initialMessageRecord) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: res.created ? 201 : 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        created: res.created,
      }),
    };
  }

  const profileDetailMatch = /^\/v1\/platform\/profiles\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && profileDetailMatch) {
    const rawHandle = decodeSegment(profileDetailMatch[1]);
    const handle = rawHandle.toLowerCase() === "me" ? me.handle : rawHandle;
    const detail = ctx.store.getProfileDetail({
      handle,
      viewerActorId: me.actor_id,
      botRuntimeStatusResolver: buildBotRuntimeStatusResolver(ctx, me.actor_id),
    });
    return { status: 200, body: detail };
  }

  // ─── Telegram-Grade IM Threads & Messages ────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/im/threads") {
    const threads = ctx.store.listThreadsForActor(me.actor_id).map((thread) =>
      Object.freeze({
        ...thread,
        active_typers: ctx.events.getActiveTypers(thread.thread_id),
      }),
    );
    return {
      status: 200,
      body: Object.freeze({ items: Object.freeze(threads) }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/im/threads") {
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["thread_kind"]) ?? asOptionalString(payload["kind"]);
    const targetHandle = asOptionalString(payload["target_handle"]);

    if (rawKind === "direct" || (!rawKind && targetHandle !== undefined)) {
      if (!targetHandle || targetHandle.trim().length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Creating a direct chat requires a non-empty "target_handle".',
        );
      }
      const res = ctx.store.createOrGetDirectThread(me.actor_id, targetHandle);
      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: "created",
          }),
        });
      }
      return {
        status: res.created ? 201 : 200,
        body: Object.freeze({ thread: res.thread, created: res.created }),
      };
    }

    if (rawKind === "channel") {
      const title = asOptionalString(payload["title"]) ?? "";
      const handle = asOptionalString(payload["handle"]);
      const description = asOptionalString(payload["description"]);
      const isPublic = asOptionalBoolean(payload["is_public"]);
      const avatarHue = asOptionalNumber(payload["avatar_hue"]);
      const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

      const res = ctx.store.createChannelThread({
        creatorActorId: me.actor_id,
        title,
        ...(handle !== undefined ? { handle } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(isPublic !== undefined ? { isPublic } : {}),
        ...(avatarHue !== undefined ? { avatarHue } : {}),
        ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.thread.is_public ? null : res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: "channel",
          reason: "created",
        }),
      });
      return {
        status: 201,
        body: Object.freeze({ thread: res.thread, created: true }),
      };
    }

    // Default / "group"
    const title = asOptionalString(payload["title"]) ?? "";
    const description = asOptionalString(payload["description"]);
    const memberHandles = asStringArray(payload["member_handles"]);
    const workspaceLabel = asOptionalString(payload["workspace_label"]);
    const rawSourceProjectDir = payload["source_project_dir"];
    if (
      rawSourceProjectDir !== undefined &&
      rawSourceProjectDir !== null &&
      typeof rawSourceProjectDir !== "string"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "source_project_dir": must be a string or null.',
      );
    }
    const sourceProjectDir =
      rawSourceProjectDir === undefined ? undefined : rawSourceProjectDir;
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);

    const res = ctx.store.createGroupThread({
      creatorActorId: me.actor_id,
      title,
      ...(description !== undefined ? { description } : {}),
      ...(memberHandles !== undefined ? { memberHandles } : {}),
      ...(workspaceLabel !== undefined ? { workspaceLabel } : {}),
      ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
    });

    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        thread_kind: "group",
        title: res.thread.title,
        reason: "created",
      }),
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        message: res.systemMessage,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread: res.thread,
        created: true,
        system_message: res.systemMessage,
      }),
    };
  }

  const threadPrefsMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)(?:\/settings)?$/.exec(pathname);
  if (method === "PATCH" && threadPrefsMatch) {
    const threadId = decodeSegment(threadPrefsMatch[1]);
    const payload = asObject(req.body);
    const pinned = asOptionalBoolean(payload["pinned"]);
    const muted = asOptionalBoolean(payload["muted"]);
    const rawBotMode = payload["bot_mode"];
    let botMode: PlatformThreadBotMode | undefined;
    if (rawBotMode !== undefined) {
      if (rawBotMode !== "smart" && rawBotMode !== "mention_only") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_mode": must be "smart" or "mention_only".',
        );
      }
      botMode = rawBotMode;
    }

    const hasSourceProjectDir = Object.prototype.hasOwnProperty.call(
      payload,
      "source_project_dir",
    );
    let sourceProjectDir: string | null | undefined;
    if (hasSourceProjectDir) {
      const rawDir = payload["source_project_dir"];
      if (rawDir !== null && typeof rawDir !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "source_project_dir": must be an absolute path string or null.',
        );
      }
      sourceProjectDir = rawDir;
    }

    const rawCollabMode = payload["collab_mode"];
    let collabMode: PlatformThreadCollabMode | undefined;
    if (rawCollabMode !== undefined) {
      if (rawCollabMode !== "off" && rawCollabMode !== "auto_review") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "collab_mode": must be "off" or "auto_review".',
        );
      }
      collabMode = rawCollabMode;
    }

    const hasReviewerBotHandle = Object.prototype.hasOwnProperty.call(
      payload,
      "reviewer_bot_handle",
    );
    let reviewerBotHandle: string | null | undefined;
    if (hasReviewerBotHandle) {
      const rawRev = payload["reviewer_bot_handle"];
      if (rawRev !== null && typeof rawRev !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "reviewer_bot_handle": must be a Bot handle string or null.',
        );
      }
      reviewerBotHandle = rawRev;
    }

    let updated: PlatformThreadSummary | null = null;
    if (pinned !== undefined || muted !== undefined) {
      updated = ctx.store.updateThreadPreferences({
        threadId,
        actorId: me.actor_id,
        ...(pinned !== undefined ? { pinned } : {}),
        ...(muted !== undefined ? { muted } : {}),
      });
    }

    if (
      botMode !== undefined ||
      hasSourceProjectDir ||
      collabMode !== undefined ||
      hasReviewerBotHandle
    ) {
      const settingsRes = ctx.store.updateThreadSettings(
        threadId,
        me.actor_id,
        {
          ...(botMode !== undefined ? { bot_mode: botMode } : {}),
          ...(collabMode !== undefined ? { collab_mode: collabMode } : {}),
          ...(hasReviewerBotHandle
            ? {
                reviewer_bot_handle: reviewerBotHandle ?? null,
                hasReviewerBotHandle: true,
              }
            : {}),
          ...(hasSourceProjectDir
            ? {
                source_project_dir: sourceProjectDir ?? null,
                hasSourceProjectDir: true,
              }
            : {}),
        },
      );
      updated = settingsRes.thread;
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: settingsRes.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          ...(botMode !== undefined ? { bot_mode: botMode } : {}),
          ...(collabMode !== undefined ? { collab_mode: collabMode } : {}),
          ...(hasReviewerBotHandle
            ? { reviewer_bot_handle: settingsRes.thread.reviewer_bot_handle }
            : {}),
          ...(hasSourceProjectDir
            ? { source_project_dir: settingsRes.thread.source_project_dir }
            : {}),
          reason: hasSourceProjectDir
            ? "source_project_dir_updated"
            : collabMode !== undefined || hasReviewerBotHandle
              ? "collab_mode_updated"
              : "bot_mode_updated",
        }),
      });
    }

    if (updated === null) {
      updated = ctx.store.updateThreadPreferences({
        threadId,
        actorId: me.actor_id,
      });
    }

    return { status: 200, body: Object.freeze({ thread: updated }) };
  }

  const threadMembersMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/members$/.exec(pathname);
  if (method === "POST" && threadMembersMatch) {
    const threadId = decodeSegment(threadMembersMatch[1]);
    const payload = asObject(req.body);
    const singleHandle = asOptionalString(payload["handle"]);
    const listHandles =
      asStringArray(payload["handles"]) ??
      asStringArray(payload["member_handles"]);
    const handles: string[] = [];
    if (singleHandle && singleHandle.trim().length > 0) {
      handles.push(singleHandle.trim());
    }
    if (listHandles) {
      for (const h of listHandles) {
        if (!handles.includes(h)) {
          handles.push(h);
        }
      }
    }

    const res = ctx.store.addMembersToThread({
      threadId,
      actorId: me.actor_id,
      handles,
    });

    if (res.systemMessage) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          message: res.systemMessage,
        }),
      });
    }
    if (res.addedHandles.length > 0) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: threadId,
          reason: "members_added",
          added_handles: res.addedHandles,
        }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        thread: res.thread,
        added_handles: res.addedHandles,
        system_message: res.systemMessage,
      }),
    };
  }

  const threadMemberRemoveMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/members\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && threadMemberRemoveMatch) {
    const threadId = decodeSegment(threadMemberRemoveMatch[1]);
    const targetRef = decodeSegment(threadMemberRemoveMatch[2]);
    const payload = asObject(req.body);
    const reason = asOptionalString(payload["reason"]);

    const res = ctx.store.removeMemberFromThread({
      threadId,
      actorId: me.actor_id,
      targetHandleOrActorId: targetRef,
      ...(reason !== undefined ? { reason } : {}),
    });

    // Notify ONLY remaining authorized members — the revoked actor receives ZERO future SSE frames for this thread!
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: threadId,
        reason: "member_revoked",
        removed_handle: res.removed_actor.handle,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        thread: res.thread,
        removed_actor: res.removed_actor,
        revoked_grants_count: res.revoked_grants_count,
      }),
    };
  }

  const threadSubscribeMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/(?:subscribe|join)$/.exec(pathname);
  if (method === "POST" && threadSubscribeMatch) {
    const threadId = decodeSegment(threadSubscribeMatch[1]);
    const res = ctx.store.addMembersToThread({
      threadId,
      actorId: me.actor_id,
      handles: [me.handle],
      selfSubscribeOnly: true,
    });
    return {
      status: 200,
      body: Object.freeze({ thread: res.thread, subscribed: true }),
    };
  }

  const threadMessagesMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/messages$/.exec(pathname);
  if (threadMessagesMatch) {
    const threadId = decodeSegment(threadMessagesMatch[1]);

    if (method === "GET") {
      const rawLimit = searchParams.get("limit");
      const rawAfter = searchParams.get("after_seq");
      const rawBefore = searchParams.get("before_seq");
      const limit =
        rawLimit && /^\d+$/.test(rawLimit)
          ? Number.parseInt(rawLimit, 10)
          : undefined;
      const afterSeq =
        rawAfter && /^\d+$/.test(rawAfter)
          ? Number.parseInt(rawAfter, 10)
          : undefined;
      const beforeSeq =
        rawBefore && /^\d+$/.test(rawBefore)
          ? Number.parseInt(rawBefore, 10)
          : undefined;

      const data = ctx.store.listThreadMessages({
        threadId,
        viewerActorId: me.actor_id,
        ...(limit !== undefined ? { limit } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      });
      return {
        status: 200,
        body: Object.freeze({
          ...data,
          active_typers: ctx.events.getActiveTypers(threadId),
        }),
      };
    }

    if (method === "POST") {
      const payload = asObject(req.body);
      const body = asOptionalString(payload["body"]) ?? "";
      const replyToMessageId =
        asOptionalString(payload["reply_to_message_id"]) ?? null;
      const forwardedPostId =
        asOptionalString(payload["forwarded_post_id"]) ?? null;
      const forwardedMessageId =
        asOptionalString(payload["forwarded_message_id"]) ?? null;
      const taskId = asOptionalString(payload["task_id"]) ?? null;
      const collabExecutionMode = parseCollabExecutionModeStrict(payload);
      const headerIdempotencyKey = headers["idempotency-key"]?.trim() || null;
      const bodyIdempotencyKey =
        asOptionalString(payload["idempotency_key"])?.trim() || null;
      const bodyClientMsgId =
        asOptionalString(payload["client_message_id"])?.trim() || null;
      const effectiveIdempotencyKey =
        headerIdempotencyKey ?? bodyIdempotencyKey ?? bodyClientMsgId;
      const clientMessageId = bodyClientMsgId ?? effectiveIdempotencyKey;

      const executeSendMessage = () => {
        const res = ctx.store.sendMessage({
          threadId,
          senderActorId: me.actor_id,
          body,
          replyToMessageId,
          forwardedPostId,
          forwardedMessageId,
          attachments: payload["attachments"],
          taskId,
          clientMessageId,
        });

        ctx.events.clearTypingSilently(threadId, me.actor_id);

        if (!res.deduplicated) {
          const deliveryTargets = ctx.store.filterNonBlockedTargetActorIds(
            me.actor_id,
            res.memberActorIds,
          );
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            targetActorIds: deliveryTargets,
            payload: Object.freeze({
              thread_id: threadId,
              message: res.message,
            }),
          });
          ctx.events.publish({
            type: "im.thread.updated",
            actorHandle: me.handle,
            targetActorIds: deliveryTargets,
            payload: Object.freeze({
              thread_id: threadId,
              last_message_seq: res.message.seq,
              last_message_at: res.message.created_at,
              reason: "new_message",
            }),
          });
          ctx.orchestrator?.onHumanThreadMessage({
            threadId,
            message: res.message,
            ...(collabExecutionMode !== undefined
              ? { collabExecutionMode }
              : {}),
          });
        }

        return {
          status: 201,
          body: Object.freeze({
            message: res.message,
            deduplicated: res.deduplicated,
          }),
          resourceId: res.message.message_id,
        };
      };

      if (effectiveIdempotencyKey !== null) {
        const idem = await ctx.store.ledger.executeIdempotent({
          actorId: me.actor_id,
          routeKey: `POST:/v1/platform/im/threads/${threadId}/messages`,
          method: "POST",
          path: pathname,
          idempotencyKey: effectiveIdempotencyKey,
          businessParams: {
            thread_id: threadId,
            body: body.trim(),
            reply_to_message_id: replyToMessageId,
            forwarded_post_id: forwardedPostId,
            forwarded_message_id: forwardedMessageId,
            task_id: taskId,
            attachments: payload["attachments"] ?? null,
            ...(collabExecutionMode !== undefined
              ? { collab_execution_mode: collabExecutionMode }
              : {}),
          },
          handler: executeSendMessage,
        });
        return {
          status: idem.status,
          headers: idem.headers,
          body: idem.replayed
            ? Object.freeze({ ...idem.body, deduplicated: true })
            : idem.body,
        };
      }

      const directSent = executeSendMessage();
      return {
        status: directSent.status,
        body: directSent.body,
      };
    }
  }

  const stopExecutionByTaskOrMessage = (params: {
    readonly taskId: string | null;
    readonly messageId: string | null;
  }): PlatformRouteResponse => {
    if (params.taskId) {
      const currentTask = ctx.store.getWorkspaceTask(params.taskId);
      if (
        currentTask.status === "accepted" ||
        currentTask.status === "delivered" ||
        currentTask.status === "failed" ||
        currentTask.status === "stopped"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          409,
          `Task "${params.taskId}" is already in terminal status "${currentTask.status}" and cannot be stopped.`,
        );
      }
    }

    // 1. Active in-process Cloud LLM stream -> abort immediately
    const cloudAbort = ctx.orchestrator?.abortActiveCloudStream({
      taskId: params.taskId,
      messageId: params.messageId,
    });
    if (cloudAbort?.matched) {
      return {
        status: 200,
        body: Object.freeze({
          ok: true,
          settled: true,
          stopped: true,
          stopped_immediately: true,
          stop_requested: false,
          task: cloudAbort.task,
          message: cloudAbort.message,
        }),
      };
    }

    // 2. Active local Runner bot jobs (`queued` / `claimed` / `running`, including depth=1 review jobs!)
    const activeJobs = params.taskId
      ? ctx.store.findAllActiveRunnerJobsForTask(params.taskId)
      : params.messageId
        ? (() => {
            const j = ctx.store.findActiveRunnerJobForMessage(params.messageId);
            return j ? [j] : [];
          })()
        : [];

    if (activeJobs.length > 0) {
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      const effectiveRunnerOnline = runnerOnline && runnerStatus.runner_online;
      let allSettled = true;
      let latestTask = params.taskId
        ? ctx.store.getWorkspaceTask(params.taskId)
        : null;
      let latestMessage = null;
      let latestJob = null;
      let latestConnectivity: BcRunnerConnectivity = effectiveRunnerOnline
        ? "online_awaiting_ack"
        : "offline_unconfirmed";
      let latestNotice = "";

      for (const activeJob of activeJobs) {
        const stopRes = ctx.store.requestStopRunnerJob({
          jobId: activeJob.job_id,
          runnerOnline: effectiveRunnerOnline,
          runnerLastHeartbeatAt: runnerStatus.last_heartbeat_at,
        });
        if (!stopRes.settled) {
          allSettled = false;
        }
        latestJob = stopRes.job;
        latestConnectivity = stopRes.runner_connectivity;
        latestNotice = stopRes.stop_notice;
        if (stopRes.task) {
          latestTask = stopRes.task;
        }
        if (stopRes.message) {
          latestMessage = stopRes.message;
          ctx.events.publish({
            type: "im.message.updated",
            actorHandle: me.handle,
            targetActorIds: stopRes.memberActorIds,
            payload: Object.freeze({
              thread_id: stopRes.message.thread_id,
              message_id: stopRes.message.message_id,
              update_kind: "stream_final",
              message: stopRes.message,
              streaming_state: "final",
            }),
          });
        } else if (activeJob.review_id && stopRes.task) {
          const refreshedMsg = ctx.store.findLatestBotMessageForTask(
            stopRes.task.task_id,
          );
          if (refreshedMsg) {
            ctx.events.publish({
              type: "im.message.updated",
              actorHandle: me.handle,
              targetActorIds: stopRes.memberActorIds,
              payload: Object.freeze({
                thread_id: refreshedMsg.thread_id,
                message_id: refreshedMsg.message_id,
                update_kind: "task_review_updated",
                message: refreshedMsg,
              }),
            });
          }
        }
        if (stopRes.task) {
          ctx.events.publish({
            type: "workspace.task.updated",
            actorHandle: me.handle,
            targetActorIds: stopRes.memberActorIds,
            payload: Object.freeze({
              action: stopRes.settled ? "stopped" : "stop_requested",
              stop_confirmed: stopRes.stop_confirmed,
              runner_connectivity: stopRes.runner_connectivity,
              task: stopRes.task,
            }),
          });
        }
      }

      return {
        status: 200,
        body: Object.freeze({
          ok: true,
          settled: allSettled,
          stopped: allSettled,
          stop_confirmed: allSettled,
          stopped_immediately: allSettled,
          stop_requested: !allSettled,
          runner_connectivity: latestConnectivity,
          stop_notice: latestNotice,
          job: latestJob,
          task: latestTask,
          message: latestMessage,
        }),
      };
    }

    // 3. Fallback: directly finalize any orphaned streaming bubble or running task
    const direct = ctx.store.stopWorkspaceTaskDirectly({
      taskId: params.taskId,
      messageId: params.messageId,
      summary: "已手动停止执行。",
      rejectTerminal: true,
    });
    if (direct.message) {
      ctx.events.publish({
        type: "im.message.updated",
        actorHandle: me.handle,
        targetActorIds: direct.memberActorIds,
        payload: Object.freeze({
          thread_id: direct.message.thread_id,
          message_id: direct.message.message_id,
          update_kind: "stream_final",
          message: direct.message,
          streaming_state: "final",
        }),
      });
    }
    if (direct.task) {
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: direct.memberActorIds,
        payload: Object.freeze({ action: "stopped", task: direct.task }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        settled: true,
        stopped: true,
        stopped_immediately: true,
        stop_requested: false,
        task: direct.task,
        message: direct.message,
      }),
    };
  };

  const msgStopMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/stop$/.exec(
    pathname,
  );
  if (method === "POST" && msgStopMatch) {
    const messageId = decodeSegment(msgStopMatch[1]);
    const targetMsg = ctx.store.getMessageById(messageId);
    if (!targetMsg) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Message "${messageId}" not found.`,
      );
    }
    // Verify caller belongs to this thread
    ctx.store.getThreadSummaryForActor(targetMsg.thread_id, me.actor_id);
    return stopExecutionByTaskOrMessage({
      taskId: targetMsg.task_card?.task_id ?? null,
      messageId,
    });
  }

  const msgReactMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/react$/.exec(
    pathname,
  );
  if (method === "POST" && msgReactMatch) {
    const messageId = decodeSegment(msgReactMatch[1]);
    const payload = asObject(req.body);
    const emoji = asOptionalString(payload["emoji"]) ?? "";

    const res = ctx.store.toggleMessageReaction({
      messageId,
      actorId: me.actor_id,
      emoji,
    });

    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread_id,
        message_id: res.message_id,
        update_kind: "reaction",
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message_id: res.message_id,
        thread_id: res.thread_id,
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
      }),
    };
  }

  // ─── Step N3: Edit Message, Physical-Erasure Retract, Pin Banner, Saved Messages, Uploads & Global Search ───

  const msgDirectMatch = /^\/v1\/platform\/im\/messages\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "PATCH" && msgDirectMatch) {
    const messageId = decodeSegment(msgDirectMatch[1]);
    const payload = asObject(req.body);
    const body = asOptionalString(payload["body"]) ?? "";
    const res = ctx.store.editMessage({
      messageId,
      actorId: me.actor_id,
      body,
    });

    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        message_id: res.message.message_id,
        update_kind: "edited",
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        reason: "message_edited",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message: res.message,
        thread: res.thread,
      }),
    };
  }

  const msgRetractMatch = /^\/v1\/platform\/im\/messages\/([^/]+)\/retract$/.exec(
    pathname,
  );
  if (
    (method === "POST" && msgRetractMatch) ||
    (method === "DELETE" && msgDirectMatch)
  ) {
    const messageId = decodeSegment(
      msgRetractMatch ? msgRetractMatch[1] : msgDirectMatch?.[1],
    );
    const res = ctx.store.retractMessage({
      messageId,
      actorId: me.actor_id,
    });

    ctx.events.publish({
      type: "im.message.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        message_id: res.message.message_id,
        update_kind: "retracted",
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.message.thread_id,
        pinned_message: res.thread.pinned_message,
        reason: "message_retracted",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        message: res.message,
        thread: res.thread,
        unpinned: res.unpinned,
        deleted_upload_ids: res.deleted_upload_ids,
      }),
    };
  }

  const threadPinMsgMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/pin-message$/.exec(pathname);
  if (method === "POST" && threadPinMsgMatch) {
    const threadId = decodeSegment(threadPinMsgMatch[1]);
    const payload = asObject(req.body);
    const rawMsgId = payload["message_id"];
    if (rawMsgId !== null && rawMsgId !== undefined && typeof rawMsgId !== "string") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"message_id" must be a message ID string or null.',
      );
    }
    const res = ctx.store.pinThreadMessage({
      threadId,
      actorId: me.actor_id,
      messageId: typeof rawMsgId === "string" ? rawMsgId : null,
    });

    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: threadId,
        pinned_message: res.thread.pinned_message,
        reason: "pinned_message_updated",
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        thread: res.thread,
        pinned_message: res.thread.pinned_message,
      }),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/im/saved") {
    const thread = ctx.store.ensureSavedMessagesThread(me.actor_id);
    return {
      status: 200,
      body: Object.freeze({ thread }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/im/saved/collect") {
    const payload = asObject(req.body);
    const messageId = asOptionalString(payload["message_id"]) ?? null;
    const postId = asOptionalString(payload["post_id"]) ?? null;
    const note = asOptionalString(payload["note"]) ?? null;
    const res = ctx.store.collectToSavedMessages({
      actorId: me.actor_id,
      messageId,
      postId,
      note,
    });

    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread.thread_id,
        last_message_seq: res.message.seq,
        last_message_at: res.message.created_at,
        reason: "saved_collected",
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread: res.thread,
        message: res.message,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/uploads") {
    const payload = asObject(req.body);
    const filename = asOptionalString(payload["filename"]) ?? "";
    const mimeType = asOptionalString(payload["mime_type"]) ?? null;
    const contentBase64 = asOptionalString(payload["content_base64"]) ?? "";
    const threadId = asOptionalString(payload["thread_id"]) ?? null;

    const upload = ctx.store.createUpload({
      uploaderActorId: me.actor_id,
      filename,
      mimeType,
      contentBase64,
      threadId,
    });

    return {
      status: 201,
      body: Object.freeze({ upload }),
    };
  }

  const uploadRawMatch = /^\/v1\/platform\/uploads\/([^/]+)\/raw$/.exec(
    pathname,
  );
  if (method === "GET" && uploadRawMatch) {
    const uploadId = decodeSegment(uploadRawMatch[1]);
    const meta = ctx.store.getUploadMetadataForActor(uploadId, me.actor_id);
    if (!ctx.store.hasReadableUploadBlob(uploadId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "附件底层二进制文件不存在或尚未同步。",
      );
    }
    const etag = `"sha256-${meta.sha256}"`;
    const ifNoneMatch = headers["if-none-match"]?.trim() ?? "";
    if (ifNoneMatch.length > 0) {
      const candidates = ifNoneMatch
        .split(",")
        .map((part) => part.trim().replace(/^W\//i, ""));
      if (candidates.includes("*") || candidates.includes(etag)) {
        return {
          status: 304,
          headers: Object.freeze({
            etag,
            "cache-control": "private, max-age=3600",
            "x-content-type-options": "nosniff",
          }),
          body: "",
        };
      }
    }
    const raw = ctx.store.getUploadRawForActor(uploadId, me.actor_id);
    const safeAsciiName = raw.upload.filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return {
      status: 200,
      contentType: raw.upload.mime_type,
      headers: Object.freeze({
        etag,
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=3600",
        "content-security-policy": "sandbox",
        "content-disposition": `inline; filename="${safeAsciiName}"; filename*=UTF-8''${encodeURIComponent(raw.upload.filename)}`,
      }),
      body: raw.data,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/search") {
    const q = searchParams.get("q") ?? "";
    const rawScope = searchParams.get("scope") ?? "all";
    const scope: PlatformSearchScope =
      rawScope === "messages" ||
      rawScope === "posts" ||
      rawScope === "artifacts" ||
      rawScope === "actors" ||
      rawScope === "circles"
        ? rawScope
        : "all";
    const threadId = searchParams.get("thread_id")?.trim() || null;
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;

    const result = ctx.store.searchPlatform({
      viewerActorId: me.actor_id,
      query: q,
      scope,
      threadId,
      ...(limit !== undefined ? { limit } : {}),
    });

    return {
      status: 200,
      body: result,
    };
  }

  const threadReadMatch = /^\/v1\/platform\/im\/threads\/([^/]+)\/read$/.exec(
    pathname,
  );
  if (method === "POST" && threadReadMatch) {
    const threadId = decodeSegment(threadReadMatch[1]);
    const payload = asObject(req.body);
    const lastReadSeq = asOptionalNumber(payload["last_read_seq"]);

    const res = ctx.store.markThreadRead({
      threadId,
      actorId: me.actor_id,
      ...(lastReadSeq !== undefined ? { lastReadSeq } : {}),
    });

    ctx.events.publish({
      type: "im.read",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        thread_id: res.thread_id,
        reader_handle: me.handle,
        last_read_seq: res.last_read_seq,
        read_at: res.read_at,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        thread_id: res.thread_id,
        last_read_seq: res.last_read_seq,
        unread_count: res.unread_count,
        read_at: res.read_at,
      }),
    };
  }

  const threadTypingMatch =
    /^\/v1\/platform\/im\/threads\/([^/]+)\/typing$/.exec(pathname);
  if (method === "POST" && threadTypingMatch) {
    const threadId = decodeSegment(threadTypingMatch[1]);
    // Ensure caller is a member of this thread
    ctx.store.getThreadSummaryForActor(threadId, me.actor_id);
    const payload = asObject(req.body);
    const isTyping = asOptionalBoolean(payload["is_typing"]) ?? true;
    const ttlMs = asOptionalNumber(payload["ttl_ms"]);

    const state = ctx.events.setTyping({
      threadId,
      actorId: me.actor_id,
      handle: me.handle,
      displayName: me.display_name,
      memberActorIds: ctx.store.getThreadMemberActorIds(threadId),
      isTyping,
      ...(ttlMs !== undefined && ttlMs > 0 && ttlMs <= 15_000
        ? { ttlMs }
        : {}),
    });

    return { status: 200, body: state };
  }

  // ─── Social Plaza & Channel Feed ─────────────────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/social/feed") {
    const rawTab = searchParams.get("tab");
    const tab: SocialFeedTab =
      rawTab === "following" ||
      rawTab === "channels" ||
      rawTab === "bot_showcase"
        ? rawTab
        : "for_you";
    const rawCategory = searchParams.get("category")?.trim().toLowerCase();
    const category: SocialPostCategory | undefined =
      rawCategory &&
      VALID_SOCIAL_POST_CATEGORIES.has(rawCategory as SocialPostCategory)
        ? (rawCategory as SocialPostCategory)
        : undefined;
    const tag = searchParams.get("tag") ?? undefined;
    const channelThreadId = searchParams.get("channel_id") ?? undefined;
    const authorHandle = searchParams.get("author_handle") ?? undefined;
    const q = searchParams.get("q") ?? undefined;
    const circleId = searchParams.get("circle_id")?.trim() || undefined;
    const rawModality = searchParams.get("modality")?.trim().toLowerCase();
    const modality: ContentModality | "actionable" | undefined =
      rawModality === "actionable"
        ? "actionable"
        : rawModality && isValidContentModality(rawModality)
          ? rawModality
          : undefined;
    const geoCity = searchParams.get("geo_city")?.trim() || undefined;
    const rawAction = searchParams.get("action")?.trim().toLowerCase();
    const action: FeedPaginationAction | undefined =
      rawAction === "refresh" || rawAction === "load_more"
        ? rawAction
        : undefined;
    const bookmarkedOnly = searchParams.get("bookmarked") === "true";
    const rawLimit = searchParams.get("limit");
    const limit =
      rawLimit && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;

    const feed = ctx.store.getSocialFeed({
      viewerActorId: me.actor_id,
      tab,
      ...(category !== undefined ? { category } : {}),
      ...(tag !== undefined ? { tag } : {}),
      ...(channelThreadId !== undefined ? { channelThreadId } : {}),
      ...(authorHandle !== undefined ? { authorHandle } : {}),
      ...(q !== undefined ? { q } : {}),
      ...(circleId !== undefined ? { circleId } : {}),
      ...(modality !== undefined ? { modality } : {}),
      ...(geoCity !== undefined ? { geoCity } : {}),
      ...(action !== undefined ? { action } : {}),
      ...(bookmarkedOnly ? { bookmarkedOnly } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return { status: 200, body: feed };
  }

  if (method === "POST" && pathname === "/v1/platform/social/posts") {
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]);
    const body = asOptionalString(payload["body"]) ?? "";
    const postCategory = asOptionalString(payload["post_category"]);
    const channelThreadId =
      asOptionalString(payload["channel_thread_id"]) ??
      asOptionalString(payload["channel_id"]) ??
      null;
    const circleId =
      payload["circle_id"] === null
        ? null
        : asOptionalString(payload["circle_id"]);
    const allowAgentAssist = asOptionalBoolean(payload["allow_agent_assist"]);
    const screeningBotHandle =
      payload["screening_bot_handle"] === null
        ? null
        : asOptionalString(payload["screening_bot_handle"]);
    const screeningQuestions = asOptionalString(payload["screening_questions"]);
    const screeningRejectRules = asOptionalString(
      payload["screening_reject_rules"],
    );
    const tags = asStringArray(payload["tags"]);

    let screening: SocialPostScreeningInput | null | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, "screening")) {
      const rawScreening = payload["screening"];
      if (rawScreening === null) {
        screening = null;
      } else if (
        typeof rawScreening === "object" &&
        !Array.isArray(rawScreening)
      ) {
        const scObj = rawScreening as Record<string, unknown>;
        const enabled = asOptionalBoolean(scObj["enabled"]) ?? false;
        const botHandle =
          scObj["bot_handle"] === null
            ? null
            : asOptionalString(scObj["bot_handle"]);
        const goal = asOptionalString(scObj["goal"]);
        const questions = asOptionalString(scObj["questions"]);
        const rejectRules = asOptionalString(scObj["reject_rules"]);
        screening = {
          enabled,
          ...(botHandle !== undefined ? { bot_handle: botHandle } : {}),
          ...(goal !== undefined ? { goal } : {}),
          ...(questions !== undefined ? { questions } : {}),
          ...(rejectRules !== undefined ? { reject_rules: rejectRules } : {}),
        };
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "screening" field: expected an object or null.',
        );
      }
    }

    const post = ctx.store.createSocialPost({
      authorActorId: me.actor_id,
      ...(postCategory !== undefined ? { postCategory } : {}),
      ...(title !== undefined ? { title } : {}),
      body,
      channelThreadId,
      ...(circleId !== undefined ? { circleId } : {}),
      ...(allowAgentAssist !== undefined ? { allowAgentAssist } : {}),
      ...(screeningBotHandle !== undefined ? { screeningBotHandle } : {}),
      ...(screeningQuestions !== undefined ? { screeningQuestions } : {}),
      ...(screeningRejectRules !== undefined ? { screeningRejectRules } : {}),
      ...(tags !== undefined ? { tags } : {}),
      artifact: payload["artifact"],
      ...(screening !== undefined ? { screening } : {}),
    });

    const isStewardIntercepted =
      ctx.store.distribution.isPostStewardFilteredForViewer(
        post.post_id,
        me.actor_id,
        null,
      );

    ctx.events.publish({
      type: "social.post.created",
      actorHandle: me.handle,
      targetActorIds: isStewardIntercepted
        ? Object.freeze([me.actor_id])
        : ctx.store.getSocialPostEventTargetActorIds(
            post.channel?.thread_id ?? null,
          ),
      payload: Object.freeze({ post }),
    });

    if (post.screening?.enabled && me.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          action: "screening_post_published",
          state: ctx.store.getOnboardingState(me.actor_id),
        }),
      });
    }

    return { status: 201, body: Object.freeze({ post }) };
  }

  const postInquireMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/inquire$/.exec(pathname);
  if (method === "POST" && postInquireMatch) {
    const postId = decodeSegment(postInquireMatch[1]);
    const payload = asObject(req.body);
    const initialMessage = asOptionalString(payload["initial_message"]);

    const res = ctx.store.inquireSocialPost({
      postId,
      applicantActorId: me.actor_id,
      ...(initialMessage !== undefined ? { initialMessage } : {}),
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
        });
        const asstBot = res.session.assistant_bot;
        ctx.campActivityTracker?.setBotActivity({
          botActorId: asstBot.actor_id,
          botHandle: asstBot.handle,
          zone: "tea_patio",
          activityKind: "screening",
          bubbleText: `正在初筛接待驿站热情接待 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
          activeThreadId: res.thread.thread_id,
          ttlMs: 30_000,
          reason: "screening_created",
        });
      }
    }

    if (res.initialMessageRecord) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: res.created ? 201 : 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        created: res.created,
      }),
    };
  }

  const postDetailMatch = /^\/v1\/platform\/social\/posts\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const post = ctx.store.getSocialPostById(postId, me.actor_id);
    if (!post) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Post "${postId}" not found.`,
      );
    }
    return { status: 200, body: Object.freeze({ post }) };
  }

  if (method === "PATCH" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]);
    const body = asOptionalString(payload["body"]);
    const tags = asStringArray(payload["tags"]);
    const updated = ctx.store.updateSocialPost({
      postId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(tags !== undefined ? { tags } : {}),
    });
    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds: updated.targetActorIds,
      payload: Object.freeze({
        post_id: updated.post.post_id,
        update_kind: "edited",
        post: updated.post,
      }),
    });
    return { status: 200, body: Object.freeze({ post: updated.post }) };
  }

  if (method === "DELETE" && postDetailMatch) {
    const postId = decodeSegment(postDetailMatch[1]);
    const deleted = ctx.store.deleteSocialPost({
      postId,
      actorId: me.actor_id,
    });
    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds: deleted.targetActorIds,
      payload: Object.freeze({
        post_id: deleted.deleted_post_id,
        update_kind: "deleted",
      }),
    });
    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        deleted_post_id: deleted.deleted_post_id,
      }),
    };
  }

  const postReactMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/react$/.exec(pathname);
  if (method === "POST" && postReactMatch) {
    const postId = decodeSegment(postReactMatch[1]);
    const payload = asObject(req.body);
    const emoji = asOptionalString(payload["emoji"]) ?? "";

    const res = ctx.store.togglePostReaction({
      postId,
      actorId: me.actor_id,
      emoji,
    });

    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds:
        ctx.store.getSocialPostEventTargetActorIdsByPostId(postId),
      payload: Object.freeze({
        post_id: res.post_id,
        update_kind: "reaction",
        action: res.action,
        emoji: res.emoji,
        reactions: res.reactions,
        total_reactions: res.total_reactions,
      }),
    });

    return { status: 200, body: res };
  }

  const postBookmarkMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/bookmark$/.exec(pathname);
  if (method === "POST" && postBookmarkMatch) {
    const postId = decodeSegment(postBookmarkMatch[1]);
    const res = ctx.store.togglePostBookmark({
      postId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const postCommentsMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/comments$/.exec(pathname);
  if (postCommentsMatch) {
    const postId = decodeSegment(postCommentsMatch[1]);
    if (method === "GET") {
      const items = ctx.store.listPostComments(postId, me.actor_id);
      return {
        status: 200,
        body: Object.freeze({ post_id: postId, items }),
      };
    }
    if (method === "POST") {
      const payload = asObject(req.body);
      const body = asOptionalString(payload["body"]) ?? "";
      const parentCommentId =
        asOptionalString(payload["parent_comment_id"]) ?? null;
      const comment = ctx.store.createPostComment({
        postId,
        authorActorId: me.actor_id,
        body,
        parentCommentId,
      });

      ctx.events.publish({
        type: "social.comment.created",
        actorHandle: me.handle,
        targetActorIds:
          ctx.store.getSocialPostEventTargetActorIdsByPostId(postId),
        payload: Object.freeze({
          post_id: postId,
          comment,
        }),
      });
      ctx.orchestrator?.onHumanPostComment({ postId, comment });

      return { status: 201, body: Object.freeze({ comment }) };
    }
  }

  const postForwardMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/forward$/.exec(pathname);
  if (method === "POST" && postForwardMatch) {
    const postId = decodeSegment(postForwardMatch[1]);
    const payload = asObject(req.body);
    const threadId = asOptionalString(payload["thread_id"]);
    const targetHandle = asOptionalString(payload["target_handle"]);
    const commentBody = asOptionalString(payload["comment_body"]);

    const res = ctx.store.forwardPostToThread({
      postId,
      actorId: me.actor_id,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(targetHandle !== undefined ? { targetHandle } : {}),
      ...(commentBody !== undefined ? { commentBody } : {}),
    });

    const deliveryTargets = ctx.store.filterNonBlockedTargetActorIds(
      me.actor_id,
      res.memberActorIds,
    );
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: deliveryTargets,
      payload: Object.freeze({
        thread_id: res.thread_id,
        message: res.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: deliveryTargets,
      payload: Object.freeze({
        thread_id: res.thread_id,
        last_message_seq: res.message.seq,
        last_message_at: res.message.created_at,
        reason: "post_forwarded",
      }),
    });
    ctx.events.publish({
      type: "social.post.updated",
      actorHandle: me.handle,
      targetActorIds: ctx.store.getSocialPostEventTargetActorIdsByPostId(
        res.post.post_id,
      ),
      payload: Object.freeze({
        post_id: res.post.post_id,
        update_kind: "forward",
        forward_count: res.post.forward_count,
      }),
    });
    ctx.orchestrator?.onHumanThreadMessage({
      threadId: res.thread_id,
      message: res.message,
    });

    return {
      status: 201,
      body: Object.freeze({
        thread_id: res.thread_id,
        message: res.message,
        post: res.post,
      }),
    };
  }

  const postFeedbackMatch =
    /^\/v1\/platform\/social\/posts\/([^/]+)\/feedback$/.exec(pathname);
  if (method === "POST" && postFeedbackMatch) {
    const postId = decodeSegment(postFeedbackMatch[1]);
    const payload = asObject(req.body);
    const rawKind = (asOptionalString(payload["kind"]) ?? "").trim().toLowerCase();
    if (!isValidFeedbackKind(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "kind": expected surface | useful | high_value | not_interested.',
      );
    }
    const res = ctx.store.recordPostFeedback({
      viewerActorId: me.actor_id,
      postId,
      kind: rawKind as DistributionFeedbackKind,
    });
    return { status: 200, body: res };
  }

  // ─── Autonomous Circles & Steward Governance (`/v1/platform/circles/*`) ──

  if (method === "GET" && pathname === "/v1/platform/circles") {
    const q = searchParams.get("q")?.trim() || undefined;
    const geoCity = searchParams.get("geo_city")?.trim() || undefined;
    const joinedOnly = searchParams.get("joined_only") === "true";
    const res = ctx.store.listCircles({
      viewerActorId: me.actor_id,
      ...(q !== undefined ? { q } : {}),
      ...(geoCity !== undefined ? { geoCity } : {}),
      ...(joinedOnly ? { joinedOnly } : {}),
    });
    return buildConditionalJsonResponse(
      res,
      headers["if-none-match"],
      me.actor_id,
    );
  }

  if (method === "POST" && pathname === "/v1/platform/circles") {
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]) ?? "";
    const slug = asOptionalString(payload["slug"]);
    const manifesto = asOptionalString(payload["manifesto"]) ?? "";
    const geoCity =
      payload["geo_city"] === null
        ? null
        : asOptionalString(payload["geo_city"]);
    const rawTone = asOptionalString(payload["mineral_tone"])?.trim().toLowerCase();
    const mineralTone: CircleMineralTone | undefined =
      rawTone && isValidCircleMineralTone(rawTone) ? rawTone : undefined;
    const domainTags = asStringArray(payload["domain_tags"]);
    const stewardRulesZh = asOptionalString(payload["steward_rules_zh"]) ?? "";
    const stewardDisplayName = asOptionalString(payload["steward_display_name"]);

    const res = ctx.store.createCircle({
      creatorActorId: me.actor_id,
      title,
      ...(slug !== undefined ? { slug } : {}),
      manifesto,
      ...(geoCity !== undefined ? { geo_city: geoCity } : {}),
      ...(mineralTone !== undefined ? { mineral_tone: mineralTone } : {}),
      ...(domainTags !== undefined ? { domain_tags: domainTags } : {}),
      steward_rules_zh: stewardRulesZh,
      ...(stewardDisplayName !== undefined
        ? { steward_display_name: stewardDisplayName }
        : {}),
    });
    return { status: 201, body: res };
  }

  const circleJoinMatch = /^\/v1\/platform\/circles\/([^/]+)\/join$/.exec(
    pathname,
  );
  if (method === "POST" && circleJoinMatch) {
    const circleId = decodeSegment(circleJoinMatch[1]);
    const res = ctx.store.joinCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const circleLeaveMatch = /^\/v1\/platform\/circles\/([^/]+)\/leave$/.exec(
    pathname,
  );
  if (method === "POST" && circleLeaveMatch) {
    const circleId = decodeSegment(circleLeaveMatch[1]);
    const res = ctx.store.leaveCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
    });
    return { status: 200, body: res };
  }

  const circleStewardMatch = /^\/v1\/platform\/circles\/([^/]+)\/steward$/.exec(
    pathname,
  );
  if (method === "PATCH" && circleStewardMatch) {
    const circleId = decodeSegment(circleStewardMatch[1]);
    const payload = asObject(req.body);
    const manifesto = asOptionalString(payload["manifesto"]);
    const stewardRulesZh = asOptionalString(payload["steward_rules_zh"]);
    const rawTone = asOptionalString(payload["mineral_tone"])?.trim().toLowerCase();
    if (rawTone !== undefined && !isValidCircleMineralTone(rawTone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${rawTone}".`,
      );
    }
    const stewardBlacklist = asStringArray(payload["steward_blacklist"]);

    const res = ctx.store.updateCircleSteward({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
      ...(manifesto !== undefined ? { manifesto } : {}),
      ...(stewardRulesZh !== undefined
        ? { steward_rules_zh: stewardRulesZh }
        : {}),
      ...(rawTone !== undefined
        ? { mineral_tone: rawTone as CircleMineralTone }
        : {}),
      ...(stewardBlacklist !== undefined
        ? { steward_blacklist: stewardBlacklist }
        : {}),
    });
    return { status: 200, body: res };
  }

  const circleEssenceMatch =
    /^\/v1\/platform\/circles\/([^/]+)\/essence\/([^/]+)$/.exec(pathname);
  if (method === "POST" && circleEssenceMatch) {
    const circleId = decodeSegment(circleEssenceMatch[1]);
    const postId = decodeSegment(circleEssenceMatch[2]);
    const payload = asObject(req.body);
    const isEssence = asOptionalBoolean(payload["is_essence"]);
    const isPinned = asOptionalBoolean(payload["is_pinned"]);

    const res = ctx.store.toggleCircleEssence({
      circleIdOrSlug: circleId,
      postId,
      actorId: me.actor_id,
      ...(isEssence !== undefined ? { is_essence: isEssence } : {}),
      ...(isPinned !== undefined ? { is_pinned: isPinned } : {}),
    });
    return { status: 200, body: res };
  }

  const circlePairingConnectMatch =
    /^\/v1\/platform\/circles\/([^/]+)\/pairings\/([^/]+)\/connect$/.exec(
      pathname,
    );
  if (method === "POST" && circlePairingConnectMatch) {
    const circleId = decodeSegment(circlePairingConnectMatch[1]);
    const pairingId = decodeSegment(circlePairingConnectMatch[2]);

    const res = ctx.store.connectCirclePairing({
      circleIdOrSlug: circleId,
      pairingId,
      actorId: me.actor_id,
    });

    if (res.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          thread_kind: res.thread.thread_kind,
          reason: res.session ? "screening_created" : "created",
        }),
      });
      if (res.welcomeMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: res.welcomeMessage.sender.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.welcomeMessage,
          }),
        });
      }
      if (res.session) {
        ctx.events.publish({
          type: "screening.session.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            action: "created",
            session: res.session,
          }),
        });
      }
    }

    if (res.initialMessageRecord) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.initialMessageRecord,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: res.initialMessageRecord.seq,
          last_message_at: res.initialMessageRecord.created_at,
          reason: "new_message",
        }),
      });
      ctx.orchestrator?.onHumanThreadMessage({
        threadId: res.thread.thread_id,
        message: res.initialMessageRecord,
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        pairing: res.pairing,
        session: res.session,
        thread: res.thread,
      }),
    };
  }

  const circleDetailMatch = /^\/v1\/platform\/circles\/([^/]+)$/.exec(pathname);
  if (method === "PATCH" && circleDetailMatch) {
    const circleId = decodeSegment(circleDetailMatch[1]);
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]);
    const manifesto = asOptionalString(payload["manifesto"]);
    const geoCity =
      payload["geo_city"] === null
        ? null
        : asOptionalString(payload["geo_city"]);
    const rawDomainTags = Object.prototype.hasOwnProperty.call(
      payload,
      "domain_tags",
    )
      ? asStringArray(payload["domain_tags"])
      : Object.prototype.hasOwnProperty.call(payload, "tags")
        ? asStringArray(payload["tags"])
        : undefined;
    const stewardRulesZh = asOptionalString(payload["steward_rules_zh"]);
    const rawTone = asOptionalString(payload["mineral_tone"])?.trim().toLowerCase();
    if (rawTone !== undefined && !isValidCircleMineralTone(rawTone)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "mineral_tone": "${rawTone}".`,
      );
    }
    const stewardBlacklist = asStringArray(payload["steward_blacklist"]);

    const res = ctx.store.updateCircle({
      circleIdOrSlug: circleId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(manifesto !== undefined ? { manifesto } : {}),
      ...(geoCity !== undefined ? { geo_city: geoCity } : {}),
      ...(rawDomainTags !== undefined ? { domain_tags: rawDomainTags } : {}),
      ...(rawTone !== undefined
        ? { mineral_tone: rawTone as CircleMineralTone }
        : {}),
      ...(stewardRulesZh !== undefined
        ? { steward_rules_zh: stewardRulesZh }
        : {}),
      ...(stewardBlacklist !== undefined
        ? { steward_blacklist: stewardBlacklist }
        : {}),
    });
    return { status: 200, body: res };
  }

  if (method === "GET" && circleDetailMatch) {
    const circleId = decodeSegment(circleDetailMatch[1]);
    const rawModality = searchParams.get("modality")?.trim().toLowerCase();
    const modality: "all" | ContentModality | undefined =
      rawModality === "all"
        ? "all"
        : rawModality && isValidContentModality(rawModality)
          ? rawModality
          : undefined;
    const rawSort = searchParams.get("sort")?.trim().toLowerCase();
    const sort: "editorial" | "latest" | undefined =
      rawSort === "latest" || rawSort === "editorial" ? rawSort : undefined;

    const detail = ctx.store.getCircleDetail({
      circleIdOrSlug: circleId,
      viewerActorId: me.actor_id,
      ...(modality !== undefined ? { modality } : {}),
      ...(sort !== undefined ? { sort } : {}),
    });
    return { status: 200, body: detail };
  }

  // ─── AI Semantic Screening Sessions & Human Takeover (`TASK-V10-STEP1`) ──

  if (method === "GET" && pathname === "/v1/platform/screening/sessions") {
    const rawRole = searchParams.get("role")?.trim().toLowerCase();
    const role: "host" | "applicant" | "all" =
      rawRole === "host" || rawRole === "applicant" ? rawRole : "all";
    const rawStatus = searchParams.get("status")?.trim().toLowerCase();
    const validScreeningStatuses = new Set<ScreeningSessionStatus>([
      "collecting",
      "matched",
      "borderline",
      "mismatched",
      "handed_off",
      "declined",
    ]);
    const status: ScreeningSessionStatus | undefined =
      rawStatus &&
      validScreeningStatuses.has(rawStatus as ScreeningSessionStatus)
        ? (rawStatus as ScreeningSessionStatus)
        : undefined;
    const postId = searchParams.get("post_id")?.trim() || undefined;

    const result = ctx.store.listScreeningSessions({
      viewerActorId: me.actor_id,
      role,
      ...(status !== undefined ? { status } : {}),
      ...(postId !== undefined ? { postId } : {}),
    });
    return { status: 200, body: result };
  }

  const screeningActionMatch =
    /^\/v1\/platform\/screening\/sessions\/([^/]+)\/(takeover|decline)$/.exec(
      pathname,
    );
  if (method === "POST" && screeningActionMatch) {
    const sessionId = decodeSegment(screeningActionMatch[1]);
    const action = screeningActionMatch[2] as "takeover" | "decline";
    const payload = asObject(req.body);

    if (action === "takeover") {
      const greetingMessage = asOptionalString(payload["greeting_message"]);
      const res = ctx.store.takeoverScreeningSession({
        sessionId,
        hostActorId: me.actor_id,
        ...(greetingMessage !== undefined ? { greetingMessage } : {}),
      });

      if (res.systemMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.systemMessage,
          }),
        });
      }
      if (res.greetingMessage) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.greetingMessage,
          }),
        });
      }
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          bot_mode: "mention_only",
          last_message_seq:
            res.greetingMessage?.seq ?? res.systemMessage?.seq ?? undefined,
          last_message_at:
            res.greetingMessage?.created_at ??
            res.systemMessage?.created_at ??
            res.thread.last_message_at,
          reason: "screening_handed_off",
        }),
      });
      ctx.events.publish({
        type: "screening.session.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          action: "handed_off",
          session: res.session,
        }),
      });

      return {
        status: 200,
        body: Object.freeze({
          session: res.session,
          thread: res.thread,
          system_message: res.systemMessage,
          greeting_message: res.greetingMessage,
        }),
      };
    }

    // decline
    const politeNote = asOptionalString(payload["polite_note"]);
    const res = ctx.store.declineScreeningSession({
      sessionId,
      hostActorId: me.actor_id,
      ...(politeNote !== undefined ? { politeNote } : {}),
    });

    if (res.politeMessage) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: res.politeMessage.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: res.politeMessage,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: res.politeMessage.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          bot_mode: "mention_only",
          last_message_seq: res.politeMessage.seq,
          last_message_at: res.politeMessage.created_at,
          reason: "screening_declined",
        }),
      });
    } else {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          bot_mode: "mention_only",
          reason: "screening_declined",
        }),
      });
    }

    ctx.events.publish({
      type: "screening.session.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        action: "declined",
        session: res.session,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        session: res.session,
        thread: res.thread,
        polite_message: res.politeMessage,
      }),
    };
  }

  const screeningDetailMatch =
    /^\/v1\/platform\/screening\/sessions\/([^/]+)$/.exec(pathname);
  if (method === "GET" && screeningDetailMatch) {
    const sessionId = decodeSegment(screeningDetailMatch[1]);
    const detail = ctx.store.getScreeningSessionForActor(
      sessionId,
      me.actor_id,
    );
    return { status: 200, body: detail };
  }

  // ─── Workspace Tasks & Artifacts ─────────────────────────────────────────

  if (method === "POST" && pathname === "/v1/platform/workspace/tasks") {
    const payload = asObject(req.body);
    const title = (asOptionalString(payload["title"]) ?? "").trim();
    const goal = (asOptionalString(payload["goal"]) ?? title).trim();
    if (title.length === 0 || goal.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Workspace task creation requires non-empty "title" and "goal".',
      );
    }
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    if (threadId !== null) {
      ctx.store.getThreadSummaryForActor(threadId, me.actor_id);
    }
    const explicitBotHandle =
      asOptionalString(payload["assigned_bot_handle"])?.trim().replace(/^@+/, "") ||
      asOptionalString(payload["bot_handle"])?.trim().replace(/^@+/, "");
    const defaultBotHandle =
      ctx.store.resolveActorByHandle("agy_coder")?.handle ??
      ctx.store
        .listBotActors()
        .find((b) => b.owner_handle === me.handle)?.handle ??
      ctx.store.resolveActorByHandle("doc_helper")?.handle ??
      ctx.store.listBotActors()[0]?.handle ??
      "agy_coder";
    const rawBotHandle = explicitBotHandle || defaultBotHandle;
    const botActor = ctx.store.resolveActorByHandle(rawBotHandle);
    if (!botActor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Assigned bot "@${rawBotHandle}" not found.`,
      );
    }
    if (botActor.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Assigned actor "@${botActor.handle}" is a human account, not a Bot.`,
      );
    }
    const rawPerm = asOptionalString(payload["permission_profile"]);
    const permissionProfile: PlatformPermissionProfile =
      rawPerm === "read_only_probe" ? "read_only_probe" : "managed_workspace";
    const sourceProjectDir =
      asOptionalString(payload["source_project_dir"])?.trim() || null;
    const rawDomain = payload["resource_domain"];
    const resourceDomain: BcResourceDomain = isValidResourceDomain(rawDomain)
      ? rawDomain
      : threadId !== null
        ? "team"
        : "personal";
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      (resourceDomain === "personal"
        ? `personal:${me.actor_id}`
        : `team:${threadId ?? "unassigned"}`);
    const rawBillingMode = payload["billing_mode"];
    const billingMode: BcBillingMode = isValidBillingMode(rawBillingMode)
      ? rawBillingMode
      : botActor.bot_engine === "local_oar"
        ? "external_unobserved"
        : botActor.bot_engine === "cloud_api"
          ? "external_unobserved"
          : "not_applicable";
    const billingAccountId =
      asOptionalString(payload["billing_account_id"])?.trim() || null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"])?.trim() || null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );
    const targetDeviceId =
      asOptionalString(payload["target_device_id"])?.trim() || null;
    const collabExecutionMode = parseCollabExecutionModeStrict(payload);

    const effectiveIdempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      null;

    const createTaskNow = () => {
      // Pre-validate billing attribution & personal device ownership BEFORE committing workspace task
      // so rejected requests NEVER leave orphaned `failed` workspace tasks!
      ctx.store.ledger.assertActorCanUseDevice(targetDeviceId, me.actor_id);
      ctx.store.ledger.resolveBillingAttribution({
        actorId: me.actor_id,
        resourceDomain,
        domainSpaceId,
        billingMode,
        billingAccountId,
        externalVendorAccountRef,
        estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        checkQuota: true,
      });
      const wsTask = ctx.store.createWorkspaceTask({
        threadId,
        title,
        goal,
        requestedByActorId: me.actor_id,
        assignedBotActorId: botActor.actor_id,
        permissionProfile,
        sourceProjectDir,
        ...(collabExecutionMode !== undefined ? { collabExecutionMode } : {}),
      });
      try {
        const ledgerTask = ctx.store.ledger.createLedgerTask({
          explicitTaskId: wsTask.task_id,
          workspaceTaskId: wsTask.task_id,
          threadId,
          title,
          goal,
          resourceDomain,
          domainSpaceId,
          requestedByActorId: me.actor_id,
          executorActorId: botActor.actor_id,
          targetDeviceId,
          connectorId: botActor.connector_id,
          permissionProfile,
          sourceProjectDir,
          billingMode,
          billingAccountId,
          externalVendorAccountRef,
          estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        });
        if (collabExecutionMode !== undefined && ctx.orchestrator) {
          const dispatchThreadId =
            threadId ??
            ctx.store.createOrGetDirectThread(me.actor_id, botActor.handle)
              .thread.thread_id;
          const sent = ctx.store.sendMessage({
            threadId: dispatchThreadId,
            senderActorId: me.actor_id,
            body: `@${botActor.handle} /task ${goal}`,
            taskId: wsTask.task_id,
          });
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: me.handle,
            targetActorIds: sent.memberActorIds,
            payload: Object.freeze({
              thread_id: dispatchThreadId,
              message: sent.message,
            }),
          });
          ctx.orchestrator.onHumanThreadMessage({
            threadId: dispatchThreadId,
            message: sent.message,
            collabExecutionMode,
          });
        }
        return {
          status: 201,
          body: Object.freeze({ task: wsTask, ledger_task: ledgerTask }),
          resourceId: wsTask.task_id,
        };
      } catch (err) {
        // Roll back workspace task if billing/domain validation fails
        ctx.store.failWorkspaceTask(
          wsTask.task_id,
          err instanceof Error ? err.message : "Ledger validation rejected",
        );
        throw err;
      }
    };

    if (effectiveIdempotencyKey !== null) {
      const idem = await ctx.store.ledger.executeIdempotent({
        actorId: me.actor_id,
        routeKey: "POST:/v1/platform/workspace/tasks",
        method: "POST",
        path: pathname,
        idempotencyKey: effectiveIdempotencyKey,
        businessParams: {
          thread_id: threadId,
          title,
          goal,
          assigned_bot_handle: botActor.handle,
          permission_profile: permissionProfile,
          source_project_dir: sourceProjectDir,
          resource_domain: resourceDomain,
          domain_space_id: domainSpaceId,
          billing_mode: billingMode,
          billing_account_id: billingAccountId,
          external_vendor_account_ref: externalVendorAccountRef,
          estimated_platform_fee_cny: estimatedPlatformFeeCny ?? null,
          target_device_id: targetDeviceId,
          ...(collabExecutionMode !== undefined
            ? { collab_execution_mode: collabExecutionMode }
            : {}),
        },
        handler: createTaskNow,
      });
      return {
        status: idem.status,
        headers: idem.headers,
        body: idem.body,
      };
    }

    // Validate billing BEFORE creating workspace task when non-idempotent too
    ctx.store.ledger.assertActorCanUseDevice(targetDeviceId, me.actor_id);
    ctx.store.ledger.resolveBillingAttribution({
      actorId: me.actor_id,
      resourceDomain,
      domainSpaceId,
      billingMode,
      billingAccountId,
      externalVendorAccountRef,
      estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
      checkQuota: true,
    });
    const created = createTaskNow();
    return { status: created.status, body: created.body };
  }

  if (method === "GET" && pathname === "/v1/platform/workspace/tasks") {
    const threadId = searchParams.get("thread_id") ?? undefined;
    const rawStatus = searchParams.get("status");
    const validStatuses = new Set<WorkspaceTaskStatus>([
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
    const status: WorkspaceTaskStatus | undefined =
      rawStatus && validStatuses.has(rawStatus as WorkspaceTaskStatus)
        ? (rawStatus as WorkspaceTaskStatus)
        : undefined;

    const items = ctx.store.listWorkspaceTasksForActor(me.actor_id, {
      ...(threadId !== undefined ? { threadId } : {}),
      ...(status !== undefined ? { status } : {}),
    });
    const pendingDecisionCount = items.filter(
      (t) => t.needs_user_decision,
    ).length;

    return {
      status: 200,
      body: Object.freeze({
        items,
        pending_decision_count: pendingDecisionCount,
      }),
    };
  }

  const wsTaskActionMatch =
    /^\/v1\/platform\/workspace\/tasks\/([^/]+)\/(approve|accept|reopen|publish-to-feed|revise|rollback|stop|handoff|promote-to-bot|select-variant)$/.exec(
      pathname,
    );
  if (method === "POST" && wsTaskActionMatch) {
    const taskId = decodeSegment(wsTaskActionMatch[1]);
    const action = wsTaskActionMatch[2] as
      | "approve"
      | "accept"
      | "reopen"
      | "publish-to-feed"
      | "revise"
      | "rollback"
      | "stop"
      | "handoff"
      | "promote-to-bot"
      | "select-variant";

    if (action === "reopen") {
      const payload = asObject(req.body);
      const reason = asOptionalString(payload["reason"]);
      const res = ctx.store.reopenWorkspaceTask({
        taskId,
        actorId: me.actor_id,
        ...(reason !== undefined ? { reason } : {}),
      });
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "reopened", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({ task: res.task }),
      };
    }

    if (action === "select-variant") {
      const payload = asObject(req.body);
      const variantId = asOptionalString(payload["variant_id"]) ?? "";
      const accept =
        typeof payload["accept"] === "boolean" ? payload["accept"] : true;
      const res = ctx.store.selectWorkspaceTaskVariant({
        taskId,
        actorId: me.actor_id,
        variantId,
        accept,
      });

      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          action: "select_variant",
          variant_id: res.task.selected_variant_id,
          task: res.task,
        }),
      });
      if (res.refreshedMessage && res.task.thread_id) {
        ctx.events.publish({
          type: "im.message.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            message_id: res.refreshedMessage.message_id,
            update_kind: "task_variant_selected",
            message: res.refreshedMessage,
          }),
        });
      }

      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          message: res.refreshedMessage,
        }),
      };
    }

    if (action === "promote-to-bot") {
      const payload = asObject(req.body);
      const rawMode = asOptionalString(payload["mode"])?.trim();
      const mode: TaskToBotPromoteMode =
        rawMode === "attach_to_existing_bot"
          ? "attach_to_existing_bot"
          : "create_bot";
      const displayName = asOptionalString(payload["display_name"]);
      const triggerHint = asOptionalString(payload["trigger_hint"]);
      const res = ctx.store.promoteWorkspaceTaskToBot({
        taskId,
        viewerActorId: me.actor_id,
        mode,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(triggerHint !== undefined ? { triggerHint } : {}),
        liveRunnerAvailableOarFamily:
          ctx.orchestrator?.findFirstAvailableOarFamily() ?? null,
      });

      ctx.events.publish({
        type: "profile.updated",
        actorHandle: res.bot.handle,
        targetActorIds: null,
        payload: Object.freeze({
          kind: mode === "create_bot" ? "bot_created" : "playbook_rule_added",
          actor: res.bot,
        }),
      });
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "task_promoted_to_bot",
          bot_handle: res.bot.handle,
          extracted_rules_count: res.extracted_rules_count,
        }),
      });

      return { status: 201, body: res };
    }

    if (action === "handoff") {
      if (!ctx.orchestrator) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          503,
          "Bot orchestrator is unavailable for single-hop task handoff.",
        );
      }
      const payload = asObject(req.body);
      const reviewerBotHandle = asOptionalString(payload["reviewer_bot_handle"]);
      const instructions = asOptionalString(payload["instructions"]);
      const res = ctx.orchestrator.handoffTaskForReview({
        taskId,
        requester: me,
        ...(reviewerBotHandle !== undefined ? { reviewerBotHandle } : {}),
        ...(instructions !== undefined ? { instructions } : {}),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          review: res.review,
        }),
      };
    }

    if (action === "stop") {
      ctx.store.assertCanControlWorkspaceTask(taskId, me.actor_id);
      return stopExecutionByTaskOrMessage({ taskId, messageId: null });
    }

    if (action === "revise") {
      const payload = asObject(req.body);
      const feedback = asOptionalString(payload["feedback"]) ?? "";
      const annotations = parseArtifactAnnotations(payload["annotations"]);
      const reopenAccepted = payload["reopen_accepted"] === true;
      const res = ctx.store.beginWorkspaceTaskRevision({
        taskId,
        actorId: me.actor_id,
        feedback,
        ...(annotations.length > 0 ? { annotations } : {}),
        ...(reopenAccepted ? { reopenAccepted: true } : {}),
      });

      if (res.revisionMessage && res.task.thread_id) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            message: res.revisionMessage,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            last_message_seq: res.revisionMessage.seq,
            last_message_at: res.revisionMessage.created_at,
            reason: "task_revised",
          }),
        });
      }
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "revise", task: res.task }),
      });

      ctx.orchestrator?.reviseWorkspaceTask({
        task: res.task,
        prevRevision: res.prevRevision,
        prevArtifacts: res.prevArtifacts,
        prevApplyStatus: res.prevApplyStatus,
        prevPatchManifest: res.prevPatchManifest,
        feedback: res.effectiveFeedback,
        annotations: res.annotations,
        requester: me,
        revisionMessage: res.revisionMessage,
      });

      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          revision_message: res.revisionMessage,
        }),
      };
    }

    if (action === "rollback") {
      const currentTask = ctx.store.assertCanControlWorkspaceTask(
        taskId,
        me.actor_id,
      );
      const payload = asObject(req.body);
      const requireDiskApply = payload["require_disk_apply"] === true;
      const targetRevision = asOptionalNumber(payload["target_revision"]);

      const useSnapshotRollback =
        targetRevision !== undefined ||
        (!requireDiskApply &&
          currentTask.apply_status !== "applied" &&
          currentTask.revision > 1);

      if (useSnapshotRollback) {
        const res = ctx.store.rollbackWorkspaceTaskToRevision({
          taskId,
          actorId: me.actor_id,
          ...(targetRevision !== undefined ? { targetRevision } : {}),
        });
        ctx.events.publish({
          type: "workspace.task.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({ action: "rolled_back", task: res.task }),
        });
        if (res.refreshedMessage && res.task.thread_id) {
          ctx.events.publish({
            type: "im.message.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.task.thread_id,
              message: res.refreshedMessage,
            }),
          });
        }
        return {
          status: 200,
          body: Object.freeze({
            task: res.task,
            target_revision: res.target_revision,
            rollback_mode: "snapshot",
          }),
        };
      }

      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      if (!runnerOnline && !requireDiskApply) {
        throw new BotCampApiError(
          API_ERROR_CODES.RUNNER_OFFLINE,
          409,
          "本机 Runner 当前离线，需本机 Runner 在线后才能执行本地目录安全回滚。",
        );
      }
      const res = ctx.store.beginWorkspaceTaskRollback({
        taskId,
        actorId: me.actor_id,
      });
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "rolling_back", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          job: res.job,
          rollback_job_id: res.job.job_id,
        }),
      };
    }

    if (action === "approve") {
      const currentTask = ctx.store.assertCanReadWorkspaceTask(taskId, me.actor_id);
      ctx.store.assertWorkspaceTaskOwnerCanApprove(taskId, me.actor_id);
      const approvePayload = asObject(req.body);
      const expectedRevision = asOptionalNumber(approvePayload["expected_revision"]);
      if (
        expectedRevision !== undefined &&
        expectedRevision !== currentTask.revision
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval targets stale task revision v${String(expectedRevision)}; current revision is v${String(currentTask.revision)}.`,
          {
            details: {
              task_id: taskId,
              expected_revision: expectedRevision,
              current_revision: currentTask.revision,
            },
          },
        );
      }
      const expectedDiffSha = asOptionalString(
        approvePayload["expected_diff_sha256"],
      );
      if (
        expectedDiffSha !== undefined &&
        expectedDiffSha !== (currentTask.diff_sha256 ?? "")
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval diff_sha256 mismatch for task "${taskId}"; diff has changed since review.`,
        );
      }
      if (
        Object.prototype.hasOwnProperty.call(
          approvePayload,
          "expected_source_project_dir",
        )
      ) {
        const expectedDir =
          approvePayload["expected_source_project_dir"] === null
            ? null
            : asOptionalString(approvePayload["expected_source_project_dir"]) ?? null;
        if (expectedDir !== (currentTask.source_project_dir ?? null)) {
          throw new BcLedgerError(
            BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
            409,
            `Approval source_project_dir mismatch for task "${taskId}"; target directory changed.`,
          );
        }
      }
      const expectedPerm = asOptionalString(
        approvePayload["expected_permission_profile"],
      );
      if (
        expectedPerm !== undefined &&
        expectedPerm !== currentTask.permission_profile
      ) {
        throw new BcLedgerError(
          BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
          409,
          `Approval permission_profile mismatch for task "${taskId}"; profile changed from "${expectedPerm}" to "${currentTask.permission_profile}".`,
        );
      }
      const explicitApprovalId = asOptionalString(approvePayload["approval_id"]);
      if (explicitApprovalId !== undefined) {
        ctx.store.ledger.verifyAndConsumeApproval({
          taskId,
          approvalId: explicitApprovalId,
          actorId: me.actor_id,
          consume: true,
        });
      }

      const needsDiskApply =
        currentTask.source_project_dir !== null &&
        (currentTask.apply_status === "pending_apply" ||
          currentTask.apply_status === "conflict");

      if (needsDiskApply) {
        const payload = asObject(req.body);
        const requireDiskApply = payload["require_disk_apply"] === true;
        const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
        if (!runnerOnline && !requireDiskApply) {
          throw new BotCampApiError(
            API_ERROR_CODES.RUNNER_OFFLINE,
            409,
            "本机 Runner 当前离线，需本机 Runner 在线后才能将变更安全写入本地工程目录。",
          );
        }

        const res = ctx.store.beginWorkspaceTaskDiskApply({
          taskId,
          actorId: me.actor_id,
        });
        ctx.events.publish({
          type: "workspace.task.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({ action: "applying", task: res.task }),
        });
        if (res.task.thread_id && res.memberActorIds) {
          ctx.events.publish({
            type: "im.thread.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.task.thread_id,
              reason: "task_applying",
              task_id: res.task.task_id,
            }),
          });
        }
        return {
          status: 200,
          body: Object.freeze({
            task: res.task,
            job: res.job,
            disk_apply_queued: true,
            apply_job_id: res.job.job_id,
          }),
        };
      }

      const res = ctx.store.approveWorkspaceTask(taskId, me.actor_id);
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "approve", task: res.task }),
      });
      if (res.task.thread_id && res.memberActorIds) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.task.thread_id,
            reason: "task_approved",
            task_id: res.task.task_id,
          }),
        });
      }
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          disk_apply_queued: false,
          apply_job_id: null,
        }),
      };
    }

    if (action === "accept") {
      const res = ctx.store.acceptWorkspaceTask(taskId, me.actor_id);
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: me.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({ action: "accept", task: res.task }),
      });
      return {
        status: 200,
        body: Object.freeze({
          task: res.task,
          disk_apply_queued: false,
          apply_job_id: null,
        }),
      };
    }

    // publish-to-feed
    const payload = asObject(req.body);
    const title = asOptionalString(payload["title"]);
    const body = asOptionalString(payload["body"]);
    const channelThreadId =
      asOptionalString(payload["channel_thread_id"]) ??
      asOptionalString(payload["channel_id"]) ??
      null;
    const tags = asStringArray(payload["tags"]);
    const allowTemplateReuse = payload["allow_template_reuse"] !== false;

    const res = ctx.store.publishWorkspaceTaskToFeed({
      taskId,
      actorId: me.actor_id,
      ...(title !== undefined ? { title } : {}),
      ...(body !== undefined ? { body } : {}),
      channelThreadId,
      ...(tags !== undefined ? { tags } : {}),
      allowTemplateReuse,
    });

    ctx.events.publish({
      type: "social.post.created",
      actorHandle: me.handle,
      targetActorIds: ctx.store.getSocialPostEventTargetActorIds(
        res.post.channel?.thread_id ?? null,
      ),
      payload: Object.freeze({ post: res.post }),
    });
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: me.handle,
      targetActorIds: res.memberActorIds,
      payload: Object.freeze({
        action: "publish_to_feed",
        task: res.task,
        post_id: res.post.post_id,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({ post: res.post, task: res.task }),
    };
  }

  const wsTaskDetailMatch = /^\/v1\/platform\/workspace\/tasks\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && wsTaskDetailMatch) {
    const taskId = decodeSegment(wsTaskDetailMatch[1]);
    return {
      status: 200,
      body: Object.freeze({
        task: ctx.store.assertCanReadWorkspaceTask(taskId, me.actor_id),
      }),
    };
  }

  // ─── Step N4: Runner Control Center (`GET /runner/status` & `POST /runner/control`) ───

  if (method === "GET" && pathname === "/v1/platform/runner/status") {
    return {
      status: 200,
      body: ctx.getRunnerStatus(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/runner/control") {
    const payload = asObject(req.body);
    const rawAction = asOptionalString(payload["action"])?.trim() ?? "";
    if (
      rawAction !== "pause" &&
      rawAction !== "resume" &&
      rawAction !== "emergency_stop" &&
      rawAction !== "reprobe"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid runner control action: must be "pause", "resume", "emergency_stop", or "reprobe".',
      );
    }
    const reason = asOptionalString(payload["reason"]);
    const result = ctx.controlRunner({
      action: rawAction,
      ...(reason !== undefined ? { reason } : {}),
      actorHandle: me.handle,
      actorId: me.actor_id,
    });
    return { status: 200, body: result };
  }

  // ─── P0 (`Delta 1.1`): Zero-Copy Runner Pairing Intents ──────────────────

  if (method === "POST" && pathname === "/v1/platform/runner/pair-intents") {
    const payload = asObject(req.body);
    const deviceLabel = asOptionalString(payload["device_label"]);
    const ttlSeconds = asOptionalNumber(payload["ttl_seconds"]);
    const ttlMs =
      asOptionalNumber(payload["ttl_ms"]) ??
      (ttlSeconds !== undefined ? ttlSeconds * 1000 : undefined);
    const apiBaseUrl = deriveRequestApiBaseUrl(headers);
    const created = ctx.store.createRunnerPairIntent({
      ownerActorId: me.actor_id,
      ...(deviceLabel !== undefined ? { deviceLabel } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
      ...(apiBaseUrl !== null ? { apiBaseUrl } : {}),
    });
    return { status: 201, body: created };
  }

  const pairIntentStatusMatch =
    /^\/v1\/platform\/runner\/pair-intents\/([^/]+)$/.exec(pathname);
  if (method === "GET" && pairIntentStatusMatch) {
    const pairId = decodeSegment(pairIntentStatusMatch[1]);
    return {
      status: 200,
      body: ctx.store.getRunnerPairIntentForOwner({
        pairId,
        viewerActorId: me.actor_id,
      }),
    };
  }

  // ─── P1 (`Delta 3.1`): `[✨ 照这个做]` Template 1-Click Instantiation ─────

  const templateInstantiateMatch =
    /^\/v1\/platform\/templates\/([^/]+)\/instantiate$/.exec(pathname);
  if (method === "POST" && templateInstantiateMatch) {
    const templateId = decodeSegment(templateInstantiateMatch[1]);
    const payload = asObject(req.body);
    const rawSlots = payload["slot_values"];
    const slotValues: Record<string, string> = {};
    if (rawSlots !== null && typeof rawSlots === "object" && !Array.isArray(rawSlots)) {
      for (const [k, v] of Object.entries(rawSlots as Record<string, unknown>)) {
        if (typeof v === "string") {
          slotValues[k] = v;
        }
      }
    }
    const targetThreadId = asOptionalString(payload["target_thread_id"]) ?? null;
    const botHandle = asOptionalString(payload["bot_handle"]) ?? null;

    const instantiated = ctx.store.instantiateReusableTemplate({
      templateId,
      viewerActorId: me.actor_id,
      slotValues,
      targetThreadId,
      botHandle,
    });

    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        message: instantiated.user_message,
      }),
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        message: instantiated.bot_message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        thread_id: instantiated.thread_id,
        last_message_seq: instantiated.bot_message.seq,
        last_message_at: instantiated.bot_message.created_at,
        reason: "template_instantiated",
      }),
    });
    ctx.events.publish({
      type: "workspace.task.updated",
      actorHandle: instantiated.bot_message.sender.handle,
      targetActorIds: instantiated.member_actor_ids,
      payload: Object.freeze({
        action: "delivered",
        task: instantiated.task,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        thread_id: instantiated.thread_id,
        task: instantiated.task,
        instantiated_prompt: instantiated.instantiated_prompt,
      }),
    };
  }

  // ─── P2 (`Delta 2.2`): Persistent Schedules & `[⏰ 先试跑一次]` ───────────

  if (method === "GET" && pathname === "/v1/platform/schedules") {
    return {
      status: 200,
      body: Object.freeze({
        items: ctx.store.listBotSchedulesForActor(me.actor_id),
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/schedules") {
    const payload = asObject(req.body);
    const rawCadence = asOptionalString(payload["cadence_kind"])?.trim();
    const cadenceKind: BotScheduleCadenceKind | undefined =
      rawCadence === "daily" ||
      rawCadence === "weekdays" ||
      rawCadence === "weekly" ||
      rawCadence === "interval_hours"
        ? rawCadence
        : undefined;
    const rawPrecheck = asOptionalString(payload["precheck_mode"])?.trim();
    const precheckMode: BotSchedulePrecheckMode | undefined =
      rawPrecheck === "always_run" || rawPrecheck === "skip_if_unchanged"
        ? rawPrecheck
        : undefined;
    const sourceTaskId = asOptionalString(payload["source_task_id"]) ?? null;
    const botHandle = asOptionalString(payload["bot_handle"]) ?? null;
    const targetThreadId = asOptionalString(payload["target_thread_id"]) ?? null;
    const title = asOptionalString(payload["title"]);
    const instruction = asOptionalString(payload["instruction"]);
    const prompt = asOptionalString(payload["prompt"]);
    const runTimeLocal = asOptionalString(payload["run_time_local"]);
    const timezone = asOptionalString(payload["timezone"]);
    const weekday = asOptionalNumber(payload["weekday"]);
    const intervalHours = asOptionalNumber(payload["interval_hours"]);
    const intervalMinutes = asOptionalNumber(payload["interval_minutes"]);
    const cronExpr =
      payload["cron_expr"] === null
        ? null
        : asOptionalString(payload["cron_expr"]);
    const quietWhenEmpty = asOptionalBoolean(payload["quiet_when_empty"]);
    const activateImmediately = asOptionalBoolean(
      payload["activate_immediately"],
    );
    const enabled = asOptionalBoolean(payload["enabled"]);

    const schedule = ctx.store.createBotSchedule({
      ownerActorId: me.actor_id,
      sourceTaskId,
      botHandle,
      targetThreadId,
      ...(title !== undefined ? { title } : {}),
      ...(instruction !== undefined ? { instruction } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(cadenceKind !== undefined ? { cadenceKind } : {}),
      ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(weekday !== undefined ? { weekday } : {}),
      ...(intervalHours !== undefined ? { intervalHours } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
      ...(cronExpr !== undefined ? { cronExpr } : {}),
      ...(precheckMode !== undefined ? { precheckMode } : {}),
      ...(quietWhenEmpty !== undefined ? { quietWhenEmpty } : {}),
      ...(activateImmediately !== undefined ? { activateImmediately } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
    });

    return { status: 201, body: Object.freeze({ schedule }) };
  }

  const scheduleTestRunMatch =
    /^\/v1\/platform\/schedules\/([^/]+)\/test-run$/.exec(pathname);
  if (method === "POST" && scheduleTestRunMatch) {
    const scheduleId = decodeSegment(scheduleTestRunMatch[1]);
    const payload = asObject(req.body);
    const forceRun = payload["force_run"] === true;
    const res = ctx.store.runBotScheduleTestRun({
      scheduleId,
      ownerActorId: me.actor_id,
      forceRun,
    });

    if (res.bot_message && res.member_actor_ids) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: res.bot_message.sender.handle,
        targetActorIds: res.member_actor_ids,
        payload: Object.freeze({
          thread_id: res.schedule.target_thread_id,
          message: res.bot_message,
        }),
      });
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: res.bot_message.sender.handle,
        targetActorIds: res.member_actor_ids,
        payload: Object.freeze({
          thread_id: res.schedule.target_thread_id,
          last_message_seq: res.bot_message.seq,
          last_message_at: res.bot_message.created_at,
          reason: "schedule_test_run",
        }),
      });
    }
    if (res.task) {
      ctx.events.publish({
        type: "workspace.task.updated",
        actorHandle: res.schedule.bot_handle,
        targetActorIds: res.member_actor_ids,
        payload: Object.freeze({
          action: "delivered",
          task: res.task,
        }),
      });
    }

    return {
      status: 200,
      body: Object.freeze({
        schedule: res.schedule,
        run: res.run,
        ...(res.task ? { task: res.task } : {}),
      }),
    };
  }

  const schedulePatchMatch = /^\/v1\/platform\/schedules\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "PATCH" && schedulePatchMatch) {
    const scheduleId = decodeSegment(schedulePatchMatch[1]);
    const payload = asObject(req.body);
    const rawStatus = asOptionalString(payload["status"])?.trim();
    const status: BotScheduleStatus | undefined =
      rawStatus === "active" || rawStatus === "paused" ? rawStatus : undefined;
    const rawCadence = asOptionalString(payload["cadence_kind"])?.trim();
    const cadenceKind: BotScheduleCadenceKind | undefined =
      rawCadence === "daily" ||
      rawCadence === "weekdays" ||
      rawCadence === "weekly" ||
      rawCadence === "interval_hours"
        ? rawCadence
        : undefined;
    const rawPrecheck = asOptionalString(payload["precheck_mode"])?.trim();
    const precheckMode: BotSchedulePrecheckMode | undefined =
      rawPrecheck === "always_run" || rawPrecheck === "skip_if_unchanged"
        ? rawPrecheck
        : undefined;
    const runTimeLocal = asOptionalString(payload["run_time_local"]);
    const timezone = asOptionalString(payload["timezone"]);
    const weekday =
      payload["weekday"] === null
        ? null
        : asOptionalNumber(payload["weekday"]);
    const intervalHours =
      payload["interval_hours"] === null
        ? null
        : asOptionalNumber(payload["interval_hours"]);
    const intervalMinutes =
      payload["interval_minutes"] === null
        ? null
        : asOptionalNumber(payload["interval_minutes"]);
    const cronExpr =
      payload["cron_expr"] === null
        ? null
        : asOptionalString(payload["cron_expr"]);
    const enabled = asOptionalBoolean(payload["enabled"]);
    const quietWhenEmpty = asOptionalBoolean(payload["quiet_when_empty"]);
    const title = asOptionalString(payload["title"]);
    const instruction = asOptionalString(payload["instruction"]);
    const prompt = asOptionalString(payload["prompt"]);

    const schedule = ctx.store.updateBotSchedule({
      scheduleId,
      ownerActorId: me.actor_id,
      ...(status !== undefined ? { status } : {}),
      ...(enabled !== undefined ? { enabled } : {}),
      ...(cadenceKind !== undefined ? { cadenceKind } : {}),
      ...(runTimeLocal !== undefined ? { runTimeLocal } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(weekday !== undefined ? { weekday } : {}),
      ...(intervalHours !== undefined ? { intervalHours } : {}),
      ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
      ...(cronExpr !== undefined ? { cronExpr } : {}),
      ...(precheckMode !== undefined ? { precheckMode } : {}),
      ...(quietWhenEmpty !== undefined ? { quietWhenEmpty } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(instruction !== undefined ? { instruction } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
    });

    return { status: 200, body: Object.freeze({ schedule }) };
  }

  if (method === "DELETE" && schedulePatchMatch) {
    const scheduleId = decodeSegment(schedulePatchMatch[1]);
    const deleted = ctx.store.deleteBotSchedule({
      scheduleId,
      ownerActorId: me.actor_id,
    });
    return { status: 200, body: deleted };
  }

  // ─── Cloud LLM Providers & Local OAR Runtimes ────────────────────────────

  if (method === "GET" && pathname === "/v1/platform/ai/providers") {
    const status = ctx.getRunnerStatus(me.actor_id);
    return {
      status: 200,
      body: Object.freeze({
        providers: ctx.store.listCloudProviders(me.actor_id),
        runner_online: status.runner_online && !status.paused,
        runner_paused: status.paused,
        runner_connected: status.runner_online,
        local_oar_runtimes: status.local_oar_runtimes,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/ai/providers/test") {
    const payload = asObject(req.body);
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "anthropic_messages"
        ? "anthropic_messages"
        : "openai_compatible";
    const baseUrl = asOptionalString(payload["base_url"]) ?? "";
    const defaultModel =
      asOptionalString(payload["default_model"]) ??
      asOptionalString(payload["model"]) ??
      "gpt-4o-mini";
    const apiKey = asOptionalString(payload["api_key"]) ?? null;
    const probe = await runCloudProviderConnectivityProbe({
      driver: ctx.cloudLlmDriver,
      protocol,
      baseUrl,
      defaultModel,
      apiKey,
    });
    return { status: 200, body: probe };
  }

  const aiProviderTestMatch =
    /^\/v1\/platform\/ai\/providers\/([^/]+)\/test$/.exec(pathname);
  if (method === "POST" && aiProviderTestMatch) {
    const providerId = decodeSegment(aiProviderTestMatch[1]);
    const saved = ctx.store.getCloudProviderSecretForActor(
      providerId,
      me.actor_id,
    );
    if (!saved) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Cloud LLM provider "${providerId}" not found.`,
      );
    }
    const payload = asObject(req.body);
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "openai_compatible" ||
      rawProtocol === "anthropic_messages"
        ? rawProtocol
        : saved.protocol;
    const baseUrl = asOptionalString(payload["base_url"]) ?? saved.base_url;
    const defaultModel =
      asOptionalString(payload["default_model"]) ??
      asOptionalString(payload["model"]) ??
      saved.default_model;
    const overrideKey = asOptionalString(payload["api_key"]);
    const apiKey =
      overrideKey !== undefined && overrideKey.trim().length > 0
        ? overrideKey.trim()
        : saved.api_key;

    const probe = await runCloudProviderConnectivityProbe({
      driver: ctx.cloudLlmDriver,
      protocol,
      baseUrl,
      defaultModel,
      apiKey,
    });
    return { status: 200, body: probe };
  }

  if (method === "POST" && pathname === "/v1/platform/ai/providers") {
    const payload = asObject(req.body);
    const providerId = asOptionalString(payload["provider_id"]);
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const rawProtocol = asOptionalString(payload["protocol"]);
    const protocol: CloudLlmProtocol =
      rawProtocol === "anthropic_messages"
        ? "anthropic_messages"
        : "openai_compatible";
    const baseUrl = asOptionalString(payload["base_url"]) ?? "";
    const defaultModel = asOptionalString(payload["default_model"]) ?? "";
    const apiKey =
      payload["api_key"] === null
        ? null
        : asOptionalString(payload["api_key"]);

    const provider = ctx.store.createCloudProvider({
      createdByActorId: me.actor_id,
      ...(providerId !== undefined ? { providerId } : {}),
      displayName,
      protocol,
      baseUrl,
      defaultModel,
      ...(apiKey !== undefined ? { apiKey } : {}),
    });
    return { status: 201, body: Object.freeze({ provider }) };
  }

  const aiProviderMatch = /^\/v1\/platform\/ai\/providers\/([^/]+)$/.exec(
    pathname,
  );
  if (aiProviderMatch) {
    const providerId = decodeSegment(aiProviderMatch[1]);
    if (method === "PATCH") {
      const payload = asObject(req.body);
      const displayName = asOptionalString(payload["display_name"]);
      const rawProtocol = asOptionalString(payload["protocol"]);
      const protocol: CloudLlmProtocol | undefined =
        rawProtocol === "openai_compatible" ||
        rawProtocol === "anthropic_messages"
          ? rawProtocol
          : undefined;
      const baseUrl = asOptionalString(payload["base_url"]);
      const defaultModel = asOptionalString(payload["default_model"]);
      const apiKey =
        payload["api_key"] === null
          ? null
          : asOptionalString(payload["api_key"]);

      const provider = ctx.store.updateCloudProvider(providerId, {
        actorId: me.actor_id,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(protocol !== undefined ? { protocol } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(defaultModel !== undefined ? { defaultModel } : {}),
        ...(apiKey !== undefined ? { apiKey } : {}),
      });
      return { status: 200, body: Object.freeze({ provider }) };
    }
    if (method === "DELETE") {
      return {
        status: 200,
        body: ctx.store.deleteCloudProvider(providerId, me.actor_id),
      };
    }
  }

  // ─── Custom Bot Management (`/v1/platform/bots`) ─────────────────────────

  const parseSlashCommands = (
    raw: unknown,
  ): readonly SlashCommandSpec[] | undefined => {
    if (!Array.isArray(raw)) {
      return undefined;
    }
    const out: SlashCommandSpec[] = [];
    for (const item of raw) {
      if (item === null || typeof item !== "object") {
        continue;
      }
      const obj = item as Record<string, unknown>;
      const rawCmd =
        typeof obj["cmd"] === "string" ? obj["cmd"].trim().toLowerCase() : "";
      if (rawCmd.length === 0) {
        continue;
      }
      const cmd = rawCmd.startsWith("/") ? rawCmd : `/${rawCmd}`;
      const desc =
        typeof obj["desc"] === "string" ? obj["desc"].trim() : "执行指令";
      out.push(Object.freeze({ cmd, desc }));
    }
    return Object.freeze(out);
  };

  // ─── Interactive Onboarding & `@guide` Sandbox (`TASK-V10-STEP2`) ───────

  if (method === "GET" && pathname === "/v1/platform/onboarding/state") {
    const state = ctx.store.getOnboardingState(me.actor_id);
    return { status: 200, body: state };
  }

  if (method === "POST" && pathname === "/v1/platform/onboarding/action") {
    const payload = asObject(req.body);
    const rawAction = asOptionalString(payload["action"])?.trim() ?? "";
    if (
      rawAction !== "try_mismatch_demo" &&
      rawAction !== "try_match_demo" &&
      rawAction !== "reset_progress"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid onboarding action: must be "try_mismatch_demo", "try_match_demo", or "reset_progress".',
      );
    }
    const action: OnboardingActionKind = rawAction;
    const res = ctx.store.runOnboardingAction({
      actorId: me.actor_id,
      action,
    });

    for (const msg of res.messages) {
      ctx.events.publish({
        type: "im.message.created",
        actorHandle: msg.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          message: msg,
        }),
      });
    }
    const lastMsg = res.messages[res.messages.length - 1];
    if (lastMsg) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: lastMsg.sender.handle,
        targetActorIds: res.memberActorIds,
        payload: Object.freeze({
          thread_id: res.thread.thread_id,
          last_message_seq: lastMsg.seq,
          last_message_at: lastMsg.created_at,
          reason: "onboarding_demo",
        }),
      });
    }
    ctx.events.publish({
      type: "onboarding.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action,
        state: res.state,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        ...res.state,
        state: res.state,
        thread: res.thread,
        messages: res.messages,
      }),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/bots/templates") {
    return buildConditionalJsonResponse(
      Object.freeze({
        items: BOT_SCENARIO_TEMPLATES,
        templates: BOT_SCENARIO_TEMPLATES,
      }),
      headers["if-none-match"],
      me.actor_id,
    );
  }

  if (method === "GET" && pathname === "/v1/platform/bots") {
    return {
      status: 200,
      body: Object.freeze({ items: ctx.store.listBotActors() }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/bots") {
    const payload = asObject(req.body);
    const rawHandle = asOptionalString(payload["handle"]);
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);
    const systemPrompt = asOptionalString(payload["system_prompt"]);
    const templateId =
      payload["template_id"] === null
        ? null
        : asOptionalString(payload["template_id"]);
    const askQuestions = asOptionalString(payload["ask_questions"]);
    const rejectRules = asOptionalString(payload["reject_rules"]);
    const villagerPrompt = asOptionalString(payload["villager_prompt"]);
    const villager = asOptionalVillagerPatch(payload["villager"]);
    let botEngine: BotEngineKind | "auto" = "auto";
    if (
      Object.prototype.hasOwnProperty.call(payload, "bot_engine") &&
      payload["bot_engine"] !== undefined &&
      payload["bot_engine"] !== null
    ) {
      if (typeof payload["bot_engine"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_engine": expected "auto", "local_oar", "cloud_api", or "builtin".',
        );
      }
      const rawEngine = payload["bot_engine"].trim();
      if (rawEngine.length === 0 || rawEngine === "auto") {
        botEngine = "auto";
      } else if (
        rawEngine === "local_oar" ||
        rawEngine === "cloud_api" ||
        rawEngine === "builtin"
      ) {
        botEngine = rawEngine;
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "bot_engine": "${rawEngine}". Expected "auto", "local_oar", "cloud_api", or "builtin".`,
        );
      }
    }
    const rawOar = asOptionalString(payload["oar_runtime_family"]);
    const oarRuntimeFamily: OarRuntimeFamily | null =
      rawOar === "antigravity" || rawOar === "claude" || rawOar === "codex"
        ? rawOar
        : null;
    const cloudProviderId =
      payload["cloud_provider_id"] === null
        ? null
        : asOptionalString(payload["cloud_provider_id"]);
    const cloudModel =
      payload["cloud_model"] === null
        ? null
        : asOptionalString(payload["cloud_model"]);
    const rawPerm = asOptionalString(payload["default_permission_profile"]);
    const defaultPermissionProfile: PlatformPermissionProfile | undefined =
      rawPerm === "managed_workspace" || rawPerm === "read_only_probe"
        ? rawPerm
        : undefined;
    const slashCommands = parseSlashCommands(payload["slash_commands"]);

    let liveRunnerAvailableOarFamily: OarRuntimeFamily | null = null;
    if (botEngine === "auto") {
      const { runnerOnline, inspections } = ctx.getLiveRuntimeInspections(
        me.actor_id,
      );
      if (runnerOnline) {
        const candidates: readonly {
          readonly family: OarRuntimeFamily;
          readonly connectorId: string;
        }[] = [
          { family: "antigravity", connectorId: "oar-antigravity-local" },
          { family: "claude", connectorId: "oar-claude-local" },
          { family: "codex", connectorId: "oar-codex-local" },
        ];
        for (const c of candidates) {
          const insp = inspections.find((i) => i.connector_id === c.connectorId);
          if (insp?.state === "available") {
            liveRunnerAvailableOarFamily = c.family;
            break;
          }
        }
      }
    }

    const bot = ctx.store.createBotActor({
      ownerActorId: me.actor_id,
      ...(rawHandle !== undefined ? { handle: rawHandle } : {}),
      displayName,
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(askQuestions !== undefined ? { askQuestions } : {}),
      ...(rejectRules !== undefined ? { rejectRules } : {}),
      botEngine,
      liveRunnerAvailableOarFamily,
      oarRuntimeFamily,
      ...(cloudProviderId !== undefined ? { cloudProviderId } : {}),
      ...(cloudModel !== undefined ? { cloudModel } : {}),
      ...(defaultPermissionProfile !== undefined
        ? { defaultPermissionProfile }
        : {}),
      ...(slashCommands !== undefined ? { slashCommands } : {}),
      ...(villagerPrompt !== undefined ? { villagerPrompt } : {}),
      ...(villager !== undefined ? { villager } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_created", actor: bot }),
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({
        reason: "bot_created",
        bot_handle: bot.handle,
        villager: bot.villager,
      }),
    });

    if (me.kind === "human") {
      ctx.events.publish({
        type: "onboarding.updated",
        actorHandle: me.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          action: "bot_adopted",
          state: ctx.store.getOnboardingState(me.actor_id),
          bot,
        }),
      });
    }

    return { status: 201, body: Object.freeze({ bot }) };
  }

  const botTestMatch = /^\/v1\/platform\/bots\/([^/]+)\/test$/.exec(pathname);
  if (method === "POST" && botTestMatch) {
    const handle = decodeSegment(botTestMatch[1]);
    const bot = ctx.store.resolveActorByHandle(handle);
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "@${handle}" not found.`,
      );
    }
    if (bot.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${bot.handle}" is not a Bot.`,
      );
    }
    const botOwnerActorId = ctx.store.getBotOwnerActorId(bot.actor_id);
    if (botOwnerActorId !== null && botOwnerActorId !== me.actor_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Only the owner of Bot "@${bot.handle}" can run connectivity tests on it.`,
      );
    }

    const engine: BotEngineKind = bot.bot_engine ?? "builtin";
    if (engine === "cloud_api") {
      const provider = bot.cloud_provider_id
        ? ctx.store.getCloudProviderSecretForActor(
            bot.cloud_provider_id,
            me.actor_id,
          )
        : ctx.store.getFirstConfiguredCloudProviderForActor(me.actor_id);
      if (!provider) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "cloud_api",
          bot_handle: bot.handle,
          state: "missing_provider",
          latency_ms: 0,
          model: bot.cloud_model,
          protocol: null,
          summary: "尚未绑定可用的云端模型供应商。",
          action_hint: "请前往「人脉&Bot → 模型与引擎」配置云端 API 供应商并保存密钥。",
        });
        return { status: 200, body: res };
      }

      const targetModel = bot.cloud_model || provider.default_model;
      const probe = await runCloudProviderConnectivityProbe({
        driver: ctx.cloudLlmDriver,
        protocol: provider.protocol,
        baseUrl: provider.base_url,
        defaultModel: targetModel,
        apiKey: provider.api_key,
      });
      const res: BotSelfTestResult = Object.freeze({
        ok: probe.ok,
        engine: "cloud_api",
        bot_handle: bot.handle,
        state: probe.state,
        latency_ms: probe.latency_ms,
        model: probe.model,
        protocol: probe.protocol,
        ...(probe.reply_preview !== undefined
          ? { reply_preview: probe.reply_preview }
          : {}),
        summary: probe.summary,
        action_hint: probe.ok
          ? null
          : probe.state === "missing_api_key"
            ? `请前往「人脉&Bot → 模型与引擎」为 ${provider.display_name} 填入 API Key 后再测。`
            : "请核对 Base URL、模型名称与 API Key 权限或网络连通性。",
      });
      return { status: 200, body: res };
    }

    if (engine === "local_oar") {
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const family = bot.oar_runtime_family ?? "antigravity";
      const connectorId = bot.connector_id ?? `oar-${family}-local`;

      if (!runnerStatus.runner_online) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "device_offline",
          latency_ms: 0,
          runtime_version: null,
          summary: "本机 Runner 守护进程当前未连接。",
          action_hint: "请启动本机 Runner 守护进程（pnpm start:runner）后重试。",
        });
        return { status: 200, body: res };
      }

      if (runnerStatus.paused) {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "paused_locally",
          latency_ms: 0,
          runtime_version: null,
          summary: "本机 Runner 在线但当前处于「暂停接单」状态。",
          action_hint: "点击左下角「本机 Runner」打开控制中心并点击「恢复接单」。",
        });
        return { status: 200, body: res };
      }

      const matched = runnerStatus.local_oar_runtimes.find(
        (item) => item.connector_id === connectorId,
      );
      const loginCmd = loginCommandHintForRuntime(family);

      if (matched?.state === "available") {
        const res: BotSelfTestResult = Object.freeze({
          ok: true,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "available",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `本机原生 ${family} CLI (${matched.runtime_version}) 已安装且完成认证就绪。`,
          action_hint: null,
        });
        return { status: 200, body: res };
      }

      if (matched?.state === "needs_login") {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "needs_login",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `检测到本机已安装 ${family} CLI (${matched.runtime_version})，但尚未完成账号认证登录。`,
          action_hint: `请在本机终端运行 \`${loginCmd}\` 完成登录后，打开左下角 Runner 控制中心点击「重新探测 CLI」。`,
        });
        return { status: 200, body: res };
      }

      if (matched?.state === "qualification_unsupported") {
        const res: BotSelfTestResult = Object.freeze({
          ok: false,
          engine: "local_oar",
          bot_handle: bot.handle,
          state: "qualification_unsupported",
          latency_ms: 0,
          runtime_version: matched.runtime_version,
          summary: `本机 ${family} CLI (${matched.runtime_version}) 尚未通过受控协议能力探测。`,
          action_hint: `请升级本机 ${family} CLI 至受支持版本后点击「重新探测 CLI」。`,
        });
        return { status: 200, body: res };
      }

      const res: BotSelfTestResult = Object.freeze({
        ok: false,
        engine: "local_oar",
        bot_handle: bot.handle,
        state: matched?.state ?? "disconnected",
        latency_ms: 0,
        runtime_version: matched?.runtime_version ?? null,
        summary: `本机未检测到可用的 ${family} CLI（${connectorId}）。`,
        action_hint: `请先在本机安装 ${family} CLI 并运行 \`${loginCmd}\`，随后点击「重新探测 CLI」。`,
      });
      return { status: 200, body: res };
    }

    const res: BotSelfTestResult = Object.freeze({
      ok: true,
      engine: "builtin",
      bot_handle: bot.handle,
      state: "available",
      latency_ms: 0,
      summary: "内置协作助手在线就绪。",
      action_hint: null,
    });
    return { status: 200, body: res };
  }

  const botPlaybookMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook$/.exec(pathname);
  if (method === "GET" && botPlaybookMatch) {
    const handle = decodeSegment(botPlaybookMatch[1]);
    const playbook = ctx.store.getBotPlaybook({
      botHandle: handle,
      viewerActorId: me.actor_id,
    });
    return { status: 200, body: playbook };
  }

  const botPlaybookRulesMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook\/rules$/.exec(pathname);
  if (method === "POST" && botPlaybookRulesMatch) {
    const handle = decodeSegment(botPlaybookRulesMatch[1]);
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["rule_kind"]);
    if (!isValidBotMemoryRuleKind(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "rule_kind": expected must_ask, pitfall_avoid, faq_answer, or praise_pattern.',
      );
    }
    const ruleText = asOptionalString(payload["rule_text"]) ?? "";
    const sourceSessionId =
      payload["source_session_id"] === null
        ? null
        : asOptionalString(payload["source_session_id"]);

    const res = ctx.store.addBotPlaybookRule({
      botHandle: handle,
      viewerActorId: me.actor_id,
      ruleKind: rawKind as BotMemoryRuleKind,
      ruleText,
      ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
    });

    const playbookBotOwnerId = ctx.store.getBotOwnerActorId(res.bot.actor_id);
    const playbookTargetActorIds = Object.freeze(
      Array.from(
        new Set(
          playbookBotOwnerId
            ? [me.actor_id, playbookBotOwnerId]
            : [me.actor_id],
        ),
      ),
    );
    const tail = res.bot.villager?.catchphrase ?? "";
    ctx.campActivityTracker?.setBotActivity({
      botActorId: res.bot.actor_id,
      botHandle: res.bot.handle,
      zone: inferPreferredWorkZoneForBot({
        handle: res.bot.handle,
        templateId: res.bot.bot_template_id,
        roleTitle: res.bot.role_title,
      }),
      activityKind: "celebrating",
      bubbleText: `记住啦！「${res.rule.rule_text.slice(0, 26)}」已写进《避坑小本本》✨ ${tail}`.trim(),
      ttlMs: 22_000,
      reason: "playbook_rule_added",
      targetActorIds: playbookTargetActorIds,
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: playbookTargetActorIds,
      payload: Object.freeze({
        reason: "playbook_rule_added",
        bot_handle: res.bot.handle,
        rule: res.rule,
        mastery: res.mastery,
        prosperity: res.prosperity,
      }),
    });

    return {
      status: 201,
      body: Object.freeze({
        rule: res.rule,
        mastery: res.mastery,
        prosperity: res.prosperity,
      }),
    };
  }

  const botPlaybookRuleDeleteMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/playbook\/rules\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && botPlaybookRuleDeleteMatch) {
    const handle = decodeSegment(botPlaybookRuleDeleteMatch[1]);
    const memoryId = decodeSegment(botPlaybookRuleDeleteMatch[2]);
    const res = ctx.store.deleteBotPlaybookRule({
      botHandle: handle,
      memoryId,
      viewerActorId: me.actor_id,
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "playbook_rule_deleted",
        bot_handle: res.bot_handle,
        memory_id: res.memory_id,
        mastery: res.mastery,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({
        deleted: true,
        memory_id: res.memory_id,
        mastery: res.mastery,
      }),
    };
  }

  const botVillagerMatch =
    /^\/v1\/platform\/bots\/([^/]+)\/villager$/.exec(pathname);
  if (method === "PATCH" && botVillagerMatch) {
    const handle = decodeSegment(botVillagerMatch[1]);
    const payload = asObject(req.body);
    const prompt = asOptionalString(payload["prompt"]);
    const nestedPatch =
      asOptionalVillagerPatch(payload["patch"]) ??
      asOptionalVillagerPatch(payload["villager"]);
    const topLevelPatchKeys = [
      "species",
      "hat",
      "outfit",
      "prop",
      "primary_color",
      "outfit_color",
      "personality_zh",
      "catchphrase",
      "custom_prompt",
    ] as const;
    const inlinePatch: Record<string, unknown> = {};
    for (const key of topLevelPatchKeys) {
      if (payload[key] !== undefined) {
        inlinePatch[key] = payload[key];
      }
    }
    const mergedPatch: Partial<VillagerAvatarSpec> | undefined =
      nestedPatch || Object.keys(inlinePatch).length > 0
        ? ({
            ...inlinePatch,
            ...(nestedPatch ?? {}),
          } as Partial<VillagerAvatarSpec>)
        : undefined;

    const bot = ctx.store.updateBotVillager(handle, {
      actorId: me.actor_id,
      ...(prompt !== undefined ? { prompt } : {}),
      ...(mergedPatch !== undefined ? { patch: mergedPatch } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_updated", actor: bot }),
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: bot.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "villager_updated",
        bot_handle: bot.handle,
        villager: bot.villager,
      }),
    });

    return {
      status: 200,
      body: Object.freeze({ bot, villager: bot.villager }),
    };
  }

  const botPatchMatch = /^\/v1\/platform\/bots\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && botPatchMatch) {
    const handle = decodeSegment(botPatchMatch[1]);
    const deleted = ctx.store.deleteBotActor(handle, me.actor_id);
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        action: "bot_deleted",
        deleted_bot_id: deleted.deleted_bot_id,
        handle: deleted.handle,
      }),
    });
    return {
      status: 200,
      body: deleted,
    };
  }

  if (method === "PATCH" && botPatchMatch) {
    const handle = decodeSegment(botPatchMatch[1]);
    const payload = asObject(req.body);
    const displayName = asOptionalString(payload["display_name"]);
    const bio = asOptionalString(payload["bio"]);
    const roleTitle = asOptionalString(payload["role_title"]);
    const avatarHue = asOptionalNumber(payload["avatar_hue"]);
    const avatarEmoji = asOptionalString(payload["avatar_emoji"]);
    const systemPrompt = asOptionalString(payload["system_prompt"]);
    let botEngine: BotEngineKind | undefined;
    if (
      Object.prototype.hasOwnProperty.call(payload, "bot_engine") &&
      payload["bot_engine"] !== undefined &&
      payload["bot_engine"] !== null
    ) {
      if (typeof payload["bot_engine"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid "bot_engine": expected "local_oar", "cloud_api", or "builtin".',
        );
      }
      const rawEngine = payload["bot_engine"].trim();
      if (
        rawEngine === "local_oar" ||
        rawEngine === "cloud_api" ||
        rawEngine === "builtin"
      ) {
        botEngine = rawEngine;
      } else {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Invalid "bot_engine": "${rawEngine}". Expected "local_oar", "cloud_api", or "builtin".`,
        );
      }
    }
    const rawOar = payload["oar_runtime_family"];
    const oarRuntimeFamily: OarRuntimeFamily | null | undefined =
      rawOar === null
        ? null
        : rawOar === "antigravity" || rawOar === "claude" || rawOar === "codex"
          ? rawOar
          : undefined;
    const cloudProviderId =
      payload["cloud_provider_id"] === null
        ? null
        : asOptionalString(payload["cloud_provider_id"]);
    const cloudModel =
      payload["cloud_model"] === null
        ? null
        : asOptionalString(payload["cloud_model"]);
    const rawPerm = asOptionalString(payload["default_permission_profile"]);
    const defaultPermissionProfile: PlatformPermissionProfile | undefined =
      rawPerm === "managed_workspace" || rawPerm === "read_only_probe"
        ? rawPerm
        : undefined;
    const slashCommands = parseSlashCommands(payload["slash_commands"]);
    const templateId =
      payload["template_id"] === null
        ? null
        : asOptionalString(payload["template_id"]);
    const askQuestions = asOptionalString(payload["ask_questions"]);
    const rejectRules = asOptionalString(payload["reject_rules"]);
    const villagerPrompt = asOptionalString(payload["villager_prompt"]);
    const villager = asOptionalVillagerPatch(payload["villager"]);

    const bot = ctx.store.updateBotActor(handle, {
      actorId: me.actor_id,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(bio !== undefined ? { bio } : {}),
      ...(roleTitle !== undefined ? { roleTitle } : {}),
      ...(avatarHue !== undefined ? { avatarHue } : {}),
      ...(avatarEmoji !== undefined ? { avatarEmoji } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(askQuestions !== undefined ? { askQuestions } : {}),
      ...(rejectRules !== undefined ? { rejectRules } : {}),
      ...(botEngine !== undefined ? { botEngine } : {}),
      ...(oarRuntimeFamily !== undefined ? { oarRuntimeFamily } : {}),
      ...(cloudProviderId !== undefined ? { cloudProviderId } : {}),
      ...(cloudModel !== undefined ? { cloudModel } : {}),
      ...(defaultPermissionProfile !== undefined
        ? { defaultPermissionProfile }
        : {}),
      ...(slashCommands !== undefined ? { slashCommands } : {}),
      ...(villagerPrompt !== undefined ? { villagerPrompt } : {}),
      ...(villager !== undefined ? { villager } : {}),
    });

    ctx.events.publish({
      type: "profile.updated",
      actorHandle: bot.handle,
      targetActorIds: null,
      payload: Object.freeze({ kind: "bot_updated", actor: bot }),
    });
    if (villagerPrompt !== undefined || villager !== undefined) {
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: bot.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "villager_updated",
          bot_handle: bot.handle,
          villager: bot.villager,
        }),
      });
    }

    return { status: 200, body: Object.freeze({ bot }) };
  }

  // ─── Cozy Camp Village Island API (`TASK-V11-STEP1`) ─────────────────────

  if (method === "GET" && pathname === "/v1/platform/camp/overview") {
    const threadId = searchParams.get("thread_id")?.trim() || null;
    const overview = ctx.store.getCampOverview({
      viewerActorId: me.actor_id,
      threadId,
      activityTracker: ctx.campActivityTracker ?? null,
    });
    return { status: 200, body: overview };
  }

  if (method === "POST" && pathname === "/v1/platform/camp/avatar/generate") {
    const payload = asObject(req.body);
    const prompt = asOptionalString(payload["prompt"]) ?? "";
    const displayName = asOptionalString(payload["display_name"]);
    const templateId =
      payload["template_id"] === null
        ? null
        : asOptionalString(payload["template_id"]);
    const seedKey = asOptionalString(payload["seed_key"]);

    const villager = generateVillagerSpecFromPrompt({
      prompt,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(templateId !== undefined ? { templateId } : {}),
      ...(seedKey !== undefined ? { seedKey } : {}),
    });

    return {
      status: 200,
      body: Object.freeze({
        villager,
        spec: villager,
        catalog: CAMP_VILLAGER_CUSTOMIZATION_CATALOG,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/camp/dispatch-demo") {
    const payload = asObject(req.body);
    const rawBotHandle = (asOptionalString(payload["bot_handle"]) ?? "")
      .trim()
      .replace(/^@+/, "");
    if (rawBotHandle.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "bot_handle is required to dispatch a camp villager.",
      );
    }

    const bot = ctx.store.resolveActorByHandle(rawBotHandle);
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "@${rawBotHandle}" not found.`,
      );
    }
    if (bot.kind !== "bot") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Account "@${bot.handle}" is not a Bot villager.`,
      );
    }
    const seededShowcaseHandles = new Set(["laozhang_hr", "suqing_desk"]);
    if (
      bot.owner_handle &&
      bot.owner_handle !== me.handle &&
      !seededShowcaseHandles.has(bot.handle)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You cannot dispatch another user's Bot "@${bot.handle}".`,
      );
    }

    const rawZone = payload["zone"];
    const validDemoActivities = new Set<CampActivityKind>([
      "screening",
      "negotiating",
      "researching",
      "creating",
      "coding",
    ]);
    const rawActivity = asOptionalString(payload["activity_kind"]);
    const requestedActivity: CampActivityKind | undefined =
      rawActivity && validDemoActivities.has(rawActivity as CampActivityKind)
        ? (rawActivity as CampActivityKind)
        : undefined;

    let targetZone: CampZoneId;
    let targetActivityKind: CampActivityKind;
    if (isValidCampZone(rawZone)) {
      targetZone = rawZone;
      targetActivityKind =
        requestedActivity ?? defaultActivityKindForZone(targetZone);
    } else if (requestedActivity) {
      targetActivityKind = requestedActivity;
      targetZone = defaultZoneForActivityKind(requestedActivity);
    } else {
      targetZone = inferPreferredWorkZoneForBot({
        handle: bot.handle,
        templateId: bot.bot_template_id,
        roleTitle: bot.role_title,
      });
      targetActivityKind = defaultActivityKindForZone(targetZone);
    }

    const zoneLabel = CAMP_ZONE_LABELS[targetZone];
    const tail = bot.villager?.catchphrase ?? "";
    const demoBubbles: Readonly<Record<CampZoneId, string>> = {
      tea_patio: `泡好热茶在初筛接待驿站演练接待初筛啦！${tail}`,
      round_table: `正和伙伴在圆桌洽谈茶寮核对方案要点！${tail}`,
      oak_library: `正在资料阅览书屋翻阅资料、提炼重点笔记！${tail}`,
      easel_deck: `正在灵感创意花房构思好文案与创意策划！${tail}`,
      craft_workshop: `正在造物研发工坊专心编写代码、打磨作品！${tail}`,
      campfire_lawn: `在中央篝火广场转了一圈向主理人挥挥手！${tail}`,
    };

    let partnerBot: PublicActorView | null = null;
    let activity = {
      zone: targetZone,
      zone_label_zh: zoneLabel,
      activity_kind: targetActivityKind,
      bubble_text: demoBubbles[targetZone].trim(),
      partner_bot_handle: null as string | null,
      active_thread_id: null as string | null,
      updated_at: new Date().toISOString(),
    };

    if (ctx.campActivityTracker) {
      if (targetZone === "round_table") {
        const candidates = ctx.store
          .listBotActors()
          .filter((b) => b.actor_id !== bot.actor_id);
        partnerBot =
          candidates.find((b) => b.handle === "screening_helper") ??
          candidates.find((b) => b.handle === "guide") ??
          candidates.find((b) => b.handle === "agy_reviewer") ??
          candidates[0] ??
          null;
        if (partnerBot) {
          const pair = ctx.campActivityTracker.setRoundTablePair({
            primaryBot: {
              actor_id: bot.actor_id,
              handle: bot.handle,
              catchphrase: tail,
            },
            reviewerBot: {
              actor_id: partnerBot.actor_id,
              handle: partnerBot.handle,
              catchphrase: partnerBot.villager?.catchphrase ?? "",
            },
            activityKind: "negotiating",
            activeThreadId: null,
            taskTitle: "工坊协同演练",
            ttlMs: 20_000,
          });
          activity = pair.primary;
        } else {
          activity = ctx.campActivityTracker.setBotActivity({
            botActorId: bot.actor_id,
            botHandle: bot.handle,
            zone: targetZone,
            activityKind: targetActivityKind,
            bubbleText: demoBubbles[targetZone],
            ttlMs: 15_000,
            reason: "dispatch_demo",
          });
        }
      } else {
        activity = ctx.campActivityTracker.setBotActivity({
          botActorId: bot.actor_id,
          botHandle: bot.handle,
          zone: targetZone,
          activityKind: targetActivityKind,
          bubbleText: demoBubbles[targetZone],
          ttlMs: 15_000,
          reason: "dispatch_demo",
        });
      }
    }

    const patrol = ctx.store.createCampPatrolHarvest({
      ownerActorId: me.actor_id,
      botActorId: bot.actor_id,
      botDisplayName: bot.display_name,
      zone: targetZone,
    });
    if (patrol.harvest) {
      ctx.events.publish({
        type: "camp.updated",
        actorHandle: bot.handle,
        targetActorIds: Object.freeze([me.actor_id]),
        payload: Object.freeze({
          reason: "harvest_created",
          bot_handle: bot.handle,
          harvest: patrol.harvest,
        }),
      });
    }

    const prosperity = ctx.store.getCampProsperity(me.actor_id);
    const feedbackMessage =
      targetZone === "round_table" && partnerBot
        ? patrol.harvest
          ? `${bot.display_name}拉上${partnerBot.display_name}围坐「${zoneLabel}」洽谈啦，顺手点亮一枚 🍎 工坊巡礼成果（+5 ✨ 工坊星火）！`
          : `${bot.display_name}拉上${partnerBot.display_name}围坐「${zoneLabel}」热烈讨论起来啦！（刚收获过星火，歇一会儿再来收集～）`
        : patrol.harvest
          ? `${bot.display_name}欢快地跑到「${zoneLabel}」干活啦，顺手点亮一枚 🍎 工坊巡礼成果（+5 ✨ 工坊星火）！`
          : `${bot.display_name}立刻跑到「${zoneLabel}」干劲满满地忙碌起来啦！（刚收获过星火，歇一会儿再来收集～）`;

    return {
      status: 200,
      body: Object.freeze({
        bot,
        partner_bot: partnerBot,
        activity,
        harvest: patrol.harvest,
        harvest_cooldown: patrol.rateLimited,
        feedback_message: feedbackMessage,
        prosperity,
      }),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/camp/harvests/collect-all"
  ) {
    const result = ctx.store.collectAllCampHarvests(me.actor_id);
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "harvest_collected",
        collected_count: result.collected_count,
        leaves_gained: result.leaves_gained,
        prosperity: result.prosperity,
      }),
    });
    return { status: 200, body: result };
  }

  const harvestCollectMatch =
    /^\/v1\/platform\/camp\/harvests\/([^/]+)\/collect$/.exec(pathname);
  if (method === "POST" && harvestCollectMatch) {
    const harvestId = decodeSegment(harvestCollectMatch[1]);
    const result = ctx.store.collectCampHarvest({
      harvestId,
      actorId: me.actor_id,
    });
    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "harvest_collected",
        harvest: result.harvest,
        leaves_gained: result.leaves_gained,
        prosperity: result.prosperity,
      }),
    });
    return { status: 200, body: result };
  }

  // ─── v1.3 Retention Flywheel: Escalations, Morning Briefing & Visit Mode ──

  const escalationResolveMatch =
    /^\/v1\/platform\/camp\/escalations\/([^/]+)\/resolve$/.exec(pathname);
  if (method === "POST" && escalationResolveMatch) {
    const escalationId = decodeSegment(escalationResolveMatch[1]);
    const payload = asObject(req.body);
    const chosenAnswer = asOptionalString(payload["chosen_answer"]) ?? "";
    const saveToPlaybook =
      typeof payload["save_to_playbook"] === "boolean"
        ? payload["save_to_playbook"]
        : true;

    const result = ctx.store.resolveCampEscalation({
      escalationId,
      viewerActorId: me.actor_id,
      chosenAnswer,
      saveToPlaybook,
    });

    ctx.campActivityTracker?.setBotActivity({
      botActorId: result.escalation.bot_actor_id,
      botHandle: result.escalation.bot_handle,
      zone: "tea_patio",
      activityKind: "celebrating",
      bubbleText: `记住啦！「${result.escalation.chosen_answer ?? chosenAnswer}」已写进避坑小本本 ✨`,
      ttlMs: 25_000,
      reason: "escalation_resolved",
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "escalation_resolved",
        bot_handle: result.escalation.bot_handle,
        escalation: result.escalation,
        created_rule: result.created_rule,
        mastery: result.mastery,
        prosperity: result.prosperity,
      }),
    });

    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/camp/morning-briefing") {
    const briefing = ctx.store.getCampMorningBriefing(me.actor_id);
    return { status: 200, body: briefing };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/camp/morning-briefing/claim"
  ) {
    const payload =
      req.body !== undefined && req.body !== null ? asObject(req.body) : {};
    const collectAllParcels =
      typeof payload["collect_all_parcels"] === "boolean"
        ? payload["collect_all_parcels"]
        : true;

    const result = ctx.store.claimCampMorningBriefing({
      viewerActorId: me.actor_id,
      collectAllParcels,
    });

    ctx.events.publish({
      type: "camp.updated",
      actorHandle: me.handle,
      targetActorIds: Object.freeze([me.actor_id]),
      payload: Object.freeze({
        reason: "morning_briefing_claimed",
        claimed_now: result.claimed_now,
        sparks_gained: result.sparks_gained,
        prosperity: result.prosperity,
      }),
    });

    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/camp/featured-hosts") {
    const items = ctx.store.listCampFeaturedHosts(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  const campVisitGreetMatch =
    /^\/v1\/platform\/camp\/visit\/([^/]+)\/greet$/.exec(pathname);
  if (method === "POST" && campVisitGreetMatch) {
    const hostHandle = decodeSegment(campVisitGreetMatch[1]);
    const payload = asObject(req.body);
    const message = (asOptionalString(payload["message"]) ?? "").trim();
    if (message.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "message 不能为空，请输入想对营地迎宾助理说的话。",
      );
    }
    const requestedPostId = asOptionalString(payload["post_id"])?.trim() || null;

    const target = ctx.store.resolveCampVisitTarget(hostHandle);
    const isSelf = target.host.actor_id === me.actor_id;

    let selectedScreeningPostId: string | null = null;
    if (requestedPostId) {
      const post = ctx.store.getSocialPostById(requestedPostId, me.actor_id);
      if (!post) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Post "${requestedPostId}" not found.`,
        );
      }
      if (post.author.actor_id !== target.host.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Post "${requestedPostId}" does not belong to "@${target.host.handle}".`,
        );
      }
      if (!isSelf && post.screening?.enabled) {
        selectedScreeningPostId = post.post_id;
      }
    } else if (!isSelf) {
      const latestPost = ctx.store.getLatestScreeningPostForHost(
        target.host.actor_id,
      );
      if (latestPost) {
        selectedScreeningPostId = latestPost.post_id;
      }
    }

    if (selectedScreeningPostId) {
      const res = ctx.store.inquireSocialPost({
        postId: selectedScreeningPostId,
        applicantActorId: me.actor_id,
        initialMessage: message,
      });

      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: res.session ? "screening_created" : "created",
          }),
        });
        if (res.welcomeMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: res.welcomeMessage.sender.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.welcomeMessage,
            }),
          });
        }
        if (res.session) {
          ctx.events.publish({
            type: "screening.session.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              action: "created",
              session: res.session,
            }),
          });
          const asstBot = res.session.assistant_bot;
          ctx.campActivityTracker?.setBotActivity({
            botActorId: asstBot.actor_id,
            botHandle: asstBot.handle,
            zone: "tea_patio",
            activityKind: "screening",
            bubbleText: `正在初筛接待驿站热情接待串门来客 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
            activeThreadId: res.thread.thread_id,
            ttlMs: 30_000,
            reason: "screening_created",
          });
        }
      }

      if (res.initialMessageRecord) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.initialMessageRecord,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            last_message_seq: res.initialMessageRecord.seq,
            last_message_at: res.initialMessageRecord.created_at,
            reason: "new_message",
          }),
        });
        ctx.orchestrator?.onHumanThreadMessage({
          threadId: res.thread.thread_id,
          message: res.initialMessageRecord,
        });
      }

      const greetResult: CampVisitGreetResult = Object.freeze({
        thread_id: res.thread.thread_id,
        session_id: res.session?.session_id ?? null,
        reception_bot_handle:
          res.session?.assistant_bot.handle ?? target.receptionBot.handle,
        mode: "post_screening" as CampVisitGreetMode,
      });
      return { status: 200, body: greetResult };
    }

    if (!isSelf && target.host.gatekeeper_enabled === 1) {
      const res = ctx.store.inquireUserProfile({
        targetHandle: target.host.handle,
        applicantActorId: me.actor_id,
        initialMessage: message,
      });

      if (res.created) {
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            thread_kind: res.thread.thread_kind,
            reason: res.session ? "screening_created" : "created",
          }),
        });
        if (res.welcomeMessage) {
          ctx.events.publish({
            type: "im.message.created",
            actorHandle: res.welcomeMessage.sender.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              thread_id: res.thread.thread_id,
              message: res.welcomeMessage,
            }),
          });
        }
        if (res.session) {
          ctx.events.publish({
            type: "screening.session.updated",
            actorHandle: me.handle,
            targetActorIds: res.memberActorIds,
            payload: Object.freeze({
              action: "created",
              session: res.session,
            }),
          });
          const asstBot = res.session.assistant_bot;
          ctx.campActivityTracker?.setBotActivity({
            botActorId: asstBot.actor_id,
            botHandle: asstBot.handle,
            zone: "tea_patio",
            activityKind: "screening",
            bubbleText: `正在初筛接待驿站热情接待串门来客 ${res.session.applicant.display_name} ${asstBot.villager?.catchphrase ?? ""}`.trim(),
            activeThreadId: res.thread.thread_id,
            ttlMs: 30_000,
            reason: "screening_created",
          });
        }
      }

      if (res.initialMessageRecord) {
        ctx.events.publish({
          type: "im.message.created",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            message: res.initialMessageRecord,
          }),
        });
        ctx.events.publish({
          type: "im.thread.updated",
          actorHandle: me.handle,
          targetActorIds: res.memberActorIds,
          payload: Object.freeze({
            thread_id: res.thread.thread_id,
            last_message_seq: res.initialMessageRecord.seq,
            last_message_at: res.initialMessageRecord.created_at,
            reason: "new_message",
          }),
        });
        ctx.orchestrator?.onHumanThreadMessage({
          threadId: res.thread.thread_id,
          message: res.initialMessageRecord,
        });
      }

      const greetResult: CampVisitGreetResult = Object.freeze({
        thread_id: res.thread.thread_id,
        session_id: res.session?.session_id ?? null,
        reception_bot_handle:
          res.session?.assistant_bot.handle ?? target.receptionBot.handle,
        mode: "profile_screening" as CampVisitGreetMode,
      });
      return { status: 200, body: greetResult };
    }

    // Fallback: direct chat with the host's reception bot (`bot_dm`)
    const dm = ctx.store.createOrGetDirectThread(
      me.actor_id,
      target.receptionBot.handle,
    );
    if (dm.created) {
      ctx.events.publish({
        type: "im.thread.updated",
        actorHandle: me.handle,
        targetActorIds: dm.memberActorIds,
        payload: Object.freeze({
          thread_id: dm.thread.thread_id,
          thread_kind: dm.thread.thread_kind,
          reason: "created",
        }),
      });
    }
    const sent = ctx.store.sendMessage({
      threadId: dm.thread.thread_id,
      senderActorId: me.actor_id,
      body: message,
    });
    ctx.events.publish({
      type: "im.message.created",
      actorHandle: me.handle,
      targetActorIds: sent.memberActorIds,
      payload: Object.freeze({
        thread_id: dm.thread.thread_id,
        message: sent.message,
      }),
    });
    ctx.events.publish({
      type: "im.thread.updated",
      actorHandle: me.handle,
      targetActorIds: sent.memberActorIds,
      payload: Object.freeze({
        thread_id: dm.thread.thread_id,
        last_message_seq: sent.message.seq,
        last_message_at: sent.message.created_at,
        reason: "new_message",
      }),
    });
    ctx.orchestrator?.onHumanThreadMessage({
      threadId: dm.thread.thread_id,
      message: sent.message,
    });

    const greetResult: CampVisitGreetResult = Object.freeze({
      thread_id: dm.thread.thread_id,
      session_id: null,
      reception_bot_handle: target.receptionBot.handle,
      mode: "bot_dm" as CampVisitGreetMode,
    });
    return { status: 200, body: greetResult };
  }

  const campVisitMatch = /^\/v1\/platform\/camp\/visit\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && campVisitMatch) {
    const hostHandle = decodeSegment(campVisitMatch[1]);
    const visitOverview = ctx.store.getCampVisitOverview({
      hostHandle,
      viewerActorId: me.actor_id,
    });
    return { status: 200, body: visitOverview };
  }

  // ─── BC05 & BC06: Resource-Domain, Billing Attribution, Versioned Approvals,
  //     Idempotency Ledger, Truthful Stop, Monotonic Lease & Reconcile Routes ──

  const parseArtifactFiles = (
    raw: unknown,
  ): readonly BcArtifactFileEntry[] => {
    if (!Array.isArray(raw)) {
      return Object.freeze([]);
    }
    const out: BcArtifactFileEntry[] = [];
    for (const item of raw) {
      if (item === null || typeof item !== "object") {
        continue;
      }
      const obj = item as Record<string, unknown>;
      const rel = asOptionalString(obj["relative_path"])?.trim() ?? "";
      const sha = asOptionalString(obj["content_sha256"])?.trim() ?? "";
      const bytes = asOptionalNumber(obj["byte_length"]) ?? 0;
      const summary = asOptionalString(obj["summary"]);
      if (rel.length === 0 || sha.length === 0) {
        continue;
      }
      out.push(
        Object.freeze({
          relative_path: rel,
          content_sha256: sha,
          byte_length: Math.max(0, Math.floor(bytes)),
          ...(summary !== undefined ? { summary } : {}),
        }),
      );
    }
    return Object.freeze(out);
  };

  if (method === "POST" && pathname === "/v1/platform/ledger/billing-accounts") {
    const payload = asObject(req.body);
    const rawKind = payload["account_kind"];
    if (!isValidResourceDomain(rawKind)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'account_kind must be "personal" or "team".',
      );
    }
    const displayName = asOptionalString(payload["display_name"]) ?? "";
    const domainSpaceId = asOptionalString(payload["domain_space_id"]);
    const billingAccountId = asOptionalString(payload["billing_account_id"]);
    const rawStatus = payload["status"];
    const status: BcBillingAccountStatus | undefined =
      rawStatus === "active" ||
      rawStatus === "suspended" ||
      rawStatus === "quota_exhausted"
        ? rawStatus
        : undefined;
    const quotaLimitUnits =
      payload["quota_limit_units"] === null
        ? null
        : asOptionalNumber(payload["quota_limit_units"]);

    const account = ctx.store.ledger.createBillingAccount({
      ...(billingAccountId !== undefined ? { billingAccountId } : {}),
      accountKind: rawKind,
      ...(domainSpaceId !== undefined ? { domainSpaceId } : {}),
      ownerActorId: me.actor_id,
      displayName,
      ...(status !== undefined ? { status } : {}),
      ...(quotaLimitUnits !== undefined ? { quotaLimitUnits } : {}),
    });
    return { status: 201, body: Object.freeze({ billing_account: account }) };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/billing-accounts") {
    const items = ctx.store.ledger.listBillingAccountsForActor(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  const ledgerBillMembersMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/members$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerBillMembersMatch) {
    const accountId = decodeSegment(ledgerBillMembersMatch[1]);
    const payload = asObject(req.body);
    const rawTarget =
      asOptionalString(payload["actor_id"])?.trim() ||
      asOptionalString(payload["actor_handle"])?.trim() ||
      "";
    const targetActor =
      ctx.store.resolveActorByHandle(rawTarget.replace(/^@+/, "")) ??
      (rawTarget.startsWith("act_") ? { actor_id: rawTarget } : null);
    if (!targetActor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target actor "${rawTarget}" not found.`,
      );
    }
    const rawRole = payload["role"];
    const role: BcBillingMemberRole =
      rawRole === "owner" || rawRole === "payer" || rawRole === "viewer"
        ? rawRole
        : "payer";
    const canCharge = payload["can_charge"] === true;

    const member = ctx.store.ledger.setBillingAccountMember({
      billingAccountId: accountId,
      granterActorId: me.actor_id,
      targetActorId: targetActor.actor_id,
      role,
      canCharge,
    });
    return { status: 200, body: Object.freeze({ member }) };
  }

  const ledgerBillMemberDelMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/members\/([^/]+)$/.exec(
      pathname,
    );
  if (method === "DELETE" && ledgerBillMemberDelMatch) {
    const accountId = decodeSegment(ledgerBillMemberDelMatch[1]);
    const targetRef = decodeSegment(ledgerBillMemberDelMatch[2]);
    const resolvedTarget =
      ctx.store.resolveActorByHandle(targetRef.replace(/^@+/, "")) ??
      (targetRef.startsWith("act_") ? { actor_id: targetRef } : null);
    if (!resolvedTarget) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target actor "${targetRef}" not found.`,
      );
    }
    const member = ctx.store.ledger.revokeBillingAccountMember({
      billingAccountId: accountId,
      revokerActorId: me.actor_id,
      targetActorId: resolvedTarget.actor_id,
    });
    return { status: 200, body: Object.freeze({ member }) };
  }

  const ledgerBillQuotaMatch =
    /^\/v1\/platform\/ledger\/billing-accounts\/([^/]+)\/quota$/.exec(
      pathname,
    );
  if (method === "PATCH" && ledgerBillQuotaMatch) {
    const accountId = decodeSegment(ledgerBillQuotaMatch[1]);
    const payload = asObject(req.body);
    const rawStatus = payload["status"];
    const status: BcBillingAccountStatus | undefined =
      rawStatus === "active" ||
      rawStatus === "suspended" ||
      rawStatus === "quota_exhausted"
        ? rawStatus
        : undefined;
    const quotaLimitUnits =
      payload["quota_limit_units"] === null
        ? null
        : asOptionalNumber(payload["quota_limit_units"]);
    const usedUnits = asOptionalNumber(payload["used_units"]);
    const updated = ctx.store.ledger.updateBillingAccountQuota({
      billingAccountId: accountId,
      actorId: me.actor_id,
      isAdmin: ctx.store.isServerAdminActor(me.actor_id),
      ...(status !== undefined ? { status } : {}),
      ...(quotaLimitUnits !== undefined ? { quotaLimitUnits } : {}),
      ...(usedUnits !== undefined ? { usedUnits } : {}),
    });
    return { status: 200, body: Object.freeze({ billing_account: updated }) };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/devices") {
    const payload = asObject(req.body);
    const deviceId = asOptionalString(payload["device_id"]) ?? "";
    const label = asOptionalString(payload["label"]);
    const device = ctx.store.ledger.registerPersonalDevice({
      deviceId,
      ownerActorId: me.actor_id,
      ...(label !== undefined ? { label } : {}),
    });
    return { status: 201, body: Object.freeze({ device }) };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/grants") {
    const payload = asObject(req.body);
    const rawKind = payload["resource_kind"];
    if (
      rawKind !== "thread" &&
      rawKind !== "upload" &&
      rawKind !== "task" &&
      rawKind !== "artifact" &&
      rawKind !== "share_link"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_kind must be one of "thread", "upload", "task", "artifact", "share_link".',
      );
    }
    const resourceId = asOptionalString(payload["resource_id"])?.trim() ?? "";
    if (resourceId.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Grant creation requires non-empty "resource_id".',
      );
    }
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      `personal:${me.actor_id}`;
    const rawScope = payload["scope"];
    const scope: BcDomainGrantScope =
      rawScope === "read" || rawScope === "comment" || rawScope === "execute"
        ? rawScope
        : "read";
    const granteeRef =
      asOptionalString(payload["grantee_actor_id"])?.trim() ||
      asOptionalString(payload["grantee_handle"])?.trim() ||
      null;
    const granteeActor =
      granteeRef !== null
        ? (ctx.store.resolveActorByHandle(granteeRef.replace(/^@+/, "")) ??
          (granteeRef.startsWith("act_") ? { actor_id: granteeRef } : null))
        : null;
    const rawShareToken = asOptionalString(payload["share_token"]) ?? null;
    const grant = ctx.store.ledger.createDomainAccessGrant({
      resourceKind: rawKind as BcDomainGrantResourceKind,
      resourceId,
      domainSpaceId,
      granteeActorId: granteeActor?.actor_id ?? null,
      grantedByActorId: me.actor_id,
      scope,
      rawShareToken,
    });
    return { status: 201, body: Object.freeze({ grant }) };
  }

  const ledgerGrantRevokeMatch =
    /^\/v1\/platform\/ledger\/grants\/([^/]+)\/revoke$/.exec(pathname);
  if (method === "POST" && ledgerGrantRevokeMatch) {
    // Always allowed even if billing account is quota_exhausted!
    const grantId = decodeSegment(ledgerGrantRevokeMatch[1]);
    const payload = asObject(req.body);
    const reason = asOptionalString(payload["reason"]);
    const grant = ctx.store.ledger.revokeDomainAccessGrant({
      grantId,
      revokerActorId: me.actor_id,
      ...(reason !== undefined ? { reason } : {}),
    });
    return { status: 200, body: Object.freeze({ grant }) };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/export") {
    // BC05 Invariant: Personal data export is ALWAYS allowed even when quota is exhausted!
    const bundle = ctx.store.exportPersonalDataForActor(me.actor_id);
    return { status: 200, body: bundle };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/tasks") {
    const payload = asObject(req.body);
    const title = (asOptionalString(payload["title"]) ?? "").trim();
    const goal = (asOptionalString(payload["goal"]) ?? title).trim();
    const rawDomain = payload["resource_domain"];
    if (!isValidResourceDomain(rawDomain)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_domain must be "personal" or "team".',
      );
    }
    const rawBillingMode = payload["billing_mode"];
    if (!isValidBillingMode(rawBillingMode)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'billing_mode must be one of "not_applicable", "no_platform_charge", "external_unobserved", "platform_metered".',
      );
    }
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    const messageId = asOptionalString(payload["message_id"])?.trim() || null;
    const domainSpaceId =
      asOptionalString(payload["domain_space_id"])?.trim() ||
      (rawDomain === "personal"
        ? `personal:${me.actor_id}`
        : `team:${threadId ?? "unassigned"}`);
    const executorRef =
      asOptionalString(payload["executor_actor_id"])?.trim() ||
      asOptionalString(payload["executor_handle"])?.trim() ||
      me.handle;
    const resolvedExecutor =
      ctx.store.resolveActorByHandle(executorRef.replace(/^@+/, "")) ??
      (executorRef.startsWith("act_") ? { actor_id: executorRef } : null);
    if (!resolvedExecutor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Executor actor "${executorRef}" not found.`,
      );
    }

    // Check personal cloud provider ownership if cloud_provider_id is provided
    const cloudProviderId =
      asOptionalString(payload["cloud_provider_id"])?.trim() || null;
    if (cloudProviderId !== null) {
      ctx.store.getCloudProviderSecretForActor(cloudProviderId, me.actor_id);
    }

    const targetDeviceId =
      asOptionalString(payload["target_device_id"])?.trim() || null;
    const connectorId =
      asOptionalString(payload["connector_id"])?.trim() || null;
    const rawPerm = asOptionalString(payload["permission_profile"]);
    const permissionProfile: PlatformPermissionProfile =
      rawPerm === "read_only_probe" ? "read_only_probe" : "managed_workspace";
    const sourceProjectDir =
      asOptionalString(payload["source_project_dir"])?.trim() || null;
    const billingAccountId =
      asOptionalString(payload["billing_account_id"])?.trim() || null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"])?.trim() || null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );
    const supportsRemoteQuery = payload["supports_remote_query"] === true;
    const hasExternalSideEffects =
      payload["has_external_side_effects"] !== false;
    const initialFiles = parseArtifactFiles(payload["initial_files"]);

    const effectiveIdempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      null;

    const createLedgerTaskNow = () => {
      const task = ctx.store.ledger.createLedgerTask({
        messageId,
        threadId,
        title,
        goal,
        resourceDomain: rawDomain,
        domainSpaceId,
        requestedByActorId: me.actor_id,
        executorActorId: resolvedExecutor.actor_id,
        targetDeviceId,
        connectorId,
        permissionProfile,
        sourceProjectDir,
        billingMode: rawBillingMode,
        billingAccountId,
        externalVendorAccountRef,
        estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
        supportsRemoteQuery,
        hasExternalSideEffects,
        initialFiles,
      });
      return {
        status: 201,
        body: Object.freeze({ task }),
        resourceId: task.task_id,
      };
    };

    if (effectiveIdempotencyKey !== null) {
      const idem = await ctx.store.ledger.executeIdempotent({
        actorId: me.actor_id,
        routeKey: "POST:/v1/platform/ledger/tasks",
        method: "POST",
        path: pathname,
        idempotencyKey: effectiveIdempotencyKey,
        businessParams: {
          message_id: messageId,
          thread_id: threadId,
          title,
          goal,
          resource_domain: rawDomain,
          domain_space_id: domainSpaceId,
          executor_actor_id: resolvedExecutor.actor_id,
          target_device_id: targetDeviceId,
          connector_id: connectorId,
          cloud_provider_id: cloudProviderId,
          permission_profile: permissionProfile,
          source_project_dir: sourceProjectDir,
          billing_mode: rawBillingMode,
          billing_account_id: billingAccountId,
          external_vendor_account_ref: externalVendorAccountRef,
          estimated_platform_fee_cny: estimatedPlatformFeeCny ?? null,
          supports_remote_query: supportsRemoteQuery,
          has_external_side_effects: hasExternalSideEffects,
          initial_files: initialFiles,
        },
        handler: createLedgerTaskNow,
      });
      return {
        status: idem.status,
        headers: idem.headers,
        body: idem.body,
      };
    }

    const created = createLedgerTaskNow();
    return { status: created.status, body: created.body };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/tasks") {
    const rawDomain = searchParams.get("resource_domain");
    const resourceDomain: BcResourceDomain | undefined = isValidResourceDomain(
      rawDomain,
    )
      ? rawDomain
      : undefined;
    const rawState = searchParams.get("state");
    const state: BcLedgerTaskState | undefined = isValidLedgerTaskState(rawState)
      ? rawState
      : undefined;
    const threadId = searchParams.get("thread_id")?.trim() || undefined;
    const items = ctx.store.ledger.listLedgerTasksForActor(me.actor_id, {
      ...(resourceDomain !== undefined ? { resourceDomain } : {}),
      ...(state !== undefined ? { state } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
    });
    return { status: 200, body: Object.freeze({ items }) };
  }

  const ledgerTaskActionMatch =
    /^\/v1\/platform\/ledger\/tasks\/([^/]+)\/(artifacts|revise|approvals|execute-approved|stop|check-lease|reconcile)$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerTaskActionMatch) {
    const taskId = decodeSegment(ledgerTaskActionMatch[1]);
    const action = ledgerTaskActionMatch[2] as
      | "artifacts"
      | "revise"
      | "approvals"
      | "execute-approved"
      | "stop"
      | "check-lease"
      | "reconcile";
    const payload = asObject(req.body);

    if (action === "artifacts") {
      const files = parseArtifactFiles(payload["files"]);
      if (files.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Artifact version requires non-empty "files" array with relative_path and content_sha256.',
        );
      }
      const title = asOptionalString(payload["title"]);
      const rawPerm = asOptionalString(payload["permission_profile"]);
      const permissionProfile: PlatformPermissionProfile | undefined =
        rawPerm === "read_only_probe" || rawPerm === "managed_workspace"
          ? rawPerm
          : undefined;
      const hasDir = Object.prototype.hasOwnProperty.call(
        payload,
        "source_project_dir",
      );
      const sourceProjectDir = hasDir
        ? payload["source_project_dir"] === null
          ? null
          : asOptionalString(payload["source_project_dir"]) ?? null
        : undefined;
      const attemptId = asOptionalString(payload["attempt_id"]) ?? null;
      const res = ctx.store.ledger.recordArtifactVersion({
        taskId,
        attemptId,
        actorId: me.actor_id,
        ...(title !== undefined ? { title } : {}),
        files,
        ...(permissionProfile !== undefined ? { permissionProfile } : {}),
        ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
      });
      return { status: 201, body: res };
    }

    if (action === "revise") {
      const feedback = asOptionalString(payload["feedback"]);
      const rawPerm = asOptionalString(payload["permission_profile"]);
      const permissionProfile: PlatformPermissionProfile | undefined =
        rawPerm === "read_only_probe" || rawPerm === "managed_workspace"
          ? rawPerm
          : undefined;
      const hasDir = Object.prototype.hasOwnProperty.call(
        payload,
        "source_project_dir",
      );
      const sourceProjectDir = hasDir
        ? payload["source_project_dir"] === null
          ? null
          : asOptionalString(payload["source_project_dir"]) ?? null
        : undefined;
      const files = Array.isArray(payload["files"])
        ? parseArtifactFiles(payload["files"])
        : undefined;
      const res = ctx.store.ledger.reviseLedgerTask({
        taskId,
        actorId: me.actor_id,
        ...(feedback !== undefined ? { feedback } : {}),
        ...(permissionProfile !== undefined ? { permissionProfile } : {}),
        ...(sourceProjectDir !== undefined ? { sourceProjectDir } : {}),
        ...(files !== undefined ? { files } : {}),
      });
      return { status: 200, body: res };
    }

    if (action === "approvals") {
      const artifactVersionId =
        asOptionalString(payload["artifact_version_id"]) ?? null;
      const rawKind = payload["action_kind"];
      const actionKind: BcApprovalActionKind =
        rawKind === "writeback" || rawKind === "execute" || rawKind === "publish"
          ? rawKind
          : "writeback";
      const res = ctx.store.ledger.grantVersionedApproval({
        taskId,
        actorId: me.actor_id,
        artifactVersionId,
        actionKind,
      });
      return { status: 201, body: res };
    }

    if (action === "execute-approved") {
      const approvalId = asOptionalString(payload["approval_id"])?.trim() ?? "";
      if (approvalId.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'execute-approved requires "approval_id".',
        );
      }
      const res = ctx.store.ledger.verifyAndConsumeApproval({
        taskId,
        approvalId,
        actorId: me.actor_id,
        consume: payload["consume"] !== false,
      });
      return { status: 200, body: res };
    }

    if (action === "stop") {
      // BC05 + BC06: Stop is ALWAYS allowed even when quota_exhausted!
      const runnerStatus = ctx.getRunnerStatus(me.actor_id);
      const { runnerOnline } = ctx.getLiveRuntimeInspections(me.actor_id);
      const explicitRunnerOnline = asOptionalBoolean(payload["runner_online"]);
      const effectiveRunnerOnline =
        explicitRunnerOnline !== undefined
          ? explicitRunnerOnline
          : runnerOnline && runnerStatus.runner_online;
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.requestStopLedgerTask({
        taskId,
        actorId: me.actor_id,
        runnerOnline: effectiveRunnerOnline,
        runnerLastHeartbeatAt:
          asOptionalString(payload["runner_last_heartbeat_at"]) ??
          runnerStatus.last_heartbeat_at,
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    if (action === "check-lease") {
      ctx.store.ledger.getLedgerTask(taskId, me.actor_id);
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.checkAttemptLeaseTimeout({
        taskId,
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    // action === "reconcile"
    const rawAction = payload["action"];
    if (
      rawAction !== "confirm_succeeded" &&
      rawAction !== "confirm_not_executed_retry" &&
      rawAction !== "mark_failed"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'reconcile action must be "confirm_succeeded", "confirm_not_executed_retry", or "mark_failed".',
      );
    }
    const note = asOptionalString(payload["note"]);
    const externalEvidence = asOptionalString(payload["external_evidence"]);
    const res = ctx.store.ledger.reconcileVerificationRequiredTask({
      taskId,
      actorId: me.actor_id,
      action: rawAction as BcReconcileAction,
      ...(note !== undefined ? { note } : {}),
      ...(externalEvidence !== undefined ? { externalEvidence } : {}),
    });
    return { status: 200, body: res };
  }

  const ledgerTaskDetailMatch = /^\/v1\/platform\/ledger\/tasks\/([^/]+)$/.exec(
    pathname,
  );
  if (method === "GET" && ledgerTaskDetailMatch) {
    // BC05: Status receipt is ALWAYS allowed even when quota_exhausted!
    const taskId = decodeSegment(ledgerTaskDetailMatch[1]);
    const task = ctx.store.ledger.getLedgerTask(taskId, me.actor_id);
    return { status: 200, body: Object.freeze({ task }) };
  }

  const ledgerAttemptActionMatch =
    /^\/v1\/platform\/ledger\/attempts\/([^/]+)\/(claim|report)$/.exec(
      pathname,
    );
  if (method === "POST" && ledgerAttemptActionMatch) {
    const attemptId = decodeSegment(ledgerAttemptActionMatch[1]);
    const action = ledgerAttemptActionMatch[2] as "claim" | "report";
    const payload = asObject(req.body);

    if (action === "claim") {
      const deviceId =
        asOptionalString(payload["device_id"])?.trim() || "dev_default_runner";
      const runnerSessionEpoch = asOptionalNumber(
        payload["runner_session_epoch"],
      );
      const leaseTtlMs = asOptionalNumber(payload["lease_ttl_ms"]);
      const nowMs = asOptionalNumber(payload["now_ms"]);
      const res = ctx.store.ledger.claimAttemptLease({
        attemptId,
        deviceId,
        actorId: me.actor_id,
        ...(runnerSessionEpoch !== undefined ? { runnerSessionEpoch } : {}),
        ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
        ...(nowMs !== undefined ? { nowMs } : {}),
      });
      return { status: 200, body: res };
    }

    // action === "report"
    const rawReportAction = payload["action"];
    if (
      rawReportAction !== "heartbeat" &&
      rawReportAction !== "confirm_stopped" &&
      rawReportAction !== "complete" &&
      rawReportAction !== "fail"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Attempt report action must be "heartbeat", "confirm_stopped", "complete", or "fail".',
      );
    }
    const leaseEpoch = asOptionalNumber(payload["lease_epoch"]);
    if (leaseEpoch === undefined) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Attempt report requires numeric "lease_epoch".',
      );
    }
    const deviceId = asOptionalString(payload["device_id"]) ?? null;
    const runnerSessionEpoch = asOptionalNumber(
      payload["runner_session_epoch"],
    );
    const summary = asOptionalString(payload["summary"]);
    const errorMessage = asOptionalString(payload["error_message"]);
    const files = Array.isArray(payload["files"])
      ? parseArtifactFiles(payload["files"])
      : undefined;
    const leaseTtlMs = asOptionalNumber(payload["lease_ttl_ms"]);
    const nowMs = asOptionalNumber(payload["now_ms"]);

    const res = ctx.store.ledger.reportAttemptLifecycle({
      attemptId,
      action: rawReportAction,
      leaseEpoch,
      actorId: me.actor_id,
      deviceId,
      ...(runnerSessionEpoch !== undefined ? { runnerSessionEpoch } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(files !== undefined ? { files } : {}),
      ...(leaseTtlMs !== undefined ? { leaseTtlMs } : {}),
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
    return { status: 200, body: res };
  }

  if (method === "POST" && pathname === "/v1/platform/ledger/usage") {
    const payload = asObject(req.body);
    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      "";
    if (idempotencyKey.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        400,
        "POST /v1/platform/ledger/usage requires an Idempotency-Key header or idempotency_key body field.",
      );
    }
    const rawDomain = payload["resource_domain"];
    if (!isValidResourceDomain(rawDomain)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'resource_domain must be "personal" or "team".',
      );
    }
    const rawBillingMode = payload["billing_mode"];
    if (!isValidBillingMode(rawBillingMode)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'billing_mode must be one of "not_applicable", "no_platform_charge", "external_unobserved", "platform_metered".',
      );
    }
    const metricName = asOptionalString(payload["metric_name"]) ?? "";
    const quantity = asOptionalNumber(payload["quantity"]);
    const unit = asOptionalString(payload["unit"]) ?? "";
    if (quantity === undefined) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Usage record requires numeric "quantity".',
      );
    }
    const domainSpaceId = asOptionalString(payload["domain_space_id"]);
    const taskId = asOptionalString(payload["task_id"]) ?? null;
    const attemptId = asOptionalString(payload["attempt_id"]) ?? null;
    const billingAccountId =
      asOptionalString(payload["billing_account_id"]) ?? null;
    const externalVendorAccountRef =
      asOptionalString(payload["external_vendor_account_ref"]) ?? null;
    const estimatedPlatformFeeCny = asOptionalNumber(
      payload["estimated_platform_fee_cny"],
    );

    const idem = await ctx.store.ledger.recordIdempotentUsage({
      actorId: me.actor_id,
      idempotencyKey,
      method: "POST",
      path: pathname,
      taskId,
      attemptId,
      resourceDomain: rawDomain,
      ...(domainSpaceId !== undefined ? { domainSpaceId } : {}),
      billingMode: rawBillingMode,
      billingAccountId,
      externalVendorAccountRef,
      metricName,
      quantity,
      unit,
      estimatedPlatformFeeCny: estimatedPlatformFeeCny ?? null,
    });
    return {
      status: idem.status,
      headers: idem.headers,
      body: idem.body,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/ledger/usage") {
    const taskId = searchParams.get("task_id")?.trim() || undefined;
    const billingAccountId =
      searchParams.get("billing_account_id")?.trim() || undefined;
    const items = ctx.store.ledger.listUsageRecordsForActor(me.actor_id, {
      ...(taskId !== undefined ? { taskId } : {}),
      ...(billingAccountId !== undefined ? { billingAccountId } : {}),
    });
    return { status: 200, body: Object.freeze({ items }) };
  }

  // ─── BC02: Telemetry Events, §7.2 Core Metrics & Integrity Checks ────────

  if (method === "POST" && pathname === "/v1/platform/telemetry/events") {
    const payload = asObject(req.body);
    const rawEventName = asOptionalString(payload["event_name"])?.trim() ?? "";
    if (
      !(TELEMETRY_EVENT_NAMES as readonly string[]).includes(rawEventName)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid telemetry event_name "${rawEventName}".`,
      );
    }
    const rawSpaceDomain = asOptionalString(payload["space_domain"])?.trim();
    const spaceDomain: TelemetrySpaceDomain =
      rawSpaceDomain === "team" ? "team" : "personal";
    const rawOutcome = asOptionalString(payload["outcome"])?.trim() ?? "succeeded";
    const outcome: TelemetryOutcome =
      rawOutcome === "succeeded" ||
      rawOutcome === "failed" ||
      rawOutcome === "canceled" ||
      rawOutcome === "pending" ||
      rawOutcome === "blocked_precondition"
        ? rawOutcome
        : "succeeded";
    const rawSource = asOptionalString(payload["source"])?.trim() ?? "client";
    const source: TelemetrySource =
      rawSource === "server" || rawSource === "runner" ? rawSource : "client";
    const rawActorKind =
      asOptionalString(payload["source_actor_kind"])?.trim() ?? me.kind;
    const sourceActorKind: TelemetryActorKind =
      rawActorKind === "bot" || rawActorKind === "system"
        ? rawActorKind
        : "human";
    const rawEnv = asOptionalString(payload["environment"])?.trim();
    const environment: TelemetryEnvironment | undefined =
      rawEnv && (TELEMETRY_ENVIRONMENTS as readonly string[]).includes(rawEnv)
        ? (rawEnv as TelemetryEnvironment)
        : undefined;
    const subjectPseudonym =
      asOptionalString(payload["subject_pseudonym_id"])?.trim() ||
      ctx.store.telemetry.pseudonymizeSubject(me.actor_id);
    const objectType =
      asOptionalString(payload["object_type"])?.trim() || "platform";
    const objectId =
      asOptionalString(payload["object_id"])?.trim() || me.actor_id;
    const logicalDedupKey =
      asOptionalString(payload["logical_dedup_key"])?.trim() ||
      `${rawEventName}:${objectId}:${new Date().toISOString()}`;
    const rawProperties =
      payload["properties"] !== null &&
      typeof payload["properties"] === "object" &&
      !Array.isArray(payload["properties"])
        ? (payload["properties"] as Record<string, unknown>)
        : undefined;

    const result = ctx.store.telemetry.recordEvent({
      ...(asOptionalString(payload["event_id"])
        ? { event_id: asOptionalString(payload["event_id"]) }
        : {}),
      event_name: rawEventName as TelemetryEventName,
      occurred_at:
        asOptionalString(payload["occurred_at"])?.trim() ||
        new Date().toISOString(),
      ...(asOptionalString(payload["received_at"])
        ? { received_at: asOptionalString(payload["received_at"]) }
        : {}),
      ...(environment !== undefined ? { environment } : {}),
      is_synthetic: payload["is_synthetic"] === true,
      ...(typeof payload["is_internal"] === "boolean"
        ? { is_internal: payload["is_internal"] }
        : {}),
      subject_pseudonym_id: subjectPseudonym,
      source_actor_kind: sourceActorKind,
      space_domain: spaceDomain,
      space_id:
        asOptionalString(payload["space_id"])?.trim() ||
        `${spaceDomain}:${me.actor_id}`,
      object_type: objectType,
      object_id: objectId,
      outcome,
      source,
      logical_dedup_key: logicalDedupKey,
      ...(asOptionalString(payload["correlation_id"])
        ? { correlation_id: asOptionalString(payload["correlation_id"]) }
        : {}),
      ...(asOptionalString(payload["cohort_vendor"])
        ? { cohort_vendor: asOptionalString(payload["cohort_vendor"]) }
        : {}),
      ...(asOptionalString(payload["cohort_os"])
        ? { cohort_os: asOptionalString(payload["cohort_os"]) }
        : {}),
      ...(asOptionalString(payload["cohort_device"])
        ? { cohort_device: asOptionalString(payload["cohort_device"]) }
        : {}),
      ...(rawProperties !== undefined ? { properties: rawProperties } : {}),
    });

    return {
      status: result.inserted ? 201 : 200,
      body: result,
    };
  }

  if (method === "GET" && pathname === "/v1/platform/telemetry/metrics") {
    const asOf = searchParams.get("as_of")?.trim() || undefined;
    const windowStart = searchParams.get("window_start")?.trim() || undefined;
    const windowEnd = searchParams.get("window_end")?.trim() || undefined;
    const spaceDomainParam = searchParams.get("space_domain")?.trim();
    const vendor = searchParams.get("vendor")?.trim() || undefined;
    const os = searchParams.get("os")?.trim() || undefined;
    const device = searchParams.get("device")?.trim() || undefined;
    const hasCohortFilter =
      spaceDomainParam === "personal" ||
      spaceDomainParam === "team" ||
      vendor !== undefined ||
      os !== undefined ||
      device !== undefined;

    const report = ctx.store.telemetry.computeCoreMetrics({
      ...(asOf !== undefined ? { as_of: asOf } : {}),
      ...(windowStart !== undefined ? { window_start: windowStart } : {}),
      ...(windowEnd !== undefined ? { window_end: windowEnd } : {}),
      ...(hasCohortFilter
        ? {
            cohort_filter: {
              ...(spaceDomainParam === "personal" || spaceDomainParam === "team"
                ? { space_domain: spaceDomainParam }
                : {}),
              ...(vendor !== undefined ? { vendor } : {}),
              ...(os !== undefined ? { os } : {}),
              ...(device !== undefined ? { device } : {}),
            },
          }
        : {}),
    });
    return { status: 200, body: report };
  }

  if (method === "GET" && pathname === "/v1/platform/telemetry/integrity") {
    const rawEnv = searchParams.get("environment")?.trim();
    const environment =
      rawEnv && (TELEMETRY_ENVIRONMENTS as readonly string[]).includes(rawEnv)
        ? (rawEnv as TelemetryEnvironment)
        : undefined;
    const includeSynthetic = searchParams.get("include_synthetic") === "true";
    const includeInternal = searchParams.get("include_internal") === "true";
    const integrity = ctx.store.telemetry.inspectEventIntegrity({
      ...(environment !== undefined ? { environment } : {}),
      include_synthetic: includeSynthetic,
      include_internal: includeInternal,
    });
    return { status: 200, body: integrity };
  }

  // ─── BC04: Truthful Connector Capability Matrix & Enforcement ────────────

  if (method === "GET" && pathname === "/v1/platform/connectors/capabilities") {
    const snapshot = ctx.store.capabilities.exportMatrixSnapshot(
      new Date().toISOString(),
    );
    const runnerStatus = ctx.getRunnerStatus(me.actor_id);
    const { runnerOnline, inspections } = ctx.getLiveRuntimeInspections(
      me.actor_id,
    );
    const cloudProviders = ctx.store.listCloudProviders(me.actor_id);
    const hasConfiguredApiKey = cloudProviders.some((p) => p.has_api_key);

    const liveRuntimeStates = snapshot.connectors.map((entry) => {
      const matched = inspections.find(
        (item) => item.connector_id === entry.connector_id,
      );
      if (entry.integration_channel === "authorized_cli_oar") {
        return resolveTruthfulConnectionState(
          {
            connectorId: entry.connector_id,
            runnerOnline,
            runtimeInstalled: matched ? matched.runtime_installed : false,
            authenticated: matched ? matched.authenticated : false,
            detectedVersion: matched?.runtime_version ?? null,
            lastConfirmedAt: runnerStatus.last_heartbeat_at,
            probeFailureReason:
              matched && !matched.authenticated
                ? matched.state
                : null,
            verificationContext: "live_probe",
          },
          ctx.store.capabilities,
        );
      }
      if (entry.integration_channel === "official_model_api") {
        return resolveTruthfulConnectionState(
          {
            connectorId: entry.connector_id,
            apiKeyConfigured: hasConfiguredApiKey,
            lastConfirmedAt: runnerStatus.last_heartbeat_at,
            verificationContext: "live_probe",
          },
          ctx.store.capabilities,
        );
      }
      return resolveTruthfulConnectionState(
        {
          connectorId: entry.connector_id,
          runnerOnline,
          lastConfirmedAt: runnerStatus.last_heartbeat_at,
          verificationContext: "live_probe",
        },
        ctx.store.capabilities,
      );
    });

    return {
      status: 200,
      body: Object.freeze({
        ...snapshot,
        deployment_mode: ctx.store.deploymentMode,
        runner_online: runnerOnline,
        runner_paused: runnerStatus.paused,
        last_heartbeat_at: runnerStatus.last_heartbeat_at,
        live_runtime_states: Object.freeze(liveRuntimeStates),
      }),
    };
  }

  if (
    method === "POST" &&
    pathname === "/v1/platform/connectors/assert-action"
  ) {
    const payload = asObject(req.body);
    const connectorId = asOptionalString(payload["connector_id"])?.trim() ?? "";
    const action = (asOptionalString(payload["action"])?.trim() ??
      "dispatch_task") as ConnectorGuardAction;
    const executionMode: "live" | "simulation" =
      payload["execution_mode"] === "simulation" ||
      payload["execution_mode"] === "mock"
        ? "simulation"
        : "live";
    const claimNativeOfficeAgent = payload["claim_native_office_agent"] === true;
    const requestedProductLabel = asOptionalString(
      payload["requested_product_label"],
    )?.trim();

    const check = assertConnectorActionAllowed(connectorId, action, {
      registry: ctx.store.capabilities,
      executionMode,
      claimNativeOfficeAgent,
      ...(requestedProductLabel !== undefined
        ? { requestedProductLabel }
        : {}),
    });
    return {
      status: 200,
      body: Object.freeze({ ok: true, check }),
    };
  }

  // ─── BC08 & BC09: Controlled Handoffs, Shares, Template Sanitization & Moderation ─

  if (method === "POST" && pathname === "/v1/platform/handoffs") {
    const payload = asObject(req.body);
    const taskId = asOptionalString(payload["task_id"])?.trim() ?? "";
    const threadId = asOptionalString(payload["thread_id"])?.trim() || null;
    if (threadId !== null) {
      ctx.store.assertActorCanAccessHandoffThreadIfPresent(threadId, me.actor_id);
    }
    if (taskId.length > 0) {
      ctx.store.assertActorCanAccessHandoffTaskIfPresent(taskId, me.actor_id);
    }

    const resolveActorRef = (
      idField: string,
      handleField: string,
    ): string => {
      const explicitId = asOptionalString(payload[idField])?.trim();
      if (explicitId) return explicitId;
      const handleVal = asOptionalString(payload[handleField])?.trim();
      if (handleVal) {
        const resolved = ctx.store.resolveActorByHandle(handleVal);
        if (resolved) return resolved.actor_id;
        return handleVal;
      }
      return "";
    };

    const sourceBotActorId = resolveActorRef(
      "source_bot_actor_id",
      "source_bot_handle",
    );
    const targetBotActorId = resolveActorRef(
      "target_bot_actor_id",
      "target_bot_handle",
    );

    let sourceArtifactVersionId =
      asOptionalString(payload["source_artifact_version_id"])?.trim() ?? "";
    let pinnedArtifactSha256 = asOptionalString(
      payload["pinned_artifact_sha256"],
    )?.trim();

    if (
      sourceArtifactVersionId.length === 0 &&
      payload["source_artifact"] !== null &&
      typeof payload["source_artifact"] === "object" &&
      !Array.isArray(payload["source_artifact"])
    ) {
      const artObj = payload["source_artifact"] as Record<string, unknown>;
      const registered = ctx.store.governance.registerArtifactVersion({
        task_id: taskId,
        title: asOptionalString(artObj["title"]) ?? "Handoff Artifact v1",
        summary: asOptionalString(artObj["summary"]) ?? "",
        content_body: asOptionalString(artObj["content_body"]),
        created_by_actor_id: sourceBotActorId || me.actor_id,
      });
      sourceArtifactVersionId = registered.artifact_version_id;
      pinnedArtifactSha256 = registered.content_sha256;
    }

    const parseHandoffProfile = (
      raw: string | undefined,
      fallback: HandoffPermissionProfile,
    ): HandoffPermissionProfile => {
      if (
        raw === "read_only_probe" ||
        raw === "review_comment_only" ||
        raw === "managed_workspace" ||
        raw === "external_side_effect"
      ) {
        return raw;
      }
      return fallback;
    };

    const allowedPaths = asStringArray(payload["allowed_paths"]) ?? [];
    const permissionProfile = parseHandoffProfile(
      asOptionalString(payload["permission_profile"])?.trim(),
      "read_only_probe",
    );

    const rawBudget = asObject(payload["budget_cap"]);
    const rawBillingMode = asOptionalString(rawBudget["billing_mode"])?.trim();
    const budgetCap: HandoffBudgetCap = {
      max_units: asOptionalNumber(rawBudget["max_units"]) ?? 10,
      max_cost_cny: asOptionalNumber(rawBudget["max_cost_cny"]) ?? null,
      billing_mode:
        rawBillingMode === "not_applicable" ||
        rawBillingMode === "no_platform_charge" ||
        rawBillingMode === "external_unobserved" ||
        rawBillingMode === "platform_metered"
          ? rawBillingMode
          : "no_platform_charge",
      billing_account_id:
        asOptionalString(rawBudget["billing_account_id"])?.trim() || null,
    };

    const rawBaseline = asObject(payload["source_approved_baseline"]);
    const baselinePaths =
      asStringArray(rawBaseline["approved_paths"]) ?? allowedPaths;
    const baselineProfile = parseHandoffProfile(
      asOptionalString(rawBaseline["approved_permission_profile"])?.trim(),
      permissionProfile,
    );
    const approvedRecipientBotIds = asStringArray(
      rawBaseline["approved_recipient_bot_ids"] ??
        rawBaseline["approved_target_bot_actor_ids"],
    ) ?? [targetBotActorId];
    const rawBaselineCap = asObject(rawBaseline["approved_budget_cap"]);
    const baselineBudgetCap: HandoffBudgetCap =
      Object.keys(rawBaselineCap).length > 0
        ? {
            max_units:
              asOptionalNumber(rawBaselineCap["max_units"]) ??
              budgetCap.max_units,
            max_cost_cny:
              asOptionalNumber(rawBaselineCap["max_cost_cny"]) ??
              budgetCap.max_cost_cny,
            billing_mode:
              rawBaselineCap["billing_mode"] === "not_applicable" ||
              rawBaselineCap["billing_mode"] === "no_platform_charge" ||
              rawBaselineCap["billing_mode"] === "external_unobserved" ||
              rawBaselineCap["billing_mode"] === "platform_metered"
                ? rawBaselineCap["billing_mode"]
                : budgetCap.billing_mode,
            billing_account_id:
              asOptionalString(rawBaselineCap["billing_account_id"])?.trim() ||
              budgetCap.billing_account_id,
          }
        : budgetCap;

    const rawTrigger = asOptionalString(payload["trigger_source"])?.trim();
    const triggerSource: HandoffTriggerSource =
      rawTrigger === "group_chat_message" ||
      rawTrigger === "web_snippet" ||
      rawTrigger === "agent_output_text" ||
      rawTrigger === "file_content" ||
      rawTrigger === "bot_suggestion" ||
      rawTrigger === "human_explicit_action"
        ? rawTrigger
        : "human_explicit_action";

    const rawInitiatorKind = asOptionalString(
      payload["initiator_actor_kind"],
    )?.trim();
    const initiatorActorKind: GovernanceActorKind =
      rawInitiatorKind === "bot" || rawInitiatorKind === "system"
        ? rawInitiatorKind
        : me.kind;

    const idempotencyKey =
      headers["idempotency-key"]?.trim() ||
      asOptionalString(payload["idempotency_key"])?.trim() ||
      "";

    const result = ctx.store.governance.createControlledHandoff({
      task_id: taskId,
      thread_id: threadId,
      source_bot_actor_id: sourceBotActorId,
      target_bot_actor_id: targetBotActorId,
      requested_by_actor_id: me.actor_id,
      initiator_actor_kind: initiatorActorKind,
      trigger_source: triggerSource,
      source_artifact_version_id: sourceArtifactVersionId,
      ...(pinnedArtifactSha256 !== undefined
        ? { pinned_artifact_sha256: pinnedArtifactSha256 }
        : {}),
      goal_summary: asOptionalString(payload["goal_summary"]) ?? "",
      allowed_paths: allowedPaths,
      permission_profile: permissionProfile,
      budget_cap: budgetCap,
      source_approved_baseline: {
        approved_recipient_bot_ids: approvedRecipientBotIds,
        approved_paths: baselinePaths,
        approved_permission_profile: baselineProfile,
        approved_budget_cap: baselineBudgetCap,
      },
      idempotency_key: idempotencyKey,
      ...(asOptionalString(payload["parent_handoff_id"])
        ? { parent_handoff_id: asOptionalString(payload["parent_handoff_id"]) }
        : {}),
      ...(asOptionalNumber(payload["max_delegation_depth"]) !== undefined
        ? {
            max_delegation_depth: asOptionalNumber(
              payload["max_delegation_depth"],
            ),
          }
        : {}),
      ...(asOptionalString(payload["human_approval_id"])
        ? { human_approval_id: asOptionalString(payload["human_approval_id"]) }
        : {}),
      ...(typeof payload["target_agent_online"] === "boolean"
        ? { target_agent_online: payload["target_agent_online"] }
        : {}),
      ...(typeof payload["include_full_thread_history"] === "boolean"
        ? {
            include_full_thread_history:
              payload["include_full_thread_history"],
          }
        : {}),
      ...(asStringArray(payload["untrusted_reference_texts"]) !== undefined
        ? {
            untrusted_reference_texts: asStringArray(
              payload["untrusted_reference_texts"],
            ),
          }
        : {}),
    });

    return {
      status: result.idempotency_replayed ? 200 : 201,
      body: result,
    };
  }

  const handoffCompleteMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/complete$/.exec(pathname);
  if (method === "POST" && handoffCompleteMatch) {
    const handoffId = decodeSegment(handoffCompleteMatch[1]);
    const payload = asObject(req.body);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const res = ctx.store.governance.completeControlledHandoff({
      handoff_id: handoffId,
      executing_bot_actor_id:
        asOptionalString(payload["executing_bot_actor_id"])?.trim() ||
        existing.target_bot_actor_id,
      pinned_artifact_version_id:
        asOptionalString(payload["pinned_artifact_version_id"])?.trim() ||
        existing.source_artifact_version_id,
      pinned_artifact_sha256:
        asOptionalString(payload["pinned_artifact_sha256"])?.trim() ||
        existing.pinned_artifact_sha256,
      output_title:
        asOptionalString(payload["output_title"])?.trim() ||
        "Handoff Deliverable",
      output_summary: asOptionalString(payload["output_summary"]) ?? "",
      output_content_body: asOptionalString(payload["output_content_body"]),
    });
    return { status: 200, body: res };
  }

  const handoffConfirmMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/confirm-outcome$/.exec(pathname);
  if (method === "POST" && handoffConfirmMatch) {
    const handoffId = decodeSegment(handoffConfirmMatch[1]);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["actor_kind"])?.trim();
    const actorKind: GovernanceActorKind =
      rawKind === "bot" || rawKind === "system" ? rawKind : me.kind;
    const handoff = ctx.store.governance.confirmHandoffOutcome({
      handoff_id: handoffId,
      accepted_by_actor_id: me.actor_id,
      actor_kind: actorKind,
    });
    return { status: 200, body: Object.freeze({ handoff }) };
  }

  const handoffReworkMatch =
    /^\/v1\/platform\/handoffs\/([^/]+)\/rework$/.exec(pathname);
  if (method === "POST" && handoffReworkMatch) {
    const handoffId = decodeSegment(handoffReworkMatch[1]);
    const existing = ctx.store.governance.getControlledHandoff(handoffId);
    ctx.store.assertCanAccessControlledHandoff(existing, me.actor_id);
    const payload = asObject(req.body);
    const res = ctx.store.governance.requestHandoffRework({
      handoff_id: handoffId,
      requested_by_actor_id: me.actor_id,
      rework_reason: asOptionalString(payload["rework_reason"]) ?? "",
      revised_title: asOptionalString(payload["revised_title"]) ?? "",
      revised_summary: asOptionalString(payload["revised_summary"]),
      revised_content_body: asOptionalString(payload["revised_content_body"]),
    });
    return { status: 200, body: res };
  }

  if (method === "POST" && pathname === "/v1/platform/shares") {
    const payload = asObject(req.body);
    const rawKind = asOptionalString(payload["resource_kind"])?.trim();
    const resourceKind: ShareResourceKind =
      rawKind === "artifact_version" ||
      rawKind === "post" ||
      rawKind === "template"
        ? rawKind
        : "artifact_version";
    const rawScope = asOptionalString(payload["scope"])?.trim();
    const scope: ControlledShareScope =
      rawScope === "invited_viewer" ||
      rawScope === "space_members" ||
      rawScope === "public_read"
        ? rawScope
        : "invited_viewer";
    const rawPublisherKind = asOptionalString(
      payload["publisher_actor_kind"],
    )?.trim();
    const publisherActorKind: GovernanceActorKind =
      rawPublisherKind === "bot" || rawPublisherKind === "system"
        ? rawPublisherKind
        : me.kind;
    const budgetOwnerKind =
      payload["budget_owner_kind"] === "team" ? "team" : "personal";
    const resourceId = asOptionalString(payload["resource_id"]) ?? "";
    const artifactVersionId =
      asOptionalString(payload["artifact_version_id"]) ?? null;
    const spaceId =
      asOptionalString(payload["space_id"])?.trim() ||
      `personal:${me.actor_id}`;
    const budgetOwnerId = asOptionalString(payload["budget_owner_id"])?.trim();

    ctx.store.assertCanShareResource({
      actorId: me.actor_id,
      resourceKind,
      resourceId,
      artifactVersionId,
      spaceId,
      ...(budgetOwnerId !== undefined ? { budgetOwnerId } : {}),
      budgetOwnerKind,
    });

    const result = ctx.store.governance.createControlledShare({
      resource_kind: resourceKind,
      resource_id: resourceId,
      artifact_version_id: artifactVersionId,
      title: asOptionalString(payload["title"]) ?? "",
      summary: asOptionalString(payload["summary"]),
      publisher_actor_id: me.actor_id,
      publisher_actor_kind: publisherActorKind,
      explicit_human_publish: payload["explicit_human_publish"] === true,
      space_id: spaceId,
      budget_owner_id: budgetOwnerId,
      budget_owner_kind: budgetOwnerKind,
      scope,
      invited_actor_ids: asStringArray(payload["invited_actor_ids"]),
      allow_guest_comments: payload["allow_guest_comments"] === true,
      attachment_ids: asStringArray(payload["attachment_ids"]),
      expires_at: asOptionalString(payload["expires_at"]) ?? null,
    });
    return { status: 201, body: result };
  }

  const shareRevokeMatch = /^\/v1\/platform\/shares\/([^/]+)\/revoke$/.exec(
    pathname,
  );
  if (method === "POST" && shareRevokeMatch) {
    const shareId = decodeSegment(shareRevokeMatch[1]);
    const payload = asObject(req.body);
    // Security invariant: derive role strictly from server-side actor record; ignore untrusted client revoker_role!
    const serverRole: ModeratorRole = ctx.store.isServerAdminActor(me.actor_id)
      ? "admin"
      : "member";
    const share = ctx.store.governance.revokeControlledShare({
      share_id: shareId,
      revoked_by_actor_id: me.actor_id,
      revoker_role: serverRole,
      reason: asOptionalString(payload["reason"]),
    });
    return {
      status: 200,
      body: Object.freeze({
        share,
        honesty_notice: SHARE_REVOCATION_HONESTY_NOTICE,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/templates/sanitize") {
    const payload = asObject(req.body);
    const rawExporterKind = asOptionalString(
      payload["exported_by_actor_kind"],
    )?.trim();
    const exportedByKind: GovernanceActorKind =
      rawExporterKind === "bot" || rawExporterKind === "system"
        ? rawExporterKind
        : me.kind;
    const rawEnvVars =
      payload["author_env_vars"] !== null &&
      typeof payload["author_env_vars"] === "object" &&
      !Array.isArray(payload["author_env_vars"])
        ? (payload["author_env_vars"] as Record<string, string>)
        : undefined;
    const rawGrants = Array.isArray(payload["author_approval_grants"])
      ? (payload["author_approval_grants"] as readonly (
          | string
          | Readonly<Record<string, unknown>>
        )[])
      : undefined;

    const template = ctx.store.governance.exportSanitizedTemplate({
      exported_by_actor_id: me.actor_id,
      exported_by_actor_kind: exportedByKind,
      explicit_human_publish: payload["explicit_human_publish"] === true,
      source_task_id: asOptionalString(payload["source_task_id"]) ?? null,
      source_artifact_version_id:
        asOptionalString(payload["source_artifact_version_id"]) ?? null,
      title: asOptionalString(payload["title"]) ?? "",
      description: asOptionalString(payload["description"]),
      category: asOptionalString(payload["category"]),
      instructions: asOptionalString(payload["instructions"]) ?? "",
      steps: asStringArray(payload["steps"]),
      private_attachment_ids: asStringArray(payload["private_attachment_ids"]),
      ...(rawGrants !== undefined ? { author_approval_grants: rawGrants } : {}),
      author_billing_account_id:
        asOptionalString(payload["author_billing_account_id"]) ?? null,
      author_device_id: asOptionalString(payload["author_device_id"]) ?? null,
      ...(rawEnvVars !== undefined ? { author_env_vars: rawEnvVars } : {}),
    });
    return { status: 201, body: Object.freeze({ template }) };
  }

  if (method === "POST" && pathname === "/v1/platform/moderation/report") {
    const payload = asObject(req.body);
    const rawTargetKind = asOptionalString(payload["target_kind"])?.trim();
    const targetKind: ModerationTargetKind =
      rawTargetKind === "share" ||
      rawTargetKind === "post" ||
      rawTargetKind === "template" ||
      rawTargetKind === "comment"
        ? rawTargetKind
        : "post";
    const rawCategory = asOptionalString(payload["reason_category"])?.trim();
    const reasonCategory: ContentReportReasonCategory =
      rawCategory === "spam" ||
      rawCategory === "abuse" ||
      rawCategory === "leakage" ||
      rawCategory === "phishing" ||
      rawCategory === "other"
        ? rawCategory
        : "other";
    const report = ctx.store.governance.reportPublicContent({
      target_kind: targetKind,
      target_id: asOptionalString(payload["target_id"]) ?? "",
      reporter_actor_id: me.actor_id,
      reason_category: reasonCategory,
      details: asOptionalString(payload["details"]),
    });
    return { status: 201, body: Object.freeze({ report }) };
  }

  if (
    method === "GET" &&
    (pathname === "/v1/platform/blocks" ||
      pathname === "/v1/platform/moderation/blocks")
  ) {
    const items = ctx.store.listBlockedActorsForActor(me.actor_id);
    return { status: 200, body: Object.freeze({ items }) };
  }

  if (
    method === "POST" &&
    (pathname === "/v1/platform/moderation/block" ||
      pathname === "/v1/platform/blocks")
  ) {
    const payload = asObject(req.body);
    let blockedActorId =
      asOptionalString(payload["blocked_actor_id"])?.trim() ?? "";
    const handleRef =
      asOptionalString(payload["blocked_handle"])?.trim() ??
      asOptionalString(payload["handle"])?.trim() ??
      "";
    if (blockedActorId.length === 0 && handleRef.length > 0) {
      const target = ctx.store.resolveActorByHandle(handleRef);
      if (!target) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Actor "@${handleRef}" not found.`,
        );
      }
      blockedActorId = target.actor_id;
    }
    const block = ctx.store.governance.blockActor({
      blocker_actor_id: me.actor_id,
      blocked_actor_id: blockedActorId,
      reason: asOptionalString(payload["reason"]),
    });
    return { status: 201, body: Object.freeze({ block }) };
  }

  const moderationUnblockMatch =
    /^\/v1\/platform\/(?:moderation\/block|blocks)\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && moderationUnblockMatch) {
    const ref = decodeSegment(moderationUnblockMatch[1]);
    const target = ctx.store.resolveActorByHandle(ref);
    const blockedActorId = target ? target.actor_id : ref;
    const res = ctx.store.governance.unblockActor({
      blocker_actor_id: me.actor_id,
      blocked_actor_id: blockedActorId,
    });
    return {
      status: 200,
      body: Object.freeze({
        ok: true,
        removed: res.removed,
        blocked_actor_id: blockedActorId,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/admin/backup") {
    if (!ctx.store.isServerAdminActor(me.actor_id)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "仅平台管理员可执行在线数据备份。",
      );
    }
    const configuredBackupDir = (process.env["BOTCAMP_BACKUP_DIR"] ?? "").trim();
    const isLoopback = req.isLoopbackRequest === true;
    if (!isLoopback && configuredBackupDir.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "在线备份接口仅允许本机回环请求或配置 BOTCAMP_BACKUP_DIR 根目录后调用。",
      );
    }
    const backupRoot =
      configuredBackupDir.length > 0
        ? path.resolve(configuredBackupDir)
        : ctx.store.dbPath !== ":memory:"
          ? path.join(path.dirname(ctx.store.dbPath), "backups")
          : "";
    if (backupRoot.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "In-memory SQLite instance cannot create a disk backup bundle without a file-backed DB.",
      );
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const bundleDir = path.join(
      backupRoot,
      `backup-${stamp}-${randomUUID().slice(0, 6)}`,
    );
    const manifest = ctx.store.backupBundleToDir(bundleDir);
    ctx.onBackupSuccess?.(ctx.store.getLastBackupSuccessTimestampSeconds());
    return {
      status: 201,
      body: Object.freeze({
        ok: true,
        manifest,
        backup_dir: manifest.bundle_dir,
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/moderation/admin-action") {
    const payload = asObject(req.body);
    const rawTargetKind = asOptionalString(payload["target_kind"])?.trim();
    const targetKind: ModerationTargetKind =
      rawTargetKind === "share" ||
      rawTargetKind === "post" ||
      rawTargetKind === "template" ||
      rawTargetKind === "comment"
        ? rawTargetKind
        : "post";
    const rawAction = asOptionalString(payload["action"])?.trim();
    const action: ModerationActionKind =
      rawAction === "restore" ? "restore" : "admin_remove";
    // Security invariant: derive role strictly from server-side actor record; ignore client moderator_role!
    const moderatorRole: ModeratorRole = ctx.store.isServerAdminActor(
      me.actor_id,
    )
      ? "admin"
      : "member";
    const moderationAction = ctx.store.governance.moderatePublicContent({
      target_kind: targetKind,
      target_id: asOptionalString(payload["target_id"]) ?? "",
      action,
      moderator_actor_id: me.actor_id,
      moderator_role: moderatorRole,
      reason: asOptionalString(payload["reason"]) ?? "",
    });
    return {
      status: 200,
      body: Object.freeze({ moderation_action: moderationAction }),
    };
  }

  // ─── BC10: Billing Entitlements, Sandbox Webhooks, Contribution Preview & Export ─

  if (method === "GET" && pathname === "/v1/platform/billing/entitlements") {
    const catalog = ctx.store.billing.getEntitlementsCatalog();
    const ownedSubs = ctx.store.billing
      .listSubscriptions()
      .filter((s) => s.owner_actor_id === me.actor_id);
    const primarySub = ownedSubs[0] ?? null;
    const effectivePlanId =
      primarySub?.plan_id ??
      (ctx.store.deploymentMode === "private" ? "self_hosted" : "free");
    const effectivePlan = ctx.store.billing.getPlanEntitlement(effectivePlanId);

    return {
      status: 200,
      body: Object.freeze({
        deployment_mode: ctx.store.deploymentMode,
        self_hosted_never_locked: ctx.store.deploymentMode === "private",
        catalog,
        actor_summary: Object.freeze({
          actor_id: me.actor_id,
          handle: me.handle,
          deployment_mode: ctx.store.deploymentMode,
          effective_plan_id: effectivePlanId,
          effective_plan_name_zh: effectivePlan.display_name_zh,
          price_status: effectivePlan.pricing.price_status,
          subscription: primarySub,
          always_allowed_safety_and_exit_actions:
            catalog.always_allowed_safety_and_exit_actions,
          export_always_allowed: true,
        }),
      }),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/billing/sandbox/webhook") {
    const payload = asObject(req.body);
    const callerIsAdmin = ctx.store.isServerAdminActor(me.actor_id);
    const billingAccountId = asOptionalString(payload["billing_account_id"]) ?? "";
    const explicitOwnerActorId = asOptionalString(
      payload["owner_actor_id"],
    )?.trim();
    const ownerActorId = explicitOwnerActorId || me.actor_id;

    // 1. Block non-admin caller from injecting subscriptions onto another actor's owner_actor_id or billing_account_id
    if (
      !callerIsAdmin &&
      explicitOwnerActorId !== undefined &&
      explicitOwnerActorId.length > 0 &&
      explicitOwnerActorId !== me.actor_id
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Non-admin actors cannot inject billing webhooks onto another account's owner_actor_id.",
      );
    }
    if (!callerIsAdmin && billingAccountId.length > 0) {
      const existingSub = ctx.store.billing.getSubscription(billingAccountId);
      if (existingSub !== null && existingSub.owner_actor_id !== me.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Billing account "${billingAccountId}" belongs to another actor.`,
        );
      }
    }

    // 2. Parse optional HMAC signature from headers or payload
    const headerSig = headers["x-botcamp-webhook-signature"]?.trim() || null;
    const headerTsRaw = headers["x-botcamp-webhook-timestamp"]?.trim() || null;
    const rawSigObj =
      payload["signature"] !== null &&
      typeof payload["signature"] === "object" &&
      !Array.isArray(payload["signature"])
        ? (payload["signature"] as Record<string, unknown>)
        : null;
    const parsedSignature =
      headerSig && headerTsRaw && /^\d+$/.test(headerTsRaw)
        ? {
            timestamp_ms: Number.parseInt(headerTsRaw, 10),
            signature_hex: headerSig,
            raw_body: req.rawBody ?? JSON.stringify(payload),
          }
        : rawSigObj &&
            typeof rawSigObj["timestamp_ms"] === "number" &&
            typeof rawSigObj["signature_hex"] === "string" &&
            typeof rawSigObj["raw_body"] === "string"
          ? {
              timestamp_ms: rawSigObj["timestamp_ms"],
              signature_hex: rawSigObj["signature_hex"],
              raw_body: rawSigObj["raw_body"],
            }
          : undefined;

    // 3. In production / disableDemoSeed mode, strictly reject unsigned sandbox webhooks!
    const requiresHmac =
      !ctx.allowUnsignedSandboxWebhooks ||
      process.env["NODE_ENV"] === "production" ||
      process.env["BOTCAMP_DISABLE_DEMO_SEED"] === "true";
    if (requiresHmac) {
      const configuredSecret =
        ctx.billingWebhookSecret ??
        process.env["BOTCAMP_BILLING_WEBHOOK_SECRET"]?.trim() ??
        "";
      if (configuredSecret.length === 0) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Sandbox billing webhooks are disabled in production without a configured HMAC webhook secret.",
        );
      }
      if (parsedSignature === undefined) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Missing sandbox webhook HMAC signature headers (x-botcamp-webhook-signature & x-botcamp-webhook-timestamp).",
        );
      }
    }

    const subId = asOptionalString(payload["subscription_id"]);
    const billableSeats = asOptionalNumber(payload["billable_seats"]);
    const confirmedByActorId = asOptionalString(payload["confirmed_by_actor_id"]);
    const grossAmountCny = asOptionalNumber(payload["gross_amount_cny"]);
    const discountCny = asOptionalNumber(payload["discount_cny"]);
    const refundAmountCny = asOptionalNumber(payload["refund_amount_cny"]);
    const originalInvoiceId = asOptionalString(payload["original_invoice_id"]);
    const occurredAt = asOptionalString(payload["occurred_at"]);
    const revClass = asOptionalString(payload["revenue_recognition_class"]);
    const webhookInput: BcSandboxWebhookInput = {
      webhook_event_id: asOptionalString(payload["webhook_event_id"]) ?? "",
      event_type: (asOptionalString(payload["event_type"]) ??
        "checkout.succeeded") as BcSandboxWebhookInput["event_type"],
      billing_account_id: billingAccountId,
      owner_actor_id: ownerActorId,
      ...(subId !== undefined ? { subscription_id: subId } : {}),
      ...(payload["account_kind"] === "personal" ||
      payload["account_kind"] === "team"
        ? { account_kind: payload["account_kind"] }
        : {}),
      ...(payload["plan_id"] === "free" ||
      payload["plan_id"] === "pro" ||
      payload["plan_id"] === "team" ||
      payload["plan_id"] === "self_hosted"
        ? { plan_id: payload["plan_id"] }
        : {}),
      ...(payload["billing_cycle"] === "none" ||
      payload["billing_cycle"] === "monthly" ||
      payload["billing_cycle"] === "annual"
        ? { billing_cycle: payload["billing_cycle"] }
        : {}),
      ...(billableSeats !== undefined ? { billable_seats: billableSeats } : {}),
      ...(typeof payload["billing_admin_confirmed"] === "boolean"
        ? { billing_admin_confirmed: payload["billing_admin_confirmed"] }
        : {}),
      ...(confirmedByActorId !== undefined
        ? { confirmed_by_actor_id: confirmedByActorId }
        : {}),
      ...(grossAmountCny !== undefined ? { gross_amount_cny: grossAmountCny } : {}),
      ...(discountCny !== undefined ? { discount_cny: discountCny } : {}),
      ...(refundAmountCny !== undefined ? { refund_amount_cny: refundAmountCny } : {}),
      ...(originalInvoiceId !== undefined
        ? { original_invoice_id: originalInvoiceId }
        : {}),
      ...(occurredAt !== undefined ? { occurred_at: occurredAt } : {}),
      ...(typeof payload["is_sandbox"] === "boolean"
        ? { is_sandbox: payload["is_sandbox"] }
        : {}),
      ...(revClass !== undefined ? { revenue_recognition_class: revClass } : {}),
      ...(parsedSignature !== undefined ? { signature: parsedSignature } : {}),
    };
    const result = ctx.store.billing.processSandboxWebhook(webhookInput);
    return { status: 200, body: result };
  }

  if (
    method === "GET" &&
    pathname === "/v1/platform/billing/contribution-preview"
  ) {
    const periodKey = searchParams.get("period_key")?.trim() || "2026-12";
    const rawCap = searchParams.get("subsidy_budget_cap_cny");
    const subsidyCap =
      rawCap && /^\d+(\.\d+)?$/.test(rawCap) ? Number.parseFloat(rawCap) : 100;
    const scenarios = buildMandatoryFourScenarioContributionModels(periodKey);
    const maxedScenario =
      scenarios.find((s) => s.scenario_id === "maxed_plan_quota") ??
      scenarios[0];
    const scaleUpGate = maxedScenario
      ? evaluatePilotScaleUpGate(maxedScenario, {
          subsidy_budget_cap_cny: subsidyCap,
          reconciliation_ok: true,
          safety_controls_healthy: true,
        })
      : null;

    return {
      status: 200,
      body: Object.freeze({
        period_key: periodKey,
        evidence_scope: "E1_sandbox_hypothesis",
        profitability_verified: false,
        real_external_revenue_cny: 0,
        scenarios,
        scale_up_gate: scaleUpGate,
      }),
    };
  }

  // ─── Multi-Platform Cloud Sync Engine (`/v1/platform/sync/*`) ────────────

  if (method === "GET" && pathname === "/v1/platform/sync/status") {
    return {
      status: 200,
      body: ctx.store.cloudSync.getStatus(me.actor_id),
    };
  }

  if (method === "GET" && pathname === "/v1/platform/sync/pull") {
    const rawSince =
      searchParams.get("since_seq")?.trim() ||
      searchParams.get("since")?.trim();
    const sinceSeq =
      rawSince && /^\d+$/.test(rawSince) ? Number.parseInt(rawSince, 10) : 0;
    const rawLimit = searchParams.get("limit")?.trim();
    const limit =
      rawLimit && /^\d+$/.test(rawLimit) ? Number.parseInt(rawLimit, 10) : 200;
    return {
      status: 200,
      body: ctx.store.cloudSync.pullDelta(me.actor_id, sinceSeq, limit),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/sync/push") {
    const payload = asObject(req.body);
    const clientDeviceId =
      asOptionalString(payload["client_device_id"]) ??
      headers["x-client-device-id"] ??
      "";
    const idempotencyKey =
      asOptionalString(payload["idempotency_key"]) ??
      headers["idempotency-key"] ??
      "";
    const result = ctx.store.cloudSync.pushDelta(me.actor_id, {
      client_device_id: clientDeviceId,
      idempotency_key: idempotencyKey,
      bundle: payload["bundle"] as SyncDeltaBundle,
    });
    return { status: 200, body: result };
  }

  if (
    (method === "PUT" || method === "POST") &&
    pathname === "/v1/platform/sync/upstream"
  ) {
    const payload = asObject(req.body);
    const upstreamUrl = asOptionalString(payload["upstream_url"]) ?? "";
    const remoteHandle =
      asOptionalString(payload["remote_handle"]) ??
      asOptionalString(payload["handle"]);
    const password = asOptionalString(payload["password"]);
    const remoteToken =
      asOptionalString(payload["remote_token"]) ??
      asOptionalString(payload["token"]) ??
      asOptionalString(payload["access_token"]);
    const registerIfMissing = asOptionalBoolean(payload["register_if_missing"]);
    const displayName = asOptionalString(payload["display_name"]);
    const autoSync = asOptionalBoolean(payload["auto_sync"]);

    const status = await ctx.store.cloudSync.configureUpstream(me.actor_id, {
      upstream_url: upstreamUrl,
      ...(remoteHandle !== undefined ? { remote_handle: remoteHandle } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(remoteToken !== undefined ? { remote_token: remoteToken } : {}),
      ...(registerIfMissing !== undefined
        ? { register_if_missing: registerIfMissing }
        : {}),
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      ...(autoSync !== undefined ? { auto_sync: autoSync } : {}),
    });
    return { status: 200, body: status };
  }

  if (method === "DELETE" && pathname === "/v1/platform/sync/upstream") {
    return {
      status: 200,
      body: ctx.store.cloudSync.removeUpstream(me.actor_id),
    };
  }

  if (method === "POST" && pathname === "/v1/platform/sync/replicate-now") {
    const result = await ctx.store.cloudSync.replicateWithUpstream(me.actor_id);
    return { status: 200, body: result };
  }

  if (method === "GET" && pathname === "/v1/platform/account/export") {
    // BC05 + BC10 + BC11 Invariant: Always-allowed full personal JSON data export,
    // even when quota_exhausted, downgraded, trial-expired, canceled, or private self-hosted!
    const exportBundle = ctx.store.exportFullAccountDataForActor(me.actor_id);
    const asDownload = searchParams.get("download") === "true";
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      ...(asDownload
        ? {
            headers: Object.freeze({
              "content-disposition": `attachment; filename="botcamp-account-export-${me.handle}.json"`,
            }),
          }
        : {}),
      body: exportBundle,
    };
  }

  throw new BotCampApiError(
    API_ERROR_CODES.NOT_FOUND,
    404,
    `Platform route ${method} ${pathname} not found.`,
  );
}

/**
 * Handles live HTTP `GET /v1/platform/events` SSE streaming directly on Node's
 * `IncomingMessage` / `ServerResponse`, enforcing identical credential isolation.
 */
export function handlePlatformSseHttpRequest(params: {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly parsedUrl: URL;
  readonly normalizedHeaders: Readonly<Record<string, string | undefined>>;
  readonly bearerToken: string | null;
  readonly ctx: PlatformRouteContext;
  readonly assertCredentialBarriers: () => void;
}): void {
  const { req, res, parsedUrl, normalizedHeaders, bearerToken, ctx } = params;
  const correlationId = normalizedHeaders["x-correlation-id"] ?? "corr_default_v1";

  try {
    params.assertCredentialBarriers();
    const sseTicket = parsedUrl.searchParams.get("ticket")?.trim() || null;
    let actor: PublicActorView;
    if (sseTicket !== null) {
      const consumed = ctx.store.consumeSseTicket(sseTicket);
      if (!consumed) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Invalid, expired, or already used SSE ticket.",
        );
      }
      actor = consumed;
    } else {
      actor = resolvePlatformActor({
        ctx,
        headers: normalizedHeaders,
        bearerToken,
        searchParams: parsedUrl.searchParams,
        method: "GET",
      });
    }

    const rawSince =
      normalizedHeaders["last-event-id"] ??
      parsedUrl.searchParams.get("since_seq") ??
      undefined;
    const sinceSeq =
      rawSince && /^\d+$/.test(rawSince.trim())
        ? Number.parseInt(rawSince.trim(), 10)
        : undefined;
    const lastEpoch = parsedUrl.searchParams.get("last_epoch")?.trim() || null;

    const cleanup = ctx.events.attachSseStream({
      res,
      actorId: actor.actor_id,
      actorHandle: actor.handle,
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(lastEpoch !== null ? { lastEpoch } : {}),
    });

    req.on("close", cleanup);
    res.on("close", cleanup);
  } catch (error) {
    if (error instanceof BotCampApiError || error instanceof BcLedgerError) {
      res.statusCode = error.httpStatus;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("x-content-type-options", "nosniff");
      res.end(JSON.stringify(error.toEnvelope(correlationId)));
      return;
    }
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("x-content-type-options", "nosniff");
    res.end(
      JSON.stringify(
        new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          500,
          error instanceof Error ? error.message : "Internal SSE error.",
        ).toEnvelope(correlationId),
      ),
    );
  }
}
