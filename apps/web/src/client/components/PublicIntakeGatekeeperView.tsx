import {
  ArrowRight,
  CalendarCheck,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileCheck2,
  FileText,
  MessageSquarePlus,
  Moon,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiHttpError, platformApi, resolveApiUrl } from "../api.js";
import type {
  PublicIntakeBubbleMessage,
  PublicIntakeBuyerDealBriefView,
  PublicIntakeGuestContactKind,
  PublicIntakeGuestLandingView,
  PublicIntakeGuestReceiptPollView,
  PublicIntakeGuestSubmitResponse,
  PublicIntakePhase,
  PublicIntakeServiceMenuItem,
  PublicIntakeTrack,
} from "../types.js";
import { avatarGradient, formatShortTime } from "../utils.js";

export interface PublicIntakeGatekeeperViewProps {
  readonly slug: string;
  readonly previewMode?: boolean | undefined;
  readonly previewOverride?: Partial<PublicIntakeGuestLandingView> | null | undefined;
  readonly onExitPreview?: (() => void) | undefined;
}

interface StoredGuestIntakeSession {
  readonly intake_session_id: string;
  readonly guest_token: string;
  readonly messages: readonly PublicIntakeBubbleMessage[];
  readonly intake_phase: PublicIntakePhase;
  readonly followup_remaining: number;
  readonly submitted: boolean;
  readonly receipt: PublicIntakeGuestSubmitResponse | null;
}

interface ResumedGuestSessionPayload {
  readonly intake_session_id: string;
  readonly messages: readonly PublicIntakeBubbleMessage[];
  readonly intake_phase: PublicIntakePhase;
  readonly followup_remaining: number;
  readonly submitted: boolean;
  readonly guest_display_name: string;
  readonly guest_org: string;
  readonly receipt: PublicIntakeGuestSubmitResponse | null;
}

const DEFAULT_QUICK_PROMPTS: readonly string[] = [
  "我们有明确项目目标与立项预算规划，计划近期启动，希望确认合作流程",
  "希望评估定制交付范围与里程碑排期，我们的核心业务场景是：",
  "项目已有初步需求说明，想确认主理人近期档期与合作流程",
];

const GUEST_THEME_KEY = "bc_guest_intake_theme";

function guestSessionStorageKey(slug: string): string {
  return `bc_guest_intake_${slug}`;
}

function readStoredGuestSession(slug: string): StoredGuestIntakeSession | null {
  if (!slug) return null;
  try {
    const raw = window.sessionStorage.getItem(guestSessionStorageKey(slug));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGuestIntakeSession>;
    if (
      typeof parsed.intake_session_id !== "string" ||
      !parsed.intake_session_id ||
      typeof parsed.guest_token !== "string" ||
      !parsed.guest_token
    ) {
      return null;
    }
    return {
      intake_session_id: parsed.intake_session_id,
      guest_token: parsed.guest_token,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      intake_phase: parsed.intake_phase ?? "collecting",
      followup_remaining:
        typeof parsed.followup_remaining === "number"
          ? parsed.followup_remaining
          : 2,
      submitted: Boolean(parsed.submitted),
      receipt: parsed.receipt ?? null,
    };
  } catch {
    return null;
  }
}

function writeStoredGuestSession(
  slug: string,
  state: StoredGuestIntakeSession | null,
): void {
  if (!slug) return;
  try {
    const key = guestSessionStorageKey(slug);
    if (!state) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(state));
    }
  } catch {
    // Ignore restricted session storage environments
  }
}

function readUrlSessionResumeParams(): {
  readonly sessionId: string;
  readonly guestToken: string;
} | null {
  if (typeof window === "undefined" || !window.location?.search) {
    return null;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const sid = (params.get("s") ?? "").trim();
    const tok = (params.get("t") ?? "").trim();
    if (!sid || !tok) return null;
    return { sessionId: sid, guestToken: tok };
  } catch {
    return null;
  }
}

function syncUrlSessionResumeParams(
  slug: string,
  sessionId: string | null,
  guestToken: string | null,
): void {
  if (
    typeof window === "undefined" ||
    !window.location ||
    !window.history ||
    typeof window.history.replaceState !== "function"
  ) {
    return;
  }
  try {
    const url = new URL(window.location.href);
    const cleanSlug = slug.trim();
    if (cleanSlug && url.searchParams.has("intake")) {
      url.searchParams.set("intake", cleanSlug);
    }
    if (sessionId && guestToken) {
      url.searchParams.set("s", sessionId);
      url.searchParams.set("t", guestToken);
    } else {
      url.searchParams.delete("s");
      url.searchParams.delete("t");
    }
    const nextRelative = `${url.pathname}${url.search}${url.hash}`;
    const currRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextRelative !== currRelative) {
      window.history.replaceState(window.history.state, "", nextRelative);
    }
  } catch {
    // Ignore restricted WebView history environments
  }
}

function isValidIntakePhase(val: unknown): val is PublicIntakePhase {
  return (
    val === "collecting" ||
    val === "ready_to_submit" ||
    val === "polite_closed" ||
    val === "submitted"
  );
}

function isBubbleMessageArray(
  val: unknown,
): val is readonly PublicIntakeBubbleMessage[] {
  return (
    Array.isArray(val) &&
    val.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        typeof (item as { body?: unknown }).body === "string" &&
        ((item as { sender_role?: unknown }).sender_role === "guest" ||
          (item as { sender_role?: unknown }).sender_role === "assistant"),
    )
  );
}

type RemoteSessionResumeOutcome =
  | { readonly kind: "ok"; readonly payload: ResumedGuestSessionPayload }
  | { readonly kind: "invalid_credentials" }
  | { readonly kind: "transient_error" };

async function fetchRemoteGuestSessionSnapshot(
  slug: string,
  sessionId: string,
  guestToken: string,
): Promise<RemoteSessionResumeOutcome> {
  const path = `/v1/platform/public-intake/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(sessionId)}?t=${encodeURIComponent(guestToken)}`;
  let sessionObj: Record<string, unknown> | null = null;
  let sessionHttpStatus: number | null = null;
  let networkFailed = false;
  try {
    const response = await fetch(resolveApiUrl(path), {
      method: "GET",
      headers: { "x-guest-token": guestToken },
    });
    sessionHttpStatus = response.status;
    if (response.ok) {
      const text = await response.text();
      const parsed = text.trim() ? (JSON.parse(text) as unknown) : null;
      if (parsed !== null && typeof parsed === "object") {
        const root = parsed as Record<string, unknown>;
        sessionObj =
          root["session"] !== null && typeof root["session"] === "object"
            ? { ...root, ...(root["session"] as Record<string, unknown>) }
            : root;
      }
    } else if (response.status === 401 || response.status === 403) {
      return { kind: "invalid_credentials" };
    }
  } catch {
    networkFailed = true;
  }

  let receiptPoll: PublicIntakeGuestReceiptPollView | null = null;
  let receiptHttpStatus: number | null = null;
  const looksSubmitted =
    sessionObj === null ||
    Boolean(sessionObj["submitted"]) ||
    sessionObj["intake_phase"] === "submitted";

  if (looksSubmitted) {
    try {
      receiptPoll = await platformApi.getPublicIntakeReceipt(
        slug,
        sessionId,
        guestToken,
      );
      receiptHttpStatus = 200;
    } catch (err: unknown) {
      receiptPoll = null;
      if (err instanceof ApiHttpError) {
        receiptHttpStatus = err.status;
        if (err.status === 401 || err.status === 403) {
          return { kind: "invalid_credentials" };
        }
      } else {
        networkFailed = true;
      }
    }
  }

  if (!sessionObj && !receiptPoll) {
    if (
      !networkFailed &&
      sessionHttpStatus === 404 &&
      (receiptHttpStatus === 404 || receiptHttpStatus === 400)
    ) {
      // Wait: if session GET is 404 and receipt is 400 ("not yet submitted"), session still exists on v52 routes!
      // Only treat as invalid_credentials when receipt ALSO returns 404!
      if (receiptHttpStatus === 404) {
        return { kind: "invalid_credentials" };
      }
    }
    return { kind: "transient_error" };
  }

  const messages =
    sessionObj && isBubbleMessageArray(sessionObj["messages"])
      ? sessionObj["messages"]
      : [];
  const submitted = Boolean(
    (sessionObj && sessionObj["submitted"]) || receiptPoll?.submitted,
  );
  const rawPhase = sessionObj ? sessionObj["intake_phase"] : undefined;
  const intakePhase: PublicIntakePhase = submitted
    ? "submitted"
    : isValidIntakePhase(rawPhase)
      ? rawPhase
      : "collecting";
  const followupRemaining =
    sessionObj && typeof sessionObj["followup_remaining"] === "number"
      ? sessionObj["followup_remaining"]
      : submitted
        ? 0
        : 1;
  const guestName =
    sessionObj && typeof sessionObj["guest_display_name"] === "string"
      ? sessionObj["guest_display_name"]
      : "";
  const guestOrg =
    sessionObj && typeof sessionObj["guest_org"] === "string"
      ? sessionObj["guest_org"]
      : "";

  let receipt: PublicIntakeGuestSubmitResponse | null = null;
  const nestedReceipt =
    sessionObj &&
    sessionObj["receipt"] !== null &&
    typeof sessionObj["receipt"] === "object"
      ? (sessionObj["receipt"] as Record<string, unknown>)
      : null;

  if (submitted) {
    const receiptId =
      (receiptPoll?.receipt_id ?? "").trim() ||
      (nestedReceipt && typeof nestedReceipt["receipt_id"] === "string"
        ? nestedReceipt["receipt_id"]
        : "") ||
      (sessionObj && typeof sessionObj["receipt_id"] === "string"
        ? sessionObj["receipt_id"]
        : "") ||
      `IN-${sessionId.slice(-6).toUpperCase()}`;
    const hostDisplayName =
      receiptPoll?.host_display_name ||
      (nestedReceipt && typeof nestedReceipt["host_display_name"] === "string"
        ? nestedReceipt["host_display_name"]
        : "") ||
      (sessionObj && typeof sessionObj["host_display_name"] === "string"
        ? sessionObj["host_display_name"]
        : "");
    const plgSlug =
      (nestedReceipt && typeof nestedReceipt["plg_referral_slug"] === "string"
        ? nestedReceipt["plg_referral_slug"]
        : "") || slug;

    receipt = {
      submitted: true,
      receipt_id: receiptId,
      intake_session_id: sessionId,
      host_display_name: hostDisplayName,
      plg_referral_slug: plgSlug,
      ...(receiptPoll?.buyer_brief
        ? { buyer_brief: receiptPoll.buyer_brief }
        : {}),
      ...(receiptPoll?.ready_acceptance_path !== undefined
        ? { ready_acceptance_path: receiptPoll.ready_acceptance_path }
        : {}),
      ...(receiptPoll?.ready_proposal_revision !== undefined
        ? { ready_proposal_revision: receiptPoll.ready_proposal_revision }
        : {}),
    };
  }

  return {
    kind: "ok",
    payload: {
      intake_session_id: sessionId,
      messages,
      intake_phase: intakePhase,
      followup_remaining: followupRemaining,
      submitted,
      guest_display_name:
        guestName === "微信/邮件导入客户" ? "" : guestName.trim(),
      guest_org: guestOrg.trim(),
      receipt,
    },
  };
}

