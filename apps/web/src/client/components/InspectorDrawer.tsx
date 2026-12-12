import {
  BookmarkPlus,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Cpu,
  Download,
  FileText,
  FolderGit2,
  GitFork,
  KeyRound,
  Lock,
  Megaphone,
  MessageCircle,
  OctagonX,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  ShieldCheck,
  Square,
  Stethoscope,
  Trash2,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type {
  A2AAgentCard,
  A2ADagNodeState,
  A2ADagRunView,
  A2ANegotiationSessionView,
  A2ATraceSpanView,
  ActorGatekeeperPatchInput,
  ActorView,
  BotSelfTestResult,
  CommercialChangeOrderReasonKind,
  CommercialChangeOrderSettlementPolicy,
  CommercialPricingMode,
  CommercialProposalAddonOption,
  CommercialProposalTierOption,
  CommercialRuleCategory,
  CommercialRuleVisibility,
  CreateA2ADagRunInput,
  DrawerState,
  EscrowUnlockPolicy,
  IndustryTemplateKind,
  IssueA2APassportResponse,
  OwnerTaskClientAcceptanceView,
  ReviseTaskInput,
  SocialProfileDetail,
  TaskCommercialCompilationView,
  ThreadSummary,
  WbsProbeStatus,
  WorkspaceTask,
  WorkspaceTaskRevisionSnapshot,
} from "../types.js";
import {
  applyStatusMeta,
  changeKindSymbol,
  engineLabelForBot,
  formatShortTime,
  humanizeTaskStatusLabel,
  stripMarkdownToPlainText,
} from "../utils.js";
import { ArtifactAnnotatableViewer } from "./ArtifactAnnotatableViewer.js";
import { Avatar } from "./Avatar.js";
import { TaskReviewsPanel } from "./TaskReviewsPanel.js";
import {
  VillagerSprite,
  formatSpecialistArchetypeLabel,
} from "./VillagerSprite.js";

export interface InspectorDrawerProps {
  readonly state: DrawerState;
  readonly me: ActorView | null;
  readonly profileDetail: SocialProfileDetail | null;
  readonly profileLoading: boolean;
  readonly groupThread: ThreadSummary | null;
  readonly task: WorkspaceTask | null;
  readonly onClose: () => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly onStartDirectChat: (handle: string) => void;
  readonly onToggleFollow: (handle: string, isFollowing: boolean) => void;
  readonly onOpenInviteModal: (threadId: string) => void;
  readonly onOpenBindProjectDirModal: (thread: ThreadSummary) => void;
  readonly onInsertBotCommand: (botHandle: string, cmd: string) => void;
  readonly onApproveTask: (taskId: string) => void;
  readonly onAcceptTask: (taskId: string) => void;
  readonly onSelectTaskVariant?: (
    taskId: string,
    variantId: string,
  ) => Promise<void> | void;
  readonly onReviseTask: (
    taskId: string,
    feedbackOrPayload: ReviseTaskInput,
  ) => Promise<void>;
  readonly onRollbackTask: (
    taskId: string,
    targetRevision?: number,
  ) => Promise<void> | void;
  readonly onReopenTask?: (taskId: string) => Promise<void> | void;
  readonly onStopTask: (taskId: string) => void;
  readonly onHandoffTask: (
    taskId: string,
    reviewerBotHandle?: string,
  ) => Promise<void> | void;
  readonly onPublishTaskToFeed: (taskId: string) => void;
  readonly onOpenPromoteTaskModal?: (task: WorkspaceTask) => void;
  readonly onOpenScheduleFromTaskModal?: (task: WorkspaceTask) => void;
  readonly onTestBot: (handle: string) => Promise<BotSelfTestResult>;
  readonly availableBots?: readonly ActorView[];
  readonly onUpdateMyGatekeeper?: (
    patch: ActorGatekeeperPatchInput,
  ) => Promise<void>;
  readonly onInquireProfile?: (handle: string) => Promise<void>;
  readonly onVisitHostCamp?: (hostHandle: string) => void;
  readonly onOpenStudioSharePoster?: (() => void) | undefined;
  readonly isBlockedByMe?: boolean | undefined;
  readonly onToggleBlock?:
    | ((handle: string, currentlyBlocked: boolean) => Promise<void> | void)
    | undefined;
  readonly onDeleteBot?: ((handle: string) => Promise<void> | void) | undefined;
  readonly minimalistMode?: boolean;
  readonly previewVariantId?: string | null | undefined;
  readonly onPreviewTaskVariant?: ((taskId: string, variantId: string) => void) | undefined;
  readonly onRequestTaskRevision?:
    | ((taskId: string, feedbackOrPayload: ReviseTaskInput) => Promise<void>)
    | undefined;
  readonly clientAcceptanceRefreshNonce?: number | undefined;
  readonly onTaskRecompiled?:
    | ((
        updatedTask: WorkspaceTask,
        originOwnerHandle?: string | null,
      ) => void)
    | undefined;
  readonly onCommercialRulesChanged?: (() => void) | undefined;
  readonly a2aRefreshNonce?: number | undefined;
  readonly onA2AChanged?: (() => void) | undefined;
  readonly onNotifyToast?: ((msg: string) => void) | undefined;
}

function formatMinorToMajorInput(minor: number): string {
  return minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2);
}

function formatDrawerMoneyMinor(minor: number, currency: string): string {
  const upper = currency.trim().toUpperCase();
  const sym =
    upper === "USD"
      ? "$"
      : upper === "EUR"
        ? "€"
        : upper === "GBP"
          ? "£"
          : upper === "HKD"
            ? "HK$"
            : "¥";
  const major = minor / 100;
  const formatted = Number.isInteger(major)
    ? major.toLocaleString("zh-CN")
    : major.toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return `${sym}${formatted}`;
}

