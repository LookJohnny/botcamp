import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BC15_HONESTY_DISCLAIMER_TEXT,
  DEFAULT_NAV_POSITION,
  DEFAULT_SETUP_WIZARD_PROGRESS,
  MINIMALIST_MODE_STORAGE_KEY,
  NAV_POSITION_STORAGE_KEY,
  SETUP_WIZARD_STEP_STORAGE_KEY,
  THEME_STORAGE_KEY,
  THREAD_DRAFTS_STORAGE_KEY,
  detectPrefersReducedMotion,
  evaluateSetupChecklist,
  loadMinimalistMode,
  loadNavPosition,
  loadSetupWizardProgress,
  loadStoredTheme,
  loadThreadDrafts,
  resolveMessageDeliveryStatus,
  resolveSectionAfterMinimalistToggle,
  resolveTaskStageBadge,
  saveMinimalistMode,
  saveNavPosition,
  saveSetupWizardProgress,
  saveStoredTheme,
  updateThreadDraftMap,
  type StorageLike,
} from "../apps/web/src/client/ux-state.js";
import type {
  ActorView,
  AiProvidersResponse,
  PlatformRunnerStatus,
  WorkspaceTask,
} from "../apps/web/src/client/types.js";
import {
  BotCampApiGateway,
  type PlatformSocialPostView,
} from "../services/api/src/index.js";

function createMemorySessionStorage(): StorageLike & {
  readonly dump: () => Record<string, string>;
} {
  const map = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}

function collectFiles(dirPath: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function makeBotActor(engine: "local_oar" | "cloud_api"): ActorView {
  return {
    actor_id: "act_bot_test",
    handle: engine === "local_oar" ? "agy_coder" : "deepseek_analyst",
    display_name: engine === "local_oar" ? "Antigravity Coder" : "DeepSeek Analyst",
    kind: "bot",
    avatar_hue: 180,
    avatar_emoji: "🤖",
    bio: "test bot",
    role_title: "Assistant",
    online_state: "online",
    bot_engine: engine,
    oar_runtime_family: engine === "local_oar" ? "antigravity" : null,
    connector_id: engine === "local_oar" ? "oar-antigravity-local" : null,
    cloud_provider_id: engine === "cloud_api" ? "deepseek" : null,
    cloud_model: engine === "cloud_api" ? "deepseek-chat" : null,
    default_permission_profile: "read_only_probe",
    slash_commands: [],
    created_at: "2026-12-06T00:00:00.000Z",
  };
}

const activeGateways: BotCampApiGateway[] = [];

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
});

