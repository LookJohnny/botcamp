import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  API_ERROR_CODES,
  BotCampApiError,
  type StagingFileEntry,
  type StagingManifestRecord,
} from "@botcamp/contracts";

export const DEFAULT_MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MiB
export const DEFAULT_MAX_FILE_COUNT = 64;

const MAX_CONTENT_SCAN_BYTES = 4 * 1024 * 1024; // 4 MiB

const SAFE_ENV_TEMPLATE_NAMES = new Set<string>([
  ".env.example",
  ".env.template",
]);

const PRIVATE_KEY_HEADER_REGEX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const HIGH_RISK_SECRET_TOKEN_REGEX =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/;

export type SensitiveFilterReasonCode =
  | "sensitive_env_file"
  | "sensitive_key_extension"
  | "sensitive_ssh_key"
  | "sensitive_credentials_file"
  | "sensitive_rc_credentials"
  | "sensitive_private_key_content"
  | "sensitive_api_secret_content";

export interface SensitiveFileClassification {
  readonly sensitive: boolean;
  readonly reason_code: SensitiveFilterReasonCode | null;
}

export interface SensitiveFileFilterWarning {
  readonly relative_path: string;
  readonly reason_code: SensitiveFilterReasonCode;
  readonly message: string;
}

export interface CitationStageItem {
  readonly citation_id: string;
  readonly target_relative_path: string;
}

export interface FetchedCitationPayload {
  readonly content: string | Uint8Array;
  readonly content_sha256: string;
}

export interface StageAuthorizedInputsParams {
  readonly resource_domain_id?: string;
  readonly task_id?: string;
  readonly attempt_id: string;
  readonly inputs_dir: string;
  readonly raw_task_token: string;
  readonly citation_items: readonly CitationStageItem[];
  readonly fetchCitation: (
    citationId: string,
    bearerToken: string,
  ) => Promise<FetchedCitationPayload>;
  readonly max_single_file_bytes?: number;
  readonly max_total_bytes?: number;
  readonly max_file_count?: number;
}

export interface CollectedArtifactUploadItem {
  readonly relative_path: string;
  readonly content_base64: string;
  readonly content_sha256: string;
  readonly byte_length: number;
}

export interface UploadArtifactsRequest {
  readonly bearer_token: string;
  readonly idempotency_key: string;
  readonly attempt_id: string;
  readonly files: readonly CollectedArtifactUploadItem[];
  readonly filtered_sensitive_count: number;
}

export interface CollectAndUploadOutputsParams {
  readonly resource_domain_id?: string;
  readonly task_id?: string;
  readonly attempt_id: string;
  readonly outputs_dir: string;
  readonly raw_task_token: string;
  readonly idempotency_key?: string;
  /**
   * Optional explicit allowlist of workspace changed relative paths to include
   * alongside `outputs_dir` (never scans parent directories or user home dirs).
   */
  readonly workspace_dir?: string;
  readonly allowed_workspace_relative_paths?: readonly string[];
  readonly max_single_file_bytes?: number;
  readonly max_total_bytes?: number;
  readonly uploadArtifacts?: (req: UploadArtifactsRequest) => Promise<unknown>;
}

export interface CollectAndUploadOutputsResult {
  readonly manifest: StagingManifestRecord;
  readonly collected_files: readonly CollectedArtifactUploadItem[];
  readonly filtered_sensitive_count: number;
  readonly security_warnings: readonly SensitiveFileFilterWarning[];
  readonly upload_response: unknown;
}

