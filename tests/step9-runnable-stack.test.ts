import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionInspection } from "../packages/agent-adapter/src/index.js";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  type InteractiveConversationListResponse,
  type SetupOverviewResponse,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const gatewaysToClose: BotCampApiGateway[] = [];

afterEach(() => {
  while (gatewaysToClose.length > 0) {
    const gw = gatewaysToClose.pop();
    try {
      gw?.searchEngine.close();
    } catch {
      // Ignore already-closed search DB
    }
  }
});

describe("Step 9 (TASK-V07-STEP9): Runnable API/Runner/Worker Stack, Offline Interactive Web UI & Container Alignment", () => {
  it("verifies multi-stage Dockerfile, v0.7 docker-compose alignment, compiled CLI dist entrypoints, and zero-CDN offline Web UI assets (AT-15, AT-31)", () => {
    // 1. Multi-stage root Dockerfile
    const dockerfilePath = path.join(REPO_ROOT, "Dockerfile");
    expect(fs.existsSync(dockerfilePath)).toBe(true);
    const dockerfile = fs.readFileSync(dockerfilePath, "utf8");
    expect(dockerfile).toContain("FROM node:24-alpine AS builder");
    expect(dockerfile).toContain("FROM node:24-alpine AS runtime");
    expect(dockerfile).toContain("pnpm install --frozen-lockfile");
    expect(dockerfile).toContain("pnpm build");
    expect(dockerfile).toContain("apps/web/public");
    expect(dockerfile).toContain('CMD ["node", "services/api/dist/cli.js"]');

    // 2. docker-compose.{saas,private}.yml v0.7 alignment (zero deprecated portrait flag)
    for (const composeFile of [
      "deploy/docker-compose.saas.yml",
      "deploy/docker-compose.private.yml",
    ]) {
      const composePath = path.join(REPO_ROOT, composeFile);
      expect(fs.existsSync(composePath)).toBe(true);
      const yamlText = fs.readFileSync(composePath, "utf8");
      expect(yamlText).toContain("postgres:17-alpine");
      expect(yamlText).not.toContain("BOTCAMP_EXTERNAL_PORTRAIT_PROVIDER_ENABLED");
      expect(yamlText).toContain('command: ["node", "services/api/dist/cli.js"]');
      expect(yamlText).toContain(
        'command: ["node", "services/worker/dist/cli.js"]',
      );
    }

    // 3. Root package.json start:* scripts
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(rootPkg.scripts["start:api"]).toBe("node services/api/dist/cli.js");
    expect(rootPkg.scripts["start:runner"]).toBe("node apps/runner/dist/cli.js");
    expect(rootPkg.scripts["start:worker"]).toBe(
      "node services/worker/dist/cli.js",
    );

    // 4. Compiled CLI entrypoints exist on disk
    for (const relCliPath of [
      "services/api/dist/cli.js",
      "apps/runner/dist/cli.js",
      "services/worker/dist/cli.js",
    ]) {
      expect(
        fs.existsSync(path.join(REPO_ROOT, relCliPath)),
        `Expected compiled entrypoint ${relCliPath} to exist`,
      ).toBe(true);
    }

    // 5. Offline-capable apps/web/public assets with zero external HTTP/CDN references
    const webPublicDir = path.join(REPO_ROOT, "apps", "web", "public");
    for (const assetName of ["index.html", "styles.css", "app.js"]) {
      const assetPath = path.join(webPublicDir, assetName);
      expect(fs.existsSync(assetPath)).toBe(true);
      const raw = fs.readFileSync(assetPath, "utf8");
      expect(raw).not.toMatch(/https?:\/\//i);
    }

    const indexHtml = fs.readFileSync(
      path.join(webPublicDir, "index.html"),
      "utf8",
    );
    const appJs = fs.readFileSync(path.join(webPublicDir, "app.js"), "utf8");
    expect(appJs).toContain("result.hits");
    expect(appJs).not.toContain("result.items");
    for (const requiredTestId of [
      "nav-chat",
      "nav-discover",
      "nav-me",
      "needs-decision-banner",
      "chat-input",
      "chat-send-btn",
      "wizard-badge",
      "runtime-inspection-list",
      "wizard-reprobe-btn",
    ]) {
      expect(indexHtml).toContain(`data-testid="${requiredTestId}"`);
    }
  });

  it("serves static Web assets safely, rejects malformed JSON with 400 without crashing, preserves strict 401/403 boundaries, and runs full interactive API lifecycle (AT-01, AT-14, AT-25..31, AT-36)", async () => {
    // 0. Default BotCampApiGateway (without defaultBrowserPrincipalId) MUST still enforce strict 401
    const strictGateway = new BotCampApiGateway();
    gatewaysToClose.push(strictGateway);
    const strictUnauth = await strictGateway.dispatch({
      method: "GET",
      path: "/v1/conversations",
    });
    expect(strictUnauth.status).toBe(401);

    // 1. Seeded interactive gateway (matching `pnpm start:api` dev configuration)
    const devCred = "bcc_dev_test_runner_step9_token";
    const gateway = new BotCampApiGateway({
      deploymentMode: "saas",
      defaultBrowserPrincipalId: "pr_alice",
      devBootstrapDeviceCredential: {
        device_id: "dev_runner_step9",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    gatewaysToClose.push(gateway);
    gateway.seedInteractiveDemoState();

    // 2. Static assets return 200 + exact MIME + nosniff; path traversal returns 404
    const htmlRes = await gateway.dispatch({ method: "GET", path: "/" });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.contentType).toBe("text/html; charset=utf-8");
    expect(htmlRes.headers?.["x-content-type-options"]).toBe("nosniff");
    expect(String(htmlRes.body)).toContain('content="BotCamp"');
    expect(String(htmlRes.body)).toContain("BotCamp");

    const cssRes = await gateway.dispatch({ method: "GET", path: "/styles.css" });
    expect(cssRes.status).toBe(200);
    expect(cssRes.contentType).toBe("text/css; charset=utf-8");

    const jsRes = await gateway.dispatch({ method: "GET", path: "/app.js" });
    expect(jsRes.status).toBe(200);
    expect(jsRes.contentType).toBe("application/javascript; charset=utf-8");

    const traversalRes = await gateway.dispatch({
      method: "GET",
      path: "/../../package.json",
    });
    expect(traversalRes.status).toBe(404);

    // 3. Malformed JSON returns 400 VALIDATION_FAILED without throwing/crashing
    const badJsonRes = await gateway.handleRawHttpRequest({
      method: "POST",
      url: "/v1/setup/prompt",
      headers: { "content-type": "application/json" },
      rawBody: "{invalid json",
    });
    expect(badJsonRes.status).toBe(400);
    expect(
      (badJsonRes.body as { error: { code: string } }).error.code,
    ).toBe(API_ERROR_CODES.VALIDATION_FAILED);

    // 4. Setup starts offline (`runner_online: false`), then reflects live Runner heartbeat + runtime_inspections
    const setupBefore = await gateway.dispatch({
      method: "GET",
      path: "/v1/setup",
    });
    expect(setupBefore.status).toBe(200);
    const beforeData = setupBefore.body as SetupOverviewResponse;
    expect(beforeData.runner_online).toBe(false);
    expect(beforeData.runner_state).toBe("device_offline");
    expect(beforeData.setup.header_badge).toBe("设置向导");

    // Device credential MUST still be blocked (403) from business endpoints
    const devCredOnChat = await gateway.dispatch({
      method: "GET",
      path: "/v1/conversations",
      headers: { "x-device-credential": devCred },
    });
    expect(devCredOnChat.status).toBe(403);

    const sampleInspections: ConnectionInspection[] = [
      {
        connector_id: "oar-codex-local",
        state: "disconnected",
        runtime_installed: false,
        authenticated: false,
        model_ready: false,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: "0.143.0",
        observed_at: "2026-12-05T10:00:00.000Z",
      },
      {
        connector_id: "oar-antigravity-local",
        state: "needs_login",
        runtime_installed: true,
        authenticated: false,
        model_ready: false,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: "0.143.0 (antigravity/1.5.21)",
        observed_at: "2026-12-05T10:00:00.000Z",
      },
    ];

    const hbRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": devCred },
      body: {
        paused_locally: false,
        active_workspace_roots: [],
        runtime_inspections: sampleInspections,
      },
    });
    expect(hbRes.status).toBe(200);

    const setupAfterHb = await gateway.dispatch({
      method: "GET",
      path: "/v1/setup",
    });
    const afterHbData = setupAfterHb.body as SetupOverviewResponse;
    expect(afterHbData.runner_online).toBe(true);
    expect(afterHbData.runner_state).toBe("available");
    expect(afterHbData.runtime_inspections.length).toBe(2);
    expect(afterHbData.runtime_inspections[1]?.connector_id).toBe(
      "oar-antigravity-local",
    );

    // Reprobe honestly marks runtime_location=true (agy installed) & native_identity=false (needs_login)
    const reprobeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/setup/reprobe",
      body: {},
    });
    expect(reprobeRes.status).toBe(200);
    const reprobeData = reprobeRes.body as SetupOverviewResponse;
    expect(reprobeData.setup.checks.runtime_location.passed).toBe(true);
    expect(reprobeData.setup.checks.native_identity.passed).toBe(false);
    expect(reprobeData.setup.header_badge).toBe("设置向导");

    // Wizard prompt blocks secret paste deterministically (is_ai_generated: false)
    const promptRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/setup/prompt",
      body: { prompt: "帮我用 sk-live-secret99999999 登录" },
    });
    expect(promptRes.status).toBe(200);
    expect(promptRes.body).toMatchObject({
      is_ai_generated: false,
      badge: "设置向导",
    });
    expect(
      (promptRes.body as { deterministic_guidance: string })
        .deterministic_guidance,
    ).toContain("安全提示");

    // 5. Conversations -> Needs Decision Banner -> Send Message -> Search -> Approve -> Accept
    const convRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/conversations",
    });
    expect(convRes.status).toBe(200);
    const convList = convRes.body as InteractiveConversationListResponse;
    expect(convList.total_pending_decisions).toBe(1);
    expect(convList.needs_decision_banner.length).toBe(1);
    expect(convList.needs_decision_banner[0]?.conversation_id).toBe(
      "conv_code_fix",
    );

    const convDetailRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/conversations/conv_code_fix/messages",
    });
    expect(convDetailRes.status).toBe(200);
    const convDetail = convDetailRes.body as {
      messages: { body: string }[];
      task_cards: {
        task_id: string;
        permission_profile: string;
        authoritative_state: string;
        unified_diff: string;
      }[];
    };
    expect(convDetail.messages.length).toBeGreaterThanOrEqual(2);
    expect(convDetail.task_cards[0]?.task_id).toBe("task_demo_fix_1");
    expect(convDetail.task_cards[0]?.permission_profile).toBe(
      "managed_workspace",
    );
    expect(convDetail.task_cards[0]?.unified_diff).toContain("return a * b;");

    const sendMsgRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/conversations/conv_code_fix/messages",
      headers: { "idempotency-key": "idem_msg_step9_1" },
      body: { body: "已审阅量子校验矩阵补丁，准备批准回写。" },
    });
    expect(sendMsgRes.status).toBe(201);

    // Search immediately hits newly sent message and returns `hits` array matching TwoStageSearchResult
    const searchRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/search?q=${encodeURIComponent("量子校验矩阵")}`,
    });
    expect(searchRes.status).toBe(200);
    const searchBody = searchRes.body as {
      total_hits: number;
      hits: { snippet: string; conversation_id: string | null }[];
    };
    expect(searchBody.total_hits).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(searchBody.hits)).toBe(true);
    expect(searchBody.hits.length).toBeGreaterThanOrEqual(1);
    expect(searchBody.hits[0]?.snippet).toContain("量子校验矩阵");

    // Approve task -> state becomes delivered and pending_decision drops to 0
    const approveRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/tasks/task_demo_fix_1/approve",
      headers: { "idempotency-key": "idem_approve_step9_1" },
      body: {},
    });
    expect(approveRes.status).toBe(200);
    expect(
      (approveRes.body as { task: { authoritative_state: string } }).task
        .authoritative_state,
    ).toBe("delivered");

    const convAfterApprove = (
      await gateway.dispatch({ method: "GET", path: "/v1/conversations" })
    ).body as InteractiveConversationListResponse;
    expect(convAfterApprove.total_pending_decisions).toBe(0);
    expect(convAfterApprove.needs_decision_banner.length).toBe(0);

    // Accept task -> state becomes accepted
    const acceptRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/tasks/task_demo_fix_1/accept",
      headers: { "idempotency-key": "idem_accept_step9_1" },
      body: {},
    });
    expect(acceptRes.status).toBe(200);
    expect(
      (acceptRes.body as { task: { authoritative_state: string } }).task
        .authoritative_state,
    ).toBe("accepted");

    // 6. Channels + Version-Locked Bookmarks
    const channelsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/channels",
    });
    expect(channelsRes.status).toBe(200);
    const channels = (channelsRes.body as { items: { channel_id: string }[] })
      .items;
    expect(channels.length).toBeGreaterThanOrEqual(2);

    const postsRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/channels/${channels[0]?.channel_id ?? "ch_arch_weekly"}/posts`,
    });
    expect(postsRes.status).toBe(200);
    const posts = (
      postsRes.body as { items: { post_id: string; version: number }[] }
    ).items;
    expect(posts.length).toBeGreaterThanOrEqual(1);

    const bmCreateRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/bookmarks",
      headers: { "idempotency-key": "idem_bm_step9_1" },
      body: {
        post_id: posts[0]?.post_id,
        version: posts[0]?.version,
        mode: "live_citation",
      },
    });
    expect(bmCreateRes.status).toBe(201);

    const bmListRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/bookmarks",
    });
    expect(bmListRes.status).toBe(200);
    expect((bmListRes.body as { items: unknown[] }).items.length).toBe(1);

    // 7. Lean AgentProfile creation & native_approval rejection
    const createAgentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/agents",
      headers: { "idempotency-key": "idem_agent_step9_1" },
      body: {
        display_name: "安全审阅助手",
        duty_summary: "只读审阅代码与权限配置",
        default_permission_profile: "read_only_probe",
        connector_id: "oar-antigravity-local",
      },
    });
    expect(createAgentRes.status).toBe(201);

    const blockedNativeAgent = await gateway.dispatch({
      method: "POST",
      path: "/v1/agents",
      headers: { "idempotency-key": "idem_agent_step9_bad" },
      body: {
        display_name: "非法原审助手",
        duty_summary: "尝试绕过 verified_live 准入",
        default_permission_profile: "interactive_native_approval",
      },
    });
    expect(blockedNativeAgent.status).toBe(400);

    const agentsListRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/agents",
    });
    expect(agentsListRes.status).toBe(200);
    expect((agentsListRes.body as { items: unknown[] }).items.length).toBe(2);
  });
});
