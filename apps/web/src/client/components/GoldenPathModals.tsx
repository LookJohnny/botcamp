import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Pause,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import {
  SCHEDULE_WEEKDAY_OPTIONS,
  buildScheduleTimingPayload,
  buildScheduleUpdatePatch,
  cadenceLabelZh,
  normalizeScheduleWeekday,
} from "../schedule-helpers.js";
import { attachModalFocusTrap } from "../ux-state.js";
import type {
  ActorView,
  BotScheduleCadenceKind,
  BotScheduleRunView,
  BotScheduleView,
  PublicReusableTemplateSummary,
  TaskToBotPromoteMode,
  TaskToBotPromoteResponse,
  TemplateInstantiateResponse,
  ThreadSummary,
  WorkspaceTask,
} from "../types.js";

export type GoldenPathModalState =
  | { readonly kind: "none" }
  | { readonly kind: "promote_task"; readonly task: WorkspaceTask }
  | { readonly kind: "schedule_task"; readonly task: WorkspaceTask }
  | {
      readonly kind: "manage_schedules";
      readonly availableBots?: readonly ActorView[];
      readonly threads?: readonly ThreadSummary[];
    }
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

export { buildScheduleUpdatePatch, cadenceLabelZh };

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
  const [schedWeekday, setSchedWeekday] = useState<number>(1);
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
    "test_run" | "activate" | "toggle" | "edit" | "delete" | null
  >(null);
  const [manageCreateOpen, setManageCreateOpen] = useState(false);
  const [manageBotHandle, setManageBotHandle] = useState("doc_helper");
  const [manageThreadId, setManageThreadId] = useState("");
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(
    null,
  );
  const [confirmDeleteScheduleId, setConfirmDeleteScheduleId] = useState<
    string | null
  >(null);
  const [editSchedTitle, setEditSchedTitle] = useState("");
  const [editSchedInstruction, setEditSchedInstruction] = useState("");
  const [editSchedCadence, setEditSchedCadence] =
    useState<BotScheduleCadenceKind>("weekdays");
  const [editSchedWeekday, setEditSchedWeekday] = useState<number>(1);
  const [editSchedTime, setEditSchedTime] = useState("09:00");
  const [editSchedIntervalHours, setEditSchedIntervalHours] = useState(4);
  const [editSchedUseCron, setEditSchedUseCron] = useState(false);
  const [editSchedCronExpr, setEditSchedCronExpr] = useState("");
  const [editSchedTimingDirty, setEditSchedTimingDirty] = useState(false);
  const [editSchedEnabled, setEditSchedEnabled] = useState(true);
  const modalDialogRef = useRef<HTMLDivElement | null>(null);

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
      setSchedWeekday(1);
      setSchedTime("09:00");
      setSchedIntervalHours(4);
      setSkipIfUnchanged(true);
      setDraftSchedule(null);
      setLastTestRun(null);
      setSchedBusy(null);
      setEditingScheduleId(null);
      setConfirmDeleteScheduleId(null);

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

    if (state.kind === "manage_schedules") {
      setSchedTitle("每日跟进与摘要巡检");
      setSchedInstruction("汇总会话内最新沟通进展，按要点输出行动清单");
      setSchedCadence("weekdays");
      setSchedWeekday(1);
      setSchedTime("09:00");
      setSchedIntervalHours(4);
      setSkipIfUnchanged(true);
      setDraftSchedule(null);
      setLastTestRun(null);
      setSchedBusy(null);
      setEditingScheduleId(null);
      setConfirmDeleteScheduleId(null);
      setManageCreateOpen(false);
      const defaultBot =
        state.availableBots?.find((b) => b.handle !== "guide")?.handle ??
        "doc_helper";
      setManageBotHandle(defaultBot);
      const defaultThread =
        state.threads?.find((t) => t.thread_kind !== "channel")?.thread_id ??
        "";
      setManageThreadId(defaultThread);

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

  useEffect(() => {
    if (state.kind === "none") return undefined;
    return attachModalFocusTrap(modalDialogRef.current);
  }, [state.kind]);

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
        role="presentation"
      >
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="promote-task-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-promote-task-heading"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 480 }}
        >
          <div className="bc-modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <BookmarkPlus size={18} color="var(--accent-sky)" />
              <span
                id="bc-promote-task-heading"
                style={{ fontWeight: 800, fontSize: "15.5px" }}
              >
                以后交给它 · 一键沉淀本次修改经验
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
                <label className="bc-field-label" htmlFor="bc-promote-bot-name-input">
                  新专属小助理名称
                </label>
                <input
                  id="bc-promote-bot-name-input"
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
              <label
                className="bc-field-label"
                htmlFor="bc-promote-trigger-hint-input"
              >
                补充触发场景提示（选填）
              </label>
              <input
                id="bc-promote-trigger-hint-input"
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
                <span>{promotingBusy ? "保存中..." : "确认保存"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ─── 2B. Global Scheduled Tasks Manager Modal (`定时任务管理`) ────────────
  if (state.kind === "manage_schedules") {
    const botsList = (state.availableBots ?? []).filter(
      (b) => b.kind === "bot" && b.handle !== "guide",
    );
    const targetThreads = (state.threads ?? []).filter(
      (t) => t.thread_kind !== "channel",
    );

    const refreshScheduleList = async (): Promise<void> => {
      try {
        const res = await platformApi.listSchedules();
        setExistingSchedules(res.items);
      } catch {
        // Ignore list refresh error
      }
    };

    const beginEditSchedule = (item: BotScheduleView): void => {
      const existingCron = (item.cron_expr ?? "").trim();
      setConfirmDeleteScheduleId(null);
      setEditingScheduleId(item.schedule_id);
      setEditSchedTitle(item.title);
      setEditSchedInstruction(item.instruction || item.prompt || "");
      setEditSchedCadence(item.cadence_kind);
      setEditSchedWeekday(normalizeScheduleWeekday(item.weekday));
      setEditSchedTime(item.run_time_local || "09:00");
      setEditSchedIntervalHours(item.interval_hours ?? 4);
      setEditSchedCronExpr(existingCron);
      setEditSchedUseCron(existingCron.length > 0);
      setEditSchedTimingDirty(false);
      setEditSchedEnabled(
        item.enabled !== undefined ? item.enabled : item.status === "active",
      );
    };

    const handleSaveScheduleEdit = async (
      scheduleId: string,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      if (editSchedTimingDirty && editSchedUseCron && !editSchedCronExpr.trim()) {
        onNotifyError?.("请输入有效的 5 段 Cron 表达式");
        return;
      }
      setSchedBusy("edit");
      try {
        await platformApi.updateSchedule(
          scheduleId,
          buildScheduleUpdatePatch({
            title: editSchedTitle,
            instruction: editSchedInstruction,
            enabled: editSchedEnabled,
            timingChanged: editSchedTimingDirty,
            useCron: editSchedUseCron,
            cronExpr: editSchedCronExpr,
            cadence: editSchedCadence,
            runTimeLocal: editSchedTime,
            weekday: editSchedWeekday,
            intervalHours: editSchedIntervalHours,
          }),
        );
        setEditingScheduleId(null);
        setEditSchedTimingDirty(false);
        await Promise.all([
          refreshScheduleList(),
          Promise.resolve(onScheduleDataChanged()),
        ]);
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "修改定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleDeleteScheduleItem = async (
      item: BotScheduleView,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("delete");
      try {
        await platformApi.deleteSchedule(item.schedule_id);
        setConfirmDeleteScheduleId((curr) =>
          curr === item.schedule_id ? null : curr,
        );
        if (editingScheduleId === item.schedule_id) {
          setEditingScheduleId(null);
        }
        await Promise.all([
          refreshScheduleList(),
          Promise.resolve(onScheduleDataChanged()),
        ]);
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "删除定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleToggleItem = async (item: BotScheduleView): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("toggle");
      try {
        const nextStatus = item.status === "active" ? "paused" : "active";
        await platformApi.updateSchedule(item.schedule_id, {
          status: nextStatus,
        });
        await refreshScheduleList();
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "切换定时状态失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleTestRunExisting = async (
      item: BotScheduleView,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("test_run");
      try {
        const res = await platformApi.testRunSchedule(item.schedule_id);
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

    const handleCreateNewSchedule = async (): Promise<void> => {
      if (schedBusy !== null) return;
      const cleanTitle = schedTitle.trim() || "定期巡检任务";
      const cleanInstr = schedInstruction.trim() || cleanTitle;
      setSchedBusy("activate");
      try {
        const created = await platformApi.createSchedule({
          bot_handle: manageBotHandle || "doc_helper",
          ...(manageThreadId ? { target_thread_id: manageThreadId } : {}),
          title: cleanTitle,
          instruction: cleanInstr,
          ...buildScheduleTimingPayload({
            cadence: schedCadence,
            runTimeLocal: schedTime,
            weekday: schedWeekday,
            intervalHours: schedIntervalHours,
          }),
          timezone: "Asia/Shanghai",
          precheck_mode: skipIfUnchanged ? "skip_if_unchanged" : "always_run",
          quiet_when_empty: skipIfUnchanged,
          activate_immediately: true,
        });
        setManageCreateOpen(false);
        await refreshScheduleList();
        await Promise.resolve(onScheduleActivated(created.schedule));
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "创建定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    return (
      <div
        className="bc-modal-backdrop"
        onClick={onClose}
        role="presentation"
      >
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="schedules-manager-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-schedules-manager-heading"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 560 }}
        >
          <div className="bc-modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Clock size={18} color="var(--accent-amber)" />
              <span
                id="bc-schedules-manager-heading"
                style={{ fontWeight: 800, fontSize: "15.5px" }}
              >
                定时任务管理
              </span>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="bc-btn sm"
                data-testid="toggle-create-schedule-form-btn"
                onClick={() => setManageCreateOpen((prev) => !prev)}
              >
                <Plus size={13} />
                <span>{manageCreateOpen ? "收起新建" : "新建定时任务"}</span>
              </button>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={onClose}
                aria-label="关闭"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 10,
              marginTop: 10,
              maxHeight: "74vh",
              overflowY: "auto",
            }}
          >
            {manageCreateOpen ? (
              <div
                style={{
                  padding: "11px 12px",
                  borderRadius: 11,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                <div>
                  <label
                    className="bc-field-label"
                    htmlFor="bc-manage-schedule-title-input"
                  >
                    定时任务名称
                  </label>
                  <input
                    id="bc-manage-schedule-title-input"
                    type="text"
                    className="bc-field-input"
                    data-testid="manage-schedule-title-input"
                    value={schedTitle}
                    onChange={(e) => setSchedTitle(e.target.value)}
                  />
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 1fr",
                    gap: 8,
                  }}
                >
                  <div>
                    <label
                      className="bc-field-label"
                      htmlFor="bc-manage-schedule-bot-select"
                    >
                      执行助理
                    </label>
                    <select
                      id="bc-manage-schedule-bot-select"
                      className="bc-field-select"
                      value={manageBotHandle}
                      onChange={(e) => setManageBotHandle(e.target.value)}
                    >
                      {botsList.length > 0 ? (
                        botsList.map((b) => (
                          <option key={b.handle} value={b.handle}>
                            {b.display_name} (@{b.handle})
                          </option>
                        ))
                      ) : (
                        <option value="doc_helper">文档助手 (@doc_helper)</option>
                      )}
                    </select>
                  </div>
                  <div>
                    <label
                      className="bc-field-label"
                      htmlFor="bc-manage-schedule-thread-select"
                    >
                      投递目标会话
                    </label>
                    <select
                      id="bc-manage-schedule-thread-select"
                      className="bc-field-select"
                      value={manageThreadId}
                      onChange={(e) => setManageThreadId(e.target.value)}
                    >
                      {targetThreads.map((t) => (
                        <option key={t.thread_id} value={t.thread_id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns:
                      schedCadence === "weekly"
                        ? "repeat(auto-fit, minmax(130px, 1fr))"
                        : "1fr 1fr",
                    gap: 8,
                  }}
                >
                  <div>
                    <label
                      className="bc-field-label"
                      htmlFor="bc-manage-schedule-cadence-select"
                    >
                      执行频率
                    </label>
                    <select
                      id="bc-manage-schedule-cadence-select"
                      className="bc-field-select"
                      value={schedCadence}
                      onChange={(e) =>
                        setSchedCadence(
                          e.target.value as BotScheduleCadenceKind,
                        )
                      }
                    >
                      <option value="daily">每天</option>
                      <option value="weekdays">每个工作日（周一至周五）</option>
                      <option value="weekly">每周</option>
                      <option value="interval_hours">每隔几小时</option>
                    </select>
                  </div>
                  {schedCadence === "weekly" ? (
                    <div>
                      <label
                        className="bc-field-label"
                        htmlFor="bc-manage-schedule-weekday-select"
                      >
                        执行星期
                      </label>
                      <select
                        id="bc-manage-schedule-weekday-select"
                        className="bc-field-select"
                        data-testid="manage-schedule-weekday-select"
                        value={String(schedWeekday)}
                        onChange={(e) =>
                          setSchedWeekday(
                            normalizeScheduleWeekday(Number(e.target.value)),
                          )
                        }
                      >
                        {SCHEDULE_WEEKDAY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={String(opt.value)}>
                            {opt.optionZh}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                  {schedCadence === "interval_hours" ? (
                    <div>
                      <label
                        className="bc-field-label"
                        htmlFor="bc-manage-schedule-interval-select"
                      >
                        间隔小时数
                      </label>
                      <select
                        id="bc-manage-schedule-interval-select"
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
                      <label
                        className="bc-field-label"
                        htmlFor="bc-manage-schedule-time-input"
                      >
                        执行时间
                      </label>
                      <input
                        id="bc-manage-schedule-time-input"
                        type="time"
                        className="bc-field-input"
                        value={schedTime}
                        onChange={(e) =>
                          setSchedTime(e.target.value || "09:00")
                        }
                      />
                    </div>
                  )}
                </div>
                <div>
                  <label
                    className="bc-field-label"
                    htmlFor="bc-manage-schedule-instruction-input"
                  >
                    定时执行要求
                  </label>
                  <textarea
                    id="bc-manage-schedule-instruction-input"
                    className="bc-field-textarea"
                    rows={2}
                    value={schedInstruction}
                    onChange={(e) => setSchedInstruction(e.target.value)}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    onClick={() => setManageCreateOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="manage-create-schedule-submit-btn"
                    disabled={schedBusy !== null || !schedTitle.trim()}
                    onClick={() => void handleCreateNewSchedule()}
                  >
                    <CheckCircle2 size={13} />
                    <span>
                      {schedBusy === "activate" ? "创建中..." : "创建并开启"}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}

            {lastTestRun ? (
              <div
                data-testid="schedule-test-run-result"
                style={{
                  padding: "9px 11px",
                  borderRadius: 10,
                  background: "var(--bg-elevated)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "12.5px",
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 2 }}>
                  {lastTestRun.outcome === "skipped_zero_token_precheck"
                    ? "0 Token 智能省流跳过（消耗 0 Token）"
                    : lastTestRun.outcome === "executed_succeeded"
                      ? `试跑执行成功（消耗 ${String(lastTestRun.tokens_used)} Tokens）`
                      : "试跑未能完成"}
                </div>
                <div style={{ color: "var(--text-secondary)" }}>
                  {lastTestRun.summary_zh}
                </div>
              </div>
            ) : null}

            {existingSchedules.length === 0 ? (
              <div
                style={{
                  padding: "24px 14px",
                  textAlign: "center",
                  color: "var(--text-muted)",
                  fontSize: "13px",
                }}
              >
                当前暂无定时任务。你可以在任意交付成果上点「设为定时任务」，或点击右上角「新建定时任务」。
              </div>
            ) : (
              <div
                data-testid="schedule-existing-list"
                style={{ display: "flex", flexDirection: "column", gap: 7 }}
              >
                {existingSchedules.map((item) => {
                  const isEditingThis = editingScheduleId === item.schedule_id;
                  return (
                    <div
                      key={item.schedule_id}
                      data-testid={`schedule-row-${item.schedule_id}`}
                      style={{
                        padding: "9px 11px",
                        borderRadius: 10,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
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
                              fontSize: "13px",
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
                              item.weekday,
                              item.cron_expr,
                              item.interval_minutes,
                            )}{" "}
                            · @{item.bot_handle}
                            {item.target_thread_title
                              ? ` · ${item.target_thread_title}`
                              : ""}
                            {item.latest_run
                              ? item.latest_run.outcome ===
                                "skipped_zero_token_precheck"
                                ? " · 最近：0 Token 智能省流跳过"
                                : " · 最近：已执行"
                              : ""}
                          </div>
                        </div>

                        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            data-testid={`schedule-run-now-btn-${item.schedule_id}`}
                            disabled={schedBusy !== null}
                            onClick={() => void handleTestRunExisting(item)}
                          >
                            <Play size={12} />
                            <span>试跑</span>
                          </button>
                          <button
                            type="button"
                            className="bc-btn sm"
                            data-testid="schedule-toggle-status-btn"
                            disabled={schedBusy !== null}
                            onClick={() => void handleToggleItem(item)}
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
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            data-testid={`schedule-edit-btn-${item.schedule_id}`}
                            disabled={schedBusy !== null}
                            onClick={() =>
                              isEditingThis
                                ? setEditingScheduleId(null)
                                : beginEditSchedule(item)
                            }
                          >
                            <Pencil size={12} />
                            <span>编辑</span>
                          </button>
                          <button
                            type="button"
                            className="bc-btn sm danger"
                            data-testid={`schedule-delete-btn-${item.schedule_id}`}
                            disabled={schedBusy !== null}
                            onClick={() => {
                              setEditingScheduleId((curr) =>
                                curr === item.schedule_id ? null : curr,
                              );
                              setConfirmDeleteScheduleId((curr) =>
                                curr === item.schedule_id
                                  ? null
                                  : item.schedule_id,
                              );
                            }}
                          >
                            <Trash2 size={12} />
                            <span>删除</span>
                          </button>
                        </div>
                      </div>

                      {confirmDeleteScheduleId === item.schedule_id ? (
                        <div
                          className="bc-post-delete-confirm-bar"
                          data-testid={`delete-schedule-confirm-bar-${item.schedule_id}`}
                          role="alert"
                        >
                          <span>
                            确定要删除定时任务「{item.title}」吗？删除后不可恢复。
                          </span>
                          <div className="bc-post-delete-confirm-actions">
                            <button
                              type="button"
                              className="bc-btn sm ghost"
                              data-testid={`cancel-delete-schedule-btn-${item.schedule_id}`}
                              disabled={schedBusy !== null}
                              onClick={() => setConfirmDeleteScheduleId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="bc-btn sm danger"
                              data-testid={`confirm-delete-schedule-btn-${item.schedule_id}`}
                              disabled={schedBusy !== null}
                              onClick={() =>
                                void handleDeleteScheduleItem(item)
                              }
                            >
                              {schedBusy === "delete" ? "删除中..." : "确认删除"}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {isEditingThis ? (
                        <div
                          data-testid={`schedule-edit-form-${item.schedule_id}`}
                          style={{
                            paddingTop: 8,
                            borderTop: "1px solid var(--border-subtle)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div>
                            <label
                              className="bc-field-label"
                              htmlFor={`bc-sched-edit-title-${item.schedule_id}`}
                            >
                              任务标题
                            </label>
                            <input
                              id={`bc-sched-edit-title-${item.schedule_id}`}
                              type="text"
                              className="bc-field-input"
                              data-testid="schedule-edit-title-input"
                              value={editSchedTitle}
                              onChange={(e) => setEditSchedTitle(e.target.value)}
                            />
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns:
                                !editSchedUseCron && editSchedCadence === "weekly"
                                  ? "repeat(auto-fit, minmax(130px, 1fr))"
                                  : "1fr 1fr",
                              gap: 8,
                            }}
                          >
                            <div>
                              <label
                                className="bc-field-label"
                                htmlFor={`bc-sched-edit-cadence-${item.schedule_id}`}
                              >
                                执行频率
                              </label>
                              <select
                                id={`bc-sched-edit-cadence-${item.schedule_id}`}
                                className="bc-field-select"
                                data-testid="schedule-edit-cadence-select"
                                value={
                                  editSchedUseCron ? "cron" : editSchedCadence
                                }
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  setEditSchedTimingDirty(true);
                                  if (nextVal === "cron") {
                                    setEditSchedUseCron(true);
                                  } else {
                                    setEditSchedUseCron(false);
                                    setEditSchedCadence(
                                      nextVal as BotScheduleCadenceKind,
                                    );
                                  }
                                }}
                              >
                                <option value="daily">每天</option>
                                <option value="weekdays">每个工作日（周一至周五）</option>
                                <option value="weekly">每周</option>
                                <option value="interval_hours">每隔几小时</option>
                                <option value="cron">Cron 表达式</option>
                              </select>
                            </div>
                            {editSchedUseCron ? (
                              <div>
                                <label
                                  className="bc-field-label"
                                  htmlFor={`bc-sched-edit-cron-${item.schedule_id}`}
                                >
                                  Cron 表达式
                                </label>
                                <input
                                  id={`bc-sched-edit-cron-${item.schedule_id}`}
                                  type="text"
                                  className="bc-field-input"
                                  data-testid="schedule-edit-cron-input"
                                  placeholder="例如 15 9 * * 1"
                                  value={editSchedCronExpr}
                                  onChange={(e) => {
                                    setEditSchedCronExpr(e.target.value);
                                    setEditSchedTimingDirty(true);
                                  }}
                                />
                              </div>
                            ) : (
                              <>
                                {editSchedCadence === "weekly" ? (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-weekday-${item.schedule_id}`}
                                    >
                                      执行星期
                                    </label>
                                    <select
                                      id={`bc-sched-edit-weekday-${item.schedule_id}`}
                                      className="bc-field-select"
                                      data-testid="schedule-edit-weekday-select"
                                      value={String(editSchedWeekday)}
                                      onChange={(e) => {
                                        setEditSchedWeekday(
                                          normalizeScheduleWeekday(
                                            Number(e.target.value),
                                          ),
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    >
                                      {SCHEDULE_WEEKDAY_OPTIONS.map((opt) => (
                                        <option
                                          key={opt.value}
                                          value={String(opt.value)}
                                        >
                                          {opt.optionZh}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : null}
                                {editSchedCadence === "interval_hours" ? (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-interval-${item.schedule_id}`}
                                    >
                                      间隔小时数
                                    </label>
                                    <select
                                      id={`bc-sched-edit-interval-${item.schedule_id}`}
                                      className="bc-field-select"
                                      value={String(editSchedIntervalHours)}
                                      onChange={(e) => {
                                        setEditSchedIntervalHours(
                                          Number(e.target.value) || 4,
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    >
                                      <option value="2">每 2 小时</option>
                                      <option value="4">每 4 小时</option>
                                      <option value="6">每 6 小时</option>
                                      <option value="12">每 12 小时</option>
                                    </select>
                                  </div>
                                ) : (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-time-${item.schedule_id}`}
                                    >
                                      执行时间
                                    </label>
                                    <input
                                      id={`bc-sched-edit-time-${item.schedule_id}`}
                                      type="time"
                                      className="bc-field-input"
                                      data-testid="schedule-edit-time-input"
                                      value={editSchedTime}
                                      onChange={(e) => {
                                        setEditSchedTime(
                                          e.target.value || "09:00",
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    />
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          <div>
                            <label
                              className="bc-field-label"
                              htmlFor={`bc-sched-edit-prompt-${item.schedule_id}`}
                            >
                              执行指令 / 提示词
                            </label>
                            <textarea
                              id={`bc-sched-edit-prompt-${item.schedule_id}`}
                              className="bc-field-textarea"
                              data-testid="schedule-edit-prompt-input"
                              rows={2}
                              value={editSchedInstruction}
                              onChange={(e) =>
                                setEditSchedInstruction(e.target.value)
                              }
                            />
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <label
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 6,
                                fontSize: "12.5px",
                                cursor: "pointer",
                              }}
                            >
                              <input
                                type="checkbox"
                                data-testid="schedule-edit-enabled-checkbox"
                                checked={editSchedEnabled}
                                onChange={(e) =>
                                  setEditSchedEnabled(e.target.checked)
                                }
                              />
                              <span>启用该定时任务</span>
                            </label>
                            <div style={{ display: "inline-flex", gap: 6 }}>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                onClick={() => setEditingScheduleId(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid="schedule-edit-save-btn"
                                disabled={
                                  schedBusy !== null || !editSchedTitle.trim()
                                }
                                onClick={() =>
                                  void handleSaveScheduleEdit(item.schedule_id)
                                }
                              >
                                {schedBusy === "edit" ? "保存中..." : "保存修改"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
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
            ...buildScheduleTimingPayload({
              cadence: schedCadence,
              runTimeLocal: schedTime,
              weekday: schedWeekday,
              intervalHours: schedIntervalHours,
            }),
            timezone: "Asia/Shanghai",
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
        ...buildScheduleTimingPayload({
          cadence: schedCadence,
          runTimeLocal: schedTime,
          weekday: schedWeekday,
          intervalHours: schedIntervalHours,
        }),
        timezone: "Asia/Shanghai",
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

    const beginEditExistingSchedule = (item: BotScheduleView): void => {
      const existingCron = (item.cron_expr ?? "").trim();
      setConfirmDeleteScheduleId(null);
      setEditingScheduleId(item.schedule_id);
      setEditSchedTitle(item.title);
      setEditSchedInstruction(item.instruction || item.prompt || "");
      setEditSchedCadence(item.cadence_kind);
      setEditSchedWeekday(normalizeScheduleWeekday(item.weekday));
      setEditSchedTime(item.run_time_local || "09:00");
      setEditSchedIntervalHours(item.interval_hours ?? 4);
      setEditSchedCronExpr(existingCron);
      setEditSchedUseCron(existingCron.length > 0);
      setEditSchedTimingDirty(false);
      setEditSchedEnabled(
        item.enabled !== undefined ? item.enabled : item.status === "active",
      );
    };

    const handleSaveExistingScheduleEdit = async (
      scheduleId: string,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      if (editSchedTimingDirty && editSchedUseCron && !editSchedCronExpr.trim()) {
        onNotifyError?.("请输入有效的 5 段 Cron 表达式");
        return;
      }
      setSchedBusy("edit");
      try {
        const updated = await platformApi.updateSchedule(
          scheduleId,
          buildScheduleUpdatePatch({
            title: editSchedTitle,
            instruction: editSchedInstruction,
            enabled: editSchedEnabled,
            timingChanged: editSchedTimingDirty,
            useCron: editSchedUseCron,
            cronExpr: editSchedCronExpr,
            cadence: editSchedCadence,
            runTimeLocal: editSchedTime,
            weekday: editSchedWeekday,
            intervalHours: editSchedIntervalHours,
          }),
        );
        if (draftSchedule?.schedule_id === scheduleId) {
          setDraftSchedule(updated.schedule);
        }
        setEditingScheduleId(null);
        setEditSchedTimingDirty(false);
        await Promise.all([
          refreshScheduleList(),
          Promise.resolve(onScheduleDataChanged()),
        ]);
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "修改定时任务失败",
        );
      } finally {
        setSchedBusy(null);
      }
    };

    const handleDeleteExistingSchedule = async (
      item: BotScheduleView,
    ): Promise<void> => {
      if (schedBusy !== null) return;
      setSchedBusy("delete");
      try {
        await platformApi.deleteSchedule(item.schedule_id);
        setConfirmDeleteScheduleId((curr) =>
          curr === item.schedule_id ? null : curr,
        );
        if (draftSchedule?.schedule_id === item.schedule_id) {
          setDraftSchedule(null);
        }
        if (editingScheduleId === item.schedule_id) {
          setEditingScheduleId(null);
        }
        await Promise.all([
          refreshScheduleList(),
          Promise.resolve(onScheduleDataChanged()),
        ]);
      } catch (err) {
        onNotifyError?.(
          err instanceof Error ? err.message : "删除定时任务失败",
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
        role="presentation"
      >
        <div
          ref={modalDialogRef}
          tabIndex={-1}
          className="bc-modal"
          data-testid="task-schedule-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bc-task-schedule-heading"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: 520 }}
        >
          <div className="bc-modal-header">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Clock size={18} color="var(--accent-amber)" />
              <span
                id="bc-task-schedule-heading"
                style={{ fontWeight: 800, fontSize: "15.5px" }}
              >
                设为定时任务（支持先试跑 &amp; 0 消耗静默跳过）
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
              <label className="bc-field-label" htmlFor="bc-schedule-title-input">
                定时任务名称
              </label>
              <input
                id="bc-schedule-title-input"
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
                gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                gap: 8,
              }}
            >
              <div>
                <label
                  className="bc-field-label"
                  htmlFor="bc-schedule-cadence-select"
                >
                  执行频率
                </label>
                <select
                  id="bc-schedule-cadence-select"
                  className="bc-field-select"
                  data-testid="schedule-cadence-select"
                  value={schedCadence}
                  onChange={(e) =>
                    setSchedCadence(e.target.value as BotScheduleCadenceKind)
                  }
                >
                  <option value="daily">每天</option>
                  <option value="weekdays">每个工作日（周一至周五）</option>
                  <option value="weekly">每周</option>
                  <option value="interval_hours">每隔几小时</option>
                </select>
              </div>

              {schedCadence === "weekly" ? (
                <div>
                  <label
                    className="bc-field-label"
                    htmlFor="bc-schedule-weekday-select"
                  >
                    执行星期
                  </label>
                  <select
                    id="bc-schedule-weekday-select"
                    className="bc-field-select"
                    data-testid="schedule-weekday-select"
                    value={String(schedWeekday)}
                    onChange={(e) =>
                      setSchedWeekday(
                        normalizeScheduleWeekday(Number(e.target.value)),
                      )
                    }
                  >
                    {SCHEDULE_WEEKDAY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={String(opt.value)}>
                        {opt.optionZh}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {schedCadence === "interval_hours" ? (
                <div>
                  <label
                    className="bc-field-label"
                    htmlFor="bc-schedule-interval-select"
                  >
                    间隔小时数
                  </label>
                  <select
                    id="bc-schedule-interval-select"
                    className="bc-field-select"
                    data-testid="schedule-interval-select"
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
                  <label
                    className="bc-field-label"
                    htmlFor="bc-schedule-time-input"
                  >
                    执行时间
                  </label>
                  <input
                    id="bc-schedule-time-input"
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
              <label
                className="bc-field-label"
                htmlFor="bc-schedule-instruction-input"
              >
                定时执行要求
              </label>
              <textarea
                id="bc-schedule-instruction-input"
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
                  {schedBusy === "test_run" ? "试跑中..." : "先试跑一次"}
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
                      ? "定时已开启"
                      : "正式开启定时"}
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
                {existingSchedules.map((item) => {
                  const isEditingThis = editingScheduleId === item.schedule_id;
                  return (
                    <div
                      key={item.schedule_id}
                      data-testid={`schedule-row-${item.schedule_id}`}
                      style={{
                        padding: "8px 10px",
                        borderRadius: 10,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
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
                              item.weekday,
                              item.cron_expr,
                              item.interval_minutes,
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

                        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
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
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            data-testid={`schedule-edit-btn-${item.schedule_id}`}
                            disabled={schedBusy !== null}
                            onClick={() =>
                              isEditingThis
                                ? setEditingScheduleId(null)
                                : beginEditExistingSchedule(item)
                            }
                          >
                            <Pencil size={12} />
                            <span>编辑</span>
                          </button>
                          <button
                            type="button"
                            className="bc-btn sm danger"
                            data-testid={`schedule-delete-btn-${item.schedule_id}`}
                            disabled={schedBusy !== null}
                            onClick={() => {
                              setEditingScheduleId((curr) =>
                                curr === item.schedule_id ? null : curr,
                              );
                              setConfirmDeleteScheduleId((curr) =>
                                curr === item.schedule_id
                                  ? null
                                  : item.schedule_id,
                              );
                            }}
                          >
                            <Trash2 size={12} />
                            <span>删除</span>
                          </button>
                        </div>
                      </div>

                      {confirmDeleteScheduleId === item.schedule_id ? (
                        <div
                          className="bc-post-delete-confirm-bar"
                          data-testid={`delete-schedule-confirm-bar-${item.schedule_id}`}
                          role="alert"
                        >
                          <span>
                            确定要删除定时任务「{item.title}」吗？删除后不可恢复。
                          </span>
                          <div className="bc-post-delete-confirm-actions">
                            <button
                              type="button"
                              className="bc-btn sm ghost"
                              data-testid={`cancel-delete-schedule-btn-${item.schedule_id}`}
                              disabled={schedBusy !== null}
                              onClick={() => setConfirmDeleteScheduleId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="bc-btn sm danger"
                              data-testid={`confirm-delete-schedule-btn-${item.schedule_id}`}
                              disabled={schedBusy !== null}
                              onClick={() =>
                                void handleDeleteExistingSchedule(item)
                              }
                            >
                              {schedBusy === "delete" ? "删除中..." : "确认删除"}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {isEditingThis ? (
                        <div
                          data-testid={`schedule-edit-form-${item.schedule_id}`}
                          style={{
                            paddingTop: 8,
                            borderTop: "1px solid var(--border-subtle)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div>
                            <label
                              className="bc-field-label"
                              htmlFor={`bc-sched-edit-title-${item.schedule_id}`}
                            >
                              任务标题
                            </label>
                            <input
                              id={`bc-sched-edit-title-${item.schedule_id}`}
                              type="text"
                              className="bc-field-input"
                              data-testid="schedule-edit-title-input"
                              value={editSchedTitle}
                              onChange={(e) => setEditSchedTitle(e.target.value)}
                            />
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns:
                                !editSchedUseCron && editSchedCadence === "weekly"
                                  ? "repeat(auto-fit, minmax(130px, 1fr))"
                                  : "1fr 1fr",
                              gap: 8,
                            }}
                          >
                            <div>
                              <label
                                className="bc-field-label"
                                htmlFor={`bc-sched-edit-cadence-${item.schedule_id}`}
                              >
                                执行频率
                              </label>
                              <select
                                id={`bc-sched-edit-cadence-${item.schedule_id}`}
                                className="bc-field-select"
                                data-testid="schedule-edit-cadence-select"
                                value={
                                  editSchedUseCron ? "cron" : editSchedCadence
                                }
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  setEditSchedTimingDirty(true);
                                  if (nextVal === "cron") {
                                    setEditSchedUseCron(true);
                                  } else {
                                    setEditSchedUseCron(false);
                                    setEditSchedCadence(
                                      nextVal as BotScheduleCadenceKind,
                                    );
                                  }
                                }}
                              >
                                <option value="daily">每天</option>
                                <option value="weekdays">每个工作日（周一至周五）</option>
                                <option value="weekly">每周</option>
                                <option value="interval_hours">每隔几小时</option>
                                <option value="cron">Cron 表达式</option>
                              </select>
                            </div>
                            {editSchedUseCron ? (
                              <div>
                                <label
                                  className="bc-field-label"
                                  htmlFor={`bc-sched-edit-cron-${item.schedule_id}`}
                                >
                                  Cron 表达式
                                </label>
                                <input
                                  id={`bc-sched-edit-cron-${item.schedule_id}`}
                                  type="text"
                                  className="bc-field-input"
                                  data-testid="schedule-edit-cron-input"
                                  placeholder="例如 15 9 * * 1"
                                  value={editSchedCronExpr}
                                  onChange={(e) => {
                                    setEditSchedCronExpr(e.target.value);
                                    setEditSchedTimingDirty(true);
                                  }}
                                />
                              </div>
                            ) : (
                              <>
                                {editSchedCadence === "weekly" ? (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-weekday-${item.schedule_id}`}
                                    >
                                      执行星期
                                    </label>
                                    <select
                                      id={`bc-sched-edit-weekday-${item.schedule_id}`}
                                      className="bc-field-select"
                                      data-testid="schedule-edit-weekday-select"
                                      value={String(editSchedWeekday)}
                                      onChange={(e) => {
                                        setEditSchedWeekday(
                                          normalizeScheduleWeekday(
                                            Number(e.target.value),
                                          ),
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    >
                                      {SCHEDULE_WEEKDAY_OPTIONS.map((opt) => (
                                        <option
                                          key={opt.value}
                                          value={String(opt.value)}
                                        >
                                          {opt.optionZh}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : null}
                                {editSchedCadence === "interval_hours" ? (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-interval-${item.schedule_id}`}
                                    >
                                      间隔小时数
                                    </label>
                                    <select
                                      id={`bc-sched-edit-interval-${item.schedule_id}`}
                                      className="bc-field-select"
                                      value={String(editSchedIntervalHours)}
                                      onChange={(e) => {
                                        setEditSchedIntervalHours(
                                          Number(e.target.value) || 4,
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    >
                                      <option value="2">每 2 小时</option>
                                      <option value="4">每 4 小时</option>
                                      <option value="6">每 6 小时</option>
                                      <option value="12">每 12 小时</option>
                                    </select>
                                  </div>
                                ) : (
                                  <div>
                                    <label
                                      className="bc-field-label"
                                      htmlFor={`bc-sched-edit-time-${item.schedule_id}`}
                                    >
                                      执行时间
                                    </label>
                                    <input
                                      id={`bc-sched-edit-time-${item.schedule_id}`}
                                      type="time"
                                      className="bc-field-input"
                                      data-testid="schedule-edit-time-input"
                                      value={editSchedTime}
                                      onChange={(e) => {
                                        setEditSchedTime(
                                          e.target.value || "09:00",
                                        );
                                        setEditSchedTimingDirty(true);
                                      }}
                                    />
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                          <div>
                            <label
                              className="bc-field-label"
                              htmlFor={`bc-sched-edit-prompt-${item.schedule_id}`}
                            >
                              执行指令 / 提示词
                            </label>
                            <textarea
                              id={`bc-sched-edit-prompt-${item.schedule_id}`}
                              className="bc-field-textarea"
                              data-testid="schedule-edit-prompt-input"
                              rows={2}
                              value={editSchedInstruction}
                              onChange={(e) =>
                                setEditSchedInstruction(e.target.value)
                              }
                            />
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <label
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 6,
                                fontSize: "12.5px",
                                cursor: "pointer",
                              }}
                            >
                              <input
                                type="checkbox"
                                data-testid="schedule-edit-enabled-checkbox"
                                checked={editSchedEnabled}
                                onChange={(e) =>
                                  setEditSchedEnabled(e.target.checked)
                                }
                              />
                              <span>启用该定时任务</span>
                            </label>
                            <div style={{ display: "inline-flex", gap: 6 }}>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                onClick={() => setEditingScheduleId(null)}
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid="schedule-edit-save-btn"
                                disabled={
                                  schedBusy !== null || !editSchedTitle.trim()
                                }
                                onClick={() =>
                                  void handleSaveExistingScheduleEdit(
                                    item.schedule_id,
                                  )
                                }
                              >
                                {schedBusy === "edit" ? "保存中..." : "保存修改"}
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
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
      role="presentation"
    >
      <div
        ref={modalDialogRef}
        tabIndex={-1}
        className="bc-modal"
        data-testid="template-instantiate-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc-template-instantiate-heading"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 500 }}
      >
        <div className="bc-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={18} color="var(--accent-sky)" />
            <span
              id="bc-template-instantiate-heading"
              style={{ fontWeight: 800, fontSize: "15.5px" }}
            >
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
              <label
                className="bc-field-label"
                htmlFor={`bc-template-slot-${slot.key}`}
              >
                {slot.label_zh}
              </label>
              <input
                id={`bc-template-slot-${slot.key}`}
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
