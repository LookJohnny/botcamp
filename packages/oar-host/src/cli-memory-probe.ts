import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  BOTCAMP_MEMORY_INDEX_SCHEMA,
  OAR_RUNTIME_FAMILIES,
  type CliMemoryPulseMode,
  type OarRuntimeFamily,
} from "@botcamp/contracts";

/**
 * Safe, metadata-only pointer to an Agent CLI's own local memory / instruction /
 * history locations. BotCamp NEVER reads these files itself; it hands the paths to the
 * user's connected Agent CLI so the CLI can use its own native recall & file tools.
 */
export interface CliMemoryPointer {
  readonly family: string;
  readonly label: string;
  readonly paths: readonly string[];
}

export interface DiscoverLocalCliMemoryPointersOptions {
  readonly homeDir?: string;
  readonly families?: readonly OarRuntimeFamily[];
  /** Maximum recent child entries listed per memory/history directory (default 5). */
  readonly maxRecentEntriesPerDir?: number;
}

interface CliMemoryCandidate {
  /** Path relative to the home directory. */
  readonly rel: string;
  readonly kind: "file" | "dir";
  /** When true, list the most recently modified (non-secret) children as well. */
  readonly listRecent?: boolean;
}

interface CliMemoryFamilySpec {
  readonly label: string;
  /** CLI config root(s) whose immediate safe children are scanned (relative to home). */
  readonly roots: readonly string[];
  readonly candidates: readonly CliMemoryCandidate[];
}

const f = (rel: string): CliMemoryCandidate => ({ rel, kind: "file" });
const d = (rel: string, listRecent = false): CliMemoryCandidate => ({
  rel,
  kind: "dir",
  listRecent,
});

/**
 * Per-family catalogue of known safe memory, instruction, and session-history locations.
 * Credential stores (`auth.json`, `.credentials*`, `oauth_creds*`, `.env*`, keychains)
 * are intentionally absent AND additionally filtered by `isSensitiveCliMemoryPathName`.
 */
