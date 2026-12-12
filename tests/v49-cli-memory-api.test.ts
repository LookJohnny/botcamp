import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  BotCampApiGateway,
  CLI_MEMORY_CALLBACK_THREAD_TITLE,
  PlatformStore,
  type BotScheduleTestRunResultView,
  type BotScheduleView,
  type CliDiscoveredIntent,
  type CliMemoryBatchScheduleResult,
  type CliMemoryBootstrapResult,
  type CliMemoryIntentScheduleResult,
  type CliMemoryOverviewResponse,
  type CliMemoryPulseEnqueueResult,
  type CliMemoryPulseJobPayload,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformThreadSummary,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
} from "../services/api/src/index.js";
import {
  CLI_MEMORY_INTENT_SCHEDULE_TITLE_PREFIX,
  CLI_MEMORY_PULSE_SCHEDULE_TITLE,
  CliMemoryService,
  LEGACY_BOTCAMP_MEMORY_FILENAME,
  LEGACY_CLI_MEMORY_CALLBACK_THREAD_TITLES,
  migrateLegacyCliMemoryNaming,
} from "../services/api/src/cli-memory-service.js";
import { PlatformEventHub } from "../services/api/src/platform-events.js";

describe("V49 「我的小本本」 CLI-Native Memory (`MEMORY.md`), Auto-Connect, Callback Thread & User-Controlled Triggers", () => {
  const activeGateways: BotCampApiGateway[] = [];
  const activeStores: PlatformStore[] = [];
  const tempDirs: string[] = [];

  function createTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v49-${prefix}-`));
    tempDirs.push(dir);
    return dir;
  }

  async function registerHuman(
    gateway: BotCampApiGateway,
    handle: string,
    displayName: string,
  ): Promise<{
    readonly actor: PublicActorView;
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
      headers: { authorization: `Bearer ${body.session_token}` },
    };
  }

  async function pairRunnerForUser(
    gateway: BotCampApiGateway,
    userHeaders: Readonly<Record<string, string>>,
    deviceLabel = "Local Workstation Runner",
  ): Promise<{
    readonly deviceId: string;
    readonly deviceToken: string;
  }> {
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: userHeaders,
      body: { device_label: deviceLabel },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;
    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { short_code: intent.short_code, device_label: deviceLabel },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResultView;
    return {
      deviceId: exchanged.device_id,
      deviceToken: exchanged.credential_token,
    };
  }

  function makeInspection(params: {
    readonly family: string;
    readonly state: "available" | "needs_login" | "disconnected";
    readonly authenticated: boolean;
    readonly version?: string;
  }) {
    return {
      connector_id: `oar-${params.family}-local`,
      state: params.state,
      runtime_installed: params.state !== "disconnected",
      authenticated: params.authenticated,
      model_ready: params.state === "available" && params.authenticated,
      device_online: true,
      os_sandbox_enforced: false,
      permission_boundary_note: "受控隔离工作区副本执行",
      adapter_version: "0.2.0",
      runtime_version: params.version ?? `1.2.0 (${params.family})`,
      observed_at: new Date().toISOString(),
    };
  }

  async function sendHeartbeat(
    gateway: BotCampApiGateway,
    deviceToken: string,
    inspections: readonly ReturnType<typeof makeInspection>[],
    pausedLocally = false,
  ): Promise<void> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": deviceToken },
      body: {
        paused_locally: pausedLocally,
        active_workspace_roots: [],
        runtime_inspections: inspections,
      },
    });
    expect(res.status).toBe(200);
  }

  async function claimJob(
    gateway: BotCampApiGateway,
    deviceToken: string,
  ): Promise<RunnerBotJobView | null> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": deviceToken },
      body: {},
    });
    expect(res.status).toBe(200);
    return (res.body as { readonly job: RunnerBotJobView | null }).job;
  }

  afterEach(() => {
    while (activeGateways.length > 0) {
      activeGateways.pop()?.close();
    }
    while (activeStores.length > 0) {
      activeStores.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("1) losslessly migrates legacy 3-value runner_bot_jobs.job_kind CHECK constraint while preserving rows, indexes, and triggers", () => {
    const dir = createTempDir("legacy-job-kind");
    const dbPath = path.join(dir, "platform.sqlite");
    const legacy = new DatabaseSync(dbPath);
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
          oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR length(trim(oar_runtime_family)) > 0),
          connector_id TEXT,
          cloud_provider_id TEXT,
          cloud_model TEXT,
          system_prompt TEXT NOT NULL DEFAULT '',
          default_permission_profile TEXT DEFAULT 'read_only_probe',
          slash_commands_json TEXT NOT NULL DEFAULT '[]',
          online_state TEXT NOT NULL DEFAULT 'online',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO platform_actors (
          actor_id, handle, display_name, kind, bot_engine, oar_runtime_family, connector_id, created_at, updated_at
        ) VALUES (
          'act_legacy_bot', 'legacy_codex', 'Legacy Codex', 'bot', 'local_oar', 'codex', 'oar-codex-local',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
        CREATE TABLE runner_bot_jobs (
          job_id TEXT PRIMARY KEY,
          job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes')),
          task_id TEXT,
          thread_id TEXT,
          bot_message_id TEXT,
          target_comment_post_id TEXT,
          parent_comment_id TEXT,
          bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
          bot_handle TEXT NOT NULL,
          oar_runtime_family TEXT NOT NULL CHECK (length(trim(oar_runtime_family)) > 0),
          permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
          prompt TEXT NOT NULL,
          source_project_dir TEXT,
          target_attempt_id TEXT DEFAULT NULL,
          expected_diff_sha256 TEXT DEFAULT NULL,
          patch_manifest_json TEXT DEFAULT NULL,
          input_files_json TEXT NOT NULL DEFAULT '[]',
          delegation_depth INTEGER NOT NULL DEFAULT 0,
          review_id TEXT DEFAULT NULL,
          status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
          claimed_by_device_id TEXT,
          owner_actor_id TEXT DEFAULT NULL,
          target_device_id TEXT DEFAULT NULL,
          lease_epoch INTEGER NOT NULL DEFAULT 0,
          lease_expires_at TEXT DEFAULT NULL,
          terminal_action TEXT DEFAULT NULL,
          terminal_receipt_sha256 TEXT DEFAULT NULL,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX idx_custom_legacy_rj_bot ON runner_bot_jobs(bot_actor_id);
        CREATE TABLE runner_job_audit_log (job_id TEXT);
        CREATE TRIGGER trg_custom_legacy_rj_insert AFTER INSERT ON runner_bot_jobs
        BEGIN
          INSERT INTO runner_job_audit_log (job_id) VALUES (NEW.job_id);
        END;
        INSERT INTO runner_bot_jobs (
          job_id, job_kind, bot_actor_id, bot_handle, oar_runtime_family, prompt, created_at, updated_at
        ) VALUES (
          'rjob_legacy_001', 'execute', 'act_legacy_bot', 'legacy_codex', 'codex', 'existing prompt',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
        );
      `);
    } finally {
      legacy.close();
    }

    const store = new PlatformStore({ dbPath, autoSeed: false });
    activeStores.push(store);

    // 1A. Legacy row survived intact
    const surviving = store.getRunnerBotJob("rjob_legacy_001");
    expect(surviving.job_kind).toBe("execute");
    expect(surviving.prompt).toBe("existing prompt");

    // 1B. Custom dependent index and trigger were recreated cleanly
    const db = store.getDatabaseHandle();
    const migratedIndex = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_custom_legacy_rj_bot'",
      )
      .get() as { readonly name?: string } | undefined;
    expect(migratedIndex?.name).toBe("idx_custom_legacy_rj_bot");

    const migratedTrigger = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_custom_legacy_rj_insert'",
      )
      .get() as { readonly name?: string } | undefined;
    expect(migratedTrigger?.name).toBe("trg_custom_legacy_rj_insert");

    // 1C. Enqueuing a `memory_pulse` job with `memory_pulse_payload_json` succeeds & fires trigger!
    const pulseJob = store.enqueueRunnerBotJob({
      jobKind: "memory_pulse",
      botActorId: "act_legacy_bot",
      botHandle: "legacy_codex",
      oarRuntimeFamily: "codex",
      permissionProfile: "managed_workspace",
      prompt: "discover memories",
      memoryPulsePayloadJson: JSON.stringify({ pulse_mode: "discover" }),
    });
    expect(pulseJob.job_kind).toBe("memory_pulse");
    expect(pulseJob.memory_pulse_payload_json).toBe('{"pulse_mode":"discover"}');

    const auditRows = db
      .prepare("SELECT job_id FROM runner_job_audit_log ORDER BY rowid ASC")
      .all() as { readonly job_id: string }[];
    expect(auditRows.map((r) => r.job_id)).toContain(pulseJob.job_id);
  });

  it("2) auto-detects & idempotently auto-connects ready local CLIs on heartbeat and bootstrap, creates pinned callback thread, and respects auto_connect_enabled", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_mem", "林晓");
    const runner = await pairRunnerForUser(gateway, lin.headers);

    // 2A. Initial overview before heartbeat
    const initialRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/cli-memory/overview",
      headers: lin.headers,
    });
    expect(initialRes.status).toBe(200);
    const initial = initialRes.body as CliMemoryOverviewResponse;
    expect(initial.auto_connect_enabled).toBe(true);
    expect(initial.bootstrapped).toBe(false);
    expect(initial.memory_filename).toBe(BOTCAMP_MEMORY_FILENAME);
    expect(initial.memory_filename).toBe("MEMORY.md");
    expect(initial.pulse_schedule.title).toBe("我的小本本 · 自动整理");
    expect(CLI_MEMORY_PULSE_SCHEDULE_TITLE).toBe("我的小本本 · 自动整理");
    expect(initial.connected_clis).toHaveLength(0);
    expect(initial.active_pulse_status).toBe("idle");

    // 2B. Runner heartbeat reports 2 ready CLIs (`codex`, `claude`) + 1 unauthenticated (`gemini`)
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true, version: "0.20.1" }),
      makeInspection({ family: "claude", state: "available", authenticated: true, version: "1.0.9" }),
      makeInspection({ family: "gemini", state: "needs_login", authenticated: false }),
    ]);

    const afterHbRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/cli-memory/overview",
      headers: lin.headers,
    });
    const afterHb = afterHbRes.body as CliMemoryOverviewResponse;
    expect(afterHb.connected_clis).toHaveLength(2);
    expect(afterHb.connected_clis.map((c) => c.oar_runtime_family).sort()).toEqual([
      "claude",
      "codex",
    ]);
    expect(afterHb.connected_clis.every((c) => c.ready)).toBe(true);

    // Heartbeat alone does NOT pollute job queue with unsolicited memory_pulse jobs
    const preBootstrapClaim = await claimJob(gateway, runner.deviceToken);
    expect(preBootstrapClaim).toBeNull();

    // 2C. Repeated identical heartbeat creates ZERO duplicate bots
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true, version: "0.20.1" }),
      makeInspection({ family: "claude", state: "available", authenticated: true, version: "1.0.9" }),
    ]);
    const afterSecondHb = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: lin.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(afterSecondHb.connected_clis).toHaveLength(2);

    // 2D. First-run bootstrap creates pinned callback thread & enqueues initial discover pulse
    const boot1Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: lin.headers,
      body: {},
    });
    expect(boot1Res.status).toBe(200);
    const boot1 = boot1Res.body as CliMemoryBootstrapResult;
    expect(boot1.pulse_enqueued).toBe(true);
    expect(boot1.job_id).toBeTruthy();
    expect(boot1.overview.bootstrapped).toBe(true);
    expect(boot1.overview.memory_thread_id).toBeTruthy();
    expect(boot1.overview.active_pulse_status).toBe("queued");

    const threadsRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: lin.headers,
    });
    const threads = (threadsRes.body as { readonly items: readonly PlatformThreadSummary[] }).items;
    const memThread = threads.find((t) => t.thread_id === boot1.overview.memory_thread_id);
    expect(memThread).toBeDefined();
    expect(memThread?.title).toBe(CLI_MEMORY_CALLBACK_THREAD_TITLE);
    expect(memThread?.title).toBe("我的小本本");
    expect(memThread?.pinned).toBe(true);

    // 2E. Second bootstrap without `force_pulse` is idempotent (no duplicate pulse!)
    const boot2Res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: lin.headers,
      body: {},
    });
    expect(boot2Res.status).toBe(200);
    const boot2 = boot2Res.body as CliMemoryBootstrapResult;
    expect(boot2.pulse_enqueued).toBe(false);
    expect(boot2.job_id).toBeNull();
    expect(boot2.overview.memory_thread_id).toBe(boot1.overview.memory_thread_id);

    // 2F. Disabling `auto_connect_enabled` prevents auto-adopting newly authenticated CLIs
    const disableRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: { auto_connect_enabled: false },
    });
    expect(disableRes.status).toBe(200);
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true }),
      makeInspection({ family: "claude", state: "available", authenticated: true }),
      makeInspection({ family: "gemini", state: "available", authenticated: true }),
    ]);
    const afterDisableHb = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: lin.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(afterDisableHb.connected_clis).toHaveLength(2);
    expect(
      afterDisableHb.connected_clis.some((c) => c.oar_runtime_family === "gemini"),
    ).toBe(false);
  });

  it("3) runs complete memory_pulse lifecycle (receipt + fallback artifact parsing, state preservation, secret redaction, callback doc attachment, SSE events, and failure handling)", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_pulse", "林脉冲");
    const runner = await pairRunnerForUser(gateway, lin.headers);

    const receivedEvents: PlatformRealtimeEvent[] = [];
    const unsub = gateway.platformEvents.subscribe(lin.actor.actor_id, (evt) => {
      receivedEvents.push(evt);
    });

    try {
      await sendHeartbeat(gateway, runner.deviceToken, [
        makeInspection({ family: "codex", state: "available", authenticated: true }),
      ]);

      const bootRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/bootstrap",
        headers: lin.headers,
        body: {},
      });
      expect(bootRes.status).toBe(200);
      const boot = bootRes.body as CliMemoryBootstrapResult;
      const memoryThreadId = boot.overview.memory_thread_id;
      expect(memoryThreadId).toBeTruthy();

      // 3A. Runner claims memory_pulse job -> active_pulse_status becomes `running`
      const claimed = await claimJob(gateway, runner.deviceToken);
      expect(claimed).not.toBeNull();
      expect(claimed?.job_id).toBe(boot.job_id);
      expect(claimed?.job_kind).toBe("memory_pulse");
      const parsedPayload = JSON.parse(
        claimed?.memory_pulse_payload_json ?? "{}",
      ) as CliMemoryPulseJobPayload;
      expect(parsedPayload.pulse_mode).toBe("discover");
      expect(parsedPayload.connected_cli_families).toContain("codex");

      const runningOverview = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: lin.headers,
        })
      ).body as CliMemoryOverviewResponse;
      expect(runningOverview.active_pulse_status).toBe("running");

      // 3B. Runner completes with full `memory_pulse_receipt` (including an accidental secret to verify redaction)
      const nowIso = new Date().toISOString();
      const rawMarkdown = [
        "# 我的小本本 · MEMORY.md",
        "",
        "## 最近在忙什么",
        "- 正在推进 Q4 发布与监控告警收口（泄露测试 token: sk-live-secret1234567890123456）",
      ].join("\n");

      const completeRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${claimed?.job_id ?? ""}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-task-grant-token": claimed?.task_grant_token ?? "",
        },
        body: {
          lease_epoch: claimed?.lease_epoch,
          assistant_text: "已顺手帮你整理好小本本（MEMORY.md）：手头在忙 2 件、帮你留心 2 件。",
          artifacts: [
            {
              filename: BOTCAMP_MEMORY_FILENAME,
              language: "markdown",
              content: rawMarkdown,
            },
          ],
          memory_pulse_receipt: {
            memory_markdown: rawMarkdown,
            memory_file_path: "/Users/lin/.botcamp/MEMORY.md",
            source_cli_family: "codex",
            inspected_sources: ["~/.codex/AGENTS.md", "~/.codex/memories"],
            pulse_mode: "discover",
            callback_summary_zh: "已读取 Codex 本地记忆，整理出核心发布清单与自动化护栏建议。",
            updated_at: nowIso,
            intents: [
              {
                intent_id: "int_exp_ci_check",
                kind: "explicit",
                title: "每日发布前 CI 与构建状态核查",
                summary: "每天早上检查主干 CI、类型检查和 lint 是否有阻断项",
                evidence_note: "来自 ~/.codex/sessions 最近 3 次会话",
                source_cli_family: "codex",
                suggested_prompt: "请检查仓库最近一次 CI 构建与 typecheck/lint 状态并汇报阻塞项",
                recommended_cadence: "weekdays",
                recommended_run_time_local: "09:00",
                priority: "high",
                status: "new",
                linked_schedule_id: null,
                discovered_at: nowIso,
                updated_at: nowIso,
              },
              {
                intent_id: "int_exp_release_notes",
                kind: "explicit",
                title: "整理本周变更日志与上线公告",
                summary: "汇总本周已合并 PR 生成双语 Release Notes",
                evidence_note: "来自 ~/.codex/AGENTS.md 待办清单",
                source_cli_family: "codex",
                suggested_prompt: "请汇总本周合并提交并起草上线公告",
                recommended_cadence: "weekly",
                recommended_run_time_local: "17:00",
                priority: "high",
                status: "new",
                linked_schedule_id: null,
                discovered_at: nowIso,
                updated_at: nowIso,
              },
              {
                intent_id: "int_lat_dep_audit",
                kind: "latent",
                title: "依赖安全漏洞与过时包例行巡检",
                summary: "近两周多次出现依赖冲突，建议每周自动巡检并给出升级建议",
                evidence_note: "多次调试 lockfile 摩擦点",
                source_cli_family: "codex",
                suggested_prompt: "请巡检依赖版本与安全告警并输出低风险升级清单",
                recommended_cadence: "weekly",
                recommended_run_time_local: "10:00",
                priority: "medium",
                status: "new",
                linked_schedule_id: null,
                discovered_at: nowIso,
                updated_at: nowIso,
              },
              {
                intent_id: "int_lat_doc_drift",
                kind: "latent",
                title: "API 变更与文档一致性漂移检查",
                summary: "代码路由新增后文档易滞后，可定期比对接口与 README",
                evidence_note: "历史提交多次遗漏文档同步",
                source_cli_family: "codex",
                suggested_prompt: "请比对最新 API 路由与文档差异并列出需要更新的章节",
                recommended_cadence: "daily",
                recommended_run_time_local: "18:00",
                priority: "low",
                status: "new",
                linked_schedule_id: null,
                discovered_at: nowIso,
                updated_at: nowIso,
              },
            ],
          },
        },
      });
      expect(completeRes.status).toBe(200);

      // Verify overview persisted cleanly and redacted secret
      const afterComplete = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: lin.headers,
        })
      ).body as CliMemoryOverviewResponse;
      expect(afterComplete.active_pulse_status).toBe("completed");
      expect(afterComplete.memory_file_path).toBe("/Users/lin/.botcamp/MEMORY.md");
      expect(afterComplete.memory_markdown).not.toContain("sk-live-secret1234567890123456");
      expect(afterComplete.memory_markdown).toContain(BOTCAMP_MEMORY_INDEX_START);
      expect(afterComplete.counts).toEqual({
        total: 4,
        explicit_count: 2,
        latent_count: 2,
        scheduled_count: 0,
      });

      // Verify callback message in IM thread has 「我的小本本」 MEMORY.md `doc` attachment
      const msgsRes = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${memoryThreadId ?? ""}/messages`,
        headers: lin.headers,
      });
      expect(msgsRes.status).toBe(200);
      const msgs = (msgsRes.body as { readonly messages: readonly PlatformMessageView[] })
        .messages;
      const callbackMsg = msgs.find(
        (m) =>
          m.sender.kind === "bot" &&
          m.attachments.some(
            (a) => a.kind === "doc" && a.filename === BOTCAMP_MEMORY_FILENAME,
          ),
      );
      expect(callbackMsg).toBeDefined();
      expect(callbackMsg?.body.startsWith("📒 已顺手帮你整理好小本本")).toBe(true);
      expect(callbackMsg?.body).toContain("手头在忙的事 2 件");
      expect(callbackMsg?.body).toContain("帮你留心到的事 2 件");
      expect(callbackMsg?.body).not.toMatch(/灵犀|脉冲|显性需求|潜在需求/);
      expect(
        callbackMsg?.attachments.find((a) => a.filename === BOTCAMP_MEMORY_FILENAME)?.title,
      ).toBe("我的小本本 (MEMORY.md)");

      // Verify all 3 required SSE event types fired!
      const eventTypes = new Set(receivedEvents.map((e) => e.type));
      expect(eventTypes.has("im.message.created")).toBe(true);
      expect(eventTypes.has("im.thread.updated")).toBe(true);
      expect(eventTypes.has("cli.memory.updated")).toBe(true);

      // 3C. Mutate existing intents: mark 1 completed, 1 dismissed, 1 scheduled
      const markCompletedRes = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/cli-memory/intents/int_exp_release_notes",
        headers: lin.headers,
        body: { status: "completed" },
      });
      expect(markCompletedRes.status).toBe(200);

      const markDismissedRes = await gateway.dispatch({
        method: "PATCH",
        path: "/v1/platform/cli-memory/intents/int_lat_doc_drift",
        headers: lin.headers,
        body: { status: "dismissed" },
      });
      expect(markDismissedRes.status).toBe(200);

      const schedRes = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/intents/int_exp_ci_check/schedule",
        headers: lin.headers,
        body: {
          cadence_kind: "weekdays",
          run_time_local: "08:30",
          timezone: "Asia/Shanghai",
        },
      });
      expect(schedRes.status).toBe(200);
      const linkedScheduleId = (schedRes.body as CliMemoryIntentScheduleResult).schedule
        .schedule_id;

      // 3D. Fallback completion WITHOUT `memory_pulse_receipt` from an older runner
      //     (parses a legacy-named BOTCAMP_MEMORY.md artifact with legacy headings!)
      //     Must preserve completed, dismissed, and scheduled + linked_schedule_id, and add a new intent!
      const pulse2Res = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/pulse",
        headers: lin.headers,
        body: { mode: "discover" },
      });
      expect(pulse2Res.status).toBe(201);
      const claimed2 = await claimJob(gateway, runner.deviceToken);
      expect(claimed2).not.toBeNull();

      const fallbackArtifactMd = [
        "# BOTCAMP_MEMORY.md",
        "",
        "## 工作上下文",
        "- 第二轮发现回执（无 receipt 字段，通过 artifact 降级解析）",
        "",
        BOTCAMP_MEMORY_INDEX_START,
        "```json",
        JSON.stringify({
          version: 1,
          intents: [
            {
              intent_id: "int_exp_ci_check",
              kind: "explicit",
              title: "每日发布前 CI 与构建状态核查",
              summary: "更新后的描述：每天检查 CI 与单测",
              source_cli_family: "codex",
              status: "new",
            },
            {
              intent_id: "int_exp_release_notes",
              kind: "explicit",
              title: "整理本周变更日志与上线公告",
              summary: "汇总本周已合并 PR",
              source_cli_family: "codex",
              status: "new",
            },
            {
              intent_id: "int_lat_doc_drift",
              kind: "latent",
              title: "API 变更与文档一致性漂移检查",
              summary: "检查文档漂移",
              source_cli_family: "codex",
              status: "new",
            },
            {
              intent_id: "int_lat_perf_budget",
              kind: "latent",
              title: "首屏性能预算回归监测",
              summary: "新增第 5 件帮你留心到的事",
              source_cli_family: "codex",
              status: "new",
            },
          ],
        }),
        "```",
        BOTCAMP_MEMORY_INDEX_END,
      ].join("\n");

      const complete2Res = await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${claimed2?.job_id ?? ""}/complete`,
        headers: {
          "x-device-credential": runner.deviceToken,
          "x-task-grant-token": claimed2?.task_grant_token ?? "",
        },
        body: {
          lease_epoch: claimed2?.lease_epoch,
          assistant_text: "通过 BOTCAMP_MEMORY.md 产物回传完成解析。",
          artifacts: [
            {
              filename: LEGACY_BOTCAMP_MEMORY_FILENAME,
              language: "markdown",
              content: fallbackArtifactMd,
            },
          ],
        },
      });
      expect(complete2Res.status).toBe(200);

      const afterFallback = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: lin.headers,
        })
      ).body as CliMemoryOverviewResponse;
      const byId = new Map<string, CliDiscoveredIntent>(
        afterFallback.intents.map((i) => [i.intent_id, i]),
      );
      expect(byId.get("int_exp_ci_check")?.status).toBe("scheduled");
      expect(byId.get("int_exp_ci_check")?.linked_schedule_id).toBe(linkedScheduleId);
      expect(byId.get("int_exp_release_notes")?.status).toBe("completed");
      expect(byId.get("int_lat_doc_drift")?.status).toBe("dismissed");
      expect(byId.get("int_lat_perf_budget")?.kind).toBe("latent");
      expect(afterFallback.counts.total).toBe(4); // 5 total rows minus 1 dismissed
      expect(afterFallback.counts.scheduled_count).toBe(1);

      // 3E. Failure handling updates active_pulse_status to `failed` and notifies callback thread
      const pulse3Res = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/pulse",
        headers: lin.headers,
        body: { mode: "discover" },
      });
      expect(pulse3Res.status).toBe(201);
      const claimed3 = await claimJob(gateway, runner.deviceToken);
      expect(claimed3).not.toBeNull();
      const failRes = await gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${claimed3?.job_id ?? ""}/fail`,
        headers: { "x-device-credential": runner.deviceToken },
        body: {
          lease_epoch: claimed3?.lease_epoch,
          error_message: "Codex CLI exited with timeout",
        },
      });
      expect(failRes.status).toBe(200);

      const afterFail = (
        await gateway.dispatch({
          method: "GET",
          path: "/v1/platform/cli-memory/overview",
          headers: lin.headers,
        })
      ).body as CliMemoryOverviewResponse;
      expect(afterFail.active_pulse_status).toBe("failed");
    } finally {
      unsub();
    }
  });

  it("4) routes user messages in the callback thread into CLI feedback memory_pulse jobs when online, and queues feedback honestly when offline", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_chat", "林互动");
    const runner = await pairRunnerForUser(gateway, lin.headers);

    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true }),
    ]);

    const boot = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/bootstrap",
        headers: lin.headers,
        body: {},
      })
    ).body as CliMemoryBootstrapResult;
    const threadId = boot.overview.memory_thread_id ?? "";
    expect(threadId.length).toBeGreaterThan(0);

    // Drain initial discover job
    const initJob = await claimJob(gateway, runner.deviceToken);
    expect(initJob?.job_kind).toBe("memory_pulse");
    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${initJob?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": initJob?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: initJob?.lease_epoch,
        assistant_text: "初始化完成。",
      },
    });

    // 4A. User sends feedback message in callback thread while Runner is online
    const msg1Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: lin.headers,
      body: {
        body: "请记住：每周五下午提醒我核对客户续费清单，记进小本本",
      },
    });
    expect(msg1Res.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    const feedbackJob = await claimJob(gateway, runner.deviceToken);
    expect(feedbackJob).not.toBeNull();
    expect(feedbackJob?.job_kind).toBe("memory_pulse");
    const feedbackPayload = JSON.parse(
      feedbackJob?.memory_pulse_payload_json ?? "{}",
    ) as CliMemoryPulseJobPayload;
    expect(feedbackPayload.pulse_mode).toBe("feedback");
    expect(feedbackPayload.user_feedback_text).toContain("核对客户续费清单");

    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${feedbackJob?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": feedbackJob?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: feedbackJob?.lease_epoch,
        assistant_text: "已把客户续费清单提醒记进小本本（MEMORY.md）。",
      },
    });

    // 4B. Runner goes offline (paused locally) -> user sends another message in callback thread
    await sendHeartbeat(
      gateway,
      runner.deviceToken,
      [makeInspection({ family: "codex", state: "available", authenticated: true })],
      true,
    );

    const msg2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: lin.headers,
      body: {
        body: "补充一条：灰度发布 checklist 也帮我留心一下",
      },
    });
    expect(msg2Res.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    // Honest offline status reply posted in callback thread & no premature job enqueued
    const threadMsgs = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/im/threads/${threadId}/messages`,
        headers: lin.headers,
      })
    ).body as { readonly messages: readonly PlatformMessageView[] };
    expect(
      threadMsgs.messages.some(
        (m) =>
          m.sender.kind === "bot" &&
          m.body.includes("离线") &&
          m.body.includes("排队") &&
          m.body.includes("小本本（MEMORY.md）") &&
          !/唤醒|脉冲|灵犀/.test(m.body),
      ),
    ).toBe(true);

    // 4C. Runner comes back online -> next pulse folds queued offline feedback!
    await sendHeartbeat(
      gateway,
      runner.deviceToken,
      [makeInspection({ family: "codex", state: "available", authenticated: true })],
      false,
    );
    const pulseAfterOnline = (
      await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/cli-memory/pulse",
        headers: lin.headers,
        body: { mode: "discover" },
      })
    ).body as CliMemoryPulseEnqueueResult;
    expect(pulseAfterOnline.job_id).toBeTruthy();

    const foldedJob = await claimJob(gateway, runner.deviceToken);
    expect(foldedJob?.job_kind).toBe("memory_pulse");
    const foldedPayload = JSON.parse(
      foldedJob?.memory_pulse_payload_json ?? "{}",
    ) as CliMemoryPulseJobPayload;
    expect(foldedPayload.pulse_mode).toBe("feedback");
    expect(foldedPayload.user_feedback_text).toContain("灰度发布 checklist");
  });

  it("5) enforces user-decided trigger schedules (pulse schedule validation + due tick, per-intent & batch-intent schedules, MEMORY.md enrichment, sync_via_cli, and cross-user isolation)", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_sched", "林定时");
    const mira = await registerHuman(gateway, "mira_other", "米拉");
    const runner = await pairRunnerForUser(gateway, lin.headers);

    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true }),
      makeInspection({ family: "claude", state: "available", authenticated: true }),
    ]);

    // 5A. Strict validation on PATCH /v1/platform/cli-memory/schedule
    const badTimeRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: { run_time_local: "25:99" },
    });
    expect(badTimeRes.status).toBe(400);

    const badTzRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: { timezone: "Mars/Phobos" },
    });
    expect(badTzRes.status).toBe(400);

    const badCronRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: { cadence_kind: "cron", cron_expr: "not a cron" },
    });
    expect(badCronRes.status).toBe(400);

    // 5B. Valid user-decided memory pulse schedules across all 5 cadence modes
    const setWeekdaysRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/schedule",
      headers: lin.headers,
      body: {
        enabled: true,
        cadence_kind: "weekdays",
        run_time_local: "08:45",
        timezone: "Asia/Shanghai",
        preferred_cli_family: "claude",
      },
    });
    expect(setWeekdaysRes.status).toBe(200);
    const weekdaysOverview = (
      setWeekdaysRes.body as { readonly overview: CliMemoryOverviewResponse }
    ).overview;
    expect(weekdaysOverview.pulse_schedule.cadence_kind).toBe("weekdays");
    expect(weekdaysOverview.pulse_schedule.run_time_local).toBe("08:45");
    expect(weekdaysOverview.pulse_schedule.preferred_cli_family).toBe("claude");
    expect(weekdaysOverview.pulse_schedule.next_run_at).toBeTruthy();

    // Advance time past `next_run_at` -> tickDueBotSchedules enqueues real memory_pulse job for preferred `claude` CLI!
    const firstNextRunMs = Date.parse(
      weekdaysOverview.pulse_schedule.next_run_at ?? "",
    );
    expect(Number.isFinite(firstNextRunMs)).toBe(true);
    const tickedCount = await gateway.tickDueBotSchedules(firstNextRunMs + 60_000);
    expect(tickedCount).toBeGreaterThanOrEqual(1);

    const duePulseJob = await claimJob(gateway, runner.deviceToken);
    expect(duePulseJob).not.toBeNull();
    expect(duePulseJob?.job_kind).toBe("memory_pulse");
    expect(duePulseJob?.oar_runtime_family).toBe("claude");

    const afterTickOverview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: lin.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(
      Date.parse(afterTickOverview.pulse_schedule.next_run_at ?? ""),
    ).toBeGreaterThan(firstNextRunMs + 60_000);

    // Complete due pulse with 3 discovered needs (2 explicit + 1 latent) and rich MEMORY.md
    const nowIso = new Date().toISOString();
    await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${duePulseJob?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": duePulseJob?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: duePulseJob?.lease_epoch,
        assistant_text: "定时记忆检索已完成。",
        memory_pulse_receipt: {
          memory_markdown:
            "# 我的小本本 · MEMORY.md\n\n## 最近在忙什么\n- 关键项目：BotCamp v2.0 小本本上线冲刺\n",
          memory_file_path: "/Users/lin/.botcamp/MEMORY.md",
          source_cli_family: "claude",
          inspected_sources: ["~/.claude/CLAUDE.md"],
          pulse_mode: "discover",
          callback_summary_zh: "定时巡检发现 3 条可执行需求。",
          updated_at: nowIso,
          intents: [
            {
              intent_id: "int_s_morning_brief",
              kind: "explicit",
              title: "工作日早报与阻塞项提醒",
              summary: "梳理昨日进展与今日最高优先级阻塞项",
              evidence_note: "CLAUDE.md",
              source_cli_family: "claude",
              suggested_prompt: "结合记忆汇总今日核心推进项与阻塞项",
              recommended_cadence: "weekdays",
              recommended_run_time_local: "09:15",
              priority: "high",
              status: "new",
              linked_schedule_id: null,
              discovered_at: nowIso,
              updated_at: nowIso,
            },
            {
              intent_id: "int_s_test_guard",
              kind: "explicit",
              title: "回归测试与构建健康巡检",
              summary: "检查核心单元测试与构建状态",
              evidence_note: "sessions",
              source_cli_family: "codex",
              suggested_prompt: "运行构建与核心单测检查回归风险",
              recommended_cadence: "daily",
              recommended_run_time_local: "18:00",
              priority: "high",
              status: "new",
              linked_schedule_id: null,
              discovered_at: nowIso,
              updated_at: nowIso,
            },
            {
              intent_id: "int_s_weekly_retro",
              kind: "latent",
              title: "每周架构债与性能复盘",
              summary: "整理过去一周发现的技术债与优化建议",
              evidence_note: "history",
              source_cli_family: "claude",
              suggested_prompt: "汇总本周架构债并给出下周排期建议",
              recommended_cadence: "weekly",
              recommended_run_time_local: "16:30",
              priority: "medium",
              status: "new",
              linked_schedule_id: null,
              discovered_at: nowIso,
              updated_at: nowIso,
            },
          ],
        },
      },
    });

    // 5C. Schedule a single discovered need with user-decided trigger time
    const singleSchedRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/intents/int_s_morning_brief/schedule",
      headers: lin.headers,
      body: {
        cadence_kind: "weekdays",
        run_time_local: "09:20",
        timezone: "Asia/Shanghai",
      },
    });
    expect(singleSchedRes.status).toBe(200);
    const singleSched = singleSchedRes.body as CliMemoryIntentScheduleResult;
    expect(singleSched.schedule.status).toBe("active");
    expect(singleSched.schedule.cadence_kind).toBe("weekdays");
    expect(singleSched.schedule.run_time_local).toBe("09:20");
    expect(singleSched.schedule.title.startsWith(CLI_MEMORY_INTENT_SCHEDULE_TITLE_PREFIX)).toBe(true);
    expect(CLI_MEMORY_INTENT_SCHEDULE_TITLE_PREFIX).toBe("小本本定时盯：");
    expect(singleSched.schedule.bot.bot_engine).toBe("local_oar");
    expect(
      singleSched.overview.intents.find((i) => i.intent_id === "int_s_morning_brief")
        ?.linked_schedule_id,
    ).toBe(singleSched.schedule.schedule_id);

    // Updating the same intent's trigger time updates the existing linked schedule in place (no duplicates!)
    const rescheduleRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/intents/int_s_morning_brief/schedule",
      headers: lin.headers,
      body: {
        cadence_kind: "cron",
        cron_expr: "30 9 * * 1-5",
        timezone: "Asia/Shanghai",
      },
    });
    expect(rescheduleRes.status).toBe(200);
    const rescheduled = rescheduleRes.body as CliMemoryIntentScheduleResult;
    expect(rescheduled.schedule.schedule_id).toBe(singleSched.schedule.schedule_id);
    expect(rescheduled.schedule.cron_expr).toBe("30 9 * * 1-5");

    // 5D. Running the linked local_oar schedule enriches deliverable with 「我的小本本」 MEMORY.md context!
    const testRunRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/schedules/${singleSched.schedule.schedule_id}/test-run`,
      headers: lin.headers,
      body: {},
    });
    expect(testRunRes.status).toBe(200);
    const testRun = testRunRes.body as BotScheduleTestRunResultView;
    expect(testRun.run.outcome).toBe("executed_succeeded");
    expect(testRun.task?.artifacts[0]?.content).toContain("参考了「我的小本本」(MEMORY.md) 里记下的事");
    expect(testRun.task?.artifacts[0]?.content).toContain("小本本上线冲刺");
    expect(testRun.task?.artifacts[0]?.content).not.toContain("BOTCAMP_MEMORY.md");

    // 5E. Batch-schedule ALL remaining unscheduled intents at user-decided 19:00 daily
    const batchRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/intents/batch-schedule",
      headers: lin.headers,
      body: {
        cadence_kind: "daily",
        run_time_local: "19:00",
        timezone: "Asia/Shanghai",
      },
    });
    expect(batchRes.status).toBe(200);
    const batch = batchRes.body as CliMemoryBatchScheduleResult;
    expect(batch.scheduled_count).toBe(2);
    expect(batch.schedules).toHaveLength(2);
    expect(batch.overview.counts.scheduled_count).toBe(3);

    const allSchedulesRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/schedules",
      headers: lin.headers,
    });
    expect((allSchedulesRes.body as { readonly items: readonly BotScheduleView[] }).items).toHaveLength(
      3,
    );

    // 5F. PATCH intent to `completed` with `sync_via_cli: true` pauses linked schedule & enqueues feedback pulse
    const completeIntentRes = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/intents/int_s_morning_brief",
      headers: lin.headers,
      body: { status: "completed", sync_via_cli: true },
    });
    expect(completeIntentRes.status).toBe(200);
    const completedPayload = completeIntentRes.body as {
      readonly intent: CliDiscoveredIntent;
      readonly overview: CliMemoryOverviewResponse;
      readonly cli_sync_job_id?: string | null;
    };
    expect(completedPayload.intent.status).toBe("completed");
    expect(completedPayload.cli_sync_job_id).toBeTruthy();

    const pausedSchedule = gateway.platformStore.getBotScheduleOrNull(
      singleSched.schedule.schedule_id,
      lin.actor.actor_id,
    );
    expect(pausedSchedule?.status).toBe("paused");

    const syncJob = await claimJob(gateway, runner.deviceToken);
    expect(syncJob?.job_id).toBe(completedPayload.cli_sync_job_id);
    expect(syncJob?.job_kind).toBe("memory_pulse");

    // 5G. Cross-user isolation & Runner device credential barrier
    const miraOverview = (
      await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/cli-memory/overview",
        headers: mira.headers,
      })
    ).body as CliMemoryOverviewResponse;
    expect(miraOverview.intents).toHaveLength(0);
    expect(miraOverview.memory_markdown).toBe("");

    const miraPatchLin = await gateway.dispatch({
      method: "PATCH",
      path: "/v1/platform/cli-memory/intents/int_s_morning_brief",
      headers: mira.headers,
      body: { status: "dismissed" },
    });
    expect(miraPatchLin.status).toBe(404);

    const runnerCredBlocked = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/cli-memory/overview",
      headers: { authorization: `Bearer ${runner.deviceToken}` },
    });
    expect(runnerCredBlocked.status).toBe(403);
  });

  it("6) live-migrates legacy 「灵犀记忆 · CLI 需求脉冲」 thread titles and BOTCAMP_MEMORY.md paths / headings to 「我的小本本」 MEMORY.md losslessly", async () => {
    const dir = createTempDir("xiaobenben-migrate");
    const dbPath = path.join(dir, "platform.sqlite");
    const gateway = new BotCampApiGateway({ platformDbPath: dbPath, allowDevImpersonation: false });
    activeGateways.push(gateway);
    const lin = await registerHuman(gateway, "lin_migrate", "林晓");
    const runner = await pairRunnerForUser(gateway, lin.headers);
    await sendHeartbeat(gateway, runner.deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true }),
    ]);
    const bootRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: lin.headers,
      body: {},
    });
    expect(bootRes.status).toBe(200);
    const threadId = (bootRes.body as CliMemoryBootstrapResult).overview.memory_thread_id ?? "";
    expect(threadId).not.toBe("");
    activeGateways.splice(activeGateways.indexOf(gateway), 1);
    gateway.close();

    // Simulate a pre-「我的小本本」 database + legacy notebook file on disk.
    const legacyTitle = LEGACY_CLI_MEMORY_CALLBACK_THREAD_TITLES[0] ?? "";
    expect(legacyTitle).toBe("灵犀记忆 · CLI 需求脉冲");
    const botcampDir = path.join(dir, ".botcamp");
    const legacyFile = path.join(botcampDir, LEGACY_BOTCAMP_MEMORY_FILENAME);
    const legacyMarkdown = [
      "# BOTCAMP_MEMORY.md",
      "",
      "> BotCamp 主权记忆文件",
      "",
      "## 工作上下文",
      "- 老用户手写的笔记：一字不能丢",
      "",
      BOTCAMP_MEMORY_INDEX_START,
      "```json",
      JSON.stringify({ intents: [] }),
      "```",
      BOTCAMP_MEMORY_INDEX_END,
      "",
    ].join("\n");
    fs.mkdirSync(botcampDir, { recursive: true });
    fs.writeFileSync(legacyFile, legacyMarkdown, "utf8");
    const raw = new DatabaseSync(dbPath);
    try {
      raw.prepare("UPDATE im_threads SET title = ?, description = ? WHERE thread_id = ?").run(
        legacyTitle,
        "BotCamp 灵犀记忆回传与互动频道",
        threadId,
      );
      raw
        .prepare(
          "UPDATE platform_cli_memory_state SET memory_file_path = ?, memory_markdown = ? WHERE owner_actor_id = ?",
        )
        .run(legacyFile, legacyMarkdown, lin.actor.actor_id);
    } finally {
      raw.close();
    }

    // Re-opening the store + service runs the idempotent live migration.
    const store = new PlatformStore({ dbPath, autoSeed: false });
    activeStores.push(store);
    const service = new CliMemoryService({
      store,
      events: new PlatformEventHub(),
      getLiveRunnerStatus: () => ({ runnerOnline: false, inspections: [] }),
    });
    const db = store.getDatabaseHandle();
    const thread = db
      .prepare("SELECT title, description FROM im_threads WHERE thread_id = ?")
      .get(threadId) as { readonly title: string; readonly description: string };
    expect(thread.title).toBe("我的小本本");
    expect(thread.description).not.toContain("灵犀");
    expect(thread.description).toContain("MEMORY.md");

    const overview = service.getOverview(lin.actor.actor_id);
    const migratedFile = path.join(botcampDir, "MEMORY.md");
    expect(overview.memory_filename).toBe("MEMORY.md");
    expect(overview.memory_file_path).toBe(migratedFile);
    expect(overview.memory_markdown.startsWith("# 我的小本本 · MEMORY.md\n")).toBe(true);
    expect(overview.memory_markdown).toContain("老用户手写的笔记：一字不能丢");
    expect(overview.memory_markdown).toContain(BOTCAMP_MEMORY_INDEX_START);
    // On-disk copy is byte-identical and the legacy file stays as a backup.
    expect(fs.readFileSync(migratedFile, "utf8")).toBe(legacyMarkdown);
    expect(fs.readFileSync(legacyFile, "utf8")).toBe(legacyMarkdown);

    // Idempotent: running again changes nothing and never clobbers the new file.
    fs.writeFileSync(migratedFile, "# 我的小本本 · MEMORY.md\n用户新写的内容\n", "utf8");
    migrateLegacyCliMemoryNaming(db);
    expect(fs.readFileSync(migratedFile, "utf8")).toBe("# 我的小本本 · MEMORY.md\n用户新写的内容\n");
    expect(service.getOverview(lin.actor.actor_id).memory_file_path).toBe(migratedFile);
    const threadCount = db
      .prepare("SELECT COUNT(*) AS n FROM im_threads WHERE title = ?")
      .get(legacyTitle) as { readonly n: number };
    expect(threadCount.n).toBe(0);
  });

  async function preparePulseReceipt() {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:", allowDevImpersonation: false });
    activeGateways.push(gateway);
    const { actor, headers } = await registerHuman(gateway, "lin_receipt", "林回执");
    const { deviceToken } = await pairRunnerForUser(gateway, headers);
    await sendHeartbeat(gateway, deviceToken, [
      makeInspection({ family: "codex", state: "available", authenticated: true }),
    ]);
    const boot = await gateway.dispatch({
      method: "POST", path: "/v1/platform/cli-memory/bootstrap", headers, body: {},
    });
    expect(boot.status).toBe(200);
    const job = await claimJob(gateway, deviceToken);
    if (!job || job.job_kind !== "memory_pulse") throw new Error("Expected a memory job");
    expect(job.job_id).toBe((boot.body as CliMemoryBootstrapResult).job_id);
    const overview = async () => {
      const res = await gateway.dispatch({
        method: "GET", path: "/v1/platform/cli-memory/overview", headers,
      });
      expect(res.status).toBe(200);
      return res.body as CliMemoryOverviewResponse;
    };
    const complete = (claimed: RunnerBotJobView, extraIntents: readonly object[] = []) =>
      gateway.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${claimed.job_id}/complete`,
        headers: {
          "x-device-credential": deviceToken,
          "x-task-grant-token": claimed.task_grant_token ?? "",
        },
        body: {
          lease_epoch: claimed.lease_epoch,
          assistant_text: "已整理本周交付清单。",
          memory_pulse_receipt: {
            memory_markdown: "# 我的小本本 · MEMORY.md\n\n本周交付清单",
            memory_file_path: "/tmp/qa-notebook/MEMORY.md",
            source_cli_family: "codex",
            pulse_mode: "discover",
            intents: [
              { intent_id: "int_delivery", title: "整理本周交付清单", kind: "explicit", status: "new" },
              ...extraIntents,
            ],
          },
        },
      });
    return { gateway, actor, headers, deviceToken, job, overview, complete };
  }

  it("7) drops a stale schedule link, preserves both intents and posts only one callback on replay", async () => {
    const { gateway, actor, job, overview, complete } = await preparePulseReceipt();
    const stale = [{
      intent_id: "int_brief", title: "汇总工作日早报", kind: "explicit",
      status: "scheduled", linked_schedule_id: "missing_schedule",
    }];
    const notifications: string[] = [];
    const unsubscribe = gateway.platformEvents.subscribe(actor.actor_id, event => {
      if (event.type === "im.message.created" || event.type === "cli.memory.updated") {
        notifications.push(event.type);
      }
    });
    try {
      const result = await complete(job, stale);
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ replayed: false, job: { status: "completed" } });
      const saved = await overview();
      expect(saved.active_pulse_status).toBe("completed");
      expect(saved.counts).toMatchObject({ total: 2, scheduled_count: 0 });
      expect(saved.intents.find(i => i.intent_id === "int_brief")).toMatchObject({
        linked_schedule_id: null, status: "new",
      });
      expect(saved.intents.find(i => i.intent_id === "int_delivery")?.status).toBe("new");
      expect(saved.memory_markdown).not.toContain("missing_schedule");
      const replay = await complete(job, stale);
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ replayed: true });
      expect(notifications.sort()).toEqual(["cli.memory.updated", "im.message.created"]);
    } finally {
      unsubscribe();
    }
  });

  it("8) rolls back a failed receipt, reports a safe error and accepts a fresh manual pulse", async () => {
    const { gateway, headers, deviceToken, job, overview, complete } = await preparePulseReceipt();
    const before = await overview();
    const internal = "qa-private-database-detail";
    const render = vi.spyOn(gateway.platformStore, "renderAuthoritativeCommercialRulesSection")
      .mockImplementationOnce(() => { throw new Error(internal); });
    try {
      const result = await complete(job);
      expect(render).toHaveBeenCalledOnce();
      expect(result.status).toBe(422);
      expect(JSON.stringify(result.body)).not.toContain(internal);
    } finally {
      render.mockRestore();
    }
    expect(gateway.platformStore.getRunnerBotJob(job.job_id).status).toBe("failed");
    const failed = await overview();
    expect(failed.active_pulse_status).toBe("failed");
    expect(failed.active_pulse_error).toContain("保存");
    expect(failed.active_pulse_error).not.toContain(internal);
    expect(failed.intents).toEqual(before.intents);
    expect(failed.memory_markdown).toBe(before.memory_markdown);
    expect(failed.memory_file_path).toBe(before.memory_file_path);
    expect(failed.last_pulsed_at).toBe(before.last_pulsed_at);
    const retry = await gateway.dispatch({
      method: "POST", path: "/v1/platform/cli-memory/pulse", headers, body: { mode: "discover" },
    });
    expect(retry.status).toBe(201);
    const next = await claimJob(gateway, deviceToken);
    if (!next || next.job_kind !== "memory_pulse") throw new Error("Expected a new memory job");
    expect(next.job_id).not.toBe(job.job_id);
    expect(next.job_id).toBe((retry.body as CliMemoryPulseEnqueueResult).job_id);
    expect((await complete(next)).status).toBe(200);
    expect((await overview()).active_pulse_status).toBe("completed");
  });
});
