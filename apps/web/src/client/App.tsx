import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearStoredSession,
  getStoredApiBaseUrl,
  getStoredSessionToken,
  platformApi,
  resolveApiUrl,
  setStoredSession,
} from "./api.js";
import { readFileAsBase64 } from "./utils.js";
import {
  OFFICE_INBOX_KEY,
  STUDIO_ROOM_SHORT,
  createInboxCard,
  isInboxCard,
  isReviewTask,
  loadJsonList,
  saveJsonList,
  type StudioPipelineExecutionRequest,
  type StudioPipelineExecutionResult,
} from "./office/office-model.js";
import { StudioTasksContext } from "./components/CampMiniPiP.js";
import { CampSharePosterModal } from "./components/CampSharePosterModal.js";
import { CloudSyncModal } from "./components/CloudSyncModal.js";
import { ContextSidebar } from "./components/ContextSidebar.js";
import { DeterministicSetupModal } from "./components/DeterministicSetupModal.js";
import { DirectoryStage } from "./components/DirectoryStage.js";
import {
  FIRST_RUN_DONE_STORAGE_KEY,
  FirstRunOnboardingModal,
  type FirstRunStep,
  type FirstRunSubmitParams,
} from "./components/FirstRunOnboardingModal.js";
import { GlobalRail } from "./components/GlobalRail.js";
import {
  GoldenPathModals,
  type GoldenPathModalState,
} from "./components/GoldenPathModals.js";
import { ImStage, type OnboardingCoachState } from "./components/ImStage.js";
import { InspectorDrawer } from "./components/InspectorDrawer.js";
import { Modals, type ActiveModalState } from "./components/Modals.js";
import {
  NewTaskHomeStage,
  type HomeStartTaskParams,
} from "./components/NewTaskHomeStage.js";
import { CreateCircleModal, PlazaStage } from "./components/PlazaStage.js";
import { formatSpecialistArchetypeLabel } from "./components/VillagerSprite.js";
import { VillagerCustomizerModal } from "./components/VillagerCustomizerModal.js";
import { WorkspaceStage } from "./components/WorkspaceStage.js";
import type {
  ActiveTyper,
  ActorGatekeeperPatchInput,
  ActorView,
  AiProvidersResponse,
  BotMemoryRuleKind,
  BotScenarioTemplateView,
  CampHarvestCollectAllResult,
  CampOverviewView,
  CircleDetailView,
  CircleMineralTone,
  CircleSummaryView,
  CloudSyncStatusView,
  CollabExecutionMode,
  ContentModality,
  CreateCircleRequest,
  DirectoryTab,
  DistributionFeedbackKind,
  DistributionMilestoneNotice,
  DrawerState,
  FeedPaginationAction,
  ImFolderTab,
  LocalRuntimeInspection,
  MessageAttachment,
  MessageView,
  OnboardingActionKind,
  OnboardingStateView,
  PlatformRealtimeEvent,
  PlatformRunnerStatus,
  PlatformThreadBotMode,
  PlatformThreadCollabMode,
  PlatformUploadView,
  ProfileListItem,
  PublicReusableTemplateSummary,
  RailSection,
  ReactionSummary,
  ReviseTaskInput,
  RunnerControlAction,
  ScreeningFilterTab,
  ScreeningSessionCountsView,
  ScreeningSessionView,
  SocialCommentView,
  SocialFeedTab,
  SocialPostCategory,
  SocialPostView,
  SocialProfileDetail,
  SwitchableAccount,
  ThemeMode,
  ThreadSummary,
  UpdateCirclePatchInput,
  WorkspaceFilterTab,
  WorkspaceSubTab,
  WorkspaceTask,
} from "./types.js";
import {
  NAV_POSITION_STORAGE_KEY,
  THEME_STORAGE_KEY,
  detectPrefersReducedMotion,
  loadMinimalistMode,
  loadNavPosition,
  loadThreadDrafts,
  resolveSectionAfterMinimalistToggle,
  saveMinimalistMode,
  saveNavPosition,
  saveStoredTheme,
  updateThreadDraftMap,
  type LocalOutboundMessage,
} from "./ux-state.js";

const OfficeStage = lazy(() =>
  import("./components/OfficeStage.js").then((m) => ({
    default: m.OfficeStage,
  })),
);

/**
 * v1.6 Automatic Existing-Tab Upgrade (+ v2.0 one-time shell refresh).
 *
 * Tabs opened on an older shell may still carry a stale night theme and a
 * nav position pointing at a legacy demo thread. On the first render under the
 * v1.6 shell we reset those per-tab session flags exactly once so a plain
 * refresh lands on crisp Daylight + the task-first Home + the 3-step guide.
 * The v2.0 crafted shell re-arms the same reset once more (`bc_ui_shell_v20`)
 * so already-open v1.6 tabs immediately pick up the new Welcome Studio.
 */
export const UI_SHELL_V20_STORAGE_KEY = "bc_ui_shell_v20";

export function ensureUiShellV16Session(): void {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    if (window.sessionStorage.getItem("bc_ui_shell_version") !== "v1.6") {
      window.sessionStorage.setItem(THEME_STORAGE_KEY, "daylight");
      window.sessionStorage.removeItem(NAV_POSITION_STORAGE_KEY);
      window.sessionStorage.removeItem("bc_v16_first_run_done");
      window.sessionStorage.setItem("bc_ui_shell_version", "v1.6");
    }
    if (window.sessionStorage.getItem(UI_SHELL_V20_STORAGE_KEY) !== "1") {
      window.sessionStorage.setItem(THEME_STORAGE_KEY, "daylight");
      window.sessionStorage.removeItem(NAV_POSITION_STORAGE_KEY);
      window.sessionStorage.removeItem("bc_v16_first_run_done");
      window.sessionStorage.setItem("bc_ui_shell_version", "v1.6");
      window.sessionStorage.setItem(UI_SHELL_V20_STORAGE_KEY, "1");
    }
  } catch {
    // Ignore restricted storage contexts
  }
}

function markFirstRunDone(): void {
  try {
    window.sessionStorage.setItem(FIRST_RUN_DONE_STORAGE_KEY, "1");
  } catch {
    // Ignore restricted storage contexts
  }
}

const SHOWCASE_THREAD_ID = "thr_v15_product_showcase";
const NEW_TASK_HELPER_HANDLES: readonly string[] = ["doc_helper", "data_helper"];
const INACTIVE_COACH_STATE: OnboardingCoachState = {
  active: false,
  openedDeliverable: false,
  revisedOrAdopted: false,
  savedHabit: false,
};

function deriveNewTaskTitle(body: string, fallback: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  const base = (firstLine ?? fallback).replace(/^[：:，,。.\s]+/, "");
  const short = base.length > 18 ? `${base.slice(0, 18)}…` : base;
  return short || fallback;
}

