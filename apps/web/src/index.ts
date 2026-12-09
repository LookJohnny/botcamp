import {
  BOTCAMP_PALETTE,
  BOTCAMP_TYPOGRAPHY_POLICY,
  BUILTIN_DEFAULT_AVATARS,
  TASK_STATE_TO_VISUAL_MAPPING,
  definePackageBoundary,
  type AuthoritativeTaskState,
  type CharacterAction,
  type ExecutionPermissionProfile,
} from "@botcamp/contracts";

export const WEB_APP = definePackageBoundary({
  name: "@botcamp/web",
  layer: "app",
  runtimeTarget: "browser",
  contractLifecycle: "frozen",
  responsibility:
    "Responsive browser UI shell (desktop two-column + mobile 3-tab), isolated PixelStage budget governor, and per-conversation state store.",
});

export const WEB_APP_PACKAGE = WEB_APP;

export const WEB_DESIGN_SYSTEM_ANCHOR = Object.freeze({
  colorSpace: "oklch",
  stylingEngine: "tailwind-v4",
  headlessPrimitives: "base-ui",
  referenceHexPalette: Object.freeze({
    campNight: BOTCAMP_PALETTE.deepNightBlue,
    campfireOrange: BOTCAMP_PALETTE.campfireOrange,
    forestGreen: BOTCAMP_PALETTE.forestGreen,
    magicPurple: BOTCAMP_PALETTE.magicPurple,
    parchmentWhite: BOTCAMP_PALETTE.parchmentWhite,
  }),
  semanticSlots: Object.freeze([
    "surface-base",
    "surface-raised",
    "fill-subtle",
    "border-hairline",
    "foreground",
    "foreground-muted",
  ] as const),
} as const);

export const WEB_DESIGN_TOKEN_ANCHOR = Object.freeze({
  palette: BOTCAMP_PALETTE,
  typography: BOTCAMP_TYPOGRAPHY_POLICY,
  mobileBottomTabs: Object.freeze(["聊天", "发现", "我"] as const),
  desktopColumnsDefault: 2,
  permanentThirdColumn: false,
  maxAnimatedCharactersInViewport: 4,
  maxConcurrentParticleGroups: 1,
  defaultMuted: true,
} as const);

export interface StageActorInput {
  readonly bot_id: string;
  readonly action: CharacterAction;
  readonly in_viewport: boolean;
}

export interface RenderedStageActorPlan {
  readonly bot_id: string;
  readonly action: CharacterAction;
  readonly render_mode: "animated_canvas" | "static_pose_summary" | "paused_offscreen";
}

export interface StageRenderPlan {
  readonly page_hidden: boolean;
  readonly reduced_motion: boolean;
  readonly muted: boolean;
  readonly animated_actor_count: number;
  readonly active_particle_groups: number;
  readonly ceremony_skippable_immediately: true;
  readonly interactive_controls_blocked: false;
  readonly actors: readonly RenderedStageActorPlan[];
}

/**
 * Isolated PixelStage Viewport Budget & Accessibility Governor (`G2-08`, `AT-14`, `AT-30`):
 * - Caps active animations to `<= 4` characters and `<= 1` particle group in viewport.
 * - Immediately pauses off-screen or background-tab (`pageHidden`) animations (`0` rAF load).
 * - Honors system/app `reducedMotion` and defaults `muted = true`.
 * - Never blocks chat composer, approval buttons, or artifact drawers during 1-2s ceremonies!
 */
