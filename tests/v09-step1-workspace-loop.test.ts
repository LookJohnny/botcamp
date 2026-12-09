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
  type PlatformRealtimeEvent,
  type PlatformThreadSummary,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v09-s1-${prefix}-`));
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
): Promise<void> {
  const res = await gateway.dispatch({
    method: "POST",
    path: "/v1/runner/heartbeat",
    headers: { "x-device-credential": devCred },
    body: {
      runtime_inspections: [
        {
          connector_id: "oar-antigravity-local",
          state: "available",
          runtime_installed: true,
          authenticated: true,
          model_ready: true,
          device_online: true,
          os_sandbox_enforced: false,
          permission_boundary_note: "受控工作区副本隔离",
          adapter_version: "0.2.0",
          runtime_version: "1.6.0",
          observed_at: new Date().toISOString(),
        },
      ],
    },
  });
  expect(res.status).toBe(200);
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

describe("BotCamp v0.9 Step N1 (TASK-V09-STEP1): Local Project Binding, Safe Write-Back & Rollback, Multi-Round Revise, and Mid-Stream Stop", () => {
  it("1) losslessly hot-migrates legacy v0.8 SQLite schema (columns + CHECK constraints) with zero data loss and rejects dangerous project paths", async () => {
    const dbDir = createTempDir("legacy-db");
    const legacyDbPath = path.join(dbDir, "platform.sqlite");
    const legacy = new DatabaseSync(legacyDbPath);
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
          bot_engine TEXT CHECK (bot_engine IS NULL OR bot_engine IN ('local_oar', 'cloud_api', 'builtin')),
          oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR oar_runtime_family IN ('antigravity', 'claude', 'codex')),
          connector_id TEXT,
          cloud_provider_id TEXT,
          system_prompt TEXT NOT NULL DEFAULT '',
          default_permission_profile TEXT CHECK (default_permission_profile IS NULL OR default_permission_profile IN ('read_only_probe', 'managed_workspace')),
          slash_commands_json TEXT NOT NULL DEFAULT '[]',
          online_state TEXT NOT NULL DEFAULT 'online' CHECK (online_state IN ('online', 'offline', 'busy')),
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
          bot_mode TEXT NOT NULL DEFAULT 'smart' CHECK (bot_mode IN ('smart', 'mention_only')),
          created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_message_at TEXT NOT NULL
        );

        CREATE TABLE im_members (
          thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber', 'bot')),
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
          message_kind TEXT NOT NULL DEFAULT 'text' CHECK (message_kind IN ('text', 'system', 'forward', 'task_event', 'bot_stream')),
          body TEXT NOT NULL,
          reply_to_message_id TEXT REFERENCES im_messages(message_id),
          forwarded_post_id TEXT,
          forwarded_message_id TEXT REFERENCES im_messages(message_id),
          mentions_json TEXT NOT NULL DEFAULT '[]',
          commands_json TEXT NOT NULL DEFAULT '[]',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          task_id TEXT,
          streaming_state TEXT NOT NULL DEFAULT 'final' CHECK (streaming_state IN ('streaming', 'final', 'error')),
          client_message_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (thread_id, seq),
          UNIQUE (thread_id, sender_actor_id, client_message_id)
        );

        CREATE TABLE workspace_tasks (
          task_id TEXT PRIMARY KEY,
          thread_id TEXT REFERENCES im_threads(thread_id),
          message_id TEXT,
          title TEXT NOT NULL,
          goal TEXT NOT NULL,
          requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'delivered', 'accepted', 'failed')),
          status_label_zh TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          needs_user_decision INTEGER NOT NULL DEFAULT 0,
          pending_decision_summary TEXT,
          logs_json TEXT NOT NULL DEFAULT '[]',
          published_post_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE workspace_artifacts (
          artifact_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
          filename TEXT NOT NULL,
          language TEXT NOT NULL DEFAULT 'text',
          content TEXT NOT NULL,
          unified_diff TEXT,
          summary TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE TABLE runner_bot_jobs (
          job_id TEXT PRIMARY KEY,
          task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
          thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
          bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
          target_comment_post_id TEXT,
          parent_comment_id TEXT,
          bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          bot_handle TEXT NOT NULL,
          oar_runtime_family TEXT NOT NULL CHECK (oar_runtime_family IN ('antigravity', 'claude', 'codex')),
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
          prompt TEXT NOT NULL,
          source_project_dir TEXT,
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'completed', 'failed')),
          claimed_by_device_id TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      const ts = "2026-12-01T10:00:00.000Z";
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, is_demo_account, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("act_alice", "alice", "林晓雅 Alice", "human", 1, ts, ts);
      legacy
        .prepare(
          `INSERT INTO platform_actors (actor_id, handle, display_name, kind, bot_engine, oar_runtime_family, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "act_agy_coder",
          "agy_coder",
          "Antigravity 工程师",
          "bot",
          "local_oar",
          "antigravity",
          ts,
          ts,
        );
      legacy
        .prepare(
          `INSERT INTO im_threads (thread_id, thread_kind, title, created_by_actor_id, created_at, updated_at, last_message_at)
           VALUES (?, 'group', ?, ?, ?, ?, ?)`,
        )
        .run("thr_legacy_hist", "v0.8 历史老群", "act_alice", ts, ts, ts);
      legacy
        .prepare(
          `INSERT INTO im_members (thread_id, actor_id, role, joined_at)
           VALUES (?, ?, 'owner', ?), (?, ?, 'bot', ?)`,
        )
        .run(
          "thr_legacy_hist",
          "act_alice",
          ts,
          "thr_legacy_hist",
          "act_agy_coder",
          ts,
        );
      legacy
        .prepare(
          `INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body, created_at, updated_at)
           VALUES (?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          "msg_legacy_01",
          "thr_legacy_hist",
          "act_alice",
          "历史重要聊天记录绝不能丢",
          ts,
          ts,
        );
      legacy
        .prepare(
          `INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, message_kind, body, task_id, streaming_state, created_at, updated_at)
           VALUES (?, ?, 2, ?, 'bot_stream', ?, ?, 'streaming', ?, ?)`,
        )
        .run(
          "msg_legacy_bot_01",
          "thr_legacy_hist",
          "act_agy_coder",
          "历史运行中的回复...",
          "task_legacy_01",
          ts,
          ts,
        );
      legacy
        .prepare(
          `INSERT INTO workspace_tasks (task_id, thread_id, message_id, title, goal, requested_by_actor_id, assigned_bot_actor_id, status, status_label_zh, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'running', '执行中', ?, ?)`,
        )
        .run(
          "task_legacy_01",
          "thr_legacy_hist",
          "msg_legacy_01",
          "历史任务",
          "历史任务目标",
          "act_alice",
          "act_agy_coder",
          ts,
          ts,
        );
      legacy
        .prepare(
          `INSERT INTO workspace_artifacts (artifact_id, task_id, filename, language, content, created_at)
           VALUES (?, ?, 'README.md', 'markdown', '# Legacy', ?)`,
        )
        .run("art_legacy_01", "task_legacy_01", ts);
      legacy
        .prepare(
          `INSERT INTO runner_bot_jobs (job_id, task_id, thread_id, bot_message_id, bot_actor_id, bot_handle, oar_runtime_family, prompt, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'agy_coder', 'antigravity', 'legacy prompt', 'running', ?, ?)`,
        )
        .run(
          "job_legacy_01",
          "task_legacy_01",
          "thr_legacy_hist",
          "msg_legacy_bot_01",
          "act_agy_coder",
          ts,
          ts,
        );
    } finally {
      legacy.close();
    }

    // Open migrated store via BotCampApiGateway
    const gateway = new BotCampApiGateway({
      platformDbPath: legacyDbPath,
    });
    activeGateways.push(gateway);

    // 1a. Verify all v0.9 columns were added via PRAGMA table_info
    const inspectDb = new DatabaseSync(legacyDbPath);
    try {
      const cols = (table: string): string[] =>
        (
          inspectDb.prepare(`PRAGMA table_info(${table})`).all() as {
            name: string;
          }[]
        ).map((r) => r.name);

      expect(cols("im_threads")).toContain("source_project_dir");
      expect(cols("workspace_tasks")).toEqual(
        expect.arrayContaining([
          "revision",
          "source_project_dir",
          "active_job_id",
          "diff_sha256",
          "apply_status",
          "apply_error",
          "applied_paths_json",
          "applied_at",
        ]),
      );
      expect(cols("workspace_artifacts")).toEqual(
        expect.arrayContaining([
          "revision",
          "change_kind",
          "base_sha256",
          "next_sha256",
          "base_content",
        ]),
      );
      expect(cols("runner_bot_jobs")).toEqual(
        expect.arrayContaining([
          "job_kind",
          "target_attempt_id",
          "expected_diff_sha256",
          "patch_manifest_json",
        ]),
      );
    } finally {
      inspectDb.close();
    }

    // 1b. Verify zero data loss on historical threads, messages, tasks, and artifacts
    const histMsgsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_legacy_hist/messages",
      headers: { "x-actor-handle": "alice" },
    });
    expect(histMsgsRes.status).toBe(200);
    const histMsgs = (
      histMsgsRes.body as {
        thread: PlatformThreadSummary;
        messages: PlatformMessageView[];
      }
    );
    expect(histMsgs.thread.title).toBe("v0.8 历史老群");
    expect(histMsgs.thread.source_project_dir).toBeNull();
    expect(histMsgs.messages[0]?.body).toBe("历史重要聊天记录绝不能丢");

    const histTask = gateway.platformStore.getWorkspaceTask("task_legacy_01");
    expect(histTask?.revision).toBe(1);
    expect(histTask?.apply_status).toBe("not_applicable");
    expect(histTask?.artifacts.length).toBe(1);
    expect(histTask?.artifacts[0]?.filename).toBe("README.md");

    // 1c. Verify upgraded CHECK constraints allow 'stop_requested' & 'stopped' on migrated rows
    const reqStop = gateway.platformStore.requestStopRunnerJob({
      jobId: "job_legacy_01",
      runnerOnline: true,
    });
    expect(reqStop.job?.status).toBe("stop_requested");
    const stoppedJob = gateway.platformStore.markRunnerJobStopped({
      jobId: "job_legacy_01",
      partialText: "partial",
    });
    expect(stoppedJob.job?.status).toBe("stopped");
    expect(stoppedJob.task?.status).toBe("stopped");
    expect(stoppedJob.task?.status_label_zh).toBe("已停止");

    // 1d. Verify path security validation blocks dangerous system directories & relative paths
    const forbiddenPaths = [
      "/",
      "/etc",
      "/etc/passwd",
      "/System",
      "/bin",
      "/usr",
      "relative/path/project",
      "/Users/test\0evil",
    ];
    for (const badDir of forbiddenPaths) {
      const res = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/im/threads/thr_legacy_hist",
        headers: { "x-actor-handle": "alice" },
        body: { source_project_dir: badDir },
      });
      expect(res.status, `Expected 400 for forbidden path ${badDir}`).toBe(400);
      expect((res.body as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.VALIDATION_FAILED,
      );
    }

    // Valid directory binding + unbinding works cleanly
    const safeDir = createTempDir("safe-bind");
    const bindOk = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/im/threads/thr_legacy_hist",
      headers: { "x-actor-handle": "alice" },
      body: { source_project_dir: safeDir },
    });
    expect(bindOk.status).toBe(200);
    expect(
      (bindOk.body as { thread: PlatformThreadSummary }).thread
        .source_project_dir,
    ).toBe(path.resolve(safeDir));

    const unbindOk = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/im/threads/thr_legacy_hist",
      headers: { "x-actor-handle": "alice" },
      body: { source_project_dir: null },
    });
    expect(unbindOk.status).toBe(200);
    expect(
      (unbindOk.body as { thread: PlatformThreadSummary }).thread
        .source_project_dir,
    ).toBeNull();
  });

  it("2) completes full local project loop: bind -> isolated v1 Diff -> revise v2 Diff -> offline guard -> restart-resilient approve write-back -> safe rollback", async () => {
    const tempProjectDir = createTempDir("project");
    const workspacesDir = createTempDir("workspaces");
    fs.mkdirSync(path.join(tempProjectDir, "src"), { recursive: true });
    const initialHello = [
      "export function greet(name: string): string {",
      '  return `Hello ${name}`;',
      "}",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(tempProjectDir, "src", "hello.ts"), initialHello);

    const devCred = "bcc_v09_step1_runner";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_step1",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const aliceEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(
      aliceActor?.actor_id ?? "",
      (evt) => aliceEvents.push(evt),
    );

    const v1Hello = [
      "export function greet(name: string): string {",
      '  return `Hello v1, ${name}!`;',
      "}",
      "",
    ].join("\n");
    const v1Helper = [
      "export const VERSION = 'v1';",
      "",
    ].join("\n");
    const v2Hello = [
      "import { formatBadge } from './helper.js';",
      "",
      "export function greet(name: string): string {",
      '  return `${formatBadge()} Hello v2, ${name}!`;',
      "}",
      "",
    ].join("\n");
    const v2Helper = [
      "export const VERSION = 'v2';",
      "export function formatBadge(): string {",
      '  return "[BotCamp v2]";',
      "}",
      "",
    ].join("\n");

    let turnCount = 0;
    const seenPrompts: string[] = [];
    let sawPreStagedHelperInV2 = false;

    const scriptedAntigravity = createControlledScriptedRuntime({
      id: "antigravity",
      model: "antigravity-v09-test",
      onTurn({ cwd, prompt }) {
        turnCount += 1;
        seenPrompts.push(prompt);
        if (turnCount === 1) {
          fs.writeFileSync(path.join(cwd, "src", "hello.ts"), v1Hello);
          fs.writeFileSync(path.join(cwd, "src", "helper.ts"), v1Helper);
          // Sensitive file must never be uploaded or written back to disk
          fs.writeFileSync(path.join(cwd, ".env"), "TOP_SECRET=123\n");
          return "已完成 v1 改动，请审阅 Diff。";
        }
        // On v2 revision, prior unapplied v1 helper.ts should be pre-staged in isolated workspace
        sawPreStagedHelperInV2 = fs.existsSync(path.join(cwd, "src", "helper.ts"));
        fs.writeFileSync(path.join(cwd, "src", "hello.ts"), v2Hello);
        fs.writeFileSync(path.join(cwd, "src", "helper.ts"), v2Helper);
        return "已根据返工意见完成 v2 修订，新增 formatBadge 导出。";
      },
    });

    const worker1 = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: { antigravity: scriptedAntigravity },
    });

    try {
      // A. Create group and bind tempProjectDir via PATCH
      const createGroupRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: { "x-actor-handle": "alice" },
        body: {
          thread_kind: "group",
          title: "v0.9 本地工程实战群",
          member_handles: ["agy_coder"],
        },
      });
      expect(createGroupRes.status).toBe(201);
      const groupId = (createGroupRes.body as { thread: PlatformThreadSummary })
        .thread.thread_id;

      const bindRes = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/im/threads/${groupId}`,
        headers: { "x-actor-handle": "alice" },
        body: { source_project_dir: tempProjectDir },
      });
      expect(bindRes.status).toBe(200);
      const boundThread = (bindRes.body as { thread: PlatformThreadSummary })
        .thread;
      expect(boundThread.source_project_dir).toBe(path.resolve(tempProjectDir));
      expect(boundThread.workspace_label).toBe(path.basename(tempProjectDir));
      expect(
        aliceEvents.some((evt) => evt.type === "im.thread.updated"),
      ).toBe(true);

      // B. Trigger @agy_coder -> v1 Diff in isolated workspace (disk untouched!)
      const msgRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${groupId}/messages`,
        headers: { "x-actor-handle": "alice" },
        body: {
          body: "@agy_coder 请帮我改造 src/hello.ts 并新增 src/helper.ts",
        },
      });
      expect(msgRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const pollV1 = await worker1.pollOnce();
      expect(pollV1.claimed).toBe(true);
      expect(pollV1.status).toBe("completed");

      // Source project dir MUST remain 100% untouched before approval!
      expect(
        fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
      ).toBe(initialHello);
      expect(
        fs.existsSync(path.join(tempProjectDir, "src", "helper.ts")),
      ).toBe(false);
      expect(fs.existsSync(path.join(tempProjectDir, ".env"))).toBe(false);

      // Verify v1 task metadata & artifacts
      const msgsV1Res = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${groupId}/messages`,
        headers: { "x-actor-handle": "alice" },
      });
      const v1Msgs = (
        msgsV1Res.body as { messages: PlatformMessageView[]; tasks: WorkspaceTaskView[] }
      );
      const taskV1 = v1Msgs.tasks[0];
      expect(taskV1).toBeDefined();
      if (!taskV1) throw new Error("Expected v1 workspace task");
      expect(taskV1.revision).toBe(1);
      expect(taskV1.status).toBe("waiting_approval");
      expect(taskV1.apply_status).toBe("pending_apply");
      expect(taskV1.source_project_dir).toBe(path.resolve(tempProjectDir));
      expect(taskV1.diff_sha256).toBeTruthy();

      const v1HelloArt = taskV1.artifacts.find(
        (a) => a.filename === "src/hello.ts",
      );
      const v1HelperArt = taskV1.artifacts.find(
        (a) => a.filename === "src/helper.ts",
      );
      expect(v1HelloArt?.change_kind).toBe("modified");
      expect(v1HelloArt?.base_sha256).toBeTruthy();
      expect(v1HelloArt?.next_sha256).toBeTruthy();
      expect(v1HelloArt?.base_content).toBe(initialHello);
      expect(v1HelperArt?.change_kind).toBe("added");
      expect(taskV1.artifacts.some((a) => a.filename === ".env")).toBe(false);

      // C. Multi-round revision: POST /revise -> v2 Diff with v1 context + feedback
      const reviseRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}/revise`,
        headers: { "x-actor-handle": "alice" },
        body: { feedback: "请升级为 v2 问候语，并在 helper.ts 中导出 formatBadge" },
      });
      expect(reviseRes.status).toBe(200);
      const revisingTask = (reviseRes.body as { task: WorkspaceTaskView }).task;
      expect(revisingTask.revision).toBe(2);
      await gateway.botOrchestrator.waitForIdle();

      const pollV2 = await worker1.pollOnce();
      expect(pollV2.claimed).toBe(true);
      expect(pollV2.status).toBe("completed");
      expect(sawPreStagedHelperInV2).toBe(true);
      expect(seenPrompts[1]).toContain("formatBadge");
      expect(seenPrompts[1]).toContain("src/hello.ts");

      // Source project dir MUST STILL be 100% untouched before approval!
      expect(
        fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
      ).toBe(initialHello);
      expect(
        fs.existsSync(path.join(tempProjectDir, "src", "helper.ts")),
      ).toBe(false);

      const taskV2Res = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}`,
        headers: { "x-actor-handle": "alice" },
      });
      const taskV2 = (taskV2Res.body as { task: WorkspaceTaskView }).task;
      expect(taskV2.revision).toBe(2);
      expect(taskV2.status).toBe("waiting_approval");
      expect(taskV2.apply_status).toBe("pending_apply");
      const v2HelloArt = taskV2.artifacts.find(
        (a) => a.filename === "src/hello.ts",
      );
      expect(v2HelloArt?.revision).toBe(2);
      expect(v2HelloArt?.content).toBe(v2Hello);
      expect(v2HelloArt?.base_content).toBe(initialHello);

      // D. Offline Runner guard: approve returns 409 RUNNER_OFFLINE if Runner has not sent heartbeat
      const offlineApproveRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}/approve`,
        headers: { "x-actor-handle": "alice" },
        body: {},
      });
      expect(offlineApproveRes.status).toBe(409);
      expect(
        (offlineApproveRes.body as { error: { code: string } }).error.code,
      ).toBe(API_ERROR_CODES.RUNNER_OFFLINE);

      // E. Bring Runner online and use a FRESH LocalBotJobWorker (simulating Runner restart!) to apply changes
      await sendRunnerHeartbeat(gateway, devCred);

      const approveRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}/approve`,
        headers: { "x-actor-handle": "alice" },
        body: {},
      });
      expect(approveRes.status).toBe(200);
      const approveBody = approveRes.body as {
        task: WorkspaceTaskView;
        disk_apply_queued: boolean;
        apply_job_id: string;
      };
      expect(approveBody.disk_apply_queued).toBe(true);
      expect(approveBody.task.apply_status).toBe("applying");

      const restartedWorker = new LocalBotJobWorker({
        apiUrl: "http://127.0.0.1:4020",
        deviceCredential: devCred,
        workspacesBaseDir: workspacesDir,
        fetchImpl: createGatewayBridgeFetch(gateway),
        customRuntimes: { antigravity: scriptedAntigravity },
      });

      const pollApply = await restartedWorker.pollOnce();
      expect(pollApply.claimed).toBe(true);
      expect(pollApply.status).toBe("completed");

      // Verify real files written to tempProjectDir on disk (and .env excluded!)
      expect(
        fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
      ).toBe(v2Hello);
      expect(
        fs.readFileSync(path.join(tempProjectDir, "src", "helper.ts"), "utf8"),
      ).toBe(v2Helper);
      expect(fs.existsSync(path.join(tempProjectDir, ".env"))).toBe(false);

      const appliedTaskRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}`,
        headers: { "x-actor-handle": "alice" },
      });
      const appliedTask = (appliedTaskRes.body as { task: WorkspaceTaskView })
        .task;
      expect(appliedTask.status).toBe("delivered");
      expect(appliedTask.apply_status).toBe("applied");
      expect(appliedTask.applied_paths).toEqual(
        expect.arrayContaining(["src/hello.ts", "src/helper.ts"]),
      );
      expect(appliedTask.applied_at).toBeTruthy();

      // F. Safe one-click rollback restores src/hello.ts and removes added src/helper.ts
      const rollbackRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}/rollback`,
        headers: { "x-actor-handle": "alice" },
        body: {},
      });
      expect(rollbackRes.status).toBe(200);

      const pollRollback = await restartedWorker.pollOnce();
      expect(pollRollback.claimed).toBe(true);
      expect(pollRollback.status).toBe("completed");

      expect(
        fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
      ).toBe(initialHello);
      expect(
        fs.existsSync(path.join(tempProjectDir, "src", "helper.ts")),
      ).toBe(false);

      const rolledBackTaskRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}`,
        headers: { "x-actor-handle": "alice" },
      });
      const rolledBackTask = (
        rolledBackTaskRes.body as { task: WorkspaceTaskView }
      ).task;
      expect(rolledBackTask.apply_status).toBe("rolled_back");

      // G. Natural reply_to a delivery card message triggers v3 revision with previous artifact context
      const msgsBeforeReply = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${groupId}/messages`,
        headers: { "x-actor-handle": "alice" },
      });
      const deliveryBotMsg = (
        msgsBeforeReply.body as { messages: PlatformMessageView[] }
      ).messages
        .slice()
        .reverse()
        .find(
          (m) =>
            m.sender.handle === "agy_coder" &&
            m.task_card?.task_id === taskV1.task_id,
        );
      expect(deliveryBotMsg).toBeDefined();
      if (!deliveryBotMsg) throw new Error("Expected delivery Bot message");

      const naturalReplyRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${groupId}/messages`,
        headers: { "x-actor-handle": "alice" },
        body: {
          body: "再加一个中文注释并保留 formatBadge",
          reply_to_message_id: deliveryBotMsg.message_id,
        },
      });
      expect(naturalReplyRes.status).toBe(201);
      await gateway.botOrchestrator.waitForIdle();

      const pollV3 = await worker1.pollOnce();
      expect(pollV3.claimed).toBe(true);
      expect(pollV3.status).toBe("completed");
      expect(seenPrompts[2]).toContain("src/hello.ts");
      expect(seenPrompts[2]).toContain("再加一个中文注释并保留 formatBadge");

      const taskV3Res = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${taskV1.task_id}`,
        headers: { "x-actor-handle": "alice" },
      });
      expect((taskV3Res.body as { task: WorkspaceTaskView }).task.revision).toBe(3);
    } finally {
      unsub();
    }
  });

  it("3) protects disk with 0-byte overwrite when an external edit happens before approval and reports conflict_paths", async () => {
    const tempProjectDir = createTempDir("conflict-project");
    const workspacesDir = createTempDir("conflict-workspaces");
    fs.mkdirSync(path.join(tempProjectDir, "src"), { recursive: true });
    const initialHello = 'export const greeting = "initial";\n';
    fs.writeFileSync(path.join(tempProjectDir, "src", "hello.ts"), initialHello);

    const devCred = "bcc_v09_conflict_runner";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_conflict",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    await sendRunnerHeartbeat(gateway, devCred);

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          model: "antigravity-conflict-test",
          onTurn({ cwd }) {
            fs.writeFileSync(
              path.join(cwd, "src", "hello.ts"),
              'export const greeting = "bot-edited";\n',
            );
            fs.writeFileSync(
              path.join(cwd, "src", "extra.ts"),
              "export const extra = true;\n",
            );
            return "已修改 hello.ts 并新增 extra.ts。";
          },
        }),
      },
    });

    const createGroup = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: {
        thread_kind: "group",
        title: "冲突保护测试群",
        member_handles: ["agy_coder"],
        source_project_dir: tempProjectDir,
      },
    });
    expect(createGroup.status).toBe(201);
    const groupId = (createGroup.body as { thread: PlatformThreadSummary })
      .thread.thread_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "@agy_coder 请修改 src/hello.ts 并新增 src/extra.ts" },
    });
    await gateway.botOrchestrator.waitForIdle();

    const pollExec = await worker.pollOnce();
    expect(pollExec.status).toBe("completed");

    const tasksRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/workspace/tasks",
      headers: { "x-actor-handle": "alice" },
    });
    const task = (tasksRes.body as { items: WorkspaceTaskView[] }).items.find(
      (t) => t.thread_id === groupId,
    );
    expect(task?.status).toBe("waiting_approval");
    expect(task?.apply_status).toBe("pending_apply");
    if (!task) throw new Error("Expected conflict test task");

    // Simulate external developer manually editing src/hello.ts BEFORE approval!
    const manualHotfix = 'export const greeting = "manual-hotfix-do-not-overwrite";\n';
    fs.writeFileSync(path.join(tempProjectDir, "src", "hello.ts"), manualHotfix);

    // Approve and let Runner execute apply_changes
    const approveRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${task.task_id}/approve`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(approveRes.status).toBe(200);

    const pollApply = await worker.pollOnce();
    expect(pollApply.claimed).toBe(true);
    expect(pollApply.status).toBe("failed");

    // 100% preserved manual edit + atomic abort so src/extra.ts was NOT written!
    expect(
      fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
    ).toBe(manualHotfix);
    expect(fs.existsSync(path.join(tempProjectDir, "src", "extra.ts"))).toBe(
      false,
    );

    // Task stays waiting_approval with apply_status === "conflict" and error naming src/hello.ts
    const afterTaskRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${task.task_id}`,
      headers: { "x-actor-handle": "alice" },
    });
    const afterTask = (afterTaskRes.body as { task: WorkspaceTaskView }).task;
    expect(afterTask.status).toBe("waiting_approval");
    expect(afterTask.apply_status).toBe("conflict");
    expect(afterTask.apply_error).toContain("src/hello.ts");

    // Also verify rollback refuses to overwrite manual edits made AFTER an applied write-back
    fs.writeFileSync(path.join(tempProjectDir, "src", "hello.ts"), initialHello);
    const retryApprove = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${task.task_id}/approve`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(retryApprove.status).toBe(200);
    const retryApplyPoll = await worker.pollOnce();
    expect(retryApplyPoll.status).toBe("completed");

    const postApplyEdit = 'export const greeting = "post-apply-manual-edit";\n';
    fs.writeFileSync(path.join(tempProjectDir, "src", "hello.ts"), postApplyEdit);

    const rollbackConflictRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${task.task_id}/rollback`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(rollbackConflictRes.status).toBe(200);
    const rollbackConflictPoll = await worker.pollOnce();
    expect(rollbackConflictPoll.status).toBe("failed");

    // Post-apply manual edit MUST remain untouched on disk!
    expect(
      fs.readFileSync(path.join(tempProjectDir, "src", "hello.ts"), "utf8"),
    ).toBe(postApplyEdit);
    expect(fs.existsSync(path.join(tempProjectDir, "src", "extra.ts"))).toBe(true);
  });

  it("4) aborts mid-stream execution in < 1.5s across BOTH local OAR and cloud SSE paths and converges bubble/task cleanly", async () => {
    const workspacesDir = createTempDir("stop-workspaces");
    const devCred = "bcc_v09_stop_runner";

    let cloudSignalAborted = false;
    let notifyCloudChunkSent: (() => void) | null = null;
    const cloudChunkSentPromise = new Promise<void>((resolve) => {
      notifyCloudChunkSent = resolve;
    });

    const slowCloudFetch: typeof fetch = async (_input, init) => {
      await Promise.resolve();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"content":"云端已输出第一段分析内容，准备继续..."}}]}\n\n',
            ),
          );
          notifyCloudChunkSent?.();
          const onAbort = (): void => {
            cloudSignalAborted = true;
            try {
              controller.error(new DOMException("Aborted", "AbortError"));
            } catch {
              // Ignore already closed stream
            }
          };
          if (init?.signal?.aborted) {
            onAbort();
          } else {
            init?.signal?.addEventListener("abort", onAbort, { once: true });
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    };

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      cloudLlmFetch: slowCloudFetch,
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_stop",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);
    await sendRunnerHeartbeat(gateway, devCred);

    // 4A. Local OAR mid-stream stop (< 1.5s)
    let oarSignalAborted = false;
    let notifyOarTurnStarted: (() => void) | null = null;
    const oarTurnStartedPromise = new Promise<void>((resolve) => {
      notifyOarTurnStarted = resolve;
    });

    const slowOarRuntime = createControlledScriptedRuntime({
      id: "antigravity",
      model: "antigravity-slow-stop",
      async onTurn({ signal, say }) {
        say("本地 Antigravity 已开始扫描代码库...");
        notifyOarTurnStarted?.();
        await new Promise<void>((_resolve, reject) => {
          const onAbort = (): void => {
            oarSignalAborted = true;
            reject(new Error("aborted by user"));
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
        });
        return "unreachable";
      },
    });

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway),
      customRuntimes: { antigravity: slowOarRuntime },
    });

    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
      headers: { "x-actor-handle": "alice" },
      body: { body: "请执行一个耗时分析任务" },
    });
    await gateway.botOrchestrator.waitForIdle();

    const dmTasksRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
      headers: { "x-actor-handle": "alice" },
    });
    const dmBeforeStop = dmTasksRes.body as {
      messages: PlatformMessageView[];
      tasks: WorkspaceTaskView[];
    };
    const runningOarTask = dmBeforeStop.tasks[0];
    expect(runningOarTask).toBeDefined();
    if (!runningOarTask) throw new Error("Expected running OAR task");

    const pollPromise = worker.pollOnce();
    await oarTurnStartedPromise;

    const oarStopStart = Date.now();
    const stopOarRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${runningOarTask.task_id}/stop`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(stopOarRes.status).toBe(200);

    const pollOutcome = await pollPromise;
    const oarStopElapsedMs = Date.now() - oarStopStart;

    expect(oarSignalAborted).toBe(true);
    expect(pollOutcome.status).toBe("stopped");
    expect(oarStopElapsedMs).toBeLessThan(1500);

    const dmAfterStopRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads/thr_dm_alice_agy/messages",
      headers: { "x-actor-handle": "alice" },
    });
    const dmAfterStop = dmAfterStopRes.body as {
      messages: PlatformMessageView[];
      tasks: WorkspaceTaskView[];
    };
    const stoppedOarTask = dmAfterStop.tasks.find(
      (t) => t.task_id === runningOarTask.task_id,
    );
    const stoppedOarMsg = dmAfterStop.messages.find(
      (m) =>
        m.sender.kind === "bot" &&
        m.task_card?.task_id === runningOarTask.task_id,
    );
    expect(stoppedOarTask?.status).toBe("stopped");
    expect(stoppedOarTask?.status_label_zh).toBe("已停止");
    expect(stoppedOarMsg?.streaming_state).toBe("final");
    expect(stoppedOarMsg?.body).toContain("_[已手动停止生成]_");

    // 4B. Cloud SSE mid-stream stop (< 1.5s)
    await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_openai",
      headers: { "x-actor-handle": "alice" },
      body: { api_key: "sk-test-stop-key-1234567890" },
    });
    await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: { "x-actor-handle": "alice" },
      body: {
        handle: "slow_cloud_bot",
        display_name: "慢速云端流式助手",
        bot_engine: "cloud_api",
        cloud_provider_id: "prov_openai",
        cloud_model: "gpt-4o-mini",
      },
    });
    const cloudDm = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: { "x-actor-handle": "alice" },
      body: { thread_kind: "direct", target_handle: "slow_cloud_bot" },
    });
    const cloudThreadId = (cloudDm.body as { thread: PlatformThreadSummary })
      .thread.thread_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${cloudThreadId}/messages`,
      headers: { "x-actor-handle": "alice" },
      body: { body: "请详细展开一份万字技术分析" },
    });

    await cloudChunkSentPromise;
    // Wait briefly so the first chunk is persisted to the streaming message
    let streamingMsg: PlatformMessageView | undefined;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const checkRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${cloudThreadId}/messages`,
        headers: { "x-actor-handle": "alice" },
      });
      const msgs = (checkRes.body as { messages: PlatformMessageView[] })
        .messages;
      const candidate = msgs.find(
        (m) =>
          m.sender.handle === "slow_cloud_bot" &&
          m.body.includes("云端已输出第一段分析内容"),
      );
      if (candidate) {
        streamingMsg = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(streamingMsg).toBeDefined();
    if (!streamingMsg) throw new Error("Expected streaming cloud message");

    const cloudStopStart = Date.now();
    const stopCloudRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/messages/${streamingMsg.message_id}/stop`,
      headers: { "x-actor-handle": "alice" },
      body: {},
    });
    expect(stopCloudRes.status).toBe(200);
    await gateway.botOrchestrator.waitForIdle();
    const cloudStopElapsedMs = Date.now() - cloudStopStart;

    expect(cloudSignalAborted).toBe(true);
    expect(cloudStopElapsedMs).toBeLessThan(1500);

    const cloudAfterRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${cloudThreadId}/messages`,
      headers: { "x-actor-handle": "alice" },
    });
    const cloudAfter = cloudAfterRes.body as {
      messages: PlatformMessageView[];
      tasks: WorkspaceTaskView[];
    };
    const finalCloudMsg = cloudAfter.messages.find(
      (m) => m.message_id === streamingMsg?.message_id,
    );
    expect(finalCloudMsg?.streaming_state).toBe("final");
    expect(finalCloudMsg?.body).toContain("云端已输出第一段分析内容");
    expect(finalCloudMsg?.body).toContain("_[已手动停止生成]_");
    expect(finalCloudMsg?.task_card?.status).toBe("stopped");
  });

  it("5) exposes required v0.9 Step N1 UI data-testid anchors cleanly in apps/web/src/client", () => {
    const clientRoot = path.join(REPO_ROOT, "apps", "web", "src", "client");
    const filesToCheck = [
      path.join(clientRoot, "components", "ImStage.tsx"),
      path.join(clientRoot, "components", "WorkspaceStage.tsx"),
      path.join(clientRoot, "components", "InspectorDrawer.tsx"),
      path.join(clientRoot, "components", "Modals.tsx"),
    ];
    const combined = filesToCheck
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");

    const requiredV09TestIds = [
      "bind-project-dir-btn",
      "bind-project-dir-modal",
      "bind-project-dir-input",
      "confirm-bind-project-dir-btn",
      "unbind-project-dir-btn",
      "stop-bot-btn",
      "approve-task-btn",
      "revise-task-btn",
      "submit-revise-btn",
      "rollback-task-btn",
    ];
    for (const id of requiredV09TestIds) {
      expect(combined, `Missing data-testid="${id}"`).toContain(
        `data-testid="${id}"`,
      );
    }
  });
});
