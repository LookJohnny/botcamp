import {
  BrainCircuit,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { platformApi } from "../api.js";
import {
  CLI_EVENT_CATEGORY_LABELS_ZH,
  CLI_EVENT_CATEGORY_ORDER,
  CLI_MEMORY_CADENCE_OPTIONS,
  buildCliIntentSchedulePayload,
  countUnscheduledActionableIntents,
  filterCliDiscoveredIntents,
  filterCliEventGroups,
  formatCliCadenceSummaryZh,
  formatCliFamilyLabel,
  isCliEventGroupScheduled,
  isValidCliRunTimeLocal,
  resolveLocalTimezone,
  stripBotcampMemoryIndexBlock,
  type CliEventFilterTab,
  type CliIntentFilterTab,
  type CliTriggerTimingDraft,
} from "../cli-memory-helpers.js";
import { resolveOverviewEventsAndPreferences } from "../intent-generative-ui.js";
import { SCHEDULE_WEEKDAY_OPTIONS, normalizeScheduleWeekday } from "../schedule-helpers.js";
import {
  parseOarFamilyFromConnectorId,
  type CliBatchIntentScheduleInput,
  type CliConnectedRuntimeBotView,
  type CliDiscoveredIntentView,
  type CliEntryTier,
  type CliIntentScheduleInput,
  type CliIntentStatus,
  type CliMemoryCadenceKind,
  type CliMemoryHubTab,
  type CliMemoryOverviewResponse,
  type LocalRuntimeInspection,
} from "../types.js";
import { formatShortTime } from "../utils.js";
import { EventTaskPostCard } from "./IntentTaskPostCard.js";
import { MarkdownBody } from "./MarkdownBody.js";

export {
  CLI_MEMORY_CADENCE_OPTIONS,
  buildCliIntentSchedulePayload,
  countUnscheduledActionableIntents,
  filterCliDiscoveredIntents,
  formatCliCadenceSummaryZh,
  formatCliFamilyLabel,
  isValidCliRunTimeLocal,
  resolveLocalTimezone,
  stripBotcampMemoryIndexBlock,
  type CliIntentFilterTab,
  type CliTriggerTimingDraft,
};

function formatIsoTimestampZh(
  iso: string | null | undefined,
  fallback: string,
  timeZone?: string | null,
): string {
  if (!iso || !iso.trim()) return fallback;
  if (timeZone && timeZone.trim()) {
    try {
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) {
        const parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: timeZone.trim(),
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).formatToParts(d);
        const pick = (type: string) =>
          parts.find((p) => p.type === type)?.value ?? "";
        const mm = pick("month");
        const dd = pick("day");
        const hh = pick("hour");
        const mi = pick("minute");
        if (mm && dd && hh && mi) {
          return `${mm}-${dd} ${hh === "24" ? "00" : hh}:${mi}`;
        }
      }
    } catch {
      // Fall back to local formatter if timezone string is unsupported
    }
  }
  const formatted = formatShortTime(iso);
  return formatted || fallback;
}

export interface CliMemoryHubModalProps {
  readonly open: boolean;
  readonly initialTab?: CliMemoryHubTab;
  readonly overview: CliMemoryOverviewResponse | null;
  readonly runnerOnline: boolean;
  readonly localRuntimes: readonly LocalRuntimeInspection[];
  readonly onClose: () => void;
  readonly onOverviewUpdated: (next: CliMemoryOverviewResponse) => void;
  readonly onSchedulesChanged?: (() => Promise<void> | void) | undefined;
  readonly onOpenMemoryThread: (params?: {
    readonly threadId?: string | null;
    readonly suggestedPrompt?: string;
    readonly autoSend?: boolean;
  }) => Promise<void> | void;
  readonly onDelegateIntent?:
    | ((
        intent: CliDiscoveredIntentView,
        customMessage: string,
      ) => Promise<void> | void)
    | undefined;
  readonly onOpenSetupWizard?: (() => void) | undefined;
  readonly onToast?: ((msg: string) => void) | undefined;
}

const DEFAULT_EMPTY_MEMORY_PREVIEW = [
  "# 我的小本本 (MEMORY.md)",
  "",
  "> 这本小本本由你电脑上连着的助手顺手帮你记着；记事贴点一下就能接着办，几点提醒你说了算。",
  "",
  "## 最近在忙的事",
  "- 连上电脑上的助手后，会自动把近期聊过、做过的事顺手整理到这里。",
  "",
  "## 手头在忙的事",
  "- 还没记下新的事；点一下「顺手整理一下」，或者直接在下面随手记一句。",
  "",
  "## 帮你留心到的事",
  "- 平时经常重复做的杂事或容易忘的提醒，助手会顺手帮你记成记事贴，定个时间就能替你盯着。",
].join("\n");

