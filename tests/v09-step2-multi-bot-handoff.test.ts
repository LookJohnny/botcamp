import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LocalBotJobWorker } from "../apps/runner/src/index.js";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  type PlatformMessageView,
  type PlatformThreadSummary,
  type WorkspaceTaskReviewView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v09-s2-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function createGatewayBridgeFetch(gateway: BotCampApiGateway): typeof fetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body !== undefined && init?.body !== null
          ? String(init.body)
          : undefined;
    const out = await gateway.handleRawHttpRequest({
      method: (init?.method ?? "GET").toUpperCase(),
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      ...(rawBody !== undefined ? { rawBody } : {}),
    });
    return new Response(
      typeof out.body === "string" ? out.body : JSON.stringify(out.body),
      {
        status: out.status,
        headers: {
          "content-type": out.contentType ?? "application/json; charset=utf-8",
        },
      },
    );
  };
}

async function sendRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
  families: readonly ("antigravity" | "claude" | "codex")[] = ["antigravity"],
): Promise<void> {
  const nowIso = new Date().toISOString();
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: families.map((family) => ({
        connector_id: `oar-${family}-local`,
        state: "available",
        runtime_installed: true,
        authenticated: true,
        model_ready: true,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控工作区副本隔离",
        adapter_version: "0.2.0",
        runtime_version: "1.6.0",
        observed_at: nowIso,
      })),
    },
  });
  expect(res.status).toBe(200);
}

function createChunkedSseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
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

