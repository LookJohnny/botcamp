import {
  TASK_STATE_TO_VISUAL_MAPPING,
  definePackageBoundary,
  type AuthoritativeTaskState,
  type PresentationCheckpointSummary,
  type PresentationEvent,
} from "@botcamp/contracts";

export const PRESENTATION_PACKAGE = definePackageBoundary({
  name: "@botcamp/presentation",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "frozen",
  responsibility:
    "Monotonic sparse business-event to pixel PresentationEvent projector; enforces zero fake progress, zero Boss HP bars, and opaque-connector honesty.",
});

export interface SquadBattleCardView {
  readonly task_id: string;
  readonly task_version: number;
  readonly authoritative_state: AuthoritativeTaskState;
  readonly show_boss_hp_bar: false;
  readonly percentage_progress: null;
  readonly checkpoint_summary: PresentationCheckpointSummary | null;
  readonly actors: readonly {
    readonly bot_id: string;
    readonly action: PresentationEvent["action"];
    readonly generic_opaque_execution: boolean;
    readonly fabricated_tool_logs: readonly never[];
  }[];
  readonly scene_dimmed: boolean;
  readonly last_confirmed_at: string;
}

/**
 * Monotonic Battle Presentation Projector (Chapter 17.4, G3-06, AT-28, AT-30):
 * - Projects ONLY verified authoritative task events; agent chat claims (e.g. "我已经修好了")
 *   are rejected and can NEVER trigger `delivered` or `victory`!
 * - Never emits percentage progress or Boss HP bars.
 * - Tracks explicit checkpoint plan revisions (`checkpoint_version` + `added_checkpoint_ids`)
 *   instead of silently altering denominators.
 * - Opaque connectors (`is_opaque_connector: true`) emit generic `acting` with zero fake file/test logs.
 */
export class BattlePresentationProjector {
  private readonly seenSourceEvents = new Set<string>();
  private readonly eventsByTask = new Map<string, PresentationEvent[]>();
  private readonly latestVersionByTask = new Map<string, number>();
  private readonly checkpointsByTask = new Map<
    string,
    {
      version: number;
      orderedIds: string[];
      passedIds: Set<string>;
      addedIdsInLatestVersion: string[];
    }
  >();
  private serial = 1;

  defineOrUpdateCheckpoints(params: {
    readonly task_id: string;
    readonly checkpoint_ids: readonly string[];
  }): PresentationCheckpointSummary {
    const prev = this.checkpointsByTask.get(params.task_id);
    if (!prev) {
      const state = {
        version: 1,
        orderedIds: [...params.checkpoint_ids],
        passedIds: new Set<string>(),
        addedIdsInLatestVersion: [],
      };
      this.checkpointsByTask.set(params.task_id, state);
      return Object.freeze({
        checkpoint_version: 1,
        passed_count: 0,
        total_count: state.orderedIds.length,
        added_checkpoint_ids: Object.freeze([]),
      });
    }

    const existingSet = new Set(prev.orderedIds);
    const added = params.checkpoint_ids.filter((id) => !existingSet.has(id));
    prev.version += 1;
    prev.orderedIds = [...params.checkpoint_ids];
    prev.addedIdsInLatestVersion = added;

    const summary = this.getCheckpointSummary(params.task_id);
    if (!summary) {
      throw new Error(`Failed to read checkpoint summary for task "${params.task_id}".`);
    }
    return summary;
  }

  markCheckpointStatus(params: {
    readonly task_id: string;
    readonly checkpoint_id: string;
    readonly passed: boolean;
  }): PresentationCheckpointSummary | null {
    const state = this.checkpointsByTask.get(params.task_id);
    if (!state) {
      return null;
    }
    if (params.passed) {
      state.passedIds.add(params.checkpoint_id);
    } else {
      state.passedIds.delete(params.checkpoint_id);
    }
    return this.getCheckpointSummary(params.task_id);
  }

  private getCheckpointSummary(
    taskId: string,
  ): PresentationCheckpointSummary | null {
    const state = this.checkpointsByTask.get(taskId);
    if (!state) {
      return null;
    }
    let passedCount = 0;
    for (const id of state.orderedIds) {
      if (state.passedIds.has(id)) {
        passedCount += 1;
      }
    }
    return Object.freeze({
      checkpoint_version: state.version,
      passed_count: passedCount,
      total_count: state.orderedIds.length,
      added_checkpoint_ids: Object.freeze([...state.addedIdsInLatestVersion]),
    });
  }

