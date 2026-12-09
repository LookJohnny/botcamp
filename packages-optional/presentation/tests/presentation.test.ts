import { describe, expect, it } from "vitest";
import {
  BattlePresentationProjector,
  PRESENTATION_PACKAGE,
} from "../src/index.js";

describe("@botcamp/presentation anti-fake-progress, opaque connectors & offline dimming (AT-28, AT-30)", () => {
  it("exposes frozen universal package boundary", () => {
    expect(PRESENTATION_PACKAGE.name).toBe("@botcamp/presentation");
    expect(PRESENTATION_PACKAGE.runtimeTarget).toBe("universal");
  });

  it("never renders percentage/Boss HP bar, keeps opaque connectors generic, rejects chat completion claims, and dims on outcome_unknown (AT-28)", () => {
    const projector = new BattlePresentationProjector();

    projector.defineOrUpdateCheckpoints({
      task_id: "task_battle_1",
      checkpoint_ids: ["cp_spec", "cp_impl", "cp_test"],
    });
    projector.markCheckpointStatus({
      task_id: "task_battle_1",
      checkpoint_id: "cp_spec",
      passed: true,
    });

    // Plan expansion increments checkpoint_version and records added_checkpoint_ids
    const expanded = projector.defineOrUpdateCheckpoints({
      task_id: "task_battle_1",
      checkpoint_ids: ["cp_spec", "cp_impl", "cp_test", "cp_expired_code"],
    });
    expect(expanded.checkpoint_version).toBe(2);
    expect(expanded.added_checkpoint_ids).toEqual(["cp_expired_code"]);
    expect(expanded.passed_count).toBe(1);
    expect(expanded.total_count).toBe(4);

    // Opaque connector running event -> generic_opaque_execution = true, 0 fake tool logs
    projector.projectVerifiedBusinessEvent({
      source_business_event_id: "bevt_1",
      resource_domain_id: "dom_squad",
      task_id: "task_battle_1",
      task_version: 1,
      bot_id: "bot_knight",
      authoritative_state: "running",
      is_opaque_connector: true,
      occurred_at: "2026-12-04T09:00:00.000Z",
    });

    const cardRunning = projector.getTaskBattleCard("task_battle_1");
    expect(cardRunning?.show_boss_hp_bar).toBe(false);
    expect(cardRunning?.percentage_progress).toBeNull();
    expect(cardRunning?.actors[0]?.generic_opaque_execution).toBe(true);
    expect(cardRunning?.actors[0]?.fabricated_tool_logs).toEqual([]);

    // Agent claiming "我已经全部改好并通过测试了" in chat MUST NOT trigger victory!
    expect(
      projector.observeUnverifiedAgentChatMessage(
        "task_battle_1",
        "我已经全部改好并通过测试了",
      ),
    ).toBeNull();
    expect(projector.getTaskBattleCard("task_battle_1")?.authoritative_state).toBe(
      "running",
    );

    // Disconnect / outcome_unknown dims scene and halts attack
    projector.projectVerifiedBusinessEvent({
      source_business_event_id: "bevt_2",
      resource_domain_id: "dom_squad",
      task_id: "task_battle_1",
      task_version: 2,
      bot_id: "bot_knight",
      authoritative_state: "outcome_unknown",
      occurred_at: "2026-12-04T09:01:00.000Z",
    });
    const cardUnknown = projector.getTaskBattleCard("task_battle_1");
    expect(cardUnknown?.scene_dimmed).toBe(true);
    expect(cardUnknown?.actors[0]?.action).toBe("blocked");

    // Stale lower task_version event is ignored monotonically
    const stale = projector.projectVerifiedBusinessEvent({
      source_business_event_id: "bevt_stale",
      resource_domain_id: "dom_squad",
      task_id: "task_battle_1",
      task_version: 1,
      bot_id: "bot_knight",
      authoritative_state: "running",
      occurred_at: "2026-12-04T09:00:30.000Z",
    });
    expect(stale.deduplicatedOrStale).toBe(true);
  });
});
