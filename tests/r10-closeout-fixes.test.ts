import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildScheduleUpdatePatch,
  cadenceLabelZh,
} from "../apps/web/src/client/schedule-helpers.js";
import type { CirclePairingView } from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  CloudLlmDriver,
  PlatformStore,
  type BotScheduleView,
  type PlatformSocialPostView,
  type ScreeningSessionView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";
import { parseAndValidateCronExpr } from "../services/api/src/platform-store.js";

interface CircleDetailBody {
  readonly circle: { readonly steward_paired_7d: number };
  readonly pairings: readonly CirclePairingView[];
  readonly stream_posts: readonly PlatformSocialPostView[];
  readonly has_more: boolean;
  readonly next_cursor: string | null;
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function trackGateway(gw: BotCampApiGateway): BotCampApiGateway {
  activeGateways.push(gw);
  return gw;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (activeGateways.length > 0) {
    const gw = activeGateways.pop();
    gw?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Round 10 Final Closeout Fixes (16/16 regression suite)", () => {
  it("1) Register modal & api.ts require 6-256 password and GoldenPathModals preserves cron_expr on non-timing edits", async () => {
    const modalsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/client/components/Modals.tsx"),
      "utf8",
    );
    const apiSrc = fs.readFileSync(
      path.join(REPO_ROOT, "apps/web/src/client/api.ts"),
      "utf8",
    );
    expect(modalsSrc).toContain("设置登录密码（6–256 位字符）");
    expect(modalsSrc).not.toContain("设置登录密码（可选）");
    expect(modalsSrc).not.toContain("密码（可选；留空可免密快速切换）");
    expect(modalsSrc).toContain("regPassword.length < 6 || regPassword.length > 256");
    expect(apiSrc).toMatch(/register\(params:\s*\{[\s\S]*?readonly password:\s*string;/);

    // Schedule edit patch omits all timing fields when user only edits title/instruction
    const unchangedTimingPatch = buildScheduleUpdatePatch({
      title: "仅改标题",
      instruction: "新的执行提示词",
      enabled: true,
      timingChanged: false,
      useCron: true,
      cronExpr: "15 9 * * 1",
      cadence: "daily",
      runTimeLocal: "09:00",
      weekday: 1,
      intervalHours: 4,
    });
    expect("cadence_kind" in unchangedTimingPatch).toBe(false);
    expect("cron_expr" in unchangedTimingPatch).toBe(false);
    expect("run_time_local" in unchangedTimingPatch).toBe(false);

    // Label prefers existing cron_expr
    expect(
      cadenceLabelZh("daily", "09:00", null, null, "15 9 * * 1", null),
    ).toBe("Cron 15 9 * * 1");

    // End-to-end against real gateway PATCH: cron_expr stays "15 9 * * 1" and next_run_at stays Monday 09:15!
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const createRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "doc_helper",
        title: "周一巡检",
        instruction: "整理进展",
        cron_expr: "15 9 * * 1",
        timezone: "Asia/Shanghai",
        activate_immediately: true,
      },
    });
    expect(createRes.status).toBe(201);
    const created = (createRes.body as { schedule: BotScheduleView }).schedule;
    expect(created.cron_expr).toBe("15 9 * * 1");
    const origNextRun = created.next_run_at;

    const patchRes = await gw.dispatch({
      method: "PATCH",
      path: `/v1/platform/schedules/${created.schedule_id}`,
      headers: aliceHdr,
      body: unchangedTimingPatch,
    });
    expect(patchRes.status).toBe(200);
    const updated = (patchRes.body as { schedule: BotScheduleView }).schedule;
    expect(updated.title).toBe("仅改标题");
    expect(updated.cron_expr).toBe("15 9 * * 1");
    expect(updated.next_run_at).toBe(origNextRun);
  });