  /**
   * Explicitly ignores unverified agent conversational claims (`AT-28`).
   */
  observeUnverifiedAgentChatMessage(_taskId: string, _chatText: string): null {
    return null;
  }

  projectVerifiedBusinessEvent(params: {
    readonly source_business_event_id: string;
    readonly resource_domain_id: string;
    readonly task_id: string;
    readonly task_version: number;
    readonly bot_id: string;
    readonly authoritative_state: AuthoritativeTaskState;
    readonly is_opaque_connector?: boolean;
    readonly heartbeat_expired?: boolean;
    readonly approved_artifact_ref?: string | null;
    readonly occurred_at: string;
  }): { readonly event: PresentationEvent | null; readonly deduplicatedOrStale: boolean } {
    if (this.seenSourceEvents.has(params.source_business_event_id)) {
      return { event: null, deduplicatedOrStale: true };
    }

    const latestVersion = this.latestVersionByTask.get(params.task_id) ?? 0;
    if (params.task_version < latestVersion) {
      return { event: null, deduplicatedOrStale: true };
    }

    this.seenSourceEvents.add(params.source_business_event_id);
    this.latestVersionByTask.set(params.task_id, params.task_version);

    const visual = TASK_STATE_TO_VISUAL_MAPPING[params.authoritative_state];
    const heartbeatTimedOut = params.heartbeat_expired === true;

    const projected: PresentationEvent = Object.freeze({
      presentation_event_id: `pevt_${String(this.serial++)}`,
      source_business_event_id: params.source_business_event_id,
      resource_domain_id: params.resource_domain_id,
      task_id: params.task_id,
      task_version: params.task_version,
      bot_id: params.bot_id,
      authoritative_state: params.authoritative_state,
      action: heartbeatTimedOut ? "waiting" : visual.characterAction,
      generic_opaque_execution:
        params.is_opaque_connector === true &&
        params.authoritative_state === "running",
      scene_dimmed: visual.sceneDimmed || heartbeatTimedOut,
      checkpoint_summary: this.getCheckpointSummary(params.task_id),
      approved_artifact_ref: params.approved_artifact_ref ?? null,
      last_confirmed_at: params.occurred_at,
    });

    let list = this.eventsByTask.get(params.task_id);
    if (!list) {
      list = [];
      this.eventsByTask.set(params.task_id, list);
    }
    list.push(projected);

    return { event: projected, deduplicatedOrStale: false };
  }

  getTaskBattleCard(taskId: string): SquadBattleCardView | null {
    const events = this.eventsByTask.get(taskId);
    const last = events?.[events.length - 1];
    if (!events || !last) {
      return null;
    }

    const latestByBot = new Map<string, PresentationEvent>();
    for (const evt of events) {
      latestByBot.set(evt.bot_id, evt);
    }

    return Object.freeze({
      task_id: taskId,
      task_version: last.task_version,
      authoritative_state: last.authoritative_state,
      show_boss_hp_bar: false,
      percentage_progress: null,
      checkpoint_summary: this.getCheckpointSummary(taskId),
      actors: Object.freeze(
        [...latestByBot.values()].map((actorEvt) =>
          Object.freeze({
            bot_id: actorEvt.bot_id,
            action: actorEvt.action,
            generic_opaque_execution: actorEvt.generic_opaque_execution,
            fabricated_tool_logs: Object.freeze([]),
          }),
        ),
      ),
      scene_dimmed: last.scene_dimmed,
      last_confirmed_at: last.last_confirmed_at,
    });
  }

  purgeRevokedArtifactRefs(revokedArtifactId: string): void {
    for (const [taskId, list] of this.eventsByTask.entries()) {
      this.eventsByTask.set(
        taskId,
        list.map((evt) =>
          evt.approved_artifact_ref === revokedArtifactId
            ? Object.freeze({ ...evt, approved_artifact_ref: null })
            : evt,
        ),
      );
    }
  }
}
