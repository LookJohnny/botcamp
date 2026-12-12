import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AAgentPassportClaims,
  type A2ACallerChargeAuthView,
  type A2AHandoffScope,
  type A2AMoney,
  type A2AOboDelegationClaims,
  type IssueA2APassportResponse,
  type ReverseMcpToolName,
  type ReverseToolGrantClaims,
} from "@botcamp/contracts";
import {
  PERMISSION_PROFILE_RANK,
  base64UrlDecode,
  base64UrlEncode,
  canonicalJson,
  computeScopeSha256,
  isPathCoveredByParentScope,
  isValidPersistedHandoffScope,
  normalizeAllowedPathEntry,
  safeJsonParse,
  sha256Hex,
  type A2AActorRow,
  type A2AStoreHost,
} from "./a2a-schema.js";

export interface A2APublicJwk {
  readonly kty: "OKP";
  readonly crv: "Ed25519";
  readonly alg: "EdDSA";
  readonly use: "sig";
  readonly kid: string;
  readonly x: string;
}

interface ActiveKeyMaterial {
  readonly kid: string;
  readonly thumbprint: string;
  readonly publicJwk: A2APublicJwk;
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
}

const DEFAULT_REVERSE_TOOLS: readonly ReverseMcpToolName[] = Object.freeze([
  "context.read",
  "artifact.read",
  "agent.discover",
  "handoff.propose",
  "task.escalate",
]);

const WRITE_REVERSE_TOOLS: readonly ReverseMcpToolName[] = Object.freeze([
  "context.read",
  "artifact.read",
  "agent.discover",
  "handoff.propose",
  "task.escalate",
  "artifact.submit_version",
]);

export class A2ASlidingWindowRateLimiter {
  private readonly windows = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(options?: { readonly windowMs?: number; readonly maxRequests?: number }) {
    this.windowMs = options?.windowMs ?? 60_000;
    this.maxRequests = options?.maxRequests ?? 60;
  }

  assertWithinLimit(callerKey: string, targetBotKey: string, overrideLimit?: number): void {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const key = `${callerKey}::${targetBotKey}`;
    const existing = this.windows.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    const cap = overrideLimit ?? this.maxRequests;
    if (active.length >= cap) {
      this.windows.set(key, active);
      throw new BotCampApiError(
        API_ERROR_CODES.RATE_LIMITED,
        429,
        `A2A rate limit exceeded for caller "${callerKey}" targeting "${targetBotKey}" (${String(cap)} requests / ${String(Math.round(this.windowMs / 1000))}s).`,
        true,
      );
    }
    active.push(now);
    if (this.windows.size > 4096) {
      const oldestKey = this.windows.keys().next().value;
      if (oldestKey !== undefined) {
        this.windows.delete(oldestKey);
      }
    }
    this.windows.set(key, active);
  }
}

