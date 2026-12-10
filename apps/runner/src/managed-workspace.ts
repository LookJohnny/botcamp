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
const MAX_PERSISTED_BACKUP_BYTES = 16 * 1024 * 1024; // 16 MiB
const STREAM_READ_CHUNK_BYTES = 64 * 1024;
const PATCH_BACKUPS_DIR_NAME = ".patch-backups";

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

function isParentTraversalRelPath(rel: string): boolean {
  if (rel === "..") {
    return true;
  }
  if (rel.startsWith(`..${path.sep}`)) {
    return true;
  }
  if (path.sep !== "/" && rel.startsWith("../")) {
    return true;
  }
  return false;
}

function isEqualOrSubpath(candidatePath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  return (
    rel === "" || (!isParentTraversalRelPath(rel) && !path.isAbsolute(rel))
  );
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
  readonly base_mode?: number | null;
  readonly next_mode?: number | null;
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
  readonly content_base64?: string | null;
  readonly base_content_base64?: string | null;
  readonly base_mode?: number | null;
  readonly next_mode?: number | null;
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
  readonly mode: number;
  readonly is_binary: boolean;
  readonly text_content: string | null;
  readonly raw_bytes: Buffer | null;
}

interface PersistedPatchBackupEntry {
  readonly relative_path: string;
  readonly existed: boolean;
  readonly original_sha256: string | null;
  readonly original_mode: number | null;
  readonly backup_blob_filename: string | null;
}

interface PersistedPatchBackupJournal {
  readonly attempt_id: string;
  readonly source_project_dir: string;
  readonly state: "prepared" | "committed" | "aborted_rolled_back";
  readonly updated_at: string;
  readonly entries: readonly PersistedPatchBackupEntry[];
}

interface StagedTransactionalMutation {
  readonly relative_path: string;
  readonly source_target: string;
  readonly existed: boolean;
  readonly original_bytes: Buffer | null;
  readonly original_mode: number | null;
  readonly created_dirs: string[];
}

interface AttemptWorkspaceState {
  readonly layout: WorkspaceSessionLayout;
  readonly ignoredDirs: ReadonlySet<string>;
  readonly baselineFiles: ReadonlyMap<string, BaselineFileRecord>;
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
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

function safeLstatSync(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw err;
  }
}

