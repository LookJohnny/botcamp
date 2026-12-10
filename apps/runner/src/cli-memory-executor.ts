import { randomUUID } from "node:crypto";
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
  type OarRuntimeFamily,
} from "@botcamp/contracts";
import {
  OarTurnAbortedError,
  buildCliMemoryMaintenancePrompt,
  discoverLocalCliMemoryPointers,
  runLiveOarTurn,
  type CliMemoryPointer,
  type ControlledOarLaunchConfig,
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

function isWritableDirectory(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.statSync(dir);
    if (!st.isDirectory()) {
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
  const tmp = path.join(
    path.dirname(targetPath),
    `.${BOTCAMP_MEMORY_FILENAME}.${String(process.pid)}.${randomUUID()}.migrate.tmp`,
  );
  try {
    fs.writeFileSync(tmp, legacyContent, { encoding: "utf8", mode: 0o600, flag: "wx" });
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

/**
 * Resolves the persistent 「我的小本本」 path:
 * explicit option → `BOTCAMP_MEMORY_FILE_PATH` → `~/.botcamp/MEMORY.md`,
 * falling back to `<workspacesBaseDir>/.botcamp-memory/MEMORY.md` when the
 * preferred location is unwritable (or occupied by a directory). Default locations
 * auto-migrate a sibling legacy `BOTCAMP_MEMORY.md` (see {@link migrateLegacyBotcampMemoryFile}).
 */
export function resolveBotcampMemoryFilePath(
  options: ResolveBotcampMemoryFilePathOptions,
): string {
  const env = options.env ?? process.env;
  const fromEnv = env[BOTCAMP_MEMORY_FILE_PATH_ENV]?.trim() ?? "";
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
    if (isDefaultLocation) {
      migrateLegacyBotcampMemoryFile(preferred);
    }
    return preferred;
  }
  const fallbackDir = path.join(path.resolve(options.workspacesBaseDir), ".botcamp-memory");
  fs.mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
  const fallbackPath = path.join(fallbackDir, BOTCAMP_MEMORY_FILENAME);
  migrateLegacyBotcampMemoryFile(fallbackPath);
  return fallbackPath;
}

/** Reads a regular (non-symlink) UTF-8 file up to `maxBytes`; returns null otherwise. */
function readRegularTextFileNoFollow(absPath: string, maxBytes: number): string | null {
  let fd: number;
  try {
    const st = fs.lstatSync(absPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) {
      return null;
    }
    fd = fs.openSync(absPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) {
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
    return buf.subarray(0, offset).toString("utf8");
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Atomic same-directory write (`tmp` + `rename`) with owner-only permissions. */
export function writeFileAtomicSync(absPath: string, content: string): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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

function buildCallbackSummaryZh(params: {
  readonly family: string;
  readonly pulseMode: CliMemoryPulseMode;
  readonly intents: readonly CliDiscoveredIntent[];
  readonly newCount: number;
  readonly inspectedCount: number;
  readonly channel: "workspace_file" | "assistant_stdout";
  readonly unchanged?: boolean;
}): string {
  const explicitOpen = params.intents.filter(
    (i) => i.kind === "explicit" && i.status !== "completed" && i.status !== "dismissed",
  ).length;
  const latentOpen = params.intents.filter(
    (i) => i.kind === "latent" && i.status !== "completed" && i.status !== "dismissed",
  ).length;
  const lead =
    params.pulseMode === "feedback"
      ? `已按你说的改好小本本（${BOTCAMP_MEMORY_FILENAME}）`
      : `已顺手帮你整理好小本本（${BOTCAMP_MEMORY_FILENAME}）`;
  const top = params.intents
    .filter((i) => i.status === "new" || i.status === "active")
    .slice(0, 3)
    .map((i) => `「${i.title}」`)
    .join("、");
  return [
    ...(params.unchanged === true ? ["这次没发现什么新变化。"] : []),
    `${lead}：手头在忙 ${String(explicitOpen)} 件、帮你留心 ${String(latentOpen)} 件。`,
    `这次新记下 ${String(params.newCount)} 件，${params.family} 翻看了 ${String(params.inspectedCount)} 处电脑上的助手记录${params.channel === "assistant_stdout" ? "（内容从助手回复里带回）" : ""}。`,
    ...(top.length > 0 ? [`可以先看看：${top}。`] : []),
  ].join("");
}

// ---------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------

export interface MemoryPulseCompleteReceipt {
  readonly ok: boolean;
  readonly status: number;
  readonly errorMessage?: string;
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
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  readonly sendProgress: (summary: string, partialText?: string) => Promise<void>;
  readonly postComplete: (
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<MemoryPulseCompleteReceipt>;
  readonly postFail: (errorMessage: string) => Promise<void>;
  readonly postStopped: (partialText: string) => Promise<void>;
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
  let latestPartialText = "";

  try {
    const payload = parseMemoryPulsePayload(job.memory_pulse_payload_json);
    const memoryFilePath = resolveBotcampMemoryFilePath({
      ...(ctx.memoryFilePath !== undefined ? { explicitPath: ctx.memoryFilePath } : {}),
      env: ctx.processEnv ?? process.env,
      homeDir,
      workspacesBaseDir: ctx.workspacesBaseDir,
    });

    // 1. Load the existing sovereign memory (disk is authoritative, payload supplements)
    const diskMarkdown = readRegularTextFileNoFollow(memoryFilePath, MAX_MEMORY_FILE_BYTES);
    const payloadMarkdown = payload.existing_memory_markdown ?? "";
    const baseMarkdown =
      diskMarkdown !== null && diskMarkdown.trim().length > 0 ? diskMarkdown : payloadMarkdown;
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
      existingMemoryMarkdown: seedMarkdown,
      discoveredPointers: pointers,
      ...(payload.user_feedback_text !== undefined
        ? { userFeedbackText: payload.user_feedback_text }
        : {}),
      dismissedIntentIds: dismissedIds,
      completedIntentIds: completedIds,
    });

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
    let pendingProgress = Promise.resolve();
    const turnResult = await runLiveOarTurn({
      runtimeFamily: family,
      prompt,
      launchConfig,
      timeoutMs: ctx.turnTimeoutMs,
      signal: ctx.signal,
      ...(ctx.customRuntime !== undefined ? { customRuntime: ctx.customRuntime } : {}),
      onProgress: (evt) => {
        if (evt.partialText !== undefined && evt.partialText.length > 0) {
          latestPartialText = evt.partialText;
        }
        pendingProgress = pendingProgress.then(() =>
          ctx.sendProgress(evt.summary),
        );
      },
    });
    await pendingProgress;
    if (ctx.signal.aborted) {
      throw new OarTurnAbortedError(family, latestPartialText);
    }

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
      if (baseMarkdown.trim().length === 0) {
        throw new Error(
          `${family} 这次没有改小本本（${BOTCAMP_MEMORY_FILENAME}），回复里也没找到能看懂的小本本内容。`,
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
    ).map((i) =>
      i.source_cli_family === "unknown" ? Object.freeze({ ...i, source_cli_family: family }) : i,
    );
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

    // 7. Atomically persist 「我的小本本」
    writeFileAtomicSync(memoryFilePath, finalMarkdown);

    const existingIds = new Set(existingIntents.map((i) => i.intent_id));
    const callbackSummary = buildCallbackSummaryZh({
      family,
      pulseMode: payload.pulse_mode,
      intents: finalIntents,
      newCount: finalIntents.filter((i) => !existingIds.has(i.intent_id)).length,
      inspectedCount: inspectedSources.length,
      channel,
      unchanged,
    });
    const receipt: CliMemoryPulseReceipt = Object.freeze({
      memory_markdown: finalMarkdown,
      memory_file_path: memoryFilePath,
      source_cli_family: family,
      inspected_sources: Object.freeze([...inspectedSources]),
      intents: finalIntents,
      pulse_mode: payload.pulse_mode,
      callback_summary_zh: callbackSummary,
      updated_at: updatedAt,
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
      const partial =
        error instanceof OarTurnAbortedError && error.partialText.length > 0
          ? error.partialText
          : latestPartialText;
      try {
        await ctx.postStopped(redactSensitiveDiagnostics(partial));
      } catch {
        // Ignore report failure if API went offline
      }
      return Object.freeze({ claimed: true, jobId: job.job_id, status: "stopped" as const });
    }
    const safeError = redactSensitiveDiagnostics(
      error instanceof Error ? error.message : String(error),
    );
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
