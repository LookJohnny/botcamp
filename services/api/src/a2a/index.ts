import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AHandoffScope,
  type A2AMoney,
  type CreateA2ADagRunInput,
  type DecideA2AConclusionCardInput,
  type DecideHandoffProposalInput,
  type StartA2ANegotiationInput,
  type SubmitHandoffProposalInput,
} from "@botcamp/contracts";
import { A2ACryptoAndPassportService } from "./a2a-crypto.js";
import { A2ADagAndTraceService } from "./a2a-dag.js";
import { A2ANegotiationService } from "./a2a-negotiation.js";
import { A2AReverseMcpAndProposalService } from "./a2a-reverse-mcp.js";
import {
  DEFAULT_A2A_SETTLEMENT_WEBHOOK_SECRET,
  A2ASettlementService,
} from "./a2a-settlement.js";
import {
  canonicalJson,
  initA2ASchema,
  scrubOutboundA2AText,
  sha256Hex,
  type A2AStoreHost,
} from "./a2a-schema.js";
import {
  A2AWireAndCardsService,
  type A2AWireCallerContext,
} from "./a2a-wire-cards.js";

export {
  A2ACryptoAndPassportService,
  A2ADagAndTraceService,
  A2ANegotiationService,
  A2AReverseMcpAndProposalService,
  A2ASettlementService,
  A2AWireAndCardsService,
  DEFAULT_A2A_SETTLEMENT_WEBHOOK_SECRET,
  canonicalJson,
  initA2ASchema,
  scrubOutboundA2AText,
  sha256Hex,
  type A2AStoreHost,
  type A2AWireCallerContext,
};

