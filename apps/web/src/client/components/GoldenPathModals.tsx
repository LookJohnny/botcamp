import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { platformApi } from "../api.js";
import type {
  BotScheduleCadenceKind,
  BotScheduleRunView,
  BotScheduleView,
  PublicReusableTemplateSummary,
  TaskToBotPromoteMode,
  TaskToBotPromoteResponse,
  TemplateInstantiateResponse,
  WorkspaceTask,
} from "../types.js";

export type GoldenPathModalState =
  | { readonly kind: "none" }
  | { readonly kind: "promote_task"; readonly task: WorkspaceTask }
  | { readonly kind: "schedule_task"; readonly task: WorkspaceTask }
  | {
      readonly kind: "instantiate_template";
      readonly template: PublicReusableTemplateSummary;
    };

export interface GoldenPathModalsProps {
  readonly state: GoldenPathModalState;
  readonly onClose: () => void;
  readonly onTaskPromoted: (
    result: TaskToBotPromoteResponse,
    mode: TaskToBotPromoteMode,
  ) => Promise<void> | void;
  readonly onScheduleDataChanged: () => Promise<void> | void;
  readonly onScheduleActivated: (
    schedule: BotScheduleView,
  ) => Promise<void> | void;
  readonly onTemplateInstantiated: (
    result: TemplateInstantiateResponse,
  ) => Promise<void> | void;
  readonly onNotifyError?: (message: string) => void;
}

function cadenceLabelZh(
  cadence: BotScheduleCadenceKind,
  runTimeLocal: string,
  intervalHours: number | null,
): string {
  switch (cadence) {
    case "daily":
      return `每天 ${runTimeLocal}`;
    case "weekdays":
      return `每个工作日 ${runTimeLocal}`;
    case "weekly":
      return `每周一 ${runTimeLocal}`;
    case "interval_hours":
      return `每隔 ${String(intervalHours ?? 4)} 小时`;
  }
}

