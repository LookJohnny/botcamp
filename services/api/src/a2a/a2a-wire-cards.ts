import { createHmac, randomUUID } from "node:crypto";
import https from "node:https";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AAgentCard,
  type A2AAgentSkill,
  type A2ADirectorySearchParams,
  type A2AHandoffScope,
  type A2AJsonRpcResponse,
  type A2APermissionProfile,
  type A2APushNotificationConfig,
  type A2ATaskEventView,
  type A2ATaskView,
  type A2AWireArtifact,
  type A2AWireMessage,
  type A2AWirePart,
  type A2AWireTaskState,
  type A2AWireTaskStatus,
} from "@botcamp/contracts";
import type { A2ACryptoAndPassportService } from "./a2a-crypto.js";
import {
  assertSafeA2AWebhookUrl,
  canonicalJson,
  safeJsonParse,
  scrubOutboundA2AText,
  sha256Hex,
  verifyResolvedWebhookIpsSafe,
  type A2AActorRow,
  type A2AStoreHost,
} from "./a2a-schema.js";

export const A2A_OPENAPI_PATH = "/docs/a2a-openapi-v1.json";

export interface A2AWireCallerContext {
  readonly kind: "human_session" | "passport" | "obo" | "anonymous";
  readonly ownerActorId: string | null;
  readonly botHandle: string | null;
  readonly oboScope: A2AHandoffScope | null;
  readonly grantJti?: string | null;
  readonly anonCapabilityToken?: string | null;
}

interface WireTaskRow {
  readonly task_id: string;
  readonly session_id: string;
  readonly trace_id: string;
  readonly caller_actor_id: string | null;
  readonly caller_principal_kind?: string;
  readonly caller_bot_handle?: string | null;
  readonly caller_grant_jti?: string | null;
  readonly anon_access_token_sha256: string | null;
  readonly target_bot_actor_id: string;
  readonly target_bot_handle: string;
  readonly target_owner_actor_id: string | null;
  readonly state: A2AWireTaskState;
  readonly status_json: string;
  readonly history_json: string;
  readonly artifacts_json: string;
  readonly metadata_json: string;
  readonly revision: number;
  readonly last_event_seq: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskEventRow {
  readonly event_id: string;
  readonly task_id: string;
  readonly seq: number;
  readonly revision: number;
  readonly trace_id: string;
  readonly kind: "status" | "artifact";
  readonly status_json: string | null;
  readonly artifact_json: string | null;
  readonly is_final: number;
  readonly payload_sha256: string;
  readonly occurred_at: string;
}

export class A2AWireAndCardsService {
  private readonly db: DatabaseSync;
  private readonly runInTransaction: <T>(fn: () => T) => T;
  private readonly host: A2AStoreHost;
  private readonly cryptoService: A2ACryptoAndPassportService;

  constructor(params: {
    readonly db: DatabaseSync;
    readonly runInTransaction: <T>(fn: () => T) => T;
    readonly host: A2AStoreHost;
    readonly cryptoService: A2ACryptoAndPassportService;
  }) {
    this.db = params.db;
    this.runInTransaction = params.runInTransaction;
    this.host = params.host;
    this.cryptoService = params.cryptoService;
  }

  isBotPubliclyDiscoverable(bot: A2AActorRow): boolean {
    const vis = (bot.a2a_card_visibility ?? "auto").trim().toLowerCase();
    if (vis === "private") {
      return false;
    }
    if (vis === "public") {
      return true;
    }
    if (bot.owner_actor_id === null) {
      return true;
    }
    const owner = this.db
      .prepare(
        "SELECT gatekeeper_enabled, gatekeeper_bot_actor_id FROM platform_actors WHERE actor_id = ?",
      )
      .get(bot.owner_actor_id) as
      | {
          readonly gatekeeper_enabled?: number;
          readonly gatekeeper_bot_actor_id?: string | null;
        }
      | undefined;
    if (
      owner?.gatekeeper_enabled === 1 &&
      owner.gatekeeper_bot_actor_id === bot.actor_id
    ) {
      return true;
    }
    const hasActiveIntake = this.db
      .prepare(
        "SELECT 1 FROM public_intake_links WHERE host_actor_id = ? AND status = 'active' LIMIT 1",
      )
      .get(bot.owner_actor_id);
    if (hasActiveIntake && owner?.gatekeeper_bot_actor_id === bot.actor_id) {
      return true;
    }
    const hasScreeningPost = this.db
      .prepare(
        "SELECT 1 FROM social_posts WHERE screening_enabled = 1 AND screening_bot_actor_id = ? LIMIT 1",
      )
      .get(bot.actor_id);
    if (hasScreeningPost) {
      return true;
    }
    return false;
  }

  private collectBotOwnerPrivatePhrases(bot: A2AActorRow): readonly string[] {
    const phrases: string[] = [];
    if (bot.bot_reject_rules && bot.bot_reject_rules.trim()) {
      phrases.push(bot.bot_reject_rules.trim());
    }
    if (!bot.owner_actor_id) {
      return phrases;
    }
    const ownerRow = this.db
      .prepare(
        "SELECT gatekeeper_rules FROM platform_actors WHERE actor_id = ?",
      )
      .get(bot.owner_actor_id) as
      | { readonly gatekeeper_rules?: string | null }
      | undefined;
    if (ownerRow?.gatekeeper_rules?.trim()) {
      phrases.push(ownerRow.gatekeeper_rules.trim());
    }
    const intakeRows = this.db
      .prepare(
        "SELECT reject_rules FROM public_intake_links WHERE host_actor_id = ?",
      )
      .all(bot.owner_actor_id) as { readonly reject_rules: string }[];
    for (const ir of intakeRows) {
      if (ir.reject_rules?.trim()) {
        phrases.push(ir.reject_rules.trim());
      }
    }
    const memText = this.host.getCliMemoryPrivateText?.(bot.owner_actor_id);
    if (memText && memText.trim()) {
      phrases.push(memText.trim());
    }
    const botMems = this.db
      .prepare(
        "SELECT rule_text FROM platform_bot_memories WHERE owner_actor_id = ?",
      )
      .all(bot.owner_actor_id) as { readonly rule_text: string }[];
    for (const m of botMems) {
      if (m.rule_text?.trim()) {
        phrases.push(m.rule_text.trim());
      }
    }
    const internalPricing = this.db
      .prepare(
        `SELECT title, clause_text FROM commercial_pricing_rules
         WHERE owner_actor_id = ?
           AND (visibility = 'internal_guardrail_only' OR category = 'min_price_floor')`,
      )
      .all(bot.owner_actor_id) as {
      readonly title: string;
      readonly clause_text: string;
    }[];
    for (const pr of internalPricing) {
      if (pr.title?.trim()) phrases.push(pr.title.trim());
      if (pr.clause_text?.trim()) phrases.push(pr.clause_text.trim());
    }
    return phrases;
  }

  canCallerSeeOrInvokeBot(
    bot: A2AActorRow,
    caller: A2AWireCallerContext,
  ): boolean {
    if (caller.kind === "obo" && caller.oboScope) {
      const allowedHandles = caller.oboScope.recipient_bot_handles.map((h) =>
        h.toLowerCase(),
      );
      const handleCovered =
        allowedHandles.includes("*") ||
        allowedHandles.includes(bot.handle.toLowerCase());
      if (!handleCovered) {
        return false;
      }
      if (this.isBotPubliclyDiscoverable(bot)) {
        return true;
      }
      // Private bots require same owner AND explicit handle grant (not wildcard '*')
      return (
        caller.ownerActorId !== null &&
        bot.owner_actor_id === caller.ownerActorId &&
        allowedHandles.includes(bot.handle.toLowerCase())
      );
    }

    if (caller.kind === "passport") {
      if (this.isBotPubliclyDiscoverable(bot)) {
        return true;
      }
      return (
        caller.ownerActorId !== null &&
        bot.owner_actor_id === caller.ownerActorId &&
        caller.botHandle !== null &&
        caller.botHandle.toLowerCase() === bot.handle.toLowerCase()
      );
    }

    if (this.isBotPubliclyDiscoverable(bot)) {
      return true;
    }
    return (
      caller.kind === "human_session" &&
      caller.ownerActorId !== null &&
      bot.owner_actor_id === caller.ownerActorId
    );
  }

  private resolveBotOnlineState(
    bot: A2AActorRow,
  ): "online" | "offline" | "standby" {
    if (bot.bot_engine === "local_oar" && bot.owner_actor_id) {
      const online = this.host.isRunnerOnlineForOwner(
        bot.owner_actor_id,
        bot.oar_runtime_family,
      );
      return online ? "online" : "offline";
    }
    if (bot.online_state === "offline") {
      return "offline";
    }
    if (bot.online_state === "busy") {
      return "standby";
    }
    return "online";
  }

