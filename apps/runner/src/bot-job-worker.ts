import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  redactSensitiveDiagnostics,
  type ConnectionInspection,
} from "@botcamp/agent-adapter";
import {
  OarTurnAbortedError,
  runLiveOarTurn,
  type ControlledOarLaunchConfig,
  type ControlledOarRuntimeFamily,
  type OarRuntime,
} from "@botcamp/oar-host";
import { executeMemoryPulseJob } from "./cli-memory-executor.js";
import { isSensitiveSecretFile } from "./data-plane-transfer.js";
import {
  ManagedWorkspaceEngine,
  WorkspaceWriteBackConflictError,
  validateSafeSourceProjectDir,
  type StagedInputFile,
  type WorkspacePatchManifestEntry,
} from "./managed-workspace.js";

export interface RunnerInputFileManifestItem {
  readonly upload_id: string | null;
  readonly relative_path: string;
  readonly mime_type: string;
  readonly byte_length: number;
  readonly sha256: string;
  readonly inline_data_base64?: string;
}

export interface ClaimedRunnerBotJob {
  readonly job_id: string;
  readonly job_kind?:
    | "execute"
    | "apply_changes"
    | "rollback_changes"
    | "memory_pulse";
  /** JSON-encoded `CliMemoryPulseJobPayload` for `job_kind: "memory_pulse"`. */
  readonly memory_pulse_payload_json?: string | null;
  readonly task_id: string | null;
  readonly thread_id: string | null;
  readonly bot_message_id: string | null;
  readonly target_comment_post_id: string | null;
  readonly parent_comment_id: string | null;
  readonly bot_handle: string;
  readonly oar_runtime_family: ControlledOarRuntimeFamily;
  readonly permission_profile: "read_only_probe" | "managed_workspace";
  readonly prompt: string;
  readonly source_project_dir: string | null;
  readonly target_attempt_id?: string | null;
  readonly expected_diff_sha256?: string | null;
  readonly patch_manifest_json?: string | null;
  readonly input_files_json?: string | null;
  readonly task_grant_token?: string | null;
  readonly task_grant_expires_at?: string | null;
  readonly input_file_manifests?: readonly RunnerInputFileManifestItem[];
  readonly delegation_depth?: number;
  readonly review_id?: string | null;
  readonly lease_epoch?: number;
}

export interface RunnerArtifactPayload {
  readonly title?: string;
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly unified_diff?: string | null;
  readonly summary?: string;
  readonly change_kind?: "added" | "modified" | "deleted" | null;
  readonly base_sha256?: string | null;
  readonly next_sha256?: string | null;
  readonly base_content?: string | null;
  readonly content_base64?: string | null;
  readonly base_content_base64?: string | null;
  readonly base_mode?: number | null;
  readonly next_mode?: number | null;
}

export type RunnerControlDirective =
  | "pause"
  | "resume"
  | "emergency_stop"
  | "reprobe";

export interface LocalBotJobWorkerOptions {
  readonly apiUrl: string;
  readonly deviceCredential: string;
  readonly workspacesBaseDir?: string;
  readonly pollIntervalMs?: number;
  readonly turnTimeoutMs?: number;
  readonly fetchTimeoutMs?: number;
  readonly defaultSourceProjectDir?: string | null;
  readonly allowedSourceRoots?: readonly string[];
  readonly isPaused?: () => boolean;
  readonly env?: Readonly<Record<string, string | null>>;
  readonly envAllowlist?: ReadonlySet<string>;
  readonly fetchImpl?: typeof fetch;
  readonly customRuntimes?: Readonly<
    Partial<Record<ControlledOarRuntimeFamily, OarRuntime>>
  >;
  readonly onRuntimeTurnSucceeded?: (
    runtimeFamily: ControlledOarRuntimeFamily,
  ) => void;
  readonly onControlDirective?: (
    directive: RunnerControlDirective,
  ) => Promise<void> | void;
  /**
   * Persistent 「我的小本本」 `MEMORY.md` path override for `memory_pulse` jobs (defaults to
   * `BOTCAMP_MEMORY_FILE_PATH` or `~/.botcamp/MEMORY.md`, auto-migrating a legacy
   * `~/.botcamp/BOTCAMP_MEMORY.md`).
   */
  readonly memoryFilePath?: string;
  /** Home directory used for Agent CLI memory pointer discovery (defaults to `os.homedir()`). */
  readonly memoryHomeDir?: string;
  /** Turn timeout for `memory_pulse` jobs (defaults to max(turnTimeoutMs, 300s)). */
  readonly memoryPulseTurnTimeoutMs?: number;
}

export function connectorIdForRuntimeFamily(
  runtimeFamily: ControlledOarRuntimeFamily,
): string {
  return `oar-${runtimeFamily}-local`;
}

/**
 * Promotes a runtime's inspection snapshot to `available` once a real live OAR turn
 * succeeds on it (proving native CLI installation, authentication, and model readiness).
 */
export function promoteRuntimeInspectionAvailable(
  inspections: readonly ConnectionInspection[],
  runtimeFamily: ControlledOarRuntimeFamily,
  observedAt: string = new Date().toISOString(),
): readonly ConnectionInspection[] {
  const targetConnectorId = connectorIdForRuntimeFamily(runtimeFamily);
  let matched = false;
  const updated = inspections.map((item) => {
    if (item.connector_id !== targetConnectorId) {
      return item;
    }
    matched = true;
    return Object.freeze({
      ...item,
      state: "available" as const,
      runtime_installed: true,
      authenticated: true,
      model_ready: true,
      device_online: true,
      observed_at: observedAt,
    });
  });
  if (!matched) {
    updated.push(
      Object.freeze({
        connector_id: targetConnectorId,
        state: "available" as const,
        runtime_installed: true,
        authenticated: true,
        model_ready: true,
        device_online: true,
        os_sandbox_enforced: false,
        permission_boundary_note: "受控隔离工作区执行（已验证实时会话就绪）",
        adapter_version: "0.2.0",
        runtime_version: "live-verified",
        observed_at: observedAt,
      }),
    );
  }
  return Object.freeze(updated);
}

/**
 * Merges a lightweight `local`-depth probe with previously confirmed authenticated runtimes:
 * - Preserves `available` / `authenticated: true` / `model_ready: true` when the runtime is
 *   still installed and online locally (avoiding regressing `available` back to `needs_login`).
 * - Honestly drops confirmation if the runtime disappears (`runtime_installed: false`).
 */
export function mergeRuntimeInspectionsWithConfirmedAuth(
  freshInspections: readonly ConnectionInspection[],
  confirmedReadyConnectors: Set<string>,
): readonly ConnectionInspection[] {
  return Object.freeze(
    freshInspections.map((item) => {
      if (item.authenticated && item.state === "available") {
        confirmedReadyConnectors.add(item.connector_id);
        return item;
      }
      if (!item.runtime_installed) {
        confirmedReadyConnectors.delete(item.connector_id);
        return item;
      }
      if (
        confirmedReadyConnectors.has(item.connector_id) &&
        item.runtime_installed &&
        item.device_online &&
        item.state === "needs_login"
      ) {
        return Object.freeze({
          ...item,
          state: "available" as const,
          authenticated: true,
          model_ready: true,
        });
      }
      return item;
    }),
  );
}

export interface BotJobPollOutcome {
  readonly claimed: boolean;
  readonly jobId: string | null;
  readonly status: "idle" | "paused" | "completed" | "stopped" | "failed";
  readonly errorMessage?: string;
}

