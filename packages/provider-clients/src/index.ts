import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
} from "@botcamp/contracts";

export const PROVIDER_CLIENTS_PACKAGE = definePackageBoundary({
  name: "@botcamp/provider-clients",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Domestic and third-party vendor auth, SSRF & DNS-rebinding guarded outbound HTTP client, and HMAC webhook verifier.",
});

export type DnsResolverFn = (hostname: string) => Promise<readonly string[]>;

export interface SecurityAuditRecord {
  readonly timestamp: string;
  readonly event: "ssrf_blocked" | "redirect_blocked" | "webhook_rejected";
  readonly target: string;
  readonly reason: string;
}

export interface OutboundResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type HttpTransportFn = (
  url: URL,
  resolvedIp: string,
) => Promise<OutboundResponse>;

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) {
      return null;
    }
    acc = (acc * 256 + octet) >>> 0;
  }
  return acc;
}

function inCidrV4(ipUint: number, baseIp: string, prefixBits: number): boolean {
  const baseUint = ipv4ToUint32(baseIp);
  if (baseUint === null) {
    return false;
  }
  const mask =
    prefixBits === 0 ? 0 : (~((1 << (32 - prefixBits)) - 1)) >>> 0;
  return (ipUint & mask) >>> 0 === (baseUint & mask) >>> 0;
}

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, RFC1918 private,
 * link-local, CGNAT, cloud metadata (`169.254.169.254`), or unspecified space.
 */
export function isForbiddenInternalOrMetadataIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 0) {
    return true;
  }

  if (version === 4) {
    const num = ipv4ToUint32(ip);
    if (num === null) {
      return true;
    }
    return (
      inCidrV4(num, "0.0.0.0", 8) ||
      inCidrV4(num, "10.0.0.0", 8) ||
      inCidrV4(num, "100.64.0.0", 10) ||
      inCidrV4(num, "127.0.0.0", 8) ||
      inCidrV4(num, "169.254.0.0", 16) ||
      inCidrV4(num, "172.16.0.0", 12) ||
      inCidrV4(num, "192.0.0.0", 24) ||
      inCidrV4(num, "192.168.0.0", 16) ||
      inCidrV4(num, "198.18.0.0", 15) ||
      inCidrV4(num, "224.0.0.0", 4) ||
      inCidrV4(num, "240.0.0.0", 4)
    );
  }

  // IPv6 checks (including IPv4-mapped IPv6 ::ffff:a.b.c.d)
  if (ip === "::" || ip === "::1") {
    return true;
  }
  if (ip.startsWith("::ffff:")) {
    const embeddedV4 = ip.slice("::ffff:".length);
    if (isIP(embeddedV4) === 4) {
      return isForbiddenInternalOrMetadataIp(embeddedV4);
    }
    return true;
  }
  if (
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("fe8") ||
    ip.startsWith("fe9") ||
    ip.startsWith("fea") ||
    ip.startsWith("feb") ||
    ip.startsWith("ff") ||
    ip.startsWith("100::")
  ) {
    return true;
  }

  return false;
}

/**
 * Outbound HTTP client guarded against SSRF, unsafe redirects, and DNS rebinding (G0-04).
 * Re-validates URL scheme, credentials, and ALL resolved DNS records on initial hop and
 * every redirect hop before opening transport.
 */
export class SsrfGuardedHttpClient {
  private readonly resolveDns: DnsResolverFn;
  private readonly transport: HttpTransportFn;
  private readonly maxRedirects: number;
  private readonly auditLog: SecurityAuditRecord[] = [];

  constructor(options: {
    readonly resolveDns: DnsResolverFn;
    readonly transport: HttpTransportFn;
    readonly maxRedirects?: number;
  }) {
    this.resolveDns = options.resolveDns;
    this.transport = options.transport;
    this.maxRedirects = options.maxRedirects ?? 3;
  }

  getAuditRecords(): readonly SecurityAuditRecord[] {
    return Object.freeze([...this.auditLog]);
  }

  private recordAudit(
    event: SecurityAuditRecord["event"],
    target: string,
    reason: string,
  ): void {
    this.auditLog.push(
      Object.freeze({
        timestamp: new Date().toISOString(),
        event,
        target,
        reason,
      }),
    );
  }

  private async validateAndPinIp(
    targetUrl: URL,
    isRedirect: boolean,
  ): Promise<string> {
    if (targetUrl.protocol !== "https:" && targetUrl.protocol !== "http:") {
      const reason = `Disallowed URL protocol "${targetUrl.protocol}".`;
      this.recordAudit(
        isRedirect ? "redirect_blocked" : "ssrf_blocked",
        targetUrl.href,
        reason,
      );
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        403,
        reason,
      );
    }

