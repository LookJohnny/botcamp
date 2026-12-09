import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type ExecutionPermissionProfile,
} from "@botcamp/contracts";
import { isSensitiveSecretFile } from "./data-plane-transfer.js";

const DEFAULT_IGNORED_DIR_NAMES = new Set<string>([
  ".git",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "__pycache__",
  ".next",
  ".cache",
  "dist",
]);

const DEFAULT_IGNORED_FILE_NAMES = new Set<string>([".DS_Store"]);

const MAX_TEXT_DIFF_BYTES = 1024 * 1024; // 1 MiB

const BLOCKED_SOURCE_SINGLE_SEGMENTS = new Set<string>([
  ".ssh",
  ".aws",
  ".gnupg",
  ".botcamp",
  ".kube",
]);

const BLOCKED_HOME_RELATIVE_DOTDIRS: readonly string[] = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".botcamp",
  ".config/gcloud",
  ".kube",
  ".docker",
  ".azure",
]);

const BLOCKED_SYSTEM_DIRS: readonly string[] = Object.freeze([
  "/etc",
  "/private/etc",
  "/proc",
  "/sys",
  "/dev",
  "/var/run",
  "/private/var/run",
  "/root",
  "/System",
  "/Library/Keychains",
]);

export interface ManagedWorkspaceEngineOptions {
  readonly allowedSourceRoots?: readonly string[];
  readonly homeDir?: string;
}

export interface ValidateSourceProjectDirOptions {
  readonly allowedSourceRoots?: readonly string[];
  readonly homeDir?: string;
  readonly requireExists?: boolean;
}

function isEqualOrSubpath(candidatePath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveCanonicalIfExists(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  if (fs.existsSync(resolved)) {
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  }
  return resolved;
}

function assertSourcePathPolicy(
  candidateAbs: string,
  homeCandidates: readonly string[],
  allowedRoots: readonly string[],
): void {
  const parsed = path.parse(candidateAbs);
  if (candidateAbs === parsed.root) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Source project directory "${candidateAbs}" cannot be the filesystem root.`,
    );
  }

  for (const sysDir of BLOCKED_SYSTEM_DIRS) {
    const resolvedSys = path.resolve(sysDir);
    if (isEqualOrSubpath(candidateAbs, resolvedSys)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Source project directory "${candidateAbs}" points into a protected system directory.`,
      );
    }
  }

  const normalizedSegments = candidateAbs
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  for (let i = 0; i < normalizedSegments.length; i += 1) {
    const seg = normalizedSegments[i] ?? "";
    const lowerSeg = seg.toLowerCase();
    if (BLOCKED_SOURCE_SINGLE_SEGMENTS.has(lowerSeg)) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Source project directory "${candidateAbs}" is blocked because it targets sensitive dotdir "${seg}".`,
      );
    }
    const nextSeg = (normalizedSegments[i + 1] ?? "").toLowerCase();
    if (lowerSeg === ".config" && nextSeg === "gcloud") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Source project directory "${candidateAbs}" is blocked because it targets sensitive dotdir ".config/gcloud".`,
      );
    }
  }

  for (const homeRoot of homeCandidates) {
    if (candidateAbs === homeRoot) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Source project directory "${candidateAbs}" cannot be the user home directory itself.`,
      );
    }
    for (const relDotDir of BLOCKED_HOME_RELATIVE_DOTDIRS) {
      const blockedAbs = path.resolve(homeRoot, ...relDotDir.split("/"));
      if (isEqualOrSubpath(candidateAbs, blockedAbs)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Source project directory "${candidateAbs}" is blocked because it targets sensitive home directory "${relDotDir}".`,
        );
      }
    }
  }

  if (allowedRoots.length > 0) {
    const withinAllowed = allowedRoots.some((root) =>
      isEqualOrSubpath(candidateAbs, root),
    );
    if (!withinAllowed) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Source project directory "${candidateAbs}" is outside configured allowed source roots.`,
      );
    }
  }
}

/**
 * Validates that a Runner `source_project_dir` is safe to read/write:
 * - Blocks filesystem root, system dirs, `$HOME` root, and sensitive `$HOME` dotdirs
 *   (`.ssh`, `.aws`, `.gnupg`, `.botcamp`, `.config/gcloud`, `.kube`, `.docker`, `.azure`).
 * - Enforces an optional Runner-side `allowedSourceRoots` allowlist (symlink-aware).
 */
export function validateSafeSourceProjectDir(
  rawDir: string,
  options?: ValidateSourceProjectDirOptions,
): string {
  const trimmed = rawDir.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Invalid source_project_dir.",
    );
  }

  const homeRaw = (options?.homeDir ?? os.homedir()).trim();
  const homeCandidates = new Set<string>();
  if (homeRaw.length > 0) {
    const homeAbs = path.resolve(homeRaw);
    homeCandidates.add(homeAbs);
    homeCandidates.add(resolveCanonicalIfExists(homeAbs));
  }
  const homeList = [...homeCandidates];

  const allowedRootSet = new Set<string>();
  for (const rawRoot of options?.allowedSourceRoots ?? []) {
    const cleanRoot = rawRoot.trim();
    if (cleanRoot.length === 0) {
      continue;
    }
    const absRoot = path.resolve(cleanRoot);
    allowedRootSet.add(absRoot);
    allowedRootSet.add(resolveCanonicalIfExists(absRoot));
  }
  const allowedRoots = [...allowedRootSet];

  const absSource = path.resolve(trimmed);
  assertSourcePathPolicy(absSource, homeList, allowedRoots);

  const exists = fs.existsSync(absSource);
  if (!exists) {
    if (options?.requireExists === false) {
      return absSource;
    }
    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Source project directory "${rawDir}" does not exist.`,
    );
  }

  if (!fs.statSync(absSource).isDirectory()) {
    throw new BotCampApiError(
      API_ERROR_CODES.NOT_FOUND,
      404,
      `Source project directory "${rawDir}" is not a directory.`,
    );
  }

  const sourceReal = fs.realpathSync(absSource);
  assertSourcePathPolicy(sourceReal, homeList, allowedRoots);
  return sourceReal;
}