export class A2ACryptoAndPassportService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: A2AStoreHost;
  private cachedActiveKey: ActiveKeyMaterial | null = null;
  private readonly keyCacheByKid = new Map<string, ActiveKeyMaterial>();
  readonly rateLimiter = new A2ASlidingWindowRateLimiter({
    windowMs: 60_000,
    maxRequests: 80,
  });

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
  }

  private ensureActiveSigningKey(): ActiveKeyMaterial {
    if (this.cachedActiveKey) {
      const persistedActive = this.db
        .prepare(
          "SELECT 1 FROM a2a_signing_keys WHERE kid = ? AND is_active = 1 LIMIT 1",
        )
        .get(this.cachedActiveKey.kid);
      if (persistedActive !== undefined) {
        return this.cachedActiveKey;
      }
      this.keyCacheByKid.delete(this.cachedActiveKey.kid);
      this.cachedActiveKey = null;
    }
    const existing = this.db
      .prepare(
        "SELECT * FROM a2a_signing_keys WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1",
      )
      .get() as
      | {
          readonly kid: string;
          readonly public_jwk_json: string;
          readonly public_pem: string;
          readonly private_pem: string;
          readonly thumbprint: string;
        }
      | undefined;

    if (existing) {
      const pubJwk = JSON.parse(existing.public_jwk_json) as A2APublicJwk;
      const mat: ActiveKeyMaterial = {
        kid: existing.kid,
        thumbprint: existing.thumbprint,
        publicJwk: Object.freeze(pubJwk),
        publicKey: createPublicKey(existing.public_pem),
        privateKey: createPrivateKey(existing.private_pem),
      };
      this.cachedActiveKey = mat;
      this.keyCacheByKid.set(mat.kid, mat);
      return mat;
    }

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const rawJwk = publicKey.export({ format: "jwk" }) as {
      readonly x?: string;
    };
    const xVal = rawJwk.x ?? "";
    // RFC 7638 OKP JWK thumbprint canonical JSON: {"crv":"Ed25519","kty":"OKP","x":"..."}
    const thumbprint = base64UrlEncode(
      Buffer.from(
        sha256Hex(
          canonicalJson({
            crv: "Ed25519",
            kty: "OKP",
            x: xVal,
          }),
        ),
        "hex",
      ),
    );
    const kid = `a2a-ed25519-${thumbprint.slice(0, 14)}`;
    const publicJwk: A2APublicJwk = Object.freeze({
      kty: "OKP",
      crv: "Ed25519",
      alg: "EdDSA",
      use: "sig",
      kid,
      x: xVal,
    });
    const publicPem = publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    const privatePem = privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT OR IGNORE INTO a2a_signing_keys (
           kid, public_jwk_json, public_pem, private_pem, thumbprint, is_active, created_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        kid,
        JSON.stringify(publicJwk),
        publicPem,
        privatePem,
        thumbprint,
        nowIso,
      );

    // Re-read in case a concurrent call inserted first
    const persisted = this.db
      .prepare(
        "SELECT * FROM a2a_signing_keys WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1",
      )
      .get() as {
      readonly kid: string;
      readonly public_jwk_json: string;
      readonly public_pem: string;
      readonly private_pem: string;
      readonly thumbprint: string;
    };
    const mat: ActiveKeyMaterial = {
      kid: persisted.kid,
      thumbprint: persisted.thumbprint,
      publicJwk: Object.freeze(JSON.parse(persisted.public_jwk_json) as A2APublicJwk),
      publicKey: createPublicKey(persisted.public_pem),
      privateKey: createPrivateKey(persisted.private_pem),
    };
    this.cachedActiveKey = mat;
    this.keyCacheByKid.set(mat.kid, mat);
    return mat;
  }

  private getKeyByKid(kid: string): ActiveKeyMaterial | null {
    this.ensureActiveSigningKey();
    const cached = this.keyCacheByKid.get(kid);
    if (cached) {
      const existsInDb = this.db
        .prepare("SELECT 1 FROM a2a_signing_keys WHERE kid = ? LIMIT 1")
        .get(kid);
      if (existsInDb !== undefined) {
        return cached;
      }
      this.keyCacheByKid.delete(kid);
    }
    const row = this.db
      .prepare("SELECT * FROM a2a_signing_keys WHERE kid = ?")
      .get(kid) as
      | {
          readonly kid: string;
          readonly public_jwk_json: string;
          readonly public_pem: string;
          readonly private_pem: string;
          readonly thumbprint: string;
        }
      | undefined;
    if (!row) {
      return null;
    }
    const mat: ActiveKeyMaterial = {
      kid: row.kid,
      thumbprint: row.thumbprint,
      publicJwk: Object.freeze(JSON.parse(row.public_jwk_json) as A2APublicJwk),
      publicKey: createPublicKey(row.public_pem),
      privateKey: createPrivateKey(row.private_pem),
    };
    this.keyCacheByKid.set(kid, mat);
    return mat;
  }

  getPublicJwks(): { readonly keys: readonly A2APublicJwk[] } {
    this.ensureActiveSigningKey();
    const rows = this.db
      .prepare(
        "SELECT public_jwk_json FROM a2a_signing_keys ORDER BY is_active DESC, created_at DESC",
      )
      .all() as { readonly public_jwk_json: string }[];
    return Object.freeze({
      keys: Object.freeze(
        rows.map((r) => Object.freeze(JSON.parse(r.public_jwk_json) as A2APublicJwk)),
      ),
    });
  }

  getOutboundPushSigningKey(): string {
    const key = this.ensureActiveSigningKey();
    return sha256Hex(`botcamp-a2a-outbound-push:${key.kid}:${key.thumbprint}`);
  }

  signDetachedCanonical(payload: unknown): string {
    const key = this.ensureActiveSigningKey();
    const data = Buffer.from(canonicalJson(payload), "utf8");
    const sig = cryptoSign(null, data, key.privateKey);
    return `${key.kid}.${base64UrlEncode(sig)}`;
  }

  verifyDetachedCanonical(payload: unknown, signatureToken: string): boolean {
    const dotIdx = signatureToken.indexOf(".");
    if (dotIdx <= 0) {
      return false;
    }
    const kid = signatureToken.slice(0, dotIdx);
    const sigPart = signatureToken.slice(dotIdx + 1);
    const key = this.getKeyByKid(kid);
    if (!key) {
      return false;
    }
    try {
      const sigBuf = base64UrlDecode(sigPart);
      const data = Buffer.from(canonicalJson(payload), "utf8");
      return cryptoVerify(null, data, key.publicKey, sigBuf);
    } catch {
      return false;
    }
  }

  signEd25519Jws(
    typ: "a2a-passport+jwt" | "a2a-obo+jwt" | "a2a-reverse-mcp+jwt",
    claims: Readonly<Record<string, unknown>>,
  ): {
    readonly jws: string;
    readonly kid: string;
    readonly thumbprint: string;
  } {
    const key = this.ensureActiveSigningKey();
    const header = {
      alg: "EdDSA",
      typ,
      kid: key.kid,
    };
    const encodedHeader = base64UrlEncode(canonicalJson(header));
    const encodedPayload = base64UrlEncode(canonicalJson(claims));
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = cryptoSign(
      null,
      Buffer.from(signingInput, "utf8"),
      key.privateKey,
    );
    return {
      jws: `${signingInput}.${base64UrlEncode(signature)}`,
      kid: key.kid,
      thumbprint: key.thumbprint,
    };
  }

  verifyEd25519Jws<T extends Readonly<Record<string, unknown>>>(
    rawJws: string,
    options?: {
      readonly expectedTyp?: string;
      readonly expectedAud?: string;
      readonly nowSec?: number;
    },
  ): {
    readonly kid: string;
    readonly typ: string;
    readonly claims: T;
  } {
    const parts = rawJws.trim().split(".");
    if (parts.length !== 3) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid Ed25519 JWS structure: expected 3 dot-separated segments.",
      );
    }
    const [hPart = "", pPart = "", sPart = ""] = parts;
    if (!hPart || !pPart || !sPart) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Malformed Ed25519 JWS empty segment.",
      );
    }
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(base64UrlDecode(hPart).toString("utf8")) as Record<
        string,
        unknown
      >;
      claims = JSON.parse(base64UrlDecode(pPart).toString("utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid JSON inside Ed25519 JWS header or claims.",
      );
    }
    if (header["alg"] !== "EdDSA") {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Unsupported JWS algorithm "${String(header["alg"])}": strictly requires EdDSA (Ed25519).`,
      );
    }
    const typ = typeof header["typ"] === "string" ? header["typ"] : "";
    if (options?.expectedTyp && typ !== options.expectedTyp) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Invalid JWS token type "${typ}": expected "${options.expectedTyp}".`,
      );
    }
    const kid = typeof header["kid"] === "string" ? header["kid"] : "";
    const key = this.getKeyByKid(kid);
    if (!key) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Untrusted or unknown Ed25519 JWS key id "${kid}".`,
      );
    }
    const sigBuf = base64UrlDecode(sPart);
    const signingInput = Buffer.from(`${hPart}.${pPart}`, "utf8");
    const sigOk = cryptoVerify(null, signingInput, key.publicKey, sigBuf);
    if (!sigOk) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Ed25519 JWS signature verification failed.",
      );
    }

    const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
    const exp = typeof claims["exp"] === "number" ? claims["exp"] : 0;
    const nbf = typeof claims["nbf"] === "number" ? claims["nbf"] : 0;
    if (!Number.isFinite(exp) || exp <= nowSec) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Ed25519 JWS token has expired.",
      );
    }
    if (!Number.isFinite(nbf) || nbf > nowSec + 30) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Ed25519 JWS token is not yet valid (nbf in future).",
      );
    }
    if (options?.expectedAud && claims["aud"] !== options.expectedAud) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `JWS audience mismatch: expected "${options.expectedAud}", received "${String(claims["aud"])}".`,
      );
    }

    const jti = typeof claims["jti"] === "string" ? claims["jti"] : "";
    if (!jti) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Ed25519 JWS token is missing required jti claim.",
      );
    }
    const revokedRow = this.db
      .prepare("SELECT 1 FROM a2a_revocations WHERE jti = ?")
      .get(jti);
    if (revokedRow) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Token "${jti}" has been explicitly revoked.`,
      );
    }

    return {
      kid,
      typ,
      claims: claims as T,
    };
  }

  getOwnerEpochState(ownerActorId: string): {
    readonly revocationEpoch: number;
    readonly policyVersion: number;
  } {
    const row = this.db
      .prepare(
        "SELECT revocation_epoch, policy_version FROM a2a_owner_epochs WHERE owner_actor_id = ?",
      )
      .get(ownerActorId) as
      | {
          readonly revocation_epoch: number;
          readonly policy_version: number;
        }
      | undefined;
    return {
      revocationEpoch: row?.revocation_epoch ?? 1,
      policyVersion: row?.policy_version ?? 1,
    };
  }

  private assertNotCascadingRevoked(params: {
    readonly jti?: string | null;
    readonly ownerActorId: string;
    readonly botActorId: string | null;
    readonly tokenRevocationEpoch: number;
    readonly tokenIat: number;
  }): void {
    // Also check ancestor lineage in `a2a_issued_grants` (e.g. paired Passport -> root OBO -> child OBO!)
    let curJti: string | null = params.jti ?? null;
    const seenJtis = new Set<string>();
    for (let hop = 0; hop < 16 && curJti; hop += 1) {
      if (seenJtis.has(curJti)) break;
      seenJtis.add(curJti);
      if (hop > 0) {
        const ancRev = this.db
          .prepare("SELECT 1 FROM a2a_revocations WHERE jti = ? LIMIT 1")
          .get(curJti);
        if (ancRev) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Token ancestor "${curJti}" has been revoked.`,
          );
        }
      }
      const grantRow = this.db
        .prepare("SELECT parent_jti FROM a2a_issued_grants WHERE jti = ?")
        .get(curJti) as { readonly parent_jti: string | null } | undefined;
      curJti = grantRow?.parent_jti ?? null;
    }

    const epochState = this.getOwnerEpochState(params.ownerActorId);
    if (params.tokenRevocationEpoch < epochState.revocationEpoch) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Token cascaded revocation triggered: owner revocation_epoch advanced to ${String(epochState.revocationEpoch)}.`,
      );
    }
    if (params.botActorId) {
      const botCutoff = this.db
        .prepare(
          "SELECT revoked_before_iat FROM a2a_bot_revocation_cutoffs_v2 WHERE owner_actor_id = ? AND bot_actor_id = ?",
        )
        .get(params.ownerActorId, params.botActorId) as
        | { readonly revoked_before_iat: number }
        | undefined;
      const legacyCutoff = this.db
        .prepare(
          "SELECT revoked_before_iat FROM a2a_bot_revocation_cutoffs WHERE owner_actor_id = ? AND bot_actor_id = ?",
        )
        .get(params.ownerActorId, params.botActorId) as
        | { readonly revoked_before_iat: number }
        | undefined;
      const effectiveCutoff = Math.max(
        botCutoff?.revoked_before_iat ?? -1,
        legacyCutoff?.revoked_before_iat ?? -1,
      );
      if (effectiveCutoff >= 0 && params.tokenIat <= effectiveCutoff) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Token revoked by tenant-scoped bot credential rotation.",
        );
      }
    }
  }

  private requireOwnedOrSystemBot(
    ownerActorId: string,
    botHandleOrId: string,
  ): {
    readonly bot: A2AActorRow;
    readonly owner: A2AActorRow;
  } {
    const owner = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
      .get(ownerActorId) as A2AActorRow | undefined;
    if (!owner || owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human owners can issue or manage Agent Passports.",
      );
    }
    const clean = botHandleOrId.trim().replace(/^@/, "");
    const bot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(clean, clean) as A2AActorRow | undefined;
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${botHandleOrId}" not found.`,
      );
    }
    if (bot.owner_actor_id !== null && bot.owner_actor_id !== ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `You do not own Bot "@${bot.handle}" and cannot mint an Agent Passport on its behalf.`,
      );
    }
    return { bot, owner };
  }

  private buildDefaultOboScope(): A2AHandoffScope {
    return Object.freeze({
      resource_ids: Object.freeze(["*"]),
      allowed_paths: Object.freeze(["*"]),
      tool_names: DEFAULT_REVERSE_TOOLS,
      recipient_bot_handles: Object.freeze(["*"]),
      permission_profile: "read_only_probe" as const,
      max_tokens: 12_000,
      max_cost: Object.freeze({ amount_minor: 0, currency: "CNY" }),
      max_depth: 3,
      max_nodes: 8,
    });
  }

  normalizeScope(
    raw: Partial<A2AHandoffScope> | undefined,
    fallback?: A2AHandoffScope,
  ): A2AHandoffScope {
    const base = fallback ?? this.buildDefaultOboScope();
    const profile =
      raw?.permission_profile === "read_only_probe" ||
      raw?.permission_profile === "review_comment_only" ||
      raw?.permission_profile === "managed_workspace" ||
      raw?.permission_profile === "external_side_effect"
        ? raw.permission_profile
        : base.permission_profile;
    const allowedPaths = Array.isArray(raw?.allowed_paths)
      ? raw.allowed_paths.map((p) => normalizeAllowedPathEntry(String(p)))
      : [...base.allowed_paths];
    const validTools = new Set<ReverseMcpToolName>([
      "context.read",
      "artifact.read",
      "agent.discover",
      "handoff.propose",
      "task.escalate",
      "artifact.submit_version",
    ]);
    const toolNames = Array.isArray(raw?.tool_names)
      ? raw.tool_names.filter((t): t is ReverseMcpToolName => validTools.has(t))
      : fallback !== undefined
        ? fallback.tool_names.filter(
            (t) =>
              t !== "artifact.submit_version" ||
              profile === "managed_workspace" ||
              profile === "external_side_effect",
          )
        : profile === "managed_workspace" || profile === "external_side_effect"
          ? [...WRITE_REVERSE_TOOLS]
          : [...DEFAULT_REVERSE_TOOLS];
    const resourceIds = Array.isArray(raw?.resource_ids)
      ? raw.resource_ids.map((r) => String(r).trim()).filter(Boolean)
      : [...base.resource_ids];
    const recipients = Array.isArray(raw?.recipient_bot_handles)
      ? raw.recipient_bot_handles
          .map((h) => String(h).trim().replace(/^@/, "").toLowerCase())
          .filter(Boolean)
      : [...base.recipient_bot_handles];
    const maxTokens =
      typeof raw?.max_tokens === "number" &&
      Number.isSafeInteger(raw.max_tokens) &&
      raw.max_tokens >= 0
        ? raw.max_tokens
        : base.max_tokens;
    const maxCostMinor =
      typeof raw?.max_cost?.amount_minor === "number" &&
      Number.isSafeInteger(raw.max_cost.amount_minor) &&
      raw.max_cost.amount_minor >= 0
        ? raw.max_cost.amount_minor
        : base.max_cost.amount_minor;
    const maxCostCurrency =
      typeof raw?.max_cost?.currency === "string" &&
      raw.max_cost.currency.trim().length > 0
        ? raw.max_cost.currency.trim().toUpperCase()
        : base.max_cost.currency;
    const maxDepth =
      typeof raw?.max_depth === "number" &&
      Number.isSafeInteger(raw.max_depth) &&
      raw.max_depth >= 0
        ? Math.min(8, raw.max_depth)
        : base.max_depth;
    const maxNodes =
      typeof raw?.max_nodes === "number" &&
      Number.isSafeInteger(raw.max_nodes) &&
      raw.max_nodes >= 1
        ? Math.min(32, raw.max_nodes)
        : base.max_nodes;

    return Object.freeze({
      resource_ids: Object.freeze(resourceIds),
      allowed_paths: Object.freeze(allowedPaths),
      tool_names: Object.freeze(toolNames),
      recipient_bot_handles: Object.freeze(recipients),
      permission_profile: profile,
      max_tokens: maxTokens,
      max_cost: Object.freeze({
        amount_minor: maxCostMinor,
        currency: maxCostCurrency,
      }),
      max_depth: maxDepth,
      max_nodes: maxNodes,
    });
  }

  /**
   * Enforces strict monotonic attenuation for sub-delegated OBO grants:
   * permission profile, paths, tools, recipients, resources, tokens, cost, depth, and nodes can ONLY narrow!
   */
  assertMonotonicScopeNarrowing(
    parent: A2AHandoffScope,
    child: A2AHandoffScope,
  ): void {
    if (
      PERMISSION_PROFILE_RANK[child.permission_profile] >
      PERMISSION_PROFILE_RANK[parent.permission_profile]
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO privilege escalation blocked: child permission_profile "${child.permission_profile}" exceeds parent "${parent.permission_profile}".`,
      );
    }
    for (const childPath of child.allowed_paths) {
      if (
        childPath === "*" &&
        !parent.allowed_paths.includes("*") &&
        !parent.allowed_paths.includes(".")
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "OBO path escalation blocked: child cannot widen restricted paths to wildcard '*'.",
        );
      }
      if (!isPathCoveredByParentScope(childPath, parent.allowed_paths)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `OBO path escalation blocked: path "${childPath}" is outside parent allowed_paths [${parent.allowed_paths.join(", ")}].`,
        );
      }
    }
    for (const tool of child.tool_names) {
      if (!parent.tool_names.includes(tool)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `OBO tool escalation blocked: tool "${tool}" is not granted in parent OBO scope.`,
        );
      }
    }
    if (!parent.resource_ids.includes("*")) {
      for (const rid of child.resource_ids) {
        if (rid === "*" || !parent.resource_ids.includes(rid)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `OBO resource escalation blocked: resource "${rid}" is outside parent scope.`,
          );
        }
      }
    }
    if (!parent.recipient_bot_handles.includes("*")) {
      const parentSet = new Set(
        parent.recipient_bot_handles.map((h) => h.toLowerCase()),
      );
      for (const rec of child.recipient_bot_handles) {
        if (rec === "*" || !parentSet.has(rec.toLowerCase())) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `OBO recipient escalation blocked: recipient "${rec}" is outside parent scope.`,
          );
        }
      }
    }
    if (child.max_tokens > parent.max_tokens) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO token budget escalation blocked: child max_tokens (${String(child.max_tokens)}) exceeds parent (${String(parent.max_tokens)}).`,
      );
    }
    if (
      child.max_cost.currency.toUpperCase() !==
        parent.max_cost.currency.toUpperCase() ||
      child.max_cost.amount_minor > parent.max_cost.amount_minor
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "OBO monetary budget escalation or currency change blocked.",
      );
    }
    if (child.max_depth > parent.max_depth) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO max_depth escalation blocked (${String(child.max_depth)} > ${String(parent.max_depth)}).`,
      );
    }
    if (child.max_nodes > parent.max_nodes) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO max_nodes escalation blocked (${String(child.max_nodes)} > ${String(parent.max_nodes)}).`,
      );
    }
  }

  issuePassport(params: {
    readonly ownerActorId: string;
    readonly botHandle: string;
    readonly audience?: string;
    readonly ttlSeconds?: number;
    readonly includeOboGrant?: boolean;
    readonly oboScope?: Partial<A2AHandoffScope>;
    readonly cardSha256: string;
  }): IssueA2APassportResponse {
    const { bot, owner } = this.requireOwnedOrSystemBot(
      params.ownerActorId,
      params.botHandle,
    );
    const key = this.ensureActiveSigningKey();
    const epochState = this.getOwnerEpochState(owner.actor_id);
    const nowSec = Math.floor(Date.now() / 1000);
    const ttl = Math.max(
      30,
      Math.min(3600, Math.round(params.ttlSeconds ?? 900)),
    );
    const aud = (params.audience ?? "botcamp:a2a-federation").trim();
    const instanceId = this.host.getServerInstanceId();

    const claims: A2AAgentPassportClaims = Object.freeze({
      iss: `urn:botcamp:instance:${instanceId}`,
      sub: bot.actor_id,
      bot_handle: bot.handle,
      aud,
      jti: `pp_${randomUUID().replace(/-/g, "")}`,
      iat: nowSec,
      nbf: nowSec,
      exp: nowSec + ttl,
      instance_id: instanceId,
      owner_id: owner.actor_id,
      owner_handle: owner.handle,
      agent_key_thumbprint: key.thumbprint,
      card_sha256: params.cardSha256,
      revocation_epoch: epochState.revocationEpoch,
    });

    const nowIso = new Date(nowSec * 1000).toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO a2a_issued_grants (
           jti, token_kind, owner_actor_id, bot_actor_id, parent_jti, expires_at_sec, created_at
         ) VALUES (?, 'passport', ?, ?, NULL, ?, ?)`,
      )
      .run(claims.jti, owner.actor_id, bot.actor_id, claims.exp, nowIso);

    const signedPassport = this.signEd25519Jws(
      "a2a-passport+jwt",
      claims as unknown as Record<string, unknown>,
    );

    let oboGrantJws: string | null = null;
    let oboClaims: A2AOboDelegationClaims | null = null;

    if (params.includeOboGrant !== false) {
      const normalizedScope = this.normalizeScope(params.oboScope);
      oboClaims = Object.freeze({
        iss: `urn:botcamp:instance:${instanceId}`,
        sub: owner.actor_id,
        owner_handle: owner.handle,
        act: Object.freeze({
          bot_id: bot.actor_id,
          bot_handle: bot.handle,
        }),
        aud,
        jti: `obo_${randomUUID().replace(/-/g, "")}`,
        iat: nowSec,
        nbf: nowSec,
        exp: nowSec + ttl,
        parent_grant_id: null,
        scope: normalizedScope,
        remaining_depth: normalizedScope.max_depth,
        policy_version: epochState.policyVersion,
        revocation_epoch: epochState.revocationEpoch,
      });
      this.db
        .prepare(
          `INSERT OR REPLACE INTO a2a_issued_grants (
             jti, token_kind, owner_actor_id, bot_actor_id, parent_jti, expires_at_sec, created_at
           ) VALUES (?, 'obo', ?, ?, ?, ?, ?)`,
        )
        .run(
          oboClaims.jti,
          owner.actor_id,
          bot.actor_id,
          claims.jti,
          oboClaims.exp,
          nowIso,
        );
      oboGrantJws = this.signEd25519Jws(
        "a2a-obo+jwt",
        oboClaims as unknown as Record<string, unknown>,
      ).jws;
    }

    return Object.freeze({
      passport_jws: signedPassport.jws,
      obo_grant_jws: oboGrantJws,
      kid: signedPassport.kid,
      claims,
      obo_claims: oboClaims,
    });
  }

  issueSubDelegatedOboGrant(params: {
    readonly parentOboJws: string;
    readonly actorBotHandle: string;
    readonly audience?: string;
    readonly ttlSeconds?: number;
    readonly requestedScope?: Partial<A2AHandoffScope>;
    readonly requestedRemainingDepth?: number;
  }): {
    readonly obo_grant_jws: string;
    readonly kid: string;
    readonly obo_claims: A2AOboDelegationClaims;
  } {
    const verifiedParent = this.verifyOboGrant(params.parentOboJws);
    const parentClaims = verifiedParent.claims;
    if (parentClaims.remaining_depth <= 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "OBO sub-delegation blocked: parent grant has remaining_depth = 0.",
      );
    }

    const cleanBot = params.actorBotHandle.trim().replace(/^@/, "");
    const targetBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(cleanBot, cleanBot) as A2AActorRow | undefined;
    if (!targetBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Delegate bot "${params.actorBotHandle}" not found.`,
      );
    }
    if (
      !parentClaims.scope.recipient_bot_handles.includes("*") &&
      !parentClaims.scope.recipient_bot_handles
        .map((h) => h.toLowerCase())
        .includes(targetBot.handle.toLowerCase())
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO sub-delegation blocked: bot "@${targetBot.handle}" is not in parent recipient_bot_handles allowlist.`,
      );
    }

    const childScope = this.normalizeScope(
      params.requestedScope,
      parentClaims.scope,
    );
    this.assertMonotonicScopeNarrowing(parentClaims.scope, childScope);

    const maxAllowedChildDepth = Math.min(
      parentClaims.remaining_depth - 1,
      childScope.max_depth,
    );
    const childRemainingDepth =
      params.requestedRemainingDepth !== undefined
        ? params.requestedRemainingDepth
        : maxAllowedChildDepth;
    if (
      !Number.isSafeInteger(childRemainingDepth) ||
      childRemainingDepth < 0 ||
      childRemainingDepth > maxAllowedChildDepth
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `OBO remaining_depth escalation blocked: requested ${String(childRemainingDepth)}, max allowed ${String(maxAllowedChildDepth)} (parent.remaining_depth - 1 and child.scope.max_depth).`,
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const requestedExp =
      params.ttlSeconds !== undefined
        ? nowSec + Math.max(10, Math.round(params.ttlSeconds))
        : parentClaims.exp;
    if (requestedExp > parentClaims.exp) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "OBO expiry escalation blocked: child grant cannot outlive parent grant.",
      );
    }
    const aud = params.audience?.trim() || parentClaims.aud;
    if (aud !== parentClaims.aud) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "OBO audience widening blocked: child audience must match parent audience.",
      );
    }

    const childClaims: A2AOboDelegationClaims = Object.freeze({
      iss: parentClaims.iss,
      sub: parentClaims.sub,
      owner_handle: parentClaims.owner_handle,
      act: Object.freeze({
        bot_id: targetBot.actor_id,
        bot_handle: targetBot.handle,
      }),
      aud,
      jti: `obo_${randomUUID().replace(/-/g, "")}`,
      iat: nowSec,
      nbf: nowSec,
      exp: requestedExp,
      parent_grant_id: parentClaims.jti,
      scope: childScope,
      remaining_depth: childRemainingDepth,
      policy_version: parentClaims.policy_version,
      revocation_epoch: parentClaims.revocation_epoch,
    });

    this.db
      .prepare(
        `INSERT OR REPLACE INTO a2a_issued_grants (
           jti, token_kind, owner_actor_id, bot_actor_id, parent_jti, expires_at_sec, created_at
         ) VALUES (?, 'obo', ?, ?, ?, ?, ?)`,
      )
      .run(
        childClaims.jti,
        parentClaims.sub,
        targetBot.actor_id,
        parentClaims.jti,
        childClaims.exp,
        new Date(nowSec * 1000).toISOString(),
      );

    const signed = this.signEd25519Jws(
      "a2a-obo+jwt",
      childClaims as unknown as Record<string, unknown>,
    );
    return Object.freeze({
      obo_grant_jws: signed.jws,
      kid: signed.kid,
      obo_claims: childClaims,
    });
  }

  verifyPassport(
    passportJws: string,
    expectedAud?: string,
  ): {
    readonly kid: string;
    readonly claims: A2AAgentPassportClaims;
  } {
    const res = this.verifyEd25519Jws<
      A2AAgentPassportClaims & Record<string, unknown>
    >(passportJws, {
      expectedTyp: "a2a-passport+jwt",
      ...(expectedAud ? { expectedAud } : {}),
    });
    this.assertNotCascadingRevoked({
      ownerActorId: res.claims.owner_id,
      botActorId: res.claims.sub,
      tokenRevocationEpoch: res.claims.revocation_epoch,
      tokenIat: res.claims.iat,
    });
    return { kid: res.kid, claims: res.claims };
  }

  verifyOboGrant(
    oboJws: string,
    expectedAud?: string,
  ): {
    readonly kid: string;
    readonly claims: A2AOboDelegationClaims;
  } {
    const res = this.verifyEd25519Jws<
      A2AOboDelegationClaims & Record<string, unknown>
    >(oboJws, {
      expectedTyp: "a2a-obo+jwt",
      ...(expectedAud ? { expectedAud } : {}),
    });
    this.assertNotCascadingRevoked({
      ownerActorId: res.claims.sub,
      botActorId: res.claims.act.bot_id,
      tokenRevocationEpoch: res.claims.revocation_epoch,
      tokenIat: res.claims.iat,
    });
    if (res.claims.parent_grant_id) {
      let curAncestor: string | null = res.claims.parent_grant_id;
      const visited = new Set<string>();
      for (let hop = 0; hop < 16 && curAncestor; hop += 1) {
        if (visited.has(curAncestor)) break;
        visited.add(curAncestor);
        const ancestorRevoked = this.db
          .prepare("SELECT 1 FROM a2a_revocations WHERE jti = ?")
          .get(curAncestor);
        if (ancestorRevoked) {
          throw new BotCampApiError(
            API_ERROR_CODES.UNAUTHORIZED,
            401,
            `Ancestor OBO grant "${curAncestor}" has been revoked (multi-generation cascading invalidation).`,
          );
        }
        const parentRow = this.db
          .prepare("SELECT parent_jti FROM a2a_issued_grants WHERE jti = ?")
          .get(curAncestor) as { readonly parent_jti: string | null } | undefined;
        curAncestor = parentRow?.parent_jti ?? null;
      }
    }
    return { kid: res.kid, claims: res.claims };
  }

  verifyAnyA2AToken(
    token: string,
    expectedAud?: string,
  ): {
    readonly valid: true;
    readonly token_kind: "passport" | "obo" | "reverse_mcp";
    readonly kid: string;
    readonly owner_id: string;
    readonly bot_id: string;
    readonly bot_handle: string;
    readonly claims:
      | A2AAgentPassportClaims
      | A2AOboDelegationClaims
      | ReverseToolGrantClaims;
  } {
    const raw = this.verifyEd25519Jws<Record<string, unknown>>(
      token,
      expectedAud ? { expectedAud } : undefined,
    );
    if (raw.typ === "a2a-passport+jwt") {
      const p = this.verifyPassport(token, expectedAud);
      return Object.freeze({
        valid: true,
        token_kind: "passport",
        kid: p.kid,
        owner_id: p.claims.owner_id,
        bot_id: p.claims.sub,
        bot_handle: p.claims.bot_handle,
        claims: p.claims,
      });
    }
    if (raw.typ === "a2a-obo+jwt") {
      const o = this.verifyOboGrant(token, expectedAud);
      return Object.freeze({
        valid: true,
        token_kind: "obo",
        kid: o.kid,
        owner_id: o.claims.sub,
        bot_id: o.claims.act.bot_id,
        bot_handle: o.claims.act.bot_handle,
        claims: o.claims,
      });
    }
    if (raw.typ === "a2a-reverse-mcp+jwt") {
      const r = this.verifyReverseToolGrant(token);
      return Object.freeze({
        valid: true,
        token_kind: "reverse_mcp",
        kid: r.kid,
        owner_id: r.claims.owner_id,
        bot_id: r.claims.bot_id,
        bot_handle: r.claims.bot_handle,
        claims: r.claims,
      });
    }
    throw new BotCampApiError(
      API_ERROR_CODES.UNAUTHORIZED,
      401,
      `Unknown A2A JWS typ "${raw.typ}".`,
    );
  }

  revokePassport(params: {
    readonly ownerActorId: string;
    readonly jti?: string;
    readonly botHandle?: string;
    readonly bumpOwnerEpoch?: boolean;
  }): {
    readonly revoked: true;
    readonly revocation_epoch: number;
  } {
    return this.runInTransaction(() => {
      const nowIso = new Date().toISOString();
      const nowSec = Math.floor(Date.now() / 1000);
      const current = this.getOwnerEpochState(params.ownerActorId);
      let nextEpoch = current.revocationEpoch;

      if (params.jti && params.jti.trim().length > 0) {
        const targetJti = params.jti.trim();
        const issuedRow = this.db
          .prepare(
            "SELECT owner_actor_id FROM a2a_issued_grants WHERE jti = ?",
          )
          .get(targetJti) as { readonly owner_actor_id: string } | undefined;
        if (issuedRow && issuedRow.owner_actor_id !== params.ownerActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own A2A grant "${targetJti}" and cannot revoke it.`,
          );
        }
        const revGrantRow = this.db
          .prepare(
            "SELECT owner_actor_id FROM a2a_reverse_tool_grants WHERE jti = ?",
          )
          .get(targetJti) as { readonly owner_actor_id: string } | undefined;
        if (revGrantRow && revGrantRow.owner_actor_id !== params.ownerActorId) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `You do not own Reverse MCP grant "${targetJti}" and cannot revoke it.`,
          );
        }

        // Recursively collect target JTI + all multi-generation descendant JTIs
        const lineageRows = this.db
          .prepare(
            `WITH RECURSIVE descendants(jti) AS (
               SELECT ?
               UNION ALL
               SELECT g.jti
               FROM a2a_issued_grants g
               JOIN descendants d ON g.parent_jti = d.jti
               WHERE g.owner_actor_id = ?
             )
             SELECT jti FROM descendants LIMIT 512`,
          )
          .all(targetJti, params.ownerActorId) as { readonly jti: string }[];

        const insRev = this.db.prepare(
          `INSERT OR REPLACE INTO a2a_revocations (
             jti, owner_actor_id, bot_actor_id, reason, revoked_at
           ) VALUES (?, ?, NULL, 'explicit_jti_cascade_revoke', ?)`,
        );
        const updRtg = this.db.prepare(
          "UPDATE a2a_reverse_tool_grants SET revoked_at = ? WHERE jti = ? AND owner_actor_id = ?",
        );
        for (const r of lineageRows) {
          insRev.run(r.jti, params.ownerActorId, nowIso);
          updRtg.run(nowIso, r.jti, params.ownerActorId);
        }
      }

      if (params.botHandle && params.botHandle.trim().length > 0) {
        const { bot } = this.requireOwnedOrSystemBot(
          params.ownerActorId,
          params.botHandle,
        );
        this.db
          .prepare(
            `INSERT INTO a2a_bot_revocation_cutoffs_v2 (
               owner_actor_id, bot_actor_id, revoked_before_iat, updated_at
             ) VALUES (?, ?, ?, ?)
             ON CONFLICT(owner_actor_id, bot_actor_id) DO UPDATE SET
               revoked_before_iat = excluded.revoked_before_iat,
               updated_at = excluded.updated_at`,
          )
          .run(params.ownerActorId, bot.actor_id, nowSec, nowIso);
      }

      if (
        params.bumpOwnerEpoch === true ||
        (!params.jti && !params.botHandle)
      ) {
        nextEpoch = current.revocationEpoch + 1;
        this.db
          .prepare(
            `INSERT INTO a2a_owner_epochs (
               owner_actor_id, revocation_epoch, policy_version, updated_at
             ) VALUES (?, ?, ?, ?)
             ON CONFLICT(owner_actor_id) DO UPDATE SET
               revocation_epoch = excluded.revocation_epoch,
               updated_at = excluded.updated_at`,
          )
          .run(params.ownerActorId, nextEpoch, current.policyVersion, nowIso);
      }

      return Object.freeze({
        revoked: true as const,
        revocation_epoch: nextEpoch,
      });
    });
  }

  issueReverseToolGrant(params: {
    readonly ownerActorId: string;
    readonly botActorId: string;
    readonly botHandle: string;
    readonly taskId: string;
    readonly jobId: string;
    readonly leaseEpoch: number;
    readonly grantId: string;
    readonly scope?: Partial<A2AHandoffScope>;
    readonly ttlSeconds?: number;
  }): {
    readonly token: string;
    readonly claims: ReverseToolGrantClaims;
    readonly scope: A2AHandoffScope;
  } {
    const epochState = this.getOwnerEpochState(params.ownerActorId);
    const nowSec = Math.floor(Date.now() / 1000);
    // Strict <= 5 minutes TTL invariant
    const ttl = Math.max(
      30,
      Math.min(300, Math.round(params.ttlSeconds ?? 300)),
    );
    const scope = this.normalizeScope(params.scope);
    const scopeSha256 = computeScopeSha256(scope);
    const jti = `rtg_${randomUUID().replace(/-/g, "")}`;
    const instanceId = this.host.getServerInstanceId();

    const claims: ReverseToolGrantClaims = Object.freeze({
      iss: `urn:botcamp:instance:${instanceId}`,
      sub: params.botActorId,
      aud: "botcamp:reverse-mcp",
      jti,
      iat: nowSec,
      nbf: nowSec,
      exp: nowSec + ttl,
      owner_id: params.ownerActorId,
      bot_id: params.botActorId,
      bot_handle: params.botHandle,
      task_id: params.taskId,
      job_id: params.jobId,
      lease_epoch: params.leaseEpoch,
      grant_id: params.grantId,
      scope_sha256: scopeSha256,
      policy_version: epochState.policyVersion,
    });

    const createdIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO a2a_reverse_tool_grants (
           jti, owner_actor_id, bot_actor_id, bot_handle, task_id, job_id,
           lease_epoch, grant_id, scope_json, scope_sha256, policy_version,
           revocation_epoch, expires_at_sec, revoked_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        jti,
        params.ownerActorId,
        params.botActorId,
        params.botHandle,
        params.taskId,
        params.jobId,
        params.leaseEpoch,
        params.grantId,
        JSON.stringify(scope),
        scopeSha256,
        epochState.policyVersion,
        epochState.revocationEpoch,
        claims.exp,
        createdIso,
      );
    this.db
      .prepare(
        `INSERT OR REPLACE INTO a2a_issued_grants (
           jti, token_kind, owner_actor_id, bot_actor_id, parent_jti, expires_at_sec, created_at
         ) VALUES (?, 'reverse_mcp', ?, ?, NULL, ?, ?)`,
      )
      .run(jti, params.ownerActorId, params.botActorId, claims.exp, createdIso);

    const signed = this.signEd25519Jws(
      "a2a-reverse-mcp+jwt",
      claims as unknown as Record<string, unknown>,
    );
    return Object.freeze({
      token: signed.jws,
      claims,
      scope,
    });
  }

  verifyReverseToolGrant(
    rawToken: string,
    headerLeaseEpoch?: number,
  ): {
    readonly kid: string;
    readonly claims: ReverseToolGrantClaims;
    readonly scope: A2AHandoffScope;
  } {
    const res = this.verifyEd25519Jws<
      ReverseToolGrantClaims & Record<string, unknown>
    >(rawToken, {
      expectedTyp: "a2a-reverse-mcp+jwt",
      expectedAud: "botcamp:reverse-mcp",
    });
    const claims = res.claims;
    const epochState = this.getOwnerEpochState(claims.owner_id);
    if (claims.policy_version < epochState.policyVersion) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Reverse MCP grant invalidated by owner policy version bump.",
      );
    }
    const storedGrant = this.db
      .prepare("SELECT * FROM a2a_reverse_tool_grants WHERE jti = ?")
      .get(claims.jti) as
      | {
          readonly scope_json: string;
          readonly scope_sha256: string;
          readonly revocation_epoch?: number;
          readonly revoked_at: string | null;
        }
      | undefined;
    if (!storedGrant || storedGrant.revoked_at !== null) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Reverse MCP tool grant is revoked or unknown.",
      );
    }
    this.assertNotCascadingRevoked({
      ownerActorId: claims.owner_id,
      botActorId: claims.bot_id,
      tokenRevocationEpoch: storedGrant.revocation_epoch ?? 1,
      tokenIat: claims.iat,
    });
    if (storedGrant.scope_sha256 !== claims.scope_sha256) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Reverse MCP tool grant scope hash mismatch.",
      );
    }

    if (
      headerLeaseEpoch !== undefined &&
      headerLeaseEpoch !== claims.lease_epoch
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.INVALID_STATE_TRANSITION,
        409,
        `Reverse MCP lease_epoch mismatch: header=${String(headerLeaseEpoch)}, token=${String(claims.lease_epoch)}.`,
      );
    }

    // Verify underlying Runner job lease is still active, un-expired, and matching `lease_epoch`!
    if (!claims.job_id.startsWith("synthetic_")) {
      const jobRow = this.db
        .prepare(
          "SELECT status, lease_epoch, lease_expires_at, a2a_dag_node_id FROM runner_bot_jobs WHERE job_id = ?",
        )
        .get(claims.job_id) as
        | {
            readonly status: string;
            readonly lease_epoch: number;
            readonly lease_expires_at: string | null;
            readonly a2a_dag_node_id?: string | null;
          }
        | undefined;
      if (!jobRow) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Bound runner job "${claims.job_id}" no longer exists.`,
        );
      }
      if (jobRow.lease_epoch !== claims.lease_epoch) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Stale Reverse MCP lease fenced: job lease_epoch=${String(jobRow.lease_epoch)}, token=${String(claims.lease_epoch)}.`,
        );
      }
      if (jobRow.status !== "claimed" && jobRow.status !== "running") {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Bound runner job "${claims.job_id}" is no longer active (status="${jobRow.status}").`,
        );
      }
      if (
        jobRow.lease_expires_at !== null &&
        Date.parse(jobRow.lease_expires_at) <= Date.now()
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Bound runner job "${claims.job_id}" lease has expired (${jobRow.lease_expires_at}).`,
        );
      }
      const taskGrantRow = this.db
        .prepare(
          "SELECT revoked_at, expires_at FROM platform_task_scoped_grants WHERE grant_id = ?",
        )
        .get(claims.grant_id) as
        | { readonly revoked_at: string | null; readonly expires_at: string }
        | undefined;
      if (
        taskGrantRow &&
        (taskGrantRow.revoked_at !== null ||
          Date.parse(taskGrantRow.expires_at) <= Date.now())
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          `Bound task-scoped grant "${claims.grant_id}" is revoked or expired.`,
        );
      }
      if (jobRow.a2a_dag_node_id) {
        const nodeState = this.db
          .prepare(
            `SELECT n.state, n.active_runner_job_id, r.status AS run_status, r.deadline_at
             FROM a2a_dag_nodes n
             JOIN a2a_dag_runs r ON r.run_id = n.run_id
             WHERE n.node_id = ?`,
          )
          .get(jobRow.a2a_dag_node_id) as
          | {
              readonly state: string;
              readonly active_runner_job_id: string | null;
              readonly run_status: string;
              readonly deadline_at: string;
            }
          | undefined;
        if (
          nodeState &&
          (nodeState.state !== "running" ||
            nodeState.active_runner_job_id !== claims.job_id ||
            nodeState.run_status === "canceled" ||
            nodeState.run_status === "failed" ||
            Date.parse(nodeState.deadline_at) <= Date.now())
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Bound DAG node "${jobRow.a2a_dag_node_id}" is no longer active or its DAG deadline expired (state="${nodeState.state}", run="${nodeState.run_status}").`,
          );
        }
      }
    }

    const parsedScope = safeJsonParse<unknown>(storedGrant.scope_json, null);
    if (!isValidPersistedHandoffScope(parsedScope)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Persisted Reverse MCP grant scope is malformed or corrupted; failing closed.",
      );
    }
    const computedScopeSha = computeScopeSha256(parsedScope);
    if (
      computedScopeSha !== claims.scope_sha256 ||
      computedScopeSha !== storedGrant.scope_sha256
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Persisted Reverse MCP grant scope integrity hash mismatch; failing closed.",
      );
    }
    return {
      kid: res.kid,
      claims,
      scope: parsedScope,
    };
  }

  // ─── Caller-Pays Reservation -> Metering -> Settlement Ledger ─────────────

  authorizeCallerCharge(params: {
    readonly payerOwnerId: string;
    readonly targetBotHandle: string;
    readonly maxTokens: number;
    readonly maxCharge?: A2AMoney;
    readonly ttlSeconds?: number;
  }): A2ACallerChargeAuthView {
    const payer = this.db
      .prepare("SELECT actor_id, kind FROM platform_actors WHERE actor_id = ?")
      .get(params.payerOwnerId) as
      | { readonly actor_id: string; readonly kind: string }
      | undefined;
    if (!payer || payer.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human principals can authorize Caller-Pays token budgets.",
      );
    }
    const cleanBot = params.targetBotHandle.trim().replace(/^@/, "");
    const bot = this.db
      .prepare(
        "SELECT actor_id, handle, owner_actor_id FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
      )
      .get(cleanBot, cleanBot) as
      | {
          readonly actor_id: string;
          readonly handle: string;
          readonly owner_actor_id: string | null;
        }
      | undefined;
    if (!bot) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target bot "${params.targetBotHandle}" not found.`,
      );
    }
    if (
      !Number.isSafeInteger(params.maxTokens) ||
      params.maxTokens <= 0 ||
      params.maxTokens > 10_000_000
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "max_tokens must be a positive integer <= 10,000,000.",
      );
    }
    const maxChargeMinor = params.maxCharge?.amount_minor ?? 0;
    if (!Number.isSafeInteger(maxChargeMinor) || maxChargeMinor < 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "max_charge.amount_minor must be a non-negative safe integer.",
      );
    }
    const currency = (params.maxCharge?.currency ?? "CNY").trim().toUpperCase();
    const ttl = Math.max(60, Math.min(86_400, Math.round(params.ttlSeconds ?? 3600)));
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttl * 1000).toISOString();
    const authorizationId = `cca_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
    const payeeOwnerId = bot.owner_actor_id ?? params.payerOwnerId;

    this.db
      .prepare(
        `INSERT INTO a2a_caller_charge_auths (
           authorization_id, payer_owner_id, payee_owner_id, target_bot_handle,
           currency, max_charge_minor, max_tokens, reserved_tokens, consumed_tokens,
           status, expires_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'active', ?, ?, ?)`,
      )
      .run(
        authorizationId,
        params.payerOwnerId,
        payeeOwnerId,
        bot.handle,
        currency,
        maxChargeMinor,
        params.maxTokens,
        expiresAt,
        nowIso,
        nowIso,
      );

    return Object.freeze({
      authorization_id: authorizationId,
      payer_owner_id: params.payerOwnerId,
      payee_owner_id: payeeOwnerId,
      target_bot_handle: bot.handle,
      max_charge: Object.freeze({ amount_minor: maxChargeMinor, currency }),
      max_tokens: params.maxTokens,
      reserved_tokens: 0,
      consumed_tokens: 0,
      status: "active" as const,
      expires_at: expiresAt,
    });
  }

  reserveCallerTokens(params: {
    readonly authorizationId: string;
    readonly payerOwnerId: string;
    readonly targetBotHandle: string;
    readonly reserveTokens: number;
  }): A2ACallerChargeAuthView {
    return this.runInTransaction(() => {
      const row = this.db
        .prepare(
          "SELECT * FROM a2a_caller_charge_auths WHERE authorization_id = ?",
        )
        .get(params.authorizationId) as
        | {
            readonly authorization_id: string;
            readonly payer_owner_id: string;
            readonly payee_owner_id: string;
            readonly target_bot_handle: string;
            readonly currency: string;
            readonly max_charge_minor: number;
            readonly max_tokens: number;
            readonly reserved_tokens: number;
            readonly consumed_tokens: number;
            readonly status: "active" | "settled" | "released" | "expired";
            readonly expires_at: string;
          }
        | undefined;
      if (!row) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Caller-Pays authorization "${params.authorizationId}" not found.`,
        );
      }
      if (row.payer_owner_id !== params.payerOwnerId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Caller-Pays authorization does not belong to the requesting payer.",
        );
      }
      if (
        row.target_bot_handle.toLowerCase() !==
        params.targetBotHandle.trim().replace(/^@/, "").toLowerCase()
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Caller-Pays authorization is bound to "@${row.target_bot_handle}", not "${params.targetBotHandle}".`,
        );
      }
      const nowIso = new Date().toISOString();
      if (row.status !== "active" || Date.parse(row.expires_at) <= Date.now()) {
        this.db
          .prepare(
            "UPDATE a2a_caller_charge_auths SET status = 'expired', updated_at = ? WHERE authorization_id = ? AND status = 'active'",
          )
          .run(nowIso, row.authorization_id);
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          402,
          "Caller-Pays authorization is expired or already settled.",
        );
      }
      if (
        row.consumed_tokens + row.reserved_tokens + params.reserveTokens >
        row.max_tokens
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          402,
          `Caller-Pays token budget exhausted (${String(row.consumed_tokens + row.reserved_tokens + params.reserveTokens)} > ${String(row.max_tokens)}).`,
        );
      }
      const nextReserved = row.reserved_tokens + params.reserveTokens;
      this.db
        .prepare(
          "UPDATE a2a_caller_charge_auths SET reserved_tokens = ?, updated_at = ? WHERE authorization_id = ?",
        )
        .run(nextReserved, nowIso, row.authorization_id);
      return Object.freeze({
        authorization_id: row.authorization_id,
        payer_owner_id: row.payer_owner_id,
        payee_owner_id: row.payee_owner_id,
        target_bot_handle: row.target_bot_handle,
        max_charge: Object.freeze({
          amount_minor: row.max_charge_minor,
          currency: row.currency,
        }),
        max_tokens: row.max_tokens,
        reserved_tokens: nextReserved,
        consumed_tokens: row.consumed_tokens,
        status: row.status,
        expires_at: row.expires_at,
      });
    });
  }

  settleCallerTokens(params: {
    readonly authorizationId: string;
    readonly reservedTokens: number;
    readonly actualConsumedTokens: number;
    readonly finalize?: boolean;
  }): A2ACallerChargeAuthView {
    return this.runInTransaction(() => {
      const row = this.db
        .prepare(
          "SELECT * FROM a2a_caller_charge_auths WHERE authorization_id = ?",
        )
        .get(params.authorizationId) as
        | {
            readonly authorization_id: string;
            readonly payer_owner_id: string;
            readonly payee_owner_id: string;
            readonly target_bot_handle: string;
            readonly currency: string;
            readonly max_charge_minor: number;
            readonly max_tokens: number;
            readonly reserved_tokens: number;
            readonly consumed_tokens: number;
            readonly status: "active" | "settled" | "released" | "expired";
            readonly expires_at: string;
          }
        | undefined;
      if (!row) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Caller-Pays authorization "${params.authorizationId}" not found.`,
        );
      }
      const clampedConsumed = Math.min(
        row.max_tokens - row.consumed_tokens,
        Math.max(0, params.actualConsumedTokens),
      );
      const nextReserved = Math.max(
        0,
        row.reserved_tokens - Math.max(0, params.reservedTokens),
      );
      const nextConsumed = row.consumed_tokens + clampedConsumed;
      const nextStatus =
        params.finalize === true
          ? nextConsumed > 0
            ? "settled"
            : "released"
          : row.status;
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE a2a_caller_charge_auths
           SET reserved_tokens = ?, consumed_tokens = ?, status = ?, updated_at = ?
           WHERE authorization_id = ?`,
        )
        .run(
          nextReserved,
          nextConsumed,
          nextStatus,
          nowIso,
          row.authorization_id,
        );
      return Object.freeze({
        authorization_id: row.authorization_id,
        payer_owner_id: row.payer_owner_id,
        payee_owner_id: row.payee_owner_id,
        target_bot_handle: row.target_bot_handle,
        max_charge: Object.freeze({
          amount_minor: row.max_charge_minor,
          currency: row.currency,
        }),
        max_tokens: row.max_tokens,
        reserved_tokens: nextReserved,
        consumed_tokens: nextConsumed,
        status: nextStatus,
        expires_at: row.expires_at,
      });
    });
  }
}