async function copyTextWithFallback(value: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall back to selection copy
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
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

function validateGuestContactValue(
  kind: PublicIntakeGuestContactKind,
  rawValue: string,
): string | null {
  const val = rawValue.trim();
  if (!val) {
    return kind === "wechat"
      ? "请填写您的微信号，方便主理人添加对接。"
      : kind === "email"
        ? "请填写您的常用商务邮箱。"
        : "请填写您的联系电话。";
  }
  if (kind === "email") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(val)) {
      return "邮箱格式有误，请输入有效的商务邮箱（如 partner@company.com）。";
    }
    return null;
  }
  if (kind === "phone") {
    const digitCount = val.replace(/\D/gu, "").length;
    if (!/^[+\d][\d\s\-()]{6,22}$/u.test(val) || digitCount < 7) {
      return "手机号格式有误，请输入有效的电话号码（至少 7 位数字）。";
    }
    return null;
  }
  if (/\s/u.test(val) || val.length < 2) {
    return "微信号格式有误，请输入不含空格的有效微信号（至少 2 个字符）。";
  }
  return null;
}

function buildPreviewAssistantReply(
  turnIndex: number,
  guestText: string,
  assistantName: string,
  hostName: string,
): {
  readonly reply: PublicIntakeBubbleMessage;
  readonly phase: PublicIntakePhase;
  readonly followupRemaining: number;
} {
  const nowIso = new Date().toISOString();
  const hasBudgetCue = /(?:预算|万|k|w|元|报价|经费|资金|\d{2,})/iu.test(guestText);
  const hasTimelineCue = /(?:周|月|天|季度|Q[1-4]|尽快|上线|档期|周期)/iu.test(guestText);

  if (turnIndex === 0 && !(hasBudgetCue && hasTimelineCue)) {
    const askParts: string[] = [];
    if (!hasBudgetCue) askParts.push("大致预算区间");
    if (!hasTimelineCue) askParts.push("期望启动与交付时间");
    if (askParts.length === 0) askParts.push("核心交付目标");
    return {
      reply: {
        message_id: `pv_reply_${String(Date.now())}`,
        sender_role: "assistant",
        sender_name: assistantName,
        body: `收到您的合作诉求！为了帮「${hostName}」提前做好方案准备，方便补充一下您的${askParts.join("、")}吗？确认后即可生成《合作接洽立项摘要》直呈主理人。`,
        created_at: nowIso,
      },
      phase: "collecting",
      followupRemaining: 1,
    };
  }

  return {
    reply: {
      message_id: `pv_reply_${String(Date.now())}`,
      sender_role: "assistant",
      sender_name: assistantName,
      body: `非常清晰，关键合作要素已整理就绪！请在下方填写您的称呼与联系方式，我将为您出具《合作接洽立项摘要》并直呈「${hostName}」本人优先跟进。`,
      created_at: nowIso,
    },
    phase: "ready_to_submit",
    followupRemaining: 0,
  };
}

function buildFallbackBuyerBrief(params: {
  readonly messages: readonly PublicIntakeBubbleMessage[];
  readonly finalNote: string;
  readonly budgetStatusLabel: string;
  readonly preferredWindow: string;
  readonly matchedServiceTitle: string;
  readonly responseSlaLabel: string;
}): PublicIntakeBuyerDealBriefView {
  const guestTurns = params.messages
    .filter((m) => m.sender_role === "guest")
    .map((m) => m.body.trim())
    .filter(Boolean);
  const combinedScope =
    [params.finalNote.trim(), ...guestTurns].filter(Boolean).join("；") ||
    "已登记合作接洽意向，待主理人直连细化范围";
  const budgetAndWindow =
    [params.budgetStatusLabel.trim(), params.preferredWindow.trim()]
      .filter(Boolean)
      .join(" · ") || "按双方首次沟通进一步确认预算区间与排期";

  return {
    captured_scope: combinedScope.slice(0, 220),
    stated_budget_and_timeline: budgetAndWindow,
    matched_service_title: params.matchedServiceTitle || "定制合作专项评估",
    recommended_next_steps: [
      "主理人审阅立项摘要并通过您预留的渠道直连确认细节",
      "出具带明确里程碑与边界条款的《客户合作方案与报价核定单》",
      "您可在免登录客户专属合作空间在线核对条款、选配套餐或验收里程碑",
    ],
    response_sla_label: params.responseSlaLabel || "工作日 2 小时内主理人本人响应",
  };
}

function serializeBuyerBriefForCopy(params: {
  readonly receiptCode: string;
  readonly hostName: string;
  readonly brief: PublicIntakeBuyerDealBriefView;
}): string {
  const steps = params.brief.recommended_next_steps
    .map((s, idx) => `${String(idx + 1)}. ${s}`)
    .join("\n");
  return [
    `【合作接洽立项摘要 #${params.receiptCode}】`,
    `接洽主理人：${params.hostName}`,
    `匹配服务方向：${params.brief.matched_service_title}`,
    `核心诉求摘要：${params.brief.captured_scope}`,
    `预算与时间窗口：${params.brief.stated_budget_and_timeline}`,
    `响应承诺：${params.brief.response_sla_label}`,
    "建议推进路径：",
    steps,
  ].join("\n");
}

function normalizeAcceptanceHref(rawPath: string | null | undefined): string | null {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return trimmed;
  if (trimmed.startsWith("?")) return `/${trimmed}`;
  return `/${trimmed}`;
}

