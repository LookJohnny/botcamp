import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactSensitiveDiagnostics } from "@botcamp/agent-adapter";
import {
  BOTCAMP_MEMORY_FILENAME,
  BOTCAMP_MEMORY_INDEX_END,
  BOTCAMP_MEMORY_INDEX_START,
  LEGACY_BOTCAMP_MEMORY_FILENAME,
  buildCliIntentId,
  buildCliMemoryCallbackSummaryZh,
  extractBotcampMemorySections,
  isOarRuntimeFamily,
  mergeCliDiscoveredIntents,
  normalizeCliDiscoveredIntent,
  parseBotcampMemoryMarkdown,
  serializeBotcampMemoryMarkdown,
  type CliDiscoveredIntent,
  type CliIntentKind,
  type CliMemoryPulseJobPayload,
  type CliMemoryPulseMode,
  type CliMemoryPulseReceipt,
  type HostCapabilityFingerprint,
  type OarRuntimeFamily,
} from "@botcamp/contracts";
import {
  extractCanonicalStackTagsFromText,
  readRegularFileRejectingAncestorSymlinks,
  scrubLocalPathsAndSecrets,
} from "./reference-assets.js";

export type { HostCapabilityFingerprint };

export interface CliMemoryPulseReceiptWithFingerprint
  extends CliMemoryPulseReceipt {
  readonly host_capability_fingerprint?: HostCapabilityFingerprint;
}

const MAX_HOST_CAPABILITY_FINGERPRINT_BYTES = 1800; // Strictly < 2KB (2048 bytes)

const DOMAIN_FOLLOWUP_QUESTION_BANK = Object.freeze({
  software_ai: Object.freeze([
    "一期期望上线时间节点与核心必达业务验收场景是什么？",
    "是否需要对接现有企业系统（如企微/钉钉/CRM/支付接口）？",
    "期望交付形态（私有化部署源码移交或托管运维）及预算区间？",
  ]),
  design_creative: Object.freeze([
    "本次视觉设计需覆盖哪些核心终端载体与延展物料清单？",
    "是否有既有品牌 VI 手册或明确偏好的视觉参考方向？",
    "期望初稿提案时间节点与预算区间？",
  ]),
  consulting_retainer: Object.freeze([
    "本次咨询陪跑最希望解决的核心业务瓶颈或考核目标是什么？",
    "预计参与访谈与落地的核心业务团队规模及期望周期？",
  ]),
  agency_ops: Object.freeze([
    "当前重点运营渠道（小红书/抖音/私域等）及月度内容频次预期？",
    "核心转化考核指标（线索量/GMV/品牌曝光）与合作周期预算？",
  ]),
});

/**
 * Builds a `< 2KB`, PII/secret/path-scrubbed `HostCapabilityFingerprint` derived from
 * the owner's `MEMORY.md` working context, active intents, and optional local reference stack tags.
 */
