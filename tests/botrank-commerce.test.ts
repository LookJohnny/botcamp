import { createHmac, randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type {
  A2ANegotiationSessionView, CommercialDealMilestoneView, RankTrace,
} from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type {
  DraftCommercialProposalResponse, EvaluatePastedInquiryResponse, IntakeLinksOverviewResponse,
  OwnerTaskClientAcceptanceView, PlatformSocialPostView, PublicClientAcceptanceLandingView, ScreeningSessionView,
} from "../services/api/src/platform-store.js";
import { screenProposedTerms } from "../services/api/src/screening-engine.js";

let gateway: BotCampApiGateway;
afterEach(() => gateway?.close());

async function company(label: string | undefined = "CNY 60000") {
  const key = randomUUID();
  gateway = new BotCampApiGateway({
    deploymentMode: "saas", platformDbPath: ":memory:", autoSeedPlatform: true, cleanWorkspaceBootstrap: true,
    allowDevImpersonation: false, defaultBrowserPrincipalId: null, billingWebhookSecret: key,
  });
  const call = (token?: string) => async <T>(path: string, body?: unknown, status?: number) => {
    const result = await gateway.dispatch({ path: "/v1/platform/" + path,
      headers: token ? { authorization: "Bearer " + token } : {}, method: body ? "POST" : "GET",
      ...(body ? { body } : {}) });
    expect(status === undefined ? result.status < 300 : result.status === status,
      path + " HTTP " + String(result.status) + (result.status >= 400 ? " " + JSON.stringify(result.body) : "")).toBe(true);
    return result.body as T;
  };
  const guest = call();
  const account = async (handle: string) => {
    const { session_token } = await guest<{ session_token: string }>("auth/register", {
      display_name: handle, handle, password: randomUUID(),
    });
    return call(session_token);
  };
  const seller = await account("atelier_intake");
  const buyer = await account("distributor_client");
  const third = await account("other_account");
  const title = "仓库库存与调拨看板";
  const brief = "采购仓库库存与调拨看板，需品类联动和补货统计，每周出异常清单。";
  const { post } = await seller<{ post: PlatformSocialPostView }>("social/posts", {
    title, body: title + "，提供跨境工业品库存分析与可视化。", post_category: "service", allow_agent_assist: true,
    screening: { enabled: true, goal: "库存管理系统开发", questions: "目标预算和交期？", reject_rules: "" },
  });
  await seller("intake-links", {
    criteria_summary: "跨境工业品库存管理软件开发。", questions_to_ask: "请说明具体方案、预算、上线日期。",
    service_menu: [{ id: "inventory", title, budget_band_label: label, timeline_label: "30 天",
      deliverable_summary: "库存分析、调拨预警和补货统计" }],
  });
  const trace = async (account: typeof seller, id: string) =>
    (await account<{ trace: RankTrace }>("botrank", { kind: "trace", recommendationId: id })).trace;
  const negotiate = async (overrides: object = {}) => {
    const { session } = await buyer<{ session: A2ANegotiationSessionView }>("a2a/negotiations", {
      source_post_id: post.post_id, public_brief: brief,
      public_initial_budget: { amount_minor: 3_000_000, currency: "CNY" },
      private_max_budget_ceiling: { amount_minor: 5_378_200, currency: "CNY" },
      max_turns: 4, target_delivery_days: 35, ...overrides,
    });
    return session;
  };
  return { buyer, seller, guest, third, post, key, trace, negotiate };
}

it("replaces the reserve-derived legacy anchor using only a named public package and a weighted compromise", async () => {
  const { buyer, seller, third, trace, negotiate } = await company();
  await seller("commercial/rules", {
    category: "min_price_floor", title: "内部限制", clause_text: "私密限价样本",
    visibility: "internal_guardrail_only", enabled: true, effect: { min_price_minor: 4_022_800, currency: "CNY" },
  });
  const session = await negotiate();
  expect(session.terminal_outcome).toBe("matched");
  expect(session.turns.map(turn => turn.kind)).toEqual(["offer", "counter", "counter", "accept"]);
  expect(session.my_conclusion_card?.agreed_offer?.proposed_price?.amount_minor).toBe(4_500_000);
  expect(JSON.stringify(session)).not.toMatch(/私密限价样本|4022800|5378200/);
  const ref = session.botrank;
  if (!ref) throw new Error("Expected a traceable conclusion");
  expect((await trace(buyer, ref.recommendationId)).events.map(e => e.kind)).toEqual(["negotiating"]);
  await third("botrank", { kind: "trace", recommendationId: ref.recommendationId }, 404);
  const path = "a2a/negotiations/" + session.session_id + "/decision";
  await buyer(path, { decision: "accept" });
  expect((await trace(buyer, ref.recommendationId)).events.map(e => e.kind)).toEqual(["negotiating"]);
  await seller(path, { decision: "reject" });
  expect((await trace(buyer, ref.recommendationId)).events.map(e => e.kind)).toEqual(["negotiating", "cancelled"]);
});

it("will not encode the private floor as a catalog price or turn a currency guess into an agreement", async () => {
  const { seller, negotiate } = await company("按功能核定");
  await seller("commercial/rules", {
    category: "min_price_floor", title: "私有预留", clause_text: "仅主理人可见",
    visibility: "internal_guardrail_only", enabled: true, effect: { min_price_minor: 4_000_000, currency: "CNY" },
  });
  const session = await negotiate();
  expect(session.terminal_outcome).toBe("escalate_to_human");
  expect(session.turns[1]?.offer.proposed_price).toBeNull();
  const cross = await negotiate({
    public_initial_budget: { amount_minor: 1_000_000, currency: "USD" }, private_max_budget_ceiling: null,
  });
  expect(cross.terminal_outcome).toBe("escalate_to_human");
  expect(screenProposedTerms({ goal: "人民币至少8万", questions: "", rejectRules: "人民币不足8万元不接",
    budget: { amount_minor: 5_000_000, currency: "USD" }, deliveryDays: null })).toBe("needs_detail");
});

it("keeps unsupported currency codes for manual review and does not discount a seller's delivery constraint", async () => {
  const { seller, negotiate } = await company();
  const unsupported = await negotiate({
    public_initial_budget: { amount_minor: 22_000, currency: "EUR" }, private_max_budget_ceiling: null,
  });
  expect(unsupported.terminal_outcome).toBe("escalate_to_human");
  expect(unsupported.turns[0]?.offer.proposed_price?.currency).toBe("EUR");
  await seller("commercial/rules", {
    category: "delivery_duration", title: "实际排期", clause_text: "需要六周",
    visibility: "internal_guardrail_only", enabled: true, effect: { delivery_weeks: 6 },
  });
  const impossible = await negotiate({ target_delivery_days: 35 });
  expect(impossible.terminal_outcome).toBe("escalate_to_human");
  expect(impossible.my_conclusion_card?.agreed_offer).toBeNull();
  expect(JSON.stringify(impossible)).not.toContain("需要六周");
});

it("links a private lead, published quote and signed revision without exposing pasted text or counting a demo", async () => {
  const { seller, third, guest, trace } = await company();
  const body = {
    guest_display_name: "吴经理", guest_contact_value: "client@example.test",
    inquiry_text: "我是采购仓储系统的项目负责人，负责预算审批。需要给 15 家工厂做库存调拨、销售订单和仓库盘点系统，预算 12 万元，计划 45 天上线，联系我安排演示。电话 13900002345。",
  };
  const sample = await seller<EvaluatePastedInquiryResponse>("commercial/evaluate-inquiry",
    { ...body, inquiry_text: body.inquiry_text + " 样例", is_sample: true });
  expect(sample.session.botrank).toBeUndefined();
  const { session } = await seller<EvaluatePastedInquiryResponse>("commercial/evaluate-inquiry", body);
  const id = session.botrank?.recommendationId;
  if (!id) throw new Error("Expected a real inbox candidate");
  const inbox = await seller<IntakeLinksOverviewResponse>("intake-links/overview");
  expect(inbox.sessions.find(r => r.intake_session_id === session.intake_session_id)?.botrank?.recommendationId).toBe(id);
  await third("botrank", { kind: "trace", recommendationId: id }, 404);
  const draft = await seller<DraftCommercialProposalResponse>("commercial/draft-proposal", {
    intake_session_id: session.intake_session_id, quoted_total_minor: 8_000_000, delivery_weeks: 6,
  });
  expect((await trace(seller, id)).events).toHaveLength(0);
  const path = "workspace/tasks/" + draft.task_id + "/client-acceptance";
  const { acceptance } = await seller<{ acceptance: OwnerTaskClientAcceptanceView }>(path, { status: "active" });
  await seller(path, { status: "active" });
  const landing = "public-acceptance/" + acceptance.token;
  const preview = await guest<PublicClientAcceptanceLandingView>(landing);
  await guest(landing + "/decision", {
    decision: "accept_scope", signer_name: "测试经理", signer_contact: "client@example.test",
    expected_revision: preview.current_revision, expected_content_sha256: preview.current_content_sha256,
  });
  const history = await trace(seller, id);
  expect(history.events.map(e => [e.kind, e.by])).toEqual([["quoted", "platform"], ["confirmed", "external"]]);
  expect(JSON.stringify(history)).not.toMatch(/13900002345|client@|吴经理|工厂做库存|:8000000\b/);
  expect(JSON.stringify(history)).not.toContain(acceptance.token);
});

it("links an authenticated screening to the host only and does not repeat an exposure on refresh", async () => {
  const { seller, buyer, post, trace } = await company();
  const { session } = await buyer<{ session: ScreeningSessionView }>("social/posts/" + post.post_id + "/inquire", {});
  const path = "screening/sessions/" + session.session_id;
  const load = async (account: typeof seller) => (await account<{ session: ScreeningSessionView }>(path)).session;
  expect((await load(buyer)).botrank).toBeUndefined();
  const first = await load(seller);
  expect(first.botrank).toBeDefined();
  expect((await load(seller)).botrank).toEqual(first.botrank);
  const data = await trace(seller, first.botrank?.recommendationId ?? "");
  expect(data.candidateId).toBe("screening:" + session.session_id);
  expect(data.domain).toBe("commerce");
});

it("attributes only verified settlement, all-stage delivery and refund to a linked A2A supplier", async () => {
  const { buyer, seller, guest, trace, negotiate, key } = await company();
  const session = await negotiate();
  const id = session.botrank?.recommendationId ?? "";
  const path = "a2a/negotiations/" + session.session_id + "/decision";
  await buyer(path, { decision: "accept" });
  const { drafted_proposal: quote } = await seller<{ drafted_proposal: DraftCommercialProposalResponse }>(path,
    { decision: "accept", auto_draft_deal_proposal: true });
  const task = "workspace/tasks/" + quote.task_id;
  const { acceptance } = await seller<{ acceptance: OwnerTaskClientAcceptanceView }>(task + "/client-acceptance", { status: "active" });
  const publicPath = "public-acceptance/" + acceptance.token;
  const read = () => guest<PublicClientAcceptanceLandingView>(publicPath);
  const preview = await read();
  await guest(publicPath + "/decision", {
    decision: "accept_scope", signer_name: "集采经理", signer_contact: "purchasing@example.test",
    expected_revision: preview.current_revision, expected_content_sha256: preview.current_content_sha256,
  });
  const stages = (await read()).milestones ?? [];
  expect(stages.length).toBeGreaterThan(1);
  const kinds = async () => (await trace(buyer, id)).events.map(e => e.kind);
  const settle = async (stage: CommercialDealMilestoneView, status: "settled" | "refunded" | "disputed") => {
    const rawBody = JSON.stringify({
      provider: "stripe", provider_event_id: status + "_" + stage.milestone_id, merchant_account_id: "synthetic",
      payment_id: "payment_" + stage.milestone_id, task_id: quote.task_id, milestone_id: stage.milestone_id,
      locked_revision: preview.current_revision,
      amount: { amount_minor: stage.amount_minor, currency: stage.currency }, status,
    });
    const signature = createHmac("sha256", key).update("stripe." + rawBody).digest("hex");
    const result = await gateway.handleRawHttpRequest({
      method: "POST", url: "/v1/a2a/settlement/webhooks/stripe", rawBody,
      headers: { "content-type": "application/json", "x-a2a-webhook-signature": "sha256=" + signature },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
  };
  for (const stage of stages) {
    const part = "/milestones/" + stage.milestone_id;
    await seller(task + part, { delivery_status: "preview_submitted", preview_note_md: "交付预览及验收清单" });
    const current = (await read()).milestones?.find(m => m.milestone_id === stage.milestone_id);
    await guest(publicPath + part + "/action", { action: "accept_stage_delivery", actor_name: "集采经理",
      expected_preview_sha256: current?.preview_sha256 });
    expect(await kinds()).not.toContain("delivered");
    await settle(stage, "settled");
    await settle(stage, "settled");
  }
  const history = await kinds();
  expect(history.filter(kind => kind === "paid")).toHaveLength(stages.length);
  expect(history.filter(kind => kind === "delivered")).toHaveLength(1);
  const first = stages[0];
  if (!first) throw new Error("Expected at least one milestone");
  await settle(first, "disputed");
  await settle(first, "refunded");
  expect((await kinds()).slice(-2)).toEqual(["disputed", "refunded"]);
});
