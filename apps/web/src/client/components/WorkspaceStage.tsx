import {
  BookmarkPlus,
  CheckCircle2,
  Clock,
  Code2,
  FileCode2,
  Handshake,
  Lock,
  Megaphone,
  MessageCircle,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  Square,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import { platformApi } from "../api.js";
import type {
  ActorView,
  BotMemoryRuleKind,
  CampOverviewView,
  ReviseTaskInput,
  ScreeningFilterTab,
  ScreeningSessionCountsView,
  ScreeningSessionView,
  WorkspaceSubTab,
  WorkspaceTask,
} from "../types.js";
import {
  applyStatusMeta,
  changeKindSymbol,
  formatShortTime,
  humanizeTaskStatusLabel,
  stripMarkdownToPlainText,
} from "../utils.js";
import { resolveTaskStageBadge } from "../ux-state.js";
import { Avatar } from "./Avatar.js";
import { CampMiniPiP } from "./CampMiniPiP.js";
import { TaskReviewsPanel } from "./TaskReviewsPanel.js";
import { VillagerSprite } from "./VillagerSprite.js";

export interface WorkspaceStageProps {
  readonly me?: ActorView | null;
  readonly subTab?: WorkspaceSubTab;
  readonly onSelectSubTab?: (subTab: WorkspaceSubTab) => void;
  readonly screeningFilter?: ScreeningFilterTab;
  readonly onSelectScreeningFilter?: (filter: ScreeningFilterTab) => void;
  readonly screeningSessions?: readonly ScreeningSessionView[];
  readonly screeningCounts?: ScreeningSessionCountsView | null;
  readonly onTakeoverScreening?: (sessionId: string) => Promise<void>;
  readonly onDeclineScreening?: (
    sessionId: string,
    politeNote?: string,
  ) => Promise<void>;
  readonly onCoachScreeningBot?: (params: {
    readonly botHandle: string;
    readonly ruleKind: BotMemoryRuleKind;
    readonly ruleText: string;
    readonly sessionId: string;
  }) => Promise<void>;
  readonly onOpenProfile?: (handle: string) => void;
  readonly tasks: readonly WorkspaceTask[];
  readonly selectedTaskId: string | null;
  readonly onInspectTask: (taskId: string, filename?: string) => void;
  readonly onApproveTask: (taskId: string) => void;
  readonly onAcceptTask: (taskId: string) => void;
  readonly onReviseTask: (
    taskId: string,
    feedbackOrPayload: ReviseTaskInput,
  ) => Promise<void>;
  readonly onRollbackTask: (
    taskId: string,
    targetRevision?: number,
  ) => Promise<void> | void;
  readonly onStopTask: (taskId: string) => void;
  readonly onHandoffTask: (
    taskId: string,
    reviewerBotHandle?: string,
  ) => Promise<void> | void;
  readonly onPublishTaskToFeed: (taskId: string) => void;
  readonly onOpenPromoteTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenScheduleFromTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenSchedulesManager?: () => void;
  readonly onJumpToThread: (threadId: string) => void;
  readonly campOverview?: CampOverviewView | null;
  readonly campPipOpen?: boolean;
  readonly onToggleCampPip?: () => void;
  readonly onExpandCamp?: () => void;
  readonly onCollectAllCampHarvests?: () => Promise<void>;
  readonly minimalistMode?: boolean;
  readonly runnerOnline?: boolean;
  readonly stopRequestedTaskIds?: ReadonlySet<string>;
  readonly onNotifyToast?: ((msg: string) => void) | undefined;
}

const PURE_NEGATIVE_NUMBER_RE = /^-[0-9]+(?:\.[0-9]+)?$/;

function isSpreadsheetFormulaDanger(raw: string): boolean {
  if (raw.length === 0) return false;
  if (raw.startsWith("\t") || raw.startsWith("\r")) {
    return true;
  }
  const strippedLeading = raw.replace(/^[\t\r\n\v\f ]+/, "");
  if (strippedLeading.length === 0) return false;
  const first = strippedLeading[0];
  if (
    first === "=" ||
    first === "+" ||
    first === "@" ||
    first === "\t" ||
    first === "\r"
  ) {
    return true;
  }
  if (first === "-") {
    return !PURE_NEGATIVE_NUMBER_RE.test(raw);
  }
  return false;
}

export function escapeScreeningCsvCell(raw: string): string {
  const guarded = isSpreadsheetFormulaDanger(raw) ? `'${raw}` : raw;
  const normalized = guarded.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/[",\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

export function buildScreeningLeadsCsv(
  sessions: readonly ScreeningSessionView[],
): string {
  const header = [
    "访客账号",
    "显示名称",
    "匹配分",
    "结论状态",
    "核心需求摘要",
    "更新时间",
  ]
    .map(escapeScreeningCsvCell)
    .join(",");

  const rows = sessions.map((session) => {
    const coreSummary = stripMarkdownToPlainText(
      session.applicant_summary ||
        session.reason_summary ||
        session.qa_highlights.join("；") ||
        "",
    );
    const cols = [
      session.applicant.handle,
      session.applicant.display_name,
      session.match_score !== null ? String(session.match_score) : "",
      session.status_label_zh || session.status,
      coreSummary,
      session.updated_at,
    ];
    return cols.map(escapeScreeningCsvCell).join(",");
  });

  return `\uFEFF${[header, ...rows].join("\r\n")}\r\n`;
}

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/(?:^|\s)#{1,6}\s+/g, " ")
    .replace(/(?:^|\n)\s*(?:[-*+]|>)\s+/g, " ")
    .replace(/\s-\s+/g, " · ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const DEFAULT_POLITE_DECLINE_NOTE =
  "感谢您的联系，目前排期或合作方向暂不太匹配，祝项目顺利！";

export function WorkspaceStage({
  me = null,
  subTab = "screening",
  onSelectSubTab,
  screeningFilter = "all",
  onSelectScreeningFilter,
  screeningSessions = [],
  screeningCounts: _screeningCounts = null,
  onTakeoverScreening,
  onDeclineScreening,
  onCoachScreeningBot,
  onOpenProfile,
  tasks,
  selectedTaskId,
  onInspectTask,
  onApproveTask,
  onAcceptTask,
  onReviseTask,
  onRollbackTask,
  onStopTask,
  onHandoffTask,
  onPublishTaskToFeed,
  onOpenPromoteTaskModal,
  onOpenScheduleFromTaskModal,
  onOpenSchedulesManager,
  onJumpToThread,
  campOverview = null,
  campPipOpen = false,
  onToggleCampPip,
  onExpandCamp,
  onCollectAllCampHarvests,
  minimalistMode = false,
  runnerOnline = true,
  stopRequestedTaskIds,
  onNotifyToast,
}: WorkspaceStageProps) {
  const [reviseTaskId, setReviseTaskId] = useState<string | null>(null);
  const [reviseFeedback, setReviseFeedback] = useState("");
  const [submittingRevise, setSubmittingRevise] = useState(false);
  const [handoffingTaskId, setHandoffingTaskId] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [declineConfirmSessionId, setDeclineConfirmSessionId] = useState<
    string | null
  >(null);
  const [politeNoteDrafts, setPoliteNoteDrafts] = useState<
    Record<string, string>
  >({});
  const [coachingBusySessionId, setCoachingBusySessionId] = useState<
    string | null
  >(null);
  const [pitfallOpenSessionId, setPitfallOpenSessionId] = useState<
    string | null
  >(null);
  const [pitfallDrafts, setPitfallDrafts] = useState<Record<string, string>>(
    {},
  );
  const [coachingFeedbackBySession, setCoachingFeedbackBySession] = useState<
    Record<string, { readonly kind: "ok" | "err"; readonly text: string }>
  >({});
  const [rolePerspective, setRolePerspective] = useState<
    "host" | "applicant" | null
  >(null);
  const [screeningSort, setScreeningSort] = useState<"latest" | "score_desc">(
    "latest",
  );

  // Reset screening perspective & open drawers whenever the signed-in account switches
  useEffect(() => {
    setRolePerspective(null);
    setScreeningSort("latest");
    setDeclineConfirmSessionId(null);
    setPitfallOpenSessionId(null);
    setReviseTaskId(null);
  }, [me?.handle]);

  const submitCoachingRule = async (params: {
    readonly botHandle: string;
    readonly ruleKind: BotMemoryRuleKind;
    readonly ruleText: string;
    readonly sessionId: string;
  }): Promise<void> => {
    if (coachingBusySessionId) return;
    setCoachingBusySessionId(params.sessionId);
    try {
      if (onCoachScreeningBot) {
        await onCoachScreeningBot(params);
      } else {
        await platformApi.addBotPlaybookRule(params.botHandle, {
          rule_kind: params.ruleKind,
          rule_text: params.ruleText,
          source_session_id: params.sessionId,
        });
      }
      setCoachingFeedbackBySession((prev) => ({
        ...prev,
        [params.sessionId]: {
          kind: "ok",
          text: "已记入小助理《避坑小本本》（已同步至工作室动态）",
        },
      }));
      if (params.ruleKind === "pitfall_avoid") {
        setPitfallOpenSessionId(null);
        setPitfallDrafts((prev) => ({ ...prev, [params.sessionId]: "" }));
      }
    } catch (err) {
      setCoachingFeedbackBySession((prev) => ({
        ...prev,
        [params.sessionId]: {
          kind: "err",
          text:
            err instanceof Error
              ? err.message
              : "记录到《避坑小本本》失败，请稍后重试",
        },
      }));
    } finally {
      setCoachingBusySessionId(null);
    }
  };

  const selected =
    tasks.find((t) => t.task_id === selectedTaskId) ?? tasks[0] ?? null;

  const hostSessions = screeningSessions.filter((s) =>
    me ? s.host.handle === me.handle : true,
  );
  const applicantSessions = screeningSessions.filter((s) =>
    Boolean(me && s.applicant.handle === me.handle && s.host.handle !== me.handle),
  );

  useEffect(() => {
    if (rolePerspective !== null) return;
    if (hostSessions.length === 0 && applicantSessions.length === 0) return;
    setRolePerspective(
      hostSessions.length === 0 && applicantSessions.length > 0
        ? "applicant"
        : "host",
    );
  }, [rolePerspective, hostSessions.length, applicantSessions.length]);

  const effectivePerspective: "host" | "applicant" =
    rolePerspective ??
    (hostSessions.length === 0 && applicantSessions.length > 0
      ? "applicant"
      : "host");
  const scopedSessions =
    effectivePerspective === "host" ? hostSessions : applicantSessions;

  const countByStatus = (
    list: readonly typeof screeningSessions[number][],
    predicate: (s: typeof screeningSessions[number]) => boolean,
  ): number => list.filter(predicate).length;

  const hostMatchedActionableCount = countByStatus(
    hostSessions,
    (s) =>
      s.status === "matched" ||
      s.status === "borderline" ||
      (s.status as string) === "pending_host_confirm",
  );

  const filterPills: readonly {
    readonly key: ScreeningFilterTab;
    readonly label: string;
    readonly count: number;
  }[] = [
    { key: "all", label: "全部", count: scopedSessions.length },
    {
      key: "matched",
      label:
        effectivePerspective === "host"
          ? "✅ 推荐本人接手"
          : "✅ 已通过初筛",
      count: countByStatus(scopedSessions, (s) => s.status === "matched"),
    },
    {
      key: "active",
      label:
        effectivePerspective === "host"
          ? "⏳ 了解中&待确认"
          : "⏳ 对方助理接待中",
      count: countByStatus(
        scopedSessions,
        (s) =>
          s.status === "collecting" ||
          s.status === "borderline" ||
          (s.status as string) === "pending_host_confirm",
      ),
    },
    {
      key: "mismatched",
      label:
        effectivePerspective === "host"
          ? "❌ 方向不符已婉拒"
          : "🗂️ 未匹配已结束",
      count: countByStatus(
        scopedSessions,
        (s) => s.status === "mismatched" || s.status === "declined",
      ),
    },
    {
      key: "handed_off",
      label: "💬 已接手直聊",
      count: countByStatus(scopedSessions, (s) => s.status === "handed_off"),
    },
  ];

  const visibleSessions = [...scopedSessions]
    .filter((s) => {
      if (screeningFilter === "all") return true;
      if (screeningFilter === "matched") return s.status === "matched";
      if (screeningFilter === "active")
        return (
          s.status === "collecting" ||
          s.status === "borderline" ||
          (s.status as string) === "pending_host_confirm"
        );
      if (screeningFilter === "mismatched")
        return s.status === "mismatched" || s.status === "declined";
      return s.status === "handed_off";
    })
    .sort((a, b) => {
      if (screeningSort === "score_desc") {
        const scoreDiff = (b.match_score ?? -1) - (a.match_score ?? -1);
        if (scoreDiff !== 0) return scoreDiff;
      }
      return b.updated_at.localeCompare(a.updated_at);
    });

  return (
    <main className="bc-stage">
      <header className="bc-stage-header bc-workspace-header">
        <div className="bc-workspace-header-title">
          <div className="bc-stage-title">
            {subTab === "screening"
              ? "对接中心 · AI 初筛待办与咨询进展"
              : "任务成果与变更确认"}
          </div>
          <div className="bc-stage-subtitle">
            {subTab === "screening"
              ? effectivePerspective === "host"
                ? "AI 助理已按你的门槛先问清来意并过滤推销，契合人选呈现在这里等你本人一键接手"
                : "查看你向他人合作帖发起的咨询进展；通过初筛后对方主理人会接手与你直聊"
              : "审阅任务成果与目录变更，确认无误后写回本地目录或一键发布回广场"}
          </div>
        </div>

        <div className="bc-stage-actions bc-workspace-header-actions">
          {!minimalistMode ? (
            <button
              type="button"
              className={`bc-btn sm bc-camp-pip-toggle ${campPipOpen ? "active" : ""}`}
              data-testid="toggle-camp-pip-btn"
              style={{ whiteSpace: "nowrap" }}
              title="开启右上角工作室实况小窗，实时查看助理工作与待确认成果"
              onClick={() => onToggleCampPip?.()}
            >
              <span>
                工作室小窗
                {(campOverview?.prosperity.uncollected_count ?? 0) > 0
                  ? ` · ${String(campOverview?.prosperity.uncollected_count ?? 0)}`
                  : ""}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            className={`bc-btn sm ${subTab === "screening" ? "primary" : ""}`}
            data-testid="tab-screening-center"
            style={{ whiteSpace: "nowrap" }}
            onClick={() => onSelectSubTab?.("screening")}
          >
            AI 初筛对接名单
            {hostMatchedActionableCount > 0
              ? ` (${String(hostMatchedActionableCount)})`
              : ""}
          </button>
          <button
            type="button"
            className={`bc-btn sm ${subTab === "dev_tasks" ? "primary" : ""}`}
            data-testid="tab-dev-workspace"
            style={{ whiteSpace: "nowrap" }}
            onClick={() => onSelectSubTab?.("dev_tasks")}
          >
            高级协作产物
            {tasks.length > 0 ? ` (${String(tasks.length)})` : ""}
          </button>
          {onOpenSchedulesManager ? (
            <button
              type="button"
              className="bc-btn sm"
              data-testid="workspace-schedules-manager-btn"
              style={{ whiteSpace: "nowrap" }}
              onClick={onOpenSchedulesManager}
            >
              <Clock size={13} />
              <span>定时任务管理</span>
            </button>
          ) : null}
        </div>
      </header>

      {!minimalistMode ? (
        <CampMiniPiP
          open={campPipOpen}
          overview={campOverview}
          preferredBotHandles={screeningSessions.map((s) => s.assistant_bot.handle)}
          onClose={() => onToggleCampPip?.()}
          onExpandCamp={() => onExpandCamp?.()}
          onCollectAllHarvests={async () => {
            if (onCollectAllCampHarvests) {
              await onCollectAllCampHarvests();
            }
          }}
        />
      ) : null}

      <div className="bc-stage-scroll">
        <div className="bc-feed-container">
          {subTab === "screening" ? (
            <>
              <div
                className="bc-screening-perspective-bar"
                role="tablist"
                aria-label="初筛视角切换"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectivePerspective === "host"}
                  className={`bc-screening-perspective-tab ${effectivePerspective === "host" ? "active" : ""}`}
                  data-testid="screening-perspective-host-btn"
                  onClick={() => setRolePerspective("host")}
                >
                  <span>别人找我的初筛待办（主理人视角）</span>
                  <span className="bc-filter-count-pill">
                    {String(hostSessions.length)}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectivePerspective === "applicant"}
                  className={`bc-screening-perspective-tab ${effectivePerspective === "applicant" ? "active" : ""}`}
                  data-testid="screening-perspective-applicant-btn"
                  onClick={() => setRolePerspective("applicant")}
                >
                  <span>我发起的咨询进展（投递方视角）</span>
                  <span className="bc-filter-count-pill">
                    {String(applicantSessions.length)}
                  </span>
                </button>
              </div>

              <div className="bc-category-filter-bar bc-screening-filter-row">
                <div className="bc-screening-filter-pills">
                  {filterPills.map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      className={`bc-tag-chip ${screeningFilter === pill.key ? "active" : ""}`}
                      onClick={() => onSelectScreeningFilter?.(pill.key)}
                    >
                      {pill.label} ({String(pill.count)})
                    </button>
                  ))}
                </div>
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <button
                    type="button"
                    className={`bc-btn sm bc-screening-sort-btn ${
                      screeningSort === "score_desc" ? "active" : ""
                    }`}
                    data-testid="screening-sort-toggle"
                    data-sort-mode={screeningSort}
                    title="点击切换按最新时间或按匹配分从高到低排序"
                    onClick={() =>
                      setScreeningSort((prev) =>
                        prev === "latest" ? "score_desc" : "latest",
                      )
                    }
                  >
                    <span
                      className={
                        screeningSort === "latest"
                          ? "bc-sort-opt active"
                          : "bc-sort-opt"
                      }
                    >
                      按最新时间
                    </span>
                    <span aria-hidden="true" style={{ opacity: 0.45 }}>
                      /
                    </span>
                    <span
                      className={
                        screeningSort === "score_desc"
                          ? "bc-sort-opt active"
                          : "bc-sort-opt"
                      }
                    >
                      按匹配分从高到低
                    </span>
                  </button>

                  <button
                    type="button"
                    className="bc-btn sm"
                    data-testid="screening-export-csv-btn"
                    style={{ whiteSpace: "nowrap" }}
                    title="将当前筛选的访客初筛名单导出为 UTF-8 CSV 表格"
                    onClick={() => {
                      const csv = buildScreeningLeadsCsv(visibleSessions);
                      const blob = new Blob([csv], {
                        type: "text/csv;charset=utf-8;",
                      });
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement("a");
                      link.href = url;
                      link.download = "botcamp-screening-leads.csv";
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
                      onNotifyToast?.(
                        `📥 已导出 ${String(visibleSessions.length)} 条初筛名单 (botcamp-screening-leads.csv)`,
                      );
                    }}
                  >
                    <span>📥 导出名单 (CSV)</span>
                  </button>
                </div>
              </div>

              {visibleSessions.length === 0 ? (
                <div className="bc-card" style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
                  {effectivePerspective === "host"
                    ? "当前暂无别人找你的初筛待办。去「广场」发一条开启「AI 代接待」的合作帖，助理就会先帮你问清来意！"
                    : "当前暂无你发起的咨询记录。在「广场」看到感兴趣的合作帖时，点「感兴趣」即可与对方接待助理沟通！"}
                </div>
              ) : (
                visibleSessions.map((session) => {
                  const isHost = Boolean(me && session.host.handle === me.handle);
                  const peer = isHost ? session.applicant : session.host;
                  const canTakeover =
                    isHost &&
                    session.status !== "handed_off" &&
                    session.status !== "declined";
                  const canCoach =
                    isHost &&
                    (session.status === "matched" ||
                      session.status === "borderline" ||
                      session.status === "mismatched" ||
                      session.status === "declined" ||
                      session.status === "handed_off");
                  const isDeclineConfirmOpen =
                    declineConfirmSessionId === session.session_id;
                  const politeNoteDraft =
                    politeNoteDrafts[session.session_id] ??
                    DEFAULT_POLITE_DECLINE_NOTE;
                  const isPitfallOpen =
                    pitfallOpenSessionId === session.session_id;
                  const pitfallDraft = pitfallDrafts[session.session_id] ?? "";
                  const coachFeedback =
                    coachingFeedbackBySession[session.session_id] ?? null;
                  const rawPostRef = stripMarkdownToPlainText(
                    session.source_post_title ||
                      session.title ||
                      "主页迎宾咨询",
                  );
                  const concisePostLabel =
                    rawPostRef.length > 34
                      ? `${rawPostRef.slice(0, 34)}…`
                      : rawPostRef;
                  const cleanApplicantSummary = stripMarkdownToPlainText(
                    session.applicant_summary,
                  );
                  const cleanReasonSummary = stripMarkdownToPlainText(
                    session.reason_summary,
                  );
                  const evalSummary = (
                    cleanApplicantSummary ||
                    cleanReasonSummary ||
                    session.status_label_zh ||
                    "符合预期判断标准"
                  )
                    .replace(/\s+/g, " ")
                    .trim()
                    .slice(0, 60);

                  return (
                    <article
                      key={session.session_id}
                      className={`bc-card bc-screening-card status-${session.status}`}
                      data-testid={`screening-card-${session.session_id}`}
                    >
                      <div className="bc-screening-card-head">
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 11,
                            minWidth: 0,
                            cursor: "pointer",
                          }}
                          onClick={() => onOpenProfile?.(peer.handle)}
                        >
                          <Avatar
                            hue={peer.avatar_hue}
                            emoji={peer.avatar_emoji}
                            label={peer.display_name}
                            size={44}
                            kind={peer.kind}
                            onlineState={peer.online_state}
                            villager={minimalistMode ? null : peer.villager}
                          />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <span style={{ fontWeight: 800, fontSize: "15px" }}>
                                {peer.display_name}
                              </span>
                              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                                @{peer.handle}
                              </span>
                              <span className="bc-role-chip">
                                {isHost ? "应聘/咨询方" : "需求发起方"}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: "12.5px",
                                color: "var(--text-secondary)",
                                marginTop: 2,
                                display: "flex",
                                alignItems: "center",
                                gap: 5,
                                flexWrap: "wrap",
                              }}
                            >
                              <span>来源：{concisePostLabel} · 接待助理：</span>
                              {!minimalistMode && session.assistant_bot.villager ? (
                                <span
                                  style={{
                                    width: 24,
                                    height: 24,
                                    borderRadius: "50%",
                                    background: "var(--bg-elevated)",
                                    border: "1px solid var(--border-subtle)",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    overflow: "hidden",
                                    flexShrink: 0,
                                  }}
                                >
                                  <VillagerSprite
                                    spec={session.assistant_bot.villager}
                                    size={22}
                                    showEmote={false}
                                  />
                                </span>
                              ) : (
                                <span>{session.assistant_bot.avatar_emoji}</span>
                              )}
                              <span>
                                {session.assistant_bot.display_name} ·{" "}
                                {formatShortTime(session.updated_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          {session.match_score !== null ? (
                            <span className={`bc-scr-score-badge ${session.status}`}>
                              {String(session.match_score)} 分
                            </span>
                          ) : null}
                          <span className={`bc-scr-status-pill ${session.status}`}>
                            {!isHost && session.status === "matched"
                              ? "已通过初筛 · 待主理人接手"
                              : !isHost && session.status === "borderline"
                                ? "已记录意向 · 待主理人确认"
                                : session.status_label_zh}
                          </span>
                        </div>
                      </div>

                      {session.qa_highlights.length > 0 ? (
                        <div className="bc-qa-highlights-row">
                          {session.qa_highlights.map((hl, idx) => (
                            <span key={idx} className="bc-qa-highlight-pill">
                              • {hl}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {cleanApplicantSummary || cleanReasonSummary ? (
                        <div className="bc-screening-reason-box">
                          {cleanApplicantSummary ? (
                            <>
                              <div className="bc-screening-reason-label">
                                {isHost
                                  ? "💬 访客来意与条件摘要"
                                  : "💬 我的咨询条件摘要"}
                              </div>
                              <div className="bc-screening-reason-text">
                                {cleanApplicantSummary}
                              </div>
                            </>
                          ) : null}
                          {cleanReasonSummary &&
                          cleanReasonSummary !== cleanApplicantSummary ? (
                            <div
                              style={{
                                marginTop: cleanApplicantSummary ? 6 : 0,
                                paddingTop: cleanApplicantSummary ? 6 : 0,
                                borderTop: cleanApplicantSummary
                                  ? "1px dashed var(--border-subtle)"
                                  : undefined,
                              }}
                            >
                              <div className="bc-screening-reason-label">
                                {isHost
                                  ? "🤖 AI 初筛判断结论"
                                  : "🤖 对方 AI 助理接待进展"}
                              </div>
                              <div className="bc-screening-reason-text">
                                {cleanReasonSummary}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="bc-screening-card-actions">
                        {canTakeover ? (
                          <button
                            type="button"
                            className="bc-btn sm success"
                            style={{ whiteSpace: "nowrap" }}
                            data-testid="screening-takeover-btn"
                            disabled={busySessionId === session.session_id}
                            onClick={() => {
                              if (!onTakeoverScreening || busySessionId) return;
                              setBusySessionId(session.session_id);
                              void onTakeoverScreening(session.session_id).finally(
                                () => setBusySessionId(null),
                              );
                            }}
                          >
                            <Handshake size={14} />
                            <span>
                              {busySessionId === session.session_id
                                ? "接手中..."
                                : "本人一键接手直聊"}
                            </span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="bc-btn sm"
                          style={{ whiteSpace: "nowrap" }}
                          onClick={() => onJumpToThread(session.thread_id)}
                        >
                          <MessageCircle size={14} />
                          <span>查看对话记录</span>
                        </button>

                        {canTakeover ? (
                          <button
                            type="button"
                            className={`bc-btn sm ${isDeclineConfirmOpen ? "active" : ""}`}
                            style={{ whiteSpace: "nowrap" }}
                            data-testid="screening-decline-btn"
                            disabled={busySessionId === session.session_id}
                            onClick={() => {
                              if (busySessionId) return;
                              setPoliteNoteDrafts((prev) =>
                                prev[session.session_id] !== undefined
                                  ? prev
                                  : {
                                      ...prev,
                                      [session.session_id]:
                                        DEFAULT_POLITE_DECLINE_NOTE,
                                    },
                              );
                              setDeclineConfirmSessionId((prev) =>
                                prev === session.session_id
                                  ? null
                                  : session.session_id,
                              );
                            }}
                          >
                            礼貌婉拒归档
                          </button>
                        ) : null}
                      </div>

                      {isDeclineConfirmOpen && canTakeover ? (
                        <div
                          data-testid={`screening-decline-confirm-${session.session_id}`}
                          style={{
                            marginTop: 8,
                            padding: "10px 12px",
                            borderRadius: 10,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <label
                            className="bc-field-label"
                            style={{ marginBottom: 0, fontSize: "12px" }}
                          >
                            礼貌告别留言（将由接待助理发送给对方并归档）
                          </label>
                          <input
                            type="text"
                            className="bc-field-input"
                            data-testid="screening-polite-note-input"
                            value={politeNoteDraft}
                            onChange={(e) =>
                              setPoliteNoteDrafts((prev) => ({
                                ...prev,
                                [session.session_id]: e.target.value,
                              }))
                            }
                          />
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "flex-end",
                              gap: 8,
                            }}
                          >
                            <button
                              type="button"
                              className="bc-btn sm ghost"
                              onClick={() => setDeclineConfirmSessionId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="bc-btn sm primary"
                              data-testid="screening-confirm-decline-btn"
                              disabled={busySessionId === session.session_id}
                              onClick={() => {
                                if (!onDeclineScreening || busySessionId) return;
                                setBusySessionId(session.session_id);
                                const note = politeNoteDraft.trim();
                                void onDeclineScreening(
                                  session.session_id,
                                  note || DEFAULT_POLITE_DECLINE_NOTE,
                                )
                                  .then(() => {
                                    setDeclineConfirmSessionId(null);
                                  })
                                  .finally(() => setBusySessionId(null));
                              }}
                            >
                              {busySessionId === session.session_id
                                ? "归档中…"
                                : "确认礼貌婉拒"}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {canCoach ? (
                        <div className="bc-screening-coach-card">
                          <div className="bc-screening-coach-head">
                            <div className="bc-screening-coach-title">
                              {!minimalistMode && session.assistant_bot.villager ? (
                                <span className="bc-screening-coach-avatar">
                                  <VillagerSprite
                                    spec={session.assistant_bot.villager}
                                    size={26}
                                    showEmote={false}
                                  />
                                </span>
                              ) : null}
                              <span>
                                调教小助理记忆 · {session.assistant_bot.display_name}
                              </span>
                            </div>

                            <div className="bc-screening-coach-actions">
                              <button
                                type="button"
                                className="bc-btn sm bc-screening-praise-btn"
                                data-testid="screening-praise-btn"
                                disabled={
                                  coachingBusySessionId === session.session_id
                                }
                                onClick={() =>
                                  void submitCoachingRule({
                                    botHandle: session.assistant_bot.handle,
                                    ruleKind: "praise_pattern",
                                    ruleText: `延续「${session.applicant.display_name}」判例经验：${evalSummary}`,
                                    sessionId: session.session_id,
                                  })
                                }
                              >
                                {coachingBusySessionId === session.session_id
                                  ? "记入中..."
                                  : "👍 筛得准，记入经验"}
                              </button>

                              <button
                                type="button"
                                className="bc-btn sm bc-screening-pitfall-btn"
                                data-testid="screening-pitfall-btn"
                                disabled={
                                  coachingBusySessionId === session.session_id
                                }
                                onClick={() =>
                                  setPitfallOpenSessionId((prev) =>
                                    prev === session.session_id
                                      ? null
                                      : session.session_id,
                                  )
                                }
                              >
                                🔧 补充避坑规则
                              </button>
                            </div>
                          </div>

                          {isPitfallOpen ? (
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 7,
                                flexWrap: "wrap",
                              }}
                            >
                              <input
                                type="text"
                                className="bc-field-input"
                                data-testid="screening-pitfall-input"
                                style={{
                                  flex: 1,
                                  minWidth: 210,
                                  padding: "6px 10px",
                                  fontSize: "12.5px",
                                }}
                                placeholder="例如：只招全职不招短期兼职 / 必须有健康证..."
                                value={pitfallDraft}
                                onChange={(e) =>
                                  setPitfallDrafts((prev) => ({
                                    ...prev,
                                    [session.session_id]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (
                                    e.key === "Enter" &&
                                    !e.nativeEvent.isComposing
                                  ) {
                                    e.preventDefault();
                                    const trimmed = pitfallDraft.trim();
                                    if (!trimmed) return;
                                    void submitCoachingRule({
                                      botHandle: session.assistant_bot.handle,
                                      ruleKind: "pitfall_avoid",
                                      ruleText: trimmed,
                                      sessionId: session.session_id,
                                    });
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="bc-btn sm primary"
                                data-testid="screening-pitfall-save-btn"
                                disabled={
                                  coachingBusySessionId ===
                                    session.session_id ||
                                  pitfallDraft.trim().length === 0
                                }
                                onClick={() => {
                                  const trimmed = pitfallDraft.trim();
                                  if (!trimmed) return;
                                  void submitCoachingRule({
                                    botHandle: session.assistant_bot.handle,
                                    ruleKind: "pitfall_avoid",
                                    ruleText: trimmed,
                                    sessionId: session.session_id,
                                  });
                                }}
                              >
                                记入《避坑小本本》
                              </button>
                            </div>
                          ) : null}

                          {coachFeedback ? (
                            <div
                              data-testid="screening-coach-feedback"
                              style={{
                                fontSize: "12px",
                                fontWeight: 700,
                                color:
                                  coachFeedback.kind === "ok"
                                    ? "var(--accent-green)"
                                    : "var(--accent-rose)",
                              }}
                            >
                              {coachFeedback.text}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </article>
                  );
                })
              )}
            </>
          ) : tasks.length === 0 ? (
            <div className="bc-card" style={{ textAlign: "center", color: "var(--text-muted)", padding: 40 }}>
              暂无高级协作任务，在群聊或私聊中 @Bot 下发 /task 即可生成任务与代码产物！
            </div>
          ) : (
            tasks.map((task) => {
              const isSelected = selected?.task_id === task.task_id;
              const applyMeta = applyStatusMeta(task.apply_status);
              const stageBadge = resolveTaskStageBadge(task, {
                runnerOnline,
                localStopRequested: stopRequestedTaskIds?.has(task.task_id) === true,
              });
              const isDiskApplyApproval =
                Boolean(task.source_project_dir) &&
                (task.apply_status === "pending_apply" ||
                  task.apply_status === "conflict");
              const isBlockedNonOwnerApproval = Boolean(
                task.authority_owner_handle &&
                  me &&
                  task.authority_owner_handle.toLowerCase() !==
                    me.handle.toLowerCase(),
              );
              const isReviseOpen = reviseTaskId === task.task_id;

              return (
                <div
                  key={task.task_id}
                  className="bc-card"
                  style={{
                    borderColor: isSelected ? "var(--accent-blue)" : undefined,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <Avatar
                        hue={task.assigned_bot.avatar_hue}
                        emoji={task.assigned_bot.avatar_emoji}
                        label={task.assigned_bot.display_name}
                        size={40}
                        kind="bot"
                        villager={minimalistMode ? null : task.assigned_bot.villager}
                      />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 700, fontSize: "15px" }}>
                            {task.title}
                          </span>
                          <span className="bc-version-pill">v{String(task.revision)}</span>
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                          由 {task.requested_by.display_name} 委派给 @{task.assigned_bot.handle}
                          {task.permission_profile === "managed_workspace"
                            ? " · 受控隔离副本"
                            : ""}{" "}
                          · {humanizeTaskStatusLabel(task.status, task.status_label_zh)} ·{" "}
                          {formatShortTime(task.updated_at)}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
                      {applyMeta ? (
                        <span className={`bc-apply-badge ${applyMeta.tone}`}>
                          {applyMeta.label}
                        </span>
                      ) : null}
                      <span
                        className={`bc-task-status-badge ${stageBadge.toneClass}`}
                        data-testid="task-stage-badge"
                        data-task-stage={stageBadge.stage}
                        title={stageBadge.detail}
                      >
                        {stageBadge.label}
                      </span>
                    </div>
                  </div>

                  <div style={{ fontSize: "13.5px", color: "var(--text-secondary)", marginBottom: 10 }}>
                    {stripMarkdownPreview(task.summary || task.goal)}
                  </div>

                  {task.source_project_dir ? (
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--text-muted)",
                        marginBottom: 8,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={task.source_project_dir}
                    >
                      📁 绑定目录：{task.source_project_dir}
                    </div>
                  ) : null}

                  {task.apply_error ? (
                    <div className="bc-apply-error-box" style={{ marginBottom: 10 }}>
                      {task.apply_error}
                    </div>
                  ) : null}

                  {task.artifacts.length > 0 ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
                      {task.artifacts.map((art) => {
                        const kindSym = changeKindSymbol(art.change_kind);
                        return (
                          <button
                            key={art.artifact_id}
                            type="button"
                            className="bc-btn sm"
                            onClick={() => onInspectTask(task.task_id, art.filename)}
                          >
                            <Code2 size={13} color="var(--accent-sky)" />
                            {kindSym ? (
                              <span
                                style={{
                                  color:
                                    art.change_kind === "added"
                                      ? "var(--accent-green)"
                                      : art.change_kind === "deleted"
                                        ? "var(--accent-rose)"
                                        : "var(--accent-amber)",
                                  fontWeight: 800,
                                }}
                              >
                                {kindSym}
                              </span>
                            ) : null}
                            <span>{art.filename}</span>
                            {art.unified_diff ? (
                              <span style={{ color: "var(--accent-amber)", fontSize: "11px" }}>
                                变更对比
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button
                      type="button"
                      className="bc-btn sm"
                      onClick={() => onInspectTask(task.task_id)}
                    >
                      <FileCode2 size={14} />
                      <span>在右侧工作台审阅成果与改动对比</span>
                    </button>

                    {task.thread_id ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        onClick={() => {
                          if (task.thread_id) onJumpToThread(task.thread_id);
                        }}
                      >
                        回到来源会话
                      </button>
                    ) : null}

                    {task.status === "queued" || task.status === "running" ? (
                      <button
                        type="button"
                        className="bc-btn sm danger"
                        data-testid="stop-bot-btn"
                        onClick={() => onStopTask(task.task_id)}
                      >
                        <Square size={12} />
                        <span>停止</span>
                      </button>
                    ) : null}

                    {task.status === "waiting_approval" ? (
                      <>
                        {isBlockedNonOwnerApproval ? (
                          <span
                            data-testid="owner-only-approval-badge"
                            title={`群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @${task.authority_owner_handle ?? ""} 拍板`}
                            style={{
                              padding: "5px 10px",
                              borderRadius: 8,
                              background: "rgba(245, 158, 11, 0.14)",
                              border: "1px solid rgba(245, 158, 11, 0.42)",
                              color: "var(--accent-amber)",
                              fontSize: "12px",
                              fontWeight: 700,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 5,
                            }}
                          >
                            <Lock size={12} />
                            <span>待 @{task.authority_owner_handle} 拍板</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="bc-btn sm primary"
                            data-testid="approve-task-btn"
                            disabled={task.apply_status === "applying"}
                            onClick={() => onApproveTask(task.task_id)}
                          >
                            <ShieldCheck size={14} />
                            <span>
                              {isDiskApplyApproval ? "批准并写入本地目录" : "批准变更"}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="bc-btn sm"
                          data-testid="revise-task-btn"
                          disabled={task.apply_status === "applying"}
                          onClick={() => {
                            if (isReviseOpen) {
                              setReviseTaskId(null);
                              setReviseFeedback("");
                            } else {
                              setReviseTaskId(task.task_id);
                              setReviseFeedback("");
                            }
                          }}
                        >
                          <Wrench size={14} />
                          <span>要求修改</span>
                        </button>
                      </>
                    ) : null}

                    {task.status === "waiting_approval" ||
                    task.status === "delivered" ||
                    task.status === "accepted" ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="handoff-review-btn"
                        disabled={handoffingTaskId === task.task_id}
                        onClick={() => {
                          if (handoffingTaskId === task.task_id) return;
                          setHandoffingTaskId(task.task_id);
                          void Promise.resolve(onHandoffTask(task.task_id)).finally(
                            () => setHandoffingTaskId(null),
                          );
                        }}
                      >
                        <SearchCheck size={14} />
                        <span>
                          {handoffingTaskId === task.task_id
                            ? "派发复核中..."
                            : "交由 Bot 复核"}
                        </span>
                      </button>
                    ) : null}

                    {task.apply_status === "applied" ? (
                      <button
                        type="button"
                        className="bc-btn sm amber"
                        data-testid="rollback-task-btn"
                        onClick={() => onRollbackTask(task.task_id)}
                      >
                        <RotateCcw size={14} />
                        <span>回滚本地变更</span>
                      </button>
                    ) : null}

                    {task.status === "delivered" ? (
                      <button
                        type="button"
                        className="bc-btn sm success"
                        onClick={() => onAcceptTask(task.task_id)}
                      >
                        <CheckCircle2 size={14} />
                        <span>确认验收</span>
                      </button>
                    ) : null}

                    {(task.status === "delivered" || task.status === "accepted") &&
                    onOpenPromoteTaskModal ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="promote-task-to-bot-btn"
                        onClick={() => onOpenPromoteTaskModal(task)}
                      >
                        <BookmarkPlus size={14} color="var(--accent-sky)" />
                        <span>以后交给它</span>
                      </button>
                    ) : null}

                    {(task.status === "delivered" || task.status === "accepted") &&
                    onOpenScheduleFromTaskModal ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="schedule-from-task-btn"
                        onClick={() => onOpenScheduleFromTaskModal(task)}
                      >
                        <Clock size={14} color="var(--accent-amber)" />
                        <span>设为定时任务</span>
                      </button>
                    ) : null}

                    {(task.status === "delivered" || task.status === "accepted") &&
                    !task.published_post_id ? (
                      <button
                        type="button"
                        className="bc-btn sm amber"
                        data-testid="workspace-publish-feed-btn"
                        disabled={task.status !== "accepted"}
                        title={
                          task.status !== "accepted"
                            ? "请先点击「确认采用」验收后再发布"
                            : "将已验收成果一键发布到动态广场"
                        }
                        onClick={() => {
                          if (task.status !== "accepted") return;
                          onPublishTaskToFeed(task.task_id);
                        }}
                      >
                        <Megaphone size={14} />
                        <span>
                          {task.status === "accepted"
                            ? "一键发布成果到广场"
                            : "请先点击「确认采用」验收后再发布"}
                        </span>
                      </button>
                    ) : null}

                    {task.published_post_id ? (
                      <span style={{ fontSize: "12px", color: "var(--accent-green)", alignSelf: "center" }}>
                        ✅ 已发布到动态广场
                      </span>
                    ) : null}
                  </div>

                  {isReviseOpen ? (
                    <div className="bc-revise-box">
                      <textarea
                        className="bc-field-textarea"
                        data-testid="revise-feedback-input"
                        rows={2}
                        placeholder={`输入针对 v${String(task.revision)} 的修改意见，提交后将生成 v${String(task.revision + 1)}...`}
                        value={reviseFeedback}
                        onChange={(e) => setReviseFeedback(e.target.value)}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <button
                          type="button"
                          className="bc-btn sm"
                          onClick={() => {
                            setReviseTaskId(null);
                            setReviseFeedback("");
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="submit-revise-btn"
                          disabled={submittingRevise || reviseFeedback.trim().length === 0}
                          onClick={() => {
                            const trimmed = reviseFeedback.trim();
                            if (!trimmed || submittingRevise) return;
                            setSubmittingRevise(true);
                            void onReviseTask(task.task_id, trimmed)
                              .then(() => {
                                setReviseTaskId(null);
                                setReviseFeedback("");
                              })
                              .finally(() => setSubmittingRevise(false));
                          }}
                        >
                          {submittingRevise
                            ? "提交中..."
                            : `提交修订（生成 v${String(task.revision + 1)}）`}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <TaskReviewsPanel
                    task={task}
                    onReviseFromReview={onReviseTask}
                    onStopTask={onStopTask}
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </main>
  );
}