export function PublicIntakeGatekeeperView({
  slug,
  previewMode = false,
  previewOverride = null,
  onExitPreview,
}: PublicIntakeGatekeeperViewProps) {
  const [remoteLanding, setRemoteLanding] =
    useState<PublicIntakeGuestLandingView | null>(null);
  const [loadingLanding, setLoadingLanding] = useState<boolean>(!previewMode);
  const [landingError, setLandingError] = useState<string | null>(null);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [guestToken, setGuestToken] = useState<string | null>(null);
  const [messages, setMessages] = useState<readonly PublicIntakeBubbleMessage[]>([]);
  const [intakePhase, setIntakePhase] = useState<PublicIntakePhase>("collecting");
  const [followupRemaining, setFollowupRemaining] = useState<number>(2);
  const [contactOpenMode, setContactOpenMode] = useState<
    "closed" | "consultative" | "vip_fast_track"
  >("closed");
  const [submitted, setSubmitted] = useState<boolean>(false);
  const [postSubmitFollowupOpen, setPostSubmitFollowupOpen] =
    useState<boolean>(false);
  const [receipt, setReceipt] = useState<PublicIntakeGuestSubmitResponse | null>(
    null,
  );
  const [polledReceipt, setPolledReceipt] =
    useState<PublicIntakeGuestReceiptPollView | null>(null);
  const [pollingReceipt, setPollingReceipt] = useState<boolean>(false);
  const [resumingSession, setResumingSession] = useState<boolean>(false);

  const [draftText, setDraftText] = useState<string>("");
  const [selectedServiceTitle, setSelectedServiceTitle] = useState<string>("");
  const [sendingTurn, setSendingTurn] = useState<boolean>(false);
  const [turnError, setTurnError] = useState<string | null>(null);

  // Split guest name & org + VIP fast-track fields + non-default peer overflow consent
  const [guestDisplayName, setGuestDisplayName] = useState<string>("");
  const [guestOrg, setGuestOrg] = useState<string>("");
  const [contactKind, setContactKind] =
    useState<PublicIntakeGuestContactKind>("wechat");
  const [contactValue, setContactValue] = useState<string>("");
  const [vipBudgetState, setVipBudgetState] = useState<
    "approved_band" | "evaluating"
  >("approved_band");
  const [budgetDetailNote, setBudgetDetailNote] = useState<string>("");
  const [preferredContactWindow, setPreferredContactWindow] =
    useState<string>("");
  const [finalNote, setFinalNote] = useState<string>("");
  const [allowPeerOverflowReferral, setAllowPeerOverflowReferral] =
    useState<boolean>(false);
  const [submittingContact, setSubmittingContact] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [previewPlgNotice, setPreviewPlgNotice] = useState<string | null>(null);
  const [copiedBriefState, setCopiedBriefState] = useState<
    "idle" | "copied" | "failed"
  >("idle");

  const [standaloneTheme, setStandaloneTheme] = useState<"daylight" | "night">(
    () => {
      if (typeof document === "undefined") return "daylight";
      const existing = document.documentElement.getAttribute("data-theme");
      if (existing === "night" || existing === "dark") return "night";
      if (existing === "daylight" || existing === "light") return "daylight";
      try {
        const stored = window.sessionStorage.getItem(GUEST_THEME_KEY);
        if (stored === "night" || stored === "daylight") return stored;
      } catch {
        // Ignore
      }
      return "daylight";
    },
  );

  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const vipScopeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const receiptHeadingRef = useRef<HTMLDivElement | null>(null);
  const copyBriefTimerRef = useRef<number | null>(null);
  const conversationEpochRef = useRef<number>(0);
  const mutationSeqRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (copyBriefTimerRef.current !== null) {
        window.clearTimeout(copyBriefTimerRef.current);
      }
    };
  }, []);

  // Sync standalone theme on documentElement ONLY when running as standalone guest view
  useEffect(() => {
    if (previewMode || typeof document === "undefined") return;
    document.documentElement.setAttribute("data-theme", standaloneTheme);
    try {
      window.sessionStorage.setItem(GUEST_THEME_KEY, standaloneTheme);
    } catch {
      // Ignore
    }
  }, [previewMode, standaloneTheme]);

  // Load landing details + Auto-resume guest session from URL (?s=&t=) or sessionStorage
  useEffect(() => {
    conversationEpochRef.current += 1;
    const reqEpoch = conversationEpochRef.current;
    const initialMutationSeq = mutationSeqRef.current;
    setSendingTurn(false);
    setSubmittingContact(false);
    setResumingSession(false);
    setPolledReceipt(null);
    setPostSubmitFollowupOpen(false);
    setCopiedBriefState("idle");
    let cancelled = false;

    if (previewMode) {
      setLandingError(null);
      setLoadingLanding(false);
      const cleanSlug = slug.trim();
      if (!cleanSlug || cleanSlug === "preview" || cleanSlug === "preview-draft") {
        setRemoteLanding(null);
        return;
      }
      platformApi
        .getPublicIntakeLanding(cleanSlug, { preview: true })
        .then((res) => {
          if (!cancelled) {
            setRemoteLanding(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRemoteLanding(null);
          }
        });
      return () => {
        cancelled = true;
      };
    }

    const cleanSlug = slug.trim();
    if (!cleanSlug) {
      setLoadingLanding(false);
      setLandingError("缺少有效的接待通道标识，请核对主理人分享的完整链接。");
      return;
    }

    const urlResume = readUrlSessionResumeParams();
    const restored = readStoredGuestSession(cleanSlug);

    if (
      restored &&
      (!urlResume ||
        (restored.intake_session_id === urlResume.sessionId &&
          restored.guest_token === urlResume.guestToken))
    ) {
      setSessionId(restored.intake_session_id);
      setGuestToken(restored.guest_token);
      setMessages(restored.messages);
      setIntakePhase(restored.intake_phase);
      setFollowupRemaining(restored.followup_remaining);
      setSubmitted(restored.submitted);
      setReceipt(restored.receipt);
      setContactOpenMode(
        restored.intake_phase === "ready_to_submit" ? "consultative" : "closed",
      );
      syncUrlSessionResumeParams(
        cleanSlug,
        restored.intake_session_id,
        restored.guest_token,
      );
    } else if (urlResume) {
      setSessionId(urlResume.sessionId);
      setGuestToken(urlResume.guestToken);
      setMessages([]);
      setIntakePhase("collecting");
      setFollowupRemaining(2);
      setSubmitted(false);
      setReceipt(null);
      setContactOpenMode("closed");
    } else {
      setSessionId(null);
      setGuestToken(null);
      setMessages([]);
      setIntakePhase("collecting");
      setFollowupRemaining(2);
      setSubmitted(false);
      setReceipt(null);
      setContactOpenMode("closed");
    }

    // Remote resume when URL carries ?s=<session_id>&t=<guest_token> (survives WeChat WebView restarts)
    const resumeTarget =
      urlResume ??
      (restored
        ? {
            sessionId: restored.intake_session_id,
            guestToken: restored.guest_token,
          }
        : null);

    if (resumeTarget) {
      const matchingRestored =
        restored &&
        restored.intake_session_id === resumeTarget.sessionId &&
        restored.guest_token === resumeTarget.guestToken
          ? restored
          : null;

      if (!matchingRestored) {
        setResumingSession(true);
      }
      void fetchRemoteGuestSessionSnapshot(
        cleanSlug,
        resumeTarget.sessionId,
        resumeTarget.guestToken,
      ).then((outcome) => {
        if (cancelled || conversationEpochRef.current !== reqEpoch) return;
        setResumingSession(false);
        // Never overwrite newer user turns or submissions initiated while resume was in flight
        if (mutationSeqRef.current !== initialMutationSeq) return;

        if (outcome.kind === "invalid_credentials") {
          setSessionId(null);
          setGuestToken(null);
          setMessages([]);
          setIntakePhase("collecting");
          setFollowupRemaining(2);
          setSubmitted(false);
          setReceipt(null);
          setContactOpenMode("closed");
          if (matchingRestored) {
            writeStoredGuestSession(cleanSlug, null);
          }
          syncUrlSessionResumeParams(cleanSlug, null, null);
          return;
        }
        if (outcome.kind === "transient_error") {
          // Preserve URL credentials and matching local cache on transient failures
          return;
        }

        const remoteSnap = outcome.payload;
        setSessionId(remoteSnap.intake_session_id);
        setGuestToken(resumeTarget.guestToken);
        const mergedMessages =
          remoteSnap.messages.length > 0
            ? remoteSnap.messages
            : (matchingRestored?.messages ?? []);
        setMessages(mergedMessages);

        const effectivePhase: PublicIntakePhase =
          remoteSnap.messages.length === 0 &&
          !remoteSnap.submitted &&
          matchingRestored?.intake_phase
            ? matchingRestored.intake_phase
            : remoteSnap.intake_phase;
        const effectiveRemaining =
          remoteSnap.messages.length === 0 &&
          !remoteSnap.submitted &&
          typeof matchingRestored?.followup_remaining === "number"
            ? matchingRestored.followup_remaining
            : remoteSnap.followup_remaining;

        setIntakePhase(effectivePhase);
        setFollowupRemaining(effectiveRemaining);
        setSubmitted(remoteSnap.submitted);
        if (remoteSnap.receipt) {
          setReceipt(remoteSnap.receipt);
        }
        if (remoteSnap.guest_display_name) {
          setGuestDisplayName((prev) => prev || remoteSnap.guest_display_name);
        }
        if (remoteSnap.guest_org) {
          setGuestOrg((prev) => prev || remoteSnap.guest_org);
        }
        if (effectivePhase === "ready_to_submit" && !remoteSnap.submitted) {
          setContactOpenMode("consultative");
        }
        writeStoredGuestSession(cleanSlug, {
          intake_session_id: remoteSnap.intake_session_id,
          guest_token: resumeTarget.guestToken,
          messages: mergedMessages,
          intake_phase: effectivePhase,
          followup_remaining: effectiveRemaining,
          submitted: remoteSnap.submitted,
          receipt: remoteSnap.receipt ?? matchingRestored?.receipt ?? null,
        });
        syncUrlSessionResumeParams(
          cleanSlug,
          remoteSnap.intake_session_id,
          resumeTarget.guestToken,
        );
      });
    }

    setLoadingLanding(true);
    setLandingError(null);
    platformApi
      .getPublicIntakeLanding(cleanSlug)
      .then((res) => {
        if (cancelled) return;
        setRemoteLanding(res);
        setLoadingLanding(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadingLanding(false);
        setLandingError(
          err instanceof Error
            ? err.message
            : "暂时无法加载该接待通道，请稍后重试。",
        );
      });

    return () => {
      cancelled = true;
    };
  }, [slug, previewMode]);

  // Smoothly keep latest bubble visible inside the stream box
  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({
      behavior: "smooth",
      block: "nearest",
    });
  }, [messages.length, sendingTurn]);

  // Announce and move keyboard focus to receipt confirmation when submission completes
  useEffect(() => {
    if (submitted && receipt) {
      receiptHeadingRef.current?.focus();
    }
  }, [submitted, receipt]);

  // Poll getPublicIntakeReceipt when submitted in real guest mode so ready_acceptance_path lights up live
  useEffect(() => {
    if (previewMode || !submitted || !sessionId || !guestToken) return;
    const cleanSlug = slug.trim();
    if (!cleanSlug) return;
    const existingPath =
      polledReceipt?.ready_acceptance_path ?? receipt?.ready_acceptance_path;
    if (existingPath) return;

    let cancelled = false;
    const reqEpoch = conversationEpochRef.current;

    const fetchLatestReceipt = (): void => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      platformApi
        .getPublicIntakeReceipt(cleanSlug, sessionId, guestToken)
        .then((res) => {
          if (cancelled || conversationEpochRef.current !== reqEpoch) return;
          setPolledReceipt(res);
        })
        .catch(() => {
          // Ignore transient polling failures
        });
    };

    fetchLatestReceipt();
    const intervalId = window.setInterval(fetchLatestReceipt, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    previewMode,
    submitted,
    sessionId,
    guestToken,
    slug,
    polledReceipt?.ready_acceptance_path,
    receipt?.ready_acceptance_path,
  ]);

  const effectiveLanding: PublicIntakeGuestLandingView = useMemo(() => {
    const baseHost = remoteLanding?.host ?? {
      display_name: "工作室主理人",
      handle: "studio",
      role_title: "独立顾问 · AI 定制合作主理人",
      avatar_emoji: "🧭",
      avatar_hue: 210,
    };
    const baseAssistant = remoteLanding?.assistant ?? {
      display_name: "AI 商务顾问",
      avatar_emoji: "⚡",
      avatar_hue: 160,
    };
    const overrideHost = previewOverride?.host;
    const overrideAssistant = previewOverride?.assistant;
    const rawPrompts =
      previewOverride?.quick_prompts && previewOverride.quick_prompts.length > 0
        ? previewOverride.quick_prompts
        : remoteLanding?.quick_prompts && remoteLanding.quick_prompts.length > 0
          ? remoteLanding.quick_prompts
          : DEFAULT_QUICK_PROMPTS;
    const resolvedServiceMenu =
      previewOverride?.service_menu !== undefined
        ? previewOverride.service_menu
        : remoteLanding?.service_menu;
    const resolvedSamplePreview =
      previewOverride?.sample_deliverable_preview !== undefined
        ? previewOverride.sample_deliverable_preview
        : remoteLanding?.sample_deliverable_preview;
    const resolvedAvailability =
      previewOverride?.availability_label !== undefined
        ? previewOverride.availability_label
        : remoteLanding?.availability_label;
    const resolvedSla =
      previewOverride?.response_sla_label !== undefined
        ? previewOverride.response_sla_label
        : remoteLanding?.response_sla_label;

    return {
      slug: previewOverride?.slug ?? remoteLanding?.slug ?? (slug || "preview"),
      status: previewOverride?.status ?? remoteLanding?.status ?? "active",
      host: {
        display_name:
          overrideHost?.display_name?.trim() || baseHost.display_name,
        handle: overrideHost?.handle?.trim() || baseHost.handle,
        role_title: overrideHost?.role_title?.trim() || baseHost.role_title,
        avatar_emoji:
          overrideHost?.avatar_emoji?.trim() || baseHost.avatar_emoji || "🧭",
        avatar_hue: overrideHost?.avatar_hue ?? baseHost.avatar_hue,
      },
      assistant: {
        display_name:
          overrideAssistant?.display_name?.trim() || baseAssistant.display_name,
        avatar_emoji:
          overrideAssistant?.avatar_emoji?.trim() ||
          baseAssistant.avatar_emoji ||
          "⚡",
        avatar_hue: overrideAssistant?.avatar_hue ?? baseAssistant.avatar_hue,
      },
      public_title:
        previewOverride?.public_title?.trim() ||
        remoteLanding?.public_title?.trim() ||
        `${overrideHost?.display_name?.trim() || baseHost.display_name} 的商务接洽席`,
      public_welcome:
        previewOverride?.public_welcome?.trim() ||
        remoteLanding?.public_welcome?.trim() ||
        "您好！欢迎垂询合作。您可以先浏览上方服务范围与档期状态，点选快捷意向修改具体参数发送，或走绿色直通道直接留资约聊。",
      quick_prompts: rawPrompts.slice(0, 3),
      ...(resolvedServiceMenu ? { service_menu: resolvedServiceMenu } : {}),
      ...(resolvedSamplePreview !== undefined
        ? { sample_deliverable_preview: resolvedSamplePreview }
        : {}),
      ...(resolvedAvailability !== undefined
        ? { availability_label: resolvedAvailability }
        : {}),
      ...(resolvedSla !== undefined
        ? { response_sla_label: resolvedSla }
        : {}),
      ...(remoteLanding?.source_post_summary !== undefined
        ? { source_post_summary: remoteLanding.source_post_summary }
        : {}),
    };
  }, [remoteLanding, previewOverride, slug]);

  const resetConversation = (): void => {
    conversationEpochRef.current += 1;
    mutationSeqRef.current += 1;
    setSendingTurn(false);
    setSubmittingContact(false);
    setResumingSession(false);
    setSessionId(null);
    setGuestToken(null);
    setMessages([]);
    setIntakePhase("collecting");
    setFollowupRemaining(2);
    setContactOpenMode("closed");
    setSubmitted(false);
    setPostSubmitFollowupOpen(false);
    setReceipt(null);
    setPolledReceipt(null);
    setDraftText("");
    setSelectedServiceTitle("");
    setGuestDisplayName("");
    setGuestOrg("");
    setContactValue("");
    setBudgetDetailNote("");
    setPreferredContactWindow("");
    setFinalNote("");
    setAllowPeerOverflowReferral(false);
    setTurnError(null);
    setSubmitError(null);
    setPreviewPlgNotice(null);
    setCopiedBriefState("idle");
    if (!previewMode) {
      const cleanSlug = slug.trim();
      writeStoredGuestSession(cleanSlug, null);
      syncUrlSessionResumeParams(cleanSlug, null, null);
    }
  };

  const persistGuestState = (next: StoredGuestIntakeSession): void => {
    if (previewMode) return;
    const cleanSlug = slug.trim();
    writeStoredGuestSession(cleanSlug, next);
    syncUrlSessionResumeParams(
      cleanSlug,
      next.intake_session_id,
      next.guest_token,
    );
  };

  const prefillComposerAndFocus = (prefill: string, serviceTitle?: string): void => {
    if (serviceTitle) {
      setSelectedServiceTitle(serviceTitle);
    }
    if (contactOpenMode === "vip_fast_track" && !submitted) {
      setFinalNote(prefill);
      window.requestAnimationFrame(() => {
        const el = vipScopeInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(prefill.length, prefill.length);
        }
      });
      return;
    }
    if (submitted) {
      setPostSubmitFollowupOpen(true);
    }
    setDraftText(prefill);
    window.requestAnimationFrame(() => {
      const el = chatInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prefill.length, prefill.length);
      }
    });
  };

  const handleSelectServiceItem = (item: PublicIntakeServiceMenuItem): void => {
    const metaParts = [item.timeline_label, item.budget_band_label]
      .map((s) => s.trim())
      .filter(Boolean);
    const metaNote = metaParts.length > 0 ? `（参考 ${metaParts.join(" · ")}）` : "";
    const prefill = `想咨询「${item.title}」${metaNote}，我们的业务目标与期望启动时间是：`;
    prefillComposerAndFocus(prefill, item.title);
  };

  const handleSendGuestTurn = async (rawBody: string): Promise<void> => {
    const text = rawBody.trim();
    if (!text || sendingTurn || submittingContact || resumingSession) return;
    if (submitted && !postSubmitFollowupOpen) return;

    mutationSeqRef.current += 1;
    const reqEpoch = conversationEpochRef.current;
    setTurnError(null);
    setSendingTurn(true);
    setDraftText("");

    const nowIso = new Date().toISOString();
    const optimisticGuestMsg: PublicIntakeBubbleMessage = {
      message_id: `guest_local_${String(Date.now())}`,
      sender_role: "guest",
      sender_name: guestDisplayName.trim() || "来访合作方",
      body: text,
      created_at: nowIso,
    };
    const priorMessages = messages;
    const guestTurnCount = priorMessages.filter(
      (m) => m.sender_role === "guest",
    ).length;
    setMessages([...priorMessages, optimisticGuestMsg]);

    if (previewMode) {
      const sim = buildPreviewAssistantReply(
        guestTurnCount,
        text,
        effectiveLanding.assistant.display_name,
        effectiveLanding.host.display_name,
      );
      setSessionId((prev) => prev ?? "preview_local_session");
      setGuestToken((prev) => prev ?? "preview_local_token");
      setMessages([...priorMessages, optimisticGuestMsg, sim.reply]);
      setIntakePhase(sim.phase);
      setFollowupRemaining(sim.followupRemaining);
      if (sim.phase === "ready_to_submit" && !submitted) {
        setContactOpenMode("consultative");
      }
      setSendingTurn(false);
      return;
    }

    const cleanSlug = slug.trim();

    try {
      let turnRes;
      if (!sessionId || !guestToken) {
        const cleanName = guestDisplayName.trim();
        turnRes = await platformApi.startPublicIntakeSession(cleanSlug, {
          initial_message: text,
          ...(cleanName ? { guest_display_name: cleanName } : {}),
        });
      } else {
        try {
          turnRes = await platformApi.sendPublicIntakeMessage(
            cleanSlug,
            sessionId,
            guestToken,
            {
              body: text,
              client_message_id: `cmsg_${String(Date.now())}`,
            },
          );
        } catch (innerErr) {
          if (
            innerErr instanceof ApiHttpError &&
            (innerErr.status === 404 || innerErr.status === 401)
          ) {
            turnRes = await platformApi.startPublicIntakeSession(cleanSlug, {
              initial_message: text,
            });
          } else {
            throw innerErr;
          }
        }
      }

      if (conversationEpochRef.current !== reqEpoch) {
        return;
      }

      const resolvedToken = turnRes.guest_token ?? guestToken ?? "";
      const nextMessages =
        turnRes.messages && turnRes.messages.length > 0
          ? turnRes.messages
          : [...priorMessages, optimisticGuestMsg, turnRes.reply_message];
      const nextSubmitted = Boolean(turnRes.submitted || (submitted && receipt));

      setSessionId(turnRes.intake_session_id);
      if (resolvedToken) {
        setGuestToken(resolvedToken);
      }
      setMessages(nextMessages);
      setIntakePhase(turnRes.intake_phase);
      setFollowupRemaining(turnRes.followup_remaining);
      setSubmitted(nextSubmitted);
      if (turnRes.intake_phase === "ready_to_submit" && !nextSubmitted) {
        setContactOpenMode((prev) =>
          prev === "vip_fast_track" ? "vip_fast_track" : "consultative",
        );
      }

      if (resolvedToken) {
        persistGuestState({
          intake_session_id: turnRes.intake_session_id,
          guest_token: resolvedToken,
          messages: nextMessages,
          intake_phase: turnRes.intake_phase,
          followup_remaining: turnRes.followup_remaining,
          submitted: nextSubmitted,
          receipt,
        });
      }
    } catch (err: unknown) {
      if (conversationEpochRef.current !== reqEpoch) {
        return;
      }
      setMessages(priorMessages);
      setDraftText(text);
      setTurnError(
        err instanceof Error ? err.message : "发送消息失败，请稍后重试。",
      );
    } finally {
      if (conversationEpochRef.current === reqEpoch) {
        setSendingTurn(false);
      }
    }
  };

  const handleSubmitContact = async (): Promise<void> => {
    if (submittingContact || sendingTurn || resumingSession || submitted) return;
    mutationSeqRef.current += 1;
    const displayName = guestDisplayName.trim();
    const org = guestOrg.trim();
    const trimmedContact = contactValue.trim();
    const isVipFastTrack = contactOpenMode === "vip_fast_track";
    const activeTrack: PublicIntakeTrack = isVipFastTrack
      ? "vip_fast_track"
      : "consultative";

    if (
      isVipFastTrack &&
      messages.length === 0 &&
      !finalNote.trim() &&
      !draftText.trim()
    ) {
      setSubmitError("请用一两句话填写项目核心诉求，便于主理人提前准备对接方案。");
      return;
    }
    if (!displayName) {
      setSubmitError("请填写您的称呼，方便主理人称呼与识记。");
      return;
    }
    const contactValidationError = validateGuestContactValue(
      contactKind,
      trimmedContact,
    );
    if (contactValidationError) {
      setSubmitError(contactValidationError);
      return;
    }

    const budgetStatusSummary = isVipFastTrack
      ? `${vipBudgetState === "approved_band" ? "已批预算区间" : "立项评估测算中"}${budgetDetailNote.trim() ? `（${budgetDetailNote.trim()}）` : ""}`
      : budgetDetailNote.trim();
    const combinedNote =
      finalNote.trim() || (isVipFastTrack ? draftText.trim() : "");

    const reqEpoch = conversationEpochRef.current;
    setSubmitError(null);
    setSubmittingContact(true);

    if (previewMode) {
      const previewBrief = buildFallbackBuyerBrief({
        messages,
        finalNote: combinedNote,
        budgetStatusLabel: budgetStatusSummary,
        preferredWindow: preferredContactWindow,
        matchedServiceTitle:
          selectedServiceTitle ||
          effectiveLanding.service_menu?.[0]?.title ||
          "定制合作专项评估",
        responseSlaLabel:
          effectiveLanding.response_sla_label || "工作日 2 小时内主理人本人响应",
      });
      const mockReceipt: PublicIntakeGuestSubmitResponse = {
        submitted: true,
        receipt_id: `PV${String(Date.now()).slice(-6)}`,
        intake_session_id: sessionId ?? "preview_local_session",
        host_display_name: effectiveLanding.host.display_name,
        plg_referral_slug: effectiveLanding.slug,
        buyer_brief: previewBrief,
      };
      setReceipt(mockReceipt);
      setSubmitted(true);
      setIntakePhase("submitted");
      setSubmittingContact(false);
      return;
    }

    const cleanSlug = slug.trim();

    try {
      let activeSessionId = sessionId;
      let activeToken = guestToken;
      let latestMessages = messages;

      if (!activeSessionId || !activeToken) {
        const seedParts = [
          combinedNote,
          selectedServiceTitle ? `意向服务：${selectedServiceTitle}` : "",
          budgetStatusSummary ? `预算状态：${budgetStatusSummary}` : "",
          preferredContactWindow.trim()
            ? `期望沟通时段：${preferredContactWindow.trim()}`
            : "",
        ].filter(Boolean);
        const seedMessage =
          seedParts.join("；") ||
          `您好，我是${org ? `${org}的` : ""}${displayName}，希望直连沟通合作事宜。`;
        const started = await platformApi.startPublicIntakeSession(cleanSlug, {
          guest_display_name: displayName,
          initial_message: seedMessage,
        });
        if (conversationEpochRef.current !== reqEpoch) {
          return;
        }
        activeSessionId = started.intake_session_id;
        activeToken = started.guest_token ?? "";
        latestMessages =
          started.messages && started.messages.length > 0
            ? started.messages
            : [started.reply_message];
        setSessionId(activeSessionId);
        setGuestToken(activeToken);
        setMessages(latestMessages);
        if (activeToken) {
          syncUrlSessionResumeParams(cleanSlug, activeSessionId, activeToken);
        }
      }

      const submitRes = await platformApi.submitPublicIntakeContact(
        cleanSlug,
        activeSessionId,
        activeToken ?? "",
        {
          guest_display_name: displayName,
          ...(org ? { guest_org: org } : {}),
          contact_kind: contactKind,
          contact_value: trimmedContact,
          ...(combinedNote ? { final_note: combinedNote } : {}),
          intake_track: activeTrack,
          ...(preferredContactWindow.trim()
            ? { preferred_contact_window: preferredContactWindow.trim() }
            : {}),
          ...(budgetStatusSummary
            ? { budget_status_note: budgetStatusSummary }
            : {}),
          allow_peer_overflow_referral: allowPeerOverflowReferral,
        },
      );

      if (conversationEpochRef.current !== reqEpoch) {
        return;
      }

      setReceipt(submitRes);
      setSubmitted(true);
      setPostSubmitFollowupOpen(false);
      setIntakePhase("submitted");

      if (activeToken) {
        persistGuestState({
          intake_session_id: activeSessionId,
          guest_token: activeToken,
          messages: latestMessages,
          intake_phase: "submitted",
          followup_remaining: 0,
          submitted: true,
          receipt: submitRes,
        });
      }
    } catch (err: unknown) {
      if (conversationEpochRef.current !== reqEpoch) {
        return;
      }
      setSubmitError(
        err instanceof Error ? err.message : "递交简报失败，请检查网络后重试。",
      );
    } finally {
      if (conversationEpochRef.current === reqEpoch) {
        setSubmittingContact(false);
      }
    }
  };

  const handleManualRefreshReceipt = async (): Promise<void> => {
    if (previewMode || pollingReceipt || !sessionId || !guestToken) return;
    const cleanSlug = slug.trim();
    if (!cleanSlug) return;
    const reqEpoch = conversationEpochRef.current;
    setPollingReceipt(true);
    try {
      const fresh = await platformApi.getPublicIntakeReceipt(
        cleanSlug,
        sessionId,
        guestToken,
      );
      if (conversationEpochRef.current !== reqEpoch) return;
      setPolledReceipt(fresh);
    } catch {
      // Keep existing receipt snapshot on transient network failure
    } finally {
      if (conversationEpochRef.current === reqEpoch) {
        setPollingReceipt(false);
      }
    }
  };

  const showContactCard =
    !submitted &&
    (intakePhase === "ready_to_submit" || contactOpenMode !== "closed");
  const showComposer = !submitted || postSubmitFollowupOpen;
  const isVipCardActive = contactOpenMode === "vip_fast_track";
  const linkUnavailable =
    !previewMode &&
    !loadingLanding &&
    (Boolean(landingError) ||
      (remoteLanding !== null && remoteLanding.status !== "active"));

  const contactPlaceholder =
    contactKind === "wechat"
      ? "输入微信号（不含空格，主理人添加时将附立项备注）"
      : contactKind === "email"
        ? "输入商务邮箱（例如 partner@company.com）"
        : "输入手机号码，方便主理人回电或加微";

  const normalizedReceiptCode = receipt
    ? receipt.receipt_id.replace(/^#+/u, "")
    : "";
  const effectiveBuyerBrief: PublicIntakeBuyerDealBriefView | null = useMemo(() => {
    if (!submitted || !receipt) return null;
    if (polledReceipt?.buyer_brief) return polledReceipt.buyer_brief;
    if (receipt.buyer_brief) return receipt.buyer_brief;
    return buildFallbackBuyerBrief({
      messages,
      finalNote,
      budgetStatusLabel: budgetDetailNote,
      preferredWindow: preferredContactWindow,
      matchedServiceTitle:
        selectedServiceTitle ||
        effectiveLanding.service_menu?.[0]?.title ||
        "定制合作专项评估",
      responseSlaLabel:
        effectiveLanding.response_sla_label || "工作日 2 小时内主理人本人响应",
    });
  }, [
    submitted,
    receipt,
    polledReceipt?.buyer_brief,
    messages,
    finalNote,
    budgetDetailNote,
    preferredContactWindow,
    selectedServiceTitle,
    effectiveLanding.service_menu,
    effectiveLanding.response_sla_label,
  ]);

  const readyAcceptanceHref = normalizeAcceptanceHref(
    polledReceipt?.ready_acceptance_path ?? receipt?.ready_acceptance_path,
  );
  const readyProposalRevision =
    polledReceipt?.ready_proposal_revision ??
    receipt?.ready_proposal_revision ??
    1;

  const referralSlug =
    receipt?.plg_referral_slug || effectiveLanding.slug || slug || "direct";
  const plgTargetHref = `/?setup_intake=1&ref=${encodeURIComponent(referralSlug)}`;

  const handleCopyBuyerBrief = async (): Promise<void> => {
    if (!effectiveBuyerBrief || !receipt) return;
    const reqEpoch = conversationEpochRef.current;
    const text = serializeBuyerBriefForCopy({
      receiptCode: normalizedReceiptCode,
      hostName: receipt.host_display_name || effectiveLanding.host.display_name,
      brief: effectiveBuyerBrief,
    });
    const ok = await copyTextWithFallback(text);
    if (conversationEpochRef.current !== reqEpoch) return;
    if (copyBriefTimerRef.current !== null) {
      window.clearTimeout(copyBriefTimerRef.current);
    }
    setCopiedBriefState(ok ? "copied" : "failed");
    copyBriefTimerRef.current = window.setTimeout(() => {
      setCopiedBriefState("idle");
      copyBriefTimerRef.current = null;
    }, 2600);
  };

  const serviceMenuItems = effectiveLanding.service_menu ?? [];
  const availabilityLabel = effectiveLanding.availability_label?.trim() || "";
  const responseSlaLabel = effectiveLanding.response_sla_label?.trim() || "";
  const samplePreviewText =
    effectiveLanding.sample_deliverable_preview?.trim() || "";

  return (
    <div
      className={`bc-public-intake-page${previewMode ? " is-preview" : ""}`}
      data-testid="public-intake-gatekeeper-view"
      data-slug={slug}
    >
      <div className="bc-public-intake-shell">
        {/* Top utility bar */}
        <header className="bc-public-intake-topbar bc-no-print">
          <div className="bc-public-intake-brand-chip">
            <span className="bc-public-intake-brand-mark">BC</span>
            <span>
              {previewMode
                ? "界面交互沙盒预览（不计入访问量与真实商机台账）"
                : "BotCamp · 免登录顾问式商务接洽席"}
            </span>
          </div>

          <div className="bc-wedge-actions-row">
            {messages.length > 0 || submitted || contactOpenMode !== "closed" ? (
              <button
                type="button"
                className="bc-wedge-btn-ghost"
                onClick={resetConversation}
                title="清空当前对话并重新体验"
              >
                <RotateCcw size={13} />
                <span>{previewMode ? "重置预览" : "重新咨询"}</span>
              </button>
            ) : null}

            {!previewMode ? (
              <button
                type="button"
                className="bc-wedge-btn-ghost"
                onClick={() =>
                  setStandaloneTheme((prev) =>
                    prev === "daylight" ? "night" : "daylight",
                  )
                }
                aria-label={
                  standaloneTheme === "daylight"
                    ? "切换到暗色外观"
                    : "切换到亮色外观"
                }
                title={
                  standaloneTheme === "daylight"
                    ? "切换到暗色外观"
                    : "切换到亮色外观"
                }
              >
                {standaloneTheme === "daylight" ? (
                  <Moon size={14} />
                ) : (
                  <Sun size={14} />
                )}
                <span>
                  {standaloneTheme === "daylight" ? "暗色" : "亮色"}
                </span>
              </button>
            ) : null}

            {previewMode && onExitPreview ? (
              <button
                type="button"
                className="bc-wedge-btn-ghost"
                onClick={onExitPreview}
                aria-label="退出预览"
              >
                <X size={14} />
                <span>退出预览</span>
              </button>
            ) : null}
          </div>
        </header>

        {loadingLanding && !remoteLanding ? (
          <section
            className="bc-public-intake-host-card"
            aria-busy="true"
            aria-live="polite"
          >
            <div style={{ fontSize: 13.5, color: "var(--cw-text-secondary)" }}>
              正在连接主理人专属商务接洽席…
            </div>
          </section>
        ) : linkUnavailable ? (
          <section className="bc-public-intake-host-card" role="alert">
            <div className="bc-wedge-headline" style={{ fontSize: 18 }}>
              该商务接洽外链暂未开放或已更新
            </div>
            <p className="bc-wedge-subhead">
              {landingError ||
                "主理人已暂停当前外链接待，请联系主理人获取最新免登录接洽地址。"}
            </p>
            <div className="bc-wedge-actions-row">
              <button
                type="button"
                className="bc-wedge-btn-secondary"
                onClick={() => window.location.reload()}
              >
                <RotateCcw size={14} />
                <span>重新加载</span>
              </button>
              <a className="bc-wedge-btn-primary" href="/?setup_intake=1">
                <Zap size={14} />
                <span>了解 BotCamp 商务接洽工作台</span>
              </a>
            </div>
          </section>
        ) : (
          <>
            {/* 1. Host Credibility + Seller Supply / SLA / Service Menu Endorsement Card */}
            <section
              className="bc-public-intake-host-card"
              aria-label="主理人接待背书与标准服务菜单"
            >
              <div className="bc-public-intake-host-row">
                <div className="bc-public-intake-host-identity">
                  <div
                    className="bc-public-intake-avatar"
                    style={{
                      background: avatarGradient(
                        effectiveLanding.host.avatar_hue,
                      ),
                    }}
                    aria-hidden="true"
                  >
                    {effectiveLanding.host.avatar_emoji || "🧭"}
                  </div>
                  <div className="bc-public-intake-host-meta">
                    <div className="bc-public-intake-host-name">
                      <span>{effectiveLanding.host.display_name}</span>
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 560,
                          color: "var(--cw-text-muted)",
                        }}
                      >
                        @{effectiveLanding.host.handle}
                      </span>
                    </div>
                    <div className="bc-public-intake-host-role">
                      {effectiveLanding.host.role_title ||
                        "独立顾问 · 智能体工作室主理人"}
                    </div>
                  </div>
                </div>

                <span className="bc-public-intake-live-pill">
                  <span
                    className="bc-public-intake-live-dot"
                    aria-hidden="true"
                  />
                  <span>AI 商务门神 · 免注册直达</span>
                </span>
              </div>

              <h1 className="bc-public-intake-headline">
                {effectiveLanding.public_title}
              </h1>

              {/* Real-time Availability & Response SLA Capsules */}
              {availabilityLabel || responseSlaLabel ? (
                <div
                  className="bc-public-intake-sla-row"
                  data-testid="public-intake-sla-strip"
                >
                  {availabilityLabel ? (
                    <span className="bc-public-intake-sla-pill">
                      <CalendarCheck
                        size={13}
                        style={{ color: "var(--cw-accent-emerald-fg)" }}
                      />
                      <span>档期：{availabilityLabel}</span>
                    </span>
                  ) : null}
                  {responseSlaLabel ? (
                    <span className="bc-public-intake-sla-pill">
                      <Clock
                        size={13}
                        style={{ color: "var(--cw-accent-blue-fg)" }}
                      />
                      <span>响应承诺：{responseSlaLabel}</span>
                    </span>
                  ) : null}
                </div>
              ) : null}

              {effectiveLanding.source_post_summary ? (
                <div
                  style={{
                    fontSize: 12.5,
                    color: "var(--cw-text-secondary)",
                    lineHeight: 1.5,
                    padding: "7px 11px",
                    borderRadius: 10,
                    background: "var(--cw-surface-elevated)",
                    border: "1px solid var(--cw-border-subtle)",
                  }}
                >
                  关联合作主题：{effectiveLanding.source_post_summary}
                </div>
              ) : null}

              {/* Clickable Standard Service Menu Cards */}
              {serviceMenuItems.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 680,
                      color: "var(--cw-text-muted)",
                    }}
                  >
                    标准合作范围与服务参考（点击任一卡片可直接带入咨询框微调）：
                  </span>
                  <div
                    className="bc-public-intake-service-grid"
                    data-testid="public-intake-service-menu"
                  >
                    {serviceMenuItems.map((item, idx) => (
                      <button
                        key={item.id || `${item.title}-${String(idx)}`}
                        type="button"
                        className="bc-public-intake-service-card"
                        disabled={submitted && !postSubmitFollowupOpen}
                        data-testid={`public-intake-service-item-${String(idx)}`}
                        onClick={() => handleSelectServiceItem(item)}
                      >
                        <div className="bc-public-intake-service-title">
                          {item.title}
                        </div>
                        {item.deliverable_summary ? (
                          <div className="bc-public-intake-service-summary">
                            {item.deliverable_summary}
                          </div>
                        ) : null}
                        <div className="bc-public-intake-service-meta">
                          {item.timeline_label ? (
                            <span>周期：{item.timeline_label}</span>
                          ) : null}
                          {item.timeline_label && item.budget_band_label ? (
                            <span>·</span>
                          ) : null}
                          {item.budget_band_label ? (
                            <span>参考投入：{item.budget_band_label}</span>
                          ) : null}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Expandable Standard Deliverable Structure Sample */}
              {samplePreviewText ? (
                <details
                  className="bc-public-intake-sample-details"
                  data-testid="public-intake-sample-deliverable"
                >
                  <summary>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <FileText size={14} />
                      <span>查看《交付物标准结构样例》</span>
                    </span>
                  </summary>
                  <div className="bc-public-intake-sample-body">
                    {samplePreviewText}
                  </div>
                </details>
              ) : null}

              <div className="bc-public-intake-promise">
                <ShieldCheck
                  size={15}
                  style={{
                    flexShrink: 0,
                    color: "var(--cw-accent-emerald-fg)",
                  }}
                />
                <span>
                  对齐 2–3 个关键合作要素后即刻生成《合作接洽立项摘要》并直呈主理人；急单客户亦可直接走下方绿色直通留资
                </span>
              </div>
            </section>

            {/* VIP / Urgent Fast-Track Direct Entry Bar */}
            {!submitted ? (
              <div className="bc-public-intake-vip-bar bc-no-print">
                <div style={{ fontSize: 12.5, color: "var(--cw-text-secondary)" }}>
                  <strong style={{ color: "var(--cw-text-primary)" }}>
                    熟客转介绍 / 高优急单？
                  </strong>{" "}
                  无需多轮对话，直接附一句话诉求与联系方式直呈主理人：
                </div>
                <button
                  type="button"
                  className={
                    isVipCardActive
                      ? "bc-wedge-btn-secondary"
                      : "bc-wedge-btn-primary"
                  }
                  data-testid="public-intake-vip-fasttrack-btn"
                  onClick={() => {
                    setSubmitError(null);
                    setContactOpenMode((prev) =>
                      prev === "vip_fast_track" ? "closed" : "vip_fast_track",
                    );
                    window.requestAnimationFrame(() => {
                      vipScopeInputRef.current?.focus();
                    });
                  }}
                >
                  <Zap size={14} />
                  <span>
                    {isVipCardActive
                      ? "收起 VIP 绿色直通卡"
                      : "⚡ VIP / 急单绿色直通：跳过问答，一句话附需求直约主理人"}
                  </span>
                </button>
              </div>
            ) : null}

            {/* 2. Consultative Conversation Stream */}
            <section
              className="bc-public-intake-desk bc-no-print"
              aria-label="AI 商务顾问对话流"
            >
              <div
                className="bc-public-intake-stream"
                role="log"
                aria-live="polite"
              >
                {messages.length === 0 ||
                messages[0]?.sender_role !== "assistant" ? (
                  <div className="bc-public-intake-msg is-assistant">
                    <div
                      className="bc-public-intake-msg-avatar"
                      aria-hidden="true"
                    >
                      {effectiveLanding.assistant.avatar_emoji || "⚡"}
                    </div>
                    <div>
                      <div className="bc-public-intake-sender-label">
                        {effectiveLanding.assistant.display_name} · 受{" "}
                        {effectiveLanding.host.display_name} 委托接洽
                      </div>
                      <div className="bc-public-intake-bubble">
                        {effectiveLanding.public_welcome}
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* 3 Icebreaker Capsules: Pre-fill into Composer & Focus so buyer can edit numbers */}
                {messages.length === 0 && !submitted ? (
                  <div className="bc-public-intake-quick-wrap">
                    <div className="bc-public-intake-quick-label">
                      点选下方快捷破冰带入输入框（可修改具体预算或周期后再发送）：
                    </div>
                    <div className="bc-public-intake-quick-list">
                      {effectiveLanding.quick_prompts.map((promptText, idx) => (
                        <button
                          key={`${String(idx)}-${promptText}`}
                          type="button"
                          className="bc-public-intake-quick-pill"
                          disabled={sendingTurn}
                          data-testid={`public-intake-quick-prompt-${String(idx)}`}
                          onClick={() => prefillComposerAndFocus(promptText)}
                        >
                          {promptText}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {messages.map((msg) => {
                  const isGuest = msg.sender_role === "guest";
                  const timeLabel = formatShortTime(msg.created_at);
                  return (
                    <div
                      key={msg.message_id}
                      className={`bc-public-intake-msg ${isGuest ? "is-guest" : "is-assistant"}`}
                    >
                      <div
                        className="bc-public-intake-msg-avatar"
                        aria-hidden="true"
                      >
                        {isGuest
                          ? "👤"
                          : effectiveLanding.assistant.avatar_emoji || "⚡"}
                      </div>
                      <div>
                        <div
                          className="bc-public-intake-sender-label"
                          style={{ textAlign: isGuest ? "right" : "left" }}
                        >
                          {isGuest
                            ? msg.sender_name || "您"
                            : msg.sender_name ||
                              effectiveLanding.assistant.display_name}
                          {timeLabel ? ` · ${timeLabel}` : ""}
                        </div>
                        <div className="bc-public-intake-bubble">{msg.body}</div>
                      </div>
                    </div>
                  );
                })}

                {sendingTurn ? (
                  <div className="bc-public-intake-msg is-assistant">
                    <div
                      className="bc-public-intake-msg-avatar"
                      aria-hidden="true"
                    >
                      {effectiveLanding.assistant.avatar_emoji || "⚡"}
                    </div>
                    <div
                      className="bc-public-intake-bubble"
                      style={{ color: "var(--cw-text-muted)" }}
                    >
                      正在梳理合作要素并匹配服务路径…
                    </div>
                  </div>
                ) : null}

                <div ref={streamEndRef} />
              </div>

              {!submitted ? (
                <div className="bc-public-intake-turn-hint">
                  <span>
                    {intakePhase === "ready_to_submit"
                      ? "✨ 关键合作要素已齐备，请在下方留下联系方式生成立项摘要回执"
                      : intakePhase === "polite_closed"
                        ? "感谢您的详细说明；如预算规划或排期有所调整，可直接在下方补充更新，或留下联系方式备档"
                        : followupRemaining > 0
                          ? `温和提示：最多再对齐 ${String(followupRemaining)} 轮关键合作要素，随时可切直接留资`
                          : "您可继续补充说明，或直接留下联系方式转交主理人"}
                  </span>

                  {!showContactCard ? (
                    <button
                      type="button"
                      className="bc-public-intake-direct-contact-link"
                      data-testid="public-intake-open-contact-btn"
                      onClick={() => setContactOpenMode("consultative")}
                    >
                      直接留下联系方式转交主理人
                    </button>
                  ) : null}
                </div>
              ) : !postSubmitFollowupOpen ? (
                <div className="bc-public-intake-turn-hint">
                  <span>立项摘要已递交；如后续有预算调整或新需求补充，可随时追加留言。</span>
                  <button
                    type="button"
                    className="bc-public-intake-direct-contact-link"
                    data-testid="public-intake-reopen-chat-btn"
                    onClick={() => {
                      setPostSubmitFollowupOpen(true);
                      window.requestAnimationFrame(() => {
                        chatInputRef.current?.focus();
                      });
                    }}
                  >
                    <MessageSquarePlus
                      size={12}
                      style={{
                        display: "inline",
                        verticalAlign: "text-bottom",
                        marginRight: 4,
                      }}
                    />
                    继续补充预算或需求
                  </button>
                </div>
              ) : null}

              {turnError ? (
                <div
                  role="alert"
                  style={{
                    padding: "8px 16px",
                    fontSize: 12,
                    color: "var(--cw-accent-rose-fg)",
                    background: "var(--cw-accent-rose-bg)",
                    borderTop: "1px solid var(--cw-accent-rose-border)",
                  }}
                >
                  {turnError}
                </div>
              ) : null}

              {showComposer ? (
                <form
                  className="bc-public-intake-composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSendGuestTurn(draftText);
                  }}
                >
                  <textarea
                    ref={chatInputRef}
                    className="bc-public-intake-input"
                    data-testid="public-intake-chat-input"
                    rows={2}
                    value={draftText}
                    disabled={sendingTurn || submittingContact || resumingSession}
                    placeholder={
                      resumingSession
                        ? "正在同步恢复您的历史沟通记录…"
                        : intakePhase === "polite_closed" || postSubmitFollowupOpen
                          ? "补充更新后的项目预算区间、排期或调整后的合作范围（按 Enter 发送）…"
                          : "简述您的项目目标、预算区间或期望周期（按 Enter 发送，Shift+Enter 换行）…"
                    }
                    aria-label="向 AI 商务顾问发送合作需求"
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        void handleSendGuestTurn(draftText);
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="bc-wedge-btn-primary"
                    data-testid="public-intake-send-btn"
                    disabled={
                      sendingTurn ||
                      submittingContact ||
                      resumingSession ||
                      !draftText.trim()
                    }
                    style={{ height: 42 }}
                  >
                    <Send size={14} />
                    <span>发送</span>
                  </button>
                </form>
              ) : null}
            </section>

            {/* 3. In-place Contact & VIP Fast-Track Submission Card */}
            {showContactCard ? (
              <section
                className="bc-public-intake-contact-card bc-no-print"
                data-testid="public-intake-contact-card"
                aria-label={
                  isVipCardActive
                    ? "VIP 急单绿色直通留资卡"
                    : "留资递交合作简报"
                }
              >
                <div className="bc-wedge-card-header">
                  <div>
                    <div
                      style={{
                        fontSize: 14.5,
                        fontWeight: 740,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      {isVipCardActive
                        ? `⚡ VIP / 急单绿色直通 · 一句话附需求直约「${effectiveLanding.host.display_name}」`
                        : `登记联系方式，生成《合作接洽立项摘要》直呈「${effectiveLanding.host.display_name}」`}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--cw-text-muted)",
                        marginTop: 2,
                      }}
                    >
                      仅递交主理人工作台直阅，不作公开展示或营销群发
                    </div>
                  </div>
                  <span className="bc-wedge-badge bc-wedge-badge--live">
                    <Sparkles size={12} />
                    <span>
                      {isVipCardActive ? "VIP 直通优先跟进" : "立项摘要已就绪"}
                    </span>
                  </span>
                </div>

                {/* VIP Fast-Track Project Scope & Budget Status */}
                {isVipCardActive ? (
                  <>
                    <div className="bc-public-intake-field">
                      <label
                        className="bc-public-intake-label"
                        htmlFor="bc-vip-scope-note-input"
                      >
                        项目核心诉求与期望交付目标 {messages.length === 0 ? "*" : ""}
                      </label>
                      <textarea
                        ref={vipScopeInputRef}
                        id="bc-vip-scope-note-input"
                        rows={3}
                        className="bc-intake-textarea"
                        data-testid="public-intake-vip-scope-input"
                        value={finalNote}
                        placeholder="请用一两句话概述需要解决的业务问题、期望交付形式或紧急节点…"
                        onChange={(e) => setFinalNote(e.target.value)}
                      />
                    </div>

                    <div className="bc-public-intake-contact-grid">
                      <fieldset
                        className="bc-public-intake-field"
                        style={{ border: "none", margin: 0, padding: 0 }}
                      >
                        <legend className="bc-public-intake-label">
                          当前预算状态
                        </legend>
                        <div
                          className="bc-public-intake-contact-tabs"
                          role="radiogroup"
                          aria-label="当前预算状态"
                        >
                          {(
                            [
                              {
                                key: "approved_band",
                                label: "已批预算区间",
                              },
                              {
                                key: "evaluating",
                                label: "立项评估中",
                              },
                            ] as const
                          ).map((opt) => (
                            <label
                              key={opt.key}
                              className={`bc-public-intake-contact-tab${vipBudgetState === opt.key ? " active" : ""}`}
                              data-testid={`public-intake-budget-state-${opt.key}`}
                            >
                              <input
                                type="radio"
                                name={`bc-vip-budget-state-${slug || "intake"}`}
                                className="bc-sr-only"
                                value={opt.key}
                                checked={vipBudgetState === opt.key}
                                onChange={() => setVipBudgetState(opt.key)}
                              />
                              <span>{opt.label}</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>

                      <div className="bc-public-intake-field">
                        <label
                          className="bc-public-intake-label"
                          htmlFor="bc-vip-budget-band-input"
                        >
                          预算区间 / 期望沟通时段（选填）
                        </label>
                        <input
                          id="bc-vip-budget-band-input"
                          type="text"
                          className="bc-public-intake-text-input"
                          data-testid="public-intake-preferred-window-input"
                          value={preferredContactWindow}
                          placeholder="如：已批专项预算 · 今日下午 3–6 点可通话"
                          onChange={(e) => {
                            setPreferredContactWindow(e.target.value);
                            setBudgetDetailNote(e.target.value);
                          }}
                        />
                      </div>
                    </div>
                  </>
                ) : null}

                {/* Split Two Columns: Guest Name (*) & Organization (Optional) */}
                <div className="bc-public-intake-contact-grid">
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-guest-display-name-input"
                    >
                      您的称呼 *
                    </label>
                    <input
                      id="bc-guest-display-name-input"
                      type="text"
                      required
                      aria-required="true"
                      className="bc-public-intake-text-input"
                      data-testid="public-intake-name-input"
                      value={guestDisplayName}
                      placeholder="如：陈明"
                      onChange={(e) => setGuestDisplayName(e.target.value)}
                    />
                  </div>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-guest-org-input"
                    >
                      公司 / 机构（选填）
                    </label>
                    <input
                      id="bc-guest-org-input"
                      type="text"
                      className="bc-public-intake-text-input"
                      data-testid="public-intake-org-input"
                      value={guestOrg}
                      placeholder="如：极光智造 · 产品负责人"
                      onChange={(e) => setGuestOrg(e.target.value)}
                    />
                  </div>
                </div>

                <div className="bc-public-intake-contact-grid">
                  <fieldset
                    className="bc-public-intake-field"
                    style={{ border: "none", margin: 0, padding: 0 }}
                  >
                    <legend className="bc-public-intake-label">
                      首选联系方式 *
                    </legend>
                    <div
                      className="bc-public-intake-contact-tabs"
                      role="radiogroup"
                      aria-label="联系方式类型"
                    >
                      {(
                        [
                          { kind: "wechat", label: "微信" },
                          { kind: "email", label: "邮箱" },
                          { kind: "phone", label: "手机" },
                        ] as const
                      ).map((opt) => (
                        <label
                          key={opt.kind}
                          className={`bc-public-intake-contact-tab${contactKind === opt.kind ? " active" : ""}`}
                          data-testid={`public-intake-contact-kind-${opt.kind}`}
                        >
                          <input
                            type="radio"
                            name={`bc-guest-contact-kind-${slug || "intake"}`}
                            className="bc-sr-only"
                            value={opt.kind}
                            checked={contactKind === opt.kind}
                            onChange={() => {
                              setContactKind(opt.kind);
                              setSubmitError(null);
                            }}
                          />
                          <span>{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-guest-contact-val-input"
                    >
                      {contactKind === "wechat"
                        ? "微信号"
                        : contactKind === "email"
                          ? "商务邮箱"
                          : "手机号码"}{" "}
                      *
                    </label>
                    <input
                      id="bc-guest-contact-val-input"
                      type={contactKind === "email" ? "email" : "text"}
                      required
                      aria-required="true"
                      className="bc-public-intake-text-input"
                      data-testid="public-intake-contact-value-input"
                      value={contactValue}
                      placeholder={contactPlaceholder}
                      onChange={(e) => setContactValue(e.target.value)}
                    />
                  </div>
                </div>

                {!isVipCardActive ? (
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-guest-final-note-input"
                    >
                      期望沟通时段 / 补充说明（选填）
                    </label>
                    <input
                      id="bc-guest-final-note-input"
                      type="text"
                      className="bc-public-intake-text-input"
                      value={finalNote}
                      placeholder="例如：方便工作日 15:00 后加微或预约 15 分钟通话"
                      onChange={(e) => {
                        setFinalNote(e.target.value);
                        setPreferredContactWindow(e.target.value);
                      }}
                    />
                  </div>
                ) : null}

                {/* V53 Non-default Informed Consent Checkbox for PII-Scrubbed Peer Referral */}
                <label
                  className="bc-public-intake-consent-row"
                  data-testid="public-intake-overflow-consent-label"
                >
                  <input
                    type="checkbox"
                    data-testid="public-intake-overflow-consent-checkbox"
                    checked={allowPeerOverflowReferral}
                    onChange={(e) =>
                      setAllowPeerOverflowReferral(e.target.checked)
                    }
                  />
                  <span>
                    若主理人当前档期已满或预算区间不匹配，同意将需求脱敏后转荐平台认证同行（自动剥离姓名、公司及联系方式）
                  </span>
                </label>

                {submitError ? (
                  <div
                    role="alert"
                    style={{
                      fontSize: 12,
                      fontWeight: 620,
                      color: "var(--cw-accent-rose-fg)",
                    }}
                  >
                    {submitError}
                  </div>
                ) : null}

                <div
                  className="bc-wedge-actions-row"
                  style={{ justifyContent: "space-between" }}
                >
                  <span style={{ fontSize: 11.5, color: "var(--cw-text-muted)" }}>
                    提交即生成双方可留存的《合作接洽立项摘要》与唯一回执编号
                  </span>
                  <button
                    type="button"
                    className="bc-wedge-btn-primary"
                    data-testid="public-intake-submit-btn"
                    disabled={submittingContact || sendingTurn}
                    onClick={() => void handleSubmitContact()}
                  >
                    <span>
                      {submittingContact
                        ? "正在生成立项摘要回执…"
                        : isVipCardActive
                          ? "⚡ 直呈主理人并生成立项回执 →"
                          : "递交合作简报 →"}
                    </span>
                  </button>
                </div>
              </section>
            ) : null}

            {/* 4. High-Value Buyer Deal Brief Receipt + Live Proposal Link + Restrained PLG Footer */}
            {submitted && receipt ? (
              <section
                className="bc-public-intake-plg-card"
                data-testid="public-intake-plg-card"
                role="status"
                aria-live="polite"
                aria-label="合作接洽立项摘要回执"
              >
                <div className="bc-public-intake-receipt-half">
                  <div
                    ref={receiptHeadingRef}
                    tabIndex={-1}
                    className="bc-public-intake-receipt-title"
                    style={{ outline: "none" }}
                  >
                    ✅ 《合作接洽立项摘要 & 建议推进路径》（回执号 #
                    {normalizedReceiptCode}）已递交至「
                    {receipt.host_display_name ||
                      effectiveLanding.host.display_name}
                    」工作台
                  </div>
                  <div className="bc-public-intake-receipt-sub">
                    <CheckCircle2
                      size={13}
                      style={{
                        display: "inline",
                        verticalAlign: "text-bottom",
                        marginRight: 5,
                      }}
                    />
                    以下为您本次接洽的立项纪要副本（当前链接已绑定本次会话，重新打开本页可随时恢复回执）；主理人出具正式方案后，本页亦支持一键直达免登录合作空间。
                  </div>

                  {effectiveBuyerBrief ? (
                    <div data-testid="public-intake-buyer-brief">
                      <div className="bc-public-intake-brief-grid">
                        <div className="bc-public-intake-brief-cell">
                          <span className="bc-public-accept-receipt-key">
                            匹配服务方向
                          </span>
                          <span className="bc-public-accept-receipt-val">
                            {effectiveBuyerBrief.matched_service_title}
                          </span>
                        </div>
                        <div className="bc-public-intake-brief-cell">
                          <span className="bc-public-accept-receipt-key">
                            主理人响应承诺
                          </span>
                          <span className="bc-public-accept-receipt-val">
                            {effectiveBuyerBrief.response_sla_label}
                          </span>
                        </div>
                        <div
                          className="bc-public-intake-brief-cell"
                          style={{ gridColumn: "1 / -1" }}
                        >
                          <span className="bc-public-accept-receipt-key">
                            已登记核心诉求摘要
                          </span>
                          <span className="bc-public-accept-receipt-val">
                            {effectiveBuyerBrief.captured_scope}
                          </span>
                        </div>
                        <div
                          className="bc-public-intake-brief-cell"
                          style={{ gridColumn: "1 / -1" }}
                        >
                          <span className="bc-public-accept-receipt-key">
                            预算与时间窗口
                          </span>
                          <span className="bc-public-accept-receipt-val">
                            {effectiveBuyerBrief.stated_budget_and_timeline}
                          </span>
                        </div>
                        <div
                          className="bc-public-intake-brief-cell"
                          style={{ gridColumn: "1 / -1" }}
                        >
                          <span className="bc-public-accept-receipt-key">
                            建议推进路径
                          </span>
                          <ol className="bc-public-intake-next-steps">
                            {effectiveBuyerBrief.recommended_next_steps.map(
                              (stepText, idx) => (
                                <li key={`${String(idx)}-${stepText}`}>
                                  {stepText}
                                </li>
                              ),
                            )}
                          </ol>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {/* Live Ready Proposal Direct Jump Box (`/?intake=` -> `/?deal=` / `/?accept=`) */}
                  {readyAcceptanceHref ? (
                    <div
                      className="bc-public-intake-proposal-ready-box"
                      data-testid="public-intake-proposal-ready-banner"
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 13,
                          fontWeight: 700,
                          color: "var(--cw-text-primary)",
                        }}
                      >
                        <FileCheck2
                          size={17}
                          style={{ color: "var(--cw-accent-emerald-fg)" }}
                        />
                        <span>
                          主理人已为您出具正式合作方案（版本 v
                          {String(readyProposalRevision)}），可进入客户专属合作空间选配与签批
                        </span>
                      </div>
                      <a
                        className="bc-wedge-btn-primary"
                        data-testid="public-intake-open-acceptance-btn"
                        href={readyAcceptanceHref}
                      >
                        <span>
                          📄 主理人已出具合作方案 v{String(readyProposalRevision)} ·
                          进入免登录合作空间审阅签批 →
                        </span>
                      </a>
                    </div>
                  ) : null}

                  <div
                    className="bc-wedge-actions-row bc-no-print"
                    style={{ marginTop: 6, justifyContent: "space-between" }}
                  >
                    <button
                      type="button"
                      className="bc-wedge-btn-secondary"
                      data-testid="public-intake-copy-brief-btn"
                      onClick={() => void handleCopyBuyerBrief()}
                    >
                      {copiedBriefState === "copied" ? (
                        <Check size={13} />
                      ) : (
                        <Copy size={13} />
                      )}
                      <span>
                        {copiedBriefState === "copied"
                          ? "已复制立项摘要纪要"
                          : copiedBriefState === "failed"
                            ? "复制受限，请手动选中上方摘要保存"
                            : "📋 复制立项摘要纪要留档"}
                      </span>
                    </button>

                    {!previewMode && !readyAcceptanceHref ? (
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost"
                        data-testid="public-intake-refresh-receipt-btn"
                        disabled={pollingReceipt}
                        onClick={() => void handleManualRefreshReceipt()}
                      >
                        <RefreshCw size={13} />
                        <span>
                          {pollingReceipt
                            ? "正在同步方案状态…"
                            : "刷新主理人出单进度"}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Restrained Professional PLG Attribution Bar */}
                <div className="bc-public-intake-plg-half bc-no-print">
                  <div className="bc-public-intake-plg-title">
                    ⚡ 本顾问式商务接洽席由 BotCamp 智能体工作台提供支持
                  </div>
                  <p className="bc-public-intake-plg-copy">
                    需要为自己的工作室或咨询业务配置免登录 AI
                    商务接洽外链、结构化报价编译与 SHA-256 客户合作空间？
                  </p>
                  <div className="bc-wedge-actions-row">
                    {previewMode ? (
                      <button
                        type="button"
                        className="bc-wedge-btn-secondary"
                        data-testid="public-intake-plg-cta-btn"
                        onClick={() =>
                          setPreviewPlgNotice(
                            `真实访客点击后将跳转至 ${plgTargetHref}（携带您的推荐归因 ref=${referralSlug}）`,
                          )
                        }
                      >
                        <span>创建我的 AI 门神与方案工作台 →</span>
                      </button>
                    ) : (
                      <a
                        className="bc-wedge-btn-secondary"
                        data-testid="public-intake-plg-cta-btn"
                        href={plgTargetHref}
                      >
                        <span>创建我的 AI 门神与方案工作台</span>
                        <ArrowRight size={14} />
                      </a>
                    )}
                  </div>
                  {previewPlgNotice ? (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--cw-accent-emerald-fg)",
                        fontWeight: 600,
                      }}
                    >
                      {previewPlgNotice}
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
