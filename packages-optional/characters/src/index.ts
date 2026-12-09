import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
  type CharacterAssetVersion,
  type CharacterGenerationJob,
  type CharacterProfile,
  type CoreCharacterClass,
  type PaperDollSlot,
  type SummonSession,
} from "@botcamp/contracts";

export const CHARACTERS_PACKAGE = definePackageBoundary({
  name: "@botcamp/characters",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "frozen",
  responsibility:
    "Duty-to-class mapping, four-layer Bot identity decoupling, layered pixel paper-doll specs, pluggable portrait jobs, and idempotent SummonSession.",
});

export interface BoundBotConnectionInfo {
  readonly connection_id: string;
  readonly connector_id: string;
  readonly model_id: string;
  readonly execution_location_label: string;
  readonly billing_summary: string;
  readonly active_grant_ids: readonly string[];
  readonly requires_capability_recheck: boolean;
}

export interface FourLayerBotCard {
  readonly bot_id: string;
  readonly duty_version: number;
  readonly duty_summary: string;
  readonly profile: CharacterProfile;
  readonly connection: BoundBotConnectionInfo;
  readonly candidate_asset_versions: readonly CharacterAssetVersion[];
}

export interface PortraitProviderAdapter {
  readonly provider_id: string;
  readonly enabled_in_deployment: boolean;
  generatePortrait(sanitizedPrompt: string): Promise<{
    readonly content_sha256: string;
  }>;
}

const DEFAULT_EQUIPMENT_BY_CLASS: Readonly<
  Record<CoreCharacterClass, Readonly<Record<PaperDollSlot, string>>>
> = Object.freeze({
  knight: Object.freeze({
    body: "base_adventurer_64",
    outfit: "iron_plate_tunic",
    main_hand: "forged_broadsword",
    off_hand: "oak_kite_shield",
    accessory: "smith_belt",
  }),
  ranger: Object.freeze({
    body: "base_adventurer_64",
    outfit: "forest_scout_cloak",
    main_hand: "ash_longbow",
    off_hand: " brass_spyglass".trim(),
    accessory: "quiver_pack",
  }),
  mage: Object.freeze({
    body: "base_adventurer_64",
    outfit: "astral_scholar_robe",
    main_hand: "rune_oak_staff",
    off_hand: "parchment_map_scroll",
    accessory: "arcane_lantern_charm",
  }),
});

/**
 * Deterministic duty -> default P0 class classifier (Chapter 17.2, G2-04, AT-25, AT-26).
 * Works with zero LLM availability and NEVER infers capability from gender or age.
 */
export function inferDefaultClassFromDuty(dutyText: string): CoreCharacterClass {
  const normalized = dutyText.toLowerCase();
  if (
    /测试|质检|回归|验证|检查|qa|test|verify|audit|e2e|bug\s*hunt/.test(
      normalized,
    )
  ) {
    return "ranger";
  }
  if (
    /产品|需求|规划|拆解|排期|设计|路线|分析|plan|product|spec|roadmap|research/.test(
      normalized,
    )
  ) {
    return "mage";
  }
  if (
    /工程|开发|实现|修复|构建|后端|前端|代码|接口|build|implement|fix|code|backend|frontend/.test(
      normalized,
    )
  ) {
    return "knight";
  }
  return "knight";
}

/**
 * Strips code blocks, file paths, and URLs before showing/sending a simplified
 * duty prompt to an external portrait generation service (`G2-05`, `AT-31`).
 */
export function sanitizeDutyForPortraitPrompt(rawDuty: string): string {
  return rawDuty
    .replace(/```[\s\S]*?```/g, "")
    .replace(/(?:\/[\w.-]+){2,}/g, "[path]")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .trim()
    .slice(0, 160);
}

/**
 * Four-Layer Character, Portrait & Idempotent Summon Manager (`AT-25`, `AT-26`, `AT-27`, `AT-31`, `AT-32`).
 */
export class CharacterAndSummonManager {
  private readonly profiles = new Map<string, CharacterProfile>();
  private readonly connections = new Map<string, BoundBotConnectionInfo>();
  private readonly assetsByBot = new Map<string, CharacterAssetVersion[]>();
  private readonly portraitJobs = new Map<string, CharacterGenerationJob>();
  private readonly summonByIdempotency = new Map<string, SummonSession>();
  private readonly summonById = new Map<string, SummonSession>();
  private serial = 1;

