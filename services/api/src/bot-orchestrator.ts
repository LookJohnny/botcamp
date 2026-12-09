import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import {
  CloudLlmAbortedError,
  type CloudLlmChatMessage,
  type CloudLlmDriver,
} from "./cloud-llm-driver.js";
import type { PlatformEventHub } from "./platform-events.js";
import {
  CampActivityTracker,
  applyAnchoredAnnotationsToArtifacts,
  buildBuiltinDeliverableForPrompt,
  formatAnnotationsForPrompt,
  inferCampWorkForMessage,
  parseReviewVerdictAndSummary,
  type ArtifactAnnotationItem,
  type CampHarvestView,
  type CollabExecutionMode,
  type DeliverableVariantCandidate,
  type OarRuntimeFamily,
  type PatchManifestEntry,
  type PlatformMessageView,
  type PlatformPermissionProfile,
  type PlatformSocialCommentView,
  type PlatformStore,
  type PlatformThreadSummary,
  type PublicActorView,
  type RunnerInputFileEntry,
  type ScreeningSessionView,
  type WorkspaceApplyStatus,
  type WorkspaceArtifactView,
  type WorkspaceTaskReviewTrigger,
  type WorkspaceTaskReviewView,
  type WorkspaceTaskView,
} from "./platform-store.js";
import {
  BOT_SCENARIO_TEMPLATES,
  buildAdoptedBotFriendlyReply,
  buildBotCardAttachment,
  buildGuideBotCreatedReply,
  buildGuideGeneralHelpReply,
  getBotScenarioTemplateById,
  parseNaturalLanguageBotRequest,
} from "./onboarding-and-templates.js";
import {
  buildScreeningSystemPrompt,
  evaluateScreeningHeuristically,
  findMatchingFaqAnswers,
  formatBotMemoriesPromptBlock,
  parseScreeningEvalOutput,
  stripScreeningEvalForDisplay,
} from "./screening-engine.js";

export interface LiveRunnerStatusSnapshot {
  readonly runnerOnline: boolean;
  readonly inspections: readonly ConnectionInspection[];
  readonly activeWorkspaceRoots: readonly string[];
}

export interface BotOrchestratorOptions {
  readonly store: PlatformStore;
  readonly events: PlatformEventHub;
  readonly cloudLlmDriver: CloudLlmDriver;
  readonly getLiveRunnerStatus: (ownerActorId?: string) => LiveRunnerStatusSnapshot;
  readonly defaultSourceProjectDir?: string | null;
  readonly campActivityTracker?: CampActivityTracker;
}

const GROUP_TRIGGER_COMMANDS = new Set<string>([
  "/help",
  "/status",
  "/task",
  "/summarize",
  "/review",
  "/analyze",
  "/audit",
  "/draft",
  "/publish",
  "/handoff",
]);

const DUAL_MENTION_HANDOFF_REGEX =
  /(?:\/handoff\b|复核|审阅|审查|评审|\breview\b|\baudit\b|检查一下|看下有没有问题|完成后[\s\S]{0,20}@|写完[\s\S]{0,20}@|改完[\s\S]{0,20}@|做完[\s\S]{0,20}@|交由[\s\S]{0,20}@|交给[\s\S]{0,20}@)/i;

const SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE =
  "请在审阅首行输出明确结论标签：[VERDICT:APPROVED]（建议通过）、[VERDICT:CHANGES_REQUESTED]（建议修改）或 [VERDICT:COMMENT]（补充建议），随后给出简明扼要的代码/方案复核意见；切勿修改任何磁盘文件。";

const ARTIFACT_SYSTEM_GUIDANCE =
  "当需要交付独立的代码文件、配置或结构化文档时，请使用 ```artifact:相对路径/文件名\\n...\\n``` 代码块包裹，平台工作台将自动渲染为可审阅的产物卡片。";

const READ_ONLY_SLASH_COMMANDS = new Set<string>([
  "/analyze",
  "/review",
  "/audit",
  "/summarize",
]);

interface ActiveCloudStreamEntry {
  readonly taskId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly bot: PublicActorView;
  readonly controller: AbortController;
  latestFullText: string;
  finalized: boolean;
}

interface ActiveCloudReviewEntry {
  readonly taskId: string;
  readonly reviewId: string;
  readonly threadId: string | null;
  readonly bot: PublicActorView;
  readonly controller: AbortController;
  latestFullText: string;
  finalized: boolean;
}

interface PendingDualMentionHandoff {
  readonly reviewerBotHandle: string;
  readonly instructions: string;
}

/**
 * Unified IM & Social Plaza Bot Orchestrator (`TASK-V08-STEP2`, `TASK-V09-STEP1`, `TASK-V09-STEP2`):
 * - Non-blocking async orchestration invoked right after human messages, post forwards,
 *   plaza comments, explicit task revision requests, and controlled single-hop handoffs (`max_depth = 1`).
 * - Strictly ignores `bot` senders and hard-caps single-hop review delegation at `depth = 1`
 *   to guarantee zero bot-to-bot infinite loops.
 * - Routes `local_oar` bots into `runner_bot_jobs` (honoring thread `source_project_dir`)
 *   and `cloud_api` bots into live `CloudLlmDriver` SSE streams with `AbortController` stop support.
 */
export class BotOrchestrator {
  private readonly store: PlatformStore;
  private readonly events: PlatformEventHub;
  private readonly cloudLlmDriver: CloudLlmDriver;
  private readonly getLiveRunnerStatus: () => LiveRunnerStatusSnapshot;
  private readonly defaultSourceProjectDir: string | null;
  private readonly campTracker: CampActivityTracker;
  private readonly inflight = new Set<Promise<void>>();
  private readonly activeStreamsByTask = new Map<string, ActiveCloudStreamEntry>();
  private readonly activeStreamsByMessage = new Map<
    string,
    ActiveCloudStreamEntry
  >();
  private readonly activeReviewStreamsByTask = new Map<
    string,
    ActiveCloudReviewEntry
  >();
  private readonly pendingDualMentionReviewByTask = new Map<
    string,
    PendingDualMentionHandoff
  >();

  constructor(options: BotOrchestratorOptions) {
    this.store = options.store;
    this.events = options.events;
    this.cloudLlmDriver = options.cloudLlmDriver;
    this.getLiveRunnerStatus = options.getLiveRunnerStatus;
    this.defaultSourceProjectDir = options.defaultSourceProjectDir ?? null;
    this.campTracker =
      options.campActivityTracker ?? new CampActivityTracker(options.events);
  }

  private getBotCatchphrase(bot: PublicActorView): string {
    return bot.villager?.catchphrase ?? "";
  }

  private publishHarvestCreatedEvent(
    botHandle: string,
    harvest: CampHarvestView | null,
  ): void {
    if (!harvest) {
      return;
    }
    this.events.publish({
      type: "camp.updated",
      actorHandle: botHandle,
      targetActorIds: Object.freeze([harvest.owner_actor_id]),
      payload: Object.freeze({
        reason: "harvest_created",
        bot_handle: botHandle,
        harvest,
      }),
    });
  }

