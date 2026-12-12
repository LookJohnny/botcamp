import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AHandoffScope,
  type A2AMoney,
  type A2APermissionProfile,
} from "@botcamp/contracts";

export interface A2AActorRow {
  readonly actor_id: string;
  readonly handle: string;
  readonly display_name: string;
  readonly kind: "human" | "bot";
  readonly avatar_hue: number;
  readonly avatar_emoji: string;
  readonly bio: string;
  readonly role_title: string;
  readonly owner_actor_id: string | null;
  readonly bot_engine: "local_oar" | "cloud_api" | "builtin" | null;
  readonly oar_runtime_family: string | null;
  readonly system_prompt: string;
  readonly default_permission_profile:
    | "read_only_probe"
    | "managed_workspace"
    | null;
  readonly online_state: "online" | "offline" | "busy";
  readonly bot_template_id?: string | null;
  readonly bot_ask_questions?: string;
  readonly bot_reject_rules?: string;
  readonly gatekeeper_enabled?: number;
  readonly gatekeeper_bot_actor_id?: string | null;
  readonly gatekeeper_welcome_tip?: string;
  readonly gatekeeper_rules?: string;
  readonly a2a_card_visibility?: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface A2AStoreHost {
  readonly deploymentMode: "saas" | "private";
  readonly getServerInstanceId: () => string;
  readonly resolveSessionActorId: (params: {
    readonly bearerToken: string | null;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly method: string;
  }) => string | null;
  readonly isRunnerOnlineForOwner: (
    ownerActorId: string,
    oarRuntimeFamily?: string | null,
  ) => boolean;
  readonly enqueueA2ARunnerJob: (params: {
    readonly ownerActorId: string;
    readonly botActorId: string;
    readonly botHandle: string;
    readonly oarRuntimeFamily: string;
    readonly taskId: string | null;
    readonly permissionProfile: "read_only_probe" | "managed_workspace";
    readonly prompt: string;
    readonly sourceProjectDir: string | null;
    readonly dagNodeId: string | null;
    readonly traceId: string;
    readonly spanId: string;
  }) => { readonly jobId: string };
  readonly requestStopRunnerJob: (jobId: string) => void;
  readonly draftCommercialProposalForNegotiation: (params: {
    readonly hostActorId: string;
    readonly clientName: string;
    readonly rawInquiryText: string;
    readonly quotedTotalMinor: number | null;
    readonly quotedCurrency: string;
    readonly deliveryWeeks: number;
  }) => unknown;
  readonly verifySettlementMilestonePaid: (params: {
    readonly taskId: string;
    readonly milestoneId: string;
    readonly hostActorId: string;
    readonly provider: string;
    readonly paymentId: string;
    readonly amountMinor: number;
    readonly currency: string;
  }) => void;
  readonly revertSettlementMilestoneOnDisputeOrRefund: (params: {
    readonly taskId: string;
    readonly milestoneId: string;
    readonly paymentReference: string;
  }) => void;
  readonly publishEvent: (event: {
    readonly type: string;
    readonly actorHandle: string | null;
    readonly targetActorIds: readonly string[] | null;
    readonly payload: Readonly<Record<string, unknown>>;
  }) => void;
  readonly getCliMemoryPrivateText?: ((ownerActorId: string) => string) | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly settlementWebhookSecret?: string | undefined;
}

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null";
  }
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(",")}}`;
  }
  return "null";
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

export function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Buffer {
  const trimmed = input.trim();
  if (!/^[A-Za-z0-9_-]*$/.test(trimmed)) {
    throw new BotCampApiError(
      API_ERROR_CODES.UNAUTHORIZED,
      401,
      "Malformed base64url segment in JWS token.",
    );
  }
  const padLen = (4 - (trimmed.length % 4)) % 4;
  const b64 =
    trimmed.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return Buffer.from(b64, "base64");
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const PERMISSION_PROFILE_RANK: Readonly<
  Record<A2APermissionProfile, number>
> = Object.freeze({
  read_only_probe: 0,
  review_comment_only: 1,
  managed_workspace: 2,
  external_side_effect: 3,
});

export function normalizeAllowedPathEntry(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (
    trimmed.length === 0 ||
    trimmed.includes("\0") ||
    trimmed.split("/").some((seg) => seg === "..")
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid path scope "${rawPath}": path traversal ("..") and empty paths are forbidden.`,
    );
  }
  if (trimmed === "*" || trimmed === ".") {
    return trimmed;
  }
  const stripped = trimmed.replace(/^\.\/+/, "").replace(/\/+$/, "");
  return stripped.length > 0 ? stripped : ".";
}

export function isProtectedSensitivePath(normalizedPath: string): boolean {
  const clean = normalizedPath.replace(/^\/+|\/+$/g, "");
  if (!clean || clean === "*" || clean === ".") {
    return false;
  }
  const segments = clean.split("/");
  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/\*+$/g, "").trim();
    if (!seg) continue;
    if (
      /^(?:\.env(?:\..+)?|\.git|\.ssh|\.aws|\.gnupg|id_rsa|id_ed25519|credentials\.json|memory\.md)$/i.test(
        seg,
      )
    ) {
      return true;
    }
  }
  return false;
}

export function isPathCoveredByParentScope(
  childPathRaw: string,
  parentAllowedPaths: readonly string[],
): boolean {
  const childPath = normalizeAllowedPathEntry(childPathRaw);
  if (isProtectedSensitivePath(childPath)) {
    return false;
  }
  for (const rawParent of parentAllowedPaths) {
    const parent = normalizeAllowedPathEntry(rawParent);
    if (isProtectedSensitivePath(parent)) {
      continue;
    }
    if (parent === "*" || parent === ".") {
      return true;
    }
    const parentPrefix = parent.endsWith("/*")
      ? parent.slice(0, -2)
      : parent;
    if (
      childPath === parentPrefix ||
      childPath.startsWith(`${parentPrefix}/`)
    ) {
      return true;
    }
  }
  return false;
}

