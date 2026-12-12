import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type A2AMoney,
  type A2ANegotiationSessionState,
  type A2ANegotiationSessionView,
  type A2ANegotiationStopReason,
  type A2ANegotiationStructuredOffer,
  type A2ANegotiationTurnKind,
  type A2ANegotiationTurnView,
  type A2AOwnerConclusionCardView,
  type DecideA2AConclusionCardInput,
  type StartA2ANegotiationInput,
} from "@botcamp/contracts";
import { extractStructuredLeadBudget, screenProposedTerms } from "../screening-engine.js";
import type { A2ACryptoAndPassportService } from "./a2a-crypto.js";
import {
  canonicalJson,
  safeJsonParse,
  scrubOutboundA2AText,
  sha256Hex,
  type A2AActorRow,
  type A2AStoreHost,
} from "./a2a-schema.js";

interface NegotiationSessionRow {
  readonly session_id: string;
  readonly trace_id: string;
  readonly source_kind: "post" | "profile" | "direct_a2a";
  readonly source_post_id: string | null;
  readonly topic_title: string;
  readonly delegate_bot_actor_id: string;
  readonly delegate_bot_handle: string;
  readonly delegate_bot_display_name: string;
  readonly delegate_owner_actor_id: string;
  readonly delegate_owner_handle: string;
  readonly delegate_owner_display_name: string;
  readonly delegate_grant_id: string;
  readonly gatekeeper_bot_actor_id: string;
  readonly gatekeeper_bot_handle: string;
  readonly gatekeeper_bot_display_name: string;
  readonly gatekeeper_owner_actor_id: string;
  readonly gatekeeper_owner_handle: string;
  readonly gatekeeper_owner_display_name: string;
  readonly gatekeeper_grant_id: string;
  readonly state: A2ANegotiationSessionState;
  readonly terminal_outcome:
    | "matched"
    | "mismatched"
    | "escalate_to_human"
    | null;
  readonly stop_reason: A2ANegotiationStopReason | null;
  readonly max_turns: 3 | 4 | 5;
  readonly turns_used: number;
  readonly token_limit: number;
  readonly tokens_used: number;
  readonly tokens_reserved: number;
  readonly idempotency_key: string | null;
  readonly deadline_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

interface NegotiationTurnRow {
  readonly turn_id: string;
  readonly session_id: string;
  readonly seq: number;
  readonly sender_side: "delegate" | "gatekeeper";
  readonly sender_bot_handle: string;
  readonly sender_bot_display_name: string;
  readonly kind: A2ANegotiationTurnKind;
  readonly public_message: string;
  readonly offer_json: string;
  readonly reply_to_seq: number | null;
  readonly idempotency_key: string;
  readonly payload_sha256: string;
  readonly semantic_fingerprint: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly reserve_firewall_scrubbed: number;
  readonly created_at: string;
}

interface ConclusionCardRow {
  readonly card_id: string;
  readonly session_id: string;
  readonly owner_actor_id: string;
  readonly side: "delegate" | "gatekeeper";
  readonly shared_terms_sha256: string;
  readonly terminal_outcome: "matched" | "mismatched" | "escalate_to_human";
  readonly summary_zh: string;
  readonly agreed_offer_json: string | null;
  readonly unresolved_items_json: string;
  readonly decision: "pending" | "accepted" | "rejected";
  readonly decision_note: string | null;
  readonly linked_deal_task_id: string | null;
  readonly decided_at: string | null;
  readonly created_at: string;
}

interface SellerPrivatePolicy {
  readonly reserveFloor: A2AMoney | null;
  readonly standardDeliveryDays: number;
  readonly publicExclusions: readonly string[];
  readonly publicQuestions: readonly string[];
  readonly privatePhrases: readonly string[];
  readonly hardRejectKeywords: readonly string[];
}

function formatPublicMoneyLabel(money: A2AMoney): string {
  const cur = money.currency.trim().toUpperCase();
  const major = money.amount_minor / 100;
  if (cur === "USD") {
    return `$${major.toLocaleString("en-US", { maximumFractionDigits: 2 })} USD`;
  }
  return `¥${major.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${cur}`;
}

function roundToCleanCommercialStep(amountMinor: number, currency: string): number {
  const cur = currency.trim().toUpperCase();
  // Round to clean 100 major units (10,000 minor) for >= 1000 major, else clean 10 major (1,000 minor)
  const step = cur === "USD" ? 10_000 : 100_000;
  if (amountMinor >= step * 5) {
    return Math.ceil(amountMinor / step) * step;
  }
  return Math.max(100, Math.ceil(amountMinor / 1_000) * 1_000);
}

function convertMinorToSellerCurrency(
  money: A2AMoney,
  targetCurrency: string,
): number {
  const src = money.currency.trim().toUpperCase();
  const dst = targetCurrency.trim().toUpperCase();
  if (src === dst) {
    return money.amount_minor;
  }
  if (src === "USD" && (dst === "CNY" || dst === "RMB")) {
    return Math.round(money.amount_minor * 7.2);
  }
  if ((src === "CNY" || src === "RMB") && dst === "USD") {
    return Math.round(money.amount_minor / 7.2);
  }
  return money.amount_minor;
}

export class A2ANegotiationService {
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

  private validateOptionalMoney(
    money: A2AMoney | null | undefined,
    fieldName: string,
  ): A2AMoney | null {
    if (money === null || money === undefined) {
      return null;
    }
    if (
      typeof money !== "object" ||
      typeof money.amount_minor !== "number" ||
      !Number.isSafeInteger(money.amount_minor) ||
      money.amount_minor < 0
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        `Invalid "${fieldName}.amount_minor": expected a non-negative safe integer.`,
      );
    }
    const currency =
      typeof money.currency === "string" && money.currency.trim().length > 0
        ? money.currency.trim().toUpperCase()
        : "CNY";
    return Object.freeze({
      amount_minor: money.amount_minor,
      currency,
    });
  }

  private resolveDelegateBotAndOwner(
    callerHumanActorId: string,
    delegateBotHandle?: string,
  ): {
    readonly owner: A2AActorRow;
    readonly bot: A2AActorRow;
  } {
    const owner = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
      .get(callerHumanActorId) as A2AActorRow | undefined;
    if (!owner || owner.kind !== "human") {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Only authenticated human owners can dispatch a delegate Agent for A2A negotiation.",
      );
    }

