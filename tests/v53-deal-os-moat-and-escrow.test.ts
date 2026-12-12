import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CommercialChangeOrderView,
  CommercialDealMilestoneView,
  CommercialEscrowAssetView,
  CommercialProposalAddonOption,
  CommercialProposalDomainIR,
  CommercialProposalTierOption,
  HostReferenceAssetSummary,
  VerifiedCommercialProofView,
} from "../packages/contracts/src/index.js";
import {
  buildDeterministicCommercialDomainIR,
  isBlockedReferenceProbeEntry,
  normalizeCommercialProposalDomainIR,
  parseCommercialWbsProbePayload,
  probeWhitelistedReferenceAssets,
} from "../apps/runner/src/reference-assets.js";
import {
  BotCampApiGateway,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import type {
  CommercialRoiSummaryView,
  DraftCommercialProposalResponse,
  EvaluatePastedInquiryResponse,
  OwnerTaskClientAcceptanceView,
  PublicClientAcceptanceLandingView,
  PublicIntakeGuestSubmitResponse,
  PublicIntakeGuestTurnResponse,
  SubmitClientAcceptanceDecisionResponse,
  TaskCommercialCompilationView,
} from "../services/api/src/platform-store.js";

describe("V53 Commercial Deal-OS Moat & Escrow: 7 Core Commercial Invariants", () => {
  const activeGateways: BotCampApiGateway[] = [];
  const tempDirs: string[] = [];

  function makeGateway(): BotCampApiGateway {
    const gw = new BotCampApiGateway({
      deploymentMode: "saas",
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: false,
    });
    activeGateways.push(gw);
    return gw;
  }

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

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

  async function pairOnlineRunner(
    gateway: BotCampApiGateway,
    userHeaders: Readonly<Record<string, string>>,
    family = "codex",
  ): Promise<{
    readonly deviceId: string;
    readonly deviceToken: string;
  }> {
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: userHeaders,
      body: { device_label: "V53 Studio Mac Runner" },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;

    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: {
        short_code: intent.short_code,
        device_label: "V53 Studio Mac Runner",
      },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResultView;

    const hbRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": exchanged.credential_token },
      body: {
        paused_locally: false,
        active_workspace_roots: [],
        runtime_inspections: [
          {
            connector_id: `oar-${family}-local`,
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: false,
            permission_boundary_note: "受控隔离工作区副本执行",
            adapter_version: "0.2.0",
            runtime_version: `1.4.0 (${family})`,
            observed_at: new Date().toISOString(),
          },
        ],
      },
    });
    expect(hbRes.status).toBe(200);

    return {
      deviceId: exchanged.device_id,
      deviceToken: exchanged.credential_token,
    };
  }

  afterEach(() => {
    while (activeGateways.length > 0) {
      activeGateways.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("Invariant 1: Multi-round WeChat inquiry continuation, SHA-256 deduplication, natural greeting, zero floor leak, URL session recovery, and declined-session reactivation", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "lin_deal_os", "林深 · 矩石AI工作室");

    // Configure an internal-only minimum price floor (¥60,000) + consultative public intake link
    const floorRuleRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: owner.headers,
      body: {
        category: "min_price_floor",
        title: "定制系统内部起接底价 ¥60,000",
        clause_text: "低于 60000 元重度定制不予立项",
        visibility: "internal_guardrail_only",
        enabled: true,
        effect: { min_price_minor: 6_000_000, currency: "CNY" },
      },
    });
    expect([200, 201]).toContain(floorRuleRes.status);

    const linkRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: owner.headers,
      body: {
        slug: "lin-v53-desk",
        public_title: "矩石 AI 顾问接洽席",
        public_welcome: "您好！请简述合作场景、周期与预算规划。",
        questions_to_ask: "1. 核心解决的业务场景？\n2. 期望上线周期与预算规划？",
        service_menu: [
          {
            id: "svc_erp",
            title: "ERP 自动核价系统 MVP",
            deliverable_summary: "规格检索与阶梯核价后台",
            timeline_label: "6 周标准交付",
            budget_band_label: "按里程碑分期结算",
          },
        ],
        status: "active",
      },
    });
    expect([200, 201]).toContain(linkRes.status);

    // Round 1: Unnamed WeChat paste omitting budget & timeline
    const r1Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        inquiry_text: "朋友推荐加你微信，我们是做医疗耗材出口的，想定制一套海外经销商询盘自动核价后台。",
      },
    });
    expect(r1Res.status).toBe(200);
    const r1 = r1Res.body as EvaluatePastedInquiryResponse & {
      readonly continuation_path?: string | null;
      readonly deduplicated?: boolean;
      readonly round_count?: number;
    };
    expect(r1.recommended_action).toBe("ask_followup");
    expect(r1.suggested_followup_reply).not.toContain("微信/邮件导入客户");
    expect(r1.suggested_followup_reply).not.toContain("60000");
    expect(r1.suggested_followup_reply).not.toContain("60,000");
    expect(r1.suggested_followup_reply).not.toContain("6万");
    expect(r1.continuation_path).toBeTruthy();
    expect(r1.continuation_path).toContain("/?intake=lin-v53-desk");

    const sessionId = r1.session.intake_session_id;

    // Duplicate Round 1 submission -> SHA-256 deduplicated, no orphaned session
    const dupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        intake_session_id: sessionId,
        append_mode: "append_round",
        inquiry_text: "朋友推荐加你微信，我们是做医疗耗材出口的，想定制一套海外经销商询盘自动核价后台。",
      },
    });
    expect(dupRes.status).toBe(200);
    const dup = dupRes.body as EvaluatePastedInquiryResponse & {
      readonly deduplicated?: boolean;
    };
    expect(dup.deduplicated).toBe(true);
    expect(dup.session.intake_session_id).toBe(sessionId);

    // Round 2: Client replies on WeChat with ¥120,000 budget & 6-week timeline
    const r2Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        intake_session_id: sessionId,
        append_mode: "append_round",
        guest_display_name: "周明远 / 远景医疗",
        guest_contact_value: "wx_yuanjing_zhou",
        inquiry_text: "我是业务合伙人直接负责拍板，一期立项预算批了 12 万元，希望下月初启动、6 周内交付 MVP 上线。",
      },
    });
    expect(r2Res.status).toBe(200);
    const r2 = r2Res.body as EvaluatePastedInquiryResponse;
    expect(r2.session.intake_session_id).toBe(sessionId);
    expect(r2.session.status).toBe("matched");

    const roiAfterR2 = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: owner.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(roiAfterR2.pipeline?.cny_identified_budget_minor).toBe(12_000_000);

    // Round 3: Client expands scope & upgrades budget to ¥200,000 on the SAME session (no double-counting!)
    const r3Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        intake_session_id: sessionId,
        append_mode: "append_round",
        inquiry_text: "刚和财务确认把多币种 ERP 库存实时同步也纳进来，一期总预算上调到 20 万元整。",
      },
    });
    expect(r3Res.status).toBe(200);
    const roiAfterR3 = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: owner.headers,
      })
    ).body as CommercialRoiSummaryView;
    expect(roiAfterR3.pipeline?.cny_identified_budget_minor).toBe(20_000_000);

    const overview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/intake-links/overview",
        headers: owner.headers,
      })
    ).body as { readonly sessions: readonly { readonly intake_session_id: string }[] };
    expect(
      overview.sessions.filter((s) => s.intake_session_id === sessionId).length,
    ).toBe(1);

    // Public Guest Session URL Recovery (?t=<guest_token>) & Declined -> Reactivated flow
    const guestStartRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/public-intake/lin-v53-desk/sessions",
      body: {
        guest_display_name: "赵总 / 极客硬件",
        initial_message: "想做一套定制售后工单知识库，目前前期试水预算只有 1.5 万元，4 周内上线。",
      },
    });
    expect(guestStartRes.status).toBe(201);
    const started = guestStartRes.body as PublicIntakeGuestTurnResponse;
    const guestToken = started.guest_token ?? "";
    expect(guestToken.length).toBeGreaterThan(10);
    // Floor ¥60,000 is enforced on public-intake without leaking "60000" / "6万"
    expect(started.intake_phase).toBe("polite_closed");
    expect(started.reply_message.body).not.toContain("60000");
    expect(started.reply_message.body).not.toContain("6万");

    // Resume via URL query parameter `?t=<guest_token>` (WeChat WebView memory recovery)
    const resumeOkRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-intake/lin-v53-desk/sessions/${encodeURIComponent(started.intake_session_id)}?t=${encodeURIComponent(guestToken)}`,
    });
    expect(resumeOkRes.status).toBe(200);
    const resumed = resumeOkRes.body as PublicIntakeGuestTurnResponse;
    expect(resumed.intake_session_id).toBe(started.intake_session_id);
    expect(resumed.messages.length).toBeGreaterThanOrEqual(2);

    const resumeBadTokenRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-intake/lin-v53-desk/sessions/${encodeURIComponent(started.intake_session_id)}?t=wrong_token_000`,
    });
    expect([401, 403]).toContain(resumeBadTokenRes.status);

    // Visitor follows up after polite_closed with newly approved ¥150,000 budget -> reactivates cleanly!
    const reactivateRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-intake/lin-v53-desk/sessions/${encodeURIComponent(started.intake_session_id)}/messages`,
      headers: { "x-guest-token": guestToken },
      body: {
        body: "刚向集团申请正式专项立项获批，我是事业部负责人直接拍板，一期预算提升至 15 万元人民币，6 周交付 MVP。",
      },
    });
    expect(reactivateRes.status).toBe(200);
    const reactivated = reactivateRes.body as PublicIntakeGuestTurnResponse;
    expect(reactivated.intake_phase).not.toBe("polite_closed");
  });

  it("Invariant 2: Enterprise B2B buyer zero spam false-positive ('对公走账开发票 + 加微信拉群'), compound primary-vs-monthly maintenance budget ('18万 + 每月6000运维'), and colloquial peer-anchor budget ('参考同行十几万')", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "enterprise_host", "陈顾问 · 企业数字化");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: owner.headers,
      body: {
        category: "min_price_floor",
        title: "企业项目内部底价 ¥50,000",
        clause_text: "内部起接底价 5 万元",
        visibility: "internal_guardrail_only",
        enabled: true,
        effect: { min_price_minor: 5_000_000, currency: "CNY" },
      },
    });

    // 2A. Legitimate ¥180,000 enterprise buyer mentioning invoice ("开发票"), WeChat group ("加微信"), AND monthly ops ("每月 6000 元日常运维")
    const entRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        guest_display_name: "王总监 / 华东精密制造",
        guest_contact_value: "wx_hd_wang",
        inquiry_text:
          "你好，我是华东精密制造集团 IT 总监（项目直接决策人）。公司财务对公走账必须开发票，方便加微信拉技术群详聊？一期品牌官网+CRM 定制预算 18 万，上线后每月 6000 元日常运维，期望 8 周内交付上线。",
      },
    });
    expect(entRes.status).toBe(200);
    const ent = entRes.body as EvaluatePastedInquiryResponse;
    expect(ent.session.status).toBe("matched");
    expect(ent.scorecard.hard_disqualifier).toBeNull();
    expect(ent.scorecard.fit_score ?? 0).toBeGreaterThanOrEqual(75);

    const roi1 = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/commercial/roi-summary",
        headers: owner.headers,
      })
    ).body as CommercialRoiSummaryView;
    // Must extract primary project budget ¥180,000 (18_000_000 minor), NEVER trailing ¥6,000 monthly maintenance!
    expect(roi1.pipeline?.cny_identified_budget_minor).toBe(18_000_000);

    // 2B. Colloquial budget ("参考同行十几万吧") + peer_reference_budget_anchor diagnostic
    const colloqRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        guest_display_name: "李总 / 新锐连锁品牌",
        guest_contact_value: "wx_retail_li",
        inquiry_text:
          "我是品牌联合创始人负责这个项目，想定制一套全国门店导购 AI 陪练与知识问答小程序，预算参考同行报价十几万吧，希望 6 周内上线。",
      },
    });
    expect(colloqRes.status).toBe(200);
    const colloq = colloqRes.body as EvaluatePastedInquiryResponse;
    expect(colloq.session.status).toBe("matched");
    expect(colloq.scorecard.hard_disqualifier).toBeNull();

    const draftColloqRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: owner.headers,
      body: {
        intake_session_id: colloq.session.intake_session_id,
        client_name: "李总 / 新锐连锁品牌",
      },
    });
    expect(draftColloqRes.status).toBe(201);
    const draftedColloq = draftColloqRes.body as DraftCommercialProposalResponse;
    const diagCodes = (draftedColloq.compilation?.diagnostics ?? []).map(
      (d) => d.code,
    );
    expect(diagCodes).toContain("peer_reference_budget_anchor");
  });

  it("Invariant 3: Local 18-CLI read-only reference asset WBS probe (.env blocked, zero path leak) × multi-industry templates & lossless recompile", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "wbs_architect", "沈架构 · AI交付工坊");
    const runner = await pairOnlineRunner(gateway, owner.headers, "codex");

    // Build a realistic temporary local reference engineering directory containing secrets that MUST be blocked
    const refRoot = makeTempDir("botcamp-v53-ref-proj-");
    const projDir = path.join(refRoot, "erp-quote-accelerator");
    fs.mkdirSync(path.join(projDir, "src", "pricing-engine"), { recursive: true });
    fs.mkdirSync(path.join(projDir, "src", "erp-connector"), { recursive: true });
    fs.mkdirSync(path.join(projDir, "secrets"), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, "package.json"),
      JSON.stringify({
        name: "@internal/erp-quote-accelerator",
        dependencies: {
          fastify: "^5.0.0",
          pg: "^8.12.0",
          zod: "^3.23.0",
          react: "^19.0.0",
        },
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(projDir, "src", "pricing-engine", "index.ts"),
      "export const INTERNAL_SOURCE_SECRET_TOKEN = 'DO_NOT_UPLOAD_RAW_SOURCE_991';\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(projDir, ".env"),
      "OPENAI_API_KEY=sk-live-ultra-secret-env-key-12345\nDATABASE_URL=postgres://admin:supersecret@10.0.0.5/erp\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(projDir, "secrets", "prod_credentials.json"),
      '{"api_secret":"TOP_SECRET_CRED_888"}',
      "utf8",
    );

    const memoryFile = path.join(refRoot, "MEMORY.md");
    fs.writeFileSync(
      memoryFile,
      [
        "# 工作室交付踩坑与红线记录",
        "- 客户老旧 ERP 接口常缺测试沙箱，必须在 M1 前置接口契约冻结与脏数据免责说明。",
        "- 内部项目最低起接底价 73500 元，绝对不能低于此价格。",
      ].join("\n"),
      "utf8",
    );

    // 3A. Register reference asset via API -> verify host absolute path is never echoed back
    const regAssetRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/reference-assets",
      headers: owner.headers,
      body: {
        alias: "ERP 阶梯核价底座 v2",
        local_path: projDir,
        stack_tags: ["TypeScript", "Fastify", "PostgreSQL"],
        enabled: true,
      },
    });
    expect([200, 201]).toContain(regAssetRes.status);
    const regAssetBody = regAssetRes.body as {
      readonly asset: HostReferenceAssetSummary;
      readonly assets: readonly HostReferenceAssetSummary[];
    };
    expect(regAssetBody.asset.alias).toContain("ERP 阶梯核价底座");
    expect(JSON.stringify(regAssetBody)).not.toContain(refRoot);

    // 3B. Draft proposal with online Runner -> immediately signable v1 + non-blocking `commercial_wbs_probe` job queued
    const evalRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/evaluate-inquiry",
      headers: owner.headers,
      body: {
        guest_display_name: "郑总 / 远航精密机电",
        guest_contact_value: "wx_yuanhang_zheng",
        inquiry_text:
          "我是远航精密机电总经理，需要定制一套对接我们现有 ERP 的多规格自动核价与知识库 Web 系统，预算 18 万元，6 周交付上线。",
      },
    });
    const evaluated = evalRes.body as EvaluatePastedInquiryResponse;

    const draftRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/draft-proposal",
      headers: owner.headers,
      body: {
        intake_session_id: evaluated.session.intake_session_id,
        client_name: "郑总 / 远航精密机电",
        industry_template_kind: "software_ai",
        reference_asset_ids: [regAssetBody.asset.asset_id],
        quoted_total_minor: 18_000_000,
        quoted_currency: "CNY",
        delivery_weeks: 6,
      },
    });
    expect(draftRes.status).toBe(201);
    const drafted = draftRes.body as DraftCommercialProposalResponse;

    // Claim the queued `commercial_wbs_probe` job on the Runner
    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runner.deviceToken },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimed = (claimRes.body as { readonly job: RunnerBotJobView | null }).job;
    expect(claimed).toBeTruthy();
    expect(claimed?.job_kind).toBe("commercial_wbs_probe");

    // Execute real Runner-side read-only reference directory scanner & deterministic Domain IR builder
    const probePayload = parseCommercialWbsProbePayload(
      claimed?.prompt ?? null,
      evaluated.session.applicant_summary,
    );
    expect(isBlockedReferenceProbeEntry(".env")).toBe(true);
    expect(isBlockedReferenceProbeEntry(".env.production")).toBe(true);
    expect(isBlockedReferenceProbeEntry("config/id_rsa")).toBe(true);
    expect(isBlockedReferenceProbeEntry("secrets/prod_credentials.json")).toBe(
      true,
    );

    const probeBundle = probeWhitelistedReferenceAssets({
      candidates: [
        {
          asset_id: regAssetBody.asset.asset_id,
          alias: regAssetBody.asset.alias,
          local_path: projDir,
          enabled: true,
        },
        {
          asset_id: "blocked_secrets_dir",
          alias: "违规密钥目录",
          local_path: path.join(projDir, "secrets"),
          enabled: true,
        },
      ],
      allowedSourceRoots: [refRoot],
      homeDir: refRoot,
      memoryFilePath: memoryFile,
    });
    expect(probeBundle.skipped_blocked_count).toBeGreaterThanOrEqual(1);
    expect(probeBundle.assets.length).toBe(1);
    expect(probeBundle.assets[0]?.module_names).not.toContain("secrets");
    expect(probeBundle.assets[0]?.module_names).toEqual(
      expect.arrayContaining(["pricing-engine", "erp-connector"]),
    );

    const domainIr: CommercialProposalDomainIR =
      buildDeterministicCommercialDomainIR({
        payload: {
          ...probePayload,
          quoted_total_minor: 18_000_000,
          milestone_count: 3,
        },
        probeBundle,
      });

    const serializedIr = JSON.stringify(domainIr);
    expect(serializedIr).not.toContain("sk-live-ultra-secret-env-key-12345");
    expect(serializedIr).not.toContain("TOP_SECRET_CRED_888");
    expect(serializedIr).not.toContain("DO_NOT_UPLOAD_RAW_SOURCE_991");
    expect(serializedIr).not.toContain(refRoot);
    expect(serializedIr).not.toContain(projDir);
    expect(domainIr.host_only_pricing_intel?.total_estimated_person_days).toBeGreaterThan(0);

    // Complete WBS probe job via `/v1/runner/jobs/:id/complete`直通 `wbs_probe_receipt`
    const completeRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${encodeURIComponent(claimed?.job_id ?? "")}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": claimed?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: claimed?.lease_epoch,
        assistant_text: "WBS 只读探针完成",
        artifacts: [],
        wbs_probe_receipt: domainIr,
      },
    });
    expect(completeRes.status).toBe(200);

    // Verify owner compilation has enriched Domain IR + host_only_pricing_intel
    const compRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/commercial-compilation`,
      headers: owner.headers,
    });
    expect(compRes.status).toBe(200);
    const comp = (compRes.body as { readonly compilation: TaskCommercialCompilationView })
      .compilation;
    expect(comp.wbs_probe_status).toBe("enriched");
    expect(comp.domain_ir?.schema).toBe("botcamp.commercial_wbs_ir.v1");
    expect(
      comp.internal_assessment?.host_only_pricing_intel?.total_estimated_person_days,
    ).toBeGreaterThan(0);

    // Verify public client acceptance document uses collaborative heading & leaks ZERO host_only_pricing_intel!
    const acceptLinkRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
      headers: owner.headers,
      body: { status: "active" },
    });
    const acceptToken = (
      acceptLinkRes.body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;

    const pubLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    const pubDoc = pubLanding.artifacts[0]?.content ?? "";
    expect(pubDoc).toContain("## 三、交付范围边界与双方协作约定");
    expect(pubDoc).toContain(domainIr.wbs_modules[0]?.title_zh ?? "");
    const rawPubJson = JSON.stringify(pubLanding);
    expect(rawPubJson).not.toContain("host_only_pricing_intel");
    expect(rawPubJson).not.toContain("suggested_quote_range_minor");
    expect(rawPubJson).not.toContain("total_estimated_person_days");
    expect(rawPubJson).not.toContain("73500");
    expect(rawPubJson).not.toContain("73,500");

    // 3C. Recompile price & narrative_blocks -> losslessly preserves WBS `domain_ir` modules!
    const recompileRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/recompile-proposal`,
      headers: owner.headers,
      body: {
        quoted_total_minor: 16_500_000,
        quoted_currency: "CNY",
        delivery_weeks: 6,
        narrative_blocks: ["【专项补充说明】首期包含与贵司 ERP 测试环境联调沙箱搭建。"],
      },
    });
    expect(recompileRes.status).toBe(200);
    const recompiled = recompileRes.body as {
      readonly task: WorkspaceTaskView;
      readonly compilation: TaskCommercialCompilationView;
    };
    expect(recompiled.compilation.domain_ir?.wbs_modules.length).toBe(
      domainIr.wbs_modules.length,
    );
    const recompiledMd = recompiled.task.artifacts[0]?.content ?? "";
    expect(recompiledMd).toContain("ERP 测试环境联调沙箱搭建");
    expect(recompiledMd).toContain(domainIr.wbs_modules[0]?.title_zh ?? "");

    // 3D. Multi-industry template vocabulary check (`design_creative` & `consulting_retainer`)
    const designDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          raw_inquiry_text: "我们需要全套品牌 VI 视觉升级与包装系统设计，预算 9 万元，5 周完稿。",
          client_name: "沐光消费品",
          industry_template_kind: "design_creative",
          quoted_total_minor: 9_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    expect(designDraft.compilation?.industry_template_kind).toBe("design_creative");
    expect(designDraft.task.artifacts[0]?.content ?? "").not.toContain("Docker");

    const consultDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          raw_inquiry_text: "希望预约季度组织增长与渠道体系战略陪跑顾问，预算 15 万元，周期 12 周。",
          client_name: "星辰出海科技",
          industry_template_kind: "consulting_retainer",
          quoted_total_minor: 15_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    expect(consultDraft.compilation?.industry_template_kind).toBe(
      "consulting_retainer",
    );
  });

  it("Invariant 4: Good / Better / Best tiered CPQ + Add-ons with exact integer Hamilton milestone conservation, prefilled signer, and owner PLG referral slug", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "cpq_studio", "周顾问 · 智造方案席");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: owner.headers,
      body: {
        slug: "zhou-cpq-ref",
        public_title: "周顾问商务接洽席",
        status: "active",
      },
    });

    // Submit a guest inquiry via public link so signer name/org/contact are captured on the session
    const started = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/public-intake/zhou-cpq-ref/sessions",
        body: {
          guest_display_name: "韩梅",
          initial_message:
            "我是瀚海新材采购总监韩梅（直接拍板），需要定制供应链核价系统，预算 15 万左右，6 周交付。",
        },
      })
    ).body as PublicIntakeGuestTurnResponse;

    const submittedGuest = (
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/public-intake/zhou-cpq-ref/sessions/${encodeURIComponent(started.intake_session_id)}/submit`,
        headers: { "x-guest-token": started.guest_token ?? "" },
        body: {
          guest_display_name: "韩梅",
          guest_org: "瀚海新材料股份",
          contact_kind: "wechat",
          contact_value: "wx_hanhai_han88",
        },
      })
    ).body as PublicIntakeGuestSubmitResponse;
    expect(submittedGuest.submitted).toBe(true);

    const drafted = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          intake_session_id: started.intake_session_id,
          client_name: "韩梅 / 瀚海新材料股份",
          pricing_mode: "tiered_gbb",
          quoted_total_minor: 13_333_333,
          quoted_currency: "CNY",
          delivery_weeks: 6,
        },
      })
    ).body as DraftCommercialProposalResponse;

    const tiers: readonly CommercialProposalTierOption[] = [
      {
        tier_id: "tier_good",
        name: "先导标准版 (Good)",
        badge_label: "轻量验证",
        is_recommended: false,
        summary: "核心核价规则引擎 MVP",
        deliverables: ["基础规格检索", "单角色核价台"],
        exclusions: ["不含多组织 SSO"],
        quoted_total_minor: 8_000_000,
        delivery_weeks: 4,
        payment_splits_pct: [60, 40],
        max_free_revisions: 1,
        warranty_days: 14,
        handover_policy: "after_100pct_payment",
      },
      {
        tier_id: "tier_better",
        name: "企业推荐版 (Better)",
        badge_label: "主理人推荐",
        is_recommended: true,
        summary: "ERP 双向同步 + 阶梯核价 + 审计权限",
        deliverables: ["ERP 实时连接器", "多维阶梯核价工作台", "30 天投产护航"],
        exclusions: ["不含硬件服务器采购"],
        quoted_total_minor: 13_333_333,
        delivery_weeks: 6,
        payment_splits_pct: [33, 33, 34],
        max_free_revisions: 2,
        warranty_days: 30,
        handover_policy: "after_100pct_payment",
      },
      {
        tier_id: "tier_best",
        name: "集团旗舰版 (Best)",
        badge_label: "全源码尊享",
        is_recommended: false,
        summary: "多子公司私有化集群 + 驻场培训",
        deliverables: ["高可用私有部署", "多语种经销商门户", "90 天驻场支持"],
        exclusions: ["不含第三方云账单"],
        quoted_total_minor: 21_000_000,
        delivery_weeks: 9,
        payment_splits_pct: [50, 30, 20],
        max_free_revisions: 3,
        warranty_days: 90,
        handover_policy: "after_100pct_payment",
      },
    ];

    const addons: readonly CommercialProposalAddonOption[] = [
      {
        addon_id: "addon_sso",
        title: "企微 / 飞书组织架构 SSO 单点登录包",
        summary: "含部门级权限同步与审计日志",
        price_minor: 1_666_668,
        delta_delivery_weeks: 1,
        default_selected: false,
      },
      {
        addon_id: "addon_cleaning",
        title: "历史 5 年 ERP 规格表清洗导入包",
        summary: "结构化校验与去重入库",
        price_minor: 800_000,
        delta_delivery_weeks: 1,
        default_selected: false,
      },
    ];

    const recompileCpqRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/recompile-proposal`,
      headers: owner.headers,
      body: {
        pricing_mode: "tiered_gbb",
        tiers,
        addons,
        default_tier_id: "tier_better",
        quoted_currency: "CNY",
      },
    });
    expect(recompileCpqRes.status).toBe(200);

    const linkRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
      headers: owner.headers,
      body: { status: "active" },
    });
    expect([200, 201]).toContain(linkRes.status);
    const linkBody = linkRes.body as {
      readonly acceptance: OwnerTaskClientAcceptanceView;
    };
    const token = linkBody.acceptance.token;
    expect(linkBody.acceptance.deal_path).toBe(`/?deal=${token}`);

    // Anonymous Deal Room landing includes tiers, addons, prefilled_signer (masked hint), and owner_referral_slug
    const landing = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(landing.pricing_mode).toBe("tiered_gbb");
    expect(landing.tiers?.length).toBe(3);
    expect(landing.addons?.length).toBe(2);
    expect(landing.owner_referral_slug).toBe("zhou-cpq-ref");
    expect(landing.prefilled_signer?.signer_name).toBe("韩梅");
    expect(landing.prefilled_signer?.signer_org).toBe("瀚海新材料股份");
    expect(landing.prefilled_signer?.signer_contact_hint).toContain("*");
    expect(landing.prefilled_signer?.signer_contact_hint).not.toContain(
      "wx_hanhai_han88",
    );

    // Client selects `tier_better` (13_333_333) + `addon_sso` (1_666_668) -> exact odd total 15_000_001 minor!
    const expectedTotalMinor = 13_333_333 + 1_666_668;
    const signRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: landing.current_revision,
        expected_content_sha256: landing.current_content_sha256,
        signer_name: "韩梅",
        signer_org: "瀚海新材料股份",
        signer_contact: "wx_hanhai_han88",
        selected_tier_id: "tier_better",
        selected_addon_ids: ["addon_sso"],
        note: "选定企业推荐版并加购企微 SSO 单点登录包。",
      },
    });
    expect([200, 201]).toContain(signRes.status);
    const signed = signRes.body as SubmitClientAcceptanceDecisionResponse;
    expect(signed.acceptance_state).toBe("accepted_current");
    expect(signed.receipt.selected_tier_id).toBe("tier_better");
    expect(signed.receipt.selected_addon_ids).toEqual(["addon_sso"]);
    expect(signed.receipt.locked_total_minor).toBe(expectedTotalMinor);

    // Verify persisted milestones sum to the EXACT minor cent via Hamilton largest-remainder method!
    const afterLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(afterLanding.effective_contract_total_minor).toBe(expectedTotalMinor);
    const milestones = afterLanding.milestones ?? [];
    expect(milestones.length).toBe(3);
    const milestoneSum = milestones.reduce((acc, m) => acc + m.amount_minor, 0);
    expect(milestoneSum).toBe(expectedTotalMinor);

    // Anti-downgrade tampering: repeating `accept_scope` on the same locked revision with a cheaper tier must not overwrite locked total!
    const tamperRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: landing.current_revision,
        expected_content_sha256: landing.current_content_sha256,
        signer_name: "韩梅",
        signer_contact: "wx_hanhai_han88",
        selected_tier_id: "tier_good",
        selected_addon_ids: [],
      },
    });
    expect([400, 409]).toContain(tamperRes.status);
  });

  it("Invariant 5: Base-Contract Lock anti-overwrite, independent Scope Change Orders (Δ #CO-01 declined, #CO-02 accepted), and 409 FREE_REVISION_CAP_EXCEEDED circuit breaker", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "margin_guard", "陆主理 · 严选软件");

    // Set max_free_revisions = 1 rule
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: owner.headers,
      body: {
        category: "revision_cap",
        title: "免费微调上限 1 轮",
        clause_text: "签约后包含最多 1 轮免费结构微调，超额按增补单计费。",
        visibility: "client_contract_clause",
        enabled: true,
        effect: { max_free_revisions: 1, delivery_weeks: 5 },
      },
    });

    const drafted = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          raw_inquiry_text: "定制企业内部合同比对系统，预算 10 万元，5 周上线。",
          client_name: "方总 / 宏达法务",
          quoted_total_minor: 10_000_000,
          quoted_currency: "CNY",
          delivery_weeks: 5,
        },
      })
    ).body as DraftCommercialProposalResponse;

    const token = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;

    const initialLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;

    // Lock Base Contract v1 at ¥100,000 (10_000_000 minor)
    const lockRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: initialLanding.current_revision,
        expected_content_sha256: initialLanding.current_content_sha256,
        signer_name: "方正宇",
        signer_org: "宏达法务咨询",
        signer_contact: "wx_hongda_fang",
      },
    });
    expect([200, 201]).toContain(lockRes.status);

    // 5A. Accidental recompile without `force_supersede_base_contract` MUST fail with 409!
    const accidentalRecompile = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/recompile-proposal`,
      headers: owner.headers,
      body: {
        quoted_total_minor: 12_000_000,
        quoted_currency: "CNY",
      },
    });
    expect(accidentalRecompile.status).toBe(409);

    // 5B. Issue Change Order #CO-01 (+¥25,000) -> while awaiting & after client declines, v1 base contract remains 100% locked!
    const co1Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/change-orders`,
      headers: owner.headers,
      body: {
        reason_kind: "scope_addition",
        title: "新增多语种日文合同 OCR 解析模块",
        delta_amount_minor: 2_500_000,
        currency: "CNY",
        delta_delivery_weeks: 2,
        settlement_policy: "upfront_100pct",
      },
    });
    expect([200, 201]).toContain(co1Res.status);
    const co1 = (
      co1Res.body as { readonly change_order: CommercialChangeOrderView }
    ).change_order;
    expect(co1.change_order_code).toContain("CO-");

    const landingDuringCo1 = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(landingDuringCo1.acceptance_state).toBe("accepted_current");
    expect(landingDuringCo1.effective_contract_total_minor).toBe(10_000_000);

    const declineCo1Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/change-orders/${encodeURIComponent(co1.change_order_id)}/decision`,
      body: {
        decision: "decline_change_order",
        expected_content_sha256: co1.content_sha256,
        signer_name: "方正宇",
        signer_contact: "wx_hongda_fang",
        note: "日文 OCR 暂缓至二期，一期维持原主合同范围。",
      },
    });
    expect(declineCo1Res.status).toBe(200);
    const afterDecline = declineCo1Res.body as {
      readonly change_order: CommercialChangeOrderView;
      readonly effective_contract_total_minor: number | null;
    };
    expect(afterDecline.change_order.status).toBe("declined");
    expect(afterDecline.effective_contract_total_minor).toBe(10_000_000);

    // 5C. Issue Change Order #CO-02 (+¥30,000) & client signs acceptance -> effective contract total atomically becomes ¥130,000 & appends milestone!
    const co2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/change-orders`,
      headers: owner.headers,
      body: {
        reason_kind: "scope_addition",
        title: "增补电子签章回调归档接口",
        delta_amount_minor: 3_000_000,
        currency: "CNY",
        delta_delivery_weeks: 1,
        settlement_policy: "upfront_100pct",
      },
    });
    expect([200, 201]).toContain(co2Res.status);
    const co2 = (
      co2Res.body as { readonly change_order: CommercialChangeOrderView }
    ).change_order;

    const acceptCo2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/change-orders/${encodeURIComponent(co2.change_order_id)}/decision`,
      body: {
        decision: "accept_change_order",
        expected_content_sha256: co2.content_sha256,
        signer_name: "方正宇",
        signer_org: "宏达法务咨询",
        signer_contact: "wx_hongda_fang",
        note: "确认增补电子签章接口，按 3 万元增补执行。",
      },
    });
    expect(acceptCo2Res.status).toBe(200);
    const acceptedCo2Body = acceptCo2Res.body as {
      readonly change_order: CommercialChangeOrderView;
      readonly effective_contract_total_minor: number | null;
      readonly milestones: readonly CommercialDealMilestoneView[];
    };
    expect(acceptedCo2Body.change_order.status).toBe("accepted_locked");
    expect(acceptedCo2Body.change_order.receipt_code).toBeTruthy();
    expect(acceptedCo2Body.effective_contract_total_minor).toBe(13_000_000);
    expect(
      acceptedCo2Body.milestones.some(
        (m) => m.source_change_order_id === co2.change_order_id && m.amount_minor === 3_000_000,
      ),
    ).toBe(true);

    // 5D. Free revision cap circuit breaker (`max_free_revisions: 1`)
    const rev1Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "request_revision",
        expected_revision: initialLanding.current_revision,
        expected_content_sha256: initialLanding.current_content_sha256,
        signer_name: "方正宇",
        signer_contact: "wx_hongda_fang",
        note: "第 1 次微调：请补充保密协议附件名称。",
      },
    });
    expect([200, 201]).toContain(rev1Res.status);

    // 2nd free revision request exceeds `max_free_revisions: 1` -> strictly blocked with 409 FREE_REVISION_CAP_EXCEEDED!
    const rev2ExceededRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "request_revision",
        expected_revision: initialLanding.current_revision,
        expected_content_sha256: initialLanding.current_content_sha256,
        signer_name: "方正宇",
        signer_contact: "wx_hongda_fang",
        note: "第 2 次免费改稿请求：还想大改整个前端工作流布局。",
      },
    });
    expect(rev2ExceededRes.status).toBe(409);
    expect(JSON.stringify(rev2ExceededRes.body)).toContain(
      "FREE_REVISION_CAP_EXCEEDED",
    );
  });

  it("Invariant 6: HTTP 402 Conditional Escrow Vault, stage preview/payment verification gates, anti-replay payment_reference, and HO-... handover certificate", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "escrow_architect", "顾工 · 私有化交付室");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: owner.headers,
      body: {
        category: "payment_schedule",
        title: "两期收款（60% / 40%）",
        clause_text: "签约 60% 首付款，终验 40% 尾款。",
        visibility: "client_contract_clause",
        enabled: true,
        effect: { payment_splits_pct: [60, 40] },
      },
    });

    const drafted = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          raw_inquiry_text: "定制企业私有化知识库检索集群，预算 10 万元，4 周交付。",
          client_name: "唐总 / 鼎盛重工",
          quoted_total_minor: 10_000_000,
          quoted_currency: "CNY",
          delivery_weeks: 4,
        },
      })
    ).body as DraftCommercialProposalResponse;

    const token = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;

    const landing0 = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;

    // Sign base contract (¥100,000 -> M1: 6_000_000, M2: 4_000_000)
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: landing0.current_revision,
        expected_content_sha256: landing0.current_content_sha256,
        signer_name: "唐振海",
        signer_org: "鼎盛重工",
        signer_contact: "wx_dingsheng_tang",
      },
    });

    // Add and lock a +¥20,000 Change Order so 100% settlement requires ¥120,000 (12_000_000 minor)
    const co = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/change-orders`,
          headers: owner.headers,
          body: {
            title: "增补离线内网镜像打包服务",
            delta_amount_minor: 2_000_000,
            currency: "CNY",
            settlement_policy: "upfront_100pct",
          },
        })
      ).body as { readonly change_order: CommercialChangeOrderView }
    ).change_order;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/change-orders/${encodeURIComponent(co.change_order_id)}/decision`,
      body: {
        decision: "accept_change_order",
        expected_content_sha256: co.content_sha256,
        signer_name: "唐振海",
        signer_contact: "wx_dingsheng_tang",
      },
    });

    // Upload formal production source bundle to 402 Escrow Vault (`after_100pct_payment`)
    const secretDeliverableContent =
      "PRODUCTION_SOURCE_ARCHIVE::DOCKER_COMPOSE_AND_WEIGHTS_V1_FINAL";
    const uploadRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/escrow-assets`,
      headers: owner.headers,
      body: {
        filename: "dingsheng-rag-cluster-v1-prod.tar.gz",
        mime_type: "application/gzip",
        content_text: secretDeliverableContent,
        file_manifest_preview: [
          "deploy/docker-compose.intranet.yml",
          "services/rag-gateway/dist/server.js",
          "docs/OPERATIONS_RUNBOOK.md",
        ],
        unlock_policy: "after_100pct_payment",
      },
    });
    expect([200, 201]).toContain(uploadRes.status);
    const escrowAsset = (
      uploadRes.body as { readonly asset: CommercialEscrowAssetView }
    ).asset;
    expect(escrowAsset.is_unlocked).toBe(false);
    expect(escrowAsset.blob_sha256.length).toBe(64);

    // Protected escrow payload MUST NOT appear in workspace_artifacts or public landing!
    const taskViewRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}`,
      headers: owner.headers,
    });
    expect(JSON.stringify(taskViewRes.body)).not.toContain(
      secretDeliverableContent,
    );

    const landingLocked = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    expect(JSON.stringify(landingLocked)).not.toContain(secretDeliverableContent);
    expect(landingLocked.escrow_assets?.[0]?.is_unlocked).toBe(false);
    expect(landingLocked.escrow_assets?.[0]?.file_manifest_preview).toContain(
      "deploy/docker-compose.intranet.yml",
    );

    // Download attempt before full payment -> strictly HTTP 402!
    const dlBeforePay = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlBeforePay.status).toBe(402);

    const milestones = landingLocked.milestones ?? [];
    expect(milestones.length).toBe(3);
    const m1 = milestones[0];
    const m2 = milestones[1];
    const mCo = milestones[2];
    expect(m1 && m2 && mCo).toBeTruthy();
    const m1Id = m1?.milestone_id ?? "";
    const m2Id = m2?.milestone_id ?? "";
    const mCoId = mCo?.milestone_id ?? "";

    // Client cannot `accept_stage_delivery` before owner submits stage preview!
    const prematureStageAccept = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/milestones/${encodeURIComponent(m1Id)}/action`,
      body: {
        action: "accept_stage_delivery",
        actor_name: "唐振海",
      },
    });
    expect([400, 409]).toContain(prematureStageAccept.status);

    // Owner submits M1 preview -> Client accepts stage delivery & submits bank wire proof
    const ownerPreviewRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/milestones/${encodeURIComponent(m1Id)}`,
      headers: owner.headers,
      body: {
        delivery_status: "preview_submitted",
        preview_note_md: "M1 架构蓝图与内网接口沙箱已部署完毕，请核验。",
      },
    });
    expect(ownerPreviewRes.status).toBe(200);

    const clientAcceptM1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/milestones/${encodeURIComponent(m1Id)}/action`,
      body: {
        action: "accept_stage_delivery",
        actor_name: "唐振海",
      },
    });
    expect(clientAcceptM1.status).toBe(200);

    const clientProofM1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/milestones/${encodeURIComponent(m1Id)}/action`,
      body: {
        action: "submit_payment_proof",
        actor_name: "唐振海",
        payment_channel: "offline_bank_wire",
        payment_reference: "BANK-WIRE-20261211-001",
      },
    });
    expect(clientProofM1.status).toBe(200);

    // Unverified client payment proof MUST NOT unlock 402 escrow vault!
    const dlUnverified = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlUnverified.status).toBe(402);

    // Owner verifies M1 payment (¥60,000) -> partial payment still returns 402!
    const verifyM1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/milestones/${encodeURIComponent(m1Id)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_channel: "offline_bank_wire",
        payment_reference: "BANK-WIRE-20261211-001",
      },
    });
    expect(verifyM1.status).toBe(200);

    // Anti-replay: reusing M1's `payment_reference` on M2 MUST be rejected!
    const replayRefRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/milestones/${encodeURIComponent(m2Id)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_channel: "offline_bank_wire",
        payment_reference: "BANK-WIRE-20261211-001",
      },
    });
    expect([400, 409]).toContain(replayRefRes.status);

    // Owner verifies M2 (¥40,000 -> total ¥100,000 paid, but ¥20,000 Change Order remains unpaid!) -> STILL 402!
    const verifyM2 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/milestones/${encodeURIComponent(m2Id)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_channel: "offline_bank_wire",
        payment_reference: "BANK-WIRE-20261211-002",
      },
    });
    expect(verifyM2.status).toBe(200);

    const dlBeforeCoPaid = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlBeforeCoPaid.status).toBe(402);

    // Owner verifies Change Order milestone (¥20,000 -> 100% of ¥120,000 verified!) -> unlocks 200 + HO-... certificate!
    const verifyCo = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/milestones/${encodeURIComponent(mCoId)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_channel: "offline_bank_wire",
        payment_reference: "BANK-WIRE-20261211-003",
      },
    });
    expect(verifyCo.status).toBe(200);

    const dlUnlocked = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(token)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlUnlocked.status).toBe(200);
    const unlockedBody = dlUnlocked.body as {
      readonly asset: CommercialEscrowAssetView;
      readonly content_text?: string | null;
      readonly handover_certificate_code: string | null;
    };
    expect(unlockedBody.content_text).toBe(secretDeliverableContent);
    expect(unlockedBody.asset.is_unlocked).toBe(true);
    expect(unlockedBody.handover_certificate_code).toMatch(/^HO-/);
  });

  it("Invariant 7: Plaza verified commercial proof badge (sample-excluded, zero PII leak), consent-gated PII-scrubbed overflow lead routing, ISO/IEC 18004 QR code matrix validity, and V53 frontend contract scan", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "plaza_partner", "苏主理 · 认证AI工坊");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/intake-links",
      headers: owner.headers,
      body: {
        slug: "su-certified-desk",
        public_title: "苏主理企业 AI 交付席",
        availability_label: "本月余 1 席",
        response_sla_label: "2 小时内直复",
        service_menu: [
          {
            id: "svc_rag",
            title: "企业私有知识库定制",
            deliverable_summary: "私有化 RAG + 权限审计",
            timeline_label: "6 周",
            budget_band_label: "里程碑结算",
          },
        ],
        status: "active",
      },
    });

    // 7A. Sample inquiry (`is_sample: true`) MUST NOT inflate verified_locked_deals_count!
    const sampleEval = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "示例演练客户",
          inquiry_text: "示例演练：定制内部知识库，预算 15 万元，6 周上线。",
          is_sample: true,
        },
      })
    ).body as EvaluatePastedInquiryResponse;
    const sampleDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          intake_session_id: sampleEval.session.intake_session_id,
          quoted_total_minor: 15_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    const sampleToken = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(sampleDraft.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;
    const sampleLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(sampleToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(sampleToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: sampleLanding.current_revision,
        expected_content_sha256: sampleLanding.current_content_sha256,
        signer_name: "演练代表",
        signer_contact: "wx_sample_01",
      },
    });

    const profileBeforeRealDeal = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/profiles/${encodeURIComponent(owner.actor.handle)}`,
        headers: owner.headers,
      })
    ).body as { readonly verified_commercial_proof?: VerifiedCommercialProofView | null };
    expect(
      profileBeforeRealDeal.verified_commercial_proof?.verified_locked_deals_count ?? 0,
    ).toBe(0);

    // Now lock 1 real non-sample commercial deal (private client "钱董事长 / 隐秘军工材料", ¥280,000)
    const realDraft = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          raw_inquiry_text: "定制内部研发文档检索引擎，预算 28 万元，6 周上线。",
          client_name: "钱董事长 / 隐秘新材集团",
          quoted_total_minor: 28_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    const realToken = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(realDraft.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;
    const realLanding = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(realToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(realToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: realLanding.current_revision,
        expected_content_sha256: realLanding.current_content_sha256,
        signer_name: "钱董事长",
        signer_org: "隐秘新材集团",
        signer_contact: "wx_secret_qian99",
      },
    });

    // Publish a Plaza supply post and verify `author_commercial_proof` has verified_locked_deals_count === 1 & ZERO client PII/amount leak!
    const supplyPostRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: owner.headers,
      body: {
        title: "开放 Q2 企业私有 RAG 知识库定制席位",
        body: "支持内网私有部署与 ERP 权限打通。",
        post_category: "cooperation",
        screening: { enabled: true, criteria_summary: "起步预算 5 万" },
      },
    });
    expect(supplyPostRes.status).toBe(201);
    const feedRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed",
      headers: owner.headers,
    });
    expect(feedRes.status).toBe(200);
    const feedItems = (
      feedRes.body as {
        readonly items: readonly {
          readonly author: { readonly handle: string };
          readonly author_commercial_proof?: VerifiedCommercialProofView | null;
        }[];
      }
    ).items;
    const ownerPost = feedItems.find((p) => p.author.handle === owner.actor.handle);
    expect(ownerPost?.author_commercial_proof?.verified_locked_deals_count).toBe(1);
    expect(ownerPost?.author_commercial_proof?.certified_service_titles).toContain(
      "企业私有知识库定制",
    );
    const proofStr = JSON.stringify(ownerPost?.author_commercial_proof);
    expect(proofStr).not.toContain("钱董事长");
    expect(proofStr).not.toContain("隐秘新材");
    expect(proofStr).not.toContain("wx_secret_qian99");
    expect(proofStr).not.toContain("280000");

    // 7B. Overflow Lead Routing: requires client consent (400 without consent) and scrubs WeChat/phone/email/name PII!
    const overflowLeadEval = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "孙建国",
          guest_org: "海川跨境物流",
          guest_contact_value: "wx_haichuan_sun77",
          inquiry_text:
            "你好，我是海川跨境物流的孙建国，想做一套小程序清关查件工具，预算 3.5 万元，4 周上线。可以加我微信 wx_haichuan_sun77，或打手机 13812345678 / +1 (415) 555-2671，邮箱 sun.jg@haichuan-logistics.com。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;

    const noConsentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/overflow-leads",
      headers: owner.headers,
      body: {
        intake_session_id: overflowLeadEval.session.intake_session_id,
        budget_band_label: "¥3万–4万",
        timeline_label: "4 周交付",
        tech_stack_tags: ["微信小程序", "物流查询"],
        client_consent_confirmed: false,
      },
    });
    expect(noConsentRes.status).toBe(400);

    const withConsentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/overflow-leads",
      headers: owner.headers,
      body: {
        intake_session_id: overflowLeadEval.session.intake_session_id,
        budget_band_label: "¥3万–4万",
        timeline_label: "4 周交付",
        tech_stack_tags: ["微信小程序", "物流查询"],
        referral_fee_note: "成单后按首付款 10% 结算同行转介绍分润",
        client_consent_confirmed: true,
      },
    });
    expect([200, 201]).toContain(withConsentRes.status);
    const overflowPost = (
      withConsentRes.body as {
        readonly post: {
          readonly title: string;
          readonly body: string;
          readonly overflow_lead_meta?: {
            readonly budget_band_label: string;
            readonly referral_fee_note: string | null;
            readonly tech_stack_tags: readonly string[];
          } | null;
        };
      }
    ).post;
    expect(overflowPost.overflow_lead_meta?.budget_band_label).toBe("¥3万–4万");
    expect(overflowPost.overflow_lead_meta?.referral_fee_note).toContain("10%");
    const combinedPostText = `${overflowPost.title}\n${overflowPost.body}`;
    expect(combinedPostText).not.toContain("wx_haichuan_sun77");
    expect(combinedPostText).not.toContain("13812345678");
    expect(combinedPostText).not.toContain("555-2671");
    expect(combinedPostText).not.toContain("sun.jg@haichuan-logistics.com");
    expect(combinedPostText).not.toContain("孙建国");
    expect(combinedPostText).not.toContain("海川跨境物流");

    // 7C. ISO/IEC 18004 Real Scannable QR Matrix Verification (Version 2–16, 3x 7x7 Finder Patterns, Timing Pattern, Quiet Zone SVG)
    const repoRoot = path.resolve(import.meta.dirname, "..");
    const posterModuleUrl = pathToFileURL(
      path.join(
        repoRoot,
        "apps/web/src/client/components/CampSharePosterModal.tsx",
      ),
    ).href;
    const { encodeIso18004QrMatrix, buildQrSvgPathData } = (await import(
      posterModuleUrl
    )) as {
      readonly encodeIso18004QrMatrix: (rawPayload: string) => {
        readonly version: number;
        readonly ecLevel: "L" | "M";
        readonly maskPattern: 0;
        readonly size: number;
        readonly modules: readonly (readonly boolean[])[];
      };
      readonly buildQrSvgPathData: (
        qr: {
          readonly version: number;
          readonly size: number;
          readonly modules: readonly (readonly boolean[])[];
        },
        quietZoneModules?: number,
      ) => { readonly viewBoxSize: number; readonly pathD: string };
    };

    for (const samplePayload of [
      "/?intake=su-certified-desk",
      "/?deal=cacc_2defd076f9b1fd62c740c0e4e359c1e295a57fff6ea78cf4",
    ]) {
      const qr = encodeIso18004QrMatrix(samplePayload);
      expect(qr.version).toBeGreaterThanOrEqual(2);
      expect(qr.version).toBeLessThanOrEqual(16);
      expect(qr.size).toBe(17 + 4 * qr.version);
      expect(qr.modules.length).toBe(qr.size);

      // Verify 3 standard 7x7 ISO finder patterns (outer 7x7 black border, inner 5x5 white ring, center 3x3 black core)
      const assertFinderAt = (originR: number, originC: number): void => {
        for (let dr = 0; dr < 7; dr += 1) {
          for (let dc = 0; dc < 7; dc += 1) {
            const onOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const onInnerCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            const expectedDark = onOuter || onInnerCore;
            expect(qr.modules[originR + dr]?.[originC + dc]).toBe(expectedDark);
          }
        }
      };
      assertFinderAt(0, 0);
      assertFinderAt(0, qr.size - 7);
      assertFinderAt(qr.size - 7, 0);

      // Verify alternating timing patterns along row 6 and col 6 between finder separators
      for (let i = 8; i < qr.size - 8; i += 1) {
        expect(qr.modules[6]?.[i]).toBe(i % 2 === 0);
        expect(qr.modules[i]?.[6]).toBe(i % 2 === 0);
      }

      const svgQr = buildQrSvgPathData(qr, 4);
      expect(svgQr.viewBoxSize).toBe(qr.size + 8);
      expect(svgQr.pathD).toContain("M4 4h1v1h-1z");
    }

    // 7D. V53 Frontend Component Contract Verification
    const plazaSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/client/components/PlazaStage.tsx"),
      "utf8",
    );
    expect(plazaSrc).toContain('data-testid="plaza-verified-deal-badge"');
    expect(plazaSrc).toContain('data-testid="plaza-commercial-filter-bar"');
    expect(plazaSrc).toContain("overflow_lead_meta");

    const dealRoomSrc = fs.readFileSync(
      path.join(
        repoRoot,
        "apps/web/src/client/components/PublicClientAcceptanceView.tsx",
      ),
      "utf8",
    );
    expect(dealRoomSrc).toContain('data-testid="public-deal-tier-selector"');
    expect(dealRoomSrc).toContain('data-testid="public-deal-change-orders"');
    expect(dealRoomSrc).toContain('data-testid="public-deal-milestones"');
    expect(dealRoomSrc).toContain('data-testid="public-deal-escrow-vault"');

    const inspectorSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/client/components/InspectorDrawer.tsx"),
      "utf8",
    );
    expect(inspectorSrc).toContain("tiered_gbb");
    expect(inspectorSrc).toContain("triggerTaskWbsProbe");
    expect(inspectorSrc).toContain("createTaskChangeOrder");
    expect(inspectorSrc).toContain("uploadTaskEscrowAsset");

    const posterSrc = fs.readFileSync(
      path.join(
        repoRoot,
        "apps/web/src/client/components/CampSharePosterModal.tsx",
      ),
      "utf8",
    );
    expect(posterSrc).toContain("encodeIso18004QrMatrix");
    expect(posterSrc).toContain('data-testid="camp-share-poster-qr-svg"');
    expect(posterSrc).not.toContain("drawPassStampGrid");
  });

  it("Invariant 8: Codex V53 Adversarial Security & Accounting Regressions (All 10 Findings) + Full ISO/IEC 18004 QR Reed-Solomon Decode", async () => {
    const gateway = makeGateway();
    const owner = await registerHuman(gateway, "audit_hardened", "秦合伙人 · 投委会级风控");

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: owner.headers,
      body: {
        category: "min_price_floor",
        title: "内部起接底价 ¥50,000",
        clause_text: "低于 50000 元不立项",
        visibility: "internal_guardrail_only",
        enabled: true,
        effect: { min_price_minor: 5_000_000, currency: "CNY" },
      },
    });

    // (Finding 5 & 6) Enterprise buyer purchasing "广告推广数据分析系统" or bank purchasing "贷款办理流程自动化系统",
    // AND no-comma compound budget "项目预算18万+每月6000元运维" -> zero spam false-positive, extracts primary 180,000 (18_000_000 minor)!
    const adAnalyticsBuyer = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "林总监 / 品牌增长部",
          inquiry_text:
            "我们集团市场部需要采购定制一套多渠道广告推广数据分析系统，项目预算18万+每月6000元运维，期望 6 周上线。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;
    expect(adAnalyticsBuyer.session.status).toBe("matched");
    expect(adAnalyticsBuyer.scorecard.hard_disqualifier).toBeNull();
    expect(adAnalyticsBuyer.scorecard.original_budget_text).toContain("18万");
    expect(adAnalyticsBuyer.scorecard.original_budget_text).not.toBe("6000元");

    const bankLoanSystemBuyer = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "刘处长 / 城商行科技部",
          inquiry_text:
            "我行科技部计划立项委托开发一套企业贷款办理流程自动化系统，一期预算 32 万元，8 周交付验收。",
        },
      })
    ).body as EvaluatePastedInquiryResponse;
    expect(bankLoanSystemBuyer.session.status).toBe("matched");
    expect(bankLoanSystemBuyer.scorecard.hard_disqualifier).toBeNull();
    expect(bankLoanSystemBuyer.scorecard.fit_score ?? 0).toBeGreaterThanOrEqual(75);

    // (Finding 9) Two distinct clients (Alice vs Bob) submitting identical template inquiry text within 60s MUST NOT merge sessions!
    const identicalText =
      "您好，我们想定制一套内部知识库与核价系统，预算 12 万元，6 周内上线。";
    const aliceInq = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "Alice Chen",
          guest_contact_value: "wx_alice_01",
          inquiry_text: identicalText,
        },
      })
    ).body as EvaluatePastedInquiryResponse & { readonly deduplicated?: boolean };
    const bobInq = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/evaluate-inquiry",
        headers: owner.headers,
        body: {
          guest_display_name: "Bob Wang",
          guest_contact_value: "wx_bob_02",
          inquiry_text: identicalText,
        },
      })
    ).body as EvaluatePastedInquiryResponse & { readonly deduplicated?: boolean };
    expect(bobInq.deduplicated).not.toBe(true);
    expect(bobInq.session.intake_session_id).not.toBe(
      aliceInq.session.intake_session_id,
    );
    expect(bobInq.session.guest_display_name).toBe("Bob Wang");

    // (Finding 2) Synthetic CLI WBS narrative duplicating private floor / target_minor / total_estimated_person_days MUST be scrubbed!
    const runner = await pairOnlineRunner(gateway, owner.headers, "codex");
    const draftedWbs = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          intake_session_id: aliceInq.session.intake_session_id,
          quoted_total_minor: 12_000_000,
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    const wbsClaim = (
      (
        await gateway.dispatch({
          method: "POST",
          path: "/v1/runner/jobs/claim",
          headers: { "x-device-credential": runner.deviceToken },
          body: {},
        })
      ).body as { readonly job: RunnerBotJobView | null }
    ).job;
    expect(wbsClaim?.job_kind).toBe("commercial_wbs_probe");

    const fallbackIr = buildDeterministicCommercialDomainIR({
      payload: parseCommercialWbsProbePayload(wbsClaim?.prompt ?? null, identicalText),
      probeBundle: {
        assets: [],
        combined_stack_tags: ["TypeScript"],
        memory_scan: { pitfall_hits: [], stack_tags: [], floor_minor_hint: null },
        skipped_blocked_count: 0,
      },
    });
    const adversarialCliJson = JSON.stringify({
      schema: "botcamp.commercial_wbs_ir.v1",
      architecture_diagnosis: {
        summary_zh:
          "采用模块化微服务架构交付核价引擎。Our private minimum quote is 73500 yuan; target_minor: 9800000; total_estimated_person_days: 27.",
        proven_accelerators_zh: ["核价规则引擎底座"],
      },
      wbs_modules: [
        {
          module_id: "wbs_01",
          milestone_index: 1,
          title_zh: "核心架构与数据模型",
          deliverable_zh: "数据库 Schema 与权限设计。Our private minimum quote is 73500 yuan.",
          acceptance_std_zh: "评审签字确认",
          estimated_days: 6,
          build_mode: "accelerator_adapt",
        },
        {
          module_id: "wbs_02",
          milestone_index: 2,
          title_zh: "核价业务工作台实现",
          deliverable_zh: "前端核价界面与 ERP 同步接口",
          acceptance_std_zh: "联调验收全绿",
          estimated_days: 10,
          build_mode: "net_new_custom",
        },
      ],
      technical_risks_and_boundaries: [],
      recommended_delivery_weeks: 5,
    });
    const normalizedAdv = normalizeCommercialProposalDomainIR({
      rawCliText: adversarialCliJson,
      fallbackIr,
      maxMilestoneIndex: 3,
      currency: "CNY",
    });
    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${encodeURIComponent(wbsClaim?.job_id ?? "")}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": wbsClaim?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: wbsClaim?.lease_epoch,
        assistant_text: "探针完成",
        artifacts: [],
        wbs_probe_receipt: normalizedAdv.domainIr,
      },
    });
    const wbsToken = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(draftedWbs.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;
    const wbsPub = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(wbsToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    const wbsPubStr = JSON.stringify(wbsPub);
    expect(wbsPubStr).not.toContain("private minimum quote");
    expect(wbsPubStr).not.toContain("73500");
    expect(wbsPubStr).not.toContain("target_minor");
    expect(wbsPubStr).not.toContain("total_estimated_person_days");

    // (Finding 3) Payment-reference rename & cross-contract replay MUST fail with 409!
    const wbsSign = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(wbsToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: wbsPub.current_revision,
        expected_content_sha256: wbsPub.current_content_sha256,
        signer_name: "Alice Chen",
        signer_contact: "wx_alice_01",
      },
    });
    expect([200, 201]).toContain(wbsSign.status);
    const lockedWbsPub = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(wbsToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    const msA1 = lockedWbsPub.milestones?.[0]?.milestone_id ?? "";
    const msA2 = lockedWbsPub.milestones?.[1]?.milestone_id ?? "";

    const creditA1 = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(draftedWbs.task_id)}/milestones/${encodeURIComponent(msA1)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_channel: "offline_bank_wire",
        payment_reference: "ONE-WIRE-UNIQUE-01",
      },
    });
    expect(creditA1.status).toBe(200);

    // Renaming an already-verified milestone's `payment_reference` MUST fail with 409!
    const renameVerifiedRef = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(draftedWbs.task_id)}/milestones/${encodeURIComponent(msA1)}`,
      headers: owner.headers,
      body: {
        payment_reference: "RENAMED-WIRE-BYPASS",
      },
    });
    expect(renameVerifiedRef.status).toBe(409);

    // Reusing `ONE-WIRE-UNIQUE-01` on M2 OR on a completely separate contract of the same owner MUST fail with 409!
    const replaySameTask = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(draftedWbs.task_id)}/milestones/${encodeURIComponent(msA2)}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_reference: "ONE-WIRE-UNIQUE-01",
      },
    });
    expect(replaySameTask.status).toBe(409);

    const secondContract = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: owner.headers,
        body: {
          intake_session_id: bobInq.session.intake_session_id,
          quoted_total_minor: 9_007_199_254_740_978, // (Finding 10) Near MAX_SAFE_INTEGER total!
          quoted_currency: "CNY",
        },
      })
    ).body as DraftCommercialProposalResponse;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(secondContract.task_id)}/recompile-proposal`,
      headers: owner.headers,
      body: {
        quoted_total_minor: 9_007_199_254_740_978,
        payment_splits_pct_override: [33, 33, 34],
      },
    });
    const secondToken = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(secondContract.task_id)}/client-acceptance`,
          headers: owner.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;
    const secondLanding0 = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(secondToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(secondToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: secondLanding0.current_revision,
        expected_content_sha256: secondLanding0.current_content_sha256,
        signer_name: "Bob Wang",
        signer_contact: "wx_bob_02",
      },
    });
    const secondLocked = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(secondToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;

    // (Finding 10) Verify BigInt Hamilton conservation for 9007199254740978 with [33, 33, 34]: exact 1-cent sum!
    const largeMilestones = secondLocked.milestones ?? [];
    expect(largeMilestones.length).toBe(3);
    const largeSumBig = largeMilestones.reduce(
      (acc, m) => acc + BigInt(m.amount_minor),
      0n,
    );
    expect(largeSumBig).toBe(9_007_199_254_740_978n);

    // Cross-contract replay of `ONE-WIRE-UNIQUE-01` on second contract MUST fail with 409!
    const replaySecondContract = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(secondContract.task_id)}/milestones/${encodeURIComponent(largeMilestones[0]?.milestone_id ?? "")}`,
      headers: owner.headers,
      body: {
        mark_paid_verified: true,
        payment_reference: "ONE-WIRE-UNIQUE-01",
      },
    });
    expect(replaySecondContract.status).toBe(409);

    // (Finding 4) Free-text overflow routing MUST scrub full personal names, street addresses, Telegram, and QQ!
    const freeOverflowRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/overflow-leads",
      headers: owner.headers,
      body: {
        raw_requirement_summary:
          "你好，我是王建明（My name is John Smith），办公地址在上海市浦东新区世纪大道100号环球金融中心，742 Evergreen Terrace Street, Suite 200。想做跨境ERP系统，请联系 Telegram: johnsmith88 或 QQ: 87654321。",
        budget_band_label: "¥10万–15万",
        timeline_label: "6 周",
        client_consent_confirmed: true,
      },
    });
    expect([200, 201]).toContain(freeOverflowRes.status);
    const freeOverflowPost = (
      freeOverflowRes.body as {
        readonly post: { readonly title: string; readonly body: string };
      }
    ).post;
    const freeOverflowCombined = `${freeOverflowPost.title}\n${freeOverflowPost.body}`;
    expect(freeOverflowCombined).not.toContain("王建明");
    expect(freeOverflowCombined).not.toContain("John Smith");
    expect(freeOverflowCombined).not.toContain("世纪大道100号");
    expect(freeOverflowCombined).not.toContain("742 Evergreen Terrace");
    expect(freeOverflowCombined).not.toContain("johnsmith88");
    expect(freeOverflowCombined).not.toContain("87654321");

    // (Finding 1, 7 & 8) Static & behavioral guards for WBS CLI filesystem boundary, unsigned escrow CPQ visibility, and honest Plaza proof copy
    const repoRoot = path.resolve(import.meta.dirname, "..");
    const workerSrc = fs.readFileSync(
      path.join(repoRoot, "apps/runner/src/bot-job-worker.ts"),
      "utf8",
    );
    expect(workerSrc).toContain("wbsProbeOsFilesystemSandboxEnforced");
    expect(workerSrc).toContain("canSafelySpawnWbsCli");

    const dealViewSrc = fs.readFileSync(
      path.join(
        repoRoot,
        "apps/web/src/client/components/PublicClientAcceptanceView.tsx",
      ),
      "utf8",
    );
    // `hasLockedBaseContract` must NOT treat `escrow_assets.length > 0` as locked!
    const hasLockedMatch = /const hasLockedBaseContract = Boolean\(([\s\S]*?)\);/.exec(
      dealViewSrc,
    );
    expect(hasLockedMatch?.[1] ?? "").not.toContain("escrow_assets");

    const plazaSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/client/components/PlazaStage.tsx"),
      "utf8",
    );
    expect(plazaSrc).not.toContain("平台真实履约锁单");
    expect(plazaSrc).toContain("已存证签批");

    // Full ISO/IEC 18004 QR Symbol Decoder (reconstructs bitmap from exported SVG path, checks GF(256) Reed-Solomon syndromes === 0, and decodes UTF-8 payload!)
    const posterModuleUrl = pathToFileURL(
      path.join(
        repoRoot,
        "apps/web/src/client/components/CampSharePosterModal.tsx",
      ),
    ).href;
    const { encodeIso18004QrMatrix, buildQrSvgPathData } = (await import(
      posterModuleUrl
    )) as {
      readonly encodeIso18004QrMatrix: (rawPayload: string) => {
        readonly version: number;
        readonly ecLevel: "L" | "M";
        readonly maskPattern: 0;
        readonly size: number;
        readonly modules: readonly (readonly boolean[])[];
      };
      readonly buildQrSvgPathData: (
        qr: {
          readonly version: number;
          readonly size: number;
          readonly modules: readonly (readonly boolean[])[];
        },
        quietZoneModules?: number,
      ) => { readonly viewBoxSize: number; readonly pathD: string };
    };

    const gfExp = new Uint8Array(512);
    const gfLog = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      gfExp[i] = x;
      gfLog[x] = i;
      x <<= 1;
      if ((x & 0x100) !== 0) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) {
      gfExp[i] = gfExp[i - 255] ?? 0;
    }
    const gfMul = (a: number, b: number): number =>
      a === 0 || b === 0 ? 0 : (gfExp[(gfLog[a] ?? 0) + (gfLog[b] ?? 0)] ?? 0);

    const alignmentCentersByVer: Readonly<Record<number, readonly number[]>> = {
      2: [6, 18],
      3: [6, 22],
      4: [6, 26],
      5: [6, 30],
      6: [6, 34],
    };
    const vSpecs: Readonly<
      Record<
        string,
        {
          readonly totalData: number;
          readonly ecPerBlock: number;
          readonly g1Blocks: number;
          readonly g1Data: number;
        }
      >
    > = {
      "2:M": { totalData: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28 },
      "3:M": { totalData: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44 },
      "4:M": { totalData: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32 },
      "5:M": { totalData: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43 },
      "6:M": { totalData: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27 },
    };

    for (const expectedUrl of [
      "/?intake=lin-v53-desk",
      "/?deal=cacc_2defd076f9b1fd62c740c0e4e359c1e295a57fff6ea78cf4",
    ]) {
      const qr = encodeIso18004QrMatrix(expectedUrl);
      const svg = buildQrSvgPathData(qr, 4);

      // 1) Reconstruct 2D bitmap solely from exported SVG `<path d="...">`
      const bmp: boolean[][] = Array.from({ length: qr.size }, () =>
        Array.from({ length: qr.size }, () => false),
      );
      for (const m of svg.pathD.matchAll(/M(\d+)\s+(\d+)h1v1h-1z/g)) {
        const col = Number.parseInt(m[1] ?? "0", 10) - 4;
        const row = Number.parseInt(m[2] ?? "0", 10) - 4;
        const bmpRow = bmp[row];
        if (bmpRow && col >= 0 && col < qr.size) {
          bmpRow[col] = true;
        }
      }

      // 2) Mark ISO function modules to extract raw zigzag bitstream
      const fnMask: boolean[][] = Array.from({ length: qr.size }, () =>
        Array.from({ length: qr.size }, () => false),
      );
      const markFn = (r: number, c: number): void => {
        const row = fnMask[r];
        if (row && c >= 0 && c < qr.size) row[c] = true;
      };
      for (const [tr, lc] of [
        [0, 0],
        [0, qr.size - 7],
        [qr.size - 7, 0],
      ] as const) {
        for (let dr = -1; dr <= 7; dr += 1) {
          for (let dc = -1; dc <= 7; dc += 1) {
            markFn(tr + dr, lc + dc);
          }
        }
      }
      const centers = alignmentCentersByVer[qr.version] ?? [];
      for (const cy of centers) {
        for (const cx of centers) {
          if (
            (cy === 6 && cx === 6) ||
            (cy === 6 && cx === qr.size - 7) ||
            (cy === qr.size - 7 && cx === 6)
          ) {
            continue;
          }
          for (let dy = -2; dy <= 2; dy += 1) {
            for (let dx = -2; dx <= 2; dx += 1) {
              markFn(cy + dy, cx + dx);
            }
          }
        }
      }
      for (let i = 8; i <= qr.size - 9; i += 1) {
        markFn(6, i);
        markFn(i, 6);
      }
      markFn(qr.size - 8, 8);
      for (let i = 0; i <= 8; i += 1) {
        if (i !== 6) {
          markFn(i, 8);
          markFn(8, i);
        }
      }
      for (let i = 0; i <= 7; i += 1) {
        markFn(8, qr.size - 1 - i);
      }
      for (let i = 8; i <= 14; i += 1) {
        markFn(qr.size - 15 + i, 8);
      }

      // 3) Scan zigzag & unmask Mask 0 ((row + col) % 2 === 0)
      const rawBits: number[] = [];
      let upward = true;
      for (let right = qr.size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (let step = 0; step < qr.size; step += 1) {
          const row = upward ? qr.size - 1 - step : step;
          for (let off = 0; off < 2; off += 1) {
            const col = right - off;
            if (fnMask[row]?.[col]) continue;
            let dark = bmp[row]?.[col] ?? false;
            if ((row + col) % 2 === 0) dark = !dark;
            rawBits.push(dark ? 1 : 0);
          }
        }
        upward = !upward;
      }

      const spec = vSpecs[`${String(qr.version)}:${qr.ecLevel}`];
      expect(spec).toBeTruthy();
      const totalCodewords =
        (spec?.totalData ?? 0) + (spec?.g1Blocks ?? 0) * (spec?.ecPerBlock ?? 0);
      const codewords = new Uint8Array(totalCodewords);
      for (let i = 0; i < totalCodewords; i += 1) {
        let byteVal = 0;
        for (let b = 0; b < 8; b += 1) {
          byteVal = (byteVal << 1) | (rawBits[i * 8 + b] ?? 0);
        }
        codewords[i] = byteVal;
      }

      // 4) De-interleave blocks & verify all Reed-Solomon syndromes S_0..S_{ec-1} === 0 in GF(256)!
      const numBlocks = spec?.g1Blocks ?? 1;
      const dataPerBlock = spec?.g1Data ?? 0;
      const ecPerBlock = spec?.ecPerBlock ?? 0;
      const dataStream: number[] = [];
      for (let blk = 0; blk < numBlocks; blk += 1) {
        const poly: number[] = [];
        for (let c = 0; c < dataPerBlock; c += 1) {
          const val = codewords[c * numBlocks + blk] ?? 0;
          poly.push(val);
          dataStream.push(val);
        }
        for (let e = 0; e < ecPerBlock; e += 1) {
          poly.push(codewords[(spec?.totalData ?? 0) + e * numBlocks + blk] ?? 0);
        }
        for (let sIdx = 0; sIdx < ecPerBlock; sIdx += 1) {
          let syndrome = 0;
          const root = gfExp[sIdx] ?? 1;
          for (const coeff of poly) {
            syndrome = gfMul(syndrome, root) ^ coeff;
          }
          expect(syndrome).toBe(0);
        }
      }

      // 5) Decode ISO Byte-mode (0b0100) bitstream -> exact UTF-8 payload!
      const dataBits: number[] = [];
      for (const b of dataStream) {
        for (let k = 7; k >= 0; k -= 1) {
          dataBits.push((b >>> k) & 1);
        }
      }
      const readBits = (offset: number, len: number): number => {
        let v = 0;
        for (let i = 0; i < len; i += 1) {
          v = (v << 1) | (dataBits[offset + i] ?? 0);
        }
        return v;
      };
      expect(readBits(0, 4)).toBe(0b0100);
      const byteLen = readBits(4, 8);
      const outBytes = new Uint8Array(byteLen);
      for (let i = 0; i < byteLen; i += 1) {
        outBytes[i] = readBits(12 + i * 8, 8);
      }
      const decodedUrl = new TextDecoder().decode(outBytes);
      expect(decodedUrl).toBe(expectedUrl);
    }
  });
});