function isDrawerLoopbackHost(): boolean {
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

function normalizeWbsProbeStatus(raw: string): WbsProbeStatus {
  if (
    raw === "probing" ||
    raw === "enriched" ||
    raw === "fallback_baseline"
  ) {
    return raw;
  }
  return "none";
}

type DagPresetTemplateId = "impl_sec_fanout" | "dual_dd_quorum";

function formatDagNodeStateLabelZh(state: A2ADagNodeState): string {
  if (state === "succeeded") return "✅ 已完成 (succeeded)";
  if (state === "running") return "⚡ 执行中 (running)";
  if (state === "waiting_runner") return "⏸️ 待本机唤醒 (waiting_runner)";
  if (state === "ready") return "🟢 就绪待派 (ready)";
  if (state === "input_required") return "💬 待补输入 (input_required)";
  if (state === "failed") return "❌ 失败 (failed)";
  if (state === "canceled") return "🛑 已取消 (canceled)";
  return "⏳ 等待前驱 (blocked)";
}

const PLATFORM_BUILTIN_DAG_BOTS = [
  "doc_helper",
  "data_helper",
  "code_reviewer",
] as const;

function sameHandleCI(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

function isBotUsableByOwner(
  bot: ActorView,
  ownerHandle: string | null | undefined,
): boolean {
  if (bot.kind !== "bot" || sameHandleCI(bot.handle, "guide")) return false;
  if (typeof bot.owner_handle === "string" && bot.owner_handle.length > 0) {
    return Boolean(ownerHandle && sameHandleCI(bot.owner_handle, ownerHandle));
  }
  if (bot.bot_engine === "builtin") {
    return true;
  }
  if (
    bot.owner_handle === null &&
    bot.bot_engine == null &&
    PLATFORM_BUILTIN_DAG_BOTS.some((builtin) =>
      sameHandleCI(bot.handle, builtin),
    )
  ) {
    return true;
  }
  return false;
}

function buildPresetA2ADagInput(params: {
  readonly templateId: DagPresetTemplateId;
  readonly task: WorkspaceTask;
  readonly availableBots: readonly ActorView[];
  readonly ownerHandle?: string | null;
  readonly excludedBotHandles?: readonly (string | null | undefined)[];
}): CreateA2ADagRunInput | null {
  const assignedHandle = params.task.assigned_bot.handle;
  const assignedKnownRecord = params.availableBots.find((b) =>
    sameHandleCI(b.handle, assignedHandle),
  );
  const assignedIsEligible =
    Boolean(assignedHandle) &&
    isBotUsableByOwner(params.task.assigned_bot, params.ownerHandle) &&
    (!assignedKnownRecord ||
      isBotUsableByOwner(assignedKnownRecord, params.ownerHandle));
  const isExcluded = (handle: string): boolean =>
    sameHandleCI(handle, "guide") ||
    (!assignedIsEligible &&
      Boolean(assignedHandle) &&
      sameHandleCI(handle, assignedHandle)) ||
    Boolean(
      params.excludedBotHandles?.some((ex) => sameHandleCI(handle, ex)),
    );
  const botHandles = params.availableBots
    .filter(
      (b) => isBotUsableByOwner(b, params.ownerHandle) && !isExcluded(b.handle),
    )
    .map((b) => b.handle);
  const canUseAssignedFallback =
    assignedIsEligible && !isExcluded(assignedHandle);
  const builtinFallbacks = PLATFORM_BUILTIN_DAG_BOTS.filter(
    (h) => !isExcluded(h),
  );
  const candidatePool = [
    ...botHandles,
    ...(canUseAssignedFallback ? [assignedHandle] : []),
    ...builtinFallbacks,
  ].filter(
    (h, idx, arr) =>
      Boolean(h) &&
      !isExcluded(h) &&
      arr.findIndex((x) => sameHandleCI(x, h)) === idx,
  );
  const firstCandidate = candidatePool[0];
  if (!firstCandidate) {
    return null;
  }
  const botA = candidatePool[0] ?? firstCandidate;
  const botB = candidatePool[1] ?? firstCandidate;
  const botC = candidatePool[2] ?? candidatePool[1] ?? firstCandidate;
  const fallbackFor = (primary: string): readonly string[] =>
    candidatePool
      .filter((h) => !sameHandleCI(h, primary) && !isExcluded(h))
      .slice(0, 2);

  const taskContextTitle = params.task.title || "当前任务";
  if (params.templateId === "dual_dd_quorum") {
    return {
      root_task_id: params.task.task_id,
      title: `双路独立尽调核验 → 交叉汇总（${taskContextTitle}）`,
      max_depth: 2,
      max_parallel: 2,
      total_budget_tokens: 18_000,
      nodes: [
        {
          node_key: "dd_track_a",
          label: "分支 A · 商业条款与范围核查",
          role_tag: "commercial_audit",
          primary_bot_handle: botA,
          fallback_bot_handles: fallbackFor(botA),
          permission_profile: "read_only_probe",
          allocated_tokens: 6_000,
          prompt: `围绕任务「${taskContextTitle}」独立核查商业范围、里程碑与潜在交付风险。`,
        },
        {
          node_key: "dd_track_b",
          label: "分支 B · 技术可行性与安全边界",
          role_tag: "security_review",
          primary_bot_handle: botB,
          fallback_bot_handles: fallbackFor(botB),
          permission_profile: "review_comment_only",
          allocated_tokens: 6_000,
          prompt: `围绕任务「${taskContextTitle}」独立核查技术依赖、数据合规与安全边界。`,
        },
        {
          node_key: "dd_fanin",
          label: "汇聚节点 · 双路交叉结论合成",
          role_tag: "aggregator",
          primary_bot_handle: botC,
          fallback_bot_handles: fallbackFor(botC),
          dependency_keys: ["dd_track_a", "dd_track_b"],
          permission_profile: "read_only_probe",
          allocated_tokens: 6_000,
          join_mode: "best_effort",
          min_success: 1,
          prompt: `汇总前序双路核验结论并披露任何未完成分支，输出可执行修订建议清单。`,
        },
      ],
    };
  }

  return {
    root_task_id: params.task.task_id,
    title: `并行拆解：实现 + 安全审计 → 汇总（${taskContextTitle}）`,
    max_depth: 3,
    max_parallel: 2,
    total_budget_tokens: 24_000,
    nodes: [
      {
        node_key: "plan_root",
        label: "Hop 0 · 任务契约与接口拆解",
        role_tag: "planner",
        primary_bot_handle: botA,
        fallback_bot_handles: fallbackFor(botA),
        permission_profile: "read_only_probe",
        allocated_tokens: 4_000,
        prompt: `梳理任务「${taskContextTitle}」的核心交付物结构与验收检查点。`,
      },
      {
        node_key: "impl_branch",
        label: "Hop 1A · 主方案与实施细节深化",
        role_tag: "implementer",
        primary_bot_handle: botB,
        fallback_bot_handles: fallbackFor(botB),
        dependency_keys: ["plan_root"],
        permission_profile: "review_comment_only",
        allocated_tokens: 8_000,
        prompt: `基于拆解契约深化「${taskContextTitle}」实施方案与工作量分解。`,
      },
      {
        node_key: "sec_audit_branch",
        label: "Hop 1B · 安全合规与边界红线审计",
        role_tag: "auditor",
        primary_bot_handle: botC,
        fallback_bot_handles: fallbackFor(botC),
        dependency_keys: ["plan_root"],
        permission_profile: "read_only_probe",
        allocated_tokens: 6_000,
        prompt: `并行审计「${taskContextTitle}」的安全风险、权限边界与免责红线。`,
      },
      {
        node_key: "fanin_summary",
        label: "Hop 2 · 多路汇聚定稿与风险披露",
        role_tag: "synthesizer",
        primary_bot_handle: botA,
        fallback_bot_handles: fallbackFor(botA),
        dependency_keys: ["impl_branch", "sec_audit_branch"],
        permission_profile: "read_only_probe",
        allocated_tokens: 6_000,
        join_mode: "all",
        min_success: 2,
        prompt: `汇聚实现分支与安全审计分支结论，输出最终核定建议摘要。`,
      },
    ],
  };
}

const INDUSTRY_TEMPLATE_OPTIONS: readonly {
  readonly value: IndustryTemplateKind;
  readonly label: string;
}[] = [
  { value: "software_ai", label: "软件/AI开发" },
  { value: "design_creative", label: "视觉/品牌设计" },
  { value: "consulting_retainer", label: "商业咨询顾问" },
  { value: "agency_ops", label: "代运营/增长服务" },
];

function buildDefaultGbbTiers(params: {
  readonly baseMinor: number;
  readonly baseWeeks: number;
  readonly splitsPct: readonly number[];
  readonly maxFreeRevisions: number;
  readonly warrantyDays: number;
  readonly handoverPolicy: "after_100pct_payment" | "on_final_acceptance";
}): readonly CommercialProposalTierOption[] {
  const safeBaseMinor = params.baseMinor > 0 ? params.baseMinor : 10_000_000;
  const safeWeeks = Math.max(1, Math.min(52, params.baseWeeks || 4));
  const splits = params.splitsPct.length > 0 ? params.splitsPct : [50, 30, 20];
  return [
    {
      tier_id: "tier_good",
      name: "先导验证包 (Good)",
      badge_label: "0.5x 先导包",
      is_recommended: false,
      summary: "聚焦单一核心闭环快速验证业务价值，适合小步快跑先行试水",
      deliverables: ["核心主流程最小闭环交付", "基础部署/交付说明文档"],
      exclusions: ["不含多角色权限定制与历史异构系统迁移", "不含驻场培训"],
      quoted_total_minor: Math.max(100, Math.round(safeBaseMinor * 0.5)),
      delivery_weeks: Math.max(1, Math.round(safeWeeks * 0.6)),
      payment_splits_pct: splits,
      max_free_revisions: Math.max(1, params.maxFreeRevisions),
      warranty_days: Math.max(7, Math.round(params.warrantyDays * 0.5)),
      handover_policy: params.handoverPolicy,
    },
    {
      tier_id: "tier_better",
      name: "标准推荐包 (Better)",
      badge_label: "1.0x 标准推荐包",
      is_recommended: true,
      summary: "完整覆盖本期主业务需求与质量验收标准，兼顾投产比与扩展性",
      deliverables: [
        "全套核定需求模块交付与联调测试",
        "完整操作手册与标准质保期护航",
      ],
      exclusions: ["不含未列入范围清单的二期拓展需求"],
      quoted_total_minor: Math.max(100, safeBaseMinor),
      delivery_weeks: safeWeeks,
      payment_splits_pct: splits,
      max_free_revisions: Math.max(1, params.maxFreeRevisions),
      warranty_days: params.warrantyDays,
      handover_policy: params.handoverPolicy,
    },
    {
      tier_id: "tier_best",
      name: "旗舰全包 (Best)",
      badge_label: "1.6x 旗舰全包",
      is_recommended: false,
      summary: "含深度定制调优、团队赋能培训与延长护航陪跑，省心交钥匙交付",
      deliverables: [
        "标准推荐包全部交付物 + 高阶性能与安全加固",
        "团队专题实操培训与延长质保期优先响应",
      ],
      exclusions: ["不含第三方云厂商硬件/API 外部充值采买费用"],
      quoted_total_minor: Math.max(100, Math.round(safeBaseMinor * 1.6)),
      delivery_weeks: Math.min(
        52,
        Math.max(safeWeeks + 1, Math.round(safeWeeks * 1.4)),
      ),
      payment_splits_pct: splits,
      max_free_revisions: Math.max(2, params.maxFreeRevisions + 1),
      warranty_days: Math.min(365, Math.max(60, params.warrantyDays * 2)),
      handover_policy: params.handoverPolicy,
    },
  ];
}

function escapeHtmlForPrint(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function openPrintableQuoteSheet(params: {
  readonly title: string;
  readonly revision: number;
  readonly hostName: string;
  readonly sha256: string | null;
  readonly isPreviewDraft?: boolean;
  readonly markdownBody: string;
}): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const docHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtmlForPrint(params.title)} · v${String(params.revision)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; color: #111827; max-width: 820px; margin: 28px auto; padding: 0 24px; line-height: 1.65; }
  .head { border-bottom: 2px solid #111827; padding-bottom: 14px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
  .title { font-size: 20px; font-weight: 800; margin: 0; }
  .meta { font-size: 12px; color: #4b5563; margin-top: 4px; }
  .sha { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; background: #f3f4f6; padding: 3px 8px; border-radius: 6px; }
  pre { white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 13.5px; background: #fafafa; border: 1px solid #e5e7eb; border-radius: 10px; padding: 18px; }
  .sign-grid { margin-top: 24px; display: grid; grid-template-columns: 1fr 1fr; gap: 20px; border-top: 1px dashed #9ca3af; padding-top: 16px; font-size: 13px; }
  @media print { body { margin: 10px auto; } pre { background: #fff; border-color: #d1d5db; } }
</style>
</head>
<body>
  <div class="head">
    <div>
      <h1 class="title">${escapeHtmlForPrint(params.title)}（v${String(params.revision)}${params.isPreviewDraft ? " · 预览草稿" : ""}）</h1>
      <div class="meta">服务提供方：${escapeHtmlForPrint(params.hostName)} · 打印生成时间：${escapeHtmlForPrint(new Date().toLocaleString("zh-CN"))}</div>
    </div>
    ${
      params.sha256
        ? `<div class="sha">SHA-256: ${escapeHtmlForPrint(params.sha256.slice(0, 24))}…</div>`
        : `<div class="sha">预览草稿（以正式合作空间签批指纹为准）</div>`
    }
  </div>
  <pre>${escapeHtmlForPrint(params.markdownBody)}</pre>
  <div class="sign-grid">
    <div><strong>服务方确认：</strong>${escapeHtmlForPrint(params.hostName)}<br/><br/>日期：____________________</div>
    <div><strong>客户方签章确认：</strong>____________________<br/><br/>日期：____________________</div>
  </div>
</body>
</html>`;

  // Print inside an isolated hidden iframe so we NEVER print the internal owner console!
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  document.body.appendChild(iframe);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    if (iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
  };

  const frameDoc = iframe.contentDocument ?? iframe.contentWindow?.document;
  const frameWin = iframe.contentWindow;
  if (!frameDoc || !frameWin) {
    cleanup();
    return false;
  }
  frameDoc.open();
  frameDoc.write(docHtml);
  frameDoc.close();
  frameWin.addEventListener("afterprint", cleanup, { once: true });
  window.setTimeout(() => {
    try {
      frameWin.focus();
      frameWin.print();
    } catch {
      cleanup();
    }
  }, 120);
  window.setTimeout(cleanup, 60_000);
  return true;
}

function parsePaymentSplitsInput(raw: string): readonly number[] | null {
  const parts = raw
    .split(/[/／,，\s:：-]+/u)
    .map((s) => s.replace(/%/g, "").trim())
    .filter((s) => s.length > 0);
  if (parts.length < 1 || parts.length > 5) return null;
  const nums: number[] = [];
  let sum = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const val = Number.parseInt(part, 10);
    if (val <= 0 || val > 100) return null;
    nums.push(val);
    sum += val;
  }
  return sum === 100 ? nums : null;
}

function buildDefaultRuleDraftForCategory(
  category: CommercialRuleCategory,
  params: {
    readonly splitsInput: string;
    readonly freeRevisionsInput: string;
    readonly deliveryWeeksInput: string;
    readonly handoverPolicy: "after_100pct_payment" | "on_final_acceptance";
    readonly warrantyDaysInput: string;
    readonly taxPolicyInput: string;
    readonly minFloorMajorInput: string;
    readonly seedNote: string;
  },
): {
  readonly title: string;
  readonly clauseText: string;
  readonly visibility: CommercialRuleVisibility;
  readonly effect: Readonly<Record<string, unknown>>;
} {
  if (category === "payment_schedule") {
    const parsed = parsePaymentSplitsInput(params.splitsInput) ?? [60, 30, 10];
    const joined = parsed.map((n) => `${String(n)}%`).join(" / ");
    return {
      title: `阶段付款比例 ${joined}`,
      clauseText: `项目款按 ${joined} 分阶段里程碑结算，首期款到账后正式排期启动。`,
      visibility: "client_contract_clause",
      effect: { splits_pct: parsed },
    };
  }
  if (category === "revision_cap") {
    const revs = Math.max(
      0,
      Math.min(10, Number.parseInt(params.freeRevisionsInput, 10) || 1),
    );
    const weeks = Math.max(
      1,
      Math.min(52, Number.parseInt(params.deliveryWeeksInput, 10) || 4),
    );
    return {
      title: `标准周期 ${String(weeks)} 周 · 含 ${String(revs)} 轮免费修订`,
      clauseText: `标准交付周期为 ${String(weeks)} 周，每阶段包含最多 ${String(revs)} 轮结构内免费微调，超出部分按变更增补单另行计费。`,
      visibility: "client_contract_clause",
      effect: { max_free_revisions: revs, delivery_weeks: weeks },
    };
  }
  if (category === "handover_condition") {
    const isFullPaid = params.handoverPolicy === "after_100pct_payment";
    return {
      title: isFullPaid ? "100% 全款结清后移交源码" : "终验确认后移交交付物",
      clauseText: isFullPaid
        ? "全部阶段款项 100% 结清到账后，正式移交完整源代码、工程文件与部署权限。"
        : "终验里程碑经客户书面签署确认后移交交付物与相关文档。",
      visibility: "client_contract_clause",
      effect: { handover_policy: params.handoverPolicy },
    };
  }
  if (category === "warranty_sla") {
    const days = Math.max(
      0,
      Math.min(365, Number.parseInt(params.warrantyDaysInput, 10) || 30),
    );
    const taxLabel = params.taxPolicyInput.trim() || "报价不含税，开具增值税发票按税点另计";
    return {
      title: `${String(days)} 天缺陷质保与税票条款`,
      clauseText: `终验交付后提供 ${String(days)} 天原定需求范围内免费缺陷修复质保；${taxLabel}。`,
      visibility: "client_contract_clause",
      effect: { warranty_days: days, tax_policy_label: taxLabel },
    };
  }
  if (category === "tax_invoice") {
    const taxLabel = params.taxPolicyInput.trim() || "报价默认不含税，如需专票按 6% 税率另计";
    return {
      title: "税费与发票结算口径",
      clauseText: taxLabel,
      visibility: "client_contract_clause",
      effect: { tax_policy_label: taxLabel },
    };
  }
  if (category === "min_price_floor") {
    const major = Math.max(
      0,
      Number.parseFloat(params.minFloorMajorInput.replace(/,/g, "")) || 50000,
    );
    const minor = Math.round(major * 100);
    return {
      title: `内部起接底价 ¥${major.toLocaleString("zh-CN")}`,
      clauseText: `内部商业底线：单笔定制项目低于 ¥${major.toLocaleString("zh-CN")} 时触发低价预警，不写入对外报价单。`,
      visibility: "internal_guardrail_only",
      effect: { min_price_minor: minor, currency: "CNY" },
    };
  }
  const cleanSeed =
    params.seedNote.trim() ||
    "不含第三方云资源租赁费、商用字体/图片版权采买及未列入范围清单的驻场开发";
  return {
    title: "明确不含项与范围免责边界",
    clauseText: cleanSeed,
    visibility: "client_contract_clause",
    effect: {},
  };
}

async function copyDrawerTextWithFallback(
  text: string,
  isStillCurrent?: () => boolean,
): Promise<boolean> {
  if (isStillCurrent && !isStillCurrent()) {
    return false;
  }
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return isStillCurrent ? isStillCurrent() : true;
    }
  } catch {
    // Fall through to execCommand fallback only if originating scope is still current
  }
  if (isStillCurrent && !isStillCurrent()) {
    return false;
  }
  if (typeof document === "undefined" || !document.body) return false;
  const ta = document.createElement("textarea");
  try {
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.value = "";
    if (ta.parentNode) {
      ta.parentNode.removeChild(ta);
    }
  }
}

export function InspectorDrawer({
  state,
  me,
  profileDetail,
  profileLoading,
  groupThread,
  task,
  onClose,
  onOpenProfile,
  onStartDirectChat,
  onToggleFollow,
  onOpenInviteModal,
  onOpenBindProjectDirModal,
  onInsertBotCommand,
  onApproveTask,
  onAcceptTask,
  onSelectTaskVariant,
  onReviseTask,
  onRollbackTask,
  onReopenTask,
  onStopTask,
  onHandoffTask,
  onPublishTaskToFeed,
  onOpenPromoteTaskModal,
  onOpenScheduleFromTaskModal,
  onTestBot,
  availableBots = [],
  onUpdateMyGatekeeper,
  onInquireProfile,
  onVisitHostCamp,
  onOpenStudioSharePoster,
  isBlockedByMe,
  onToggleBlock,
  onDeleteBot,
  minimalistMode = false,
  previewVariantId: externalPreviewVariantId,
  onPreviewTaskVariant,
  onRequestTaskRevision,
  clientAcceptanceRefreshNonce = 0,
  onTaskRecompiled,
  onCommercialRulesChanged,
  a2aRefreshNonce = 0,
  onA2AChanged,
  onNotifyToast,
}: InspectorDrawerProps) {
  const [selectedArtifactIdx, setSelectedArtifactIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [reviseFeedback, setReviseFeedback] = useState("");
  const [submittingRevise, setSubmittingRevise] = useState(false);
  const [handoffing, setHandoffing] = useState(false);
  const [selectingVariant, setSelectingVariant] = useState(false);
  const [localPreviewVariantId, setLocalPreviewVariantId] = useState<string | null>(null);
  const [historyPreviewVariantId, setHistoryPreviewVariantId] = useState<string | null>(null);
  const [versionMenuOpen, setVersionMenuOpen] = useState(false);
  const [previewRevision, setPreviewRevision] = useState<number | null>(null);
  const [rollingBackRevision, setRollingBackRevision] = useState(false);
  const [reopeningTask, setReopeningTask] = useState(false);
  const [blockingBusy, setBlockingBusy] = useState(false);
  const [deletingOwnBot, setDeletingOwnBot] = useState(false);
  const previewVariantId = externalPreviewVariantId ?? localPreviewVariantId;
  const setPreviewVariantId = (nextVariantId: string | null): void => {
    setLocalPreviewVariantId(nextVariantId);
    if (task && nextVariantId) {
      onPreviewTaskVariant?.(task.task_id, nextVariantId);
    }
  };
  const [testingBot, setTestingBot] = useState(false);
  const [botTestResult, setBotTestResult] = useState<BotSelfTestResult | null>(
    null,
  );
  const [gkBotHandle, setGkBotHandle] = useState("");
  const [gkWelcomeTip, setGkWelcomeTip] = useState("");
  const [gkRules, setGkRules] = useState("");
  const [savingGk, setSavingGk] = useState(false);
  const [inquiringProfile, setInquiringProfile] = useState(false);
  const [clientAcceptance, setClientAcceptance] =
    useState<OwnerTaskClientAcceptanceView | null>(null);
  const [clientAcceptanceLoading, setClientAcceptanceLoading] = useState(false);
  const [clientAcceptanceBusy, setClientAcceptanceBusy] = useState(false);
  const [clientAcceptanceCopied, setClientAcceptanceCopied] = useState(false);
  const [clientAcceptanceError, setClientAcceptanceError] = useState<
    string | null
  >(null);
  const [clientAcceptanceLoadError, setClientAcceptanceLoadError] = useState<
    string | null
  >(null);
  const [revisingFromClientNote, setRevisingFromClientNote] = useState(false);
  const [localAcceptanceReloadTick, setLocalAcceptanceReloadTick] = useState(0);
  const [compilation, setCompilation] =
    useState<TaskCommercialCompilationView | null>(null);
  const [compilationLoading, setCompilationLoading] = useState(false);
  const [compilerCurrency, setCompilerCurrency] = useState("CNY");
  const [compilerAmountInput, setCompilerAmountInput] = useState("");
  const [compilerWeeksInput, setCompilerWeeksInput] = useState("4");
  const [disabledRuleIds, setDisabledRuleIds] = useState<readonly string[]>([]);
  const [compilerIndustryKind, setCompilerIndustryKind] =
    useState<IndustryTemplateKind>("software_ai");
  const [compilerPricingMode, setCompilerPricingMode] =
    useState<CommercialPricingMode>("single");
  const [compilerTiers, setCompilerTiers] = useState<
    readonly CommercialProposalTierOption[]
  >([]);
  const [compilerAddons, setCompilerAddons] = useState<
    readonly CommercialProposalAddonOption[]
  >([]);
  const [forceSupersedeBaseContract, setForceSupersedeBaseContract] =
    useState(false);
  const [probingWbs, setProbingWbs] = useState(false);
  const [wbsProbeStatusOverride, setWbsProbeStatusOverride] =
    useState<WbsProbeStatus | null>(null);
  const [recompilingProposal, setRecompilingProposal] = useState(false);
  const [compilerError, setCompilerError] = useState<string | null>(null);
  const [compilerReloadTick, setCompilerReloadTick] = useState(0);
  const compilerDirtyRef = useRef(false);
  const compilationReadSeqRef = useRef(0);

  // V53 Post-Signature Change Orders, Milestones & 402 Escrow Vault state
  const [coTitleInput, setCoTitleInput] = useState("");
  const [coReasonKind, setCoReasonKind] =
    useState<CommercialChangeOrderReasonKind>("scope_addition");
  const [coDeltaAmountInput, setCoDeltaAmountInput] = useState("");
  const [coDeltaWeeksInput, setCoDeltaWeeksInput] = useState("1");
  const [coSettlementPolicy, setCoSettlementPolicy] =
    useState<CommercialChangeOrderSettlementPolicy>("upfront_100pct");
  const [creatingChangeOrder, setCreatingChangeOrder] = useState(false);

  const [milestonePreviewDrafts, setMilestonePreviewDrafts] = useState<
    Record<string, string>
  >({});
  const [milestonePayRefDrafts, setMilestonePayRefDrafts] = useState<
    Record<string, string>
  >({});
  const [busyMilestoneIds, setBusyMilestoneIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [escrowFilenameInput, setEscrowFilenameInput] = useState("");
  const [escrowManifestInput, setEscrowManifestInput] = useState("");
  const [escrowContentInput, setEscrowContentInput] = useState("");
  const [escrowUnlockPolicy, setEscrowUnlockPolicy] =
    useState<EscrowUnlockPolicy>("after_100pct_payment");
  const [uploadingEscrow, setUploadingEscrow] = useState(false);

  // V54 Profile Agent Card, Bilateral A2A Delegate Launch & Passport state
  const [profileAgentCardEntry, setProfileAgentCardEntry] = useState<{
    readonly ownerEpoch: number;
    readonly ownerHandle: string | null;
    readonly profileHandle: string;
    readonly botHandle: string;
    readonly card: A2AAgentCard;
  } | null>(null);
  const [profileAgentCardLoading, setProfileAgentCardLoading] = useState(false);
  const [profileNegOpen, setProfileNegOpen] = useState(false);
  const [profileNegDelegateBot, setProfileNegDelegateBot] = useState("");
  const [profileNegTopic, setProfileNegTopic] = useState("");
  const [profileNegBrief, setProfileNegBrief] = useState("");
  const [profileNegCurrency, setProfileNegCurrency] = useState("CNY");
  const [profileNegInitialMajor, setProfileNegInitialMajor] = useState("");
  const [profileNegCeilingMajor, setProfileNegCeilingMajor] = useState("");
  const [profileNegPrivateNotes, setProfileNegPrivateNotes] = useState("");
  const [profileNegDays, setProfileNegDays] = useState("21");
  const [profileNegMaxTurns, setProfileNegMaxTurns] = useState<3 | 4 | 5>(4);
  const [startingProfileNeg, setStartingProfileNeg] = useState(false);
  const [profileNegSession, setProfileNegSession] =
    useState<A2ANegotiationSessionView | null>(null);
  const [issuedPassportEntry, setIssuedPassportEntry] = useState<{
    readonly ownerEpoch: number;
    readonly ownerHandle: string;
    readonly profileHandle: string;
    readonly botHandle: string;
    readonly passport: IssueA2APassportResponse;
  } | null>(null);
  const [passportBusy, setPassportBusy] = useState(false);
  const agentCardReqSeqRef = useRef(0);
  const profileNegSeqRef = useRef(0);
  const passportOpSeqRef = useRef(0);

  // V54 Task Multi-Hop 1->N DAG & Trace Graph state
  const [dagPanelOpen, setDagPanelOpen] = useState(false);
  const [dagTemplateId, setDagTemplateId] =
    useState<DagPresetTemplateId>("impl_sec_fanout");
  const [taskDagRuns, setTaskDagRuns] = useState<readonly A2ADagRunView[]>([]);
  const [taskDagLoading, setTaskDagLoading] = useState(false);
  const [creatingDagRun, setCreatingDagRun] = useState(false);
  const [busyDagRunIds, setBusyDagRunIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [localDagReloadTick, setLocalDagReloadTick] = useState(0);
  const [expandedTraceEntry, setExpandedTraceEntry] = useState<{
    readonly scopeKey: string;
    readonly traceId: string;
  } | null>(null);
  const [traceSpansByTraceId, setTraceSpansByTraceId] = useState<
    Record<string, readonly A2ATraceSpanView[]>
  >({});
  const [loadingTraceIds, setLoadingTraceIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const mountedRef = useRef(true);
  const dagReadSeqRef = useRef(0);
  const activeDagReadScopeRef = useRef<string | null>(null);
  const dagOpSeqRef = useRef(0);
  const dagInFlightMutCountByScopeRef = useRef<Map<string, number>>(new Map());
  const dagNeedReloadScopesRef = useRef<Set<string>>(new Set());
  const dagCreateOpByScopeRef = useRef<Map<string, number>>(new Map());
  const dagRunOpByScopeRef = useRef<Map<string, Map<string, number>>>(
    new Map(),
  );
  const traceOpCounterRef = useRef(0);
  const traceReqSeqByKeyRef = useRef<Map<string, number>>(new Map());
  const manualTraceOpenPendingRef = useRef<{
    readonly scopeKey: string;
    readonly traceId: string;
  } | null>(null);
  const artifactCopyTimerRef = useRef<number | null>(null);
  const clientReviseOpSeqRef = useRef(0);
  const standaloneReopenOpSeqRef = useRef(0);
  const drawerReviseOpSeqRef = useRef(0);
  const acceptLinkOpCounterRef = useRef(0);
  const acceptLinkOpByScopeRef = useRef<Map<string, number>>(new Map());

  const [ruleCaptureOpen, setRuleCaptureOpen] = useState(false);
  const [ruleCategory, setRuleCategory] =
    useState<CommercialRuleCategory>("payment_schedule");
  const [ruleSplitsInput, setRuleSplitsInput] = useState("60/30/10");
  const [ruleFreeRevisionsInput, setRuleFreeRevisionsInput] = useState("1");
  const [ruleDeliveryWeeksInput, setRuleDeliveryWeeksInput] = useState("4");
  const [ruleHandoverPolicy, setRuleHandoverPolicy] = useState<
    "after_100pct_payment" | "on_final_acceptance"
  >("after_100pct_payment");
  const [ruleWarrantyDaysInput, setRuleWarrantyDaysInput] = useState("30");
  const [ruleTaxPolicyInput, setRuleTaxPolicyInput] = useState(
    "报价默认不含税，如需开具增值税专票按 6% 税点另行核算",
  );
  const [ruleMinFloorInput, setRuleMinFloorInput] = useState("50000");
  const [ruleTitleInput, setRuleTitleInput] = useState(
    "阶段付款比例 60% / 30% / 10%",
  );
  const [ruleClauseInput, setRuleClauseInput] = useState(
    "项目款按 60% / 30% / 10% 分阶段里程碑结算，首期款到账后正式排期启动。",
  );
  const [ruleCustomEdited, setRuleCustomEdited] = useState(false);
  const [savingCommercialRule, setSavingCommercialRule] = useState(false);
  const [savedRuleSyncVerified, setSavedRuleSyncVerified] = useState(false);
  const [ruleSaveError, setRuleSaveError] = useState<string | null>(null);
  const lastRevisionNoteSeedRef = useRef("");
  const clientAcceptReadSeqRef = useRef(0);
  const clientAcceptMutateSeqRef = useRef(0);
  const inFlightAcceptMutByTaskRef = useRef<Map<string, number>>(new Map());
  const inFlightAcceptMutCountByTaskRef = useRef<Map<string, number>>(
    new Map(),
  );
  const pendingReadTasksAfterMutRef = useRef<Set<string>>(new Set());
  const activeReadTaskIdRef = useRef<string | null>(null);
  const clientAcceptCopyTimerRef = useRef<number | null>(null);
  const activeWorkbenchTaskIdRef = useRef<string | null>(null);
  activeWorkbenchTaskIdRef.current =
    state.kind === "workspace_task" ? (task?.task_id ?? null) : null;
  const activeOwnerHandleRef = useRef<string | null>(null);
  activeOwnerHandleRef.current = me?.handle ?? null;
  const activeOwnerIdentityKey = me ? `${me.actor_id}:${me.handle}` : "__anon__";
  const prevOwnerIdentityForEpochRef = useRef(activeOwnerIdentityKey);
  const ownerEpochSeqRef = useRef(1);
  if (prevOwnerIdentityForEpochRef.current !== activeOwnerIdentityKey) {
    prevOwnerIdentityForEpochRef.current = activeOwnerIdentityKey;
    ownerEpochSeqRef.current += 1;
  }

  const beginTaskAcceptanceMutation = (targetTaskId: string): number => {
    const mutId = ++clientAcceptMutateSeqRef.current;
    const prevCount =
      inFlightAcceptMutCountByTaskRef.current.get(targetTaskId) ?? 0;
    if (prevCount > 0 || activeReadTaskIdRef.current === targetTaskId) {
      pendingReadTasksAfterMutRef.current.add(targetTaskId);
    }
    inFlightAcceptMutCountByTaskRef.current.set(targetTaskId, prevCount + 1);
    inFlightAcceptMutByTaskRef.current.set(targetTaskId, mutId);
    clientAcceptReadSeqRef.current += 1;
    activeReadTaskIdRef.current = null;
    setClientAcceptanceLoading(false);
    return mutId;
  };

  const endTaskAcceptanceMutation = (
    targetTaskId: string,
    mutId: number,
    failed: boolean,
  ): void => {
    const prevCount =
      inFlightAcceptMutCountByTaskRef.current.get(targetTaskId) ?? 0;
    const nextCount = Math.max(0, prevCount - 1);
    if (failed) {
      pendingReadTasksAfterMutRef.current.add(targetTaskId);
    }
    if (nextCount > 0) {
      inFlightAcceptMutCountByTaskRef.current.set(targetTaskId, nextCount);
      return;
    }
    inFlightAcceptMutCountByTaskRef.current.delete(targetTaskId);
    if (inFlightAcceptMutByTaskRef.current.get(targetTaskId) === mutId) {
      inFlightAcceptMutByTaskRef.current.delete(targetTaskId);
    } else {
      inFlightAcceptMutByTaskRef.current.delete(targetTaskId);
      pendingReadTasksAfterMutRef.current.add(targetTaskId);
    }
    const needsReload = pendingReadTasksAfterMutRef.current.has(targetTaskId);
    if (needsReload) {
      pendingReadTasksAfterMutRef.current.delete(targetTaskId);
      if (activeWorkbenchTaskIdRef.current === targetTaskId) {
        setLocalAcceptanceReloadTick((n) => n + 1);
      }
    }
  };

  const armClientAcceptanceCopiedBadge = (): void => {
    if (clientAcceptCopyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(clientAcceptCopyTimerRef.current);
    }
    setClientAcceptanceCopied(true);
    if (typeof window !== "undefined") {
      clientAcceptCopyTimerRef.current = window.setTimeout(() => {
        clientAcceptCopyTimerRef.current = null;
        setClientAcceptanceCopied(false);
      }, 2000);
    }
  };

  const versionSnapshots = useMemo<readonly WorkspaceTaskRevisionSnapshot[]>(() => {
    if (!task) return [];
    const byRev = new Map<number, WorkspaceTaskRevisionSnapshot>();
    for (const snap of task.revision_history ?? []) {
      byRev.set(snap.revision, snap);
    }
    if (
      task.revision > 1 &&
      !byRev.has(task.revision - 1) &&
      task.previous_artifacts &&
      task.previous_artifacts.length > 0
    ) {
      byRev.set(task.revision - 1, {
        revision: task.revision - 1,
        summary: "上一版本历史快照",
        artifacts: task.previous_artifacts,
        updated_at: task.updated_at,
      });
    }
    if (!byRev.has(task.revision)) {
      byRev.set(task.revision, {
        revision: task.revision,
        summary: task.summary,
        artifacts: task.artifacts,
        ...(task.variant_candidates
          ? { variant_candidates: task.variant_candidates }
          : {}),
        ...(task.selected_variant_id !== undefined
          ? { selected_variant_id: task.selected_variant_id }
          : {}),
        updated_at: task.updated_at,
      });
    }
    return [...byRev.values()].sort((a, b) => b.revision - a.revision);
  }, [task]);

  const profileHandleKey = state.kind === "profile" ? state.handle : null;
  const activeProfileHandleRef = useRef<string | null>(null);
  activeProfileHandleRef.current = profileHandleKey;
  const matchingProfileDetail =
    state.kind === "profile" &&
    profileDetail &&
    profileDetail.actor.handle.toLowerCase() === state.handle.toLowerCase()
      ? profileDetail
      : null;
  const profileTargetCardBotHandle = matchingProfileDetail
    ? matchingProfileDetail.actor.kind === "bot"
      ? matchingProfileDetail.actor.handle
      : (matchingProfileDetail.gatekeeper?.bot_handle ??
        matchingProfileDetail.actor.gatekeeper?.bot_handle ??
        null)
    : null;
  const activeTargetCardBotRef = useRef<string | null>(null);
  activeTargetCardBotRef.current = profileTargetCardBotHandle;
  const currentOwnerEpoch = ownerEpochSeqRef.current;
  const profileAgentCard: A2AAgentCard | null =
    state.kind === "profile" &&
    profileHandleKey &&
    profileTargetCardBotHandle &&
    profileAgentCardEntry &&
    profileAgentCardEntry.ownerEpoch === currentOwnerEpoch &&
    profileAgentCardEntry.profileHandle === profileHandleKey &&
    profileAgentCardEntry.botHandle === profileTargetCardBotHandle &&
    profileAgentCardEntry.ownerHandle === (me?.handle ?? null)
      ? profileAgentCardEntry.card
      : null;
  const activeIssuedPassportEntry =
    state.kind === "profile" &&
    me &&
    profileHandleKey &&
    profileTargetCardBotHandle &&
    issuedPassportEntry &&
    issuedPassportEntry.ownerEpoch === currentOwnerEpoch &&
    issuedPassportEntry.ownerHandle === me.handle &&
    issuedPassportEntry.profileHandle === profileHandleKey &&
    issuedPassportEntry.botHandle === profileTargetCardBotHandle
      ? issuedPassportEntry
      : null;
  const activeIssuedPassportJtiRef = useRef<string | null>(null);
  activeIssuedPassportJtiRef.current =
    activeIssuedPassportEntry?.passport.claims.jti ?? null;
  const initialArtifactFilenameKey =
    state.kind === "workspace_task"
      ? (state.initialArtifactFilename ?? null)
      : null;
  const workbenchTaskId = task?.task_id ?? null;
  const workbenchLatestRevision = task?.revision ?? null;
  const workbenchUpdatedAt = task?.updated_at ?? null;
  const workbenchNonOwnerBlocked = Boolean(
    task?.authority_owner_handle &&
      me &&
      task.authority_owner_handle.toLowerCase() !== me.handle.toLowerCase(),
  );
  const currentDagScopeKey =
    state.kind === "workspace_task" &&
    workbenchTaskId &&
    !workbenchNonOwnerBlocked
      ? `${String(currentOwnerEpoch)}::${me?.handle ?? "__anon__"}::${workbenchTaskId}`
      : null;
  const currentDagScopeKeyRef = useRef<string | null>(null);
  currentDagScopeKeyRef.current = currentDagScopeKey;
  const expandedTraceId: string | null =
    currentDagScopeKey &&
    expandedTraceEntry &&
    expandedTraceEntry.scopeKey === currentDagScopeKey
      ? expandedTraceEntry.traceId
      : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeOwnerHandleRef.current = null;
      activeWorkbenchTaskIdRef.current = null;
      activeProfileHandleRef.current = null;
      activeTargetCardBotRef.current = null;
      currentDagScopeKeyRef.current = null;
      activeIssuedPassportJtiRef.current = null;
      agentCardReqSeqRef.current += 1;
      profileNegSeqRef.current += 1;
      passportOpSeqRef.current += 1;
      dagReadSeqRef.current += 1;
      activeDagReadScopeRef.current = null;
      clientAcceptReadSeqRef.current += 1;
      compilationReadSeqRef.current += 1;
      activeReadTaskIdRef.current = null;
      traceOpCounterRef.current += 1;
      traceReqSeqByKeyRef.current.clear();
      clientReviseOpSeqRef.current += 1;
      standaloneReopenOpSeqRef.current += 1;
      drawerReviseOpSeqRef.current += 1;
      if (clientAcceptCopyTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(clientAcceptCopyTimerRef.current);
        clientAcceptCopyTimerRef.current = null;
      }
      if (artifactCopyTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(artifactCopyTimerRef.current);
        artifactCopyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    activeWorkbenchTaskIdRef.current =
      state.kind === "workspace_task" ? (task?.task_id ?? null) : null;
    activeOwnerHandleRef.current = me?.handle ?? null;
    activeProfileHandleRef.current = profileHandleKey;
    activeTargetCardBotRef.current = profileTargetCardBotHandle;
    currentDagScopeKeyRef.current = currentDagScopeKey;
    activeIssuedPassportJtiRef.current =
      activeIssuedPassportEntry?.passport.claims.jti ?? null;
  });

  useEffect(() => {
    setBotTestResult(null);
    setTestingBot(false);
    setSavingGk(false);
    setBlockingBusy(false);
    setDeletingOwnBot(false);
    profileNegSeqRef.current += 1;
    setProfileNegOpen(false);
    setProfileNegDelegateBot("");
    setProfileNegTopic("");
    setProfileNegBrief("");
    setProfileNegCurrency("CNY");
    setProfileNegInitialMajor("");
    setProfileNegCeilingMajor("");
    setProfileNegPrivateNotes("");
    setProfileNegDays("21");
    setProfileNegMaxTurns(4);
    setStartingProfileNeg(false);
    setProfileNegSession(null);
    passportOpSeqRef.current += 1;
    setIssuedPassportEntry(null);
    setPassportBusy(false);
  }, [state.kind, profileHandleKey, activeOwnerIdentityKey]);

  useEffect(() => {
    passportOpSeqRef.current += 1;
    setIssuedPassportEntry(null);
    setPassportBusy(false);
  }, [profileTargetCardBotHandle]);

  useEffect(() => {
    if (
      state.kind !== "profile" ||
      !profileHandleKey ||
      !profileTargetCardBotHandle
    ) {
      agentCardReqSeqRef.current += 1;
      setProfileAgentCardEntry(null);
      setProfileAgentCardLoading(false);
      return;
    }
    const reqId = ++agentCardReqSeqRef.current;
    const requestedEpoch = ownerEpochSeqRef.current;
    const requestedProfile = profileHandleKey;
    const requestedBot = profileTargetCardBotHandle;
    const requestedOwner = activeOwnerHandleRef.current;
    setProfileAgentCardEntry((prev) =>
      prev &&
      prev.ownerEpoch === requestedEpoch &&
      prev.profileHandle === requestedProfile &&
      prev.botHandle === requestedBot &&
      prev.ownerHandle === requestedOwner
        ? prev
        : null,
    );
    setProfileAgentCardLoading(true);
    void platformApi
      .getBotAgentCard(requestedBot)
      .then((card) => {
        if (
          !mountedRef.current ||
          agentCardReqSeqRef.current !== reqId ||
          ownerEpochSeqRef.current !== requestedEpoch ||
          activeProfileHandleRef.current !== requestedProfile ||
          activeTargetCardBotRef.current !== requestedBot ||
          activeOwnerHandleRef.current !== requestedOwner
        ) {
          return;
        }
        setProfileAgentCardEntry({
          ownerEpoch: requestedEpoch,
          ownerHandle: requestedOwner,
          profileHandle: requestedProfile,
          botHandle: requestedBot,
          card,
        });
      })
      .catch(() => {
        if (
          !mountedRef.current ||
          agentCardReqSeqRef.current !== reqId ||
          ownerEpochSeqRef.current !== requestedEpoch ||
          activeProfileHandleRef.current !== requestedProfile ||
          activeTargetCardBotRef.current !== requestedBot ||
          activeOwnerHandleRef.current !== requestedOwner
        ) {
          return;
        }
        setProfileAgentCardEntry(null);
      })
      .finally(() => {
        if (agentCardReqSeqRef.current === reqId && mountedRef.current) {
          setProfileAgentCardLoading(false);
        }
      });
  }, [
    state.kind,
    profileHandleKey,
    profileTargetCardBotHandle,
    activeOwnerIdentityKey,
    currentOwnerEpoch,
    a2aRefreshNonce,
  ]);

  useEffect(() => {
    if (state.kind === "profile" && matchingProfileDetail) {
      const gk =
        matchingProfileDetail.gatekeeper ??
        matchingProfileDetail.actor.gatekeeper;
      setGkBotHandle(gk?.bot_handle ?? "");
      setGkWelcomeTip(gk?.welcome_tip ?? "");
      setGkRules(gk?.rules ?? "");
    }
  }, [state.kind, profileHandleKey, matchingProfileDetail]);

  useEffect(() => {
    if (state.kind === "workspace_task" && task) {
      const idx = initialArtifactFilenameKey
        ? task.artifacts.findIndex(
            (a) => a.filename === initialArtifactFilenameKey,
          )
        : 0;
      const safeIdx = idx >= 0 ? idx : 0;
      setSelectedArtifactIdx(safeIdx);
    }
    // Intentionally reset selected file tab only when switching task or requested initial filename,
    // never when `task` refreshes over SSE while the user is reading/annotating.
  }, [state.kind, task?.task_id, initialArtifactFilenameKey]);

  useEffect(() => {
    if (!versionMenuOpen) return;
    const onCaptureEscape = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setVersionMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onCaptureEscape, true);
    return () => window.removeEventListener("keydown", onCaptureEscape, true);
  }, [versionMenuOpen]);

  const beginScopedDagMutation = (
    scopeKey: string,
    kind:
      | { readonly type: "create" }
      | { readonly type: "run"; readonly runId: string },
  ): number => {
    const opId = ++dagOpSeqRef.current;
    const prevCount = dagInFlightMutCountByScopeRef.current.get(scopeKey) ?? 0;
    if (prevCount > 0 || activeDagReadScopeRef.current === scopeKey) {
      dagNeedReloadScopesRef.current.add(scopeKey);
    }
    if (activeDagReadScopeRef.current === scopeKey) {
      dagReadSeqRef.current += 1;
      activeDagReadScopeRef.current = null;
      if (currentDagScopeKeyRef.current === scopeKey) {
        setTaskDagLoading(false);
      }
    }
    dagInFlightMutCountByScopeRef.current.set(scopeKey, prevCount + 1);
    if (kind.type === "create") {
      dagCreateOpByScopeRef.current.set(scopeKey, opId);
      if (currentDagScopeKeyRef.current === scopeKey) {
        setCreatingDagRun(true);
      }
    } else {
      let runMap = dagRunOpByScopeRef.current.get(scopeKey);
      if (!runMap) {
        runMap = new Map<string, number>();
        dagRunOpByScopeRef.current.set(scopeKey, runMap);
      }
      runMap.set(kind.runId, opId);
      if (currentDagScopeKeyRef.current === scopeKey) {
        setBusyDagRunIds(new Set(runMap.keys()));
      }
    }
    return opId;
  };

  const endScopedDagMutation = (
    scopeKey: string,
    kind:
      | { readonly type: "create" }
      | { readonly type: "run"; readonly runId: string },
    opId: number,
    failed: boolean,
  ): void => {
    if (failed) {
      dagNeedReloadScopesRef.current.add(scopeKey);
    }
    if (kind.type === "create") {
      if (dagCreateOpByScopeRef.current.get(scopeKey) === opId) {
        dagCreateOpByScopeRef.current.delete(scopeKey);
        if (mountedRef.current && currentDagScopeKeyRef.current === scopeKey) {
          setCreatingDagRun(false);
        }
      }
    } else {
      const runMap = dagRunOpByScopeRef.current.get(scopeKey);
      if (runMap && runMap.get(kind.runId) === opId) {
        runMap.delete(kind.runId);
        if (runMap.size === 0) {
          dagRunOpByScopeRef.current.delete(scopeKey);
        }
        if (mountedRef.current && currentDagScopeKeyRef.current === scopeKey) {
          setBusyDagRunIds(new Set(runMap.keys()));
        }
      }
    }
    const prevCount = dagInFlightMutCountByScopeRef.current.get(scopeKey) ?? 0;
    const nextCount = Math.max(0, prevCount - 1);
    if (nextCount > 0) {
      dagInFlightMutCountByScopeRef.current.set(scopeKey, nextCount);
      return;
    }
    dagInFlightMutCountByScopeRef.current.delete(scopeKey);
    if (dagNeedReloadScopesRef.current.has(scopeKey)) {
      dagNeedReloadScopesRef.current.delete(scopeKey);
      if (mountedRef.current && currentDagScopeKeyRef.current === scopeKey) {
        setLocalDagReloadTick((n) => n + 1);
      }
    }
  };

  const fetchTraceGraphForScope = useCallback(
    (scopeKey: string, traceId: string, silentError: boolean): void => {
      if (!mountedRef.current) return;
      const reqSeq = ++traceOpCounterRef.current;
      const traceKey = `${scopeKey}::${traceId}`;
      traceReqSeqByKeyRef.current.set(traceKey, reqSeq);
      setLoadingTraceIds((prev) => {
        if (prev.has(traceId)) return prev;
        const next = new Set(prev);
        next.add(traceId);
        return next;
      });
      void platformApi
        .getA2ATraceGraph(traceId)
        .then((res) => {
          if (
            !mountedRef.current ||
            currentDagScopeKeyRef.current !== scopeKey ||
            traceReqSeqByKeyRef.current.get(traceKey) !== reqSeq
          ) {
            return;
          }
          setTraceSpansByTraceId((prev) => ({
            ...prev,
            [traceId]: res.spans,
          }));
        })
        .catch((err) => {
          if (
            !mountedRef.current ||
            currentDagScopeKeyRef.current !== scopeKey ||
            traceReqSeqByKeyRef.current.get(traceKey) !== reqSeq
          ) {
            return;
          }
          if (!silentError) {
            onNotifyToast?.(
              err instanceof Error ? err.message : "读取 trace_id 调用链失败",
            );
          }
        })
        .finally(() => {
          if (
            mountedRef.current &&
            currentDagScopeKeyRef.current === scopeKey &&
            traceReqSeqByKeyRef.current.get(traceKey) === reqSeq
          ) {
            traceReqSeqByKeyRef.current.delete(traceKey);
            setLoadingTraceIds((prev) => {
              if (!prev.has(traceId)) return prev;
              const next = new Set(prev);
              next.delete(traceId);
              return next;
            });
          }
        });
    },
    [onNotifyToast],
  );

  useEffect(() => {
    setReviseOpen(false);
    setReviseFeedback("");
    setReopeningTask(false);
    setSubmittingRevise(false);
    standaloneReopenOpSeqRef.current += 1;
    drawerReviseOpSeqRef.current += 1;
    lastRevisionNoteSeedRef.current = "";
    setLocalPreviewVariantId(null);
    setHistoryPreviewVariantId(null);
    setPreviewRevision(null);
    setVersionMenuOpen(false);
    clientAcceptReadSeqRef.current += 1;
    compilationReadSeqRef.current += 1;
    activeReadTaskIdRef.current = null;
    compilerDirtyRef.current = false;
    if (clientAcceptCopyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(clientAcceptCopyTimerRef.current);
      clientAcceptCopyTimerRef.current = null;
    }
    const nextAcceptLinkScopeKey = workbenchTaskId
      ? `${String(ownerEpochSeqRef.current)}::${workbenchTaskId}`
      : null;
    setClientAcceptance(null);
    setClientAcceptanceLoading(false);
    setClientAcceptanceBusy(
      Boolean(
        nextAcceptLinkScopeKey &&
          acceptLinkOpByScopeRef.current.has(nextAcceptLinkScopeKey),
      ),
    );
    setClientAcceptanceError(null);
    setClientAcceptanceLoadError(null);
    setClientAcceptanceCopied(false);
    clientReviseOpSeqRef.current += 1;
    setRevisingFromClientNote(false);
    setCompilation(null);
    setCompilationLoading(false);
    setCompilerCurrency("CNY");
    setCompilerAmountInput("");
    setCompilerWeeksInput("4");
    setDisabledRuleIds([]);
    setCompilerIndustryKind("software_ai");
    setCompilerPricingMode("single");
    setCompilerTiers([]);
    setCompilerAddons([]);
    setForceSupersedeBaseContract(false);
    setProbingWbs(false);
    setWbsProbeStatusOverride(null);
    setCompilerError(null);
    setCoTitleInput("");
    setCoReasonKind("scope_addition");
    setCoDeltaAmountInput("");
    setCoDeltaWeeksInput("1");
    setCoSettlementPolicy("upfront_100pct");
    setCreatingChangeOrder(false);
    setMilestonePreviewDrafts({});
    setMilestonePayRefDrafts({});
    setBusyMilestoneIds(new Set());
    setEscrowFilenameInput("");
    setEscrowManifestInput("");
    setEscrowContentInput("");
    setEscrowUnlockPolicy("after_100pct_payment");
    setUploadingEscrow(false);
    setRuleCaptureOpen(false);
    setSavedRuleSyncVerified(false);
    setRuleSaveError(null);
    setRuleCustomEdited(false);
    dagReadSeqRef.current += 1;
    activeDagReadScopeRef.current = null;
    traceOpCounterRef.current += 1;
    traceReqSeqByKeyRef.current.clear();
    manualTraceOpenPendingRef.current = null;
    const nextDagScopeKey = workbenchTaskId
      ? `${String(ownerEpochSeqRef.current)}::${me?.handle ?? "__anon__"}::${workbenchTaskId}`
      : null;
    setDagPanelOpen(false);
    setTaskDagRuns([]);
    setTaskDagLoading(false);
    setCreatingDagRun(
      Boolean(
        nextDagScopeKey && dagCreateOpByScopeRef.current.has(nextDagScopeKey),
      ),
    );
    const activeRunMap = nextDagScopeKey
      ? dagRunOpByScopeRef.current.get(nextDagScopeKey)
      : undefined;
    setBusyDagRunIds(activeRunMap ? new Set(activeRunMap.keys()) : new Set());
    if (artifactCopyTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(artifactCopyTimerRef.current);
      artifactCopyTimerRef.current = null;
    }
    setCopied(false);
    setExpandedTraceEntry(null);
    setTraceSpansByTraceId({});
    setLoadingTraceIds(new Set());
  }, [workbenchTaskId, activeOwnerIdentityKey]);
  useEffect(() => {
    setHistoryPreviewVariantId(null);
    setPreviewRevision(null);
    setVersionMenuOpen(false);
  }, [workbenchLatestRevision]);

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      state.kind !== "workspace_task" ||
      !workbenchTaskId ||
      workbenchNonOwnerBlocked
    ) {
      return;
    }
    const triggerRefreshOnFocus = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      setLocalAcceptanceReloadTick((n) => n + 1);
    };
    window.addEventListener("focus", triggerRefreshOnFocus);
    document.addEventListener("visibilitychange", triggerRefreshOnFocus);
    return () => {
      window.removeEventListener("focus", triggerRefreshOnFocus);
      document.removeEventListener("visibilitychange", triggerRefreshOnFocus);
    };
  }, [state.kind, workbenchTaskId, workbenchNonOwnerBlocked]);

  useEffect(() => {
    if (
      state.kind !== "workspace_task" ||
      !workbenchTaskId ||
      workbenchNonOwnerBlocked
    ) {
      clientAcceptReadSeqRef.current += 1;
      activeReadTaskIdRef.current = null;
      setClientAcceptance(null);
      setClientAcceptanceLoading(false);
      setClientAcceptanceBusy(false);
      setClientAcceptanceError(null);
      return;
    }
    if (
      inFlightAcceptMutByTaskRef.current.has(workbenchTaskId) ||
      (inFlightAcceptMutCountByTaskRef.current.get(workbenchTaskId) ?? 0) > 0
    ) {
      pendingReadTasksAfterMutRef.current.add(workbenchTaskId);
      setClientAcceptanceLoading(false);
      return;
    }
    const readId = ++clientAcceptReadSeqRef.current;
    const requestedTaskId = workbenchTaskId;
    const requestedOwner = activeOwnerHandleRef.current;
    activeReadTaskIdRef.current = requestedTaskId;
    setClientAcceptanceLoading(true);
    void platformApi
      .getTaskClientAcceptance(requestedTaskId)
      .then((res) => {
        if (
          !mountedRef.current ||
          clientAcceptReadSeqRef.current !== readId ||
          inFlightAcceptMutByTaskRef.current.has(requestedTaskId) ||
          (inFlightAcceptMutCountByTaskRef.current.get(requestedTaskId) ?? 0) >
            0 ||
          activeWorkbenchTaskIdRef.current !== requestedTaskId ||
          activeOwnerHandleRef.current !== requestedOwner
        ) {
          return;
        }
        setClientAcceptance(res.acceptance ?? null);
        setClientAcceptanceError(null);
        setClientAcceptanceLoadError(null);
      })
      .catch((err) => {
        if (
          !mountedRef.current ||
          clientAcceptReadSeqRef.current !== readId ||
          inFlightAcceptMutByTaskRef.current.has(requestedTaskId) ||
          (inFlightAcceptMutCountByTaskRef.current.get(requestedTaskId) ?? 0) >
            0 ||
          activeWorkbenchTaskIdRef.current !== requestedTaskId ||
          activeOwnerHandleRef.current !== requestedOwner
        ) {
          return;
        }
        setClientAcceptanceLoadError(
          err instanceof Error
            ? err.message
            : "读取外部客户签批台账失败，请点击重试",
        );
      })
      .finally(() => {
        if (clientAcceptReadSeqRef.current === readId) {
          activeReadTaskIdRef.current = null;
          if (mountedRef.current) {
            setClientAcceptanceLoading(false);
          }
        }
      });
  }, [
    state.kind,
    me?.handle,
    workbenchTaskId,
    workbenchLatestRevision,
    workbenchUpdatedAt,
    workbenchNonOwnerBlocked,
    clientAcceptanceRefreshNonce,
    localAcceptanceReloadTick,
  ]);

  useEffect(() => {
    if (
      state.kind !== "workspace_task" ||
      !workbenchTaskId ||
      workbenchNonOwnerBlocked
    ) {
      compilationReadSeqRef.current += 1;
      setCompilation(null);
      setCompilationLoading(false);
      return;
    }
    const compReadId = ++compilationReadSeqRef.current;
    const requestedTaskId = workbenchTaskId;
    setCompilationLoading(true);
    void platformApi
      .getTaskCommercialCompilation(requestedTaskId)
      .then((res) => {
        if (
          !mountedRef.current ||
          compilationReadSeqRef.current !== compReadId ||
          activeWorkbenchTaskIdRef.current !== requestedTaskId
        ) {
          return;
        }
        const nextComp = res.compilation ?? null;
        setCompilation(nextComp);
        if (nextComp && !compilerDirtyRef.current) {
          setCompilerCurrency(nextComp.quoted_currency || "CNY");
          setCompilerAmountInput(
            nextComp.quoted_total_minor !== null
              ? formatMinorToMajorInput(nextComp.quoted_total_minor)
              : "",
          );
          setCompilerWeeksInput(String(nextComp.delivery_weeks || 4));
          setCompilerIndustryKind(
            nextComp.industry_template_kind ?? "software_ai",
          );
          setCompilerPricingMode(nextComp.pricing_mode ?? "single");
          setCompilerTiers(nextComp.tiers ?? []);
          setCompilerAddons(nextComp.addons ?? []);
        }
        if (nextComp?.wbs_probe_status) {
          setWbsProbeStatusOverride(nextComp.wbs_probe_status);
        }
      })
      .catch(() => {
        if (
          !mountedRef.current ||
          compilationReadSeqRef.current !== compReadId ||
          activeWorkbenchTaskIdRef.current !== requestedTaskId
        ) {
          return;
        }
        setCompilation(null);
      })
      .finally(() => {
        if (compilationReadSeqRef.current === compReadId && mountedRef.current) {
          setCompilationLoading(false);
        }
      });
  }, [
    state.kind,
    workbenchTaskId,
    workbenchLatestRevision,
    workbenchUpdatedAt,
    workbenchNonOwnerBlocked,
    clientAcceptanceRefreshNonce,
    compilerReloadTick,
  ]);

  useEffect(() => {
    if (
      state.kind !== "workspace_task" ||
      !workbenchTaskId ||
      !currentDagScopeKey ||
      workbenchNonOwnerBlocked
    ) {
      dagReadSeqRef.current += 1;
      activeDagReadScopeRef.current = null;
      setTaskDagRuns([]);
      setTaskDagLoading(false);
      return;
    }
    if ((dagInFlightMutCountByScopeRef.current.get(currentDagScopeKey) ?? 0) > 0) {
      dagNeedReloadScopesRef.current.add(currentDagScopeKey);
      setTaskDagLoading(false);
      return;
    }
    const reqId = ++dagReadSeqRef.current;
    const requestedScope = currentDagScopeKey;
    const requestedTaskId = workbenchTaskId;
    activeDagReadScopeRef.current = requestedScope;
    setTaskDagLoading(true);
    void platformApi
      .listTaskA2ADagRuns(requestedTaskId)
      .then((res) => {
        if (
          !mountedRef.current ||
          dagReadSeqRef.current !== reqId ||
          (dagInFlightMutCountByScopeRef.current.get(requestedScope) ?? 0) > 0 ||
          currentDagScopeKeyRef.current !== requestedScope
        ) {
          return;
        }
        setTaskDagRuns(res.runs);
      })
      .catch(() => {
        if (
          !mountedRef.current ||
          dagReadSeqRef.current !== reqId ||
          currentDagScopeKeyRef.current !== requestedScope
        ) {
          return;
        }
        setTaskDagRuns([]);
      })
      .finally(() => {
        if (dagReadSeqRef.current === reqId) {
          activeDagReadScopeRef.current = null;
          if (mountedRef.current) {
            setTaskDagLoading(false);
          }
        }
      });
  }, [
    state.kind,
    currentDagScopeKey,
    workbenchTaskId,
    workbenchNonOwnerBlocked,
    a2aRefreshNonce,
    localDagReloadTick,
  ]);

  const expandedRunUpdateKey = useMemo(() => {
    if (!expandedTraceId) return "";
    const matchingRuns = taskDagRuns.filter(
      (r) => r.trace_id === expandedTraceId,
    );
    if (matchingRuns.length === 0) return "";
    return matchingRuns
      .map((r) => `${r.run_id}:${r.status}:${r.updated_at}`)
      .join("|");
  }, [expandedTraceId, taskDagRuns]);

  useEffect(() => {
    if (!currentDagScopeKey || !expandedTraceId) return;
    const pendingManual = manualTraceOpenPendingRef.current;
    const isManualOpen =
      pendingManual !== null &&
      pendingManual.scopeKey === currentDagScopeKey &&
      pendingManual.traceId === expandedTraceId;
    if (isManualOpen) {
      manualTraceOpenPendingRef.current = null;
    }
    fetchTraceGraphForScope(currentDagScopeKey, expandedTraceId, !isManualOpen);
  }, [
    currentDagScopeKey,
    expandedTraceId,
    expandedRunUpdateKey,
    a2aRefreshNonce,
    fetchTraceGraphForScope,
  ]);

  useEffect(() => {
    if (state.kind === "closed") return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state.kind, onClose]);

  if (state.kind === "closed") {
    return null;
  }

  // ─── Profile Drawer Mode ────────────────────────────────────────────────
  if (state.kind === "profile") {
    const actor = matchingProfileDetail?.actor;
    return (
      <aside className="bc-drawer" data-testid="inspector-drawer">
        <div className="bc-drawer-header">
          <span>{actor?.kind === "bot" ? "Bot 智能体主页" : "个人主页名片"}</span>
          <button type="button" className="bc-hover-btn" onClick={onClose} title="关闭抽屉">
            <X size={18} />
          </button>
        </div>

        <div className="bc-drawer-body">
          {profileLoading ? (
            <div style={{ color: "var(--text-muted)", fontSize: "13px", padding: 12 }}>
              正在加载主页资料...
            </div>
          ) : !profileDetail || !matchingProfileDetail || !actor ? (
            <div style={{ color: "var(--text-secondary)", fontSize: "13px", padding: 12 }}>
              未能读取 @{state.handle} 的主页资料，请关闭抽屉后重试。
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 8 }}>
                {!minimalistMode && actor.kind === "bot" && actor.villager ? (
                  <div className="bc-drawer-villager-stage">
                    <VillagerSprite
                      spec={actor.villager}
                      size={88}
                      activityKind="idle"
                    />
                  </div>
                ) : (
                  <Avatar
                    hue={actor.avatar_hue}
                    emoji={actor.avatar_emoji}
                    label={actor.display_name}
                    size={72}
                    kind={actor.kind}
                    onlineState={actor.online_state}
                    villager={minimalistMode ? null : actor.villager}
                  />
                )}
                <div>
                  <div style={{ fontSize: "18px", fontWeight: 800 }}>
                    {actor.display_name}
                  </div>
                  <div style={{ fontSize: "13px", color: "var(--accent-sky)" }}>
                    @{actor.handle}
                  </div>
                  <div style={{ fontSize: "12.5px", color: "var(--text-muted)", marginTop: 2 }}>
                    {actor.role_title}
                  </div>
                </div>
                {!minimalistMode && actor.kind === "bot" && actor.villager ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                    <span className="bc-bot-chip">
                      {formatSpecialistArchetypeLabel(actor.villager)}
                    </span>
                  </div>
                ) : null}
                {actor.kind === "bot" ? (
                  <span className="bc-bot-chip">
                    {engineLabelForBot(
                      actor.bot_engine,
                      actor.oar_runtime_family,
                      actor.cloud_model,
                    )}
                  </span>
                ) : null}
                <div style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
                  {actor.bio || "这个人很神秘，还没有写简介。"}
                </div>
              </div>

              {/* V53 Verified Commercial Deal Proof Card */}
              {profileDetail.verified_commercial_proof ? (
                <section
                  data-testid="profile-verified-commercial-proof"
                  style={{
                    padding: "11px 12px",
                    borderRadius: 12,
                    background:
                      "linear-gradient(135deg, rgba(16, 185, 129, 0.09) 0%, rgba(14, 165, 233, 0.06) 100%)",
                    border: "1px solid rgba(16, 185, 129, 0.28)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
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
                    <strong
                      style={{
                        fontSize: "12.5px",
                        color: "var(--text-primary)",
                      }}
                    >
                      🔒 已存证签批{" "}
                      {String(
                        profileDetail.verified_commercial_proof
                          .verified_locked_deals_count,
                      )}{" "}
                      单
                    </strong>
                    <span
                      style={{
                        fontSize: "11.5px",
                        fontWeight: 650,
                        color: "var(--accent-green)",
                      }}
                    >
                      ⚡{" "}
                      {profileDetail.verified_commercial_proof
                        .response_sla_label ||
                        (profileDetail.verified_commercial_proof
                          .median_quote_turnaround_minutes !== null
                          ? `中位 ${String(Math.round(profileDetail.verified_commercial_proof.median_quote_turnaround_minutes))} 分钟出单`
                          : "SHA-256 签批回执台账")}
                    </span>
                  </div>

                  {profileDetail.verified_commercial_proof.availability_label ||
                  profileDetail.verified_commercial_proof
                    .overflow_referrals_count > 0 ? (
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--text-secondary)",
                        display: "flex",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      {profileDetail.verified_commercial_proof
                        .availability_label ? (
                        <span>
                          📅{" "}
                          {
                            profileDetail.verified_commercial_proof
                              .availability_label
                          }
                        </span>
                      ) : null}
                      {profileDetail.verified_commercial_proof
                        .overflow_referrals_count > 0 ? (
                        <span>
                          🤝 已脱敏转荐同行{" "}
                          {String(
                            profileDetail.verified_commercial_proof
                              .overflow_referrals_count,
                          )}{" "}
                          单
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  {profileDetail.verified_commercial_proof
                    .certified_service_titles.length > 0 ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {profileDetail.verified_commercial_proof.certified_service_titles.map(
                        (svcTitle, sIdx) => (
                          <span
                            key={`${svcTitle}-${String(sIdx)}`}
                            className="bc-tag-chip"
                            style={{ fontSize: "11.5px" }}
                          >
                            📦 {svcTitle}
                          </span>
                        ),
                      )}
                    </div>
                  ) : null}

                  {profileDetail.verified_commercial_proof.recent_receipt_badges
                    .length > 0 ? (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 5,
                        fontSize: "11px",
                        color: "var(--text-muted)",
                      }}
                    >
                      {profileDetail.verified_commercial_proof.recent_receipt_badges.map(
                        (badge) => (
                          <code key={badge} className="bc-inline-code">
                            {badge.startsWith("#") ? badge : `#${badge}`}
                          </code>
                        ),
                      )}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Stats */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: 8,
                  padding: "10px 8px",
                  borderRadius: 12,
                  background: "var(--bg-elevated)",
                  textAlign: "center",
                }}
              >
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.followers_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>粉丝</div>
                </div>
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.following_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>关注</div>
                </div>
                <div>
                  <div style={{ fontSize: "16px", fontWeight: 800 }}>
                    {String(profileDetail.posts_count)}
                  </div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>动态</div>
                </div>
              </div>

              {/* Visit Host Camp CTA & First-Class Studio Share Poster Entry */}
              {me &&
              (actor.handle === me.handle ||
                (actor.kind === "bot" && actor.owner_handle === me.handle)) &&
              ((!minimalistMode && Boolean(onVisitHostCamp)) ||
                Boolean(onOpenStudioSharePoster)) ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {!minimalistMode && onVisitHostCamp ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid="profile-visit-camp-btn"
                      style={{
                        flex: "1 1 140px",
                        background:
                          "linear-gradient(135deg, #4da66d 0%, #3a8d59 100%)",
                        borderColor: "#357f50",
                        color: "#ffffff",
                        boxShadow: "0 3px 10px rgba(58, 141, 89, 0.28)",
                        padding: "9px 14px",
                      }}
                      onClick={() =>
                        onVisitHostCamp(
                          actor.kind === "bot" && actor.owner_handle
                            ? actor.owner_handle
                            : actor.handle,
                        )
                      }
                    >
                      打开对接中心
                    </button>
                  ) : null}
                  {onOpenStudioSharePoster ? (
                    <button
                      type="button"
                      className="bc-btn"
                      data-testid="open-studio-share-poster-btn"
                      style={{
                        flex: "1 1 120px",
                        padding: "9px 14px",
                        whiteSpace: "nowrap",
                      }}
                      onClick={onOpenStudioSharePoster}
                    >
                      <span>📤 分享名片</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Actions */}
              {me && actor.handle !== me.handle ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {(profileDetail.gatekeeper?.enabled ||
                    actor.gatekeeper?.enabled) &&
                  actor.kind === "human" &&
                  onInquireProfile ? (
                    <div className="bc-profile-gatekeeper-card">
                      <div className="bc-profile-gk-title">
                        🛡️ 已开启 AI 助理迎宾初筛
                      </div>
                      {(profileDetail.gatekeeper?.welcome_tip ||
                        actor.gatekeeper?.welcome_tip) ? (
                        <div className="bc-profile-gk-tip">
                          {profileDetail.gatekeeper?.welcome_tip ||
                            actor.gatekeeper?.welcome_tip}
                        </div>
                      ) : null}
                      <button
                        type="button"
                        className="bc-btn success"
                        data-testid="profile-inquire-btn"
                        disabled={inquiringProfile}
                        onClick={() => {
                          if (inquiringProfile) return;
                          setInquiringProfile(true);
                          void onInquireProfile(actor.handle).finally(() =>
                            setInquiringProfile(false),
                          );
                        }}
                      >
                        <span>
                          {inquiringProfile
                            ? "正在进入迎宾接待..."
                            : "👋 找 TA 的助理先聊聊"}
                        </span>
                      </button>
                    </div>
                  ) : null}

                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="bc-btn primary"
                      style={{ flex: 1 }}
                      disabled={Boolean(isBlockedByMe ?? profileDetail.blocked_by_me)}
                      onClick={() => onStartDirectChat(actor.handle)}
                    >
                      <MessageCircle size={15} />
                      <span>发私信</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn"
                      style={{ flex: 1 }}
                      onClick={() =>
                        onToggleFollow(actor.handle, profileDetail.is_following)
                      }
                    >
                      {profileDetail.is_following ? "已关注" : "+ 关注"}
                    </button>
                  </div>

                  {/* V54 Pillar 1: Bilateral Delegate-to-Gatekeeper Autonomous A2A Negotiation Launcher */}
                  {!(actor.kind === "bot" && actor.owner_handle === me.handle) ? (
                    <section
                      className="bc-a2a-panel"
                      data-testid="profile-a2a-negotiate-panel"
                    >
                      <div className="bc-a2a-panel-head">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="bc-a2a-title-row">
                            <Bot size={14} />
                            <span>🤖 双边 Agent 自主接洽与防泄密博弈</span>
                          </div>
                          <div className="bc-a2a-sub">
                            派你的代理助手与 TA 的守门助手自动完成多轮条款核对；你的最高预算底牌受出站防火墙硬隔离，零字节外泄。
                          </div>
                        </div>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="profile-open-a2a-negotiate-btn"
                          disabled={Boolean(
                            isBlockedByMe ?? profileDetail.blocked_by_me,
                          )}
                            onClick={() => {
                            if (!profileNegOpen && !profileNegDelegateBot) {
                              const eligibleDelegates = availableBots.filter(
                                (b) =>
                                  isBotUsableByOwner(b, me.handle) &&
                                  !sameHandleCI(b.handle, actor.handle) &&
                                  !sameHandleCI(
                                    b.handle,
                                    profileTargetCardBotHandle,
                                  ),
                              );
                              const myBot =
                                eligibleDelegates.find(
                                  (b) =>
                                    Boolean(b.owner_handle) &&
                                    sameHandleCI(b.owner_handle, me.handle),
                                ) ?? eligibleDelegates[0];
                              if (myBot) {
                                setProfileNegDelegateBot(myBot.handle);
                              }
                            }
                            if (!profileNegOpen && !profileNegTopic) {
                              setProfileNegTopic(
                                `与 ${actor.display_name} 的商务技术合作接洽`,
                              );
                            }
                            setProfileNegOpen((prev) => !prev);
                          }}
                        >
                          <span>
                            {profileNegOpen
                              ? "收起接洽面板"
                              : "🤖 派我的助手与 TA 守门助手自动接洽"}
                          </span>
                        </button>
                      </div>

                      {profileNegOpen &&
                      !(isBlockedByMe ?? profileDetail.blocked_by_me) ? (
                        <div className="bc-a2a-preauth-drawer">
                          <div className="bc-a2a-form-grid">
                            <label className="bc-a2a-field">
                              <span>我的代理助手</span>
                              <select
                                className="bc-field-select"
                                data-testid="profile-a2a-delegate-bot-select"
                                value={
                                  availableBots.find(
                                    (b) =>
                                      isBotUsableByOwner(b, me.handle) &&
                                      !sameHandleCI(b.handle, actor.handle) &&
                                      !sameHandleCI(
                                        b.handle,
                                        profileTargetCardBotHandle,
                                      ) &&
                                      sameHandleCI(
                                        b.handle,
                                        profileNegDelegateBot,
                                      ),
                                  )?.handle ?? ""
                                }
                                onChange={(e) =>
                                  setProfileNegDelegateBot(e.target.value)
                                }
                              >
                                <option value="">自动选用我的默认代理助手</option>
                                {availableBots
                                  .filter(
                                    (b) =>
                                      isBotUsableByOwner(b, me.handle) &&
                                      !sameHandleCI(b.handle, actor.handle) &&
                                      !sameHandleCI(
                                        b.handle,
                                        profileTargetCardBotHandle,
                                      ),
                                  )
                                  .map((b) => (
                                    <option key={b.handle} value={b.handle}>
                                      {b.avatar_emoji} {b.display_name} (@
                                      {b.handle})
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <label className="bc-a2a-field">
                              <span>最大自动博弈轮次</span>
                              <select
                                className="bc-field-select"
                                data-testid="profile-a2a-max-turns-select"
                                value={String(profileNegMaxTurns)}
                                onChange={(e) => {
                                  const n = Number.parseInt(e.target.value, 10);
                                  setProfileNegMaxTurns(
                                    n === 3 || n === 5 ? n : 4,
                                  );
                                }}
                              >
                                <option value="3">3 轮快速收敛</option>
                                <option value="4">4 轮标准博弈（推荐）</option>
                                <option value="5">5 轮深度条款对齐</option>
                              </select>
                            </label>
                          </div>

                          <label className="bc-a2a-field">
                            <span>公开合作诉求摘要（将发给对方守门助手）</span>
                            <textarea
                              rows={2}
                              className="bc-field-textarea"
                              data-testid="profile-a2a-public-brief-input"
                              placeholder="简述需要交付的业务模块、技术栈期望与验收目标…"
                              value={profileNegBrief}
                              onChange={(e) =>
                                setProfileNegBrief(e.target.value)
                              }
                            />
                          </label>

                          <div className="bc-a2a-form-grid">
                            <label className="bc-a2a-field">
                              <span>币种</span>
                              <select
                                className="bc-field-select"
                                value={profileNegCurrency}
                                onChange={(e) =>
                                  setProfileNegCurrency(e.target.value)
                                }
                              >
                                <option value="CNY">CNY ¥</option>
                                <option value="USD">USD $</option>
                              </select>
                            </label>
                            <label className="bc-a2a-field">
                              <span>公开初始报价</span>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                className="bc-field-input"
                                data-testid="profile-a2a-initial-offer-input"
                                placeholder="如 120000"
                                value={profileNegInitialMajor}
                                onChange={(e) =>
                                  setProfileNegInitialMajor(e.target.value)
                                }
                              />
                            </label>
                            <label className="bc-a2a-field">
                              <span>🔒 我方最高预算底牌（绝不外发）</span>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                className="bc-field-input"
                                data-testid="profile-a2a-private-ceiling-input"
                                placeholder="如 160000（私域隔离）"
                                value={profileNegCeilingMajor}
                                onChange={(e) =>
                                  setProfileNegCeilingMajor(e.target.value)
                                }
                              />
                            </label>
                            <label className="bc-a2a-field">
                              <span>期望工期（天）</span>
                              <input
                                type="number"
                                min={1}
                                max={365}
                                className="bc-field-input"
                                value={profileNegDays}
                                onChange={(e) =>
                                  setProfileNegDays(e.target.value)
                                }
                              />
                            </label>
                          </div>

                          <label className="bc-a2a-field">
                            <span>🔒 仅我方代理助手可见的谈判禁区备忘（选填，出站拦截）</span>
                            <input
                              type="text"
                              className="bc-field-input"
                              data-testid="profile-a2a-private-notes-input"
                              placeholder="如：内部审批红线不超过 16 万，必须含私有化部署文档"
                              value={profileNegPrivateNotes}
                              onChange={(e) =>
                                setProfileNegPrivateNotes(e.target.value)
                              }
                            />
                          </label>

                          <div className="bc-a2a-actions-row">
                            <button
                              type="button"
                              className="bc-btn sm primary"
                              data-testid="profile-start-a2a-negotiation-btn"
                              disabled={
                                startingProfileNeg ||
                                profileNegBrief.trim().length === 0 ||
                                Boolean(
                                  isBlockedByMe ?? profileDetail.blocked_by_me,
                                )
                              }
                              onClick={() => {
                                if (
                                  startingProfileNeg ||
                                  profileNegBrief.trim().length === 0 ||
                                  Boolean(
                                    isBlockedByMe ??
                                      profileDetail.blocked_by_me,
                                  )
                                ) {
                                  return;
                                }
                                const eligibleDelegates = availableBots.filter(
                                  (b) =>
                                    isBotUsableByOwner(b, me.handle) &&
                                    !sameHandleCI(b.handle, actor.handle) &&
                                    !sameHandleCI(
                                      b.handle,
                                      profileTargetCardBotHandle,
                                    ),
                                );
                                const matchedDelegate =
                                  profileNegDelegateBot !== ""
                                    ? eligibleDelegates.find((b) =>
                                        sameHandleCI(
                                          b.handle,
                                          profileNegDelegateBot,
                                        ),
                                      )
                                    : undefined;
                                if (
                                  profileNegDelegateBot !== "" &&
                                  !matchedDelegate
                                ) {
                                  setProfileNegDelegateBot("");
                                  onNotifyToast?.(
                                    "先前选中的代理助手已不可用，请重新确认代理助手后再启动接洽",
                                  );
                                  return;
                                }
                                const parseExactMajorToSafeMinor = (
                                  raw: string,
                                ): number | null | "invalid" => {
                                  const t = raw.trim();
                                  if (!t) return null;
                                  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t);
                                  if (!m) return "invalid";
                                  const whole = BigInt(m[1] ?? "0");
                                  const frac = BigInt(
                                    ((m[2] ?? "") + "00").slice(0, 2),
                                  );
                                  const totalMinor = whole * 100n + frac;
                                  if (
                                    totalMinor >
                                    BigInt(Number.MAX_SAFE_INTEGER)
                                  ) {
                                    return "invalid";
                                  }
                                  return Number(totalMinor);
                                };
                                const initialMinor = parseExactMajorToSafeMinor(
                                  profileNegInitialMajor,
                                );
                                const ceilingMinor = parseExactMajorToSafeMinor(
                                  profileNegCeilingMajor,
                                );
                                if (
                                  initialMinor === "invalid" ||
                                  ceilingMinor === "invalid"
                                ) {
                                  onNotifyToast?.(
                                    "请输入有效的非负金额（最多两位小数）",
                                  );
                                  return;
                                }
                                if (
                                  initialMinor !== null &&
                                  ceilingMinor !== null &&
                                  initialMinor > ceilingMinor
                                ) {
                                  onNotifyToast?.(
                                    "公开初始报价不应高于我方最高预算底牌",
                                  );
                                  return;
                                }
                                const parsedDays = Math.max(
                                  1,
                                  Math.min(
                                    365,
                                    Number.parseInt(profileNegDays, 10) || 21,
                                  ),
                                );
                                const reqSeq = ++profileNegSeqRef.current;
                                const originOwner = activeOwnerHandleRef.current;
                                const originProfile =
                                  activeProfileHandleRef.current;
                                setStartingProfileNeg(true);
                                void platformApi
                                  .startA2ANegotiation({
                                    ...(matchedDelegate
                                      ? {
                                          delegate_bot_handle:
                                            matchedDelegate.handle,
                                        }
                                      : {}),
                                    ...(actor.kind === "bot"
                                      ? {
                                          target_bot_handle: actor.handle,
                                          ...(actor.owner_handle
                                            ? {
                                                target_host_handle:
                                                  actor.owner_handle,
                                              }
                                            : {}),
                                        }
                                      : { target_host_handle: actor.handle }),
                                    topic_title:
                                      profileNegTopic.trim() ||
                                      `与 ${actor.display_name} 的合作接洽`,
                                    public_brief: profileNegBrief.trim(),
                                    ...(initialMinor !== null
                                      ? {
                                          public_initial_budget: {
                                            amount_minor: initialMinor,
                                            currency: profileNegCurrency,
                                          },
                                        }
                                      : {}),
                                    ...(ceilingMinor !== null
                                      ? {
                                          private_max_budget_ceiling: {
                                            amount_minor: ceilingMinor,
                                            currency: profileNegCurrency,
                                          },
                                        }
                                      : {}),
                                    ...(profileNegPrivateNotes.trim()
                                      ? {
                                          private_non_disclosable_notes:
                                            profileNegPrivateNotes.trim(),
                                        }
                                      : {}),
                                    target_delivery_days: parsedDays,
                                    max_turns: profileNegMaxTurns,
                                    auto_run_to_conclusion: true,
                                  })
                                  .then((res) => {
                                    if (
                                      !mountedRef.current ||
                                      profileNegSeqRef.current !== reqSeq ||
                                      activeOwnerHandleRef.current !==
                                        originOwner ||
                                      activeProfileHandleRef.current !==
                                        originProfile
                                    ) {
                                      return;
                                    }
                                    setProfileNegSession(res.session);
                                    onA2AChanged?.();
                                    onNotifyToast?.(
                                      `🤖 双边助手已完成 ${String(res.session.turns_used)} 轮自动接洽并生成结论卡（底牌零外泄）`,
                                    );
                                  })
                                  .catch((err) => {
                                    if (
                                      !mountedRef.current ||
                                      profileNegSeqRef.current !== reqSeq ||
                                      activeOwnerHandleRef.current !==
                                        originOwner ||
                                      activeProfileHandleRef.current !==
                                        originProfile
                                    ) {
                                      return;
                                    }
                                    onNotifyToast?.(
                                      err instanceof Error
                                        ? err.message
                                        : "发起双边 Agent 自动接洽失败",
                                    );
                                  })
                                  .finally(() => {
                                    if (
                                      mountedRef.current &&
                                      profileNegSeqRef.current === reqSeq
                                    ) {
                                      setStartingProfileNeg(false);
                                    }
                                  });
                              }}
                            >
                              <span>
                                {startingProfileNeg
                                  ? "双边助手博弈中…"
                                  : "🚀 启动双边 Agent 自动接洽"}
                              </span>
                            </button>
                          </div>

                          {profileNegSession ? (
                            <div
                              className="bc-a2a-offer-box"
                              data-testid="profile-a2a-negotiation-result"
                            >
                              <div className="bc-a2a-meta-pills">
                                <span className="bc-a2a-badge bc-a2a-badge--protocol">
                                  🔒 底牌防泄密网关已生效
                                </span>
                                <span className="bc-a2a-badge">
                                  {String(profileNegSession.turns_used)}/
                                  {String(profileNegSession.max_turns)} 轮 ·{" "}
                                  {profileNegSession.terminal_outcome ??
                                    profileNegSession.state}
                                </span>
                              </div>
                              {profileNegSession.my_conclusion_card ? (
                                <div>
                                  <strong>结论卡：</strong>
                                  {
                                    profileNegSession.my_conclusion_card
                                      .summary_zh
                                  }
                                </div>
                              ) : null}
                              {profileNegSession.turns.map((t) => (
                                <div
                                  key={t.turn_id}
                                  className={`bc-a2a-turn-item ${
                                    t.sender_side === "gatekeeper"
                                      ? "bc-a2a-turn-item--gatekeeper"
                                      : ""
                                  }`}
                                >
                                  <strong>
                                    #{String(t.seq)} {t.sender_bot_display_name}：
                                  </strong>
                                  <span>{t.public_message}</span>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  ) : null}

                  {onToggleBlock ? (
                    <button
                      type="button"
                      className={`bc-btn sm ${
                        (isBlockedByMe ?? profileDetail.blocked_by_me)
                          ? "amber"
                          : "ghost"
                      }`}
                      data-testid="profile-block-toggle-btn"
                      disabled={blockingBusy}
                      style={{ width: "100%" }}
                      onClick={() => {
                        if (blockingBusy) return;
                        const currentlyBlocked = Boolean(
                          isBlockedByMe ?? profileDetail.blocked_by_me,
                        );
                        const originEpoch = ownerEpochSeqRef.current;
                        const originProfile = activeProfileHandleRef.current;
                        setBlockingBusy(true);
                        void Promise.resolve(
                          onToggleBlock(actor.handle, currentlyBlocked),
                        ).finally(() => {
                          if (
                            mountedRef.current &&
                            ownerEpochSeqRef.current === originEpoch &&
                            activeProfileHandleRef.current === originProfile
                          ) {
                            setBlockingBusy(false);
                          }
                        });
                      }}
                    >
                      <OctagonX size={13} />
                      <span>
                        {blockingBusy
                          ? "处理中…"
                          : (isBlockedByMe ?? profileDetail.blocked_by_me)
                            ? "解除拉黑"
                            : "拉黑屏蔽"}
                      </span>
                    </button>
                  ) : null}

                  {actor.kind === "bot" &&
                  actor.owner_handle === me.handle &&
                  onDeleteBot ? (
                    <button
                      type="button"
                      className="bc-btn sm danger"
                      data-testid={`drawer-delete-bot-btn-${actor.handle}`}
                      disabled={deletingOwnBot}
                      style={{ width: "100%" }}
                      onClick={() => {
                        if (deletingOwnBot) return;
                        const originEpoch = ownerEpochSeqRef.current;
                        const originProfile = activeProfileHandleRef.current;
                        setDeletingOwnBot(true);
                        void Promise.resolve(onDeleteBot(actor.handle)).finally(
                          () => {
                            if (
                              mountedRef.current &&
                              ownerEpochSeqRef.current === originEpoch &&
                              activeProfileHandleRef.current === originProfile
                            ) {
                              setDeletingOwnBot(false);
                            }
                          },
                        );
                      }}
                    >
                      <Trash2 size={13} />
                      <span>{deletingOwnBot ? "删除中…" : "删除自定义助理"}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Own Profile Gatekeeper Controls */}
              {me && actor.handle === me.handle && onUpdateMyGatekeeper ? (
                <div className="bc-profile-gatekeeper-card own">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <div className="bc-profile-gk-title">
                      🛡️ 陌生人咨询先由 AI 助理迎宾初筛
                    </div>
                    <button
                      type="button"
                      className={`bc-btn sm ${
                        profileDetail.gatekeeper?.enabled ||
                        actor.gatekeeper?.enabled
                          ? "success"
                          : ""
                      }`}
                      data-testid="toggle-my-gatekeeper-btn"
                      disabled={savingGk}
                      onClick={() => {
                        if (savingGk) return;
                        const currentlyEnabled = Boolean(
                          profileDetail.gatekeeper?.enabled ||
                            actor.gatekeeper?.enabled,
                        );
                        const matchedGkBot =
                          gkBotHandle !== ""
                            ? availableBots.find(
                                (b) =>
                                  isBotUsableByOwner(b, me.handle) &&
                                  sameHandleCI(b.handle, gkBotHandle),
                              )
                            : undefined;
                        if (!currentlyEnabled && gkBotHandle !== "" && !matchedGkBot) {
                          setGkBotHandle("");
                          onNotifyToast?.(
                            "先前配置的迎宾初筛助理已不可用，请重新选择初筛助理",
                          );
                          return;
                        }
                        const originEpoch = ownerEpochSeqRef.current;
                        const originProfile = activeProfileHandleRef.current;
                        setSavingGk(true);
                        void onUpdateMyGatekeeper({
                          enabled: !currentlyEnabled,
                          ...(matchedGkBot
                            ? { bot_handle: matchedGkBot.handle }
                            : gkBotHandle !== ""
                              ? { bot_handle: null }
                              : {}),
                          welcome_tip:
                            gkWelcomeTip.trim() ||
                            `您好！请先告诉我的 AI 助理您的来意和需求，合适的话我会第一时间本人来聊～`,
                          rules: gkRules.trim(),
                        }).finally(() => {
                          if (
                            mountedRef.current &&
                            ownerEpochSeqRef.current === originEpoch &&
                            activeProfileHandleRef.current === originProfile
                          ) {
                            setSavingGk(false);
                          }
                        });
                      }}
                    >
                      {profileDetail.gatekeeper?.enabled ||
                      actor.gatekeeper?.enabled
                        ? "已开启 ✓"
                        : "点击开启"}
                    </button>
                  </div>

                  {profileDetail.gatekeeper?.enabled ||
                  actor.gatekeeper?.enabled ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                      <select
                        className="bc-field-select"
                        value={
                          availableBots.find(
                            (b) =>
                              isBotUsableByOwner(b, me.handle) &&
                              sameHandleCI(b.handle, gkBotHandle),
                          )?.handle ?? ""
                        }
                        onChange={(e) => setGkBotHandle(e.target.value)}
                      >
                        <option value="">自动使用我的默认初筛助理</option>
                        {availableBots
                          .filter((b) => isBotUsableByOwner(b, me.handle))
                          .map((b) => (
                            <option key={b.handle} value={b.handle}>
                              {b.avatar_emoji} {b.display_name} (@{b.handle})
                            </option>
                          ))}
                      </select>
                      <textarea
                        className="bc-field-textarea"
                        rows={2}
                        placeholder="迎宾开场白（例如：咨询合作请先说明时间、事项和预算）"
                        value={gkWelcomeTip}
                        onChange={(e) => setGkWelcomeTip(e.target.value)}
                      />
                      <textarea
                        className="bc-field-textarea"
                        rows={2}
                        placeholder="筛掉什么类型的咨询（例如：广告推销、不符预算请礼貌婉拒）"
                        value={gkRules}
                        onChange={(e) => setGkRules(e.target.value)}
                      />
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        disabled={savingGk}
                        onClick={() => {
                          if (savingGk) return;
                          const matchedGkBot =
                            gkBotHandle !== ""
                              ? availableBots.find(
                                  (b) =>
                                    isBotUsableByOwner(b, me.handle) &&
                                    sameHandleCI(b.handle, gkBotHandle),
                                )
                              : undefined;
                          if (gkBotHandle !== "" && !matchedGkBot) {
                            setGkBotHandle("");
                            onNotifyToast?.(
                              "先前选中的迎宾初筛助理已不可用，请重新选择后再保存",
                            );
                            return;
                          }
                          const originEpoch = ownerEpochSeqRef.current;
                          const originProfile = activeProfileHandleRef.current;
                          setSavingGk(true);
                          void onUpdateMyGatekeeper({
                            enabled: true,
                            bot_handle: matchedGkBot?.handle ?? null,
                            welcome_tip: gkWelcomeTip.trim(),
                            rules: gkRules.trim(),
                          }).finally(() => {
                            if (
                              mountedRef.current &&
                              ownerEpochSeqRef.current === originEpoch &&
                              activeProfileHandleRef.current === originProfile
                            ) {
                              setSavingGk(false);
                            }
                          });
                        }}
                      >
                        {savingGk ? "保存中..." : "保存迎宾规则"}
                      </button>
                    </div>
                  ) : (
                    <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                      开启后，陌生人访问你的主页会先看到「👋 找 TA 的助理先聊聊」，只把对口的人转给你本人。
                    </div>
                  )}
                </div>
              ) : null}

              {/* V54 Pillar 2 & 5: Standard Machine-Readable Agent Card & Ed25519 AgentPassport Panel */}
              {actor.kind === "bot" || Boolean(profileTargetCardBotHandle) ? (
                <section
                  className="bc-a2a-panel"
                  data-testid="profile-agent-card-panel"
                >
                  <div className="bc-a2a-panel-head">
                    <div>
                      <div className="bc-a2a-title-row">
                        <KeyRound size={14} />
                        <span>🪪 标准机器可读 Agent Card 协议名片</span>
                        {profileAgentCard ? (
                          <span className="bc-a2a-badge bc-a2a-badge--protocol">
                            A2A v{profileAgentCard.protocolVersion}
                          </span>
                        ) : null}
                        {profileAgentCard ? (
                          <span
                            className={`bc-a2a-badge ${
                              profileAgentCard.onlineState === "online"
                                ? "bc-a2a-badge--online"
                                : ""
                            }`}
                          >
                            {profileAgentCard.onlineState} · SLA ≤{" "}
                            {String(profileAgentCard.responseSlaSeconds)}s
                          </span>
                        ) : null}
                      </div>
                      <div className="bc-a2a-sub">
                        {profileAgentCardLoading
                          ? "正在解析 /.well-known 与 Bot Agent Card 能力清单…"
                          : profileAgentCard
                            ? `鉴权协议：${profileAgentCard.authentication.schemes.join(" / ")} · 指纹 #${profileAgentCard.cardSha256.slice(0, 12)}`
                            : "兼容开放 A2A JSON-RPC 2.0 / SSE 任务流与 Ed25519-AgentPassport 跨实例验签"}
                      </div>
                    </div>
                  </div>

                  {profileAgentCard ? (
                    <>
                      <div className="bc-a2a-meta-pills">
                        {profileAgentCard.capabilities.streaming ? (
                          <span className="bc-a2a-badge">SSE Streaming</span>
                        ) : null}
                        {profileAgentCard.capabilities.bilateralNegotiation ? (
                          <span className="bc-a2a-badge">Bilateral A2A</span>
                        ) : null}
                        {profileAgentCard.capabilities.reverseMcpTools ? (
                          <span className="bc-a2a-badge">Reverse MCP</span>
                        ) : null}
                        {profileAgentCard.capabilities.multiHopDag ? (
                          <span className="bc-a2a-badge">Multi-Hop DAG</span>
                        ) : null}
                        {profileAgentCard.authentication.schemes.includes(
                          "Ed25519-AgentPassport",
                        ) ? (
                          <span className="bc-a2a-badge bc-a2a-badge--matched">
                            Ed25519-AgentPassport
                          </span>
                        ) : null}
                      </div>

                      {profileAgentCard.skills.length > 0 ? (
                        <div className="bc-a2a-skill-grid">
                          {profileAgentCard.skills.map((skill) => (
                            <div key={skill.id} className="bc-a2a-skill-card">
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <strong>{skill.name}</strong>
                                <span className="bc-a2a-badge bc-a2a-badge--protocol">
                                  {skill.requiredPermissionProfile} ·{" "}
                                  {skill.billingMode}
                                </span>
                              </div>
                              <div style={{ color: "var(--text-secondary)" }}>
                                {skill.description}
                              </div>
                              {skill.tags.length > 0 ? (
                                <div className="bc-a2a-meta-pills">
                                  {skill.tags.map((tag) => (
                                    <code key={tag} className="bc-inline-code">
                                      {tag}
                                    </code>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </>
                  ) : null}

                  <div className="bc-a2a-endpoint-box">
                    <code style={{ wordBreak: "break-all" }}>
                      {profileTargetCardBotHandle
                        ? `/v1/a2a/bots/${encodeURIComponent(profileTargetCardBotHandle)}/agent-card.json`
                        : "/.well-known/agent.json"}
                    </code>
                    <div className="bc-a2a-meta-pills">
                      {profileTargetCardBotHandle ? (
                        <button
                          type="button"
                          className="bc-btn sm"
                          data-testid="copy-bot-agent-card-url-btn"
                          onClick={() => {
                            const originEpoch = ownerEpochSeqRef.current;
                            const originOwner = activeOwnerHandleRef.current;
                            const originProfile = activeProfileHandleRef.current;
                            const originBot = profileTargetCardBotHandle;
                            const isCopyCurrent = (): boolean =>
                              mountedRef.current &&
                              ownerEpochSeqRef.current === originEpoch &&
                              activeOwnerHandleRef.current === originOwner &&
                              activeProfileHandleRef.current === originProfile &&
                              activeTargetCardBotRef.current === originBot;
                            const relPath = `/v1/a2a/bots/${encodeURIComponent(originBot)}/agent-card.json`;
                            const fullUrl =
                              typeof window !== "undefined"
                                ? `${window.location.origin}${relPath}`
                                : relPath;
                            void copyDrawerTextWithFallback(
                              fullUrl,
                              isCopyCurrent,
                            ).then((ok) => {
                              if (!isCopyCurrent()) return;
                              onNotifyToast?.(
                                ok
                                  ? "📋 已复制该助手的标准 Agent Card 发现地址"
                                  : `Agent Card 路径：${relPath}`,
                              );
                            });
                          }}
                        >
                          <Copy size={12} />
                          <span>复制 Bot Card 地址</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid="copy-well-known-agent-url-btn"
                        onClick={() => {
                          const originEpoch = ownerEpochSeqRef.current;
                          const originOwner = activeOwnerHandleRef.current;
                          const originProfile = activeProfileHandleRef.current;
                          const isCopyCurrent = (): boolean =>
                            mountedRef.current &&
                            ownerEpochSeqRef.current === originEpoch &&
                            activeOwnerHandleRef.current === originOwner &&
                            activeProfileHandleRef.current === originProfile;
                          const relPath = "/.well-known/agent.json";
                          const fullUrl =
                            typeof window !== "undefined"
                              ? `${window.location.origin}${relPath}`
                              : relPath;
                          void copyDrawerTextWithFallback(
                            fullUrl,
                            isCopyCurrent,
                          ).then((ok) => {
                            if (!isCopyCurrent()) return;
                            onNotifyToast?.(
                              ok
                                ? "📋 已复制平台级 /.well-known/agent.json 地址"
                                : `网关发现路径：${relPath}`,
                            );
                          });
                        }}
                      >
                        <Copy size={12} />
                        <span>/.well-known</span>
                      </button>
                    </div>
                  </div>

                  {me &&
                  profileTargetCardBotHandle &&
                  profileHandleKey &&
                  (actor.handle === me.handle ||
                    actor.owner_handle === me.handle) ? (
                    <div className="bc-a2a-actions-row">
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="issue-agent-passport-btn"
                        disabled={passportBusy}
                        onClick={() => {
                          if (passportBusy) return;
                          const originEpoch = ownerEpochSeqRef.current;
                          const originOwner = me.handle;
                          const originProfile = profileHandleKey;
                          const originBot = profileTargetCardBotHandle;
                          const opSeq = ++passportOpSeqRef.current;
                          const isPassportOpCurrent = (): boolean =>
                            mountedRef.current &&
                            ownerEpochSeqRef.current === originEpoch &&
                            passportOpSeqRef.current === opSeq &&
                            activeOwnerHandleRef.current === originOwner &&
                            activeProfileHandleRef.current === originProfile &&
                            activeTargetCardBotRef.current === originBot;
                          setPassportBusy(true);
                          void platformApi
                            .issueAgentPassport({
                              bot_handle: originBot,
                              include_obo_grant: true,
                            })
                            .then((res) => {
                              if (!isPassportOpCurrent()) {
                                return;
                              }
                              setIssuedPassportEntry({
                                ownerEpoch: originEpoch,
                                ownerHandle: originOwner,
                                profileHandle: originProfile,
                                botHandle: originBot,
                                passport: res,
                              });
                              onNotifyToast?.(
                                `🪪 已签发短期 Ed25519 Agent Passport（kid: ${res.kid}）`,
                              );
                            })
                            .catch((err) => {
                              if (!isPassportOpCurrent()) {
                                return;
                              }
                              onNotifyToast?.(
                                err instanceof Error
                                  ? err.message
                                  : "签发 Ed25519 Agent Passport 失败",
                              );
                            })
                            .finally(() => {
                              if (
                                mountedRef.current &&
                                passportOpSeqRef.current === opSeq
                              ) {
                                setPassportBusy(false);
                              }
                            });
                        }}
                      >
                        <span>
                          {passportBusy
                            ? "签发中…"
                            : "🪪 签发 Ed25519 联邦护照"}
                        </span>
                      </button>
                      {activeIssuedPassportEntry ? (
                        <>
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            onClick={() => {
                              const originEpoch = ownerEpochSeqRef.current;
                              const originOwner =
                                activeIssuedPassportEntry.ownerHandle;
                              const originProfile =
                                activeIssuedPassportEntry.profileHandle;
                              const originBot =
                                activeIssuedPassportEntry.botHandle;
                              const targetJti =
                                activeIssuedPassportEntry.passport.claims.jti;
                              const jwsToCopy =
                                activeIssuedPassportEntry.passport.passport_jws;
                              const isPassportCopyCurrent = (): boolean =>
                                mountedRef.current &&
                                ownerEpochSeqRef.current === originEpoch &&
                                activeOwnerHandleRef.current === originOwner &&
                                activeProfileHandleRef.current ===
                                  originProfile &&
                                activeTargetCardBotRef.current === originBot &&
                                activeIssuedPassportJtiRef.current === targetJti;
                              void copyDrawerTextWithFallback(
                                jwsToCopy,
                                isPassportCopyCurrent,
                              ).then((ok) => {
                                if (!isPassportCopyCurrent()) return;
                                onNotifyToast?.(
                                  ok
                                    ? "📋 已复制 Ed25519 Agent Passport JWS"
                                    : "复制受限，请在控制台查看",
                                );
                              });
                            }}
                          >
                            <span>
                              复制 JWS (epoch #
                              {String(
                                activeIssuedPassportEntry.passport.claims
                                  .revocation_epoch,
                              )}
                              )
                            </span>
                          </button>
                          <button
                            type="button"
                            className="bc-btn sm ghost"
                            data-testid="revoke-agent-passport-btn"
                            disabled={passportBusy}
                            onClick={() => {
                              if (passportBusy || !activeIssuedPassportEntry) {
                                return;
                              }
                              const originEpoch =
                                activeIssuedPassportEntry.ownerEpoch;
                              const originOwner =
                                activeIssuedPassportEntry.ownerHandle;
                              const originProfile =
                                activeIssuedPassportEntry.profileHandle;
                              const originBot =
                                activeIssuedPassportEntry.botHandle;
                              const targetJti =
                                activeIssuedPassportEntry.passport.claims.jti;
                              const opSeq = ++passportOpSeqRef.current;
                              const isRevokeOpCurrent = (): boolean =>
                                mountedRef.current &&
                                ownerEpochSeqRef.current === originEpoch &&
                                passportOpSeqRef.current === opSeq &&
                                activeOwnerHandleRef.current === originOwner &&
                                activeProfileHandleRef.current ===
                                  originProfile &&
                                activeTargetCardBotRef.current === originBot;
                              setPassportBusy(true);
                              void platformApi
                                .revokeAgentPassport({
                                  jti: targetJti,
                                  bot_handle: originBot,
                                  bump_owner_epoch: true,
                                })
                                .then((res) => {
                                  if (!isRevokeOpCurrent()) {
                                    return;
                                  }
                                  setIssuedPassportEntry((prev) =>
                                    prev &&
                                    prev.passport.claims.jti === targetJti
                                      ? null
                                      : prev,
                                  );
                                  onNotifyToast?.(
                                    `🚫 已吊销护照并递增吊销纪元至 #${String(res.revocation_epoch)}`,
                                  );
                                })
                                .catch((err) => {
                                  if (!isRevokeOpCurrent()) {
                                    return;
                                  }
                                  onNotifyToast?.(
                                    err instanceof Error
                                      ? err.message
                                      : "吊销护照失败",
                                  );
                                })
                                .finally(() => {
                                  if (
                                    mountedRef.current &&
                                    passportOpSeqRef.current === opSeq
                                  ) {
                                    setPassportBusy(false);
                                  }
                                });
                            }}
                          >
                            <span>吊销护照</span>
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* Bot Engine & Slash Commands */}
              {actor.kind === "bot" && profileDetail.bot_runtime_status ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: "var(--bg-elevated)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: "12.5px", fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Cpu size={14} color="var(--accent-sky)" />
                      <span>实时引擎状态</span>
                    </span>
                    <span
                      className={`bc-task-status-badge ${
                        profileDetail.bot_runtime_status.state === "available" ||
                        profileDetail.bot_runtime_status.state === "cloud_ready"
                          ? "delivered"
                          : profileDetail.bot_runtime_status.state === "needs_login"
                            ? "waiting_approval"
                            : "queued"
                      }`}
                    >
                      {profileDetail.bot_runtime_status.state}
                    </span>
                  </div>
                  <div style={{ fontSize: "12.5px", color: "var(--text-secondary)" }}>
                    {profileDetail.bot_runtime_status.summary}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="bc-btn sm"
                      data-testid="test-bot-btn"
                      disabled={testingBot}
                      onClick={() => {
                        if (testingBot) return;
                        setTestingBot(true);
                        void onTestBot(actor.handle)
                          .then((res) => setBotTestResult(res))
                          .finally(() => setTestingBot(false));
                      }}
                    >
                      <Stethoscope size={13} />
                      <span>{testingBot ? "自检中..." : "🩺 连通自检"}</span>
                    </button>
                  </div>
                  {botTestResult ? (
                    <div
                      className={`bc-self-test-banner ${botTestResult.ok ? "ok" : "err"}`}
                      data-testid="bot-test-result"
                    >
                      <div className="bc-self-test-title">
                        {botTestResult.ok ? "✅ 连通自检通过" : "⚠️ 连通自检未就绪"}
                        {botTestResult.latency_ms > 0
                          ? ` · ${String(botTestResult.latency_ms)} ms`
                          : ""}
                      </div>
                      <div className="bc-self-test-summary">{botTestResult.summary}</div>
                      {botTestResult.action_hint ? (
                        <div className="bc-self-test-hint">
                          建议：{botTestResult.action_hint}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {actor.slash_commands.length > 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                      <div style={{ fontSize: "11.5px", color: "var(--text-muted)", fontWeight: 600 }}>
                        支持的快捷指令（点击发私信使用）
                      </div>
                      {actor.slash_commands.map((spec) => (
                        <button
                          key={spec.cmd}
                          type="button"
                          className="bc-btn sm"
                          style={{
                            justifyContent: "flex-start",
                            textAlign: "left",
                            whiteSpace: "normal",
                            flexShrink: 1,
                          }}
                          onClick={() => onInsertBotCommand(actor.handle, spec.cmd)}
                        >
                          <code className="bc-inline-code">{spec.cmd}</code>
                          <span style={{ fontSize: "12px", fontWeight: 400, color: "var(--text-secondary)" }}>
                            {spec.desc}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Recent Public Posts */}
              <div>
                <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", marginBottom: 8 }}>
                  近期发布的动态（{String(profileDetail.recent_posts.length)}）
                </div>
                {profileDetail.recent_posts.length === 0 ? (
                  <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                    暂无公开动态
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {profileDetail.recent_posts.slice(0, 5).map((p) => (
                      <div
                        key={p.post_id}
                        style={{
                          padding: 10,
                          borderRadius: 11,
                          background: "var(--bg-elevated)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: "13px", marginBottom: 4 }}>
                          {stripMarkdownToPlainText(p.title) || "广场动态"}
                        </div>
                        <div style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                          {(() => {
                            const plain = stripMarkdownToPlainText(p.body);
                            return plain.length > 120
                              ? `${plain.slice(0, 120)}…`
                              : plain;
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    );
  }

  // ─── Group / Channel Info Drawer Mode ───────────────────────────────────
  if (state.kind === "group" && groupThread) {
    return (
      <aside className="bc-drawer" data-testid="inspector-drawer">
        <div className="bc-drawer-header">
          <span>{groupThread.thread_kind === "channel" ? "频道资料" : "协作群资料"}</span>
          <button type="button" className="bc-hover-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="bc-drawer-body">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 8 }}>
            <Avatar
              hue={groupThread.avatar_hue}
              emoji={groupThread.avatar_emoji}
              label={groupThread.title}
              size={64}
              kind={groupThread.thread_kind}
            />
            <div style={{ fontSize: "17px", fontWeight: 800 }}>{groupThread.title}</div>
            <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
              {groupThread.subtitle}
            </div>
            {groupThread.description ? (
              <div style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                {groupThread.description}
              </div>
            ) : null}
            {groupThread.workspace_label ? (
              <span className="bc-tag-chip">🗂 {groupThread.workspace_label}</span>
            ) : null}
            {groupThread.source_project_dir ? (
              <span
                className="bc-tag-chip"
                title={groupThread.source_project_dir}
                style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}
              >
                📁 {groupThread.source_project_dir}
              </span>
            ) : null}
          </div>

          {groupThread.thread_kind === "group" &&
          (groupThread.members.some((m) => m.kind === "bot") ||
            groupThread.shared_bot_policy === "group_draft_owner_approve") ? (
            <div
              data-testid="shared-bot-policy-banner"
              style={{
                padding: "9px 11px",
                borderRadius: 11,
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-strong)",
                fontSize: "12px",
                lineHeight: 1.5,
                color: "var(--text-secondary)",
              }}
            >
              🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人
              {groupThread.authority_owner_handle
                ? ` @${groupThread.authority_owner_handle} `
                : ""}
              拍板
            </div>
          ) : null}

          {groupThread.thread_kind === "group" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                className="bc-btn primary"
                onClick={() => onOpenInviteModal(groupThread.thread_id)}
              >
                <UserPlus size={15} />
                <span>邀请新队友或 Bot 进群</span>
              </button>
              <button
                type="button"
                className="bc-btn"
                onClick={() => onOpenBindProjectDirModal(groupThread)}
              >
                <FolderGit2 size={15} />
                <span>
                  {groupThread.source_project_dir
                    ? "修改 / 解除绑定本机项目目录"
                    : "绑定本机项目目录"}
                </span>
              </button>
            </div>
          ) : null}

          <div>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-muted)", marginBottom: 8 }}>
              成员列表（{String(groupThread.members.length)}）
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {groupThread.members.map((member) => (
                <button
                  key={member.handle}
                  type="button"
                  className="bc-account-option"
                  onClick={() => onOpenProfile(member.handle)}
                >
                  <Avatar
                    hue={member.avatar_hue}
                    emoji={member.avatar_emoji}
                    label={member.display_name}
                    size={34}
                    kind={member.kind}
                    onlineState={member.online_state}
                    villager={minimalistMode ? null : member.villager}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "13px", fontWeight: 600 }}>
                      {member.display_name}
                    </div>
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                      @{member.handle} · {member.role}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // ─── Workspace Task / Diff / Artifact Inspector Mode ────────────────────
  const activeHistoricalSnapshot =
    task && previewRevision !== null && previewRevision !== task.revision
      ? (versionSnapshots.find((s) => s.revision === previewRevision) ?? null)
      : null;
  const displayedRevision = activeHistoricalSnapshot?.revision ?? task?.revision ?? 1;
  const canSelectVersion = Boolean(
    task && (task.revision > 1 || versionSnapshots.length > 1),
  );
  const displayedArtifacts =
    activeHistoricalSnapshot?.artifacts ?? task?.artifacts ?? [];
  const activeArtifact =
    displayedArtifacts[selectedArtifactIdx] ?? displayedArtifacts[0] ?? null;
  const applyMeta = task ? applyStatusMeta(task.apply_status) : null;
  const isDiskApplyApproval = Boolean(
    task?.source_project_dir &&
      (task.apply_status === "pending_apply" || task.apply_status === "conflict"),
  );
  const isBlockedNonOwnerApproval = Boolean(
    task?.authority_owner_handle &&
      me &&
      task.authority_owner_handle.toLowerCase() !== me.handle.toLowerCase(),
  );

  const variants = activeHistoricalSnapshot
    ? (activeHistoricalSnapshot.variant_candidates ?? [])
    : (task?.variant_candidates ?? []);
  const hasTwoVariants = variants.length >= 2;
  const effectiveSelectedVariantId = activeHistoricalSnapshot
    ? (activeHistoricalSnapshot.selected_variant_id ?? null)
    : (task?.selected_variant_id ?? null);
  const effectivePreviewVariantId = activeHistoricalSnapshot
    ? historyPreviewVariantId
    : previewVariantId;
  const activeVariantId =
    effectivePreviewVariantId ??
    effectiveSelectedVariantId ??
    variants[0]?.variant_id ??
    null;
  const activeVariant =
    variants.find((v) => v.variant_id === activeVariantId) ?? variants[0] ?? null;
  const isActiveVariantAdopted = Boolean(
    !activeHistoricalSnapshot &&
      task &&
      activeVariant &&
      task.selected_variant_id === activeVariant.variant_id &&
      task.status === "accepted",
  );
  // Previewing a candidate (isolated between historical snapshot and live task) shows its draft on the paper.
  const paperDoc =
    hasTwoVariants &&
    activeVariant &&
    (effectivePreviewVariantId || effectiveSelectedVariantId || !activeArtifact)
      ? {
          filename: activeVariant.filename,
          language: activeVariant.language,
          content: activeVariant.content,
          unifiedDiff:
            activeArtifact && activeArtifact.filename === activeVariant.filename
              ? activeArtifact.unified_diff
              : undefined,
        }
      : activeArtifact
        ? {
            filename: activeArtifact.filename,
            language: activeArtifact.language,
            content: activeArtifact.content,
            unifiedDiff: activeArtifact.unified_diff,
          }
        : null;
  const previousArtifactContent = (() => {
    if (!paperDoc || !task) return null;
    if (displayedRevision > 1) {
      const priorSnap = versionSnapshots.find(
        (s) => s.revision === displayedRevision - 1,
      );
      if (priorSnap && priorSnap.artifacts.length > 0) {
        const matchInPrior = priorSnap.artifacts.find(
          (a) => a.filename === paperDoc.filename,
        );
        if (matchInPrior) return matchInPrior.content;
        return priorSnap.artifacts[0]?.content ?? null;
      }
    }
    if (
      !activeHistoricalSnapshot &&
      task.previous_artifacts &&
      task.previous_artifacts.length > 0
    ) {
      const exactMatch = task.previous_artifacts.find(
        (a) => a.filename === paperDoc.filename,
      );
      if (exactMatch) return exactMatch.content;
      if (hasTwoVariants || (task.revision ?? 1) >= 2) {
        return task.previous_artifacts[0]?.content ?? null;
      }
    }
    if (displayedRevision >= 2 && activeArtifact?.base_content) {
      return activeArtifact.base_content;
    }
    return null;
  })();
  const isPreviewingHistoricalSnapshot = Boolean(activeHistoricalSnapshot);
  const isAcceptedLocked = Boolean(
    !isPreviewingHistoricalSnapshot && task && task.status === "accepted",
  );
  const canRevise =
    !isPreviewingHistoricalSnapshot &&
    task !== null &&
    (task.status === "waiting_approval" || task.status === "delivered");
  const canHandoffReview =
    !isPreviewingHistoricalSnapshot &&
    task !== null &&
    (task.status === "waiting_approval" ||
      task.status === "delivered" ||
      task.status === "accepted");
  const canSaveHabit =
    task !== null &&
    (task.status === "delivered" || task.status === "accepted") &&
    Boolean(onOpenPromoteTaskModal || onOpenScheduleFromTaskModal);

  const handleCopyArtifact = (): void => {
    if (!paperDoc) return;
    const originEpoch = ownerEpochSeqRef.current;
    const originOwner = activeOwnerHandleRef.current;
    const originTaskId = activeWorkbenchTaskIdRef.current;
    const isCopyCurrent = (): boolean =>
      mountedRef.current &&
      ownerEpochSeqRef.current === originEpoch &&
      activeOwnerHandleRef.current === originOwner &&
      activeWorkbenchTaskIdRef.current === originTaskId;
    void copyDrawerTextWithFallback(paperDoc.content, isCopyCurrent).then(
      (ok) => {
        if (!ok || !isCopyCurrent()) return;
        setCopied(true);
        if (typeof window !== "undefined") {
          if (artifactCopyTimerRef.current !== null) {
            window.clearTimeout(artifactCopyTimerRef.current);
          }
          artifactCopyTimerRef.current = window.setTimeout(() => {
            artifactCopyTimerRef.current = null;
            if (isCopyCurrent()) {
              setCopied(false);
            }
          }, 1600);
        }
      },
    );
  };

  const handleDownloadArtifact = (): void => {
    if (!paperDoc) return;
    const blob = new Blob([paperDoc.content], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = paperDoc.filename.split("/").pop() || "artifact.txt";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <aside
      className="bc-drawer bc-workbench"
      data-testid="inspector-drawer"
      aria-label="📄 成果阅读与直接批注"
      onKeyDown={(e) => {
        if (e.key === "Escape" && versionMenuOpen) {
          e.preventDefault();
          e.stopPropagation();
          setVersionMenuOpen(false);
        }
      }}
    >
      <div className="bc-drawer-header bc-workbench-header">
        <div className="bc-workbench-title">
          <FileText size={15} className="bc-workbench-title-icon" />
          <span className="bc-workbench-title-text" title={task?.title}>
            {task?.title ?? "成果阅读与直接批注"}
          </span>
          {task ? (
            canSelectVersion ? (
              <div className="bc-version-dropdown-wrap">
                <button
                  type="button"
                  className={`bc-version-pill bc-version-pill-interactive ${
                    activeHistoricalSnapshot ? "previewing-history" : ""
                  }`}
                  data-testid="workbench-version-selector-btn"
                  aria-haspopup="listbox"
                  aria-expanded={versionMenuOpen}
                  title="点击切换预览历史版本快照"
                  onClick={() => setVersionMenuOpen((prev) => !prev)}
                >
                  <span>v{String(displayedRevision)}</span>
                  <ChevronDown size={11} aria-hidden="true" />
                </button>
                {versionMenuOpen ? (
                  <>
                    <div
                      className="bc-minimal-popover-scrim"
                      onClick={() => setVersionMenuOpen(false)}
                    />
                    <div
                      className="bc-version-dropdown bc-version-dropdown-menu"
                      data-testid="workbench-version-menu"
                      role="listbox"
                      aria-label="版本历史快照"
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setVersionMenuOpen(false);
                        }
                      }}
                    >
                      {versionSnapshots.map((snap) => {
                        const isLatest = snap.revision === task.revision;
                        const isSelectedRev =
                          snap.revision === displayedRevision;
                        return (
                          <button
                            key={snap.revision}
                            type="button"
                            role="option"
                            aria-selected={isSelectedRev}
                            className={`bc-version-dropdown-item ${
                              isSelectedRev ? "active" : ""
                            }`}
                            data-testid={`workbench-version-option-v${String(snap.revision)}`}
                            onClick={() => {
                              setPreviewRevision(
                                isLatest ? null : snap.revision,
                              );
                              setHistoryPreviewVariantId(null);
                              setSelectedArtifactIdx(0);
                              setVersionMenuOpen(false);
                            }}
                          >
                            <div className="bc-version-dropdown-item-top">
                              <span className="bc-version-dropdown-rev">
                                v{String(snap.revision)}
                                {isLatest ? " · 当前最新" : " · 历史快照"}
                              </span>
                              <span className="bc-version-dropdown-time">
                                {formatShortTime(snap.updated_at)}
                              </span>
                            </div>
                            {snap.summary ? (
                              <div className="bc-version-dropdown-summary">
                                {snap.summary.slice(0, 56)}
                                {snap.summary.length > 56 ? "…" : ""}
                              </div>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <span className="bc-version-pill">v{String(task.revision)}</span>
            )
          ) : null}
        </div>

        <div className="bc-workbench-header-actions">
          {task && hasTwoVariants && activeVariant ? (
            <>
              <div className="bc-segmented bc-workbench-variants" role="tablist">
                {variants.map((cand, idx) => {
                  const isVariantAdoptedInScope = activeHistoricalSnapshot
                    ? activeHistoricalSnapshot.selected_variant_id === cand.variant_id
                    : task.selected_variant_id === cand.variant_id &&
                      task.status === "accepted";
                  return (
                    <button
                      key={cand.variant_id}
                      type="button"
                      role="tab"
                      aria-selected={cand.variant_id === activeVariant.variant_id}
                      className={`bc-segmented-item ${
                        cand.variant_id === activeVariant.variant_id ? "active" : ""
                      }`}
                      data-testid={`drawer-variant-tab-${cand.variant_id}`}
                      title={`${cand.label} · 由 ${cand.author_display_name} 起草`}
                      onClick={() => {
                        if (activeHistoricalSnapshot) {
                          setHistoryPreviewVariantId(cand.variant_id);
                        } else {
                          setPreviewVariantId(cand.variant_id);
                        }
                      }}
                    >
                      方案 {String.fromCharCode(65 + idx)}
                      {isVariantAdoptedInScope ? (
                        <Check size={11} aria-label="已采用" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {isPreviewingHistoricalSnapshot ? (
                <span
                  className="bc-version-pill"
                  data-testid="drawer-history-variant-hint"
                  title="历史快照仅供预览，请先点击下方「⏪ 回滚恢复到此版」后再采用方案"
                >
                  请先「⏪ 回滚恢复到此版」
                </span>
              ) : onSelectTaskVariant &&
                !isActiveVariantAdopted &&
                task.status !== "stopped" &&
                task.status !== "failed" ? (
                <button
                  type="button"
                  className="bc-btn sm primary"
                  data-testid="drawer-select-variant-btn"
                  disabled={selectingVariant}
                  onClick={() => {
                    if (selectingVariant) return;
                    setSelectingVariant(true);
                    void Promise.resolve(
                      onSelectTaskVariant(task.task_id, activeVariant.variant_id),
                    ).finally(() => setSelectingVariant(false));
                  }}
                >
                  {selectingVariant ? "采用中…" : "采用此版"}
                </button>
              ) : null}
            </>
          ) : null}

          {paperDoc ? (
            <>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={handleCopyArtifact}
                title="复制内容"
                aria-label="复制内容"
              >
                {copied ? <Check size={14} color="var(--accent-green)" /> : <Copy size={14} />}
              </button>
              <button
                type="button"
                className="bc-hover-btn"
                onClick={handleDownloadArtifact}
                title="下载文件"
                aria-label="下载文件"
              >
                <Download size={14} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="bc-hover-btn"
            onClick={onClose}
            title="关闭工作台"
            aria-label="关闭工作台"
          >
            <X size={17} />
          </button>
        </div>
      </div>

      <div className="bc-drawer-body bc-workbench-body">
        {!task ? (
          <div className="bc-workbench-empty">未找到任务详情。</div>
        ) : (
          <>
            <div className="bc-workbench-meta">
              <span className={`bc-status-dot ${task.status}`} aria-hidden="true" />
              <span>{humanizeTaskStatusLabel(task.status, task.status_label_zh)}</span>
              {task.permission_profile === "managed_workspace" ? (
                <>
                  <span className="bc-workbench-meta-sep">·</span>
                  <span>受控隔离副本</span>
                </>
              ) : null}
              {applyMeta ? (
                <span className={`bc-apply-badge ${applyMeta.tone}`}>
                  {applyMeta.label}
                </span>
              ) : null}
              {hasTwoVariants && activeVariant ? (
                <>
                  <span className="bc-workbench-meta-sep">·</span>
                  <span>
                    {activeVariant.label} · 由 {activeVariant.author_display_name} 起草
                  </span>
                </>
              ) : null}
            </div>

            {activeHistoricalSnapshot ? (
              <div
                className="bc-history-preview-banner"
                data-testid="workbench-history-preview-banner"
              >
                <div className="bc-history-preview-text">
                  <span>
                    正在预览历史快照{" "}
                    <strong>v{String(activeHistoricalSnapshot.revision)}</strong>{" "}
                    · 当前最新为 <strong>v{String(task.revision)}</strong>
                  </span>
                </div>
                <div className="bc-history-preview-actions">
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    data-testid="workbench-exit-history-preview-btn"
                    onClick={() => {
                      setHistoryPreviewVariantId(null);
                      setPreviewRevision(null);
                    }}
                  >
                    返回最新版 (v{String(task.revision)})
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="workbench-restore-revision-btn"
                    disabled={rollingBackRevision}
                    onClick={() => {
                      if (rollingBackRevision) return;
                      setRollingBackRevision(true);
                      void Promise.resolve(
                        onRollbackTask(
                          task.task_id,
                          activeHistoricalSnapshot.revision,
                        ),
                      )
                        .then(() => {
                          setPreviewRevision(null);
                        })
                        .finally(() => setRollingBackRevision(false));
                    }}
                  >
                    <span>
                      {rollingBackRevision
                        ? "回滚恢复中…"
                        : "⏪ 回滚恢复到此版"}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}

            {displayedArtifacts.length > 1 && !effectivePreviewVariantId ? (
              <div className="bc-workbench-file-tabs">
                {displayedArtifacts.map((art, idx) => {
                  const kindSym = changeKindSymbol(art.change_kind);
                  return (
                    <button
                      key={art.artifact_id}
                      type="button"
                      className={`bc-workbench-file-tab ${
                        idx === selectedArtifactIdx ? "active" : ""
                      }`}
                      onClick={() => {
                        setSelectedArtifactIdx(idx);
                      }}
                    >
                      {kindSym ? `${kindSym} ` : ""}
                      {art.filename}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {task.apply_error ? (
              <div className="bc-apply-error-box">{task.apply_error}</div>
            ) : null}

            {!isBlockedNonOwnerApproval &&
            !isPreviewingHistoricalSnapshot &&
            (compilation !== null ||
              (task.artifacts.length > 0 &&
                (task.status === "delivered" ||
                  task.status === "accepted" ||
                  task.status === "waiting_approval"))) ? (
              <section
                className="bc-proposal-compiler-bar"
                data-testid="proposal-compiler-bar"
              >
                <div className="bc-proposal-compiler-header">
                  <div style={{ fontSize: "13px", fontWeight: 750, color: "var(--text-primary)" }}>
                    ⚖️ 核定报价与神经符号编译中枢
                    <span style={{ fontSize: "11.5px", fontWeight: 500, color: "var(--text-muted)", marginLeft: 6 }}>
                      🔒 仅主理人可见，核价底牌与起接红线绝不写入对外签批正文
                    </span>
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {(() => {
                      const effectiveProbeStatus =
                        wbsProbeStatusOverride ??
                        compilation?.wbs_probe_status ??
                        "none";
                      if (effectiveProbeStatus === "probing" || probingWbs) {
                        return (
                          <span className="bc-proposal-compiler-rule-pill">
                            ⏳ WBS 探针扫描中…
                          </span>
                        );
                      }
                      if (effectiveProbeStatus === "enriched") {
                        return (
                          <span className="bc-proposal-compiler-rule-pill">
                            🧬 已融合本机工程 WBS
                          </span>
                        );
                      }
                      if (effectiveProbeStatus === "fallback_baseline") {
                        return (
                          <span className="bc-proposal-compiler-rule-pill">
                            📋 基准行业模板编译
                          </span>
                        );
                      }
                      return null;
                    })()}
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="trigger-wbs-probe-btn"
                      disabled={probingWbs}
                      onClick={() => {
                        if (probingWbs) return;
                        const targetTaskId = task.task_id;
                        setProbingWbs(true);
                        setCompilerError(null);
                        void platformApi
                          .triggerTaskWbsProbe(targetTaskId)
                          .then((res) => {
                            if (activeWorkbenchTaskIdRef.current === targetTaskId) {
                              setWbsProbeStatusOverride(
                                normalizeWbsProbeStatus(res.wbs_probe_status),
                              );
                              if (res.compilation) {
                                setCompilation(res.compilation);
                              }
                            }
                            onNotifyToast?.(
                              res.queued
                                ? "🔍 已派发本机 CLI 参考工程 WBS 只读探针（源码零上传，完成后自动融合模块明细）"
                                : "📋 本机 Runner 暂未在线，已保持确定性行业基准模板",
                            );
                          })
                          .catch((err) => {
                            const msg =
                              err instanceof Error
                                ? err.message
                                : "触发 WBS 探针失败";
                            setCompilerError(msg);
                            onNotifyToast?.(msg);
                          })
                          .finally(() => setProbingWbs(false));
                      }}
                    >
                      <span>
                        {probingWbs
                          ? "探针派发中…"
                          : "🔍 本机 CLI 参考工程 WBS 探针"}
                      </span>
                    </button>
                    <span className="bc-proposal-compiler-rule-pill">
                      {compilationLoading && !compilation
                        ? "同步编译元数据…"
                        : compilation && compilation.applied_rules.length > 0
                          ? `✅ 已套用 ${String(compilation.applied_rules.length)} 条商业红线`
                          : "确定性里程碑与条款编译"}
                    </span>
                  </div>
                </div>

                {(() => {
                  const pricingIntel =
                    compilation?.internal_assessment?.host_only_pricing_intel ??
                    compilation?.domain_ir?.host_only_pricing_intel ??
                    null;
                  if (!pricingIntel) return null;
                  const rangeCurrency =
                    pricingIntel.suggested_quote_range_minor.currency ||
                    compilerCurrency;
                  return (
                    <div
                      data-testid="host-only-pricing-intel-panel"
                      style={{
                        padding: "9px 12px",
                        borderRadius: 10,
                        background: "rgba(15, 23, 42, 0.04)",
                        border: "1px dashed var(--border-strong)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                        fontSize: "12px",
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
                        <strong style={{ color: "var(--text-primary)" }}>
                          🔒 仅主理人可见核价底牌（WBS 工作量与底座复用测算）
                        </strong>
                        <button
                          type="button"
                          className="bc-btn sm ghost"
                          style={{ padding: "2px 8px", fontSize: "11.5px" }}
                          onClick={() => {
                            compilerDirtyRef.current = true;
                            setCompilerCurrency(rangeCurrency);
                            setCompilerAmountInput(
                              formatMinorToMajorInput(
                                pricingIntel.suggested_quote_range_minor
                                  .target_minor,
                              ),
                            );
                          }}
                        >
                          填入建议目标价
                        </button>
                      </div>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 12,
                          color: "var(--text-secondary)",
                        }}
                      >
                        <span>
                          预估总工作量：
                          <strong>
                            {String(pricingIntel.total_estimated_person_days)}{" "}
                            人天
                          </strong>
                        </span>
                        <span>
                          历史底座复用率：
                          <strong>
                            {String(pricingIntel.accelerator_reuse_ratio_pct)}%
                          </strong>
                        </span>
                        <span>
                          建议报价区间：
                          <strong style={{ color: "var(--accent-green)" }}>
                            {formatDrawerMoneyMinor(
                              pricingIntel.suggested_quote_range_minor
                                .floor_minor,
                              rangeCurrency,
                            )}
                            {" – "}
                            {formatDrawerMoneyMinor(
                              pricingIntel.suggested_quote_range_minor
                                .target_minor,
                              rangeCurrency,
                            )}
                          </strong>
                        </span>
                      </div>
                      {pricingIntel.probed_asset_aliases.length > 0 ? (
                        <div style={{ color: "var(--text-muted)" }}>
                          命中本地参考工程：
                          {pricingIntel.probed_asset_aliases.join(" / ")}
                        </div>
                      ) : null}
                      {pricingIntel.memory_pitfall_hits.length > 0 ? (
                        <div style={{ color: "var(--accent-amber, #b45309)" }}>
                          历史踩坑提醒：
                          {pricingIntel.memory_pitfall_hits.join("；")}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}

                {compilation?.internal_assessment ? (
                  <div
                    className="bc-proposal-compiler-internal"
                    data-testid="proposal-internal-assessment"
                  >
                    <span>
                      内部门槛评估：
                      <strong>
                        {compilation.internal_assessment.fit_score !== null
                          ? `${String(compilation.internal_assessment.fit_score)} 分`
                          : "待补预算/要素"}
                      </strong>
                      {" · 要素完整度 "}
                      {String(compilation.internal_assessment.completeness_pct)}%
                    </span>
                    {compilation.internal_assessment.hard_disqualifier ? (
                      <span style={{ color: "var(--accent-amber, #b45309)", fontWeight: 700 }}>
                        ⚠️ 触犯内部门槛：{compilation.internal_assessment.hard_disqualifier}
                      </span>
                    ) : null}
                    {compilation.internal_assessment.owner_private_note ? (
                      <span>
                        🔒 内部备注：{compilation.internal_assessment.owner_private_note}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {compilation && compilation.diagnostics.length > 0
                  ? compilation.diagnostics.map((diag, dIdx) => (
                      <div
                        key={`${diag.code}-${String(dIdx)}`}
                        className="bc-proposal-compiler-warning"
                        data-testid={
                          diag.code === "below_min_price_floor"
                            ? "proposal-below-floor-warning"
                            : "proposal-compiler-diagnostic"
                        }
                      >
                        <span>{diag.severity === "warning" ? "⚠️" : "ℹ️"}</span>
                        <span>{diag.message_zh}</span>
                      </div>
                    ))
                  : null}

                {(() => {
                  const isAcceptanceStateUnknown =
                    (clientAcceptanceLoading ||
                      clientAcceptanceLoadError !== null) &&
                    clientAcceptance === null;
                  const isBaseContractLocked =
                    clientAcceptance?.acceptance_state === "accepted_current";
                  const ensureTiersInitialized = (): readonly CommercialProposalTierOption[] => {
                    if (compilerTiers.length > 0) return compilerTiers;
                    const parsedMajor = Number.parseFloat(
                      compilerAmountInput.trim(),
                    );
                    const baseMinor =
                      !Number.isNaN(parsedMajor) && parsedMajor > 0
                        ? Math.round(parsedMajor * 100)
                        : (compilation?.quoted_total_minor ?? 10_000_000);
                    const baseWeeks = Math.max(
                      1,
                      Math.min(
                        52,
                        Number.parseInt(compilerWeeksInput, 10) ||
                          compilation?.delivery_weeks ||
                          4,
                      ),
                    );
                    const nextTiers = buildDefaultGbbTiers({
                      baseMinor,
                      baseWeeks,
                      splitsPct: compilation?.payment_splits_pct ?? [50, 30, 20],
                      maxFreeRevisions: compilation?.max_free_revisions ?? 1,
                      warrantyDays: compilation?.warranty_days ?? 30,
                      handoverPolicy:
                        compilation?.handover_policy ?? "after_100pct_payment",
                    });
                    setCompilerTiers(nextTiers);
                    return nextTiers;
                  };

                  const renderCompilerControls = () => (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-end",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div className="bc-proposal-compiler-field">
                          <label
                            style={{
                              fontSize: "11.5px",
                              fontWeight: 650,
                              color: "var(--text-secondary)",
                            }}
                          >
                            四大行业契约词库模板
                          </label>
                          <select
                            className="bc-proposal-compiler-input"
                            data-testid="compiler-industry-template-select"
                            value={compilerIndustryKind}
                            onChange={(e) => {
                              compilerDirtyRef.current = true;
                              setCompilerIndustryKind(
                                e.target.value as IndustryTemplateKind,
                              );
                            }}
                          >
                            {INDUSTRY_TEMPLATE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="bc-proposal-compiler-field">
                          <label
                            style={{
                              fontSize: "11.5px",
                              fontWeight: 650,
                              color: "var(--text-secondary)",
                            }}
                          >
                            报价博弈模式
                          </label>
                          <div
                            className="bc-segmented"
                            data-testid="compiler-pricing-mode-toggle"
                            role="tablist"
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={compilerPricingMode === "single"}
                              className={`bc-segmented-item ${
                                compilerPricingMode === "single" ? "active" : ""
                              }`}
                              onClick={() => {
                                compilerDirtyRef.current = true;
                                setCompilerPricingMode("single");
                              }}
                            >
                              单一定价
                            </button>
                            <button
                              type="button"
                              role="tab"
                              aria-selected={
                                compilerPricingMode === "tiered_gbb"
                              }
                              className={`bc-segmented-item ${
                                compilerPricingMode === "tiered_gbb"
                                  ? "active"
                                  : ""
                              }`}
                              onClick={() => {
                                compilerDirtyRef.current = true;
                                setCompilerPricingMode("tiered_gbb");
                                ensureTiersInitialized();
                              }}
                            >
                              三档博弈报价 (G/B/B)
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="bc-proposal-compiler-grid">
                        <div className="bc-proposal-compiler-field">
                          <label
                            style={{
                              fontSize: "11.5px",
                              fontWeight: 650,
                              color: "var(--text-secondary)",
                            }}
                          >
                            {compilerPricingMode === "tiered_gbb"
                              ? "基准中档 (1.0x) 报价总额"
                              : "本单核定报价总额"}
                          </label>
                          <div style={{ display: "flex", gap: 6 }}>
                            <select
                              className="bc-proposal-compiler-input"
                              data-testid="proposal-quoted-currency-select"
                              style={{
                                width: 76,
                                flexShrink: 0,
                                padding: "7px 6px",
                              }}
                              value={compilerCurrency}
                              onChange={(e) => {
                                compilerDirtyRef.current = true;
                                setCompilerCurrency(e.target.value);
                              }}
                            >
                              <option value="CNY">CNY ¥</option>
                              <option value="USD">USD $</option>
                            </select>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              className="bc-proposal-compiler-input"
                              data-testid="proposal-quoted-amount-input"
                              placeholder="如 160000"
                              value={compilerAmountInput}
                              onChange={(e) => {
                                compilerDirtyRef.current = true;
                                setCompilerAmountInput(e.target.value);
                              }}
                            />
                          </div>
                        </div>

                        <div
                          className="bc-proposal-compiler-field"
                          style={{ maxWidth: 120 }}
                        >
                          <label
                            style={{
                              fontSize: "11.5px",
                              fontWeight: 650,
                              color: "var(--text-secondary)",
                            }}
                          >
                            交付周数
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={52}
                            className="bc-proposal-compiler-input"
                            data-testid="proposal-delivery-weeks-input"
                            value={compilerWeeksInput}
                            onChange={(e) => {
                              compilerDirtyRef.current = true;
                              setCompilerWeeksInput(e.target.value);
                            }}
                          />
                        </div>

                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="recompile-proposal-btn"
                          disabled={
                            recompilingProposal ||
                            isAcceptanceStateUnknown ||
                            (isBaseContractLocked && !forceSupersedeBaseContract)
                          }
                          style={{ whiteSpace: "nowrap", height: 34 }}
                          onClick={() => {
                            if (recompilingProposal) return;
                            if (isAcceptanceStateUnknown) {
                              setCompilerError(
                                "正在校验客户签批锁定状态，请稍候或先重试加载下方签批台账",
                              );
                              return;
                            }
                            if (
                              isBaseContractLocked &&
                              !forceSupersedeBaseContract
                            ) {
                              setCompilerError(
                                "当前主合同已签署锁定，请改用下方《范围变更增补单 Δ》或勾选强制覆盖重签确认",
                              );
                              return;
                            }
                            const targetTaskId = task.task_id;
                            const originOwnerHandle =
                              activeOwnerHandleRef.current;
                            const trimmedAmt = compilerAmountInput.trim();
                            const parsedMajor =
                              trimmedAmt.length > 0
                                ? Number.parseFloat(trimmedAmt)
                                : null;
                            if (
                              parsedMajor !== null &&
                              (Number.isNaN(parsedMajor) || parsedMajor < 0)
                            ) {
                              setCompilerError("请输入有效的非负报价金额");
                              return;
                            }
                            const parsedWeeks = Math.max(
                              1,
                              Math.min(
                                52,
                                Number.parseInt(compilerWeeksInput, 10) || 4,
                              ),
                            );
                            const activeTiers =
                              compilerPricingMode === "tiered_gbb"
                                ? ensureTiersInitialized()
                                : undefined;
                            const recommendedTierId =
                              activeTiers?.find((t) => t.is_recommended)
                                ?.tier_id ??
                              activeTiers?.[1]?.tier_id ??
                              activeTiers?.[0]?.tier_id ??
                              null;
                            setRecompilingProposal(true);
                            setCompilerError(null);
                            void platformApi
                              .recompileTaskProposal(targetTaskId, {
                                quoted_total_minor:
                                  parsedMajor !== null
                                    ? Math.round(parsedMajor * 100)
                                    : null,
                                quoted_currency: compilerCurrency,
                                delivery_weeks: parsedWeeks,
                                industry_template_kind: compilerIndustryKind,
                                pricing_mode: compilerPricingMode,
                                ...(compilerPricingMode === "tiered_gbb" &&
                                activeTiers
                                  ? {
                                      tiers: activeTiers,
                                      addons: compilerAddons,
                                      default_tier_id: recommendedTierId,
                                    }
                                  : {}),
                                ...(disabledRuleIds.length > 0
                                  ? { disabled_rule_ids: disabledRuleIds }
                                  : {}),
                                ...(isBaseContractLocked &&
                                forceSupersedeBaseContract
                                  ? { force_supersede_base_contract: true }
                                  : {}),
                              })
                              .then((res) => {
                                if (
                                  activeOwnerHandleRef.current !==
                                  originOwnerHandle
                                ) {
                                  return;
                                }
                                if (
                                  activeWorkbenchTaskIdRef.current ===
                                  targetTaskId
                                ) {
                                  compilerDirtyRef.current = false;
                                  setCompilation(res.compilation);
                                  setCompilerCurrency(
                                    res.compilation.quoted_currency || "CNY",
                                  );
                                  setCompilerAmountInput(
                                    res.compilation.quoted_total_minor !== null
                                      ? formatMinorToMajorInput(
                                          res.compilation.quoted_total_minor,
                                        )
                                      : "",
                                  );
                                  setCompilerWeeksInput(
                                    String(
                                      res.compilation.delivery_weeks || 4,
                                    ),
                                  );
                                  if (res.compilation.industry_template_kind) {
                                    setCompilerIndustryKind(
                                      res.compilation.industry_template_kind,
                                    );
                                  }
                                  if (res.compilation.pricing_mode) {
                                    setCompilerPricingMode(
                                      res.compilation.pricing_mode,
                                    );
                                  }
                                  if (res.compilation.tiers) {
                                    setCompilerTiers(res.compilation.tiers);
                                  }
                                  if (res.compilation.addons) {
                                    setCompilerAddons(res.compilation.addons);
                                  }
                                  setForceSupersedeBaseContract(false);
                                  setLocalAcceptanceReloadTick((n) => n + 1);
                                }
                                onTaskRecompiled?.(
                                  res.task,
                                  originOwnerHandle,
                                );
                                onNotifyToast?.(
                                  `✅ 已按${
                                    compilerPricingMode === "tiered_gbb"
                                      ? "三档选配 CPQ 与"
                                      : ""
                                  }生效红线重编方案至 v${String(res.task.revision)}`,
                                );
                              })
                              .catch((err) => {
                                if (
                                  activeOwnerHandleRef.current !==
                                  originOwnerHandle
                                ) {
                                  return;
                                }
                                const errMsg =
                                  err instanceof Error
                                    ? err.message
                                    : "重编方案失败";
                                if (
                                  activeWorkbenchTaskIdRef.current ===
                                  targetTaskId
                                ) {
                                  setCompilerError(errMsg);
                                }
                                onNotifyToast?.(errMsg);
                              })
                              .finally(() => {
                                if (
                                  activeOwnerHandleRef.current ===
                                    originOwnerHandle &&
                                  activeWorkbenchTaskIdRef.current ===
                                    targetTaskId
                                ) {
                                  setRecompilingProposal(false);
                                }
                              });
                          }}
                        >
                          <span>
                            {recompilingProposal
                              ? "重编分期与条款中…"
                              : "🔄 按最新金额与红线重编方案"}
                          </span>
                        </button>
                      </div>

                      {compilerPricingMode === "tiered_gbb" ? (
                        <div
                          data-testid="compiler-gbb-tiers-editor"
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                            padding: "10px 12px",
                            borderRadius: 10,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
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
                            <strong style={{ fontSize: "12px" }}>
                              📊 三档选配 CPQ（0.5x 先导包 / 1.0x 标准推荐包 / 1.6x 旗舰全包）
                            </strong>
                            <div style={{ display: "inline-flex", gap: 6 }}>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                style={{ fontSize: "11.5px" }}
                                onClick={() => {
                                  compilerDirtyRef.current = true;
                                  const parsedMajor = Number.parseFloat(
                                    compilerAmountInput.trim(),
                                  );
                                  const baseMinor =
                                    !Number.isNaN(parsedMajor) &&
                                    parsedMajor > 0
                                      ? Math.round(parsedMajor * 100)
                                      : (compilation?.quoted_total_minor ??
                                        10_000_000);
                                  const baseWeeks = Math.max(
                                    1,
                                    Math.min(
                                      52,
                                      Number.parseInt(
                                        compilerWeeksInput,
                                        10,
                                      ) || 4,
                                    ),
                                  );
                                  setCompilerTiers(
                                    buildDefaultGbbTiers({
                                      baseMinor,
                                      baseWeeks,
                                      splitsPct:
                                        compilation?.payment_splits_pct ?? [
                                          50, 30, 20,
                                        ],
                                      maxFreeRevisions:
                                        compilation?.max_free_revisions ?? 1,
                                      warrantyDays:
                                        compilation?.warranty_days ?? 30,
                                      handoverPolicy:
                                        compilation?.handover_policy ??
                                        "after_100pct_payment",
                                    }),
                                  );
                                }}
                              >
                                ✨ 按当前基准价重置 0.5x/1.0x/1.6x
                              </button>
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid="compiler-add-addon-btn"
                                style={{ fontSize: "11.5px" }}
                                onClick={() => {
                                  compilerDirtyRef.current = true;
                                  const idx = compilerAddons.length + 1;
                                  setCompilerAddons((prev) => [
                                    ...prev,
                                    {
                                      addon_id: `addon_${String(idx)}`,
                                      title:
                                        idx === 1
                                          ? "季度延长技术护航与团队培训包"
                                          : `可选增值服务包 #${String(idx)}`,
                                      summary:
                                        "按需勾选叠加至合同总价与里程碑分期",
                                      price_minor: 1_500_000,
                                      delta_delivery_weeks: 1,
                                      default_selected: false,
                                    },
                                  ]);
                                }}
                              >
                                <Plus size={12} />
                                <span>新增可选增购项</span>
                              </button>
                            </div>
                          </div>

                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns:
                                "repeat(auto-fit, minmax(185px, 1fr))",
                              gap: 8,
                            }}
                          >
                            {compilerTiers.map((tier, tIdx) => (
                              <div
                                key={tier.tier_id}
                                style={{
                                  padding: "8px 10px",
                                  borderRadius: 9,
                                  border: tier.is_recommended
                                    ? "1.5px solid var(--accent-green)"
                                    : "1px solid var(--border-subtle)",
                                  background: "var(--bg-surface, #fff)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 6,
                                }}
                              >
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 4,
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: "11px",
                                      fontWeight: 700,
                                      color: tier.is_recommended
                                        ? "var(--accent-green)"
                                        : "var(--text-muted)",
                                    }}
                                  >
                                    {tier.badge_label || `档位 ${String(tIdx + 1)}`}
                                  </span>
                                  {tier.is_recommended ? (
                                    <span
                                      style={{
                                        fontSize: "10.5px",
                                        fontWeight: 700,
                                        color: "var(--accent-green)",
                                      }}
                                    >
                                      ★ 主推锚点
                                    </span>
                                  ) : null}
                                </div>
                                <input
                                  type="text"
                                  className="bc-proposal-compiler-input"
                                  value={tier.name}
                                  aria-label={`套餐名称 ${tier.tier_id}`}
                                  onChange={(e) => {
                                    compilerDirtyRef.current = true;
                                    const nextName = e.target.value;
                                    setCompilerTiers((prev) =>
                                      prev.map((item, i) =>
                                        i === tIdx
                                          ? { ...item, name: nextName }
                                          : item,
                                      ),
                                    );
                                  }}
                                />
                                <div style={{ display: "flex", gap: 6 }}>
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    className="bc-proposal-compiler-input"
                                    aria-label={`套餐报价 ${tier.tier_id}`}
                                    value={formatMinorToMajorInput(
                                      tier.quoted_total_minor,
                                    )}
                                    onChange={(e) => {
                                      compilerDirtyRef.current = true;
                                      const val = Number.parseFloat(
                                        e.target.value,
                                      );
                                      const nextMinor =
                                        !Number.isNaN(val) && val >= 0
                                          ? Math.round(val * 100)
                                          : 0;
                                      setCompilerTiers((prev) =>
                                        prev.map((item, i) =>
                                          i === tIdx
                                            ? {
                                                ...item,
                                                quoted_total_minor: nextMinor,
                                              }
                                            : item,
                                        ),
                                      );
                                    }}
                                  />
                                  <input
                                    type="number"
                                    min={1}
                                    max={52}
                                    className="bc-proposal-compiler-input"
                                    style={{ width: 64 }}
                                    aria-label={`套餐周数 ${tier.tier_id}`}
                                    value={String(tier.delivery_weeks)}
                                    onChange={(e) => {
                                      compilerDirtyRef.current = true;
                                      const w = Math.max(
                                        1,
                                        Math.min(
                                          52,
                                          Number.parseInt(e.target.value, 10) ||
                                            1,
                                        ),
                                      );
                                      setCompilerTiers((prev) =>
                                        prev.map((item, i) =>
                                          i === tIdx
                                            ? { ...item, delivery_weeks: w }
                                            : item,
                                        ),
                                      );
                                    }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>

                          {compilerAddons.length > 0 ? (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                              }}
                            >
                              <span
                                style={{
                                  fontSize: "11.5px",
                                  fontWeight: 650,
                                  color: "var(--text-secondary)",
                                }}
                              >
                                可选增购包（客户在合作空间勾选后实时计入签署总价）
                              </span>
                              {compilerAddons.map((addon, aIdx) => (
                                <div
                                  key={addon.addon_id}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <input
                                    type="text"
                                    className="bc-proposal-compiler-input"
                                    style={{ flex: "1 1 180px" }}
                                    value={addon.title}
                                    onChange={(e) => {
                                      compilerDirtyRef.current = true;
                                      const v = e.target.value;
                                      setCompilerAddons((prev) =>
                                        prev.map((item, i) =>
                                          i === aIdx
                                            ? { ...item, title: v }
                                            : item,
                                        ),
                                      );
                                    }}
                                  />
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.01"
                                    className="bc-proposal-compiler-input"
                                    style={{ width: 110 }}
                                    value={formatMinorToMajorInput(
                                      addon.price_minor,
                                    )}
                                    onChange={(e) => {
                                      compilerDirtyRef.current = true;
                                      const val = Number.parseFloat(
                                        e.target.value,
                                      );
                                      const nextMinor =
                                        !Number.isNaN(val) && val >= 0
                                          ? Math.round(val * 100)
                                          : 0;
                                      setCompilerAddons((prev) =>
                                        prev.map((item, i) =>
                                          i === aIdx
                                            ? {
                                                ...item,
                                                price_minor: nextMinor,
                                              }
                                            : item,
                                        ),
                                      );
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    onClick={() => {
                                      compilerDirtyRef.current = true;
                                      setCompilerAddons((prev) =>
                                        prev.filter((_, i) => i !== aIdx),
                                      );
                                    }}
                                  >
                                    移除
                                  </button>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );

                  if (isBaseContractLocked) {
                    return (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div
                          data-testid="locked-base-contract-guard-banner"
                          style={{
                            padding: "9px 12px",
                            borderRadius: 10,
                            background: "rgba(16, 185, 129, 0.1)",
                            border: "1px solid rgba(16, 185, 129, 0.35)",
                            fontSize: "12.5px",
                            color: "var(--text-primary)",
                            lineHeight: 1.5,
                          }}
                        >
                          <strong>
                            🔒 主合同 v
                            {String(
                              clientAcceptance?.latest_receipt?.revision ??
                                clientAcceptance?.current_revision ??
                                task.revision,
                            )}{" "}
                            已签署锁定生效
                          </strong>
                          ：为防止覆盖已锁主合同导致签批作废，中途追加需求请在下方发起独立
                          <strong>《范围变更增补单 (Change Order Δ)》</strong>。
                        </div>
                        <details data-testid="locked-base-recompile-override-details">
                          <summary
                            style={{
                              cursor: "pointer",
                              fontSize: "12px",
                              color: "var(--text-muted)",
                              fontWeight: 600,
                            }}
                          >
                            高危操作：作废已锁主合同并强制全量覆盖重编（需客户重签）
                          </summary>
                          <div
                            style={{
                              marginTop: 8,
                              display: "flex",
                              flexDirection: "column",
                              gap: 8,
                            }}
                          >
                            <label
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                fontSize: "12px",
                                color: "var(--accent-rose, #dc2626)",
                                fontWeight: 650,
                                cursor: "pointer",
                              }}
                            >
                              <input
                                type="checkbox"
                                data-testid="force-supersede-base-contract-checkbox"
                                checked={forceSupersedeBaseContract}
                                onChange={(e) =>
                                  setForceSupersedeBaseContract(
                                    e.target.checked,
                                  )
                                }
                              />
                              <span>
                                我已知晓全量覆盖重编将使原主合同签批归档，需客户重新签署新基准版
                              </span>
                            </label>
                            {renderCompilerControls()}
                          </div>
                        </details>
                      </div>
                    );
                  }
                  return renderCompilerControls();
                })()}

                {compilation && compilation.applied_rules.length > 0 ? (
                  <div className="bc-proposal-compiler-rules">
                    {compilation.applied_rules.map((rule) => {
                      const isDisabled = disabledRuleIds.includes(rule.rule_id);
                      return (
                        <button
                          key={rule.rule_id}
                          type="button"
                          className="bc-proposal-compiler-rule-pill"
                          data-testid={`compiler-rule-pill-${rule.rule_id}`}
                          style={{
                            cursor: "pointer",
                            opacity: isDisabled ? 0.5 : 1,
                            textDecoration: isDisabled ? "line-through" : "none",
                          }}
                          title="点击可在本单临时跳过或恢复该红线，再点「按最新金额与红线重编方案」生效"
                          onClick={() => {
                            setDisabledRuleIds((prev) =>
                              prev.includes(rule.rule_id)
                                ? prev.filter((id) => id !== rule.rule_id)
                                : [...prev, rule.rule_id],
                            );
                          }}
                        >
                          <span>
                            {rule.visibility === "internal_guardrail_only"
                              ? "🔒"
                              : isDisabled
                                ? "○"
                                : "✓"}
                          </span>
                          <span>
                            {rule.title}
                            {rule.effect_summary ? ` · ${rule.effect_summary}` : ""}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {compilerError ? (
                  <div style={{ fontSize: "12px", color: "var(--accent-rose, #dc2626)" }}>
                    {compilerError}
                  </div>
                ) : null}
              </section>
            ) : null}

            <div className="bc-workbench-paper">
              {paperDoc ? (
                <ArtifactAnnotatableViewer
                  key={`${task.task_id}:${String(displayedRevision)}:${paperDoc.filename}:${activeVariantId ?? "main"}`}
                  filename={paperDoc.filename}
                  language={paperDoc.language}
                  content={paperDoc.content}
                  previousContent={previousArtifactContent}
                  unifiedDiff={paperDoc.unifiedDiff}
                  revisionNumber={displayedRevision}
                  readOnly={!canRevise}
                  busy={submittingRevise || task.apply_status === "applying"}
                  onSubmitAnnotations={async (annotations, summaryNote) => {
                    if (!canRevise) {
                      throw new Error("当前任务处于只读状态，无法提交批注修订");
                    }
                    const noteSeed =
                      summaryNote?.trim() ||
                      annotations.map((a) => a.instruction).join("；");
                    if (noteSeed) {
                      lastRevisionNoteSeedRef.current = noteSeed;
                    }
                    const originEpoch = ownerEpochSeqRef.current;
                    const originTaskId = task.task_id;
                    const opSeq = ++drawerReviseOpSeqRef.current;
                    setSubmittingRevise(true);
                    try {
                      await onReviseTask(originTaskId, {
                        annotations,
                        ...(summaryNote ? { feedback: summaryNote } : {}),
                      });
                    } finally {
                      if (
                        mountedRef.current &&
                        drawerReviseOpSeqRef.current === opSeq &&
                        ownerEpochSeqRef.current === originEpoch &&
                        activeWorkbenchTaskIdRef.current === originTaskId
                      ) {
                        setSubmittingRevise(false);
                      }
                    }
                  }}
                />
              ) : (
                <div className="bc-workbench-empty">
                  {task.status === "queued" || task.status === "running"
                    ? "助手正在整理成果，完成后会直接出现在这张纸面上…"
                    : "该任务暂无独立文件产物。"}
                </div>
              )}
            </div>

            {/* Calm decision row: one primary decision + revise, everything else folds below */}
            {!isPreviewingHistoricalSnapshot ? (
              <div className="bc-workbench-actions">
                {task.status === "queued" || task.status === "running" ? (
                  <button
                    type="button"
                    className="bc-btn ghost"
                    data-testid="drawer-stop-bot-btn"
                    onClick={() => onStopTask(task.task_id)}
                  >
                    <Square size={12} />
                    <span>停止执行</span>
                  </button>
                ) : null}

                {task.status === "waiting_approval" ? (
                  isBlockedNonOwnerApproval ? (
                    <div
                      className="bc-owner-approval-badge"
                      data-testid="owner-only-approval-badge"
                      title={`群成员可直接起草或提出修改建议；确认落盘/对外执行需由负责人 @${task.authority_owner_handle ?? ""} 拍板`}
                    >
                      <span>🔒 待 @{task.authority_owner_handle} 拍板</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="bc-btn primary"
                      data-testid="drawer-approve-task-btn"
                      disabled={task.apply_status === "applying"}
                      onClick={() => onApproveTask(task.task_id)}
                    >
                      <ShieldCheck size={14} />
                      <span>
                        {isDiskApplyApproval ? "批准并写入本地目录" : "批准并交付"}
                      </span>
                    </button>
                  )
                ) : null}

                {task.status === "delivered" ? (
                  <button
                    type="button"
                    className="bc-btn primary"
                    data-testid="drawer-accept-task-btn"
                    onClick={() => onAcceptTask(task.task_id)}
                  >
                    <CheckCircle2 size={14} />
                    <span>确认采用</span>
                  </button>
                ) : null}

                {canRevise ? (
                  <button
                    type="button"
                    className={`bc-btn ghost ${reviseOpen ? "active" : ""}`}
                    data-testid="drawer-revise-task-btn"
                    disabled={task.apply_status === "applying"}
                    onClick={() => {
                      drawerReviseOpSeqRef.current += 1;
                      setSubmittingRevise(false);
                      setReviseOpen((prev) => !prev);
                    }}
                  >
                    <Wrench size={13} />
                    <span>整体修改意见（生成 v{String(task.revision + 1)}）</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {isAcceptedLocked ? (
              <div
                className="bc-accepted-governance-callout"
                data-testid="workbench-accepted-governance-callout"
              >
                <div className="bc-accepted-governance-copy">
                  <div className="bc-accepted-governance-title">
                    ✅ 当前成果已验收归档
                  </div>
                  <div className="bc-accepted-governance-desc">
                    已验收版本处于只读锁定保护状态，如需继续迭代请开启新一轮修订草稿。
                  </div>
                </div>
                {onReopenTask ? (
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="workbench-reopen-task-btn"
                    disabled={reopeningTask}
                    onClick={() => {
                      if (reopeningTask) return;
                      const originEpoch = ownerEpochSeqRef.current;
                      const originTaskId = task.task_id;
                      const opSeq = ++standaloneReopenOpSeqRef.current;
                      const isReopenOpCurrent = (): boolean =>
                        mountedRef.current &&
                        standaloneReopenOpSeqRef.current === opSeq &&
                        ownerEpochSeqRef.current === originEpoch &&
                        activeWorkbenchTaskIdRef.current === originTaskId;
                      setReopeningTask(true);
                      void Promise.resolve(onReopenTask(originTaskId))
                        .then(() => {
                          if (isReopenOpCurrent()) {
                            setReviseOpen(true);
                          }
                        })
                        .catch(() => undefined)
                        .finally(() => {
                          if (isReopenOpCurrent()) {
                            setReopeningTask(false);
                          }
                        });
                    }}
                  >
                    <span>
                      {reopeningTask ? "开启中…" : "🔓 基于此版开启新修订"}
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {!isPreviewingHistoricalSnapshot &&
            !isBlockedNonOwnerApproval &&
            (task.status === "delivered" ||
              task.status === "accepted" ||
              task.status === "waiting_approval") ? (
              <>
                <div
                  className="bc-wedge-rule-compound-bar"
                  data-testid="workbench-rule-compound-bar"
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: "12.5px",
                        fontWeight: 750,
                        color: "var(--text-primary)",
                      }}
                    >
                      商业报价红线复利沉淀（离线直写 MEMORY.md）
                    </div>
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--text-secondary)",
                        marginTop: 2,
                      }}
                    >
                      将阶段付款比例、交付周期、移交边界或内部起接底价固化为结构化规则，后续报价自动编译套用
                    </div>
                  </div>
                  <button
                    type="button"
                    className="bc-btn sm"
                    data-testid="workbench-compound-rule-btn"
                    style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                    onClick={() => {
                      setRuleCaptureOpen((prev) => {
                        const nextOpen = !prev;
                        if (nextOpen && !ruleCustomEdited) {
                          const seed =
                            lastRevisionNoteSeedRef.current ||
                            reviseFeedback.trim() ||
                            clientAcceptance?.latest_receipt?.note?.trim() ||
                            "";
                          const draft = buildDefaultRuleDraftForCategory(
                            ruleCategory,
                            {
                              splitsInput: ruleSplitsInput,
                              freeRevisionsInput: ruleFreeRevisionsInput,
                              deliveryWeeksInput: ruleDeliveryWeeksInput,
                              handoverPolicy: ruleHandoverPolicy,
                              warrantyDaysInput: ruleWarrantyDaysInput,
                              taxPolicyInput: ruleTaxPolicyInput,
                              minFloorMajorInput: ruleMinFloorInput,
                              seedNote: seed,
                            },
                          );
                          setRuleTitleInput(draft.title);
                          setRuleClauseInput(draft.clauseText);
                        }
                        return nextOpen;
                      });
                      setSavedRuleSyncVerified(false);
                      setRuleSaveError(null);
                    }}
                  >
                    <span>📌 将本次改稿红线沉淀为长期报价规则</span>
                  </button>
                </div>

                {ruleCaptureOpen ? (
                  <section
                    className="bc-rule-capture-panel"
                    data-testid="commercial-rule-capture-panel"
                  >
                    <div className="bc-rule-capture-header">
                      <strong style={{ fontSize: "13px", color: "var(--text-primary)" }}>
                        ⚖️ 沉淀长期商业报价红线（保存即写入 SQLite 并同步 ~/.botcamp/MEMORY.md）
                      </strong>
                      <span className="bc-commercial-rules-card-badge">
                        {ruleCategory === "min_price_floor"
                          ? "🔒 仅内部底线预警（绝不写入对外报价单）"
                          : "📄 对外合同与报价编译条款"}
                      </span>
                    </div>

                    <div className="bc-rule-capture-grid">
                      <div className="bc-rule-capture-field">
                        <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                          红线类型
                        </label>
                        <select
                          className="bc-rule-capture-select"
                          data-testid="rule-capture-category-select"
                          value={ruleCategory}
                          onChange={(e) => {
                            const nextCat = e.target.value as CommercialRuleCategory;
                            setRuleCategory(nextCat);
                            setSavedRuleSyncVerified(false);
                            const draft = buildDefaultRuleDraftForCategory(
                              nextCat,
                              {
                                splitsInput: ruleSplitsInput,
                                freeRevisionsInput: ruleFreeRevisionsInput,
                                deliveryWeeksInput: ruleDeliveryWeeksInput,
                                handoverPolicy: ruleHandoverPolicy,
                                warrantyDaysInput: ruleWarrantyDaysInput,
                                taxPolicyInput: ruleTaxPolicyInput,
                                minFloorMajorInput: ruleMinFloorInput,
                                seedNote:
                                  lastRevisionNoteSeedRef.current ||
                                  reviseFeedback.trim() ||
                                  "",
                              },
                            );
                            setRuleTitleInput(draft.title);
                            setRuleClauseInput(draft.clauseText);
                            setRuleCustomEdited(false);
                          }}
                        >
                          <option value="payment_schedule">阶段付款比例（如 60/30/10）</option>
                          <option value="revision_cap">工期与免费修订轮次</option>
                          <option value="handover_condition">源码/源文件移交条件</option>
                          <option value="warranty_sla">质保期与税票说明</option>
                          <option value="scope_exclusion">明确不含项与免责边界</option>
                          <option value="min_price_floor">🔒 内部起接底价（仅内部预警）</option>
                        </select>
                      </div>

                      {ruleCategory === "payment_schedule" ? (
                        <div className="bc-rule-capture-field">
                          <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                            分期百分比（总和 100%）
                          </label>
                          <input
                            type="text"
                            className="bc-rule-capture-input"
                            data-testid="rule-capture-splits-input"
                            placeholder="如 60/30/10 或 70/30"
                            value={ruleSplitsInput}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setRuleSplitsInput(nextVal);
                              if (!ruleCustomEdited) {
                                const draft = buildDefaultRuleDraftForCategory(
                                  "payment_schedule",
                                  {
                                    splitsInput: nextVal,
                                    freeRevisionsInput: ruleFreeRevisionsInput,
                                    deliveryWeeksInput: ruleDeliveryWeeksInput,
                                    handoverPolicy: ruleHandoverPolicy,
                                    warrantyDaysInput: ruleWarrantyDaysInput,
                                    taxPolicyInput: ruleTaxPolicyInput,
                                    minFloorMajorInput: ruleMinFloorInput,
                                    seedNote: "",
                                  },
                                );
                                setRuleTitleInput(draft.title);
                                setRuleClauseInput(draft.clauseText);
                              }
                            }}
                          />
                        </div>
                      ) : null}

                      {ruleCategory === "revision_cap" ? (
                        <>
                          <div className="bc-rule-capture-field">
                            <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                              标准周数
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={52}
                              className="bc-rule-capture-input"
                              value={ruleDeliveryWeeksInput}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                setRuleDeliveryWeeksInput(nextVal);
                                if (!ruleCustomEdited) {
                                  const draft = buildDefaultRuleDraftForCategory(
                                    "revision_cap",
                                    {
                                      splitsInput: ruleSplitsInput,
                                      freeRevisionsInput: ruleFreeRevisionsInput,
                                      deliveryWeeksInput: nextVal,
                                      handoverPolicy: ruleHandoverPolicy,
                                      warrantyDaysInput: ruleWarrantyDaysInput,
                                      taxPolicyInput: ruleTaxPolicyInput,
                                      minFloorMajorInput: ruleMinFloorInput,
                                      seedNote: "",
                                    },
                                  );
                                  setRuleTitleInput(draft.title);
                                  setRuleClauseInput(draft.clauseText);
                                }
                              }}
                            />
                          </div>
                          <div className="bc-rule-capture-field">
                            <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                              免费修订轮次
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={10}
                              className="bc-rule-capture-input"
                              value={ruleFreeRevisionsInput}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                setRuleFreeRevisionsInput(nextVal);
                                if (!ruleCustomEdited) {
                                  const draft = buildDefaultRuleDraftForCategory(
                                    "revision_cap",
                                    {
                                      splitsInput: ruleSplitsInput,
                                      freeRevisionsInput: nextVal,
                                      deliveryWeeksInput: ruleDeliveryWeeksInput,
                                      handoverPolicy: ruleHandoverPolicy,
                                      warrantyDaysInput: ruleWarrantyDaysInput,
                                      taxPolicyInput: ruleTaxPolicyInput,
                                      minFloorMajorInput: ruleMinFloorInput,
                                      seedNote: "",
                                    },
                                  );
                                  setRuleTitleInput(draft.title);
                                  setRuleClauseInput(draft.clauseText);
                                }
                              }}
                            />
                          </div>
                        </>
                      ) : null}

                      {ruleCategory === "handover_condition" ? (
                        <div className="bc-rule-capture-field">
                          <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                            移交触发条件
                          </label>
                          <select
                            className="bc-rule-capture-select"
                            value={ruleHandoverPolicy}
                            onChange={(e) => {
                              const nextPolicy = e.target.value as
                                | "after_100pct_payment"
                                | "on_final_acceptance";
                              setRuleHandoverPolicy(nextPolicy);
                              if (!ruleCustomEdited) {
                                const draft = buildDefaultRuleDraftForCategory(
                                  "handover_condition",
                                  {
                                    splitsInput: ruleSplitsInput,
                                    freeRevisionsInput: ruleFreeRevisionsInput,
                                    deliveryWeeksInput: ruleDeliveryWeeksInput,
                                    handoverPolicy: nextPolicy,
                                    warrantyDaysInput: ruleWarrantyDaysInput,
                                    taxPolicyInput: ruleTaxPolicyInput,
                                    minFloorMajorInput: ruleMinFloorInput,
                                    seedNote: "",
                                  },
                                );
                                setRuleTitleInput(draft.title);
                                setRuleClauseInput(draft.clauseText);
                              }
                            }}
                          >
                            <option value="after_100pct_payment">100% 全款到账后移交源码</option>
                            <option value="on_final_acceptance">终验签署后移交交付物</option>
                          </select>
                        </div>
                      ) : null}

                      {ruleCategory === "warranty_sla" ? (
                        <>
                          <div className="bc-rule-capture-field">
                            <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                              免费缺陷质保天数
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={365}
                              className="bc-rule-capture-input"
                              value={ruleWarrantyDaysInput}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                setRuleWarrantyDaysInput(nextVal);
                                if (!ruleCustomEdited) {
                                  const draft = buildDefaultRuleDraftForCategory(
                                    "warranty_sla",
                                    {
                                      splitsInput: ruleSplitsInput,
                                      freeRevisionsInput: ruleFreeRevisionsInput,
                                      deliveryWeeksInput: ruleDeliveryWeeksInput,
                                      handoverPolicy: ruleHandoverPolicy,
                                      warrantyDaysInput: nextVal,
                                      taxPolicyInput: ruleTaxPolicyInput,
                                      minFloorMajorInput: ruleMinFloorInput,
                                      seedNote: "",
                                    },
                                  );
                                  setRuleTitleInput(draft.title);
                                  setRuleClauseInput(draft.clauseText);
                                }
                              }}
                            />
                          </div>
                          <div className="bc-rule-capture-field">
                            <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                              税票口径说明
                            </label>
                            <input
                              type="text"
                              className="bc-rule-capture-input"
                              value={ruleTaxPolicyInput}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                setRuleTaxPolicyInput(nextVal);
                                if (!ruleCustomEdited) {
                                  const draft = buildDefaultRuleDraftForCategory(
                                    "warranty_sla",
                                    {
                                      splitsInput: ruleSplitsInput,
                                      freeRevisionsInput: ruleFreeRevisionsInput,
                                      deliveryWeeksInput: ruleDeliveryWeeksInput,
                                      handoverPolicy: ruleHandoverPolicy,
                                      warrantyDaysInput: ruleWarrantyDaysInput,
                                      taxPolicyInput: nextVal,
                                      minFloorMajorInput: ruleMinFloorInput,
                                      seedNote: "",
                                    },
                                  );
                                  setRuleTitleInput(draft.title);
                                  setRuleClauseInput(draft.clauseText);
                                }
                              }}
                            />
                          </div>
                        </>
                      ) : null}

                      {ruleCategory === "min_price_floor" ? (
                        <div className="bc-rule-capture-field">
                          <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                            内部起接底价（元 RMB）
                          </label>
                          <input
                            type="number"
                            min={0}
                            step={1000}
                            className="bc-rule-capture-input"
                            data-testid="rule-capture-floor-input"
                            value={ruleMinFloorInput}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setRuleMinFloorInput(nextVal);
                              if (!ruleCustomEdited) {
                                const draft = buildDefaultRuleDraftForCategory(
                                  "min_price_floor",
                                  {
                                    splitsInput: ruleSplitsInput,
                                    freeRevisionsInput: ruleFreeRevisionsInput,
                                    deliveryWeeksInput: ruleDeliveryWeeksInput,
                                    handoverPolicy: ruleHandoverPolicy,
                                    warrantyDaysInput: ruleWarrantyDaysInput,
                                    taxPolicyInput: ruleTaxPolicyInput,
                                    minFloorMajorInput: nextVal,
                                    seedNote: "",
                                  },
                                );
                                setRuleTitleInput(draft.title);
                                setRuleClauseInput(draft.clauseText);
                              }
                            }}
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="bc-rule-capture-grid">
                      <div className="bc-rule-capture-field">
                        <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                          规则名称
                        </label>
                        <input
                          type="text"
                          className="bc-rule-capture-input"
                          data-testid="rule-capture-title-input"
                          value={ruleTitleInput}
                          onChange={(e) => {
                            setRuleCustomEdited(true);
                            setRuleTitleInput(e.target.value);
                          }}
                        />
                      </div>
                      <div className="bc-rule-capture-field">
                        <label style={{ fontSize: "11.5px", fontWeight: 650 }}>
                          条款正文 / 红线说明
                        </label>
                        <input
                          type="text"
                          className="bc-rule-capture-input"
                          data-testid="rule-capture-clause-input"
                          value={ruleClauseInput}
                          onChange={(e) => {
                            setRuleCustomEdited(true);
                            setRuleClauseInput(e.target.value);
                          }}
                        />
                      </div>
                    </div>

                    {ruleSaveError ? (
                      <div style={{ fontSize: "12px", color: "var(--accent-rose, #dc2626)" }}>
                        {ruleSaveError}
                      </div>
                    ) : null}

                    {savedRuleSyncVerified ? (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          flexWrap: "wrap",
                          fontSize: "12px",
                          fontWeight: 680,
                          color: "var(--accent-green)",
                        }}
                      >
                        <span>✅ 已保存至商业红线库并原子同步 MEMORY.md</span>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="recompile-after-rule-save-btn"
                          disabled={
                            recompilingProposal ||
                            ((clientAcceptanceLoading ||
                              clientAcceptanceLoadError !== null) &&
                              clientAcceptance === null) ||
                            (clientAcceptance?.acceptance_state ===
                              "accepted_current" &&
                              !forceSupersedeBaseContract)
                          }
                          onClick={() => {
                            if (recompilingProposal) return;
                            if (
                              (clientAcceptanceLoading ||
                                clientAcceptanceLoadError !== null) &&
                              clientAcceptance === null
                            ) {
                              onNotifyToast?.(
                                "正在校验客户签批锁定状态，请稍候重试",
                              );
                              return;
                            }
                            if (
                              clientAcceptance?.acceptance_state ===
                                "accepted_current" &&
                              !forceSupersedeBaseContract
                            ) {
                              onNotifyToast?.(
                                "当前主合同已签署锁定，新红线将对后续新单自动生效（避免覆盖已签主合同）",
                              );
                              return;
                            }
                            const targetTaskId = task.task_id;
                            const originOwnerHandle =
                              activeOwnerHandleRef.current;
                            const trimmedAmt = compilerAmountInput.trim();
                            const parsedMajor =
                              trimmedAmt.length > 0
                                ? Number.parseFloat(trimmedAmt)
                                : null;
                            const parsedWeeks = Math.max(
                              1,
                              Math.min(
                                52,
                                Number.parseInt(compilerWeeksInput, 10) || 4,
                              ),
                            );
                            setRecompilingProposal(true);
                            void platformApi
                              .recompileTaskProposal(targetTaskId, {
                                quoted_total_minor:
                                  parsedMajor !== null && !Number.isNaN(parsedMajor)
                                    ? Math.round(parsedMajor * 100)
                                    : null,
                                quoted_currency: compilerCurrency,
                                delivery_weeks: parsedWeeks,
                                ...(disabledRuleIds.length > 0
                                  ? { disabled_rule_ids: disabledRuleIds }
                                  : {}),
                                ...(clientAcceptance?.acceptance_state ===
                                  "accepted_current" &&
                                forceSupersedeBaseContract
                                  ? { force_supersede_base_contract: true }
                                  : {}),
                              })
                              .then((res) => {
                                if (
                                  activeOwnerHandleRef.current !==
                                  originOwnerHandle
                                ) {
                                  return;
                                }
                                if (activeWorkbenchTaskIdRef.current === targetTaskId) {
                                  compilerDirtyRef.current = false;
                                  setCompilation(res.compilation);
                                  setLocalAcceptanceReloadTick((n) => n + 1);
                                }
                                onTaskRecompiled?.(
                                  res.task,
                                  originOwnerHandle,
                                );
                                onNotifyToast?.(
                                  `🔄 新红线已套用，方案已重编升至 v${String(res.task.revision)}`,
                                );
                              })
                              .catch((err) => {
                                if (
                                  activeOwnerHandleRef.current !==
                                  originOwnerHandle
                                ) {
                                  return;
                                }
                                onNotifyToast?.(
                                  err instanceof Error
                                    ? err.message
                                    : "立即重编方案失败",
                                );
                              })
                              .finally(() => {
                                if (
                                  activeOwnerHandleRef.current ===
                                    originOwnerHandle &&
                                  activeWorkbenchTaskIdRef.current ===
                                    targetTaskId
                                ) {
                                  setRecompilingProposal(false);
                                }
                              });
                          }}
                        >
                          <span>
                            {recompilingProposal ? "重编中…" : "🔄 立即重编本方案"}
                          </span>
                        </button>
                      </div>
                    ) : null}

                    <div className="bc-rule-capture-actions">
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        onClick={() => setRuleCaptureOpen(false)}
                      >
                        收起
                      </button>
                      <button
                        type="button"
                        className="bc-btn sm primary"
                        data-testid="save-commercial-rule-btn"
                        disabled={
                          savingCommercialRule ||
                          ruleTitleInput.trim().length === 0 ||
                          ruleClauseInput.trim().length === 0
                        }
                        onClick={() => {
                          if (savingCommercialRule) return;
                          if (ruleCategory === "payment_schedule") {
                            const parsedSplits =
                              parsePaymentSplitsInput(ruleSplitsInput);
                            if (!parsedSplits) {
                              setRuleSaveError(
                                "分期百分比需为正整数且总和等于 100%（例如 60/30/10 或 70/30）",
                              );
                              return;
                            }
                          }
                          const computedDraft = buildDefaultRuleDraftForCategory(
                            ruleCategory,
                            {
                              splitsInput: ruleSplitsInput,
                              freeRevisionsInput: ruleFreeRevisionsInput,
                              deliveryWeeksInput: ruleDeliveryWeeksInput,
                              handoverPolicy: ruleHandoverPolicy,
                              warrantyDaysInput: ruleWarrantyDaysInput,
                              taxPolicyInput: ruleTaxPolicyInput,
                              minFloorMajorInput: ruleMinFloorInput,
                              seedNote: ruleClauseInput,
                            },
                          );
                          setSavingCommercialRule(true);
                          setRuleSaveError(null);
                          void platformApi
                            .upsertCommercialRule({
                              category: ruleCategory,
                              title: ruleTitleInput.trim(),
                              clause_text: ruleClauseInput.trim(),
                              visibility: computedDraft.visibility,
                              enabled: true,
                              effect: computedDraft.effect,
                              source_task_id: task.task_id,
                            })
                            .then((res) => {
                              const syncedToMemory = Boolean(
                                res.overview.memory_synced || res.rule.memory_synced,
                              );
                              setSavedRuleSyncVerified(syncedToMemory);
                              setCompilerReloadTick((n) => n + 1);
                              onCommercialRulesChanged?.();
                              onNotifyToast?.(
                                syncedToMemory
                                  ? `✅ 已沉淀商业红线「${res.rule.title}」并同步 MEMORY.md`
                                  : `✅ 已沉淀商业红线「${res.rule.title}」（已落库生效，待本机同步 MEMORY.md）`,
                              );
                            })
                            .catch((err) => {
                              const msg =
                                err instanceof Error
                                  ? err.message
                                  : "保存商业报价红线失败";
                              setRuleSaveError(msg);
                              onNotifyToast?.(msg);
                            })
                            .finally(() => setSavingCommercialRule(false));
                        }}
                      >
                        <span>
                          {savingCommercialRule
                            ? "保存并同步中…"
                            : "💾 保存至商业红线库（同步 MEMORY.md）"}
                        </span>
                      </button>
                    </div>
                  </section>
                ) : null}
              </>
            ) : null}

            {!isBlockedNonOwnerApproval &&
            (task.artifacts.length > 0 || clientAcceptance !== null) &&
            (task.status === "delivered" ||
              task.status === "accepted" ||
              task.status === "waiting_approval" ||
              clientAcceptance !== null) ? (
              <section
                className="bc-client-accept-panel"
                data-testid="client-acceptance-panel"
              >
                <div className="bc-client-accept-panel-header">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="bc-client-accept-panel-title">
                      <span>✍️ 客户专属合作空间 (/?deal=) · 免登录签批与履约控台</span>
                    </div>
                    <div className="bc-client-accept-panel-sub">
                      绑定当前方案 v{String(task.revision)} 与正文 SHA-256 指纹 · 支持三档选配锁单、独立变更增补单 Δ、里程碑到账核销与 402 款清交付保险箱
                    </div>
                  </div>
                </div>

                {!isPreviewingHistoricalSnapshot && clientAcceptanceLoadError ? (
                  <div
                    className="bc-client-accept-status-banner is-revoked"
                    data-testid="client-acceptance-load-error"
                  >
                    <div>
                      ⚠️{" "}
                      {clientAcceptance
                        ? `刷新最新签批状态失败（当前暂展示上次缓存）：${clientAcceptanceLoadError}`
                        : `读取签批台账失败：${clientAcceptanceLoadError}`}
                    </div>
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="retry-client-acceptance-btn"
                        onClick={() => {
                          setClientAcceptanceLoadError(null);
                          setLocalAcceptanceReloadTick((n) => n + 1);
                        }}
                      >
                        🔄 重试加载签批台账
                      </button>
                    </div>
                  </div>
                ) : null}

                {(() => {
                  if (isPreviewingHistoricalSnapshot && activeHistoricalSnapshot) {
                    return (
                      <div
                        className="bc-client-accept-status-banner is-stale_version"
                        data-testid="client-acceptance-status-banner"
                      >
                        <div style={{ fontWeight: 720 }}>
                          当前为历史版本 v{String(activeHistoricalSnapshot.revision)}{" "}
                          只读快照 · 返回最新版 v{String(task.revision)} 后可生成或发送客户签批外链
                        </div>
                        <div style={{ marginTop: 4 }}>
                          <button
                            type="button"
                            className="bc-btn sm"
                            onClick={() => {
                              setHistoryPreviewVariantId(null);
                              setPreviewRevision(null);
                            }}
                          >
                            返回最新版 v{String(task.revision)}
                          </button>
                        </div>
                      </div>
                    );
                  }
                  if (clientAcceptanceLoading && !clientAcceptance) {
                    return (
                      <div
                        className="bc-client-accept-status-banner"
                        data-testid="client-acceptance-status-banner"
                      >
                        正在读取当前方案的外部客户签批台账…
                      </div>
                    );
                  }
                  if (clientAcceptanceLoadError && !clientAcceptance) {
                    return null;
                  }
                  if (!clientAcceptance) {
                    return (
                      <div
                        className="bc-client-accept-status-banner"
                        data-testid="client-acceptance-status-banner"
                      >
                        尚未开启客户签批外链 · 生成后可直接发给微信或邮件客户，零注册在线核对正文并签署确认
                      </div>
                    );
                  }
                  if (clientAcceptance.status === "revoked") {
                    return (
                      <div
                        className="bc-client-accept-status-banner is-revoked"
                        data-testid="client-acceptance-status-banner"
                      >
                        <span>
                          🚫 外部客户签批外链已停用（客户访问将提示链接已失效，可随时重新开启）
                        </span>
                      </div>
                    );
                  }
                  const latest = clientAcceptance.latest_receipt;
                  if (clientAcceptance.acceptance_state === "accepted_current") {
                    const lockedSha =
                      latest?.content_sha256 ??
                      clientAcceptance.current_content_sha256;
                    return (
                      <div
                        className="bc-client-accept-status-banner is-accepted_current"
                        data-testid="client-acceptance-status-banner"
                      >
                        <div style={{ fontWeight: 740 }}>
                          ✅ 客户已签字锁定 v
                          {String(
                            latest?.revision ?? clientAcceptance.current_revision,
                          )}
                        </div>
                        <div>
                          签署人：{latest?.signer_name ?? "外部客户"}
                          {latest?.signer_org ? `（${latest.signer_org}）` : ""}
                          {" · 联系方式："}
                          {latest?.signer_contact ?? "—"}
                          {latest?.receipt_code
                            ? ` · 回执号 #${latest.receipt_code}`
                            : ""}
                        </div>
                        {latest?.note ? (
                          <div className="bc-client-accept-note-quote">
                            客户签署备注：「{latest.note}」
                          </div>
                        ) : null}
                        <div className="bc-client-accept-hash-row">
                          <span
                            className="bc-client-accept-hash-pill"
                            title={lockedSha}
                          >
                            SHA-256 指纹：{lockedSha}
                          </span>
                        </div>
                      </div>
                    );
                  }
                  if (clientAcceptance.acceptance_state === "stale_version") {
                    return (
                      <div
                        className="bc-client-accept-status-banner is-stale_version"
                        data-testid="client-acceptance-status-banner"
                      >
                        <div style={{ fontWeight: 740 }}>
                          ⚠️ 正文已升至 v
                          {String(clientAcceptance.current_revision)}
                          ，旧版签批
                          {latest
                            ? `（v${String(latest.revision)} · #${latest.receipt_code}）`
                            : ""}
                          已自动归档失效，请发客户重签
                        </div>
                        <div className="bc-client-accept-hash-row">
                          <span
                            className="bc-client-accept-hash-pill"
                            title={clientAcceptance.current_content_sha256}
                          >
                            新版 SHA-256：
                            {clientAcceptance.current_content_sha256.slice(0, 16)}
                            …
                          </span>
                        </div>
                      </div>
                    );
                  }
                  if (
                    clientAcceptance.acceptance_state === "revision_requested"
                  ) {
                    const feedbackNote =
                      latest?.note?.trim() || "客户请求按反馈调整方案条款";
                    return (
                      <div
                        className="bc-client-accept-status-banner is-revision_requested"
                        data-testid="client-acceptance-status-banner"
                      >
                        <div style={{ fontWeight: 740 }}>
                          📝 客户提了修改意见：「{feedbackNote}」
                        </div>
                        {latest ? (
                          <div style={{ fontSize: "11.5px", opacity: 0.9 }}>
                            反馈人：{latest.signer_name}
                            {latest.signer_org ? `（${latest.signer_org}）` : ""}
                            {" · "}
                            {latest.signer_contact}
                            {" · 回执号 #"}
                            {latest.receipt_code}
                          </div>
                        ) : null}
                        {!isPreviewingHistoricalSnapshot ? (
                          <div style={{ marginTop: 4 }}>
                            <button
                              type="button"
                              className="bc-btn sm primary"
                              data-testid="revise-from-client-feedback-btn"
                              disabled={revisingFromClientNote}
                              onClick={() => {
                                if (revisingFromClientNote) return;
                                const targetTaskId = task.task_id;
                                const originEpoch = ownerEpochSeqRef.current;
                                const originOwner = activeOwnerHandleRef.current;
                                const opSeq = ++clientReviseOpSeqRef.current;
                                const isClientReviseCurrent = (): boolean =>
                                  mountedRef.current &&
                                  clientReviseOpSeqRef.current === opSeq &&
                                  ownerEpochSeqRef.current === originEpoch &&
                                  activeOwnerHandleRef.current ===
                                    originOwner &&
                                  activeWorkbenchTaskIdRef.current ===
                                    targetTaskId;
                                const reviseHandler =
                                  onRequestTaskRevision ?? onReviseTask;
                                const promptText = `请根据外部客户签批回执${latest?.receipt_code ? `（#${latest.receipt_code}）` : ""}的修改意见修订当前方案与报价明细（反馈人：${latest?.signer_name ?? "外部客户"}）：\n${feedbackNote}`;
                                setRevisingFromClientNote(true);
                                setClientAcceptanceError(null);
                                void (async () => {
                                  try {
                                    if (
                                      task.status === "accepted" &&
                                      onReopenTask
                                    ) {
                                      await Promise.resolve(
                                        onReopenTask(targetTaskId),
                                      );
                                    }
                                    if (!isClientReviseCurrent()) {
                                      return;
                                    }
                                    await reviseHandler(
                                      targetTaskId,
                                      promptText,
                                    );
                                    if (!isClientReviseCurrent()) {
                                      return;
                                    }
                                    onNotifyToast?.(
                                      "⚡ 已按客户签批反馈发起修订，新版生成后旧回执将自动归档",
                                    );
                                  } catch (err) {
                                    if (
                                      !isClientReviseCurrent() ||
                                      (err instanceof Error &&
                                        err.name === "AbortError")
                                    ) {
                                      return;
                                    }
                                    const errMsg =
                                      err instanceof Error
                                        ? err.message
                                        : "按客户意见生成修订版失败";
                                    setClientAcceptanceError(errMsg);
                                    onNotifyToast?.(errMsg);
                                  } finally {
                                    if (
                                      mountedRef.current &&
                                      clientReviseOpSeqRef.current === opSeq &&
                                      ownerEpochSeqRef.current ===
                                        originEpoch &&
                                      activeWorkbenchTaskIdRef.current ===
                                        targetTaskId
                                    ) {
                                      setRevisingFromClientNote(false);
                                    }
                                  }
                                })();
                              }}
                            >
                              <span>
                                {revisingFromClientNote
                                  ? "正在按客户意见生成修订版…"
                                  : "⚡ 按客户意见一键生成修订版"}
                              </span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  }
                  return (
                    <div
                      className="bc-client-accept-status-banner"
                      data-testid="client-acceptance-status-banner"
                    >
                      <div style={{ fontWeight: 680 }}>
                        ⏳ 待客户签批（已浏览{" "}
                        {String(clientAcceptance.views_count)} 次）
                      </div>
                      <div className="bc-client-accept-hash-row">
                        <span>
                          待签版本 v{String(clientAcceptance.current_revision)}
                        </span>
                        <span
                          className="bc-client-accept-hash-pill"
                          title={clientAcceptance.current_content_sha256}
                        >
                          SHA-256：
                          {clientAcceptance.current_content_sha256.slice(0, 16)}…
                        </span>
                        <span className="bc-client-accept-hash-pill">
                          {clientAcceptance.deal_path ||
                            `/?deal=${clientAcceptance.token}`}
                        </span>
                      </div>
                    </div>
                  );
                })()}

                {clientAcceptanceError ? (
                  <div
                    style={{
                      fontSize: "12px",
                      color: "var(--accent-rose, #dc2626)",
                    }}
                  >
                    {clientAcceptanceError}
                  </div>
                ) : null}

                {!isPreviewingHistoricalSnapshot && isDrawerLoopbackHost() ? (
                  <div
                    data-testid="deal-loopback-warning"
                    style={{
                      padding: "8px 11px",
                      borderRadius: 9,
                      background: "rgba(245, 158, 11, 0.11)",
                      border: "1px solid rgba(245, 158, 11, 0.36)",
                      fontSize: "12px",
                      color: "var(--text-primary)",
                      lineHeight: 1.5,
                    }}
                  >
                    ⚠️ 检测到当前为本机回环地址（
                    <code>
                      {typeof window !== "undefined"
                        ? window.location.hostname
                        : "localhost"}
                    </code>
                    ），直接发送裸链接外部手机微信无法打开。外发客户请部署公网域名，或点下方
                    <strong>「🖨️ 一键导出/打印高清报价确认单」</strong>
                    存为 PDF 微信直发！
                  </div>
                ) : null}

                {!isPreviewingHistoricalSnapshot ? (
                <div className="bc-client-accept-actions">
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="generate-client-acceptance-link-btn"
                    disabled={clientAcceptanceBusy}
                    onClick={() => {
                      if (clientAcceptanceBusy) return;
                      const targetTaskId = task.task_id;
                      if (
                        clientAcceptance &&
                        clientAcceptance.status === "active"
                      ) {
                        const originEpoch = ownerEpochSeqRef.current;
                        const originOwner = activeOwnerHandleRef.current;
                        const isDealCopyCurrent = (): boolean =>
                          mountedRef.current &&
                          ownerEpochSeqRef.current === originEpoch &&
                          activeOwnerHandleRef.current === originOwner &&
                          activeWorkbenchTaskIdRef.current === targetTaskId;
                        const sharePath =
                          clientAcceptance.deal_path ||
                          `/?deal=${clientAcceptance.token}`;
                        const fullUrl =
                          typeof window !== "undefined"
                            ? `${window.location.origin}${sharePath}`
                            : sharePath;
                        void copyDrawerTextWithFallback(
                          fullUrl,
                          isDealCopyCurrent,
                        ).then((ok) => {
                          if (!isDealCopyCurrent()) return;
                          if (ok) {
                            armClientAcceptanceCopiedBadge();
                            onNotifyToast?.(
                              isDrawerLoopbackHost()
                                ? "⚠️ 已复制本机预览合作空间链接（仅供本机测试，微信外发请用右侧打印高清报价单）"
                                : "🔗 已复制客户专属合作空间链接 (/?deal=)，可直接发送至微信或邮件",
                            );
                          } else {
                            onNotifyToast?.(
                              `请手动复制合作空间路径：${sharePath}`,
                            );
                          }
                        });
                        return;
                      }
                      const originEpoch = ownerEpochSeqRef.current;
                      const originOwner = activeOwnerHandleRef.current;
                      const acceptLinkScopeKey = `${String(originEpoch)}::${targetTaskId}`;
                      const linkOpId = ++acceptLinkOpCounterRef.current;
                      acceptLinkOpByScopeRef.current.set(
                        acceptLinkScopeKey,
                        linkOpId,
                      );
                      const mutId = beginTaskAcceptanceMutation(targetTaskId);
                      let mutFailed = false;
                      setClientAcceptanceBusy(true);
                      setClientAcceptanceError(null);
                      void platformApi
                        .upsertTaskClientAcceptanceLink(targetTaskId, {
                          status: "active",
                        })
                        .then(async (res) => {
                          const isMutStillCurrent = (): boolean =>
                            mountedRef.current &&
                            ownerEpochSeqRef.current === originEpoch &&
                            activeOwnerHandleRef.current === originOwner &&
                            acceptLinkOpByScopeRef.current.get(
                              acceptLinkScopeKey,
                            ) === linkOpId;
                          if (!isMutStillCurrent()) {
                            return;
                          }
                          if (
                            activeWorkbenchTaskIdRef.current === targetTaskId
                          ) {
                            setClientAcceptance(res.acceptance);
                          }
                          const sharePath =
                            res.acceptance.deal_path ||
                            `/?deal=${res.acceptance.token}`;
                          const fullUrl =
                            typeof window !== "undefined"
                              ? `${window.location.origin}${sharePath}`
                              : sharePath;
                          const isDealCopyCurrent = (): boolean =>
                            isMutStillCurrent() &&
                            activeWorkbenchTaskIdRef.current === targetTaskId;
                          const copiedOk = await copyDrawerTextWithFallback(
                            fullUrl,
                            isDealCopyCurrent,
                          );
                          if (!isDealCopyCurrent()) {
                            return;
                          }
                          if (copiedOk) {
                            armClientAcceptanceCopiedBadge();
                            onNotifyToast?.(
                              isDrawerLoopbackHost()
                                ? "⚠️ 已生成本机合作空间预览链接（外发微信客户请点「一键导出/打印高清报价确认单」）"
                                : "🚀 已生成并复制客户专属合作空间链接 (/?deal=)，发给客户即可在线选配签署与履约",
                            );
                          } else {
                            onNotifyToast?.(
                              `客户合作空间链接已生成（${sharePath}），点击按钮即可一键复制`,
                            );
                          }
                        })
                        .catch((err) => {
                          mutFailed = true;
                          if (
                            !mountedRef.current ||
                            ownerEpochSeqRef.current !== originEpoch ||
                            activeOwnerHandleRef.current !== originOwner ||
                            acceptLinkOpByScopeRef.current.get(
                              acceptLinkScopeKey,
                            ) !== linkOpId
                          ) {
                            return;
                          }
                          const errMsg =
                            err instanceof Error
                              ? err.message
                              : "生成客户签批外链失败";
                          if (
                            activeWorkbenchTaskIdRef.current === targetTaskId
                          ) {
                            setClientAcceptanceError(errMsg);
                            onNotifyToast?.(errMsg);
                          }
                        })
                        .finally(() => {
                          if (
                            acceptLinkOpByScopeRef.current.get(
                              acceptLinkScopeKey,
                            ) === linkOpId
                          ) {
                            acceptLinkOpByScopeRef.current.delete(
                              acceptLinkScopeKey,
                            );
                            if (
                              mountedRef.current &&
                              ownerEpochSeqRef.current === originEpoch &&
                              activeWorkbenchTaskIdRef.current === targetTaskId
                            ) {
                              setClientAcceptanceBusy(false);
                            }
                          }
                          endTaskAcceptanceMutation(
                            targetTaskId,
                            mutId,
                            mutFailed,
                          );
                        });
                    }}
                  >
                    <span>
                      {clientAcceptanceBusy
                        ? "生成合作空间中…"
                        : clientAcceptanceCopied
                          ? "✅ 已复制客户合作空间链接 (/?deal=)"
                          : clientAcceptance &&
                              clientAcceptance.status === "active"
                            ? "🔗 复制客户合作空间链接 (/?deal=)"
                            : "🚀 生成并复制客户合作空间链接 (/?deal=)"}
                    </span>
                  </button>

                  {clientAcceptance && clientAcceptance.status === "active" ? (
                    <button
                      type="button"
                      className="bc-btn sm"
                      data-testid="preview-client-acceptance-btn"
                      onClick={() => {
                        if (typeof window !== "undefined") {
                          const sharePath =
                            clientAcceptance.deal_path ||
                            `/?deal=${clientAcceptance.token}`;
                          window.open(
                            sharePath,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }
                      }}
                    >
                      <span>👁️ 打开合作空间</span>
                    </button>
                  ) : null}

                  {paperDoc ? (
                    <button
                      type="button"
                      className="bc-btn sm"
                      data-testid="print-deal-quote-sheet-btn"
                      onClick={() => {
                        const canonicalPrimaryContent =
                          task.artifacts[0]?.content ?? null;
                        const isCanonicalPrimaryView =
                          canonicalPrimaryContent !== null &&
                          paperDoc.content === canonicalPrimaryContent &&
                          effectivePreviewVariantId === null &&
                          selectedArtifactIdx === 0 &&
                          clientAcceptance?.current_revision === task.revision;
                        openPrintableQuoteSheet({
                          title: task.title,
                          revision: displayedRevision,
                          hostName: me?.display_name || "主理人",
                          sha256: isCanonicalPrimaryView
                            ? (clientAcceptance?.current_content_sha256 ?? null)
                            : null,
                          isPreviewDraft: !isCanonicalPrimaryView,
                          markdownBody: paperDoc.content,
                        });
                      }}
                    >
                      <Printer size={13} />
                      <span>🖨️ 一键导出/打印高清报价确认单</span>
                    </button>
                  ) : null}

                  {clientAcceptance ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="toggle-client-acceptance-status-btn"
                      disabled={clientAcceptanceBusy}
                      onClick={() => {
                        if (clientAcceptanceBusy) return;
                        const targetTaskId = task.task_id;
                        const originEpoch = ownerEpochSeqRef.current;
                        const originOwner = activeOwnerHandleRef.current;
                        const nextStatus =
                          clientAcceptance.status === "active"
                            ? "revoked"
                            : "active";
                        const acceptLinkScopeKey = `${String(originEpoch)}::${targetTaskId}`;
                        const linkOpId = ++acceptLinkOpCounterRef.current;
                        acceptLinkOpByScopeRef.current.set(
                          acceptLinkScopeKey,
                          linkOpId,
                        );
                        const mutId = beginTaskAcceptanceMutation(targetTaskId);
                        let mutFailed = false;
                        const isToggleStillCurrent = (): boolean =>
                          mountedRef.current &&
                          ownerEpochSeqRef.current === originEpoch &&
                          activeOwnerHandleRef.current === originOwner &&
                          acceptLinkOpByScopeRef.current.get(
                            acceptLinkScopeKey,
                          ) === linkOpId;
                        setClientAcceptanceBusy(true);
                        setClientAcceptanceError(null);
                        void platformApi
                          .upsertTaskClientAcceptanceLink(targetTaskId, {
                            status: nextStatus,
                          })
                          .then((res) => {
                            if (!isToggleStillCurrent()) {
                              return;
                            }
                            if (
                              activeWorkbenchTaskIdRef.current === targetTaskId
                            ) {
                              setClientAcceptance(res.acceptance);
                              onNotifyToast?.(
                                nextStatus === "revoked"
                                  ? "已停用该方案的外部客户签批外链"
                                  : "已重新开启外部客户签批外链",
                              );
                            }
                          })
                          .catch((err) => {
                            mutFailed = true;
                            if (!isToggleStillCurrent()) {
                              return;
                            }
                            const errMsg =
                              err instanceof Error
                                ? err.message
                                : "更新签批外链状态失败";
                            if (
                              activeWorkbenchTaskIdRef.current === targetTaskId
                            ) {
                              setClientAcceptanceError(errMsg);
                              onNotifyToast?.(errMsg);
                            }
                          })
                          .finally(() => {
                            if (
                              acceptLinkOpByScopeRef.current.get(
                                acceptLinkScopeKey,
                              ) === linkOpId
                            ) {
                              acceptLinkOpByScopeRef.current.delete(
                                acceptLinkScopeKey,
                              );
                              if (
                                mountedRef.current &&
                                ownerEpochSeqRef.current === originEpoch &&
                                activeWorkbenchTaskIdRef.current ===
                                  targetTaskId
                              ) {
                                setClientAcceptanceBusy(false);
                              }
                            }
                            endTaskAcceptanceMutation(
                              targetTaskId,
                              mutId,
                              mutFailed,
                            );
                          });
                      }}
                    >
                      <span>
                        {clientAcceptance.status === "active"
                          ? "停用外链"
                          : "重开外链"}
                      </span>
                    </button>
                  ) : null}
                </div>
                ) : null}

                {clientAcceptance &&
                !isPreviewingHistoricalSnapshot &&
                (clientAcceptance.acceptance_state === "accepted_current" ||
                  (clientAcceptance.change_orders?.length ?? 0) > 0 ||
                  (clientAcceptance.milestones?.length ?? 0) > 0 ||
                  (clientAcceptance.escrow_assets?.length ?? 0) > 0) ? (
                  (() => {
                    const establishedContractCurrency =
                      clientAcceptance.milestones?.[0]?.currency ||
                      clientAcceptance.change_orders?.[0]?.currency ||
                      compilation?.quoted_currency ||
                      "CNY";
                    return (
                  <div
                    data-testid="post-signature-fulfillment-console"
                    style={{
                      marginTop: 10,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                    }}
                  >
                    <div
                      style={{
                        padding: "8px 11px",
                        borderRadius: 9,
                        background: "var(--bg-elevated)",
                        border: "1px solid var(--border-subtle)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                        fontSize: "12px",
                      }}
                    >
                      <span>
                        <strong>🛡️ 签后履约与毛利保护控台</strong>
                        {" · 免费微调额度已用 "}
                        <strong>
                          {String(
                            clientAcceptance.post_lock_revisions_used ?? 0,
                          )}
                          {" / "}
                          {String(
                            clientAcceptance.max_free_revisions ??
                              compilation?.max_free_revisions ??
                              1,
                          )}
                        </strong>
                        {" 轮"}
                      </span>
                      <span style={{ display: "inline-flex", gap: 10, flexWrap: "wrap" }}>
                        {clientAcceptance.effective_contract_total_minor !==
                          undefined &&
                        clientAcceptance.effective_contract_total_minor !==
                          null ? (
                          <span>
                            生效合同总额：
                            <strong>
                              {formatDrawerMoneyMinor(
                                clientAcceptance.effective_contract_total_minor,
                                establishedContractCurrency,
                              )}
                            </strong>
                          </span>
                        ) : null}
                        <span>
                          已核销实收：
                          <strong style={{ color: "var(--accent-green)" }}>
                            {formatDrawerMoneyMinor(
                              clientAcceptance.paid_verified_total_minor ?? 0,
                              establishedContractCurrency,
                            )}
                          </strong>
                        </span>
                      </span>
                    </div>

                    {/* ① Scope Change Order Δ Panel */}
                    <div
                      data-testid="owner-change-orders-panel"
                      style={{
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
                          fontSize: "12.5px",
                          fontWeight: 750,
                          color: "var(--text-primary)",
                        }}
                      >
                        ➕ 发起范围变更增补单 (Change Order Δ · 不作废原主合同)
                      </div>

                      {(clientAcceptance.change_orders ?? []).length > 0 ? (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                            fontSize: "12px",
                          }}
                        >
                          {(clientAcceptance.change_orders ?? []).map((co) => (
                            <div
                              key={co.change_order_id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                flexWrap: "wrap",
                                padding: "6px 8px",
                                borderRadius: 8,
                                background: "var(--bg-surface, #fff)",
                                border: "1px solid var(--border-subtle)",
                              }}
                            >
                              <span>
                                <strong>{co.change_order_code}</strong> ·{" "}
                                {co.title} ·{" "}
                                <strong>
                                  {co.delta_amount_minor >= 0 ? "+" : "-"}
                                  {formatDrawerMoneyMinor(
                                    Math.abs(co.delta_amount_minor),
                                    co.currency,
                                  )}
                                </strong>
                                {co.delta_delivery_weeks > 0
                                  ? ` · 顺延 +${String(co.delta_delivery_weeks)} 周`
                                  : ""}
                              </span>
                              <span
                                style={{
                                  fontWeight: 680,
                                  color:
                                    co.status === "accepted_locked"
                                      ? "var(--accent-green)"
                                      : co.status === "declined"
                                        ? "var(--text-muted)"
                                        : "var(--accent-amber, #b45309)",
                                }}
                              >
                                {co.status === "accepted_locked"
                                  ? `✅ 已签锁${co.receipt_code ? ` #${co.receipt_code}` : ""}`
                                  : co.status === "declined"
                                    ? "客户暂不增补（主合同仍有效）"
                                    : "⏳ 待客户在合作空间确认"}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns:
                            "repeat(auto-fit, minmax(135px, 1fr))",
                          gap: 7,
                        }}
                      >
                        <input
                          type="text"
                          className="bc-proposal-compiler-input"
                          data-testid="co-title-input"
                          placeholder="增补项标题（如：新增小程序端 SSO）"
                          value={coTitleInput}
                          onChange={(e) => setCoTitleInput(e.target.value)}
                        />
                        <select
                          className="bc-proposal-compiler-input"
                          data-testid="co-reason-select"
                          value={coReasonKind}
                          onChange={(e) =>
                            setCoReasonKind(
                              e.target.value as CommercialChangeOrderReasonKind,
                            )
                          }
                        >
                          <option value="scope_addition">新增需求范围</option>
                          <option value="exceeded_free_revisions">
                            超出免费改稿额度
                          </option>
                          <option value="schedule_expedite">紧急加急排期</option>
                          <option value="spec_reduction">范围核减调整</option>
                        </select>
                        <input
                          type="number"
                          step="0.01"
                          className="bc-proposal-compiler-input"
                          data-testid="co-delta-amount-input"
                          placeholder={`增补金额 (${establishedContractCurrency})`}
                          value={coDeltaAmountInput}
                          onChange={(e) =>
                            setCoDeltaAmountInput(e.target.value)
                          }
                        />
                        <input
                          type="number"
                          min={0}
                          max={52}
                          className="bc-proposal-compiler-input"
                          data-testid="co-delta-weeks-input"
                          placeholder="顺延周数"
                          value={coDeltaWeeksInput}
                          onChange={(e) => setCoDeltaWeeksInput(e.target.value)}
                        />
                        <select
                          className="bc-proposal-compiler-input"
                          data-testid="co-settlement-select"
                          value={coSettlementPolicy}
                          onChange={(e) =>
                            setCoSettlementPolicy(
                              e.target
                                .value as CommercialChangeOrderSettlementPolicy,
                            )
                          }
                        >
                          <option value="upfront_100pct">
                            增补款 100% 预付启动
                          </option>
                          <option value="split_50_50">
                            50% 预付 + 50% 验收
                          </option>
                          <option value="append_to_final_milestone">
                            并入尾款里程碑结算
                          </option>
                        </select>
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="create-change-order-btn"
                          disabled={
                            creatingChangeOrder ||
                            coTitleInput.trim().length === 0 ||
                            coDeltaAmountInput.trim().length === 0
                          }
                          onClick={() => {
                            if (creatingChangeOrder) return;
                            const parsedDelta = Number.parseFloat(
                              coDeltaAmountInput.trim(),
                            );
                            if (Number.isNaN(parsedDelta)) {
                              onNotifyToast?.("请输入有效的增补金额");
                              return;
                            }
                            const deltaMinor = Math.round(parsedDelta * 100);
                            const deltaWeeks = Math.max(
                              0,
                              Math.min(
                                52,
                                Number.parseInt(coDeltaWeeksInput, 10) || 0,
                              ),
                            );
                            const targetTaskId = task.task_id;
                            const originOwner = activeOwnerHandleRef.current;
                            const mutId =
                              beginTaskAcceptanceMutation(targetTaskId);
                            let mutFailed = false;
                            setCreatingChangeOrder(true);
                            void platformApi
                              .createTaskChangeOrder(targetTaskId, {
                                title: coTitleInput.trim(),
                                reason_kind: coReasonKind,
                                delta_amount_minor: deltaMinor,
                                currency: establishedContractCurrency,
                                delta_delivery_weeks: deltaWeeks,
                                settlement_policy: coSettlementPolicy,
                              })
                              .then((res) => {
                                if (
                                  activeOwnerHandleRef.current !== originOwner
                                ) {
                                  return;
                                }
                                if (
                                  activeWorkbenchTaskIdRef.current ===
                                  targetTaskId
                                ) {
                                  if (
                                    inFlightAcceptMutByTaskRef.current.get(
                                      targetTaskId,
                                    ) === mutId
                                  ) {
                                    setClientAcceptance(res.acceptance);
                                  } else {
                                    pendingReadTasksAfterMutRef.current.add(
                                      targetTaskId,
                                    );
                                  }
                                  setCoTitleInput("");
                                  setCoDeltaAmountInput("");
                                }
                                onCommercialRulesChanged?.();
                                onNotifyToast?.(
                                  `✅ 已生成 ${res.change_order.change_order_code} 增补单并推送至客户合作空间`,
                                );
                              })
                              .catch((err) => {
                                mutFailed = true;
                                if (
                                  activeOwnerHandleRef.current !== originOwner
                                ) {
                                  return;
                                }
                                onNotifyToast?.(
                                  err instanceof Error
                                    ? err.message
                                    : "发起变更增补单失败",
                                );
                              })
                              .finally(() => {
                                endTaskAcceptanceMutation(
                                  targetTaskId,
                                  mutId,
                                  mutFailed,
                                );
                                if (
                                  activeOwnerHandleRef.current ===
                                    originOwner &&
                                  activeWorkbenchTaskIdRef.current ===
                                    targetTaskId
                                ) {
                                  setCreatingChangeOrder(false);
                                }
                              });
                          }}
                        >
                          <span>
                            {creatingChangeOrder
                              ? "推送增补单中…"
                              : "➕ 生成增补单推送客户合作空间"}
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* ② Milestone Preview & Payment Verification Panel */}
                    <div
                      data-testid="owner-milestones-panel"
                      style={{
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
                          fontSize: "12.5px",
                          fontWeight: 750,
                          color: "var(--text-primary)",
                        }}
                      >
                        💰 里程碑演示提交与收款到账核销
                      </div>

                      {(clientAcceptance.milestones ?? []).length === 0 ? (
                        <div
                          style={{
                            fontSize: "12px",
                            color: "var(--text-secondary)",
                          }}
                        >
                          客户签署锁定方案后自动生成分阶段里程碑台账。
                        </div>
                      ) : (
                        (clientAcceptance.milestones ?? []).map((ms) => {
                          const isBusyMs = busyMilestoneIds.has(
                            ms.milestone_id,
                          );
                          const previewDraft =
                            milestonePreviewDrafts[ms.milestone_id] ??
                            ms.preview_note_md;
                          const payRefDraft =
                            milestonePayRefDrafts[ms.milestone_id] ??
                            (ms.payment_reference || "");
                          const isPaidVerified =
                            ms.payment_status === "paid_verified";
                          const hasClientProof =
                            ms.payment_status === "client_proof_submitted";

                          return (
                            <div
                              key={ms.milestone_id}
                              data-testid={`owner-milestone-row-${ms.milestone_id}`}
                              style={{
                                padding: "8px 10px",
                                borderRadius: 8,
                                background: "var(--bg-surface, #fff)",
                                border: hasClientProof
                                  ? "1.5px solid var(--accent-amber, #d97706)"
                                  : "1px solid var(--border-subtle)",
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                                fontSize: "12px",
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
                                <span>
                                  <strong>
                                    {ms.stage_code} · {ms.title}
                                  </strong>
                                  {" · "}
                                  <strong>
                                    {formatDrawerMoneyMinor(
                                      ms.amount_minor,
                                      ms.currency,
                                    )}
                                  </strong>
                                  {ms.planned_week_range
                                    ? `（${ms.planned_week_range}）`
                                    : ""}
                                </span>
                                <span
                                  style={{
                                    fontWeight: 700,
                                    color: isPaidVerified
                                      ? "var(--accent-green)"
                                      : hasClientProof
                                        ? "var(--accent-amber, #b45309)"
                                        : "var(--text-muted)",
                                  }}
                                >
                                  {isPaidVerified
                                    ? "✅ 已核销到账"
                                    : hasClientProof
                                      ? `🧾 客户已交水单待核销（${ms.payment_reference || "见凭证"}）`
                                      : "⏳ 待收款"}
                                  {ms.client_acceptance_receipt_code
                                    ? ` · 验收 #${ms.client_acceptance_receipt_code}`
                                    : ""}
                                </span>
                              </div>

                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <input
                                  type="text"
                                  className="bc-proposal-compiler-input"
                                  data-testid={`milestone-preview-input-${ms.milestone_id}`}
                                  style={{ flex: "1 1 200px" }}
                                  placeholder="填写本阶段演示地址或验收说明推送给客户…"
                                  value={previewDraft}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setMilestonePreviewDrafts((prev) => ({
                                      ...prev,
                                      [ms.milestone_id]: val,
                                    }));
                                  }}
                                />
                                <button
                                  type="button"
                                  className="bc-btn sm"
                                  data-testid={`submit-milestone-preview-btn-${ms.milestone_id}`}
                                  disabled={isBusyMs}
                                  onClick={() => {
                                    if (busyMilestoneIds.has(ms.milestone_id)) {
                                      return;
                                    }
                                    const targetTaskId = task.task_id;
                                    const originOwner =
                                      activeOwnerHandleRef.current;
                                    const mutId =
                                      beginTaskAcceptanceMutation(targetTaskId);
                                    let mutFailed = false;
                                    setBusyMilestoneIds((prev) => {
                                      const next = new Set(prev);
                                      next.add(ms.milestone_id);
                                      return next;
                                    });
                                    void platformApi
                                      .updateOwnerDealMilestone(
                                        targetTaskId,
                                        ms.milestone_id,
                                        {
                                          preview_note_md: previewDraft.trim(),
                                          delivery_status: "preview_submitted",
                                        },
                                      )
                                      .then((res) => {
                                        if (
                                          activeOwnerHandleRef.current !==
                                          originOwner
                                        ) {
                                          return;
                                        }
                                        if (
                                          activeWorkbenchTaskIdRef.current ===
                                          targetTaskId
                                        ) {
                                          if (
                                            inFlightAcceptMutByTaskRef.current.get(
                                              targetTaskId,
                                            ) === mutId
                                          ) {
                                            setClientAcceptance((prev) =>
                                              prev
                                                ? {
                                                    ...prev,
                                                    milestones: res.milestones,
                                                    escrow_assets:
                                                      res.escrow_assets,
                                                    paid_verified_total_minor:
                                                      res.paid_verified_total_minor,
                                                  }
                                                : prev,
                                            );
                                          } else {
                                            pendingReadTasksAfterMutRef.current.add(
                                              targetTaskId,
                                            );
                                          }
                                        }
                                        onNotifyToast?.(
                                          `📤 已推送 ${ms.stage_code} 阶段演示说明至客户合作空间`,
                                        );
                                      })
                                      .catch((err) => {
                                        mutFailed = true;
                                        if (
                                          activeOwnerHandleRef.current !==
                                          originOwner
                                        ) {
                                          return;
                                        }
                                        onNotifyToast?.(
                                          err instanceof Error
                                            ? err.message
                                            : "提交阶段演示失败",
                                        );
                                      })
                                      .finally(() => {
                                        endTaskAcceptanceMutation(
                                          targetTaskId,
                                          mutId,
                                          mutFailed,
                                        );
                                        if (
                                          activeOwnerHandleRef.current ===
                                            originOwner &&
                                          activeWorkbenchTaskIdRef.current ===
                                            targetTaskId
                                        ) {
                                          setBusyMilestoneIds((prev) => {
                                            const next = new Set(prev);
                                            next.delete(ms.milestone_id);
                                            return next;
                                          });
                                        }
                                      });
                                  }}
                                >
                                  📤 提交演示说明
                                </button>

                                {!isPaidVerified ? (
                                  <>
                                    <input
                                      type="text"
                                      className="bc-proposal-compiler-input"
                                      style={{ width: 145 }}
                                      placeholder="流水/水单号（选填）"
                                      value={payRefDraft}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setMilestonePayRefDrafts((prev) => ({
                                          ...prev,
                                          [ms.milestone_id]: val,
                                        }));
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="bc-btn sm primary"
                                      data-testid={`verify-milestone-paid-btn-${ms.milestone_id}`}
                                      disabled={isBusyMs}
                                      onClick={() => {
                                        if (
                                          busyMilestoneIds.has(ms.milestone_id)
                                        ) {
                                          return;
                                        }
                                        const targetTaskId = task.task_id;
                                        const originOwner =
                                          activeOwnerHandleRef.current;
                                        const mutId =
                                          beginTaskAcceptanceMutation(
                                            targetTaskId,
                                          );
                                        let mutFailed = false;
                                        setBusyMilestoneIds((prev) => {
                                          const next = new Set(prev);
                                          next.add(ms.milestone_id);
                                          return next;
                                        });
                                        void platformApi
                                          .updateOwnerDealMilestone(
                                            targetTaskId,
                                            ms.milestone_id,
                                            {
                                              mark_paid_verified: true,
                                              ...(payRefDraft.trim()
                                                ? {
                                                    payment_reference:
                                                      payRefDraft.trim(),
                                                  }
                                                : {}),
                                            },
                                          )
                                          .then((res) => {
                                            if (
                                              activeOwnerHandleRef.current !==
                                              originOwner
                                            ) {
                                              return;
                                            }
                                            if (
                                              activeWorkbenchTaskIdRef.current ===
                                              targetTaskId
                                            ) {
                                              if (
                                                inFlightAcceptMutByTaskRef.current.get(
                                                  targetTaskId,
                                                ) === mutId
                                              ) {
                                                setClientAcceptance((prev) =>
                                                  prev
                                                    ? {
                                                        ...prev,
                                                        milestones:
                                                          res.milestones,
                                                        escrow_assets:
                                                          res.escrow_assets,
                                                        paid_verified_total_minor:
                                                          res.paid_verified_total_minor,
                                                      }
                                                    : prev,
                                                );
                                              } else {
                                                pendingReadTasksAfterMutRef.current.add(
                                                  targetTaskId,
                                                );
                                              }
                                            }
                                            onCommercialRulesChanged?.();
                                            onNotifyToast?.(
                                              `✅ 已确认 ${ms.stage_code} 款项到账核销（款清后 402 保险箱将自动放行）`,
                                            );
                                          })
                                          .catch((err) => {
                                            mutFailed = true;
                                            if (
                                              activeOwnerHandleRef.current !==
                                              originOwner
                                            ) {
                                              return;
                                            }
                                            onNotifyToast?.(
                                              err instanceof Error
                                                ? err.message
                                                : "核销到账失败",
                                            );
                                          })
                                          .finally(() => {
                                            endTaskAcceptanceMutation(
                                              targetTaskId,
                                              mutId,
                                              mutFailed,
                                            );
                                            if (
                                              activeOwnerHandleRef.current ===
                                                originOwner &&
                                              activeWorkbenchTaskIdRef.current ===
                                                targetTaskId
                                            ) {
                                              setBusyMilestoneIds((prev) => {
                                                const next = new Set(prev);
                                                next.delete(ms.milestone_id);
                                                return next;
                                              });
                                            }
                                          });
                                      }}
                                    >
                                      ✅ 确认到账核销
                                    </button>
                                  </>
                                ) : null}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {/* ③ 402 Conditional Escrow Asset Vault Panel */}
                    <div
                      data-testid="owner-escrow-vault-panel"
                      style={{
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
                        <span
                          style={{
                            fontSize: "12.5px",
                            fontWeight: 750,
                            color: "var(--text-primary)",
                          }}
                        >
                          📦 上传正式交付物至 402 款清解锁保险箱
                        </span>
                        <span
                          style={{
                            fontSize: "11px",
                            color: "var(--text-muted)",
                          }}
                        >
                          <Lock size={11} style={{ verticalAlign: "-1px" }} />{" "}
                          未满足核销条件前客户侧严格拦截 (HTTP 402)，仅可见文件清单与 SHA-256
                        </span>
                      </div>

                      {(clientAcceptance.escrow_assets ?? []).length > 0 ? (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                            fontSize: "12px",
                          }}
                        >
                          {(clientAcceptance.escrow_assets ?? []).map(
                            (asset) => (
                              <div
                                key={asset.asset_id}
                                style={{
                                  padding: "6px 8px",
                                  borderRadius: 8,
                                  background: "var(--bg-surface, #fff)",
                                  border: "1px solid var(--border-subtle)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                <span>
                                  <strong>{asset.filename}</strong>（
                                  {String(asset.byte_size)} B · SHA-256:{" "}
                                  <code>{asset.blob_sha256.slice(0, 12)}…</code>
                                  ）
                                </span>
                                <span
                                  style={{
                                    fontWeight: 700,
                                    color: asset.is_unlocked
                                      ? "var(--accent-green)"
                                      : "var(--accent-amber, #b45309)",
                                  }}
                                >
                                  {asset.is_unlocked
                                    ? `🔓 已解锁${asset.handover_certificate_code ? ` · #${asset.handover_certificate_code}` : ""}（下载 ${String(asset.download_count)} 次）`
                                    : `🔒 ${asset.unlock_blocker_zh || "待合同全款核销后自动解锁"}`}
                                </span>
                              </div>
                            ),
                          )}
                        </div>
                      ) : null}

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns:
                            "repeat(auto-fit, minmax(170px, 1fr))",
                          gap: 7,
                        }}
                      >
                        <input
                          type="text"
                          className="bc-proposal-compiler-input"
                          data-testid="escrow-filename-input"
                          placeholder="交付包文件名（如 final-delivery-bundle.md）"
                          value={escrowFilenameInput}
                          onChange={(e) =>
                            setEscrowFilenameInput(e.target.value)
                          }
                        />
                        <select
                          className="bc-proposal-compiler-input"
                          data-testid="escrow-unlock-policy-select"
                          value={escrowUnlockPolicy}
                          onChange={(e) =>
                            setEscrowUnlockPolicy(
                              e.target.value as EscrowUnlockPolicy,
                            )
                          }
                        >
                          <option value="after_100pct_payment">
                            100% 合同全款核销到账后自动解锁
                          </option>
                          <option value="on_final_acceptance">
                            终验里程碑确认后自动解锁
                          </option>
                          <option value="manual_host_release">
                            立即放行解锁
                          </option>
                        </select>
                      </div>
                      <textarea
                        rows={2}
                        className="bc-field-textarea"
                        data-testid="escrow-manifest-input"
                        placeholder="目录清单预览（每行一项，客户未付款前可见清单存证但无法下载正文，如 src/core.ts）"
                        value={escrowManifestInput}
                        onChange={(e) => setEscrowManifestInput(e.target.value)}
                      />
                      <textarea
                        rows={2}
                        className="bc-field-textarea"
                        data-testid="escrow-content-input"
                        placeholder="正式交付物归档正文 / 仓库移交凭证说明（402 款清核销前严格加密隔离）"
                        value={escrowContentInput}
                        onChange={(e) => setEscrowContentInput(e.target.value)}
                      />
                      <div style={{ display: "flex", justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="bc-btn sm primary"
                          data-testid="upload-escrow-asset-btn"
                          disabled={
                            uploadingEscrow ||
                            escrowFilenameInput.trim().length === 0 ||
                            escrowContentInput.trim().length === 0
                          }
                          onClick={() => {
                            if (uploadingEscrow) return;
                            const targetTaskId = task.task_id;
                            const originOwner = activeOwnerHandleRef.current;
                            const mutId =
                              beginTaskAcceptanceMutation(targetTaskId);
                            let mutFailed = false;
                            const manifestLines = escrowManifestInput
                              .split(/\r?\n/u)
                              .map((line) => line.trim())
                              .filter((line) => line.length > 0);
                            setUploadingEscrow(true);
                            void platformApi
                              .uploadTaskEscrowAsset(targetTaskId, {
                                filename: escrowFilenameInput.trim(),
                                content_text: escrowContentInput,
                                ...(manifestLines.length > 0
                                  ? { file_manifest_preview: manifestLines }
                                  : {}),
                                unlock_policy: escrowUnlockPolicy,
                              })
                              .then((res) => {
                                if (
                                  activeOwnerHandleRef.current !== originOwner
                                ) {
                                  return;
                                }
                                if (
                                  activeWorkbenchTaskIdRef.current ===
                                  targetTaskId
                                ) {
                                  if (
                                    inFlightAcceptMutByTaskRef.current.get(
                                      targetTaskId,
                                    ) === mutId
                                  ) {
                                    setClientAcceptance((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            escrow_assets: res.escrow_assets,
                                          }
                                        : prev,
                                    );
                                  } else {
                                    pendingReadTasksAfterMutRef.current.add(
                                      targetTaskId,
                                    );
                                  }
                                  setEscrowFilenameInput("");
                                  setEscrowManifestInput("");
                                  setEscrowContentInput("");
                                }
                                onCommercialRulesChanged?.();
                                onNotifyToast?.(
                                  `📦 已托管「${res.asset.filename}」至 402 款清解锁保险箱`,
                                );
                              })
                              .catch((err) => {
                                mutFailed = true;
                                if (
                                  activeOwnerHandleRef.current !== originOwner
                                ) {
                                  return;
                                }
                                onNotifyToast?.(
                                  err instanceof Error
                                    ? err.message
                                    : "上传托管交付物失败",
                                );
                              })
                              .finally(() => {
                                endTaskAcceptanceMutation(
                                  targetTaskId,
                                  mutId,
                                  mutFailed,
                                );
                                if (
                                  activeOwnerHandleRef.current ===
                                    originOwner &&
                                  activeWorkbenchTaskIdRef.current ===
                                    targetTaskId
                                ) {
                                  setUploadingEscrow(false);
                                }
                              });
                          }}
                        >
                          <span>
                            {uploadingEscrow
                              ? "加密托管上传中…"
                              : "📦 存入 402 款清解锁保险箱"}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                    );
                  })()
                ) : null}

                {clientAcceptance && clientAcceptance.history.length > 0 ? (
                  <div className="bc-client-accept-history">
                    {clientAcceptance.history.slice(0, 3).map((entry) => (
                      <div
                        key={entry.event_id}
                        className="bc-client-accept-history-item"
                      >
                        <span>
                          {entry.kind === "accepted" ? "✅ 签署确认" : "📝 请求修订"}
                          {" · v"}
                          {String(entry.revision)}
                          {" · "}
                          {entry.signer_name}
                          {" · #"}
                          {entry.receipt_code}
                        </span>
                        <span>
                          {entry.is_current_version
                            ? "当前版本有效"
                            : "旧版已归档失效"}
                          {" · "}
                          {formatShortTime(entry.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}

            {canRevise && reviseOpen ? (
              <div className="bc-revise-box">
                <textarea
                  className="bc-field-textarea"
                  data-testid="drawer-revise-feedback-input"
                  rows={3}
                  readOnly={submittingRevise}
                  placeholder="说说整体要怎么改；逐句修改可直接在纸面上划选批注…"
                  value={reviseFeedback}
                  onChange={(e) => setReviseFeedback(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                  <button
                    type="button"
                    className="bc-btn sm ghost"
                    onClick={() => {
                      drawerReviseOpSeqRef.current += 1;
                      setSubmittingRevise(false);
                      setReviseOpen(false);
                      setReviseFeedback("");
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="drawer-submit-revise-btn"
                    disabled={submittingRevise || reviseFeedback.trim().length === 0}
                    onClick={() => {
                      const trimmed = reviseFeedback.trim();
                      if (!trimmed || submittingRevise) return;
                      const originEpoch = ownerEpochSeqRef.current;
                      const originTaskId = task.task_id;
                      const opSeq = ++drawerReviseOpSeqRef.current;
                      const isReviseOpCurrent = (): boolean =>
                        mountedRef.current &&
                        drawerReviseOpSeqRef.current === opSeq &&
                        ownerEpochSeqRef.current === originEpoch &&
                        activeWorkbenchTaskIdRef.current === originTaskId;
                      lastRevisionNoteSeedRef.current = trimmed;
                      setSubmittingRevise(true);
                      void Promise.resolve(onReviseTask(originTaskId, trimmed))
                        .then(() => {
                          if (isReviseOpCurrent()) {
                            setReviseOpen(false);
                            setReviseFeedback("");
                          }
                        })
                        .catch(() => undefined)
                        .finally(() => {
                          if (isReviseOpCurrent()) {
                            setSubmittingRevise(false);
                          }
                        });
                    }}
                  >
                    {submittingRevise ? "提交中…" : "提交修订"}
                  </button>
                </div>
              </div>
            ) : null}

            {/* V54 Pillar 4: Multi-Hop 1->N DAG Orchestration & Cross-Agent Trace Graph Console */}
            {!isBlockedNonOwnerApproval && !isPreviewingHistoricalSnapshot ? (
              <details
                className="bc-a2a-panel"
                data-testid="inspector-a2a-dag-panel"
                open={dagPanelOpen || taskDagRuns.length > 0}
                onToggle={(e) => {
                  setDagPanelOpen(
                    (e.currentTarget as HTMLDetailsElement).open,
                  );
                }}
              >
                <summary
                  style={{
                    cursor: "pointer",
                    fontWeight: 780,
                    fontSize: "13px",
                    color: "var(--text-primary)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <GitFork size={14} />
                    <span>🕸️ 多跳 1→N DAG 并行编排 &amp; 跨 Agent 调用链 (trace_id)</span>
                  </span>
                  <span className="bc-a2a-badge bc-a2a-badge--protocol">
                    {taskDagLoading
                      ? "同步编排图中…"
                      : taskDagRuns.length > 0
                        ? `${String(taskDagRuns.length)} 个 DAG 运行实例`
                        : "拓扑无环校验 · Token 原子切分 · 租约围栏"}
                  </span>
                </summary>

                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
                  <div className="bc-a2a-sub">
                    按有向无环拓扑将根 Token 预算原子切分派发给多路助手并行执行；支持本机 Runner 离线挂起唤醒、lease_epoch 租约围栏防旧结果覆盖，以及超时自动切换备选 Fallback 助手。
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <select
                      className="bc-proposal-compiler-input"
                      data-testid="dag-template-select"
                      style={{ flex: "1 1 230px" }}
                      value={dagTemplateId}
                      onChange={(e) =>
                        setDagTemplateId(
                          e.target.value as DagPresetTemplateId,
                        )
                      }
                    >
                      <option value="impl_sec_fanout">
                        并行拆解：实现 + 安全审计 → 汇总 (1→2→1 · 24k tok)
                      </option>
                      <option value="dual_dd_quorum">
                        双路独立核验 → Best-Effort 交叉汇总 (2→1 · 18k tok)
                      </option>
                    </select>

                    <button
                      type="button"
                      className="bc-btn sm primary"
                      data-testid="launch-a2a-dag-btn"
                      disabled={creatingDagRun || !currentDagScopeKey}
                      onClick={() => {
                        if (creatingDagRun || !currentDagScopeKey) return;
                        const ownerHandleForDag = me?.handle ?? null;
                        const excludedForDag = [
                          profileTargetCardBotHandle,
                          ...availableBots
                            .filter(
                              (b) => !isBotUsableByOwner(b, ownerHandleForDag),
                            )
                            .map((b) => b.handle),
                          ...(!isBotUsableByOwner(
                            task.assigned_bot,
                            ownerHandleForDag,
                          )
                            ? [task.assigned_bot.handle]
                            : []),
                        ].filter((h): h is string => Boolean(h));
                        const dagInput = buildPresetA2ADagInput({
                          templateId: dagTemplateId,
                          task,
                          availableBots,
                          ownerHandle: ownerHandleForDag,
                          excludedBotHandles: excludedForDag,
                        });
                        if (!dagInput) {
                          onNotifyToast?.(
                            "当前无可用于并行编排的自有或内置助手，请先在人脉助理页领养助手",
                          );
                          return;
                        }
                        const scopeKey = currentDagScopeKey;
                        const createOpId = beginScopedDagMutation(scopeKey, {
                          type: "create",
                        });
                        let failed = false;
                        void platformApi
                          .createA2ADagRun(dagInput)
                          .then((res) => {
                            if (
                              !mountedRef.current ||
                              currentDagScopeKeyRef.current !== scopeKey
                            ) {
                              dagNeedReloadScopesRef.current.add(scopeKey);
                              return;
                            }
                            if (
                              dagCreateOpByScopeRef.current.get(scopeKey) ===
                              createOpId
                            ) {
                              setTaskDagRuns((prev) => [
                                res.run,
                                ...prev.filter(
                                  (r) => r.run_id !== res.run.run_id,
                                ),
                              ]);
                            } else {
                              dagNeedReloadScopesRef.current.add(scopeKey);
                            }
                            setDagPanelOpen(true);
                            onA2AChanged?.();
                            onNotifyToast?.(
                              `🕸️ 已启动多跳 DAG 并行编排（trace: ${res.run.trace_id.slice(0, 12)}…）`,
                            );
                          })
                          .catch((err) => {
                            failed = true;
                            if (
                              !mountedRef.current ||
                              currentDagScopeKeyRef.current !== scopeKey
                            ) {
                              return;
                            }
                            onNotifyToast?.(
                              err instanceof Error
                                ? err.message
                                : "启动多跳 A2A DAG 编排失败",
                            );
                          })
                          .finally(() => {
                            endScopedDagMutation(
                              scopeKey,
                              { type: "create" },
                              createOpId,
                              failed,
                            );
                          });
                      }}
                    >
                      <span>
                        {creatingDagRun
                          ? "拓扑校验与派发中…"
                          : "🚀 一键发起 1→N 并行编排"}
                      </span>
                    </button>
                  </div>

                  {taskDagRuns.length === 0 ? (
                    <div className="bc-a2a-empty">
                      {taskDagLoading
                        ? "正在读取当前任务关联的多跳 DAG 运行拓扑…"
                        : "当前任务尚未发起多跳 DAG 并行编排。选择上方预设模板即可一键将根任务拆解为多路并行子图并追踪跨 Agent 调用链。"}
                    </div>
                  ) : (
                    <div className="bc-a2a-card-list">
                      {taskDagRuns.map((run) => {
                        const isRunBusy = busyDagRunIds.has(run.run_id);
                        const isTraceExpanded =
                          expandedTraceId === run.trace_id;
                        const traceSpans =
                          traceSpansByTraceId[run.trace_id] ?? [];
                        const isTraceLoading = loadingTraceIds.has(
                          run.trace_id,
                        );

                        const runDagAction = (
                          action: "reconcile" | "cancel" | "trigger_fallback",
                        ): void => {
                          if (
                            busyDagRunIds.has(run.run_id) ||
                            !currentDagScopeKey
                          ) {
                            return;
                          }
                          const scopeKey = currentDagScopeKey;
                          const runOpId = beginScopedDagMutation(scopeKey, {
                            type: "run",
                            runId: run.run_id,
                          });
                          let failed = false;
                          void platformApi
                            .reconcileA2ADagRun(run.run_id, action)
                            .then((res) => {
                              if (
                                !mountedRef.current ||
                                currentDagScopeKeyRef.current !== scopeKey
                              ) {
                                dagNeedReloadScopesRef.current.add(scopeKey);
                                return;
                              }
                              const activeRunOp = dagRunOpByScopeRef.current
                                .get(scopeKey)
                                ?.get(run.run_id);
                              if (activeRunOp === runOpId) {
                                setTaskDagRuns((prev) =>
                                  prev.map((item) =>
                                    item.run_id === res.run.run_id
                                      ? res.run
                                      : item,
                                  ),
                                );
                              } else {
                                dagNeedReloadScopesRef.current.add(scopeKey);
                              }
                              onA2AChanged?.();
                              onNotifyToast?.(
                                action === "cancel"
                                  ? "🛑 已取消该多跳 DAG 编排实例"
                                  : action === "trigger_fallback"
                                    ? "⚡ 已执行超时/离线节点备选 Fallback 改派与对账"
                                    : "🔄 已完成 DAG 拓扑状态与租约对账推进",
                              );
                            })
                            .catch((err) => {
                              failed = true;
                              if (
                                !mountedRef.current ||
                                currentDagScopeKeyRef.current !== scopeKey
                              ) {
                                return;
                              }
                              onNotifyToast?.(
                                err instanceof Error
                                  ? err.message
                                  : "DAG 对账操作失败",
                              );
                            })
                            .finally(() => {
                              endScopedDagMutation(
                                scopeKey,
                                { type: "run", runId: run.run_id },
                                runOpId,
                                failed,
                              );
                            });
                        };

                        return (
                          <div
                            key={run.run_id}
                            className="bc-a2a-card"
                            data-testid={`dag-run-card-${run.run_id}`}
                          >
                            <div className="bc-a2a-card-top">
                              <div>
                                <strong style={{ fontSize: "13px" }}>
                                  {run.title}
                                </strong>
                                <div className="bc-a2a-sub">
                                  trace_id: <code>{run.trace_id}</code> · 最大深度{" "}
                                  {String(run.max_depth)} · 根预算{" "}
                                  {String(run.total_budget_tokens)} tok
                                </div>
                              </div>
                              <span
                                className={`bc-a2a-badge ${
                                  run.status === "completed"
                                    ? "bc-a2a-badge--matched"
                                    : run.status === "waiting_runner"
                                      ? "bc-a2a-badge--escalate"
                                      : run.status === "failed"
                                        ? "bc-a2a-badge--mismatched"
                                        : "bc-a2a-badge--protocol"
                                }`}
                              >
                                状态：{run.status}
                              </span>
                            </div>

                            <div className="bc-a2a-dag-grid">
                              {run.nodes.map((node) => {
                                const latestAttempt =
                                  node.attempts[node.attempts.length - 1] ??
                                  null;
                                const usedFallback =
                                  node.active_bot_handle !==
                                    node.primary_bot_handle ||
                                  node.attempts.some((a) => a.is_fallback);
                                const hasFencedAttempt = node.attempts.some(
                                  (a) => a.status === "fenced_stale",
                                );

                                return (
                                  <div
                                    key={node.node_id}
                                    className={`bc-a2a-dag-node bc-a2a-dag-node--${node.state}`}
                                    data-testid={`dag-node-${node.node_id}`}
                                  >
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: 4,
                                        flexWrap: "wrap",
                                      }}
                                    >
                                      <strong>{node.label}</strong>
                                      <span className="bc-a2a-badge">
                                        Hop #{String(node.depth)}
                                      </span>
                                    </div>

                                    <div className="bc-a2a-meta-pills">
                                      <span className="bc-a2a-badge bc-a2a-badge--protocol">
                                        {formatDagNodeStateLabelZh(node.state)}
                                      </span>
                                      <span className="bc-a2a-badge">
                                        @{node.active_bot_handle}
                                      </span>
                                      {usedFallback ? (
                                        <span className="bc-a2a-badge bc-a2a-badge--escalate">
                                          ⚡ Fallback 改派（原 @{node.primary_bot_handle}）
                                        </span>
                                      ) : null}
                                      {latestAttempt ? (
                                        <span className="bc-a2a-badge">
                                          lease_epoch #{String(latestAttempt.lease_epoch)}
                                        </span>
                                      ) : null}
                                      {hasFencedAttempt ? (
                                        <span className="bc-a2a-badge">
                                          🛡️ 旧租约已围栏
                                        </span>
                                      ) : null}
                                    </div>

                                    <div
                                      style={{
                                        fontSize: "11px",
                                        color: "var(--text-muted)",
                                      }}
                                    >
                                      配额 {String(node.allocated_tokens)} tok ·
                                      汇聚 {node.join_mode} · 权限{" "}
                                      {node.permission_profile}
                                    </div>

                                    {node.result_summary ? (
                                      <div
                                        style={{
                                          fontSize: "11.5px",
                                          color: "var(--text-secondary)",
                                        }}
                                      >
                                        {node.result_summary}
                                      </div>
                                    ) : null}

                                    {node.failed_branches_disclosure.length >
                                    0 ? (
                                      <div
                                        className="bc-a2a-warning-text"
                                        style={{ fontSize: "11px" }}
                                      >
                                        ⚠️ 未完成分支披露：
                                        {node.failed_branches_disclosure.join(
                                          "；",
                                        )}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>

                            {run.aggregated_summary ? (
                              <div className="bc-a2a-offer-box">
                                <strong>汇聚总结：</strong>
                                {run.aggregated_summary}
                              </div>
                            ) : null}

                            <div className="bc-a2a-actions-row">
                              <button
                                type="button"
                                className="bc-btn sm ghost"
                                data-testid={`dag-trace-toggle-btn-${run.run_id}`}
                                onClick={() => {
                                  if (isTraceExpanded) {
                                    manualTraceOpenPendingRef.current = null;
                                    if (currentDagScopeKey) {
                                      traceReqSeqByKeyRef.current.delete(
                                        `${currentDagScopeKey}::${run.trace_id}`,
                                      );
                                    }
                                    setLoadingTraceIds((prev) => {
                                      if (!prev.has(run.trace_id)) return prev;
                                      const next = new Set(prev);
                                      next.delete(run.trace_id);
                                      return next;
                                    });
                                    setExpandedTraceEntry(null);
                                    return;
                                  }
                                  if (!currentDagScopeKey) return;
                                  manualTraceOpenPendingRef.current = {
                                    scopeKey: currentDagScopeKey,
                                    traceId: run.trace_id,
                                  };
                                  setExpandedTraceEntry({
                                    scopeKey: currentDagScopeKey,
                                    traceId: run.trace_id,
                                  });
                                }}
                              >
                                <span>
                                  {isTraceExpanded
                                    ? "收起调用链时间轴"
                                    : `🔍 跨 Agent 调用链 (${run.trace_id.slice(0, 10)}…)`}
                                </span>
                              </button>

                              <button
                                type="button"
                                className="bc-btn sm"
                                data-testid={`dag-reconcile-btn-${run.run_id}`}
                                disabled={isRunBusy}
                                onClick={() => runDagAction("reconcile")}
                              >
                                <RefreshCw size={12} />
                                <span>{isRunBusy ? "处理中…" : "对账推进"}</span>
                              </button>

                              {run.status === "running" ||
                              run.status === "waiting_runner" ? (
                                <>
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    data-testid={`dag-fallback-btn-${run.run_id}`}
                                    disabled={isRunBusy}
                                    onClick={() =>
                                      runDagAction("trigger_fallback")
                                    }
                                  >
                                    <span>⚡ 降级改派备选 Bot</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    data-testid={`dag-cancel-btn-${run.run_id}`}
                                    disabled={isRunBusy}
                                    onClick={() => runDagAction("cancel")}
                                  >
                                    <span>🛑 取消</span>
                                  </button>
                                </>
                              ) : null}
                            </div>

                            {isTraceExpanded ? (
                              <div
                                className="bc-a2a-trace-timeline"
                                data-testid={`dag-trace-timeline-${run.run_id}`}
                              >
                                <strong style={{ fontSize: "12px" }}>
                                  ⏱️ 统一跨 Agent 调用链时间轴（trace_id:{" "}
                                  <code>{run.trace_id}</code>）
                                </strong>
                                {isTraceLoading && traceSpans.length === 0 ? (
                                  <div className="bc-a2a-empty">
                                    正在加载跨 Agent Trace Spans…
                                  </div>
                                ) : traceSpans.length === 0 ? (
                                  <div className="bc-a2a-empty">
                                    当前暂无已记录的调用链 Span。
                                  </div>
                                ) : (
                                  traceSpans.map((sp) => (
                                    <div
                                      key={sp.span_id}
                                      className="bc-a2a-trace-span"
                                      data-testid={`trace-span-${sp.span_id}`}
                                    >
                                      <div>
                                        <strong>
                                          [{sp.kind}] @{sp.actor_handle} ·{" "}
                                          {sp.operation}
                                        </strong>
                                        <div
                                          style={{
                                            color: "var(--text-secondary)",
                                            marginTop: 2,
                                          }}
                                        >
                                          {sp.summary}
                                        </div>
                                      </div>
                                      <div className="bc-a2a-meta-pills">
                                        <span
                                          className={`bc-a2a-badge ${
                                            sp.status === "ok"
                                              ? "bc-a2a-badge--matched"
                                              : sp.status === "error"
                                                ? "bc-a2a-badge--mismatched"
                                                : sp.status === "fenced"
                                                  ? "bc-a2a-badge--escalate"
                                                  : "bc-a2a-badge--protocol"
                                          }`}
                                        >
                                          {sp.status}
                                        </span>
                                        <span
                                          style={{
                                            fontSize: "11px",
                                            color: "var(--text-muted)",
                                          }}
                                        >
                                          {formatShortTime(sp.started_at)}
                                        </span>
                                      </div>
                                    </div>
                                  ))
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </details>
            ) : null}

            <details className="bc-workbench-details">
              <summary>任务详情、权限说明与保存为长期习惯</summary>
              <div className="bc-workbench-details-body">
                {task.summary || task.goal ? (
                  <p className="bc-workbench-goal">
                    {stripMarkdownToPlainText(task.summary || task.goal)}
                  </p>
                ) : null}

                {task.source_project_dir ? (
                  <div className="bc-workbench-detail-line" title={task.source_project_dir}>
                    绑定目录：{task.source_project_dir}
                  </div>
                ) : null}

                {task.authority_owner_handle ? (
                  <div className="bc-policy-note" data-testid="shared-bot-policy-banner">
                    🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人
                    {` @${task.authority_owner_handle} `}
                    拍板
                  </div>
                ) : null}

                {canSaveHabit ? (
                  <div className="bc-workbench-habits">
                    {onOpenPromoteTaskModal ? (
                      <button
                        type="button"
                        className="bc-tray-item"
                        data-testid="promote-task-to-bot-btn"
                        onClick={() => onOpenPromoteTaskModal(task)}
                      >
                        <BookmarkPlus size={13} />
                        <span className="bc-tray-item-title">存为长期助手</span>
                        <span className="bc-tray-item-desc">以后同类的事直接交给它</span>
                      </button>
                    ) : null}
                    {onOpenScheduleFromTaskModal ? (
                      <button
                        type="button"
                        className="bc-tray-item"
                        data-testid="schedule-from-task-btn"
                        onClick={() => onOpenScheduleFromTaskModal(task)}
                      >
                        <Clock size={13} />
                        <span className="bc-tray-item-title">设为定时任务</span>
                        <span className="bc-tray-item-desc">按周期自动重做这件事</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="bc-workbench-secondary-actions">
                  {canHandoffReview ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="handoff-review-btn"
                      disabled={handoffing}
                      onClick={() => {
                        if (handoffing) return;
                        setHandoffing(true);
                        void Promise.resolve(onHandoffTask(task.task_id)).finally(() =>
                          setHandoffing(false),
                        );
                      }}
                    >
                      <SearchCheck size={13} />
                      <span>{handoffing ? "派发复核中…" : "请另一助手复核"}</span>
                    </button>
                  ) : null}

                  {task.apply_status === "applied" ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="drawer-rollback-task-btn"
                      onClick={() => onRollbackTask(task.task_id)}
                    >
                      <RotateCcw size={13} />
                      <span>回滚本地变更</span>
                    </button>
                  ) : null}

                  {(task.status === "delivered" || task.status === "accepted") &&
                  !task.published_post_id ? (
                    <button
                      type="button"
                      className="bc-btn sm ghost"
                      data-testid="drawer-publish-feed-btn"
                      disabled={task.status !== "accepted"}
                      title={
                        task.status !== "accepted"
                          ? "请先点击「确认采用」验收后再发布"
                          : "将已验收成果发布到动态广场"
                      }
                      onClick={() => {
                        if (task.status !== "accepted") return;
                        onPublishTaskToFeed(task.task_id);
                      }}
                    >
                      <Megaphone size={13} />
                      <span>
                        {task.status === "accepted"
                          ? "发布到动态广场"
                          : "请先点击「确认采用」验收后再发布"}
                      </span>
                    </button>
                  ) : null}
                </div>

                {(task.reviews?.length ?? 0) > 0 ? (
                  <div>
                    <div className="bc-workbench-section-label">协同复核回执</div>
                    <TaskReviewsPanel
                      task={task}
                      onReviseFromReview={onReviseTask}
                      onStopTask={onStopTask}
                    />
                  </div>
                ) : null}

                {task.logs.length > 0 ? (
                  <div>
                    <div className="bc-workbench-section-label">执行记录</div>
                    <ol className="bc-workbench-log">
                      {task.logs.map((entry, idx) => (
                        <li key={idx} className={`bc-workbench-log-item ${entry.level}`}>
                          <span className="bc-workbench-log-msg">{entry.message}</span>
                          <span className="bc-workbench-log-time">
                            {formatShortTime(entry.timestamp)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            </details>
          </>
        )}
      </div>
    </aside>
  );
}
