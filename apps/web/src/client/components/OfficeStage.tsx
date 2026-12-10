import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  FileText,
  Maximize2,
  MessageSquare,
  Moon,
  Plus,
  Sparkles,
  Sun,
  Sunrise,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createOfficeAudio, type OfficeAudioEngine } from "../office/office-audio.js";
import {
  OFFICE_AMBIENCE_KEY,
  OFFICE_INBOX_KEY,
  OFFICE_RELAYS_KEY,
  OFFICE_SOUND_KEY,
  addRelayLink,
  buildPipelineNodes,
  createInboxCard,
  deriveDeskBubble,
  deriveOfficeState,
  evaluateRelaySynergy,
  evaluateTaskMatch,
  formatPercent,
  isInboxCard,
  isRelayLink,
  isReviewTask,
  isWorkingTask,
  loadJsonList,
  pickAutoAssignDesk,
  pickCompareDesks,
  pruneRelayLinks,
  removeRelayLink,
  resolveRelayChain,
  sameHandle,
  saveJsonList,
  type DeskStatus,
  type InboxCard,
  type OfficeAmbience,
  type OfficeDesk,
  type RelayLink,
  type SessionStorageLike,
  type StudioPipelineExecutionRequest,
  type StudioPipelineExecutionResult,
} from "../office/office-model.js";
import {
  createOfficeRenderer,
  type OfficeRenderer,
} from "../office/office-renderer.js";
import {
  STATUS_SCREEN,
  createOfficeWorld,
  type OfficeWorld,
  type PickTarget,
} from "../office/office-scene.js";
import { createOfficeTextures, type OfficeTexturePack } from "../office/office-textures.js";
import type {
  CampVillagerOverviewItem,
  ReviseTaskInput,
  WorkspaceTask,
} from "../types.js";
import { formatShortTime } from "../utils.js";
import { ArtifactAnnotatableViewer } from "./ArtifactAnnotatableViewer.js";
import { VillagerSprite } from "./VillagerSprite.js";

export interface OfficeStageProps {
  readonly villagers: readonly CampVillagerOverviewItem[];
  readonly workspaceTasks: readonly WorkspaceTask[];
  readonly viewerHandle?: string | null;
  readonly loading?: boolean;
  readonly onRefresh: () => void;
  readonly onSendLiveTask: (
    botHandle: string,
    text: string,
  ) => Promise<WorkspaceTask | null>;
  readonly onExecuteStudioPipeline: (
    req: StudioPipelineExecutionRequest,
  ) => Promise<StudioPipelineExecutionResult | null>;
  readonly onAcceptTask: (taskId: string) => Promise<void> | void;
  readonly onApproveTask: (taskId: string) => Promise<void> | void;
  readonly onSelectTaskVariant: (
    taskId: string,
    variantId: string,
  ) => Promise<void> | void;
  readonly onReviseTask: (taskId: string, payload: ReviseTaskInput) => Promise<void>;
  readonly onChatWithBot: (botHandle: string, threadId?: string | null) => void;
  readonly onJumpToThread: (threadId: string, taskId?: string) => void;
  readonly onOpenScheduleFromTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenPromoteTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenSetup?: () => void;
  readonly onOpenStudioSharePoster?: (() => void) | undefined;
}

const STATUS_TEXT: Readonly<Record<DeskStatus, string>> = {
  idle: "空闲",
  working: "工作中",
  needs_you: "等你盖章",
};

const AMBIENCE_OPTIONS: readonly {
  readonly id: OfficeAmbience;
  readonly label: string;
}[] = [
  { id: "morning", label: "晨光" },
  { id: "dusk", label: "暖暮" },
  { id: "night", label: "深夜" },
];

const BINDER_ACCENTS = [
  "#C8644B",
  "#3F7D7A",
  "#D49A4A",
  "#4D688A",
  "#6B7F58",
  "#8A5A72",
] as const;

const HINT_DONE_KEY = "bc_office_hint_done_v1";

function getSession(): SessionStorageLike | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function loadAmbience(session: SessionStorageLike | null): OfficeAmbience {
  const raw = session?.getItem(OFFICE_AMBIENCE_KEY);
  if (raw === "morning" || raw === "dusk" || raw === "night") return raw;
  return "dusk";
}

type PanelState =
  | { readonly kind: "none" }
  | { readonly kind: "review"; readonly taskId: string | null }
  | { readonly kind: "archive"; readonly taskId: string | null };

interface DragState {
  readonly kind: "card" | "relay";
  readonly cardId?: string;
  readonly fromHandle?: string;
  readonly startX: number;
  readonly startY: number;
  x: number;
  y: number;
  moved: boolean;
}

type StampFeedback = "approved" | "revised" | null;

