import { describe, expect, it } from "vitest";
import { REWARDS_PACKAGE, RewardLedgerEngine } from "../src/index.js";

describe("@botcamp/rewards idempotent ledger, 0-XP bystanders, milestone unlocks & acceptance revocation (AT-29, AT-32)", () => {
  it("exposes frozen universal package boundary", () => {
    expect(REWARDS_PACKAGE.name).toBe("@botcamp/rewards");
    expect(REWARDS_PACKAGE.runtimeTarget).toBe("universal");
  });

  it("credits +10 XP once to verified contributors, 0 XP to bystanders, 0 duplicate XP on 10x replays/rework, and reverses cleanly on revocation (AT-29, AT-32)", () => {
    const ledger = new RewardLedgerEngine();

    // Root 1: Mage, Knight, Ranger contributed; Bystander Bot D did NOT contribute
    for (let replay = 0; replay < 10; replay += 1) {
      ledger.settleAcceptedRootTask({
        reward_root_id: "root_task_1",
        acceptance_id: "acc_1",
        acceptance_version: 1,
        candidate_squad_bot_ids: [
          "bot_mage",
          "bot_knight",
          "bot_ranger",
          "bot_bystander_d",
        ],
        verified_contributor_bot_ids: ["bot_mage", "bot_knight", "bot_ranger"],
      });
    }

    // Rework task sharing the same `reward_root_id` ("把第二段改短") accepted at version 2 MUST NOT award a second +10 XP!
    const reworkEntries = ledger.settleAcceptedRootTask({
      reward_root_id: "root_task_1",
      acceptance_id: "acc_rework_2",
      acceptance_version: 2,
      candidate_squad_bot_ids: ["bot_mage", "bot_knight", "bot_ranger"],
      verified_contributor_bot_ids: ["bot_mage", "bot_knight", "bot_ranger"],
    });
    expect(reworkEntries.length).toBe(0);

    expect(ledger.getBotRewardSummary("bot_mage").net_xp).toBe(10);
    expect(ledger.getBotRewardSummary("bot_knight").net_xp).toBe(10);
    expect(ledger.getBotRewardSummary("bot_ranger").net_xp).toBe(10);
    expect(ledger.getBotRewardSummary("bot_bystander_d").net_xp).toBe(0);
    expect(ledger.getBotRewardSummary("bot_mage").unlocked_rewards).toEqual([
      "milestone_campfire_badge",
    ]);

    // Complete 4 more distinct roots (total 5) -> unlocks milestone_squad_banner!
    for (let r = 2; r <= 5; r += 1) {
      ledger.settleAcceptedRootTask({
        reward_root_id: `root_task_${String(r)}`,
        acceptance_id: `acc_${String(r)}`,
        acceptance_version: 1,
        candidate_squad_bot_ids: ["bot_mage"],
        verified_contributor_bot_ids: ["bot_mage"],
      });
    }
    const atFive = ledger.getBotRewardSummary("bot_mage");
    expect(atFive.net_xp).toBe(50);
    expect(atFive.unlocked_rewards).toContain("milestone_squad_banner");

    // Revoke acceptance of root_task_5 -> appends reversal entry, drops XP to 40, revokes squad_banner! (AT-32)
    const reversals = ledger.revokeRootTaskAcceptance({
      reward_root_id: "root_task_5",
      revocation_acceptance_version: 2,
      revocation_id: "rev_5",
    });
    expect(reversals.length).toBe(1);
    expect(reversals[0]?.entry_type).toBe("reversal");
    expect(reversals[0]?.xp_delta).toBe(-10);

    const afterRevoke = ledger.getBotRewardSummary("bot_mage");
    expect(afterRevoke.net_xp).toBe(40);
    expect(afterRevoke.unlocked_rewards).not.toContain("milestone_squad_banner");

    // Replaying the old stale acceptance_version=1 event after revocation MUST NOT re-credit XP! (AT-32)
    const staleReplay = ledger.settleAcceptedRootTask({
      reward_root_id: "root_task_5",
      acceptance_id: "acc_5",
      acceptance_version: 1,
      candidate_squad_bot_ids: ["bot_mage"],
      verified_contributor_bot_ids: ["bot_mage"],
    });
    expect(staleReplay.length).toBe(0);
    expect(ledger.getBotRewardSummary("bot_mage").net_xp).toBe(40);

    // Safe share card omits private task titles, file previews, and org names
    const shareCard = ledger.buildSafeShareCard({
      card_title: "小队首次冒险纪念",
      selected_bot_names: ["艾琳"],
      unlocked_badges: ["milestone_campfire_badge"],
    });
    expect(shareCard.includes_private_task_titles).toBe(false);
    expect(shareCard.includes_private_file_previews).toBe(false);
    expect(shareCard.includes_organization_name).toBe(false);
  });
});