  private nextId(prefix: string): string {
    return `${prefix}_${String(this.serial++)}`;
  }

  createCharacterWithConnection(params: {
    readonly owner_principal_id: string;
    readonly resource_domain_id: string;
    readonly duty_text: string;
    readonly display_name: string;
    readonly override_display_class?: CoreCharacterClass;
    readonly palette_id?: string;
    readonly connection: Omit<
      BoundBotConnectionInfo,
      "requires_capability_recheck"
    >;
  }): FourLayerBotCard {
    const botId = this.nextId("bot");
    const recommendedClass = inferDefaultClassFromDuty(params.duty_text);
    const displayClass = params.override_display_class ?? recommendedClass;
    const now = new Date().toISOString();

    const presetAsset: CharacterAssetVersion = Object.freeze({
      asset_version_id: this.nextId("asset"),
      bot_id: botId,
      resource_domain_id: params.resource_domain_id,
      source: "preset_layered",
      provider_id: null,
      content_sha256: `preset_${displayClass}_v1`,
      sprite_size: 64,
      placement: "card_portrait",
      created_at: now,
    });

    const profile: CharacterProfile = Object.freeze({
      bot_id: botId,
      owner_principal_id: params.owner_principal_id,
      resource_domain_id: params.resource_domain_id,
      duty_version: 1,
      duty_summary: params.duty_text.trim(),
      recommended_class: recommendedClass,
      display_class: displayClass,
      display_name: params.display_name,
      palette_id: params.palette_id ?? "campfire-warm",
      equipment: DEFAULT_EQUIPMENT_BY_CLASS[displayClass],
      active_asset_version_id: presetAsset.asset_version_id,
      cosmetic_revision: 1,
      updated_at: now,
    });

    const conn: BoundBotConnectionInfo = Object.freeze({
      ...params.connection,
      active_grant_ids: Object.freeze([...params.connection.active_grant_ids]),
      requires_capability_recheck: false,
    });

    this.profiles.set(botId, profile);
    this.connections.set(botId, conn);
    this.assetsByBot.set(botId, [presetAsset]);

    return this.getBotCard(botId);
  }

