import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BOTCAMP_MEMORY_FILENAME,
  BotCampApiGateway,
  type CliMemoryOverviewResponse,
  type PlatformRealtimeEvent,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type ScreeningSessionView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import {
  buildLeadQualificationScorecard,
  type LeadQualificationScorecard,
} from "../services/api/src/screening-engine.js";
import type {
  CommercialPricingRuleView,
  CommercialRoiSummaryView,
  CommercialRulesListResponse,
  DraftCommercialProposalResponse,
  EvaluatePastedInquiryResponse,
  IntakeLinksOverviewResponse,
  OwnerTaskClientAcceptanceView,
  PublicClientAcceptanceLandingView,
  PublicIntakeGuestLandingView,
  PublicIntakeGuestReceiptPollView,
  PublicIntakeGuestSubmitResponse,
  PublicIntakeGuestTurnResponse,
  PublicIntakeLinkView,
  PublicIntakeOwnerSessionView,
  SubmitClientAcceptanceDecisionResponse,
  TaskCommercialCompilationView,
} from "../services/api/src/platform-store.js";

describe("V52 Commercial True-Demand Wedge: 6D Evidence Scorecard, Zero-Login Public Intake, Pasted Inquiry, ROI & 1-Click MEMORY.md Proposal", () => {
  const activeGateways: BotCampApiGateway[] = [];

  async function registerHuman(
    gateway: BotCampApiGateway,
    handle: string,
    displayName: string,
  ): Promise<{
    readonly actor: PublicActorView;
    readonly headers: Readonly<Record<string, string>>;
  }> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: {
        handle,
        display_name: displayName,
        password: "StrongPassword!2026",
      },
    });
    expect(res.status).toBe(201);
    const body = res.body as {
      readonly actor: PublicActorView;
      readonly session_token: string;
    };
    return {
      actor: body.actor,
      headers: { authorization: `Bearer ${body.session_token}` },
    };
  }

  async function pairRunnerForUser(
    gateway: BotCampApiGateway,
    userHeaders: Readonly<Record<string, string>>,
    deviceLabel = "Studio MacBook Runner",
  ): Promise<{
    readonly deviceId: string;
    readonly deviceToken: string;
  }> {
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: userHeaders,
      body: { device_label: deviceLabel },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;
    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { short_code: intent.short_code, device_label: deviceLabel },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResultView;
    return {
      deviceId: exchanged.device_id,
      deviceToken: exchanged.credential_token,
    };
  }

  function makeInspection(params: {
    readonly family: string;
    readonly state: "available" | "needs_login" | "disconnected";
    readonly authenticated: boolean;
  }) {
    return {
      connector_id: `oar-${params.family}-local`,
      state: params.state,
      runtime_installed: params.state !== "disconnected",
      authenticated: params.authenticated,
      model_ready: params.state === "available" && params.authenticated,
      device_online: true,
      os_sandbox_enforced: false,
      permission_boundary_note: "受控隔离工作区副本执行",
      adapter_version: "0.2.0",
      runtime_version: `1.4.0 (${params.family})`,
      observed_at: new Date().toISOString(),
    };
  }

  async function sendHeartbeat(
    gateway: BotCampApiGateway,
    deviceToken: string,
    inspections: readonly ReturnType<typeof makeInspection>[],
    pausedLocally = false,
  ): Promise<void> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": deviceToken },
      body: {
        paused_locally: pausedLocally,
        active_workspace_roots: [],
        runtime_inspections: inspections,
      },
    });
    expect(res.status).toBe(200);
  }

  afterEach(() => {
    while (activeGateways.length > 0) {
      activeGateways.pop()?.close();
    }
  });

  it("1) buildLeadQualificationScorecard strictly decouples completeness_pct from fit_score, preserves verbatim excerpts, and never fabricates unmentioned budget/timeline", () => {
    // 1A. High completeness (transparent facts across all 6 dimensions) + Low fit_score (USD budget below ¥50,000 floor)
    const lowBudgetHighCompleteness = buildLeadQualificationScorecard({
      criteriaSummary: "承接企业级独立站与品牌设计定制，项目预算至少 5万元",
      questionsToAsk:
        "1. 您的核心业务诉求与交付范围？\n2. 目标预算区间与期望上线周期？",
      rejectRules: "预算低于 5万元 婉拒；纯资源置换不接",
      conversationText:
        "我是星海科技创始人陈总，我们需要改版出海品牌独立站提升转化率，预算只有 $1,500，希望下个月15号前上线，合适的话加我微信 star_ceo 详聊。",
      evalStatus: "mismatched",
      matchScore: 22,
      qaHighlights: [],
      reasonSummary: "预算未达最低门槛",
    });

    expect(lowBudgetHighCompleteness.total_criteria_count).toBe(6);
    expect(lowBudgetHighCompleteness.completeness_pct).toBeGreaterThanOrEqual(85);
    expect(lowBudgetHighCompleteness.fit_score).toBeLessThanOrEqual(32);
    expect(lowBudgetHighCompleteness.original_budget_text).toBe("$1,500");
    expect(lowBudgetHighCompleteness.fx_rate_note).toContain("7.1");
    expect(lowBudgetHighCompleteness.fx_rate_note).toContain("10,650");
    expect(lowBudgetHighCompleteness.hard_disqualifier).toBeTruthy();

    const byKeyA = new Map(
      lowBudgetHighCompleteness.criteria.map((c) => [c.key, c]),
    );
    expect(byKeyA.get("budget_fit")?.state).toBe("contradicted");
    expect(byKeyA.get("budget_fit")?.evidence_excerpt).toContain("$1,500");
    expect(byKeyA.get("problem_impact")?.state).toBe("confirmed");
    expect(byKeyA.get("authority")?.state).toBe("confirmed");
    expect(byKeyA.get("timeline")?.state).toBe("confirmed");
    expect(byKeyA.get("next_step")?.state).toBe("confirmed");

    // 1B. Partial inquiry omitting budget & timeline -> honest "unknown" states and accurate missing_questions
    const partialInquiry = buildLeadQualificationScorecard({
      criteriaSummary: "承接 SaaS 增长官网与品牌视觉系统重构，预算不少于 6万元",
      questionsToAsk:
        "1. 请介绍您的项目诉求与设计规范准备情况？\n2. 您的预算范围是多少？\n3. 期望什么时候交付上线？",
      rejectRules: "低于 6万元 不接",
      conversationText:
        "我是云帆智造的产品总监，目前官网获客转化太低，想找你们重构整套品牌视觉和 SaaS 官网，我们已经整理好了 PRD 文档。",
      evalStatus: "borderline",
      matchScore: 68,
      qaHighlights: [],
      reasonSummary: "待确认预算与周期",
    });

    const byKeyB = new Map(partialInquiry.criteria.map((c) => [c.key, c]));
    expect(byKeyB.get("problem_impact")?.state).toBe("confirmed");
    expect(byKeyB.get("delivery_fit")?.state).toBe("confirmed");
    expect(byKeyB.get("authority")?.state).toBe("confirmed");
    expect(byKeyB.get("budget_fit")?.state).toBe("unknown");
    expect(byKeyB.get("budget_fit")?.evidence_excerpt).toBe("");
    expect(byKeyB.get("timeline")?.state).toBe("unknown");
    expect(byKeyB.get("timeline")?.evidence_excerpt).toBe("");
    expect(partialInquiry.original_budget_text).toBeNull();
    expect(partialInquiry.fx_rate_note).toBeNull();
    expect(partialInquiry.hard_disqualifier).toBeNull();
    expect(partialInquiry.completeness_pct).toBe(60);
    expect(partialInquiry.fit_score).toBe(68);
    expect(partialInquiry.missing_questions.some((q) => q.includes("预算"))).toBe(
      true,
    );
    expect(
      partialInquiry.missing_questions.some((q) => q.includes("交付上线")),
    ).toBe(true);

    // 1C. Full high-intent USD inquiry -> 100% completeness + high fit_score
    const fullMatched = buildLeadQualificationScorecard({
      criteriaSummary: "品牌独立站设计与前端落地，最低预算 5万元",
      questionsToAsk: "1. 项目诉求与范围？\n2. 预算与上线时间？",
      rejectRules: "低于 5万元 婉拒",
      conversationText:
        "我是极光硬件联合创始人，想委托你们设计并开发新一代海外独立站（已有 Figma 原型），项目预算 $15,000，计划 3 周内完成交付上线，我的邮箱是 founder@aurora-hw.io，希望能约个电话定方案。",
      evalStatus: "matched",
      matchScore: 94,
      qaHighlights: [],
      reasonSummary: "高度契合",
    });

    expect(fullMatched.completeness_pct).toBe(100);
    expect(fullMatched.verified_count).toBe(6);
    expect(fullMatched.fit_score).toBe(94);
    expect(fullMatched.hard_disqualifier).toBeNull();
    expect(fullMatched.original_budget_text).toBe("$15,000");
    expect(fullMatched.fx_rate_note).toContain("106,500");
    expect(fullMatched.missing_questions).toHaveLength(0);
  });

  it("2) supports zero-login external guest public-intake in production mode (allowDevImpersonation: false) with zero secret/score leakage, SHA-256 guest tokens, and lifecycle controls", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const host = await registerHuman(gateway, "suqing_studio", "苏晴设计主理人");
    const bystander = await registerHuman(gateway, "other_consultant", "旁观顾问");

    const hostEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      host.actor.actor_id,
      (evt) => {
        hostEvents.push(evt);
      },
    );

    try {
      const SECRET_SENTINEL = "OMEGA_INTERNAL_BLACKLIST_99";
      // Host creates public intake gatekeeper link
      const upsertRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/intake-links",
        headers: host.headers,
        body: {
          public_title: "苏晴品牌设计工作室 · 商务合作接待台",
          public_welcome: "您好！先和助理用 1 分钟对齐项目范围与排期。",
          criteria_summary: "承接品牌视觉 VI 与独立站定制设计，预算至少 5万元",
          questions_to_ask:
            "1. 您的核心品牌设计诉求是什么？\n2. 项目预算区间与期望交付周期是？",
          reject_rules: `预算低于 5万元 一律婉拒；${SECRET_SENTINEL} 免费比稿与二手外包勿扰`,
        },
      });
      expect(upsertRes.status).toBe(200);
      const createdLink = (
        upsertRes.body as {
          readonly link: PublicIntakeLinkView;
          readonly public_path: string;
        }
      ).link;
      expect(createdLink.slug).toBe("suqing-studio-gate");
      expect(createdLink.public_path).toBe("/?intake=suqing-studio-gate");

      // Host's profile gatekeeper config was synced automatically
      const meAfterLink = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/auth/me",
          headers: host.headers,
        })
      ).body as { readonly actor: PublicActorView };
      expect(meAfterLink.actor.gatekeeper?.enabled).toBe(true);

      // Anonymous guest accesses landing page with ZERO auth headers under allowDevImpersonation: false
      const landingRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-intake/${createdLink.slug}`,
      });
      expect(landingRes.status).toBe(200);
      const landing = landingRes.body as PublicIntakeGuestLandingView;
      expect(landing.slug).toBe("suqing-studio-gate");
      expect(landing.host.display_name).toBe("苏晴设计主理人");
      expect(landing.quick_prompts.length).toBeGreaterThanOrEqual(2);

      const landingRawJson = JSON.stringify(landing);
      expect(landingRawJson).not.toContain("reject_rules");
      expect(landingRawJson).not.toContain("criteria_summary");
      expect(landingRawJson).not.toContain(SECRET_SENTINEL);
      expect(landingRawJson).not.toContain("5万元");
      expect(landingRawJson).not.toContain("match_score");
      expect(landingRawJson).not.toContain("scorecard");

      // Guest A starts a zero-login session and completes multi-turn qualification -> submits contact
      const startARes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions`,
        body: {
          guest_display_name: "林总",
        },
      });
      expect(startARes.status).toBe(201);
      const startA = startARes.body as PublicIntakeGuestTurnResponse;
      expect(startA.intake_session_id.startsWith("igk_")).toBe(true);
      expect(typeof startA.guest_token).toBe("string");
      const guestTokenA = startA.guest_token ?? "";
      expect(guestTokenA.startsWith("gt_")).toBe(true);
      expect(startA.intake_phase).toBe("collecting");
      expect(startA.followup_remaining).toBe(4);

      // Verify DB stores ONLY SHA-256 of guest_token, never plaintext token
      const rawSessionRow = gateway.platformStore
        .getDatabaseHandle()
        .prepare(
          "SELECT guest_token_sha256 FROM public_intake_sessions WHERE intake_session_id = ?",
        )
        .get(startA.intake_session_id) as {
        readonly guest_token_sha256: string;
      };
      const expectedHash = createHash("sha256")
        .update(guestTokenA, "utf8")
        .digest("hex");
      expect(rawSessionRow.guest_token_sha256).toBe(expectedHash);
      expect(rawSessionRow.guest_token_sha256).not.toBe(guestTokenA);

      // Forged or missing x-guest-token is rejected with 401
      const unauthTurn = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions/${startA.intake_session_id}/messages`,
        headers: { "x-guest-token": "gt_forged_wrong_token" },
        body: { body: "测试伪造 token" },
      });
      expect(unauthTurn.status).toBe(401);

      // Turn 1: partial info (scope & authority, no budget/timeline yet)
      const turn1Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions/${startA.intake_session_id}/messages`,
        headers: { "x-guest-token": guestTokenA },
        body: {
          body: "我是栖木家居品牌联合创始人，我们正在筹备新系列出海，需要全套品牌视觉 VI 与独立站设计（已有产品画册规范）。",
        },
      });
      expect(turn1Res.status).toBe(200);
      const turn1 = turn1Res.body as PublicIntakeGuestTurnResponse;
      expect(turn1.guest_token).toBeUndefined();
      expect(turn1.intake_phase).toBe("collecting");
      expect(turn1.followup_remaining).toBe(3);
      const turn1Json = JSON.stringify(turn1);
      expect(turn1Json).not.toContain("match_score");
      expect(turn1Json).not.toContain("reason_summary");
      expect(turn1Json).not.toContain("scorecard");
      expect(turn1Json).not.toContain("reject_rules");
      expect(turn1Json).not.toContain(SECRET_SENTINEL);

      // Turn 2: provides qualifying USD budget ($15,000 ~ ¥106,500) + 4-week timeline -> ready_to_submit!
      const turn2Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions/${startA.intake_session_id}/messages`,
        headers: { "x-guest-token": guestTokenA },
        body: {
          body: "我们专项预算在 $15,000 左右，希望 4 周内完成首版交付上线。",
        },
      });
      expect(turn2Res.status).toBe(200);
      const turn2 = turn2Res.body as PublicIntakeGuestTurnResponse;
      expect(turn2.intake_phase).toBe("ready_to_submit");
      const turn2Json = JSON.stringify(turn2);
      expect(turn2Json).not.toContain("match_score");
      expect(turn2Json).not.toContain("scorecard");
      expect(turn2Json).not.toContain(SECRET_SENTINEL);

      // Validation check on submit: empty contact_value -> 400
      const badSubmitRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions/${startA.intake_session_id}/submit`,
        headers: { "x-guest-token": guestTokenA },
        body: {
          guest_display_name: "林总",
          contact_kind: "wechat",
          contact_value: "   ",
        },
      });
      expect(badSubmitRes.status).toBe(400);

      // Valid contact submission
      const submitRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions/${startA.intake_session_id}/submit`,
        headers: { "x-guest-token": guestTokenA },
        body: {
          guest_display_name: "林总",
          guest_org: "栖木家居科技有限公司",
          contact_kind: "wechat",
          contact_value: "qimu_lin_2026",
          final_note: "周三下午方便腾讯会议直接对细节",
        },
      });
      expect(submitRes.status).toBe(200);
      const submitted = submitRes.body as PublicIntakeGuestSubmitResponse;
      expect(submitted.submitted).toBe(true);
      expect(submitted.intake_session_id).toBe(startA.intake_session_id);
      expect(submitted.host_display_name).toBe("苏晴设计主理人");
      expect(submitted.plg_referral_slug).toBe("suqing-studio-gate");

      // Guest B hits hard disqualifier -> polite_closed & counted in shielded_count without leaking SECRET_SENTINEL
      const startBRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${createdLink.slug}/sessions`,
        body: {
          guest_display_name: "某中介",
          initial_message:
            "我们是二手外包公司，想让你们先免费比稿出一版首页效果图，预算最多 8000 元。",
        },
      });
      expect(startBRes.status).toBe(201);
      const startB = startBRes.body as PublicIntakeGuestTurnResponse;
      expect(startB.intake_phase).toBe("polite_closed");
      expect(startB.followup_remaining).toBe(0);
      const startBJson = JSON.stringify(startB);
      expect(startBJson).not.toContain(SECRET_SENTINEL);
      expect(startBJson).not.toContain("5万");
      expect(startBJson).not.toContain("50000");
      expect(startBJson).not.toContain("match_score");
      expect(startBJson).not.toContain("scorecard");

      // Public profile of host NEVER exposes private `reject_rules` or private numeric floor in `gatekeeper.rules`
      const publicProfileRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/profiles/${host.actor.handle}`,
        headers: bystander.headers,
      });
      expect(publicProfileRes.status).toBe(200);
      const publicProfileJson = JSON.stringify(publicProfileRes.body);
      expect(publicProfileJson).not.toContain(SECRET_SENTINEL);
      expect(publicProfileJson).not.toContain("5万元");

      // Real-time events were delivered to host
      expect(
        hostEvents.some((e) => e.type === "screening.session.updated"),
      ).toBe(true);

      // Host views intake overview & 6D scorecard
      const overviewRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/intake-links/overview",
        headers: host.headers,
      });
      expect(overviewRes.status).toBe(200);
      const overview = overviewRes.body as IntakeLinksOverviewResponse;
      expect(overview.active_link?.link_id).toBe(createdLink.link_id);
      expect(overview.funnel.total_views).toBe(1);
      expect(overview.funnel.total_sessions).toBe(2);
      expect(overview.funnel.high_intent_matched_count).toBe(1);
      expect(overview.funnel.shielded_mismatched_count).toBe(1);
      expect(overview.funnel.submitted_contact_count).toBe(1);

      const sessionAView = overview.sessions.find(
        (s) => s.intake_session_id === startA.intake_session_id,
      );
      expect(sessionAView).toBeDefined();
      expect(sessionAView?.status).toBe("matched");
      expect(sessionAView?.guest_contact_kind).toBe("wechat");
      expect(sessionAView?.guest_contact_value).toBe("qimu_lin_2026");
      expect(sessionAView?.scorecard.original_budget_text).toBe("$15,000");
      expect(sessionAView?.scorecard.completeness_pct).toBeGreaterThanOrEqual(85);
      expect(
        sessionAView?.scorecard.criteria.find((c) => c.key === "next_step")
          ?.state,
      ).toBe("confirmed");

      // Host updates session action status to shortlisted
      const shortlistRes = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/intake-sessions/${startA.intake_session_id}`,
        headers: host.headers,
        body: { host_action_status: "shortlisted" },
      });
      expect(shortlistRes.status).toBe(200);
      expect(
        (
          shortlistRes.body as {
            readonly session: PublicIntakeOwnerSessionView;
          }
        ).session.host_action_status,
      ).toBe("shortlisted");

      // Cross-tenant isolation: bystander gets 403 on host's link & session and sees 0 sessions in their own overview
      const bystanderPatchLink = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/intake-links/${createdLink.link_id}`,
        headers: bystander.headers,
        body: { status: "paused" },
      });
      expect(bystanderPatchLink.status).toBe(403);

      const bystanderPatchSession = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/intake-sessions/${startA.intake_session_id}`,
        headers: bystander.headers,
        body: { host_action_status: "archived" },
      });
      expect(bystanderPatchSession.status).toBe(403);

      const bystanderOverview = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/intake-links/overview",
          headers: bystander.headers,
        })
      ).body as IntakeLinksOverviewResponse;
      expect(bystanderOverview.sessions).toHaveLength(0);

      // Host pauses link -> public landing & session start return 410 Gone
      const pauseRes = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/intake-links/${createdLink.link_id}`,
        headers: host.headers,
        body: { status: "paused" },
      });
      expect(pauseRes.status).toBe(200);

      const pausedLandingRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-intake/${createdLink.slug}`,
      });
      expect(pausedLandingRes.status).toBe(410);

      // Host reactivates and resets slug -> old slug is 404, new slug is 200
      const resetSlugRes = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/intake-links/${createdLink.link_id}`,
        headers: host.headers,
        body: { status: "active", reset_slug: true },
      });
      expect(resetSlugRes.status).toBe(200);
      const rotatedSlug = (
        resetSlugRes.body as { readonly link: PublicIntakeLinkView }
      ).link.slug;
      expect(rotatedSlug).not.toBe(createdLink.slug);

      const oldSlugRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-intake/${createdLink.slug}`,
      });
      expect(oldSlugRes.status).toBe(404);

      const newSlugRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-intake/${rotatedSlug}`,
      });
      expect(newSlugRes.status).toBe(200);
    } finally {
      unsub();
    }
  });

  it("3) runs Day-0 pasted WeChat inquiry triage, honest commercial ROI summary, and 1-click MEMORY.md + Playbook fused proposal generation with task_id write-back", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const host = await registerHuman(gateway, "chen_arch", "陈工技术咨询");
    const applicant = await registerHuman(gateway, "client_zhou", "周总监");
    const runner = await pairRunnerForUser(gateway, host.headers);

    // Pair local Codex CLI and seed MEMORY.md business rules + Bot Playbook rules
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({
        family: "codex",
        state: "available",
        authenticated: true,
      }),
    ]);

    const bootRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: host.headers,
      body: {},
    });
    expect(bootRes.status).toBe(200);

    const claimPulse = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    expect(claimPulse.job?.job_kind).toBe("memory_pulse");

    const nowIso = new Date().toISOString();
    const completePulseRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimPulse.job?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": claimPulse.job?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: claimPulse.job?.lease_epoch,
        assistant_text: "已整理好 MEMORY.md 报价护栏。",
        artifacts: [
          {
            filename: BOTCAMP_MEMORY_FILENAME,
            language: "markdown",
            content: [
              "# 我的小本本 · MEMORY.md",
              "",
              "## 商务报价铁律",
              "- 紧急排期项目统一加收 25% 加急响应服务费，且不含第三方大模型 Token 代充值费用",
            ].join("\n"),
          },
        ],
        memory_pulse_receipt: {
          memory_markdown: [
            "# 我的小本本 · MEMORY.md",
            "",
            "## 商务报价铁律",
            "- 紧急排期项目统一加收 25% 加急响应服务费，且不含第三方大模型 Token 代充值费用",
          ].join("\n"),
          memory_file_path: "/Users/chen/.botcamp/MEMORY.md",
          source_cli_family: "codex",
          inspected_sources: ["~/.codex/AGENTS.md"],
          pulse_mode: "discover",
          callback_summary_zh: "已同步商务报价铁律。",
          updated_at: nowIso,
          intents: [
            {
              intent_id: "int_pref_ip_clause",
              kind: "latent",
              title: "源码交付与尾款绑定原则",
              summary: "正式源码仓库与私有部署脚本须在收到 100% 合同全款后移交",
              evidence_note: "AGENTS.md",
              source_cli_family: "codex",
              suggested_prompt: "套用源码移交条款",
              recommended_cadence: "weekly",
              recommended_run_time_local: "09:00",
              priority: "medium",
              status: "new",
              entry_tier: "preference",
              linked_schedule_id: null,
              discovered_at: nowIso,
              updated_at: nowIso,
            },
          ],
        },
      },
    });
    expect(completePulseRes.status).toBe(200);

    // Add a custom gatekeeper bot with a `pitfall_avoid` playbook rule
    const createBotRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: host.headers,
      body: {
        handle: "chen_gate_bot",
        display_name: "陈工商务门神",
        bot_engine: "builtin",
        template_id: "tpl_biz_gatekeeper",
        ask_questions: "1. AI 系统定制诉求？\n2. 预算与交付时间？",
        reject_rules: "预算低于 8万元 婉拒",
      },
    });
    expect(createBotRes.status).toBe(201);

    const addRuleRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots/chen_gate_bot/playbook/rules",
      headers: host.headers,
      body: {
        rule_kind: "pitfall_avoid",
        rule_text: "所有企业级定制必须签署里程碑确认单并支付 50% 首付款后才锁定研发档期",
      },
    });
    expect(addRuleRes.status).toBe(201);

    // Configure intake link threshold
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: host.headers,
      body: {
        criteria_summary: "企业私有化 RAG 与 Agent 工作流定制开发，预算不少于 8万元",
        questions_to_ask: "1. 业务场景与数据规模？\n2. 预算范围与上线时间？",
        reject_rules: "预算低于 8万元 婉拒；代开发票或刷单广告直接拦截",
      },
    });

    // 3A. Pasted invalid spam/low-budget WeChat inquiry -> polite_decline
    const pastedInvalidRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: host.headers,
      body: {
        guest_display_name: "微信推销号",
        inquiry_text: "老板您好，专业代开发票、税筹返点与精准获客外呼系统了解一下？",
      },
    });
    expect(pastedInvalidRes.status).toBe(200);
    const pastedInvalid = pastedInvalidRes.body as EvaluatePastedInquiryResponse;
    expect(pastedInvalid.session.source_channel).toBe("pasted_inquiry");
    expect(pastedInvalid.session.status).toBe("mismatched");
    expect(pastedInvalid.recommended_action).toBe("polite_decline");
    expect(pastedInvalid.scorecard.hard_disqualifier).toBeTruthy();

    // 3B. Pasted high-intent WeChat inquiry -> draft_proposal
    const pastedValidRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: host.headers,
      body: {
        guest_display_name: "赵总（远景物流）",
        inquiry_text:
          "陈工您好，我是远景跨境物流有限公司 CTO 赵明，我们有 20 万份报关与客服工单文档需要搭建私有化 RAG 与 Agent 审单工作流（已有 PRD 规范），项目预算 18万元，期望下个月底前交付上线，我的微信号 yuanjing_cto，盼复！",
      },
    });
    expect(pastedValidRes.status).toBe(200);
    const pastedValid = pastedValidRes.body as EvaluatePastedInquiryResponse;
    expect(pastedValid.session.source_channel).toBe("pasted_inquiry");
    expect(pastedValid.session.status).toBe("matched");
    expect(pastedValid.recommended_action).toBe("draft_proposal");
    expect(pastedValid.scorecard.original_budget_text).toContain("18万");
    expect(pastedValid.session.guest_contact_kind).toBe("wechat");
    expect(pastedValid.session.guest_contact_value).toBe("yuanjing_cto");

    // 3C. 1-Click draft commercial proposal from `intake_session_id`
    const draft1Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: host.headers,
      body: {
        intake_session_id: pastedValid.session.intake_session_id,
        custom_instruction: "请在里程碑中特别注明包含本地内网部署验收",
      },
    });
    expect(draft1Res.status).toBe(201);
    const draft1 = draft1Res.body as DraftCommercialProposalResponse;
    expect(draft1.execution_channel).toBe("local_oar");
    expect(draft1.used_cli_family).toBe("codex");
    expect(draft1.applied_memory_rules_count).toBeGreaterThanOrEqual(2);
    expect(draft1.task.status).toBe("delivered");
    expect(draft1.task.artifacts.length).toBe(1);

    // Host's paired Codex CLI Runner actually receives & completes the dispatched proposal refinement job
    const claimProposalJob = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    expect(claimProposalJob.job).not.toBeNull();
    expect(claimProposalJob.job?.task_id).toBe(draft1.task_id);
    const completeProposalJobRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimProposalJob.job?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": claimProposalJob.job?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: claimProposalJob.job?.lease_epoch,
        assistant_text: "本机 Codex CLI 已复核合作方案与业务红线条款。",
        artifacts: [
          {
            filename: draft1.task.artifacts[0]?.filename ?? "proposal.md",
            language: "markdown",
            content: draft1.task.artifacts[0]?.content ?? "",
          },
        ],
      },
    });
    expect(completeProposalJobRes.status).toBe(200);

    const proposalContent = draft1.task.artifacts[0]?.content ?? "";
    expect(proposalContent).toContain("《客户合作方案与报价核定单 v1》");
    expect(proposalContent).toContain("客户需求与门槛核验摘要");
    expect(proposalContent).toContain("分项报价与交付里程碑表格");
    expect(proposalContent).toContain("交付范围边界与双方协作约定");
    expect(proposalContent).toContain("待确认事项");
    // Verifies BOTH Bot Playbook rule and CLI MEMORY.md rule were fused automatically!
    expect(proposalContent).toContain("50% 首付款");
    expect(proposalContent).toContain("25% 加急响应服务费");
    expect(proposalContent).toContain("100% 合同全款");
    // P0 Zero-Leakage Contract: owner private custom_instruction, fit_score, and 6D BANT table MUST NOT leak into client-facing proposalMarkdown!
    expect(proposalContent).not.toContain("本地内网部署验收");
    expect(proposalContent).not.toContain("六维商业资格证据卡");
    expect(proposalContent).not.toContain("硬门槛匹配度");
    expect(draft1.compilation?.quoted_total_minor).toBe(18_000_000);
    expect(draft1.compilation?.quoted_currency).toBe("CNY");
    expect(
      draft1.compilation?.internal_assessment?.owner_private_note,
    ).toContain("本地内网部署验收");

    // Verify task_id write-back to `public_intake_sessions` (`host_action_status = 'proposal_drafted'`)
    const overviewAfterDraft = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/intake-links/overview",
        headers: host.headers,
      })
    ).body as IntakeLinksOverviewResponse;
    const updatedPastedSession = overviewAfterDraft.sessions.find(
      (s) => s.intake_session_id === pastedValid.session.intake_session_id,
    );
    expect(updatedPastedSession?.linked_proposal_task_id).toBe(draft1.task_id);
    expect(updatedPastedSession?.host_action_status).toBe("proposal_drafted");
    expect(updatedPastedSession?.linked_thread_id).toBe(draft1.thread_id);

    // 3D. Also verify internal `screening_sessions` scorecard & `linked_proposal_task_id` write-back
    const postRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: host.headers,
      body: {
        title: "企业级 Agent 架构顾问服务排期开放",
        body: "提供企业私有化 Agent 工作流落地咨询，最低合作预算 10万元。",
        post_category: "service",
        screening: {
          enabled: true,
          bot_handle: "chen_gate_bot",
          goal: "企业 Agent 工作流落地，预算至少 10万元",
          questions: "请说明项目预算与目标上线时间",
          reject_rules: "低于 10万元 婉拒",
        },
      },
    });
    expect(postRes.status).toBe(201);
    const postId = (postRes.body as { readonly post: { readonly post_id: string } })
      .post.post_id;

    const internalInqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${postId}/inquire`,
      headers: applicant.headers,
      body: {
        initial_message:
          "我是海川集团数字化负责人周总监，需要定制内部知识库 Agent 工作流（已有 PRD），预算 25万元，预计 3 周内启动交付。",
      },
    });
    expect([200, 201]).toContain(internalInqRes.status);
    // POST /inquire response to applicant MUST redact host-only scorecard, match_score, and reject_rules!
    const inqRespSession = (
      internalInqRes.body as { readonly session: ScreeningSessionView }
    ).session;
    expect(inqRespSession.scorecard).toBeNull();
    expect(inqRespSession.match_score).toBeNull();
    expect(inqRespSession.reject_rules).toBe("");
    await gateway.botOrchestrator.waitForIdle();

    // Host's online Codex CLI Runner claims & completes the `read_only_probe` screening turn
    const claimScrJob = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    expect(claimScrJob.job).not.toBeNull();
    expect(claimScrJob.job?.permission_profile).toBe("read_only_probe");

    const completeScrRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimScrJob.job?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": claimScrJob.job?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: claimScrJob.job?.lease_epoch,
        assistant_text: [
          "非常感谢周总监的详细介绍！您这边 25万元预算与 3 周内启动排期和陈工的要求高度契合，已同步推荐给陈工本人接手。",
          "<<<SCREENING_EVAL",
          JSON.stringify({
            status: "matched",
            score: 95,
            applicant_summary: "海川集团数字化负责人周总监，定制知识库 Agent 工作流，预算 25万元",
            reason_summary: "企业主体明确、预算 25万远超 10万门槛且已有 PRD，推荐立即接手出方案。",
            highlights: ["预算 25万元", "预计 3 周内启动", "已有 PRD 规范"],
          }),
          "SCREENING_EVAL>>>",
        ].join("\n"),
        artifacts: [],
      },
    });
    expect(completeScrRes.status).toBe(200);

    const hostScrList = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/screening/sessions?role=host",
        headers: host.headers,
      })
    ).body as { readonly items: readonly ScreeningSessionView[] };
    expect(hostScrList.items.length).toBe(1);
    const internalScr = hostScrList.items[0];
    if (!internalScr) {
      throw new Error("Expected internal screening session");
    }
    expect(internalScr.status).toBe("matched");
    expect(
      (internalScr.scorecard as LeadQualificationScorecard | null)
        ?.original_budget_text,
    ).toContain("25万");

    // Applicant viewing the same screening session has internal host fields redacted
    const applicantScrList = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/screening/sessions?role=applicant",
        headers: applicant.headers,
      })
    ).body as { readonly items: readonly ScreeningSessionView[] };
    expect(applicantScrList.items[0]?.match_score).toBeNull();
    expect(applicantScrList.items[0]?.reject_rules).toBe("");
    expect(applicantScrList.items[0]?.scorecard).toBeNull();

    const draft2Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: host.headers,
      body: {
        screening_session_id: internalScr.session_id,
      },
    });
    expect(draft2Res.status).toBe(201);
    const draft2 = draft2Res.body as DraftCommercialProposalResponse;

    const refreshedScrDetail = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/screening/sessions/${internalScr.session_id}`,
        headers: host.headers,
      })
    ).body as { readonly session: ScreeningSessionView };
    expect(refreshedScrDetail.session.linked_proposal_task_id).toBe(
      draft2.task_id,
    );

    // Accept first proposal task so approved_deliverables_count increments too
    const acceptRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${draft1.task_id}/accept`,
      headers: host.headers,
      body: {},
    });
    expect(acceptRes.status).toBe(200);
    expect(
      (acceptRes.body as { readonly task: WorkspaceTaskView }).task.status,
    ).toBe("accepted");

    // 3E. Verify Commercial ROI Summary honest capacity accounting
    const roiRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/commercial/roi-summary?window_days=30&hourly_rate_cny=400",
      headers: host.headers,
    });
    expect(roiRes.status).toBe(200);
    const roi = roiRes.body as CommercialRoiSummaryView;
    expect(roi.window_days).toBe(30);
    expect(roi.hourly_rate_cny).toBe(400);
    expect(roi.total_inquiries).toBe(3); // 2 pasted + 1 internal screening
    expect(roi.pasted_inquiries).toBe(2);
    expect(roi.intercepted_invalid_count).toBe(1);
    expect(roi.qualified_high_intent_count).toBe(2);
    expect(roi.proposals_generated_count).toBe(2);
    expect(roi.approved_deliverables_count).toBe(1);
    // 1 * 12 + 2 * 15 + 2 * 25 = 12 + 30 + 50 = 92 minutes
    expect(roi.estimated_saved_minutes).toBe(92);
    expect(roi.net_released_hours).toBeCloseTo(92 / 60, 2);
    expect(roi.estimated_capacity_value_cny).toBe(Math.round((92 / 60) * 400));
    expect(roi.valuation_basis).toBe("capacity_estimate");
    expect(roi.platform_inference_markup_cny).toBe(0);
    expect(roi.billing_mode).toBe("byo_cli_zero_markup");
    expect(roi.connected_cli_families).toContain("codex");
    expect(roi.local_cli_runs_count).toBe(3); // 1 memory_pulse + 1 proposal CLI job + 1 screening CLI job

    // 3F. Honest zero-Runner accounting: an unpaired user drafting a proposal reports `builtin` and 0 CLI runs
    const unpairedRoiRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/commercial/roi-summary",
      headers: applicant.headers,
    });
    expect(unpairedRoiRes.status).toBe(200);
    const unpairedRoiBefore = unpairedRoiRes.body as CommercialRoiSummaryView;
    expect(unpairedRoiBefore.local_cli_runs_count).toBe(0);
    expect(unpairedRoiBefore.estimated_api_cost_avoided_cny).toBe(0);

    const unpairedDraftRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: applicant.headers,
      body: {
        raw_inquiry_text: "我们需要做一个企业官网项目，预算 12万元，预计三周交付。",
      },
    });
    expect(unpairedDraftRes.status).toBe(201);
    const unpairedDraft = unpairedDraftRes.body as DraftCommercialProposalResponse;
    expect(unpairedDraft.execution_channel).toBe("builtin");
    expect(unpairedDraft.used_cli_family).toBeNull();

    const unpairedRoiAfter = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: applicant.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(unpairedRoiAfter.local_cli_runs_count).toBe(0);
    expect(unpairedRoiAfter.estimated_api_cost_avoided_cny).toBe(0);
  });

  it("4) never silently swallows due CLI memory pulse turns while Runner is offline, and dispatches cleanly once Runner reconnects", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_offline_guard", "林守时");
    const runner = await pairRunnerForUser(gateway, lin.headers);

    // Online initially to pair codex CLI, then configure daily pulse schedule
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({
        family: "codex",
        state: "available",
        authenticated: true,
      }),
    ]);

    const schedRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: {
        enabled: true,
        cadence_kind: "daily",
        run_time_local: "09:00",
        timezone: "Asia/Shanghai",
        preferred_cli_family: "codex",
      },
    });
    expect(schedRes.status).toBe(200);
    const configuredOv = (
      schedRes.body as { readonly overview: CliMemoryOverviewResponse }
    ).overview;
    const dueMs = Date.parse(configuredOv.pulse_schedule.next_run_at ?? "");
    expect(Number.isFinite(dueMs)).toBe(true);
    expect(configuredOv.pulse_schedule.last_run_at).toBeNull();

    // Runner goes offline (paused_locally = true) BEFORE scheduled time arrives
    await sendHeartbeat(
      gateway,
      runner.deviceToken,
      [
        makeInspection({
          family: "codex",
          state: "available",
          authenticated: true,
        }),
      ],
      true,
    );

    // Scheduler ticks at dueMs + 30s while Runner is offline -> MUST NOT fake last_run_at or jump 24h!
    const offlineTickCount = await gateway.tickDueBotSchedules(dueMs + 30_000);
    expect(offlineTickCount).toBe(0);

    const afterOfflineTick = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: lin.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(afterOfflineTick.pulse_schedule.last_run_at).toBeNull();
    const deferredNextMs = Date.parse(
      afterOfflineTick.pulse_schedule.next_run_at ?? "",
    );
    // Deferred by short 5-minute retry window, NEVER jumped 24 hours ahead!
    expect(deferredNextMs - (dueMs + 30_000)).toBeLessThanOrEqual(6 * 60_000);

    // Runner reconnects (`paused_locally: false`) -> deferred schedule becomes eligible immediately on next tick!
    await sendHeartbeat(
      gateway,
      runner.deviceToken,
      [
        makeInspection({
          family: "codex",
          state: "available",
          authenticated: true,
        }),
      ],
      false,
    );

    const onlineTickCount = await gateway.tickDueBotSchedules(dueMs + 35_000);
    expect(onlineTickCount).toBeGreaterThanOrEqual(1);

    const claimed = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    expect(claimed.job).not.toBeNull();
    expect(claimed.job?.job_kind).toBe("memory_pulse");

    const afterOnlineTick = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: lin.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(afterOnlineTick.pulse_schedule.last_run_at).not.toBeNull();
  });

  it("5) zero-login Client Scope Acceptance binds #CA-... receipt to revision + SHA-256, invalidates on 1-byte edit or v2 bump with 409/stale_version, syncs revision feedback, and returns 410 when revoked", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const host = await registerHuman(gateway, "studio_accept_host", "苏主理");
    const intruder = await registerHuman(gateway, "other_user_intruder", "路人乙");

    // Host configures private gatekeeper reject rules (must NEVER leak via public acceptance link!)
    const secretRulePhrase = "SECRET_REJECT_FLOOR_999999";
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: host.headers,
      body: {
        public_title: "苏主理品牌增长顾问室",
        criteria_summary: "企业品牌策略与数字化官网定制",
        reject_rules: `内部底价红线 ${secretRulePhrase} 一律婉拒`,
      },
    });

    // Draft v1 proposal deliverable
    const draftedRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: host.headers,
      body: {
        raw_inquiry_text:
          "我是澜海医疗市场VP周总，预算 16 万元人民币，希望 6 周内完成新版企业官网与案例库交付，微信 lanhai_vp。",
        client_name: "澜海医疗 · 周总",
      },
    });
    expect(draftedRes.status).toBe(201);
    const drafted = draftedRes.body as DraftCommercialProposalResponse;
    const taskId = drafted.task_id;
    const threadId = drafted.thread_id;
    expect(drafted.task.revision).toBe(1);

    // Before generating link, owner GET returns { acceptance: null }
    const beforeLinkRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      headers: host.headers,
    });
    expect(beforeLinkRes.status).toBe(200);
    expect(
      (beforeLinkRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView | null })
        .acceptance,
    ).toBeNull();

    // Non-owner MUST receive 403 on both GET and POST
    const intruderGetRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      headers: intruder.headers,
    });
    expect(intruderGetRes.status).toBe(403);

    const intruderPostRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      headers: intruder.headers,
      body: {},
    });
    expect(intruderPostRes.status).toBe(403);

    // Owner generates client acceptance link (idempotent)
    const createLinkRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      headers: host.headers,
      body: {},
    });
    expect(createLinkRes.status).toBe(200);
    const createdBody = createLinkRes.body as {
      readonly acceptance: OwnerTaskClientAcceptanceView;
      readonly public_path: string;
    };
    expect(createdBody.acceptance.token).toMatch(/^cacc_[a-f0-9]{48}$/);
    expect(createdBody.public_path).toBe(`/?accept=${createdBody.acceptance.token}`);
    expect(createdBody.acceptance.acceptance_state).toBe("awaiting_client");
    expect(createdBody.acceptance.current_revision).toBe(1);

    // Idempotent second call keeps exact same token
    const idempotentRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
      headers: host.headers,
      body: {},
    });
    expect(idempotentRes.status).toBe(200);
    expect(
      (idempotentRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView })
        .acceptance.token,
    ).toBe(createdBody.acceptance.token);

    const token = createdBody.acceptance.token;

    // Expected deterministic SHA-256 formula: sha256(JSON.stringify({ revision, artifacts: [{ filename, content }] }))
    const expectedV1Sha256 = createHash("sha256")
      .update(
        JSON.stringify({
          revision: drafted.task.revision,
          artifacts: drafted.task.artifacts.map((a) => ({
            filename: a.filename,
            content: a.content,
          })),
        }),
        "utf8",
      )
      .digest("hex");
    expect(createdBody.acceptance.current_content_sha256).toBe(expectedV1Sha256);

    // Anonymous external client opens public acceptance landing in production mode (zero auth headers!)
    const anonLanding1Res = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
    });
    expect(anonLanding1Res.status).toBe(200);
    const landing1 = anonLanding1Res.body as PublicClientAcceptanceLandingView;
    expect(landing1.views_count).toBe(1);
    expect(landing1.current_revision).toBe(1);
    expect(landing1.current_content_sha256).toBe(expectedV1Sha256);
    expect(landing1.acceptance_state).toBe("awaiting_client");
    expect(landing1.latest_receipt).toBeNull();
    expect(landing1.artifacts.length).toBe(1);
    expect(landing1.host.handle).toBe("studio_accept_host");

    // Zero secret / local path leakage assertions on anonymous response
    const rawLandingJson = JSON.stringify(landing1);
    expect(rawLandingJson).not.toContain(secretRulePhrase);
    expect(rawLandingJson).not.toContain("source_project_dir");
    expect(rawLandingJson).not.toContain("managed_workspace_root");
    expect(rawLandingJson).not.toContain("thread_id");

    // Subscribe host to SSE events to verify real-time `workspace.task.updated` delivery
    const hostEvents: PlatformRealtimeEvent[] = [];
    const unsubscribeHost = gateway.platformEvents.subscribe(
      host.actor.actor_id,
      (evt) => {
        hostEvents.push(evt);
      },
    );

    try {
      // Anonymous client signs v1 (`accept_scope`) -> receives formal `CA-...` receipt
      const signV1Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: 1,
          expected_content_sha256: expectedV1Sha256,
          signer_name: "周澜",
          signer_org: "澜海医疗 VP",
          signer_contact: "lanhai_vp",
          note: "同意 v1 报价与三阶段付款节点，请安排合同盖章。",
        },
      });
      expect(signV1Res.status).toBe(200);
      const signedV1 = signV1Res.body as SubmitClientAcceptanceDecisionResponse;
      expect(signedV1.acceptance_state).toBe("accepted_current");
      expect(signedV1.receipt.kind).toBe("accepted");
      expect(signedV1.receipt.receipt_code).toMatch(/^CA-\d{8}-[A-F0-9]{8}$/);
      expect(signedV1.receipt.revision).toBe(1);
      expect(signedV1.receipt.content_sha256).toBe(expectedV1Sha256);
      expect(signedV1.receipt.is_current_version).toBe(true);

      expect(
        hostEvents.some(
          (e) =>
            e.type === "workspace.task.updated" &&
            (e.payload as { action?: string }).action === "client_scope_accepted",
        ),
      ).toBe(true);

      // ROI summary now reflects `client_accepted_proposals_count === 1`
      const roiAfterV1Accept = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: host.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(roiAfterV1Accept.client_accepted_proposals_count).toBe(1);

      // ─── 1-BYTE CONTENT MUTATION TEST (Even before bumping revision!) ───
      // Mutate a single character in workspace_artifacts.content at revision 1 to prove
      // pure SHA-256 tamper-evidence invalidates the prior receipt immediately!
      const origContent = landing1.artifacts[0]?.content ?? "";
      const oneByteMutatedContent = `${origContent} `;
      gateway.platformStore
        .getDatabaseHandle()
        .prepare(
          "UPDATE workspace_artifacts SET content = ? WHERE task_id = ? AND revision = 1",
        )
        .run(oneByteMutatedContent, taskId);

      // Landing & Owner view immediately flip to `stale_version` and `is_current_version: false`!
      const landingAfter1Byte = (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
        })
      ).body as PublicClientAcceptanceLandingView;
      expect(landingAfter1Byte.views_count).toBe(2);
      expect(landingAfter1Byte.current_revision).toBe(1);
      expect(landingAfter1Byte.current_content_sha256).not.toBe(expectedV1Sha256);
      expect(landingAfter1Byte.acceptance_state).toBe("stale_version");
      expect(landingAfter1Byte.latest_receipt?.is_current_version).toBe(false);

      // ROI summary immediately drops `client_accepted_proposals_count` back to 0!
      const roiAfter1Byte = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: host.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(roiAfter1Byte.client_accepted_proposals_count).toBe(0);

      // Attempting to sign with the old SHA-256 is intercepted with HTTP 409!
      const staleShaAttempt = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: 1,
          expected_content_sha256: expectedV1Sha256,
          signer_name: "周澜",
          signer_contact: "lanhai_vp",
        },
      });
      expect(staleShaAttempt.status).toBe(409);
      expect(JSON.stringify(staleShaAttempt.body)).toContain(
        "方案已更新至新版本",
      );

      // ─── REVISION BUMP TO v2 TEST ───
      const reviseToV2Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/revise`,
        headers: host.headers,
        body: {
          feedback: "增加中英文双语版本交付说明并升至 v2",
        },
      });
      expect(reviseToV2Res.status).toBe(200);

      const v2Task = gateway.platformStore.getWorkspaceTask(taskId);
      expect(v2Task.revision).toBe(2);

      // Stale revision (expected_revision: 1) MUST be rejected with 409
      const staleRevAttempt = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: 1,
          expected_content_sha256: landingAfter1Byte.current_content_sha256,
          signer_name: "周澜",
          signer_contact: "lanhai_vp",
        },
      });
      expect(staleRevAttempt.status).toBe(409);

      // Owner ledger shows v2 `stale_version` with v1 history entry marked `is_current_version: false`
      const ownerV2Stale = (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
          headers: host.headers,
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView };
      expect(ownerV2Stale.acceptance.current_revision).toBe(2);
      expect(ownerV2Stale.acceptance.acceptance_state).toBe("stale_version");
      expect(ownerV2Stale.acceptance.history[0]?.is_current_version).toBe(false);

      // ─── CLIENT REQUESTS REVISION ON v2 (Syncs to thread, zero host execution) ───
      // Missing note on `request_revision` -> 400
      const emptyNoteRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "request_revision",
          expected_revision: 2,
          expected_content_sha256: ownerV2Stale.acceptance.current_content_sha256,
          signer_name: "周澜",
          signer_contact: "lanhai_vp",
          note: "   ",
        },
      });
      expect(emptyNoteRes.status).toBe(400);

      const reqRevRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "request_revision",
          expected_revision: 2,
          expected_content_sha256: ownerV2Stale.acceptance.current_content_sha256,
          signer_name: "周澜",
          signer_org: "澜海医疗",
          signer_contact: "lanhai_vp",
          note: "请把 M1 启动首付款比例从 50% 调整为 40%，M2 调整为 40%。",
        },
      });
      expect(reqRevRes.status).toBe(200);
      const reqRevBody = reqRevRes.body as SubmitClientAcceptanceDecisionResponse;
      expect(reqRevBody.acceptance_state).toBe("revision_requested");
      expect(reqRevBody.receipt.kind).toBe("revision_requested");
      expect(reqRevBody.receipt.receipt_code).toBeNull();

      // Verify thread received clear client revision feedback message AND task revision stayed 2 (zero auto-execution!)
      const threadMsgsRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${encodeURIComponent(threadId)}/messages`,
        headers: host.headers,
      });
      expect(threadMsgsRes.status).toBe(200);
      const threadMsgs = (
        threadMsgsRes.body as {
          readonly messages: readonly { readonly body: string }[];
        }
      ).messages;
      expect(
        threadMsgs.some(
          (m) =>
            m.body.includes("周澜") &&
            m.body.includes("首付款比例从 50% 调整为 40%"),
        ),
      ).toBe(true);
      expect(gateway.platformStore.getWorkspaceTask(taskId).revision).toBe(2);

      // Client subsequently accepts v2 -> locks `accepted_current` again
      const signV2Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: 2,
          expected_content_sha256: ownerV2Stale.acceptance.current_content_sha256,
          signer_name: "周澜",
          signer_org: "澜海医疗",
          signer_contact: "lanhai_vp",
          note: "已电话沟通确认维持 50/30/20，正式签批锁定 v2。",
        },
      });
      expect(signV2Res.status).toBe(200);
      expect(
        (signV2Res.body as SubmitClientAcceptanceDecisionResponse).acceptance_state,
      ).toBe("accepted_current");

      // Token rotation (`reset_token: true`) invalidates old token (404) while preserving full 3-entry history
      const rotateRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
        headers: host.headers,
        body: { reset_token: true },
      });
      expect(rotateRes.status).toBe(200);
      const rotated = (
        rotateRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView }
      ).acceptance;
      expect(rotated.token).not.toBe(token);
      expect(rotated.history.length).toBe(3);

      const oldTokenRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      });
      expect(oldTokenRes.status).toBe(404);

      // Revoking link (`status: "revoked"`) returns 410 on both GET and POST decision
      const revokeRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(taskId)}/client-acceptance`,
        headers: host.headers,
        body: { status: "revoked" },
      });
      expect(revokeRes.status).toBe(200);

      const revokedGetRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(rotated.token)}`,
      });
      expect(revokedGetRes.status).toBe(410);

      const revokedDecisionRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(rotated.token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: 2,
          expected_content_sha256: rotated.current_content_sha256,
          signer_name: "周澜",
          signer_contact: "lanhai_vp",
        },
      });
      expect(revokedDecisionRes.status).toBe(410);
    } finally {
      unsubscribeHost();
    }
  });

  it("6) enforces public snapshot privacy (no private memory PII or local paths), live group ownership revalidation, and queued Runner execution 409 guard", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const alice = await registerHuman(gateway, "alice_sec_host", "苏雅");
    const bob = await registerHuman(gateway, "bob_new_owner", "陆博");
    const runner = await pairRunnerForUser(gateway, alice.headers);
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({
        family: "codex",
        state: "available",
        authenticated: true,
      }),
    ]);

    // Bootstrap CLI memory containing BOTH a valid commercial clause AND private internal PII/paths
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: alice.headers,
      body: { oar_runtime_family: "codex" },
    });
    const pulseClaim = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    const nowIso = new Date().toISOString();
    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${pulseClaim.job?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": pulseClaim.job?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: pulseClaim.job?.lease_epoch,
        assistant_text: "done",
        artifacts: [],
        memory_pulse_receipt: {
          memory_markdown: [
            "# MEMORY.md",
            "- 阶段验收后 5 个工作日内开具增值税专用发票并结算里程碑款项",
            "- 内部财务联系人李姐微信 secret_cfo_wx88，邮箱 cfo_private@studio.internal，电话 13912345678",
            "- 本地代码库 /Users/suya/private-client-vault 严禁外传，内部底价 4 万",
          ].join("\n"),
          memory_file_path: "/Users/suya/.botcamp/MEMORY.md",
          source_cli_family: "codex",
          inspected_sources: [],
          pulse_mode: "discover",
          callback_summary_zh: "ok",
          updated_at: nowIso,
          intents: [],
        },
      },
    });

    // Create an owned local_oar bot so draft-proposal dispatches a real queued Runner refinement job
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: alice.headers,
      body: {
        handle: "alice_codex_writer",
        display_name: "苏雅本机方案官",
        bot_engine: "local_oar",
        oar_runtime_family: "codex",
      },
    });
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots/alice_codex_writer/playbook/rules",
      headers: alice.headers,
      body: {
        rule_kind: "pitfall_avoid",
        rule_text: "内部外包联系人 @hidden_vendor 微信 vendor_secret_01 成本底价勿外传",
      },
    });

    const draftRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: alice.headers,
      body: {
        raw_inquiry_text:
          "我是远景制造数字化总监郑总，预算 18 万元，4 周内交付企业知识库方案，微信 zheng_mfg。",
        client_name: "远景制造 · 郑总",
      },
    });
    expect(draftRes.status).toBe(201);
    const drafted = draftRes.body as DraftCommercialProposalResponse;
    expect(drafted.execution_channel).toBe("local_oar");

    // Inject an embedded local filesystem path into artifact content & source_project_dir to verify public scrubbing
    const db = gateway.platformStore.getDatabaseHandle();
    db.prepare(
      "UPDATE workspace_tasks SET source_project_dir = ? WHERE task_id = ?",
    ).run("/Users/suya/secret-local-project", drafted.task_id);
    const curArt = gateway.platformStore.getWorkspaceTask(drafted.task_id)
      .artifacts[0];
    if (!curArt) {
      throw new Error("Expected drafted proposal artifact");
    }
    db.prepare(
      "UPDATE workspace_artifacts SET content = ? WHERE artifact_id = ?",
    ).run(
      `${curArt.content}\n\n> 内部构建参考：/Users/suya/secret-local-project/docs/quote.md`,
      curArt.artifact_id,
    );

    const linkRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
      headers: alice.headers,
      body: {},
    });
    expect(linkRes.status).toBe(200);
    const linkToken = (
      linkRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;

    // 6A. Public landing MUST NOT contain private memory contacts, internal cost floors, or local filesystem paths!
    const publicLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(linkToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    const rawPublicStr = JSON.stringify(publicLanding);
    expect(rawPublicStr).toContain("增值税专用发票");
    expect(rawPublicStr).not.toContain("secret_cfo_wx88");
    expect(rawPublicStr).not.toContain("cfo_private@studio.internal");
    expect(rawPublicStr).not.toContain("13912345678");
    expect(rawPublicStr).not.toContain("vendor_secret_01");
    expect(rawPublicStr).not.toContain("hidden_vendor");
    expect(rawPublicStr).not.toContain("/Users/suya");
    expect(rawPublicStr).not.toContain("secret-local-project");

    // 6C. V53 Non-Blocking WBS Probe vs Active `execute` Job Guard:
    // While an active `execute` Runner job is queued on the task, premature signing MUST be blocked with 409!
    db.prepare(
      "UPDATE runner_bot_jobs SET job_kind = 'execute' WHERE task_id = ? AND status = 'queued'",
    ).run(drafted.task_id);
    const prematureSignRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(linkToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: publicLanding.current_revision,
        expected_content_sha256: publicLanding.current_content_sha256,
        signer_name: "郑总",
        signer_contact: "zheng_mfg",
      },
    });
    expect(prematureSignRes.status).toBe(409);

    // Complete the queued Runner refinement job cleanly
    const execClaim = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      })
    ).body as { readonly job: RunnerBotJobView | null };
    expect(execClaim.job?.task_id).toBe(drafted.task_id);
    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${execClaim.job?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": execClaim.job?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: execClaim.job?.lease_epoch,
        assistant_text: "精修完成",
        artifacts: [
          {
            filename: "客户合作方案与报价核定单-v1.md",
            language: "markdown",
            content: "# 远景制造知识库合作方案 v1\n\n- M1 首付款 50%\n- 质保期 14 天",
          },
        ],
      },
    });

    // 6B. Transfer protected group ownership from Alice to Bob and remove Alice from the group
    db.prepare(
      "INSERT OR REPLACE INTO im_members (thread_id, actor_id, role, pinned, muted, last_read_seq, joined_at) VALUES (?, ?, 'owner', 0, 0, 0, ?)",
    ).run(drafted.thread_id, bob.actor.actor_id, nowIso);
    db.prepare(
      "DELETE FROM im_members WHERE thread_id = ? AND actor_id = ?",
    ).run(drafted.thread_id, alice.actor.actor_id);

    // Removed former owner Alice gets 403
    const formerOwnerRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
      headers: alice.headers,
    });
    expect(formerOwnerRes.status).toBe(403);

    // New authoritative owner Bob rotates the acceptance link
    const bobRotateRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
      headers: bob.headers,
      body: { reset_token: true },
    });
    expect(bobRotateRes.status).toBe(200);
    const bobAcceptance = (
      bobRotateRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance;

    const aliceEvents: PlatformRealtimeEvent[] = [];
    const bobEvents: PlatformRealtimeEvent[] = [];
    const unsubAlice = gateway.platformEvents.subscribe(
      alice.actor.actor_id,
      (e) => aliceEvents.push(e),
    );
    const unsubBob = gateway.platformEvents.subscribe(
      bob.actor.actor_id,
      (e) => bobEvents.push(e),
    );

    try {
      const settledSignRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(bobAcceptance.token)}/decision`,
        body: {
          decision: "accept_scope",
          expected_revision: bobAcceptance.current_revision,
          expected_content_sha256: bobAcceptance.current_content_sha256,
          signer_name: "郑总",
          signer_contact: "zheng_mfg",
        },
      });
      expect(settledSignRes.status).toBe(200);

      // Removed former owner receives ZERO events; new owner Bob receives workspace.task.updated!
      expect(aliceEvents).toHaveLength(0);
      expect(
        bobEvents.some((e) => e.type === "workspace.task.updated"),
      ).toBe(true);

      // ROI credits Bob (1) and NOT removed former owner Alice (0)
      const aliceRoi = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: alice.headers,
        })
      ).body as CommercialRoiSummaryView;
      const bobRoi = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: bob.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(aliceRoi.client_accepted_proposals_count).toBe(0);
      expect(bobRoi.client_accepted_proposals_count).toBe(1);
    } finally {
      unsubAlice();
      unsubBob();
    }
  });

  it("7) persists structured commercial rules offline into MEMORY.md (surviving CLI pulses), deterministically compiles & recompiles exact minor-unit milestones and due-diligence memos with zero internal leakage", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "botcamp-r3-rules-test-"),
    );
    const dbPath = path.join(tmpDir, "platform.sqlite");
    try {
      const gateway = new BotCampApiGateway({
        platformDbPath: dbPath,
        allowDevImpersonation: false,
      });
      activeGateways.push(gateway);

      const host = await registerHuman(gateway, "rule_compiler_host", "沈架构");

      // 7A. Offline-first commercial rule CRUD (ZERO paired Runner online — must NEVER return 409!)
      const rPay = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
        body: {
          category: "payment_schedule",
          title: "三阶段里程碑收款铁律",
          clause_text: "按 60% / 30% / 10% 三阶段结算里程碑款项",
          visibility: "client_contract_clause",
          effect: { payment_splits_pct: [60, 30, 10] },
        },
      });
      expect(rPay.status).toBe(200);

      const rDur = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
        body: {
          category: "delivery_duration",
          title: "企业定制标准工期",
          clause_text: "标准研发与联调交付周期共 8 周",
          visibility: "client_contract_clause",
        },
      });
      expect(rDur.status).toBe(200);

      const rRev = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
        body: {
          category: "revision_cap",
          title: "免费修订轮次上限",
          clause_text: "阶段评审内含最多 1 轮免费结构化修订",
          visibility: "client_contract_clause",
        },
      });
      expect(rRev.status).toBe(200);
      const revRuleId = (
        rRev.body as { readonly rule: CommercialPricingRuleView }
      ).rule.rule_id;

      const rHandover = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
        body: {
          category: "handover_condition",
          title: "全款源码移交红线",
          clause_text: "收到 100% 合同全款后移交正式源码仓库与部署凭证",
          visibility: "client_contract_clause",
        },
      });
      expect(rHandover.status).toBe(200);

      // Internal-only price floor guardrail (¥200,000 = 20_000_000 minor) — MUST NEVER leak to client proposal!
      const SECRET_FLOOR_TITLE = "INTERNAL_FLOOR_GUARD_200K";
      const rFloor = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
        body: {
          category: "min_price_floor",
          title: SECRET_FLOOR_TITLE,
          clause_text: "低于 20万元 的定制项目内部不予立项",
          visibility: "internal_guardrail_only",
          effect: { min_price_minor: 20_000_000, currency: "CNY" },
        },
      });
      expect(rFloor.status).toBe(200);

      const listRes = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/rules",
        headers: host.headers,
      });
      expect(listRes.status).toBe(200);
      const listed = listRes.body as CommercialRulesListResponse;
      expect(listed.rules).toHaveLength(5);
      expect(listed.memory_synced).toBe(true);
      expect(listed.memory_file_sha256).toMatch(/^[a-f0-9]{64}$/);

      // Verify physical owner-scoped disk MEMORY.md was atomically written with protected markers
      const diskMemoryPath = path.join(
        tmpDir,
        "cli-memory",
        host.actor.actor_id,
        "MEMORY.md",
      );
      expect(listed.memory_file_path).toBe(diskMemoryPath);
      expect(fs.existsSync(diskMemoryPath)).toBe(true);
      const diskMdBeforePulse = fs.readFileSync(diskMemoryPath, "utf8");
      expect(diskMdBeforePulse).toContain("## 商业报价与合同红线");
      expect(diskMdBeforePulse).toContain("<!-- BOTCAMP_COMMERCIAL_RULES_START -->");
      expect(diskMdBeforePulse).toContain("<!-- BOTCAMP_COMMERCIAL_RULES_END -->");
      expect(diskMdBeforePulse).toContain("60% / 30% / 10%");
      expect(diskMdBeforePulse).toContain("仅内部过筛/核价护栏");

      // 7B. Ensure subsequent CLI memory_pulse completion preserves the protected commercial rules block!
      const runner = await pairRunnerForUser(gateway, host.headers);
      await sendHeartbeat(gateway, runner.deviceToken, [
        makeInspection({
          family: "codex",
          state: "available",
          authenticated: true,
        }),
      ]);
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/bootstrap",
        headers: host.headers,
        body: { oar_runtime_family: "codex" },
      });
      const pulseJob = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/runner/jobs/claim",
          headers: { "x-device-credential": runner.deviceToken },
          body: {},
        })
      ).body as { readonly job: RunnerBotJobView | null };
      expect(pulseJob.job?.job_kind).toBe("memory_pulse");
      const nowIso = new Date().toISOString();
      const pulseDone = await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${pulseJob.job?.job_id ?? ""}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-task-grant-token": pulseJob.job?.task_grant_token ?? "",
        },
        body: {
          lease_epoch: pulseJob.job?.lease_epoch,
          assistant_text: "pulse ok",
          artifacts: [],
          memory_pulse_receipt: {
            memory_markdown: "# MEMORY.md\n\n## 日常工作习惯\n- 偏好简洁技术文档\n",
            memory_file_path: diskMemoryPath,
            source_cli_family: "codex",
            inspected_sources: [],
            pulse_mode: "refresh",
            callback_summary_zh: "updated",
            updated_at: nowIso,
            intents: [],
          },
        },
      });
      expect(pulseDone.status).toBe(200);

      const memOvAfterPulse = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: host.headers,
        })
      ).body as CliMemoryOverviewResponse;
      expect(memOvAfterPulse.memory_markdown).toContain("偏好简洁技术文档");
      expect(memOvAfterPulse.memory_markdown).toContain(
        "<!-- BOTCAMP_COMMERCIAL_RULES_START -->",
      );
      expect(memOvAfterPulse.memory_markdown).toContain("60% / 30% / 10%");

      // 7C. Deterministic Proposal Compiler: quote ¥160,000 (16_000_000 minor) < ¥200,000 floor
      const PRIVATE_NOTE = "OWNER_INTERNAL_MARGIN_NOTE_SECRET_88";
      const draftRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: host.headers,
        body: {
          raw_inquiry_text:
            "我是星辰供应链副总裁韩总，需要定制私有化订单预测 Agent 平台（已有接口文档），项目预算 16万元，计划下月启动。",
          client_name: "星辰供应链 · 韩总",
          quoted_total_minor: 16_000_000,
          quoted_currency: "CNY",
          custom_instruction: PRIVATE_NOTE,
        },
      });
      expect(draftRes.status).toBe(201);
      const drafted = draftRes.body as DraftCommercialProposalResponse;
      const mdV1 = drafted.task.artifacts[0]?.content ?? "";

      // Exact milestone arithmetic & cross-section consistency (Section 二, Section 三, Section 四)
      expect(mdV1).toContain("¥160,000");
      expect(mdV1).toContain("60%（¥96,000）");
      expect(mdV1).toContain("30%（¥48,000）");
      expect(mdV1).toContain("10%（¥16,000）");
      expect(mdV1).toContain("共 **8 周**");
      expect(mdV1).toContain("最多 1 轮");
      expect(mdV1).toContain("100% 合同全款");

      // P0 ZERO-LEAKAGE: No internal floor, no private note, no fit_score, no BANT table!
      expect(mdV1).not.toContain(SECRET_FLOOR_TITLE);
      expect(mdV1).not.toContain("200,000");
      expect(mdV1).not.toContain("20万");
      expect(mdV1).not.toContain(PRIVATE_NOTE);
      expect(mdV1).not.toContain("六维商业资格证据卡");
      expect(mdV1).not.toContain("硬门槛匹配度");
      // When local_oar job is still queued, bot message MUST NOT falsely claim CLI already finished final generation
      const threadMsgs = (
        (
          await gateway.dispatch({
            method: "GET",
            path: `/v1/platform/im/threads/${encodeURIComponent(drafted.thread_id)}/messages`,
            headers: host.headers,
          })
        ).body as { readonly messages: readonly { readonly body: string }[] }
      ).messages;
      expect(
        threadMsgs.some((m) => m.body.includes("已由本机 CLI 终稿生成")),
      ).toBe(false);

      // Host-only `commercial-compilation` endpoint returns internal assessment & `below_min_price_floor` warning
      const compGetRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/commercial-compilation`,
        headers: host.headers,
      });
      expect(compGetRes.status).toBe(200);
      const compV1 = (
        compGetRes.body as {
          readonly compilation: TaskCommercialCompilationView | null;
        }
      ).compilation;
      expect(compV1).not.toBeNull();
      expect(compV1?.payment_splits_pct).toEqual([60, 30, 10]);
      expect(compV1?.delivery_weeks).toBe(8);
      expect(compV1?.max_free_revisions).toBe(1);
      expect(compV1?.handover_policy).toBe("after_100pct_payment");
      expect(compV1?.internal_assessment?.owner_private_note).toBe(PRIVATE_NOTE);
      expect(
        compV1?.diagnostics.some((d) => d.code === "below_min_price_floor"),
      ).toBe(true);

      // 7D. 1-Click Recompile (`POST .../recompile-proposal`) to ¥240,000, 6 weeks, 50/50 split & disable revision_cap rule
      const recompileRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/recompile-proposal`,
        headers: host.headers,
        body: {
          quoted_total_minor: 24_000_000,
          quoted_currency: "CNY",
          delivery_weeks: 6,
          disabled_rule_ids: [revRuleId],
          payment_splits_pct_override: [50, 50],
        },
      });
      expect(recompileRes.status).toBe(200);
      const recompiled = recompileRes.body as {
        readonly task: WorkspaceTaskView;
        readonly compilation: TaskCommercialCompilationView;
      };
      expect(recompiled.task.revision).toBe(2);
      expect(recompiled.compilation.quoted_total_minor).toBe(24_000_000);
      expect(recompiled.compilation.delivery_weeks).toBe(6);
      expect(recompiled.compilation.max_free_revisions).toBe(2); // reverted to default 2 after disabling 1-rev rule
      expect(
        recompiled.compilation.diagnostics.some(
          (d) => d.code === "below_min_price_floor",
        ),
      ).toBe(false);
      const mdV2 = recompiled.task.artifacts[0]?.content ?? "";
      expect(mdV2).toContain("《客户合作方案与报价核定单 v2》");
      expect(mdV2).toContain("50%（¥120,000）");
      expect(mdV2).toContain("共 **6 周**");
      expect(mdV2).not.toContain(PRIVATE_NOTE);
      expect(mdV2).not.toContain(SECRET_FLOOR_TITLE);

      // Delete rule syncs disk MEMORY.md immediately
      const delRes = await gateway.dispatch({
        method: "DELETE",
        path: `/v1/platform/commercial/rules/${encodeURIComponent(revRuleId)}`,
        headers: host.headers,
      });
      expect(delRes.status).toBe(200);
      expect(
        (delRes.body as { readonly overview: CommercialRulesListResponse })
          .overview.rules.some((r) => r.rule_id === revRuleId),
      ).toBe(false);

      // 7E. Dedicated `due_diligence_memo` deliverable renders claims vs verified facts & gap list (ZERO outsourcing payment table!)
      const memoRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: host.headers,
        body: {
          raw_inquiry_text:
            "我们计划并购一家跨境电商 SaaS 服务商，需要对其 AI 推荐架构与技术债务做两周专项商业技术尽调。",
          client_name: "华曜资本 · 投资部",
          deliverable_kind: "due_diligence_memo",
        },
      });
      expect(memoRes.status).toBe(201);
      const memoDraft = memoRes.body as DraftCommercialProposalResponse;
      const memoMd = memoDraft.task.artifacts[0]?.content ?? "";
      expect(memoMd).toContain("《商业尽调与风险核验备忘录 v1》");
      expect(memoMd).toContain("客户陈述主张与当前核实状态对照表");
      expect(memoMd).toContain("待补证缺口清单");
      expect(memoMd).not.toContain("分项报价与交付里程碑表格");
      expect(memoMd).not.toContain("六维商业资格证据卡");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("8) maintains multi-currency revenue pipeline ledger (strict CNY/USD separation, sample isolation) and immutable lock anti-evaporation across v2 contract amendments with masked public signer contacts", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const host = await registerHuman(gateway, "pipeline_ledger_host", "顾主理");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: host.headers,
      body: {
        public_title: "顾主理全球数字化咨询工作台",
        criteria_summary: "承接企业级 AI 转型与海外数字化平台建设，最低预算 5万元",
        questions_to_ask: "1. 业务诉求？\n2. 预算与交付时间？",
        reject_rules: "低于 5万元 婉拒",
      },
    });

    // 8A. `is_sample: true` sample inquiry is idempotently reused and strictly excluded from funnel, ROI & pipeline!
    const sampleText =
      "示例演练：我是某科技公司产品负责人，预算 30万元，4 周上线 AI 知识库，微信 demo_sample_wx。";
    const sample1 = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: host.headers,
        body: { inquiry_text: sampleText, is_sample: true },
      })
    ).body as EvaluatePastedInquiryResponse;
    const sample2 = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: host.headers,
        body: { inquiry_text: sampleText, is_sample: true },
      })
    ).body as EvaluatePastedInquiryResponse;
    expect(sample1.session.is_sample).toBe(true);
    expect(sample2.session.intake_session_id).toBe(
      sample1.session.intake_session_id,
    );

    const roiAfterSample = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: host.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(roiAfterSample.total_inquiries).toBe(0);
    expect(roiAfterSample.pipeline?.cny_identified_budget_minor).toBe(0);

    // 8B. Real CNY inquiry (¥160,000), real USD inquiry ($25,000), and real unpriced qualified inquiry
    const cnyEval = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: host.headers,
        body: {
          guest_display_name: "周总",
          guest_org: "澜海智造",
          inquiry_text:
            "我是澜海智造数字化副总裁周总，需要建设企业级 AI 质检知识平台（已有 PRD），预算 16万元，计划 6 周内完成交付。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;

    const usdEval = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: host.headers,
        body: {
          guest_display_name: "Alex Chen",
          guest_org: "NorthStar Robotics",
          inquiry_text:
            "我是 NorthStar Robotics 联合创始人 Alex，需要定制海外经销商 AI 选型门户（已有 Figma 规范），专项预算 $25,000，期望 5 周内上线。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;

    const unpricedEval = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: host.headers,
        body: {
          guest_display_name: "林总监",
          guest_org: "青禾医药",
          inquiry_text:
            "我是青禾医药信息部总监，我们已有完整需求说明书，希望下个月启动合规审单 Agent 项目，想先请您评估报价方案。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;
    expect(unpricedEval.scorecard.original_budget_text).toBeNull();

    // Draft CNY proposal (¥160,000 = 16_000_000 minor) and USD proposal ($25,000 = 2_500_000 minor)
    const cnyDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: host.headers,
        body: {
          intake_session_id: cnyEval.session.intake_session_id,
          quoted_total_minor: 16_000_000,
          quoted_currency: "CNY",
          delivery_weeks: 6,
        },
      })
    ).body as DraftCommercialProposalResponse;

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: host.headers,
      body: {
        intake_session_id: usdEval.session.intake_session_id,
        quoted_total_minor: 2_500_000,
        quoted_currency: "USD",
        delivery_weeks: 5,
      },
    });

    const roiBeforeSign = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: host.headers,
      })
    ).body as CommercialRoiSummaryView;
    const pipeBefore = roiBeforeSign.pipeline;
    expect(pipeBefore).toBeDefined();
    // Strict multi-currency separation: CNY and USD are NEVER added together!
    const cnyBucketBefore = pipeBefore?.by_currency.find(
      (b) => b.currency === "CNY",
    );
    const usdBucketBefore = pipeBefore?.by_currency.find(
      (b) => b.currency === "USD",
    );
    expect(cnyBucketBefore?.identified_budget_minor).toBe(16_000_000);
    expect(cnyBucketBefore?.quoted_total_minor).toBe(16_000_000);
    expect(usdBucketBefore?.identified_budget_minor).toBe(2_500_000);
    expect(usdBucketBefore?.quoted_total_minor).toBe(2_500_000);
    expect(pipeBefore?.cny_identified_budget_minor).toBe(16_000_000);
    expect(pipeBefore?.cny_quoted_proposals_minor).toBe(16_000_000);
    expect(pipeBefore?.unpriced_qualified_inquiries_count).toBe(1);

    // 8C. Client signs CNY v1 (¥160,000) -> verify masked contact on anonymous landing & full contact for host
    const cnyLink = (
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(cnyDraft.task_id)}/client-acceptance`,
        headers: host.headers,
        body: {},
      })
    ).body as { readonly acceptance: OwnerTaskClientAcceptanceView };

    const signV1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(cnyLink.acceptance.token)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: 1,
        expected_content_sha256: cnyLink.acceptance.current_content_sha256,
        signer_name: "周总",
        signer_org: "澜海智造",
        signer_contact: "wx_yuanzhou88",
        note: "确认 v1 核定金额 ¥160,000 与付款里程碑。",
      },
    });
    expect(signV1.status).toBe(200);
    const v1ReceiptCode = (
      signV1.body as SubmitClientAcceptanceDecisionResponse
    ).receipt.receipt_code;

    // Anonymous GET masks `signer_contact` (`wx_y***88`) and exposes 1-page commercial terms summary
    const publicV1AfterSign = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(cnyLink.acceptance.token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(publicV1AfterSign.latest_receipt?.signer_contact).not.toBe(
      "wx_yuanzhou88",
    );
    expect(publicV1AfterSign.latest_receipt?.signer_contact).toContain("***");
    expect(publicV1AfterSign.quoted_total_minor).toBe(16_000_000);
    expect(publicV1AfterSign.quoted_currency).toBe("CNY");
    expect(publicV1AfterSign.first_milestone_summary).toContain("¥80,000");
    expect(publicV1AfterSign.kickoff_next_step_note).toBeTruthy();

    // Authenticated host GET retains full unmasked `signer_contact`
    const ownerV1AfterSign = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(cnyDraft.task_id)}/client-acceptance`,
        headers: host.headers,
      })
    ).body as { readonly acceptance: OwnerTaskClientAcceptanceView };
    expect(ownerV1AfterSign.acceptance.latest_receipt?.signer_contact).toBe(
      "wx_yuanzhou88",
    );

    const roiAfterV1Lock = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: host.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(roiAfterV1Lock.pipeline?.cny_client_locked_contracts_minor).toBe(
      16_000_000,
    );
    expect(roiAfterV1Lock.pipeline?.client_locked_deals_count).toBe(1);
    expect(roiAfterV1Lock.pipeline?.amendment_awaiting_resign_count).toBe(0);
    expect(
      roiAfterV1Lock.pipeline?.observed_turnaround.sample_size,
    ).toBeGreaterThanOrEqual(1);
    expect(
      roiAfterV1Lock.pipeline?.observed_turnaround
        .inquiry_to_quote_median_minutes,
    ).not.toBeNull();
    expect(
      roiAfterV1Lock.pipeline?.observed_turnaround
        .quote_to_acceptance_median_hours,
    ).not.toBeNull();

    // 8D. IMMUTABLE LOCK ANTI-EVAPORATION & V53 BASE-LOCK GUARD:
    // Accidental overwrite without `force_supersede_base_contract` is blocked with 409 (protecting v1 baseline);
    // when host explicitly passes `force_supersede_base_contract: true`, v2 awaits re-signature while v1 locked revenue NEVER evaporates!
    const accidentalOverwriteRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(cnyDraft.task_id)}/recompile-proposal`,
      headers: host.headers,
      body: {
        quoted_total_minor: 19_500_000,
        quoted_currency: "CNY",
        delivery_weeks: 7,
      },
    });
    expect(accidentalOverwriteRes.status).toBe(409);

    const recompileV2 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(cnyDraft.task_id)}/recompile-proposal`,
      headers: host.headers,
      body: {
        quoted_total_minor: 19_500_000,
        quoted_currency: "CNY",
        delivery_weeks: 7,
        force_supersede_base_contract: true,
      },
    });
    expect(recompileV2.status).toBe(200);

    const publicV2Amendment = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(cnyLink.acceptance.token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(publicV2Amendment.acceptance_state).toBe("stale_version");
    expect(publicV2Amendment.current_revision).toBe(2);
    expect(publicV2Amendment.quoted_total_minor).toBe(19_500_000);
    expect(publicV2Amendment.prior_locked_receipt).toEqual({
      revision: 1,
      quoted_total_minor: 16_000_000,
      quoted_currency: "CNY",
      receipt_code: v1ReceiptCode,
      signed_at: expect.any(String),
    });

    const roiDuringV2Amendment = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: host.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(roiDuringV2Amendment.pipeline?.cny_quoted_proposals_minor).toBe(
      19_500_000,
    );
    expect(
      roiDuringV2Amendment.pipeline?.cny_client_locked_contracts_minor,
    ).toBe(16_000_000);
    expect(roiDuringV2Amendment.pipeline?.client_locked_deals_count).toBe(1);
    expect(roiDuringV2Amendment.pipeline?.amendment_awaiting_resign_count).toBe(
      1,
    );
  });

  it("9) enforces 6D scorecard negation/unknown-budget guards & honest raw_inquiry_text scoring, plus consultative public-intake (?preview=1, 5th-turn persistence, VIP fast-track, and receipt acceptance bridge)", async () => {
    // 9A. 6D Clause Negation, Empty-Conversation Null, and Unknown-Budget <=75 Cap
    const negatedCard = buildLeadQualificationScorecard({
      criteriaSummary: "承接企业品牌官网重构，预算不少于 10万元",
      questionsToAsk: "1. 业务诉求？\n2. 预算与上线周期？",
      rejectRules: "低于 10万元 婉拒",
      conversationText:
        "我不是创始人，也没有采购决定权，目前也没有转化率痛点，只是实习生顺便帮别人打听一下。",
      evalStatus: "borderline",
      matchScore: 65,
      qaHighlights: [],
      reasonSummary: "",
    });
    const negByKey = new Map(negatedCard.criteria.map((c) => [c.key, c]));
    expect(negByKey.get("authority")?.state).not.toBe("confirmed");
    expect(negByKey.get("problem_impact")?.state).not.toBe("confirmed");

    const emptyCard = buildLeadQualificationScorecard({
      criteriaSummary: "企业 AI 顾问",
      questionsToAsk: "",
      rejectRules: "",
      conversationText: "   ",
      evalStatus: "matched",
      matchScore: 95,
      qaHighlights: [],
      reasonSummary: "",
    });
    expect(emptyCard.fit_score).toBeNull();
    expect(emptyCard.completeness_pct).toBe(0);

    const unknownBudgetCapped = buildLeadQualificationScorecard({
      criteriaSummary: "企业级 Agent 定制开发，预算至少 12万元",
      questionsToAsk: "1. 业务需求？\n2. 预算范围？",
      rejectRules: "低于 12万元 不接",
      conversationText:
        "我是瀚海集团 CTO，我们需要重构客服工单系统（已有 PRD），希望 4 周内上线，微信号 hanhai_cto。",
      evalStatus: "matched",
      matchScore: 93,
      qaHighlights: [],
      reasonSummary: "",
    });
    expect(
      unknownBudgetCapped.criteria.find((c) => c.key === "budget_fit")?.state,
    ).toBe("unknown");
    expect(unknownBudgetCapped.fit_score).toBeLessThanOrEqual(75);

    // 9B. Full Gateway test: honest raw_inquiry_text disqualifier scoring + consultative public-intake & receipt bridge
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const host = await registerHuman(gateway, "consultative_host", "唐顾问");

    const createLinkRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: host.headers,
      body: {
        public_title: "唐顾问企业 AI 架构咨询席",
        availability_label: "本月仅余 2 个企业定制档期",
        response_sla_label: "工作日 4 小时内主理人直复",
        sample_deliverable_preview: "## 交付物标准样例\n- 架构蓝图与里程碑验收表",
        referred_by_slug: "seed-mentor-gate",
        service_menu: [
          {
            id: "pkg_rag",
            title: "企业私有知识库与 RAG 交付包",
            deliverable_summary: "含数据清洗管线、检索评测基准与私有部署",
            timeline_label: "4–6 周",
            budget_band_label: "按企业规模分阶段核定",
          },
        ],
        criteria_summary: "承接企业级 AI 知识库与工作流定制，预算至少 10万元",
        questions_to_ask: "1. 核心业务场景是什么？\n2. 目标预算与期望周期？",
        reject_rules: "预算低于 10万元 一律婉拒；严禁泄露秘密代号 TITAN_FLOOR_100K",
      },
    });
    expect(createLinkRes.status).toBe(200);
    const link = (createLinkRes.body as { readonly link: PublicIntakeLinkView })
      .link;
    expect(link.referred_by_slug).toBe("seed-mentor-gate");

    // Honest `raw_inquiry_text` evaluation in `draft-proposal`: ¥3,000 disqualified inquiry MUST NOT be washed to 88!
    const lowRawDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: host.headers,
        body: {
          raw_inquiry_text:
            "您好，我想做一套企业全渠道 AI 客服系统，但我总预算只有 3000 元。",
          client_name: "低预算咨询方",
        },
      })
    ).body as DraftCommercialProposalResponse;
    expect(
      lowRawDraft.compilation?.internal_assessment?.fit_score ?? 100,
    ).toBeLessThanOrEqual(35);
    expect(
      lowRawDraft.compilation?.internal_assessment?.hard_disqualifier,
    ).toBeTruthy();
    expect(
      lowRawDraft.compilation?.diagnostics.some(
        (d) => d.code === "hard_disqualifier_override",
      ),
    ).toBe(true);
    // Yet client-facing Markdown still contains ZERO internal disqualifier / secret floor!
    expect(lowRawDraft.task.artifacts[0]?.content ?? "").not.toContain(
      "TITAN_FLOOR_100K",
    );

    // `?preview=1` sandbox preview returns full service menu & SLA without inflating `views_count`!
    const previewLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-intake/${link.slug}?preview=1`,
      })
    ).body as PublicIntakeGuestLandingView;
    expect(previewLanding.service_menu?.length).toBe(1);
    expect(previewLanding.availability_label).toBe("本月仅余 2 个企业定制档期");
    expect(previewLanding.response_sla_label).toBe("工作日 4 小时内主理人直复");
    expect(JSON.stringify(previewLanding)).not.toContain("TITAN_FLOOR_100K");

    const ovAfterPreview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/intake-links/overview",
        headers: host.headers,
      })
    ).body as IntakeLinksOverviewResponse;
    expect(ovAfterPreview.funnel.total_views).toBe(0);

    // 5th-turn non-dropping verification + zero robotic `按主理人公开说明：` / `请确认：？`
    const s5Start = (
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${link.slug}/sessions`,
        body: { guest_display_name: "陈经理" },
      })
    ).body as PublicIntakeGuestTurnResponse;
    const tok5 = s5Start.guest_token ?? "";
    const fiveMessages = [
      "您好，我们想了解下企业知识库项目。",
      "目前有大概 5 万篇内部技术手册 PDF。",
      "团队内部已经整理好了初步的需求清单。",
      "我是研发部门负责人，负责本次选型评估。",
      "补充一下：我们专项批复预算 18 万元，计划 5 周内上线！",
    ];
    for (const msg of fiveMessages) {
      const tRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${link.slug}/sessions/${s5Start.intake_session_id}/messages`,
        headers: { "x-guest-token": tok5 },
        body: { body: msg },
      });
      expect(tRes.status).toBe(200);
      const tBody = tRes.body as PublicIntakeGuestTurnResponse;
      const replyStr = tBody.reply_message?.body ?? "";
      expect(replyStr).not.toContain("按主理人公开说明：");
      expect(replyStr).not.toContain("请确认：？");
      expect(replyStr).not.toContain("TITAN_FLOOR_100K");
    }

    const ovAfter5th = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/intake-links/overview",
        headers: host.headers,
      })
    ).body as IntakeLinksOverviewResponse;
    const s5Owner = ovAfter5th.sessions.find(
      (s) => s.intake_session_id === s5Start.intake_session_id,
    );
    // 5th guest message ("18 万元") WAS persisted and evaluated into scorecard!
    expect(
      s5Owner?.messages.some((m) => m.body.includes("18 万元")),
    ).toBe(true);
    expect(s5Owner?.scorecard.original_budget_text).toContain("18");
    expect(s5Owner?.status).toBe("matched");

    // VIP Fast-Track direct submit + Buyer Deal Brief + Receipt Proposal Auto-Bridge (`/?accept=`)
    const vipStart = (
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${link.slug}/sessions`,
        body: { guest_display_name: "宋总" },
      })
    ).body as PublicIntakeGuestTurnResponse;
    const vipToken = vipStart.guest_token ?? "";

    const vipSubmitRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-intake/${link.slug}/sessions/${vipStart.intake_session_id}/submit`,
      headers: { "x-guest-token": vipToken },
      body: {
        guest_display_name: "宋总",
        guest_org: "云枢能源集团",
        contact_kind: "wechat",
        contact_value: "yunshu_song_vp",
        intake_track: "vip_fast_track",
        preferred_contact_window: "工作日下午 14:00–17:00",
        budget_status_note: "已批复专项预算 22万元",
        final_note: "急需 5 周内交付企业私有知识库与 RAG 问答系统（已有文档库）。",
      },
    });
    expect(vipSubmitRes.status).toBe(200);
    const vipSubmitted = vipSubmitRes.body as PublicIntakeGuestSubmitResponse;
    expect(vipSubmitted.buyer_brief?.matched_service_title).toContain(
      "企业私有知识库与 RAG 交付包",
    );
    expect(vipSubmitted.ready_acceptance_path).toBeNull();

    // Wrong token on receipt polling returns 401
    const badPoll = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-intake/${link.slug}/sessions/${vipStart.intake_session_id}/receipt`,
      headers: { "x-guest-token": "gt_wrong_token" },
    });
    expect(badPoll.status).toBe(401);

    // Host drafts proposal for VIP session & opens `client-acceptance` link -> guest receipt poll lights up!
    const vipDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: host.headers,
        body: {
          intake_session_id: vipStart.intake_session_id,
          quoted_total_minor: 22_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;

    const vipAcceptLink = (
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(vipDraft.task_id)}/client-acceptance`,
        headers: host.headers,
        body: {},
      })
    ).body as {
      readonly acceptance: OwnerTaskClientAcceptanceView;
      readonly public_path: string;
    };

    const pollReadyRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-intake/${link.slug}/sessions/${vipStart.intake_session_id}/receipt`,
      headers: { "x-guest-token": vipToken },
    });
    expect(pollReadyRes.status).toBe(200);
    const pollReady = pollReadyRes.body as PublicIntakeGuestReceiptPollView;
    expect(pollReady.submitted).toBe(true);
    expect(pollReady.ready_acceptance_path).toBe(vipAcceptLink.public_path);
    expect(pollReady.ready_proposal_revision).toBe(1);
    expect(JSON.stringify(pollReady)).not.toContain("TITAN_FLOOR_100K");
    expect(JSON.stringify(pollReady)).not.toContain("match_score");
  });

  it("10) guards all 9 Codex R3 audit findings: zero threshold leak in highlights, owner-scoped disk MEMORY.md + local Runner repair + stale pulse deletion, internal_guardrail_only tax/effect isolation, multi-draft sample ROI immunity, withdrawn budget clearing, preserved split override, and strict [80,80] rejection", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "botcamp-r3-codex9-audit-"),
    );
    const dbPath = path.join(tmpDir, "platform.sqlite");
    try {
      const gateway = new BotCampApiGateway({
        platformDbPath: dbPath,
        allowDevImpersonation: false,
      });
      activeGateways.push(gateway);

      const alice = await registerHuman(gateway, "audit_alice", "审计甲");
      const bob = await registerHuman(gateway, "audit_bob", "审计乙");

      // Finding #9: Invalid structured payment_splits_pct ([80, 80] and fractional [60.4, 40.4]) MUST be rejected with 400!
      const badSplitsRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: alice.headers,
        body: {
          category: "payment_schedule",
          title: "非法超额比例",
          clause_text: "分阶段结算",
          effect: { payment_splits_pct: [80, 80] },
        },
      });
      expect(badSplitsRes.status).toBe(400);

      const fractionalSplitsRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: alice.headers,
        body: {
          category: "payment_schedule",
          title: "非法小数比例",
          clause_text: "分阶段结算",
          effect: { payment_splits_pct: [60.4, 40.4] },
        },
      });
      expect(fractionalSplitsRes.status).toBe(400);

      // Finding #2: Owner-scoped disk MEMORY.md isolation (Alice's rules & notes NEVER leak to Bob!)
      const ALICE_SECRET_RULE = "ALICE_TENANT_PRIVATE_RULE_9001";
      const aliceRuleRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: alice.headers,
        body: {
          category: "min_price_floor",
          title: ALICE_SECRET_RULE,
          clause_text: "低于 5万元 不接",
          visibility: "internal_guardrail_only",
          effect: { min_price_minor: 5_000_000, currency: "CNY" },
        },
      });
      expect(aliceRuleRes.status).toBe(200);
      const aliceRuleId = (
        aliceRuleRes.body as { readonly rule: CommercialPricingRuleView }
      ).rule.rule_id;

      // Finding #3: `internal_guardrail_only` on non-floor rules (e.g. `tax_invoice`) MUST NEVER print into client proposal!
      const SECRET_INTERNAL_TAX_NOTE = "INTERNAL_TAX_RESERVE_DO_NOT_DISCLOSE_73";
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: alice.headers,
        body: {
          category: "tax_invoice",
          title: "内部税负核算备忘",
          clause_text: SECRET_INTERNAL_TAX_NOTE,
          visibility: "internal_guardrail_only",
        },
      });

      const bobRuleRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: bob.headers,
        body: {
          category: "warranty_sla",
          title: "Bob 质保标准",
          clause_text: "提供 30 天免费质保",
          visibility: "client_contract_clause",
        },
      });
      expect(bobRuleRes.status).toBe(200);

      const aliceDiskPath = path.join(
        tmpDir,
        "cli-memory",
        alice.actor.actor_id,
        "MEMORY.md",
      );
      const bobDiskPath = path.join(
        tmpDir,
        "cli-memory",
        bob.actor.actor_id,
        "MEMORY.md",
      );
      expect(fs.readFileSync(aliceDiskPath, "utf8")).toContain(ALICE_SECRET_RULE);
      expect(fs.readFileSync(aliceDiskPath, "utf8")).not.toContain("Bob 质保标准");
      expect(fs.readFileSync(bobDiskPath, "utf8")).toContain("Bob 质保标准");
      expect(fs.readFileSync(bobDiskPath, "utf8")).not.toContain(ALICE_SECRET_RULE);

      // Finding #1 & #3: ¥30,000 inquiry against ¥50,000 internal floor + internal tax guardrail
      // MUST NOT leak `50000` / `不符合硬性数值要求` or `SECRET_INTERNAL_TAX_NOTE` into proposal or public-acceptance!
      const lowDraft = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/commercial/draft-proposal",
          headers: alice.headers,
          body: {
            raw_inquiry_text:
              "我是某初创公司负责人，想做一套官网改版，预算 30000 元，希望 4 周完成。",
            client_name: "初创访客",
          },
        })
      ).body as DraftCommercialProposalResponse;
      const lowMd = lowDraft.task.artifacts[0]?.content ?? "";
      expect(lowMd).not.toContain("50000");
      expect(lowMd).not.toContain("50,000");
      expect(lowMd).not.toContain("5万");
      expect(lowMd).not.toContain("不符合硬性数值要求");
      expect(lowMd).not.toContain(ALICE_SECRET_RULE);
      expect(lowMd).not.toContain(SECRET_INTERNAL_TAX_NOTE);

      const lowAccept = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(lowDraft.task_id)}/client-acceptance`,
          headers: alice.headers,
          body: {},
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView };
      const anonLowLanding = (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/public-acceptance/${encodeURIComponent(lowAccept.acceptance.token)}`,
        })
      ).body as PublicClientAcceptanceLandingView;
      const anonLowJson = JSON.stringify(anonLowLanding);
      expect(anonLowJson).not.toContain("50000");
      expect(anonLowJson).not.toContain("不符合硬性数值要求");
      expect(anonLowJson).not.toContain(SECRET_INTERNAL_TAX_NOTE);

      // Minimal "预算30000元" inquiry with NO configured questions_to_ask MUST NOT leak synthesized `项目最低预算 50000元` in pending items!
      const minimalLowDraft = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/commercial/draft-proposal",
          headers: alice.headers,
          body: {
            raw_inquiry_text: "预算30000元",
            client_name: "极简询盘方",
          },
        })
      ).body as DraftCommercialProposalResponse;
      const minimalLowMd = minimalLowDraft.task.artifacts[0]?.content ?? "";
      expect(minimalLowMd).not.toContain("50000");
      expect(minimalLowMd).not.toContain("项目最低预算");

      // Fractional override on recompile-proposal MUST also be rejected with 400
      const fractionalRecompileRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(lowDraft.task_id)}/recompile-proposal`,
        headers: alice.headers,
        body: {
          payment_splits_pct_override: [60.4, 40.4],
        },
      });
      expect(fractionalRecompileRes.status).toBe(400);

      // Finding #8: Payment-split override (`[60, 40]`) persists across subsequent recompiles that only change `delivery_weeks`!
      const splitRecompile1 = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(lowDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: {
            quoted_total_minor: 10_000_000,
            payment_splits_pct_override: [60, 40],
          },
        })
      ).body as { readonly compilation: TaskCommercialCompilationView };
      expect(splitRecompile1.compilation.payment_splits_pct).toEqual([60, 40]);

      const splitRecompile2 = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(lowDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: {
            delivery_weeks: 6,
          },
        })
      ).body as { readonly compilation: TaskCommercialCompilationView };
      expect(splitRecompile2.compilation.delivery_weeks).toBe(6);
      expect(splitRecompile2.compilation.payment_splits_pct).toEqual([60, 40]);

      // Finding #2, #4 & #5:
      // - Owner-scoped `aliceDiskPath` is repaired on pulse completion;
      // - Cross-owner / arbitrary Runner path (`bobExternalFile` via `./MEMORY.md`) is NEVER overwritten by Alice's Runner;
      // - Honest `memory_synced: false` is preserved even after deleting the last rule while external Runner had stale block;
      // - Indented / heading-less stale commercial blocks are 100% stripped!
      const bobExternalFile = path.join(tmpDir, "bob-workstation", "MEMORY.md");
      fs.mkdirSync(path.dirname(bobExternalFile), { recursive: true });
      fs.writeFileSync(bobExternalFile, "# BOB_UNTOUCHED_FILE\n", "utf8");
      const aliceSpoofedBobPath = path.join(
        tmpDir,
        "bob-workstation",
        ".",
        "MEMORY.md",
      );

      const runner = await pairRunnerForUser(gateway, alice.headers);
      await sendHeartbeat(gateway, runner.deviceToken, [
        makeInspection({
          family: "codex",
          state: "available",
          authenticated: true,
        }),
      ]);
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/bootstrap",
        headers: alice.headers,
        body: { oar_runtime_family: "codex" },
      });
      const pulse1 = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/runner/jobs/claim",
          headers: { "x-device-credential": runner.deviceToken },
          body: {},
        })
      ).body as { readonly job: RunnerBotJobView | null };
      const nowIso = new Date().toISOString();
      // Same-owner canonical `aliceDiskPath` omitted commercial block -> server repairs `aliceDiskPath` & keeps `memory_synced: true`!
      await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${pulse1.job?.job_id ?? ""}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-task-grant-token": pulse1.job?.task_grant_token ?? "",
        },
        body: {
          lease_epoch: pulse1.job?.lease_epoch,
          assistant_text: "ok",
          artifacts: [],
          memory_pulse_receipt: {
            memory_markdown: "# MEMORY.md\n\n- 脉冲更新内容（未带红线块）\n",
            memory_file_path: aliceDiskPath,
            source_cli_family: "codex",
            inspected_sources: [],
            pulse_mode: "discover",
            callback_summary_zh: "ok",
            updated_at: nowIso,
            intents: [],
          },
        },
      });
      expect(fs.readFileSync(aliceDiskPath, "utf8")).toContain(
        "<!-- BOTCAMP_COMMERCIAL_RULES_START -->",
      );
      expect(fs.readFileSync(aliceDiskPath, "utf8")).toContain(ALICE_SECRET_RULE);

      // Enqueue pulse2, delete ALL of Alice's commercial rules while pulse2 is in flight,
      // and complete pulse2 with (a) spoofed cross-owner path `aliceSpoofedBobPath` and (b) indented heading-less stale block!
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/pulse",
        headers: alice.headers,
        body: { mode: "discover" },
      });
      const pulse2 = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/runner/jobs/claim",
          headers: { "x-device-credential": runner.deviceToken },
          body: {},
        })
      ).body as { readonly job: RunnerBotJobView | null };

      const allAliceRules = (
        (
          await gateway.dispatch({
            method: "GET",
            path: "/v1/platform/commercial/rules",
            headers: alice.headers,
          })
        ).body as CommercialRulesListResponse
      ).rules;
      for (const r of allAliceRules) {
        await gateway.dispatch({
          method: "DELETE",
          path: `/v1/platform/commercial/rules/${encodeURIComponent(r.rule_id)}`,
          headers: alice.headers,
        });
      }
      expect(aliceRuleId).toBeTruthy();

      const indentedHeadinglessStaleMarkdown = [
        "# MEMORY.md",
        "",
        "  <!-- BOTCAMP_COMMERCIAL_RULES_START -->",
        `  - **[🔒 仅内部过筛/核价护栏] ${ALICE_SECRET_RULE}**：低于 5万元 不接`,
        "  <!-- BOTCAMP_COMMERCIAL_RULES_END -->",
        "  <!-- BOTCAMP_COMMERCIAL_RULES_START -->",
        `  - **[对外合同条款] ADJACENT_SECOND_STALE_BLOCK**：相邻第二块旧红线`,
        "  <!-- BOTCAMP_COMMERCIAL_RULES_END -->",
      ].join("\n");
      await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${pulse2.job?.job_id ?? ""}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-task-grant-token": pulse2.job?.task_grant_token ?? "",
        },
        body: {
          lease_epoch: pulse2.job?.lease_epoch,
          assistant_text: "stale pulse done",
          artifacts: [],
          memory_pulse_receipt: {
            memory_markdown: indentedHeadinglessStaleMarkdown,
            memory_file_path: aliceSpoofedBobPath,
            source_cli_family: "codex",
            inspected_sources: [],
            pulse_mode: "discover",
            callback_summary_zh: "ok",
            updated_at: nowIso,
            intents: [],
          },
        },
      });
      // Bob's file on disk MUST remain 100% untouched (zero cross-owner write!)
      expect(fs.readFileSync(bobExternalFile, "utf8")).toBe(
        "# BOB_UNTOUCHED_FILE\n",
      );
      // Indented stale block was completely stripped from Alice's DB memory & Alice's owner-scoped disk file!
      const ovAfterStalePulse = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: alice.headers,
        })
      ).body as CliMemoryOverviewResponse;
      expect(ovAfterStalePulse.memory_markdown).not.toContain(ALICE_SECRET_RULE);
      expect(ovAfterStalePulse.memory_markdown).not.toContain(
        "BOTCAMP_COMMERCIAL_RULES_START",
      );
      expect(fs.readFileSync(aliceDiskPath, "utf8")).not.toContain(
        ALICE_SECRET_RULE,
      );
      // Even with 0 remaining rules, external Runner's stale receipt honestly reports `memory_synced: false`!
      const aliceRulesAfterStale = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/rules",
          headers: alice.headers,
        })
      ).body as CommercialRulesListResponse;
      expect(aliceRulesAfterStale.rules).toHaveLength(0);
      expect(aliceRulesAfterStale.memory_synced).toBe(false);

      // Finding #6 + Migration Backfill: Drafting a sample inquiry TWICE + dropping new columns & re-running `initSchema()`
      // must backfill `is_sample` and `payment_splits_override_json` losslessly!
      const bobSample = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/commercial/evaluate-inquiry",
          headers: bob.headers,
          body: {
            inquiry_text: "示例演练客户：预算 20 万元，4 周交付官网重构。",
            is_sample: true,
          },
        })
      ).body as EvaluatePastedInquiryResponse;
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: bob.headers,
        body: { intake_session_id: bobSample.session.intake_session_id },
      });
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: bob.headers,
        body: { intake_session_id: bobSample.session.intake_session_id },
      });

      // Also verify an active `[60, 40]` rule + explicit `[50, 30, 20]` proposal override survives schema migration!
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/rules",
        headers: alice.headers,
        body: {
          category: "payment_schedule",
          title: "两阶段 60/40 默认收款",
          clause_text: "60% / 40% 两期结算",
          effect: { payment_splits_pct: [60, 40] },
        },
      });
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(minimalLowDraft.task_id)}/recompile-proposal`,
        headers: alice.headers,
        body: { payment_splits_pct_override: [50, 30, 20] },
      });

      // Simulate upgrading an older SQLite database lacking `is_sample` and `payment_splits_override_json`
      const rawDb = gateway.platformStore.getDatabaseHandle();
      rawDb.exec(
        "ALTER TABLE task_commercial_compilations DROP COLUMN is_sample",
      );
      rawDb.exec(
        "ALTER TABLE task_commercial_compilations DROP COLUMN payment_splits_override_json",
      );
      (
        gateway.platformStore as unknown as { initSchema: () => void }
      ).initSchema();

      const bobRoiAfter2SampleDrafts = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: bob.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(bobRoiAfter2SampleDrafts.proposals_generated_count).toBe(0);
      expect(bobRoiAfter2SampleDrafts.estimated_saved_minutes).toBe(0);

      const postMigrationDefaultValuedOverride = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(minimalLowDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: { delivery_weeks: 5 },
        })
      ).body as { readonly compilation: TaskCommercialCompilationView };
      expect(
        postMigrationDefaultValuedOverride.compilation.payment_splits_pct,
      ).toEqual([50, 30, 20]);

      const postMigrationRecompile = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(lowDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: { delivery_weeks: 5 },
        })
      ).body as { readonly compilation: TaskCommercialCompilationView };
      expect(postMigrationRecompile.compilation.payment_splits_pct).toEqual([
        60, 40,
      ]);

      // Finding #7: Withdrawn budget in multi-turn intake clears `identified_budget_minor` back to 0!
      const bobLink = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/intake-links",
          headers: bob.headers,
          body: {
            public_title: "Bob 顾问接待台",
            criteria_summary: "企业品牌数字顾问",
            questions_to_ask: "1. 业务诉求？\n2. 预算范围？",
          },
        })
      ).body as { readonly link: PublicIntakeLinkView };
      const wStart = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/public-intake/${bobLink.link.slug}/sessions`,
          body: {
            guest_display_name: "撤回预算客户",
            initial_message: "我是华盛科技市场总监，想改版品牌官网，初步预算 120000 元。",
          },
        })
      ).body as PublicIntakeGuestTurnResponse;
      const bobRoiWithBudget = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: bob.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(bobRoiWithBudget.pipeline?.cny_identified_budget_minor).toBe(
        12_000_000,
      );

      // Client withdraws budget in Turn 2 -> pipeline clears 12_000_000 to 0 and increments unpriced count!
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/${bobLink.link.slug}/sessions/${wStart.intake_session_id}/messages`,
        headers: { "x-guest-token": wStart.guest_token ?? "" },
        body: { body: "不好意思，内部重审后预算待定，刚才的预算作废，我们先对一下需求范围。" },
      });
      const bobRoiAfterWithdraw = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/commercial/roi-summary",
          headers: bob.headers,
        })
      ).body as CommercialRoiSummaryView;
      expect(bobRoiAfterWithdraw.pipeline?.cny_identified_budget_minor).toBe(0);
      expect(
        bobRoiAfterWithdraw.pipeline?.unpriced_qualified_inquiries_count,
      ).toBe(1);

      // ─── Codex Round-3 Series-A Underwriting Final Gate (All 5 Probes) ───
      // Probe A: Legacy `platform_bot_memories` (`pitfall_avoid`) floor rule MUST NOT leak into client-facing proposal or `/?accept=`
      const createProbeBotRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots",
        headers: alice.headers,
        body: {
          handle: "audit_alice_gate_bot",
          display_name: "审计甲商务门神",
          bot_engine: "builtin",
          template_id: "tpl_biz_gatekeeper",
        },
      });
      expect(createProbeBotRes.status).toBe(201);
      const addProbeMemRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/bots/audit_alice_gate_bot/playbook/rules",
        headers: alice.headers,
        body: {
          rule_kind: "pitfall_avoid",
          rule_text: "项目报价最低 50000 元，低于此金额不接",
        },
      });
      expect(addProbeMemRes.status).toBe(201);
      const floorTestDraft = (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/platform/commercial/draft-proposal",
          headers: alice.headers,
          body: {
            raw_inquiry_text: "我们需要做一个小程序原型，预算 30000 元，3 周上线。",
            client_name: "底价保密探针客户",
            quoted_total_minor: 3_000_000,
            quoted_currency: "CNY",
          },
        })
      ).body as DraftCommercialProposalResponse;
      const floorDraftContent = floorTestDraft.task.artifacts[0]?.content ?? "";
      expect(floorDraftContent).not.toContain("50000");
      expect(floorDraftContent).not.toContain("低于此金额不接");
      expect(
        floorTestDraft.compilation?.diagnostics.some(
          (d) => d.code === "below_min_price_floor",
        ),
      ).toBe(true);

      // Probe B: Per-deal `payment_splits_pct_override: [50, 30, 20]` MUST suppress superseded `60% / 40%` rule prose!
      const overriddenProposal = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(floorTestDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: {
            quoted_total_minor: 1_000_000,
            payment_splits_pct_override: [50, 30, 20],
          },
        })
      ).body as {
        readonly task: DraftCommercialProposalResponse["task"];
        readonly compilation: TaskCommercialCompilationView;
      };
      const overriddenMd = overriddenProposal.task.artifacts[0]?.content ?? "";
      expect(overriddenMd).toContain("50% / 30% / 20%");
      expect(overriddenMd).not.toContain("60% / 40%");

      // Probe C: Task revision `rollback` from v3 (¥20,000) -> v2 (¥10,000) atomically restores `quoted_total_minor` on `/?accept=` & locked ledger!
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(floorTestDraft.task_id)}/recompile-proposal`,
        headers: alice.headers,
        body: {
          quoted_total_minor: 2_000_000,
          payment_splits_pct_override: [50, 30, 20],
        },
      });
      const rollbackRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${encodeURIComponent(floorTestDraft.task_id)}/rollback`,
        headers: alice.headers,
        body: { target_revision: 2 },
      });
      expect(rollbackRes.status).toBe(200);
      const rbLinkRes = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(floorTestDraft.task_id)}/client-acceptance`,
          headers: alice.headers,
          body: {},
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView };
      const rbLanding = (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/platform/public-acceptance/${rbLinkRes.acceptance.token}`,
        })
      ).body as PublicClientAcceptanceLandingView;
      expect(rbLanding.quoted_total_minor).toBe(1_000_000);
      expect(rbLanding.artifacts[0]?.content ?? "").not.toContain("低于此金额不接");

      // Probe D: Hamilton Largest-Remainder Conservation on 2 cents (`quoted_total_minor: 2`) across `[25, 25, 25, 25]` -> `1 + 1 + 0 + 0 === 2`!
      const twoCentRes = (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(floorTestDraft.task_id)}/recompile-proposal`,
          headers: alice.headers,
          body: {
            quoted_total_minor: 2,
            payment_splits_pct_override: [25, 25, 25, 25],
          },
        })
      ).body as { readonly task: DraftCommercialProposalResponse["task"] };
      const twoCentMd = twoCentRes.task.artifacts[0]?.content ?? "";
      const centMatches = [
        ...twoCentMd.matchAll(/^\| M[1-4] · [^\n]+\*\*25%（¥([\d.]+)）/gmu),
      ].map((m) => Math.round(Number.parseFloat(m[1] ?? "0") * 100));
      expect(centMatches).toEqual([1, 1, 0, 0]);
      expect(centMatches.reduce((a, b) => a + b, 0)).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
