import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import {
  API_ERROR_CODES,
  BotCampApiError,
  redactBotcampMemorySecrets,
  type CommercialHostOnlyPricingIntel,
  type CommercialProposalDomainIR,
  type CommercialTechnicalRiskIR,
  type CommercialWbsModuleIR,
  type IndustryTemplateKind,
} from "@botcamp/contracts";
import { isSensitiveSecretFile } from "./data-plane-transfer.js";
import { validateSafeSourceProjectDir } from "./managed-workspace.js";

const MAX_MANIFEST_READ_BYTES = 128 * 1024;
const MAX_MEMORY_READ_BYTES = 2 * 1024 * 1024;
const MAX_DIR_ENTRIES_PER_LEVEL = 80;
const MAX_MODULES_PER_ASSET = 12;
const MAX_STACK_TAGS = 14;
const MAX_PITFALL_HITS = 6;

const IGNORED_SCAN_DIRS = new Set<string>([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "vendor",
  "pods",
]);

const MODULE_CONTAINER_DIRS = new Set<string>([
  "src",
  "apps",
  "packages",
  "services",
  "modules",
  "crates",
  "cmd",
  "internal",
  "pkg",
]);

const BLOCKED_PROBE_NAME_RE =
  /(?:^\.env|key|secret|credential|passwd|password|auth\.json|oauth|token|^id_(?:rsa|ed25519|ecdsa|dsa)|\.(?:pem|p12|pfx|jks|kdbx|sqlite|db)$)/i;

const APPROVED_MEMORY_FILENAMES = new Set<string>([
  "memory.md",
  "botcamp_memory.md",
]);

const SOURCE_CODE_SYNTAX_LINE_RE =
  /(?:^\s*(?:import|export|const|let|var|function|class|interface|type|def|fn|pub|package|return)\b|[;{}=]{2,}|=>)/;

const VALID_INDUSTRY_TEMPLATES: readonly IndustryTemplateKind[] = Object.freeze([
  "software_ai",
  "design_creative",
  "consulting_retainer",
  "agency_ops",
]);

const VALID_BUILD_MODES: readonly CommercialWbsModuleIR["build_mode"][] =
  Object.freeze([
    "accelerator_adapt",
    "net_new_custom",
    "third_party_integration",
  ]);

export type ReferenceManifestKind =
  | "package.json"
  | "pyproject.toml"
  | "Cargo.toml"
  | "go.mod";

export interface ReferenceAssetCandidateInput {
  readonly asset_id?: string;
  readonly alias?: string;
  readonly local_path?: string;
  readonly local_dir_hint?: string;
  readonly stack_tags?: readonly string[];
  readonly enabled?: boolean;
}

export interface ProbedReferenceAssetMetadata {
  readonly alias: string;
  readonly probed_on_disk: boolean;
  readonly stack_tags: readonly string[];
  readonly module_names: readonly string[];
  readonly manifest_kinds: readonly ReferenceManifestKind[];
}

export interface MemoryPitfallScanResult {
  readonly pitfall_hits: readonly string[];
  readonly stack_tags: readonly string[];
  readonly floor_minor_hint: number | null;
}

export interface CommercialWbsProbePayload {
  readonly task_id: string | null;
  readonly inquiry_text: string;
  readonly industry_template_kind: IndustryTemplateKind;
  readonly currency: string;
  readonly quoted_total_minor: number | null;
  readonly min_price_floor_minor: number | null;
  readonly day_rate_minor: number | null;
  readonly milestone_count: number;
  readonly reference_assets: readonly ReferenceAssetCandidateInput[];
  readonly existing_memory_markdown: string | null;
}

export interface ProbeReferenceDirectoryOptions {
  readonly alias?: string;
  readonly allowedSourceRoots?: readonly string[];
  readonly homeDir?: string;
  readonly extraStackTags?: readonly string[];
}

export interface ProbeWhitelistedAssetsOptions {
  readonly candidates: readonly ReferenceAssetCandidateInput[];
  readonly fallbackSourceDirs?: readonly (string | null | undefined)[];
  readonly allowedSourceRoots?: readonly string[];
  readonly homeDir?: string;
  readonly memoryFilePath?: string | null;
  readonly fallbackMemoryMarkdown?: string | null;
}

export interface WhitelistedReferenceProbeBundle {
  readonly assets: readonly ProbedReferenceAssetMetadata[];
  readonly combined_stack_tags: readonly string[];
  readonly memory_scan: MemoryPitfallScanResult;
  readonly skipped_blocked_count: number;
}

/**
 * Checks whether any path component (or file content) must be strictly excluded from
 * reference project probing (`.env*`, `*key*`, `*secret*`, `*credentials*`, `id_rsa*`, etc.).
 */
export function isBlockedReferenceProbeEntry(
  relativeOrFullPath: string,
  contentBuffer?: Buffer,
): boolean {
  const normalized = relativeOrFullPath.replace(/\\/g, "/").trim();
  if (normalized.length === 0) {
    return true;
  }
  const segments = normalized
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  if (segments.length === 0) {
    return true;
  }
  for (const seg of segments) {
    if (/^[A-Za-z]:$/.test(seg)) {
      continue;
    }
    if (BLOCKED_PROBE_NAME_RE.test(seg)) {
      return true;
    }
  }
  return isSensitiveSecretFile(normalized, contentBuffer);
}

function normalizeDarwinSystemRootAlias(absPath: string): string {
  const resolved = path.resolve(absPath);
  if (process.platform !== "darwin") {
    return resolved;
  }
  for (const alias of ["/var/", "/tmp/", "/etc/"] as const) {
    if (resolved.startsWith(alias)) {
      const candidate = `/private${resolved}`;
      if (fs.existsSync(`/private${alias.slice(0, -1)}`)) {
        return candidate;
      }
    }
  }
  return resolved;
}

/**
 * Opens a regular UTF-8 text file ONLY after verifying that every ancestor directory
 * component and the target file itself contain zero symlinks, closing both ancestor-symlink
 * redirection and leaf replacement races (`O_NOFOLLOW` + `(dev, ino)` + `realpathSync` parent match).
 */
export function readRegularFileRejectingAncestorSymlinks(
  rawAbsPath: string,
  maxBytes: number,
): string | null {
  if (typeof rawAbsPath !== "string" || rawAbsPath.trim().length === 0) {
    return null;
  }
  const normalizedAbs = normalizeDarwinSystemRootAlias(rawAbsPath.trim());
  const parsed = path.parse(normalizedAbs);
  const relFromRoot = normalizedAbs.slice(parsed.root.length);
  const parts = relFromRoot.split(path.sep).filter((p) => p.length > 0);
  if (parts.length === 0) {
    return null;
  }

  let cursor = parsed.root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cursor = path.join(cursor, parts[i] ?? "");
    try {
      const dirLst = fs.lstatSync(cursor);
      if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) {
        return null;
      }
    } catch {
      return null;
    }
  }

  const parentDir = cursor;
  const leafPath = path.join(parentDir, parts[parts.length - 1] ?? "");
  let leafLst: fs.Stats;
  let fd: number;
  try {
    leafLst = fs.lstatSync(leafPath);
    if (
      !leafLst.isFile() ||
      leafLst.isSymbolicLink() ||
      leafLst.size <= 0 ||
      leafLst.size > maxBytes
    ) {
      return null;
    }
    fd = fs.openSync(
      leafPath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
    );
  } catch {
    return null;
  }

  try {
    // Re-verify parent canonical path after openSync to close ancestor replacement TOCTOU
    const parentReal = fs.realpathSync(parentDir);
    if (parentReal !== parentDir) {
      return null;
    }
    const st = fs.fstatSync(fd);
    if (
      !st.isFile() ||
      st.dev !== leafLst.dev ||
      st.ino !== leafLst.ino ||
      st.size <= 0 ||
      st.size > maxBytes
    ) {
      return null;
    }
    const buf = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < st.size) {
      const n = fs.readSync(fd, buf, offset, st.size - offset, offset);
      if (n <= 0) {
        break;
      }
      offset += n;
    }
    const slice = buf.subarray(0, offset);
    // Reject binary files containing NUL bytes
    if (slice.includes(0)) {
      return null;
    }
    return slice.toString("utf8");
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Scrubs secrets, diagnostic tokens, and raw local filesystem paths (`/...`, `~/...`, `C:/...`, `C:\...`, `../...`)
 * even when adjacent to CJK characters or punctuation, so zero host directory structure leaves the Runner.
 */