export function computePixelStageRenderPlan(params: {
  readonly actors: readonly StageActorInput[];
  readonly requested_particle_groups: number;
  readonly page_hidden: boolean;
  readonly reduced_motion: boolean;
  readonly muted?: boolean;
}): StageRenderPlan {
  const muted = params.muted ?? true;
  let animatedCount = 0;

  const actorPlans: RenderedStageActorPlan[] = params.actors.map((actor) => {
    if (params.page_hidden || !actor.in_viewport) {
      return Object.freeze({
        bot_id: actor.bot_id,
        action: actor.action,
        render_mode: "paused_offscreen",
      });
    }
    if (
      params.reduced_motion ||
      animatedCount >= WEB_DESIGN_TOKEN_ANCHOR.maxAnimatedCharactersInViewport
    ) {
      return Object.freeze({
        bot_id: actor.bot_id,
        action: actor.action,
        render_mode: "static_pose_summary",
      });
    }
    animatedCount += 1;
    return Object.freeze({
      bot_id: actor.bot_id,
      action: actor.action,
      render_mode: "animated_canvas",
    });
  });

  const activeParticles =
    params.page_hidden || params.reduced_motion
      ? 0
      : Math.min(
          Math.max(0, params.requested_particle_groups),
          WEB_DESIGN_TOKEN_ANCHOR.maxConcurrentParticleGroups,
        );

  return Object.freeze({
    page_hidden: params.page_hidden,
    reduced_motion: params.reduced_motion,
    muted,
    animated_actor_count: animatedCount,
    active_particle_groups: activeParticles,
    ceremony_skippable_immediately: true,
    interactive_controls_blocked: false,
    actors: Object.freeze(actorPlans),
  });
}

export interface ConversationViewState {
  readonly conversation_id: string;
  readonly draft_text: string;
  readonly filter_tag: string;
  readonly scroll_offset_px: number;
  readonly is_pinned_at_bottom: boolean;
}

/**
 * Per-conversation state manager (`G1-07`, `AT-01`, `AT-14`):
 * Preserves independent drafts, filters, and scroll positions across conversation switches
 * (zero cross-conversation attachment/draft bleed) and never yanks users reading history
 * back to the bottom when new messages arrive!
 */
export class ConversationWorkspaceStore {
  private readonly states = new Map<string, ConversationViewState>();
  private activeConversationId: string | null = null;

  switchConversation(conversationId: string): ConversationViewState {
    this.activeConversationId = conversationId;
    let state = this.states.get(conversationId);
    if (!state) {
      state = Object.freeze({
        conversation_id: conversationId,
        draft_text: "",
        filter_tag: "all",
        scroll_offset_px: 0,
        is_pinned_at_bottom: true,
      });
      this.states.set(conversationId, state);
    }
    return state;
  }

  updateDraft(conversationId: string, draftText: string): ConversationViewState {
    const prev = this.switchConversation(conversationId);
    const next: ConversationViewState = Object.freeze({
      ...prev,
      draft_text: draftText,
    });
    this.states.set(conversationId, next);
    return next;
  }

  updateScrollPosition(
    conversationId: string,
    scrollOffsetPx: number,
    isPinnedAtBottom: boolean,
  ): ConversationViewState {
    const prev = this.switchConversation(conversationId);
    const next: ConversationViewState = Object.freeze({
      ...prev,
      scroll_offset_px: scrollOffsetPx,
      is_pinned_at_bottom: isPinnedAtBottom,
    });
    this.states.set(conversationId, next);
    return next;
  }

  onIncomingMessage(
    conversationId: string,
    newBottomOffsetPx: number,
  ): ConversationViewState {
    const prev = this.states.get(conversationId);
    if (!prev) {
      return this.switchConversation(conversationId);
    }
    // Only auto-advance scroll if user was already pinned at bottom!
    if (!prev.is_pinned_at_bottom) {
      return prev;
    }
    const next: ConversationViewState = Object.freeze({
      ...prev,
      scroll_offset_px: newBottomOffsetPx,
    });
    this.states.set(conversationId, next);
    return next;
  }

  getActiveConversationId(): string | null {
    return this.activeConversationId;
  }

  getViewState(conversationId: string): ConversationViewState | undefined {
    return this.states.get(conversationId);
  }
}