  getBotCard(botId: string): FourLayerBotCard {
    const profile = this.profiles.get(botId);
    const connection = this.connections.get(botId);
    if (!profile || !connection) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${botId}" not found.`,
      );
    }
    return Object.freeze({
      bot_id: botId,
      duty_version: profile.duty_version,
      duty_summary: profile.duty_summary,
      profile,
      connection,
      candidate_asset_versions: Object.freeze([
        ...(this.assetsByBot.get(botId) ?? []),
      ]),
    });
  }

  /**
   * Cosmetic-only update (`AT-25`, `AT-32`):
   * Changing outfit, nickname, palette, or `display_class` NEVER alters `Connection`,
   * `model_id`, `duty_version`, or `active_grant_ids`!
   */
  updateCosmetics(params: {
    readonly bot_id: string;
    readonly display_name?: string;
    readonly display_class?: CoreCharacterClass;
    readonly palette_id?: string;
    readonly equipment_patch?: Partial<Record<PaperDollSlot, string>>;
  }): FourLayerBotCard {
    const existing = this.profiles.get(params.bot_id);
    if (!existing) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${params.bot_id}" not found.`,
      );
    }

    const mergedEquipment: Record<PaperDollSlot, string> = {
      ...existing.equipment,
    };
    if (params.equipment_patch) {
      for (const slot of Object.keys(params.equipment_patch) as PaperDollSlot[]) {
        const val = params.equipment_patch[slot];
        if (typeof val === "string") {
          mergedEquipment[slot] = val;
        }
      }
    }

    const updated: CharacterProfile = Object.freeze({
      ...existing,
      display_name: params.display_name ?? existing.display_name,
      display_class: params.display_class ?? existing.display_class,
      palette_id: params.palette_id ?? existing.palette_id,
      equipment: Object.freeze(mergedEquipment),
      cosmetic_revision: existing.cosmetic_revision + 1,
      updated_at: new Date().toISOString(),
    });
    this.profiles.set(params.bot_id, updated);
    return this.getBotCard(params.bot_id);
  }

  /**
   * Duty or underlying model change (`AT-32`):
   * Increments `duty_version` for subsequent tasks, forces `requires_capability_recheck = true`,
   * and NEVER expands existing `active_grant_ids`.
   */
  updateDutyOrModel(params: {
    readonly bot_id: string;
    readonly new_duty_text?: string;
    readonly new_model_id?: string;
  }): FourLayerBotCard {
    const profile = this.profiles.get(params.bot_id);
    const conn = this.connections.get(params.bot_id);
    if (!profile || !conn) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${params.bot_id}" not found.`,
      );
    }

    if (params.new_duty_text !== undefined) {
      const nextDuty = params.new_duty_text.trim();
      this.profiles.set(
        params.bot_id,
        Object.freeze({
          ...profile,
          duty_version: profile.duty_version + 1,
          duty_summary: nextDuty,
          recommended_class: inferDefaultClassFromDuty(nextDuty),
          updated_at: new Date().toISOString(),
        }),
      );
    }

    this.connections.set(
      params.bot_id,
      Object.freeze({
        ...conn,
        model_id: params.new_model_id ?? conn.model_id,
        // Existing grants never auto-expand; capability must be re-verified! (AT-32)
        requires_capability_recheck: true,
      }),
    );

    return this.getBotCard(params.bot_id);
  }

  /**
   * Optional AI portrait generation job (`G2-05`, `AT-26`, `AT-31`):
   * - Gracefully keeps preset sprites if external provider is disabled or errors out.
   * - If the user edited cosmetics (`cosmetic_revision` advanced) while generation ran,
   *   stores the generated portrait ONLY as a candidate without overwriting `active_asset_version_id`!
   */
  async runOptionalPortraitJob(params: {
    readonly bot_id: string;
    readonly user_authorized: boolean;
    readonly estimated_fee_display: string;
    readonly provider: PortraitProviderAdapter | null;
  }): Promise<{
    readonly job: CharacterGenerationJob | null;
    readonly card: FourLayerBotCard;
    readonly fallback_used: boolean;
  }> {
    const profileAtStart = this.profiles.get(params.bot_id);
    if (!profileAtStart) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${params.bot_id}" not found.`,
      );
    }

    if (!params.provider || !params.provider.enabled_in_deployment) {
      return {
        job: null,
        card: this.getBotCard(params.bot_id),
        fallback_used: true,
      };
    }

    if (!params.user_authorized) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "External portrait generation requires explicit user confirmation of provider, sanitized prompt, and fee.",
      );
    }

    const jobId = this.nextId("pjob");
    const sanitizedPrompt = sanitizeDutyForPortraitPrompt(
      profileAtStart.duty_summary,
    );
    const baseCosmeticRevision = profileAtStart.cosmetic_revision;

    try {
      const generated = await params.provider.generatePortrait(sanitizedPrompt);
      const asset: CharacterAssetVersion = Object.freeze({
        asset_version_id: this.nextId("asset"),
        bot_id: params.bot_id,
        resource_domain_id: profileAtStart.resource_domain_id,
        source: "ai_generated",
        provider_id: params.provider.provider_id,
        content_sha256: generated.content_sha256,
        sprite_size: 96,
        placement: "card_portrait",
        created_at: new Date().toISOString(),
      });

      const list = this.assetsByBot.get(params.bot_id) ?? [];
      list.push(asset);
      this.assetsByBot.set(params.bot_id, list);

      // Re-read current profile: NEVER overwrite if user made newer cosmetic edits in the meantime! (AT-26)
      const currentProfile = this.profiles.get(params.bot_id);
      if (
        currentProfile &&
        currentProfile.cosmetic_revision === baseCosmeticRevision
      ) {
        this.profiles.set(
          params.bot_id,
          Object.freeze({
            ...currentProfile,
            active_asset_version_id: asset.asset_version_id,
          }),
        );
      }

      const succeededJob: CharacterGenerationJob = Object.freeze({
        job_id: jobId,
        bot_id: params.bot_id,
        resource_domain_id: profileAtStart.resource_domain_id,
        sanitized_duty_prompt: sanitizedPrompt,
        base_cosmetic_revision: baseCosmeticRevision,
        provider_id: params.provider.provider_id,
        estimated_fee_display: params.estimated_fee_display,
        user_authorized: true,
        status: "succeeded",
        candidate_asset_version_id: asset.asset_version_id,
        failure_reason: null,
      });
      this.portraitJobs.set(jobId, succeededJob);
      return {
        job: succeededJob,
        card: this.getBotCard(params.bot_id),
        fallback_used: false,
      };
    } catch (err) {
      const failedJob: CharacterGenerationJob = Object.freeze({
        job_id: jobId,
        bot_id: params.bot_id,
        resource_domain_id: profileAtStart.resource_domain_id,
        sanitized_duty_prompt: sanitizedPrompt,
        base_cosmetic_revision: baseCosmeticRevision,
        provider_id: params.provider.provider_id,
        estimated_fee_display: params.estimated_fee_display,
        user_authorized: true,
        status: "failed",
        candidate_asset_version_id: null,
        failure_reason: err instanceof Error ? err.message : String(err),
      });
      this.portraitJobs.set(jobId, failedJob);
      return {
        job: failedJob,
        card: this.getBotCard(params.bot_id),
        fallback_used: true,
      };
    }
  }

  /**
   * Idempotent Summon Session (`G2-06`, `AT-27`, `AT-30`):
   * - Rapid 10x clicks or reconnects with the same `(owner_principal_id, idempotency_key)`
   *   produce at most ONE Bot and retain the exact draft.
   * - Never plays summoning success ceremony (`ready_for_ceremony` / `enlisted`) until
   *   BOTH `connection_verified` AND `minimal_task_verified` are true!
   */
  openOrResumeSummonSession(params: {
    readonly owner_principal_id: string;
    readonly resource_domain_id: string;
    readonly idempotency_key: string;
    readonly setup_session_id?: string | null;
    readonly duty_text: string;
    readonly display_name: string;
    readonly connector_id: string;
    readonly model_id: string;
  }): SummonSession {
    const compositeKey = `${params.owner_principal_id}::${params.idempotency_key}`;
    const existing = this.summonByIdempotency.get(compositeKey);
    if (existing) {
      return existing;
    }

    const card = this.createCharacterWithConnection({
      owner_principal_id: params.owner_principal_id,
      resource_domain_id: params.resource_domain_id,
      duty_text: params.duty_text,
      display_name: params.display_name,
      connection: {
        connection_id: this.nextId("conn"),
        connector_id: params.connector_id,
        model_id: params.model_id,
        execution_location_label: "这台电脑",
        billing_summary: "用户自有订阅",
        active_grant_ids: [],
      },
    });

    const session: SummonSession = Object.freeze({
      summon_session_id: this.nextId("summon"),
      idempotency_key: params.idempotency_key,
      owner_principal_id: params.owner_principal_id,
      setup_session_id: params.setup_session_id ?? null,
      bot_id: card.bot_id,
      draft_profile: card.profile,
      connection_verified: false,
      minimal_task_verified: false,
      status: "awaiting_connection",
      ceremony_duration_ms: 1_500,
      skippable_from_frame_one: true,
    });

    this.summonByIdempotency.set(compositeKey, session);
    this.summonById.set(session.summon_session_id, session);
    return session;
  }

  recordSummonVerification(params: {
    readonly summon_session_id: string;
    readonly connection_verified: boolean;
    readonly minimal_task_verified: boolean;
  }): SummonSession {
    const session = this.summonById.get(params.summon_session_id);
    if (!session) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `SummonSession "${params.summon_session_id}" not found.`,
      );
    }

    const canEnlist =
      params.connection_verified && params.minimal_task_verified;
    const updated: SummonSession = Object.freeze({
      ...session,
      connection_verified: params.connection_verified,
      minimal_task_verified: params.minimal_task_verified,
      status: canEnlist ? "enlisted" : "awaiting_connection",
    });

    this.summonById.set(session.summon_session_id, updated);
    this.summonByIdempotency.set(
      `${session.owner_principal_id}::${session.idempotency_key}`,
      updated,
    );
    return updated;
  }

  getTotalCreatedBotCount(): number {
    return this.profiles.size;
  }

  /**
   * Pure replay descriptor from character card ("重看入队演出", `AT-27`):
   * Creates 0 new Bots and triggers 0 model calls.
   */
  buildCeremonyReplayDescriptor(botId: string): {
    readonly bot_id: string;
    readonly creates_new_bot: false;
    readonly invokes_model: false;
    readonly duration_ms: number;
    readonly skippable_from_frame_one: true;
  } {
    if (!this.profiles.has(botId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Bot "${botId}" not found.`,
      );
    }
    return Object.freeze({
      bot_id: botId,
      creates_new_bot: false,
      invokes_model: false,
      duration_ms: 1_500,
      skippable_from_frame_one: true,
    });
  }
}