export interface A2AHttpDispatchResult {
  readonly status: number;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export class A2AKernelService {
  readonly crypto: A2ACryptoAndPassportService;
  readonly wire: A2AWireAndCardsService;
  readonly negotiation: A2ANegotiationService;
  readonly dag: A2ADagAndTraceService;
  readonly reverseMcp: A2AReverseMcpAndProposalService;
  readonly settlement: A2ASettlementService;
  private readonly host: A2AStoreHost;

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
  }) {
    this.host = params.host;
    this.crypto = new A2ACryptoAndPassportService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
    });
    this.wire = new A2AWireAndCardsService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
      cryptoService: this.crypto,
    });
    this.negotiation = new A2ANegotiationService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
      cryptoService: this.crypto,
    });
    this.dag = new A2ADagAndTraceService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
      wireService: this.wire,
    });
    this.reverseMcp = new A2AReverseMcpAndProposalService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
      cryptoService: this.crypto,
      wireService: this.wire,
      getDagService: () => this.dag,
    });
    this.settlement = new A2ASettlementService({
      db: params.db,
      runInTransaction: params.runInTransaction,
      host: params.host,
      cryptoService: this.crypto,
    });
  }

  mintReverseGrantForClaimedJob(params: {
    readonly ownerActorId: string;
    readonly botActorId: string;
    readonly botHandle: string;
    readonly taskId: string;
    readonly dagNodeId?: string | null;
    readonly jobId: string;
    readonly deviceId: string;
    readonly leaseEpoch: number;
    readonly leaseExpiresAt: string;
    readonly grantId: string;
    readonly permissionProfile: "read_only_probe" | "managed_workspace";
  }): string {
    const dagGrant = params.dagNodeId
      ? this.dag.getDagNodeEffectiveGrant(params.dagNodeId)
      : null;

    if (!params.dagNodeId || !dagGrant || dagGrant.hasCorruptedGrant) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `DAG node "${String(params.dagNodeId ?? "")}" effective grant link is missing or corrupted; failing closed.`,
      );
    }

    this.dag.onRunnerJobClaimed({
      jobId: params.jobId,
      deviceId: params.deviceId,
      leaseEpoch: params.leaseEpoch,
      leaseExpiresAt: params.leaseExpiresAt,
    });

    let effectiveTaskId = params.taskId;
    let effectiveScope: Partial<A2AHandoffScope> = {
      resource_ids: [params.taskId],
      allowed_paths: ["*"],
      permission_profile: params.permissionProfile,
    };

    if (dagGrant) {
      const isSameOwner = dagGrant.runOwnerId === params.ownerActorId;
      if (!isSameOwner) {
        // Cross-owner isolation (`C4`): foreign Runner never gets requester workspace task/artifact scope!
        effectiveTaskId = `a2axowner_${params.jobId}`;
        effectiveScope = {
          resource_ids: [effectiveTaskId],
          allowed_paths: [],
          recipient_bot_handles: [],
          permission_profile: "read_only_probe",
          max_tokens: dagGrant.allocatedTokens,
          max_depth: 0,
          tool_names: ["agent.discover", "task.escalate"],
        };
      } else {
        effectiveTaskId = dagGrant.rootTaskId;
        if (dagGrant.grantedScope) {
          effectiveScope = {
            ...dagGrant.grantedScope,
            resource_ids: [effectiveTaskId],
          };
        } else {
          effectiveScope = {
            resource_ids: [effectiveTaskId],
            allowed_paths: ["*"],
            permission_profile: dagGrant.permissionProfile,
            max_tokens: dagGrant.allocatedTokens,
          };
        }
      }
    }

    const issued = this.crypto.issueReverseToolGrant({
      ownerActorId: params.ownerActorId,
      botActorId: params.botActorId,
      botHandle: params.botHandle,
      taskId: effectiveTaskId,
      jobId: params.jobId,
      leaseEpoch: params.leaseEpoch,
      grantId: params.grantId,
      scope: effectiveScope,
      ttlSeconds: 300,
    });
    return issued.token;
  }

  private deriveBaseOrigin(
    url: URL,
    headers: Readonly<Record<string, string | undefined>>,
  ): string {
    const trustProxy = process.env["BOTCAMP_TRUST_PROXY"] === "true";
    const candidateHost =
      (trustProxy
        ? headers["x-forwarded-host"]?.split(",")[0]?.trim()
        : undefined) ||
      headers["host"]?.trim() ||
      url.host;
    const safeHost =
      candidateHost && /^[a-zA-Z0-9.\-:[\]]+$/.test(candidateHost)
        ? candidateHost
        : url.host;
    if (!safeHost || safeHost === "botcamp.local") {
      return url.origin === "http://botcamp.local"
        ? "http://127.0.0.1:8787"
        : url.origin;
    }
    const candidateProto = trustProxy
      ? headers["x-forwarded-proto"]?.split(",")[0]?.trim()?.toLowerCase()
      : undefined;
    const proto =
      candidateProto === "https" || candidateProto === "http"
        ? candidateProto
        : url.protocol.replace(/:$/, "") || "http";
    return `${proto}://${safeHost}`;
  }

  private isAllowedForwardAudience(
    rawAudience: string,
    expectedTargetBotHandle?: string,
  ): boolean {
    const aud = rawAudience.trim().toLowerCase();
    if (!aud) return false;
    const instanceAud = `urn:botcamp:instance:${this.host.getServerInstanceId().toLowerCase()}`;
    if (
      aud === "botcamp:a2a-federation" ||
      aud === "botcamp:a2a-rpc" ||
      aud === "botcamp:a2a-gateway" ||
      aud === instanceAud
    ) {
      return true;
    }
    if (expectedTargetBotHandle) {
      const cleanBot = expectedTargetBotHandle
        .trim()
        .replace(/^@/, "")
        .toLowerCase();
      if (
        cleanBot &&
        (aud === cleanBot ||
          aud === `@${cleanBot}` ||
          aud === `urn:botcamp:bot:${cleanBot}` ||
          aud === `botcamp:bot:${cleanBot}`)
      ) {
        return true;
      }
    }
    return false;
  }

  private resolvePrincipal(params: {
    readonly bearerToken: string | null;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly method: string;
    readonly required: boolean;
    readonly expectedTargetBotHandle?: string;
  }): A2AWireCallerContext & {
    readonly verifierId: string | null;
  } {
    const token = params.bearerToken?.trim() || null;
    const oboHeader = params.headers["x-a2a-obo-grant"]?.trim() || null;

    if (oboHeader) {
      const { claims: oboClaims } = this.crypto.verifyOboGrant(oboHeader);
      if (
        !this.isAllowedForwardAudience(
          oboClaims.aud,
          params.expectedTargetBotHandle,
        )
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `OBO grant audience "${oboClaims.aud}" is not authorized for this endpoint.`,
        );
      }
      if (token) {
        if (token.split(".").length === 3) {
          const bearerVerified = this.crypto.verifyAnyA2AToken(token);
          if (bearerVerified.token_kind === "reverse_mcp") {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              "Reverse MCP tool tokens are strictly audience-restricted to /v1/mcp/reverse.",
            );
          }
          if (
            bearerVerified.owner_id !== oboClaims.sub ||
            (bearerVerified.token_kind === "passport" &&
              bearerVerified.bot_id !== oboClaims.act.bot_id)
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              "Authorization Bearer principal does not match x-a2a-obo-grant actor.",
            );
          }
        } else {
          const sessActor = this.host.resolveSessionActorId({
            bearerToken: token,
            headers: params.headers,
            method: params.method,
          });
          if (!sessActor) {
            throw new BotCampApiError(
              API_ERROR_CODES.UNAUTHORIZED,
              401,
              "Invalid or expired Bearer credentials.",
            );
          }
          if (sessActor !== oboClaims.sub) {
            throw new BotCampApiError(
              API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
              403,
              "Session actor does not match x-a2a-obo-grant owner.",
            );
          }
        }
      }
      return {
        kind: "obo",
        ownerActorId: oboClaims.sub,
        botHandle: oboClaims.act.bot_handle,
        oboScope: oboClaims.scope,
        grantJti: oboClaims.jti,
        verifierId: `obo:${oboClaims.act.bot_handle}`,
      };
    }

    if (token && token.split(".").length === 3) {
      const verified = this.crypto.verifyAnyA2AToken(token);
      if (verified.token_kind === "reverse_mcp") {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Reverse MCP tool tokens are strictly audience-restricted to /v1/mcp/reverse.",
        );
      }
      if (
        !this.isAllowedForwardAudience(
          verified.claims.aud,
          params.expectedTargetBotHandle,
        )
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Token audience "${verified.claims.aud}" is not authorized for this A2A endpoint.`,
        );
      }
      if (verified.token_kind === "obo") {
        const { claims: oboClaims } = this.crypto.verifyOboGrant(token);
        return {
          kind: "obo",
          ownerActorId: oboClaims.sub,
          botHandle: oboClaims.act.bot_handle,
          oboScope: oboClaims.scope,
          grantJti: oboClaims.jti,
          verifierId: `obo:${oboClaims.act.bot_handle}`,
        };
      }
      return {
        kind: "passport",
        ownerActorId: verified.owner_id,
        botHandle: verified.bot_handle,
        oboScope: null,
        grantJti: verified.claims.jti,
        verifierId: `passport:${verified.bot_handle}`,
      };
    }

    const sessionActorId = this.host.resolveSessionActorId({
      bearerToken: token,
      headers: params.headers,
      method: params.method,
    });

    if (token && !sessionActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Invalid or expired Bearer credentials.",
      );
    }

    if (params.required && !sessionActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Authentication required (Bearer session or Ed25519 Agent Passport).",
      );
    }

    return {
      kind: sessionActorId ? "human_session" : "anonymous",
      ownerActorId: sessionActorId,
      botHandle: null,
      oboScope: null,
      verifierId: sessionActorId ? `actor:${sessionActorId}` : null,
    };
  }

  private requireAuthenticatedCaller(params: {
    readonly bearerToken: string | null;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly method: string;
    readonly expectedTargetBotHandle?: string;
  }): A2AWireCallerContext & {
    readonly ownerActorId: string;
    readonly verifierId: string;
  } {
    const res = this.resolvePrincipal({
      ...params,
      required: true,
    });
    if (!res.ownerActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Authentication required (Bearer session or Ed25519 Agent Passport).",
      );
    }
    return {
      ...res,
      ownerActorId: res.ownerActorId,
      verifierId: res.verifierId ?? res.ownerActorId,
    };
  }

  private requireHumanSessionCaller(params: {
    readonly bearerToken: string | null;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly method: string;
  }): {
    readonly ownerActorId: string;
    readonly verifierId: string;
  } {
    const token = params.bearerToken?.trim() || null;
    if (
      params.headers["x-a2a-obo-grant"]?.trim() ||
      (token && token.split(".").length === 3)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Agent Passport / OBO tokens cannot perform root human-owner credential issuance, revocation, or financial authorization.",
      );
    }
    const sessionActorId = this.host.resolveSessionActorId({
      bearerToken: token,
      headers: params.headers,
      method: params.method,
    });
    if (!sessionActorId) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        "Authenticated human owner session required.",
      );
    }
    return {
      ownerActorId: sessionActorId,
      verifierId: `actor:${sessionActorId}`,
    };
  }

  /**
   * Handles public & protocol-level A2A / Well-Known / Reverse MCP / Webhook endpoints.
   * Returns `null` if the route is not an A2A public/protocol route.
   */
  tryHandlePublicOrProtocolA2ARoute(params: {
    readonly method: string;
    readonly url: URL;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly bearerToken: string | null;
    readonly body: unknown;
    readonly rawBodyText?: string;
    readonly remoteAddress?: string;
  }): A2AHttpDispatchResult | null {
    const { method, url, headers, bearerToken, body } = params;
    const pathname = url.pathname;
    const baseOrigin = this.deriveBaseOrigin(url, headers);
    const callerIpKey =
      params.remoteAddress ||
      headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      "local";

    // 1. Standard Well-Known Gateway Agent Card & Ed25519 JWKS
    if (
      method === "GET" &&
      (pathname === "/.well-known/agent.json" ||
        pathname === "/.well-known/agent-card.json")
    ) {
      return {
        status: 200,
        body: this.wire.buildGatewayAgentCard(baseOrigin),
      };
    }

    if (
      method === "GET" &&
      (pathname === "/.well-known/jwks.json" ||
        pathname === "/v1/a2a/jwks.json")
    ) {
      return {
        status: 200,
        body: this.crypto.getPublicJwks(),
      };
    }

    // 2. Per-Bot Agent Card (`/v1/a2a/bots/:botHandleOrId/agent.json` & `agent-card.json`)
    const botCardMatch =
      method === "GET"
        ? /^\/v1\/a2a\/bots\/([^/]+)\/agent(?:-card)?\.json$/.exec(pathname)
        : null;
    if (botCardMatch?.[1]) {
      const targetBotParam = decodeURIComponent(botCardMatch[1]);
      const caller = this.resolvePrincipal({
        bearerToken,
        headers,
        method,
        required: false,
        expectedTargetBotHandle: targetBotParam,
      });
      const card = this.wire.getBotAgentCard({
        botHandleOrId: targetBotParam,
        viewerActorId: caller.ownerActorId,
        caller,
        baseOrigin,
      });
      return {
        status: 200,
        body: card,
      };
    }

    // 3. Semantic Agent Directory (`GET /v1/a2a/directory`)
    if (method === "GET" && pathname === "/v1/a2a/directory") {
      const caller = this.resolvePrincipal({
        bearerToken,
        headers,
        method,
        required: false,
      });
      const rawOnline = url.searchParams.get("online_only");
      const onlineOnly =
        rawOnline === "1" || rawOnline === "true"
          ? true
          : rawOnline === "0" || rawOnline === "false"
            ? false
            : undefined;
      const rawPerm = url.searchParams.get("permission_profile");
      const permProfile =
        rawPerm === "read_only_probe" ||
        rawPerm === "review_comment_only" ||
        rawPerm === "managed_workspace" ||
        rawPerm === "external_side_effect"
          ? rawPerm
          : undefined;
      const qVal = url.searchParams.get("q");
      const skillVal = url.searchParams.get("skill_id");
      const tagVal = url.searchParams.get("tag");

      const cards = this.wire.searchAgentDirectory({
        search: {
          ...(qVal ? { q: qVal } : {}),
          ...(skillVal ? { skill_id: skillVal } : {}),
          ...(tagVal ? { tag: tagVal } : {}),
          ...(onlineOnly !== undefined ? { online_only: onlineOnly } : {}),
          ...(permProfile ? { permission_profile: permProfile } : {}),
        },
        viewerActorId: caller.ownerActorId,
        caller,
        baseOrigin,
      });
      return {
        status: 200,
        body: { cards },
      };
    }

    // 4. Standard A2A JSON-RPC 2.0 (`POST /a2a`, `POST /v1/a2a/rpc`, `POST /v1/a2a/bots/:botHandleOrId/rpc`)
    if (
      method === "POST" &&
      (pathname === "/a2a" || pathname === "/v1/a2a/rpc")
    ) {
      const caller = this.resolvePrincipal({
        bearerToken,
        headers,
        method,
        required: false,
      });
      return this.wire.handleJsonRpc({
        rawBody: body,
        callerActorId: caller.ownerActorId,
        caller,
        baseOrigin,
        headers,
        callerIpKey,
      });
    }

    const botRpcMatch =
      method === "POST"
        ? /^\/v1\/a2a\/bots\/([^/]+)\/rpc$/.exec(pathname)
        : null;
    if (botRpcMatch?.[1]) {
      const targetBotHint = decodeURIComponent(botRpcMatch[1]);
      const caller = this.resolvePrincipal({
        bearerToken,
        headers,
        method,
        required: false,
        expectedTargetBotHandle: targetBotHint,
      });
      return this.wire.handleJsonRpc({
        rawBody: body,
        callerActorId: caller.ownerActorId,
        caller,
        targetBotHint,
        baseOrigin,
        headers,
        callerIpKey,
      });
    }

    // 5. Persistent Task Event Stream SSE (`GET /v1/a2a/tasks/:taskId/events`)
    const taskEventsMatch =
      method === "GET"
        ? /^\/v1\/a2a\/tasks\/([^/]+)\/events$/.exec(pathname)
        : null;
    if (taskEventsMatch?.[1]) {
      const caller = this.resolvePrincipal({
        bearerToken,
        headers,
        method,
        required: false,
      });
      const qAfter = url.searchParams.get("after_seq");
      const hLastId = headers["last-event-id"]?.trim();
      const afterSeq =
        qAfter && /^\d+$/.test(qAfter)
          ? Number.parseInt(qAfter, 10)
          : hLastId && /^\d+$/.test(hLastId)
            ? Number.parseInt(hLastId, 10)
            : 0;
      const capToken =
        headers["x-a2a-task-capability"]?.trim() ||
        url.searchParams.get("capability_token")?.trim() ||
        null;
      const events = this.wire.listTaskEventsForCaller({
        taskId: decodeURIComponent(taskEventsMatch[1]),
        callerActorId: caller.ownerActorId,
        caller,
        capabilityToken: capToken,
        afterSeq,
      });
      return {
        status: 200,
        contentType: "text/event-stream; charset=utf-8",
        headers: Object.freeze({ "cache-control": "no-cache" }),
        body: this.wire.formatSseResponse(events),
      };
    }

    // 6. Reverse MCP Controlled Tool Bridge (`GET /v1/mcp/reverse/tools` & `POST /v1/mcp/reverse`)
    if (
      pathname === "/v1/mcp/reverse" ||
      pathname === "/v1/mcp/reverse/tools"
    ) {
      return this.reverseMcp.handleReverseMcpHttp({
        method,
        pathname,
        headers,
        bearerToken,
        body,
        baseOrigin,
      });
    }

    // 7. Ed25519 Agent Passport & OBO Delegation Endpoints
    if (method === "POST" && pathname === "/v1/a2a/passports/issue") {
      const caller = this.requireHumanSessionCaller({
        bearerToken,
        headers,
        method,
      });
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const botHandle =
        typeof b["bot_handle"] === "string" ? b["bot_handle"].trim() : "";
      if (!botHandle) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Passport issuance requires a non-empty "bot_handle".',
        );
      }
      const card = this.wire.getBotAgentCard({
        botHandleOrId: botHandle,
        viewerActorId: caller.ownerActorId,
        baseOrigin,
      });
      const issued = this.crypto.issuePassport({
        ownerActorId: caller.ownerActorId,
        botHandle: card.handle,
        ...(typeof b["audience"] === "string"
          ? { audience: b["audience"] }
          : {}),
        ...(typeof b["ttl_seconds"] === "number"
          ? { ttlSeconds: b["ttl_seconds"] }
          : {}),
        ...(typeof b["include_obo_grant"] === "boolean"
          ? { includeOboGrant: b["include_obo_grant"] }
          : {}),
        ...(b["obo_scope"] &&
        typeof b["obo_scope"] === "object" &&
        !Array.isArray(b["obo_scope"])
          ? { oboScope: b["obo_scope"] as Partial<A2AHandoffScope> }
          : {}),
        cardSha256: card.cardSha256,
      });
      return {
        status: 201,
        body: issued,
      };
    }

    if (method === "POST" && pathname === "/v1/a2a/passports/obo") {
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const parentOboJws =
        typeof b["parent_obo_jws"] === "string" && b["parent_obo_jws"].trim()
          ? b["parent_obo_jws"].trim()
          : bearerToken?.trim() || "";
      if (!parentOboJws) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          'OBO sub-delegation requires "parent_obo_jws" or Authorization: Bearer <parent_obo_jws>.',
        );
      }
      const actorBotHandle =
        typeof b["actor_bot_handle"] === "string"
          ? b["actor_bot_handle"].trim()
          : typeof b["bot_handle"] === "string"
            ? b["bot_handle"].trim()
            : "";
      if (!actorBotHandle) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'OBO sub-delegation requires "actor_bot_handle".',
        );
      }
      const subDelegated = this.crypto.issueSubDelegatedOboGrant({
        parentOboJws,
        actorBotHandle,
        ...(typeof b["audience"] === "string"
          ? { audience: b["audience"] }
          : {}),
        ...(typeof b["ttl_seconds"] === "number"
          ? { ttlSeconds: b["ttl_seconds"] }
          : {}),
        ...(b["requested_scope"] &&
        typeof b["requested_scope"] === "object" &&
        !Array.isArray(b["requested_scope"])
          ? { requestedScope: b["requested_scope"] as Partial<A2AHandoffScope> }
          : b["scope"] &&
              typeof b["scope"] === "object" &&
              !Array.isArray(b["scope"])
            ? { requestedScope: b["scope"] as Partial<A2AHandoffScope> }
            : {}),
        ...(typeof b["remaining_depth"] === "number"
          ? { requestedRemainingDepth: b["remaining_depth"] }
          : {}),
      });
      return {
        status: 201,
        body: subDelegated,
      };
    }

    if (method === "POST" && pathname === "/v1/a2a/passports/verify") {
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const tokenToVerify =
        (typeof b["token"] === "string" && b["token"].trim()) ||
        (typeof b["passport_jws"] === "string" && b["passport_jws"].trim()) ||
        (typeof b["obo_grant_jws"] === "string" && b["obo_grant_jws"].trim()) ||
        bearerToken?.trim() ||
        "";
      if (!tokenToVerify) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Token verification requires "token" / "passport_jws" / "obo_grant_jws".',
        );
      }
      const expectedAud =
        typeof b["expected_audience"] === "string"
          ? b["expected_audience"].trim()
          : undefined;
      return {
        status: 200,
        body: this.crypto.verifyAnyA2AToken(tokenToVerify, expectedAud),
      };
    }

    if (method === "POST" && pathname === "/v1/a2a/passports/revoke") {
      const caller = this.requireHumanSessionCaller({
        bearerToken,
        headers,
        method,
      });
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const res = this.crypto.revokePassport({
        ownerActorId: caller.ownerActorId,
        ...(typeof b["jti"] === "string" ? { jti: b["jti"] } : {}),
        ...(typeof b["bot_handle"] === "string"
          ? { botHandle: b["bot_handle"] }
          : {}),
        ...(typeof b["bump_owner_epoch"] === "boolean"
          ? { bumpOwnerEpoch: b["bump_owner_epoch"] }
          : {}),
      });
      return {
        status: 200,
        body: res,
      };
    }

    // 8. Caller-Pays Anti-Drain Budget Authorization (`POST /v1/a2a/caller-pays/authorize`)
    if (method === "POST" && pathname === "/v1/a2a/caller-pays/authorize") {
      const caller = this.requireHumanSessionCaller({
        bearerToken,
        headers,
        method,
      });
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const authorization = this.crypto.authorizeCallerCharge({
        payerOwnerId: caller.ownerActorId,
        targetBotHandle:
          typeof b["target_bot_handle"] === "string"
            ? b["target_bot_handle"]
            : "",
        maxTokens:
          typeof b["max_tokens"] === "number" ? b["max_tokens"] : -1,
        ...(b["max_charge"] &&
        typeof b["max_charge"] === "object" &&
        !Array.isArray(b["max_charge"])
          ? { maxCharge: b["max_charge"] as A2AMoney }
          : {}),
        ...(typeof b["ttl_seconds"] === "number"
          ? { ttlSeconds: b["ttl_seconds"] }
          : {}),
      });
      return {
        status: 201,
        body: {
          authorization,
          ...authorization,
        },
      };
    }

    // 9. Programmatic Milestone Verification & `402` Settlement Webhooks
    const verifyMsMatch =
      method === "POST"
        ? /^\/v1\/a2a\/settlement\/milestones\/([^/]+)\/verify-evidence$/.exec(
            pathname,
          )
        : null;
    if (verifyMsMatch?.[1]) {
      const caller = this.requireAuthenticatedCaller({
        bearerToken,
        headers,
        method,
      });
      const b =
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const evidence = this.settlement.verifyMilestoneEvidence({
        callerOwnerActorId: caller.ownerActorId,
        verifierId: caller.verifierId,
        milestoneId: decodeURIComponent(verifyMsMatch[1]),
        oboScope: caller.oboScope,
        input: {
          ...(typeof b["task_id"] === "string" ? { task_id: b["task_id"] } : {}),
          artifact_sha256:
            typeof b["artifact_sha256"] === "string"
              ? b["artifact_sha256"]
              : "",
          ...(Array.isArray(b["checks"])
            ? {
                checks: b["checks"] as {
                  readonly check_id: string;
                  readonly label?: string;
                  readonly kind?:
                    | "objective_hash"
                    | "objective_test"
                    | "subjective_review";
                  readonly result: "pass" | "fail" | "unknown";
                  readonly evidence_sha256?: string;
                }[],
              }
            : {}),
        },
      });
      return {
        status: 200,
        body: { evidence },
      };
    }

    const challengeMatch =
      method === "GET"
        ? /^\/v1\/a2a\/settlement\/escrow\/([^/]+)\/challenge$/.exec(pathname)
        : null;
    if (challengeMatch?.[1]) {
      const challenge = this.settlement.buildEscrowChallenge(
        decodeURIComponent(challengeMatch[1]),
        baseOrigin,
      );
      return {
        status: 200,
        body: { challenge },
      };
    }

    const webhookMatch =
      method === "POST"
        ? /^\/v1\/a2a\/settlement\/webhooks\/([^/]+)$/.exec(pathname)
        : null;
    if (webhookMatch?.[1]) {
      const rawBody =
        params.rawBodyText !== undefined
          ? params.rawBodyText
          : typeof body === "string"
            ? body
            : JSON.stringify(body ?? {});
      const sigHeader =
        headers["x-a2a-webhook-signature"] ??
        headers["x-webhook-signature"] ??
        headers["stripe-signature"];
      const out = this.settlement.handlePaymentWebhook({
        provider: decodeURIComponent(webhookMatch[1]),
        rawBody,
        parsedBody: body,
        signatureHeader: sigHeader,
      });
      return {
        status: 200,
        body: out,
      };
    }

    return null;
  }

  /**
   * Handles authenticated human-owner `/v1/platform/a2a/*` routes.
   * Returns `null` if the pathname is not under `/v1/platform/a2a/`.
   */
  tryHandlePlatformA2ARoute(params: {
    readonly method: string;
    readonly url: URL;
    readonly actorId: string;
    readonly body: unknown;
    readonly callerIpKey?: string;
  }): { readonly status: number; readonly body: unknown } | null {
    const { method, url, actorId, body } = params;
    const pathname = url.pathname;
    if (!pathname.startsWith("/v1/platform/a2a/")) {
      return null;
    }

    if (
      method !== "GET" &&
      body !== undefined &&
      body !== null &&
      (typeof body !== "object" || Array.isArray(body))
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Request body must be a JSON object.",
      );
    }

    const b =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};

    // ─── Pillar 1: Bilateral Negotiations ────────────────────────────────────
    if (pathname === "/v1/platform/a2a/negotiations") {
      if (method === "POST") {
        const session = this.negotiation.startNegotiation(
          actorId,
          b as unknown as StartA2ANegotiationInput,
          params.callerIpKey ?? "local",
        );
        return { status: 201, body: { session } };
      }
      if (method === "GET") {
        const sessions = this.negotiation.listNegotiationsForActor(actorId);
        return { status: 200, body: { sessions } };
      }
    }

    const negGetMatch =
      method === "GET"
        ? /^\/v1\/platform\/a2a\/negotiations\/([^/]+)$/.exec(pathname)
        : null;
    if (negGetMatch?.[1]) {
      const session = this.negotiation.getNegotiationForActor(
        decodeURIComponent(negGetMatch[1]),
        actorId,
      );
      return { status: 200, body: { session } };
    }

    const negDecisionMatch =
      method === "POST"
        ? /^\/v1\/platform\/a2a\/negotiations\/([^/]+)\/decision$/.exec(
            pathname,
          )
        : null;
    if (negDecisionMatch?.[1]) {
      const res = this.negotiation.decideConclusionCard(
        decodeURIComponent(negDecisionMatch[1]),
        actorId,
        b as unknown as DecideA2AConclusionCardInput,
      );
      return { status: 200, body: res };
    }

    // ─── Pillar 3: Decoupled HandoffProposals & Preauthorizations ────────────
    if (pathname === "/v1/platform/a2a/proposals") {
      if (method === "GET") {
        const taskId = url.searchParams.get("task_id") ?? undefined;
        const status = url.searchParams.get("status") ?? undefined;
        const proposals = this.reverseMcp.listHandoffProposals(actorId, {
          ...(taskId ? { task_id: taskId } : {}),
          ...(status ? { status } : {}),
        });
        return { status: 200, body: { proposals } };
      }
      if (method === "POST") {
        const proposal = this.reverseMcp.submitHandoffProposal({
          ownerActorId: actorId,
          input: b as unknown as SubmitHandoffProposalInput,
        });
        return { status: 201, body: { proposal } };
      }
    }

    const propDecisionMatch =
      method === "POST"
        ? /^\/v1\/platform\/a2a\/proposals\/([^/]+)\/decision$/.exec(pathname)
        : null;
    if (propDecisionMatch?.[1]) {
      const proposal = this.reverseMcp.decideHandoffProposal(
        actorId,
        decodeURIComponent(propDecisionMatch[1]),
        b as unknown as DecideHandoffProposalInput,
      );
      return { status: 200, body: { proposal } };
    }

    if (method === "POST" && pathname === "/v1/platform/a2a/preauthorizations") {
      if (
        b["allowed_paths"] !== undefined &&
        (!Array.isArray(b["allowed_paths"]) ||
          !b["allowed_paths"].every((item) => typeof item === "string"))
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Preauthorization "allowed_paths" must be an array of strings when supplied.',
        );
      }
      if (
        b["max_tokens"] !== undefined &&
        (typeof b["max_tokens"] !== "number" ||
          !Number.isSafeInteger(b["max_tokens"]) ||
          b["max_tokens"] <= 0)
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Preauthorization "max_tokens" must be a positive integer when supplied.',
        );
      }
      if (b["enabled"] !== undefined && typeof b["enabled"] !== "boolean") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Preauthorization "enabled" must be a boolean when supplied.',
        );
      }
      const res = this.reverseMcp.upsertPreauthorization(actorId, {
        ...(typeof b["source_bot_handle"] === "string" ||
        b["source_bot_handle"] === null
          ? { source_bot_handle: b["source_bot_handle"] as string | null }
          : {}),
        target_bot_handle:
          typeof b["target_bot_handle"] === "string"
            ? b["target_bot_handle"]
            : "",
        ...(b["allowed_paths"] !== undefined
          ? { allowed_paths: b["allowed_paths"] as readonly string[] }
          : {}),
        ...(b["max_tokens"] !== undefined
          ? { max_tokens: b["max_tokens"] as number }
          : {}),
        ...(b["enabled"] !== undefined
          ? { enabled: b["enabled"] as boolean }
          : {}),
      });
      return { status: 200, body: res };
    }

    // ─── Pillar 4: Multi-Hop `1 -> N` DAG Runs & Trace Graph ─────────────────
    if (pathname === "/v1/platform/a2a/dags") {
      if (method === "POST") {
        const run = this.dag.createDagRun(
          actorId,
          b as unknown as CreateA2ADagRunInput,
        );
        return { status: 201, body: { run } };
      }
      if (method === "GET") {
        const rootTaskId = url.searchParams.get("root_task_id") ?? undefined;
        const runs = this.dag.listDagRuns(actorId, rootTaskId);
        return { status: 200, body: { runs } };
      }
    }

    const dagGetMatch =
      method === "GET"
        ? /^\/v1\/platform\/a2a\/dags\/([^/]+)$/.exec(pathname)
        : null;
    if (dagGetMatch?.[1]) {
      const run = this.dag.getDagRun(
        actorId,
        decodeURIComponent(dagGetMatch[1]),
      );
      return { status: 200, body: { run } };
    }

    const dagReconcileMatch =
      method === "POST"
        ? /^\/v1\/platform\/a2a\/dags\/([^/]+)\/reconcile$/.exec(pathname)
        : null;
    if (dagReconcileMatch?.[1]) {
      const rawAction = b["action"];
      if (
        rawAction !== undefined &&
        rawAction !== "reconcile" &&
        rawAction !== "cancel" &&
        rawAction !== "trigger_fallback"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'Invalid DAG reconcile "action"; expected "reconcile", "cancel", or "trigger_fallback".',
        );
      }
      const action = rawAction ?? "reconcile";
      const run = this.dag.reconcileDagRun(
        actorId,
        decodeURIComponent(dagReconcileMatch[1]),
        action,
      );
      return { status: 200, body: { run } };
    }

    const traceGetMatch =
      method === "GET"
        ? /^\/v1\/platform\/a2a\/traces\/([^/]+)$/.exec(pathname)
        : null;
    if (traceGetMatch?.[1]) {
      const trace = this.dag.getTraceGraph(
        actorId,
        decodeURIComponent(traceGetMatch[1]),
      );
      return { status: 200, body: trace };
    }

    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Unknown A2A platform endpoint ${method} ${pathname}.`,
    );
  }
}