export interface ConversationListItem {
  readonly conversation_id: string;
  readonly title: string;
  readonly kind: "direct" | "group" | "channel" | "agent_task";
  readonly last_human_or_delivery_at: string;
  readonly last_agent_progress_at: string | null;
  readonly latest_status_summary: string;
  readonly pending_decision_count: number;
  readonly pending_decision_summary?: string | null;
  readonly unread_count: number;
  readonly muted: boolean;
}

export interface NeedsDecisionBannerItem {
  readonly conversation_id: string;
  readonly title: string;
  readonly pending_decision_count: number;
  readonly summary: string;
  readonly updated_at: string;
}

export interface ConversationListProjection {
  readonly needs_decision_banner: readonly NeedsDecisionBannerItem[];
  readonly total_pending_decisions: number;
  readonly ordered_conversations: readonly ConversationListItem[];
}

function compareConversationListOrder(
  a: ConversationListItem,
  b: ConversationListItem,
): number {
  const timeDiff =
    Date.parse(b.last_human_or_delivery_at) -
    Date.parse(a.last_human_or_delivery_at);
  if (timeDiff !== 0 && !Number.isNaN(timeDiff)) {
    return timeDiff;
  }
  return a.conversation_id.localeCompare(b.conversation_id);
}

/**
 * Pure projection function for the Chat conversation list (`TASK-V07-STEP5`, `AT-29`):
 * - Surfaces all `pending_decision_count > 0` items in the fixed top `needs_decision_banner`.
 * - Orders `ordered_conversations` strictly by `last_human_or_delivery_at DESC` so routine
 *   background agent progress updates NEVER hijack the top of a 1,000-conversation list.
 */
export function projectConversationList(
  items: readonly ConversationListItem[],
): ConversationListProjection {
  const ordered = [...items].sort(compareConversationListOrder);
  const banner: NeedsDecisionBannerItem[] = [];
  let totalPendingDecisions = 0;

  for (const item of ordered) {
    if (item.pending_decision_count > 0) {
      totalPendingDecisions += item.pending_decision_count;
      banner.push(
        Object.freeze({
          conversation_id: item.conversation_id,
          title: item.title,
          pending_decision_count: item.pending_decision_count,
          summary:
            item.pending_decision_summary ?? item.latest_status_summary,
          updated_at:
            item.last_agent_progress_at ?? item.last_human_or_delivery_at,
        }),
      );
    }
  }

  return Object.freeze({
    needs_decision_banner: Object.freeze(banner),
    total_pending_decisions: totalPendingDecisions,
    ordered_conversations: Object.freeze(ordered),
  });
}

/**
 * Anti-flood Chat list state projector (`TASK-V07-STEP5`, PRD v0.7 Ch 3 & 8, `AT-29`):
 * Routine agent progress events mutate only `last_agent_progress_at` and
 * `latest_status_summary` in place without bumping the conversation's list rank.
 */
export class ConversationListProjector {
  private readonly items = new Map<string, ConversationListItem>();

  constructor(initialItems?: readonly ConversationListItem[]) {
    if (initialItems) {
      this.bulkLoad(initialItems);
    }
  }

  bulkLoad(items: readonly ConversationListItem[]): void {
    for (const item of items) {
      this.items.set(item.conversation_id, Object.freeze({ ...item }));
    }
  }

  upsertConversation(item: ConversationListItem): void {
    this.items.set(item.conversation_id, Object.freeze({ ...item }));
  }

  getConversation(conversationId: string): ConversationListItem | undefined {
    return this.items.get(conversationId);
  }

  /**
   * Applies a routine background agent progress update IN PLACE:
   * updates `last_agent_progress_at` and `latest_status_summary` ONLY —
   * `last_human_or_delivery_at` is intentionally preserved so list ranking stays fixed (`AT-29`).
   */
  applyAgentProgressUpdate(params: {
    readonly conversation_id: string;
    readonly progress_summary: string;
    readonly occurred_at: string;
  }): ConversationListItem | undefined {
    const existing = this.items.get(params.conversation_id);
    if (!existing) {
      return undefined;
    }
    const updated: ConversationListItem = Object.freeze({
      ...existing,
      last_agent_progress_at: params.occurred_at,
      latest_status_summary: params.progress_summary,
    });
    this.items.set(params.conversation_id, updated);
    return updated;
  }

