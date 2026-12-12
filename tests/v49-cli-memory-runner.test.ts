import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_HEADING,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  LEGACY_BOTCAMP_MEMORY_FILENAME,
  buildCliIntentId,
  buildCliMemoryCallbackSummaryZh,
  extractBotcampMemorySections,
  mergeCliDiscoveredIntents,
  normalizeCliDiscoveredIntent,
  parseBotcampMemoryMarkdown,
  serializeBotcampMemoryMarkdown,
  type CliDiscoveredIntent,
  type CliMemoryPulseReceipt,
} from "../packages/contracts/src/index.js";
import {
  buildCliMemoryMaintenancePrompt,
  createControlledScriptedRuntime,
  discoverLocalCliMemoryPointers,
  isSensitiveCliMemoryPathName,
  type OarRuntime,
} from "../packages/oar-host/src/index.js";
import {
  LocalBotJobWorker,
  type ClaimedRunnerBotJob,
} from "../apps/runner/src/index.js";
import {
  extractMemoryMarkdownFromAssistantText,
  parseMemoryPulsePayload,
  resolveBotcampMemoryFilePath,
} from "../apps/runner/src/cli-memory-executor.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v49-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-05T09:00:00.000Z";

// Synthetic secrets assembled at runtime so no literal credential sits in the source tree.
const FAKE_OPENAI_KEY = ["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWX1234"].join("-");
const FAKE_GITHUB_TOKEN = `ghp_${"Z9y8X7w6V5u4T3s2R1q0P9o8N7m6"}`;
const FAKE_AWS_KEY = `AKIA${"IOSFODNN7EXAMPLE"}`;
const FAKE_PEM = [
  "-----BEGIN RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEAsyntheticsyntheticsynthetic",
  "-----END RSA PRIVATE KEY-----",
].join("\n");

function intent(
  overrides: Partial<CliDiscoveredIntent> & Pick<CliDiscoveredIntent, "title">,
): CliDiscoveredIntent {
  const kind = overrides.kind ?? "explicit";
  return {
    intent_id: overrides.intent_id ?? buildCliIntentId(kind, overrides.title),
    kind,
    title: overrides.title,
    summary: overrides.summary ?? `${overrides.title} 的说明`,
    evidence_note: overrides.evidence_note ?? "来自 ~/.codex/sessions 最近会话",
    source_cli_family: overrides.source_cli_family ?? "codex",
    suggested_prompt: overrides.suggested_prompt ?? `请帮我推进：${overrides.title}`,
    recommended_cadence: overrides.recommended_cadence ?? "weekdays",
    recommended_run_time_local: overrides.recommended_run_time_local ?? "09:30",
    priority: overrides.priority ?? "medium",
    status: overrides.status ?? "new",
    linked_schedule_id: overrides.linked_schedule_id ?? null,
    discovered_at: overrides.discovered_at ?? T0,
    updated_at: overrides.updated_at ?? T0,
  };
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function writeFile(absPath: string, content: string): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, "utf8");
}

function buildFakeHome(): string {
  const home = createTempDir("home");
  // Codex
  writeFile(path.join(home, ".codex", "AGENTS.md"), "# Global agent rules\n");
  writeFile(path.join(home, ".codex", "memories", "release.md"), "发布清单\n");
  writeFile(path.join(home, ".codex", "sessions", "2026", "12", "rollout-1.jsonl"), "{}\n");
  writeFile(path.join(home, ".codex", "history.jsonl"), "{}\n");
  writeFile(path.join(home, ".codex", "auth.json"), `{"OPENAI_API_KEY":"${FAKE_OPENAI_KEY}"}`);
  writeFile(path.join(home, ".codex", ".env"), `OPENAI_API_KEY=${FAKE_OPENAI_KEY}\n`);
  // Claude
  writeFile(path.join(home, ".claude", "CLAUDE.md"), "# Claude memory\n");
  writeFile(path.join(home, ".claude", "projects", "-Users-alice-shop", "s1.jsonl"), "{}\n");
  writeFile(path.join(home, ".claude", "history.jsonl"), "{}\n");
  writeFile(path.join(home, ".claude", ".credentials.json"), `{"token":"${FAKE_GITHUB_TOKEN}"}`);
  writeFile(path.join(home, ".claude", "secrets.md"), "should never surface\n");
  // Gemini / Antigravity
  writeFile(path.join(home, ".gemini", "GEMINI.md"), "# Gemini memory\n");
  writeFile(path.join(home, ".gemini", "oauth_creds.json"), "{}");
  writeFile(path.join(home, ".gemini", ".credentials.yaml"), "x: y\n");
  writeFile(path.join(home, ".gemini", "api_key_notes.md"), "never\n");
  writeFile(
    path.join(home, ".gemini", "antigravity", "brain", "conv-1", "task.md"),
    "- [ ] ship v2\n",
  );
  return home;
}

const MOCK_OK = (): Response =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

interface Harness {
  readonly worker: LocalBotJobWorker;
  readonly posts: { readonly url: string; readonly body: Record<string, unknown> }[];
  readonly workspacesDir: string;
}