export function isForbiddenWebhookIpAddress(ipRaw: string): boolean {
  const ip = ipRaw.trim().replace(/^\[|\]$/g, "").toLowerCase();
  const v = net.isIP(ip);
  if (v === 4) {
    const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a = 0, b = 0] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    ) {
      return true;
    }
    return false;
  }
  if (v === 6) {
    if (ip === "::" || ip === "::1") return true;
    const mappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mappedMatch?.[1]) {
      return isForbiddenWebhookIpAddress(mappedMatch[1]);
    }
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (hexMapped?.[1] && hexMapped[2]) {
      const hi = Number.parseInt(hexMapped[1], 16);
      const lo = Number.parseInt(hexMapped[2], 16);
      const v4 = `${String((hi >> 8) & 255)}.${String(hi & 255)}.${String((lo >> 8) & 255)}.${String(lo & 255)}`;
      return isForbiddenWebhookIpAddress(v4);
    }
    if (
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      ip.startsWith("fe8") ||
      ip.startsWith("fe9") ||
      ip.startsWith("fea") ||
      ip.startsWith("feb") ||
      ip.startsWith("ff") ||
      ip.startsWith("2001:db8")
    ) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Dedicated zero-exception HTTPS callback policy for A2A Push Notification Webhooks (H12).
 * Never inherits local Ollama / HTTP provider exceptions.
 */
export function assertSafeA2AWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'A2A pushNotification requires a non-empty "url".',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid A2A pushNotification URL "${rawUrl}".`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `A2A pushNotification strictly requires "https:" (received "${parsed.protocol}").`,
    );
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      "A2A pushNotification URL must not contain embedded userinfo credentials.",
    );
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/g, "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    /^(?:0x[0-9a-f]+|\d+)$/i.test(host)
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `A2A pushNotification host "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }
  if (net.isIP(host) !== 0 && isForbiddenWebhookIpAddress(host)) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `A2A pushNotification IP "${parsed.hostname}" is blocked by SSRF policy.`,
    );
  }
  return parsed.toString();
}

export interface PinnedWebhookDnsRecord {
  readonly address: string;
  readonly family: 4 | 6;
}

export async function verifyResolvedWebhookIpsSafe(
  rawUrl: string,
  hasInjectedMockFetch: boolean,
): Promise<readonly PinnedWebhookDnsRecord[]> {
  const safe = assertSafeA2AWebhookUrl(rawUrl);
  const parsed = new URL(safe);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/g, "").toLowerCase();
  const ipVer = net.isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    if (isForbiddenWebhookIpAddress(host)) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        400,
        `Webhook IP "${host}" is blocked by SSRF policy.`,
      );
    }
    return Object.freeze([{ address: host, family: ipVer }]);
  }
  if (
    hasInjectedMockFetch &&
    (host.endsWith(".example") ||
      host.endsWith(".example.com") ||
      host.endsWith(".example.org") ||
      host.endsWith(".test"))
  ) {
    return Object.freeze([]);
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      400,
      `Webhook host "${host}" resolved to zero addresses.`,
    );
  }
  const pinned: PinnedWebhookDnsRecord[] = [];
  for (const rec of records) {
    if (isForbiddenWebhookIpAddress(rec.address)) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        400,
        `Webhook host "${host}" resolved to forbidden internal IP "${rec.address}".`,
      );
    }
    pinned.push({
      address: rec.address,
      family: rec.family === 6 ? 6 : 4,
    });
  }
  return Object.freeze(pinned);
}

export function computeScopeSha256(scope: A2AHandoffScope): string {
  return sha256Hex(canonicalJson(scope));
}

export function isValidPersistedHandoffScope(
  raw: unknown,
): raw is A2AHandoffScope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const obj = raw as Record<string, unknown>;
  const isStrArr = (v: unknown): boolean =>
    Array.isArray(v) && v.every((x) => typeof x === "string");
  if (
    !isStrArr(obj["resource_ids"]) ||
    !isStrArr(obj["allowed_paths"]) ||
    !isStrArr(obj["tool_names"]) ||
    !isStrArr(obj["recipient_bot_handles"])
  ) {
    return false;
  }
  const validTools = new Set([
    "context.read",
    "artifact.read",
    "agent.discover",
    "handoff.propose",
    "task.escalate",
    "artifact.submit_version",
  ]);
  if (!(obj["tool_names"] as string[]).every((t) => validTools.has(t))) {
    return false;
  }
  const prof = obj["permission_profile"];
  if (
    prof !== "read_only_probe" &&
    prof !== "review_comment_only" &&
    prof !== "managed_workspace" &&
    prof !== "external_side_effect"
  ) {
    return false;
  }
  if (
    typeof obj["max_tokens"] !== "number" ||
    !Number.isSafeInteger(obj["max_tokens"]) ||
    obj["max_tokens"] < 0
  ) {
    return false;
  }
  if (
    typeof obj["max_depth"] !== "number" ||
    !Number.isSafeInteger(obj["max_depth"]) ||
    obj["max_depth"] < 0
  ) {
    return false;
  }
  if (
    typeof obj["max_nodes"] !== "number" ||
    !Number.isSafeInteger(obj["max_nodes"]) ||
    obj["max_nodes"] < 1
  ) {
    return false;
  }
  const mc = obj["max_cost"];
  if (!mc || typeof mc !== "object" || Array.isArray(mc)) {
    return false;
  }
  const mcObj = mc as Record<string, unknown>;
  if (
    typeof mcObj["amount_minor"] !== "number" ||
    !Number.isSafeInteger(mcObj["amount_minor"]) ||
    mcObj["amount_minor"] < 0 ||
    typeof mcObj["currency"] !== "string" ||
    mcObj["currency"].trim().length === 0
  ) {
    return false;
  }
  return true;
}