export function buildHostCapabilityFingerprint(params: {
  readonly memoryMarkdown: string;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly referenceStackTags?: readonly string[];
  readonly updatedAt: string;
}): HostCapabilityFingerprint {
  const withoutIndex = params.memoryMarkdown.replace(
    /<!--\s*BOTCAMP_MEMORY_INDEX_START\s*-->[\s\S]*?(?:<!--\s*BOTCAMP_MEMORY_INDEX_END\s*-->|$)/gi,
    "",
  );
  // Strip any host floor price clause before deriving capability metadata
  const safeContext = withoutIndex.replace(
    /(?:最低起接|起接门槛|起接底价|报价底线|底价|保留价|min[_-]?price[_-]?floor|price[_-]?floor|reserve[_-]?price)[^\n]*/gi,
    "",
  );
  const combinedCorpus = [
    safeContext,
    ...params.intents
      .filter((i) => i.status !== "dismissed")
      .slice(0, 30)
      .map((i) => `${i.title} ${i.summary}`),
  ].join("\n");

  const detectedStackTags = extractCanonicalStackTagsFromText(
    combinedCorpus,
    params.referenceStackTags ?? [],
    10,
  );
  const stackTags =
    detectedStackTags.length > 0
      ? detectedStackTags
      : Object.freeze(["AI辅助交付", "定制方案协作"]);

  const isDesign = /(?:品牌与UI设计|\bfigma\b|视觉设计|品牌设计|\bvi\b|vi设计|画册|ui设计)/i.test(
    `${stackTags.join(" ")} ${combinedCorpus}`,
  );
  const isConsulting = /(?:商业咨询SOP|战略顾问|业务诊断|常年顾问)/i.test(
    `${stackTags.join(" ")} ${combinedCorpus}`,
  );
  const isOps = /(?:增长与内容运营|代运营|小红书|抖音|私域增长)/i.test(
    `${stackTags.join(" ")} ${combinedCorpus}`,
  );

  const rawQuestions = isDesign
    ? DOMAIN_FOLLOWUP_QUESTION_BANK.design_creative
    : isConsulting
      ? DOMAIN_FOLLOWUP_QUESTION_BANK.consulting_retainer
      : isOps
        ? DOMAIN_FOLLOWUP_QUESTION_BANK.agency_ops
        : DOMAIN_FOLLOWUP_QUESTION_BANK.software_ai;

  const followupQuestions = rawQuestions
    .map((q) => scrubLocalPathsAndSecrets(q, 72))
    .filter((q) => q.length >= 4)
    .slice(0, 3);

  let minWeeks = isDesign ? 2 : isConsulting || isOps ? 4 : 3;
  let maxWeeks = isDesign ? 5 : isConsulting || isOps ? 12 : 8;
  const weekRangeMatch = /(\d{1,2})\s*(?:[-~—至到])\s*(\d{1,2})\s*周/.exec(
    safeContext,
  );
  if (weekRangeMatch?.[1] && weekRangeMatch[2]) {
    const parsedMin = Number(weekRangeMatch[1]);
    const parsedMax = Number(weekRangeMatch[2]);
    if (
      Number.isInteger(parsedMin) &&
      Number.isInteger(parsedMax) &&
      parsedMin >= 1 &&
      parsedMax >= parsedMin &&
      parsedMax <= 52
    ) {
      minWeeks = parsedMin;
      maxWeeks = parsedMax;
    }
  }

  let candidate: HostCapabilityFingerprint = Object.freeze({
    stack_tags: Object.freeze([...stackTags]),
    domain_followup_questions: Object.freeze(followupQuestions),
    typical_delivery_weeks_range: Object.freeze([minWeeks, maxWeeks] as const),
    updated_at: params.updatedAt,
  });

  if (
    Buffer.byteLength(JSON.stringify(candidate), "utf8") >
    MAX_HOST_CAPABILITY_FINGERPRINT_BYTES
  ) {
    candidate = Object.freeze({
      stack_tags: Object.freeze(stackTags.slice(0, 6)),
      domain_followup_questions: Object.freeze(followupQuestions.slice(0, 2)),
      typical_delivery_weeks_range: Object.freeze([minWeeks, maxWeeks] as const),
      updated_at: params.updatedAt,
    });
  }

  return candidate;
}
import {
  CLI_MEMORY_UNCHANGED_MARKER,
  OarTurnAbortedError,
  OarTurnOutputLimitError,
  OarTurnTimeoutError,
  buildCliMemoryMaintenancePrompt,
  discoverLocalCliMemoryPointers,
  runLiveOarTurn,
  type CliMemoryPointer,
  type ControlledOarLaunchConfig,
  type LiveOarTurnResult,
  type OarRuntime,
} from "@botcamp/oar-host";
import type {
  BotJobPollOutcome,
  ClaimedRunnerBotJob,
} from "./bot-job-worker.js";
import type { ManagedWorkspaceEngine } from "./managed-workspace.js";

export const BOTCAMP_MEMORY_FILE_PATH_ENV = "BOTCAMP_MEMORY_FILE_PATH";
const MAX_MEMORY_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FEEDBACK_CHARS = 8_000;
const MAX_ID_LIST = 500;
const MAX_INSPECTED_SOURCES = 40;

// ---------------------------------------------------------------------------
// Payload & path helpers
// ---------------------------------------------------------------------------

function boundedStringList(value: unknown, maxItems = MAX_ID_LIST): readonly string[] {
  if (!Array.isArray(value)) {
    return Object.freeze([]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim().slice(0, 128);
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) {
      break;
    }
  }
  return Object.freeze(out);
}

/**
 * Parses the untrusted `memory_pulse_payload_json` column into a strict
 * `CliMemoryPulseJobPayload` (defaults to `discover` mode on any malformed input).
 */
export function parseMemoryPulsePayload(
  rawJson: string | null | undefined,
): CliMemoryPulseJobPayload {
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
  const pulseMode: CliMemoryPulseMode =
    obj["pulse_mode"] === "feedback" ? "feedback" : "discover";
  const existing =
    typeof obj["existing_memory_markdown"] === "string"
      ? obj["existing_memory_markdown"].slice(0, MAX_MEMORY_FILE_BYTES)
      : undefined;
  const feedback =
    typeof obj["user_feedback_text"] === "string"
      ? obj["user_feedback_text"].trim().slice(0, MAX_FEEDBACK_CHARS)
      : undefined;
  const families = boundedStringList(obj["connected_cli_families"], 32).filter((f) =>
    isOarRuntimeFamily(f),
  );
  return Object.freeze({
    pulse_mode: pulseMode,
    ...(existing !== undefined ? { existing_memory_markdown: existing } : {}),
    ...(feedback !== undefined && feedback.length > 0
      ? { user_feedback_text: feedback }
      : {}),
    connected_cli_families: Object.freeze(families),
    dismissed_intent_ids: boundedStringList(obj["dismissed_intent_ids"]),
    completed_intent_ids: boundedStringList(obj["completed_intent_ids"]),
  });
}

function hasAncestorSymlink(rawAbsPath: string): boolean {
  let resolved = path.resolve(rawAbsPath);
  if (process.platform === "darwin") {
    for (const alias of ["/var/", "/tmp/", "/etc/"] as const) {
      if (resolved.startsWith(alias) && fs.existsSync(`/private${alias.slice(0, -1)}`)) {
        resolved = `/private${resolved}`;
        break;
      }
    }
  }
  const parsed = path.parse(resolved);
  const parts = resolved
    .slice(parsed.root.length)
    .split(path.sep)
    .filter((p) => p.length > 0);
  let cursor = parsed.root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    try {
      const lst = fs.lstatSync(cursor);
      if (lst.isSymbolicLink()) {
        return true;
      }
    } catch {
      // Missing path segment cannot itself be an existing symlink
      break;
    }
  }
  return false;
}

