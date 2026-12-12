import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  ExternalLink,
  FileText,
  Handshake,
  Link2,
  Lock,
  MessageSquarePlus,
  Plus,
  Printer,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { platformApi } from "../api.js";
import type {
  ActorView,
  CriterionVerificationState,
  DraftCommercialProposalInput,
  EvaluatePastedInquiryResponse,
  IntakeLinksOverviewResponse,
  PublicIntakeGuestLandingView,
  PublicIntakeLinkView,
  PublicIntakeOwnerSessionView,
  PublicIntakeServiceMenuItem,
  SocialPostView,
} from "../types.js";
import { PublicIntakeGatekeeperView } from "./PublicIntakeGatekeeperView.js";

export interface IntakeGatekeeperModalProps {
  readonly open: boolean;
  readonly initialTab?: "link_setup" | "paste_triage" | undefined;
  readonly initialSessionId?: string | null | undefined;
  readonly initialOverflowMode?: boolean | undefined;
  readonly localCliReady?: boolean | undefined;
  readonly me: ActorView | null;
  readonly overview: IntakeLinksOverviewResponse | null;
  readonly onClose: () => void;
  readonly onSavedLink?: ((link: PublicIntakeLinkView) => void) | undefined;
  readonly onEvaluatedSession?:
    | ((session: PublicIntakeOwnerSessionView) => void)
    | undefined;
  readonly onDraftProposal?:
    | ((input: DraftCommercialProposalInput) => Promise<void>)
    | undefined;
  readonly onPublishedOverflowPost?:
    | ((post: SocialPostView) => void)
    | undefined;
}

interface CommercialGatekeeperPreset {
  readonly id: string;
  readonly pillLabel: string;
  readonly publicTitleSuffix: string;
  readonly publicWelcome: string;
  readonly availabilityLabel: string;
  readonly responseSlaLabel: string;
  readonly serviceMenu: readonly PublicIntakeServiceMenuItem[];
  readonly sampleDeliverablePreview: string;
  readonly publicQuestionsToAsk: string;
  readonly privateCriteriaSummary: string;
  readonly privateRejectRules: string;
  readonly quickPrompts: readonly string[];
}

interface EvaluatedInquirySnapshot {
  readonly inquiryText: string;
  readonly guestName: string;
  readonly guestOrg: string;
  readonly guestContact: string;
  readonly isSample: boolean;
}

type CopyTargetKey =
  | "url"
  | "wechat_pitch"
  | "plain_card"
  | "reply"
  | "overflow_consent";

const PLG_REF_STORAGE_KEY = "bc_plg_ref_slug";

const COMMERCIAL_PRESETS: readonly CommercialGatekeeperPreset[] = [
  {
    id: "ai_software_studio",
    pillLabel: "💻 软件/AI 定制工作室",
    publicTitleSuffix: "AI 与软件定制商务接洽席",
    publicWelcome:
      "您好！欢迎垂询企业 AI 工作流与定制软件合作。可先查看上方标准服务范围与档期，简述您的业务场景、期望上线节点及预算规划，我将为您生成立项摘要直呈主理人。",
    availabilityLabel: "本月可新接 2 个定制项目",
    responseSlaLabel: "工作日 2 小时内主理人本人响应",
    serviceMenu: [
      {
        id: "svc_ai_mvp",
        title: "企业 AI 工作流 / 垂直 Agent MVP 定制",
        deliverable_summary:
          "含业务流程梳理、私有知识库/工具链编排、可验收 Web 工作台与部署培训",
        timeline_label: "4–6 周",
        budget_band_label: "按里程碑范围核定",
      },
      {
        id: "svc_arch_sprint",
        title: "技术架构评估与原型验证冲刺（PoC）",
        deliverable_summary:
          "针对核心业务难点完成可行性验证、选型方案书与可演示核心链路原型",
        timeline_label: "2 周",
        budget_band_label: "按专项冲刺核定",
      },
    ],
    sampleDeliverablePreview:
      "标准交付包含：① 《项目范围与里程碑核定单》（明确阶段验收标准与不含项）；② 核心架构与接口文档；③ 生产级可维护源码与自动化部署脚本；④ 交付后质保支持。",
    publicQuestionsToAsk:
      "请补充：① 核心解决的业务场景与期望交付形式；② 大致立项预算区间与拍板节奏；③ 期望首批上线时间节点。",
    privateCriteriaSummary:
      "定制项目内部起接预算 ≥ 5 万元人民币；要求有明确业务负责人推进且周期在合理工程范围内。",
    privateRejectRules:
      "无明确预算纯套方案比价婉拒、要求无偿试做完整 Demo 婉拒、预算低于 5 万元婉拒、灰产爬虫或违规外挂需求婉拒。",
    quickPrompts: [
      "我们需要定制一套企业内部 AI 工作流系统，已有明确立项预算，计划下月启动",
      "已有明确业务需求文档，想评估 MVP 开发周期与阶段交付方案",
      "希望先预约技术架构与可行性验证冲刺（PoC），我们的核心场景是：",
    ],
  },
  {
    id: "independent_advisor",
    pillLabel: "🧭 独立咨询与设计顾问",
    publicTitleSuffix: "独立顾问诊断与陪跑预约席",
    publicWelcome:
      "您好！欢迎预约专项产品诊断或月度顾问陪跑。请同步当前最核心的业务增长卡点、团队阶段及期望合作周期，我为您安排主理人直连评估。",
    availabilityLabel: "本季度剩余 1 个月度陪跑席位",
    responseSlaLabel: "24 小时内出具初步接洽反馈",
    serviceMenu: [
      {
        id: "svc_monthly_retainer",
        title: "月度产品商业化与体验升级陪跑",
        deliverable_summary:
          "每周深度评审、关键转化漏斗重构方案与核心页面交互定稿把关",
        timeline_label: "按月签约",
        budget_band_label: "按月度陪跑席位核定",
      },
      {
        id: "svc_deep_audit",
        title: "单次深度产品与增长瓶颈诊断",
        deliverable_summary:
          "全链路走查诊断报告 + 90 分钟高管对齐工作坊 + 优先级落地方案",
        timeline_label: "5 个工作日",
        budget_band_label: "按单次专项诊断核定",
      },
    ],
    sampleDeliverablePreview:
      "诊断交付包含：① 核心漏斗流失根因拆解报告；② 30 天高优改版手术图（精确到页面与文案）；③ 复盘对齐纪要。",
    publicQuestionsToAsk:
      "请补充：① 当前最希望突破的产品或商业化瓶颈；② 倾向单次深度诊断还是按月陪跑；③ 期望启动时间。",
    privateCriteriaSummary:
      "单次深度诊断内部底价 ≥ 6,000 元，月度顾问陪跑内部底价 ≥ 2.5 万元/月；需核心决策层直接参与。",
    privateRejectRules:
      "仅索取无偿改稿建议或行业报告婉拒、无预算纯闲聊婉拒、预算低于 6,000 元婉拒。",
    quickPrompts: [
      "产品正处于商业化攻坚期，已有顾问预算规划，希望预约月度陪跑",
      "下周有核心改版评审，想预约一次深度产品与转化体验诊断",
      "希望确认近期顾问排期及月度陪跑的具体协作边界",
    ],
  },
  {
    id: "early_vc_bp_triage",
    pillLabel: "🏦 早期 VC 投融资 BP 初筛",
    publicTitleSuffix: "早期投融资项目直投接洽通道",
    publicWelcome:
      "创始人您好！欢迎投递项目摘要。请简述核心技术或商业壁垒、当前关键营收/增长指标及本轮融资规划，契合投资方向将直通合伙人约见。",
    availabilityLabel: "每周固定安排创始人直通约见",
    responseSlaLabel: "3 个工作日内反馈初筛结论",
    serviceMenu: [
      {
        id: "svc_seed_invest",
        title: "种子轮 / 天使轮直投领投",
        deliverable_summary:
          "面向产品已上线验证的早期硬科技、AI 垂直应用与跨境基础设施团队",
        timeline_label: "2–4 周尽调决策",
        budget_band_label: "种子至天使轮次",
      },
      {
        id: "svc_pre_a",
        title: "Pre-A 轮核心跟投 / 联合领投",
        deliverable_summary:
          "面向已跑通 PMF 与可复制商业单经济模型的成长期团队",
        timeline_label: "3–5 周尽调决策",
        budget_band_label: "Pre-A 轮次",
      },
    ],
    sampleDeliverablePreview:
      "接洽流程：① 提交核心指标生成立项摘要；② 投资合伙人 45 分钟业务深聊；③ 出具尽调核验清单与 TS 核心条款意向。",
    publicQuestionsToAsk:
      "请补充：① 核心团队背景与差异化壁垒；② 当前真实 ARR/营收或核心留存指标；③ 本轮融资规模与主要用途。",
    privateCriteriaSummary:
      "聚焦 AI B2B 应用、硬科技与跨境基础设施；种子至 Pre-A 轮（单笔 50 万–400 万美元），要求已有可用产品或真实客户验证。",
    privateRejectRules:
      "纯概念无原型的套壳项目婉拒、传统线下餐饮加盟或房产中介婉拒、未获创始人独家授权的群发盲推婉拒。",
    quickPrompts: [
      "我们是 AI B2B 垂直工具团队，已有稳定企业客户营收，正在开启本轮融资",
      "核心工程团队创业，产品已获首批签约企业客户，希望预约合伙人交流",
      "想确认贵机构本季度重点关注的细分方向与轮次偏好",
    ],
  },
  {
    id: "high_ticket_b2b_quote",
    pillLabel: "📦 高客单外贸与定制核价",
    publicTitleSuffix: "大宗定制与 OEM/ODM 商务核价席",
    publicWelcome:
      "您好！欢迎垂询定制生产与大宗供货。请告知目标品类规格、首批起订量（MOQ）、目标交货期及出口认证需求，我们将为您出具精确阶梯核价单。",
    availabilityLabel: "下月产线排期充足 · 支持加急打样",
    responseSlaLabel: "工作日 4 小时内出具正式核价单",
    serviceMenu: [
      {
        id: "svc_oem_batch",
        title: "成熟模具贴牌定制（OEM 快速出货）",
        deliverable_summary:
          "支持品牌丝印、彩盒定制与欧美主流合规认证随货出运",
        timeline_label: "打样 5 天 · 大货 20 天",
        budget_band_label: "按批量 MOQ 阶梯核价",
      },
      {
        id: "svc_odm_mold",
        title: "专属结构开模研发生产（ODM）",
        deliverable_summary:
          "含工业结构深化、手板打样确认、私模量产与全检品控报告",
        timeline_label: "开模+首产 35–45 天",
        budget_band_label: "按私模与首单量核价",
      },
    ],
    sampleDeliverablePreview:
      "核价交付包含：① 分阶梯 FOB/EXW 正式报价单；② BOM 材质工艺与包装规格确认表；③ 打样与大货排产节点表。",
    publicQuestionsToAsk:
      "请补充：① 目标材质工艺与定制规格要求；② 首批采购数量与年度返单规划；③ 目标交货期与出口目的国认证要求。",
    privateCriteriaSummary:
      "内部起接门槛：单批订单金额 ≥ 3 万元人民币（或标准款 MOQ ≥ 500 件），需明确企业采购主体。",
    privateRejectRules:
      "个人单件零售散单婉拒、无采购量纯套底价婉拒、订单低于 3 万元婉拒、要求零定金赊销账期婉拒。",
    quickPrompts: [
      "有明确 OEM 定制规格书，首单 2000 件，希望核实打样周期与阶梯报价",
      "海外渠道成熟品牌采购，需确认出口认证资质与下月大货排产档期",
      "急单询盘：现有成熟款式贴牌定制 800 套，想确认最快交货时间",
    ],
  },
];

const SAMPLE_PASTED_INQUIRIES: readonly {
  readonly guestName: string;
  readonly guestOrg: string;
  readonly guestContact: string;
  readonly text: string;
}[] = [
  {
    guestName: "周明远",
    guestOrg: "远景医疗器械",
    guestContact: "wx_yuanjing_zhou",
    text: "你好，朋友推荐加你微信。我们是一家做海外医疗耗材渠道的公司（年营收 6000 万左右），现在销售团队每天收到几百封海外经销商询盘邮件和 WhatsApp 消息，人工回复和核对规格报价太慢了。我是业务合伙人直接负责这个项目，想定制一套接入我们内部产品规格表和历史报价单的 AI 自动核价与初筛系统。第一期预算批了 12 万人民币左右，希望 6 周内能跑通 MVP 上线试运行。如果你们近期有档期，这周四下午可以拉技术负责人一起开个线上会议对齐范围。",
  },
  {
    guestName: "小林",
    guestOrg: "",
    guestContact: "lin_startup_01",
    text: "嗨老板在吗？我想做一个类似小红书加闲鱼加 AI 穿搭换脸的 App，安卓苹果小程序都要有，目前还在想法阶段没有文档，前期没什么预算（最多三千块钱或者给你们 5% 干股分成），能不能这周末先无偿帮我做个高保真交互 Demo 看看实力？",
  },
];

function normalizePublicPath(rawPath: string | null | undefined, slug: string): string {
  const trimmed = (rawPath ?? "").trim();
  if (trimmed) {
    if (trimmed.startsWith("/")) return trimmed;
    if (trimmed.startsWith("?")) return `/${trimmed}`;
    return `/${trimmed}`;
  }
  const cleanSlug = slug.trim() || "studio";
  return `/?intake=${encodeURIComponent(cleanSlug)}`;
}

