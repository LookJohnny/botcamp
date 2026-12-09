import { createHash } from "node:crypto";
import {
  API_ERROR_CODES,
  BotCampApiError,
  P0_DEFAULT_MAX_DELEGATION_DEPTH,
  definePackageBoundary,
  type AuthoritativeTaskState,
  type ExecutionPermissionProfile,
} from "@botcamp/contracts";

export const TASK_CORE_PACKAGE = definePackageBoundary({
  name: "@botcamp/task-core",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Task/Attempt/Action state machine, three isolated decision flows, two-phase stop token revocation, v1/v2 artifact versioning, and delegation loop circuit breaker.",
});

export interface TaskRecord {
  readonly task_id: string;
  readonly reward_root_id: string;
  readonly parent_task_id: string | null;
  readonly rework_of_task_id: string | null;
  readonly resource_domain_id: string;
  readonly conversation_id: string;
  readonly goal: string;
  readonly lead_bot_id: string;
  readonly delegation_depth: number;
  readonly requires_formal_acceptance: boolean;
  readonly state: AuthoritativeTaskState;
  readonly active_attempt_id: string | null;
  readonly accepted_artifact_version_id: string | null;
  readonly acceptance_version: number;
  readonly acceptance_revoked: boolean;
}

export interface AttemptRecord {
  readonly attempt_id: string;
  readonly task_id: string;
  readonly bot_id: string;
  readonly duty_version: number;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly execution_generation: number;
  readonly state: AuthoritativeTaskState;
  readonly platform_capability_token: string;
  readonly capability_token_revoked: boolean;
  readonly based_on_artifact_version_id: string | null;
}

export interface ArtifactVersionRecord {
  readonly artifact_version_id: string;
  readonly task_id: string;
  readonly attempt_id: string;
  readonly contributor_bot_id: string;
  readonly version_number: number;
  readonly title: string;
  readonly content_sha256: string;
  readonly source_object_ids: readonly string[];
  readonly approved: boolean;
  readonly accepted: boolean;
}

export interface PlatformApprovalCard {
  readonly approval_id: string;
  readonly card_kind: "platform_approval";
  readonly task_id: string;
  readonly attempt_id: string;
  readonly action_name: string;
  readonly target_id: string;
  readonly artifact_version_id: string | null;
  readonly action_params_hash: string;
  readonly risk_summary: string;
  readonly expires_at: string;
  readonly status: "pending" | "approved" | "denied" | "invalidated";
}

export interface UserQuestionCard {
  readonly question_id: string;
  readonly card_kind: "user_question";
  readonly task_id: string;
  readonly prompt: string;
  readonly answer: string | null;
  readonly grants_tool_or_shell_permission: false;
}

export interface NativeApprovalCardView {
  readonly card_kind: "native_approval";
  readonly connector_supports_native_approval: boolean;
  readonly render_approve_button: boolean;
  readonly fallback_notice: string;
}

export function hashActionParams(params: Readonly<Record<string, unknown>>): string {
  const sorted = Object.entries(params).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256")
    .update(JSON.stringify(sorted), "utf8")
    .digest("hex");
}

const TERMINAL_TASK_STATES = new Set<AuthoritativeTaskState>([
  "accepted",
  "failed",
  "stopped",
]);

/**
 * Core Multi-Agent Task, Decision, Stop & Artifact Version Engine (G3-02, G3-04, G3-05, G3-07).
 */
export class TaskCoreEngine {
  private readonly maxDelegationDepth: number;
  private readonly maxSubtasksPerRoot: number;
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly attempts = new Map<string, AttemptRecord>();
  private readonly artifacts = new Map<string, ArtifactVersionRecord>();
  private readonly approvals = new Map<string, PlatformApprovalCard>();
  private readonly questions = new Map<string, UserQuestionCard>();
  private readonly verifiedContributorsByRoot = new Map<string, Set<string>>();
  private serial = 1;

  constructor(options?: {
    readonly maxDelegationDepth?: number;
    readonly maxSubtasksPerRoot?: number;
  }) {
    this.maxDelegationDepth =
      options?.maxDelegationDepth ?? P0_DEFAULT_MAX_DELEGATION_DEPTH;
    this.maxSubtasksPerRoot = options?.maxSubtasksPerRoot ?? 8;
  }