function isWritableDirectory(dir: string): boolean {
  try {
    if (hasAncestorSymlink(dir)) {
      return false;
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (hasAncestorSymlink(dir)) {
      return false;
    }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      return false;
    }
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export interface ResolveBotcampMemoryFilePathOptions {
  readonly explicitPath?: string;
  /** Identity from the claimed job. Pass null for legacy jobs without an owner. */
  readonly ownerActorId?: string | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly workspacesBaseDir: string;
}

/**
 * Lossless one-time migration for the default 「我的小本本」 location: when `MEMORY.md`
 * does not exist yet but a legacy `BOTCAMP_MEMORY.md` regular (non-symlink) file sits in
 * the same folder, its contents are copied over atomically. The copy is published with
 * `link(2)` so a concurrently created `MEMORY.md` is never clobbered; the legacy file is
 * left in place as a backup.
 */
export function migrateLegacyBotcampMemoryFile(targetPath: string): boolean {
  if (path.basename(targetPath) !== BOTCAMP_MEMORY_FILENAME) {
    return false;
  }
  try {
    fs.lstatSync(targetPath);
    return false; // Something already lives at MEMORY.md: never overwrite it.
  } catch {
    // Missing: fall through to migration.
  }
  const legacyPath = path.join(path.dirname(targetPath), LEGACY_BOTCAMP_MEMORY_FILENAME);
  const legacyContent = readRegularTextFileNoFollow(legacyPath, MAX_MEMORY_FILE_BYTES);
  if (legacyContent === null) {
    return false;
  }
  return publishNewFileAtomicSync(targetPath, legacyContent);
}

/** Publish a complete, private file without replacing a concurrent writer's file. */
function publishNewFileAtomicSync(targetPath: string, content: string): boolean {
  const tmp = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${String(process.pid)}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.linkSync(tmp, targetPath);
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore tmp cleanup errors
    }
  }
}

function memoryOwnerKey(ownerActorId: string | null | undefined): string {
  if (ownerActorId == null) {
    return "legacy";
  }
  if (typeof ownerActorId !== "string" || !ownerActorId.trim()) {
    throw new Error("小本本任务缺少有效的账号标识。");
  }
  return createHash("sha256").update(JSON.stringify(ownerActorId)).digest("hex");
}

function hasMemoryOwner(file: string, key: string): boolean {
  const marker = `${file}.owner`;
  if (!fs.lstatSync(marker, { throwIfNoEntry: false })) {
    return key === "legacy";
  }
  return readRegularTextFileNoFollow(marker, 64) === key;
}

/**
 * Reserve the primary path before staging anything. The sidecar stays outside the
 * notebook so hand edits and the exact artifact digest used for recovery still work.
 * A pre-upgrade file has no verifiable owner and must never seed an identified job.
 */
function resolveOwnerMemoryPath(
  primary: string,
  ownerActorId: string | null | undefined,
  migrateLegacy: boolean,
): string {
  const ownerKey = memoryOwnerKey(ownerActorId);
  const exists = (file: string): boolean =>
    fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  const canUse = (file: string, hasLegacyFile: boolean): boolean => {
    const marker = `${file}.owner`;
    // Plain path lookups must not reserve an unused default file.
    if (ownerActorId !== undefined && !hasLegacyFile && !exists(file) && !exists(marker)) {
      publishNewFileAtomicSync(marker, ownerKey);
    }
    // A concurrent Runner may have won the first-use race. Invalid markers fail closed.
    return hasMemoryOwner(file, ownerKey);
  };

  const legacyPath = path.join(path.dirname(primary), LEGACY_BOTCAMP_MEMORY_FILENAME);
  if (canUse(primary, migrateLegacy && exists(legacyPath))) {
    if (migrateLegacy && ownerKey === "legacy") {
      migrateLegacyBotcampMemoryFile(primary);
    }
    return primary;
  }

  // Keep MEMORY.md as the basename for local read-only reference probes.
  const dir = path.join(path.dirname(primary), `.${path.basename(primary)}.owners`, ownerKey);
  const scoped = path.join(dir, BOTCAMP_MEMORY_FILENAME);
  if (!isWritableDirectory(dir) || !canUse(scoped, false)) {
    throw new Error("无法确认小本本的账号归属，请检查本机记忆目录。");
  }
  return scoped;
}

/**
 * Resolves the persistent 「我的小本本」 path:
 * explicit option → `BOTCAMP_MEMORY_FILE_PATH` → `BOTCAMP_MEMORY_FILE` → `~/.botcamp/MEMORY.md`,
 * falling back to `<workspacesBaseDir>/.botcamp-memory/MEMORY.md` when the
 * preferred location is unwritable (or occupied by a directory). Default locations
 * auto-migrate a sibling legacy `BOTCAMP_MEMORY.md` (see {@link migrateLegacyBotcampMemoryFile}).
 */
