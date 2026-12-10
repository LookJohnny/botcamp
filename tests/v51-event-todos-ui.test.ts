import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platformApi } from "../apps/web/src/client/api.js";
import {
  CLI_EVENT_CATEGORY_LABELS_ZH,
  CLI_EVENT_CATEGORY_ORDER,
  countUnscheduledActionableIntents,
  filterCliEventGroups,
} from "../apps/web/src/client/cli-memory-helpers.js";
import {
  buildEventTaskPostModel,
  classifyAndGroupClientIntents,
  formatConciseEventTodoTitle,
  inferClientEntryTier,
  resolveOverviewEventsAndPreferences,
} from "../apps/web/src/client/intent-generative-ui.js";
import type {
  CliDiscoveredIntentView,
  CliMemoryEventGroupView,
  CliMemoryOverviewResponse,
} from "../apps/web/src/client/types.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const CLIENT_DIR = path.join(ROOT, "apps/web/src/client");
const CARD_PATH = path.join(CLIENT_DIR, "components/IntentTaskPostCard.tsx");
const GEN_UI_PATH = path.join(CLIENT_DIR, "intent-generative-ui.ts");
const CSS_PATH = path.join(CLIENT_DIR, "styles/task-post-intent.css");
const CLI_CSS_PATH = path.join(CLIENT_DIR, "styles/cli-memory.css");

function makeIntent(
  overrides: Partial<CliDiscoveredIntentView> & {
    readonly intent_id: string;
    readonly title: string;
  },
): CliDiscoveredIntentView {
  return {
    kind: "explicit",
    summary: "",
    evidence_note: "",
    source_cli_family: "codex",
    suggested_prompt: overrides.title,
    recommended_cadence: "daily",
    recommended_run_time_local: "09:30",
    priority: "medium",
    status: "new",
    linked_schedule_id: null,
    discovered_at: "2026-12-10T08:00:00.000Z",
    updated_at: "2026-12-10T08:00:00.000Z",
    ...overrides,
  };
}

/**
 * Exact 15 real items from the user's machine (including 图 1, 图 2, 图 3).
 */