  /**
   * Escalates a conversation to `waiting_approval` / needs-human-decision, immediately
   * surfacing it in the top `needs_decision_banner` without disrupting normal human ordering.
   */
  applyWaitingApprovalEvent(params: {
    readonly conversation_id: string;
    readonly decision_summary: string;
    readonly pending_decision_count?: number;
    readonly occurred_at?: string;
  }): ConversationListItem | undefined {
    const existing = this.items.get(params.conversation_id);
    if (!existing) {
      return undefined;
    }
    const nextPending =
      params.pending_decision_count ?? existing.pending_decision_count + 1;
    const updated: ConversationListItem = Object.freeze({
      ...existing,
      pending_decision_count: nextPending,
      pending_decision_summary: params.decision_summary,
      latest_status_summary: params.decision_summary,
      ...(params.occurred_at !== undefined
        ? { last_agent_progress_at: params.occurred_at }
        : {}),
    });
    this.items.set(params.conversation_id, updated);
    return updated;
  }

  /**
   * Applies a human message or formal final delivery event, legitimately updating
   * `last_human_or_delivery_at` and incrementing unread count unless muted.
   */
  applyHumanOrDeliveryMessage(params: {
    readonly conversation_id: string;
    readonly summary: string;
    readonly occurred_at: string;
    readonly increment_unread?: boolean;
  }): ConversationListItem | undefined {
    const existing = this.items.get(params.conversation_id);
    if (!existing) {
      return undefined;
    }
    const shouldIncrement =
      params.increment_unread !== false && !existing.muted;
    const updated: ConversationListItem = Object.freeze({
      ...existing,
      last_human_or_delivery_at: params.occurred_at,
      latest_status_summary: params.summary,
      unread_count: shouldIncrement
        ? existing.unread_count + 1
        : existing.unread_count,
    });
    this.items.set(params.conversation_id, updated);
    return updated;
  }

  project(): ConversationListProjection {
    return projectConversationList([...this.items.values()]);
  }
}

export interface VirtualViewportMessage {
  readonly message_id: string;
  readonly seq: number;
  readonly body: string;
  readonly sender_principal_id?: string;
  readonly created_at?: string;
}

export interface VirtualViewportSlice<
  T extends VirtualViewportMessage = VirtualViewportMessage,
> {
  readonly conversation_id: string;
  readonly total_messages: number;
  readonly total_height_px: number;
  readonly scroll_offset_px: number;
  readonly is_pinned_at_bottom: boolean;
  readonly start_index: number;
  readonly end_index: number;
  readonly visible_items: readonly T[];
  readonly top_spacer_px: number;
  readonly bottom_spacer_px: number;
}

export interface VirtualConversationSwitchResult<
  T extends VirtualViewportMessage = VirtualViewportMessage,
> {
  readonly view_state: ConversationViewState;
  readonly viewport: VirtualViewportSlice<T>;
}

/**
 * O(1) Virtualized Message Viewport over cached 50,000-message conversations
 * (`TASK-V07-STEP5`, PRD v0.7 Ch 13, `AT-14`, `AT-35`):
 * Computes bounded visible slices + overscan buffers in constant time without
 * scanning full history arrays, enabling sub-millisecond switches across 1,000 conversations.
 */
export class VirtualMessageViewport<
  T extends VirtualViewportMessage = VirtualViewportMessage,