function normalizeOptionalPath(rawPath: string | null | undefined): string | null {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return trimmed;
  if (trimmed.startsWith("?")) return `/${trimmed}`;
  return `/${trimmed}`;
}

function buildOriginJoinedUrl(publicPath: string): string {
  if (typeof window === "undefined" || !window.location?.origin) {
    return publicPath;
  }
  return `${window.location.origin}${publicPath}`;
}

function isLoopbackHostname(): boolean {
  if (typeof window === "undefined" || !window.location?.hostname) {
    return false;
  }
  const host = window.location.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function readStoredPlgRefSlug(): string | null {
  try {
    const val = window.sessionStorage.getItem(PLG_REF_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy selection copy
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function criterionStateLabelZh(state: CriterionVerificationState): string {
  switch (state) {
    case "confirmed":
      return "✓ 已提及";
    case "inferred":
      return "≈ 语义推断";
    case "contradicted":
      return "✕ 触犯红线";
    case "unknown":
    default:
      return "？ 待追问";
  }
}

function recommendedActionBadgeMeta(
  action: EvaluatePastedInquiryResponse["recommended_action"],
): {
  readonly label: string;
  readonly className: string;
} {
  if (action === "draft_proposal") {
    return {
      label: "✅ 高意向合格 · 建议直出方案",
      className: "bc-wedge-badge bc-wedge-badge--live",
    };
  }
  if (action === "polite_decline") {
    return {
      label: "🛡️ 命中劝退红线 · 建议礼貌婉拒或转荐",
      className: "bc-wedge-criterion-pill is-contradicted",
    };
  }
  return {
    label: "💬 关键要素待补齐 · 建议一键微信追问",
    className: "bc-wedge-criterion-pill is-unknown",
  };
}

function computeSessionRoundCount(session: PublicIntakeOwnerSessionView): number {
  if (typeof session.round_count === "number" && session.round_count > 0) {
    return session.round_count;
  }
  const guestTurns = session.messages.filter((m) => m.sender_role === "guest").length;
  return Math.max(1, guestTurns);
}

function inferRecommendedActionFromSession(
  session: PublicIntakeOwnerSessionView,
): EvaluatePastedInquiryResponse["recommended_action"] {
  if (
    session.status === "mismatched" ||
    session.scorecard.hard_disqualifier !== null
  ) {
    return "polite_decline";
  }
  if (
    session.status === "matched" &&
    (session.scorecard.fit_score ?? 0) >= 70 &&
    session.scorecard.verified_count >= 3
  ) {
    return "draft_proposal";
  }
  return "ask_followup";
}

function buildSynthesizedReplyForSession(
  session: PublicIntakeOwnerSessionView,
  action: EvaluatePastedInquiryResponse["recommended_action"],
  serviceMenu: readonly PublicIntakeServiceMenuItem[],
): string {
  const lastAssistantMsg = [...session.messages]
    .reverse()
    .find((m) => m.sender_role === "assistant");
  if (lastAssistantMsg && lastAssistantMsg.body.trim()) {
    return lastAssistantMsg.body.trim();
  }
  if (action === "polite_decline") {
    return "您好！感谢信任与详尽沟通。结合我们团队近期排期与当前阶段交付重心，暂时无法较好承接本次需求。为不耽误您的项目推进，建议优先对接专注该阶段实施的团队，祝项目进展顺利！";
  }
  const primaryService = serviceMenu[0];
  const serviceAnchor = primaryService
    ? `我们目前主力提供「${primaryService.title}」（参考周期 ${primaryService.timeline_label || "2–6 周"}）。`
    : "";
  const missingLabels = session.scorecard.criteria
    .filter((c) => c.state === "unknown")
    .slice(0, 2)
    .map((c) => c.label_zh);
  const askTarget =
    missingLabels.length > 0
      ? missingLabels.join("及")
      : "大致立项预算区间与期望上线时间";
  return `您好！已收到您的合作需求。${serviceAnchor}为便于主理人为您准确评估阶段方案，方便补充确认一下本项目的${askTarget}吗？`;
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function scrubOverflowPii(
  raw: string,
  knownIdentifiers: readonly string[] = [],
): string {
  let out = raw
    .replace(
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gu,
      "[已脱敏邮箱]",
    )
    .replace(
      /(?:微信号?|vx|wx|wechat|whatsapp|telegram|tg|联系方式|联系人)\s*[:：=为]?\s*[@a-zA-Z0-9._+-]{2,32}/giu,
      "[已脱敏社交账号]",
    )
    .replace(
      /(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]?\d{4}(?!\s*(?:元|万|人民币|美元|刀))/gu,
      (match) => {
        const digits = match.replace(/\D/gu, "");
        return digits.length >= 7 ? "[已脱敏电话]" : match;
      },
    )
    .replace(/(^|\s)@[a-zA-Z0-9_.-]{2,32}/gu, "$1[已脱敏账号]");

  for (const token of knownIdentifiers) {
    const clean = token.trim();
    if (clean.length >= 2 && clean !== "微信/邮件导入客户") {
      out = out.replace(new RegExp(escapeRegexLiteral(clean), "giu"), "[已隐去客户方]");
    }
  }
  return out.trim();
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");
}

function printServiceCardInIsolatedFrame(params: {
  readonly hostName: string;
  readonly roleTitle: string;
  readonly publicTitle: string;
  readonly publicWelcome: string;
  readonly availabilityLabel: string;
  readonly responseSlaLabel: string;
  readonly serviceMenu: readonly PublicIntakeServiceMenuItem[];
  readonly sampleDeliverablePreview: string;
  readonly publicQuestionsToAsk: string;
}): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return false;
  }
  try {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      document.body.removeChild(iframe);
      return false;
    }

    const servicesHtml =
      params.serviceMenu.length > 0
        ? `<div class="sec"><h2>标准合作范围与服务包</h2>${params.serviceMenu
            .map(
              (s) =>
                `<div class="svc"><strong>${escapeHtmlText(s.title)}</strong>${
                  s.deliverable_summary
                    ? `<p>${escapeHtmlText(s.deliverable_summary)}</p>`
                    : ""
                }<div class="meta">${escapeHtmlText(
                  [
                    s.timeline_label ? `周期：${s.timeline_label}` : "",
                    s.budget_band_label ? `参考投入：${s.budget_band_label}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                )}</div></div>`,
            )
            .join("")}</div>`
        : "";

    const sampleHtml = params.sampleDeliverablePreview.trim()
      ? `<div class="sec"><h2>交付物标准结构样例</h2><p>${escapeHtmlText(params.sampleDeliverablePreview.trim())}</p></div>`
      : "";

    const questionsHtml = params.publicQuestionsToAsk.trim()
      ? `<div class="sec"><h2>合作接洽需对齐要素</h2><p>${escapeHtmlText(params.publicQuestionsToAsk.trim())}</p></div>`
      : "";

    doc.open();
    doc.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>${escapeHtmlText(
      params.publicTitle || `${params.hostName} 商务合作接洽卡`,
    )}</title><style>
      body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:#111827;background:#fff;margin:28px;line-height:1.55;}
      h1{font-size:21px;margin:0 0 6px;}
      h2{font-size:14px;margin:0 0 8px;color:#1e293b;}
      .sub{font-size:13px;color:#475569;margin-bottom:12px;}
      .pills{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;font-size:12px;font-weight:600;}
      .pill{border:1px solid #94a3b8;border-radius:999px;padding:3px 10px;background:#f8fafc;}
      .sec{border:1px solid #cbd5e1;border-radius:12px;padding:12px 14px;margin-top:12px;}
      .svc{padding:8px 0;border-top:1px dashed #e2e8f0;}
      .svc:first-of-type{border-top:none;padding-top:0;}
      .svc p{margin:4px 0;font-size:12.5px;color:#334155;}
      .meta{font-size:11.5px;color:#1d4ed8;font-weight:600;}
      p{margin:0;font-size:13px;white-space:pre-wrap;}
    </style></head><body>
      <h1>${escapeHtmlText(params.publicTitle || `${params.hostName} · 商务合作接洽名片`)}</h1>
      <div class="sub">主理人：${escapeHtmlText(params.hostName)}${params.roleTitle ? ` · ${escapeHtmlText(params.roleTitle)}` : ""}</div>
      <div class="pills">
        ${params.availabilityLabel.trim() ? `<span class="pill">档期：${escapeHtmlText(params.availabilityLabel.trim())}</span>` : ""}
        ${params.responseSlaLabel.trim() ? `<span class="pill">响应承诺：${escapeHtmlText(params.responseSlaLabel.trim())}</span>` : ""}
      </div>
      ${params.publicWelcome.trim() ? `<div class="sec"><p>${escapeHtmlText(params.publicWelcome.trim())}</p></div>` : ""}
      ${servicesHtml}
      ${sampleHtml}
      ${questionsHtml}
    </body></html>`);
    doc.close();

    win.focus();
    win.print();
    window.setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 1500);
    return true;
  } catch {
    return false;
  }
}

function buildPlainTextWeChatServiceCard(params: {
  readonly hostName: string;
  readonly roleTitle: string;
  readonly publicTitle: string;
  readonly availabilityLabel: string;
  readonly responseSlaLabel: string;
  readonly serviceMenu: readonly PublicIntakeServiceMenuItem[];
  readonly publicQuestionsToAsk: string;
}): string {
  const lines: string[] = [
    `【${params.publicTitle || `${params.hostName} · 商务合作接洽名片`}】`,
    `主理人：${params.hostName}${params.roleTitle ? `（${params.roleTitle}）` : ""}`,
  ];
  if (params.availabilityLabel.trim()) {
    lines.push(`当前档期：${params.availabilityLabel.trim()}`);
  }
  if (params.responseSlaLabel.trim()) {
    lines.push(`响应时效：${params.responseSlaLabel.trim()}`);
  }
  if (params.serviceMenu.length > 0) {
    lines.push("", "标准合作服务包：");
    params.serviceMenu.forEach((svc, idx) => {
      const meta = [svc.timeline_label.trim(), svc.budget_band_label.trim()]
        .filter(Boolean)
        .join(" · ");
      lines.push(
        `${String(idx + 1)}. ${svc.title}${meta ? `（${meta}）` : ""}${svc.deliverable_summary ? ` — ${svc.deliverable_summary}` : ""}`,
      );
    });
  }
  if (params.publicQuestionsToAsk.trim()) {
    lines.push("", `合作评估请直接微信回复：${params.publicQuestionsToAsk.trim()}`);
  }
  return lines.join("\n");
}

export function IntakeGatekeeperModal({
  open,
  initialTab = "link_setup",
  initialSessionId = null,
  initialOverflowMode = false,
  localCliReady,
  me,
  overview,
  onClose,
  onSavedLink,
  onEvaluatedSession,
  onDraftProposal,
  onPublishedOverflowPost,
}: IntakeGatekeeperModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const linkTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const triageTabBtnRef = useRef<HTMLButtonElement | null>(null);
  const pastedTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef<boolean>(false);
  const isFormDirtyRef = useRef<boolean>(false);
  const hydratedLinkKeyRef = useRef<string | null>(null);
  const hydratedSessionIdRef = useRef<string | null>(null);
  const evalEpochRef = useRef<number>(0);

  const loopbackHost = isLoopbackHostname();

  const [activeTab, setActiveTab] = useState<"link_setup" | "paste_triage">(
    initialSessionId ? "paste_triage" : initialTab,
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    COMMERCIAL_PRESETS[0]?.id ?? "ai_software_studio",
  );
  const [probedCliReady, setProbedCliReady] = useState<boolean>(false);
  const [fetchedSessions, setFetchedSessions] = useState<
    readonly PublicIntakeOwnerSessionView[]
  >([]);

  // Tab 1 strictly decoupled Public vs. Private fields
  const [savedLink, setSavedLink] = useState<PublicIntakeLinkView | null>(
    overview?.active_link ?? null,
  );
  const [publicTitle, setPublicTitle] = useState<string>("");
  const [publicWelcome, setPublicWelcome] = useState<string>("");
  const [availabilityLabel, setAvailabilityLabel] = useState<string>("");
  const [responseSlaLabel, setResponseSlaLabel] = useState<string>("");
  const [serviceMenu, setServiceMenu] = useState<
    readonly PublicIntakeServiceMenuItem[]
  >(COMMERCIAL_PRESETS[0]?.serviceMenu ?? []);
  const [sampleDeliverablePreview, setSampleDeliverablePreview] =
    useState<string>("");
  const [publicQuestionsToAsk, setPublicQuestionsToAsk] = useState<string>("");
  const [privateCriteriaSummary, setPrivateCriteriaSummary] =
    useState<string>("");
  const [privateRejectRules, setPrivateRejectRules] = useState<string>("");
  const [quickPrompts, setQuickPrompts] = useState<readonly string[]>(
    COMMERCIAL_PRESETS[0]?.quickPrompts ?? [],
  );

  const [savingLink, setSavingLink] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<CopyTargetKey | null>(null);
  const [copyFailedTarget, setCopyFailedTarget] =
    useState<CopyTargetKey | null>(null);
  const [linkStatusNotice, setLinkStatusNotice] = useState<string | null>(null);

  // Tab 2 paste triage + Multi-round WeChat continuation + Overflow referral
  const [sampleIdx, setSampleIdx] = useState<number>(0);
  const [isSampleMode, setIsSampleMode] = useState<boolean>(false);
  const [inquiryText, setInquiryText] = useState<string>("");
  const [guestNameInput, setGuestNameInput] = useState<string>("");
  const [guestOrgInput, setGuestOrgInput] = useState<string>("");
  const [guestContactInput, setGuestContactInput] = useState<string>("");
  const [evaluating, setEvaluating] = useState<boolean>(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [evalResult, setEvalResult] =
    useState<EvaluatePastedInquiryResponse | null>(null);
  const [evaluatedSnapshot, setEvaluatedSnapshot] =
    useState<EvaluatedInquirySnapshot | null>(null);
  const [draftingProposal, setDraftingProposal] = useState<boolean>(false);

  // Multi-round append state
  const [targetSessionId, setTargetSessionId] = useState<string | null>(null);
  const [appendRoundMode, setAppendRoundMode] = useState<boolean>(false);
  const [attachContinuationLink, setAttachContinuationLink] = useState<boolean>(
    () => !isLoopbackHostname(),
  );

  // PII-Scrubbed Plaza Overflow referral panel state
  const [overflowOpen, setOverflowOpen] = useState<boolean>(false);
  const [overflowConsentConfirmed, setOverflowConsentConfirmed] =
    useState<boolean>(false);
  const [overflowBudgetBand, setOverflowBudgetBand] = useState<string>("");
  const [overflowTimeline, setOverflowTimeline] = useState<string>("");
  const [overflowTechTagsInput, setOverflowTechTagsInput] =
    useState<string>("");
  const [overflowSummary, setOverflowSummary] = useState<string>("");
  const [overflowReferralFeeNote, setOverflowReferralFeeNote] =
    useState<string>("");
  const [publishingOverflow, setPublishingOverflow] = useState<boolean>(false);
  const [overflowError, setOverflowError] = useState<string | null>(null);
  const [publishedOverflowPost, setPublishedOverflowPost] =
    useState<SocialPostView | null>(null);

  const effectiveCliReady =
    localCliReady !== undefined ? localCliReady : probedCliReady;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Probe local CLI runner readiness honestly when not explicitly provided via props
  useEffect(() => {
    if (!open || localCliReady !== undefined) return;
    let cancelled = false;
    platformApi
      .getRunnerStatus()
      .then((res) => {
        if (cancelled) return;
        const ready =
          res.runner_online &&
          !res.paused &&
          res.local_oar_runtimes.some(
            (rt) =>
              rt.state === "available" &&
              rt.runtime_installed &&
              rt.device_online &&
              rt.authenticated &&
              rt.model_ready,
          );
        setProbedCliReady(ready);
      })
      .catch(() => {
        if (!cancelled) {
          setProbedCliReady(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, localCliReady]);

  const hydrateFromExistingLink = (
    existing: PublicIntakeLinkView,
    fallbackPreset: CommercialGatekeeperPreset,
  ): void => {
    setPublicTitle(existing.public_title);
    setPublicWelcome(existing.public_welcome);
    setAvailabilityLabel(
      existing.availability_label ?? fallbackPreset.availabilityLabel,
    );
    setResponseSlaLabel(
      existing.response_sla_label ?? fallbackPreset.responseSlaLabel,
    );
    setServiceMenu(
      existing.service_menu && existing.service_menu.length > 0
        ? existing.service_menu
        : fallbackPreset.serviceMenu,
    );
    setSampleDeliverablePreview(
      existing.sample_deliverable_preview ??
        fallbackPreset.sampleDeliverablePreview,
    );
    setPublicQuestionsToAsk(
      existing.questions_to_ask || fallbackPreset.publicQuestionsToAsk,
    );
    setPrivateCriteriaSummary(
      existing.criteria_summary || fallbackPreset.privateCriteriaSummary,
    );
    setPrivateRejectRules(
      existing.reject_rules || fallbackPreset.privateRejectRules,
    );
    setQuickPrompts(
      existing.quick_prompts && existing.quick_prompts.length > 0
        ? existing.quick_prompts
        : fallbackPreset.quickPrompts,
    );
  };

  const seedOverflowFieldsFromEvaluation = (
    session: PublicIntakeOwnerSessionView,
    budgetText: string | null | undefined,
    openPanel: boolean,
  ): void => {
    const timelineCrit = session.scorecard.criteria.find(
      (c) => c.key === "timeline",
    );
    const derivedBudget =
      (budgetText ?? "").trim() ||
      session.scorecard.original_budget_text?.trim() ||
      "待同行按范围评估";
    const derivedTimeline =
      timelineCrit?.evidence_excerpt?.trim().slice(0, 32) || "2–6 周";
    const presetTag =
      selectedPresetId === "independent_advisor"
        ? "产品诊断, 增长顾问"
        : selectedPresetId === "early_vc_bp_triage"
          ? "早期投融资, BP 评估"
          : selectedPresetId === "high_ticket_b2b_quote"
            ? "OEM/ODM, 供应链定制"
            : "AI 工作流, 软件定制";

    const knownIds = [
      session.guest_display_name,
      session.guest_org,
      session.guest_contact_value,
      guestNameInput,
      guestOrgInput,
      guestContactInput,
    ];
    setOverflowBudgetBand(scrubOverflowPii(derivedBudget, knownIds));
    setOverflowTimeline(scrubOverflowPii(derivedTimeline, knownIds));
    setOverflowTechTagsInput((prev) => (prev.trim() ? prev : presetTag));
    setOverflowSummary(
      scrubOverflowPii(
        session.applicant_summary || "客户咨询定制项目开发与合作排期评估",
        knownIds,
      ),
    );
    setOverflowConsentConfirmed(Boolean(session.allow_peer_overflow_referral));
    setOverflowError(null);
    setPublishedOverflowPost(null);
    if (openPanel) {
      setOverflowOpen(true);
    }
  };

  const hydrateContinuationFromSession = (
    session: PublicIntakeOwnerSessionView,
    openOverflow: boolean,
  ): void => {
    evalEpochRef.current += 1;
    setEvaluating(false);
    setPublishingOverflow(false);
    const action = inferRecommendedActionFromSession(session);
    const synthesized: EvaluatePastedInquiryResponse = {
      session,
      scorecard: session.scorecard,
      recommended_action: action,
      suggested_followup_reply: buildSynthesizedReplyForSession(
        session,
        action,
        serviceMenu,
      ),
      ...(session.continuation_path !== undefined
        ? { continuation_path: session.continuation_path }
        : {}),
      round_count: computeSessionRoundCount(session),
    };
    setAttachContinuationLink(
      Boolean(session.continuation_path?.trim()) && !isLoopbackHostname(),
    );
    const sampleFlag = Boolean(session.is_sample);
    const cleanName =
      session.guest_display_name === "微信/邮件导入客户"
        ? ""
        : session.guest_display_name.trim();
    const cleanOrg = session.guest_org.trim();
    const cleanContact = session.guest_contact_value.trim();

    setActiveTab("paste_triage");
    setTargetSessionId(session.intake_session_id);
    setAppendRoundMode(true);
    setIsSampleMode(sampleFlag);
    setInquiryText("");
    setGuestNameInput(cleanName);
    setGuestOrgInput(cleanOrg);
    setGuestContactInput(cleanContact);
    setEvalError(null);
    setEvalResult(synthesized);
    setEvaluatedSnapshot({
      inquiryText: "",
      guestName: cleanName,
      guestOrg: cleanOrg,
      guestContact: cleanContact,
      isSample: sampleFlag,
    });
    seedOverflowFieldsFromEvaluation(
      session,
      session.scorecard.original_budget_text,
      openOverflow,
    );
  };

  // Initialize tab & hydrate active link fields ONLY on modal open or clean link arrival
  useEffect(() => {
    if (!open) {
      evalEpochRef.current += 1;
      setEvaluating(false);
      setPublishingOverflow(false);
      wasOpenRef.current = false;
      isFormDirtyRef.current = false;
      hydratedLinkKeyRef.current = null;
      hydratedSessionIdRef.current = null;
      return;
    }

    const justOpened = !wasOpenRef.current;
    if (justOpened) {
      wasOpenRef.current = true;
      isFormDirtyRef.current = false;
      setActiveTab(initialSessionId ? "paste_triage" : initialTab);
      setSaveError(null);
      setEvalError(null);
      setLinkStatusNotice(null);
      setCopiedTarget(null);
      setCopyFailedTarget(null);
      setAttachContinuationLink(!isLoopbackHostname());
      if (!initialSessionId) {
        setAppendRoundMode(false);
        setTargetSessionId(null);
        setOverflowOpen(Boolean(initialOverflowMode));
      }
    }

    const existing = overview?.active_link ?? null;
    if (existing) {
      setSavedLink(existing);
    } else if (justOpened) {
      setSavedLink(null);
    }

    const targetKey = existing
      ? `link:${existing.link_id}`
      : `actor:${me?.actor_id ?? "anon"}`;

    if (
      !justOpened &&
      (isFormDirtyRef.current || hydratedLinkKeyRef.current === targetKey)
    ) {
      return;
    }

    hydratedLinkKeyRef.current = targetKey;
    const defaultPreset = COMMERCIAL_PRESETS[0];
    if (!defaultPreset) return;
    const hostDisplay = me?.display_name?.trim() || "主理人";
    if (existing) {
      hydrateFromExistingLink(existing, defaultPreset);
    } else {
      setPublicTitle(`${hostDisplay} · ${defaultPreset.publicTitleSuffix}`);
      setPublicWelcome(
        me?.gatekeeper?.welcome_tip?.trim() || defaultPreset.publicWelcome,
      );
      setAvailabilityLabel(defaultPreset.availabilityLabel);
      setResponseSlaLabel(defaultPreset.responseSlaLabel);
      setServiceMenu(defaultPreset.serviceMenu);
      setSampleDeliverablePreview(defaultPreset.sampleDeliverablePreview);
      setPublicQuestionsToAsk(defaultPreset.publicQuestionsToAsk);
      setPrivateCriteriaSummary(
        me?.gatekeeper?.rules?.trim() || defaultPreset.privateCriteriaSummary,
      );
      setPrivateRejectRules(defaultPreset.privateRejectRules);
      setQuickPrompts(defaultPreset.quickPrompts);
    }
  }, [
    open,
    initialTab,
    initialSessionId,
    initialOverflowMode,
    overview?.active_link,
    me,
  ]);

  // If overview was not yet loaded by parent (or initialSessionId needs fresh sessions), fetch quietly on open
  useEffect(() => {
    if (!open) return;
    const needsLink = !overview?.active_link;
    const cleanInitSid = (initialSessionId ?? "").trim();
    const hasSessionInProps =
      !cleanInitSid ||
      Boolean(
        overview?.sessions.some((s) => s.intake_session_id === cleanInitSid),
      );
    if (!needsLink && hasSessionInProps) return;

    let cancelled = false;
    platformApi
      .getIntakeLinksOverview()
      .then((res) => {
        if (cancelled) return;
        setFetchedSessions(res.sessions);
        const fetchedLink = res.active_link;
        const fallbackPreset = COMMERCIAL_PRESETS[0];
        if (fetchedLink && fallbackPreset) {
          setSavedLink((prev) => {
            if (prev) return prev;
            if (!isFormDirtyRef.current) {
              hydratedLinkKeyRef.current = `link:${fetchedLink.link_id}`;
              hydrateFromExistingLink(fetchedLink, fallbackPreset);
            }
            return fetchedLink;
          });
        }
      })
      .catch(() => {
        // Ignore unauthenticated or offline fallback
      });
    return () => {
      cancelled = true;
    };
  }, [open, overview?.active_link, overview?.sessions, initialSessionId]);

  const availableSessions = useMemo(() => {
    const base = overview?.sessions ?? fetchedSessions;
    return base.filter((s) => !s.is_sample);
  }, [overview?.sessions, fetchedSessions]);

  // Hydrate external initialSessionId when modal opens or initialSessionId changes
  useEffect(() => {
    if (!open) return;
    const cleanSid = (initialSessionId ?? "").trim();
    if (!cleanSid) return;
    const hydrationKey = `${cleanSid}:${String(Boolean(initialOverflowMode))}`;
    if (hydratedSessionIdRef.current === hydrationKey) return;

    const allCandidates = [
      ...(overview?.sessions ?? []),
      ...fetchedSessions,
    ];
    const matched = allCandidates.find((s) => s.intake_session_id === cleanSid);
    if (matched) {
      hydratedSessionIdRef.current = hydrationKey;
      hydrateContinuationFromSession(matched, Boolean(initialOverflowMode));
      window.requestAnimationFrame(() => {
        pastedTextareaRef.current?.focus();
      });
    } else {
      // Bind targetSessionId immediately and purge any previous client's result while loading
      evalEpochRef.current += 1;
      setEvaluating(false);
      setPublishingOverflow(false);
      setActiveTab("paste_triage");
      setTargetSessionId(cleanSid);
      setAppendRoundMode(true);
      setEvalResult(null);
      setEvaluatedSnapshot(null);
      setInquiryText("");
      setGuestNameInput("");
      setGuestOrgInput("");
      setGuestContactInput("");
      setIsSampleMode(false);
      setPublishedOverflowPost(null);
      setEvalError(null);
      if (initialOverflowMode) {
        setOverflowOpen(true);
      }
    }
  }, [open, initialSessionId, initialOverflowMode, overview?.sessions, fetchedSessions]);

  // Modal keyboard focus trap & Escape handling
  useEffect(() => {
    if (!open) return;
    const previousActive =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialogEl = dialogRef.current;
    const getTabbableElements = (root: HTMLElement): HTMLElement[] =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (el) =>
          el.tabIndex >= 0 &&
          !el.hasAttribute("hidden") &&
          el.getClientRects().length > 0,
      );

    const focusables = dialogEl ? getTabbableElements(dialogEl) : [];
    (focusables[0] ?? dialogEl)?.focus();

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const items = getTabbableElements(dialogRef.current);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first && last) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last && first) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previousActive?.focus?.();
    };
  }, [open, onClose]);

  const applyPreset = (preset: CommercialGatekeeperPreset): void => {
    const hostDisplay = me?.display_name?.trim() || "主理人";
    isFormDirtyRef.current = true;
    setSelectedPresetId(preset.id);
    setPublicTitle(`${hostDisplay} · ${preset.publicTitleSuffix}`);
    setPublicWelcome(preset.publicWelcome);
    setAvailabilityLabel(preset.availabilityLabel);
    setResponseSlaLabel(preset.responseSlaLabel);
    setServiceMenu(preset.serviceMenu);
    setSampleDeliverablePreview(preset.sampleDeliverablePreview);
    setPublicQuestionsToAsk(preset.publicQuestionsToAsk);
    setPrivateCriteriaSummary(preset.privateCriteriaSummary);
    setPrivateRejectRules(preset.privateRejectRules);
    setQuickPrompts(preset.quickPrompts);
    setLinkStatusNotice(
      `已填入「${preset.pillLabel}」顾问式接洽配置（公开服务菜单与私有红线已自动隔离），右侧实时同步预览`,
    );
  };

  const cleanedServiceMenu = useMemo(
    () =>
      serviceMenu
        .map((item, idx) => ({
          id: item.id || `svc_${String(idx + 1)}`,
          title: item.title.trim(),
          deliverable_summary: item.deliverable_summary.trim(),
          timeline_label: item.timeline_label.trim(),
          budget_band_label: item.budget_band_label.trim(),
        }))
        .filter((item) => item.title.length > 0),
    [serviceMenu],
  );

  const handleUpdateServiceRow = (
    idx: number,
    patch: Partial<PublicIntakeServiceMenuItem>,
  ): void => {
    isFormDirtyRef.current = true;
    setServiceMenu((prev) =>
      prev.map((row, rowIdx) => (rowIdx === idx ? { ...row, ...patch } : row)),
    );
  };

  const handleAddServiceRow = (): void => {
    if (serviceMenu.length >= 4) return;
    isFormDirtyRef.current = true;
    setServiceMenu((prev) => [
      ...prev,
      {
        id: `svc_${String(Date.now())}`,
        title: "新增合作服务包",
        deliverable_summary: "简要说明交付范围与验收成果",
        timeline_label: "2–4 周",
        budget_band_label: "按范围评估",
      },
    ]);
  };

  const handleRemoveServiceRow = (idx: number): void => {
    isFormDirtyRef.current = true;
    setServiceMenu((prev) => prev.filter((_, rowIdx) => rowIdx !== idx));
  };

  const handleSaveIntakeLink = async (): Promise<void> => {
    if (savingLink) return;
    setSavingLink(true);
    setSaveError(null);
    setLinkStatusNotice(null);
    try {
      const trimmedTitle =
        publicTitle.trim() ||
        `${me?.display_name?.trim() || "主理人"} 的商务合作接洽席`;
      const trimmedWelcome =
        publicWelcome.trim() ||
        "您好！请简述合作目标、预算范围与期望启动时间，我将整理立项摘要直呈主理人。";
      const referredBySlug = readStoredPlgRefSlug();

      const res = await platformApi.upsertIntakeLink({
        source_kind: "profile",
        ...(savedLink?.slug ? { slug: savedLink.slug } : {}),
        public_title: trimmedTitle,
        public_welcome: trimmedWelcome,
        questions_to_ask: publicQuestionsToAsk.trim(),
        criteria_summary: privateCriteriaSummary.trim(),
        reject_rules: privateRejectRules.trim(),
        service_menu: cleanedServiceMenu,
        sample_deliverable_preview: sampleDeliverablePreview.trim(),
        availability_label: availabilityLabel.trim(),
        response_sla_label: responseSlaLabel.trim(),
        quick_prompts: quickPrompts,
        ...(referredBySlug ? { referred_by_slug: referredBySlug } : {}),
        status: "active",
      });

      setSavedLink(res.link);
      isFormDirtyRef.current = false;
      hydratedLinkKeyRef.current = `link:${res.link.link_id}`;
      onSavedLink?.(res.link);
      setLinkStatusNotice(
        loopbackHost
          ? "✅ 顾问式接洽配置已保存！当前处于本机预览地址，推荐直接复制下方「纯文字微信服务名片」或导出 PDF 服务卡发给客户。"
          : "✅ 免登录顾问式接洽外链已保存并生效！可直接复制发给外部微信或邮件客户。",
      );
    } catch (err: unknown) {
      setSaveError(
        err instanceof Error ? err.message : "保存门神外链失败，请稍后重试。",
      );
    } finally {
      setSavingLink(false);
    }
  };

  const effectivePublicPath = savedLink
    ? normalizePublicPath(savedLink.public_path, savedLink.slug)
    : null;
  const fullPublicUrl = effectivePublicPath
    ? buildOriginJoinedUrl(effectivePublicPath)
    : "";

  const plainWeChatServiceCard = useMemo(
    () =>
      buildPlainTextWeChatServiceCard({
        hostName: me?.display_name?.trim() || "工作室主理人",
        roleTitle: me?.role_title?.trim() || "",
        publicTitle: publicTitle.trim(),
        availabilityLabel,
        responseSlaLabel,
        serviceMenu: cleanedServiceMenu,
        publicQuestionsToAsk,
      }),
    [
      me?.display_name,
      me?.role_title,
      publicTitle,
      availabilityLabel,
      responseSlaLabel,
      cleanedServiceMenu,
      publicQuestionsToAsk,
    ],
  );

  const wechatAutoReplyPitch = useMemo(() => {
    if (loopbackHost) {
      return plainWeChatServiceCard;
    }
    const hostDisplay = me?.display_name?.trim() || "我";
    const titleLabel = publicTitle.trim() || "商务合作接洽通道";
    return `你好！合作咨询/项目评估可点开我的免注册商务接洽席（${titleLabel}）查看近期档期与标准服务范围，登记关键需求后将立即生成立项摘要，${hostDisplay}会按承诺时效本人跟进：${fullPublicUrl}`;
  }, [
    loopbackHost,
    plainWeChatServiceCard,
    me?.display_name,
    publicTitle,
    fullPublicUrl,
  ]);

  // Note: privateCriteriaSummary & privateRejectRules are strictly excluded from public previewOverride
  const livePreviewOverride: Partial<PublicIntakeGuestLandingView> = useMemo(
    () => ({
      slug: savedLink?.slug ?? me?.handle ?? "preview-draft",
      status: "active",
      host: {
        display_name: me?.display_name?.trim() || "工作室主理人",
        handle: me?.handle || "studio",
        role_title:
          me?.role_title?.trim() ||
          me?.bio?.trim().slice(0, 38) ||
          "独立顾问 · AI 工作室主理人",
        avatar_emoji: me?.avatar_emoji || "🧭",
        avatar_hue: me?.avatar_hue ?? 210,
      },
      assistant: {
        display_name: "AI 商务顾问",
        avatar_emoji: "⚡",
        avatar_hue: 160,
      },
      public_title: publicTitle,
      public_welcome: publicWelcome,
      availability_label: availabilityLabel,
      response_sla_label: responseSlaLabel,
      service_menu: cleanedServiceMenu,
      sample_deliverable_preview: sampleDeliverablePreview,
      quick_prompts: quickPrompts,
    }),
    [
      savedLink?.slug,
      me,
      publicTitle,
      publicWelcome,
      availabilityLabel,
      responseSlaLabel,
      cleanedServiceMenu,
      sampleDeliverablePreview,
      quickPrompts,
    ],
  );

  const handleCopy = async (
    target: CopyTargetKey,
    value: string,
  ): Promise<void> => {
    if (!value) return;
    const ok = await copyTextSafe(value);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    if (ok) {
      setCopyFailedTarget(null);
      setCopiedTarget(target);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedTarget((curr) => (curr === target ? null : curr));
        copyTimerRef.current = null;
      }, 2200);
    } else {
      setCopiedTarget(null);
      setCopyFailedTarget(target);
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFailedTarget((curr) => (curr === target ? null : curr));
        copyTimerRef.current = null;
      }, 2800);
    }
  };

  const handlePrintServiceCard = (): void => {
    const printed = printServiceCardInIsolatedFrame({
      hostName: me?.display_name?.trim() || "工作室主理人",
      roleTitle: me?.role_title?.trim() || "",
      publicTitle: publicTitle.trim(),
      publicWelcome,
      availabilityLabel,
      responseSlaLabel,
      serviceMenu: cleanedServiceMenu,
      sampleDeliverablePreview,
      publicQuestionsToAsk,
    });
    if (
      !printed &&
      typeof window !== "undefined" &&
      typeof window.print === "function"
    ) {
      window.print();
    }
  };

  const isCurrentInputSample = isSampleMode;

  // P0 Anti-Mixup Stale Lock:
  // - In normal mode: any edit to inquiry text, client name, org, or contact locks stale session drafting.
  // - In appendRoundMode: if user has pasted new round text into textarea, lock drafting until the new round is evaluated.
  const isStaleAfterEdit = Boolean(
    evalResult &&
      ((appendRoundMode &&
        targetSessionId &&
        evalResult.session.intake_session_id !== targetSessionId) ||
        (evaluatedSnapshot &&
          (inquiryText.trim() !== evaluatedSnapshot.inquiryText ||
            guestNameInput.trim() !== evaluatedSnapshot.guestName ||
            guestOrgInput.trim() !== evaluatedSnapshot.guestOrg ||
            guestContactInput.trim() !== evaluatedSnapshot.guestContact ||
            isSampleMode !== evaluatedSnapshot.isSample))),
  );

  const handleResetToFreshClientMode = (): void => {
    evalEpochRef.current += 1;
    setEvaluating(false);
    setPublishingOverflow(false);
    setAppendRoundMode(false);
    setTargetSessionId(null);
    setIsSampleMode(false);
    setGuestNameInput("");
    setGuestOrgInput("");
    setGuestContactInput("");
    setInquiryText("");
    setEvalResult(null);
    setEvaluatedSnapshot(null);
    setEvalError(null);
    setOverflowOpen(false);
    setPublishedOverflowPost(null);
  };

  const handleFillSampleInquiry = (): void => {
    const sample =
      SAMPLE_PASTED_INQUIRIES[sampleIdx % SAMPLE_PASTED_INQUIRIES.length];
    if (!sample) return;
    evalEpochRef.current += 1;
    setEvaluating(false);
    setPublishingOverflow(false);
    setAppendRoundMode(false);
    setTargetSessionId(null);
    setIsSampleMode(true);
    setGuestNameInput(sample.guestName);
    setGuestOrgInput(sample.guestOrg);
    setGuestContactInput(sample.guestContact);
    setInquiryText(sample.text);
    setSampleIdx((prev) => prev + 1);
    setEvalError(null);
  };

  const handleClearSampleInquiry = (): void => {
    handleResetToFreshClientMode();
  };

  const currentRoundCount = useMemo(() => {
    if (!evalResult) return 1;
    if (typeof evalResult.round_count === "number" && evalResult.round_count > 0) {
      return evalResult.round_count;
    }
    return computeSessionRoundCount(evalResult.session);
  }, [evalResult]);

  const handleEnterAppendRound = (): void => {
    if (!evalResult) return;
    const sid = evalResult.session.intake_session_id;
    const cleanName =
      guestNameInput.trim() ||
      (evalResult.session.guest_display_name === "微信/邮件导入客户"
        ? ""
        : evalResult.session.guest_display_name.trim());
    const cleanOrg = guestOrgInput.trim() || evalResult.session.guest_org.trim();
    const cleanContact =
      guestContactInput.trim() || evalResult.session.guest_contact_value.trim();
    const sampleFlag = Boolean(evalResult.session.is_sample || isSampleMode);

    setTargetSessionId(sid);
    setAppendRoundMode(true);
    setInquiryText("");
    setGuestNameInput(cleanName);
    setGuestOrgInput(cleanOrg);
    setGuestContactInput(cleanContact);
    setEvaluatedSnapshot({
      inquiryText: "",
      guestName: cleanName,
      guestOrg: cleanOrg,
      guestContact: cleanContact,
      isSample: sampleFlag,
    });
    setEvalError(null);
    window.requestAnimationFrame(() => {
      pastedTextareaRef.current?.focus();
    });
  };

  const handleEvaluatePastedInquiry = async (options?: {
    readonly forceMode?: "fresh" | "append_round";
  }): Promise<void> => {
    const cleanText = inquiryText.trim();
    if (!cleanText || evaluating) {
      if (!cleanText) {
        setEvalError(
          appendRoundMode
            ? `请先粘贴客户第 ${String(currentRoundCount + 1)} 轮微信新回复内容。`
            : "请先粘贴一段微信聊天记录、客户邮件或项目 BP 摘要。",
        );
      }
      return;
    }

    const cleanName = guestNameInput.trim();
    const cleanOrg = guestOrgInput.trim();
    const cleanContact = guestContactInput.trim();
    const sampleFlag = isSampleMode;

    const useAppend =
      options?.forceMode === "fresh"
        ? false
        : options?.forceMode === "append_round"
          ? Boolean(targetSessionId || evalResult?.session.intake_session_id)
          : Boolean(appendRoundMode && targetSessionId);
    const activeSid = useAppend
      ? targetSessionId ?? evalResult?.session.intake_session_id ?? null
      : null;

    const reqEpoch = evalEpochRef.current + 1;
    evalEpochRef.current = reqEpoch;
    setPublishingOverflow(false);
    setEvaluating(true);
    setEvalError(null);
    try {
      const res = await platformApi.evaluatePastedInquiry({
        inquiry_text: cleanText,
        ...(useAppend && activeSid
          ? {
              intake_session_id: activeSid,
              append_mode: "append_round" as const,
            }
          : {}),
        ...(cleanName ? { guest_display_name: cleanName } : {}),
        ...(cleanOrg ? { guest_org: cleanOrg } : {}),
        ...(cleanContact ? { guest_contact_value: cleanContact } : {}),
        ...(privateCriteriaSummary.trim()
          ? { criteria_summary: privateCriteriaSummary.trim() }
          : {}),
        ...(publicQuestionsToAsk.trim()
          ? { questions_to_ask: publicQuestionsToAsk.trim() }
          : {}),
        ...(privateRejectRules.trim()
          ? { reject_rules: privateRejectRules.trim() }
          : {}),
        ...(sampleFlag ? { is_sample: true } : {}),
      });

      if (evalEpochRef.current !== reqEpoch) return;

      const resolvedName =
        cleanName ||
        (res.session.guest_display_name === "微信/邮件导入客户"
          ? ""
          : res.session.guest_display_name.trim());
      const resolvedOrg = cleanOrg || res.session.guest_org.trim();
      const resolvedContact =
        cleanContact || res.session.guest_contact_value.trim();

      setTargetSessionId(res.session.intake_session_id);
      setAppendRoundMode(false);
      setAttachContinuationLink(
        Boolean((res.continuation_path ?? res.session.continuation_path)?.trim()) &&
          !loopbackHost,
      );
      setGuestNameInput(resolvedName);
      setGuestOrgInput(resolvedOrg);
      setGuestContactInput(resolvedContact);
      setEvalResult(res);
      setEvaluatedSnapshot({
        inquiryText: cleanText,
        guestName: resolvedName,
        guestOrg: resolvedOrg,
        guestContact: resolvedContact,
        isSample: sampleFlag,
      });
      seedOverflowFieldsFromEvaluation(
        res.session,
        res.scorecard.original_budget_text,
        res.recommended_action === "polite_decline" && Boolean(initialOverflowMode),
      );
      onEvaluatedSession?.(res.session);
    } catch (err: unknown) {
      if (evalEpochRef.current !== reqEpoch) return;
      setEvalError(
        err instanceof Error ? err.message : "核验询盘失败，请稍后重试。",
      );
    } finally {
      if (evalEpochRef.current === reqEpoch) {
        setEvaluating(false);
      }
    }
  };

  const hasResumableContinuationPath = Boolean(
    (evalResult?.continuation_path ?? evalResult?.session.continuation_path)?.trim(),
  );

  const resolvedContinuationPath = useMemo(() => {
    const raw = hasResumableContinuationPath
      ? (evalResult?.continuation_path ?? evalResult?.session.continuation_path)
      : effectivePublicPath;
    return normalizeOptionalPath(raw);
  }, [
    hasResumableContinuationPath,
    evalResult?.continuation_path,
    evalResult?.session.continuation_path,
    effectivePublicPath,
  ]);

  const resolvedContinuationUrl = useMemo(
    () =>
      resolvedContinuationPath
        ? buildOriginJoinedUrl(resolvedContinuationPath)
        : "",
    [resolvedContinuationPath],
  );

  const composedFollowupReplyText = useMemo(() => {
    const base = (evalResult?.suggested_followup_reply ?? "").trim();
    if (!base) return "";
    if (
      evalResult?.recommended_action !== "ask_followup" ||
      !attachContinuationLink ||
      !resolvedContinuationUrl
    ) {
      return base;
    }
    if (base.includes(resolvedContinuationUrl)) {
      return base;
    }
    const linkIntro = hasResumableContinuationPath
      ? "也可免注册查看标准服务包与近期档期、直接在线续聊补充需求"
      : "也可免注册浏览我们的标准服务包与近期档期介绍（问题可直接在此微信回复）";
    return `${base}\n\n${linkIntro}：${resolvedContinuationUrl}`;
  }, [
    evalResult?.suggested_followup_reply,
    evalResult?.recommended_action,
    attachContinuationLink,
    resolvedContinuationUrl,
    hasResumableContinuationPath,
  ]);

  const overflowConsentWeChatPitch = useMemo(() => {
    const hostDisplay = me?.display_name?.trim() || "我们团队";
    return `您好！刚认真评估了您的项目诉求，由于${hostDisplay}近期排期与当前阶段交付方向暂无法较好承接本次需求，为不耽误您的上线进度，如您同意，我可将您的需求剥离姓名、公司与联系方式后，脱敏转荐给平台内经过实盘锁单认证的同行工作室为您对接，请问是否方便？`;
  }, [me?.display_name]);

  const handlePublishOverflowLead = async (): Promise<void> => {
    if (!evalResult || publishingOverflow) return;
    if (!overflowConsentConfirmed) {
      setOverflowError("请先向客户确认并勾选「已获客户同意脱敏转介绍」。");
      return;
    }
    const knownIds = [
      guestNameInput,
      guestOrgInput,
      guestContactInput,
      evalResult.session.guest_display_name,
      evalResult.session.guest_org,
      evalResult.session.guest_contact_value,
    ];
    const cleanBudget = scrubOverflowPii(overflowBudgetBand, knownIds);
    if (!cleanBudget) {
      setOverflowError("请填写脱敏预算档位（如：2–4 万元 或 待同行评估）。");
      return;
    }

    const tags = overflowTechTagsInput
      .split(/[,，、/]/u)
      .map((s) => scrubOverflowPii(s, knownIds))
      .filter(Boolean)
      .slice(0, 6);
    const cleanTimeline = scrubOverflowPii(overflowTimeline, knownIds);
    const cleanSummary = scrubOverflowPii(overflowSummary, knownIds);
    const cleanFeeNote = scrubOverflowPii(overflowReferralFeeNote, knownIds);

    setOverflowBudgetBand(cleanBudget);
    setOverflowTimeline(cleanTimeline);
    setOverflowSummary(cleanSummary);
    setOverflowReferralFeeNote(cleanFeeNote);

    const reqEpoch = evalEpochRef.current;
    setPublishingOverflow(true);
    setOverflowError(null);
    try {
      const res = await platformApi.publishOverflowLeadToPlaza({
        intake_session_id: evalResult.session.intake_session_id,
        ...(cleanSummary ? { raw_requirement_summary: cleanSummary } : {}),
        budget_band_label: cleanBudget,
        ...(cleanTimeline ? { timeline_label: cleanTimeline } : {}),
        ...(tags.length > 0 ? { tech_stack_tags: tags } : {}),
        ...(cleanFeeNote ? { referral_fee_note: cleanFeeNote } : {}),
        client_consent_confirmed: true,
      });
      if (evalEpochRef.current !== reqEpoch) return;
      setPublishedOverflowPost(res.post);
      onPublishedOverflowPost?.(res.post);
    } catch (err: unknown) {
      if (evalEpochRef.current !== reqEpoch) return;
      setOverflowError(
        err instanceof Error
          ? err.message
          : "发布脱敏转包商机至广场失败，请稍后重试。",
      );
    } finally {
      if (evalEpochRef.current === reqEpoch) {
        setPublishingOverflow(false);
      }
    }
  };

  const handleTriggerDraftProposal = async (): Promise<void> => {
    if (!evalResult || draftingProposal || isStaleAfterEdit) return;
    setDraftingProposal(true);
    setEvalError(null);
    try {
      const clientLabel = [guestNameInput.trim(), guestOrgInput.trim()]
        .filter(Boolean)
        .join(" / ");
      const sessionGuestMessages = evalResult.session.messages
        .filter((m) => m.sender_role === "guest")
        .map((m) => m.body.trim())
        .filter(Boolean)
        .join("\n");
      const rawText = sessionGuestMessages || inquiryText.trim();
      const fallbackClientName =
        evalResult.session.guest_display_name &&
        evalResult.session.guest_display_name !== "微信/邮件导入客户"
          ? evalResult.session.guest_display_name
          : "";

      const payload: DraftCommercialProposalInput = {
        intake_session_id: evalResult.session.intake_session_id,
        ...(rawText ? { raw_inquiry_text: rawText } : {}),
        ...(clientLabel
          ? { client_name: clientLabel }
          : fallbackClientName
            ? { client_name: fallbackClientName }
            : {}),
        deliverable_kind:
          selectedPresetId === "early_vc_bp_triage"
            ? "due_diligence_memo"
            : "quote_proposal",
      };

      if (onDraftProposal) {
        await onDraftProposal(payload);
        onClose();
      } else {
        await platformApi.draftCommercialProposal(payload);
        onClose();
      }
    } catch (err: unknown) {
      setEvalError(
        err instanceof Error
          ? err.message
          : "生成方案草稿失败，请稍后重试。",
      );
    } finally {
      setDraftingProposal(false);
    }
  };

  if (!open) return null;

  const isFollowupPrimary = evalResult?.recommended_action === "ask_followup";
  const draftButtonLabel = draftingProposal
    ? effectiveCliReady
      ? "正在调起本机 CLI 编译方案…"
      : "正在按商业红线编译方案…"
    : isStaleAfterEdit
      ? appendRoundMode
        ? "请先点击上方追加核验新回复后再生成方案"
        : "请先点击上方重新核验后再生成方案"
      : isFollowupPrimary
        ? effectiveCliReady
          ? "⚡ 先行调用本机 CLI 起草初步报价框架"
          : "📄 先行按商业红线编译初步报价框架"
        : effectiveCliReady
          ? "⚡ 调用本机 CLI 生成可批注报价/方案草稿"
          : "📄 按商业红线编译可批注报价/方案草稿";

  return (
    <div
      className="bc-intake-modal-backdrop"
      data-testid="intake-gatekeeper-modal"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bc-intake-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc-intake-modal-heading"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header + Dual Tab Switcher */}
        <header className="bc-intake-modal-header bc-no-print">
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div
              id="bc-intake-modal-heading"
              style={{
                fontSize: 16.5,
                fontWeight: 760,
                letterSpacing: "-0.02em",
              }}
            >
              接收客户咨询
            </div>
            <div style={{ fontSize: 12, color: "var(--cw-text-muted)" }}>
              内部筛选条件不会随咨询链接公开。
            </div>
          </div>

          <div className="bc-wedge-actions-row">
            <div
              className="bc-intake-modal-tabs"
              role="tablist"
              aria-label="选择咨询方式"
              onKeyDown={(e) => {
                if (
                  e.key === "ArrowRight" ||
                  e.key === "ArrowLeft" ||
                  e.key === "Home" ||
                  e.key === "End"
                ) {
                  e.preventDefault();
                  const nextTab =
                    e.key === "Home"
                      ? "link_setup"
                      : e.key === "End"
                        ? "paste_triage"
                        : activeTab === "link_setup"
                          ? "paste_triage"
                          : "link_setup";
                  setActiveTab(nextTab);
                  if (nextTab === "link_setup") {
                    linkTabBtnRef.current?.focus();
                  } else {
                    triageTabBtnRef.current?.focus();
                  }
                }
              }}
            >
              <button
                ref={linkTabBtnRef}
                id="bc-intake-tab-link-setup"
                type="button"
                role="tab"
                tabIndex={activeTab === "link_setup" ? 0 : -1}
                aria-selected={activeTab === "link_setup"}
                aria-controls="bc-intake-panel-link-setup"
                className={`bc-intake-modal-tab${activeTab === "link_setup" ? " active" : ""}`}
                data-testid="intake-tab-link-setup"
                onClick={() => setActiveTab("link_setup")}
              >
                <Link2 size={14} />
                <span>咨询链接</span>
              </button>
              <button
                ref={triageTabBtnRef}
                id="bc-intake-tab-paste-triage"
                type="button"
                role="tab"
                tabIndex={activeTab === "paste_triage" ? 0 : -1}
                aria-selected={activeTab === "paste_triage"}
                aria-controls="bc-intake-panel-paste-triage"
                className={`bc-intake-modal-tab${activeTab === "paste_triage" ? " active" : ""}`}
                data-testid="intake-tab-paste-triage"
                onClick={() => setActiveTab("paste_triage")}
              >
                <ClipboardPaste size={14} />
                <span>粘贴询盘</span>
              </button>
            </div>

            <button
              type="button"
              className="bc-wedge-btn-ghost"
              onClick={onClose}
              aria-label="关闭客户咨询"
              title="关闭"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* Modal Scrollable Body */}
        <div className="bc-intake-modal-body">
          {activeTab === "link_setup" ? (
            <div
              id="bc-intake-panel-link-setup"
              role="tabpanel"
              aria-labelledby="bc-intake-tab-link-setup"
              className="bc-intake-modal-split"
            >
              {/* Left Column: 4 Presets + Strictly Decoupled Public (①②) vs Private (③) Sections */}
              <div className="bc-intake-modal-form-col bc-no-print">
                <div className="bc-intake-field-card">
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: "var(--cw-text-secondary)",
                    }}
                  >
                    一键套用高转化行业接洽模板（自动分离对客服务菜单与内部底价红线）：
                  </span>
                  <div className="bc-intake-preset-grid">
                    {COMMERCIAL_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`bc-intake-preset-pill${selectedPresetId === preset.id ? " active" : ""}`}
                        data-testid={`intake-preset-${preset.id}`}
                        onClick={() => applyPreset(preset)}
                      >
                        <span>{preset.pillLabel}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Section 1: Public Title, Availability SLA & Standard Service Menu */}
                <div className="bc-intake-field-card" style={{ gap: 9 }}>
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
                      htmlFor="bc-intake-title-input"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 730,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      ① 公开接待标题、档期 SLA 与标准服务包菜单
                    </label>
                    <span className="bc-wedge-badge bc-wedge-badge--external">
                      🌐 访客落地页公开展示
                    </span>
                  </div>

                  <input
                    id="bc-intake-title-input"
                    type="text"
                    className="bc-public-intake-text-input"
                    data-testid="intake-public-title-input"
                    value={publicTitle}
                    placeholder="例如：林总 · AI 与软件定制商务接洽席"
                    onChange={(e) => {
                      isFormDirtyRef.current = true;
                      setPublicTitle(e.target.value);
                    }}
                  />

                  <textarea
                    id="bc-intake-welcome-input"
                    className="bc-intake-textarea"
                    data-testid="intake-public-welcome-input"
                    rows={2}
                    value={publicWelcome}
                    aria-label="首句欢迎语"
                    placeholder="客户点开链接看到的第一句顾问欢迎语…"
                    onChange={(e) => {
                      isFormDirtyRef.current = true;
                      setPublicWelcome(e.target.value);
                    }}
                  />

                  <div className="bc-public-intake-contact-grid">
                    <div className="bc-public-intake-field">
                      <label
                        className="bc-public-intake-label"
                        htmlFor="bc-intake-availability-input"
                      >
                        当前实时档期状态
                      </label>
                      <input
                        id="bc-intake-availability-input"
                        type="text"
                        className="bc-public-intake-text-input"
                        data-testid="intake-availability-input"
                        value={availabilityLabel}
                        placeholder="如：本月可新接 2 个定制项目"
                        onChange={(e) => {
                          isFormDirtyRef.current = true;
                          setAvailabilityLabel(e.target.value);
                        }}
                      />
                    </div>

                    <div className="bc-public-intake-field">
                      <label
                        className="bc-public-intake-label"
                        htmlFor="bc-intake-sla-input"
                      >
                        主理人响应时效承诺
                      </label>
                      <input
                        id="bc-intake-sla-input"
                        type="text"
                        className="bc-public-intake-text-input"
                        data-testid="intake-sla-input"
                        value={responseSlaLabel}
                        placeholder="如：工作日 2 小时内本人响应"
                        onChange={(e) => {
                          isFormDirtyRef.current = true;
                          setResponseSlaLabel(e.target.value);
                        }}
                      />
                    </div>
                  </div>

                  {/* Editable Standard Service Packages */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      marginTop: 2,
                    }}
                  >
                    <span className="bc-public-intake-label">
                      标准合作服务包（帮助真实买方建立预期，点击即可带入咨询）：
                    </span>
                    {serviceMenu.length < 4 ? (
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost"
                        data-testid="intake-add-service-btn"
                        style={{ padding: "4px 8px", fontSize: 11.5 }}
                        onClick={handleAddServiceRow}
                      >
                        <Plus size={12} />
                        <span>新增服务包</span>
                      </button>
                    ) : null}
                  </div>

                  {serviceMenu.length > 0 ? (
                    <div className="bc-intake-service-editor-list">
                      {serviceMenu.map((row, idx) => (
                        <div
                          key={row.id || String(idx)}
                          className="bc-intake-service-editor-row"
                        >
                          <div className="bc-public-intake-field">
                            <input
                              type="text"
                              className="bc-public-intake-text-input"
                              aria-label={`服务包 ${String(idx + 1)} 标题`}
                              value={row.title}
                              placeholder="服务名称（如：AI MVP 定制）"
                              onChange={(e) =>
                                handleUpdateServiceRow(idx, {
                                  title: e.target.value,
                                })
                              }
                            />
                            <input
                              type="text"
                              className="bc-public-intake-text-input"
                              aria-label={`服务包 ${String(idx + 1)} 交付说明`}
                              value={row.deliverable_summary}
                              placeholder="交付成果简述"
                              style={{ fontSize: 12 }}
                              onChange={(e) =>
                                handleUpdateServiceRow(idx, {
                                  deliverable_summary: e.target.value,
                                })
                              }
                            />
                          </div>
                          <input
                            type="text"
                            className="bc-public-intake-text-input"
                            aria-label={`服务包 ${String(idx + 1)} 参考周期`}
                            value={row.timeline_label}
                            placeholder="参考周期"
                            onChange={(e) =>
                              handleUpdateServiceRow(idx, {
                                timeline_label: e.target.value,
                              })
                            }
                          />
                          <input
                            type="text"
                            className="bc-public-intake-text-input"
                            aria-label={`服务包 ${String(idx + 1)} 预算参考`}
                            value={row.budget_band_label}
                            placeholder="参考投入区间"
                            onChange={(e) =>
                              handleUpdateServiceRow(idx, {
                                budget_band_label: e.target.value,
                              })
                            }
                          />
                          <button
                            type="button"
                            className="bc-wedge-btn-ghost"
                            aria-label={`移除服务包 ${row.title}`}
                            title="移除该服务包"
                            onClick={() => handleRemoveServiceRow(idx)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-intake-sample-preview-input"
                    >
                      《交付物标准结构样例》说明（访客可展开预览）
                    </label>
                    <textarea
                      id="bc-intake-sample-preview-input"
                      className="bc-intake-textarea"
                      rows={2}
                      value={sampleDeliverablePreview}
                      placeholder="简述您的正式交付物包含哪些章节与保障，增强高客单买方信任…"
                      onChange={(e) => {
                        isFormDirtyRef.current = true;
                        setSampleDeliverablePreview(e.target.value);
                      }}
                    />
                  </div>
                </div>

                {/* Section 2: Public Gentle Discovery Questions */}
                <div className="bc-intake-field-card">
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
                      htmlFor="bc-intake-questions-input"
                      style={{
                        fontSize: 12.5,
                        fontWeight: 730,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      ② 对外温和必问要素（引导买方补充的关键信息）
                    </label>
                    <span className="bc-wedge-badge bc-wedge-badge--external">
                      🌐 顾问追问参考（勿填底价）
                    </span>
                  </div>
                  <textarea
                    id="bc-intake-questions-input"
                    className="bc-intake-textarea"
                    data-testid="intake-questions-input"
                    rows={2}
                    value={publicQuestionsToAsk}
                    placeholder="例如：请了解客户的核心业务场景、期望交付上线节点与大致预算区间…"
                    onChange={(e) => {
                      isFormDirtyRef.current = true;
                      setPublicQuestionsToAsk(e.target.value);
                    }}
                  />
                </div>

                {/* Section 3: Strictly Owner-Only Private Thresholds & Reject Rules */}
                <div className="bc-intake-private-vault-card">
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
                        fontSize: 12.5,
                        fontWeight: 740,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      ③ 🔒 仅主理人可见的内部硬门槛与劝退红线
                    </span>
                    <span className="bc-wedge-badge">
                      <Lock size={11} />
                      <span>物理隔离 · 绝不向访客或合同外泄</span>
                    </span>
                  </div>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-intake-criteria-input"
                    >
                      内部起接底价与资格硬门槛（用于后台评分核验）
                    </label>
                    <textarea
                      id="bc-intake-criteria-input"
                      className="bc-intake-textarea"
                      data-testid="intake-criteria-input"
                      rows={2}
                      value={privateCriteriaSummary}
                      placeholder="例如：定制项目内部起接预算 ≥ 5 万元人民币；要求有明确业务负责人推进…"
                      onChange={(e) => {
                        isFormDirtyRef.current = true;
                        setPrivateCriteriaSummary(e.target.value);
                      }}
                    />
                  </div>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-intake-reject-input"
                    >
                      自动礼貌劝退红线（命中时对外仅作得体档期婉拒，不复述内部数字）
                    </label>
                    <textarea
                      id="bc-intake-reject-input"
                      className="bc-intake-textarea"
                      data-testid="intake-reject-rules-input"
                      rows={2}
                      value={privateRejectRules}
                      placeholder="例如：无明确预算纯套方案比价婉拒、要求无偿试做完整 Demo 婉拒、预算低于 5 万元婉拒…"
                      onChange={(e) => {
                        isFormDirtyRef.current = true;
                        setPrivateRejectRules(e.target.value);
                      }}
                    />
                  </div>
                </div>

                {saveError ? (
                  <div
                    role="alert"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--cw-accent-rose-fg)",
                    }}
                  >
                    {saveError}
                  </div>
                ) : null}

                {linkStatusNotice ? (
                  <div
                    role="status"
                    aria-live="polite"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 650,
                      color: "var(--cw-accent-emerald-fg)",
                    }}
                  >
                    {linkStatusNotice}
                  </div>
                ) : null}

                <div className="bc-wedge-actions-row">
                  <button
                    type="button"
                    className="bc-wedge-btn-primary"
                    data-testid="save-intake-link-btn"
                    disabled={savingLink}
                    style={{ width: "100%", padding: "11px 16px", fontSize: 13.5 }}
                    onClick={() => void handleSaveIntakeLink()}
                  >
                    <Sparkles size={15} />
                    <span>
                      {savingLink
                        ? "正在保存并生成接洽外链…"
                        : "保存并生成免登录接待外链"}
                    </span>
                  </button>
                </div>

                {/* Generated External Link & 1-Click Distribution Box (with 127.0.0.1 / localhost Guard) */}
                {savedLink && fullPublicUrl ? (
                  <div
                    className="bc-intake-field-card"
                    data-testid="saved-intake-link-panel"
                    style={{
                      borderColor: loopbackHost
                        ? "var(--cw-accent-amber-border)"
                        : "var(--cw-accent-emerald-border)",
                      gap: 10,
                    }}
                  >
                    <div className="bc-wedge-card-header">
                      <span
                        style={{
                          fontSize: 12.5,
                          fontWeight: 720,
                          color: "var(--cw-text-primary)",
                        }}
                      >
                        {loopbackHost
                          ? "本地预览地址（仅供本机验证，切勿直接发给外部客户）"
                          : "您的专属免登录 AI 商务门神外链"}
                      </span>
                      <span className="bc-wedge-badge bc-wedge-badge--live">
                        <span>
                          已启用 · 外部访问 {String(savedLink.views_count)} · 接洽{" "}
                          {String(savedLink.sessions_count)}
                        </span>
                      </span>
                    </div>

                    {loopbackHost ? (
                      <div
                        className="bc-intake-loopback-hint"
                        data-testid="intake-loopback-warning"
                        style={{ flexDirection: "column", gap: 9 }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            gap: 8,
                          }}
                        >
                          <AlertTriangle
                            size={16}
                            style={{ flexShrink: 0, marginTop: 1 }}
                          />
                          <span>
                            当前为本机回环预览地址（{window.location.hostname}
                            ），外部微信/邮件客户无法打开本机链接；连接云端同步域名后即可直接发给外部客户。当前立即可复制纯文字服务名片或导出
                            PDF 服务介绍卡直发微信：
                          </span>
                        </div>
                        <div className="bc-wedge-actions-row">
                          <button
                            type="button"
                            className="bc-wedge-btn-primary"
                            data-testid="copy-plain-service-card-btn"
                            onClick={() =>
                              void handleCopy("plain_card", plainWeChatServiceCard)
                            }
                          >
                            {copiedTarget === "plain_card" ? (
                              <Check size={14} />
                            ) : (
                              <FileText size={14} />
                            )}
                            <span>
                              {copiedTarget === "plain_card"
                                ? "已复制文字版微信服务名片"
                                : copyFailedTarget === "plain_card"
                                  ? "复制受限，请重试"
                                  : "📋 一键复制文字版服务名片（零本机裸链）"}
                            </span>
                          </button>

                          <button
                            type="button"
                            className="bc-wedge-btn-secondary"
                            data-testid="print-service-card-btn"
                            onClick={handlePrintServiceCard}
                          >
                            <Printer size={14} />
                            <span>🖨️ 打印 / 导出 PDF 服务介绍卡</span>
                          </button>
                        </div>
                      </div>
                    ) : null}

                    <div className="bc-wedge-link-box">
                      <code
                        className="bc-wedge-link-code"
                        data-testid="intake-public-url-code"
                      >
                        {fullPublicUrl}
                      </code>
                    </div>

                    <div className="bc-wedge-actions-row">
                      <button
                        type="button"
                        className={
                          loopbackHost
                            ? "bc-wedge-btn-secondary"
                            : "bc-wedge-btn-primary"
                        }
                        data-testid="copy-intake-public-url-btn"
                        onClick={() => void handleCopy("url", fullPublicUrl)}
                      >
                        {copiedTarget === "url" ? (
                          <Check size={14} />
                        ) : (
                          <Copy size={14} />
                        )}
                        <span>
                          {copiedTarget === "url"
                            ? loopbackHost
                              ? "已复制本机测试链接"
                              : "已复制免登录外链"
                            : copyFailedTarget === "url"
                              ? "复制受限，请手动复制上方链接"
                              : loopbackHost
                                ? "复制本机测试链接（仅本机自测）"
                                : "复制免登录外链"}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="bc-wedge-btn-secondary"
                        data-testid="copy-intake-wechat-pitch-btn"
                        onClick={() =>
                          void handleCopy("wechat_pitch", wechatAutoReplyPitch)
                        }
                      >
                        {copiedTarget === "wechat_pitch" ? (
                          <Check size={14} />
                        ) : (
                          <Copy size={14} />
                        )}
                        <span>
                          {copiedTarget === "wechat_pitch"
                            ? "已复制微信话术"
                            : copyFailedTarget === "wechat_pitch"
                              ? "复制受限，请重试"
                              : "复制微信签名/自动回复话术"}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="bc-wedge-btn-secondary"
                        data-testid="open-intake-public-url-btn"
                        onClick={() => {
                          window.open(
                            fullPublicUrl,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }}
                      >
                        <ExternalLink size={14} />
                        <span>新窗口打开访客页</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Right Column: Live 1:1 Sandbox Preview (preview=1, zero views_count inflation; doubles as printable service card) */}
              <div className="bc-intake-modal-preview-col">
                <PublicIntakeGatekeeperView
                  slug={savedLink?.slug ?? me?.handle ?? "preview-draft"}
                  previewMode
                  previewOverride={livePreviewOverride}
                />
              </div>
            </div>
          ) : (
            /* Tab 2: Day-0 Instant Pasted Inquiry Triage, Multi-Round WeChat Append & Overflow Referral */
            <div
              id="bc-intake-panel-paste-triage"
              role="tabpanel"
              aria-labelledby="bc-intake-tab-paste-triage"
              className="bc-intake-triage-layout"
            >
              {/* Quick Picker for Existing In-Flight WeChat Leads (Zero Orphan Sessions) */}
              {availableSessions.length > 0 ? (
                <div
                  className="bc-intake-field-card"
                  data-testid="intake-existing-session-picker"
                  style={{ padding: "10px 14px", gap: 8 }}
                >
                  <div className="bc-intake-session-pills">
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        color: "var(--cw-text-secondary)",
                      }}
                    >
                      进行中线索快速续粘（合并历史对话不撞单）：
                    </span>
                    <button
                      type="button"
                      className={`bc-intake-preset-pill${!appendRoundMode && !targetSessionId ? " active" : ""}`}
                      style={{ padding: "4px 10px", fontSize: 11.5 }}
                      onClick={handleResetToFreshClientMode}
                    >
                      <Plus size={12} />
                      <span>新客户首次核验</span>
                    </button>
                    {availableSessions.slice(0, 4).map((sess) => {
                      const roundNum = computeSessionRoundCount(sess);
                      const labelName =
                        sess.guest_display_name &&
                        sess.guest_display_name !== "微信/邮件导入客户"
                          ? sess.guest_display_name
                          : `微信客户 #${sess.intake_session_id.slice(-4)}`;
                      const isSelected = targetSessionId === sess.intake_session_id;
                      return (
                        <button
                          key={sess.intake_session_id}
                          type="button"
                          className={`bc-intake-preset-pill${isSelected ? " active" : ""}`}
                          data-testid={`intake-resume-session-${sess.intake_session_id}`}
                          style={{ padding: "4px 10px", fontSize: 11.5 }}
                          onClick={() => {
                            hydrateContinuationFromSession(sess, false);
                            window.requestAnimationFrame(() => {
                              pastedTextareaRef.current?.focus();
                            });
                          }}
                        >
                          <MessageSquarePlus size={12} />
                          <span>
                            {labelName}（已聊 {String(roundNum)} 轮）
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="bc-intake-field-card" style={{ gap: 10 }}>
                {appendRoundMode && targetSessionId ? (
                  <div
                    className="bc-intake-append-panel"
                    data-testid="intake-append-active-banner"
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
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 720,
                          color: "var(--cw-accent-blue-fg)",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        <MessageSquarePlus size={15} />
                        <span>
                          正在追加同一微信线索的第{" "}
                          {String(currentRoundCount + 1)} 轮新回复（线索 #
                          {targetSessionId.slice(-6)}
                          {guestNameInput.trim()
                            ? ` · ${guestNameInput.trim()}`
                            : ""}
                          ）
                        </span>
                      </div>
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost"
                        data-testid="exit-append-round-btn"
                        style={{ padding: "4px 9px", fontSize: 11.5 }}
                        onClick={handleResetToFreshClientMode}
                      >
                        <span>切换为新客户独立核验</span>
                      </button>
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--cw-text-secondary)",
                      }}
                    >
                      粘贴客户刚发来的补充预算、排期或需求回复，系统将合并前{" "}
                      {String(currentRoundCount)} 轮上下文重算六维证据与商机台账，绝不生成重复孤儿单。
                    </div>
                  </div>
                ) : null}

                <div className="bc-wedge-card-header">
                  <div>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 740,
                        color: "var(--cw-text-primary)",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span>
                        {appendRoundMode
                          ? `粘贴客户第 ${String(currentRoundCount + 1)} 轮微信补充回复，增量更新评分卡`
                          : "粘贴聊天记录、客户邮件或项目摘要"}
                      </span>
                      {isCurrentInputSample ? (
                        <span
                          className="bc-intake-sample-pill"
                          data-testid="intake-sample-mode-badge"
                        >
                          🧪 示例演练（不计入真实商机台账）
                        </span>
                      ) : null}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--cw-text-muted)",
                        marginTop: 2,
                      }}
                    >
                      整理后可查看预算、交期和待确认的问题，复制回复或起草报价。
                    </div>
                  </div>
                  <div className="bc-wedge-actions-row">
                    {isCurrentInputSample ? (
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost"
                        onClick={handleClearSampleInquiry}
                      >
                        <span>清空示例</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="bc-wedge-btn-secondary"
                      data-testid="fill-sample-inquiry-btn"
                      onClick={handleFillSampleInquiry}
                    >
                      <Sparkles size={13} />
                      <span>填入示例</span>
                    </button>
                  </div>
                </div>

                <textarea
                  ref={pastedTextareaRef}
                  className="bc-intake-textarea"
                  data-testid="pasted-inquiry-textarea"
                  rows={5}
                  value={inquiryText}
                  placeholder={
                    appendRoundMode
                      ? `粘贴客户在微信上补充的第 ${String(currentRoundCount + 1)} 轮最新回复（如补充预算、确认上线节点或决策人）…`
                      : "直接粘贴微信多条聊天记录、客户询价邮件正文或 BP 项目简介…"
                  }
                  aria-label="待核验的客户询盘内容"
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setInquiryText(nextVal);
                    if (!nextVal.trim() && !appendRoundMode) {
                      setIsSampleMode(false);
                    }
                  }}
                />

                <div
                  className="bc-public-intake-contact-grid"
                  style={{
                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                  }}
                >
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-triage-guest-name"
                    >
                      客户称呼（选填）
                    </label>
                    <input
                      id="bc-triage-guest-name"
                      type="text"
                      className="bc-public-intake-text-input"
                      value={guestNameInput}
                      placeholder="例如：周明远"
                      onChange={(e) => setGuestNameInput(e.target.value)}
                    />
                  </div>
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-triage-guest-org"
                    >
                      公司 / 机构（选填）
                    </label>
                    <input
                      id="bc-triage-guest-org"
                      type="text"
                      className="bc-public-intake-text-input"
                      value={guestOrgInput}
                      placeholder="例如：远景医疗器械"
                      onChange={(e) => setGuestOrgInput(e.target.value)}
                    />
                  </div>
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-triage-guest-contact"
                    >
                      客户微信号 / 邮箱（选填，便于归档）
                    </label>
                    <input
                      id="bc-triage-guest-contact"
                      type="text"
                      className="bc-public-intake-text-input"
                      value={guestContactInput}
                      placeholder="例如：wx_client_id 或商务邮箱"
                      onChange={(e) => setGuestContactInput(e.target.value)}
                    />
                  </div>
                </div>

                {evalError ? (
                  <div
                    role="alert"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: "var(--cw-accent-rose-fg)",
                    }}
                  >
                    {evalError}
                  </div>
                ) : null}

                <div
                  className="bc-wedge-actions-row"
                  style={{ justifyContent: "space-between" }}
                >
                  <span style={{ fontSize: 11.5, color: "var(--cw-text-muted)" }}>
                    按「咨询链接」里的内部条件筛选。
                  </span>
                  <button
                    type="button"
                    className="bc-wedge-btn-primary"
                    data-testid="evaluate-pasted-inquiry-btn"
                    disabled={evaluating}
                    onClick={() => void handleEvaluatePastedInquiry()}
                  >
                    <Zap size={14} />
                    <span>
                      {evaluating
                        ? "正在分析询盘…"
                        : appendRoundMode
                          ? `⚡ 追加第 ${String(currentRoundCount + 1)} 轮并更新同一线索`
                          : "分析询盘"}
                    </span>
                  </button>
                </div>
              </div>

              {/* In-place 6-Dimension Evidence Qualification Scorecard */}
              {evalResult ? (
                <section
                  className="bc-intake-scorecard-card"
                  data-testid="evaluated-inquiry-scorecard"
                  aria-label="六维证据资格评分卡"
                >
                  {/* P0 Anti-Mixup Stale Lock Banner when inquiry inputs changed after evaluation */}
                  {isStaleAfterEdit ? (
                    <div
                      className="bc-intake-stale-lock-bar"
                      data-testid="intake-triage-stale-lock-bar"
                      role="alert"
                    >
                      <span>
                        {appendRoundMode
                          ? `⚠️ 您已粘贴第 ${String(currentRoundCount + 1)} 轮新回复，请先点击右侧追加核验更新评分卡后再生成方案。`
                          : "⚠️ 上方询盘正文或客户信息已修改，为防止跨客户串单，当前旧评分卡的起草动作已锁定。"}
                      </span>
                      <div className="bc-wedge-actions-row">
                        {!appendRoundMode &&
                        evalResult.session.intake_session_id &&
                        inquiryText.trim().length > 0 ? (
                          <button
                            type="button"
                            className="bc-wedge-btn-secondary"
                            data-testid="append-stale-inquiry-round-btn"
                            disabled={evaluating}
                            onClick={() =>
                              void handleEvaluatePastedInquiry({
                                forceMode: "append_round",
                              })
                            }
                          >
                            <MessageSquarePlus size={13} />
                            <span>作为同一客户新回复追加</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="bc-wedge-btn-primary"
                          data-testid="re-evaluate-stale-inquiry-btn"
                          disabled={evaluating}
                          onClick={() =>
                            void handleEvaluatePastedInquiry(
                              appendRoundMode
                                ? { forceMode: "append_round" }
                                : { forceMode: "fresh" },
                            )
                          }
                        >
                          <RefreshCw size={13} />
                          <span>
                            {evaluating
                              ? "正在重新核验…"
                              : appendRoundMode
                                ? `追加核验第 ${String(currentRoundCount + 1)} 轮回复`
                                : "内容已修改 · 点此 1 秒重新核验后出方案"}
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="bc-wedge-card-header">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span
                        style={{
                          fontSize: 15,
                          fontWeight: 760,
                          color: "var(--cw-text-primary)",
                        }}
                      >
                        六维证据资格评分卡 ·{" "}
                        {evalResult.session.guest_display_name &&
                        evalResult.session.guest_display_name !==
                          "微信/邮件导入客户"
                          ? evalResult.session.guest_display_name
                          : "微信咨询客户"}
                        {evalResult.session.guest_org
                          ? `（${evalResult.session.guest_org}）`
                          : ""}
                      </span>
                      <span
                        className={
                          recommendedActionBadgeMeta(
                            evalResult.recommended_action,
                          ).className
                        }
                      >
                        {
                          recommendedActionBadgeMeta(
                            evalResult.recommended_action,
                          ).label
                        }
                      </span>
                      <span className="bc-wedge-badge">
                        第 {String(currentRoundCount)} 轮累计核验
                      </span>
                      {evalResult.deduplicated ? (
                        <span
                          className="bc-wedge-badge bc-wedge-badge--external"
                          data-testid="intake-deduplicated-badge"
                        >
                          已智能幂等去重（未重复记账）
                        </span>
                      ) : null}
                    </div>
                    {evalResult.session.is_sample ||
                    evaluatedSnapshot?.isSample ? (
                      <span
                        className="bc-intake-sample-pill"
                        data-testid="scorecard-sample-badge"
                      >
                        🧪 示例演练（不计入真实商机台账）
                      </span>
                    ) : (
                      <span className="bc-wedge-badge bc-wedge-badge--external">
                        📋 已同步归档至对接中心
                      </span>
                    )}
                  </div>

                  {/* Multi-Round WeChat Continuation Bar (`append_round`) */}
                  <div
                    className="bc-intake-append-panel"
                    data-testid="intake-append-round-panel"
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12.5,
                        color: "var(--cw-text-primary)",
                        lineHeight: 1.45,
                      }}
                    >
                      <strong>微信多轮跟进不撞单：</strong>
                      发完追问后客户回新消息了？点右侧追加合并至同一线索，实时更新预算与完整度。
                    </div>
                    <button
                      type="button"
                      className="bc-wedge-btn-secondary"
                      data-testid="start-append-round-btn"
                      onClick={handleEnterAppendRound}
                    >
                      <MessageSquarePlus size={14} />
                      <span>
                        💬 客户回微信了？追加第 {String(currentRoundCount + 1)}{" "}
                        轮新回复（更新同一线索）
                      </span>
                    </button>
                  </div>

                  {/* Top Side-by-Side Metrics: Hard Threshold Fit Score + Verified Elements X/6 */}
                  <div className="bc-intake-scorecard-top">
                    <div className="bc-intake-score-metric">
                      <span className="bc-wedge-roi-label">硬门槛匹配度</span>
                      <div
                        className="bc-wedge-roi-value"
                        style={{
                          color:
                            evalResult.scorecard.hard_disqualifier !== null
                              ? "var(--cw-accent-rose-fg)"
                              : (evalResult.scorecard.fit_score ?? 0) >= 75
                                ? "var(--cw-accent-emerald-fg)"
                                : "var(--cw-text-primary)",
                        }}
                      >
                        {evalResult.scorecard.fit_score !== null
                          ? `${String(evalResult.scorecard.fit_score)} / 100`
                          : "待补充核实"}
                      </div>
                      <span className="bc-wedge-roi-meta">
                        {evalResult.scorecard.hard_disqualifier
                          ? `红线预警：${evalResult.scorecard.hard_disqualifier}`
                          : evalResult.scorecard.original_budget_text
                            ? `识别主预算：${evalResult.scorecard.original_budget_text}${evalResult.scorecard.fx_rate_note ? `（${evalResult.scorecard.fx_rate_note}）` : ""}`
                            : evalResult.session.reason_summary ||
                              "基于内部硬门槛与预算档期综合判定"}
                      </span>
                    </div>

                    <div className="bc-intake-score-metric">
                      <span className="bc-wedge-roi-label">关键要素核实度</span>
                      <div className="bc-wedge-roi-value">
                        {String(evalResult.scorecard.verified_count)} /{" "}
                        {String(evalResult.scorecard.total_criteria_count || 6)}
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 620,
                            color: "var(--cw-text-muted)",
                            marginLeft: 8,
                          }}
                        >
                          （完整度 {String(evalResult.scorecard.completeness_pct)}%）
                        </span>
                      </div>
                      <span className="bc-wedge-roi-meta">
                        区分「信息说全了」与「门槛达标了」，杜绝空谈高分假阳性
                      </span>
                    </div>
                  </div>

                  {/* 6-Dimension Capsules & Honest Verbatim Client Self-Reported Quotes */}
                  <div className="bc-intake-criteria-grid">
                    {evalResult.scorecard.criteria.map((item) => (
                      <div
                        key={item.key}
                        className="bc-intake-criterion-card"
                        data-testid={`scorecard-criterion-${item.key}`}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            flexWrap: "wrap",
                          }}
                        >
                          <span
                            className={`bc-wedge-criterion-pill is-${item.state}`}
                          >
                            <span>{item.label_zh}</span>
                            <span>·</span>
                            <span>{criterionStateLabelZh(item.state)}</span>
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              color: "var(--cw-text-muted)",
                            }}
                          >
                            权重 {String(item.weight)}%
                          </span>
                        </div>
                        <div className="bc-intake-criterion-quote">
                          {item.evidence_excerpt
                            ? `客户自述原话：“${item.evidence_excerpt}”`
                            : "尚未在询盘原文中检出明确表述，建议追问确认"}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Suggested Follow-up / Polite Decline Reply (Primary CTA when ask_followup + Continuation Link Toggle) */}
                  {composedFollowupReplyText ? (
                    <div className="bc-intake-reply-box">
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
                            fontSize: 12.5,
                            fontWeight: 720,
                            color: "var(--cw-text-primary)",
                          }}
                        >
                          {evalResult.recommended_action === "polite_decline"
                            ? "建议礼貌婉拒话术（零底牌泄露 · 不伤人脉一键发回微信）"
                            : "建议回复"}
                        </span>
                        <button
                          type="button"
                          className={
                            isFollowupPrimary
                              ? "bc-wedge-btn-primary"
                              : "bc-wedge-btn-secondary"
                          }
                          data-testid="copy-suggested-reply-btn"
                          onClick={() =>
                            void handleCopy("reply", composedFollowupReplyText)
                          }
                        >
                          {copiedTarget === "reply" ? (
                            <Check size={13} />
                          ) : (
                            <Copy size={13} />
                          )}
                          <span>
                            {copiedTarget === "reply"
                              ? "已复制回复话术"
                              : copyFailedTarget === "reply"
                                ? "复制受限，请手动复制"
                                : isFollowupPrimary
                                  ? "复制追问内容"
                                  : "一键复制回微信"}
                          </span>
                        </button>
                      </div>

                      {isFollowupPrimary && resolvedContinuationUrl ? (
                        <label
                          className="bc-public-intake-consent-row"
                          style={{ padding: "7px 10px" }}
                        >
                          <input
                            type="checkbox"
                            data-testid="append-continuation-link-checkbox"
                            checked={attachContinuationLink}
                            onChange={(e) =>
                              setAttachContinuationLink(e.target.checked)
                            }
                          />
                          <span>
                            {hasResumableContinuationPath
                              ? "附带免登录服务包与自助续聊链接"
                              : "附带免登录标准服务包介绍链接"}
                            {loopbackHost
                              ? "（当前为本机回环地址，已默认关闭裸链附带；仅在本机联调时勾选）"
                              : hasResumableContinuationPath
                                ? "（已绑定本轮会话参数，客户点开可直接续聊不重开新单）"
                                : "（供客户浏览服务菜单；建议优先引导客户直接微信回复上方问题）"}
                          </span>
                        </label>
                      ) : null}

                      <div
                        style={{
                          fontSize: 13,
                          lineHeight: 1.55,
                          color: "var(--cw-text-secondary)",
                          whiteSpace: "pre-wrap",
                        }}
                      >
                        {composedFollowupReplyText}
                      </div>
                    </div>
                  ) : null}

                  {/* Primary / Secondary CTA Row: Overflow Referral Toggle + Honest CLI / Rules Proposal Compilation */}
                  <div
                    className="bc-wedge-actions-row"
                    style={{
                      justifyContent: "space-between",
                      paddingTop: 4,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <button
                        type="button"
                        className={
                          evalResult.recommended_action === "polite_decline"
                            ? "bc-wedge-btn-primary"
                            : "bc-wedge-btn-secondary"
                        }
                        data-testid="toggle-overflow-plaza-panel-btn"
                        aria-expanded={overflowOpen}
                        onClick={() => setOverflowOpen((prev) => !prev)}
                      >
                        <Handshake size={14} />
                        <span>🤝 婉拒并脱敏转荐广场同行</span>
                        {overflowOpen ? (
                          <ChevronUp size={13} />
                        ) : (
                          <ChevronDown size={13} />
                        )}
                      </button>

                      <span
                        className="bc-wedge-badge bc-wedge-badge--cli"
                        style={{ fontSize: 11.5 }}
                      >
                        {effectiveCliReady
                          ? "⚡ 已连接本机 CLI 工程探针 + 小本本商业红线"
                          : "📄 按小本本商业红线确定性编译（连接本机 CLI 可启用工程 WBS 探针）"}
                      </span>
                    </div>

                    <button
                      type="button"
                      className={
                        evalResult.recommended_action === "draft_proposal"
                          ? "bc-wedge-btn-primary"
                          : "bc-wedge-btn-secondary"
                      }
                      data-testid="modal-draft-proposal-btn"
                      disabled={draftingProposal || isStaleAfterEdit}
                      style={{ padding: "10px 16px", fontSize: 13 }}
                      onClick={() => void handleTriggerDraftProposal()}
                    >
                      <Zap size={15} />
                      <span>{draftButtonLabel}</span>
                    </button>
                  </div>

                  {/* Collapsible PII-Scrubbed Plaza Overflow Lead Referral Panel */}
                  {overflowOpen ? (
                    <div
                      className="bc-intake-overflow-panel"
                      data-testid="intake-overflow-plaza-panel"
                    >
                      <div className="bc-wedge-card-header">
                        <div>
                          <div
                            style={{
                              fontSize: 13.5,
                              fontWeight: 740,
                              color: "var(--cw-text-primary)",
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <span>
                              🤝 脱敏转荐至广场「🔥 实盘转包商机」（把拒单变同行人情与引荐收益）
                            </span>
                            {evalResult.session.allow_peer_overflow_referral ? (
                              <span className="bc-wedge-badge bc-wedge-badge--live">
                                ✓ 访客留资时已勾选授权转荐
                              </span>
                            ) : null}
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--cw-text-muted)",
                              marginTop: 2,
                            }}
                          >
                            客户端自动预擦除社交账号、电话、邮箱与已登记客户名，并由服务端权威脱敏后仅公开业务范围与预算带
                          </div>
                        </div>

                        <button
                          type="button"
                          className="bc-wedge-btn-secondary"
                          data-testid="copy-overflow-consent-pitch-btn"
                          onClick={() =>
                            void handleCopy(
                              "overflow_consent",
                              overflowConsentWeChatPitch,
                            )
                          }
                        >
                          {copiedTarget === "overflow_consent" ? (
                            <Check size={13} />
                          ) : (
                            <Copy size={13} />
                          )}
                          <span>
                            {copiedTarget === "overflow_consent"
                              ? "已复制征询同意话术"
                              : copyFailedTarget === "overflow_consent"
                                ? "复制受限，请重试"
                                : "💬 一键复制微信征询客户同意话术"}
                          </span>
                        </button>
                      </div>

                      <div
                        className="bc-public-intake-contact-grid"
                        style={{
                          gridTemplateColumns:
                            "repeat(auto-fit, minmax(180px, 1fr))",
                        }}
                      >
                        <div className="bc-public-intake-field">
                          <label
                            className="bc-public-intake-label"
                            htmlFor="bc-overflow-budget-input"
                          >
                            核实预算档位 *
                          </label>
                          <input
                            id="bc-overflow-budget-input"
                            type="text"
                            className="bc-public-intake-text-input"
                            data-testid="overflow-budget-band-input"
                            value={overflowBudgetBand}
                            placeholder="如：2–4 万元人民币"
                            onChange={(e) =>
                              setOverflowBudgetBand(e.target.value)
                            }
                          />
                        </div>

                        <div className="bc-public-intake-field">
                          <label
                            className="bc-public-intake-label"
                            htmlFor="bc-overflow-timeline-input"
                          >
                            期望交付周期
                          </label>
                          <input
                            id="bc-overflow-timeline-input"
                            type="text"
                            className="bc-public-intake-text-input"
                            data-testid="overflow-timeline-input"
                            value={overflowTimeline}
                            placeholder="如：3–4 周"
                            onChange={(e) => setOverflowTimeline(e.target.value)}
                          />
                        </div>

                        <div className="bc-public-intake-field">
                          <label
                            className="bc-public-intake-label"
                            htmlFor="bc-overflow-tags-input"
                          >
                            技术栈 / 服务标签（逗号分隔）
                          </label>
                          <input
                            id="bc-overflow-tags-input"
                            type="text"
                            className="bc-public-intake-text-input"
                            data-testid="overflow-tech-tags-input"
                            value={overflowTechTagsInput}
                            placeholder="如：小程序, AI 客服, 视觉改版"
                            onChange={(e) =>
                              setOverflowTechTagsInput(e.target.value)
                            }
                          />
                        </div>
                      </div>

                      <div className="bc-public-intake-field">
                        <label
                          className="bc-public-intake-label"
                          htmlFor="bc-overflow-summary-input"
                        >
                          脱敏业务需求摘要（服务端二次剥离全部联系方式与实名）
                        </label>
                        <textarea
                          id="bc-overflow-summary-input"
                          rows={2}
                          className="bc-intake-textarea"
                          data-testid="overflow-summary-input"
                          value={overflowSummary}
                          placeholder="简述业务场景与核心交付要求（切勿粘贴客户隐私信息）…"
                          onChange={(e) => setOverflowSummary(e.target.value)}
                        />
                      </div>

                      <div className="bc-public-intake-field">
                        <label
                          className="bc-public-intake-label"
                          htmlFor="bc-overflow-fee-input"
                        >
                          转介绍分润约定备忘（如 5%–10%，选填）
                        </label>
                        <input
                          id="bc-overflow-fee-input"
                          type="text"
                          className="bc-public-intake-text-input"
                          data-testid="overflow-referral-fee-input"
                          value={overflowReferralFeeNote}
                          placeholder="如：成单后约定 5%–10% 同行引荐感谢分润（选填，公开展示在转包卡上）"
                          onChange={(e) =>
                            setOverflowReferralFeeNote(e.target.value)
                          }
                        />
                      </div>

                      <label className="bc-public-intake-consent-row">
                        <input
                          type="checkbox"
                          data-testid="overflow-client-consent-checkbox"
                          checked={overflowConsentConfirmed}
                          onChange={(e) => {
                            setOverflowConsentConfirmed(e.target.checked);
                            setOverflowError(null);
                          }}
                        />
                        <span>
                          <strong>已获客户同意脱敏转介绍</strong>
                          （必选：确认客户知情同意将脱敏后的需求范围发布至广场供认证同行接洽）
                        </span>
                      </label>

                      {overflowError ? (
                        <div
                          role="alert"
                          style={{
                            fontSize: 12,
                            fontWeight: 620,
                            color: "var(--cw-accent-rose-fg)",
                          }}
                        >
                          {overflowError}
                        </div>
                      ) : null}

                      {publishedOverflowPost ? (
                        <div
                          role="status"
                          aria-live="polite"
                          data-testid="overflow-published-success"
                          style={{
                            padding: "9px 12px",
                            borderRadius: 10,
                            background: "var(--cw-accent-emerald-bg)",
                            border: "1px solid var(--cw-accent-emerald-border)",
                            color: "var(--cw-accent-emerald-fg)",
                            fontSize: 12.5,
                            fontWeight: 680,
                          }}
                        >
                          ✅ 已成功脱敏发布至广场「🔥 实盘转包商机」频道！同行可通过您的门神/私信申请承接。
                        </div>
                      ) : (
                        <div
                          className="bc-wedge-actions-row"
                          style={{ justifyContent: "flex-end" }}
                        >
                          <button
                            type="button"
                            className="bc-wedge-btn-primary"
                            data-testid="publish-overflow-lead-btn"
                            disabled={
                              publishingOverflow || !overflowConsentConfirmed
                            }
                            onClick={() => void handlePublishOverflowLead()}
                          >
                            <Handshake size={14} />
                            <span>
                              {publishingOverflow
                                ? "正在执行 PII 脱敏并发布至广场…"
                                : "🔥 确认脱敏并发布至广场同行"}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
