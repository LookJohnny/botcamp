import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkspaceStage, type WorkspaceStageProps } from "../src/client/components/WorkspaceStage.js";
import {
  matchesInboxSearch,
  needsFollowup,
  needsNegotiationDecision,
  WorkspaceReceipts,
} from "../src/client/components/WorkspaceInbox.js";
import type {
  CommercialRoiSummaryView,
  IntakeLinksOverviewResponse,
  PublicIntakeOwnerSessionView,
} from "../src/client/types.js";

const overview: IntakeLinksOverviewResponse = {
  active_link: null, links: [], sessions: [],
  funnel: {
    total_views: 0, total_sessions: 0, shielded_mismatched_count: 0,
    high_intent_matched_count: 0, borderline_count: 0, submitted_contact_count: 0,
    proposals_drafted_count: 0, estimated_saved_minutes: 0,
  },
};

const props: WorkspaceStageProps = {
  tasks: [], selectedTaskId: null, intakeOverview: overview,
  onOpenIntakeModal() {}, onOpenSchedulesManager() {}, onSelectSubTab() {},
  onInspectTask() {}, onApproveTask() {}, onAcceptTask() {}, async onReviseTask() {},
  onRollbackTask() {}, onStopTask() {}, onHandoffTask() {}, onPublishTaskToFeed() {},
  onJumpToThread() {},
};

const example: PublicIntakeOwnerSessionView = {
  intake_session_id: "s", link_id: "link", slug: "studio", source_channel: "public_link",
  guest_display_name: "陈女士", guest_org: "示例公司", guest_contact_kind: "email",
  guest_contact_value: "sarah@example.test", status: "matched", status_label_zh: "匹配",
  match_score: 80, applicant_summary: "品牌网站设计", reason_summary: "符合排期", qa_highlights: [],
  scorecard: {
    fit_score: 80, completeness_pct: 0, verified_count: 0, total_criteria_count: 0,
    hard_disqualifier: null, original_budget_text: null, fx_rate_note: null, missing_questions: [], criteria: [],
  },
  messages: [], submitted_at: null, host_action_status: "unread", linked_proposal_task_id: null,
  linked_thread_id: null, created_at: "2026-12-01", updated_at: "2026-12-02",
};

describe("对接中心", () => {
  it("leads with two clear actions and keeps empty reports, approvals and filters off the initial screen", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceStage, props));
    for (const text of ["对接中心", "任务成果", "定时任务", "收到的询盘", "我发起的", "助手协作", "收款概览"]) {
      expect(html).toContain(text);
    }
    expect(html.match(/粘贴询盘/g)).toHaveLength(1);
    expect(html.match(/获取咨询链接/g)).toHaveLength(1);
    for (const id of ["commercial-roi-banner", "workspace-a2a-negotiations-panel",
      "workspace-a2a-proposals-panel", "screening-export-csv-btn", "screening-sort-toggle"]) {
      expect(html).not.toContain(id);
    }
  });

  it("prioritizes open inquiries, excludes archived and sample work from action counts, and searches contacts", () => {
    const sessions: PublicIntakeOwnerSessionView[] = [
      { ...example, intake_session_id: "quoted", updated_at: "2026-12-05", linked_proposal_task_id: "task" },
      { ...example, intake_session_id: "archived", host_action_status: "archived" },
      { ...example, intake_session_id: "sample", is_sample: true },
      example,
    ];
    const html = renderToStaticMarkup(createElement(WorkspaceStage, {
      ...props, intakeOverview: { ...overview, sessions },
    }));
    expect(sessions.filter(needsFollowup)).toEqual([example]);
    expect(html).toContain("1 项待处理");
    expect(html).toContain('data-testid="intake-session-card-s"');
    expect(html.indexOf('data-testid="intake-session-card-s"')).toBeLessThan(html.indexOf("intake-session-card-quoted"));
    expect(html).not.toContain("intake-session-card-archived");
    expect(html).toContain("screening-export-csv-btn");
    expect(html).toContain("screening-filter-archived-btn");
    const row = { kind: "external" as const, ext: example, key: "s", score: 80,
      updatedAt: example.updated_at, status: example.status };
    expect(matchesInboxSearch(row, true, "sarah")).toBe(true);
    expect(matchesInboxSearch(row, true, "网站")).toBe(true);
    expect(matchesInboxSearch(row, true, "无关")).toBe(false);
  });

  it("only surfaces negotiations that can actually be decided", () => {
    const pending = {
      state: "awaiting_owners",
      my_conclusion_card: { decision: "pending", terminal_outcome: "matched" },
      peer_decision_status: "pending",
    } as const;
    expect(needsNegotiationDecision(pending)).toBe(true);
    expect(needsNegotiationDecision({ ...pending, state: "closed" })).toBe(false);
    expect(needsNegotiationDecision({ ...pending, peer_decision_status: "rejected" })).toBe(false);
    expect(needsNegotiationDecision({ ...pending, my_conclusion_card: null })).toBe(false);
    expect(needsNegotiationDecision({
      ...pending,
      my_conclusion_card: { decision: "pending", terminal_outcome: "mismatched" },
    })).toBe(false);
  });

  it("reports unavailable receipts separately from zero activity and preserves each currency", () => {
    const render = (roi: CommercialRoiSummaryView | null) =>
      renderToStaticMarkup(createElement(WorkspaceReceipts, { roi, onOpenTasks() {}, onOpenInbox() {} }));
    expect(render(null)).toContain("收款数据暂不可用");
    const pipeline = {
      primary_currency: "CNY", by_currency: [], cny_identified_budget_minor: 0,
      cny_quoted_proposals_minor: 0, cny_client_locked_contracts_minor: 0,
      unpriced_qualified_inquiries_count: 0, client_locked_deals_count: 0,
      amendment_awaiting_resign_count: 0, pending_revision_deals_count: 0,
      active_commercial_rules_count: 0, observed_turnaround: {
        inquiry_to_quote_median_minutes: null, quote_to_acceptance_median_hours: null, sample_size: 0,
      },
    };
    const summary: CommercialRoiSummaryView = {
      window_days: 30, total_inquiries: 0, external_link_inquiries: 0,
      pasted_inquiries: 0, intercepted_invalid_count: 0, qualified_high_intent_count: 0,
      borderline_review_count: 0, proposals_generated_count: 0, approved_deliverables_count: 0,
      estimated_saved_minutes: 0, net_released_hours: 0, hourly_rate_cny: 0,
      estimated_capacity_value_cny: 0, valuation_basis: "capacity_estimate", local_cli_runs_count: 0,
      connected_cli_families: [], platform_inference_markup_cny: 0, estimated_api_cost_avoided_cny: 0,
      billing_mode: "byo_cli_zero_markup", pipeline,
    };
    expect(render(summary)).toContain("还没有报价和收款记录");
    expect(render(summary)).not.toContain("待收款");
    const base = {
      currency: "USD", identified_budget_minor: 0, identified_deals_count: 0, quoted_total_minor: 10000,
      quoted_deals_count: 1, client_locked_minor: 10000, client_locked_deals_count: 1,
      pending_revision_minor: 0, pending_revision_deals_count: 0,
      change_orders_locked_minor: -101, paid_verified_minor: 2000,
    };
    const html = render({ ...summary, pipeline: { ...pipeline, by_currency: [
      base, { ...base, currency: "CNY", change_orders_locked_minor: 999 },
    ] } });
    expect(html).toContain("USD");
    expect(html).toContain("CNY");
    expect(html).toContain("78.99");
    expect(html).toContain("89.99");
  });
});