> {
  readonly store: ConversationWorkspaceStore;
  readonly defaultRowHeightPx: number;
  readonly defaultViewportHeightPx: number;
  readonly defaultOverscanCount: number;
  private readonly messageBuffers = new Map<string, T[]>();

  constructor(options?: {
    readonly store?: ConversationWorkspaceStore;
    readonly row_height_px?: number;
    readonly viewport_height_px?: number;
    readonly overscan_count?: number;
  }) {
    this.store = options?.store ?? new ConversationWorkspaceStore();
    this.defaultRowHeightPx = Math.max(1, options?.row_height_px ?? 64);
    this.defaultViewportHeightPx = Math.max(
      1,
      options?.viewport_height_px ?? 640,
    );
    this.defaultOverscanCount = Math.max(0, options?.overscan_count ?? 8);
  }

  setConversationMessages(
    conversationId: string,
    messages: readonly T[],
  ): void {
    // Store reference array (shallow copy only if frozen/external mutation isolation needed via direct array ref)
    this.messageBuffers.set(conversationId, messages as T[]);
  }

  getConversationMessageCount(conversationId: string): number {
    return this.messageBuffers.get(conversationId)?.length ?? 0;
  }

  appendMessage(conversationId: string, message: T): ConversationViewState {
    let list = this.messageBuffers.get(conversationId);
    if (!list) {
      list = [];
      this.messageBuffers.set(conversationId, list);
    } else if (Object.isFrozen(list)) {
      list = [...list];
      this.messageBuffers.set(conversationId, list);
    }
    list.push(message);
    const totalHeightPx = list.length * this.defaultRowHeightPx;
    const bottomOffsetPx = Math.max(
      0,
      totalHeightPx - this.defaultViewportHeightPx,
    );
    return this.store.onIncomingMessage(conversationId, bottomOffsetPx);
  }

  computeSlice(
    conversationId: string,
    options?: {
      readonly scroll_offset_px?: number;
      readonly viewport_height_px?: number;
      readonly row_height_px?: number;
      readonly overscan_count?: number;
    },
  ): VirtualViewportSlice<T> {
    const messages = this.messageBuffers.get(conversationId) ?? [];
    const totalMessages = messages.length;
    const rowHeight = Math.max(
      1,
      options?.row_height_px ?? this.defaultRowHeightPx,
    );
    const viewportHeight = Math.max(
      1,
      options?.viewport_height_px ?? this.defaultViewportHeightPx,
    );
    const overscan = Math.max(
      0,
      options?.overscan_count ?? this.defaultOverscanCount,
    );

    const totalHeightPx = totalMessages * rowHeight;
    const maxScrollOffset = Math.max(0, totalHeightPx - viewportHeight);
    const viewState = this.store.getViewState(conversationId);
    const isPinnedAtBottom = viewState?.is_pinned_at_bottom ?? true;

    const rawOffset =
      options?.scroll_offset_px ??
      (viewState !== undefined
        ? viewState.is_pinned_at_bottom && viewState.scroll_offset_px === 0
          ? maxScrollOffset
          : viewState.scroll_offset_px
        : maxScrollOffset);
    const clampedScroll = Math.min(Math.max(0, rawOffset), maxScrollOffset);

    if (totalMessages === 0) {
      return Object.freeze({
        conversation_id: conversationId,
        total_messages: 0,
        total_height_px: 0,
        scroll_offset_px: 0,
        is_pinned_at_bottom: isPinnedAtBottom,
        start_index: 0,
        end_index: 0,
        visible_items: Object.freeze([]),
        top_spacer_px: 0,
        bottom_spacer_px: 0,
      });
    }

    const firstVisible = Math.floor(clampedScroll / rowHeight);
    const visibleCount = Math.ceil(viewportHeight / rowHeight);
    const startIndex = Math.max(0, firstVisible - overscan);
    const endIndex = Math.min(
      totalMessages,
      firstVisible + visibleCount + overscan,
    );

    const visibleItems = messages.slice(startIndex, endIndex);
    const topSpacerPx = startIndex * rowHeight;
    const bottomSpacerPx = (totalMessages - endIndex) * rowHeight;

    return Object.freeze({
      conversation_id: conversationId,
      total_messages: totalMessages,
      total_height_px: totalHeightPx,
      scroll_offset_px: clampedScroll,
      is_pinned_at_bottom: isPinnedAtBottom,
      start_index: startIndex,
      end_index: endIndex,
      visible_items: Object.freeze(visibleItems),
      top_spacer_px: topSpacerPx,
      bottom_spacer_px: bottomSpacerPx,
    });
  }

  switchToConversation(
    conversationId: string,
  ): VirtualConversationSwitchResult<T> {
    const viewState = this.store.switchConversation(conversationId);
    const viewport = this.computeSlice(conversationId);
    return Object.freeze({
      view_state: viewState,
      viewport,
    });
  }
}