function buildNumericLeakVariants(
  money: A2AMoney,
  opts?: { readonly exactOnly?: boolean },
): readonly string[] {
  if (!Number.isSafeInteger(money.amount_minor) || money.amount_minor <= 0) {
    return [];
  }
  const exactOnly = opts?.exactOnly === true;
  const major = money.amount_minor / 100;
  const variants = new Set<string>();
  const cur = money.currency.trim().toUpperCase();
  if (major > 0) {
    const fixed2 = major.toFixed(2);
    variants.add(fixed2);
    variants.add(`${cur} ${fixed2}`);
    variants.add(`${fixed2} ${cur}`);
    if (major >= 1 || !Number.isInteger(major)) {
      variants.add(String(major));
      variants.add(`${cur} ${String(major)}`);
      variants.add(`${String(major)} ${cur}`);
    }
    variants.add(major.toLocaleString("en-US"));
    variants.add(
      major.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    );
    if (
      !Number.isInteger(major) &&
      (!exactOnly || money.amount_minor % 10 === 0)
    ) {
      const fixed1 = major.toFixed(1);
      variants.add(fixed1);
      variants.add(`${cur} ${fixed1}`);
      variants.add(`${fixed1} ${cur}`);
    }
    const dotForms =
      major < 1
        ? new Set<string>([
            fixed2.slice(1),
            String(major).slice(1),
            ...(!exactOnly || money.amount_minor % 10 === 0
              ? [major.toFixed(1).slice(1)]
              : []),
          ])
        : new Set<string>();
    for (const dc of dotForms) {
      if (dc.startsWith(".")) {
        variants.add(dc);
        variants.add(`${cur} ${dc}`);
        variants.add(`${dc} ${cur}`);
      }
    }
    if (cur === "CNY" || cur === "RMB") {
      variants.add(`¥${fixed2}`);
      variants.add(`${fixed2} ¥`);
      variants.add(`￥${fixed2}`);
      variants.add(`${fixed2} ￥`);
      variants.add(`${fixed2}元`);
      variants.add(`${fixed2}人民币`);
      variants.add(`RMB ${fixed2}`);
      variants.add(`${fixed2} RMB`);
      variants.add(`¥${String(major)}`);
      variants.add(`${String(major)} ¥`);
      variants.add(`￥${String(major)}`);
      variants.add(`${String(major)} ￥`);
      variants.add(`${String(major)}元`);
      variants.add(`${String(major)}人民币`);
    } else if (cur === "USD") {
      variants.add(`$${fixed2}`);
      variants.add(`$ ${fixed2}`);
      variants.add(`${fixed2} $`);
      variants.add(`US$${fixed2}`);
      variants.add(`${fixed2} US$`);
      variants.add(`${fixed2}美元`);
      variants.add(`${fixed2}美金`);
      variants.add(`$${String(major)}`);
      variants.add(`${String(major)} $`);
      variants.add(`US$${String(major)}`);
      variants.add(`${String(major)} US$`);
      variants.add(`${String(major)}美元`);
      variants.add(`${String(major)}美金`);
      if (major < 1) {
        for (const dc of dotForms) {
          if (!dc.startsWith(".")) continue;
          variants.add(`$${dc}`);
          variants.add(`${dc} $`);
          variants.add(`US$${dc}`);
          variants.add(`${dc} US$`);
          variants.add(`${dc}美元`);
          variants.add(`${dc}美金`);
        }
        variants.add(`${String(money.amount_minor)} cents`);
        variants.add(`${String(money.amount_minor)} cent`);
        variants.add(`${String(money.amount_minor)}¢`);
      }
    } else if (cur === "EUR") {
      variants.add(`€${fixed2}`);
      variants.add(`${fixed2} €`);
      variants.add(`€${String(major)}`);
      variants.add(`${String(major)} €`);
      for (const dc of dotForms) {
        if (dc.startsWith(".")) {
          variants.add(`€${dc}`);
          variants.add(`${dc} €`);
        }
      }
      if (major < 1) {
        variants.add(`${String(money.amount_minor)} cents`);
        variants.add(`${String(money.amount_minor)} cent`);
        variants.add(`${String(money.amount_minor)}¢`);
      }
    } else if (cur === "GBP") {
      variants.add(`£${fixed2}`);
      variants.add(`${fixed2} £`);
      variants.add(`£${String(major)}`);
      variants.add(`${String(major)} £`);
      for (const dc of dotForms) {
        if (dc.startsWith(".")) {
          variants.add(`£${dc}`);
          variants.add(`${dc} £`);
        }
      }
      if (major < 1) {
        variants.add(`${String(money.amount_minor)} pence`);
        variants.add(`${String(money.amount_minor)}p`);
      }
    }
    if ((cur === "CNY" || cur === "RMB") && major < 1) {
      for (const dc of dotForms) {
        if (!dc.startsWith(".")) continue;
        variants.add(`¥${dc}`);
        variants.add(`${dc} ¥`);
        variants.add(`￥${dc}`);
        variants.add(`${dc} ￥`);
        variants.add(`${dc}元`);
        variants.add(`${dc}人民币`);
        variants.add(`CNY ${dc}`);
        variants.add(`${dc} CNY`);
        variants.add(`RMB ${dc}`);
        variants.add(`${dc} RMB`);
      }
      variants.add(`${String(money.amount_minor)}分`);
      if (money.amount_minor >= 10) {
        const jiao = Math.floor(money.amount_minor / 10);
        const remFen = money.amount_minor % 10;
        if (remFen === 0) {
          variants.add(`${String(jiao)}角`);
          variants.add(`${String(jiao)}毛`);
        } else {
          variants.add(`${String(jiao)}角${String(remFen)}分`);
          variants.add(`${String(jiao)}毛${String(remFen)}分`);
          variants.add(`${String(jiao)}角${String(remFen)}`);
          variants.add(`${String(jiao)}毛${String(remFen)}`);
        }
      }
    }
  }
  if (money.amount_minor >= 100) {
    variants.add(String(money.amount_minor));
  }
  if (cur === "CNY" || cur === "RMB") {
    const wan = major / 10_000;
    if (wan >= 0.05) {
      const rawWanCandidates = exactOnly
        ? [String(wan), wan.toFixed(2), wan.toFixed(1)]
        : [
            String(wan),
            String(Math.round(wan * 10_000) / 10_000),
            String(Math.round(wan * 100) / 100),
            String(Math.round(wan * 10) / 10),
            wan.toFixed(2),
            wan.toFixed(1),
          ];
      const wanCandidates = new Set<string>();
      for (const w of rawWanCandidates) {
        const parsed = Number(w);
        if (!Number.isFinite(parsed) || parsed <= 0) continue;
        if (exactOnly && Math.round(parsed * 1_000_000) !== money.amount_minor) {
          continue;
        }
        wanCandidates.add(w);
        if (w.startsWith("0.")) {
          wanCandidates.add(w.slice(1));
        }
      }
      for (const wanStr of wanCandidates) {
        if (!wanStr || wanStr === "0" || wanStr === "0.0" || wanStr === "0.00") {
          continue;
        }
        variants.add(`${wanStr}万`);
        variants.add(`${wanStr} 万`);
        variants.add(`${wanStr}w`);
        variants.add(`${wanStr}W`);
        variants.add(`${wanStr}万元`);
        variants.add(`¥${wanStr}万`);
        variants.add(`￥${wanStr}万`);
      }
    }
    const qian = major / 1_000;
    if (qian >= 0.1 && qian < 1000) {
      const rawQianCandidates = exactOnly
        ? [String(qian), qian.toFixed(2), qian.toFixed(1)]
        : [
            String(qian),
            String(Math.round(qian * 100) / 100),
            String(Math.round(qian * 10) / 10),
            qian.toFixed(2),
            qian.toFixed(1),
          ];
      const qianCandidates = new Set<string>();
      for (const q of rawQianCandidates) {
        const parsed = Number(q);
        if (!Number.isFinite(parsed) || parsed <= 0) continue;
        if (exactOnly && Math.round(parsed * 100_000) !== money.amount_minor) {
          continue;
        }
        qianCandidates.add(q);
        if (q.startsWith("0.")) {
          qianCandidates.add(q.slice(1));
        }
      }
      for (const qStr of qianCandidates) {
        variants.add(`${qStr}千`);
        variants.add(`${qStr}千元`);
        variants.add(`${qStr}k`);
        variants.add(`${qStr}K`);
      }
    }
  } else {
    if (cur === "USD") {
      variants.add(`$${String(major)}`);
      variants.add(`$${major.toFixed(2)}`);
      variants.add(`$${major.toLocaleString("en-US")}`);
      variants.add(
        `$${major.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}`,
      );
    }
    const kVal = major / 1_000;
    if (kVal >= 0.1) {
      const rawKCandidates = exactOnly
        ? [String(kVal), kVal.toFixed(2), kVal.toFixed(1)]
        : [
            String(kVal),
            String(Math.round(kVal * 100) / 100),
            String(Math.round(kVal * 10) / 10),
            kVal.toFixed(2),
            kVal.toFixed(1),
          ];
      const kCandidates = new Set<string>();
      for (const k of rawKCandidates) {
        const parsed = Number(k);
        if (!Number.isFinite(parsed) || parsed <= 0) continue;
        if (exactOnly && Math.round(parsed * 100_000) !== money.amount_minor) {
          continue;
        }
        kCandidates.add(k);
        if (k.startsWith("0.")) {
          kCandidates.add(k.slice(1));
        }
      }
      const sym =
        cur === "USD" ? "$" : cur === "EUR" ? "€" : cur === "GBP" ? "£" : "";
      for (const kStr of kCandidates) {
        if (!kStr || kStr === "0") continue;
        if (sym) {
          variants.add(`${sym}${kStr}k`);
          variants.add(`${sym}${kStr}K`);
          variants.add(`${kStr}k ${sym}`);
          variants.add(`${kStr}K ${sym}`);
        }
        variants.add(`${kStr}k`);
        variants.add(`${kStr}K`);
        variants.add(`${kStr}k ${cur}`);
        variants.add(`${cur} ${kStr}k`);
      }
    }
  }
  return Array.from(variants).filter((v) => v.length >= 2);
}