export interface StagedInputFile {
  readonly relative_path: string;
  readonly content: string | Uint8Array;
}

export interface PrepareWorkspaceInput {
  readonly attempt_id: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly source_project_dir?: string;
  readonly input_files?: readonly StagedInputFile[];
  readonly native_approval_verified_live?: boolean;
  readonly extra_ignored_dirs?: readonly string[];
}

export interface WorkspaceSessionLayout {
  readonly attempt_id: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly source_project_dir: string | null;
  readonly attempt_root_dir: string;
  readonly inputs_dir: string;
  readonly workspace_dir: string;
  readonly outputs_dir: string;
  readonly effective_cwd: string;
  readonly os_sandbox_enforced: false;
  readonly os_readonly_inputs_enforced: true;
  readonly os_readonly_workspace_enforced: boolean;
  readonly baseline_file_count: number;
  readonly created_at: string;
}

export type PreparedAttemptWorkspace = WorkspaceSessionLayout;

export type WorkspaceChangeKind = "added" | "modified" | "deleted";

export interface WorkspaceFileChange {
  readonly relative_path: string;
  readonly change_kind: WorkspaceChangeKind;
  readonly base_sha256: string | null;
  readonly next_sha256: string | null;
  readonly base_bytes: number;
  readonly next_bytes: number;
  readonly is_binary: boolean;
  readonly unified_diff: string;
}

export interface ManagedOutputFileEntry {
  readonly relative_path: string;
  readonly sha256: string;
  readonly byte_length: number;
}

export interface WorkspaceDiffReport {
  readonly attempt_id: string;
  readonly permission_profile: ExecutionPermissionProfile;
  readonly source_project_dir: string | null;
  readonly workspace_dir: string;
  readonly inputs_dir: string;
  readonly outputs_dir: string;
  readonly diff_sha256: string;
  readonly changes: readonly WorkspaceFileChange[];
  readonly added_count: number;
  readonly modified_count: number;
  readonly deleted_count: number;
  readonly unified_diff: string;
  readonly outputs_files: readonly ManagedOutputFileEntry[];
  readonly computed_at: string;
}

export type WorkspaceChangesetReport = WorkspaceDiffReport;

export interface SourceIntegrityAudit {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly content_unchanged: boolean;
  readonly mtime_unchanged: boolean;
  readonly untouched: boolean;
  readonly drifted_paths: readonly string[];
}

export interface WorkspaceWriteBackConflict {
  readonly relative_path: string;
  readonly change_kind: WorkspaceChangeKind;
  readonly reason:
    | "source_modified_since_baseline"
    | "source_deleted_since_baseline"
    | "source_created_concurrently";
  readonly expected_base_sha256: string | null;
  readonly actual_source_sha256: string | null;
}

/**
 * Thrown when `applyApprovedChangesToSource` detects source-directory drift against
 * the captured baseline snapshot (`TASK-V07-STEP2`, `AT-06`, `AT-30`).
 * Emits standard error code `APPROVAL_BINDING_MISMATCH` with HTTP status `409`.
 */
export class WorkspaceWriteBackConflictError extends BotCampApiError {
  readonly attemptId: string;
  readonly diffSha256: string;
  readonly conflicts: readonly WorkspaceWriteBackConflict[];
  readonly preservedUnifiedDiff: string;

  constructor(params: {
    readonly attemptId: string;
    readonly diffSha256: string;
    readonly conflicts: readonly WorkspaceWriteBackConflict[];
    readonly preservedUnifiedDiff: string;
  }) {
    const paths = params.conflicts.map((c) => c.relative_path).join(", ");
    super(
      API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
      409,
      `Aborted controlled write-back for attempt "${params.attemptId}": source directory drifted on [${paths}]. Original source files were left untouched and diff patch is preserved.`,
    );
    this.name = "WorkspaceWriteBackConflictError";
    this.attemptId = params.attemptId;
    this.diffSha256 = params.diffSha256;
    this.conflicts = Object.freeze([...params.conflicts]);
    this.preservedUnifiedDiff = params.preservedUnifiedDiff;
  }
}

export interface ApplyApprovedChangesInput {
  readonly attempt_id: string;
  readonly expected_diff_sha256?: string;
  readonly approved_by_principal_id?: string;
  readonly selected_paths?: readonly string[];
}

export interface WorkspaceWriteBackResult {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly diff_sha256: string;
  readonly applied_by_principal_id: string | null;
  readonly applied_paths: readonly string[];
  readonly applied_at: string;
}

export interface WorkspacePatchManifestEntry {
  readonly relative_path: string;
  readonly change_kind: WorkspaceChangeKind;
  readonly base_sha256: string | null;
  readonly next_sha256: string | null;
  readonly content: string;
  readonly base_content: string | null;
}

