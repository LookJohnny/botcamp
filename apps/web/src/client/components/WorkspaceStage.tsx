import { RankFeedbackMenu } from "./BotRankEntry.js";
import { CollaborationLinks } from "./CollaborationLinks.js";
import {
  Archive,
  ArrowRight,
  Download,
  Search,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Code2,
  Copy,
  FileCode2,
  FileText,
  Folder,
  Handshake,
  Link2,
  Lock,
  Megaphone,
  MessageCircle,
  MessageSquarePlus,
  Plug,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Wrench,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type {
  A2AHandoffProposalView,
  A2ANegotiationSessionView,
  A2ANegotiationStopReason,
  A2ANegotiationTurnKind,
  ActorView,
  BotMemoryRuleKind,
  CommercialRoiSummaryView,
  CriterionVerificationState,
  DraftCommercialProposalInput,
  DraftCommercialProposalResponse,
  IntakeLinksOverviewResponse,
  LeadQualificationCriterion,
  LeadQualificationScorecard,
  LocalRuntimeInspection,
  PublicIntakeGuestContactKind,
  PublicIntakeLinkView,
  ReviseTaskInput,
  ScreeningFilterTab,
  ScreeningSessionCountsView,
  ScreeningSessionStatus,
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
import {
  InboxEmpty,
  LeadSummary,
  WorkspaceReceipts,
  formatWorkspaceMinorMoney,
  leadPriority,
  matchesInboxSearch,
  needsFollowup,
  needsNegotiationDecision,
  type InboxPage,
  type UnifiedScreeningLead,
} from "./WorkspaceInbox.js";
import "../styles/workspace-inbox.css";
import { Avatar } from "./Avatar.js";
import { TaskReviewsPanel } from "./TaskReviewsPanel.js";
import { VillagerSprite } from "./VillagerSprite.js";

export interface WorkspaceStageProps {
  readonly onOpenCollaboration?: (projectId: string) => void;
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
  readonly minimalistMode?: boolean;
  readonly runnerOnline?: boolean;
  readonly stopRequestedTaskIds?: ReadonlySet<string>;
  readonly onNotifyToast?: ((msg: string) => void) | undefined;
  readonly commercialRoi?: CommercialRoiSummaryView | null | undefined;
  readonly intakeOverview?: IntakeLinksOverviewResponse | null | undefined;
  readonly localRuntimes?: readonly LocalRuntimeInspection[] | undefined;
  readonly onOpenIntakeModal?:
    | ((
        tab?: "link_setup" | "paste_triage",
        initialSessionId?: string | null,
      ) => void)
    | undefined;
  readonly onOpenIntakeFollowup?:
    | ((intakeSessionId: string) => void)
    | undefined;
  readonly onOverflowLeadPublished?: (() => void) | undefined;
  readonly onDraftCommercialProposal?:
    | ((input: DraftCommercialProposalInput) => Promise<void>)
    | undefined;
  readonly onUpdateIntakeSessionStatus?:
    | ((
        sessionId: string,
        hostActionStatus:
          | "unread"
          | "shortlisted"
          | "proposal_drafted"
          | "archived",
      ) => Promise<void>)
    | undefined;
  readonly availableBots?: readonly ActorView[] | undefined;
  readonly a2aRefreshNonce?: number | undefined;
  readonly getSessionGeneration?: (() => number) | undefined;
  readonly onA2ADealProposalDrafted?:
    | ((
        drafted: DraftCommercialProposalResponse,
        originSessionGen?: number,
        isOriginStageActive?: () => boolean,
      ) => Promise<boolean>)
    | ((
        drafted: DraftCommercialProposalResponse,
        originSessionGen?: number,
        isOriginStageActive?: () => boolean,
      ) => Promise<void>)
    | ((
        drafted: DraftCommercialProposalResponse,
        originSessionGen?: number,
        isOriginStageActive?: () => boolean,
      ) => void)
    | undefined;
}

const A2A_BOT_HANDLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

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

const FALLBACK_CRITERIA_TEMPLATE: readonly {
  readonly key: LeadQualificationCriterion["key"];
  readonly label_zh: string;
  readonly weight: number;
}[] = [
  { key: "problem_impact", label_zh: "业务痛点与诉求", weight: 25 },
  { key: "delivery_fit", label_zh: "合作范围匹配", weight: 20 },
  { key: "budget_fit", label_zh: "预算门槛核验", weight: 20 },
  { key: "authority", label_zh: "决策人与主体", weight: 15 },
  { key: "timeline", label_zh: "交付周期/档期", weight: 10 },
  { key: "next_step", label_zh: "下一步动作/留资", weight: 10 },
];

function buildFallbackScorecard(
  fitScore: number | null,
  status: ScreeningSessionStatus,
  qaHighlights: readonly string[],
): LeadQualificationScorecard {
  const joined = qaHighlights.join(" ");
  const hasBudget = /预算|万|元|报价|费用|薪资|usd|\$|¥/i.test(joined);
  const hasTimeline = /周期|时间|周|月|上线|排期|到岗|档期/i.test(joined);
  const isRejected = status === "mismatched" || status === "declined";

  const criteria: LeadQualificationCriterion[] = FALLBACK_CRITERIA_TEMPLATE.map(
    (tpl) => {
      let state: CriterionVerificationState = "unknown";
      let excerpt = "";
      if (tpl.key === "problem_impact") {
        const firstHl = (qaHighlights[0] ?? "").trim();
        if (firstHl.length > 0) {
          state = "inferred";
          excerpt = firstHl;
        }
      } else if (tpl.key === "delivery_fit") {
        const secondHl = (qaHighlights[1] ?? "").trim();
        if (isRejected) {
          state = "contradicted";
          excerpt = secondHl;
        } else if (secondHl.length > 0) {
          state = "inferred";
          excerpt = secondHl;
        }
      } else if (tpl.key === "budget_fit") {
        if (isRejected && hasBudget) {
          state = "contradicted";
          excerpt = joined.slice(0, 48);
        } else if (hasBudget) {
          state = "inferred";
          excerpt = joined.slice(0, 48);
        }
      } else if (tpl.key === "timeline") {
        if (hasTimeline) {
          state = "inferred";
          excerpt = joined.slice(0, 48);
        }
      } else if (tpl.key === "next_step") {
        if (status === "handed_off") {
          state = "inferred";
          excerpt = "系统状态：已转入主理人会话直聊";
        }
      }
      return {
        key: tpl.key,
        label_zh: tpl.label_zh,
        weight: tpl.weight,
        state,
        evidence_excerpt: excerpt,
      };
    },
  );
  const verifiedCount = criteria.filter(
    (c) => c.state === "confirmed" || c.state === "inferred",
  ).length;
  return {
    fit_score: fitScore,
    completeness_pct: Math.round((verifiedCount / criteria.length) * 100),
    verified_count: verifiedCount,
    total_criteria_count: criteria.length,
    hard_disqualifier: isRejected ? "核心门槛或合作方向不匹配" : null,
    original_budget_text: null,
    fx_rate_note: null,
    missing_questions: [],
    criteria,
  };
}

const WORKSPACE_GENERIC_GUEST_NAMES = new Set<string>([
  "外部咨询客户",
  "外部访客",
  "外部免登录访客",
  "微信/邮件导入客户",
  "微信/邮件询盘客户",
  "微信/邮件导入",
]);

function isWorkspaceLoopbackHost(): boolean {
  if (typeof window === "undefined") return false;
  const raw = window.location.hostname.trim().toLowerCase();
  const h = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "0:0:0:0:0:0:0:1" ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

function buildWorkspaceFollowupReply(params: {
  readonly rawGuestName: string;
  readonly missingQuestions: readonly string[];
  readonly continuationPath: string | null;
  readonly activeLink: PublicIntakeLinkView | null;
}): string {
  const cleanName = params.rawGuestName.trim();
  const greeting =
    cleanName.length > 0 && !WORKSPACE_GENERIC_GUEST_NAMES.has(cleanName)
      ? `您好，${cleanName}！感谢您的咨询。`
      : "您好！感谢您的咨询。";
  const topSvc = params.activeLink?.service_menu?.[0] ?? null;
  const svcAnchor = topSvc
    ? `我们针对「${topSvc.title}」的标准交付周期一般为 ${topSvc.timeline_label || "按里程碑核定"}${
        topSvc.budget_band_label ? `（${topSvc.budget_band_label}）` : ""
      }。`
    : "";
  const questions =
    params.missingQuestions.length > 0
      ? params.missingQuestions.slice(0, 2)
      : [
          "方便补充一下本次项目的期望上线节点与大致预算规划区间吗？",
          "本次首期必须落地的核心交付模块有哪些？",
        ];
  const numbered = questions
    .map(
      (q, idx) =>
        `${String(idx + 1)}. ${q.replace(/^[0-9]+[.)、\s]+/u, "").trim()}`,
    )
    .join("\n");
  const contPath =
    params.continuationPath || params.activeLink?.public_path || null;
  const contTail =
    contPath && !isWorkspaceLoopbackHost() && typeof window !== "undefined"
      ? `\n\n也可点此免登录查看标准服务包并补充需求要素：${window.location.origin}${contPath}`
      : "";
  return `${greeting}${svcAnchor ? ` ${svcAnchor}` : ""}\n为给您核定准确的实施里程碑与报价方案，麻烦再确认以下两点：\n${numbered}${contTail}`;
}

function contactKindLabelZh(kind: PublicIntakeGuestContactKind | null): string {
  if (kind === "wechat") return "微信号";
  if (kind === "email") return "邮箱";
  if (kind === "phone") return "电话";
  return "联系方式";
}

async function copyTextWithFallback(
  value: string,
  isStillCurrent?: () => boolean,
): Promise<boolean> {
  if (isStillCurrent && !isStillCurrent()) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return isStillCurrent ? isStillCurrent() : true;
    } catch {
      // Fall back to execCommand below only if originating scope is still current
    }
  }
  if (isStillCurrent && !isStillCurrent()) {
    return false;
  }
  if (typeof document !== "undefined" && document.body) {
    const helper = document.createElement("textarea");
    try {
      helper.value = value;
      helper.setAttribute("readonly", "true");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      helper.style.pointerEvents = "none";
      document.body.appendChild(helper);
      helper.focus();
      helper.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      helper.value = "";
      if (helper.parentNode) {
        helper.parentNode.removeChild(helper);
      }
    }
  }
  return false;
}

function criterionStateClass(state: CriterionVerificationState): string {
  if (state === "confirmed") return "is-confirmed";
  if (state === "inferred") return "is-inferred";
  if (state === "contradicted") return "is-contradicted";
  return "is-unknown";
}

function criterionStatePrefix(state: CriterionVerificationState): string {
  if (state === "confirmed") return "✓";
  if (state === "inferred") return "◐";
  if (state === "contradicted") return "✕";
  return "⏳";
}

function criterionStateSuffix(state: CriterionVerificationState): string {
  if (state === "contradicted") return " · 触犯红线";
  if (state === "unknown") return " · 待确认";
  return "";
}

function formatA2ANegotiationStopReasonZh(
  stopReason: A2ANegotiationStopReason | null,
): string | null {
  if (!stopReason) return null;
  if (stopReason === "token_limit") return "已用完本次额度";
  if (stopReason === "duplicate_semantic") return "暂无新进展";
  if (stopReason === "turn_limit") return "已达对话轮数上限";
  if (stopReason === "timeout") return "会话超时";
  if (stopReason === "revoked") return "授权已撤销";
  if (stopReason === "matched") return "条款初步一致";
  if (stopReason === "mismatched") return "条件不匹配";
  if (stopReason === "escalate_to_human") return "需人工确认";
  return stopReason;
}

function formatA2ATurnKindLabelZh(kind: A2ANegotiationTurnKind): string {
  if (kind === "offer") return "首轮报价诉求";
  if (kind === "counter") return "还价与范围对齐";
  if (kind === "clarify") return "条款澄清";
  if (kind === "accept") return "达成意向";
  if (kind === "decline") return "礼貌婉拒";
  return "升级主理人拍板";
}

function ScorecardStrip({
  scorecard,
  fallbackScore,
  fallbackStatus,
  qaHighlights,
}: {
  readonly scorecard?: LeadQualificationScorecard | null | undefined;
  readonly fallbackScore: number | null;
  readonly fallbackStatus: ScreeningSessionStatus;
  readonly qaHighlights: readonly string[];
}) {
  const [expandedCriterionKey, setExpandedCriterionKey] = useState<
    LeadQualificationCriterion["key"] | null
  >(null);
  const effective =
    scorecard ?? buildFallbackScorecard(fallbackScore, fallbackStatus, qaHighlights);
  const fitScore = effective.fit_score ?? fallbackScore;
  const expandedCriterion =
    expandedCriterionKey !== null
      ? (effective.criteria.find((c) => c.key === expandedCriterionKey) ?? null)
      : null;

  return (
    <div className="bc-wedge-scorecard-strip" data-testid="lead-scorecard-strip">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
          marginBottom: 6,
        }}
      >
        <span style={{ fontSize: "12.5px", fontWeight: 750, color: "var(--text-primary)" }}>
          匹配度 {fitScore !== null ? `${String(fitScore)} 分` : "待核实"} · 要素核实{" "}
          {String(effective.verified_count)}/{String(effective.total_criteria_count)}
        </span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {effective.original_budget_text ? (
            <span className="bc-wedge-badge bc-wedge-badge--cli">
              客户自述原话：{effective.original_budget_text}
              {effective.fx_rate_note ? ` (${effective.fx_rate_note})` : ""}
            </span>
          ) : null}
          {effective.hard_disqualifier ? (
            <span className="bc-wedge-criterion-pill is-contradicted">
              未满足：{effective.hard_disqualifier}
            </span>
          ) : null}
        </div>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {effective.criteria.map((c) => {
          const cleanEvidence = c.evidence_excerpt.trim();
          const shortEvidence =
            cleanEvidence.length > 18
              ? `${cleanEvidence.slice(0, 18)}…`
              : cleanEvidence;
          const isExpandable = cleanEvidence.length > 0;
          const isExpanded = expandedCriterionKey === c.key;
          return (
            <button
              key={c.key}
              type="button"
              className={`bc-wedge-criterion-pill ${criterionStateClass(c.state)}`}
              style={{
                cursor: isExpandable ? "pointer" : "default",
                fontFamily: "inherit",
              }}
              aria-expanded={isExpandable ? isExpanded : undefined}
              title={
                cleanEvidence
                  ? `${c.label_zh}（${
                      c.state === "inferred" ? "摘要推断" : "客户自述原话"
                    }）：${cleanEvidence}`
                  : `${c.label_zh}${criterionStateSuffix(c.state)}`
              }
              onClick={() => {
                if (!isExpandable) return;
                setExpandedCriterionKey((prev) =>
                  prev === c.key ? null : c.key,
                );
              }}
            >
              {criterionStatePrefix(c.state)} {c.label_zh}
              {shortEvidence &&
              (c.state === "confirmed" ||
                c.state === "inferred" ||
                c.state === "contradicted")
                ? ` (${shortEvidence})`
                : criterionStateSuffix(c.state)}
            </button>
          );
        })}
      </div>

      {expandedCriterion && expandedCriterion.evidence_excerpt.trim() ? (
        <div
          style={{
            marginTop: 7,
            padding: "6px 10px",
            borderRadius: 8,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            fontSize: "12px",
            color: "var(--text-secondary)",
            lineHeight: 1.5,
          }}
        >
          <strong style={{ color: "var(--text-primary)" }}>
            {expandedCriterion.label_zh} ·{" "}
            {expandedCriterion.state === "inferred"
              ? "摘要推断："
              : "客户自述原话："}
          </strong>
          {expandedCriterion.evidence_excerpt.trim()}
        </div>
      ) : null}
    </div>
  );
}