export function GoldenPathModals({
  state,
  onClose,
  onTaskPromoted,
  onScheduleDataChanged,
  onScheduleActivated,
  onTemplateInstantiated,
  onNotifyError,
}: GoldenPathModalsProps) {
  // ─── Promote Task to Bot State ──────────────────────────────────────────
  const [promoteMode, setPromoteMode] = useState<TaskToBotPromoteMode>(
    "attach_to_existing_bot",
  );
  const [promoteBotName, setPromoteBotName] = useState("");
  const [promoteTriggerHint, setPromoteTriggerHint] = useState("");
  const [promotingBusy, setPromotingBusy] = useState(false);

  // ─── Schedule Modal State ───────────────────────────────────────────────
  const [schedTitle, setSchedTitle] = useState("");
  const [schedInstruction, setSchedInstruction] = useState("");
  const [schedCadence, setSchedCadence] =
    useState<BotScheduleCadenceKind>("weekdays");
  const [schedTime, setSchedTime] = useState("09:00");
  const [schedIntervalHours, setSchedIntervalHours] = useState(4);
  const [skipIfUnchanged, setSkipIfUnchanged] = useState(true);
  const [draftSchedule, setDraftSchedule] = useState<BotScheduleView | null>(
    null,
  );
  const [lastTestRun, setLastTestRun] = useState<BotScheduleRunView | null>(
    null,
  );
  const [existingSchedules, setExistingSchedules] = useState<
    readonly BotScheduleView[]
  >([]);
  const [schedBusy, setSchedBusy] = useState<
    "test_run" | "activate" | "toggle" | null
  >(null);

  // ─── Template Instantiate Modal State ───────────────────────────────────
  const [previewTemplate, setPreviewTemplate] =
    useState<PublicReusableTemplateSummary | null>(null);
  const [privacyNoticeZh, setPrivacyNoticeZh] = useState("");
  const [slotValues, setSlotValues] = useState<Record<string, string>>({});
  const [instantiatingBusy, setInstantiatingBusy] = useState(false);

  // Reset & initialize per-modal state whenever `state` changes
  useEffect(() => {
    if (state.kind === "promote_task") {
      setPromoteMode("attach_to_existing_bot");
      const cleanTitle = state.task.title.trim().slice(0, 14) || "专属经验";
      setPromoteBotName(`${cleanTitle}小助手`);
      setPromoteTriggerHint("");
      setPromotingBusy(false);
      return;
    }

    if (state.kind === "schedule_task") {
      setSchedTitle(state.task.title || "定期巡检汇总");
      setSchedInstruction(
        state.task.goal || state.task.summary || "按上次标准汇总最新消息并生成简报",
      );
      setSchedCadence("weekdays");
      setSchedTime("09:00");
      setSchedIntervalHours(4);
      setSkipIfUnchanged(true);
      setDraftSchedule(null);
      setLastTestRun(null);
      setSchedBusy(null);

      let cancelled = false;
      void platformApi
        .listSchedules()
        .then((res) => {
          if (!cancelled) setExistingSchedules(res.items);
        })
        .catch(() => {
          // Ignore transient schedule list error
        });
      return () => {
        cancelled = true;
      };
    }

    if (state.kind === "instantiate_template") {
      const initialTpl = state.template;
      setPreviewTemplate(initialTpl);
      setPrivacyNoticeZh(initialTpl.stripped_items_notice_zh);
      const defaults: Record<string, string> = {};
      for (const slot of initialTpl.slots) {
        defaults[slot.key] = slot.default_value;
      }
      setSlotValues(defaults);
      setInstantiatingBusy(false);

      let cancelled = false;
      void platformApi
        .previewTemplate(initialTpl.template_id)
        .then((res) => {
          if (cancelled) return;
          setPreviewTemplate(res.template);
          setPrivacyNoticeZh(res.privacy_guarantee_zh);
          setSlotValues((prev) => {
            const next = { ...prev };
            for (const slot of res.template.slots) {
              if (next[slot.key] === undefined) {
                next[slot.key] = slot.default_value;
              }
            }
            return next;
          });
        })
        .catch(() => {
          // Fallback to inline post template metadata
        });
      return () => {
        cancelled = true;
      };
    }

    return undefined;
  }, [state]);

  useEffect(() => {
    if (state.kind === "none") return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.kind, onClose]);

  if (state.kind === "none") {
    return null;
  }

  // ─── 1. Promote Task to Bot Modal ───────────────────────────────────────
  if (state.kind === "promote_task") {
    const { task } = state;

    const handleConfirmPromote = async (): Promise<void> => {
      if (promotingBusy) return;
      setPromotingBusy(true);
      try {
        const trimmedName = promoteBotName.trim();
        const trimmedHint = promoteTriggerHint.trim();
        const res = await platformApi.promoteTaskToBot(task.task_id, {
          mode: promoteMode,
          ...(promoteMode === "create_bot" && trimmedName
            ? { display_name: trimmedName }
            : {}),
          ...(trimmedHint ? { trigger_hint: trimmedHint } : {}),
        });
        await Promise.resolve(onTaskPromoted(res, promoteMode));
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "保存助理经验失败",
        );
      } finally {
        setPromotingBusy(false);
      }
    };

    return (
      <div
        className="bc-modal-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label="以后交给它 · 沉淀任务经验"
      >
        <div
          className="bc-modal"
          data-testid="promote-task-modal"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 480 }}
        >
          <div className="bc-modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <BookmarkPlus size={18} color="var(--accent-sky)" />
              <span style={{ fontWeight: 800, fontSize: "15.5px" }}>
                📌 以后交给它 · 一键沉淀本次修改经验
              </span>
            </div>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              marginTop: 12,
            }}
          >
            <div
              style={{
                padding: "9px 12px",
                borderRadius: 10,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                fontSize: "12.5px",
                color: "var(--text-secondary)",
                lineHeight: 1.5,
              }}
            >
              系统会自动把「<strong>{task.title}</strong>」的目标要求与你在{" "}
              <strong>v{String(task.revision)}</strong> 中提过的修改要点提炼进《避坑小本本》，下次无需重头交代！
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <label className="bc-field-label">选择保存方式</label>
              <button
                type="button"
                data-testid="promote-mode-attach"
                onClick={() => setPromoteMode("attach_to_existing_bot")}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 12,
                  border:
                    promoteMode === "attach_to_existing_bot"
                      ? "1.5px solid var(--accent-blue)"
                      : "1px solid var(--border-subtle)",
                  background:
                    promoteMode === "attach_to_existing_bot"
                      ? "var(--bg-active)"
                      : "var(--bg-elevated)",
                }}
              >
                <div style={{ fontWeight: 700, fontSize: "13.5px" }}>
                  🧠 记住经验，以后继续找它（@{task.assigned_bot.handle}）
                </div>
                <div
                  style={{
                    fontSize: "12px",
                    color: "var(--text-secondary)",
                    marginTop: 3,
                  }}
                >
                  把这次改稿偏好记入 {task.assigned_bot.display_name} 的经验本，后续聊天自动遵守
                </div>
              </button>

              <button
                type="button"
                data-testid="promote-mode-create"
                onClick={() => setPromoteMode("create_bot")}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 12,
                  border:
                    promoteMode === "create_bot"
                      ? "1.5px solid var(--accent-blue)"
                      : "1px solid var(--border-subtle)",
                  background:
                    promoteMode === "create_bot"
                      ? "var(--bg-active)"
                      : "var(--bg-elevated)",
                }}
              >
                <div style={{ fontWeight: 700, fontSize: "13.5px" }}>
                  🤖 保存为独立专属小助理
                </div>
                <div
                  style={{
                    fontSize: "12px",
                    color: "var(--text-secondary)",
                    marginTop: 3,
                  }}
                >
                  新建一位专门负责此类任务的独立小助理，随时一键呼叫或拉进群聊
                </div>
              </button>
            </div>

            {promoteMode === "create_bot" ? (
              <div>
                <label className="bc-field-label">新专属小助理名称</label>
                <input
                  type="text"
                  className="bc-field-input"
                  data-testid="promote-bot-name-input"
                  placeholder="例如：周报精修官 / 招募文案助手"
                  value={promoteBotName}
                  onChange={(e) => setPromoteBotName(e.target.value)}
                />
              </div>
            ) : null}

            <div>
              <label className="bc-field-label">
                补充触发场景提示（选填）
              </label>
              <input
                type="text"
                className="bc-field-input"
                data-testid="promote-trigger-hint-input"
                placeholder="例如：每周五整理群内进展并按一页纸格式输出"
                value={promoteTriggerHint}
                onChange={(e) => setPromoteTriggerHint(e.target.value)}
              />
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
                marginTop: 4,
              }}
            >
              <button type="button" className="bc-btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="bc-btn primary"
                data-testid="confirm-promote-task-btn"
                disabled={promotingBusy}
                onClick={() => void handleConfirmPromote()}
              >
                <Sparkles size={14} />
                <span>{promotingBusy ? "保存中..." : "确认保存 ✨"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ─── 2. Task Schedule Modal (`⏰ 设为定时任务`) ──────────────────────────
  if (state.kind === "schedule_task") {
    const { task } = state;

    const refreshScheduleList = async (): Promise<void> => {
      try {
        const res = await platformApi.listSchedules();
        setExistingSchedules(res.items);
      } catch {
        // Ignore list refresh error
      }
    };

    const ensureDraftSchedule = async (): Promise<BotScheduleView> => {
      const effectiveTitle = schedTitle.trim() || task.title || "定时巡检任务";
      const effectiveInstruction =
        schedInstruction.trim() || task.goal || task.summary || effectiveTitle;
      const precheckMode = skipIfUnchanged ? "skip_if_unchanged" : "always_run";

      if (draftSchedule) {
        const updated = await platformApi.updateSchedule(
          draftSchedule.schedule_id,
          {
            title: effectiveTitle,
            instruction: effectiveInstruction,
            cadence_kind: schedCadence,
            run_time_local: schedTime,
            timezone: "Asia/Shanghai",
            interval_hours:
              schedCadence === "interval_hours" ? schedIntervalHours : null,
            precheck_mode: precheckMode,
            quiet_when_empty: skipIfUnchanged,
          },
        );
        setDraftSchedule(updated.schedule);
        return updated.schedule;
      }

      const created = await platformApi.createSchedule({
        source_task_id: task.task_id,
        bot_handle: task.assigned_bot.handle,
        ...(task.thread_id ? { target_thread_id: task.thread_id } : {}),
        title: effectiveTitle,
        instruction: effectiveInstruction,
        cadence_kind: schedCadence,
        run_time_local: schedTime,
        timezone: "Asia/Shanghai",
        ...(schedCadence === "interval_hours"
          ? { interval_hours: schedIntervalHours }
          : {}),
        precheck_mode: precheckMode,
        quiet_when_empty: skipIfUnchanged,
      });
      setDraftSchedule(created.schedule);
      return created.schedule;
    };

    const handleTestRun = async (): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("test_run");
      try {
        const sched = await ensureDraftSchedule();
        const res = await platformApi.testRunSchedule(sched.schedule_id);
        setDraftSchedule(res.schedule);
        setLastTestRun(res.run);
        await Promise.all([
          refreshScheduleList(),
          Promise.resolve(onScheduleDataChanged()),
        ]);
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "试跑定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleActivateSchedule = async (): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("activate");
      try {
        const sched = await ensureDraftSchedule();
        const updated = await platformApi.updateSchedule(sched.schedule_id, {
          status: "active",
        });
        setDraftSchedule(updated.schedule);
        await refreshScheduleList();
        await Promise.resolve(onScheduleActivated(updated.schedule));
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "开启定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleToggleExistingSchedule = async (
      item: BotScheduleView,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("toggle");
      try {
        const nextStatus = item.status === "active" ? "paused" : "active";
        const updated = await platformApi.updateSchedule(item.schedule_id, {
          status: nextStatus,
        });
        if (draftSchedule?.schedule_id === item.schedule_id) {
          setDraftSchedule(updated.schedule);
        }
        await refreshScheduleList();
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "切换定时状态失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    return (
      <div
        className="bc-modal-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label="设为定时任务"
      >
        <div
          className="bc-modal"
          data-testid="task-schedule-modal"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 520 }}
        >
          <div className="bc-modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Clock size={18} color="var(--accent-amber)" />
              <span style={{ fontWeight: 800, fontSize: "15.5px" }}>
                ⏰ 设为定时任务（支持先试跑 &amp; 0 消耗静默跳过）
              </span>
            </div>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 11,
              marginTop: 12,
              maxHeight: "74vh",
              overflowY: "auto",
            }}
          >
            <div>
              <label className="bc-field-label">定时任务名称</label>
              <input
                type="text"
                className="bc-field-input"
                data-testid="schedule-title-input"
                value={schedTitle}
                onChange={(e) => setSchedTitle(e.target.value)}
              />
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                gap: 8,
              }}
            >
              <div>
                <label className="bc-field-label">执行频率</label>
                <select
                  className="bc-field-select"
                  data-testid="schedule-cadence-select"
                  value={schedCadence}
                  onChange={(e) =>
                    setSchedCadence(e.target.value as BotScheduleCadenceKind)
                  }
                >
                  <option value="daily">每天</option>
                  <option value="weekdays">每个工作日（周一至周五）</option>
                  <option value="weekly">每周一</option>
                  <option value="interval_hours">每隔几小时</option>
                </select>
              </div>

              {schedCadence === "interval_hours" ? (
                <div>
                  <label className="bc-field-label">间隔小时数</label>
                  <select
                    className="bc-field-select"
                    value={String(schedIntervalHours)}
                    onChange={(e) =>
                      setSchedIntervalHours(Number(e.target.value) || 4)
                    }
                  >
                    <option value="2">每 2 小时</option>
                    <option value="4">每 4 小时</option>
                    <option value="6">每 6 小时</option>
                    <option value="12">每 12 小时</option>
                  </select>
                </div>
              ) : (
                <div>
                  <label className="bc-field-label">执行时间</label>
                  <input
                    type="time"
                    className="bc-field-input"
                    data-testid="schedule-time-input"
                    value={schedTime}
                    onChange={(e) => setSchedTime(e.target.value || "09:00")}
                  />
                </div>
              )}
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                fontSize: "12px",
                color: "var(--text-secondary)",
              }}
            >
              <span>🌍 时区：北京时间 (Asia/Shanghai)</span>
              <span>执行助理：@{task.assigned_bot.handle}</span>
            </div>

            {/* Zero-Token Precheck Checkbox */}
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                padding: "9px 11px",
                borderRadius: 11,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                cursor: "pointer",
                fontSize: "12.5px",
              }}
            >
              <input
                type="checkbox"
                data-testid="schedule-precheck-checkbox"
                checked={skipIfUnchanged}
                onChange={(e) => setSkipIfUnchanged(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <div>
                <div style={{ fontWeight: 700, color: "var(--text-primary)" }}>
                  🍃 无新消息时 0 消耗静默跳过
                </div>
                <div style={{ fontSize: "11.5px", color: "var(--text-secondary)", marginTop: 2 }}>
                  先对比会话最新消息游标，无新动态时 0 Token 自动跳过且不刷屏打扰
                </div>
              </div>
            </label>

            <div>
              <label className="bc-field-label">定时执行要求</label>
              <textarea
                className="bc-field-textarea"
                data-testid="schedule-instruction-input"
                rows={2}
                value={schedInstruction}
                onChange={(e) => setSchedInstruction(e.target.value)}
              />
            </div>

            {/* Live Dry-Run Result Card */}
            {lastTestRun ? (
              <div
                data-testid="schedule-test-run-result"
                style={{
                  padding: "10px 12px",
                  borderRadius: 11,
                  background:
                    lastTestRun.outcome === "skipped_zero_token_precheck"
                      ? "rgba(56, 189, 248, 0.12)"
                      : lastTestRun.outcome === "executed_succeeded"
                        ? "var(--diff-add-bg)"
                        : "var(--diff-del-bg)",
                  border:
                    lastTestRun.outcome === "skipped_zero_token_precheck"
                      ? "1px solid rgba(56, 189, 248, 0.45)"
                      : lastTestRun.outcome === "executed_succeeded"
                        ? "1px solid rgba(16, 185, 129, 0.45)"
                        : "1px solid rgba(244, 63, 94, 0.45)",
                  fontSize: "12.5px",
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontWeight: 800, marginBottom: 3 }}>
                  {lastTestRun.outcome === "skipped_zero_token_precheck"
                    ? "🍃 0 Token 智能省流跳过（消耗 0 Token）"
                    : lastTestRun.outcome === "executed_succeeded"
                      ? `✅ 试跑执行成功（消耗 ${String(lastTestRun.tokens_used)} Tokens）`
                      : "⚠️ 试跑未能完成"}
                </div>
                <div style={{ color: "var(--text-secondary)" }}>
                  {lastTestRun.summary_zh}
                </div>
              </div>
            ) : null}

            {/* Primary Actions: Dry-Run First + Formal Activation */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className="bc-btn"
                data-testid="schedule-test-run-btn"
                disabled={schedBusy !== null}
                onClick={() => void handleTestRun()}
              >
                <Play size={14} />
                <span>
                  {schedBusy === "test_run" ? "试跑中..." : "▶️ 先试跑一次"}
                </span>
              </button>
              <button
                type="button"
                className="bc-btn success"
                data-testid="schedule-activate-btn"
                disabled={schedBusy !== null}
                onClick={() => void handleActivateSchedule()}
              >
                <CheckCircle2 size={14} />
                <span>
                  {schedBusy === "activate"
                    ? "开启中..."
                    : draftSchedule?.status === "active"
                      ? "✅ 定时已开启"
                      : "✅ 正式开启定时"}
                </span>
              </button>
            </div>

            {/* Existing Schedules List with 1-Click Pause / Resume */}
            {existingSchedules.length > 0 ? (
              <div
                data-testid="schedule-existing-list"
                style={{
                  marginTop: 4,
                  paddingTop: 10,
                  borderTop: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div
                  style={{
                    fontSize: "11.5px",
                    fontWeight: 700,
                    color: "var(--text-muted)",
                  }}
                >
                  我的定时任务列表（可随时一键暂停，额度耗尽也永远允许暂停）
                </div>
                {existingSchedules.map((item) => (
                  <div
                    key={item.schedule_id}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 10,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                          fontSize: "12.5px",
                          fontWeight: 700,
                        }}
                      >
                        <span>{item.title}</span>
                        <span
                          className={`bc-task-status-badge ${
                            item.status === "active" ? "delivered" : "stopped"
                          }`}
                        >
                          {item.status === "active" ? "运行中" : "已暂停"}
                        </span>
                      </div>
                      <div
                        style={{
                          fontSize: "11.5px",
                          color: "var(--text-muted)",
                          marginTop: 2,
                        }}
                      >
                        {cadenceLabelZh(
                          item.cadence_kind,
                          item.run_time_local,
                          item.interval_hours,
                        )}{" "}
                        · @{item.bot_handle}
                        {item.latest_run
                          ? item.latest_run.outcome ===
                            "skipped_zero_token_precheck"
                            ? " · 最近：0 Token 智能省流跳过"
                            : " · 最近：已执行"
                          : ""}
                      </div>
                    </div>

                    <button
                      type="button"
                      className="bc-btn sm"
                      data-testid="schedule-toggle-status-btn"
                      disabled={schedBusy !== null}
                      onClick={() => void handleToggleExistingSchedule(item)}
                    >
                      {item.status === "active" ? (
                        <>
                          <Pause size={12} />
                          <span>暂停</span>
                        </>
                      ) : (
                        <>
                          <Play size={12} />
                          <span>恢复</span>
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // ─── 3. Sanitized Template Instantiate Modal (`✨ 照这个做`) ────────────
  const activeTemplate = previewTemplate ?? state.template;

  const handleRunTemplate = async (): Promise<void> => {
    if (instantiatingBusy) return;
    setInstantiatingBusy(true);
    try {
      const res = await platformApi.instantiateTemplate(
        activeTemplate.template_id,
        { slot_values: slotValues },
      );
      await Promise.resolve(onTemplateInstantiated(res));
    } catch (err) {
      onNotifyError?.(
        err instanceof Error ? err.message : "生成专属版本失败",
      );
    } finally {
      setInstantiatingBusy(false);
    }
  };

  return (
    <div
      className="bc-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="照这个做 · 复用脱敏模板"
    >
      <div
        className="bc-modal"
        data-testid="template-instantiate-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 500 }}
      >
        <div className="bc-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} color="var(--accent-sky)" />
            <span style={{ fontWeight: 800, fontSize: "15.5px" }}>
              照这个做 · {activeTemplate.title}
            </span>
          </div>
          <button
            type="button"
            className="bc-hover-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 12,
            marginTop: 12,
          }}
        >
          {/* Mandatory Sanitization & Self-Quota Privacy Banner */}
          <div
            data-testid="template-safety-banner"
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "rgba(16, 185, 129, 0.12)",
              border: "1px solid rgba(16, 185, 129, 0.42)",
              fontSize: "12px",
              lineHeight: 1.5,
              color: "var(--text-primary)",
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
            }}
          >
            <ShieldCheck
              size={16}
              color="var(--accent-green)"
              style={{ flexShrink: 0, marginTop: 2 }}
            />
            <div>
              <div style={{ fontWeight: 700 }}>
                🛡️ 已自动剥离原作者账号凭据、私密文件与目录授权 · 使用你自己的身份与额度运行
              </div>
              {privacyNoticeZh &&
              !privacyNoticeZh.includes("已剥离原作者账号凭据") ? (
                <div
                  style={{
                    fontSize: "11.5px",
                    color: "var(--text-secondary)",
                    marginTop: 2,
                  }}
                >
                  {privacyNoticeZh}
                </div>
              ) : null}
            </div>
          </div>

          <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
            {activeTemplate.summary}
          </div>

          {activeTemplate.slots.map((slot, idx) => (
            <div key={slot.key}>
              <label className="bc-field-label">{slot.label_zh}</label>
              <input
                type="text"
                className="bc-field-input"
                data-testid={`template-slot-input-${String(idx)}`}
                placeholder={slot.placeholder_zh}
                value={slotValues[slot.key] ?? slot.default_value}
                onChange={(e) =>
                  setSlotValues((prev) => ({
                    ...prev,
                    [slot.key]: e.target.value,
                  }))
                }
              />
            </div>
          ))}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
              marginTop: 4,
            }}
          >
            <span style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
              已有 {String(activeTemplate.use_count)} 人复用此模板
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="bc-btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="bc-btn primary"
                data-testid="template-run-btn"
                disabled={instantiatingBusy}
                onClick={() => void handleRunTemplate()}
              >
                <Sparkles size={14} />
                <span>
                  {instantiatingBusy
                    ? "正在生成你的版本..."
                    : "立即生成我的版本"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
