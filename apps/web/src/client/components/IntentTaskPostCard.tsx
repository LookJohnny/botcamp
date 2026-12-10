import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  Clock,
  Lock,
  Send,
  User,
  X,
} from "lucide-react";
import {
  CLI_MEMORY_CADENCE_OPTIONS,
  buildCliIntentSchedulePayload,
  formatCliCadenceSummaryZh,
  isValidCliRunTimeLocal,
} from "../cli-memory-helpers.js";
import type { CliTriggerTimingDraft } from "../cli-memory-helpers.js";
import {
  QUICK_CADENCE_OPTIONS,
  buildIntentTaskPostModel,
  buildMilestoneAdvancePrompt,
  buildStrategyFocusPrompt,
  isIntentScheduled,
  recommendedCadenceSummaryZh,
} from "../intent-generative-ui.js";
import type {
  ConversationSketchModel,
  IntentPreviewModel,
  MilestoneBoardModel,
  QuickCadenceKind,
  ScheduleDialModel,
  SiteHealthModel,
  StrategyCompareModel,
} from "../intent-generative-ui.js";
import { SCHEDULE_WEEKDAY_OPTIONS } from "../schedule-helpers.js";
import type {
  CliDiscoveredIntentView,
  CliIntentScheduleInput,
  CliIntentStatus,
} from "../types.js";

export interface IntentTaskPostCardProps {
  readonly intent: CliDiscoveredIntentView;
  readonly compact?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly onScheduleIntent: (
    intent: CliDiscoveredIntentView,
    scheduleInput: CliIntentScheduleInput,
  ) => Promise<void> | void;
  readonly onDelegateToCli: (
    intent: CliDiscoveredIntentView,
    customMessage: string,
  ) => Promise<void> | void;
  readonly onUpdateStatus: (
    intent: CliDiscoveredIntentView,
    nextStatus: CliIntentStatus,
  ) => Promise<void> | void;
}

type PendingAction = "schedule" | "delegate" | "status";

function initialTimingDraft(intent: CliDiscoveredIntentView): CliTriggerTimingDraft {
  return {
    cadenceKind: intent.recommended_cadence || "daily",
    runTimeLocal: isValidCliRunTimeLocal(intent.recommended_run_time_local)
      ? intent.recommended_run_time_local.trim()
      : "09:30",
    weekday: 1,
    intervalHours: 4,
    cronExpr: "0 9 * * 1-5",
  };
}

/**
 * 4-layer TaskPost card for a CLI-discovered intent:
 * attribution row → editorial headline + status → per-intent Generative UI
 * canvas → private relevance strip with a single decisive action.
 */
export function IntentTaskPostCard(props: IntentTaskPostCardProps) {
  // Reset local drafts/receipts whenever a different intent is mounted.
  return <IntentTaskPostCardBody key={props.intent.intent_id} {...props} />;
}