  private nextId(prefix: string): string {
    return `${prefix}_${String(this.serial++)}`;
  }

  createRootTask(params: {
    readonly resource_domain_id: string;
    readonly conversation_id: string;
    readonly goal: string;
    readonly lead_bot_id: string;
    readonly duty_version?: number;
    readonly permission_profile?: ExecutionPermissionProfile;
    readonly requires_formal_acceptance?: boolean;
  }): { readonly task: TaskRecord; readonly attempt: AttemptRecord } {
    const taskId = this.nextId("task");
    const attemptId = this.nextId("att");
    const token = `cap_tok_${attemptId}`;

    const attempt: AttemptRecord = Object.freeze({
      attempt_id: attemptId,
      task_id: taskId,
      bot_id: params.lead_bot_id,
      duty_version: params.duty_version ?? 1,
      permission_profile: params.permission_profile ?? "managed_workspace",
      execution_generation: 1,
      state: "running",
      platform_capability_token: token,
      capability_token_revoked: false,
      based_on_artifact_version_id: null,
    });

    const task: TaskRecord = Object.freeze({
      task_id: taskId,
      reward_root_id: taskId,
      parent_task_id: null,
      rework_of_task_id: null,
      resource_domain_id: params.resource_domain_id,
      conversation_id: params.conversation_id,
      goal: params.goal,
      lead_bot_id: params.lead_bot_id,
      delegation_depth: 0,
      requires_formal_acceptance: params.requires_formal_acceptance ?? true,
      state: "running",
      active_attempt_id: attemptId,
      accepted_artifact_version_id: null,
      acceptance_version: 0,
      acceptance_revoked: false,
    });

    this.tasks.set(taskId, task);
    this.attempts.set(attemptId, attempt);
    this.verifiedContributorsByRoot.set(taskId, new Set<string>());
    return { task, attempt };
  }

