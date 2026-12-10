import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platformApi } from "../apps/web/src/client/api.js";
import {
  CLI_MEMORY_CADENCE_OPTIONS,
  buildCliIntentSchedulePayload,
  countUnscheduledActionableIntents,
  filterCliDiscoveredIntents,
  formatCliCadenceSummaryZh,
  formatCliFamilyLabel,
  isValidCliRunTimeLocal,
  stripBotcampMemoryIndexBlock,
} from "../apps/web/src/client/cli-memory-helpers.js";
import type {
  CliConnectedRuntimeBotView,
  CliDiscoveredIntentView,
  CliIntentKind,
  CliIntentStatus,
  CliMemoryCadenceKind,
  CliMemoryOverviewResponse,
  CliMemoryPulseScheduleView,
} from "../apps/web/src/client/types.js";

function collectClientFiles(dirPath: string, exts: readonly string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectClientFiles(full, exts));
    } else if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

const SAMPLE_INTENTS: readonly CliDiscoveredIntentView[] = [
  {
    intent_id: "intent_exp_release_notes",
    kind: "explicit",
    title: "整理本周 CLI 提交记录与客户发布周报",
    summary: "汇总近 7 天核心仓库变更并生成面向客户的简洁交付日志。",
    evidence_note: "来自 ~/.codex/history.jsonl 近期 3 次未完结的 release notes 草稿请求",
    source_cli_family: "codex",
    suggested_prompt: "请基于本周提交记录整理客户可读的发布周报",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "09:00",
    priority: "high",
    status: "new",
    linked_schedule_id: null,
    discovered_at: "2026-12-10T08:00:00.000Z",
    updated_at: "2026-12-10T08:00:00.000Z",
  },
  {
    intent_id: "intent_lat_cleanroom_guard",
    kind: "latent",
    title: "每日下班前自动巡检前端 Clean-Room 与构建产物",
    summary: "提前发现潜在依赖漂移与移动端样式回归，避免发版前临时返工。",
    evidence_note: "来自 Antigravity 会话记忆中多次重复手动执行 clean-room 与 typecheck",
    source_cli_family: "antigravity",
    suggested_prompt: "巡检当前工作区 clean-room 规范并输出简短体检摘要",
    recommended_cadence: "daily",
    recommended_run_time_local: "18:30",
    priority: "medium",
    status: "scheduled",
    linked_schedule_id: "sched_cli_01",
    discovered_at: "2026-12-10T08:05:00.000Z",
    updated_at: "2026-12-10T08:15:00.000Z",
  },
  {
    intent_id: "intent_lat_dismissed",
    kind: "latent",
    title: "旧测试分支归档提醒",
    summary: "清理两周前临时分支",
    evidence_note: "历史会话记录",
    source_cli_family: "claude",
    suggested_prompt: "列出可归档分支",
    recommended_cadence: "weekly",
    recommended_run_time_local: "10:00",
    priority: "low",
    status: "dismissed",
    linked_schedule_id: null,
    discovered_at: "2026-12-09T08:00:00.000Z",
    updated_at: "2026-12-10T08:10:00.000Z",
  },
];

