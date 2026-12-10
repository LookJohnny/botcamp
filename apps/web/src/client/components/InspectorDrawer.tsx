import {
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  Download,
  FileText,
  FolderGit2,
  Megaphone,
  MessageCircle,
  OctagonX,
  Palette,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  Square,
  Stethoscope,
  Trash2,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ActorGatekeeperPatchInput,
  ActorView,
  BotSelfTestResult,
  DrawerState,
  ReviseTaskInput,
  SocialProfileDetail,
  ThreadSummary,
  WorkspaceTask,
  WorkspaceTaskRevisionSnapshot,
} from "../types.js";
import {
  applyStatusMeta,
  changeKindSymbol,
  engineLabelForBot,
  formatShortTime,
  humanizeTaskStatusLabel,
  stripMarkdownToPlainText,
} from "../utils.js";
import { ArtifactAnnotatableViewer } from "./ArtifactAnnotatableViewer.js";
import { Avatar } from "./Avatar.js";
import { TaskReviewsPanel } from "./TaskReviewsPanel.js";
import {
  VillagerSprite,
  formatSpecialistArchetypeLabel,
} from "./VillagerSprite.js";

export interface InspectorDrawerProps {
  readonly state: DrawerState;
  readonly me: ActorView | null;
  readonly profileDetail: SocialProfileDetail | null;
  readonly profileLoading: boolean;
  readonly groupThread: ThreadSummary | null;
  readonly task: WorkspaceTask | null;
  readonly onClose: () => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly onStartDirectChat: (handle: string) => void;
  readonly onToggleFollow: (handle: string, isFollowing: boolean) => void;
  readonly onOpenInviteModal: (threadId: string) => void;
  readonly onOpenBindProjectDirModal: (thread: ThreadSummary) => void;
  readonly onInsertBotCommand: (botHandle: string, cmd: string) => void;
  readonly onApproveTask: (taskId: string) => void;
  readonly onAcceptTask: (taskId: string) => void;
  readonly onSelectTaskVariant?: (
    taskId: string,
    variantId: string,
  ) => Promise<void> | void;
  readonly onReviseTask: (
    taskId: string,
    feedbackOrPayload: ReviseTaskInput,
  ) => Promise<void>;
  readonly onRollbackTask: (
    taskId: string,
    targetRevision?: number,
  ) => Promise<void> | void;
  readonly onReopenTask?: (taskId: string) => Promise<void> | void;
  readonly onStopTask: (taskId: string) => void;
  readonly onHandoffTask: (
    taskId: string,
    reviewerBotHandle?: string,
  ) => Promise<void> | void;
  readonly onPublishTaskToFeed: (taskId: string) => void;
  readonly onOpenPromoteTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenScheduleFromTaskModal?: (task: WorkspaceTask) => void;
  readonly onTestBot: (handle: string) => Promise<BotSelfTestResult>;
  readonly availableBots?: readonly ActorView[];
  readonly onUpdateMyGatekeeper?: (
    patch: ActorGatekeeperPatchInput,
  ) => Promise<void>;
  readonly onInquireProfile?: (handle: string) => Promise<void>;
  readonly onOpenVillagerCustomizer?: (botHandle: string) => void;
  readonly onVisitHostCamp?: (hostHandle: string) => void;
  readonly onOpenStudioSharePoster?: (() => void) | undefined;
  readonly isBlockedByMe?: boolean | undefined;
  readonly onToggleBlock?:
    | ((handle: string, currentlyBlocked: boolean) => Promise<void> | void)
    | undefined;
  readonly onDeleteBot?: ((handle: string) => Promise<void> | void) | undefined;
  readonly minimalistMode?: boolean;
  readonly previewVariantId?: string | null | undefined;
  readonly onPreviewTaskVariant?: ((taskId: string, variantId: string) => void) | undefined;
}

