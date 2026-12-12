import { ArrowRight, ChevronDown, Inbox, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import type {
  A2ANegotiationSessionView,
  CommercialRoiSummaryView,
  PublicIntakeOwnerSessionView,
  ScreeningSessionStatus,
  ScreeningSessionView,
} from "../types.js";
import { formatShortTime, stripMarkdownToPlainText } from "../utils.js";

export type InboxPage = "host" | "applicant" | "assistants" | "receipts";

export type UnifiedScreeningLead = {
  readonly key: string;
  readonly status: ScreeningSessionStatus;
  readonly score: number | null;
  readonly updatedAt: string;
} & (
  | { readonly kind: "external"; readonly ext: PublicIntakeOwnerSessionView }
  | { readonly kind: "internal"; readonly session: ScreeningSessionView }
);

interface NegotiationStatus {
  readonly state: A2ANegotiationSessionView["state"];
  readonly my_conclusion_card: Pick<
    NonNullable<A2ANegotiationSessionView["my_conclusion_card"]>, "decision" | "terminal_outcome"
  > | null;
  readonly peer_decision_status: A2ANegotiationSessionView["peer_decision_status"];
}

export function needsNegotiationDecision(session: NegotiationStatus): boolean {
  // A closed negotiation can retain an undecided card. The server rejects new decisions.
  return session.state === "awaiting_owners" &&
    session.my_conclusion_card?.decision === "pending" &&
    session.my_conclusion_card.terminal_outcome !== "mismatched" &&
    session.peer_decision_status !== "rejected";
}

export function needsFollowup(item: ScreeningSessionView | PublicIntakeOwnerSessionView): boolean {
  if ("host_action_status" in item &&
      (item.is_sample || item.host_action_status === "archived" ||
        item.host_action_status === "proposal_drafted")) {
    return false;
  }
  return !item.linked_proposal_task_id &&
    (item.status === "matched" || item.status === "collecting" ||
     item.status === "borderline" || String(item.status) === "pending_host_confirm");
}

export function leadPriority(lead: UnifiedScreeningLead): number {
  const item = lead.kind === "external" ? lead.ext : lead.session;
  if (!needsFollowup(item)) return 2;
  return item.status === "collecting" ? 1 : 0;
}

export function matchesInboxSearch(lead: UnifiedScreeningLead, host: boolean, query: string): boolean {
  if (!query) return true;
  if (lead.kind === "external") {
    const s = lead.ext;
    return [s.guest_display_name, s.guest_org, s.guest_contact_value, s.applicant_summary,
      s.reason_summary, ...s.qa_highlights].some(value => value.toLowerCase().includes(query));
  }
  const s = lead.session;
  const peer = host ? s.applicant : s.host;
  return [peer.display_name, peer.handle, s.source_post_title, s.title, s.applicant_summary,
    host ? s.reason_summary : "", ...s.qa_highlights].some(value => value?.toLowerCase().includes(query));
}

export function LeadSummary({ lead, host }: {
  readonly lead: UnifiedScreeningLead;
  readonly host: boolean;
}) {
  const external = lead.kind === "external" ? lead.ext : null;
  const internal = lead.kind === "internal" ? lead.session : null;
  const item = lead.kind === "external" ? lead.ext : lead.session;
  const peer = host ? internal?.applicant : internal?.host;
  const name = peer?.display_name || external?.guest_display_name || external?.guest_org || "未留名客户";
  const description = stripMarkdownToPlainText(
    item.applicant_summary || internal?.source_post_title || internal?.title ||
    item.qa_highlights.join(" · ") || (host ? item.reason_summary : "") || "查看咨询详情",
  );
  const source = external
    ? external.source_channel === "public_link" ? "咨询链接" : "粘贴导入"
    : internal?.source_kind === "post" ? "广场" : "个人主页";
  const status = host && item.linked_proposal_task_id
    ? "已有报价"
    : host && item.status === "matched"
      ? external ? (external.is_sample ? "已匹配" : "待跟进") : "待接手"
      : !host && item.status === "matched"
        ? "已通过初筛" : item.status_label_zh;

  return (
    <summary className="bc-inbox-summary">
      <span className="bc-inbox-person">
        <strong>{name}</strong>
        {external?.is_sample ? <span className="bc-inbox-sample">示例</span> : null}
        <span>{source}</span>
        <time dateTime={lead.updatedAt}>{formatShortTime(lead.updatedAt)}</time>
      </span>
      <span className="bc-inbox-excerpt">{description}</span>
      <span className="bc-inbox-status" data-priority={host && needsFollowup(item)}>
        {host && item.scorecard?.hard_disqualifier && item.status === "matched"
          ? "条件有冲突，需复核" : status}
      </span>
      <ChevronDown size={16} aria-hidden="true" />
    </summary>
  );
}

export function InboxEmpty({ title, children, receipt = false }: {
  readonly title: string;
  readonly children: ReactNode;
  readonly receipt?: boolean;
}) {
  const Icon = receipt ? Wallet : Inbox;
  return (
    <section className="bc-inbox-empty">
      <div className="bc-inbox-empty-icon"><Icon size={27} strokeWidth={1.65} aria-hidden="true" /></div>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function formatWorkspaceMinorMoney(minor: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return (minor / 100).toLocaleString("zh-CN") + " " + code;
  return new Intl.NumberFormat("zh-CN", {
    style: "currency", currency: code, minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

export function WorkspaceReceipts({ roi, onOpenTasks, onOpenInbox }: {
  readonly roi: CommercialRoiSummaryView | null;
  readonly onOpenTasks: () => void;
  readonly onOpenInbox: () => void;
}) {
  const pipeline = roi?.pipeline;
  if (!roi || !pipeline) {
    return (
      <InboxEmpty title="收款数据暂不可用" receipt>
        <p>请稍后重新打开工作台，确认服务已连接。</p>
      </InboxEmpty>
    );
  }
  const buckets = (pipeline.by_currency.length > 0 ? pipeline.by_currency : [{
    currency: "CNY",
    identified_budget_minor: pipeline.cny_identified_budget_minor,
    quoted_total_minor: pipeline.cny_quoted_proposals_minor,
    client_locked_minor: pipeline.cny_client_locked_contracts_minor,
    change_orders_locked_minor: pipeline.cny_change_orders_locked_minor,
    paid_verified_minor: pipeline.cny_paid_verified_minor,
  }]).filter(bucket =>
    bucket.identified_budget_minor || bucket.quoted_total_minor || bucket.client_locked_minor ||
    bucket.change_orders_locked_minor || bucket.paid_verified_minor,
  );
  const progress = [
    ["待补充信息", pipeline.collecting_followup_count],
    ["通过初筛", roi.qualified_high_intent_count],
    ["已婉拒", roi.intercepted_invalid_count],
    ["待核预算", pipeline.unpriced_qualified_inquiries_count],
    ["已出报价", roi.proposals_generated_count],
    ["已签约", pipeline.client_locked_deals_count],
    ["待修改", pipeline.pending_revision_deals_count],
    ["待确认增补单", pipeline.pending_change_orders_count],
    ["已交割", pipeline.escrow_released_deals_count],
  ] as const;
  const visibleStats = progress.filter(([, value]) => value && value > 0);
  const median = pipeline.observed_turnaround.inquiry_to_quote_median_minutes;

  return (
    <section data-testid="commercial-roi-banner" className="bc-inbox-receipts">
      {buckets.length === 0 && visibleStats.length === 0 ? (
        <InboxEmpty title="还没有报价和收款记录" receipt>
          <p>从询盘起草报价后，可以在这里查看合同金额和收款进度。</p>
          <button type="button" className="bc-btn" onClick={onOpenInbox}>
            查看收到的询盘 <ArrowRight size={15} aria-hidden="true" />
          </button>
        </InboxEmpty>
      ) : (
        <>
          <div className="bc-inbox-toolbar">
            <div>
              <h2>报价与收款</h2>
              <p>近 {roi.window_days} 天 · 按原币种分别统计，不含演练示例</p>
            </div>
            <button type="button" className="bc-btn" onClick={onOpenTasks}>
              查看任务成果 <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
          {buckets.map(bucket => {
            const change = bucket.change_orders_locked_minor ?? 0;
            const received = bucket.paid_verified_minor ?? 0;
            const due = Math.max(0, bucket.client_locked_minor + change - received);
            const money = (minor: number) => formatWorkspaceMinorMoney(minor, bucket.currency);
            return (
              <section key={bucket.currency} className="bc-inbox-ledger">
                <h3>{bucket.currency}</h3>
                <dl>
                  <div><dt>待收款</dt><dd>{money(due)}</dd></div>
                  <div><dt>已核实收款</dt><dd>{money(received)}</dd></div>
                  <div><dt>已签主合同</dt><dd>{money(bucket.client_locked_minor)}</dd></div>
                  <div><dt>合同增减额</dt><dd>{change > 0 ? "+" : ""}{money(change)}</dd></div>
                  <div><dt>已报价</dt><dd>{money(bucket.quoted_total_minor)}</dd></div>
                  <div><dt>询盘预算</dt><dd>{money(bucket.identified_budget_minor)}</dd></div>
                </dl>
              </section>
            );
          })}
          {buckets.length === 0 ? <p>还没有可统计的金额。</p> : null}
          {visibleStats.length > 0 ? (
            <section>
              <h3>业务进展</h3>
              <dl className="bc-inbox-progress">
                {visibleStats.map(([label, value]) => (
                  <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
              {median !== null ? <p>从询盘到报价的中位用时为 {Math.round(median)} 分钟。</p> : null}
            </section>
          ) : null}
        </>
      )}
    </section>
  );
}