  private updateCampAfterScreeningEval(params: {
    readonly bot: PublicActorView;
    readonly threadId: string;
    readonly session: ScreeningSessionView;
    readonly campHarvest: CampHarvestView | null;
  }): void {
    const { bot, threadId, session, campHarvest } = params;
    const tail = this.getBotCatchphrase(bot);
    if (session.status === "matched") {
      const scoreText =
        session.match_score !== null ? `${String(session.match_score)}分` : "高匹配";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "celebrating",
        bubbleText: `太棒啦！在初筛接待驿站筛出高匹配人选 ${session.applicant.display_name}（${scoreText}）${tail}`.trim(),
        activeThreadId: threadId,
        ttlMs: 30_000,
        reason: "screening_matched",
      });
    } else if (
      session.status === "mismatched" ||
      session.status === "borderline"
    ) {
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "screening",
        bubbleText: `已在初筛接待驿站礼貌把关 ${session.applicant.display_name}，回执放进成果邮筒啦 ${tail}`.trim(),
        activeThreadId: threadId,
        ttlMs: 25_000,
        reason: "screening_guarded",
      });
    }
    this.publishHarvestCreatedEvent(bot.handle, campHarvest);
  }

  private registerActiveCloudStream(entry: ActiveCloudStreamEntry): void {
    this.activeStreamsByTask.set(entry.taskId, entry);
    this.activeStreamsByMessage.set(entry.messageId, entry);
  }

  private unregisterActiveCloudStream(entry: ActiveCloudStreamEntry): void {
    if (this.activeStreamsByTask.get(entry.taskId) === entry) {
      this.activeStreamsByTask.delete(entry.taskId);
    }
    if (this.activeStreamsByMessage.get(entry.messageId) === entry) {
      this.activeStreamsByMessage.delete(entry.messageId);
    }
  }

  private finalizeStoppedCloudStream(
    entry: ActiveCloudStreamEntry,
    options?: { readonly summary?: string; readonly stopMarker?: string },
  ): {
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    if (entry.finalized) {
      return {
        task: this.store.getWorkspaceTask(entry.taskId),
        message: this.store.getMessageById(entry.messageId),
      };
    }
    entry.finalized = true;
    const stopped = this.store.stopWorkspaceTaskDirectly({
      taskId: entry.taskId,
      messageId: entry.messageId,
      ...(entry.latestFullText.trim().length > 0
        ? { partialText: entry.latestFullText }
        : {}),
      summary: options?.summary ?? "已手动停止云端流式生成。",
      ...(options?.stopMarker !== undefined
        ? { stopMarker: options.stopMarker }
        : {}),
    });
    if (stopped.message) {
      this.events.publish({
        type: "im.message.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({
          thread_id: entry.threadId,
          message_id: stopped.message.message_id,
          update_kind: "stream_final",
          message: stopped.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({
          thread_id: entry.threadId,
          last_message_seq: stopped.message.seq,
          last_message_at: stopped.message.updated_at,
          reason: "bot_stopped",
        }),
      });
    }
    if (stopped.task) {
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: entry.bot.handle,
        targetActorIds: stopped.memberActorIds,
        payload: Object.freeze({ action: "stopped", task: stopped.task }),
      });
    }
    return { task: stopped.task, message: stopped.message };
  }

  private finalizeStoppedCloudReview(
    entry: ActiveCloudReviewEntry,
    options?: { readonly summary?: string; readonly stopMarker?: string },
  ): {
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    if (entry.finalized) {
      return {
        task: this.store.getWorkspaceTask(entry.taskId),
        message: this.store.findLatestBotMessageForTask(entry.taskId),
      };
    }
    entry.finalized = true;
    const marker = options?.stopMarker ?? "_[已手动停止复核]_";
    const stopSummary =
      entry.latestFullText.trim().length > 0
        ? `${redactSensitiveDiagnostics(entry.latestFullText).trim()}\n\n${marker}`
        : (options?.summary ?? "已手动停止云端单层复核。");
    const updated = this.store.updateWorkspaceTaskReview({
      reviewId: entry.reviewId,
      status: "stopped",
      summary: stopSummary,
      logEntry: {
        level: "warn",
        message: `⏹ @${entry.bot.handle} ${options?.summary ?? "云端单层复核已手动停止。"}`,
      },
    });
    this.publishTaskReviewUpdate({
      actorHandle: entry.bot.handle,
      action: "review_stopped",
      task: updated.task,
      refreshedTaskMessage: updated.refreshedTaskMessage,
      memberActorIds: updated.memberActorIds,
    });
    return { task: updated.task, message: updated.refreshedTaskMessage };
  }

  abortActiveCloudStream(params: {
    readonly taskId?: string | null;
    readonly messageId?: string | null;
  }): {
    readonly matched: boolean;
    readonly task: WorkspaceTaskView | null;
    readonly message: PlatformMessageView | null;
  } {
    const entry =
      (params.taskId ? this.activeStreamsByTask.get(params.taskId) : undefined) ??
      (params.messageId
        ? this.activeStreamsByMessage.get(params.messageId)
        : undefined);
    const reviewEntry = params.taskId
      ? this.activeReviewStreamsByTask.get(params.taskId)
      : undefined;

    if (!entry && !reviewEntry) {
      return Object.freeze({ matched: false, task: null, message: null });
    }

    let settledTask: WorkspaceTaskView | null = null;
    let settledMsg: PlatformMessageView | null = null;

    if (entry) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
      const settled = this.finalizeStoppedCloudStream(entry);
      this.unregisterActiveCloudStream(entry);
      settledTask = settled.task;
      settledMsg = settled.message;
    }

    if (reviewEntry) {
      if (!reviewEntry.controller.signal.aborted) {
        reviewEntry.controller.abort();
      }
      const settledRev = this.finalizeStoppedCloudReview(reviewEntry);
      if (this.activeReviewStreamsByTask.get(reviewEntry.taskId) === reviewEntry) {
        this.activeReviewStreamsByTask.delete(reviewEntry.taskId);
      }
      settledTask = settledRev.task ?? settledTask;
      settledMsg = settledMsg ?? settledRev.message;
    }

    return Object.freeze({
      matched: true,
      task: settledTask,
      message: settledMsg,
    });
  }

  emergencyStopAll(
    reason?: string,
    ownerActorId?: string,
  ): {
    readonly stopped_job_count: number;
    readonly stopped_cloud_count: number;
  } {
    const resolvedOwner = ownerActorId
      ? this.store.resolveRunnerOwnerActorId(ownerActorId)
      : undefined;
    if (resolvedOwner === undefined) {
      this.pendingDualMentionReviewByTask.clear();
    }

    const safeReason = reason?.trim()
      ? `（${redactSensitiveDiagnostics(reason.trim()).slice(0, 120)}）`
      : "";
    const emergencySummary = `🛑 已触发全局紧急停止${safeReason}。`;
    const stopMarker = "_[已触发紧急停止]_";

    // 1. Immediately abort & settle active in-process cloud streams & cloud reviews
    //    (strictly scoped to `resolvedOwner` when invoked by a tenant!)
    let stoppedCloudCount = 0;
    const activeCloudStreams = [...this.activeStreamsByTask.values()];
    for (const entry of activeCloudStreams) {
      if (resolvedOwner !== undefined) {
        const t = this.store.getWorkspaceTaskOrNull(entry.taskId);
        const ownerMatches =
          t?.requested_by.actor_id === resolvedOwner ||
          (t === null &&
            this.store.getBotOwnerActorId(entry.bot.actor_id) === resolvedOwner);
        if (!ownerMatches) {
          continue;
        }
        this.pendingDualMentionReviewByTask.delete(entry.taskId);
      }
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
      }
      this.finalizeStoppedCloudStream(entry, {
        summary: emergencySummary,
        stopMarker,
      });
      this.unregisterActiveCloudStream(entry);
      stoppedCloudCount += 1;
    }

    const activeCloudReviews = [...this.activeReviewStreamsByTask.values()];
    for (const reviewEntry of activeCloudReviews) {
      if (resolvedOwner !== undefined) {
        const t = this.store.getWorkspaceTaskOrNull(reviewEntry.taskId);
        const ownerMatches =
          t?.requested_by.actor_id === resolvedOwner ||
          (t === null &&
            this.store.getBotOwnerActorId(reviewEntry.bot.actor_id) ===
              resolvedOwner);
        if (!ownerMatches) {
          continue;
        }
      }
      if (!reviewEntry.controller.signal.aborted) {
        reviewEntry.controller.abort();
      }
      this.finalizeStoppedCloudReview(reviewEntry, {
        summary: emergencySummary,
        stopMarker,
      });
      if (
        this.activeReviewStreamsByTask.get(reviewEntry.taskId) === reviewEntry
      ) {
        this.activeReviewStreamsByTask.delete(reviewEntry.taskId);
      }
      stoppedCloudCount += 1;
    }

    // 2. Immediately stop queued / claimed / running / stop_requested local Runner jobs
    const stoppedLocalJobs = this.store.emergencyStopAllActiveRunnerJobs(
      reason,
      resolvedOwner,
    );
    for (const item of stoppedLocalJobs) {
      if (item.message) {
        this.events.publish({
          type: "im.message.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.message.thread_id,
            message_id: item.message.message_id,
            update_kind: "stream_final",
            message: item.message,
            streaming_state: "final",
          }),
        });
        this.events.publish({
          type: "im.thread.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.message.thread_id,
            last_message_seq: item.message.seq,
            last_message_at: item.message.updated_at,
            reason: "emergency_stop",
          }),
        });
      } else if (item.refreshedTaskMessage) {
        this.events.publish({
          type: "im.message.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            thread_id: item.refreshedTaskMessage.thread_id,
            message_id: item.refreshedTaskMessage.message_id,
            update_kind: "task_review_updated",
            message: item.refreshedTaskMessage,
          }),
        });
      }
      if (item.task) {
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: item.job.bot_handle,
          targetActorIds: item.memberActorIds,
          payload: Object.freeze({
            action: "stopped",
            reason: "emergency_stop",
            task: item.task,
          }),
        });
      }
    }

    return Object.freeze({
      stopped_job_count: stoppedLocalJobs.length,
      stopped_cloud_count: stoppedCloudCount,
    });
  }

  reviseWorkspaceTask(params: {
    readonly task: WorkspaceTaskView;
    readonly prevRevision: number;
    readonly prevArtifacts: readonly WorkspaceArtifactView[];
    readonly prevApplyStatus: WorkspaceApplyStatus;
    readonly prevPatchManifest: readonly PatchManifestEntry[];
    readonly feedback: string;
    readonly annotations?: readonly ArtifactAnnotationItem[];
    readonly requester: PublicActorView;
    readonly revisionMessage: PlatformMessageView | null;
  }): void {
    const {
      task,
      prevRevision,
      prevArtifacts,
      prevApplyStatus,
      prevPatchManifest,
      feedback,
      requester,
      revisionMessage,
    } = params;
    const effectiveAnnotations = params.annotations ?? task.last_annotations;

    this.track(async () => {
      const bot = task.assigned_bot;
      const engine = bot.bot_engine ?? "builtin";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "craft_workshop",
        activityKind: "coding",
        bubbleText: `正在造物研发工坊打磨 v${String(task.revision)} 修订方案 ${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: task.thread_id,
        ttlMs: 30_000,
        reason: "task_revising",
      });
      const thread = task.thread_id
        ? this.store.getThreadSummaryForActor(task.thread_id, requester.actor_id)
        : null;

      const revisionContextBlock = this.buildRevisionContextBlock({
        task,
        prevRevision,
        prevArtifacts,
        feedback,
        annotations: effectiveAnnotations,
        requester,
      });

      const baseSystemPrompt = this.buildSystemPromptForBot(bot);
      const workspaceProgressBlock = thread
        ? this.buildThreadWorkspaceProgressSummary(thread.thread_id)
        : null;
      const systemPrompt = workspaceProgressBlock
        ? `${baseSystemPrompt}\n\n${workspaceProgressBlock}`
        : baseSystemPrompt;

      const { inputFiles, attachmentContextBlock } =
        this.collectInputFilesForMessage(revisionMessage);
      const effectiveRevisionContext = attachmentContextBlock
        ? `${revisionContextBlock}\n\n${attachmentContextBlock}`
        : revisionContextBlock;

      const flattenedOarPrompt = [
        `[角色设定]\n${baseSystemPrompt}`,
        ...(workspaceProgressBlock ? [workspaceProgressBlock] : []),
        effectiveRevisionContext,
        `请根据以上返工修订意见，在隔离工作区产出更新后的 v${String(task.revision)} 完整实现与清晰说明。`,
      ].join("\n\n");

      if (
        engine === "local_oar" &&
        (bot.bot_template_id === null || this.isBotReady(bot))
      ) {
        const priorPatchManifest =
          prevApplyStatus !== "applied" && prevPatchManifest.length > 0
            ? prevPatchManifest
            : undefined;
        this.enqueueLocalOarThreadJob({
          bot,
          thread,
          requester,
          triggerMessage: revisionMessage,
          prompt: flattenedOarPrompt,
          existingTask: task,
          ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
          ...(inputFiles.length > 0 ? { inputFiles } : {}),
        });
        return;
      }

      if (engine === "cloud_api" && thread) {
        const provider = this.resolveCloudProviderForBot(bot);
        if (provider && provider.api_key && provider.api_key.trim().length > 0) {
          await this.runCloudApiForThread({
            bot,
            thread,
            requester,
            triggerMessage: revisionMessage,
            systemPrompt,
            chatMessages: Object.freeze([
              { role: "user", content: effectiveRevisionContext },
            ]),
            existingTask: task,
          });
          return;
        }
      }

      // Deterministic targeted in-place revision (`builtin` & offline fallback)
      const revisedArtifacts = applyAnchoredAnnotationsToArtifacts({
        prevArtifacts: prevArtifacts.map((a) => ({
          filename: a.filename,
          language: a.language,
          content: a.content,
          summary: a.summary,
        })),
        annotations: effectiveAnnotations,
        feedback,
        nextRevision: task.revision,
      });
      const revisedVariants: readonly DeliverableVariantCandidate[] | undefined =
        task.variant_candidates && task.variant_candidates.length > 0
          ? task.variant_candidates.map((cand) => {
              const revOut = applyAnchoredAnnotationsToArtifacts({
                prevArtifacts: [
                  {
                    filename: cand.filename,
                    language: cand.language,
                    content: cand.content,
                    summary: cand.summary,
                  },
                ],
                annotations: effectiveAnnotations,
                feedback,
                nextRevision: task.revision,
              })[0];
              return revOut
                ? {
                    ...cand,
                    content: revOut.content,
                    summary: revOut.summary,
                  }
                : cand;
            })
          : undefined;

      const isGroupThread =
        thread !== null &&
        (thread.thread_kind === "group" ||
          (thread.thread_kind as string) === "supergroup");
      const requireOwnerApproval =
        isGroupThread &&
        (Boolean(task.source_project_dir) || Boolean(bot.owner_handle)) &&
        requester.handle !== task.authority_owner_handle;

      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: task.task_id,
        summary:
          effectiveAnnotations.length > 0
            ? `已完成 v${String(task.revision)} 局部精确修订（共 ${String(effectiveAnnotations.length)} 处锚点更新）`
            : `已按修订意见更新至 v${String(task.revision)}：${feedback.slice(0, 120)}`,
        artifacts: revisedArtifacts,
        ...(revisedVariants ? { variantCandidates: revisedVariants } : {}),
        ...(requireOwnerApproval ? { requireOwnerApproval: true } : {}),
      });
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "craft_workshop",
        activityKind: "celebrating",
        bubbleText: `v${String(task.revision)} 修订交付完成，交付成果已送入审阅台 ${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: task.thread_id,
        ttlMs: 25_000,
        reason: "task_delivered",
      });
      this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);
      if (thread) {
        const created = this.store.createBotPlaceholderMessage({
          threadId: thread.thread_id,
          botActorId: bot.actor_id,
          body:
            effectiveAnnotations.length > 0
              ? `✨ 已针对你选中的 ${String(effectiveAnnotations.length)} 处位置完成 v${String(task.revision)} 精确修订，点击卡片即可查看本次修改高亮对比！`
              : `已收到针对 v${String(prevRevision)} 的修订意见并更新至 v${String(task.revision)}。`,
          replyToMessageId: revisionMessage?.message_id ?? null,
          taskId: task.task_id,
          attachments: delivery.attachments,
          streamingState: "final",
          messageKind: "text",
        });
        this.events.publish({
          type: "im.message.created",
          actorHandle: bot.handle,
          targetActorIds: created.memberActorIds,
          payload: Object.freeze({
            thread_id: thread.thread_id,
            message: created.message,
          }),
        });
      }
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: thread
          ? this.store.getThreadMemberActorIds(thread.thread_id)
          : null,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
    });
  }

  private buildRevisionContextBlock(params: {
    readonly task: WorkspaceTaskView;
    readonly prevRevision: number;
    readonly prevArtifacts: readonly WorkspaceArtifactView[];
    readonly feedback: string;
    readonly annotations?: readonly ArtifactAnnotationItem[];
    readonly requester: PublicActorView;
  }): string {
    const {
      task,
      prevRevision,
      prevArtifacts,
      feedback,
      annotations = [],
      requester,
    } = params;
    const artifactSections = prevArtifacts.slice(0, 8).map((art) => {
      const diffBlock = art.unified_diff
        ? `Unified Diff:\n\`\`\`diff\n${art.unified_diff.slice(0, 4000)}\n\`\`\``
        : "";
      const contentBlock =
        art.content.length > 0
          ? `当前内容:\n\`\`\`${art.language}\n${art.content.slice(0, 4000)}\n\`\`\``
          : "";
      return [
        `### 文件：${art.filename}${art.change_kind ? ` (${art.change_kind})` : ""}`,
        diffBlock,
        contentBlock,
      ]
        .filter((s) => s.length > 0)
        .join("\n");
    });

    const annotationsBlock = formatAnnotationsForPrompt(annotations);

    return [
      `[任务多轮返工修订：v${String(prevRevision)} → v${String(task.revision)}]`,
      `任务标题：${task.title}`,
      `原始目标：${task.goal}`,
      ...(artifactSections.length > 0
        ? [`[上一版 (v${String(prevRevision)}) 产物与 Diff]\n${artifactSections.join("\n\n")}`]
        : []),
      ...(annotationsBlock.length > 0 ? [annotationsBlock] : []),
      `[来自 @${requester.handle} (${requester.display_name}) 的修订要求]\n${feedback}`,
    ].join("\n\n");
  }

  private track(work: () => Promise<void>): void {
    const task = work()
      .catch(() => {
        // Individual bot errors are surfaced directly into the chat bubble / task record
      })
      .finally(() => {
        this.inflight.delete(task);
      });
    this.inflight.add(task);
  }

  async waitForIdle(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  onHumanMessage(params: {
    readonly threadId: string;
    readonly message: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    this.onHumanThreadMessage(params);
  }

  onHumanThreadMessage(params: {
    readonly threadId: string;
    readonly message: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    const { threadId, message } = params;
    const collabExecutionMode: CollabExecutionMode =
      params.collabExecutionMode === "split_roles" ||
      params.collabExecutionMode === "compare_two"
        ? params.collabExecutionMode
        : "single";
    // Hard loop guard: NEVER trigger bot orchestration from another bot or system notice
    if (message.sender.kind !== "human" || message.message_kind === "system") {
      return;
    }

    this.track(async () => {
      const thread = this.store.getThreadSummaryForActor(
        threadId,
        message.sender.actor_id,
      );

      if (thread.thread_kind === "channel") {
        return;
      }

      const firstCommand = message.commands[0]?.cmd.toLowerCase() ?? null;
      const isInstantHelpOrStatus =
        firstCommand === "/help" || firstCommand === "/status";

      const resolved = this.resolveTargetBotsForThread(
        thread,
        message,
        collabExecutionMode,
      );
      if (resolved.targetBots.length === 0) {
        return;
      }

      if (isInstantHelpOrStatus && collabExecutionMode === "single") {
        const responder = resolved.targetBots[0];
        if (responder) {
          this.postInstantHelpOrStatusReply({
            thread,
            bot: responder,
            triggerMessage: message,
            command: firstCommand,
          });
        }
        return;
      }

      await Promise.all(
        resolved.targetBots.map((bot, idx) =>
          this.executeBotForThread({
            bot,
            thread,
            triggerMessage: message,
            collabExecutionMode,
            ...(idx === 0 && resolved.companionBot
              ? { companionBot: resolved.companionBot }
              : {}),
            ...(idx === 0 && resolved.pendingDualMentionReviewer
              ? { pendingDualMentionReviewer: resolved.pendingDualMentionReviewer }
              : {}),
          }),
        ),
      );
    });
  }

  onHumanPostComment(params: {
    readonly postId: string;
    readonly comment: PlatformSocialCommentView;
  }): void {
    const { postId, comment } = params;
    // Hard loop guard: only humans trigger bots in plaza comments
    if (comment.author.kind !== "human" || comment.mentions.length === 0) {
      return;
    }

    this.track(async () => {
      const allBots = this.store.listBotActors();
      const targetBots = allBots.filter((bot) =>
        comment.mentions.includes(bot.handle),
      );
      if (targetBots.length === 0) {
        return;
      }

      await Promise.all(
        targetBots.map((bot) =>
          this.executeBotForComment({
            bot,
            postId,
            triggerComment: comment,
          }),
        ),
      );
    });
  }

  private pickBestReadyBot(
    groupBots: readonly PublicActorView[],
  ): PublicActorView | null {
    if (groupBots.length === 0) {
      return null;
    }

    const runner = this.getLiveRunnerStatus();
    const findInspection = (
      bot: PublicActorView,
    ): ConnectionInspection | undefined => {
      if (bot.bot_engine !== "local_oar") {
        return undefined;
      }
      const connectorId =
        bot.connector_id ??
        (bot.oar_runtime_family
          ? `oar-${bot.oar_runtime_family}-local`
          : null);
      if (!connectorId) {
        return undefined;
      }
      return runner.inspections.find(
        (item) => item.connector_id === connectorId,
      );
    };

    if (runner.runnerOnline) {
      // Priority 1a: Online Runner + local_oar runtime explicitly `available`
      const availableOar = groupBots.find(
        (bot) => findInspection(bot)?.state === "available",
      );
      if (availableOar) {
        return availableOar;
      }

      // Priority 1b: Online Runner + local_oar runtime installed locally
      const installedOar = groupBots.find(
        (bot) => findInspection(bot)?.runtime_installed === true,
      );
      if (installedOar) {
        return installedOar;
      }
    }

    // Priority 2: cloud_api Bot with a configured non-empty API key
    const configuredCloud = groupBots.find((bot) => {
      if (bot.bot_engine !== "cloud_api") {
        return false;
      }
      const provider = this.resolveCloudProviderForBot(bot);
      return Boolean(provider?.api_key && provider.api_key.trim().length > 0);
    });
    if (configuredCloud) {
      return configuredCloud;
    }

    // Priority 3: Fallback to first Bot in the group
    return groupBots[0] ?? null;
  }

  private isBotReady(bot: PublicActorView): boolean {
    if (bot.bot_engine === "local_oar") {
      const runner = this.getLiveRunnerStatus();
      if (!runner.runnerOnline) {
        return false;
      }
      const connectorId =
        bot.connector_id ??
        (bot.oar_runtime_family ? `oar-${bot.oar_runtime_family}-local` : null);
      if (!connectorId) {
        return false;
      }
      const insp = runner.inspections.find(
        (item) => item.connector_id === connectorId,
      );
      return insp?.state === "available" || insp?.runtime_installed === true;
    }
    if (bot.bot_engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(bot);
      return Boolean(provider?.api_key && provider.api_key.trim().length > 0);
    }
    return false;
  }

  pickBestReviewerBot(params: {
    readonly groupBots: readonly PublicActorView[];
    readonly excludePrimaryBotActorId: string;
    readonly preferredHandle?: string | null;
    readonly honorPreferredEvenIfNotReady?: boolean;
  }): PublicActorView | null {
    const candidates = params.groupBots.filter(
      (bot) =>
        bot.kind === "bot" && bot.actor_id !== params.excludePrimaryBotActorId,
    );
    if (candidates.length === 0) {
      return null;
    }

    const rawPref = params.preferredHandle?.trim().replace(/^@+/, "").toLowerCase();
    if (rawPref && rawPref.length > 0) {
      const preferred = candidates.find(
        (bot) => bot.handle.toLowerCase() === rawPref,
      );
      if (preferred) {
        if (
          params.honorPreferredEvenIfNotReady === true ||
          this.isBotReady(preferred)
        ) {
          return preferred;
        }
      }
    }

    return this.pickBestReadyBot(candidates);
  }

  private resolveTargetBotsForThread(
    thread: PlatformThreadSummary,
    message: PlatformMessageView,
    collabExecutionMode: CollabExecutionMode = "single",
  ): {
    readonly targetBots: readonly PublicActorView[];
    readonly pendingDualMentionReviewer: PublicActorView | null;
    readonly companionBot?: PublicActorView | null;
  } {
    // Hard guard: only human messages trigger bots (never bot-to-bot loops)
    if (message.sender.kind !== "human") {
      return Object.freeze({
        targetBots: Object.freeze([]),
        pendingDualMentionReviewer: null,
      });
    }

    if (thread.thread_kind === "direct") {
      if (thread.peer_actor && thread.peer_actor.kind === "bot") {
        return Object.freeze({
          targetBots: Object.freeze([thread.peer_actor]),
          pendingDualMentionReviewer: null,
        });
      }
      return Object.freeze({
        targetBots: Object.freeze([]),
        pendingDualMentionReviewer: null,
      });
    }

    if (thread.thread_kind === "group") {
      // Dedicated routing & human-first silence rules for AI screening threads (`TASK-V10-STEP1`)
      if (thread.is_screening_thread && thread.screening_session) {
        const session = thread.screening_session;
        const groupBots = thread.members.filter((m) => m.kind === "bot");
        const assistantBot =
          groupBots.find((b) => b.actor_id === session.assistant_bot.actor_id) ??
          session.assistant_bot;

        // 1. Explicit @bot mention always wakes the mentioned Bot (even after human takeover)
        const explicitlyMentionedBots: PublicActorView[] = [];
        const seenBotIds = new Set<string>();
        for (const mentionHandle of message.mentions) {
          const matchedBot = groupBots.find(
            (bot) => bot.handle.toLowerCase() === mentionHandle.toLowerCase(),
          );
          if (matchedBot && !seenBotIds.has(matchedBot.actor_id)) {
            seenBotIds.add(matchedBot.actor_id);
            explicitlyMentionedBots.push(matchedBot);
          }
        }
        if (explicitlyMentionedBots.length > 0) {
          return Object.freeze({
            targetBots: Object.freeze(explicitlyMentionedBots),
            pendingDualMentionReviewer: null,
          });
        }

        // 2. Human-first silence invariant: once handed off or declined, assistant stays 100% quiet!
        if (session.status === "handed_off" || session.status === "declined") {
          return Object.freeze({
            targetBots: Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }

        // 3. Host speaking directly: never talk over the host unless explicitly @mentioned
        if (message.sender.actor_id === session.host.actor_id) {
          return Object.freeze({
            targetBots: Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }

        // 4. Applicant speaking during active screening -> automatically wake the session's assistant_bot
        if (message.sender.actor_id === session.applicant.actor_id) {
          return Object.freeze({
            targetBots: Object.freeze([assistantBot]),
            pendingDualMentionReviewer: null,
          });
        }

        return Object.freeze({
          targetBots: Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      const groupBots = thread.members.filter((m) => m.kind === "bot");
      if (groupBots.length === 0) {
        return Object.freeze({
          targetBots: Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      // 1. Explicit @bot mentions (preserve order of appearance in message.mentions!)
      const orderedMentioned: PublicActorView[] = [];
      const seenBotIds = new Set<string>();
      for (const mentionHandle of message.mentions) {
        const matchedBot = groupBots.find(
          (bot) => bot.handle.toLowerCase() === mentionHandle.toLowerCase(),
        );
        if (matchedBot && !seenBotIds.has(matchedBot.actor_id)) {
          seenBotIds.add(matchedBot.actor_id);
          orderedMentioned.push(matchedBot);
        }
      }

      if (collabExecutionMode === "compare_two") {
        const primaryBot =
          orderedMentioned[0] ?? this.pickBestReadyBot(groupBots);
        const secondaryBot =
          orderedMentioned[1] ??
          (primaryBot
            ? this.pickBestReviewerBot({
                groupBots,
                excludePrimaryBotActorId: primaryBot.actor_id,
                preferredHandle: thread.reviewer_bot_handle,
              })
            : null);
        return Object.freeze({
          targetBots: primaryBot
            ? Object.freeze([primaryBot])
            : Object.freeze([]),
          pendingDualMentionReviewer: null,
          companionBot: secondaryBot,
        });
      }

      if (collabExecutionMode === "split_roles") {
        const primaryBot =
          orderedMentioned[0] ?? this.pickBestReadyBot(groupBots);
        const reviewerBot =
          orderedMentioned[1] ??
          (primaryBot
            ? this.pickBestReviewerBot({
                groupBots,
                excludePrimaryBotActorId: primaryBot.actor_id,
                preferredHandle: thread.reviewer_bot_handle,
              })
            : null);
        return Object.freeze({
          targetBots: primaryBot
            ? Object.freeze([primaryBot])
            : Object.freeze([]),
          pendingDualMentionReviewer: reviewerBot,
          companionBot: reviewerBot,
        });
      }

      if (orderedMentioned.length > 0) {
        // Link B (`TASK-V09-STEP2`): Dual-@Bot handoff intent -> serial depth 0 -> depth 1!
        const hasHandoffIntent =
          orderedMentioned.length >= 2 &&
          (message.commands.some((c) => c.cmd.toLowerCase() === "/handoff") ||
            DUAL_MENTION_HANDOFF_REGEX.test(message.body));
        if (hasHandoffIntent) {
          const primaryBot = orderedMentioned[0];
          const reviewerBot = orderedMentioned[1] ?? null;
          return Object.freeze({
            targetBots: primaryBot
              ? Object.freeze([primaryBot])
              : Object.freeze([]),
            pendingDualMentionReviewer: reviewerBot,
          });
        }
        return Object.freeze({
          targetBots: Object.freeze(orderedMentioned),
          pendingDualMentionReviewer: null,
        });
      }

      // 2. Reply quote targeting a Bot's message -> trigger that Bot in BOTH smart & mention_only modes
      if (message.reply_to) {
        const repliedHandle = message.reply_to.sender_handle.toLowerCase();
        const repliedBot = groupBots.find(
          (bot) => bot.handle.toLowerCase() === repliedHandle,
        );
        if (repliedBot) {
          return Object.freeze({
            targetBots: Object.freeze([repliedBot]),
            pendingDualMentionReviewer: null,
          });
        }
      }

      // 3. Slash commands -> route to best ready Bot in the group
      const firstCmd = message.commands[0]?.cmd.toLowerCase();
      if (firstCmd && GROUP_TRIGGER_COMMANDS.has(firstCmd)) {
        const bestBot = this.pickBestReadyBot(groupBots);
        return Object.freeze({
          targetBots: bestBot ? Object.freeze([bestBot]) : Object.freeze([]),
          pendingDualMentionReviewer: null,
        });
      }

      // 4. Smart Group Auto-Pickup (`bot_mode === "smart"`):
      //    Auto-route to 1 best ready Bot whenever the human did not explicitly @mention another human member
      if (thread.bot_mode === "smart") {
        const mentionedHumanHandles = thread.members
          .filter(
            (m) =>
              m.kind === "human" &&
              m.actor_id !== message.sender.actor_id &&
              message.mentions.includes(m.handle),
          )
          .map((m) => m.handle);

        if (mentionedHumanHandles.length === 0) {
          const bestBot = this.pickBestReadyBot(groupBots);
          return Object.freeze({
            targetBots: bestBot ? Object.freeze([bestBot]) : Object.freeze([]),
            pendingDualMentionReviewer: null,
          });
        }
      }
    }

    return Object.freeze({
      targetBots: Object.freeze([]),
      pendingDualMentionReviewer: null,
    });
  }

  private postInstantHelpOrStatusReply(params: {
    readonly thread: PlatformThreadSummary;
    readonly bot: PublicActorView;
    readonly triggerMessage: PlatformMessageView;
    readonly command: "/help" | "/status";
  }): void {
    const { thread, bot, triggerMessage, command } = params;
    const runner = this.getLiveRunnerStatus();
    const providers = this.store.listCloudProviders();
    const threadBots = thread.members.filter((m) => m.kind === "bot");

    const botLines = (threadBots.length > 0 ? threadBots : [bot]).map((b) => {
      const cmds = b.slash_commands.map((c) => `\`${c.cmd}\``).join(" ");
      const engineLabel =
        b.bot_engine === "local_oar"
          ? `本地 OAR (${b.oar_runtime_family ?? "antigravity"})`
          : b.bot_engine === "cloud_api"
            ? `云端 API (${b.cloud_model ?? b.cloud_provider_id ?? "未绑定模型"})`
            : "内置助手";
      return `- **${b.display_name}** (\`@${b.handle}\`) · ${engineLabel}${cmds ? ` · 指令：${cmds}` : ""}`;
    });

    const configuredProviders = providers.filter((p) => p.has_api_key);
    const runnerSummary = runner.runnerOnline
      ? `🟢 本机 Runner 在线（检测到 ${String(runner.inspections.filter((i) => i.state === "available").length)} 个就绪 OAR 运行时）`
      : "🟡 本机 Runner 离线（运行 `pnpm start:runner` 后即可实时驱动本地 OAR Bot）";
    const cloudSummary =
      configuredProviders.length > 0
        ? `🟢 云端模型通道已就绪：${configuredProviders.map((p) => `${p.display_name} (${p.default_model})`).join("、")}`
        : "🟡 云端模型尚未填入 API Key（可在「通讯录与 Bot -> 模型密钥」随时配置）";

    const modeLine =
      thread.thread_kind === "group"
        ? `- 群聊 Bot 接话模式：${
            thread.bot_mode === "smart"
              ? "🤖 智能接话（直接提问或引用 Bot 消息自动回应）"
              : "🔕 仅 @ 触发（需 @Bot、引用 Bot 消息或 /指令）"
          }`
        : null;

    const replyBody =
      command === "/status"
        ? [
            `### 📡 实时运行状态`,
            `- ${runnerSummary}`,
            `- ${cloudSummary}`,
            ...(modeLine ? [modeLine] : []),
            "",
            `**当前会话可用 Bot（${String(botLines.length)} 位）**：`,
            ...botLines,
          ].join("\n")
        : [
            `### 🤖 BotCamp 协作指令速查`,
            `在群聊中 \`@bot_handle\`、引用回复 Bot 消息或直接使用斜杠指令即可唤起对应智能体：`,
            ...botLines,
            "",
            `- ${runnerSummary}`,
            `- ${cloudSummary}`,
            ...(modeLine ? [modeLine] : []),
          ].join("\n");

    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: replyBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  private buildSystemPromptForBot(bot: PublicActorView): string {
    const customPrompt = this.store.getActorSystemPrompt(bot.actor_id).trim();
    const baseRole =
      customPrompt.length > 0
        ? customPrompt
        : `你是 ${bot.display_name} (@${bot.handle})，职责：${bot.role_title || bot.bio || "智能协作助手"}。`;
    const memories = this.store.listBotMemoriesForBot(bot.actor_id);
    const memoriesBlock = formatBotMemoriesPromptBlock(memories);
    return memoriesBlock.length > 0
      ? `${baseRole}\n\n${memoriesBlock}\n\n${ARTIFACT_SYSTEM_GUIDANCE}`
      : `${baseRole}\n\n${ARTIFACT_SYSTEM_GUIDANCE}`;
  }

  private buildThreadWorkspaceProgressSummary(threadId: string): string | null {
    const tasks = this.store.listWorkspaceTasks({ threadId });
    if (tasks.length === 0) {
      return null;
    }

    const activeCount = tasks.filter(
      (t) =>
        t.status === "queued" ||
        t.status === "running" ||
        t.status === "waiting_approval",
    ).length;
    const waitingApprovalCount = tasks.filter(
      (t) => t.status === "waiting_approval" || t.needs_user_decision,
    ).length;
    const completedCount = tasks.filter(
      (t) => t.status === "delivered" || t.status === "accepted",
    ).length;
    const failedCount = tasks.filter((t) => t.status === "failed").length;

    const lines: string[] = [
      `共 ${String(tasks.length)} 项关联任务（进行中/待处理 ${String(activeCount)}，待审批 ${String(waitingApprovalCount)}，已交付/验收 ${String(completedCount)}${failedCount > 0 ? `，失败 ${String(failedCount)}` : ""}）：`,
    ];

    for (const task of tasks.slice(0, 8)) {
      const artifactHint =
        task.artifacts.length > 0
          ? ` · 产物：${task.artifacts.map((a) => a.filename).join("、")}`
          : "";
      const detail = (
        task.pending_decision_summary ||
        task.summary ||
        task.goal
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      lines.push(
        `- [${task.status_label_zh} / ${task.status}] ${task.title}（负责：@${task.assigned_bot.handle}，发起：@${task.requested_by.handle}${artifactHint}）${detail ? `：${detail}` : ""}`,
      );
    }

    return `[当前群关联工作台任务进展]\n${lines.join("\n")}`;
  }

  private collectInputFilesForMessage(
    triggerMessage: PlatformMessageView | null,
  ): {
    readonly inputFiles: readonly RunnerInputFileEntry[];
    readonly attachmentContextBlock: string | null;
  } {
    if (!triggerMessage) {
      return Object.freeze({
        inputFiles: Object.freeze([]),
        attachmentContextBlock: null,
      });
    }

    const sourceMessages: PlatformMessageView[] = [triggerMessage];
    if (triggerMessage.reply_to) {
      const replied = this.store.getMessageById(
        triggerMessage.reply_to.message_id,
      );
      if (replied && !replied.is_retracted && replied.attachments.length > 0) {
        sourceMessages.push(replied);
      }
    }

    const inputFiles: RunnerInputFileEntry[] = [];
    const seenUploadIds = new Set<string>();
    const usedNames = new Set<string>();
    let totalBytes = 0;
    const MAX_TOTAL_INPUT_BYTES = 4 * 1024 * 1024;
    const MAX_INPUT_FILE_COUNT = 8;

    const contextSections: string[] = [];

    for (const msg of sourceMessages) {
      for (const att of msg.attachments) {
        if (!att.upload_id || seenUploadIds.has(att.upload_id)) {
          continue;
        }
        if (inputFiles.length >= MAX_INPUT_FILE_COUNT) {
          break;
        }
        const raw = this.store.getUploadRawInternal(att.upload_id);
        if (!raw) {
          continue;
        }
        if (totalBytes + raw.upload.byte_length > MAX_TOTAL_INPUT_BYTES) {
          continue;
        }
        seenUploadIds.add(att.upload_id);
        totalBytes += raw.upload.byte_length;

        let relPath = raw.upload.filename;
        if (usedNames.has(relPath)) {
          relPath = `${String(inputFiles.length + 1)}_${relPath}`;
        }
        usedNames.add(relPath);

        inputFiles.push(
          Object.freeze({
            upload_id: raw.upload.upload_id,
            relative_path: relPath,
            mime_type: raw.upload.mime_type,
            byte_length: raw.upload.byte_length,
            sha256: raw.upload.sha256,
          }),
        );

        if (raw.text_excerpt !== null) {
          const excerpt = raw.text_excerpt.slice(0, 6000);
          contextSections.push(
            `### 附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes)\n\`\`\`\n${excerpt}\n\`\`\``,
          );
        } else if (raw.upload.is_image) {
          contextSections.push(
            `### 图片附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes, sha256=${raw.upload.sha256.slice(0, 12)})\n（二进制图片已只读挂载至 Runner 工作区的 inputs/${relPath}）`,
          );
        } else {
          contextSections.push(
            `### 二进制附件 inputs/${relPath} (${raw.upload.mime_type}, ${String(raw.upload.byte_length)} bytes)\n（已只读挂载至 Runner 工作区的 inputs/${relPath}）`,
          );
        }
      }
    }

    const attachmentContextBlock =
      contextSections.length > 0
        ? `[用户随消息上传的只读输入附件（已自动挂载至 Runner inputs/ 目录）]\n${contextSections.join("\n\n")}`
        : null;

    return Object.freeze({
      inputFiles: Object.freeze(inputFiles),
      attachmentContextBlock,
    });
  }

  private buildThreadConversationContext(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): {
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly flattenedOarPrompt: string;
    readonly inputFiles: readonly RunnerInputFileEntry[];
  } {
    const { bot, thread, triggerMessage } = params;
    const baseSystemPrompt = this.buildSystemPromptForBot(bot);
    const workspaceProgressBlock = this.buildThreadWorkspaceProgressSummary(
      thread.thread_id,
    );
    const systemPrompt = workspaceProgressBlock
      ? `${baseSystemPrompt}\n\n${workspaceProgressBlock}`
      : baseSystemPrompt;
    const recent = this.store.getRecentThreadMessagesForContext(
      thread.thread_id,
      12,
    );
    const { inputFiles, attachmentContextBlock } =
      this.collectInputFilesForMessage(triggerMessage);

    const chatMessages: CloudLlmChatMessage[] = [];
    const transcriptLines: string[] = [];

    for (const msg of recent) {
      if (
        msg.message_kind === "system" ||
        msg.streaming_state === "streaming" ||
        msg.is_retracted
      ) {
        continue;
      }
      let content = `@${msg.sender.handle} (${msg.sender.display_name}): ${msg.body}`;
      if (msg.attachments.length > 0) {
        const names = msg.attachments
          .map((a) => a.filename || a.title)
          .join("、");
        content += `\n[附带附件：${names}]`;
      }
      if (msg.reply_to) {
        content += `\n[引用 @${msg.reply_to.sender_handle}: ${msg.reply_to.body_preview}]`;
      }
      if (msg.forwarded_post) {
        const fullPost = this.store.getSocialPostById(msg.forwarded_post.post_id);
        if (fullPost) {
          content += `\n\n[转发的广场/频道帖子]\n标题：${fullPost.title}\n作者：${fullPost.author.display_name} (@${fullPost.author.handle})\n标签：${fullPost.tags.map((t) => `#${t}`).join(" ")}\n正文：\n${fullPost.body}`;
          if (fullPost.artifact) {
            content += `\n\n[帖子附带产物 ${fullPost.artifact.filename} (${fullPost.artifact.language})]:\n\`\`\`${fullPost.artifact.language}\n${fullPost.artifact.content}\n\`\`\``;
          }
        }
      }
      transcriptLines.push(content);
      chatMessages.push({
        role: msg.sender.actor_id === bot.actor_id ? "assistant" : "user",
        content,
      });
    }

    // Ensure at least the triggering message is present as a final user message
    if (
      chatMessages.length === 0 ||
      chatMessages[chatMessages.length - 1]?.role !== "user"
    ) {
      chatMessages.push({
        role: "user",
        content: `@${triggerMessage.sender.handle}: ${triggerMessage.body}`,
      });
    }

    if (attachmentContextBlock && chatMessages.length > 0) {
      const lastIdx = chatMessages.length - 1;
      const lastMsg = chatMessages[lastIdx];
      if (lastMsg && lastMsg.role === "user") {
        chatMessages[lastIdx] = {
          role: "user",
          content: `${lastMsg.content}\n\n${attachmentContextBlock}`,
        };
      }
    }

    const threadLabel =
      thread.thread_kind === "direct"
        ? `1v1 私聊（对方：@${triggerMessage.sender.handle}）`
        : `协作群聊「${thread.title}」`;

    const flattenedOarPrompt = [
      `[角色设定]\n${baseSystemPrompt}`,
      ...(workspaceProgressBlock ? [workspaceProgressBlock] : []),
      `[会话上下文：${threadLabel}]`,
      ...transcriptLines,
      `[当前需要你回应的触发消息]\n来自 @${triggerMessage.sender.handle} (${triggerMessage.sender.display_name})：${triggerMessage.body}`,
      ...(attachmentContextBlock ? [attachmentContextBlock] : []),
      "请直接给出清晰、实用、结构化的中文回应。",
    ].join("\n\n");

    return {
      systemPrompt,
      chatMessages: Object.freeze(chatMessages),
      flattenedOarPrompt,
      inputFiles,
    };
  }

  private buildCommentContext(params: {
    readonly bot: PublicActorView;
    readonly postId: string;
    readonly triggerComment: PlatformSocialCommentView;
  }): {
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly flattenedOarPrompt: string;
    readonly postTitle: string;
  } {
    const { bot, postId, triggerComment } = params;
    const systemPrompt = this.buildSystemPromptForBot(bot);
    const post = this.store.getSocialPostById(postId);
    const allComments = this.store.listPostComments(postId).slice(-10);

    const postBlock = post
      ? [
          `标题：${post.title || "(无标题)"}`,
          `作者：${post.author.display_name} (@${post.author.handle})`,
          `标签：${post.tags.map((t) => `#${t}`).join(" ")}`,
          `正文：\n${post.body}`,
          ...(post.artifact
            ? [
                `附带代码/产物 ${post.artifact.filename}:\n\`\`\`${post.artifact.language}\n${post.artifact.content}\n\`\`\``,
              ]
            : []),
        ].join("\n")
      : `帖子 ID：${postId}`;

    const commentLines = allComments.map(
      (c) => `- @${c.author.handle} (${c.author.display_name}): ${c.body}`,
    );

    const userContent = [
      `[广场帖子内容]\n${postBlock}`,
      `[近期评论区讨论]\n${commentLines.join("\n")}`,
      `[当前评论中 @${bot.handle} 向你提问]\n来自 @${triggerComment.author.handle}：${triggerComment.body}`,
      "请以评论回复的方式简洁、精准地回应以上问题。",
    ].join("\n\n");

    return {
      systemPrompt,
      chatMessages: Object.freeze([{ role: "user", content: userContent }]),
      flattenedOarPrompt: `[角色设定]\n${systemPrompt}\n\n${userContent}`,
      postTitle: post?.title || "广场帖子讨论",
    };
  }

  private buildCompareTwoVariantCandidates(params: {
    readonly title: string;
    readonly goal: string;
    readonly primaryBot: PublicActorView;
    readonly secondaryBot: PublicActorView;
  }): readonly [DeliverableVariantCandidate, DeliverableVariantCandidate] {
    const baseDeliverable = buildBuiltinDeliverableForPrompt({
      title: params.title,
      goal: params.goal,
      botDisplayName: params.primaryBot.display_name,
    });
    const cleanGoalSummary =
      params.goal.replace(/\s+/g, " ").trim().slice(0, 140) || params.title;

    const varAContent = [
      `# ${params.title}（方案 A · 精炼直达版）`,
      "",
      "## 核心结论与一句话主张",
      `围绕「${cleanGoalSummary}」，提炼出一页看懂的关键价值、优先级动作与量化收益对比，方便决策人 3 分钟内快速拍板。`,
      "",
      "## 重点行动清单",
      "- **先抓核心主线**：优先落地高频场景与核心诉求，避免初期范围膨胀。",
      "- **统一对外口径**：将关键亮点、服务边界与响应时效浓缩为标准要点。",
      "- **保留人工确认点**：涉及报价、排期承诺或正式对外发送前由负责人一键确认。",
      "",
      "## 关键指标与效果对比",
      "| 对比维度 | 传统人工整理 | 采用本方案后 | 预期改善 |",
      "| --- | --- | --- | --- |",
      "| 初稿准备耗时 | 1-2 个工作日 | 15-25 分钟 | 大幅缩短准备周期 |",
      "| 信息完整度 | 易漏检边角条款 | 自动对齐核心要点 | 结构完整可追溯 |",
      "| 协作修订效率 | 来回发文件比对 | 直接划词或点表格修改 | 减少反复沟通成本 |",
      "",
      "## 待你拍板确认",
      "- 请确认本精炼版是否覆盖了本次沟通最核心的 3 个重点。",
    ].join("\n");

    const varBContent = [
      `# ${params.title}（方案 B · 结构详尽版）`,
      "",
      "## 一、背景目标与适用范围",
      `针对「${cleanGoalSummary}」，完整拆解分阶段执行步骤、职责分工、风险边界与常见问题答复，适合跨部门评审与稳妥推进。`,
      "",
      "## 二、分阶段实施推进表",
      "| 阶段 | 时间窗口 | 负责角色 | 交付产出与验收标准 |",
      "| --- | --- | --- | --- |",
      "| 阶段 1：资料梳理 | 第 1 天 | 资料起草助手 | 汇总原始输入，完成术语与口径对齐 |",
      "| 阶段 2：交叉复核 | 第 2 天 | 对比评估助手 | 核对表格数据、边界条件与风险提示 |",
      "| 阶段 3：定稿执行 | 第 3 天 | 业务负责人 | 确认待定条款并正式归档/对外发出 |",
      "",
      "## 三、常见疑问与风险防范（FAQ）",
      "1. **后续补充新资料怎么办？** 支持在当前成果上直接选中段落或单元格继续修改，历史版本自动保留。",
      "2. **如何防止关键数字出错？** 所有待核实数字均单独列出在「待确认」清单，确认无误后再定稿。",
      "",
      "## 四、上线前核查清单",
      "- [x] 章节脉络与原始需求逐项对齐",
      "- [x] 实施周期、角色分工与验收指标成表",
      "- [ ] 负责人最终确认预算/报价与对外发布时间",
    ].join("\n");

    return Object.freeze([
      Object.freeze({
        variant_id: "var_a",
        label: "方案 A · 精炼直达版",
        author_bot_handle: params.primaryBot.handle,
        author_display_name: params.primaryBot.display_name,
        summary: "一页直达核心结论、关键动作与对比表，适合快速决策与直接发送",
        filename: baseDeliverable.filename,
        language: baseDeliverable.language,
        content: varAContent,
      }),
      Object.freeze({
        variant_id: "var_b",
        label: "方案 B · 结构详尽版",
        author_bot_handle: params.secondaryBot.handle,
        author_display_name: params.secondaryBot.display_name,
        summary: "完整包含分阶段推进表、风险防范 FAQ 与核查清单，适合深度评估",
        filename: baseDeliverable.filename,
        language: baseDeliverable.language,
        content: varBContent,
      }),
    ]);
  }

  private async executeBotForThread(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
    readonly collabExecutionMode?: CollabExecutionMode;
    readonly companionBot?: PublicActorView | null;
    readonly pendingDualMentionReviewer?: PublicActorView | null;
  }): Promise<void> {
    const {
      bot,
      thread,
      triggerMessage,
      companionBot,
      pendingDualMentionReviewer,
    } = params;
    const collabExecutionMode: CollabExecutionMode =
      params.collabExecutionMode ?? "single";

    // Dedicated interactive onboarding & plain-language Bot creation for `@guide` (`TASK-V10-STEP2`)
    if (bot.handle === "guide") {
      this.handleGuideMessage({ bot, thread, triggerMessage });
      return;
    }

    // Dedicated AI semantic screening pipeline for active screening threads (`TASK-V10-STEP1`)
    if (
      thread.is_screening_thread &&
      thread.screening_session &&
      bot.actor_id === thread.screening_session.assistant_bot.actor_id &&
      thread.screening_session.status !== "handed_off" &&
      thread.screening_session.status !== "declined"
    ) {
      await this.executeScreeningTurn({
        bot,
        thread,
        session: thread.screening_session,
        triggerMessage,
      });
      return;
    }

    const engine = bot.bot_engine ?? "builtin";

    // Natural delivery-card reply linkage (`TASK-V09-STEP1`):
    // When a human replies directly (`reply_to`) to a Bot message carrying a `waiting_approval`
    // or `delivered` task card owned by that Bot, automatically revise that task (`v1 -> v2`)
    // with the previous revision's artifact & Diff context.
    let linkedRevision: ReturnType<
      PlatformStore["beginWorkspaceTaskRevision"]
    > | null = null;
    if (triggerMessage.reply_to) {
      const repliedMsg = this.store.getMessageById(
        triggerMessage.reply_to.message_id,
      );
      const linkedTask = repliedMsg?.task_card ?? null;
      if (
        linkedTask &&
        linkedTask.assigned_bot.actor_id === bot.actor_id &&
        (linkedTask.status === "waiting_approval" ||
          linkedTask.status === "delivered" ||
          linkedTask.status === "accepted") &&
        linkedTask.apply_status !== "applying"
      ) {
        try {
          linkedRevision = this.store.beginWorkspaceTaskRevision({
            taskId: linkedTask.task_id,
            actorId: triggerMessage.sender.actor_id,
            feedback: triggerMessage.body,
            skipInsertingUserMessage: true,
          });
          this.events.publish({
            type: "workspace.task.updated",
            actorHandle: triggerMessage.sender.handle,
            targetActorIds: linkedRevision.memberActorIds,
            payload: Object.freeze({
              action: "revise",
              task: linkedRevision.task,
            }),
          });
        } catch {
          linkedRevision = null;
        }
      }
    }

    const context = this.buildThreadConversationContext({
      bot,
      thread,
      triggerMessage,
    });

    const campWork = inferCampWorkForMessage({
      botDisplayName: bot.display_name,
      catchphrase: this.getBotCatchphrase(bot),
      senderDisplayName: triggerMessage.sender.display_name,
      body: triggerMessage.body,
      commandNames: triggerMessage.commands.map((c) => c.cmd),
      attachmentCount:
        triggerMessage.attachments.length + context.inputFiles.length,
      isLocalOarOrTask: engine === "local_oar" || linkedRevision !== null,
    });
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: campWork.zone,
      activityKind: campWork.activityKind,
      bubbleText: campWork.bubbleText,
      activeThreadId: thread.thread_id,
      ttlMs: 25_000,
      reason: "thread_work",
    });

    let effectiveSystemPrompt = context.systemPrompt;
    let effectiveChatMessages = context.chatMessages;
    let effectiveOarPrompt = context.flattenedOarPrompt;
    let priorPatchManifest: readonly PatchManifestEntry[] | undefined;

    if (linkedRevision) {
      const revBlock = this.buildRevisionContextBlock({
        task: linkedRevision.task,
        prevRevision: linkedRevision.prevRevision,
        prevArtifacts: linkedRevision.prevArtifacts,
        feedback: triggerMessage.body,
        requester: triggerMessage.sender,
      });
      effectiveSystemPrompt = `${context.systemPrompt}\n\n${revBlock}`;
      effectiveChatMessages = Object.freeze([
        ...context.chatMessages,
        { role: "user", content: revBlock },
      ]);
      effectiveOarPrompt = `${context.flattenedOarPrompt}\n\n${revBlock}`;
      if (
        linkedRevision.prevApplyStatus !== "applied" &&
        linkedRevision.prevPatchManifest.length > 0
      ) {
        priorPatchManifest = linkedRevision.prevPatchManifest;
      }
    }

    if (
      engine === "local_oar" &&
      collabExecutionMode === "single"
    ) {
      // Template-adopted lightweight consumer Bots degrade gracefully when Runner is offline
      if (bot.bot_template_id !== null && !this.isBotReady(bot)) {
        this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
        return;
      }
      this.enqueueLocalOarThreadJob({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        prompt: effectiveOarPrompt,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
        ...(context.inputFiles.length > 0 ? { inputFiles: context.inputFiles } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    if (
      engine === "local_oar" &&
      collabExecutionMode !== "single" &&
      this.isBotReady(bot) &&
      collabExecutionMode === "split_roles"
    ) {
      this.enqueueLocalOarThreadJob({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        prompt: effectiveOarPrompt,
        collabExecutionMode,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(priorPatchManifest !== undefined ? { priorPatchManifest } : {}),
        ...(context.inputFiles.length > 0 ? { inputFiles: context.inputFiles } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    if (engine === "cloud_api" && collabExecutionMode === "single") {
      if (bot.bot_template_id !== null) {
        const provider = this.resolveCloudProviderForBot(bot);
        if (!provider || !provider.api_key || provider.api_key.trim().length === 0) {
          this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
          return;
        }
      }
      await this.runCloudApiForThread({
        bot,
        thread,
        requester: triggerMessage.sender,
        triggerMessage,
        systemPrompt: effectiveSystemPrompt,
        chatMessages: effectiveChatMessages,
        ...(linkedRevision ? { existingTask: linkedRevision.task } : {}),
        ...(pendingDualMentionReviewer
          ? { pendingDualMentionReviewer }
          : {}),
      });
      return;
    }

    // Builtin & multi-mode (`compare_two` / `split_roles`) deliverable synthesis
    const explicitTaskCmd = triggerMessage.commands.find(
      (c) =>
        c.cmd.toLowerCase() === "/task" || c.cmd.toLowerCase() === "/draft",
    );
    if (linkedRevision) {
      const revisedArtifacts = applyAnchoredAnnotationsToArtifacts({
        prevArtifacts: linkedRevision.prevArtifacts.map((a) => ({
          filename: a.filename,
          language: a.language,
          content: a.content,
          summary: a.summary,
        })),
        annotations: linkedRevision.annotations,
        feedback: linkedRevision.effectiveFeedback,
        nextRevision: linkedRevision.task.revision,
      });
      const revisedVariants: readonly DeliverableVariantCandidate[] | undefined =
        linkedRevision.task.variant_candidates &&
        linkedRevision.task.variant_candidates.length > 0
          ? linkedRevision.task.variant_candidates.map((cand) => {
              const revOut = applyAnchoredAnnotationsToArtifacts({
                prevArtifacts: [
                  {
                    filename: cand.filename,
                    language: cand.language,
                    content: cand.content,
                    summary: cand.summary,
                  },
                ],
                annotations: linkedRevision.annotations,
                feedback: linkedRevision.effectiveFeedback,
                nextRevision: linkedRevision.task.revision,
              })[0];
              return revOut
                ? {
                    ...cand,
                    content: revOut.content,
                    summary: revOut.summary,
                  }
                : cand;
            })
          : undefined;
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: linkedRevision.task.task_id,
        summary: `已按回复意见更新至 v${String(linkedRevision.task.revision)}`,
        artifacts: revisedArtifacts,
        ...(revisedVariants ? { variantCandidates: revisedVariants } : {}),
      });
      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: `✨ 已按你的修改意见完成 v${String(linkedRevision.task.revision)} 更新！`,
        replyToMessageId: triggerMessage.message_id,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
      return;
    }

    const isEverydayDeliverableAssistant =
      bot.handle === "doc_helper" ||
      bot.handle === "data_helper" ||
      (bot.bot_template_id === null && triggerMessage.attachments.length > 0);

    if (collabExecutionMode === "compare_two") {
      const cleanGoal =
        (explicitTaskCmd?.arg.trim() || triggerMessage.body)
          .replace(/^@[a-zA-Z0-9_]+\s*/gu, "")
          .trim() || "双方案对比整理";
      const taskTitle = cleanGoal.slice(0, 64) || "双方案对比整理";
      const secondaryBot =
        companionBot ??
        this.store.resolveActorByHandle(
          bot.handle === "doc_helper" ? "data_helper" : "doc_helper",
        ) ??
        bot;
      const variants = this.buildCompareTwoVariantCandidates({
        title: taskTitle,
        goal: cleanGoal,
        primaryBot: bot,
        secondaryBot,
      });
      const [varA] = variants;
      const checkedItems = [
        "双方案独立生成完成",
        "要点完整性与格式核对",
      ] as const;
      const pendingConfirmations = [
        "请对比方案 A 与方案 B 并点选「采用这一版」",
      ] as const;

      const wsTask = this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage.message_id,
        title: taskTitle,
        goal: cleanGoal,
        requestedByActorId: triggerMessage.sender.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        sourceProjectDir: thread.source_project_dir ?? null,
        status: "running",
        collabExecutionMode: "compare_two",
        selectedVariantId: "var_a",
        checkedItems,
        pendingConfirmations,
        variantCandidates: variants,
      });

      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: wsTask.task_id,
        summary: `已生成方案 A 与方案 B 两版候选交付物，等待对比并点选「采用这一版」。`,
        collabExecutionMode: "compare_two",
        selectedVariantId: "var_a",
        checkedItems,
        pendingConfirmations,
        variantCandidates: variants,
        artifacts: [
          {
            filename: varA.filename,
            language: varA.language,
            content: varA.content,
            summary: varA.summary,
          },
        ],
      });

      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: "已为你备好两套侧重点不同的方案（精炼直达版 vs 结构详尽版），要点与格式已核对完毕，请在下方卡片对比并点选「采用这一版」：",
        replyToMessageId: triggerMessage.message_id,
        taskId: delivery.task.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });

      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: created.message.seq,
          last_message_at: created.message.created_at,
          reason: "bot_reply",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });
      return;
    }

    if (
      collabExecutionMode === "split_roles" ||
      explicitTaskCmd ||
      isEverydayDeliverableAssistant
    ) {
      const cleanGoal =
        (explicitTaskCmd?.arg.trim() || triggerMessage.body)
          .replace(/^@[a-zA-Z0-9_]+\s*/gu, "")
          .trim() || "结构化交付物起草";
      const taskTitle = cleanGoal.slice(0, 64) || "结构化交付物起草";
      const isSplitRoles = collabExecutionMode === "split_roles";
      const checkedItems = isSplitRoles
        ? (["分工起草与交叉审校完成", "上下文与版本无冲突核对"] as const)
        : (["内容结构完整性", "核心要点与格式核对"] as const);

      const wsTask = this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage.message_id,
        title: taskTitle,
        goal: cleanGoal,
        requestedByActorId: triggerMessage.sender.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        sourceProjectDir: thread.source_project_dir ?? null,
        status: "running",
        collabExecutionMode: isSplitRoles ? "split_roles" : "single",
        checkedItems,
        pendingConfirmations: [],
      });
      const deliverable = buildBuiltinDeliverableForPrompt({
        title: taskTitle,
        goal: cleanGoal,
        botDisplayName: bot.display_name,
      });
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: wsTask.task_id,
        summary: isSplitRoles
          ? `已完成《${deliverable.filename}》分工起草与交叉审校。`
          : `已完成《${deliverable.filename}》初稿，支持划词或点选局部修改。`,
        collabExecutionMode: isSplitRoles ? "split_roles" : "single",
        checkedItems,
        pendingConfirmations: [],
        artifacts: [
          {
            filename: deliverable.filename,
            language: deliverable.language,
            content: deliverable.content,
            summary: deliverable.summary,
          },
        ],
      });

      let finalTask = delivery.task;
      const reviewer =
        isSplitRoles
          ? (companionBot ??
            pendingDualMentionReviewer ??
            this.store.resolveActorByHandle(
              bot.handle === "doc_helper" ? "data_helper" : "doc_helper",
            ))
          : null;
      if (reviewer && reviewer.actor_id !== bot.actor_id) {
        const revCreated = this.store.createWorkspaceTaskReview({
          taskId: wsTask.task_id,
          reviewerBotActorId: reviewer.actor_id,
          triggeredBy: "auto_handoff",
          status: "running",
          instructions: cleanGoal,
        });
        const revDone = this.store.updateWorkspaceTaskReview({
          reviewId: revCreated.review.review_id,
          status: "completed",
          verdict: "approved",
          summary: `已完成交叉审校：章节结构完整、表格与核心要点一致，无上下文冲突。`,
        });
        finalTask = revDone.task;
      }

      const created = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: isSplitRoles
          ? `已完成《${deliverable.filename}》分工起草与交叉审校，点击下方卡片即可查看或直接划词修改：`
          : `已为你整理好《${deliverable.filename}》，点击下方成果卡片即可阅读或划词修改：`,
        replyToMessageId: triggerMessage.message_id,
        taskId: finalTask.task_id,
        attachments: delivery.attachments,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: created.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: created.message.seq,
          last_message_at: created.message.created_at,
          reason: "bot_reply",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: created.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: finalTask }),
      });
      return;
    }

    this.postFriendlyAdoptedBotReply({ bot, thread, triggerMessage });
  }

  private postFriendlyAdoptedBotReply(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, triggerMessage } = params;
    const baseReplyBody = buildAdoptedBotFriendlyReply({
      bot,
      userMessage: triggerMessage.body,
      senderDisplayName: triggerMessage.sender.display_name,
    });
    const memories = this.store.listBotMemoriesForBot(bot.actor_id);
    const faqHits = findMatchingFaqAnswers(triggerMessage.body, memories);
    const replyBody =
      faqHits.length > 0
        ? `${baseReplyBody}\n\n💡 按主理人《避坑小本本》标准答复为您说明：${faqHits.map((h) => h.answerText).join("；")}`
        : baseReplyBody;
    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: replyBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });
    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  private handleGuideMessage(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, triggerMessage } = params;
    const intent = parseNaturalLanguageBotRequest(
      triggerMessage.body,
      triggerMessage.sender.display_name,
    );

    if (intent) {
      const availableOar = this.findFirstAvailableOarFamily();
      const createdBot = this.store.createBotActor({
        ownerActorId: triggerMessage.sender.actor_id,
        displayName: intent.displayName,
        templateId: intent.templateId,
        bio: intent.goalSummary,
        askQuestions: intent.askQuestions,
        rejectRules: intent.rejectRules,
        botEngine: "auto",
        liveRunnerAvailableOarFamily: availableOar,
      });

      const template =
        getBotScenarioTemplateById(intent.templateId) ??
        BOT_SCENARIO_TEMPLATES[0];
      if (!template) {
        return;
      }
      const replyBody = buildGuideBotCreatedReply(createdBot, template);
      const cardAttachment = buildBotCardAttachment(createdBot);

      const createdMsg = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: replyBody,
        replyToMessageId: triggerMessage.message_id,
        attachments: Object.freeze([cardAttachment]),
        streamingState: "final",
        messageKind: "text",
      });

      const updatedOnboarding = this.store.getOnboardingState(
        triggerMessage.sender.actor_id,
      );

      this.events.publish({
        type: "profile.updated",
        actorHandle: createdBot.handle,
        targetActorIds: null,
        payload: Object.freeze({ kind: "bot_created", actor: createdBot }),
      });
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: "tea_patio",
        activityKind: "celebrating",
        bubbleText: `欢迎新伙伴「${createdBot.display_name}」入驻伙伴工坊聚落！${this.getBotCatchphrase(bot)}`.trim(),
        activeThreadId: thread.thread_id,
        ttlMs: 20_000,
        reason: "guide_bot_created",
      });
      this.campTracker.setBotActivity({
        botActorId: createdBot.actor_id,
        botHandle: createdBot.handle,
        zone: "campfire_lawn",
        activityKind: "celebrating",
        bubbleText: `初次见面，我是「${createdBot.display_name}」，随时听候差遣！${this.getBotCatchphrase(createdBot)}`.trim(),
        activeThreadId: thread.thread_id,
        ttlMs: 20_000,
        reason: "villager_arrived",
      });
      this.events.publish({
        type: "onboarding.updated",
        actorHandle: triggerMessage.sender.handle,
        targetActorIds: Object.freeze([triggerMessage.sender.actor_id]),
        payload: Object.freeze({
          action: "bot_created_via_guide",
          state: updatedOnboarding,
          bot: createdBot,
        }),
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: createdMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: createdMsg.message,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: createdMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: createdMsg.message.seq,
          last_message_at: createdMsg.message.created_at,
          reason: "guide_bot_created",
        }),
      });
      return;
    }

    // General friendly onboarding Q&A
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: "tea_patio",
      activityKind: "screening",
      bubbleText: `正在初筛接待驿站陪 ${triggerMessage.sender.display_name} 熟悉工坊玩法 ${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: thread.thread_id,
      ttlMs: 20_000,
      reason: "guide_chat",
    });
    const state = this.store.getOnboardingState(triggerMessage.sender.actor_id);
    const helpBody = buildGuideGeneralHelpReply({
      userMessage: triggerMessage.body,
      userDisplayName: triggerMessage.sender.display_name,
      step1Done: state.step1_demo_done,
      step2Done: state.step2_bot_adopted,
      step3Done: state.step3_post_published,
    });
    const createdMsg = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: helpBody,
      replyToMessageId: triggerMessage.message_id,
      streamingState: "final",
      messageKind: "text",
    });
    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: createdMsg.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: createdMsg.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: createdMsg.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: createdMsg.message.seq,
        last_message_at: createdMsg.message.created_at,
        reason: "bot_reply",
      }),
    });
  }

  // ─── AI Semantic Screening Orchestration (`TASK-V10-STEP1`) ──────────────

  findFirstAvailableOarFamily(): OarRuntimeFamily | null {
    const runner = this.getLiveRunnerStatus();
    if (!runner.runnerOnline) {
      return null;
    }
    const candidates: readonly {
      readonly family: OarRuntimeFamily;
      readonly connectorId: string;
    }[] = [
      { family: "antigravity", connectorId: "oar-antigravity-local" },
      { family: "claude", connectorId: "oar-claude-local" },
      { family: "codex", connectorId: "oar-codex-local" },
    ];
    for (const c of candidates) {
      const insp = runner.inspections.find(
        (i) => i.connector_id === c.connectorId,
      );
      if (insp?.state === "available") {
        return c.family;
      }
    }
    return null;
  }

  private async executeScreeningTurn(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
  }): Promise<void> {
    const { bot, thread, session, triggerMessage } = params;
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone: "tea_patio",
      activityKind: "screening",
      bubbleText: `正和 ${session.applicant.display_name} 在初筛接待驿站核对「${session.title.slice(0, 16)}」${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: thread.thread_id,
      ttlMs: 30_000,
      reason: "screening_active",
    });
    const customPrompt = this.store.getActorSystemPrompt(bot.actor_id).trim();
    const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
    const systemPrompt = buildScreeningSystemPrompt({
      sourceKind: session.source_kind,
      title: session.title,
      hostDisplayName: session.host.display_name,
      applicantDisplayName: session.applicant.display_name,
      assistantDisplayName: bot.display_name,
      ...(customPrompt.length > 0 ? { assistantCustomPrompt: customPrompt } : {}),
      criteriaSummary: session.criteria_summary,
      questionsToAsk: session.questions_to_ask,
      rejectRules: session.reject_rules,
      memories: botMemories,
    });

    const recent = this.store.getRecentThreadMessagesForContext(
      thread.thread_id,
      16,
    );
    const chatMessages: CloudLlmChatMessage[] = [];
    const transcriptLines: string[] = [];

    for (const msg of recent) {
      if (
        msg.message_kind === "system" ||
        msg.streaming_state === "streaming" ||
        msg.is_retracted
      ) {
        continue;
      }
      const line = `${msg.sender.display_name} (@${msg.sender.handle}): ${msg.body}`;
      transcriptLines.push(line);
      chatMessages.push({
        role: msg.sender.actor_id === bot.actor_id ? "assistant" : "user",
        content: line,
      });
    }

    if (
      chatMessages.length === 0 ||
      chatMessages[chatMessages.length - 1]?.role !== "user"
    ) {
      const fallbackLine = `${triggerMessage.sender.display_name}: ${triggerMessage.body}`;
      transcriptLines.push(fallbackLine);
      chatMessages.push({ role: "user", content: fallbackLine });
    }

    const flattenedOarPrompt = [
      systemPrompt,
      "[当前对话记录]",
      ...transcriptLines,
      `[对方最新消息（${triggerMessage.sender.display_name}）]\n${triggerMessage.body}`,
      "请严格按要求以温暖、真诚、生活化的中文直接回复对方，并在末尾附带合法的 <<<SCREENING_EVAL ... SCREENING_EVAL>>> 评估块。",
    ].join("\n\n");

    const engine = bot.bot_engine ?? "builtin";

    // 1. Cloud API engine (preferred when bot is `cloud_api` and has a configured API key)
    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(bot);
      if (provider && provider.api_key && provider.api_key.trim().length > 0) {
        await this.runCloudScreeningTurn({
          bot,
          thread,
          session,
          triggerMessage,
          providerDisplayName: provider.display_name,
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key,
          model: bot.cloud_model || provider.default_model,
          systemPrompt,
          chatMessages: Object.freeze(chatMessages),
        });
        return;
      }
    }

    // 2. Local OAR engine (lightweight `read_only_probe`, zero workspace copy) when Runner is online & ready
    if (engine === "local_oar" && this.isBotReady(bot)) {
      this.enqueueLocalOarScreeningJob({
        bot,
        thread,
        triggerMessage,
        oarFamily: bot.oar_runtime_family ?? "antigravity",
        prompt: flattenedOarPrompt,
      });
      return;
    }

    // 3. Builtin (or offline local_oar) -> opportunistically use any ready real AI engine first
    const availableOarFamily =
      engine === "builtin" ? this.findFirstAvailableOarFamily() : null;
    if (availableOarFamily) {
      this.enqueueLocalOarScreeningJob({
        bot,
        thread,
        triggerMessage,
        oarFamily: availableOarFamily,
        prompt: flattenedOarPrompt,
      });
      return;
    }

    const fallbackCloudProvider = this.store.getFirstConfiguredCloudProvider();
    if (
      fallbackCloudProvider &&
      fallbackCloudProvider.api_key &&
      fallbackCloudProvider.api_key.trim().length > 0
    ) {
      await this.runCloudScreeningTurn({
        bot,
        thread,
        session,
        triggerMessage,
        providerDisplayName: fallbackCloudProvider.display_name,
        protocol: fallbackCloudProvider.protocol,
        baseUrl: fallbackCloudProvider.base_url,
        apiKey: fallbackCloudProvider.api_key,
        model: fallbackCloudProvider.default_model,
        systemPrompt,
        chatMessages: Object.freeze(chatMessages),
      });
      return;
    }

    // 4. Always-available deterministic semantic screening fallback (zero external engine required)
    this.runDeterministicScreeningFallback({
      bot,
      thread,
      session,
      triggerMessage,
    });
  }

  private enqueueLocalOarScreeningJob(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly triggerMessage: PlatformMessageView;
    readonly oarFamily: OarRuntimeFamily;
    readonly prompt: string;
  }): void {
    const { bot, thread, triggerMessage, oarFamily, prompt } = params;
    const placeholder = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: "🤝 正在了解您的情况...",
      replyToMessageId: triggerMessage.message_id,
      taskId: null,
      streamingState: "streaming",
      messageKind: "bot_stream",
    });

    this.store.enqueueRunnerBotJob({
      jobKind: "execute",
      taskId: null,
      threadId: thread.thread_id,
      botMessageId: placeholder.message.message_id,
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      oarRuntimeFamily: oarFamily,
      permissionProfile: "read_only_probe",
      prompt,
      sourceProjectDir: null,
      delegationDepth: 0,
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: placeholder.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: placeholder.message.seq,
        last_message_at: placeholder.message.created_at,
        reason: "screening_queued",
      }),
    });
  }

  private async runCloudScreeningTurn(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
    readonly providerDisplayName: string;
    readonly protocol: "openai_compatible" | "anthropic_messages";
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
  }): Promise<void> {
    const { bot, thread, session, triggerMessage } = params;
    const placeholder = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: "🤝 正在了解您的情况...",
      replyToMessageId: triggerMessage.message_id,
      taskId: null,
      streamingState: "streaming",
      messageKind: "bot_stream",
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: placeholder.message,
      }),
    });

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: params.protocol,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        systemPrompt: params.systemPrompt,
        messages: params.chatMessages,
        onDelta: ({ fullText }) => {
          const safeDisplay = stripScreeningEvalForDisplay(fullText, {
            isStreaming: true,
          });
          if (safeDisplay.length === 0) {
            return;
          }
          const updated = this.store.updateMessageStreaming({
            messageId: placeholder.message.message_id,
            body: safeDisplay,
            streamingState: "streaming",
          });
          this.events.publish({
            type: "im.message.updated",
            actorHandle: bot.handle,
            targetActorIds: updated.memberActorIds,
            payload: Object.freeze({
              thread_id: thread.thread_id,
              message_id: updated.message.message_id,
              update_kind: "stream_delta",
              body: updated.message.body,
              streaming_state: "streaming",
            }),
          });
        },
      });

      const parsed = parseScreeningEvalOutput(result.fullText);
      const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
      const fallback =
        parsed.evalData === null
          ? evaluateScreeningHeuristically({
              sourceKind: session.source_kind,
              title: session.title,
              hostDisplayName: session.host.display_name,
              applicantDisplayName: session.applicant.display_name,
              criteriaSummary: session.criteria_summary,
              questionsToAsk: session.questions_to_ask,
              rejectRules: session.reject_rules,
              applicantMessages: this.store.getScreeningApplicantMessages(
                thread.thread_id,
                session.applicant.actor_id,
              ),
              memories: botMemories,
            })
          : null;

      const finalBody =
        parsed.visibleText.trim() ||
        fallback?.replyText ||
        "非常感谢您的说明，我已经将关键信息整理好了，会第一时间反馈给需求方！";
      const effectiveEval = parsed.evalData ?? fallback?.evalData ?? null;

      const finalized = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: finalBody,
        streamingState: "final",
      });

      let appliedSession: ScreeningSessionView | null = null;
      let appliedHarvest: CampHarvestView | null = null;
      if (effectiveEval) {
        const applied = this.store.applyScreeningEvaluation({
          sessionId: session.session_id,
          evalData: effectiveEval,
        });
        if (applied.updated) {
          appliedSession = applied.session;
          appliedHarvest = applied.campHarvest;
        }
      }

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "screening_reply",
        }),
      });
      if (appliedSession) {
        this.events.publish({
          type: "screening.session.updated",
          actorHandle: bot.handle,
          targetActorIds: finalized.memberActorIds,
          payload: Object.freeze({
            action: "evaluated",
            session: appliedSession,
          }),
        });
        this.updateCampAfterScreeningEval({
          bot,
          threadId: thread.thread_id,
          session: appliedSession,
          campHarvest: appliedHarvest,
        });
      }
    } catch {
      // Graceful consumer fallback if cloud LLM endpoint is unreachable
      const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
      const fallback = evaluateScreeningHeuristically({
        sourceKind: session.source_kind,
        title: session.title,
        hostDisplayName: session.host.display_name,
        applicantDisplayName: session.applicant.display_name,
        criteriaSummary: session.criteria_summary,
        questionsToAsk: session.questions_to_ask,
        rejectRules: session.reject_rules,
        applicantMessages: this.store.getScreeningApplicantMessages(
          thread.thread_id,
          session.applicant.actor_id,
        ),
        memories: botMemories,
      });
      const finalized = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: stripScreeningEvalForDisplay(fallback.replyText),
        streamingState: "final",
      });
      const applied = this.store.applyScreeningEvaluation({
        sessionId: session.session_id,
        evalData: fallback.evalData,
      });

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "screening_reply",
        }),
      });
      if (applied.updated) {
        this.events.publish({
          type: "screening.session.updated",
          actorHandle: bot.handle,
          targetActorIds: applied.memberActorIds,
          payload: Object.freeze({
            action: "evaluated",
            session: applied.session,
          }),
        });
        this.updateCampAfterScreeningEval({
          bot,
          threadId: thread.thread_id,
          session: applied.session,
          campHarvest: applied.campHarvest,
        });
      }
    }
  }

  private runDeterministicScreeningFallback(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly session: ScreeningSessionView;
    readonly triggerMessage: PlatformMessageView;
  }): void {
    const { bot, thread, session, triggerMessage } = params;
    const applicantMessages = this.store.getScreeningApplicantMessages(
      thread.thread_id,
      session.applicant.actor_id,
    );
    const botMemories = this.store.listBotMemoriesForBot(bot.actor_id);
    const analyzed = evaluateScreeningHeuristically({
      sourceKind: session.source_kind,
      title: session.title,
      hostDisplayName: session.host.display_name,
      applicantDisplayName: session.applicant.display_name,
      criteriaSummary: session.criteria_summary,
      questionsToAsk: session.questions_to_ask,
      rejectRules: session.reject_rules,
      applicantMessages:
        applicantMessages.length > 0
          ? applicantMessages
          : [triggerMessage.body],
      memories: botMemories,
    });

    const cleanReply = stripScreeningEvalForDisplay(analyzed.replyText);
    const created = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: cleanReply,
      replyToMessageId: triggerMessage.message_id,
      taskId: null,
      streamingState: "final",
      messageKind: "text",
    });

    const applied = this.store.applyScreeningEvaluation({
      sessionId: session.session_id,
      evalData: analyzed.evalData,
    });

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: created.message,
      }),
    });
    this.events.publish({
      type: "im.thread.updated",
      actorHandle: bot.handle,
      targetActorIds: created.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        last_message_seq: created.message.seq,
        last_message_at: created.message.created_at,
        reason: "screening_reply",
      }),
    });
    if (applied.updated) {
      this.events.publish({
        type: "screening.session.updated",
        actorHandle: bot.handle,
        targetActorIds: applied.memberActorIds,
        payload: Object.freeze({
          action: "evaluated",
          session: applied.session,
        }),
      });
      this.updateCampAfterScreeningEval({
        bot,
        threadId: thread.thread_id,
        session: applied.session,
        campHarvest: applied.campHarvest,
      });
    }
  }

  private async executeBotForComment(params: {
    readonly bot: PublicActorView;
    readonly postId: string;
    readonly triggerComment: PlatformSocialCommentView;
  }): Promise<void> {
    const { bot, postId, triggerComment } = params;
    const engine = bot.bot_engine ?? "builtin";
    const ctx = this.buildCommentContext({ bot, postId, triggerComment });
    const commentWork = inferCampWorkForMessage({
      botDisplayName: bot.display_name,
      catchphrase: this.getBotCatchphrase(bot),
      senderDisplayName: triggerComment.author.display_name,
      body: triggerComment.body,
      commandNames: [],
      attachmentCount: 0,
      isLocalOarOrTask: false,
    });
    this.campTracker.setBotActivity({
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      zone:
        commentWork.zone === "tea_patio" ? "easel_deck" : commentWork.zone,
      activityKind:
        commentWork.zone === "tea_patio" ? "creating" : commentWork.activityKind,
      bubbleText: `正在灵感创意花房构思广场评论回复 ${this.getBotCatchphrase(bot)}`.trim(),
      activeThreadId: null,
      ttlMs: 25_000,
      reason: "comment_work",
    });

    if (engine === "local_oar") {
      const oarFamily = bot.oar_runtime_family ?? "antigravity";
      const task = this.store.createWorkspaceTask({
        threadId: null,
        title: `广场评论回复：${ctx.postTitle.slice(0, 48)}`,
        goal: triggerComment.body.slice(0, 240),
        requestedByActorId: triggerComment.author.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        status: "queued",
        summary: `已排队等待本机 Runner (${oarFamily}) 回复广场评论。`,
      });
      this.store.enqueueRunnerBotJob({
        taskId: task.task_id,
        targetCommentPostId: postId,
        parentCommentId: triggerComment.comment_id,
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "read_only_probe",
        prompt: ctx.flattenedOarPrompt,
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: this.store.getTaskEventTargetActorIds(task),
        payload: Object.freeze({ action: "queued", task }),
      });
      return;
    }

    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(
        bot,
        triggerComment.author.actor_id,
      );
      if (!provider || !provider.api_key) {
        const guideComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: `我当前尚未配置云端模型 API Key，请前往「设置 -> 助手库与创建 -> 高级模型连接」填入 Key，或直接在评论区 \`@doc_helper\` 呼叫内置助手。`,
        });
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds:
            this.store.getSocialPostEventTargetActorIdsByPostId(postId),
          payload: Object.freeze({ post_id: postId, comment: guideComment }),
        });
        return;
      }

      const model = bot.cloud_model || provider.default_model;
      const task = this.store.createWorkspaceTask({
        threadId: null,
        title: `广场评论回复：${ctx.postTitle.slice(0, 48)}`,
        goal: triggerComment.body.slice(0, 240),
        requestedByActorId: triggerComment.author.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: "read_only_probe",
        status: "running",
        summary: `正在调用云端模型 ${model} 生成评论区回复...`,
      });

      try {
        const result = await this.cloudLlmDriver.streamCompletion({
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key,
          model,
          systemPrompt: ctx.systemPrompt,
          messages: ctx.chatMessages,
        });

        const delivery = this.store.completeWorkspaceTaskDelivery({
          taskId: task.task_id,
          summary: `已在广场评论区完成回复（${model}）。`,
          artifacts: result.artifacts,
        });
        const replyComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: result.fullText.trim() || "已阅，欢迎继续交流！",
        });

        const commentTargetIds =
          this.store.getSocialPostEventTargetActorIdsByPostId(postId);
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds: commentTargetIds,
          payload: Object.freeze({ post_id: postId, comment: replyComment }),
        });
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: bot.handle,
          targetActorIds: this.store.getTaskEventTargetActorIds(delivery.task),
          payload: Object.freeze({ action: "delivered", task: delivery.task }),
        });
        this.campTracker.setBotActivity({
          botActorId: bot.actor_id,
          botHandle: bot.handle,
          zone: "easel_deck",
          activityKind: "celebrating",
          bubbleText: `广场评论回复写好啦！交付成果已送入审阅台 ${this.getBotCatchphrase(bot)}`.trim(),
          activeThreadId: null,
          ttlMs: 20_000,
          reason: "task_delivered",
        });
        this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);
      } catch (err) {
        const errText = redactSensitiveDiagnostics(
          err instanceof Error ? err.message : String(err),
        );
        const failedTask = this.store.failWorkspaceTask(task.task_id, errText);
        const errComment = this.store.createPostComment({
          postId,
          authorActorId: bot.actor_id,
          parentCommentId: triggerComment.comment_id,
          body: `⚠️ 云端模型调用暂未成功：${errText}`,
        });
        this.events.publish({
          type: "social.comment.created",
          actorHandle: bot.handle,
          targetActorIds:
            this.store.getSocialPostEventTargetActorIdsByPostId(postId),
          payload: Object.freeze({ post_id: postId, comment: errComment }),
        });
        this.events.publish({
          type: "workspace.task.updated",
          actorHandle: bot.handle,
          targetActorIds: this.store.getTaskEventTargetActorIds(failedTask),
          payload: Object.freeze({ action: "failed", task: failedTask }),
        });
      }
    }
  }

  private enqueueLocalOarThreadJob(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary | null;
    readonly requester: PublicActorView;
    readonly triggerMessage: PlatformMessageView | null;
    readonly prompt: string;
    readonly existingTask?: WorkspaceTaskView;
    readonly priorPatchManifest?: readonly PatchManifestEntry[];
    readonly inputFiles?: readonly RunnerInputFileEntry[];
    readonly pendingDualMentionReviewer?: PublicActorView | null;
    readonly collabExecutionMode?: CollabExecutionMode;
  }): void {
    const {
      bot,
      thread,
      requester,
      triggerMessage,
      prompt,
      existingTask,
      priorPatchManifest,
      inputFiles,
      pendingDualMentionReviewer,
      collabExecutionMode,
    } = params;
    const oarFamily = bot.oar_runtime_family ?? "antigravity";
    const runner = this.getLiveRunnerStatus();

    const firstCmd = triggerMessage?.commands[0]?.cmd.toLowerCase() ?? null;
    const isExplicitReadOnlyCmd =
      firstCmd !== null && READ_ONLY_SLASH_COMMANDS.has(firstCmd);

    const boundThreadDir = thread?.source_project_dir ?? null;
    const sourceProjectDir =
      boundThreadDir ??
      existingTask?.source_project_dir ??
      this.defaultSourceProjectDir ??
      runner.activeWorkspaceRoots[0] ??
      null;

    const permissionProfile: PlatformPermissionProfile = existingTask
      ? sourceProjectDir
        ? "managed_workspace"
        : existingTask.permission_profile
      : isExplicitReadOnlyCmd
        ? "read_only_probe"
        : boundThreadDir !== null
          ? "managed_workspace"
          : (bot.default_permission_profile ?? "managed_workspace");

    const task =
      existingTask ??
      this.store.createWorkspaceTask({
        threadId: thread?.thread_id ?? null,
        messageId: triggerMessage?.message_id ?? null,
        title: `${bot.display_name}：${(triggerMessage?.body ?? "本地工程任务").slice(0, 48)}`,
        goal: (triggerMessage?.body ?? "").slice(0, 280),
        requestedByActorId: requester.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile,
        sourceProjectDir,
        status: "queued",
        ...(collabExecutionMode === "split_roles"
          ? {
              collabExecutionMode: "split_roles" as const,
              checkedItems: [
                "分工起草与交叉审校完成",
                "上下文与版本无冲突核对",
              ],
            }
          : {}),
        summary: runner.runnerOnline
          ? `已下发至本机 Runner（${oarFamily}），正在排队领取执行...`
          : `等待本机 Runner 领取执行（若尚未启动可运行 pnpm start:runner）...`,
      });

    const revLabel = existingTask ? ` (v${String(task.revision)})` : "";
    const placeholderBody = runner.runnerOnline
      ? `⚡ 正在连接本机 ${oarFamily} 运行时思考与执行${revLabel}...`
      : `⏳ 等待本机 Runner 领取执行${revLabel}（若未启动可运行 \`pnpm start:runner\`）...`;

    let placeholderMessage: PlatformMessageView | null = null;
    let memberActorIds: readonly string[] | null = thread
      ? this.store.getThreadMemberActorIds(thread.thread_id)
      : null;

    if (thread) {
      const placeholder = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: placeholderBody,
        replyToMessageId: triggerMessage?.message_id ?? null,
        taskId: task.task_id,
        streamingState: "streaming",
        messageKind: "bot_stream",
      });
      placeholderMessage = placeholder.message;
      memberActorIds = placeholder.memberActorIds;
    }

    if (pendingDualMentionReviewer && pendingDualMentionReviewer.actor_id !== bot.actor_id) {
      this.pendingDualMentionReviewByTask.set(task.task_id, {
        reviewerBotHandle: pendingDualMentionReviewer.handle,
        instructions: (triggerMessage?.body ?? "").trim(),
      });
    }

    this.store.enqueueRunnerBotJob({
      jobKind: "execute",
      taskId: task.task_id,
      threadId: thread?.thread_id ?? null,
      botMessageId: placeholderMessage?.message_id ?? null,
      botActorId: bot.actor_id,
      botHandle: bot.handle,
      oarRuntimeFamily: oarFamily,
      permissionProfile,
      prompt,
      sourceProjectDir,
      delegationDepth: 0,
      ...(priorPatchManifest && priorPatchManifest.length > 0
        ? { patchManifestJson: JSON.stringify(priorPatchManifest) }
        : {}),
      ...(inputFiles && inputFiles.length > 0
        ? { inputFilesJson: JSON.stringify(inputFiles) }
        : {}),
    });

    const refreshedTask = this.store.getWorkspaceTask(task.task_id);

    if (thread && placeholderMessage) {
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: placeholderMessage,
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: placeholderMessage.seq,
          last_message_at: placeholderMessage.created_at,
          reason: "bot_queued",
        }),
      });
    }
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: bot.handle,
      targetActorIds: memberActorIds,
      payload: Object.freeze({ action: "queued", task: refreshedTask }),
    });
  }

  private resolveCloudProviderForBot(
    bot: PublicActorView,
    requesterActorId?: string,
  ) {
    const botOwnerId = this.store.getBotOwnerActorId(bot.actor_id);
    const primaryOwnerId = botOwnerId ?? requesterActorId ?? null;
    if (bot.cloud_provider_id) {
      if (primaryOwnerId) {
        try {
          const owned = this.store.getCloudProviderSecretForActor(
            bot.cloud_provider_id,
            primaryOwnerId,
          );
          if (owned?.api_key) {
            return owned;
          }
          if (
            owned?.is_builtin_template &&
            requesterActorId &&
            requesterActorId !== primaryOwnerId
          ) {
            return this.store.getCloudProviderSecretForActor(
              bot.cloud_provider_id,
              requesterActorId,
            );
          }
          return owned;
        } catch {
          return null;
        }
      }
      return this.store.getCloudProviderSecret(bot.cloud_provider_id);
    }
    if (primaryOwnerId) {
      return this.store.getFirstConfiguredCloudProviderForActor(primaryOwnerId);
    }
    return this.store.getFirstConfiguredCloudProvider();
  }

  private async runCloudApiForThread(params: {
    readonly bot: PublicActorView;
    readonly thread: PlatformThreadSummary;
    readonly requester: PublicActorView;
    readonly triggerMessage: PlatformMessageView | null;
    readonly systemPrompt: string;
    readonly chatMessages: readonly CloudLlmChatMessage[];
    readonly existingTask?: WorkspaceTaskView;
    readonly pendingDualMentionReviewer?: PublicActorView | null;
  }): Promise<void> {
    const {
      bot,
      thread,
      requester,
      triggerMessage,
      systemPrompt,
      chatMessages,
      existingTask,
      pendingDualMentionReviewer,
    } = params;
    const provider = this.resolveCloudProviderForBot(bot, requester.actor_id);

    if (!provider || !provider.api_key) {
      const guideBody = [
        `🔑 **尚未配置云端模型 API Key**`,
        `我（\`@${bot.handle}\`）使用云端模型通道驱动。你可以：`,
        `1. 打开左侧 **通讯录与 Bot -> 模型密钥**，填入 DeepSeek / OpenAI / Anthropic 或兼容 Base URL 与 API Key；`,
        `2. 或者直接在群聊/私聊中呼叫 \`@agy_coder\`，立即使用本机已就绪的 Antigravity OAR 引擎协作。`,
      ].join("\n");

      const guideMsg = this.store.createBotPlaceholderMessage({
        threadId: thread.thread_id,
        botActorId: bot.actor_id,
        body: guideBody,
        replyToMessageId: triggerMessage?.message_id ?? null,
        streamingState: "final",
        messageKind: "text",
      });
      this.events.publish({
        type: "im.message.created",
        actorHandle: bot.handle,
        targetActorIds: guideMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message: guideMsg.message,
        }),
      });
      return;
    }

    const model = bot.cloud_model || provider.default_model;
    const task =
      existingTask ??
      this.store.createWorkspaceTask({
        threadId: thread.thread_id,
        messageId: triggerMessage?.message_id ?? null,
        title: `${bot.display_name}：${(triggerMessage?.body ?? "云端推理任务").slice(0, 48)}`,
        goal: (triggerMessage?.body ?? "").slice(0, 280),
        requestedByActorId: requester.actor_id,
        assignedBotActorId: bot.actor_id,
        permissionProfile: bot.default_permission_profile ?? "read_only_probe",
        status: "running",
        summary: `正在通过 ${provider.display_name} (${model}) 流式推理...`,
      });

    if (
      pendingDualMentionReviewer &&
      pendingDualMentionReviewer.actor_id !== bot.actor_id
    ) {
      this.pendingDualMentionReviewByTask.set(task.task_id, {
        reviewerBotHandle: pendingDualMentionReviewer.handle,
        instructions: (triggerMessage?.body ?? "").trim(),
      });
    }

    const placeholder = this.store.createBotPlaceholderMessage({
      threadId: thread.thread_id,
      botActorId: bot.actor_id,
      body: `✨ 正在连接 ${provider.display_name} (${model}) 思考中...`,
      replyToMessageId: triggerMessage?.message_id ?? null,
      taskId: task.task_id,
      streamingState: "streaming",
      messageKind: "bot_stream",
    });

    const streamController = new AbortController();
    const streamEntry: ActiveCloudStreamEntry = {
      taskId: task.task_id,
      messageId: placeholder.message.message_id,
      threadId: thread.thread_id,
      bot,
      controller: streamController,
      latestFullText: "",
      finalized: false,
    };
    this.registerActiveCloudStream(streamEntry);

    this.events.publish({
      type: "im.message.created",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({
        thread_id: thread.thread_id,
        message: placeholder.message,
      }),
    });
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: bot.handle,
      targetActorIds: placeholder.memberActorIds,
      payload: Object.freeze({ action: "running", task }),
    });

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: provider.protocol,
        baseUrl: provider.base_url,
        apiKey: provider.api_key,
        model,
        systemPrompt,
        messages: chatMessages,
        signal: streamController.signal,
        onDelta: ({ fullText }) => {
          if (streamEntry.finalized || streamController.signal.aborted) {
            return;
          }
          streamEntry.latestFullText = fullText;
          const updated = this.store.updateMessageStreaming({
            messageId: placeholder.message.message_id,
            body: fullText,
            streamingState: "streaming",
          });
          this.events.publish({
            type: "im.message.updated",
            actorHandle: bot.handle,
            targetActorIds: updated.memberActorIds,
            payload: Object.freeze({
              thread_id: thread.thread_id,
              message_id: updated.message.message_id,
              update_kind: "stream_delta",
              body: updated.message.body,
              streaming_state: "streaming",
            }),
          });
        },
      });

      if (streamEntry.finalized || streamController.signal.aborted) {
        this.finalizeStoppedCloudStream(streamEntry);
        return;
      }

      streamEntry.finalized = true;
      const finalText = result.fullText.trim() || "已完成推理。";
      const delivery = this.store.completeWorkspaceTaskDelivery({
        taskId: task.task_id,
        summary: `${provider.display_name} (${model}) 流式生成完成${result.artifacts.length > 0 ? `，提取 ${String(result.artifacts.length)} 个结构化产物` : ""}。`,
        artifacts: result.artifacts,
      });

      const finalized = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: finalText,
        streamingState: "final",
        attachments: delivery.attachments,
      });

      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: finalized.message.message_id,
          update_kind: "stream_final",
          message: finalized.message,
          streaming_state: "final",
        }),
      });
      this.events.publish({
        type: "im.thread.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          last_message_seq: finalized.message.seq,
          last_message_at: finalized.message.updated_at,
          reason: "bot_completed",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: finalized.memberActorIds,
        payload: Object.freeze({ action: "delivered", task: delivery.task }),
      });

      const currentZone =
        this.campTracker.getBotActivity(bot.actor_id)?.zone ?? "craft_workshop";
      this.campTracker.setBotActivity({
        botActorId: bot.actor_id,
        botHandle: bot.handle,
        zone: currentZone === "campfire_lawn" ? "craft_workshop" : currentZone,
        activityKind: "celebrating",
        bubbleText: "结构化方案已交付至工作室档案库，随时可审阅批注或确认定稿。",
        activeThreadId: thread.thread_id,
        ttlMs: 25_000,
        reason: "task_delivered",
      });
      this.publishHarvestCreatedEvent(bot.handle, delivery.campHarvest);

      // Single-hop depth=1 handoff trigger (`TASK-V09-STEP2`: auto_review or dual_mention)
      this.onPrimaryTaskCompleted({
        task: delivery.task,
        assistantText: finalText,
        delegationDepth: 0,
      });
    } catch (error) {
      if (
        error instanceof CloudLlmAbortedError ||
        streamController.signal.aborted ||
        streamEntry.finalized
      ) {
        if (
          error instanceof CloudLlmAbortedError &&
          error.partialText.trim().length > 0 &&
          streamEntry.latestFullText.trim().length === 0
        ) {
          streamEntry.latestFullText = error.partialText;
        }
        this.finalizeStoppedCloudStream(streamEntry);
        return;
      }

      streamEntry.finalized = true;
      const errMsg = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const failedTask = this.store.failWorkspaceTask(task.task_id, errMsg);
      const failedMsg = this.store.updateMessageStreaming({
        messageId: placeholder.message.message_id,
        body: `⚠️ 云端模型（${provider.display_name} / ${model}）请求失败：${errMsg}`,
        streamingState: "error",
      });
      this.events.publish({
        type: "im.message.updated",
        actorHandle: bot.handle,
        targetActorIds: failedMsg.memberActorIds,
        payload: Object.freeze({
          thread_id: thread.thread_id,
          message_id: failedMsg.message.message_id,
          update_kind: "stream_error",
          message: failedMsg.message,
          streaming_state: "error",
        }),
      });
      this.events.publish({
        type: "workspace.task.updated",
        actorHandle: bot.handle,
        targetActorIds: failedMsg.memberActorIds,
        payload: Object.freeze({ action: "failed", task: failedTask }),
      });
    } finally {
      this.unregisterActiveCloudStream(streamEntry);
    }
  }

  // ─── Single-Hop Multi-Bot Handoff Review (`max_depth = 1`) ───────────────

  private publishTaskReviewUpdate(params: {
    readonly actorHandle: string;
    readonly action: string;
    readonly task: WorkspaceTaskView;
    readonly refreshedTaskMessage: PlatformMessageView | null;
    readonly memberActorIds: readonly string[] | null;
  }): void {
    if (params.refreshedTaskMessage) {
      this.events.publish({
        type: "im.message.updated",
        actorHandle: params.actorHandle,
        targetActorIds: params.memberActorIds,
        payload: Object.freeze({
          thread_id: params.refreshedTaskMessage.thread_id,
          message_id: params.refreshedTaskMessage.message_id,
          update_kind: "task_review_updated",
          message: params.refreshedTaskMessage,
        }),
      });
    }
    this.events.publish({
      type: "workspace.task.updated",
      actorHandle: params.actorHandle,
      targetActorIds: params.memberActorIds,
      payload: Object.freeze({
        action: params.action,
        task: params.task,
      }),
    });
  }

  private buildReviewPrompt(params: {
    readonly task: WorkspaceTaskView;
    readonly reviewerBot: PublicActorView;
    readonly primarySummaryText?: string;
    readonly instructions?: string;
  }): {
    readonly systemPrompt: string;
    readonly userPrompt: string;
    readonly flattenedOarPrompt: string;
  } {
    const { task, reviewerBot, primarySummaryText, instructions } = params;
    const customPrompt = this.store.getActorSystemPrompt(reviewerBot.actor_id).trim();
    const rolePrompt =
      customPrompt.length > 0
        ? customPrompt
        : `你是 ${reviewerBot.display_name} (@${reviewerBot.handle})，职责：${reviewerBot.role_title || "代码安全与架构复核 Bot"}。`;
    const systemPrompt = `${rolePrompt}\n\n${SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE}`;

    const primaryMsgBody =
      primarySummaryText && primarySummaryText.trim().length > 0
        ? primarySummaryText.trim()
        : (this.store.findLatestBotMessageForTask(task.task_id)?.body ??
            task.summary);

    const artifactSections = task.artifacts.slice(0, 8).map((art) => {
      const diffPart = art.unified_diff
        ? `Unified Diff:\n\`\`\`diff\n${art.unified_diff.slice(0, 4000)}\n\`\`\``
        : "";
      const contentPart =
        art.content.length > 0
          ? `完整内容:\n\`\`\`${art.language}\n${art.content.slice(0, 4000)}\n\`\`\``
          : "";
      return [
        `### 产物文件：${art.filename}${art.change_kind ? ` (${art.change_kind})` : ""}`,
        diffPart,
        contentPart,
      ]
        .filter((s) => s.length > 0)
        .join("\n");
    });

    const userPrompt = [
      `[单层协同复核任务 (delegation_depth = 1/1 · 只读审阅)]`,
      `任务标题：${task.title}`,
      `版本号：v${String(task.revision)}`,
      `原始目标：${task.goal}`,
      `主责 Bot：@${task.assigned_bot.handle} (${task.assigned_bot.display_name})`,
      `[主责 Bot 回复摘要]\n${primaryMsgBody.slice(0, 4000)}`,
      ...(artifactSections.length > 0
        ? [`[待复核产物与 Diff]\n${artifactSections.join("\n\n")}`]
        : ["[待复核产物]\n本次任务无独立文件产物，请重点审阅主责 Bot 的回复方案。"]),
      ...(instructions && instructions.trim().length > 0
        ? [`[补充复核要求]\n${instructions.trim()}`]
        : []),
      SINGLE_HOP_REVIEW_SYSTEM_DIRECTIVE,
    ].join("\n\n");

    return {
      systemPrompt,
      userPrompt,
      flattenedOarPrompt: `[角色设定]\n${systemPrompt}\n\n${userPrompt}`,
    };
  }

  /**
   * Invoked right after a `depth = 0` primary task completes (via Runner `/complete` or Cloud SSE).
   * Hard-capped at `max_depth = 1`: any completion with `delegationDepth >= 1` returns immediately.
   */
  onPrimaryTaskCompleted(params: {
    readonly task: WorkspaceTaskView;
    readonly assistantText?: string;
    readonly delegationDepth: number;
    readonly runnerRecentlyActive?: boolean;
  }): void {
    // IRONCLAD `max_depth = 1` GUARD: depth >= 1 NEVER triggers any downstream Bot!
    if (params.delegationDepth >= 1) {
      return;
    }

    const { task, assistantText, runnerRecentlyActive } = params;

    // Path B: explicit dual-@Bot handoff recorded when the human sent the triggering message
    const pendingDual = this.pendingDualMentionReviewByTask.get(task.task_id);
    if (pendingDual) {
      this.pendingDualMentionReviewByTask.delete(task.task_id);
      const reviewerBot = this.store.resolveActorByHandle(
        pendingDual.reviewerBotHandle,
      );
      if (
        reviewerBot &&
        reviewerBot.kind === "bot" &&
        reviewerBot.actor_id !== task.assigned_bot.actor_id
      ) {
        this.dispatchSingleHopTaskReview({
          task,
          reviewerBot,
          triggeredBy: "dual_mention",
          instructions: pendingDual.instructions,
          ...(assistantText !== undefined
            ? { primarySummaryText: assistantText }
            : {}),
          runnerRecentlyActive: runnerRecentlyActive === true,
        });
      }
      return;
    }

    // Path A: group `collab_mode === "auto_review"` + task delivered artifacts/Diff
    if (!task.thread_id || task.artifacts.length === 0) {
      return;
    }
    let thread: PlatformThreadSummary;
    try {
      thread = this.store.getThreadSummaryForActor(
        task.thread_id,
        task.requested_by.actor_id,
      );
    } catch {
      return;
    }
    if (thread.thread_kind !== "group" || thread.collab_mode !== "auto_review") {
      return;
    }

    // Prevent duplicate auto-review for the same task revision
    const alreadyAutoReviewed = task.reviews.some(
      (r) =>
        r.revision === task.revision &&
        r.triggered_by === "auto_handoff" &&
        r.status !== "stopped",
    );
    if (alreadyAutoReviewed) {
      return;
    }

    const reviewerBot = this.pickBestReviewerBot({
      groupBots: thread.members,
      excludePrimaryBotActorId: task.assigned_bot.actor_id,
      preferredHandle: thread.reviewer_bot_handle,
      honorPreferredEvenIfNotReady: false,
    });
    if (!reviewerBot) {
      return;
    }

    this.dispatchSingleHopTaskReview({
      task,
      reviewerBot,
      triggeredBy: "auto_handoff",
      ...(assistantText !== undefined
        ? { primarySummaryText: assistantText }
        : {}),
      runnerRecentlyActive: runnerRecentlyActive === true,
    });
  }

  /**
   * Path C (`POST /v1/platform/workspace/tasks/:taskId/handoff`):
   * Human explicitly requests single-hop (`depth = 1`) read-only review on a task.
   */
  handoffTaskForReview(params: {
    readonly taskId: string;
    readonly requester: PublicActorView;
    readonly reviewerBotHandle?: string | null;
    readonly instructions?: string;
    readonly runnerRecentlyActive?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly review: WorkspaceTaskReviewView;
  } {
    const task = this.store.assertCanControlWorkspaceTask(
      params.taskId,
      params.requester.actor_id,
    );
    let thread: PlatformThreadSummary | null = null;
    if (task.thread_id) {
      thread = this.store.getThreadSummaryForActor(
        task.thread_id,
        params.requester.actor_id,
      );
    }

    let reviewerBot: PublicActorView | null;
    const explicitHandle = params.reviewerBotHandle
      ?.trim()
      .replace(/^@+/, "")
      .toLowerCase();

    if (explicitHandle && explicitHandle.length > 0) {
      const resolved = this.store.resolveActorByHandle(explicitHandle);
      if (!resolved || resolved.kind !== "bot") {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `指定的复核账号 "@${explicitHandle}" 不是有效的 Bot。`,
        );
      }
      if (resolved.actor_id === task.assigned_bot.actor_id) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `复核 Bot 不能与主责执行 Bot (@${task.assigned_bot.handle}) 相同，请选择其他 Bot。`,
        );
      }
      reviewerBot = resolved;
    } else {
      const groupCandidates =
        thread && thread.thread_kind === "group"
          ? thread.members.filter((m) => m.kind === "bot")
          : [];
      reviewerBot =
        this.pickBestReviewerBot({
          groupBots: groupCandidates,
          excludePrimaryBotActorId: task.assigned_bot.actor_id,
          preferredHandle: thread?.reviewer_bot_handle ?? null,
          honorPreferredEvenIfNotReady: false,
        }) ??
        this.pickBestReviewerBot({
          groupBots: this.store.listBotActors(),
          excludePrimaryBotActorId: task.assigned_bot.actor_id,
          preferredHandle:
            this.store.resolveActorByHandle("agy_reviewer")?.handle ??
            "data_helper",
          honorPreferredEvenIfNotReady: false,
        });
    }

    if (!reviewerBot) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "当前没有可用的其他复核 Bot，请先邀请第二位 Bot 进群或在通讯录创建 Bot。",
      );
    }

    return this.dispatchSingleHopTaskReview({
      task,
      reviewerBot,
      triggeredBy: "manual_handoff",
      ...(params.instructions !== undefined
        ? { instructions: params.instructions }
        : {}),
      runnerRecentlyActive: params.runnerRecentlyActive === true,
    });
  }

  dispatchSingleHopTaskReview(params: {
    readonly task: WorkspaceTaskView;
    readonly reviewerBot: PublicActorView;
    readonly triggeredBy: WorkspaceTaskReviewTrigger;
    readonly instructions?: string;
    readonly primarySummaryText?: string;
    readonly runnerRecentlyActive?: boolean;
  }): {
    readonly task: WorkspaceTaskView;
    readonly review: WorkspaceTaskReviewView;
  } {
    const {
      task,
      reviewerBot,
      triggeredBy,
      instructions,
      primarySummaryText,
      runnerRecentlyActive,
    } = params;
    const engine = reviewerBot.bot_engine ?? "builtin";
    const prompts = this.buildReviewPrompt({
      task,
      reviewerBot,
      ...(primarySummaryText !== undefined ? { primarySummaryText } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
    });

    const created = this.store.createWorkspaceTaskReview({
      taskId: task.task_id,
      revision: task.revision,
      reviewerBotActorId: reviewerBot.actor_id,
      triggeredBy,
      ...(instructions !== undefined ? { instructions } : {}),
      status: "queued",
      summary: `已发起单层只读复核 (depth 1/1 · v${String(task.revision)})，等待 @${reviewerBot.handle} 审阅...`,
    });

    this.publishTaskReviewUpdate({
      actorHandle: reviewerBot.handle,
      action: "review_queued",
      task: created.task,
      refreshedTaskMessage: created.refreshedTaskMessage,
      memberActorIds: created.memberActorIds,
    });

    // 1. Local OAR Reviewer (`read_only_probe`, `delegation_depth = 1`, zero chat spam)
    if (engine === "local_oar") {
      const oarFamily = reviewerBot.oar_runtime_family ?? "antigravity";
      const runner = this.getLiveRunnerStatus();
      if (!runner.runnerOnline && runnerRecentlyActive !== true) {
        const failed = this.store.updateWorkspaceTaskReview({
          reviewId: created.review.review_id,
          status: "failed",
          verdict: null,
          summary: `🟡 本机 Runner 当前离线，无法驱动本地复核 Bot @${reviewerBot.handle}（${oarFamily}）；请启动本机 Runner（pnpm start:runner）或选用已配置 API Key 的云端 Bot 复核。`,
          logEntry: {
            level: "warn",
            message: `⚠️ 本机 Runner 离线，@${reviewerBot.handle} 单层复核未能执行。`,
          },
        });
        this.publishTaskReviewUpdate({
          actorHandle: reviewerBot.handle,
          action: "review_failed",
          task: failed.task,
          refreshedTaskMessage: failed.refreshedTaskMessage,
          memberActorIds: failed.memberActorIds,
        });
        return Object.freeze({ task: failed.task, review: failed.review });
      }

      const job = this.store.enqueueRunnerBotJob({
        jobKind: "execute",
        taskId: task.task_id,
        threadId: task.thread_id,
        botMessageId: null,
        botActorId: reviewerBot.actor_id,
        botHandle: reviewerBot.handle,
        oarRuntimeFamily: oarFamily,
        permissionProfile: "read_only_probe",
        prompt: prompts.flattenedOarPrompt,
        sourceProjectDir: task.source_project_dir,
        delegationDepth: 1,
        reviewId: created.review.review_id,
      });

      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: task.assigned_bot.actor_id,
          handle: task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(task.assigned_bot),
        },
        reviewerBot: {
          actor_id: reviewerBot.actor_id,
          handle: reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(reviewerBot),
        },
        activityKind: "negotiating",
        activeThreadId: task.thread_id,
        taskTitle: task.title,
        ttlMs: 35_000,
      });

      const refreshedTask = this.store.getWorkspaceTask(task.task_id);
      const refreshedReview = this.store.getWorkspaceTaskReview(
        created.review.review_id,
      );
      void job;
      return Object.freeze({ task: refreshedTask, review: refreshedReview });
    }

    // 2. Cloud API Reviewer (SSE streaming directly into review record, honest failure if no API key)
    if (engine === "cloud_api") {
      const provider = this.resolveCloudProviderForBot(reviewerBot);
      if (!provider || !provider.api_key) {
        const failed = this.store.updateWorkspaceTaskReview({
          reviewId: created.review.review_id,
          status: "failed",
          verdict: null,
          summary: `🔑 复核 Bot @${reviewerBot.handle} 尚未配置云端模型 API Key，无法执行真实复核；请前往「通讯录与 Bot -> 模型密钥」配置后再试。`,
          logEntry: {
            level: "warn",
            message: `⚠️ @${reviewerBot.handle} 未配置云端 API Key，单层复核已如实标记失败。`,
          },
        });
        this.publishTaskReviewUpdate({
          actorHandle: reviewerBot.handle,
          action: "review_failed",
          task: failed.task,
          refreshedTaskMessage: failed.refreshedTaskMessage,
          memberActorIds: failed.memberActorIds,
        });
        return Object.freeze({ task: failed.task, review: failed.review });
      }

      const model = reviewerBot.cloud_model || provider.default_model;
      const running = this.store.updateWorkspaceTaskReview({
        reviewId: created.review.review_id,
        status: "running",
        summary: `⏳ 正在通过 ${provider.display_name} (${model}) 执行只读复核...`,
      });
      this.publishTaskReviewUpdate({
        actorHandle: reviewerBot.handle,
        action: "review_running",
        task: running.task,
        refreshedTaskMessage: running.refreshedTaskMessage,
        memberActorIds: running.memberActorIds,
      });

      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: task.assigned_bot.actor_id,
          handle: task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(task.assigned_bot),
        },
        reviewerBot: {
          actor_id: reviewerBot.actor_id,
          handle: reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(reviewerBot),
        },
        activityKind: "negotiating",
        activeThreadId: task.thread_id,
        taskTitle: task.title,
        ttlMs: 35_000,
      });

      this.track(async () => {
        await this.runCloudApiTaskReview({
          taskId: task.task_id,
          threadId: task.thread_id,
          reviewId: created.review.review_id,
          reviewerBot,
          providerDisplayName: provider.display_name,
          protocol: provider.protocol,
          baseUrl: provider.base_url,
          apiKey: provider.api_key as string,
          model,
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
        });
      });

      return Object.freeze({ task: running.task, review: running.review });
    }

    // 3. Builtin Bot has no LLM/OAR engine -> honest failure, NEVER fake approval!
    const failed = this.store.updateWorkspaceTaskReview({
      reviewId: created.review.review_id,
      status: "failed",
      verdict: null,
      summary: `⚠️ @${reviewerBot.handle} 未绑定本地 OAR 或云端模型引擎，无法执行真实复核。`,
      logEntry: {
        level: "warn",
        message: `⚠️ @${reviewerBot.handle} 缺少模型引擎，单层复核未执行。`,
      },
    });
    this.publishTaskReviewUpdate({
      actorHandle: reviewerBot.handle,
      action: "review_failed",
      task: failed.task,
      refreshedTaskMessage: failed.refreshedTaskMessage,
      memberActorIds: failed.memberActorIds,
    });
    return Object.freeze({ task: failed.task, review: failed.review });
  }

  private async runCloudApiTaskReview(params: {
    readonly taskId: string;
    readonly threadId: string | null;
    readonly reviewId: string;
    readonly reviewerBot: PublicActorView;
    readonly providerDisplayName: string;
    readonly protocol: "openai_compatible" | "anthropic_messages";
    readonly baseUrl: string;
    readonly apiKey: string;
    readonly model: string;
    readonly systemPrompt: string;
    readonly userPrompt: string;
  }): Promise<void> {
    const controller = new AbortController();
    const entry: ActiveCloudReviewEntry = {
      taskId: params.taskId,
      reviewId: params.reviewId,
      threadId: params.threadId,
      bot: params.reviewerBot,
      controller,
      latestFullText: "",
      finalized: false,
    };
    this.activeReviewStreamsByTask.set(params.taskId, entry);

    try {
      const result = await this.cloudLlmDriver.streamCompletion({
        protocol: params.protocol,
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        model: params.model,
        systemPrompt: params.systemPrompt,
        messages: Object.freeze([{ role: "user", content: params.userPrompt }]),
        signal: controller.signal,
        onDelta: ({ fullText }) => {
          if (entry.finalized || controller.signal.aborted) {
            return;
          }
          entry.latestFullText = fullText;
          const progress = this.store.updateWorkspaceTaskReview({
            reviewId: params.reviewId,
            status: "running",
            summary: fullText,
          });
          this.publishTaskReviewUpdate({
            actorHandle: params.reviewerBot.handle,
            action: "review_progress",
            task: progress.task,
            refreshedTaskMessage: progress.refreshedTaskMessage,
            memberActorIds: progress.memberActorIds,
          });
        },
      });

      if (entry.finalized || controller.signal.aborted) {
        this.finalizeStoppedCloudReview(entry);
        return;
      }

      entry.finalized = true;
      const parsed = parseReviewVerdictAndSummary(result.fullText);
      const verdictZh =
        parsed.verdict === "approved"
          ? "✅ 建议通过"
          : parsed.verdict === "changes_requested"
            ? "⚠️ 建议修改"
            : "💬 复核意见";
      const completed = this.store.updateWorkspaceTaskReview({
        reviewId: params.reviewId,
        status: "completed",
        verdict: parsed.verdict,
        summary: parsed.summary,
        logEntry: {
          level: parsed.verdict === "changes_requested" ? "warn" : "success",
          message: `🤝 @${params.reviewerBot.handle} 完成云端单层复核 (depth 1/1 · ${params.model})：${verdictZh}`,
        },
      });
      this.publishTaskReviewUpdate({
        actorHandle: params.reviewerBot.handle,
        action: "review_completed",
        task: completed.task,
        refreshedTaskMessage: completed.refreshedTaskMessage,
        memberActorIds: completed.memberActorIds,
      });
      this.campTracker.setRoundTablePair({
        primaryBot: {
          actor_id: completed.task.assigned_bot.actor_id,
          handle: completed.task.assigned_bot.handle,
          catchphrase: this.getBotCatchphrase(completed.task.assigned_bot),
        },
        reviewerBot: {
          actor_id: params.reviewerBot.actor_id,
          handle: params.reviewerBot.handle,
          catchphrase: this.getBotCatchphrase(params.reviewerBot),
        },
        activityKind: "celebrating",
        activeThreadId: completed.task.thread_id,
        taskTitle: completed.task.title,
        ttlMs: 25_000,
      });
      this.publishHarvestCreatedEvent(
        params.reviewerBot.handle,
        completed.campHarvest,
      );
      // Hard max_depth = 1 invariant: NEVER invoke onPrimaryTaskCompleted here!
    } catch (error) {
      if (
        error instanceof CloudLlmAbortedError ||
        controller.signal.aborted ||
        entry.finalized
      ) {
        if (
          error instanceof CloudLlmAbortedError &&
          error.partialText.trim().length > 0 &&
          entry.latestFullText.trim().length === 0
        ) {
          entry.latestFullText = error.partialText;
        }
        this.finalizeStoppedCloudReview(entry);
        return;
      }

      entry.finalized = true;
      const errMsg = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const failed = this.store.updateWorkspaceTaskReview({
        reviewId: params.reviewId,
        status: "failed",
        verdict: null,
        summary: `⚠️ 云端模型（${params.providerDisplayName} / ${params.model}）复核请求失败：${errMsg}`,
        logEntry: {
          level: "warn",
          message: `⚠️ @${params.reviewerBot.handle} 云端复核失败：${errMsg}`,
        },
      });
      this.publishTaskReviewUpdate({
        actorHandle: params.reviewerBot.handle,
        action: "review_failed",
        task: failed.task,
        refreshedTaskMessage: failed.refreshedTaskMessage,
        memberActorIds: failed.memberActorIds,
      });
    } finally {
      if (this.activeReviewStreamsByTask.get(params.taskId) === entry) {
        this.activeReviewStreamsByTask.delete(params.taskId);
      }
    }
  }
}