describe("BotCamp v0.9 Step N2 (TASK-V09-STEP2): Multi-Bot Single-Hop Handoff & Collapsible Review Receipts (max_depth = 1)", () => {
  it("1) losslessly hot-migrates legacy SQLite DB, enforces CHECK (delegation_depth = 1), idempotently seeds @agy_reviewer into default group, and validates collab settings", async () => {
    const dbDir = createTempDir("legacy-n2");
    const legacyDbPath = path.join(dbDir, "platform.sqlite");
    const legacy = new DatabaseSync(legacyDbPath);
    const ts = "2026-12-01T10:00:00.000Z";
    try {
      legacy.exec(`
        CREATE TABLE platform_actors (
          actor_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
          avatar_hue INTEGER NOT NULL DEFAULT 210,
          avatar_emoji TEXT NOT NULL DEFAULT '🙂',
          bio TEXT NOT NULL DEFAULT '',
          role_title TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          is_demo_account INTEGER NOT NULL DEFAULT 0,
          owner_actor_id TEXT REFERENCES platform_actors(actor_id),
          bot_engine TEXT,
          oar_runtime_family TEXT,
          connector_id TEXT,
          cloud_provider_id TEXT,
          cloud_model TEXT,
          system_prompt TEXT NOT NULL DEFAULT '',
          default_permission_profile TEXT,
          slash_commands_json TEXT NOT NULL DEFAULT '[]',
          online_state TEXT NOT NULL DEFAULT 'online',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE im_threads (
          thread_id TEXT PRIMARY KEY,
          thread_kind TEXT NOT NULL CHECK (thread_kind IN ('direct', 'group', 'channel')),
          direct_pair_key TEXT UNIQUE,
          handle TEXT UNIQUE,
          title TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          avatar_hue INTEGER NOT NULL DEFAULT 205,
          avatar_emoji TEXT NOT NULL DEFAULT '💬',
          workspace_label TEXT,
          source_project_dir TEXT DEFAULT NULL,
          is_public INTEGER NOT NULL DEFAULT 0,
          bot_mode TEXT NOT NULL DEFAULT 'smart',
          created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_message_at TEXT NOT NULL
        );

        CREATE TABLE im_members (
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'member',
          pinned INTEGER NOT NULL DEFAULT 0,
          muted INTEGER NOT NULL DEFAULT 0,
          last_read_seq INTEGER NOT NULL DEFAULT 0,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (thread_id, actor_id)
        );

        CREATE TABLE im_messages (
          message_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          seq INTEGER NOT NULL,
          sender_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          message_kind TEXT NOT NULL DEFAULT 'text',
          body TEXT NOT NULL,
          reply_to_message_id TEXT,
          forwarded_post_id TEXT,
          forwarded_message_id TEXT,
          mentions_json TEXT NOT NULL DEFAULT '[]',
          commands_json TEXT NOT NULL DEFAULT '[]',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          task_id TEXT,
          streaming_state TEXT NOT NULL DEFAULT 'final',
          client_message_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE workspace_tasks (
          task_id TEXT PRIMARY KEY,
          thread_id TEXT,
          message_id TEXT,
          title TEXT NOT NULL,
          goal TEXT NOT NULL,
          requested_by_actor_id TEXT NOT NULL,
          assigned_bot_actor_id TEXT NOT NULL,
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace',
          status TEXT NOT NULL DEFAULT 'queued',
          status_label_zh TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          source_project_dir TEXT DEFAULT NULL,
          active_job_id TEXT DEFAULT NULL,
          diff_sha256 TEXT DEFAULT NULL,
          apply_status TEXT NOT NULL DEFAULT 'not_applicable',
          apply_error TEXT DEFAULT NULL,
          applied_paths_json TEXT NOT NULL DEFAULT '[]',
          applied_at TEXT DEFAULT NULL,
          summary TEXT NOT NULL DEFAULT '',
          needs_user_decision INTEGER NOT NULL DEFAULT 0,
          pending_decision_summary TEXT,
          logs_json TEXT NOT NULL DEFAULT '[]',
          published_post_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE runner_bot_jobs (
          job_id TEXT PRIMARY KEY,
          job_kind TEXT NOT NULL DEFAULT 'execute',
          task_id TEXT,
          thread_id TEXT,
          bot_message_id TEXT,
          target_comment_post_id TEXT,
          parent_comment_id TEXT,
          bot_actor_id TEXT NOT NULL,
          bot_handle TEXT NOT NULL,
          oar_runtime_family TEXT NOT NULL,
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace',
          prompt TEXT NOT NULL,
          source_project_dir TEXT,
          target_attempt_id TEXT DEFAULT NULL,
          expected_diff_sha256 TEXT DEFAULT NULL,
          patch_manifest_json TEXT DEFAULT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          claimed_by_device_id TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES ('act_alice', 'alice', '林晓 Alice', 'human', 1, ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, bot_engine, oar_runtime_family, connector_id, default_permission_profile, created_at, updated_at)
           VALUES ('act_agy_coder', 'agy_coder', 'Antigravity 架构师', 'bot', 'local_oar', 'antigravity', 'oar-antigravity-local', 'managed_workspace', ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_threads (thread_id, thread_kind, title, created_by_actor_id, created_at, updated_at, last_message_at)
           VALUES ('thr_hq_supergroup', 'group', 'BotCamp 核心研发协作群', 'act_alice', ?, ?, ?)`,
        )
        .run(ts, ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
           VALUES ('thr_hq_supergroup', 'act_alice', 'owner', ?),
                  ('thr_hq_supergroup', 'act_agy_coder', 'bot', ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body, created_at, updated_at)
           VALUES ('msg_hist_1', 'thr_hq_supergroup', 1, 'act_alice', '历史消息保留测试', ?, ?)`,
        )
        .run(ts, ts);
      legacy
        .prepare(
          `INSERT INTO workspace_tasks (task_id, thread_id, message_id, title, goal, requested_by_actor_id, assigned_bot_actor_id, status, status_label_zh, created_at, updated_at)
           VALUES ('wt_hist_1', 'thr_hq_supergroup', 'msg_hist_1', '历史任务', '目标', 'act_alice', 'act_agy_coder', 'delivered', '已交付', ?, ?)`,
        )
        .run(ts, ts);
    } finally {
      legacy.close();
    }

    // Open twice to verify migration + @agy_reviewer seeding are 100% idempotent
    const gw1 = new BotCampApiGateway({ platformDbPath: legacyDbPath });
    gw1.close();

    const gw2 = new BotCampApiGateway({ platformDbPath: legacyDbPath });
    activeGateways.push(gw2);

    // 1a. Verify PRAGMA table_info columns & DB-level CHECK (delegation_depth = 1)
    const inspectDb = new DatabaseSync(legacyDbPath);
    try {
      const cols = (table: string): string[] =>
        (
          inspectDb.prepare(`PRAGMA table_info(${table})`).all() as {
            name: string;
          }[]
        ).map((r) => r.name);

      expect(cols("im_threads")).toEqual(
        expect.arrayContaining(["collab_mode", "reviewer_bot_handle"]),
      );
      expect(cols("runner_bot_jobs")).toEqual(
        expect.arrayContaining(["delegation_depth", "review_id"]),
      );
      expect(cols("workspace_task_reviews")).toEqual(
        expect.arrayContaining([
          "review_id",
          "task_id",
          "revision",
          "delegation_depth",
          "reviewer_bot_actor_id",
          "triggered_by",
          "status",
          "verdict",
          "summary",
          "instructions",
          "job_id",
        ]),
      );

      // SQLite CHECK constraint MUST reject delegation_depth = 2 at DB level!
      expect(() =>
        inspectDb
          .prepare(
            `INSERT INTO workspace_task_reviews (
               review_id, task_id, revision, delegation_depth, reviewer_bot_actor_id,
               triggered_by, status, created_at, updated_at
             ) VALUES ('wtr_bad', 'wt_hist_1', 1, 2, 'act_agy_reviewer', 'auto_handoff', 'queued', ?, ?)`,
          )
          .run(ts, ts),
      ).toThrow(/CHECK constraint failed/i);
    } finally {
      inspectDb.close();
    }

    // 1b. Verify @agy_reviewer exists and belongs to thr_hq_supergroup alongside @agy_coder, with zero history altered
    const hqRes = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
      headers: { "x-actor-handle": "alice" },
    });
    expect(hqRes.status).toBe(200);
    const hqData = hqRes.body as {
      thread: PlatformThreadSummary;
      messages: PlatformMessageView[];
    };
    expect(hqData.thread.collab_mode).toBe("off");
    expect(hqData.thread.reviewer_bot_handle).toBeNull();
    const memberHandles = hqData.thread.members.map((m) => m.handle);
    expect(memberHandles).toEqual(
      expect.arrayContaining(["alice", "agy_coder", "agy_reviewer"]),
    );
    expect(hqData.messages.length).toBe(1);
    expect(hqData.messages[0]?.body).toBe("历史消息保留测试");

    const agyReviewer = gw2.platformStore.resolveActorByHandle("agy_reviewer");
    expect(agyReviewer?.bot_engine).toBe("local_oar");
    expect(agyReviewer?.oar_runtime_family).toBe("antigravity");
    expect(agyReviewer?.default_permission_profile).toBe("read_only_probe");

    // 1c. Validate PATCH collab_mode & reviewer_bot_handle (reject human / non-member, accept member Bot)
    const badReviewer = await gw2.dispatch({
      method: "PATCH",
      path: "/v1/platform/im/threads/thr_hq_supergroup",
      headers: { "x-actor-handle": "alice" },
      body: { reviewer_bot_handle: "alice" },
    });
    expect(badReviewer.status).toBe(400);
    expect((badReviewer.body as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.VALIDATION_FAILED,
    );

    const enableCollab = await gw2.dispatch({
      method: "PATCH",
      path: "/v1/platform/im/threads/thr_hq_supergroup",
      headers: { "x-actor-handle": "alice" },
      body: { collab_mode: "auto_review", reviewer_bot_handle: "agy_reviewer" },
    });
    expect(enableCollab.status).toBe(200);
    const updatedThread = (enableCollab.body as { thread: PlatformThreadSummary })
      .thread;
    expect(updatedThread.collab_mode).toBe("auto_review");
    expect(updatedThread.reviewer_bot_handle).toBe("agy_reviewer");
  });

  it("2) auto-triggers single-hop depth=1 read_only_probe review when collab_mode='auto_review', embeds folded receipt without chat spam, and hard-caps at depth 1 (zero depth=2 loop)", async () => {
    const tempProjectDir = createTempDir("auto-review-proj");
    const workspacesDir = createTempDir("auto-review-ws");
    fs.mkdirSync(path.join(tempProjectDir, "src"), { recursive: true });
    const initialLimiter = "export function allow(): boolean { return true; }\n";
    fs.writeFileSync(
      path.join(tempProjectDir, "src", "limiter.ts"),
      initialLimiter,
    );

    const devCred = "bcc_v09_s2_auto_review";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s2_auto",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred, ["antigravity"]);

    const seenTurns: { readonly prompt: string; readonly cwd: string }[] = [];
    const scriptedAntigravity = createControlledScriptedRuntime({
      id: "antigravity",
      model: "antigravity-v09-s2",
      onTurn({ cwd, prompt }) {
        seenTurns.push({ cwd, prompt });
        if (seenTurns.length === 1) {
          // Depth 0: @agy_coder writes code in isolated managed_workspace
          fs.writeFileSync(
            path.join(cwd, "src", "limiter.ts"),
            [
              "export class TokenBucket {",
              "  constructor(private tokens: number) {}",
              "  take(): boolean { if (this.tokens <= 0) return false; this.tokens -= 1; return true; }",
              "}",
              "",
            ].join("\n"),
          );
          return "已在隔离工作区实现 `TokenBucket` 限流器，请审阅 Diff。";
        }
        // Depth 1: @agy_reviewer runs strictly read_only_probe and returns structured verdict!
        return [
          "[VERDICT:CHANGES_REQUESTED]",
          "发现 2 处边界隐患：",
          "1. 构造函数未校验 `tokens < 0` 或 `NaN`；",
          "2. 缺少令牌补充（refill）速率上限保护。",
        ].join("\n");
      },
    });

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: { antigravity: scriptedAntigravity },
    });

    // Create group with @agy_coder + @agy_reviewer, bind project dir, turn on auto_review
    const groupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "自动互审测试群",
        member_handles: ["agy_coder", "agy_reviewer"],
        source_project_dir: tempProjectDir,
      },
    });
    expect(groupRes.status).toBe(201);
    const groupId = (groupRes.body as { thread: PlatformThreadSummary }).thread
      .thread_id;

    await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/im/threads/${groupId}`,
      headers: { "x-actor-handle": "alice" },
      body: { collab_mode: "auto_review" },
    });

    // Send task to @agy_coder
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "@agy_coder 请在 src/limiter.ts 中实现令牌桶限流器" },
    });
    await gateway.botOrchestrator.waitForIdle();

    // Poll #1: executes depth=0 @agy_coder -> completes -> auto-enqueues depth=1 review job!
    const poll1 = await worker.pollOnce();
    expect(poll1.claimed).toBe(true);
    expect(poll1.status).toBe("completed");

    const msgsAfterPrimaryRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
    });
    const msgsAfterPrimary = (
      msgsAfterPrimaryRes.body as {
        messages: PlatformMessageView[];
        tasks: WorkspaceTaskView[];
      }
    );
    const msgCountAfterPrimary = msgsAfterPrimary.messages.length;
    const primaryTask = msgsAfterPrimary.tasks[0];
    expect(primaryTask).toBeDefined();
    if (!primaryTask) throw new Error("Expected primary task");
    expect(primaryTask.status).toBe("waiting_approval");
    expect(primaryTask.artifacts.length).toBeGreaterThanOrEqual(1);
    expect(primaryTask.reviews.length).toBe(1);
    expect(primaryTask.reviews[0]?.reviewer_bot.handle).toBe("agy_reviewer");
    expect(primaryTask.reviews[0]?.triggered_by).toBe("auto_handoff");
    expect(primaryTask.reviews[0]?.delegation_depth).toBe(1);
    expect(primaryTask.reviews[0]?.status).toBe("queued");

    // Verify queued review job enforces depth=1, read_only_probe, bot_message_id=null!
    const reviewJobId = primaryTask.reviews[0]?.job_id;
    expect(reviewJobId).toBeTruthy();
    if (!reviewJobId) throw new Error("Expected review job_id");
    const reviewJob = gateway.platformStore.getRunnerBotJob(reviewJobId);
    expect(reviewJob.delegation_depth).toBe(1);
    expect(reviewJob.permission_profile).toBe("read_only_probe");
    expect(reviewJob.bot_message_id).toBeNull();
    expect(reviewJob.review_id).toBe(primaryTask.reviews[0]?.review_id);

    // Poll #2: executes depth=1 @agy_reviewer -> completes review receipt!
    const poll2 = await worker.pollOnce();
    expect(poll2.claimed).toBe(true);
    expect(poll2.status).toBe("completed");
    expect(seenTurns[1]?.prompt).toContain("src/limiter.ts");
    expect(seenTurns[1]?.prompt).toContain("[VERDICT:APPROVED]");

    // Verify ZERO depth=2 recursive job was spawned!
    const poll3 = await worker.pollOnce();
    expect(poll3.claimed).toBe(false);
    expect(poll3.status).toBe("idle");

    // Verify folded review receipt updated on task_card with ZERO extra spam bubbles in main chat!
    const msgsAfterReviewRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
    });
    const msgsAfterReview = (
      msgsAfterReviewRes.body as {
        messages: PlatformMessageView[];
        tasks: WorkspaceTaskView[];
      }
    );
    expect(msgsAfterReview.messages.length).toBe(msgCountAfterPrimary);

    const botMsgWithCard = msgsAfterReview.messages.find(
      (m) => m.task_card?.task_id === primaryTask.task_id,
    );
    const completedReview = botMsgWithCard?.task_card?.reviews[0];
    expect(completedReview?.status).toBe("completed");
    expect(completedReview?.delegation_depth).toBe(1);
    expect(completedReview?.verdict).toBe("changes_requested");
    expect(completedReview?.summary).not.toContain("[VERDICT:");
    expect(completedReview?.summary).toContain("未校验 `tokens < 0`");

    // Primary task status & disk source remain untouched
    expect(botMsgWithCard?.task_card?.status).toBe("waiting_approval");
    expect(
      fs.readFileSync(path.join(tempProjectDir, "src", "limiter.ts"), "utf8"),
    ).toBe(initialLimiter);
  });

  it("3) distinguishes dual-@Bot handoff intent (serial depth 0 -> depth 1) from ordinary dual-@Bot chat (parallel independent depth 0 replies)", async () => {
    const workspacesDir = createTempDir("dual-mention-ws");
    const devCred = "bcc_v09_s2_dual";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_s2_dual",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred, ["antigravity", "claude"]);

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-dual",
          onTurn({ prompt }) {
            if (prompt.includes("配置模块")) {
              return [
                "已起草配置模块方案：",
                "```artifact:src/config.ts",
                "export const PORT = 4020;",
                "```",
              ].join("\n");
            }
            return "你好，我是本地 Antigravity 机器人！";
          },
        }),
        claude: createControlledScriptedRuntime({
          id: "claude",
          model: "claude-dual",
          onTurn() {
            return "[VERDICT:APPROVED]\n配置模块简洁清晰，无安全风险，建议通过。";
          },
        }),
      },
    });

    const groupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "双@语境分流测试群",
        member_handles: ["agy_coder", "agy_reviewer", "claude_reviewer"],
      },
    });
    const groupId = (groupRes.body as { thread: PlatformThreadSummary }).thread
      .thread_id;

    // 3A. Dual-@Bot handoff intent (collab_mode is OFF!) -> serial depth 0 (@agy_coder) -> depth 1 (@claude_reviewer)
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "@agy_coder 请生成配置模块，写完请 @claude_reviewer 复核" },
    });
    await gateway.botOrchestrator.waitForIdle();

    // Only 1 job should be queued right now (@agy_coder, depth 0)!
    const pollPrimary = await worker.pollOnce();
    expect(pollPrimary.claimed).toBe(true);
    expect(pollPrimary.status).toBe("completed");
    const primaryJob = gateway.platformStore.getRunnerBotJob(
      pollPrimary.jobId as string,
    );
    expect(primaryJob.bot_handle).toBe("agy_coder");
    expect(primaryJob.delegation_depth).toBe(0);

    // Immediately after depth 0 completes, depth 1 review job for @claude_reviewer is queued!
    const pollReviewer = await worker.pollOnce();
    expect(pollReviewer.claimed).toBe(true);
    expect(pollReviewer.status).toBe("completed");
    const revJob = gateway.platformStore.getRunnerBotJob(
      pollReviewer.jobId as string,
    );
    expect(revJob.bot_handle).toBe("claude_reviewer");
    expect(revJob.delegation_depth).toBe(1);
    expect(revJob.permission_profile).toBe("read_only_probe");
    expect(revJob.bot_message_id).toBeNull();

    // Hard cap: no third job!
    expect((await worker.pollOnce()).claimed).toBe(false);

    const taskAfterDual = gateway.platformStore.getWorkspaceTask(
      primaryJob.task_id as string,
    );
    expect(taskAfterDual.reviews.length).toBe(1);
    expect(taskAfterDual.reviews[0]?.triggered_by).toBe("dual_mention");
    expect(taskAfterDual.reviews[0]?.reviewer_bot.handle).toBe("claude_reviewer");
    expect(taskAfterDual.reviews[0]?.verdict).toBe("approved");

    // 3B. Ordinary non-handoff dual-@Bot greeting -> BOTH reply independently in parallel at depth 0!
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "@agy_coder @agy_reviewer 你们好" },
    });
    await gateway.botOrchestrator.waitForIdle();

    const p1 = await worker.pollOnce();
    const p2 = await worker.pollOnce();
    const p3 = await worker.pollOnce();
    expect(p1.claimed).toBe(true);
    expect(p2.claimed).toBe(true);
    expect(p3.claimed).toBe(false);

    const j1 = gateway.platformStore.getRunnerBotJob(p1.jobId as string);
    const j2 = gateway.platformStore.getRunnerBotJob(p2.jobId as string);
    expect(new Set([j1.bot_handle, j2.bot_handle])).toEqual(
      new Set(["agy_coder", "agy_reviewer"]),
    );
    expect(j1.delegation_depth).toBe(0);
    expect(j2.delegation_depth).toBe(0);
    expect(j1.review_id).toBeNull();
    expect(j2.review_id).toBeNull();
    expect(j1.bot_message_id).toBeTruthy();
    expect(j2.bot_message_id).toBeTruthy();
  });

  it("4) supports manual POST /handoff with Cloud SSE reviewer, honest failures when unconfigured/offline (zero fake approvals), and one-click v2 revise from review opinion", async () => {
    const cloudPrompts: string[] = [];
    const mockCloudFetch: typeof fetch = async (_input, init) => {
      await Promise.resolve();
      const rawBody = typeof init?.body === "string" ? init.body : "";
      cloudPrompts.push(rawBody);
      return createChunkedSseResponse([
        'data: {"choices":[{"delta":{"content":"[VERDICT:CHANGES_REQUESTED]\\n"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"建议增加参数校验并补充超时降级逻辑。"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: mockCloudFetch,
    });
    activeGateways.push(gateway);

    // Seed a real task with artifact via existing seeded task `wt_sse_reconnect_guard`
    const targetTaskId = "wt_sse_reconnect_guard";

    // 4A. Honest failure when local_oar reviewer is invoked while Runner is offline (ZERO fake approval!)
    const offlineHandoff = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${targetTaskId}/handoff`,
      headers: { "x-actor-handle": "alice" },
      body: { reviewer_bot_handle: "agy_reviewer" },
    });
    expect(offlineHandoff.status).toBe(200);
    const offlineRev = (
      offlineHandoff.body as {
        task: WorkspaceTaskView;
        review: WorkspaceTaskReviewView;
      }
    ).review;
    expect(offlineRev.status).toBe("failed");
    expect(offlineRev.verdict).toBeNull();
    expect(offlineRev.summary).toContain("Runner 当前离线");

    // 4B. Honest failure when cloud_api reviewer has no API Key (ZERO fake approval!)
    await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_deepseek",
      headers: { "x-actor-handle": "alice" },
      body: { api_key: null },
    });
    const noKeyHandoff = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${targetTaskId}/handoff`,
      headers: { "x-actor-handle": "alice" },
      body: { reviewer_bot_handle: "deepseek_analyst" },
    });
    expect(noKeyHandoff.status).toBe(200);
    const noKeyRev = (
      noKeyHandoff.body as { review: WorkspaceTaskReviewView }
    ).review;
    expect(noKeyRev.status).toBe("failed");
    expect(noKeyRev.verdict).toBeNull();
    expect(noKeyRev.summary).toContain("API Key");

    // 4C. Live Cloud SSE reviewer completes structured review cleanly without chat spam
    await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_openai",
      headers: { "x-actor-handle": "alice" },
      body: { api_key: "sk-v09-step2-cloud-reviewer-key" },
    });
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: { "x-actor-handle": "alice" },
      body: {
        handle: "cloud_auditor",
        display_name: "云端架构审计官",
        bot_engine: "cloud_api",
        cloud_provider_id: "prov_openai",
        cloud_model: "gpt-4o-mini",
      },
    });

    const msgsBeforeCloudRev = (
      (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
          headers: { "x-actor-handle": "alice" },
        })
      ).body as { messages: PlatformMessageView[] }
    ).messages.length;

    const cloudHandoff = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${targetTaskId}/handoff`,
      headers: { "x-actor-handle": "alice" },
      body: {
        reviewer_bot_handle: "cloud_auditor",
        instructions: "请重点检查重连缓冲边界与错误处理",
      },
    });
    expect(cloudHandoff.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();

    const msgsAfterCloudRev = (
      (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
          headers: { "x-actor-handle": "alice" },
        })
      ).body as { messages: PlatformMessageView[] }
    ).messages.length;
    expect(msgsAfterCloudRev).toBe(msgsBeforeCloudRev);

    const taskAfterCloudRev = gateway.platformStore.getWorkspaceTask(targetTaskId);
    const cloudRev = taskAfterCloudRev.reviews.find(
      (r) => r.reviewer_bot.handle === "cloud_auditor",
    );
    expect(cloudRev?.status).toBe("completed");
    expect(cloudRev?.delegation_depth).toBe(1);
    expect(cloudRev?.triggered_by).toBe("manual_handoff");
    expect(cloudRev?.verdict).toBe("changes_requested");
    expect(cloudRev?.summary).toContain("参数校验并补充超时降级逻辑");
    expect(cloudPrompts[0]).toContain("重连缓冲边界与错误处理");

    // 4D. Human clicks "⚡ 按复核意见返工" -> POST /revise upgrades task v1 -> v2!
    const reviseRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${targetTaskId}/revise`,
      headers: { "x-actor-handle": "alice" },
      body: {
        feedback: `请根据 @cloud_auditor 的复核意见（v1）进行修改：\n${cloudRev?.summary ?? ""}`,
      },
    });
    expect(reviseRes.status).toBe(200);
    const revisedTask = (reviseRes.body as { task: WorkspaceTaskView }).task;
    expect(revisedTask.revision).toBe(2);
    expect(revisedTask.reviews.length).toBe(3);
  });

  it("5) exposes required Step N2 UI data-testid anchors cleanly in apps/web/src/client", () => {
    const compDir = path.join(REPO_ROOT, "apps", "web", "src", "client", "components");
    const combined = [
      "ImStage.tsx",
      "WorkspaceStage.tsx",
      "InspectorDrawer.tsx",
      "TaskReviewsPanel.tsx",
    ]
      .map((f) => fs.readFileSync(path.join(compDir, f), "utf8"))
      .join("\n");

    for (const id of [
      "group-collab-mode-btn",
      "handoff-review-btn",
      "task-reviews-panel",
      "revise-from-review-btn",
    ]) {
      expect(combined, `Missing data-testid="${id}"`).toContain(
        `data-testid="${id}"`,
      );
    }
  });
});