export function scrubLocalPathsAndSecrets(
  rawText: string,
  maxLength = 320,
): string {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return "";
  }
  const secretRedacted = redactBotcampMemorySecrets(
    redactSensitiveDiagnostics(rawText),
  );
  const pathScrubbed = secretRedacted
    .replace(/file:\/\/\/[^\s"'`,;)\]}]+/gi, "[本地参考目录]")
    .replace(/[A-Za-z]:[\\/][^\s"'`,;)\]}]*/g, "[本地参考目录]")
    .replace(
      /\\\\[^\s\\/"'`,;)\]}]+\\[^\s\\/"'`,;)\]}]+(?:\\[^\s"'`,;)\]}]*)?/g,
      "[本地参考目录]",
    )
    .replace(/~\/[^\s"'`,;)\]}]+/g, "[本地参考目录]")
    .replace(/(?:\.\.?[\\/])+[^\s"'`,;)\]}]+/g, "[本地参考目录]")
    .replace(
      /\/(?:Users|home|var|private|tmp|opt|etc|Volumes|mnt|srv|root|data|proc|sys|dev|workspace|work|repo|projects?|usr|bin|sbin|lib)(?:\/[^\s"'`,;)\]}]+)+/g,
      "[本地参考目录]",
    )
    .replace(
      /(?<![A-Za-z0-9_.:])\/[A-Za-z0-9_.-]+(?:\/[^\s"'`,;)\]}]+)+/g,
      "[本地参考目录]",
    )
    .replace(
      /(?:^|(?<=[\s("'`：:，,;；[=]))\/[^\s/"'`,;)\]}]+(?:\/[^\s"'`,;)\]}]+)+/g,
      "[本地参考目录]",
    )
    .replace(
      /(?<![A-Za-z0-9_.:])\/(?:Users|home|var|private|tmp|opt|etc|Volumes|mnt|srv|root|data|proc|sys|dev)\b(?:\/[^\s"'`,;)\]}]*)?/g,
      "[本地参考目录]",
    )
    .replace(/\s+/g, " ")
    .trim();
  return pathScrubbed.length > maxLength
    ? `${pathScrubbed.slice(0, maxLength - 1)}…`
    : pathScrubbed;
}

function readBoundedManifestNoFollow(
  probeRootRealDir: string,
  manifestFilename: ReferenceManifestKind,
  maxBytes: number,
): string | null {
  if (isBlockedReferenceProbeEntry(manifestFilename)) {
    return null;
  }
  const absPath = path.join(probeRootRealDir, manifestFilename);
  const text = readRegularFileRejectingAncestorSymlinks(absPath, maxBytes);
  if (text === null) {
    return null;
  }
  if (
    isBlockedReferenceProbeEntry(
      manifestFilename,
      Buffer.from(text, "utf8"),
    )
  ) {
    return null;
  }
  return text;
}

const DEP_TO_STACK_TAG_RULES: readonly {
  readonly pattern: RegExp;
  readonly tag: string;
}[] = Object.freeze([
  { pattern: /\bnext\b/i, tag: "Next.js" },
  { pattern: /\breact\b/i, tag: "React" },
  { pattern: /\bvue\b|\bnuxt\b/i, tag: "Vue" },
  { pattern: /\bsvelte\b/i, tag: "Svelte" },
  { pattern: /\btypescript\b/i, tag: "TypeScript" },
  { pattern: /\btailwindcss\b/i, tag: "TailwindCSS" },
  { pattern: /\bvite\b/i, tag: "Vite" },
  { pattern: /\bfastify\b|\bexpress\b|\b@nestjs\/core\b|\bhono\b|\bkoa\b/i, tag: "Node.js" },
  { pattern: /\bprisma\b|\bdrizzle-orm\b|\btypeorm\b/i, tag: "ORM/Schema" },
  { pattern: /\bpg\b|\bpostgres\b|\bpsycopg\b|\bsqlx\b/i, tag: "PostgreSQL" },
  { pattern: /\bsqlite\b|\bbetter-sqlite3\b/i, tag: "SQLite" },
  { pattern: /\bredis\b|\bioredis\b|\bbullmq\b/i, tag: "Redis/Queue" },
  { pattern: /\bstripe\b/i, tag: "Stripe支付" },
  { pattern: /\bwechat\b|\bweixin\b|\bwx-/i, tag: "微信生态" },
  { pattern: /\bopenai\b|\b@anthropic-ai\b|\blangchain\b|\bai\b|\bllamaindex\b/i, tag: "AI/LLM" },
  { pattern: /\belectron\b|\btauri\b/i, tag: "桌面端" },
  { pattern: /\bplaywright\b|\bvitest\b|\bpytest\b/i, tag: "自动化测试" },
  { pattern: /\bfastapi\b/i, tag: "FastAPI" },
  { pattern: /\bdjango\b|\bflask\b/i, tag: "Python-Web" },
  { pattern: /\btorch\b|\btransformers\b|\bpandas\b/i, tag: "Python数据/AI" },
  { pattern: /\btokio\b|\baxum\b|\bactix-web\b/i, tag: "Rust后端" },
  { pattern: /\bgin-gonic\b|\bgofiber\b|\blabstack\/echo\b|\bgorm\.io\b/i, tag: "Go后端" },
]);

const TEXT_KEYWORD_STACK_RULES: readonly {
  readonly pattern: RegExp;
  readonly tag: string;
}[] = Object.freeze([
  { pattern: /typescript|\bts\b/i, tag: "TypeScript" },
  { pattern: /next\.?js/i, tag: "Next.js" },
  { pattern: /\breact\b/i, tag: "React" },
  { pattern: /\bvue\b|uni-?app|小程序|微信|企微|公众号/i, tag: "微信/小程序" },
  { pattern: /node\.?js|\bfastify\b|\bexpress\b|\bnest(?:js)?\b/i, tag: "Node.js" },
  { pattern: /\bpython\b|\bfastapi\b|\bdjango\b/i, tag: "Python" },
  { pattern: /\brust\b|\btauri\b/i, tag: "Rust" },
  { pattern: /\bgolang\b|go语言|\bgin\b/i, tag: "Go" },
  { pattern: /\bpostgres(?:ql)?\b|\bmysql\b|\bsqlite\b|数据库/i, tag: "关系型数据库" },
  { pattern: /\bagent\b|\bllm\b|大模型|\brag\b|知识库|智能体/i, tag: "AI智能体/RAG" },
  { pattern: /\bcrm\b|\berp\b|\bsaas\b|管理后台|业务工作台/i, tag: "企业业务中台" },
  { pattern: /\bfigma\b|视觉设计|品牌设计|\bvi\b|vi设计|画册|ui设计/i, tag: "品牌与UI设计" },
  { pattern: /商业咨询|陪跑|战略顾问|业务诊断|\bsop\b/i, tag: "商业咨询SOP" },
  { pattern: /代运营|投放|小红书|抖音|私域增长/i, tag: "增长与内容运营" },
]);

const EXTRA_ALLOWLISTED_STACK_TAGS: readonly string[] = Object.freeze([
  "Monorepo",
  "Docker",
  "Python",
  "Rust",
  "Go",
  "Java",
  "Spring Boot",
  "Kotlin",
  "Swift",
  "Flutter",
  "React Native",
  "GraphQL",
  "gRPC",
  "MySQL",
  "MongoDB",
  "Kubernetes",
  "Cloudflare",
  "AI辅助交付",
  "定制方案协作",
]);

const CANONICAL_STACK_TAG_BY_LOWER: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const r of DEP_TO_STACK_TAG_RULES) {
    map.set(r.tag.toLowerCase(), r.tag);
  }
  for (const r of TEXT_KEYWORD_STACK_RULES) {
    map.set(r.tag.toLowerCase(), r.tag);
  }
  for (const tag of EXTRA_ALLOWLISTED_STACK_TAGS) {
    map.set(tag.toLowerCase(), tag);
  }
  return map;
})();

export function extractCanonicalStackTagsFromText(
  rawText: string,
  seedTags: readonly string[] = [],
  maxTags = MAX_STACK_TAGS,
): readonly string[] {
  const out: string[] = [];
  const seenLower = new Set<string>();
  const pushCanonicalTag = (canonical: string): void => {
    const lower = canonical.toLowerCase();
    if (seenLower.has(lower) || out.length >= maxTags) {
      return;
    }
    seenLower.add(lower);
    out.push(canonical);
  };

  for (const seed of seedTags) {
    if (typeof seed !== "string") {
      continue;
    }
    const trimmed = seed.replace(/^[#\s]+|[#\s]+$/g, "").trim();
    if (trimmed.length < 2) {
      continue;
    }
    const exactCanonical = CANONICAL_STACK_TAG_BY_LOWER.get(
      trimmed.toLowerCase(),
    );
    if (exactCanonical !== undefined) {
      pushCanonicalTag(exactCanonical);
      continue;
    }
    // Never accept raw unvalidated strings (which could contain paths like C:/work/client);
    // only map through known canonical rules if the seed has no path separators/colons.
    if (/[\\/:~]|(?:\.\.)/.test(trimmed)) {
      continue;
    }
    for (const rule of DEP_TO_STACK_TAG_RULES) {
      if (rule.pattern.test(trimmed)) {
        pushCanonicalTag(rule.tag);
      }
    }
    for (const rule of TEXT_KEYWORD_STACK_RULES) {
      if (rule.pattern.test(trimmed)) {
        pushCanonicalTag(rule.tag);
      }
    }
  }

  for (const rule of DEP_TO_STACK_TAG_RULES) {
    if (rule.pattern.test(rawText)) {
      pushCanonicalTag(rule.tag);
    }
  }
  for (const rule of TEXT_KEYWORD_STACK_RULES) {
    if (rule.pattern.test(rawText)) {
      pushCanonicalTag(rule.tag);
    }
  }
  return Object.freeze(out);
}

function sanitizeAliasName(rawAlias: string, fallbackLabel: string): string {
  const cleaned = scrubLocalPathsAndSecrets(rawAlias, 48)
    .replace(/^@[^/]+\//, "")
    .replace(/[^\p{L}\p{N}_ .·()-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "")
    .trim();
  if (
    cleaned.length >= 2 &&
    !cleaned.includes("REDACTED") &&
    !cleaned.includes("本地参考目录")
  ) {
    return cleaned;
  }
  return fallbackLabel;
}

function sanitizeModuleIdentifier(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (
    trimmed.length < 2 ||
    trimmed.length > 36 ||
    trimmed.startsWith(".") ||
    IGNORED_SCAN_DIRS.has(trimmed) ||
    isBlockedReferenceProbeEntry(trimmed)
  ) {
    return null;
  }
  if (!/^[\p{L}\p{N}_-]+$/u.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function assertNoBlockedProbeSegmentsInDirectoryPath(dirPath: string): void {
  const resolved = normalizeDarwinSystemRootAlias(dirPath);
  const sysTmp = normalizeDarwinSystemRootAlias(os.tmpdir());
  // If located inside OS temp dir, check all segments below os.tmpdir(); otherwise check every path component!
  const relToTmp = path.relative(sysTmp, resolved);
  const pathToCheck =
    relToTmp !== "" && !relToTmp.startsWith("..") && !path.isAbsolute(relToTmp)
      ? relToTmp
      : resolved;
  if (isBlockedReferenceProbeEntry(pathToCheck)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      "Reference directory path contains a blocked sensitive component (.env*, *key*, *secret*, *credentials*, id_rsa).",
    );
  }
}

/**
 * Read-only, secret-proof probe of a single whitelisted local reference directory.
 * - Enforces `.env*`, `*key*`, `*secret*`, `*credentials*`, `id_rsa` exclusion on every path component BEFORE touching disk.
 * - Validates path safety via `validateSafeSourceProjectDir` (blocking `$HOME`, `.ssh`, `.botcamp`, `/etc`, and roots outside `allowedSourceRoots`).
 * - Inspects ONLY safe manifest files (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`) and top-level directory module names.
 * - NEVER opens `.env*`, `*key*`, `*secret*`, `*credentials*`, `id_rsa`, or any source code file!
 */
export function probeReferenceAssetDirectory(
  rawDir: string,
  options?: ProbeReferenceDirectoryOptions,
): ProbedReferenceAssetMetadata {
  const trimmedRaw = rawDir.trim();
  if (trimmedRaw.length > 0 && !trimmedRaw.includes("\0")) {
    assertNoBlockedProbeSegmentsInDirectoryPath(trimmedRaw);
  }
  const safeRealDir = validateSafeSourceProjectDir(rawDir, {
    ...(options?.allowedSourceRoots !== undefined
      ? { allowedSourceRoots: options.allowedSourceRoots }
      : {}),
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    requireExists: true,
  });
  assertNoBlockedProbeSegmentsInDirectoryPath(safeRealDir);

  const stackTagSet: string[] = [];
  const seenTagLower = new Set<string>();
  const addStackTag = (tag: string): void => {
    for (const canonical of extractCanonicalStackTagsFromText("", [tag])) {
      if (stackTagSet.length >= MAX_STACK_TAGS) {
        return;
      }
      const key = canonical.toLowerCase();
      if (!seenTagLower.has(key)) {
        seenTagLower.add(key);
        stackTagSet.push(canonical);
      }
    }
  };

  for (const extra of options?.extraStackTags ?? []) {
    if (typeof extra === "string") {
      addStackTag(extra);
    }
  }

  const manifestKinds: ReferenceManifestKind[] = [];
  let manifestPkgName = "";

  // 1. package.json (extract dependency names only — never scripts or config secrets)
  const pkgText = readBoundedManifestNoFollow(
    safeRealDir,
    "package.json",
    MAX_MANIFEST_READ_BYTES,
  );
  if (pkgText !== null) {
    manifestKinds.push("package.json");
    try {
      const pkg = JSON.parse(pkgText) as Record<string, unknown>;
      if (typeof pkg["name"] === "string") {
        manifestPkgName = pkg["name"];
      }
      if (Array.isArray(pkg["workspaces"])) {
        addStackTag("Monorepo");
      }
      const depNames: string[] = [];
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
      ] as const) {
        const map = pkg[field];
        if (map !== null && typeof map === "object" && !Array.isArray(map)) {
          depNames.push(...Object.keys(map as Record<string, unknown>).slice(0, 120));
        }
      }
      if (depNames.length > 0) {
        addStackTag("Node.js");
        const joinedDeps = depNames.join(" ");
        for (const rule of DEP_TO_STACK_TAG_RULES) {
          if (rule.pattern.test(joinedDeps)) {
            addStackTag(rule.tag);
          }
        }
      }
    } catch {
      addStackTag("Node.js");
    }
  }

  // 2. pyproject.toml
  const pyText = readBoundedManifestNoFollow(
    safeRealDir,
    "pyproject.toml",
    MAX_MANIFEST_READ_BYTES,
  );
  if (pyText !== null) {
    manifestKinds.push("pyproject.toml");
    addStackTag("Python");
    // Match known Python dependency identifiers only (never echo raw lines)
    for (const rule of DEP_TO_STACK_TAG_RULES) {
      if (rule.pattern.test(pyText)) {
        addStackTag(rule.tag);
      }
    }
  }

  // 3. Cargo.toml
  const cargoText = readBoundedManifestNoFollow(
    safeRealDir,
    "Cargo.toml",
    MAX_MANIFEST_READ_BYTES,
  );
  if (cargoText !== null) {
    manifestKinds.push("Cargo.toml");
    addStackTag("Rust");
    for (const rule of DEP_TO_STACK_TAG_RULES) {
      if (rule.pattern.test(cargoText)) {
        addStackTag(rule.tag);
      }
    }
  }

  // 4. go.mod
  const goModText = readBoundedManifestNoFollow(
    safeRealDir,
    "go.mod",
    MAX_MANIFEST_READ_BYTES,
  );
  if (goModText !== null) {
    manifestKinds.push("go.mod");
    addStackTag("Go");
    for (const rule of DEP_TO_STACK_TAG_RULES) {
      if (rule.pattern.test(goModText)) {
        addStackTag(rule.tag);
      }
    }
  }

  // 5. Shallow directory module structure (max depth 2 inside module containers; zero file reads!)
  const moduleNames: string[] = [];
  const seenModules = new Set<string>();
  const pushModule = (candidate: string): void => {
    const clean = sanitizeModuleIdentifier(candidate);
    if (clean === null || moduleNames.length >= MAX_MODULES_PER_ASSET) {
      return;
    }
    const lower = clean.toLowerCase();
    if (!seenModules.has(lower)) {
      seenModules.add(lower);
      moduleNames.push(clean);
    }
  };

  try {
    const rootEntries = fs
      .readdirSync(safeRealDir, { withFileTypes: true })
      .slice(0, MAX_DIR_ENTRIES_PER_LEVEL)
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of rootEntries) {
      if (entry.name === "pnpm-workspace.yaml") {
        addStackTag("Monorepo");
        continue;
      }
      if (entry.name === "Dockerfile" || entry.name === "docker-compose.yml") {
        addStackTag("Docker");
        continue;
      }
      if (entry.name === "tsconfig.json") {
        addStackTag("TypeScript");
        continue;
      }
      if (
        IGNORED_SCAN_DIRS.has(entry.name) ||
        entry.name.startsWith(".") ||
        isBlockedReferenceProbeEntry(entry.name)
      ) {
        continue;
      }
      const childAbs = path.join(safeRealDir, entry.name);
      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(childAbs);
      } catch {
        continue;
      }
      if (childStat.isSymbolicLink() || !childStat.isDirectory()) {
        continue;
      }

      if (MODULE_CONTAINER_DIRS.has(entry.name)) {
        try {
          const subEntries = fs
            .readdirSync(childAbs, { withFileTypes: true })
            .slice(0, MAX_DIR_ENTRIES_PER_LEVEL)
            .sort((a, b) => a.name.localeCompare(b.name));
          for (const sub of subEntries) {
            if (
              sub.name.startsWith(".") ||
              IGNORED_SCAN_DIRS.has(sub.name) ||
              isBlockedReferenceProbeEntry(sub.name)
            ) {
              continue;
            }
            const subAbs = path.join(childAbs, sub.name);
            try {
              const subSt = fs.lstatSync(subAbs);
              if (!subSt.isSymbolicLink() && subSt.isDirectory()) {
                pushModule(sub.name);
              }
            } catch {
              // Ignore transient stat error
            }
          }
        } catch {
          // Ignore unreadable subdir
        }
      } else {
        pushModule(entry.name);
      }
    }
  } catch {
    // Directory listing failed; keep manifest-derived metadata
  }

  const dirBaseName = path.basename(safeRealDir);
  const resolvedAlias = sanitizeAliasName(
    options?.alias?.trim() || manifestPkgName || dirBaseName,
    "参考底座工程",
  );

  return Object.freeze({
    alias: resolvedAlias,
    probed_on_disk: true,
    stack_tags: Object.freeze(stackTagSet),
    module_names: Object.freeze(moduleNames),
    manifest_kinds: Object.freeze(manifestKinds),
  });
}

const PITFALL_LINE_RE =
  /(?:踩坑|教训|红线|避坑|坑点|风险|前置条件|明确不含|范围边界|不含|延期|审核|备案|第三方接口|合规|切忌|务必|注意|pitfall|caveat|redline)/i;

function isApprovedMemoryFilePath(absCandidate: string): boolean {
  const baseName = path.basename(absCandidate).toLowerCase();
  if (!APPROVED_MEMORY_FILENAMES.has(baseName)) {
    return false;
  }
  const normalized = normalizeDarwinSystemRootAlias(absCandidate);
  const sysTmp = normalizeDarwinSystemRootAlias(os.tmpdir());
  const relToTmp = path.relative(sysTmp, normalized);
  const checkTarget =
    relToTmp !== "" && !relToTmp.startsWith("..") && !path.isAbsolute(relToTmp)
      ? relToTmp
      : normalized;
  const segments = checkTarget
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s.length > 0 && s !== ".botcamp" && s !== ".botcamp-memory");
  for (const seg of segments) {
    if (/^[A-Za-z]:$/.test(seg)) {
      continue;
    }
    if (BLOCKED_PROBE_NAME_RE.test(seg)) {
      return false;
    }
  }
  return true;
}

/**
 * Scans `~/.botcamp/MEMORY.md` (or fallback memory markdown) for historical delivery pitfalls,
 * commercial redlines, and stack tags — strictly rejecting non-memory files, blocked paths,
 * ancestor symlinks, and source-code lines while scrubbing all secrets and local paths.
 */
export function scanMemoryPitfallsAndContext(params: {
  readonly memoryFilePath?: string | null;
  readonly fallbackMemoryMarkdown?: string | null;
  readonly homeDir?: string;
}): MemoryPitfallScanResult {
  const home = params.homeDir ?? os.homedir();
  const candidatePath =
    params.memoryFilePath && params.memoryFilePath.trim().length > 0
      ? path.resolve(params.memoryFilePath.trim())
      : path.join(home, ".botcamp", "MEMORY.md");

  let markdown = "";
  const diskText = isApprovedMemoryFilePath(candidatePath)
    ? readRegularFileRejectingAncestorSymlinks(
        candidatePath,
        MAX_MEMORY_READ_BYTES,
      )
    : null;

  if (diskText !== null && diskText.trim().length > 0) {
    markdown = diskText;
  } else if (
    typeof params.fallbackMemoryMarkdown === "string" &&
    params.fallbackMemoryMarkdown.trim().length > 0
  ) {
    markdown = params.fallbackMemoryMarkdown.slice(0, MAX_MEMORY_READ_BYTES);
  }

  if (markdown.trim().length === 0) {
    return Object.freeze({
      pitfall_hits: Object.freeze([]),
      stack_tags: Object.freeze([]),
      floor_minor_hint: null,
    });
  }

  // Strip machine JSON index and fenced code blocks before scanning human notes
  const withoutIndex = markdown
    .replace(
      /<!--\s*BOTCAMP_MEMORY_INDEX_START\s*-->[\s\S]*?(?:<!--\s*BOTCAMP_MEMORY_INDEX_END\s*-->|$)/gi,
      "",
    )
    .replace(/```[\s\S]*?```/g, "");

  let floorMinorHint: number | null = null;
  const floorMatch =
    /(?:最低起接门槛|起接底价|min_price_floor)[^\d¥￥$]{0,16}[¥￥$]?\s*(\d+(?:\.\d+)?)\s*(万)?/i.exec(
      withoutIndex,
    );
  if (floorMatch?.[1]) {
    const num = Number(floorMatch[1]);
    if (Number.isFinite(num) && num > 0) {
      const yuan = floorMatch[2] === "万" ? num * 10_000 : num;
      floorMinorHint = Math.round(yuan * 100);
    }
  }

  const FLOOR_PRICE_LINE_RE =
    /(?:最低起接|起接门槛|起接底价|报价底线|底价|保留价|min[_-]?price[_-]?floor|price[_-]?floor|reserve[_-]?price|低于\s*[¥￥$]?\s*\d[\d,.]*\s*(?:万|元|k|w)?[^，。；\n]*不接)/i;

  const pitfalls: string[] = [];
  const seenPitfalls = new Set<string>();
  for (const rawLine of withoutIndex.replace(/\r\n?/g, "\n").split("\n")) {
    // Reject or scrub private floor-price lines BEFORE stripping underscores/markdown formatting!
    if (FLOOR_PRICE_LINE_RE.test(rawLine)) {
      continue;
    }
    const line = rawLine
      .replace(/^\s*[-*>\d.)]+\s*(?:\[[ xX]\]\s*)?/, "")
      .replace(/[`*_~]/g, "")
      .trim();
    if (
      line.length < 6 ||
      line.startsWith("#") ||
      line.startsWith("<!--") ||
      SOURCE_CODE_SYNTAX_LINE_RE.test(line) ||
      FLOOR_PRICE_LINE_RE.test(line) ||
      !PITFALL_LINE_RE.test(line)
    ) {
      continue;
    }
    const cleaned = scrubLocalPathsAndSecrets(line, 110);
    if (
      cleaned.length < 6 ||
      cleaned.includes("[REDACTED") ||
      seenPitfalls.has(cleaned)
    ) {
      continue;
    }
    seenPitfalls.add(cleaned);
    pitfalls.push(cleaned);
    if (pitfalls.length >= MAX_PITFALL_HITS) {
      break;
    }
  }

  const stackTags = extractCanonicalStackTagsFromText(withoutIndex);

  return Object.freeze({
    pitfall_hits: Object.freeze(pitfalls),
    stack_tags: stackTags,
    floor_minor_hint: floorMinorHint,
  });
}

/**
 * Probes all whitelisted reference assets + `MEMORY.md` pitfalls safely.
 * Blocks/skips any directory failing `validateSafeSourceProjectDir` without crashing the job.
 */
export function probeWhitelistedReferenceAssets(
  options: ProbeWhitelistedAssetsOptions,
): WhitelistedReferenceProbeBundle {
  const probedAssets: ProbedReferenceAssetMetadata[] = [];
  const seenAliases = new Set<string>();
  const seenResolvedDirs = new Set<string>();
  let skippedBlockedCount = 0;

  const tryProbePath = (
    rawPath: string | undefined,
    alias?: string,
    seedTags?: readonly string[],
  ): "probed" | "missing" | "blocked" => {
    const trimmed = rawPath?.trim() ?? "";
    if (trimmed.length === 0 || trimmed.includes("*")) {
      return "missing";
    }
    try {
      assertNoBlockedProbeSegmentsInDirectoryPath(trimmed);
      const checked = validateSafeSourceProjectDir(trimmed, {
        ...(options.allowedSourceRoots !== undefined
          ? { allowedSourceRoots: options.allowedSourceRoots }
          : {}),
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        requireExists: true,
      });
      assertNoBlockedProbeSegmentsInDirectoryPath(checked);
      if (seenResolvedDirs.has(checked)) {
        return "probed";
      }
      seenResolvedDirs.add(checked);
      const meta = probeReferenceAssetDirectory(checked, {
        ...(alias !== undefined ? { alias } : {}),
        ...(options.allowedSourceRoots !== undefined
          ? { allowedSourceRoots: options.allowedSourceRoots }
          : {}),
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        ...(seedTags !== undefined ? { extraStackTags: seedTags } : {}),
      });
      seenAliases.add(meta.alias.toLowerCase());
      probedAssets.push(meta);
      return "probed";
    } catch (err) {
      if (
        err instanceof BotCampApiError &&
        err.code === API_ERROR_CODES.NOT_FOUND
      ) {
        return "missing";
      }
      skippedBlockedCount += 1;
      return "blocked";
    }
  };

  for (const item of options.candidates) {
    if (item.enabled === false) {
      continue;
    }
    const candidatePath = item.local_path?.trim() || item.local_dir_hint?.trim();
    const probeStatus = tryProbePath(candidatePath, item.alias, item.stack_tags);
    if (probeStatus === "missing" && item.alias && item.alias.trim().length > 0) {
      const safeAlias = sanitizeAliasName(item.alias, "历史参考案例");
      if (!seenAliases.has(safeAlias.toLowerCase())) {
        seenAliases.add(safeAlias.toLowerCase());
        probedAssets.push(
          Object.freeze({
            alias: safeAlias,
            probed_on_disk: false,
            stack_tags: extractCanonicalStackTagsFromText(
              (item.stack_tags ?? []).join(" "),
              item.stack_tags ?? [],
            ),
            module_names: Object.freeze([]),
            manifest_kinds: Object.freeze([]),
          }),
        );
      }
    }
  }

  for (const fallbackDir of options.fallbackSourceDirs ?? []) {
    if (typeof fallbackDir === "string" && fallbackDir.trim().length > 0) {
      tryProbePath(fallbackDir);
    }
  }

  const memoryScan = scanMemoryPitfallsAndContext({
    ...(options.memoryFilePath !== undefined
      ? { memoryFilePath: options.memoryFilePath }
      : {}),
    ...(options.fallbackMemoryMarkdown !== undefined
      ? { fallbackMemoryMarkdown: options.fallbackMemoryMarkdown }
      : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });

  const combinedTags = extractCanonicalStackTagsFromText(
    "",
    [
      ...probedAssets.flatMap((a) => a.stack_tags),
      ...memoryScan.stack_tags,
    ],
    MAX_STACK_TAGS,
  );

  return Object.freeze({
    assets: Object.freeze(probedAssets),
    combined_stack_tags: combinedTags,
    memory_scan: memoryScan,
    skipped_blocked_count: skippedBlockedCount,
  });
}

export function inferIndustryTemplateKind(
  rawKind: unknown,
  inquiryText: string,
): IndustryTemplateKind {
  if (
    typeof rawKind === "string" &&
    (VALID_INDUSTRY_TEMPLATES as readonly string[]).includes(rawKind)
  ) {
    return rawKind as IndustryTemplateKind;
  }
  if (/(?:视觉|品牌|vi设计|画册|海报|logo|插画|包装设计|figma)/i.test(inquiryText)) {
    return "design_creative";
  }
  if (/(?:代运营|账号运营|小红书|抖音|投放|达人种草|直播运营|私域增长)/i.test(inquiryText)) {
    return "agency_ops";
  }
  if (/(?:商业咨询|战略顾问|组织诊断|常年顾问|年度陪跑|合规咨询|融资顾问)/i.test(inquiryText)) {
    return "consulting_retainer";
  }
  return "software_ai";
}

/**
 * Parses `job.wbs_probe_payload_json` (with fallback to `job.prompt` and `job.source_project_dir`)
 * into a normalized `CommercialWbsProbePayload`.
 */
export function parseCommercialWbsProbePayload(
  rawJson: string | null | undefined,
  fallbackPrompt: string,
  fallbackSourceDir?: string | null,
): CommercialWbsProbePayload {
  let obj: Record<string, unknown> = {};
  if (typeof rawJson === "string" && rawJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  }

  const pickStr = (...keys: readonly string[]): string => {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === "string" && val.trim().length > 0) {
        return val.trim();
      }
    }
    return "";
  };

  const pickPositiveInt = (...keys: readonly string[]): number | null => {
    for (const k of keys) {
      const val = obj[k];
      if (typeof val === "number" && Number.isFinite(val) && val > 0) {
        return Math.round(val);
      }
    }
    return null;
  };

  const inquiryText =
    pickStr(
      "client_inquiry",
      "inquiry_text",
      "raw_inquiry",
      "requirement_summary",
      "goal",
      "task_goal",
      "prompt",
      "title",
    ) || fallbackPrompt.trim() || "企业定制业务系统与交付服务";

  const industryKind = inferIndustryTemplateKind(
    obj["industry_template_kind"] ?? obj["industry_kind"],
    inquiryText,
  );

  const rawCurrency = pickStr("currency").toUpperCase();
  const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : "CNY";

  const splitsArr = Array.isArray(obj["payment_splits_pct"])
    ? (obj["payment_splits_pct"] as unknown[])
    : null;
  const rawMilestoneCount =
    pickPositiveInt("milestone_count") ??
    (splitsArr && splitsArr.length >= 2 ? splitsArr.length : 3);
  const milestoneCount = Math.min(6, Math.max(2, rawMilestoneCount));

  const candidates: ReferenceAssetCandidateInput[] = [];
  if (Array.isArray(obj["reference_assets"])) {
    for (const rawAsset of obj["reference_assets"] as unknown[]) {
      if (rawAsset === null || typeof rawAsset !== "object" || Array.isArray(rawAsset)) {
        continue;
      }
      const a = rawAsset as Record<string, unknown>;
      const localPath =
        typeof a["local_path"] === "string"
          ? a["local_path"]
          : typeof a["path"] === "string"
            ? a["path"]
            : typeof a["directory"] === "string"
              ? a["directory"]
              : undefined;
      const localDirHint =
        typeof a["local_dir_hint"] === "string" ? a["local_dir_hint"] : undefined;
      const alias = typeof a["alias"] === "string" ? a["alias"] : undefined;
      const stackTags = Array.isArray(a["stack_tags"])
        ? (a["stack_tags"] as unknown[]).filter(
            (t): t is string => typeof t === "string" && t.trim().length > 0,
          )
        : undefined;
      candidates.push(
        Object.freeze({
          ...(typeof a["asset_id"] === "string" ? { asset_id: a["asset_id"] } : {}),
          ...(alias !== undefined ? { alias } : {}),
          ...(localPath !== undefined ? { local_path: localPath } : {}),
          ...(localDirHint !== undefined ? { local_dir_hint: localDirHint } : {}),
          ...(stackTags !== undefined ? { stack_tags: stackTags } : {}),
          ...(typeof a["enabled"] === "boolean" ? { enabled: a["enabled"] } : {}),
        }),
      );
    }
  }
  if (Array.isArray(obj["reference_dirs"])) {
    for (const d of obj["reference_dirs"] as unknown[]) {
      if (typeof d === "string" && d.trim().length > 0) {
        candidates.push(Object.freeze({ local_path: d.trim() }));
      }
    }
  }
  const payloadSourceDir = pickStr("source_project_dir");
  if (payloadSourceDir.length > 0) {
    candidates.push(Object.freeze({ local_path: payloadSourceDir }));
  }
  if (fallbackSourceDir && fallbackSourceDir.trim().length > 0) {
    candidates.push(Object.freeze({ local_path: fallbackSourceDir.trim() }));
  }

  const existingMemory =
    pickStr("existing_memory_markdown", "memory_markdown") || null;

  return Object.freeze({
    task_id: pickStr("task_id") || null,
    inquiry_text: inquiryText.slice(0, 8_000),
    industry_template_kind: industryKind,
    currency,
    quoted_total_minor: pickPositiveInt("quoted_total_minor", "base_total_minor"),
    min_price_floor_minor: pickPositiveInt("min_price_floor_minor", "floor_minor"),
    day_rate_minor: pickPositiveInt("day_rate_minor"),
    milestone_count: milestoneCount,
    reference_assets: Object.freeze(candidates),
    existing_memory_markdown: existingMemory,
  });
}

function defaultDayRateMinorForCurrency(
  currency: string,
  industry: IndustryTemplateKind,
): number {
  const isUsdLike = currency === "USD" || currency === "EUR" || currency === "GBP";
  if (isUsdLike) {
    return industry === "consulting_retainer" ? 80_000 : 60_000;
  }
  if (industry === "consulting_retainer") {
    return 400_000; // ¥4,000 / person-day
  }
  if (industry === "design_creative" || industry === "agency_ops") {
    return 240_000; // ¥2,400 / person-day
  }
  return 300_000; // ¥3,000 / person-day
}

/**
 * Deterministic, neuro-symbolic baseline/fallback generator producing a strict
 * `CommercialProposalDomainIR` (`schema: "botcamp.commercial_wbs_ir.v1"`) grounded in
 * local probed reference assets, `MEMORY.md` pitfalls, and industry template vocabulary.
 */
export function buildDeterministicCommercialDomainIR(params: {
  readonly payload: CommercialWbsProbePayload;
  readonly probeBundle: WhitelistedReferenceProbeBundle;
}): CommercialProposalDomainIR {
  const { payload, probeBundle } = params;
  const industry = payload.industry_template_kind;
  const inquiry = payload.inquiry_text;
  const probedAliases = probeBundle.assets.map((a) => a.alias);
  const hasAccelerators = probeBundle.assets.length > 0;
  const allModules = probeBundle.assets.flatMap((a) => a.module_names).slice(0, 6);
  const stackSummary =
    probeBundle.combined_stack_tags.length > 0
      ? probeBundle.combined_stack_tags.slice(0, 6).join(" / ")
      : industry === "design_creative"
        ? "品牌视觉规范 / Figma 组件资产库"
        : industry === "consulting_retainer"
          ? "业务诊断模型 / 战略落地 SOP"
          : industry === "agency_ops"
            ? "内容排期矩阵 / 转化归因看板"
            : "TypeScript / 模块化服务端与前端底座";

  const hasThirdPartyIntegration =
    /(?:微信|企微|小程序|公众号|支付|stripe|erp|crm|飞书|钉钉|sso|对接|同步|第三方|api)/i.test(
      inquiry,
    );

  const provenAccelerators: string[] = [];
  for (const asset of probeBundle.assets.slice(0, 4)) {
    const tagNote =
      asset.stack_tags.length > 0
        ? `（技术栈：${asset.stack_tags.slice(0, 5).join("、")}）`
        : "";
    const modNote =
      asset.module_names.length > 0
        ? `，可复用模块结构：${asset.module_names.slice(0, 4).join("、")}`
        : "";
    provenAccelerators.push(
      scrubLocalPathsAndSecrets(
        `参考底座「${asset.alias}」${tagNote}${modNote}`,
        140,
      ),
    );
  }
  if (provenAccelerators.length === 0) {
    provenAccelerators.push(
      industry === "design_creative"
        ? "标准化视觉栅格、色彩令牌与多终端延展源文件母版"
        : industry === "consulting_retainer"
          ? "结构化业务访谈问卷、经营指标诊断框架与阶段复盘模板"
          : industry === "agency_ops"
            ? "标准化选题日历、多渠道内容审校流与投放转化复盘看板"
            : "成熟权限认证、状态机流转与自动化测试工程骨架",
    );
  }

  const clampMilestone = (idx: number): number =>
    Math.min(payload.milestone_count, Math.max(1, idx));

  let wbsModules: CommercialWbsModuleIR[];
  if (industry === "design_creative") {
    wbsModules = [
      {
        module_id: "wbs_design_direction",
        milestone_index: clampMilestone(1),
        title_zh: "品牌调性勘定与核心视觉概念提案",
        deliverable_zh: "视觉情绪板、核心主视觉方向稿（2 套比选）及字体色彩规范定义",
        acceptance_std_zh: "甲方书面确认唯一深化视觉方向与基础色彩/字体规范",
        estimated_days: hasAccelerators ? 4 : 5,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
      {
        module_id: "wbs_design_system",
        milestone_index: clampMilestone(2),
        title_zh: "核心载体精细化设计与组件系统延展",
        deliverable_zh: "全套核心页面/物料高保真设计稿、响应式栅格与交互状态规范",
        acceptance_std_zh: "覆盖约定交付清单全部核心画面，视觉一致性通过阶段评审",
        estimated_days: 7,
        build_mode: "net_new_custom",
      },
      {
        module_id: "wbs_design_handover",
        milestone_index: clampMilestone(payload.milestone_count),
        title_zh: "生产级设计源文件整理与视觉规范手册移交",
        deliverable_zh: "分层矢量/Figma 设计源文件包、切图资产清单与品牌视觉应用指南",
        acceptance_std_zh: "源文件图层命名规范、印刷/开发导出参数核验无误并签收归档",
        estimated_days: 3,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
    ];
  } else if (industry === "consulting_retainer") {
    wbsModules = [
      {
        module_id: "wbs_consult_diagnosis",
        milestone_index: clampMilestone(1),
        title_zh: "经营现状深度访谈与核心瓶颈诊断",
        deliverable_zh: "关键干系人访谈纪要、业务漏斗数据拆解与《核心问题诊断报告》",
        acceptance_std_zh: "完成约定场次深度访谈并经决策层确认诊断结论与优先级",
        estimated_days: 5,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
      {
        module_id: "wbs_consult_blueprint",
        milestone_index: clampMilestone(2),
        title_zh: "专项增长/转型路线图与可执行 SOP 设计",
        deliverable_zh: "阶段目标拆解路线图、跨部门协同流程 SOP 与关键指标看板口径",
        acceptance_std_zh: "方案具备明确责任人、里程碑考核口径与可落地执行手册",
        estimated_days: 7,
        build_mode: "net_new_custom",
      },
      {
        module_id: "wbs_consult_enablement",
        milestone_index: clampMilestone(payload.milestone_count),
        title_zh: "团队宣贯工作坊与首轮陪跑复盘移交",
        deliverable_zh: "核心团队落地宣贯培训、首轮执行纠偏备忘录与战略陪跑 SOP 归档包",
        acceptance_std_zh: "完成专项工作坊交付并通过阶段经营复盘确认收口",
        estimated_days: 4,
        build_mode: "net_new_custom",
      },
    ];
  } else if (industry === "agency_ops") {
    wbsModules = [
      {
        module_id: "wbs_ops_positioning",
        milestone_index: clampMilestone(1),
        title_zh: "账号/渠道定位校准与首月内容排期矩阵",
        deliverable_zh: "人设与栏目视觉规范、核心选题库及双周精细化内容发布日历",
        acceptance_std_zh: "甲方确认栏目方向、合规词库边界与首批次执行排期表",
        estimated_days: hasAccelerators ? 4 : 5,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
      {
        module_id: "wbs_ops_execution",
        milestone_index: clampMilestone(2),
        title_zh: "多模态内容生产发布与活动/投放协同执行",
        deliverable_zh: "约定频次图文/视频成片制作、后台定时发布及评论私信SOP承接配置",
        acceptance_std_zh: "按期保质完成约定篇数/场次上线，素材审校流程零违规",
        estimated_days: 10,
        build_mode: hasThirdPartyIntegration
          ? "third_party_integration"
          : "net_new_custom",
      },
      {
        module_id: "wbs_ops_retrospective",
        milestone_index: clampMilestone(payload.milestone_count),
        title_zh: "渠道转化归因复盘与增长资产沉淀移交",
        deliverable_zh: "周期曝光/互动/线索转化复盘报告、高转化话术库与运营排期归档包",
        acceptance_std_zh: "数据口径真实可溯源，完成下阶段优化建议汇报与素材资产移交",
        estimated_days: 3,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
    ];
  } else {
    const accelDetail =
      allModules.length > 0
        ? `（复用成熟模块底座：${allModules.slice(0, 3).join("、")}）`
        : "";
    wbsModules = [
      {
        module_id: "wbs_arch_foundation",
        milestone_index: clampMilestone(1),
        title_zh: "领域数据建模、权限底座与交互原型锁定",
        deliverable_zh: `核心业务状态机/数据库 Schema、角色权限模型及关键流程原型${accelDetail}`,
        acceptance_std_zh: "核心数据字典与交互主流程经甲方确认冻结，开发环境与流水线就绪",
        estimated_days: hasAccelerators ? 4 : 6,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
      {
        module_id: "wbs_core_workflow",
        milestone_index: clampMilestone(2),
        title_zh: "核心业务工作台与自动化业务闭环研发",
        deliverable_zh: `面向业务角色的端到端核心功能模块、后台管理视图与关键业务校验逻辑（${stackSummary}）`,
        acceptance_std_zh: "主干业务流在演示环境 100% 跑通，关键边界异常具备明确兜底反馈",
        estimated_days: 9,
        build_mode: "net_new_custom",
      },
      ...(hasThirdPartyIntegration
        ? [
            {
              module_id: "wbs_external_integration",
              milestone_index: clampMilestone(2),
              title_zh: "外部生态/第三方接口联调与幂等安全防护",
              deliverable_zh: "第三方平台授权/支付/消息回调接口对接、签名校验与重试补偿机制",
              acceptance_std_zh: "沙箱与正式联调凭证走通全链路回执，重复回调严格保持幂等",
              estimated_days: 5,
              build_mode: "third_party_integration" as const,
            },
          ]
        : []),
      {
        module_id: "wbs_qa_handover",
        milestone_index: clampMilestone(payload.milestone_count),
        title_zh: "回归验收测试、生产环境部署与源码文档移交",
        deliverable_zh: "核心链路自动化验证报告、容器/服务器部署脚本、运维手册与完整源码归档包",
        acceptance_std_zh: "生产环境健康检查全绿，按约定解锁策略完成正式源码仓库与部署凭证移交",
        estimated_days: hasAccelerators ? 3 : 4,
        build_mode: hasAccelerators ? "accelerator_adapt" : "net_new_custom",
      },
    ];
  }

  const risks: CommercialTechnicalRiskIR[] = [
    {
      risk_title_zh: "外部平台资质、企业认证与接口权限前置依赖",
      client_prerequisite_zh:
        "甲方需在联调启动前提供已完成企业主体认证的域名、备案号及第三方平台 API 凭证/沙箱权限",
      scope_exclusion_zh:
        "不含第三方平台官方行政审核耗时、外部 SaaS 席位年费、短信/云资源账单及第三方接口底层配额限制改造",
    },
    {
      risk_title_zh: "基准需求范围冻结与跨期新增需求边界",
      client_prerequisite_zh:
        "各阶段评审需由甲方指定唯一对接决策人在 3 个工作日内汇总一次性书面反馈",
      scope_exclusion_zh:
        "本方案未列明的二期衍生业务模块、历史脏数据人工清洗及超额轮次大改，均通过独立《范围变更增补单 (Change Order Δ)》另行核价排期",
    },
  ];

  for (const pitfall of probeBundle.memory_scan.pitfall_hits.slice(0, 2)) {
    risks.push({
      risk_title_zh: `历史履约经验风控：${pitfall.slice(0, 42)}`,
      client_prerequisite_zh:
        "双方在里程碑 M1 启动会提前对齐该项环境/物料输入清单与验收口径",
      scope_exclusion_zh: `历史重点边界提醒（${pitfall}），超出约定输入条件导致的返工按变更增补流程处理`,
    });
  }

  const totalPersonDays = wbsModules.reduce(
    (sum, m) => sum + Math.max(1, Math.round(m.estimated_days)),
    0,
  );
  const adaptDays = wbsModules
    .filter((m) => m.build_mode === "accelerator_adapt")
    .reduce((sum, m) => sum + Math.max(1, Math.round(m.estimated_days)), 0);
  const reuseRatioPct = hasAccelerators
    ? Math.min(75, Math.max(20, Math.round((adaptDays / Math.max(1, totalPersonDays)) * 100) + 15))
    : Math.round((adaptDays / Math.max(1, totalPersonDays)) * 100);

  const recommendedWeeks = Math.max(
    2,
    Math.min(24, Math.ceil(totalPersonDays / 5)),
  );

  const dayRateMinor =
    payload.day_rate_minor ??
    defaultDayRateMinorForCurrency(payload.currency, industry);
  const effortFloorMinor = totalPersonDays * dayRateMinor;
  const effectiveFloorMinor = Math.max(
    effortFloorMinor,
    payload.min_price_floor_minor ?? 0,
    probeBundle.memory_scan.floor_minor_hint ?? 0,
  );
  const targetMinor = Math.max(
    Math.round(effectiveFloorMinor * 1.25),
    payload.quoted_total_minor ?? 0,
  );

  const pricingIntel: CommercialHostOnlyPricingIntel = Object.freeze({
    total_estimated_person_days: totalPersonDays,
    accelerator_reuse_ratio_pct: reuseRatioPct,
    probed_asset_aliases: Object.freeze([...probedAliases]),
    memory_pitfall_hits: Object.freeze([
      ...probeBundle.memory_scan.pitfall_hits,
    ]),
    suggested_quote_range_minor: Object.freeze({
      floor_minor: effectiveFloorMinor,
      target_minor: targetMinor,
      currency: payload.currency,
    }),
  });

  const diagnosisSummary = hasAccelerators
    ? `基于本机只读探测的 ${String(probeBundle.assets.length)} 个参考资产（${probedAliases.slice(0, 3).join("、")} · ${stackSummary}）完成 WBS 拆解：预计总工作量约 ${String(totalPersonDays)} 人天，成熟底座可复用率约 ${String(reuseRatioPct)}%，建议按 ${String(recommendedWeeks)} 周分 ${String(payload.milestone_count)} 个里程碑稳健交付。`
    : `基于行业标准交付模型（${stackSummary}）与客户需求要素完成结构化 WBS 拆解：共规划 ${String(wbsModules.length)} 个核心交付模块（约 ${String(totalPersonDays)} 人天），建议交付周期 ${String(recommendedWeeks)} 周。`;

  return Object.freeze({
    schema: "botcamp.commercial_wbs_ir.v1" as const,
    architecture_diagnosis: Object.freeze({
      summary_zh: scrubLocalPathsAndSecrets(diagnosisSummary, 320),
      proven_accelerators_zh: Object.freeze(provenAccelerators),
    }),
    wbs_modules: Object.freeze(wbsModules.map((m) => Object.freeze({ ...m }))),
    technical_risks_and_boundaries: Object.freeze(
      risks.map((r) => Object.freeze({ ...r })),
    ),
    recommended_delivery_weeks: recommendedWeeks,
    host_only_pricing_intel: pricingIntel,
  });
}

/**
 * Builds the read-only prompt sent to the user's local 18-CLI runtime during `commercial_wbs_probe`.
 * Embeds ONLY sanitized metadata (stack tags, module names, and redacted `MEMORY.md` pitfalls) —
 * zero source code contents and zero raw filesystem paths.
 */
export function buildCommercialWbsProbePrompt(params: {
  readonly payload: CommercialWbsProbePayload;
  readonly probeBundle: WhitelistedReferenceProbeBundle;
  readonly stagedMetadataPathHint?: string;
}): string {
  const { payload, probeBundle } = params;
  const assetLines =
    probeBundle.assets.length > 0
      ? probeBundle.assets
          .map(
            (a, idx) =>
              `  ${String(idx + 1)}. 资产别名「${a.alias}」 | 技术栈：${a.stack_tags.join("、") || "通用"} | 模块结构：${a.module_names.join("、") || "标准分层"}`,
          )
          .join("\n")
      : "  （未配置特定参考目录，请基于行业标准交付经验做 WBS 拆解）";

  const pitfallLines =
    probeBundle.memory_scan.pitfall_hits.length > 0
      ? probeBundle.memory_scan.pitfall_hits
          .map((p, idx) => `  ${String(idx + 1)}. ${p}`)
          .join("\n")
      : "  （无额外特殊踩坑记录，请补充第三方资质与范围变更边界）";

  return [
    "# 本机只读商业方案 WBS 架构与工期探针 (`botcamp.commercial_wbs_ir.v1`)",
    "",
    "你正在 **只读模式 (`0o555` read_only_probe)** 下协助主理人做商业报价前的技术/交付工作分解（WBS）与风险边界评估。",
    "**严禁尝试创建、修改或删除任何文件**；**严禁在输出中包含任何本地绝对路径（如 `/Users/...`、`~/...`）或任何密钥/凭据**。",
    ...(params.stagedMetadataPathHint
      ? [`只读元数据快照亦挂载于：\`${params.stagedMetadataPathHint}\`（无需写入任何文件，直接把 JSON 输出到标准输出即可）。`]
      : []),
    "",
    "## 一、客户原始需求摘要",
    scrubLocalPathsAndSecrets(payload.inquiry_text, 3_000),
    "",
    `## 二、行业模板与里程碑阶数`,
    `- 行业契约模板：\`${payload.industry_template_kind}\``,
    `- 目标里程碑阶段数：\`1 .. ${String(payload.milestone_count)}\`（每个 \`wbs_modules[].milestone_index\` 必须落在此区间）`,
    `- 结算币种：\`${payload.currency}\``,
    "",
    "## 三、主理人本机参考工程资产元数据（仅脱敏技术栈与模块名，源码零上传）",
    assetLines,
    "",
    "## 四、主理人小本本 (`MEMORY.md`) 历史踩坑与边界备忘",
    pitfallLines,
    "",
    "## 五、严格输出格式（仅输出一个 ```json 代码块，符合 `CommercialProposalDomainIR`）",
    "```json",
    JSON.stringify(
      {
        schema: "botcamp.commercial_wbs_ir.v1",
        architecture_diagnosis: {
          summary_zh: "一句话总结整体技术/交付架构方案、底座复用优势与周期判断",
          proven_accelerators_zh: ["可复用的底座能力说明（严禁含本地路径）"],
        },
        wbs_modules: [
          {
            module_id: "wbs_01",
            milestone_index: 1,
            title_zh: "模块中文名称",
            deliverable_zh: "具体可见交付物",
            acceptance_std_zh: "可客观核验的验收标准",
            estimated_days: 5,
            build_mode: "accelerator_adapt",
          },
        ],
        technical_risks_and_boundaries: [
          {
            risk_title_zh: "风险点名称",
            client_prerequisite_zh: "需甲方前置配合提供的资质/输入",
            scope_exclusion_zh: "明确不含在本次基准报价内的边界事项",
          },
        ],
        recommended_delivery_weeks: 4,
        host_only_pricing_intel: {
          total_estimated_person_days: 18,
          accelerator_reuse_ratio_pct: 35,
          probed_asset_aliases: probeBundle.assets.map((a) => a.alias),
          memory_pitfall_hits: probeBundle.memory_scan.pitfall_hits,
          suggested_quote_range_minor: {
            floor_minor: 5400000,
            target_minor: 6800000,
            currency: payload.currency,
          },
        },
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

function extractCandidateJsonObjectFromCliOutput(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // 1. Try fenced ```json ... ``` blocks (prefer the last block containing botcamp.commercial_wbs_ir.v1 or wbs_modules)
  const fenceRe = /```(?:json)?\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let bestParsed: unknown = null;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    const inner = (match[1] ?? "").trim();
    try {
      const parsed = JSON.parse(inner) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        bestParsed = parsed;
      }
    } catch {
      // Keep scanning other blocks
    }
  }
  if (bestParsed !== null) {
    return bestParsed;
  }

  // 2. Try direct JSON parse or first `{ ... }` span
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

const PRIVATE_PRICING_INTEL_LEAK_RE =
  /(?:min_price_floor|min_price_minor|floor_minor|target_minor|quoted_total_minor|host_only_pricing_intel|internal_guardrail_only|total_estimated_person_days|accelerator_reuse_ratio_pct|suggested_quote_range(?:_minor)?|probed_asset_aliases|memory_pitfall_hits|hard_disqualifier|fit_score|completeness_pct|\b(?:private|internal|secret|bottom|reserve)\s+(?:minimum|min|floor|quote|price|pricing|rate)\b|\b(?:minimum|floor|reserve)\s+(?:quote|price|budget|fee)\b|\bperson[-_\s]?days?\b|内部底价|成本底价|底价红线|起接底价|起接价|最低报价|最低预算|内部核价|核价底牌|预估总人天|建议报价区间|(?:内部)?底价\s*[:：=为是]?\s*[¥￥$]?\s*\d)/iu;

export function scrubPublicWbsNarrativeText(
  rawText: string,
  maxLen: number,
): string {
  const base = scrubLocalPathsAndSecrets(rawText, maxLen * 2);
  if (!base) return "";
  const clauses = base
    .split(/(?<=[。！？.!?\n；;])\s*|\r?\n+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !PRIVATE_PRICING_INTEL_LEAK_RE.test(s));
  const joined = clauses.join(" ").replace(/\s+/g, " ").trim();
  if (!joined || PRIVATE_PRICING_INTEL_LEAK_RE.test(joined)) {
    return "";
  }
  return scrubLocalPathsAndSecrets(joined, maxLen);
}

/**
 * Normalizes and validates raw CLI output into a strict `CommercialProposalDomainIR`
 * (`schema: "botcamp.commercial_wbs_ir.v1"`), scrubbing all paths/secrets and falling
 * back losslessly to `fallbackIr` whenever any required section is missing or invalid.
 */
export function normalizeCommercialProposalDomainIR(params: {
  readonly rawCliText: string;
  readonly fallbackIr: CommercialProposalDomainIR;
  readonly maxMilestoneIndex: number;
  readonly currency: string;
}): {
  readonly domainIr: CommercialProposalDomainIR;
  readonly usedCliOutput: boolean;
} {
  const candidate = extractCandidateJsonObjectFromCliOutput(params.rawCliText);
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { domainIr: params.fallbackIr, usedCliOutput: false };
  }
  const obj = candidate as Record<string, unknown>;

  const rawModules = Array.isArray(obj["wbs_modules"])
    ? (obj["wbs_modules"] as unknown[])
    : [];
  const parsedModules: CommercialWbsModuleIR[] = [];
  for (let i = 0; i < rawModules.length && parsedModules.length < 12; i += 1) {
    const item = rawModules[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const m = item as Record<string, unknown>;
    const titleZh = scrubPublicWbsNarrativeText(
      typeof m["title_zh"] === "string" ? m["title_zh"] : "",
      80,
    );
    const deliverableZh = scrubPublicWbsNarrativeText(
      typeof m["deliverable_zh"] === "string" ? m["deliverable_zh"] : "",
      160,
    );
    const acceptanceStdZh = scrubPublicWbsNarrativeText(
      typeof m["acceptance_std_zh"] === "string" ? m["acceptance_std_zh"] : "",
      160,
    );
    if (titleZh.length < 2 || deliverableZh.length < 2) {
      continue;
    }
    const rawMilestone =
      typeof m["milestone_index"] === "number" && Number.isFinite(m["milestone_index"])
        ? Math.round(m["milestone_index"])
        : Math.min(params.maxMilestoneIndex, parsedModules.length + 1);
    const milestoneIndex = Math.min(
      Math.max(1, params.maxMilestoneIndex),
      Math.max(1, rawMilestone),
    );
    const rawDays =
      typeof m["estimated_days"] === "number" && Number.isFinite(m["estimated_days"])
        ? Math.round(m["estimated_days"])
        : 4;
    const estimatedDays = Math.min(60, Math.max(1, rawDays));
    const rawMode = m["build_mode"];
    const buildMode: CommercialWbsModuleIR["build_mode"] =
      typeof rawMode === "string" &&
      (VALID_BUILD_MODES as readonly string[]).includes(rawMode)
        ? (rawMode as CommercialWbsModuleIR["build_mode"])
        : "net_new_custom";
    // Always assign deterministic, secret-free canonical module IDs unless raw module_id
    // passes secret redaction intact AND strictly matches `^wbs_[a-z0-9_]{1,24}$`
    const rawModuleId =
      typeof m["module_id"] === "string" ? m["module_id"].trim() : "";
    const redactedModuleId = scrubLocalPathsAndSecrets(rawModuleId, 32);
    const safeModuleId =
      redactedModuleId === rawModuleId &&
      /^wbs_[a-z0-9_]{1,24}$/.test(redactedModuleId)
        ? redactedModuleId
        : `wbs_${String(parsedModules.length + 1).padStart(2, "0")}`;
    parsedModules.push(
      Object.freeze({
        module_id: safeModuleId,
        milestone_index: milestoneIndex,
        title_zh: titleZh,
        deliverable_zh: deliverableZh,
        acceptance_std_zh:
          acceptanceStdZh.length >= 2
            ? acceptanceStdZh
            : "按阶段交付清单经甲方确认核验通过",
        estimated_days: estimatedDays,
        build_mode: buildMode,
      }),
    );
  }

  if (parsedModules.length < 2) {
    return { domainIr: params.fallbackIr, usedCliOutput: false };
  }

  const rawDiag =
    obj["architecture_diagnosis"] !== null &&
    typeof obj["architecture_diagnosis"] === "object" &&
    !Array.isArray(obj["architecture_diagnosis"])
      ? (obj["architecture_diagnosis"] as Record<string, unknown>)
      : {};
  const diagSummary = scrubPublicWbsNarrativeText(
    typeof rawDiag["summary_zh"] === "string" ? rawDiag["summary_zh"] : "",
    320,
  );
  const rawAccels = Array.isArray(rawDiag["proven_accelerators_zh"])
    ? (rawDiag["proven_accelerators_zh"] as unknown[])
    : [];
  const parsedAccels = rawAccels
    .filter((a): a is string => typeof a === "string")
    .map((a) => scrubPublicWbsNarrativeText(a, 140))
    .filter((a) => a.length >= 2)
    .slice(0, 6);

  const rawRisks = Array.isArray(obj["technical_risks_and_boundaries"])
    ? (obj["technical_risks_and_boundaries"] as unknown[])
    : [];
  const parsedRisks: CommercialTechnicalRiskIR[] = [];
  for (let i = 0; i < rawRisks.length && parsedRisks.length < 8; i += 1) {
    const item = rawRisks[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const r = item as Record<string, unknown>;
    const riskTitle = scrubPublicWbsNarrativeText(
      typeof r["risk_title_zh"] === "string" ? r["risk_title_zh"] : "",
      100,
    );
    const prereq = scrubPublicWbsNarrativeText(
      typeof r["client_prerequisite_zh"] === "string"
        ? r["client_prerequisite_zh"]
        : "",
      180,
    );
    const exclusion = scrubPublicWbsNarrativeText(
      typeof r["scope_exclusion_zh"] === "string" ? r["scope_exclusion_zh"] : "",
      200,
    );
    if (riskTitle.length >= 2 && (prereq.length >= 2 || exclusion.length >= 2)) {
      parsedRisks.push(
        Object.freeze({
          risk_title_zh: riskTitle,
          client_prerequisite_zh:
            prereq.length >= 2 ? prereq : "甲方在阶段启动前提供所需对接凭证与确认材料",
          scope_exclusion_zh:
            exclusion.length >= 2
              ? exclusion
              : "未列明的范围外衍生需求通过独立变更增补单另行评估",
        }),
      );
    }
  }

  const totalModuleDays = parsedModules.reduce(
    (sum, m) => sum + m.estimated_days,
    0,
  );
  const rawWeeks =
    typeof obj["recommended_delivery_weeks"] === "number" &&
    Number.isFinite(obj["recommended_delivery_weeks"])
      ? Math.round(obj["recommended_delivery_weeks"])
      : Math.ceil(totalModuleDays / 5);
  const recommendedWeeks = Math.min(52, Math.max(1, rawWeeks));

  const fallbackIntel = params.fallbackIr.host_only_pricing_intel;
  const rawIntel =
    obj["host_only_pricing_intel"] !== null &&
    typeof obj["host_only_pricing_intel"] === "object" &&
    !Array.isArray(obj["host_only_pricing_intel"])
      ? (obj["host_only_pricing_intel"] as Record<string, unknown>)
      : null;

  let mergedIntel: CommercialHostOnlyPricingIntel | null = fallbackIntel ?? null;
  if (rawIntel !== null || fallbackIntel !== undefined) {
    const estDays =
      rawIntel &&
      typeof rawIntel["total_estimated_person_days"] === "number" &&
      Number.isFinite(rawIntel["total_estimated_person_days"]) &&
      rawIntel["total_estimated_person_days"] > 0
        ? Math.round(rawIntel["total_estimated_person_days"])
        : totalModuleDays;
    const reusePct =
      rawIntel &&
      typeof rawIntel["accelerator_reuse_ratio_pct"] === "number" &&
      Number.isFinite(rawIntel["accelerator_reuse_ratio_pct"])
        ? Math.min(95, Math.max(0, Math.round(rawIntel["accelerator_reuse_ratio_pct"])))
        : (fallbackIntel?.accelerator_reuse_ratio_pct ?? 25);
    const rawRange =
      rawIntel &&
      rawIntel["suggested_quote_range_minor"] !== null &&
      typeof rawIntel["suggested_quote_range_minor"] === "object" &&
      !Array.isArray(rawIntel["suggested_quote_range_minor"])
        ? (rawIntel["suggested_quote_range_minor"] as Record<string, unknown>)
        : null;
    const floorMinor = Math.max(
      fallbackIntel?.suggested_quote_range_minor.floor_minor ?? 100_000,
      rawRange &&
        typeof rawRange["floor_minor"] === "number" &&
        Number.isFinite(rawRange["floor_minor"]) &&
        rawRange["floor_minor"] > 0
        ? Math.round(rawRange["floor_minor"])
        : 0,
    );
    const targetMinor = Math.max(
      floorMinor,
      rawRange &&
        typeof rawRange["target_minor"] === "number" &&
        Number.isFinite(rawRange["target_minor"]) &&
        rawRange["target_minor"] > 0
        ? Math.round(rawRange["target_minor"])
        : (fallbackIntel?.suggested_quote_range_minor.target_minor ??
          Math.round(floorMinor * 1.25)),
    );

    mergedIntel = Object.freeze({
      total_estimated_person_days: estDays,
      accelerator_reuse_ratio_pct: reusePct,
      probed_asset_aliases: Object.freeze([
        ...(fallbackIntel?.probed_asset_aliases ?? []),
      ]),
      memory_pitfall_hits: Object.freeze([
        ...(fallbackIntel?.memory_pitfall_hits ?? []),
      ]),
      suggested_quote_range_minor: Object.freeze({
        floor_minor: floorMinor,
        target_minor: targetMinor,
        currency: params.currency,
      }),
    });
  }

  const normalized: CommercialProposalDomainIR = Object.freeze({
    schema: "botcamp.commercial_wbs_ir.v1" as const,
    architecture_diagnosis: Object.freeze({
      summary_zh:
        diagSummary.length >= 6
          ? diagSummary
          : params.fallbackIr.architecture_diagnosis.summary_zh,
      proven_accelerators_zh: Object.freeze(
        parsedAccels.length > 0
          ? parsedAccels
          : [...params.fallbackIr.architecture_diagnosis.proven_accelerators_zh],
      ),
    }),
    wbs_modules: Object.freeze(parsedModules),
    technical_risks_and_boundaries: Object.freeze(
      parsedRisks.length > 0
        ? parsedRisks
        : [...params.fallbackIr.technical_risks_and_boundaries],
    ),
    recommended_delivery_weeks: recommendedWeeks,
    host_only_pricing_intel: mergedIntel,
  });

  return { domainIr: normalized, usedCliOutput: true };
}