const DEFAULT_POLL_INTERVAL_MS = 800;
const DEFAULT_TURN_TIMEOUT_MS = 60_000;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_MEMORY_PULSE_TURN_TIMEOUT_MS = 420_000;
const MAX_UPLOAD_ARTIFACT_TEXT_BYTES = 512 * 1024;
const SENSITIVE_CONTENT_PROBE_BYTES = 16 * 1024;
const COMPLETE_RECEIPT_RETRY_BACKOFFS_MS = [100, 250] as const;

function hasParentTraversalSegment(relPath: string): boolean {
  return relPath.split("/").some((segment) => segment === "..");
}

function readFileBoundedWithStat(
  absPath: string,
  maxBytes: number,
): {
  readonly exists: boolean;
  readonly size: number;
  readonly bytes: Buffer | null;
  readonly probe: Buffer | undefined;
} {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(absPath);
  } catch {
    return { exists: false, size: 0, bytes: null, probe: undefined };
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    return { exists: false, size: 0, bytes: null, probe: undefined };
  }
  const fd = fs.openSync(absPath, "r");
  try {
    const fdStat = fs.fstatSync(fd);
    const size = fdStat.size;
    if (size <= maxBytes) {
      const buf = Buffer.allocUnsafe(size);
      let offset = 0;
      while (offset < size) {
        const n = fs.readSync(fd, buf, offset, size - offset, offset);
        if (n <= 0) {
          break;
        }
        offset += n;
      }
      const exact = offset === size ? buf : buf.subarray(0, offset);
      return { exists: true, size: exact.length, bytes: exact, probe: exact };
    }
    const probeLen = Math.min(size, SENSITIVE_CONTENT_PROBE_BYTES);
    const probeBuf = Buffer.allocUnsafe(probeLen);
    let offset = 0;
    while (offset < probeLen) {
      const n = fs.readSync(fd, probeBuf, offset, probeLen - offset, offset);
      if (n <= 0) {
        break;
      }
      offset += n;
    }
    return {
      exists: true,
      size,
      bytes: null,
      probe: probeBuf.subarray(0, offset),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const EXTENSION_LANGUAGES: Readonly<Record<string, string>> = Object.freeze({
  ".ts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "jsx",
  ".mjs": "javascript",
  ".json": "json",
  ".md": "markdown",
  ".sql": "sql",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".css": "css",
  ".html": "html",
  ".sh": "bash",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".diff": "diff",
});

function inferLanguage(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return EXTENSION_LANGUAGES[ext] ?? "text";
}

const SENSITIVE_SUBPROCESS_ENV_KEYS = new Set<string>([
  "BOTCAMP_DEVICE_CREDENTIAL",
  "BOTCAMP_DEV_DEVICE_CREDENTIAL",
  "BOTCAMP_TASK_GRANT_TOKEN",
  "BOTCAMP_RUNNER_LOCAL_TOKEN",
  "BOTCAMP_SESSION_TOKEN",
  "BOTCAMP_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "DATABASE_URL",
  "PGPASSWORD",
]);

const SUBPROCESS_ENV_ALLOWLIST = new Set<string>([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "TERM",
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "NODE_ENV",
]);

function isSensitiveSubprocessEnvKey(
  key: string,
  extraAllowlist?: ReadonlySet<string>,
): boolean {
  const trimmed = key.trim();
  const upper = trimmed.toUpperCase();
  if (upper.length === 0) {
    return true;
  }
  if (
    SUBPROCESS_ENV_ALLOWLIST.has(upper) ||
    extraAllowlist?.has(trimmed) === true ||
    extraAllowlist?.has(upper) === true
  ) {
    return false;
  }
  if (SENSITIVE_SUBPROCESS_ENV_KEYS.has(upper)) {
    return true;
  }
  if (/^AWS_/.test(upper)) {
    return true;
  }
  if (
    /^BOTCAMP_.*(?:CREDENTIAL|TOKEN|SECRET|KEY|PASSWORD)$/.test(upper) ||
    /(?:_API_KEY|_SECRET|_TOKEN|_PASSWORD|PRIVATE_KEY)$/i.test(upper) ||
    /(?:^|_)(?:API_KEY|ACCESS_TOKEN|SECRET_KEY|PRIVATE_KEY|AUTH_TOKEN|DEVICE_CREDENTIAL|GRANT_TOKEN|PASSWORD)$/.test(
      upper,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Strips BotCamp device/grant credentials and host cloud API keys from a subprocess
 * environment map (omitting sensitive keys). Kept compatible with standalone `env`
 * consumers (`TASK-V09-STEP5`, `AT-34`).
 */
export function buildSanitizedSubprocessEnv(
  baseEnv?: Readonly<Record<string, string | null | undefined>>,
  allowlist?: ReadonlySet<string>,
): Readonly<Record<string, string>> {
  const source = baseEnv ?? buildDefaultExecutionEnv();
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string") {
      continue;
    }
    if (isSensitiveSubprocessEnvKey(key, allowlist)) {
      continue;
    }
    sanitized[key] = value;
  }
  return Object.freeze(sanitized);
}

/**
 * Builds an `@botiverse/oar` `sessionEnvironment` overlay (`Record<string, string | null>`)
 * where every sensitive key present in `hostEnv` (`process.env`), `baseEnv`, or the built-in
 * sensitive blocklist is EXPLICITLY mapped to `null` so OAR strips it from the child env
 * instead of inheriting host secrets (`OPENAI_API_KEY`, `AWS_*`, `DATABASE_URL`, `*_TOKEN`, etc.).
 */
export function buildSanitizedOarEnvOverlay(
  baseEnv?: Readonly<Record<string, string | null | undefined>>,
  hostEnv: Readonly<Record<string, string | undefined>> = process.env,
  allowlist?: ReadonlySet<string>,
): Readonly<Record<string, string | null>> {
  const source = baseEnv ?? buildDefaultExecutionEnv();
  const overlay: Record<string, string | null> = {};

  for (const [key, value] of Object.entries(source)) {
    if (value === null) {
      overlay[key] = null;
      continue;
    }
    if (typeof value !== "string") {
      continue;
    }
    if (isSensitiveSubprocessEnvKey(key, allowlist)) {
      overlay[key] = null;
      continue;
    }
    overlay[key] = value;
  }

  for (const secretKey of SENSITIVE_SUBPROCESS_ENV_KEYS) {
    if (!isSensitiveSubprocessEnvKey(secretKey, allowlist)) {
      continue;
    }
    overlay[secretKey] = null;
  }

  for (const hostKey of Object.keys(hostEnv)) {
    if (isSensitiveSubprocessEnvKey(hostKey, allowlist)) {
      overlay[hostKey] = null;
    }
  }

  return Object.freeze(overlay);
}

function buildDefaultExecutionEnv(): Readonly<Record<string, string | null>> {
  const localBin = path.join(os.homedir(), ".local", "bin");
  const basePath =
    process.env["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
  const segments = basePath.split(path.delimiter);
  const fullPath = segments.includes(localBin)
    ? basePath
    : `${localBin}${path.delimiter}${basePath}`;
  return { PATH: fullPath };
}

function extractFencedArtifactBlocks(
  text: string,
): readonly RunnerArtifactPayload[] {
  const out: RunnerArtifactPayload[] = [];
  const seen = new Set<string>();
  const fenceRegex =
    /```(artifact|[a-zA-Z0-9_+-]+):([^\n\r`]+)\r?\n([\s\S]*?)```/g;

  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const tag = (match[1] ?? "").trim().toLowerCase();
    const rawName = (match[2] ?? "").trim();
    const content = match[3] ?? "";
    if (tag !== "artifact" && !/[./]/.test(rawName)) {
      continue;
    }
    const safeName = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
    if (
      safeName.length === 0 ||
      hasParentTraversalSegment(safeName) ||
      safeName.includes("\0") ||
      seen.has(safeName)
    ) {
      continue;
    }
    const cleanedContent = content.replace(/\n$/, "");
    if (isSensitiveSecretFile(safeName, Buffer.from(cleanedContent, "utf8"))) {
      continue;
    }
    seen.add(safeName);
    out.push(
      Object.freeze({
        filename: safeName,
        language: tag === "artifact" ? inferLanguage(safeName) : tag,
        content: cleanedContent,
        summary: `从回复自动提取产物：${safeName}`,
      }),
    );
  }
  return Object.freeze(out);
}

/**
 * Local Bot Job Worker (`TASK-V08-STEP2`):
 * Claims queued `local_oar` jobs from `/v1/runner/jobs/claim` using `x-device-credential`,
 * isolates execution inside `ManagedWorkspaceEngine`, drives real OAR sessions via
 * `runLiveOarTurn`, filters sensitive files, computes workspace Unified Diffs, and reports
 * live `progress` + `complete`/`fail` back to the BotCamp API gateway.
 */
export class LocalBotJobWorker {
  private readonly apiUrl: string;
  private readonly deviceCredential: string;
  private readonly workspacesBaseDir: string;
  private readonly pollIntervalMs: number;
  private readonly turnTimeoutMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly defaultSourceProjectDir: string | null;
  private readonly allowedSourceRoots: readonly string[];
  private readonly isPaused: () => boolean;
  private env: Readonly<Record<string, string | null>>;
  private readonly envAllowlist: ReadonlySet<string> | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly customRuntimes: Readonly<
    Partial<Record<ControlledOarRuntimeFamily, OarRuntime>>
  >;
  private readonly onRuntimeTurnSucceeded:
    | ((runtimeFamily: ControlledOarRuntimeFamily) => void)
    | null;
  private readonly onControlDirective:
    | ((directive: RunnerControlDirective) => Promise<void> | void)
    | null;
  private readonly memoryFilePath: string | undefined;
  private readonly memoryHomeDir: string | undefined;
  private readonly memoryPulseTurnTimeoutMs: number;
  updateExecutionEnv(nextEnv: Readonly<Record<string, string | null>>): void {
    this.env = nextEnv;
  }

  private readonly workspaceEngine: ManagedWorkspaceEngine;
  private readonly activeJobControllers = new Map<string, AbortController>();
  private readonly activeJobLeases = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private busy = false;

  constructor(options: LocalBotJobWorkerOptions) {
    this.apiUrl = options.apiUrl.trim().replace(/\/+$/, "");
    this.deviceCredential = options.deviceCredential.trim();
    this.workspacesBaseDir = path.resolve(
      options.workspacesBaseDir ??
        path.join(os.tmpdir(), "botcamp-runner-workspaces"),
    );
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
    this.fetchTimeoutMs = Math.max(
      100,
      options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
    );
    this.defaultSourceProjectDir = options.defaultSourceProjectDir ?? null;
    this.allowedSourceRoots = Object.freeze([
      ...(options.allowedSourceRoots ?? []),
    ]);
    this.isPaused = options.isPaused ?? (() => false);
    this.env = options.env ?? buildDefaultExecutionEnv();
    this.envAllowlist = options.envAllowlist;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.customRuntimes = options.customRuntimes ?? {};
    this.onRuntimeTurnSucceeded = options.onRuntimeTurnSucceeded ?? null;
    this.onControlDirective = options.onControlDirective ?? null;
    this.memoryFilePath = options.memoryFilePath;
    this.memoryHomeDir = options.memoryHomeDir;
    this.memoryPulseTurnTimeoutMs =
      options.memoryPulseTurnTimeoutMs ??
      Math.max(this.turnTimeoutMs, DEFAULT_MEMORY_PULSE_TURN_TIMEOUT_MS);
    this.workspaceEngine = new ManagedWorkspaceEngine(this.workspacesBaseDir, {
      allowedSourceRoots: this.allowedSourceRoots,
    });
  }

  abortAllActiveJobs(_reason?: string): number {
    let aborted = 0;
    for (const controller of this.activeJobControllers.values()) {
      if (!controller.signal.aborted) {
        controller.abort();
        aborted += 1;
      }
    }
    return aborted;
  }

  getActiveJobLeases(): readonly {
    readonly job_id: string;
    readonly lease_epoch: number;
  }[] {
    return Object.freeze(
      [...this.activeJobLeases.entries()].map(([job_id, lease_epoch]) =>
        Object.freeze({ job_id, lease_epoch }),
      ),
    );
  }

  private buildJobLeaseHeaders(
    job: ClaimedRunnerBotJob,
    includeTaskGrant = false,
  ): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    if (typeof job.lease_epoch === "number" && Number.isFinite(job.lease_epoch)) {
      out["x-runner-lease-epoch"] = String(job.lease_epoch);
    }
    if (includeTaskGrant && job.task_grant_token) {
      out["x-task-grant-token"] = job.task_grant_token;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  private async postCompleteReceiptWithRetry(
    job: ClaimedRunnerBotJob,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly errorMessage?: string }> {
    const fullPayload = {
      ...payload,
      ...(typeof job.lease_epoch === "number" && Number.isFinite(job.lease_epoch)
        ? { lease_epoch: job.lease_epoch }
        : {}),
    };
    const extraHeaders = this.buildJobLeaseHeaders(job, true);
    const maxAttempts = COMPLETE_RECEIPT_RETRY_BACKOFFS_MS.length + 1;
    let lastStatus = 0;
    let lastError = "Failed to deliver runner job completion receipt.";

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const res = await this.postRunnerControlJson(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/complete`,
          fullPayload,
          extraHeaders,
        );
        if (res.ok) {
          return { ok: true, status: res.status };
        }
        lastStatus = res.status;
        lastError = `Failed to complete runner job (HTTP ${String(res.status)}).`;
        const retryableStatus =
          res.status === 408 || res.status === 429 || res.status >= 500;
        if (!retryableStatus || attempt >= COMPLETE_RECEIPT_RETRY_BACKOFFS_MS.length) {
          break;
        }
      } catch (err) {
        lastStatus = 0;
        lastError = redactSensitiveDiagnostics(
          err instanceof Error ? err.message : String(err),
        );
        if (attempt >= COMPLETE_RECEIPT_RETRY_BACKOFFS_MS.length) {
          break;
        }
      }
      const backoffMs = COMPLETE_RECEIPT_RETRY_BACKOFFS_MS[attempt] ?? 100;
      await delayMs(backoffMs);
    }

    return { ok: false, status: lastStatus, errorMessage: lastError };
  }

  private async applyControlDirectives(
    directives: readonly RunnerControlDirective[] | undefined,
  ): Promise<void> {
    if (!directives || directives.length === 0) {
      return;
    }
    for (const directive of directives) {
      if (directive === "emergency_stop") {
        this.abortAllActiveJobs("emergency_stop");
      }
      if (this.onControlDirective) {
        try {
          await this.onControlDirective(directive);
        } catch {
          // Keep directive dispatch resilient across individual handler errors
        }
      }
    }
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext(50);
  }

  stop(reason = "worker_stopped"): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.abortAllActiveJobs(reason);
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) {
      return;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tickLoop();
    }, delayMs);
    this.timer.unref();
  }

  private async tickLoop(): Promise<void> {
    if (!this.running) {
      return;
    }
    try {
      const outcome = await this.pollOnce();
      this.scheduleNext(outcome.claimed ? 15 : this.pollIntervalMs);
    } catch {
      this.scheduleNext(this.pollIntervalMs);
    }
  }

  private async getRunnerControlJson<T = unknown>(
    routePath: string,
    timeoutMs = this.fetchTimeoutMs,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly body: T | null }> {
    const response = await this.fetchImpl(`${this.apiUrl}${routePath}`, {
      method: "GET",
      headers: {
        "x-device-credential": this.deviceCredential,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text().catch(() => "");
    let body: T | null = null;
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text) as T;
      } catch {
        body = null;
      }
    }
    return { ok: response.ok, status: response.status, body };
  }

  private async postRunnerControlJson<T = unknown>(
    routePath: string,
    payload: unknown,
    extraHeaders?: Readonly<Record<string, string>>,
    timeoutMs = this.fetchTimeoutMs,
  ): Promise<{ readonly ok: boolean; readonly status: number; readonly body: T | null }> {
    const response = await this.fetchImpl(`${this.apiUrl}${routePath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-device-credential": this.deviceCredential,
        ...(extraHeaders ?? {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text().catch(() => "");
    let body: T | null = null;
    if (text.trim().length > 0) {
      try {
        body = JSON.parse(text) as T;
      } catch {
        body = null;
      }
    }
    return { ok: response.ok, status: response.status, body };
  }

  private async fetchScopedInputFiles(
    job: ClaimedRunnerBotJob,
  ): Promise<readonly StagedInputFile[]> {
    if (job.input_file_manifests === undefined) {
      return this.parseInputFiles(job.input_files_json);
    }
    if (job.input_file_manifests.length === 0) {
      return Object.freeze([]);
    }

    const out: StagedInputFile[] = [];
    const seenPaths = new Set<string>();
    const MAX_SINGLE_INPUT_BYTES = 2 * 1024 * 1024;

    for (const item of job.input_file_manifests) {
      const normalized = item.relative_path
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+/, "");
      if (
        normalized.length === 0 ||
        hasParentTraversalSegment(normalized) ||
        normalized.includes("\0") ||
        seenPaths.has(normalized) ||
        isSensitiveSecretFile(normalized)
      ) {
        continue;
      }

      if (typeof item.upload_id === "string" && item.upload_id.trim().length > 0) {
        const grantToken = job.task_grant_token?.trim() ?? "";
        if (grantToken.length === 0) {
          throw new Error(
            `Missing task_grant_token required to fetch scoped input "${item.upload_id}".`,
          );
        }
        // Strictly present ONLY x-task-grant-token (NEVER x-device-credential!) on data-plane download
        const response = await this.fetchImpl(
          `${this.apiUrl}/v1/runner/jobs/${encodeURIComponent(job.job_id)}/inputs/${encodeURIComponent(item.upload_id)}`,
          {
            method: "GET",
            headers: {
              "x-task-grant-token": grantToken,
            },
            signal: AbortSignal.timeout(this.fetchTimeoutMs),
          },
        );
        if (!response.ok) {
          throw new Error(
            `Failed to download scoped input "${item.upload_id}" (HTTP ${String(response.status)}).`,
          );
        }
        const payload = (await response.json()) as {
          readonly content_base64?: string;
          readonly byte_length?: number;
          readonly sha256?: string;
        };
        if (
          typeof payload.content_base64 !== "string" ||
          payload.content_base64.length === 0
        ) {
          throw new Error(
            `Scoped input "${item.upload_id}" returned empty content payload.`,
          );
        }
        const buf = Buffer.from(payload.content_base64, "base64");
        if (
          buf.byteLength === 0 ||
          buf.byteLength > MAX_SINGLE_INPUT_BYTES ||
          (item.byte_length > 0 && buf.byteLength !== item.byte_length)
        ) {
          throw new Error(
            `Scoped input "${item.upload_id}" byte length mismatch (expected=${String(item.byte_length)}, actual=${String(buf.byteLength)}).`,
          );
        }
        const actualSha256 = createHash("sha256").update(buf).digest("hex");
        if (item.sha256.length > 0 && actualSha256 !== item.sha256) {
          throw new Error(
            `Scoped input "${item.upload_id}" SHA-256 digest mismatch (expected=${item.sha256}, actual=${actualSha256}).`,
          );
        }
        if (isSensitiveSecretFile(normalized, buf)) {
          continue;
        }
        seenPaths.add(normalized);
        out.push(
          Object.freeze({
            relative_path: normalized,
            content: buf,
          }),
        );
      } else if (
        typeof item.inline_data_base64 === "string" &&
        item.inline_data_base64.length > 0
      ) {
        const buf = Buffer.from(item.inline_data_base64, "base64");
        if (buf.byteLength === 0 || buf.byteLength > MAX_SINGLE_INPUT_BYTES) {
          continue;
        }
        if (item.sha256.length > 0) {
          const actualSha256 = createHash("sha256").update(buf).digest("hex");
          if (actualSha256 !== item.sha256) {
            throw new Error(
              `Inline input "${normalized}" SHA-256 digest mismatch.`,
            );
          }
        }
        if (isSensitiveSecretFile(normalized, buf)) {
          continue;
        }
        seenPaths.add(normalized);
        out.push(
          Object.freeze({
            relative_path: normalized,
            content: buf,
          }),
        );
      }
    }

    return Object.freeze(out);
  }

  async pollOnce(): Promise<BotJobPollOutcome> {
    if (this.busy) {
      return Object.freeze({ claimed: false, jobId: null, status: "idle" });
    }

    if (this.isPaused()) {
      // Stay lightly responsive to control directives (`resume`, `emergency_stop`, `reprobe`)
      // without claiming any new work while paused.
      try {
        const pollRes = await this.postRunnerControlJson<{
          readonly paused?: boolean;
          readonly control_directives?: readonly RunnerControlDirective[];
        }>("/v1/runner/poll-control", { paused_locally: true });
        if (pollRes.ok && pollRes.body?.control_directives) {
          await this.applyControlDirectives(pollRes.body.control_directives);
        }
      } catch {
        // Non-fatal control poll failure
      }
      if (this.isPaused()) {
        return Object.freeze({ claimed: false, jobId: null, status: "paused" });
      }
    }

    this.busy = true;
    try {
      const claimRes = await this.postRunnerControlJson<{
        readonly job: ClaimedRunnerBotJob | null;
        readonly paused?: boolean;
        readonly control_directives?: readonly RunnerControlDirective[];
      }>("/v1/runner/jobs/claim", {});

      if (claimRes.ok && claimRes.body?.control_directives) {
        await this.applyControlDirectives(claimRes.body.control_directives);
      }

      if (claimRes.body?.paused === true || this.isPaused()) {
        return Object.freeze({ claimed: false, jobId: null, status: "paused" });
      }

      if (!claimRes.ok || !claimRes.body?.job) {
        return Object.freeze({ claimed: false, jobId: null, status: "idle" });
      }

      const job = claimRes.body.job;
      return await this.executeClaimedJob(job);
    } finally {
      this.busy = false;
    }
  }

  private parsePatchManifest(
    rawJson: string | null | undefined,
  ): readonly WorkspacePatchManifestEntry[] {
    if (!rawJson || rawJson.trim().length === 0) {
      return Object.freeze([]);
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (!Array.isArray(parsed)) {
        return Object.freeze([]);
      }
      const out: WorkspacePatchManifestEntry[] = [];
      for (const item of parsed) {
        if (item === null || typeof item !== "object") {
          continue;
        }
        const obj = item as Record<string, unknown>;
        const relativePath =
          typeof obj["relative_path"] === "string"
            ? obj["relative_path"].trim()
            : "";
        const rawKind = obj["change_kind"];
        if (
          relativePath.length === 0 ||
          (rawKind !== "added" &&
            rawKind !== "modified" &&
            rawKind !== "deleted")
        ) {
          continue;
        }
        out.push(
          Object.freeze({
            relative_path: relativePath,
            change_kind: rawKind,
            base_sha256:
              typeof obj["base_sha256"] === "string" ? obj["base_sha256"] : null,
            next_sha256:
              typeof obj["next_sha256"] === "string" ? obj["next_sha256"] : null,
            content: typeof obj["content"] === "string" ? obj["content"] : "",
            base_content:
              typeof obj["base_content"] === "string" ? obj["base_content"] : null,
            ...(typeof obj["content_base64"] === "string"
              ? { content_base64: obj["content_base64"] }
              : {}),
            ...(typeof obj["base_content_base64"] === "string"
              ? { base_content_base64: obj["base_content_base64"] }
              : {}),
            ...(typeof obj["base_mode"] === "number" &&
            Number.isInteger(obj["base_mode"])
              ? { base_mode: obj["base_mode"] }
              : {}),
            ...(typeof obj["next_mode"] === "number" &&
            Number.isInteger(obj["next_mode"])
              ? { next_mode: obj["next_mode"] }
              : {}),
          }),
        );
      }
      return Object.freeze(out);
    } catch {
      return Object.freeze([]);
    }
  }

  private parseInputFiles(
    rawJson: string | null | undefined,
  ): readonly StagedInputFile[] {
    if (!rawJson || rawJson.trim().length === 0) {
      return Object.freeze([]);
    }
    try {
      const parsed = JSON.parse(rawJson) as unknown;
      if (!Array.isArray(parsed)) {
        return Object.freeze([]);
      }
      const out: StagedInputFile[] = [];
      const seenPaths = new Set<string>();
      for (const item of parsed) {
        if (item === null || typeof item !== "object") {
          continue;
        }
        const obj = item as Record<string, unknown>;
        const rawRel =
          typeof obj["relative_path"] === "string"
            ? obj["relative_path"].trim()
            : "";
        const rawB64 =
          typeof obj["data_base64"] === "string"
            ? obj["data_base64"].trim()
            : "";
        if (rawRel.length === 0 || rawB64.length === 0) {
          continue;
        }
        const normalized = rawRel.replace(/\\/g, "/").replace(/^\/+/, "");
        if (
          normalized.length === 0 ||
          hasParentTraversalSegment(normalized) ||
          normalized.includes("\0") ||
          seenPaths.has(normalized) ||
          isSensitiveSecretFile(normalized)
        ) {
          continue;
        }
        const buf = Buffer.from(rawB64, "base64");
        if (
          buf.byteLength === 0 ||
          buf.byteLength > 2 * 1024 * 1024 ||
          isSensitiveSecretFile(normalized, buf)
        ) {
          continue;
        }
        seenPaths.add(normalized);
        out.push(
          Object.freeze({
            relative_path: normalized,
            content: buf,
          }),
        );
      }
      return Object.freeze(out);
    } catch {
      return Object.freeze([]);
    }
  }

  private async executeApplyChangesJob(
    job: ClaimedRunnerBotJob,
  ): Promise<BotJobPollOutcome> {
    this.activeJobLeases.set(job.job_id, job.lease_epoch ?? 0);
    let appliedPaths: readonly string[];
    let appliedAt: string;
    try {
      const sourceDir = job.source_project_dir?.trim() ?? "";
      if (sourceDir.length === 0) {
        throw new Error("Missing source_project_dir for apply_changes job.");
      }
      const validatedSourceDir = validateSafeSourceProjectDir(sourceDir, {
        allowedSourceRoots: this.allowedSourceRoots,
      });
      const manifest = this.parsePatchManifest(job.patch_manifest_json);
      if (manifest.length === 0) {
        throw new Error("Missing or empty patch_manifest_json for apply_changes job.");
      }
      for (const entry of manifest) {
        const contentBuf =
          entry.change_kind === "deleted"
            ? undefined
            : typeof entry.content_base64 === "string"
              ? Buffer.from(entry.content_base64, "base64")
              : Buffer.from(entry.content, "utf8");
        if (isSensitiveSecretFile(entry.relative_path, contentBuf)) {
          throw new Error(
            `Blocked writing sensitive secret file "${entry.relative_path}" to source directory.`,
          );
        }
      }

      const targetAttemptId = job.target_attempt_id ?? null;

      if (
        targetAttemptId &&
        this.workspaceEngine.hasAttemptWorkspace(targetAttemptId)
      ) {
        const targetLayout =
          this.workspaceEngine.getAttemptWorkspace(targetAttemptId);
        const liveDiff = this.workspaceEngine.computeWorkspaceDiff(targetAttemptId);
        // Apply the EXACT SAME executable-entry filter as preview/digest generation (`r07_a` #14)
        const executableLiveChanges = liveDiff.changes.filter((c) => {
          if (c.is_binary) {
            return false;
          }
          let contentBuf: Buffer | undefined;
          if (c.change_kind === "deleted") {
            const baseBytes = this.workspaceEngine.getBaselineRawBytes(
              targetAttemptId,
              c.relative_path,
              MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
            );
            contentBuf = baseBytes ?? undefined;
          } else {
            const absPath = path.join(targetLayout.workspace_dir, c.relative_path);
            const bounded = readFileBoundedWithStat(
              absPath,
              MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
            );
            if (!bounded.exists || bounded.bytes === null) {
              return false;
            }
            contentBuf = bounded.bytes;
          }
          return !isSensitiveSecretFile(c.relative_path, contentBuf);
        });
        const safeLiveDigest = createHash("sha256")
          .update(
            JSON.stringify(
              executableLiveChanges.map((c) => ({
                relative_path: c.relative_path,
                change_kind: c.change_kind,
                base_sha256: c.base_sha256,
                next_sha256: c.next_sha256,
              })),
            ),
            "utf8",
          )
          .digest("hex");
        if (
          job.expected_diff_sha256 &&
          job.expected_diff_sha256 !== safeLiveDigest
        ) {
          throw new Error(
            `Workspace diff drifted since approval (expected=${job.expected_diff_sha256}, live=${safeLiveDigest}).`,
          );
        }
        const noFilteredChanges =
          executableLiveChanges.length === liveDiff.changes.length;
        const writeBack = this.workspaceEngine.applyApprovedChangesToSource({
          attempt_id: targetAttemptId,
          selected_paths: manifest.map((e) => e.relative_path),
          ...(noFilteredChanges && job.expected_diff_sha256
            ? { expected_diff_sha256: job.expected_diff_sha256 }
            : {}),
        });
        appliedPaths = writeBack.applied_paths;
        appliedAt = writeBack.applied_at;
        try {
          this.workspaceEngine.cleanupAttemptWorkspace(targetAttemptId);
        } catch {
          // Non-fatal cleanup error
        }
      } else {
        const writeBack = this.workspaceEngine.applyPatchManifestToSource({
          attempt_id: targetAttemptId ?? job.job_id,
          source_project_dir: validatedSourceDir,
          entries: manifest,
          expected_diff_sha256: job.expected_diff_sha256 ?? null,
        });
        appliedPaths = writeBack.applied_paths;
        appliedAt = writeBack.applied_at;
      }
    } catch (error) {
      this.activeJobLeases.delete(job.job_id);
      const safeError = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const conflictPaths =
        error instanceof WorkspaceWriteBackConflictError
          ? error.conflicts.map((c) => c.relative_path)
          : [];
      try {
        await this.postRunnerControlJson(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/fail`,
          {
            error_message: safeError,
            ...(conflictPaths.length > 0 ? { conflict_paths: conflictPaths } : {}),
            ...(typeof job.lease_epoch === "number"
              ? { lease_epoch: job.lease_epoch }
              : {}),
          },
          this.buildJobLeaseHeaders(job, false),
        );
      } catch {
        // Ignore report failure if API went offline
      }
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "failed",
        errorMessage: safeError,
      });
    }

    // Local disk apply SUCCEEDED: retry `/complete` idempotently; NEVER invert into `/fail` (`r07_a` #2)!
    try {
      const receipt = await this.postCompleteReceiptWithRetry(job, {
        assistant_text: "",
        applied_paths: appliedPaths,
        applied_at: appliedAt,
      });
      if (!receipt.ok) {
        return Object.freeze({
          claimed: true,
          jobId: job.job_id,
          status: "failed",
          errorMessage:
            receipt.errorMessage ??
            `Failed to deliver apply_changes completion receipt (HTTP ${String(receipt.status)}).`,
        });
      }
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "completed",
      });
    } finally {
      this.activeJobLeases.delete(job.job_id);
    }
  }

  private async executeRollbackChangesJob(
    job: ClaimedRunnerBotJob,
  ): Promise<BotJobPollOutcome> {
    this.activeJobLeases.set(job.job_id, job.lease_epoch ?? 0);
    let rolledBackPaths: readonly string[];
    let rolledBackAt: string;
    try {
      const sourceDir = job.source_project_dir?.trim() ?? "";
      if (sourceDir.length === 0) {
        throw new Error("Missing source_project_dir for rollback_changes job.");
      }
      const validatedSourceDir = validateSafeSourceProjectDir(sourceDir, {
        allowedSourceRoots: this.allowedSourceRoots,
      });
      const manifest = this.parsePatchManifest(job.patch_manifest_json);
      if (manifest.length === 0) {
        throw new Error("Missing or empty patch_manifest_json for rollback_changes job.");
      }

      const result = this.workspaceEngine.rollbackPatchManifestFromSource({
        attempt_id: job.target_attempt_id ?? job.job_id,
        source_project_dir: validatedSourceDir,
        entries: manifest,
      });
      rolledBackPaths = result.rolled_back_paths;
      rolledBackAt = result.rolled_back_at;
    } catch (error) {
      this.activeJobLeases.delete(job.job_id);
      const safeError = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      const conflictPaths =
        error instanceof WorkspaceWriteBackConflictError
          ? error.conflicts.map((c) => c.relative_path)
          : [];
      try {
        await this.postRunnerControlJson(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/fail`,
          {
            error_message: safeError,
            ...(conflictPaths.length > 0 ? { conflict_paths: conflictPaths } : {}),
            ...(typeof job.lease_epoch === "number"
              ? { lease_epoch: job.lease_epoch }
              : {}),
          },
          this.buildJobLeaseHeaders(job, false),
        );
      } catch {
        // Ignore report failure
      }
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "failed",
        errorMessage: safeError,
      });
    }

    // Local disk rollback SUCCEEDED: retry `/complete` idempotently; NEVER invert into `/fail` (`r07_a` #2)!
    try {
      const receipt = await this.postCompleteReceiptWithRetry(job, {
        assistant_text: "",
        applied_paths: rolledBackPaths,
        applied_at: rolledBackAt,
      });
      if (!receipt.ok) {
        return Object.freeze({
          claimed: true,
          jobId: job.job_id,
          status: "failed",
          errorMessage:
            receipt.errorMessage ??
            `Failed to deliver rollback_changes completion receipt (HTTP ${String(receipt.status)}).`,
        });
      }
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "completed",
      });
    } finally {
      this.activeJobLeases.delete(job.job_id);
    }
  }

  /**
   * `memory_pulse` (「我的小本本」 `MEMORY.md`): lets the user's own Agent CLI look over its
   * native memories / histories and keep the notebook up to date.
   */
  private async runMemoryPulseJob(
    job: ClaimedRunnerBotJob,
  ): Promise<BotJobPollOutcome> {
    const abortController = new AbortController();
    this.activeJobControllers.set(job.job_id, abortController);
    this.activeJobLeases.set(job.job_id, job.lease_epoch ?? 0);
    const leasePayload =
      typeof job.lease_epoch === "number" ? { lease_epoch: job.lease_epoch } : {};

    let stopCheckInFlight = false;
    const stopWatcher = setInterval(() => {
      if (abortController.signal.aborted || stopCheckInFlight) {
        return;
      }
      stopCheckInFlight = true;
      void this.getRunnerControlJson<{
        readonly stop_requested?: boolean;
        readonly control_directives?: readonly RunnerControlDirective[];
      }>(
        `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/status`,
        Math.min(this.fetchTimeoutMs, 5_000),
      )
        .then((res) => {
          if (res.ok && res.body?.control_directives?.length) {
            void this.applyControlDirectives(res.body.control_directives);
          }
          if (
            res.ok &&
            res.body?.stop_requested === true &&
            !abortController.signal.aborted
          ) {
            abortController.abort();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          stopCheckInFlight = false;
        });
    }, 200);
    stopWatcher.unref();

    const customRuntime = this.customRuntimes[job.oar_runtime_family];
    try {
      return await executeMemoryPulseJob(
        {
          workspaceEngine: this.workspaceEngine,
          workspacesBaseDir: this.workspacesBaseDir,
          turnTimeoutMs: this.memoryPulseTurnTimeoutMs,
          launchEnv: buildSanitizedOarEnvOverlay(
            this.env,
            process.env,
            this.envAllowlist,
          ),
          signal: abortController.signal,
          ...(customRuntime !== undefined ? { customRuntime } : {}),
          ...(this.memoryFilePath !== undefined
            ? { memoryFilePath: this.memoryFilePath }
            : {}),
          ...(this.memoryHomeDir !== undefined
            ? { homeDir: this.memoryHomeDir }
            : {}),
          sendProgress: async (summary, partialText) => {
            try {
              const res = await this.postRunnerControlJson<{
                readonly stop_requested?: boolean;
              }>(
                `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/progress`,
                {
                  summary,
                  ...(partialText !== undefined ? { partial_text: partialText } : {}),
                  ...leasePayload,
                },
                this.buildJobLeaseHeaders(job, false),
              );
              if (res.body?.stop_requested === true && !abortController.signal.aborted) {
                abortController.abort();
              }
            } catch {
              // Non-fatal progress report failure
            }
          },
          postComplete: (payload) => this.postCompleteReceiptWithRetry(job, payload),
          postFail: async (errorMessage) => {
            await this.postRunnerControlJson(
              `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/fail`,
              { error_message: errorMessage, ...leasePayload },
              this.buildJobLeaseHeaders(job, false),
            );
          },
          postStopped: async (partialText) => {
            await this.postRunnerControlJson(
              `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/stopped`,
              {
                partial_text: partialText,
                summary: "已停下这次小本本整理。",
                ...leasePayload,
              },
              this.buildJobLeaseHeaders(job, false),
            );
          },
          ...(this.onRuntimeTurnSucceeded !== null
            ? { onRuntimeTurnSucceeded: this.onRuntimeTurnSucceeded }
            : {}),
        },
        job,
      );
    } finally {
      clearInterval(stopWatcher);
      this.activeJobControllers.delete(job.job_id);
      this.activeJobLeases.delete(job.job_id);
    }
  }

  private async executeClaimedJob(
    job: ClaimedRunnerBotJob,
  ): Promise<BotJobPollOutcome> {
    const jobKind = job.job_kind ?? "execute";
    if (jobKind === "apply_changes") {
      return this.executeApplyChangesJob(job);
    }
    if (jobKind === "rollback_changes") {
      return this.executeRollbackChangesJob(job);
    }
    if (jobKind === "memory_pulse") {
      return this.runMemoryPulseJob(job);
    }

    let keepWorkspaceForReview = false;
    let workspacePrepared = false;
    const isReviewJob =
      (typeof job.review_id === "string" && job.review_id.trim().length > 0) ||
      (job.delegation_depth ?? 0) >= 1;
    const effectivePermissionProfile: "read_only_probe" | "managed_workspace" =
      isReviewJob ? "read_only_probe" : job.permission_profile;
    const abortController = new AbortController();
    this.activeJobControllers.set(job.job_id, abortController);
    this.activeJobLeases.set(job.job_id, job.lease_epoch ?? 0);
    let latestPartialText = "";
    let stopWatcher: ReturnType<typeof setInterval> | null = null;

    const sendProgress = async (
      summary: string,
      partialText?: string,
    ): Promise<void> => {
      if (partialText && partialText.length > 0) {
        latestPartialText = partialText;
      }
      try {
        const res = await this.postRunnerControlJson<{
          readonly stop_requested?: boolean;
        }>(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/progress`,
          {
            summary,
            ...(partialText !== undefined ? { partial_text: partialText } : {}),
            ...(typeof job.lease_epoch === "number"
              ? { lease_epoch: job.lease_epoch }
              : {}),
          },
          this.buildJobLeaseHeaders(job, false),
        );
        if (res.body?.stop_requested === true && !abortController.signal.aborted) {
          abortController.abort();
        }
      } catch {
        // Non-fatal progress report failure
      }
    };

    try {
      const candidateSourceDir =
        job.source_project_dir ?? this.defaultSourceProjectDir;
      let validSourceDir: string | undefined;
      if (candidateSourceDir && candidateSourceDir.trim().length > 0) {
        // Enforce sensitive $HOME dotdir & allowedSourceRoots policy BEFORE touching disk
        const checkedSourceDir = validateSafeSourceProjectDir(
          candidateSourceDir,
          {
            allowedSourceRoots: this.allowedSourceRoots,
            requireExists: false,
          },
        );
        if (
          fs.existsSync(checkedSourceDir) &&
          fs.statSync(checkedSourceDir).isDirectory()
        ) {
          validSourceDir = checkedSourceDir;
        }
      }

      const stagedInputFiles = await this.fetchScopedInputFiles(job);
      const layout = this.workspaceEngine.prepareAttemptWorkspace({
        attempt_id: job.job_id,
        permission_profile: effectivePermissionProfile,
        ...(validSourceDir !== undefined
          ? { source_project_dir: validSourceDir }
          : {}),
        ...(stagedInputFiles.length > 0
          ? { input_files: stagedInputFiles }
          : {}),
      });
      workspacePrepared = true;

      // For v2+ revisions with prior unapplied changes, pre-stage them into isolated workspace
      // WITHOUT altering baselineFiles or touching source_project_dir.
      // Never pre-stage patches for read-only depth=1 review jobs.
      if (!isReviewJob && job.patch_manifest_json) {
        const priorEntries = this.parsePatchManifest(job.patch_manifest_json);
        if (priorEntries.length > 0) {
          this.workspaceEngine.seedUnappliedPatchIntoWorkspace(
            job.job_id,
            priorEntries,
          );
        }
      }

      await sendProgress(
        isReviewJob
          ? `已在只读审阅目录 (${effectivePermissionProfile}) 准备完毕，启动本机 ${job.oar_runtime_family} 单层复核会话...`
          : `已在受控隔离目录 (${effectivePermissionProfile}) 准备完毕，启动本机 ${job.oar_runtime_family} 会话...`,
      );

      // Poll lightweight job status every 200ms so mid-stream stop & emergency stop cancel promptly
      let stopCheckInFlight = false;
      stopWatcher = setInterval(() => {
        if (abortController.signal.aborted || stopCheckInFlight) {
          return;
        }
        stopCheckInFlight = true;
        void this.getRunnerControlJson<{
          readonly stop_requested?: boolean;
          readonly control_directives?: readonly RunnerControlDirective[];
        }>(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/status`,
          Math.min(this.fetchTimeoutMs, 5_000),
        )
          .then((res) => {
            if (res.ok && res.body?.control_directives?.length) {
              void this.applyControlDirectives(res.body.control_directives);
            }
            if (
              res.ok &&
              res.body?.stop_requested === true &&
              !abortController.signal.aborted
            ) {
              abortController.abort();
            }
          })
          .catch(() => undefined)
          .finally(() => {
            stopCheckInFlight = false;
          });
      }, 200);
      stopWatcher.unref();

      const launchConfig: ControlledOarLaunchConfig = {
        cwd: layout.effective_cwd,
        runtimeFamily: job.oar_runtime_family,
        permissionProfile: effectivePermissionProfile,
        ...(effectivePermissionProfile === "managed_workspace"
          ? { managedWorkspaceRoot: layout.attempt_root_dir }
          : { requireOsReadOnlyCwd: true }),
        ...(layout.source_project_dir
          ? { sourceProjectDir: layout.source_project_dir }
          : {}),
        ...(job.oar_runtime_family === "codex"
          ? { nativePermissions: "inherit" as const }
          : {}),
        ...(job.oar_runtime_family === "claude"
          ? {
              claudePermissionMode:
                effectivePermissionProfile === "managed_workspace"
                  ? ("acceptEdits" as const)
                  : ("plan" as const),
            }
          : {}),
        env: buildSanitizedOarEnvOverlay(this.env, process.env, this.envAllowlist),
      };

      const customRuntime = this.customRuntimes[job.oar_runtime_family];
      const effectivePrompt =
        stagedInputFiles.length > 0
          ? `${job.prompt}\n\n[本机 Runner 只读输入附件挂载点]\n- 只读目录绝对路径：${layout.inputs_dir}\n- 相对当前工作目录路径：../inputs/\n- 已挂载只读文件（0o444）：${stagedInputFiles.map((f) => f.relative_path).join("、")}`
          : job.prompt;

      let pendingProgressChain = Promise.resolve();
      const turnResult = await runLiveOarTurn({
        runtimeFamily: job.oar_runtime_family,
        prompt: effectivePrompt,
        launchConfig,
        timeoutMs: this.turnTimeoutMs,
        signal: abortController.signal,
        ...(customRuntime !== undefined ? { customRuntime } : {}),
        onProgress: (evt) => {
          if (evt.partialText && evt.partialText.length > 0) {
            latestPartialText = evt.partialText;
          }
          pendingProgressChain = pendingProgressChain.then(() =>
            sendProgress(evt.summary, evt.partialText),
          );
        },
      });
      await pendingProgressChain;

      if (abortController.signal.aborted) {
        throw new OarTurnAbortedError(job.oar_runtime_family, latestPartialText);
      }

      // Single-hop depth=1 review jobs run strictly read-only and NEVER upload file diffs/artifacts
      if (isReviewJob) {
        keepWorkspaceForReview = false;
        const receipt = await this.postCompleteReceiptWithRetry(job, {
          assistant_text: turnResult.assistantText,
          artifacts: [],
          unified_diff: null,
          diff_sha256: null,
          has_source_changes: false,
        });
        if (!receipt.ok) {
          return Object.freeze({
            claimed: true,
            jobId: job.job_id,
            status: "failed",
            errorMessage:
              receipt.errorMessage ??
              `Failed to complete review job (HTTP ${String(receipt.status)}).`,
          });
        }
        if (this.onRuntimeTurnSucceeded) {
          try {
            this.onRuntimeTurnSucceeded(job.oar_runtime_family);
          } catch {
            // Callback error must not fail an already-completed job
          }
        }
        return Object.freeze({
          claimed: true,
          jobId: job.job_id,
          status: "completed",
        });
      }

      // Scan isolated workspace changes + outputs/ using ONE unified executable-entry filter
      // so preview diff, diff_sha256, and patch manifest match identically pre/post restart (`r07_a` #14).
      const diffReport = this.workspaceEngine.computeWorkspaceDiff(job.job_id);
      const artifacts: RunnerArtifactPayload[] = [];
      const seenFilenames = new Set<string>();
      const safeDiffChunks: string[] = [];
      const safeDigestEntries: {
        readonly relative_path: string;
        readonly change_kind: "added" | "modified" | "deleted";
        readonly base_sha256: string | null;
        readonly next_sha256: string | null;
      }[] = [];

      for (const change of diffReport.changes) {
        if (change.is_binary) {
          continue;
        }
        const baseRawBytes =
          change.change_kind === "added"
            ? null
            : this.workspaceEngine.getBaselineRawBytes(
                job.job_id,
                change.relative_path,
                MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
              );
        const baseContent =
          change.change_kind === "added"
            ? null
            : this.workspaceEngine.getBaselineTextContent(
                job.job_id,
                change.relative_path,
                MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
              );

        let changeBuf: Buffer | undefined;
        if (change.change_kind === "deleted") {
          changeBuf = baseRawBytes ?? undefined;
        } else {
          const absFile = path.join(layout.workspace_dir, change.relative_path);
          const bounded = readFileBoundedWithStat(
            absFile,
            MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
          );
          if (!bounded.exists || bounded.bytes === null) {
            continue;
          }
          changeBuf = bounded.bytes;
        }

        if (isSensitiveSecretFile(change.relative_path, changeBuf)) {
          continue;
        }

        safeDiffChunks.push(change.unified_diff);
        safeDigestEntries.push({
          relative_path: change.relative_path,
          change_kind: change.change_kind,
          base_sha256: change.base_sha256,
          next_sha256: change.next_sha256,
        });

        const baseContentBase64 =
          baseRawBytes !== null ? baseRawBytes.toString("base64") : null;
        if (change.change_kind === "deleted") {
          seenFilenames.add(change.relative_path);
          artifacts.push(
            Object.freeze({
              filename: change.relative_path,
              language: inferLanguage(change.relative_path),
              content: "",
              unified_diff: change.unified_diff,
              summary: `隔离工作区变更（deleted）：${change.relative_path}`,
              change_kind: "deleted",
              base_sha256: change.base_sha256,
              next_sha256: null,
              base_content: baseContent,
              ...(baseContentBase64 !== null
                ? { base_content_base64: baseContentBase64 }
                : {}),
              ...(typeof change.base_mode === "number"
                ? { base_mode: change.base_mode }
                : {}),
            }),
          );
        } else if (changeBuf !== undefined) {
          seenFilenames.add(change.relative_path);
          artifacts.push(
            Object.freeze({
              filename: change.relative_path,
              language: inferLanguage(change.relative_path),
              content: changeBuf.toString("utf8"),
              content_base64: changeBuf.toString("base64"),
              unified_diff: change.unified_diff,
              summary: `隔离工作区变更（${change.change_kind}）：${change.relative_path}`,
              change_kind: change.change_kind,
              base_sha256: change.base_sha256,
              next_sha256: change.next_sha256,
              base_content: baseContent,
              ...(baseContentBase64 !== null
                ? { base_content_base64: baseContentBase64 }
                : {}),
              ...(typeof change.base_mode === "number"
                ? { base_mode: change.base_mode }
                : {}),
              ...(typeof change.next_mode === "number"
                ? { next_mode: change.next_mode }
                : {}),
            }),
          );
        }
      }

      for (const outputEntry of diffReport.outputs_files) {
        if (
          isSensitiveSecretFile(outputEntry.relative_path) ||
          seenFilenames.has(outputEntry.relative_path)
        ) {
          continue;
        }
        const absOut = path.join(layout.outputs_dir, outputEntry.relative_path);
        const boundedOut = readFileBoundedWithStat(
          absOut,
          MAX_UPLOAD_ARTIFACT_TEXT_BYTES,
        );
        if (boundedOut.exists && boundedOut.bytes !== null) {
          if (isSensitiveSecretFile(outputEntry.relative_path, boundedOut.bytes)) {
            continue;
          }
          seenFilenames.add(outputEntry.relative_path);
          artifacts.push(
            Object.freeze({
              filename: outputEntry.relative_path,
              language: inferLanguage(outputEntry.relative_path),
              content: boundedOut.bytes.toString("utf8"),
              unified_diff: null,
              summary: `受控输出目录产物：${outputEntry.relative_path}`,
            }),
          );
        }
      }

      for (const fenced of extractFencedArtifactBlocks(turnResult.assistantText)) {
        if (!seenFilenames.has(fenced.filename)) {
          seenFilenames.add(fenced.filename);
          artifacts.push(fenced);
        }
      }

      const combinedSafeDiff = safeDiffChunks.join("\n\n");
      const hasSourceChanges =
        safeDiffChunks.length > 0 && combinedSafeDiff.trim().length > 0;
      const safeDiffSha256 = hasSourceChanges
        ? createHash("sha256")
            .update(JSON.stringify(safeDigestEntries), "utf8")
            .digest("hex")
        : null;
      keepWorkspaceForReview = hasSourceChanges && validSourceDir !== undefined;

      const receipt = await this.postCompleteReceiptWithRetry(job, {
        assistant_text: turnResult.assistantText,
        artifacts,
        unified_diff: combinedSafeDiff.length > 0 ? combinedSafeDiff : null,
        diff_sha256: safeDiffSha256,
        has_source_changes: hasSourceChanges,
      });
      if (!receipt.ok) {
        // NEVER convert a locally succeeded execution into `/fail` if receipt delivery failed (`r07_a` #2)!
        return Object.freeze({
          claimed: true,
          jobId: job.job_id,
          status: "failed",
          errorMessage:
            receipt.errorMessage ??
            `Failed to complete runner job (HTTP ${String(receipt.status)}).`,
        });
      }

      if (this.onRuntimeTurnSucceeded) {
        try {
          this.onRuntimeTurnSucceeded(job.oar_runtime_family);
        } catch {
          // Callback error must not fail an already-completed job
        }
      }

      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "completed",
      });
    } catch (error) {
      if (
        error instanceof OarTurnAbortedError ||
        abortController.signal.aborted
      ) {
        keepWorkspaceForReview = false;
        const partial =
          error instanceof OarTurnAbortedError && error.partialText.length > 0
            ? error.partialText
            : latestPartialText;
        try {
          await this.postRunnerControlJson(
            `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/stopped`,
            {
              partial_text: partial,
              summary: "已手动停止本地执行。",
              ...(typeof job.lease_epoch === "number"
                ? { lease_epoch: job.lease_epoch }
                : {}),
            },
            this.buildJobLeaseHeaders(job, false),
          );
        } catch {
          // Ignore report failure if API went offline
        }
        return Object.freeze({
          claimed: true,
          jobId: job.job_id,
          status: "stopped",
        });
      }

      const safeError = redactSensitiveDiagnostics(
        error instanceof Error ? error.message : String(error),
      );
      try {
        await this.postRunnerControlJson(
          `/v1/runner/jobs/${encodeURIComponent(job.job_id)}/fail`,
          {
            error_message: safeError,
            ...(typeof job.lease_epoch === "number"
              ? { lease_epoch: job.lease_epoch }
              : {}),
          },
          this.buildJobLeaseHeaders(job, false),
        );
      } catch {
        // Ignore report failure if API went offline mid-turn
      }
      return Object.freeze({
        claimed: true,
        jobId: job.job_id,
        status: "failed",
        errorMessage: safeError,
      });
    } finally {
      this.activeJobControllers.delete(job.job_id);
      this.activeJobLeases.delete(job.job_id);
      if (stopWatcher !== null) {
        clearInterval(stopWatcher);
      }
      if (workspacePrepared && !keepWorkspaceForReview) {
        try {
          this.workspaceEngine.cleanupAttemptWorkspace(job.job_id);
        } catch {
          // Ignore cleanup errors on temp directories
        }
      }
    }
  }
}