    if (delegateBotHandle && delegateBotHandle.trim().length > 0) {
      const clean = delegateBotHandle.trim().replace(/^@/, "");
      const explicitBot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
        )
        .get(clean, clean) as A2AActorRow | undefined;
      if (!explicitBot) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Delegate bot "${delegateBotHandle}" not found.`,
        );
      }
      if (
        explicitBot.owner_actor_id !== null &&
        explicitBot.owner_actor_id !== owner.actor_id
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `You cannot dispatch another user's private bot "@${explicitBot.handle}" as your delegate.`,
        );
      }
      return { owner, bot: explicitBot };
    }

    const ownedBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ? ORDER BY created_at ASC LIMIT 1",
      )
      .get(owner.actor_id) as A2AActorRow | undefined;
    if (ownedBot) {
      return { owner, bot: ownedBot };
    }

    const systemBot = this.db
      .prepare(
        "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id IS NULL ORDER BY created_at ASC LIMIT 1",
      )
      .get() as A2AActorRow | undefined;
    if (systemBot) {
      return { owner, bot: systemBot };
    }

    // Create an automatic lightweight personal delegate assistant for zero-setup users
    const autoBotId = `actor_bot_del_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const autoHandle = `${owner.handle.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "owner"}_delegate_${randomUUID().slice(0, 4)}`;
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO platform_actors (
           actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
           bio, role_title, owner_actor_id, bot_engine, system_prompt,
           default_permission_profile, online_state, created_at, updated_at
         ) VALUES (?, ?, ?, 'bot', 205, '🤖', '代表主人进行对外 A2A 商务接洽', 'A2A 商务代理助手', ?, 'builtin', '', 'read_only_probe', 'online', ?, ?)`,
      )
      .run(
        autoBotId,
        autoHandle,
        `${owner.display_name}的商务代理`,
        owner.actor_id,
        nowIso,
        nowIso,
      );
    const created = this.db
      .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
      .get(autoBotId) as unknown as A2AActorRow;
    return { owner, bot: created };
  }

  private isBotNegotiableByCaller(
    bot: A2AActorRow,
    callerActorId: string,
  ): boolean {
    if (bot.owner_actor_id === callerActorId) {
      return true;
    }
    const vis = (bot.a2a_card_visibility ?? "auto").trim().toLowerCase();
    if (vis === "private") {
      return false;
    }
    if (vis === "public") {
      return true;
    }
    if (!bot.owner_actor_id) {
      return false;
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
    const hasScreeningPost = this.db
      .prepare(
        "SELECT 1 FROM social_posts WHERE screening_enabled = 1 AND screening_bot_actor_id = ? LIMIT 1",
      )
      .get(bot.actor_id);
    return Boolean(hasScreeningPost);
  }

  private resolveGatekeeperTarget(
    callerActorId: string,
    input: StartA2ANegotiationInput,
  ): {
    readonly sourceKind: "post" | "profile" | "direct_a2a";
    readonly sourcePostId: string | null;
    readonly defaultTopicTitle: string;
    readonly owner: A2AActorRow;
    readonly bot: A2AActorRow;
    readonly postScreeningGoal: string;
    readonly postScreeningQuestions: string;
    readonly postRejectRules?: string;
  } {
    const findGatekeeperBotForOwner = (
      hostOwner: A2AActorRow,
      preferredBotId?: string | null,
    ): A2AActorRow => {
      if (preferredBotId) {
        const b = this.db
          .prepare(
            "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
          )
          .get(preferredBotId) as A2AActorRow | undefined;
        if (b) return b;
      }
      if (hostOwner.gatekeeper_bot_actor_id) {
        const b = this.db
          .prepare(
            "SELECT * FROM platform_actors WHERE actor_id = ? AND kind = 'bot'",
          )
          .get(hostOwner.gatekeeper_bot_actor_id) as A2AActorRow | undefined;
        if (b) return b;
      }
      const owned = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id = ? ORDER BY created_at ASC LIMIT 1",
        )
        .get(hostOwner.actor_id) as A2AActorRow | undefined;
      if (owned) return owned;
      const sys = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND owner_actor_id IS NULL ORDER BY created_at ASC LIMIT 1",
        )
        .get() as A2AActorRow | undefined;
      if (sys) return sys;

      const autoGkId = `actor_bot_gk_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const autoGkHandle = `${hostOwner.handle.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "host"}_gatekeeper_${randomUUID().slice(0, 4)}`;
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO platform_actors (
             actor_id, handle, display_name, kind, avatar_hue, avatar_emoji,
             bio, role_title, owner_actor_id, bot_engine, system_prompt,
             default_permission_profile, online_state, created_at, updated_at
           ) VALUES (?, ?, ?, 'bot', 165, '🛡️', '主理人对外商务守门与需求初筛助手', 'A2A 门神接待助手', ?, 'builtin', '', 'read_only_probe', 'online', ?, ?)`,
        )
        .run(
          autoGkId,
          autoGkHandle,
          `${hostOwner.display_name}的门神助手`,
          hostOwner.actor_id,
          nowIso,
          nowIso,
        );
      return this.db
        .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
        .get(autoGkId) as unknown as A2AActorRow;
    };

    if (input.source_post_id && input.source_post_id.trim().length > 0) {
      const post = this.db
        .prepare(
          `SELECT post_id, author_actor_id, title, screening_bot_actor_id, screening_goal, screening_questions, screening_reject_rules
           FROM social_posts WHERE post_id = ?`,
        )
        .get(input.source_post_id.trim()) as
        | {
            readonly post_id: string;
            readonly author_actor_id: string;
            readonly title: string;
            readonly screening_bot_actor_id?: string | null;
            readonly screening_goal?: string;
            readonly screening_questions?: string;
            readonly screening_reject_rules?: string;
          }
        | undefined;
      if (!post) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Source post "${input.source_post_id}" not found.`,
        );
      }
      let hostOwner = this.db
        .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
        .get(post.author_actor_id) as A2AActorRow | undefined;
      if (!hostOwner) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          "Post author not found.",
        );
      }
      if (hostOwner.kind === "bot" && hostOwner.owner_actor_id) {
        const parentHuman = this.db
          .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
          .get(hostOwner.owner_actor_id) as A2AActorRow | undefined;
        if (parentHuman) hostOwner = parentHuman;
      }
      const gkBot = findGatekeeperBotForOwner(
        hostOwner,
        post.screening_bot_actor_id,
      );
      return {
        sourceKind: "post",
        sourcePostId: post.post_id,
        defaultTopicTitle: post.title || `${hostOwner.display_name} 合作需求接洽`,
        owner: hostOwner,
        bot: gkBot,
        postScreeningGoal: post.screening_goal ?? "",
        postScreeningQuestions: post.screening_questions ?? "",
        postRejectRules: post.screening_reject_rules ?? "",
      };
    }

    if (input.target_host_handle && input.target_host_handle.trim().length > 0) {
      const cleanHost = input.target_host_handle.trim().replace(/^@/, "");
      const hostActor = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE lower(handle) = lower(?) OR actor_id = ?",
        )
        .get(cleanHost, cleanHost) as A2AActorRow | undefined;
      if (!hostActor) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Target host "${input.target_host_handle}" not found.`,
        );
      }
      if (hostActor.kind === "bot") {
        if (!hostActor.owner_actor_id) {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `System bot "@${hostActor.handle}" has no human commercial owner principal.`,
          );
        }
        if (!this.isBotNegotiableByCaller(hostActor, callerActorId)) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
            403,
            `Target Bot "@${hostActor.handle}" is private and not open for external A2A negotiation.`,
          );
        }
        const botOwner = this.db
          .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
          .get(hostActor.owner_actor_id) as A2AActorRow | undefined;
        if (!botOwner || botOwner.kind !== "human") {
          throw new BotCampApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            400,
            `Target bot "@${hostActor.handle}" has no valid human owner principal.`,
          );
        }
        return {
          sourceKind: "direct_a2a",
          sourcePostId: null,
          defaultTopicTitle: `与 @${hostActor.handle} 的 A2A 合作接洽`,
          owner: botOwner,
          bot: hostActor,
          postScreeningGoal: "",
          postScreeningQuestions: "",
        };
      }
      const gkBot = findGatekeeperBotForOwner(hostActor);
      return {
        sourceKind: "profile",
        sourcePostId: null,
        defaultTopicTitle: `与 ${hostActor.display_name} 的合作接洽`,
        owner: hostActor,
        bot: gkBot,
        postScreeningGoal: "",
        postScreeningQuestions: "",
      };
    }

    if (input.target_bot_handle && input.target_bot_handle.trim().length > 0) {
      const cleanBot = input.target_bot_handle.trim().replace(/^@/, "");
      const bot = this.db
        .prepare(
          "SELECT * FROM platform_actors WHERE kind = 'bot' AND (lower(handle) = lower(?) OR actor_id = ?)",
        )
        .get(cleanBot, cleanBot) as A2AActorRow | undefined;
      if (!bot) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Target bot "${input.target_bot_handle}" not found.`,
        );
      }
      if (!bot.owner_actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Target bot "@${bot.handle}" is a system helper without a human commercial owner principal.`,
        );
      }
      if (!this.isBotNegotiableByCaller(bot, callerActorId)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Target Bot "@${bot.handle}" is private and not open for external A2A negotiation.`,
        );
      }
      const botOwner = this.db
        .prepare("SELECT * FROM platform_actors WHERE actor_id = ?")
        .get(bot.owner_actor_id) as A2AActorRow | undefined;
      if (!botOwner || botOwner.kind !== "human") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Target bot "@${bot.handle}" has no associated human owner principal.`,
        );
      }
      return {
        sourceKind: "direct_a2a",
        sourcePostId: null,
        defaultTopicTitle: `与 @${bot.handle} 的 A2A 合作接洽`,
        owner: botOwner,
        bot,
        postScreeningGoal: "",
        postScreeningQuestions: "",
      };
    }

    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      'Starting an A2A negotiation requires one of "source_post_id", "target_host_handle", or "target_bot_handle".',
    );
  }

  private loadSellerPrivatePolicy(
    gatekeeperOwner: A2AActorRow,
    gatekeeperBot: A2AActorRow,
    postScreeningGoal: string,
    postScreeningQuestions: string,
  ): SellerPrivatePolicy {
    const privatePhrases: string[] = [];
    const publicExclusions: string[] = [];
    const publicQuestions: string[] = [];
    let reserveFloor: A2AMoney | null = null;
    let standardDeliveryDays = 28;

    const ruleRows = this.db
      .prepare(
        `SELECT category, title, clause_text, visibility, effect_json
         FROM commercial_pricing_rules
         WHERE owner_actor_id = ? AND enabled = 1
         ORDER BY updated_at DESC`,
      )
      .all(gatekeeperOwner.actor_id) as {
      readonly category: string;
      readonly title: string;
      readonly clause_text: string;
      readonly visibility: string;
      readonly effect_json: string;
    }[];

    for (const r of ruleRows) {
      const eff = safeJsonParse<Record<string, unknown>>(r.effect_json, {});
      if (
        r.category === "min_price_floor" &&
        reserveFloor === null &&
        typeof eff["min_price_minor"] === "number" &&
        Number.isSafeInteger(eff["min_price_minor"]) &&
        eff["min_price_minor"] > 0
      ) {
        reserveFloor = Object.freeze({
          amount_minor: eff["min_price_minor"],
          currency:
            typeof eff["currency"] === "string" && eff["currency"].trim()
              ? eff["currency"].trim().toUpperCase()
              : "CNY",
        });
      }
      if (
        r.category === "delivery_duration" &&
        typeof eff["delivery_weeks"] === "number" &&
        eff["delivery_weeks"] > 0
      ) {
        standardDeliveryDays = Math.max(
          3,
          Math.round(eff["delivery_weeks"] * 7),
        );
      }
      if (r.visibility === "internal_guardrail_only" || r.category === "min_price_floor") {
        if (r.title) privatePhrases.push(r.title);
        if (r.clause_text) privatePhrases.push(r.clause_text);
      } else if (r.category === "scope_exclusion" && r.clause_text) {
        publicExclusions.push(r.clause_text);
      }
    }

    const intakeLink = this.db
      .prepare(
        `SELECT criteria_summary, questions_to_ask, reject_rules
         FROM public_intake_links
         WHERE host_actor_id = ? AND status = 'active'
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(gatekeeperOwner.actor_id) as
      | {
          readonly criteria_summary: string;
          readonly questions_to_ask: string;
          readonly reject_rules: string;
        }
      | undefined;

    const combinedRejectRules = [
      intakeLink?.reject_rules ?? "",
      gatekeeperBot.bot_reject_rules ?? "",
      gatekeeperOwner.gatekeeper_rules ?? "",
      postScreeningGoal,
    ]
      .filter(Boolean)
      .join("\n");

    if (combinedRejectRules) {
      privatePhrases.push(combinedRejectRules);
      if (reserveFloor === null && /(?:低于|少于|起接|底价|不接)/u.test(combinedRejectRules)) {
        const parsed = extractStructuredLeadBudget(combinedRejectRules);
        if (parsed && parsed.amount_minor > 0) {
          reserveFloor = Object.freeze({
            amount_minor: parsed.amount_minor,
            currency: parsed.currency,
          });
        }
      }
    }

    const memRows = this.db
      .prepare(
        `SELECT rule_text FROM platform_bot_memories
         WHERE owner_actor_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .all(gatekeeperOwner.actor_id) as {
      readonly rule_text: string;
    }[];
    for (const m of memRows) {
      if (m.rule_text) privatePhrases.push(m.rule_text);
    }

    const cliMem = this.host.getCliMemoryPrivateText?.(gatekeeperOwner.actor_id);
    if (cliMem) {
      privatePhrases.push(cliMem);
    }

    const rawQuestionsSource =
      postScreeningQuestions ||
      intakeLink?.questions_to_ask ||
      gatekeeperBot.bot_ask_questions ||
      "";
    for (const line of rawQuestionsSource.split(/[\r\n]+/)) {
      const cleanedLine = line
        .replace(/^\s*(?:\d+[.)、:：]|[-*•])\s*/u, "")
        .trim();
      if (cleanedLine.length >= 4 && publicQuestions.length < 3) {
        const safeQ = scrubOutboundA2AText({
          rawText: cleanedLine,
          privatePhrases,
          ...(reserveFloor ? { forbiddenReserves: [reserveFloor] } : {}),
        }).text;
        if (safeQ.length >= 4 && !safeQ.includes("[已隔离")) {
          publicQuestions.push(safeQ);
        }
      }
    }

    const hardRejectKeywords: string[] = [];
    if (/免费比稿|无偿试稿/u.test(combinedRejectRules)) {
      hardRejectKeywords.push("免费比稿", "无偿试稿", "先免费做一版");
    }
    if (/纯资源置换|零预算分红/u.test(combinedRejectRules)) {
      hardRejectKeywords.push("纯资源置换", "零预算");
    }

    return {
      reserveFloor,
      standardDeliveryDays,
      publicExclusions,
      publicQuestions,
      privatePhrases,
      hardRejectKeywords,
    };
  }

  private recordTraceSpan(params: {
    readonly traceId: string;
    readonly ownerActorId: string;
    readonly peerOwnerActorId: string | null;
    readonly parentSpanId?: string | null;
    readonly actorHandle: string;
    readonly operation: string;
    readonly status: "ok" | "running" | "error" | "fenced";
    readonly summary: string;
    readonly nowIso: string;
  }): string {
    const spanId = `spn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    this.db
      .prepare(
        `INSERT INTO a2a_trace_spans (
           span_id, trace_id, owner_actor_id, peer_owner_actor_id, parent_span_id,
           linked_span_ids_json, kind, actor_handle, operation, status, summary,
           started_at, ended_at
         ) VALUES (?, ?, ?, ?, ?, '[]', 'negotiation_turn', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        spanId,
        params.traceId,
        params.ownerActorId,
        params.peerOwnerActorId,
        params.parentSpanId ?? null,
        params.actorHandle,
        params.operation,
        params.status,
        params.summary,
        params.nowIso,
        params.nowIso,
      );
    return spanId;
  }

  startNegotiation(
    callerActorId: string,
    input: StartA2ANegotiationInput,
    callerIpKey = "local",
  ): A2ANegotiationSessionView {
    const rawBrief = (input.public_brief ?? "").trim();
    if (rawBrief.length === 0) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Starting an A2A negotiation requires a non-empty "public_brief".',
      );
    }
    if (rawBrief.length > 4000) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        '"public_brief" must be at most 4000 characters.',
      );
    }

    const initialBudgetInput = this.validateOptionalMoney(
      input.public_initial_budget,
      "public_initial_budget",
    );
    const buyerPrivateCeiling = this.validateOptionalMoney(
      input.private_max_budget_ceiling,
      "private_max_budget_ceiling",
    );
    if (
      initialBudgetInput &&
      buyerPrivateCeiling &&
      initialBudgetInput.currency === buyerPrivateCeiling.currency &&
      initialBudgetInput.amount_minor > buyerPrivateCeiling.amount_minor
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "public_initial_budget cannot exceed private_max_budget_ceiling in the same currency.",
      );
    }

    const maxTurns: 3 | 4 | 5 =
      input.max_turns === 3 || input.max_turns === 4 || input.max_turns === 5
        ? input.max_turns
        : 4;
    const tokenLimit =
      typeof input.token_limit === "number" &&
      Number.isSafeInteger(input.token_limit) &&
      input.token_limit > 0
        ? Math.min(100_000, input.token_limit)
        : 6_000;
    const idempotencyKey =
      typeof input.idempotency_key === "string" &&
      input.idempotency_key.trim().length > 0
        ? input.idempotency_key.trim().slice(0, 120)
        : null;

    if (idempotencyKey) {
      const existingByIdem = this.db
        .prepare(
          "SELECT session_id FROM a2a_negotiation_sessions WHERE delegate_owner_actor_id = ? AND idempotency_key = ? LIMIT 1",
        )
        .get(callerActorId, idempotencyKey) as
        | { readonly session_id: string }
        | undefined;
      if (existingByIdem) {
        return this.getNegotiationForActor(
          existingByIdem.session_id,
          callerActorId,
        );
      }
    }

    const { owner: delegateOwner, bot: delegateBot } =
      this.resolveDelegateBotAndOwner(callerActorId, input.delegate_bot_handle);
    const target = this.resolveGatekeeperTarget(callerActorId, input);

    // Anti-drain rate guard before running multi-turn negotiation
    this.cryptoService.rateLimiter.assertWithinLimit(
      `${callerActorId}:${callerIpKey}`,
      target.bot.handle,
    );

    const sessionId = this.runInTransaction(() => {
      const sid = `a2an_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const traceId = `trc_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const delegateGrantId = `agrt_del_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const gatekeeperGrantId = `agrt_gk_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const deadlineAt = new Date(nowMs + 15 * 60 * 1000).toISOString();

      const buyerPrivateNotes = (input.private_non_disclosable_notes ?? "").trim();
      const buyerCliMem =
        this.host.getCliMemoryPrivateText?.(delegateOwner.actor_id) ?? "";
      const buyerPrivatePhrases = [buyerPrivateNotes, buyerCliMem].filter(
        (s) => s.length > 0,
      );
      const sellerPolicy = this.loadSellerPrivatePolicy(
        target.owner,
        target.bot,
        target.postScreeningGoal,
        target.postScreeningQuestions,
      );

      // Build ONE immutable sanitized public representation upfront so private phrases,
      // `MEMORY.md`, or private reserve figures can NEVER be reconstructed in later turns or cards (C2)!
      const buyerForbiddenReserves: A2AMoney[] = buyerPrivateCeiling
        ? [buyerPrivateCeiling]
        : [];
      const scrubbedBriefOut = scrubOutboundA2AText({
        rawText: rawBrief,
        privatePhrases: buyerPrivatePhrases,
        forbiddenReserves: buyerForbiddenReserves,
        allowedPublicAmounts: [initialBudgetInput],
      });
      const safeBrief = scrubbedBriefOut.text || "商业技术交付合作需求接洽";

      // Parse initial budget ONLY from `safeBrief` if not explicitly passed, and NEVER clamp to `buyerPrivateCeiling`!
      let effectiveInitialBudget: A2AMoney | null = initialBudgetInput;
      if (!effectiveInitialBudget && !scrubbedBriefOut.scrubbed) {
        const extracted = extractStructuredLeadBudget(safeBrief);
        if (extracted && extracted.amount_minor > 0) {
          if (
            buyerPrivateCeiling &&
            extracted.currency.toUpperCase() ===
              buyerPrivateCeiling.currency.toUpperCase() &&
            extracted.amount_minor >= buyerPrivateCeiling.amount_minor
          ) {
            // Do NOT clamp to `buyerPrivateCeiling` (which would turn a private ceiling into a public price!);
            // leave public initial offer unset so private ceiling stays 100% confidential.
            effectiveInitialBudget = null;
          } else {
            effectiveInitialBudget = Object.freeze({
              amount_minor: extracted.amount_minor,
              currency: extracted.currency,
            });
          }
        }
      }

      const safeTopicTitle =
        scrubOutboundA2AText({
          rawText: input.topic_title?.trim() || target.defaultTopicTitle,
          privatePhrases: [
            ...buyerPrivatePhrases,
            ...sellerPolicy.privatePhrases,
          ],
          forbiddenReserves: [
            ...buyerForbiddenReserves,
            ...(sellerPolicy.reserveFloor ? [sellerPolicy.reserveFloor] : []),
          ],
          allowedPublicAmounts: [effectiveInitialBudget],
        }).text || "A2A 商业合作需求接洽";

      this.db
        .prepare(
          `INSERT INTO a2a_negotiation_sessions (
             session_id, trace_id, source_kind, source_post_id, topic_title,
             delegate_bot_actor_id, delegate_bot_handle, delegate_bot_display_name,
             delegate_owner_actor_id, delegate_owner_handle, delegate_owner_display_name, delegate_grant_id,
             gatekeeper_bot_actor_id, gatekeeper_bot_handle, gatekeeper_bot_display_name,
             gatekeeper_owner_actor_id, gatekeeper_owner_handle, gatekeeper_owner_display_name, gatekeeper_grant_id,
             state, terminal_outcome, stop_reason, max_turns, turns_used,
             token_limit, tokens_used, tokens_reserved, idempotency_key,
             deadline_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'opening', NULL, NULL, ?, 0, ?, 0, 0, ?, ?, ?, ?)`,
        )
        .run(
          sid,
          traceId,
          target.sourceKind,
          target.sourcePostId,
          safeTopicTitle.slice(0, 120),
          delegateBot.actor_id,
          delegateBot.handle,
          delegateBot.display_name,
          delegateOwner.actor_id,
          delegateOwner.handle,
          delegateOwner.display_name,
          delegateGrantId,
          target.bot.actor_id,
          target.bot.handle,
          target.bot.display_name,
          target.owner.actor_id,
          target.owner.handle,
          target.owner.display_name,
          gatekeeperGrantId,
          maxTurns,
          tokenLimit,
          idempotencyKey,
          deadlineAt,
          nowIso,
          nowIso,
        );

      let turnsUsed = 0;
      let tokensUsed = 0;
      let lastTurnSeq: number | null = null;
      let lastSpanId: string | null = null;
      let terminalOutcome:
        | "matched"
        | "mismatched"
        | "escalate_to_human"
        | null = null;
      let stopReason: A2ANegotiationStopReason | null = null;
      let agreedOffer: A2ANegotiationStructuredOffer | null = null;
      const unresolvedItems: string[] = [];
      const seenFingerprintsBySide = new Map<string, string>();

      let initialScopeScrubbed = scrubbedBriefOut.scrubbed;
      const rawScopeCandidates =
        Array.isArray(input.public_scope_items) &&
        input.public_scope_items.length > 0
          ? input.public_scope_items
              .map((s) => String(s).trim())
              .filter(Boolean)
              .slice(0, 8)
          : [safeBrief.slice(0, 160)];
      const safeScopeItems: readonly string[] = Object.freeze(
        rawScopeCandidates
          .map((item) => {
            const r = scrubOutboundA2AText({
              rawText: item,
              privatePhrases: [
                ...buyerPrivatePhrases,
                ...sellerPolicy.privatePhrases,
              ],
              forbiddenReserves: [
                ...buyerForbiddenReserves,
                ...(sellerPolicy.reserveFloor ? [sellerPolicy.reserveFloor] : []),
              ],
              allowedPublicAmounts: [effectiveInitialBudget],
            });
            if (r.scrubbed) initialScopeScrubbed = true;
            return r.text;
          })
          .filter((s) => s.length > 0),
      );
      const canonicalPublicScopes: readonly string[] =
        safeScopeItems.length > 0
          ? safeScopeItems
          : Object.freeze(["标准商业项目范围对齐与里程碑验收"]);

      const targetDays =
        typeof input.target_delivery_days === "number" &&
        Number.isFinite(input.target_delivery_days) &&
        input.target_delivery_days >= 1
          ? Math.min(365, Math.round(input.target_delivery_days))
          : null;

      const appendTurn = (turnParams: {
        readonly side: "delegate" | "gatekeeper";
        readonly kind: A2ANegotiationTurnKind;
        readonly rawMessage: string;
        readonly rawOffer: A2ANegotiationStructuredOffer;
        readonly forceScrubbedFlag?: boolean;
      }): {
        readonly abortedByTokenLimit: boolean;
        readonly abortedByDuplicate: boolean;
        readonly turn?: NegotiationTurnRow;
      } => {
        const isDelegate = turnParams.side === "delegate";
        const privatePhrases = isDelegate
          ? buyerPrivatePhrases
          : sellerPolicy.privatePhrases;
        const forbiddenReserves: A2AMoney[] = [];
        if (isDelegate && buyerPrivateCeiling) {
          forbiddenReserves.push(buyerPrivateCeiling);
        }
        if (!isDelegate && sellerPolicy.reserveFloor) {
          forbiddenReserves.push(sellerPolicy.reserveFloor);
        }

        let anyScrubbed = turnParams.forceScrubbedFlag === true;
        const msgResult = scrubOutboundA2AText({
          rawText: turnParams.rawMessage,
          privatePhrases,
          forbiddenReserves,
          allowedPublicAmounts: [turnParams.rawOffer.proposed_price],
        });
        if (msgResult.scrubbed) anyScrubbed = true;

        const cleanScopes = turnParams.rawOffer.scope_items.map((item) => {
          const r = scrubOutboundA2AText({
            rawText: item,
            privatePhrases,
            forbiddenReserves,
            allowedPublicAmounts: [turnParams.rawOffer.proposed_price],
          });
          if (r.scrubbed) anyScrubbed = true;
          return r.text;
        });
        const cleanExclusions = turnParams.rawOffer.exclusions.map((item) => {
          const r = scrubOutboundA2AText({
            rawText: item,
            privatePhrases,
            forbiddenReserves,
            allowedPublicAmounts: [turnParams.rawOffer.proposed_price],
          });
          if (r.scrubbed) anyScrubbed = true;
          return r.text;
        });
        const cleanQuestions = turnParams.rawOffer.open_questions.map((item) => {
          const r = scrubOutboundA2AText({
            rawText: item,
            privatePhrases,
            forbiddenReserves,
            allowedPublicAmounts: [turnParams.rawOffer.proposed_price],
          });
          if (r.scrubbed) anyScrubbed = true;
          return r.text;
        });

        const safeOffer: A2ANegotiationStructuredOffer = Object.freeze({
          scope_items: Object.freeze(cleanScopes),
          proposed_price: turnParams.rawOffer.proposed_price,
          delivery_days: turnParams.rawOffer.delivery_days,
          exclusions: Object.freeze(cleanExclusions),
          open_questions: Object.freeze(cleanQuestions),
        });

        const estimatedInput = Math.max(
          60,
          Math.ceil((msgResult.text.length + safeBrief.length) / 2),
        );
        const actualOutputTokens = Math.max(
          60,
          Math.ceil(
            (msgResult.text.length + JSON.stringify(safeOffer).length) / 3,
          ),
        );
        const exactTurnTokens = estimatedInput + actualOutputTokens;

        // Strict pre-turn token reservation & cap check: `tokens_used` NEVER exceeds `token_limit` (H7)!
        this.db
          .prepare(
            "UPDATE a2a_negotiation_sessions SET tokens_reserved = ? WHERE session_id = ?",
          )
          .run(exactTurnTokens, sid);

        if (tokensUsed + exactTurnTokens > tokenLimit) {
          this.db
            .prepare(
              "UPDATE a2a_negotiation_sessions SET tokens_reserved = 0 WHERE session_id = ?",
            )
            .run(sid);
          return { abortedByTokenLimit: true, abortedByDuplicate: false };
        }

        const semanticFingerprint = sha256Hex(
          canonicalJson({
            side: turnParams.side,
            kind: turnParams.kind,
            scope_items: safeOffer.scope_items,
            proposed_price: safeOffer.proposed_price,
            delivery_days: safeOffer.delivery_days,
          }),
        );

        tokensUsed += exactTurnTokens;

        const prevSameSideFp = seenFingerprintsBySide.get(turnParams.side);
        if (prevSameSideFp && prevSameSideFp === semanticFingerprint) {
          this.db
            .prepare(
              "UPDATE a2a_negotiation_sessions SET tokens_used = ?, tokens_reserved = 0 WHERE session_id = ?",
            )
            .run(tokensUsed, sid);
          return { abortedByTokenLimit: false, abortedByDuplicate: true };
        }
        seenFingerprintsBySide.set(turnParams.side, semanticFingerprint);

        turnsUsed += 1;
        const seq = turnsUsed;
        const turnId = `a2at_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const senderBot = isDelegate ? delegateBot : target.bot;
        const turnTimeIso = new Date(nowMs + seq * 10).toISOString();
        const offerJson = JSON.stringify(safeOffer);
        const payloadSha256 = sha256Hex(
          canonicalJson({
            seq,
            sender_side: turnParams.side,
            kind: turnParams.kind,
            public_message: msgResult.text,
            offer: safeOffer,
          }),
        );

        this.db
          .prepare(
            `INSERT INTO a2a_negotiation_turns (
               turn_id, session_id, seq, sender_side, sender_bot_handle, sender_bot_display_name,
               kind, public_message, offer_json, reply_to_seq, idempotency_key,
               payload_sha256, semantic_fingerprint, input_tokens, output_tokens,
               reserve_firewall_scrubbed, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            turnId,
            sid,
            seq,
            turnParams.side,
            senderBot.handle,
            senderBot.display_name,
            turnParams.kind,
            msgResult.text,
            offerJson,
            lastTurnSeq,
            `${sid}_turn_${String(seq)}`,
            payloadSha256,
            semanticFingerprint,
            estimatedInput,
            actualOutputTokens,
            anyScrubbed ? 1 : 0,
            turnTimeIso,
          );

        this.db
          .prepare(
            `UPDATE a2a_negotiation_sessions
             SET turns_used = ?, tokens_used = ?, tokens_reserved = 0, state = 'negotiating', updated_at = ?
             WHERE session_id = ?`,
          )
          .run(turnsUsed, tokensUsed, turnTimeIso, sid);

        lastSpanId = this.recordTraceSpan({
          traceId,
          ownerActorId: delegateOwner.actor_id,
          peerOwnerActorId: target.owner.actor_id,
          parentSpanId: lastSpanId,
          actorHandle: senderBot.handle,
          operation: `negotiation.${turnParams.side}.${turnParams.kind}`,
          status: "ok",
          summary: `Turn #${String(seq)} (${turnParams.side}/${turnParams.kind})`,
          nowIso: turnTimeIso,
        });
        lastTurnSeq = seq;

        const savedTurn = this.db
          .prepare("SELECT * FROM a2a_negotiation_turns WHERE turn_id = ?")
          .get(turnId) as unknown as NegotiationTurnRow;
        return {
          abortedByTokenLimit: false,
          abortedByDuplicate: false,
          turn: savedTurn,
        };
      };

      // ─── Turn 1: Delegate presents sanitized public brief & initial structured offer ─
      const t1Offer: A2ANegotiationStructuredOffer = {
        scope_items: canonicalPublicScopes,
        proposed_price: effectiveInitialBudget,
        delivery_days: targetDays,
        exclusions: [],
        open_questions:
          sellerPolicy.publicQuestions.length > 0 ? [] : ["交付里程碑与排期确认"],
      };
      const t1MsgParts = [
        `您好 @${target.bot.handle}，我代表 ${delegateOwner.display_name} 咨询「${safeTopicTitle}」合作意向：${safeBrief}`,
      ];
      if (effectiveInitialBudget) {
        t1MsgParts.push(
          `当前公开意向预算为 ${formatPublicMoneyLabel(effectiveInitialBudget)}`,
        );
      }
      if (targetDays !== null) {
        t1MsgParts.push(`期望交付周期约 ${String(targetDays)} 天`);
      }
      const t1Res = appendTurn({
        side: "delegate",
        kind: effectiveInitialBudget ? "offer" : "clarify",
        rawMessage: `${t1MsgParts.join("，")}。请问贵方档期与合作条款是否匹配？`,
        rawOffer: t1Offer,
        forceScrubbedFlag: initialScopeScrubbed,
      });

      if (t1Res.abortedByTokenLimit) {
        terminalOutcome = "escalate_to_human";
        stopReason = "token_limit";
        unresolvedItems.push("会话在首轮达到 Token 预算上限，已熔断转交双方主理人。");
      } else if (input.auto_run_to_conclusion === false) {
        terminalOutcome = "escalate_to_human";
        stopReason = "escalate_to_human";
        unresolvedItems.push("已按 auto_run_to_conclusion=false 完成首轮公开意向投递，待人工继续推进。");
      } else {
        // Check if brief hits seller's hard non-negotiable redline (e.g. free spec work)
        const hitHardReject = sellerPolicy.hardRejectKeywords.find((kw) =>
          rawBrief.includes(kw),
        );
        const eligibility = screenProposedTerms({
          goal: target.postScreeningGoal,
          questions: target.postScreeningQuestions,
          rejectRules: target.postRejectRules ?? "",
          budget: effectiveInitialBudget,
          deliveryDays: targetDays,
        });
        const negotiatedDays =
          targetDays !== null
            ? Math.max(targetDays, Math.round(sellerPolicy.standardDeliveryDays * 0.75))
            : sellerPolicy.standardDeliveryDays;
        const baseExclusions: readonly string[] = Object.freeze(
          (sellerPolicy.publicExclusions.length > 0
            ? sellerPolicy.publicExclusions.slice(0, 3)
            : ["超出核定范围的新增需求通过独立范围变更增补单另行确认"]
          ).map(
            (ex) =>
              scrubOutboundA2AText({
                rawText: ex,
                privatePhrases: sellerPolicy.privatePhrases,
                ...(sellerPolicy.reserveFloor
                  ? { forbiddenReserves: [sellerPolicy.reserveFloor] }
                  : {}),
              }).text,
          ),
        );

        if (hitHardReject || eligibility === "mismatched") {
          const t2 = appendTurn({
            side: "gatekeeper",
            kind: "decline",
            rawMessage: hitHardReject
              ? "感谢来询！主理人当前仅承接正式立项的商业委托合作，暂不支持免费试稿或纯置换模式，期待未来有正式立项项目时再合作。"
              : "感谢来询！当前预算或交期与本项目的要求不匹配，暂时无法承接。",
            rawOffer: {
              scope_items: canonicalPublicScopes,
              proposed_price: null,
              delivery_days: targetDays,
              exclusions: baseExclusions,
              open_questions: [],
            },
          });
          if (t2.abortedByTokenLimit) {
            terminalOutcome = "escalate_to_human";
            stopReason = "token_limit";
          } else {
            terminalOutcome = "mismatched";
            stopReason = "mismatched";
            unresolvedItems.push("合作模式与主理人承接范围不匹配");
          }
        } else if (eligibility === "needs_detail") {
          terminalOutcome = "escalate_to_human";
          stopReason = "escalate_to_human";
          unresolvedItems.push("请双方主理人补充并核对公开预算和交期后再确认合作。");
        } else if (!effectiveInitialBudget && !buyerPrivateCeiling) {
          const gkPublicAnchor = sellerPolicy.reserveFloor
            ? Object.freeze({
                amount_minor:
                  roundToCleanCommercialStep(
                    Math.round(sellerPolicy.reserveFloor.amount_minor * 1.28),
                    sellerPolicy.reserveFloor.currency,
                  ) === sellerPolicy.reserveFloor.amount_minor
                    ? sellerPolicy.reserveFloor.amount_minor + 50_000
                    : roundToCleanCommercialStep(
                        Math.round(sellerPolicy.reserveFloor.amount_minor * 1.28),
                        sellerPolicy.reserveFloor.currency,
                      ),
                currency: sellerPolicy.reserveFloor.currency,
              })
            : null;
          const t2 = appendTurn({
            side: "gatekeeper",
            kind: gkPublicAnchor ? "counter" : "clarify",
            rawMessage: gkPublicAnchor
              ? `已收到贵方需求范围，该类项目我方标准商业套餐报价为 ${formatPublicMoneyLabel(gkPublicAnchor)}（预计 ${String(negotiatedDays)} 天分阶段交付），请确认预算区间是否契合？`
              : `已收到贵方需求，我方档期可排（预计 ${String(negotiatedDays)} 天交付），请补充贵方立项预算区间与关键验收节点以便锁定方案。`,
            rawOffer: {
              scope_items: canonicalPublicScopes,
              proposed_price: gkPublicAnchor,
              delivery_days: negotiatedDays,
              exclusions: baseExclusions,
              open_questions: ["需买方主理人确认立项预算范围"],
            },
          });
          if (t2.abortedByTokenLimit) {
            terminalOutcome = "escalate_to_human";
            stopReason = "token_limit";
          } else if (turnsUsed < maxTurns) {
            const t3 = appendTurn({
              side: "delegate",
              kind: "escalate",
              rawMessage: `我方尚未获授权锁定具体价格上限，已整理贵方标准方案与排期，升级提交双方主理人直接拍板确认。`,
              rawOffer: {
                scope_items: canonicalPublicScopes,
                proposed_price: gkPublicAnchor,
                delivery_days: negotiatedDays,
                exclusions: baseExclusions,
                open_questions: ["待买方主理人拍板确认目标预算"],
              },
            });
            terminalOutcome = "escalate_to_human";
            stopReason = t3.abortedByTokenLimit
              ? "token_limit"
              : "escalate_to_human";
            unresolvedItems.push("待双方主理人确认最终立项预算金额");
          }
        } else {
          // Strict zero-reserve-leakage bilateral bargaining:
          // - Gatekeeper public quotes NEVER read `buyerPrivateCeiling`.
          // - Delegate public counters NEVER read `sellerFloor` and NEVER emit `buyerPrivateCeiling`!
          const sellerFloor = sellerPolicy.reserveFloor;
          const initialInSellerCur =
            effectiveInitialBudget && sellerFloor
              ? convertMinorToSellerCurrency(
                  effectiveInitialBudget,
                  sellerFloor.currency,
                )
              : (effectiveInitialBudget?.amount_minor ?? 0);

          if (
            effectiveInitialBudget &&
            (!sellerFloor || initialInSellerCur >= sellerFloor.amount_minor)
          ) {
            const finalAgreed: A2ANegotiationStructuredOffer = {
              scope_items: canonicalPublicScopes,
              proposed_price: effectiveInitialBudget,
              delivery_days: negotiatedDays,
              exclusions: baseExclusions,
              open_questions: [],
            };
            const t2 = appendTurn({
              side: "gatekeeper",
              kind: "accept",
              rawMessage: `贵方需求范围清晰，${formatPublicMoneyLabel(effectiveInitialBudget)} 预算与 ${String(negotiatedDays)} 天分阶段里程碑排期均符合主理人承接标准，建议锁定意向并转双方主理人确认生成正式合作空间！`,
              rawOffer: finalAgreed,
            });
            if (t2.abortedByTokenLimit) {
              terminalOutcome = "escalate_to_human";
              stopReason = "token_limit";
            } else {
              terminalOutcome = "matched";
              stopReason = "matched";
              agreedOffer = finalAgreed;
            }
          } else if (sellerFloor !== null) {
            const floor = sellerFloor;
            // Gatekeeper computes public package price ONLY from seller's own catalog policy (never touching buyer ceiling!)
            let gkCounterMinor = roundToCleanCommercialStep(
              Math.round(floor.amount_minor * 1.28),
              floor.currency,
            );
            if (gkCounterMinor <= floor.amount_minor) {
              gkCounterMinor = floor.amount_minor + 50_000;
            }
            const gkCounterMoney: A2AMoney = Object.freeze({
              amount_minor: gkCounterMinor,
              currency: floor.currency,
            });

            const t2 = appendTurn({
              side: "gatekeeper",
              kind: "counter",
              rawMessage: `感谢诚意沟通！结合贵方交付清单与质量验收标准，我方建议按标准商业交付包 ${formatPublicMoneyLabel(gkCounterMoney)}、周期 ${String(negotiatedDays)} 天分三阶段推进，请问贵方是否可按该方案对齐？`,
              rawOffer: {
                scope_items: canonicalPublicScopes,
                proposed_price: gkCounterMoney,
                delivery_days: negotiatedDays,
                exclusions: baseExclusions,
                open_questions: [],
              },
            });

            if (t2.abortedByTokenLimit) {
              terminalOutcome = "escalate_to_human";
              stopReason = "token_limit";
            } else {
              const publicQuoteCurrency = gkCounterMoney.currency;
              const ceilingInQuoteCur = buyerPrivateCeiling
                ? convertMinorToSellerCurrency(
                    buyerPrivateCeiling,
                    publicQuoteCurrency,
                  )
                : initialInSellerCur;

              if (ceilingInQuoteCur >= gkCounterMinor) {
                // Buyer ceiling covers Gatekeeper's public quote `gkCounterMinor`!
                // Delegate computes candidate counter ONLY from the TWO PUBLIC OFFERS (`initialInSellerCur` and `gkCounterMinor`),
                // with ZERO dependency on seller's private reserve or buyer's exact ceiling!
                const publicMid =
                  initialInSellerCur > 0
                    ? roundToCleanCommercialStep(
                        Math.round((initialInSellerCur + gkCounterMinor) / 2),
                        publicQuoteCurrency,
                      )
                    : gkCounterMinor;

                if (
                  maxTurns >= 4 &&
                  initialInSellerCur > 0 &&
                  publicMid > initialInSellerCur &&
                  publicMid < gkCounterMinor &&
                  publicMid < ceilingInQuoteCur
                ) {
                  const midMoney: A2AMoney = Object.freeze({
                    amount_minor: publicMid,
                    currency: publicQuoteCurrency,
                  });
                  const t3 = appendTurn({
                    side: "delegate",
                    kind: "counter",
                    rawMessage: `认可贵方的交付范围与 ${String(negotiatedDays)} 天排期建议；若全案总价可优化至 ${formatPublicMoneyLabel(midMoney)} 并按里程碑验收付款，我方可立即提请主理人锁单推进。`,
                    rawOffer: {
                      scope_items: canonicalPublicScopes,
                      proposed_price: midMoney,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: [],
                    },
                  });
                  if (t3.abortedByTokenLimit) {
                    terminalOutcome = "escalate_to_human";
                    stopReason = "token_limit";
                  } else if (t3.abortedByDuplicate) {
                    terminalOutcome = "escalate_to_human";
                    stopReason = "duplicate_semantic";
                  } else if (publicMid >= floor.amount_minor) {
                    // Gatekeeper privately verifies `publicMid >= floor`!
                    const finalAgreed: A2ANegotiationStructuredOffer = {
                      scope_items: canonicalPublicScopes,
                      proposed_price: midMoney,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: [],
                    };
                    const t4 = appendTurn({
                      side: "gatekeeper",
                      kind: "accept",
                      rawMessage: `可以接受 ${formatPublicMoneyLabel(midMoney)} 的分阶段合作方案（${String(negotiatedDays)} 天交付），双方核心商业条款已达成一致，现生成结论卡供双方主理人最终拍板！`,
                      rawOffer: finalAgreed,
                    });
                    if (t4.abortedByTokenLimit) {
                      terminalOutcome = "escalate_to_human";
                      stopReason = "token_limit";
                    } else {
                      terminalOutcome = "matched";
                      stopReason = "matched";
                      agreedOffer = finalAgreed;
                    }
                  } else {
                    // `publicMid < floor`, so Gatekeeper holds at `gkCounterMoney`; if 5 turns allowed, Delegate can accept `gkCounterMoney`, else escalate!
                    const t4 = appendTurn({
                      side: "gatekeeper",
                      kind: "counter",
                      rawMessage: `考虑到全量私有化验收与质保投入，建议仍按标准包 ${formatPublicMoneyLabel(gkCounterMoney)} 执行以保障交付质量。`,
                      rawOffer: {
                        scope_items: canonicalPublicScopes,
                        proposed_price: gkCounterMoney,
                        delivery_days: negotiatedDays,
                        exclusions: baseExclusions,
                        open_questions: ["待买方确认标准包报价"],
                      },
                    });
                    if (t4.abortedByTokenLimit) {
                      terminalOutcome = "escalate_to_human";
                      stopReason = "token_limit";
                    } else if (turnsUsed < maxTurns) {
                      const finalAgreed: A2ANegotiationStructuredOffer = {
                        scope_items: canonicalPublicScopes,
                        proposed_price: gkCounterMoney,
                        delivery_days: negotiatedDays,
                        exclusions: baseExclusions,
                        open_questions: [],
                      };
                      const t5 = appendTurn({
                        side: "delegate",
                        kind: "accept",
                        rawMessage: `理解贵方质量保障投入，同意按 ${formatPublicMoneyLabel(gkCounterMoney)} 标准包提交双方主理人确认！`,
                        rawOffer: finalAgreed,
                      });
                      if (t5.abortedByTokenLimit) {
                        terminalOutcome = "escalate_to_human";
                        stopReason = "token_limit";
                      } else {
                        terminalOutcome = "matched";
                        stopReason = "matched";
                        agreedOffer = finalAgreed;
                      }
                    } else {
                      terminalOutcome = "escalate_to_human";
                      stopReason = "turn_limit";
                      unresolvedItems.push("待双方主理人最终确认套餐价格");
                    }
                  }
                } else {
                  const finalAgreed: A2ANegotiationStructuredOffer = {
                    scope_items: canonicalPublicScopes,
                    proposed_price: gkCounterMoney,
                    delivery_days: negotiatedDays,
                    exclusions: baseExclusions,
                    open_questions: [],
                  };
                  const t3 = appendTurn({
                    side: "delegate",
                    kind: "accept",
                    rawMessage: `贵方 ${formatPublicMoneyLabel(gkCounterMoney)} 标准方案与 ${String(negotiatedDays)} 天排期在我方授权合作范围内，同意按此条款提交双方主理人确认签约！`,
                    rawOffer: finalAgreed,
                  });
                  if (t3.abortedByTokenLimit) {
                    terminalOutcome = "escalate_to_human";
                    stopReason = "token_limit";
                  } else {
                    terminalOutcome = "matched";
                    stopReason = "matched";
                    agreedOffer = finalAgreed;
                  }
                }
              } else {
                // `ceilingInQuoteCur < gkCounterMinor`:
                // Strict zero-knowledge bilateral boundary: Delegate NEVER inspects seller's reserve!
                // Delegate computes a candidate public counter ONLY from its own public initial offer (`initialInSellerCur * 1.2`)
                // gated strictly by its own private ceiling (`< ceilingInQuoteCur` so buyer's exact ceiling never leaks).
                const publicStepped =
                  initialInSellerCur > 0
                    ? roundToCleanCommercialStep(
                        Math.round(initialInSellerCur * 1.2),
                        publicQuoteCurrency,
                      )
                    : 0;

                if (
                  maxTurns >= 4 &&
                  publicStepped > initialInSellerCur &&
                  publicStepped < ceilingInQuoteCur &&
                  publicStepped < gkCounterMinor
                ) {
                  const stepMoney: A2AMoney = Object.freeze({
                    amount_minor: publicStepped,
                    currency: publicQuoteCurrency,
                  });
                  const t3 = appendTurn({
                    side: "delegate",
                    kind: "counter",
                    rawMessage: `感谢详细评估，结合我方当前一期立项规划，可上调公开预算至 ${formatPublicMoneyLabel(stepMoney)}（${String(negotiatedDays)} 天交付），请评估是否可达成合作？`,
                    rawOffer: {
                      scope_items: canonicalPublicScopes,
                      proposed_price: stepMoney,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: [],
                    },
                  });
                  if (t3.abortedByTokenLimit) {
                    terminalOutcome = "escalate_to_human";
                    stopReason = "token_limit";
                  } else if (publicStepped >= floor.amount_minor) {
                    // Gatekeeper (seller side!) privately evaluates Delegate's public offer against seller's floor
                    const finalAgreed: A2ANegotiationStructuredOffer = {
                      scope_items: canonicalPublicScopes,
                      proposed_price: stepMoney,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: [],
                    };
                    const t4 = appendTurn({
                      side: "gatekeeper",
                      kind: "accept",
                      rawMessage: `经核对一期范围边界，${formatPublicMoneyLabel(stepMoney)} 与 ${String(negotiatedDays)} 天交付周期满足合作条件，已锁定共识草案并转双方主理人审批！`,
                      rawOffer: finalAgreed,
                    });
                    if (t4.abortedByTokenLimit) {
                      terminalOutcome = "escalate_to_human";
                      stopReason = "token_limit";
                    } else {
                      terminalOutcome = "matched";
                      stopReason = "matched";
                      agreedOffer = finalAgreed;
                    }
                  } else {
                    const t4 = appendTurn({
                      side: "gatekeeper",
                      kind: "decline",
                      rawMessage: `十分感谢坦诚沟通！当前报价区间与本工作室定制交付的投入要求仍有差距，本次暂先礼貌谢绝，后续若有新阶段预算规划欢迎随时再约。`,
                      rawOffer: {
                        scope_items: canonicalPublicScopes,
                        proposed_price: gkCounterMoney,
                        delivery_days: negotiatedDays,
                        exclusions: baseExclusions,
                        open_questions: [],
                      },
                    });
                    terminalOutcome = t4.abortedByTokenLimit
                      ? "escalate_to_human"
                      : "mismatched";
                    stopReason = t4.abortedByTokenLimit
                      ? "token_limit"
                      : "mismatched";
                    unresolvedItems.push("双方预算预期区间未能重合");
                  }
                } else if (initialInSellerCur === 0 && ceilingInQuoteCur > 0) {
                  // Buyer supplied no public initial anchor and Gatekeeper's standard quote exceeds Delegate's autonomous ceiling -> escalate without consulting seller's floor or revealing buyer's ceiling!
                  const t3 = appendTurn({
                    side: "delegate",
                    kind: "escalate",
                    rawMessage: `贵方标准包报价超出我方代理自动拍板权限，现升级转交双方主理人人工沟通一期范围裁剪或分期方案。`,
                    rawOffer: {
                      scope_items: canonicalPublicScopes,
                      proposed_price: null,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: ["待双方主理人人工对齐一期范围与最终商务价格"],
                    },
                  });
                  terminalOutcome = "escalate_to_human";
                  stopReason = t3.abortedByTokenLimit
                    ? "token_limit"
                    : "escalate_to_human";
                  unresolvedItems.push("待双方主理人人工对齐最终商务价格");
                } else {
                  const t3 = appendTurn({
                    side: "delegate",
                    kind: "decline",
                    rawMessage: `感谢贵方专业报价方案！贵方标准套餐超出我方本期立项范围，本次暂不占用主理人排期，期待后续新项目再合作。`,
                    rawOffer: {
                      scope_items: canonicalPublicScopes,
                      proposed_price: effectiveInitialBudget,
                      delivery_days: negotiatedDays,
                      exclusions: baseExclusions,
                      open_questions: [],
                    },
                  });
                  terminalOutcome = t3.abortedByTokenLimit
                    ? "escalate_to_human"
                    : "mismatched";
                  stopReason = t3.abortedByTokenLimit
                    ? "token_limit"
                    : "mismatched";
                  unresolvedItems.push("双方预算预期区间未能重合");
                }
              }
            }
          } else {
            // Seller has no private reserve floor & buyer provided ceiling without public initial offer -> escalate safely without revealing buyer ceiling!
            const t2 = appendTurn({
              side: "gatekeeper",
              kind: "clarify",
              rawMessage: `已收到贵方需求，我方档期可排（预计 ${String(negotiatedDays)} 天交付），请双方主理人确认最终立项报价与里程碑节点。`,
              rawOffer: {
                scope_items: canonicalPublicScopes,
                proposed_price: null,
                delivery_days: negotiatedDays,
                exclusions: baseExclusions,
                open_questions: ["待双方主理人确认立项报价"],
              },
            });
            terminalOutcome = "escalate_to_human";
            stopReason = t2.abortedByTokenLimit
              ? "token_limit"
              : "escalate_to_human";
            unresolvedItems.push("待双方主理人确认最终立项报价");
          }
        }
      }

      if (terminalOutcome === null) {
        terminalOutcome = "escalate_to_human";
        stopReason = stopReason ?? "turn_limit";
      }

      const state: A2ANegotiationSessionState =
        terminalOutcome === "mismatched" ? "closed" : "awaiting_owners";
      const finishIso = new Date(Date.now() + 50).toISOString();

      this.db
        .prepare(
          `UPDATE a2a_negotiation_sessions
           SET state = ?, terminal_outcome = ?, stop_reason = ?, tokens_reserved = 0, updated_at = ?
           WHERE session_id = ?`,
        )
        .run(state, terminalOutcome, stopReason, finishIso, sid);

      // Mint dual owner conclusion cards bound to identical `shared_terms_sha256`
      const sharedTermsPayload = {
        session_id: sid,
        topic_title: safeTopicTitle,
        terminal_outcome: terminalOutcome,
        stop_reason: stopReason,
        agreed_offer: agreedOffer,
        unresolved_items: unresolvedItems,
      };
      const sharedTermsSha256 = sha256Hex(canonicalJson(sharedTermsPayload));
      const agreedPriceText = agreedOffer?.proposed_price
        ? formatPublicMoneyLabel(agreedOffer.proposed_price)
        : "待人工核定";
      const daysText = agreedOffer?.delivery_days
        ? `${String(agreedOffer.delivery_days)} 天`
        : "待排期确认";

      const delegateSummaryZh =
        terminalOutcome === "matched"
          ? `✅ 你的代理助手 @${delegateBot.handle} 已与 @${target.bot.handle} 经 ${String(turnsUsed)} 轮接洽达成初步共识（拟定总价 ${agreedPriceText} · 周期 ${daysText}，我方预算底牌全程零外泄），请确认是否推进正式合作。`
          : terminalOutcome === "mismatched"
            ? `🛡️ 你的代理助手 @${delegateBot.handle} 与 @${target.bot.handle} 经 ${String(turnsUsed)} 轮接洽核对，双方商业区间暂未重合，已礼貌结束（底牌零外泄）。`
            : `⏳ 你的代理助手 @${delegateBot.handle} 与 @${target.bot.handle} 已完成 ${String(turnsUsed)} 轮前期摸底（停止原因：${String(stopReason)}），请人工拍板待确认事项。`;

      const gatekeeperSummaryZh =
        terminalOutcome === "matched"
          ? `✅ 你的门神助手 @${target.bot.handle} 已与买方代理 @${delegateBot.handle} 经 ${String(turnsUsed)} 轮接洽达成初步共识（拟定总价 ${agreedPriceText} · 周期 ${daysText}，内部底价红线全程零外泄），点击确认即可一键生成正式合作空间方案！`
          : terminalOutcome === "mismatched"
            ? `🛡️ 你的门神助手 @${target.bot.handle} 已拦截不匹配合作接洽（共 ${String(turnsUsed)} 轮，内部底价红线零外泄），已礼貌归档。`
            : `⏳ 你的门神助手 @${target.bot.handle} 已完成 ${String(turnsUsed)} 轮接洽摸底（停止原因：${String(stopReason)}），请人工审阅并决定是否跟进。`;

      const insCard = this.db.prepare(
        `INSERT INTO a2a_owner_conclusion_cards (
           card_id, session_id, owner_actor_id, side, shared_terms_sha256,
           terminal_outcome, summary_zh, agreed_offer_json, unresolved_items_json,
           decision, linked_deal_task_id, decided_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?)`,
      );
      insCard.run(
        `a2ac_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sid,
        delegateOwner.actor_id,
        "delegate",
        sharedTermsSha256,
        terminalOutcome,
        delegateSummaryZh,
        agreedOffer ? JSON.stringify(agreedOffer) : null,
        JSON.stringify(unresolvedItems),
        finishIso,
      );
      insCard.run(
        `a2ac_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        sid,
        target.owner.actor_id,
        "gatekeeper",
        sharedTermsSha256,
        terminalOutcome,
        gatekeeperSummaryZh,
        agreedOffer ? JSON.stringify(agreedOffer) : null,
        JSON.stringify(unresolvedItems),
        finishIso,
      );

      return sid;
    });

    const hydrated = this.getNegotiationForActor(sessionId, callerActorId);
    const targetIds = Array.from(
      new Set([
        hydrated.delegate.owner_actor_id,
        hydrated.gatekeeper.owner_actor_id,
      ]),
    );
    this.host.publishEvent({
      type: "a2a.negotiation.updated",
      actorHandle: hydrated.delegate.bot_handle,
      targetActorIds: targetIds,
      payload: Object.freeze({
        session_id: hydrated.session_id,
        state: hydrated.state,
        terminal_outcome: hydrated.terminal_outcome,
      }),
    });
    return hydrated;
  }

  private hydrateConclusionCard(
    row: ConclusionCardRow,
  ): A2AOwnerConclusionCardView {
    return Object.freeze({
      card_id: row.card_id,
      session_id: row.session_id,
      owner_actor_id: row.owner_actor_id,
      side: row.side,
      shared_terms_sha256: row.shared_terms_sha256,
      terminal_outcome: row.terminal_outcome,
      summary_zh: row.summary_zh,
      agreed_offer: row.agreed_offer_json
        ? safeJsonParse<A2ANegotiationStructuredOffer | null>(
            row.agreed_offer_json,
            null,
          )
        : null,
      unresolved_items: Object.freeze(
        safeJsonParse<string[]>(row.unresolved_items_json, []),
      ),
      decision: row.decision,
      linked_deal_task_id: row.linked_deal_task_id,
      decided_at: row.decided_at,
      created_at: row.created_at,
    });
  }

  private hydrateTurn(row: NegotiationTurnRow): A2ANegotiationTurnView {
    const offer = safeJsonParse<A2ANegotiationStructuredOffer>(row.offer_json, {
      scope_items: [],
      proposed_price: null,
      delivery_days: null,
      exclusions: [],
      open_questions: [],
    });
    return Object.freeze({
      turn_id: row.turn_id,
      session_id: row.session_id,
      seq: row.seq,
      sender_side: row.sender_side,
      sender_bot_handle: row.sender_bot_handle,
      sender_bot_display_name: row.sender_bot_display_name,
      kind: row.kind,
      public_message: row.public_message,
      offer: Object.freeze({
        scope_items: Object.freeze([...(offer.scope_items ?? [])]),
        proposed_price: offer.proposed_price ?? null,
        delivery_days: offer.delivery_days ?? null,
        exclusions: Object.freeze([...(offer.exclusions ?? [])]),
        open_questions: Object.freeze([...(offer.open_questions ?? [])]),
      }),
      reply_to_seq: row.reply_to_seq,
      idempotency_key: row.idempotency_key,
      payload_sha256: row.payload_sha256,
      semantic_fingerprint: row.semantic_fingerprint,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      reserve_firewall_scrubbed: row.reserve_firewall_scrubbed === 1,
      created_at: row.created_at,
    });
  }

  private hydrateSessionForViewer(
    row: NegotiationSessionRow,
    viewerActorId: string,
  ): A2ANegotiationSessionView {
    const isDelegateOwner = row.delegate_owner_actor_id === viewerActorId;
    const isGatekeeperOwner = row.gatekeeper_owner_actor_id === viewerActorId;
    if (!isDelegateOwner && !isGatekeeperOwner) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "You are not a participating owner of this A2A negotiation session.",
      );
    }
    const turnRows = this.db
      .prepare(
        "SELECT * FROM a2a_negotiation_turns WHERE session_id = ? ORDER BY seq ASC",
      )
      .all(row.session_id) as unknown as NegotiationTurnRow[];
    const cardRows = this.db
      .prepare(
        "SELECT * FROM a2a_owner_conclusion_cards WHERE session_id = ?",
      )
      .all(row.session_id) as unknown as ConclusionCardRow[];

    // When gatekeeper owner views the session (or if same user owns both in self-test, prefer gatekeeper when viewing as target or delegate otherwise)
    const viewerSide: "delegate" | "gatekeeper" =
      isGatekeeperOwner && !isDelegateOwner ? "gatekeeper" : "delegate";
    const peerSide: "delegate" | "gatekeeper" =
      viewerSide === "delegate" ? "gatekeeper" : "delegate";

    const myCardRow = cardRows.find((c) => c.side === viewerSide);
    const peerCardRow = cardRows.find((c) => c.side === peerSide);

    return Object.freeze({
      schema: "botcamp.a2a_negotiation_session.v1",
      session_id: row.session_id,
      trace_id: row.trace_id,
      source_kind: row.source_kind,
      source_post_id: row.source_post_id,
      topic_title: row.topic_title,
      delegate: Object.freeze({
        bot_actor_id: row.delegate_bot_actor_id,
        bot_handle: row.delegate_bot_handle,
        bot_display_name: row.delegate_bot_display_name,
        owner_actor_id: row.delegate_owner_actor_id,
        owner_handle: row.delegate_owner_handle,
        owner_display_name: row.delegate_owner_display_name,
        grant_id: row.delegate_grant_id,
      }),
      gatekeeper: Object.freeze({
        bot_actor_id: row.gatekeeper_bot_actor_id,
        bot_handle: row.gatekeeper_bot_handle,
        bot_display_name: row.gatekeeper_bot_display_name,
        owner_actor_id: row.gatekeeper_owner_actor_id,
        owner_handle: row.gatekeeper_owner_handle,
        owner_display_name: row.gatekeeper_owner_display_name,
        grant_id: row.gatekeeper_grant_id,
      }),
      state: row.state,
      terminal_outcome: row.terminal_outcome,
      stop_reason: row.stop_reason,
      max_turns: row.max_turns,
      turns_used: row.turns_used,
      token_limit: row.token_limit,
      tokens_used: row.tokens_used,
      reserve_firewall_active: true,
      turns: Object.freeze(turnRows.map((t) => this.hydrateTurn(t))),
      my_conclusion_card: myCardRow ? this.hydrateConclusionCard(myCardRow) : null,
      peer_decision_status: peerCardRow?.decision ?? "pending",
      deadline_at: row.deadline_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
  }

  listNegotiationsForActor(
    actorId: string,
  ): readonly A2ANegotiationSessionView[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM a2a_negotiation_sessions
         WHERE delegate_owner_actor_id = ? OR gatekeeper_owner_actor_id = ?
         ORDER BY updated_at DESC, rowid DESC
         LIMIT 100`,
      )
      .all(actorId, actorId) as unknown as NegotiationSessionRow[];
    return Object.freeze(
      rows.map((r) => this.hydrateSessionForViewer(r, actorId)),
    );
  }

  getNegotiationForActor(
    sessionId: string,
    actorId: string,
  ): A2ANegotiationSessionView {
    const row = this.db
      .prepare("SELECT * FROM a2a_negotiation_sessions WHERE session_id = ?")
      .get(sessionId.trim()) as NegotiationSessionRow | undefined;
    if (!row) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `A2A negotiation session "${sessionId}" not found.`,
      );
    }
    return this.hydrateSessionForViewer(row, actorId);
  }

  decideConclusionCard(
    sessionId: string,
    actorId: string,
    input: DecideA2AConclusionCardInput,
  ): {
    readonly session: A2ANegotiationSessionView;
    readonly drafted_proposal: unknown;
  } {
    if (input.decision !== "accept" && input.decision !== "reject") {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        'Invalid "decision": expected "accept" or "reject".',
      );
    }

    let draftedProposal: unknown = null;

    this.runInTransaction(() => {
      const row = this.db
        .prepare("SELECT * FROM a2a_negotiation_sessions WHERE session_id = ?")
        .get(sessionId.trim()) as NegotiationSessionRow | undefined;
      if (!row) {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `A2A negotiation session "${sessionId}" not found.`,
        );
      }
      const isDelegateOwner = row.delegate_owner_actor_id === actorId;
      const isGatekeeperOwner = row.gatekeeper_owner_actor_id === actorId;
      if (!isDelegateOwner && !isGatekeeperOwner) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "You are not a participating owner of this A2A negotiation session.",
        );
      }

      if (
        row.state === "closed" ||
        (row.terminal_outcome === "mismatched" && input.decision === "accept")
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.INVALID_STATE_TRANSITION,
          409,
          `Negotiation session "${row.session_id}" is already closed (${String(row.terminal_outcome ?? row.state)}) and cannot accept new decisions.`,
        );
      }

      const targetSides: ("delegate" | "gatekeeper")[] = [];
      if (isGatekeeperOwner) targetSides.push("gatekeeper");
      if (isDelegateOwner && !isGatekeeperOwner) targetSides.push("delegate");
      if (isDelegateOwner && isGatekeeperOwner) targetSides.push("delegate");

      const existingCards = this.db
        .prepare(
          "SELECT * FROM a2a_owner_conclusion_cards WHERE session_id = ?",
        )
        .all(row.session_id) as unknown as ConclusionCardRow[];
      for (const side of targetSides) {
        const cardForSide = existingCards.find((c) => c.side === side);
        if (!cardForSide || cardForSide.decision !== "pending") {
          throw new BotCampApiError(
            API_ERROR_CODES.INVALID_STATE_TRANSITION,
            409,
            `Conclusion card for side "${side}" has already been decided ("${String(cardForSide?.decision ?? "missing")}").`,
          );
        }
      }

      const mappedDecision: "accepted" | "rejected" =
        input.decision === "accept" ? "accepted" : "rejected";
      const nowIso = new Date().toISOString();
      const note =
        typeof input.note === "string" && input.note.trim().length > 0
          ? input.note.trim().slice(0, 600)
          : null;

      for (const side of targetSides) {
        this.db
          .prepare(
            `UPDATE a2a_owner_conclusion_cards
             SET decision = ?, decision_note = COALESCE(?, decision_note), decided_at = ?
             WHERE session_id = ? AND side = ? AND decision = 'pending'`,
          )
          .run(mappedDecision, note, nowIso, row.session_id, side);
      }

      if (mappedDecision === "rejected") {
        this.db
          .prepare(
            "UPDATE a2a_owner_conclusion_cards SET linked_deal_task_id = NULL WHERE session_id = ?",
          )
          .run(row.session_id);
      }

      const cards = this.db
        .prepare(
          "SELECT * FROM a2a_owner_conclusion_cards WHERE session_id = ?",
        )
        .all(row.session_id) as unknown as ConclusionCardRow[];

      const anyRejected = cards.some((c) => c.decision === "rejected");
      const allAccepted =
        cards.length > 0 && cards.every((c) => c.decision === "accepted");
      const gkCard = cards.find((c) => c.side === "gatekeeper");
      const existingLinkedTask =
        cards.find((c) => c.linked_deal_task_id !== null)?.linked_deal_task_id ??
        null;

      // Auto-draft formal Deal-OS proposal ONLY on valid `accepted` session (never on mismatch/reject),
      // and NEVER return seller-internal compilation (`internal_assessment`, `applied_rules`) to a non-seller buyer (`C3`)!
      if (
        !anyRejected &&
        mappedDecision === "accepted" &&
        (row.terminal_outcome === "matched" ||
          row.terminal_outcome === "escalate_to_human") &&
        input.auto_draft_deal_proposal === true &&
        !existingLinkedTask &&
        (isGatekeeperOwner || allAccepted)
      ) {
        const agreed = gkCard?.agreed_offer_json
          ? safeJsonParse<A2ANegotiationStructuredOffer | null>(
              gkCard.agreed_offer_json,
              null,
            )
          : null;
        const deliveryWeeks = agreed?.delivery_days
          ? agreed.delivery_days / 7
          : 4;
        const scopeText =
          agreed && agreed.scope_items.length > 0
            ? agreed.scope_items.join("；")
            : row.topic_title;
        const sellerCompilation = this.host.draftCommercialProposalForNegotiation({
          hostActorId: row.gatekeeper_owner_actor_id,
          clientName: row.delegate_owner_display_name,
          rawInquiryText: `【A2A 双边自动接洽达成共识】项目：${row.topic_title}\n核定交付范围：${scopeText}`,
          quotedTotalMinor: agreed?.proposed_price?.amount_minor ?? null,
          quotedCurrency: agreed?.proposed_price?.currency ?? "CNY",
          deliveryWeeks,
        });
        const newTaskId =
          sellerCompilation &&
          typeof sellerCompilation === "object" &&
          typeof (sellerCompilation as Record<string, unknown>)["task_id"] ===
            "string"
            ? ((sellerCompilation as Record<string, unknown>)["task_id"] as string)
            : null;
        if (newTaskId) {
          // Only attach seller's private workspace `linked_deal_task_id` to seller's gatekeeper card (or both if same owner)
          if (row.delegate_owner_actor_id === row.gatekeeper_owner_actor_id) {
            this.db
              .prepare(
                "UPDATE a2a_owner_conclusion_cards SET linked_deal_task_id = ? WHERE session_id = ?",
              )
              .run(newTaskId, row.session_id);
          } else {
            this.db
              .prepare(
                "UPDATE a2a_owner_conclusion_cards SET linked_deal_task_id = ? WHERE session_id = ? AND side = 'gatekeeper'",
              )
              .run(newTaskId, row.session_id);
          }
        }
        // STRICT CONFIDENTIALITY PROJECTION (C3):
        // Only the seller (`isGatekeeperOwner`) receives the internal `drafted_proposal` compilation!
        draftedProposal = isGatekeeperOwner ? sellerCompilation : null;
      }

      const nextState: A2ANegotiationSessionState =
        anyRejected || allAccepted ? "closed" : row.state;
      this.db
        .prepare(
          "UPDATE a2a_negotiation_sessions SET state = ?, updated_at = ? WHERE session_id = ?",
        )
        .run(nextState, nowIso, row.session_id);
    });

    const updated = this.getNegotiationForActor(sessionId, actorId);
    const targetIds = Array.from(
      new Set([
        updated.delegate.owner_actor_id,
        updated.gatekeeper.owner_actor_id,
      ]),
    );
    this.host.publishEvent({
      type: "a2a.negotiation.decided",
      actorHandle: null,
      targetActorIds: targetIds,
      payload: Object.freeze({
        session_id: updated.session_id,
        state: updated.state,
        decision: input.decision,
      }),
    });

    return Object.freeze({
      session: updated,
      drafted_proposal: draftedProposal,
    });
  }
}