export interface ConciseTaskCardArtifactSummary {
  readonly artifact_version_id: string;
  readonly version_number: number;
  readonly title: string;
  readonly has_diff_preview: boolean;
  readonly accepted: boolean;
}

export interface ConciseTaskCardView {
  readonly task_id: string;
  readonly lead_agent_id: string;
  readonly lead_agent_name: string;
  readonly lead_avatar_ref: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly authoritative_state: AuthoritativeTaskState;
  readonly status_label_zh: string;
  readonly latest_progress_summary: string;
  readonly is_coarse_snapshot_only: boolean;
  readonly fake_percentage_bar_rendered: false;
  readonly needs_user_decision: boolean;
  readonly pending_decision_summary: string | null;
  readonly latest_artifact: ConciseTaskCardArtifactSummary | null;
  readonly coalesced_event_count: number;
  readonly interactive_controls_blocked: false;
  readonly requires_ceremony_or_reward_dismissal: false;
  readonly updated_at: string;
}

export interface TaskCardObservationEventInput {
  readonly session_epoch_id?: string;
  readonly local_seq?: number;
  readonly kind:
    | "started"
    | "progress"
    | "checkpoint_passed"
    | "user_question"
    | "native_approval_requested"
    | "artifact_emitted"
    | "completed"
    | "failed";
  readonly summary: string;
  readonly is_coarse_snapshot: boolean;
  readonly occurred_at: string;
}

export interface UpsertTaskCardInput {
  readonly task_id: string;
  readonly lead_agent_id: string;
  readonly lead_agent_name: string;
  readonly lead_avatar_ref?: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly authoritative_state?: AuthoritativeTaskState;
  readonly latest_progress_summary?: string;
  readonly is_coarse_snapshot_only?: boolean;
  readonly pending_decision_summary?: string | null;
  readonly updated_at?: string;
}

const CONCISE_TASK_STATUS_LABELS_ZH: Readonly<
  Record<AuthoritativeTaskState, string>
> = Object.freeze({
  queued: "排队中",
  waiting_device: "设备离线",
  running: TASK_STATE_TO_VISUAL_MAPPING.running.statusLabelZh,
  waiting_input: TASK_STATE_TO_VISUAL_MAPPING.waiting_input.statusLabelZh,
  waiting_approval: TASK_STATE_TO_VISUAL_MAPPING.waiting_approval.statusLabelZh,
  reconciling: TASK_STATE_TO_VISUAL_MAPPING.reconciling.statusLabelZh,
  outcome_unknown: TASK_STATE_TO_VISUAL_MAPPING.outcome_unknown.statusLabelZh,
  stop_requested: TASK_STATE_TO_VISUAL_MAPPING.stop_requested.statusLabelZh,
  stopped: TASK_STATE_TO_VISUAL_MAPPING.stopped.statusLabelZh,
  failed: TASK_STATE_TO_VISUAL_MAPPING.failed.statusLabelZh,
  delivered: "已交付",
  accepted: "已验收",
});

export function getConciseTaskStatusLabelZh(
  state: AuthoritativeTaskState,
): string {
  return CONCISE_TASK_STATUS_LABELS_ZH[state];
}

function isDecisionRequiredState(state: AuthoritativeTaskState): boolean {
  return state === "waiting_approval" || state === "waiting_input";
}