describe("BC03 + BC07 Frontend + BC15: Shortest Content/Chat Path, Deterministic Skippable Setup & Minimalist Focus Mode", () => {
  const repoRoot = process.cwd();
  const webRoot = path.join(repoRoot, "apps/web");
  const clientRoot = path.join(webRoot, "src/client");
  const componentsRoot = path.join(clientRoot, "components");

  it("1) enforces strict clean-room compliance (zero node:*, zero packages-optional/*, zero localStorage, zero external URLs in BC03/BC07/BC15 files)", () => {
    const allClientFiles = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allClientFiles.length).toBeGreaterThanOrEqual(22);

    for (const filePath of allClientFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `node:* import in ${filePath}`).not.toMatch(/from\s+["']node:/);
      expect(content, `packages-optional ref in ${filePath}`).not.toContain("packages-optional");
      expect(content, `@botcamp/oar-host ref in ${filePath}`).not.toContain("@botcamp/oar-host");
      expect(content, `@botiverse/oar ref in ${filePath}`).not.toContain("@botiverse/oar");
      expect(content, `localStorage found in ${filePath}`).not.toContain("localStorage");
      expect(content, `external asset URL in ${filePath}`).not.toMatch(
        /(?:src|href|url)\s*[=(]\s*["']?https?:\/\//i,
      );
      expect(content, `raw internal id in ${filePath}`).not.toContain("pr_alice");
      expect(content, `raw internal domain id in ${filePath}`).not.toContain("dom_alice_work");
    }

    const strictCleanFiles = [
      path.join(clientRoot, "ux-state.ts"),
      path.join(clientRoot, "App.tsx"),
      path.join(componentsRoot, "DeterministicSetupModal.tsx"),
      path.join(componentsRoot, "GlobalRail.tsx"),
      path.join(componentsRoot, "ImStage.tsx"),
      path.join(componentsRoot, "PlazaStage.tsx"),
      path.join(componentsRoot, "ContextSidebar.tsx"),
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      path.join(componentsRoot, "OfficeStage.tsx"),
    ];
    for (const filePath of strictCleanFiles) {
      expect(fs.existsSync(filePath), `Missing file ${filePath}`).toBe(true);
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `http(s):// found in ${filePath}`).not.toMatch(/https?:\/\//i);
      expect(src, `localStorage found in ${filePath}`).not.toContain("localStorage");
    }
  });

  it("2) BC03: persists per-thread drafts (bc_thread_drafts_v1), navigation position (bc_nav_position_v1), and theme in sessionStorage across thread switches & reloads", () => {
    const store = createMemorySessionStorage();

    // Theme uses sessionStorage only
    expect(loadStoredTheme(store)).toBe("night");
    saveStoredTheme("daylight", store);
    expect(store.getItem(THEME_STORAGE_KEY)).toBe("daylight");
    expect(loadStoredTheme(store)).toBe("daylight");

    // Per-thread drafts persist independently when switching threads or tabs
    let drafts = loadThreadDrafts(store);
    expect(drafts).toEqual({});

    drafts = updateThreadDraftMap(drafts, "th_team_01", "先确认本轮交付范围", store);
    drafts = updateThreadDraftMap(drafts, "th_saved_01", "收藏备注：下周复盘用", store);
    expect(drafts["th_saved_01"]).toBe("收藏备注：下周复盘用");
    expect(store.getItem(THREAD_DRAFTS_STORAGE_KEY)).toBeTruthy();

    // Simulate page reload in same tab -> drafts restored intact
    const reloadedDrafts = loadThreadDrafts(store);
    expect(reloadedDrafts).toEqual({
      th_team_01: "先确认本轮交付范围",
      th_saved_01: "收藏备注：下周复盘用",
    });

    // Clearing one thread draft keeps other thread drafts intact
    const afterSend = updateThreadDraftMap(reloadedDrafts, "th_team_01", "", store);
    expect(afterSend).toEqual({ th_saved_01: "收藏备注：下周复盘用" });
    expect(loadThreadDrafts(store)).toEqual({ th_saved_01: "收藏备注：下周复盘用" });

    // Clearing last draft removes storage entry cleanly
    const afterClearAll = updateThreadDraftMap(afterSend, "th_saved_01", "", store);
    expect(afterClearAll).toEqual({});
    expect(store.getItem(THREAD_DRAFTS_STORAGE_KEY)).toBeNull();

    // Navigation position persistence & return-to-thread memory
    expect(loadNavPosition(store)).toEqual(DEFAULT_NAV_POSITION);
    saveNavPosition(
      {
        section: "plaza",
        selectedThreadId: "th_team_01",
        previousThreadId: "th_team_01",
        imFolder: "channel",
        socialTab: "channels",
        plazaSavedOnly: true,
      },
      store,
    );
    expect(store.getItem(NAV_POSITION_STORAGE_KEY)).toBeTruthy();
    expect(loadNavPosition(store)).toEqual({
      section: "plaza",
      selectedThreadId: "th_team_01",
      previousThreadId: "th_team_01",
      imFolder: "channel",
      socialTab: "channels",
      plazaSavedOnly: true,
    });

    // Corrupt sessionStorage JSON safely falls back to defaults
    store.setItem(NAV_POSITION_STORAGE_KEY, "{broken-json");
    expect(loadNavPosition(store)).toEqual(DEFAULT_NAV_POSITION);
  });

  it("3) BC03: visually distinguishes multi-stage message delivery & task lifecycle states (§5.2 & §5.4)", () => {
    // Message stages: optimistic sending vs failed vs server accepted vs read
    const sending = resolveMessageDeliveryStatus({ localState: "sending" });
    expect(sending.stage).toBe("sending");
    expect(sending.label).toBe("发送中...");

    const failed = resolveMessageDeliveryStatus({
      localState: "failed",
      errorMessage: "网络超时",
    });
    expect(failed.stage).toBe("failed");
    expect(failed.label).toBe("发送失败");
    expect(failed.detail).toContain("网络超时");

    const serverAccepted = resolveMessageDeliveryStatus({ readByCount: 0 });
    expect(serverAccepted.stage).toBe("server_accepted");
    expect(serverAccepted.label).toBe("✓ 已送达服务器");

    const read = resolveMessageDeliveryStatus({ readByCount: 2 });
    expect(read.stage).toBe("read");
    expect(read.label).toContain("已读");

    // Task stages: queued, running, awaiting decision, stop requested, offline unknown, verification required, delivered, accepted, stopped, failed
    const localBot = makeBotActor("local_oar");
    const baseTask = (
      status: WorkspaceTask["status"],
      needsDecision = false,
    ): Pick<
      WorkspaceTask,
      "status" | "assigned_bot" | "needs_user_decision" | "status_label_zh"
    > => ({
      status,
      assigned_bot: localBot,
      needs_user_decision: needsDecision,
      status_label_zh: status,
    });

    expect(resolveTaskStageBadge(baseTask("queued")).label).toContain("排队");
    expect(
      resolveTaskStageBadge(baseTask("running"), { runnerOnline: true }).label,
    ).toBe("⚙️ 执行中");
    expect(
      resolveTaskStageBadge(baseTask("running"), { runnerOnline: false }).label,
    ).toBe("⚪ 设备离线·状态待核对");
    expect(
      resolveTaskStageBadge(baseTask("waiting_approval", true)).label,
    ).toBe("🙋 待拍板");
    expect(
      resolveTaskStageBadge(baseTask("running"), {
        runnerOnline: true,
        localStopRequested: true,
      }).label,
    ).toBe("⏸ 已请求停止·待设备确认");
    expect(
      resolveTaskStageBadge(baseTask("stop_requested")).label,
    ).toBe("⏸ 已请求停止·待设备确认");
    expect(
      resolveTaskStageBadge(baseTask("verification_required")).label,
    ).toBe("🔍 结果待核对");

    // Delivered (task_completed) vs Human Accepted (outcome_confirmed) are strictly distinct
    const delivered = resolveTaskStageBadge(baseTask("delivered"));
    const accepted = resolveTaskStageBadge(baseTask("accepted"));
    expect(delivered.label).toBe("📦 成果已交付·待验收");
    expect(accepted.label).toBe("✅ 已验收确认");
    expect(delivered.stage).not.toBe(accepted.stage);

    const stopped = resolveTaskStageBadge(baseTask("stopped"));
    expect(stopped.label).toBe("⏹ 已确认停止");
    expect(stopped.detail).toContain("不代表撤销已写文件");
  });

  it("4) BC03: executes full zero-Agent reader journey (Plaza -> read -> bookmark/save -> search -> return to thread with draft intact) with zero private leaks", async () => {
    const gw = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gw);

    // 1. Create a private secret DM between @alice and @laozhang that @reader_zero MUST NEVER see
    const aliceLogin = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "alice" },
    });
    expect(aliceLogin.status).toBe(200);
    const aliceHeaders = {
      authorization: `Bearer ${(aliceLogin.body as { readonly session_token: string }).session_token}`,
    };
    const secretThreadRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: { thread_kind: "direct", target_handle: "laozhang" },
    });
    expect([200, 201]).toContain(secretThreadRes.status);
    const secretThreadId = (
      secretThreadRes.body as { readonly thread: { readonly thread_id: string } }
    ).thread.thread_id;
    const secretMsgRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${secretThreadId}/messages`,
      headers: aliceHeaders,
      body: { body: "机密薪资预算口令_ZERO_AGENT_SECRET_9912" },
    });
    expect(secretMsgRes.status).toBe(201);

    // 2. Register a brand-new reader with ZERO bots and ZERO Runner
    const regRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: {
        handle: "reader_zero",
        display_name: "纯内容读者",
        password: "TestPassword123!",
      },
    });
    expect(regRes.status).toBe(201);
    const readerHeaders = {
      authorization: `Bearer ${(regRes.body as { readonly session_token: string }).session_token}`,
    };

    // 3. Reader keeps an unsent draft in a chat thread before opening Plaza
    const sessionStore = createMemorySessionStorage();
    const initialDrafts = updateThreadDraftMap(
      {},
      "th_reader_note",
      "看完广场帖子回来继续发给朋友",
      sessionStore,
    );
    saveNavPosition(
      {
        section: "plaza",
        selectedThreadId: "th_reader_note",
        previousThreadId: "th_reader_note",
        imFolder: "all",
        socialTab: "for_you",
        plazaSavedOnly: false,
      },
      sessionStore,
    );

    // 4. Open Plaza feed without creating any Bot or installing Runner
    const feedRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you",
      headers: readerHeaders,
    });
    expect(feedRes.status).toBe(200);
    const posts = (
      feedRes.body as { readonly items: readonly PlatformSocialPostView[] }
    ).items;
    expect(posts.length).toBeGreaterThanOrEqual(1);
    const targetPost = posts[0];
    expect(targetPost).toBeDefined();
    if (!targetPost) throw new Error("Expected at least one plaza post");

    // 5. Bookmark & collect to Saved Messages
    const bookmarkRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${targetPost.post_id}/bookmark`,
      headers: readerHeaders,
      body: {},
    });
    expect(bookmarkRes.status).toBe(200);
    expect((bookmarkRes.body as { readonly bookmarked: boolean }).bookmarked).toBe(
      true,
    );

    const collectRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/saved/collect",
      headers: readerHeaders,
      body: { post_id: targetPost.post_id },
    });
    expect(collectRes.status).toBe(201);

    // 6. Find bookmarked post again via Plaza feed + Global Search
    const feedAfterBookmark = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you",
      headers: readerHeaders,
    });
    const bookmarkedPosts = (
      feedAfterBookmark.body as { readonly items: readonly PlatformSocialPostView[] }
    ).items.filter((p) => p.bookmarked_by_me);
    expect(bookmarkedPosts.some((p) => p.post_id === targetPost.post_id)).toBe(true);

    const searchKeyword = targetPost.title.slice(0, 4);
    const searchRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/search?q=${encodeURIComponent(searchKeyword)}`,
      headers: readerHeaders,
    });
    expect(searchRes.status).toBe(200);
    expect(
      (searchRes.body as { readonly counts: { readonly total: number } }).counts
        .total,
    ).toBeGreaterThanOrEqual(1);

    // 7. Unauthorized private DM secret MUST NOT leak to @reader_zero search
    const leakSearch = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/search?q=${encodeURIComponent("ZERO_AGENT_SECRET_9912")}`,
      headers: readerHeaders,
    });
    expect(leakSearch.status).toBe(200);
    expect(
      (leakSearch.body as { readonly counts: { readonly total: number } }).counts
        .total,
    ).toBe(0);

    // 8. Return to previous thread -> position & unsent draft preserved 100%
    const restoredNav = loadNavPosition(sessionStore);
    const restoredDrafts = loadThreadDrafts(sessionStore);
    expect(restoredNav.previousThreadId).toBe("th_reader_note");
    expect(restoredDrafts["th_reader_note"]).toBe(initialDrafts["th_reader_note"]);
  });

  it("5) BC07 Frontend: evaluates deterministic skippable setup checklist, auto-detects satisfied prerequisites, persists step progress, and distinguishes honest failure states", () => {
    const store = createMemorySessionStorage();

    // Case A: Local Antigravity available, Claude needs_login, Codex not_found, Cloud missing API Key
    const runnerOnlineStatus: PlatformRunnerStatus = {
      runner_online: true,
      device_id: "mac-local-01",
      paused: false,
      last_heartbeat_at: "2026-12-06T02:50:00.000Z",
      active_workspace_roots: [],
      active_jobs: [],
      local_oar_runtimes: [
        {
          connector_id: "oar-antigravity-local",
          state: "available",
          runtime_installed: true,
          authenticated: true,
          model_ready: true,
          device_online: true,
          runtime_version: "1.5.21",
          permission_boundary_note: "受控隔离工作区副本",
        },
        {
          connector_id: "oar-claude-local",
          state: "needs_login",
          runtime_installed: true,
          authenticated: false,
          model_ready: false,
          device_online: true,
          runtime_version: "2.1.318",
          permission_boundary_note: "受控隔离工作区副本",
        },
        {
          connector_id: "oar-codex-local",
          state: "not_found",
          runtime_installed: false,
          authenticated: false,
          model_ready: false,
          device_online: true,
          runtime_version: "unknown",
          permission_boundary_note: "受控隔离工作区副本",
        },
      ],
    };

    const providersMissingKey: AiProvidersResponse = {
      runner_online: true,
      local_oar_runtimes: runnerOnlineStatus.local_oar_runtimes,
      providers: [
        {
          provider_id: "deepseek",
          display_name: "DeepSeek",
          protocol: "openai_compatible",
          base_url: "api.deepseek.example/v1",
          default_model: "deepseek-chat",
          has_api_key: false,
          api_key_masked: null,
          is_builtin_template: true,
          created_at: "2026-12-06T00:00:00.000Z",
          updated_at: "2026-12-06T00:00:00.000Z",
        },
      ],
    };

    const onlineSnap = evaluateSetupChecklist({
      runnerStatus: runnerOnlineStatus,
      aiProviders: providersMissingKey,
      boundaryAcknowledged: false,
    });

    // Steps 1 & 2 auto-satisfied when oar-antigravity-local is available!
    expect(onlineSnap.steps[0]?.satisfied).toBe(true);
    expect(onlineSnap.steps[0]?.autoDetected).toBe(true);
    expect(onlineSnap.steps[1]?.satisfied).toBe(true);
    expect(onlineSnap.steps[1]?.autoDetected).toBe(true);
    expect(onlineSnap.hasAnyVerifiedExecutionChannel).toBe(true);
    expect(onlineSnap.recommendedStepId).toBe("data_and_fee_boundary");

    const agyTool = onlineSnap.tools.find((t) => t.toolId === "oar-antigravity-local");
    const claudeTool = onlineSnap.tools.find((t) => t.toolId === "oar-claude-local");
    const codexTool = onlineSnap.tools.find((t) => t.toolId === "oar-codex-local");
    const cloudTool = onlineSnap.tools.find((t) => t.toolId === "cloud:deepseek");

    expect(agyTool?.failureCode).toBe("available");
    expect(agyTool?.feeMode).toBe("external_unobserved");
    expect(claudeTool?.failureCode).toBe("needs_login");
    expect(codexTool?.failureCode).toBe("not_installed");
    expect(cloudTool?.failureCode).toBe("missing_api_key");

    // Case B: Runner offline -> honestly reports runner_offline_unknown, never pretends available
    const offlineSnap = evaluateSetupChecklist({
      runnerStatus: {
        ...runnerOnlineStatus,
        runner_online: false,
      },
      aiProviders: {
        ...providersMissingKey,
        runner_online: false,
      },
    });
    expect(offlineSnap.connectivityCode).toBe("runner_offline_unknown");
    expect(offlineSnap.steps[0]?.satisfied).toBe(false);
    expect(offlineSnap.steps[1]?.satisfied).toBe(false);
    expect(offlineSnap.hasAnyVerifiedExecutionChannel).toBe(false);
    expect(
      offlineSnap.tools
        .filter((t) => t.channelKind === "authorized_cli_oar")
        .every((t) => t.failureCode === "runner_offline_unknown"),
    ).toBe(true);

    // Step persistence & resumability in bc_setup_wizard_step_v1
    expect(loadSetupWizardProgress(store)).toEqual(DEFAULT_SETUP_WIZARD_PROGRESS);
    saveSetupWizardProgress(
      {
        activeStepId: "data_and_fee_boundary",
        skipped: true,
        selectedToolId: "oar-antigravity-local",
        boundaryAcknowledged: true,
        updatedAt: "2026-12-06T03:00:00.000Z",
      },
      store,
    );
    expect(store.getItem(SETUP_WIZARD_STEP_STORAGE_KEY)).toBeTruthy();
    const resumed = loadSetupWizardProgress(store);
    expect(resumed.activeStepId).toBe("data_and_fee_boundary");
    expect(resumed.skipped).toBe(true);
    expect(resumed.boundaryAcknowledged).toBe(true);

    // Verify DeterministicSetupModal source anchors & honest fee/data copy
    const wizardSrc = fs.readFileSync(
      path.join(componentsRoot, "DeterministicSetupModal.tsx"),
      "utf8",
    );
    for (const token of [
      'data-testid="deterministic-setup-wizard"',
      'data-testid="skip-setup-wizard-btn"',
      "跳过设置，直接阅读与聊天",
      'data-testid="setup-reprobe-btn"',
      'data-testid="setup-data-path-card"',
      'data-testid="setup-fee-attribution-card"',
      'data-testid="setup-failure-taxonomy"',
      "no_platform_charge",
      "external_unobserved",
      "platform_metered",
      "not_installed",
      "needs_login",
      "missing_api_key",
      "runner_offline_unknown",
    ]) {
      expect(wizardSrc, `Missing token "${token}" in DeterministicSetupModal.tsx`).toContain(
        token,
      );
    }
  });

  it("6) BC15: verifies 1-click Minimalist Focus Mode decoupling (zero penalty/lock-in), reduced-motion detection, non-deceptive honesty disclaimers, and Vite bundle markers", () => {
    const store = createMemorySessionStorage();

    // Default Minimalist Mode MUST be false so all existing v11-v13 camp views remain intact
    expect(loadMinimalistMode(store)).toBe(false);
    saveMinimalistMode(true, store);
    expect(store.getItem(MINIMALIST_MODE_STORAGE_KEY)).toBe("1");
    expect(loadMinimalistMode(store)).toBe(true);
    saveMinimalistMode(false, store);
    expect(store.getItem(MINIMALIST_MODE_STORAGE_KEY)).toBe("0");
    expect(loadMinimalistMode(store)).toBe(false);

    // Reduced-motion detection honors prefers-reduced-motion: reduce
    expect(
      detectPrefersReducedMotion((q) => ({
        matches: q === "(prefers-reduced-motion: reduce)",
      })),
    ).toBe(true);
    expect(detectPrefersReducedMotion(() => ({ matches: false }))).toBe(false);
    expect(detectPrefersReducedMotion(null)).toBe(false);

    // Turning Minimalist Mode ON while viewing Camp cleanly switches back to IM with zero loss
    expect(resolveSectionAfterMinimalistToggle("camp", true)).toBe("im");
    expect(resolveSectionAfterMinimalistToggle("im", true)).toBe("im");
    expect(resolveSectionAfterMinimalistToggle("plaza", true)).toBe("plaza");
    expect(resolveSectionAfterMinimalistToggle("workspace", true)).toBe("workspace");
    expect(resolveSectionAfterMinimalistToggle("camp", false)).toBe("camp");

    // Verify GlobalRail 1-click toggle, Plaza preservation & 3D camp decoupling
    const railSrc = fs.readFileSync(
      path.join(componentsRoot, "GlobalRail.tsx"),
      "utf8",
    );
    expect(railSrc).toContain('data-testid="toggle-minimalist-mode-btn"');
    expect(railSrc).toContain('data-testid="rail-plaza"');
    expect(railSrc).not.toContain('data-testid="rail-camp"');

    // Verify ImStage, WorkspaceStage, PlazaStage hide optional gamification when minimalistMode is ON
    const imSrc = fs.readFileSync(path.join(componentsRoot, "ImStage.tsx"), "utf8");
    expect(imSrc).toContain("minimalistMode");
    expect(imSrc).not.toContain('data-testid="toggle-camp-pip-btn"');
    expect(imSrc).toContain('data-testid="msg-delivery-status"');
    expect(imSrc).toContain('data-testid="task-stage-badge"');
    expect(imSrc).toContain('data-testid="composer-draft-saved-hint"');

    const plazaSrc = fs.readFileSync(
      path.join(componentsRoot, "PlazaStage.tsx"),
      "utf8",
    );
    expect(plazaSrc).toContain("!minimalistMode && (post.screening?.enabled");
    expect(plazaSrc).toContain('data-testid="plaza-saved-filter-btn"');
    expect(plazaSrc).toContain('data-testid="return-previous-thread-btn"');

    // BC15 honesty disclaimer text is kept in ux-state; the v3.0 office no longer
    // shows any reputation or costume layer, so there is nothing to disclaim there.
    const expectedDisclaimer =
      "说明：角色头衔、装扮与工坊星火仅作协作记录与趣味反馈展示，不代表底层模型能力提升，也不等同于任务已获人工验收。可随时在左侧栏切换「简洁模式」关闭。";
    expect(BC15_HONESTY_DISCLAIMER_TEXT).toBe(expectedDisclaimer);
    const officeSrc = fs.readFileSync(path.join(componentsRoot, "OfficeStage.tsx"), "utf8");
    for (const removed of ["声望", "星火", "Tier"]) {
      expect(officeSrc).not.toContain(removed);
    }

    // Verify built Vite bundle includes all BC03 / BC07 / BC15 markers
    const assetsDir = path.join(webRoot, "dist/client/assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const jsAssets = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js"));
    expect(jsAssets.length).toBeGreaterThanOrEqual(1);
    const combinedJs = jsAssets
      .map((name) => fs.readFileSync(path.join(assetsDir, name), "utf8"))
      .join("\n");

    for (const marker of [
      "deterministic-setup-wizard",
      "skip-setup-wizard-btn",
      "toggle-minimalist-mode-btn",
      "bc_thread_drafts_v1",
      "bc_setup_wizard_step_v1",
      "bc_minimalist_mode_v1",
      "plaza-saved-filter-btn",
      "return-previous-thread-btn",
      "task-stage-badge",
      "msg-delivery-status",
      "mobile-back-to-threads-btn",
      "mobile-im-chat-active",
      "mobile-im-list-active",
    ]) {
      expect(combinedJs, `Missing bundle marker: ${marker}`).toContain(marker);
    }
  });

  it("7) BC07 Mobile 390x844 Responsive Single-Pane Layout: verifies @media (max-width: 768px) bottom rail, IM drill-down back button, and 100vw inspector drawer", () => {
    const appSrc = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    const imSrc = fs.readFileSync(path.join(componentsRoot, "ImStage.tsx"), "utf8");
    const stylesSrc = fs.readFileSync(path.join(clientRoot, "styles.css"), "utf8");

    // 1. App.tsx tracks mobileImView ("threads" | "chat") and sets mobile shell state classes
    expect(appSrc).toContain('useState<"threads" | "chat">("chat")');
    expect(appSrc).toContain("mobile-im-chat-active");
    expect(appSrc).toContain("mobile-im-list-active");
    expect(appSrc).toContain("onMobileBackToThreads");

    // 2. ImStage.tsx provides mobile back-to-threads button in header
    expect(imSrc).toContain('data-testid="mobile-back-to-threads-btn"');
    expect(imSrc).toContain("← 会话");
    expect(imSrc).toContain("bc-im-stage");

    // 3. styles.css defines @media (max-width: 768px) single-pane layout + 56px bottom nav + 100vw fixed drawer
    expect(stylesSrc).toContain("@media (max-width: 768px)");
    const mobileBlockIdx = stylesSrc.indexOf("@media (max-width: 768px)");
    expect(mobileBlockIdx).toBeGreaterThan(-1);
    const mobileCss = stylesSrc.slice(mobileBlockIdx);

    expect(mobileCss).toContain("flex-direction: column;");
    expect(mobileCss).toContain("height: 56px;");
    expect(mobileCss).toContain("flex-direction: row;");
    expect(mobileCss).toContain(".bc-shell.mobile-im-chat-active .bc-sidebar");
    expect(mobileCss).toContain(".bc-shell.mobile-im-list-active .bc-im-stage");
    expect(mobileCss).toContain('[data-testid="inspector-drawer"]');
    expect(mobileCss).toContain("position: fixed;");
    expect(mobileCss).toContain("inset: 0 0 56px 0;");
    expect(mobileCss).toContain("width: 100vw;");
    expect(mobileCss).toContain("max-width: 100vw;");

    // 4. Built CSS asset also includes @media (max-width:768px) and 100vw mobile drawer rules
    const assetsDir = path.join(webRoot, "dist/client/assets");
    expect(fs.existsSync(assetsDir)).toBe(true);
    const cssAssets = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith(".css"));
    expect(cssAssets.length).toBeGreaterThanOrEqual(1);
    const combinedCss = cssAssets
      .map((name) => fs.readFileSync(path.join(assetsDir, name), "utf8"))
      .join("\n");
    expect(combinedCss).toMatch(
      /@media\s*\((?:max-width:\s*768px|width\s*<=\s*768px)\)/,
    );
    expect(combinedCss).toContain("mobile-im-chat-active");
    expect(combinedCss).toContain("mobile-im-list-active");
    expect(combinedCss).toContain("100vw");
  });
});