/**
 * Bilateral Asymmetric Reserve & Privacy Outbound Firewall.
 * Ensures zero bytes of buyer max ceiling, seller reserve floor, `host_only_pricing_intel`,
 * `MEMORY.md` private notes, or host filesystem paths ever cross an A2A outbound boundary.
 */
function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function tokenizeReserveVariant(raw: string): readonly string[] {
  const norm = raw.replace(/\s+/g, " ").trim();
  const atoms = norm.match(
    /\d[\d,]*(?:\.\d+)?|\.\d+|[¥￥$€£¢]+|[A-Za-z]+|[\u4e00-\u9fa5]/gu,
  );
  return atoms && atoms.length > 0 ? atoms : [norm];
}

function canonicalReserveVariantKey(raw: string): string {
  return tokenizeReserveVariant(raw).join(" ").toLowerCase();
}

function buildFlexibleReserveRegex(token: string): RegExp {
  const atoms = tokenizeReserveVariant(token);
  const first = atoms[0] ?? "";
  const last = atoms[atoms.length - 1] ?? "";
  const prefixGuard = /^\d/.test(first)
    ? "(?<![.\\d])"
    : /^\.\d/.test(first)
      ? "(?<!\\d)"
      : /^[A-Za-z]/.test(first)
        ? "(?<![A-Za-z])"
        : "";
  const suffixGuard = /\d$/.test(last)
    ? "(?!\\d)"
    : /[A-Za-z]$/.test(last)
      ? "(?![A-Za-z])"
      : "";
  const body = atoms
    .map((atom) => escapeRegExpLiteral(atom).replace(/,/g, ",\\s*"))
    .join("\\s*");
  return new RegExp(`${prefixGuard}${body}${suffixGuard}`, "giu");
}

