import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BOTCAMP_MEMORY_DISPLAY_NAME_ZH,
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_HEADING,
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
export const CLI_MEMORY_UNCHANGED_MARKER = "BOTCAMP_MEMORY_UNCHANGED";

/**
 * Crafts the warm, everyday-Chinese maintenance prompt asking the user's own Agent CLI to
 * use its NATIVE memory / search / file tools to look over recent local CLI work, pick out
 * 手头在忙的事 (`explicit`) and 帮你留心到的事 (`latent`), and update 「我的小本本」
 * (`MEMORY.md`) in place (or print the full updated document), never including any secret.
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
      : ["- （这台电脑上没找到常见的助手记录目录，直接用你自己的记忆 / 历史回想就好）"];
  const dismissed = params.dismissedIntentIds ?? [];
  const completed = params.completedIntentIds ?? [];
  const feedback = params.userFeedbackText?.trim() ?? "";
  const isFeedback = params.pulseMode === "feedback";

  const sections: string[] = [
    `# 顺手整理「${BOTCAMP_MEMORY_DISPLAY_NAME_ZH}」(${BOTCAMP_MEMORY_FILENAME})（${isFeedback ? "feedback · 按用户的话改一改" : "discover · 看看最近在忙什么"}）`,
    "",
    `你是用户电脑上已经连好的助手（${params.runtimeFamily}）。BotCamp 不会替你读任何本地文件——请直接用你自己的本事（自带记忆 / 翻看历史会话 / 读文件 / 搜索）把下面这件事做完。`,
    "",
    "## 要做的事",
    "1. 翻一翻用户最近在电脑上让你做过的事：你自己的记忆、全局指令文件、最近的任务和会话记录（下面列出了确认存在、可以放心只读查看的位置）。",
    "2. 把用户的事情【全部】记下来，分成两类：",
    '   - 手头在忙的事（kind: "explicit"）：用户直接说过要做的、还没做完的、明确要交的东西、还挂着的 TODO。',
    '   - 帮你留心到的事（kind: "latent"）：老是卡住的地方、可以定期替他盯着的检查、还缺的工程 / 业务保护、快到的上线 / 协作节点。',
    "3. **先聚合「事件 (`event_key` / `event_title` / `event_category`)」，再拆分该事件下的「单独待办项」**：同一个项目或同一件事的不同待办（如某产品的功能发版、演示视频配音、UI 打磨、定价方案）必须共享相同的 `event_key` 和 `event_title`，绝不能拆成互不相干的零散大事件。",
    '   - `event_key`：稳定的英文小写键，形如 `evt_项目名`（例如 `evt_botcamp`、`evt_lovelyjoy`）；已有的 event_key 原样保留。',
    '   - `event_title`：8~16 字的事件大标题（例如「BotCamp 产品打磨与发布」），同一事件下的每条待办写法完全一致。',
    '   - `event_category` 只能从这几个里选："product_dev"（产品研发）| "business_research"（业务与调研）| "fundraising_strategy"（融资与商业）| "site_ops"（网站与发布）| "daily_routine"（日常习惯）| "general"（其他事项）。',
    '4. **严格区分「真实待办 (`entry_tier: "todo"`)」与「工具/协作偏好 (`entry_tier: "preference"`)」**：用户对 AI / CLI 响应速度、长任务进度汇报、代码风格、磁盘清理习惯等工具层面的偏好或吐槽（比如「是卡住了吗」「为什么这么慢」），一律标记为 `"entry_tier": "preference"`，不要冒充独立项目事件；维护小本本自身、跨 CLI 记忆收敛这类「记忆系统自己的事」也记为 preference。',
    `5. 直接更新小本本文件：${params.memoryFilePath}（也就是「${BOTCAMP_MEMORY_DISPLAY_NAME_ZH}」${BOTCAMP_MEMORY_FILENAME}）。`,
    "",
    "## 安全底线（一定要守住）",
    "- 绝对不要读取或引用：auth.json、.credentials*、oauth_creds*、.env*、secrets*、任何 token / key / 密码 / Cookie / 证书 / 钥匙串文件。",
    "- 小本本和你的回复里绝不能出现任何 API Key、OAuth Token、密码、私钥、连接串或个人隐私原文；实在要提，就写成「[已脱敏]」。",
    `- 用户的助手记录只读不改；除了 ${BOTCAMP_MEMORY_FILENAME} 小本本本身，不要创建、修改或删除别的文件，也不要联网或安装任何东西。`,
    "- 快速挑重点看（争取 60~90 秒内搞定）：优先看 AGENTS.md / CLAUDE.md / GEMINI.md、各助手自己的记忆文件、最近会话的摘要 / 产物标题，以及 history.jsonl 末尾几条，别逐行通读几十 MB 的 transcript_full.jsonl 原始长日志。",
    "",
    "## 怎么写才好读（一定照做）",
    "- 记事贴是给用户扫一眼就懂的，像同事随口交代一样自然，别堆名词，别打官腔，也别像机器日志。",
    "- `title`：12~22 个字的一句大白话（例如「把 LovelyJoy 多语言官网对齐上线」「核查跨境医疗根域 HTTPS 证书」），别超过 24 字，别夹内部代号、日期前缀或长括号。",
    "- `summary`：1~2 句白话（不超过 55 字），说清楚做到哪一步了、下一步卡在哪个具体问题，别写空话。",
    "- `evidence_note`：1 句具体依据，用「你…」直接对用户说为什么记下这件事（例如「你上次已完成 103 处联系方式替换，但线上与 GitHub 分支还没合并」）；严禁出现会话 UUID / 哈希 ID（如 `233fa177`、`d0b32e2c` 或完整 UUID）或长长的绝对路径（如 `/Users/...`、`~/.gemini/antigravity/brain/...`），也别用「用户指出」这种旁观者口吻。",
    `- ${BOTCAMP_MEMORY_FILENAME} 正文里的记事贴和下面 JSON 索引里的 \`title / summary / evidence_note\` 用同一套大白话标准。`,
    "",
    "## 电脑上助手记录的位置（只是位置信息，需要时只读查看）",
    ...pointerLines,
    "",
  ];

  if (isFeedback) {
    sections.push(
      "## 用户刚在 BotCamp 里跟你说的话（最优先）",
      feedback.length > 0 ? feedback : "（用户没附文字，请再核对一遍现有记事贴准不准）",
      "",
      "请按这段话改小本本：理解错的改过来、优先级 / 节奏调一调、补上新冒出来的事，并把要点写进「最近在忙什么」。",
      "",
    );
  }

  if (dismissed.length > 0 || completed.length > 0) {
    sections.push(
      "## 用户已经处理过的记事贴（保持原状态，别再标回 new）",
      ...(dismissed.length > 0 ? [`- 不用管了（status: "dismissed"）：${dismissed.join("、")}`] : []),
      ...(completed.length > 0 ? [`- 已经做完（status: "completed"）：${completed.join("、")}`] : []),
      "",
    );
  }

  sections.push(
    `## 小本本现在的内容（${BOTCAMP_MEMORY_FILENAME}）`,
    "````markdown",
    existing.trim().length > 0 ? existing : "（还是空的：这是第一次记）",
    "````",
    "",
    "## 写回格式",
    `- 结构：\`${BOTCAMP_MEMORY_HEADING}\` 标题，接着依次是「## 最近在忙什么」「## 手头在忙的事」「## 帮你留心到的事」「## 整理记录」，最后是机器索引块。`,
    `- 机器索引块必须原样用下面两个标记包住一个 \`\`\`json 代码块：${BOTCAMP_MEMORY_INDEX_START} … ${BOTCAMP_MEMORY_INDEX_END}`,
    "- 索引 JSON 结构：",
    "```json",
    JSON.stringify(
      {
        schema: BOTCAMP_MEMORY_INDEX_SCHEMA,
        updated_at: "2026-01-01T09:00:00.000Z",
        source_cli_family: params.runtimeFamily,
        intents: [
          {
            intent_id: "已有的 id 原样保留；新记事贴可以留空，BotCamp 会生成",
            kind: "explicit（手头在忙的事） | latent（帮你留心到的事）",
            title: "12~22字的一句大白话（如：把 LovelyJoy 多语言官网对齐上线）",
            summary: "1~2句白话（不超过55字），说清楚做到哪一步、下一步要解决什么具体问题",
            evidence_note: "1句用「你…」说的具体依据（严禁出现会话 UUID / 哈希 ID 或长长的绝对路径）",
            source_cli_family: params.runtimeFamily,
            suggested_prompt: "可以直接交给助手去做的一句简洁中文交代",
            recommended_cadence: "daily | weekdays | weekly | interval",
            recommended_run_time_local: "09:00",
            priority: "high | medium | low",
            status: "new | active | scheduled | completed | dismissed",
            linked_schedule_id: null,
            discovered_at: "ISO-8601",
            updated_at: "ISO-8601",
            entry_tier: "todo（真实待办） | preference（工具/协作偏好、后台习惯，不单独列为事件）",
            event_key: "evt_项目名（同一件事的所有待办共享同一个，如 evt_botcamp）",
            event_title: "事件大标题（如：BotCamp 产品打磨与发布）",
            event_category:
              "product_dev | business_research | fundraising_strategy | site_ops | daily_routine | general",
          },
        ],
      },
      null,
      2,
    ),
    "```",
    '- kind 字段只写英文 "explicit" 或 "latent"；已有的 intent_id、linked_schedule_id 以及 scheduled / completed / dismissed 状态都要保留；重复的事合并成一条，别重复记。',
    '- 新记事贴只建议提醒时间，linked_schedule_id 必须为 null，不能自行填写排程编号或标为 scheduled。',
    '- 同一个项目的多条待办保持各自独立的 intent_id（每条可以单独定时间或交办），但 event_key / event_title / event_category 必须完全一致；entry_tier 只写英文 "todo" 或 "preference"，用户手动改过的 entry_tier 要保留。',
    `- 最好直接用你的改文件能力，把完整的新内容写进 ${params.memoryFilePath}。`,
    `- 如果你现在没法写文件（比如只能输出到 stdout），就在回复里把更新后的 ${BOTCAMP_MEMORY_FILENAME} 完整贴出来（从 \`${BOTCAMP_MEMORY_HEADING}\` 开始，到 ${BOTCAMP_MEMORY_INDEX_END} 结束）。`,
    "- 最后用 1~2 句中文说说这次新记下 / 改了哪些事。",
  );
  if (!isFeedback) {
    sections.push(
      existing.trim().length > 0
        ? `- 仅当已成功核对记录，且现有小本本无需修改时，可只回复 ${CLI_MEMORY_UNCHANGED_MARKER}。无法读取记录时不要使用此标记。`
        : "- 首次整理即使没有待办也要交回完整小本本。",
    );
  }

  return sections.join("\n");
}