const REAL_15_INTENTS: readonly CliDiscoveredIntentView[] = [
  // 图 1 — Meta collaboration preference (MUST NOT be a standalone event!)
  makeIntent({
    intent_id: "intent_fig1_swarm_heartbeat",
    kind: "latent",
    title: "为长耗时 Swarm / Codex 任务补齐进度心跳与卡顿超时护栏",
    summary: "避免长任务执行期间黑盒等待焦虑，定期汇报阶段心跳并在卡死时自动提醒。",
    evidence_note: "来自会话 233fa177-5174-4dc9-a286-9993f661288c 中追问「是卡住了吗 / 为什么 codex cli 工作这么慢」",
    source_cli_family: "codex",
  }),
  // 图 2 — BotCamp todo #1
  makeIntent({
    intent_id: "intent_fig2_botcamp_cli_release",
    kind: "explicit",
    title: "完成 BotCamp 本机主流 CLI 自动接入、小本本收敛体验打磨并发布新版本",
    summary: "跑通 Codex / Antigravity / Claude Code 自动连上与新版本发版验收。",
    evidence_note: "来自 ~/.codex/history.jsonl 近期版本收口对话 8f4e2c9a",
    source_cli_family: "codex",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "10:00",
    status: "scheduled",
    linked_schedule_id: "sched_botcamp_cli_01",
  }),
  // 图 3 — BotCamp todo #2
  makeIntent({
    intent_id: "intent_fig3_botcamp_demo_voiceover",
    kind: "explicit",
    title: "完成 BotCamp 投资人×创业者实机演示视频配音与发布收口",
    summary: "对齐 72 秒实机录屏旁白节奏、字幕终审与导出成片。",
    evidence_note: "Antigravity 会话 a91c3e0b 中讨论演示视频配音稿",
    source_cli_family: "antigravity",
    recommended_cadence: "daily",
    recommended_run_time_local: "16:00",
  }),
  // BotCamp todo #3
  makeIntent({
    intent_id: "intent_botcamp_visual_polish",
    kind: "explicit",
    title: "打磨 BotCamp 视觉质感与记事贴清单交互细节",
    summary: "统一暖石纸面留白与暗色主题对比度。",
    source_cli_family: "antigravity",
  }),
  // BotCamp todo #4
  makeIntent({
    intent_id: "intent_botcamp_pricing",
    kind: "explicit",
    title: "拍板 BotCamp 商业化定价与 Pro 订阅方案",
    summary: "确定个人免费额度与团队席位计费梯度。",
    source_cli_family: "claude",
  }),
  // ChinaDoctorLink todo #1
  makeIntent({
    intent_id: "intent_cdl_market_validation",
    kind: "explicit",
    title: "推进 ChinaDoctorLink 北美赴华种植牙与关节置换首批客户验证",
    summary: "梳理北美华人患者预约咨询漏斗与三甲国际部对接清单。",
    source_cli_family: "claude",
  }),
  // ChinaDoctorLink todo #2
  makeIntent({
    intent_id: "intent_cdl_root_cert",
    kind: "latent",
    title: "核查 ChinaDoctorLink 根域 SSL 证书续期与跳转状态",
    summary: "确保主站与预约落地页根域证书不过期。",
    source_cli_family: "codex",
  }),
  // LovelyJoy todo #1
  makeIntent({
    intent_id: "intent_lovelyjoy_i18n",
    kind: "explicit",
    title: "完成 LovelyJoy 多语言官网中英日文案对齐与上线验收",
    summary: "核对首页产品卖点与联络表单多语种文案。",
    source_cli_family: "antigravity",
  }),
  // LovelyJoy todo #2
  makeIntent({
    intent_id: "intent_lovelyjoy_ssl_drift",
    kind: "latent",
    title: "盯紧多站点 SSL 证书与域名解析漂移检查",
    summary: "覆盖 lovelyjoy.cn 及关联子域名的解析一致性。",
    source_cli_family: "codex",
  }),
  // Nous Oversight todo #1
  makeIntent({
    intent_id: "intent_nous_bp",
    kind: "explicit",
    title: "定稿 Nous Oversight AI 安全方向融资 BP 与财务测算",
    summary: "收敛核心壁垒叙事与未来 18 个月里程碑预算。",
    evidence_note: "线程 0f3c9a2e-1b2c-4d5e-8f90-123456789abc 融资材料打磨",
    source_cli_family: "claude",
  }),
  // Morning brief todo #1
  makeIntent({
    intent_id: "intent_morning_brief_0730",
    kind: "latent",
    title: "每个工作日 07:30 生成 AI 行业与项目进展晨间简报",
    summary: "早起一页看清昨晚重点动态与当天待办。",
    source_cli_family: "codex",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "07:30",
  }),
  // Meta preference #2
  makeIntent({
    intent_id: "intent_pref_cross_cli_memory",
    kind: "latent",
    title: "跨 CLI 记忆防遗忘收敛与自动整理小本本",
    summary: "把分散在各工具里的上下文顺手归拢到 MEMORY.md。",
    source_cli_family: "antigravity",
  }),
  // Meta preference #3
  makeIntent({
    intent_id: "intent_pref_prerelease_regression",
    kind: "latent",
    title: "BotCamp 发版前实机回归体检习惯",
    summary: "每次提交前跑一遍 clean-room、typecheck 与关键测试。",
    source_cli_family: "codex",
  }),
  // Meta preference #4
  makeIntent({
    intent_id: "intent_pref_arch_debt",
    kind: "latent",
    title: "定期审视容量基线与架构演进债务",
    summary: "保持 SQLite WAL 与模块边界整洁。",
    source_cli_family: "claude",
  }),
  // Meta preference #5
  makeIntent({
    intent_id: "intent_pref_disk_cred_guard",
    kind: "latent",
    title: "本机磁盘空间定期体检与凭据安全防泄漏提醒",
    summary: "留意构建缓存膨胀与环境变量安全。",
    source_cli_family: "codex",
  }),
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("v5.1 Event-Grouped Card UI (`EventTaskPostCard`), Per-Todo Checklists & Non-Event Preferences Drawer", () => {
  it("1) demotes 图 1 & meta habits into preferences and groups 图 2 + 图 3 under the same BotCamp event across all 15 real items", () => {
    expect(CLI_EVENT_CATEGORY_ORDER).toEqual([
      "product_dev",
      "business_research",
      "fundraising_strategy",
      "site_ops",
      "daily_routine",
      "general",
    ]);
    expect(CLI_EVENT_CATEGORY_LABELS_ZH).toEqual({
      product_dev: "产品研发",
      business_research: "业务与调研",
      fundraising_strategy: "融资与商业",
      site_ops: "网站与发布",
      daily_routine: "日常习惯",
      general: "日常事项",
    });

    // 图 1 is strictly a preference, NOT a todo/event
    const fig1Intent = REAL_15_INTENTS[0];
    if (!fig1Intent) throw new Error("missing fig1 fixture");
    expect(inferClientEntryTier(fig1Intent)).toBe("preference");

    const grouped = classifyAndGroupClientIntents(REAL_15_INTENTS);
    expect(grouped.preferences).toHaveLength(5);
    expect(grouped.preferences.map((p) => p.intent_id)).toContain(
      "intent_fig1_swarm_heartbeat",
    );
    expect(grouped.events).toHaveLength(5);

    // 图 1 never appears as a standalone event or inside any event's todos
    const allEventTodoIds = grouped.events.flatMap((e) =>
      e.todos.map((t) => t.intent_id),
    );
    expect(allEventTodoIds).toHaveLength(10);
    expect(allEventTodoIds).not.toContain("intent_fig1_swarm_heartbeat");

    // 图 2 and 图 3 live together inside ONE BotCamp event card (`evt_botcamp`)
    const botcampEvent = grouped.events.find(
      (e) => e.event_key === "evt_botcamp",
    );
    expect(botcampEvent).toBeDefined();
    expect(botcampEvent?.event_title).toBe("BotCamp 产品打磨与发布");
    expect(botcampEvent?.event_category).toBe("product_dev");
    expect(botcampEvent?.category_label_zh).toBe("产品研发");
    expect(botcampEvent?.todos.map((t) => t.intent_id)).toEqual(
      expect.arrayContaining([
        "intent_fig2_botcamp_cli_release",
        "intent_fig3_botcamp_demo_voiceover",
        "intent_botcamp_visual_polish",
        "intent_botcamp_pricing",
      ]),
    );
    expect(botcampEvent?.todos).toHaveLength(4);
    expect(botcampEvent?.scheduled_todo_count).toBe(1);
    expect(botcampEvent?.why_grouped_note).not.toMatch(/[0-9a-f]{8}/i);

    // Other 4 real events match exact categories
    const byKey = new Map(grouped.events.map((e) => [e.event_key, e]));
    expect(byKey.get("evt_chinadoctorlink")?.event_category).toBe(
      "business_research",
    );
    expect(byKey.get("evt_chinadoctorlink")?.todos).toHaveLength(2);
    expect(byKey.get("evt_lovelyjoy")?.event_category).toBe("site_ops");
    expect(byKey.get("evt_lovelyjoy")?.todos).toHaveLength(2);
    expect(byKey.get("evt_nous_oversight")?.event_category).toBe(
      "fundraising_strategy",
    );
    expect(byKey.get("evt_nous_oversight")?.todos).toHaveLength(1);
    expect(byKey.get("evt_morning_brief")?.event_category).toBe(
      "daily_routine",
    );
    expect(byKey.get("evt_morning_brief")?.todos).toHaveLength(1);

    // Category filter helper
    expect(filterCliEventGroups(grouped.events, "all")).toHaveLength(5);
    expect(
      filterCliEventGroups(grouped.events, "product_dev").map(
        (e) => e.event_key,
      ),
    ).toEqual(["evt_botcamp"]);
    expect(
      filterCliEventGroups(grouped.events, "scheduled").map(
        (e) => e.event_key,
      ),
    ).toEqual(["evt_botcamp"]);

    // Concise todo title strips redundant leading project token cleanly
    expect(
      formatConciseEventTodoTitle(
        "完成 BotCamp 本机主流 CLI 自动接入、小本本收敛体验打磨并发布新版本",
        "BotCamp 产品打磨与发布",
      ),
    ).toBe("完成本机主流 CLI 自动接入、小本本收敛体验打磨并发布新版本");
    expect(
      formatConciseEventTodoTitle(
        "完成 BotCamp 投资人×创业者实机演示视频配音与发布收口",
        "BotCamp 产品打磨与发布",
      ),
    ).toBe("完成投资人×创业者实机演示视频配音与发布收口");
  });

  it("2) honors backend overview.events & overview.preferences when present, supports arbitrary shared-project clustering, and excludes preferences from actionable badge count", () => {
    const customIntents: readonly CliDiscoveredIntentView[] = [
      makeIntent({
        intent_id: "nebula_1",
        title: "完成 NebulaFlow 节点编排引擎压测",
      }),
      makeIntent({
        intent_id: "nebula_2",
        title: "补齐 NebulaFlow 新手模板示例库",
      }),
      makeIntent({
        intent_id: "pref_1",
        title: "某项习惯",
        entry_tier: "preference",
      }),
    ];
    expect(countUnscheduledActionableIntents(customIntents)).toBe(2);

    const fallbackResolved = resolveOverviewEventsAndPreferences({
      intents: customIntents,
    });
    expect(fallbackResolved.events).toHaveLength(1);
    expect(fallbackResolved.events[0]?.event_title).toBe("NebulaFlow 相关推进");
    expect(fallbackResolved.events[0]?.todos).toHaveLength(2);
    expect(fallbackResolved.preferences).toHaveLength(1);

    const nebulaFirst = customIntents[0];
    const prefFirst = customIntents[2];
    if (!nebulaFirst || !prefFirst) throw new Error("missing custom fixtures");

    // When backend supplies overview.events, resolveOverviewEventsAndPreferences uses them directly
    const backendSupplied = resolveOverviewEventsAndPreferences({
      intents: customIntents,
      events: [
        {
          event_key: "evt_backend_supplied",
          event_title: "后端聚合事件",
          event_category: "site_ops",
          category_label_zh: "网站与发布",
          summary: "由后端直接聚合并返回",
          source_cli_families: ["codex"],
          why_grouped_note: "会话 233fa177-5174-4dc9-a286-9993f661288c 中多次提及",
          todos: [nebulaFirst],
          scheduled_todo_count: 0,
          completed_todo_count: 0,
          updated_at: "2026-12-10T09:00:00.000Z",
        },
      ],
      preferences: [prefFirst],
    });
    expect(backendSupplied.events).toHaveLength(1);
    expect(backendSupplied.events[0]?.event_key).toBe("evt_backend_supplied");
    // Hex UUIDs in why_grouped_note are still sanitized
    expect(backendSupplied.events[0]?.why_grouped_note).not.toContain("233fa177");
    expect(backendSupplied.preferences).toHaveLength(1);
  });

  it("3) SSR-renders 4-layer EventTaskPostCard with real per-todo checklist rows, independent schedule/delegate buttons, demote-to-preference dialog action, and ZERO fake hardcoded canvas rows", async () => {
    const requireFromWeb = createRequire(
      path.join(ROOT, "apps/web/package.json"),
    );
    const react = requireFromWeb("react") as {
      readonly createElement: (
        type: unknown,
        props: Record<string, unknown>,
      ) => unknown;
    };
    const server = requireFromWeb("react-dom/server") as {
      readonly renderToStaticMarkup: (el: unknown) => string;
    };
    const mod = (await import(CARD_PATH)) as {
      readonly EventTaskPostCard: unknown;
      readonly IntentTaskPostCard: unknown;
    };
    expect(mod.EventTaskPostCard).toBeTypeOf("function");
    expect(mod.IntentTaskPostCard).toBeTypeOf("function");

    const { events } = classifyAndGroupClientIntents(REAL_15_INTENTS);
    const botcampEvent = events.find(
      (e) => e.event_key === "evt_botcamp",
    ) as CliMemoryEventGroupView;
    const nousEvent = events.find(
      (e) => e.event_key === "evt_nous_oversight",
    ) as CliMemoryEventGroupView;

    const noop = () => undefined;
    const html = server.renderToStaticMarkup(
      react.createElement(mod.EventTaskPostCard, {
        event: botcampEvent,
        onScheduleIntent: noop,
        onDelegateToCli: noop,
        onUpdateStatus: noop,
        onChangeEntryTier: noop,
      }),
    );

    // Layer 1 & Layer 2
    expect(html).toContain('data-testid="event-task-post-evt_botcamp"');
    expect(html).toContain('data-event-category="product_dev"');
    expect(html).toContain("产品研发");
    expect(html).toContain("Codex");
    expect(html).toContain("Antigravity");
    expect(html).toContain("共 4 项待办");
    expect(html).toContain("BotCamp 产品打磨与发布");
    expect(html).toContain("手头 4 项待办 · 到点自动盯 1 项");

    // Layer 3 — Real interactive per-todo checklist on category-tinted dot-grid canvas
    expect(html).toContain("tp-event-canvas--product_dev");
    expect(html).toContain("产品研发 · 具体待办清单（每项可单独定时间或交办）");
    expect(html).toContain(
      'data-testid="event-todo-row-intent_fig2_botcamp_cli_release"',
    );
    expect(html).toContain(
      'data-testid="event-todo-row-intent_fig3_botcamp_demo_voiceover"',
    );
    expect(html).toContain(
      'data-testid="cli-intent-schedule-btn-intent_fig2_botcamp_cli_release"',
    );
    expect(html).toContain(
      'data-testid="cli-intent-schedule-btn-intent_fig3_botcamp_demo_voiceover"',
    );
    expect(html).toContain(
      'data-testid="event-todo-delegate-btn-intent_fig3_botcamp_demo_voiceover"',
    );
    // 图 2 is scheduled -> shows ⏰ 已设 + cadence badge; 图 3 is unscheduled -> shows 定时间
    expect(html).toContain("⏰ 工作日 10:00");
    expect(html).toContain("⏰ 已设");
    expect(html).toContain("定时间");
    expect(html).toContain("去办 →");

    // ZERO fake hardcoded canvas rows from old archetypes!
    expect(html).not.toContain("HTTPS 证书有效期");
    expect(html).not.toContain("磁盘空间");
    expect(html).not.toContain("稳健版叙事");
    expect(html).not.toContain("增长版叙事");

    // Layer 4 — Warm private strip with zero hex UUIDs and multi-todo CTA
    expect(html).toContain("仅自己可见 · 这件事的来龙去脉");
    expect(html).toContain("推进下一项待办 →");
    expect(html).not.toContain("8f4e2c9a");
    expect(html).not.toContain("a91c3e0b");

    // Single-todo event renders "定个时间 / 交办 →" CTA and completed state pill works
    const singleHtml = server.renderToStaticMarkup(
      react.createElement(mod.EventTaskPostCard, {
        event: nousEvent,
        onScheduleIntent: noop,
        onDelegateToCli: noop,
        onUpdateStatus: noop,
      }),
    );
    expect(singleHtml).toContain("融资与商业");
    expect(singleHtml).toContain("tp-event-canvas--fundraising_strategy");
    expect(singleHtml).toContain("定个时间 / 交办 →");
    expect(singleHtml).not.toContain("0f3c9a2e");

    const allDoneModel = buildEventTaskPostModel({
      ...nousEvent,
      todos: nousEvent.todos.map((t) => ({ ...t, status: "completed" })),
      completed_todo_count: nousEvent.todos.length,
    });
    expect(allDoneModel.progressPill.labelZh).toBe("全部 1 项已办完");

    // Per-todo open dialog renders independent schedule/delegate/complete/dismiss + demote-to-preference button
    const dialogHtml = server.renderToStaticMarkup(
      react.createElement(mod.EventTaskPostCard, {
        event: botcampEvent,
        initialOpenTodoId: "intent_fig3_botcamp_demo_voiceover",
        onScheduleIntent: noop,
        onDelegateToCli: noop,
        onUpdateStatus: noop,
        onChangeEntryTier: noop,
      }),
    );
    expect(dialogHtml).toContain(
      'data-testid="cli-intent-dialog-intent_fig3_botcamp_demo_voiceover"',
    );
    expect(dialogHtml).toContain("定好时间，到点替我盯 →");
    expect(dialogHtml).toContain("现在就去办 →");
    expect(dialogHtml).toContain("✓ 这事办完了");
    expect(dialogHtml).toContain("擦掉这张记事贴");
    expect(dialogHtml).toContain("移出事件（记为偏好习惯）");
    expect(dialogHtml).toContain(
      'data-testid="cli-intent-demote-preference-btn-intent_fig3_botcamp_demo_voiceover"',
    );
  });

  it("4) wires platformApi.updateCliMemoryIntent entry_tier/event_* fields, category filter bars & collapsed preferences drawer in ImStage and CliMemoryHubModal, and passes clean-room checks", async () => {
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
        return new Response(
          JSON.stringify({
            overview: {
              auto_connect_enabled: true,
              bootstrapped: true,
              memory_thread_id: "thr_mem",
              memory_filename: "MEMORY.md",
              memory_file_path: "~/.botcamp/MEMORY.md",
              memory_markdown: "# 我的小本本",
              last_pulsed_at: null,
              active_pulse_job_id: null,
              active_pulse_status: "idle",
              connected_clis: [],
              pulse_schedule: {
                schedule_id: null,
                enabled: true,
                cadence_kind: "daily",
                run_time_local: "09:00",
                timezone: "Asia/Shanghai",
                weekday: null,
                interval_hours: null,
                cron_expr: null,
                preferred_cli_family: null,
                next_run_at: null,
                last_run_at: null,
              },
              intents: [],
              events: [],
              preferences: [],
              counts: {
                total: 0,
                explicit_count: 0,
                latent_count: 0,
                scheduled_count: 0,
              },
            } satisfies CliMemoryOverviewResponse,
          }),
          { status: 200 },
        );
      },
    );

    await platformApi.updateCliMemoryIntent("intent_fig1_swarm_heartbeat", {
      entry_tier: "todo",
      event_key: "evt_botcamp",
      event_title: "BotCamp 产品打磨与发布",
      event_category: "product_dev",
      sync_via_cli: true,
    });
    expect(recordedCalls[0]).toEqual({
      method: "PATCH",
      url: "/v1/platform/cli-memory/intents/intent_fig1_swarm_heartbeat",
      body: {
        entry_tier: "todo",
        event_key: "evt_botcamp",
        event_title: "BotCamp 产品打磨与发布",
        event_category: "product_dev",
        sync_via_cli: true,
      },
    });

    const imSrc = fs.readFileSync(
      path.join(CLIENT_DIR, "components/ImStage.tsx"),
      "utf8",
    );
    const modalSrc = fs.readFileSync(
      path.join(CLIENT_DIR, "components/CliMemoryHubModal.tsx"),
      "utf8",
    );
    const appSrc = fs.readFileSync(path.join(CLIENT_DIR, "App.tsx"), "utf8");
    const cardSrc = fs.readFileSync(CARD_PATH, "utf8");
    const genSrc = fs.readFileSync(GEN_UI_PATH, "utf8");
    const cssSrc = fs.readFileSync(CSS_PATH, "utf8");
    const cliCssSrc = fs.readFileSync(CLI_CSS_PATH, "utf8");

    for (const surfaceSrc of [imSrc, modalSrc]) {
      expect(surfaceSrc).toContain("<EventTaskPostCard");
      expect(surfaceSrc).toContain("resolveOverviewEventsAndPreferences");
      expect(surfaceSrc).toContain("全部事件");
      expect(surfaceSrc).toContain("到点自动盯");
      expect(surfaceSrc).toContain('data-testid="cli-memory-preferences-drawer"');
      expect(surfaceSrc).toContain("助手顺手记住的协作偏好与后台习惯");
      expect(surfaceSrc).toContain("不单独列为事件");
      expect(surfaceSrc).toContain("转为待办事件");
      expect(surfaceSrc).toContain("擦掉");
    }

    expect(appSrc).toContain("onUpdateCliIntentTier={handleUpdateCliIntentTier}");
    expect(cssSrc).toContain(".tp-event-canvas--product_dev");
    expect(cssSrc).toContain(".tp-event-canvas--business_research");
    expect(cssSrc).toContain(".tp-event-canvas--fundraising_strategy");
    expect(cssSrc).toContain(".tp-event-canvas--site_ops");
    expect(cssSrc).toContain(".tp-event-canvas--daily_routine");
    expect(cliCssSrc).toContain(".bc-cli-preferences-drawer");

    // Clean-room & non-null assertion guards
    const forbiddenLocalStore = ["local", "Storage"].join("");
    const forbiddenHttp = ["http", ":"].join("");
    const forbiddenHttps = ["https", ":"].join("");
    for (const src of [imSrc, modalSrc, appSrc, cardSrc, genSrc, cssSrc, cliCssSrc]) {
      expect(src).not.toContain(forbiddenLocalStore);
      expect(src.toLowerCase()).not.toContain(forbiddenHttp);
      expect(src.toLowerCase()).not.toContain(forbiddenHttps);
    }
    for (const src of [cardSrc, genSrc]) {
      expect(src).not.toMatch(/[\w\])]!(?!=)/);
    }
  });
});
