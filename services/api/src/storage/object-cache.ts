import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { API_ERROR_CODES, BotCampApiError } from "@botcamp/contracts";
import { ObjectError, type ObjectRef, type S3Objects, verified } from "./s3-objects.js";

export interface ObjectRow {
  readonly upload_id: string;
  readonly sha256: string;
  readonly byte_length: number;
  readonly storage_mode?: string;
  readonly blob_relpath?: string | null;
  readonly data_base64: string;
}

export function reference(row: ObjectRow): ObjectRef {
  return { kind: "upload", id: row.upload_id, sha256: row.sha256, size: row.byte_length };
}

export function objectFailure(error: unknown): never {
  if (error instanceof ObjectError && error.reason === "missing") {
    throw new BotCampApiError(API_ERROR_CODES.NOT_FOUND, 404, "附件不存在或尚未同步。");
  }
  throw new BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 503,
    error instanceof ObjectError && error.reason === "corrupt" ? "附件完整性校验失败。" : "附件存储暂时不可用，请稍后重试。");
}

// Cache names are always recomputed from a validated digest. In particular,
// neither a database pathname nor a client-supplied filename selects a target.
export function attachmentPath(sha: string) {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new ObjectError("corrupt");
  return "sha256/" + sha.slice(0, 2) + "/" + sha.slice(2, 4) + "/" + sha + ".blob";
}

function directory(root: string, parts: string[], create: boolean) {
  let path = resolve(root);
  for (const part of ["", ...parts]) {
    if (part) path = join(path, part);
    if (create) {
      try { mkdirSync(path, { mode: 0o700, recursive: part === "" }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (!lstatSync(path).isDirectory()) throw new ObjectError("corrupt");
  }
  return path;
}

function file(root: string, sha: string, create: boolean) {
  const parts = attachmentPath(sha).split("/");
  const filename = parts.pop();
  if (!filename) throw new ObjectError("corrupt");
  return join(directory(root, parts, create), filename);
}

export function localObject(root: string | null, row: ObjectRow): Buffer | undefined {
  if (row.storage_mode === "fs_sha256") {
    if (!root || row.blob_relpath !== attachmentPath(row.sha256)) throw new ObjectError("corrupt");
    try {
      const path = file(root, row.sha256, false);
      const info = lstatSync(path);
      if (!info.isFile()) throw new ObjectError("corrupt");
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const actual = fstatSync(fd);
        if (actual.isFile() && actual.size === row.byte_length && actual.size <= 2 * 1024 * 1024) {
          return verified(reference(row), readFileSync(fd));
        }
      } finally { closeSync(fd); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!row.data_base64) return;
  } else if (row.storage_mode !== "inline_base64") throw new ObjectError("corrupt");
  return verified(reference(row), Buffer.from(row.data_base64, "base64"));
}

export function atomicWrite(path: string, data: Buffer) {
  const temp = join(dirname(path), ".botcamp-" + randomUUID() + ".tmp");
  const fd = openSync(temp, "wx", 0o600);
  try {
    try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export function cacheObject(root: string, row: ObjectRow, data: Buffer) {
  if (row.storage_mode !== "fs_sha256" || row.blob_relpath !== attachmentPath(row.sha256)) throw new ObjectError("corrupt");
  const bytes = verified(reference(row), data);
  const path = file(root, row.sha256, true);
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new ObjectError("corrupt");
    try { if (localObject(root, row)) return; }
    catch (error) { if (!(error instanceof ObjectError && error.reason === "corrupt")) throw error; }
  }
  atomicWrite(path, bytes);
}

function pending(root: string, store: S3Objects) {
  return directory(root, [".pending-delete", store.namespace], true);
}

// Unique upload keys allow deletion after commit without racing another upload
// of identical bytes. A private, namespaced retry marker contains no file data.
export function releaseObject(store: S3Objects, root: string | null, id: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return;
  let marker: string | undefined;
  try {
    if (root) {
      marker = join(pending(root, store), id);
      atomicWrite(marker, Buffer.alloc(0));
    }
  } catch {
    process.emitWarning("Could not persist the object deletion retry marker.");
  }
  void store.remove(id).then(() => {
    if (marker) rmSync(marker, { force: true });
  }).catch(() => {
    process.emitWarning("Object removal pending. Run the storage maintenance retry command.");
  });
}

export async function retryRemovals(store: S3Objects, root: string, inUse: (id: string) => boolean) {
  const dir = pending(root, store);
  let count = 0;
  for (const id of readdirSync(dir)) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) continue;
    if (inUse(id)) throw new ObjectError("corrupt");
    await store.remove(id);
    rmSync(join(dir, id), { force: true });
    count++;
  }
  return { removed: count };
}
