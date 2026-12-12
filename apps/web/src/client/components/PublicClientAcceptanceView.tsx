import { formatCommercialDuration } from "@botcamp/contracts";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  Download,
  FileCheck2,
  FilePenLine,
  FilePlus2,
  FolderTree,
  Layers,
  Lock,
  Moon,
  PackageCheck,
  Printer,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sun,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiHttpError, platformApi } from "../api.js";
import type {
  ClientAcceptanceArtifactSnapshot,
  ClientAcceptanceHistoryEntry,
  ClientAcceptanceReceiptState,
  CommercialChangeOrderReasonKind,
  CommercialChangeOrderSettlementPolicy,
  CommercialChangeOrderStatus,
  CommercialDealMilestoneView,
  CommercialEscrowAssetView,
  CommercialProposalTierOption,
  DealMilestoneDeliveryStatus,
  DealMilestonePaymentChannel,
  DealMilestonePaymentStatus,
  EscrowUnlockPolicy,
  PublicClientAcceptanceLandingView,
} from "../types.js";
import { avatarGradient, formatShortTime } from "../utils.js";
import { MarkdownBody } from "./MarkdownBody.js";

export interface PublicClientAcceptanceViewProps {
  readonly token: string;
}

interface HamiltonMilestoneShare {
  readonly stageIndex: number;
  readonly stageCode: string;
  readonly pct: number;
  readonly amountMinor: number;
}

const ACCEPT_THEME_STORAGE_KEY = "bc_guest_accept_theme";

async function copyToClipboardWithFallback(value: string): Promise<boolean> {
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
    // Fall back to temporary textarea copy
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

function formatTimezoneOffsetTag(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absMins = Math.abs(offsetMinutes);
  const hours = Math.floor(absMins / 60);
  const mins = absMins % 60;
  return mins === 0
    ? `UTC${sign}${String(hours)}`
    : `UTC${sign}${String(hours)}:${String(mins).padStart(2, "0")}`;
}

function formatExactDateTimeWithTz(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss} (${formatTimezoneOffsetTag(d)})`;
}

function formatMoneyMinor(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (typeof minor !== "number" || !Number.isFinite(minor) || minor < 0) {
    return null;
  }
  if (minor === 0) {
    const zeroCode = (currency || "CNY").trim().toUpperCase();
    const zeroSym =
      zeroCode === "CNY" || zeroCode === "RMB"
        ? "¥"
        : zeroCode === "USD"
          ? "$"
          : zeroCode === "EUR"
            ? "€"
            : zeroCode === "GBP"
              ? "£"
              : `${zeroCode} `;
    return `${zeroSym}0`;
  }
  const code = (currency || "CNY").trim().toUpperCase();
  const symbol =
    code === "CNY" || code === "RMB"
      ? "¥"
      : code === "USD"
        ? "$"
        : code === "EUR"
          ? "€"
          : code === "GBP"
            ? "£"
            : `${code} `;
  const major = minor / 100;
  const hasCents = minor % 100 !== 0;
  const formatted = major.toLocaleString("zh-CN", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${symbol}${formatted}`;
}

function formatPositiveMoneyMinor(
  minor: number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (typeof minor !== "number" || !Number.isFinite(minor) || minor <= 0) {
    return null;
  }
  return formatMoneyMinor(minor, currency);
}

