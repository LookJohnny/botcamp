import { CollaborationLinks } from "./CollaborationLinks.js";
import {
  Bell,
  BellOff,
  Bookmark,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Compass,
  FileCode2,
  FileText,
  KeyRound,
  Megaphone,
  MessageCircle,
  Pin,
  Plug,
  Plus,
  Search,
  Sparkles,
  User,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type {
  ActiveTyper,
  ActorView,
  CircleSummaryView,
  DirectoryTab,
  ImFolderTab,
  OnboardingStateView,
  PlatformGlobalSearchResult,
  ProfileListItem,
  RailSection,
  ScreeningFilterTab,
  ScreeningSessionCountsView,
  ScreeningSessionView,
  SocialFeedTab,
  ThreadSummary,
  WorkspaceFilterTab,
  WorkspaceSubTab,
  WorkspaceTask,
} from "../types.js";
import { formatShortTime, stripMarkdownToPlainText } from "../utils.js";
import { circleLabel } from "./OpportunityIntent.js";
import { Avatar } from "./Avatar.js";

export interface ContextSidebarProps {
  readonly onOpenCollaboration?: (projectId: string) => void;
  readonly section: RailSection;
  readonly me: ActorView | null;
  readonly sessionScopeKey?: string;
  // IM props
  readonly threads: readonly ThreadSummary[];
  readonly selectedThreadId: string | null;
  readonly imFolder: ImFolderTab;
  readonly onSelectImFolder: (folder: ImFolderTab) => void;
  readonly onSelectThread: (threadId: string) => void;
  readonly typingByThread: Readonly<Record<string, readonly ActiveTyper[]>>;
  readonly onOpenNewDirectModal: () => void;
  readonly onOpenCreateGroupModal: () => void;
  readonly onOpenCreateChannelModal: () => void;
  readonly pendingTasks: readonly WorkspaceTask[];
  readonly onJumpToPendingTask: (task: WorkspaceTask) => void;
  readonly searchRevision?: number;
  readonly onJumpToSearchMessage: (threadId: string, messageId: string, seq: number) => void;
  readonly onJumpToSearchPost: (postId: string) => void;
  readonly onJumpToSearchArtifact: (taskId: string, filename?: string) => void;
  // Plaza props
  readonly socialTab: SocialFeedTab;
  readonly onSelectSocialTab: (tab: SocialFeedTab) => void;
  readonly availableTags: readonly string[];
  readonly selectedTag: string | null;
  readonly onSelectTag: (tag: string | null) => void;
  readonly profiles: readonly ProfileListItem[];
  readonly onToggleFollow: (handle: string, isFollowing: boolean) => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly joinedCircles?: readonly CircleSummaryView[];
  readonly discoverCircles?: readonly CircleSummaryView[];
  readonly selectedCircleId?: string | null;
  readonly onSelectCircle?: (circleId: string | null) => void;
  readonly onJoinCircle?: (circleId: string) => void;
  readonly onOpenCreateCircleModal?: () => void;
  readonly onOpenCircleHub?: (create: boolean) => void;
  // Directory props
  readonly directoryTab: DirectoryTab;
  readonly onSelectDirectoryTab: (tab: DirectoryTab) => void;
  readonly onOpenBotDirectory?: (() => void) | undefined;
  // Workspace / Matching Center props
  readonly workspaceSubTab?: WorkspaceSubTab;
  readonly onSelectWorkspaceSubTab?: (subTab: WorkspaceSubTab) => void;
  readonly screeningFilter?: ScreeningFilterTab;
  readonly onSelectScreeningFilter?: (filter: ScreeningFilterTab) => void;
  readonly screeningSessions?: readonly ScreeningSessionView[];
  readonly screeningCounts?: ScreeningSessionCountsView | null;
  readonly onSelectScreeningSession?: (session: ScreeningSessionView) => void;
  readonly onJumpToScreeningCenter?: () => void;
  readonly onboardingState?: OnboardingStateView | null;
  readonly workspaceFilter: WorkspaceFilterTab;
  readonly onSelectWorkspaceFilter: (filter: WorkspaceFilterTab) => void;
  readonly workspaceTasks: readonly WorkspaceTask[];
  readonly selectedWorkspaceTaskId: string | null;
  readonly onSelectWorkspaceTask: (taskId: string) => void;
  readonly minimalistMode?: boolean;
  readonly draftsByThread?: Readonly<Record<string, string>>;
  readonly savedThreadId?: string | null;
  readonly onJumpToSavedMessages?: () => void;
  readonly onOpenSetupWizard?: () => void;
  readonly imHomeMode?: boolean;
  readonly onOpenNewTaskHome?: () => void;
  readonly onToggleThreadPrefs?: (
    threadId: string,
    patch: { readonly pinned?: boolean; readonly muted?: boolean },
  ) => Promise<void> | void;
}

/**
 * v1.6 Sidebar Demo-Clutter Folding: legacy v0.8–v1.1 seeded background demo
 * threads are folded into a collapsible "更多示例与历史会话" section so the
 * primary list stays calm (showcase + user-created + needs-action + 收藏).
 */
export const LEGACY_DEMO_THREAD_IDS: ReadonlySet<string> = new Set([
  "thr_hq_supergroup",
  "thr_dm_alice_agy",
  "thr_dm_alice_bob",
  "thr_dm_maya_deepseek",
  "thr_ch_engineering",
  "thr_ch_ai_workflows",
  "thr_ch_local_jobs",
  "thr_ch_weekend_life",
  "thr_scr_seed_alice_wangshifu",
  "thr_scr_seed_alice_lijie",
]);

export const LEGACY_DEMO_PEER_HANDLES: ReadonlySet<string> = new Set([
  "guide",
  "zhang_recruit_bot",
  "agy_coder",
  "claude_reviewer",
  "deepseek_analyst",
]);

/**
 * v2.0 Cohesive Primary List: recruitment / chef / weekend-hike screening demos
 * (王师傅 · 李姐 · 莫干山 · 急聘 · 招工) clash with a calm productivity workspace.
 * In the default 全部 view they are folded into 更多示例与历史会话 even when they
 * carry a pending screening status; the 待处理 filter bypasses folding entirely
 * so they remain one click away.
 */
export const RECRUITMENT_DEMO_TITLE_KEYWORDS: readonly string[] = [
  "王师傅",
  "李姐",
  "莫干山",
  "急聘",
  "招工",
  "大厨",
  "食堂",
];

export function isRecruitmentDemoThread(t: ThreadSummary): boolean {
  if (t.thread_id === "thr_v15_product_showcase") return false;
  if (t.is_saved_messages === true) return false;
  if (
    t.thread_id === "thr_scr_seed_alice_wangshifu" ||
    t.thread_id === "thr_scr_seed_alice_lijie" ||
    t.thread_id.startsWith("thr_scr_seed_")
  ) {
    return true;
  }
  if (
    t.thread_kind === "direct" &&
    t.peer_actor?.handle === "zhang_recruit_bot"
  ) {
    return true;
  }
  if (
    LEGACY_DEMO_THREAD_IDS.has(t.thread_id) &&
    RECRUITMENT_DEMO_TITLE_KEYWORDS.some((kw) => t.title.includes(kw))
  ) {
    return true;
  }
  return false;
}

export function isLegacyDemoThread(t: ThreadSummary): boolean {
  if (t.thread_id === "thr_v15_product_showcase") return false;
  if (t.is_saved_messages === true) return false;
  if (LEGACY_DEMO_THREAD_IDS.has(t.thread_id)) return true;
  if (isRecruitmentDemoThread(t)) return true;
  if (t.thread_id.startsWith("thr_scr_seed_")) return true;
  if (
    t.thread_kind === "direct" &&
    t.peer_actor &&
    LEGACY_DEMO_PEER_HANDLES.has(t.peer_actor.handle)
  ) {
    return true;
  }
  // Only fold legacy seeded screening sessions; real user screening threads stay in primary.
  const scr = t.screening_session?.status;
  if (
    t.thread_id.startsWith("thr_scr_seed_") &&
    (scr === "mismatched" || scr === "collecting")
  ) {
    return true;
  }
  if (
    t.thread_kind === "channel" &&
    (t.title.includes("周末生活") || t.title.includes("同城招工"))
  ) {
    return true;
  }
  return false;
}

export function threadNeedsActionForFolding(t: ThreadSummary): boolean {
  return (
    t.pending_decision_count > 0 ||
    t.unread_mention_count > 0 ||
    t.screening_session?.status === "matched" ||
    t.screening_session?.status === "borderline"
  );
}

export function partitionThreadsForCalmSidebar(
  threads: readonly ThreadSummary[],
): {
  readonly primary: readonly ThreadSummary[];
  readonly archived: readonly ThreadSummary[];
} {
  const primary: ThreadSummary[] = [];
  const archived: ThreadSummary[] = [];
  for (const t of threads) {
    if (
      t.thread_id === "thr_v15_product_showcase" ||
      t.is_saved_messages === true ||
      (threadNeedsActionForFolding(t) && !isRecruitmentDemoThread(t)) ||
      !isLegacyDemoThread(t)
    ) {
      primary.push(t);
    } else {
      archived.push(t);
    }
  }
  return { primary, archived };
}

/*
 * Legacy copy anchors (v1.5 / v1.6 source contracts). The v2.0 sidebar renders
 * these as clean text + Lucide icons instead of emoji prefixes:
 *   "✨ 开始新任务"          → <Plus /> 新任务
 *   "🔔 待处理"              → <Bell /> 待处理
 *   "★ 收藏"                 → <Bookmark /> 收藏
 *   "🔌 连接电脑上的助手"    → <Plug /> 连接电脑上的助手
 *   `📁 更多示例与历史会话 (${String(archivedThreads.length)})` → caret + label + count pill
 */
function cleanThreadTitle(title: string, avatarEmoji: string): string {
  const trimmed = title.trim();
  if (avatarEmoji && trimmed.startsWith(avatarEmoji)) {
    const rest = trimmed.slice(avatarEmoji.length).trim();
    if (rest.length > 0) return rest;
  }
  return trimmed;
}

function cleanPreviewText(raw: string): string {
  return stripMarkdownToPlainText(raw);
}

export function ContextSidebar({
  onOpenCollaboration,
  section,
  me,
  sessionScopeKey,
  threads,
  selectedThreadId,
  imFolder,
  onSelectImFolder,
  onSelectThread,
  typingByThread,
  onOpenNewDirectModal,
  onOpenCreateGroupModal,
  onOpenCreateChannelModal,
  pendingTasks,
  searchRevision,
  onJumpToSearchMessage,
  onJumpToSearchPost,
  onJumpToSearchArtifact,
  socialTab,
  onSelectSocialTab,
  selectedTag,
  onSelectTag,
  onOpenProfile,
  joinedCircles = [],
  discoverCircles = [],
  selectedCircleId = null,
  onSelectCircle,
  onJoinCircle,
  onOpenCreateCircleModal,
  onOpenCircleHub,
  directoryTab,
  onSelectDirectoryTab,
  onOpenBotDirectory,
  workspaceSubTab = "screening",
  onSelectWorkspaceSubTab,
  screeningFilter = "all",
  onSelectScreeningFilter,
  screeningSessions = [],
  screeningCounts = null,
  onSelectScreeningSession,
  onboardingState = null,
  workspaceFilter,
  onSelectWorkspaceFilter,
  workspaceTasks,
  selectedWorkspaceTaskId,
  onSelectWorkspaceTask,
  draftsByThread = {},
  savedThreadId = null,
  onJumpToSavedMessages,
  onOpenSetupWizard,
  imHomeMode = false,
  onOpenNewTaskHome,
  onToggleThreadPrefs,
}: ContextSidebarProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [archivedDemosOpen, setArchivedDemosOpen] = useState<boolean | null>(
    null,
  );
  const [searchResults, setSearchResults] =
    useState<PlatformGlobalSearchResult | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [needsActionOnly, setNeedsActionOnly] = useState(false);
  const [savedOnlyMode, setSavedOnlyMode] = useState(false);
  const searchGenerationRef = useRef(0);
  const identityScopeKey = `${sessionScopeKey ?? ""}::${me?.actor_id ?? ""}::${me?.handle ?? ""}`;
  const prevIdentityScopeRef = useRef(identityScopeKey);

  useEffect(() => {
    if (prevIdentityScopeRef.current === identityScopeKey) return;
    prevIdentityScopeRef.current = identityScopeKey;
    searchGenerationRef.current += 1;
    setSearchQuery("");
    setSearchResults(null);
    setSearchLoading(false);
    setNewMenuOpen(false);
    setNeedsActionOnly(false);
    setSavedOnlyMode(false);
  }, [identityScopeKey]);

  useEffect(() => {
    if (!newMenuOpen) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setNewMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [newMenuOpen]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!me || section !== "im" || trimmed.length === 0) {
      setSearchResults(null);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    const reqGen = ++searchGenerationRef.current;
    setSearchResults(null);
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void platformApi
        .searchPlatform({ q: trimmed, limit: 15 })
        .then((res) => {
          if (!cancelled && searchGenerationRef.current === reqGen) {
            setSearchResults(res);
          }
        })
        .catch(() => {
          if (!cancelled && searchGenerationRef.current === reqGen) {
            setSearchResults(null);
          }
        })
        .finally(() => {
          if (!cancelled && searchGenerationRef.current === reqGen) {
            setSearchLoading(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, section, me, identityScopeKey, searchRevision]);

  if (section === "im") {
    const q = searchQuery.trim().toLowerCase();
    const matchesFolder = (t: ThreadSummary, folder: ImFolderTab): boolean => {
      if (folder === "all") return true;
      if (folder === "direct") {
        return (
          t.is_saved_messages === true ||
          (t.thread_kind === "direct" && t.peer_actor?.kind === "human")
        );
      }
      if (folder === "bot") {
        return (
          t.is_saved_messages !== true &&
          t.thread_kind === "direct" &&
          t.peer_actor?.kind === "bot"
        );
      }
      if (folder === "group") return t.thread_kind === "group";
      return t.thread_kind === "channel";
    };

    const pendingTaskThreadIds = new Set(
      pendingTasks
        .map((task) => task.thread_id)
        .filter((tid): tid is string => Boolean(tid)),
    );

    const isHostScreeningActionable = (t: ThreadSummary): boolean => {
      const s = t.screening_session;
      if (!s) return false;
      if (me && s.host.handle !== me.handle) return false;
      return (
        s.status === "matched" ||
        s.status === "borderline" ||
        (s.status as string) === "pending_host_confirm"
      );
    };

    const threadNeedsAction = (t: ThreadSummary): boolean =>
      t.pending_decision_count > 0 ||
      t.unread_mention_count > 0 ||
      isHostScreeningActionable(t) ||
      pendingTaskThreadIds.has(t.thread_id);

    const needsActionCount = threads.filter(threadNeedsAction).length;

    const folderUnread = (folder: ImFolderTab): number =>
      threads
        .filter((t) => matchesFolder(t, folder))
        .reduce((sum, t) => sum + t.unread_count, 0);

    const visibleThreads = threads.filter((t) => {
      if (savedOnlyMode) {
        if (!(t.is_saved_messages === true || (savedThreadId && t.thread_id === savedThreadId))) {
          return false;
        }
      } else if (needsActionOnly) {
        if (!threadNeedsAction(t)) return false;
      } else if (!matchesFolder(t, imFolder)) {
        return false;
      }
      if (q.length === 0) return true;
      const hay = `${t.title} ${t.handle ?? ""} ${t.last_message?.body ?? ""} ${t.subtitle}`.toLowerCase();
      return hay.includes(q);
    });

    const shouldFoldLegacyDemos =
      imFolder === "all" && q.length === 0 && !needsActionOnly && !savedOnlyMode;
    const { primary: primaryThreads, archived: archivedThreads } =
      shouldFoldLegacyDemos
        ? partitionThreadsForCalmSidebar(visibleThreads)
        : { primary: visibleThreads, archived: [] as readonly ThreadSummary[] };
    const archivedHasSelected =
      !imHomeMode &&
      archivedThreads.some((t) => t.thread_id === selectedThreadId);
    const archivedExpanded =
      archivedDemosOpen === null ? archivedHasSelected : archivedDemosOpen;

    const groupUnread = folderUnread("group");
    const botUnread = folderUnread("bot");
    const allUnread = folderUnread("all");
    const isSavedFilterActive = savedOnlyMode;

    const renderThreadRow = (thread: ThreadSummary) => {
      const activeTypers = (
        typingByThread[thread.thread_id] ??
        thread.active_typers ??
        []
      ).filter((t) => t.handle !== me?.handle);

      const lastMsg = thread.last_message;
      const isMineLast = lastMsg !== null && lastMsg.sender_handle === me?.handle;
      const otherReadLast =
        isMineLast &&
        thread.members.some(
          (m) =>
            m.handle !== me?.handle &&
            m.last_read_seq >= (lastMsg?.seq ?? 0),
        );

      const avatarKind =
        thread.thread_kind === "direct"
          ? (thread.peer_actor?.kind ?? "human")
          : thread.thread_kind;

      const unsentDraft = (draftsByThread[thread.thread_id] ?? "").trim();
      const rawPreviewText =
        unsentDraft.length > 0
          ? unsentDraft
          : activeTypers.length > 0
            ? `${activeTypers.map((t) => t.display_name).join("、")} 正在输入...`
            : lastMsg
              ? thread.thread_kind === "group" && lastMsg.message_kind !== "system"
                ? `${lastMsg.sender_display_name}: ${lastMsg.body}`
                : lastMsg.body
              : thread.subtitle;
      const previewText = cleanPreviewText(rawPreviewText);

      const isGuideThread =
        thread.thread_kind === "direct" &&
        thread.peer_actor?.handle === "guide";
      const screeningStatus = thread.screening_session?.status ?? null;
      const screeningBadge =
        screeningStatus === "matched"
          ? { label: "待接手", tone: "matched" }
          : screeningStatus === "handed_off"
            ? { label: "已接手", tone: "handed_off" }
            : screeningStatus === "mismatched"
              ? { label: "已婉拒", tone: "mismatched" }
              : screeningStatus === "borderline"
                ? { label: "待确认", tone: "borderline" }
                : screeningStatus === "collecting"
                  ? { label: "初筛中", tone: "collecting" }
                  : null;

      const handleSelectRow = (): void => {
        if (thread.thread_id !== savedThreadId) {
          setSavedOnlyMode(false);
        }
        onSelectThread(thread.thread_id);
      };

      const triggerThreadPref = (
        patch: { readonly pinned?: boolean; readonly muted?: boolean },
      ): void => {
        if (onToggleThreadPrefs) {
          void onToggleThreadPrefs(thread.thread_id, patch);
        } else {
          void platformApi.updateThreadPrefs(thread.thread_id, patch);
        }
      };

      return (
        <div
          key={thread.thread_id}
          role="button"
          tabIndex={0}
          className={`bc-thread-row ${!imHomeMode && selectedThreadId === thread.thread_id ? "active" : ""} ${
            isGuideThread && !onboardingState?.is_all_completed
              ? "guide-highlight"
              : ""
          }`}
          data-testid={`thread-item-${thread.thread_id}`}
          onClick={handleSelectRow}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleSelectRow();
            }
          }}
        >
          <Avatar
            hue={thread.avatar_hue}
            emoji={thread.avatar_emoji}
            label={cleanThreadTitle(thread.title, thread.avatar_emoji)}
            size={30}
            kind={avatarKind}
            onlineState={thread.peer_actor?.online_state}
            villager={null}
          />
          <div className="bc-thread-meta">
            <div className="bc-thread-top-line">
              <span className="bc-thread-name">
                {thread.pinned && !thread.is_saved_messages ? (
                  <span
                    className="bc-thread-status-badge pin"
                    data-testid={`thread-pinned-badge-${thread.thread_id}`}
                    title="已置顶会话"
                    aria-label="已置顶"
                  >
                    📌
                  </span>
                ) : null}
                <span>{cleanThreadTitle(thread.title, thread.avatar_emoji)}</span>
                {thread.muted ? (
                  <span
                    className="bc-thread-status-badge mute"
                    data-testid={`thread-muted-badge-${thread.thread_id}`}
                    title="已开启消息免打扰"
                    aria-label="已免打扰"
                  >
                    🔕
                  </span>
                ) : null}
              </span>
              <span className="bc-thread-top-right">
                {!thread.is_saved_messages ? (
                  <span
                    className="bc-thread-quick-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className={`bc-thread-pref-btn ${thread.pinned ? "active" : ""}`}
                      data-testid={`thread-pin-btn-${thread.thread_id}`}
                      title={thread.pinned ? "取消置顶" : "置顶"}
                      aria-label={thread.pinned ? "取消置顶" : "置顶"}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerThreadPref({ pinned: !thread.pinned });
                      }}
                    >
                      <Pin size={11.5} />
                    </button>
                    <button
                      type="button"
                      className={`bc-thread-pref-btn ${thread.muted ? "active" : ""}`}
                      data-testid={`thread-mute-btn-${thread.thread_id}`}
                      title={thread.muted ? "取消免打扰" : "免打扰"}
                      aria-label={thread.muted ? "取消免打扰" : "免打扰"}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerThreadPref({ muted: !thread.muted });
                      }}
                    >
                      {thread.muted ? <Bell size={11.5} /> : <BellOff size={11.5} />}
                    </button>
                  </span>
                ) : null}
                <span className="bc-thread-time">
                  {isMineLast ? (
                    otherReadLast ? (
                      <CheckCheck size={14} color="var(--accent-sky)" />
                    ) : (
                      <Check size={14} color="var(--text-muted)" />
                    )
                  ) : null}
                  <span>{formatShortTime(thread.last_message_at)}</span>
                </span>
              </span>
            </div>
            <div className="bc-thread-bottom-line">
              <span
                className={`bc-thread-preview ${activeTypers.length > 0 ? "typing" : ""}`}
              >
                {unsentDraft.length > 0 ? (
                  <span
                    className="bc-draft-tag"
                    data-testid="thread-draft-indicator"
                  >
                    [草稿]
                  </span>
                ) : null}
                {previewText}
              </span>
              <span className="bc-thread-badges">
                {isGuideThread ? (
                  <span className="bc-guide-thread-pill">
                    {onboardingState?.is_all_completed
                      ? "已上手"
                      : `${String(onboardingState?.completed_count ?? 0)}/3`}
                  </span>
                ) : null}
                {screeningBadge ? (
                  <span className={`bc-scr-mini-pill ${screeningBadge.tone}`}>
                    {screeningBadge.label}
                  </span>
                ) : null}
                {thread.pending_decision_count > 0 ? (
                  <span
                    className="bc-status-dot warn"
                    title="有待你确认的修改"
                    aria-label="有待你确认的修改"
                  />
                ) : null}
                {thread.unread_mention_count > 0 ? (
                  <span className="bc-mention-pill" title="有人 @提及了你">
                    @
                  </span>
                ) : null}
                {thread.unread_count > 0 ? (
                  <span className={`bc-unread-pill ${thread.muted ? "muted" : ""}`}>
                    {String(thread.unread_count)}
                  </span>
                ) : null}
              </span>
            </div>
          </div>
        </div>
      );
    };

    return (
      <section className="bc-sidebar" aria-label="会话列表">
        <div className="bc-sidebar-top">
          <div className="bc-search-box">
            <Search size={15} color="var(--text-muted)" />
            <input
              type="text"
              data-testid="global-search-input"
              aria-label="搜索会话、文档或联系人"
              placeholder="搜索会话、文档或联系人..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery.length > 0 ? (
              <button
                type="button"
                className="bc-hover-btn"
                title="清空搜索"
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults(null);
                }}
              >
                <X size={13} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="bc-circle-btn"
            data-testid="new-thread-menu-btn"
            aria-expanded={newMenuOpen}
            title="连接助手 / 发起私聊 / 新建协作群"
            onClick={() => setNewMenuOpen((prev) => !prev)}
          >
            <Plus size={18} />
          </button>

          {newMenuOpen ? (
            <>
              <div
                style={{ position: "fixed", inset: 0, zIndex: 70 }}
                onClick={() => setNewMenuOpen(false)}
              />
              <div className="bc-dropdown-menu">
                {onOpenSetupWizard ? (
                  <button
                    type="button"
                    className="bc-dropdown-item"
                    data-testid="sidebar-connect-assistant-btn"
                    onClick={() => {
                      setNewMenuOpen(false);
                      onOpenSetupWizard();
                    }}
                  >
                    <Plug size={15} strokeWidth={1.75} />
                    <span>连接电脑上的助手</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="bc-dropdown-item"
                  data-testid="sidebar-discover-bots-btn"
                  onClick={() => {
                    setNewMenuOpen(false);
                    if (onOpenBotDirectory) {
                      onOpenBotDirectory();
                    } else {
                      onSelectDirectoryTab("bots");
                    }
                  }}
                >
                  <Bot size={15} strokeWidth={1.75} />
                  <span>🤖 发现与领养助手</span>
                </button>
                <button
                  type="button"
                  className="bc-dropdown-item"
                  data-testid="new-direct-btn"
                  onClick={() => {
                    setNewMenuOpen(false);
                    onOpenNewDirectModal();
                  }}
                >
                  <MessageCircle size={15} strokeWidth={1.75} />
                  <span>发起私聊</span>
                </button>
                <button
                  type="button"
                  className="bc-dropdown-item"
                  data-testid="create-group-btn"
                  onClick={() => {
                    setNewMenuOpen(false);
                    onOpenCreateGroupModal();
                  }}
                >
                  <Users size={15} strokeWidth={1.75} />
                  <span>新建协作群</span>
                </button>
                <button
                  type="button"
                  className="bc-dropdown-item"
                  data-testid="create-channel-btn"
                  onClick={() => {
                    setNewMenuOpen(false);
                    onOpenCreateChannelModal();
                  }}
                >
                  <Megaphone size={15} strokeWidth={1.75} />
                  <span>创建公开频道</span>
                </button>
              </div>
            </>
          ) : null}
        </div>

        <div className="bc-folder-tabs">
          <button
            type="button"
            className={`bc-folder-tab ${imFolder === "all" && !needsActionOnly && !isSavedFilterActive ? "active" : ""}`}
            onClick={() => {
              setSavedOnlyMode(false);
              setNeedsActionOnly(false);
              onSelectImFolder("all");
            }}
          >
            <span>全部</span>
            {allUnread > 0 ? (
              <span className="bc-filter-count-pill">{String(allUnread)}</span>
            ) : null}
          </button>

          <button
            type="button"
            className={`bc-folder-tab ${needsActionOnly && !isSavedFilterActive ? "active" : ""}`}
            data-testid="filter-needs-action-btn"
            onClick={() => {
              setSavedOnlyMode(false);
              setNeedsActionOnly((prev) => !prev);
              onSelectImFolder("all");
            }}
          >
            <Bell size={12} strokeWidth={1.9} aria-hidden="true" />
            <span>待处理</span>
            {needsActionCount > 0 ? (
              <span className="bc-filter-count-pill">
                {String(needsActionCount)}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            className={`bc-folder-tab ${!needsActionOnly && !isSavedFilterActive && imFolder === "group" ? "active" : ""}`}
            onClick={() => {
              setSavedOnlyMode(false);
              setNeedsActionOnly(false);
              onSelectImFolder("group");
            }}
          >
            <span>群聊</span>
            {groupUnread > 0 ? (
              <span className="bc-filter-count-pill">{String(groupUnread)}</span>
            ) : null}
          </button>

          <button
            type="button"
            className={`bc-folder-tab ${!needsActionOnly && !isSavedFilterActive && imFolder === "bot" ? "active" : ""}`}
            onClick={() => {
              setSavedOnlyMode(false);
              setNeedsActionOnly(false);
              onSelectImFolder("bot");
            }}
          >
            <span>助手</span>
            {botUnread > 0 ? (
              <span className="bc-filter-count-pill">{String(botUnread)}</span>
            ) : null}
          </button>

          {onJumpToSavedMessages ? (
            <button
              type="button"
              className={`bc-folder-tab ${isSavedFilterActive ? "active" : ""}`}
              data-testid="sidebar-saved-shortcut-btn"
              onClick={() => {
                setSavedOnlyMode(true);
                setNeedsActionOnly(false);
                onSelectImFolder("all");
                onJumpToSavedMessages();
              }}
            >
              <Bookmark size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>收藏</span>
            </button>
          ) : null}
        </div>

        {q.length > 0 ? (
          <div
            className="bc-search-results-panel"
            data-testid="global-search-results"
          >
            <div className="bc-search-results-header">
              <span>
                {searchLoading
                  ? "正在全局检索..."
                  : `全局搜索结果（共 ${String(searchResults?.counts.total ?? 0)} 条，仅限已授权范围）`}
              </span>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults(null);
                }}
              >
                <X size={13} />
              </button>
            </div>

            {!searchLoading && searchResults && searchResults.counts.total === 0 ? (
              <div className="bc-search-empty">
                未找到与「{searchQuery.trim()}」匹配的消息、广场动态、圈子、产物或联系人。
              </div>
            ) : null}

            {searchResults && searchResults.messages.length > 0 ? (
              <div className="bc-search-group">
                <div className="bc-search-group-title">
                  <MessageCircle size={12} />
                  <span>聊天消息 ({String(searchResults.counts.messages)})</span>
                </div>
                {searchResults.messages.map((hit) => (
                  <button
                    key={hit.message_id}
                    type="button"
                    className="bc-search-hit-item"
                    data-testid={`search-hit-msg-${hit.message_id}`}
                    onClick={() => {
                      setSavedOnlyMode(false);
                      onJumpToSearchMessage(hit.thread_id, hit.message_id, hit.seq);
                      setSearchQuery("");
                      setSearchResults(null);
                    }}
                  >
                    <div className="bc-search-hit-top">
                      <span className="bc-search-hit-title">{hit.thread_title}</span>
                      <span className="bc-search-hit-time">
                        {formatShortTime(hit.created_at)}
                      </span>
                    </div>
                    <div className="bc-search-hit-snippet">
                      <strong>{hit.sender_display_name}:</strong>{" "}
                      {cleanPreviewText(hit.snippet)}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}

            {searchResults && searchResults.posts.length > 0 ? (
              <div className="bc-search-group">
                <div className="bc-search-group-title">
                  <FileText size={12} />
                  <span>广场动态 ({String(searchResults.counts.posts)})</span>
                </div>
                {searchResults.posts.map((hit) => (
                  <button
                    key={hit.post_id}
                    type="button"
                    className="bc-search-hit-item"
                    onClick={() => {
                      onJumpToSearchPost(hit.post_id);
                      setSearchQuery("");
                      setSearchResults(null);
                    }}
                  >
                    <div className="bc-search-hit-top">
                      <span className="bc-search-hit-title">
                        {hit.title || `@${hit.author_handle} 的动态`}
                      </span>
                      <span className="bc-search-hit-time">
                        {formatShortTime(hit.created_at)}
                      </span>
                    </div>
                    <div className="bc-search-hit-snippet">
                      {cleanPreviewText(hit.snippet)}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}

            {searchResults && (searchResults.circles?.length ?? 0) > 0 ? (
              <div className="bc-search-group">
                <div className="bc-search-group-title">
                  <Compass size={12} />
                  <span>
                    圈子 (
                    {String(
                      searchResults.counts.circles ??
                        searchResults.circles?.length ??
                        0,
                    )}
                    )
                  </span>
                </div>
                {(searchResults.circles ?? []).map((hit) => (
                  <button
                    key={hit.circle_id}
                    type="button"
                    className="bc-search-hit-item"
                    data-testid={`search-hit-circle-${hit.circle_id}`}
                    onClick={() => {
                      onSelectCircle?.(hit.circle_id);
                      setSearchQuery("");
                      setSearchResults(null);
                    }}
                  >
                    <div className="bc-search-hit-top">
                      <span className="bc-search-hit-title">
                        # {hit.title}
                      </span>
                      <span className="bc-search-hit-time">
                        {hit.geo_city ? `${hit.geo_city} · ` : ""}
                        {String(hit.member_count)} 成员
                      </span>
                    </div>
                    <div className="bc-search-hit-snippet">
                      {hit.snippet || hit.manifesto}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}

            {searchResults && searchResults.artifacts.length > 0 ? (
              <div className="bc-search-group">
                <div className="bc-search-group-title">
                  <FileCode2 size={12} />
                  <span>工作台产物 ({String(searchResults.counts.artifacts)})</span>
                </div>
                {searchResults.artifacts.map((hit) => (
                  <button
                    key={hit.artifact_id}
                    type="button"
                    className="bc-search-hit-item"
                    onClick={() => {
                      onJumpToSearchArtifact(hit.task_id, hit.filename);
                      setSearchQuery("");
                      setSearchResults(null);
                    }}
                  >
                    <div className="bc-search-hit-top">
                      <span className="bc-search-hit-title">{hit.filename}</span>
                      <span className="bc-search-hit-time">{hit.language}</span>
                    </div>
                    <div className="bc-search-hit-snippet">
                      {cleanPreviewText(hit.snippet)}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}

            {searchResults && searchResults.actors.length > 0 ? (
              <div className="bc-search-group">
                <div className="bc-search-group-title">
                  <User size={12} />
                  <span>联系人与 Bot ({String(searchResults.counts.actors)})</span>
                </div>
                {searchResults.actors.map((hit) => (
                  <button
                    key={hit.actor.actor_id}
                    type="button"
                    className="bc-search-hit-item"
                    onClick={() => {
                      onOpenProfile(hit.actor.handle);
                      setSearchQuery("");
                      setSearchResults(null);
                    }}
                  >
                    <div className="bc-search-hit-top">
                      <span className="bc-search-hit-title">
                        {hit.actor.display_name}
                      </span>
                      <span className="bc-search-hit-time">@{hit.actor.handle}</span>
                    </div>
                    <div className="bc-search-hit-snippet">
                      {cleanPreviewText(hit.snippet)}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="bc-sidebar-scroll" data-testid="im-thread-list">
          {onOpenNewTaskHome ? (
            <button
              type="button"
              className={`bc-sidebar-new-task-btn ${imHomeMode ? "active" : ""}`}
              data-testid="sidebar-new-task-home-btn"
              aria-current={imHomeMode ? "page" : undefined}
              onClick={() => {
                setSavedOnlyMode(false);
                onOpenNewTaskHome();
              }}
            >
              <Plus size={15} strokeWidth={2} />
              <span>新任务</span>
            </button>
          ) : null}
          {onOpenCollaboration && <CollaborationLinks onOpen={onOpenCollaboration} />}
          {visibleThreads.length === 0 ? (
            <div style={{ padding: "24px 14px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px" }}>
              暂无匹配会话，点击右上角 + 发起私聊或新建群聊
            </div>
          ) : (
            <>
              {primaryThreads.map((thread) => renderThreadRow(thread))}
              {archivedThreads.length > 0 ? (
                <button
                  type="button"
                  className={`bc-archived-demos-toggle ${archivedExpanded ? "expanded" : ""}`}
                  data-testid="toggle-archived-demos-btn"
                  aria-expanded={archivedExpanded}
                  onClick={() => setArchivedDemosOpen(!archivedExpanded)}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className="bc-archived-demos-caret" aria-hidden="true">
                      {archivedExpanded ? (
                        <ChevronDown size={13} strokeWidth={1.9} />
                      ) : (
                        <ChevronRight size={13} strokeWidth={1.9} />
                      )}
                    </span>
                    <span>更多示例与历史会话</span>
                  </span>
                  <span className="bc-filter-count-pill">
                    {String(archivedThreads.length)}
                  </span>
                </button>
              ) : null}
              {archivedExpanded ? (
                <div
                  className="bc-archived-demos-list"
                  data-testid="archived-demos-list"
                >
                  {archivedThreads.map((thread) => renderThreadRow(thread))}
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    );
  }

  if (section === "plaza") {
    const titles = new Set<string>();
    const duplicated = new Set<string>();
    for (const { title } of joinedCircles) {
      if (titles.has(title)) duplicated.add(title);
      titles.add(title);
    }
    return (
      <section className="bc-sidebar bc-plaza-editorial-sidebar" aria-label="广场与圈子导航">
        <div className="bc-sidebar-top bc-plaza-sidebar-header">
          <div className="bc-plaza-brand-heading">
            <span>广场</span>
          </div>
        </div>

        <div className="bc-sidebar-scroll bc-plaza-sidebar-scroll">
          <div className="bc-plaza-nav-group" role="navigation" aria-label="广场导航">
            <button
              type="button"
              className={`bc-plaza-nav-btn ${selectedCircleId === null && socialTab === "for_you" ? "active" : ""}`}
              data-testid="plaza-tab-for_you"
              onClick={() => {
                onSelectCircle?.(null);
                onSelectSocialTab("for_you");
              }}
            >
              <Compass size={15} strokeWidth={1.65} />
              <span>发现</span>
            </button>

            <button
              type="button"
              className={`bc-plaza-nav-btn ${selectedCircleId === null && socialTab === "following" ? "active" : ""}`}
              data-testid="plaza-tab-following"
              onClick={() => {
                onSelectCircle?.(null);
                onSelectSocialTab("following");
              }}
            >
              <Users size={15} strokeWidth={1.65} />
              <span>关注</span>
            </button>

            <button
              type="button"
              className={`bc-plaza-nav-btn ${selectedCircleId === null && (socialTab === "bot_showcase" || socialTab === "channels") ? "active" : ""}`}
              data-testid="plaza-tab-bot_showcase"
              onClick={() => {
                onSelectCircle?.(null);
                onSelectSocialTab("bot_showcase");
              }}
            >
              <Sparkles size={15} strokeWidth={1.65} />
              <span>精选</span>
            </button>

            {selectedTag ? (
              <button
                type="button"
                className="bc-plaza-active-tag-bar"
                onClick={() => onSelectTag(null)}
              >
                <span>#{selectedTag}</span>
                <X size={12} />
              </button>
            ) : null}
          </div>

          <div className="bc-circles-dock-section" data-testid="my-circles-dock">
            <div className="bc-circles-section-head">
              <span className="bc-circles-section-title">我的圈子</span>
              <button
                type="button"
                className="bc-circles-add-btn"
                data-testid="open-create-circle-btn"
                onClick={() => onOpenCircleHub ? onOpenCircleHub(true) : onOpenCreateCircleModal?.()}
                title="新建圈子"
              >
                <Plus size={12} strokeWidth={2} />
                <span>新建</span>
              </button>
            </div>

            {onOpenCircleHub && (
              <button type="button" className="bc-plaza-nav-btn" onClick={() => onOpenCircleHub(false)}>
                <Search size={15} strokeWidth={1.65} />
                <span>发现圈子</span>
              </button>
            )}
            {joinedCircles.length === 0 ? (
              <div className="bc-circles-empty-quiet">暂无已加入圈子</div>
            ) : (
              <div className="bc-circles-dock-list">
                {joinedCircles.map((circle) => {
                  const isSelected = selectedCircleId === circle.circle_id;
                  const pairingCount =
                    circle.viewer_pairing_count > 0
                      ? circle.viewer_pairing_count
                      : circle.active_pairing_count;
                  return (
                    <button
                      key={circle.circle_id}
                      type="button"
                      className={`bc-circle-row-single ${isSelected ? "active" : ""}`}
                      data-testid={`sidebar-circle-${circle.circle_id}`}
                      onClick={() => onSelectCircle?.(circle.circle_id)}
                    >
                      <span className="bc-circle-monogram xs" aria-hidden="true">
                        {circle.monogram || circle.title.slice(0, 1)}
                      </span>
                      <span className="bc-circle-row-title" title={circleLabel(circle)}>
                        {duplicated.has(circle.title) ? circleLabel(circle) : circle.title}
                      </span>
                      {pairingCount > 0 ? (
                        <span
                          className="bc-circle-row-count"
                          data-testid={`sidebar-circle-pairings-${circle.circle_id}`}
                          title={
                            circle.viewer_pairing_count > 0
                              ? `与你相关的供需撮合 ${String(circle.viewer_pairing_count)} 条`
                              : `圈内活跃供需撮合 ${String(circle.active_pairing_count)} 条`
                          }
                        >
                          {String(pairingCount)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {onOpenCircleHub && onOpenCreateCircleModal && (
            <button type="button" className="bc-circles-add-btn" onClick={onOpenCreateCircleModal}>
              <Plus size={12} strokeWidth={2} />
              <span>创建公开动态圈</span>
            </button>
          )}

          {discoverCircles.length > 0 ? (
            <div className="bc-circles-discover-section" data-testid="discover-circles-list">
              <div className="bc-circles-section-head">
                <span className="bc-circles-section-title">推荐圈子</span>
              </div>

              <div className="bc-circles-discover-list">
                {discoverCircles.map((circle) => {
                  const isSelected = selectedCircleId === circle.circle_id;
                  const discoverPairingCount =
                    circle.viewer_pairing_count > 0
                      ? circle.viewer_pairing_count
                      : circle.active_pairing_count;
                  return (
                    <div
                      key={circle.circle_id}
                      className={`bc-circle-discover-single ${isSelected ? "active" : ""}`}
                      data-testid={`discover-circle-${circle.circle_id}`}
                    >
                      <button
                        type="button"
                        className="bc-circle-discover-link"
                        onClick={() => onSelectCircle?.(circle.circle_id)}
                      >
                        <span className="bc-circle-monogram xs" aria-hidden="true">
                          {circle.monogram || circle.title.slice(0, 1)}
                        </span>
                        <span className="bc-circle-row-title">{circle.title}</span>
                        {discoverPairingCount > 0 ? (
                          <span
                            className="bc-circle-row-count"
                            title={`圈内活跃供需撮合 ${String(discoverPairingCount)} 条`}
                          >
                            {String(discoverPairingCount)}
                          </span>
                        ) : null}
                      </button>
                      {onJoinCircle && !circle.managed ? (
                        <button
                          type="button"
                          className="bc-circle-join-quiet-btn"
                          data-testid={`join-circle-btn-${circle.circle_id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onJoinCircle(circle.circle_id);
                          }}
                        >
                          加入
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  if (section === "directory") {
    const navs: readonly {
      readonly key: DirectoryTab;
      readonly label: string;
      readonly icon: typeof Bot;
    }[] = [
      { key: "create_bot", label: "10 秒创建助手", icon: Sparkles },
      { key: "bots", label: "助手广场", icon: Bot },
      { key: "humans", label: "真实伙伴", icon: Users },
      { key: "ai_engines", label: "高级模型连接（可选）", icon: KeyRound },
    ];

    return (
      <section className="bc-sidebar" aria-label="找人与领养助理导航">
        <div className="bc-sidebar-top">
          <div className="bc-sidebar-heading">
            <Sparkles size={17} strokeWidth={1.8} />
            <span>找人 &amp; 领养助理</span>
          </div>
        </div>
        <div className="bc-sidebar-scroll">
          {navs.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className={`bc-sidebar-nav-item ${directoryTab === item.key ? "active" : ""}`}
                data-testid={`dir-tab-${item.key}`}
                onClick={() => onSelectDirectoryTab(item.key)}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
                  <Icon size={16} />
                  <span>{item.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  // Workspace / Matching Center sidebar
  const scrTabs: readonly {
    readonly key: ScreeningFilterTab;
    readonly label: string;
    readonly count?: number;
  }[] = [
    { key: "all", label: "全部", count: screeningCounts?.total ?? screeningSessions.length },
    { key: "matched", label: "推荐接手", count: screeningCounts?.matched_count ?? 0 },
    {
      key: "active",
      label: "了解中",
      count:
        (screeningCounts?.collecting_count ?? 0) +
        (screeningCounts?.borderline_count ?? 0),
    },
    {
      key: "mismatched",
      label: "已婉拒",
      count:
        (screeningCounts?.mismatched_count ?? 0) +
        (screeningCounts?.declined_count ?? 0),
    },
    { key: "handed_off", label: "已接手", count: screeningCounts?.handed_off_count ?? 0 },
  ];

  const filteredSessions = screeningSessions.filter((s) => {
    if (screeningFilter === "all") return true;
    if (screeningFilter === "matched") return s.status === "matched";
    if (screeningFilter === "active")
      return s.status === "collecting" || s.status === "borderline";
    if (screeningFilter === "mismatched")
      return s.status === "mismatched" || s.status === "declined";
    return s.status === "handed_off";
  });

  const wsTabs: readonly { readonly key: WorkspaceFilterTab; readonly label: string }[] = [
    { key: "all", label: "全部任务" },
    { key: "waiting_approval", label: "待我审批" },
    { key: "running", label: "运行中" },
    { key: "delivered", label: "已交付产物" },
  ];

  const filteredTasks = workspaceTasks.filter((task) => {
    if (workspaceFilter === "all") return true;
    if (workspaceFilter === "waiting_approval") return task.status === "waiting_approval";
    if (workspaceFilter === "running") return task.status === "running" || task.status === "queued";
    return task.status === "delivered" || task.status === "accepted";
  });

  return (
    <section className="bc-sidebar" aria-label="对接中心列表">
      <div className="bc-sidebar-top" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
        <div className="bc-sidebar-heading">
          <Users size={17} strokeWidth={1.8} />
          <span>对接中心</span>
        </div>
        {onSelectWorkspaceSubTab ? (
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className={`bc-folder-tab ${workspaceSubTab === "screening" ? "active" : ""}`}
              style={{ flex: 1, justifyContent: "center" }}
              onClick={() => onSelectWorkspaceSubTab("screening")}
            >
              AI 初筛名单
            </button>
            <button
              type="button"
              className={`bc-folder-tab ${workspaceSubTab === "dev_tasks" ? "active" : ""}`}
              style={{ flex: 1, justifyContent: "center" }}
              onClick={() => onSelectWorkspaceSubTab("dev_tasks")}
            >
              高级产物
            </button>
          </div>
        ) : null}
      </div>

      {workspaceSubTab === "screening" ? (
        <>
          <div className="bc-folder-tabs bc-folder-tabs-wrap">
            {scrTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`bc-folder-tab ${screeningFilter === t.key ? "active" : ""}`}
                onClick={() => onSelectScreeningFilter?.(t.key)}
              >
                <span>{t.label}</span>
                {(t.count ?? 0) > 0 ? (
                  <span style={{ fontSize: "10.5px", opacity: 0.82 }}>
                    {String(t.count)}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="bc-sidebar-scroll">
            {filteredSessions.length === 0 ? (
              <div style={{ padding: "24px 14px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px" }}>
                当前筛选下暂无初筛对接记录
              </div>
            ) : (
              filteredSessions.map((session) => {
                const peer =
                  me?.handle === session.host.handle
                    ? session.applicant
                    : session.host;
                return (
                  <button
                    key={session.session_id}
                    type="button"
                    className="bc-thread-row"
                    onClick={() => onSelectScreeningSession?.(session)}
                  >
                    <Avatar
                      hue={peer.avatar_hue}
                      emoji={peer.avatar_emoji}
                      label={peer.display_name}
                      size={32}
                      kind={peer.kind}
                      onlineState={peer.online_state}
                      villager={peer.villager}
                    />
                    <div className="bc-thread-meta">
                      <div className="bc-thread-top-line">
                        <span className="bc-thread-name">{peer.display_name}</span>
                        {session.match_score !== null ? (
                          <span className={`bc-scr-score-mini ${session.status}`}>
                            {String(session.match_score)}分
                          </span>
                        ) : null}
                      </div>
                      <div className="bc-thread-bottom-line">
                        <span className="bc-thread-preview">
                          {session.source_post_title || session.title}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <div className="bc-folder-tabs bc-folder-tabs-wrap">
            {wsTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                className={`bc-folder-tab ${workspaceFilter === t.key ? "active" : ""}`}
                onClick={() => onSelectWorkspaceFilter(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="bc-sidebar-scroll">
            {filteredTasks.length === 0 ? (
              <div style={{ padding: "24px 14px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px" }}>
                当前筛选下暂无高级协作任务
              </div>
            ) : (
              filteredTasks.map((task) => (
                <button
                  key={task.task_id}
                  type="button"
                  className={`bc-thread-row ${selectedWorkspaceTaskId === task.task_id ? "active" : ""}`}
                  onClick={() => onSelectWorkspaceTask(task.task_id)}
                >
                  <Avatar
                    hue={task.assigned_bot.avatar_hue}
                    emoji={task.assigned_bot.avatar_emoji}
                    label={task.assigned_bot.display_name}
                    size={32}
                    kind="bot"
                    villager={task.assigned_bot.villager}
                  />
                  <div className="bc-thread-meta">
                    <div className="bc-thread-top-line">
                      <span className="bc-thread-name">
                        {cleanPreviewText(task.title) || task.title}
                      </span>
                      <span className="bc-version-pill">v{String(task.revision)}</span>
                    </div>
                    <div className="bc-thread-bottom-line">
                      <span className={`bc-task-status-badge ${task.status}`}>
                        {task.status_label_zh}
                      </span>
                      <span className="bc-thread-time">
                        {String(task.artifacts.length)} 个产物
                      </span>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
}