/**
 * Concise v0.7 Task Card & High-Frequency In-Place Observation Event Coalescer
 * (`TASK-V07-STEP6`, PRD v0.7 Ch 6, 8, 14.2; `AT-28`, `AT-29`, `AT-30`):
 * - Always maintains strictly ONE card per `task_id` and coalesces bursts of low-level
 *   execution events in place (`coalesced_event_count`), preventing chat stream flooding.
 * - Marks coarse polling connectors (`is_coarse_snapshot_only: true`) and never fabricates
 *   granular tool steps or fake percentage progress bars (`fake_percentage_bar_rendered: false`).
 * - Never blocks artifact inspection, Diff preview, revision, or acceptance behind reward
 *   or ceremony popups (`requires_ceremony_or_reward_dismissal: false`).
 */
export class TaskCardProjector {
  private readonly cards = new Map<string, ConciseTaskCardView>();

  upsertTaskCard(input: UpsertTaskCardInput): ConciseTaskCardView {
    const existing = this.cards.get(input.task_id);
    const state: AuthoritativeTaskState =
      input.authoritative_state ?? existing?.authoritative_state ?? "running";
    const avatarRef =
      input.lead_avatar_ref && input.lead_avatar_ref.trim().length > 0
        ? input.lead_avatar_ref.trim()
        : (existing?.lead_avatar_ref ?? BUILTIN_DEFAULT_AVATARS[0]);
    const needsDecision = isDecisionRequiredState(state);
    const pendingSummary =
      input.pending_decision_summary !== undefined
        ? input.pending_decision_summary
        : needsDecision
          ? (existing?.pending_decision_summary ?? null)
          : null;

    const card: ConciseTaskCardView = Object.freeze({
      task_id: input.task_id,
      lead_agent_id: input.lead_agent_id,
      lead_agent_name: input.lead_agent_name,
      lead_avatar_ref: avatarRef,
      permission_profile: input.permission_profile,
      authoritative_state: state,
      status_label_zh: getConciseTaskStatusLabelZh(state),
      latest_progress_summary:
        input.latest_progress_summary ??
        existing?.latest_progress_summary ??
        "任务已启动",
      is_coarse_snapshot_only:
        input.is_coarse_snapshot_only ??
        existing?.is_coarse_snapshot_only ??
        false,
      fake_percentage_bar_rendered: false,
      needs_user_decision: needsDecision,
      pending_decision_summary: pendingSummary,
      latest_artifact: existing?.latest_artifact ?? null,
      coalesced_event_count: existing?.coalesced_event_count ?? 0,
      interactive_controls_blocked: false,
      requires_ceremony_or_reward_dismissal: false,
      updated_at: input.updated_at ?? new Date().toISOString(),
    });

    this.cards.set(input.task_id, card);
    return card;
  }

  ingestObservationEvents(
    taskId: string,
    events: readonly TaskCardObservationEventInput[],
  ): ConciseTaskCardView {
    const existing = this.cards.get(taskId);
    if (!existing) {
      throw new Error(`Task card "${taskId}" not found in TaskCardProjector.`);
    }
    if (events.length === 0) {
      return existing;
    }

    let isCoarse = existing.is_coarse_snapshot_only;
    let latestSummary = existing.latest_progress_summary;
    let latestOccurredAt = existing.updated_at;
    let state = existing.authoritative_state;
    let needsDecision = existing.needs_user_decision;
    let pendingSummary = existing.pending_decision_summary;

    for (const evt of events) {
      if (evt.is_coarse_snapshot) {
        isCoarse = true;
      }
      latestSummary = evt.summary;
      latestOccurredAt = evt.occurred_at;
      if (evt.kind === "user_question") {
        state = "waiting_input";
        needsDecision = true;
        pendingSummary = evt.summary;
      } else if (evt.kind === "native_approval_requested") {
        state = "waiting_approval";
        needsDecision = true;
        pendingSummary = evt.summary;
      } else if (evt.kind === "failed") {
        state = "failed";
        needsDecision = false;
        pendingSummary = null;
      }
    }

    const updated: ConciseTaskCardView = Object.freeze({
      ...existing,
      authoritative_state: state,
      status_label_zh: getConciseTaskStatusLabelZh(state),
      latest_progress_summary: latestSummary,
      is_coarse_snapshot_only: isCoarse,
      fake_percentage_bar_rendered: false,
      needs_user_decision: needsDecision,
      pending_decision_summary: pendingSummary,
      coalesced_event_count: existing.coalesced_event_count + events.length,
      interactive_controls_blocked: false,
      requires_ceremony_or_reward_dismissal: false,
      updated_at: latestOccurredAt,
    });

    this.cards.set(taskId, updated);
    return updated;
  }