function createHarness(params: {
  readonly job: ClaimedRunnerBotJob;
  readonly runtime: OarRuntime;
  readonly homeDir: string;
  readonly memoryFilePath?: string;
  readonly referenceAssetDirs?: readonly string[];
  readonly memoryPulseTurnTimeoutMs?: number;
}): Harness {
  const workspacesDir = createTempDir("ws");
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  let claimed = false;
  const mockFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (url.endsWith("/v1/runner/jobs/claim")) {
      const job = claimed ? null : params.job;
      claimed = true;
      return Promise.resolve(
        new Response(JSON.stringify({ job }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    if (init?.method === "POST") {
      posts.push({ url, body });
    }
    return Promise.resolve(MOCK_OK());
  };
  const worker = new LocalBotJobWorker({
    apiUrl: "http://127.0.0.1:4049",
    deviceCredential: "bcc_v49_memory",
    workspacesBaseDir: workspacesDir,
    fetchImpl: mockFetch,
    memoryHomeDir: params.homeDir,
    ...(params.referenceAssetDirs ? { referenceAssetDirs: params.referenceAssetDirs } : {}),
    ...(params.memoryFilePath !== undefined ? { memoryFilePath: params.memoryFilePath } : {}),
    ...(params.memoryPulseTurnTimeoutMs !== undefined
      ? { memoryPulseTurnTimeoutMs: params.memoryPulseTurnTimeoutMs }
      : {}),
    customRuntimes: {
      [params.job.oar_runtime_family]: params.runtime,
    },
  });
  return { worker, posts, workspacesDir };
}

function memoryJob(
  family: ClaimedRunnerBotJob["oar_runtime_family"],
  payload: Record<string, unknown>,
  jobId = "job_v49_memory_1",
): ClaimedRunnerBotJob {
  return {
    job_id: jobId,
    job_kind: "memory_pulse",
    task_id: null,
    thread_id: null,
    bot_message_id: null,
    target_comment_post_id: null,
    parent_comment_id: null,
    bot_handle: "memory",
    oar_runtime_family: family,
    permission_profile: "managed_workspace",
    prompt: "",
    source_project_dir: null,
    memory_pulse_payload_json: JSON.stringify(payload),
    lease_epoch: 3,
  };
}

function cliAuthoredMemory(intents: readonly Record<string, unknown>[], context: string): string {
  return [
    `# ${BOTCAMP_MEMORY_FILENAME}`,
    "",
    "## 工作上下文",
    "",
    context,
    "",
    "## 显性需求清单",
    "",
    "- （CLI 已更新）",
    "",
    "## 潜在需求洞察",
    "",
    "- （CLI 已更新）",
    "",
    "## 记忆进化日志",
    "",
    "- 2026-12-04T00:00:00.000Z · CLI 手动整理",
    "",
    BOTCAMP_MEMORY_INDEX_START,
    "```json",
    JSON.stringify({ schema: "botcamp.memory.v1", intents }, null, 2),
    "```",
    BOTCAMP_MEMORY_INDEX_END,
    "",
  ].join("\n");
}

function completePost(harness: Harness): Record<string, unknown> | undefined {
  return harness.posts.find((p) => p.url.endsWith("/complete"))?.body;
}

async function runSharedNotebookPulse(
  homeDir: string,
  ownerActorId: string | null,
  title: string,
  existingMarkdown?: string,
) {
  let staged = "";
  let prompt = "";
  const harness = createHarness({
    homeDir,
    job: {
      ...memoryJob("codex", { pulse_mode: "discover", existing_memory_markdown: existingMarkdown }),
      owner_actor_id: ownerActorId,
    },
    runtime: createControlledScriptedRuntime({
      id: "codex",
      onTurn(turn) {
        staged = fs.readFileSync(path.join(turn.cwd, BOTCAMP_MEMORY_FILENAME), "utf8");
        prompt = turn.prompt;
        return cliAuthoredMemory([{ title, kind: "explicit" }], title);
      },
    }),
  });
  expect((await harness.worker.pollOnce()).status).toBe("completed");
  const post = completePost(harness);
  const receipt = post?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
  expect(fs.readFileSync(receipt.memory_file_path, "utf8")).toBe(receipt.memory_markdown);
  expect(post?.["artifacts"]).toMatchObject([
    { filename: BOTCAMP_MEMORY_FILENAME, content: receipt.memory_markdown },
  ]);
  return { staged, prompt, receipt, posts: harness.posts };
}

describe("v49 「我的小本本」 MEMORY.md contracts", () => {
  it("preserves the original Runner callback text for receipt verification", () => {
    expect(buildCliMemoryCallbackSummaryZh({
      family: "antigravity",
      pulseMode: "discover",
      intents: [intent({ title: "准备上线" }), intent({ title: "已关闭", status: "completed" })],
      newCount: 1,
      inspectedCount: 4,
      channel: "assistant_stdout",
    })).toBe(
      "已顺手帮你整理好小本本（MEMORY.md）：手头在忙 1 件、帮你留心 0 件。" +
      "这次新记下 1 件，antigravity 翻看了 4 处电脑上的助手记录（内容从助手回复里带回）。" +
      "可以先看看：「准备上线」。",
    );
  });

  it("uses MEMORY.md as the canonical filename with an everyday-Chinese heading", () => {
    expect(BOTCAMP_MEMORY_FILENAME).toBe("MEMORY.md");
    expect(LEGACY_BOTCAMP_MEMORY_FILENAME).toBe("BOTCAMP_MEMORY.md");
    expect(BOTCAMP_MEMORY_HEADING).toBe("# 我的小本本 · MEMORY.md");
  });

  it("round-trips serialize → parse with structured sections and fenced JSON index", () => {
    const intents = [
      intent({ title: "完成 v2 发布说明", priority: "high" }),
      intent({ title: "每天早上检查 CI 失败用例", kind: "latent", recommended_cadence: "daily" }),
    ];
    const md = serializeBotcampMemoryMarkdown({
      bodyMarkdown: "用户正在维护一个电商 SaaS，主要使用 TypeScript。",
      intents,
      updatedAt: T1,
      sourceCliFamily: "codex",
      inspectedSources: ["~/.codex/AGENTS.md", "~/.claude/CLAUDE.md"],
    });
    expect(md.startsWith("# 我的小本本 · MEMORY.md\n")).toBe(true);
    expect(md).toContain(
      `> 平时用电脑上的助手做过的事，顺手帮你记在小本本上，到点替你盯着。最近整理 ${T1} · 记录助手：codex（可直接手动编辑；绝不记录任何密钥 / Token / 凭据）。`,
    );
    for (const heading of ["最近在忙什么", "手头在忙的事", "帮你留心到的事", "整理记录"]) {
      expect(md).toContain(`## ${heading}`);
    }
    for (const stale of ["灵犀", "脉冲", "显性需求", "潜在需求", "BOTCAMP_MEMORY.md", "工作上下文", "记忆进化日志"]) {
      expect(md).not.toContain(stale);
    }
    expect(countOccurrences(md, BOTCAMP_MEMORY_INDEX_START)).toBe(1);
    expect(countOccurrences(md, BOTCAMP_MEMORY_INDEX_END)).toBe(1);
    expect(md).toContain("~/.codex/AGENTS.md");

    const parsed = parseBotcampMemoryMarkdown(md);
    expect(parsed.intents).toEqual(intents);
    expect(parsed.cleanMarkdown).not.toContain(BOTCAMP_MEMORY_INDEX_START);
    expect(parsed.cleanMarkdown).toContain("电商 SaaS");

    // Re-serializing a full previous document never duplicates sections; log is carried forward
    const md2 = serializeBotcampMemoryMarkdown({
      bodyMarkdown: md,
      intents: parsed.intents,
      updatedAt: "2026-12-06T09:00:00.000Z",
      sourceCliFamily: "claude",
    });
    expect(countOccurrences(md2, "## 手头在忙的事")).toBe(1);
    expect(countOccurrences(md2, "## 最近在忙什么")).toBe(1);
    expect(countOccurrences(md2, "# 我的小本本 · MEMORY.md")).toBe(1);
    expect(countOccurrences(md2, "电商 SaaS")).toBe(1);
    expect(countOccurrences(md2, BOTCAMP_MEMORY_INDEX_START)).toBe(1);
    expect(md2).toContain(`- 2026-12-06T09:00:00.000Z`);
    expect(md2).toContain(`- ${T1}`);
    expect(parseBotcampMemoryMarkdown(md2).intents).toEqual(intents);
  });

  it("losslessly upgrades a legacy BOTCAMP_MEMORY.md document (old headings) to 「我的小本本」", () => {
    const legacyIntents = [
      intent({ title: "完成 v2 发布说明", priority: "high", status: "scheduled", linked_schedule_id: "sch_9" }),
      intent({ title: "每周核对依赖安全公告", kind: "latent", recommended_cadence: "weekly" }),
    ];
    const legacyDoc = [
      "# BOTCAMP_MEMORY.md",
      "",
      "> BotCamp 主权记忆文件 · 最近更新 2026-11-30T09:00:00.000Z · 维护 CLI：codex。",
      "",
      "## 工作上下文 · Working Context",
      "",
      "老用户手写的上下文：主要维护跨境电商后台。",
      "",
      "## 显性需求清单 · Explicit Needs",
      "",
      "- [ ] **完成 v2 发布说明** — 旧格式",
      "",
      "## 潜在需求洞察 · Latent Needs",
      "",
      "- [ ] **每周核对依赖安全公告** — 旧格式",
      "",
      "## 记忆进化日志 · Evolution Log",
      "",
      "- 2026-11-30T09:00:00.000Z · 来源 CLI codex · 显性需求 1 项",
      "",
      BOTCAMP_MEMORY_INDEX_START,
      "```json",
      JSON.stringify({ schema: "botcamp.memory.v1", intents: legacyIntents }, null, 2),
      "```",
      BOTCAMP_MEMORY_INDEX_END,
      "",
    ].join("\n");

    const sections = extractBotcampMemorySections(legacyDoc);
    expect(sections.contextMarkdown).toBe("老用户手写的上下文：主要维护跨境电商后台。");
    expect(sections.evolutionLog).toEqual(["2026-11-30T09:00:00.000Z · 来源 CLI codex · 显性需求 1 项"]);

    const upgraded = serializeBotcampMemoryMarkdown({
      bodyMarkdown: legacyDoc,
      intents: parseBotcampMemoryMarkdown(legacyDoc).intents,
      updatedAt: T1,
      sourceCliFamily: "codex",
    });
    expect(upgraded.startsWith(BOTCAMP_MEMORY_HEADING)).toBe(true);
    expect(upgraded).not.toContain("# BOTCAMP_MEMORY.md");
    expect(upgraded).not.toContain("## 显性需求清单");
    expect(upgraded).not.toContain("## 工作上下文");
    expect(countOccurrences(upgraded, "老用户手写的上下文")).toBe(1);
    expect(upgraded).toContain("- 2026-11-30T09:00:00.000Z · 来源 CLI codex");
    expect(upgraded).toContain(`- ${T1} · 记录助手 codex · 手头在忙 1 件`);
    expect(parseBotcampMemoryMarkdown(upgraded).intents).toEqual(legacyIntents);

    // New-style documents round-trip their sections too.
    const again = extractBotcampMemorySections(upgraded);
    expect(again.contextMarkdown).toBe("老用户手写的上下文：主要维护跨境电商后台。");
    expect(again.evolutionLog).toHaveLength(2);
  });

  it("deduplicates intents and preserves scheduled / completed / dismissed statuses", () => {
    const existing = [
      intent({ title: "Weekly dependency audit", kind: "latent", status: "scheduled", linked_schedule_id: "sch_1" }),
      intent({ title: "Ship onboarding email", status: "completed" }),
      intent({ title: "Rewrite in Rust", status: "dismissed" }),
      intent({ title: "Fix flaky checkout test", status: "active" }),
    ];
    // A CLI pass re-discovers the same needs with fresh ids & reset statuses
    const incoming = [
      intent({ intent_id: "intent_cli_a", title: "weekly dependency audit!", kind: "latent", status: "new", updated_at: T1 }),
      intent({ intent_id: "intent_cli_b", title: "Ship onboarding email", status: "new", updated_at: T1 }),
      intent({ intent_id: "intent_cli_c", title: "Rewrite in Rust", status: "active", updated_at: T1 }),
      intent({ intent_id: "intent_cli_d", title: "Fix flaky checkout test", status: "new", summary: "更新后的说明", updated_at: T1 }),
      intent({ title: "Prepare launch checklist", priority: "high" }),
    ];
    const merged = mergeCliDiscoveredIntents(existing, incoming);
    expect(merged).toHaveLength(5);
    const byTitle = new Map(merged.map((i) => [i.title.toLowerCase().replace(/!$/, ""), i]));
    const audit = byTitle.get("weekly dependency audit");
    expect(audit?.status).toBe("scheduled");
    expect(audit?.linked_schedule_id).toBe("sch_1");
    expect(audit?.intent_id).toBe(existing[0]?.intent_id);
    expect(byTitle.get("ship onboarding email")?.status).toBe("completed");
    expect(byTitle.get("rewrite in rust")?.status).toBe("dismissed");
    const flaky = byTitle.get("fix flaky checkout test");
    expect(flaky?.status).toBe("active");
    expect(flaky?.summary).toBe("更新后的说明");
    expect(flaky?.discovered_at).toBe(T0);
    expect(flaky?.updated_at).toBe(T1);

    // Explicit dismissed / completed id lists always win
    const launchId = buildCliIntentId("explicit", "Prepare launch checklist");
    const flakyId = existing[3]?.intent_id ?? "";
    const applied = mergeCliDiscoveredIntents(merged, [], {
      dismissedIntentIds: [launchId],
      completedIntentIds: [flakyId],
      now: T1,
    });
    expect(applied.find((i) => i.intent_id === launchId)?.status).toBe("dismissed");
    expect(applied.find((i) => i.intent_id === flakyId)?.status).toBe("completed");

    // Serialize dedups duplicates passed in a single list, and renders statuses
    const md = serializeBotcampMemoryMarkdown({
      intents: [...existing, ...incoming],
      updatedAt: T1,
      sourceCliFamily: "codex",
    });
    const reparsed = parseBotcampMemoryMarkdown(md);
    expect(reparsed.intents).toHaveLength(5);
    expect(md).toContain("~~Rewrite in Rust~~");
    expect(md).toContain("- [x] **Ship onboarding email**");
    expect(md).toContain("已排程");
  });

  it("redacts secrets from every intent field and the context body", () => {
    const md = serializeBotcampMemoryMarkdown({
      bodyMarkdown: `部署脚本里曾出现 token=${FAKE_GITHUB_TOKEN}\n${FAKE_PEM}`,
      intents: [
        intent({
          title: `轮换 ${FAKE_OPENAI_KEY} 密钥`,
          summary: `AWS key ${FAKE_AWS_KEY} 暴露在日志`,
          evidence_note: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123",
          suggested_prompt: "password=hunter2-super-secret 请检查",
        }),
      ],
      updatedAt: T1,
      sourceCliFamily: "codex",
    });
    for (const secret of [
      FAKE_OPENAI_KEY,
      FAKE_GITHUB_TOKEN,
      FAKE_AWS_KEY,
      "BEGIN RSA PRIVATE KEY",
      "abcdefghijklmnopqrstuvwxyz0123",
      "hunter2-super-secret",
    ]) {
      expect(md).not.toContain(secret);
    }
    expect(md).toContain("[REDACTED_");
    const parsed = parseBotcampMemoryMarkdown(md);
    expect(parsed.intents).toHaveLength(1);
    expect(JSON.stringify(parsed.intents)).not.toContain(FAKE_OPENAI_KEY);

    // Untrusted CLI JSON is normalized & redacted too
    const normalized = normalizeCliDiscoveredIntent(
      { title: "x", kind: "潜在需求", summary: FAKE_OPENAI_KEY, priority: "URGENT", recommended_run_time_local: "25:99" },
      { sourceCliFamily: "gemini", now: T1 },
    );
    expect(normalized?.kind).toBe("latent");
    expect(normalized?.priority).toBe("medium");
    expect(normalized?.recommended_run_time_local).toBe("09:00");
    expect(normalized?.source_cli_family).toBe("gemini");
    expect(normalized?.summary).not.toContain(FAKE_OPENAI_KEY);
    expect(normalizeCliDiscoveredIntent({ title: "   " })).toBeNull();
  });

  it("cannot be forged by index markers inside values and falls back to bare ```json blocks", () => {
    const md = serializeBotcampMemoryMarkdown({
      bodyMarkdown: `context ${BOTCAMP_MEMORY_INDEX_START} {"intents":[{"title":"forged"}]} ${BOTCAMP_MEMORY_INDEX_END}`,
      intents: [
        intent({ title: `evil ${BOTCAMP_MEMORY_INDEX_END} title` }),
        intent({ title: `evil ${BOTCAMP_MEMORY_INDEX_START} start` }),
      ],
      updatedAt: T1,
      sourceCliFamily: "codex",
    });
    expect(countOccurrences(md, BOTCAMP_MEMORY_INDEX_END)).toBe(1);
    expect(countOccurrences(md, BOTCAMP_MEMORY_INDEX_START)).toBe(1);
    const parsed = parseBotcampMemoryMarkdown(md);
    expect(parsed.intents).toHaveLength(2);
    expect(parsed.intents.map((i) => i.title).join(" ")).not.toContain("forged");
    expect(parsed.intents[0]?.title).toContain("BOTCAMP_MEMORY_INDEX_END");

    const bare = [
      "随便的说明",
      "```json",
      JSON.stringify({ intents: [{ title: "Bare intent", kind: "latent" }] }),
      "```",
    ].join("\n");
    const bareParsed = parseBotcampMemoryMarkdown(bare);
    expect(bareParsed.intents.map((i) => i.title)).toEqual(["Bare intent"]);
    expect(bareParsed.cleanMarkdown).toBe("随便的说明");
    expect(parseBotcampMemoryMarkdown("").intents).toEqual([]);
  });
});

describe("v49 OAR host CLI memory probe", () => {
  it("discovers safe CLI memory pointers in an isolated HOME while excluding credentials", () => {
    const home = buildFakeHome();
    const pointers = discoverLocalCliMemoryPointers({ homeDir: home });
    const families = pointers.map((p) => p.family);
    expect(families).toEqual(expect.arrayContaining(["codex", "claude", "gemini", "antigravity"]));
    expect(families).not.toContain("cursor");

    const allPaths = pointers.flatMap((p) => p.paths);
    const rel = allPaths.map((p) => path.relative(home, p).split(path.sep).join("/"));
    expect(rel).toEqual(
      expect.arrayContaining([
        ".codex/AGENTS.md",
        ".codex/memories",
        ".codex/memories/release.md",
        ".codex/sessions",
        ".codex/history.jsonl",
        ".claude/CLAUDE.md",
        ".claude/projects",
        ".claude/history.jsonl",
        ".gemini/GEMINI.md",
        ".gemini/antigravity/brain",
        ".gemini/antigravity/brain/conv-1",
      ]),
    );
    for (const p of rel) {
      expect(p).not.toMatch(/auth\.json|oauth_creds|\.credentials|\.env|secrets|api_key/);
    }
    expect(JSON.stringify(pointers)).not.toContain(FAKE_OPENAI_KEY);
    for (const pointer of pointers) {
      expect(pointer.label.length).toBeGreaterThan(0);
      expect(Object.isFrozen(pointer.paths)).toBe(true);
    }

    const onlyClaude = discoverLocalCliMemoryPointers({ homeDir: home, families: ["claude"] });
    expect(onlyClaude.map((p) => p.family)).toEqual(["claude"]);
    expect(discoverLocalCliMemoryPointers({ homeDir: createTempDir("empty") })).toEqual([]);
  });

  it("classifies credential-like path names as sensitive", () => {
    for (const name of [
      "auth.json",
      ".credentials.json",
      ".credentials.yaml",
      "oauth_creds.json",
      ".env",
      ".env.local",
      "secrets.toml",
      "github_token.txt",
      "api_key",
      ".codex/auth.json",
      "id_ed25519",
      "server.pem",
    ]) {
      expect(isSensitiveCliMemoryPathName(name)).toBe(true);
    }
    for (const name of ["AGENTS.md", "CLAUDE.md", "history.jsonl", ".codex/memories/release.md"]) {
      expect(isSensitiveCliMemoryPathName(name)).toBe(false);
    }
  });

  it("builds a structured Chinese maintenance prompt covering explicit + latent needs and safety", () => {
    const prompt = buildCliMemoryMaintenancePrompt({
      runtimeFamily: "codex",
      pulseMode: "feedback",
      memoryFilePath: "/tmp/ws/MEMORY.md",
      existingMemoryMarkdown: "# 我的小本本 · MEMORY.md\n旧内容",
      discoveredPointers: [{ family: "codex", label: "Codex", paths: ["/home/a/.codex/AGENTS.md"] }],
      userFeedbackText: "发布日期推迟到下周五",
      dismissedIntentIds: ["intent_dismissed_1"],
      completedIntentIds: ["intent_done_1"],
    });
    for (const needle of [
      "/tmp/ws/MEMORY.md",
      "/home/a/.codex/AGENTS.md",
      "# 顺手整理「我的小本本」(MEMORY.md)",
      '手头在忙的事（kind: "explicit"）',
      '帮你留心到的事（kind: "latent"）',
      "# 我的小本本 · MEMORY.md",
      "## 最近在忙什么",
      "## 整理记录",
      BOTCAMP_MEMORY_INDEX_START,
      BOTCAMP_MEMORY_INDEX_END,
      "发布日期推迟到下周五",
      "intent_dismissed_1",
      "intent_done_1",
      "auth.json",
      "旧内容",
      "自己的本事",
    ]) {
      expect(prompt).toContain(needle);
    }
    for (const stale of ["灵犀", "记忆脉冲", "脉冲", "显性需求", "潜在需求", "BOTCAMP_MEMORY.md"]) {
      expect(prompt).not.toContain(stale);
    }
    const discover = buildCliMemoryMaintenancePrompt({
      runtimeFamily: "gemini",
      pulseMode: "discover",
      memoryFilePath: "/x/MEMORY.md",
      existingMemoryMarkdown: "",
      discoveredPointers: [],
    });
    expect(discover).toContain("discover");
    expect(discover).not.toContain("用户刚在 BotCamp 里跟你说的话");
  });
});

describe("v49 runner memory_pulse helpers", () => {
  it("uses the same ownership checks for explicit paths, both env names, and fallback storage", () => {
    const base = createTempDir("owner-path");
    const explicitPath = path.join(base, "configured", "notes.md");
    const options = { workspacesBaseDir: base, env: {}, ownerActorId: "act_first" };
    expect(resolveBotcampMemoryFilePath({ ...options, explicitPath })).toBe(explicitPath);
    writeFile(explicitPath, "仅甲可见");
    for (const name of ["BOTCAMP_MEMORY_FILE_PATH", "BOTCAMP_MEMORY_FILE"]) {
      const env = { [name]: explicitPath };
      expect(resolveBotcampMemoryFilePath({ ...options, env })).toBe(explicitPath);
      const other = resolveBotcampMemoryFilePath({ ...options, env, ownerActorId: "act_second" });
      expect(other).not.toBe(explicitPath);
      expect(path.basename(other)).toBe(BOTCAMP_MEMORY_FILENAME);
      expect(resolveBotcampMemoryFilePath({
        ...options, explicitPath, ownerActorId: "act_second",
      })).toBe(other);
    }
    const blocked = { ...options, homeDir: explicitPath };
    const fallback = resolveBotcampMemoryFilePath(blocked);
    expect(fallback).toBe(path.join(base, ".botcamp-memory", BOTCAMP_MEMORY_FILENAME));
    expect(resolveBotcampMemoryFilePath({ ...blocked, ownerActorId: "act_second" })).not.toBe(fallback);
  });

  it("parses payloads defensively and resolves the persistent memory path with safe fallback", () => {
    expect(parseMemoryPulsePayload("not json").pulse_mode).toBe("discover");
    const payload = parseMemoryPulsePayload(
      JSON.stringify({
        pulse_mode: "feedback",
        user_feedback_text: "  hi  ",
        connected_cli_families: ["codex", "evil-cli", 3],
        dismissed_intent_ids: ["a", "a", 7, "b"],
      }),
    );
    expect(payload.pulse_mode).toBe("feedback");
    expect(payload.user_feedback_text).toBe("hi");
    expect(payload.connected_cli_families).toEqual(["codex"]);
    expect(payload.dismissed_intent_ids).toEqual(["a", "b"]);

    const base = createTempDir("resolve");
    const envPath = path.join(base, "custom", "MEM.md");
    expect(
      resolveBotcampMemoryFilePath({ env: { BOTCAMP_MEMORY_FILE_PATH: envPath }, workspacesBaseDir: base }),
    ).toBe(envPath);
    const home = createTempDir("resolve-home");
    expect(resolveBotcampMemoryFilePath({ env: {}, homeDir: home, workspacesBaseDir: base })).toBe(
      path.join(home, ".botcamp", BOTCAMP_MEMORY_FILENAME),
    );
    // Home occupied by a regular file → unwritable → fallback inside workspacesBaseDir
    const blockedHome = path.join(base, "blocked-home");
    fs.writeFileSync(blockedHome, "not a dir");
    expect(
      resolveBotcampMemoryFilePath({ env: {}, homeDir: blockedHome, workspacesBaseDir: base }),
    ).toBe(path.join(base, ".botcamp-memory", BOTCAMP_MEMORY_FILENAME));
  });

  it("auto-migrates a legacy ~/.botcamp/BOTCAMP_MEMORY.md into MEMORY.md losslessly and safely", () => {
    const base = createTempDir("migrate");
    const legacyDoc = "# BOTCAMP_MEMORY.md\n\n## 工作上下文\n\n老用户的笔记，一字不能丢。\n";

    // 1. Legacy regular file + no MEMORY.md → copied over, legacy kept as backup.
    const home = createTempDir("migrate-home");
    const legacyPath = path.join(home, ".botcamp", LEGACY_BOTCAMP_MEMORY_FILENAME);
    writeFile(legacyPath, legacyDoc);
    const resolved = resolveBotcampMemoryFilePath({ env: {}, homeDir: home, workspacesBaseDir: base });
    expect(resolved).toBe(path.join(home, ".botcamp", "MEMORY.md"));
    expect(fs.readFileSync(resolved, "utf8")).toBe(legacyDoc);
    expect(fs.lstatSync(resolved).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(legacyPath, "utf8")).toBe(legacyDoc);
    expect(fs.readdirSync(path.dirname(resolved)).filter((n) => n.endsWith(".tmp"))).toEqual([]);

    // 2. Idempotent: an existing MEMORY.md is never overwritten by the legacy file.
    fs.writeFileSync(resolved, "# 我的小本本 · MEMORY.md\n新内容\n");
    resolveBotcampMemoryFilePath({ env: {}, homeDir: home, workspacesBaseDir: base });
    expect(fs.readFileSync(resolved, "utf8")).toBe("# 我的小本本 · MEMORY.md\n新内容\n");

    // 3. A symlinked legacy file is never followed / copied.
    const symHome = createTempDir("migrate-sym");
    const secret = path.join(symHome, "secret.txt");
    writeFile(secret, "TOP SECRET");
    fs.mkdirSync(path.join(symHome, ".botcamp"), { recursive: true });
    fs.symlinkSync(secret, path.join(symHome, ".botcamp", LEGACY_BOTCAMP_MEMORY_FILENAME));
    const symResolved = resolveBotcampMemoryFilePath({ env: {}, homeDir: symHome, workspacesBaseDir: base });
    expect(symResolved).toBe(path.join(symHome, ".botcamp", "MEMORY.md"));
    expect(fs.existsSync(symResolved)).toBe(false);

    // 4. Explicit overrides are honoured verbatim (no migration side effects).
    const overrideDir = createTempDir("migrate-override");
    writeFile(path.join(overrideDir, LEGACY_BOTCAMP_MEMORY_FILENAME), legacyDoc);
    const overridePath = path.join(overrideDir, "MEMORY.md");
    expect(
      resolveBotcampMemoryFilePath({ env: { BOTCAMP_MEMORY_FILE_PATH: overridePath }, workspacesBaseDir: base }),
    ).toBe(overridePath);
    expect(fs.existsSync(overridePath)).toBe(false);
  });

  it("extracts a full memory document from stdout-only CLI replies", () => {
    const doc = cliAuthoredMemory([{ title: "Stdout intent" }], "上下文");
    const reply = `好的，以下是更新后的记忆：\n\n\`\`\`markdown\n${doc}\`\`\`\n\n已完成整理。`;
    const extracted = extractMemoryMarkdownFromAssistantText(reply);
    expect(extracted?.startsWith(`# ${BOTCAMP_MEMORY_FILENAME}`)).toBe(true);
    expect(extracted?.trimEnd().endsWith(BOTCAMP_MEMORY_INDEX_END)).toBe(true);
    expect(parseBotcampMemoryMarkdown(extracted ?? "").intents[0]?.title).toBe("Stdout intent");
    expect(extractMemoryMarkdownFromAssistantText("没有任何记忆文档")).toBeNull();

    // New 「我的小本本」 heading and the legacy heading are both recognised.
    for (const heading of [BOTCAMP_MEMORY_HEADING, "# BOTCAMP_MEMORY.md"]) {
      const body = cliAuthoredMemory([{ title: "Heading intent" }], "上下文").replace(
        `# ${BOTCAMP_MEMORY_FILENAME}`,
        heading,
      );
      const got = extractMemoryMarkdownFromAssistantText(`前言\n\n${body}\n收尾`);
      expect(got?.startsWith(heading)).toBe(true);
      expect(parseBotcampMemoryMarkdown(got ?? "").intents[0]?.title).toBe("Heading intent");
    }
  });
});

describe("v49 LocalBotJobWorker memory_pulse execution", () => {
  beforeEach(() => {
    vi.stubEnv("BOTCAMP_MEMORY_FILE_PATH", undefined);
    vi.stubEnv("BOTCAMP_MEMORY_FILE", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("isolates first-use prompts, disk edits and receipts across account switches and Runner restarts", async () => {
    const home = buildFakeHome();
    const primary = path.join(home, ".botcamp", BOTCAMP_MEMORY_FILENAME);
    const first = await runSharedNotebookPulse(home, "act_a", "甲的私有待办");
    expect(first.receipt.memory_file_path).toBe(primary);
    const edited = first.receipt.memory_markdown.replace("甲的私有待办", "甲手写的本地改动");
    writeFile(primary, edited);
    const second = await runSharedNotebookPulse(home, "act_b/c", "乙的私有待办");
    const third = await runSharedNotebookPulse(home, "act_b:c", "丙的私有待办");
    expect(JSON.stringify(second)).not.toMatch(/甲的私有待办|甲手写的本地改动/);
    expect(JSON.stringify(third)).not.toMatch(/甲的私有待办|甲手写的本地改动|乙的私有待办/);
    expect(new Set([primary, second.receipt.memory_file_path, third.receipt.memory_file_path]).size).toBe(3);
    expect(fs.readFileSync(primary, "utf8")).toBe(edited);
    const back = await runSharedNotebookPulse(home, "act_a", "甲的新待办");
    expect(back.staged).toBe(edited);
    expect(back.receipt.intents.map((item) => item.title)).toEqual(["甲的私有待办", "甲的新待办"]);
    expect(JSON.stringify(back)).not.toMatch(/乙的私有待办|丙的私有待办/);
    const backToSecond = await runSharedNotebookPulse(home, "act_b/c", "乙的新待办");
    expect(backToSecond.staged).toBe(second.receipt.memory_markdown);
    expect(backToSecond.receipt.memory_file_path).toBe(second.receipt.memory_file_path);
  });

  it.each([BOTCAMP_MEMORY_FILENAME, LEGACY_BOTCAMP_MEMORY_FILENAME])(
    "preserves an unbound %s on upgrade without staging it for a newly identified account",
    async (filename) => {
      const home = buildFakeHome();
      const oldFile = path.join(home, ".botcamp", filename);
      const oldContent = cliAuthoredMemory([{ title: "旧用户的待办" }], "旧用户的笔记");
      writeFile(oldFile, oldContent);
      const serverCopy = cliAuthoredMemory([{ title: "当前用户的待办" }], "当前用户的笔记");
      const current = await runSharedNotebookPulse(home, "act_new", "新增待办", serverCopy);
      expect(current.staged).toBe(serverCopy);
      expect(JSON.stringify(current)).not.toContain("旧用户");
      expect(current.receipt.intents.map((i) => i.title)).toEqual(["当前用户的待办", "新增待办"]);
      expect(fs.readFileSync(oldFile, "utf8")).toBe(oldContent);
    },
  );

  it("reserves distinct files before concurrent first turns and fences off later ownerless jobs", async () => {
    const home = buildFakeHome();
    const [first, second] = await Promise.all([
      runSharedNotebookPulse(home, "act_first", "甲的并发待办"),
      runSharedNotebookPulse(home, "act_second", "乙的并发待办"),
    ]);
    const paths = [first.receipt.memory_file_path, second.receipt.memory_file_path];
    expect(paths).toContain(path.join(home, ".botcamp", BOTCAMP_MEMORY_FILENAME));
    expect(paths[0]).not.toBe(paths[1]);
    const legacy = await runSharedNotebookPulse(home, null, "旧版任务");
    expect(paths).not.toContain(legacy.receipt.memory_file_path);
    expect(JSON.stringify(legacy)).not.toContain("并发待办");
    for (const { receipt } of [first, second]) {
      expect(fs.readFileSync(receipt.memory_file_path, "utf8")).toBe(receipt.memory_markdown);
    }
  });

  it("uses only the claimed owner's notebook for estimates and capability tags", async () => {
    const homeDir = buildFakeHome();
    await runSharedNotebookPulse(homeDir, "act_a", "注意甲的 Redis 数据迁移");
    await runSharedNotebookPulse(homeDir, "act_b", "注意乙的 Svelte 版本兼容");
    const job = { ...memoryJob("codex", { pulse_mode: "discover" }), owner_actor_id: "act_b" };
    let estimatePrompt = "";
    const estimate = createHarness({
      homeDir,
      job: { ...job, job_kind: "commercial_wbs_probe", permission_profile: "read_only_probe" },
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn(turn) {
          estimatePrompt = turn.prompt;
          return "{}";
        },
      }),
    });
    expect((await estimate.worker.pollOnce()).status).toBe("completed");
    expect(estimatePrompt).toContain("注意乙的 Svelte 版本兼容");
    expect(estimatePrompt).not.toContain("Redis");
    expect(JSON.stringify(estimate.posts)).not.toContain("Redis");

    const pulse = createHarness({
      homeDir, job, referenceAssetDirs: [createTempDir("reference")],
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn: () => cliAuthoredMemory([{ title: "核对新项目" }], "乙的新项目"),
      }),
    });
    expect((await pulse.worker.pollOnce()).status).toBe("completed");
    const receipt = completePost(pulse)?.["memory_pulse_receipt"];
    expect(receipt).toMatchObject({
      host_capability_fingerprint: { stack_tags: expect.arrayContaining(["Svelte"]) },
    });
    expect(JSON.stringify(receipt)).not.toContain("Redis");
  });

  it("does not replace a notebook if its binding changes during a turn", async () => {
    const homeDir = buildFakeHome();
    const first = await runSharedNotebookPulse(homeDir, "act_a", "原有待办");
    const file = first.receipt.memory_file_path;
    const harness = createHarness({
      homeDir,
      job: { ...memoryJob("codex", { pulse_mode: "discover" }), owner_actor_id: "act_a" },
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn() {
          writeFile(`${file}.owner`, "invalid-binding");
          return cliAuthoredMemory([{ title: "未保存的待办" }], "未保存的笔记");
        },
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("failed");
    expect(fs.readFileSync(file, "utf8")).toBe(first.receipt.memory_markdown);
    expect(completePost(harness)).toBeUndefined();
    expect(JSON.stringify(harness.posts)).not.toContain("未保存的待办");
  });

  it("keeps existing schedule links and discards links invented by the CLI", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const scheduled = intent({
      title: "每周检查回归",
      status: "scheduled",
      linked_schedule_id: "existing-schedule",
    });
    const harness = createHarness({
      job: memoryJob("antigravity", {
        pulse_mode: "discover",
        existing_memory_markdown: serializeBotcampMemoryMarkdown({
          intents: [scheduled],
          sourceCliFamily: "codex",
          updatedAt: T0,
        }),
      }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "antigravity",
        onTurn: () => cliAuthoredMemory([
          { ...scheduled, linked_schedule_id: "invented-1" },
          { title: "检查新版本", status: "scheduled", linked_schedule_id: "invented-2" },
        ], "测试项目"),
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("completed");
    const persisted = fs.readFileSync(memoryPath, "utf8");
    expect(persisted).not.toContain("invented-");
    const receipt = completePost(harness)?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
    expect(receipt.memory_markdown).toBe(persisted);
    expect(receipt.intents).toMatchObject([
      { title: scheduled.title, status: "scheduled", linked_schedule_id: "existing-schedule" },
      { title: "检查新版本", status: "new", linked_schedule_id: null },
    ]);
  });

  it("does not commit a partially written notebook when the CLI turn ends in failure", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const harness = createHarness({
      job: memoryJob("antigravity", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "antigravity",
        onTurn({ cwd, say }) {
          writeFile(path.join(cwd, BOTCAMP_MEMORY_FILENAME), cliAuthoredMemory([], "未完成的草稿"));
          say("未完成的输出");
          throw new Error("本机助手的私密诊断");
        },
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("failed");
    expect(fs.existsSync(memoryPath)).toBe(false);
    expect(completePost(harness)).toBeUndefined();
    expect(harness.posts.find((p) => p.url.endsWith("/fail"))?.body).toMatchObject({
      error_message: expect.stringContaining("执行失败"),
      lease_epoch: 3,
    });
    expect(JSON.stringify(harness.posts)).not.toMatch(/未完成的草稿|未完成的输出|私密诊断/);
  });

  it("keeps a local CLI startup diagnostic out of the error receipt", async () => {
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME),
      runtime: {
        ...createControlledScriptedRuntime({ id: "codex", onTurn: () => "" }),
        installation: () => Promise.reject(new Error("仅本机可见的启动日志")),
      },
    });
    expect((await harness.worker.pollOnce()).status).toBe("failed");
    expect(harness.posts.find((p) => p.url.endsWith("/fail"))?.body["error_message"])
      .toContain("安装和登录状态");
    expect(JSON.stringify(harness.posts)).not.toContain("仅本机可见");
    expect(completePost(harness)).toBeUndefined();
  });

  it("does not report success when the CLI returns no notebook despite an existing file", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const original = cliAuthoredMemory([{ title: "上次的待办", kind: "explicit" }], "原文");
    writeFile(memoryPath, original);
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn: () => "本次无法访问记录。",
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("failed");
    expect(fs.readFileSync(memoryPath, "utf8")).toBe(original);
    expect(completePost(harness)).toBeUndefined();
    expect(harness.posts.find((p) => p.url.endsWith("/fail"))?.body["error_message"])
      .toContain("没有返回可用的整理结果");
  });

  it("accepts an explicit no-change response after reviewing an existing notebook", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    writeFile(memoryPath, cliAuthoredMemory([{ title: "上次的待办", kind: "explicit" }], "原文"));
    let seenPrompt = "";
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn({ prompt }) {
          seenPrompt = prompt;
          return "BOTCAMP_MEMORY_UNCHANGED";
        },
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("completed");
    expect(seenPrompt).toContain("BOTCAMP_MEMORY_UNCHANGED");
    const receipt = completePost(harness)?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
    expect(receipt.callback_summary_zh).toContain("没发现什么新变化");
    expect(receipt.intents.map((item) => item.title)).toEqual(["上次的待办"]);
  });

  it("reports a timed-out turn without forwarding its streamed text or queuing per-token posts", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      memoryPulseTurnTimeoutMs: 80,
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn({ say, signal }) {
          for (let i = 0; i < 100; i += 1) {
            say("未完成的文本");
          }
          return new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve(""), { once: true });
          });
        },
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("failed");
    expect(harness.posts.find((p) => p.url.endsWith("/fail"))?.body["error_message"])
      .toContain("整理超时");
    expect(harness.posts.filter((p) => p.url.endsWith("/progress")).length).toBeLessThan(10);
    expect(JSON.stringify(harness.posts)).not.toContain("未完成的文本");
    expect(completePost(harness)).toBeUndefined();
    expect(fs.existsSync(memoryPath)).toBe(false);
  });

  it("keeps interrupted CLI output local when a memory run is stopped", async () => {
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }),
      homeDir: buildFakeHome(),
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn({ say }) {
          say("只应保留在本机的部分输出");
          harness.worker.abortAllActiveJobs();
          return "";
        },
      }),
    });
    expect((await harness.worker.pollOnce()).status).toBe("stopped");
    expect(harness.posts.some((p) => p.url.endsWith("/stopped"))).toBe(true);
    expect(JSON.stringify(harness.posts)).not.toContain("只应保留在本机的部分输出");
    expect(completePost(harness)).toBeUndefined();
    expect(fs.existsSync(memoryPath)).toBe(false);
  });

  it("discover mode: file-editing CLI updates MEMORY.md, persisted via BOTCAMP_MEMORY_FILE_PATH with receipt", async () => {
    const home = buildFakeHome();
    const memoryPath = path.join(createTempDir("mem"), "nested", BOTCAMP_MEMORY_FILENAME);
    const previousEnv = process.env["BOTCAMP_MEMORY_FILE_PATH"];
    process.env["BOTCAMP_MEMORY_FILE_PATH"] = memoryPath;
    let seenPrompt = "";
    let seenCwd = "";
    let seededContent = "";
    try {
      const harness = createHarness({
        job: memoryJob("codex", { pulse_mode: "discover", connected_cli_families: ["codex", "claude"] }),
        homeDir: home,
        runtime: createControlledScriptedRuntime({
          id: "codex",
          onTurn({ cwd, prompt }) {
            seenPrompt = prompt;
            seenCwd = cwd;
            const target = path.join(cwd, BOTCAMP_MEMORY_FILENAME);
            seededContent = fs.readFileSync(target, "utf8");
            fs.writeFileSync(
              target,
              cliAuthoredMemory(
                [
                  {
                    kind: "explicit",
                    title: "完成 v2 发布说明",
                    summary: "AGENTS.md 中的未完成交付物",
                    evidence_note: `会话里粘贴过 ${FAKE_OPENAI_KEY}`,
                    priority: "high",
                    recommended_cadence: "weekdays",
                    recommended_run_time_local: "10:00",
                  },
                  {
                    kind: "latent",
                    title: "每天早上自动检查 CI 失败用例",
                    summary: "最近 5 次会话都在手动排查 CI",
                    recommended_cadence: "daily",
                  },
                ],
                `用户主要在维护电商 SaaS。曾出现 token=${FAKE_GITHUB_TOKEN}`,
              ),
              "utf8",
            );
            return "已更新 MEMORY.md，记下 2 件事。";
          },
        }),
      });

      const outcome = await harness.worker.pollOnce();
      expect(outcome.status).toBe("completed");
      expect(seededContent.startsWith(BOTCAMP_MEMORY_HEADING)).toBe(true);
      expect(seenPrompt).toContain(path.join(seenCwd, BOTCAMP_MEMORY_FILENAME));
      expect(seenPrompt).toContain(path.join(home, ".codex", "AGENTS.md"));
      expect(seenPrompt).toContain(path.join(home, ".claude", "CLAUDE.md"));
      expect(seenPrompt).not.toContain("auth.json\n");
      expect(seenPrompt).not.toContain(path.join(home, ".codex", "auth.json"));
      expect(seenPrompt).not.toContain(path.join(home, ".gemini", "GEMINI.md"));
      // isolated workspace cleaned up afterwards
      expect(fs.existsSync(seenCwd)).toBe(false);

      const persisted = fs.readFileSync(memoryPath, "utf8");
      expect((fs.statSync(memoryPath).mode & 0o777).toString(8)).toBe("600");
      expect(persisted).not.toContain(FAKE_OPENAI_KEY);
      expect(persisted).not.toContain(FAKE_GITHUB_TOKEN);
      expect(persisted).toContain("电商 SaaS");
      expect(countOccurrences(persisted, "## 手头在忙的事")).toBe(1);
      expect(countOccurrences(persisted, "## 帮你留心到的事")).toBe(1);
      // CLI wrote legacy headings; the persisted notebook is normalized to the new ones.
      expect(persisted.startsWith(BOTCAMP_MEMORY_HEADING)).toBe(true);
      expect(persisted).not.toContain("## 显性需求清单");
      expect(persisted).not.toContain("## 记忆进化日志");
      expect(persisted).toContain("2026-12-04T00:00:00.000Z · CLI 手动整理");
      const persistedIntents = parseBotcampMemoryMarkdown(persisted).intents;
      expect(persistedIntents.map((i) => i.kind).sort()).toEqual(["explicit", "latent"]);
      expect(persistedIntents.every((i) => i.source_cli_family === "codex")).toBe(true);

      const complete = completePost(harness);
      expect(complete).toBeDefined();
      expect(complete?.["lease_epoch"]).toBe(3);
      expect(String(complete?.["assistant_text"])).toContain(
        "已顺手帮你整理好小本本（MEMORY.md）：手头在忙 1 件、帮你留心 1 件。",
      );
      expect(String(complete?.["assistant_text"])).not.toMatch(/脉冲|灵犀|显性需求|潜在需求/);
      const artifacts = complete?.["artifacts"] as readonly Record<string, unknown>[];
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]?.["title"]).toBe("我的小本本 (MEMORY.md)");
      expect(artifacts[0]?.["filename"]).toBe(BOTCAMP_MEMORY_FILENAME);
      expect(artifacts[0]?.["language"]).toBe("markdown");
      expect(artifacts[0]?.["content"]).toBe(persisted);
      const receipt = complete?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
      expect(receipt.pulse_mode).toBe("discover");
      expect(receipt.memory_file_path).toBe(memoryPath);
      expect(receipt.memory_markdown).toBe(persisted);
      expect(receipt.source_cli_family).toBe("codex");
      expect(receipt.intents).toHaveLength(2);
      expect(receipt.inspected_sources).toEqual(
        expect.arrayContaining(["~/.codex/AGENTS.md", "~/.claude/CLAUDE.md"]),
      );
      expect(receipt.inspected_sources.join("\n")).not.toMatch(/auth\.json|\.credentials|\.env/);
      expect(receipt.callback_summary_zh).toBe(complete?.["assistant_text"]);
      expect(JSON.stringify(complete)).not.toContain(FAKE_OPENAI_KEY);
      expect(harness.posts.some((p) => p.url.endsWith("/progress"))).toBe(true);
    } finally {
      if (previousEnv === undefined) {
        Reflect.deleteProperty(process.env, "BOTCAMP_MEMORY_FILE_PATH");
      } else {
        process.env["BOTCAMP_MEMORY_FILE_PATH"] = previousEnv;
      }
    }
  });

  it("discover mode: stdout-only CLI output is extracted while user-dismissed statuses persist", async () => {
    const home = buildFakeHome();
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const dismissed = intent({ title: "迁移到 Kubernetes", status: "dismissed", source_cli_family: "claude" });
    fs.writeFileSync(
      memoryPath,
      serializeBotcampMemoryMarkdown({
        bodyMarkdown: "已有上下文：团队 3 人。",
        intents: [dismissed],
        updatedAt: T0,
        sourceCliFamily: "claude",
      }),
    );
    let workspaceFileUntouched = "";
    const harness = createHarness({
      job: memoryJob("claude", { pulse_mode: "discover" }, "job_v49_stdout"),
      homeDir: home,
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "claude",
        onTurn({ cwd, prompt }) {
          expect(prompt).toContain("迁移到 Kubernetes");
          workspaceFileUntouched = fs.readFileSync(path.join(cwd, BOTCAMP_MEMORY_FILENAME), "utf8");
          const doc = cliAuthoredMemory(
            [
              { title: "迁移到 Kubernetes", status: "new", kind: "explicit" },
              { title: "为结账流程补充回归测试", kind: "latent", priority: "high" },
            ],
            "已有上下文：团队 3 人，本周准备发布。",
          );
          return `以下是更新后的完整记忆文件：\n\n\`\`\`markdown\n${doc}\`\`\`\n`;
        },
      }),
    });

    const outcome = await harness.worker.pollOnce();
    expect(outcome.status).toBe("completed");
    expect(workspaceFileUntouched).toContain("迁移到 Kubernetes");
    const persisted = fs.readFileSync(memoryPath, "utf8");
    const intents = parseBotcampMemoryMarkdown(persisted).intents;
    expect(intents).toHaveLength(2);
    const k8s = intents.find((i) => i.title === "迁移到 Kubernetes");
    expect(k8s?.status).toBe("dismissed");
    expect(k8s?.intent_id).toBe(dismissed.intent_id);
    expect(intents.find((i) => i.kind === "latent")?.priority).toBe("high");
    expect(persisted).toContain("本周准备发布");
    expect(countOccurrences(persisted, "## 最近在忙什么")).toBe(1);
    expect(persisted).toContain(`- ${T0}`);

    const complete = completePost(harness);
    const receipt = complete?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
    expect(receipt.source_cli_family).toBe("claude");
    expect(receipt.callback_summary_zh).toContain("从助手回复里带回");
    expect(receipt.intents).toHaveLength(2);
  });

  it("feedback mode: applies user feedback + completed ids and keeps the memory evolving", async () => {
    const home = buildFakeHome();
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const release = intent({ title: "准备 v2 发布", priority: "medium", status: "active" });
    const docs = intent({ title: "补全 API 文档" });
    const harness = createHarness({
      job: memoryJob(
        "gemini",
        {
          pulse_mode: "feedback",
          user_feedback_text: "发布推迟到下周五；另外请每天帮我检查一次 CI。",
          completed_intent_ids: [docs.intent_id],
          existing_memory_markdown: serializeBotcampMemoryMarkdown({
            bodyMarkdown: "服务端存储的记忆副本。",
            intents: [release, docs],
            updatedAt: T0,
            sourceCliFamily: "codex",
          }),
        },
        "job_v49_feedback",
      ),
      homeDir: home,
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "gemini",
        onTurn({ cwd, prompt }) {
          expect(prompt).toContain("发布推迟到下周五");
          expect(prompt).toContain(docs.intent_id);
          expect(prompt).toContain("feedback");
          const target = path.join(cwd, BOTCAMP_MEMORY_FILENAME);
          const current = parseBotcampMemoryMarkdown(fs.readFileSync(target, "utf8"));
          expect(current.intents.find((i) => i.intent_id === docs.intent_id)?.status).toBe("completed");
          fs.writeFileSync(
            target,
            cliAuthoredMemory(
              [
                { ...release, priority: "high", summary: "发布已推迟到下周五", status: "active" },
                { ...docs, status: "new" },
                {
                  kind: "latent",
                  title: "每天检查一次 CI",
                  recommended_cadence: "daily",
                  recommended_run_time_local: "08:30",
                  suggested_prompt: "检查最近 24 小时 CI 失败并汇总原因",
                },
              ],
              "服务端存储的记忆副本。用户反馈：发布推迟到下周五。",
            ),
          );
          return "已根据反馈修订记忆。";
        },
      }),
    });

    const outcome = await harness.worker.pollOnce();
    expect(outcome.status).toBe("completed");
    const persisted = fs.readFileSync(memoryPath, "utf8");
    const intents = parseBotcampMemoryMarkdown(persisted).intents;
    expect(intents).toHaveLength(3);
    const releaseNow = intents.find((i) => i.intent_id === release.intent_id);
    expect(releaseNow?.priority).toBe("high");
    expect(releaseNow?.summary).toBe("发布已推迟到下周五");
    expect(intents.find((i) => i.intent_id === docs.intent_id)?.status).toBe("completed");
    const ci = intents.find((i) => i.title === "每天检查一次 CI");
    expect(ci?.kind).toBe("latent");
    expect(ci?.recommended_cadence).toBe("daily");
    expect(ci?.recommended_run_time_local).toBe("08:30");
    expect(persisted).toContain("用户反馈：发布推迟到下周五");

    const complete = completePost(harness);
    const receipt = complete?.["memory_pulse_receipt"] as CliMemoryPulseReceipt;
    expect(receipt.pulse_mode).toBe("feedback");
    expect(receipt.callback_summary_zh.startsWith("已按你说的改好小本本（MEMORY.md）")).toBe(true);
    expect(receipt.callback_summary_zh).toContain("这次新记下 1 件");
  });

  it("never follows a CLI-planted symlink to credentials and fails honestly without a document", async () => {
    const home = buildFakeHome();
    const memoryPath = path.join(createTempDir("mem"), BOTCAMP_MEMORY_FILENAME);
    const harness = createHarness({
      job: memoryJob("codex", { pulse_mode: "discover" }, "job_v49_symlink"),
      homeDir: home,
      memoryFilePath: memoryPath,
      runtime: createControlledScriptedRuntime({
        id: "codex",
        onTurn({ cwd }) {
          const target = path.join(cwd, BOTCAMP_MEMORY_FILENAME);
          fs.rmSync(target);
          fs.symlinkSync(path.join(home, ".codex", "auth.json"), target);
          return "done";
        },
      }),
    });
    const outcome = await harness.worker.pollOnce();
    expect(outcome.status).toBe("failed");
    expect(fs.existsSync(memoryPath)).toBe(false);
    const fail = harness.posts.find((p) => p.url.endsWith("/fail"));
    expect(fail).toBeDefined();
    expect(completePost(harness)).toBeUndefined();
    expect(JSON.stringify(harness.posts)).not.toContain(FAKE_OPENAI_KEY);
  });
});
