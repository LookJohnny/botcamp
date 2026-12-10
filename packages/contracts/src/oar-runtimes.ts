/**
 * Canonical catalog of all 18 mainstream local Agent CLIs supported by BotCamp's
 * controlled OAR Host & Local Runner (`@botcamp/contracts`, `@botcamp/oar-host`, `@botcamp/runner`).
 */

export const OAR_RUNTIME_FAMILIES = Object.freeze([
  "antigravity",
  "claude",
  "codex",
  "gemini",
  "cursor",
  "opencode",
  "qwen",
  "kimi",
  "aider",
  "copilot",
  "goose",
  "cline",
  "codebuddy",
  "qoder",
  "factory",
  "grok",
  "dsh",
  "devin",
] as const);

export type OarRuntimeFamily = (typeof OAR_RUNTIME_FAMILIES)[number];

const OAR_RUNTIME_FAMILY_SET: ReadonlySet<string> = new Set<string>(
  OAR_RUNTIME_FAMILIES,
);

export function isOarRuntimeFamily(value: unknown): value is OarRuntimeFamily {
  return typeof value === "string" && OAR_RUNTIME_FAMILY_SET.has(value);
}

export function connectorIdForOarFamily(family: OarRuntimeFamily): string {
  return `oar-${family}-local`;
}

export function parseOarFamilyFromConnectorId(
  connectorId: string,
): OarRuntimeFamily | null {
  const match = /^oar-([a-z0-9_-]+)-local$/i.exec(connectorId.trim());
  if (!match) {
    return null;
  }
  const candidate = (match[1] ?? "").toLowerCase();
  return isOarRuntimeFamily(candidate) ? candidate : null;
}

export interface OarRuntimeCatalogEntry {
  readonly family: OarRuntimeFamily;
  readonly connectorId: string;
  readonly displayName: string;
  readonly shortName: string;
  readonly vendor: string;
  readonly cliCommand: string;
  readonly loginCmd: string;
  readonly installHint: string;
  readonly featured: boolean;
}