    if (targetUrl.username.length > 0 || targetUrl.password.length > 0) {
      const reason = "Embedded credentials in outbound URL are forbidden.";
      this.recordAudit("ssrf_blocked", targetUrl.href, reason);
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        403,
        reason,
      );
    }

    const hostname = targetUrl.hostname.replace(/^\[|\]$/g, "");
    if (
      hostname.toLowerCase() === "localhost" ||
      hostname.toLowerCase().endsWith(".internal") ||
      hostname.toLowerCase().endsWith(".local")
    ) {
      const reason = `Forbidden internal hostname "${hostname}".`;
      this.recordAudit(
        isRedirect ? "redirect_blocked" : "ssrf_blocked",
        targetUrl.href,
        reason,
      );
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        403,
        reason,
      );
    }

    const ips =
      isIP(hostname) !== 0 ? [hostname] : await this.resolveDns(hostname);

    if (ips.length === 0) {
      const reason = `DNS resolution returned zero addresses for "${hostname}".`;
      this.recordAudit("ssrf_blocked", targetUrl.href, reason);
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        403,
        reason,
      );
    }

    for (const candidateIp of ips) {
      if (isForbiddenInternalOrMetadataIp(candidateIp)) {
        const reason = `Blocked private/loopback/metadata IP "${candidateIp}" resolved for "${hostname}".`;
        this.recordAudit(
          isRedirect ? "redirect_blocked" : "ssrf_blocked",
          targetUrl.href,
          reason,
        );
        throw new BotCampApiError(
          API_ERROR_CODES.SSRF_TARGET_BLOCKED,
          403,
          reason,
        );
      }
    }

    const pinned = ips[0];
    if (!pinned) {
      throw new BotCampApiError(
        API_ERROR_CODES.SSRF_TARGET_BLOCKED,
        403,
        "No valid public IP available.",
      );
    }
    return pinned;
  }

  async request(rawUrl: string): Promise<OutboundResponse> {
    let currentUrl = new URL(rawUrl);

    for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
      const pinnedIp = await this.validateAndPinIp(currentUrl, hop > 0);
      const response = await this.transport(currentUrl, pinnedIp);

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        if (hop === this.maxRedirects) {
          const reason = `Exceeded max redirect hops (${String(this.maxRedirects)}).`;
          this.recordAudit("redirect_blocked", currentUrl.href, reason);
          throw new BotCampApiError(
            API_ERROR_CODES.SSRF_TARGET_BLOCKED,
            403,
            reason,
          );
        }
        const location =
          response.headers["location"] ?? response.headers["Location"];
        if (!location) {
          throw new BotCampApiError(
            API_ERROR_CODES.SSRF_TARGET_BLOCKED,
            403,
            "Redirect response missing Location header.",
          );
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }

      return response;
    }

    throw new BotCampApiError(
      API_ERROR_CODES.SSRF_TARGET_BLOCKED,
      403,
      "Redirect limit exceeded.",
    );
  }
}

/**
 * Webhook HMAC-SHA256 signature + replay-window + event_id deduplication guard (G0-04, AT-23).
 */
export class WebhookVerifier {
  private readonly secret: string;
  private readonly maxSkewMs: number;
  private readonly seenWebhookIds = new Set<string>();

  constructor(options: { readonly secret: string; readonly maxSkewMs?: number }) {
    this.secret = options.secret;
    this.maxSkewMs = options.maxSkewMs ?? 5 * 60 * 1000;
  }

  signPayload(timestampMs: number, webhookId: string, rawBody: string): string {
    return createHmac("sha256", this.secret)
      .update(`${String(timestampMs)}.${webhookId}.${rawBody}`, "utf8")
      .digest("hex");
  }

  verifyAndAccept(params: {
    readonly webhookId: string;
    readonly timestampMs: number;
    readonly signatureHex: string;
    readonly rawBody: string;
    readonly nowMs?: number;
  }): { readonly accepted: boolean; readonly duplicate: boolean } {
    const nowMs = params.nowMs ?? Date.now();
    if (Math.abs(nowMs - params.timestampMs) > this.maxSkewMs) {
      throw new BotCampApiError(
        API_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
        401,
        "Webhook timestamp outside allowed replay window.",
      );
    }

    const expectedHex = this.signPayload(
      params.timestampMs,
      params.webhookId,
      params.rawBody,
    );
    const providedBuf = Buffer.from(params.signatureHex, "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");

    if (
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID,
        401,
        "Invalid webhook HMAC signature.",
      );
    }

    if (this.seenWebhookIds.has(params.webhookId)) {
      return { accepted: true, duplicate: true };
    }

    this.seenWebhookIds.add(params.webhookId);
    return { accepted: true, duplicate: false };
  }
}