function formatSignedDeltaMoneyMinor(
  deltaMinor: number,
  currency: string | null | undefined,
): string {
  const sign = deltaMinor >= 0 ? "+" : "-";
  const absFormatted =
    formatMoneyMinor(Math.abs(deltaMinor), currency) ?? String(deltaMinor);
  return `${sign}${absFormatted}`;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Pure integer Hamilton Largest-Remainder Method matching backend `platform-store.ts`.
 * Guarantees exact minor-unit conservation (`SUM(amountMinor) === totalMinor`) with zero float drift.
 */
function computeHamiltonMilestoneSplits(
  totalMinor: number,
  rawSplitsPct: readonly number[] | null | undefined,
): readonly HamiltonMilestoneShare[] {
  const validPcts = (rawSplitsPct ?? []).filter(
    (p) => typeof p === "number" && Number.isFinite(p) && p > 0,
  );
  const splits = validPcts.length > 0 ? validPcts : [50, 50];
  const pctSum = splits.reduce((acc, p) => acc + p, 0) || 100;

  const totalBig = BigInt(Math.round(totalMinor));
  const sumBig = BigInt(pctSum);
  const floors: number[] = [];
  const remainders: { readonly index: number; readonly rem: number }[] = [];
  let floorSum = 0;

  for (let i = 0; i < splits.length; i += 1) {
    const pct = splits[i] ?? 0;
    const exactNumerBig = totalBig * BigInt(pct);
    const fl = Number(exactNumerBig / sumBig);
    const rem = Number(exactNumerBig % sumBig);
    floors.push(fl);
    floorSum += fl;
    remainders.push({ index: i, rem });
  }

  let remainderUnits = Math.max(0, totalMinor - floorSum);
  remainders.sort((a, b) =>
    b.rem !== a.rem ? b.rem - a.rem : a.index - b.index,
  );

  const bonusByIndex = new Map<number, number>();
  let cursor = 0;
  while (remainderUnits > 0 && remainders.length > 0) {
    const entry = remainders[cursor % remainders.length];
    if (entry) {
      bonusByIndex.set(entry.index, (bonusByIndex.get(entry.index) ?? 0) + 1);
    }
    remainderUnits -= 1;
    cursor += 1;
  }

  return splits.map((pct, idx) => ({
    stageIndex: idx + 1,
    stageCode: `M${String(idx + 1)}`,
    pct,
    amountMinor: (floors[idx] ?? 0) + (bonusByIndex.get(idx) ?? 0),
  }));
}

function formatStateBadgeText(
  state: ClientAcceptanceReceiptState,
  currentRevision: number,
): string {
  switch (state) {
    case "accepted_current":
      return "✅ 主合同已签字锁定";
    case "revision_requested":
      return "📝 已提交修改意见待修订";
    case "stale_version":
      return `⚠️ 方案已更新至 v${String(currentRevision)}，旧签批已归档，请核对新版重签`;
    case "awaiting_client":
    default:
      return "待客户选配与核对签批";
  }
}

function formatChangeOrderReasonZh(kind: CommercialChangeOrderReasonKind): string {
  switch (kind) {
    case "exceeded_free_revisions":
      return "超额修订增补";
    case "schedule_expedite":
      return "加急排期增补";
    case "spec_reduction":
      return "范围核减调整";
    case "scope_addition":
    default:
      return "新增交付范围";
  }
}

function formatChangeOrderSettlementZh(
  policy: CommercialChangeOrderSettlementPolicy,
): string {
  switch (policy) {
    case "upfront_100pct":
      return "签署即付 100%";
    case "split_50_50":
      return "50% 启动 / 50% 验收";
    case "append_to_final_milestone":
    default:
      return "并入尾款里程碑结算";
  }
}

function formatChangeOrderStatusMeta(
  status: CommercialChangeOrderStatus,
  receiptCode: string | null,
): { readonly label: string; readonly className: string } {
  switch (status) {
    case "accepted_locked":
      return {
        label: receiptCode
          ? `✅ 已签署生效 (#${receiptCode.replace(/^#+/u, "")})`
          : "✅ 已签署生效",
        className: "bc-wedge-badge bc-wedge-badge--live",
      };
    case "declined":
      return {
        label: "已暂不增补（主合同保持有效）",
        className: "bc-wedge-badge",
      };
    case "revoked":
      return {
        label: "主理人已撤回",
        className: "bc-wedge-badge",
      };
    case "awaiting_client":
    case "draft":
    default:
      return {
        label: "⏳ 待您确认增补",
        className: "bc-wedge-criterion-pill is-unknown",
      };
  }
}

function formatMilestoneDeliveryMeta(
  status: DealMilestoneDeliveryStatus,
  receiptCode: string | null,
): { readonly label: string; readonly className: string } {
  switch (status) {
    case "client_accepted":
      return {
        label: receiptCode
          ? `✅ 已确认阶段验收 (#${receiptCode.replace(/^#+/u, "")})`
          : "✅ 已确认阶段验收",
        className: "bc-wedge-badge bc-wedge-badge--live",
      };
    case "preview_submitted":
      return {
        label: "📦 阶段成果已提报 · 待您验收",
        className: "bc-wedge-criterion-pill is-unknown",
      };
    case "in_progress":
      return {
        label: "🔨 交付执行中",
        className: "bc-wedge-badge bc-wedge-badge--external",
      };
    case "pending":
    default:
      return {
        label: "待按排期启动",
        className: "bc-wedge-badge",
      };
  }
}

function formatMilestonePaymentMeta(
  status: DealMilestonePaymentStatus,
): { readonly label: string; readonly className: string } {
  switch (status) {
    case "paid_verified":
      return {
        label: "💰 主理人已核销到账",
        className: "bc-wedge-badge bc-wedge-badge--live",
      };
    case "client_proof_submitted":
      return {
        label: "🧾 凭证已提交 · 待主理人核销入账",
        className: "bc-wedge-criterion-pill is-unknown",
      };
    case "unpaid":
    default:
      return {
        label: "待付款",
        className: "bc-wedge-badge",
      };
  }
}

function formatEscrowPolicyZh(policy: EscrowUnlockPolicy): string {
  switch (policy) {
    case "after_linked_milestone_paid":
      return "关联阶段款核销后解锁";
    case "on_final_acceptance":
      return "终验签收后自动解锁";
    case "manual_host_release":
      return "主理人核验放行解锁";
    case "after_100pct_payment":
    default:
      return "合同 100% 全款核销后自动解锁";
  }
}

function formatArtifactAsMarkdown(
  artifact: ClientAcceptanceArtifactSnapshot,
): string {
  const lang = (artifact.language || "").trim().toLowerCase();
  const isMarkdownOrPlain =
    !lang ||
    lang === "markdown" ||
    lang === "md" ||
    lang === "text" ||
    lang === "txt" ||
    /\.(?:md|markdown|txt)$/iu.test(artifact.filename);
  if (isMarkdownOrPlain) {
    return artifact.content;
  }
  return `\`\`\`${lang}\n${artifact.content}\n\`\`\``;
}

function normalizeReceiptCode(
  code: string | null | undefined,
  fallbackId: string,
): string {
  const raw = (code ?? "").trim();
  if (raw) {
    return raw.replace(/^#+/u, "");
  }
  return `CA-${fallbackId.replace(/[^a-zA-Z0-9]/gu, "").slice(-8).toUpperCase() || "VERIFIED"}`;
}

function buildFormalReceiptVoucherText(params: {
  readonly title: string;
  readonly hostName: string;
  readonly hostHandle: string;
  readonly baseLockedAmountLabel: string | null;
  readonly effectiveContractTotalLabel: string | null;
  readonly selectedTierName: string | null;
  readonly kickoffNote: string;
  readonly receipt: ClientAcceptanceHistoryEntry;
}): string {
  const code = normalizeReceiptCode(
    params.receipt.receipt_code,
    params.receipt.event_id,
  );
  const actionLabel =
    params.receipt.kind === "accepted"
      ? "已签署确认本版范围与报价"
      : "已提交修订意见待更新";
  const signerLine = params.receipt.signer_org.trim()
    ? `${params.receipt.signer_name}（${params.receipt.signer_org.trim()}）`
    : params.receipt.signer_name;

  const lines = [
    `【BotCamp 方案防篡改签批回执凭证 #${code}】`,
    `方案名称：${params.title}`,
    `交付主理人：${params.hostName} (@${params.hostHandle})`,
    `签批结论：${actionLabel}`,
    `锁定版本：v${String(params.receipt.revision)}`,
  ];
  if (params.selectedTierName) {
    lines.push(`选定档位：${params.selectedTierName}`);
  }
  if (params.baseLockedAmountLabel) {
    lines.push(`主合同锁定报价额：${params.baseLockedAmountLabel}`);
  }
  if (
    params.effectiveContractTotalLabel &&
    params.effectiveContractTotalLabel !== params.baseLockedAmountLabel
  ) {
    lines.push(
      `当前含已签增补单有效合同总额：${params.effectiveContractTotalLabel}`,
    );
  }
  lines.push(
    `正文 SHA-256 指纹：${params.receipt.content_sha256}`,
    `签署代表：${signerLine} · ${params.receipt.signer_contact}`,
    `签署时间：${formatExactDateTimeWithTz(params.receipt.created_at)}`,
  );
  if (params.receipt.note.trim()) {
    lines.push(`签署备注：${params.receipt.note.trim()}`);
  }
  if (params.kickoffNote.trim() && params.receipt.kind === "accepted") {
    lines.push(`下一步启动指引：${params.kickoffNote.trim()}`);
  }
  lines.push("校验说明：正文后续若改动任何字节，本版 SHA-256 指纹将自动变更并归档重签。");
  return lines.join("\n");
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isFreeRevisionCapError(err: ApiHttpError): boolean {
  const msg = err.message || "";
  return /free_revision_cap_exceeded|revision[_\s-]*cap|revision[_\s-]*limit|免费修订|免费微调|免费修改|修订轮次|修改次数|增补单|change\s*order/iu.test(
    msg,
  );
}

export function PublicClientAcceptanceView({
  token,
}: PublicClientAcceptanceViewProps) {
  const requestEpochRef = useRef<number>(0);
  const copyTimerRef = useRef<number | null>(null);
  const receiptHeadingRef = useRef<HTMLDivElement | null>(null);
  const staleBannerRef = useRef<HTMLDivElement | null>(null);
  const artifactTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const isSignerDirtyRef = useRef<boolean>(false);

  const [standaloneTheme, setStandaloneTheme] = useState<"daylight" | "night">(
    () => {
      if (typeof document === "undefined") return "daylight";
      const current = document.documentElement.getAttribute("data-theme");
      if (current === "night" || current === "dark") return "night";
      if (current === "daylight" || current === "light") return "daylight";
      try {
        const stored = window.sessionStorage.getItem(ACCEPT_THEME_STORAGE_KEY);
        if (stored === "night" || stored === "daylight") return stored;
      } catch {
        // Ignore restricted sessionStorage
      }
      return "daylight";
    },
  );

  const [landing, setLanding] =
    useState<PublicClientAcceptanceLandingView | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<{
    readonly status: number | null;
    readonly message: string;
  } | null>(null);

  const [shaExpanded, setShaExpanded] = useState<boolean>(false);
  const [selectedArtifactIdx, setSelectedArtifactIdx] = useState<number>(0);
  const [decisionMode, setDecisionMode] = useState<
    "accept_scope" | "request_revision"
  >("accept_scope");

  // V53 Tiered CPQ state
  const [selectedTierId, setSelectedTierId] = useState<string | null>(null);
  const [selectedAddonIds, setSelectedAddonIds] = useState<readonly string[]>(
    [],
  );

  const [signerName, setSignerName] = useState<string>("");
  const [signerOrg, setSignerOrg] = useState<string>("");
  const [signerContact, setSignerContact] = useState<string>("");
  const [maskedContactHint, setMaskedContactHint] = useState<string>("");
  const [refreshingFulfillment, setRefreshingFulfillment] =
    useState<boolean>(false);
  const [note, setNote] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [revisionCapAlert, setRevisionCapAlert] = useState<string | null>(null);
  const [staleConflictNotice, setStaleConflictNotice] = useState<string | null>(
    null,
  );
  const [staleRefreshBlocked, setStaleRefreshBlocked] =
    useState<boolean>(false);
  const [requiresConflictReviewAck, setRequiresConflictReviewAck] =
    useState<boolean>(false);
  const [conflictAckChecked, setConflictAckChecked] = useState<boolean>(false);
  const [retryingRefresh, setRetryingRefresh] = useState<boolean>(false);
  const [manualDecisionReopen, setManualDecisionReopen] =
    useState<boolean>(false);
  const [freshSubmitCount, setFreshSubmitCount] = useState<number>(0);

  // V53 Post-signature Change Orders, Milestones & Escrow Vault state
  const [coNotesById, setCoNotesById] = useState<
    Readonly<Record<string, string>>
  >({});
  const [busyCoId, setBusyCoId] = useState<string | null>(null);
  const [coErrorById, setCoErrorById] = useState<
    Readonly<Record<string, string>>
  >({});

  const [msChannelById, setMsChannelById] = useState<
    Readonly<Record<string, DealMilestonePaymentChannel>>
  >({});
  const [msRefById, setMsRefById] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [busyMilestoneId, setBusyMilestoneId] = useState<string | null>(null);
  const [msErrorById, setMsErrorById] = useState<
    Readonly<Record<string, string>>
  >({});

  const [downloadingAssetId, setDownloadingAssetId] = useState<string | null>(
    null,
  );
  const [escrowErrorById, setEscrowErrorById] = useState<
    Readonly<Record<string, string>>
  >({});

  const [copiedTarget, setCopiedTarget] = useState<
    "sha" | "content" | "receipt" | null
  >(null);
  const [copyFailedTarget, setCopyFailedTarget] = useState<
    "sha" | "content" | "receipt" | null
  >(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.setAttribute("data-theme", standaloneTheme);
    try {
      window.sessionStorage.setItem(ACCEPT_THEME_STORAGE_KEY, standaloneTheme);
    } catch {
      // Ignore
    }
  }, [standaloneTheme]);

  const hydrateInteractiveSelections = (
    res: PublicClientAcceptanceLandingView,
    preserveDirtySigner: boolean,
  ): void => {
    // 1. Auto-prefill signer identity from prefilled_signer or latest_receipt (never inject masked '*' as live contact data)
    if (!preserveDirtySigner || !isSignerDirtyRef.current) {
      const preName =
        res.prefilled_signer?.signer_name?.trim() ||
        res.latest_receipt?.signer_name?.trim() ||
        "";
      const preOrg =
        res.prefilled_signer?.signer_org?.trim() ||
        res.latest_receipt?.signer_org?.trim() ||
        "";
      const rawContactCandidate =
        res.prefilled_signer?.signer_contact_hint?.trim() ||
        res.latest_receipt?.signer_contact?.trim() ||
        "";
      setSignerName(preName);
      setSignerOrg(preOrg);
      if (rawContactCandidate.includes("*")) {
        setMaskedContactHint(rawContactCandidate);
        setSignerContact("");
      } else {
        setMaskedContactHint("");
        setSignerContact(rawContactCandidate);
      }
    }

    // 2. Initialize Good / Better / Best Tier & Add-ons selection
    const tiers = res.tiers ?? [];
    if (res.pricing_mode === "tiered_gbb" && tiers.length > 0) {
      const receiptTierId = res.latest_receipt?.selected_tier_id ?? null;
      const defaultId = res.default_tier_id ?? null;
      const recommendedId = tiers.find((t) => t.is_recommended)?.tier_id ?? null;
      const validIds = new Set(tiers.map((t) => t.tier_id));
      const chosenTier =
        receiptTierId && validIds.has(receiptTierId)
          ? receiptTierId
          : defaultId && validIds.has(defaultId)
            ? defaultId
            : recommendedId && validIds.has(recommendedId)
              ? recommendedId
              : (tiers[0]?.tier_id ?? null);
      setSelectedTierId(chosenTier);

      const addons = res.addons ?? [];
      const validAddonIds = new Set(addons.map((a) => a.addon_id));
      if (res.latest_receipt?.selected_addon_ids) {
        setSelectedAddonIds(
          res.latest_receipt.selected_addon_ids.filter((id) =>
            validAddonIds.has(id),
          ),
        );
      } else {
        setSelectedAddonIds(
          addons.filter((a) => a.default_selected).map((a) => a.addon_id),
        );
      }
    } else {
      setSelectedTierId(null);
      setSelectedAddonIds([]);
    }
  };

  useEffect(() => {
    requestEpochRef.current += 1;
    const reqEpoch = requestEpochRef.current;
    const cleanToken = token.trim();

    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }

    isSignerDirtyRef.current = false;
    setLanding(null);
    setLoadError(null);
    setShaExpanded(false);
    setSubmitError(null);
    setRevisionCapAlert(null);
    setStaleConflictNotice(null);
    setStaleRefreshBlocked(false);
    setRequiresConflictReviewAck(false);
    setConflictAckChecked(false);
    setRetryingRefresh(false);
    setManualDecisionReopen(false);
    setSelectedArtifactIdx(0);
    setDecisionMode("accept_scope");
    setSelectedTierId(null);
    setSelectedAddonIds([]);
    setSignerName("");
    setSignerOrg("");
    setSignerContact("");
    setMaskedContactHint("");
    setRefreshingFulfillment(false);
    setNote("");
    setCoNotesById({});
    setCoErrorById({});
    setBusyCoId(null);
    setMsChannelById({});
    setMsRefById({});
    setMsErrorById({});
    setBusyMilestoneId(null);
    setDownloadingAssetId(null);
    setEscrowErrorById({});
    setCopiedTarget(null);
    setCopyFailedTarget(null);
    setSubmitting(false);

    if (!cleanToken) {
      setLoading(false);
      setLoadError({
        status: 400,
        message: "请联系交付主理人获取最新的完整免登录合作空间链接。",
      });
      return;
    }

    setLoading(true);
    platformApi
      .getPublicClientAcceptance(cleanToken)
      .then((res) => {
        if (requestEpochRef.current !== reqEpoch) return;
        setLanding(res);
        hydrateInteractiveSelections(res, false);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (requestEpochRef.current !== reqEpoch) return;
        setLoading(false);
        const status = err instanceof ApiHttpError ? err.status : null;
        const message =
          status === 410
            ? "请联系交付主理人获取最新签批链接（当前旧链接已停用或已重新签发）。"
            : status === 404
              ? "请联系交付主理人核对并获取最新签批链接（未找到对应签批凭证）。"
              : err instanceof Error
                ? err.message
                : "加载方案内容失败，请稍后重试或联系交付主理人。";
        setLoadError({ status, message });
      });
  }, [token]);

  useEffect(() => {
    if (freshSubmitCount > 0) {
      receiptHeadingRef.current?.focus();
    }
  }, [freshSubmitCount]);

  useEffect(() => {
    if (staleConflictNotice) {
      staleBannerRef.current?.focus();
    }
  }, [staleConflictNotice]);

  const activeArtifact: ClientAcceptanceArtifactSnapshot | null = useMemo(() => {
    if (!landing || landing.artifacts.length === 0) return null;
    return (
      landing.artifacts[selectedArtifactIdx] ?? landing.artifacts[0] ?? null
    );
  }, [landing, selectedArtifactIdx]);

  const currentVersionReceipt: ClientAcceptanceHistoryEntry | null =
    landing?.latest_receipt &&
    landing.latest_receipt.is_current_version &&
    landing.latest_receipt.revision === landing.current_revision &&
    landing.latest_receipt.content_sha256 === landing.current_content_sha256
      ? landing.latest_receipt
      : null;

  const isTieredGbb = Boolean(
    landing?.pricing_mode === "tiered_gbb" &&
      landing.tiers &&
      landing.tiers.length > 0,
  );

  const activeTier: CommercialProposalTierOption | null = useMemo(() => {
    if (!isTieredGbb || !landing?.tiers || landing.tiers.length === 0) {
      return null;
    }
    return (
      landing.tiers.find((t) => t.tier_id === selectedTierId) ??
      landing.tiers.find((t) => t.is_recommended) ??
      landing.tiers[0] ??
      null
    );
  }, [isTieredGbb, landing?.tiers, selectedTierId]);

  const selectedAddons = useMemo(() => {
    if (!landing?.addons || landing.addons.length === 0) return [];
    const idSet = new Set(selectedAddonIds);
    return landing.addons.filter((a) => idSet.has(a.addon_id));
  }, [landing?.addons, selectedAddonIds]);

  const liveCpqTotalMinor: number | null = useMemo(() => {
    if (!landing) return null;
    if (isTieredGbb && activeTier) {
      const addonsMinor = selectedAddons.reduce(
        (sum, addon) => sum + addon.price_minor,
        0,
      );
      return activeTier.quoted_total_minor + addonsMinor;
    }
    return landing.quoted_total_minor ?? null;
  }, [landing, isTieredGbb, activeTier, selectedAddons]);

  const liveCpqDeliveryWeeks: number | null = useMemo(() => {
    if (!landing) return null;
    if (isTieredGbb && activeTier) {
      const addonsWeeks = selectedAddons.reduce(
        (sum, addon) => sum + addon.delta_delivery_weeks,
        0,
      );
      return activeTier.delivery_weeks + addonsWeeks;
    }
    return landing.delivery_weeks ?? null;
  }, [landing, isTieredGbb, activeTier, selectedAddons]);

  const liveHamiltonSplits: readonly HamiltonMilestoneShare[] = useMemo(() => {
    if (liveCpqTotalMinor === null || liveCpqTotalMinor <= 0) return [];
    const splitsPct =
      activeTier && activeTier.payment_splits_pct.length > 0
        ? activeTier.payment_splits_pct
        : landing?.payment_splits_pct && landing.payment_splits_pct.length > 0
          ? landing.payment_splits_pct
          : [50, 50];
    return computeHamiltonMilestoneSplits(liveCpqTotalMinor, splitsPct);
  }, [liveCpqTotalMinor, activeTier, landing?.payment_splits_pct]);

  const hasLockedBaseContract = Boolean(
    landing &&
      (landing.acceptance_state === "accepted_current" ||
        currentVersionReceipt?.kind === "accepted" ||
        Boolean(landing.prior_locked_receipt) ||
        (landing.change_orders && landing.change_orders.length > 0) ||
        (landing.milestones && landing.milestones.length > 0)),
  );

  const displayedHeadlineMinor: number | null = useMemo(() => {
    if (!landing) return null;
    if (
      hasLockedBaseContract &&
      typeof landing.effective_contract_total_minor === "number" &&
      landing.effective_contract_total_minor > 0
    ) {
      return landing.effective_contract_total_minor;
    }
    if (
      currentVersionReceipt?.kind === "accepted" &&
      typeof currentVersionReceipt.locked_total_minor === "number" &&
      currentVersionReceipt.locked_total_minor > 0
    ) {
      return currentVersionReceipt.locked_total_minor;
    }
    return liveCpqTotalMinor;
  }, [
    landing,
    hasLockedBaseContract,
    currentVersionReceipt,
    liveCpqTotalMinor,
  ]);

  const quotedAmountLabel = useMemo(
    () =>
      landing
        ? formatPositiveMoneyMinor(
            displayedHeadlineMinor,
            landing.quoted_currency,
          )
        : null,
    [landing, displayedHeadlineMinor],
  );

  const immutableBaseReceiptAmountLabel = useMemo(() => {
    if (!landing) return null;
    const baseMinor =
      typeof currentVersionReceipt?.locked_total_minor === "number" &&
      currentVersionReceipt.locked_total_minor > 0
        ? currentVersionReceipt.locked_total_minor
        : (landing.quoted_total_minor ?? null);
    return formatPositiveMoneyMinor(baseMinor, landing.quoted_currency);
  }, [landing, currentVersionReceipt?.locked_total_minor]);

  const immutableReceiptTierName = useMemo(() => {
    if (!landing?.tiers || landing.tiers.length === 0) return null;
    const lockedTierId = currentVersionReceipt?.selected_tier_id;
    if (!lockedTierId) return null;
    return (
      landing.tiers.find((t) => t.tier_id === lockedTierId)?.name ?? null
    );
  }, [landing?.tiers, currentVersionReceipt?.selected_tier_id]);

  // Live background sync & manual refresh for payment verification, Change Orders, and 402 Escrow unlocking
  const handleRefreshFulfillmentStatus = async (): Promise<void> => {
    const cleanToken = token.trim();
    if (!cleanToken || refreshingFulfillment) return;
    const reqEpoch = requestEpochRef.current;
    setRefreshingFulfillment(true);
    try {
      const fresh = await platformApi.getPublicClientAcceptance(cleanToken);
      if (requestEpochRef.current !== reqEpoch) return;
      setLanding((prev) =>
        prev
          ? {
              ...prev,
              ...(fresh.change_orders !== undefined
                ? { change_orders: fresh.change_orders }
                : {}),
              ...(fresh.milestones !== undefined
                ? { milestones: fresh.milestones }
                : {}),
              ...(fresh.escrow_assets !== undefined
                ? { escrow_assets: fresh.escrow_assets }
                : {}),
              ...(fresh.effective_contract_total_minor !== undefined
                ? {
                    effective_contract_total_minor:
                      fresh.effective_contract_total_minor,
                  }
                : {}),
              ...(fresh.paid_verified_total_minor !== undefined
                ? {
                    paid_verified_total_minor: fresh.paid_verified_total_minor,
                  }
                : {}),
              ...(fresh.post_lock_revisions_used !== undefined
                ? { post_lock_revisions_used: fresh.post_lock_revisions_used }
                : {}),
            }
          : fresh,
      );
    } catch {
      // Keep existing Deal Room snapshot on transient network hiccup
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setRefreshingFulfillment(false);
      }
    }
  };

  const needsFulfillmentPolling = Boolean(landing && hasLockedBaseContract);

  useEffect(() => {
    if (!needsFulfillmentPolling) return;
    const cleanToken = token.trim();
    if (!cleanToken) return;
    const reqEpoch = requestEpochRef.current;
    let cancelled = false;

    const pollQuietly = (): void => {
      if (
        cancelled ||
        submitting ||
        busyCoId !== null ||
        busyMilestoneId !== null ||
        (typeof document !== "undefined" &&
          document.visibilityState === "hidden")
      ) {
        return;
      }
      platformApi
        .getPublicClientAcceptance(cleanToken)
        .then((fresh) => {
          if (cancelled || requestEpochRef.current !== reqEpoch) return;
          setLanding((prev) =>
            prev
              ? {
                  ...prev,
                  ...(fresh.change_orders !== undefined
                    ? { change_orders: fresh.change_orders }
                    : {}),
                  ...(fresh.milestones !== undefined
                    ? { milestones: fresh.milestones }
                    : {}),
                  ...(fresh.escrow_assets !== undefined
                    ? { escrow_assets: fresh.escrow_assets }
                    : {}),
                  ...(fresh.effective_contract_total_minor !== undefined
                    ? {
                        effective_contract_total_minor:
                          fresh.effective_contract_total_minor,
                      }
                    : {}),
                  ...(fresh.paid_verified_total_minor !== undefined
                    ? {
                        paid_verified_total_minor:
                          fresh.paid_verified_total_minor,
                      }
                    : {}),
                  ...(fresh.post_lock_revisions_used !== undefined
                    ? {
                        post_lock_revisions_used:
                          fresh.post_lock_revisions_used,
                      }
                    : {}),
                }
              : prev,
          );
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    };

    const intervalId = window.setInterval(pollQuietly, 10000);
    const onVisChange = (): void => {
      if (document.visibilityState === "visible") {
        pollQuietly();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisChange);
    }
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisChange);
      }
    };
  }, [
    needsFulfillmentPolling,
    token,
    submitting,
    busyCoId,
    busyMilestoneId,
  ]);

  const liveSignTotalLabel = useMemo(
    () =>
      landing
        ? formatPositiveMoneyMinor(liveCpqTotalMinor, landing.quoted_currency)
        : null,
    [landing, liveCpqTotalMinor],
  );

  const priorLockedAmountLabel = useMemo(
    () =>
      landing?.prior_locked_receipt
        ? formatPositiveMoneyMinor(
            landing.prior_locked_receipt.quoted_total_minor,
            landing.prior_locked_receipt.quoted_currency,
          )
        : null,
    [landing?.prior_locked_receipt],
  );

  const plgTargetHref = useMemo(() => {
    const refSlug = (landing?.owner_referral_slug ?? "").trim();
    return refSlug
      ? `/?setup_intake=1&ref=${encodeURIComponent(refSlug)}`
      : "/?setup_intake=1";
  }, [landing?.owner_referral_slug]);

  const combinedExportMarkdown = useMemo(() => {
    if (!landing) return "";
    const headerLines = [
      `# ${landing.title}`,
      "",
      `- 交付主理人：${landing.host.display_name} (@${landing.host.handle})`,
      `- 方案版本：v${String(landing.current_revision)}`,
      ...(activeTier ? [`- 选定方案档位：${activeTier.name}`] : []),
      ...(quotedAmountLabel ? [`- 核定报价总额：${quotedAmountLabel}`] : []),
      `- SHA-256 指纹：\`${landing.current_content_sha256}\``,
      "",
      "---",
      "",
    ];
    if (landing.artifacts.length === 0) {
      return headerLines.join("\n");
    }
    if (landing.artifacts.length === 1 && landing.artifacts[0]) {
      return `${headerLines.join("\n")}${landing.artifacts[0].content}\n`;
    }
    const sections = landing.artifacts.map(
      (art) => `## 文件：${art.filename}\n\n${formatArtifactAsMarkdown(art)}`,
    );
    return `${headerLines.join("\n")}${sections.join("\n\n---\n\n")}\n`;
  }, [landing, activeTier, quotedAmountLabel]);

  const triggerFlashCopy = async (
    target: "sha" | "content" | "receipt",
    text: string,
  ): Promise<void> => {
    if (!text) return;
    const reqEpoch = requestEpochRef.current;
    const ok = await copyToClipboardWithFallback(text);
    if (requestEpochRef.current !== reqEpoch) return;

    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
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
      }, 3200);
    }
  };

  const handleRetryRefreshLatest = async (): Promise<void> => {
    const cleanToken = token.trim();
    if (!cleanToken || retryingRefresh) return;
    const reqEpoch = requestEpochRef.current;
    setRetryingRefresh(true);
    try {
      const refreshed = await platformApi.getPublicClientAcceptance(cleanToken);
      if (requestEpochRef.current !== reqEpoch) return;
      setLanding(refreshed);
      hydrateInteractiveSelections(refreshed, true);
      setSelectedArtifactIdx(0);
      setStaleRefreshBlocked(false);
      setRequiresConflictReviewAck(true);
      setConflictAckChecked(false);
      setStaleConflictNotice(
        `⚠️ 已为您刷新至最新版本 v${String(refreshed.current_revision)}（新指纹 ${refreshed.current_content_sha256.slice(0, 12)}…）。请核阅上方最新方案正文并勾选下方确认框后提交！`,
      );
    } catch (refreshErr: unknown) {
      if (requestEpochRef.current !== reqEpoch) return;
      setStaleRefreshBlocked(true);
      setStaleConflictNotice(
        refreshErr instanceof Error
          ? `方案已更新至新版本，自动刷新失败（${refreshErr.message}）。请点击右侧按钮重试刷新后再提交。`
          : "方案已更新至新版本，自动拉取新版正文失败。请点击右侧按钮重新拉取后再提交。",
      );
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setRetryingRefresh(false);
      }
    }
  };

  const handleDownloadMarkdown = (): void => {
    if (!landing) return;
    const baseName =
      (activeArtifact && landing.artifacts.length === 1
        ? activeArtifact.filename.replace(/\.[^.]+$/u, "")
        : landing.title.replace(/[^\w\u4e00-\u9fa5-]+/gu, "-").slice(0, 48)) ||
      "proposal";
    const downloadFilename = `${baseName}-v${String(landing.current_revision)}.md`;
    const blob = new Blob([combinedExportMarkdown], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = downloadFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handlePrintPdf = (): void => {
    if (typeof window !== "undefined" && typeof window.print === "function") {
      window.print();
    }
  };

  const handleToggleAddon = (addonId: string): void => {
    setSelectedAddonIds((prev) =>
      prev.includes(addonId)
        ? prev.filter((id) => id !== addonId)
        : [...prev, addonId],
    );
  };

  const isLockedByConflictAck =
    requiresConflictReviewAck && !conflictAckChecked;

  const handleSubmitDecision = async (): Promise<void> => {
    if (!landing || submitting || staleRefreshBlocked || isLockedByConflictAck) {
      return;
    }
    const trimmedName = signerName.trim();
    const trimmedOrg = signerOrg.trim();
    const trimmedContact = signerContact.trim();
    const trimmedNote = note.trim();

    if (!trimmedName) {
      setSubmitError("请填写签署人姓名，以便生成具名确认回执。");
      return;
    }
    if (!trimmedContact) {
      setSubmitError(
        maskedContactHint
          ? `为保护隐私，页面记录已脱敏（${maskedContactHint}），请补全完整微信号或邮箱以生成具名回执。`
          : "请填写联系微信或邮箱，以便主理人核对与归档。",
      );
      return;
    }
    if (trimmedContact.includes("*")) {
      setSubmitError(
        "请填写真实完整的微信号或邮箱（请勿包含 * 脱敏星号），以便归档防篡改凭证。",
      );
      return;
    }
    if (decisionMode === "request_revision" && !trimmedNote) {
      setSubmitError("提出修改意见时，请填写具体的条款或报价调整要求。");
      return;
    }

    const reqEpoch = requestEpochRef.current;
    const cleanToken = token.trim();
    setSubmitError(null);
    setRevisionCapAlert(null);
    setSubmitting(true);

    try {
      const res = await platformApi.submitPublicClientAcceptanceDecision(
        cleanToken,
        {
          decision: decisionMode,
          expected_revision: landing.current_revision,
          expected_content_sha256: landing.current_content_sha256,
          signer_name: trimmedName,
          ...(trimmedOrg ? { signer_org: trimmedOrg } : {}),
          signer_contact: trimmedContact,
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(isTieredGbb && activeTier
            ? {
                selected_tier_id: activeTier.tier_id,
                selected_addon_ids: selectedAddonIds,
              }
            : {}),
        },
      );

      if (requestEpochRef.current !== reqEpoch) return;

      setStaleConflictNotice(null);
      setStaleRefreshBlocked(false);
      setRequiresConflictReviewAck(false);
      setConflictAckChecked(false);
      setManualDecisionReopen(false);
      if (res.receipt.selected_tier_id) {
        setSelectedTierId(res.receipt.selected_tier_id);
      }
      if (res.receipt.selected_addon_ids) {
        setSelectedAddonIds(res.receipt.selected_addon_ids);
      }
      setLanding((prev) => {
        if (!prev) return prev;
        const lockedMinor =
          res.receipt.locked_total_minor ??
          (decisionMode === "accept_scope" ? liveCpqTotalMinor : null);
        return {
          ...prev,
          current_revision: res.current_revision,
          current_content_sha256: res.current_content_sha256,
          acceptance_state: res.acceptance_state,
          latest_receipt: res.receipt,
          ...(res.milestones ? { milestones: res.milestones } : {}),
          ...(lockedMinor !== null && decisionMode === "accept_scope"
            ? { effective_contract_total_minor: lockedMinor }
            : {}),
          ...(decisionMode === "request_revision"
            ? {
                post_lock_revisions_used:
                  (prev.post_lock_revisions_used ?? 0) + 1,
              }
            : {}),
        };
      });
      setFreshSubmitCount((c) => c + 1);
    } catch (err: unknown) {
      if (requestEpochRef.current !== reqEpoch) return;

      if (err instanceof ApiHttpError && err.status === 409) {
        if (isFreeRevisionCapError(err)) {
          setRevisionCapAlert(err.message);
          setSubmitError(err.message);
        } else {
          try {
            const refreshed =
              await platformApi.getPublicClientAcceptance(cleanToken);
            if (requestEpochRef.current !== reqEpoch) return;
            const versionChanged =
              refreshed.current_revision !== landing.current_revision ||
              refreshed.current_content_sha256 !==
                landing.current_content_sha256;
            setLanding(refreshed);
            hydrateInteractiveSelections(refreshed, true);
            if (!versionChanged) {
              // Version & hash did NOT change: this 409 is a revision-cap or state guard rejection, not a stale draft!
              setRevisionCapAlert(err.message);
              setSubmitError(err.message);
            } else {
              setSelectedArtifactIdx(0);
              setStaleRefreshBlocked(false);
              setRequiresConflictReviewAck(true);
              setConflictAckChecked(false);
              setStaleConflictNotice(
                `⚠️ 主理人刚刚更新了方案至最新版本 v${String(refreshed.current_revision)}（新指纹 ${refreshed.current_content_sha256.slice(0, 12)}…）。上方方案正文已为您同步刷新，请核阅最新条款并勾选下方「我已核阅最新 v${String(refreshed.current_revision)} 正文变更」确认框后再次提交！`,
              );
            }
          } catch (refreshErr: unknown) {
            if (requestEpochRef.current !== reqEpoch) return;
            setStaleRefreshBlocked(true);
            const refreshReason =
              refreshErr instanceof Error ? refreshErr.message : "网络异常";
            setStaleConflictNotice(
              `⚠️ 方案已更新至新版本，但自动拉取最新版正文未成功（${refreshReason}）。为防止签署过期版本，提交已暂时锁定，请点击「重新拉取最新版正文」核对后再签。`,
            );
          }
        }
      } else {
        setSubmitError(
          err instanceof Error
            ? err.message
            : "提交签批决定失败，请检查网络后重试。",
        );
      }
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setSubmitting(false);
      }
    }
  };

  // V53 Track ①: Independent Scope Change Order Δ Decision (never invalidates locked base contract!)
  const handleSubmitChangeOrderDecision = async (
    changeOrderId: string,
    expectedContentSha256: string,
    decision: "accept_change_order" | "decline_change_order",
  ): Promise<void> => {
    if (!landing || busyCoId) return;
    const cleanToken = token.trim();
    const effName =
      signerName.trim() ||
      currentVersionReceipt?.signer_name?.trim() ||
      landing.prefilled_signer?.signer_name?.trim() ||
      "";
    const effOrg =
      signerOrg.trim() ||
      currentVersionReceipt?.signer_org?.trim() ||
      landing.prefilled_signer?.signer_org?.trim() ||
      "";
    const rawCoContact =
      signerContact.trim() ||
      currentVersionReceipt?.signer_contact?.trim() ||
      landing.prefilled_signer?.signer_contact_hint?.trim() ||
      "";
    const effContact = rawCoContact.includes("*") ? "" : rawCoContact;
    const coNote = (coNotesById[changeOrderId] ?? "").trim();

    if (!effName || !effContact) {
      setCoErrorById((prev) => ({
        ...prev,
        [changeOrderId]: rawCoContact.includes("*")
          ? `为保护隐私，原回执联系方式已脱敏（${rawCoContact}），请在上方补全完整微信号或邮箱后再确认增补单。`
          : "请补充签署人姓名与完整联系方式后再确认增补单。",
      }));
      return;
    }

    const reqEpoch = requestEpochRef.current;
    setBusyCoId(changeOrderId);
    setCoErrorById((prev) => ({ ...prev, [changeOrderId]: "" }));

    try {
      const res = await platformApi.submitPublicChangeOrderDecision(
        cleanToken,
        changeOrderId,
        {
          decision,
          expected_content_sha256: expectedContentSha256,
          signer_name: effName,
          ...(effOrg ? { signer_org: effOrg } : {}),
          signer_contact: effContact,
          ...(coNote ? { note: coNote } : {}),
        },
      );
      if (requestEpochRef.current !== reqEpoch) return;

      setLanding((prev) => {
        if (!prev) return prev;
        const nextCos = (prev.change_orders ?? []).map((item) =>
          item.change_order_id === res.change_order.change_order_id
            ? res.change_order
            : item,
        );
        return {
          ...prev,
          change_orders: nextCos,
          effective_contract_total_minor: res.effective_contract_total_minor,
          milestones: res.milestones,
        };
      });
    } catch (err: unknown) {
      if (requestEpochRef.current !== reqEpoch) return;
      setCoErrorById((prev) => ({
        ...prev,
        [changeOrderId]:
          err instanceof Error ? err.message : "提交增补单确认失败，请稍后重试。",
      }));
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setBusyCoId(null);
      }
    }
  };

  // V53 Track ②: Milestone Stage Acceptance & Payment Wire Proof Submission
  const handleMilestoneAction = async (
    ms: CommercialDealMilestoneView,
    action: "accept_stage_delivery" | "submit_payment_proof",
  ): Promise<void> => {
    if (!landing || busyMilestoneId) return;
    const cleanToken = token.trim();
    const actorName =
      signerName.trim() ||
      currentVersionReceipt?.signer_name?.trim() ||
      landing.prefilled_signer?.signer_name?.trim() ||
      "客户代表";

    const chosenChannel =
      msChannelById[ms.milestone_id] ??
      ms.payment_channel ??
      "offline_bank_wire";
    const wireRef = (
      msRefById[ms.milestone_id] ??
      ms.payment_reference ??
      ""
    ).trim();

    if (action === "submit_payment_proof" && !wireRef) {
      setMsErrorById((prev) => ({
        ...prev,
        [ms.milestone_id]: "请填写转账流水号、付款回单号或支付备注后再提交。",
      }));
      return;
    }

    const reqEpoch = requestEpochRef.current;
    setBusyMilestoneId(ms.milestone_id);
    setMsErrorById((prev) => ({ ...prev, [ms.milestone_id]: "" }));

    try {
      const res = await platformApi.submitPublicDealMilestoneAction(
        cleanToken,
        ms.milestone_id,
        {
          action,
          actor_name: actorName,
          ...(action === "accept_stage_delivery" && ms.preview_sha256
            ? { expected_preview_sha256: ms.preview_sha256 }
            : {}),
          ...(action === "submit_payment_proof"
            ? {
                payment_channel: chosenChannel,
                payment_reference: wireRef,
              }
            : {}),
        },
      );
      if (requestEpochRef.current !== reqEpoch) return;

      setLanding((prev) =>
        prev
          ? {
              ...prev,
              milestones: res.milestones,
              escrow_assets: res.escrow_assets,
            }
          : prev,
      );
    } catch (err: unknown) {
      if (requestEpochRef.current !== reqEpoch) return;
      setMsErrorById((prev) => ({
        ...prev,
        [ms.milestone_id]:
          err instanceof Error ? err.message : "提交里程碑操作失败，请稍后重试。",
      }));
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setBusyMilestoneId(null);
      }
    }
  };

  // V53 Track ③: 402 Payment-Unlocked Deliverable Escrow Asset Download
  const handleDownloadEscrowAsset = async (
    asset: CommercialEscrowAssetView,
  ): Promise<void> => {
    if (!landing || downloadingAssetId) return;
    const cleanToken = token.trim();
    const reqEpoch = requestEpochRef.current;
    setDownloadingAssetId(asset.asset_id);
    setEscrowErrorById((prev) => ({ ...prev, [asset.asset_id]: "" }));

    try {
      const res = await platformApi.downloadPublicEscrowAsset(
        cleanToken,
        asset.asset_id,
      );
      if (requestEpochRef.current !== reqEpoch) return;

      const mime = res.asset.mime_type || asset.mime_type || "application/octet-stream";
      let blob: Blob;
      if (typeof res.content_base64 === "string" && res.content_base64.length > 0) {
        const bytes = decodeBase64ToBytes(res.content_base64);
        blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
      } else {
        blob = new Blob([res.content_text ?? ""], {
          type: `${mime};charset=utf-8`,
        });
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.asset.filename || asset.filename || "deliverable-bundle";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);

      setLanding((prev) => {
        if (!prev) return prev;
        const nextAssets = (prev.escrow_assets ?? []).map((item) =>
          item.asset_id === res.asset.asset_id
            ? {
                ...res.asset,
                handover_certificate_code:
                  res.handover_certificate_code ??
                  res.asset.handover_certificate_code,
              }
            : item,
        );
        return {
          ...prev,
          escrow_assets: nextAssets,
        };
      });
    } catch (err: unknown) {
      if (requestEpochRef.current !== reqEpoch) return;
      if (err instanceof ApiHttpError && err.status === 402) {
        setEscrowErrorById((prev) => ({
          ...prev,
          [asset.asset_id]:
            err.message ||
            asset.unlock_blocker_zh ||
            "🔒 当前合同款项尚未 100% 核销到账（HTTP 402），待主理人确认尾款核销后自动解锁下载。",
        }));
      } else {
        setEscrowErrorById((prev) => ({
          ...prev,
          [asset.asset_id]:
            err instanceof Error ? err.message : "下载交付物失败，请稍后重试。",
        }));
      }
    } finally {
      if (requestEpochRef.current === reqEpoch) {
        setDownloadingAssetId(null);
      }
    }
  };

  const showDecisionCard =
    landing !== null &&
    (landing.acceptance_state === "awaiting_client" ||
      landing.acceptance_state === "stale_version" ||
      !currentVersionReceipt ||
      manualDecisionReopen);

  const showCpqSelector = Boolean(
    isTieredGbb &&
      landing?.tiers &&
      landing.tiers.length > 0 &&
      !hasLockedBaseContract,
  );

  const effectiveKickoffNote =
    landing?.kickoff_next_step_note?.trim() ||
    (landing
      ? `双方已锁定 v${String(landing.current_revision)} 方案范围与条款。主理人「${landing.host.display_name}」将按首期里程碑安排启动对齐与交付推进。`
      : "");

  const maxFreeRevisions =
    activeTier?.max_free_revisions ?? landing?.max_free_revisions ?? 2;
  const revisionsUsed = landing?.post_lock_revisions_used ?? 0;
  const baseLockedRevision =
    currentVersionReceipt?.kind === "accepted"
      ? currentVersionReceipt.revision
      : landing?.prior_locked_receipt?.revision ?? landing?.current_revision ?? 1;
  const baseLockedReceiptCode =
    currentVersionReceipt?.kind === "accepted" && currentVersionReceipt.receipt_code
      ? normalizeReceiptCode(
          currentVersionReceipt.receipt_code,
          currentVersionReceipt.event_id,
        )
      : landing?.prior_locked_receipt?.receipt_code
        ? normalizeReceiptCode(landing.prior_locked_receipt.receipt_code, "LOCKED")
        : null;

  const changeOrders = landing?.change_orders ?? [];
  const milestones = landing?.milestones ?? [];
  const escrowAssets = landing?.escrow_assets ?? [];
  const paidVerifiedLabel = formatMoneyMinor(
    landing?.paid_verified_total_minor ?? 0,
    landing?.quoted_currency,
  );
  const allEscrowUnlocked =
    escrowAssets.length > 0 && escrowAssets.every((a) => a.is_unlocked);

  const firstMilestoneSummaryLabel = useMemo(() => {
    if (isTieredGbb && liveHamiltonSplits[0] && landing) {
      const m1 = liveHamiltonSplits[0];
      const m1Money = formatMoneyMinor(m1.amountMinor, landing.quoted_currency);
      if (m1Money) {
        return `首期 ${m1.stageCode}（${String(m1.pct)}%）：${m1Money}${liveCpqDeliveryWeeks ? ` · 总工期 ${formatCommercialDuration(liveCpqDeliveryWeeks)}` : ""}`;
      }
    }
    return (
      landing?.first_milestone_summary?.trim() ||
      "按下方方案里程碑与验收条款执行"
    );
  }, [isTieredGbb, liveHamiltonSplits, landing, liveCpqDeliveryWeeks]);

  return (
    <div
      className="bc-public-accept-page"
      data-testid="public-client-acceptance-view"
      data-token={token}
    >
      <div className="bc-public-accept-shell">
        {/* Standalone Top Utility Bar */}
        <header className="bc-public-intake-topbar bc-no-print">
          <div className="bc-public-intake-brand-chip">
            <span className="bc-public-intake-brand-mark">BC</span>
            <span>BotCamp · 客户专属合作空间（选配签批 · 里程碑验收 · 托管移交）</span>
          </div>

          <div className="bc-wedge-actions-row">
            {landing ? (
              <button
                type="button"
                className="bc-wedge-btn-secondary"
                data-testid="public-acceptance-print-btn"
                onClick={handlePrintPdf}
                title="调用浏览器打印或另存为 PDF 供企业内部流转审批"
              >
                <Printer size={14} />
                <span>🖨️ 打印 / 导出 PDF 供内部审批</span>
              </button>
            ) : null}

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
              <span>{standaloneTheme === "daylight" ? "暗色" : "亮色"}</span>
            </button>
          </div>
        </header>

        {loading && !landing ? (
          <section
            className="bc-public-accept-header-card"
            aria-busy="true"
            aria-live="polite"
          >
            <div style={{ fontSize: 13.5, color: "var(--cw-text-secondary)" }}>
              正在校验合作空间版本指纹并加载方案条款与履约轨道…
            </div>
          </section>
        ) : loadError || !landing ? (
          <section className="bc-public-accept-header-card" role="alert">
            <div className="bc-wedge-headline" style={{ fontSize: 18 }}>
              {loadError?.status === 410
                ? "该合作空间链接已停用或已重新签发"
                : "暂时无法打开该客户合作空间"}
            </div>
            <p className="bc-wedge-subhead">
              {loadError?.message ||
                "请联系交付主理人获取最新的免登录客户合作空间链接。"}
            </p>
            <div className="bc-wedge-actions-row">
              <button
                type="button"
                className="bc-wedge-btn-primary"
                onClick={() => window.location.reload()}
              >
                <RotateCcw size={14} />
                <span>重新尝试加载</span>
              </button>
              <a className="bc-wedge-btn-secondary" href="/?setup_intake=1">
                <span>返回 BotCamp 工作台首页</span>
              </a>
            </div>
          </section>
        ) : (
          <>
            {/* 1. Executive Header + 4-Stage Deal Progress + Collapsible Intake Brief + Commercial Terms Summary */}
            <section
              className="bc-public-accept-header-card"
              aria-label="合作空间身份与商业条款一页摘要"
            >
              <div className="bc-public-intake-host-row">
                <div className="bc-public-intake-host-identity">
                  <div
                    className="bc-public-intake-avatar"
                    style={{
                      background: avatarGradient(landing.host.avatar_hue),
                    }}
                    aria-hidden="true"
                  >
                    {landing.host.avatar_emoji || "🧭"}
                  </div>
                  <div className="bc-public-intake-host-meta">
                    <div className="bc-public-intake-host-name">
                      <span>交付方：{landing.host.display_name}</span>
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 560,
                          color: "var(--cw-text-muted)",
                        }}
                      >
                        @{landing.host.handle}
                      </span>
                    </div>
                    <div className="bc-public-intake-host-role">
                      {landing.host.role_title || "智能体工作室主理人"}
                      {landing.updated_at
                        ? ` · 更新于 ${formatShortTime(landing.updated_at)}`
                        : ""}
                    </div>
                  </div>
                </div>

                <span
                  className={`bc-public-accept-state-pill is-${landing.acceptance_state}`}
                  data-testid="public-acceptance-state-badge"
                >
                  {formatStateBadgeText(
                    landing.acceptance_state,
                    landing.current_revision,
                  )}
                </span>
              </div>

              <h1 className="bc-public-accept-title">{landing.title}</h1>

              {/* 4-Stage Unified Deal Room Progress Strip */}
              <ol
                className="bc-public-intake-sla-row"
                data-testid="public-deal-stage-stepper"
                aria-label="合作空间四阶段进度"
                style={{ listStyle: "none", margin: 0, padding: 0 }}
              >
                <li className="bc-wedge-criterion-pill is-confirmed">
                  ① 需求立项对齐 ✓
                </li>
                <li
                  aria-current={!hasLockedBaseContract ? "step" : undefined}
                  className={
                    hasLockedBaseContract
                      ? "bc-wedge-criterion-pill is-confirmed"
                      : "bc-wedge-badge bc-wedge-badge--external"
                  }
                >
                  ② 方案选配与签批 {hasLockedBaseContract ? "✓" : "（当前阶段）"}
                </li>
                <li
                  aria-current={
                    hasLockedBaseContract && !allEscrowUnlocked
                      ? "step"
                      : undefined
                  }
                  className={
                    allEscrowUnlocked
                      ? "bc-wedge-criterion-pill is-confirmed"
                      : hasLockedBaseContract
                        ? "bc-wedge-badge bc-wedge-badge--external"
                        : "bc-wedge-badge"
                  }
                >
                  ③ 里程碑验收与增补 Δ
                  {hasLockedBaseContract && !allEscrowUnlocked
                    ? "（当前阶段）"
                    : ""}
                </li>
                <li
                  aria-current={allEscrowUnlocked ? "step" : undefined}
                  className={
                    allEscrowUnlocked
                      ? "bc-wedge-criterion-pill is-confirmed"
                      : "bc-wedge-badge"
                  }
                >
                  ④ 款清移交保险箱 {allEscrowUnlocked ? "✓" : ""}
                </li>
              </ol>

              {/* Collapsible Early Intake Brief Summary */}
              {landing.intake_brief_summary?.trim() ? (
                <details
                  className="bc-public-intake-sample-details"
                  data-testid="public-deal-intake-brief-details"
                >
                  <summary>
                    <span>📋 查看前期《合作接洽立项摘要》背景记录</span>
                  </summary>
                  <div className="bc-public-intake-sample-body">
                    {landing.intake_brief_summary.trim()}
                  </div>
                </details>
              ) : null}

              {/* 1-Page Commercial Terms Summary Strip */}
              <div
                className="bc-public-accept-summary-strip"
                data-testid="public-acceptance-terms-summary"
              >
                <div className="bc-public-accept-summary-item">
                  <span className="bc-public-accept-summary-label">
                    {hasLockedBaseContract
                      ? "当前有效合同总额（含已签增补 Δ）"
                      : isTieredGbb
                        ? "当前选定方案核定总额"
                        : "本版核定报价总额"}
                  </span>
                  <span className="bc-public-accept-summary-value">
                    {quotedAmountLabel || "详见下方分项报价表"}
                  </span>
                </div>

                <div className="bc-public-accept-summary-item">
                  <span className="bc-public-accept-summary-label">
                    首期付款与里程碑摘要
                  </span>
                  <span
                    className="bc-public-accept-summary-value"
                    style={{ fontSize: 13 }}
                  >
                    {firstMilestoneSummaryLabel}
                  </span>
                </div>

                <div className="bc-public-accept-summary-item">
                  <span className="bc-public-accept-summary-label">
                    当前审阅版本与免费微调配额
                  </span>
                  <span
                    className="bc-public-accept-summary-value"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      className="bc-public-accept-version-pill"
                      data-testid="public-acceptance-revision-badge"
                    >
                      版本 v{String(landing.current_revision)}
                    </span>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 650,
                        color: "var(--cw-text-muted)",
                      }}
                    >
                      含 {String(maxFreeRevisions)} 轮微调
                    </span>
                  </span>
                </div>
              </div>

              {/* Prior Locked Version Preservation Notice when Amendment Draft v2+ is Awaiting Re-Sign */}
              {landing.acceptance_state === "stale_version" &&
              (landing.prior_locked_receipt || landing.latest_receipt) ? (
                <div
                  className="bc-public-accept-stale-alert"
                  data-testid="public-acceptance-prior-locked-banner"
                >
                  <AlertTriangle
                    size={16}
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                  <div>
                    {landing.prior_locked_receipt ? (
                      <>
                        <strong>
                          上一已签锁定版本 v
                          {String(landing.prior_locked_receipt.revision)}
                        </strong>
                        {priorLockedAmountLabel
                          ? `（已签锁单额 ${priorLockedAmountLabel}）`
                          : ""}
                        {landing.prior_locked_receipt.receipt_code
                          ? ` · 原回执 #${normalizeReceiptCode(landing.prior_locked_receipt.receipt_code, "LOCKED")}`
                          : ""}{" "}
                        已妥善归档留存；当前{" "}
                        <strong>v{String(landing.current_revision)}</strong>{" "}
                        为增补修订版待重签，请核对下方最新正文后确认。
                      </>
                    ) : landing.latest_receipt ? (
                      <>
                        上一版本 v{String(landing.latest_receipt.revision)}{" "}
                        曾由「{landing.latest_receipt.signer_name}」签批，当前已更新至{" "}
                        <strong>v{String(landing.current_revision)}</strong>{" "}
                        修订版，请核对最新正文后重新确认。
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* Calm Single-Line Expandable Cryptographic SHA-256 Verification Bar */}
              <div className="bc-public-accept-fingerprint-bar">
                <div className="bc-public-accept-fingerprint-pills">
                  <button
                    type="button"
                    className="bc-public-accept-sha-btn"
                    data-testid="public-acceptance-sha256-btn"
                    title="点击复制完整 64 位 SHA-256 正文防篡改哈希"
                    onClick={() =>
                      void triggerFlashCopy(
                        "sha",
                        landing.current_content_sha256,
                      )
                    }
                  >
                    <Lock size={12} />
                    <span role="status" aria-live="polite">
                      {copiedTarget === "sha"
                        ? "✓ 已复制完整 64 位 SHA-256 指纹"
                        : copyFailedTarget === "sha"
                          ? "复制受限，请展开右侧查看完整指纹"
                          : `🔒 SHA-256: ${landing.current_content_sha256.slice(0, 12)}…`}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="bc-wedge-btn-ghost bc-no-print"
                    aria-expanded={shaExpanded}
                    style={{ padding: "4px 8px", fontSize: 11.5 }}
                    onClick={() => setShaExpanded((prev) => !prev)}
                  >
                    <span>{shaExpanded ? "收起校验详情" : "展开校验详情"}</span>
                    {shaExpanded ? (
                      <ChevronUp size={13} />
                    ) : (
                      <ChevronDown size={13} />
                    )}
                  </button>
                </div>

                <span
                  style={{
                    fontSize: 11.5,
                    color: "var(--cw-text-muted)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <ShieldCheck size={13} />
                  <span>版本与正文指纹唯一绑定</span>
                </span>

                {shaExpanded ? (
                  <div
                    style={{
                      width: "100%",
                      paddingTop: 6,
                      borderTop: "1px solid var(--cw-border-subtle)",
                      fontSize: 11.5,
                      color: "var(--cw-text-secondary)",
                      lineHeight: 1.5,
                    }}
                  >
                    <div>
                      完整 64 位 SHA-256 指纹：
                      <code className="bc-public-accept-sha-full">
                        {landing.current_content_sha256}
                      </code>
                    </div>
                    <div style={{ color: "var(--cw-text-muted)", marginTop: 2 }}>
                      防篡改机制：签批凭证同时锁定版本号与全文哈希；后续若改动任何 1 字节，当前指纹即自动变更并要求双方重新确认。
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            {/* 409 Stale Conflict Live Refresh Alert */}
            {staleConflictNotice ? (
              <div
                ref={staleBannerRef}
                tabIndex={-1}
                role="alert"
                className="bc-public-accept-stale-alert bc-no-print"
                data-testid="public-acceptance-stale-conflict-banner"
                style={{
                  outline: "none",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    flex: "1 1 260px",
                    minWidth: 0,
                  }}
                >
                  <AlertTriangle
                    size={17}
                    style={{ flexShrink: 0, marginTop: 2 }}
                  />
                  <span>{staleConflictNotice}</span>
                </div>
                {staleRefreshBlocked ? (
                  <button
                    type="button"
                    className="bc-wedge-btn-secondary"
                    data-testid="public-acceptance-retry-refresh-btn"
                    disabled={retryingRefresh}
                    onClick={() => void handleRetryRefreshLatest()}
                  >
                    <RotateCcw size={13} />
                    <span>
                      {retryingRefresh
                        ? "正在拉取新版…"
                        : "重新拉取最新版正文"}
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {/* V53 Pre-Signature Interactive Good / Better / Best Tiered CPQ + Add-ons Selector */}
            {showCpqSelector && landing.tiers ? (
              <section
                className="bc-deal-cpq-card"
                data-testid="public-deal-tier-selector"
                aria-label="三档合作范围与可选增购包选配"
              >
                <div className="bc-wedge-card-header">
                  <div>
                    <div
                      style={{
                        fontSize: 15.5,
                        fontWeight: 760,
                        color: "var(--cw-text-primary)",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <Layers size={16} />
                      <span>灵活选配合作档位与增值模块（点击实时核定分期里程碑）</span>
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--cw-text-muted)",
                        marginTop: 2,
                      }}
                    >
                      按当前预算与上线节奏自主勾选方案包；每档均列明包含交付物与明确不含项，杜绝后期扯皮
                    </div>
                  </div>
                  {liveSignTotalLabel ? (
                    <span className="bc-wedge-badge bc-wedge-badge--live">
                      当前选定总额：{liveSignTotalLabel}
                      {liveCpqDeliveryWeeks
                        ? ` · ${formatCommercialDuration(liveCpqDeliveryWeeks)}`
                        : ""}
                    </span>
                  ) : null}
                </div>

                <fieldset style={{ border: "none", margin: 0, padding: 0 }}>
                  <legend className="bc-sr-only">选择合作套餐档位</legend>
                  <div
                    className="bc-deal-tiers-grid"
                    role="radiogroup"
                    aria-label="三档合作方案"
                  >
                    {landing.tiers.map((tier) => {
                      const isSelected = activeTier?.tier_id === tier.tier_id;
                      const tierPrice =
                        formatMoneyMinor(
                          tier.quoted_total_minor,
                          landing.quoted_currency,
                        ) ?? "待核定";
                      return (
                        <label
                          key={tier.tier_id}
                          className={`bc-deal-tier-card${isSelected ? " is-selected" : ""}`}
                          data-testid={`public-deal-tier-option-${tier.tier_id}`}
                        >
                          <input
                            type="radio"
                            name="bc-deal-cpq-tier"
                            className="bc-sr-only"
                            value={tier.tier_id}
                            disabled={submitting || hasLockedBaseContract}
                            checked={isSelected}
                            onChange={() => setSelectedTierId(tier.tier_id)}
                          />

                          <div
                            style={{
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
                                gap: 6,
                                flexWrap: "wrap",
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 14,
                                  fontWeight: 760,
                                  color: "var(--cw-text-primary)",
                                }}
                              >
                                {tier.name}
                              </span>
                              {tier.is_recommended || tier.badge_label ? (
                                <span
                                  className={
                                    tier.is_recommended
                                      ? "bc-wedge-badge bc-wedge-badge--live"
                                      : "bc-wedge-badge"
                                  }
                                >
                                  {tier.badge_label || "⭐ 主理人推荐"}
                                </span>
                              ) : null}
                            </div>

                            <div className="bc-deal-tier-price">{tierPrice}</div>

                            <div
                              style={{
                                fontSize: 11.5,
                                fontWeight: 660,
                                color: "var(--cw-accent-blue-fg)",
                              }}
                            >
                              工期 {formatCommercialDuration(tier.delivery_weeks)} · 付款{" "}
                              {tier.payment_splits_pct
                                .map((p) => `${String(p)}%`)
                                .join("/")}
                              {" · "}含 {String(tier.max_free_revisions)} 轮微调
                            </div>

                            {tier.summary ? (
                              <div
                                style={{
                                  fontSize: 12,
                                  color: "var(--cw-text-secondary)",
                                  lineHeight: 1.45,
                                }}
                              >
                                {tier.summary}
                              </div>
                            ) : null}

                            {tier.deliverables.length > 0 ? (
                              <ul className="bc-deal-tier-list">
                                {tier.deliverables.map((d, dIdx) => (
                                  <li key={`${tier.tier_id}-inc-${String(dIdx)}`}>
                                    <strong
                                      style={{
                                        color: "var(--cw-accent-emerald-fg)",
                                      }}
                                    >
                                      ✓
                                    </strong>{" "}
                                    {d}
                                  </li>
                                ))}
                              </ul>
                            ) : null}

                            {tier.exclusions.length > 0 ? (
                              <ul
                                className="bc-deal-tier-list"
                                style={{
                                  paddingTop: 6,
                                  borderTop: "1px dashed var(--cw-border-subtle)",
                                  color: "var(--cw-text-muted)",
                                }}
                              >
                                {tier.exclusions.map((ex, exIdx) => (
                                  <li key={`${tier.tier_id}-exc-${String(exIdx)}`}>
                                    <span>✕ 不含：</span>
                                    {ex}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>

                          <div
                            style={{
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: isSelected
                                ? "var(--cw-accent-emerald-fg)"
                                : "var(--cw-text-muted)",
                              paddingTop: 6,
                              borderTop: "1px solid var(--cw-border-subtle)",
                            }}
                          >
                            {isSelected
                              ? "● 已选定该档位"
                              : "○ 点击切换为此档位"}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {/* Optional Add-ons Checkboxes */}
                {landing.addons && landing.addons.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 720,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      可选增值模块（Add-ons，按需叠加）：
                    </span>
                    <div
                      className="bc-deal-addons-grid"
                      data-testid="public-deal-addons-list"
                    >
                      {landing.addons.map((addon) => {
                        const checked = selectedAddonIds.includes(
                          addon.addon_id,
                        );
                        const addonPrice =
                          formatMoneyMinor(
                            addon.price_minor,
                            landing.quoted_currency,
                          ) ?? "";
                        return (
                          <label
                            key={addon.addon_id}
                            className={`bc-deal-addon-item${checked ? " is-checked" : ""}`}
                            data-testid={`public-deal-addon-${addon.addon_id}`}
                          >
                            <input
                              type="checkbox"
                              disabled={submitting || hasLockedBaseContract}
                              checked={checked}
                              onChange={() => handleToggleAddon(addon.addon_id)}
                            />
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 2,
                                minWidth: 0,
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 720,
                                  color: "var(--cw-text-primary)",
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexWrap: "wrap",
                                }}
                              >
                                <span>{addon.title}</span>
                                <span
                                  style={{
                                    color: "var(--cw-accent-emerald-fg)",
                                  }}
                                >
                                  +{addonPrice}
                                </span>
                                {addon.delta_delivery_weeks > 0 ? (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      color: "var(--cw-text-muted)",
                                    }}
                                  >
                                    (+{String(addon.delta_delivery_weeks)} 周)
                                  </span>
                                ) : null}
                              </div>
                              {addon.summary ? (
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: "var(--cw-text-secondary)",
                                    lineHeight: 1.4,
                                  }}
                                >
                                  {addon.summary}
                                </div>
                              ) : null}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {/* Live Hamilton Largest-Remainder Milestone Split Strip */}
                {liveHamiltonSplits.length > 0 ? (
                  <div
                    className="bc-deal-hamilton-strip"
                    data-testid="public-deal-hamilton-breakdown"
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    <strong style={{ color: "var(--cw-text-primary)" }}>
                      当前选配总额 {liveSignTotalLabel}
                      {liveCpqDeliveryWeeks
                        ? `（${formatCommercialDuration(liveCpqDeliveryWeeks)}）`
                        : ""}{" "}
                      · 实时分期付款测算（精确到分）：
                    </strong>
                    {liveHamiltonSplits.map((stage, idx) => (
                      <span key={stage.stageCode}>
                        {idx > 0 ? " → " : ""}
                        <strong>{stage.stageCode}</strong>（{String(stage.pct)}
                        %）：
                        {formatMoneyMinor(
                          stage.amountMinor,
                          landing.quoted_currency,
                        )}
                      </span>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* 2. Contract / Proposal Paper Reading Area */}
            <section
              className="bc-public-accept-paper"
              aria-label="方案与报价条款正文"
            >
              <div className="bc-public-accept-paper-toolbar">
                {landing.artifacts.length > 1 ? (
                  <div
                    className="bc-public-accept-artifact-tabs"
                    role="tablist"
                    aria-label="方案附件切换"
                    onKeyDown={(e) => {
                      if (
                        e.key !== "ArrowRight" &&
                        e.key !== "ArrowLeft" &&
                        e.key !== "Home" &&
                        e.key !== "End"
                      ) {
                        return;
                      }
                      e.preventDefault();
                      const count = landing.artifacts.length;
                      if (count === 0) return;
                      const nextIdx =
                        e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? count - 1
                            : e.key === "ArrowRight"
                              ? (selectedArtifactIdx + 1) % count
                              : (selectedArtifactIdx - 1 + count) % count;
                      setSelectedArtifactIdx(nextIdx);
                      artifactTabRefs.current[nextIdx]?.focus();
                    }}
                  >
                    {landing.artifacts.map((art, idx) => (
                      <button
                        key={`${art.filename}-${String(idx)}`}
                        ref={(el) => {
                          artifactTabRefs.current[idx] = el;
                        }}
                        id={`bc-accept-art-tab-${String(idx)}`}
                        type="button"
                        role="tab"
                        tabIndex={selectedArtifactIdx === idx ? 0 : -1}
                        aria-selected={selectedArtifactIdx === idx}
                        aria-controls="bc-accept-art-panel"
                        className={`bc-public-accept-artifact-tab${selectedArtifactIdx === idx ? " active" : ""}`}
                        onClick={() => setSelectedArtifactIdx(idx)}
                      >
                        <span>{art.filename}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: "var(--cw-text-secondary)",
                      minWidth: 0,
                      maxWidth: "100%",
                      overflowWrap: "anywhere",
                      wordBreak: "break-word",
                    }}
                  >
                    📄 {activeArtifact?.filename || "方案与报价核定单.md"} · 版本 v
                    {String(landing.current_revision)}
                  </div>
                )}

                <div className="bc-wedge-actions-row bc-no-print">
                  <button
                    type="button"
                    className="bc-wedge-btn-secondary"
                    data-testid="public-acceptance-copy-content-btn"
                    onClick={() =>
                      void triggerFlashCopy(
                        "content",
                        activeArtifact?.content || combinedExportMarkdown,
                      )
                    }
                  >
                    {copiedTarget === "content" ? (
                      <Check size={13} />
                    ) : (
                      <Copy size={13} />
                    )}
                    <span role="status" aria-live="polite">
                      {copiedTarget === "content"
                        ? "已复制当前文档正文"
                        : copyFailedTarget === "content"
                          ? "复制受限，请点下载留档"
                          : landing.artifacts.length > 1
                            ? "📋 复制当前文件正文"
                            : "📋 复制方案正文"}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="bc-wedge-btn-secondary"
                    data-testid="public-acceptance-download-md-btn"
                    onClick={handleDownloadMarkdown}
                  >
                    <Download size={13} />
                    <span>⬇️ 下载完整方案 Markdown 留档</span>
                  </button>
                </div>
              </div>

              <div
                id="bc-accept-art-panel"
                role={landing.artifacts.length > 1 ? "tabpanel" : undefined}
                tabIndex={landing.artifacts.length > 1 ? 0 : undefined}
                aria-labelledby={
                  landing.artifacts.length > 1
                    ? `bc-accept-art-tab-${String(selectedArtifactIdx)}`
                    : undefined
                }
                className={`bc-public-accept-paper-body${landing.artifacts.length > 1 ? " bc-screen-only-when-multi" : ""}`}
              >
                {activeArtifact ? (
                  <MarkdownBody text={formatArtifactAsMarkdown(activeArtifact)} />
                ) : (
                  <div style={{ color: "var(--cw-text-muted)", fontSize: 13.5 }}>
                    当前版本暂无可展示的方案文档内容。
                  </div>
                )}
              </div>

              {/* Print-only full attachment rendering so multi-file proposals export 100% of SHA-256 bound content */}
              {landing.artifacts.length > 1 ? (
                <div className="bc-public-accept-paper-body bc-print-only">
                  {landing.artifacts.map((art, idx) => (
                    <div
                      key={`print-${art.filename}-${String(idx)}`}
                      style={{
                        paddingTop: idx > 0 ? 18 : 0,
                        marginTop: idx > 0 ? 18 : 0,
                        borderTop: idx > 0 ? "1px solid #cbd5e1" : "none",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          marginBottom: 8,
                          color: "#111827",
                        }}
                      >
                        附件 {String(idx + 1)} / {String(landing.artifacts.length)}：
                        {art.filename}
                      </div>
                      <MarkdownBody text={formatArtifactAsMarkdown(art)} />
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            {/* 4. Tamper-Evident Formal Acceptance Receipt Card + Kickoff Guide */}
            {currentVersionReceipt ? (
              <section
                className={`bc-public-accept-receipt-card${currentVersionReceipt.kind === "revision_requested" ? " is-revision" : ""}`}
                data-testid="public-acceptance-receipt-card"
                role="status"
                aria-live="polite"
                aria-label="正式签批回执凭证"
              >
                <div className="bc-public-accept-receipt-top">
                  <div
                    ref={receiptHeadingRef}
                    tabIndex={-1}
                    className="bc-public-accept-receipt-heading"
                    style={{ outline: "none" }}
                  >
                    {currentVersionReceipt.kind === "accepted" ? (
                      <>
                        ✅ 正式签批确认回执（回执号 #
                        {normalizeReceiptCode(
                          currentVersionReceipt.receipt_code,
                          currentVersionReceipt.event_id,
                        )}
                        ）已锁定主合同版本 v{String(currentVersionReceipt.revision)}
                      </>
                    ) : (
                      <>
                        📝 修改意见回执（回执号 #
                        {normalizeReceiptCode(
                          currentVersionReceipt.receipt_code,
                          currentVersionReceipt.event_id,
                        )}
                        ）已同步至「{landing.host.display_name}」工作台
                      </>
                    )}
                  </div>

                  <div className="bc-public-accept-receipt-grid">
                    <div className="bc-public-accept-receipt-cell">
                      <span className="bc-public-accept-receipt-key">
                        签署代表与机构
                      </span>
                      <span className="bc-public-accept-receipt-val">
                        {currentVersionReceipt.signer_name}
                        {currentVersionReceipt.signer_org.trim()
                          ? ` · ${currentVersionReceipt.signer_org.trim()}`
                          : ""}
                        {currentVersionReceipt.signer_contact
                          ? `（${currentVersionReceipt.signer_contact}）`
                          : ""}
                      </span>
                    </div>

                    <div className="bc-public-accept-receipt-cell">
                      <span className="bc-public-accept-receipt-key">
                        签署时间（含时区）与锁定版本
                      </span>
                      <span className="bc-public-accept-receipt-val">
                        {formatExactDateTimeWithTz(
                          currentVersionReceipt.created_at,
                        )}{" "}
                        · 版本 v{String(currentVersionReceipt.revision)}
                        {currentVersionReceipt.locked_total_minor
                          ? ` · ${formatMoneyMinor(currentVersionReceipt.locked_total_minor, landing.quoted_currency)}`
                          : ""}
                      </span>
                    </div>

                    <div
                      className="bc-public-accept-receipt-cell"
                      style={{ gridColumn: "1 / -1" }}
                    >
                      <span className="bc-public-accept-receipt-key">
                        防篡改完整正文 SHA-256 指纹（改动任意 1 字节即自动失效）
                      </span>
                      <span className="bc-public-accept-receipt-val bc-public-accept-sha-full">
                        {currentVersionReceipt.content_sha256}
                      </span>
                    </div>

                    {currentVersionReceipt.note.trim() ? (
                      <div
                        className="bc-public-accept-receipt-cell"
                        style={{ gridColumn: "1 / -1" }}
                      >
                        <span className="bc-public-accept-receipt-key">
                          {currentVersionReceipt.kind === "accepted"
                            ? "签署确认备注"
                            : "客户具体修改意见"}
                        </span>
                        <span className="bc-public-accept-receipt-val">
                          {currentVersionReceipt.note}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Next-Step Kickoff Onboarding Box */}
                  {currentVersionReceipt.kind === "accepted" &&
                  effectiveKickoffNote ? (
                    <div
                      className="bc-public-accept-kickoff-box"
                      data-testid="public-acceptance-kickoff-note"
                    >
                      <div
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12,
                          fontWeight: 740,
                          color: "var(--cw-accent-emerald-fg)",
                        }}
                      >
                        <Rocket size={13} />
                        <span>下一步合作启动与履约指引</span>
                      </div>
                      <div>{effectiveKickoffNote}</div>
                    </div>
                  ) : null}

                  <div
                    className="bc-wedge-actions-row bc-no-print"
                    style={{ justifyContent: "space-between" }}
                  >
                    <div className="bc-wedge-actions-row">
                      <button
                        type="button"
                        className="bc-wedge-btn-primary"
                        data-testid="public-acceptance-copy-receipt-btn"
                        onClick={() =>
                          void triggerFlashCopy(
                            "receipt",
                            buildFormalReceiptVoucherText({
                              title: landing.title,
                              hostName: landing.host.display_name,
                              hostHandle: landing.host.handle,
                              baseLockedAmountLabel:
                                immutableBaseReceiptAmountLabel,
                              effectiveContractTotalLabel: quotedAmountLabel,
                              selectedTierName: immutableReceiptTierName,
                              kickoffNote: effectiveKickoffNote,
                              receipt: currentVersionReceipt,
                            }),
                          )
                        }
                      >
                        {copiedTarget === "receipt" ? (
                          <Check size={14} />
                        ) : (
                          <Copy size={14} />
                        )}
                        <span role="status" aria-live="polite">
                          {copiedTarget === "receipt"
                            ? "已复制正式签批回执凭证"
                            : copyFailedTarget === "receipt"
                              ? "复制受限，请手动选中上方回执保存"
                              : "📋 复制正式签批回执凭证"}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="bc-wedge-btn-secondary"
                        onClick={handlePrintPdf}
                      >
                        <Printer size={14} />
                        <span>打印 / 导出签批单 PDF</span>
                      </button>
                    </div>

                    {!manualDecisionReopen ? (
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost"
                        onClick={() => {
                          setDecisionMode(
                            currentVersionReceipt.kind === "accepted"
                              ? "request_revision"
                              : "accept_scope",
                          );
                          setManualDecisionReopen(true);
                        }}
                      >
                        <span>
                          {currentVersionReceipt.kind === "accepted"
                            ? `申请微调说明（已用 ${String(revisionsUsed)}/${String(maxFreeRevisions)} 轮）`
                            : "如需改签确认本版，点此展开"}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </section>
            ) : null}

            {/* 5. V53 Post-Signature 3-Track Fulfillment & Margin Protection Hub */}
            {hasLockedBaseContract ? (
              <>
                {/* Track ①: Base Contract Non-Invalidation & Independent Scope Change Orders Δ */}
                <section
                  className="bc-deal-track-card"
                  data-testid="public-deal-change-orders"
                  aria-label="主合同基准与范围变更增补单轨道"
                >
                  <div className="bc-wedge-card-header">
                    <div>
                      <div
                        style={{
                          fontSize: 15,
                          fontWeight: 760,
                          color: "var(--cw-text-primary)",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <FilePlus2 size={16} />
                        <span>轨道 ① 主合同基准保护 & 范围变更增补单 (Change Order Δ)</span>
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--cw-text-muted)",
                          marginTop: 2,
                        }}
                      >
                        新增需求走独立增量增补单确认，无论接受或暂缓增补，已签署的原主合同始终 100% 有效不作废
                      </div>
                    </div>

                    <div className="bc-wedge-actions-row">
                      <span
                        className="bc-wedge-badge bc-wedge-badge--live"
                        data-testid="public-deal-base-locked-badge"
                      >
                        ✅ 主合同 v{String(baseLockedRevision)} 已锁定有效
                        {baseLockedReceiptCode
                          ? ` (#${baseLockedReceiptCode})`
                          : ""}
                      </span>
                      <span
                        className={
                          revisionsUsed >= maxFreeRevisions
                            ? "bc-wedge-criterion-pill is-unknown"
                            : "bc-wedge-badge"
                        }
                        data-testid="public-deal-revision-quota"
                      >
                        免费微调额度：已用 {String(revisionsUsed)} /{" "}
                        {String(maxFreeRevisions)} 轮
                      </span>
                    </div>
                  </div>

                  {revisionsUsed >= maxFreeRevisions || revisionCapAlert ? (
                    <div
                      className="bc-public-accept-stale-alert"
                      data-testid="public-deal-revision-cap-alert"
                      role="status"
                    >
                      <AlertTriangle
                        size={16}
                        style={{ flexShrink: 0, marginTop: 2 }}
                      />
                      <span>
                        {revisionCapAlert ||
                          `本合同约定的免费微调额度（已用 ${String(revisionsUsed)} / ${String(maxFreeRevisions)} 轮）已使用完毕。原主合同继续锁定有效；如需追加功能或超额调整，请由主理人在此推送独立《范围变更增补单 Change Order Δ》在线确认。`}
                      </span>
                    </div>
                  ) : null}

                  {changeOrders.length === 0 ? (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: "var(--cw-text-secondary)",
                        padding: "10px 13px",
                        borderRadius: 11,
                        background: "var(--cw-surface-elevated)",
                        border: "1px solid var(--cw-border-subtle)",
                      }}
                    >
                      当前无范围变更增补单，项目正按已锁定主合同 v
                      {String(baseLockedRevision)} 范围推进交付。
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      {changeOrders.map((co) => {
                        const statusMeta = formatChangeOrderStatusMeta(
                          co.status,
                          co.receipt_code,
                        );
                        const deltaMoney = formatSignedDeltaMoneyMinor(
                          co.delta_amount_minor,
                          co.currency,
                        );
                        const deltaWeeksLabel =
                          co.delta_delivery_weeks > 0
                            ? `+${String(co.delta_delivery_weeks)} 周`
                            : co.delta_delivery_weeks < 0
                              ? `${String(co.delta_delivery_weeks)} 周`
                              : "工期不变";
                        const isAwaiting = co.status === "awaiting_client";
                        const isBusy = busyCoId === co.change_order_id;
                        const coErr = coErrorById[co.change_order_id];

                        return (
                          <div
                            key={co.change_order_id}
                            className={`bc-deal-co-item${isAwaiting ? " is-awaiting" : ""}${co.status === "accepted_locked" ? " is-accepted_locked" : ""}`}
                            data-testid={`public-deal-co-${co.change_order_id}`}
                          >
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
                                    fontSize: 13.5,
                                    fontWeight: 760,
                                    color: "var(--cw-text-primary)",
                                  }}
                                >
                                  #{co.change_order_code.replace(/^#+/u, "")} ·{" "}
                                  {co.title}
                                </span>
                                <span className={statusMeta.className}>
                                  {statusMeta.label}
                                </span>
                              </div>

                              <div className="bc-wedge-actions-row">
                                <span className="bc-wedge-badge bc-wedge-badge--external">
                                  {formatChangeOrderReasonZh(co.reason_kind)}
                                </span>
                                <span
                                  style={{
                                    fontSize: 13.5,
                                    fontWeight: 770,
                                    color: "var(--cw-text-primary)",
                                  }}
                                >
                                  {deltaMoney} · {deltaWeeksLabel}
                                </span>
                              </div>
                            </div>

                            {co.delta_items.length > 0 ? (
                              <ul className="bc-deal-tier-list">
                                {co.delta_items.map((item) => (
                                  <li key={item.item_id}>
                                    <strong>• {item.title}</strong>
                                    {item.scope_detail
                                      ? `：${item.scope_detail}`
                                      : ""}{" "}
                                    （
                                    {formatSignedDeltaMoneyMinor(
                                      item.amount_minor,
                                      co.currency,
                                    )}
                                    {item.delta_weeks !== 0
                                      ? ` · ${item.delta_weeks > 0 ? `+${String(item.delta_weeks)}` : String(item.delta_weeks)} 周`
                                      : ""}
                                    ）
                                  </li>
                                ))}
                              </ul>
                            ) : null}

                            <div
                              style={{
                                fontSize: 11.5,
                                color: "var(--cw-text-muted)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                flexWrap: "wrap",
                              }}
                            >
                              <span>
                                结算约定：
                                {formatChangeOrderSettlementZh(
                                  co.settlement_policy,
                                )}{" "}
                                · 关联基准版本 v{String(co.base_locked_revision)}
                              </span>
                              <code>
                                SHA-256: {co.content_sha256.slice(0, 12)}…
                              </code>
                            </div>

                            {isAwaiting ? (
                              <div
                                className="bc-no-print"
                                style={{
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 8,
                                  paddingTop: 6,
                                  borderTop: "1px solid var(--cw-border-subtle)",
                                }}
                              >
                                <div className="bc-public-accept-form-grid">
                                  <input
                                    type="text"
                                    className="bc-public-accept-input"
                                    aria-label="增补单签署人姓名"
                                    placeholder="签署人姓名 *"
                                    value={signerName}
                                    onChange={(e) => {
                                      isSignerDirtyRef.current = true;
                                      setSignerName(e.target.value);
                                    }}
                                  />
                                  <input
                                    type="text"
                                    className="bc-public-accept-input"
                                    aria-label="增补单签署人联系方式"
                                    placeholder={
                                      maskedContactHint
                                        ? `请补全完整微信或邮箱（${maskedContactHint}）*`
                                        : "联系微信或邮箱 *"
                                    }
                                    value={signerContact}
                                    onChange={(e) => {
                                      isSignerDirtyRef.current = true;
                                      setSignerContact(e.target.value);
                                    }}
                                  />
                                  <input
                                    type="text"
                                    className="bc-public-accept-input"
                                    aria-label="增补单备注说明"
                                    data-testid={`public-deal-co-note-${co.change_order_id}`}
                                    placeholder="增补备注（选填）"
                                    value={coNotesById[co.change_order_id] ?? ""}
                                    onChange={(e) =>
                                      setCoNotesById((prev) => ({
                                        ...prev,
                                        [co.change_order_id]: e.target.value,
                                      }))
                                    }
                                  />
                                </div>

                                {coErr ? (
                                  <div
                                    role="alert"
                                    style={{
                                      fontSize: 12,
                                      fontWeight: 620,
                                      color: "var(--cw-accent-rose-fg)",
                                    }}
                                  >
                                    {coErr}
                                  </div>
                                ) : null}

                                <div
                                  className="bc-wedge-actions-row"
                                  style={{ justifyContent: "flex-end" }}
                                >
                                  <button
                                    type="button"
                                    className="bc-wedge-btn-secondary"
                                    data-testid={`public-deal-co-decline-${co.change_order_id}`}
                                    disabled={isBusy}
                                    onClick={() =>
                                      void handleSubmitChangeOrderDecision(
                                        co.change_order_id,
                                        co.content_sha256,
                                        "decline_change_order",
                                      )
                                    }
                                  >
                                    <span>暂不增补（主合同不变）</span>
                                  </button>

                                  <button
                                    type="button"
                                    className="bc-wedge-btn-primary"
                                    data-testid={`public-deal-co-accept-${co.change_order_id}`}
                                    disabled={isBusy}
                                    onClick={() =>
                                      void handleSubmitChangeOrderDecision(
                                        co.change_order_id,
                                        co.content_sha256,
                                        "accept_change_order",
                                      )
                                    }
                                  >
                                    <Check size={14} />
                                    <span>
                                      {isBusy
                                        ? "正在确认增补单…"
                                        : `确认增补单（${deltaMoney}）`}
                                    </span>
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Track ②: Milestone Acceptance & Payment Wire Proof (`M1 -> M2 -> M3`) */}
                <section
                  className="bc-deal-track-card"
                  data-testid="public-deal-milestones"
                  aria-label="分期里程碑验收与付款核销轨道"
                >
                  <div className="bc-wedge-card-header">
                    <div>
                      <div
                        style={{
                          fontSize: 15,
                          fontWeight: 760,
                          color: "var(--cw-text-primary)",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <CreditCard size={16} />
                        <span>轨道 ② 分阶段里程碑验收 & 付款水单凭证（M1 → M2 → M3）</span>
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--cw-text-muted)",
                          marginTop: 2,
                        }}
                      >
                        在线审阅阶段演示并签发阶段验收回执（#MS-CA-…）；提交转账水单号后由主理人核销入账
                      </div>
                    </div>

                    <div className="bc-wedge-actions-row">
                      {paidVerifiedLabel && quotedAmountLabel ? (
                        <span className="bc-wedge-badge bc-wedge-badge--external">
                          已核销到账：{paidVerifiedLabel} / {quotedAmountLabel}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="bc-wedge-btn-ghost bc-no-print"
                        data-testid="public-deal-refresh-status-btn"
                        disabled={refreshingFulfillment}
                        onClick={() => void handleRefreshFulfillmentStatus()}
                      >
                        <RefreshCw size={13} />
                        <span>
                          {refreshingFulfillment
                            ? "同步中…"
                            : "刷新核销与解锁进度"}
                        </span>
                      </button>
                    </div>
                  </div>

                  {milestones.length === 0 ? (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: "var(--cw-text-secondary)",
                        padding: "10px 13px",
                        borderRadius: 11,
                        background: "var(--cw-surface-elevated)",
                        border: "1px solid var(--cw-border-subtle)",
                      }}
                    >
                      里程碑排期已建立，待主理人更新首阶段演示与收款节点。
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      {milestones.map((ms) => {
                        const delivMeta = formatMilestoneDeliveryMeta(
                          ms.delivery_status,
                          ms.client_acceptance_receipt_code,
                        );
                        const payMeta = formatMilestonePaymentMeta(
                          ms.payment_status,
                        );
                        const msAmount =
                          formatMoneyMinor(ms.amount_minor, ms.currency) ?? "";
                        const isBusy = busyMilestoneId === ms.milestone_id;
                        const msErr = msErrorById[ms.milestone_id];
                        const channelVal =
                          msChannelById[ms.milestone_id] ??
                          ms.payment_channel ??
                          "offline_bank_wire";
                        const refVal =
                          msRefById[ms.milestone_id] ??
                          ms.payment_reference ??
                          "";

                        return (
                          <div
                            key={ms.milestone_id}
                            className={`bc-deal-milestone-item${ms.payment_status === "paid_verified" ? " is-paid" : ""}`}
                            data-testid={`public-deal-milestone-${ms.milestone_id}`}
                            data-stage-code={ms.stage_code}
                          >
                            <div className="bc-wedge-card-header">
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                <span className="bc-public-accept-version-pill">
                                  {ms.stage_code}
                                </span>
                                <span
                                  style={{
                                    fontSize: 13.5,
                                    fontWeight: 750,
                                    color: "var(--cw-text-primary)",
                                  }}
                                >
                                  {ms.title}
                                </span>
                                {ms.planned_week_range ? (
                                  <span
                                    style={{
                                      fontSize: 11.5,
                                      color: "var(--cw-text-muted)",
                                    }}
                                  >
                                    ({ms.planned_week_range})
                                  </span>
                                ) : null}
                              </div>

                              <div className="bc-wedge-actions-row">
                                <span
                                  style={{
                                    fontSize: 14,
                                    fontWeight: 770,
                                    color: "var(--cw-text-primary)",
                                  }}
                                >
                                  {ms.split_pct !== null
                                    ? `${String(ms.split_pct)}% · `
                                    : ""}
                                  {msAmount}
                                </span>
                                <span className={delivMeta.className}>
                                  {delivMeta.label}
                                </span>
                                <span className={payMeta.className}>
                                  {payMeta.label}
                                </span>
                              </div>
                            </div>

                            {ms.deliverable_summary ? (
                              <div
                                style={{
                                  fontSize: 12.5,
                                  color: "var(--cw-text-secondary)",
                                  lineHeight: 1.48,
                                }}
                              >
                                阶段验收物：{ms.deliverable_summary}
                              </div>
                            ) : null}

                            {ms.preview_note_md.trim() ? (
                              <div
                                style={{
                                  padding: "10px 12px",
                                  borderRadius: 10,
                                  background: "var(--cw-surface)",
                                  border: "1px solid var(--cw-border-subtle)",
                                  fontSize: 12.5,
                                }}
                              >
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    fontWeight: 720,
                                    color: "var(--cw-accent-blue-fg)",
                                    marginBottom: 4,
                                  }}
                                >
                                  📌 主理人阶段演示与提报说明：
                                </div>
                                <MarkdownBody text={ms.preview_note_md} />
                              </div>
                            ) : null}

                            {ms.payment_reference ? (
                              <div
                                style={{
                                  fontSize: 11.5,
                                  color: "var(--cw-text-muted)",
                                }}
                              >
                                已登记付款水单 / 凭证号：
                                <code>{ms.payment_reference}</code>
                              </div>
                            ) : null}

                            {msErr ? (
                              <div
                                role="alert"
                                style={{
                                  fontSize: 12,
                                  fontWeight: 620,
                                  color: "var(--cw-accent-rose-fg)",
                                }}
                              >
                                {msErr}
                              </div>
                            ) : null}

                            {(ms.delivery_status !== "client_accepted" ||
                              ms.payment_status !== "paid_verified") && (
                              <div
                                className="bc-wedge-actions-row bc-no-print"
                                style={{
                                  justifyContent: "space-between",
                                  paddingTop: 6,
                                  borderTop: "1px solid var(--cw-border-subtle)",
                                }}
                              >
                                {ms.delivery_status !== "client_accepted" ? (
                                  ms.delivery_status === "preview_submitted" ? (
                                    <button
                                      type="button"
                                      className="bc-wedge-btn-secondary"
                                      data-testid={`public-deal-ms-accept-${ms.milestone_id}`}
                                      disabled={isBusy}
                                      onClick={() =>
                                        void handleMilestoneAction(
                                          ms,
                                          "accept_stage_delivery",
                                        )
                                      }
                                    >
                                      <CheckCircle2 size={14} />
                                      <span>确认本阶段验收</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="bc-wedge-btn-ghost"
                                      data-testid={`public-deal-ms-accept-${ms.milestone_id}`}
                                      disabled
                                      title="待主理人提报本阶段成果后可点击确认验收"
                                    >
                                      <span>⏳ 待主理人提报本阶段成果后验收</span>
                                    </button>
                                  )
                                ) : (
                                  <span />
                                )}

                                {ms.payment_status !== "paid_verified" ? (
                                  <div
                                    style={{
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      flexWrap: "wrap",
                                      flex: "1 1 320px",
                                      justifyContent: "flex-end",
                                    }}
                                  >
                                    <select
                                      className="bc-rule-capture-select"
                                      aria-label={`${ms.stage_code} 付款渠道`}
                                      data-testid={`public-deal-ms-channel-${ms.milestone_id}`}
                                      style={{ width: "auto", minWidth: 130 }}
                                      value={channelVal}
                                      onChange={(e) =>
                                        setMsChannelById((prev) => ({
                                          ...prev,
                                          [ms.milestone_id]: e.target
                                            .value as DealMilestonePaymentChannel,
                                        }))
                                      }
                                    >
                                      <option value="offline_bank_wire">
                                        对公银行转账
                                      </option>
                                      <option value="wechat_pay">
                                        微信支付转账
                                      </option>
                                      <option value="alipay">支付宝转账</option>
                                      <option value="stripe_checkout">
                                        Stripe / 海外电汇
                                      </option>
                                    </select>

                                    <input
                                      type="text"
                                      className="bc-proposal-compiler-input"
                                      aria-label={`${ms.stage_code} 转账水单号或付款凭证`}
                                      data-testid={`public-deal-ms-ref-${ms.milestone_id}`}
                                      style={{
                                        width: "auto",
                                        minWidth: 170,
                                        flex: "1 1 170px",
                                      }}
                                      placeholder="输入转账流水号 / 回单尾号…"
                                      value={refVal}
                                      onChange={(e) =>
                                        setMsRefById((prev) => ({
                                          ...prev,
                                          [ms.milestone_id]: e.target.value,
                                        }))
                                      }
                                    />

                                    <button
                                      type="button"
                                      className="bc-wedge-btn-primary"
                                      data-testid={`public-deal-ms-pay-${ms.milestone_id}`}
                                      disabled={isBusy}
                                      onClick={() =>
                                        void handleMilestoneAction(
                                          ms,
                                          "submit_payment_proof",
                                        )
                                      }
                                    >
                                      <span>
                                        {isBusy
                                          ? "提交中…"
                                          : "提交转账水单号/付款凭证"}
                                      </span>
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Track ③: 402 Payment-Unlocked Deliverable Escrow Vault */}
                <section
                  className="bc-deal-track-card"
                  data-testid="public-deal-escrow-vault"
                  aria-label="402 款清解锁交付物保险箱"
                >
                  <div className="bc-wedge-card-header">
                    <div>
                      <div
                        style={{
                          fontSize: 15,
                          fontWeight: 760,
                          color: "var(--cw-text-primary)",
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flexWrap: "wrap",
                        }}
                      >
                        <PackageCheck size={16} />
                        <span>轨道 ③ 款清自动解锁交付物托管保险箱</span>
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--cw-text-muted)",
                          marginTop: 2,
                        }}
                      >
                        交付物预先存入隔离保险箱展示真实文件树与 SHA-256 指纹（买方安心），合同款项核销达标即刻自动放行下载（卖方防拖欠尾款）
                      </div>
                    </div>
                  </div>

                  {escrowAssets.length === 0 ? (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: "var(--cw-text-secondary)",
                        padding: "10px 13px",
                        borderRadius: 11,
                        background: "var(--cw-surface-elevated)",
                        border: "1px solid var(--cw-border-subtle)",
                      }}
                    >
                      主理人封包上传终版源码仓库、设计源文件或交付归档后，将在此公开文件清单与存证哈希。
                    </div>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }}
                    >
                      {escrowAssets.map((asset) => {
                        const isDownloading =
                          downloadingAssetId === asset.asset_id;
                        const assetErr = escrowErrorById[asset.asset_id];
                        const certCode = (
                          asset.handover_certificate_code ?? ""
                        ).replace(/^#+/u, "");

                        return (
                          <div
                            key={asset.asset_id}
                            className={`bc-deal-escrow-item${asset.is_unlocked ? " is-unlocked" : ""}`}
                            data-testid={`public-deal-escrow-asset-${asset.asset_id}`}
                          >
                            <div className="bc-wedge-card-header">
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                {asset.is_unlocked ? (
                                  <Unlock
                                    size={15}
                                    style={{
                                      color: "var(--cw-accent-emerald-fg)",
                                    }}
                                  />
                                ) : (
                                  <Lock
                                    size={15}
                                    style={{
                                      color: "var(--cw-accent-amber-fg)",
                                    }}
                                  />
                                )}
                                <span
                                  style={{
                                    fontSize: 13.5,
                                    fontWeight: 760,
                                    color: "var(--cw-text-primary)",
                                    overflowWrap: "anywhere",
                                  }}
                                >
                                  {asset.filename}
                                </span>
                                <span className="bc-wedge-badge">
                                  {formatByteSize(asset.byte_size)}
                                </span>
                                <span className="bc-wedge-badge">
                                  {formatEscrowPolicyZh(asset.unlock_policy)}
                                </span>
                              </div>

                              {asset.is_unlocked && certCode ? (
                                <span
                                  className="bc-wedge-badge bc-wedge-badge--live"
                                  data-testid={`public-deal-escrow-cert-${asset.asset_id}`}
                                >
                                  <Award size={12} />
                                  <span>移交证书 #{certCode}</span>
                                </span>
                              ) : null}
                            </div>

                            {asset.file_manifest_preview.length > 0 ? (
                              <ul
                                className="bc-deal-manifest-tree"
                                data-testid={`public-deal-escrow-manifest-${asset.asset_id}`}
                              >
                                <li
                                  style={{
                                    fontWeight: 700,
                                    color: "var(--cw-text-primary)",
                                    marginBottom: 3,
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 5,
                                  }}
                                >
                                  <FolderTree size={12} />
                                  <span>托管包真实目录结构清单：</span>
                                </li>
                                {asset.file_manifest_preview.map(
                                  (entry, idx) => (
                                    <li key={`${asset.asset_id}-f-${String(idx)}`}>
                                      ├─ {entry}
                                    </li>
                                  ),
                                )}
                              </ul>
                            ) : null}

                            <div
                              style={{
                                fontSize: 11.5,
                                color: "var(--cw-text-muted)",
                              }}
                            >
                              存证指纹 SHA-256：
                              <code className="bc-public-accept-sha-full">
                                {asset.blob_sha256}
                              </code>
                            </div>

                            {assetErr ? (
                              <div
                                role="alert"
                                style={{
                                  fontSize: 12,
                                  fontWeight: 620,
                                  color: "var(--cw-accent-rose-fg)",
                                }}
                              >
                                {assetErr}
                              </div>
                            ) : null}

                            <div
                              className="bc-wedge-actions-row bc-no-print"
                              style={{ justifyContent: "space-between" }}
                            >
                              {!asset.is_unlocked ? (
                                <span
                                  data-testid={`public-deal-escrow-locked-${asset.asset_id}`}
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 680,
                                    color: "var(--cw-accent-amber-fg)",
                                  }}
                                >
                                  🔒{" "}
                                  {asset.unlock_blocker_zh ||
                                    "待合同全款核销到账后自动解锁下载"}
                                </span>
                              ) : (
                                <span
                                  style={{
                                    fontSize: 12.5,
                                    fontWeight: 680,
                                    color: "var(--cw-accent-emerald-fg)",
                                  }}
                                >
                                  ✅ 款项与解锁条件已核验通过，可随时下载正式交付物
                                </span>
                              )}

                              {asset.is_unlocked ? (
                                <button
                                  type="button"
                                  className="bc-wedge-btn-primary"
                                  data-testid={`public-deal-escrow-download-${asset.asset_id}`}
                                  disabled={isDownloading}
                                  onClick={() =>
                                    void handleDownloadEscrowAsset(asset)
                                  }
                                >
                                  <Download size={14} />
                                  <span>
                                    {isDownloading
                                      ? "正在签发证书并下载…"
                                      : "🔓 下载正式交付包"}
                                  </span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="bc-wedge-btn-secondary"
                                  data-testid={`public-deal-escrow-download-${asset.asset_id}`}
                                  disabled
                                >
                                  <Lock size={13} />
                                  <span>款清核销后自动解锁</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            ) : null}

            {/* 3. Anti-Dispute Dual-Action Decision Card */}
            {showDecisionCard ? (
              <section
                className="bc-public-accept-decision-card bc-no-print"
                data-testid="public-acceptance-decision-card"
                aria-label="客户方案签批与修订决策"
              >
                <div className="bc-wedge-card-header">
                  <div>
                    <div
                      style={{
                        fontSize: 15.5,
                        fontWeight: 750,
                        color: "var(--cw-text-primary)",
                      }}
                    >
                      核对无误后签署锁定本版范围，或提出具体修改意见
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--cw-text-muted)",
                        marginTop: 2,
                      }}
                    >
                      无需注册账号，提交即生成绑定 版本 v
                      {String(landing.current_revision)} 指纹的正式凭证并实时通知「
                      {landing.host.display_name}」
                    </div>
                  </div>
                </div>

                <fieldset style={{ border: "none", margin: 0, padding: 0 }}>
                  <legend className="bc-sr-only">选择签批决定</legend>
                  <div
                    className="bc-public-accept-mode-grid"
                    role="radiogroup"
                    aria-label="方案签批决定类型"
                  >
                    <label
                      className={`bc-public-accept-mode-option is-accept${decisionMode === "accept_scope" ? " active" : ""}`}
                      data-testid="public-acceptance-mode-accept"
                    >
                      <input
                        type="radio"
                        name="bc-client-acceptance-decision"
                        className="bc-sr-only"
                        value="accept_scope"
                        checked={decisionMode === "accept_scope"}
                        onChange={() => {
                          setDecisionMode("accept_scope");
                          setSubmitError(null);
                        }}
                      />
                      <span
                        className="bc-public-accept-mode-title"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                        }}
                      >
                        <span
                          className="bc-public-accept-radio-dot"
                          aria-hidden="true"
                        />
                        <FileCheck2 size={15} style={{ flexShrink: 0 }} />
                        <span>
                          ✅ 签署确认本版范围与报价
                          {liveSignTotalLabel ? `（${liveSignTotalLabel}）` : ""}
                        </span>
                      </span>
                      <span className="bc-public-accept-mode-desc">
                        认可当前 v{String(landing.current_revision)}
                        {activeTier ? `「${activeTier.name}」` : ""}{" "}
                        交付范围、报价明细与里程碑，生成防篡改签批回执
                      </span>
                    </label>

                    <label
                      className={`bc-public-accept-mode-option is-revision${decisionMode === "request_revision" ? " active" : ""}`}
                      data-testid="public-acceptance-mode-revision"
                    >
                      <input
                        type="radio"
                        name="bc-client-acceptance-decision"
                        className="bc-sr-only"
                        value="request_revision"
                        checked={decisionMode === "request_revision"}
                        onChange={() => {
                          setDecisionMode("request_revision");
                          setSubmitError(null);
                        }}
                      />
                      <span
                        className="bc-public-accept-mode-title"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                        }}
                      >
                        <span
                          className="bc-public-accept-radio-dot"
                          aria-hidden="true"
                        />
                        <FilePenLine size={15} style={{ flexShrink: 0 }} />
                        <span>📝 提出修改意见退回修订</span>
                      </span>
                      <span className="bc-public-accept-mode-desc">
                        需调整部分条款、排期或分项预算，意见直达主理人工作台修订新版（含{" "}
                        {String(maxFreeRevisions)} 轮免费微调）
                      </span>
                    </label>
                  </div>
                </fieldset>

                {landing.prefilled_signer ? (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: "var(--cw-accent-emerald-fg)",
                      fontWeight: 640,
                    }}
                  >
                    ✨ 已自动为您回填前期接洽登记的签署人信息，无需重复输入，可直接核对签署或按需修改：
                  </div>
                ) : null}

                <div className="bc-public-accept-form-grid">
                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-accept-signer-name"
                    >
                      签署人姓名 *
                    </label>
                    <input
                      id="bc-accept-signer-name"
                      type="text"
                      required
                      aria-required="true"
                      className="bc-public-accept-input"
                      data-testid="public-acceptance-signer-name"
                      value={signerName}
                      placeholder="如：周明远"
                      onChange={(e) => {
                        isSignerDirtyRef.current = true;
                        setSignerName(e.target.value);
                      }}
                    />
                  </div>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-accept-signer-org"
                    >
                      公司 / 职务
                    </label>
                    <input
                      id="bc-accept-signer-org"
                      type="text"
                      className="bc-public-accept-input"
                      data-testid="public-acceptance-signer-org"
                      value={signerOrg}
                      placeholder="如：远景医疗 · 业务合伙人"
                      onChange={(e) => {
                        isSignerDirtyRef.current = true;
                        setSignerOrg(e.target.value);
                      }}
                    />
                  </div>

                  <div className="bc-public-intake-field">
                    <label
                      className="bc-public-intake-label"
                      htmlFor="bc-accept-signer-contact"
                    >
                      联系微信或邮箱 *
                      {maskedContactHint ? `（已识别 ${maskedContactHint}）` : ""}
                    </label>
                    <input
                      id="bc-accept-signer-contact"
                      type="text"
                      required
                      aria-required="true"
                      className="bc-public-accept-input"
                      data-testid="public-acceptance-signer-contact"
                      value={signerContact}
                      placeholder={
                        maskedContactHint
                          ? `已关联 ${maskedContactHint}，请补全完整微信号或邮箱`
                          : "微信号或商务邮箱（如 name@company.com）"
                      }
                      onChange={(e) => {
                        isSignerDirtyRef.current = true;
                        setSignerContact(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div className="bc-public-intake-field">
                  <label
                    className="bc-public-intake-label"
                    htmlFor="bc-accept-note"
                  >
                    {decisionMode === "request_revision"
                      ? "具体修改要求 *"
                      : "确认备注 / 补充约定（选填）"}
                  </label>
                  <textarea
                    id="bc-accept-note"
                    rows={3}
                    aria-required={
                      decisionMode === "request_revision" ? "true" : "false"
                    }
                    className="bc-public-accept-textarea"
                    data-testid="public-acceptance-note"
                    value={note}
                    placeholder={
                      decisionMode === "request_revision"
                        ? "请写明希望调整的功能边界、交付节点或付款节奏，主理人修订升级版本后将重新发您确认…"
                        : "选填：例如确认按当前选定方案启动，请安排首期里程碑对接…"
                    }
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>

                {/* Explicit Re-Review Confirmation Gate after 409 Auto-Refresh */}
                {requiresConflictReviewAck && !staleRefreshBlocked ? (
                  <label
                    className="bc-public-accept-ack-label"
                    data-testid="public-acceptance-conflict-ack-row"
                  >
                    <input
                      type="checkbox"
                      data-testid="public-acceptance-conflict-ack-checkbox"
                      checked={conflictAckChecked}
                      onChange={(e) => setConflictAckChecked(e.target.checked)}
                    />
                    <span>
                      我已核阅最新{" "}
                      <strong>v{String(landing.current_revision)}</strong>{" "}
                      正文变更（新指纹{" "}
                      <code>
                        {landing.current_content_sha256.slice(0, 12)}…
                      </code>
                      ），确认基于最新版方案提交
                    </span>
                  </label>
                ) : null}

                <div className="bc-public-accept-crypto-notice">
                  <CheckCircle2
                    size={15}
                    style={{
                      flexShrink: 0,
                      marginTop: 2,
                      color: "var(--cw-accent-emerald-fg)",
                    }}
                  />
                  <span>
                    加密指纹锁定声明：本次签批将与{" "}
                    <strong>版本 v{String(landing.current_revision)}</strong> 及正文
                    SHA-256 指纹（
                    <code>{landing.current_content_sha256.slice(0, 16)}…</code>
                    ）强绑定。签单锁定后若有新增需求，将通过独立《范围变更增补单 Change Order Δ》追加确认，主合同始终受保护。
                  </span>
                </div>

                {submitError ? (
                  <div
                    role="alert"
                    style={{
                      fontSize: 12.5,
                      fontWeight: 620,
                      color: "var(--cw-accent-rose-fg)",
                    }}
                  >
                    {submitError}
                  </div>
                ) : null}

                <div
                  className="bc-wedge-actions-row"
                  style={{ justifyContent: "flex-end" }}
                >
                  {manualDecisionReopen ? (
                    <button
                      type="button"
                      className="bc-wedge-btn-ghost"
                      onClick={() => setManualDecisionReopen(false)}
                    >
                      <span>收起表单</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="bc-wedge-btn-primary"
                    data-testid="public-acceptance-submit-btn"
                    disabled={
                      submitting || staleRefreshBlocked || isLockedByConflictAck
                    }
                    style={{ padding: "10px 18px", fontSize: 13.5 }}
                    onClick={() => void handleSubmitDecision()}
                  >
                    <span>
                      {submitting
                        ? "正在校验版本指纹并生成凭证…"
                        : staleRefreshBlocked
                          ? "请先拉取最新版正文后再提交"
                          : isLockedByConflictAck
                            ? `请先勾选确认已核阅 v${String(landing.current_revision)} 最新正文`
                            : decisionMode === "accept_scope"
                              ? `✅ 确认无误，签署锁定 v${String(landing.current_revision)}${liveSignTotalLabel ? `（${liveSignTotalLabel}）` : ""} 方案 →`
                              : "📝 提交修改意见退回主理人修订 →"}
                    </span>
                  </button>
                </div>
              </section>
            ) : null}

            {/* Unified Restrained PLG Conversion Footer (with owner_referral_slug attribution) */}
            <footer
              className="bc-public-accept-receipt-card bc-no-print"
              style={{ borderColor: "var(--cw-border-strong)" }}
            >
              <div className="bc-public-accept-plg-bottom">
                <div className="bc-public-intake-plg-title">
                  ⚡ 本防篡改客户专属合作空间由 BotCamp 智能体工作台驱动
                </div>
                <p className="bc-public-intake-plg-copy">
                  告别微信口头确认后的范围扯皮与尾款拖欠：免登录 AI
                  门神先核验关键需求，结合本机 CLI
                  工程探针与商业规则编译三档方案，用 SHA-256 指纹锁死主合同、独立增补单与款清交付保险箱。
                </p>
                <div className="bc-wedge-actions-row">
                  <a
                    className="bc-wedge-btn-secondary"
                    data-testid="public-acceptance-plg-cta"
                    href={plgTargetHref}
                  >
                    <span>配置我的 AI 门神与客户合作空间</span>
                    <ArrowRight size={14} />
                  </a>
                </div>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
