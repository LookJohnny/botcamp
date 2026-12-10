import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLI_EVENT_CATEGORY_LABEL_ZH,
  classifyAndGroupCliIntents,
  inferCliEntryTier,
  normalizeCliDiscoveredIntent,
  parseBotcampMemoryMarkdown as parseContractsMemoryMarkdown,
  serializeBotcampMemoryMarkdown as serializeContractsMemoryMarkdown,
  type CliDiscoveredIntent,
} from "../packages/contracts/src/index.js";
import { buildCliMemoryMaintenancePrompt } from "../packages/oar-host/src/index.js";
import {
  BotCampApiGateway,
  type CliMemoryBootstrapResult,
  type CliMemoryIntentScheduleResult,
  type CliMemoryOverviewResponse,
  type PublicActorView,
  type RunnerBotJobView,
  type RunnerPairExchangeResultView,
  type RunnerPairIntentCreatedView,
} from "../services/api/src/index.js";
import { ensureCliMemoryTables } from "../services/api/src/cli-memory-service.js";

// ---------------------------------------------------------------------------
// The EXACT 15 real 记事贴 from this machine's 「我的小本本」 (MEMORY.md).
// ---------------------------------------------------------------------------

const NOW = "2026-12-10T08:00:00.000Z";

interface RealItem {
  readonly intent_id: string;
  readonly kind: "explicit" | "latent";
  readonly title: string;
  readonly summary: string;
  readonly source_cli_family: string;
  readonly recommended_cadence: "daily" | "weekdays" | "weekly" | "interval";
  readonly recommended_run_time_local: string;
  readonly priority: "high" | "medium" | "low";
  readonly status: "new" | "active";
}

const FIG1_SWARM_HEARTBEAT = "intent_5309fae860fb750f";
const FIG2_BOTCAMP_CLI_RELEASE = "intent_514558b8b6480ce7";
const FIG3_BOTCAMP_DEMO_VOICEOVER = "intent_b1c30618155a4e05";
const BOTCAMP_VISUAL_POLISH = "intent_ee14621afbb7806b";
const BOTCAMP_PRICING = "intent_0003d3b6e3880c7d";
const CDL_MARKET_VALIDATION = "intent_ce6b68b18830e818";
const CDL_HTTPS_CERT = "intent_c2e6a4f0928d62cb";
const NOUS_BP = "intent_e3c40bc615b302bb";
const LOVELYJOY_SITE = "intent_a752d22a639bfd51";
const MORNING_BRIEF = "intent_ff5175744bb0c55d";
const META_CROSS_CLI_MEMORY = "intent_1c3a70cf16f9bf6c";
const BOTCAMP_PRE_RELEASE_CHECKUP = "intent_7129905a8cc6f0ff";
const BOTCAMP_CAPACITY_DEBT = "intent_b21a9c2caab031c3";
const MULTI_SITE_SSL_DRIFT = "intent_574fc4ce72e4dfed";
const DISK_AND_CREDENTIAL_CHECKUP = "intent_00fa3c6c8419aeed";