function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function normalizeAndValidateRelativePath(
  rawRelPath: string,
  contextLabel: string,
): string {
  if (rawRelPath.includes("\0")) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `${contextLabel} path must not contain NUL bytes.`,
    );
  }
  const posix = rawRelPath.replace(/\\/g, "/");
  if (posix.startsWith("/") || /^[a-zA-Z]:/.test(posix)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Absolute path "${rawRelPath}" is forbidden in ${contextLabel}.`,
    );
  }
  const rawSegments = posix.split("/");
  for (const segment of rawSegments) {
    if (segment === "..") {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Path traversal "${rawRelPath}" is forbidden in ${contextLabel}.`,
      );
    }
  }
  const normalized = path.posix.normalize(posix);
  if (
    normalized === "" ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Invalid relative path "${rawRelPath}" in ${contextLabel}.`,
    );
  }
  return normalized;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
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

/**
 * Walks every path segment from `rootRealPath` to `safeRelPosix` using `lstatSync`
 * + `realpathSync` (catching both live and dangling symlinks!) and rejects any
 * symlink or out-of-root escape with `403 POLICY_VIOLATION` (`AT-34`).
 */
function assertNoSymlinkOrRootEscape(
  rootRealPath: string,
  safeRelPosix: string,
): string {
  const destAbs = path.resolve(rootRealPath, ...safeRelPosix.split("/"));
  const relCheck = path.relative(rootRealPath, destAbs);
  if (isParentTraversalRelPath(relCheck) || path.isAbsolute(relCheck)) {
    throw new BotCampApiError(
      API_ERROR_CODES.POLICY_VIOLATION,
      403,
      `Target path "${safeRelPosix}" escapes staging root.`,
    );
  }

  const segments = safeRelPosix.split("/");
  let cursor = rootRealPath;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(cursor);
    } catch (err) {
      if (isEnoent(err)) {
        break;
      }
      throw err;
    }

    if (lst.isSymbolicLink()) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `Blocked symlink escape along staged path "${safeRelPosix}".`,
      );
    }

    if (lst.isDirectory()) {
      const dirReal = fs.realpathSync(cursor);
      const dirRel = path.relative(rootRealPath, dirReal);
      if (dirRel.startsWith("..") || path.isAbsolute(dirRel)) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          403,
          `Directory along "${safeRelPosix}" resolves outside staging root.`,
        );
      }
    }
  }

  return destAbs;
}

function setTreeReadOnlyNoFollow(rootRealDir: string): void {
  const dirsBottomUp: string[] = [];

  function visit(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const lst = fs.lstatSync(fullPath);
      if (lst.isSymbolicLink()) {
        continue;
      }
      if (lst.isDirectory()) {
        visit(fullPath);
      } else if (lst.isFile()) {
        fs.chmodSync(fullPath, 0o444);
      }
    }
    dirsBottomUp.push(currentDir);
  }

  visit(rootRealDir);
  for (const dirPath of dirsBottomUp) {
    fs.chmodSync(dirPath, 0o555);
  }
}

function setTreeWritableNoFollow(rootRealDir: string): void {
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
      } else if (lst.isFile()) {
        fs.chmodSync(fullPath, 0o600);
      }
    }
  }

  visit(rootRealDir);
}

function writeFileNoFollow(destAbs: string, data: Buffer): void {
  const noFollowFlag = fs.constants.O_NOFOLLOW ?? 0;
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    noFollowFlag;
  const fd = fs.openSync(destAbs, flags, 0o600);
  try {
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

function walkRegularFilesSorted(
  rootRealDir: string,
): { readonly relative_path: string; readonly abs_path: string }[] {
  const results: { readonly relative_path: string; readonly abs_path: string }[] =
    [];

  function walk(currentDir: string, relPrefix: string): void {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absEntry = path.join(currentDir, entry.name);
      const lst = fs.lstatSync(absEntry);
      // Never follow symlinks during output collection
      if (lst.isSymbolicLink()) {
        continue;
      }
      const relPosix =
        relPrefix.length > 0 ? `${relPrefix}/${entry.name}` : entry.name;
      if (lst.isDirectory()) {
        walk(absEntry, relPosix);
      } else if (lst.isFile()) {
        results.push({ relative_path: relPosix, abs_path: absEntry });
      }
    }
  }

  walk(rootRealDir, "");
  return results;
}

/**
 * Classifies whether a candidate output file is a sensitive secret/credential file
 * based on filename patterns and UTF-8 content signatures (`TASK-V07-STEP3`, `AT-20`, `AT-34`).
 */
export function classifySensitiveSecretFile(
  relativePath: string,
  contentBuffer?: Buffer,
): SensitiveFileClassification {
  const posix = relativePath.replace(/\\/g, "/");
  const baseName = path.posix.basename(posix).toLowerCase();

  // 1. Filename rules
  if (baseName === ".env") {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_env_file",
    });
  }
  if (baseName.startsWith(".env.") && !SAFE_ENV_TEMPLATE_NAMES.has(baseName)) {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_env_file",
    });
  }
  if (
    baseName.endsWith(".pem") ||
    baseName.endsWith(".key") ||
    baseName.endsWith(".p12") ||
    baseName.endsWith(".pfx")
  ) {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_key_extension",
    });
  }
  if (
    baseName.startsWith("id_rsa") ||
    baseName.startsWith("id_ed25519") ||
    baseName.startsWith("id_ecdsa") ||
    baseName.startsWith("id_dsa")
  ) {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_ssh_key",
    });
  }
  if (baseName.includes("credentials") && baseName.endsWith(".json")) {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_credentials_file",
    });
  }
  if (baseName === ".npmrc" || baseName === ".netrc") {
    return Object.freeze({
      sensitive: true,
      reason_code: "sensitive_rc_credentials",
    });
  }

  // 2. Content signatures (also catches secrets embedded inside .env.example or .txt files)
  if (contentBuffer !== undefined && contentBuffer.length > 0) {
    const scanSlice =
      contentBuffer.length > MAX_CONTENT_SCAN_BYTES
        ? contentBuffer.subarray(0, MAX_CONTENT_SCAN_BYTES)
        : contentBuffer;
    const text = scanSlice.toString("utf8");
    if (PRIVATE_KEY_HEADER_REGEX.test(text)) {
      return Object.freeze({
        sensitive: true,
        reason_code: "sensitive_private_key_content",
      });
    }
    if (HIGH_RISK_SECRET_TOKEN_REGEX.test(text)) {
      return Object.freeze({
        sensitive: true,
        reason_code: "sensitive_api_secret_content",
      });
    }
  }

  return Object.freeze({
    sensitive: false,
    reason_code: null,
  });
}

/**
 * Boolean helper for sensitive secret file filtering (`TASK-V07-STEP3`, `AT-20`, `AT-34`).
 */
export function isSensitiveSecretFile(
  relativePath: string,
  contentBuffer?: Buffer,
): boolean {
  return classifySensitiveSecretFile(relativePath, contentBuffer).sensitive;
}

/**
 * Runner Bidirectional Scoped Data-Plane Transfer Engine (`apps/runner`,
 * `TASK-V07-STEP3`, `AT-04`, `AT-20`, `AT-34`):
 * - Downstream `stageAuthorizedInputs`: quota-bounded, traversal-proof,
 *   symlink-escape-proof, SHA-256-verified staging into OS read-only `inputs/`.
 * - Upstream `collectAndUploadOutputs`: scans ONLY explicit `outputs_dir` (and optional
 *   allowlisted workspace paths), hard-filters `.env*` / `*.pem` / private keys / `sk-*`
 *   with zero plaintext secret leakage in warnings, and submits via short-lived token.
 */
export class RunnerDataPlaneTransfer {
  async stageAuthorizedInputs(
    params: StageAuthorizedInputsParams,
  ): Promise<StagingManifestRecord> {
    const maxSingleFileBytes =
      params.max_single_file_bytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
    const maxTotalBytes = params.max_total_bytes ?? DEFAULT_MAX_TOTAL_BYTES;
    const maxFileCount = params.max_file_count ?? DEFAULT_MAX_FILE_COUNT;

    if (params.citation_items.length > maxFileCount) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        413,
        `Staged citation count (${String(params.citation_items.length)}) exceeds max_file_count (${String(maxFileCount)}).`,
      );
    }

    const absInputsDir = path.resolve(params.inputs_dir);
    if (!fs.existsSync(absInputsDir)) {
      fs.mkdirSync(absInputsDir, { recursive: true, mode: 0o700 });
    }
    const rootLstat = fs.lstatSync(absInputsDir);
    if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        `inputs_dir "${params.inputs_dir}" must be a real non-symlink directory.`,
      );
    }
    const inputsReal = fs.realpathSync(absInputsDir);
    const wasReadOnly = (rootLstat.mode & 0o200) === 0;

    // Phase 1: Pre-validate every target path and verify zero symlink escapes BEFORE fetching/writing
    const seenPaths = new Set<string>();
    const normalizedItems: {
      readonly citation_id: string;
      readonly safe_relative_path: string;
      readonly dest_abs: string;
    }[] = [];

    for (const item of params.citation_items) {
      const safeRel = normalizeAndValidateRelativePath(
        item.target_relative_path,
        "inputs_dir",
      );
      if (seenPaths.has(safeRel)) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `Duplicate staged input target path "${safeRel}".`,
        );
      }
      seenPaths.add(safeRel);
      const destAbs = assertNoSymlinkOrRootEscape(inputsReal, safeRel);
      normalizedItems.push({
        citation_id: item.citation_id,
        safe_relative_path: safeRel,
        dest_abs: destAbs,
      });
    }

    // Phase 2: Fetch each authorized citation and enforce byte quotas + SHA-256 integrity
    const stagedPayloads: {
      readonly citation_id: string;
      readonly safe_relative_path: string;
      readonly dest_abs: string;
      readonly data: Buffer;
      readonly sha256: string;
    }[] = [];

    let totalBytes = 0;
    for (const item of normalizedItems) {
      const fetched = await params.fetchCitation(
        item.citation_id,
        params.raw_task_token,
      );
      const dataBuf =
        typeof fetched.content === "string"
          ? Buffer.from(fetched.content, "utf8")
          : Buffer.from(fetched.content);

      if (dataBuf.length > maxSingleFileBytes) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          413,
          `Staged citation "${item.citation_id}" (${String(dataBuf.length)} bytes) exceeds max_single_file_bytes (${String(maxSingleFileBytes)}).`,
        );
      }

      totalBytes += dataBuf.length;
      if (totalBytes > maxTotalBytes) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          413,
          `Total staged input size (${String(totalBytes)} bytes) exceeds max_total_bytes (${String(maxTotalBytes)}).`,
        );
      }

      const expectedSha = fetched.content_sha256.trim().toLowerCase();
      const actualSha = sha256Buffer(dataBuf);
      if (actualSha !== expectedSha) {
        throw new BotCampApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          400,
          `SHA-256 verification failed while staging citation "${item.citation_id}".`,
        );
      }

      stagedPayloads.push({
        citation_id: item.citation_id,
        safe_relative_path: item.safe_relative_path,
        dest_abs: item.dest_abs,
        data: dataBuf,
        sha256: actualSha,
      });
    }

    // Phase 3: Commit files strictly inside inputsReal (no-follow) and lock down OS read-only bits
    if (wasReadOnly) {
      setTreeWritableNoFollow(inputsReal);
    }

    let writeSucceeded = false;
    try {
      for (const payload of stagedPayloads) {
        assertNoSymlinkOrRootEscape(inputsReal, payload.safe_relative_path);
        fs.mkdirSync(path.dirname(payload.dest_abs), {
          recursive: true,
          mode: 0o700,
        });
        assertNoSymlinkOrRootEscape(inputsReal, payload.safe_relative_path);
        writeFileNoFollow(payload.dest_abs, payload.data);
      }
      writeSucceeded = true;
    } finally {
      if (writeSucceeded || wasReadOnly) {
        setTreeReadOnlyNoFollow(inputsReal);
      }
    }

    const manifestFiles: StagingFileEntry[] = stagedPayloads
      .map((p) =>
        Object.freeze({
          relative_path: p.safe_relative_path,
          content_sha256: p.sha256,
          byte_length: p.data.length,
          source_citation_id: p.citation_id,
        }),
      )
      .sort((a, b) => a.relative_path.localeCompare(b.relative_path));

    return Object.freeze({
      manifest_id: `man_${randomUUID()}`,
      resource_domain_id: params.resource_domain_id ?? "scoped_domain",
      task_id: params.task_id ?? "scoped_task",
      attempt_id: params.attempt_id,
      direction: "input_staging",
      files: Object.freeze(manifestFiles),
      filtered_sensitive_count: 0,
      total_bytes: totalBytes,
      created_at: new Date().toISOString(),
    });
  }

  async collectAndUploadOutputs(
    params: CollectAndUploadOutputsParams,
  ): Promise<CollectAndUploadOutputsResult> {
    const maxSingleFileBytes =
      params.max_single_file_bytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
    const maxTotalBytes = params.max_total_bytes ?? DEFAULT_MAX_TOTAL_BYTES;

    const absOutputsDir = path.resolve(params.outputs_dir);
    if (
      !fs.existsSync(absOutputsDir) ||
      !fs.statSync(absOutputsDir).isDirectory()
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `outputs_dir "${params.outputs_dir}" does not exist.`,
      );
    }
    const outputsReal = fs.realpathSync(absOutputsDir);

    const candidates: {
      readonly relative_path: string;
      readonly abs_path: string;
    }[] = [...walkRegularFilesSorted(outputsReal)];

    // Optional explicit allowlisted workspace changed files (never scans parent/home directories)
    if (
      params.workspace_dir !== undefined &&
      params.allowed_workspace_relative_paths !== undefined &&
      params.allowed_workspace_relative_paths.length > 0
    ) {
      const workspaceReal = fs.realpathSync(path.resolve(params.workspace_dir));
      const sortedAllowlist = [...params.allowed_workspace_relative_paths].sort(
        (a, b) => a.localeCompare(b),
      );
      for (const rawRel of sortedAllowlist) {
        const safeRel = normalizeAndValidateRelativePath(
          rawRel,
          "workspace_allowlist",
        );
        const absFile = assertNoSymlinkOrRootEscape(workspaceReal, safeRel);
        if (!fs.existsSync(absFile)) {
          continue;
        }
        const lst = fs.lstatSync(absFile);
        if (!lst.isFile() || lst.isSymbolicLink()) {
          continue;
        }
        candidates.push({
          relative_path: `workspace/${safeRel}`,
          abs_path: absFile,
        });
      }
    }

    candidates.sort((a, b) => a.relative_path.localeCompare(b.relative_path));

    const collectedFiles: CollectedArtifactUploadItem[] = [];
    const manifestFiles: StagingFileEntry[] = [];
    const securityWarnings: SensitiveFileFilterWarning[] = [];
    let filteredSensitiveCount = 0;
    let totalBytes = 0;

    const READ_CHUNK_BYTES = 64 * 1024;
    const SENSITIVE_PROBE_BYTES = 16 * 1024;

    for (const candidate of candidates) {
      // 1. Filename-only sensitive filter BEFORE opening or allocating any bytes
      const nameClassification = classifySensitiveSecretFile(
        candidate.relative_path,
      );
      if (
        nameClassification.sensitive &&
        nameClassification.reason_code !== null
      ) {
        filteredSensitiveCount += 1;
        securityWarnings.push(
          Object.freeze({
            relative_path: candidate.relative_path,
            reason_code: nameClassification.reason_code,
            message: `Blocked sensitive file "${candidate.relative_path}" from output upload (${nameClassification.reason_code}).`,
          }),
        );
        continue;
      }

      // 2. Open fd and check `fstatSync` size BEFORE reading into memory (`r07_b` #4)
      const fd = fs.openSync(candidate.abs_path, "r");
      let buf: Buffer;
      let contentSha256: string;
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile()) {
          continue;
        }
        if (st.size > maxSingleFileBytes) {
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            413,
            `Output file "${candidate.relative_path}" (${String(st.size)} bytes) exceeds max_single_file_bytes (${String(maxSingleFileBytes)}).`,
          );
        }

        if (totalBytes + st.size > maxTotalBytes) {
          // Probe only a tiny bounded prefix to see if this file would be filtered as sensitive;
          // otherwise fail immediately with 413 without allocating the rest of the file!
          const probeLen = Math.min(st.size, SENSITIVE_PROBE_BYTES);
          const probeBuf = Buffer.allocUnsafe(probeLen);
          let probeRead = 0;
          while (probeRead < probeLen) {
            const n = fs.readSync(fd, probeBuf, probeRead, probeLen - probeRead, probeRead);
            if (n <= 0) {
              break;
            }
            probeRead += n;
          }
          const probeClassification = classifySensitiveSecretFile(
            candidate.relative_path,
            probeBuf.subarray(0, probeRead),
          );
          if (
            probeClassification.sensitive &&
            probeClassification.reason_code !== null
          ) {
            filteredSensitiveCount += 1;
            securityWarnings.push(
              Object.freeze({
                relative_path: candidate.relative_path,
                reason_code: probeClassification.reason_code,
                message: `Blocked sensitive file "${candidate.relative_path}" from output upload (${probeClassification.reason_code}).`,
              }),
            );
            continue;
          }
          throw new BotCampApiError(
            API_ERROR_CODES.POLICY_VIOLATION,
            413,
            `Total collected output size (${String(totalBytes + st.size)} bytes) exceeds max_total_bytes (${String(maxTotalBytes)}).`,
          );
        }

        // Bounded streaming read enforcing hard single-file ceiling even if file grows mid-read
        const hasher = createHash("sha256");
        const chunks: Buffer[] = [];
        let bytesReadTotal = 0;
        const chunkBuf = Buffer.allocUnsafe(
          Math.min(READ_CHUNK_BYTES, Math.max(1, maxSingleFileBytes)),
        );
        for (;;) {
          const remainingAllowance = maxSingleFileBytes - bytesReadTotal;
          const toRead = Math.min(chunkBuf.length, remainingAllowance + 1);
          const n = fs.readSync(fd, chunkBuf, 0, toRead, bytesReadTotal);
          if (n <= 0) {
            break;
          }
          bytesReadTotal += n;
          if (bytesReadTotal > maxSingleFileBytes) {
            throw new BotCampApiError(
              API_ERROR_CODES.POLICY_VIOLATION,
              413,
              `Output file "${candidate.relative_path}" (${String(bytesReadTotal)} bytes) exceeds max_single_file_bytes (${String(maxSingleFileBytes)}).`,
            );
          }
          const slice = Buffer.from(chunkBuf.subarray(0, n));
          hasher.update(slice);
          chunks.push(slice);
        }
        buf = Buffer.concat(chunks, bytesReadTotal);
        contentSha256 = hasher.digest("hex");
      } finally {
        fs.closeSync(fd);
      }

      const classification = classifySensitiveSecretFile(
        candidate.relative_path,
        buf,
      );

      if (classification.sensitive && classification.reason_code !== null) {
        filteredSensitiveCount += 1;
        // Strictly redacted warning: contains ONLY relative_path and reason_code, NEVER file content or secret values (AT-20)
        securityWarnings.push(
          Object.freeze({
            relative_path: candidate.relative_path,
            reason_code: classification.reason_code,
            message: `Blocked sensitive file "${candidate.relative_path}" from output upload (${classification.reason_code}).`,
          }),
        );
        continue;
      }

      totalBytes += buf.length;
      if (totalBytes > maxTotalBytes) {
        throw new BotCampApiError(
          API_ERROR_CODES.POLICY_VIOLATION,
          413,
          `Total collected output size (${String(totalBytes)} bytes) exceeds max_total_bytes (${String(maxTotalBytes)}).`,
        );
      }

      collectedFiles.push(
        Object.freeze({
          relative_path: candidate.relative_path,
          content_base64: buf.toString("base64"),
          content_sha256: contentSha256,
          byte_length: buf.length,
        }),
      );
      manifestFiles.push(
        Object.freeze({
          relative_path: candidate.relative_path,
          content_sha256: contentSha256,
          byte_length: buf.length,
        }),
      );
    }

    const manifest: StagingManifestRecord = Object.freeze({
      manifest_id: `man_${randomUUID()}`,
      resource_domain_id: params.resource_domain_id ?? "scoped_domain",
      task_id: params.task_id ?? "scoped_task",
      attempt_id: params.attempt_id,
      direction: "output_collection",
      files: Object.freeze(manifestFiles),
      filtered_sensitive_count: filteredSensitiveCount,
      total_bytes: totalBytes,
      created_at: new Date().toISOString(),
    });

    let uploadResponse: unknown = null;
    if (params.uploadArtifacts !== undefined) {
      const deterministicDigest = createHash("sha256")
        .update(
          JSON.stringify(
            collectedFiles.map((f) => ({
              relative_path: f.relative_path,
              content_sha256: f.content_sha256,
            })),
          ),
          "utf8",
        )
        .digest("hex")
        .slice(0, 16);
      const idempotencyKey =
        params.idempotency_key ??
        `upload_${params.attempt_id}_${deterministicDigest}`;

      uploadResponse = await params.uploadArtifacts({
        bearer_token: params.raw_task_token,
        idempotency_key: idempotencyKey,
        attempt_id: params.attempt_id,
        files: Object.freeze(collectedFiles),
        filtered_sensitive_count: filteredSensitiveCount,
      });
    }

    return Object.freeze({
      manifest,
      collected_files: Object.freeze(collectedFiles),
      filtered_sensitive_count: filteredSensitiveCount,
      security_warnings: Object.freeze(securityWarnings),
      upload_response: uploadResponse,
    });
  }
}