const CLI_MEMORY_FAMILY_SPECS: Readonly<Record<OarRuntimeFamily, CliMemoryFamilySpec>> =
  Object.freeze({
    codex: {
      label: "Codex CLI 记忆 / 指令 / 会话历史",
      roots: [".codex"],
      candidates: [
        f(".codex/AGENTS.md"),
        f(".codex/instructions.md"),
        d(".codex/memories", true),
        d(".codex/sessions", true),
        f(".codex/history.jsonl"),
        d(".codex/prompts"),
      ],
    },
    claude: {
      label: "Claude Code 记忆 / 项目会话 / 待办",
      roots: [".claude"],
      candidates: [
        f(".claude/CLAUDE.md"),
        d(".claude/projects", true),
        f(".claude/history.jsonl"),
        d(".claude/todos", true),
        d(".claude/plans", true),
        d(".claude/commands"),
        d(".claude/agents"),
      ],
    },
    gemini: {
      label: "Gemini CLI 记忆 / 会话",
      roots: [".gemini"],
      candidates: [
        f(".gemini/GEMINI.md"),
        d(".gemini/memory", true),
        d(".gemini/tmp", true),
        d(".gemini/commands"),
      ],
    },
    antigravity: {
      label: "Antigravity 对话大脑 / 知识 / 规则",
      roots: [".gemini/antigravity", ".antigravity"],
      candidates: [
        f(".gemini/GEMINI.md"),
        d(".gemini/antigravity/brain", true),
        d(".gemini/antigravity/knowledge", true),
        d(".gemini/antigravity/global_workflows"),
        d(".antigravity/rules"),
      ],
    },
    cursor: {
      label: "Cursor 规则 / 项目记录",
      roots: [".cursor"],
      candidates: [
        d(".cursor/rules"),
        f(".cursor/AGENTS.md"),
        d(".cursor/projects", true),
        d(".cursor/chats", true),
      ],
    },
    opencode: {
      label: "OpenCode 指令 / 会话存储",
      roots: [".config/opencode"],
      candidates: [
        f(".config/opencode/AGENTS.md"),
        d(".config/opencode/agent"),
        d(".config/opencode/command"),
        d(".local/share/opencode/storage/session", true),
      ],
    },
    qwen: {
      label: "Qwen Code 记忆 / 会话",
      roots: [".qwen"],
      candidates: [f(".qwen/QWEN.md"), d(".qwen/tmp", true), d(".qwen/commands")],
    },
    kimi: {
      label: "Kimi CLI 记忆 / 会话",
      roots: [".kimi", ".kimi-code"],
      candidates: [
        f(".kimi/AGENTS.md"),
        d(".kimi/sessions", true),
        f(".kimi/user-history.jsonl"),
      ],
    },
    aider: {
      label: "Aider 配置 / 输入历史",
      roots: [],
      candidates: [
        f(".aider.conf.yml"),
        f(".aider.input.history"),
        f(".aider.chat.history.md"),
        f("CONVENTIONS.md"),
      ],
    },
    copilot: {
      label: "GitHub Copilot CLI 指令 / 会话状态",
      roots: [".copilot"],
      candidates: [
        f(".copilot/copilot-instructions.md"),
        d(".copilot/session-state", true),
        d(".copilot/history-session-state", true),
      ],
    },
    goose: {
      label: "Goose 记忆 / 会话",
      roots: [".config/goose"],
      candidates: [
        d(".config/goose/memory", true),
        f(".config/goose/.goosehints"),
        d(".local/share/goose/sessions", true),
      ],
    },
    cline: {
      label: "Cline 规则 / 任务历史",
      roots: [".cline"],
      candidates: [
        d(".cline/rules"),
        d(".cline/tasks", true),
        d("Documents/Cline/Rules"),
        d("Documents/Cline/Workflows"),
      ],
    },
    codebuddy: {
      label: "CodeBuddy 记忆 / 会话",
      roots: [".codebuddy"],
      candidates: [f(".codebuddy/CODEBUDDY.md"), d(".codebuddy/projects", true)],
    },
    qoder: {
      label: "Qoder 记忆 / 规则",
      roots: [".qoder"],
      candidates: [f(".qoder/AGENTS.md"), d(".qoder/rules"), d(".qoder/projects", true)],
    },
    factory: {
      label: "Factory Droid 指令 / 会话",
      roots: [".factory"],
      candidates: [
        f(".factory/AGENTS.md"),
        d(".factory/droids"),
        d(".factory/sessions", true),
      ],
    },
    grok: {
      label: "Grok CLI 记忆 / 会话",
      roots: [".grok"],
      candidates: [f(".grok/GROK.md"), d(".grok/sessions", true)],
    },
    dsh: {
      label: "dsh 记忆 / 会话",
      roots: [".dsh"],
      candidates: [d(".dsh/memory", true), d(".dsh/sessions", true)],
    },
    devin: {
      label: "Devin CLI 记忆 / 会话",
      roots: [".devin"],
      candidates: [f(".devin/AGENTS.md"), d(".devin/sessions", true)],
    },
  });

const SENSITIVE_NAME_PATTERNS: readonly RegExp[] = Object.freeze([
  /^auth(?:[._-].*)?\.json$/i,
  /^\.?credentials?(?:[._-].*)?$/i,
  /oauth[_-]?creds?/i,
  /^\.env(?:\..*)?$/i,
  /\.env$/i,
  /^secrets?(?:[._-].*)?$/i,
  /token/i,
  /key/i,
  /passw(?:or)?d/i,
  /cookie/i,
  /^\.netrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /\.(?:pem|p12|pfx|der|crt|keystore|jks|kdbx)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i,
  /^hosts\.json$/i,
  /^apps\.json$/i,
  /^installation_id$/i,
  /^google_accounts\.json$/i,
]);

/**
 * True for any filename / path segment that may hold credentials (`auth.json`,
 * `.credentials.json`, `oauth_creds.json`, `.env*`, `secrets*`, `*token*`, `*key*`,
 * PEM/keystores, `.netrc`, ...). Such paths are NEVER surfaced to Agent CLI prompts.
 */
export function isSensitiveCliMemoryPathName(nameOrPath: string): boolean {
  const segments = nameOrPath.split(/[\\/]+/).filter((s) => s.length > 0);
  return segments.some((segment) =>
    SENSITIVE_NAME_PATTERNS.some((pattern) => pattern.test(segment)),
  );
}

const SAFE_ROOT_CHILD_DIR_NAMES: ReadonlySet<string> = new Set([
  "memories",
  "memory",
  "sessions",
  "projects",
  "rules",
  "brain",
  "knowledge",
  "todos",
  "plans",
  "conversations",
  "commands",
  "agents",
  "prompts",
  "history",
  "tasks",
]);

