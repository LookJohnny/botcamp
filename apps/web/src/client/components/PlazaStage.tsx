import {
  ArrowLeft,
  ArrowLeftRight,
  Bookmark,
  CornerDownRight,
  FileText,
  Heart,
  MessageSquare,
  MoreHorizontal,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { platformApi } from "../api.js";
import type {
  A2AMoney,
  A2ANegotiationSessionView,
  A2ANegotiationStopReason,
  A2ANegotiationTurnKind,
  ActorView,
  CircleDetailView,
  CircleMineralTone,
  CirclePairingView,
  CircleSummaryView,
  ContentModality,
  CreateCircleRequest,
  DistributionFeedbackKind,
  DistributionMilestoneNotice,
  FeedPaginationAction,
  MessageView,
  PostArtifact,
  PublicReusableTemplateSummary,
  SocialCommentView,
  SocialFeedTab,
  SocialPostCategory,
  SocialPostScreeningInput,
  SocialPostView,
  ThreadSummary,
  UpdateCirclePatchInput,
} from "../types.js";
import { formatShortTime } from "../utils.js";
import { attachModalFocusTrap } from "../ux-state.js";
import { Avatar } from "./Avatar.js";
import { CampSharePosterModal } from "./CampSharePosterModal.js";
import { MarkdownBody } from "./MarkdownBody.js";
import { SavedNotesQuickPicker } from "./SavedNotesQuickPicker.js";

const NON_RECEPTIONIST_BOT_HANDLES = new Set([
  "guide",
  "doc_helper",
  "data_helper",
  "agy_coder",
  "claude_reviewer",
  "codex_fixer",
]);

function formatA2ANegotiationMoney(
  money: A2AMoney | null | undefined,
): string | null {
  if (!money || !Number.isFinite(money.amount_minor)) {
    return null;
  }
  const major = money.amount_minor / 100;
  const code = money.currency.toUpperCase();
  if (code === "CNY" || code === "RMB") {
    return `¥${major.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;
  }
  if (code === "USD") {
    return `$${major.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  return `${code} ${major.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

function formatA2ATurnKindLabel(kind: A2ANegotiationTurnKind): string {
  switch (kind) {
    case "offer":
      return "公开报价";
    case "counter":
      return "结构化还价";
    case "clarify":
      return "边界追问";
    case "accept":
      return "条款达成";
    case "decline":
      return "不匹配婉拒";
    case "escalate":
      return "转主理人拍板";
  }
}

function formatA2AStopReasonLabel(
  reason: A2ANegotiationStopReason | null,
): string | null {
  switch (reason) {
    case "matched":
      return "双方条款达成一致";
    case "mismatched":
      return "预算或交付边界未重合";
    case "escalate_to_human":
      return "关键分歧转双方主理人拍板";
    case "turn_limit":
      return "达到有界轮次上限自动收敛";
    case "token_limit":
      return "触发 Token 预算护栏自动熔断";
    case "duplicate_semantic":
      return "连续重复语义防环自动收敛";
    case "timeout":
      return "会话超时自动收敛";
    case "revoked":
      return "授权已撤回中止";
    default:
      return null;
  }
}

interface PlazaA2ANegotiationModalProps {
  readonly open: boolean;
  readonly post: SocialPostView | null;
  readonly me: ActorView | null;
  readonly availableBots: readonly ActorView[];
  readonly onClose: () => void;
  readonly onNotifyToast?: (message: string) => void;
}

function PlazaA2ANegotiationModal({
  open,
  post,
  me,
  availableBots,
  onClose,
  onNotifyToast,
}: PlazaA2ANegotiationModalProps) {
  const ownedDelegateBots = useMemo(
    () =>
      availableBots.filter(
        (b) => b.kind === "bot" && me !== null && b.owner_handle === me.handle,
      ),
    [availableBots, me],
  );

  const [delegateBotHandle, setDelegateBotHandle] = useState("");
  const [publicBrief, setPublicBrief] = useState("");
  const [currency, setCurrency] = useState<"CNY" | "USD">("CNY");
  const [initialBudgetYuan, setInitialBudgetYuan] = useState("");
  const [deliveryDaysText, setDeliveryDaysText] = useState("");
  const [privateCeilingYuan, setPrivateCeilingYuan] = useState("");
  const [privateNotes, setPrivateNotes] = useState("");
  const [maxTurns, setMaxTurns] = useState<3 | 4 | 5>(4);
  const [submitting, setSubmitting] = useState(false);
  const [decidingConclusion, setDecidingConclusion] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [session, setSession] = useState<A2ANegotiationSessionView | null>(
    null,
  );
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const requestGenRef = useRef(0);
  const ownedDelegateBotsRef = useRef(ownedDelegateBots);
  ownedDelegateBotsRef.current = ownedDelegateBots;
  const targetPostId = post?.post_id ?? null;
  const viewerActorKey = me ? `${me.actor_id}:${me.handle}` : "";

  useEffect(() => {
    requestGenRef.current += 1;
    setSubmitting(false);
    setDecidingConclusion(false);
    setDelegateBotHandle(
      open && targetPostId !== null
        ? (ownedDelegateBotsRef.current[0]?.handle ?? "")
        : "",
    );
    setPublicBrief("");
    setCurrency("CNY");
    setInitialBudgetYuan("");
    setDeliveryDaysText("");
    setPrivateCeilingYuan("");
    setPrivateNotes("");
    setMaxTurns(4);
    setErrorMsg(null);
    setSession(null);
  }, [open, targetPostId, viewerActorKey]);

  useEffect(() => {
    if (!open) return;
    if (
      delegateBotHandle !== "" &&
      !ownedDelegateBots.some((b) => b.handle === delegateBotHandle)
    ) {
      setDelegateBotHandle(ownedDelegateBots[0]?.handle ?? "");
    }
  }, [open, delegateBotHandle, ownedDelegateBots]);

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

  useEffect(() => {
    if (!open) return undefined;
    return attachModalFocusTrap(dialogRef.current);
  }, [open]);

  if (!open || !post) {
    return null;
  }

  const gatekeeperName =
    post.screening?.bot?.display_name ||
    `${post.author.display_name} 的守门助手`;
  const postTitleFallback =
    post.title.trim() ||
    post.body.trim().split("\n")[0]?.slice(0, 38) ||
    `${post.author.display_name} 的合作动态`;

  const parseMoneyInput = (rawText: string): A2AMoney | null | "invalid" => {
    const trimmed = rawText.trim().replace(/[,，\s]/g, "");
    if (trimmed.length === 0) {
      return null;
    }
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val <= 0 || val > 100_000_000) {
      return "invalid";
    }
    return {
      amount_minor: Math.round(val * 100),
      currency,
    };
  };

  const handleLaunchNegotiation = async (): Promise<void> => {
    if (submitting) return;
    setErrorMsg(null);

    const parsedInitial = parseMoneyInput(initialBudgetYuan);
    if (parsedInitial === "invalid") {
      setErrorMsg("请填写大于 0 的有效公开初始报价金额。");
      return;
    }
    const parsedCeiling = parseMoneyInput(privateCeilingYuan);
    if (parsedCeiling === "invalid") {
      setErrorMsg("请填写大于 0 的有效最高预算底牌金额。");
      return;
    }
    if (
      parsedInitial !== null &&
      parsedCeiling !== null &&
      parsedCeiling.amount_minor < parsedInitial.amount_minor
    ) {
      setErrorMsg("最高预算底牌不能低于公开初始报价。");
      return;
    }

    let parsedDays: number | undefined;
    if (deliveryDaysText.trim().length > 0) {
      const daysNum = Number(deliveryDaysText.trim());
      if (!Number.isInteger(daysNum) || daysNum < 1 || daysNum > 365) {
        setErrorMsg("期望交付周期需为 1–365 的整数天数。");
        return;
      }
      parsedDays = daysNum;
    }

    const effectiveBrief =
      publicBrief.trim() ||
      `围绕《${postTitleFallback}》接洽合作范围、里程碑交付周期与报价方案。`;

    const gen = requestGenRef.current + 1;
    requestGenRef.current = gen;
    setSubmitting(true);
    try {
      const res = await platformApi.startA2ANegotiation({
        ...(delegateBotHandle.trim()
          ? { delegate_bot_handle: delegateBotHandle.trim() }
          : {}),
        target_host_handle: post.author.handle,
        ...(post.screening?.bot?.handle
          ? { target_bot_handle: post.screening.bot.handle }
          : {}),
        source_post_id: post.post_id,
        topic_title: postTitleFallback,
        public_brief: effectiveBrief,
        ...(parsedInitial !== null
          ? { public_initial_budget: parsedInitial }
          : {}),
        ...(parsedCeiling !== null
          ? { private_max_budget_ceiling: parsedCeiling }
          : {}),
        ...(privateNotes.trim()
          ? { private_non_disclosable_notes: privateNotes.trim() }
          : {}),
        ...(parsedDays !== undefined
          ? { target_delivery_days: parsedDays }
          : {}),
        max_turns: maxTurns,
        auto_run_to_conclusion: true,
      });
      if (requestGenRef.current !== gen) return;
      setSession(res.session);
      onNotifyToast?.("双边 Agent 自动接洽已完成，结论卡已生成");
    } catch (err) {
      if (requestGenRef.current !== gen) return;
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "发起双边 Agent 自动接洽失败，请稍后重试",
      );
    } finally {
      if (requestGenRef.current === gen) {
        setSubmitting(false);
      }
    }
  };

  const handleConclusionDecision = async (
    decision: "accept" | "reject",
  ): Promise<void> => {
    if (!session || decidingConclusion) return;
    const gen = requestGenRef.current + 1;
    requestGenRef.current = gen;
    setDecidingConclusion(true);
    setErrorMsg(null);
    try {
      const res = await platformApi.decideA2AConclusionCard(
        session.session_id,
        {
          decision,
          auto_draft_deal_proposal: decision === "accept",
        },
      );
      if (requestGenRef.current !== gen) return;
      setSession(res.session);
      onNotifyToast?.(
        decision === "accept"
          ? "已确认接洽结论卡，已同步推进合作方案"
          : "已婉拒归档本次接洽结论卡",
      );
    } catch (err) {
      if (requestGenRef.current !== gen) return;
      setErrorMsg(
        err instanceof Error ? err.message : "提交结论卡决策失败，请重试",
      );
    } finally {
      if (requestGenRef.current === gen) {
        setDecidingConclusion(false);
      }
    }
  };

  const conclusionCard = session?.my_conclusion_card ?? null;
  const agreedPriceText = formatA2ANegotiationMoney(
    conclusionCard?.agreed_offer?.proposed_price,
  );

  return (
    <div
      className="bc-modal-backdrop bc-editorial-modal-backdrop"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bc-create-circle-modal bc-minimal-circle-modal"
        data-testid="plaza-a2a-negotiation-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plaza-a2a-modal-heading"
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 620,
          width: "calc(100vw - 28px)",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          className="bc-minimal-modal-head"
          style={{ alignItems: "flex-start", gap: 10 }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 8,
              }}
            >
              <h2
                id="plaza-a2a-modal-heading"
                className="bc-minimal-modal-title"
              >
                双边 Agent 自主接洽与防泄密博弈
              </h2>
              <span
                data-testid="plaza-a2a-firewall-badge"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "2px 8px",
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  background: "rgba(16, 185, 129, 0.14)",
                  color: "var(--bc-success, #059669)",
                  border: "1px solid rgba(16, 185, 129, 0.34)",
                }}
              >
                🔒 底牌防泄密网关已生效
              </span>
            </div>
            <span
              style={{
                fontSize: 12,
                color: "var(--bc-text-muted, #64748b)",
              }}
            >
              目标主理人：@{post.author.handle} · 对端守门：{gatekeeperName}
            </span>
          </div>
          <button
            type="button"
            className="bc-minimal-icon-btn"
            onClick={onClose}
            aria-label="关闭双边接洽弹窗"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        <div
          className="bc-minimal-modal-body"
          style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}
        >
          {!session ? (
            <>
              <div className="bc-minimal-field">
                <label
                  className="bc-minimal-label"
                  htmlFor="plaza-a2a-delegate-select"
                >
                  我的代理助手（Delegate Agent）
                </label>
                <select
                  id="plaza-a2a-delegate-select"
                  className="bc-field-input bc-minimal-input"
                  data-testid="plaza-a2a-delegate-bot-select"
                  value={delegateBotHandle}
                  onChange={(e) => setDelegateBotHandle(e.target.value)}
                >
                  {ownedDelegateBots.map((bot) => (
                    <option key={bot.handle} value={bot.handle}>
                      {bot.display_name} (@{bot.handle})
                    </option>
                  ))}
                  <option value="">
                    {ownedDelegateBots.length > 0
                      ? "由平台默认指派我的代理助手"
                      : "我的专属代理助手（自动托管派单）"}
                  </option>
                </select>
              </div>

              <div className="bc-minimal-field">
                <label
                  className="bc-minimal-label"
                  htmlFor="plaza-a2a-brief-input"
                >
                  公开合作诉求与范围（可发送给对方守门助手）
                </label>
                <textarea
                  id="plaza-a2a-brief-input"
                  rows={3}
                  className="bc-field-input bc-minimal-textarea"
                  data-testid="plaza-a2a-public-brief-input"
                  placeholder={`例如：围绕《${postTitleFallback}》，希望确认一期核心交付模块、验收标准与排期窗口…`}
                  value={publicBrief}
                  onChange={(e) => setPublicBrief(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 110px 130px",
                  gap: 8,
                }}
              >
                <div className="bc-minimal-field">
                  <label
                    className="bc-minimal-label"
                    htmlFor="plaza-a2a-initial-offer"
                  >
                    公开初始报价（选填）
                  </label>
                  <input
                    id="plaza-a2a-initial-offer"
                    type="number"
                    min={1}
                    step="100"
                    className="bc-field-input bc-minimal-input"
                    data-testid="plaza-a2a-initial-budget-input"
                    placeholder="如 30000"
                    value={initialBudgetYuan}
                    onChange={(e) => setInitialBudgetYuan(e.target.value)}
                  />
                </div>
                <div className="bc-minimal-field">
                  <label
                    className="bc-minimal-label"
                    htmlFor="plaza-a2a-currency"
                  >
                    币种
                  </label>
                  <select
                    id="plaza-a2a-currency"
                    className="bc-field-input bc-minimal-input"
                    data-testid="plaza-a2a-currency-select"
                    value={currency}
                    onChange={(e) =>
                      setCurrency(e.target.value === "USD" ? "USD" : "CNY")
                    }
                  >
                    <option value="CNY">CNY (元)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                </div>
                <div className="bc-minimal-field">
                  <label
                    className="bc-minimal-label"
                    htmlFor="plaza-a2a-days"
                  >
                    目标周期（天）
                  </label>
                  <input
                    id="plaza-a2a-days"
                    type="number"
                    min={1}
                    max={365}
                    className="bc-field-input bc-minimal-input"
                    data-testid="plaza-a2a-delivery-days-input"
                    placeholder="如 21"
                    value={deliveryDaysText}
                    onChange={(e) => setDeliveryDaysText(e.target.value)}
                  />
                </div>
              </div>

              <div
                data-testid="plaza-a2a-private-vault-box"
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid rgba(245, 158, 11, 0.42)",
                  background: "rgba(245, 158, 11, 0.08)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <label
                  className="bc-minimal-label"
                  htmlFor="plaza-a2a-private-ceiling"
                  style={{ fontWeight: 600 }}
                >
                  🔒 仅我方助手知晓的最高预算底牌（出站防火墙硬隔离，绝不发给对方）
                </label>
                <input
                  id="plaza-a2a-private-ceiling"
                  type="number"
                  min={1}
                  step="100"
                  className="bc-field-input bc-minimal-input"
                  data-testid="plaza-a2a-private-ceiling-input"
                  placeholder="如 50000（仅用于我方代理评估对方还价，出站硬拦截零外泄）"
                  value={privateCeilingYuan}
                  onChange={(e) => setPrivateCeilingYuan(e.target.value)}
                />
                <input
                  type="text"
                  className="bc-field-input bc-minimal-input"
                  data-testid="plaza-a2a-private-notes-input"
                  placeholder="选填：私密谈判底线备注（如：可接受分两期验收，绝不向对端透露此备注）"
                  value={privateNotes}
                  onChange={(e) => setPrivateNotes(e.target.value)}
                />
              </div>

              <div className="bc-minimal-field">
                <span className="bc-minimal-label">
                  最大自动博弈轮次（有界状态机防死循环 + Token 预算熔断）
                </span>
                <div
                  data-testid="plaza-a2a-max-turns-group"
                  style={{ display: "flex", gap: 8 }}
                >
                  {([3, 4, 5] as const).map((turnOpt) => {
                    const active = maxTurns === turnOpt;
                    return (
                      <button
                        key={turnOpt}
                        type="button"
                        className="bc-minimal-inquire-pill"
                        data-testid={`plaza-a2a-max-turns-${String(turnOpt)}`}
                        aria-pressed={active}
                        onClick={() => setMaxTurns(turnOpt)}
                        style={
                          active
                            ? {
                                fontWeight: 700,
                                borderColor: "var(--bc-accent, #2563eb)",
                                background: "rgba(37, 99, 235, 0.14)",
                              }
                            : undefined
                        }
                      >
                        最多 {String(turnOpt)} 轮
                        {turnOpt === 4 ? "（推荐）" : ""}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
              data-testid="plaza-a2a-session-result"
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 8,
                  background: "rgba(148, 163, 184, 0.12)",
                  fontSize: 12,
                }}
              >
                <span>
                  🤖 @{session.delegate.bot_handle} ↔ @
                  {session.gatekeeper.bot_handle} · 已博弈{" "}
                  <strong>
                    {String(session.turns_used)}/{String(session.max_turns)}
                  </strong>{" "}
                  轮
                </span>
                <span>
                  Token 消耗：{String(session.tokens_used)}/
                  {String(session.token_limit)}
                  {session.stop_reason
                    ? ` · ${formatA2AStopReasonLabel(session.stop_reason) ?? session.stop_reason}`
                    : ""}
                </span>
              </div>

              <div
                data-testid="plaza-a2a-turns-list"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  maxHeight: 280,
                  overflowY: "auto",
                  paddingRight: 2,
                }}
              >
                {session.turns.map((turn) => {
                  const isDelegate = turn.sender_side === "delegate";
                  const turnPriceText = formatA2ANegotiationMoney(
                    turn.offer.proposed_price,
                  );
                  return (
                    <div
                      key={turn.turn_id}
                      data-testid="plaza-a2a-turn-bubble"
                      style={{
                        alignSelf: isDelegate ? "flex-end" : "flex-start",
                        maxWidth: "88%",
                        padding: "9px 12px",
                        borderRadius: 10,
                        border: isDelegate
                          ? "1px solid rgba(37, 99, 235, 0.32)"
                          : "1px solid rgba(148, 163, 184, 0.34)",
                        background: isDelegate
                          ? "rgba(37, 99, 235, 0.09)"
                          : "rgba(148, 163, 184, 0.1)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 5,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                          fontSize: 11,
                        }}
                      >
                        <strong>
                          #{String(turn.seq)}{" "}
                          {isDelegate ? "我方代理" : "对端守门"} ·{" "}
                          {turn.sender_bot_display_name}
                        </strong>
                        <span
                          style={{
                            padding: "1px 6px",
                            borderRadius: 999,
                            background: "rgba(15, 23, 42, 0.08)",
                          }}
                        >
                          {formatA2ATurnKindLabel(turn.kind)}
                        </span>
                      </div>

                      <div style={{ fontSize: 13, lineHeight: 1.5 }}>
                        {turn.public_message}
                      </div>

                      {turnPriceText !== null ||
                      turn.offer.delivery_days !== null ||
                      turn.offer.scope_items.length > 0 ? (
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 6,
                            fontSize: 11,
                            color: "var(--bc-text-muted, #475569)",
                          }}
                        >
                          {turnPriceText !== null ? (
                            <span>报价：{turnPriceText}</span>
                          ) : null}
                          {turn.offer.delivery_days !== null ? (
                            <span>
                              周期：{String(turn.offer.delivery_days)} 天
                            </span>
                          ) : null}
                          {turn.offer.scope_items.length > 0 ? (
                            <span>
                              范围：{turn.offer.scope_items.slice(0, 3).join("、")}
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      <div
                        style={{
                          fontSize: 10.5,
                          color: "var(--bc-success, #059669)",
                        }}
                      >
                        {turn.reserve_firewall_scrubbed
                          ? "🛡️ 出站防泄密网关已拦截并擦除敏感底牌字样"
                          : "🛡️ 出站防泄密校验通过（零底牌外泄）"}
                      </div>
                    </div>
                  );
                })}
              </div>

              {conclusionCard ? (
                <div
                  data-testid="plaza-a2a-conclusion-card"
                  style={{
                    padding: "11px 13px",
                    borderRadius: 10,
                    border: "1px solid rgba(16, 185, 129, 0.38)",
                    background: "rgba(16, 185, 129, 0.08)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <strong style={{ fontSize: 13 }}>
                      {conclusionCard.terminal_outcome === "matched"
                        ? "✅ 主理人结论卡：双方条款初步匹配"
                        : conclusionCard.terminal_outcome === "mismatched"
                          ? "⚠️ 主理人结论卡：条件暂未重合"
                          : "🧑‍⚖️ 主理人结论卡：建议人工介入拍板"}
                    </strong>
                    <span style={{ fontSize: 11, opacity: 0.78 }}>
                      条款指纹 #{conclusionCard.shared_terms_sha256.slice(0, 10)}
                    </span>
                  </div>

                  <div style={{ fontSize: 13, lineHeight: 1.55 }}>
                    {conclusionCard.summary_zh}
                  </div>

                  {agreedPriceText !== null ||
                  conclusionCard.agreed_offer?.delivery_days ? (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 10,
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {agreedPriceText !== null ? (
                        <span>拟定金额：{agreedPriceText}</span>
                      ) : null}
                      {conclusionCard.agreed_offer?.delivery_days ? (
                        <span>
                          拟定周期：
                          {String(conclusionCard.agreed_offer.delivery_days)} 天
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  {conclusionCard.unresolved_items.length > 0 ? (
                    <div style={{ fontSize: 11.5, opacity: 0.86 }}>
                      待拍板事项：{conclusionCard.unresolved_items.join("；")}
                    </div>
                  ) : null}

                  {conclusionCard.decision === "pending" ? (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 8,
                        marginTop: 2,
                      }}
                    >
                      <button
                        type="button"
                        className="bc-minimal-primary-btn"
                        data-testid="plaza-a2a-accept-conclusion-btn"
                        disabled={decidingConclusion}
                        onClick={() => void handleConclusionDecision("accept")}
                      >
                        {decidingConclusion
                          ? "处理中…"
                          : "✅ 确认意向并生成合作方案"}
                      </button>
                      <button
                        type="button"
                        className="bc-minimal-ghost-btn"
                        data-testid="plaza-a2a-reject-conclusion-btn"
                        disabled={decidingConclusion}
                        onClick={() => void handleConclusionDecision("reject")}
                      >
                        婉拒归档
                      </button>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, fontWeight: 600 }}>
                      当前状态：
                      {conclusionCard.decision === "accepted"
                        ? "✅ 已确认意向（可在工作台查看正式合作方案）"
                        : "已婉拒归档"}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {errorMsg ? (
            <div className="bc-minimal-error" role="alert">
              {errorMsg}
            </div>
          ) : null}
        </div>

        <div className="bc-minimal-modal-foot">
          {session ? (
            <button
              type="button"
              className="bc-minimal-ghost-btn"
              data-testid="plaza-a2a-reset-btn"
              disabled={decidingConclusion}
              onClick={() => {
                if (decidingConclusion) return;
                requestGenRef.current += 1;
                setSubmitting(false);
                setDecidingConclusion(false);
                setSession(null);
                setErrorMsg(null);
              }}
            >
              重新调整底牌再谈一轮
            </button>
          ) : null}
          <button
            type="button"
            className="bc-minimal-ghost-btn"
            onClick={onClose}
          >
            关闭
          </button>
          {!session ? (
            <button
              type="button"
              className="bc-minimal-primary-btn"
              data-testid="plaza-a2a-start-btn"
              disabled={submitting}
              onClick={() => void handleLaunchNegotiation()}
            >
              {submitting
                ? "双边 Agent 自动博弈中…"
                : "🚀 启动双边 Agent 自动接洽"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function isDisallowedReceptionistBot(bot: ActorView): boolean {
  const handle = bot.handle.toLowerCase();
  if (NON_RECEPTIONIST_BOT_HANDLES.has(handle)) return true;
  if (bot.display_name === "文档助手" || bot.display_name === "数据助手") {
    return true;
  }
  return false;
}

function inferPostCategoryForPublish(
  bodyText: string,
  screeningEnabled: boolean,
): SocialPostCategory | undefined {
  if (/(?:招聘|招人|招工|急聘|诚聘|全职|兼职|月薪|年薪|岗位)/u.test(bodyText)) {
    return "hiring";
  }
  if (screeningEnabled) {
    return "service";
  }
  return undefined;
}

function resolvePosterGuardianName(
  post: SocialPostView | null,
  selectableBots: readonly ActorView[],
  me: ActorView | null,
): string | undefined {
  if (!post) return undefined;
  const boundBot = post.screening?.bot ?? null;
  if (boundBot && !isDisallowedReceptionistBot(boundBot)) {
    return boundBot.display_name;
  }
  if (
    post.author.kind === "bot" &&
    !isDisallowedReceptionistBot(post.author)
  ) {
    return post.author.display_name;
  }
  if (me && post.author.handle === me.handle) {
    const ownCustom = selectableBots.find(
      (b) => b.owner_handle === me.handle && !isDisallowedReceptionistBot(b),
    );
    if (ownCustom) return ownCustom.display_name;
  }
  return post.screening?.enabled ? "默认接待小助理" : undefined;
}

function extractInlineHashtagsLower(body: string): ReadonlySet<string> {
  const stripped = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");
  const found = new Set<string>();
  const re = /(?:^|[\s,，。；;])#([\p{L}\p{N}_-]{1,32})/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    const tag = (match[1] ?? "").trim().toLowerCase();
    if (tag) {
      found.add(tag);
    }
  }
  return found;
}

function normalizeComparableText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[\s#*_`~·・,，.。!！?？:：;；\-—()（）【】[\]「」『』"'“”‘’]+/gu, "")
    .toLowerCase();
}

export function shouldRenderDistinctPostTitle(
  title: string | null | undefined,
  body: string,
): boolean {
  const cleanTitle = (title ?? "").trim();
  if (!cleanTitle) return false;
  const strippedTitle = cleanTitle.replace(/(?:\.\.\.|…)+$/u, "").trim();
  if (!strippedTitle) return false;
  const normTitle = normalizeComparableText(cleanTitle);
  const normStrippedTitle = normalizeComparableText(strippedTitle);
  const normBody = normalizeComparableText(body);
  if (!normTitle || !normStrippedTitle) return false;
  if (
    normBody.startsWith(normStrippedTitle) ||
    normBody.startsWith(normTitle) ||
    normTitle.startsWith(normBody) ||
    normStrippedTitle.startsWith(normBody)
  ) {
    return false;
  }
  return true;
}

export interface CreateCircleModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreateCircle: (req: CreateCircleRequest) => Promise<void>;
}

export function CreateCircleModal({
  open,
  onClose,
  onCreateCircle,
}: CreateCircleModalProps) {
  const [title, setTitle] = useState("");
  const [city, setCity] = useState("");
  const [tags, setTags] = useState("");
  const [manifesto, setManifesto] = useState("");
  const [stewardRules, setStewardRules] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return undefined;
    return attachModalFocusTrap(dialogRef.current);
  }, [open]);

  if (!open) return null;

  const canSubmit = title.trim().length >= 2 && !submitting;

  const handleSubmit = async (): Promise<void> => {
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const cleanTitle = title.trim();
      const cleanManifesto =
        manifesto.trim().length >= 2
          ? manifesto.trim()
          : `${cleanTitle} · 真实交流与信息分享`;
      const cleanRules =
        stewardRules.trim().length >= 2
          ? stewardRules.trim()
          : "静默过滤广告、水帖与中介引流内容";
      await onCreateCircle({
        title: cleanTitle,
        manifesto: cleanManifesto,
        geo_city: city.trim() || null,
        domain_tags: tags.split(/[,，、\s]+/).map(t => t.replace(/^#/, "")).filter(Boolean),
        steward_rules_zh: cleanRules,
        mineral_tone: "slate",
      });
      setTitle("");
      setCity("");
      setTags("");
      setManifesto("");
      setStewardRules("");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "创建圈子失败，请稍后重试",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="bc-modal-backdrop bc-editorial-modal-backdrop"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bc-create-circle-modal bc-minimal-circle-modal"
        data-testid="create-circle-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-circle-heading"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bc-minimal-modal-head">
          <h2 id="create-circle-heading" className="bc-minimal-modal-title">
            创建公开动态圈
          </h2>
          <button
            type="button"
            className="bc-minimal-icon-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        <div className="bc-minimal-modal-body">
          <div className="bc-minimal-field">
            <p>动态可在广场公开展示。需要限制入圈或按条件撮合，请使用「圈子」中的新建入口。</p>
            <label className="bc-minimal-label" htmlFor="circle-name-input">
              圈子名称
            </label>
            <input
              id="circle-name-input"
              type="text"
              className="bc-field-input bc-minimal-input"
              data-testid="create-circle-title-input"
              placeholder="如：杭州当地找房圈"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
            />
          </div>

          <div className="bc-minimal-field">
            <label className="bc-minimal-label" htmlFor="circle-desc-input">
              一句话简介（选填）
            </label>
            <input
              id="circle-desc-input"
              type="text"
              className="bc-field-input bc-minimal-input"
              data-testid="create-circle-manifesto-input"
              placeholder="简短介绍圈子主题"
              value={manifesto}
              onChange={(e) => setManifesto(e.target.value)}
            />
          </div>

          <label className="bc-minimal-field">
            <span className="bc-minimal-label">城市（选填）</span>
            <input type="text" className="bc-field-input bc-minimal-input" placeholder="例如杭州"
              value={city} onChange={(e) => setCity(e.target.value)} />
          </label>
          <label className="bc-minimal-field">
            <span className="bc-minimal-label">主题标签（选填）</span>
            <input type="text" className="bc-field-input bc-minimal-input" placeholder="用顿号分隔"
              value={tags} onChange={(e) => setTags(e.target.value)} />
          </label>
          <div className="bc-minimal-field">
            <label className="bc-minimal-label" htmlFor="circle-rules-input">
              AI 自动过滤规则（选填，如：过滤广告与中介）
            </label>
            <input
              id="circle-rules-input"
              type="text"
              className="bc-field-input bc-minimal-input"
              data-testid="create-circle-rules-input"
              placeholder="如：过滤广告与中介引流"
              value={stewardRules}
              onChange={(e) => setStewardRules(e.target.value)}
            />
          </div>

          {errorMsg ? (
            <div className="bc-editorial-error-note">{errorMsg}</div>
          ) : null}
        </div>

        <div className="bc-minimal-modal-foot">
          <button type="button" className="bc-btn sm ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="bc-btn sm primary"
            data-testid="create-circle-submit-btn"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? "创建中…" : "创建"}
          </button>
        </div>
      </div>
    </div>
  );
}

export interface PlazaComposerDraft {
  readonly body: string;
  readonly composerCircleId: string;
  readonly composerChannelThreadId: string;
  readonly screeningEnabled: boolean;
  readonly screeningBotHandle: string;
  readonly screeningQuestions: string;
  readonly screeningRejectRules: string;
}

export interface PlazaStageProps {
  readonly draft: PlazaComposerDraft | null;
  readonly onDraftChange: (draft: PlazaComposerDraft | null) => void;
  readonly publishing: boolean;
  readonly onScreeningOpened: () => void;
  readonly onOpenOpportunities?: () => void;
  readonly onOpenCircleHub?: (create: boolean) => void;
  readonly me: ActorView | null;
  readonly tab: SocialFeedTab;
  readonly onSelectTab?: (tab: SocialFeedTab) => void;
  readonly selectedTag: string | null;
  readonly selectedCategory?: SocialPostCategory | null;
  readonly onSelectCategory?: (category: SocialPostCategory | null) => void;
  readonly selectedModality?: ContentModality | "actionable" | null;
  readonly onSelectModality?: (
    modality: ContentModality | "actionable" | null,
  ) => void;
  readonly posts: readonly SocialPostView[];
  readonly channels: readonly ThreadSummary[];
  readonly availableBots?: readonly ActorView[];
  readonly commentsByPost: Readonly<
    Record<string, readonly SocialCommentView[]>
  >;
  readonly autoOpenScreeningSignal?: {
    readonly nonce: number;
    readonly botHandle?: string | null;
  } | null;
  readonly onClearTag: () => void;
  readonly onSelectTag: (tag: string) => void;
  readonly onPublishPost: (params: {
    readonly title: string;
    readonly body: string;
    readonly post_category?: SocialPostCategory;
    readonly channel_thread_id: string | null;
    readonly circle_id?: string | null;
    readonly allow_agent_assist?: boolean;
    readonly artifact: PostArtifact | null;
    readonly screening?: SocialPostScreeningInput | null;
    readonly screening_bot_handle?: string | null;
    readonly screening_questions?: string;
    readonly screening_reject_rules?: string;
  }) => Promise<void>;
  readonly onInquirePost?: (postId: string) => Promise<void>;
  readonly onJumpToScreeningCenter?: () => void;
  readonly onReactPost: (postId: string, emoji: string) => void;
  readonly onBookmarkPost: (postId: string) => void;
  readonly onCollectPostToSaved: (postId: string) => void;
  readonly onToggleFollow: (handle: string, isFollowing: boolean) => void;
  readonly onLoadComments: (postId: string) => Promise<void>;
  readonly onCreateComment: (
    postId: string,
    body: string,
    parentCommentId?: string,
  ) => Promise<void>;
  readonly onOpenForwardModal: (post: SocialPostView) => void;
  readonly onOpenTemplateModal?: (
    template: PublicReusableTemplateSummary,
  ) => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly onVisitHostCamp?: (hostHandle: string, postId?: string) => void;
  readonly onOpenSharePoster?: (post: SocialPostView) => void;
  readonly minimalistMode?: boolean;
  readonly savedOnly?: boolean;
  readonly onToggleSavedOnly?: () => void;
  readonly canReturnToPreviousThread?: boolean;
  readonly onReturnToPreviousThread?: () => void;
  readonly onRefreshFeed?: (
    action: FeedPaginationAction,
  ) => Promise<void> | void;
  readonly feedRefreshing?: boolean;
  readonly feedHasMore?: boolean;
  readonly notifications?: readonly DistributionMilestoneNotice[];
  readonly onDismissNotification?: (milestoneId: string) => void;
  readonly joinedCircles?: readonly CircleSummaryView[];
  readonly discoverCircles?: readonly CircleSummaryView[];
  readonly selectedCircleId?: string | null;
  readonly circleDetail?: CircleDetailView | null;
  readonly circleLoading?: boolean;
  readonly circleModalityFilter?: "all" | ContentModality;
  readonly onSelectCircleModalityFilter?: (
    modality: "all" | ContentModality,
  ) => void;
  readonly circleSort?: "editorial" | "latest";
  readonly onSelectCircleSort?: (sort: "editorial" | "latest") => void;
  readonly onSelectCircle?: (circleId: string | null) => void;
  readonly onJoinCircle?: (circleId: string) => Promise<void> | void;
  readonly onLeaveCircle?: (circleId: string) => Promise<void> | void;
  readonly onUpdateCircleSteward?: (
    circleId: string,
    patch: {
      readonly manifesto?: string;
      readonly steward_rules_zh?: string;
      readonly mineral_tone?: CircleMineralTone;
    },
  ) => Promise<void>;
  readonly onUpdateCircle?: (
    circleId: string,
    patch: UpdateCirclePatchInput,
  ) => Promise<void>;
  readonly onUpdatePost?: (
    postId: string,
    patch: {
      readonly title?: string;
      readonly body?: string;
      readonly tags?: readonly string[];
    },
  ) => Promise<void> | void;
  readonly onDeletePost?: (postId: string) => Promise<void> | void;
  readonly focusedPostId?: string | null;
  readonly focusedPostStatus?: "idle" | "loading" | "not_found";
  readonly onClearFocusedPost?: () => void;
  readonly searchQuery?: string;
  readonly onSearchQueryChange?: (query: string) => void;
  readonly openPairingsSignal?: number;
  readonly onToggleCircleEssence?: (
    circleId: string,
    postId: string,
    isEssence: boolean,
  ) => Promise<void> | void;
  readonly onConnectCirclePairing?: (
    circleId: string,
    pairingId: string,
  ) => Promise<void>;
  readonly onRecordPostFeedback?: (
    postId: string,
    kind: DistributionFeedbackKind,
  ) => void;
  readonly dismissedPostIds?: ReadonlySet<string>;
  readonly onDismissPost?: (postId: string) => void;
  readonly onSendPostToStudio?: (post: SocialPostView) => void;
  readonly onOpenCreateCircleModal?: () => void;
  readonly savedNotes?: readonly MessageView[] | undefined;
  readonly onOpenSavedMessages?: (() => void) | undefined;
  readonly intakePublicPath?: string | null | undefined;
  readonly onOpenIntakeModal?:
    | ((tab?: "link_setup" | "paste_triage") => void)
    | undefined;
  readonly onIntakeLinkCreated?: (() => void) | undefined;
  readonly onNotifyToast?: ((msg: string) => void) | undefined;
}

async function copyPlazaTextWithFallback(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  if (typeof document === "undefined") return false;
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

type CircleSpaceTab = "stream" | "essence" | "pairings";
type PlazaCommercialStreamFilter =
  | "all"
  | "overflow_leads"
  | "certified_supply";

function isCertifiedSupplyPost(post: SocialPostView): boolean {
  if (post.overflow_lead_meta) {
    return false;
  }
  // Exclude demand, hiring, rental, event, and alert posts so demand posts never appear under certified supply
  if (
    post.post_category === "hiring" ||
    post.post_category === "rental" ||
    post.post_category === "event" ||
    post.distribution?.content_modality === "demand" ||
    post.distribution?.content_modality === "event" ||
    post.distribution?.content_modality === "alert"
  ) {
    return false;
  }
  const proof = post.author_commercial_proof;
  const hasAuthoritativeCommercialProof = Boolean(
    proof &&
      (proof.certified_service_titles.length > 0 ||
        proof.verified_locked_deals_count > 0),
  );
  if (!hasAuthoritativeCommercialProof) {
    return false;
  }
  const isServiceOrSupplyClassification =
    post.post_category === "service" ||
    post.distribution?.content_modality === "supply";
  if (isServiceOrSupplyClassification) {
    return true;
  }
  // Allow certified service package posts published without an explicit non-service category
  return Boolean(
    (proof?.certified_service_titles.length ?? 0) > 0 &&
      (post.post_category === undefined ||
        post.post_category === "general" ||
        post.post_category === "tech"),
  );
}

export function PlazaStage({
  draft,
  onDraftChange,
  publishing,
  onScreeningOpened,
  onOpenOpportunities,
  onOpenCircleHub,
  me,
  tab,
  onSelectTab,
  selectedTag,
  posts,
  channels = [],
  availableBots = [],
  commentsByPost,
  autoOpenScreeningSignal = null,
  onClearTag,
  onSelectTag,
  onPublishPost,
  onInquirePost,
  onJumpToScreeningCenter,
  onReactPost,
  onBookmarkPost,
  onToggleFollow,
  onLoadComments,
  onCreateComment,
  onOpenForwardModal,
  onOpenTemplateModal,
  onOpenProfile,
  onVisitHostCamp,
  onOpenSharePoster,
  minimalistMode = false,
  savedOnly = false,
  onToggleSavedOnly,
  canReturnToPreviousThread = false,
  onReturnToPreviousThread,
  onRefreshFeed,
  feedRefreshing = false,
  feedHasMore = false,
  joinedCircles = [],
  discoverCircles = [],
  selectedCircleId = null,
  circleDetail = null,
  circleLoading = false,
  onSelectCircle,
  onJoinCircle,
  onLeaveCircle,
  onUpdateCircleSteward,
  onUpdateCircle,
  onUpdatePost,
  onDeletePost,
  focusedPostId = null,
  focusedPostStatus = "idle",
  onClearFocusedPost,
  searchQuery,
  onSearchQueryChange,
  openPairingsSignal = 0,
  onToggleCircleEssence,
  onConnectCirclePairing,
  onRecordPostFeedback,
  dismissedPostIds,
  onDismissPost,
  onOpenCreateCircleModal,
  savedNotes = [],
  onOpenSavedMessages,
  intakePublicPath = null,
  onOpenIntakeModal,
  onIntakeLinkCreated,
  onNotifyToast,
}: PlazaStageProps) {
  const [generatingPostIntakeId, setGeneratingPostIntakeId] = useState<
    string | null
  >(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const discoveryTopbarRef = useRef<HTMLElement | null>(null);
  const publishingRef = useRef(false);
  // Keep the explicit destination with a draft. Navigating elsewhere must
  // never silently change a circle-only post into a public post.
  const composer = draft ?? {
    body: "",
    composerCircleId: selectedCircleId ?? "",
    composerChannelThreadId: "",
    screeningEnabled: false,
    screeningBotHandle: "",
    screeningQuestions: "",
    screeningRejectRules: "",
  };
  const {
    body, composerCircleId, composerChannelThreadId, screeningEnabled,
    screeningBotHandle, screeningQuestions, screeningRejectRules,
  } = composer;
  const updateDraft = (patch: Partial<PlazaComposerDraft>) =>
    onDraftChange({ ...composer, ...patch });
  const [localPlazaSearchQuery, setLocalPlazaSearchQuery] =
    useState<string>("");
  const plazaSearchQuery =
    searchQuery !== undefined ? searchQuery : localPlazaSearchQuery;
  const updatePlazaSearchQuery = (nextVal: string): void => {
    setLocalPlazaSearchQuery(nextVal);
    onSearchQueryChange?.(nextVal);
  };
  const [aiScreeningOnly, setAiScreeningOnly] = useState<boolean>(false);
  const [commercialStreamFilter, setCommercialStreamFilter] =
    useState<PlazaCommercialStreamFilter>("all");

  const [inquiringPostId, setInquiringPostId] = useState<string | null>(null);
  const [connectingPairingId, setConnectingPairingId] = useState<string | null>(
    null,
  );
  const [expandedPostIds, setExpandedPostIds] = useState<
    Record<string, boolean>
  >({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>(
    {},
  );
  const [replyingComment, setReplyingComment] = useState<
    Record<string, SocialCommentView | null>
  >({});
  const [openMenuPostId, setOpenMenuPostId] = useState<string | null>(null);
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false);
  const [headerMoreTopPx, setHeaderMoreTopPx] = useState<number | null>(null);
  const [posterPost, setPosterPost] = useState<SocialPostView | null>(null);
  const [a2aTargetPost, setA2aTargetPost] = useState<SocialPostView | null>(
    null,
  );
  const [localDismissedIds, setLocalDismissedIds] = useState<
    Record<string, boolean>
  >({});

  // Circle Space local states
  const [circleTab, setCircleTab] = useState<CircleSpaceTab>("stream");
  const [stewardPopoverOpen, setStewardPopoverOpen] = useState(false);
  const [draftCircleTitle, setDraftCircleTitle] = useState("");
  const [draftManifesto, setDraftManifesto] = useState("");
  const [draftGeoCity, setDraftGeoCity] = useState("");
  const [draftDomainTags, setDraftDomainTags] = useState("");
  const [draftMineralTone, setDraftMineralTone] =
    useState<CircleMineralTone>("slate");
  const [draftStewardRules, setDraftStewardRules] = useState("");
  const [savingSteward, setSavingSteward] = useState(false);
  const [deletingPostId, setDeletingPostId] = useState<string | null>(null);
  const [confirmDeletePostId, setConfirmDeletePostId] = useState<string | null>(
    null,
  );
  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editPostTitle, setEditPostTitle] = useState("");
  const [editPostBody, setEditPostBody] = useState("");
  const [editPostTags, setEditPostTags] = useState("");
  const [savingEditPost, setSavingEditPost] = useState(false);

  const manageableChannels = useMemo(
    () =>
      channels.filter(
        (ch) =>
          ch.thread_kind === "channel" &&
          ch.members.some(
            (m) =>
              m.handle === me?.handle &&
              (m.role === "owner" || m.role === "admin"),
          ),
      ),
    [channels, me],
  );

  const allKnownCircles = useMemo(() => {
    const byId = new Map<string, CircleSummaryView>();
    for (const c of joinedCircles) byId.set(c.circle_id, c);
    for (const c of discoverCircles) {
      if (!byId.has(c.circle_id)) byId.set(c.circle_id, c);
    }
    if (circleDetail && !byId.has(circleDetail.circle.circle_id)) {
      byId.set(circleDetail.circle.circle_id, circleDetail.circle);
    }
    return [...byId.values()];
  }, [joinedCircles, discoverCircles, circleDetail]);

  // Managed listings are published in CircleHub, never through the public composer.
  const publicCircles = allKnownCircles.filter(c => !c.managed);

  const activeCircle: CircleSummaryView | null = useMemo(() => {
    if (!selectedCircleId) return null;
    if (circleDetail && circleDetail.circle.circle_id === selectedCircleId) {
      return circleDetail.circle;
    }
    return (
      allKnownCircles.find((c) => c.circle_id === selectedCircleId) ?? null
    );
  }, [selectedCircleId, circleDetail, allKnownCircles]);

  useEffect(() => {
    setCircleTab("stream");
    setStewardPopoverOpen(false);
    setOpenMenuPostId(null);
  }, [selectedCircleId]);

  useEffect(() => {
    if (!activeCircle) return;
    setDraftCircleTitle(activeCircle.title);
    setDraftManifesto(activeCircle.manifesto);
    setDraftGeoCity(activeCircle.geo_city ?? "");
    setDraftDomainTags(activeCircle.domain_tags.join(", "));
    setDraftMineralTone(activeCircle.mineral_tone);
    setDraftStewardRules(activeCircle.steward_rules_zh);
  }, [activeCircle]);

  useEffect(() => {
    if (openPairingsSignal > 0 && selectedCircleId) {
      setCircleTab("pairings");
    }
  }, [openPairingsSignal, selectedCircleId]);

  const onLoadCommentsRef = useRef(onLoadComments);
  const onClearFocusedPostRef = useRef(onClearFocusedPost);
  onLoadCommentsRef.current = onLoadComments;
  onClearFocusedPostRef.current = onClearFocusedPost;
  const loadedFocusedPostIdRef = useRef<string | null>(null);
  const scrolledFocusedPostIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!focusedPostId) {
      loadedFocusedPostIdRef.current = null;
      scrolledFocusedPostIdRef.current = null;
      return;
    }
    if (loadedFocusedPostIdRef.current === focusedPostId) {
      return;
    }
    loadedFocusedPostIdRef.current = focusedPostId;
    setExpandedPostIds((prev) =>
      prev[focusedPostId] ? prev : { ...prev, [focusedPostId]: true },
    );
    void onLoadCommentsRef.current(focusedPostId).catch(() => undefined);
  }, [focusedPostId]);

  useEffect(() => {
    if (!focusedPostId) return undefined;
    if (scrolledFocusedPostIdRef.current === focusedPostId) {
      return undefined;
    }
    const targetEl =
      typeof document !== "undefined"
        ? document.getElementById(`editorial-post-${focusedPostId}`)
        : null;
    if (!targetEl && focusedPostStatus !== "not_found") {
      return undefined;
    }
    scrolledFocusedPostIdRef.current = focusedPostId;
    const scrollTimer = targetEl
      ? window.setTimeout(() => {
          const el = document.getElementById(`editorial-post-${focusedPostId}`);
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 120)
      : null;
    const clearTimer = window.setTimeout(() => {
      onClearFocusedPostRef.current?.();
    }, 5000);
    return () => {
      if (scrollTimer !== null) {
        window.clearTimeout(scrollTimer);
      }
      window.clearTimeout(clearTimer);
    };
  }, [focusedPostId, focusedPostStatus, posts, circleDetail, selectedCircleId]);

  useEffect(() => {
    if (!openMenuPostId && !headerMoreOpen && !stewardPopoverOpen) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        setOpenMenuPostId(null);
        setHeaderMoreOpen(false);
        setStewardPopoverOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openMenuPostId, headerMoreOpen, stewardPopoverOpen]);

  const selectableScreeningBots = useMemo(() => {
    const owned = availableBots.filter(
      (b) =>
        b.kind === "bot" &&
        !isDisallowedReceptionistBot(b) &&
        me &&
        b.owner_handle === me.handle,
    );
    const sharedReceptionists = availableBots.filter(
      (b) =>
        b.kind === "bot" &&
        !isDisallowedReceptionistBot(b) &&
        (!me || b.owner_handle !== me.handle) &&
        (b.handle.includes("screen") ||
          b.handle.includes("recept") ||
          Boolean(b.bot_ask_questions?.trim()) ||
          Boolean(b.bot_reject_rules?.trim())),
    );
    return [...owned, ...sharedReceptionists];
  }, [availableBots, me]);

  const preferredDefaultScreeningBot = useMemo(() => {
    if (!me) return null;
    return (
      selectableScreeningBots.find((b) => b.owner_handle === me.handle) ?? null
    );
  }, [selectableScreeningBots, me]);

  const applyScreeningBotDefaults = (nextHandle: string): void => {
    const chosen = selectableScreeningBots.find((b) => b.handle === nextHandle);
    updateDraft({
      screeningEnabled: true,
      screeningBotHandle: nextHandle,
      screeningQuestions: screeningQuestions.trim() ? screeningQuestions : chosen?.bot_ask_questions?.trim() ?? "",
      screeningRejectRules: screeningRejectRules.trim() ? screeningRejectRules : chosen?.bot_reject_rules?.trim() ?? "",
    });
  };

  useEffect(() => {
    if (!autoOpenScreeningSignal || autoOpenScreeningSignal.nonce === 0) return;
    const candidateHandle =
      autoOpenScreeningSignal.botHandle &&
      selectableScreeningBots.some(
        (b) => b.handle === autoOpenScreeningSignal.botHandle,
      )
        ? autoOpenScreeningSignal.botHandle
        : (preferredDefaultScreeningBot?.handle ?? "");
    applyScreeningBotDefaults(candidateHandle);
    onScreeningOpened();
    composerTextareaRef.current?.focus();
  }, [autoOpenScreeningSignal, selectableScreeningBots, preferredDefaultScreeningBot]);

  const handlePublish = async (): Promise<void> => {
    if (body.trim().length === 0 || publishing || publishingRef.current) return;
    if ((composerCircleId && !publicCircles.some((c) => c.circle_id === composerCircleId)) ||
        (composerChannelThreadId && !manageableChannels.some((c) => c.thread_id === composerChannelThreadId))) {
      onNotifyToast?.("原发布位置不可用，请重新选择后再发布");
      return;
    }
    publishingRef.current = true;
    try {
      const trimmedBody = body.trim();
      const targetCircleId =
        composerCircleId.trim().length > 0 ? composerCircleId.trim() : null;
      const defaultBot = selectableScreeningBots.find(
        (b) => b.handle === screeningBotHandle,
      );
      const effectiveBotHandle =
        screeningBotHandle.trim().length > 0 ? screeningBotHandle.trim() : null;
      const effectiveQuestions =
        screeningQuestions.trim() || defaultBot?.bot_ask_questions?.trim() || "";
      const effectiveRejectRules =
        screeningRejectRules.trim() || defaultBot?.bot_reject_rules?.trim() || "";
      const inferredCategory = inferPostCategoryForPublish(
        trimmedBody,
        screeningEnabled,
      );
      const targetChannelId =
        composerChannelThreadId.trim().length > 0
          ? composerChannelThreadId.trim()
          : null;
      await onPublishPost({
        title: "",
        body: trimmedBody,
        ...(inferredCategory ? { post_category: inferredCategory } : {}),
        channel_thread_id: targetChannelId,
        circle_id: targetCircleId,
        allow_agent_assist: screeningEnabled,
        artifact: null,
        ...(screeningEnabled
          ? {
              screening_bot_handle: effectiveBotHandle,
              screening_questions: effectiveQuestions,
              screening_reject_rules: effectiveRejectRules,
              screening: {
                enabled: true,
                ...(effectiveBotHandle ? { bot_handle: effectiveBotHandle } : {}),
                goal: trimmedBody.slice(0, 400),
                questions: effectiveQuestions,
                reject_rules: effectiveRejectRules,
              },
            }
          : {}),
      });
    } catch {
      // Error feedback is displayed via App toast; preserve composer draft for retry.
    } finally {
      publishingRef.current = false;
    }
  };

  const toggleComments = async (postId: string): Promise<void> => {
    const nextOpen = !expandedPostIds[postId];
    setExpandedPostIds((prev) => ({ ...prev, [postId]: nextOpen }));
    if (nextOpen) {
      try {
        await onLoadComments(postId);
      } catch {
        // Ignore transient comment fetch error
      }
    }
  };

  const submitComment = async (postId: string): Promise<void> => {
    const text = (commentDrafts[postId] ?? "").trim();
    if (text.length === 0) return;
    const parent = replyingComment[postId];
    try {
      await onCreateComment(postId, text, parent?.comment_id);
      setCommentDrafts((prev) => ({ ...prev, [postId]: "" }));
      setReplyingComment((prev) => ({ ...prev, [postId]: null }));
    } catch {
      // Keep comment draft intact on failure
    }
  };

  const handleDismissCard = (postId: string): void => {
    setOpenMenuPostId(null);
    setLocalDismissedIds((prev) => ({ ...prev, [postId]: true }));
    if (onDismissPost) {
      onDismissPost(postId);
    } else {
      onRecordPostFeedback?.(postId, "not_interested");
    }
  };

  const isPostDismissed = (postId: string): boolean =>
    Boolean(localDismissedIds[postId] || dismissedPostIds?.has(postId));

  const handleSaveStewardRules = async (): Promise<void> => {
    if (!activeCircle || savingSteward) return;
    const isFounder =
      activeCircle.my_role === "founder" ||
      Boolean(me && activeCircle.creator_handle === me.handle);
    if (!onUpdateCircle && !onUpdateCircleSteward) return;
    setSavingSteward(true);
    try {
      const parsedTags = draftDomainTags
        .split(/[,，、\s]+/)
        .map((t) => t.trim().replace(/^#/, ""))
        .filter((t) => t.length > 0);
      if (isFounder && onUpdateCircle) {
        await onUpdateCircle(activeCircle.circle_id, {
          ...(draftCircleTitle.trim() ? { title: draftCircleTitle.trim() } : {}),
          manifesto: draftManifesto.trim(),
          geo_city: draftGeoCity.trim() ? draftGeoCity.trim() : null,
          domain_tags: parsedTags,
          mineral_tone: draftMineralTone,
          steward_rules_zh: draftStewardRules.trim(),
        });
      } else if (onUpdateCircleSteward) {
        await onUpdateCircleSteward(activeCircle.circle_id, {
          manifesto: draftManifesto.trim(),
          steward_rules_zh: draftStewardRules.trim(),
          mineral_tone: draftMineralTone,
        });
      }
      setStewardPopoverOpen(false);
    } finally {
      setSavingSteward(false);
    }
  };

  const resolveModalityBadge = (
    modality: ContentModality | null | undefined,
  ): { readonly label: string; readonly tone: string } | null => {
    if (modality === "supply") return { label: "供给", tone: "supply" };
    if (modality === "demand") return { label: "需求", tone: "demand" };
    if (modality === "event") return { label: "活动", tone: "event" };
    if (modality === "alert") return { label: "提醒", tone: "alert" };
    return null;
  };

  const renderMinimalComposer = () => (
    <section className="bc-minimal-composer" data-testid="plaza-composer">
      <textarea
        ref={composerTextareaRef}
        className="bc-minimal-composer-textarea"
        rows={2}
        data-testid="plaza-body-input"
        placeholder="分享动态、合作需求或项目进展…"
        value={body}
        onChange={(e) => updateDraft({ body: e.target.value })}
      />

      {screeningEnabled ? (
        <div
          className="bc-plaza-screening-drawer"
          data-testid="plaza-screening-config-panel"
        >
          <div className="bc-plaza-screening-drawer-head">
            <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>AI 代接待设置 · 有人点「感兴趣」时由助理先帮你礼貌问清来意</span>
          </div>
          <div className="bc-plaza-screening-grid">
            <label className="bc-plaza-screening-field">
              <span className="bc-plaza-screening-label">由哪位助理接待</span>
              <select
                className="bc-field-select bc-plaza-screening-select"
                data-testid="plaza-screening-bot-select"
                value={screeningBotHandle}
                onChange={(e) => applyScreeningBotDefaults(e.target.value)}
              >
                <option value="">默认接待小助理（免配置即用）</option>
                {selectableScreeningBots.map((b) => (
                  <option key={b.handle} value={b.handle}>
                    {b.display_name} (@{b.handle})
                    {me && b.owner_handle === me.handle ? " · 我的专属助理" : ""}
                  </option>
                ))}
              </select>
            </label>

            <label className="bc-plaza-screening-field">
              <span className="bc-plaza-screening-label">重点帮我问清什么（选填）</span>
              <input
                type="text"
                className="bc-field-input"
                data-testid="plaza-screening-questions-input"
                placeholder="例如：起订量、预算范围、期望交期"
                value={screeningQuestions}
                onChange={(e) => updateDraft({ screeningQuestions: e.target.value })}
              />
            </label>

            <label className="bc-plaza-screening-field">
              <span className="bc-plaza-screening-label">遇到什么情况礼貌婉拒（选填）</span>
              <input
                type="text"
                className="bc-field-input"
                data-testid="plaza-screening-reject-input"
                placeholder="例如：纯广告推销或预算低于门槛请礼貌致谢"
                value={screeningRejectRules}
                onChange={(e) => updateDraft({ screeningRejectRules: e.target.value })}
              />
            </label>
          </div>
        </div>
      ) : null}

      <div className="bc-minimal-composer-bar">
        <div className="bc-minimal-composer-left">
          <select
            className="bc-minimal-circle-select"
            data-testid="plaza-circle-select"
            value={composerCircleId}
            onChange={(e) => updateDraft({ composerCircleId: e.target.value })}
            aria-label="选择发布位置"
          >
            <option value="">广场</option>
            {composerCircleId && !publicCircles.some(c => c.circle_id === composerCircleId) &&
              <option value={composerCircleId} disabled>原发布位置不可用</option>}
            {publicCircles.map((c) => (
              <option key={c.circle_id} value={c.circle_id}>
                # {c.title}
              </option>
            ))}
          </select>

          {manageableChannels.length > 0 ? (
            <select
              className="bc-minimal-circle-select"
              data-testid="plaza-channel-destination-select"
              value={composerChannelThreadId}
              onChange={(e) => updateDraft({ composerChannelThreadId: e.target.value })}
              aria-label="同步至广播频道"
              title="选择是否同时发布/同步至你管理的公开广播频道"
            >
              <option value="">仅动态流（不同步频道）</option>
              {manageableChannels.map((ch) => (
                <option key={ch.thread_id} value={ch.thread_id}>
                  📢 同步频道：{ch.title}
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            className={`bc-minimal-assist-toggle ${screeningEnabled ? "active" : ""}`}
            data-testid="plaza-screening-toggle"
            aria-pressed={screeningEnabled}
            aria-expanded={screeningEnabled}
            onClick={() => {
              if (!screeningEnabled && !screeningBotHandle && preferredDefaultScreeningBot) {
                applyScreeningBotDefaults(preferredDefaultScreeningBot.handle);
              } else {
                updateDraft({ screeningEnabled: !screeningEnabled });
              }
            }}
          >
            <span className="bc-minimal-assist-dot" aria-hidden="true" />
            <span>AI 代接待</span>
          </button>

          <SavedNotesQuickPicker
            savedNotes={savedNotes}
            buttonClassName="bc-minimal-assist-toggle"
            testIdPrefix="plaza"
            onOpenSavedMessages={onOpenSavedMessages}
            onInsertNote={(noteText) => {
              updateDraft({ body: body.trim() ? `${body.trimEnd()}\n\n${noteText}` : noteText });
              composerTextareaRef.current?.focus();
            }}
          />
        </div>

        {draft && (
          <button type="button" className="bc-btn sm" disabled={publishing}
            onClick={() => onDraftChange(null)}>
            清空草稿
          </button>
        )}
        <button
          type="button"
          className="bc-btn sm primary bc-minimal-publish-btn"
          data-testid="plaza-publish-btn"
          disabled={publishing || body.trim().length === 0}
          onClick={() => void handlePublish()}
        >
          {publishing ? "发布中…" : "发布"}
        </button>
      </div>
    </section>
  );

  const renderMinimalPostCard = (
    post: SocialPostView,
    options: {
      readonly inCircleSpace: boolean;
      readonly circleId: string | null;
      readonly canCurateEssence: boolean;
    },
  ) => {
    const isExpanded = Boolean(expandedPostIds[post.post_id]);
    const loadedComments = commentsByPost[post.post_id] ?? post.recent_comments;
    const replyParent = replyingComment[post.post_id] ?? null;
    const isOwnPost = Boolean(me && post.author.handle === me.handle);
    const isCircleFounderForPost = Boolean(
      me &&
        ((options.inCircleSpace &&
          activeCircle &&
          (activeCircle.my_role === "founder" ||
            activeCircle.creator_handle === me.handle)) ||
          (post.circle &&
            allKnownCircles.some(
              (c) =>
                c.circle_id === post.circle?.circle_id &&
                (c.my_role === "founder" || c.creator_handle === me.handle),
            ))),
    );
    const canDeletePost = Boolean(
      onDeletePost && (isOwnPost || isCircleFounderForPost),
    );
    const modalityBadge = resolveModalityBadge(
      post.distribution?.content_modality,
    );
    const isFocusedDeepLink = focusedPostId === post.post_id;
    const isEssence = Boolean(post.distribution?.is_circle_essence);
    const isStewardFiltered =
      post.distribution?.steward_status === "steward_filtered" ||
      post.distribution?.circle_admission === "steward_filtered";
    const isMenuOpen = openMenuPostId === post.post_id;

    const heartReaction = post.reactions.find((r) => r.emoji === "❤️");
    const likedByMe = Boolean(me && heartReaction?.handles.includes(me.handle));
    const likeCount = heartReaction?.count ?? 0;

    const canShowCampActions =
      !minimalistMode && (post.screening?.enabled || post.author.kind === "bot");
    const showDistinctTitle = shouldRenderDistinctPostTitle(
      post.title,
      post.body,
    );
    const inlineBodyTags = extractInlineHashtagsLower(post.body);
    const seenExtraTags = new Set<string>();
    const extraPostTags = post.tags
      .map((raw) => raw.trim().replace(/^#+/, ""))
      .filter((tag) => {
        if (!tag) return false;
        const lower = tag.toLowerCase();
        if (inlineBodyTags.has(lower) || seenExtraTags.has(lower)) {
          return false;
        }
        seenExtraTags.add(lower);
        return true;
      });
    const commercialProof = post.author_commercial_proof ?? null;
    const showCommercialProofBadge = Boolean(
      commercialProof &&
        (commercialProof.verified_locked_deals_count > 0 ||
          commercialProof.certified_service_titles.length > 0),
    );
    const responseTimingLabel = commercialProof
      ? commercialProof.response_sla_label?.trim() ||
        (commercialProof.median_quote_turnaround_minutes !== null &&
        commercialProof.median_quote_turnaround_minutes > 0
          ? `约 ${String(commercialProof.median_quote_turnaround_minutes)} 分钟响应出单`
          : null)
      : null;
    const overflowMeta = post.overflow_lead_meta ?? null;

    return (
      <article
        key={post.post_id}
        id={`editorial-post-${post.post_id}`}
        className={`bc-minimal-post-card ${
          isFocusedDeepLink ? "focused-deeplink" : ""
        }`}
        data-testid={`plaza-post-${post.post_id}`}
      >
        <header className="bc-minimal-post-header">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            <button
              type="button"
              className="bc-minimal-post-author"
              style={{
                background: "transparent",
                border: 0,
                padding: 0,
                font: "inherit",
                textAlign: "left",
              }}
              aria-label={`查看 ${post.author.display_name} (@${post.author.handle}) 的个人资料`}
              onClick={() => onOpenProfile(post.author.handle)}
            >
              <Avatar
                hue={post.author.avatar_hue}
                emoji={post.author.avatar_emoji}
                label={post.author.display_name}
                size={32}
                kind={post.author.kind}
                onlineState={post.author.online_state}
                villager={null}
              />
              <span className="bc-minimal-author-name">
                {post.author.display_name}
              </span>
              <span className="bc-minimal-meta-dot">·</span>
              <span className="bc-minimal-post-time">
                {formatShortTime(post.created_at)}
              </span>
              {post.edited_at ? (
                <span
                  className="bc-post-edited-label"
                  data-testid={`post-edited-badge-${post.post_id}`}
                  title={`编辑于 ${formatShortTime(post.edited_at)}`}
                >
                  已编辑
                </span>
              ) : null}
            </button>

            {showCommercialProofBadge && commercialProof ? (
              <div
                data-testid="plaza-verified-deal-badge"
                data-post-id={post.post_id}
                title={[
                  commercialProof.verified_locked_deals_count > 0
                    ? `方案签批台账存证 ${String(commercialProof.verified_locked_deals_count)} 单（哈希回执记录）`
                    : "",
                  commercialProof.recent_receipt_badges.length > 0
                    ? `近期回执：${commercialProof.recent_receipt_badges.slice(0, 3).join(" · ")}`
                    : "",
                  commercialProof.certified_service_titles.length > 0
                    ? `公开服务菜单：${commercialProof.certified_service_titles.join("、")}`
                    : "",
                  commercialProof.availability_label ?? "",
                ]
                  .filter(Boolean)
                  .join(" | ")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  flexWrap: "wrap",
                }}
              >
                {commercialProof.verified_locked_deals_count > 0 ? (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      padding: "2px 8px",
                      borderRadius: 999,
                      fontSize: "11.5px",
                      fontWeight: 700,
                      background: "rgba(16, 185, 129, 0.13)",
                      border: "1px solid rgba(16, 185, 129, 0.36)",
                      color: "var(--accent-green, #059669)",
                      lineHeight: 1.4,
                    }}
                  >
                    🔒 已存证签批{" "}
                    {String(commercialProof.verified_locked_deals_count)} 单
                  </span>
                ) : null}

                {responseTimingLabel ? (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 3,
                      padding: "2px 7px",
                      borderRadius: 999,
                      fontSize: "11px",
                      fontWeight: 600,
                      background: "var(--bg-elevated)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                      lineHeight: 1.4,
                    }}
                  >
                    ⚡ {responseTimingLabel}
                  </span>
                ) : null}

                {commercialProof.certified_service_titles[0] ? (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 3,
                      padding: "2px 8px",
                      borderRadius: 999,
                      fontSize: "11px",
                      fontWeight: 600,
                      background: "rgba(59, 130, 246, 0.1)",
                      border: "1px solid rgba(59, 130, 246, 0.28)",
                      color: "var(--text-primary)",
                      lineHeight: 1.4,
                    }}
                  >
                    📦 {commercialProof.certified_service_titles[0]}
                    {commercialProof.certified_service_titles.length > 1
                      ? ` +${String(commercialProof.certified_service_titles.length - 1)}`
                      : ""}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="bc-minimal-post-header-right">
            {isStewardFiltered ? (
              <span
                className="bc-modality-badge alert"
                data-testid={`post-steward-filtered-badge-${post.post_id}`}
                title={
                  post.distribution?.steward_reason_zh ??
                  "该动态未通过圈子守圈规则，当前仅自己可见，修改内容后将重新判定"
                }
                style={{
                  background: "rgba(245, 158, 11, 0.16)",
                  color: "var(--accent-amber, #d97706)",
                  border: "1px solid rgba(245, 158, 11, 0.42)",
                  fontWeight: 700,
                }}
              >
                守圈待调整 · 仅自己可见
              </span>
            ) : null}
            {post.channel ? (
              <span
                className="bc-minimal-circle-chip"
                data-testid={`post-channel-badge-${post.post_id}`}
                title={`同步自广播频道：${post.channel.title}`}
              >
                📢 {post.channel.title}
              </span>
            ) : null}
            {modalityBadge ? (
              <span
                className={`bc-modality-badge ${modalityBadge.tone}`}
                data-testid={`post-modality-badge-${post.post_id}`}
              >
                {modalityBadge.label}
              </span>
            ) : null}

            {!options.inCircleSpace && post.circle ? (
              <button
                type="button"
                className="bc-minimal-circle-chip"
                data-testid="post-circle-origin-btn"
                onClick={() => onSelectCircle?.(post.circle?.circle_id ?? null)}
              >
                # {post.circle.title}
              </button>
            ) : null}

            <div className="bc-minimal-overflow-wrap">
              <button
                type="button"
                className={`bc-minimal-icon-btn ${isMenuOpen ? "active" : ""}`}
                aria-label="更多操作"
                aria-expanded={isMenuOpen}
                onClick={() =>
                  setOpenMenuPostId(isMenuOpen ? null : post.post_id)
                }
              >
                <MoreHorizontal size={15} strokeWidth={1.75} />
              </button>

              {isMenuOpen ? (
                <>
                  <div
                    className="bc-minimal-popover-scrim"
                    onClick={() => setOpenMenuPostId(null)}
                  />
                  <div className="bc-minimal-overflow-menu" role="menu">
                    {me && !isOwnPost ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        onClick={() => {
                          setOpenMenuPostId(null);
                          onToggleFollow(
                            post.author.handle,
                            post.is_following_author,
                          );
                        }}
                      >
                        {post.is_following_author ? "取消关注作者" : "关注作者"}
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="bc-minimal-menu-item"
                      data-testid="forward-post-btn"
                      onClick={() => {
                        setOpenMenuPostId(null);
                        onOpenForwardModal(post);
                      }}
                    >
                      转发至会话
                    </button>

                    {options.canCurateEssence &&
                    options.circleId &&
                    onToggleCircleEssence ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        data-testid={`toggle-essence-btn-${post.post_id}`}
                        onClick={() => {
                          setOpenMenuPostId(null);
                          if (options.circleId) {
                            void onToggleCircleEssence(
                              options.circleId,
                              post.post_id,
                              !isEssence,
                            );
                          }
                        }}
                      >
                        {isEssence ? "移出精选沉淀" : "收入精选"}
                      </button>
                    ) : null}

                    {canShowCampActions && onVisitHostCamp ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        data-testid="post-visit-camp-btn"
                        onClick={() => {
                          setOpenMenuPostId(null);
                          onVisitHostCamp(post.author.handle, post.post_id);
                        }}
                      >
                        查看主理人主页
                      </button>
                    ) : null}

                    {canShowCampActions ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        data-testid="post-share-camp-card-btn"
                        onClick={() => {
                          setOpenMenuPostId(null);
                          if (onOpenSharePoster) {
                            onOpenSharePoster(post);
                          } else {
                            setPosterPost(post);
                          }
                        }}
                      >
                        分享卡片
                      </button>
                    ) : null}

                    {!isOwnPost ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item muted"
                        data-testid="post-not-interested-btn"
                        onClick={() => handleDismissCard(post.post_id)}
                      >
                        不感兴趣
                      </button>
                    ) : null}

                    {isOwnPost && onUpdatePost ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        data-testid={`edit-post-btn-${post.post_id}`}
                        onClick={() => {
                          setOpenMenuPostId(null);
                          setConfirmDeletePostId(null);
                          setEditingPostId(post.post_id);
                          setEditPostTitle(post.title);
                          setEditPostBody(post.body);
                          setEditPostTags(post.tags.join(", "));
                        }}
                      >
                        编辑动态
                      </button>
                    ) : null}

                    {canDeletePost ? (
                      <button
                        type="button"
                        className="bc-minimal-menu-item danger"
                        data-testid={`delete-post-btn-${post.post_id}`}
                        disabled={deletingPostId === post.post_id}
                        onClick={() => {
                          setOpenMenuPostId(null);
                          setEditingPostId((curr) =>
                            curr === post.post_id ? null : curr,
                          );
                          setConfirmDeletePostId(post.post_id);
                        }}
                      >
                        {deletingPostId === post.post_id ? "删除中…" : "删除动态"}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </header>

        {isStewardFiltered && isOwnPost && editingPostId !== post.post_id ? (
          <div
            data-testid={`post-steward-filtered-notice-${post.post_id}`}
            role="status"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
              padding: "8px 11px",
              marginBottom: 8,
              borderRadius: 9,
              background: "rgba(245, 158, 11, 0.1)",
              border: "1px solid rgba(245, 158, 11, 0.35)",
              fontSize: "12.5px",
              color: "var(--text-primary)",
            }}
          >
            <span>
              {post.distribution?.steward_reason_zh
                ? `守圈提示：${post.distribution.steward_reason_zh}（当前仅自己可见）`
                : "动态已被守圈规则拦截（仅自己可见），请根据提示调整内容"}
            </span>
            {onUpdatePost ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid={`steward-adjust-post-btn-${post.post_id}`}
                onClick={() => {
                  setConfirmDeletePostId(null);
                  setEditingPostId(post.post_id);
                  setEditPostTitle(post.title);
                  setEditPostBody(post.body);
                  setEditPostTags(post.tags.join(", "));
                }}
              >
                调整内容
              </button>
            ) : null}
          </div>
        ) : null}

        {confirmDeletePostId === post.post_id && canDeletePost ? (
          <div
            className="bc-post-delete-confirm-bar"
            data-testid={`delete-post-confirm-bar-${post.post_id}`}
            role="alert"
          >
            <span>确定要删除这条动态吗？删除后不可恢复。</span>
            <div className="bc-post-delete-confirm-actions">
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid={`cancel-delete-post-btn-${post.post_id}`}
                disabled={deletingPostId === post.post_id}
                onClick={() => setConfirmDeletePostId(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bc-btn sm danger"
                data-testid={`confirm-delete-post-btn-${post.post_id}`}
                disabled={deletingPostId === post.post_id}
                onClick={() => {
                  if (!onDeletePost || deletingPostId) return;
                  setDeletingPostId(post.post_id);
                  void Promise.resolve(onDeletePost(post.post_id))
                    .then(() => {
                      setConfirmDeletePostId((curr) =>
                        curr === post.post_id ? null : curr,
                      );
                    })
                    .finally(() =>
                      setDeletingPostId((curr) =>
                        curr === post.post_id ? null : curr,
                      ),
                    );
                }}
              >
                {deletingPostId === post.post_id ? "删除中…" : "确认删除"}
              </button>
            </div>
          </div>
        ) : null}

        {editingPostId === post.post_id && isOwnPost && onUpdatePost ? (
          <div
            className="bc-post-inline-edit-card"
            data-testid={`edit-post-form-${post.post_id}`}
          >
            <div className="bc-minimal-field">
              <label className="bc-field-label">标题（选填）</label>
              <input
                type="text"
                className="bc-field-input"
                data-testid="edit-post-title-input"
                placeholder="动态标题（留空则由正文自动提炼）"
                value={editPostTitle}
                onChange={(e) => setEditPostTitle(e.target.value)}
              />
            </div>
            <div className="bc-minimal-field">
              <label className="bc-field-label">动态正文</label>
              <textarea
                className="bc-field-textarea"
                data-testid="edit-post-body-input"
                rows={4}
                value={editPostBody}
                onChange={(e) => setEditPostBody(e.target.value)}
              />
            </div>
            <div className="bc-minimal-field">
              <label className="bc-field-label">标签（逗号分隔，选填）</label>
              <input
                type="text"
                className="bc-field-input"
                data-testid="edit-post-tags-input"
                placeholder="例如：AI协作, 产品设计"
                value={editPostTags}
                onChange={(e) => setEditPostTags(e.target.value)}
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
              <button
                type="button"
                className="bc-btn sm ghost"
                data-testid="cancel-edit-post-btn"
                disabled={savingEditPost}
                onClick={() => setEditingPostId(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bc-btn sm primary"
                data-testid="save-edit-post-btn"
                disabled={savingEditPost || editPostBody.trim().length === 0}
                onClick={() => {
                  if (savingEditPost || editPostBody.trim().length === 0) return;
                  const parsedTags = editPostTags
                    .split(/[,，、\s]+/)
                    .map((t) => t.trim().replace(/^#+/, ""))
                    .filter((t) => t.length > 0);
                  setSavingEditPost(true);
                  void Promise.resolve(
                    onUpdatePost(post.post_id, {
                      title: editPostTitle.trim(),
                      body: editPostBody.trim(),
                      tags: parsedTags,
                    }),
                  )
                    .then(() => {
                      setEditingPostId(null);
                    })
                    .catch(() => {
                      // Keep edit form open on error
                    })
                    .finally(() => setSavingEditPost(false));
                }}
              >
                {savingEditPost ? "保存中…" : "保存修改"}
              </button>
            </div>
          </div>
        ) : (
          <>
            {overflowMeta ? (
              <section
                data-testid="plaza-overflow-lead-card"
                data-post-id={post.post_id}
                aria-label="主理人实盘核验转单"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: "11px 13px",
                  marginBottom: 10,
                  borderRadius: 12,
                  background: "rgba(245, 158, 11, 0.08)",
                  border: "1px solid rgba(245, 158, 11, 0.35)",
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
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 9px",
                        borderRadius: 999,
                        fontSize: "12px",
                        fontWeight: 800,
                        background: "rgba(245, 158, 11, 0.2)",
                        color: "var(--accent-amber, #b45309)",
                      }}
                    >
                      🔥 主理人实盘核验转单
                    </span>
                    <span
                      style={{
                        fontSize: "11.5px",
                        color: "var(--text-secondary)",
                      }}
                    >
                      核验方：{overflowMeta.verified_by_host_display_name} (@
                      {overflowMeta.verified_by_host_handle}) · 客户知情脱敏
                    </span>
                  </div>

                  <button
                    type="button"
                    className="bc-btn sm primary"
                    data-testid="plaza-overflow-claim-btn"
                    disabled={inquiringPostId === post.post_id}
                    onClick={() => {
                      if (isOwnPost) {
                        if (post.screening?.enabled && onJumpToScreeningCenter) {
                          onJumpToScreeningCenter();
                        } else {
                          setExpandedPostIds((prev) => ({
                            ...prev,
                            [post.post_id]: true,
                          }));
                          void onLoadComments(post.post_id).catch(
                            () => undefined,
                          );
                        }
                        return;
                      }
                      if (post.screening?.enabled && onInquirePost) {
                        if (inquiringPostId) return;
                        setInquiringPostId(post.post_id);
                        void onInquirePost(post.post_id).finally(() =>
                          setInquiringPostId(null),
                        );
                        return;
                      }
                      setExpandedPostIds((prev) => ({
                        ...prev,
                        [post.post_id]: true,
                      }));
                      void onLoadComments(post.post_id).catch(() => undefined);
                      setCommentDrafts((prev) => {
                        if ((prev[post.post_id] ?? "").trim().length > 0) {
                          return prev;
                        }
                        const timelinePart = overflowMeta.timeline_label.trim()
                          ? ` · 周期 ${overflowMeta.timeline_label.trim()}`
                          : "";
                        return {
                          ...prev,
                          [post.post_id]: `我可承接该实盘转单（预算 ${overflowMeta.budget_band_label}${timelinePart}），档期与交付经验匹配，欢迎对接需求详情。`,
                        };
                      });
                      onNotifyToast?.(
                        "已展开揭榜接洽回复框并填入接洽意向，确认后点击发送即可对接",
                      );
                    }}
                  >
                    {isOwnPost
                      ? "查看揭榜对接"
                      : inquiringPostId === post.post_id
                        ? "接通中…"
                        : "🤝 一键揭榜接洽"}
                  </button>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    fontSize: "12.5px",
                  }}
                >
                  <span
                    data-testid="plaza-overflow-budget-band"
                    style={{
                      padding: "3px 9px",
                      borderRadius: 8,
                      background: "var(--bg-surface)",
                      border: "1px solid var(--border-subtle)",
                      fontWeight: 700,
                      color: "var(--text-primary)",
                    }}
                  >
                    💰 核实预算：{overflowMeta.budget_band_label}
                  </span>

                  {overflowMeta.timeline_label.trim().length > 0 ? (
                    <span
                      data-testid="plaza-overflow-timeline"
                      style={{
                        padding: "3px 9px",
                        borderRadius: 8,
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-subtle)",
                        fontWeight: 600,
                        color: "var(--text-primary)",
                      }}
                    >
                      🗓️ 交付周期：{overflowMeta.timeline_label}
                    </span>
                  ) : null}

                  {overflowMeta.referral_fee_note &&
                  overflowMeta.referral_fee_note.trim().length > 0 ? (
                    <span
                      data-testid="plaza-overflow-referral-note"
                      style={{
                        padding: "3px 9px",
                        borderRadius: 8,
                        background: "rgba(16, 185, 129, 0.1)",
                        border: "1px solid rgba(16, 185, 129, 0.3)",
                        fontWeight: 600,
                        color: "var(--accent-green, #059669)",
                      }}
                    >
                      🤝 转介绍分润约定：{overflowMeta.referral_fee_note.trim()}
                    </span>
                  ) : null}
                </div>

                {overflowMeta.tech_stack_tags.length > 0 ? (
                  <div
                    data-testid="plaza-overflow-tech-tags"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    {overflowMeta.tech_stack_tags.map((stackTag) => {
                      const cleanStackTag = stackTag.trim().replace(/^#+/, "");
                      if (!cleanStackTag) return null;
                      return (
                        <button
                          key={cleanStackTag}
                          type="button"
                          className="bc-minimal-tag-pill"
                          onClick={() => onSelectTag(cleanStackTag)}
                        >
                          #{cleanStackTag}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}

            {showDistinctTitle ? (
              <h3 className="bc-minimal-post-title">{post.title}</h3>
            ) : null}

            <div className="bc-minimal-post-body">
              <MarkdownBody
                text={post.body}
                onClickMention={onOpenProfile}
                onClickTag={onSelectTag}
              />
            </div>

            {extraPostTags.length > 0 ? (
              <div
                className="bc-minimal-post-tags"
                data-testid={`post-tags-${post.post_id}`}
              >
                {extraPostTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="bc-minimal-tag-pill"
                    data-testid={`post-tag-pill-${tag}`}
                    onClick={() => onSelectTag(tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            ) : null}
          </>
        )}

        {post.artifact ? (
          <div className="bc-minimal-artifact-box">
            <div className="bc-minimal-artifact-head">
              <FileText size={13} strokeWidth={1.65} />
              <span>{post.artifact.filename}</span>
            </div>
            <pre className="bc-code-pre bc-editorial-code-pre">
              <code>{post.artifact.content}</code>
            </pre>
          </div>
        ) : null}

        {post.screening?.enabled ? (
          <div
            data-testid="post-brand-guardian-strip"
            className="bc-minimal-guardian-line"
          >
            <span className="bc-minimal-guardian-label">
              <span className="bc-minimal-guardian-dot" aria-hidden="true" />
              <span>AI 助理在线接待</span>
            </span>

            {isOwnPost ? (
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="bc-minimal-inquire-pill"
                  data-testid="post-intake-link-btn"
                  disabled={generatingPostIntakeId === post.post_id}
                  title="生成并复制携带本帖供给背景的免登录 AI 接洽外链"
                  onClick={() => {
                    if (generatingPostIntakeId) return;
                    const derivedTitle =
                      (
                        post.title.trim() ||
                        post.body.split(/\r?\n/)[0]?.trim() ||
                        ""
                      ).slice(0, 64) ||
                      `${post.author.display_name} · 商务合作接洽席`;
                    setGeneratingPostIntakeId(post.post_id);
                    void platformApi
                      .upsertIntakeLink({
                        source_kind: "post",
                        source_post_id: post.post_id,
                        public_title: derivedTitle,
                      })
                      .then(async (res) => {
                        onIntakeLinkCreated?.();
                        const fullUrl =
                          typeof window !== "undefined"
                            ? `${window.location.origin}${res.public_path}`
                            : res.public_path;
                        const ok = await copyPlazaTextWithFallback(fullUrl);
                        onNotifyToast?.(
                          ok
                            ? "🔗 已生成并复制本帖专属免登录 AI 接洽外链，可直接贴入微信或名片"
                            : `已生成本帖免登录接洽外链（${res.public_path}），可在门神弹窗手动复制`,
                        );
                        if (!ok) {
                          onOpenIntakeModal?.("link_setup");
                        }
                      })
                      .catch((err) => {
                        onNotifyToast?.(
                          err instanceof Error
                            ? err.message
                            : "生成本帖专属接洽外链失败，请点击重试",
                        );
                      })
                      .finally(() => setGeneratingPostIntakeId(null));
                  }}
                >
                  {generatingPostIntakeId === post.post_id
                    ? "生成外链中…"
                    : "🔗 免登录接待外链"}
                </button>
                <button
                  type="button"
                  className="bc-minimal-inquire-pill"
                  data-testid="post-view-screening-btn"
                  onClick={() => onJumpToScreeningCenter?.()}
                >
                  查看初筛
                </button>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 6,
                  alignItems: "center",
                }}
              >
                <button
                  type="button"
                  className="bc-minimal-inquire-pill"
                  data-testid="post-inquire-btn"
                  disabled={inquiringPostId === post.post_id}
                  onClick={() => {
                    if (!onInquirePost || inquiringPostId) return;
                    setInquiringPostId(post.post_id);
                    void onInquirePost(post.post_id).finally(() =>
                      setInquiringPostId(null),
                    );
                  }}
                >
                  {inquiringPostId === post.post_id ? "接通中…" : "找助理聊"}
                </button>
                <button
                  type="button"
                  className="bc-minimal-inquire-pill"
                  data-testid="plaza-a2a-delegate-btn"
                  onClick={() => setA2aTargetPost(post)}
                >
                  🤖 派我的助手自动接洽
                </button>
              </div>
            )}
          </div>
        ) : null}

        <footer className="bc-minimal-post-footer">
          <div className="bc-minimal-post-actions">
            <button
              type="button"
              className={`bc-minimal-foot-btn ${likedByMe ? "liked" : ""}`}
              onClick={() => {
                onReactPost(post.post_id, "❤️");
                if (!likedByMe) {
                  onRecordPostFeedback?.(post.post_id, "useful");
                }
              }}
            >
              <Heart
                size={14}
                strokeWidth={1.65}
                fill={likedByMe ? "currentColor" : "none"}
              />
              <span>{likeCount > 0 ? String(likeCount) : "赞"}</span>
            </button>

            <button
              type="button"
              className={`bc-minimal-foot-btn ${isExpanded ? "active" : ""}`}
              data-testid={`toggle-comments-${post.post_id}`}
              onClick={() => void toggleComments(post.post_id)}
            >
              <MessageSquare size={14} strokeWidth={1.65} />
              <span>
                {post.comment_count > 0
                  ? String(post.comment_count)
                  : "评论"}
              </span>
            </button>

            <button
              type="button"
              className={`bc-minimal-foot-btn ${post.bookmarked_by_me ? "bookmarked" : ""}`}
              onClick={() => onBookmarkPost(post.post_id)}
            >
              <Bookmark
                size={14}
                strokeWidth={1.65}
                fill={post.bookmarked_by_me ? "currentColor" : "none"}
              />
              <span>{post.bookmarked_by_me ? "已收藏" : "收藏"}</span>
            </button>
          </div>

          {post.reusable_template && onOpenTemplateModal ? (
            <button
              type="button"
              className="bc-minimal-template-link"
              data-testid="try-this-template-btn"
              onClick={() => {
                if (post.reusable_template) {
                  onOpenTemplateModal(post.reusable_template);
                }
              }}
            >
              复用模板
            </button>
          ) : null}
        </footer>

        {isExpanded ? (
          <div className="bc-minimal-comments">
            {loadedComments.length > 0 ? (
              <div className="bc-minimal-comment-list">
                {loadedComments.map((cmt) => (
                  <div
                    key={cmt.comment_id}
                    className="bc-minimal-comment-item"
                    style={{ paddingLeft: cmt.parent_comment_id ? 22 : 0 }}
                  >
                    <button
                      type="button"
                      aria-label={`查看 ${cmt.author.display_name} (@${cmt.author.handle}) 的个人资料`}
                      onClick={() => onOpenProfile(cmt.author.handle)}
                      style={{
                        background: "transparent",
                        border: 0,
                        padding: 0,
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      <Avatar
                        hue={cmt.author.avatar_hue}
                        emoji={cmt.author.avatar_emoji}
                        label={cmt.author.display_name}
                        size={24}
                        kind={cmt.author.kind}
                        villager={null}
                      />
                    </button>
                    <div className="bc-minimal-comment-content">
                      <div className="bc-minimal-comment-meta">
                        <button
                          type="button"
                          className="bc-minimal-comment-name"
                          onClick={() => onOpenProfile(cmt.author.handle)}
                          style={{
                            background: "transparent",
                            border: 0,
                            padding: 0,
                            font: "inherit",
                            cursor: "pointer",
                          }}
                        >
                          {cmt.author.display_name}
                        </button>
                        <button
                          type="button"
                          className="bc-minimal-reply-btn"
                          onClick={() =>
                            setReplyingComment((prev) => ({
                              ...prev,
                              [post.post_id]: cmt,
                            }))
                          }
                        >
                          回复
                        </button>
                      </div>
                      {cmt.parent_preview ? (
                        <div className="bc-minimal-comment-parent">
                          <CornerDownRight size={11} />
                          <span>@{cmt.parent_preview.author_handle}</span>
                        </div>
                      ) : null}
                      <div className="bc-minimal-comment-text">
                        <MarkdownBody
                          text={cmt.body}
                          onClickMention={onOpenProfile}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="bc-minimal-comment-form">
              {replyParent ? (
                <div className="bc-minimal-replying-note">
                  <span>回复 {replyParent.author.display_name}</span>
                  <button
                    type="button"
                    className="bc-minimal-reply-btn"
                    onClick={() =>
                      setReplyingComment((prev) => ({
                        ...prev,
                        [post.post_id]: null,
                      }))
                    }
                  >
                    取消
                  </button>
                </div>
              ) : null}
              <div className="bc-minimal-comment-input-wrap">
                <input
                  type="text"
                  className="bc-field-input bc-minimal-input sm"
                  placeholder="添加评论…"
                  value={commentDrafts[post.post_id] ?? ""}
                  onChange={(e) =>
                    setCommentDrafts((prev) => ({
                      ...prev,
                      [post.post_id]: e.target.value,
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submitComment(post.post_id);
                    }
                  }}
                />
                <button
                  type="button"
                  className="bc-btn sm primary"
                  disabled={!(commentDrafts[post.post_id] ?? "").trim()}
                  onClick={() => void submitComment(post.post_id)}
                >
                  发送
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </article>
    );
  };

  const renderMobilePlazaNav = () => (
    <div className="bc-mobile-only-nav" data-testid="plaza-mobile-nav">
      <div className="bc-mobile-nav-pills" role="tablist" aria-label="广场栏目">
        {(
          [
            { key: "for_you", label: "发现" },
            { key: "following", label: "关注" },
            { key: "bot_showcase", label: "精选" },
          ] as const
        ).map((item) => {
          const isActive =
            selectedCircleId === null &&
            (item.key === "bot_showcase"
              ? tab === "bot_showcase" || tab === "channels"
              : tab === item.key);
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`bc-mobile-nav-pill ${isActive ? "active" : ""}`}
              data-testid={`mobile-plaza-tab-${item.key}`}
              onClick={() => {
                onSelectCircle?.(null);
                onSelectTab?.(item.key);
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <div className="bc-mobile-nav-right">
        <select
          className="bc-minimal-circle-select bc-mobile-circle-select"
          data-testid="mobile-plaza-circle-select"
          aria-label="切换圈子"
          value={selectedCircleId ?? ""}
          onChange={(e) => {
            const val = e.target.value;
            if (val === ":directory") onOpenCircleHub?.(false);
            else if (val === ":create-public") onOpenCreateCircleModal?.();
            else onSelectCircle?.(val || null);
          }}
        >
          <option value="">广场动态</option>
          {onOpenCircleHub && <option value=":directory">发现圈子</option>}
          {onOpenCreateCircleModal && <option value=":create-public">创建公开动态圈</option>}
          {allKnownCircles.map((c) => (
            <option key={c.circle_id} value={c.circle_id}>
              # {c.title}
            </option>
          ))}
        </select>
        {onOpenCircleHub || onOpenCreateCircleModal ? (
          <button
            type="button"
            className="bc-btn sm"
            data-testid="mobile-create-circle-btn"
            onClick={() => onOpenCircleHub ? onOpenCircleHub(true) : onOpenCreateCircleModal?.()}
          >
            + 新建
          </button>
        ) : null}
      </div>
    </div>
  );

  // ─── Mode B: Minimalist Circle Page (`圈子主页`) ──────────────────────────
  if (selectedCircleId !== null) {
    const isCircleFounder = Boolean(
      activeCircle &&
        (activeCircle.my_role === "founder" ||
          (me && activeCircle.creator_handle === me.handle)),
    );
    const canManageCircle = Boolean(
      activeCircle &&
        (isCircleFounder || activeCircle.my_role === "moderator"),
    );

    const verifiedCircleDetail =
      circleDetail && circleDetail.circle.circle_id === selectedCircleId
        ? circleDetail
        : null;
    const rawStreamPosts = verifiedCircleDetail?.stream_posts ?? [];
    const circleStreamPosts = rawStreamPosts.filter(
      (p) => !isPostDismissed(p.post_id),
    );
    const essencePosts = (verifiedCircleDetail?.essence_posts ?? []).filter(
      (p) => !isPostDismissed(p.post_id),
    );
    const pairings: readonly CirclePairingView[] =
      verifiedCircleDetail?.pairings ?? [];
    const essenceCount = activeCircle?.essence_count ?? essencePosts.length;

    return (
      <main
        className="bc-stage bc-editorial-stage"
        data-testid="circle-space-stage"
      >
        {renderMobilePlazaNav()}
        <div className="bc-stage-scroll">
          <div className="bc-minimal-plaza-container">
            {activeCircle ? (
              <>
                <header
                  className="bc-minimal-circle-header"
                  data-testid="circle-space-masthead"
                >
                  <div className="bc-minimal-circle-navrow">
                    <button
                      type="button"
                      className="bc-minimal-back-btn"
                      data-testid="circle-back-to-stream-btn"
                      onClick={() => onSelectCircle?.(null)}
                    >
                      <ArrowLeft size={14} strokeWidth={1.75} />
                      <span>发现</span>
                    </button>

                    <div className="bc-minimal-circle-actions">
                      {activeCircle.joined_by_me && onOpenOpportunities &&
                        <button type="button" className="bc-btn sm" onClick={onOpenOpportunities}>圈内机会</button>}
                      <button
                        type="button"
                        className={`bc-minimal-join-pill ${activeCircle.joined_by_me ? "joined" : "primary"}`}
                        data-testid="circle-join-toggle-btn"
                        disabled={activeCircle.my_role === "founder"}
                        onClick={() => {
                          if (activeCircle.joined_by_me) {
                            void onLeaveCircle?.(activeCircle.circle_id);
                          } else {
                            void onJoinCircle?.(activeCircle.circle_id);
                          }
                        }}
                      >
                        {activeCircle.joined_by_me ? "已加入" : "加入"}
                      </button>

                      {canManageCircle ? (
                        <div className="bc-minimal-overflow-wrap">
                          {isCircleFounder ? (
                            <button
                              type="button"
                              className={`bc-minimal-join-pill ${
                                stewardPopoverOpen ? "joined" : ""
                              }`}
                              data-testid="circle-edit-info-btn"
                              onClick={() =>
                                setStewardPopoverOpen((prev) => !prev)
                              }
                            >
                              编辑圈子信息
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={`bc-minimal-icon-btn ${stewardPopoverOpen ? "active" : ""}`}
                            data-testid="circle-steward-tune-btn"
                            title={isCircleFounder ? "编辑圈子信息与守圈规则" : "圈子设置"}
                            aria-label="圈子设置"
                            onClick={() =>
                              setStewardPopoverOpen((prev) => !prev)
                            }
                          >
                            <Settings size={15} strokeWidth={1.7} />
                          </button>

                          {stewardPopoverOpen ? (
                            <>
                              <div
                                className="bc-minimal-popover-scrim"
                                onClick={() => setStewardPopoverOpen(false)}
                              />
                              <div
                                className="bc-minimal-steward-popover"
                                data-testid="circle-steward-drawer"
                              >
                                {isCircleFounder ? (
                                  <div className="bc-minimal-field">
                                    <label className="bc-minimal-label">
                                      圈子名称
                                    </label>
                                    <input
                                      type="text"
                                      className="bc-field-input bc-minimal-input sm"
                                      data-testid="edit-circle-title-input"
                                      value={draftCircleTitle}
                                      onChange={(e) =>
                                        setDraftCircleTitle(e.target.value)
                                      }
                                    />
                                  </div>
                                ) : null}
                                <div className="bc-minimal-field">
                                  <label className="bc-minimal-label">
                                    圈子简介
                                  </label>
                                  <input
                                    type="text"
                                    className="bc-field-input bc-minimal-input sm"
                                    data-testid="edit-circle-manifesto-input"
                                    value={draftManifesto}
                                    onChange={(e) =>
                                      setDraftManifesto(e.target.value)
                                    }
                                  />
                                </div>
                                {isCircleFounder ? (
                                  <>
                                    <div className="bc-minimal-field">
                                      <label className="bc-minimal-label">
                                        所在城市（选填）
                                      </label>
                                      <input
                                        type="text"
                                        className="bc-field-input bc-minimal-input sm"
                                        data-testid="edit-circle-city-input"
                                        placeholder="如：杭州 / 上海"
                                        value={draftGeoCity}
                                        onChange={(e) =>
                                          setDraftGeoCity(e.target.value)
                                        }
                                      />
                                    </div>
                                    <div className="bc-minimal-field">
                                      <label className="bc-minimal-label">
                                        领域标签（逗号分隔，选填）
                                      </label>
                                      <input
                                        type="text"
                                        className="bc-field-input bc-minimal-input sm"
                                        data-testid="edit-circle-tags-input"
                                        placeholder="如：设计, 独立开发, 供应链"
                                        value={draftDomainTags}
                                        onChange={(e) =>
                                          setDraftDomainTags(e.target.value)
                                        }
                                      />
                                    </div>
                                    <div className="bc-minimal-field">
                                      <label className="bc-minimal-label">
                                        主题矿物色
                                      </label>
                                      <select
                                        className="bc-field-select bc-minimal-input sm"
                                        data-testid="edit-circle-tone-select"
                                        value={draftMineralTone}
                                        onChange={(e) =>
                                          setDraftMineralTone(
                                            e.target.value as CircleMineralTone,
                                          )
                                        }
                                      >
                                        <option value="slate">黛青灰 (slate)</option>
                                        <option value="celadon">青瓷绿 (celadon)</option>
                                        <option value="terracotta">赤陶暖橘 (terracotta)</option>
                                        <option value="ochre">赭石金 (ochre)</option>
                                        <option value="plum">烟紫梅 (plum)</option>
                                        <option value="moss">苔原绿 (moss)</option>
                                      </select>
                                    </div>
                                  </>
                                ) : null}
                                <div className="bc-minimal-field">
                                  <label className="bc-minimal-label">
                                    AI 自动过滤规则
                                  </label>
                                  <input
                                    type="text"
                                    className="bc-field-input bc-minimal-input sm"
                                    data-testid="edit-circle-rules-input"
                                    value={draftStewardRules}
                                    onChange={(e) =>
                                      setDraftStewardRules(e.target.value)
                                    }
                                  />
                                </div>
                                <div className="bc-minimal-popover-actions">
                                  <button
                                    type="button"
                                    className="bc-btn sm ghost"
                                    onClick={() => setStewardPopoverOpen(false)}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="bc-btn sm primary"
                                    data-testid="save-circle-edit-btn"
                                    disabled={
                                      savingSteward ||
                                      (isCircleFounder &&
                                        draftCircleTitle.trim().length < 2)
                                    }
                                    onClick={() =>
                                      void handleSaveStewardRules()
                                    }
                                  >
                                    {savingSteward ? "保存中…" : "保存"}
                                  </button>
                                </div>
                              </div>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="bc-minimal-circle-titlerow">
                    <span
                      className="bc-circle-monogram sm"
                      aria-hidden="true"
                    >
                      {activeCircle.monogram || activeCircle.title.slice(0, 1)}
                    </span>
                    <h1 className="bc-minimal-circle-title">
                      {activeCircle.title}
                    </h1>
                    <span className="bc-minimal-circle-members">
                      {String(activeCircle.member_count)} 成员
                    </span>
                  </div>

                  {activeCircle.manifesto ? (
                    <p className="bc-minimal-circle-desc">
                      {activeCircle.manifesto}
                    </p>
                  ) : null}
                </header>

                <nav
                  className="bc-minimal-underline-tabs"
                  aria-label="圈子栏目"
                >
                  <button
                    type="button"
                    className={`bc-minimal-tab ${circleTab === "stream" ? "active" : ""}`}
                    data-testid="circle-tab-stream"
                    onClick={() => setCircleTab("stream")}
                  >
                    动态
                  </button>
                  <button
                    type="button"
                    className={`bc-minimal-tab ${circleTab === "essence" ? "active" : ""}`}
                    data-testid="circle-tab-essence"
                    onClick={() => setCircleTab("essence")}
                  >
                    精选沉淀 Wiki
                    {essenceCount > 0 ? ` · ${String(essenceCount)}` : ""}
                  </button>
                  <button
                    type="button"
                    className={`bc-minimal-tab ${circleTab === "pairings" ? "active" : ""}`}
                    data-testid="circle-tab-pairings"
                    onClick={() => setCircleTab("pairings")}
                  >
                    圈内撮合
                    {pairings.length > 0 ? ` · ${String(pairings.length)}` : ""}
                  </button>
                </nav>

                {circleTab === "stream" ? (
                  <div className="bc-minimal-feed-stack">
                    {renderMinimalComposer()}

                    <div
                      className="bc-minimal-post-list"
                      data-testid="plaza-feed-list"
                    >
                      {(!verifiedCircleDetail || circleLoading) &&
                      circleStreamPosts.length === 0 ? (
                        <div className="bc-minimal-empty">
                          {circleLoading ? "加载中…" : "暂无动态，发布第一条信息吧。"}
                        </div>
                      ) : circleStreamPosts.length === 0 ? (
                        <div className="bc-minimal-empty">
                          暂无动态，发布第一条信息吧。
                        </div>
                      ) : (
                        circleStreamPosts.map((post) =>
                          renderMinimalPostCard(post, {
                            inCircleSpace: true,
                            circleId: activeCircle.circle_id,
                            canCurateEssence: canManageCircle,
                          }),
                        )
                      )}
                    </div>
                  </div>
                ) : null}

                {circleTab === "essence" ? (
                  <section
                    className="bc-minimal-post-list"
                    data-testid="circle-essence-shelf"
                  >
                    {essencePosts.length === 0 ? (
                      <div className="bc-minimal-empty">暂无精选沉淀内容。</div>
                    ) : (
                      essencePosts.map((post) =>
                        renderMinimalPostCard(post, {
                          inCircleSpace: true,
                          circleId: activeCircle.circle_id,
                          canCurateEssence: canManageCircle,
                        }),
                      )
                    )}
                  </section>
                ) : null}

                {circleTab === "pairings" ? (
                  <section
                    className="bc-minimal-post-list"
                    data-testid="circle-pairings-list"
                  >
                    {pairings.length === 0 ? (
                      <div className="bc-minimal-empty">暂无圈内撮合推荐。</div>
                    ) : (
                      pairings.map((pairing) => {
                        const isConnecting =
                          connectingPairingId === pairing.pairing_id;
                        return (
                          <article
                            key={pairing.pairing_id}
                            className="bc-minimal-pairing-card"
                            data-testid={`circle-pairing-${pairing.pairing_id}`}
                          >
                            <div className="bc-minimal-pairing-top">
                              <span className="bc-minimal-pairing-meta">
                                契合度 {String(pairing.match_score_100)}%
                                {pairing.involves_me ? " · 与你相关" : ""}
                              </span>
                              <button
                                type="button"
                                className="bc-minimal-inquire-pill"
                                data-testid={`connect-pairing-btn-${pairing.pairing_id}`}
                                disabled={isConnecting}
                                onClick={() => {
                                  if (!onConnectCirclePairing || isConnecting) {
                                    return;
                                  }
                                  setConnectingPairingId(pairing.pairing_id);
                                  void onConnectCirclePairing(
                                    activeCircle.circle_id,
                                    pairing.pairing_id,
                                  ).finally(() => setConnectingPairingId(null));
                                }}
                              >
                                {isConnecting ? "接通中…" : "发起对接"}
                              </button>
                            </div>

                            <div className="bc-minimal-pairing-grid">
                              <div className="bc-minimal-pairing-side">
                                <div className="bc-minimal-pairing-author">
                                  <span>{pairing.post_a.author_display_name}</span>
                                  {(() => {
                                    const badgeA =
                                      resolveModalityBadge(
                                        pairing.post_a.content_modality,
                                      ) ??
                                      (pairing.post_b.content_modality === "demand"
                                        ? { label: "供给", tone: "supply" }
                                        : pairing.post_b.content_modality === "supply"
                                          ? { label: "需求", tone: "demand" }
                                          : null);
                                    return badgeA ? (
                                      <span
                                        className={`bc-modality-badge ${badgeA.tone}`}
                                      >
                                        {badgeA.label}
                                      </span>
                                    ) : null;
                                  })()}
                                </div>
                                <div className="bc-minimal-pairing-excerpt">
                                  {pairing.post_a.title ||
                                    pairing.post_a.body_excerpt}
                                </div>
                              </div>
                              <ArrowLeftRight
                                size={14}
                                strokeWidth={1.6}
                                className="bc-minimal-pairing-icon"
                              />
                              <div className="bc-minimal-pairing-side">
                                <div className="bc-minimal-pairing-author">
                                  <span>{pairing.post_b.author_display_name}</span>
                                  {(() => {
                                    const badgeB =
                                      resolveModalityBadge(
                                        pairing.post_b.content_modality,
                                      ) ??
                                      (pairing.post_a.content_modality === "supply"
                                        ? { label: "需求", tone: "demand" }
                                        : pairing.post_a.content_modality === "demand"
                                          ? { label: "供给", tone: "supply" }
                                          : null);
                                    return badgeB ? (
                                      <span
                                        className={`bc-modality-badge ${badgeB.tone}`}
                                      >
                                        {badgeB.label}
                                      </span>
                                    ) : null;
                                  })()}
                                </div>
                                <div className="bc-minimal-pairing-excerpt">
                                  {pairing.post_b.title ||
                                    pairing.post_b.body_excerpt}
                                </div>
                              </div>
                            </div>

                            {pairing.reason_zh ? (
                              <div className="bc-minimal-pairing-reason">
                                {pairing.reason_zh}
                              </div>
                            ) : null}
                          </article>
                        );
                      })
                    )}
                  </section>
                ) : null}
              </>
            ) : (
              <div className="bc-minimal-empty">
                {circleLoading ? "加载中…" : "未找到该圈子。"}
              </div>
            )}
          </div>
        </div>

        {!onOpenSharePoster ? (
          <CampSharePosterModal
            open={posterPost !== null}
            post={posterPost}
            hostActor={posterPost?.author ?? null}
            guardianVillager={
              posterPost?.screening?.bot?.villager ??
              posterPost?.author.villager ??
              null
            }
            guardianName={resolvePosterGuardianName(
              posterPost,
              selectableScreeningBots,
              me,
            )}
            onClose={() => setPosterPost(null)}
          />
        ) : null}
        {a2aTargetPost ? (
          <PlazaA2ANegotiationModal
            key={`${me?.actor_id ?? "guest"}:${a2aTargetPost.post_id}`}
            open={true}
            post={a2aTargetPost}
            me={me}
            availableBots={availableBots}
            onClose={() => setA2aTargetPost(null)}
            {...(onNotifyToast ? { onNotifyToast } : {})}
          />
        ) : null}
      </main>
    );
  }

  // ─── Mode A: Minimalist Discovery Feed (`发现`) ──────────────────────────
  const normalizedPlazaSearch = plazaSearchQuery.trim().toLowerCase();
  const visibleBasePosts = posts.filter((p) => !isPostDismissed(p.post_id));
  const overflowLeadsCount = visibleBasePosts.filter((p) =>
    Boolean(p.overflow_lead_meta),
  ).length;
  const certifiedSupplyCount = visibleBasePosts.filter((p) =>
    isCertifiedSupplyPost(p),
  ).length;

  const filteredPublicPosts = posts.filter((p) => {
    if (focusedPostId && p.post_id === focusedPostId) return true;
    if (savedOnly && !p.bookmarked_by_me) return false;
    if (isPostDismissed(p.post_id)) return false;
    if (aiScreeningOnly && !p.screening?.enabled) return false;
    if (
      commercialStreamFilter === "overflow_leads" &&
      !p.overflow_lead_meta
    ) {
      return false;
    }
    if (
      commercialStreamFilter === "certified_supply" &&
      !isCertifiedSupplyPost(p)
    ) {
      return false;
    }
    if (!normalizedPlazaSearch) return true;
    const haystack = [
      p.title,
      p.body,
      p.author.display_name,
      p.author.handle,
      p.circle?.title ?? "",
      ...p.tags,
      p.overflow_lead_meta?.budget_band_label ?? "",
      p.overflow_lead_meta?.timeline_label ?? "",
      ...(p.overflow_lead_meta?.tech_stack_tags ?? []),
      p.overflow_lead_meta?.referral_fee_note ?? "",
      ...(p.author_commercial_proof?.certified_service_titles ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedPlazaSearch);
  });

  const discoveryTitle =
    tab === "following"
      ? "关注"
      : tab === "bot_showcase" || tab === "channels"
        ? "精选"
        : "发现";

  return (
    <main className="bc-stage bc-editorial-stage">
      <header
        ref={discoveryTopbarRef}
        className="bc-minimal-discovery-topbar"
      >
        <div className="bc-minimal-discovery-topbar-inner">
          <div className="bc-minimal-discovery-heading">
            <h1 className="bc-minimal-discovery-title">{discoveryTitle}</h1>
            {onOpenCircleHub && (
              <button className="bc-btn" type="button" onClick={() => onOpenCircleHub(false)}>圈子</button>
            )}
            {onOpenOpportunities ? (
              <button className="bc-btn" type="button" onClick={onOpenOpportunities}>合作机会</button>
            ) : null}
            {selectedTag ? (
              <button
                type="button"
                className="bc-minimal-tag-clear"
                onClick={onClearTag}
              >
                #{selectedTag} ×
              </button>
            ) : null}
          </div>

          <div className="bc-minimal-discovery-actions">
            <div className="bc-plaza-search-box">
              <Search size={13} strokeWidth={1.8} aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                className="bc-plaza-search-input"
                data-testid="plaza-search-input"
                placeholder="搜索动态、圈子或关键词…"
                aria-label="搜索广场动态"
                value={plazaSearchQuery}
                onChange={(e) => updatePlazaSearchQuery(e.target.value)}
              />
              {plazaSearchQuery ? (
                <button
                  type="button"
                  className="bc-plaza-search-clear"
                  aria-label="清空搜索"
                  onClick={() => updatePlazaSearchQuery("")}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>

            <button
              type="button"
              className={`bc-plaza-filter-chip ${aiScreeningOnly ? "active" : ""}`}
              data-testid="plaza-ai-screening-filter-btn"
              aria-pressed={aiScreeningOnly}
              onClick={() => setAiScreeningOnly((prev) => !prev)}
            >
              <span className="bc-minimal-assist-dot" aria-hidden="true" />
              <span>仅看可 AI 对接</span>
            </button>
            {onRefreshFeed ? (
              <button
                type="button"
                className="bc-minimal-icon-btn"
                data-testid="plaza-refresh-feed-btn"
                disabled={feedRefreshing}
                title="刷新"
                aria-label="刷新"
                onClick={() => void onRefreshFeed("refresh")}
              >
                <RefreshCw
                  size={15}
                  strokeWidth={1.7}
                  className={feedRefreshing ? "bc-spin-icon" : ""}
                />
              </button>
            ) : null}

            {onToggleSavedOnly ? (
              <button
                type="button"
                className={`bc-minimal-icon-btn ${savedOnly ? "active" : ""}`}
                data-testid="plaza-saved-filter-btn"
                title={savedOnly ? "显示全部动态" : "仅看已收藏"}
                aria-label="收藏筛选"
                aria-pressed={savedOnly}
                onClick={onToggleSavedOnly}
              >
                <Bookmark
                  size={15}
                  strokeWidth={1.7}
                  fill={savedOnly ? "currentColor" : "none"}
                />
              </button>
            ) : null}

            {canReturnToPreviousThread && onReturnToPreviousThread ? (
              <div className="bc-minimal-overflow-wrap bc-plaza-topbar-more-wrap">
                <button
                  type="button"
                  className={`bc-minimal-icon-btn ${headerMoreOpen ? "active" : ""}`}
                  data-testid="plaza-topbar-more-btn"
                  aria-label="更多视图操作"
                  aria-expanded={headerMoreOpen}
                  onClick={() => {
                    const rect =
                      discoveryTopbarRef.current?.getBoundingClientRect();
                    if (rect && rect.bottom > 0) {
                      setHeaderMoreTopPx(Math.round(rect.bottom + 6));
                    }
                    setHeaderMoreOpen((prev) => !prev);
                  }}
                >
                  <MoreHorizontal size={15} strokeWidth={1.7} />
                </button>
                {headerMoreOpen ? (
                  <>
                    <div
                      className="bc-minimal-popover-scrim bc-plaza-topbar-scrim"
                      onClick={() => setHeaderMoreOpen(false)}
                    />
                    <div
                      className="bc-minimal-overflow-menu bc-plaza-topbar-more-menu"
                      data-testid="plaza-topbar-more-menu"
                      role="menu"
                      style={
                        headerMoreTopPx !== null
                          ? ({
                              "--bc-mobile-popover-top": `${String(headerMoreTopPx)}px`,
                            } as CSSProperties)
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        className="bc-minimal-menu-item"
                        data-testid="return-previous-thread-btn"
                        onClick={() => {
                          setHeaderMoreOpen(false);
                          onReturnToPreviousThread();
                        }}
                      >
                        返回上次会话
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </header>
      {renderMobilePlazaNav()}

      <div className="bc-stage-scroll">
        <div className="bc-minimal-plaza-container">
          <nav
            data-testid="plaza-commercial-filter-bar"
            aria-label="广场商业流动性筛选"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
              marginBottom: 10,
            }}
          >
            {(
              [
                {
                  key: "all",
                  label: "全部动态",
                  count: null,
                  testId: "plaza-commercial-filter-all",
                },
                {
                  key: "overflow_leads",
                  label: "🔥 实盘转包商机",
                  count: overflowLeadsCount,
                  testId: "plaza-commercial-filter-overflow",
                },
                {
                  key: "certified_supply",
                  label: "📦 认证服务供给",
                  count: certifiedSupplyCount,
                  testId: "plaza-commercial-filter-supply",
                },
              ] as const
            ).map((pill) => {
              const active = commercialStreamFilter === pill.key;
              return (
                <button
                  key={pill.key}
                  type="button"
                  className={`bc-plaza-filter-chip ${active ? "active" : ""}`}
                  data-testid={pill.testId}
                  aria-pressed={active}
                  onClick={() => setCommercialStreamFilter(pill.key)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontWeight: active ? 700 : 600,
                  }}
                >
                  <span>{pill.label}</span>
                  {pill.count !== null && pill.count > 0 ? (
                    <span
                      style={{
                        fontSize: "11px",
                        padding: "0 6px",
                        borderRadius: 999,
                        background: active
                          ? "rgba(255, 255, 255, 0.22)"
                          : "var(--bg-elevated)",
                      }}
                    >
                      {String(pill.count)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          {renderMinimalComposer()}

          {focusedPostId && focusedPostStatus === "not_found" ? (
            <div
              className="bc-minimal-empty"
              data-testid="plaza-focused-post-missing"
              role="status"
            >
              未能定位目标动态：该动态可能已被删除或当前不可见。
            </div>
          ) : null}

          <div className="bc-minimal-post-list" data-testid="plaza-feed-list">
            {filteredPublicPosts.length === 0 ? (
              <div className="bc-minimal-empty">
                {savedOnly
                  ? "暂无已收藏内容。"
                  : commercialStreamFilter === "overflow_leads"
                    ? "暂无实盘转包商机，主理人婉拒不匹配或满档线索时可一键脱敏转荐至此。"
                    : commercialStreamFilter === "certified_supply"
                      ? "暂无认证服务供给动态。"
                      : tab === "following"
                        ? "关注感兴趣的人后，这里会显示他们的动态。"
                        : tab === "bot_showcase" || tab === "channels"
                          ? "暂无精选内容。"
                          : "暂无动态。"}
              </div>
            ) : (
              filteredPublicPosts.map((post) =>
                renderMinimalPostCard(post, {
                  inCircleSpace: false,
                  circleId: post.circle?.circle_id ?? null,
                  canCurateEssence: false,
                }),
              )
            )}
          </div>

          {feedHasMore && onRefreshFeed ? (
            <div className="bc-minimal-feed-more">
              <button
                type="button"
                className="bc-minimal-more-btn"
                data-testid="plaza-load-more-btn"
                disabled={feedRefreshing}
                onClick={() => void onRefreshFeed("load_more")}
              >
                {feedRefreshing ? "加载中…" : "加载更多"}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {!onOpenSharePoster ? (
        <CampSharePosterModal
          open={posterPost !== null}
          post={posterPost}
          hostActor={posterPost?.author ?? null}
          guardianVillager={
            posterPost?.screening?.bot?.villager ??
            posterPost?.author.villager ??
            null
          }
          guardianName={resolvePosterGuardianName(
            posterPost,
            selectableScreeningBots,
            me,
          )}
          intakePublicPath={intakePublicPath}
          onClose={() => setPosterPost(null)}
        />
      ) : null}
      {a2aTargetPost ? (
        <PlazaA2ANegotiationModal
          key={`${me?.actor_id ?? "guest"}:${a2aTargetPost.post_id}`}
          open={true}
          post={a2aTargetPost}
          me={me}
          availableBots={availableBots}
          onClose={() => setA2aTargetPost(null)}
          {...(onNotifyToast ? { onNotifyToast } : {})}
        />
      ) : null}
    </main>
  );
}
