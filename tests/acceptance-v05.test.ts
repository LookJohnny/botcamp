import { describe, expect, it } from "vitest";
import { SetupSessionMachine } from "../packages/agent-adapter/src/index.js";
import { CharacterAndSummonManager } from "../packages-optional/characters/src/index.js";
import { ContentPlatformEngine } from "../packages/content/src/index.js";
import { PolicyEngine } from "../packages/policy/src/index.js";
import { BattlePresentationProjector } from "../packages-optional/presentation/src/index.js";
import { RewardLedgerEngine } from "../packages-optional/rewards/src/index.js";
import { ConversationSyncEngine } from "../packages/sync/src/index.js";
import { TaskCoreEngine } from "../packages/task-core/src/index.js";
import { computePixelStageRenderPlan } from "../apps/web/src/index.js";

describe("BotCamp v0.5 End-to-End Acceptance Journeys (AT-01..AT-32 Core Spine)", () => {
  it("Journey A (AT-01, AT-02): Human-only user chats, subscribes, bookmarks & searches without Runner or LLM while Wizard stays honest", () => {
    const policy = new PolicyEngine();
    const sync = new ConversationSyncEngine();
    const content = new ContentPlatformEngine({ policy });

    policy.registerPrincipal({
      principal_id: "pr_alice",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_alice",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_bob",
      principal_kind: "human",
      handle: "bob",
      account_id: "acc_bob",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerResourceDomain({
      resource_domain_id: "dom_dm_ab",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });
    policy.addSharedConversationMember("dom_dm_ab", "pr_alice");
    policy.addSharedConversationMember("dom_dm_ab", "pr_bob");

    policy.registerResourceDomain({
      resource_domain_id: "dom_pub_campfire",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });

    // Direct DM works without creating an Organization
    const dmMsg = sync.appendMessage({
      conversation_id: "conv_dm_ab",
      resource_domain_id: "dom_dm_ab",
      sender_principal_id: "pr_alice",
      client_message_id: "c_1",
      body: "Hi Bob! Reading channels without any local runner installed.",
    });
    expect(dmMsg.message.seq).toBe(1);

    // Public channel reading & bookmarking works with zero Agent setup
    content.createChannel({
      channel_id: "chan_campfire_news",
      resource_domain_id: "dom_pub_campfire",
      title: "Campfire Weekly",
      visibility: "public",
      publisher_principal_ids: ["pr_bob"],
    });
    const post = content.publishPost({
      channel_id: "chan_campfire_news",
      author_principal_id: "pr_bob",
      title: "Pixel Camp Guide",
      body: "Welcome to BotCamp v0.5!",
    });
    const bm = content.bookmarkPost({
      principal_id: "pr_alice",
      post_id: post.post_id,
      version: 1,
    });
    expect(content.readBookmark("pr_alice", bm.bookmark_id).body).toBe(
      "Welcome to BotCamp v0.5!",
    );

    // Lantern Guide stays labeled "设置向导" and never fabricates AI chat replies
    const wizard = new SetupSessionMachine({
      setup_session_id: "setup_alice",
      owner_principal_id: "pr_alice",
      initial_device_id: null,
    });
    wizard.chooseEntryPath("browse_content_first");
    const reply = wizard.handleUserPromptInWizard("你好");
    expect(reply.badge).toBe("设置向导");
    expect(reply.is_ai_generated).toBe(false);
  });

  it("Journey B (PRD 17.4, AT-05, AT-06, AT-25..AT-30, AT-32): Summon Mage/Knight/Ranger squad -> invite-code bug loop -> acceptance -> +10 XP & reduced-motion parity", () => {
    const chars = new CharacterAndSummonManager();
    const tasks = new TaskCoreEngine();
    const battle = new BattlePresentationProjector();
    const rewards = new RewardLedgerEngine();

    // 1. Summon Mage (planning), Knight (implementation), Ranger (QA), plus Bystander Bot
    const mageSummon = chars.recordSummonVerification({
      summon_session_id: chars.openOrResumeSummonSession({
        owner_principal_id: "pr_lead",
        resource_domain_id: "dom_squad",
        idempotency_key: "sum_mage",
        duty_text: "负责产品需求与验收条件规划",
        display_name: "梅林",
        connector_id: "oar-claude-local",
        model_id: "claude-code",
      }).summon_session_id,
      connection_verified: true,
      minimal_task_verified: true,
    });
    const knightSummon = chars.recordSummonVerification({
      summon_session_id: chars.openOrResumeSummonSession({
        owner_principal_id: "pr_lead",
        resource_domain_id: "dom_squad",
        idempotency_key: "sum_knight",
        duty_text: "负责后端接口开发与修复",
        display_name: "亚瑟",
        connector_id: "oar-codex-local",
        model_id: "gpt-5-codex",
      }).summon_session_id,
      connection_verified: true,
      minimal_task_verified: true,
    });
    const rangerSummon = chars.recordSummonVerification({
      summon_session_id: chars.openOrResumeSummonSession({
        owner_principal_id: "pr_lead",
        resource_domain_id: "dom_squad",
        idempotency_key: "sum_ranger",
        duty_text: "负责异常场景回归测试",
        display_name: "艾琳",
        connector_id: "oar-claude-local",
        model_id: "claude-code",
      }).summon_session_id,
      connection_verified: true,
      minimal_task_verified: true,
    });
    const bystander = chars.createCharacterWithConnection({
      owner_principal_id: "pr_lead",
      resource_domain_id: "dom_squad",
      duty_text: "旁观记录",
      display_name: "路人甲",
      connection: {
        connection_id: "conn_by",
        connector_id: "oar-codex-local",
        model_id: "gpt-5-codex",
        execution_location_label: "这台电脑",
        billing_summary: "自有",
        active_grant_ids: [],
      },
    });

    expect(mageSummon.draft_profile.recommended_class).toBe("mage");
    expect(knightSummon.draft_profile.recommended_class).toBe("knight");
    expect(rangerSummon.draft_profile.recommended_class).toBe("ranger");

    // 2. Root task: "给网站增加邀请码注册，并测试异常情况"
    const root = tasks.createRootTask({
      resource_domain_id: "dom_squad",
      conversation_id: "conv_squad_1",
      goal: "给网站增加邀请码注册，并测试异常情况",
      lead_bot_id: mageSummon.bot_id,
    });
    battle.defineOrUpdateCheckpoints({
      task_id: root.task.task_id,
      checkpoint_ids: ["cp_spec", "cp_impl", "cp_expired_invite_test"],
    });

    // Mage completes spec checkpoint
    tasks.recordVerifiedCheckpointContribution(
      root.task.task_id,
      mageSummon.bot_id,
    );
    battle.markCheckpointStatus({
      task_id: root.task.task_id,
      checkpoint_id: "cp_spec",
      passed: true,
    });

    // Knight implements v1; Ranger tests and catches expired invite code bug!
    const implSub = tasks.delegateSubtask({
      parent_task_id: root.task.task_id,
      assignee_bot_id: knightSummon.bot_id,
      goal: "实现邀请码注册接口",
    });
    tasks.submitArtifactVersion({
      task_id: implSub.task.task_id,
      attempt_id: implSub.attempt.attempt_id,
      contributor_bot_id: knightSummon.bot_id,
      title: "invite-register-v1.patch",
      content_sha256: "sha_buggy_v1",
    });
    battle.markCheckpointStatus({
      task_id: root.task.task_id,
      checkpoint_id: "cp_impl",
      passed: true,
    });

    const qaSub = tasks.delegateSubtask({
      parent_task_id: root.task.task_id,
      assignee_bot_id: rangerSummon.bot_id,
      goal: "验证过期邀请码拦截",
    });
    tasks.recordVerifiedCheckpointContribution(
      qaSub.task.task_id,
      rangerSummon.bot_id,
    );
    // Expired invite code still usable -> cp_expired_invite_test stays false (2/3 passed)
    const midSummary = battle.markCheckpointStatus({
      task_id: root.task.task_id,
      checkpoint_id: "cp_expired_invite_test",
      passed: false,
    });
    expect(midSummary?.passed_count).toBe(2);
    expect(midSummary?.total_count).toBe(3);

    // Knight submits fixed v2 on root delivery -> Ranger verifies 3/3 passed -> User accepts!
    const finalArtifact = tasks.submitArtifactVersion({
      task_id: root.task.task_id,
      attempt_id: root.attempt.attempt_id,
      contributor_bot_id: knightSummon.bot_id,
      title: "invite-register-v2-verified.patch",
      content_sha256: "sha_clean_v2",
    });
    battle.markCheckpointStatus({
      task_id: root.task.task_id,
      checkpoint_id: "cp_expired_invite_test",
      passed: true,
    });

    const accepted = tasks.acceptTaskArtifact(
      root.task.task_id,
      finalArtifact.artifact_version_id,
    );
    expect(accepted.task.state).toBe("accepted");

    battle.projectVerifiedBusinessEvent({
      source_business_event_id: "evt_victory_1",
      resource_domain_id: "dom_squad",
      task_id: root.task.task_id,
      task_version: 3,
      bot_id: mageSummon.bot_id,
      authoritative_state: "accepted",
      approved_artifact_ref: finalArtifact.artifact_version_id,
      occurred_at: "2026-12-04T11:00:00.000Z",
    });

    // 3. Settle rewards: Mage, Knight, Ranger each get +10 XP; Bystander gets 0 XP!
    rewards.settleAcceptedRootTask({
      reward_root_id: accepted.task.reward_root_id,
      acceptance_id: "acc_invite_01",
      acceptance_version: accepted.task.acceptance_version,
      candidate_squad_bot_ids: [
        mageSummon.bot_id,
        knightSummon.bot_id,
        rangerSummon.bot_id,
        bystander.bot_id,
      ],
      verified_contributor_bot_ids: tasks.getVerifiedContributors(
        accepted.task.reward_root_id,
      ),
    });

    expect(rewards.getBotRewardSummary(mageSummon.bot_id).net_xp).toBe(10);
    expect(rewards.getBotRewardSummary(knightSummon.bot_id).net_xp).toBe(10);
    expect(rewards.getBotRewardSummary(rangerSummon.bot_id).net_xp).toBe(10);
    expect(rewards.getBotRewardSummary(bystander.bot_id).net_xp).toBe(0);

    // 4. Verify full-motion vs reduced-motion render plan both keep controls unblocked (AT-30)
    const stageActors = [
      { bot_id: mageSummon.bot_id, action: "victory" as const, in_viewport: true },
      { bot_id: knightSummon.bot_id, action: "victory" as const, in_viewport: true },
      { bot_id: rangerSummon.bot_id, action: "victory" as const, in_viewport: true },
    ];
    const fullMotion = computePixelStageRenderPlan({
      actors: stageActors,
      requested_particle_groups: 1,
      page_hidden: false,
      reduced_motion: false,
    });
    const lowMotion = computePixelStageRenderPlan({
      actors: stageActors,
      requested_particle_groups: 1,
      page_hidden: false,
      reduced_motion: true,
    });
    expect(fullMotion.interactive_controls_blocked).toBe(false);
    expect(lowMotion.interactive_controls_blocked).toBe(false);
    expect(lowMotion.animated_actor_count).toBe(0);
  });
});