export interface ApplyPatchManifestInput {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly entries: readonly WorkspacePatchManifestEntry[];
  readonly expected_diff_sha256?: string | null;
  readonly approved_by_principal_id?: string | null;
}

export interface RollbackPatchManifestInput {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly entries: readonly WorkspacePatchManifestEntry[];
}

export interface WorkspaceRollbackResult {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly rolled_back_paths: readonly string[];
  readonly rolled_back_at: string;
}

interface BaselineFileRecord {
  readonly relative_path: string;
  readonly sha256: string;
  readonly byte_length: number;
  readonly mtime_ms: number;
  readonly is_binary: boolean;
  readonly text_content: string | null;
}

interface AttemptWorkspaceState {
  readonly layout: WorkspaceSessionLayout;
  readonly ignoredDirs: ReadonlySet<string>;
  readonly baselineFiles: ReadonlyMap<string, BaselineFileRecord>;
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function isBinaryBuffer(buf: Buffer): boolean {
  const probeLength = Math.min(buf.length, 8_192);
  for (let i = 0; i < probeLength; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

function assertSafeAttemptId(attemptId: string): void {
  if (
    !/^[a-zA-Z0-9._-]{1,128}$/.test(attemptId) ||
    attemptId === "." ||
    attemptId === ".."
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Invalid attempt_id "${attemptId}" for workspace directory creation.`,
    );
  }
}

function normalizeSafeRelativePath(rawRelPath: string): string {
  if (rawRelPath.includes("\0")) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      "Relative path must not contain NUL bytes.",
    );
  }
  const posix = rawRelPath.replace(/\\/g, "/");
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Absolute path "${rawRelPath}" is forbidden inside managed workspace.`,
    );
  }
  const normalized = path.posix.normalize(posix);
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      400,
      `Path traversal "${rawRelPath}" is forbidden inside managed workspace.`,
    );
  }
  return normalized;
}

function assertNoSymlinkEscape(rootRealPath: string, targetPath: string): void {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(rootRealPath, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Path "${targetPath}" escapes root "${rootRealPath}".`,
    );
  }

  const segments = rel === "" ? [] : rel.split(path.sep);
  let cursor = rootRealPath;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    if (!fs.existsSync(cursor)) {
      break;
    }
    const lst = fs.lstatSync(cursor);
    if (lst.isSymbolicLink()) {
      const linkReal = fs.realpathSync(cursor);
      const linkRel = path.relative(rootRealPath, linkReal);
      if (linkRel.startsWith("..") || path.isAbsolute(linkRel)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Symlink "${cursor}" escapes root "${rootRealPath}".`,
        );
      }
    }
  }
}

function walkRegularFiles(
  rootDir: string,
  ignoredDirs: ReadonlySet<string>,
): Map<string, { readonly absPath: string; readonly stat: fs.Stats }> {
  const rootReal = fs.realpathSync(rootDir);
  const files = new Map<
    string,
    { readonly absPath: string; readonly stat: fs.Stats }
  >();

  function walk(currentDir: string, relPrefix: string): void {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isDirectory() && ignoredDirs.has(entry.name)) {
        continue;
      }
      if (!entry.isDirectory() && DEFAULT_IGNORED_FILE_NAMES.has(entry.name)) {
        continue;
      }

      const absEntry = path.join(currentDir, entry.name);
      const relPosix =
        relPrefix.length > 0 ? `${relPrefix}/${entry.name}` : entry.name;
      const lst = fs.lstatSync(absEntry);

      if (lst.isSymbolicLink()) {
        continue;
      }
      if (lst.isDirectory()) {
        walk(absEntry, relPosix);
      } else if (lst.isFile()) {
        files.set(relPosix, { absPath: absEntry, stat: lst });
      }
    }
  }

  walk(rootReal, "");
  return files;
}

function setTreeReadOnly(rootDir: string): void {
  const dirsBottomUp: string[] = [];

  function visit(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        fs.chmodSync(fullPath, 0o444);
      }
    }
    dirsBottomUp.push(currentDir);
  }

  visit(rootDir);
  for (const dirPath of dirsBottomUp) {
    fs.chmodSync(dirPath, 0o555);
  }
}

function setTreeWritableForCleanup(rootDir: string): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }

  function visit(currentDir: string): void {
    fs.chmodSync(currentDir, 0o700);
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const lst = fs.lstatSync(fullPath);
      if (lst.isSymbolicLink()) {
        continue;
      }
      if (lst.isDirectory()) {
        visit(fullPath);
      } else {
        fs.chmodSync(fullPath, 0o600);
      }
    }
  }

  visit(rootDir);
}

function splitLinesForDiff(text: string): readonly string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/**
 * Computes a standard readable unified diff (`--- a/<path>` / `+++ b/<path>`)
 * using LCS for UTF-8 text files within `MAX_TEXT_DIFF_BYTES`.
 */