export function App() {
  ensureUiShellV16Session();
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const stored = window.sessionStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "night" || stored === "daylight") {
        return stored;
      }
    } catch {
      // Ignore restricted storage contexts
    }
    return "daylight";
  });
  const [minimalistMode, setMinimalistMode] = useState<boolean>(() =>
    loadMinimalistMode(),
  );
  const [reducedMotionHint, setReducedMotionHint] = useState<boolean>(() =>
    detectPrefersReducedMotion(),
  );
  const [setupWizardOpen, setSetupWizardOpen] = useState(false);

  const initialNavRef = useRef(loadNavPosition());
  const [firstRunOpen, setFirstRunOpen] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem("bc_v16_first_run_done") !== "1";
    } catch {
      return false;
    }
  });
  const [manualFirstRunOpen, setManualFirstRunOpen] = useState(false);
  const [firstRunStep, setFirstRunStep] = useState<FirstRunStep>(1);
  const [imHomeMode, setImHomeMode] = useState<boolean>(
    () => !initialNavRef.current.selectedThreadId,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [coachBarState, setCoachBarState] =
    useState<OnboardingCoachState>(INACTIVE_COACH_STATE);
  const [section, setSection] = useState<RailSection>(() =>
    resolveSectionAfterMinimalistToggle(
      initialNavRef.current.section,
      loadMinimalistMode(),
    ),
  );
  const [imFolder, setImFolder] = useState<ImFolderTab>(
    () => initialNavRef.current.imFolder,
  );
  const [socialTab, setSocialTab] = useState<SocialFeedTab>(
    () => initialNavRef.current.socialTab,
  );
  const [plazaSavedOnly, setPlazaSavedOnly] = useState<boolean>(
    () => initialNavRef.current.plazaSavedOnly,
  );
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [plazaCategory, setPlazaCategory] = useState<SocialPostCategory | null>(
    null,
  );
  const [plazaModality, setPlazaModality] = useState<
    ContentModality | "actionable" | null
  >(null);
  const [feedRefreshing, setFeedRefreshing] = useState(false);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedNotifications, setFeedNotifications] = useState<
    readonly DistributionMilestoneNotice[]
  >([]);
  const [dismissedPostIds, setDismissedPostIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [joinedCircles, setJoinedCircles] = useState<
    readonly CircleSummaryView[]
  >([]);
  const [discoverCircles, setDiscoverCircles] = useState<
    readonly CircleSummaryView[]
  >([]);
  const [selectedCircleId, setSelectedCircleId] = useState<string | null>(null);
  const [circleDetail, setCircleDetail] = useState<CircleDetailView | null>(
    null,
  );
  const [circleLoading, setCircleLoading] = useState(false);
  const [circleModalityFilter, setCircleModalityFilter] = useState<
    "all" | ContentModality
  >("all");
  const [circleSort, setCircleSort] = useState<"editorial" | "latest">(
    "editorial",
  );
  const [createCircleModalOpen, setCreateCircleModalOpen] = useState(false);
  const [directoryTab, setDirectoryTab] = useState<DirectoryTab>("create_bot");
  const [workspaceSubTab, setWorkspaceSubTab] =
    useState<WorkspaceSubTab>("screening");
  const [screeningFilter, setScreeningFilter] =
    useState<ScreeningFilterTab>("all");
  const [workspaceFilter, setWorkspaceFilter] =
    useState<WorkspaceFilterTab>("all");
  const [autoOpenScreeningSignal, setAutoOpenScreeningSignal] = useState<{
    readonly nonce: number;
    readonly botHandle?: string | null;
  } | null>(null);

  const [me, setMe] = useState<ActorView | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(() =>
    getStoredSessionToken(),
  );
  const [switchableHumans, setSwitchableHumans] = useState<
    readonly SwitchableAccount[]
  >([]);
  const [profiles, setProfiles] = useState<readonly ProfileListItem[]>([]);
  const [threads, setThreads] = useState<readonly ThreadSummary[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    () => initialNavRef.current.selectedThreadId,
  );
  const [mobileImView, setMobileImView] = useState<"threads" | "chat">("chat");
  const [previousThreadId, setPreviousThreadId] = useState<string | null>(
    () => initialNavRef.current.previousThreadId,
  );
  const [messagesByThread, setMessagesByThread] = useState<
    Record<string, readonly MessageView[]>
  >({});
  const [localOutboundByThread, setLocalOutboundByThread] = useState<
    Record<string, readonly LocalOutboundMessage[]>
  >({});
  const [stopRequestedTaskIds, setStopRequestedTaskIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [draftsByThread, setDraftsByThread] = useState<Record<string, string>>(
    () => loadThreadDrafts(),
  );
  const [typingByThread, setTypingByThread] = useState<
    Record<string, readonly ActiveTyper[]>
  >({});
  const [previewVariantByTask, setPreviewVariantByTask] = useState<
    Record<string, string>
  >({});

  const [feedPosts, setFeedPosts] = useState<readonly SocialPostView[]>([]);
  const [availableTags, setAvailableTags] = useState<readonly string[]>([]);
  const [commentsByPost, setCommentsByPost] = useState<
    Record<string, readonly SocialCommentView[]>
  >({});

  const [workspaceTasks, setWorkspaceTasks] = useState<readonly WorkspaceTask[]>(
    [],
  );
  const [selectedWorkspaceTaskId, setSelectedWorkspaceTaskId] = useState<
    string | null
  >(null);
  const [screeningSessions, setScreeningSessions] = useState<
    readonly ScreeningSessionView[]
  >([]);
  const [screeningCounts, setScreeningCounts] =
    useState<ScreeningSessionCountsView | null>(null);
  const [onboardingState, setOnboardingState] =
    useState<OnboardingStateView | null>(null);
  const [botTemplates, setBotTemplates] = useState<
    readonly BotScenarioTemplateView[]
  >([]);

  const [aiProviders, setAiProviders] = useState<AiProvidersResponse | null>(
    null,
  );
  const [runnerStatus, setRunnerStatus] = useState<PlatformRunnerStatus | null>(
    null,
  );
  const [campOverview, setCampOverview] = useState<CampOverviewView | null>(
    null,
  );
  const [campLoading, setCampLoading] = useState(false);
  const [campPipOpen, setCampPipOpen] = useState(false);
  const [visitingHostHandle, setVisitingHostHandle] = useState<string | null>(
    null,
  );
  const [customizerBotHandle, setCustomizerBotHandle] = useState<string | null>(
    null,
  );
  const [drawer, setDrawer] = useState<DrawerState>({ kind: "closed" });
  const [profileDetail, setProfileDetail] =
    useState<SocialProfileDetail | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [modal, setModal] = useState<ActiveModalState>({ kind: "none" });
  const [studioSharePosterOpen, setStudioSharePosterOpen] = useState(false);
  const [studioSharePosterPost, setStudioSharePosterPost] =
    useState<SocialPostView | null>(null);
  const [cloudSyncOpen, setCloudSyncOpen] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] =
    useState<CloudSyncStatusView | null>(null);
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() =>
    getStoredApiBaseUrl(),
  );
  const [serverSwitchNonce, setServerSwitchNonce] = useState(0);
  const [goldenModal, setGoldenModal] = useState<GoldenPathModalState>({
    kind: "none",
  });
  const [toast, setToast] = useState<string | null>(null);
  const [toastClickable, setToastClickable] = useState(false);
  const toastClickRef = useRef<(() => void) | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  const [bootError, setBootError] = useState<string | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<
    string | null
  >(null);
  const [focusedPlazaPostId, setFocusedPlazaPostId] = useState<string | null>(
    null,
  );
  const [openCirclePairingsSignal, setOpenCirclePairingsSignal] = useState(0);
  const [blockedHandles, setBlockedHandles] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const deepLinkHandledRef = useRef(false);
  const lastSeenServerEpochRef = useRef<string | null>(null);
  const lastAppliedSseSeqRef = useRef<number>(0);
  const handlingPopStateRef = useRef(false);
  const pushedMobileChatHistoryRef = useRef(false);
  const pushedDrawerHistoryRef = useRef(false);
  const mobileImViewRef = useRef<"threads" | "chat">(mobileImView);
  mobileImViewRef.current = mobileImView;

  const selectedThreadRef = useRef<string | null>(null);
  const sectionRef = useRef<RailSection>(section);
  const meRef = useRef<ActorView | null>(me);
  const drawerRef = useRef<DrawerState>(drawer);
  const selectedCircleIdRef = useRef<string | null>(selectedCircleId);
  const circleModalityRef = useRef<"all" | ContentModality>(circleModalityFilter);
  const circleSortRef = useRef<"editorial" | "latest">(circleSort);
  const seenCommentIdsRef = useRef<Map<string, Set<string>>>(new Map());
  selectedThreadRef.current = selectedThreadId;
  sectionRef.current = section;
  meRef.current = me;
  drawerRef.current = drawer;
  selectedCircleIdRef.current = selectedCircleId;
  circleModalityRef.current = circleModalityFilter;
  circleSortRef.current = circleSort;

  const mapPostAcrossViews = useCallback(
    (postId: string, updater: (post: SocialPostView) => SocialPostView) => {
      setFeedPosts((prev) =>
        prev.map((p) => (p.post_id === postId ? updater(p) : p)),
      );
      setCircleDetail((prev) => {
        if (!prev) return prev;
        const mapList = (list: readonly SocialPostView[]) =>
          list.map((p) => (p.post_id === postId ? updater(p) : p));
        return {
          ...prev,
          pinned_posts: mapList(prev.pinned_posts),
          stream_posts: mapList(prev.stream_posts),
          essence_posts: mapList(prev.essence_posts),
        };
      });
    },
    [],
  );

  const markCommentIdsSeen = useCallback(
    (postId: string, ids: readonly string[]) => {
      let bucket = seenCommentIdsRef.current.get(postId);
      if (!bucket) {
        bucket = new Set<string>();
        seenCommentIdsRef.current.set(postId, bucket);
      }
      for (const id of ids) {
        bucket.add(id);
      }
    },
    [],
  );

  const recordIncomingComment = useCallback(
    (
      postId: string,
      comment: SocialCommentView,
      insertIfUnloaded: boolean,
    ) => {
      let bucket = seenCommentIdsRef.current.get(postId);
      if (!bucket) {
        bucket = new Set<string>();
        seenCommentIdsRef.current.set(postId, bucket);
      }
      const isNewComment = !bucket.has(comment.comment_id);
      bucket.add(comment.comment_id);

      setCommentsByPost((prev) => {
        const current = prev[postId];
        if (!current) {
          return insertIfUnloaded ? { ...prev, [postId]: [comment] } : prev;
        }
        if (current.some((c) => c.comment_id === comment.comment_id)) {
          return prev;
        }
        return { ...prev, [postId]: [...current, comment] };
      });

      if (isNewComment) {
        mapPostAcrossViews(postId, (p) => {
          const hasRecent = p.recent_comments.some(
            (c) => c.comment_id === comment.comment_id,
          );
          const nextRecent = hasRecent
            ? p.recent_comments
            : [...p.recent_comments, comment].slice(-3);
          return {
            ...p,
            comment_count: p.comment_count + 1,
            recent_comments: nextRecent,
          };
        });
      }
    },
    [mapPostAcrossViews],
  );

  const showToast = useCallback(
    (
      message: string,
      options?: {
        readonly onClick?: () => void;
        readonly durationMs?: number;
      },
    ) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastClickRef.current = options?.onClick ?? null;
      setToastClickable(Boolean(options?.onClick));
      setToast(message);
      const duration = options?.durationMs ?? (options?.onClick ? 6500 : 3000);
      toastTimerRef.current = window.setTimeout(() => {
        setToast((curr) => {
          if (curr === message) {
            toastClickRef.current = null;
            setToastClickable(false);
            return null;
          }
          return curr;
        });
      }, duration);
    },
    [],
  );

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    saveStoredTheme(theme);
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.setAttribute(
        "content",
        theme === "night" ? "#121215" : "#FAF9F6",
      );
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = (): void => setIsOffline(false);
    const handleOffline = (): void => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.history?.pushState !== "function"
    ) {
      return;
    }
    if (drawer.kind !== "closed") {
      if (!handlingPopStateRef.current && !pushedDrawerHistoryRef.current) {
        const baseState =
          typeof window.history.state === "object" && window.history.state !== null
            ? (window.history.state as Record<string, unknown>)
            : {};
        window.history.pushState(
          { ...baseState, bcOverlay: "drawer", drawerKind: drawer.kind },
          "",
        );
        pushedDrawerHistoryRef.current = true;
      }
    } else {
      pushedDrawerHistoryRef.current = false;
    }
  }, [drawer.kind]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.history?.pushState !== "function"
    ) {
      return;
    }
    const isMobileViewport =
      window.innerWidth <= 768 ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 768px)").matches);
    if (section === "im" && mobileImView === "chat") {
      if (
        isMobileViewport &&
        !handlingPopStateRef.current &&
        !pushedMobileChatHistoryRef.current
      ) {
        const baseState =
          typeof window.history.state === "object" && window.history.state !== null
            ? (window.history.state as Record<string, unknown>)
            : {};
        window.history.pushState({ ...baseState, bcOverlay: "mobile-chat" }, "");
        pushedMobileChatHistoryRef.current = true;
      }
    } else if (mobileImView === "threads") {
      pushedMobileChatHistoryRef.current = false;
    }
  }, [section, mobileImView, selectedThreadId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (): void => {
      handlingPopStateRef.current = true;
      try {
        if (drawerRef.current.kind !== "closed") {
          pushedDrawerHistoryRef.current = false;
          setDrawer({ kind: "closed" });
          return;
        }
        if (
          sectionRef.current === "im" &&
          mobileImViewRef.current === "chat"
        ) {
          pushedMobileChatHistoryRef.current = false;
          setMobileImView("threads");
          return;
        }
      } finally {
        window.setTimeout(() => {
          handlingPopStateRef.current = false;
        }, 0);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    saveMinimalistMode(minimalistMode);
  }, [minimalistMode]);

  // Auto-close right InspectorDrawer when entering 3D Studio so the 3D canvas never gets squished
  useEffect(() => {
    if (section === "camp" && drawer.kind !== "closed") {
      setDrawer({ kind: "closed" });
    }
  }, [section, drawer.kind]);

  useEffect(() => {
    saveNavPosition({
      section,
      selectedThreadId: imHomeMode ? null : selectedThreadId,
      previousThreadId,
      imFolder,
      socialTab,
      plazaSavedOnly,
    });
  }, [
    section,
    selectedThreadId,
    imHomeMode,
    previousThreadId,
    imFolder,
    socialTab,
    plazaSavedOnly,
  ]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotionHint(mq.matches);
    const onChange = (ev: MediaQueryListEvent): void => {
      setReducedMotionHint(ev.matches);
    };
    mq.addEventListener?.("change", onChange);
    return () => {
      mq.removeEventListener?.("change", onChange);
    };
  }, []);

  const handleChangeDraft = useCallback((threadId: string, text: string) => {
    setDraftsByThread((prev) => updateThreadDraftMap(prev, threadId, text));
  }, []);

  const handleSelectThread = useCallback((nextThreadId: string) => {
    setSelectedThreadId((prev) => {
      if (prev && prev !== nextThreadId) {
        setPreviousThreadId(prev);
      }
      return nextThreadId;
    });
    setImHomeMode(false);
    setSection("im");
    setMobileImView("chat");
  }, []);

  /** Select a thread and leave the task-first Home view (v1.6). */
  const openThreadInChat = useCallback((threadId: string | null) => {
    setSelectedThreadId(threadId);
    if (threadId) {
      setImHomeMode(false);
    }
  }, []);

  const handleOpenNewTaskHome = useCallback(() => {
    setImHomeMode(true);
    setSection("im");
    setMobileImView("chat");
  }, []);

  const markCoachStep = useCallback(
    (key: "openedDeliverable" | "revisedOrAdopted" | "savedHabit") => {
      setCoachBarState((prev) =>
        prev.active && !prev[key] ? { ...prev, [key]: true } : prev,
      );
    },
    [],
  );

  const handleToggleMinimalistMode = useCallback(() => {
    setMinimalistMode((prev) => {
      const next = !prev;
      saveMinimalistMode(next);
      if (next) {
        setSection((curr) => resolveSectionAfterMinimalistToggle(curr, true));
        setCampPipOpen(false);
        setVisitingHostHandle(null);
        showToast(
          "已开启「简洁专注模式」：隐藏工作室小窗、守护条与角色动效，所有消息、草稿、任务与审批完整保留",
        );
      } else {
        showToast("已恢复完整视图（含工作室小窗与角色反馈），既有进度完好保留");
      }
      return next;
    });
  }, [showToast]);

  // ─── Data Loaders ───────────────────────────────────────────────────────

  const refreshThreads = useCallback(async (): Promise<readonly ThreadSummary[]> => {
    const res = await platformApi.listThreads();
    setThreads(res.items);
    return res.items;
  }, []);

  const refreshMessages = useCallback(async (threadId: string) => {
    const res = await platformApi.listMessages(threadId);
    setMessagesByThread((prev) => ({ ...prev, [threadId]: res.messages }));
    if (res.thread.unread_count > 0) {
      void platformApi.markRead(threadId).then(() => {
        setThreads((prev) =>
          prev.map((t) =>
            t.thread_id === threadId
              ? { ...t, unread_count: 0, unread_mention_count: 0 }
              : t,
          ),
        );
      });
    }
  }, []);

  const refreshFeed = useCallback(
    async (
      tabOverride?: SocialFeedTab,
      tagOverride?: string | null,
      categoryOverride?: SocialPostCategory | null,
      options?: {
        readonly modality?: ContentModality | "actionable" | null;
        readonly action?: FeedPaginationAction;
      },
    ) => {
      const effectiveTab = tabOverride ?? socialTab;
      const effectiveTag = tagOverride !== undefined ? tagOverride : selectedTag;
      const effectiveCat =
        categoryOverride !== undefined ? categoryOverride : plazaCategory;
      const effectiveModality =
        options?.modality !== undefined ? options.modality : plazaModality;
      if (options?.action) {
        setFeedRefreshing(true);
      }
      try {
        const res = await platformApi.getSocialFeed({
          tab: effectiveTab,
          ...(effectiveTag ? { tag: effectiveTag } : {}),
          ...(effectiveCat ? { category: effectiveCat } : {}),
          ...(effectiveModality ? { modality: effectiveModality } : {}),
          ...(options?.action ? { action: options.action } : {}),
        });
        for (const post of res.items) {
          markCommentIdsSeen(
            post.post_id,
            post.recent_comments.map((c) => c.comment_id),
          );
        }
        if (options?.action === "load_more") {
          setFeedPosts((prev) => {
            const existing = new Set(prev.map((p) => p.post_id));
            const nextItems = res.items.filter((p) => !existing.has(p.post_id));
            return [...prev, ...nextItems];
          });
        } else {
          setFeedPosts(res.items);
        }
        setAvailableTags(res.available_tags);
        setFeedHasMore(Boolean(res.has_more));
        if (res.notifications && res.notifications.length > 0) {
          setFeedNotifications(res.notifications);
        }
      } finally {
        if (options?.action) {
          setFeedRefreshing(false);
        }
      }
    },
    [socialTab, selectedTag, plazaCategory, plazaModality, markCommentIdsSeen],
  );

  const refreshCircles = useCallback(async () => {
    try {
      const res = await platformApi.listCircles();
      setJoinedCircles(res.joined);
      setDiscoverCircles(res.discover);
    } catch {
      // Ignore transient circles fetch failure
    }
  }, []);

  const refreshCircleDetail = useCallback(
    async (
      circleId: string,
      modalityOverride?: "all" | ContentModality,
      sortOverride?: "editorial" | "latest",
    ) => {
      setCircleLoading(true);
      try {
        const detail = await platformApi.getCircleDetail(circleId, {
          modality: modalityOverride ?? circleModalityRef.current,
          sort: sortOverride ?? circleSortRef.current,
        });
        for (const post of [
          ...detail.pinned_posts,
          ...detail.stream_posts,
          ...detail.essence_posts,
        ]) {
          markCommentIdsSeen(
            post.post_id,
            post.recent_comments.map((c) => c.comment_id),
          );
        }
        setCircleDetail(detail);
      } catch {
        // Ignore transient circle detail fetch failure
      } finally {
        setCircleLoading(false);
      }
    },
    [markCommentIdsSeen],
  );

  const refreshScreeningSessions = useCallback(async (): Promise<
    readonly ScreeningSessionView[]
  > => {
    try {
      const res = await platformApi.listScreeningSessions({ role: "all" });
      setScreeningSessions(res.items);
      setScreeningCounts(res.counts);
      return res.items;
    } catch {
      // Ignore transient screening list errors
      return [];
    }
  }, []);

  const refreshBlocks = useCallback(async () => {
    try {
      const res = await platformApi.listBlocks();
      const next = new Set<string>();
      for (const item of res.items ?? []) {
        const h = (item.blocked_handle ?? item.handle ?? "").trim().toLowerCase();
        if (h) next.add(h);
      }
      setBlockedHandles(next);
    } catch {
      // Optional on older servers
    }
  }, []);

  const refreshOnboarding = useCallback(async (): Promise<OnboardingStateView | null> => {
    try {
      const state = await platformApi.getOnboardingState();
      setOnboardingState(state);
      if (state.templates.length > 0) {
        setBotTemplates(state.templates);
      } else {
        const tplRes = await platformApi.listBotTemplates();
        setBotTemplates(tplRes.items);
      }
      return state;
    } catch {
      return null;
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    const res = await platformApi.listProfiles({ kind: "all" });
    setProfiles(res.items);
  }, []);

  const refreshAccounts = useCallback(async () => {
    try {
      const res = await platformApi.listAccounts();
      setSwitchableHumans(res.humans);
      return res;
    } catch {
      setSwitchableHumans([]);
      return { humans: [], bots: [] };
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const res = await platformApi.listWorkspaceTasks();
    setWorkspaceTasks(res.items);
    setStopRequestedTaskIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      let changed = false;
      for (const t of res.items) {
        if (
          next.has(t.task_id) &&
          (t.status === "stopped" ||
            t.status === "delivered" ||
            t.status === "accepted" ||
            t.status === "failed")
        ) {
          next.delete(t.task_id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const refreshAiProviders = useCallback(async () => {
    const res = await platformApi.getAiProviders();
    setAiProviders(res);
  }, []);

  const refreshRunnerStatus = useCallback(async () => {
    try {
      const status = await platformApi.getRunnerStatus();
      setRunnerStatus(status);
    } catch {
      // Ignore transient status fetch failure
    }
  }, []);

  const refreshCloudSyncStatus = useCallback(async () => {
    try {
      const status = await platformApi.getSyncStatus();
      setCloudSyncStatus(status);
    } catch {
      // Optional on servers without cloud-sync route enabled
    }
  }, []);

  const refreshCampOverview = useCallback(
    async (threadOverride?: string | null) => {
      try {
        const tid =
          threadOverride !== undefined
            ? threadOverride
            : selectedThreadRef.current;
        const data = await platformApi.getCampOverview(tid);
        setCampOverview(data);
      } catch {
        // Ignore transient camp overview fetch errors
      }
    },
    [],
  );

  const loadAllForActiveSession = useCallback(async () => {
    setCampLoading(true);
    try {
      const prevHandle = meRef.current?.handle ?? null;
      const meRes = await platformApi.getMe();
      const [threadList, onboarding, , , , , loadedScreening] = await Promise.all([
        refreshThreads(),
        refreshOnboarding(),
        refreshProfiles(),
        refreshFeed("for_you", null, null, { modality: null }),
        refreshCircles(),
        refreshWorkspace(),
        refreshScreeningSessions(),
        refreshAiProviders(),
        refreshRunnerStatus(),
        refreshCloudSyncStatus(),
        refreshCampOverview(null),
        refreshAccounts(),
        refreshBlocks(),
      ]);
      setMe(meRes.actor);
      if (prevHandle !== null && prevHandle !== meRes.actor.handle) {
        const hasHostPending = loadedScreening.some(
          (s) =>
            s.host.handle === meRes.actor.handle &&
            (s.status === "matched" ||
              s.status === "borderline" ||
              s.status === "collecting"),
        );
        setWorkspaceSubTab(hasHostPending ? "screening" : "screening");
        setScreeningFilter("all");
        setWorkspaceFilter("all");
      }
      if (onboarding?.is_all_completed) {
        markFirstRunDone();
        setFirstRunOpen(false);
      }
      const currentDrafts = loadThreadDrafts();
      const hasHqUnsentDraft =
        (currentDrafts["thr_hq_supergroup"] ?? "").trim().length > 0;
      const restoredThreadId =
        selectedThreadRef.current &&
        !(selectedThreadRef.current === "thr_hq_supergroup" && !hasHqUnsentDraft) &&
        threadList.some((t) => t.thread_id === selectedThreadRef.current)
          ? selectedThreadRef.current
          : null;
      const showcaseThreadId =
        threadList.find((t) => t.thread_id === "thr_v15_product_showcase")
          ?.thread_id ?? null;
      const preferredThread =
        restoredThreadId ??
        showcaseThreadId ??
        (onboarding &&
        !onboarding.is_all_completed &&
        threadList.some((t) => t.thread_id === onboarding.guide_thread_id)
          ? onboarding.guide_thread_id
          : (threadList[0]?.thread_id ?? null));
      setSelectedThreadId(preferredThread);
      setMobileImView(preferredThread ? "chat" : "threads");
      if (preferredThread) {
        await refreshMessages(preferredThread);
      }
    } finally {
      setCampLoading(false);
    }
  }, [
    refreshThreads,
    refreshOnboarding,
    refreshProfiles,
    refreshFeed,
    refreshCircles,
    refreshWorkspace,
    refreshScreeningSessions,
    refreshAiProviders,
    refreshRunnerStatus,
    refreshCloudSyncStatus,
    refreshCampOverview,
    refreshAccounts,
    refreshBlocks,
    refreshMessages,
  ]);

  const loadAllForActiveSessionRef = useRef(loadAllForActiveSession);
  loadAllForActiveSessionRef.current = loadAllForActiveSession;

  // ─── Initial Boot (per-tab sessionStorage login) ────────────────────────

  useEffect(() => {
    let cancelled = false;
    const boot = async (): Promise<void> => {
      try {
        const existingToken = getStoredSessionToken();
        if (existingToken) {
          try {
            await loadAllForActiveSession();
            if (!cancelled) {
              setSessionToken(existingToken);
            }
            return;
          } catch (bootSessionErr: unknown) {
            const status = (bootSessionErr as { readonly status?: number })?.status;
            if (status !== 401) {
              if (!cancelled) {
                setBootError(
                  bootSessionErr instanceof Error
                    ? bootSessionErr.message
                    : "网络连接暂时波动，请点击重试恢复当前会话",
                );
              }
              return;
            }
            clearStoredSession();
            setSessionToken(null);
            setSelectedThreadId(null);
            selectedThreadRef.current = null;
          }
        }

        let accountsData: {
          readonly humans: readonly SwitchableAccount[];
          readonly bots: readonly SwitchableAccount[];
        } = { humans: [], bots: [] };
        try {
          accountsData = await platformApi.listAccounts();
          if (cancelled) return;
          setSwitchableHumans(accountsData.humans);
        } catch {
          // Production mode disables unauthenticated account enumeration; prompt sign-in cleanly.
          if (cancelled) return;
          setSwitchableHumans([]);
          setModal({ kind: "register" });
          return;
        }

        // Auto sign-in to default demo human account (@alice) for instant zero-wall launch
        const defaultHuman =
          accountsData.humans.find((h) => h.handle === "alice") ??
          accountsData.humans[0];
        if (!defaultHuman) {
          setModal({ kind: "register" });
          return;
        }
        const loginRes = await platformApi.login({ handle: defaultHuman.handle });
        if (cancelled) return;
        setStoredSession(loginRes.session_token, loginRes.actor.handle);
        await loadAllForActiveSession();
        if (!cancelled) {
          setSessionToken(loginRes.session_token);
        }
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : "初始化连接失败");
        }
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [serverSwitchNonce]);

  // Deep-link URL routing (`?circle=...`, `?post=...`, `?host=...`) once initial session bootstrap finishes
  useEffect(() => {
    if (!sessionToken || !me || deepLinkHandledRef.current) return;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawCircle = params.get("circle")?.trim() ?? "";
    const rawPost = params.get("post")?.trim() ?? "";
    const rawHost = params.get("host")?.trim().replace(/^@+/, "") ?? "";
    if (!rawCircle && !rawPost && !rawHost) {
      deepLinkHandledRef.current = true;
      return;
    }
    deepLinkHandledRef.current = true;
    markFirstRunDone();
    setFirstRunOpen(false);
    setManualFirstRunOpen(false);
    setImHomeMode(false);
    setSection("plaza");

    if (rawCircle) {
      const allCircles = [...joinedCircles, ...discoverCircles];
      const matched = allCircles.find(
        (c) => c.circle_id === rawCircle || c.slug === rawCircle,
      );
      const targetCircleId = matched ? matched.circle_id : rawCircle;
      setSelectedCircleId(targetCircleId);
      setCircleModalityFilter("all");
      setCircleSort("editorial");
    }

    if (rawPost) {
      setFocusedPlazaPostId(rawPost);
    }

    if (rawHost) {
      setVisitingHostHandle(rawHost);
      if (!rawCircle && !rawPost) {
        if (rawHost.toLowerCase() === me.handle.toLowerCase()) {
          setDrawer({ kind: "closed" });
          setSection("camp");
          void refreshCampOverview();
        } else {
          setDrawer({ kind: "profile", handle: rawHost });
        }
      }
    }
  }, [
    sessionToken,
    me,
    joinedCircles,
    discoverCircles,
    refreshCampOverview,
  ]);

  // Reload social feed when tab/tag/category/modality changes
  useEffect(() => {
    if (!sessionToken) return;
    void refreshFeed(socialTab, selectedTag, plazaCategory, {
      modality: plazaModality,
    }).catch(() => {});
  }, [
    sessionToken,
    socialTab,
    selectedTag,
    plazaCategory,
    plazaModality,
    refreshFeed,
  ]);

  // Load Circle Space detail when selectedCircleId / facet / sort changes
  useEffect(() => {
    if (!sessionToken || !selectedCircleId) return;
    void refreshCircleDetail(
      selectedCircleId,
      circleModalityFilter,
      circleSort,
    ).catch(() => {});
  }, [
    sessionToken,
    selectedCircleId,
    circleModalityFilter,
    circleSort,
    refreshCircleDetail,
  ]);

  // Load messages and refresh camp highlight when selectedThreadId changes
  useEffect(() => {
    if (!sessionToken || !selectedThreadId) return;
    if (!threads.some((t) => t.thread_id === selectedThreadId)) return;
    void refreshMessages(selectedThreadId).catch(() => {});
    void refreshCampOverview(selectedThreadId).catch(() => {});
  }, [
    sessionToken,
    selectedThreadId,
    threads,
    refreshMessages,
    refreshCampOverview,
  ]);

  // Load profile drawer detail when opened
  useEffect(() => {
    if (drawer.kind !== "profile") {
      setProfileDetail(null);
      return;
    }
    let cancelled = false;
    setProfileLoading(true);
    void platformApi
      .getProfile(drawer.handle)
      .then((detail) => {
        if (!cancelled) setProfileDetail(detail);
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [drawer]);

  // ─── Real-Time EventSource (`/v1/platform/events?ticket=...&last_epoch=...`) ───

  useEffect(() => {
    if (!sessionToken) return;
    let disposed = false;
    let activeSource: EventSource | null = null;
    let reconnectTimer: number | null = null;

    const handleRealtimeEvent = (rawEvt: MessageEvent<string>): void => {
      let evt: PlatformRealtimeEvent;
      try {
        evt = JSON.parse(rawEvt.data) as PlatformRealtimeEvent;
      } catch {
        return;
      }

      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      if (evt.type === "connected" || rawEvt.type === "connected") {
        const rawTop = evt as unknown as Record<string, unknown>;
        const incomingEpoch =
          typeof payload["server_epoch"] === "string"
            ? payload["server_epoch"]
            : typeof rawTop["server_epoch"] === "string"
              ? rawTop["server_epoch"]
              : null;
        const resetRequired =
          payload["reset_required"] === true ||
          rawTop["reset_required"] === true;
        const payloadSeq =
          typeof payload["seq"] === "number"
            ? payload["seq"]
            : typeof payload["latest_seq"] === "number"
              ? payload["latest_seq"]
              : typeof evt.seq === "number"
                ? evt.seq
                : 0;
        const previousEpoch = lastSeenServerEpochRef.current;
        const epochChanged =
          previousEpoch !== null &&
          incomingEpoch !== null &&
          previousEpoch !== incomingEpoch;
        if (incomingEpoch) {
          lastSeenServerEpochRef.current = incomingEpoch;
        }
        if (epochChanged || resetRequired) {
          lastAppliedSseSeqRef.current = payloadSeq >= 0 ? payloadSeq : 0;
          void loadAllForActiveSessionRef.current().catch(() => undefined);
        } else if (previousEpoch === null && lastAppliedSseSeqRef.current === 0) {
          lastAppliedSseSeqRef.current = payloadSeq >= 0 ? payloadSeq : 0;
        }
        return;
      }

      const parsedLastEventId =
        typeof rawEvt.lastEventId === "string" && /^\d+$/.test(rawEvt.lastEventId)
          ? Number.parseInt(rawEvt.lastEventId, 10)
          : null;
      const frameSeq =
        typeof evt.seq === "number" && evt.seq >= 0
          ? evt.seq
          : typeof payload["seq"] === "number" && (payload["seq"] as number) >= 0
            ? (payload["seq"] as number)
            : parsedLastEventId;
      const advanceAppliedSeq = (): void => {
        if (
          typeof frameSeq === "number" &&
          frameSeq > lastAppliedSseSeqRef.current
        ) {
          lastAppliedSseSeqRef.current = frameSeq;
        }
      };

      const applyBusinessEvent = (): void => {
        if (evt.type === "sync.applied" || rawEvt.type === "sync.applied") {
          void refreshThreads();
          void refreshFeed();
          void refreshWorkspace();
          void refreshCircles();
          void refreshProfiles();
          void refreshCloudSyncStatus();
          void refreshCampOverview();
          if (selectedCircleIdRef.current) {
            void refreshCircleDetail(selectedCircleIdRef.current);
          }
          if (selectedThreadRef.current) {
            void refreshMessages(selectedThreadRef.current);
          }
          return;
        }

        if (
          evt.type === "social.post.deleted" ||
          rawEvt.type === "social.post.deleted" ||
          evt.type === "social.post_deleted" ||
          rawEvt.type === "social.post_deleted"
        ) {
          const deletedId = payload["post_id"] as string | undefined;
          if (deletedId) {
            setFeedPosts((prev) => prev.filter((p) => p.post_id !== deletedId));
            setMessagesByThread((prev) => {
              let changed = false;
              const next: Record<string, readonly MessageView[]> = {};
              for (const [tid, list] of Object.entries(prev)) {
                const updatedList = list.map((m) => {
                  if (
                    m.forwarded_post?.post_id === deletedId ||
                    m.forwarded_post_id === deletedId
                  ) {
                    changed = true;
                    return {
                      ...m,
                      forwarded_post: null,
                      forwarded_post_deleted: true,
                    };
                  }
                  return m;
                });
                next[tid] = updatedList;
              }
              return changed ? next : prev;
            });
          }
          void refreshFeed();
          void refreshCircles();
          if (selectedCircleIdRef.current) {
            void refreshCircleDetail(selectedCircleIdRef.current);
          }
          return;
        }

        if (evt.type === "im.message.created") {
          const threadId = payload["thread_id"] as string | undefined;
          const msg = payload["message"] as MessageView | undefined;
          if (threadId && msg) {
            setMessagesByThread((prev) => {
              const current = prev[threadId] ?? [];
              if (current.some((m) => m.message_id === msg.message_id)) {
                return prev;
              }
              return { ...prev, [threadId]: [...current, msg] };
            });
            if (
              sectionRef.current === "im" &&
              selectedThreadRef.current === threadId &&
              msg.sender.handle !== meRef.current?.handle
            ) {
              void platformApi.markRead(threadId);
            }
            void refreshThreads();
          }
          return;
        }

        if (evt.type === "im.message.updated") {
          const threadId = payload["thread_id"] as string | undefined;
          const messageId = payload["message_id"] as string | undefined;
          const updateKind = payload["update_kind"] as string | undefined;
          if (threadId && messageId) {
            setMessagesByThread((prev) => {
              const list = prev[threadId];
              if (!list) return prev;
              const fullMsg = payload["message"] as MessageView | undefined;
              const reactions = payload["reactions"] as
                | readonly ReactionSummary[]
                | undefined;
              const body = payload["body"] as string | undefined;
              const streamingState = payload["streaming_state"] as
                | MessageView["streaming_state"]
                | undefined;
              return {
                ...prev,
                [threadId]: list.map((m) => {
                  if (m.message_id !== messageId) return m;
                  if (fullMsg) return fullMsg;
                  return {
                    ...m,
                    ...(reactions !== undefined ? { reactions } : {}),
                    ...(body !== undefined ? { body } : {}),
                    ...(streamingState !== undefined
                      ? { streaming_state: streamingState }
                      : {}),
                  };
                }),
              };
            });
            if (
              updateKind === "stream_final" ||
              updateKind === "stream_error" ||
              updateKind === "task_review_updated" ||
              updateKind === "edited" ||
              updateKind === "retracted"
            ) {
              void refreshThreads();
              if (updateKind !== "edited" && updateKind !== "retracted") {
                void refreshWorkspace();
              }
            }
          }
          return;
        }

        if (evt.type === "im.thread.updated") {
          void refreshThreads();
          return;
        }

        if (evt.type === "im.typing") {
          const threadId = payload["thread_id"] as string | undefined;
          const handle = payload["handle"] as string | undefined;
          const displayName = payload["display_name"] as string | undefined;
          const isTyping = payload["is_typing"] === true;
          const expiresAt = (payload["expires_at"] as string | undefined) ?? "";
          if (threadId && handle) {
            setTypingByThread((prev) => {
              const existing = (prev[threadId] ?? []).filter(
                (t) => t.handle !== handle,
              );
              const next = isTyping
                ? [
                    ...existing,
                    {
                      thread_id: threadId,
                      handle,
                      display_name: displayName ?? handle,
                      is_typing: true,
                      expires_at: expiresAt,
                    },
                  ]
                : existing;
              return { ...prev, [threadId]: next };
            });
          }
          return;
        }

        if (evt.type === "im.read") {
          const threadId = payload["thread_id"] as string | undefined;
          const readerHandle = payload["reader_handle"] as string | undefined;
          const lastReadSeq = payload["last_read_seq"] as number | undefined;
          if (threadId && readerHandle && typeof lastReadSeq === "number") {
            setMessagesByThread((prev) => {
              const list = prev[threadId];
              if (!list) return prev;
              return {
                ...prev,
                [threadId]: list.map((m) => {
                  if (
                    m.seq <= lastReadSeq &&
                    m.sender.handle !== readerHandle &&
                    !m.read_by_handles.includes(readerHandle)
                  ) {
                    const handles = [...m.read_by_handles, readerHandle];
                    return {
                      ...m,
                      read_by_handles: handles,
                      read_by_count: handles.length,
                    };
                  }
                  return m;
                }),
              };
            });
            void refreshThreads();
          }
          return;
        }

        const isPostUpdateEvt =
          evt.type === "social.post_updated" ||
          rawEvt.type === "social.post_updated" ||
          evt.type === "social.post.updated" ||
          rawEvt.type === "social.post.updated";
        const isPostCreateEvt =
          evt.type === "social.post.created" ||
          rawEvt.type === "social.post.created";
        if (isPostUpdateEvt || isPostCreateEvt) {
          const updatedPost = payload["post"] as SocialPostView | undefined;
          if (updatedPost && isPostUpdateEvt) {
            mapPostAcrossViews(updatedPost.post_id, () => updatedPost);
            setProfileDetail((prev) =>
              prev
                ? {
                    ...prev,
                    recent_posts: prev.recent_posts.map((p) =>
                      p.post_id === updatedPost.post_id ? updatedPost : p,
                    ),
                  }
                : prev,
            );
            setMessagesByThread((prev) => {
              let changed = false;
              const next: Record<string, readonly MessageView[]> = {};
              for (const [tid, list] of Object.entries(prev)) {
                next[tid] = list.map((m) => {
                  if (m.forwarded_post?.post_id === updatedPost.post_id) {
                    changed = true;
                    return {
                      ...m,
                      forwarded_post: {
                        ...m.forwarded_post,
                        title: updatedPost.title,
                        body_preview: updatedPost.body.slice(0, 220),
                      },
                    };
                  }
                  return m;
                });
              }
              return changed ? next : prev;
            });
          }
          void refreshFeed();
          void refreshCircles();
          if (selectedCircleIdRef.current) {
            void refreshCircleDetail(selectedCircleIdRef.current);
          }
          return;
        }

        if (evt.type === "circle.updated" || evt.type === "social.circle.updated") {
          void refreshCircles();
          if (selectedCircleIdRef.current) {
            void refreshCircleDetail(selectedCircleIdRef.current);
          }
          return;
        }

        if (evt.type === "social.comment.created") {
          const postId = payload["post_id"] as string | undefined;
          const comment = payload["comment"] as SocialCommentView | undefined;
          if (postId && comment) {
            recordIncomingComment(postId, comment, false);
          }
          return;
        }

        if (evt.type === "workspace.task.updated") {
          void refreshWorkspace();
          void refreshCampOverview();
          const tid = selectedThreadRef.current;
          if (tid) {
            void refreshMessages(tid);
          }
          void refreshThreads();
          return;
        }

        if (evt.type === "runner.status.updated") {
          const runnerOnline = payload["runner_online"] === true;
          const runnerConnected =
            typeof payload["runner_connected"] === "boolean"
              ? payload["runner_connected"]
              : runnerOnline;
          const paused =
            payload["paused"] === true || payload["paused_locally"] === true;
          const inspections = (payload["runtime_inspections"] ??
            []) as readonly LocalRuntimeInspection[];
          setAiProviders((prev) =>
            prev
              ? {
                  ...prev,
                  runner_online: runnerOnline,
                  runner_paused: paused,
                  runner_connected: runnerConnected,
                  local_oar_runtimes: inspections,
                }
              : prev,
          );
          void refreshRunnerStatus();
          const currentDrawer = drawerRef.current;
          if (currentDrawer.kind === "profile") {
            void platformApi
              .getProfile(currentDrawer.handle)
              .then((detail) => setProfileDetail(detail))
              .catch(() => {
                // Ignore transient drawer refresh errors
              });
          }
          return;
        }

        if (evt.type === "screening.session.updated") {
          void refreshScreeningSessions();
          void refreshThreads();
          void refreshFeed();
          void refreshCircles();
          if (selectedCircleIdRef.current) {
            void refreshCircleDetail(selectedCircleIdRef.current);
          }
          void refreshCampOverview();
          return;
        }

        if (evt.type === "onboarding.updated") {
          void refreshOnboarding();
          void refreshProfiles();
          void refreshCampOverview();
          return;
        }

        if (evt.type === "camp.updated") {
          void refreshCampOverview();
          return;
        }

        if (evt.type === "profile.updated") {
          void refreshProfiles();
          void refreshAccounts();
          void refreshCampOverview();
        }
      };

      applyBusinessEvent();
      advanceAppliedSeq();
    };

    const eventNames = [
      "message",
      "connected",
      "sync.applied",
      "im.message.created",
      "im.message.updated",
      "im.thread.updated",
      "im.typing",
      "im.read",
      "social.post.created",
      "social.post.updated",
      "social.post_updated",
      "social.post.deleted",
      "social.post_deleted",
      "social.comment.created",
      "circle.updated",
      "social.circle.updated",
      "workspace.task.updated",
      "runner.status.updated",
      "screening.session.updated",
      "onboarding.updated",
      "camp.updated",
      "profile.updated",
    ];

    const connectStream = async (): Promise<void> => {
      const ticketRes = await platformApi.issueSseTicket();
      if (disposed) return;
      const usedShortTicket = Boolean(ticketRes?.ticket);
      const qs = new URLSearchParams();
      if (ticketRes?.ticket) {
        qs.set("ticket", ticketRes.ticket);
      } else {
        qs.set("token", sessionToken);
      }
      if (lastSeenServerEpochRef.current) {
        qs.set("last_epoch", lastSeenServerEpochRef.current);
      }
      if (
        lastSeenServerEpochRef.current !== null ||
        lastAppliedSseSeqRef.current > 0
      ) {
        qs.set("since_seq", String(lastAppliedSseSeqRef.current));
      }
      const url = resolveApiUrl(`/v1/platform/events?${qs.toString()}`);
      const source = new EventSource(url);
      activeSource = source;

      for (const name of eventNames) {
        source.addEventListener(name, handleRealtimeEvent as EventListener);
      }

      if (usedShortTicket) {
        source.onerror = () => {
          if (disposed) return;
          source.close();
          if (activeSource === source) {
            activeSource = null;
          }
          if (reconnectTimer !== null) {
            window.clearTimeout(reconnectTimer);
          }
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            void connectStream();
          }, 1800);
        };
      }
    };

    void connectStream();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      activeSource?.close();
    };
  }, [
    sessionToken,
    apiBaseUrl,
    refreshThreads,
    refreshMessages,
    refreshFeed,
    refreshCircles,
    refreshCircleDetail,
    refreshWorkspace,
    refreshScreeningSessions,
    refreshOnboarding,
    refreshProfiles,
    refreshAccounts,
    refreshCloudSyncStatus,
    refreshCampOverview,
    recordIncomingComment,
  ]);

  // ─── Action Handlers ────────────────────────────────────────────────────

  const handleDirectServerChange = async (nextBaseUrl: string): Promise<void> => {
    clearStoredSession();
    setSessionToken(null);
    setMe(null);
    setBootError(null);
    setThreads([]);
    setMessagesByThread({});
    setTypingByThread({});
    setCommentsByPost({});
    seenCommentIdsRef.current.clear();
    selectedThreadRef.current = null;
    setSelectedThreadId(null);
    setPreviousThreadId(null);
    setImHomeMode(true);
    setDrawer({ kind: "closed" });
    setStudioSharePosterOpen(false);
    setStudioSharePosterPost(null);
    setVisitingHostHandle(null);
    setSelectedCircleId(null);
    setCircleDetail(null);
    setDismissedPostIds(new Set());
    setBlockedHandles(new Set());
    lastSeenServerEpochRef.current = null;
    lastAppliedSseSeqRef.current = 0;
    setCloudSyncStatus(null);
    setApiBaseUrl(nextBaseUrl);
    setServerSwitchNonce((n) => n + 1);
    showToast(
      nextBaseUrl
        ? `已切换连接至云端服务器：${nextBaseUrl}`
        : "已恢复连接默认当前服务器",
    );
  };

  const switchAccountDirect = async (account: SwitchableAccount): Promise<void> => {
    if (account.requires_password) {
      setModal({ kind: "password_login", account });
      return;
    }
    try {
      const res = await platformApi.login({ handle: account.handle });
      setStoredSession(res.session_token, res.actor.handle);
      setThreads([]);
      setMessagesByThread({});
      setTypingByThread({});
      setCommentsByPost({});
      seenCommentIdsRef.current.clear();
      selectedThreadRef.current = null;
      setSelectedThreadId(null);
      setPreviousThreadId(null);
      setImHomeMode(true);
      setDrawer({ kind: "closed" });
      setVisitingHostHandle(null);
      setSelectedCircleId(null);
      setCircleDetail(null);
      setDismissedPostIds(new Set());
      setBlockedHandles(new Set());
      setWorkspaceSubTab("screening");
      setScreeningFilter("all");
      lastSeenServerEpochRef.current = null;
      lastAppliedSseSeqRef.current = 0;
      await loadAllForActiveSession();
      setSessionToken(res.session_token);
      showToast(`已切换为 ${res.actor.display_name} (@${res.actor.handle})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换账号失败");
    }
  };

  const handleRegisterAccount = async (params: {
    readonly handle: string;
    readonly display_name: string;
    readonly password?: string;
    readonly bio?: string;
    readonly avatar_emoji?: string;
  }): Promise<void> => {
    try {
      const res = await platformApi.register(params);
      setStoredSession(res.session_token, res.actor.handle);
      setThreads([]);
      setMessagesByThread({});
      setCommentsByPost({});
      seenCommentIdsRef.current.clear();
      selectedThreadRef.current = null;
      setSelectedThreadId(null);
      setPreviousThreadId(null);
      setImHomeMode(true);
      setDrawer({ kind: "closed" });
      setVisitingHostHandle(null);
      setSelectedCircleId(null);
      setCircleDetail(null);
      setDismissedPostIds(new Set());
      setBlockedHandles(new Set());
      setWorkspaceSubTab("screening");
      setScreeningFilter("all");
      lastSeenServerEpochRef.current = null;
      lastAppliedSseSeqRef.current = 0;
      await loadAllForActiveSession();
      setSessionToken(res.session_token);
      showToast(`欢迎加入 BotCamp，${res.actor.display_name} (@${res.actor.handle})！`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "注册失败");
      throw err;
    }
  };

  const handlePasswordLogin = async (
    handle: string,
    password: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.login({ handle, password });
      setStoredSession(res.session_token, res.actor.handle);
      setThreads([]);
      setMessagesByThread({});
      setCommentsByPost({});
      seenCommentIdsRef.current.clear();
      selectedThreadRef.current = null;
      setSelectedThreadId(null);
      setPreviousThreadId(null);
      setImHomeMode(true);
      setDrawer({ kind: "closed" });
      setVisitingHostHandle(null);
      setSelectedCircleId(null);
      setCircleDetail(null);
      setDismissedPostIds(new Set());
      setBlockedHandles(new Set());
      setWorkspaceSubTab("screening");
      setScreeningFilter("all");
      lastSeenServerEpochRef.current = null;
      lastAppliedSseSeqRef.current = 0;
      await loadAllForActiveSession();
      setSessionToken(res.session_token);
      showToast(`欢迎回来，${res.actor.display_name}！`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "密码校验失败");
      throw err;
    }
  };

  const handleStartDirectChat = async (targetHandle: string): Promise<void> => {
    try {
      const res = await platformApi.openDirectThread(targetHandle);
      await refreshThreads();
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      await refreshMessages(res.thread.thread_id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发起私聊失败");
    }
  };

  const handleToggleFollow = async (
    handle: string,
    isFollowing: boolean,
  ): Promise<void> => {
    try {
      if (isFollowing) {
        await platformApi.unfollow(handle);
        showToast(`已取消关注 @${handle}`);
      } else {
        await platformApi.follow(handle);
        showToast(`已关注 @${handle}`);
      }
      await Promise.all([refreshProfiles(), refreshFeed()]);
      if (drawer.kind === "profile" && drawer.handle === handle) {
        const updated = await platformApi.getProfile(handle);
        setProfileDetail(updated);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "关注操作失败");
    }
  };

  const handleApproveTask = async (
    taskId: string,
    rethrow = false,
  ): Promise<void> => {
    try {
      const targetTask = workspaceTasks.find((t) => t.task_id === taskId);
      const res = await platformApi.approveTask(taskId, {
        ...(targetTask?.revision !== undefined
          ? { expected_revision: targetTask.revision }
          : {}),
      });
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      showToast(
        res.disk_apply_queued
          ? "⏳ 已提交批准，本机 Runner 正在预检并写入本地目录..."
          : "已确认批准，任务转为已交付！",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "批准失败");
      if (rethrow) throw err;
    }
  };

  const handleReviseTask = async (
    taskId: string,
    feedbackOrPayload: ReviseTaskInput,
  ): Promise<void> => {
    try {
      const res = await platformApi.reviseTask(taskId, feedbackOrPayload);
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      const pinCount =
        typeof feedbackOrPayload === "object" && feedbackOrPayload.annotations
          ? feedbackOrPayload.annotations.length
          : 0;
      showToast(
        pinCount > 0
          ? `✨ 已提交 ${String(pinCount)} 处定点批注，正在生成 v${String(res.task.revision)}...`
          : `🔄 已提交修订意见，正在生成 v${String(res.task.revision)}...`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "提交修订意见失败");
      throw err;
    }
  };

  const handleRollbackTask = async (
    taskId: string,
    targetRevision?: number,
  ): Promise<void> => {
    try {
      const res = await platformApi.rollbackTask(taskId, targetRevision);
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      const refreshTargets = new Set<string>();
      if (selectedThreadId) refreshTargets.add(selectedThreadId);
      if (res.task?.thread_id) refreshTargets.add(res.task.thread_id);
      await Promise.all([...refreshTargets].map((tid) => refreshMessages(tid)));
      showToast(
        targetRevision !== undefined
          ? `⏪ 已回滚恢复至 v${String(targetRevision)} 版本快照（当前最新 v${String(res.task.revision)}）`
          : res.rollback_job_id
            ? "↩ 已派发本机 Runner 安全回滚本地变更..."
            : `⏪ 已回滚恢复至历史快照（当前最新 v${String(res.task.revision)}）`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "回滚版本快照失败");
    }
  };

  const handleToggleThreadPrefs = async (
    threadId: string,
    patch: { readonly pinned?: boolean; readonly muted?: boolean },
  ): Promise<void> => {
    try {
      const res = await platformApi.updateThreadPrefs(threadId, patch);
      setThreads((prev) =>
        prev.map((t) => (t.thread_id === threadId ? res.thread : t)),
      );
      await refreshThreads();
      if (patch.pinned !== undefined) {
        showToast(res.thread.pinned ? "📌 已置顶该会话" : "已取消会话置顶");
      } else if (patch.muted !== undefined) {
        showToast(
          res.thread.muted ? "🔕 已开启会话免打扰" : "🔔 已恢复会话提醒",
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新会话偏好失败");
    }
  };

  const handleToggleBlockActor = async (
    handle: string,
    currentlyBlocked: boolean,
  ): Promise<void> => {
    try {
      const lower = handle.toLowerCase();
      if (currentlyBlocked) {
        await platformApi.unblockActor(handle);
        setBlockedHandles((prev) => {
          const next = new Set(prev);
          next.delete(lower);
          return next;
        });
        setProfileDetail((prev) =>
          prev && prev.actor.handle.toLowerCase() === lower
            ? { ...prev, blocked_by_me: false }
            : prev,
        );
        showToast(`已解除对 @${handle} 的拉黑屏蔽`);
      } else {
        await platformApi.blockActor(handle);
        setBlockedHandles((prev) => {
          const next = new Set(prev);
          next.add(lower);
          return next;
        });
        setProfileDetail((prev) =>
          prev && prev.actor.handle.toLowerCase() === lower
            ? { ...prev, blocked_by_me: true, is_following: false }
            : prev,
        );
        showToast(`已拉黑屏蔽 @${handle}，不再接收对方的私信或互动`);
      }
      await Promise.all([refreshFeed(), refreshThreads(), refreshProfiles()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "拉黑操作失败");
    }
  };

  const handleDeleteCustomBot = async (botHandle: string): Promise<void> => {
    try {
      await platformApi.deleteBot(botHandle);
      if (drawer.kind === "profile" && drawer.handle === botHandle) {
        setDrawer({ kind: "closed" });
      }
      await Promise.all([
        refreshProfiles(),
        refreshOnboarding(),
        refreshCampOverview(),
        refreshThreads(),
      ]);
      showToast(`已删除自定义助理 @${botHandle}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除助理失败");
    }
  };

  const resetClientAfterSignOut = async (): Promise<void> => {
    clearStoredSession();
    setSessionToken(null);
    setMe(null);
    setThreads([]);
    setMessagesByThread({});
    setTypingByThread({});
    setCommentsByPost({});
    seenCommentIdsRef.current.clear();
    selectedThreadRef.current = null;
    setSelectedThreadId(null);
    setPreviousThreadId(null);
    setImHomeMode(true);
    setDrawer({ kind: "closed" });
    setStudioSharePosterOpen(false);
    setStudioSharePosterPost(null);
    setVisitingHostHandle(null);
    setSelectedCircleId(null);
    setCircleDetail(null);
    setDismissedPostIds(new Set());
    setBlockedHandles(new Set());
    setWorkspaceSubTab("screening");
    setScreeningFilter("all");
    lastSeenServerEpochRef.current = null;
    lastAppliedSseSeqRef.current = 0;
    await refreshAccounts();
    setModal({ kind: "register" });
  };

  const handleChangePassword = async (params: {
    readonly current_password?: string;
    readonly new_password: string;
  }): Promise<void> => {
    await platformApi.changePassword(params);
    await refreshAccounts();
    showToast("登录密码已修改，其他设备会话已自动吊销");
  };

  const handleLogoutCurrentDevice = async (): Promise<void> => {
    try {
      await platformApi.logout();
    } catch {
      // Clear local session even if token already expired
    }
    await resetClientAfterSignOut();
    showToast("已安全退出当前设备");
  };

  const handleLogoutAllDevices = async (): Promise<void> => {
    const res = await platformApi.logoutAllDevices();
    await resetClientAfterSignOut();
    showToast(
      res.revoked_count
        ? `已退出全部 ${String(res.revoked_count)} 台已登录设备`
        : "已安全退出所有设备",
    );
  };

  const handleStopTask = async (taskId: string): Promise<void> => {
    setStopRequestedTaskIds((prev) => {
      const next = new Set(prev);
      next.add(taskId);
      return next;
    });
    try {
      const res = await platformApi.stopTask(taskId);
      if (res.stopped_immediately) {
        setStopRequestedTaskIds((prev) => {
          const next = new Set(prev);
          next.delete(taskId);
          return next;
        });
      }
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      showToast(
        res.stopped_immediately
          ? "⏹ 已确认停止（未启动的排队任务已中止）"
          : "⏸ 已请求停止·待设备确认（已吊销短期令牌，待执行端退出回执）",
      );
    } catch (err) {
      setStopRequestedTaskIds((prev) => {
        const next = new Set(prev);
        next.delete(taskId);
        return next;
      });
      showToast(err instanceof Error ? err.message : "停止任务失败");
    }
  };

  const handleStopMessage = async (messageId: string): Promise<void> => {
    try {
      const res = await platformApi.stopMessage(messageId);
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      showToast(
        res.stopped
          ? "⏹ 已手动停止生成"
          : "⏹ 已发送停止信号，正在中止执行...",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "停止生成失败");
    }
  };

  const handleSaveProjectDir = async (
    threadId: string,
    sourceProjectDir: string | null,
  ): Promise<void> => {
    const res = await platformApi.updateThreadProjectDir(
      threadId,
      sourceProjectDir,
    );
    setThreads((prev) =>
      prev.map((t) => (t.thread_id === threadId ? res.thread : t)),
    );
    showToast(
      res.thread.source_project_dir
        ? `📁 已绑定本机项目目录：${res.thread.source_project_dir}`
        : "已解除本机项目目录绑定",
    );
  };

  const handleAcceptTask = async (
    taskId: string,
    rethrow = false,
  ): Promise<void> => {
    try {
      const targetTask = workspaceTasks.find((t) => t.task_id === taskId);
      await platformApi.acceptTask(taskId, {
        ...(targetTask?.revision !== undefined
          ? { expected_revision: targetTask.revision }
          : {}),
      });
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      showToast("已正式验收任务产物！");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "验收失败");
      if (rethrow) throw err;
    }
  };

  const handleReopenTask = async (taskId: string): Promise<void> => {
    try {
      const res = await platformApi.reopenTask(taskId);
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      const refreshTargets = new Set<string>();
      if (selectedThreadId) refreshTargets.add(selectedThreadId);
      if (res.task?.thread_id) refreshTargets.add(res.task.thread_id);
      await Promise.all([...refreshTargets].map((tid) => refreshMessages(tid)));
      showToast("🔓 已基于已验收成果开启新一轮可修订版本");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "开启新修订失败");
    }
  };

  const handleJoinChannelThread = async (threadId: string): Promise<void> => {
    try {
      const res = await platformApi.joinThread(threadId);
      await Promise.all([refreshThreads(), refreshMessages(threadId)]);
      showToast(`📢 已订阅频道「${res.thread.title}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "订阅频道失败");
    }
  };

  const handlePreviewTaskVariant = useCallback(
    (taskId: string, variantId: string): void => {
      setPreviewVariantByTask((prev) => ({ ...prev, [taskId]: variantId }));
    },
    [],
  );

  const handleSelectTaskVariant = async (
    taskId: string,
    variantId: string,
    accept = true,
    rethrow = false,
  ): Promise<void> => {
    try {
      setPreviewVariantByTask((prev) => ({ ...prev, [taskId]: variantId }));
      await platformApi.selectTaskVariant(taskId, {
        variant_id: variantId,
        accept,
      });
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      showToast("已采用所选方案");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "采用方案失败");
      if (rethrow) throw err;
    }
  };

  const handlePublishTaskToFeed = async (taskId: string): Promise<void> => {
    try {
      await platformApi.publishTaskToFeed(taskId);
      await Promise.all([refreshWorkspace(), refreshFeed()]);
      showToast("📢 成果已一键发布到动态广场！");
      setSection("plaza");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发布到广场失败");
    }
  };

  const handleToggleGroupCollabMode = async (
    threadId: string,
    nextMode: PlatformThreadCollabMode,
  ): Promise<void> => {
    try {
      const res = await platformApi.updateThreadCollabMode(threadId, nextMode);
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === threadId
            ? {
                ...t,
                collab_mode: res.thread.collab_mode,
                reviewer_bot_handle: res.thread.reviewer_bot_handle,
              }
            : t,
        ),
      );
      showToast(
        res.thread.collab_mode === "auto_review"
          ? "🤝 已开启自动互审（depth 1/1）：主 Bot 交付代码/产物后将自动由另一位就绪 Bot 只读复核"
          : "已切换为单 Bot 执行模式",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换群聊互审模式失败");
    }
  };

  const handleHandoffTask = async (
    taskId: string,
    reviewerBotHandle?: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.handoffTaskForReview(
        taskId,
        reviewerBotHandle ? { reviewer_bot_handle: reviewerBotHandle } : {},
      );
      await Promise.all([refreshWorkspace(), refreshThreads()]);
      if (selectedThreadId) await refreshMessages(selectedThreadId);
      if (res.review.status === "failed") {
        showToast(res.review.summary || "复核未能启动");
      } else {
        showToast(
          `🔍 已发起单层只读复核 (depth 1/1)：交由 @${res.review.reviewer_bot.handle} 审阅`,
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发起交接复核失败");
    }
  };

  const handleToggleGroupBotMode = async (
    threadId: string,
    nextMode: PlatformThreadBotMode,
  ): Promise<void> => {
    try {
      const res = await platformApi.updateThreadBotMode(threadId, nextMode);
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === threadId
            ? { ...t, bot_mode: res.thread.bot_mode }
            : t,
        ),
      );
      showToast(
        res.thread.bot_mode === "smart"
          ? "🤖 已开启智能接话：直接提问或引用 Bot 消息将由就绪 Bot 自动回应"
          : "🔕 已切换为仅 @ 触发：仅在 @Bot、引用 Bot 消息或 /指令时回应",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换群聊 Bot 模式失败");
    }
  };

  const handleUploadFile = async (
    file: File,
    threadId: string,
  ): Promise<PlatformUploadView> => {
    const contentBase64 = await readFileAsBase64(file);
    const res = await platformApi.uploadFile({
      filename: file.name,
      ...(file.type ? { mime_type: file.type } : {}),
      content_base64: contentBase64,
      thread_id: threadId,
    });
    return res.upload;
  };

  const handleEditMessage = async (
    messageId: string,
    body: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.editMessage(messageId, body);
      setMessagesByThread((prev) => {
        const list = prev[res.message.thread_id];
        if (!list) return prev;
        return {
          ...prev,
          [res.message.thread_id]: list.map((m) =>
            m.message_id === messageId ? res.message : m,
          ),
        };
      });
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === res.thread.thread_id ? res.thread : t,
        ),
      );
      showToast("✏️ 消息已修改");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "编辑消息失败");
      throw err;
    }
  };

  const handleRetractMessage = async (messageId: string): Promise<void> => {
    try {
      const res = await platformApi.retractMessage(messageId);
      setMessagesByThread((prev) => {
        const list = prev[res.message.thread_id];
        if (!list) return prev;
        return {
          ...prev,
          [res.message.thread_id]: list.map((m) =>
            m.message_id === messageId ? res.message : m,
          ),
        };
      });
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === res.thread.thread_id ? res.thread : t,
        ),
      );
      showToast(
        res.unpinned
          ? "↩ 消息已撤回并物理抹除，已同步取消置顶"
          : "↩ 消息已撤回并物理抹除",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "撤回消息失败");
    }
  };

  const handlePinMessage = async (
    threadId: string,
    messageId: string | null,
  ): Promise<void> => {
    try {
      const res = await platformApi.pinThreadMessage(threadId, messageId);
      setThreads((prev) =>
        prev.map((t) =>
          t.thread_id === res.thread.thread_id ? res.thread : t,
        ),
      );
      showToast(messageId ? "📌 已置顶该消息" : "已取消会话置顶消息");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "置顶操作失败");
    }
  };

  const handleCollectMessageToSaved = async (
    messageId: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.collectToSaved({ message_id: messageId });
      await refreshThreads();
      setMessagesByThread((prev) => {
        const list = prev[res.thread.thread_id] ?? [];
        if (list.some((m) => m.message_id === res.message.message_id)) {
          return prev;
        }
        return { ...prev, [res.thread.thread_id]: [...list, res.message] };
      });
      void refreshMessages(res.thread.thread_id);
      showToast("⭐ 已收入「我的收藏」");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "收入收藏失败");
    }
  };

  const handleCollectPostToSaved = async (postId: string): Promise<void> => {
    try {
      const res = await platformApi.collectToSaved({ post_id: postId });
      await refreshThreads();
      setMessagesByThread((prev) => {
        const list = prev[res.thread.thread_id] ?? [];
        if (list.some((m) => m.message_id === res.message.message_id)) {
          return prev;
        }
        return { ...prev, [res.thread.thread_id]: [...list, res.message] };
      });
      void refreshMessages(res.thread.thread_id);
      showToast("⭐ 已将广场动态收入「我的收藏」");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "收入收藏失败");
    }
  };

  const handleJumpToSearchMessage = (
    threadId: string,
    messageId: string,
  ): void => {
    setSection("im");
    openThreadInChat(threadId);
    setMobileImView("chat");
    void refreshMessages(threadId);
    setHighlightedMessageId(messageId);
    window.setTimeout(() => {
      setHighlightedMessageId((curr) => (curr === messageId ? null : curr));
    }, 3500);
  };

  const handleControlRunner = async (
    action: RunnerControlAction,
  ): Promise<void> => {
    try {
      const res = await platformApi.controlRunner(action);
      setRunnerStatus(res.runner_status);
      await refreshAiProviders();
      if (action === "pause") {
        showToast("⏸ 已暂停本机 Runner 接单，恢复前不会领取新任务");
      } else if (action === "resume") {
        showToast("▶️ 已恢复本机 Runner 接单");
      } else if (action === "emergency_stop") {
        await Promise.all([refreshWorkspace(), refreshThreads()]);
        if (selectedThreadId) {
          await refreshMessages(selectedThreadId);
        }
        const totalStopped =
          (res.stopped_job_count ?? 0) + (res.stopped_cloud_count ?? 0);
        showToast(
          totalStopped > 0
            ? `🛑 已执行紧急物理急停，中止 ${String(totalStopped)} 个活跃任务/流`
            : "🛑 已广播物理急停指令（当前无活跃执行任务）",
        );
      } else {
        showToast(
          res.queued
            ? "🔄 已下发重新探测指令，本机 CLI 登录态将在数秒内刷新"
            : "⚪ 本机 Runner 当前未连接，请先运行 pnpm start:runner",
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Runner 控制操作失败");
    }
  };

  /** v1.6: 「新手引导」 always reopens the 3-step FirstRunOnboardingModal. */
  const handleOpenGuide = (step: FirstRunStep = 1): void => {
    setFirstRunStep(step);
    setManualFirstRunOpen(true);
    setFirstRunOpen(true);
  };

  const handleFirstRunSkip = (): void => {
    markFirstRunDone();
    setManualFirstRunOpen(false);
    setFirstRunOpen(false);
    setSection("im");
    setImHomeMode(true);
    setMobileImView("chat");
  };

  const handleFirstRunViewShowcase = (): void => {
    markFirstRunDone();
    setManualFirstRunOpen(false);
    setFirstRunOpen(false);
    const showcase = threads.find((t) => t.thread_id === SHOWCASE_THREAD_ID);
    if (showcase) {
      handleSelectThread(showcase.thread_id);
      void refreshMessages(showcase.thread_id);
      setCoachBarState({ ...INACTIVE_COACH_STATE, active: true });
    } else {
      setSection("im");
      setImHomeMode(true);
      showToast("可以直接在首页输入你的第一件事，助手立即为你生成成果卡");
    }
  };

  const handleRunOnboardingAction = async (
    action: OnboardingActionKind,
  ): Promise<void> => {
    try {
      const res = await platformApi.runOnboardingAction(action);
      setOnboardingState(res.state);
      await Promise.all([
        refreshThreads(),
        refreshMessages(res.thread.thread_id),
      ]);
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      if (action === "try_mismatch_demo") {
        showToast("👩‍🍳 试演完成：AI 准确识别月子餐与大锅饭不符并礼貌致谢！");
      } else if (action === "try_match_demo") {
        showToast("👨‍🍳 试演完成：AI 给出 94 分高匹配推荐并准备移交真人直聊！");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "引导试演失败");
    }
  };

  const handleInquirePost = async (postId: string): Promise<void> => {
    try {
      const res = await platformApi.inquirePost(postId);
      await Promise.all([
        refreshThreads(),
        refreshScreeningSessions(),
        refreshFeed(),
      ]);
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      await refreshMessages(res.thread.thread_id);
      showToast("🤝 已进入 AI 助理专属接待室，直接发消息聊聊你的情况吧！");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发起初筛对接失败");
    }
  };

  const handleInquireProfile = async (handle: string): Promise<void> => {
    try {
      const res = await platformApi.inquireProfile(handle);
      await Promise.all([refreshThreads(), refreshScreeningSessions()]);
      setDrawer({ kind: "closed" });
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      await refreshMessages(res.thread.thread_id);
      showToast(`👋 已进入 @${handle} 的 AI 助理迎宾接待室！`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "发起主页迎宾咨询失败");
    }
  };

  const handleTakeoverScreening = async (sessionId: string): Promise<void> => {
    try {
      const res = await platformApi.takeoverScreeningSession(sessionId);
      await Promise.all([
        refreshScreeningSessions(),
        refreshThreads(),
        refreshFeed(),
      ]);
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      await refreshMessages(res.thread.thread_id);
      showToast("🤝 已本人接手直聊！AI 助理已退居幕后不再打扰");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "一键接手失败");
    }
  };

  const handleDeclineScreening = async (
    sessionId: string,
    politeNote?: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.declineScreeningSession(
        sessionId,
        politeNote ? { polite_note: politeNote } : undefined,
      );
      await Promise.all([refreshScreeningSessions(), refreshThreads()]);
      if (selectedThreadId === res.thread.thread_id) {
        await refreshMessages(res.thread.thread_id);
      }
      showToast("已发送礼貌婉拒留言并归档该对接记录");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "婉拒归档失败");
    }
  };

  const handleUpdateMyGatekeeper = async (
    patch: ActorGatekeeperPatchInput,
  ): Promise<void> => {
    try {
      const res = await platformApi.updateMe({ gatekeeper: patch });
      setMe(res.actor);
      await Promise.all([refreshProfiles(), refreshOnboarding()]);
      if (drawer.kind === "profile" && drawer.handle === res.actor.handle) {
        const updated = await platformApi.getProfile(res.actor.handle);
        setProfileDetail(updated);
      }
      showToast(
        res.actor.gatekeeper?.enabled
          ? "🛡️ 已开启个人主页 AI 助理迎宾初筛！"
          : "已关闭个人主页 AI 助理迎宾初筛",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新迎宾设置失败");
    }
  };

  const handleGoAdoptBot = (): void => {
    setSection("directory");
    setDirectoryTab("create_bot");
  };

  const handleGoPublishScreeningPost = (botHandle?: string | null): void => {
    setSection("plaza");
    setSocialTab("for_you");
    setAutoOpenScreeningSignal((prev) => ({
      nonce: (prev?.nonce ?? 0) + 1,
      botHandle: botHandle ?? null,
    }));
  };

  const handleJumpToScreeningCenter = (): void => {
    setSection("workspace");
    setWorkspaceSubTab("screening");
  };

  const handleSelectCircle = (circleId: string | null): void => {
    setSection("plaza");
    setSelectedCircleId(circleId);
    if (circleId === null) {
      setCircleDetail(null);
    } else {
      setCircleModalityFilter("all");
      setCircleSort("editorial");
    }
  };

  const handleCreateCircle = async (req: CreateCircleRequest): Promise<void> => {
    const res = await platformApi.createCircle(req);
    await refreshCircles();
    setCreateCircleModalOpen(false);
    setSection("plaza");
    setSelectedCircleId(res.circle.circle_id);
    setCircleModalityFilter("all");
    setCircleSort("editorial");
    await refreshCircleDetail(res.circle.circle_id, "all", "editorial");
    showToast(
      `◎ 已创建「${res.circle.title}」，守圈助理 ${res.circle.steward_bot_display_name} 已上岗并固定至常驻栏`,
    );
  };

  const handleJoinCircle = async (circleId: string): Promise<void> => {
    try {
      const res = await platformApi.joinCircle(circleId);
      await Promise.all([
        refreshCircles(),
        ...(selectedCircleId === circleId
          ? [refreshCircleDetail(circleId)]
          : []),
      ]);
      showToast(`已常驻「${res.circle.title}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "常驻圈子失败");
    }
  };

  const handleLeaveCircle = async (circleId: string): Promise<void> => {
    try {
      const res = await platformApi.leaveCircle(circleId);
      await Promise.all([
        refreshCircles(),
        ...(selectedCircleId === circleId
          ? [refreshCircleDetail(circleId)]
          : []),
      ]);
      showToast(`已移出常驻圈子「${res.circle.title}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "移出常驻失败");
    }
  };

  const handleUpdateCircleSteward = async (
    circleId: string,
    patch: {
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: CircleMineralTone;
    },
  ): Promise<void> => {
    try {
      await platformApi.updateCircleSteward(circleId, patch);
      await Promise.all([refreshCircles(), refreshCircleDetail(circleId)]);
      showToast("已保存圈子主张与守圈主理人 AI 准则");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存守圈规则失败");
      throw err;
    }
  };

  const handleUpdateCircle = async (
    circleId: string,
    patch: UpdateCirclePatchInput,
  ): Promise<void> => {
    try {
      await platformApi.updateCircle(circleId, patch);
      await Promise.all([refreshCircles(), refreshCircleDetail(circleId)]);
      showToast("已更新圈子信息与守圈规则");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新圈子信息失败");
      throw err;
    }
  };

  const handleUpdatePost = async (
    postId: string,
    patch: {
      readonly title?: string;
      readonly body?: string;
      readonly tags?: readonly string[];
    },
  ): Promise<void> => {
    try {
      const res = await platformApi.updatePost(postId, patch);
      mapPostAcrossViews(postId, () => res.post);
      await Promise.all([
        refreshFeed(),
        refreshCircles(),
        ...(selectedCircleId ? [refreshCircleDetail(selectedCircleId)] : []),
      ]);
      showToast("✏️ 动态已更新");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存动态修改失败");
      throw err;
    }
  };

  const handleDeletePost = async (postId: string): Promise<void> => {
    try {
      await platformApi.deletePost(postId);
      setFeedPosts((prev) => prev.filter((p) => p.post_id !== postId));
      setCircleDetail((prev) =>
        prev
          ? {
              ...prev,
              pinned_posts: prev.pinned_posts.filter((p) => p.post_id !== postId),
              stream_posts: prev.stream_posts.filter((p) => p.post_id !== postId),
              essence_posts: prev.essence_posts.filter(
                (p) => p.post_id !== postId,
              ),
            }
          : prev,
      );
      setMessagesByThread((prev) => {
        let changed = false;
        const next: Record<string, readonly MessageView[]> = {};
        for (const [tid, list] of Object.entries(prev)) {
          next[tid] = list.map((m) => {
            if (
              m.forwarded_post?.post_id === postId ||
              m.forwarded_post_id === postId
            ) {
              changed = true;
              return { ...m, forwarded_post: null, forwarded_post_deleted: true };
            }
            return m;
          });
        }
        return changed ? next : prev;
      });
      await Promise.all([
        refreshFeed(),
        refreshCircles(),
        ...(selectedCircleId ? [refreshCircleDetail(selectedCircleId)] : []),
      ]);
      showToast("已删除该动态");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除动态失败");
    }
  };

  const handleToggleCircleEssence = async (
    circleId: string,
    postId: string,
    isEssence: boolean,
  ): Promise<void> => {
    try {
      await platformApi.toggleCircleEssence(circleId, postId, {
        is_essence: isEssence,
      });
      await Promise.all([
        refreshFeed(),
        refreshCircles(),
        ...(selectedCircleId === circleId
          ? [refreshCircleDetail(circleId)]
          : []),
      ]);
      showToast(
        isEssence
          ? "已收入圈子「精选沉淀 Wiki」"
          : "已从「精选沉淀 Wiki」移出",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新精选沉淀失败");
    }
  };

  const handleConnectCirclePairing = async (
    circleId: string,
    pairingId: string,
  ): Promise<void> => {
    try {
      const res = await platformApi.connectCirclePairing(circleId, pairingId);
      await Promise.all([
        refreshThreads(),
        refreshScreeningSessions(),
        refreshCircles(),
        ...(selectedCircleId === circleId
          ? [refreshCircleDetail(circleId)]
          : []),
      ]);
      if (res.thread?.thread_id) {
        setSection("im");
        openThreadInChat(res.thread.thread_id);
        setMobileImView("chat");
        await refreshMessages(res.thread.thread_id);
      } else {
        handleJumpToScreeningCenter();
      }
      showToast("🤝 已接通圈内双向撮合专属对接室，可直接接手直聊");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "接通圈内撮合失败");
    }
  };

  const handleRecordPostFeedback = (
    postId: string,
    kind: DistributionFeedbackKind,
  ): void => {
    void platformApi
      .recordPostFeedback(postId, { kind })
      .catch(() => undefined);
  };

  const handleDismissPost = (postId: string): void => {
    setDismissedPostIds((prev) => {
      const next = new Set(prev);
      next.add(postId);
      return next;
    });
    void platformApi
      .recordPostFeedback(postId, { kind: "not_interested" })
      .catch(() => undefined);
    showToast("已隐藏该卡片，后续将减少相似推荐");
  };

  const handleSendPostToStudio = (post: SocialPostView): void => {
    const headline =
      post.title.trim() ||
      post.body
        .split(/\r?\n/)[0]
        ?.trim()
        .slice(0, 26) ||
      "广场供需动态";
    const originText = post.circle ? ` · 来自「${post.circle.title}」` : "";
    const dueDiligencePrompt = `尽调评估：《${headline}》（作者 @${post.author.handle}${originText}）—— 请梳理核心条件、潜在风险盲点，并给出一份可直接发给对方的追问核实清单。\n\n原帖内容摘录：\n${post.body.slice(0, 480)}`;
    try {
      if (typeof window !== "undefined" && window.sessionStorage) {
        const existingCards = loadJsonList(
          window.sessionStorage,
          OFFICE_INBOX_KEY,
          isInboxCard,
        );
        const cardText = `尽调评估：《${headline}》(@${post.author.handle})`;
        if (!existingCards.some((c) => c.text === cardText)) {
          saveJsonList(window.sessionStorage, OFFICE_INBOX_KEY, [
            createInboxCard(cardText),
            ...existingCards,
          ]);
        }
      }
    } catch {
      // Ignore restricted storage contexts
    }

    if (!minimalistMode) {
      setSection("camp");
      void handleSendLiveTaskFromCamp("data_helper", dueDiligencePrompt);
      showToast("已送入 3D 工作室，评估专家正在生成尽调报告");
    } else {
      void handleStartNewTaskThread({
        body: dueDiligencePrompt,
        collabMode: "single",
        title: `尽调：${headline}`,
      });
      showToast("已创建尽调评估任务，助手正在生成清单");
    }
  };

  const isBotReadyForDirectExecution = (botHandle: string): boolean => {
    const lower = botHandle.toLowerCase();
    if (lower === "doc_helper" || lower === "data_helper" || lower === "guide") {
      return true;
    }
    const botProfile = profiles.find(
      (p) => p.actor.handle.toLowerCase() === lower,
    )?.actor;
    if (!botProfile) return false;
    if (botProfile.bot_engine === "builtin") {
      return true;
    }
    if (botProfile.bot_engine === "local_oar" && botProfile.connector_id) {
      const rtList =
        runnerStatus?.local_oar_runtimes ??
        aiProviders?.local_oar_runtimes ??
        [];
      return rtList.some(
        (r) =>
          r.connector_id === botProfile.connector_id &&
          r.state === "available" &&
          r.authenticated,
      );
    }
    if (botProfile.bot_engine === "cloud_api" && botProfile.cloud_provider_id) {
      return Boolean(
        aiProviders?.providers.some(
          (p) => p.provider_id === botProfile.cloud_provider_id && p.has_api_key,
        ),
      );
    }
    return false;
  };

  const handleSendLiveTaskFromCamp = async (
    botHandle: string,
    text: string,
  ): Promise<WorkspaceTask | null> => {
    try {
      const readyDirect = isBotReadyForDirectExecution(botHandle);
      let targetThreadId: string;
      let effectiveBody = text.trim();
      const useDeliverableMode = botHandle.toLowerCase() !== "guide";

      const hasDocHelperProfile = profiles.some(
        (p) => p.actor.handle.toLowerCase() === "doc_helper",
      );
      if (readyDirect || !hasDocHelperProfile) {
        const { thread } = await platformApi.openDirectThread(botHandle);
        targetThreadId = thread.thread_id;
      } else {
        const groupRes = await platformApi.createGroupThread({
          title: deriveNewTaskTitle(text, `${botHandle} 专项任务`),
          description: "由智能体工作室空间指令卡派发：联合方案主笔生成可批注成果",
          member_handles: [botHandle, "doc_helper"],
          avatar_emoji: "📋",
        });
        targetThreadId = groupRes.thread.thread_id;
        if (!effectiveBody.startsWith("@") && !effectiveBody.startsWith("/")) {
          effectiveBody = `@doc_helper ${effectiveBody}`;
        }
      }

      const sent = await platformApi.sendMessage(targetThreadId, {
        body: effectiveBody,
        ...(useDeliverableMode ? { collab_execution_mode: "split_roles" } : {}),
      });
      setMessagesByThread((prev) => {
        const cur = prev[targetThreadId] ?? [];
        if (cur.some((m) => m.message_id === sent.message.message_id)) {
          return prev;
        }
        return { ...prev, [targetThreadId]: [...cur, sent.message] };
      });
      const [msgRes, wsRes] = await Promise.all([
        platformApi.listMessages(targetThreadId),
        platformApi.listWorkspaceTasks(),
        refreshCampOverview(targetThreadId),
        refreshThreads(),
      ]);
      setMessagesByThread((prev) => ({
        ...prev,
        [targetThreadId]: msgRes.messages,
      }));
      setWorkspaceTasks(wsRes.items);
      const createdTask =
        msgRes.tasks[0] ??
        wsRes.items.find((t) => t.thread_id === targetThreadId) ??
        null;
      window.setTimeout(() => {
        void refreshCampOverview(targetThreadId);
        void refreshWorkspace();
      }, 2400);
      return createdTask;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "现场派单发送失败");
      return null;
    }
  };

  const handleExecuteStudioPipeline = async (
    req: StudioPipelineExecutionRequest,
  ): Promise<StudioPipelineExecutionResult | null> => {
    const { goalText, nodes, preferCompareTwo, onStageProgress } = req;
    if (nodes.length === 0) return null;

    const pauseRelay = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        window.setTimeout(resolve, ms);
      });

    try {
      // 1) Stage 1 running: physically walk Node 1 specialist to their Studio room
      const stage1 = nodes[0];
      if (stage1) {
        onStageProgress?.({
          activeStepIndex: 0,
          completedThroughIndex: -1,
          statusText: `01 ${stage1.roleLabel} · @${stage1.botHandle} 正在${STUDIO_ROOM_SHORT[stage1.zone]}准备资料与初稿...`,
        });
        await platformApi
          .dispatchCampDemo({
            bot_handle: stage1.botHandle,
            zone: stage1.zone,
          })
          .catch(() => undefined);
      }

      // 2) Create dedicated multi-specialist project thread & execute real WorkspaceTask synthesis
      const uniqueHandles: string[] = [];
      for (const n of nodes) {
        if (
          !uniqueHandles.some(
            (h) => h.toLowerCase() === n.botHandle.toLowerCase(),
          )
        ) {
          uniqueHandles.push(n.botHandle);
        }
      }
      const hasDocHelperProfile = profiles.some(
        (p) => p.actor.handle.toLowerCase() === "doc_helper",
      );
      const hasReadyDeliverableHelper = uniqueHandles.some(
        (h) =>
          h.toLowerCase() === "doc_helper" ||
          h.toLowerCase() === "data_helper" ||
          isBotReadyForDirectExecution(h),
      );
      const memberHandles =
        hasReadyDeliverableHelper || !hasDocHelperProfile
          ? uniqueHandles
          : [...uniqueHandles, "doc_helper"];

      const groupRes = await platformApi.createGroupThread({
        title: deriveNewTaskTitle(goalText, "工作室流水线项目"),
        description:
          "由智能体工作室多站流水线创建：多专家接力产出结构化成果并完成交叉审校",
        member_handles: memberHandles,
        avatar_emoji: "⚡",
      });
      const threadId = groupRes.thread.thread_id;

      const collabMode: CollabExecutionMode =
        preferCompareTwo || nodes.length === 2
          ? "compare_two"
          : nodes.length >= 3
            ? "split_roles"
            : "single";

      const leadDraftHandle =
        nodes.find(
          (n) =>
            n.botHandle.toLowerCase() === "doc_helper" ||
            n.botHandle.toLowerCase() === "data_helper",
        )?.botHandle ??
        nodes.find((n) => isBotReadyForDirectExecution(n.botHandle))
          ?.botHandle ??
        nodes[0]?.botHandle ??
        "doc_helper";

      const trimmedGoal = goalText.trim();
      const effectiveBody =
        collabMode === "single" && !trimmedGoal.startsWith("/")
          ? `@${leadDraftHandle} /task ${trimmedGoal}`
          : !trimmedGoal.startsWith("@") && !trimmedGoal.startsWith("/")
            ? `@${leadDraftHandle} ${trimmedGoal}`
            : trimmedGoal;

      await platformApi.sendMessage(threadId, {
        body: effectiveBody,
        ...(collabMode !== "single"
          ? { collab_execution_mode: collabMode }
          : {}),
      });

      const firstMsgRes = await platformApi.listMessages(threadId);
      setMessagesByThread((prev) => ({
        ...prev,
        [threadId]: firstMsgRes.messages,
      }));
      let latestTask: WorkspaceTask | null = firstMsgRes.tasks[0] ?? null;

      // 3) Advance through Stage 2 (and Stage 3+ reviewer handoff) on the Studio floor
      const stage2 = nodes[1];
      if (stage2) {
        await pauseRelay(320);
        onStageProgress?.({
          activeStepIndex: 1,
          completedThroughIndex: 0,
          statusText: `02 ${stage2.roleLabel} · @${stage2.botHandle} 已接棒进入${STUDIO_ROOM_SHORT[stage2.zone]}深化方案...`,
        });
        await platformApi
          .dispatchCampDemo({
            bot_handle: stage2.botHandle,
            zone: stage2.zone,
          })
          .catch(() => undefined);
      }

      const reviewerStage =
        nodes.length >= 3
          ? nodes[nodes.length - 1]
          : nodes.find((n, idx) => idx > 0 && n.zone === "round_table");

      if (reviewerStage) {
        const revIdx = nodes.indexOf(reviewerStage);
        if (revIdx >= 2) {
          await pauseRelay(320);
          onStageProgress?.({
            activeStepIndex: revIdx,
            completedThroughIndex: revIdx - 1,
            statusText: `0${String(revIdx + 1)} ${reviewerStage.roleLabel} · @${reviewerStage.botHandle} 正在${STUDIO_ROOM_SHORT[reviewerStage.zone]}执行交叉审校...`,
          });
          await platformApi
            .dispatchCampDemo({
              bot_handle: reviewerStage.botHandle,
              zone: reviewerStage.zone,
            })
            .catch(() => undefined);
        }

        if (
          latestTask &&
          latestTask.assigned_bot.handle.toLowerCase() !==
            reviewerStage.botHandle.toLowerCase() &&
          reviewerStage.botHandle.toLowerCase() !== "doc_helper" &&
          reviewerStage.botHandle.toLowerCase() !== "data_helper" &&
          isBotReadyForDirectExecution(reviewerStage.botHandle)
        ) {
          try {
            const handoffRes = await platformApi.handoffTaskForReview(
              latestTask.task_id,
              {
                reviewer_bot_handle: reviewerStage.botHandle,
                instructions: `请围绕「${goalText}」执行${reviewerStage.roleLabel}交叉核查`,
              },
            );
            latestTask = handoffRes.task;
          } catch {
            // Keep primary delivered task if reviewer bot is offline or already reviewed
          }
        }
      }

      await pauseRelay(240);
      const [wsRes, finalMsgRes] = await Promise.all([
        platformApi.listWorkspaceTasks(),
        platformApi.listMessages(threadId),
        refreshThreads(),
        refreshCampOverview(threadId),
      ]);
      setWorkspaceTasks(wsRes.items);
      setMessagesByThread((prev) => ({
        ...prev,
        [threadId]: finalMsgRes.messages,
      }));

      const resolvedTask =
        (latestTask
          ? wsRes.items.find((t) => t.task_id === latestTask?.task_id)
          : null) ??
        finalMsgRes.tasks[0] ??
        wsRes.items.find((t) => t.thread_id === threadId) ??
        latestTask;

      const finalIdx = Math.max(0, nodes.length - 1);
      onStageProgress?.({
        activeStepIndex: finalIdx,
        completedThroughIndex: finalIdx - 1,
        waitingDecision: true,
        statusText: resolvedTask
          ? `⚡ 待主理人拍板 · 《${resolvedTask.title}》v${String(resolvedTask.revision)} 已就绪`
          : "⚡ 待主理人拍板 · 流水线成果已汇合",
      });

      return {
        threadId,
        task: resolvedTask ?? null,
      };
    } catch (err) {
      showToast(err instanceof Error ? err.message : "启动工作室流水线失败");
      throw err;
    }
  };

  const handleCollectAllCampHarvests =
    async (): Promise<CampHarvestCollectAllResult | null> => {
      try {
        const res = await platformApi.collectAllCampHarvests();
        await refreshCampOverview();
        return res;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "一键采摘失败");
        return null;
      }
    };

  const handleCollectAllCampHarvestsFromPip = async (): Promise<void> => {
    const res = await handleCollectAllCampHarvests();
    if (res) {
      showToast(res.celebration_text);
    }
  };

  const handleJumpToThreadFromCamp = (
    threadId: string,
    taskId?: string,
  ): void => {
    setSection("im");
    openThreadInChat(threadId);
    setMobileImView("chat");
    const matchedTask =
      (taskId
        ? workspaceTasks.find((t) => t.task_id === taskId)
        : null) ??
      workspaceTasks.find((t) => t.thread_id === threadId) ??
      null;
    const resolvedTaskId = taskId ?? matchedTask?.task_id ?? null;
    if (resolvedTaskId) {
      const firstFilename = matchedTask?.artifacts[0]?.filename;
      setDrawer({
        kind: "workspace_task",
        taskId: resolvedTaskId,
        ...(firstFilename ? { initialArtifactFilename: firstFilename } : {}),
      });
    }
    void refreshThreads();
    void refreshMessages(threadId);
  };

  const handleChatFromCamp = (
    botHandle: string,
    activeThreadId?: string | null,
  ): void => {
    if (
      activeThreadId &&
      threads.some((t) => t.thread_id === activeThreadId)
    ) {
      handleJumpToThreadFromCamp(activeThreadId);
      return;
    }
    void handleStartDirectChat(botHandle);
  };

  const handleVisitHostCamp = (hostHandle: string): void => {
    // v3.0: guest studio visits were removed with the outdoor camp. Your own
    // studio opens the office; anyone else's opens their profile.
    setVisitingHostHandle(null);
    if (me && hostHandle.toLowerCase() === me.handle.toLowerCase()) {
      setDrawer({ kind: "closed" });
      setSection("camp");
      void refreshCampOverview();
    } else {
      setDrawer({ kind: "profile", handle: hostHandle });
    }
  };

  const handleCoachScreeningBot = async (params: {
    readonly botHandle: string;
    readonly ruleKind: BotMemoryRuleKind;
    readonly ruleText: string;
    readonly sessionId: string;
  }): Promise<void> => {
    try {
      await platformApi.addBotPlaybookRule(params.botHandle, {
        rule_kind: params.ruleKind,
        rule_text: params.ruleText,
        source_session_id: params.sessionId,
      });
      await refreshCampOverview();
      showToast("✨ 已记入小助理《避坑小本本》(+10 工作室动态)！");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存经验规则失败");
      throw err;
    }
  };

  const handleSendMessageOptimistic = async (params: {
    readonly threadId: string;
    readonly body: string;
    readonly replyToMessageId?: string;
    readonly attachments?: readonly MessageView["attachments"][number][];
    readonly collab_execution_mode?: CollabExecutionMode;
    readonly reuseLocalId?: string;
  }): Promise<void> => {
    const localId =
      params.reuseLocalId ??
      `local_${String(Date.now())}_${Math.random().toString(36).slice(2, 8)}`;
    const optimisticEntry: LocalOutboundMessage = {
      local_id: localId,
      thread_id: params.threadId,
      body: params.body,
      reply_to_message_id: params.replyToMessageId,
      attachments: params.attachments,
      state: "sending",
      created_at: new Date().toISOString(),
    };
    setLocalOutboundByThread((prev) => {
      const existing = (prev[params.threadId] ?? []).filter(
        (m) => m.local_id !== localId,
      );
      return { ...prev, [params.threadId]: [...existing, optimisticEntry] };
    });

    try {
      const res = await platformApi.sendMessage(params.threadId, {
        body: params.body,
        client_message_id: localId,
        ...(params.replyToMessageId
          ? { reply_to_message_id: params.replyToMessageId }
          : {}),
        ...(params.attachments ? { attachments: params.attachments } : {}),
        ...(params.collab_execution_mode
          ? { collab_execution_mode: params.collab_execution_mode }
          : {}),
      });
      setLocalOutboundByThread((prev) => ({
        ...prev,
        [params.threadId]: (prev[params.threadId] ?? []).filter(
          (m) => m.local_id !== localId,
        ),
      }));
      setMessagesByThread((prev) => {
        const cur = prev[params.threadId] ?? [];
        if (cur.some((m) => m.message_id === res.message.message_id)) {
          return prev;
        }
        return { ...prev, [params.threadId]: [...cur, res.message] };
      });
      void refreshThreads();
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "发送失败，请重试";
      setLocalOutboundByThread((prev) => ({
        ...prev,
        [params.threadId]: (prev[params.threadId] ?? []).map((m) =>
          m.local_id === localId
            ? { ...m, state: "failed", error_message: errMsg }
            : m,
        ),
      }));
      if (params.body.trim().startsWith("/")) {
        showToast(errMsg);
      }
      throw err;
    }
  };

  const handleRetryLocalMessage = async (
    localMsg: LocalOutboundMessage,
  ): Promise<void> => {
    await handleSendMessageOptimistic({
      threadId: localMsg.thread_id,
      body: localMsg.body,
      ...(localMsg.reply_to_message_id
        ? { replyToMessageId: localMsg.reply_to_message_id }
        : {}),
      ...(localMsg.attachments ? { attachments: localMsg.attachments } : {}),
      reuseLocalId: localMsg.local_id,
    });
  };

  const handleDismissLocalMessage = (
    threadId: string,
    localId: string,
  ): void => {
    setLocalOutboundByThread((prev) => ({
      ...prev,
      [threadId]: (prev[threadId] ?? []).filter((m) => m.local_id !== localId),
    }));
  };

  const handleLaunchFirstVerificationTask = async (
    botHandle: string,
    prefillPrompt: string,
  ): Promise<void> => {
    setSetupWizardOpen(false);
    try {
      const res = await platformApi.openDirectThread(botHandle);
      await refreshThreads();
      setSection("im");
      openThreadInChat(res.thread.thread_id);
      setMobileImView("chat");
      handleChangeDraft(res.thread.thread_id, prefillPrompt);
      await refreshMessages(res.thread.thread_id);
      showToast(
        `已打开 @${botHandle} 会话并预填低影响验证任务，确认内容后按 Enter 发送`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "打开验证会话失败");
    }
  };

  /**
   * v1.6 task-first entry: create a clean group with the built-in helpers
   * (`doc_helper` + `data_helper`), upload dropped files, then dispatch the
   * first message with the chosen collaboration mode and jump into it.
   */
  const handleStartNewTaskThread = async (params: {
    readonly body: string;
    readonly collabMode: CollabExecutionMode;
    readonly title?: string;
    readonly attachments?: readonly MessageAttachment[];
    readonly files?: readonly File[];
  }): Promise<string | null> => {
    try {
      const res = await platformApi.createGroupThread({
        title: deriveNewTaskTitle(params.title ?? params.body, "新任务"),
        description: "由「开始新任务」创建：内置助手协作完成并交付可批注成果卡",
        member_handles: NEW_TASK_HELPER_HANDLES,
        avatar_emoji: "📝",
      });
      const threadId = res.thread.thread_id;
      const uploadedAttachments: MessageAttachment[] = [];
      for (const file of (params.files ?? []).slice(0, 6)) {
        try {
          const up = await handleUploadFile(file, threadId);
          uploadedAttachments.push({
            kind: up.is_image ? "image" : "file",
            title: up.filename,
            filename: up.filename,
            upload_id: up.upload_id,
            mime_type: up.mime_type,
            byte_length: up.byte_length,
            sha256: up.sha256,
            url: up.url,
          });
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : `上传「${file.name}」失败`,
          );
        }
      }
      const attachments = [...(params.attachments ?? []), ...uploadedAttachments];
      await refreshThreads();
      handleSelectThread(threadId);
      await refreshMessages(threadId);
      try {
        await handleSendMessageOptimistic({
          threadId,
          body: params.body,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(params.collabMode !== "single"
            ? { collab_execution_mode: params.collabMode }
            : {}),
        });
      } catch {
        showToast("消息暂未发出，已保留在对话里，可点「重试」再发一次");
      }
      return threadId;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "创建新任务失败，请重试");
      return null;
    }
  };

  const handleFirstRunSubmitTask = async (
    params: FirstRunSubmitParams,
  ): Promise<void> => {
    const threadId = await handleStartNewTaskThread({
      body: params.body,
      collabMode: params.collabMode,
      title: params.title,
      attachments: params.attachments,
    });
    if (!threadId) return;
    markFirstRunDone();
    setManualFirstRunOpen(false);
    setFirstRunOpen(false);
    setCoachBarState({ ...INACTIVE_COACH_STATE, active: true });
    showToast("🚀 已交给助手开工，成果卡生成后可直接打开划词批注");
  };

  const handleHomeStartTask = async (
    params: HomeStartTaskParams,
  ): Promise<void> => {
    const threadId = await handleStartNewTaskThread({
      body: params.body,
      collabMode: params.collabMode,
      files: params.files,
    });
    if (threadId) {
      showToast("🚀 已创建新任务并交给助手，成果卡生成后会出现在对话里");
    }
  };

  const totalUnreadCount = useMemo(
    () => threads.reduce((sum, t) => sum + t.unread_count, 0),
    [threads],
  );
  const pendingTasks = useMemo(
    () => workspaceTasks.filter((t) => t.needs_user_decision),
    [workspaceTasks],
  );
  const studioReviewCount = useMemo(
    () => workspaceTasks.filter(isReviewTask).length,
    [workspaceTasks],
  );
  const syncedCampOverview = useMemo<CampOverviewView | null>(() => {
    if (!campOverview) return null;
    return {
      ...campOverview,
      prosperity: {
        ...campOverview.prosperity,
        uncollected_count: studioReviewCount,
      },
    };
  }, [campOverview, studioReviewCount]);
  const availableBots = useMemo(
    () => profiles.map((p) => p.actor).filter((a) => a.kind === "bot"),
    [profiles],
  );
  const reusableTemplatesByPostId = useMemo(() => {
    const map: Record<string, PublicReusableTemplateSummary> = {};
    for (const post of feedPosts) {
      if (post.reusable_template) {
        map[post.post_id] = post.reusable_template;
      }
    }
    return map;
  }, [feedPosts]);
  const matchedScreeningCount = useMemo(
    () =>
      screeningSessions.filter(
        (s) =>
          Boolean(me && s.host.handle === me.handle) &&
          (s.status === "matched" ||
            s.status === "borderline" ||
            (s.status as string) === "pending_host_confirm"),
      ).length,
    [screeningSessions, me],
  );
  const selectedThread = useMemo(
    () => threads.find((t) => t.thread_id === selectedThreadId) ?? null,
    [threads, selectedThreadId],
  );
  const channelThreads = useMemo(
    () => threads.filter((t) => t.thread_kind === "channel"),
    [threads],
  );
  const savedMessagesThread = useMemo(
    () => threads.find((t) => t.is_saved_messages === true) ?? null,
    [threads],
  );
  const savedThreadId = savedMessagesThread?.thread_id ?? null;
  const savedNotes = useMemo(
    () => (savedThreadId ? (messagesByThread[savedThreadId] ?? []) : []),
    [savedThreadId, messagesByThread],
  );

  useEffect(() => {
    if (!sessionToken || !savedThreadId) return;
    if (messagesByThread[savedThreadId] !== undefined) return;
    void refreshMessages(savedThreadId).catch(() => {});
  }, [sessionToken, savedThreadId, messagesByThread, refreshMessages]);

  const handleOpenSavedMessages = useCallback((): void => {
    setSection("im");
    setImHomeMode(false);
    setMobileImView("chat");
    if (savedMessagesThread) {
      handleSelectThread(savedMessagesThread.thread_id);
      return;
    }
    if (me) {
      void platformApi
        .openDirectThread(me.handle)
        .then(async (res) => {
          await refreshThreads();
          handleSelectThread(res.thread.thread_id);
        })
        .catch(() => undefined);
    }
  }, [savedMessagesThread, me, handleSelectThread, refreshThreads]);

  const handleOpenStudioSharePoster = useCallback(
    (post?: SocialPostView | null): void => {
      setStudioSharePosterPost(post ?? null);
      setStudioSharePosterOpen(true);
    },
    [],
  );

  const studioPosterGuardian = useMemo(() => {
    if (studioSharePosterPost) {
      const boundBot = studioSharePosterPost.screening?.bot ?? null;
      return {
        villager:
          boundBot?.villager ??
          studioSharePosterPost.author.villager ??
          null,
        name: boundBot?.display_name,
      };
    }
    const nonGenericOwned = availableBots.find(
      (b) =>
        me &&
        b.owner_handle === me.handle &&
        b.handle !== "guide" &&
        b.handle !== "doc_helper" &&
        b.handle !== "data_helper",
    );
    if (nonGenericOwned) {
      return {
        villager: nonGenericOwned.villager ?? null,
        name: nonGenericOwned.display_name,
      };
    }
    const campSpecialist = (campOverview?.villagers ?? []).find(
      (v) =>
        v.handle !== "guide" &&
        v.handle !== "doc_helper" &&
        v.handle !== "data_helper",
    );
    return {
      villager:
        campSpecialist?.villager ??
        campOverview?.villagers[0]?.villager ??
        null,
      name: campSpecialist?.display_name,
    };
  }, [studioSharePosterPost, availableBots, me, campOverview]);

  // Global Cmd+K / Ctrl+K quick search & universal Escape overlay dismissal
  useEffect(() => {
    const onGlobalKeyDown = (ev: KeyboardEvent): void => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        if (section === "plaza") {
          const plazaInput = document.querySelector<HTMLInputElement>(
            '[data-testid="plaza-search-input"]',
          );
          if (plazaInput) {
            plazaInput.focus();
            plazaInput.select();
            return;
          }
        }
        setSidebarCollapsed(false);
        if (section !== "im") {
          setSection("im");
        }
        if (typeof window !== "undefined" && window.innerWidth <= 768) {
          setMobileImView("threads");
        }
        window.requestAnimationFrame(() => {
          const globalInput = document.querySelector<HTMLInputElement>(
            '[data-testid="global-search-input"]',
          );
          globalInput?.focus();
          globalInput?.select();
        });
        return;
      }

      if (ev.key === "Escape" && !ev.defaultPrevented) {
        if (studioSharePosterOpen) {
          setStudioSharePosterOpen(false);
          setStudioSharePosterPost(null);
          return;
        }
        if (cloudSyncOpen) {
          setCloudSyncOpen(false);
          return;
        }
        if (createCircleModalOpen) {
          setCreateCircleModalOpen(false);
          return;
        }
        if (customizerBotHandle !== null) {
          setCustomizerBotHandle(null);
          return;
        }
        if (goldenModal.kind !== "none") {
          setGoldenModal({ kind: "none" });
          return;
        }
        if (setupWizardOpen) {
          setSetupWizardOpen(false);
          return;
        }
        if (modal.kind !== "none") {
          if (modal.kind !== "register" || me !== null) {
            setModal({ kind: "none" });
          }
          return;
        }
        const onboardingVisible =
          manualFirstRunOpen ||
          (firstRunOpen &&
            onboardingState !== null &&
            !onboardingState.is_all_completed);
        if (onboardingVisible) {
          handleFirstRunSkip();
          return;
        }
        if (campPipOpen) {
          setCampPipOpen(false);
          return;
        }
        if (drawer.kind !== "closed") {
          setDrawer({ kind: "closed" });
        }
      }
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [
    section,
    studioSharePosterOpen,
    cloudSyncOpen,
    createCircleModalOpen,
    customizerBotHandle,
    goldenModal.kind,
    setupWizardOpen,
    modal.kind,
    me,
    manualFirstRunOpen,
    firstRunOpen,
    onboardingState,
    campPipOpen,
    drawer.kind,
    handleFirstRunSkip,
  ]);
  const showcaseThread = useMemo(
    () => threads.find((t) => t.thread_id === SHOWCASE_THREAD_ID) ?? null,
    [threads],
  );
  const showcaseTask = useMemo(
    () =>
      workspaceTasks.find((t) => t.thread_id === SHOWCASE_THREAD_ID) ?? null,
    [workspaceTasks],
  );
  const recentUserTask = useMemo(() => {
    const candidates = workspaceTasks.filter(
      (t) =>
        t.thread_id !== SHOWCASE_THREAD_ID &&
        t.artifacts.length > 0 &&
        Boolean(t.thread_id),
    );
    if (candidates.length === 0) return null;
    return (
      [...candidates].sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at),
      )[0] ?? null
    );
  }, [workspaceTasks]);
  const recentUserThread = useMemo(
    () =>
      recentUserTask?.thread_id
        ? (threads.find((t) => t.thread_id === recentUserTask.thread_id) ?? null)
        : null,
    [threads, recentUserTask],
  );
  const homeDeliverableTask = showcaseTask ?? recentUserTask;
  const homeDeliverableThread = showcaseThread ?? recentUserThread;
  const activeDrawerTask = useMemo(
    () =>
      drawer.kind === "workspace_task"
        ? workspaceTasks.find((t) => t.task_id === drawer.taskId) ?? null
        : null,
    [drawer, workspaceTasks],
  );
  const activeDrawerGroup = useMemo(
    () =>
      drawer.kind === "group"
        ? threads.find((t) => t.thread_id === drawer.threadId) ?? null
        : null,
    [drawer, threads],
  );

  if (bootError) {
    return (
      <div
        style={{
          height: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div style={{ fontSize: "18px", fontWeight: 700 }}>BotCamp 启动遇到问题</div>
        <div style={{ color: "var(--text-secondary)" }}>{bootError}</div>
        <button
          type="button"
          className="bc-btn primary"
          onClick={() => window.location.reload()}
        >
          重试连接
        </button>
      </div>
    );
  }

  const isImSectionActive =
    section === "im" || (section === "camp" && minimalistMode);
  const mobileShellModeClass = isImSectionActive
    ? mobileImView === "chat"
      ? "mobile-im-chat-active"
      : "mobile-im-list-active"
    : "mobile-stage-active";
  const runnerOnlineNow = runnerStatus
    ? runnerStatus.runner_online && !runnerStatus.paused
    : (aiProviders?.runner_online ?? false);
  const localRuntimesNow =
    runnerStatus?.local_oar_runtimes ?? aiProviders?.local_oar_runtimes ?? [];
  const homeNeedsActionCount = pendingTasks.length + matchedScreeningCount;
  const openSetupWizardFresh = (): void => {
    void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
    setSetupWizardOpen(true);
  };
  const openShowcaseDeliverable = (): void => {
    if (homeDeliverableThread) {
      handleSelectThread(homeDeliverableThread.thread_id);
    }
    if (homeDeliverableTask) {
      const firstFilename = homeDeliverableTask.artifacts[0]?.filename;
      setDrawer({
        kind: "workspace_task",
        taskId: homeDeliverableTask.task_id,
        ...(firstFilename ? { initialArtifactFilename: firstFilename } : {}),
      });
      markCoachStep("openedDeliverable");
    } else if (!homeDeliverableThread) {
      showToast("可以直接在首页输入你的第一件事，助手立即为你生成成果卡");
    }
  };
  const jumpToHomeNeedsAction = (): void => {
    const firstPending = pendingTasks[0];
    if (firstPending) {
      if (firstPending.thread_id) {
        handleSelectThread(firstPending.thread_id);
      }
      setDrawer({ kind: "workspace_task", taskId: firstPending.task_id });
      return;
    }
    handleJumpToScreeningCenter();
  };

  const isWorkbenchOpen = drawer.kind === "workspace_task";

  return (
    <StudioTasksContext.Provider value={workspaceTasks}>
    <div
      className={`bc-shell ${mobileShellModeClass} ${minimalistMode ? "bc-minimalist-mode" : ""} ${sidebarCollapsed && section !== "camp" ? "bc-sidebar-collapsed" : ""} ${isWorkbenchOpen ? "bc-shell-workbench-open" : ""}`}
      data-section={section}
      data-workbench-open={isWorkbenchOpen ? "true" : "false"}
      data-im-home={isImSectionActive && imHomeMode ? "true" : "false"}
      data-mobile-im-view={mobileImView}
      data-minimalist-mode={minimalistMode ? "true" : "false"}
      data-reduced-motion={reducedMotionHint || minimalistMode ? "true" : "false"}
    >
      {isOffline ? (
        <div
          className="bc-offline-banner"
          role="status"
          aria-live="polite"
          data-testid="offline-status-badge"
        >
          离线浏览模式 · 网络恢复后自动重连
        </div>
      ) : null}
      {/* Pane 1: Global Navigation Rail (68px desktop / 56px bottom bar <=768px) */}
      <GlobalRail
        section={section}
        onSelectSection={(next) => {
          if (next === "camp" && minimalistMode) {
            return;
          }
          if (
            next !== section ||
            (typeof window !== "undefined" && window.innerWidth <= 900)
          ) {
            setDrawer({ kind: "closed" });
          }
          if (section === "im" && next !== "im" && selectedThreadId) {
            setPreviousThreadId(selectedThreadId);
          }
          if (next === "im") {
            if (isImSectionActive && mobileImView === "chat") {
              setMobileImView("threads");
            } else if (!isImSectionActive) {
              setMobileImView(selectedThreadId ? "chat" : "threads");
            }
          }
          if (
            next === "camp" &&
            section === "camp" &&
            visitingHostHandle !== null
          ) {
            setVisitingHostHandle(null);
          }
          setSection(next);
          if (next === "camp") {
            void refreshCampOverview();
          }
        }}
        totalUnreadCount={totalUnreadCount}
        pendingDecisionCount={pendingTasks.length}
        matchedScreeningCount={matchedScreeningCount}
        campUncollectedCount={studioReviewCount}
        onboardingCompletedCount={onboardingState?.completed_count ?? 0}
        onboardingAllCompleted={onboardingState?.is_all_completed ?? false}
        onOpenGuide={() => handleOpenGuide(1)}
        runnerOnline={
          runnerStatus
            ? runnerStatus.runner_online && !runnerStatus.paused
            : (aiProviders?.runner_online ?? false)
        }
        runnerPaused={runnerStatus?.paused ?? aiProviders?.runner_paused ?? false}
        localRuntimes={
          runnerStatus?.local_oar_runtimes ??
          aiProviders?.local_oar_runtimes ??
          []
        }
        theme={theme}
        onToggleTheme={() =>
          setTheme((prev) => (prev === "night" ? "daylight" : "night"))
        }
        me={me}
        switchableHumans={switchableHumans}
        onSwitchAccount={(acc) => void switchAccountDirect(acc)}
        onOpenRegisterModal={() => setModal({ kind: "register" })}
        onOpenRunnerControl={() => {
          void refreshRunnerStatus();
          setModal({ kind: "runner_control" });
        }}
        onOpenAiEngines={() => {
          setSection("directory");
          setDirectoryTab("ai_engines");
        }}
        onOpenSetupWizard={() => {
          void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
          setSetupWizardOpen(true);
        }}
        onOpenCloudSync={() => setCloudSyncOpen(true)}
        cloudSyncConnected={Boolean(
          apiBaseUrl || cloudSyncStatus?.upstream.configured,
        )}
        onOpenGovernanceExport={() => setModal({ kind: "governance_export" })}
        onOpenSchedulesManager={() =>
          setGoldenModal({
            kind: "manage_schedules",
            availableBots,
            threads,
          })
        }
        onOpenAccountSecurity={() => setModal({ kind: "account_security" })}
        onOpenMyProfile={
          me ? () => setDrawer({ kind: "profile", handle: me.handle }) : undefined
        }
        onOpenStudioSharePoster={
          me ? () => handleOpenStudioSharePoster(null) : undefined
        }
        studioSharePosterVisibleInStage={
          (section === "camp" && !minimalistMode) ||
          (drawer.kind === "profile" &&
            Boolean(me && drawer.handle.toLowerCase() === me.handle.toLowerCase()))
        }
        minimalistMode={minimalistMode}
        reducedMotionHint={reducedMotionHint}
        onToggleMinimalistMode={handleToggleMinimalistMode}
      />

      {/* Pane 2: Dynamic Context Sidebar (hidden on full-screen Camp & Docking Center) */}
      {section !== "camp" && section !== "workspace" ? (
        <ContextSidebar
          section={section}
          me={me}
          threads={threads}
          selectedThreadId={selectedThreadId}
          imFolder={imFolder}
          onSelectImFolder={setImFolder}
          onSelectThread={handleSelectThread}
          typingByThread={typingByThread}
          onOpenNewDirectModal={() => setModal({ kind: "new_direct" })}
          onOpenCreateGroupModal={() => setModal({ kind: "create_group" })}
          onOpenCreateChannelModal={() => setModal({ kind: "create_channel" })}
          pendingTasks={pendingTasks}
          onJumpToPendingTask={(task) => {
            if (task.thread_id) {
              openThreadInChat(task.thread_id);
              setSection("im");
              setMobileImView("chat");
            }
            setDrawer({ kind: "workspace_task", taskId: task.task_id });
          }}
          onJumpToSearchMessage={handleJumpToSearchMessage}
          onJumpToSearchPost={(postId) => {
            setSection("plaza");
            setSelectedCircleId(null);
            setFocusedPlazaPostId(postId);
          }}
          onJumpToSearchArtifact={(taskId, filename) => {
            setSelectedWorkspaceTaskId(taskId);
            setDrawer({
              kind: "workspace_task",
              taskId,
              ...(filename ? { initialArtifactFilename: filename } : {}),
            });
          }}
          socialTab={socialTab}
          onSelectSocialTab={(nextTab) => {
            setSelectedCircleId(null);
            setCircleDetail(null);
            setSocialTab(nextTab);
          }}
          availableTags={availableTags}
          selectedTag={selectedTag}
          onSelectTag={setSelectedTag}
          profiles={profiles}
          onToggleFollow={(h, f) => void handleToggleFollow(h, f)}
          onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
          joinedCircles={joinedCircles}
          discoverCircles={discoverCircles}
          selectedCircleId={selectedCircleId}
          onSelectCircle={handleSelectCircle}
          onJoinCircle={(cid) => void handleJoinCircle(cid)}
          onOpenCreateCircleModal={() => setCreateCircleModalOpen(true)}
          directoryTab={directoryTab}
          onSelectDirectoryTab={setDirectoryTab}
          onOpenBotDirectory={() => {
            setSection("directory");
            setDirectoryTab("bots");
          }}
          workspaceSubTab={workspaceSubTab}
          onSelectWorkspaceSubTab={setWorkspaceSubTab}
          screeningFilter={screeningFilter}
          onSelectScreeningFilter={setScreeningFilter}
          screeningSessions={screeningSessions}
          screeningCounts={screeningCounts}
          onSelectScreeningSession={(session) => {
            setSection("im");
            openThreadInChat(session.thread_id);
            setMobileImView("chat");
          }}
          onJumpToScreeningCenter={handleJumpToScreeningCenter}
          onboardingState={onboardingState}
          workspaceFilter={workspaceFilter}
          onSelectWorkspaceFilter={setWorkspaceFilter}
          workspaceTasks={workspaceTasks}
          selectedWorkspaceTaskId={selectedWorkspaceTaskId}
          onSelectWorkspaceTask={(taskId) => {
            setSelectedWorkspaceTaskId(taskId);
            setDrawer({ kind: "workspace_task", taskId });
          }}
          minimalistMode={minimalistMode}
          draftsByThread={draftsByThread}
          savedThreadId={savedMessagesThread?.thread_id ?? null}
          onJumpToSavedMessages={handleOpenSavedMessages}
          onOpenSetupWizard={() => {
            void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
            setSetupWizardOpen(true);
          }}
          imHomeMode={imHomeMode && isImSectionActive}
          onOpenNewTaskHome={handleOpenNewTaskHome}
          onToggleThreadPrefs={(tid, patch) =>
            void handleToggleThreadPrefs(tid, patch)
          }
        />
      ) : null}

      {/* Pane 3: Fluid Main Stage */}
      {section === "camp" && !minimalistMode ? (
        <Suspense
          fallback={
            <main className="bc-office-stage" data-testid="office-stage">
              <div className="bc-office-empty">正在加载工作室场景…</div>
            </main>
          }
        >
          <OfficeStage
            villagers={campOverview?.villagers ?? []}
            loading={campLoading}
            onRefresh={() => void refreshCampOverview()}
            onSendLiveTask={handleSendLiveTaskFromCamp}
            onChatWithBot={handleChatFromCamp}
            onJumpToThread={handleJumpToThreadFromCamp}
            onOpenSetup={openSetupWizardFresh}
            onOpenStudioSharePoster={
              me ? () => handleOpenStudioSharePoster(null) : undefined
            }
            workspaceTasks={workspaceTasks}
            onExecuteStudioPipeline={handleExecuteStudioPipeline}
            onAcceptTask={(taskId) => {
              markCoachStep("revisedOrAdopted");
              return handleAcceptTask(taskId, true);
            }}
            onApproveTask={(taskId) => handleApproveTask(taskId, true)}
            onSelectTaskVariant={(taskId, variantId) => {
              markCoachStep("revisedOrAdopted");
              return handleSelectTaskVariant(taskId, variantId, true, true);
            }}
            onReviseTask={(taskId, payload) => {
              markCoachStep("revisedOrAdopted");
              return handleReviseTask(taskId, payload);
            }}
            onOpenScheduleFromTaskModal={(targetTask) => {
              markCoachStep("savedHabit");
              setGoldenModal({ kind: "schedule_task", task: targetTask });
            }}
            onOpenPromoteTaskModal={(targetTask) => {
              markCoachStep("savedHabit");
              setGoldenModal({ kind: "promote_task", task: targetTask });
            }}
          />
        </Suspense>
      ) : (section === "im" || (section === "camp" && minimalistMode)) &&
        imHomeMode ? (
        <NewTaskHomeStage
          me={me}
          runnerOnline={runnerOnlineNow}
          localRuntimes={localRuntimesNow}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
          onOpenSetupWizard={openSetupWizardFresh}
          onOpenOnboarding={() => handleOpenGuide(1)}
          onStartTask={handleHomeStartTask}
          showcaseThread={homeDeliverableThread}
          showcaseTask={homeDeliverableTask}
          onOpenShowcaseDeliverable={openShowcaseDeliverable}
          onOpenShowcaseThread={() => {
            if (homeDeliverableThread) {
              handleSelectThread(homeDeliverableThread.thread_id);
            }
          }}
          needsActionCount={homeNeedsActionCount}
          onJumpToNeedsAction={jumpToHomeNeedsAction}
          onMobileBackToThreads={() => setMobileImView("threads")}
          onOpenAccountSwitch={() => setModal({ kind: "register" })}
          savedNotes={savedNotes}
          onOpenSavedMessages={handleOpenSavedMessages}
        />
      ) : section === "im" || (section === "camp" && minimalistMode) ? (
        <ImStage
          me={me}
          thread={selectedThread}
          messages={
            selectedThread ? (messagesByThread[selectedThread.thread_id] ?? []) : []
          }
          activeTypers={
            selectedThread
              ? (typingByThread[selectedThread.thread_id] ??
                selectedThread.active_typers ??
                [])
              : []
          }
          runnerOnline={
            runnerStatus
              ? runnerStatus.runner_online && !runnerStatus.paused
              : (aiProviders?.runner_online ?? false)
          }
          draft={
            selectedThread ? (draftsByThread[selectedThread.thread_id] ?? "") : ""
          }
          onChangeDraft={handleChangeDraft}
          onSendMessage={handleSendMessageOptimistic}
          localOutboundMessages={
            selectedThread
              ? (localOutboundByThread[selectedThread.thread_id] ?? [])
              : []
          }
          onRetryLocalMessage={handleRetryLocalMessage}
          onDismissLocalMessage={(localId) => {
            if (selectedThread) {
              handleDismissLocalMessage(selectedThread.thread_id, localId);
            }
          }}
          stopRequestedTaskIds={stopRequestedTaskIds}
          minimalistMode={minimalistMode}
          onOpenSetupWizard={() => {
            void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
            setSetupWizardOpen(true);
          }}
          onReactMessage={(msgId, emoji) => {
            void platformApi.reactMessage(msgId, emoji).then((res) => {
              if (!selectedThreadId) return;
              setMessagesByThread((prev) => {
                const list = prev[selectedThreadId];
                if (!list) return prev;
                return {
                  ...prev,
                  [selectedThreadId]: list.map((m) =>
                    m.message_id === msgId
                      ? { ...m, reactions: res.reactions }
                      : m,
                  ),
                };
              });
            });
          }}
          onTyping={(tid) => {
            void platformApi.sendTyping(tid, true).catch(() => undefined);
          }}
          onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
          onOpenGroupInfo={(tid) => setDrawer({ kind: "group", threadId: tid })}
          onOpenInviteModal={(tid) =>
            setModal({ kind: "invite_members", threadId: tid })
          }
          onOpenBindProjectDirModal={(targetThread) =>
            setModal({ kind: "bind_project_dir", thread: targetThread })
          }
          onOpenTaskInspector={(taskId, filename) => {
            markCoachStep("openedDeliverable");
            setDrawer({
              kind: "workspace_task",
              taskId,
              ...(filename ? { initialArtifactFilename: filename } : {}),
            });
          }}
          onApproveTask={(taskId) => void handleApproveTask(taskId)}
          onAcceptTask={(taskId) => {
            markCoachStep("revisedOrAdopted");
            void handleAcceptTask(taskId);
          }}
          onSelectTaskVariant={(taskId, variantId) => {
            markCoachStep("revisedOrAdopted");
            return handleSelectTaskVariant(taskId, variantId);
          }}
          onReviseTask={(taskId, payload) => {
            markCoachStep("revisedOrAdopted");
            return handleReviseTask(taskId, payload);
          }}
          onRollbackTask={(taskId, targetRev) =>
          handleRollbackTask(taskId, targetRev)
        }
          onStopTask={(taskId) => void handleStopTask(taskId)}
          onStopMessage={(messageId) => void handleStopMessage(messageId)}
          onHandoffTask={(taskId, reviewerHandle) =>
            handleHandoffTask(taskId, reviewerHandle)
          }
          onOpenPromoteTaskModal={(targetTask) => {
            markCoachStep("savedHabit");
            setGoldenModal({ kind: "promote_task", task: targetTask });
          }}
          onOpenScheduleFromTaskModal={(targetTask) => {
            markCoachStep("savedHabit");
            setGoldenModal({ kind: "schedule_task", task: targetTask });
          }}
          coachBarState={coachBarState}
          onCloseCoachBar={() => setCoachBarState(INACTIVE_COACH_STATE)}
          onReopenOnboarding={() => handleOpenGuide(1)}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
          onOpenTemplateModal={(template) =>
            setGoldenModal({ kind: "instantiate_template", template })
          }
          reusableTemplatesByPostId={reusableTemplatesByPostId}
          onJumpToPlazaPost={() => setSection("plaza")}
          onToggleWorkspaceDrawer={() => {
            if (drawer.kind === "workspace_task") {
              setDrawer({ kind: "closed" });
              return;
            }
            const threadTask =
              workspaceTasks.find((t) => t.thread_id === selectedThreadId) ??
              workspaceTasks[0];
            if (threadTask) {
              setDrawer({ kind: "workspace_task", taskId: threadTask.task_id });
            } else {
              setSection("workspace");
            }
          }}
          onToggleGroupBotMode={(tid, nextMode) =>
            handleToggleGroupBotMode(tid, nextMode)
          }
          onToggleGroupCollabMode={(tid, nextMode) =>
            handleToggleGroupCollabMode(tid, nextMode)
          }
          highlightedMessageId={highlightedMessageId}
          onUploadFile={handleUploadFile}
          onEditMessage={handleEditMessage}
          onRetractMessage={handleRetractMessage}
          onPinMessage={handlePinMessage}
          onCollectMessageToSaved={handleCollectMessageToSaved}
          onNotifyError={(msg) => showToast(msg)}
          onboardingState={onboardingState}
          onRunOnboardingAction={handleRunOnboardingAction}
          onGoAdoptBot={handleGoAdoptBot}
          onGoPublishScreeningPost={handleGoPublishScreeningPost}
          onStartDirectChat={(handle) => void handleStartDirectChat(handle)}
          onTakeoverScreening={handleTakeoverScreening}
          onDeclineScreening={handleDeclineScreening}
          onJumpToScreeningCenter={handleJumpToScreeningCenter}
          campOverview={syncedCampOverview}
          campPipOpen={campPipOpen}
          onToggleCampPip={() => setCampPipOpen((prev) => !prev)}
          onExpandCamp={() => {
            setCampPipOpen(false);
            setSection("camp");
            void refreshCampOverview();
          }}
          onCollectAllCampHarvests={handleCollectAllCampHarvestsFromPip}
          onMobileBackToThreads={() => setMobileImView("threads")}
          onToggleThreadPrefs={(tid, patch) =>
            void handleToggleThreadPrefs(tid, patch)
          }
          onJoinChannel={(tid) => handleJoinChannelThread(tid)}
          savedNotes={savedNotes}
          onOpenSavedMessages={handleOpenSavedMessages}
          previewVariantByTask={previewVariantByTask}
          onPreviewTaskVariant={handlePreviewTaskVariant}
        />
      ) : section === "plaza" ? (
        <PlazaStage
          me={me}
          tab={socialTab}
          onSelectTab={(nextTab) => {
            setSelectedCircleId(null);
            setSocialTab(nextTab);
          }}
          selectedTag={selectedTag}
          selectedCategory={plazaCategory}
          onSelectCategory={(cat) => setPlazaCategory(cat)}
          selectedModality={plazaModality}
          onSelectModality={(mod) => setPlazaModality(mod)}
          posts={feedPosts}
          channels={channelThreads}
          availableBots={availableBots}
          commentsByPost={commentsByPost}
          autoOpenScreeningSignal={autoOpenScreeningSignal}
          onClearTag={() => setSelectedTag(null)}
          onSelectTag={(tag) => setSelectedTag(tag)}
          onPublishPost={async (params) => {
            try {
              const targetCircleId = params.circle_id?.trim() || null;
              const prevCircleSummary = targetCircleId
                ? ([...joinedCircles, ...discoverCircles].find(
                    (c) => c.circle_id === targetCircleId,
                  ) ??
                  (circleDetail?.circle.circle_id === targetCircleId
                    ? circleDetail.circle
                    : null))
                : null;
              const prevActivePairings =
                circleDetail?.circle.circle_id === targetCircleId
                  ? circleDetail.pairings.length
                  : (prevCircleSummary?.active_pairing_count ?? 0);
              const prevViewerPairings =
                prevCircleSummary?.viewer_pairing_count ?? 0;

              const created = await platformApi.createPost(params);
              const targetChannelId = params.channel_thread_id?.trim() || null;
              if (targetChannelId) {
                await platformApi
                  .forwardPost(created.post.post_id, {
                    thread_id: targetChannelId,
                  })
                  .catch(() => undefined);
              }

              const nextCircleDetail = targetCircleId
                ? await platformApi
                    .getCircleDetail(targetCircleId, {
                      modality: circleModalityRef.current,
                      sort: circleSortRef.current,
                    })
                    .catch(() => null)
                : null;
              if (nextCircleDetail && selectedCircleId === targetCircleId) {
                setCircleDetail(nextCircleDetail);
              }

              await Promise.all([
                refreshFeed(),
                refreshCircles(),
                refreshOnboarding(),
                ...(targetChannelId
                  ? [refreshThreads(), refreshMessages(targetChannelId)]
                  : []),
                ...(selectedCircleId && selectedCircleId !== targetCircleId
                  ? [refreshCircleDetail(selectedCircleId)]
                  : []),
              ]);

              const pairingsIncreased = Boolean(
                targetCircleId &&
                  nextCircleDetail &&
                  (nextCircleDetail.pairings.length > prevActivePairings ||
                    nextCircleDetail.circle.viewer_pairing_count >
                      prevViewerPairings ||
                    nextCircleDetail.pairings.some(
                      (p) =>
                        p.post_a.post_id === created.post.post_id ||
                        p.post_b.post_id === created.post.post_id,
                    )),
              );

              if (
                created.post.distribution?.circle_admission ===
                "steward_filtered"
              ) {
                showToast(
                  "该内容未通过圈子过滤规则（疑似低信息量或广告水帖），已被守圈助理拦截",
                );
              } else if (pairingsIncreased && targetCircleId) {
                showToast(
                  "🎉 守圈助理已为你匹配到契合的圈内供需线索，点击查看",
                  {
                    durationMs: 7000,
                    onClick: () => {
                      setSection("plaza");
                      setSelectedCircleId(targetCircleId);
                      setOpenCirclePairingsSignal((n) => n + 1);
                    },
                  },
                );
              } else {
                showToast(
                  params.screening?.enabled
                    ? "✦ 已发布并开启助理自动提取条件与代接初筛"
                    : created.post.circle
                      ? `◎ 已发布至「${created.post.circle.title}」`
                      : "✦ 内容已发布至灵动流",
                );
              }
            } catch (err) {
              showToast(err instanceof Error ? err.message : "发布失败，请稍后重试");
              throw err;
            }
          }}
          onInquirePost={handleInquirePost}
          onJumpToScreeningCenter={handleJumpToScreeningCenter}
          onReactPost={(postId, emoji) => {
            void platformApi
              .reactPost(postId, emoji)
              .then((res) => {
                mapPostAcrossViews(postId, (p) => ({
                  ...p,
                  reactions: res.reactions,
                  total_reactions: res.total_reactions,
                }));
              })
              .catch((err) =>
                showToast(err instanceof Error ? err.message : "点赞失败，请重试"),
              );
          }}
          onBookmarkPost={(postId) => {
            void platformApi
              .bookmarkPost(postId)
              .then((res) => {
                mapPostAcrossViews(postId, (p) => ({
                  ...p,
                  bookmarked_by_me: res.bookmarked,
                }));
                if (res.bookmarked) {
                  handleRecordPostFeedback(postId, "high_value");
                }
                showToast(res.bookmarked ? "已收入收藏夹" : "已取消收藏");
              })
              .catch((err) =>
                showToast(err instanceof Error ? err.message : "收藏操作失败"),
              );
          }}
          onCollectPostToSaved={(postId) => void handleCollectPostToSaved(postId)}
          onToggleFollow={(handle, isFollowing) =>
            void handleToggleFollow(handle, isFollowing)
          }
          onLoadComments={async (postId) => {
            const res = await platformApi.listComments(postId);
            markCommentIdsSeen(
              postId,
              res.items.map((c) => c.comment_id),
            );
            setCommentsByPost((prev) => ({ ...prev, [postId]: res.items }));
            mapPostAcrossViews(postId, (p) => ({
              ...p,
              comment_count: res.items.length,
            }));
          }}
          onCreateComment={async (postId, body, parentCommentId) => {
            const res = await platformApi.createComment(postId, {
              body,
              ...(parentCommentId ? { parent_comment_id: parentCommentId } : {}),
            });
            recordIncomingComment(postId, res.comment, true);
          }}
          onOpenForwardModal={(post) =>
            setModal({ kind: "forward_post", post })
          }
          onOpenTemplateModal={(template) =>
            setGoldenModal({ kind: "instantiate_template", template })
          }
          onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
          onVisitHostCamp={handleVisitHostCamp}
          onOpenSharePoster={(post) => handleOpenStudioSharePoster(post)}
          minimalistMode={minimalistMode}
          savedOnly={plazaSavedOnly}
          onToggleSavedOnly={() => setPlazaSavedOnly((prev) => !prev)}
          canReturnToPreviousThread={Boolean(
            previousThreadId || (!imHomeMode && selectedThreadId),
          )}
          onReturnToPreviousThread={() => {
            const targetId = previousThreadId ?? selectedThreadId;
            setSection("im");
            if (targetId) {
              openThreadInChat(targetId);
              setMobileImView("chat");
            }
          }}
          onRefreshFeed={(action) =>
            refreshFeed(socialTab, selectedTag, plazaCategory, {
              modality: plazaModality,
              action,
            })
          }
          feedRefreshing={feedRefreshing}
          feedHasMore={feedHasMore}
          notifications={feedNotifications}
          onDismissNotification={(milestoneId) =>
            setFeedNotifications((prev) =>
              prev.filter((n) => n.milestone_id !== milestoneId),
            )
          }
          joinedCircles={joinedCircles}
          discoverCircles={discoverCircles}
          selectedCircleId={selectedCircleId}
          circleDetail={circleDetail}
          circleLoading={circleLoading}
          circleModalityFilter={circleModalityFilter}
          onSelectCircleModalityFilter={setCircleModalityFilter}
          circleSort={circleSort}
          onSelectCircleSort={setCircleSort}
          onSelectCircle={handleSelectCircle}
          onJoinCircle={handleJoinCircle}
          onLeaveCircle={handleLeaveCircle}
          onUpdateCircleSteward={handleUpdateCircleSteward}
          onUpdateCircle={handleUpdateCircle}
          onUpdatePost={handleUpdatePost}
          onDeletePost={handleDeletePost}
          focusedPostId={focusedPlazaPostId}
          onClearFocusedPost={() => setFocusedPlazaPostId(null)}
          openPairingsSignal={openCirclePairingsSignal}
          onToggleCircleEssence={handleToggleCircleEssence}
          onConnectCirclePairing={handleConnectCirclePairing}
          onRecordPostFeedback={handleRecordPostFeedback}
          dismissedPostIds={dismissedPostIds}
          onDismissPost={handleDismissPost}
          onSendPostToStudio={handleSendPostToStudio}
          onOpenCreateCircleModal={() => setCreateCircleModalOpen(true)}
          savedNotes={savedNotes}
          onOpenSavedMessages={handleOpenSavedMessages}
        />
      ) : section === "directory" ? (
        <DirectoryStage
          me={me}
          tab={directoryTab}
          onSelectTab={(nextTab) => setDirectoryTab(nextTab)}
          profiles={profiles}
          templates={botTemplates}
          aiProviders={aiProviders}
          onStartDirectChat={(handle) => void handleStartDirectChat(handle)}
          onToggleFollow={(handle, f) => void handleToggleFollow(handle, f)}
          onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
          onCreateBot={async (params) => {
            try {
              const res = await platformApi.createBot(params);
              await Promise.all([
                refreshProfiles(),
                refreshOnboarding(),
                refreshCampOverview(),
              ]);
              showToast(
                `✨ 已免费领养专属助理「${res.bot.display_name}」(@${res.bot.handle})！`,
              );
              await handleStartDirectChat(res.bot.handle);
            } catch (err) {
              showToast(err instanceof Error ? err.message : "领养助理失败");
              throw err;
            }
          }}
          onOpenVillagerCustomizer={(botHandle) => {
            void refreshCampOverview();
            setCustomizerBotHandle(botHandle);
          }}
          onSaveProviderKey={async (providerId, patch) => {
            try {
              await platformApi.updateAiProvider(providerId, patch);
              await refreshAiProviders();
              showToast("🔑 模型密钥配置已安全保存（掩码脱敏回显）");
            } catch (err) {
              showToast(err instanceof Error ? err.message : "保存模型配置失败");
              throw err;
            }
          }}
          onCreateCustomProvider={async (params) => {
            try {
              await platformApi.createAiProvider(params);
              await refreshAiProviders();
              showToast("已新增自定义云端模型接口");
            } catch (err) {
              showToast(err instanceof Error ? err.message : "新增接口失败");
              throw err;
            }
          }}
          onDeleteProvider={async (providerId) => {
            await platformApi.deleteAiProvider(providerId);
            await refreshAiProviders();
            showToast("已删除该模型接口");
          }}
          onTestProvider={(providerId, overrides) =>
            platformApi.testAiProvider(providerId, overrides)
          }
          onTestBot={(handle) => platformApi.testBot(handle)}
          onDeleteBot={handleDeleteCustomBot}
          onOpenRunnerControl={() => {
            void refreshRunnerStatus();
            setModal({ kind: "runner_control" });
          }}
          onOpenSetupWizard={() => {
            void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
            setSetupWizardOpen(true);
          }}
          minimalistMode={minimalistMode}
        />
      ) : (
        <WorkspaceStage
          me={me}
          subTab={workspaceSubTab}
          onSelectSubTab={setWorkspaceSubTab}
          screeningFilter={screeningFilter}
          onSelectScreeningFilter={setScreeningFilter}
          screeningSessions={screeningSessions}
          screeningCounts={screeningCounts}
          onTakeoverScreening={handleTakeoverScreening}
          onDeclineScreening={handleDeclineScreening}
          onCoachScreeningBot={handleCoachScreeningBot}
          onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
          tasks={workspaceTasks}
          selectedTaskId={selectedWorkspaceTaskId}
          onInspectTask={(taskId, filename) => {
            setSelectedWorkspaceTaskId(taskId);
            setDrawer({
              kind: "workspace_task",
              taskId,
              ...(filename ? { initialArtifactFilename: filename } : {}),
            });
          }}
          onApproveTask={(taskId) => void handleApproveTask(taskId)}
          onAcceptTask={(taskId) => void handleAcceptTask(taskId)}
          onReviseTask={(taskId, payload) => handleReviseTask(taskId, payload)}
          onRollbackTask={(taskId, targetRev) =>
          handleRollbackTask(taskId, targetRev)
        }
          onStopTask={(taskId) => void handleStopTask(taskId)}
          onHandoffTask={(taskId, reviewerHandle) =>
            handleHandoffTask(taskId, reviewerHandle)
          }
          onPublishTaskToFeed={(taskId) => void handlePublishTaskToFeed(taskId)}
          onOpenPromoteTaskModal={(targetTask) =>
            setGoldenModal({ kind: "promote_task", task: targetTask })
          }
          onOpenScheduleFromTaskModal={(targetTask) =>
            setGoldenModal({ kind: "schedule_task", task: targetTask })
          }
          onOpenSchedulesManager={() =>
            setGoldenModal({
              kind: "manage_schedules",
              availableBots,
              threads,
            })
          }
          onJumpToThread={(threadId) => {
            openThreadInChat(threadId);
            setSection("im");
            setMobileImView("chat");
          }}
          campOverview={syncedCampOverview}
          campPipOpen={campPipOpen}
          onToggleCampPip={() => setCampPipOpen((prev) => !prev)}
          onExpandCamp={() => {
            setCampPipOpen(false);
            setSection("camp");
            void refreshCampOverview();
          }}
          onCollectAllCampHarvests={handleCollectAllCampHarvestsFromPip}
          minimalistMode={minimalistMode}
          runnerOnline={
            runnerStatus
              ? runnerStatus.runner_online && !runnerStatus.paused
              : (aiProviders?.runner_online ?? false)
          }
          stopRequestedTaskIds={stopRequestedTaskIds}
          onNotifyToast={(msg) => showToast(msg)}
        />
      )}

      {/* Pane 4: On-Demand Slide-Over Inspector Drawer (400px) */}
      <InspectorDrawer
        state={drawer}
        me={me}
        profileDetail={profileDetail}
        profileLoading={profileLoading}
        groupThread={activeDrawerGroup}
        task={activeDrawerTask}
        onClose={() => setDrawer({ kind: "closed" })}
        onOpenProfile={(handle) => setDrawer({ kind: "profile", handle })}
        onStartDirectChat={(handle) => void handleStartDirectChat(handle)}
        onToggleFollow={(handle, f) => void handleToggleFollow(handle, f)}
        onOpenInviteModal={(tid) =>
          setModal({ kind: "invite_members", threadId: tid })
        }
        onOpenBindProjectDirModal={(targetThread) =>
          setModal({ kind: "bind_project_dir", thread: targetThread })
        }
        onInsertBotCommand={(botHandle, cmd) => {
          void handleStartDirectChat(botHandle).then(() => {
            const target = threads.find(
              (t) =>
                t.thread_kind === "direct" && t.peer_actor?.handle === botHandle,
            );
            if (target) {
              handleChangeDraft(target.thread_id, `${cmd} `);
            }
          });
        }}
        onApproveTask={(taskId) => void handleApproveTask(taskId)}
        onAcceptTask={(taskId) => {
          markCoachStep("revisedOrAdopted");
          void handleAcceptTask(taskId);
        }}
        onSelectTaskVariant={(taskId, variantId) => {
          markCoachStep("revisedOrAdopted");
          return handleSelectTaskVariant(taskId, variantId);
        }}
        onReviseTask={(taskId, payload) => {
          markCoachStep("revisedOrAdopted");
          return handleReviseTask(taskId, payload);
        }}
        onRollbackTask={(taskId, targetRev) =>
          handleRollbackTask(taskId, targetRev)
        }
        onReopenTask={(taskId) => handleReopenTask(taskId)}
        onStopTask={(taskId) => void handleStopTask(taskId)}
        onHandoffTask={(taskId, reviewerHandle) =>
          handleHandoffTask(taskId, reviewerHandle)
        }
        onPublishTaskToFeed={(taskId) => void handlePublishTaskToFeed(taskId)}
        onOpenPromoteTaskModal={(targetTask) => {
          markCoachStep("savedHabit");
          setGoldenModal({ kind: "promote_task", task: targetTask });
        }}
        onOpenScheduleFromTaskModal={(targetTask) => {
          markCoachStep("savedHabit");
          setGoldenModal({ kind: "schedule_task", task: targetTask });
        }}
        onTestBot={(handle) => platformApi.testBot(handle)}
        availableBots={availableBots}
        onUpdateMyGatekeeper={handleUpdateMyGatekeeper}
        onInquireProfile={handleInquireProfile}
        onOpenVillagerCustomizer={(botHandle) => {
          void refreshCampOverview();
          setCustomizerBotHandle(botHandle);
        }}
        onVisitHostCamp={handleVisitHostCamp}
        onOpenStudioSharePoster={
          me ? () => handleOpenStudioSharePoster(null) : undefined
        }
        isBlockedByMe={
          drawer.kind === "profile"
            ? blockedHandles.has(drawer.handle.toLowerCase()) ||
              Boolean(profileDetail?.blocked_by_me)
            : false
        }
        onToggleBlock={handleToggleBlockActor}
        onDeleteBot={handleDeleteCustomBot}
        minimalistMode={minimalistMode}
        previewVariantId={
          activeDrawerTask
            ? (previewVariantByTask[activeDrawerTask.task_id] ?? null)
            : null
        }
        onPreviewTaskVariant={handlePreviewTaskVariant}
      />

      {/* Cozy Camp Villager Customizer Workshop Modal */}
      <VillagerCustomizerModal
        open={customizerBotHandle !== null}
        initialBotHandle={customizerBotHandle}
        villagers={campOverview?.villagers ?? []}
        catalog={campOverview?.catalog ?? null}
        onClose={() => setCustomizerBotHandle(null)}
        onSaved={(handle, villager) => {
          void Promise.all([refreshCampOverview(), refreshProfiles()]);
          if (drawer.kind === "profile" && drawer.handle === handle) {
            void platformApi
              .getProfile(handle)
              .then((detail) => setProfileDetail(detail))
              .catch(() => undefined);
          }
          showToast(
            `已保存专家形象配置 · ${formatSpecialistArchetypeLabel(villager)}`,
          );
        }}
      />

      {/* Modals */}
      <Modals
        modal={modal}
        me={me}
        profiles={profiles}
        threads={threads}
        onClose={() => setModal({ kind: "none" })}
        onRegister={handleRegisterAccount}
        onPasswordLogin={handlePasswordLogin}
        onStartDirectChat={handleStartDirectChat}
        onCreateGroup={async (params) => {
          const res = await platformApi.createGroupThread(params);
          await refreshThreads();
          setSection("im");
          openThreadInChat(res.thread.thread_id);
          setMobileImView("chat");
          await refreshMessages(res.thread.thread_id);
          showToast(`👥 已创建人机协作群「${res.thread.title}」`);
        }}
        onCreateChannel={async (params) => {
          const res = await platformApi.createChannelThread(params);
          await refreshThreads();
          setSection("im");
          openThreadInChat(res.thread.thread_id);
          setMobileImView("chat");
          showToast(`📢 已创建公开频道「${res.thread.title}」`);
        }}
        onInviteMembers={async (threadId, handles) => {
          await platformApi.addMembers(threadId, handles);
          await Promise.all([refreshThreads(), refreshMessages(threadId)]);
          showToast(`已邀请 ${handles.map((h) => `@${h}`).join("、")} 加入群聊`);
        }}
        onForwardPost={async ({ postId, threadId, commentBody }) => {
          const res = await platformApi.forwardPost(postId, {
            thread_id: threadId,
            comment_body: commentBody,
          });
          await Promise.all([refreshThreads(), refreshFeed()]);
          setSection("im");
          openThreadInChat(res.thread_id);
          setMobileImView("chat");
          await refreshMessages(res.thread_id);
          showToast("↗ 已转发至聊天，正在跳转实时查看回复！");
        }}
        onSaveProjectDir={handleSaveProjectDir}
        runnerStatus={runnerStatus}
        onRefreshRunnerStatus={refreshRunnerStatus}
        onControlRunner={handleControlRunner}
        onOpenAiEngines={() => {
          setSection("directory");
          setDirectoryTab("ai_engines");
        }}
        onOpenSetupWizard={() => {
          void Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
          setSetupWizardOpen(true);
        }}
        onOpenGovernanceExport={() => setModal({ kind: "governance_export" })}
        onChangePassword={handleChangePassword}
        onLogout={handleLogoutCurrentDevice}
        onLogoutAllDevices={handleLogoutAllDevices}
      />

      {/* v1.6 True 3-Step First-Time Interactive Onboarding */}
      <FirstRunOnboardingModal
        open={
          manualFirstRunOpen ||
          (firstRunOpen &&
            onboardingState !== null &&
            !onboardingState.is_all_completed)
        }
        initialStep={firstRunStep}
        hasShowcase={Boolean(
          showcaseThread && showcaseThread.thread_id === SHOWCASE_THREAD_ID,
        )}
        runnerOnline={runnerOnlineNow}
        localRuntimes={localRuntimesNow}
        onSkip={handleFirstRunSkip}
        onOpenSetupWizard={openSetupWizardFresh}
        onViewShowcase={handleFirstRunViewShowcase}
        onSubmitTask={handleFirstRunSubmitTask}
      />

      {/* BC07 Deterministic Skippable Resumable Setup Checklist Modal */}
      <DeterministicSetupModal
        open={setupWizardOpen}
        runnerStatus={runnerStatus}
        aiProviders={aiProviders}
        availableBots={availableBots}
        onClose={() => setSetupWizardOpen(false)}
        onSkipToReadingAndChat={() => {
          setSetupWizardOpen(false);
          if (section === "directory" || section === "camp") {
            setSection("im");
          }
          showToast(
            "已跳过设置向导，现在即可直接阅读、聊天与收藏；随时可在左侧栏重新打开恢复进度",
          );
        }}
        onRefreshStatus={async () => {
          await Promise.all([refreshRunnerStatus(), refreshAiProviders()]);
        }}
        onControlRunner={handleControlRunner}
        onOpenAiEngines={() => {
          setSection("directory");
          setDirectoryTab("ai_engines");
        }}
        onLaunchFirstVerificationTask={(botHandle, prompt) => {
          void handleLaunchFirstVerificationTask(botHandle, prompt);
        }}
      />

      {/* v1.4 Three Golden Paths Modals: Promote Task, Zero-Token Schedule & Sanitized Template */}
      <GoldenPathModals
        state={goldenModal}
        onClose={() => setGoldenModal({ kind: "none" })}
        onTaskPromoted={async (res, mode) => {
          setGoldenModal({ kind: "none" });
          await Promise.all([
            refreshProfiles(),
            refreshOnboarding(),
            refreshCampOverview(),
          ]);
          showToast(
            res.summary_zh ||
              (mode === "create_bot"
                ? `✨ 已保存为独立小助理「${res.bot.display_name}」（提炼 ${String(res.extracted_rules_count)} 条经验）！`
                : `✨ 已将 ${String(res.extracted_rules_count)} 条修改经验记入 @${res.bot.handle}！`),
          );
        }}
        onScheduleDataChanged={async () => {
          await Promise.all([refreshWorkspace(), refreshThreads()]);
          if (selectedThreadId) {
            await refreshMessages(selectedThreadId);
          }
        }}
        onScheduleActivated={async (schedule) => {
          await refreshWorkspace();
          showToast(`⏰ 定时任务「${schedule.title}」已正式开启！`);
        }}
        onTemplateInstantiated={async (res) => {
          setGoldenModal({ kind: "none" });
          setSection("im");
          openThreadInChat(res.thread_id);
          setMobileImView("chat");
          await Promise.all([
            refreshThreads(),
            refreshMessages(res.thread_id),
            refreshWorkspace(),
            refreshFeed(),
          ]);
          showToast(
            `✨ 已使用你自己的身份与额度生成专属版本「${res.task.title}」！`,
          );
        }}
        onNotifyError={(msg) => showToast(msg)}
      />

      <CreateCircleModal
        open={createCircleModalOpen}
        onClose={() => setCreateCircleModalOpen(false)}
        onCreateCircle={handleCreateCircle}
      />

      <CloudSyncModal
        open={cloudSyncOpen}
        currentHandle={me?.handle ?? null}
        apiBaseUrl={apiBaseUrl}
        onClose={() => setCloudSyncOpen(false)}
        onStatusChange={(next) => setCloudSyncStatus(next)}
        onSynced={async () => {
          await Promise.all([
            refreshThreads(),
            refreshProfiles(),
            refreshFeed(),
            refreshCircles(),
            refreshWorkspace(),
            refreshCampOverview(),
          ]);
        }}
        onDirectServerChange={handleDirectServerChange}
      />

      <CampSharePosterModal
        open={studioSharePosterOpen}
        post={studioSharePosterPost}
        hostActor={studioSharePosterPost ? studioSharePosterPost.author : me}
        guardianVillager={studioPosterGuardian.villager}
        guardianName={studioPosterGuardian.name}
        onClose={() => {
          setStudioSharePosterOpen(false);
          setStudioSharePosterPost(null);
        }}
        onToast={(msg) => showToast(msg)}
      />

      {toast ? (
        <div
          className={`bc-toast ${toastClickable ? "bc-toast-clickable" : ""}`}
          role="status"
          data-testid="app-toast"
          onClick={
            toastClickable
              ? () => {
                  const fn = toastClickRef.current;
                  toastClickRef.current = null;
                  setToastClickable(false);
                  setToast(null);
                  fn?.();
                }
              : undefined
          }
        >
          <span className="bc-toast-body">{toast}</span>
          <button
            type="button"
            className="bc-toast-close"
            data-testid="toast-close-btn"
            aria-label="关闭提示"
            onClick={(e) => {
              e.stopPropagation();
              if (toastTimerRef.current !== null) {
                window.clearTimeout(toastTimerRef.current);
                toastTimerRef.current = null;
              }
              toastClickRef.current = null;
              setToastClickable(false);
              setToast(null);
            }}
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
    </StudioTasksContext.Provider>
  );
}