function isSafeRootChildName(name: string, isDir: boolean): boolean {
  if (isSensitiveCliMemoryPathName(name)) {
    return false;
  }
  if (isDir) {
    return SAFE_ROOT_CHILD_DIR_NAMES.has(name.toLowerCase());
  }
  return /\.(?:md|mdc|markdown)$/i.test(name) || /^history[\w.-]*\.jsonl?$/i.test(name);
}

function safeLstat(absPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(absPath);
  } catch {
    return null;
  }
}

function listRecentSafeChildren(absDir: string, limit: number): readonly string[] {
  if (limit <= 0) {
    return [];
  }
  let names: string[];
  try {
    names = fs.readdirSync(absDir);
  } catch {
    return [];
  }
  const entries: { readonly abs: string; readonly mtime: number }[] = [];
  for (const name of names) {
    if (name.startsWith(".") || isSensitiveCliMemoryPathName(name)) {
      continue;
    }
    const abs = path.join(absDir, name);
    const st = safeLstat(abs);
    if (st === null || st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
      continue;
    }
    entries.push({ abs, mtime: st.mtimeMs });
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  return entries.slice(0, limit).map((e) => e.abs);
}

/**
 * Inspects which safe Agent CLI memory / instruction / history locations exist on disk
 * (existence + mtime only — file contents are never read) and returns metadata pointers
 * the runner passes into the Agent CLI prompt. All credential-like names are excluded.
 */
export function discoverLocalCliMemoryPointers(
  options: DiscoverLocalCliMemoryPointersOptions = {},
): readonly CliMemoryPointer[] {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const families =
    options.families !== undefined && options.families.length > 0
      ? [...new Set(options.families)]
      : [...OAR_RUNTIME_FAMILIES];
  const maxRecent = Math.max(0, Math.min(20, options.maxRecentEntriesPerDir ?? 5));
  const pointers: CliMemoryPointer[] = [];

  for (const family of families) {
    const spec = CLI_MEMORY_FAMILY_SPECS[family];
    const found: string[] = [];
    const seen = new Set<string>();
    const push = (absPath: string): void => {
      const rel = path.relative(homeDir, absPath);
      if (
        seen.has(absPath) ||
        rel.startsWith("..") ||
        path.isAbsolute(rel) ||
        isSensitiveCliMemoryPathName(rel)
      ) {
        return;
      }
      seen.add(absPath);
      found.push(absPath);
    };

    for (const candidate of spec.candidates) {
      if (isSensitiveCliMemoryPathName(candidate.rel)) {
        continue;
      }
      const abs = path.join(homeDir, candidate.rel);
      const st = safeLstat(abs);
      if (st === null || st.isSymbolicLink()) {
        continue;
      }
      if (candidate.kind === "file" && !st.isFile()) {
        continue;
      }
      if (candidate.kind === "dir" && !st.isDirectory()) {
        continue;
      }
      push(abs);
      if (candidate.kind === "dir" && candidate.listRecent === true) {
        for (const child of listRecentSafeChildren(abs, maxRecent)) {
          push(child);
        }
      }
    }

    for (const rootRel of spec.roots) {
      const rootAbs = path.join(homeDir, rootRel);
      const rootSt = safeLstat(rootAbs);
      if (rootSt === null || rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
        continue;
      }
      let names: string[];
      try {
        names = fs.readdirSync(rootAbs).sort();
      } catch {
        continue;
      }
      for (const name of names) {
        const abs = path.join(rootAbs, name);
        const st = safeLstat(abs);
        if (st === null || st.isSymbolicLink()) {
          continue;
        }
        if (isSafeRootChildName(name, st.isDirectory())) {
          push(abs);
        }
      }
    }

    if (found.length > 0) {
      pointers.push(
        Object.freeze({
          family,
          label: spec.label,
          paths: Object.freeze(found.slice(0, 40)),
        }),
      );
    }
  }
  return Object.freeze(pointers);
}

export interface BuildCliMemoryMaintenancePromptParams {
  readonly runtimeFamily: OarRuntimeFamily;
  readonly pulseMode: CliMemoryPulseMode;
  readonly memoryFilePath: string;
  readonly existingMemoryMarkdown: string;
  readonly discoveredPointers: readonly CliMemoryPointer[];
  readonly userFeedbackText?: string;
  readonly dismissedIntentIds?: readonly string[];
  readonly completedIntentIds?: readonly string[];
}

const MAX_PROMPT_EXISTING_MEMORY_CHARS = 48_000;

/**
 * Crafts the Chinese + structured maintenance prompt instructing the user's own Agent
 * CLI to use its NATIVE memory / search / file tools to inspect recent local CLI work,
 * extract ALL explicit & latent needs, and update `BOTCAMP_MEMORY.md` in place (or print
 * the full updated document), never including any secret.
 */
export function buildCliMemoryMaintenancePrompt(
  params: BuildCliMemoryMaintenancePromptParams,
): string {
  const existing =
    params.existingMemoryMarkdown.length > MAX_PROMPT_EXISTING_MEMORY_CHARS
      ? `${params.existingMemoryMarkdown.slice(0, MAX_PROMPT_EXISTING_MEMORY_CHARS)}\n…（已截断）`
      : params.existingMemoryMarkdown;
  const pointerLines =
    params.discoveredPointers.length > 0
      ? params.discoveredPointers.flatMap((pointer) => [
          `- [${pointer.family}] ${pointer.label}`,
          ...pointer.paths.map((p) => `  - ${p}`),
        ])
      : ["- （未在本机发现已知 CLI 记忆目录；请使用你自身的记忆 / 历史召回能力）"];
  const dismissed = params.dismissedIntentIds ?? [];
  const completed = params.completedIntentIds ?? [];
  const feedback = params.userFeedbackText?.trim() ?? "";
  const isFeedback = params.pulseMode === "feedback";

  const sections: string[] = [
    `# BotCamp 记忆脉冲任务（${isFeedback ? "feedback · 用户反馈修订" : "discover · 需求发现"}）`,
    "",
    `你是用户本机已连接的 Agent CLI（${params.runtimeFamily}）。BotCamp 不会替你读取任何本地文件——请直接使用你自己的原生能力（内置记忆 / 历史会话召回 / 文件读取 / 搜索工具）完成以下任务。`,
    "",
    "## 目标",
    `1. 检视用户最近在本机 Agent CLI 中的工作：你自己的记忆、全局指令文件、最近任务与会话历史（下方给出了已确认存在的安全路径指针，可按需只读查看）。`,
    "2. 识别用户的【全部】需求，分两类：",
    "   - 显性需求（kind: \"explicit\"）：用户直接提出的请求、尚未完成的任务、明确的交付物、仍在进行的 TODO。",
    "   - 潜在需求（kind: \"latent\"）：反复出现的摩擦点、可以自动化的周期性检查、缺失的工程 / 业务护栏、即将到来的发布 / 协作里程碑。",
    `3. 直接维护记忆文件：${params.memoryFilePath}（当前工作目录下的 ${BOTCAMP_MEMORY_FILENAME}）。`,
    "",
    "## 安全红线（必须严格遵守）",
    "- 绝对禁止读取或引用：auth.json、.credentials*、oauth_creds*、.env*、secrets*、任何 token / key / 密码 / Cookie / 证书 / 钥匙串文件。",
    "- 记忆文件与输出中绝不能出现任何 API Key、OAuth Token、密码、私钥、连接串或个人隐私原文；如需提及，写成「[已脱敏]」。",
    "- 只读查看用户 CLI 记忆与历史；除 BOTCAMP_MEMORY.md 外，不要创建、修改或删除任何其他文件，不要执行网络请求或安装命令。",
    "- 高信噪比快速采样（目标 60~90 秒内完成）：优先查看 AGENTS.md / CLAUDE.md / GEMINI.md / MEMORY.md、近期会话摘要 / 工件标题以及 history.jsonl 末尾最近记录，避免逐行通读数十 MB 的 transcript_full.jsonl 原始长日志。",
    "",
    "## 文案可读性铁律（Human-First Copy Rules，严格遵守）",
    "- 写给用户直接扫读的任务卡片文案，像杂志短标题与同事口语交流一样清爽自然，拒绝名词堆砌、公文腔与机器日志腔。",
    "- `title`：12~22 个汉字以内的自然人话动宾短句（例如「把 LovelyJoy 多语言官网对齐上线」「核查跨境医疗根域 HTTPS 证书」），严禁堆砌超过 24 字的长难句术语，也不要夹带内部代号、日期前缀或冗长括号。",
    "- `summary`：1~2 句白话（不超过 55 字），直接说明当前进展到哪一步、接下来要解决哪一个具体问题，不写空泛套话。",
    "- `evidence_note`：1 句具体依据，用第二人称「你…」说明为什么和用户当前做的事有关（例如「你上次已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并」）；严禁出现任何会话 UUID / 哈希 ID（如 `233fa177`、`d0b32e2c` 或完整 UUID）或冗长绝对路径（如 `/Users/...`、`~/.gemini/antigravity/brain/...`），不要用第三人称「用户指出」这类冷冰冰的旁观者口吻。",
    "- `BOTCAMP_MEMORY.md` 正文清单与下方 JSON 索引中的 `title / summary / evidence_note` 保持同一套自然人话标准。",
    "",
    "## 本机 CLI 记忆指针（仅元数据，按需只读查看）",
    ...pointerLines,
    "",
  ];

  if (isFeedback) {
    sections.push(
      "## 用户刚刚在 BotCamp 中发来的反馈 / 纠正（最高优先级）",
      feedback.length > 0 ? feedback : "（用户未附带文字，请复核现有需求的准确性）",
      "",
      "请依据该反馈修订记忆：修正错误理解、调整优先级 / 节奏、补充新需求，并把反馈要点沉淀进「工作上下文」。",
      "",
    );
  }

  if (dismissed.length > 0 || completed.length > 0) {
    sections.push(
      "## 用户已处理的需求（保持其状态，不要重新标记为 new）",
      ...(dismissed.length > 0 ? [`- 已忽略（status: "dismissed"）：${dismissed.join("、")}`] : []),
      ...(completed.length > 0 ? [`- 已完成（status: "completed"）：${completed.join("、")}`] : []),
      "",
    );
  }

  sections.push(
    `## 当前 ${BOTCAMP_MEMORY_FILENAME} 内容`,
    "````markdown",
    existing.trim().length > 0 ? existing : "（空：这是首次建立记忆）",
    "````",
    "",
    "## 输出契约",
    `- 结构：\`# ${BOTCAMP_MEMORY_FILENAME}\` 标题，随后依次为「## 工作上下文」「## 显性需求清单」「## 潜在需求洞察」「## 记忆进化日志」，最后是机器索引块。`,
    `- 机器索引块必须原样使用以下标记包裹一个 \`\`\`json 代码块：${BOTCAMP_MEMORY_INDEX_START} … ${BOTCAMP_MEMORY_INDEX_END}`,
    "- 索引 JSON 结构：",
    "```json",
    JSON.stringify(
      {
        schema: BOTCAMP_MEMORY_INDEX_SCHEMA,
        updated_at: "2026-01-01T09:00:00.000Z",
        source_cli_family: params.runtimeFamily,
        intents: [
          {
            intent_id: "保留已有 id；新需求可留空由 BotCamp 生成",
            kind: "explicit | latent",
            title: "12~22字自然人话动宾短句（如：把 LovelyJoy 多语言官网对齐上线）",
            summary: "1~2句白话（不超过55字），说明当前做到哪一步、下一步要解决什么具体问题",
            evidence_note: "1句第二人称「你…」具体依据（严禁出现会话 UUID / 哈希 ID 或冗长绝对路径）",
            source_cli_family: params.runtimeFamily,
            suggested_prompt: "BotCamp 可直接交给 Agent 执行的简洁中文委托指令",
            recommended_cadence: "daily | weekdays | weekly | interval",
            recommended_run_time_local: "09:00",
            priority: "high | medium | low",
            status: "new | active | scheduled | completed | dismissed",
            linked_schedule_id: null,
            discovered_at: "ISO-8601",
            updated_at: "ISO-8601",
          },
        ],
      },
      null,
      2,
    ),
    "```",
    "- 保留已有 intent_id、linked_schedule_id 以及 scheduled / completed / dismissed 状态；合并重复需求，不要重复列出。",
    `- 首选：直接用你的文件编辑能力把完整的新内容写入 ${params.memoryFilePath}。`,
    `- 若你当前无法写文件（例如仅 stdout 模式），请在回复中完整输出更新后的 ${BOTCAMP_MEMORY_FILENAME}（从 \`# ${BOTCAMP_MEMORY_FILENAME}\` 开始，到 ${BOTCAMP_MEMORY_INDEX_END} 结束）。`,
    "- 最后用 1~2 句中文简要说明本次发现 / 修订了哪些需求。",
  );

  return sections.join("\n");
}