function inspectFileBoundedSync(
  absPath: string,
  maxRawCaptureBytes: number,
): {
  readonly sha256: string;
  readonly byte_length: number;
  readonly mtime_ms: number;
  readonly mode: number;
  readonly is_binary: boolean;
  readonly raw_bytes: Buffer | null;
} {
  const fd = fs.openSync(absPath, "r");
  try {
    const st = fs.fstatSync(fd);
    const captureRaw = st.size <= maxRawCaptureBytes;
    const hasher = createHash("sha256");
    const chunkBuf = Buffer.allocUnsafe(STREAM_READ_CHUNK_BYTES);
    const capturedChunks: Buffer[] | null = captureRaw ? [] : null;
    let totalRead = 0;
    let isBin = false;
    let probeChecked = 0;

    for (;;) {
      const n = fs.readSync(fd, chunkBuf, 0, chunkBuf.length, totalRead);
      if (n <= 0) {
        break;
      }
      const slice = chunkBuf.subarray(0, n);
      hasher.update(slice);
      if (!isBin && probeChecked < 8_192) {
        const limit = Math.min(n, 8_192 - probeChecked);
        for (let i = 0; i < limit; i += 1) {
          if (slice[i] === 0) {
            isBin = true;
            break;
          }
        }
        probeChecked += limit;
      }
      totalRead += n;
      if (capturedChunks !== null) {
        if (totalRead <= maxRawCaptureBytes) {
          capturedChunks.push(Buffer.from(slice));
        } else {
          capturedChunks.length = 0;
        }
      }
    }

    const rawBytes =
      capturedChunks !== null && totalRead <= maxRawCaptureBytes
        ? Buffer.concat(capturedChunks, totalRead)
        : null;

    return {
      sha256: hasher.digest("hex"),
      byte_length: totalRead,
      mtime_ms: st.mtimeMs,
      mode: st.mode & 0o777,
      is_binary: isBin,
      raw_bytes: rawBytes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function sha256FileStreamSync(absPath: string): {
  readonly sha256: string;
  readonly byte_length: number;
  readonly mode: number;
} {
  const inspected = inspectFileBoundedSync(absPath, -1);
  return {
    sha256: inspected.sha256,
    byte_length: inspected.byte_length,
    mode: inspected.mode,
  };
}

function readFileBoundedForBackupSync(
  absPath: string,
  maxBytes: number,
  label: string,
): { readonly bytes: Buffer; readonly mode: number; readonly sha256: string } {
  const fd = fs.openSync(absPath, "r");
  try {
    const st = fs.fstatSync(fd);
    if (st.size > maxBytes) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        413,
        `Cannot back up "${label}" (${String(st.size)} bytes) because it exceeds rollback backup limit (${String(maxBytes)} bytes).`,
      );
    }
    const chunks: Buffer[] = [];
    const chunkBuf = Buffer.allocUnsafe(
      Math.min(STREAM_READ_CHUNK_BYTES, Math.max(1, maxBytes)),
    );
    const hasher = createHash("sha256");
    let total = 0;
    for (;;) {
      const remaining = maxBytes - total;
      const toRead = Math.min(chunkBuf.length, remaining + 1);
      const n = fs.readSync(fd, chunkBuf, 0, toRead, total);
      if (n <= 0) {
        break;
      }
      total += n;
      if (total > maxBytes) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          413,
          `Cannot back up "${label}" (${String(total)} bytes) because it exceeds rollback backup limit (${String(maxBytes)} bytes).`,
        );
      }
      const copy = Buffer.from(chunkBuf.subarray(0, n));
      hasher.update(copy);
      chunks.push(copy);
    }
    return {
      bytes: Buffer.concat(chunks, total),
      mode: st.mode & 0o777,
      sha256: hasher.digest("hex"),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function ensureParentDirsTrackingCreated(
  rootRealPath: string,
  targetFilePath: string,
): string[] {
  const parentDir = path.dirname(targetFilePath);
  const relParent = path.relative(rootRealPath, parentDir);
  if (
    relParent === "" ||
    isParentTraversalRelPath(relParent) ||
    path.isAbsolute(relParent)
  ) {
    return [];
  }
  const created: string[] = [];
  let cursor = rootRealPath;
  for (const seg of relParent.split(path.sep)) {
    if (seg.length === 0) {
      continue;
    }
    cursor = path.join(cursor, seg);
    const lst = safeLstatSync(cursor);
    if (lst === null) {
      fs.mkdirSync(cursor);
      created.push(cursor);
    }
  }
  return created;
}

function rollbackTransactionalMutations(
  mutations: readonly StagedTransactionalMutation[],
): void {
  for (let i = mutations.length - 1; i >= 0; i -= 1) {
    const rec = mutations[i];
    if (!rec) {
      continue;
    }
    try {
      if (rec.existed && rec.original_bytes !== null) {
        fs.mkdirSync(path.dirname(rec.source_target), { recursive: true });
        fs.writeFileSync(rec.source_target, rec.original_bytes);
        if (rec.original_mode !== null) {
          try {
            fs.chmodSync(rec.source_target, rec.original_mode);
          } catch {
            // Ignore chmod failures on non-POSIX filesystems
          }
        }
      } else if (!rec.existed) {
        const curStat = safeLstatSync(rec.source_target);
        if (curStat !== null && !curStat.isDirectory()) {
          fs.unlinkSync(rec.source_target);
        }
        for (let d = rec.created_dirs.length - 1; d >= 0; d -= 1) {
          const createdDir = rec.created_dirs[d];
          if (!createdDir) {
            continue;
          }
          try {
            fs.rmdirSync(createdDir);
          } catch {
            // Non-empty directory; leave intact
          }
        }
      }
    } catch {
      // Best-effort reverse recovery for remaining entries
    }
  }
}

function assertNoSymlinkEscape(
  rootRealPath: string,
  targetPath: string,
  options?: { readonly allowInRootDanglingLeaf?: boolean },
): void {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(rootRealPath, resolved);
  if (isParentTraversalRelPath(rel) || path.isAbsolute(rel)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Path "${targetPath}" escapes root "${rootRealPath}".`,
    );
  }

  const segments = rel === "" ? [] : rel.split(path.sep);
  let cursor = rootRealPath;
  for (let idx = 0; idx < segments.length; idx += 1) {
    const segment = segments[idx] ?? "";
    const isLeaf = idx === segments.length - 1;
    cursor = path.join(cursor, segment);
    const lst = safeLstatSync(cursor);
    if (lst === null) {
      break;
    }
    if (lst.isSymbolicLink()) {
      let linkReal: string | null;
      try {
        linkReal = fs.realpathSync(cursor);
      } catch {
        linkReal = null;
      }

      if (linkReal !== null) {
        const linkRel = path.relative(rootRealPath, linkReal);
        if (isParentTraversalRelPath(linkRel) || path.isAbsolute(linkRel)) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            `Symlink "${cursor}" escapes root "${rootRealPath}".`,
          );
        }
        continue;
      }

      // Dangling / unresolvable symlink (`r07_a` #16): check raw target boundary first!
      let rawTargetResolved: string | null;
      try {
        const rawLink = fs.readlinkSync(cursor);
        rawTargetResolved = path.resolve(path.dirname(cursor), rawLink);
      } catch {
        rawTargetResolved = null;
      }
      if (rawTargetResolved !== null) {
        const rawRel = path.relative(rootRealPath, rawTargetResolved);
        if (isParentTraversalRelPath(rawRel) || path.isAbsolute(rawRel)) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            `Dangling symlink "${cursor}" targets outside root "${rootRealPath}".`,
          );
        }
      }
      if (!isLeaf || options?.allowInRootDanglingLeaf !== true) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Unresolvable dangling symlink "${cursor}" is blocked inside root "${rootRealPath}".`,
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
        const inspected = inspectFileBoundedSync(
          entry.absPath,
          MAX_TEXT_DIFF_BYTES,
        );
        baselineFiles.set(
          relPosix,
          Object.freeze({
            relative_path: relPosix,
            sha256: inspected.sha256,
            byte_length: inspected.byte_length,
            mtime_ms: entry.stat.mtimeMs,
            mode: inspected.mode,
            is_binary: inspected.is_binary,
            text_content:
              !inspected.is_binary && inspected.raw_bytes !== null
                ? inspected.raw_bytes.toString("utf8")
                : null,
            raw_bytes: inspected.raw_bytes,
          }),
        );

        const dest = path.join(workspaceDir, relPosix);
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        fs.copyFileSync(entry.absPath, dest);
        try {
          fs.chmodSync(dest, inspected.mode);
        } catch {
          // Ignore chmod on filesystems without POSIX mode bits
        }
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

  getBaselineRawBytes(
    attemptId: string,
    relativePath: string,
    maxBytes = 512 * 1024,
  ): Buffer | null {
    const state = this.attempts.get(attemptId);
    if (!state) {
      return null;
    }
    const safeRel = normalizeSafeRelativePath(relativePath);
    const base = state.baselineFiles.get(safeRel);
    if (!base || base.byte_length > maxBytes) {
      return null;
    }
    if (base.raw_bytes !== null && base.raw_bytes.length <= maxBytes) {
      return Buffer.from(base.raw_bytes);
    }
    if (state.layout.source_project_dir !== null) {
      const sourcePath = path.join(state.layout.source_project_dir, safeRel);
      const lst = safeLstatSync(sourcePath);
      if (lst !== null && lst.isFile() && lst.size <= maxBytes) {
        const read = readFileBoundedForBackupSync(sourcePath, maxBytes, safeRel);
        if (read.sha256 === base.sha256) {
          return read.bytes;
        }
      }
    }
    return null;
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
          : typeof entry.content_base64 === "string"
            ? Buffer.from(entry.content_base64, "base64")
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
        fs.writeFileSync(target, contentBuf ?? Buffer.alloc(0));
        if (typeof entry.next_mode === "number") {
          try {
            fs.chmodSync(target, entry.next_mode & 0o777);
          } catch {
            // Ignore chmod errors on non-POSIX filesystems
          }
        }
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
        const afterInspected = inspectFileBoundedSync(
          currEntry.absPath,
          MAX_TEXT_DIFF_BYTES,
        );
        const afterHash = afterInspected.sha256;
        const isBin = afterInspected.is_binary;
        const diff = isBin
          ? `Binary files differ (added b/${relPosix}, sha256:${afterHash})`
          : buildUnifiedTextDiff(
              relPosix,
              null,
              afterInspected.raw_bytes !== null
                ? afterInspected.raw_bytes.toString("utf8")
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
            next_bytes: afterInspected.byte_length,
            base_mode: null,
            next_mode: afterInspected.mode,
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
            base_mode: base.mode,
            next_mode: null,
            is_binary: base.is_binary,
            unified_diff: diff,
          }),
        );
      } else if (base && currEntry) {
        const afterInspected = inspectFileBoundedSync(
          currEntry.absPath,
          MAX_TEXT_DIFF_BYTES,
        );
        const afterHash = afterInspected.sha256;
        if (afterHash === base.sha256) {
          continue;
        }
        const isBin = base.is_binary || afterInspected.is_binary;
        const diff = isBin
          ? `Binary files differ (a/${relPosix} vs b/${relPosix})`
          : buildUnifiedTextDiff(
              relPosix,
              base.text_content ?? "",
              afterInspected.raw_bytes !== null
                ? afterInspected.raw_bytes.toString("utf8")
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
            next_bytes: afterInspected.byte_length,
            base_mode: base.mode,
            next_mode: afterInspected.mode,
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
        const streamed = sha256FileStreamSync(entry.absPath);
        return Object.freeze({
          relative_path: relPosix,
          sha256: streamed.sha256,
          byte_length: streamed.byte_length,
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

      const liveHash = sha256FileStreamSync(live.absPath).sha256;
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

  private getPatchBackupDir(attemptId: string): string {
    const safeKey = createHash("sha256")
      .update(attemptId, "utf8")
      .digest("hex")
      .slice(0, 32);
    return path.join(this.workspacesBaseDir, PATCH_BACKUPS_DIR_NAME, safeKey);
  }

  private persistPatchBackupJournal(params: {
    readonly attemptId: string;
    readonly sourceReal: string;
    readonly staged: readonly {
      readonly relative_path: string;
      readonly existed: boolean;
      readonly original_bytes: Buffer | null;
      readonly original_sha256: string | null;
      readonly original_mode: number | null;
    }[];
  }): string {
    const backupDir = this.getPatchBackupDir(params.attemptId);
    const blobsDir = path.join(backupDir, "blobs");
    fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });

    const journalEntries: PersistedPatchBackupEntry[] = [];
    for (const item of params.staged) {
      let blobFilename: string | null = null;
      if (item.existed && item.original_bytes !== null && item.original_sha256) {
        blobFilename = `${item.original_sha256}.bin`;
        const blobPath = path.join(blobsDir, blobFilename);
        if (!fs.existsSync(blobPath)) {
          fs.writeFileSync(blobPath, item.original_bytes, { mode: 0o600 });
        }
      }
      journalEntries.push(
        Object.freeze({
          relative_path: item.relative_path,
          existed: item.existed,
          original_sha256: item.original_sha256,
          original_mode: item.original_mode,
          backup_blob_filename: blobFilename,
        }),
      );
    }

    const journal: PersistedPatchBackupJournal = Object.freeze({
      attempt_id: params.attemptId,
      source_project_dir: params.sourceReal,
      state: "prepared",
      updated_at: new Date().toISOString(),
      entries: Object.freeze(journalEntries),
    });
    const journalPath = path.join(backupDir, "journal.json");
    fs.writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    return journalPath;
  }

  private updatePatchBackupJournalState(
    journalPath: string,
    nextState: "committed" | "aborted_rolled_back",
  ): void {
    try {
      const raw = fs.readFileSync(journalPath, "utf8");
      const parsed = JSON.parse(raw) as PersistedPatchBackupJournal;
      const updated: PersistedPatchBackupJournal = Object.freeze({
        ...parsed,
        state: nextState,
        updated_at: new Date().toISOString(),
      });
      fs.writeFileSync(journalPath, `${JSON.stringify(updated, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // Non-fatal journal state update error
    }
  }

  private loadPersistedPatchBackup(
    attemptId: string,
    relativePath: string,
    expectedBaseSha256: string | null,
  ): { readonly bytes: Buffer | null; readonly mode: number | null } {
    const backupDir = this.getPatchBackupDir(attemptId);
    const journalPath = path.join(backupDir, "journal.json");
    if (!fs.existsSync(journalPath)) {
      return { bytes: null, mode: null };
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(journalPath, "utf8"),
      ) as PersistedPatchBackupJournal;
      const match = parsed.entries.find((e) => e.relative_path === relativePath);
      if (!match) {
        return { bytes: null, mode: null };
      }
      if (match.backup_blob_filename) {
        const blobPath = path.join(
          backupDir,
          "blobs",
          path.basename(match.backup_blob_filename),
        );
        if (fs.existsSync(blobPath)) {
          const buf = fs.readFileSync(blobPath);
          const actualSha = sha256Buffer(buf);
          if (expectedBaseSha256 === null || actualSha === expectedBaseSha256) {
            return { bytes: buf, mode: match.original_mode };
          }
        }
      }
      return { bytes: null, mode: match.original_mode };
    } catch {
      return { bytes: null, mode: null };
    }
  }

  /**
   * Atomic-preflight one-way controlled write-back (`TASK-V07-STEP2`, `AT-06`, `AT-30`, `AT-33`):
   * 1. If `expected_diff_sha256` is provided, verifies it matches the live `diff_sha256`.
   * 2. Pre-checks EVERY target file in `source_project_dir` against `base_sha256` BEFORE
   *    modifying a single byte on disk (detecting dangling symlinks, concurrent creations,
   *    and already-deleted baseline drift).
   * 3. Persists a lossless original backup + journal before mutating disk, and rolls back
   *    all already-written files in reverse order if any write fails (`r07_a` #11–#18).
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
    const stagedPlan: {
      readonly change: WorkspaceFileChange;
      readonly safe_rel: string;
      readonly source_target: string;
      readonly copy_target: string;
      readonly existed: boolean;
      readonly original_bytes: Buffer | null;
      readonly original_sha256: string | null;
      readonly original_mode: number | null;
      readonly next_bytes: Buffer | null;
      readonly next_mode: number | null;
    }[] = [];

    // Phase 1: Full pre-flight baseline SHA-256, lstat symlink check & lossless backup staging (ZERO mutations!)
    for (const change of targetChanges) {
      const safeRel = normalizeSafeRelativePath(change.relative_path);
      const sourceTarget = path.join(sourceReal, safeRel);
      assertNoSymlinkEscape(sourceReal, sourceTarget, {
        allowInRootDanglingLeaf: true,
      });

      const leafStat = safeLstatSync(sourceTarget);
      if (
        leafStat !== null &&
        (leafStat.isSymbolicLink() || !leafStat.isFile())
      ) {
        conflicts.push(
          Object.freeze({
            relative_path: safeRel,
            change_kind: change.change_kind,
            reason:
              change.change_kind === "added"
                ? "source_created_concurrently"
                : "source_modified_since_baseline",
            expected_base_sha256: change.base_sha256,
            actual_source_sha256: null,
          }),
        );
        continue;
      }

      const existsNow = leafStat !== null;
      const streamedDisk = existsNow ? sha256FileStreamSync(sourceTarget) : null;
      const actualHash = streamedDisk?.sha256 ?? null;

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
          continue;
        }
        if (actualHash !== change.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      } else if (change.change_kind === "deleted") {
        if (!existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "deleted",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: null,
            }),
          );
          continue;
        }
        if (actualHash !== change.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "deleted",
              reason: "source_modified_since_baseline",
              expected_base_sha256: change.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      } else {
        // change.change_kind === "added": ANY pre-existing file is a baseline conflict (`r07_a` #15)
        if (existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: safeRel,
              change_kind: "added",
              reason: "source_created_concurrently",
              expected_base_sha256: null,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      }

      const copyTarget = path.join(layout.workspace_dir, safeRel);
      let nextBytes: Buffer | null = null;
      let nextMode: number | null = change.next_mode ?? null;
      if (change.change_kind !== "deleted") {
        const readNext = readFileBoundedForBackupSync(
          copyTarget,
          MAX_PERSISTED_BACKUP_BYTES,
          safeRel,
        );
        if (change.next_sha256 && readNext.sha256 !== change.next_sha256) {
          throw new BotCampApiError(
            API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
            409,
            `Staged workspace bytes for "${safeRel}" do not match approved next_sha256.`,
          );
        }
        nextBytes = readNext.bytes;
        nextMode = change.next_mode ?? readNext.mode;
      }

      let originalBytes: Buffer | null = null;
      let originalMode: number | null = null;
      if (existsNow) {
        const readOrig = readFileBoundedForBackupSync(
          sourceTarget,
          MAX_PERSISTED_BACKUP_BYTES,
          safeRel,
        );
        originalBytes = readOrig.bytes;
        originalMode = readOrig.mode;
      }

      stagedPlan.push({
        change,
        safe_rel: safeRel,
        source_target: sourceTarget,
        copy_target: copyTarget,
        existed: existsNow,
        original_bytes: originalBytes,
        original_sha256: actualHash,
        original_mode: originalMode,
        next_bytes: nextBytes,
        next_mode: nextMode,
      });
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: liveReport.diff_sha256,
        conflicts,
        preservedUnifiedDiff: liveReport.unified_diff,
      });
    }

    // Persist verified lossless backup + journal BEFORE mutating source_project_dir (`r07_a` #11, #13, #18)
    const journalPath = this.persistPatchBackupJournal({
      attemptId: params.attempt_id,
      sourceReal,
      staged: stagedPlan.map((s) => ({
        relative_path: s.safe_rel,
        existed: s.existed,
        original_bytes: s.original_bytes,
        original_sha256: s.original_sha256,
        original_mode: s.original_mode,
      })),
    });

    // Phase 2: Transactional multi-file apply with reverse-order rollback on ANY failure
    const appliedPaths: string[] = [];
    const mutated: StagedTransactionalMutation[] = [];
    try {
      for (const item of stagedPlan) {
        assertNoSymlinkEscape(sourceReal, item.source_target);
        const recheckStat = safeLstatSync(item.source_target);
        if (recheckStat !== null && recheckStat.isSymbolicLink()) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            `Refusing to mutate symlink "${item.safe_rel}" during commit.`,
          );
        }

        const createdDirs: string[] = [];
        if (item.change.change_kind === "deleted") {
          if (recheckStat !== null) {
            fs.unlinkSync(item.source_target);
          }
        } else {
          createdDirs.push(
            ...ensureParentDirsTrackingCreated(sourceReal, item.source_target),
          );
          fs.writeFileSync(
            item.source_target,
            item.next_bytes ?? Buffer.alloc(0),
          );
          const effectiveMode =
            item.change.change_kind === "modified"
              ? (item.original_mode ?? item.next_mode)
              : item.next_mode;
          if (effectiveMode !== null) {
            try {
              fs.chmodSync(item.source_target, effectiveMode);
            } catch {
              // Ignore chmod on non-POSIX filesystems
            }
          }
        }
        mutated.push({
          relative_path: item.safe_rel,
          source_target: item.source_target,
          existed: item.existed,
          original_bytes: item.original_bytes,
          original_mode: item.original_mode,
          created_dirs: createdDirs,
        });
        appliedPaths.push(item.safe_rel);
      }
      this.updatePatchBackupJournalState(journalPath, "committed");
    } catch (writeErr) {
      rollbackTransactionalMutations(mutated);
      this.updatePatchBackupJournalState(journalPath, "aborted_rolled_back");
      throw writeErr;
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
   * persisted `patch_manifest_json` (`TASK-V09-STEP1`, `r07_a` #11–#18):
   * - Validates symlink containment (`assertNoSymlinkEscape` via segment-by-segment `lstat`),
   *   blocks sensitive secret files, and verifies lossless byte SHA-256 against `next_sha256`.
   * - Phase 1 (0 bytes mutated): verifies every disk file matches `base_sha256` (detecting
   *   dangling symlinks, concurrent additions, and already-deleted files).
   * - Persists lossless original bytes + mode before writing; on ANY write error rolls back
   *   all already-mutated files in reverse order!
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
      const nextBuf =
        entry.change_kind === "deleted"
          ? null
          : typeof entry.content_base64 === "string"
            ? Buffer.from(entry.content_base64, "base64")
            : Buffer.from(entry.content, "utf8");
      if (isSensitiveSecretFile(safeRel, nextBuf ?? undefined)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Refusing to write sensitive file "${safeRel}" into source project directory.`,
        );
      }
      // Verify lossless bytes match approved `next_sha256` BEFORE writing (`r07_a` #12)
      if (
        nextBuf !== null &&
        typeof entry.next_sha256 === "string" &&
        entry.next_sha256.length > 0
      ) {
        const actualNextSha = sha256Buffer(nextBuf);
        if (actualNextSha !== entry.next_sha256) {
          throw new BotCampApiError(
            API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
            409,
            `Patch manifest bytes for "${safeRel}" do not match approved next_sha256 (expected=${entry.next_sha256}, actual=${actualNextSha}).`,
          );
        }
      }
      return { ...entry, relative_path: safeRel, next_bytes: nextBuf };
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
    const stagedPlan: {
      readonly entry: (typeof normalizedEntries)[number];
      readonly source_target: string;
      readonly existed: boolean;
      readonly original_bytes: Buffer | null;
      readonly original_sha256: string | null;
      readonly original_mode: number | null;
    }[] = [];

    // Phase 1: Full pre-flight SHA-256, lstat symlink check & lossless original snapshot (ZERO disk mutations!)
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      assertNoSymlinkEscape(sourceReal, sourceTarget, {
        allowInRootDanglingLeaf: true,
      });

      const leafStat = safeLstatSync(sourceTarget);
      if (
        leafStat !== null &&
        (leafStat.isSymbolicLink() || !leafStat.isFile())
      ) {
        conflicts.push(
          Object.freeze({
            relative_path: entry.relative_path,
            change_kind: entry.change_kind,
            reason:
              entry.change_kind === "added"
                ? "source_created_concurrently"
                : "source_modified_since_baseline",
            expected_base_sha256: entry.base_sha256,
            actual_source_sha256: null,
          }),
        );
        continue;
      }

      const existsNow = leafStat !== null;
      const streamedDisk = existsNow ? sha256FileStreamSync(sourceTarget) : null;
      const actualHash = streamedDisk?.sha256 ?? null;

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
          continue;
        }
        if (actualHash !== entry.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      } else if (entry.change_kind === "deleted") {
        if (!existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "deleted",
              reason: "source_deleted_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: null,
            }),
          );
          continue;
        }
        if (actualHash !== entry.base_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "deleted",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.base_sha256,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      } else {
        // added: ANY pre-existing file is a baseline conflict (`r07_a` #15)
        if (existsNow) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "added",
              reason: "source_created_concurrently",
              expected_base_sha256: null,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
        }
      }

      let originalBytes: Buffer | null = null;
      let originalMode: number | null = entry.base_mode ?? null;
      if (existsNow) {
        const readOrig = readFileBoundedForBackupSync(
          sourceTarget,
          MAX_PERSISTED_BACKUP_BYTES,
          entry.relative_path,
        );
        originalBytes = readOrig.bytes;
        originalMode = readOrig.mode;
      }

      stagedPlan.push({
        entry,
        source_target: sourceTarget,
        existed: existsNow,
        original_bytes: originalBytes,
        original_sha256: actualHash,
        original_mode: originalMode,
      });
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: computedDiffSha,
        conflicts,
        preservedUnifiedDiff: "",
      });
    }

    // Persist verified lossless original bytes + modes BEFORE modifying disk (`r07_a` #11, #13, #18)
    const journalPath = this.persistPatchBackupJournal({
      attemptId: params.attempt_id,
      sourceReal,
      staged: stagedPlan.map((s) => ({
        relative_path: s.entry.relative_path,
        existed: s.existed,
        original_bytes: s.original_bytes,
        original_sha256: s.original_sha256,
        original_mode: s.original_mode,
      })),
    });

    // Phase 2: Transactional multi-file apply with reverse-order rollback on ANY write failure
    const appliedPaths: string[] = [];
    const mutated: StagedTransactionalMutation[] = [];
    try {
      for (const item of stagedPlan) {
        assertNoSymlinkEscape(sourceReal, item.source_target);
        const recheckStat = safeLstatSync(item.source_target);
        if (recheckStat !== null && recheckStat.isSymbolicLink()) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            `Refusing to mutate symlink "${item.entry.relative_path}" during commit.`,
          );
        }

        const createdDirs: string[] = [];
        if (item.entry.change_kind === "deleted") {
          if (recheckStat !== null) {
            fs.unlinkSync(item.source_target);
          }
        } else {
          createdDirs.push(
            ...ensureParentDirsTrackingCreated(sourceReal, item.source_target),
          );
          fs.writeFileSync(
            item.source_target,
            item.entry.next_bytes ?? Buffer.alloc(0),
          );
          const effectiveMode =
            item.entry.change_kind === "modified"
              ? (item.original_mode ?? item.entry.next_mode ?? null)
              : (item.entry.next_mode ?? null);
          if (effectiveMode !== null) {
            try {
              fs.chmodSync(item.source_target, effectiveMode & 0o777);
            } catch {
              // Ignore chmod on non-POSIX filesystems
            }
          }
        }
        mutated.push({
          relative_path: item.entry.relative_path,
          source_target: item.source_target,
          existed: item.existed,
          original_bytes: item.original_bytes,
          original_mode: item.original_mode,
          created_dirs: createdDirs,
        });
        appliedPaths.push(item.entry.relative_path);
      }
      this.updatePatchBackupJournalState(journalPath, "committed");
    } catch (writeErr) {
      rollbackTransactionalMutations(mutated);
      this.updatePatchBackupJournalState(journalPath, "aborted_rolled_back");
      throw writeErr;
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
   * Conflict-protected, atomic, lossless one-click rollback (`TASK-V09-STEP1`, `r07_a` #11–#18):
   * - Phase 1 (0 bytes mutated): verifies every applied file on disk still matches `next_sha256`
   *   and resolves verified lossless baseline bytes + original mode (`base_content_base64`,
   *   persisted `.patch-backups`, or `base_content`) matching `base_sha256`.
   * - Phase 2: removes `added` files and restores `modified` / `deleted` files with original
   *   bytes & POSIX file modes; rolls back in reverse order on ANY error (`EACCES`, etc.)!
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
      const persistedBackup = this.loadPersistedPatchBackup(
        params.attempt_id,
        safeRel,
        entry.base_sha256,
      );
      let restoreBytes: Buffer | null = null;
      if (entry.change_kind !== "added") {
        if (typeof entry.base_content_base64 === "string") {
          restoreBytes = Buffer.from(entry.base_content_base64, "base64");
        } else if (persistedBackup.bytes !== null) {
          restoreBytes = persistedBackup.bytes;
        } else if (entry.base_content !== null) {
          restoreBytes = Buffer.from(entry.base_content, "utf8");
        }
      }
      const restoreMode =
        typeof entry.base_mode === "number"
          ? entry.base_mode & 0o777
          : persistedBackup.mode;

      const contentBuf =
        entry.change_kind === "added"
          ? typeof entry.content_base64 === "string"
            ? Buffer.from(entry.content_base64, "base64")
            : entry.content.length > 0
              ? Buffer.from(entry.content, "utf8")
              : undefined
          : (restoreBytes ?? undefined);
      if (isSensitiveSecretFile(safeRel, contentBuf)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Refusing to touch sensitive file "${safeRel}" during rollback.`,
        );
      }
      return {
        ...entry,
        relative_path: safeRel,
        restore_bytes: restoreBytes,
        restore_mode: restoreMode,
      };
    });

    const conflicts: WorkspaceWriteBackConflict[] = [];
    const stagedPlan: {
      readonly entry: (typeof normalizedEntries)[number];
      readonly source_target: string;
      readonly existed_before_rollback: boolean;
      readonly pre_rollback_bytes: Buffer | null;
      readonly pre_rollback_mode: number | null;
    }[] = [];

    // Phase 1: Zero-mutation post-apply integrity & baseline verification
    for (const entry of normalizedEntries) {
      const sourceTarget = path.join(sourceReal, entry.relative_path);
      assertNoSymlinkEscape(sourceReal, sourceTarget, {
        allowInRootDanglingLeaf: true,
      });

      const leafStat = safeLstatSync(sourceTarget);
      if (
        leafStat !== null &&
        (leafStat.isSymbolicLink() || !leafStat.isFile())
      ) {
        conflicts.push(
          Object.freeze({
            relative_path: entry.relative_path,
            change_kind: entry.change_kind,
            reason:
              entry.change_kind === "deleted"
                ? "source_created_concurrently"
                : "source_modified_since_baseline",
            expected_base_sha256: entry.next_sha256,
            actual_source_sha256: null,
          }),
        );
        continue;
      }

      const existsNow = leafStat !== null;
      const streamedDisk = existsNow ? sha256FileStreamSync(sourceTarget) : null;
      const actualHash = streamedDisk?.sha256 ?? null;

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
          continue;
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
          continue;
        }
        if (entry.next_sha256 && actualHash !== entry.next_sha256) {
          conflicts.push(
            Object.freeze({
              relative_path: entry.relative_path,
              change_kind: "modified",
              reason: "source_modified_since_baseline",
              expected_base_sha256: entry.next_sha256,
              actual_source_sha256: actualHash,
            }),
          );
          continue;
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
          continue;
        }
      }

      if (entry.change_kind !== "added") {
        if (entry.restore_bytes === null) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            409,
            `Cannot roll back "${entry.relative_path}": missing verifiable rollback baseline snapshot.`,
          );
        }
        if (
          typeof entry.base_sha256 === "string" &&
          entry.base_sha256.length > 0
        ) {
          const actualRestoreSha = sha256Buffer(entry.restore_bytes);
          if (actualRestoreSha !== entry.base_sha256) {
            throw new BotCampApiError(
              API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
              409,
              `Rollback baseline bytes for "${entry.relative_path}" do not match base_sha256 (expected=${entry.base_sha256}, actual=${actualRestoreSha}).`,
            );
          }
        }
      }

      let preRollbackBytes: Buffer | null = null;
      let preRollbackMode: number | null = null;
      if (existsNow) {
        const snap = readFileBoundedForBackupSync(
          sourceTarget,
          MAX_PERSISTED_BACKUP_BYTES,
          entry.relative_path,
        );
        preRollbackBytes = snap.bytes;
        preRollbackMode = snap.mode;
      }

      stagedPlan.push({
        entry,
        source_target: sourceTarget,
        existed_before_rollback: existsNow,
        pre_rollback_bytes: preRollbackBytes,
        pre_rollback_mode: preRollbackMode,
      });
    }

    if (conflicts.length > 0) {
      throw new WorkspaceWriteBackConflictError({
        attemptId: params.attempt_id,
        diffSha256: "",
        conflicts,
        preservedUnifiedDiff: "",
      });
    }

    // Phase 2: Transactional multi-file rollback with reverse-order recovery on ANY error (`r07_a` #11, #18)
    const rolledBackPaths: string[] = [];
    const mutated: StagedTransactionalMutation[] = [];
    try {
      for (const item of stagedPlan) {
        assertNoSymlinkEscape(sourceReal, item.source_target);
        const recheckStat = safeLstatSync(item.source_target);
        if (recheckStat !== null && recheckStat.isSymbolicLink()) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            403,
            `Refusing to mutate symlink "${item.entry.relative_path}" during rollback.`,
          );
        }

        const createdDirs: string[] = [];
        if (item.entry.change_kind === "added") {
          if (recheckStat !== null) {
            fs.unlinkSync(item.source_target);
          }
        } else {
          createdDirs.push(
            ...ensureParentDirsTrackingCreated(sourceReal, item.source_target),
          );
          fs.writeFileSync(
            item.source_target,
            item.entry.restore_bytes ?? Buffer.alloc(0),
          );
          if (item.entry.restore_mode !== null) {
            try {
              fs.chmodSync(item.source_target, item.entry.restore_mode);
            } catch {
              // Ignore chmod failures on non-POSIX filesystems
            }
          }
        }
        mutated.push({
          relative_path: item.entry.relative_path,
          source_target: item.source_target,
          existed: item.existed_before_rollback,
          original_bytes: item.pre_rollback_bytes,
          original_mode: item.pre_rollback_mode,
          created_dirs: createdDirs,
        });
        rolledBackPaths.push(item.entry.relative_path);
      }
    } catch (rollbackErr) {
      rollbackTransactionalMutations(mutated);
      throw rollbackErr;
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
