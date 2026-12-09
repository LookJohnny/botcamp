import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type CollabExecutionMode,
  type DeliverableVariantCandidate,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformThreadSummary,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

describe("TASK-V15-CLEAN-UI-BACKEND: Showcase Migration, No-Cache HTML & Variant Comparison API", () => {
  const activeGateways: BotCampApiGateway[] = [];
  const tempDirs: string[] = [];

  function createTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v15-${prefix}-`));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const gw of activeGateways.splice(0)) {
      gw.close();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("1) idempotently seeds thr_v15_product_showcase at top of @alice's threads across fresh & restarted SQLite DBs while preserving thr_hq_supergroup intact", async () => {
    const dir = createTempDir("showcase");
    const dbPath = path.join(dir, "platform.sqlite");

    // 1A. Fresh SQLite database startup
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const threadsRes1 = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
    });
    expect(threadsRes1.status).toBe(200);
    const threads1 = (
      threadsRes1.body as { items: readonly PlatformThreadSummary[] }
    ).items;

    // Showcase group sits at #1 in @alice's sidebar with zero fake unread spam
    const topThread = threads1[0];
    expect(topThread?.thread_id).toBe("thr_v15_product_showcase");
    expect(topThread?.title).toBe("📋 客户产品介绍与方案协作");
    expect(topThread?.subtitle).toBe(
      "拖入资料即可整理成方案 · 点击成果可直接划词或点表格修改",
    );
    expect(topThread?.avatar_emoji).toBe("📋");
    expect(topThread?.avatar_hue).toBe(208);
    expect(topThread?.pinned).toBe(true);
    expect(topThread?.unread_count).toBe(0);
    expect(topThread?.unread_mention_count).toBe(0);

    const memberHandles = topThread?.members.map((m) => m.handle) ?? [];
    expect(memberHandles).toEqual(
      expect.arrayContaining(["alice", "maya", "doc_helper", "data_helper"]),
    );

    const docHelper = gw1.platformStore.resolveActorByHandle("doc_helper");
    const dataHelper = gw1.platformStore.resolveActorByHandle("data_helper");
    expect(docHelper?.actor_id).toBe("act_bot_doc_writer");
    expect(docHelper?.display_name).toBe("小文 · 产品方案助手");
    expect(docHelper?.bot_engine).toBe("builtin");
    expect(dataHelper?.actor_id).toBe("act_bot_data_analyst");
    expect(dataHelper?.display_name).toBe("小数 · 对比评估助手");
    expect(dataHelper?.bot_engine).toBe("builtin");

    // Legacy developer group `thr_hq_supergroup` is unpinned below showcase, yet 100% intact!
    const hqThreadSummary = threads1.find(
      (t) => t.thread_id === "thr_hq_supergroup",
    );
    expect(hqThreadSummary).toBeDefined();
    expect(hqThreadSummary?.pinned).toBe(false);
    const hqMsgsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
      headers: aliceHeaders,
    });
    expect(hqMsgsRes.status).toBe(200);
    const hqMsgs = (
      hqMsgsRes.body as { messages: readonly PlatformMessageView[] }
    ).messages;
    expect(hqMsgs.length).toBe(5);
    expect(
      gw1.platformStore.getWorkspaceTask("wt_sse_reconnect_guard").status,
    ).toBe("waiting_approval");

    // Verify showcase messages & Deliverable Task `wt_v15_product_intro_01`
    const showcaseMsgsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
      headers: aliceHeaders,
    });
    expect(showcaseMsgsRes.status).toBe(200);
    const showcaseMsgs = (
      showcaseMsgsRes.body as { messages: readonly PlatformMessageView[] }
    ).messages;
    expect(showcaseMsgs.length).toBe(2);
    expect(showcaseMsgs[0]?.sender.handle).toBe("alice");
    expect(showcaseMsgs[0]?.attachments.map((a) => a.filename)).toEqual([
      "产品核心亮点纪要.md",
      "客户常见疑问FAQ.md",
      "Q3客户试点统计.csv",
    ]);

    const botShowcaseMsg = showcaseMsgs[1];
    expect(botShowcaseMsg?.sender.handle).toBe("doc_helper");
    expect(botShowcaseMsg?.body.split("\n").length).toBeLessThanOrEqual(2);
    expect(botShowcaseMsg?.body).not.toContain("###");

    const showcaseTask = botShowcaseMsg?.task_card;
    expect(showcaseTask?.task_id).toBe("wt_v15_product_intro_01");
    expect(showcaseTask?.status).toBe("delivered");
    expect(showcaseTask?.collab_execution_mode).toBe("compare_two");
    expect(showcaseTask?.selected_variant_id).toBe("var_a");
    expect(showcaseTask?.checked_items).toEqual([
      "章节完整性核对",
      "三份原始资料要点对齐",
      "季度试点效果表格核对",
    ]);
    expect(showcaseTask?.pending_confirmations).toEqual([
      "企业年框阶梯折扣比例（85折或8折）",
      "私有化部署首年驻场支持报价",
    ]);
    expect(showcaseTask?.variant_candidates?.length).toBe(2);
    expect(showcaseTask?.variant_candidates?.[0]?.variant_id).toBe("var_a");
    expect(showcaseTask?.variant_candidates?.[0]?.label).toBe(
      "方案 A · 简洁决策版",
    );
    expect(showcaseTask?.variant_candidates?.[0]?.content).toContain(
      "## 一句话价值主张",
    );
    expect(showcaseTask?.variant_candidates?.[0]?.content).toContain(
      "## 核心解决的三个痛点",
    );
    expect(showcaseTask?.variant_candidates?.[0]?.content).toContain(
      "| 评估维度 | 传统人工流程 | 使用本方案后 | 季度提升幅度 |",
    );
    expect(showcaseTask?.variant_candidates?.[0]?.content).toContain(
      "## 待确认商务条款",
    );
    expect(showcaseTask?.variant_candidates?.[1]?.variant_id).toBe("var_b");
    expect(showcaseTask?.variant_candidates?.[1]?.label).toBe(
      "方案 B · 详尽评估版",
    );

    // 1B. Close & reopen SQLite DB -> `ensureV15CleanShowcase()` runs idempotently with zero duplicate messages/tasks
    gw1.close();
    activeGateways.pop();

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);

    const threadsRes2 = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
    });
    const threads2 = (
      threadsRes2.body as { items: readonly PlatformThreadSummary[] }
    ).items;
    expect(threads2[0]?.thread_id).toBe("thr_v15_product_showcase");

    const showcaseMsgsRes2 = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
      headers: aliceHeaders,
    });
    const showcaseMsgs2 = (
      showcaseMsgsRes2.body as { messages: readonly PlatformMessageView[] }
    ).messages;
    expect(showcaseMsgs2.length).toBe(2);

    // 1C. Simulate upgrading an existing pre-v1.5 DB (where `thr_v15_product_showcase` is absent & `thr_hq_supergroup` was pinned)
    gw2.close();
    activeGateways.pop();
    const rawDb = new DatabaseSync(dbPath);
    try {
      rawDb.exec(
        "DELETE FROM im_messages WHERE thread_id = 'thr_v15_product_showcase'",
      );
      rawDb.exec(
        "DELETE FROM workspace_tasks WHERE task_id = 'wt_v15_product_intro_01'",
      );
      rawDb.exec(
        "DELETE FROM im_members WHERE thread_id = 'thr_v15_product_showcase'",
      );
      rawDb.exec(
        "DELETE FROM im_threads WHERE thread_id = 'thr_v15_product_showcase'",
      );
      rawDb.exec(
        "UPDATE im_members SET pinned = 1 WHERE thread_id = 'thr_hq_supergroup' AND actor_id = 'act_alice'",
      );
    } finally {
      rawDb.close();
    }

    const gw3 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw3);
    const threadsRes3 = await gw3.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
    });
    const threads3 = (
      threadsRes3.body as { items: readonly PlatformThreadSummary[] }
    ).items;
    expect(threads3[0]?.thread_id).toBe("thr_v15_product_showcase");
    expect(
      threads3.find((t) => t.thread_id === "thr_hq_supergroup")?.pinned,
    ).toBe(false);
  });

  it("2) serves GET / and GET /index.html with strict no-store cache-control header", async () => {
    const webDir = createTempDir("web-dist");
    fs.writeFileSync(
      path.join(webDir, "index.html"),
      "<!doctype html><html><head><title>BotCamp v1.5</title></head><body><div id=\"root\"></div></body></html>",
      "utf8",
    );

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      webClientDir: webDir,
    });
    activeGateways.push(gateway);

    const rootRes = await gateway.dispatch({
      method: "GET",
      path: "/",
    });
    expect(rootRes.status).toBe(200);
    expect(rootRes.contentType).toContain("text/html");
    expect(rootRes.headers?.["cache-control"]).toBe(
      "no-store, no-cache, must-revalidate",
    );
    expect(rootRes.headers?.["cache-control"]).toContain("no-store");

    const indexHtmlRes = await gateway.dispatch({
      method: "GET",
      path: "/index.html",
    });
    expect(indexHtmlRes.status).toBe(200);
    expect(indexHtmlRes.headers?.["cache-control"]).toBe(
      "no-store, no-cache, must-revalidate",
    );

    // Fallback public `index.html` also enforces no-store, no-cache, must-revalidate
    const emptyClientDir = createTempDir("empty-client");
    const fallbackGateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      webClientDir: emptyClientDir,
    });
    activeGateways.push(fallbackGateway);

    const fallbackRootRes = await fallbackGateway.dispatch({
      method: "GET",
      path: "/",
    });
    expect(fallbackRootRes.status).toBe(200);
    expect(fallbackRootRes.headers?.["cache-control"]).toBe(
      "no-store, no-cache, must-revalidate",
    );
  });

  it("3) executes collab_execution_mode='compare_two' & 'split_roles' and switches variants via POST /v1/platform/workspace/tasks/:taskId/select-variant", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    expect(aliceActor).not.toBeNull();

    const observedEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      aliceActor?.actor_id ?? "act_alice",
      (evt) => {
        observedEvents.push(evt);
      },
    );

    try {
      // 3A. Send message with `collab_execution_mode: "compare_two"`
      const sendRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
        headers: aliceHeaders,
        body: {
          body: "请帮我把春季老客户续费激励政策整理成两套方案对比",
          collab_execution_mode: "compare_two" satisfies CollabExecutionMode,
        },
      });
      expect(sendRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const msgsAfterCompare = (
        (
          await gateway.dispatch({
            method: "GET",
            path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
            headers: aliceHeaders,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      const latestBotMsg = msgsAfterCompare[msgsAfterCompare.length - 1];
      expect(latestBotMsg?.sender.kind).toBe("bot");
      expect(latestBotMsg?.body).not.toContain("###");
      expect(latestBotMsg?.body.split("\n").length).toBeLessThanOrEqual(2);

      const compareTask = latestBotMsg?.task_card;
      expect(compareTask).not.toBeNull();
      if (!compareTask) {
        throw new Error("Expected compare_two deliverable task card");
      }
      expect(compareTask.status).toBe("delivered");
      expect(compareTask.revision).toBe(1);
      expect(compareTask.collab_execution_mode).toBe("compare_two");
      expect(compareTask.selected_variant_id).toBe("var_a");
      expect(compareTask.checked_items).toEqual([
        "双方案独立生成完成",
        "要点完整性与格式核对",
      ]);
      expect(compareTask.pending_confirmations).toEqual([
        "请对比方案 A 与方案 B 并点选「采用这一版」",
      ]);
      const candidates: readonly DeliverableVariantCandidate[] =
        compareTask.variant_candidates ?? [];
      expect(candidates.length).toBe(2);
      expect(candidates[0]?.variant_id).toBe("var_a");
      expect(candidates[0]?.label).toBe("方案 A · 精炼直达版");
      expect(candidates[1]?.variant_id).toBe("var_b");
      expect(candidates[1]?.label).toBe("方案 B · 结构详尽版");
      expect(compareTask.artifacts[0]?.content).toBe(candidates[0]?.content);

      // 3B. Reject invalid / empty variant_id with 400 / 404
      const emptyVariantRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${compareTask.task_id}/select-variant`,
        headers: aliceHeaders,
        body: { variant_id: "" },
      });
      expect(emptyVariantRes.status).toBe(400);

      const unknownVariantRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${compareTask.task_id}/select-variant`,
        headers: aliceHeaders,
        body: { variant_id: "var_nonexistent" },
      });
      expect(unknownVariantRes.status).toBe(404);

      // 3C. Select `var_b` via `POST /v1/platform/workspace/tasks/:taskId/select-variant`
      observedEvents.length = 0;
      const selectRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${compareTask.task_id}/select-variant`,
        headers: aliceHeaders,
        body: { variant_id: "var_b" },
      });
      expect(selectRes.status).toBe(200);
      const selectedBody = selectRes.body as {
        task: WorkspaceTaskView;
        message: PlatformMessageView | null;
      };
      expect(selectedBody.task.selected_variant_id).toBe("var_b");
      expect(selectedBody.task.revision).toBe(2);
      expect(selectedBody.task.status).toBe("accepted");
      expect(selectedBody.task.pending_confirmations).toEqual([]);
      expect(selectedBody.task.previous_artifacts.length).toBe(1);
      expect(selectedBody.task.previous_artifacts[0]?.content).toBe(
        candidates[0]?.content,
      );
      expect(selectedBody.task.artifacts[0]?.content).toBe(
        candidates[1]?.content,
      );
      expect(selectedBody.message?.task_card?.selected_variant_id).toBe("var_b");
      expect(selectedBody.message?.task_card?.artifacts[0]?.content).toBe(
        candidates[1]?.content,
      );

      expect(
        observedEvents.some(
          (e) =>
            e.type === "workspace.task.updated" &&
            (e.payload as { action?: string }).action === "select_variant",
        ),
      ).toBe(true);
      expect(
        observedEvents.some(
          (e) =>
            e.type === "im.message.updated" &&
            (e.payload as { update_kind?: string }).update_kind ===
              "task_variant_selected",
        ),
      ).toBe(true);

      // 3D. Also verify `split_roles` mode & `updateWorkspaceTask` persistence
      const splitSendRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
        headers: aliceHeaders,
        body: {
          body: "把季度回访计划做成分工审校版清单",
          collab_execution_mode: "split_roles" satisfies CollabExecutionMode,
        },
      });
      expect(splitSendRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const msgsAfterSplit = (
        (
          await gateway.dispatch({
            method: "GET",
            path: "/v1/platform/im/threads/thr_v15_product_showcase/messages",
            headers: aliceHeaders,
          })
        ).body as { messages: readonly PlatformMessageView[] }
      ).messages;
      const splitTask = msgsAfterSplit[msgsAfterSplit.length - 1]?.task_card;
      expect(splitTask?.collab_execution_mode).toBe("split_roles");
      expect(splitTask?.checked_items).toEqual([
        "分工起草与交叉审校完成",
        "上下文与版本无冲突核对",
      ]);
      expect(splitTask?.reviews.length).toBeGreaterThanOrEqual(1);

      if (splitTask) {
        const patched = gateway.platformStore.updateWorkspaceTask(
          splitTask.task_id,
          {
            checkedItems: ["手工补充核对项"],
            pendingConfirmations: ["待确认发送时间"],
          },
        );
        expect(patched.checked_items).toEqual(["手工补充核对项"]);
        expect(patched.pending_confirmations).toEqual(["待确认发送时间"]);
      }
    } finally {
      unsub();
    }
  });

  it("4) enforces clean-room boundary across v1.5 backend files (zero optional package imports)", () => {
    const filesToCheck = [
      "services/api/src/index.ts",
      "services/api/src/platform-store.ts",
      "services/api/src/bot-orchestrator.ts",
      "services/api/src/platform-routes.ts",
    ];
    for (const rel of filesToCheck) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("packages-optional");
      expect(src).not.toContain("@botiverse/oar");
    }
    const selfSrc = fs.readFileSync(
      path.resolve(process.cwd(), "tests/v15-clean-ui-backend.test.ts"),
      "utf8",
    );
    expect(selfSrc).not.toMatch(/from\s+["'][^"']*packages-optional/);
  });
});