export function buildUnifiedTextDiff(
  relativePath: string,
  beforeText: string | null,
  afterText: string | null,
): string {
  const oldLines = beforeText === null ? [] : splitLinesForDiff(beforeText);
  const newLines = afterText === null ? [] : splitLinesForDiff(afterText);

  const headerOld =
    beforeText === null ? "--- /dev/null" : `--- a/${relativePath}`;
  const headerNew =
    afterText === null ? "+++ /dev/null" : `+++ b/${relativePath}`;

  if (oldLines.length * newLines.length > 2_000_000) {
    const hunkHeader = `@@ -${oldLines.length === 0 ? "0,0" : `1,${String(oldLines.length)}`} +${newLines.length === 0 ? "0,0" : `1,${String(newLines.length)}`} @@`;
    return [
      headerOld,
      headerNew,
      hunkHeader,
      ...oldLines.map((l) => `-${l}`),
      ...newLines.map((l) => `+${l}`),
    ].join("\n");
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint32Array[] = Array.from(
    { length: m + 1 },
    () => new Uint32Array(n + 1),
  );

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const diffLines: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      diffLines.push(` ${oldLines[i] ?? ""}`);
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      diffLines.push(`-${oldLines[i] ?? ""}`);
      i += 1;
    } else {
      diffLines.push(`+${newLines[j] ?? ""}`);
      j += 1;
    }
  }
  while (i < m) {
    diffLines.push(`-${oldLines[i] ?? ""}`);
    i += 1;
  }
  while (j < n) {
    diffLines.push(`+${newLines[j] ?? ""}`);
    j += 1;
  }

  const oldSpan = m === 0 ? "0,0" : `1,${String(m)}`;
  const newSpan = n === 0 ? "0,0" : `1,${String(n)}`;
  return [
    headerOld,
    headerNew,
    `@@ -${oldSpan} +${newSpan} @@`,
    ...diffLines,
  ].join("\n");
}

/**
 * Real-filesystem Managed Workspace Copy, OS Read-Only Input/Workspace Mount,
 * Unified Diff & Conflict-Protected One-Way Write-Back Engine (`TASK-V07-STEP2`).
 */
export class ManagedWorkspaceEngine {
  readonly workspacesBaseDir: string;
  private readonly allowedSourceRoots: readonly string[];
  private readonly homeDir: string | undefined;
  private readonly attempts = new Map<string, AttemptWorkspaceState>();

  constructor(
    workspacesBaseDir: string,
    options?: ManagedWorkspaceEngineOptions,
  ) {
    const resolvedBase = path.resolve(workspacesBaseDir);
    fs.mkdirSync(resolvedBase, { recursive: true, mode: 0o700 });
    this.workspacesBaseDir = fs.realpathSync(resolvedBase);
    this.allowedSourceRoots = Object.freeze([
      ...(options?.allowedSourceRoots ?? []),
    ]);
    this.homeDir = options?.homeDir;
  }

  prepareAttemptWorkspace(input: PrepareWorkspaceInput): WorkspaceSessionLayout {
    assertSafeAttemptId(input.attempt_id);

    if (
      input.permission_profile === "interactive_native_approval" &&
      input.native_approval_verified_live !== true
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.CAPABILITY_NOT_SUPPORTED,
        400,
        'Cannot prepare workspace for "interactive_native_approval" without verified_live native approval bridge.',
      );
    }

    const ignoredDirs = new Set<string>([
      ...DEFAULT_IGNORED_DIR_NAMES,
      ...(input.extra_ignored_dirs ?? []),
    ]);

    const attemptRoot = path.join(this.workspacesBaseDir, input.attempt_id);
    if (fs.existsSync(attemptRoot)) {
      setTreeWritableForCleanup(attemptRoot);
      fs.rmSync(attemptRoot, { recursive: true, force: true });
    }
    fs.mkdirSync(attemptRoot, { recursive: true, mode: 0o700 });

    const inputsDir = path.join(attemptRoot, "inputs");
    const workspaceDir = path.join(attemptRoot, "workspace");
    const outputsDir = path.join(attemptRoot, "outputs");
    fs.mkdirSync(inputsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(outputsDir, { recursive: true, mode: 0o700 });

    // Stage read-only reference files into `inputs/`
    const inputsReal = fs.realpathSync(inputsDir);
    for (const file of input.input_files ?? []) {
      const safeRel = normalizeSafeRelativePath(file.relative_path);
      const dest = path.join(inputsReal, safeRel);
      assertNoSymlinkEscape(inputsReal, dest);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      fs.writeFileSync(dest, file.content);
    }

    const baselineFiles = new Map<string, BaselineFileRecord>();
    let sourceProjectReal: string | null = null;

    if (input.source_project_dir !== undefined) {
      sourceProjectReal = validateSafeSourceProjectDir(
        input.source_project_dir,
        {
          allowedSourceRoots: this.allowedSourceRoots,
          ...(this.homeDir !== undefined ? { homeDir: this.homeDir } : {}),
        },
      );

      const sourceEntries = walkRegularFiles(sourceProjectReal, ignoredDirs);
      for (const [relPosix, entry] of sourceEntries.entries()) {
        const buf = fs.readFileSync(entry.absPath);
        const isBin = isBinaryBuffer(buf);
        baselineFiles.set(
          relPosix,
          Object.freeze({
            relative_path: relPosix,
            sha256: sha256Buffer(buf),
            byte_length: buf.length,
            mtime_ms: entry.stat.mtimeMs,
            is_binary: isBin,
            text_content:
              !isBin && buf.length <= MAX_TEXT_DIFF_BYTES
                ? buf.toString("utf8")
                : null,
          }),
        );

        const dest = path.join(workspaceDir, relPosix);
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        fs.writeFileSync(dest, buf);
      }
    }

    // Lock down `inputs/` at OS permission level (0o555 dirs / 0o444 files)
    setTreeReadOnly(inputsDir);

    const isReadOnlyProbe = input.permission_profile === "read_only_probe";
    if (isReadOnlyProbe) {
      // Under read_only_probe, `workspace/` is ALSO locked at OS level (0o555/0o444)
      setTreeReadOnly(workspaceDir);
    }

    const layout: WorkspaceSessionLayout = Object.freeze({
      attempt_id: input.attempt_id,
      permission_profile: input.permission_profile,
      source_project_dir: sourceProjectReal,
      attempt_root_dir: attemptRoot,
      inputs_dir: inputsDir,
      workspace_dir: workspaceDir,
      outputs_dir: outputsDir,
      effective_cwd: workspaceDir,
      os_sandbox_enforced: false,
      os_readonly_inputs_enforced: true,
      os_readonly_workspace_enforced: isReadOnlyProbe,
      baseline_file_count: baselineFiles.size,
      created_at: new Date().toISOString(),
    });

    this.attempts.set(input.attempt_id, {
      layout,
      ignoredDirs,
      baselineFiles,
    });

    return layout;
  }