export function OfficeStage(props: OfficeStageProps) {
  const {
    villagers,
    workspaceTasks,
    viewerHandle = null,
    loading = false,
    onSendLiveTask,
    onExecuteStudioPipeline,
    onAcceptTask,
    onApproveTask,
    onSelectTaskVariant,
    onReviseTask,
    onChatWithBot,
    onJumpToThread,
    onOpenScheduleFromTaskModal,
    onOpenPromoteTaskModal,
    onOpenSetup,
    onOpenStudioSharePoster,
  } = props;

  const session = useMemo(getSession, []);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<OfficeRenderer | null>(null);
  const audioRef = useRef<OfficeAudioEngine | null>(null);
  const mountedRef = useRef<boolean>(true);
  const timersRef = useRef<Set<number>>(new Set());
  const pendingTimersRef = useRef<Map<string, number>>(new Map());
  const inFlightTaskRef = useRef<string | null>(null);
  const activePanelTaskIdRef = useRef<string | null>(null);

  const scheduleTimer = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  const clearTrackedTimer = useCallback((id: number | null | undefined) => {
    if (id != null) {
      window.clearTimeout(id);
      timersRef.current.delete(id);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current.clear();
      pendingTimersRef.current.clear();
    };
  }, []);

  const [anchors, setAnchors] = useState<ReadonlyMap<string, { x: number; y: number }>>(new Map());
  const [webglFailed, setWebglFailed] = useState(false);
  const [ambience, setAmbience] = useState<OfficeAmbience>(() => loadAmbience(session));
  const [soundEnabled, setSoundEnabled] = useState<boolean>(
    () => session?.getItem(OFFICE_SOUND_KEY) !== "0",
  );
  const [inbox, setInbox] = useState<InboxCard[]>(() =>
    loadJsonList(session, OFFICE_INBOX_KEY, isInboxCard),
  );
  const [relays, setRelays] = useState<RelayLink[]>(() =>
    loadJsonList(session, OFFICE_RELAYS_KEY, isRelayLink),
  );
  const [selectedDesk, setSelectedDesk] = useState<string | null>(null);
  const [hoveredDesk, setHoveredDesk] = useState<string | null>(null);
  const [focusedView, setFocusedView] = useState<boolean>(false);
  const [panel, setPanel] = useState<PanelState>({ kind: "none" });
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerText, setComposerText] = useState("");
  const [deskDraft, setDeskDraft] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<PickTarget | null>(null);
  const [pendingDesks, setPendingDesks] = useState<ReadonlySet<string>>(new Set());
  const [compareCard, setCompareCard] = useState<InboxCard | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [previewVariantId, setPreviewVariantId] = useState<string | null>(null);
  const [stampFeedback, setStampFeedback] = useState<StampFeedback>(null);
  const [bubbleTick, setBubbleTick] = useState(0);
  const [hintDone, setHintDone] = useState<boolean>(
    () => session?.getItem(HINT_DONE_KEY) === "1",
  );

  const office = useMemo(
    () => deriveOfficeState(villagers, workspaceTasks, Date.now(), viewerHandle),
    [villagers, workspaceTasks, viewerHandle],
  );

  const desks: OfficeDesk[] = useMemo(
    () =>
      office.desks.map((d) =>
        pendingDesks.has(d.handle.toLowerCase()) && d.status !== "working"
          ? { ...d, status: "working" as const }
          : d,
      ),
    [office.desks, pendingDesks],
  );
  const deskByHandle = useMemo(() => {
    const m = new Map<string, OfficeDesk>();
    for (const d of desks) m.set(d.handle.toLowerCase(), d);
    return m;
  }, [desks]);

  const showToast = useCallback(
    (msg: string) => {
      setToast(msg);
      scheduleTimer(() => {
        if (mountedRef.current) setToast((cur) => (cur === msg ? null : cur));
      }, 3400);
    },
    [scheduleTimer],
  );

  useEffect(() => saveJsonList(session, OFFICE_INBOX_KEY, inbox), [session, inbox]);
  useEffect(() => saveJsonList(session, OFFICE_RELAYS_KEY, relays), [session, relays]);
  useEffect(() => {
    session?.setItem(OFFICE_AMBIENCE_KEY, ambience);
    const r = rendererRef.current;
    if (r) {
      r.world.setAmbience(ambience);
      r.invalidate();
    }
  }, [session, ambience]);

  useEffect(() => {
    session?.setItem(OFFICE_SOUND_KEY, soundEnabled ? "1" : "0");
    audioRef.current?.setEnabled(soundEnabled);
  }, [session, soundEnabled]);

  // Gentle ambient speech bubble rotation every 6.5s so the studio feels alive
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setBubbleTick((n) => n + 1);
    }, 6500);
    return () => window.clearInterval(id);
  }, []);

  // Drop relays that point at desks that no longer exist (skip while loading / empty to preserve reload)
  useEffect(() => {
    if (loading || office.desks.length === 0) return;
    const handles = office.desks.map((d) => d.handle);
    setRelays((cur) => {
      const next = pruneRelayLinks(cur, handles);
      return next.length === cur.length ? cur : next;
    });
  }, [loading, office.desks]);

  // Esc key smoothly resets camera focus and closes popovers & review/bookshelf side panel
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setSelectedDesk(null);
        setComposerOpen(false);
        setCompareCard(null);
        setPanel({ kind: "none" });
        setFocusedView(false);
        rendererRef.current?.world.focusTarget(null);
        rendererRef.current?.invalidate();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── Scene & Audio lifecycle ──────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const audio = createOfficeAudio(soundEnabled);
    audioRef.current = audio;

    let textures: OfficeTexturePack | null = null;
    let world: OfficeWorld | null = null;
    let r: OfficeRenderer | null = null;
    try {
      textures = createOfficeTextures();
      world = createOfficeWorld({
        textures,
        livingEnabled: true,
        initialAmbience: ambience,
      });
      r = createOfficeRenderer(
        canvas,
        container,
        world,
        (w, h) => {
          if (r) setAnchors(r.world.anchors(w, h));
        },
        textures,
      );
      rendererRef.current = r;
    } catch {
      world?.dispose();
      textures?.dispose();
      setWebglFailed(true);
    }
    return () => {
      rendererRef.current = null;
      audioRef.current = null;
      audio.dispose();
      r?.dispose();
    };
  }, []);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.world.setDesks(
      desks.map((d) => ({
        handle: d.handle,
        status: d.status,
        appearance: {
          archetype: d.profile.archetype,
          garmentColor: d.profile.garmentColor,
          accentColor: d.profile.accentColor,
          skinColor: d.profile.skinColor,
          hairColor: d.profile.hairColor,
          hairStyle: d.profile.hairStyle,
          hat: d.villager.villager.hat,
        },
      })),
    );
    r.world.setMeetingRoomVisible(office.meetingRoomUnlocked);
    r.world.setCounts({
      inbox: inbox.length,
      review: office.reviewQueue.length,
      shipped: office.metrics.shippedTotal,
    });
    r.world.setRelays(relays);
    r.invalidate();
  }, [
    desks,
    office.meetingRoomUnlocked,
    office.reviewQueue.length,
    office.metrics.shippedTotal,
    inbox.length,
    relays,
  ]);

  // Real transitions animate couriers walking to executive review desk or bookshelf
  const prevStatusRef = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const prev = prevStatusRef.current;
    const next = new Map<string, string>();
    for (const t of workspaceTasks) {
      const bucket = isReviewTask(t) ? "review" : t.status === "accepted" ? "archive" : "work";
      next.set(t.task_id, bucket);
      const before = prev?.get(t.task_id);
      if (!prev || before === bucket) continue;
      const r = rendererRef.current;
      if (!r) continue;
      const targetDesk = deskByHandle.get(t.assigned_bot.handle.toLowerCase());
      if (bucket === "review" && targetDesk) {
        r.world.sendCourier(`desk:${targetDesk.handle}`, "review");
      } else if (bucket === "archive" && before === "review") {
        r.world.sendCourier("review", "archive");
      }
      r.invalidate();
    }
    prevStatusRef.current = next;
  }, [workspaceTasks, deskByHandle]);

  useEffect(() => {
    setPendingDesks((cur) => {
      if (cur.size === 0) return cur;
      const remaining = new Set(cur);
      for (const d of office.desks) {
        if (d.status === "working") {
          const key = d.handle.toLowerCase();
          remaining.delete(key);
          const tid = pendingTimersRef.current.get(key);
          if (tid != null) {
            clearTrackedTimer(tid);
            pendingTimersRef.current.delete(key);
          }
        }
      }
      return remaining.size === cur.size ? cur : remaining;
    });
  }, [office.desks, clearTrackedTimer]);

  // ── Camera & Helpers ─────────────────────────────────────────────────────
  const resetOverview = useCallback(() => {
    setSelectedDesk(null);
    setFocusedView(false);
    rendererRef.current?.world.focusTarget(null);
    rendererRef.current?.invalidate();
  }, []);

  const openSidePanel = useCallback(
    (next: PanelState) => {
      resetOverview();
      setComposerOpen(false);
      setCompareCard(null);
      setPanel(next);
    },
    [resetOverview],
  );

  const focusDesk = useCallback((handle: string) => {
    setPanel({ kind: "none" });
    setSelectedDesk(handle);
    setFocusedView(true);
    setDeskDraft("");
    setComposerOpen(false);
    audioRef.current?.playDeskSelect();
    rendererRef.current?.world.focusTarget(`desk:${handle}`);
    rendererRef.current?.invalidate();
  }, []);

  const localPoint = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: clientX - rect.left, y: clientY - rect.top, w: rect.width, h: rect.height };
  };

  const pickAt = (clientX: number, clientY: number): PickTarget | null => {
    const r = rendererRef.current;
    const p = localPoint(clientX, clientY);
    if (!r || !p || p.w <= 0 || p.h <= 0) return null;
    return r.world.pick((p.x / p.w) * 2 - 1, -(p.y / p.h) * 2 + 1);
  };

  const markHintDone = () => {
    if (!hintDone) {
      setHintDone(true);
      session?.setItem(HINT_DONE_KEY, "1");
    }
  };

  const connectPneumaticRelay = (fromHandle: string, toHandle: string): void => {
    const next = addRelayLink(relays, fromHandle, toHandle);
    const accepted = next.some(
      (l) => sameHandle(l.from, fromHandle) && sameHandle(l.to, toHandle),
    );
    if (!accepted) {
      showToast("不能形成循环气动接力");
      return;
    }
    setRelays(next);
    markHintDone();
    // Fire an immediate pneumatic test capsule along the new brass tube!
    const r = rendererRef.current;
    if (r) {
      r.world.setRelays(next);
      r.world.sendPneumaticCapsule(fromHandle, toHandle);
      r.invalidate();
    }
    audioRef.current?.playPneumaticWhoosh();
    const chain = resolveRelayChain(next, fromHandle);
    const synergy = evaluateRelaySynergy(chain, desks);
    const a = deskByHandle.get(fromHandle.toLowerCase())?.displayName ?? fromHandle;
    const b = deskByHandle.get(toHandle.toLowerCase())?.displayName ?? toHandle;
    showToast(
      synergy
        ? `气动管已连通：${a} → ${b}（⚡ ${synergy.label}）`
        : `气动管已连通：${a} 做完自动传给 ${b}`,
    );
  };

  const dispatchTo = async (text: string, handle: string): Promise<void> => {
    const trimmed = text.trim();
    if (!trimmed) return;
    markHintDone();
    const chain = resolveRelayChain(relays, handle).filter((h) =>
      deskByHandle.has(h.toLowerCase()),
    );
    const names = chain.map((h) => deskByHandle.get(h.toLowerCase())?.displayName ?? h);
    const first = chain[0] ?? handle;
    const firstKey = first.toLowerCase();
    const firstDesk = deskByHandle.get(firstKey);
    const match = firstDesk ? evaluateTaskMatch(trimmed, firstDesk) : null;
    audioRef.current?.playDispatchChime(match?.score ?? 82);

    const clearPending = (handles: readonly string[]) => {
      for (const h of handles) {
        const key = h.toLowerCase();
        const tid = pendingTimersRef.current.get(key);
        if (tid != null) {
          clearTrackedTimer(tid);
          pendingTimersRef.current.delete(key);
        }
      }
      if (!mountedRef.current) return;
      setPendingDesks((cur) => {
        const next = new Set(cur);
        for (const h of handles) next.delete(h.toLowerCase());
        return next;
      });
    };

    const priorTimer = pendingTimersRef.current.get(firstKey);
    if (priorTimer != null) {
      clearTrackedTimer(priorTimer);
      pendingTimersRef.current.delete(firstKey);
    }
    setPendingDesks((cur) => new Set([...cur, firstKey]));
    try {
      if (chain.length >= 2) {
        const synergy = evaluateRelaySynergy(chain, desks);
        showToast(
          synergy
            ? `⚡ ${synergy.label}：${names.join(" → ")} 接力推进`
            : `已交给 ${names.join(" → ")}，气动管道接力完成`,
        );
        let lastStep = 0;
        await onExecuteStudioPipeline({
          goalText: trimmed,
          nodes: buildPipelineNodes(chain, desks),
          onStageProgress: (u) => {
            const r = rendererRef.current;
            if (u.activeStepIndex > lastStep && r) {
              const from = chain[u.activeStepIndex - 1];
              const to = chain[u.activeStepIndex];
              if (from && to) {
                r.world.sendPneumaticCapsule(from, to);
                r.world.sendCourier(`desk:${from}`, `desk:${to}`);
                audioRef.current?.playPneumaticWhoosh();
              }
              r.invalidate();
              if (to && mountedRef.current) {
                setPendingDesks((cur) => new Set([...cur, to.toLowerCase()]));
              }
            }
            lastStep = Math.max(lastStep, u.activeStepIndex);
          },
        });
        clearPending(chain);
      } else {
        showToast(
          match && match.tier === "best"
            ? `已派发给 ${names[0] ?? handle}（${String(match.score)}% 专长契合）`
            : `已交给 ${names[0] ?? handle}`,
        );
        const created = await onSendLiveTask(first, trimmed);
        if (!created) {
          clearPending([first]);
          if (mountedRef.current) {
            showToast(`${names[0] ?? handle} 在对话里回复了你`);
          }
        } else if (!isWorkingTask(created)) {
          clearPending([first]);
        } else {
          const timerId = scheduleTimer(() => {
            if (pendingTimersRef.current.get(firstKey) === timerId) {
              pendingTimersRef.current.delete(firstKey);
              clearPending([first]);
            }
          }, 90_000);
          pendingTimersRef.current.set(firstKey, timerId);
        }
      }
    } catch (err) {
      clearPending(chain);
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : "派发失败，请重试");
      }
    }
  };

  const dispatchCard = (card: InboxCard, handle: string) => {
    setInbox((cur) => cur.filter((c) => c.id !== card.id));
    void dispatchTo(card.text, handle);
  };

  const runCompare = async (card: InboxCard) => {
    const pair = pickCompareDesks(desks);
    setCompareCard(null);
    if (pair.length < 2) return;
    setInbox((cur) => cur.filter((c) => c.id !== card.id));
    markHintDone();
    audioRef.current?.playDispatchChime(94);
    const handles = pair.map((d) => d.handle);
    const handleKeys = handles.map((h) => h.toLowerCase());
    setPendingDesks((cur) => new Set([...cur, ...handleKeys]));
    showToast(`${pair.map((d) => d.displayName).join(" 与 ")} 进会议室各出方案，等你拍板`);
    try {
      await onExecuteStudioPipeline({
        goalText: card.text,
        nodes: buildPipelineNodes(handles, desks),
        preferCompareTwo: true,
      });
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : "派发失败，请重试");
      }
    } finally {
      if (mountedRef.current) {
        setPendingDesks((cur) => {
          const next = new Set(cur);
          for (const h of handleKeys) next.delete(h);
          return next;
        });
      }
    }
  };

  // ── Canvas pointer: hover look-up, click to zoom-focus, drag desk->desk for tube ─
  const onCanvasPointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    const target = pickAt(ev.clientX, ev.clientY);
    if (target?.kind === "desk") {
      setDrag({
        kind: "relay",
        fromHandle: target.handle,
        startX: ev.clientX,
        startY: ev.clientY,
        x: ev.clientX,
        y: ev.clientY,
        moved: false,
      });
      (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
      return;
    }
    if (focusedView) {
      resetOverview();
    } else {
      setSelectedDesk(null);
    }
    setComposerOpen(false);
    if (target?.kind === "inbox") {
      setComposerOpen(true);
    } else if (target?.kind === "review") {
      audioRef.current?.playDeskSelect();
      openSidePanel({ kind: "review", taskId: null });
    } else if (target?.kind === "archive") {
      audioRef.current?.playDeskSelect();
      openSidePanel({ kind: "archive", taskId: null });
    } else if (target?.kind === "meeting") {
      showToast("把任务卡拖进玻璃会议室：两位专家各出一版方案对比");
    }
  };

  const onPointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) {
      const hover = pickAt(ev.clientX, ev.clientY);
      const nextDesk = hover?.kind === "desk" ? hover.handle : null;
      if ((nextDesk?.toLowerCase() ?? null) !== (hoveredDesk?.toLowerCase() ?? null)) {
        setHoveredDesk(nextDesk);
        rendererRef.current?.world.setHoveredTarget(hover);
        rendererRef.current?.invalidate();
      }
      return;
    }
    const moved =
      drag.moved || Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) > 8;
    setDrag({ ...drag, x: ev.clientX, y: ev.clientY, moved });
    if (moved) {
      const hit = pickAt(ev.clientX, ev.clientY);
      setDropTarget(hit);
      rendererRef.current?.world.setHoveredTarget(hit);
      rendererRef.current?.invalidate();
    }
  };

  const onPointerUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const target = pickAt(ev.clientX, ev.clientY);
    setDrag(null);
    setDropTarget(null);
    if (drag.kind === "relay" && drag.fromHandle) {
      if (!drag.moved) {
        if (selectedDesk && sameHandle(selectedDesk, drag.fromHandle)) {
          resetOverview();
        } else {
          focusDesk(drag.fromHandle);
        }
        return;
      }
      if (target?.kind === "desk" && !sameHandle(target.handle, drag.fromHandle)) {
        connectPneumaticRelay(drag.fromHandle, target.handle);
      }
      return;
    }
    if (drag.kind === "card" && drag.cardId) {
      const card = inbox.find((c) => c.id === drag.cardId);
      if (!card || !drag.moved) return;
      if (target?.kind === "desk") {
        dispatchCard(card, target.handle);
      } else if (target?.kind === "meeting") {
        setCompareCard(card);
      }
    }
  };

  const onCardPointerDown = (ev: ReactPointerEvent<HTMLDivElement>, card: InboxCard) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    setSelectedDesk(null);
    audioRef.current?.playPaperPickup();
    setDrag({
      kind: "card",
      cardId: card.id,
      startX: ev.clientX,
      startY: ev.clientY,
      x: ev.clientX,
      y: ev.clientY,
      moved: false,
    });
    containerRef.current?.setPointerCapture(ev.pointerId);
  };

  // ── Composer & desk popover submit ───────────────────────────────────────
  const submitComposer = (ev: FormEvent) => {
    ev.preventDefault();
    const text = composerText.trim();
    if (!text) return;
    audioRef.current?.playPaperPickup();
    setInbox((cur) => [...cur, createInboxCard(text)]);
    setComposerText("");
    setComposerOpen(false);
  };

  const submitDeskTask = (ev: FormEvent) => {
    ev.preventDefault();
    if (!selectedDesk || !deskDraft.trim()) return;
    const text = deskDraft;
    setDeskDraft("");
    resetOverview();
    void dispatchTo(text, selectedDesk);
  };

  // ── Review & Portfolio Wall data ─────────────────────────────────────────
  const panelList = panel.kind === "archive" ? office.archive : office.reviewQueue;
  const panelTask: WorkspaceTask | null =
    panel.kind === "none"
      ? null
      : (panelList.find((t) => t.task_id === panel.taskId) ??
        workspaceTasks.find((t) => t.task_id === panel.taskId) ??
        panelList[0] ??
        null);

  activePanelTaskIdRef.current = panelTask?.task_id ?? null;

  useEffect(() => {
    setPreviewVariantId(null);
    setStampFeedback(null);
  }, [panelTask?.task_id]);

  const variants = panelTask?.variant_candidates ?? [];
  const activeVariant =
    variants.length >= 2
      ? (variants.find((v) => v.variant_id === (previewVariantId ?? panelTask?.selected_variant_id)) ??
        variants[0] ??
        null)
      : null;
  const artifact = panelTask?.artifacts[0] ?? null;
  const doc = activeVariant
    ? {
        filename: activeVariant.filename,
        language: activeVariant.language,
        content: activeVariant.content,
        diff: null as string | null,
        prev: null as string | null,
      }
    : artifact
      ? {
          filename: artifact.filename,
          language: artifact.language,
          content: artifact.content,
          diff: artifact.unified_diff,
          prev: panelTask?.previous_artifacts?.[0]?.content ?? artifact.base_content,
        }
      : null;

  const acceptPanelTask = async () => {
    if (!panelTask) return;
    const targetTaskId = panelTask.task_id;
    const targetStatus = panelTask.status;
    const chosenVariant = activeVariant;
    if (inFlightTaskRef.current === targetTaskId) return;
    inFlightTaskRef.current = targetTaskId;
    setBusyTaskId(targetTaskId);
    try {
      if (chosenVariant) {
        // Backend select-variant accepts the task (accept = true); do not call onAcceptTask again.
        await onSelectTaskVariant(targetTaskId, chosenVariant.variant_id);
      } else if (targetStatus === "waiting_approval") {
        await onApproveTask(targetTaskId);
      } else {
        await onAcceptTask(targetTaskId);
      }
      if (!mountedRef.current) return;
      // Only show rubber-stamp ink impression AFTER server returns 2xx success!
      setStampFeedback("approved");
      audioRef.current?.playStampApprove();
      showToast("已盖章批准，精装归档至作品书架");
      await new Promise<void>((resolve) => {
        scheduleTimer(resolve, 420);
      });
    } catch (err) {
      if (mountedRef.current) {
        setStampFeedback(null);
        showToast(err instanceof Error ? err.message : "盖章归档失败，请重试");
      }
    } finally {
      if (inFlightTaskRef.current === targetTaskId) {
        inFlightTaskRef.current = null;
      }
      if (mountedRef.current) {
        setBusyTaskId((cur) => (cur === targetTaskId ? null : cur));
        scheduleTimer(() => {
          if (mountedRef.current && activePanelTaskIdRef.current === targetTaskId) {
            setStampFeedback(null);
          }
        }, 350);
      }
    }
  };

  // ── Derived overlays ─────────────────────────────────────────────────────
  const selected = selectedDesk ? (deskByHandle.get(selectedDesk.toLowerCase()) ?? null) : null;
  const selectedAnchor = selected ? anchors.get(`desk:${selected.handle}`) : undefined;
  const selectedChain = selected ? resolveRelayChain(relays, selected.handle) : [];
  const selectedNext = selectedChain[1]
    ? deskByHandle.get(selectedChain[1].toLowerCase())
    : undefined;
  const selectedSynergy = selected ? evaluateRelaySynergy(selectedChain, desks) : null;
  const inboxAnchor = anchors.get("inbox");
  const containerW = containerRef.current?.clientWidth ?? 1200;
  const containerH = containerRef.current?.clientHeight ?? 700;
  const [deskPopHeight, setDeskPopHeight] = useState(296);

  const measureDeskPopoverRef = (el: HTMLDivElement | null): void => {
    if (!el) return;
    const h = el.offsetHeight;
    if (h > 0 && Math.abs(h - deskPopHeight) > 2) {
      setDeskPopHeight(h);
    }
  };

  const clampFloatingPopoverTop = (
    desiredTop: number,
    estimatedHeight: number,
  ): number => {
    const maxCardH = Math.max(120, containerH - 24);
    const effectiveH = Math.min(estimatedHeight, maxCardH);
    return Math.max(
      12,
      Math.min(desiredTop, Math.max(12, containerH - effectiveH - 12)),
    );
  };

  const isDropHover = (key: string) => {
    if (!drag?.moved || !dropTarget) return false;
    if (dropTarget.kind === "desk") {
      return key.toLowerCase() === `desk:${dropTarget.handle}`.toLowerCase();
    }
    return key === dropTarget.kind;
  };

  const relayFrom =
    drag?.kind === "relay" && drag.moved && drag.fromHandle
      ? anchors.get(`deskfoot:${drag.fromHandle}`)
      : undefined;
  const relayPt = drag ? localPoint(drag.x, drag.y) : null;
  const dragCard =
    drag?.kind === "card" && drag.moved ? inbox.find((c) => c.id === drag.cardId) : undefined;
  const matchQueryText = dragCard?.text ?? (composerOpen ? composerText : "");

  // Pick up to 2 desks to display calm editorial speech bubbles (working desks first, else 1 rotating idle colleague)
  const bubbleHandles = useMemo(() => {
    if (selectedDesk || drag?.moved) return new Set<string>();
    const working = desks.filter((d) => d.status === "working").slice(0, 2);
    if (working.length > 0) return new Set(working.map((d) => d.handle.toLowerCase()));
    if (desks.length === 0) return new Set<string>();
    const chosen = desks[bubbleTick % desks.length];
    return chosen ? new Set([chosen.handle.toLowerCase()]) : new Set<string>();
  }, [desks, bubbleTick, selectedDesk, drag?.moved]);

  // If hovering a desk that heads a relay chain while dragging a card, preview synergy!
  const dropSynergy = useMemo(() => {
    if (!dragCard || dropTarget?.kind !== "desk") return null;
    const chain = resolveRelayChain(relays, dropTarget.handle);
    return evaluateRelaySynergy(chain, desks);
  }, [dragCard, dropTarget, relays, desks]);

  return (
    <main
      className={`bc-office-stage ambience-${ambience}`}
      data-testid="office-stage"
      data-ambience={ambience}
    >
      <header className="bc-office-topbar">
        <div className="bc-office-title">
          <span>工作室</span>
          <span className="bc-office-sub-pill">Loft</span>
        </div>
        <div className="bc-office-metrics" data-testid="office-metrics">
          <span className="bc-office-metric">
            <b>{office.metrics.inProgress}</b> 进行中
          </span>
          <span className="bc-office-dot-sep" />
          <button
            type="button"
            className={`bc-office-metric link ${office.metrics.needsYou > 0 ? "attn" : ""}`}
            data-testid="office-metric-review"
            onClick={() => openSidePanel({ kind: "review", taskId: null })}
          >
            <b>{office.metrics.needsYou}</b> 待你审阅
          </button>
          <span className="bc-office-dot-sep" />
          <button
            type="button"
            className="bc-office-metric link"
            data-testid="office-metric-shipped"
            onClick={() => openSidePanel({ kind: "archive", taskId: null })}
          >
            <b>{office.metrics.shippedThisWeek}</b> 本周交付
          </button>
        </div>

        <div className="bc-office-top-tools">
          <div className="bc-office-ambience-seg" role="group" aria-label="光影氛围">
            {AMBIENCE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={ambience === opt.id ? "on" : ""}
                data-testid={`office-ambience-${opt.id}`}
                onClick={() => {
                  setAmbience(opt.id);
                  audioRef.current?.playDeskSelect();
                }}
                title={`${opt.label}氛围`}
              >
                {opt.id === "morning" ? (
                  <Sun size={12} />
                ) : opt.id === "dusk" ? (
                  <Sunrise size={12} />
                ) : (
                  <Moon size={12} />
                )}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="bc-office-icon-btn"
            data-testid="office-sound-toggle"
            onClick={() => setSoundEnabled((v) => !v)}
            title={soundEnabled ? "关闭拟音" : "开启拟音"}
            aria-label={soundEnabled ? "关闭拟音" : "开启拟音"}
          >
            {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>

          {focusedView ? (
            <button
              type="button"
              className="bc-office-icon-btn wide"
              data-testid="office-overview-btn"
              onClick={resetOverview}
              title="返回全景"
            >
              <Maximize2 size={13} />
              <span>全景</span>
            </button>
          ) : null}

          {onOpenStudioSharePoster ? (
            <button
              type="button"
              className="bc-office-icon-btn wide"
              data-testid="open-studio-share-poster-btn"
              onClick={() => {
                resetOverview();
                onOpenStudioSharePoster();
              }}
              title="生成并分享工作室邀请名片"
              aria-label="分享工作室名片"
            >
              <span>📤 分享名片</span>
            </button>
          ) : null}

          <button
            type="button"
            className="bc-office-primary"
            data-testid="office-new-task-btn"
            onClick={() => {
              resetOverview();
              setComposerOpen((v) => !v);
            }}
          >
            <Plus size={14} />
            <span>新任务</span>
          </button>
        </div>
      </header>

      <div
        ref={containerRef}
        className={`bc-office-viewport ${drag?.moved ? "dragging" : ""}`}
        data-testid="office-viewport"
        onPointerDown={onCanvasPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          setDrag(null);
          setDropTarget(null);
          setHoveredDesk(null);
          rendererRef.current?.world.setHoveredTarget(null);
          rendererRef.current?.invalidate();
        }}
        onPointerLeave={() => {
          if (!drag) {
            setHoveredDesk(null);
            rendererRef.current?.world.setHoveredTarget(null);
            rendererRef.current?.invalidate();
          }
        }}
      >
        <canvas ref={canvasRef} className="bc-office-canvas" data-testid="office-canvas" />

        {webglFailed ? (
          <div className="bc-office-empty">当前浏览器无法显示办公室场景，可在消息页继续派发与审阅任务。</div>
        ) : null}

        {/* Zone labels */}
        {(["review", "archive", "meeting"] as const).map((key) => {
          const a = anchors.get(key);
          if (!a || (key === "meeting" && !office.meetingRoomUnlocked)) return null;
          const label =
            key === "review"
              ? `你的审阅台${office.metrics.needsYou > 0 ? ` · ${String(office.metrics.needsYou)}` : ""}`
              : key === "archive"
                ? `作品书架 · ${String(office.metrics.shippedTotal)}`
                : "玻璃会议室";
          return (
            <div
              key={key}
              className={`bc-office-zone-label ${key} ${isDropHover(key) ? "drop" : ""} ${key === "review" && office.metrics.needsYou > 0 ? "attn" : ""}`}
              style={{ left: a.x, top: a.y }}
            >
              {label}
            </div>
          );
        })}

        {/* Desk name plates + Dispatch live match badges */}
        {desks.map((d) => {
          const foot = anchors.get(`deskfoot:${d.handle}`);
          if (!foot) return null;
          const match = matchQueryText.trim() ? evaluateTaskMatch(matchQueryText, d) : null;
          const headAnchor = anchors.get(`desk:${d.handle}`);
          const showBubble = headAnchor && bubbleHandles.has(d.handle.toLowerCase());
          const hasOutgoingTube = relays.some((l) => sameHandle(l.from, d.handle));
          return (
            <div key={d.handle}>
              {showBubble ? (
                <div
                  className={`bc-office-bubble ${d.status}`}
                  style={{ left: headAnchor.x, top: headAnchor.y - 26 }}
                  data-testid={`office-bubble-${d.handle}`}
                >
                  {deriveDeskBubble(d, bubbleTick)}
                </div>
              ) : null}
              <div
                className={`bc-office-desk-plate ${d.status} ${selectedDesk && sameHandle(selectedDesk, d.handle) ? "selected" : ""} ${hoveredDesk && sameHandle(hoveredDesk, d.handle) ? "hovered" : ""} ${isDropHover(`desk:${d.handle}`) ? "drop" : ""}`}
                style={{ left: foot.x, top: foot.y }}
                data-testid={`office-desk-${d.handle}`}
                title={`${d.displayName} · ${d.profile.archetypeLabel} · ${STATUS_TEXT[d.status]}`}
              >
                <span className="bc-office-role-swatch" style={{ background: d.profile.accentColor }} />
                <span className="bc-office-status-dot" style={{ background: STATUS_SCREEN[d.status] }} />
                <span className="name">{d.displayName}</span>
                {match ? (
                  <span className={`bc-office-match-chip ${match.tier}`}>
                    {match.score}%
                  </span>
                ) : (
                  <>
                    {d.reviewCount > 0 ? (
                      <span className="status attn">{d.reviewCount} 待审</span>
                    ) : null}
                    {hasOutgoingTube ? (
                      <span className="status relay">气动接力</span>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          );
        })}

        {/* Inbox cards */}
        {inboxAnchor ? (
          <div
            className={`bc-office-inbox ${isDropHover("inbox") ? "drop" : ""}`}
            style={{ left: inboxAnchor.x, top: inboxAnchor.y }}
            data-testid="office-inbox"
          >
            <div className="bc-office-zone-label static">收件台</div>
            {inbox.length === 0 ? (
              <button
                type="button"
                className="bc-office-inbox-empty"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setComposerOpen(true)}
              >
                写下一件事，拖给助手
              </button>
            ) : (
              inbox.slice(0, 4).map((card) => (
                <div
                  key={card.id}
                  className={`bc-office-card ${drag?.cardId === card.id && drag.moved ? "lifting" : ""}`}
                  onPointerDown={(e) => onCardPointerDown(e, card)}
                  data-testid="office-inbox-card"
                  title="拖到任意工位派发（会实时显示专长匹配度）"
                >
                  <span className="text">{card.text}</span>
                  <button
                    type="button"
                    className="auto"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      const d = pickAutoAssignDesk(desks, card.text);
                      if (d) {
                        dispatchCard(card, d.handle);
                      } else {
                        showToast("请先连接一位助手，再指派任务");
                      }
                    }}
                  >
                    最佳指派
                  </button>
                </div>
              ))
            )}
            {inbox.length > 4 ? <div className="bc-office-more">还有 {inbox.length - 4} 张</div> : null}
          </div>
        ) : null}

        {/* Composer */}
        {composerOpen && inboxAnchor ? (
          <form
            className="bc-office-pop composer"
            style={{
              left: Math.max(12, Math.min(inboxAnchor.x - 40, Math.max(12, containerW - 348))),
              top: clampFloatingPopoverTop(inboxAnchor.y + 34, 230),
              maxHeight: "min(calc(100dvh - 96px), calc(100% - 24px))",
              overflowY: "auto",
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onSubmit={submitComposer}
            data-testid="office-composer"
          >
            <div className="bc-office-pop-title">新任务卡片</div>
            <textarea
              autoFocus
              rows={3}
              value={composerText}
              placeholder="想交给团队做什么？例如：对比竞品痛点，写一页客户能看懂的产品方案"
              onChange={(e) => setComposerText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) submitComposer(e);
              }}
              data-testid="office-composer-input"
            />
            {composerText.trim() && desks.length > 0 ? (
              (() => {
                const best = pickAutoAssignDesk(desks, composerText);
                const m = best ? evaluateTaskMatch(composerText, best) : null;
                return best && m ? (
                  <div className="bc-office-match-banner">
                    <Sparkles size={12} />
                    <span>
                      推荐给 <b>{best.displayName}</b>（{m.score}% · {m.reason}）
                    </span>
                  </div>
                ) : null;
              })()
            ) : null}
            <div className="bc-office-pop-actions">
              <button type="button" className="ghost" onClick={() => setComposerOpen(false)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={!composerText.trim()}>
                放进收件台
              </button>
            </div>
          </form>
        ) : null}

        {/* Desk focused studio card */}
        {selected && selectedAnchor ? (
          <div
            ref={measureDeskPopoverRef}
            className="bc-office-pop desk"
            style={{
              left: Math.max(
                14,
                Math.min(selectedAnchor.x + 28, Math.max(14, containerW - 332)),
              ),
              top: clampFloatingPopoverTop(selectedAnchor.y - 165, deskPopHeight),
              maxHeight: "min(calc(100dvh - 96px), calc(100% - 24px))",
              overflowY: "auto",
            }}
            onPointerDown={(e) => e.stopPropagation()}
            data-testid="office-desk-popover"
          >
            <div className="bc-office-pop-head">
              <span className="avatar">
                <VillagerSprite
                  spec={selected.villager.villager}
                  profile={selected.profile}
                  size={40}
                  showEmote={false}
                />
              </span>
              <div className="who">
                <div className="name">{selected.displayName}</div>
                <div className="role">
                  {selected.profile.archetypeLabel} · {selected.profile.deskPropHint}
                </div>
              </div>
              <button
                type="button"
                className="close"
                onClick={resetOverview}
                aria-label="关闭"
              >
                <X size={14} />
              </button>
            </div>
            <div className={`bc-office-pop-status ${selected.status}`}>
              {selected.status === "working"
                ? `正在做：${selected.currentTask?.title ?? "刚收到的任务"}`
                : selected.status === "needs_you"
                  ? `有 ${String(selected.reviewCount)} 项成果已在审阅台等你盖章`
                  : `空闲 · ${deriveDeskBubble(selected, bubbleTick)}`}
            </div>
            <form className="bc-office-pop-form" onSubmit={submitDeskTask}>
              <input
                value={deskDraft}
                onChange={(e) => setDeskDraft(e.target.value)}
                placeholder={`直接给 ${selected.displayName} 派活或交办…`}
                data-testid="office-desk-task-input"
              />
              <button type="submit" disabled={!deskDraft.trim()} aria-label="派发">
                <ArrowRight size={14} />
              </button>
            </form>
            {selectedNext ? (
              <div className="bc-office-pop-relay">
                <div className="relay-meta">
                  <span>
                    气动管 → <b>{selectedNext.displayName}</b>
                  </span>
                  {selectedSynergy ? (
                    <span
                      className="synergy-pill"
                      style={{
                        borderColor: selectedSynergy.accent,
                        color: selectedSynergy.accent,
                        backgroundColor: selectedSynergy.bg,
                      }}
                    >
                      ⚡ {selectedSynergy.label}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => setRelays((cur) => removeRelayLink(cur, selected.handle))}
                >
                  断开
                </button>
              </div>
            ) : desks.length >= 2 ? (
              <div className="bc-office-pop-relay-add">
                <span>气动管接力：</span>
                <select
                  aria-label="选择接力助手"
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      connectPneumaticRelay(selected.handle, e.target.value);
                      e.target.value = "";
                    }
                  }}
                >
                  <option value="">拖到另一工位或直接选…</option>
                  {desks
                    .filter((other) => !sameHandle(other.handle, selected.handle))
                    .map((other) => (
                      <option key={other.handle} value={other.handle}>
                        → {other.displayName}（{other.profile.archetypeLabel}）
                      </option>
                    ))}
                </select>
              </div>
            ) : null}
            <div className="bc-office-pop-actions">
              {selected.reviewCount > 0 || selected.latestDeliverable ? (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    const t =
                      office.reviewQueue.find((x) =>
                        sameHandle(x.assigned_bot.handle, selected.handle),
                      ) ?? selected.latestDeliverable;
                    setPanel({
                      kind: t && isReviewTask(t) ? "review" : "archive",
                      taskId: t?.task_id ?? null,
                    });
                    resetOverview();
                  }}
                >
                  <FileText size={13} />
                  <span>审阅成果</span>
                </button>
              ) : null}
              <button
                type="button"
                className="ghost"
                onClick={() => onChatWithBot(selected.handle, selected.villager.activity.active_thread_id)}
              >
                <MessageSquare size={13} />
                <span>进入完整对话</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Meeting room confirm */}
        {compareCard && anchors.get("meeting") ? (
          <div
            className="bc-office-pop compare"
            style={{
              left: Math.max(
                16,
                Math.min((anchors.get("meeting")?.x ?? 160) - 140, Math.max(16, containerW - 332)),
              ),
              top: clampFloatingPopoverTop((anchors.get("meeting")?.y ?? 100) + 22, 180),
              maxHeight: "min(calc(100dvh - 96px), calc(100% - 24px))",
              overflowY: "auto",
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="bc-office-pop-title">玻璃会议室 · 双方案比稿</div>
            <div className="bc-office-pop-tip">
              {pickCompareDesks(desks).map((d) => d.displayName).join(" 和 ")} 各出一版方案，完成后在审阅台直接对比盖章。会使用两份额度。
            </div>
            <div className="bc-office-pop-actions">
              <button type="button" className="ghost" onClick={() => setCompareCard(null)}>
                取消
              </button>
              <button type="button" className="primary" onClick={() => void runCompare(compareCard)}>
                开始比稿
              </button>
            </div>
          </div>
        ) : null}

        {/* Drag visuals */}
        {relayFrom && relayPt ? (
          <svg className="bc-office-relay-drag" width="100%" height="100%">
            <line x1={relayFrom.x} y1={relayFrom.y} x2={relayPt.x} y2={relayPt.y} />
            <circle cx={relayPt.x} cy={relayPt.y} r={6} />
          </svg>
        ) : null}
        {dragCard && relayPt ? (
          <div className="bc-office-card ghost" style={{ left: relayPt.x, top: relayPt.y }}>
            <span className="text">{dragCard.text}</span>
            {dropSynergy ? (
              <span className="ghost-synergy">⚡ {dropSynergy.label}</span>
            ) : null}
          </div>
        ) : null}

        {/* Empty team */}
        {!loading && desks.length === 0 ? (
          <div className="bc-office-empty">
            <div>还没有助手。连接第一位助手后，这里会出现你的第一张专属工位。</div>
            {onOpenSetup ? (
              <button type="button" className="primary" onClick={onOpenSetup}>
                连接助手
              </button>
            ) : null}
          </div>
        ) : null}

        {!hintDone && desks.length > 0 ? (
          <div className="bc-office-hint" data-testid="office-hint">
            拖任务卡看专长匹配 · 拖工位架气动管道 · 点击助手推近工位直接派活
          </div>
        ) : null}

        {toast ? <div className="bc-office-toast">{toast}</div> : null}
      </div>

      {/* Papers, Please Physical Stamp Review & Portfolio Shelf Panel */}
      {panel.kind !== "none" ? (
        <aside className="bc-office-panel" data-testid="office-review-panel">
          <div className="bc-office-panel-head">
            <div className="tabs">
              <button
                type="button"
                className={panel.kind === "review" ? "on" : ""}
                onClick={() => setPanel({ kind: "review", taskId: null })}
              >
                待你盖章 {office.reviewQueue.length}
              </button>
              <button
                type="button"
                className={panel.kind === "archive" ? "on" : ""}
                onClick={() => setPanel({ kind: "archive", taskId: null })}
              >
                <BookOpen size={13} />
                <span>作品书架 {office.archive.length}</span>
              </button>
            </div>
            <button
              type="button"
              className="close"
              onClick={() => setPanel({ kind: "none" })}
              aria-label="关闭"
            >
              <X size={15} />
            </button>
          </div>

          {panel.kind === "archive" ? (
            <div className="bc-office-panel-stat">
              本周交付 <b>{office.metrics.shippedThisWeek}</b> · 一次通过率{" "}
              <b>{formatPercent(office.metrics.firstPassRate)}</b> · 约省{" "}
              <b>{office.metrics.estimatedMinutesSaved}</b> 分钟（估算）
            </div>
          ) : null}

          {panelList.length > 1 ? (
            <div className={`bc-office-panel-list ${panel.kind === "archive" ? "shelf" : ""}`}>
              {panelList.map((t, idx) => (
                <button
                  key={t.task_id}
                  type="button"
                  className={t.task_id === panelTask?.task_id ? "on" : ""}
                  onClick={() => setPanel({ kind: panel.kind, taskId: t.task_id })}
                >
                  {panel.kind === "archive" ? (
                    <span
                      className="spine"
                      style={{ background: BINDER_ACCENTS[idx % BINDER_ACCENTS.length] }}
                    />
                  ) : null}
                  <span className="info">
                    <span className="t">{t.title}</span>
                    <span className="m">
                      {t.assigned_bot.display_name} · {formatShortTime(t.updated_at)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {panelTask ? (
            <div className="bc-office-panel-body">
              <div className="bc-office-dossier-banner">
                <span className="serial">
                  DOC-{panelTask.task_id.slice(-4).toUpperCase()}
                </span>
                <span className="author">
                  {panelTask.assigned_bot.display_name} · {panelTask.status_label_zh}
                  {panelTask.revision > 1 ? ` · 第 ${String(panelTask.revision)} 版` : ""}
                </span>
                {stampFeedback ? (
                  <div
                    className={`bc-office-stamp-seal ${stampFeedback}`}
                    data-testid="office-stamp-seal"
                  >
                    <span className="seal-main">
                      {stampFeedback === "approved" ? "已批准 · 准予交付" : "退回修订"}
                    </span>
                    <span className="seal-sub">
                      {stampFeedback === "approved" ? "APPROVED · ARCHIVED" : "REVISION REQUESTED"}
                    </span>
                  </div>
                ) : null}
              </div>
              <div className="bc-office-panel-title">{panelTask.title}</div>
              {panelTask.pending_decision_summary ? (
                <div className="bc-office-panel-decision">{panelTask.pending_decision_summary}</div>
              ) : null}

              {variants.length >= 2 ? (
                <div className="bc-office-variants">
                  {variants.map((v) => (
                    <button
                      key={v.variant_id}
                      type="button"
                      className={activeVariant?.variant_id === v.variant_id ? "on" : ""}
                      onClick={() => setPreviewVariantId(v.variant_id)}
                    >
                      {v.label} · {v.author_display_name}
                    </button>
                  ))}
                </div>
              ) : null}

              {isReviewTask(panelTask) ? (
                <div className="bc-office-panel-actions">
                  <button
                    type="button"
                    className="primary stamp-btn"
                    disabled={busyTaskId === panelTask.task_id}
                    onClick={() => void acceptPanelTask()}
                    data-testid="office-accept-btn"
                  >
                    <Check size={14} />
                    <span>{activeVariant ? "盖章采用这一版" : "盖章批准归档"}</span>
                  </button>
                  <span className="hint">退回修订：在下方文档选中一段写批注即可</span>
                </div>
              ) : panelTask.status === "accepted" ? (
                <div className="bc-office-panel-actions">
                  {onOpenPromoteTaskModal ? (
                    <button type="button" className="ghost" onClick={() => onOpenPromoteTaskModal(panelTask)}>
                      以后交给它
                    </button>
                  ) : null}
                  {onOpenScheduleFromTaskModal ? (
                    <button type="button" className="ghost" onClick={() => onOpenScheduleFromTaskModal(panelTask)}>
                      <Clock size={13} />
                      <span>设为定时任务</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              {doc ? (
                <div className={`bc-office-paper ${stampFeedback ? `stamped-${stampFeedback}` : ""}`}>
                  <ArtifactAnnotatableViewer
                    filename={doc.filename}
                    language={doc.language}
                    content={doc.content}
                    previousContent={doc.prev}
                    unifiedDiff={doc.diff}
                    revisionNumber={panelTask.revision}
                    busy={busyTaskId === panelTask.task_id}
                    onSubmitAnnotations={async (annotations, summaryNote) => {
                      const targetTaskId = panelTask.task_id;
                      const targetBotHandle = panelTask.assigned_bot.handle;
                      if (inFlightTaskRef.current === targetTaskId) return;
                      inFlightTaskRef.current = targetTaskId;
                      setBusyTaskId(targetTaskId);
                      try {
                        await onReviseTask(targetTaskId, {
                          annotations,
                          ...(summaryNote ? { feedback: summaryNote } : {}),
                        });
                        if (mountedRef.current) {
                          setStampFeedback("revised");
                          audioRef.current?.playStampRevise();
                          showToast("已盖修订章，文件夹送回工位返工");
                          const r = rendererRef.current;
                          const desk = deskByHandle.get(targetBotHandle.toLowerCase());
                          if (r && desk) {
                            r.world.sendCourier("review", `desk:${desk.handle}`);
                            r.invalidate();
                          }
                          await new Promise<void>((resolve) => {
                            scheduleTimer(resolve, 360);
                          });
                        }
                      } catch (err) {
                        if (mountedRef.current) {
                          setStampFeedback(null);
                          showToast(err instanceof Error ? err.message : "提交批注修订失败，请重试");
                        }
                      } finally {
                        if (inFlightTaskRef.current === targetTaskId) {
                          inFlightTaskRef.current = null;
                        }
                        if (mountedRef.current) {
                          setBusyTaskId((cur) => (cur === targetTaskId ? null : cur));
                          scheduleTimer(() => {
                            if (
                              mountedRef.current &&
                              activePanelTaskIdRef.current === targetTaskId
                            ) {
                              setStampFeedback(null);
                            }
                          }, 300);
                        }
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="bc-office-panel-empty">还没有成果文档。</div>
              )}

              {panelTask.thread_id ? (
                <button
                  type="button"
                  className="bc-office-link"
                  onClick={() =>
                    onJumpToThread(panelTask.thread_id as string, panelTask.task_id)
                  }
                >
                  查看完整协作过程
                </button>
              ) : null}
            </div>
          ) : (
            <div className="bc-office-panel-empty">
              {panel.kind === "review"
                ? "审阅台干干净净，目前没有需要你盖章的成果。"
                : "书架还是空的，批准第一份交付成果后就会精装上架。"}
            </div>
          )}
        </aside>
      ) : null}
    </main>
  );
}
