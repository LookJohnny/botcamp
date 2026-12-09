import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type PlatformMessageView,
  type PlatformSocialPostView,
  type ScreeningSessionView,
  type SocialProfileDetailView,
  type SwitchableAccountView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDbPath(prefix: string): string {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), `botcamp-v10-s3-${prefix}-`),
  );
  tempDirs.push(dir);
  return path.join(dir, "platform.sqlite");
}

function collectSourceFiles(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v1.0 Step U3 (TASK-V10-STEP3): Universal Community Seed & De-Geekified UI", () => {
  it("1) idempotently seeds everyday community accounts, flagship canteen/service/hiking posts, and @alice's matched vs mismatched contrast cases across restarts", async () => {
    const dbPath = createTempDbPath("seed-idempotent");
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    // 1. Check seeded accounts & bots
    const accountsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/auth/accounts",
    });
    expect(accountsRes.status).toBe(200);
    const accountsBody = accountsRes.body as {
      readonly humans: readonly SwitchableAccountView[];
      readonly bots: readonly SwitchableAccountView[];
    };
    const humanHandles = accountsBody.humans.map((h) => h.handle);
    const botHandles = accountsBody.bots.map((b) => b.handle);

    expect(humanHandles).toEqual(
      expect.arrayContaining([
        "alice",
        "laozhang",
        "lijie",
        "wangshifu",
        "suqing",
        "ajie",
      ]),
    );
    expect(botHandles).toEqual(
      expect.arrayContaining([
        "guide",
        "screening_helper",
        "laozhang_hr",
        "suqing_desk",
      ]),
    );

    const laozhangAcc = accountsBody.humans.find((h) => h.handle === "laozhang");
    const lijieAcc = accountsBody.humans.find((h) => h.handle === "lijie");
    const wangAcc = accountsBody.humans.find((h) => h.handle === "wangshifu");
    expect(laozhangAcc?.is_demo_account).toBe(true);
    expect(lijieAcc?.is_demo_account).toBe(true);
    expect(wangAcc?.is_demo_account).toBe(true);

    // 2. Login as default demo account @alice
    const aliceLogin = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/auth/login",
      body: { handle: "alice" },
    });
    expect(aliceLogin.status).toBe(200);
    const aliceToken = (aliceLogin.body as { readonly session_token: string })
      .session_token;
    const aliceHeaders = { authorization: `Bearer ${aliceToken}` };

    // 3. Verify @suqing profile has gatekeeper enabled with @suqing_desk
    const suqingRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/profiles/suqing",
      headers: aliceHeaders,
    });
    expect(suqingRes.status).toBe(200);
    const suqingProfile = suqingRes.body as SocialProfileDetailView;
    expect(suqingProfile.gatekeeper?.enabled).toBe(true);
    expect(suqingProfile.gatekeeper?.bot_handle).toBe("suqing_desk");

    // 4. Verify Plaza feed top posts are everyday lifestyle/hiring showcase posts
    const feedRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you",
      headers: aliceHeaders,
    });
    expect(feedRes.status).toBe(200);
    const feedItems = (
      feedRes.body as { readonly items: readonly PlatformSocialPostView[] }
    ).items;
    expect(feedItems.length).toBeGreaterThanOrEqual(4);

    const topFourTitles = feedItems.slice(0, 4).map((p) => p.title);
    expect(topFourTitles[0]).toContain("200 人电子厂食堂大锅饭快炒主厨");
    expect(
      topFourTitles.some((t) => t.includes("150 人员工餐厅诚招大锅菜主厨")),
    ).toBe(true);
    expect(
      topFourTitles.some((t) => t.includes("婚礼纪实与领证跟拍")),
    ).toBe(true);
    expect(topFourTitles.some((t) => t.includes("莫干山竹海"))).toBe(true);

    const laozhangPost = feedItems.find(
      (p) => p.post_id === "post_u3_laozhang_canteen_chef",
    );
    expect(laozhangPost?.post_category).toBe("hiring");
    expect(laozhangPost?.screening?.enabled).toBe(true);
    expect(laozhangPost?.screening?.bot?.handle).toBe("laozhang_hr");

    const alicePost = feedItems.find(
      (p) => p.post_id === "post_u3_alice_park_canteen_chef",
    );
    expect(alicePost?.screening?.enabled).toBe(true);
    expect(alicePost?.screening?.inquiry_count).toBeGreaterThanOrEqual(2);
    expect(alicePost?.screening?.matched_count).toBeGreaterThanOrEqual(1);

    // 5. Verify category filter returns hiring & event posts cleanly
    const hiringFeed = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you&category=hiring",
      headers: aliceHeaders,
    });
    expect(hiringFeed.status).toBe(200);
    const hiringPosts = (
      hiringFeed.body as { readonly items: readonly PlatformSocialPostView[] }
    ).items;
    expect(hiringPosts.every((p) => p.post_category === "hiring")).toBe(true);
    expect(hiringPosts.length).toBeGreaterThanOrEqual(2);

    // 6. Verify @alice out-of-the-box screening sessions contain @wangshifu (matched) & @lijie (mismatched)
    const scrRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/screening/sessions?role=host",
      headers: aliceHeaders,
    });
    expect(scrRes.status).toBe(200);
    const scrBody = scrRes.body as {
      readonly items: readonly ScreeningSessionView[];
      readonly matched_count: number;
      readonly mismatched_count: number;
    };
    expect(scrBody.matched_count).toBeGreaterThanOrEqual(1);
    expect(scrBody.mismatched_count).toBeGreaterThanOrEqual(1);

    const wangSession = scrBody.items.find(
      (s) => s.applicant.handle === "wangshifu",
    );
    const lijieSession = scrBody.items.find(
      (s) => s.applicant.handle === "lijie",
    );

    expect(wangSession).toBeDefined();
    expect(wangSession?.status).toBe("matched");
    expect(wangSession?.match_score ?? 0).toBeGreaterThanOrEqual(90);
    expect(wangSession?.reason_summary).toContain("大锅菜");

    expect(lijieSession).toBeDefined();
    expect(lijieSession?.status).toBe("mismatched");
    expect(lijieSession?.match_score ?? 100).toBeLessThanOrEqual(40);
    expect(lijieSession?.reason_summary).toContain("月子餐");

    // Verify seeded screening conversation messages exist
    const wangThreadId = wangSession?.thread_id ?? "";
    const wangMsgsRes = await gw1.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${wangThreadId}/messages`,
      headers: aliceHeaders,
    });
    expect(wangMsgsRes.status).toBe(200);
    const wangMsgs = (
      wangMsgsRes.body as { readonly messages: readonly PlatformMessageView[] }
    ).messages;
    expect(wangMsgs.length).toBe(3);

    // 7. Re-open gateway on same DB and confirm 100% idempotency (zero duplicate posts/sessions/messages)
    const initialFeedCount = feedItems.length;
    const initialScrCount = scrBody.items.length;
    gw1.close();
    activeGateways.pop();

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);

    const feedRes2 = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed?tab=for_you",
      headers: aliceHeaders,
    });
    expect(feedRes2.status).toBe(200);
    expect(
      (feedRes2.body as { readonly items: readonly PlatformSocialPostView[] })
        .items.length,
    ).toBe(initialFeedCount);

    const scrRes2 = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/screening/sessions?role=host",
      headers: aliceHeaders,
    });
    expect(scrRes2.status).toBe(200);
    expect(
      (scrRes2.body as { readonly items: readonly ScreeningSessionView[] })
        .items.length,
    ).toBe(initialScrCount);

    const wangMsgsRes2 = await gw2.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${wangThreadId}/messages`,
      headers: aliceHeaders,
    });
    expect(wangMsgsRes2.status).toBe(200);
    expect(
      (wangMsgsRes2.body as { readonly messages: readonly PlatformMessageView[] })
        .messages.length,
    ).toBe(3);
  });

  it("2) verifies Step U3 de-geekified UI anchors, title, clean-room boundaries, and built dist output", () => {
    const repoRoot = process.cwd();
    const webRoot = path.join(repoRoot, "apps/web");
    const clientRoot = path.join(webRoot, "src/client");

    // 1. Page title updated to universal platform brand
    const indexHtml = fs.readFileSync(path.join(webRoot, "index.html"), "utf8");
    expect(indexHtml).toContain(
      "<title>BotCamp · 以人为主的 AI 初筛与社交协作平台</title>",
    );

    // 2. Clean-room & sessionStorage invariants across all web client source files
    const clientFiles = collectSourceFiles(clientRoot);
    expect(clientFiles.length).toBeGreaterThanOrEqual(8);
    for (const filePath of clientFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content).not.toMatch(/from\s+["']node:/);
      expect(content).not.toContain("@botcamp/oar-host");
      expect(content).not.toContain("@botiverse/oar");
      expect(content).not.toContain("packages-optional");
      expect(content).not.toContain("pr_alice");
      expect(content).not.toContain("dom_alice_work");
    }

    const apiSource = fs.readFileSync(path.join(clientRoot, "api.ts"), "utf8");
    expect(apiSource).toContain("window.sessionStorage");
    expect(apiSource).not.toContain("localStorage");

    // 3. Verify all Step U3 interactive UI anchors exist in their exact components
    const globalRail = fs.readFileSync(
      path.join(clientRoot, "components/GlobalRail.tsx"),
      "utf8",
    );
    expect(globalRail).toContain('data-testid="open-guide-btn"');
    expect(globalRail).toContain("对接中心");
    expect(globalRail).toContain("人脉助理");

    const imStage = fs.readFileSync(
      path.join(clientRoot, "components/ImStage.tsx"),
      "utf8",
    );
    for (const anchor of [
      "guide-onboarding-card",
      "guide-try-mismatch-btn",
      "guide-try-match-btn",
      "guide-go-adopt-btn",
      "guide-prefill-create-btn",
      "guide-go-post-btn",
      "screening-thread-bar",
      "thread-takeover-btn",
      "toggle-dev-header-btn",
      "bind-project-dir-btn",
      "group-collab-mode-btn",
    ]) {
      expect(imStage).toContain(`data-testid="${anchor}"`);
    }

    const plazaStage = fs.readFileSync(
      path.join(clientRoot, "components/PlazaStage.tsx"),
      "utf8",
    );
    expect(plazaStage).toContain('data-testid="plaza-screening-toggle"');
    expect(plazaStage).toContain('data-testid="post-inquire-btn"');

    const directoryStage = fs.readFileSync(
      path.join(clientRoot, "components/DirectoryStage.tsx"),
      "utf8",
    );
    expect(directoryStage).toContain('data-testid="quick-adopt-bot-btn"');
    expect(directoryStage).toContain("bot-template-card-");

    const inspectorDrawer = fs.readFileSync(
      path.join(clientRoot, "components/InspectorDrawer.tsx"),
      "utf8",
    );
    expect(inspectorDrawer).toContain('data-testid="toggle-my-gatekeeper-btn"');
    expect(inspectorDrawer).toContain('data-testid="profile-inquire-btn"');

    const workspaceStage = fs.readFileSync(
      path.join(clientRoot, "components/WorkspaceStage.tsx"),
      "utf8",
    );
    for (const anchor of [
      "tab-screening-center",
      "tab-dev-workspace",
      "screening-takeover-btn",
      "screening-decline-btn",
    ]) {
      expect(workspaceStage).toContain(`data-testid="${anchor}"`);
    }

    // 4. Verify Vite dist bundle when built
    const distIndexPath = path.join(webRoot, "dist/client/index.html");
    if (fs.existsSync(distIndexPath)) {
      const distHtml = fs.readFileSync(distIndexPath, "utf8");
      expect(distHtml).toContain(
        "<title>BotCamp · 以人为主的 AI 初筛与社交协作平台</title>",
      );
      expect(distHtml).not.toMatch(/https?:\/\//i);
    }
  });
});