function IntentTaskPostCardBody({
  intent,
  compact,
  busy,
  onScheduleIntent,
  onDelegateToCli,
  onUpdateStatus,
}: IntentTaskPostCardProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const busyRef = useRef(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [timing, setTiming] = useState<CliTriggerTimingDraft>(() =>
    initialTimingDraft(intent),
  );
  const [draft, setDraft] = useState(intent.suggested_prompt);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [receipt, setReceipt] = useState("");
  const [error, setError] = useState("");
  const [scheduledSummary, setScheduledSummary] = useState<string | null>(null);

  const model = buildIntentTaskPostModel(intent, {
    scheduledSummaryZh: scheduledSummary,
  });
  const id = intent.intent_id;
  const disabled = Boolean(busy) || pending !== null;
  const scheduled = Boolean(scheduledSummary) || isIntentScheduled(intent);
  const muted = intent.status === "completed" || intent.status === "dismissed";
  const hasPrivateStrip = model.privateReasonZh.length > 0;
  const recommendedSummary = recommendedCadenceSummaryZh(intent);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el || !dialogOpen || el.open) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
  }, [dialogOpen]);

  function closeDialog() {
    const el = dialogRef.current;
    if (el && typeof el.close === "function" && el.open) el.close();
    setDialogOpen(false);
  }

  function openDialog() {
    setError("");
    setDialogOpen(true);
  }

  async function runAction(
    kind: PendingAction,
    task: () => Promise<void> | void,
    successReceipt: string,
    failureMessage: string,
  ): Promise<boolean> {
    if (busyRef.current || busy) return false;
    busyRef.current = true;
    setPending(kind);
    setError("");
    try {
      await task();
      setReceipt(successReceipt);
      closeDialog();
      return true;
    } catch {
      setError(failureMessage);
      return false;
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  }

  async function scheduleWith(nextTiming: CliTriggerTimingDraft) {
    const payload = buildCliIntentSchedulePayload(nextTiming);
    const summary = formatCliCadenceSummaryZh(payload);
    const ok = await runAction(
      "schedule",
      () => onScheduleIntent(intent, payload),
      `已设定 ${summary} 自动执行，到点交给 ${model.cliLabel}`,
      "暂时没能开启定时，设置已保留，可以再试一次。",
    );
    if (ok) {
      setTiming(nextTiming);
      setScheduledSummary(summary);
    }
  }

  async function delegate(message: string) {
    const trimmed = message.trim();
    if (!trimmed) return;
    await runAction(
      "delegate",
      () => onDelegateToCli(intent, trimmed),
      `已交给 ${model.cliLabel} 执行，结果会回到会话里`,
      "暂时无法交给 CLI，草稿已保留。",
    );
  }

  async function updateStatus(next: CliIntentStatus) {
    const label =
      next === "completed"
        ? "已标记完成"
        : next === "dismissed"
          ? "已忽略此卡片"
          : "已恢复待办";
    await runAction(
      "status",
      () => onUpdateStatus(intent, next),
      label,
      "状态没能更新，请稍后再试。",
    );
  }

  function handleScheduleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void scheduleWith(timing);
  }

  function handleDelegateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void delegate(draft);
  }

  const feedback = (
    <>
      {receipt ? (
        <p role="status" className="tp-receipt" data-testid={`intent-receipt-${id}`}>
          <Check size={14} aria-hidden="true" />
          <span>{receipt}</span>
        </p>
      ) : null}
      {error && !dialogOpen ? (
        <p role="alert" className="tp-error">
          {error}
        </p>
      ) : null}
    </>
  );

  const primaryAction = (
    <button
      type="button"
      className="tp-button tp-action"
      data-testid={`cli-intent-schedule-btn-${id}`}
      disabled={disabled}
      onClick={openDialog}
    >
      <span>{model.primaryActionZh}</span>
      <ArrowRight size={16} aria-hidden="true" />
    </button>
  );

  const classNames = [
    "tp",
    "tp-intent",
    compact ? "tp-intent--compact" : "",
    muted ? "is-muted" : "",
    scheduled ? "is-scheduled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article
      className={classNames}
      aria-labelledby={`${uid}-title`}
      data-testid={`intent-task-post-${id}`}
      data-archetype={model.archetype}
      data-intent-kind={intent.kind}
      data-intent-status={intent.status}
    >
      <div className="tp-public">
        <div className="tp-copy">
          <div className="tp-by">
            <span
              className="tp-avatar"
              aria-hidden="true"
              data-cli-family={intent.source_cli_family.trim().toLowerCase() || "cli"}
            >
              {model.monogram}
            </span>
            <strong>{model.cliLabel}</strong>
            <span className="tp-agent-tag">{model.agentRoleZh}</span>
            <span className={`tp-kind-chip ${intent.kind}`}>{model.kindChipZh}</span>
            <span className="tp-time">{model.relativeTimeZh}</span>
          </div>

          <h2 id={`${uid}-title`}>{intent.title}</h2>
          {intent.summary ? <p className="tp-summary">{intent.summary}</p> : null}

          <div className="tp-meta">
            <span
              className={`tp-state tone-${model.statusPill.tone}`}
              data-testid={`intent-status-pill-${id}`}
            >
              <i aria-hidden="true" />
              {model.statusPill.labelZh}
            </span>
          </div>

          <div className="tp-copy-actions">
            <button
              type="button"
              className="tp-button tp-ghost"
              data-testid={`cli-intent-detail-btn-${id}`}
              disabled={Boolean(busy)}
              onClick={openDialog}
            >
              <span>查看完整指令与详情</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
            {hasPrivateStrip ? null : primaryAction}
          </div>
          {hasPrivateStrip ? null : feedback}
        </div>

        <figure
          className={`tp-cover tp-canvas tp-canvas--${model.archetype}`}
          aria-label={model.meta.ariaLabelZh}
          data-testid={`intent-preview-${model.archetype}-${id}`}
        >
          <figcaption>
            {model.meta.eyebrowZh} <span aria-hidden="true">·</span>{" "}
            {model.meta.captionZh}
          </figcaption>
          <IntentPreviewCanvas
            intentId={id}
            preview={model.preview}
            cliLabel={model.cliLabel}
            scheduled={scheduled}
            scheduledSummary={scheduledSummary ?? (scheduled ? recommendedSummary : null)}
            recommendedSummary={recommendedSummary}
            disabled={disabled || muted}
            onScheduleTiming={(next) => void scheduleWith(next)}
            onScheduleRecommended={() => void scheduleWith(initialTimingDraft(intent))}
            onDelegate={(message) => void delegate(message)}
            onDelegateDefault={() => void delegate(intent.suggested_prompt || intent.title)}
            onOpenDialog={openDialog}
            milestonePrompt={(step) => buildMilestoneAdvancePrompt(intent, step)}
            strategyPrompt={(option) => buildStrategyFocusPrompt(intent, option)}
          />
        </figure>
      </div>

      {hasPrivateStrip ? (
        <section className="tp-private" aria-label="仅自己可见的关联原因">
          <div className="tp-private-copy">
            <div className="tp-private-label">
              <Lock size={13} aria-hidden="true" />
              <span>仅我可见 · 为什么和你在做的事有关</span>
            </div>
            <h3>{model.privateHookZh}</h3>
            <p>{model.privateReasonZh}</p>
          </div>
          <div className="tp-private-actions">
            {feedback}
            {primaryAction}
          </div>
        </section>
      ) : null}

      <dialog
        ref={dialogRef}
        className="tp-dialog tp-intent-dialog"
        aria-labelledby={`${uid}-dialog-title`}
        data-testid={`cli-intent-dialog-${id}`}
        onClose={() => setDialogOpen(false)}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        {dialogOpen ? (
          <>
            <div className="tp-modal-head">
              <span>
                <Lock size={12} aria-hidden="true" /> 私人委托 · {model.cliLabel}
              </span>
              <button
                type="button"
                aria-label="关闭"
                className="tp-close"
                onClick={closeDialog}
                disabled={pending !== null}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <h3 id={`${uid}-dialog-title`}>{intent.title}</h3>
            <p className="tp-dialog-sub">
              {model.kindChipZh} · {model.statusPill.labelZh}
            </p>

            <form
              className="tp-dialog-section"
              onSubmit={handleScheduleSubmit}
              data-testid={`cli-intent-schedule-panel-${id}`}
            >
              <div className="tp-section-title">
                <Clock size={14} aria-hidden="true" />
                <span>触发时间由你决定</span>
              </div>
              <div className="tp-chip-row" role="group" aria-label="触发节奏">
                {CLI_MEMORY_CADENCE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="tp-chip"
                    aria-pressed={timing.cadenceKind === option.value}
                    data-testid={`cli-intent-cadence-${option.value}-${id}`}
                    disabled={pending !== null}
                    onClick={() =>
                      setTiming((prev) => ({ ...prev, cadenceKind: option.value }))
                    }
                  >
                    {option.shortZh}
                  </button>
                ))}
              </div>
              <div className="tp-field-row">
                {timing.cadenceKind === "interval" ? (
                  <label>
                    <span>间隔小时</span>
                    <input
                      type="number"
                      min={1}
                      max={168}
                      value={timing.intervalHours}
                      disabled={pending !== null}
                      onChange={(event) =>
                        setTiming((prev) => ({
                          ...prev,
                          intervalHours: Number(event.target.value) || 1,
                        }))
                      }
                    />
                  </label>
                ) : timing.cadenceKind === "cron" ? (
                  <label className="grow">
                    <span>Cron 表达式</span>
                    <input
                      type="text"
                      value={timing.cronExpr}
                      disabled={pending !== null}
                      onChange={(event) =>
                        setTiming((prev) => ({ ...prev, cronExpr: event.target.value }))
                      }
                    />
                  </label>
                ) : (
                  <>
                    {timing.cadenceKind === "weekly" ? (
                      <label>
                        <span>星期</span>
                        <select
                          value={timing.weekday}
                          disabled={pending !== null}
                          onChange={(event) =>
                            setTiming((prev) => ({
                              ...prev,
                              weekday: Number(event.target.value),
                            }))
                          }
                        >
                          {SCHEDULE_WEEKDAY_OPTIONS.map((day) => (
                            <option key={day.value} value={day.value}>
                              {day.optionZh}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    <label>
                      <span>时间</span>
                      <input
                        type="time"
                        value={timing.runTimeLocal}
                        data-testid={`cli-intent-time-input-${id}`}
                        disabled={pending !== null}
                        onChange={(event) =>
                          setTiming((prev) => ({
                            ...prev,
                            runTimeLocal: event.target.value,
                          }))
                        }
                      />
                    </label>
                  </>
                )}
              </div>
              <p className="tp-hint">
                将在 {formatCliCadenceSummaryZh(buildCliIntentSchedulePayload(timing))}{" "}
                交给 {model.cliLabel} 执行 · 建议 {recommendedSummary}
              </p>
              <button
                type="submit"
                className="tp-button tp-action"
                data-testid={`cli-intent-schedule-confirm-${id}`}
                disabled={pending !== null || Boolean(busy)}
              >
                <span>{pending === "schedule" ? "正在开启…" : "确认开启定时任务"}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </form>

            <form className="tp-dialog-section" onSubmit={handleDelegateSubmit}>
              <label className="tp-section-title" htmlFor={`${uid}-draft`}>
                <Send size={14} aria-hidden="true" />
                <span>给 {model.cliLabel} 的执行指令</span>
              </label>
              <textarea
                id={`${uid}-draft`}
                value={draft}
                required
                data-testid={`cli-intent-delegate-draft-${id}`}
                disabled={pending !== null}
                onChange={(event) => setDraft(event.target.value)}
              />
              <button
                type="submit"
                className="tp-button tp-action"
                data-testid={`cli-intent-delegate-btn-${id}`}
                disabled={pending !== null || Boolean(busy) || !draft.trim()}
              >
                <span>{pending === "delegate" ? "正在提交…" : "立即交给 CLI 执行"}</span>
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </form>

            {error ? (
              <p role="alert" className="tp-error">
                {error}
              </p>
            ) : null}

            <div className="tp-dialog-foot">
              {muted ? (
                <button
                  type="button"
                  className="tp-button tp-quiet"
                  disabled={pending !== null}
                  onClick={() => void updateStatus("active")}
                >
                  恢复待办
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="tp-button tp-quiet"
                    data-testid={`cli-intent-complete-btn-${id}`}
                    disabled={pending !== null}
                    onClick={() => void updateStatus("completed")}
                  >
                    <Check size={14} aria-hidden="true" />
                    已完成
                  </button>
                  <button
                    type="button"
                    className="tp-button tp-quiet"
                    data-testid={`cli-intent-dismiss-btn-${id}`}
                    disabled={pending !== null}
                    onClick={() => void updateStatus("dismissed")}
                  >
                    忽略此卡片
                  </button>
                </>
              )}
            </div>
          </>
        ) : null}
      </dialog>
    </article>
  );
}

// ─── Generative UI canvases ────────────────────────────────────────────────

interface PreviewCanvasProps {
  readonly intentId: string;
  readonly preview: IntentPreviewModel;
  readonly cliLabel: string;
  readonly scheduled: boolean;
  readonly scheduledSummary: string | null;
  readonly recommendedSummary: string;
  readonly disabled: boolean;
  readonly onScheduleTiming: (timing: CliTriggerTimingDraft) => void;
  readonly onScheduleRecommended: () => void;
  readonly onDelegate: (message: string) => void;
  readonly onDelegateDefault: () => void;
  readonly onOpenDialog: () => void;
  readonly milestonePrompt: (currentStep: string) => string;
  readonly strategyPrompt: (option: string) => string;
}

function IntentPreviewCanvas(props: PreviewCanvasProps): ReactNode {
  const { preview } = props;
  switch (preview.archetype) {
    case "conversation_sketch":
      return <ConversationSketchCanvas {...props} model={preview} />;
    case "schedule_dial":
      return <ScheduleDialCanvas {...props} model={preview} />;
    case "milestone_board":
      return <MilestoneBoardCanvas {...props} model={preview} />;
    case "site_health":
      return <SiteHealthCanvas {...props} model={preview} />;
    case "strategy_compare":
      return <StrategyCompareCanvas {...props} model={preview} />;
  }
}

function ConversationSketchCanvas({
  intentId,
  model,
  cliLabel,
  scheduled,
  scheduledSummary,
  recommendedSummary,
  disabled,
  onScheduleRecommended,
  onDelegateDefault,
  onOpenDialog,
}: PreviewCanvasProps & { readonly model: ConversationSketchModel }) {
  return (
    <>
      <div className="sketch-conversation">
        <div className="sketch-line">
          <i aria-hidden="true">
            <User size={18} strokeWidth={1.8} />
          </i>
          <div>{model.questionZh}</div>
        </div>
        <div className="sketch-line reply">
          <div>{model.replyZh}</div>
          <i aria-hidden="true">
            <Bot size={18} strokeWidth={1.8} />
          </i>
        </div>
      </div>
      <div className="tp-canvas-actions" role="group" aria-label="快速触发">
        <button
          type="button"
          className="tp-pill solid"
          data-testid={`intent-sketch-delegate-${intentId}`}
          disabled={disabled}
          onClick={onDelegateDefault}
        >
          立即交给 {cliLabel}
        </button>
        <button
          type="button"
          className="tp-pill"
          data-testid={`intent-sketch-schedule-${intentId}`}
          disabled={disabled}
          onClick={scheduled ? onOpenDialog : onScheduleRecommended}
        >
          {scheduled
            ? `已定时 · ${scheduledSummary ?? recommendedSummary}`
            : `按建议 ${recommendedSummary} 定时`}
        </button>
        <button type="button" className="tp-pill" disabled={disabled} onClick={onOpenDialog}>
          改写指令
        </button>
      </div>
    </>
  );
}

function ScheduleDialCanvas({
  intentId,
  model,
  scheduled,
  scheduledSummary,
  disabled,
  onScheduleTiming,
}: PreviewCanvasProps & { readonly model: ScheduleDialModel }) {
  const [time, setTime] = useState(model.defaultTime);
  const [cadence, setCadence] = useState<QuickCadenceKind>(model.defaultCadence);
  const validTime = isValidCliRunTimeLocal(time);
  const shownTime = validTime ? time : model.defaultTime;
  const cadenceLabel =
    QUICK_CADENCE_OPTIONS.find((option) => option.value === cadence)?.labelZh ?? "每天";
  return (
    <div className="dial-body">
      <div className="dial-face" aria-live="polite">
        <strong>{shownTime}</strong>
        <span>{cadence === "weekly" ? "每周一" : cadenceLabel}</span>
      </div>
      <div className="tp-chip-row" role="group" aria-label="常用时间">
        {model.presetTimes.map((preset) => (
          <button
            key={preset}
            type="button"
            className="tp-chip"
            aria-pressed={time === preset}
            data-testid={`intent-dial-time-${preset.replace(":", "")}-${intentId}`}
            disabled={disabled}
            onClick={() => setTime(preset)}
          >
            {preset}
          </button>
        ))}
        <input
          type="time"
          className="tp-chip tp-time-input"
          aria-label="自定义时间"
          value={time}
          disabled={disabled}
          onChange={(event) => setTime(event.target.value)}
        />
      </div>
      <div className="tp-segment" role="group" aria-label="节奏">
        {QUICK_CADENCE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={cadence === option.value}
            disabled={disabled}
            onClick={() => setCadence(option.value)}
          >
            {option.labelZh}
          </button>
        ))}
      </div>
      <div className="tp-canvas-actions">
        <button
          type="button"
          className="tp-pill solid"
          data-testid={`intent-dial-enable-${intentId}`}
          disabled={disabled || !validTime}
          onClick={() =>
            onScheduleTiming({
              cadenceKind: cadence,
              runTimeLocal: time,
              weekday: 1,
              intervalHours: 4,
              cronExpr: "0 9 * * 1-5",
            })
          }
        >
          <Clock size={14} aria-hidden="true" />
          一键启用此时间
        </button>
        {scheduled && scheduledSummary ? (
          <span className="tp-canvas-note">当前：{scheduledSummary}</span>
        ) : null}
      </div>
    </div>
  );
}