const REAL_ITEMS: readonly RealItem[] = [
  {
    intent_id: FIG2_BOTCAMP_CLI_RELEASE,
    kind: "explicit",
    title: "完成 BotCamp 本机主流 CLI 自动接入、记忆脉冲与定时触发联调并发布新版本",
    summary:
      "修复并实测 macOS 安装包下主流 Agent CLI 的自动检测与接入，完成原生记忆发现、BOTCAMP_MEMORY.md 维护与用户自定义定时触发/前端互动界面打磨，验收通过后打包发布新版本 GitHub Release 与 DMG。",
    source_cli_family: "antigravity",
    recommended_cadence: "daily",
    recommended_run_time_local: "09:30",
    priority: "high",
    status: "active",
  },
  {
    intent_id: BOTCAMP_VISUAL_POLISH,
    kind: "explicit",
    title: "持续打磨 BotCamp 视觉质感、成熟化办公可视化与生活圈子交互",
    summary:
      "持续精简主工作台与生活圈子 UI 以提升高级感和普通用户上手门槛，明确社群留存与信息流灵活度的体验平衡，并确保 Agent 工作流可视化贴近真实办公场景、风格成熟且无卡顿发热。",
    source_cli_family: "antigravity",
    recommended_cadence: "weekly",
    recommended_run_time_local: "14:00",
    priority: "high",
    status: "active",
  },
  {
    intent_id: CDL_MARKET_VALIDATION,
    kind: "explicit",
    title: "推进北美赴华跨境医疗细分市场验证（美国牙科与加拿大关节置换）",
    summary:
      "基于全族裔自费专程赴华的全成本模型（含机票、住宿、陪护与复诊交接），验证美国高客单种植牙/复杂修复与加拿大择期膝/髋关节置换+康复相对北美本地现金医疗及墨西哥/泰国竞品的真实竞争力与合作渠道。",
    source_cli_family: "codex",
    recommended_cadence: "weekly",
    recommended_run_time_local: "10:00",
    priority: "high",
    status: "active",
  },
  {
    intent_id: LOVELYJOY_SITE,
    kind: "explicit",
    title: "完成 LovelyJoy 官网多语言联系方式替换与 Vercel / GitHub 源码对齐发布",
    summary:
      "核对桌面 lovelyjoy-website 与 Vercel 线上最新部署源码，将其与 GitHub main 安全合并防止覆盖线上内容，并完成 13 种语言 46 个文件的联系方式及 WhatsApp 链接（[已脱敏]）替换与上线验收。",
    source_cli_family: "codex",
    recommended_cadence: "daily",
    recommended_run_time_local: "11:00",
    priority: "high",
    status: "active",
  },
  {
    intent_id: BOTCAMP_PRICING,
    kind: "explicit",
    title: "拍板 BotCamp 商业化定价与云端托管席位策略",
    summary:
      "结合已完成的 Orca / T3 / Paseo / OpenAgents 竞品定价调研账本，明确 BotCamp 免费版、云端 Hosted Hub 定时触发订阅与群聊免席位协作的定价梯度与成本边界。",
    source_cli_family: "antigravity",
    recommended_cadence: "weekly",
    recommended_run_time_local: "10:00",
    priority: "medium",
    status: "active",
  },
  {
    intent_id: FIG3_BOTCAMP_DEMO_VOICEOVER,
    kind: "explicit",
    title: "完成 BotCamp 投资人×创业者实机演示视频配音与发布收口",
    summary:
      "基于已产出的 72 秒无声实机演示视频与配音台词时间轴，完成人声配音合轨、字幕校准与对外分享版输出。",
    source_cli_family: "antigravity",
    recommended_cadence: "weekly",
    recommended_run_time_local: "16:00",
    priority: "medium",
    status: "new",
  },
  {
    intent_id: CDL_HTTPS_CERT,
    kind: "explicit",
    title: "验收 ChinaDoctorLink 根域 HTTPS 证书生效与站点跳转状态",
    summary:
      "确认 GoDaddy 为 chinadoctorlink.com 根域签发的 HTTPS 证书已生效，验证根域与 www 域名的 HTTPS 访问、跳转链路及桌面/移动端页面加载正常。",
    source_cli_family: "codex",
    recommended_cadence: "daily",
    recommended_run_time_local: "10:00",
    priority: "medium",
    status: "active",
  },
  {
    intent_id: NOUS_BP,
    kind: "explicit",
    title: "定稿 Nous Oversight（AI 安全监测）融资 BP 商业逻辑与叙事版本",
    summary:
      "依据最新收紧的 6 步融资叙事，将首批付费客户画像、采购触发点、风险发现后的处置闭环与试点验收标准前置到 BP 前五页，完成新一版融资 Pitch Deck 定稿。",
    source_cli_family: "codex",
    recommended_cadence: "weekly",
    recommended_run_time_local: "15:00",
    priority: "medium",
    status: "active",
  },
  {
    intent_id: MORNING_BRIEF,
    kind: "explicit",
    title: "落地工作日 07:30 跨渠道晨间简报定时任务",
    summary:
      "配置并运行每个工作日 07:30 的自动化晨间简报任务，汇总 Slack、Gmail 等工作渠道的重点消息与当日待办，集中回传至工作台。",
    source_cli_family: "codex",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "07:30",
    priority: "low",
    status: "new",
  },
  {
    intent_id: META_CROSS_CLI_MEMORY,
    kind: "latent",
    title: "建立每日跨 CLI 记忆脉冲与多项目待办防遗忘收敛机制",
    summary:
      "由于同时在 Antigravity 与 Codex 推进 BotCamp、跨境医疗、AI 安全 BP 与官网运维多条业务线，每日定时执行只读记忆脉冲可自动发现新增任务、更新进度并防止跨工具待办失联。",
    source_cli_family: "antigravity",
    recommended_cadence: "daily",
    recommended_run_time_local: "09:00",
    priority: "high",
    status: "new",
  },
  {
    intent_id: FIG1_SWARM_HEARTBEAT,
    kind: "latent",
    title: "为长耗时 Swarm / Codex 任务补齐进度心跳与卡顿超时护栏",
    summary:
      "针对夜间或后台委派的多轮多 Agent 任务，定期巡检执行队列、无输出停滞时长与预计完成时间，出现卡死或慢响应时及时告警或建议降级/重启，消除黑盒等待摩擦。",
    source_cli_family: "antigravity",
    recommended_cadence: "daily",
    recommended_run_time_local: "21:00",
    priority: "high",
    status: "new",
  },
  {
    intent_id: BOTCAMP_PRE_RELEASE_CHECKUP,
    kind: "latent",
    title: "建立 BotCamp 发版前实机回归、主流 CLI 兼容与前端性能体检",
    summary:
      "在代码门禁之外固化工作日例行体检，覆盖 pnpm check、本机主流 Agent CLI 探测兼容、macOS 安装后冷启动与前端缓存/渲染功耗监测，防止出现实机界面未更新或卡顿发热。",
    source_cli_family: "antigravity",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "18:00",
    priority: "high",
    status: "new",
  },
  {
    intent_id: BOTCAMP_CAPACITY_DEBT,
    kind: "latent",
    title: "跟踪 BotCamp 10 万至 100 万级用户容量基线与架构演进债务",
    summary:
      "每周复盘新增功能对 SQLite 写吞吐、SSE 广播背压与同步体积的影响，对照 10 万/100 万用户演进蓝图（PostgreSQL + Redis 事件总线 + 对象存储/CDN）提前识别容量瓶颈。",
    source_cli_family: "antigravity",
    recommended_cadence: "weekly",
    recommended_run_time_local: "11:00",
    priority: "medium",
    status: "new",
  },
  {
    intent_id: MULTI_SITE_SSL_DRIFT,
    kind: "latent",
    title: "周期性巡检名下公开站点可用性、SSL 证书与源码防漂移状态",
    summary:
      "定期对 chinadoctorlink.com、lovelyjoy.cn 等公开站点执行只读可用性、HTTPS 证书有效期与跳转链路检查，同时提醒核对线上部署与 GitHub 仓库代码一致性，避免 iCloud 占位或直接部署引发漂移。",
    source_cli_family: "codex",
    recommended_cadence: "weekly",
    recommended_run_time_local: "09:30",
    priority: "medium",
    status: "new",
  },
  {
    intent_id: DISK_AND_CREDENTIAL_CHECKUP,
    kind: "latent",
    title: "建立本机磁盘空间定期体检与凭据安全防泄漏提醒",
    summary:
      "每周统计构建产物、临时工作区与缓存体积以防本机磁盘告急，并提醒检查常用仓库的 .gitignore 规则与历史暴露过的第三方密钥轮换状态（绝不读取或记录任何明文密钥）。",
    source_cli_family: "codex",
    recommended_cadence: "weekly",
    recommended_run_time_local: "19:00",
    priority: "medium",
    status: "new",
  },
];

