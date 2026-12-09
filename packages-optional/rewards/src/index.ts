import {
  DEFAULT_P0_REWARD_POLICY,
  definePackageBoundary,
  type RewardKind,
  type RewardLedgerEntry,
  type RewardPolicy,
} from "@botcamp/contracts";

export const REWARDS_PACKAGE = definePackageBoundary({
  name: "@botcamp/rewards",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "frozen",
  responsibility:
    "Server-authoritative RewardPolicy and idempotent RewardLedger accounting with reversal/correction entries and safe achievement sharing.",
});

export interface BotRewardSummary {
  readonly bot_id: string;
  readonly net_xp: number;
  readonly active_accepted_root_count: number;
  readonly unlocked_rewards: readonly Exclude<RewardKind, "root_task_xp">[];
}

export interface SafeShareableAchievementCard {
  readonly card_title: string;
  readonly selected_bot_names: readonly string[];
  readonly unlocked_badges: readonly string[];
  readonly includes_private_task_titles: false;
  readonly includes_private_file_previews: false;
  readonly includes_organization_name: false;
}

/**
 * Server-Authoritative Idempotent Reward Ledger Engine (Chapter 17.5, G3-08, AT-29, AT-32):
 * - Enforces `UNIQUE (reward_root_id, recipient_bot_id, reward_kind)` for initial grants.
 * - Rework tasks sharing `reward_root_id`, duplicate "View Reward" clicks, cross-device logins,
 *   and replayed acceptance events NEVER double-credit XP (`duplicate_rate = 0`).
 * - Bystander bots without verified contributions receive `0 XP`.
 * - Revoking acceptance appends an idempotent negative `reversal` entry (`correction_of_entry_id`),
 *   recomputes net XP & milestone unlocks (1 / 5 / 20), and blocks stale acceptance event replays!
 */
export class RewardLedgerEngine {
  private readonly policy: RewardPolicy;
  private readonly entries: RewardLedgerEntry[] = [];
  private readonly claimKeys = new Set<string>();
  private readonly initialGrantIndex = new Map<string, RewardLedgerEntry>();
  private readonly authoritativeRootState = new Map<
    string,
    {
      accepted: boolean;
      latestAcceptanceVersion: number;
    }
  >();
  private serial = 1;

  constructor(policy: RewardPolicy = DEFAULT_P0_REWARD_POLICY) {
    this.policy = policy;
  }

  private nextEntryId(): string {
    return `rled_${String(this.serial++)}`;
  }

  settleAcceptedRootTask(params: {
    readonly reward_root_id: string;
    readonly acceptance_id: string;
    readonly acceptance_version: number;
    readonly candidate_squad_bot_ids: readonly string[];
    readonly verified_contributor_bot_ids: readonly string[];
    readonly recorded_at?: string;
  }): readonly RewardLedgerEntry[] {
    const authState = this.authoritativeRootState.get(params.reward_root_id);

    // Reject stale/out-of-order acceptance events older than or equal to a revoked/newer version! (AT-32)
    if (
      authState &&
      params.acceptance_version <= authState.latestAcceptanceVersion
    ) {
      return [];
    }

    this.authoritativeRootState.set(params.reward_root_id, {
      accepted: true,
      latestAcceptanceVersion: params.acceptance_version,
    });

    const verifiedSet = new Set(params.verified_contributor_bot_ids);
    const newlyAppended: RewardLedgerEntry[] = [];
    const nowIso = params.recorded_at ?? new Date().toISOString();

    for (const botId of params.candidate_squad_bot_ids) {
      // Bystander bots without verified artifact/checkpoint evidence receive 0 XP! (AT-29)
      if (!verifiedSet.has(botId)) {
        continue;
      }

      const uniqueGrantSlot = `${params.reward_root_id}::${botId}::root_task_xp`;
      const existingInitial = this.initialGrantIndex.get(uniqueGrantSlot);

      if (!existingInitial) {
        const claimKey = `grant::${uniqueGrantSlot}`;
        if (!this.claimKeys.has(claimKey)) {
          const entry: RewardLedgerEntry = Object.freeze({
            entry_id: this.nextEntryId(),
            entry_type: "grant",
            claim_key: claimKey,
            reward_root_id: params.reward_root_id,
            recipient_bot_id: botId,
            reward_kind: "root_task_xp",
            rule_version: this.policy.rule_version,
            acceptance_id: params.acceptance_id,
            acceptance_version: params.acceptance_version,
            xp_delta: this.policy.xp_per_accepted_root_task,
            correction_of_entry_id: null,
            recorded_at: nowIso,
          });
          this.entries.push(entry);
          this.claimKeys.add(claimKey);
          this.initialGrantIndex.set(uniqueGrantSlot, entry);
          newlyAppended.push(entry);
        }
      } else if (this.getNetXpForRootAndBot(params.reward_root_id, botId) === 0) {
        // Previously revoked root task was genuinely re-accepted at a strictly higher acceptance_version
        const restoreKey = `restore::${uniqueGrantSlot}::v${String(params.acceptance_version)}`;
        if (!this.claimKeys.has(restoreKey)) {
          const entry: RewardLedgerEntry = Object.freeze({
            entry_id: this.nextEntryId(),
            entry_type: "grant",
            claim_key: restoreKey,
            reward_root_id: params.reward_root_id,
            recipient_bot_id: botId,
            reward_kind: "root_task_xp",
            rule_version: this.policy.rule_version,
            acceptance_id: params.acceptance_id,
            acceptance_version: params.acceptance_version,
            xp_delta: this.policy.xp_per_accepted_root_task,
            correction_of_entry_id: existingInitial.entry_id,
            recorded_at: nowIso,
          });
          this.entries.push(entry);
          this.claimKeys.add(restoreKey);
          newlyAppended.push(entry);
        }
      }
    }

    return Object.freeze(newlyAppended);
  }

