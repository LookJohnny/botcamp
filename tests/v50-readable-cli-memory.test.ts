import { afterEach, describe, expect, it } from "vitest";
import { buildCliMemoryMaintenancePrompt } from "../packages/oar-host/src/index.js";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  BotCampApiGateway,
  type CliMemoryBootstrapResult,
  type CliMemoryOverviewResponse,
  type PlatformMessageView,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
} from "../services/api/src/index.js";
import {
  formatCliMemoryPulseCallbackBody,
  humanizeCliIntentCopy,
} from "../services/api/src/cli-memory-service.js";

describe("V50 Human-First CLI Memory Copywriting, UUID De-noising & Concise Callback Formatting", () => {
  const activeGateways: BotCampApiGateway[] = [];

  afterEach(() => {
    while (activeGateways.length > 0) {
      activeGateways.pop()?.close();
    }
  });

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

  async function pairRunnerAndHeartbeat(
    gateway: BotCampApiGateway,
    userHeaders: Readonly<Record<string, string>>,
    family = "antigravity",
  ): Promise<{ readonly deviceToken: string }> {
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers: userHeaders,
      body: { device_label: "Local MacBook" },
    });
    expect(intentRes.status).toBe(201);
    const intent = intentRes.body as RunnerPairIntentCreatedView;
    const exchangeRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/pair-exchange",
      body: { short_code: intent.short_code, device_label: "Local MacBook" },
    });
    expect(exchangeRes.status).toBe(200);
    const exchanged = exchangeRes.body as RunnerPairExchangeResultView;
    const hbRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": exchanged.credential_token },
      body: {
        paused_locally: false,
        active_workspace_roots: [],
        runtime_inspections: [
          {
            connector_id: `oar-${family}-local`,
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: false,
            permission_boundary_note: "受控隔离工作区副本执行",
            adapter_version: "0.2.0",
            runtime_version: `1.5.0 (${family})`,
            observed_at: new Date().toISOString(),
          },
        ],
      },
    });
    expect(hbRes.status).toBe(200);
    return { deviceToken: exchanged.credential_token };
  }

  it("1) buildCliMemoryMaintenancePrompt enforces Human-First Copy Rules for title, summary, and evidence_note", () => {
    const prompt = buildCliMemoryMaintenancePrompt({
      runtimeFamily: "antigravity",
      pulseMode: "discover",
      memoryFilePath: "/tmp/ws/MEMORY.md",
      existingMemoryMarkdown: "",
      discoveredPointers: [
        {
          family: "antigravity",
          label: "Antigravity 对话大脑",
          paths: ["/home/alice/.gemini/GEMINI.md"],
        },
      ],
    });

    for (const needle of [
      "怎么写才好读",
      "# 顺手整理「我的小本本」(MEMORY.md)",
      '手头在忙的事（kind: "explicit"）',
      '帮你留心到的事（kind: "latent"）',
      "/tmp/ws/MEMORY.md",
      "12~22",
      "24 字",
      "55 字",
      "把 LovelyJoy 多语言官网对齐上线",
      "核查跨境医疗根域 HTTPS 证书",
      "用「你…」",
      "103 处联系方式替换",
      "严禁出现会话 UUID / 哈希 ID",
      "233fa177",
      "d0b32e2c",
      "长长的绝对路径",
      BOTCAMP_MEMORY_INDEX_START,
      BOTCAMP_MEMORY_INDEX_END,
      "auth.json",
    ]) {
      expect(prompt).toContain(needle);
    }
    for (const stale of ["灵犀", "记忆脉冲", "需求脉冲", "唤醒", "显性需求", "潜在需求", "BOTCAMP_MEMORY.md"]) {
      expect(prompt).not.toContain(stale);
    }
  });

  it("2) humanizeCliIntentCopy strips raw session UUIDs, hex hashes, and verbose paths into clean second-person Chinese", () => {
    const singleDated = humanizeCliIntentCopy({
      title: "继续处理会话 233fa177 的多语言官网对齐",
      summary:
        "Antigravity 会话 233fa177（2026-12-10）用户指出线上官网和 GitHub 分支还没合并，需要先核对差异。",
      evidence_note:
        "Antigravity 会话 233fa177（2026-12-10）用户指出已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并",
    });

    expect(singleDated.title).toBe("继续处理多语言官网对齐");
    expect(singleDated.title).not.toContain("233fa177");
    expect(singleDated.summary).toBe(
      "你在 12-10 提到线上官网和 GitHub 分支还没合并，需要先核对差异。",
    );
    expect(singleDated.evidence_note).toBe(
      "你在 12-10 提到已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并",
    );

    const multiSession = humanizeCliIntentCopy({
      title: "核查跨境医疗根域 HTTPS 证书（d0b32e2c-1234-...）",
      summary:
        "用户希望每天自动核查根域 HTTPS 证书到期状态，避免线上访问告警。",
      evidence_note:
        "会话 d0b32e2c（2026-12-10）与 5178d47e（2026-12-09）中用户连续两次核查根域 HTTPS 证书并发现链不完整",
    });

    expect(multiSession.title).toBe("核查跨境医疗根域 HTTPS 证书");
    expect(multiSession.summary).toBe(
      "你希望每天自动核查根域 HTTPS 证书到期状态，避免线上访问告警。",
    );
    expect(multiSession.evidence_note).toBe(
      "你近期在会话中连续两次核查根域 HTTPS 证书并发现链不完整",
    );
    expect(multiSession.evidence_note).not.toMatch(/d0b32e2c|5178d47e/);

    const fullUuidAndPaths = humanizeCliIntentCopy({
      title: "整理官网国际化文案（233fa177-5174-4dc9-a286-9993f661288c）",
      summary:
        "排查 d0b32e2c-1234-4567-89ab-cdef01234567 与 d0b32e2c-1234-... 里遗留的 /Users/alice/projects/lovelyjoy/src/i18n/zh.ts 缺词。",
      evidence_note:
        "来自 /Users/johnnyliu/.gemini/antigravity/brain/233fa177-5174-4dc9-a286-9993f661288c/task.md 与 ~/.codex/sessions/2026/12/rollout-233fa177.jsonl",
    });

    expect(fullUuidAndPaths.title).toBe("整理官网国际化文案");
    expect(fullUuidAndPaths.summary).toBe("排查近期会话里遗留的 zh.ts 缺词。");
    expect(fullUuidAndPaths.summary).not.toContain("d0b32e2c");
    expect(fullUuidAndPaths.summary).not.toContain("/Users/alice");
    expect(fullUuidAndPaths.evidence_note).toBe("来自近期会话记录");
    expect(fullUuidAndPaths.evidence_note).not.toContain("233fa177");
    expect(fullUuidAndPaths.evidence_note).not.toContain("/Users/");

    // Idempotent & non-mutating
    const rawOriginal = {
      title: "核查证书",
      summary: "Antigravity 会话 233fa177（2026-12-10）用户指出证书即将过期。",
      evidence_note: "会话 d0b32e2c-1234-... 中用户多次提醒证书续期",
    };
    const once = humanizeCliIntentCopy(rawOriginal);
    const twice = humanizeCliIntentCopy(once);
    expect(twice).toEqual(once);
    expect(rawOriginal.summary).toContain("233fa177");
  });

  it("3) humanizeCliIntentCopy preserves natural human copy, domain vocabulary, and redaction tokens", () => {
    const demoLike = {
      title: "正在做一个 AI 社交软件，想找一位交互设计师",
      summary:
        "研究 Agent 帮我梳理了用户第一次打招呼的流程，想找人一起把它画成原型。",
      evidence_note: "你做过社交产品的交互设计，阿栀正在找有这类经验的人。",
    };
    expect(humanizeCliIntentCopy(demoLike)).toEqual(demoLike);

    const domainCopy = {
      title: "优化新用户注册与反馈面板",
      summary:
        "用户体验排查显示用户反馈面板缺少筛选，且 feedback / decade / [REDACTED_API_KEY] 文案需保持原样。",
      evidence_note: "来自 ~/.codex/sessions 最近 3 次会话，共发现 103 处改动（2026-12-10）",
    };
    const result = humanizeCliIntentCopy(domainCopy);
    expect(result.title).toBe(domainCopy.title);
    expect(result.summary).toContain("用户体验");
    expect(result.summary).toContain("用户反馈面板");
    expect(result.summary).toContain("feedback");
    expect(result.summary).toContain("decade");
    expect(result.summary).toContain("[REDACTED_API_KEY]");
    expect(result.evidence_note).toContain("103");
    expect(result.evidence_note).toContain("2026-12-10");

    // Guard against empty results if an intent only contained raw UUIDs
    const pureNoise = humanizeCliIntentCopy({
      title: "233fa177-5174-4dc9-a286-9993f661288c",
      summary: "d0b32e2c-1234-...",
      evidence_note: "（会话 233fa177）",
    });
    expect(pureNoise.title.length).toBeGreaterThan(0);
    expect(pureNoise.summary.length).toBeGreaterThan(0);
    expect(pureNoise.evidence_note.length).toBeGreaterThan(0);
    expect(pureNoise.title).not.toContain("233fa177");
    expect(pureNoise.summary).not.toContain("d0b32e2c");
    expect(pureNoise.evidence_note).not.toContain("233fa177");
  });

  it("4) formatCliMemoryPulseCallbackBody outputs concise 2-line copy with required explicit/latent counts", () => {
    const discoverBody = formatCliMemoryPulseCallbackBody({
      pulseMode: "discover",
      sourceCliFamily: "antigravity",
      explicitCount: 3,
      latentCount: 2,
    });
    const discoverLines = discoverBody.split("\n").filter((l) => l.trim().length > 0);
    expect(discoverLines).toHaveLength(2);
    expect(discoverBody.startsWith("📒 已顺手帮你整理好小本本")).toBe(true);
    expect(discoverBody).toContain("5 张记事贴");
    expect(discoverBody).toContain("手头在忙的事 3 件");
    expect(discoverBody).toContain("帮你留心到的事 2 件");
    expect(discoverBody).toContain("来源：`antigravity`");
    expect(discoverBody).toContain("点开任意一张记事贴");
    expect(discoverBody).toContain("到点替你盯着");
    expect(discoverBody).not.toContain("\n- ");

    const feedbackBody = formatCliMemoryPulseCallbackBody({
      pulseMode: "feedback",
      sourceCliFamily: "codex",
      explicitCount: 1,
      latentCount: 1,
    });
    expect(feedbackBody.split("\n")).toHaveLength(2);
    expect(feedbackBody.startsWith("📒 已按你说的改好小本本")).toBe(true);
    expect(feedbackBody).toContain("手头在忙的事 1 件");
    expect(feedbackBody).toContain("帮你留心到的事 1 件");

    const emptyBody = formatCliMemoryPulseCallbackBody({
      pulseMode: "discover",
      sourceCliFamily: "claude",
      explicitCount: 0,
      latentCount: 0,
    });
    expect(emptyBody.split("\n")).toHaveLength(2);
    expect(emptyBody).toContain("这次没有新要记的事");
    expect(emptyBody).toContain("手头在忙的事 0 件");
    expect(emptyBody).toContain("帮你留心到的事 0 件");

    for (const body of [discoverBody, feedbackBody, emptyBody]) {
      expect(body).not.toMatch(/灵犀|脉冲|唤醒|显性需求|潜在需求|意图卡片/);
    }
  });

  it("5) sanitizes both pre-existing SQLite rows on getOverview() and newly ingested pulses, and posts a concise 2-line callback message with 「我的小本本」 MEMORY.md attachment", async () => {
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      allowDevImpersonation: false,
    });
    activeGateways.push(gateway);

    const lin = await registerHuman(gateway, "lin_readable", "林可读");
    const runner = await pairRunnerAndHeartbeat(gateway, lin.headers, "antigravity");

    // 5A. Simulate legacy noisy rows already stored in platform.sqlite before upgrade
    const db = gateway.platformStore.getDatabaseHandle();
    const legacyNow = "2026-12-10T08:00:00.000Z";
    db.prepare(
      `INSERT INTO platform_cli_memory_intents (
         owner_actor_id, intent_id, kind, title, summary, evidence_note,
         source_cli_family, suggested_prompt, recommended_cadence,
         recommended_run_time_local, priority, status, linked_schedule_id,
         discovered_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      lin.actor.actor_id,
      "int_legacy_uuid_row",
      "explicit",
      "把 LovelyJoy 多语言官网对齐上线（会话 233fa177）",
      "Antigravity 会话 233fa177（2026-12-10）用户指出线上版本与 GitHub 尚未同步。",
      "Antigravity 会话 233fa177（2026-12-10）用户指出已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并",
      "antigravity",
      "核对 LovelyJoy 线上与 GitHub 分支差异并给出合并清单",
      "weekdays",
      "09:30",
      "high",
      "new",
      legacyNow,
      legacyNow,
    );

    const legacyOverviewRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/cli-memory/overview",
      headers: lin.headers,
    });
    expect(legacyOverviewRes.status).toBe(200);
    const legacyOverview = legacyOverviewRes.body as CliMemoryOverviewResponse;
    const legacyIntent = legacyOverview.intents.find(
      (i) => i.intent_id === "int_legacy_uuid_row",
    );
    expect(legacyIntent).toBeDefined();
    expect(legacyIntent?.title).toBe("把 LovelyJoy 多语言官网对齐上线");
    expect(legacyIntent?.summary).toBe(
      "你在 12-10 提到线上版本与 GitHub 尚未同步。",
    );
    expect(legacyIntent?.evidence_note).toBe(
      "你在 12-10 提到已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并",
    );

    // Non-destructive read: raw SQLite row was not mutated by GET overview
    const rawStored = db
      .prepare(
        "SELECT evidence_note FROM platform_cli_memory_intents WHERE owner_actor_id = ? AND intent_id = ?",
      )
      .get(lin.actor.actor_id, "int_legacy_uuid_row") as
      | { readonly evidence_note: string }
      | undefined;
    expect(rawStored?.evidence_note).toContain("233fa177");

    // 5B. Run a full memory_pulse completion with noisy incoming copy + verbose callback prose
    const bootRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: lin.headers,
      body: {},
    });
    expect(bootRes.status).toBe(200);
    const boot = bootRes.body as CliMemoryBootstrapResult;
    const threadId = boot.overview.memory_thread_id ?? "";
    expect(threadId.length).toBeGreaterThan(0);

    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runner.deviceToken },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimed = (claimRes.body as { readonly job: RunnerBotJobView | null }).job;
    expect(claimed?.job_kind).toBe("memory_pulse");

    const nowIso = new Date().toISOString();
    const completeRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimed?.job_id ?? ""}/complete`,
      headers: {
        "x-device-credential": runner.deviceToken,
        "x-task-grant-token": claimed?.task_grant_token ?? "",
      },
      body: {
        lease_epoch: claimed?.lease_epoch,
        assistant_text: "冗长日志第一行\n- 冗长条目1\n- 冗长条目2\n- /Users/lin/.botcamp/MEMORY.md",
        memory_pulse_receipt: {
          memory_markdown: "# 我的小本本 · MEMORY.md\n\n## 最近在忙什么\n- 正在推进多语言官网上线与证书核查。\n",
          memory_file_path: "/Users/lin/.botcamp/MEMORY.md",
          source_cli_family: "antigravity",
          inspected_sources: ["~/.gemini/GEMINI.md"],
          pulse_mode: "discover",
          callback_summary_zh:
            "这是一段超长回执：\n- 第一条\n- 第二条\n- 第三条\n- 路径 /Users/lin/.botcamp/MEMORY.md",
          updated_at: nowIso,
          intents: [
            {
              intent_id: "int_exp_https_cert",
              kind: "explicit",
              title: "核查跨境医疗根域 HTTPS 证书",
              summary:
                "会话 d0b32e2c（2026-12-10）与 5178d47e（2026-12-09）中用户连续排查根域 HTTPS 证书链问题。",
              evidence_note:
                "会话 d0b32e2c（2026-12-10）与 5178d47e（2026-12-09）中用户连续确认根域 HTTPS 证书待修复",
              source_cli_family: "antigravity",
              suggested_prompt: "核查跨境医疗根域 HTTPS 证书链并输出修复步骤",
              recommended_cadence: "daily",
              recommended_run_time_local: "09:00",
              priority: "high",
              status: "new",
              linked_schedule_id: null,
              discovered_at: nowIso,
              updated_at: nowIso,
            },
            {
              intent_id: "int_lat_branch_sync",
              kind: "latent",
              title: "每周核对线上与 GitHub 分支差异",
              summary: "避免多语言文案上线后遗漏回写主分支。",
              evidence_note:
                "来自 /Users/johnnyliu/.gemini/antigravity/brain/d0b32e2c-1234-4567-89ab-cdef01234567/task.md，用户多次手动比对分支",
              source_cli_family: "antigravity",
              suggested_prompt: "对比线上站点与 GitHub main 分支差异并汇总未合入项",
              recommended_cadence: "weekly",
              recommended_run_time_local: "10:00",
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
    expect(completeRes.status).toBe(200);

    // Verify ingested intents were sanitized in DB and overview
    const storedCert = db
      .prepare(
        "SELECT summary, evidence_note FROM platform_cli_memory_intents WHERE owner_actor_id = ? AND intent_id = ?",
      )
      .get(lin.actor.actor_id, "int_exp_https_cert") as
      | { readonly summary: string; readonly evidence_note: string }
      | undefined;
    expect(storedCert?.summary).toBe("你近期在会话中连续排查根域 HTTPS 证书链问题。");
    expect(storedCert?.evidence_note).toBe(
      "你近期在会话中连续确认根域 HTTPS 证书待修复",
    );

    const overviewAfterRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/cli-memory/overview",
      headers: lin.headers,
    });
    const overviewAfter = overviewAfterRes.body as CliMemoryOverviewResponse;
    const branchIntent = overviewAfter.intents.find(
      (i) => i.intent_id === "int_lat_branch_sync",
    );
    expect(branchIntent?.evidence_note).toBe("来自近期会话记录，你多次手动比对分支");
    expect(branchIntent?.evidence_note).not.toContain("d0b32e2c");
    expect(branchIntent?.evidence_note).not.toContain("/Users/");

    // Verify callback message is concise (2 lines), has no bullet lists or file path prose,
    // keeps the everyday 手头在忙 / 帮你留心 counts, and still attaches MEMORY.md!
    const msgsRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${threadId}/messages`,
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
    const lines = (callbackMsg?.body ?? "")
      .split("\n")
      .filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(2);
    expect(callbackMsg?.body).toContain("3 张记事贴");
    expect(callbackMsg?.body).toContain("手头在忙的事 2 件");
    expect(callbackMsg?.body).toContain("帮你留心到的事 1 件");
    expect(callbackMsg?.body).toContain("点开任意一张记事贴");
    expect(callbackMsg?.body).not.toContain("/Users/lin/.botcamp/MEMORY.md");
    expect(callbackMsg?.body).not.toMatch(/灵犀|脉冲|显性需求|潜在需求/);
    expect(callbackMsg?.body).not.toContain("\n- ");
  });
});