export function resolveBotcampMemoryFilePath(
  options: ResolveBotcampMemoryFilePathOptions,
): string {
  const env = options.env ?? process.env;
  const fromEnv =
    env[BOTCAMP_MEMORY_FILE_PATH_ENV]?.trim() || env["BOTCAMP_MEMORY_FILE"]?.trim() || "";
  const explicit = options.explicitPath?.trim() ?? "";
  const isDefaultLocation = explicit.length === 0 && fromEnv.length === 0;
  const preferred = !isDefaultLocation
    ? path.resolve(explicit.length > 0 ? explicit : fromEnv)
    : path.join(options.homeDir ?? os.homedir(), ".botcamp", BOTCAMP_MEMORY_FILENAME);

  const preferredOk = (() => {
    if (!isWritableDirectory(path.dirname(preferred))) {
      return false;
    }
    try {
      const st = fs.lstatSync(preferred);
      return st.isFile() || st.isSymbolicLink();
    } catch {
      return true;
    }
  })();
  if (preferredOk) {
    return resolveOwnerMemoryPath(preferred, options.ownerActorId, isDefaultLocation);
  }
  const fallbackDir = path.join(path.resolve(options.workspacesBaseDir), ".botcamp-memory");
  if (!isWritableDirectory(fallbackDir)) {
    throw new Error("无法安全写入本机记忆目录。");
  }
  const fallbackPath = path.join(fallbackDir, BOTCAMP_MEMORY_FILENAME);
  return resolveOwnerMemoryPath(fallbackPath, options.ownerActorId, true);
}

/**
 * Reads a regular (non-symlink) UTF-8 file up to `maxBytes` while rejecting any
 * symlink in its ancestor directory chain; returns null otherwise.
 */
function readRegularTextFileNoFollow(absPath: string, maxBytes: number): string | null {
  if (hasAncestorSymlink(absPath)) {
    return null;
  }
  try {
    const lst = fs.lstatSync(absPath);
    if (!lst.isFile() || lst.isSymbolicLink() || lst.size > maxBytes) {
      return null;
    }
    if (lst.size === 0) {
      return "";
    }
  } catch {
    return null;
  }
  return readRegularFileRejectingAncestorSymlinks(absPath, maxBytes);
}

