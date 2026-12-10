import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  INTENT_ARCHETYPE_META,
  INTENT_VISUAL_ARCHETYPES,
  buildIntentPreviewModel,
  buildIntentTaskPostModel,
  buildMilestoneAdvancePrompt,
  buildStrategyFocusPrompt,
  classifyIntentArchetype,
  formatIntentRelativeTimeZh,
  humanizeIntentEvidenceZh,
  resolveIntentStatusPill,
  resolvePrimaryActionLabelZh,
  resolvePrivateHookZh,
} from "../apps/web/src/client/intent-generative-ui.js";
import type { IntentVisualArchetype } from "../apps/web/src/client/intent-generative-ui.js";
import type { CliDiscoveredIntentView } from "../apps/web/src/client/types.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const CLIENT_DIR = path.join(ROOT, "apps/web/src/client");
const CARD_PATH = path.join(CLIENT_DIR, "components/IntentTaskPostCard.tsx");
const GEN_UI_PATH = path.join(CLIENT_DIR, "intent-generative-ui.ts");
const CSS_PATH = path.join(CLIENT_DIR, "styles/task-post-intent.css");
const MAIN_PATH = path.join(CLIENT_DIR, "main.tsx");

function makeIntent(
  overrides: Partial<CliDiscoveredIntentView> & { readonly intent_id: string },
): CliDiscoveredIntentView {
  return {
    kind: "explicit",
    title: "未命名意图",
    summary: "",
    evidence_note: "",
    source_cli_family: "codex",
    suggested_prompt: "请帮我推进这件事",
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

const FIXTURES: Readonly<Record<IntentVisualArchetype, CliDiscoveredIntentView>> = {
  schedule_dial: makeIntent({
    intent_id: "intent_morning_brief",
    kind: "latent",
    title: "每天早上生成 AI 行业晨报",
    summary: "汇总前一晚的模型发布与融资新闻，早上推送到会话。",
    evidence_note:
      "你在 Codex 会话 233fa177（2026-12-10）里连续三天手动要晨报，记录在 ~/.codex/history.jsonl",
    source_cli_family: "codex",
    suggested_prompt: "请汇总过去 24 小时 AI 行业要闻，输出 5 条晨报",
    recommended_cadence: "weekdays",
    recommended_run_time_local: "08:15",
  }),
  site_health: makeIntent({
    intent_id: "intent_site_health",
    kind: "latent",
    title: "检查 botcamp.dev 的 HTTPS 证书与磁盘空间",
    summary: "证书还有 12 天过期，磁盘占用持续上涨。",
    evidence_note: "Antigravity 里你多次手动跑 openssl 与 df -h",
    source_cli_family: "antigravity",
    suggested_prompt: "检查 botcamp.dev 证书有效期与服务器磁盘空间并给出摘要",
    recommended_run_time_local: "21:00",
  }),
  milestone_board: makeIntent({
    intent_id: "intent_release_ui",
    kind: "explicit",
    title: "推进 v1.6 发布，完成任务帖 UI 重构与验收",
    summary: "组件拆分已完成一半，还差样式与测试。",
    evidence_note: "Claude Code 上次停在样式回归这一步",
    source_cli_family: "claude",
    suggested_prompt: "请完成任务帖组件样式重构，并补齐回归测试",
    status: "active",
  }),
  strategy_compare: makeIntent({
    intent_id: "intent_pricing",
    kind: "explicit",
    title: "Pro 版定价：订阅制还是按量计费？",
    summary: "需要在下周投资人沟通前定下方向。",
    evidence_note: "你在 Gemini CLI 里反复比较两种收费模式",
    source_cli_family: "gemini",
    suggested_prompt: "请对比订阅制与按量计费对早期营收的影响",
  }),
  conversation_sketch: makeIntent({
    intent_id: "intent_first_hello",
    kind: "explicit",
    title: "梳理用户第一次打招呼的流程想法",
    summary: "想把破冰对话做得更自然。",
    evidence_note: "",
    source_cli_family: "antigravity",
    suggested_prompt: "请帮我梳理第一次打招呼的三种开场方式",
    recommended_cadence: "weekly",
  }),
};

// ─── Pure Generative UI model ───────────────────────────────────────────────

describe("v5.0 intent generative UI · archetype classification", () => {
  it("classifies each fixture into its own distinct visual archetype", () => {
    for (const archetype of INTENT_VISUAL_ARCHETYPES) {
      expect(classifyIntentArchetype(FIXTURES[archetype])).toBe(archetype);
    }
    const distinct = new Set(
      Object.values(FIXTURES).map((intent) => classifyIntentArchetype(intent)),
    );
    expect(distinct.size).toBe(5);
  });

  it("falls back to schedule_dial for recurring latent intents and conversation_sketch otherwise", () => {
    const bare = { title: "整理一下", summary: "", suggested_prompt: "", evidence_note: "" };
    expect(
      classifyIntentArchetype(
        makeIntent({ intent_id: "a", kind: "latent", recommended_cadence: "daily", ...bare }),
      ),
    ).toBe("schedule_dial");
    expect(
      classifyIntentArchetype(
        makeIntent({ intent_id: "b", kind: "explicit", recommended_cadence: "weekly", ...bare }),
      ),
    ).toBe("conversation_sketch");
  });

  it("ships a distinct everyday figcaption eyebrow + relatable helper role per archetype", () => {
    const eyebrows = new Set(INTENT_VISUAL_ARCHETYPES.map((a) => INTENT_ARCHETYPE_META[a].eyebrowZh));
    expect(eyebrows.size).toBe(5);
    expect(INTENT_ARCHETYPE_META.conversation_sketch.eyebrowZh).toBe("聊聊想法");
    expect(INTENT_ARCHETYPE_META.conversation_sketch.captionZh).toBe("顺手往下推");
    expect(INTENT_ARCHETYPE_META.schedule_dial.eyebrowZh).toBe("到点提醒");
    expect(INTENT_ARCHETYPE_META.schedule_dial.captionZh).toBe("几点你说了算");
    expect(INTENT_ARCHETYPE_META.milestone_board.eyebrowZh).toBe("手头进度");
    expect(INTENT_ARCHETYPE_META.milestone_board.captionZh).toBe("下一步做啥");
    expect(INTENT_ARCHETYPE_META.site_health.eyebrowZh).toBe("日常盯梢");
    expect(INTENT_ARCHETYPE_META.site_health.captionZh).toBe("状态一览");
    expect(INTENT_ARCHETYPE_META.strategy_compare.eyebrowZh).toBe("两种思路");
    expect(INTENT_ARCHETYPE_META.strategy_compare.captionZh).toBe("帮你比比看");
    expect(INTENT_ARCHETYPE_META.site_health.agentRoleZh).toBe("盯网站帮手");
    expect(INTENT_ARCHETYPE_META.strategy_compare.agentRoleZh).toBe("理思路帮手");
    expect(INTENT_ARCHETYPE_META.schedule_dial.agentRoleZh).toBe("早报小帮手");
    expect(INTENT_ARCHETYPE_META.milestone_board.agentRoleZh).toBe("写代码帮手");
  });
});

describe("v5.0 intent generative UI · human copy", () => {
  it("strips hex session ids and dot-file paths from the private evidence", () => {
    const text = humanizeIntentEvidenceZh(FIXTURES.schedule_dial.evidence_note);
    expect(text).not.toMatch(/233fa177/);
    expect(text).not.toMatch(/2026-12-10/);
    expect(text).not.toMatch(/\.codex|history\.jsonl/);
    expect(text).toContain("最近一次会话");
    expect(text).toContain("本机历史记录");
    expect(text.endsWith("。")).toBe(true);
    expect(
      humanizeIntentEvidenceZh("线程 0f3c9a2e-1b2c-4d5e-8f90-123456789abc 中提到 a1b2c3d4e5 的改动"),
    ).not.toMatch(/[0-9a-f]{8}/);
    expect(humanizeIntentEvidenceZh("   ")).toBe("");
  });

  it("formats relative time like the reference (刚刚 / N 分钟前 / N 小时前)", () => {
    const now = Date.parse("2026-12-10T08:00:00.000Z");
    expect(formatIntentRelativeTimeZh("2026-12-10T08:00:00.000Z", now)).toBe("刚刚");
    expect(formatIntentRelativeTimeZh("2026-12-10T07:48:00.000Z", now)).toBe("12 分钟前");
    expect(formatIntentRelativeTimeZh("2026-12-10T05:00:00.000Z", now)).toBe("3 小时前");
    expect(formatIntentRelativeTimeZh("2026-12-08T08:00:00.000Z", now)).toBe("2 天前");
    expect(formatIntentRelativeTimeZh("not-a-date", now)).toBe("刚刚");
  });

  it("resolves the status pill for pending / scheduled / completed intents", () => {
    expect(resolveIntentStatusPill(FIXTURES.site_health)).toEqual({
      labelZh: "还没定时间 · 建议 每天 21:00 盯一下",
      tone: "pending",
    });
    expect(
      resolveIntentStatusPill({ ...FIXTURES.schedule_dial, status: "scheduled", linked_schedule_id: "s1" }),
    ).toEqual({ labelZh: "已定好 工作日 08:15 替你盯着", tone: "scheduled" });
    expect(resolveIntentStatusPill(FIXTURES.site_health, "工作日 09:15").labelZh).toBe(
      "已定好 工作日 09:15 替你盯着",
    );
    expect(resolveIntentStatusPill({ ...FIXTURES.site_health, status: "completed" }).labelZh).toBe(
      "这件事办完啦",
    );
  });

  it("writes human private hooks and a single decisive action label", () => {
    expect(resolvePrivateHookZh(FIXTURES.milestone_board)).toBe("你上次忙到这儿还没收尾");
    expect(resolvePrivateHookZh(FIXTURES.site_health)).toBe(
      "这事不用每次自己惦记，定个点让助手替你盯",
    );
    expect(
      resolvePrivateHookZh(makeIntent({ intent_id: "l", kind: "latent", title: "想法" }), "conversation_sketch"),
    ).toBe("顺着你前两天的想法往下走一步");
    expect(resolvePrimaryActionLabelZh(FIXTURES.site_health)).toBe("定个时间 / 交办 →");
    expect(resolvePrimaryActionLabelZh({ ...FIXTURES.site_health, status: "scheduled" })).toBe(
      "改时间 / 交办 →",
    );
  });

  it("omits the private reason when evidence_note is empty (TaskPost rule)", () => {
    expect(buildIntentTaskPostModel(FIXTURES.conversation_sketch).privateReasonZh).toBe("");
    const model = buildIntentTaskPostModel(FIXTURES.milestone_board, {
      nowMs: Date.parse("2026-12-10T08:12:00.000Z"),
    });
    expect(model.privateReasonZh.length).toBeGreaterThan(0);
    expect(model.cliLabel).toBe("Claude Code");
    expect(model.monogram).toBe("C");
    expect(model.agentRoleZh).toBe("做产品帮手");
    expect(model.kindChipZh).toBe("手头在忙");
    expect(model.relativeTimeZh).toBe("12 分钟前");
  });
});

describe("v5.0 intent generative UI · per-archetype preview models", () => {
  it("schedule_dial offers preset times plus the recommended slot", () => {
    const preview = buildIntentPreviewModel(FIXTURES.schedule_dial);
    expect(preview.archetype).toBe("schedule_dial");
    if (preview.archetype !== "schedule_dial") return;
    expect(preview.presetTimes).toEqual(["07:30", "08:15", "09:30", "18:00", "21:00"]);
    expect(preview.defaultTime).toBe("08:15");
    expect(preview.defaultCadence).toBe("weekdays");
  });

  it("milestone_board derives a 3-step blueprint with the current checkpoint", () => {
    const preview = buildIntentPreviewModel(FIXTURES.milestone_board);
    if (preview.archetype !== "milestone_board") throw new Error("wrong archetype");
    expect(preview.steps).toHaveLength(3);
    expect(preview.steps.map((s) => s.state)).toEqual(["done", "current", "todo"]);
    expect(preview.currentLabelZh).toContain("完成任务帖组件");
    const finished = buildIntentPreviewModel({ ...FIXTURES.milestone_board, status: "completed" });
    if (finished.archetype !== "milestone_board") throw new Error("wrong archetype");
    expect(finished.allDone).toBe(true);
  });

  it("site_health extracts the domain and matching check items", () => {
    const preview = buildIntentPreviewModel(FIXTURES.site_health);
    if (preview.archetype !== "site_health") throw new Error("wrong archetype");
    expect(preview.targetLabel).toBe("botcamp.dev");
    expect(preview.checks.map((c) => c.labelZh)).toEqual(
      expect.arrayContaining(["HTTPS 证书有效期", "磁盘空间"]),
    );
    expect(preview.checks).toHaveLength(3);
    expect(preview.checks.every((c) => c.state === "pending")).toBe(true);
  });

  it("strategy_compare builds a dual-column decision card", () => {
    const preview = buildIntentPreviewModel(FIXTURES.strategy_compare);
    if (preview.archetype !== "strategy_compare") throw new Error("wrong archetype");
    expect(preview.options.map((o) => o.labelZh)).toEqual(["订阅制", "按量计费"]);
    expect(buildStrategyFocusPrompt(FIXTURES.strategy_compare, "订阅制")).toContain("「订阅制」");
  });

  it("conversation_sketch synthesizes the core question and the Agent's next move", () => {
    const preview = buildIntentPreviewModel(FIXTURES.conversation_sketch);
    if (preview.archetype !== "conversation_sketch") throw new Error("wrong archetype");
    expect(preview.questionZh).toMatch(/？$/);
    expect(preview.replyZh.startsWith("交给我：")).toBe(true);
    expect(preview.replyZh).not.toContain("请帮我");
    expect(buildMilestoneAdvancePrompt(FIXTURES.milestone_board, "对齐上下文")).toContain(
      "目前进度：对齐上下文",
    );
  });
});

// ─── Rendered card (SSR) ────────────────────────────────────────────────────

interface ServerRenderKit {
  readonly createElement: (type: unknown, props: Record<string, unknown>) => unknown;
  readonly renderToStaticMarkup: (element: unknown) => string;
  readonly IntentTaskPostCard: unknown;
}

async function loadRenderKit(): Promise<ServerRenderKit> {
  const requireFromWeb = createRequire(path.join(ROOT, "apps/web/package.json"));
  const react = requireFromWeb("react") as Pick<ServerRenderKit, "createElement">;
  const server = requireFromWeb("react-dom/server") as Pick<
    ServerRenderKit,
    "renderToStaticMarkup"
  >;
  const cardModulePath: string = CARD_PATH;
  const mod = (await import(cardModulePath)) as { IntentTaskPostCard: unknown };
  return {
    createElement: react.createElement,
    renderToStaticMarkup: server.renderToStaticMarkup,
    IntentTaskPostCard: mod.IntentTaskPostCard,
  };
}

function renderCard(kit: ServerRenderKit, intent: CliDiscoveredIntentView, extra: Record<string, unknown> = {}) {
  const noop = () => undefined;
  return kit.renderToStaticMarkup(
    kit.createElement(kit.IntentTaskPostCard, {
      intent,
      onScheduleIntent: noop,
      onDelegateToCli: noop,
      onUpdateStatus: noop,
      ...extra,
    }),
  );
}

describe("v5.0 IntentTaskPostCard · 4-layer render", () => {
  it("renders every layer with a distinct Generative UI canvas per archetype", async () => {
    const kit = await loadRenderKit();
    const canvases = new Set<string>();
    for (const archetype of INTENT_VISUAL_ARCHETYPES) {
      const intent = FIXTURES[archetype];
      const html = renderCard(kit, intent);
      expect(html).toContain(`data-testid="intent-task-post-${intent.intent_id}"`);
      expect(html).toContain(`data-archetype="${archetype}"`);
      expect(html).toContain('class="tp-by"');
      expect(html).toContain('class="tp-avatar"');
      expect(html).toContain('class="tp-agent-tag"');
      expect(html).toContain('class="tp-time"');
      expect(html).toContain(intent.title.replace(/&/g, "&amp;"));
      expect(html).toContain("tp-state");
      expect(html).toContain("看看具体怎么办 ↗");
      expect(html).toContain(`tp-canvas--${archetype}`);
      expect(html).toContain(INTENT_ARCHETYPE_META[archetype].eyebrowZh);
      expect(html).toContain(`data-testid="cli-intent-schedule-btn-${intent.intent_id}"`);
      expect(html).not.toMatch(/233fa177/);
      const match = html.match(/tp-canvas--([a-z_]+)/);
      if (match?.[1]) canvases.add(match[1]);
    }
    expect(canvases.size).toBe(5);
  });

  it("renders archetype-specific interactive controls", async () => {
    const kit = await loadRenderKit();
    const dial = renderCard(kit, FIXTURES.schedule_dial);
    expect(dial).toContain("就按这个点盯一下");
    expect(dial).toContain('type="time"');
    for (const time of ["0730", "0930", "1800", "2100"]) {
      expect(dial).toContain(`intent-dial-time-${time}-intent_morning_brief`);
    }
    expect(dial).toContain("工作日");

    const milestone = renderCard(kit, FIXTURES.milestone_board);
    expect(milestone).toContain("顺手推进下一步");
    expect(milestone).toContain("milestone-step current");

    const health = renderCard(kit, FIXTURES.site_health);
    expect(health).toContain('role="switch"');
    expect(health).toContain("botcamp.dev");
    expect(health).toContain("每天 21:00 帮我瞅一眼");

    const strategy = renderCard(kit, FIXTURES.strategy_compare);
    expect(strategy).toContain("订阅制");
    expect(strategy).toContain("按量计费");
    expect(strategy).toContain("strategy-option");

    const sketch = renderCard(kit, FIXTURES.conversation_sketch);
    expect(sketch).toContain("sketch-line reply");
    expect(sketch).toContain("顺手交给 Antigravity 去办");
  });

  it("shows the warm private strip only when evidence exists", async () => {
    const kit = await loadRenderKit();
    const withEvidence = renderCard(kit, FIXTURES.schedule_dial);
    expect(withEvidence).toContain('class="tp-private"');
    expect(withEvidence).toContain("仅自己可见 · 为什么记下这条");
    expect(withEvidence).toContain("这事不用每次自己惦记，定个点让助手替你盯");
    expect(withEvidence).toContain("定个时间 / 交办 →");

    const noEvidence = renderCard(kit, FIXTURES.conversation_sketch);
    expect(noEvidence).not.toContain('class="tp-private"');
    // The schedule trigger is still reachable from the copy column.
    expect(noEvidence).toContain(
      'data-testid="cli-intent-schedule-btn-intent_first_hello"',
    );
  });

  it("reflects scheduled / completed status and compact / busy props", async () => {
    const kit = await loadRenderKit();
    const scheduled = renderCard(kit, {
      ...FIXTURES.schedule_dial,
      status: "scheduled",
      linked_schedule_id: "sched_1",
    });
    expect(scheduled).toContain("已定好 工作日 08:15 替你盯着");
    expect(scheduled).toContain("is-scheduled");

    const done = renderCard(kit, { ...FIXTURES.milestone_board, status: "completed" });
    expect(done).toContain("is-muted");
    expect(done).toContain("这件事办完啦");

    const compact = renderCard(kit, FIXTURES.site_health, { compact: true, busy: true });
    expect(compact).toContain("tp-intent--compact");
    expect(compact).toMatch(/data-testid="cli-intent-schedule-btn-intent_site_health"[^>]*disabled=""/);
  });
});

// ─── Source & clean-room guards ─────────────────────────────────────────────

describe("v5.0 IntentTaskPostCard · source contract & clean-room", () => {
  const cardSource = fs.readFileSync(CARD_PATH, "utf8");
  const genSource = fs.readFileSync(GEN_UI_PATH, "utf8");
  const cssSource = fs.readFileSync(CSS_PATH, "utf8");

  it("keeps the exported IntentTaskPostCardProps signature", () => {
    expect(cardSource).toContain("export interface IntentTaskPostCardProps");
    for (const prop of [
      "readonly intent: CliDiscoveredIntentView;",
      "readonly compact?: boolean | undefined;",
      "readonly busy?: boolean | undefined;",
      "readonly onScheduleIntent: (",
      "readonly onDelegateToCli: (",
      "readonly onUpdateStatus: (",
    ]) {
      expect(cardSource).toContain(prop);
    }
    expect(cardSource).toContain("export function IntentTaskPostCard(");
  });

  it("exposes the everyday delegation dialog with user-decided reminder time and zero cringe jargon", () => {
    expect(cardSource).toContain("交给 {model.cliLabel} 办");
    expect(cardSource).toContain("几点替你盯着（时间你说了算）");
    expect(cardSource).toContain("定好时间，到点替我盯 →");
    expect(cardSource).toContain("或者现在就让 {model.cliLabel} 去办");
    expect(cardSource).toContain("现在就去办 →");
    expect(cardSource).toContain("✓ 这事办完了");
    expect(cardSource).toContain("擦掉这张记事贴");
    expect(cardSource).toContain("放回小本本");
    expect(cardSource).toContain("tp-receipt");
    expect(cardSource).toContain("tp-dialog");
    expect(cardSource).toContain("onScheduleIntent(intent, payload)");
    expect(cardSource).toContain("onDelegateToCli(intent, trimmed)");
    expect(cardSource).toContain("onUpdateStatus(intent, next)");
    for (const cringe of ["私人委托", "脉冲", "巡检", "推演", "交付蓝图"]) {
      expect(cardSource).not.toContain(cringe);
      expect(genSource).not.toContain(cringe);
    }
  });

  it("ships light + dark styles, container collapse and five canvases", () => {
    expect(cssSource).toContain("@container (max-width: 680px)");
    expect(cssSource).toContain("minmax(0, 0.82fr) minmax(0, 1.18fr)");
    expect(cssSource).toContain("#fbfaf7");
    expect(cssSource).toContain("#25232a");
    expect(cssSource).toContain('[data-theme="dark"] .tp-intent');
    expect(cssSource).toContain('[data-theme="night"] .tp-intent');
    expect(cssSource).toContain("radial-gradient");
    for (const archetype of INTENT_VISUAL_ARCHETYPES) {
      if (archetype === "conversation_sketch") continue;
      expect(cssSource).toContain(`.tp-canvas--${archetype}`);
    }
    for (const color of ["#ff9587", "#d7ead9", "#f6e2bc", "#d7e6fb", "#e8dff7"]) {
      expect(cssSource).toContain(color);
    }
    expect(fs.readFileSync(MAIN_PATH, "utf8")).toContain(
      'import "./styles/task-post-intent.css";',
    );
  });

  it("uses no localStorage, literal URL schemes or non-null assertions", () => {
    for (const source of [cardSource, genSource, cssSource]) {
      expect(source).not.toMatch(/localStorage/);
      expect(source).not.toMatch(/https?:/);
    }
    for (const source of [cardSource, genSource]) {
      expect(source).not.toMatch(/[\w\])]!(?!=)/);
    }
  });
});
