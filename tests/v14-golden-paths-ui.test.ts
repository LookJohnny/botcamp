import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ArtifactAnnotationItem,
  BotScheduleTestRunResponse,
  BotScheduleView,
  ReviseTaskInput,
  RunnerPairExchangeResult,
  RunnerPairIntentCreated,
  RunnerPairIntentView,
  SocialPostView,
  TaskToBotPromoteResponse,
  TemplateInstantiateResponse,
  TemplatePreviewResponse,
  WorkspaceTask,
} from "../apps/web/src/client/types.js";
import {
  BotCampApiGateway,
  type PlatformMessageView,
} from "../services/api/src/index.js";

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

const activeGateways: BotCampApiGateway[] = [];

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
});

describe("TASK-V14-FRONTEND-WIRING: First-Edition Three Golden Paths UI, Web API Client, Clean-Room, Responsive & Vite Bundle Verification", () => {
  const repoRoot = process.cwd();
  const webRoot = path.join(repoRoot, "apps/web");
  const clientRoot = path.join(webRoot, "src/client");
  const componentsRoot = path.join(clientRoot, "components");

  it("1) enforces strict clean-room rules across all v1.4 web client files (zero node:*, packages-optional, localStorage, or external URLs)", () => {
    const allClientFiles = collectFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allClientFiles.length).toBeGreaterThanOrEqual(24);

    for (const filePath of allClientFiles) {
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `node:* import in ${filePath}`).not.toMatch(
        /from\s+["']node:/,
      );
      expect(src, `packages-optional in ${filePath}`).not.toContain(
        "packages-optional",
      );
      expect(src, `@botcamp/oar-host in ${filePath}`).not.toContain(
        "@botcamp/oar-host",
      );
      expect(src, `@botiverse/oar in ${filePath}`).not.toContain(
        "@botiverse/oar",
      );
      expect(src, `localStorage in ${filePath}`).not.toContain("localStorage");
    }

    const apiSrc = fs.readFileSync(path.join(clientRoot, "api.ts"), "utf8");
    expect(apiSrc).toContain("window.sessionStorage");
    for (const methodName of [
      "createRunnerPairIntent(",
      "getRunnerPairIntent(",
      "exchangeRunnerPairCode(",
      "reviseTask(",
      "promoteTaskToBot(",
      "previewTemplate(",
      "instantiateTemplate(",
      "listSchedules(",
      "createSchedule(",
      "testRunSchedule(",
      "updateSchedule(",
    ]) {
      expect(apiSrc).toContain(methodName);
    }

    const v14ComponentFiles = [
      path.join(componentsRoot, "ArtifactAnnotatableViewer.tsx"),
      path.join(componentsRoot, "GoldenPathModals.tsx"),
      path.join(componentsRoot, "DeterministicSetupModal.tsx"),
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      path.join(componentsRoot, "ImStage.tsx"),
      path.join(componentsRoot, "PlazaStage.tsx"),
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      path.join(clientRoot, "App.tsx"),
    ];

    for (const filePath of v14ComponentFiles) {
      expect(fs.existsSync(filePath), `Missing ${filePath}`).toBe(true);
      const src = fs.readFileSync(filePath, "utf8");
      expect(src, `http(s):// found in ${filePath}`).not.toMatch(
        /https?:\/\//i,
      );
      expect(src, `localStorage found in ${filePath}`).not.toContain(
        "localStorage",
      );
    }
  });

  it("2) Golden Path 1: verifies QR + XXXX-XXXX Zero-Copy Pairing in DeterministicSetupModal and 4-mode Point-and-Revise ArtifactAnnotatableViewer wired into InspectorDrawer & App", async () => {
    const setupSrc = fs.readFileSync(
      path.join(componentsRoot, "DeterministicSetupModal.tsx"),
      "utf8",
    );
    for (const anchor of [
      "generate-pair-code-btn",
      "runner-pair-qr-svg",
      "runner-short-pair-code",
      "copy-pair-cli-btn",
      "runner-pair-claimed-banner",
    ]) {
      expect(setupSrc).toContain(`data-testid="${anchor}"`);
    }
    expect(setupSrc).toContain("platformApi.createRunnerPairIntent");
    expect(setupSrc).toContain("platformApi.getRunnerPairIntent");
    expect(setupSrc).toContain("3000");

    const annotatorSrc = fs.readFileSync(
      path.join(componentsRoot, "ArtifactAnnotatableViewer.tsx"),
      "utf8",
    );
    for (const anchor of [
      'data-testid="artifact-annotatable-viewer"',
      'data-testid="viewer-mode-rich"',
      'data-testid="selection-annotate-trigger"',
      "block-annotate-btn-",
      'data-testid="viewer-table-grid"',
      'data-testid="viewer-html-design-mode"',
      'data-testid="toggle-html-design-mode-btn"',
      'data-testid="viewer-mode-changes"',
      'data-testid="viewer-mode-source"',
      'data-testid="inline-annotation-popover"',
      'data-testid="inline-annotation-input"',
      'data-testid="add-annotation-pin-btn"',
      'data-testid="submit-single-annotation-btn"',
      'data-testid="annotation-batch-bar"',
      'data-testid="submit-batch-annotations-btn"',
    ]) {
      expect(annotatorSrc).toContain(anchor);
    }
    expect(annotatorSrc).toContain("export interface ArtifactInlineAnnotation");
    expect(annotatorSrc).toContain("export interface AnnotatableDraftPin");
    expect(annotatorSrc).toContain("👆 点选元素修改（已开启）");
    expect(annotatorSrc).toContain("💬 改选中这句");
    expect(annotatorSrc).toContain("💬 批注此段");

    const drawerSrc = fs.readFileSync(
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain("ArtifactAnnotatableViewer");
    expect(drawerSrc).toContain("previousContent={previousArtifactContent}");
    expect(drawerSrc).toContain("task.previous_artifacts");
    expect(drawerSrc).toContain("onSubmitAnnotations=");

    const appSrc = fs.readFileSync(path.join(clientRoot, "App.tsx"), "utf8");
    expect(appSrc).toContain("feedbackOrPayload: ReviseTaskInput");
    expect(appSrc).toContain(
      "platformApi.reviseTask(taskId, feedbackOrPayload)",
    );

    // End-to-end verification of UI contract shapes against BotCampApiGateway
    const gw = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gw);
    const aliceHeaders = { "x-actor-handle": "alice" };

    const pairRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: aliceHeaders,
      body: { device_label: "我的电脑 Runner" },
    });
    expect(pairRes.status).toBe(201);
    const pairCreated = pairRes.body as RunnerPairIntentCreated;
    expect(pairCreated.short_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(pairCreated.cli_command).toContain(pairCreated.short_code);

    const exchangeRes = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: {
        short_code: pairCreated.short_code,
        device_label: "我的电脑 Runner",
      },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResult;
    expect(exchanged.credential_token).toMatch(/^bcc_pair_/);

    const pollRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/runner/pair-intents/${pairCreated.pair_id}`,
      headers: aliceHeaders,
    });
    expect(pollRes.status).toBe(200);
    const claimedPoll = pollRes.body as RunnerPairIntentView;
    expect(claimedPoll.status).toBe("claimed");
    expect(claimedPoll.claimed_device_id).toBe(exchanged.device_id);

    const aliceActor = gw.platformStore.resolveActorByHandle("alice");
    const bot = gw.platformStore.createBotActor({
      ownerActorId: aliceActor?.actor_id ?? "act_alice",
      displayName: "精修写手",
      botEngine: "builtin",
    });
    const dm = gw.platformStore.createOrGetDirectThread(
      aliceActor?.actor_id ?? "act_alice",
      bot.handle,
    );
    const task = gw.platformStore.createWorkspaceTask({
      threadId: dm.thread.thread_id,
      title: "产品周报初稿",
      goal: "生成周报",
      requestedByActorId: aliceActor?.actor_id ?? "act_alice",
      assignedBotActorId: bot.actor_id,
      status: "delivered",
      summary: "v1 初稿",
      artifacts: [
        {
          filename: "weekly.md",
          language: "markdown",
          content: "# 周报\n\n原版第一段需要更精炼。\n",
          summary: "周报正文",
        },
      ],
    });

    const annotations: readonly ArtifactAnnotationItem[] = [
      {
        annotation_id: "ann_1",
        artifact_filename: "weekly.md",
        anchor_kind: "text_quote",
        excerpt: "原版第一段需要更精炼。",
        instruction: "改为「本周核心指标稳步增长 22%。」",
      },
    ];
    const revisePayload: ReviseTaskInput = {
      annotations,
      feedback: "请按批注精修",
    };
    const revRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${task.task_id}/revise`,
      headers: aliceHeaders,
      body: revisePayload,
    });
    expect(revRes.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();

    const updatedRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${task.task_id}`,
      headers: aliceHeaders,
    });
    const updatedTask = (updatedRes.body as { task: WorkspaceTask }).task;
    expect(updatedTask.revision).toBe(2);
    expect(updatedTask.previous_artifacts?.[0]?.content).toContain(
      "原版第一段需要更精炼。",
    );
    expect(updatedTask.artifacts[0]?.content).toContain(
      "本周核心指标稳步增长 22%。",
    );
  });

  it("3) Golden Path 2: verifies [📌 以后交给它] & [⏰ 设为定时任务] post-success UI anchors and promote + Zero-Token Precheck schedule loop", async () => {
    const imSrc = fs.readFileSync(
      path.join(componentsRoot, "ImStage.tsx"),
      "utf8",
    );
    const drawerSrc = fs.readFileSync(
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      "utf8",
    );
    const workspaceSrc = fs.readFileSync(
      path.join(componentsRoot, "WorkspaceStage.tsx"),
      "utf8",
    );
    const goldenModalsSrc = fs.readFileSync(
      path.join(componentsRoot, "GoldenPathModals.tsx"),
      "utf8",
    );

    for (const src of [imSrc, drawerSrc, workspaceSrc]) {
      expect(src).toContain('data-testid="promote-task-to-bot-btn"');
      expect(src).toContain('data-testid="schedule-from-task-btn"');
    }

    for (const modalAnchor of [
      'data-testid="promote-task-modal"',
      'data-testid="promote-mode-attach"',
      'data-testid="promote-mode-create"',
      'data-testid="promote-bot-name-input"',
      'data-testid="promote-trigger-hint-input"',
      'data-testid="confirm-promote-task-btn"',
      'data-testid="task-schedule-modal"',
      'data-testid="schedule-cadence-select"',
      'data-testid="schedule-time-input"',
      'data-testid="schedule-precheck-checkbox"',
      'data-testid="schedule-test-run-btn"',
      'data-testid="schedule-test-run-result"',
      'data-testid="schedule-activate-btn"',
      'data-testid="schedule-existing-list"',
      'data-testid="schedule-toggle-status-btn"',
    ]) {
      expect(goldenModalsSrc).toContain(modalAnchor);
    }
    expect(goldenModalsSrc).toContain("北京时间 (Asia/Shanghai)");
    expect(goldenModalsSrc).toContain("0 Token 智能省流跳过");

    const gw = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gw);
    const aliceHeaders = { "x-actor-handle": "alice" };
    const aliceActor = gw.platformStore.resolveActorByHandle("alice");

    const bot = gw.platformStore.createBotActor({
      ownerActorId: aliceActor?.actor_id ?? "act_alice",
      displayName: "巡检员",
      botEngine: "builtin",
    });
    const dm = gw.platformStore.createOrGetDirectThread(
      aliceActor?.actor_id ?? "act_alice",
      bot.handle,
    );
    const task = gw.platformStore.createWorkspaceTask({
      threadId: dm.thread.thread_id,
      title: "晨会阻塞项整理",
      goal: "汇总未解决风险并标出负责人",
      requestedByActorId: aliceActor?.actor_id ?? "act_alice",
      assignedBotActorId: bot.actor_id,
      status: "delivered",
      summary: "已完成",
      artifacts: [
        {
          filename: "daily-risk.md",
          language: "markdown",
          content: "# 风险汇总\n\n- 暂无阻塞\n",
          summary: "风险单",
        },
      ],
    });

    const promoteRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${task.task_id}/promote-to-bot`,
      headers: aliceHeaders,
      body: {
        mode: "create_bot",
        display_name: "晨会风险小管家",
        trigger_hint: "每天早上 9 点自动巡检",
      },
    });
    expect(promoteRes.status).toBe(201);
    const promoted = promoteRes.body as TaskToBotPromoteResponse;
    expect(promoted.bot.display_name).toBe("晨会风险小管家");

    const schedRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHeaders,
      body: {
        source_task_id: task.task_id,
        bot_handle: promoted.bot.handle,
        target_thread_id: dm.thread.thread_id,
        title: "工作日 09:00 风险巡检",
        instruction: "汇总新增风险并输出简报",
        cadence_kind: "weekdays",
        run_time_local: "09:00",
        timezone: "Asia/Shanghai",
        precheck_mode: "skip_if_unchanged",
        quiet_when_empty: true,
      },
    });
    expect(schedRes.status).toBe(201);
    const createdSched = (schedRes.body as { schedule: BotScheduleView })
      .schedule;
    expect(createdSched.status).toBe("paused");

    const run1Res = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${createdSched.schedule_id}/test-run`,
      headers: aliceHeaders,
      body: {},
    });
    expect(
      (run1Res.body as BotScheduleTestRunResponse).run.outcome,
    ).toBe("executed_succeeded");

    const run2Res = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${createdSched.schedule_id}/test-run`,
      headers: aliceHeaders,
      body: {},
    });
    const run2 = (run2Res.body as BotScheduleTestRunResponse).run;
    expect(run2.outcome).toBe("skipped_zero_token_precheck");
    expect(run2.tokens_used).toBe(0);
  });

  it("4) Golden Path 3: verifies [✨ 照这个做] template flow (Plaza + forwarded IM post), shared-bot-policy-banner, and non-owner 🔒 待 @owner 拍板 role-aware lock", async () => {
    const plazaSrc = fs.readFileSync(
      path.join(componentsRoot, "PlazaStage.tsx"),
      "utf8",
    );
    const imSrc = fs.readFileSync(
      path.join(componentsRoot, "ImStage.tsx"),
      "utf8",
    );
    const drawerSrc = fs.readFileSync(
      path.join(componentsRoot, "InspectorDrawer.tsx"),
      "utf8",
    );
    const goldenModalsSrc = fs.readFileSync(
      path.join(componentsRoot, "GoldenPathModals.tsx"),
      "utf8",
    );

    expect(plazaSrc).toContain('data-testid="try-this-template-btn"');
    expect(imSrc).toContain('data-testid="try-this-template-btn"');
    expect(imSrc).toContain('data-testid="shared-bot-policy-banner"');
    expect(drawerSrc).toContain('data-testid="shared-bot-policy-banner"');
    expect(imSrc).toContain(
      "🟢 群成员可直接请助理起草与提修改 · 🔒 确认写回/对外执行由负责人拍板",
    );
    expect(imSrc).toContain('data-testid="owner-only-approval-badge"');
    expect(drawerSrc).toContain('data-testid="owner-only-approval-badge"');
    expect(imSrc).toContain("🔒 待 @{task.authority_owner_handle} 拍板");

    expect(goldenModalsSrc).toContain(
      'data-testid="template-instantiate-modal"',
    );
    expect(goldenModalsSrc).toContain('data-testid="template-safety-banner"');
    expect(goldenModalsSrc).toContain("template-slot-input-");
    expect(goldenModalsSrc).toContain('data-testid="template-run-btn"');
    expect(goldenModalsSrc).toContain(
      "🛡️ 已自动剥离原作者账号凭据、私密文件与目录授权 · 使用你自己的身份与额度运行",
    );

    const gw = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gw);

    const feedRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/social/feed",
      headers: { "x-actor-handle": "bob" },
    });
    const feedItems = (feedRes.body as { items: readonly SocialPostView[] })
      .items;
    const tplPost = feedItems.find((p) => Boolean(p.reusable_template));
    expect(tplPost).toBeDefined();
    const tplId = tplPost?.reusable_template?.template_id ?? "";

    const previewRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/templates/${tplId}`,
    });
    const preview = previewRes.body as TemplatePreviewResponse;
    expect(preview.privacy_guarantee_zh).toContain("已剥离原作者账号凭据");

    const instRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/templates/${tplId}/instantiate`,
      headers: { "x-actor-handle": "bob" },
      body: { slot_values: { topic: "Bob 团队双周业务复盘" } },
    });
    const inst = instRes.body as TemplateInstantiateResponse;
    expect(inst.task.requested_by.handle).toBe("bob");
    expect(inst.task.artifacts.length).toBeGreaterThanOrEqual(1);

    // Forwarding that Plaza post into IM preserves `forwarded_post.reusable_template`
    const fwdRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${tplPost?.post_id ?? ""}/forward`,
      headers: { "x-actor-handle": "bob" },
      body: { target_handle: "alice", comment_body: "推荐这个模板" },
    });
    expect(fwdRes.status).toBe(201);
    const fwdMsg = (fwdRes.body as { message: PlatformMessageView }).message;
    expect(fwdMsg.forwarded_post?.reusable_template?.template_id).toBe(tplId);
  });

  it("5) verifies mobile responsive safety rules and built Vite client bundle markers for all Three Golden Paths", () => {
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
      "artifact-annotatable-viewer",
      "viewer-mode-rich",
      "viewer-table-grid",
      "viewer-html-design-mode",
      "viewer-mode-changes",
      "viewer-mode-source",
      "inline-annotation-popover",
      "annotation-batch-bar",
      "generate-pair-code-btn",
      "runner-short-pair-code",
      "promote-task-to-bot-btn",
      "promote-task-modal",
      "confirm-promote-task-btn",
      "schedule-from-task-btn",
      "task-schedule-modal",
      "schedule-test-run-btn",
      "schedule-activate-btn",
      "try-this-template-btn",
      "template-instantiate-modal",
      "template-run-btn",
      "shared-bot-policy-banner",
      "owner-only-approval-badge",
    ]) {
      expect(combinedJs, `Missing Vite bundle marker: ${marker}`).toContain(
        marker,
      );
    }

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
  });
});
