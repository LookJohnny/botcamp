import { describe, expect, it } from "vitest";
import {
  CHARACTERS_PACKAGE,
  CharacterAndSummonManager,
  inferDefaultClassFromDuty,
} from "../src/index.js";

describe("@botcamp/characters duty->class, four-layer decoupling, portrait fallback & idempotent summon (AT-25, AT-26, AT-27, AT-31, AT-32)", () => {
  it("exposes frozen universal package boundary", () => {
    expect(CHARACTERS_PACKAGE.name).toBe("@botcamp/characters");
    expect(CHARACTERS_PACKAGE.runtimeTarget).toBe("universal");
  });

  it("maps engineering/testing/planning duties accurately, allows class override, and keeps Connection & Grants untouched on cosmetic edits (AT-25)", () => {
    expect(inferDefaultClassFromDuty("负责后端接口开发与 Bug 修复")).toBe("knight");
    expect(inferDefaultClassFromDuty("负责自动化回归测试")).toBe("ranger");
    expect(inferDefaultClassFromDuty("负责产品需求拆解与排期")).toBe("mage");

    const mgr = new CharacterAndSummonManager();
    const card = mgr.createCharacterWithConnection({
      owner_principal_id: "pr_u1",
      resource_domain_id: "dom_u1",
      duty_text: "负责后端接口开发与 Bug 修复",
      display_name: "Arthur",
      connection: {
        connection_id: "conn_stable_01",
        connector_id: "oar-codex-local",
        model_id: "gpt-5-codex",
        execution_location_label: "这台电脑",
        billing_summary: "用户自有订阅",
        active_grant_ids: ["grant_src_read"],
      },
    });
    expect(card.profile.recommended_class).toBe("knight");

    // Override engineer display_class to mage + swap outfit & nickname -> Connection/model/grants unchanged!
    const restyled = mgr.updateCosmetics({
      bot_id: card.bot_id,
      display_name: "Merlin-Backend",
      display_class: "mage",
      palette_id: "arcane-purple",
      equipment_patch: { main_hand: "starlight_wand" },
    });
    expect(restyled.profile.display_class).toBe("mage");
    expect(restyled.connection.connection_id).toBe("conn_stable_01");
    expect(restyled.connection.model_id).toBe("gpt-5-codex");
    expect(restyled.connection.active_grant_ids).toEqual(["grant_src_read"]);
    expect(restyled.duty_version).toBe(1);

    // Changing duty or model increments duty_version and flags capability recheck without expanding grants (AT-32)
    const updatedDuty = mgr.updateDutyOrModel({
      bot_id: card.bot_id,
      new_duty_text: "负责全链路安全回归测试",
      new_model_id: "claude-4-sonnet",
    });
    expect(updatedDuty.duty_version).toBe(2);
    expect(updatedDuty.connection.requires_capability_recheck).toBe(true);
    expect(updatedDuty.connection.active_grant_ids).toEqual(["grant_src_read"]);
  });

  it("handles disabled/503 portrait services gracefully and never overwrites concurrent user cosmetic edits when async portrait finishes (AT-26, AT-31)", async () => {
    const mgr = new CharacterAndSummonManager();
    const card = mgr.createCharacterWithConnection({
      owner_principal_id: "pr_u1",
      resource_domain_id: "dom_u1",
      duty_text: "负责前端性能优化 /Users/secret/repo",
      display_name: "Lyra",
      connection: {
        connection_id: "conn_02",
        connector_id: "oar-claude-local",
        model_id: "claude-code",
        execution_location_label: "这台电脑",
        billing_summary: "私有配置",
        active_grant_ids: [],
      },
    });
    const initialAssetId = card.profile.active_asset_version_id;

    // 1. Private deployment with external portrait provider disabled -> preset sprite works with zero error (AT-31)
    const privateRes = await mgr.runOptionalPortraitJob({
      bot_id: card.bot_id,
      user_authorized: false,
      estimated_fee_display: "0",
      provider: {
        provider_id: "disabled-provider",
        enabled_in_deployment: false,
        generatePortrait: async () => {
          await Promise.resolve();
          return { content_sha256: "unused" };
        },
      },
    });
    expect(privateRes.fallback_used).toBe(true);
    expect(privateRes.card.profile.active_asset_version_id).toBe(initialAssetId);

    // 2. Provider 503 failure -> keeps preset character without blocking (AT-26)
    const failedRes = await mgr.runOptionalPortraitJob({
      bot_id: card.bot_id,
      user_authorized: true,
      estimated_fee_display: "¥0.20",
      provider: {
        provider_id: "cloud-img",
        enabled_in_deployment: true,
        generatePortrait: async () => {
          await Promise.resolve();
          throw new Error("503 Service Unavailable");
        },
      },
    });
    expect(failedRes.fallback_used).toBe(true);
    expect(failedRes.job?.status).toBe("failed");
    expect(failedRes.job?.sanitized_duty_prompt).not.toContain("/Users/secret/repo");

    // 3. User edits cosmetics WHILE portrait job is running -> async result saved as candidate ONLY, never overwrites! (AT-26)
    const concurrentRes = await mgr.runOptionalPortraitJob({
      bot_id: card.bot_id,
      user_authorized: true,
      estimated_fee_display: "¥0.20",
      provider: {
        provider_id: "cloud-img",
        enabled_in_deployment: true,
        generatePortrait: async () => {
          mgr.updateCosmetics({
            bot_id: card.bot_id,
            palette_id: "forest-emerald",
          });
          await Promise.resolve();
          return { content_sha256: "sha_ai_portrait_candidate" };
        },
      },
    });
    expect(concurrentRes.job?.status).toBe("succeeded");
    expect(concurrentRes.card.profile.palette_id).toBe("forest-emerald");
    // Active asset stayed on initialAssetId because user edited cosmetics mid-flight!
    expect(concurrentRes.card.profile.active_asset_version_id).toBe(
      initialAssetId,
    );
    expect(concurrentRes.card.candidate_asset_versions.length).toBe(2);
  });

  it("creates at most 1 Bot across 10 rapid summon clicks, blocks ceremony until verified, and replays ceremony with 0 new Bots (AT-27)", () => {
    const mgr = new CharacterAndSummonManager();
    let lastSession = mgr.openOrResumeSummonSession({
      owner_principal_id: "pr_u1",
      resource_domain_id: "dom_u1",
      idempotency_key: "idem_summon_elin_01",
      duty_text: "负责回归测试",
      display_name: "艾琳",
      connector_id: "oar-claude-local",
      model_id: "claude-code",
    });

    for (let i = 0; i < 10; i += 1) {
      lastSession = mgr.openOrResumeSummonSession({
        owner_principal_id: "pr_u1",
        resource_domain_id: "dom_u1",
        idempotency_key: "idem_summon_elin_01",
        duty_text: "负责回归测试",
        display_name: "艾琳",
        connector_id: "oar-claude-local",
        model_id: "claude-code",
      });
    }

    expect(mgr.getTotalCreatedBotCount()).toBe(1);
    expect(lastSession.status).toBe("awaiting_connection");
    expect(lastSession.skippable_from_frame_one).toBe(true);
    expect(lastSession.ceremony_duration_ms).toBeGreaterThanOrEqual(1_000);
    expect(lastSession.ceremony_duration_ms).toBeLessThanOrEqual(2_000);

    // Partial check does NOT enlist or play success ceremony
    const unverified = mgr.recordSummonVerification({
      summon_session_id: lastSession.summon_session_id,
      connection_verified: true,
      minimal_task_verified: false,
    });
    expect(unverified.status).toBe("awaiting_connection");

    // Both connection & minimal task verified -> enlisted!
    const enlisted = mgr.recordSummonVerification({
      summon_session_id: lastSession.summon_session_id,
      connection_verified: true,
      minimal_task_verified: true,
    });
    expect(enlisted.status).toBe("enlisted");

    // Replaying ceremony from character card creates 0 new bots and invokes 0 models
    const replay = mgr.buildCeremonyReplayDescriptor(enlisted.bot_id);
    expect(replay.creates_new_bot).toBe(false);
    expect(replay.invokes_model).toBe(false);
    expect(mgr.getTotalCreatedBotCount()).toBe(1);
  });
});