export function WorkspaceStage({
  onOpenCollaboration,
  me = null,
  subTab = "screening",
  onSelectSubTab,
  screeningFilter = "all",
  onSelectScreeningFilter,
  screeningSessions = [],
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
  minimalistMode = false,
  runnerOnline = true,
  stopRequestedTaskIds,
  onNotifyToast,
  commercialRoi = null,
  intakeOverview = null,
  onOpenIntakeModal,
  onOpenIntakeFollowup,
  onOverflowLeadPublished,
  onDraftCommercialProposal,
  onUpdateIntakeSessionStatus,
  availableBots = [],
  a2aRefreshNonce = 0,
  getSessionGeneration,
  onA2ADealProposalDrafted,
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
  const [rolePerspective, setRolePerspective] = useState<InboxPage | null>(null);
  const [assistantView, setAssistantView] = useState<"negotiations" | "proposals" | null>(null);
  const [showArchivedIntakeOnly, setShowArchivedIntakeOnly] = useState(false);
  const [inboxQuery, setInboxQuery] = useState("");
  const [screeningSort, setScreeningSort] = useState<"priority" | "latest" | "score_desc">("priority");
  const [negotiationsUnavailable, setNegotiationsUnavailable] = useState(false);
  const [proposalsUnavailable, setProposalsUnavailable] = useState(false);
  const [draftingProposalKey, setDraftingProposalKey] = useState<string | null>(
    null,
  );
  const [copiedBannerLink, setCopiedBannerLink] = useState(false);
  const [copiedContactSessionId, setCopiedContactSessionId] = useState<
    string | null
  >(null);
  const [copiedFollowupLeadKey, setCopiedFollowupLeadKey] = useState<
    string | null
  >(null);
  const [archivingIntakeId, setArchivingIntakeId] = useState<string | null>(
    null,
  );
  const [overflowFormTarget, setOverflowFormTarget] = useState<{
    readonly leadKey: string;
    readonly intakeSessionId?: string;
    readonly screeningSessionId?: string;
    readonly summary: string;
  } | null>(null);
  const [overflowBudgetBand, setOverflowBudgetBand] = useState("");
  const [overflowTimeline, setOverflowTimeline] = useState("4–6 周");
  const [overflowTagsText, setOverflowTagsText] = useState("");
  const [overflowFeeNote, setOverflowFeeNote] = useState("");
  const [overflowConsent, setOverflowConsent] = useState(false);
  const [publishingOverflow, setPublishingOverflow] = useState(false);

  // V54 A2A Bilateral Negotiation Conclusion Cards & Reverse MCP Handoff Proposals state
  const [a2aNegotiations, setA2aNegotiations] = useState<
    readonly A2ANegotiationSessionView[]
  >([]);
  const [a2aNegotiationsLoading, setA2aNegotiationsLoading] = useState(false);
  const [decidingNegIds, setDecidingNegIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [a2aProposals, setA2aProposals] = useState<
    readonly A2AHandoffProposalView[]
  >([]);
  const [a2aProposalsLoading, setA2aProposalsLoading] = useState(false);
  const [decidingPropIds, setDecidingPropIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [preauthFormOpen, setPreauthFormOpen] = useState(false);
  const [preauthSourceBotHandle, setPreauthSourceBotHandle] = useState("");
  const [preauthTargetBotHandle, setPreauthTargetBotHandle] = useState("");
  const [preauthPathsInput, setPreauthPathsInput] = useState("src/\ndocs/");
  const [preauthMaxTokensInput, setPreauthMaxTokensInput] = useState("12000");
  const [savingPreauth, setSavingPreauth] = useState(false);

  const mountedRef = useRef(true);
  const getSessionGenerationRef = useRef(getSessionGeneration);
  getSessionGenerationRef.current = getSessionGeneration;
  const activeOwnerScopeKey = me ? `${me.actor_id}:${me.handle}` : "";
  const activeOwnerScopeRef = useRef(activeOwnerScopeKey);
  const prevOwnerScopeForEpochRef = useRef(activeOwnerScopeKey);
  const ownerEpochSeqRef = useRef(1);
  if (prevOwnerScopeForEpochRef.current !== activeOwnerScopeKey) {
    prevOwnerScopeForEpochRef.current = activeOwnerScopeKey;
    ownerEpochSeqRef.current += 1;
  }
  activeOwnerScopeRef.current = activeOwnerScopeKey;
  const negListReadSeqRef = useRef(0);
  const negReadInFlightRef = useRef(false);
  const inFlightNegMutCountRef = useRef(0);
  const negNeedRefetchRef = useRef(false);
  const negOpCounterRef = useRef(0);
  const negCardMutSeqRef = useRef<Map<string, number>>(new Map());
  const inFlightNegIdsRef = useRef<Set<string>>(new Set());
  const propListReadSeqRef = useRef(0);
  const propReadInFlightRef = useRef(false);
  const inFlightPropMutCountRef = useRef(0);
  const propNeedRefetchRef = useRef(false);
  const propOpCounterRef = useRef(0);
  const propCardMutSeqRef = useRef<Map<string, number>>(new Map());
  const inFlightPropIdsRef = useRef<Set<string>>(new Set());
  const savingPreauthRef = useRef(false);
  const preauthOpSeqRef = useRef(0);
  const copyTimersRef = useRef<Set<number>>(new Set());
  const reviseTaskIdRef = useRef<string | null>(null);
  reviseTaskIdRef.current = reviseTaskId;
  const workspaceReviseOpSeqRef = useRef(0);

  const clearAllCopyTimers = useCallback((): void => {
    if (typeof window !== "undefined") {
      for (const timerId of copyTimersRef.current) {
        window.clearTimeout(timerId);
      }
    }
    copyTimersRef.current.clear();
  }, []);

  const makeWorkspaceOwnerInstanceGuard = (): (() => boolean) => {
    const originOwner = activeOwnerScopeRef.current;
    const originEpoch = ownerEpochSeqRef.current;
    return () =>
      mountedRef.current &&
      ownerEpochSeqRef.current === originEpoch &&
      activeOwnerScopeRef.current === originOwner;
  };

  const makeWorkspaceCopyGuard = (): (() => boolean) => {
    const isOwnerCurrent = makeWorkspaceOwnerInstanceGuard();
    const originSessionGen = getSessionGenerationRef.current?.();
    return () =>
      isOwnerCurrent() &&
      (originSessionGen === undefined ||
        getSessionGenerationRef.current?.() === originSessionGen);
  };

  const scheduleScopedCopyTimer = (
    guard: () => boolean,
    fn: () => void,
    delayMs = 1800,
  ): void => {
    if (typeof window === "undefined") return;
    const timerId = window.setTimeout(() => {
      copyTimersRef.current.delete(timerId);
      if (guard()) {
        fn();
      }
    }, delayMs);
    copyTimersRef.current.add(timerId);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeOwnerScopeRef.current = "";
      negListReadSeqRef.current += 1;
      propListReadSeqRef.current += 1;
      negReadInFlightRef.current = false;
      propReadInFlightRef.current = false;
      negCardMutSeqRef.current.clear();
      propCardMutSeqRef.current.clear();
      inFlightNegIdsRef.current.clear();
      inFlightPropIdsRef.current.clear();
      savingPreauthRef.current = false;
      preauthOpSeqRef.current += 1;
      workspaceReviseOpSeqRef.current += 1;
      reviseTaskIdRef.current = null;
      clearAllCopyTimers();
    };
  }, [clearAllCopyTimers]);

  useEffect(() => {
    getSessionGenerationRef.current = getSessionGeneration;
    activeOwnerScopeRef.current = activeOwnerScopeKey;
    reviseTaskIdRef.current = reviseTaskId;
  });

  const reloadA2ANegotiations = useCallback((): void => {
    if (!mountedRef.current) return;
    const ownerScope = activeOwnerScopeRef.current;
    if (!ownerScope) {
      setA2aNegotiations([]);
      setA2aNegotiationsLoading(false);
      return;
    }
    if (inFlightNegMutCountRef.current > 0) {
      negNeedRefetchRef.current = true;
      setA2aNegotiationsLoading(false);
      return;
    }
    const reqId = ++negListReadSeqRef.current;
    const originOwnerEpoch = ownerEpochSeqRef.current;
    const originSessionGen = getSessionGenerationRef.current?.();
    negReadInFlightRef.current = true;
    setA2aNegotiationsLoading(true);
    void platformApi
      .listA2ANegotiations()
      .then((res) => {
        if (
          !mountedRef.current ||
          negListReadSeqRef.current !== reqId ||
          inFlightNegMutCountRef.current > 0 ||
          ownerEpochSeqRef.current !== originOwnerEpoch ||
          activeOwnerScopeRef.current !== ownerScope ||
          (originSessionGen !== undefined &&
            getSessionGenerationRef.current?.() !== originSessionGen)
        ) {
          return;
        }
        setNegotiationsUnavailable(false);
        setA2aNegotiations(res.sessions);
      })
      .catch(() => {
        if (
          mountedRef.current && negListReadSeqRef.current === reqId &&
          ownerEpochSeqRef.current === originOwnerEpoch && activeOwnerScopeRef.current === ownerScope &&
          (originSessionGen === undefined || getSessionGenerationRef.current?.() === originSessionGen)
        ) {
          setNegotiationsUnavailable(true);
        }
      })
      .finally(() => {
        if (negListReadSeqRef.current === reqId) {
          negReadInFlightRef.current = false;
          if (mountedRef.current) {
            setA2aNegotiationsLoading(false);
          }
        }
      });
  }, []);

  const reloadA2AProposals = useCallback((): void => {
    if (!mountedRef.current) return;
    const ownerScope = activeOwnerScopeRef.current;
    if (!ownerScope) {
      setA2aProposals([]);
      setA2aProposalsLoading(false);
      return;
    }
    if (inFlightPropMutCountRef.current > 0) {
      propNeedRefetchRef.current = true;
      setA2aProposalsLoading(false);
      return;
    }
    const reqId = ++propListReadSeqRef.current;
    const originOwnerEpoch = ownerEpochSeqRef.current;
    const originSessionGen = getSessionGenerationRef.current?.();
    propReadInFlightRef.current = true;
    setA2aProposalsLoading(true);
    void platformApi
      .listHandoffProposals()
      .then((res) => {
        if (
          !mountedRef.current ||
          propListReadSeqRef.current !== reqId ||
          inFlightPropMutCountRef.current > 0 ||
          ownerEpochSeqRef.current !== originOwnerEpoch ||
          activeOwnerScopeRef.current !== ownerScope ||
          (originSessionGen !== undefined &&
            getSessionGenerationRef.current?.() !== originSessionGen)
        ) {
          return;
        }
        setProposalsUnavailable(false);
        setA2aProposals(res.proposals);
      })
      .catch(() => {
        if (
          mountedRef.current && propListReadSeqRef.current === reqId &&
          ownerEpochSeqRef.current === originOwnerEpoch && activeOwnerScopeRef.current === ownerScope &&
          (originSessionGen === undefined || getSessionGenerationRef.current?.() === originSessionGen)
        ) {
          setProposalsUnavailable(true);
        }
      })
      .finally(() => {
        if (propListReadSeqRef.current === reqId) {
          propReadInFlightRef.current = false;
          if (mountedRef.current) {
            setA2aProposalsLoading(false);
          }
        }
      });
  }, []);

  // Reset screening perspective & open drawers whenever the signed-in account switches
  useEffect(() => {
    activeOwnerScopeRef.current = activeOwnerScopeKey;
    setRolePerspective(null);
    setScreeningSort("priority");
    setShowArchivedIntakeOnly(false);
    setAssistantView(null);
    setInboxQuery("");
    setNegotiationsUnavailable(false);
    setProposalsUnavailable(false);
    setOverflowFormTarget(null);
    setOverflowConsent(false);
    setPoliteNoteDrafts({});
    setPitfallDrafts({});
    setCoachingFeedbackBySession({});
    setDeclineConfirmSessionId(null);
    setPitfallOpenSessionId(null);
    workspaceReviseOpSeqRef.current += 1;
    reviseTaskIdRef.current = null;
    setReviseTaskId(null);
    setReviseFeedback("");
    setSubmittingRevise(false);
    negListReadSeqRef.current += 1;
    propListReadSeqRef.current += 1;
    negReadInFlightRef.current = false;
    propReadInFlightRef.current = false;
    inFlightNegMutCountRef.current = 0;
    inFlightPropMutCountRef.current = 0;
    negNeedRefetchRef.current = false;
    propNeedRefetchRef.current = false;
    negCardMutSeqRef.current.clear();
    propCardMutSeqRef.current.clear();
    inFlightNegIdsRef.current.clear();
    inFlightPropIdsRef.current.clear();
    savingPreauthRef.current = false;
    preauthOpSeqRef.current += 1;
    clearAllCopyTimers();
    setCopiedBannerLink(false);
    setCopiedContactSessionId(null);
    setCopiedFollowupLeadKey(null);
    setA2aNegotiations([]);
    setA2aNegotiationsLoading(false);
    setDecidingNegIds(new Set());
    setA2aProposals([]);
    setA2aProposalsLoading(false);
    setDecidingPropIds(new Set());
    setPreauthFormOpen(false);
    setPreauthSourceBotHandle("");
    setPreauthTargetBotHandle("");
    setPreauthPathsInput("src/\ndocs/");
    setPreauthMaxTokensInput("12000");
    setSavingPreauth(false);
  }, [activeOwnerScopeKey, clearAllCopyTimers]);

  useEffect(() => {
    if (!activeOwnerScopeKey) return;
    reloadA2ANegotiations();
    reloadA2AProposals();
  }, [activeOwnerScopeKey, a2aRefreshNonce, reloadA2ANegotiations, reloadA2AProposals]);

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
          text: "已记入《避坑小本本》长期规则",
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
  const allExternalSessions = intakeOverview?.sessions ?? [];
  const externalIntakeSessions = allExternalSessions.filter(
    (s) => s.host_action_status !== "archived",
  );
  const archivedExternalSessions = allExternalSessions.filter(
    (s) => s.host_action_status === "archived",
  );
  const applicantSessions = screeningSessions.filter((s) =>
    Boolean(me && s.applicant.handle === me.handle && s.host.handle !== me.handle),
  );

  useEffect(() => {
    if (rolePerspective !== null) return;
    if (
      hostSessions.length === 0 &&
      externalIntakeSessions.length === 0 &&
      applicantSessions.length === 0
    ) {
      return;
    }
    setRolePerspective(
      hostSessions.length === 0 &&
        externalIntakeSessions.length === 0 &&
        applicantSessions.length > 0
        ? "applicant"
        : "host",
    );
  }, [
    rolePerspective,
    hostSessions.length,
    externalIntakeSessions.length,
    applicantSessions.length,
  ]);

  const effectivePerspective: InboxPage =
    rolePerspective ??
    (hostSessions.length === 0 &&
    externalIntakeSessions.length === 0 &&
    applicantSessions.length > 0
      ? "applicant"
      : "host");

  const unifiedScopedLeads: readonly UnifiedScreeningLead[] =
    effectivePerspective === "host"
      ? [
          ...externalIntakeSessions.map(
            (ext): UnifiedScreeningLead => ({
              kind: "external",
              key: `ext_${ext.intake_session_id}`,
              ext,
              status: ext.status,
              score: ext.scorecard?.fit_score ?? ext.match_score,
              updatedAt: ext.updated_at,
            }),
          ),
          ...hostSessions.map(
            (session): UnifiedScreeningLead => ({
              kind: "internal",
              key: `int_${session.session_id}`,
              session,
              status: session.status,
              score: session.scorecard?.fit_score ?? session.match_score,
              updatedAt: session.updated_at,
            }),
          ),
        ]
      : applicantSessions.map(
          (session): UnifiedScreeningLead => ({
            kind: "internal",
            key: `int_${session.session_id}`,
            session,
            status: session.status,
            score: null,
            updatedAt: session.updated_at,
          }),
        );

  const countLeadsByStatus = (
    list: readonly UnifiedScreeningLead[],
    predicate: (item: UnifiedScreeningLead) => boolean,
  ): number => list.filter(predicate).length;

  const followupCount = hostSessions.filter(needsFollowup).length +
    externalIntakeSessions.filter(needsFollowup).length;

  const activeIntakeLink =
    intakeOverview?.active_link?.status === "active"
      ? intakeOverview.active_link
      : null;

  const handleOpenAppendReplySession = (intakeSessionId: string): void => {
    if (onOpenIntakeFollowup) {
      onOpenIntakeFollowup(intakeSessionId);
      return;
    }
    onOpenIntakeModal?.("paste_triage", intakeSessionId);
  };

  const toggleOverflowForm = (params: {
    readonly leadKey: string;
    readonly intakeSessionId?: string;
    readonly screeningSessionId?: string;
    readonly summary: string;
    readonly defaultBudgetBand: string | null;
    readonly precheckedConsent: boolean;
  }): void => {
    if (overflowFormTarget?.leadKey === params.leadKey) {
      setOverflowFormTarget(null);
      return;
    }
    setOverflowFormTarget({
      leadKey: params.leadKey,
      ...(params.intakeSessionId
        ? { intakeSessionId: params.intakeSessionId }
        : {}),
      ...(params.screeningSessionId
        ? { screeningSessionId: params.screeningSessionId }
        : {}),
      summary: params.summary,
    });
    setOverflowBudgetBand(params.defaultBudgetBand || "预算区间待同行核定");
    setOverflowTimeline("4–6 周");
    setOverflowTagsText("");
    setOverflowFeeNote("");
    setOverflowConsent(params.precheckedConsent);
  };

  const submitWorkspaceOverflowLead = async (): Promise<void> => {
    if (!overflowFormTarget || publishingOverflow) return;
    if (!overflowConsent) {
      onNotifyToast?.("请先勾选确认已获客户同意脱敏转介绍");
      return;
    }
    setPublishingOverflow(true);
    try {
      const tags = overflowTagsText
        .split(/[,，、/\s]+/u)
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      await platformApi.publishOverflowLeadToPlaza({
        ...(overflowFormTarget.intakeSessionId
          ? { intake_session_id: overflowFormTarget.intakeSessionId }
          : {}),
        ...(overflowFormTarget.screeningSessionId
          ? { screening_session_id: overflowFormTarget.screeningSessionId }
          : {}),
        raw_requirement_summary: overflowFormTarget.summary,
        budget_band_label: overflowBudgetBand.trim() || "预算区间待议",
        ...(overflowTimeline.trim()
          ? { timeline_label: overflowTimeline.trim() }
          : {}),
        ...(tags.length > 0 ? { tech_stack_tags: tags } : {}),
        ...(overflowFeeNote.trim()
          ? { referral_fee_note: overflowFeeNote.trim() }
          : {}),
        client_consent_confirmed: true,
      });
      setOverflowFormTarget(null);
      onOverflowLeadPublished?.();
      onNotifyToast?.("🤝 已自动剥离客户敏感联系方式并发布脱敏转包需求至广场");
    } catch (err) {
      onNotifyToast?.(
        err instanceof Error ? err.message : "脱敏转包发布失败，请稍后重试",
      );
    } finally {
      setPublishingOverflow(false);
    }
  };

  const handleDecideNegotiationCard = (
    session: A2ANegotiationSessionView,
    decision: "accept" | "reject",
  ): void => {
    if (
      !needsNegotiationDecision(session)
    ) {
      return;
    }
    if (
      inFlightNegIdsRef.current.has(session.session_id) ||
      decidingNegIds.has(session.session_id)
    ) {
      return;
    }
    const originOwner = activeOwnerScopeRef.current;
    if (!originOwner || !mountedRef.current) return;
    const originOwnerEpoch = ownerEpochSeqRef.current;
    const originSessionGen = getSessionGeneration?.();
    const cardMutId = ++negOpCounterRef.current;
    inFlightNegIdsRef.current.add(session.session_id);
    negCardMutSeqRef.current.set(session.session_id, cardMutId);
    if (negReadInFlightRef.current || inFlightNegMutCountRef.current > 0) {
      negNeedRefetchRef.current = true;
    }
    if (negReadInFlightRef.current) {
      negListReadSeqRef.current += 1;
      negReadInFlightRef.current = false;
      setA2aNegotiationsLoading(false);
    }
    inFlightNegMutCountRef.current += 1;
    setDecidingNegIds((prev) => {
      const next = new Set(prev);
      next.add(session.session_id);
      return next;
    });

    const isOwnerInstanceStillMounted = (): boolean =>
      mountedRef.current &&
      ownerEpochSeqRef.current === originOwnerEpoch &&
      activeOwnerScopeRef.current === originOwner;

    const isDecisionScopeStillCurrent = (): boolean =>
      isOwnerInstanceStillMounted() &&
      negCardMutSeqRef.current.get(session.session_id) === cardMutId &&
      (originSessionGen === undefined ||
        getSessionGeneration?.() === originSessionGen);

    void platformApi
      .decideA2AConclusionCard(session.session_id, {
        decision,
        ...(decision === "accept" ? { auto_draft_deal_proposal: true } : {}),
      })
      .then(async (res) => {
        if (!isDecisionScopeStillCurrent()) {
          if (isOwnerInstanceStillMounted()) {
            negNeedRefetchRef.current = true;
          }
          return;
        }
        setA2aNegotiations((prev) =>
          prev.map((item) =>
            item.session_id === res.session.session_id ? res.session : item,
          ),
        );
        if (res.drafted_proposal) {
          if (!isDecisionScopeStillCurrent()) return;
          if (onA2ADealProposalDrafted) {
            const applied = await Promise.resolve(
              onA2ADealProposalDrafted(
                res.drafted_proposal,
                originSessionGen,
                isDecisionScopeStillCurrent,
              ),
            );
            if (applied === undefined && isDecisionScopeStillCurrent()) {
              onNotifyToast?.(
                "已确认合作意向并打开方案草稿",
              );
            }
          } else {
            onInspectTask(res.drafted_proposal.task_id);
            onNotifyToast?.(
              "已确认合作意向并打开方案草稿",
            );
          }
        } else {
          if (!isDecisionScopeStillCurrent()) return;
          onNotifyToast?.(
            decision === "accept"
              ? "已确认合作意向"
              : "已婉拒并归档",
          );
        }
      })
      .catch((err) => {
        if (isOwnerInstanceStillMounted()) {
          negNeedRefetchRef.current = true;
        }
        if (!isDecisionScopeStillCurrent()) return;
        onNotifyToast?.(
          err instanceof Error ? err.message : "提交决定失败，请重试",
        );
      })
      .finally(() => {
        if (isOwnerInstanceStillMounted()) {
          if (
            originSessionGen !== undefined &&
            getSessionGeneration?.() !== originSessionGen
          ) {
            negNeedRefetchRef.current = true;
          }
          inFlightNegMutCountRef.current = Math.max(
            0,
            inFlightNegMutCountRef.current - 1,
          );
          if (negCardMutSeqRef.current.get(session.session_id) === cardMutId) {
            negCardMutSeqRef.current.delete(session.session_id);
            inFlightNegIdsRef.current.delete(session.session_id);
            setDecidingNegIds((prev) => {
              const next = new Set(prev);
              next.delete(session.session_id);
              return next;
            });
          }
          if (
            inFlightNegMutCountRef.current === 0 &&
            negNeedRefetchRef.current
          ) {
            negNeedRefetchRef.current = false;
            reloadA2ANegotiations();
          }
        }
      });
  };

  const handleDecideHandoffProposal = (
    proposal: A2AHandoffProposalView,
    decision: "approve" | "reject",
  ): void => {
    if (proposal.status !== "awaiting_human_approval") return;
    if (
      inFlightPropIdsRef.current.has(proposal.proposal_id) ||
      decidingPropIds.has(proposal.proposal_id)
    ) {
      return;
    }
    const originOwner = activeOwnerScopeRef.current;
    if (!originOwner || !mountedRef.current) return;
    const originOwnerEpoch = ownerEpochSeqRef.current;
    const originSessionGen = getSessionGeneration?.();
    const cardMutId = ++propOpCounterRef.current;
    inFlightPropIdsRef.current.add(proposal.proposal_id);
    propCardMutSeqRef.current.set(proposal.proposal_id, cardMutId);
    if (propReadInFlightRef.current || inFlightPropMutCountRef.current > 0) {
      propNeedRefetchRef.current = true;
    }
    if (propReadInFlightRef.current) {
      propListReadSeqRef.current += 1;
      propReadInFlightRef.current = false;
      setA2aProposalsLoading(false);
    }
    inFlightPropMutCountRef.current += 1;
    setDecidingPropIds((prev) => {
      const next = new Set(prev);
      next.add(proposal.proposal_id);
      return next;
    });

    const isOwnerInstanceStillMounted = (): boolean =>
      mountedRef.current &&
      ownerEpochSeqRef.current === originOwnerEpoch &&
      activeOwnerScopeRef.current === originOwner;

    const isProposalScopeStillCurrent = (): boolean =>
      isOwnerInstanceStillMounted() &&
      propCardMutSeqRef.current.get(proposal.proposal_id) === cardMutId &&
      (originSessionGen === undefined ||
        getSessionGeneration?.() === originSessionGen);

    void platformApi
      .decideHandoffProposal(proposal.proposal_id, {
        decision,
        expected_proposal_sha256: proposal.proposal_sha256,
      })
      .then((res) => {
        if (!isProposalScopeStillCurrent()) {
          if (isOwnerInstanceStillMounted()) {
            propNeedRefetchRef.current = true;
          }
          return;
        }
        setA2aProposals((prev) =>
          prev.map((item) =>
            item.proposal_id === res.proposal.proposal_id
              ? res.proposal
              : item,
          ),
        );
        onNotifyToast?.(
          decision === "approve"
            ? `✅ 已批准并按 SHA-256 范围绑定派发协作提议（@${proposal.source_bot_handle} → @${proposal.target_bot_handle}）`
            : "🚫 已驳回该越界 Agent 协作提议",
        );
      })
      .catch((err) => {
        if (isOwnerInstanceStillMounted()) {
          propNeedRefetchRef.current = true;
        }
        if (!isProposalScopeStillCurrent()) return;
        onNotifyToast?.(
          err instanceof Error ? err.message : "裁决 Agent 协作提议失败",
        );
      })
      .finally(() => {
        if (isOwnerInstanceStillMounted()) {
          if (
            originSessionGen !== undefined &&
            getSessionGeneration?.() !== originSessionGen
          ) {
            propNeedRefetchRef.current = true;
          }
          inFlightPropMutCountRef.current = Math.max(
            0,
            inFlightPropMutCountRef.current - 1,
          );
          if (
            propCardMutSeqRef.current.get(proposal.proposal_id) === cardMutId
          ) {
            propCardMutSeqRef.current.delete(proposal.proposal_id);
            inFlightPropIdsRef.current.delete(proposal.proposal_id);
            setDecidingPropIds((prev) => {
              const next = new Set(prev);
              next.delete(proposal.proposal_id);
              return next;
            });
          }
          if (
            inFlightPropMutCountRef.current === 0 &&
            propNeedRefetchRef.current
          ) {
            propNeedRefetchRef.current = false;
            reloadA2AProposals();
          }
        }
      });
  };

  const handleSavePreauthorization = async (): Promise<void> => {
    if (savingPreauthRef.current || savingPreauth) return;
    const rawTarget = preauthTargetBotHandle.trim();
    const targetHandle = rawTarget.startsWith("@")
      ? rawTarget.slice(1)
      : rawTarget;
    if (!A2A_BOT_HANDLE_RE.test(targetHandle)) {
      onNotifyToast?.(
        "请填写格式有效的目标被调助手 @handle（字母数字、下划线或连字符）",
      );
      return;
    }

    let sourceHandleOrWildcard: string | null = null;
    if (preauthSourceBotHandle.length > 0) {
      const trimmedSource = preauthSourceBotHandle.trim();
      if (trimmedSource.length === 0) {
        onNotifyToast?.(
          "发起方助手不能仅为空格（完全留空才代表授权我方全部自有助手）",
        );
        return;
      }
      const candidateSource = trimmedSource.startsWith("@")
        ? trimmedSource.slice(1)
        : trimmedSource;
      if (!A2A_BOT_HANDLE_RE.test(candidateSource)) {
        onNotifyToast?.(
          "发起方助手 @handle 格式无效（完全留空才代表授权我方全部自有助手）",
        );
        return;
      }
      sourceHandleOrWildcard = candidateSource;
    }

    const allowedPaths = preauthPathsInput
      .split(/\r?\n/u)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const rawMaxTokens = preauthMaxTokensInput.trim();
    if (!/^\d+$/.test(rawMaxTokens)) {
      onNotifyToast?.("单次 Token 预算上限须为 500–200000 之间的纯整数");
      return;
    }
    const parsedTokens = Number(rawMaxTokens);
    if (
      !Number.isSafeInteger(parsedTokens) ||
      parsedTokens < 500 ||
      parsedTokens > 200_000
    ) {
      onNotifyToast?.("单次 Token 预算上限须在 500 至 200000 之间");
      return;
    }

    const originOwner = activeOwnerScopeRef.current;
    if (!originOwner || !mountedRef.current) return;
    const originOwnerEpoch = ownerEpochSeqRef.current;
    const originSessionGen = getSessionGeneration?.();
    const preauthOpId = ++preauthOpSeqRef.current;
    const isOwnerInstanceStillMounted = (): boolean =>
      mountedRef.current &&
      ownerEpochSeqRef.current === originOwnerEpoch &&
      activeOwnerScopeRef.current === originOwner;
    const isPreauthScopeCurrent = (): boolean =>
      isOwnerInstanceStillMounted() &&
      preauthOpSeqRef.current === preauthOpId &&
      (originSessionGen === undefined ||
        getSessionGeneration?.() === originSessionGen);

    savingPreauthRef.current = true;
    setSavingPreauth(true);
    try {
      await platformApi.upsertA2APreauthorization({
        source_bot_handle: sourceHandleOrWildcard,
        target_bot_handle: targetHandle,
        allowed_paths: allowedPaths,
        max_tokens: parsedTokens,
        enabled: true,
      });
      if (!isPreauthScopeCurrent()) return;
      setPreauthFormOpen(false);
      onNotifyToast?.(
        `已为 @${targetHandle} 设置只读授权，单次上限 ${String(parsedTokens)} Token`,
      );
      reloadA2AProposals();
    } catch (err) {
      if (!isPreauthScopeCurrent()) return;
      onNotifyToast?.(
        err instanceof Error ? err.message : "保存只读授权失败",
      );
    } finally {
      if (
        isOwnerInstanceStillMounted() &&
        preauthOpSeqRef.current === preauthOpId
      ) {
        savingPreauthRef.current = false;
        setSavingPreauth(false);
      }
    }
  };

  const autoDispatchedProposalsCount = a2aProposals.filter(
    (p) => p.status === "auto_dispatched",
  ).length;
  const pendingHumanProposalsCount = a2aProposals.filter(
    (p) => p.status === "awaiting_human_approval",
  ).length;

  const pendingNegotiationsCount = a2aNegotiations.filter(needsNegotiationDecision).length;
  const assistantPending = pendingNegotiationsCount + pendingHumanProposalsCount;
  const activeAssistantView = assistantView ?? (
    pendingNegotiationsCount === 0 &&
    (pendingHumanProposalsCount > 0 || (a2aNegotiations.length === 0 && a2aProposals.length > 0))
      ? "proposals" : "negotiations"
  );
  const switchInbox = (page: InboxPage): void => {
    if (effectivePerspective === page) return;
    setRolePerspective(page);
    setAssistantView(page === "assistants" ? activeAssistantView : null);
    setInboxQuery("");
    setShowArchivedIntakeOnly(false);
    onSelectScreeningFilter?.("all");
  };

  const renderReverseMcpProposalsPanel = () => (
    <section
      className="bc-a2a-panel"
      data-testid="workspace-a2a-proposals-panel"
    >
      <div className="bc-a2a-panel-head">
        <div>
          <div className="bc-a2a-title-row">
            <Plug size={15} />
            <span>协作申请</span>
            {pendingHumanProposalsCount > 0 ? (
              <span className="bc-a2a-badge bc-a2a-badge--human">
                {pendingHumanProposalsCount} 项待审批
              </span>
            ) : null}
            {autoDispatchedProposalsCount > 0 ? (
              <span className="bc-a2a-badge bc-a2a-badge--auto">
                {autoDispatchedProposalsCount} 项自动通过
              </span>
            ) : null}
          </div>
        </div>
        <div className="bc-a2a-meta-pills">
          <button
            type="button"
            className="bc-btn sm"
            data-testid="toggle-a2a-preauth-form-btn"
            aria-expanded={preauthFormOpen}
            onClick={() => {
              if (!preauthFormOpen && !preauthTargetBotHandle) {
                const candidateBot = availableBots.find(
                  (b) => b.kind === "bot" && b.handle !== "guide",
                );
                if (candidateBot) {
                  setPreauthTargetBotHandle(candidateBot.handle);
                }
              }
              setPreauthFormOpen((prev) => !prev);
            }}
          >
            <SlidersHorizontal size={13} />
            <span>
              {preauthFormOpen ? "收起设置" : "设置只读授权"}
            </span>
          </button>
          <button
            type="button"
            className="bc-btn sm ghost"
            data-testid="refresh-a2a-proposals-btn"
            disabled={a2aProposalsLoading}
            onClick={() => reloadA2AProposals()}
          >
            <RefreshCw size={13} />
            <span>{a2aProposalsLoading ? "同步中…" : "刷新"}</span>
          </button>
        </div>
      </div>

      {preauthFormOpen ? (
        <div
          className="bc-a2a-preauth-drawer"
          data-testid="workspace-a2a-preauth-form"
        >
          <div style={{ fontSize: "12.5px", fontWeight: 750 }}>
            仅允许指定助手在授权范围内自动读取。写入或增加预算仍需你批准。
          </div>
          <div className="bc-a2a-form-grid">
            <label className="bc-a2a-field">
              <span>接收任务的助手（必填）</span>
              <input
                type="text"
                className="bc-field-input"
                data-testid="a2a-preauth-target-bot-input"
                list="bc-a2a-preauth-bot-options"
                placeholder="如 code_reviewer 或 doc_helper"
                value={preauthTargetBotHandle}
                onChange={(e) => setPreauthTargetBotHandle(e.target.value)}
              />
              <datalist id="bc-a2a-preauth-bot-options">
                {availableBots
                  .filter((b) => b.kind === "bot")
                  .map((b) => (
                    <option key={b.handle} value={b.handle}>
                      {b.display_name} (@{b.handle})
                    </option>
                  ))}
              </datalist>
            </label>
            <label className="bc-a2a-field">
              <span>发起任务的助手（留空允许我方所有助手）</span>
              <input
                type="text"
                className="bc-field-input"
                data-testid="a2a-preauth-source-bot-input"
                placeholder="选填 @source_bot"
                value={preauthSourceBotHandle}
                onChange={(e) => setPreauthSourceBotHandle(e.target.value)}
              />
            </label>
            <label className="bc-a2a-field">
              <span>只读目录（每行一个，留空不允许访问目录）</span>
              <textarea
                rows={2}
                className="bc-field-textarea"
                data-testid="a2a-preauth-paths-input"
                placeholder={"src/\ndocs/\n（留空则仅允许任务上下文只读，不授予任何目录访问）"}
                value={preauthPathsInput}
                onChange={(e) => setPreauthPathsInput(e.target.value)}
              />
            </label>
            <label className="bc-a2a-field">
              <span>单次 Token 预算上限</span>
              <input
                type="number"
                min={500}
                max={200000}
                step={500}
                className="bc-field-input"
                data-testid="a2a-preauth-max-tokens-input"
                value={preauthMaxTokensInput}
                onChange={(e) => setPreauthMaxTokensInput(e.target.value)}
              />
            </label>
          </div>
          <div className="bc-a2a-actions-row">
            <button
              type="button"
              className="bc-btn sm ghost"
              onClick={() => setPreauthFormOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="bc-btn sm primary"
              data-testid="save-a2a-preauth-btn"
              disabled={savingPreauth || preauthTargetBotHandle.trim().length === 0}
              onClick={() => void handleSavePreauthorization()}
            >
              <span>
                {savingPreauth ? "保存中…" : "保存只读授权"}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {proposalsUnavailable ? <p role="alert">协作申请未能更新，请点击刷新重试。</p> : null}
      {a2aProposals.length === 0 ? (
        <div className="bc-a2a-empty">
          {a2aProposalsLoading
            ? "正在读取协作申请…"
            : proposalsUnavailable ? null : "还没有协作申请。助手需要委派任务或扩大权限时，你可以在这里处理。"}
        </div>
      ) : (
        <div className="bc-a2a-card-list">
          {[...a2aProposals].sort((a, b) =>
            Number(b.status === "awaiting_human_approval") - Number(a.status === "awaiting_human_approval"),
          ).map((prop) => {
            const isAwaitingHuman = prop.status === "awaiting_human_approval";
            const isAutoAllowed = prop.status === "auto_dispatched";
            const isHumanApproved = prop.status === "human_approved_dispatched";
            const isPropBusy = decidingPropIds.has(prop.proposal_id);
            const scope = prop.requested_scope;

            return (
              <article
                key={prop.proposal_id}
                className={`bc-a2a-card ${
                  isAwaitingHuman ? "bc-a2a-card--attention" : ""
                }`}
                data-testid={`a2a-proposal-card-${prop.proposal_id}`}
              >
                <div className="bc-a2a-card-top">
                  <div className="bc-a2a-party-strip">
                    <strong style={{ color: "var(--text-primary)" }}>
                      {prop.source_bot_display_name} (@
                      {prop.source_bot_handle})
                    </strong>
                    <span>委派给</span>
                    <strong style={{ color: "var(--text-primary)" }}>
                      {prop.target_bot_display_name} (@
                      {prop.target_bot_handle})
                    </strong>
                    <span>· {formatShortTime(prop.updated_at)}</span>
                  </div>

                  <div className="bc-a2a-meta-pills">
                    {isAutoAllowed ? (
                      <span className="bc-a2a-badge bc-a2a-badge--auto">
                        只读授权已自动通过
                      </span>
                    ) : isAwaitingHuman ? (
                      <span className="bc-a2a-badge bc-a2a-badge--human">
                        待你审批
                      </span>
                    ) : isHumanApproved ? (
                      <span className="bc-a2a-badge bc-a2a-badge--matched">
                        已批准并派发
                      </span>
                    ) : prop.status === "rejected" ? (
                      <span className="bc-a2a-badge">已驳回</span>
                    ) : (
                      <span className="bc-a2a-badge bc-a2a-badge--denied">
                        权限不足，已拦截
                      </span>
                    )}
                    <span className="bc-a2a-badge bc-a2a-badge--protocol">
                      权限：{{
                        read_only_probe: "只读",
                        review_comment_only: "仅审阅",
                        managed_workspace: "修改受控副本",
                        external_side_effect: "执行外部操作",
                      }[scope.permission_profile]}
                    </span>
                    <span className="bc-a2a-badge">
                      预算上限：{String(scope.max_tokens)} tok
                      {scope.max_cost.amount_minor > 0
                        ? ` / ${formatWorkspaceMinorMoney(scope.max_cost.amount_minor, scope.max_cost.currency)}`
                        : ""}
                    </span>
                  </div>
                </div>

                <div style={{ fontSize: "13px", fontWeight: 650 }}>
                  协作目标：{prop.goal_summary}
                </div>

                <div className="bc-a2a-offer-box">
                  <div>
                    <strong>申请访问：</strong>
                    {scope.allowed_paths.length > 0
                      ? scope.allowed_paths.join(", ")
                      : "仅任务上下文只读（无目录访问）"}
                  </div>
                  <details>
                    <summary>查看申请标识</summary>
                    <code>SHA-256 · {prop.proposal_sha256}</code>
                  </details>
                  {prop.policy_decision.reasons.length > 0 ? (
                    <div style={{ color: "var(--text-secondary)" }}>
                      <strong>审核原因：</strong>
                      {prop.policy_decision.reasons.join("；")}
                    </div>
                  ) : null}
                </div>

                <div className="bc-a2a-actions-row">
                  {prop.task_id ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      onClick={() => onInspectTask(prop.task_id)}
                    >
                      <FileText size={13} />
                      <span>查看关联任务</span>
                    </button>
                  ) : null}

                  {isAwaitingHuman &&
                  scope.permission_profile === "read_only_probe" ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid={`a2a-proposal-quick-preauth-btn-${prop.proposal_id}`}
                      onClick={() => {
                        setPreauthSourceBotHandle(prop.source_bot_handle);
                        setPreauthTargetBotHandle(prop.target_bot_handle);
                        setPreauthPathsInput(scope.allowed_paths.join("\n"));
                        setPreauthMaxTokensInput(String(scope.max_tokens));
                        setPreauthFormOpen(true);
                      }}
                    >
                      <span>设置只读授权</span>
                    </button>
                  ) : null}

                  {isAwaitingHuman ? (
                    <>
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid={`a2a-proposal-reject-btn-${prop.proposal_id}`}
                        disabled={isPropBusy}
                        onClick={() =>
                          handleDecideHandoffProposal(prop, "reject")
                        }
                      >
                        <span>{isPropBusy ? "处理中…" : "驳回"}</span>
                      </button>
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        data-testid={`a2a-proposal-approve-btn-${prop.proposal_id}`}
                        disabled={isPropBusy}
                        onClick={() =>
                          handleDecideHandoffProposal(prop, "approve")
                        }
                      >
                        <Check size={13} />
                        <span>{isPropBusy ? "签批派发中…" : "批准派发"}</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );

  const filterPills: readonly {
    readonly key: ScreeningFilterTab;
    readonly label: string;
    readonly count: number;
  }[] = [
    { key: "all", label: "全部", count: unifiedScopedLeads.length },
    {
      key: "matched",
      label:
        effectivePerspective === "host" ? "已匹配" : "已通过",
      count: countLeadsByStatus(
        unifiedScopedLeads,
        (s) => s.status === "matched",
      ),
    },
    {
      key: "active",
      label:
        effectivePerspective === "host" ? "待补充" : "接待中",
      count: countLeadsByStatus(
        unifiedScopedLeads,
        (s) =>
          s.status === "collecting" ||
          s.status === "borderline" ||
          (s.status as string) === "pending_host_confirm",
      ),
    },
    {
      key: "mismatched",
      label:
        effectivePerspective === "host" ? "未匹配" : "未通过",
      count: countLeadsByStatus(
        unifiedScopedLeads,
        (s) => s.status === "mismatched" || s.status === "declined",
      ),
    },
    {
      key: "handed_off",
      label: "已接手",
      count: countLeadsByStatus(
        unifiedScopedLeads,
        (s) => s.status === "handed_off",
      ),
    },
  ];

  const matchesFilterTab = (status: ScreeningSessionStatus): boolean => {
    if (screeningFilter === "all") return true;
    if (screeningFilter === "matched") return status === "matched";
    if (screeningFilter === "active") {
      return (
        status === "collecting" ||
        status === "borderline" ||
        (status as string) === "pending_host_confirm"
      );
    }
    if (screeningFilter === "mismatched") {
      return status === "mismatched" || status === "declined";
    }
    return status === "handed_off";
  };

  const baseScopedLeadsForView: readonly UnifiedScreeningLead[] =
    effectivePerspective === "host" && showArchivedIntakeOnly
      ? archivedExternalSessions.map(
          (ext): UnifiedScreeningLead => ({
            kind: "external",
            key: `ext_${ext.intake_session_id}`,
            ext,
            status: ext.status,
            score: ext.scorecard?.fit_score ?? ext.match_score,
            updatedAt: ext.updated_at,
          }),
        )
      : unifiedScopedLeads;

  const query = inboxQuery.trim().toLowerCase();
  const isHostInbox = effectivePerspective === "host";
  const hasInboxRecords = unifiedScopedLeads.length > 0 ||
    (isHostInbox && archivedExternalSessions.length > 0);
  const visibleUnifiedLeads = baseScopedLeadsForView
    .filter((item) => matchesInboxSearch(item, isHostInbox, query))
    .filter((item) =>
      showArchivedIntakeOnly ? true : matchesFilterTab(item.status),
    )
    .sort((a, b) => {
      if (isHostInbox && screeningSort === "priority") {
        const difference = leadPriority(a) - leadPriority(b);
        if (difference !== 0) return difference;
      }
      if (isHostInbox && screeningSort === "score_desc") {
        const scoreDiff = (b.score ?? -1) - (a.score ?? -1);
        if (scoreDiff !== 0) return scoreDiff;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  const copyIntakeLink = (): void => {
    if (!activeIntakeLink) return;
    const publicPath = activeIntakeLink.public_path;
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}${publicPath}`
        : publicPath;
    const isOwnerCurrent = makeWorkspaceOwnerInstanceGuard();
    const isCopyCurrent = makeWorkspaceCopyGuard();
    void copyTextWithFallback(fullUrl, isCopyCurrent).then((ok) => {
      if (!isCopyCurrent()) return;
      if (ok) {
        setCopiedBannerLink(true);
        scheduleScopedCopyTimer(isOwnerCurrent, () =>
          setCopiedBannerLink(false),
        );
        onNotifyToast?.(
          isWorkspaceLoopbackHost()
            ? "已复制本机预览链接。发给客户时，请使用公网地址或从链接设置中复制文字名片。"
            : "已复制咨询链接，客户无需登录即可提交需求。",
        );
      } else {
        onNotifyToast?.(
          `无法访问剪贴板，请手动复制：${fullUrl}`,
        );
      }
    });
  };

  const inboxPages: readonly { key: InboxPage; label: string; count?: number }[] = [
    { key: "host", label: "收到的询盘", count: followupCount },
    { key: "applicant", label: "我发起的" },
    { key: "assistants", label: "助手协作", count: assistantPending },
    { key: "receipts", label: "收款概览" },
  ];
  const showStart = isHostInbox && !hasInboxRecords;
  const previewLink = activeIntakeLink && isWorkspaceLoopbackHost();
  const showAssistantInbox = effectivePerspective === "assistants";
  const linkLabel = !activeIntakeLink ? "获取咨询链接" :
    copiedBannerLink ? "已复制" : previewLink ? "复制本机链接" : "复制咨询链接";

  return (
    <main className="bc-stage bc-workspace-stage">
      <header className="bc-stage-header bc-workspace-header">
        <h1 className="bc-sr-only">工作台</h1>
        <div className="bc-workspace-header-actions" role="group" aria-label="工作台视图">
          <button
            type="button"
            className="bc-inbox-view"
            data-testid="tab-screening-center"
            aria-pressed={subTab === "screening"}
            onClick={() => onSelectSubTab?.("screening")}
          >
            <MessageCircle size={17} aria-hidden="true" /> 对接中心
            {subTab !== "screening" && followupCount + assistantPending > 0 ? (
              <span className="bc-inbox-count">{followupCount + assistantPending}</span>
            ) : null}
          </button>
          <button
            type="button"
            className="bc-inbox-view"
            data-testid="tab-dev-workspace"
            aria-pressed={subTab === "dev_tasks"}
            onClick={() => onSelectSubTab?.("dev_tasks")}
          >
            <FileText size={17} aria-hidden="true" /> 任务成果
            {tasks.length > 0 ? <span className="bc-inbox-count">{tasks.length}</span> : null}
          </button>
        </div>
        {onOpenSchedulesManager ? (
          <button
            type="button"
            className="bc-btn"
            data-testid="workspace-schedules-manager-btn"
            onClick={onOpenSchedulesManager}
          >
            <Clock size={15} />
            <span>定时任务</span>
          </button>
        ) : null}
      </header>

      <div className="bc-stage-scroll" key={subTab}>
        <div className={subTab === "screening" ? "bc-inbox" : "bc-feed-container"}>
          {subTab === "screening" ? (
            <>
              <div className="bc-inbox-toolbar">
                <nav className="bc-inbox-pages" aria-label="对接中心">
                  {inboxPages.map(page => (
                    <button
                      key={page.key}
                      type="button"
                      data-testid={`screening-perspective-${page.key}-btn`}
                      aria-pressed={effectivePerspective === page.key}
                      onClick={() => switchInbox(page.key)}
                    >
                      {page.label}
                      {page.count ? (
                        <span className="bc-inbox-count" aria-label={`${page.count} 项待处理`}>{page.count}</span>
                      ) : null}
                    </button>
                  ))}
                </nav>
                {isHostInbox && !showStart && onOpenIntakeModal ? (
                  <div className="bc-inbox-tools">
                    {activeIntakeLink ? (
                      <button
                        type="button"
                        className="bc-btn ghost"
                        data-testid="workspace-config-intake-link-btn"
                        onClick={() => onOpenIntakeModal("link_setup")}
                      >
                        <SlidersHorizontal size={15} /> 链接设置
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid={activeIntakeLink ? "workspace-copy-intake-link-btn" : "workspace-config-intake-link-btn"}
                      onClick={activeIntakeLink ? copyIntakeLink : () => onOpenIntakeModal("link_setup")}
                    >
                      {copiedBannerLink ? <Check size={15} /> : <Link2 size={15} />}
                      {linkLabel}
                    </button>
                    <button
                      type="button"
                      className="bc-btn primary"
                      data-testid="workspace-paste-inquiry-btn"
                      onClick={() => onOpenIntakeModal("paste_triage")}
                    >
                      <ClipboardPaste size={15} /> 粘贴询盘
                    </button>
                  </div>
                ) : null}
              </div>

              {!showAssistantInbox && assistantPending > 0 ? (
                <button
                  type="button"
                  className="bc-inbox-attention"
                  data-testid="inbox-pending-assistants"
                  onClick={() => switchInbox("assistants")}
                >
                  <Clock size={16} />
                  <strong>待你确认</strong>
                  <span>{[
                    pendingNegotiationsCount > 0 ? `${pendingNegotiationsCount} 份洽谈结果` : "",
                    pendingHumanProposalsCount > 0 ? `${pendingHumanProposalsCount} 项协作申请` : "",
                  ].filter(Boolean).join("、")}</span>
                  <ArrowRight size={16} />
                </button>
              ) : null}

              {effectivePerspective === "receipts" ? (
                <WorkspaceReceipts
                  roi={commercialRoi}
                  onOpenTasks={() => onSelectSubTab?.("dev_tasks")}
                  onOpenInbox={() => switchInbox("host")}
                />
              ) : showAssistantInbox ? (
                <>
                  <div className="bc-inbox-tools" role="group" aria-label="协作类型">
                    <button
                      className="bc-inbox-view"
                      type="button"
                      aria-pressed={activeAssistantView === "negotiations"}
                      onClick={() => setAssistantView("negotiations")}
                    >
                      商务洽谈
                      {pendingNegotiationsCount ? <span className="bc-inbox-count">{pendingNegotiationsCount}</span> : null}
                    </button>
                    <button
                      className="bc-inbox-view"
                      type="button"
                      aria-pressed={activeAssistantView === "proposals"}
                      onClick={() => setAssistantView("proposals")}
                    >
                      协作申请
                      {pendingHumanProposalsCount ? <span className="bc-inbox-count">{pendingHumanProposalsCount}</span> : null}
                    </button>
                  </div>
                  {activeAssistantView === "proposals" ? renderReverseMcpProposalsPanel() : (
                    <section
                      className="bc-a2a-panel"
                      data-testid="workspace-a2a-negotiations-panel"
                    >
                      <div className="bc-a2a-panel-head">
                        <div className="bc-a2a-title-row">
                          <Handshake size={16} />
                          <span>商务洽谈</span>
                          {pendingNegotiationsCount > 0 ? (
                            <span className="bc-a2a-badge bc-a2a-badge--human">
                              {pendingNegotiationsCount} 份待确认
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="bc-btn sm ghost"
                          data-testid="refresh-a2a-negotiations-btn"
                          disabled={a2aNegotiationsLoading}
                          onClick={() => reloadA2ANegotiations()}
                        >
                          <RefreshCw size={13} />
                          <span>{a2aNegotiationsLoading ? "同步中…" : "刷新"}</span>
                        </button>
                      </div>

                      {negotiationsUnavailable ? <p role="alert">洽谈结果未能更新，请点击刷新重试。</p> : null}
                      {a2aNegotiations.length === 0 ? (
                        <div className="bc-a2a-empty">
                          {a2aNegotiationsLoading
                            ? "正在读取洽谈记录…"
                            : negotiationsUnavailable ? null : "还没有洽谈记录。你可以在广场的合作帖或个人主页派助手先聊，再来这里确认报价和工期。"}
                        </div>
                      ) : (
                        <div className="bc-a2a-card-list">
                          {[...a2aNegotiations].sort((a, b) =>
                            Number(needsNegotiationDecision(b)) - Number(needsNegotiationDecision(a)),
                          ).map((neg) => {
                            const card = neg.my_conclusion_card;
                            const outcome =
                              card?.terminal_outcome ?? neg.terminal_outcome;
                            const stopReasonZh = formatA2ANegotiationStopReasonZh(
                              neg.stop_reason,
                            );
                            const isDeciding = decidingNegIds.has(neg.session_id);
                            const mySide: "delegate" | "gatekeeper" =
                              card?.side ??
                              (me &&
                              neg.gatekeeper.owner_handle.toLowerCase() ===
                                me.handle.toLowerCase()
                                ? "gatekeeper"
                                : "delegate");
                            const agreedOffer = card?.agreed_offer ?? null;
                            const linkedDealTaskId = card?.linked_deal_task_id ?? null;
                            const cardDecision = card?.decision ?? null;

                            return (
                              <article
                                key={neg.session_id}
                                className={`bc-a2a-card ${
                                  needsNegotiationDecision(neg)
                                    ? "bc-a2a-card--attention"
                                    : ""
                                }`}
                                data-testid={`a2a-negotiation-card-${neg.session_id}`}
                              >
                                <div className="bc-a2a-card-top">
                                  <div>
                                    <div
                                      style={{
                                        fontSize: "14px",
                                        fontWeight: 800,
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {neg.topic_title || "商务洽谈"}
                                    </div>
                                    <div className="bc-a2a-party-strip" style={{ marginTop: 3 }}>
                                      <span>
                                        买方助手：
                                        <strong>{neg.delegate.bot_display_name}</strong>{" "}
                                        (@{neg.delegate.owner_handle})
                                      </span>
                                      <span>↔</span>
                                      <span>
                                        卖方助手：
                                        <strong>{neg.gatekeeper.bot_display_name}</strong>{" "}
                                        (@{neg.gatekeeper.owner_handle})
                                      </span>
                                      <span className="bc-a2a-badge">
                                        {mySide === "gatekeeper"
                                          ? "我是卖方"
                                          : "我是买方"}
                                      </span>
                                    </div>
                                  </div>

                                  <div className="bc-a2a-meta-pills">
                                    {outcome === "matched" ? (
                                      <span className="bc-a2a-badge bc-a2a-badge--matched">
                                        条件匹配
                                      </span>
                                    ) : outcome === "mismatched" ? (
                                      <span className="bc-a2a-badge bc-a2a-badge--mismatched">
                                        条件不符
                                      </span>
                                    ) : outcome === "escalate_to_human" ? (
                                      <span className="bc-a2a-badge bc-a2a-badge--escalate">
                                        {needsNegotiationDecision(neg) ? "需要你确认" : "转人工处理"}
                                      </span>
                                    ) : (
                                      <span className="bc-a2a-badge bc-a2a-badge--protocol">
                                        洽谈中
                                      </span>
                                    )}
                                    <span>{formatShortTime(neg.updated_at)}</span>
                                  </div>
                                </div>

                                {card ? (
                                  <div className="bc-a2a-offer-box">
                                    {agreedOffer ? (
                                      <div
                                        style={{
                                          display: "flex",
                                          gap: 12,
                                          flexWrap: "wrap",
                                        }}
                                      >
                                        {agreedOffer.proposed_price ? (
                                          <span>
                                            <strong>拟定总价：</strong>
                                            {formatWorkspaceMinorMoney(
                                              agreedOffer.proposed_price.amount_minor,
                                              agreedOffer.proposed_price.currency,
                                            )}
                                          </span>
                                        ) : null}
                                        {agreedOffer.delivery_days !== null ? (
                                          <span>
                                            <strong>拟定工期：</strong>
                                            {String(agreedOffer.delivery_days)} 天
                                          </span>
                                        ) : null}
                                        {agreedOffer.scope_items.length > 0 ? (
                                          <span>
                                            <strong>范围要点：</strong>
                                            {agreedOffer.scope_items.join("；")}
                                          </span>
                                        ) : null}
                                      </div>
                                    ) : null}
                                    {card.unresolved_items.length > 0 ? (
                                      <div className="bc-a2a-warning-text">
                                        <strong>待确认：</strong>
                                        {card.unresolved_items.join("；")}
                                      </div>
                                    ) : null}
                                    {neg.peer_decision_status === "accepted"
                                      ? "对方已确认意向"
                                      : neg.peer_decision_status === "rejected"
                                        ? "对方已婉拒"
                                        : neg.state === "closed" ? "洽谈已结束" : "待对方确认"}
                                  </div>
                                ) : null}

                                {card || neg.turns.length > 0 ? (
                                  <details>
                                    <summary>查看洽谈详情（{neg.turns.length} 轮）</summary>
                                    {card ? <p>{card.summary_zh}</p> : null}
                                    <p>
                                      {stopReasonZh ? `${stopReasonZh} · ` : ""}
                                      对话 {neg.turns_used}/{neg.max_turns} 轮 · 用量 {neg.tokens_used}/{neg.token_limit} Token
                                    </p>
                                    {card ? <code>条款 SHA-256 · {card.shared_terms_sha256}</code> : null}
                                    <div className="bc-a2a-turns-box">
                                      {neg.turns.map((turn) => (
                                        <div
                                          key={turn.turn_id}
                                          className={`bc-a2a-turn-item ${
                                            turn.sender_side === "gatekeeper"
                                              ? "bc-a2a-turn-item--gatekeeper"
                                              : ""
                                          }`}
                                          data-testid={`a2a-neg-turn-${String(turn.seq)}`}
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
                                            <span>
                                              <strong>
                                                #{String(turn.seq)} ·{" "}
                                                {turn.sender_bot_display_name}
                                              </strong>{" "}
                                              （
                                              {turn.sender_side === "gatekeeper"
                                                ? "卖方守门"
                                                : "买方代理"}
                                              {" · "}
                                              {formatA2ATurnKindLabelZh(turn.kind)}）
                                            </span>
                                            <span
                                              style={{
                                                fontSize: "11px",
                                                color: "var(--text-muted)",
                                              }}
                                            >
                                              {turn.reserve_firewall_scrubbed
                                                ? "已移除敏感内容 · "
                                                : "已检查敏感内容 · "}
                                              {String(
                                                turn.input_tokens + turn.output_tokens,
                                              )}{" "}
                                              tok
                                            </span>
                                          </div>
                                          <div>{turn.public_message}</div>
                                          {turn.offer.proposed_price ||
                                          turn.offer.delivery_days !== null ||
                                          turn.offer.scope_items.length > 0 ? (
                                            <div
                                              style={{
                                                fontSize: "11.5px",
                                                color: "var(--text-secondary)",
                                              }}
                                            >
                                              报价条件：
                                              {turn.offer.proposed_price
                                                ? ` 报价 ${formatWorkspaceMinorMoney(turn.offer.proposed_price.amount_minor, turn.offer.proposed_price.currency)}`
                                                : ""}
                                              {turn.offer.delivery_days !== null
                                                ? ` · 工期 ${String(turn.offer.delivery_days)} 天`
                                                : ""}
                                              {turn.offer.scope_items.length > 0
                                                ? ` · 范围：${turn.offer.scope_items.join(" / ")}`
                                                : ""}
                                            </div>
                                          ) : null}
                                        </div>
                                      ))}
                                    </div>
                                  </details>
                                ) : null}

                                <div className="bc-a2a-actions-row">
                                  {linkedDealTaskId ? (
                                    <button
                                      type="button"
                                      className="bc-btn sm primary"
                                      data-testid={`a2a-neg-open-deal-btn-${neg.session_id}`}
                                      onClick={() => onInspectTask(linkedDealTaskId)}
                                    >
                                      <FileText size={13} />
                                      <span>查看方案</span>
                                    </button>
                                  ) : null}

                                  {cardDecision === "accepted" ? (
                                    <span className="bc-a2a-badge bc-a2a-badge--matched">
                                      已确认合作意向
                                    </span>
                                  ) : cardDecision === "rejected" ? (
                                    <span className="bc-a2a-badge">
                                      已婉拒归档
                                    </span>
                                  ) : needsNegotiationDecision(neg) ? (
                                    <>
                                      <button
                                        type="button"
                                        className="bc-btn sm ghost"
                                        data-testid={`a2a-neg-reject-btn-${neg.session_id}`}
                                        disabled={isDeciding}
                                        onClick={() =>
                                          handleDecideNegotiationCard(neg, "reject")
                                        }
                                      >
                                        <span>
                                          {isDeciding ? "提交中…" : "婉拒归档"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="bc-btn sm primary"
                                        data-testid={`a2a-neg-accept-btn-${neg.session_id}`}
                                        disabled={isDeciding}
                                        onClick={() =>
                                          handleDecideNegotiationCard(neg, "accept")
                                        }
                                      >
                                        <Check size={13} />
                                        <span>
                                          {isDeciding
                                            ? "提交中…"
                                            : mySide === "gatekeeper" ? "确认并起草方案" : "确认合作意向"}
                                        </span>
                                      </button>
                                    </>
                                  ) : (
                                    <span className="bc-a2a-badge bc-a2a-badge--protocol">
                                      {neg.state === "closed" ? "洽谈已结束" : "洽谈中，等待助手汇总"}
                                    </span>
                                  )}
                                </div>
                                {neg.botrank && (
                                  <div className="br-plaza-note">
                                    <RankFeedbackMenu reference={neg.botrank} circleId={undefined} />
                                  </div>
                                )}
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </section>

                  )}
                </>
              ) : showStart ? (
                <InboxEmpty title={intakeOverview ? "还没有收到询盘" : "开始整理客户询盘"}>
                  <p>{intakeOverview
                    ? "可以导入已有的聊天记录，也可以让客户直接提交需求。"
                    : "尚未获取外部询盘记录。你仍可以打开询盘工具。"}</p>
                  {onOpenIntakeModal ? (
                    <>
                      <div className="bc-inbox-start">
                        <button
                          type="button"
                          data-testid="workspace-paste-inquiry-btn"
                          onClick={() => onOpenIntakeModal("paste_triage")}
                        >
                          <ClipboardPaste size={21} />
                          <span><strong>粘贴询盘</strong><small>从微信或邮件提取预算、工期和待确认的问题</small></span>
                          <ArrowRight size={17} />
                        </button>
                        <button
                          type="button"
                          data-testid={activeIntakeLink ? "workspace-copy-intake-link-btn" : "workspace-config-intake-link-btn"}
                          onClick={activeIntakeLink ? copyIntakeLink : () => onOpenIntakeModal("link_setup")}
                        >
                          {copiedBannerLink ? <Check size={21} /> : <Link2 size={21} />}
                          <span>
                            <strong>{linkLabel}</strong>
                            <small>{previewLink
                              ? "链接仅限本机预览，可在链接设置中复制文字名片"
                              : "把链接分享给客户，对方无需登录就能咨询"}</small>
                          </span>
                          <ArrowRight size={17} />
                        </button>
                      </div>
                      {activeIntakeLink ? (
                        <button
                          type="button"
                          className="bc-btn ghost"
                          data-testid="workspace-config-intake-link-btn"
                          onClick={() => onOpenIntakeModal("link_setup")}
                        >
                          <SlidersHorizontal size={15} /> 链接设置与初筛条件
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </InboxEmpty>
              ) : !hasInboxRecords ? (
                <InboxEmpty title="还没有发起咨询">
                  <p>在广场联系感兴趣的合作方后，可以在这里查看回复进度。</p>
                  <button type="button" className="bc-btn" onClick={() => switchInbox("host")}>
                    查看收到的询盘 <ArrowRight size={15} />
                  </button>
                </InboxEmpty>
              ) : (
                <>
                  <div className="bc-inbox-controls">
                    <div className="bc-inbox-filters" role="group" aria-label="筛选询盘状态">
                      {filterPills.map((pill) => (
                        <button
                          key={pill.key}
                          type="button"
                          className="bc-inbox-view"
                          aria-pressed={!showArchivedIntakeOnly && screeningFilter === pill.key}
                          onClick={() => {
                            setShowArchivedIntakeOnly(false);
                            onSelectScreeningFilter?.(pill.key);
                          }}
                        >
                          {pill.label}
                          {pill.count > 0 ? <span>{pill.count}</span> : null}
                        </button>
                      ))}
                      {isHostInbox ? (
                        <button
                          type="button"
                          className="bc-inbox-view"
                          aria-pressed={showArchivedIntakeOnly}
                          data-testid="screening-filter-archived-btn"
                          onClick={() => setShowArchivedIntakeOnly((prev) => !prev)}
                        >
                          已归档
                          {archivedExternalSessions.length > 0 ? <span>{archivedExternalSessions.length}</span> : null}
                        </button>
                      ) : null}
                    </div>
                    <div className="bc-inbox-tools">
                      <label className="bc-inbox-search">
                        <Search size={15} aria-hidden="true" />
                        <input
                          type="search"
                          value={inboxQuery}
                          aria-label="搜索询盘"
                          placeholder="搜索姓名、需求"
                          onChange={event => setInboxQuery(event.target.value)}
                        />
                      </label>
                      {isHostInbox ? (
                        <select
                          aria-label="询盘排序"
                          data-testid="screening-sort-toggle"
                          value={screeningSort}
                          onChange={event => {
                            const value = event.target.value;
                            if (value === "latest" || value === "score_desc" || value === "priority") {
                              setScreeningSort(value);
                            }
                          }}
                        >
                          <option value="priority">待跟进优先</option>
                          <option value="latest">最新优先</option>
                          <option value="score_desc">高分优先</option>
                        </select>
                      ) : null}
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid="screening-export-csv-btn"
                        disabled={visibleUnifiedLeads.length === 0}
                        title="将当前筛选的访客初筛名单导出为 UTF-8 CSV 表格"
                        onClick={() => {
                          const csvRowsForExport: ScreeningSessionView[] =
                            visibleUnifiedLeads.map((item) => {
                              if (item.kind === "internal") {
                                return effectivePerspective === "host"
                                  ? item.session
                                  : {
                                      ...item.session,
                                      match_score: null,
                                      reason_summary: "",
                                    };
                              }
                              const ext = item.ext;
                              const syntheticApplicant: ActorView = {
                                actor_id: `guest_${ext.intake_session_id}`,
                                handle:
                                  ext.guest_contact_value ||
                                  ext.source_channel,
                                display_name:
                                  ext.guest_display_name || "外部咨询客户",
                                kind: "human",
                                avatar_hue: 160,
                                avatar_emoji: "🌐",
                                bio: "",
                                role_title: ext.guest_org || "",
                                online_state: "online",
                                bot_engine: null,
                                oar_runtime_family: null,
                                connector_id: null,
                                cloud_provider_id: null,
                                cloud_model: null,
                                default_permission_profile: null,
                                slash_commands: [],
                                created_at: ext.created_at,
                              };
                              return {
                                session_id: ext.intake_session_id,
                                source_kind: "profile",
                                source_post_id: null,
                                source_post_title: ext.slug,
                                thread_id: ext.linked_thread_id ?? "",
                                host: me ?? syntheticApplicant,
                                applicant: syntheticApplicant,
                                assistant_bot: syntheticApplicant,
                                title: ext.slug,
                                criteria_summary: "",
                                reject_rules: "",
                                questions_to_ask: "",
                                status: ext.status,
                                status_label_zh: ext.status_label_zh,
                                match_score:
                                  ext.scorecard?.fit_score ?? ext.match_score,
                                applicant_summary: ext.applicant_summary,
                                reason_summary: ext.reason_summary,
                                qa_highlights: ext.qa_highlights,
                                handed_off_at: null,
                                created_at: ext.created_at,
                                updated_at: ext.updated_at,
                              };
                            });
                          const csv = buildScreeningLeadsCsv(csvRowsForExport);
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
                            `📥 已导出 ${String(csvRowsForExport.length)} 条初筛名单 (botcamp-screening-leads.csv)`,
                          );
                        }}
                      >
                        <Download size={14} /> 导出 CSV
                      </button>
                    </div>
                  </div>

                  {visibleUnifiedLeads.length === 0 ? (
                    <InboxEmpty title={query ? "没有符合搜索条件的询盘" : showArchivedIntakeOnly ? "还没有归档记录" : "此状态下暂无记录"}>
                      <button
                        type="button"
                        className="bc-btn"
                        data-testid="reset-screening-filter-btn"
                        onClick={() => {
                          setInboxQuery("");
                          setShowArchivedIntakeOnly(false);
                          onSelectScreeningFilter?.("all");
                        }}
                      >
                        查看全部
                      </button>
                    </InboxEmpty>
                  ) : (
                    visibleUnifiedLeads.map((leadItem) => {
                      if (leadItem.kind === "external") {
                        const ext = leadItem.ext;
                        const cleanApplicantSummary = stripMarkdownToPlainText(
                          ext.applicant_summary,
                        );
                        const cleanReasonSummary = stripMarkdownToPlainText(
                          ext.reason_summary,
                        );
                        const contactLabel = contactKindLabelZh(ext.guest_contact_kind);
                        const isCopiedContact =
                          copiedContactSessionId === ext.intake_session_id;
                        const isDraftingExt = draftingProposalKey === leadItem.key;
                        const canDraftExt =
                          ext.status !== "mismatched" && ext.status !== "declined";

                        return (
                          <details
                            key={leadItem.key}
                            className={`bc-inbox-row status-${ext.status}`}
                            data-testid={`intake-session-card-${ext.intake_session_id}`}
                          >
                            <LeadSummary lead={leadItem} host={isHostInbox} />
                            <div className="bc-screening-card">
                              <div className="bc-screening-card-head">
                                <div style={{ minWidth: 0 }}>
                                  <div>
                                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                      {ext.guest_org ? <strong>{ext.guest_org}</strong> : null}
                                      {ext.intake_track === "vip_fast_track" ? (
                                        <span className="bc-wedge-badge bc-wedge-badge--live">
                                          优先接待
                                        </span>
                                      ) : null}
                                      {(ext.round_count ?? 1) > 1 ? (
                                        <span className="bc-wedge-badge">
                                          已跟进 {String(ext.round_count)} 轮
                                        </span>
                                      ) : null}
                                      {ext.allow_peer_overflow_referral ? (
                                        <span className="bc-wedge-badge">
                                          已授权脱敏转介
                                        </span>
                                      ) : null}
                                      {ext.is_sample ? (
                                        <span className="bc-wedge-badge">
                                          示例，不计入统计
                                        </span>
                                      ) : null}
                                    </div>

                                    <div
                                      style={{
                                        fontSize: "12.5px",
                                        color: "var(--text-secondary)",
                                        marginTop: 3,
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 8,
                                        flexWrap: "wrap",
                                      }}
                                    >
                                      {ext.source_channel === "public_link" ? <span>咨询链接 /{ext.slug}</span> : null}
                                      {ext.guest_contact_value ? (
                                        <span
                                          style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 5,
                                            fontWeight: 700,
                                            color: "var(--text-primary)",
                                          }}
                                        >
                                          <span>
                                            {contactLabel}：{ext.guest_contact_value}
                                          </span>
                                          <button
                                            type="button"
                                            className="bc-btn sm ghost"
                                            data-testid="copy-guest-contact-btn"
                                            style={{ padding: "2px 7px", fontSize: "11.5px" }}
                                            onClick={() => {
                                              const contactValue =
                                                ext.guest_contact_value;
                                              const sessionId = ext.intake_session_id;
                                              const isOwnerCurrent =
                                                makeWorkspaceOwnerInstanceGuard();
                                              const isCopyCurrent =
                                                makeWorkspaceCopyGuard();
                                              void copyTextWithFallback(
                                                contactValue,
                                                isCopyCurrent,
                                              ).then((ok) => {
                                                if (!isCopyCurrent()) return;
                                                if (ok) {
                                                  setCopiedContactSessionId(
                                                    sessionId,
                                                  );
                                                  scheduleScopedCopyTimer(
                                                    isOwnerCurrent,
                                                    () =>
                                                      setCopiedContactSessionId(
                                                        (curr) =>
                                                          curr === sessionId
                                                            ? null
                                                            : curr,
                                                      ),
                                                  );
                                                  onNotifyToast?.(
                                                    `已复制客户${contactLabel}：${contactValue}`,
                                                  );
                                                } else {
                                                  onNotifyToast?.(
                                                    `当前环境限制剪贴板访问，请手动复制${contactLabel}：${contactValue}`,
                                                  );
                                                }
                                              });
                                            }}
                                          >
                                            {isCopiedContact ? (
                                              <Check size={12} />
                                            ) : (
                                              <Copy size={12} />
                                            )}
                                            <span>
                                              {isCopiedContact
                                                ? "已复制"
                                                : `复制${contactLabel}`}
                                            </span>
                                          </button>
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                </div>

                                <span className={`bc-scr-status-pill ${ext.status}`}>{ext.status_label_zh}</span>
                              </div>

                              {!ext.is_sample && ext.botrank && (
                                <div className="br-plaza-note">
                                  <RankFeedbackMenu reference={ext.botrank} circleId={undefined} />
                                </div>
                              )}
                              <div className="bc-screening-card-actions">
                                {ext.linked_proposal_task_id ? (
                                  <button
                                    type="button"
                                    className="bc-btn sm primary"
                                    data-testid="screening-draft-proposal-btn"
                                    onClick={() => {
                                      const taskId = ext.linked_proposal_task_id;
                                      if (taskId) onInspectTask(taskId);
                                    }}
                                  >
                                    <FileText size={14} />
                                    <span>查看报价</span>
                                  </button>
                                ) : canDraftExt && onDraftCommercialProposal ? (
                                  <button
                                    type="button"
                                    className="bc-btn sm primary"
                                    data-testid="screening-draft-proposal-btn"
                                    disabled={draftingProposalKey !== null}
                                    onClick={() => {
                                      if (draftingProposalKey !== null) return;
                                      setDraftingProposalKey(leadItem.key);
                                      void onDraftCommercialProposal({
                                        intake_session_id: ext.intake_session_id,
                                        ...(ext.guest_display_name
                                          ? { client_name: ext.guest_display_name }
                                          : {}),
                                      })
                                        .catch(() => undefined)
                                        .finally(() => setDraftingProposalKey(null));
                                    }}
                                  >
                                    <Zap size={14} />
                                    <span>
                                      {isDraftingExt
                                        ? "起草中…"
                                        : "起草报价"}
                                    </span>
                                  </button>
                                ) : null}

                                {(ext.status === "collecting" ||
                                  ext.status === "borderline" ||
                                  (ext.scorecard?.missing_questions.length ?? 0) >
                                    0) &&
                                canDraftExt ? (
                                  <button
                                    type="button"
                                    className="bc-btn sm"
                                    data-testid="lead-copy-followup-btn"
                                    onClick={() => {
                                      const reply = buildWorkspaceFollowupReply({
                                        rawGuestName: ext.guest_display_name,
                                        missingQuestions:
                                          ext.scorecard?.missing_questions ?? [],
                                        continuationPath:
                                          ext.continuation_path ?? null,
                                        activeLink: activeIntakeLink,
                                      });
                                      const targetLeadKey = leadItem.key;
                                      const isOwnerCurrent =
                                        makeWorkspaceOwnerInstanceGuard();
                                      const isCopyCurrent = makeWorkspaceCopyGuard();
                                      void copyTextWithFallback(
                                        reply,
                                        isCopyCurrent,
                                      ).then((ok) => {
                                        if (!isCopyCurrent()) return;
                                        if (ok) {
                                          setCopiedFollowupLeadKey(targetLeadKey);
                                          scheduleScopedCopyTimer(
                                            isOwnerCurrent,
                                            () =>
                                              setCopiedFollowupLeadKey((curr) =>
                                                curr === targetLeadKey ? null : curr,
                                              ),
                                          );
                                          onNotifyToast?.(
                                            "已复制追问，可粘贴给客户",
                                          );
                                        } else {
                                          onNotifyToast?.(
                                            "当前环境限制剪贴板访问，请点「补充客户回复」在弹窗中复制",
                                          );
                                        }
                                      });
                                    }}
                                  >
                                    {copiedFollowupLeadKey === leadItem.key ? (
                                      <Check size={13} />
                                    ) : (
                                      <Copy size={13} />
                                    )}
                                    <span>
                                      {copiedFollowupLeadKey === leadItem.key
                                        ? "已复制追问话术"
                                        : "复制追问"}
                                    </span>
                                  </button>
                                ) : null}

                                <button
                                  type="button"
                                  className="bc-btn sm"
                                  data-testid="lead-append-reply-btn"
                                  onClick={() =>
                                    handleOpenAppendReplySession(
                                      ext.intake_session_id,
                                    )
                                  }
                                >
                                  <MessageSquarePlus size={13} />
                                  <span>补充客户回复</span>
                                </button>

                                {!ext.is_sample &&
                                (ext.status === "mismatched" ||
                                  ext.status === "declined" ||
                                  ext.status === "borderline" ||
                                  Boolean(ext.allow_peer_overflow_referral)) ? (
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    data-testid="lead-overflow-plaza-btn"
                                    onClick={() =>
                                      toggleOverflowForm({
                                        leadKey: leadItem.key,
                                        intakeSessionId: ext.intake_session_id,
                                        summary:
                                          cleanApplicantSummary ||
                                          ext.qa_highlights.join("；") ||
                                          cleanReasonSummary,
                                        defaultBudgetBand:
                                          ext.scorecard?.original_budget_text ?? null,
                                        precheckedConsent: Boolean(
                                          ext.allow_peer_overflow_referral,
                                        ),
                                      })
                                    }
                                  >
                                    <Share2 size={13} />
                                    <span>脱敏转介</span>
                                  </button>
                                ) : null}

                                {ext.linked_thread_id ? (
                                  <button
                                    type="button"
                                    className="bc-btn sm"
                                    onClick={() => {
                                      const tid = ext.linked_thread_id;
                                      if (tid) onJumpToThread(tid);
                                    }}
                                  >
                                    <MessageCircle size={14} />
                                    <span>查看关联方案会话</span>
                                  </button>
                                ) : null}

                                {onUpdateIntakeSessionStatus ? (
                                  ext.host_action_status === "archived" ? (
                                    <button
                                      type="button"
                                      className="bc-btn sm"
                                      data-testid="restore-intake-session-btn"
                                      disabled={archivingIntakeId === ext.intake_session_id}
                                      onClick={() => {
                                        if (archivingIntakeId) return;
                                        setArchivingIntakeId(ext.intake_session_id);
                                        void onUpdateIntakeSessionStatus(
                                          ext.intake_session_id,
                                          "shortlisted",
                                        )
                                          .then(() => {
                                            onNotifyToast?.("已恢复该外部线索至待跟进列表");
                                          })
                                          .catch(() => undefined)
                                          .finally(() => setArchivingIntakeId(null));
                                      }}
                                    >
                                      <RotateCcw size={13} />
                                      <span>恢复跟进</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="bc-btn sm ghost"
                                      disabled={archivingIntakeId === ext.intake_session_id}
                                      onClick={() => {
                                        if (archivingIntakeId) return;
                                        setArchivingIntakeId(ext.intake_session_id);
                                        void onUpdateIntakeSessionStatus(
                                          ext.intake_session_id,
                                          "archived",
                                        )
                                          .then(() => {
                                            onNotifyToast?.("已将该外部线索归档");
                                          })
                                          .catch(() => undefined)
                                          .finally(() => setArchivingIntakeId(null));
                                      }}
                                    >
                                      <Archive size={13} />
                                      <span>归档</span>
                                    </button>
                                  )
                                ) : null}
                              </div>

                              <ScorecardStrip
                                scorecard={ext.scorecard}
                                fallbackScore={ext.match_score}
                                fallbackStatus={ext.status}
                                qaHighlights={ext.qa_highlights}
                              />

                              {ext.qa_highlights.length > 0 ? (
                                <div className="bc-qa-highlights-row">
                                  {ext.qa_highlights.map((hl, idx) => (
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
                                        客户需求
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
                                        初筛结果
                                      </div>
                                      <div className="bc-screening-reason-text">
                                        {cleanReasonSummary}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}

                              {ext.messages.length > 0 ? (
                                <details style={{ marginTop: 8 }}>
                                  <summary
                                    style={{
                                      cursor: "pointer",
                                      fontSize: "12px",
                                      color: "var(--text-muted)",
                                      fontWeight: 600,
                                    }}
                                  >
                                    查看咨询原文（{String(ext.messages.length)} 条）
                                  </summary>
                                  <div
                                    style={{
                                      marginTop: 6,
                                      padding: "8px 10px",
                                      borderRadius: 10,
                                      background: "var(--bg-elevated)",
                                      border: "1px solid var(--border-subtle)",
                                      display: "flex",
                                      flexDirection: "column",
                                      gap: 6,
                                      fontSize: "12.5px",
                                    }}
                                  >
                                    {ext.messages.map((m) => (
                                      <div key={m.message_id}>
                                        <strong style={{ color: "var(--text-primary)" }}>
                                          {m.sender_name}：
                                        </strong>
                                        <span style={{ color: "var(--text-secondary)" }}>
                                          {m.body}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </details>
                              ) : null}

                              {overflowFormTarget?.leadKey === leadItem.key ? (
                                <div
                                  data-testid="inline-overflow-plaza-form"
                                  style={{
                                    marginTop: 10,
                                    padding: "10px 12px",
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
                                    <strong style={{ fontSize: "12.5px" }}>
                                      脱敏转介同行（系统自动剥离微信号 / 手机号 / 邮箱 / 客户姓名与公司名）
                                    </strong>
                                    <button
                                      type="button"
                                      className="bc-btn sm ghost"
                                      style={{ fontSize: "11.5px" }}
                                      onClick={() => {
                                        const consentAsk =
                                          "您好！目前我这边档期或服务预算区间暂不完全匹配，为不耽误您的项目进度，若您同意，我可将您的需求脱敏（隐去您的姓名、公司与联系方式）转荐给平台认证同行对接，请问是否方便？";
                                        const isCopyCurrent =
                                          makeWorkspaceCopyGuard();
                                        void copyTextWithFallback(
                                          consentAsk,
                                          isCopyCurrent,
                                        ).then((ok) => {
                                          if (!isCopyCurrent()) return;
                                          onNotifyToast?.(
                                            ok
                                              ? "📋 已复制征询客户同意转介绍的微信话术"
                                              : "复制受限，请手动征询客户同意后再勾选转包",
                                          );
                                        });
                                      }}
                                    >
                                      <Copy size={14} aria-hidden="true" /> 复制微信征询同意话术
                                    </button>
                                  </div>
                                  <div
                                    style={{
                                      display: "grid",
                                      gridTemplateColumns:
                                        "repeat(auto-fit, minmax(150px, 1fr))",
                                      gap: 8,
                                    }}
                                  >
                                    <input
                                      type="text"
                                      className="bc-field-input"
                                      placeholder="预算档位（如 2万–5万）"
                                      value={overflowBudgetBand}
                                      onChange={(e) =>
                                        setOverflowBudgetBand(e.target.value)
                                      }
                                    />
                                    <input
                                      type="text"
                                      className="bc-field-input"
                                      placeholder="期望周期（如 4–6 周）"
                                      value={overflowTimeline}
                                      onChange={(e) =>
                                        setOverflowTimeline(e.target.value)
                                      }
                                    />
                                    <input
                                      type="text"
                                      className="bc-field-input"
                                      placeholder="技术/服务标签（逗号分隔）"
                                      value={overflowTagsText}
                                      onChange={(e) =>
                                        setOverflowTagsText(e.target.value)
                                      }
                                    />
                                    <input
                                      type="text"
                                      className="bc-field-input"
                                      placeholder="转介绍分润约定备忘（如 5%–10%，选填）"
                                      value={overflowFeeNote}
                                      onChange={(e) =>
                                        setOverflowFeeNote(e.target.value)
                                      }
                                    />
                                  </div>
                                  <label
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      fontSize: "12px",
                                      color: "var(--text-secondary)",
                                      cursor: "pointer",
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      data-testid="overflow-consent-checkbox"
                                      checked={overflowConsent}
                                      onChange={(e) =>
                                        setOverflowConsent(e.target.checked)
                                      }
                                    />
                                    <span>
                                      已获客户同意脱敏转介绍（必选，未经客户同意严禁外发需求）
                                    </span>
                                  </label>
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
                                      onClick={() => setOverflowFormTarget(null)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      type="button"
                                      className="bc-btn sm primary"
                                      data-testid="confirm-publish-overflow-btn"
                                      disabled={!overflowConsent || publishingOverflow}
                                      onClick={() =>
                                        void submitWorkspaceOverflowLead()
                                      }
                                    >
                                      {publishingOverflow
                                        ? "脱敏发布中…"
                                        : "确认脱敏转包至广场"}
                                    </button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          </details>
                        );
                      }

                      const session = leadItem.session;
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
                        <details
                          key={session.session_id}
                          className={`bc-inbox-row status-${session.status}`}
                          data-testid={`screening-card-${session.session_id}`}
                        >
                          <LeadSummary lead={leadItem} host={isHostInbox} />
                          <div className="bc-screening-card">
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
                                {isHost && session.match_score !== null && !session.scorecard ? (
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

                            {isHost && session.botrank && (
                              <div className="br-plaza-note">
                                <RankFeedbackMenu reference={session.botrank} circleId={undefined} />
                              </div>
                            )}
                            <div className="bc-screening-card-actions">
                              {isHost && session.linked_proposal_task_id ? (
                                <button
                                  type="button"
                                  className="bc-btn sm primary"
                                  data-testid="screening-draft-proposal-btn"
                                  onClick={() =>
                                    onInspectTask(
                                      session.linked_proposal_task_id as string,
                                    )
                                  }
                                >
                                  <FileText size={14} />
                                  <span>查看报价</span>
                                </button>
                              ) : isHost &&
                                session.status !== "mismatched" &&
                                session.status !== "declined" &&
                                onDraftCommercialProposal ? (
                                <button
                                  type="button"
                                  className="bc-btn sm primary"
                                  data-testid="screening-draft-proposal-btn"
                                  disabled={draftingProposalKey !== null}
                                  onClick={() => {
                                    if (draftingProposalKey !== null) return;
                                    setDraftingProposalKey(leadItem.key);
                                    void onDraftCommercialProposal({
                                      screening_session_id: session.session_id,
                                      client_name: session.applicant.display_name,
                                    })
                                      .catch(() => undefined)
                                      .finally(() => setDraftingProposalKey(null));
                                  }}
                                >
                                  <Zap size={14} />
                                  <span>
                                    {draftingProposalKey === leadItem.key
                                      ? "起草中…"
                                      : "起草报价"}
                                  </span>
                                </button>
                              ) : null}

                              {canTakeover ? (
                                <button
                                  type="button"
                                  className="bc-btn sm success"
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
                                      : "接手直聊"}
                                  </span>
                                </button>
                              ) : null}

                              <button
                                type="button"
                                className="bc-btn sm"
                                onClick={() => onJumpToThread(session.thread_id)}
                              >
                                <MessageCircle size={14} />
                                <span>查看对话记录</span>
                              </button>

                              {canTakeover ? (
                                <button
                                  type="button"
                                  className={`bc-btn sm ${isDeclineConfirmOpen ? "active" : ""}`}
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
                                  婉拒并归档
                                </button>
                              ) : null}

                              {isHost &&
                              (session.status === "mismatched" ||
                                session.status === "declined" ||
                                session.status === "borderline") ? (
                                <button
                                  type="button"
                                  className="bc-btn sm ghost"
                                  data-testid="lead-overflow-plaza-btn"
                                  onClick={() =>
                                    toggleOverflowForm({
                                      leadKey: leadItem.key,
                                      screeningSessionId: session.session_id,
                                      summary:
                                        cleanApplicantSummary ||
                                        session.qa_highlights.join("；") ||
                                        cleanReasonSummary,
                                      defaultBudgetBand:
                                        session.scorecard?.original_budget_text ??
                                        null,
                                      precheckedConsent: false,
                                    })
                                  }
                                >
                                  <Share2 size={13} />
                                  <span>脱敏转介</span>
                                </button>
                              ) : null}
                            </div>

                            {isHost ? (
                              <ScorecardStrip
                                scorecard={session.scorecard}
                                fallbackScore={session.match_score}
                                fallbackStatus={session.status}
                                qaHighlights={session.qa_highlights}
                              />
                            ) : null}

                            {session.qa_highlights.length > 0 ? (
                              <div className="bc-qa-highlights-row">
                                {session.qa_highlights.map((hl, idx) => (
                                  <span key={idx} className="bc-qa-highlight-pill">
                                    • {hl}
                                  </span>
                                ))}
                              </div>
                            ) : null}

                            {cleanApplicantSummary || (isHost && cleanReasonSummary) ? (
                              <div className="bc-screening-reason-box">
                                {cleanApplicantSummary ? (
                                  <>
                                    <div className="bc-screening-reason-label">
                                      {isHost
                                        ? "对方需求"
                                        : "我的需求"}
                                    </div>
                                    <div className="bc-screening-reason-text">
                                      {cleanApplicantSummary}
                                    </div>
                                  </>
                                ) : null}
                                {isHost &&
                                cleanReasonSummary &&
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
                                      初筛结果
                                    </div>
                                    <div className="bc-screening-reason-text">
                                      {cleanReasonSummary}
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}

                            {overflowFormTarget?.leadKey === leadItem.key ? (
                              <div
                                data-testid="inline-overflow-plaza-form"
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
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 8,
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <strong style={{ fontSize: "12.5px" }}>
                                    脱敏转介同行（自动剥离账号与联系方式 PII）
                                  </strong>
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    style={{ fontSize: "11.5px" }}
                                    onClick={() => {
                                      const consentAsk =
                                        "您好！目前我这边档期或预算区间暂不完全匹配，若您同意，我可将您的需求脱敏（隐去账号与联系方式）转荐给平台认证同行对接，请问是否方便？";
                                      const isCopyCurrent = makeWorkspaceCopyGuard();
                                      void copyTextWithFallback(
                                        consentAsk,
                                        isCopyCurrent,
                                      ).then((ok) => {
                                        if (!isCopyCurrent()) return;
                                        onNotifyToast?.(
                                          ok
                                            ? "📋 已复制征询同意转介绍话术"
                                            : "复制受限，请先征询对方同意后再勾选转包",
                                        );
                                      });
                                    }}
                                  >
                                    <Copy size={14} aria-hidden="true" /> 复制征询同意话术
                                  </button>
                                </div>
                                <div
                                  style={{
                                    display: "grid",
                                    gridTemplateColumns:
                                      "repeat(auto-fit, minmax(150px, 1fr))",
                                    gap: 8,
                                  }}
                                >
                                  <input
                                    type="text"
                                    className="bc-field-input"
                                    placeholder="预算档位（如 2万–5万）"
                                    value={overflowBudgetBand}
                                    onChange={(e) =>
                                      setOverflowBudgetBand(e.target.value)
                                    }
                                  />
                                  <input
                                    type="text"
                                    className="bc-field-input"
                                    placeholder="期望周期（如 4–6 周）"
                                    value={overflowTimeline}
                                    onChange={(e) =>
                                      setOverflowTimeline(e.target.value)
                                    }
                                  />
                                  <input
                                    type="text"
                                    className="bc-field-input"
                                    placeholder="技术/服务标签（逗号分隔）"
                                    value={overflowTagsText}
                                    onChange={(e) =>
                                      setOverflowTagsText(e.target.value)
                                    }
                                  />
                                  <input
                                    type="text"
                                    className="bc-field-input"
                                    placeholder="转介绍分润约定备忘（选填）"
                                    value={overflowFeeNote}
                                    onChange={(e) =>
                                      setOverflowFeeNote(e.target.value)
                                    }
                                  />
                                </div>
                                <label
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                    fontSize: "12px",
                                    color: "var(--text-secondary)",
                                    cursor: "pointer",
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    data-testid="overflow-consent-checkbox"
                                    checked={overflowConsent}
                                    onChange={(e) =>
                                      setOverflowConsent(e.target.checked)
                                    }
                                  />
                                  <span>
                                    已获客户同意脱敏转介绍（必选）
                                  </span>
                                </label>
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
                                    onClick={() => setOverflowFormTarget(null)}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="bc-btn sm primary"
                                    data-testid="confirm-publish-overflow-btn"
                                    disabled={!overflowConsent || publishingOverflow}
                                    onClick={() => void submitWorkspaceOverflowLead()}
                                  >
                                    {publishingOverflow
                                      ? "脱敏发布中…"
                                      : "确认脱敏转包至广场"}
                                  </button>
                                </div>
                              </div>
                            ) : null}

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
                                      改进初筛规则 · {session.assistant_bot.display_name}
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
                          </div>
                        </details>
                      );
                    })
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="bc-inbox-attention"
                data-pending={pendingHumanProposalsCount > 0}
                onClick={() => {
                  switchInbox("assistants");
                  setAssistantView("proposals");
                  onSelectSubTab?.("screening");
                }}
              >
                <Plug size={16} />
                <strong>协作申请</strong>
                <span>{pendingHumanProposalsCount > 0
                  ? `${pendingHumanProposalsCount} 项待审批` : "查看记录与只读授权"}</span>
                <ArrowRight size={16} />
              </button>
              {onOpenCollaboration && <CollaborationLinks key={me?.actor_id} onOpen={onOpenCollaboration} results />}
              {tasks.length === 0 ? (
                <InboxEmpty title="还没有个人任务成果" icon={FileText}>
                  <p>可以在消息里给助手分配任务。</p>
                </InboxEmpty>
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
                  className="bc-card bc-result-card"
                  data-selected={isSelected}
                >
                  <div className="bc-result-header">
                    <div className="bc-result-title">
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
                          <h2>{task.title}</h2>
                          <span className="bc-version-pill">v{String(task.revision)}</span>
                        </div>
                        <div className="bc-result-meta">
                          由 {task.requested_by.display_name} 委派给 @{task.assigned_bot.handle}
                          {task.permission_profile === "managed_workspace"
                            ? " · 受控隔离副本"
                            : ""}{" "}
                          · {humanizeTaskStatusLabel(task.status, task.status_label_zh)} ·{" "}
                          {formatShortTime(task.updated_at)}
                        </div>
                      </div>
                    </div>

                    <div className="bc-result-badges">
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

                  <p>{stripMarkdownPreview(task.summary || task.goal)}</p>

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
                      <Folder size={14} aria-hidden="true" /> 绑定目录：{task.source_project_dir}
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
                            <Code2 size={15} />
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
                            workspaceReviseOpSeqRef.current += 1;
                            setSubmittingRevise(false);
                            if (isReviseOpen) {
                              reviseTaskIdRef.current = null;
                              setReviseTaskId(null);
                              setReviseFeedback("");
                            } else {
                              reviseTaskIdRef.current = task.task_id;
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
                        <BookmarkPlus size={15} />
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
                        <Clock size={15} />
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
                        <CheckCircle2 size={14} aria-hidden="true" /> 已发布到动态广场
                      </span>
                    ) : null}
                  </div>

                  {isReviseOpen ? (
                    <div className="bc-revise-box">
                      <textarea
                        className="bc-field-textarea"
                        data-testid="revise-feedback-input"
                        rows={2}
                        readOnly={submittingRevise}
                        placeholder={`输入针对 v${String(task.revision)} 的修改意见，提交后将生成 v${String(task.revision + 1)}...`}
                        value={reviseFeedback}
                        onChange={(e) => setReviseFeedback(e.target.value)}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <button
                          type="button"
                          className="bc-btn sm"
                          onClick={() => {
                            workspaceReviseOpSeqRef.current += 1;
                            reviseTaskIdRef.current = null;
                            setSubmittingRevise(false);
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
                            const isOwnerCurrent =
                              makeWorkspaceOwnerInstanceGuard();
                            const targetTaskId = task.task_id;
                            const opSeq = ++workspaceReviseOpSeqRef.current;
                            const isReviseOpCurrent = (): boolean =>
                              isOwnerCurrent() &&
                              workspaceReviseOpSeqRef.current === opSeq &&
                              reviseTaskIdRef.current === targetTaskId;
                            setSubmittingRevise(true);
                            void Promise.resolve(
                              onReviseTask(targetTaskId, trimmed),
                            )
                              .then(() => {
                                if (isReviseOpCurrent()) {
                                  reviseTaskIdRef.current = null;
                                  setReviseTaskId(null);
                                  setReviseFeedback("");
                                }
                              })
                              .catch(() => undefined)
                              .finally(() => {
                                if (
                                  isOwnerCurrent() &&
                                  workspaceReviseOpSeqRef.current === opSeq
                                ) {
                                  setSubmittingRevise(false);
                                }
                              });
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
            </>
          )}
        </div>
      </div>
    </main>
  );
}
