import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformThreadSummary,
  type RunnerBotJobView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v08-s5-${prefix}-`));
  tempDirs.push(dir);
  return dir;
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

describe("BotCamp v0.8 Step P5 (TASK-V08-STEP5): Smart Group Auto-Pickup, Reply-to-Bot Trigger & Hot SQLite Migration", () => {
  it("smoothly hot-migrates legacy SQLite DBs missing im_threads.bot_mode to 'smart' with zero history loss and persists PATCH updates across restarts", async () => {
    const dir = createTempDir("legacy-migration");
    const dbPath = path.join(dir, "legacy-platform.sqlite");

    // 1. Construct a legacy pre-Step-5 SQLite DB where `im_threads` has NO `bot_mode` column
    const legacyDb = new DatabaseSync(dbPath);
    try {
      legacyDb.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE platform_actors (
          actor_id TEXT PRIMARY KEY,
          handle TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
          avatar_hue INTEGER NOT NULL DEFAULT 210,
          avatar_emoji TEXT NOT NULL DEFAULT '👤',
          bio TEXT NOT NULL DEFAULT '',
          role_title TEXT NOT NULL DEFAULT '',
          password_hash TEXT,
          is_demo_account INTEGER NOT NULL DEFAULT 0,
          owner_actor_id TEXT REFERENCES platform_actors(actor_id),
          bot_engine TEXT,
          oar_runtime_family TEXT,
          connector_id TEXT,
          cloud_provider_id TEXT,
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
          is_public INTEGER NOT NULL DEFAULT 0,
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
          reply_to_message_id TEXT REFERENCES im_messages(message_id),
          forwarded_post_id TEXT,
          forwarded_message_id TEXT REFERENCES im_messages(message_id),
          mentions_json TEXT NOT NULL DEFAULT '[]',
          commands_json TEXT NOT NULL DEFAULT '[]',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          task_id TEXT,
          streaming_state TEXT NOT NULL DEFAULT 'final',
          client_message_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (thread_id, seq)
        );
      `);

      const ts = "2026-12-05T01:00:00.000Z";
      legacyDb
        .prepare(
          `INSERT INTO platform_actors (
             actor_id, handle, display_name, kind, is_demo_account,
             bot_engine, oar_runtime_family, connector_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("act_alice", "alice", "林悦 Alice", "human", 1, null, null, null, ts, ts);
      legacyDb
        .prepare(
          `INSERT INTO platform_actors (
             actor_id, handle, display_name, kind, is_demo_account,
             bot_engine, oar_runtime_family, connector_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "act_agy_coder",
          "agy_coder",
          "Antigravity 架构师",
          "bot",
          0,
          "local_oar",
          "antigravity",
          "oar-antigravity-local",
          ts,
          ts,
        );

      legacyDb
        .prepare(
          `INSERT INTO im_threads (
             thread_id, thread_kind, title, description,
             avatar_hue, avatar_emoji, is_public,
             created_by_actor_id, created_at, updated_at, last_message_at
           ) VALUES (?, 'group', ?, ?, 210, '🚀', 0, ?, ?, ?, ?)`,
        )
        .run(
          "thr_legacy_group",
          "历史测试群",
          "旧版库升级前创建的群聊",
          "act_alice",
          ts,
          ts,
          ts,
        );

      legacyDb
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run("thr_legacy_group", "act_alice", "owner", ts);
      legacyDb
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run("thr_legacy_group", "act_agy_coder", "bot", ts);

      legacyDb
        .prepare(
          `INSERT INTO im_messages (
             message_id, thread_id, seq, sender_actor_id, message_kind,
             body, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
        )
        .run(
          "msg_legacy_001",
          "thr_legacy_group",
          1,
          "act_alice",
          "这是一条升级前保留的历史群聊消息，重启升级后必须完整存在。",
          ts,
          ts,
        );

      const colsBefore = legacyDb
        .prepare("PRAGMA table_info(im_threads)")
        .all() as { readonly name: string }[];
      expect(colsBefore.some((c) => c.name === "bot_mode")).toBe(false);
    } finally {
      legacyDb.close();
    }

    // 2. Boot BotCampApiGateway on the legacy DB -> auto-migrates `bot_mode = 'smart'` seamlessly
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    const threadsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
    });
    expect(threadsRes.status).toBe(200);
    const legacyThread = (
      threadsRes.body as { items: PlatformThreadSummary[] }
    ).items.find((t) => t.thread_id === "thr_legacy_group");
    expect(legacyThread).toBeDefined();
    expect(legacyThread?.bot_mode).toBe("smart");

    // Historical message 100% intact
    const msgsRes = await gw1.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_legacy_group/messages",
      headers: { "x-actor-handle": "alice" },
    });
    expect(msgsRes.status).toBe(200);
    const msgs = (msgsRes.body as { messages: PlatformMessageView[] }).messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.message_id).toBe("msg_legacy_001");
    expect(msgs[0]?.body).toContain("升级前保留的历史群聊消息");

    // 3. Switch mode to mention_only and verify persistence across full restart
    const patchRes = await gw1.dispatch({
      method: "PATCH",
      path: "/v1/platform/im/threads/thr_legacy_group",
      headers: { "x-actor-handle": "alice" },
      body: { bot_mode: "mention_only" },
    });
    expect(patchRes.status).toBe(200);
    expect(
      (patchRes.body as { thread: PlatformThreadSummary }).thread.bot_mode,
    ).toBe("mention_only");

    gw1.close();
    activeGateways.pop();

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);

    const threadsAfterRestart = await gw2.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
    });
    const restoredThread = (
      threadsAfterRestart.body as { items: PlatformThreadSummary[] }
    ).items.find((t) => t.thread_id === "thr_legacy_group");
    expect(restoredThread?.bot_mode).toBe("mention_only");
  });

  it("auto-picks the 1 best ready Bot in smart mode with workspace task progress context, stays silent on human @mentions, and honors reply_to in mention_only mode", async () => {
    const devCred = "bcc_v08_step5_runner_cred";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v08_step5_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobActor = gateway.platformStore.resolveActorByHandle("bob");
    expect(bobActor).not.toBeNull();
    const bobEvents: PlatformRealtimeEvent[] = [];
    const unsubBob = gateway.platformEvents.subscribe(
      bobActor?.actor_id ?? "",
      (evt) => bobEvents.push(evt),
    );

    try {
      // 1. Runner heartbeat reports claude disconnected, antigravity available!
      const hb = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/heartbeat",
        headers: { "x-device-credential": devCred },
        body: {
          paused_locally: false,
          active_workspace_roots: [REPO_ROOT],
          runtime_inspections: [
            {
              connector_id: "oar-claude-local",
              state: "disconnected",
              runtime_installed: false,
              authenticated: false,
              model_ready: false,
              device_online: true,
              os_sandbox_enforced: false,
              permission_boundary_note: "受控工作区副本隔离",
              adapter_version: "0.2.0",
              runtime_version: "unknown",
            },
            {
              connector_id: "oar-antigravity-local",
              state: "available",
              runtime_installed: true,
              authenticated: true,
              model_ready: true,
              device_online: true,
              os_sandbox_enforced: true,
              permission_boundary_note: "受控工作区副本隔离",
              adapter_version: "0.2.0",
              runtime_version: "0.143.0 (antigravity/1.5.21)",
            },
          ],
        },
      });
      expect(hb.status).toBe(200);

      // 2. Verify smart mode prefers available @agy_coder even when @claude_reviewer joined first
      const customGrp = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: aliceHeaders,
        body: {
          thread_kind: "group",
          title: "优先级路由验证群",
          member_handles: ["bob", "claude_reviewer", "agy_coder"],
        },
      });
      expect(customGrp.status).toBe(201);
      const customGrpId = (
        customGrp.body as { thread: PlatformThreadSummary }
      ).thread.thread_id;

      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${customGrpId}/messages`,
        headers: aliceHeaders,
        body: { body: "谁帮我快速看下这个模块的测试覆盖率？" },
      });
      await gateway.botOrchestrator.waitForIdle();

      const claimPriority = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(claimPriority.status).toBe(200);
      const priorityJob = (claimPriority.body as { job: RunnerBotJobView | null })
        .job;
      expect(priorityJob?.bot_handle).toBe("agy_coder");

      // Only 1 best ready Bot should have been triggered (queue must now be empty)
      const claimPriorityEmpty = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(
        (claimPriorityEmpty.body as { job: RunnerBotJobView | null }).job,
      ).toBeNull();

      // 3. In `thr_hq_supergroup` (smart mode by default), send plain natural language
      //    "哪位和我汇报一下现在的进程" -> picks ready @agy_coder AND injects workspace task progress!
      const askProgress = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: { body: "哪位和我汇报一下现在的进程" },
      });
      expect(askProgress.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const claimProgress = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      const progressJob = (claimProgress.body as { job: RunnerBotJobView | null })
        .job;
      expect(progressJob).not.toBeNull();
      expect(progressJob?.bot_handle).toBe("agy_coder");
      expect(progressJob?.prompt).toContain("[当前群关联工作台任务进展]");
      expect(progressJob?.prompt).toContain(
        "SSE 断线重连 Last-Event-ID 环形回放保护",
      );
      expect(progressJob?.prompt).toContain("待审批 Diff");
      expect(progressJob?.prompt).toContain("services/api/src/reconnect-buffer.ts");

      // Confirm only 1 Bot picked it up
      const noSecondBot = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(
        (noSecondBot.body as { job: RunnerBotJobView | null }).job,
      ).toBeNull();

      // 4. Addressing another human (`@bob 下班一起吃饭吗`) in smart mode -> Bot politely stays silent!
      const askBob = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: { body: "@bob 下班一起吃饭吗" },
      });
      expect(askBob.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const claimAfterAskBob = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(
        (claimAfterAskBob.body as { job: RunnerBotJobView | null }).job,
      ).toBeNull();

      // 5. Invalid bot_mode rejected with 400; valid PATCH to `mention_only` broadcasts `im.thread.updated`
      const badPatch = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/im/threads/thr_hq_supergroup",
        headers: aliceHeaders,
        body: { bot_mode: "invalid_mode" },
      });
      expect(badPatch.status).toBe(400);

      const switchToMentionOnly = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/im/threads/thr_hq_supergroup",
        headers: aliceHeaders,
        body: { bot_mode: "mention_only" },
      });
      expect(switchToMentionOnly.status).toBe(200);
      expect(
        (switchToMentionOnly.body as { thread: PlatformThreadSummary }).thread
          .bot_mode,
      ).toBe("mention_only");
      expect(
        bobEvents.some(
          (evt) =>
            evt.type === "im.thread.updated" &&
            (evt.payload as { thread_id?: string; bot_mode?: string })
              .thread_id === "thr_hq_supergroup" &&
            (evt.payload as { bot_mode?: string }).bot_mode === "mention_only",
        ),
      ).toBe(true);

      // 6. In `mention_only` mode, plain message without @ does NOT trigger any Bot
      const plainInMentionOnly = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: { body: "这周里程碑节奏不错，继续保持。" },
      });
      expect(plainInMentionOnly.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const claimPlainMentionOnly = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(
        (claimPlainMentionOnly.body as { job: RunnerBotJobView | null }).job,
      ).toBeNull();

      // 7. In `mention_only` mode, replying (reply_to) directly to @agy_coder's historical message
      //    STILL accurately triggers @agy_coder without typing `@agy_coder`!
      const replyToAgy = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: {
          body: "这一版环形缓冲区容量上限能调到 500 吗？",
          reply_to_message_id: "msg_seed_hq_2",
        },
      });
      expect(replyToAgy.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const claimReplyToAgy = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      const agyReplyJob = (claimReplyToAgy.body as { job: RunnerBotJobView | null })
        .job;
      expect(agyReplyJob).not.toBeNull();
      expect(agyReplyJob?.bot_handle).toBe("agy_coder");

      // And replying to @claude_reviewer's message (`msg_seed_hq_3`) targets @claude_reviewer specifically!
      const replyToClaude = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
        headers: aliceHeaders,
        body: {
          body: "可以再补充一条边界单测建议吗？",
          reply_to_message_id: "msg_seed_hq_3",
        },
      });
      expect(replyToClaude.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const claimReplyToClaude = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      const claudeReplyJob = (
        claimReplyToClaude.body as { job: RunnerBotJobView | null }
      ).job;
      expect(claudeReplyJob).not.toBeNull();
      expect(claudeReplyJob?.bot_handle).toBe("claude_reviewer");

      // 8. Hard anti-loop guard: a Bot message in a smart group NEVER triggers another Bot
      await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/im/threads/thr_hq_supergroup",
        headers: aliceHeaders,
        body: { bot_mode: "smart" },
      });
      const botActor = gateway.platformStore.resolveActorByHandle("agy_coder");
      expect(botActor).not.toBeNull();
      const botMsg = gateway.platformStore.createBotPlaceholderMessage({
        threadId: "thr_hq_supergroup",
        botActorId: botActor?.actor_id ?? "",
        body: "@claude_reviewer 我完成了这一轮修改，请看下。",
        streamingState: "final",
        messageKind: "text",
      });
      gateway.botOrchestrator.onHumanThreadMessage({
        threadId: "thr_hq_supergroup",
        message: botMsg.message,
      });
      await gateway.botOrchestrator.waitForIdle();

      const claimAfterBotMsg = await gateway.dispatch({
        method: "POST",
        path: "/v1/runner/jobs/claim",
        headers: { "x-device-credential": devCred },
        body: {},
      });
      expect(
        (claimAfterBotMsg.body as { job: RunnerBotJobView | null }).job,
      ).toBeNull();
    } finally {
      unsubBob();
    }
  });

  it("falls back to configured cloud_api Bot when Runner is offline and injects workspace progress into cloud systemPrompt", async () => {
    const capturedBodies: string[] = [];
    const mockCloudFetch: typeof fetch = async (_input, init) => {
      await Promise.resolve();
      if (typeof init?.body === "string") {
        capturedBodies.push(init.body);
      }
      return createChunkedSseResponse([
        'data: {"choices":[{"delta":{"content":"当前群里有一项待审批任务，进度清晰！"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: mockCloudFetch,
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    // Configure DeepSeek API key while Runner remains offline
    const patchKey = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_deepseek",
      headers: aliceHeaders,
      body: { api_key: "sk-deepseek-step5-test-123456" },
    });
    expect(patchKey.status).toBe(200);

    // Invite @deepseek_analyst to `thr_hq_supergroup` (where local_oar bots are offline)
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads/thr_hq_supergroup/members",
      headers: aliceHeaders,
      body: { handle: "deepseek_analyst" },
    });

    const askRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
      headers: aliceHeaders,
      body: { body: "汇报一下当前工作台任务的进展" },
    });
    expect(askRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0]).toContain("[当前群关联工作台任务进展]");
    expect(capturedBodies[0]).toContain(
      "SSE 断线重连 Last-Event-ID 环形回放保护",
    );

    const msgsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_hq_supergroup/messages",
      headers: aliceHeaders,
    });
    const msgs = (msgsRes.body as { messages: PlatformMessageView[] }).messages;
    const lastMsg = msgs[msgs.length - 1];
    expect(lastMsg?.sender.handle).toBe("deepseek_analyst");
    expect(lastMsg?.streaming_state).toBe("final");
    expect(lastMsg?.body).toContain("待审批任务");
  });

  it("wires the compact nowrap group-bot-mode-btn header pill and dynamic composer placeholder in Web UI", () => {
    const imStageRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "components", "ImStage.tsx"),
      "utf8",
    );
    expect(imStageRaw).toContain('data-testid="group-bot-mode-btn"');
    expect(imStageRaw).toContain("🤖 智能接话");
    expect(imStageRaw).toContain("🔕 仅 @ 触发");
    expect(imStageRaw).toContain("onToggleGroupBotMode");
    expect(imStageRaw).toContain("直接提问由群内就绪 Bot 协同回应");

    const appRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "App.tsx"),
      "utf8",
    );
    expect(appRaw).toContain("handleToggleGroupBotMode");
    expect(appRaw).toContain("platformApi.updateThreadBotMode");

    const stylesRaw = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "web", "src", "client", "styles.css"),
      "utf8",
    );
    expect(stylesRaw).toMatch(
      /\.bc-bot-mode-btn\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/s,
    );
  });
});
