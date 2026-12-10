import {
  BrainCircuit,
  CalendarClock,
  Check,
  CheckCircle2,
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
} from "../cli-memory-helpers.js";
import { SCHEDULE_WEEKDAY_OPTIONS, normalizeScheduleWeekday } from "../schedule-helpers.js";
import {
  parseOarFamilyFromConnectorId,
  type CliBatchIntentScheduleInput,
  type CliConnectedRuntimeBotView,
  type CliDiscoveredIntentView,
  type CliMemoryCadenceKind,
  type CliMemoryHubTab,
  type CliMemoryOverviewResponse,
  type LocalRuntimeInspection,
} from "../types.js";
import { formatShortTime } from "../utils.js";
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
  readonly onOpenSetupWizard?: (() => void) | undefined;
  readonly onToast?: ((msg: string) => void) | undefined;
}

const DEFAULT_EMPTY_MEMORY_PREVIEW = [
  "# BOTCAMP_MEMORY.md",
  "",
  "> 本记忆账本由你已连接的本机 Agent CLI 原生检索与维护，BotCamp 界面仅负责传回消息、互动反馈与用户自主决定的定时触发管理。",
  "",
  "## 工作上下文",
  "- 首次连接本机 CLI 后，将自动检索近期任务记忆并在此汇总核心上下文。",
  "",
  "## 显性需求清单 (Explicit Needs)",
  "- 暂未传回显性待办；点击「立即唤醒 CLI 检索」或在下方直接发消息补充。",
  "",
  "## 潜在需求洞察 (Latent Needs)",
  "- CLI 将结合重复摩擦点、周期巡检与里程碑自动提炼潜在需求，并交由你决定触发时间。",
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
  onOpenSetupWizard,
  onToast,
}: CliMemoryHubModalProps) {
  const [activeTab, setActiveTab] = useState<CliMemoryHubTab>(initialTab);
  const [intentFilter, setIntentFilter] = useState<CliIntentFilterTab>("all");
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

  // Per-intent inline schedule expander
  const [expandedIntentId, setExpandedIntentId] = useState<string | null>(null);
  const [intentDraftById, setIntentDraftById] = useState<
    Readonly<Record<string, CliTriggerTimingDraft>>
  >({});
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

  // BOTCAMP_MEMORY.md viewer & feedback state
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
  const filteredIntents = useMemo(
    () => filterCliDiscoveredIntents(allIntents, intentFilter),
    [allIntents, intentFilter],
  );
  const actionablePendingIntents = useMemo(
    () =>
      allIntents.filter(
        (item) => item.status === "new" || item.status === "active",
      ),
    [allIntents],
  );
  const explicitCount =
    overview?.counts.explicit_count ??
    allIntents.filter((i) => i.kind === "explicit" && i.status !== "dismissed")
      .length;
  const latentCount =
    overview?.counts.latent_count ??
    allIntents.filter((i) => i.kind === "latent" && i.status !== "dismissed")
      .length;
  const scheduledCount =
    overview?.counts.scheduled_count ??
    allIntents.filter(
      (i) => i.status === "scheduled" || Boolean(i.linked_schedule_id),
    ).length;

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
    overview?.memory_file_path?.trim() || "~/.botcamp/BOTCAMP_MEMORY.md";

  const displayMemoryMarkdown = useMemo(() => {
    const raw = overview?.memory_markdown?.trim() ?? "";
    if (!raw) return DEFAULT_EMPTY_MEMORY_PREVIEW;
    return showRawMemoryIndex ? raw : stripBotcampMemoryIndexBlock(raw) || raw;
  }, [overview?.memory_markdown, showRawMemoryIndex]);

  if (!open) {
    return null;
  }

  const getOrInitIntentDraft = (
    intent: CliDiscoveredIntentView,
  ): CliTriggerTimingDraft => {
    const existing = intentDraftById[intent.intent_id];
    if (existing) return existing;
    return {
      cadenceKind: intent.recommended_cadence || "daily",
      runTimeLocal: isValidCliRunTimeLocal(intent.recommended_run_time_local)
        ? intent.recommended_run_time_local
        : "09:00",
      weekday: 1,
      intervalHours: 4,
      cronExpr: "0 9 * * 1-5",
    };
  };

  const updateIntentDraft = (
    intent: CliDiscoveredIntentView,
    patch: Partial<CliTriggerTimingDraft>,
  ): void => {
    const base = getOrInitIntentDraft(intent);
    setIntentDraftById((prev) => ({
      ...prev,
      [intent.intent_id]: {
        ...base,
        ...patch,
      },
    }));
  };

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
      const msg = "已唤醒本机 CLI 检索近期记忆与显性/潜在需求，结果将实时传回";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "唤醒本机 CLI 检索失败，请确认本机设备在线",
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
      setErrorText("请选择有效的触发时间（HH:mm，例如 09:00 或 18:30）");
      return;
    }
    const targetPool =
      intentFilter === "explicit"
        ? actionablePendingIntents.filter((i) => i.kind === "explicit")
        : intentFilter === "latent"
          ? actionablePendingIntents.filter((i) => i.kind === "latent")
          : actionablePendingIntents;
    const targetIds =
      targetPool.length > 0
        ? targetPool.map((i) => i.intent_id)
        : filteredIntents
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
        ...(intentFilter === "explicit" || intentFilter === "latent"
          ? { kind_filter: intentFilter }
          : { kind_filter: "all" }),
      };
      const res = await platformApi.batchScheduleCliMemoryIntents(payload);
      onOverviewUpdated(res.overview);
      await onSchedulesChanged?.();
      const summary = formatCliCadenceSummaryZh(baseTiming);
      const count = res.schedules?.length ?? targetIds.length;
      const msg = `已按你设定的时间（${summary}）开启 ${String(count)} 项定时触发任务`;
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "批量设置定时触发失败");
    } finally {
      setBatchSaving(false);
    }
  };

  const handleSaveSingleIntentSchedule = async (
    intent: CliDiscoveredIntentView,
  ): Promise<void> => {
    const draft = getOrInitIntentDraft(intent);
    if (
      (draft.cadenceKind === "daily" ||
        draft.cadenceKind === "weekdays" ||
        draft.cadenceKind === "weekly") &&
      !isValidCliRunTimeLocal(draft.runTimeLocal)
    ) {
      setErrorText("请选择有效的触发时间（HH:mm）");
      return;
    }
    setBusyIntentId(intent.intent_id);
    setErrorText(null);
    setNoticeText(null);
    try {
      const payload = buildCliIntentSchedulePayload(draft);
      const res = await platformApi.scheduleCliMemoryIntent(
        intent.intent_id,
        payload,
      );
      onOverviewUpdated(res.overview);
      await onSchedulesChanged?.();
      setExpandedIntentId(null);
      const summary = formatCliCadenceSummaryZh(payload);
      const msg = `已将「${intent.title}」设为定时任务（${summary}）`;
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "保存定时触发设置失败");
    } finally {
      setBusyIntentId(null);
    }
  };

  const handlePatchIntentStatus = async (
    intent: CliDiscoveredIntentView,
    nextStatus: "completed" | "dismissed" | "active",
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
          ? "已标记为完成并同步至记忆账本"
          : nextStatus === "dismissed"
            ? "已忽略该需求并记录偏好"
            : "已恢复为待跟进需求";
      setNoticeText(label);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "更新需求状态失败");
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
      setErrorText("请输入有效的脉冲触发时间（HH:mm，例如 09:00）");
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
        ? `已保存记忆脉冲定时设置（${summary}）`
        : "已暂停定期 CLI 记忆脉冲";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "保存脉冲定时设置失败");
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
      const msg = "已将指令传给本机 CLI，正在更新 BOTCAMP_MEMORY.md 与需求清单";
      setNoticeText(msg);
      onToast?.(msg);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "发送互动指令失败，请确认本机 CLI 在线",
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
              <span>CLI 原生记忆检索 · 传回互动 · 用户自主触发</span>
            </div>
            <h2 id="bc-cli-memory-modal-title" className="bc-cli-memory-title">
              灵犀记忆与触发中枢 · BOTCAMP_MEMORY.md
            </h2>
            <p className="bc-cli-memory-subtitle">
              本界面仅作传回消息、自然语言互动与定时触发控制；记忆账本由你连接的本机 Agent CLI 原生检索并维护。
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
              <span>传回消息会话</span>
            </button>
            <button
              type="button"
              className="bc-btn sm ghost"
              data-testid="cli-memory-close-btn"
              aria-label="关闭灵犀记忆与触发中枢"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.8} />
            </button>
          </div>
        </header>

        <div className="bc-cli-memory-nav-bar">
          <div className="bc-cli-memory-tabs" role="tablist" aria-label="记忆与触发分区">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "intents"}
              className={`bc-cli-memory-tab ${activeTab === "intents" ? "active" : ""}`}
              data-testid="cli-memory-tab-intents"
              onClick={() => setActiveTab("intents")}
            >
              <Sparkles size={14} strokeWidth={1.75} />
              <span>需求与定时触发</span>
              {allIntents.length > 0 ? (
                <span className="bc-cli-memory-tab-count">
                  {String(allIntents.filter((i) => i.status !== "dismissed").length)}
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
              <span>记忆脉冲定时设置</span>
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
              <span>BOTCAMP_MEMORY.md 记忆账本与互动</span>
            </button>
          </div>

          {overview?.last_pulsed_at ? (
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
              最近同步：{formatIsoTimestampZh(overview.last_pulsed_at, "刚刚")}
            </span>
          ) : null}
        </div>

        <div className="bc-cli-memory-body">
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
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                      fontSize: "12px",
                      fontWeight: 600,
                      color: "var(--text-secondary)",
                    }}
                  >
                    <Terminal size={14} strokeWidth={1.75} />
                    <span>已接入本机 CLI：</span>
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
                      <span className="bc-status-dot missing" aria-hidden="true" />
                      <span>暂未检测到已登录 CLI（如 Codex / Antigravity / Claude Code）</span>
                    </span>
                  )}

                  {isPulseActive ? (
                    <span
                      className="bc-cli-pulse-status running"
                      data-testid="cli-memory-pulse-active-indicator"
                    >
                      <Loader2 size={13} className="bc-cli-spin" />
                      <span>正在唤醒本机 CLI 检索记忆...</span>
                    </span>
                  ) : null}
                </div>

                <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {!runnerOnline && onOpenSetupWizard ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="cli-memory-connect-device-btn"
                      onClick={onOpenSetupWizard}
                    >
                      <span>连接本机设备</span>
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
                      {isPulseActive ? "正在唤醒本机 CLI 检索记忆..." : "立即唤醒 CLI 检索"}
                    </span>
                  </button>
                </div>
              </section>

              {/* Batch Schedule Bar — User decides exact trigger time */}
              <section
                className="bc-cli-batch-bar"
                data-testid="cli-memory-batch-schedule-bar"
              >
                <div className="bc-cli-batch-label-group">
                  <div className="bc-cli-batch-title">
                    <CalendarClock size={15} strokeWidth={1.8} />
                    <span>将待跟进需求设为定时任务</span>
                  </div>
                  <div className="bc-cli-batch-caption">
                    触发时间由你决定（当前待跟进 {String(actionablePendingIntents.length)} 项，已开启定时{" "}
                    {String(scheduledCount)} 项）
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
                            Math.max(1, Number.parseInt(ev.target.value || "4", 10)),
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
                    disabled={batchSaving || allIntents.length === 0}
                    onClick={() => void handleBatchSchedule()}
                  >
                    <Clock size={13} strokeWidth={1.85} />
                    <span>{batchSaving ? "设定中..." : "按此时间批量开启"}</span>
                  </button>
                </div>
              </section>

              {/* Filter Pills */}
              <div className="bc-cli-filter-row" data-testid="cli-memory-intent-filters">
                <div className="bc-cli-filter-pills">
                  <button
                    type="button"
                    className={`bc-cli-filter-pill ${intentFilter === "all" ? "active" : ""}`}
                    data-testid="cli-memory-filter-all"
                    onClick={() => setIntentFilter("all")}
                  >
                    <span>全部需求</span>
                    <span>({String(explicitCount + latentCount)})</span>
                  </button>
                  <button
                    type="button"
                    className={`bc-cli-filter-pill ${intentFilter === "explicit" ? "active" : ""}`}
                    data-testid="cli-memory-filter-explicit"
                    onClick={() => setIntentFilter("explicit")}
                  >
                    <span>显性需求</span>
                    <span>({String(explicitCount)})</span>
                  </button>
                  <button
                    type="button"
                    className={`bc-cli-filter-pill ${intentFilter === "latent" ? "active" : ""}`}
                    data-testid="cli-memory-filter-latent"
                    onClick={() => setIntentFilter("latent")}
                  >
                    <span>潜在需求</span>
                    <span>({String(latentCount)})</span>
                  </button>
                  <button
                    type="button"
                    className={`bc-cli-filter-pill ${intentFilter === "scheduled" ? "active" : ""}`}
                    data-testid="cli-memory-filter-scheduled"
                    onClick={() => setIntentFilter("scheduled")}
                  >
                    <span>已开启定时</span>
                    <span>({String(scheduledCount)})</span>
                  </button>
                </div>
              </div>

              {/* Discovered Explicit & Latent Needs List */}
              {filteredIntents.length === 0 ? (
                <div className="bc-cli-empty-state" data-testid="cli-memory-empty-intents">
                  <BrainCircuit size={22} strokeWidth={1.6} color="var(--text-muted)" />
                  <div style={{ fontSize: "13.5px", fontWeight: 620, color: "var(--text-primary)" }}>
                    {isPulseActive
                      ? "正在唤醒本机 CLI 检索近期工作记忆与显性/潜在需求..."
                      : "暂未检索到对应需求条目"}
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)", maxWidth: 460 }}>
                    连接本机 Agent CLI 后，系统会自动调用 CLI 自身记忆检索能力发现显性需求与潜在需求，并由你自主决定定时触发时间。
                  </div>
                  <div style={{ display: "inline-flex", gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      disabled={isPulseActive}
                      onClick={() => void handleWakeCliPulseNow()}
                    >
                      <RefreshCw size={13} />
                      <span>立即唤醒 CLI 检索</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn sm"
                      onClick={() => setActiveTab("memory")}
                    >
                      <FileText size={13} />
                      <span>发消息补充需求</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bc-cli-intent-list" data-testid="cli-memory-intent-list">
                  {filteredIntents.map((intent) => {
                    const isExpanded = expandedIntentId === intent.intent_id;
                    const draft = getOrInitIntentDraft(intent);
                    const isBusy = busyIntentId === intent.intent_id;
                    const isScheduled =
                      intent.status === "scheduled" ||
                      Boolean(intent.linked_schedule_id);
                    const isMuted =
                      intent.status === "completed" ||
                      intent.status === "dismissed";

                    return (
                      <article
                        key={intent.intent_id}
                        className={`bc-cli-intent-card ${isScheduled ? "scheduled" : ""} ${isMuted ? "muted" : ""}`}
                        data-testid={`cli-intent-card-${intent.intent_id}`}
                        data-intent-kind={intent.kind}
                        data-intent-status={intent.status}
                      >
                        <div className="bc-cli-intent-top">
                          <div className="bc-cli-intent-badges">
                            <span
                              className={`bc-cli-kind-badge ${intent.kind}`}
                              data-testid={`cli-intent-kind-${intent.intent_id}`}
                            >
                              {intent.kind === "explicit" ? "显性需求" : "潜在需求"}
                            </span>
                            <span className="bc-cli-source-badge">
                              溯源: {formatCliFamilyLabel(intent.source_cli_family)}
                            </span>
                            {isScheduled ? (
                              <span className="bc-cli-status-badge scheduled">
                                <Clock size={11} />
                                <span>已开启定时</span>
                              </span>
                            ) : null}
                            {intent.status === "completed" ? (
                              <span className="bc-cli-status-badge">已完成</span>
                            ) : null}
                            {intent.status === "dismissed" ? (
                              <span className="bc-cli-status-badge">已忽略</span>
                            ) : null}
                          </div>

                          <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                            建议节奏：
                            {formatCliCadenceSummaryZh({
                              cadence_kind: intent.recommended_cadence || "daily",
                              run_time_local:
                                intent.recommended_run_time_local || "09:00",
                            })}
                          </span>
                        </div>

                        <div className="bc-cli-intent-title">{intent.title}</div>
                        <div className="bc-cli-intent-summary">{intent.summary}</div>

                        {intent.evidence_note ? (
                          <div className="bc-cli-intent-evidence">
                            记忆依据：{intent.evidence_note}
                          </div>
                        ) : null}

                        <div className="bc-cli-intent-actions">
                          <div className="bc-cli-intent-actions-left">
                            <button
                              type="button"
                              className={`bc-btn sm ${isExpanded || isScheduled ? "primary" : ""}`}
                              data-testid={`cli-intent-schedule-btn-${intent.intent_id}`}
                              disabled={isBusy}
                              onClick={() =>
                                setExpandedIntentId((prev) =>
                                  prev === intent.intent_id
                                    ? null
                                    : intent.intent_id,
                                )
                              }
                            >
                              <Clock size={13} strokeWidth={1.8} />
                              <span>
                                {isScheduled ? "修改定时触发" : "定时触发"}
                              </span>
                            </button>

                            <button
                              type="button"
                              className="bc-btn sm"
                              data-testid={`cli-intent-chat-btn-${intent.intent_id}`}
                              disabled={isBusy}
                              onClick={() => {
                                void Promise.resolve(
                                  onOpenMemoryThread({
                                    threadId: overview?.memory_thread_id ?? null,
                                    suggestedPrompt: intent.suggested_prompt,
                                  }),
                                );
                                onClose();
                              }}
                            >
                              <MessageSquareText size={13} strokeWidth={1.8} />
                              <span>进入会话互动</span>
                            </button>
                          </div>

                          <div className="bc-cli-intent-actions-right">
                            {intent.status !== "completed" ? (
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`cli-intent-complete-btn-${intent.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(intent, "completed")
                                }
                              >
                                <CheckCircle2 size={13} strokeWidth={1.75} />
                                <span>已完成</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(intent, "active")
                                }
                              >
                                <span>恢复待办</span>
                              </button>
                            )}

                            {intent.status !== "dismissed" ? (
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`cli-intent-dismiss-btn-${intent.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handlePatchIntentStatus(intent, "dismissed")
                                }
                              >
                                <span>忽略</span>
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {isExpanded ? (
                          <div
                            className="bc-cli-inline-schedule-box"
                            data-testid={`cli-intent-schedule-panel-${intent.intent_id}`}
                          >
                            <div className="bc-cli-trigger-controls">
                              <select
                                className="bc-cli-select"
                                data-testid={`cli-intent-cadence-select-${intent.intent_id}`}
                                aria-label="定时频率"
                                value={draft.cadenceKind}
                                onChange={(ev) =>
                                  updateIntentDraft(intent, {
                                    cadenceKind: ev.target
                                      .value as CliMemoryCadenceKind,
                                  })
                                }
                              >
                                {CLI_MEMORY_CADENCE_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.labelZh}
                                  </option>
                                ))}
                              </select>

                              {draft.cadenceKind === "weekly" ? (
                                <select
                                  className="bc-cli-select"
                                  data-testid={`cli-intent-weekday-select-${intent.intent_id}`}
                                  aria-label="触发星期"
                                  value={draft.weekday}
                                  onChange={(ev) =>
                                    updateIntentDraft(intent, {
                                      weekday: Number.parseInt(
                                        ev.target.value,
                                        10,
                                      ),
                                    })
                                  }
                                >
                                  {SCHEDULE_WEEKDAY_OPTIONS.map((d) => (
                                    <option key={d.value} value={d.value}>
                                      {d.optionZh}
                                    </option>
                                  ))}
                                </select>
                              ) : null}

                              {draft.cadenceKind === "interval" ? (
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
                                    data-testid={`cli-intent-interval-input-${intent.intent_id}`}
                                    style={{ width: 62 }}
                                    value={draft.intervalHours}
                                    onChange={(ev) =>
                                      updateIntentDraft(intent, {
                                        intervalHours: Math.max(
                                          1,
                                          Number.parseInt(
                                            ev.target.value || "4",
                                            10,
                                          ),
                                        ),
                                      })
                                    }
                                  />
                                  <span>小时</span>
                                </label>
                              ) : null}

                              {draft.cadenceKind === "cron" ? (
                                <input
                                  type="text"
                                  className="bc-cli-input"
                                  data-testid={`cli-intent-cron-input-${intent.intent_id}`}
                                  style={{ width: 132 }}
                                  placeholder="0 9 * * 1-5"
                                  value={draft.cronExpr}
                                  onChange={(ev) =>
                                    updateIntentDraft(intent, {
                                      cronExpr: ev.target.value,
                                    })
                                  }
                                />
                              ) : null}

                              {draft.cadenceKind === "daily" ||
                              draft.cadenceKind === "weekdays" ||
                              draft.cadenceKind === "weekly" ? (
                                <input
                                  type="time"
                                  className="bc-cli-input bc-cli-time-input"
                                  data-testid={`cli-intent-time-input-${intent.intent_id}`}
                                  aria-label="选择触发时间"
                                  value={draft.runTimeLocal}
                                  onChange={(ev) =>
                                    updateIntentDraft(intent, {
                                      runTimeLocal: ev.target.value,
                                    })
                                  }
                                />
                              ) : null}
                            </div>

                            <div style={{ display: "inline-flex", gap: 6 }}>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                onClick={() => setExpandedIntentId(null)}
                              >
                                <span>取消</span>
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid={`cli-intent-schedule-save-btn-${intent.intent_id}`}
                                disabled={isBusy}
                                onClick={() =>
                                  void handleSaveSingleIntentSchedule(intent)
                                }
                              >
                                <Check size={13} />
                                <span>{isBusy ? "保存中..." : "确认触发时间"}</span>
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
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
                    定期唤醒本机 CLI 检索记忆并维护 BOTCAMP_MEMORY.md
                  </div>
                  <div className="bc-cli-field-hint">
                    到达你设定的触发时间时，自动调用本机 Agent CLI 增量扫描工作记忆并发现新的显性/潜在需求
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
                  <span>{pulseEnabled ? "已开启定时脉冲" : "已暂停"}</span>
                </button>
              </div>

              <div className="bc-cli-switch-row">
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600 }}>
                    首次与日常自动连接就绪的本机 Agent CLI
                  </div>
                  <div className="bc-cli-field-hint">
                    检测到本机已登录就绪的 Codex、Antigravity、Claude Code 等 CLI 时自动接入为可用助理
                  </div>
                </div>
                <button
                  type="button"
                  className={`bc-btn sm ${autoConnectEnabled ? "primary" : ""}`}
                  data-testid="cli-auto-connect-toggle"
                  aria-pressed={autoConnectEnabled}
                  onClick={() => setAutoConnectEnabled((prev) => !prev)}
                >
                  <span>{autoConnectEnabled ? "自动接入已开" : "手动接入"}</span>
                </button>
              </div>

              <div className="bc-cli-schedule-grid">
                <div className="bc-cli-field">
                  <label className="bc-cli-field-label" htmlFor="bc-cli-pulse-cadence">
                    脉冲触发频率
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
                      触发时间（由你决定 · HH:mm）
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
                      触发星期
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
                      间隔小时数（1–168 小时）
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
                    首选记忆维护 CLI
                  </label>
                  <select
                    id="bc-cli-preferred-family"
                    className="bc-cli-select"
                    data-testid="cli-pulse-preferred-cli-select"
                    value={preferredCliFamily}
                    onChange={(ev) => setPreferredCliFamily(ev.target.value)}
                  >
                    <option value="">自动选择在线 CLI</option>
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
                  上次检索：
                  <strong>
                    {formatIsoTimestampZh(
                      overview?.pulse_schedule.last_run_at ??
                        overview?.last_pulsed_at,
                      "尚未执行",
                    )}
                  </strong>
                </span>
                <span>
                  下次触发：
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
                      : "已暂停"}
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
                  <span>立即试跑一次检索</span>
                </button>
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="cli-pulse-schedule-save-btn"
                  disabled={savingPulseSchedule}
                  onClick={() => void handleSavePulseSchedule()}
                >
                  <Check size={14} />
                  <span>{savingPulseSchedule ? "保存中..." : "保存脉冲定时设置"}</span>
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
                    本机账本路径：
                  </span>
                  <code
                    className="bc-cli-memory-path-code"
                    data-testid="cli-memory-file-path"
                  >
                    {memoryFilePath}
                  </code>
                  {contributingCliLabels.length > 0 ? (
                    <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      协同维护 CLI：{contributingCliLabels.join(" · ")}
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
                    <span>{showRawMemoryIndex ? "隐藏索引块" : "查看原始全文"}</span>
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="cli-memory-copy-btn"
                    onClick={() => void handleCopyMemoryMarkdown()}
                  >
                    {copiedMemory ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedMemory ? "已复制" : "复制账本"}</span>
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
                    <span>唤醒 CLI 更新</span>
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
                  placeholder="发消息让 CLI 更新记忆或补充需求..."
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
                  <span>{sendingFeedback ? "正在传给 CLI..." : "发送给 CLI 维护"}</span>
                </button>
              </form>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