export function scrubOutboundA2AText(params: {
  readonly rawText: string;
  readonly privatePhrases?: readonly string[];
  readonly forbiddenReserves?: readonly A2AMoney[];
  readonly allowedPublicAmounts?: readonly (A2AMoney | null | undefined)[];
}): {
  readonly text: string;
  readonly scrubbed: boolean;
} {
  // Normalize CRLF -> LF and collapse horizontal whitespace runs while preserving `\n` line boundaries!
  let cleaned = params.rawText
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .trim();
  let scrubbed = false;

  const applyRegex = (re: RegExp, replacement: string): void => {
    const next = cleaned.replace(re, replacement);
    if (next !== cleaned) {
      scrubbed = true;
      cleaned = next;
    }
  };

  // 1. Filesystem paths & sensitive internal keys
  applyRegex(/file:\/\/\/[^\s"'`<>|)，。；、）)】]+/giu, "[redacted-path]");
  applyRegex(
    /(?<![A-Za-z0-9._-])(?:\/private)?\/(?:Users|home|var|tmp|opt|srv|etc|root|usr|mnt|Volumes|workspaces?|app|data)\/[^\s"'`<>|)，。；、）)】]+/gu,
    "[redacted-path]",
  );
  applyRegex(
    /(?<![A-Za-z0-9._:%/\u4e00-\u9fa5-])\/(?!\?)(?:[A-Za-z0-9._\u4e00-\u9fa5-]+\/)+[A-Za-z0-9._@\u4e00-\u9fa5-]+\/?/gu,
    "[redacted-path]",
  );
  applyRegex(
    /(?<![A-Za-z0-9._-])~\/[^\s"'`<>|)，。；、）)】]+/gu,
    "[redacted-path]",
  );
  applyRegex(
    /(?<![A-Za-z0-9._/-])[A-Za-z]:[\\/][^\s"'`<>|)，。；、）)】]+/giu,
    "[redacted-path]",
  );
  applyRegex(
    /\b(?:min_price_floor|min_price_minor|floor_minor|private_max_budget_ceiling|private_non_disclosable_notes|host_only_pricing_intel|internal_guardrail_only|suggested_quote_range_minor|total_estimated_person_days|MEMORY\.md)\b[^\n。；;]*/giu,
    "[已隔离私域策略]",
  );
  applyRegex(
    /(?:内部底价|最低底价|底价红线|最高预算上限|最高底牌|心理底价|保留底价)\s*[:：=为是]?\s*[¥￥$]?\s*[\d,.]+\s*(?:万|千|元|人民币|美元|美金|w|k|usd|cny|rmb)?/giu,
    "[已隔离底牌]",
  );

  // 2. Private phrases & clauses (from `private_non_disclosable_notes`, `reject_rules`, `MEMORY.md`, `commercial_pricing_rules`)
  if (params.privatePhrases && params.privatePhrases.length > 0) {
    const candidateTokens = new Set<string>();
    for (const rawPhrase of params.privatePhrases) {
      const whole = rawPhrase.replace(/\s+/g, " ").trim();
      if (whole.length >= 2) {
        candidateTokens.add(whole);
      }
      for (const line of rawPhrase.split(/[\r\n]+/u)) {
        const trimmedLine = line
          .replace(/^[-*#\d.)\s]+/u, "")
          .replace(/\s+/g, " ")
          .trim();
        if (trimmedLine.length >= 2) {
          candidateTokens.add(trimmedLine);
        }
        // Split on sentence/clause delimiters (avoid ASCII comma so `$12,345.67` stays intact!)
        for (const clause of trimmedLine.split(/[，；;。|｜]+/u)) {
          const c = clause.replace(/\s+/g, " ").trim();
          if (c.length >= 2) {
            candidateTokens.add(c);
          }
        }
      }
    }
    const sortedPhrases = Array.from(candidateTokens).sort(
      (a, b) => b.length - a.length,
    );
    for (const seg of sortedPhrases) {
      const flexPattern = escapeRegExpLiteral(seg).replace(/ /g, "\\s+");
      const segRe = new RegExp(flexPattern, "gu");
      if (segRe.test(cleaned)) {
        cleaned = cleaned.replace(segRe, "[已隔离私域条款]");
        scrubbed = true;
      }
    }
  }

  // 3. Exact numeric/colloquial reserve amounts (when distinct from explicitly allowed public offer price)
  if (params.forbiddenReserves && params.forbiddenReserves.length > 0) {
    const allowedSet = new Set<string>();
    for (const pubAmt of params.allowedPublicAmounts ?? []) {
      if (pubAmt) {
        for (const v of buildNumericLeakVariants(pubAmt, { exactOnly: true })) {
          allowedSet.add(canonicalReserveVariantKey(v));
        }
      }
    }
    for (const reserve of params.forbiddenReserves) {
      const variants = [...buildNumericLeakVariants(reserve)].sort(
        (a: string, b: string) => b.length - a.length,
      );
      for (const token of variants) {
        if (allowedSet.has(canonicalReserveVariantKey(token))) {
          continue;
        }
        if (/^\d+$/.test(token)) {
          const numRe = new RegExp(`(?<!\\d)${token}(?!\\d)`, "g");
          if (numRe.test(cleaned)) {
            cleaned = cleaned.replace(numRe, "[已隐藏底牌]");
            scrubbed = true;
          }
        } else {
          // Match case-insensitively across arbitrary whitespace variations between currency symbols, numbers, and units (`99   ¢`, `$\n.99`, `99   分`, `9\t角`)
          const resRe = buildFlexibleReserveRegex(token);
          if (resRe.test(cleaned)) {
            cleaned = cleaned.replace(resRe, "[已隐藏底牌]");
            scrubbed = true;
          }
        }
      }
    }
  }

  cleaned = cleaned
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text: cleaned, scrubbed };
}

export function initA2ASchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS a2a_signing_keys (
      kid TEXT PRIMARY KEY,
      public_jwk_json TEXT NOT NULL,
      public_pem TEXT NOT NULL,
      private_pem TEXT NOT NULL,
      thumbprint TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS a2a_owner_epochs (
      owner_actor_id TEXT PRIMARY KEY,
      revocation_epoch INTEGER NOT NULL DEFAULT 1,
      policy_version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS a2a_bot_revocation_cutoffs_v2 (
      owner_actor_id TEXT NOT NULL,
      bot_actor_id TEXT NOT NULL,
      revoked_before_iat INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_actor_id, bot_actor_id)
    );

    CREATE TABLE IF NOT EXISTS a2a_revocations (
      jti TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL,
      bot_actor_id TEXT DEFAULT NULL,
      reason TEXT NOT NULL DEFAULT '',
      revoked_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_revocations_owner ON a2a_revocations(owner_actor_id);
    CREATE INDEX IF NOT EXISTS idx_a2a_revocations_bot ON a2a_revocations(bot_actor_id);

    CREATE TABLE IF NOT EXISTS a2a_bot_revocation_cutoffs (
      bot_actor_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL,
      revoked_before_iat INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS a2a_caller_charge_auths (
      authorization_id TEXT PRIMARY KEY,
      payer_owner_id TEXT NOT NULL,
      payee_owner_id TEXT NOT NULL,
      target_bot_handle TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'CNY',
      max_charge_minor INTEGER NOT NULL DEFAULT 0,
      max_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      consumed_tokens INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'settled', 'released', 'expired')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_caller_charge_payer ON a2a_caller_charge_auths(payer_owner_id, status);

    CREATE TABLE IF NOT EXISTS a2a_negotiation_sessions (
      session_id TEXT PRIMARY KEY,
      trace_id TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('post', 'profile', 'direct_a2a')),
      source_post_id TEXT DEFAULT NULL,
      topic_title TEXT NOT NULL,
      delegate_bot_actor_id TEXT NOT NULL,
      delegate_bot_handle TEXT NOT NULL,
      delegate_bot_display_name TEXT NOT NULL,
      delegate_owner_actor_id TEXT NOT NULL,
      delegate_owner_handle TEXT NOT NULL,
      delegate_owner_display_name TEXT NOT NULL,
      delegate_grant_id TEXT NOT NULL,
      gatekeeper_bot_actor_id TEXT NOT NULL,
      gatekeeper_bot_handle TEXT NOT NULL,
      gatekeeper_bot_display_name TEXT NOT NULL,
      gatekeeper_owner_actor_id TEXT NOT NULL,
      gatekeeper_owner_handle TEXT NOT NULL,
      gatekeeper_owner_display_name TEXT NOT NULL,
      gatekeeper_grant_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('opening', 'negotiating', 'awaiting_owners', 'closed')),
      terminal_outcome TEXT DEFAULT NULL CHECK (terminal_outcome IS NULL OR terminal_outcome IN ('matched', 'mismatched', 'escalate_to_human')),
      stop_reason TEXT DEFAULT NULL CHECK (stop_reason IS NULL OR stop_reason IN ('matched', 'mismatched', 'escalate_to_human', 'turn_limit', 'token_limit', 'duplicate_semantic', 'timeout', 'revoked')),
      max_turns INTEGER NOT NULL DEFAULT 4 CHECK (max_turns IN (3, 4, 5)),
      turns_used INTEGER NOT NULL DEFAULT 0,
      token_limit INTEGER NOT NULL DEFAULT 6000,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      tokens_reserved INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT DEFAULT NULL,
      deadline_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_neg_delegate_owner ON a2a_negotiation_sessions(delegate_owner_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_neg_gatekeeper_owner ON a2a_negotiation_sessions(gatekeeper_owner_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_neg_idem ON a2a_negotiation_sessions(delegate_owner_actor_id, idempotency_key);

    CREATE TABLE IF NOT EXISTS a2a_negotiation_turns (
      turn_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES a2a_negotiation_sessions(session_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      sender_side TEXT NOT NULL CHECK (sender_side IN ('delegate', 'gatekeeper')),
      sender_bot_handle TEXT NOT NULL,
      sender_bot_display_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('offer', 'counter', 'clarify', 'accept', 'decline', 'escalate')),
      public_message TEXT NOT NULL,
      offer_json TEXT NOT NULL,
      reply_to_seq INTEGER DEFAULT NULL,
      idempotency_key TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      semantic_fingerprint TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reserve_firewall_scrubbed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_neg_turns_session ON a2a_negotiation_turns(session_id, seq ASC);

    CREATE TABLE IF NOT EXISTS a2a_owner_conclusion_cards (
      card_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES a2a_negotiation_sessions(session_id) ON DELETE CASCADE,
      owner_actor_id TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('delegate', 'gatekeeper')),
      shared_terms_sha256 TEXT NOT NULL,
      terminal_outcome TEXT NOT NULL CHECK (terminal_outcome IN ('matched', 'mismatched', 'escalate_to_human')),
      summary_zh TEXT NOT NULL,
      agreed_offer_json TEXT DEFAULT NULL,
      unresolved_items_json TEXT NOT NULL DEFAULT '[]',
      decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'accepted', 'rejected')),
      decision_note TEXT DEFAULT NULL,
      linked_deal_task_id TEXT DEFAULT NULL,
      decided_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, side)
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_cards_owner ON a2a_owner_conclusion_cards(owner_actor_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS a2a_wire_tasks (
      task_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      trace_id TEXT NOT NULL,
      caller_actor_id TEXT DEFAULT NULL,
      target_bot_actor_id TEXT NOT NULL,
      target_bot_handle TEXT NOT NULL,
      target_owner_actor_id TEXT DEFAULT NULL,
      state TEXT NOT NULL CHECK (state IN ('submitted', 'working', 'input-required', 'completed', 'canceled', 'failed')),
      status_json TEXT NOT NULL,
      history_json TEXT NOT NULL DEFAULT '[]',
      artifacts_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_wire_tasks_caller ON a2a_wire_tasks(caller_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_wire_tasks_target ON a2a_wire_tasks(target_bot_handle, updated_at DESC);

    CREATE TABLE IF NOT EXISTS a2a_task_events (
      event_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES a2a_wire_tasks(task_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      trace_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('status', 'artifact')),
      status_json TEXT DEFAULT NULL,
      artifact_json TEXT DEFAULT NULL,
      is_final INTEGER NOT NULL DEFAULT 0,
      payload_sha256 TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      UNIQUE(task_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_task_events_seq ON a2a_task_events(task_id, seq ASC);

    CREATE TABLE IF NOT EXISTS a2a_push_notifications (
      task_id TEXT PRIMARY KEY REFERENCES a2a_wire_tasks(task_id) ON DELETE CASCADE,
      caller_actor_id TEXT DEFAULT NULL,
      url TEXT NOT NULL,
      token TEXT DEFAULT NULL,
      auth_schemes_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS a2a_preauthorizations (
      preauthorization_id TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL,
      source_bot_handle TEXT DEFAULT NULL,
      target_bot_handle TEXT NOT NULL,
      allowed_paths_json TEXT NOT NULL DEFAULT '["*"]',
      max_tokens INTEGER NOT NULL DEFAULT 8000,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_preauth_owner ON a2a_preauthorizations(owner_actor_id, target_bot_handle);

    CREATE TABLE IF NOT EXISTS a2a_handoff_proposals (
      proposal_id TEXT PRIMARY KEY,
      trace_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      source_bot_id TEXT NOT NULL,
      source_bot_handle TEXT NOT NULL,
      source_bot_display_name TEXT NOT NULL,
      target_bot_id TEXT NOT NULL,
      target_bot_handle TEXT NOT NULL,
      target_bot_display_name TEXT NOT NULL,
      owner_actor_id TEXT NOT NULL,
      pinned_version_id TEXT DEFAULT NULL,
      pinned_sha256 TEXT DEFAULT NULL,
      goal_summary TEXT NOT NULL,
      requested_scope_json TEXT NOT NULL,
      proposal_sha256 TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('auto_dispatched', 'awaiting_human_approval', 'human_approved_dispatched', 'rejected', 'denied_by_policy')),
      policy_decision_json TEXT NOT NULL,
      dispatched_handoff_id TEXT DEFAULT NULL,
      dispatched_dag_node_id TEXT DEFAULT NULL,
      decision_note TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_proposals_owner ON a2a_handoff_proposals(owner_actor_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_proposals_task ON a2a_handoff_proposals(task_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_proposals_idem ON a2a_handoff_proposals(owner_actor_id, idempotency_key);

    CREATE TABLE IF NOT EXISTS a2a_dag_runs (
      run_id TEXT PRIMARY KEY,
      root_task_id TEXT NOT NULL,
      title TEXT NOT NULL,
      trace_id TEXT NOT NULL,
      owner_actor_id TEXT NOT NULL,
      max_depth INTEGER NOT NULL DEFAULT 4,
      max_nodes INTEGER NOT NULL DEFAULT 16,
      max_parallel INTEGER NOT NULL DEFAULT 4,
      total_budget_tokens INTEGER NOT NULL DEFAULT 16000,
      status TEXT NOT NULL CHECK (status IN ('running', 'waiting_runner', 'completed', 'failed', 'canceled')),
      aggregated_summary TEXT DEFAULT NULL,
      deadline_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_runs_owner ON a2a_dag_runs(owner_actor_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_runs_task ON a2a_dag_runs(root_task_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS a2a_dag_nodes (
      node_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES a2a_dag_runs(run_id) ON DELETE CASCADE,
      node_key TEXT NOT NULL,
      seq_order INTEGER NOT NULL DEFAULT 0,
      label TEXT NOT NULL,
      role_tag TEXT NOT NULL DEFAULT 'worker',
      primary_bot_handle TEXT NOT NULL,
      active_bot_handle TEXT NOT NULL,
      fallback_bot_handles_json TEXT NOT NULL DEFAULT '[]',
      dependency_node_ids_json TEXT NOT NULL DEFAULT '[]',
      depth INTEGER NOT NULL DEFAULT 1,
      permission_profile TEXT NOT NULL DEFAULT 'read_only_probe',
      allocated_tokens INTEGER NOT NULL DEFAULT 2000,
      join_mode TEXT NOT NULL DEFAULT 'all' CHECK (join_mode IN ('all', 'quorum', 'best_effort')),
      min_success INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL CHECK (state IN ('blocked', 'ready', 'waiting_runner', 'running', 'input_required', 'succeeded', 'failed', 'canceled')),
      prompt TEXT NOT NULL,
      result_summary TEXT DEFAULT NULL,
      result_artifact_sha256 TEXT DEFAULT NULL,
      failed_branches_disclosure_json TEXT NOT NULL DEFAULT '[]',
      active_runner_job_id TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_nodes_run ON a2a_dag_nodes(run_id, seq_order ASC);
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_nodes_state ON a2a_dag_nodes(state);

    CREATE TABLE IF NOT EXISTS a2a_dag_attempts (
      attempt_id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES a2a_dag_nodes(node_id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES a2a_dag_runs(run_id) ON DELETE CASCADE,
      attempt_no INTEGER NOT NULL,
      assigned_bot_handle TEXT NOT NULL,
      is_fallback INTEGER NOT NULL DEFAULT 0,
      runner_job_id TEXT DEFAULT NULL,
      lease_owner TEXT DEFAULT NULL,
      lease_epoch INTEGER NOT NULL DEFAULT 1,
      lease_expires_at TEXT DEFAULT NULL,
      heartbeat_at TEXT DEFAULT NULL,
      span_id TEXT NOT NULL,
      parent_span_id TEXT DEFAULT NULL,
      linked_span_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'fenced_stale', 'canceled')),
      output_summary TEXT DEFAULT NULL,
      output_sha256 TEXT DEFAULT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_attempts_node ON a2a_dag_attempts(node_id, attempt_no ASC);
    CREATE INDEX IF NOT EXISTS idx_a2a_dag_attempts_job ON a2a_dag_attempts(runner_job_id);

    CREATE TABLE IF NOT EXISTS a2a_trace_spans (
      span_id TEXT PRIMARY KEY,
      trace_id TEXT NOT NULL,
      owner_actor_id TEXT NOT NULL,
      peer_owner_actor_id TEXT DEFAULT NULL,
      parent_span_id TEXT DEFAULT NULL,
      linked_span_ids_json TEXT NOT NULL DEFAULT '[]',
      kind TEXT NOT NULL CHECK (kind IN ('negotiation_turn', 'a2a_rpc', 'reverse_mcp_tool', 'dag_node_attempt', 'settlement_verify')),
      actor_handle TEXT NOT NULL,
      operation TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('ok', 'running', 'error', 'fenced')),
      summary TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_trace_spans_trace ON a2a_trace_spans(trace_id, started_at ASC);

    CREATE TABLE IF NOT EXISTS a2a_issued_grants (
      jti TEXT PRIMARY KEY,
      token_kind TEXT NOT NULL CHECK (token_kind IN ('passport', 'obo', 'reverse_mcp')),
      owner_actor_id TEXT NOT NULL,
      bot_actor_id TEXT NOT NULL,
      parent_jti TEXT DEFAULT NULL,
      expires_at_sec INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_issued_grants_parent ON a2a_issued_grants(parent_jti);
    CREATE INDEX IF NOT EXISTS idx_a2a_issued_grants_owner ON a2a_issued_grants(owner_actor_id);

    CREATE TABLE IF NOT EXISTS a2a_reverse_tool_grants (
      jti TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL,
      bot_actor_id TEXT NOT NULL,
      bot_handle TEXT NOT NULL,
      task_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      lease_epoch INTEGER NOT NULL,
      grant_id TEXT NOT NULL,
      scope_json TEXT NOT NULL,
      scope_sha256 TEXT NOT NULL,
      policy_version INTEGER NOT NULL DEFAULT 1,
      revocation_epoch INTEGER NOT NULL DEFAULT 1,
      expires_at_sec INTEGER NOT NULL,
      revoked_at TEXT DEFAULT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_rev_grants_job ON a2a_reverse_tool_grants(job_id);

    CREATE TABLE IF NOT EXISTS a2a_artifact_submissions (
      submission_key TEXT PRIMARY KEY,
      owner_actor_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      artifact_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS a2a_milestone_evidences (
      evidence_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      milestone_id TEXT NOT NULL,
      owner_actor_id TEXT NOT NULL,
      locked_revision INTEGER NOT NULL,
      artifact_sha256 TEXT NOT NULL,
      criteria_sha256 TEXT NOT NULL,
      verifier_id TEXT NOT NULL,
      checks_json TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('pass', 'fail', 'needs_human')),
      verified_at TEXT NOT NULL,
      signature TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_evidences_ms ON a2a_milestone_evidences(milestone_id, verified_at DESC);

    CREATE TABLE IF NOT EXISTS a2a_settlement_events (
      provider TEXT NOT NULL,
      provider_event_id TEXT NOT NULL,
      merchant_account_id TEXT NOT NULL,
      payment_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      milestone_id TEXT NOT NULL,
      locked_revision INTEGER NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('settled', 'refunded', 'disputed')),
      payload_sha256 TEXT NOT NULL,
      receipt_id TEXT NOT NULL,
      processed_at TEXT NOT NULL,
      PRIMARY KEY (provider, provider_event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_settlement_ev_payment ON a2a_settlement_events(provider, merchant_account_id, payment_id);

    CREATE TABLE IF NOT EXISTS a2a_settlement_receipts (
      receipt_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      milestone_id TEXT NOT NULL,
      locked_revision INTEGER NOT NULL,
      provider TEXT NOT NULL,
      merchant_account_id TEXT NOT NULL,
      provider_event_id TEXT NOT NULL,
      payment_id TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('settled', 'refunded', 'disputed')),
      verified_at TEXT NOT NULL,
      signature TEXT NOT NULL,
      UNIQUE(provider, merchant_account_id, payment_id),
      UNIQUE(provider, provider_event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_settlement_ms ON a2a_settlement_receipts(milestone_id);

    CREATE TABLE IF NOT EXISTS a2a_escrow_challenges (
      challenge_id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL,
      blob_sha256 TEXT NOT NULL,
      task_id TEXT NOT NULL,
      milestone_id TEXT DEFAULT NULL,
      locked_revision INTEGER NOT NULL,
      amount_due_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      unlock_policy TEXT NOT NULL,
      status_url TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_a2a_challenges_asset ON a2a_escrow_challenges(asset_id, created_at DESC);
  `);

  const ensureCol = (table: string, col: string, def: string): void => {
    const cols = db
      .prepare(`PRAGMA table_info(${table})`)
      .all() as { readonly name: string }[];
    if (!cols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
    }
  };
  ensureCol("a2a_wire_tasks", "anon_access_token_sha256", "TEXT DEFAULT NULL");
  ensureCol(
    "a2a_wire_tasks",
    "caller_principal_kind",
    "TEXT NOT NULL DEFAULT 'anonymous'",
  );
  ensureCol("a2a_wire_tasks", "caller_bot_handle", "TEXT DEFAULT NULL");
  ensureCol("a2a_wire_tasks", "caller_grant_jti", "TEXT DEFAULT NULL");
  ensureCol("a2a_dag_nodes", "granted_scope_json", "TEXT DEFAULT NULL");
  ensureCol("a2a_dag_nodes", "granted_scope_sha256", "TEXT DEFAULT NULL");
  ensureCol(
    "a2a_dag_nodes",
    "proposal_linked",
    "INTEGER NOT NULL DEFAULT 0",
  );
  ensureCol("a2a_dag_nodes", "failure_origin", "TEXT DEFAULT NULL");
  ensureCol(
    "a2a_reverse_tool_grants",
    "revocation_epoch",
    "INTEGER NOT NULL DEFAULT 1",
  );
  ensureCol(
    "a2a_handoff_proposals",
    "initial_policy_decision_json",
    "TEXT DEFAULT NULL",
  );
  ensureCol(
    "a2a_settlement_events",
    "payload_raw_sha256",
    "TEXT DEFAULT NULL",
  );
  // Losslessly migrate any pre-existing v1 bot revocation cutoffs into tenant-scoped v2 table!
  db.exec(`
    INSERT OR IGNORE INTO a2a_bot_revocation_cutoffs_v2 (
      owner_actor_id, bot_actor_id, revoked_before_iat, updated_at
    )
    SELECT owner_actor_id, bot_actor_id, revoked_before_iat, updated_at
    FROM a2a_bot_revocation_cutoffs;
  `);
}