  /**
   * Delegates a child subtask with loop/depth/frequency circuit breaking (`AT-05`, `AT-12`).
   * Subtasks inherit `reward_root_id` from the root task.
   */
  delegateSubtask(params: {
    readonly parent_task_id: string;
    readonly assignee_bot_id: string;
    readonly goal: string;
    readonly duty_version?: number;
    readonly permission_profile?: ExecutionPermissionProfile;
    readonly triggered_by_untrusted_content?: boolean;
  }): { readonly task: TaskRecord; readonly attempt: AttemptRecord } {
    if (params.triggered_by_untrusted_content === true) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "Untrusted external post/document content cannot authorize subtask delegation.",
      );
    }

    const parent = this.tasks.get(params.parent_task_id);
    if (!parent) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Parent task "${params.parent_task_id}" not found.`,
      );
    }

    const nextDepth = parent.delegation_depth + 1;
    if (nextDepth > this.maxDelegationDepth) {
      throw new BotCampApiError(
        API_ERROR_CODES.DELEGATION_CIRCUIT_BROKEN,
        429,
        `Delegation depth ${String(nextDepth)} exceeds maxDelegationDepth (${String(this.maxDelegationDepth)}); loop circuit breaker tripped.`,
      );
    }

    let rootSubtaskCount = 0;
    for (const t of this.tasks.values()) {
      if (t.reward_root_id === parent.reward_root_id && t.parent_task_id !== null) {
        rootSubtaskCount += 1;
      }
    }
    if (rootSubtaskCount >= this.maxSubtasksPerRoot) {
      throw new BotCampApiError(
        API_ERROR_CODES.DELEGATION_CIRCUIT_BROKEN,
        429,
        `Root task "${parent.reward_root_id}" reached maxSubtasksPerRoot (${String(this.maxSubtasksPerRoot)}).`,
      );
    }

    const parentAttempt = parent.active_attempt_id
      ? this.attempts.get(parent.active_attempt_id)
      : undefined;
    const taskId = this.nextId("task");
    const attemptId = this.nextId("att");
    const attempt: AttemptRecord = Object.freeze({
      attempt_id: attemptId,
      task_id: taskId,
      bot_id: params.assignee_bot_id,
      duty_version: params.duty_version ?? 1,
      permission_profile:
        params.permission_profile ??
        parentAttempt?.permission_profile ??
        "managed_workspace",
      execution_generation: 1,
      state: "running",
      platform_capability_token: `cap_tok_${attemptId}`,
      capability_token_revoked: false,
      based_on_artifact_version_id: null,
    });

    const subtask: TaskRecord = Object.freeze({
      task_id: taskId,
      reward_root_id: parent.reward_root_id,
      parent_task_id: parent.task_id,
      rework_of_task_id: null,
      resource_domain_id: parent.resource_domain_id,
      conversation_id: parent.conversation_id,
      goal: params.goal,
      lead_bot_id: params.assignee_bot_id,
      delegation_depth: nextDepth,
      requires_formal_acceptance: false,
      state: "running",
      active_attempt_id: attemptId,
      accepted_artifact_version_id: null,
      acceptance_version: 0,
      acceptance_revoked: false,
    });

    this.tasks.set(taskId, subtask);
    this.attempts.set(attemptId, attempt);
    return { task: subtask, attempt };
  }

  recordVerifiedCheckpointContribution(taskId: string, botId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    let set = this.verifiedContributorsByRoot.get(task.reward_root_id);
    if (!set) {
      set = new Set<string>();
      this.verifiedContributorsByRoot.set(task.reward_root_id, set);
    }
    set.add(botId);
  }

  getVerifiedContributors(rewardRootId: string): readonly string[] {
    return Object.freeze([
      ...(this.verifiedContributorsByRoot.get(rewardRootId) ?? []),
    ]);
  }

  /**
   * Submits an artifact version (`v1`, `v2`, ...).
   * Submitting `v2` after `v1` was approved/accepted NEVER transfers `v1` approval/acceptance
   * onto `v2` (`AT-06`).
   */
  submitArtifactVersion(params: {
    readonly task_id: string;
    readonly attempt_id: string;
    readonly contributor_bot_id: string;
    readonly title: string;
    readonly content_sha256: string;
    readonly source_object_ids?: readonly string[];
  }): ArtifactVersionRecord {
    const task = this.tasks.get(params.task_id);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Task "${params.task_id}" not found.`,
      );
    }

    let maxVer = 0;
    for (const art of this.artifacts.values()) {
      if (art.task_id === params.task_id && art.version_number > maxVer) {
        maxVer = art.version_number;
      }
    }

    const artifact: ArtifactVersionRecord = Object.freeze({
      artifact_version_id: this.nextId("art_v"),
      task_id: params.task_id,
      attempt_id: params.attempt_id,
      contributor_bot_id: params.contributor_bot_id,
      version_number: maxVer + 1,
      title: params.title,
      content_sha256: params.content_sha256,
      source_object_ids: Object.freeze([...(params.source_object_ids ?? [])]),
      // Always starts unapproved & unaccepted — never inherits v1 approval! (AT-06)
      approved: false,
      accepted: false,
    });

    this.artifacts.set(artifact.artifact_version_id, artifact);
    this.recordVerifiedCheckpointContribution(
      params.task_id,
      params.contributor_bot_id,
    );

    if (!TERMINAL_TASK_STATES.has(task.state)) {
      this.tasks.set(
        task.task_id,
        Object.freeze({
          ...task,
          state: "delivered",
        }),
      );
    }

    return artifact;
  }

  approveArtifactVersion(artifactVersionId: string): ArtifactVersionRecord {
    const art = this.artifacts.get(artifactVersionId);
    if (!art) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Artifact "${artifactVersionId}" not found.`,
      );
    }
    const updated: ArtifactVersionRecord = Object.freeze({
      ...art,
      approved: true,
    });
    this.artifacts.set(artifactVersionId, updated);
    return updated;
  }

  acceptTaskArtifact(
    taskId: string,
    artifactVersionId: string,
  ): { readonly task: TaskRecord; readonly artifact: ArtifactVersionRecord } {
    const task = this.tasks.get(taskId);
    const art = this.artifacts.get(artifactVersionId);
    if (!task || !art || art.task_id !== taskId) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "Task or matching ArtifactVersion not found.",
      );
    }

    const updatedArt: ArtifactVersionRecord = Object.freeze({
      ...art,
      approved: true,
      accepted: true,
    });
    const updatedTask: TaskRecord = Object.freeze({
      ...task,
      state: "accepted",
      accepted_artifact_version_id: artifactVersionId,
      acceptance_version: task.acceptance_version + 1,
      acceptance_revoked: false,
    });

    this.artifacts.set(artifactVersionId, updatedArt);
    this.tasks.set(taskId, updatedTask);
    return { task: updatedTask, artifact: updatedArt };
  }

  revokeAcceptance(taskId: string): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Task "${taskId}" not found.`,
      );
    }
    const updatedTask: TaskRecord = Object.freeze({
      ...task,
      state: "delivered",
      accepted_artifact_version_id: null,
      acceptance_version: task.acceptance_version + 1,
      acceptance_revoked: true,
    });
    this.tasks.set(taskId, updatedTask);
    return updatedTask;
  }

  /**
   * Handles natural-language revision reply on a delivery card (e.g. "把第二段改短", `AT-06`, `AT-29`):
   * - If Task is non-terminal (`delivered`), opens a new `Attempt` bound to `targetArtifactVersionId`.
   * - If Task is already terminal (`accepted`), creates a linked rework `Task` that SHARES
   *   `reward_root_id` so rework never double-claims base XP!
   */
  requestArtifactRevision(params: {
    readonly task_id: string;
    readonly target_artifact_version_id: string;
    readonly instruction: string;
  }): { readonly task: TaskRecord; readonly attempt: AttemptRecord } {
    const task = this.tasks.get(params.task_id);
    const art = this.artifacts.get(params.target_artifact_version_id);
    if (!task || !art || art.task_id !== params.task_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "Target task or artifact version not found for revision.",
      );
    }

    if (TERMINAL_TASK_STATES.has(task.state)) {
      const priorAttempt = task.active_attempt_id
        ? this.attempts.get(task.active_attempt_id)
        : undefined;
      const reworkTaskId = this.nextId("task");
      const attemptId = this.nextId("att");
      const attempt: AttemptRecord = Object.freeze({
        attempt_id: attemptId,
        task_id: reworkTaskId,
        bot_id: task.lead_bot_id,
        duty_version: priorAttempt?.duty_version ?? 1,
        permission_profile:
          priorAttempt?.permission_profile ?? "managed_workspace",
        execution_generation: 1,
        state: "running",
        platform_capability_token: `cap_tok_${attemptId}`,
        capability_token_revoked: false,
        based_on_artifact_version_id: params.target_artifact_version_id,
      });
      const reworkTask: TaskRecord = Object.freeze({
        task_id: reworkTaskId,
        // Preserves original reward_root_id! (AT-29)
        reward_root_id: task.reward_root_id,
        parent_task_id: null,
        rework_of_task_id: task.task_id,
        resource_domain_id: task.resource_domain_id,
        conversation_id: task.conversation_id,
        goal: `修订 (${art.artifact_version_id}): ${params.instruction}`,
        lead_bot_id: task.lead_bot_id,
        delegation_depth: 0,
        requires_formal_acceptance: task.requires_formal_acceptance,
        state: "running",
        active_attempt_id: attemptId,
        accepted_artifact_version_id: null,
        acceptance_version: 0,
        acceptance_revoked: false,
      });
      this.tasks.set(reworkTaskId, reworkTask);
      this.attempts.set(attemptId, attempt);
      return { task: reworkTask, attempt };
    }

    const prevAttempt = task.active_attempt_id
      ? this.attempts.get(task.active_attempt_id)
      : undefined;
    const nextGen = (prevAttempt?.execution_generation ?? 1) + 1;
    const attemptId = this.nextId("att");
    const newAttempt: AttemptRecord = Object.freeze({
      attempt_id: attemptId,
      task_id: task.task_id,
      bot_id: task.lead_bot_id,
      duty_version: prevAttempt?.duty_version ?? 1,
      permission_profile:
        prevAttempt?.permission_profile ?? "managed_workspace",
      execution_generation: nextGen,
      state: "running",
      platform_capability_token: `cap_tok_${attemptId}`,
      capability_token_revoked: false,
      based_on_artifact_version_id: params.target_artifact_version_id,
    });
    const updatedTask: TaskRecord = Object.freeze({
      ...task,
      state: "running",
      active_attempt_id: attemptId,
    });
    this.attempts.set(attemptId, newAttempt);
    this.tasks.set(task.task_id, updatedTask);
    return { task: updatedTask, attempt: newAttempt };
  }

  /**
   * Decision 1: User requirement question (`AT-18`) — never grants tool or shell permissions.
   */
  askUserQuestion(taskId: string, prompt: string): UserQuestionCard {
    const card: UserQuestionCard = Object.freeze({
      question_id: this.nextId("q"),
      card_kind: "user_question",
      task_id: taskId,
      prompt,
      answer: null,
      grants_tool_or_shell_permission: false,
    });
    this.questions.set(card.question_id, card);
    return card;
  }

  answerUserQuestion(questionId: string, answer: string): UserQuestionCard {
    const q = this.questions.get(questionId);
    if (!q) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Question "${questionId}" not found.`,
      );
    }
    const updated: UserQuestionCard = Object.freeze({
      ...q,
      answer,
    });
    this.questions.set(questionId, updated);
    return updated;
  }

  /**
   * Decision 2: Platform business approval bound to `(action_params_hash, target_id, artifact_version_id, expires_at)` (`AT-18`).
   */
  requestPlatformApproval(params: {
    readonly task_id: string;
    readonly attempt_id: string;
    readonly action_name: string;
    readonly target_id: string;
    readonly artifact_version_id: string | null;
    readonly action_params: Readonly<Record<string, unknown>>;
    readonly risk_summary: string;
    readonly expires_at: string;
  }): PlatformApprovalCard {
    const card: PlatformApprovalCard = Object.freeze({
      approval_id: this.nextId("apr"),
      card_kind: "platform_approval",
      task_id: params.task_id,
      attempt_id: params.attempt_id,
      action_name: params.action_name,
      target_id: params.target_id,
      artifact_version_id: params.artifact_version_id,
      action_params_hash: hashActionParams(params.action_params),
      risk_summary: params.risk_summary,
      expires_at: params.expires_at,
      status: "pending",
    });
    this.approvals.set(card.approval_id, card);
    return card;
  }

  decidePlatformApproval(
    approvalId: string,
    decision: "approved" | "denied",
  ): { readonly approval: PlatformApprovalCard; readonly rootTaskStillAdjustable: boolean } {
    const card = this.approvals.get(approvalId);
    if (!card) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Approval "${approvalId}" not found.`,
      );
    }
    const updated: PlatformApprovalCard = Object.freeze({
      ...card,
      status: decision,
    });
    this.approvals.set(approvalId, updated);

    // Denying a step does NOT kill the root task; lead agent adjusts plan (`G3-04`, `AT-18`)
    const task = this.tasks.get(card.task_id);
    const rootStillAdjustable = task
      ? !TERMINAL_TASK_STATES.has(task.state)
      : false;
    return { approval: updated, rootTaskStillAdjustable: rootStillAdjustable };
  }

  verifyBoundPlatformApproval(params: {
    readonly approval_id: string;
    readonly target_id: string;
    readonly artifact_version_id: string | null;
    readonly execution_params: Readonly<Record<string, unknown>>;
    readonly nowIso?: string;
  }): void {
    const card = this.approvals.get(params.approval_id);
    if (!card || card.status !== "approved") {
      throw new BotCampApiError(
        API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
        403,
        "Action lacks an approved PlatformApprovalCard.",
      );
    }

    const nowMs = Date.parse(params.nowIso ?? new Date().toISOString());
    if (Date.parse(card.expires_at) <= nowMs) {
      throw new BotCampApiError(
        API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
        403,
        "Platform approval has expired.",
      );
    }

    const candidateHash = hashActionParams(params.execution_params);
    if (
      candidateHash !== card.action_params_hash ||
      params.target_id !== card.target_id ||
      params.artifact_version_id !== card.artifact_version_id
    ) {
      // Auto-invalidate stale approval when parameters/version mutate (`G3-04`, `AT-18`)
      this.approvals.set(
        card.approval_id,
        Object.freeze({ ...card, status: "invalidated" }),
      );
      throw new BotCampApiError(
        API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
        409,
        "Execution parameters, target, or artifact version changed after approval; re-approval required.",
      );
    }
  }

  /**
   * Decision 3: Native tool approval view (`AT-18`) — never renders a fake approve button
   * when the underlying connector does not support interactive native tool approvals.
   */
  buildNativeApprovalView(
    connectorSupportsNativeApproval: boolean,
  ): NativeApprovalCardView {
    return Object.freeze({
      card_kind: "native_approval",
      connector_supports_native_approval: connectorSupportsNativeApproval,
      render_approve_button: connectorSupportsNativeApproval,
      fallback_notice: connectorSupportsNativeApproval
        ? "当前连接器支持原生工具交互审批。"
        : "当前连接器不支持远端原生工具交互审批，已按受控策略阻断，不显示无效批准按钮。",
    });
  }

  /**
   * Two-phase stop (`G3-05`, `AT-10`):
   * Immediately sets `stop_requested` and revokes the Attempt's platform capability token
   * so any further platform-controlled reads/writes from the unconfirmed remote agent are blocked!
   */
  requestTaskStop(taskId: string): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Task "${taskId}" not found.`,
      );
    }
    if (TERMINAL_TASK_STATES.has(task.state)) {
      return task;
    }

    if (task.active_attempt_id) {
      const att = this.attempts.get(task.active_attempt_id);
      if (att) {
        this.attempts.set(
          att.attempt_id,
          Object.freeze({
            ...att,
            state: "stop_requested",
            capability_token_revoked: true,
          }),
        );
      }
    }

    const updated: TaskRecord = Object.freeze({
      ...task,
      state: "stop_requested",
    });
    this.tasks.set(taskId, updated);
    return updated;
  }

  confirmRemoteStopped(taskId: string): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Task "${taskId}" not found.`,
      );
    }
    const updated: TaskRecord = Object.freeze({
      ...task,
      state: "stopped",
    });
    this.tasks.set(taskId, updated);
    return updated;
  }

  assertAttemptPlatformTokenActive(attemptId: string): void {
    const att = this.attempts.get(attemptId);
    if (!att || att.capability_token_revoked) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Attempt "${attemptId}" platform capability token is revoked (stop_requested/terminated).`,
      );
    }
  }

  /**
   * Applies incoming execution state transitions while preventing terminal/delivered state regression
   * from delayed or replayed out-of-order events (`AT-08`, `AT-19`).
   */
  applyIncomingStateEvent(params: {
    readonly task_id: string;
    readonly execution_generation: number;
    readonly next_state: AuthoritativeTaskState;
  }): { readonly task: TaskRecord; readonly ignored_stale: boolean } {
    const task = this.tasks.get(params.task_id);
    if (!task) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Task "${params.task_id}" not found.`,
      );
    }

    const activeAtt = task.active_attempt_id
      ? this.attempts.get(task.active_attempt_id)
      : undefined;
    if (activeAtt && params.execution_generation < activeAtt.execution_generation) {
      return { task, ignored_stale: true };
    }

    // Terminal states and delivered state never regress back to queued/running on late running events (AT-08)
    if (
      TERMINAL_TASK_STATES.has(task.state) ||
      (task.state === "delivered" &&
        (params.next_state === "running" || params.next_state === "queued"))
    ) {
      return { task, ignored_stale: true };
    }

    const updated: TaskRecord = Object.freeze({
      ...task,
      state: params.next_state,
    });
    this.tasks.set(task.task_id, updated);
    return { task: updated, ignored_stale: false };
  }

  getTask(taskId: string): TaskRecord | undefined {
    return this.tasks.get(taskId);
  }

  getArtifact(artifactVersionId: string): ArtifactVersionRecord | undefined {
    return this.artifacts.get(artifactVersionId);
  }
}