/** Atomic same-directory write (`tmp` + `rename`) with owner-only permissions and zero ancestor symlinks. */
export function writeFileAtomicSync(absPath: string, content: string): void {
  const dir = path.dirname(absPath);
  if (hasAncestorSymlink(absPath)) {
    throw new Error("Refusing to write memory file through a symlinked path.");
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (hasAncestorSymlink(absPath)) {
    throw new Error("Refusing to write memory file through a symlinked directory.");
  }
  const tmp = path.join(
    dir,
    `.${path.basename(absPath)}.${String(process.pid)}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, absPath);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // Ignore tmp cleanup errors
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// CLI output extraction
// ---------------------------------------------------------------------------

/**
 * Extracts a full 「我的小本本」 document from stdout-only CLI replies (`-p` / print
 * mode): from the last `# 我的小本本 · MEMORY.md` / `# MEMORY.md` / legacy
 * `# BOTCAMP_MEMORY.md` heading (or the index start marker) through
 * `BOTCAMP_MEMORY_INDEX_END`. Returns null when no document is present.
 */
export function extractMemoryMarkdownFromAssistantText(text: string): string | null {
  const normalized = text.replace(/\r\n?/g, "\n");
  const headingRe =
    /^#[ \t]+(?:我的小本本|MEMORY\.md\b|BOTCAMP_MEMORY(?:\.md)?\b)[^\n]*$/gim;
  const endIdx = normalized.lastIndexOf(BOTCAMP_MEMORY_INDEX_END);
  if (endIdx >= 0) {
    const before = normalized.slice(0, endIdx);
    let start = -1;
    let match: RegExpExecArray | null;
    while ((match = headingRe.exec(before)) !== null) {
      start = match.index;
    }
    if (start < 0) {
      start = before.lastIndexOf(BOTCAMP_MEMORY_INDEX_START);
    }
    if (start < 0) {
      return null;
    }
    return `${normalized.slice(start, endIdx + BOTCAMP_MEMORY_INDEX_END.length).trim()}\n`;
  }
  let start = -1;
  let match: RegExpExecArray | null;
  while ((match = headingRe.exec(normalized)) !== null) {
    start = match.index;
  }
  if (start < 0) {
    return null;
  }
  let doc = normalized.slice(start).trimEnd();
  const fenceCount = (doc.match(/^`{3,}/gm) ?? []).length;
  if (fenceCount % 2 === 1) {
    doc = doc.replace(/\n`{3,}\s*$/, "");
  }
  return `${doc.trim()}\n`;
}

/**
 * Fallback for CLIs that edited the human sections but dropped / broke the JSON index:
 * converts top-level bullets under 手头在忙的事 / 帮你留心到的事 (and legacy 显性需求 /
 * 潜在需求) headings into intents.
 */
export function extractIntentsFromHumanSections(
  markdown: string,
  sourceCliFamily: string,
  now: string,
): readonly CliDiscoveredIntent[] {
  const out: CliDiscoveredIntent[] = [];
  let currentKind: CliIntentKind | null = null;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^#{2,3}\s+/.test(line)) {
      currentKind = /手头在忙|显性需求|explicit/i.test(line)
        ? "explicit"
        : /帮你留心|潜在需求|latent/i.test(line)
          ? "latent"
          : null;
      continue;
    }
    if (currentKind === null) {
      continue;
    }
    const bullet = /^[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (bullet?.[1] === undefined) {
      continue;
    }
    const body = bullet[1].trim();
    if (/^_（.*）_$/.test(body)) {
      continue;
    }
    const bold = /\*\*(.+?)\*\*/.exec(body);
    const struck = /~~(.+?)~~/.exec(body);
    const title = (bold?.[1] ?? struck?.[1] ?? body.split(/\s+[—–-]\s+/)[0] ?? body)
      .replace(/[`*_~]/g, "")
      .trim();
    const idMatch = /`(intent_[A-Za-z0-9_.:-]+)`/.exec(body);
    const intent = normalizeCliDiscoveredIntent(
      {
        intent_id: idMatch?.[1] ?? buildCliIntentId(currentKind, title),
        kind: currentKind,
        title,
        summary: "",
        status: /\[[xX]\]/.test(line) ? "completed" : struck !== null ? "dismissed" : "new",
      },
      { sourceCliFamily, now },
    );
    if (intent !== null) {
      out.push(intent);
    }
  }
  return Object.freeze(out);
}

function redactIntentFields(intent: CliDiscoveredIntent): CliDiscoveredIntent {
  return Object.freeze({
    ...intent,
    title: redactSensitiveDiagnostics(intent.title),
    summary: redactSensitiveDiagnostics(intent.summary),
    evidence_note: redactSensitiveDiagnostics(intent.evidence_note),
    suggested_prompt: redactSensitiveDiagnostics(intent.suggested_prompt),
    source_cli_family: redactSensitiveDiagnostics(intent.source_cli_family),
    linked_schedule_id:
      intent.linked_schedule_id === null
        ? null
        : redactSensitiveDiagnostics(intent.linked_schedule_id),
  });
}

function displayPathForHome(absPath: string, homeDir: string): string {
  const rel = path.relative(homeDir, absPath);
  if (rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return `~/${rel.split(path.sep).join("/")}`;
  }
  return absPath;
}

// ---------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------

export interface MemoryPulseCompleteReceipt {
  readonly ok: boolean;
  readonly status: number;
  readonly errorMessage?: string;
}

// Only forward known outcome categories. A native failure reason can include local transcripts.
function checkMemoryTurn(result: LiveOarTurnResult): void {
  if (result.turnKind === "ended" && result.turnOutcome === "completed") {
    return;
  }
  const family = result.runtimeId;
  if (result.turnKind === "rejected" || result.turnKind === "handled") {
    throw new Error(`${family} 未开始整理，请检查助手是否可用后重试。`);
  }
  if (result.turnOutcome === "aborted") {
    throw new Error(`${family} 中途停止了整理，未保存草稿，请重试。`);
  }
  switch (result.failureClass) {
    case "auth":
      throw new Error(`${family} 登录失效，请重新登录后再整理。`);
    case "quota":
    case "billing":
      throw new Error(`${family} 额度不足，请检查账户额度或换一个助手。`);
    case "rate_limited":
    case "overloaded":
      throw new Error(`${family} 当前繁忙，请稍后重试。`);
    default:
      throw new Error(`${family} 执行失败，未保存草稿。请检查本机助手后重试。`);
  }
}

export interface MemoryPulseExecutionContext {
  readonly workspaceEngine: ManagedWorkspaceEngine;
  readonly workspacesBaseDir: string;
  readonly turnTimeoutMs: number;
  readonly launchEnv: Readonly<Record<string, string | null>>;
  readonly signal: AbortSignal;
  readonly customRuntime?: OarRuntime;
  /** Explicit persistent memory path (overrides `BOTCAMP_MEMORY_FILE_PATH`). */
  readonly memoryFilePath?: string;
  /** Home directory used for the default memory path and CLI pointer discovery. */
  readonly homeDir?: string;
  /** Resolve any reference probe against the same notebook used to seed this turn. */
  readonly referenceStackTags?: readonly string[] | ((memoryFilePath: string) => readonly string[]);
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  readonly sendProgress: (summary: string) => Promise<void>;
  readonly postComplete: (
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<MemoryPulseCompleteReceipt>;
  readonly postFail: (errorMessage: string) => Promise<void>;
  readonly postStopped: () => Promise<void>;
  readonly onRuntimeTurnSucceeded?: (runtimeFamily: OarRuntimeFamily) => void;
}

/**
 * Executes a `memory_pulse` job: stages 「我的小本本」 `MEMORY.md` into an isolated managed
 * workspace, lets the user's own Agent CLI inspect its native memories/histories and
 * update the file (or print it to stdout), then parses, merges (sticky statuses),
 * redacts, atomically persists the memory, and reports `memory_pulse_receipt`.
 */
export async function executeMemoryPulseJob(
  ctx: MemoryPulseExecutionContext,
  job: ClaimedRunnerBotJob,
): Promise<BotJobPollOutcome> {
  const nowFn = ctx.now ?? (() => new Date());
  const family = job.oar_runtime_family;
  const homeDir = path.resolve(ctx.homeDir ?? os.homedir());
  let workspacePrepared = false;

  try {
    const payload = parseMemoryPulsePayload(job.memory_pulse_payload_json);
    const memoryFilePath = resolveBotcampMemoryFilePath({
      ...(ctx.memoryFilePath !== undefined ? { explicitPath: ctx.memoryFilePath } : {}),
      ownerActorId: job.owner_actor_id ?? null,
      env: ctx.processEnv ?? process.env,
      homeDir,
      workspacesBaseDir: ctx.workspacesBaseDir,
    });
    const referenceStackTags = typeof ctx.referenceStackTags === "function"
      ? ctx.referenceStackTags(memoryFilePath)
      : ctx.referenceStackTags;

    // 1. Load the existing sovereign memory (disk is authoritative for user notes, while server-authoritative
    //    BOTCAMP_COMMERCIAL_RULES protected block from payload is merged in so local CLI runs always see active pricing rules)
    const diskMarkdown = readRegularTextFileNoFollow(memoryFilePath, MAX_MEMORY_FILE_BYTES);
    const payloadMarkdown = payload.existing_memory_markdown ?? "";
    const commercialBlockRe =
      /(?:^|\n)(?:##\s*商业报价与合同红线[^\n]*\n+)?[ \t]*<!--\s*BOTCAMP_COMMERCIAL_RULES_START\s*-->[\s\S]*?<!--\s*BOTCAMP_COMMERCIAL_RULES_END\s*-->[ \t]*/i;
    let baseMarkdown =
      diskMarkdown !== null && diskMarkdown.trim().length > 0 ? diskMarkdown : payloadMarkdown;
    if (baseMarkdown !== payloadMarkdown) {
      const serverCommercialMatch = commercialBlockRe.exec(payloadMarkdown);
      if (serverCommercialMatch) {
        const cleanBlock = serverCommercialMatch[0].replace(/^\n+/, "");
        if (commercialBlockRe.test(baseMarkdown)) {
          baseMarkdown = baseMarkdown.replace(commercialBlockRe, `\n${cleanBlock}`);
        } else {
          baseMarkdown = `${baseMarkdown.trimEnd()}\n\n${cleanBlock}\n`;
        }
      }
    }
    const baseParsed = parseBotcampMemoryMarkdown(baseMarkdown);
    const supplementIntents =
      baseMarkdown === payloadMarkdown
        ? []
        : parseBotcampMemoryMarkdown(payloadMarkdown).intents;
    const dismissedIds = payload.dismissed_intent_ids ?? [];
    const completedIds = payload.completed_intent_ids ?? [];
    const stagedAt = nowFn().toISOString();
    const existingIntents = mergeCliDiscoveredIntents(baseParsed.intents, supplementIntents, {
      dismissedIntentIds: dismissedIds,
      completedIntentIds: completedIds,
      now: stagedAt,
    });
    const seedMarkdown =
      baseMarkdown.trim().length > 0 && supplementIntents.length === 0 &&
      dismissedIds.length === 0 && completedIds.length === 0
        ? baseMarkdown
        : serializeBotcampMemoryMarkdown({
            bodyMarkdown: baseParsed.cleanMarkdown,
            intents: existingIntents,
            updatedAt: stagedAt,
            sourceCliFamily: family,
          });

    // 2. Stage into an isolated managed workspace the CLI may edit
    const layout = ctx.workspaceEngine.prepareAttemptWorkspace({
      attempt_id: job.job_id,
      permission_profile: "managed_workspace",
    });
    workspacePrepared = true;
    const stagedMemoryPath = path.join(layout.workspace_dir, BOTCAMP_MEMORY_FILENAME);
    fs.writeFileSync(stagedMemoryPath, seedMarkdown, { encoding: "utf8", mode: 0o600 });

    // 3. Discover safe native CLI memory pointers (metadata only)
    const connected = (payload.connected_cli_families ?? []).filter(isOarRuntimeFamily);
    const families: readonly OarRuntimeFamily[] =
      connected.length > 0 ? [...new Set<OarRuntimeFamily>([family, ...connected])] : [];
    const pointers: readonly CliMemoryPointer[] = discoverLocalCliMemoryPointers({
      homeDir,
      ...(families.length > 0 ? { families } : {}),
    });
    const inspectedSources = pointers
      .flatMap((p) => p.paths.map((abs) => displayPathForHome(abs, homeDir)))
      .slice(0, MAX_INSPECTED_SOURCES);

    const prompt = buildCliMemoryMaintenancePrompt({
      runtimeFamily: family,
      pulseMode: payload.pulse_mode,
      memoryFilePath: stagedMemoryPath,
      existingMemoryMarkdown: baseMarkdown.trim().length > 0 ? seedMarkdown : "",
      discoveredPointers: pointers,
      ...(payload.user_feedback_text !== undefined
        ? { userFeedbackText: payload.user_feedback_text }
        : {}),
      dismissedIntentIds: dismissedIds,
      completedIntentIds: completedIds,
    }) + "\n- 电脑可能由多人共用。只整理当前账号的记录，只读写本次工作区里的小本本，不要查找或引用其他账号的小本本。";

    await ctx.sendProgress(
      `小本本（${BOTCAMP_MEMORY_FILENAME}）已备好，找到 ${String(inspectedSources.length)} 处电脑上的助手记录，正在请 ${family} ${payload.pulse_mode === "feedback" ? "按你说的改一改" : "顺手整理一下"}…`,
    );

    // 4. Drive the user's own Agent CLI
    const launchConfig: ControlledOarLaunchConfig = {
      cwd: layout.effective_cwd,
      runtimeFamily: family,
      permissionProfile: "managed_workspace",
      managedWorkspaceRoot: layout.attempt_root_dir,
      ...(family === "codex" ? { nativePermissions: "inherit" as const } : {}),
      ...(family === "claude" ? { claudePermissionMode: "acceptEdits" as const } : {}),
      env: ctx.launchEnv,
    };
    // Streaming can produce thousands of deltas. Never queue a separate HTTP call per delta.
    let pendingProgress: Promise<void> | null = null;
    const turnResult = await runLiveOarTurn({
      runtimeFamily: family,
      prompt,
      launchConfig,
      timeoutMs: ctx.turnTimeoutMs,
      signal: ctx.signal,
      ...(ctx.customRuntime !== undefined ? { customRuntime: ctx.customRuntime } : {}),
      onProgress: (evt) => {
        if (pendingProgress === null) {
          pendingProgress = ctx.sendProgress(evt.summary)
            .catch(() => undefined)
            .finally(() => {
              pendingProgress = null;
            });
        }
      },
    }).catch((error: unknown) => {
      if (
        error instanceof OarTurnAbortedError ||
        error instanceof OarTurnTimeoutError ||
        error instanceof OarTurnOutputLimitError
      ) {
        throw error;
      }
      // Startup errors can embed native CLI diagnostics, which must stay on this device.
      throw new Error(`${family} 未能完成本次整理。请检查本机助手的安装和登录状态后重试。`);
    });
    await pendingProgress;
    if (ctx.signal.aborted) {
      throw new OarTurnAbortedError(family);
    }
    checkMemoryTurn(turnResult);

    // 5. Read back the CLI-updated memory (workspace file first, then stdout)
    const editedMarkdown = readRegularTextFileNoFollow(stagedMemoryPath, MAX_MEMORY_FILE_BYTES);
    let candidate: string | null = null;
    let channel: "workspace_file" | "assistant_stdout" = "workspace_file";
    if (
      editedMarkdown !== null &&
      editedMarkdown.trim().length > 0 &&
      editedMarkdown !== seedMarkdown
    ) {
      candidate = editedMarkdown;
    } else {
      channel = "assistant_stdout";
      candidate = extractMemoryMarkdownFromAssistantText(turnResult.assistantText);
      if (candidate === null) {
        const indexOnly = parseBotcampMemoryMarkdown(turnResult.assistantText);
        if (indexOnly.intents.length > 0) {
          candidate = serializeBotcampMemoryMarkdown({
            bodyMarkdown: baseParsed.cleanMarkdown,
            intents: indexOnly.intents,
            updatedAt: nowFn().toISOString(),
            sourceCliFamily: family,
          });
        }
      }
    }
    let unchanged = false;
    if (candidate === null) {
      if (
        payload.pulse_mode !== "discover" ||
        baseMarkdown.trim().length === 0 ||
        editedMarkdown !== seedMarkdown ||
        turnResult.assistantText.trim() !== CLI_MEMORY_UNCHANGED_MARKER
      ) {
        throw new Error(
          `${family} 没有返回可用的整理结果。请检查助手能否读取本地记录并写入 ${BOTCAMP_MEMORY_FILENAME} 后重试。`,
        );
      }
      // The CLI found nothing to change: keep (and re-normalize) the existing memory.
      candidate = seedMarkdown;
      channel = "workspace_file";
      unchanged = true;
    }

    // 6. Parse, normalize, merge (sticky statuses), redact
    const updatedAt = nowFn().toISOString();
    const candidateParsed = parseBotcampMemoryMarkdown(candidate);
    const candidateIntents = (
      candidateParsed.intents.length > 0
        ? candidateParsed.intents
        : extractIntentsFromHumanSections(candidateParsed.cleanMarkdown, family, updatedAt)
    ).map((i): CliDiscoveredIntent => ({
      ...i,
      source_cli_family: i.source_cli_family === "unknown" ? family : i.source_cli_family,
      // The CLI can suggest a time, never create or relink a schedule. The merge below
      // restores existing links and sticky user statuses from the original notebook.
      linked_schedule_id: null,
      status: i.status === "scheduled" ? "new" : i.status,
    }));
    if (candidateIntents.length === 0 && candidateParsed.cleanMarkdown.trim().length === 0) {
      throw new Error(`${family} 交回来的小本本（${BOTCAMP_MEMORY_FILENAME}）是空的，原来的内容已原样保留。`);
    }
    const mergedIntents = mergeCliDiscoveredIntents(existingIntents, candidateIntents, {
      dismissedIntentIds: dismissedIds,
      completedIntentIds: completedIds,
      now: updatedAt,
    }).map(redactIntentFields);
    // Carry the previous evolution log forward even if the CLI rewrote / dropped it.
    const baseEvolutionLog = extractBotcampMemorySections(baseMarkdown).evolutionLog;
    const bodySource =
      candidateParsed.cleanMarkdown.trim().length > 0
        ? candidateParsed.cleanMarkdown
        : baseParsed.cleanMarkdown;
    const bodyMarkdown = redactSensitiveDiagnostics(
      baseEvolutionLog.length > 0
        ? `${bodySource}\n\n## 整理记录\n\n${baseEvolutionLog.map((e) => `- ${e}`).join("\n")}\n`
        : bodySource,
    );
    const serialized = serializeBotcampMemoryMarkdown({
      bodyMarkdown,
      intents: mergedIntents,
      updatedAt,
      sourceCliFamily: family,
      inspectedSources,
    });
    // Final defence-in-depth pass; keep it only if the index still round-trips intact.
    const doubleRedacted = redactSensitiveDiagnostics(serialized);
    const doubleParsed = parseBotcampMemoryMarkdown(doubleRedacted);
    const finalMarkdown =
      doubleParsed.intents.length === mergedIntents.length ? doubleRedacted : serialized;
    const finalIntents = parseBotcampMemoryMarkdown(finalMarkdown).intents;

    // 7. A long-running turn must not commit to a path whose binding has changed.
    if (!hasMemoryOwner(memoryFilePath, memoryOwnerKey(job.owner_actor_id))) {
      throw new Error("小本本的账号归属已变更，未写入本次整理结果。");
    }
    writeFileAtomicSync(memoryFilePath, finalMarkdown);

    const existingIds = new Set(existingIntents.map((i) => i.intent_id));
    const callbackSummary = buildCliMemoryCallbackSummaryZh({
      family,
      pulseMode: payload.pulse_mode,
      intents: finalIntents,
      newCount: finalIntents.filter((i) => !existingIds.has(i.intent_id)).length,
      inspectedCount: inspectedSources.length,
      channel,
      unchanged,
    });
    const hostCapabilityFingerprint = buildHostCapabilityFingerprint({
      memoryMarkdown: finalMarkdown,
      intents: finalIntents,
      ...(referenceStackTags !== undefined ? { referenceStackTags } : {}),
      updatedAt,
    });
    const receipt: CliMemoryPulseReceiptWithFingerprint = Object.freeze({
      memory_markdown: finalMarkdown,
      memory_file_path: memoryFilePath,
      source_cli_family: family,
      inspected_sources: Object.freeze([...inspectedSources]),
      intents: finalIntents,
      pulse_mode: payload.pulse_mode,
      callback_summary_zh: callbackSummary,
      updated_at: updatedAt,
      host_capability_fingerprint: hostCapabilityFingerprint,
    });

    // Local persistence SUCCEEDED: never invert into `/fail` if receipt delivery fails.
    const delivered = await ctx.postComplete({
      assistant_text: callbackSummary,
      artifacts: [
        {
          title: `我的小本本 (${BOTCAMP_MEMORY_FILENAME})`,
          filename: BOTCAMP_MEMORY_FILENAME,
          language: "markdown",
          content: finalMarkdown,
          summary: "我的小本本（已去掉密钥等敏感信息）",
        },
      ],
      unified_diff: null,
      diff_sha256: null,
      has_source_changes: false,
      memory_pulse_receipt: receipt,
    });
    if (!delivered.ok) {
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "failed" as const,
        errorMessage:
          delivered.errorMessage ??
          `Failed to deliver memory_pulse completion receipt (HTTP ${String(delivered.status)}).`,
      });
    }
    if (ctx.onRuntimeTurnSucceeded) {
      try {
        ctx.onRuntimeTurnSucceeded(family);
      } catch {
        // Callback errors must not fail an already-completed job
      }
    }
    return Object.freeze({ claimed: true, jobId: job.job_id, status: "completed" as const });
  } catch (error) {
    if (error instanceof OarTurnAbortedError || ctx.signal.aborted) {
      try {
        await ctx.postStopped();
      } catch {
        // Ignore report failure if API went offline
      }
      return Object.freeze({ claimed: true, jobId: job.job_id, status: "stopped" as const });
    }
    const safeError = error instanceof OarTurnTimeoutError
      ? `${family} 整理超时（${String(Math.ceil(error.timeoutMs / 1000))} 秒），请稍后重试。`
      : error instanceof OarTurnOutputLimitError
        ? `${family} 返回的内容过多，未保存不完整的结果。请重试或更换助手。`
        : redactSensitiveDiagnostics(error instanceof Error ? error.message : String(error));
    try {
      await ctx.postFail(safeError);
    } catch {
      // Ignore report failure if API went offline
    }
    return Object.freeze({
      claimed: true,
      jobId: job.job_id,
      status: "failed" as const,
      errorMessage: safeError,
    });
  } finally {
    if (workspacePrepared) {
      try {
        ctx.workspaceEngine.cleanupAttemptWorkspace(job.job_id);
      } catch {
        // Ignore cleanup errors on temp directories
      }
    }
  }
}