  buildGatewayAgentCard(baseOrigin: string): A2AAgentCard {
    const cleanOrigin = baseOrigin.replace(/\/+$/, "");
    const updatedAt = "2026-01-01T00:00:00.000Z";
    const skills: readonly A2AAgentSkill[] = Object.freeze([
      Object.freeze({
        id: "a2a.directory.discover",
        name: "Discover Service Agent Cards",
        description:
          "Search and discover verified public service & gatekeeper Agent Cards by skill, domain tag, online SLA, and permission profile.",
        tags: Object.freeze(["discovery", "agent-card", "a2a", "directory"]),
        examples: Object.freeze([
          "Find online gatekeeper or code-audit agents supporting read_only_probe",
        ]),
        inputModes: Object.freeze(["text/plain", "application/json"]),
        outputModes: Object.freeze(["application/json", "text/markdown"]),
        inputSchema: Object.freeze({
          type: "object",
          properties: {
            q: { type: "string" },
            skill_id: { type: "string" },
            online_only: { type: "boolean" },
          },
        }),
        outputSchema: Object.freeze({
          type: "object",
          properties: {
            cards: { type: "array" },
          },
        }),
        requiredPermissionProfile: "read_only_probe" as const,
        billingMode: "no_platform_charge" as const,
      }),
      Object.freeze({
        id: "a2a.bilateral.negotiation",
        name: "Bilateral Delegate-to-Gatekeeper Negotiation",
        description:
          "Bounded multi-turn structured commercial scope & pricing negotiation with asymmetric reserve-price firewall.",
        tags: Object.freeze(["negotiation", "commercial", "gatekeeper", "deal-os"]),
        examples: Object.freeze([
          "Negotiate scope and delivery schedule for an enterprise RAG project",
        ]),
        inputModes: Object.freeze(["text/plain", "application/json"]),
        outputModes: Object.freeze(["application/json", "text/markdown"]),
        requiredPermissionProfile: "read_only_probe" as const,
        billingMode: "caller_pays" as const,
      }),
    ]);

    const unsignedCard = {
      protocolVersion: "0.2.5" as const,
      compatVersions: Object.freeze(["0.1.0", "0.2.5"] as const),
      name: "BotCamp Open A2A Gateway",
      handle: "botcamp-gateway",
      description:
        "Standard A2A v0.2.5 / v0.1.0 Interoperability Gateway supporting Agent Card discovery, JSON-RPC 2.0 task lifecycle, SSE event streaming, Reverse MCP controlled tools, 1->N DAG fan-out, and Ed25519 Agent Passports.",
      url: `${cleanOrigin}/v1/a2a/rpc`,
      compatRpcUrl: `${cleanOrigin}/a2a`,
      provider: Object.freeze({
        organization: "BotCamp Network",
        ownerHandle: "system",
        url: cleanOrigin || "/",
      }),
      version: "5.4.0",
      documentationUrl: `${cleanOrigin}${A2A_OPENAPI_PATH}`,
      capabilities: Object.freeze({
        streaming: true,
        pushNotifications: true,
        stateTransitionHistory: true,
        bilateralNegotiation: true,
        reverseMcpTools: true,
        multiHopDag: true,
      }),
      authentication: Object.freeze({
        schemes: Object.freeze(["Bearer", "Ed25519-AgentPassport"] as const),
        jwksUri: `${cleanOrigin}/.well-known/jwks.json`,
      }),
      defaultInputModes: Object.freeze(["text/plain", "application/json"]),
      defaultOutputModes: Object.freeze(["text/markdown", "application/json"]),
      onlineState: "online" as const,
      responseSlaSeconds: 15,
      skills,
      updatedAt,
    };

    const cardSha256 = sha256Hex(canonicalJson(unsignedCard));
    return Object.freeze({
      ...unsignedCard,
      cardSha256,
    });
  }

  private buildBotAgentCardInternal(
    bot: A2AActorRow,
    baseOrigin: string,
  ): A2AAgentCard {
    const cleanOrigin = baseOrigin.replace(/\/+$/, "");
    const owner = bot.owner_actor_id
      ? (this.db
          .prepare(
            "SELECT handle, display_name FROM platform_actors WHERE actor_id = ?",
          )
          .get(bot.owner_actor_id) as
          | { readonly handle: string; readonly display_name: string }
          | undefined)
      : undefined;

    const reqPerm: A2APermissionProfile =
      bot.default_permission_profile === "managed_workspace"
        ? "managed_workspace"
        : "read_only_probe";
    const billingMode =
      bot.bot_engine === "local_oar"
        ? ("byo_cli" as const)
        : bot.bot_engine === "cloud_api"
          ? ("caller_pays" as const)
          : ("no_platform_charge" as const);

    const privatePhrases = this.collectBotOwnerPrivatePhrases(bot);
    const safeDisplayName =
      scrubOutboundA2AText({
        rawText: bot.display_name || bot.handle,
        privatePhrases,
      }).text || bot.handle;
    const safeRoleTitle = scrubOutboundA2AText({
      rawText: bot.role_title || "",
      privatePhrases,
    }).text;
    const safeBio =
      scrubOutboundA2AText({
        rawText:
          bot.bio ||
          safeRoleTitle ||
          `${safeDisplayName} 标准 A2A 协作与咨询服务智能体`,
        privatePhrases,
      }).text || `${safeDisplayName} 标准 A2A 智能体`;

    const roleTokens = `${safeRoleTitle} ${safeBio} ${bot.handle}`
      .toLowerCase()
      .split(/[\s,，。；;/|·_\-[\]]+/)
      .filter(
        (t) =>
          t.length >= 2 &&
          !t.includes("redacted") &&
          !t.includes("脱敏"),
      )
      .slice(0, 6);
    const baseTags = Array.from(
      new Set(["a2a", bot.bot_engine ?? "builtin", ...roleTokens]),
    ).slice(0, 8);

    const skills: A2AAgentSkill[] = [
      Object.freeze({
        id: `${bot.handle}.task_collaboration`,
        name: `${safeDisplayName} · 任务协作与专业咨询`,
        description: safeBio,
        tags: Object.freeze(baseTags),
        examples: Object.freeze([
          `向 @${bot.handle} 提交结构化任务需求并获取版本化交付产物`,
        ]),
        inputModes: Object.freeze(["text/plain", "application/json"]),
        outputModes: Object.freeze(["text/markdown", "application/json"]),
        inputSchema: Object.freeze({
          type: "object",
          required: ["message"],
          properties: {
            id: { type: "string" },
            sessionId: { type: "string" },
            message: { type: "object" },
          },
        }),
        outputSchema: Object.freeze({
          type: "object",
          properties: {
            id: { type: "string" },
            status: { type: "object" },
            artifacts: { type: "array" },
          },
        }),
        requiredPermissionProfile: reqPerm,
        billingMode,
      }),
    ];

    if (this.isBotPubliclyDiscoverable(bot)) {
      skills.push(
        Object.freeze({
          id: `${bot.handle}.commercial_gatekeeper`,
          name: `${safeDisplayName} · 商业需求初筛与双边接洽`,
          description:
            "支持外部 Agent 自动接洽对齐项目范围、交付排期与合作条款（内置底牌防泄密网关）。",
          tags: Object.freeze(["gatekeeper", "negotiation", "commercial", "intake"]),
          examples: Object.freeze([
            "发送项目需求摘要、目标交付周期与公开意向预算进行自动接洽",
          ]),
          inputModes: Object.freeze(["text/plain", "application/json"]),
          outputModes: Object.freeze(["application/json", "text/markdown"]),
          requiredPermissionProfile: "read_only_probe" as const,
          billingMode: "no_platform_charge" as const,
        }),
      );
    }

    const onlineState = this.resolveBotOnlineState(bot);
    const encodedHandle = encodeURIComponent(bot.handle);
    const unsignedCard = {
      protocolVersion: "0.2.5" as const,
      compatVersions: Object.freeze(["0.1.0", "0.2.5"] as const),
      name: safeDisplayName,
      handle: bot.handle,
      description: safeBio,
      url: `${cleanOrigin}/v1/a2a/bots/${encodedHandle}/rpc`,
      compatRpcUrl: `${cleanOrigin}/a2a`,
      provider: Object.freeze({
        organization: owner ? `${owner.display_name} Studio` : "BotCamp Platform",
        ownerHandle: owner?.handle ?? "system",
        url: cleanOrigin || "/",
      }),
      version: "5.4.0",
      documentationUrl: `${cleanOrigin}${A2A_OPENAPI_PATH}`,
      capabilities: Object.freeze({
        streaming: true,
        pushNotifications: true,
        stateTransitionHistory: true,
        bilateralNegotiation: true,
        reverseMcpTools: true,
        multiHopDag: true,
      }),
      authentication: Object.freeze({
        schemes: Object.freeze(["Bearer", "Ed25519-AgentPassport"] as const),
        jwksUri: `${cleanOrigin}/.well-known/jwks.json`,
      }),
      defaultInputModes: Object.freeze(["text/plain", "application/json"]),
      defaultOutputModes: Object.freeze(["text/markdown", "application/json"]),
      onlineState,
      responseSlaSeconds: bot.bot_engine === "local_oar" ? 45 : 15,
      skills: Object.freeze(skills),
      updatedAt: bot.updated_at,
    };

    const cardSha256 = sha256Hex(canonicalJson(unsignedCard));
    return Object.freeze({
      ...unsignedCard,
      cardSha256,
    });
  }