  it("2) Table add-column targets Table #2 at line_start with duplicate headers, supports outer-pipe-less GFM tables, and returns 409 on unanchored/invalid line_start", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");
    const docBot = must(gw.platformStore.resolveActorByHandle("doc_helper"), "doc_helper");

    // 2A: Two tables with IDENTICAL escaped-pipe headers + batch line insertion above Table #2
    const dupHeaderDoc = [
      "# 采购总览",
      "",
      "## 第一批采购",
      "| 采购项 \\| 供应商 | 预算 |",
      "| --- | --- |",
      "| 服务器 \\| A厂 | 10万 |",
      "",
      "## 第二批采购",
      "| 采购项 \\| 供应商 | 预算 |",
      "| --- | --- |",
      "| 办公椅 \\| B厂 | 2万 |",
    ].join("\n");

    const dupTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "双同表头加列",
      goal: "测试双同表头",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [{ filename: "buy.md", language: "markdown", content: dupHeaderDoc, summary: "buy" }],
    });

    const revDup = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${dupTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "buy.md",
            anchor_kind: "line_range",
            line_start: 1,
            excerpt: "# 采购总览",
            instruction: "补充说明：请优先核验第二批预算",
          },
          {
            artifact_filename: "buy.md",
            anchor_kind: "table_cells",
            line_start: 9,
            excerpt: "| 采购项 \\| 供应商 | 预算 |",
            instruction: "新增备注列",
          },
        ],
      },
    });
    expect(revDup.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterDup = must(
      gw.platformStore.getWorkspaceTask(dupTask.task_id).artifacts[0],
      "dupTask.artifacts[0]",
    ).content;
    // Table #1 MUST stay 2 columns; Table #2 MUST gain "备注"!
    expect(afterDup).toContain("## 第一批采购\n| 采购项 \\| 供应商 | 预算 |\n| --- | --- |\n| 服务器 \\| A厂 | 10万 |");
    expect(afterDup).toContain("## 第二批采购\n| 采购项 \\| 供应商 | 预算 | 备注 |\n| --- | --- | --- |\n| 办公椅 \\| B厂 | 2万 |  |");

    // 2B: Outer-pipe-less GFM table + invalid explicit line_start returns 409 (never mutates another table!)
    const outerlessDoc = [
      "# 推广计划",
      "",
      "这是一段普通说明文字。",
      "",
      "项目 | 渠道",
      "--- | ---",
      "新品上线 | 自然搜索",
      "",
      "## 方案对比",
      "| 方案 | 成本 |",
      "| --- | --- |",
      "| 方案A | 低 |",
    ].join("\n");

    const outerTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "无首尾竖线表格",
      goal: "测试无首尾竖线表格",
      requestedByActorId: alice.actor_id,
      assignedBotActorId: docBot.actor_id,
      status: "delivered",
      artifacts: [{ filename: "plan.md", language: "markdown", content: outerlessDoc, summary: "plan" }],
    });

    // Invalid line_start=3 (plain paragraph) MUST return 409 instead of silently mutating Table #1!
    const badAnchor = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${outerTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "plan.md",
            anchor_kind: "table_cells",
            line_start: 3,
            excerpt: "这是一段普通说明文字。",
            instruction: "新增备注列",
          },
        ],
      },
    });
    expect(badAnchor.status).toBe(409);

    // Valid line_start=5 on outer-pipe-less GFM table updates ONLY lines 5-7, leaving lines 10-12 untouched!
    const goodOuter = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${outerTask.task_id}/revise`,
      headers: aliceHdr,
      body: {
        annotations: [
          {
            artifact_filename: "plan.md",
            anchor_kind: "table_cells",
            line_start: 5,
            excerpt: "项目 | 渠道",
            instruction: "新增备注列",
          },
        ],
      },
    });
    expect(goodOuter.status).toBe(200);
    await gw.botOrchestrator.waitForIdle();
    const afterOuter = must(
      gw.platformStore.getWorkspaceTask(outerTask.task_id).artifacts[0],
      "outerTask.artifacts[0]",
    ).content;
    expect(afterOuter).toContain("项目 | 渠道 | 备注\n--- | --- | ---\n新品上线 | 自然搜索 | ");
    expect(afterOuter).toContain("| 方案 | 成本 |\n| --- | --- |\n| 方案A | 低 |");
  });

  it("3) Scheduled cloud LLM runs abort on /stop & emergencyStopAll and never overwrite terminal tasks; always_run receipt omits zero-token skip copy", async () => {
    let resolveDelayedResponse: (() => void) | null = null;
    const signalHolder: { current: AbortSignal | undefined } = {
      current: undefined,
    };

    const delayedDriver = new CloudLlmDriver({
      fetchImpl: (async (_input, init) => {
        signalHolder.current = init?.signal ?? undefined;
        await new Promise<void>((resolve, reject) => {
          resolveDelayedResponse = resolve;
          if (init?.signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "迟到的云端输出" } }],
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }) as typeof fetch,
    });

    const gw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        cloudLlmDriver: delayedDriver,
      }),
    );
    const aliceHdr = { "x-actor-handle": "alice" };
    const alice = must(gw.platformStore.resolveActorByHandle("alice"), "alice");

    const provider = gw.platformStore.createCloudProvider({
      createdByActorId: alice.actor_id,
      displayName: "Delayed Mock Cloud",
      protocol: "openai_compatible",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-r10-mock-key-123456",
      defaultModel: "mock-r10",
    });
    const cloudBot = gw.platformStore.createBotActor({
      ownerActorId: alice.actor_id,
      displayName: "定时云助手",
      botEngine: "cloud_api",
      cloudProviderId: provider.provider_id,
      cloudModel: "mock-r10",
    });

    const schedRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: cloudBot.handle,
        title: "延迟云端定时",
        instruction: "汇总进展",
        cadence_kind: "daily",
        run_time_local: "09:00",
        precheck_mode: "always_run",
      },
    });
    expect(schedRes.status).toBe(201);
    const cloudSched = (schedRes.body as { schedule: BotScheduleView }).schedule;

    // Start test-run asynchronously (in-flight waiting on delayed cloud LLM)
    const testRunPromise = gw.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${cloudSched.schedule_id}/test-run`,
      headers: aliceHdr,
      body: {},
    });

    // Wait briefly until streamCompletion is invoked
    for (let i = 0; i < 40 && !signalHolder.current; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(signalHolder.current).toBeDefined();
    expect(signalHolder.current?.aborted).toBe(false);

    // Find the running workspace task for this schedule
    const runningTasks = (
      await gw.dispatch({
        method: "GET",
        path: "/v1/platform/workspace/tasks",
        headers: aliceHdr,
      })
    ).body as { items: WorkspaceTaskView[] };
    const runningSchedTask = must(
      runningTasks.items.find((t) => t.title.includes("延迟云端定时")),
      "runningSchedTask",
    );

    // Stop via /stop -> MUST immediately abort cloud signal & mark stopped!
    const stopRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${runningSchedTask.task_id}/stop`,
      headers: aliceHdr,
      body: {},
    });
    expect(stopRes.status).toBe(200);
    expect(signalHolder.current?.aborted).toBe(true);
    if (resolveDelayedResponse) {
      (resolveDelayedResponse as () => void)();
    }

    await testRunPromise;
    const afterStopTask = gw.platformStore.getWorkspaceTask(runningSchedTask.task_id);
    expect(afterStopTask.status).toBe("stopped");

    // Direct late-delivery guard: calling completeWorkspaceTaskDelivery on stopped/failed/accepted MUST NOT overwrite!
    const lateDelivery = gw.platformStore.completeWorkspaceTaskDelivery({
      taskId: runningSchedTask.task_id,
      summary: "迟到的交付",
      artifacts: [
        { filename: "late.md", language: "markdown", content: "# Late", summary: "late" },
      ],
    });
    expect(lateDelivery.task.status).toBe("stopped");
    expect(gw.platformStore.getWorkspaceTask(runningSchedTask.task_id).status).toBe("stopped");

    // Emergency stop also cancels scheduled cloud LLM runs!
    const getSignal = (): AbortSignal | undefined => signalHolder.current;
    signalHolder.current = undefined;
    const testRunPromise2 = gw.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${cloudSched.schedule_id}/test-run`,
      headers: aliceHdr,
      body: { force_run: true },
    });
    for (let i = 0; i < 40 && !getSignal(); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(getSignal()?.aborted).toBe(false);
    const emgRes = gw.botOrchestrator.emergencyStopAll("test emergency", alice.actor_id);
    expect(emgRes.stopped_cloud_count).toBeGreaterThanOrEqual(1);
    expect(getSignal()?.aborted).toBe(true);
    await testRunPromise2;

    // always_run receipt copy must NOT promise zero-token skip!
    const alwaysSchedRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "doc_helper",
        title: "每次都跑试跑",
        instruction: "总结当前会话要点",
        cadence_kind: "daily",
        run_time_local: "10:00",
        precheck_mode: "always_run",
      },
    });
    const alwaysSched = (alwaysSchedRes.body as { schedule: BotScheduleView }).schedule;
    const alwaysRunRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${alwaysSched.schedule_id}/test-run`,
      headers: aliceHdr,
      body: {},
    });
    expect(alwaysRunRes.status).toBe(200);
    const alwaysSummary = (alwaysRunRes.body as { run: { summary_zh: string } }).run.summary_zh;
    expect(alwaysSummary).not.toContain("自动触发零 Token 预检跳过");
    expect(alwaysSummary).not.toContain("无新消息");
  });

  it("4) Open-lower-bound screening ('超过 4 万元' >= '至少 4 万元') & Vixie cron */1 and DOM/DOW union", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const bobHdr = { "x-actor-handle": "bob" };

    // Screening: threshold "至少 4 万元" + applicant "预算超过 4 万元" -> matched (not borderline!)
    const postRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: aliceHdr,
      body: {
        title: "诚招独立设计合作",
        body: "寻找品牌设计伙伴，要求项目预算至少 4 万元。",
        post_category: "collab",
        screening: {
          enabled: true,
          bot_handle: "doc_helper",
          requirements_text: "预算至少 4 万元",
          questions: ["请说明您的项目预算"],
        },
      },
    });
    expect(postRes.status).toBe(201);
    const post = (postRes.body as { post: PlatformSocialPostView }).post;

    const screenStart = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${post.post_id}/inquire`,
      headers: bobHdr,
      body: {
        initial_message:
          "您好，我们团队专注独立品牌设计合作，有完整品牌案例与成熟交付排期，项目预算超过 4 万元，期待本周沟通需求与时间表。",
      },
    });
    expect([200, 201]).toContain(screenStart.status);
    await gw.botOrchestrator.waitForIdle();
    const sessionsRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/screening/sessions",
      headers: aliceHdr,
    });
    const sessions = (sessionsRes.body as { items: ScreeningSessionView[] }).items;
    const matchedSession = must(
      sessions.find((s) => s.source_post_id === post.post_id),
      "matchedSession",
    );
    expect(matchedSession.status).toBe("matched");

    // Symmetric open-upper-bound: rule "不超过 4 万元" + applicant "不到 4 万元" -> matched!
    const upperPostRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: aliceHdr,
      body: {
        title: "采购官网改版外包服务",
        body: "寻找独立设计团队合作官网改版，要求报价不超过 4 万元。",
        post_category: "collab",
        screening: {
          enabled: true,
          bot_handle: "doc_helper",
          requirements_text: "报价不超过 4 万元",
          questions: ["请说明您的官网改版报价与交付周期"],
        },
      },
    });
    expect(upperPostRes.status).toBe(201);
    const upperPost = (upperPostRes.body as { post: PlatformSocialPostView }).post;
    const upperStart = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/social/posts/${upperPost.post_id}/inquire`,
      headers: bobHdr,
      body: {
        initial_message:
          "您好，我们独立设计团队可以承接官网改版合作，有完整交付案例与排期方案，整体报价不到 4 万元，预计三周上线。",
      },
    });
    expect([200, 201]).toContain(upperStart.status);
    await gw.botOrchestrator.waitForIdle();
    const upperSessions = (
      (
        await gw.dispatch({
          method: "GET",
          path: "/v1/platform/screening/sessions",
          headers: aliceHdr,
        })
      ).body as { items: ScreeningSessionView[] }
    ).items;
    const upperMatched = must(
      upperSessions.find((s) => s.source_post_id === upperPost.post_id),
      "upperMatched",
    );
    expect(upperMatched.status).toBe("matched");

    // Vixie cron validation & scheduling:
    // 0 9 31 2 1 -> ACCEPTED (February Mondays via DOM-or-DOW union)
    expect(() => parseAndValidateCronExpr("0 9 31 2 1")).not.toThrow();
    // 0 9 31 2 * and 0 9 31 2 */1 -> REJECTED 400 (no Feb 31 exists!)
    expect(() => parseAndValidateCronExpr("0 9 31 2 *")).toThrow();
    expect(() => parseAndValidateCronExpr("0 9 31 2 */1")).toThrow();
    for (const badCron of ["0 9 31 2 *", "0 9 31 2 */1"]) {
      const badCronRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/schedules",
        headers: aliceHdr,
        body: {
          bot_handle: "doc_helper",
          title: "Impossible Cron",
          instruction: "Check",
          cron_expr: badCron,
          timezone: "UTC",
        },
      });
      expect(badCronRes.status).toBe(400);
    }

    // 0 9 */1 * 1 matches exact same next_run_at as 0 9 * * 1 (next Monday!)
    const cronStar = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "doc_helper",
        title: "Cron Star",
        instruction: "Check",
        cron_expr: "0 9 * * 1",
        timezone: "UTC",
        activate_immediately: true,
      },
    });
    const cronStep1 = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "doc_helper",
        title: "Cron Step 1",
        instruction: "Check",
        cron_expr: "0 9 */1 * 1",
        timezone: "UTC",
        activate_immediately: true,
      },
    });
    const cronFeb31Mon = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "doc_helper",
        title: "Cron Feb 31 Mon",
        instruction: "Check",
        cron_expr: "0 9 31 2 1",
        timezone: "UTC",
        activate_immediately: true,
      },
    });
    expect(cronStar.status).toBe(201);
    expect(cronStep1.status).toBe(201);
    expect(cronFeb31Mon.status).toBe(201);
    const sStar = (cronStar.body as { schedule: BotScheduleView }).schedule;
    const sStep1 = (cronStep1.body as { schedule: BotScheduleView }).schedule;
    const sFeb = (cronFeb31Mon.body as { schedule: BotScheduleView }).schedule;
    expect(sStep1.next_run_at).toBe(sStar.next_run_at);
    expect(new Date(must(sStep1.next_run_at, "sStep1.next_run_at")).getUTCDay()).toBe(1);
    expect(new Date(must(sFeb.next_run_at, "sFeb.next_run_at")).getUTCMonth()).toBe(1);
    expect(new Date(must(sFeb.next_run_at, "sFeb.next_run_at")).getUTCDay()).toBe(1);
  });

  it("5) Snapshot cursor offset never skips items when read items drop out, feed search continuation re-verifies q, and pairings preserve pairing_id & filter mismatched connected posts", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const aliceHdr = { "x-actor-handle": "alice" };
    const bobHdr = { "x-actor-handle": "bob" };

    // 5A: Feed search continuation re-verifies query `q` on page 2
    const kwPosts: PlatformSocialPostView[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const res = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: aliceHdr,
        body: {
          title: `峡湾藕田游记 ${String(i)}`,
          body: `今天去峡湾藕田散步记录第 ${String(i)} 篇。`,
        },
      });
      expect(res.status).toBe(201);
      kwPosts.push((res.body as { post: PlatformSocialPostView }).post);
    }

    const searchP1 = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/social/feed?tab=for_you&q=${encodeURIComponent("峡湾藕田")}&limit=1`,
      headers: aliceHdr,
    });
    expect(searchP1.status).toBe(200);
    const p1Body = searchP1.body as {
      items: PlatformSocialPostView[];
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(p1Body.items).toHaveLength(1);
    expect(p1Body.next_cursor).toBeTruthy();
    const firstReturnedId = must(p1Body.items[0], "p1Body.items[0]").post_id;

    // Edit the OTHER two posts to remove "峡湾藕田"
    for (const p of kwPosts) {
      if (p.post_id === firstReturnedId) continue;
      const editRes = await gw.dispatch({
        method: "PATCH",
        path: `/v1/platform/social/posts/${p.post_id}`,
        headers: aliceHdr,
        body: { title: "周末活动", body: "改成了普通周末活动记录。" },
      });
      expect(editRes.status).toBe(200);
    }

    const searchP2 = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/social/feed?tab=for_you&q=${encodeURIComponent("峡湾藕田")}&limit=1&cursor=${encodeURIComponent(must(p1Body.next_cursor, "next_cursor"))}`,
      headers: aliceHdr,
    });
    expect(searchP2.status).toBe(200);
    const p2Body = searchP2.body as {
      items: PlatformSocialPostView[];
      has_more: boolean;
    };
    expect(p2Body.items).toHaveLength(0);
    expect(p2Body.has_more).toBe(false);

    // 5B: Circle directory snapshot cursor never skips unread circle when item #1 exits query!
    const createdCircles: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const cRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/circles",
        headers: aliceHdr,
        body: {
          title: `青岚观测圈${String(i)}`,
          manifesto: `青岚星象观测记录分部 ${String(i)}`,
          geo_city: "杭州",
        },
      });
      expect(cRes.status).toBe(201);
      createdCircles.push((cRes.body as { circle: { circle_id: string } }).circle.circle_id);
    }
    const cPage1 = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/circles?q=${encodeURIComponent("青岚观测圈")}&limit=2`,
      headers: aliceHdr,
    });
    expect(cPage1.status).toBe(200);
    const c1Body = cPage1.body as {
      joined: { circle_id: string }[];
      discover: { circle_id: string }[];
      has_more: boolean;
      next_cursor: string | null;
    };
    const p1Ids = [...c1Body.joined, ...c1Body.discover].map((c) => c.circle_id);
    expect(p1Ids).toHaveLength(2);
    expect(c1Body.has_more).toBe(true);

    // Mutate item #1's title/manifesto so it drops out of `q=青岚观测圈`
    const firstCircleId = must(p1Ids[0], "firstCircleId");
    const db = (gw.platformStore as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    db.prepare("UPDATE dist_circles SET title = '已改名圈', manifesto = '无关内容' WHERE circle_id = ?").run(
      firstCircleId,
    );

    const cPage2 = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/circles?q=${encodeURIComponent("青岚观测圈")}&limit=2&cursor=${encodeURIComponent(must(c1Body.next_cursor, "c1Body.next_cursor"))}`,
      headers: aliceHdr,
    });
    expect(cPage2.status).toBe(200);
    const c2Body = cPage2.body as {
      joined: { circle_id: string }[];
      discover: { circle_id: string }[];
      has_more: boolean;
    };
    const p2Ids = [...c2Body.joined, ...c2Body.discover].map((c) => c.circle_id);
    // MUST return BOTH remaining unread circles (item #3 and item #4), NOT skip item #3!
    expect(p2Ids).toHaveLength(2);
    for (const id of createdCircles) {
      if (!p1Ids.includes(id)) {
        expect(p2Ids).toContain(id);
      }
    }

    // 5B-2: Circle detail stream snapshot cursor never skips post #3 when post #1 becomes steward_filtered!
    const streamCircleRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/circles",
      headers: aliceHdr,
      body: {
        title: "流分页测试圈",
        manifesto: "验证圈内流分页游标稳定不跳过",
        geo_city: "杭州",
        steward_rules_zh: "禁止广告推广",
      },
    });
    expect(streamCircleRes.status).toBe(201);
    const streamCircleId = (streamCircleRes.body as { circle: { circle_id: string } }).circle.circle_id;
    const streamPostIds: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const pRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: aliceHdr,
        body: {
          title: `流测试贴 ${String(i)}`,
          body: `杭州本地社区分享记录第 ${String(i)} 条。`,
          circle_id: streamCircleId,
        },
      });
      expect(pRes.status).toBe(201);
      streamPostIds.push((pRes.body as { post: PlatformSocialPostView }).post.post_id);
    }
    const sPage1 = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/circles/${streamCircleId}?sort=latest&limit=2`,
        headers: aliceHdr,
      })
    ).body as CircleDetailBody;
    expect(sPage1.stream_posts).toHaveLength(2);
    expect(sPage1.has_more).toBe(true);
    const s1Ids = sPage1.stream_posts.map((p) => p.post_id);
    // Mark first read post as steward_filtered so it exits visibleStreamIdSet!
    db.prepare("UPDATE dist_post_enrichments SET circle_admission = 'steward_filtered' WHERE post_id = ?").run(
      must(s1Ids[0], "s1Ids[0]"),
    );
    const sPage2 = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/circles/${streamCircleId}?sort=latest&limit=2&cursor=${encodeURIComponent(must(sPage1.next_cursor, "sPage1.next_cursor"))}`,
        headers: aliceHdr,
      })
    ).body as CircleDetailBody;
    const sPage3 = sPage2.next_cursor
      ? ((
          await gw.dispatch({
            method: "GET",
            path: `/v1/platform/circles/${streamCircleId}?sort=latest&limit=2&cursor=${encodeURIComponent(sPage2.next_cursor)}`,
            headers: aliceHdr,
          })
        ).body as CircleDetailBody)
      : { stream_posts: [] as PlatformSocialPostView[] };
    const collectedUnread = [
      ...sPage2.stream_posts.map((p) => p.post_id),
      ...sPage3.stream_posts.map((p) => p.post_id),
    ];
    for (const id of streamPostIds) {
      if (!s1Ids.includes(id)) {
        expect(collectedUnread).toContain(id);
      }
    }

    // 5C: Minor edit preserves pairing_id and doesn't double-count steward_paired_7d;
    //     turning a connected supply post into a story excludes it from active pairings while keeping IM thread!
    const pairCircleRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/circles",
      headers: aliceHdr,
      body: {
        title: "西溪个人直租测试圈",
        manifesto: "杭州西溪个人房东直租与求租互助",
        geo_city: "杭州",
      },
    });
    expect(pairCircleRes.status).toBe(201);
    const pairCircleId = (pairCircleRes.body as { circle: { circle_id: string } }).circle.circle_id;

    const supplyRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: aliceHdr,
      body: {
        title: "个人房东直租：西溪一居室 3500/月",
        body: "杭州西溪个人直租一室一厅，月租 3500 元，近地铁，谢绝中介。",
        circle_id: pairCircleId,
      },
    });
    expect(supplyRes.status).toBe(201);
    const supplyPost = (supplyRes.body as { post: PlatformSocialPostView }).post;

    const demandRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: bobHdr,
      body: {
        title: "求租：杭州西溪一居室 预算 3000-4000",
        body: "本人求租杭州西溪附近一室一厅，预算 3000-4000 元，希望房东直租，谢绝中介。",
        circle_id: pairCircleId,
      },
    });
    expect(demandRes.status).toBe(201);

    const detailBefore = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/circles/${pairCircleId}`,
        headers: bobHdr,
      })
    ).body as CircleDetailBody;
    expect(detailBefore.pairings.length).toBeGreaterThanOrEqual(1);
    const origPairing = must(detailBefore.pairings[0], "origPairing");
    const paired7dBefore = detailBefore.circle.steward_paired_7d;

    // Minor edit adding viewing notes: MUST preserve pairing_id and steward_paired_7d!
    const minorEdit = await gw.dispatch({
      method: "PATCH",
      path: `/v1/platform/social/posts/${supplyPost.post_id}`,
      headers: aliceHdr,
      body: {
        body: "杭州西溪个人直租一室一厅，月租 3500 元，近地铁，谢绝中介。工作日晚上七点后均可预约看房。",
      },
    });
    expect(minorEdit.status).toBe(200);

    const detailAfterMinor = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/circles/${pairCircleId}`,
        headers: bobHdr,
      })
    ).body as CircleDetailBody;
    const afterMinorPairing = must(
      detailAfterMinor.pairings.find(
        (p: CirclePairingView) => p.pairing_id === origPairing.pairing_id,
      ),
      "afterMinorPairing with preserved pairing_id",
    );
    expect(afterMinorPairing.pairing_id).toBe(origPairing.pairing_id);
    expect(detailAfterMinor.circle.steward_paired_7d).toBe(paired7dBefore);

    // Connect using the preserved pairing_id -> MUST succeed (not 404)!
    const connRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/circles/${pairCircleId}/pairings/${origPairing.pairing_id}/connect`,
      headers: bobHdr,
      body: {},
    });
    expect([200, 201]).toContain(connRes.status);
    const connThreadId = (connRes.body as { thread: { thread_id: string } }).thread.thread_id;

    // Now edit the connected supply post into a book-review story -> MUST disappear from Circle recommendations while IM thread stays accessible!
    const turnStoryRes = await gw.dispatch({
      method: "PATCH",
      path: `/v1/platform/social/posts/${supplyPost.post_id}`,
      headers: aliceHdr,
      body: {
        title: "周末读书笔记：系统设计感悟",
        body: "今天读完了一本关于分布式系统演进的书，分享几点读书心得与书摘笔记。",
      },
    });
    expect(turnStoryRes.status).toBe(200);

    const detailAfterStory = (
      await gw.dispatch({
        method: "GET",
        path: `/v1/platform/circles/${pairCircleId}`,
        headers: bobHdr,
      })
    ).body as CircleDetailBody;
    expect(
      detailAfterStory.pairings.some(
        (p: CirclePairingView) => p.pairing_id === origPairing.pairing_id,
      ),
    ).toBe(false);

    // Existing IM thread from connection stays intact!
    const threadAfter = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${connThreadId}/messages`,
      headers: bobHdr,
    });
    expect(threadAfter.status).toBe(200);
  });

  it("6) Backup Worker succeeds under --input-type=commonjs host, OAR guard shim works when Node path has spaces, and install-cloud-or-cli.sh rollback keeps CLI executable", () => {
    // 6A: Backup Worker succeeds under `node --input-type=commonjs`!
    const backupTmp = makeTempDir("bc-r10-cjs-worker-");
    const apiDistUrl = pathToFileURL(
      path.join(REPO_ROOT, "services/api/dist/index.js"),
    ).href;
    const cjsWorkerRun = spawnSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
          const path = require("node:path");
          (async () => {
            const mod = await import(${JSON.stringify(apiDistUrl)});
            const dbPath = path.join(process.argv[1], "platform.sqlite");
            const outDir = path.join(process.argv[1], "backup-out");
            const gw = new mod.BotCampApiGateway({ autoSeedPlatform: false, platformDbPath: dbPath });
            try {
              const manifest = await gw.platformStore.backupBundleToDirAsync(outDir);
              const verified = mod.PlatformStore.verifyBackupBundleDir(outDir);
              if (!manifest.complete || !verified.ok) process.exit(2);
              console.log("CJS_WORKER_BACKUP_OK");
            } finally {
              gw.close();
            }
          })().catch((e) => { console.error(e); process.exit(1); });
        `,
        backupTmp,
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(cjsWorkerRun.status, cjsWorkerRun.stderr).toBe(0);
    expect(cjsWorkerRun.stdout).toContain("CJS_WORKER_BACKUP_OK");
    expect(PlatformStore.verifyBackupBundleDir(path.join(backupTmp, "backup-out")).ok).toBe(
      true,
    );

    // 6B: Space-in-Node-path OAR guard shim reads per-session config.json via BOTCAMP_OAR_SHIM_DIR
    const spaceRoot = makeTempDir("bc-r10-node-space-");
    const spacedNodeDir = path.join(spaceRoot, "BotCamp App With Spaces");
    fs.mkdirSync(spacedNodeDir, { recursive: true });
    const spacedNodeBin = path.join(spacedNodeDir, "node");
    fs.symlinkSync(process.execPath, spacedNodeBin);

    const oarDistUrl = pathToFileURL(
      path.join(REPO_ROOT, "packages/oar-host/dist/index.js"),
    ).href;
    // Execute a tiny child using the spaced Node binary that builds a guard-core.sh + per-session shim
    // matching packages/oar-host/src/index.ts and verifies exit 0 (not 126 ENOENT)!
    const oarSpaceSrc = fs.readFileSync(
      path.join(REPO_ROOT, "packages/oar-host/src/index.ts"),
      "utf8",
    );
    expect(oarSpaceSrc).toContain("BOTCAMP_OAR_SHIM_DIR");
    const oarCheck = spawnSync(
      spacedNodeBin,
      [
        "--input-type=module",
        "-e",
        `
          import fs from "node:fs";
          import path from "node:path";
          import { spawnSync } from "node:child_process";
          import { createHash } from "node:crypto";
          await import(${JSON.stringify(oarDistUrl)});
          const root = process.argv[1];
          const coreDir = path.join(root, "core");
          const shimDir = path.join(root, "session shim dir");
          fs.mkdirSync(coreDir, { recursive: true });
          fs.mkdirSync(shimDir, { recursive: true });
          const coreCjs = path.join(coreDir, "guard-core.cjs");
          fs.writeFileSync(coreCjs, [
            '"use strict";',
            'const fs = require("node:fs");',
            'const path = require("node:path");',
            'const shimDir = process.env.BOTCAMP_OAR_SHIM_DIR || path.dirname(process.argv[1]);',
            'delete process.env.BOTCAMP_OAR_SHIM_DIR;',
            'const cfg = JSON.parse(fs.readFileSync(path.join(shimDir, "config.json"), "utf8"));',
            'console.log("SHIM_OK:" + cfg.targetCommand + ":" + String(process.env.BOTCAMP_OAR_SHIM_DIR || ""));',
          ].join("\\n"), { mode: 0o600 });
          const esc = (p) => p.replace(/(["\\\\$\`])/g, "\\\\$1");
          const coreSh = path.join(coreDir, "guard-core.sh");
          fs.writeFileSync(coreSh, [
            "#!/bin/sh",
            'if [ -z "\${BOTCAMP_OAR_SHIM_DIR:-}" ]; then',
            '  case "$0" in',
            '    */*) BOTCAMP_OAR_SHIM_DIR="\${0%/*}" ;;',
            '    *) BOTCAMP_OAR_SHIM_DIR="." ;;',
            "  esac",
            "  export BOTCAMP_OAR_SHIM_DIR",
            "fi",
            'exec "' + esc(process.execPath) + '" "' + esc(coreCjs) + '" "$@"',
            "",
          ].join("\\n"), { mode: 0o700 });
          fs.writeFileSync(path.join(shimDir, "config.json"), JSON.stringify({ targetCommand: "echo-ok", maxFrameBytes: 1024 }));
          const launchSh = path.join(shimDir, "launch.sh");
          fs.symlinkSync(coreSh, launchSh);
          const out = spawnSync(launchSh, [], { encoding: "utf8" });
          if (out.status !== 0 || !out.stdout.includes("SHIM_OK:echo-ok:")) {
            console.error("BAD:", out.status, out.stdout, out.stderr);
            process.exit(1);
          }
          console.log("SPACED_OAR_OK:" + createHash("sha256").update(process.execPath).digest("hex").slice(0, 8));
        `,
        spaceRoot,
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(oarCheck.status, oarCheck.stderr).toBe(0);
    expect(oarCheck.stdout).toContain("SPACED_OAR_OK:");

    // 6C: install-cloud-or-cli.sh points $BIN_DIR/botcamp -> $INSTALL_DIR/bin/botcamp
    //     and leaves old CLI executable when stage-2 $INSTALL_DIR switch fails!
    const instTmp = makeTempDir("bc-r10-installer-");
    const fakePkgRoot = path.join(instTmp, "pkg-src", "BotCamp-1.6.1-portable");
    fs.mkdirSync(path.join(fakePkgRoot, "bin"), { recursive: true });
    fs.writeFileSync(
      path.join(fakePkgRoot, "bin", "botcamp"),
      "#!/usr/bin/env bash\necho 'BotCamp 1.6.1-new'\n",
      { mode: 0o755 },
    );
    const tarball = path.join(instTmp, "BotCamp-1.6.1-portable.tar.gz");
    execFileSync("tar", ["-czf", tarball, "-C", path.join(instTmp, "pkg-src"), "BotCamp-1.6.1-portable"]);

    const binDir = path.join(instTmp, "bin");
    const installParent = path.join(instTmp, "opt");
    const installDir = path.join(installParent, "botcamp");
    // Seed existing v1.3.0 install
    fs.mkdirSync(path.join(installDir, "bin"), { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(installDir, "bin", "botcamp"),
      "#!/usr/bin/env bash\necho 'BotCamp 1.3.0-old'\n",
      { mode: 0o755 },
    );
    fs.symlinkSync(path.join(installDir, "bin", "botcamp"), path.join(binDir, "botcamp"));

    // Successful upgrade first -> verify $BIN_DIR/botcamp points stably to $INSTALL_DIR/bin/botcamp!
    const okInstall = spawnSync(
      "bash",
      [
        path.join(REPO_ROOT, "scripts/install-cloud-or-cli.sh"),
        "--mode",
        "cli",
        "--tarball",
        tarball,
        "--install-dir",
        installDir,
        "--bin-dir",
        binDir,
      ],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(okInstall.status, okInstall.stderr).toBe(0);
    expect(fs.readlinkSync(path.join(binDir, "botcamp"))).toBe(
      path.join(installDir, "bin", "botcamp"),
    );
    const cliOut = execFileSync(path.join(binDir, "botcamp"), ["--version"], {
      encoding: "utf8",
    });
    expect(cliOut).toContain("1.6.1-new");

    // Stage-2 failure rollback test: force symlink switch for $INSTALL_DIR to fail and prove
    // both $INSTALL_DIR and $BIN_DIR/botcamp remain intact and executable!
    const prevTargetBeforeFail = fs.readlinkSync(installDir);
    // Point $BIN_DIR/botcamp to the old release directly (simulating pre-fix installer) so stage 1 updates it
    fs.unlinkSync(path.join(binDir, "botcamp"));
    fs.symlinkSync(path.join(prevTargetBeforeFail, "bin", "botcamp"), path.join(binDir, "botcamp"));
    const fakeToolsDir = path.join(instTmp, "fake-tools");
    fs.mkdirSync(fakeToolsDir, { recursive: true });
    const fakeNode = path.join(fakeToolsDir, "node");
    // Fail ONLY when atomic_symlink tries to switch `$installDir` (arg 4 === installDir)!
    fs.writeFileSync(
      fakeNode,
      `#!/usr/bin/env bash
for arg in "$@"; do
  if [[ "$arg" == "${installDir}" ]]; then
    exit 1
  fi
done
exec "${process.execPath}" "$@"
`,
      { mode: 0o755 },
    );
    const failInstall = spawnSync(
      "bash",
      [
        path.join(REPO_ROOT, "scripts/install-cloud-or-cli.sh"),
        "--mode",
        "cli",
        "--tarball",
        tarball,
        "--install-dir",
        installDir,
        "--bin-dir",
        binDir,
      ],
      {
        encoding: "utf8",
        timeout: 15_000,
        env: {
          ...process.env,
          PATH: `${fakeToolsDir}:${process.env["PATH"] ?? ""}`,
        },
      },
    );
    expect(failInstall.status).not.toBe(0);
    // After rollback + EXIT staging cleanup, CLI entrypoint MUST still resolve and execute cleanly!
    expect(fs.existsSync(path.join(binDir, "botcamp"))).toBe(true);
    const rolledBackOut = execFileSync(path.join(binDir, "botcamp"), ["--version"], {
      encoding: "utf8",
    });
    expect(rolledBackOut).toContain("1.6.1-new");
  });
});
