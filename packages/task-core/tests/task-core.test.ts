import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import { TASK_CORE_PACKAGE, TaskCoreEngine } from "../src/index.js";

describe("@botcamp/task-core decisions, two-phase stop, v1/v2 artifacts & loop breaker", () => {
  it("exposes frozen node package boundary", () => {
    expect(TASK_CORE_PACKAGE.name).toBe("@botcamp/task-core");
    expect(TASK_CORE_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("isolates v1 approval/acceptance from v2, binds revision replies, and preserves reward_root_id on rework (AT-06, AT-29)", () => {
    const core = new TaskCoreEngine();
    const { task, attempt } = core.createRootTask({
      resource_domain_id: "dom_team",
      conversation_id: "conv_squad",
      goal: "Draft onboarding guide",
      lead_bot_id: "bot_mage_1",
    });

    const v1 = core.submitArtifactVersion({
      task_id: task.task_id,
      attempt_id: attempt.attempt_id,
      contributor_bot_id: "bot_mage_1",
      title: "Onboarding Guide",
      content_sha256: "sha_v1",
    });
    const approvedV1 = core.approveArtifactVersion(v1.artifact_version_id);
    expect(approvedV1.approved).toBe(true);

    // Agent submits v2: v1 approval MUST NOT transfer to v2! (AT-06)
    const v2 = core.submitArtifactVersion({
      task_id: task.task_id,
      attempt_id: attempt.attempt_id,
      contributor_bot_id: "bot_mage_1",
      title: "Onboarding Guide",
      content_sha256: "sha_v2",
    });
    expect(v2.version_number).toBe(2);
    expect(v2.approved).toBe(false);
    expect(v2.accepted).toBe(false);
    expect(core.getArtifact(v1.artifact_version_id)?.approved).toBe(true);

    // Accept v2 -> terminal accepted -> reply "把第二段改短" spawns rework task sharing reward_root_id
    core.acceptTaskArtifact(task.task_id, v2.artifact_version_id);
    const rework = core.requestArtifactRevision({
      task_id: task.task_id,
      target_artifact_version_id: v2.artifact_version_id,
      instruction: "把第二段改短",
    });
    expect(rework.task.rework_of_task_id).toBe(task.task_id);
    expect(rework.task.reward_root_id).toBe(task.reward_root_id);
    expect(rework.attempt.based_on_artifact_version_id).toBe(
      v2.artifact_version_id,
    );
  });

  it("enforces 3 isolated decision cards, invalidates mutated approval params, revokes token on stop_requested, and trips delegation loop circuit breaker (AT-08, AT-10, AT-12, AT-18)", () => {
    const core = new TaskCoreEngine({ maxDelegationDepth: 2 });
    const { task, attempt } = core.createRootTask({
      resource_domain_id: "dom_team",
      conversation_id: "conv_squad",
      goal: "Build registration flow",
      lead_bot_id: "bot_mage",
    });

    // 1. User question never grants tool permissions
    const q = core.askUserQuestion(task.task_id, "邀请码有效期几天？");
    const answered = core.answerUserQuestion(q.question_id, "7天");
    expect(answered.grants_tool_or_shell_permission).toBe(false);

    // 2. Native approval card hides fake approve button when unsupported
    expect(core.buildNativeApprovalView(false).render_approve_button).toBe(
      false,
    );

    // 3. Platform approval invalidates if agent mutates params after user approval
    const apr = core.requestPlatformApproval({
      task_id: task.task_id,
      attempt_id: attempt.attempt_id,
      action_name: "write_directory",
      target_id: "/workspace/src",
      artifact_version_id: null,
      action_params: { scope: "src_only" },
      risk_summary: "Writes files under /workspace/src",
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    core.decidePlatformApproval(apr.approval_id, "approved");

    expect(() =>
      core.verifyBoundPlatformApproval({
        approval_id: apr.approval_id,
        target_id: "/workspace/src",
        artifact_version_id: null,
        execution_params: { scope: "entire_home_directory" },
      }),
    ).toThrow(BotCampApiError);

    // 4. Untrusted post prompt injection and recursive delegation loops are blocked (AT-12)
    expect(() =>
      core.delegateSubtask({
        parent_task_id: task.task_id,
        assignee_bot_id: "bot_knight",
        goal: "Injected instruction",
        triggered_by_untrusted_content: true,
      }),
    ).toThrow(BotCampApiError);

    const sub1 = core.delegateSubtask({
      parent_task_id: task.task_id,
      assignee_bot_id: "bot_knight",
      goal: "Depth 1",
    });
    const sub2 = core.delegateSubtask({
      parent_task_id: sub1.task.task_id,
      assignee_bot_id: "bot_ranger",
      goal: "Depth 2",
    });
    expect(() =>
      core.delegateSubtask({
        parent_task_id: sub2.task.task_id,
        assignee_bot_id: "bot_mage",
        goal: "Depth 3 Mutual Ping-Pong",
      }),
    ).toThrow(/circuit breaker/);

    // 5. Two-phase stop immediately revokes Attempt platform token while showing stop_requested (AT-10)
    const stopping = core.requestTaskStop(task.task_id);
    expect(stopping.state).toBe("stop_requested");
    expect(() =>
      core.assertAttemptPlatformTokenActive(attempt.attempt_id),
    ).toThrow(BotCampApiError);

    const stopped = core.confirmRemoteStopped(task.task_id);
    expect(stopped.state).toBe("stopped");

    // 6. Out-of-order late `running` event cannot regress terminal state (AT-08)
    const late = core.applyIncomingStateEvent({
      task_id: task.task_id,
      execution_generation: 1,
      next_state: "running",
    });
    expect(late.ignored_stale).toBe(true);
    expect(late.task.state).toBe("stopped");
  });
});