  resolveBotForCardOrRpc(botHandleOrId: string): A2AActorRow {
    const clean = botHandleOrId.trim().replace(/^@/, "");
    if (!clean) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "Bot identifier is empty.",
      );
    }
    const actor = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE lower(handle) = lower(?) OR actor_id = ?",
      )
      .get(clean, clean) as A2AActorRow | undefined;
    if (!actor) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Agent "${botHandleOrId}" not found.`,
      );
    }
    if (actor.kind === "bot") {
      return actor;
    }
    // If a human profile handle is queried (e.g. from Profile InspectorDrawer), resolve their gatekeeper/service Bot if available!
    if (actor.gatekeeper_bot_actor_id) {
      const gk = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
        )
        .get(actor.gatekeeper_bot_actor_id) as A2AActorRow | undefined;
      if (gk) return gk;
    }
    const ownedBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ? ORDER BY created_at ASC LIMIT 1",
      )
      .get(actor.actor_id) as A2AActorRow | undefined;
    if (ownedBot) {
      return ownedBot;
    }
    const sysBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id IS NULL ORDER BY created_at ASC LIMIT 1",
      )
      .get() as A2AActorRow | undefined;
    if (sysBot && actor.gatekeeper_enabled === 1) {
      return sysBot;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `No published service Agent Card found for "${botHandleOrId}".`,
    );
  }

  getBotAgentCard(params: {
    readonly botHandleOrId: string;
    readonly viewerActorId: string | null;
    readonly caller?: A2AWireCallerContext;
    readonly baseOrigin: string;
  }): A2AAgentCard {
    const bot = this.resolveBotForCardOrRpc(params.botHandleOrId);
    const effCaller: A2AWireCallerContext = params.caller ?? {
      kind: params.viewerActorId ? "human_session" : "anonymous",
      ownerActorId: params.viewerActorId,
      botHandle: null,
      oboScope: null,
    };
    if (!this.canCallerSeeOrInvokeBot(bot, effCaller)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Agent Card for "@${bot.handle}" is private or outside delegated scope; owner authentication is required.`,
      );
    }
    return this.buildBotAgentCardInternal(bot, params.baseOrigin);
  }

  searchAgentDirectory(params: {
    readonly search: A2ADirectorySearchParams;
    readonly viewerActorId: string | null;
    readonly caller?: A2AWireCallerContext;
    readonly baseOrigin: string;
  }): readonly A2AAgentCard[] {
    const botRows = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' ORDER BY created_at ASC",
      )
      .all() as unknown as A2AActorRow[];

    const effCaller: A2AWireCallerContext = params.caller ?? {
      kind: params.viewerActorId ? "human_session" : "anonymous",
      ownerActorId: params.viewerActorId,
      botHandle: null,
      oboScope: null,
    };

    const qLower = (params.search.q ?? "").trim().toLowerCase();
    const skillIdLower = (params.search.skill_id ?? "").trim().toLowerCase();
    const tagLower = (params.search.tag ?? "").trim().toLowerCase();
    const onlineOnly = params.search.online_only === true;
    const permFilter = params.search.permission_profile;

    const results: A2AAgentCard[] = [];
    for (const bot of botRows) {
      if (!this.canCallerSeeOrInvokeBot(bot, effCaller)) {
        continue;
      }
      const card = this.buildBotAgentCardInternal(bot, params.baseOrigin);
      if (onlineOnly && card.onlineState !== "online") {
        continue;
      }
      if (
        permFilter &&
        !card.skills.some((s) => s.requiredPermissionProfile === permFilter)
      ) {
        continue;
      }
      if (
        skillIdLower &&
        !card.skills.some((s) => s.id.toLowerCase().includes(skillIdLower))
      ) {
        continue;
      }
      if (
        tagLower &&
        !card.skills.some((s) =>
          s.tags.some((t) => t.toLowerCase() === tagLower),
        )
      ) {
        continue;
      }
      if (qLower) {
        const hay = [
          card.name,
          card.handle,
          card.description,
          card.provider.organization,
          ...card.skills.flatMap((s) => [s.id, s.name, s.description, ...s.tags]),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(qLower)) {
          continue;
        }
      }
      results.push(card);
      if (results.length >= 100) break;
    }
    return Object.freeze(results);
  }

  // ─── Standard A2A Task Lifecycle, Persistent Event Log, SSE & SSRF-Safe Push Webhooks ─

  private extractMessageText(msg: A2AWireMessage): string {
    const chunks: string[] = [];
    for (const p of msg.parts) {
      if (p.type === "text" && typeof p.text === "string") {
        chunks.push(p.text);
      } else if (p.type === "data" && p.data) {
        chunks.push(JSON.stringify(p.data));
      }
    }
    return chunks.join("\n").trim();
  }

  private normalizeIncomingWireMessage(raw: unknown): A2AWireMessage {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'A2A task send requires a valid "message" object.',
      );
    }
    const obj = raw as Record<string, unknown>;
    const role: "user" | "agent" = obj["role"] === "agent" ? "agent" : "user";
    const rawParts = Array.isArray(obj["parts"]) ? obj["parts"] : [];
    const parts: A2AWirePart[] = [];
    for (const rp of rawParts) {
      if (!rp || typeof rp !== "object" || Array.isArray(rp)) continue;
      const p = rp as Record<string, unknown>;
      if (
        (p["type"] === "text" || p["kind"] === "text" || typeof p["text"] === "string") &&
        typeof p["text"] === "string"
      ) {
        parts.push(
          Object.freeze({
            type: "text" as const,
            text: p["text"].slice(0, 16_000),
          }),
        );
      } else if (
        (p["type"] === "data" || p["kind"] === "data") &&
        p["data"] &&
        typeof p["data"] === "object" &&
        !Array.isArray(p["data"])
      ) {
        parts.push(
          Object.freeze({
            type: "data" as const,
            data: Object.freeze({ ...(p["data"] as Record<string, unknown>) }),
          }),
        );
      }
    }
    if (parts.length === 0 && typeof obj["text"] === "string") {
      parts.push(
        Object.freeze({
          type: "text" as const,
          text: obj["text"].slice(0, 16_000),
        }),
      );
    }
    if (parts.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'A2A "message.parts" must contain at least one valid text or data part.',
      );
    }
    const metadata =
      obj["metadata"] &&
      typeof obj["metadata"] === "object" &&
      !Array.isArray(obj["metadata"])
        ? Object.freeze({ ...(obj["metadata"] as Record<string, unknown>) })
        : undefined;
    return Object.freeze({
      role,
      parts: Object.freeze(parts),
      ...(metadata ? { metadata } : {}),
    });
  }

  private validateAndStorePushConfig(
    taskId: string,
    callerActorId: string | null,
    rawConfig: unknown,
  ): A2APushNotificationConfig {
    if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Invalid pushNotification config object.",
      );
    }
    const cfg = rawConfig as Record<string, unknown>;
    const rawUrl = typeof cfg["url"] === "string" ? cfg["url"].trim() : "";
    if (!rawUrl) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'pushNotification requires a non-empty "url".',
      );
    }
    // Mandatory zero-exception HTTPS SSRF protection: blocks plain HTTP, loopback, RFC1918 private nets, link-local 169.254.169.254!
    const safeUrl = assertSafeA2AWebhookUrl(rawUrl);
    if (cfg["token"] !== undefined && cfg["token"] !== null) {
      if (typeof cfg["token"] !== "string") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'pushNotification "token" must be a string when supplied.',
        );
      }
      const rawTok = cfg["token"];
      if (
        rawTok.length > 0 &&
        (rawTok.length > 256 || !/^[\x21-\x7E]+$/.test(rawTok))
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          'pushNotification "token" must contain 1..256 visible HTTP token ASCII characters without leading/trailing/embedded whitespace or control bytes.',
        );
      }
    }
    const token =
      typeof cfg["token"] === "string" && cfg["token"].length > 0
        ? cfg["token"]
        : undefined;
    const rawAuth =
      cfg["authentication"] &&
      typeof cfg["authentication"] === "object" &&
      !Array.isArray(cfg["authentication"])
        ? (cfg["authentication"] as Record<string, unknown>)
        : undefined;
    const schemes = Array.isArray(rawAuth?.["schemes"])
      ? (rawAuth["schemes"] as unknown[])
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .slice(0, 4)
      : undefined;

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO a2a_push_notifications (
           task_id, caller_actor_id, url, token, auth_schemes_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           url = excluded.url,
           token = excluded.token,
           auth_schemes_json = excluded.auth_schemes_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        taskId,
        callerActorId,
        safeUrl,
        token ?? null,
        JSON.stringify(schemes ?? []),
        nowIso,
      );

    return Object.freeze({
      url: safeUrl,
      ...(token !== undefined ? { token } : {}),
      ...(schemes && schemes.length > 0
        ? { authentication: Object.freeze({ schemes: Object.freeze(schemes) }) }
        : {}),
    });
  }

  private appendTaskEventInternal(params: {
    readonly taskId: string;
    readonly traceId: string;
    readonly revision: number;
    readonly kind: "status" | "artifact";
    readonly status?: A2AWireTaskStatus;
    readonly artifact?: A2AWireArtifact;
    readonly isFinal: boolean;
    readonly occurredAt: string;
  }): A2ATaskEventView {
    const seqRow = this.db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM a2a_task_events WHERE task_id = ?",
      )
      .get(params.taskId) as { readonly max_seq: number };
    const nextSeq = seqRow.max_seq + 1;
    const eventId = `a2aev_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const payloadSha256 = sha256Hex(
      canonicalJson({
        task_id: params.taskId,
        seq: nextSeq,
        revision: params.revision,
        kind: params.kind,
        status: params.status ?? null,
        artifact: params.artifact ?? null,
        final: params.isFinal,
      }),
    );

    this.db
      .prepare(
        `INSERT INTO a2a_task_events (
           event_id, task_id, seq, revision, trace_id, kind,
           status_json, artifact_json, is_final, payload_sha256, occurred_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        params.taskId,
        nextSeq,
        params.revision,
        params.traceId,
        params.kind,
        params.status ? JSON.stringify(params.status) : null,
        params.artifact ? JSON.stringify(params.artifact) : null,
        params.isFinal ? 1 : 0,
        payloadSha256,
        params.occurredAt,
      );

    this.db
      .prepare(
        "UPDATE a2a_wire_tasks SET last_event_seq = ? WHERE task_id = ?",
      )
      .run(nextSeq, params.taskId);

    return Object.freeze({
      event_id: eventId,
      task_id: params.taskId,
      seq: nextSeq,
      revision: params.revision,
      trace_id: params.traceId,
      kind: params.kind,
      ...(params.status ? { status: params.status } : {}),
      ...(params.artifact ? { artifact: params.artifact } : {}),
      final: params.isFinal,
      payload_sha256: payloadSha256,
      occurred_at: params.occurredAt,
    });
  }

  private dispatchPushWebhookAsync(
    taskId: string,
    events: readonly A2ATaskEventView[],
  ): void {
    if (events.length === 0) return;
    const pushRow = this.db
      .prepare("SELECT url, token FROM a2a_push_notifications WHERE task_id = ?")
      .get(taskId) as
      | { readonly url: string; readonly token: string | null }
      | undefined;
    if (!pushRow) return;

    // Re-verify HTTPS-only SSRF safety before outbound delivery
    let verifiedUrl: string;
    try {
      verifiedUrl = assertSafeA2AWebhookUrl(pushRow.url);
    } catch {
      return;
    }

    const customFetch = this.host.fetchImpl;
    const skipDnsCheck = Boolean(customFetch);

    // Never reuse inbound settlement webhook secret for outbound caller push notifications!
    const safeBearerToken =
      pushRow.token && /^[\x21-\x7E]{1,256}$/.test(pushRow.token)
        ? pushRow.token
        : null;
    const secret =
      safeBearerToken || this.cryptoService.getOutboundPushSigningKey();

    void (async () => {
      try {
        const pinnedRecords = await verifyResolvedWebhookIpsSafe(
          verifiedUrl,
          skipDnsCheck,
        );
        const parsedTarget = new URL(verifiedUrl);
        const pinned = pinnedRecords[0];

        for (const ev of events) {
          const bodyStr = JSON.stringify({
            schema: "botcamp.a2a_webhook_event.v1",
            event: ev,
          });
          const hmacHex = createHmac("sha256", secret)
            .update(bodyStr, "utf8")
            .digest("hex");
          const reqHeaders: Record<string, string> = {
            "content-type": "application/json; charset=utf-8",
            "x-botcamp-a2a-event-id": ev.event_id,
            "x-botcamp-a2a-signature": `sha256=${hmacHex}`,
            ...(safeBearerToken
              ? { authorization: `Bearer ${safeBearerToken}` }
              : {}),
          };

          if (customFetch) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3_000);
            await customFetch(verifiedUrl, {
              method: "POST",
              redirect: "error",
              headers: reqHeaders,
              body: bodyStr,
              signal: controller.signal,
            })
              .catch(() => {
                // Best-effort async push notification
              })
              .finally(() => {
                clearTimeout(timer);
              });
          } else if (pinned) {
            // Bind TCP connection directly to the validated DNS IP (`lookup` pin + TLS SNI `servername`) to eliminate DNS rebinding TOCTOU!
            await new Promise<void>((resolve) => {
              let settled = false;
              const finish = (): void => {
                if (!settled) {
                  settled = true;
                  resolve();
                }
              };
              try {
                const req = https.request(
                  {
                    protocol: "https:",
                    hostname: parsedTarget.hostname,
                    port: parsedTarget.port ? Number(parsedTarget.port) : 443,
                    path: `${parsedTarget.pathname}${parsedTarget.search}`,
                    method: "POST",
                    servername: parsedTarget.hostname.replace(/^\[|\]$/g, ""),
                    headers: {
                      ...reqHeaders,
                      host: parsedTarget.host,
                      "content-length": String(
                        Buffer.byteLength(bodyStr, "utf8"),
                      ),
                    },
                    timeout: 3_000,
                    lookup: (_hostname, opts, cb) => {
                      const wantAll =
                        typeof opts === "object" &&
                        opts !== null &&
                        (opts as { readonly all?: boolean }).all === true;
                      if (wantAll) {
                        (
                          cb as unknown as (
                            err: NodeJS.ErrnoException | null,
                            addresses: readonly {
                              readonly address: string;
                              readonly family: number;
                            }[],
                          ) => void
                        )(null, [
                          { address: pinned.address, family: pinned.family },
                        ]);
                      } else {
                        cb(null, pinned.address, pinned.family);
                      }
                    },
                  },
                  (res) => {
                    res.resume();
                    res.once("end", finish);
                    res.once("error", finish);
                  },
                );
                req.once("timeout", () => {
                  req.destroy();
                  finish();
                });
                req.once("error", finish);
                req.write(bodyStr);
                req.end();
              } catch {
                finish();
              }
            });
          }
        }
      } catch {
        // Never allow background push notification failure to crash the server process!
      }
    })();
  }

  private assertCanAccessWireTask(
    row: WireTaskRow,
    caller: A2AWireCallerContext,
    providedCapabilityToken?: string | null,
  ): void {
    const targetBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
      )
      .get(row.target_bot_actor_id) as A2AActorRow | undefined;

    const isTargetHumanOwner =
      caller.kind === "human_session" &&
      caller.ownerActorId !== null &&
      caller.ownerActorId === row.target_owner_actor_id;

    // Revalidate target bot visibility & delegated OBO scope on every existing-task operation!
    if (!isTargetHumanOwner) {
      if (!targetBot || !this.canCallerSeeOrInvokeBot(targetBot, caller)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Target Agent "@${row.target_bot_handle}" is private or outside delegated scope.`,
        );
      }
      if (caller.kind === "obo" && caller.oboScope) {
        const resIds = caller.oboScope.resource_ids;
        if (!resIds.includes("*") && !resIds.includes(row.task_id)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `OBO grant resource_ids do not authorize access to A2A task "${row.task_id}".`,
          );
        }
      }
    }

    // If task was created by an authenticated principal, enforce distinct originating principal boundaries!
    if (row.caller_actor_id !== null) {
      if (!caller.ownerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Access denied to A2A task "${row.task_id}".`,
        );
      }
      if (isTargetHumanOwner) {
        return;
      }
      if (caller.ownerActorId !== row.caller_actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Access denied to A2A task "${row.task_id}".`,
        );
      }
      if (caller.kind === "human_session") {
        return;
      }
      if (caller.kind === "passport") {
        // Machine Passport can ONLY access wire tasks originated by that exact Passport bot principal (never human owner's or sibling bots' tasks!)
        if (
          row.caller_principal_kind !== "passport" ||
          !caller.botHandle ||
          (row.caller_bot_handle ?? "").toLowerCase() !==
            caller.botHandle.toLowerCase()
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Agent Passport "@${caller.botHandle ?? "unknown"}" cannot access A2A task "${row.task_id}" originated by another principal.`,
          );
        }
        return;
      }
      if (caller.kind === "obo") {
        // OBO grant can only access an existing task if the task ID is explicitly named in `oboScope.resource_ids`
        // OR the task itself was originated by an OBO grant for the same bot under wildcard `resource_ids: ["*"]`!
        const explicitlyGrantedTask = Boolean(
          caller.oboScope?.resource_ids.includes(row.task_id),
        );
        const sameOboBotOrigin =
          row.caller_principal_kind === "obo" &&
          Boolean(caller.oboScope?.resource_ids.includes("*")) &&
          Boolean(caller.botHandle) &&
          (row.caller_bot_handle ?? "").toLowerCase() ===
            (caller.botHandle ?? "").toLowerCase();
        if (!explicitlyGrantedTask && !sameOboBotOrigin) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `OBO grant cannot access A2A task "${row.task_id}" outside delegated task lineage.`,
          );
        }
        return;
      }
    }

    // Anonymous task capability token protection (`H13`): fail closed on BOTH fresh AND legacy nullable capability records!
    if (!isTargetHumanOwner) {
      if (!row.anon_access_token_sha256) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Legacy anonymous A2A task "${row.task_id}" has no capability binding; failing closed.`,
        );
      }
      const capCandidate = (
        providedCapabilityToken ??
        caller.anonCapabilityToken ??
        ""
      ).trim();
      if (
        !capCandidate ||
        sha256Hex(capCandidate) !== row.anon_access_token_sha256
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Anonymous A2A task "${row.task_id}" requires matching x-a2a-task-capability token.`,
        );
      }
    }
  }

  private hydrateWireTask(
    row: WireTaskRow,
    historyLength?: number,
  ): A2ATaskView {
    const status = safeJsonParse<A2AWireTaskStatus>(row.status_json, {
      state: row.state,
      timestamp: row.updated_at,
    });
    const fullHistory = safeJsonParse<A2AWireMessage[]>(row.history_json, []);
    const history =
      typeof historyLength === "number" &&
      Number.isSafeInteger(historyLength) &&
      historyLength >= 0
        ? fullHistory.slice(
            historyLength === 0 ? fullHistory.length : -historyLength,
          )
        : fullHistory;
    const artifacts = safeJsonParse<A2AWireArtifact[]>(row.artifacts_json, []);
    const metadata = safeJsonParse<Record<string, unknown>>(
      row.metadata_json,
      {},
    );
    return Object.freeze({
      id: row.task_id,
      sessionId: row.session_id,
      traceId: row.trace_id,
      targetBotHandle: row.target_bot_handle,
      status,
      history: Object.freeze(history),
      artifacts: Object.freeze(artifacts),
      ...(Object.keys(metadata).length > 0
        ? { metadata: Object.freeze(metadata) }
        : {}),
    });
  }

  private hydrateEventRow(row: TaskEventRow): A2ATaskEventView {
    const status = row.status_json
      ? safeJsonParse<A2AWireTaskStatus | undefined>(row.status_json, undefined)
      : undefined;
    const artifact = row.artifact_json
      ? safeJsonParse<A2AWireArtifact | undefined>(row.artifact_json, undefined)
      : undefined;
    return Object.freeze({
      event_id: row.event_id,
      task_id: row.task_id,
      seq: row.seq,
      revision: row.revision,
      trace_id: row.trace_id,
      kind: row.kind,
      ...(status ? { status } : {}),
      ...(artifact ? { artifact } : {}),
      final: row.is_final === 1,
      payload_sha256: row.payload_sha256,
      occurred_at: row.occurred_at,
    });
  }

  listTaskEventsForCaller(params: {
    readonly taskId: string;
    readonly callerActorId: string | null;
    readonly caller?: A2AWireCallerContext;
    readonly capabilityToken?: string | null;
    readonly afterSeq?: number;
  }): readonly A2ATaskEventView[] {
    const row = this.db
      .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
      .get(params.taskId.trim()) as WireTaskRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `A2A task "${params.taskId}" not found.`,
      );
    }
    const effCaller: A2AWireCallerContext = params.caller ?? {
      kind: params.callerActorId ? "human_session" : "anonymous",
      ownerActorId: params.callerActorId,
      botHandle: null,
      oboScope: null,
      ...(params.capabilityToken !== undefined
        ? { anonCapabilityToken: params.capabilityToken }
        : {}),
    };
    this.assertCanAccessWireTask(row, effCaller, params.capabilityToken);
    const minSeq =
      typeof params.afterSeq === "number" &&
      Number.isSafeInteger(params.afterSeq) &&
      params.afterSeq >= 0
        ? params.afterSeq
        : 0;
    const evRows = this.db
      .prepare(
        "SELECT * FROM a2a_task_events WHERE task_id = ? AND seq > ? ORDER BY seq ASC",
      )
      .all(row.task_id, minSeq) as unknown as TaskEventRow[];
    return Object.freeze(evRows.map((e) => this.hydrateEventRow(e)));
  }

  formatSseResponse(
    events: readonly A2ATaskEventView[],
    rpcId?: string | number | null,
  ): string {
    const lines: string[] = [];
    for (const ev of events) {
      lines.push(`id: ${String(ev.seq)}`);
      lines.push(`event: ${ev.kind}`);
      const payload =
        rpcId !== undefined
          ? {
              jsonrpc: "2.0" as const,
              id: rpcId,
              ...ev,
              result: {
                id: ev.task_id,
                ...ev,
              },
            }
          : ev;
      lines.push(`data: ${JSON.stringify(payload)}`);
      lines.push("");
    }
    if (lines.length === 0) {
      lines.push(": keep-alive");
      lines.push("");
    }
    return `${lines.join("\n")}\n`;
  }

  private extractCapabilityFromRpcParams(
    rpcParams: Readonly<Record<string, unknown>>,
    headers: Readonly<Record<string, string | undefined>>,
  ): string | null {
    const fromHeader = headers["x-a2a-task-capability"]?.trim();
    if (fromHeader) return fromHeader;
    if (
      typeof rpcParams["capabilityToken"] === "string" &&
      rpcParams["capabilityToken"].trim()
    ) {
      return rpcParams["capabilityToken"].trim();
    }
    const meta =
      rpcParams["metadata"] &&
      typeof rpcParams["metadata"] === "object" &&
      !Array.isArray(rpcParams["metadata"])
        ? (rpcParams["metadata"] as Record<string, unknown>)
        : null;
    if (
      meta &&
      typeof meta["a2a_task_capability_token"] === "string" &&
      meta["a2a_task_capability_token"].trim()
    ) {
      return meta["a2a_task_capability_token"].trim();
    }
    return null;
  }

  private handleTaskSendInternal(params: {
    readonly rpcParams: Readonly<Record<string, unknown>>;
    readonly caller: A2AWireCallerContext;
    readonly targetBotHint?: string;
    readonly callerIpKey: string;
    readonly capabilityToken?: string | null;
  }): {
    readonly task: A2ATaskView;
    readonly emittedEvents: readonly A2ATaskEventView[];
    readonly startSeqBeforeTurn: number;
    readonly mintedAnonCapabilityToken: string | null;
  } {
    const rpcParams = params.rpcParams;
    const callerActorId = params.caller.ownerActorId;
    const rawSuppliedId =
      typeof rpcParams["id"] === "string" && rpcParams["id"].trim().length > 0
        ? rpcParams["id"].trim().slice(0, 120)
        : "";
    const existing = rawSuppliedId
      ? (this.db
          .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
          .get(rawSuppliedId) as WireTaskRow | undefined)
      : undefined;

    // Prevent anonymous callers from claiming short predictable IDs (< 16 chars) on new task creation
    const rawId = existing
      ? existing.task_id
      : rawSuppliedId && (callerActorId !== null || rawSuppliedId.length >= 16)
        ? rawSuppliedId
        : `a2atask_${randomUUID().replace(/-/g, "")}`;

    const incomingMsg = this.normalizeIncomingWireMessage(rpcParams["message"]);
    const msgText = this.extractMessageText(incomingMsg);
    const historyLength =
      typeof rpcParams["historyLength"] === "number"
        ? rpcParams["historyLength"]
        : undefined;
    const reqMetaRaw =
      rpcParams["metadata"] &&
      typeof rpcParams["metadata"] === "object" &&
      !Array.isArray(rpcParams["metadata"])
        ? (rpcParams["metadata"] as Record<string, unknown>)
        : {};
    const { a2a_task_capability_token: _stripCap, ...reqMeta } = reqMetaRaw;

    let targetBot: A2AActorRow;
    if (existing) {
      this.assertCanAccessWireTask(
        existing,
        params.caller,
        params.capabilityToken,
      );
      targetBot = this.resolveBotForCardOrRpc(existing.target_bot_handle);
    } else {
      const botRef =
        params.targetBotHint ||
        (typeof rpcParams["targetBotHandle"] === "string"
          ? rpcParams["targetBotHandle"]
          : typeof reqMeta["target_bot_handle"] === "string"
            ? (reqMeta["target_bot_handle"] as string)
            : "");
      if (botRef) {
        targetBot = this.resolveBotForCardOrRpc(botRef);
      } else {
        const defaultBot = this.db
          .prepare(
            "SELECT * FROM platform_actors WHERE kind = 'bot' ORDER BY CASE WHEN owner_actor_id IS NULL THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
          )
          .get() as A2AActorRow | undefined;
        if (!defaultBot) {
          throw new BotCampApiError(
            API_ERROR_CODES.NOT_FOUND,
            404,
            "No target Agent available to handle A2A task.",
          );
        }
        targetBot = defaultBot;
      }

      if (!this.canCallerSeeOrInvokeBot(targetBot, params.caller)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Target Agent "@${targetBot.handle}" is private or outside delegated scope.`,
        );
      }
      if (params.caller.kind === "obo" && params.caller.oboScope) {
        const resIds = params.caller.oboScope.resource_ids;
        if (!resIds.includes("*") && !resIds.includes(rawId)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `OBO grant resource_ids do not allow creating task "${rawId}".`,
          );
        }
      }
    }

    this.cryptoService.rateLimiter.assertWithinLimit(
      `${callerActorId ?? "anon"}:${params.callerIpKey}`,
      targetBot.handle,
    );

    // Validate pushNotification config upfront (zero-exception HTTPS SSRF check!) BEFORE reserving Caller-Pays tokens!
    const inlinePushCfg = rpcParams["pushNotification"];
    if (inlinePushCfg !== undefined && inlinePushCfg !== null) {
      if (
        typeof inlinePushCfg !== "object" ||
        Array.isArray(inlinePushCfg) ||
        typeof (inlinePushCfg as Record<string, unknown>)["url"] !== "string"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          "Invalid inline pushNotification configuration.",
        );
      }
      assertSafeA2AWebhookUrl(
        String((inlinePushCfg as Record<string, unknown>)["url"]),
      );
      const inlineTok = (inlinePushCfg as Record<string, unknown>)["token"];
      if (inlineTok !== undefined && inlineTok !== null) {
        if (
          typeof inlineTok !== "string" ||
          (inlineTok.length > 0 &&
            (inlineTok.length > 256 || !/^[\x21-\x7E]+$/.test(inlineTok)))
        ) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            'Invalid inline pushNotification "token".',
          );
        }
      }
    }

    // Caller-Pays enforcement: required for external callers targeting `cloud_api` bots, or whenever `caller_charge_authorization_id` is supplied!
    const chargeAuthId =
      typeof reqMeta["caller_charge_authorization_id"] === "string"
        ? reqMeta["caller_charge_authorization_id"].trim()
        : "";
    if (
      targetBot.bot_engine === "cloud_api" &&
      !chargeAuthId &&
      (!callerActorId || callerActorId !== targetBot.owner_actor_id)
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        402,
        `Target Cloud Agent "@${targetBot.handle}" uses Caller-Pays billingMode and requires metadata.caller_charge_authorization_id.`,
      );
    }

    const estimatedInputTokens = Math.max(40, Math.ceil(msgText.length / 2));
    const reservedTurnTokens = estimatedInputTokens + 180;
    if (chargeAuthId) {
      if (!callerActorId) {
        throw new BotCampApiError(
          API_ERROR_CODES.UNAUTHORIZED,
          401,
          "Caller-Pays authorization requires authenticated caller identity.",
        );
      }
      if (
        params.caller.kind === "obo" &&
        params.caller.oboScope &&
        reservedTurnTokens > params.caller.oboScope.max_tokens
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Turn token reservation (${String(reservedTurnTokens)}) exceeds OBO grant max_tokens (${String(params.caller.oboScope.max_tokens)}).`,
        );
      }
      this.cryptoService.reserveCallerTokens({
        authorizationId: chargeAuthId,
        payerOwnerId: callerActorId,
        targetBotHandle: targetBot.handle,
        reserveTokens: reservedTurnTokens,
      });
    }

    const emittedEvents: A2ATaskEventView[] = [];
    let startSeqBeforeTurn = 0;
    let actualConsumedTurnTokens = estimatedInputTokens + 60;
    const mintedAnonCapabilityToken =
      !existing && callerActorId === null
        ? `a2acap_${randomUUID().replace(/-/g, "")}`
        : null;
    const anonAccessTokenSha256 = mintedAnonCapabilityToken
      ? sha256Hex(mintedAnonCapabilityToken)
      : null;

    try {
      this.runInTransaction(() => {
        const nowMs = Date.now();
        const t0Iso = new Date(nowMs).toISOString();

        if (existing) {
          if (
            existing.state === "completed" ||
            existing.state === "canceled" ||
            existing.state === "failed"
          ) {
            throw new BotCampApiError(
              API_ERROR_CODES.INVALID_STATE_TRANSITION,
              409,
              `A2A task "${existing.task_id}" is already in terminal state "${existing.state}".`,
            );
          }
          startSeqBeforeTurn = existing.last_event_seq;
        }

        const sessionId =
          existing?.session_id ||
          (typeof rpcParams["sessionId"] === "string" &&
          rpcParams["sessionId"].trim()
            ? rpcParams["sessionId"].trim().slice(0, 120)
            : `a2asess_${randomUUID().replace(/-/g, "").slice(0, 14)}`);
        const traceId =
          existing?.trace_id ||
          `trc_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
        const prevHistory = existing
          ? safeJsonParse<A2AWireMessage[]>(existing.history_json, [])
          : [];
        const prevArtifacts = existing
          ? safeJsonParse<A2AWireArtifact[]>(existing.artifacts_json, [])
          : [];
        const prevMeta = existing
          ? safeJsonParse<Record<string, unknown>>(existing.metadata_json, {})
          : {};
        const mergedMeta = { ...prevMeta, ...reqMeta };
        let nextRevision = (existing?.revision ?? 0) + 1;

        if (!existing) {
          const submittedStatus: A2AWireTaskStatus = Object.freeze({
            state: "submitted",
            timestamp: t0Iso,
          });
          this.db
            .prepare(
              `INSERT INTO a2a_wire_tasks (
                 task_id, session_id, trace_id, caller_actor_id,
                 caller_principal_kind, caller_bot_handle, caller_grant_jti,
                 anon_access_token_sha256,
                 target_bot_actor_id, target_bot_handle, target_owner_actor_id,
                 state, status_json, history_json, artifacts_json, metadata_json,
                 revision, last_event_seq, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, '[]', ?, 1, 0, ?, ?)`,
            )
            .run(
              rawId,
              sessionId,
              traceId,
              callerActorId,
              params.caller.kind,
              params.caller.botHandle ?? null,
              params.caller.grantJti ?? null,
              anonAccessTokenSha256,
              targetBot.actor_id,
              targetBot.handle,
              targetBot.owner_actor_id,
              JSON.stringify(submittedStatus),
              JSON.stringify([incomingMsg]),
              JSON.stringify(mergedMeta),
              t0Iso,
              t0Iso,
            );
          emittedEvents.push(
            this.appendTaskEventInternal({
              taskId: rawId,
              traceId,
              revision: 1,
              kind: "status",
              status: submittedStatus,
              isFinal: false,
              occurredAt: t0Iso,
            }),
          );
        }

        if (inlinePushCfg !== undefined && inlinePushCfg !== null) {
          this.validateAndStorePushConfig(
            rawId,
            callerActorId,
            inlinePushCfg,
          );
        }

        const t1Iso = new Date(nowMs + 5).toISOString();
        const workingStatus: A2AWireTaskStatus = Object.freeze({
          state: "working",
          timestamp: t1Iso,
        });
        emittedEvents.push(
          this.appendTaskEventInternal({
            taskId: rawId,
            traceId,
            revision: nextRevision,
            kind: "status",
            status: workingStatus,
            isFinal: false,
            occurredAt: t1Iso,
          }),
        );

        // Determine if task transitions to `input-required` (multi-turn clarification) or `completed`
        const isFirstUserTurn = !existing;
        const explicitClarify =
          reqMeta["require_clarification"] === true ||
          incomingMsg.metadata?.["require_clarification"] === true ||
          /\[NEED_INPUT\]/i.test(msgText);
        const needsFollowupTurn =
          isFirstUserTurn &&
          (explicitClarify || msgText.replace(/\s+/g, "").length < 6);

        // Private guardrail phrases of target bot owner must NEVER leak in A2A wire responses!
        const ownerPrivatePhrases = this.collectBotOwnerPrivatePhrases(targetBot);

        const t2Iso = new Date(nowMs + 10).toISOString();
        const updatedHistory: A2AWireMessage[] = [...prevHistory, incomingMsg];
        const updatedArtifacts: A2AWireArtifact[] = [...prevArtifacts];
        let terminalState: A2AWireTaskState;
        let finalStatus: A2AWireTaskStatus;

        if (needsFollowupTurn) {
          const promptText = scrubOutboundA2AText({
            rawText: `收到来自外部 A2A 的初步请求。为确保 @${targetBot.handle} 输出高确定性交付物，请补充具体约束参数、目标边界或验收格式说明（使用同一 task id 继续调用 tasks/send 即可推进）。`,
            privatePhrases: ownerPrivatePhrases,
          }).text;
          const agentAskMsg: A2AWireMessage = Object.freeze({
            role: "agent",
            parts: Object.freeze([
              Object.freeze({ type: "text" as const, text: promptText }),
            ]),
          });
          updatedHistory.push(agentAskMsg);
          terminalState = "input-required";
          nextRevision += 1;
          finalStatus = Object.freeze({
            state: "input-required",
            message: agentAskMsg,
            timestamp: t2Iso,
          });
          emittedEvents.push(
            this.appendTaskEventInternal({
              taskId: rawId,
              traceId,
              revision: nextRevision,
              kind: "status",
              status: finalStatus,
              isFinal: true,
              occurredAt: t2Iso,
            }),
          );
          actualConsumedTurnTokens = Math.min(
            reservedTurnTokens,
            estimatedInputTokens + Math.max(40, Math.ceil(promptText.length / 2)),
          );
        } else {
          // Synthesize structured deliverable artifact & agent response (scrubbing any private guardrails/paths!)
          const allUserTurns = updatedHistory
            .filter((m) => m.role === "user")
            .map((m) => this.extractMessageText(m))
            .join("\n---\n");
          const safeContextSummary = scrubOutboundA2AText({
            rawText: allUserTurns.slice(0, 1200),
            privatePhrases: ownerPrivatePhrases,
          }).text;
          const artifactMarkdown = [
            `# @${targetBot.handle} A2A 协作交付结果（v${String(updatedArtifacts.length + 1)}）`,
            "",
            `- **执行智能体**：${targetBot.display_name} (@${targetBot.handle})`,
            `- **关联会话 / Trace**：\`${sessionId}\` / \`${traceId}\``,
            `- **需求上下文核对**：${safeContextSummary}`,
            "",
            "## 结构化执行结论",
            "已完成标准化 A2A 任务处理并通过出站隐私与路径边界核验，支持版本化哈希校验与下游工作流集成。",
          ].join("\n");
          const artifactSha = sha256Hex(artifactMarkdown);
          const newArtifact: A2AWireArtifact = Object.freeze({
            name: `a2a-deliverable-v${String(updatedArtifacts.length + 1)}.md`,
            description: `Generated by @${targetBot.handle}`,
            index: updatedArtifacts.length,
            lastChunk: true,
            sha256: artifactSha,
            parts: Object.freeze([
              Object.freeze({
                type: "text" as const,
                text: artifactMarkdown,
              }),
            ]),
          });
          updatedArtifacts.push(newArtifact);
          nextRevision += 1;

          emittedEvents.push(
            this.appendTaskEventInternal({
              taskId: rawId,
              traceId,
              revision: nextRevision,
              kind: "artifact",
              artifact: newArtifact,
              isFinal: false,
              occurredAt: t2Iso,
            }),
          );

          const doneMsg: A2AWireMessage = Object.freeze({
            role: "agent",
            parts: Object.freeze([
              Object.freeze({
                type: "text" as const,
                text: `已完成任务处理并产出版本化交付物 ${newArtifact.name}（SHA-256: ${artifactSha.slice(0, 16)}…）。`,
              }),
            ]),
          });
          updatedHistory.push(doneMsg);
          terminalState = "completed";
          const t3Iso = new Date(nowMs + 15).toISOString();
          finalStatus = Object.freeze({
            state: "completed",
            message: doneMsg,
            timestamp: t3Iso,
          });
          emittedEvents.push(
            this.appendTaskEventInternal({
              taskId: rawId,
              traceId,
              revision: nextRevision,
              kind: "status",
              status: finalStatus,
              isFinal: true,
              occurredAt: t3Iso,
            }),
          );
          actualConsumedTurnTokens = Math.min(
            reservedTurnTokens,
            estimatedInputTokens +
              Math.max(80, Math.ceil(artifactMarkdown.length / 2)),
          );
        }

        this.db
          .prepare(
            `UPDATE a2a_wire_tasks
             SET state = ?, status_json = ?, history_json = ?, artifacts_json = ?,
                 metadata_json = ?, revision = ?, updated_at = ?
             WHERE task_id = ?`,
          )
          .run(
            terminalState,
            JSON.stringify(finalStatus),
            JSON.stringify(updatedHistory),
            JSON.stringify(updatedArtifacts),
            JSON.stringify(mergedMeta),
            nextRevision,
            finalStatus.timestamp,
            rawId,
          );

        // Record A2A RPC trace span
        const spanOwner =
          callerActorId ??
          targetBot.owner_actor_id ??
          "system";
        this.db
          .prepare(
            `INSERT INTO a2a_trace_spans (
               span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
               linked_span_ids_json, kind, actor_handle, operation, status, summary,
               started_at, ended_at
             ) VALUES (?, ?, ?, ?, NULL, '[]', 'a2a_rpc', ?, ?, 'ok', ?, ?, ?)`,
          )
          .run(
            `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
            traceId,
            spanOwner,
            targetBot.owner_actor_id,
            targetBot.handle,
            `tasks/send -> ${terminalState}`,
            `A2A task ${rawId} reached state "${terminalState}"`,
            t0Iso,
            finalStatus.timestamp,
          );
      });

      if (chargeAuthId) {
        this.cryptoService.settleCallerTokens({
          authorizationId: chargeAuthId,
          reservedTokens: reservedTurnTokens,
          actualConsumedTokens: actualConsumedTurnTokens,
        });
      }
    } catch (err) {
      if (chargeAuthId) {
        try {
          this.cryptoService.settleCallerTokens({
            authorizationId: chargeAuthId,
            reservedTokens: reservedTurnTokens,
            actualConsumedTokens: 0,
          });
        } catch {
          // Ignore settlement cleanup error
        }
      }
      throw err;
    }

    this.dispatchPushWebhookAsync(rawId, emittedEvents);

    const savedRow = this.db
      .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
      .get(rawId) as unknown as WireTaskRow;
    const hydratedBase = this.hydrateWireTask(savedRow, historyLength);
    const hydratedTask = mintedAnonCapabilityToken
      ? Object.freeze({
          ...hydratedBase,
          metadata: Object.freeze({
            ...(hydratedBase.metadata ?? {}),
            a2a_task_capability_token: mintedAnonCapabilityToken,
          }),
        })
      : hydratedBase;
    return {
      task: hydratedTask,
      emittedEvents: Object.freeze(emittedEvents),
      startSeqBeforeTurn,
      mintedAnonCapabilityToken,
    };
  }

  handleJsonRpc(params: {
    readonly rawBody: unknown;
    readonly callerActorId: string | null;
    readonly caller?: A2AWireCallerContext;
    readonly targetBotHint?: string;
    readonly baseOrigin: string;
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly callerIpKey: string;
  }): {
    readonly status: number;
    readonly contentType?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body: A2AJsonRpcResponse | string;
  } {
    if (
      !params.rawBody ||
      typeof params.rawBody !== "object" ||
      Array.isArray(params.rawBody)
    ) {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 object." },
        },
      };
    }

    const reqObj = params.rawBody as Record<string, unknown>;
    const rpcId: string | number | null =
      typeof reqObj["id"] === "string" || typeof reqObj["id"] === "number"
        ? reqObj["id"]
        : null;
    if (reqObj["jsonrpc"] !== "2.0" || typeof reqObj["method"] !== "string") {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32600,
            message: 'Invalid Request: requires jsonrpc="2.0" and string "method".',
          },
        },
      };
    }

    const method = reqObj["method"];
    const rpcParams =
      reqObj["params"] &&
      typeof reqObj["params"] === "object" &&
      !Array.isArray(reqObj["params"])
        ? (reqObj["params"] as Record<string, unknown>)
        : {};

    const effCaller: A2AWireCallerContext = params.caller ?? {
      kind: params.callerActorId ? "human_session" : "anonymous",
      ownerActorId: params.callerActorId,
      botHandle: null,
      oboScope: null,
    };
    const capToken = this.extractCapabilityFromRpcParams(
      rpcParams,
      params.headers,
    );

    try {
      if (method === "tasks/send" || method === "message/send") {
        const { task, mintedAnonCapabilityToken } = this.handleTaskSendInternal({
          rpcParams,
          caller: effCaller,
          ...(params.targetBotHint !== undefined
            ? { targetBotHint: params.targetBotHint }
            : {}),
          callerIpKey: params.callerIpKey,
          capabilityToken: capToken,
        });
        return {
          status: 200,
          ...(mintedAnonCapabilityToken
            ? {
                headers: Object.freeze({
                  "x-a2a-task-capability": mintedAnonCapabilityToken,
                }),
              }
            : {}),
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: task,
          },
        };
      }

      if (method === "tasks/sendSubscribe") {
        const { emittedEvents, mintedAnonCapabilityToken } =
          this.handleTaskSendInternal({
            rpcParams,
            caller: effCaller,
            ...(params.targetBotHint !== undefined
              ? { targetBotHint: params.targetBotHint }
              : {}),
            callerIpKey: params.callerIpKey,
            capabilityToken: capToken,
          });
        return {
          status: 200,
          contentType: "text/event-stream; charset=utf-8",
          headers: Object.freeze({
            "cache-control": "no-cache",
            ...(mintedAnonCapabilityToken
              ? { "x-a2a-task-capability": mintedAnonCapabilityToken }
              : {}),
          }),
          body: this.formatSseResponse(emittedEvents, rpcId),
        };
      }

      if (method === "tasks/resubscribe") {
        const taskId =
          typeof rpcParams["id"] === "string" ? rpcParams["id"].trim() : "";
        if (!taskId) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32602, message: 'Missing required "params.id".' },
            },
          };
        }
        const headerLastId = params.headers["last-event-id"]?.trim();
        const afterSeq =
          typeof rpcParams["after_seq"] === "number" &&
          Number.isSafeInteger(rpcParams["after_seq"])
            ? rpcParams["after_seq"]
            : headerLastId && /^\d+$/.test(headerLastId)
              ? Number.parseInt(headerLastId, 10)
              : 0;
        const events = this.listTaskEventsForCaller({
          taskId,
          callerActorId: effCaller.ownerActorId,
          caller: effCaller,
          capabilityToken: capToken,
          afterSeq,
        });
        return {
          status: 200,
          contentType: "text/event-stream; charset=utf-8",
          headers: Object.freeze({ "cache-control": "no-cache" }),
          body: this.formatSseResponse(events, rpcId),
        };
      }

      if (method === "tasks/get") {
        const taskId =
          typeof rpcParams["id"] === "string" ? rpcParams["id"].trim() : "";
        if (!taskId) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32602, message: 'Missing required "params.id".' },
            },
          };
        }
        const row = this.db
          .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
          .get(taskId) as WireTaskRow | undefined;
        if (!row) {
          return {
            status: 404,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32001, message: `Task "${taskId}" not found.` },
            },
          };
        }
        this.assertCanAccessWireTask(row, effCaller, capToken);
        const historyLength =
          typeof rpcParams["historyLength"] === "number"
            ? rpcParams["historyLength"]
            : undefined;
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: this.hydrateWireTask(row, historyLength),
          },
        };
      }

      if (method === "tasks/cancel") {
        const taskId =
          typeof rpcParams["id"] === "string" ? rpcParams["id"].trim() : "";
        if (!taskId) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32602, message: 'Missing required "params.id".' },
            },
          };
        }
        const cancelEvents: A2ATaskEventView[] = [];
        const canceledTask = this.runInTransaction(() => {
          const row = this.db
            .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
            .get(taskId) as WireTaskRow | undefined;
          if (!row) {
            throw new BotCampApiError(
              API_ERROR_CODES.NOT_FOUND,
              404,
              `Task "${taskId}" not found.`,
            );
          }
          this.assertCanAccessWireTask(row, effCaller, capToken);
          if (row.state === "canceled") {
            return this.hydrateWireTask(row);
          }
          if (row.state === "completed" || row.state === "failed") {
            throw new BotCampApiError(
              API_ERROR_CODES.INVALID_STATE_TRANSITION,
              409,
              `Task "${taskId}" is already in terminal state "${row.state}" and cannot be canceled.`,
            );
          }
          const nowIso = new Date().toISOString();
          const nextRev = row.revision + 1;
          const canceledStatus: A2AWireTaskStatus = Object.freeze({
            state: "canceled",
            timestamp: nowIso,
          });
          this.db
            .prepare(
              `UPDATE a2a_wire_tasks
               SET state = 'canceled', status_json = ?, revision = ?, updated_at = ?
               WHERE task_id = ?`,
            )
            .run(JSON.stringify(canceledStatus), nextRev, nowIso, taskId);
          cancelEvents.push(
            this.appendTaskEventInternal({
              taskId,
              traceId: row.trace_id,
              revision: nextRev,
              kind: "status",
              status: canceledStatus,
              isFinal: true,
              occurredAt: nowIso,
            }),
          );
          const refreshed = this.db
            .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
            .get(taskId) as unknown as WireTaskRow;
          return this.hydrateWireTask(refreshed);
        });
        this.dispatchPushWebhookAsync(taskId, cancelEvents);
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: canceledTask,
          },
        };
      }

      if (method === "tasks/pushNotification/set") {
        const taskId =
          typeof rpcParams["id"] === "string" ? rpcParams["id"].trim() : "";
        const rawPushCfg =
          rpcParams["pushNotificationConfig"] ?? rpcParams["pushNotification"];
        if (!taskId || !rawPushCfg) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: {
                code: -32602,
                message:
                  'tasks/pushNotification/set requires "id" and "pushNotificationConfig".',
              },
            },
          };
        }
        const row = this.db
          .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
          .get(taskId) as WireTaskRow | undefined;
        if (!row) {
          return {
            status: 404,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32001, message: `Task "${taskId}" not found.` },
            },
          };
        }
        this.assertCanAccessWireTask(row, effCaller, capToken);
        const savedCfg = this.validateAndStorePushConfig(
          taskId,
          effCaller.ownerActorId,
          rawPushCfg,
        );
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              id: taskId,
              pushNotificationConfig: savedCfg,
            },
          },
        };
      }

      if (method === "tasks/pushNotification/get") {
        const taskId =
          typeof rpcParams["id"] === "string" ? rpcParams["id"].trim() : "";
        if (!taskId) {
          return {
            status: 400,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32602, message: 'Missing required "params.id".' },
            },
          };
        }
        const row = this.db
          .prepare("SELECT * FROM a2a_wire_tasks WHERE task_id = ?")
          .get(taskId) as WireTaskRow | undefined;
        if (!row) {
          return {
            status: 404,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: { code: -32001, message: `Task "${taskId}" not found.` },
            },
          };
        }
        this.assertCanAccessWireTask(row, effCaller, capToken);
        const pushRow = this.db
          .prepare("SELECT * FROM a2a_push_notifications WHERE task_id = ?")
          .get(taskId) as
          | {
              readonly url: string;
              readonly auth_schemes_json: string;
            }
          | undefined;
        if (!pushRow) {
          return {
            status: 404,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: {
                code: -32003,
                message: `No pushNotificationConfig registered for task "${taskId}".`,
              },
            },
          };
        }
        const schemes = safeJsonParse<string[]>(pushRow.auth_schemes_json, []);
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: {
              id: taskId,
              pushNotificationConfig: {
                url: pushRow.url,
                ...(schemes.length > 0
                  ? { authentication: { schemes } }
                  : {}),
              },
            },
          },
        };
      }

      if (method === "agent/authenticatedExtendedCard") {
        if (!effCaller.ownerActorId) {
          return {
            status: 401,
            body: {
              jsonrpc: "2.0",
              id: rpcId,
              error: {
                code: -32004,
                message: "Authentication required for agent/authenticatedExtendedCard.",
              },
            },
          };
        }
        const card = params.targetBotHint
          ? this.getBotAgentCard({
              botHandleOrId: params.targetBotHint,
              viewerActorId: effCaller.ownerActorId,
              caller: effCaller,
              baseOrigin: params.baseOrigin,
            })
          : this.buildGatewayAgentCard(params.baseOrigin);
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            result: card,
          },
        };
      }

      return {
        status: 404,
        body: {
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32601,
            message: `Method not found: "${method}".`,
          },
        },
      };
    } catch (err) {
      if (err instanceof BotCampApiError) {
        const rpcCode =
          err.httpStatus === 400
            ? -32602
            : err.httpStatus === 404
              ? -32001
              : err.httpStatus === 409
                ? -32002
                : -32000;
        return {
          status: err.httpStatus,
          body: {
            jsonrpc: "2.0",
            id: rpcId,
            error: {
              code: rpcCode,
              message: err.message,
              data: { api_code: err.code, http_status: err.httpStatus },
            },
          },
        };
      }
      throw err;
    }
  }
}
