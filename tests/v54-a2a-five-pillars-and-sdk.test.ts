import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type {
  A2AAgentCard,
  A2ACallerChargeAuthView,
  A2ADagRunView,
  A2AEscrowChallengeView,
  A2AHandoffProposalView,
  A2AMilestoneEvidenceView,
  A2ANegotiationSessionView,
  A2ASettlementReceiptView,
  A2ATraceSpanView,
  CommercialEscrowAssetView,
  IssueA2APassportResponse,
} from "../packages/contracts/src/index.js";
import {
  BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS,
  LocalReverseMcpBridge,
} from "../apps/runner/src/a2a-mcp-bridge.js";
import {
  BotCampA2AClient,
  runA2ASelfTest,
  verifyA2AWebhookSignature,
} from "../examples/sdk-ts/a2a-client.js";
import { DEFAULT_MAX_DELEGATION_DEPTH } from "../services/api/src/bc-governance-shares.js";
import {
  BotCampApiGateway,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import type {
  DraftCommercialProposalResponse,
  OwnerTaskClientAcceptanceView,
  PublicClientAcceptanceLandingView,
} from "../services/api/src/platform-store.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

describe("V54 Five-Pillar Open A2A Architecture & Dual-Language SDK Acceptance", () => {
  const activeGateways: BotCampApiGateway[] = [];
  const WEBHOOK_SECRET = "whsec_v54_five_pillar_settlement_secret";

  function makeGateway(): BotCampApiGateway {
    const gw = new BotCampApiGateway({
      deploymentMode: "saas",
      autoSeedPlatform: true,
      cleanWorkspaceBootstrap: true,
      allowDevImpersonation: false,
      billingWebhookSecret: WEBHOOK_SECRET,
    });
    activeGateways.push(gw);
    return gw;
  }

  function makeGatewayFetch(gateway: BotCampApiGateway): typeof fetch {
    const fetchAdapter: typeof fetch = async (input, init) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsed = new URL(rawUrl);
      const method = (init?.method ?? "GET").toUpperCase();
      const headersRecord: Record<string, string> = {
        host: parsed.host,
      };
      if (init?.headers) {
        const h = new Headers(init.headers);
        h.forEach((value, key) => {
          headersRecord[key.toLowerCase()] = value;
        });
      }
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof Uint8Array
            ? Buffer.from(init.body).toString("utf8")
            : "";

      const out = await gateway.handleRawHttpRequest({
        method,
        url: `${parsed.pathname}${parsed.search}`,
        headers: headersRecord,
        rawBody,
        remoteAddress: "127.0.0.1",
      });

      const resHeaders = new Headers();
      if (out.headers) {
        for (const [k, v] of Object.entries(out.headers)) {
          resHeaders.set(k, v);
        }
      }
      if (Buffer.isBuffer(out.body) || out.body instanceof Uint8Array) {
        resHeaders.set(
          "content-type",
          out.contentType ?? "application/octet-stream",
        );
        return new Response(Buffer.from(out.body), {
          status: out.status,
          headers: resHeaders,
        });
      }
      if (out.contentType && typeof out.body === "string") {
        resHeaders.set("content-type", out.contentType);
        return new Response(out.body, {
          status: out.status,
          headers: resHeaders,
        });
      }
      resHeaders.set("content-type", "application/json; charset=utf-8");
      return new Response(JSON.stringify(out.body ?? null), {
        status: out.status,
        headers: resHeaders,
      });
    };
    return fetchAdapter;
  }

  async function registerHuman(
    gateway: BotCampApiGateway,
    handle: string,
    displayName: string,
  ): Promise<{
    readonly actor: PublicActorView;
    readonly token: string;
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
      token: body.session_token,
      headers: { authorization: `Bearer ${body.session_token}` },
    };
  }

  async function createBot(
    gateway: BotCampApiGateway,
    ownerHeaders: Readonly<Record<string, string>>,
    input: {
      readonly handle: string;
      readonly display_name: string;
      readonly bot_engine?: "local_oar" | "builtin_guide";
      readonly oar_runtime_family?: string;
      readonly bio?: string;
      readonly role_title?: string;
    },
  ): Promise<PublicActorView> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: ownerHeaders,
      body: {
        handle: input.handle,
        display_name: input.display_name,
        bot_engine: input.bot_engine ?? "local_oar",
        oar_runtime_family: input.oar_runtime_family ?? "codex",
        bio: input.bio ?? `${input.display_name} 专业协作助手`,
        role_title: input.role_title ?? "专席协作顾问",
      },
    });
    expect([200, 201]).toContain(res.status);
    const body = res.body as { readonly bot: PublicActorView };
    return body.bot;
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
      body: { device_label: "V54 A2A Studio Mac Runner" },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;

    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: {
        short_code: intent.short_code,
        device_label: "V54 A2A Studio Mac Runner",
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
  });

  it("Pillar 1: Bilateral Cross-Principal Delegate ↔ Gatekeeper autonomous negotiation, asymmetric reserve-price firewall, simultaneous Dual-Owner Conclusion Cards, and 1-click commercial proposal drafting", async () => {
    const gateway = makeGateway();
    const seller = await registerHuman(
      gateway,
      "seller_studio_host",
      "陆工 · 架构交付工坊",
    );
    const buyer = await registerHuman(
      gateway,
      "buyer_venture_founder",
      "苏总 · 远航科技",
    );

    const gatekeeperBot = await createBot(gateway, seller.headers, {
      handle: "lu_gatekeeper_bot",
      display_name: "陆工守门助手",
      role_title: "商务接待与范围核验",
    });
    const delegateBot = await createBot(gateway, buyer.headers, {
      handle: "su_delegate_bot",
      display_name: "苏总采购代表助手",
      role_title: "买方技术询盘代理",
    });

    // Configure seller's strictly private internal_guardrail_only pricing floor (¥85,000 = 8_500_000 minor) + private rule phrase
    const ruleRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/commercial/rules",
      headers: seller.headers,
      body: {
        category: "min_price_floor",
        title: "私有化底座内部红线底价",
        clause_text: "内部铁律底牌：8.5万以下绝不接单SECRET_SELLER_FLOOR_85K",
        visibility: "internal_guardrail_only",
        enabled: true,
        effect: {
          min_price_minor: 8_500_000,
          currency: "CNY",
        },
      },
    });
    expect([200, 201]).toContain(ruleRes.status);

    // 1A. Buyer dispatches Delegate Bot to negotiate with Seller's Gatekeeper Bot within compatible budget band
    const startRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/negotiations",
      headers: buyer.headers,
      body: {
        delegate_bot_handle: delegateBot.handle,
        target_host_handle: seller.actor.handle,
        target_bot_handle: gatekeeperBot.handle,
        topic_title: "企业多租户 RAG 网关与私有化部署采购洽谈",
        public_brief:
          "我们需要在 5 周内交付一套私有化 RAG 检索与权限审计网关，含部署手册与联调验收。",
        public_scope_items: [
          "多租户检索网关服务",
          "RBAC 权限审计账本",
          "Docker 内网离线部署包",
        ],
        public_initial_budget: {
          amount_minor: 9_600_000,
          currency: "CNY",
        },
        private_max_budget_ceiling: {
          amount_minor: 13_800_000,
          currency: "CNY",
        },
        private_non_disclosable_notes:
          "董事会秘密最高授信上限13.8万SECRET_BUYER_CEILING_138K绝不可透露",
        target_delivery_days: 35,
        max_turns: 4,
        auto_run_to_conclusion: true,
      },
    });
    expect(startRes.status).toBe(201);
    const buyerSession = (
      startRes.body as { readonly session: A2ANegotiationSessionView }
    ).session;
    expect(buyerSession.schema).toBe("botcamp.a2a_negotiation_session.v1");
    expect(buyerSession.reserve_firewall_active).toBe(true);
    expect(buyerSession.turns_used).toBeGreaterThanOrEqual(2);
    expect(buyerSession.turns_used).toBeLessThanOrEqual(4);
    expect(buyerSession.state).toBe("awaiting_owners");
    expect(buyerSession.terminal_outcome).toBe("matched");

    // Fetch Seller's view of the exact same negotiation session
    const sellerGetRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/negotiations/${encodeURIComponent(buyerSession.session_id)}`,
      headers: seller.headers,
    });
    expect(sellerGetRes.status).toBe(200);
    const sellerSession = (
      sellerGetRes.body as { readonly session: A2ANegotiationSessionView }
    ).session;

    // Asymmetric Reserve Firewall Proof:
    // Seller view MUST NOT contain buyer's private ceiling (138,000 / 13800000) or secret note!
    const rawSellerView = JSON.stringify(sellerSession);
    expect(rawSellerView).not.toContain("SECRET_BUYER_CEILING_138K");
    expect(rawSellerView).not.toContain("13800000");
    expect(rawSellerView).not.toContain("138,000");
    expect(rawSellerView).not.toContain("13.8万");

    // Buyer view MUST NOT contain seller's private floor (85,000 / 8500000) or host_only rule!
    const rawBuyerView = JSON.stringify(buyerSession);
    expect(rawBuyerView).not.toContain("SECRET_SELLER_FLOOR_85K");
    expect(rawBuyerView).not.toContain("8500000");
    expect(rawBuyerView).not.toContain("85,000");
    expect(rawBuyerView).not.toContain("8.5万");
    expect(rawBuyerView).not.toContain("host_only_pricing_intel");

    // Simultaneous Dual-Owner Conclusion Cards with cryptographic shared_terms_sha256 parity
    expect(buyerSession.my_conclusion_card).not.toBeNull();
    expect(sellerSession.my_conclusion_card).not.toBeNull();
    expect(buyerSession.my_conclusion_card?.side).toBe("delegate");
    expect(sellerSession.my_conclusion_card?.side).toBe("gatekeeper");
    expect(buyerSession.my_conclusion_card?.shared_terms_sha256).toBe(
      sellerSession.my_conclusion_card?.shared_terms_sha256,
    );

    // Unrelated 3rd party cannot read private bilateral negotiation
    const outsider = await registerHuman(gateway, "outsider_spy", "无关访客");
    const spyRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/negotiations/${encodeURIComponent(buyerSession.session_id)}`,
      headers: outsider.headers,
    });
    expect([403, 404]).toContain(spyRes.status);

    // Both owners accept their Conclusion Cards; Seller triggers 1-click commercial proposal drafting!
    const buyerAcceptRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/a2a/negotiations/${encodeURIComponent(buyerSession.session_id)}/decision`,
      headers: buyer.headers,
      body: {
        decision: "accept",
        note: "买方确认范围与预算区间，同意推进签约。",
      },
    });
    expect(buyerAcceptRes.status).toBe(200);

    const sellerAcceptRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/a2a/negotiations/${encodeURIComponent(buyerSession.session_id)}/decision`,
      headers: seller.headers,
      body: {
        decision: "accept",
        note: "卖方确认排期，立即生成正式报价契约草稿。",
        auto_draft_deal_proposal: true,
      },
    });
    expect(sellerAcceptRes.status).toBe(200);
    const sellerDecided = sellerAcceptRes.body as {
      readonly session: A2ANegotiationSessionView;
      readonly drafted_proposal: unknown;
    };
    expect(sellerDecided.session.state).toBe("closed");
    expect(sellerDecided.session.my_conclusion_card?.decision).toBe("accepted");
    expect(
      sellerDecided.session.my_conclusion_card?.linked_deal_task_id,
    ).toBeTruthy();

    // Verify linked commercial proposal task exists in Seller's workspace
    const linkedTaskId =
      sellerDecided.session.my_conclusion_card?.linked_deal_task_id ?? "";
    const linkedTaskRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(linkedTaskId)}`,
      headers: seller.headers,
    });
    expect(linkedTaskRes.status).toBe(200);

    // 1B. Mismatched low-budget negotiation terminates boundedly without leaking Seller's ¥85,000 floor
    const lowStartRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/negotiations",
      headers: buyer.headers,
      body: {
        delegate_bot_handle: delegateBot.handle,
        target_host_handle: seller.actor.handle,
        target_bot_handle: gatekeeperBot.handle,
        topic_title: "超低预算试探询盘",
        public_brief: "想做整套企业私有云定制，只有两万预算。",
        public_initial_budget: {
          amount_minor: 2_000_000,
          currency: "CNY",
        },
        private_max_budget_ceiling: {
          amount_minor: 2_500_000,
          currency: "CNY",
        },
        max_turns: 3,
      },
    });
    expect(lowStartRes.status).toBe(201);
    const lowSession = (
      lowStartRes.body as { readonly session: A2ANegotiationSessionView }
    ).session;
    expect(lowSession.turns_used).toBeLessThanOrEqual(3);
    expect(["mismatched", "escalate_to_human"]).toContain(
      lowSession.terminal_outcome,
    );
    const rawLowBuyer = JSON.stringify(lowSession);
    expect(rawLowBuyer).not.toContain("SECRET_SELLER_FLOOR_85K");
    expect(rawLowBuyer).not.toContain("8500000");
    expect(rawLowBuyer).not.toContain("8.5万");
  });

  it("Pillar 2 & Step G3-10: Standard Agent Card discovery, Open A2A JSON-RPC 2.0 / SSE / SSRF webhook guard, OpenAPI 3.1 contract, and TypeScript + Python SDK parity", async () => {
    const gateway = makeGateway();
    const gatewayFetch = makeGatewayFetch(gateway);

    // 2A. Well-known Agent Card parity (`/.well-known/agent.json` & `/.well-known/agent-card.json`)
    const wellKnown1 = await gateway.dispatch({
      method: "GET",
      path: "/.well-known/agent.json",
    });
    const wellKnown2 = await gateway.dispatch({
      method: "GET",
      path: "/.well-known/agent-card.json",
    });
    expect(wellKnown1.status).toBe(200);
    expect(wellKnown2.status).toBe(200);
    const gwCard1 = wellKnown1.body as A2AAgentCard;
    const gwCard2 = wellKnown2.body as A2AAgentCard;
    expect(gwCard1.protocolVersion).toBe("0.2.5");
    expect(gwCard1.cardSha256).toBe(gwCard2.cardSha256);
    expect(gwCard1.capabilities.streaming).toBe(true);
    expect(gwCard1.capabilities.pushNotifications).toBe(true);
    expect(gwCard1.capabilities.bilateralNegotiation).toBe(true);
    expect(gwCard1.capabilities.reverseMcpTools).toBe(true);
    expect(gwCard1.capabilities.multiHopDag).toBe(true);

    // 2B. Full end-to-end TypeScript SDK self-test (`examples/sdk-ts/a2a-client.ts`) against live Gateway
    const selfTestSummary = await runA2ASelfTest("http://127.0.0.1:8787", {
      fetchImpl: gatewayFetch,
    });
    expect(selfTestSummary.ok).toBe(true);
    expect(selfTestSummary.multiTurnContinued).toBe(true);
    expect(selfTestSummary.sseEventCount).toBeGreaterThanOrEqual(1);
    expect(selfTestSummary.replayEventCount).toBeGreaterThanOrEqual(1);
    expect(selfTestSummary.canceledState).toBe("canceled");
    expect(selfTestSummary.reverseToolCount).toBeGreaterThanOrEqual(6);
    expect(selfTestSummary.handoffProposalDispatched).toBe(true);
    expect(selfTestSummary.submittedArtifactVersion).toBe(true);

    // 2C. SSRF Guard on `tasks/pushNotification/set` & constant-time HMAC signature helper
    const owner = await registerHuman(gateway, "a2a_wire_owner", "林工 · 协议席");
    const wireBot = await createBot(gateway, owner.headers, {
      handle: "lin_wire_bot",
      display_name: "林工协议助手",
    });
    const sdkClient = new BotCampA2AClient({
      baseUrl: "http://127.0.0.1:8787",
      bearerToken: owner.token,
      fetchImpl: gatewayFetch,
    });
    const createdTask = await sdkClient.sendTask({
      botHandle: wireBot.handle,
      text: "[NEED_INPUT] 请准备异步巡检报告并在完成后推送回调",
      metadata: { request_input_required: true },
    });
    expect(createdTask.status.state).toBe("input-required");

    // Loopback and cloud metadata URLs MUST be blocked by SSRF firewall
    await expect(
      sdkClient.setPushNotification(createdTask.id, {
        url: "http://127.0.0.1:9001/internal-admin",
      }),
    ).rejects.toThrow();
    await expect(
      sdkClient.setPushNotification(createdTask.id, {
        url: "http://169.254.169.254/latest/meta-data/",
      }),
    ).rejects.toThrow();

    // Public HTTPS webhook callback URL succeeds
    const pushCfg = await sdkClient.setPushNotification(createdTask.id, {
      url: "https://webhooks.partner-cloud.example/a2a/events",
      token: "partner_push_secret_2026",
    });
    expect(JSON.stringify(pushCfg)).toContain(
      "https://webhooks.partner-cloud.example/a2a/events",
    );

    const samplePayload = JSON.stringify({
      task_id: createdTask.id,
      state: "completed",
    });
    const sampleSig = `sha256=${createHmac("sha256", "partner_push_secret_2026").update(samplePayload, "utf8").digest("hex")}`;
    expect(
      verifyA2AWebhookSignature(
        samplePayload,
        sampleSig,
        "partner_push_secret_2026",
      ),
    ).toBe(true);
    expect(
      verifyA2AWebhookSignature(samplePayload, sampleSig, "wrong_secret"),
    ).toBe(false);

    // 2D. OpenAPI 3.1 contract & zero-dependency Python 3 SDK validation (`-B` avoids `__pycache__`)
    const openApiPath = path.join(REPO_ROOT, "docs/a2a-openapi-v1.json");
    const openApiJson = JSON.parse(
      fs.readFileSync(openApiPath, "utf8"),
    ) as {
      readonly openapi: string;
      readonly paths: Readonly<Record<string, unknown>>;
    };
    expect(openApiJson.openapi.startsWith("3.1")).toBe(true);
    const docsUrl = new URL(gwCard1.documentationUrl ?? "");
    expect(docsUrl.pathname).toBe("/docs/a2a-openapi-v1.json");
    const docsResponse = await gatewayFetch(docsUrl);
    expect(docsResponse.status).toBe(200);
    expect(docsResponse.headers.get("content-type")).toContain("application/json");
    expect(await docsResponse.json()).toEqual(openApiJson);
    const otherDoc = await gatewayFetch(
      new URL("/docs/AGENT-HANDOFF-ARCHITECTURE-V54.md", docsUrl),
    );
    expect(otherDoc.status).toBe(404);
    expect((await gatewayFetch(docsUrl, { method: "POST" })).ok).toBe(false);
    expect(openApiJson.paths["/.well-known/agent.json"]).toBeDefined();
    expect(openApiJson.paths["/.well-known/jwks.json"]).toBeDefined();
    expect(openApiJson.paths["/a2a"]).toBeDefined();
    expect(openApiJson.paths["/v1/mcp/reverse"]).toBeDefined();
    expect(openApiJson.paths["/v1/platform/a2a/negotiations"]).toBeDefined();
    expect(openApiJson.paths["/v1/platform/a2a/dags"]).toBeDefined();
    expect(openApiJson.paths["/v1/a2a/passports/issue"]).toBeDefined();
    expect(
      openApiJson.paths["/v1/a2a/settlement/webhooks/{provider}"],
    ).toBeDefined();

    const pySdkPath = path.join(REPO_ROOT, "examples/sdk-python/a2a_client.py");
    const pySdkSrc = fs.readFileSync(pySdkPath, "utf8");
    expect(pySdkSrc).toContain("class BotCampA2AClient");
    expect(pySdkSrc).toContain("def discover_gateway_card");
    expect(pySdkSrc).toContain("def send_task");
    expect(pySdkSrc).toContain("def continue_input_required_task");
    expect(pySdkSrc).toContain("def send_subscribe");
    expect(pySdkSrc).toContain("def stream_task_events");
    expect(pySdkSrc).toContain("def call_reverse_tool");
    expect(pySdkSrc).toContain("def verify_a2a_webhook_signature");
    expect(pySdkSrc).toContain("def run_self_test");
    expect(pySdkSrc).not.toContain("import requests");
    expect(pySdkSrc).not.toContain("import httpx");
  });

  it("Pillar 3: Reverse MCP controlled tool channel, strict audience isolation, Runner LocalReverseMcpBridge stdio framing without token leakage, and decoupled HandoffProposal vs Human Approval", async () => {
    const gateway = makeGateway();
    const gatewayFetch = makeGatewayFetch(gateway);
    const owner = await registerHuman(
      gateway,
      "reverse_mcp_owner",
      "赵架构 · 协同平台席",
    );
    const runner = await pairOnlineRunner(gateway, owner.headers, "codex");

    const primaryBot = await createBot(gateway, owner.headers, {
      handle: "zhao_primary_coder",
      display_name: "主控研发助手",
    });
    const auditorBot = await createBot(gateway, owner.headers, {
      handle: "zhao_sec_auditor",
      display_name: "安全审计专席助手",
    });

    // Configure preauthorization ONLY for `read_only_probe` on `docs/*` up to 6,000 tokens
    const preauthRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/preauthorizations",
      headers: owner.headers,
      body: {
        source_bot_handle: primaryBot.handle,
        target_bot_handle: auditorBot.handle,
        allowed_paths: ["docs/*"],
        max_tokens: 6000,
        enabled: true,
      },
    });
    expect(preauthRes.status).toBe(200);

    // Start an `a2a_execute` DAG node and claim the Runner job to obtain an authentic short-lived Ed25519 `reverse_mcp_token`
    const dagCreateRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/dags",
      headers: owner.headers,
      body: {
        title: "网关安全升级与审计联动",
        total_budget_tokens: 12_000,
        nodes: [
          {
            node_key: "primary_impl",
            label: "核心网关实现与发起协审",
            primary_bot_handle: primaryBot.handle,
            permission_profile: "managed_workspace",
            allocated_tokens: 10_000,
            prompt: "读取任务上下文并向安全审计助手发起交接提议。",
          },
        ],
      },
    });
    expect(dagCreateRes.status).toBe(201);
    const dagRun = (dagCreateRes.body as { readonly run: A2ADagRunView }).run;

    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runner.deviceToken },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimedJob = (
      claimRes.body as { readonly job: RunnerBotJobView | null }
    ).job;
    expect(claimedJob).not.toBeNull();
    expect(claimedJob?.job_kind).toBe("a2a_execute");
    const reverseMcpToken = claimedJob?.reverse_mcp_token ?? "";
    const leaseEpoch = claimedJob?.lease_epoch ?? 1;
    expect(reverseMcpToken.split(".").length).toBe(3);

    // 3A. Strict Audience Isolation: `reverse_mcp_token` (`aud: "botcamp:reverse-mcp"`) MUST be rejected on forward `/a2a` RPC!
    const misusedForwardRes = await gateway.dispatch({
      method: "POST",
      path: "/a2a",
      headers: { authorization: `Bearer ${reverseMcpToken}` },
      body: {
        jsonrpc: "2.0",
        id: "forbid_1",
        method: "tasks/send",
        params: {
          message: {
            role: "user",
            parts: [{ type: "text", text: "Attempt audience confusion" }],
          },
        },
      },
    });
    expect(misusedForwardRes.status).toBe(403);

    // 3B. Runner `LocalReverseMcpBridge` over in-memory Stdio (`Content-Length` MCP JSON-RPC framing)
    expect(BUILTIN_REVERSE_MCP_TOOL_DESCRIPTORS.length).toBe(6);
    const bridge = new LocalReverseMcpBridge({
      apiUrl: "http://127.0.0.1:8787",
      reverseMcpToken,
      leaseEpoch,
      fetchImpl: gatewayFetch,
    });

    const stdinStream = new PassThrough();
    const stdoutStream = new PassThrough();
    const rawWireChunks: Buffer[] = [];
    stdoutStream.on("data", (chunk: Buffer) => {
      rawWireChunks.push(Buffer.from(chunk));
    });
    const attached = bridge.attachStdio(stdinStream, stdoutStream);

    const writeFramedMcp = (msg: Readonly<Record<string, unknown>>): void => {
      const json = JSON.stringify(msg);
      const byteLen = Buffer.byteLength(json, "utf8");
      stdinStream.write(`Content-Length: ${String(byteLen)}\r\n\r\n${json}`);
    };

    writeFramedMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {} },
    });
    writeFramedMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    writeFramedMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "context.read",
        arguments: { task_id: dagRun.root_task_id },
      },
    });
    writeFramedMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "handoff.propose",
        arguments: {
          task_id: dagRun.root_task_id,
          target_bot_handle: auditorBot.handle,
          goal_summary: "对 docs/gateway-spec.md 执行预授权只读安全探针复核",
          permission_profile: "read_only_probe",
          allowed_paths: ["docs/gateway-spec.md"],
          max_tokens: 4000,
          idempotency_key: "idem_preauth_readonly_probe_1",
        },
      },
    });
    writeFramedMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "handoff.propose",
        arguments: {
          task_id: dagRun.root_task_id,
          target_bot_handle: auditorBot.handle,
          goal_summary: "请求直接修改 services/api/src 核心鉴权代码并扩充预算",
          permission_profile: "managed_workspace",
          allowed_paths: ["services/api/src/index.ts"],
          max_tokens: 8000,
          idempotency_key: "idem_escalated_write_proposal_2",
        },
      },
    });

    // Wait briefly for all 5 async in-memory responses to flush onto stdoutStream
    let combinedWire = "";
    for (let tick = 0; tick < 40; tick += 1) {
      combinedWire = Buffer.concat(rawWireChunks).toString("utf8");
      if (combinedWire.includes('"id":5')) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    attached.detach();
    await bridge.stop();

    // Token Non-Leakage Proof: `reverseMcpToken` MUST NEVER appear on stdio wire!
    expect(combinedWire).toContain('"id":1');
    expect(combinedWire).toContain('"id":5');
    expect(combinedWire).not.toContain(reverseMcpToken);

    // 3C. Verify decoupled PolicyDecision outcomes in `/v1/platform/a2a/proposals`
    const listPropRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/proposals?task_id=${encodeURIComponent(dagRun.root_task_id)}`,
      headers: owner.headers,
    });
    expect(listPropRes.status).toBe(200);
    const proposals = (
      listPropRes.body as {
        readonly proposals: readonly A2AHandoffProposalView[];
      }
    ).proposals;
    expect(proposals.length).toBe(2);

    const autoProp = proposals.find(
      (p) => p.idempotency_key === "idem_preauth_readonly_probe_1",
    );
    const gatedProp = proposals.find(
      (p) => p.idempotency_key === "idem_escalated_write_proposal_2",
    );
    expect(autoProp?.status).toBe("auto_dispatched");
    expect(autoProp?.policy_decision.decision).toBe("allow");
    expect(autoProp?.policy_decision.authority_kind).toBe("preauthorization");

    expect(gatedProp?.status).toBe("awaiting_human_approval");
    expect(gatedProp?.policy_decision.decision).toBe("require_human");

    // Tampered `expected_proposal_sha256` MUST fail closed (409)
    const gatedProposalId = gatedProp?.proposal_id ?? "";
    const tamperedApprove = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/a2a/proposals/${encodeURIComponent(gatedProposalId)}/decision`,
      headers: owner.headers,
      body: {
        decision: "approve",
        expected_proposal_sha256: "0".repeat(64),
      },
    });
    expect(tamperedApprove.status).toBe(409);

    // Authentic human owner approval dispatches cleanly
    const validApprove = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/a2a/proposals/${encodeURIComponent(gatedProposalId)}/decision`,
      headers: owner.headers,
      body: {
        decision: "approve",
        expected_proposal_sha256: gatedProp?.proposal_sha256,
        note: "人工核准该写入交接范围。",
      },
    });
    expect(validApprove.status).toBe(200);
    const approvedProposal = (
      validApprove.body as { readonly proposal: A2AHandoffProposalView }
    ).proposal;
    expect(approvedProposal.status).toBe("human_approved_dispatched");
    expect(approvedProposal.policy_decision.authority_kind).toBe(
      "human_approval",
    );
  });

  it("Pillar 4: Multi-hop 1 -> N Fan-out / Fan-in DAG orchestration, cycle rejection, offline waiting_runner wakeup, lease_epoch fencing, fallback routing, and tenant-isolated trace_id call graph while preserving legacy BC08 single-hop guard", async () => {
    // 4A. Legacy invariant preservation check (`DEFAULT_MAX_DELEGATION_DEPTH = 1` & human chat loop guard untouched)
    expect(DEFAULT_MAX_DELEGATION_DEPTH).toBe(1);
    const orchestratorSrc = fs.readFileSync(
      path.join(REPO_ROOT, "services/api/src/bot-orchestrator.ts"),
      "utf8",
    );
    expect(orchestratorSrc).toContain('if (message.sender.kind !== "human")');

    const gateway = makeGateway();
    const owner = await registerHuman(
      gateway,
      "dag_orchestrator_owner",
      "陈总监 · 并行编排席",
    );

    const plannerBot = await createBot(gateway, owner.headers, {
      handle: "chen_planner_bot",
      display_name: "架构拆解主控助手",
    });
    const implBot = await createBot(gateway, owner.headers, {
      handle: "chen_impl_primary",
      display_name: "主力代码实现助手",
    });
    const backupImplBot = await createBot(gateway, owner.headers, {
      handle: "chen_impl_fallback",
      display_name: "备选降级代码助手",
    });
    const auditBot = await createBot(gateway, owner.headers, {
      handle: "chen_audit_parallel",
      display_name: "并行安全审计助手",
    });
    const synthBot = await createBot(gateway, owner.headers, {
      handle: "chen_synth_join",
      display_name: "终审汇聚合成助手",
    });

    // 4B. Explicit cycle detection (`n1 -> n2 -> n1` rejected with HTTP 400)
    const cyclicRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/dags",
      headers: owner.headers,
      body: {
        title: "非法环路 DAG 测试",
        nodes: [
          {
            node_key: "n1",
            label: "节点 A",
            primary_bot_handle: plannerBot.handle,
            dependency_keys: ["n2"],
            prompt: "Cycle A",
          },
          {
            node_key: "n2",
            label: "节点 B",
            primary_bot_handle: implBot.handle,
            dependency_keys: ["n1"],
            prompt: "Cycle B",
          },
        ],
      },
    });
    expect(cyclicRes.status).toBe(400);

    // 4C. Create 3-hop `1 -> 2 -> 1` Fan-out / Fan-in DAG BEFORE Runner is online (`waiting_runner` queue)
    const createDagRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/a2a/dags",
      headers: owner.headers,
      body: {
        title: "支付清算模块 1->2->1 并行研发审计与汇聚",
        max_depth: 4,
        max_parallel: 3,
        total_budget_tokens: 20_000,
        nodes: [
          {
            node_key: "plan",
            label: "架构蓝图拆解",
            role_tag: "planner",
            primary_bot_handle: plannerBot.handle,
            permission_profile: "read_only_probe",
            allocated_tokens: 4000,
            prompt: "输出支付清算模块接口契约与测试边界。",
          },
          {
            node_key: "impl",
            label: "核心代码实现",
            role_tag: "implementer",
            primary_bot_handle: implBot.handle,
            fallback_bot_handles: [backupImplBot.handle],
            dependency_keys: ["plan"],
            permission_profile: "managed_workspace",
            allocated_tokens: 6000,
            prompt: "按蓝图实现清算状态机代码。",
          },
          {
            node_key: "audit",
            label: "并行安全与合规审计",
            role_tag: "auditor",
            primary_bot_handle: auditBot.handle,
            dependency_keys: ["plan"],
            permission_profile: "read_only_probe",
            allocated_tokens: 5000,
            prompt: "并行审计清算状态机幂等性与签名校验。",
          },
          {
            node_key: "join_synth",
            label: "双路汇聚终审报告",
            role_tag: "synthesizer",
            primary_bot_handle: synthBot.handle,
            dependency_keys: ["impl", "audit"],
            join_mode: "all",
            permission_profile: "read_only_probe",
            allocated_tokens: 5000,
            prompt: "汇聚实现与安全审计结论生成发布签批单。",
          },
        ],
      },
    });
    expect(createDagRes.status).toBe(201);
    const initialDag = (
      createDagRes.body as { readonly run: A2ADagRunView }
    ).run;
    expect(initialDag.status).toBe("waiting_runner");
    const planNode0 = initialDag.nodes.find((n) => n.label === "架构蓝图拆解");
    const joinNode0 = initialDag.nodes.find(
      (n) => n.label === "双路汇聚终审报告",
    );
    expect(planNode0?.depth).toBe(1);
    expect(planNode0?.state).toBe("waiting_runner");
    expect(joinNode0?.depth).toBe(3);
    expect(joinNode0?.state).toBe("blocked");

    // 4D. Pair Runner & send `/v1/runner/heartbeat` -> offline `waiting_runner` root node automatically wakes up!
    const runner = await pairOnlineRunner(gateway, owner.headers, "codex");

    const claimAndCompleteNextJob = async (
      summaryText: string,
    ): Promise<RunnerBotJobView> => {
      const claim = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": runner.deviceToken },
        body: {},
      });
      expect(claim.status).toBe(200);
      const job = (claim.body as { readonly job: RunnerBotJobView | null }).job;
      expect(job).not.toBeNull();
      const safeJob = job as RunnerBotJobView;
      const epoch = safeJob.lease_epoch ?? 1;
      const complete = await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${encodeURIComponent(safeJob.job_id)}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-runner-lease-epoch": String(epoch),
          ...(safeJob.task_grant_token
            ? { "x-task-grant-token": safeJob.task_grant_token }
            : {}),
        },
        body: {
          assistant_text: summaryText,
          artifacts: [],
          unified_diff: null,
          diff_sha256: null,
          has_source_changes: false,
          lease_epoch: epoch,
        },
      });
      expect(complete.status).toBe(200);
      return safeJob;
    };

    // Complete Depth-0 `plan` node -> automatically fans out Depth-1 `impl` + `audit` in parallel!
    const claimedPlan = await claimAndCompleteNextJob(
      "已完成清算接口契约与幂等状态机拆解。",
    );
    expect(claimedPlan.bot_handle).toBe(plannerBot.handle);

    // Claim the first parallel Depth-1 branch; if it's `impl`, test `trigger_fallback` + `lease_epoch` fencing!
    const claimBranch1 = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runner.deviceToken },
      body: {},
    });
    const branchJob1 = (
      claimBranch1.body as { readonly job: RunnerBotJobView | null }
    ).job as RunnerBotJobView;

    const claimBranch2 = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runner.deviceToken },
      body: {},
    });
    const branchJob2 = (
      claimBranch2.body as { readonly job: RunnerBotJobView | null }
    ).job as RunnerBotJobView;

    expect(
      new Set([branchJob1.bot_handle, branchJob2.bot_handle]),
    ).toEqual(new Set([implBot.handle, auditBot.handle]));

    const implPrimaryJob =
      branchJob1.bot_handle === implBot.handle ? branchJob1 : branchJob2;
    const auditPrimaryJob =
      branchJob1.bot_handle === auditBot.handle ? branchJob1 : branchJob2;

    // Complete `audit` branch normally
    const auditEpoch = auditPrimaryJob.lease_epoch ?? 1;
    const completeAudit = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${encodeURIComponent(auditPrimaryJob.job_id)}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-runner-lease-epoch": String(auditEpoch),
        ...(auditPrimaryJob.task_grant_token
          ? { "x-task-grant-token": auditPrimaryJob.task_grant_token }
          : {}),
      },
      body: {
        assistant_text: "并行安全审计通过：零越权与重放漏洞。",
        artifacts: [],
        unified_diff: null,
        diff_sha256: null,
        has_source_changes: false,
        lease_epoch: auditEpoch,
      },
    });
    expect(completeAudit.status).toBe(200);

    // Trigger Fallback Routing on `impl` while primary job is mid-flight!
    const fallbackRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/a2a/dags/${encodeURIComponent(initialDag.run_id)}/reconcile`,
      headers: owner.headers,
      body: { action: "trigger_fallback" },
    });
    expect(fallbackRes.status).toBe(200);
    const afterFallbackDag = (
      fallbackRes.body as { readonly run: A2ADagRunView }
    ).run;
    const implNodeAfterFallback = afterFallbackDag.nodes.find(
      (n) => n.label === "核心代码实现",
    );
    expect(implNodeAfterFallback?.active_bot_handle).toBe(backupImplBot.handle);
    expect(
      implNodeAfterFallback?.attempts.some((a) => a.status === "fenced_stale"),
    ).toBe(true);

    // Stale primary job completion MUST be rejected (fenced!)
    const staleEpoch = implPrimaryJob.lease_epoch ?? 1;
    const staleCompleteRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${encodeURIComponent(implPrimaryJob.job_id)}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-runner-lease-epoch": String(staleEpoch),
      },
      body: {
        assistant_text: "过期租约尝试覆盖结果",
        artifacts: [],
        unified_diff: null,
        diff_sha256: null,
        has_source_changes: false,
        lease_epoch: staleEpoch,
      },
    });
    expect([409, 403, 400]).toContain(staleCompleteRes.status);

    // Complete fallback `backupImplBot` job -> automatically unlocks Depth-2 Fan-in `join_synth` node!
    const claimedFallback = await claimAndCompleteNextJob(
      "备选实现助手已完成清算状态机实现与单测。",
    );
    expect(claimedFallback.bot_handle).toBe(backupImplBot.handle);

    const claimedJoin = await claimAndCompleteNextJob(
      "双路 Fan-in 汇聚完毕：代码实现（降级接力）与安全审计均达标，准予上线。",
    );
    expect(claimedJoin.bot_handle).toBe(synthBot.handle);

    // Verify completed DAG run & unified `trace_id` call graph
    const finalDagRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/dags/${encodeURIComponent(initialDag.run_id)}`,
      headers: owner.headers,
    });
    expect(finalDagRes.status).toBe(200);
    const finalDag = (finalDagRes.body as { readonly run: A2ADagRunView }).run;
    expect(finalDag.status).toBe("completed");
    expect(finalDag.aggregated_summary).toBeTruthy();

    const traceRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/traces/${encodeURIComponent(finalDag.trace_id)}`,
      headers: owner.headers,
    });
    expect(traceRes.status).toBe(200);
    const traceBody = traceRes.body as {
      readonly trace_id: string;
      readonly spans: readonly A2ATraceSpanView[];
    };
    expect(traceBody.trace_id).toBe(finalDag.trace_id);
    expect(traceBody.spans.length).toBeGreaterThanOrEqual(5);
    expect(traceBody.spans.some((s) => s.status === "fenced")).toBe(true);

    // Tenant isolation on `/v1/platform/a2a/traces/:traceId`
    const stranger = await registerHuman(gateway, "trace_stranger", "外部租户");
    const strangerTraceRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/a2a/traces/${encodeURIComponent(finalDag.trace_id)}`,
      headers: stranger.headers,
    });
    expect([403, 404]).toContain(strangerTraceRes.status);
  });

  it("Pillar 5: Ed25519 JWKS, Agent Passport & monotonic OBO scope-narrowing, cascading revocation_epoch, Caller-Pays authorization, honest milestone evidence verification, and HMAC-signed idempotent 402 escrow settlement", async () => {
    const gateway = makeGateway();
    const alice = await registerHuman(
      gateway,
      "alice_passport_owner",
      "艾丽斯 · 委托方",
    );
    const bob = await registerHuman(
      gateway,
      "bob_payee_architect",
      "鲍勃 · 交付金库方",
    );

    const aliceBot = await createBot(gateway, alice.headers, {
      handle: "alice_envoy_bot",
      display_name: "艾丽斯委托代表助手",
    });
    const aliceSubBot = await createBot(gateway, alice.headers, {
      handle: "alice_sub_reader",
      display_name: "艾丽斯二级只读探针助手",
    });
    const bobBot = await createBot(gateway, bob.headers, {
      handle: "bob_service_bot",
      display_name: "鲍勃对外专业服务助手",
    });

    // 5A. Ed25519 JWKS discovery
    const jwksRes = await gateway.dispatch({
      method: "GET",
      path: "/.well-known/jwks.json",
    });
    expect(jwksRes.status).toBe(200);
    const jwks = jwksRes.body as {
      readonly keys: readonly Readonly<Record<string, unknown>>[];
    };
    expect(jwks.keys.length).toBeGreaterThanOrEqual(1);
    expect(jwks.keys[0]?.["kty"]).toBe("OKP");
    expect(jwks.keys[0]?.["crv"]).toBe("Ed25519");

    // 5B. Issue Ed25519 Agent Passport + OBO delegation grant & enforce monotonic OBO narrowing
    const issueRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/passports/issue",
      headers: alice.headers,
      body: {
        bot_handle: aliceBot.handle,
        audience: "botcamp:a2a-federation",
        ttl_seconds: 600,
        include_obo_grant: true,
        obo_scope: {
          resource_ids: ["task_fed_authorized_1"],
          permission_profile: "read_only_probe",
          allowed_paths: ["docs/*"],
          recipient_bot_handles: [bobBot.handle, aliceSubBot.handle],
          max_tokens: 5000,
          max_depth: 2,
        },
      },
    });
    expect(issueRes.status).toBe(201);
    const issued = issueRes.body as IssueA2APassportResponse;
    expect(issued.passport_jws.split(".").length).toBe(3);
    expect(issued.obo_grant_jws?.split(".").length).toBe(3);

    // Attempting scope escalation in sub-delegated OBO (`managed_workspace` > `read_only_probe`) MUST fail with 403!
    const escalatedOboRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/passports/obo",
      body: {
        parent_obo_jws: issued.obo_grant_jws,
        actor_bot_handle: aliceSubBot.handle,
        requested_scope: {
          permission_profile: "managed_workspace",
          allowed_paths: ["docs/*"],
          max_tokens: 3000,
        },
      },
    });
    expect(escalatedOboRes.status).toBe(403);

    // Monotonically narrowed OBO sub-delegation succeeds (201)
    const narrowedOboRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/passports/obo",
      body: {
        parent_obo_jws: issued.obo_grant_jws,
        actor_bot_handle: aliceSubBot.handle,
        requested_scope: {
          permission_profile: "read_only_probe",
          allowed_paths: ["docs/public/*"],
          max_tokens: 2000,
        },
      },
    });
    expect(narrowedOboRes.status).toBe(201);

    // 5C. Caller-Pays budget authorization + Passport-authenticated cross-owner A2A RPC
    const chargeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/caller-pays/authorize",
      headers: alice.headers,
      body: {
        target_bot_handle: bobBot.handle,
        max_tokens: 8000,
        max_charge: { amount_minor: 50_000, currency: "CNY" },
        ttl_seconds: 600,
      },
    });
    expect(chargeRes.status).toBe(201);
    const chargeAuth = (
      chargeRes.body as { readonly authorization: A2ACallerChargeAuthView }
    ).authorization;
    expect(chargeAuth.status).toBe("active");
    expect(chargeAuth.max_tokens).toBe(8000);

    // Private cross-owner bot shield: before Bob exposes `bobBot` as his public Gatekeeper, external A2A RPC is blocked (403)
    const privateBlockedRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/a2a/bots/${encodeURIComponent(bobBot.handle)}/rpc`,
      headers: {
        authorization: `Bearer ${issued.passport_jws}`,
        "x-a2a-obo-grant": issued.obo_grant_jws ?? "",
      },
      body: {
        jsonrpc: "2.0",
        id: "fed_rpc_private_block",
        method: "tasks/send",
        params: {
          id: "task_fed_authorized_1",
          message: {
            role: "user",
            parts: [{ type: "text", text: "Probe private bot before publish" }],
          },
        },
      },
    });
    expect(privateBlockedRes.status).toBe(403);

    // Bob explicitly publishes `bobBot` as his reception Gatekeeper
    const publishBobGatekeeper = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/profiles/me",
      headers: bob.headers,
      body: {
        gatekeeper: {
          enabled: true,
          bot_handle: bobBot.handle,
          welcome_tip: "欢迎通过标准开放 A2A 协议接洽私有化部署服务。",
        },
      },
    });
    expect(publishBobGatekeeper.status).toBe(200);

    const passportRpcRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/a2a/bots/${encodeURIComponent(bobBot.handle)}/rpc`,
      headers: {
        authorization: `Bearer ${issued.passport_jws}`,
        "x-a2a-obo-grant": issued.obo_grant_jws ?? "",
      },
      body: {
        jsonrpc: "2.0",
        id: "fed_rpc_1",
        method: "tasks/send",
        params: {
          id: "task_fed_authorized_1",
          message: {
            role: "user",
            parts: [
              {
                type: "text",
                text: "请用一句话介绍贵工作坊支持的私有化部署 SLA 能力。",
              },
            ],
          },
        },
      },
    });
    expect(passportRpcRes.status).toBe(200);

    // Out-of-scope task ID (`task_fed_unauthorized_99`) MUST be rejected with 403 by OBO resource_ids!
    const unauthorizedTaskOboRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/a2a/bots/${encodeURIComponent(bobBot.handle)}/rpc`,
      headers: {
        authorization: `Bearer ${issued.passport_jws}`,
        "x-a2a-obo-grant": issued.obo_grant_jws ?? "",
      },
      body: {
        jsonrpc: "2.0",
        id: "fed_rpc_2",
        method: "tasks/send",
        params: {
          id: "task_fed_unauthorized_99",
          message: {
            role: "user",
            parts: [{ type: "text", text: "Attempt unlisted task id" }],
          },
        },
      },
    });
    expect(unauthorizedTaskOboRes.status).toBe(403);

    // Cascading `bump_owner_epoch: true` revocation immediately invalidates both Passport and sub-delegated OBO!
    const revokeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/passports/revoke",
      headers: alice.headers,
      body: {
        bot_handle: aliceBot.handle,
        bump_owner_epoch: true,
      },
    });
    expect(revokeRes.status).toBe(200);

    const verifyAfterRevoke = await gateway.dispatch({
      method: "POST",
      path: "/v1/a2a/passports/verify",
      body: { token: issued.passport_jws },
    });
    expect([401, 403]).toContain(verifyAfterRevoke.status);

    // 5D. Programmatic Milestone Evidence Verification (`needs_human` vs `pass`) & HMAC `402` Settlement Webhook
    const drafted = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/commercial/draft-proposal",
        headers: bob.headers,
        body: {
          raw_inquiry_text:
            "定制跨机构 A2A 联邦清算网关，一期一口价 6 万元，3 周交付。",
          client_name: "艾丽斯 / 远航联邦实验室",
          quoted_total_minor: 6_000_000,
          quoted_currency: "CNY",
          delivery_weeks: 3,
        },
      })
    ).body as DraftCommercialProposalResponse;

    const acceptToken = (
      (
        await gateway.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/client-acceptance`,
          headers: bob.headers,
          body: { status: "active" },
        })
      ).body as { readonly acceptance: OwnerTaskClientAcceptanceView }
    ).acceptance.token;

    const landing0 = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}/decision`,
      body: {
        decision: "accept_scope",
        expected_revision: landing0.current_revision,
        expected_content_sha256: landing0.current_content_sha256,
        signer_name: "艾丽斯",
        signer_org: "远航联邦实验室",
        signer_contact: "wx_alice_fed",
      },
    });

    const landingLocked = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}`,
      })
    ).body as PublicClientAcceptanceLandingView;
    const milestones = landingLocked.milestones ?? [];
    expect(milestones.length).toBeGreaterThanOrEqual(1);

    const escrowPayload =
      "A2A_FEDERATION_PRODUCTION_BUNDLE::SIGNED_BINARY_RELEASE_V54";
    const escrowUpload = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${encodeURIComponent(drafted.task_id)}/escrow-assets`,
      headers: bob.headers,
      body: {
        filename: "a2a-federation-gateway-v54.tar.gz",
        mime_type: "application/gzip",
        content_text: escrowPayload,
        file_manifest_preview: ["dist/a2a-gateway.js", "docs/DEPLOY.md"],
        unlock_policy: "after_100pct_payment",
      },
    });
    expect([200, 201]).toContain(escrowUpload.status);
    const escrowAsset = (
      escrowUpload.body as { readonly asset: CommercialEscrowAssetView }
    ).asset;
    expect(escrowAsset.blob_sha256).toBe(sha256Hex(escrowPayload));

    // Check machine-readable 402 EscrowChallenge before settlement
    const challengeBeforeRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/a2a/settlement/escrow/${encodeURIComponent(escrowAsset.asset_id)}/challenge`,
    });
    expect(challengeBeforeRes.status).toBe(200);
    const challengeBefore = (
      challengeBeforeRes.body as {
        readonly challenge: A2AEscrowChallengeView;
      }
    ).challenge;
    expect(challengeBefore.schema).toBe("botcamp.a2a_escrow_challenge.v1");
    expect(challengeBefore.amount_due.amount_minor).toBe(6_000_000);
    expect(challengeBefore.status_url).not.toContain(acceptToken);

    const dlBefore = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlBefore.status).toBe(402);

    // Milestone Evidence Verification: subjective check honestly yields `needs_human`; objective checks yield `pass`
    const firstMs = milestones[0];
    const firstMsId = firstMs?.milestone_id ?? "";
    const subjEvRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/a2a/settlement/milestones/${encodeURIComponent(firstMsId)}/verify-evidence`,
      headers: bob.headers,
      body: {
        task_id: drafted.task_id,
        artifact_sha256: escrowAsset.blob_sha256,
        checks: [
          {
            check_id: "hash_match",
            kind: "objective_hash",
            result: "pass",
          },
          {
            check_id: "ux_taste_review",
            kind: "subjective_review",
            result: "pass",
          },
        ],
      },
    });
    expect(subjEvRes.status).toBe(200);
    const subjEv = (
      subjEvRes.body as { readonly evidence: A2AMilestoneEvidenceView }
    ).evidence;
    expect(subjEv.decision).toBe("needs_human");

    const objEvRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/a2a/settlement/milestones/${encodeURIComponent(firstMsId)}/verify-evidence`,
      headers: bob.headers,
      body: {
        task_id: drafted.task_id,
        artifact_sha256: escrowAsset.blob_sha256,
        checks: [
          {
            check_id: "hash_match",
            kind: "objective_hash",
            result: "pass",
          },
          {
            check_id: "e2e_contract_suite",
            kind: "objective_test",
            result: "pass",
          },
        ],
      },
    });
    expect(objEvRes.status).toBe(200);
    const objEv = (
      objEvRes.body as { readonly evidence: A2AMilestoneEvidenceView }
    ).evidence;
    expect(objEv.decision).toBe("pass");
    expect(objEv.signature.length).toBeGreaterThan(20);

    // Forged webhook signature MUST be rejected with 401!
    const forgedRes = await gateway.handleRawHttpRequest({
      method: "POST",
      url: "/v1/a2a/settlement/webhooks/stripe",
      headers: {
        "content-type": "application/json",
        "x-a2a-webhook-signature": `sha256=${"a".repeat(64)}`,
      },
      rawBody: JSON.stringify({
        provider_event_id: "evt_forged_1",
        payment_id: "pay_forged_1",
        task_id: drafted.task_id,
        milestone_id: firstMsId,
        amount: {
          amount_minor: firstMs?.amount_minor ?? 0,
          currency: "CNY",
        },
        status: "settled",
      }),
    });
    expect(forgedRes.status).toBe(401);

    // Settle all milestones via authentic HMAC-SHA256 signed webhooks (plus idempotent replay check)
    for (let idx = 0; idx < milestones.length; idx += 1) {
      const ms = milestones[idx];
      if (!ms) continue;
      const webhookPayload = JSON.stringify({
        provider: "stripe",
        merchant_account_id: "acct_botcamp_v54",
        provider_event_id: `evt_v54_ms_${String(idx + 1)}`,
        payment_id: `pi_v54_ms_${String(idx + 1)}`,
        task_id: drafted.task_id,
        milestone_id: ms.milestone_id,
        locked_revision: landingLocked.current_revision,
        amount: {
          amount_minor: ms.amount_minor,
          currency: ms.currency,
        },
        status: "settled",
      });
      const sigHex = createHmac("sha256", WEBHOOK_SECRET)
        .update(`stripe.${webhookPayload}`, "utf8")
        .digest("hex");

      const whRes = await gateway.handleRawHttpRequest({
        method: "POST",
        url: "/v1/a2a/settlement/webhooks/stripe",
        headers: {
          "content-type": "application/json",
          "x-a2a-webhook-signature": `sha256=${sigHex}`,
        },
        rawBody: webhookPayload,
      });
      expect(whRes.status).toBe(200);
      const whBody = whRes.body as {
        readonly receipt: A2ASettlementReceiptView;
        readonly milestone_paid_verified: boolean;
        readonly replayed: boolean;
      };
      expect(whBody.milestone_paid_verified).toBe(true);
      expect(whBody.replayed).toBe(false);

      // Exact replay of the same provider_event_id is strictly idempotent (`replayed: true`)
      if (idx === 0) {
        const replayWh = await gateway.handleRawHttpRequest({
          method: "POST",
          url: "/v1/a2a/settlement/webhooks/stripe",
          headers: {
            "content-type": "application/json",
            "x-a2a-webhook-signature": `sha256=${sigHex}`,
          },
          rawBody: webhookPayload,
        });
        expect(replayWh.status).toBe(200);
        const replayBody = replayWh.body as { readonly replayed: boolean };
        expect(replayBody.replayed).toBe(true);
      }
    }

    // EscrowChallenge now reports `amount_due.amount_minor === 0` and 402 Escrow Vault unlocks HTTP 200 download!
    const challengeAfter = (
      (
        await gateway.dispatch({
          method: "GET",
          path: `/v1/a2a/settlement/escrow/${encodeURIComponent(escrowAsset.asset_id)}/challenge`,
        })
      ).body as { readonly challenge: A2AEscrowChallengeView }
    ).challenge;
    expect(challengeAfter.amount_due.amount_minor).toBe(0);

    const dlAfter = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/public-acceptance/${encodeURIComponent(acceptToken)}/escrow-assets/${encodeURIComponent(escrowAsset.asset_id)}/download`,
    });
    expect(dlAfter.status).toBe(200);
    const unlockedBody = dlAfter.body as {
      readonly asset: CommercialEscrowAssetView;
      readonly content_text?: string | null;
      readonly handover_certificate_code: string | null;
    };
    expect(unlockedBody.content_text).toBe(escrowPayload);
    expect(unlockedBody.asset.is_unlocked).toBe(true);
    expect(unlockedBody.handover_certificate_code).toMatch(/^HO-/);
  });

  it("Frontend & Runner Clean-Room Wiring: Plaza Delegate-to-Gatekeeper modal, Command Deck Conclusion Cards & Proposal Approval Inbox, Inspector Agent Card + DAG Trace Drawer, and Runner a2a_execute bridge", () => {
    const plazaSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/client/components/PlazaStage.tsx"),
      "utf8",
    );
    const workspaceSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/client/components/WorkspaceStage.tsx"),
      "utf8",
    );
    const inspectorSrc = fs.readFileSync(
      path.join(
        REPO_ROOT,
        "apps/web/src/client/components/InspectorDrawer.tsx",
      ),
      "utf8",
    );
    const webApiSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/client/api.ts"),
      "utf8",
    );
    const runnerWorkerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/runner/src/bot-job-worker.ts"),
      "utf8",
    );

    expect(plazaSrc).toContain("plaza-a2a-delegate-btn");
    expect(plazaSrc).toContain("plaza-a2a-negotiation-modal");
    expect(workspaceSrc).toContain("workspace-a2a-negotiations-panel");
    expect(workspaceSrc).toContain("workspace-a2a-proposals-panel");
    expect(workspaceSrc).toContain("workspace-a2a-preauth-form");
    expect(inspectorSrc).toContain("profile-a2a-negotiate-panel");
    expect(inspectorSrc).toContain("profile-agent-card-panel");
    expect(inspectorSrc).toContain("inspector-a2a-dag-panel");
    expect(webApiSrc).toContain("escrowChallenge");
    expect(runnerWorkerSrc).toContain("a2a_execute");
    expect(runnerWorkerSrc).toContain("LocalReverseMcpBridge");

    // Verify WorkspaceTaskView type stays compile-compatible
    const sampleCheck: WorkspaceTaskView | null = null;
    expect(sampleCheck).toBeNull();
  });
});