  /**
   * Appends idempotent negative reversal entries when task acceptance is revoked (`AT-32`).
   * Never deletes historical rows; preserves full audit trail and recalculates unlocks!
   */
  revokeRootTaskAcceptance(params: {
    readonly reward_root_id: string;
    readonly revocation_acceptance_version: number;
    readonly revocation_id: string;
    readonly recorded_at?: string;
  }): readonly RewardLedgerEntry[] {
    const prev = this.authoritativeRootState.get(params.reward_root_id);
    const effectiveVersion = Math.max(
      params.revocation_acceptance_version,
      (prev?.latestAcceptanceVersion ?? 0) + 1,
    );

    this.authoritativeRootState.set(params.reward_root_id, {
      accepted: false,
      latestAcceptanceVersion: effectiveVersion,
    });

    const reversals: RewardLedgerEntry[] = [];
    const nowIso = params.recorded_at ?? new Date().toISOString();

    const botsInRoot = new Set<string>();
    for (const e of this.entries) {
      if (e.reward_root_id === params.reward_root_id) {
        botsInRoot.add(e.recipient_bot_id);
      }
    }

    for (const botId of botsInRoot) {
      const currentNet = this.getNetXpForRootAndBot(params.reward_root_id, botId);
      if (currentNet <= 0) {
        continue;
      }

      const claimKey = `reversal::${params.reward_root_id}::${botId}::v${String(effectiveVersion)}`;
      if (this.claimKeys.has(claimKey)) {
        continue;
      }

      const orig = this.initialGrantIndex.get(
        `${params.reward_root_id}::${botId}::root_task_xp`,
      );
      const reversalEntry: RewardLedgerEntry = Object.freeze({
        entry_id: this.nextEntryId(),
        entry_type: "reversal",
        claim_key: claimKey,
        reward_root_id: params.reward_root_id,
        recipient_bot_id: botId,
        reward_kind: "root_task_xp",
        rule_version: this.policy.rule_version,
        acceptance_id: params.revocation_id,
        acceptance_version: effectiveVersion,
        xp_delta: -currentNet,
        correction_of_entry_id: orig?.entry_id ?? null,
        recorded_at: nowIso,
      });

      this.entries.push(reversalEntry);
      this.claimKeys.add(claimKey);
      reversals.push(reversalEntry);
    }

    return Object.freeze(reversals);
  }

  private getNetXpForRootAndBot(rewardRootId: string, botId: string): number {
    let sum = 0;
    for (const e of this.entries) {
      if (
        e.reward_root_id === rewardRootId &&
        e.recipient_bot_id === botId &&
        e.reward_kind === "root_task_xp"
      ) {
        sum += e.xp_delta;
      }
    }
    return sum;
  }

  getBotRewardSummary(botId: string): BotRewardSummary {
    let netXp = 0;
    const xpByRoot = new Map<string, number>();

    for (const e of this.entries) {
      if (e.recipient_bot_id !== botId) continue;
      netXp += e.xp_delta;
      xpByRoot.set(
        e.reward_root_id,
        (xpByRoot.get(e.reward_root_id) ?? 0) + e.xp_delta,
      );
    }

    let activeRoots = 0;
    for (const rootNet of xpByRoot.values()) {
      if (rootNet > 0) {
        activeRoots += 1;
      }
    }

    const unlocked: Exclude<RewardKind, "root_task_xp">[] = [];
    if (activeRoots >= this.policy.badge_threshold_roots) {
      unlocked.push("milestone_campfire_badge");
    }
    if (activeRoots >= this.policy.banner_threshold_roots) {
      unlocked.push("milestone_squad_banner");
    }
    if (activeRoots >= this.policy.tent_palette_threshold_roots) {
      unlocked.push("milestone_tent_palette");
    }

    return Object.freeze({
      bot_id: botId,
      net_xp: netXp,
      active_accepted_root_count: activeRoots,
      unlocked_rewards: Object.freeze(unlocked),
    });
  }

  getAllLedgerEntries(): readonly RewardLedgerEntry[] {
    return Object.freeze([...this.entries]);
  }

  /**
   * Builds a sanitized public/shareable achievement card (`G3-08`):
   * Never leaks private task names, file thumbnails, or organization names.
   */
  buildSafeShareCard(params: {
    readonly card_title: string;
    readonly selected_bot_names: readonly string[];
    readonly unlocked_badges: readonly string[];
  }): SafeShareableAchievementCard {
    return Object.freeze({
      card_title: params.card_title,
      selected_bot_names: Object.freeze([...params.selected_bot_names]),
      unlocked_badges: Object.freeze([...params.unlocked_badges]),
      includes_private_task_titles: false,
      includes_private_file_previews: false,
      includes_organization_name: false,
    });
  }
}