  attachDeliverable(
    taskId: string,
    deliverable: ConciseTaskCardArtifactSummary,
    options?: {
      readonly progress_summary?: string;
      readonly updated_at?: string;
    },
  ): ConciseTaskCardView {
    const existing = this.cards.get(taskId);
    if (!existing) {
      throw new Error(`Task card "${taskId}" not found in TaskCardProjector.`);
    }

    const nextState: AuthoritativeTaskState = deliverable.accepted
      ? "accepted"
      : "delivered";
    const updated: ConciseTaskCardView = Object.freeze({
      ...existing,
      authoritative_state: nextState,
      status_label_zh: getConciseTaskStatusLabelZh(nextState),
      latest_progress_summary:
        options?.progress_summary ??
        (deliverable.accepted
          ? `已验收成果 v${String(deliverable.version_number)}：${deliverable.title}`
          : `已交付成果 v${String(deliverable.version_number)}：${deliverable.title}`),
      needs_user_decision: false,
      pending_decision_summary: null,
      latest_artifact: Object.freeze({ ...deliverable }),
      interactive_controls_blocked: false,
      requires_ceremony_or_reward_dismissal: false,
      updated_at: options?.updated_at ?? new Date().toISOString(),
    });

    this.cards.set(taskId, updated);
    return updated;
  }

  updateAuthoritativeState(
    taskId: string,
    nextState: AuthoritativeTaskState,
    options?: {
      readonly progress_summary?: string;
      readonly pending_decision_summary?: string | null;
      readonly updated_at?: string;
    },
  ): ConciseTaskCardView {
    const existing = this.cards.get(taskId);
    if (!existing) {
      throw new Error(`Task card "${taskId}" not found in TaskCardProjector.`);
    }

    const needsDecision = isDecisionRequiredState(nextState);
    const pendingSummary =
      options?.pending_decision_summary !== undefined
        ? options.pending_decision_summary
        : needsDecision
          ? existing.pending_decision_summary
          : null;

    const updatedArtifact: ConciseTaskCardArtifactSummary | null =
      existing.latest_artifact !== null
        ? nextState === "accepted"
          ? Object.freeze({ ...existing.latest_artifact, accepted: true })
          : nextState === "delivered"
            ? Object.freeze({ ...existing.latest_artifact, accepted: false })
            : existing.latest_artifact
        : null;

    const updated: ConciseTaskCardView = Object.freeze({
      ...existing,
      authoritative_state: nextState,
      status_label_zh: getConciseTaskStatusLabelZh(nextState),
      latest_progress_summary:
        options?.progress_summary ?? existing.latest_progress_summary,
      needs_user_decision: needsDecision,
      pending_decision_summary: pendingSummary,
      latest_artifact: updatedArtifact,
      interactive_controls_blocked: false,
      requires_ceremony_or_reward_dismissal: false,
      updated_at: options?.updated_at ?? new Date().toISOString(),
    });

    this.cards.set(taskId, updated);
    return updated;
  }

  getTaskCard(taskId: string): ConciseTaskCardView | undefined {
    return this.cards.get(taskId);
  }

  listTaskCards(): readonly ConciseTaskCardView[] {
    return Object.freeze([...this.cards.values()]);
  }
}