export function CliMemoryHubModal({
  open,
  initialTab = "intents",
  overview,
  runnerOnline,
  localRuntimes,
  onClose,
  onOverviewUpdated,
  onSchedulesChanged,
  onOpenMemoryThread,
  onDelegateIntent,
  onOpenSetupWizard,
  onToast,
}: CliMemoryHubModalProps) {
  const [activeTab, setActiveTab] = useState<CliMemoryHubTab>(initialTab);
  const [eventFilter, setEventFilter] = useState<CliEventFilterTab>("all");
  const [pulsingNow, setPulsingNow] = useState(false);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Batch schedule user-decided trigger controls
  const [batchCadence, setBatchCadence] = useState<CliMemoryCadenceKind>("daily");
  const [batchRunTime, setBatchRunTime] = useState("09:00");
  const [batchWeekday, setBatchWeekday] = useState(1);
  const [batchIntervalHours, setBatchIntervalHours] = useState(4);
  const [batchCronExpr, setBatchCronExpr] = useState("0 9 * * 1-5");
  const [batchSaving, setBatchSaving] = useState(false);

  // Per-intent busy indicator & archived-dismissed quick-schedule state
  const [busyIntentId, setBusyIntentId] = useState<string | null>(null);

  // Memory Pulse Schedule tab state
  const [pulseEnabled, setPulseEnabled] = useState(true);
  const [autoConnectEnabled, setAutoConnectEnabled] = useState(true);
  const [pulseCadence, setPulseCadence] = useState<CliMemoryCadenceKind>("daily");
  const [pulseRunTime, setPulseRunTime] = useState("09:00");
  const [pulseWeekday, setPulseWeekday] = useState(1);
  const [pulseIntervalHours, setPulseIntervalHours] = useState(6);
  const [pulseCronExpr, setPulseCronExpr] = useState("0 9 * * *");
  const [preferredCliFamily, setPreferredCliFamily] = useState("");
  const [savingPulseSchedule, setSavingPulseSchedule] = useState(false);

  // MEMORY.md viewer & feedback state
  const [showRawMemoryIndex, setShowRawMemoryIndex] = useState(false);
  const [copiedMemory, setCopiedMemory] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [sendingFeedback, setSendingFeedback] = useState(false);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setErrorText(null);
      setNoticeText(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!overview) return;
    const sched = overview.pulse_schedule;
    setPulseEnabled(sched.enabled);
    setAutoConnectEnabled(overview.auto_connect_enabled);
    setPulseCadence(sched.cadence_kind);
    if (isValidCliRunTimeLocal(sched.run_time_local)) {
      setPulseRunTime(sched.run_time_local);
    }
    setPulseWeekday(normalizeScheduleWeekday(sched.weekday));
    if (
      typeof sched.interval_hours === "number" &&
      Number.isFinite(sched.interval_hours) &&
      sched.interval_hours >= 1
    ) {
      setPulseIntervalHours(Math.round(sched.interval_hours));
    }
    if (sched.cron_expr && sched.cron_expr.trim()) {
      setPulseCronExpr(sched.cron_expr.trim());
    }
    setPreferredCliFamily(sched.preferred_cli_family ?? "");
  }, [overview]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const connectedClis: readonly CliConnectedRuntimeBotView[] = useMemo(() => {
    if (overview && overview.connected_clis.length > 0) {
      return overview.connected_clis;
    }
    return localRuntimes
      .filter((rt) => rt.state === "available")
      .map((rt) => {
        const family =
          parseOarFamilyFromConnectorId(rt.connector_id) ??
          rt.connector_id.replace(/^oar-|-local$/g, "");
        return {
          bot_actor_id: `detected_${rt.connector_id}`,
          bot_handle: family,
          display_name: formatCliFamilyLabel(family),
          oar_runtime_family: family,
          connector_id: rt.connector_id,
          ready: true,
          state: rt.state,
          runtime_version: rt.runtime_version || null,
        };
      });
  }, [overview, localRuntimes]);

  const allIntents = overview?.intents ?? [];
  const { events: allEvents, preferences: activePreferences } = useMemo(
    () => resolveOverviewEventsAndPreferences(overview),
    [overview],
  );

  useEffect(() => {
    if (
      eventFilter !== "all" &&
      eventFilter !== "scheduled" &&
      !allEvents.some((e) => e.event_category === eventFilter)
    ) {
      setEventFilter("all");
    }
  }, [allEvents, eventFilter]);

  const presentCategories = useMemo(
    () =>
      CLI_EVENT_CATEGORY_ORDER.filter((cat) =>
        allEvents.some((e) => e.event_category === cat),
      ),
    [allEvents],
  );
  const filteredEvents = useMemo(
    () => filterCliEventGroups(allEvents, eventFilter),
    [allEvents, eventFilter],
  );
  const scheduledEventCount = useMemo(
    () => allEvents.filter((e) => isCliEventGroupScheduled(e)).length,
    [allEvents],
  );
  const allEventTodos = useMemo(
    () => allEvents.flatMap((e) => e.todos),
    [allEvents],
  );
  const archivedDismissedIntents = useMemo(
    () => allIntents.filter((item) => item.status === "dismissed"),
    [allIntents],
  );
  const actionablePendingIntents = useMemo(
    () =>
      allEventTodos.filter(
        (item) =>
          (item.status === "new" || item.status === "active") &&
          !item.linked_schedule_id,
      ),
    [allEventTodos],
  );
  const scheduledCount = useMemo(
    () =>
      allEventTodos.filter(
        (i) => i.status === "scheduled" || Boolean(i.linked_schedule_id),
      ).length,
    [allEventTodos],
  );

  const isPulseActive =
    pulsingNow ||
    overview?.active_pulse_status === "queued" ||
    overview?.active_pulse_status === "running";

  const contributingCliLabels = useMemo(() => {
    const labels = new Set<string>();
    for (const cli of connectedClis) {
      if (cli.ready) {
        labels.add(formatCliFamilyLabel(String(cli.oar_runtime_family)));
      }
    }
    for (const item of allIntents) {
      if (item.source_cli_family) {
        labels.add(formatCliFamilyLabel(item.source_cli_family));
      }
    }
    return [...labels];
  }, [connectedClis, allIntents]);

  const memoryFilePath =
    overview?.memory_file_path?.trim() || "~/.botcamp/MEMORY.md";

  const displayMemoryMarkdown = useMemo(() => {
    const raw = overview?.memory_markdown?.trim() ?? "";
    if (!raw) return DEFAULT_EMPTY_MEMORY_PREVIEW;
    return showRawMemoryIndex ? raw : stripBotcampMemoryIndexBlock(raw) || raw;
  }, [overview?.memory_markdown, showRawMemoryIndex]);

  if (!open) {
    return null;
  }

  const handleWakeCliPulseNow = async (): Promise<void> => {
    if (pulsingNow) return;
    setPulsingNow(true);
    setErrorText(null);
    setNoticeText(null);
    try {
      const res =
        overview && overview.bootstrapped
          ? await platformApi.triggerCliMemoryPulse({
              mode: "discover",
              ...(preferredCliFamily ? { cli_family: preferredCliFamily } : {}),
            })
          : await platformApi.bootstrapCliMemory({ force_pulse: true });
      onOverviewUpdated(res.overview);
      const msg = "正在让电脑上的助手顺手翻看记录整理小本本，整理好会马上更新";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "没能连上电脑上的助手，请确认这台电脑的助手在线",
      );
    } finally {
      setPulsingNow(false);
    }
  };

  const handleBatchSchedule = async (): Promise<void> => {
    if (batchSaving) return;
    if (
      (batchCadence === "daily" ||
        batchCadence === "weekdays" ||
        batchCadence === "weekly") &&
      !isValidCliRunTimeLocal(batchRunTime)
    ) {
      setErrorText("请选一个有效的时间（HH:mm，比如 09:00 或 18:30）");
      return;
    }
    const visibleTodos = filteredEvents.flatMap((e) => e.todos);
    const targetPool = visibleTodos.filter(
      (i) =>
        (i.status === "new" || i.status === "active") &&
        !i.linked_schedule_id,
    );
    const targetIds =
      targetPool.length > 0
        ? targetPool.map((i) => i.intent_id)
        : visibleTodos
            .filter(
              (i) => i.status !== "completed" && i.status !== "dismissed",
            )
            .map((i) => i.intent_id);

    setBatchSaving(true);
    setErrorText(null);
    setNoticeText(null);
    try {
      const baseTiming = buildCliIntentSchedulePayload({
        cadenceKind: batchCadence,
        runTimeLocal: batchRunTime,
        weekday: batchWeekday,
        intervalHours: batchIntervalHours,
        cronExpr: batchCronExpr,
      });
      const payload: CliBatchIntentScheduleInput = {
        ...baseTiming,
        ...(targetIds.length > 0 ? { intent_ids: targetIds } : {}),
        kind_filter: "all",
      };
      const res = await platformApi.batchScheduleCliMemoryIntents(payload);
      onOverviewUpdated(res.overview);
      await onSchedulesChanged?.();
      const summary = formatCliCadenceSummaryZh(baseTiming);
      const count = res.schedules?.length ?? targetIds.length;
      const msg = `已定好 ${summary} 替你盯着这 ${String(count)} 张记事贴`;
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "统一设提醒时间没成功");
    } finally {
      setBatchSaving(false);
    }
  };

  const handleScheduleIntentFromCard = async (
    intent: CliDiscoveredIntentView,
    scheduleInput: CliIntentScheduleInput,
  ): Promise<void> => {
    if (
      (scheduleInput.cadence_kind === "daily" ||
        scheduleInput.cadence_kind === "weekdays" ||
        scheduleInput.cadence_kind === "weekly") &&
      !isValidCliRunTimeLocal(scheduleInput.run_time_local)
    ) {
      const errMsg = "请选一个有效的时间（HH:mm）";
      setErrorText(errMsg);
      throw new Error(errMsg);
    }
    setBusyIntentId(intent.intent_id);
    setErrorText(null);
    setNoticeText(null);
    try {
      const res = await platformApi.scheduleCliMemoryIntent(
        intent.intent_id,
        scheduleInput,
      );
      onOverviewUpdated(res.overview);
      await onSchedulesChanged?.();
      const summary = formatCliCadenceSummaryZh(scheduleInput);
      const msg = `已给「${intent.title}」定好时间（${summary} 替你盯着）`;
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "保存提醒时间没成功";
      setErrorText(errMsg);
      throw err;
    } finally {
      setBusyIntentId(null);
    }
  };

  const handleDelegateIntentFromCard = async (
    intent: CliDiscoveredIntentView,
    customMessage: string,
  ): Promise<void> => {
    const promptText =
      customMessage.trim() ||
      intent.suggested_prompt.trim() ||
      intent.summary.trim() ||
      intent.title;
    setBusyIntentId(intent.intent_id);
    setErrorText(null);
    setNoticeText(null);
    try {
      if (onDelegateIntent) {
        await Promise.resolve(onDelegateIntent(intent, promptText));
      } else {
        await Promise.resolve(
          onOpenMemoryThread({
            threadId: overview?.memory_thread_id ?? null,
            suggestedPrompt: promptText,
            autoSend: true,
          }),
        );
      }
      onClose();
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "暂时没能交给电脑上的助手去办";
      setErrorText(errMsg);
      throw err;
    } finally {
      setBusyIntentId(null);
    }
  };

  const handlePatchIntentStatus = async (
    intent: CliDiscoveredIntentView,
    nextStatus: CliIntentStatus,
  ): Promise<void> => {
    setBusyIntentId(intent.intent_id);
    setErrorText(null);
    try {
      const res = await platformApi.updateCliMemoryIntent(intent.intent_id, {
        status: nextStatus,
        sync_via_cli: true,
      });
      onOverviewUpdated(res.overview);
      const label =
        nextStatus === "completed"
          ? "✓ 这事办完了，已顺手记回小本本"
          : nextStatus === "dismissed"
            ? "已擦掉这张记事贴"
            : "已把这张记事贴放回小本本";
      setNoticeText(label);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "更新记事贴状态没成功");
    } finally {
      setBusyIntentId(null);
    }
  };

  const handlePatchIntentTier = async (
    intent: CliDiscoveredIntentView,
    nextTier: CliEntryTier,
  ): Promise<void> => {
    setBusyIntentId(intent.intent_id);
    setErrorText(null);
    try {
      const res = await platformApi.updateCliMemoryIntent(intent.intent_id, {
        entry_tier: nextTier,
        ...(nextTier === "todo" && intent.status === "dismissed"
          ? { status: "active" }
          : {}),
        sync_via_cli: true,
      });
      onOverviewUpdated(res.overview);
      const label =
        nextTier === "preference"
          ? `已将「${intent.title}」移入协作偏好与后台习惯`
          : `已将「${intent.title}」转为待办事件`;
      setNoticeText(label);
      onToast?.(label);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "调整分类没成功";
      setErrorText(errMsg);
      throw err;
    } finally {
      setBusyIntentId(null);
    }
  };

  const handleSavePulseSchedule = async (): Promise<void> => {
    if (savingPulseSchedule) return;
    if (
      (pulseCadence === "daily" ||
        pulseCadence === "weekdays" ||
        pulseCadence === "weekly") &&
      !isValidCliRunTimeLocal(pulseRunTime)
    ) {
      setErrorText("请填一个有效的整理时间（HH:mm，比如 09:00）");
      return;
    }
    setSavingPulseSchedule(true);
    setErrorText(null);
    setNoticeText(null);
    try {
      const res = await platformApi.updateCliMemorySchedule({
        enabled: pulseEnabled,
        auto_connect_enabled: autoConnectEnabled,
        cadence_kind: pulseCadence,
        run_time_local: isValidCliRunTimeLocal(pulseRunTime)
          ? pulseRunTime.trim()
          : "09:00",
        timezone: resolveLocalTimezone(),
        weekday:
          pulseCadence === "weekly"
            ? normalizeScheduleWeekday(pulseWeekday)
            : null,
        interval_hours:
          pulseCadence === "interval"
            ? Math.max(1, Math.min(168, Math.round(pulseIntervalHours || 6)))
            : null,
        cron_expr:
          pulseCadence === "cron"
            ? pulseCronExpr.trim() || "0 9 * * *"
            : null,
        preferred_cli_family: preferredCliFamily.trim() || null,
      });
      onOverviewUpdated(res.overview);
      await onSchedulesChanged?.();
      const summary = formatCliCadenceSummaryZh({
        cadence_kind: pulseCadence,
        run_time_local: pulseRunTime,
        weekday: pulseWeekday,
        interval_hours: pulseIntervalHours,
        cron_expr: pulseCronExpr,
      });
      const msg = pulseEnabled
        ? `已保存整理时间（${summary} 自动整理）`
        : "已暂停自动整理小本本";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "保存整理时间没成功");
    } finally {
      setSavingPulseSchedule(false);
    }
  };

  const handleSendMemoryFeedback = async (): Promise<void> => {
    const trimmed = feedbackText.trim();
    if (!trimmed || sendingFeedback) return;
    setSendingFeedback(true);
    setErrorText(null);
    setNoticeText(null);
    try {
      const res = await platformApi.triggerCliMemoryPulse({
        mode: "feedback",
        feedback_text: trimmed,
        ...(preferredCliFamily ? { cli_family: preferredCliFamily } : {}),
      });
      onOverviewUpdated(res.overview);
      setFeedbackText("");
      const msg = "已告诉电脑上的助手，正在顺手更新小本本 (MEMORY.md) 和记事贴";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "暂时没能记进小本本，请确认电脑上的助手在线",
      );
    } finally {
      setSendingFeedback(false);
    }
  };

  const handleCopyMemoryMarkdown = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(
        overview?.memory_markdown?.trim() || DEFAULT_EMPTY_MEMORY_PREVIEW,
      );
      setCopiedMemory(true);
      window.setTimeout(() => setCopiedMemory(false), 1800);
    } catch {
      onToast?.("复制失败，请手动选中复制");
    }
  };

  return (
    <div
      className="bc-cli-memory-backdrop"
      data-testid="cli-memory-hub-backdrop"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="bc-cli-memory-modal"
        data-testid="cli-memory-hub-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc-cli-memory-modal-title"
      >
        <header className="bc-cli-memory-header">
          <div className="bc-cli-memory-title-wrap">
            <div className="bc-cli-memory-eyebrow">
              <BrainCircuit size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>电脑上的助手顺手帮你记着 · 几点提醒你说了算</span>
            </div>
            <h2 id="bc-cli-memory-modal-title" className="bc-cli-memory-title">
              我的小本本
            </h2>
            <p className="bc-cli-memory-subtitle">
              平时你和电脑上的助手聊过、做过的事，都会顺手整理成一张张记事贴；点一下就能接着办，也能定个时间让它到点替你盯着。
            </p>
          </div>

          <div className="bc-cli-memory-header-actions">
            <button
              type="button"
              className="bc-btn sm"
              data-testid="cli-memory-open-thread-btn"
              onClick={() => {
                void Promise.resolve(
                  onOpenMemoryThread({
                    threadId: overview?.memory_thread_id ?? null,
                  }),
                );
                onClose();
              }}
            >
              <MessageSquareText size={14} strokeWidth={1.75} />
              <span>打开小本本会话</span>
            </button>
            <button
              type="button"
              className="bc-btn sm ghost"
              data-testid="cli-memory-close-btn"
              aria-label="关闭我的小本本"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.8} />
            </button>
          </div>
        </header>

        <div className="bc-cli-memory-nav-bar">
          <div className="bc-cli-memory-tabs" role="tablist" aria-label="我的小本本分区">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "intents"}
              className={`bc-cli-memory-tab ${activeTab === "intents" ? "active" : ""}`}
              data-testid="cli-memory-tab-intents"
              onClick={() => setActiveTab("intents")}
            >
              <Sparkles size={14} strokeWidth={1.75} />
              <span>记事贴</span>
              {allEvents.length > 0 ? (
                <span className="bc-cli-memory-tab-count">
                  {String(allEvents.length)}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "schedule"}
              className={`bc-cli-memory-tab ${activeTab === "schedule" ? "active" : ""}`}
              data-testid="cli-memory-tab-schedule"
              onClick={() => setActiveTab("schedule")}
            >
              <Clock size={14} strokeWidth={1.75} />
              <span>几点自动整理</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "memory"}
              className={`bc-cli-memory-tab ${activeTab === "memory" ? "active" : ""}`}
              data-testid="cli-memory-tab-memory"
              onClick={() => setActiveTab("memory")}
            >
              <FileText size={14} strokeWidth={1.75} />
              <span>翻看小本本 (MEMORY.md)</span>
            </button>
          </div>

          {overview?.last_pulsed_at ? (
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
              上次整理：{formatIsoTimestampZh(overview.last_pulsed_at, "刚刚")}
            </span>
          ) : null}
        </div>

        <div className="bc-cli-memory-body">
          <div className="bc-cli-gallery-column">
            {errorText ? (
              <div className="bc-cli-inline-notice error" role="alert">
                {errorText}
              </div>
            ) : null}
            {noticeText ? (
              <div className="bc-cli-inline-notice" role="status">
                {noticeText}
              </div>
            ) : null}

            {activeTab === "intents" ? (
              <>
                {/* Top Connected-CLI Status Strip */}
                <section
                  className="bc-cli-connected-strip"
                  data-testid="cli-memory-connected-strip"
                >
                  <div className="bc-cli-connected-left">
                    <span className="bc-cli-connected-label">
                      <Terminal size={14} strokeWidth={1.75} />
                      <span>已连上的助手：</span>
                    </span>

                    {connectedClis.length > 0 ? (
                      connectedClis.map((cli) => (
                        <span
                          key={cli.bot_actor_id || cli.connector_id}
                          className={`bc-cli-chip ${cli.ready && runnerOnline ? "" : "offline"}`}
                          data-testid={`cli-connected-chip-${String(cli.oar_runtime_family)}`}
                        >
                          <span
                            className={`bc-status-dot ${
                              cli.ready && runnerOnline ? "ready" : "missing"
                            }`}
                            aria-hidden="true"
                          />
                          <span>
                            {formatCliFamilyLabel(
                              String(cli.oar_runtime_family || cli.connector_id),
                            )}
                          </span>
                        </span>
                      ))
                    ) : (
                      <span className="bc-cli-chip offline">
                        <span
                          className="bc-status-dot missing"
                          aria-hidden="true"
                        />
                        <span>
                          还没连上电脑上的助手（支持 Codex / Antigravity / Claude Code 等）
                        </span>
                      </span>
                    )}

                    {isPulseActive ? (
                      <span
                        className="bc-cli-pulse-status running"
                        data-testid="cli-memory-pulse-active-indicator"
                      >
                        <Loader2 size={13} className="bc-cli-spin" />
                        <span>正在顺手翻看记录整理小本本...</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="bc-cli-connected-right">
                    {!runnerOnline && onOpenSetupWizard ? (
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid="cli-memory-connect-device-btn"
                        onClick={onOpenSetupWizard}
                      >
                        <span>连接电脑上的助手</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      data-testid="cli-memory-pulse-now-btn"
                      disabled={isPulseActive}
                      onClick={() => void handleWakeCliPulseNow()}
                    >
                      <RefreshCw
                        size={13}
                        strokeWidth={1.85}
                        className={isPulseActive ? "bc-cli-spin" : ""}
                      />
                      <span>
                        {isPulseActive
                          ? "正在顺手翻看记录整理小本本..."
                          : "顺手整理一下"}
                      </span>
                    </button>
                  </div>
                </section>

                {/* Clean 1-Row Batch Schedule Bar — User decides exact reminder time */}
                <section
                  className="bc-cli-batch-bar"
                  data-testid="cli-memory-batch-schedule-bar"
                >
                  <div className="bc-cli-batch-label-group">
                    <div className="bc-cli-batch-title">
                      <CalendarClock size={15} strokeWidth={1.8} />
                      <span>把还没定时间的记事贴统一设个提醒</span>
                    </div>
                    <div className="bc-cli-batch-caption">
                      定个你方便的时间 · 待安排 {String(actionablePendingIntents.length)} 张，到点自动盯{" "}
                      {String(scheduledCount)} 张
                    </div>
                  </div>

                  <div className="bc-cli-trigger-controls">
                    <select
                      className="bc-cli-select"
                      data-testid="cli-memory-batch-cadence-select"
                      aria-label="批量定时周期"
                      value={batchCadence}
                      onChange={(ev) =>
                        setBatchCadence(ev.target.value as CliMemoryCadenceKind)
                      }
                    >
                      {CLI_MEMORY_CADENCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.labelZh}
                        </option>
                      ))}
                    </select>

                    {batchCadence === "weekly" ? (
                      <select
                        className="bc-cli-select"
                        data-testid="cli-memory-batch-weekday-select"
                        aria-label="每周触发星期"
                        value={batchWeekday}
                        onChange={(ev) =>
                          setBatchWeekday(Number.parseInt(ev.target.value, 10))
                        }
                      >
                        {SCHEDULE_WEEKDAY_OPTIONS.map((d) => (
                          <option key={d.value} value={d.value}>
                            {d.optionZh}
                          </option>
                        ))}
                      </select>
                    ) : null}

                    {batchCadence === "interval" ? (
                      <label
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 5,
                          fontSize: "12px",
                        }}
                      >
                        <span>每</span>
                        <input
                          type="number"
                          min={1}
                          max={168}
                          className="bc-cli-input"
                          data-testid="cli-memory-batch-interval-input"
                          style={{ width: 64 }}
                          value={batchIntervalHours}
                          onChange={(ev) =>
                            setBatchIntervalHours(
                              Math.max(
                                1,
                                Number.parseInt(ev.target.value || "4", 10),
                              ),
                            )
                          }
                        />
                        <span>小时</span>
                      </label>
                    ) : null}

                    {batchCadence === "cron" ? (
                      <input
                        type="text"
                        className="bc-cli-input"
                        data-testid="cli-memory-batch-cron-input"
                        style={{ width: 136 }}
                        placeholder="0 9 * * 1-5"
                        value={batchCronExpr}
                        onChange={(ev) => setBatchCronExpr(ev.target.value)}
                      />
                    ) : null}

                    {batchCadence === "daily" ||
                    batchCadence === "weekdays" ||
                    batchCadence === "weekly" ? (
                      <input
                        type="time"
                        className="bc-cli-input bc-cli-time-input"
                        data-testid="cli-memory-batch-time-input"
                        aria-label="批量定时触发时间"
                        value={batchRunTime}
                        onChange={(ev) => setBatchRunTime(ev.target.value)}
                      />
                    ) : null}

                    <button
                      type="button"
                      className="bc-btn sm primary"
                      data-testid="cli-memory-batch-apply-btn"
                      disabled={batchSaving || allEventTodos.length === 0}
                      onClick={() => void handleBatchSchedule()}
                    >
                      <Clock size={13} strokeWidth={1.85} />
                      <span>{batchSaving ? "正在定时间..." : "按这个点替我盯着"}</span>
                    </button>
                  </div>
                </section>

                {/* Refined Event Category Filter Pills */}
                <div
                  className="bc-cli-filter-row"
                  data-testid="cli-memory-intent-filters"
                >
                  <div className="bc-cli-filter-pills">
                    <button
                      type="button"
                      className={`bc-cli-filter-pill ${eventFilter === "all" ? "active" : ""}`}
                      data-testid="cli-memory-filter-all"
                      onClick={() => setEventFilter("all")}
                    >
                      <span>全部事件</span>
                      <span>({String(allEvents.length)})</span>
                    </button>
                    {presentCategories.map((cat) => {
                      const catCount = allEvents.filter(
                        (e) => e.event_category === cat,
                      ).length;
                      return (
                        <button
                          key={cat}
                          type="button"
                          className={`bc-cli-filter-pill ${eventFilter === cat ? "active" : ""}`}
                          data-testid={`cli-memory-filter-${cat}`}
                          onClick={() => setEventFilter(cat)}
                        >
                          <span>{CLI_EVENT_CATEGORY_LABELS_ZH[cat]}</span>
                          <span>({String(catCount)})</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className={`bc-cli-filter-pill ${eventFilter === "scheduled" ? "active" : ""}`}
                      data-testid="cli-memory-filter-scheduled"
                      onClick={() => setEventFilter("scheduled")}
                    >
                      <span>到点自动盯</span>
                      <span>({String(scheduledEventCount)})</span>
                    </button>
                  </div>
                </div>

                {/* Standalone Interactive EventTaskPostCard Gallery */}
                {filteredEvents.length === 0 ? (
                  <div
                    className="bc-cli-empty-state"
                    data-testid="cli-memory-empty-intents"
                  >
                    <BrainCircuit
                      size={22}
                      strokeWidth={1.6}
                      color="var(--text-muted)"
                    />
                    <div
                      style={{
                        fontSize: "14px",
                        fontWeight: 630,
                        color: "var(--text-primary)",
                      }}
                    >
                      {isPulseActive
                        ? "正在顺手翻看记录整理小本本..."
                        : "这个分类下还没有待办事件"}
                    </div>
                    <div
                      style={{
                        fontSize: "12.5px",
                        color: "var(--text-muted)",
                        maxWidth: 460,
                      }}
                    >
                      连上电脑上的助手后，平时聊过、做过的事都会按事件归拢成清单卡片；每项待办都能单独勾选、定时间或交办。
                    </div>
                    <div style={{ display: "inline-flex", gap: 8, marginTop: 4 }}>
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        disabled={isPulseActive}
                        onClick={() => void handleWakeCliPulseNow()}
                      >
                        <RefreshCw size={13} />
                        <span>顺手整理一下</span>
                      </button>
                      <button
                        type="button"
                        className="bc-btn sm"
                        onClick={() => setActiveTab("memory")}
                      >
                        <FileText size={13} />
                        <span>随手记一句</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="bc-cli-intent-list"
                    data-testid="cli-memory-intent-list"
                  >
                    {filteredEvents.map((event) => (
                      <EventTaskPostCard
                        key={event.event_key}
                        event={event}
                        busyIntentId={busyIntentId}
                        onScheduleIntent={handleScheduleIntentFromCard}
                        onDelegateToCli={handleDelegateIntentFromCard}
                        onUpdateStatus={handlePatchIntentStatus}
                        onChangeEntryTier={handlePatchIntentTier}
                      />
                    ))}
                  </div>
                )}

                {/* Non-Event Collaboration Preferences & Background Habits Drawer */}
                {activePreferences.length > 0 ? (
                  <details
                    className="bc-cli-preferences-drawer"
                    data-testid="cli-memory-preferences-drawer"
                  >
                    <summary className="bc-cli-preferences-summary">
                      ⚙️ 助手顺手记住的协作偏好与后台习惯（{String(activePreferences.length)} 条 · 不单独列为事件）
                    </summary>
                    <div className="bc-cli-preferences-list">
                      {activePreferences.map((pref) => {
                        const isBusy = busyIntentId === pref.intent_id;
                        return (
                          <div
                            key={pref.intent_id}
                            className="bc-cli-preference-row"
                            data-testid={`cli-preference-row-${pref.intent_id}`}
                          >
                            <div className="bc-cli-preference-copy">
                              <div className="bc-cli-preference-head">
                                <span className="bc-cli-preference-title">
                                  {pref.title}
                                </span>
                                <span className="bc-cli-source-badge">
                                  来自: {formatCliFamilyLabel(pref.source_cli_family)}
                                </span>
                              </div>
                              {pref.summary ? (
                                <div className="bc-cli-preference-desc">
                                  {pref.summary}
                                </div>
                              ) : null}
                            </div>
                            <div className="bc-cli-preference-actions">
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`cli-preference-promote-btn-${pref.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentTier(pref, "todo")
                                }
                              >
                                <span>转为待办事件</span>
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`cli-preference-dismiss-btn-${pref.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(
                                    pref,
                                    "dismissed",
                                  )
                                }
                              >
                                <span>擦掉</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                ) : null}

                {archivedDismissedIntents.length > 0 ? (
                  <details
                    className="bc-cli-dismissed-drawer"
                    data-testid="cli-memory-dismissed-drawer"
                  >
                    <summary className="bc-cli-dismissed-summary">
                      已擦掉收起的记事贴（{String(archivedDismissedIntents.length)}） · 点开可放回小本本
                    </summary>
                    <div className="bc-cli-dismissed-list">
                      {archivedDismissedIntents.map((intent) => {
                        const isBusy = busyIntentId === intent.intent_id;
                        return (
                          <div
                            key={intent.intent_id}
                            className="bc-cli-dismissed-row"
                            data-testid={`cli-dismissed-row-${intent.intent_id}`}
                          >
                            <div className="bc-cli-dismissed-info">
                              <span className="bc-cli-dismissed-title">
                                {intent.title}
                              </span>
                              <span className="bc-cli-source-badge">
                                来自: {formatCliFamilyLabel(intent.source_cli_family)}
                              </span>
                            </div>
                            <div className="bc-cli-dismissed-actions">
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`cli-intent-schedule-btn-${intent.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handleScheduleIntentFromCard(
                                    intent,
                                    buildCliIntentSchedulePayload({
                                      cadenceKind:
                                        intent.recommended_cadence || "daily",
                                      runTimeLocal: isValidCliRunTimeLocal(
                                        intent.recommended_run_time_local,
                                      )
                                        ? intent.recommended_run_time_local
                                        : "09:00",
                                      weekday: 1,
                                      intervalHours: 4,
                                      cronExpr: "0 9 * * 1-5",
                                    }),
                                  )
                                }
                              >
                                <Clock size={12} />
                                <span>放回并定时间</span>
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                disabled={isBusy}
                                onClick={() => {
                                  void Promise.resolve(
                                    onOpenMemoryThread({
                                      threadId:
                                        overview?.memory_thread_id ?? null,
                                      suggestedPrompt: intent.suggested_prompt,
                                    }),
                                  );
                                  onClose();
                                }}
                              >
                                <span>去会话里聊</span>
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(intent, "active")
                                }
                              >
                                <span>放回小本本</span>
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(
                                    intent,
                                    "completed",
                                  )
                                }
                              >
                                <span>这事办完了</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                ) : null}
              </>
            ) : null}

          {activeTab === "schedule" ? (
            <section
              className="bc-cli-schedule-panel"
              data-testid="cli-memory-pulse-schedule-panel"
            >
              <div className="bc-cli-switch-row">
                <div>
                  <div style={{ fontSize: "13.5px", fontWeight: 630 }}>
                    按你定的时间自动整理小本本 (MEMORY.md)
                  </div>
                  <div className="bc-cli-field-hint">
                    到点后让电脑上的助手顺手翻看最近聊过和做过的事，把新的记事贴更新进小本本
                  </div>
                </div>
                <button
                  type="button"
                  className={`bc-btn sm ${pulseEnabled ? "primary" : ""}`}
                  data-testid="cli-pulse-enabled-toggle"
                  aria-pressed={pulseEnabled}
                  onClick={() => setPulseEnabled((prev) => !prev)}
                >
                  <span
                    className={`bc-status-dot ${pulseEnabled ? "ready" : "missing"}`}
                    aria-hidden="true"
                  />
                  <span>{pulseEnabled ? "自动整理已开启" : "自动整理已暂停"}</span>
                </button>
              </div>

              <div className="bc-cli-switch-row">
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600 }}>
                    新助手自动连上
                  </div>
                  <div className="bc-cli-field-hint">
                    电脑上装好并登录了 Codex、Antigravity、Claude Code 等助手时，自动连上一起帮你记事
                  </div>
                </div>
                <button
                  type="button"
                  className={`bc-btn sm ${autoConnectEnabled ? "primary" : ""}`}
                  data-testid="cli-auto-connect-toggle"
                  aria-pressed={autoConnectEnabled}
                  onClick={() => setAutoConnectEnabled((prev) => !prev)}
                >
                  <span>{autoConnectEnabled ? "新助手自动连上" : "手动连接"}</span>
                </button>
              </div>

              <div className="bc-cli-schedule-grid">
                <div className="bc-cli-field">
                  <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-cadence">
                    隔多久顺手整理一次
                  </label>
                  <select
                    id="bc-cli-pulse-cadence"
                    className="bc-cli-select"
                    data-testid="cli-pulse-cadence-select"
                    value={pulseCadence}
                    onChange={(ev) =>
                      setPulseCadence(ev.target.value as CliMemoryCadenceKind)
                    }
                  >
                    {CLI_MEMORY_CADENCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.labelZh}
                      </option>
                    ))}
                  </select>
                </div>

                {pulseCadence === "daily" ||
                pulseCadence === "weekdays" ||
                pulseCadence === "weekly" ? (
                  <div className="bc-cli-field">
                    <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-time">
                      具体几点整理
                    </label>
                    <input
                      id="bc-cli-pulse-time"
                      type="time"
                      className="bc-cli-input bc-cli-time-input"
                      data-testid="cli-pulse-time-input"
                      value={pulseRunTime}
                      onChange={(ev) => setPulseRunTime(ev.target.value)}
                    />
                  </div>
                ) : null}

                {pulseCadence === "weekly" ? (
                  <div className="bc-cli-field">
                    <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-weekday">
                      星期几整理
                    </label>
                    <select
                      id="bc-cli-pulse-weekday"
                      className="bc-cli-select"
                      data-testid="cli-pulse-weekday-select"
                      value={pulseWeekday}
                      onChange={(ev) =>
                        setPulseWeekday(Number.parseInt(ev.target.value, 10))
                      }
                    >
                      {SCHEDULE_WEEKDAY_OPTIONS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.optionZh}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}

                {pulseCadence === "interval" ? (
                  <div className="bc-cli-field">
                    <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-interval">
                      每隔几小时整理（1–168 小时）
                    </label>
                    <input
                      id="bc-cli-pulse-interval"
                      type="number"
                      min={1}
                      max={168}
                      className="bc-cli-input"
                      data-testid="cli-pulse-interval-input"
                      value={pulseIntervalHours}
                      onChange={(ev) =>
                        setPulseIntervalHours(
                          Math.max(1, Number.parseInt(ev.target.value || "6", 10)),
                        )
                      }
                    />
                  </div>
                ) : null}

                {pulseCadence === "cron" ? (
                  <div className="bc-cli-field">
                    <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-cron">
                      自定义 5 段 Cron 表达式
                    </label>
                    <input
                      id="bc-cli-pulse-cron"
                      type="text"
                      className="bc-cli-input"
                      data-testid="cli-pulse-cron-input"
                      placeholder="0 9 * * 1-5"
                      value={pulseCronExpr}
                      onChange={(ev) => setPulseCronExpr(ev.target.value)}
                    />
                  </div>
                ) : null}

                <div className="bc-cli-field">
                  <label className="bc-cli-field-label" htmlFor="bc-cli-preferred-family">
                    默认让哪个助手整理
                  </label>
                  <select
                    id="bc-cli-preferred-family"
                    className="bc-cli-select"
                    data-testid="cli-pulse-preferred-cli-select"
                    value={preferredCliFamily}
                    onChange={(ev) => setPreferredCliFamily(ev.target.value)}
                  >
                    <option value="">自动挑在线的助手</option>
                    {connectedClis.map((cli) => {
                      const fam = String(cli.oar_runtime_family);
                      return (
                        <option key={fam} value={fam}>
                          {formatCliFamilyLabel(fam)} (@{cli.bot_handle})
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              <div className="bc-cli-timestamps-row">
                <span>
                  上次整理：
                  <strong>
                    {formatIsoTimestampZh(
                      overview?.pulse_schedule.last_run_at ??
                        overview?.last_pulsed_at,
                      "还没整理过",
                    )}
                  </strong>
                </span>
                <span>
                  下次整理：
                  <strong>
                    {pulseEnabled
                      ? formatIsoTimestampZh(
                          overview?.pulse_schedule.next_run_at,
                          formatCliCadenceSummaryZh({
                            cadence_kind: pulseCadence,
                            run_time_local: pulseRunTime,
                            weekday: pulseWeekday,
                            interval_hours: pulseIntervalHours,
                            cron_expr: pulseCronExpr,
                          }),
                          overview?.pulse_schedule.timezone ?? resolveLocalTimezone(),
                        )
                      : "自动整理已暂停"}
                  </strong>
                </span>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button
                  type="button"
                  className="bc-btn sm"
                  disabled={isPulseActive}
                  onClick={() => void handleWakeCliPulseNow()}
                >
                  <RefreshCw size={13} />
                  <span>顺手整理一下</span>
                </button>
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="cli-pulse-schedule-save-btn"
                  disabled={savingPulseSchedule}
                  onClick={() => void handleSavePulseSchedule()}
                >
                  <Check size={14} />
                  <span>{savingPulseSchedule ? "正在保存..." : "保存整理时间"}</span>
                </button>
              </div>
            </section>
          ) : null}

          {activeTab === "memory" ? (
            <>
              <div className="bc-cli-memory-meta-bar">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    小本本文件：
                  </span>
                  <code
                    className="bc-cli-memory-path-code"
                    data-testid="cli-memory-file-path"
                  >
                    {memoryFilePath}
                  </code>
                  {contributingCliLabels.length > 0 ? (
                    <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      一起维护的助手：{contributingCliLabels.join(" · ")}
                    </span>
                  ) : null}
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="cli-memory-toggle-raw-btn"
                    onClick={() => setShowRawMemoryIndex((prev) => !prev)}
                  >
                    {showRawMemoryIndex ? (
                      <EyeOff size={13} />
                    ) : (
                      <Eye size={13} />
                    )}
                    <span>{showRawMemoryIndex ? "看清爽排版" : "看原始 Markdown"}</span>
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="cli-memory-copy-btn"
                    onClick={() => void handleCopyMemoryMarkdown()}
                  >
                    {copiedMemory ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedMemory ? "已复制" : "复制内容"}</span>
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm"
                    data-testid="cli-memory-rescan-btn"
                    disabled={isPulseActive}
                    onClick={() => void handleWakeCliPulseNow()}
                  >
                    <RefreshCw
                      size={13}
                      className={isPulseActive ? "bc-cli-spin" : ""}
                    />
                    <span>顺手重新整理</span>
                  </button>
                </div>
              </div>

              <div
                className="bc-cli-memory-paper"
                data-testid="cli-memory-markdown-viewer"
              >
                <MarkdownBody text={displayMemoryMarkdown} />
              </div>

              <form
                className="bc-cli-feedback-bar"
                data-testid="cli-memory-feedback-form"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  void handleSendMemoryFeedback();
                }}
              >
                <input
                  type="text"
                  className="bc-cli-feedback-input"
                  data-testid="cli-memory-feedback-input"
                  placeholder="随手记一句，或告诉助手哪条记错了、哪件事已经办完了..."
                  value={feedbackText}
                  onChange={(ev) => setFeedbackText(ev.target.value)}
                />
                <button
                  type="submit"
                  className="bc-btn sm primary"
                  data-testid="cli-memory-feedback-send-btn"
                  disabled={sendingFeedback || feedbackText.trim().length === 0}
                >
                  <Send size={13} strokeWidth={1.85} />
                  <span>{sendingFeedback ? "正在记进小本本..." : "记进小本本"}</span>
                </button>
              </form>
            </>
          ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