  getAttemptWorkspace(attemptId: string): WorkspaceSessionLayout {
    const state = this.attempts.get(attemptId);
    if (!state) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt workspace "${attemptId}" not found.`,
      );
    }
    return state.layout;
  }

  hasAttemptWorkspace(attemptId: string): boolean {
    return this.attempts.has(attemptId);
  }

  getBaselineTextContent(
    attemptId: string,
    relativePath: string,
    maxBytes = 512 * 1024,
  ): string | null {
    const state = this.attempts.get(attemptId);
    if (!state) {
      return null;
    }
    const safeRel = normalizeSafeRelativePath(relativePath);
    const base = state.baselineFiles.get(safeRel);
    if (!base || base.is_binary || base.byte_length > maxBytes) {
      return null;
    }
    return base.text_content;
  }

  /**
   * Pre-stages prior unapplied revision changes into an isolated `workspace/` copy
   * WITHOUT altering `baselineFiles` or touching `source_project_dir`, so revision
   * `v2` starts from `v1` while diffing cleanly against the true `source_project_dir` baseline.
   */
  seedUnappliedPatchIntoWorkspace(
    attemptId: string,
    entries: readonly WorkspacePatchManifestEntry[],
  ): void {
    const state = this.attempts.get(attemptId);
    if (!state) {
      return;
    }
    if (state.layout.permission_profile !== "managed_workspace") {
      return;
    }
    const workspaceReal = fs.realpathSync(state.layout.workspace_dir);
    for (const entry of entries) {
      const safeRel = normalizeSafeRelativePath(entry.relative_path);
      const contentBuf =
        entry.change_kind === "deleted"
          ? undefined
          : Buffer.from(entry.content, "utf8");
      if (isSensitiveSecretFile(safeRel, contentBuf)) {
        continue;
      }
      const target = path.join(workspaceReal, safeRel);
      assertNoSymlinkEscape(workspaceReal, target);
      if (entry.change_kind === "deleted") {
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, entry.content, "utf8");
      }
    }
  }

  /**
   * Scans `workspace_dir` against the immutable baseline snapshot and returns a
   * deterministically sorted `WorkspaceDiffReport` (`TASK-V07-STEP2`, `AT-30`, `AT-33`).
   */
  computeWorkspaceDiff(attemptId: string): WorkspaceDiffReport {
    const state = this.attempts.get(attemptId);
    if (!state) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt workspace "${attemptId}" not found.`,
      );
    }

    const { layout, ignoredDirs, baselineFiles } = state;
    const currentFiles = walkRegularFiles(layout.workspace_dir, ignoredDirs);
    const allPaths = new Set<string>([
      ...baselineFiles.keys(),
      ...currentFiles.keys(),
    ]);
    const sortedPaths = [...allPaths].sort((a, b) => a.localeCompare(b));

    const changes: WorkspaceFileChange[] = [];
    let addedCount = 0;
    let modifiedCount = 0;
    let deletedCount = 0;

    for (const relPosix of sortedPaths) {
      const base = baselineFiles.get(relPosix);
      const currEntry = currentFiles.get(relPosix);

      if (!base && currEntry) {
        const afterBuf = fs.readFileSync(currEntry.absPath);
        const afterHash = sha256Buffer(afterBuf);
        const isBin = isBinaryBuffer(afterBuf);
        const diff = isBin
          ? `Binary files differ (added b/${relPosix}, sha256:${afterHash})`
          : buildUnifiedTextDiff(
              relPosix,
              null,
              afterBuf.length <= MAX_TEXT_DIFF_BYTES
                ? afterBuf.toString("utf8")
                : "[file exceeds text diff preview limit]",
            );
        addedCount += 1;
        changes.push(
          Object.freeze({
            relative_path: relPosix,
            change_kind: "added",
            base_sha256: null,
            next_sha256: afterHash,
            base_bytes: 0,
            next_bytes: afterBuf.length,
            is_binary: isBin,
            unified_diff: diff,
          }),
        );
      } else if (base && !currEntry) {
        const diff = base.is_binary
          ? `Binary files differ (deleted a/${relPosix}, sha256:${base.sha256})`
          : buildUnifiedTextDiff(relPosix, base.text_content ?? "", null);
        deletedCount += 1;
        changes.push(
          Object.freeze({
            relative_path: relPosix,
            change_kind: "deleted",
            base_sha256: base.sha256,
            next_sha256: null,
            base_bytes: base.byte_length,
            next_bytes: 0,
            is_binary: base.is_binary,
            unified_diff: diff,
          }),
        );
      } else if (base && currEntry) {
        const afterBuf = fs.readFileSync(currEntry.absPath);
        const afterHash = sha256Buffer(afterBuf);
        if (afterHash === base.sha256) {
          continue;
        }
        const isBin = base.is_binary || isBinaryBuffer(afterBuf);
        const diff = isBin
          ? `Binary files differ (a/${relPosix} vs b/${relPosix})`
          : buildUnifiedTextDiff(
              relPosix,
              base.text_content ?? "",
              afterBuf.length <= MAX_TEXT_DIFF_BYTES
                ? afterBuf.toString("utf8")
                : "[file exceeds text diff preview limit]",
            );
        modifiedCount += 1;
        changes.push(
          Object.freeze({
            relative_path: relPosix,
            change_kind: "modified",
            base_sha256: base.sha256,
            next_sha256: afterHash,
            base_bytes: base.byte_length,
            next_bytes: afterBuf.length,
            is_binary: isBin,
            unified_diff: diff,
          }),
        );
      }
    }

    const outputEntries = walkRegularFiles(layout.outputs_dir, ignoredDirs);
    const outputsFiles: ManagedOutputFileEntry[] = [...outputEntries.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([relPosix, entry]) => {
        const buf = fs.readFileSync(entry.absPath);
        return Object.freeze({
          relative_path: relPosix,
          sha256: sha256Buffer(buf),
          byte_length: buf.length,
        });
      });

    const digestPayload = changes.map((c) => ({
      relative_path: c.relative_path,
      change_kind: c.change_kind,
      base_sha256: c.base_sha256,
      next_sha256: c.next_sha256,
    }));
    const diffSha256 = createHash("sha256")
      .update(JSON.stringify(digestPayload), "utf8")
      .digest("hex");

    const combinedDiff = changes.map((c) => c.unified_diff).join("\n\n");

    return Object.freeze({
      attempt_id: attemptId,
      permission_profile: layout.permission_profile,
      source_project_dir: layout.source_project_dir,
      workspace_dir: layout.workspace_dir,
      inputs_dir: layout.inputs_dir,
      outputs_dir: layout.outputs_dir,
      diff_sha256: diffSha256,
      changes: Object.freeze(changes),
      added_count: addedCount,
      modified_count: modifiedCount,
      deleted_count: deletedCount,
      unified_diff: combinedDiff,
      outputs_files: Object.freeze(outputsFiles),
      computed_at: new Date().toISOString(),
    });
  }

  /** Alias for `computeWorkspaceDiff`. */
  computeWorkspaceChangeset(attemptId: string): WorkspaceDiffReport {
    return this.computeWorkspaceDiff(attemptId);
  }

  /**
   * Re-scans `source_project_dir` and compares both SHA-256 content and mtime
   * against the captured baseline snapshot (`AT-33`).
   */
  verifySourceDirectoryUntouched(attemptId: string): SourceIntegrityAudit {
    const state = this.attempts.get(attemptId);
    if (!state || state.layout.source_project_dir === null) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt "${attemptId}" has no bound source_project_dir to verify.`,
      );
    }

    const sourceDir = state.layout.source_project_dir;
    const liveFiles = walkRegularFiles(sourceDir, state.ignoredDirs);
    const allPaths = new Set<string>([
      ...state.baselineFiles.keys(),
      ...liveFiles.keys(),
    ]);

    const driftedPaths: string[] = [];
    let contentUnchanged = true;
    let mtimeUnchanged = true;

    for (const relPosix of [...allPaths].sort((a, b) => a.localeCompare(b))) {
      const base = state.baselineFiles.get(relPosix);
      const live = liveFiles.get(relPosix);
      if (!base || !live) {
        contentUnchanged = false;
        mtimeUnchanged = false;
        driftedPaths.push(relPosix);
        continue;
      }

      const liveHash = sha256Buffer(fs.readFileSync(live.absPath));
      if (liveHash !== base.sha256) {
        contentUnchanged = false;
        driftedPaths.push(relPosix);
      }
      if (Math.abs(live.stat.mtimeMs - base.mtime_ms) > 1) {
        mtimeUnchanged = false;
        if (!driftedPaths.includes(relPosix)) {
          driftedPaths.push(relPosix);
        }
      }
    }

    return Object.freeze({
      attempt_id: attemptId,
      source_project_dir: sourceDir,
      content_unchanged: contentUnchanged,
      mtime_unchanged: mtimeUnchanged,
      untouched: contentUnchanged && mtimeUnchanged,
      drifted_paths: Object.freeze(driftedPaths),
    });
  }

  /**
   * Atomic-preflight one-way controlled write-back (`TASK-V07-STEP2`, `AT-06`, `AT-30`, `AT-33`):
   * 1. If `expected_diff_sha256` is provided, verifies it matches the live `diff_sha256`.
   * 2. Pre-checks EVERY target file in `source_project_dir` against `base_sha256` BEFORE
   *    modifying a single byte on disk.
   * 3. On ANY conflict, throws `WorkspaceWriteBackConflictError` (`BotCampApiError`,
   *    code `APPROVAL_BINDING_MISMATCH`, HTTP `409`) leaving `source_project_dir` 100% untouched!
   */
  applyApprovedChangesToSource(
    params: ApplyApprovedChangesInput,
  ): WorkspaceWriteBackResult {
    const state = this.attempts.get(params.attempt_id);
    if (!state) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Attempt workspace "${params.attempt_id}" not found.`,
      );
    }

    const { layout } = state;
    if (layout.permission_profile !== "managed_workspace") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        400,
        `Controlled write-back is only supported for "managed_workspace" attempts (got "${layout.permission_profile}").`,
      );
    }
    if (layout.source_project_dir === null) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        400,
        `Attempt "${params.attempt_id}" has no bound source_project_dir for write-back.`,
      );
    }

    const liveReport = this.computeWorkspaceDiff(params.attempt_id);
    if (
      params.expected_diff_sha256 !== undefined &&
      liveReport.diff_sha256 !== params.expected_diff_sha256
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
        409,
        `Workspace diff drifted since review (expected=${params.expected_diff_sha256}, live=${liveReport.diff_sha256}); re-review required.`,
      );
    }

    const selectedSet =
      params.selected_paths !== undefined
        ? new Set(
            params.selected_paths.map((p) => normalizeSafeRelativePath(p)),
          )
        : null;

    const targetChanges = selectedSet
      ? liveReport.changes.filter((c) => selectedSet.has(c.relative_path))
      : liveReport.changes;

    const sourceReal = fs.realpathSync(layout.source_project_dir);
    const conflicts: WorkspaceWriteBackConflict[] = [];

    // Phase 1: Full pre-flight baseline SHA-256 & symlink containment check (ZERO mutations!)
    for (const change of targetChanges) {
      const safeRel = normalizeSafeRelativePath(change.relative_path);
      const sourceTarget = path.join(sourceReal, safeRel);
      assertNoSymlinkEscape(sourceReal, sourceTarget);

      const existsNow = fs.existsSync(sourceTarget);
      const actualHash = existsNow
        ? sha256Buffer(fs.readFileSync(sourceTarget))
        : null;

      if (change.change_kind === "modified") {
        if (!existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "modified",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: null,
            }),
          );
        } else if (actualHash !== change.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else if (change.change_kind === "deleted") {
        if (existsNow && actualHash !== change.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "deleted",
              reason: "source_modified_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else {
        // change.change_kind === "added"
        if (existsNow && actualHash !== change.next_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "added",
              reason: "source_created_concurrently",
              expected_base_sha256: null,
              actual_source_sha256: actualHash,
            }),
          );
        }
      }
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: liveReport.diff_sha256,
        conflicts,
        preservedUnifiedDiff: liveReport.unified_diff,
      });
    }

    // Phase 2: All pre-flight checks passed -> apply changes to source_project_dir
    const appliedPaths: string[] = [];
    for (const change of targetChanges) {
      const safeRel = normalizeSafeRelativePath(change.relative_path);
      const sourceTarget = path.join(sourceReal, safeRel);
      const copyTarget = path.join(layout.workspace_dir, safeRel);

      if (change.change_kind === "deleted") {
        if (fs.existsSync(sourceTarget)) {
          fs.unlinkSync(sourceTarget);
        }
      } else {
        fs.mkdirSync(path.dirname(sourceTarget), { recursive: true });
        fs.copyFileSync(copyTarget, sourceTarget);
      }
      appliedPaths.push(safeRel);
    }

    return Object.freeze({
      attempt_id: params.attempt_id,
      source_project_dir: sourceReal,
      diff_sha256: liveReport.diff_sha256,
      applied_by_principal_id: params.approved_by_principal_id ?? null,
      applied_paths: Object.freeze(appliedPaths),
      applied_at: new Date().toISOString(),
    });
  }

  /**
   * Restart-resilient two-phase atomic preflight & controlled write-back directly from
   * persisted `patch_manifest_json` (`TASK-V09-STEP1`):
   * - Validates symlink containment (`assertNoSymlinkEscape`) & blocks sensitive secret files.
   * - Phase 1 (0 bytes mutated): verifies every disk file matches `base_sha256` (or does not
   *   conflict for `added`). Throws `WorkspaceWriteBackConflictError` on ANY drift.
   * - Phase 2: writes/deletes files cleanly in `source_project_dir`.
   */
  applyPatchManifestToSource(
    params: ApplyPatchManifestInput,
  ): WorkspaceWriteBackResult {
    const sourceReal = validateSafeSourceProjectDir(params.source_project_dir, {
      allowedSourceRoots: this.allowedSourceRoots,
      ...(this.homeDir !== undefined ? { homeDir: this.homeDir } : {}),
    });

    const normalizedEntries = params.entries.map((entry) => {
      const safeRel = normalizeSafeRelativePath(entry.relative_path);
      const contentBuf =
        entry.change_kind === "deleted"
          ? undefined
          : Buffer.from(entry.content, "utf8");
      if (isSensitiveSecretFile(safeRel, contentBuf)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Refusing to write sensitive file "${safeRel}" into source project directory.`,
        );
      }
      return { ...entry, relative_path: safeRel };
    });

    const sortedForDigest = [...normalizedEntries].sort((a, b) =>
      a.relative_path.localeCompare(b.relative_path),
    );
    const computedDiffSha = createHash("sha256")
      .update(
        JSON.stringify(
          sortedForDigest.map((e) => ({
            relative_path: e.relative_path,
            change_kind: e.change_kind,
            base_sha256: e.base_sha256,
            next_sha256: e.next_sha256,
          })),
        ),
        "utf8",
      )
      .digest("hex");

    if (
      params.expected_diff_sha256 &&
      params.expected_diff_sha256 !== computedDiffSha
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
        409,
        `Patch manifest digest mismatch (expected=${params.expected_diff_sha256}, computed=${computedDiffSha}).`,
      );
    }

    const conflicts: WorkspaceWriteBackConflict[] = [];
    // Phase 1: Full pre-flight SHA-256 & symlink check (ZERO disk mutations!)
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      assertNoSymlinkEscape(sourceReal, sourceTarget);

      const existsNow = fs.existsSync(sourceTarget);
      const actualHash = existsNow
        ? sha256Buffer(fs.readFileSync(sourceTarget))
        : null;

      if (entry.change_kind === "modified") {
        if (!existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: null,
            }),
          );
        } else if (actualHash !== entry.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else if (entry.change_kind === "deleted") {
        if (existsNow && actualHash !== entry.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "deleted",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else {
        // added
        if (existsNow && actualHash !== entry.next_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "added",
              reason: "source_created_concurrently",
              expected_base_sha256: null,
              actual_source_sha256: actualHash,
            }),
          );
        }
      }
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: computedDiffSha,
        conflicts,
        preservedUnifiedDiff: "",
      });
    }

    // Phase 2: All pre-flight checks passed -> apply cleanly
    const appliedPaths: string[] = [];
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      if (entry.change_kind === "deleted") {
        if (fs.existsSync(sourceTarget)) {
          fs.unlinkSync(sourceTarget);
        }
      } else {
        fs.mkdirSync(path.dirname(sourceTarget), { recursive: true });
        fs.writeFileSync(sourceTarget, entry.content, "utf8");
      }
      appliedPaths.push(entry.relative_path);
    }

    return Object.freeze({
      attempt_id: params.attempt_id,
      source_project_dir: sourceReal,
      diff_sha256: computedDiffSha,
      applied_by_principal_id: params.approved_by_principal_id ?? null,
      applied_paths: Object.freeze(appliedPaths),
      applied_at: new Date().toISOString(),
    });
  }

  /**
   * Conflict-protected one-click rollback (`TASK-V09-STEP1`):
   * - Phase 1 (0 bytes mutated): verifies every applied file on disk still matches `next_sha256`
   *   so rollback NEVER overwrites newer manual edits made after apply.
   * - Phase 2: removes `added` files and restores `modified` / `deleted` files to `base_content`.
   */
  rollbackPatchManifestFromSource(
    params: RollbackPatchManifestInput,
  ): WorkspaceRollbackResult {
    const sourceReal = validateSafeSourceProjectDir(params.source_project_dir, {
      allowedSourceRoots: this.allowedSourceRoots,
      ...(this.homeDir !== undefined ? { homeDir: this.homeDir } : {}),
    });

    const normalizedEntries = params.entries.map((entry) => {
      const safeRel = normalizeSafeRelativePath(entry.relative_path);
      const contentBuf =
        entry.change_kind === "added"
          ? entry.content.length > 0
            ? Buffer.from(entry.content, "utf8")
            : undefined
          : entry.base_content !== null
            ? Buffer.from(entry.base_content, "utf8")
            : undefined;
      if (isSensitiveSecretFile(safeRel, contentBuf)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Refusing to touch sensitive file "${safeRel}" during rollback.`,
        );
      }
      return { ...entry, relative_path: safeRel };
    });

    const conflicts: WorkspaceWriteBackConflict[] = [];
    // Phase 1: Zero-mutation post-apply integrity verification
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      assertNoSymlinkEscape(sourceReal, sourceTarget);

      const existsNow = fs.existsSync(sourceTarget);
      const actualHash = existsNow
        ? sha256Buffer(fs.readFileSync(sourceTarget))
        : null;

      if (entry.change_kind === "added") {
        if (existsNow && entry.next_sha256 && actualHash !== entry.next_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "added",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.next_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else if (entry.change_kind === "modified") {
        if (!existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: entry.next_sha256,
              actual_source_sha256: null,
            }),
          );
        } else if (entry.next_sha256 && actualHash !== entry.next_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.next_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        } else if (entry.base_content === null) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
        }
      } else {
        // deleted
        if (existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "deleted",
              reason: "source_created_concurrently",
              expected_base_sha256: null,
              actual_source_sha256: actualHash,
            }),
          );
        } else if (entry.base_content === null) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "deleted",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: null,
            }),
          );
        }
      }
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: "",
        conflicts,
        preservedUnifiedDiff: "",
      });
    }

    // Phase 2: All integrity checks passed -> restore original state
    const rolledBackPaths: string[] = [];
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      if (entry.change_kind === "added") {
        if (fs.existsSync(sourceTarget)) {
          fs.unlinkSync(sourceTarget);
        }
      } else {
        fs.mkdirSync(path.dirname(sourceTarget), { recursive: true });
        fs.writeFileSync(sourceTarget, entry.base_content ?? "", "utf8");
      }
      rolledBackPaths.push(entry.relative_path);
    }

    return Object.freeze({
      attempt_id: params.attempt_id,
      source_project_dir: sourceReal,
      rolled_back_paths: Object.freeze(rolledBackPaths),
      rolled_back_at: new Date().toISOString(),
    });
  }

  /**
   * Restores write permissions on OS-locked read-only `inputs/` and `workspace/`
   * trees before recursively deleting `<attempt_root_dir>`.
   */
  cleanupAttemptWorkspace(attemptId: string): void {
    const state = this.attempts.get(attemptId);
    const attemptRoot =
      state?.layout.attempt_root_dir ??
      path.join(this.workspacesBaseDir, attemptId);

    if (fs.existsSync(attemptRoot)) {
      setTreeWritableForCleanup(attemptRoot);
      fs.rmSync(attemptRoot, { recursive: true, force: true });
    }
    this.attempts.delete(attemptId);
  }
}