const SAMPLE_OVERVIEW: CliMemoryOverviewResponse = {
  auto_connect_enabled: true,
  bootstrapped: true,
  memory_thread_id: "thr_cli_memory_pulse_alice",
  memory_filename: "BOTCAMP_MEMORY.md",
  memory_file_path: "~/.botcamp/BOTCAMP_MEMORY.md",
  memory_markdown: [
    "# BOTCAMP_MEMORY.md",
    "",
    "## 工作上下文",
    "- 主力开发与产品交付协同空间",
    "",
    "<!-- BOTCAMP_MEMORY_INDEX_START -->",
    '{"intents":[{"intent_id":"intent_exp_release_notes"}]}',
    "<!-- BOTCAMP_MEMORY_INDEX_END -->",
  ].join("\n"),
  last_pulsed_at: "2026-12-10T08:15:00.000Z",
  active_pulse_job_id: null,
  active_pulse_status: "completed",
  connected_clis: [
    {
      bot_actor_id: "act_bot_codex_alice",
      bot_handle: "codex_cli",
      display_name: "Codex",
      oar_runtime_family: "codex",
      connector_id: "oar-codex-local",
      ready: true,
      state: "available",
      runtime_version: "0.42.0",
    },
    {
      bot_actor_id: "act_bot_agy_alice",
      bot_handle: "antigravity_cli",
      display_name: "Antigravity",
      oar_runtime_family: "antigravity",
      connector_id: "oar-antigravity-local",
      ready: true,
      state: "available",
      runtime_version: "2.0.0",
    },
  ],
  pulse_schedule: {
    schedule_id: "sched_memory_pulse_alice",
    enabled: true,
    cadence_kind: "daily",
    run_time_local: "09:00",
    timezone: "Asia/Shanghai",
    weekday: null,
    interval_hours: null,
    cron_expr: null,
    preferred_cli_family: null,
    next_run_at: "2026-12-11T01:00:00.000Z",
    last_run_at: "2026-12-10T08:15:00.000Z",
  },
  intents: SAMPLE_INTENTS,
  counts: {
    total: 2,
    explicit_count: 1,
    latent_count: 1,
    scheduled_count: 1,
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v4.9 CLI-Native Living Memory (BOTCAMP_MEMORY.md), First-Run Auto-Connect & User-Decided Trigger UI", () => {
  const repoRoot = process.cwd();
  const clientRoot = path.join(repoRoot, "apps/web/src/client");
  const componentsRoot = path.join(clientRoot, "components");
  const read = (filePath: string): string => fs.readFileSync(filePath, "utf8");

  it("1) enforces zero localStorage and zero literal http:/https: strings across every file in apps/web/src/client/", () => {
    const allFiles = collectClientFiles(clientRoot, [".ts", ".tsx", ".css"]);
    expect(allFiles.length).toBeGreaterThanOrEqual(28);

    const forbiddenLocalStore = ["local", "Storage"].join("");
    const forbiddenHttp = ["http", ":"].join("");
    const forbiddenHttps = ["https", ":"].join("");

    for (const filePath of allFiles) {
      const content = read(filePath);
      expect(content, `${forbiddenLocalStore} in ${filePath}`).not.toContain(
        forbiddenLocalStore,
      );
      expect(content.toLowerCase(), `${forbiddenHttp} in ${filePath}`).not.toContain(
        forbiddenHttp,
      );
      expect(content.toLowerCase(), `${forbiddenHttps} in ${filePath}`).not.toContain(
        forbiddenHttps,
      );
      expect(content, `node:* import in ${filePath}`).not.toMatch(
        /from\s+["']node:/,
      );
      expect(content, `@botcamp/oar-host in ${filePath}`).not.toContain(
        "@botcamp/oar-host",
      );
    }
  });

  it("2) validates explicit vs latent need filtering, CLI family labels, BOTCAMP_MEMORY.md index stripping, and user-chosen HH:mm + cadence trigger payloads", () => {
    // Type contract sanity check
    const kinds: readonly CliIntentKind[] = ["explicit", "latent"];
    const statuses: readonly CliIntentStatus[] = [
      "new",
      "active",
      "scheduled",
      "completed",
      "dismissed",
    ];
    const cadences: readonly CliMemoryCadenceKind[] = [
      "daily",
      "weekdays",
      "weekly",
      "interval",
      "cron",
    ];
    const botSample: CliConnectedRuntimeBotView | undefined =
      SAMPLE_OVERVIEW.connected_clis[0];
    const schedSample: CliMemoryPulseScheduleView = SAMPLE_OVERVIEW.pulse_schedule;
    expect(kinds).toHaveLength(2);
    expect(statuses).toHaveLength(5);
    expect(cadences).toHaveLength(5);
    expect(botSample?.ready).toBe(true);
    expect(schedSample.run_time_local).toBe("09:00");

    // CLI display labels
    expect(formatCliFamilyLabel("codex")).toBe("Codex");
    expect(formatCliFamilyLabel("oar-antigravity-local")).toBe("Antigravity");
    expect(formatCliFamilyLabel("oar-claude-local")).toBe("Claude Code");

    // Explicit / Latent / Scheduled filtering & actionable badge count
    expect(countUnscheduledActionableIntents(SAMPLE_INTENTS)).toBe(1);
    expect(filterCliDiscoveredIntents(SAMPLE_INTENTS, "all")).toHaveLength(2);
    expect(filterCliDiscoveredIntents(SAMPLE_INTENTS, "explicit").map((i) => i.intent_id)).toEqual([
      "intent_exp_release_notes",
    ]);
    expect(filterCliDiscoveredIntents(SAMPLE_INTENTS, "latent").map((i) => i.intent_id)).toEqual([
      "intent_lat_cleanroom_guard",
    ]);
    expect(filterCliDiscoveredIntents(SAMPLE_INTENTS, "scheduled").map((i) => i.intent_id)).toEqual([
      "intent_lat_cleanroom_guard",
    ]);

    // HH:mm validation & cadence payload builder
    expect(CLI_MEMORY_CADENCE_OPTIONS.map((c) => c.value)).toEqual([
      "daily",
      "weekdays",
      "weekly",
      "interval",
      "cron",
    ]);
    expect(isValidCliRunTimeLocal("09:00")).toBe(true);
    expect(isValidCliRunTimeLocal("18:30")).toBe(true);
    expect(isValidCliRunTimeLocal("23:59")).toBe(true);
    expect(isValidCliRunTimeLocal("24:00")).toBe(false);
    expect(isValidCliRunTimeLocal("9:00")).toBe(false);

    const weekdayPayload = buildCliIntentSchedulePayload(
      {
        cadenceKind: "weekdays",
        runTimeLocal: "09:15",
        weekday: 1,
        intervalHours: 4,
        cronExpr: "0 9 * * 1-5",
      },
      "Asia/Shanghai",
    );
    expect(weekdayPayload).toEqual({
      cadence_kind: "weekdays",
      run_time_local: "09:15",
      timezone: "Asia/Shanghai",
      enabled: true,
    });
    expect(formatCliCadenceSummaryZh(weekdayPayload)).toBe("工作日 09:15");

    const weeklyPayload = buildCliIntentSchedulePayload(
      {
        cadenceKind: "weekly",
        runTimeLocal: "18:30",
        weekday: 5,
        intervalHours: 4,
        cronExpr: "30 18 * * 5",
      },
      "Asia/Shanghai",
    );
    expect(weeklyPayload.weekday).toBe(5);
    expect(formatCliCadenceSummaryZh(weeklyPayload)).toBe("每周五 18:30");

    const intervalPayload = buildCliIntentSchedulePayload(
      {
        cadenceKind: "interval",
        runTimeLocal: "09:00",
        weekday: 1,
        intervalHours: 6,
        cronExpr: "",
      },
      "Asia/Shanghai",
    );
    expect(intervalPayload.interval_hours).toBe(6);
    expect(formatCliCadenceSummaryZh(intervalPayload)).toBe("每隔 6 小时");

    const cronPayload = buildCliIntentSchedulePayload(
      {
        cadenceKind: "cron",
        runTimeLocal: "09:00",
        weekday: 1,
        intervalHours: 4,
        cronExpr: "15 10 * * 1-5",
      },
      "Asia/Shanghai",
    );
    expect(cronPayload.cron_expr).toBe("15 10 * * 1-5");
    expect(formatCliCadenceSummaryZh(cronPayload)).toBe("Cron (15 10 * * 1-5)");

    // BOTCAMP_MEMORY.md human ledger view strips the embedded machine JSON index cleanly
    const cleanLedger = stripBotcampMemoryIndexBlock(
      SAMPLE_OVERVIEW.memory_markdown,
    );
    expect(cleanLedger).toContain("# BOTCAMP_MEMORY.md");
    expect(cleanLedger).toContain("主力开发与产品交付协同空间");
    expect(cleanLedger).not.toContain("BOTCAMP_MEMORY_INDEX_START");
    expect(cleanLedger).not.toContain("intent_exp_release_notes");
  });

  it("3) wires platformApi /v1/platform/cli-memory/* endpoints for bootstrap, discover/feedback pulse, per-intent & batch user-timed scheduling, and pulse schedule config", async () => {
    const recordedCalls: {
      readonly url: string;
      readonly method: string;
      readonly body: unknown;
    }[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" && init.body.length > 0
            ? (JSON.parse(init.body) as unknown)
            : undefined;
        recordedCalls.push({ url, method, body });

        if (url.endsWith("/bootstrap")) {
          return new Response(
            JSON.stringify({
              auto_adopted_bots: SAMPLE_OVERVIEW.connected_clis,
              pulse_enqueued: true,
              job_id: "job_pulse_01",
              overview: SAMPLE_OVERVIEW,
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/pulse")) {
          return new Response(
            JSON.stringify({
              job_id: "job_pulse_02",
              pulse_status: "queued",
              overview: {
                ...SAMPLE_OVERVIEW,
                active_pulse_status: "queued",
                active_pulse_job_id: "job_pulse_02",
              },
            }),
            { status: 201 },
          );
        }
        return new Response(JSON.stringify({ overview: SAMPLE_OVERVIEW }), {
          status: 200,
        });
      },
    );

    const overview = await platformApi.getCliMemoryOverview();
    expect(overview.memory_filename).toBe("BOTCAMP_MEMORY.md");

    const boot = await platformApi.bootstrapCliMemory();
    expect(boot.pulse_enqueued).toBe(true);

    const feedbackPulse = await platformApi.triggerCliMemoryPulse({
      mode: "feedback",
      feedback_text: "请把每周五下午 5 点的客户验收清单也记入显性需求",
    });
    expect(feedbackPulse.pulse_status).toBe("queued");

    await platformApi.updateCliMemorySchedule({
      enabled: true,
      cadence_kind: "weekdays",
      run_time_local: "08:45",
      timezone: "Asia/Shanghai",
    });

    await platformApi.updateCliMemoryIntent("intent_exp_release_notes", {
      status: "completed",
      sync_via_cli: true,
    });

    await platformApi.scheduleCliMemoryIntent("intent_exp_release_notes", {
      cadence_kind: "weekdays",
      run_time_local: "09:30",
      timezone: "Asia/Shanghai",
      enabled: true,
    });

    await platformApi.batchScheduleCliMemoryIntents({
      cadence_kind: "daily",
      run_time_local: "18:30",
      timezone: "Asia/Shanghai",
      intent_ids: ["intent_exp_release_notes"],
      kind_filter: "all",
      enabled: true,
    });

    expect(recordedCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /v1/platform/cli-memory/overview",
      "POST /v1/platform/cli-memory/bootstrap",
      "POST /v1/platform/cli-memory/pulse",
      "PATCH /v1/platform/cli-memory/schedule",
      "PATCH /v1/platform/cli-memory/intents/intent_exp_release_notes",
      "POST /v1/platform/cli-memory/intents/intent_exp_release_notes/schedule",
      "POST /v1/platform/cli-memory/intents/batch-schedule",
    ]);
    expect(recordedCalls[2]?.body).toEqual({
      mode: "feedback",
      feedback_text: "请把每周五下午 5 点的客户验收清单也记入显性需求",
    });
    expect(recordedCalls[5]?.body).toEqual({
      cadence_kind: "weekdays",
      run_time_local: "09:30",
      timezone: "Asia/Shanghai",
      enabled: true,
    });
  });

  it("4) renders CliMemoryHubModal 3-tab structure, user-decided time/cadence controls, BOTCAMP_MEMORY.md feedback input, GlobalRail badge, ImStage callback bar & App SSE/bootstrap wiring", () => {
    const modalSrc = read(path.join(componentsRoot, "CliMemoryHubModal.tsx"));
    for (const anchor of [
      'data-testid="cli-memory-hub-modal"',
      "灵犀记忆与触发中枢 · BOTCAMP_MEMORY.md",
      'data-testid="cli-memory-tab-intents"',
      'data-testid="cli-memory-tab-schedule"',
      'data-testid="cli-memory-tab-memory"',
      "需求与定时触发",
      "记忆脉冲定时设置",
      "BOTCAMP_MEMORY.md 记忆账本与互动",
      'data-testid="cli-memory-pulse-now-btn"',
      "正在唤醒本机 CLI 检索记忆...",
      "立即唤醒 CLI 检索",
      'data-testid="cli-memory-batch-schedule-bar"',
      "将待跟进需求设为定时任务",
      'type="time"',
      'data-testid="cli-memory-filter-all"',
      'data-testid="cli-memory-filter-explicit"',
      'data-testid="cli-memory-filter-latent"',
      'data-testid="cli-memory-filter-scheduled"',
      "全部需求",
      "显性需求",
      "潜在需求",
      "已开启定时",
      "溯源:",
      "data-testid={`cli-intent-schedule-btn-${intent.intent_id}`}",
      "进入会话互动",
      "已完成",
      "忽略",
      "自动选择在线 CLI",
      "上次检索：",
      "下次触发：",
      "~/.botcamp/BOTCAMP_MEMORY.md",
      "<MarkdownBody",
      'data-testid="cli-memory-feedback-input"',
      "发消息让 CLI 更新记忆或补充需求...",
      'mode: "feedback"',
    ]) {
      expect(modalSrc, `Missing ${anchor} in CliMemoryHubModal.tsx`).toContain(
        anchor,
      );
    }

    const cssSrc = read(path.join(clientRoot, "styles/cli-memory.css"));
    expect(cssSrc).toContain(".bc-cli-memory-modal");
    expect(cssSrc).toContain(".bc-cli-batch-bar");
    expect(cssSrc).toContain(".bc-cli-memory-thread-bar");
    expect(read(path.join(clientRoot, "main.tsx"))).toContain(
      '"./styles/cli-memory.css"',
    );

    const railSrc = read(path.join(componentsRoot, "GlobalRail.tsx"));
    expect(railSrc).toContain('data-testid="rail-cli-memory-btn"');
    expect(railSrc).toContain(
      'title="CLI 记忆与触发管理 (BOTCAMP_MEMORY.md)"',
    );
    expect(railSrc).toContain("<BrainCircuit");

    const imSrc = read(path.join(componentsRoot, "ImStage.tsx"));
    expect(imSrc).toContain('data-testid="cli-memory-thread-bar"');
    expect(imSrc).toContain('thread.title.includes("灵犀记忆")');
    expect(imSrc).toContain('thread.title.includes("CLI 需求脉冲")');
    expect(imSrc).toContain('data-testid="cli-thread-open-triggers-btn"');
    expect(imSrc).toContain('data-testid="cli-thread-open-memory-btn"');

    const appSrc = read(path.join(clientRoot, "App.tsx"));
    expect(appSrc).toContain("platformApi\n      .bootstrapCliMemory()");
    expect(appSrc).toContain('"cli.memory.updated"');
    expect(appSrc).toContain("<CliMemoryHubModal");
  });
});