export function InspectorDrawer({
  state,
  me,
  profileDetail,
  profileLoading,
  groupThread,
  task,
  onClose,
  onOpenProfile,
  onStartDirectChat,
  onToggleFollow,
  onOpenInviteModal,
  onOpenBindProjectDirModal,
  onInsertBotCommand,
  onApproveTask,
  onAcceptTask,
  onSelectTaskVariant,
  onReviseTask,
  onRollbackTask,
  onReopenTask,
  onStopTask,
  onHandoffTask,
  onPublishTaskToFeed,
  onOpenPromoteTaskModal,
  onOpenScheduleFromTaskModal,
  onTestBot,
  availableBots = [],
  onUpdateMyGatekeeper,
  onInquireProfile,
  onOpenVillagerCustomizer,
  onVisitHostCamp,
  onOpenStudioSharePoster,
  isBlockedByMe,
  onToggleBlock,
  onDeleteBot,
  minimalistMode = false,
  previewVariantId: externalPreviewVariantId,
  onPreviewTaskVariant,
}: InspectorDrawerProps) {
  const [selectedArtifactIdx, setSelectedArtifactIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [reviseFeedback, setReviseFeedback] = useState("");
  const [submittingRevise, setSubmittingRevise] = useState(false);
  const [handoffing, setHandoffing] = useState(false);
  const [selectingVariant, setSelectingVariant] = useState(false);
  const [localPreviewVariantId, setLocalPreviewVariantId] = useState<string | null>(null);
  const [historyPreviewVariantId, setHistoryPreviewVariantId] = useState<string | null>(null);
  const [versionMenuOpen, setVersionMenuOpen] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<number | null>(null);
  const [rollingBackRevision, setRollingBackRevision] = useState(false);
  const [reopeningTask, setReopeningTask] = useState(false);
  const [blockingBusy, setBlockingBusy] = useState(false);
  const [deletingOwnBot, setDeletingOwnBot] = useState(false);
  const previewVariantId = externalPreviewVariantId ?? localPreviewVariantId;
  const setPreviewVariantId = (nextVariantId: string | null): void => {
    setLocalPreviewVariantId(nextVariantId);
    if (task && nextVariantId) {
      onPreviewTaskVariant?.(task.task_id, nextVariantId);
    }
  };
  const [testingBot, setTestingBot] = useState(false);
  const [botTestResult, setBotTestResult] = useState<BotSelfTestResult | null>(
    null,
  );
  const [gkBotHandle, setGkBotHandle] = useState("");
  const [gkWelcomeTip, setGkWelcomeTip] = useState("");
  const [gkRules, setGkRules] = useState("");
  const [savingGk, setSavingGk] = useState(false);
  const [inquiringProfile, setInquiringProfile] = useState(false);

  const versionSnapshots = useMemo<readonly WorkspaceTaskRevisionSnapshot[]>(() => {
    if (!task) return [];
    const byRev = new Map<number, WorkspaceTaskRevisionSnapshot>();
    for (const snap of task.revision_history ?? []) {
      byRev.set(snap.revision, snap);
    }
    if (
      task.revision > 1 &&
      !byRev.has(task.revision - 1) &&
      task.previous_artifacts &&
      task.previous_artifacts.length > 0
    ) {
      byRev.set(task.revision - 1, {
        revision: task.revision - 1,
        summary: "上一版本历史快照",
        artifacts: task.previous_artifacts,
        updated_at: task.updated_at,
      });
    }
    if (!byRev.has(task.revision)) {
      byRev.set(task.revision, {
        revision: task.revision,
        summary: task.summary,
        artifacts: task.artifacts,
        ...(task.variant_candidates
          ? { variant_candidates: task.variant_candidates }
          : {}),
        ...(task.selected_variant_id !== undefined
          ? { selected_variant_id: task.selected_variant_id }
          : {}),
        updated_at: task.updated_at,
      });
    }
    return [...byRev.values()].sort((a, b) => b.revision - a.revision);
  }, [task]);

  useEffect(() => {
    setReviseOpen(false);
    setReviseFeedback("");
    setBotTestResult(null);
    setTestingBot(false);
    if (state.kind === "profile" && profileDetail) {
      const gk = profileDetail.gatekeeper ?? profileDetail.actor.gatekeeper;
      setGkBotHandle(gk?.bot_handle ?? "");
      setGkWelcomeTip(gk?.welcome_tip ?? "");
      setGkRules(gk?.rules ?? "");
    }
    if (state.kind === "workspace_task" && task) {
      const idx = state.initialArtifactFilename
        ? task.artifacts.findIndex(
            (a) => a.filename === state.initialArtifactFilename,
          )
        : 0;
      const safeIdx = idx >= 0 ? idx : 0;
      setSelectedArtifactIdx(safeIdx);
    }
  }, [state, task, profileDetail]);

  useEffect(() => {
    if (!versionMenuOpen) return;
    const onCaptureEscape = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setVersionMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onCaptureEscape, true);
    return () => window.removeEventListener("keydown", onCaptureEscape, true);
  }, [versionMenuOpen]);

  // Reset previewed candidate and historical revision when switching task or when revision advances.
  const workbenchTaskId = task?.task_id ?? null;
  const workbenchLatestRevision = task?.revision ?? null;
  useEffect(() => {
    setLocalPreviewVariantId(null);
    setHistoryPreviewVariantId(null);
    setPreviewRevision(null);
    setVersionMenuOpen(false);
  }, [workbenchTaskId]);
  useEffect(() => {
    setHistoryPreviewVariantId(null);
    setPreviewRevision(null);
    setVersionMenuOpen(false);
  }, [workbenchLatestRevision]);

  useEffect(() => {
    if (state.kind === "closed") return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.kind, onClose]);

  if (state.kind === "closed") {
    return null;
  }

  // ─── Profile Drawer Mode ────────────────────────────────────────────────
  if (state.kind === "profile") {
    const actor = profileDetail?.actor;
    return (
      <aside className="bc-drawer" data-testid="inspector-drawer">
        <div className="bc-drawer-header">
          <span>{actor?.kind === "bot" ? "Bot 智能体主页" : "个人主页名片"}</span>
          <button type="button" className="bc-hover-btn" onClick={onClose} title="关闭抽屉">
            <X size={18} />
          </button>
        </div>

        <div className="bc-drawer-body">
          {profileLoading || !profileDetail || !actor ? (
            <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: 12 }}>
              正在加载主页资料...
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 8 }}>
                {!minimalistMode && actor.kind === "bot" && actor.villager ? (
                  <div className="bc-drawer-villager-stage">
                    <VillagerSprite
                      spec={actor.villager}
                      size={88}
                      activityKind="idle"
                    />
                  </div>
                ) : (
                  <Avatar
                    hue={actor.avatar_hue}
                    emoji={actor.avatar_emoji}
                    label={actor.display_name}
                    size={72}
                    kind={actor.kind}
                    onlineState={actor.online_state}
                    villager={minimalistMode ? null : actor.villager}
                  />
                )}
                <div>
                  <div style={{ fontSize: "18px", fontWeight: 800 }}>
                    {actor.display_name}
                  </div>
                  <div style={{ fontSize: "13px", color: "var(--accent-sky)" }}>
                    @{actor.handle}
                  </div>
                  <div style={{ fontSize: "12.5px", color: "var(--text-muted)", marginTop: 2 }}>
                    {actor.role_title}
                  </div>
                </div>
                {!minimalistMode && actor.kind === "bot" && actor.villager ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                    <span className="bc-bot-chip">
                      {formatSpecialistArchetypeLabel(actor.villager)}
                    </span>
                    {onOpenVillagerCustomizer ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        style={{ whiteSpace: "nowrap" }}
                        onClick={() => onOpenVillagerCustomizer(actor.handle)}
                      >
                        <Palette size={13} />
                        <span>定制专家形象</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {actor.kind === "bot" ? (
                  <span className="bc-bot-chip">
                    {engineLabelForBot(
                      actor.bot_engine,
                      actor.oar_runtime_family,
                      actor.cloud_model,
                    )}
                  </span>
                ) : null}
                <div style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {actor.bio || "这个人很神秘，还没有写简介。"}
                </div>
              </div>

              {/* Stats */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: 8,
                  padding: "10px 8px",
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                  textAlign: "center",
                }}
              >
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.followers_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>粉丝</div>
                </div>
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.following_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>关注</div>
                </div>
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.posts_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>动态</div>
                </div>
              </div>

              {/* Visit Host Camp CTA & First-Class Studio Share Poster Entry */}
              {me &&
              (actor.handle === me.handle ||
                (actor.kind === "bot" && actor.owner_handle === me.handle)) &&
              ((!minimalistMode && Boolean(onVisitHostCamp)) ||
                Boolean(onOpenStudioSharePoster)) ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {!minimalistMode && onVisitHostCamp ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid="profile-visit-camp-btn"
                      style={{
                        flex: "1 1 140px",
                        background:
                          "linear-gradient(135deg, #4da66d 0%, #3a8d59 100%)",
                        borderColor: "#357f50",
                        color: "#ffffff",
                        boxShadow: "0 3px 10px rgba(58, 141, 89, 0.28)",
                        padding: "9px 14px",
                      }}
                      onClick={() =>
                        onVisitHostCamp(
                          actor.kind === "bot" && actor.owner_handle
                            ? actor.owner_handle
                            : actor.handle,
                        )
                      }
                    >
                      {actor.handle === me.handle
                        ? "回到我的工作室"
                        : "在我的工作室查看该助理"}
                    </button>
                  ) : null}
                  {onOpenStudioSharePoster ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid="open-studio-share-poster-btn"
                      style={{
                        flex: "1 1 120px",
                        padding: "9px 14px",
                        whiteSpace: "nowrap",
                      }}
                      onClick={onOpenStudioSharePoster}
                    >
                      <span>📤 分享名片</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Actions */}
              {me && actor.handle !== me.handle ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {(profileDetail.gatekeeper?.enabled ||
                    actor.gatekeeper?.enabled) &&
                  actor.kind === "human" &&
                  onInquireProfile ? (
                    <div className="bc-profile-gatekeeper-card">
                      <div className="bc-profile-gk-title">
                        🛡️ 已开启 AI 助理迎宾初筛
                      </div>
                      {(profileDetail.gatekeeper?.welcome_tip ||
                        actor.gatekeeper?.welcome_tip) ? (
                        <div className="bc-profile-gk-tip">
                          {profileDetail.gatekeeper?.welcome_tip ||
                            actor.gatekeeper?.welcome_tip}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        className="bc-btn success"
                        data-testid="profile-inquire-btn"
                        disabled={inquiringProfile}
                        onClick={() => {
                          if (inquiringProfile) return;
                          setInquiringProfile(true);
                          void onInquireProfile(actor.handle).finally(() =>
                            setInquiringProfile(false),
                          );
                        }}
                      >
                        <span>
                          {inquiringProfile
                            ? "正在进入迎宾接待..."
                            : "👋 找 TA 的助理先聊聊"}
                        </span>
                      </button>
                    </div>
                  ) : null}

                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="bc-btn primary"
                      style={{ flex: 1 }}
                      disabled={Boolean(isBlockedByMe ?? profileDetail.blocked_by_me)}
                      onClick={() => onStartDirectChat(actor.handle)}
                    >
                      <MessageCircle size={15} />
                      <span>发私信</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn"
                      style={{ flex: 1 }}
                      onClick={() =>
                        onToggleFollow(actor.handle, profileDetail.is_following)
                      }
                    >
                      {profileDetail.is_following ? "已关注" : "+ 关注"}
                    </button>
                  </div>

                  {onToggleBlock ? (
                    <button
                      type="button"
                      className={`bc-btn sm ${
                        (isBlockedByMe ?? profileDetail.blocked_by_me)
                          ? "amber"
                          : "ghost"
                      }`}
                      data-testid="profile-block-toggle-btn"
                      disabled={blockingBusy}
                      style={{ width: "100%" }}
                      onClick={() => {
                        if (blockingBusy) return;
                        const currentlyBlocked = Boolean(
                          isBlockedByMe ?? profileDetail.blocked_by_me,
                        );
                        setBlockingBusy(true);
                        void Promise.resolve(
                          onToggleBlock(actor.handle, currentlyBlocked),
                        ).finally(() => setBlockingBusy(false));
                      }}
                    >
                      <OctagonX size={13} />
                      <span>
                        {blockingBusy
                          ? "处理中…"
                          : (isBlockedByMe ?? profileDetail.blocked_by_me)
                            ? "解除拉黑"
                            : "拉黑屏蔽"}
                      </span>
                    </button>
                  ) : null}

                  {actor.kind === "bot" &&
                  actor.owner_handle === me.handle &&
                  onDeleteBot ? (
                    <button
                      type="button"
                      className="bc-btn sm danger"
                      data-testid={`drawer-delete-bot-btn-${actor.handle}`}
                      disabled={deletingOwnBot}
                      style={{ width: "100%" }}
                      onClick={() => {
                        if (deletingOwnBot) return;
                        setDeletingOwnBot(true);
                        void Promise.resolve(onDeleteBot(actor.handle)).finally(
                          () => setDeletingOwnBot(false),
                        );
                      }}
                    >
                      <Trash2 size={13} />
                      <span>{deletingOwnBot ? "删除中…" : "删除自定义助理"}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Own Profile Gatekeeper Controls */}
              {me && actor.handle === me.handle && onUpdateMyGatekeeper ? (
                <div className="bc-profile-gatekeeper-card own">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div className="bc-profile-gk-title">
                      🛡️ 陌生人咨询先由 AI 助理迎宾初筛
                    </div>
                    <button
                      type="button"
                      className={`bc-btn sm ${
                        profileDetail.gatekeeper?.enabled ||
                        actor.gatekeeper?.enabled
                          ? "success"
                          : ""
                      }`}
                      data-testid="toggle-my-gatekeeper-btn"
                      disabled={savingGk}
                      onClick={() => {
                        if (savingGk) return;
                        const currentlyEnabled = Boolean(
                          profileDetail.gatekeeper?.enabled ||
                            actor.gatekeeper?.enabled,
                        );
                        setSavingGk(true);
                        void onUpdateMyGatekeeper({
                          enabled: !currentlyEnabled,
                          ...(gkBotHandle ? { bot_handle: gkBotHandle } : {}),
                          welcome_tip:
                            gkWelcomeTip.trim() ||
                            `您好！请先告诉我的 AI 助理您的来意和需求，合适的话我会第一时间本人来聊～`,
                          rules: gkRules.trim(),
                        }).finally(() => setSavingGk(false));
                      }}
                    >
                      {profileDetail.gatekeeper?.enabled ||
                      actor.gatekeeper?.enabled
                        ? "已开启 ✓"
                        : "点击开启"}
                    </button>
                  </div>

                  {profileDetail.gatekeeper?.enabled ||
                  actor.gatekeeper?.enabled ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                      <select
                        className="bc-field-select"
                        value={gkBotHandle}
                        onChange={(e) => setGkBotHandle(e.target.value)}
                      >
                        <option value="">自动使用我的默认初筛助理</option>
                        {availableBots
                          .filter((b) => b.kind === "bot" && b.handle !== "guide")
                          .map((b) => (
                            <option key={b.handle} value={b.handle}>
                              {b.avatar_emoji} {b.display_name} (@{b.handle})
                            </option>
                          ))}
                      </select>
                      <textarea
                        className="bc-field-textarea"
                        rows={2}
                        placeholder="迎宾开场白（例如：咨询合作请先说明时间、事项和预算）"
                        value={gkWelcomeTip}
                        onChange={(e) => setGkWelcomeTip(e.target.value)}
                      />
                      <textarea
                        className="bc-field-textarea"
                        rows={2}
                        placeholder="筛掉什么类型的咨询（例如：广告推销、不符预算请礼貌婉拒）"
                        value={gkRules}
                        onChange={(e) => setGkRules(e.target.value)}
                      />
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        disabled={savingGk}
                        onClick={() => {
                          if (savingGk) return;
                          setSavingGk(true);
                          void onUpdateMyGatekeeper({
                            enabled: true,
                            bot_handle: gkBotHandle || null,
                            welcome_tip: gkWelcomeTip.trim(),
                            rules: gkRules.trim(),
                          }).finally(() => setSavingGk(false));
                        }}
                      >
                        {savingGk ? "保存中..." : "保存迎宾规则"}
                      </button>
                    </div>
                  ) : (
                    <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                      开启后，陌生人访问你的主页会先看到「👋 找 TA 的助理先聊聊」，只把对口的人转给你本人。
                    </div>
                  )}
                </div>
              ) : null}

              {/* Bot Engine & Slash Commands */}
              {actor.kind === "bot" && profileDetail.bot_runtime_status ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: "12.5px", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Cpu size={14} color="var(--accent-sky)" />
                      <span>实时引擎状态</span>
                    </span>
                    <span
                      className={`bc-task-status-badge ${
                        profileDetail.bot_runtime_status.state === "available" ||
                        profileDetail.bot_runtime_status.state === "cloud_ready"
                          ? "delivered"
                          : profileDetail.bot_runtime_status.state === "needs_login"
                            ? "waiting_approval"
                            : "queued"
                      }`}
                    >
                      {profileDetail.bot_runtime_status.state}
                    </span>
                  </div>
                  <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                    {profileDetail.bot_runtime_status.summary}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="bc-btn sm"
                      data-testid="test-bot-btn"
                      disabled={testingBot}
                      onClick={() => {
                        if (testingBot) return;
                        setTestingBot(true);
                        void onTestBot(actor.handle)
                          .then((res) => setBotTestResult(res))
                          .finally(() => setTestingBot(false));
                      }}
                    >
                      <Stethoscope size={13} />
                      <span>{testingBot ? "自检中..." : "🩺 连通自检"}</span>
                    </button>
                  </div>
                  {botTestResult ? (
                    <div
                      className={`bc-self-test-banner ${botTestResult.ok ? "ok" : "err"}`}
                      data-testid="bot-test-result"
                    >
                      <div className="bc-self-test-title">
                        {botTestResult.ok ? "✅ 连通自检通过" : "⚠️ 连通自检未就绪"}
                        {botTestResult.latency_ms > 0
                          ? ` · ${String(botTestResult.latency_ms)} ms`
                          : ""}
                      </div>
                      <div className="bc-self-test-summary">{botTestResult.summary}</div>
                      {botTestResult.action_hint ? (
                        <div className="bc-self-test-hint">
                          建议：{botTestResult.action_hint}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {actor.slash_commands.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)", fontWeight: 600 }}>
                        支持的快捷指令（点击发私信使用）
                      </div>
                      {actor.slash_commands.map((spec) => (
                        <button
                          key={spec.cmd}
                          type="button"
                          className="bc-btn sm"
                          style={{
                            justifyContent: "flex-start",
                            textAlign: "left",
                            whiteSpace: "normal",
                            flexShrink: 1,
                          }}
                          onClick={() => onInsertBotCommand(actor.handle, spec.cmd)}
                        >
                          <code className="bc-inline-code">{spec.cmd}</code>
                          <span style={{ fontSize: "12px", fontWeight: 400, color: "var(--text-secondary)" }}>
                            {spec.desc}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Recent Public Posts */}
              <div>
                <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", marginBottom: 8 }}>
                  近期发布的动态（{String(profileDetail.recent_posts.length)}）
                </div>
                {profileDetail.recent_posts.length === 0 ? (
                  <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                    暂无公开动态
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {profileDetail.recent_posts.slice(0, 5).map((p) => (
                      <div
                        key={p.post_id}
                        style={{
                          padding: 10,
                          borderRadius: 11,
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: "13px", marginBottom: 4 }}>
                          {stripMarkdownToPlainText(p.title) || "广场动态"}
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                          {(() => {
                            const plain = stripMarkdownToPlainText(p.body);
                            return plain.length > 120
                              ? `${plain.slice(0, 120)}…`
                              : plain;
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    );
  }

  // ─── Group / Channel Info Drawer Mode ───────────────────────────────────
  if (state.kind === "group" && groupThread) {
    return (
      <aside className="bc-drawer" data-testid="inspector-drawer">
        <div className="bc-drawer-header">
          <span>{groupThread.thread_kind === "channel" ? "频道资料" : "协作群资料"}</span>
          <button type="button" className="bc-hover-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="bc-drawer-body">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 8 }}>
            <Avatar
              hue={groupThread.avatar_hue}
              emoji={groupThread.avatar_emoji}
              label={groupThread.title}
              size={64}
              kind={groupThread.thread_kind}
            />
            <div style={{ fontSize: "17px", fontWeight: 800 }}>{groupThread.title}</div>
            <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
              {groupThread.subtitle}
            </div>
            {groupThread.description ? (
              <div style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                {groupThread.description}
              </div>
            ) : null}
            {groupThread.workspace_label ? (
              <span className="bc-tag-chip">🗂 {groupThread.workspace_label}</span>
            ) : null}
            {groupThread.source_project_dir ? (
              <span
                className="bc-tag-chip"
                title={groupThread.source_project_dir}
                style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}
              >
                📁 {groupThread.source_project_dir}
              </span>
            ) : null}
          </div>

          {groupThread.thread_kind === "group" &&
          (groupThread.members.some((m) => m.kind === "bot") ||
            groupThread.shared_bot_policy === "group_draft_owner_approve") ? (
            <div
              data-testid="shared-bot-policy-banner"
              style={{
                padding: "9px 11px",
                borderRadius: 11,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-strong)",
                fontSize: "12px",
                lineHeight: 1.5,
                color: "var(--text-secondary)",
              }}
            >
              🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人
              {groupThread.authority_owner_handle
                ? ` @${groupThread.authority_owner_handle} `
                : ""}
              拍板
            </div>
          ) : null}

          {groupThread.thread_kind === "group" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="bc-btn primary"
                onClick={() => onOpenInviteModal(groupThread.thread_id)}
              >
                <UserPlus size={15} />
                <span>邀请新队友或 Bot 进群</span>
              </button>
              <button
                type="button"
                className="bc-btn"
                onClick={() => onOpenBindProjectDirModal(groupThread)}
              >
                <FolderGit2 size={15} />
                <span>
                  {groupThread.source_project_dir
                    ? "修改 / 解除绑定本机项目目录"
                    : "绑定本机项目目录"}
                </span>
              </button>
            </div>
          ) : null}

          <div>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", marginBottom: 8 }}>
              成员列表（{String(groupThread.members.length)}）
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {groupThread.members.map((member) => (
                <button
                  key={member.handle}
                  type="button"
                  className="bc-account-option"
                  onClick={() => onOpenProfile(member.handle)}
                >
                  <Avatar
                    hue={member.avatar_hue}
                    emoji={member.avatar_emoji}
                    label={member.display_name}
                    size={34}
                    kind={member.kind}
                    onlineState={member.online_state}
                    villager={minimalistMode ? null : member.villager}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "13px", fontWeight: 600 }}>
                      {member.display_name}
                    </div>
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      @{member.handle} · {member.role}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // ─── Workspace Task / Diff / Artifact Inspector Mode ────────────────────
  const activeHistoricalSnapshot =
    task && previewRevision !== null && previewRevision !== task.revision
      ? (versionSnapshots.find((s) => s.revision === previewRevision) ?? null)
      : null;
  const displayedRevision = activeHistoricalSnapshot?.revision ?? task?.revision ?? 1;
  const canSelectVersion = Boolean(
    task && (task.revision > 1 || versionSnapshots.length > 1),
  );
  const displayedArtifacts =
    activeHistoricalSnapshot?.artifacts ?? task?.artifacts ?? [];
  const activeArtifact =
    displayedArtifacts[selectedArtifactIdx] ?? displayedArtifacts[0] ?? null;
  const applyMeta = task ? applyStatusMeta(task.apply_status) : null;
  const isDiskApplyApproval = Boolean(
    task?.source_project_dir &&
      (task.apply_status === "pending_apply" || task.apply_status === "conflict"),
  );
  const isBlockedNonOwnerApproval = Boolean(
    task?.authority_owner_handle &&
      me &&
      task.authority_owner_handle.toLowerCase() !== me.handle.toLowerCase(),
  );

  const variants = activeHistoricalSnapshot
    ? (activeHistoricalSnapshot.variant_candidates ?? [])
    : (task?.variant_candidates ?? []);
  const hasTwoVariants = variants.length >= 2;
  const effectiveSelectedVariantId = activeHistoricalSnapshot
    ? (activeHistoricalSnapshot.selected_variant_id ?? null)
    : (task?.selected_variant_id ?? null);
  const effectivePreviewVariantId = activeHistoricalSnapshot
    ? historyPreviewVariantId
    : previewVariantId;
  const activeVariantId =
    effectivePreviewVariantId ??
    effectiveSelectedVariantId ??
    variants[0]?.variant_id ??
    null;
  const activeVariant =
    variants.find((v) => v.variant_id === activeVariantId) ?? variants[0] ?? null;
  const isActiveVariantAdopted = Boolean(
    !activeHistoricalSnapshot &&
      task &&
      activeVariant &&
      task.selected_variant_id === activeVariant.variant_id &&
      task.status === "accepted",
  );
  // Previewing a candidate (isolated between historical snapshot and live task) shows its draft on the paper.
  const paperDoc =
    hasTwoVariants &&
    activeVariant &&
    (effectivePreviewVariantId || effectiveSelectedVariantId || !activeArtifact)
      ? {
          filename: activeVariant.filename,
          language: activeVariant.language,
          content: activeVariant.content,
          unifiedDiff:
            activeArtifact && activeArtifact.filename === activeVariant.filename
              ? activeArtifact.unified_diff
              : undefined,
        }
      : activeArtifact
        ? {
            filename: activeArtifact.filename,
            language: activeArtifact.language,
            content: activeArtifact.content,
            unifiedDiff: activeArtifact.unified_diff,
          }
        : null;
  const previousArtifactContent = (() => {
    if (!paperDoc || !task) return null;
    if (displayedRevision > 1) {
      const priorSnap = versionSnapshots.find(
        (s) => s.revision === displayedRevision - 1,
      );
      if (priorSnap && priorSnap.artifacts.length > 0) {
        const matchInPrior = priorSnap.artifacts.find(
          (a) => a.filename === paperDoc.filename,
        );
        if (matchInPrior) return matchInPrior.content;
        return priorSnap.artifacts[0]?.content ?? null;
      }
    }
    if (
      !activeHistoricalSnapshot &&
      task.previous_artifacts &&
      task.previous_artifacts.length > 0
    ) {
      const exactMatch = task.previous_artifacts.find(
        (a) => a.filename === paperDoc.filename,
      );
      if (exactMatch) return exactMatch.content;
      if (hasTwoVariants || (task.revision ?? 1) >= 2) {
        return task.previous_artifacts[0]?.content ?? null;
      }
    }
    if (displayedRevision >= 2 && activeArtifact?.base_content) {
      return activeArtifact.base_content;
    }
    return null;
  })();
  const isPreviewingHistoricalSnapshot = Boolean(activeHistoricalSnapshot);
  const isAcceptedLocked = Boolean(
    !isPreviewingHistoricalSnapshot && task && task.status === "accepted",
  );
  const canRevise =
    !isPreviewingHistoricalSnapshot &&
    task !== null &&
    (task.status === "waiting_approval" || task.status === "delivered");
  const canHandoffReview =
    !isPreviewingHistoricalSnapshot &&
    task !== null &&
    (task.status === "waiting_approval" ||
      task.status === "delivered" ||
      task.status === "accepted");
  const canSaveHabit =
    task !== null &&
    (task.status === "delivered" || task.status === "accepted") &&
    Boolean(onOpenPromoteTaskModal || onOpenScheduleFromTaskModal);

  const handleCopyArtifact = (): void => {
    if (!paperDoc) return;
    void navigator.clipboard?.writeText(paperDoc.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  const handleDownloadArtifact = (): void => {
    if (!paperDoc) return;
    const blob = new Blob([paperDoc.content], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = paperDoc.filename.split("/").pop() || "artifact.txt";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside
      className="bc-drawer bc-workbench"
      data-testid="inspector-drawer"
      aria-label="📄 成果阅读与直接批注"
      onKeyDown={(e) => {
        if (e.key === "Escape" && versionMenuOpen) {
          e.preventDefault();
          e.stopPropagation();
          setVersionMenuOpen(false);
        }
      }}
    >
      <div className="bc-drawer-header bc-workbench-header">
        <div className="bc-workbench-title">
          <FileText size={15} className="bc-workbench-title-icon" />
          <span className="bc-workbench-title-text" title={task?.title}>
            {task?.title ?? "成果阅读与直接批注"}
          </span>
          {task ? (
            canSelectVersion ? (
              <div className="bc-version-dropdown-wrap">
                <button
                  type="button"
                  className={`bc-version-pill bc-version-pill-interactive ${
                    activeHistoricalSnapshot ? "previewing-history" : ""
                  }`}
                  data-testid="workbench-version-selector-btn"
                  aria-haspopup="listbox"
                  aria-expanded={versionMenuOpen}
                  title="点击切换预览历史版本快照"
                  onClick={() => setVersionMenuOpen((prev) => !prev)}
                >
                  <span>v{String(displayedRevision)}</span>
                  <ChevronDown size={11} aria-hidden="true" />
                </button>
                {versionMenuOpen ? (
                  <>
                    <div
                      className="bc-minimal-popover-scrim"
                      onClick={() => setVersionMenuOpen(false)}
                    />
                    <div
                      className="bc-version-dropdown bc-version-dropdown-menu"
                      data-testid="workbench-version-menu"
                      role="listbox"
                      aria-label="版本历史快照"
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setVersionMenuOpen(false);
                        }
                      }}
                    >
                      {versionSnapshots.map((snap) => {
                        const isLatest = snap.revision === task.revision;
                        const isSelectedRev =
                          snap.revision === displayedRevision;
                        return (
                          <button
                            key={snap.revision}
                            type="button"
                            role="option"
                            aria-selected={isSelectedRev}
                            className={`bc-version-dropdown-item ${
                              isSelectedRev ? "active" : ""
                            }`}
                            data-testid={`workbench-version-option-v${String(snap.revision)}`}
                            onClick={() => {
                              setPreviewRevision(
                                isLatest ? null : snap.revision,
                              );
                              setHistoryPreviewVariantId(null);
                              setSelectedArtifactIdx(0);
                              setVersionMenuOpen(false);
                            }}
                          >
                            <div className="bc-version-dropdown-item-top">
                              <span className="bc-version-dropdown-rev">
                                v{String(snap.revision)}
                                {isLatest ? " · 当前最新" : " · 历史快照"}
                              </span>
                              <span className="bc-version-dropdown-time">
                                {formatShortTime(snap.updated_at)}
                              </span>
                            </div>
                            {snap.summary ? (
                              <div className="bc-version-dropdown-summary">
                                {snap.summary.slice(0, 56)}
                                {snap.summary.length > 56 ? "…" : ""}
                              </div>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <span className="bc-version-pill">v{String(task.revision)}</span>
            )
          ) : null}
        </div>

        <div className="bc-workbench-header-actions">
          {task && hasTwoVariants && activeVariant ? (
            <>
              <div className="bc-segmented bc-workbench-variants" role="tablist">
                {variants.map((cand, idx) => {
                  const isVariantAdoptedInScope = activeHistoricalSnapshot
                    ? activeHistoricalSnapshot.selected_variant_id === cand.variant_id
                    : task.selected_variant_id === cand.variant_id &&
                      task.status === "accepted";
                  return (
                    <button
                      key={cand.variant_id}
                      type="button"
                      role="tab"
                      aria-selected={cand.variant_id === activeVariant.variant_id}
                      className={`bc-segmented-item ${
                        cand.variant_id === activeVariant.variant_id ? "active" : ""
                      }`}
                      data-testid={`drawer-variant-tab-${cand.variant_id}`}
                      title={`${cand.label} · 由 ${cand.author_display_name} 起草`}
                      onClick={() => {
                        if (activeHistoricalSnapshot) {
                          setHistoryPreviewVariantId(cand.variant_id);
                        } else {
                          setPreviewVariantId(cand.variant_id);
                        }
                      }}
                    >
                      方案 {String.fromCharCode(65 + idx)}
                      {isVariantAdoptedInScope ? (
                        <Check size={11} aria-label="已采用" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {isPreviewingHistoricalSnapshot ? (
                <span
                  className="bc-version-pill"
                  data-testid="drawer-history-variant-hint"
                  title="历史快照仅供预览，请先点击下方「⏪ 回滚恢复到此版」后再采用方案"
                >
                  请先「⏪ 回滚恢复到此版」
                </span>
              ) : onSelectTaskVariant &&
                !isActiveVariantAdopted &&
                task.status !== "stopped" &&
                task.status !== "failed" ? (
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="drawer-select-variant-btn"
                  disabled={selectingVariant}
                  onClick={() => {
                    if (selectingVariant) return;
                    setSelectingVariant(true);
                    void Promise.resolve(
                      onSelectTaskVariant(task.task_id, activeVariant.variant_id),
                    ).finally(() => setSelectingVariant(false));
                  }}
                >
                  {selectingVariant ? "采用中…" : "采用此版"}
                </button>
              ) : null}
            </>
          ) : null}

          {paperDoc ? (
            <>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={handleCopyArtifact}
                title="复制内容"
                aria-label="复制内容"
              >
                {copied ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
              </button>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={handleDownloadArtifact}
                title="下载文件"
                aria-label="下载文件"
              >
                <Download size={14} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="bc-hover-btn"
            onClick={onClose}
            title="关闭工作台"
            aria-label="关闭工作台"
          >
            <X size={17} />
          </button>
        </div>
      </div>

      <div className="bc-drawer-body bc-workbench-body">
        {!task ? (
          <div className="bc-workbench-empty">未找到任务详情。</div>
        ) : (
          <>
            <div className="bc-workbench-meta">
              <span className={`bc-status-dot ${task.status}`} aria-hidden="true" />
              <span>{humanizeTaskStatusLabel(task.status, task.status_label_zh)}</span>
              {task.permission_profile === "managed_workspace" ? (
                <>
                  <span className="bc-workbench-meta-sep">·</span>
                  <span>受控隔离副本</span>
                </>
              ) : null}
              {applyMeta ? (
                <span className={`bc-apply-badge ${applyMeta.tone}`}>
                  {applyMeta.label}
                </span>
              ) : null}
              {hasTwoVariants && activeVariant ? (
                <>
                  <span className="bc-workbench-meta-sep">·</span>
                  <span>
                    {activeVariant.label} · 由 {activeVariant.author_display_name} 起草
                  </span>
                </>
              ) : null}
            </div>

            {activeHistoricalSnapshot ? (
              <div
                className="bc-history-preview-banner"
                data-testid="workbench-history-preview-banner"
              >
                <div className="bc-history-preview-text">
                  <span>
                    正在预览历史快照{" "}
                    <strong>v{String(activeHistoricalSnapshot.revision)}</strong>{" "}
                    · 当前最新为 <strong>v{String(task.revision)}</strong>
                  </span>
                </div>
                <div className="bc-history-preview-actions">
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="workbench-exit-history-preview-btn"
                    onClick={() => {
                      setHistoryPreviewVariantId(null);
                      setPreviewRevision(null);
                    }}
                  >
                    返回最新版 (v{String(task.revision)})
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="workbench-restore-revision-btn"
                    disabled={rollingBackRevision}
                    onClick={() => {
                      if (rollingBackRevision) return;
                      setRollingBackRevision(true);
                      void Promise.resolve(
                        onRollbackTask(
                          task.task_id,
                          activeHistoricalSnapshot.revision,
                        ),
                      )
                        .then(() => {
                          setPreviewRevision(null);
                        })
                        .finally(() => setRollingBackRevision(false));
                    }}
                  >
                    <span>
                      {rollingBackRevision
                        ? "回滚恢复中…"
                        : "⏪ 回滚恢复到此版"}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}

            {displayedArtifacts.length > 1 && !effectivePreviewVariantId ? (
              <div className="bc-workbench-file-tabs">
                {displayedArtifacts.map((art, idx) => {
                  const kindSym = changeKindSymbol(art.change_kind);
                  return (
                    <button
                      key={art.artifact_id}
                      type="button"
                      className={`bc-workbench-file-tab ${
                        idx === selectedArtifactIdx ? "active" : ""
                      }`}
                      onClick={() => {
                        setSelectedArtifactIdx(idx);
                      }}
                    >
                      {kindSym ? `${kindSym} ` : ""}
                      {art.filename}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {task.apply_error ? (
              <div className="bc-apply-error-box">{task.apply_error}</div>
            ) : null}

            <div className="bc-workbench-paper">
              {paperDoc ? (
                <ArtifactAnnotatableViewer
                  filename={paperDoc.filename}
                  language={paperDoc.language}
                  content={paperDoc.content}
                  previousContent={previousArtifactContent}
                  unifiedDiff={paperDoc.unifiedDiff}
                  revisionNumber={displayedRevision}
                  readOnly={!canRevise}
                  busy={submittingRevise || task.apply_status === "applying"}
                  onSubmitAnnotations={async (annotations, summaryNote) => {
                    if (!canRevise) {
                      throw new Error("当前任务处于只读状态，无法提交批注修订");
                    }
                    setSubmittingRevise(true);
                    try {
                      await onReviseTask(task.task_id, {
                        annotations,
                        ...(summaryNote ? { feedback: summaryNote } : {}),
                      });
                    } finally {
                      setSubmittingRevise(false);
                    }
                  }}
                />
              ) : (
                <div className="bc-workbench-empty">
                  {task.status === "queued" || task.status === "running"
                    ? "助手正在整理成果，完成后会直接出现在这张纸面上…"
                    : "该任务暂无独立文件产物。"}
                </div>
              )}
            </div>

            {/* Calm decision row: one primary decision + revise, everything else folds below */}
            {!isPreviewingHistoricalSnapshot ? (
              <div className="bc-workbench-actions">
                {task.status === "queued" || task.status === "running" ? (
                  <button
                    type="button"
                    className="bc-btn ghost"
                    data-testid="drawer-stop-bot-btn"
                    onClick={() => onStopTask(task.task_id)}
                  >
                    <Square size={12} />
                    <span>停止执行</span>
                  </button>
                ) : null}

                {task.status === "waiting_approval" ? (
                  isBlockedNonOwnerApproval ? (
                    <div
                      className="bc-owner-approval-badge"
                      data-testid="owner-only-approval-badge"
                      title={`群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @${task.authority_owner_handle ?? ""} 拍板`}
                    >
                      <span>🔒 待 @{task.authority_owner_handle} 拍板</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="bc-btn primary"
                      data-testid="drawer-approve-task-btn"
                      disabled={task.apply_status === "applying"}
                      onClick={() => onApproveTask(task.task_id)}
                    >
                      <ShieldCheck size={14} />
                      <span>
                        {isDiskApplyApproval ? "批准并写入本地目录" : "批准并交付"}
                      </span>
                    </button>
                  )
                ) : null}

                {task.status === "delivered" ? (
                  <button
                    type="button"
                    className="bc-btn primary"
                    data-testid="drawer-accept-task-btn"
                    onClick={() => onAcceptTask(task.task_id)}
                  >
                    <CheckCircle2 size={14} />
                    <span>确认采用</span>
                  </button>
                ) : null}

                {canRevise ? (
                  <button
                    type="button"
                    className={`bc-btn ghost ${reviseOpen ? "active" : ""}`}
                    data-testid="drawer-revise-task-btn"
                    disabled={task.apply_status === "applying"}
                    onClick={() => setReviseOpen((prev) => !prev)}
                  >
                    <Wrench size={13} />
                    <span>整体修改意见（生成 v{String(task.revision + 1)}）</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {isAcceptedLocked ? (
              <div
                className="bc-accepted-governance-callout"
                data-testid="workbench-accepted-governance-callout"
              >
                <div className="bc-accepted-governance-copy">
                  <div className="bc-accepted-governance-title">
                    ✅ 当前成果已验收归档
                  </div>
                  <div className="bc-accepted-governance-desc">
                    已验收版本处于只读锁定保护状态，如需继续迭代请开启新一轮修订草稿。
                  </div>
                </div>
                {onReopenTask ? (
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="workbench-reopen-task-btn"
                    disabled={reopeningTask}
                    onClick={() => {
                      if (reopeningTask) return;
                      setReopeningTask(true);
                      void Promise.resolve(onReopenTask(task.task_id))
                        .then(() => {
                          setReviseOpen(true);
                        })
                        .finally(() => setReopeningTask(false));
                    }}
                  >
                    <span>
                      {reopeningTask ? "开启中…" : "🔓 基于此版开启新修订"}
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {canRevise && reviseOpen ? (
              <div className="bc-revise-box">
                <textarea
                  className="bc-field-textarea"
                  data-testid="drawer-revise-feedback-input"
                  rows={3}
                  placeholder="说说整体要怎么改；逐句修改可直接在纸面上划选批注…"
                  value={reviseFeedback}
                  onChange={(e) => setReviseFeedback(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    onClick={() => {
                      setReviseOpen(false);
                      setReviseFeedback("");
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="drawer-submit-revise-btn"
                    disabled={submittingRevise || reviseFeedback.trim().length === 0}
                    onClick={() => {
                      const trimmed = reviseFeedback.trim();
                      if (!trimmed || submittingRevise) return;
                      setSubmittingRevise(true);
                      void onReviseTask(task.task_id, trimmed)
                        .then(() => {
                          setReviseOpen(false);
                          setReviseFeedback("");
                        })
                        .finally(() => setSubmittingRevise(false));
                    }}
                  >
                    {submittingRevise ? "提交中…" : "提交修订"}
                  </button>
                </div>
              </div>
            ) : null}

            <details className="bc-workbench-details">
              <summary>任务详情、权限说明与保存为长期习惯</summary>
              <div className="bc-workbench-details-body">
                {task.summary || task.goal ? (
                  <p className="bc-workbench-goal">
                    {stripMarkdownToPlainText(task.summary || task.goal)}
                  </p>
                ) : null}

                {task.source_project_dir ? (
                  <div className="bc-workbench-detail-line" title={task.source_project_dir}>
                    绑定目录：{task.source_project_dir}
                  </div>
                ) : null}

                {task.authority_owner_handle ? (
                  <div className="bc-policy-note" data-testid="shared-bot-policy-banner">
                    🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人
                    {` @${task.authority_owner_handle} `}
                    拍板
                  </div>
                ) : null}

                {canSaveHabit ? (
                  <div className="bc-workbench-habits">
                    {onOpenPromoteTaskModal ? (
                      <button
                        type="button"
                        className="bc-tray-item"
                        data-testid="promote-task-to-bot-btn"
                        onClick={() => onOpenPromoteTaskModal(task)}
                      >
                        <BookmarkPlus size={13} />
                        <span className="bc-tray-item-title">存为长期助手</span>
                        <span className="bc-tray-item-desc">以后同类的事直接交给它</span>
                      </button>
                    ) : null}
                    {onOpenScheduleFromTaskModal ? (
                      <button
                        type="button"
                        className="bc-tray-item"
                        data-testid="schedule-from-task-btn"
                        onClick={() => onOpenScheduleFromTaskModal(task)}
                      >
                        <Clock size={13} />
                        <span className="bc-tray-item-title">设为定时任务</span>
                        <span className="bc-tray-item-desc">按周期自动重做这件事</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="bc-workbench-secondary-actions">
                  {canHandoffReview ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="handoff-review-btn"
                      disabled={handoffing}
                      onClick={() => {
                        if (handoffing) return;
                        setHandoffing(true);
                        void Promise.resolve(onHandoffTask(task.task_id)).finally(() =>
                          setHandoffing(false),
                        );
                      }}
                    >
                      <SearchCheck size={13} />
                      <span>{handoffing ? "派发复核中…" : "请另一助手复核"}</span>
                    </button>
                  ) : null}

                  {task.apply_status === "applied" ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="drawer-rollback-task-btn"
                      onClick={() => onRollbackTask(task.task_id)}
                    >
                      <RotateCcw size={13} />
                      <span>回滚本地变更</span>
                    </button>
                  ) : null}

                  {(task.status === "delivered" || task.status === "accepted") &&
                  !task.published_post_id ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="drawer-publish-feed-btn"
                      disabled={task.status !== "accepted"}
                      title={
                        task.status !== "accepted"
                          ? "请先点击「确认采用」验收后再发布"
                          : "将已验收成果发布到动态广场"
                      }
                      onClick={() => {
                        if (task.status !== "accepted") return;
                        onPublishTaskToFeed(task.task_id);
                      }}
                    >
                      <Megaphone size={13} />
                      <span>
                        {task.status === "accepted"
                          ? "发布到动态广场"
                          : "请先点击「确认采用」验收后再发布"}
                      </span>
                    </button>
                  ) : null}
                </div>

                {(task.reviews?.length ?? 0) > 0 ? (
                  <div>
                    <div className="bc-workbench-section-label">协同复核回执</div>
                    <TaskReviewsPanel
                      task={task}
                      onReviseFromReview={onReviseTask}
                      onStopTask={onStopTask}
                    />
                  </div>
                ) : null}

                {task.logs.length > 0 ? (
                  <div>
                    <div className="bc-workbench-section-label">执行记录</div>
                    <ol className="bc-workbench-log">
                      {task.logs.map((entry, idx) => (
                        <li key={idx} className={`bc-workbench-log-item ${entry.level}`}>
                          <span className="bc-workbench-log-msg">{entry.message}</span>
                          <span className="bc-workbench-log-time">
                            {formatShortTime(entry.timestamp)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            </details>
          </>
        )}
      </div>
    </aside>
  );
}