function MilestoneBoardCanvas({
  intentId,
  model,
  cliLabel,
  disabled,
  onDelegate,
  milestonePrompt,
}: PreviewCanvasProps & { readonly model: MilestoneBoardModel }) {
  return (
    <div className="milestone-body">
      <ol className="milestone-track">
        {model.steps.map((step, index) => (
          <li
            key={`${String(index)}-${step.labelZh}`}
            className={`milestone-step ${step.state}`}
          >
            <span className="milestone-node" aria-hidden="true">
              {step.state === "done" ? (
                <Check size={13} strokeWidth={2.4} />
              ) : (
                String(index + 1)
              )}
            </span>
            <span className="milestone-label">{step.labelZh}</span>
            <span className="milestone-state">
              {step.state === "done"
                ? "已完成"
                : step.state === "current"
                  ? "进行中"
                  : "待开始"}
            </span>
          </li>
        ))}
      </ol>
      <div className="tp-canvas-actions">
        {model.allDone ? (
          <span className="tp-canvas-note">三步都已完成，可以验收归档</span>
        ) : (
          <>
            <span className="tp-canvas-note">当前节点：{model.currentLabelZh}</span>
            <button
              type="button"
              className="tp-pill solid"
              data-testid={`intent-milestone-advance-${intentId}`}
              disabled={disabled}
              title={`交给 ${cliLabel} 推进下一步`}
              onClick={() => onDelegate(milestonePrompt(model.currentLabelZh))}
            >
              交给 CLI 推进下一步
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function healthStateLabel(state: SiteHealthModel["checks"][number]["state"]): string {
  if (state === "passed") return "已通过";
  if (state === "guarded") return "守护中";
  return "待巡检";
}

function SiteHealthCanvas({
  intentId,
  model,
  scheduled,
  scheduledSummary,
  recommendedSummary,
  disabled,
  onScheduleRecommended,
  onOpenDialog,
}: PreviewCanvasProps & { readonly model: SiteHealthModel }) {
  return (
    <div className="health-body">
      <div className="health-head">
        <span className="health-radar" aria-hidden="true">
          <Activity size={16} strokeWidth={2} />
        </span>
        <div>
          <strong>{model.targetLabel}</strong>
          <span>{scheduled ? "已纳入自动巡检" : "尚未纳入自动巡检"}</span>
        </div>
      </div>
      <ul className="health-checks">
        {model.checks.map((check) => (
          <li key={check.labelZh} className={scheduled && check.state === "pending" ? "guarded" : check.state}>
            <i aria-hidden="true" />
            <span>{check.labelZh}</span>
            <em>
              {healthStateLabel(
                scheduled && check.state === "pending" ? "guarded" : check.state,
              )}
            </em>
          </li>
        ))}
      </ul>
      <button
        type="button"
        role="switch"
        aria-checked={scheduled}
        className="health-toggle"
        data-testid={`intent-health-toggle-${intentId}`}
        disabled={disabled}
        onClick={scheduled ? onOpenDialog : onScheduleRecommended}
      >
        <span className="health-switch" aria-hidden="true" />
        <span>
          {scheduled
            ? `${scheduledSummary ?? recommendedSummary} 自动巡检中`
            : `${recommendedSummary} 自动巡检`}
        </span>
      </button>
    </div>
  );
}

function StrategyCompareCanvas({
  intentId,
  model,
  cliLabel,
  disabled,
  onDelegate,
  strategyPrompt,
}: PreviewCanvasProps & { readonly model: StrategyCompareModel }) {
  const [picked, setPicked] = useState<0 | 1 | null>(null);
  const pickedOption = picked === null ? null : model.options[picked];
  return (
    <div className="strategy-body">
      <p className="strategy-question">{model.questionZh}</p>
      <div className="strategy-columns" role="group" aria-label="方案对比">
        {model.options.map((option, index) => (
          <button
            key={`${String(index)}-${option.labelZh}`}
            type="button"
            className="strategy-option"
            aria-pressed={picked === index}
            data-testid={`intent-strategy-option-${String(index)}-${intentId}`}
            disabled={disabled}
            onClick={() => setPicked(index === 0 ? 0 : 1)}
          >
            <span className="strategy-tag">{index === 0 ? "A" : "B"}</span>
            <strong>{option.labelZh}</strong>
            <span>{option.noteZh}</span>
          </button>
        ))}
      </div>
      <div className="tp-canvas-actions">
        <button
          type="button"
          className="tp-pill solid"
          data-testid={`intent-strategy-delegate-${intentId}`}
          disabled={disabled || !pickedOption}
          onClick={() => {
            if (pickedOption) onDelegate(strategyPrompt(pickedOption.labelZh));
          }}
        >
          {pickedOption
            ? `让 ${cliLabel} 深推「${pickedOption.labelZh}」`
            : "先选一个方案再推演"}
        </button>
      </div>
    </div>
  );
}