const EXPECTED_PREFERENCE_IDS = [
  META_CROSS_CLI_MEMORY,
  FIG1_SWARM_HEARTBEAT,
  BOTCAMP_PRE_RELEASE_CHECKUP,
  BOTCAMP_CAPACITY_DEBT,
  DISK_AND_CREDENTIAL_CHECKUP,
].sort();

function toRawIntent(item: RealItem): Record<string, unknown> {
  return {
    ...item,
    evidence_note: "你最近在电脑上反复推进这件事",
    suggested_prompt: `帮我推进：${item.title}`,
    linked_schedule_id: null,
    discovered_at: NOW,
    updated_at: NOW,
  };
}

function realIntents(): readonly CliDiscoveredIntent[] {
  return REAL_ITEMS.map((item) => {
    const intent = normalizeCliDiscoveredIntent(toRawIntent(item), { now: NOW });
    expect(intent).not.toBeNull();
    return intent as CliDiscoveredIntent;
  });
}

const HEX_ID_RE = /\b[0-9a-f]{8,}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-/i;

describe("V51 3-tier Event / Todo / Preference taxonomy (pure contracts)", () => {
  it("1) demotes 图 1 and other meta guardrails to preferences, keeping real todos as events", () => {
    const { events, preferences, enrichedIntents } = classifyAndGroupCliIntents(realIntents());

    expect(preferences.map((p) => p.intent_id).sort()).toEqual(EXPECTED_PREFERENCE_IDS);
    expect(preferences.every((p) => p.entry_tier === "preference")).toBe(true);

    const fig1 = enrichedIntents.find((i) => i.intent_id === FIG1_SWARM_HEARTBEAT);
    expect(fig1?.entry_tier).toBe("preference");
    expect(fig1?.event_key).toBeUndefined();
    const allEventTodoIds = events.flatMap((e) => e.todos.map((t) => t.intent_id));
    expect(allEventTodoIds).not.toContain(FIG1_SWARM_HEARTBEAT);
    expect(events.some((e) => e.event_title.includes("Swarm"))).toBe(false);

    // 15 items -> 5 events (10 todos) + 5 preferences; nothing lost, nothing duplicated.
    expect(events).toHaveLength(5);
    expect(allEventTodoIds).toHaveLength(10);
    expect(new Set([...allEventTodoIds, ...preferences.map((p) => p.intent_id)]).size).toBe(15);
    expect(enrichedIntents).toHaveLength(15);
    expect(enrichedIntents.map((i) => i.intent_id)).toEqual(REAL_ITEMS.map((i) => i.intent_id));
  });

  it("2) groups 图 2 + 图 3 (and all BotCamp todos) into ONE evt_botcamp 产品研发 event", () => {
    const { events } = classifyAndGroupCliIntents(realIntents());
    const botcamp = events.find((e) => e.event_key === "evt_botcamp");
    expect(botcamp).toBeDefined();
    expect(botcamp?.event_title).toBe("BotCamp 产品打磨与发布");
    expect(botcamp?.event_category).toBe("product_dev");
    expect(botcamp?.category_label_zh).toBe("产品研发");
    expect(botcamp?.todos.map((t) => t.intent_id)).toEqual([
      FIG2_BOTCAMP_CLI_RELEASE,
      BOTCAMP_VISUAL_POLISH,
      BOTCAMP_PRICING,
      FIG3_BOTCAMP_DEMO_VOICEOVER,
    ]);
    expect(
      botcamp?.todos.every(
        (t) =>
          t.entry_tier === "todo" &&
          t.event_key === "evt_botcamp" &&
          t.event_title === "BotCamp 产品打磨与发布" &&
          t.event_category === "product_dev",
      ),
    ).toBe(true);
    expect(botcamp?.source_cli_families).toEqual(["antigravity"]);
    expect(botcamp?.scheduled_todo_count).toBe(0);
    expect(botcamp?.completed_todo_count).toBe(0);
    expect(botcamp?.summary).toContain("共 4 项待办");
    expect(botcamp?.why_grouped_note).toContain("BotCamp");
    expect(botcamp?.summary).not.toMatch(HEX_ID_RE);
    expect(botcamp?.why_grouped_note).not.toMatch(HEX_ID_RE);
  });

  it("3) clusters ChinaDoctorLink / Nous Oversight / LovelyJoy / 晨间简报 with their categories", () => {
    const { events } = classifyAndGroupCliIntents(realIntents());
    const byKey = new Map(events.map((e) => [e.event_key, e]));

    const cdl = byKey.get("evt_chinadoctorlink");
    expect(cdl?.event_title).toBe("ChinaDoctorLink 北美赴华医疗");
    expect(cdl?.event_category).toBe("business_research");
    expect(cdl?.category_label_zh).toBe("业务与调研");
    expect(cdl?.todos.map((t) => t.intent_id).sort()).toEqual(
      [CDL_MARKET_VALIDATION, CDL_HTTPS_CERT].sort(),
    );

    const nous = byKey.get("evt_nous_oversight");
    expect(nous?.event_title).toBe("Nous Oversight 融资 BP 定稿");
    expect(nous?.event_category).toBe("fundraising_strategy");
    expect(nous?.category_label_zh).toBe("融资与商业");
    expect(nous?.todos.map((t) => t.intent_id)).toEqual([NOUS_BP]);

    const lovelyjoy = byKey.get("evt_lovelyjoy");
    expect(lovelyjoy?.event_title).toBe("LovelyJoy 多语言官网上线");
    expect(lovelyjoy?.event_category).toBe("site_ops");
    expect(lovelyjoy?.category_label_zh).toBe("网站与发布");
    // Explicit work first, then the latent multi-site SSL drift check that mentions lovelyjoy.cn.
    expect(lovelyjoy?.todos.map((t) => t.intent_id)).toEqual([LOVELYJOY_SITE, MULTI_SITE_SSL_DRIFT]);

    const brief = byKey.get("evt_morning_brief");
    expect(brief?.event_title).toBe("工作日晨间简报");
    expect(brief?.event_category).toBe("daily_routine");
    expect(brief?.category_label_zh).toBe("日常习惯");
    expect(brief?.todos.map((t) => t.intent_id)).toEqual([MORNING_BRIEF]);

    expect(CLI_EVENT_CATEGORY_LABEL_ZH.general).toBe("其他事项");
    for (const event of events) {
      expect(event.category_label_zh).toBe(CLI_EVENT_CATEGORY_LABEL_ZH[event.event_category]);
      expect(event.summary).not.toMatch(HEX_ID_RE);
      expect(event.why_grouped_note).not.toMatch(HEX_ID_RE);
    }
  });

  it("4) honors explicit entry_tier, keeps scheduled items visible, and sorts todos (open explicit → latent → completed)", () => {
    const base = realIntents();
    const fig1 = base.find((i) => i.intent_id === FIG1_SWARM_HEARTBEAT) as CliDiscoveredIntent;
    expect(inferCliEntryTier(fig1)).toBe("preference");
    expect(inferCliEntryTier({ ...fig1, entry_tier: "todo" })).toBe("todo");
    // A user-scheduled item stays a visible todo unless explicitly demoted.
    expect(inferCliEntryTier({ ...fig1, status: "scheduled", linked_schedule_id: "sch_1" })).toBe("todo");
    expect(
      inferCliEntryTier({ ...fig1, status: "scheduled", linked_schedule_id: "sch_1", entry_tier: "preference" }),
    ).toBe("preference");

    const tweaked = base.map((intent) => {
      if (intent.intent_id === FIG2_BOTCAMP_CLI_RELEASE) {
        return { ...intent, status: "completed" as const };
      }
      if (intent.intent_id === FIG3_BOTCAMP_DEMO_VOICEOVER) {
        return { ...intent, status: "scheduled" as const, linked_schedule_id: "sch_demo" };
      }
      if (intent.intent_id === BOTCAMP_PRE_RELEASE_CHECKUP) {
        return { ...intent, entry_tier: "todo" as const };
      }
      if (intent.intent_id === BOTCAMP_PRICING) {
        return { ...intent, status: "dismissed" as const };
      }
      return intent;
    });
    const { events, enrichedIntents } = classifyAndGroupCliIntents(tweaked);
    const botcamp = events.find((e) => e.event_key === "evt_botcamp");
    expect(botcamp?.todos.map((t) => t.intent_id)).toEqual([
      BOTCAMP_VISUAL_POLISH,
      FIG3_BOTCAMP_DEMO_VOICEOVER,
      BOTCAMP_PRE_RELEASE_CHECKUP,
      FIG2_BOTCAMP_CLI_RELEASE,
    ]);
    expect(botcamp?.scheduled_todo_count).toBe(1);
    expect(botcamp?.completed_todo_count).toBe(1);
    // Dismissed todos are hidden from events but still enriched in the flat list.
    expect(enrichedIntents.find((i) => i.intent_id === BOTCAMP_PRICING)?.event_key).toBe("evt_botcamp");
  });

  it("5) generic fallback groups arbitrary projects by shared proper noun and respects explicit event_key", () => {
    const mk = (id: string, title: string, extra: Partial<CliDiscoveredIntent> = {}): CliDiscoveredIntent => ({
      ...(normalizeCliDiscoveredIntent(
        { intent_id: id, kind: "explicit", title, summary: "", status: "active" },
        { now: NOW, sourceCliFamily: "claude" },
      ) as CliDiscoveredIntent),
      ...extra,
    });
    const { events } = classifyAndGroupCliIntents([
      mk("i_a", "上线 Acmeflow 官网落地页并接入 Vercel 部署"),
      mk("i_b", "修复 Acmeflow 移动端登录界面卡顿"),
      mk("i_c", "整理 GitHub 与 Vercel 的 CLI 发布流程"),
      mk("i_d", "约见牙科诊所合伙人"),
      mk("i_e", "准备家庭旅行行程", { event_key: "Family Trip", event_title: "家庭旅行", event_category: "general" }),
      mk("i_f", "订好家庭旅行机票", { event_key: "evt_family_trip" }),
    ]);
    const acme = events.find((e) => e.event_key === "evt_acmeflow");
    expect(acme?.event_title).toBe("Acmeflow 相关推进");
    expect(acme?.todos.map((t) => t.intent_id).sort()).toEqual(["i_a", "i_b"]);
    expect(acme?.event_category).toBe("site_ops");
    // Generic vendor words (GitHub / Vercel / CLI) never form a project group.
    const vendorOnly = events.find((e) => e.todos.some((t) => t.intent_id === "i_c"));
    expect(vendorOnly?.todos).toHaveLength(1);
    expect(vendorOnly?.event_key).toMatch(/^evt_[0-9a-f]{12}$/);
    const trip = events.find((e) => e.event_key === "evt_family_trip");
    expect(trip?.event_title).toBe("家庭旅行");
    expect(trip?.event_category).toBe("general");
    expect(trip?.category_label_zh).toBe("其他事项");
    expect(trip?.todos.map((t) => t.intent_id).sort()).toEqual(["i_e", "i_f"]);
    // Deterministic: same input -> same output.
    expect(classifyAndGroupCliIntents(events.flatMap((e) => e.todos)).events.map((e) => e.event_key).sort()).toEqual(
      events.map((e) => e.event_key).sort(),
    );
  });

  it("6) taxonomy fields round-trip through MEMORY.md and absent fields keep the legacy shape", () => {
    const intents = realIntents();
    expect(intents.every((i) => !("entry_tier" in i) && !("event_key" in i))).toBe(true);
    const tagged = intents.map((i) =>
      i.intent_id === FIG3_BOTCAMP_DEMO_VOICEOVER
        ? { ...i, entry_tier: "todo" as const, event_key: "evt_botcamp", event_title: "BotCamp 产品打磨与发布", event_category: "product_dev" as const }
        : i,
    );
    const md = serializeContractsMemoryMarkdown({ intents: tagged, updatedAt: NOW, sourceCliFamily: "antigravity" });
    const parsed = parseContractsMemoryMarkdown(md).intents;
    const fig3 = parsed.find((i) => i.intent_id === FIG3_BOTCAMP_DEMO_VOICEOVER);
    expect(fig3?.entry_tier).toBe("todo");
    expect(fig3?.event_key).toBe("evt_botcamp");
    expect(fig3?.event_category).toBe("product_dev");
    const fig2 = parsed.find((i) => i.intent_id === FIG2_BOTCAMP_CLI_RELEASE);
    expect(fig2 !== undefined && "entry_tier" in fig2).toBe(false);
    // Invalid values from an untrusted CLI are dropped, never trusted.
    const bad = normalizeCliDiscoveredIntent({ title: "x 项目", entry_tier: "boss", event_category: "party" });
    expect(bad?.entry_tier).toBeUndefined();
    expect(bad?.event_category).toBeUndefined();
  });

  it("7) the maintenance prompt teaches event-first grouping and the todo/preference split", () => {
    const prompt = buildCliMemoryMaintenancePrompt({
      runtimeFamily: "codex",
      pulseMode: "discover",
      memoryFilePath: "/tmp/ws/MEMORY.md",
      existingMemoryMarkdown: "",
      discoveredPointers: [],
    });
    expect(prompt).toContain("先聚合「事件 (`event_key` / `event_title` / `event_category`)」");
    expect(prompt).toContain("必须共享相同的 `event_key` 和 `event_title`");
    expect(prompt).toContain('`"entry_tier": "preference"`');
    expect(prompt).toContain("不要冒充独立项目事件");
    expect(prompt).toContain('"event_key"');
    expect(prompt).toContain('"entry_tier"');
    expect(prompt).toContain("fundraising_strategy");
  });
});