export const OAR_RUNTIME_CATALOG: readonly OarRuntimeCatalogEntry[] =
  Object.freeze([
    {
      family: "antigravity",
      connectorId: "oar-antigravity-local",
      displayName: "Antigravity CLI (agy)",
      shortName: "Antigravity",
      vendor: "Google",
      cliCommand: "agy",
      loginCmd: "agy login",
      installHint: "安装 Google Antigravity 并执行 agy login",
      featured: true,
    },
    {
      family: "claude",
      connectorId: "oar-claude-local",
      displayName: "Claude Code (claude)",
      shortName: "Claude Code",
      vendor: "Anthropic",
      cliCommand: "claude",
      loginCmd: "claude auth login",
      installHint: "执行 npm i -g @anthropic-ai/claude-code 后运行 claude auth login",
      featured: true,
    },
    {
      family: "codex",
      connectorId: "oar-codex-local",
      displayName: "Codex CLI (codex)",
      shortName: "Codex",
      vendor: "OpenAI",
      cliCommand: "codex",
      loginCmd: "codex login",
      installHint: "执行 npm i -g @openai/codex 后运行 codex login",
      featured: true,
    },
    {
      family: "gemini",
      connectorId: "oar-gemini-local",
      displayName: "Gemini CLI (gemini)",
      shortName: "Gemini CLI",
      vendor: "Google",
      cliCommand: "gemini",
      loginCmd: "gemini",
      installHint: "执行 npm i -g @google/gemini-cli 后在终端运行 gemini 登录",
      featured: true,
    },
    {
      family: "cursor",
      connectorId: "oar-cursor-local",
      displayName: "Cursor Agent (cursor-agent)",
      shortName: "Cursor Agent",
      vendor: "Cursor",
      cliCommand: "cursor-agent",
      loginCmd: "cursor-agent login",
      installHint: "安装 Cursor Agent CLI 后运行 cursor-agent login",
      featured: true,
    },
    {
      family: "opencode",
      connectorId: "oar-opencode-local",
      displayName: "OpenCode (opencode)",
      shortName: "OpenCode",
      vendor: "OpenCode",
      cliCommand: "opencode",
      loginCmd: "opencode auth login",
      installHint: "执行 npm i -g opencode-ai 后运行 opencode auth login",
      featured: true,
    },
    {
      family: "qwen",
      connectorId: "oar-qwen-local",
      displayName: "Qwen Code (qwen)",
      shortName: "Qwen Code",
      vendor: "Alibaba",
      cliCommand: "qwen",
      loginCmd: "qwen",
      installHint: "执行 npm i -g @qwen-code/qwen-code 后在终端运行 qwen 登录",
      featured: true,
    },
    {
      family: "kimi",
      connectorId: "oar-kimi-local",
      displayName: "Kimi Code (kimi)",
      shortName: "Kimi Code",
      vendor: "Moonshot",
      cliCommand: "kimi",
      loginCmd: "kimi login",
      installHint: "安装 Kimi CLI (uv tool install kimi-cli) 后运行 kimi login",
      featured: true,
    },
    {
      family: "aider",
      connectorId: "oar-aider-local",
      displayName: "Aider (aider)",
      shortName: "Aider",
      vendor: "Aider",
      cliCommand: "aider",
      loginCmd: "aider --help",
      installHint: "执行 uv tool install aider-chat 并配置 ~/.aider.conf.yml 或模型环境变量",
      featured: false,
    },
    {
      family: "copilot",
      connectorId: "oar-copilot-local",
      displayName: "GitHub Copilot CLI (copilot)",
      shortName: "GitHub Copilot",
      vendor: "GitHub",
      cliCommand: "copilot",
      loginCmd: "copilot login",
      installHint: "执行 npm i -g @github/copilot 后运行 copilot login（或 gh auth login）",
      featured: false,
    },
    {
      family: "goose",
      connectorId: "oar-goose-local",
      displayName: "Goose CLI (goose)",
      shortName: "Goose",
      vendor: "Block",
      cliCommand: "goose",
      loginCmd: "goose configure",
      installHint: "执行 brew install block-goose-cli 后运行 goose configure",
      featured: false,
    },
    {
      family: "cline",
      connectorId: "oar-cline-local",
      displayName: "Cline CLI (cline)",
      shortName: "Cline",
      vendor: "Cline",
      cliCommand: "cline",
      loginCmd: "cline auth",
      installHint: "执行 npm i -g cline 后运行 cline auth",
      featured: false,
    },
    {
      family: "codebuddy",
      connectorId: "oar-codebuddy-local",
      displayName: "CodeBuddy Code (codebuddy)",
      shortName: "CodeBuddy",
      vendor: "Tencent",
      cliCommand: "codebuddy",
      loginCmd: "codebuddy login",
      installHint: "执行 npm i -g @tencent-ai/codebuddy-code 后运行 codebuddy login",
      featured: false,
    },
    {
      family: "qoder",
      connectorId: "oar-qoder-local",
      displayName: "Qoder CLI (qodercli)",
      shortName: "Qoder",
      vendor: "Alibaba",
      cliCommand: "qodercli",
      loginCmd: "qodercli login",
      installHint: "安装 Qoder CLI 后运行 qodercli login",
      featured: false,
    },
    {
      family: "factory",
      connectorId: "oar-factory-local",
      displayName: "Factory Droid (droid)",
      shortName: "Factory Droid",
      vendor: "Factory",
      cliCommand: "droid",
      loginCmd: "droid login",
      installHint: "安装 Factory Droid CLI 后运行 droid login",
      featured: false,
    },
    {
      family: "grok",
      connectorId: "oar-grok-local",
      displayName: "Grok CLI (grok)",
      shortName: "Grok CLI",
      vendor: "xAI",
      cliCommand: "grok",
      loginCmd: "grok login",
      installHint: "安装 xAI Grok CLI 后运行 grok login",
      featured: false,
    },
    {
      family: "dsh",
      connectorId: "oar-dsh-local",
      displayName: "DeepSeek CLI (dsh)",
      shortName: "DeepSeek CLI",
      vendor: "DeepSeek",
      cliCommand: "dsh",
      loginCmd: "dsh",
      installHint: "安装 DeepSeek CLI (dsh) 并配置 ~/.dsh/.credentials.yaml 或 DEEPSEEK_API_KEY",
      featured: false,
    },
    {
      family: "devin",
      connectorId: "oar-devin-local",
      displayName: "Devin CLI (devin)",
      shortName: "Devin CLI",
      vendor: "Cognition",
      cliCommand: "devin",
      loginCmd: "devin auth login",
      installHint: "安装 Devin CLI 后运行 devin auth login",
      featured: false,
    },
  ]);

const CATALOG_BY_FAMILY = new Map<OarRuntimeFamily, OarRuntimeCatalogEntry>(
  OAR_RUNTIME_CATALOG.map((entry) => [entry.family, entry]),
);

const CATALOG_BY_CONNECTOR = new Map<string, OarRuntimeCatalogEntry>(
  OAR_RUNTIME_CATALOG.map((entry) => [entry.connectorId, entry]),
);

export function resolveOarRuntimeCatalogEntry(
  familyOrConnectorId: string,
): OarRuntimeCatalogEntry | null {
  const trimmed = familyOrConnectorId.trim().toLowerCase();
  if (isOarRuntimeFamily(trimmed)) {
    return CATALOG_BY_FAMILY.get(trimmed) ?? null;
  }
  const byConnector = CATALOG_BY_CONNECTOR.get(trimmed);
  if (byConnector) {
    return byConnector;
  }
  const parsed = parseOarFamilyFromConnectorId(trimmed);
  if (parsed) {
    return CATALOG_BY_FAMILY.get(parsed) ?? null;
  }
  if (trimmed.includes("agy")) {
    return CATALOG_BY_FAMILY.get("antigravity") ?? null;
  }
  for (const entry of OAR_RUNTIME_CATALOG) {
    if (trimmed.includes(entry.family)) {
      return entry;
    }
  }
  return null;
}