describe("V51 Event taxonomy via API (overview events / preferences / PATCH entry_tier)", () => {
  const activeGateways: BotCampApiGateway[] = [];

  afterEach(() => {
    while (activeGateways.length > 0) {
      activeGateways.pop()?.close();
    }
  });

  async function registerHuman(
    gateway: BotCampApiGateway,
    handle: string,
  ): Promise<{ readonly actor: PublicActorView; readonly headers: Readonly<Record<string, string>> }> {
    const res = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/auth/register",
      body: { handle, display_name: "小本本用户", password: "StrongPassword!2026" },
    });
    expect(res.status).toBe(201);
    const body = res.body as { readonly actor: PublicActorView; readonly session_token: string };
    return { actor: body.actor, headers: { authorization: `Bearer ${body.session_token}` } };
  }

  async function pairAndHeartbeat(
    gateway: BotCampApiGateway,
    headers: Readonly<Record<string, string>>,
  ): Promise<string> {
    const intentRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/pair-intents",
      headers,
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
    const token = (exchangeRes.body as RunnerPairExchangeResultView).credential_token;
    const hbRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": token },
      body: {
        paused_locally: false,
        active_workspace_roots: [],
        runtime_inspections: ["antigravity", "codex"].map((family) => ({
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
        })),
      },
    });
    expect(hbRes.status).toBe(200);
    return token;
  }

  async function getOverview(
    gateway: BotCampApiGateway,
    headers: Readonly<Record<string, string>>,
  ): Promise<CliMemoryOverviewResponse> {
    const res = await gateway.dispatch({ method: "GET", path: "/v1/platform/cli-memory/overview", headers });
    expect(res.status).toBe(200);
    return res.body as CliMemoryOverviewResponse;
  }

  async function seedRealNotebook(): Promise<{
    readonly gateway: BotCampApiGateway;
    readonly headers: Readonly<Record<string, string>>;
    readonly deviceToken: string;
  }> {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:", allowDevImpersonation: false });
    activeGateways.push(gateway);
    const user = await registerHuman(gateway, "notebook_v51");
    const deviceToken = await pairAndHeartbeat(gateway, user.headers);

    const bootRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/bootstrap",
      headers: user.headers,
      body: {},
    });
    expect(bootRes.status).toBe(200);
    expect((bootRes.body as CliMemoryBootstrapResult).pulse_enqueued).toBe(true);

    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": deviceToken },
      body: {},
    });
    const job = (claimRes.body as { readonly job: RunnerBotJobView | null }).job;
    expect(job?.job_kind).toBe("memory_pulse");

    const completeRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${job?.job_id ?? ""}/complete`,
      headers: { "x-device-credential": deviceToken, "x-task-grant-token": job?.task_grant_token ?? "" },
      body: {
        lease_epoch: job?.lease_epoch,
        assistant_text: "小本本整理好了。",
        memory_pulse_receipt: {
          memory_markdown: "# 我的小本本 · MEMORY.md\n\n## 最近在忙什么\n- BotCamp、跨境医疗、AI 安全 BP 与官网运维并行推进\n",
          memory_file_path: "/Users/me/.botcamp/MEMORY.md",
          source_cli_family: "antigravity",
          inspected_sources: ["~/.gemini/GEMINI.md", "~/.codex/AGENTS.md"],
          pulse_mode: "discover",
          callback_summary_zh: "记下了 15 条事。",
          updated_at: NOW,
          intents: REAL_ITEMS.map(toRawIntent),
        },
      },
    });
    expect(completeRes.status).toBe(200);
    return { gateway, headers: user.headers, deviceToken };
  }

  it("8) overview exposes events + preferences with backwards-compatible intents and counts", async () => {
    const { gateway, headers } = await seedRealNotebook();
    const overview = await getOverview(gateway, headers);

    // Legacy flat list and counts are preserved.
    expect(overview.intents).toHaveLength(15);
    expect(overview.counts).toEqual({ total: 15, explicit_count: 9, latent_count: 6, scheduled_count: 0 });
    expect(overview.taxonomy_counts).toEqual({ event_count: 5, todo_count: 10, preference_count: 5 });

    expect(overview.preferences.map((p) => p.intent_id).sort()).toEqual(EXPECTED_PREFERENCE_IDS);
    expect(overview.events.flatMap((e) => e.todos.map((t) => t.intent_id))).not.toContain(FIG1_SWARM_HEARTBEAT);
    expect(overview.intents.find((i) => i.intent_id === FIG1_SWARM_HEARTBEAT)?.entry_tier).toBe("preference");

    const botcamp = overview.events.find((e) => e.event_key === "evt_botcamp");
    expect(botcamp?.event_category).toBe("product_dev");
    expect(botcamp?.category_label_zh).toBe("产品研发");
    const botcampIds = botcamp?.todos.map((t) => t.intent_id) ?? [];
    expect(botcampIds).toContain(FIG2_BOTCAMP_CLI_RELEASE);
    expect(botcampIds).toContain(FIG3_BOTCAMP_DEMO_VOICEOVER);
    expect(botcampIds).toHaveLength(4);
    expect(overview.events.map((e) => e.event_key).sort()).toEqual(
      ["evt_botcamp", "evt_chinadoctorlink", "evt_lovelyjoy", "evt_morning_brief", "evt_nous_oversight"],
    );
    // The stored MEMORY.md index stays free of derived taxonomy until a user/CLI sets it.
    expect(overview.memory_markdown).not.toContain('"entry_tier"');
  });

  it("9) scheduling 图 2 leaves 图 3 independently unscheduled inside the same evt_botcamp event", async () => {
    const { gateway, headers } = await seedRealNotebook();
    const schedRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/cli-memory/intents/${FIG2_BOTCAMP_CLI_RELEASE}/schedule`,
      headers,
      body: { cadence_kind: "daily", run_time_local: "09:30", timezone: "Asia/Shanghai" },
    });
    expect(schedRes.status).toBe(200);
    const overview = (schedRes.body as CliMemoryIntentScheduleResult).overview;
    const botcamp = overview.events.find((e) => e.event_key === "evt_botcamp");
    const fig2 = botcamp?.todos.find((t) => t.intent_id === FIG2_BOTCAMP_CLI_RELEASE);
    const fig3 = botcamp?.todos.find((t) => t.intent_id === FIG3_BOTCAMP_DEMO_VOICEOVER);
    expect(fig2?.status).toBe("scheduled");
    expect(fig2?.linked_schedule_id).toBeTruthy();
    expect(fig3?.status).toBe("new");
    expect(fig3?.linked_schedule_id).toBeNull();
    expect(botcamp?.scheduled_todo_count).toBe(1);
    expect(botcamp?.todos).toHaveLength(4);

    // 图 3 can still be scheduled on its own, getting its own distinct schedule.
    const sched3Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/cli-memory/intents/${FIG3_BOTCAMP_DEMO_VOICEOVER}/schedule`,
      headers,
      body: { cadence_kind: "weekly", weekday: 5, run_time_local: "16:00", timezone: "Asia/Shanghai" },
    });
    expect(sched3Res.status).toBe(200);
    const after = (sched3Res.body as CliMemoryIntentScheduleResult).overview.events.find(
      (e) => e.event_key === "evt_botcamp",
    );
    const fig2After = after?.todos.find((t) => t.intent_id === FIG2_BOTCAMP_CLI_RELEASE);
    const fig3After = after?.todos.find((t) => t.intent_id === FIG3_BOTCAMP_DEMO_VOICEOVER);
    expect(fig3After?.status).toBe("scheduled");
    expect(fig3After?.linked_schedule_id).toBeTruthy();
    expect(fig3After?.linked_schedule_id).not.toBe(fig2After?.linked_schedule_id);
    expect(after?.scheduled_todo_count).toBe(2);
  });

  it("10) PATCH entry_tier promotes a preference into events and demotes a todo into preferences", async () => {
    const { gateway, headers } = await seedRealNotebook();

    const promoteRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/cli-memory/intents/${FIG1_SWARM_HEARTBEAT}`,
      headers,
      body: { entry_tier: "todo" },
    });
    expect(promoteRes.status).toBe(200);
    const promoted = promoteRes.body as {
      readonly intent: CliDiscoveredIntent;
      readonly overview: CliMemoryOverviewResponse;
    };
    expect(promoted.intent.entry_tier).toBe("todo");
    expect(promoted.overview.preferences.map((p) => p.intent_id)).not.toContain(FIG1_SWARM_HEARTBEAT);
    expect(promoted.overview.events.flatMap((e) => e.todos.map((t) => t.intent_id))).toContain(
      FIG1_SWARM_HEARTBEAT,
    );
    expect(promoted.overview.taxonomy_counts.preference_count).toBe(4);
    // The user's override is persisted into MEMORY.md so the CLI keeps it next time.
    expect(promoted.overview.memory_markdown).toContain('"entry_tier": "todo"');

    const demoteRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/cli-memory/intents/${FIG3_BOTCAMP_DEMO_VOICEOVER}`,
      headers,
      body: { entry_tier: "preference" },
    });
    expect(demoteRes.status).toBe(200);
    const demoted = (demoteRes.body as { readonly overview: CliMemoryOverviewResponse }).overview;
    expect(demoted.preferences.map((p) => p.intent_id)).toContain(FIG3_BOTCAMP_DEMO_VOICEOVER);
    const botcamp = demoted.events.find((e) => e.event_key === "evt_botcamp");
    expect(botcamp?.todos.map((t) => t.intent_id)).not.toContain(FIG3_BOTCAMP_DEMO_VOICEOVER);
    expect(botcamp?.todos.map((t) => t.intent_id)).toContain(FIG2_BOTCAMP_CLI_RELEASE);

    // Re-home a todo into another event via event_key / event_title / event_category.
    const moveRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/cli-memory/intents/${MORNING_BRIEF}`,
      headers,
      body: { event_key: "evt_lovelyjoy" },
    });
    expect(moveRes.status).toBe(200);
    const moved = (moveRes.body as { readonly overview: CliMemoryOverviewResponse }).overview;
    expect(moved.events.find((e) => e.event_key === "evt_lovelyjoy")?.todos.map((t) => t.intent_id)).toContain(
      MORNING_BRIEF,
    );
    expect(moved.events.find((e) => e.event_key === "evt_morning_brief")).toBeUndefined();

    // Clearing the override (null) returns to automatic inference.
    const clearRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/cli-memory/intents/${FIG1_SWARM_HEARTBEAT}`,
      headers,
      body: { entry_tier: null },
    });
    expect(clearRes.status).toBe(200);
    const cleared = (clearRes.body as { readonly overview: CliMemoryOverviewResponse }).overview;
    expect(cleared.preferences.map((p) => p.intent_id)).toContain(FIG1_SWARM_HEARTBEAT);

    // Strict validation.
    for (const body of [
      { entry_tier: "boss" },
      { event_category: "party" },
      { entry_tier: 3 },
      { event_key: "!!!" },
    ]) {
      const bad = await gateway.dispatch({
        method: "PATCH",
        path: `/v1/platform/cli-memory/intents/${FIG2_BOTCAMP_CLI_RELEASE}`,
        headers,
        body,
      });
      expect(bad.status).toBe(400);
    }
  });

  it("11) CLI-provided taxonomy is ingested, and user entry_tier overrides stay sticky across pulses", async () => {
    const { gateway, headers, deviceToken } = await seedRealNotebook();
    const patchRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/cli-memory/intents/${FIG1_SWARM_HEARTBEAT}`,
      headers,
      body: { entry_tier: "todo" },
    });
    expect(patchRes.status).toBe(200);

    const pulseRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/cli-memory/pulse",
      headers,
      body: { mode: "discover" },
    });
    expect(pulseRes.status).toBe(201);
    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": deviceToken },
      body: {},
    });
    const job = (claimRes.body as { readonly job: RunnerBotJobView | null }).job;
    expect(job?.job_kind).toBe("memory_pulse");
    if (job === null) {
      return;
    }
    const completeRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${job.job_id}/complete`,
      headers: { "x-device-credential": deviceToken, "x-task-grant-token": job.task_grant_token ?? "" },
      body: {
        lease_epoch: job.lease_epoch,
        assistant_text: "又整理了一遍。",
        memory_pulse_receipt: {
          memory_markdown: "# 我的小本本 · MEMORY.md\n\n## 最近在忙什么\n- 继续推进\n",
          memory_file_path: "/Users/me/.botcamp/MEMORY.md",
          source_cli_family: "codex",
          inspected_sources: [],
          pulse_mode: "discover",
          callback_summary_zh: "补了 1 条。",
          updated_at: NOW,
          intents: [
            { ...toRawIntent(REAL_ITEMS[10] as RealItem), entry_tier: "preference" },
            {
              intent_id: "intent_garden_plan",
              kind: "explicit",
              title: "规划阳台小菜园春季播种",
              summary: "挑选番茄与香草品种并准备育苗盆。",
              source_cli_family: "codex",
              entry_tier: "todo",
              event_key: "garden",
              event_title: "阳台小菜园",
              event_category: "daily_routine",
            },
          ],
        },
      },
    });
    expect(completeRes.status).toBe(200);
    const overview = await getOverview(gateway, headers);
    // User promoted 图 1 to todo; the CLI's "preference" does not override the user's decision.
    expect(overview.intents.find((i) => i.intent_id === FIG1_SWARM_HEARTBEAT)?.entry_tier).toBe("todo");
    const garden = overview.events.find((e) => e.event_key === "evt_garden");
    expect(garden?.event_title).toBe("阳台小菜园");
    expect(garden?.event_category).toBe("daily_routine");
    expect(garden?.category_label_zh).toBe("日常习惯");
  });

  it("12) adds nullable taxonomy columns to a pre-taxonomy platform_cli_memory_intents table in place", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE platform_cli_memory_intents (
          owner_actor_id TEXT NOT NULL,
          intent_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          evidence_note TEXT NOT NULL DEFAULT '',
          source_cli_family TEXT NOT NULL DEFAULT 'codex',
          suggested_prompt TEXT NOT NULL DEFAULT '',
          recommended_cadence TEXT NOT NULL DEFAULT 'daily',
          recommended_run_time_local TEXT NOT NULL DEFAULT '09:00',
          priority TEXT NOT NULL DEFAULT 'medium',
          status TEXT NOT NULL DEFAULT 'new',
          linked_schedule_id TEXT DEFAULT NULL,
          discovered_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (owner_actor_id, intent_id)
        );
        INSERT INTO platform_cli_memory_intents (owner_actor_id, intent_id, kind, title, discovered_at, updated_at)
        VALUES ('u1', 'i1', 'explicit', '老数据', '${NOW}', '${NOW}');
      `);
      ensureCliMemoryTables(db);
      ensureCliMemoryTables(db); // idempotent
      const columns = (
        db.prepare("PRAGMA table_info(platform_cli_memory_intents)").all() as unknown as readonly {
          readonly name: string;
        }[]
      ).map((c) => c.name);
      for (const column of ["entry_tier", "event_key", "event_title", "event_category"]) {
        expect(columns).toContain(column);
      }
      const row = db.prepare("SELECT title, entry_tier, event_key FROM platform_cli_memory_intents").get() as {
        readonly title: string;
        readonly entry_tier: string | null;
        readonly event_key: string | null;
      };
      expect(row).toEqual({ title: "老数据", entry_tier: null, event_key: null });
    } finally {
      db.close();
    }
  });
});
