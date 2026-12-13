/** Offline operator tools. Stop writers before transferring a database's files.
 * The SQL database remains the authority for identity, ownership and hashes. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { validateModel } from "../botrank/learning-ranker.js";
import { atomicWrite, cacheObject, localObject, reference, retryRemovals, type ObjectRow } from "./object-cache.js";
import { objectStore, ObjectError, sha256, type S3Objects } from "./s3-objects.js";
import { openPostgres, postgresFromEnv } from "./postgres.js";

type Transfer = "push" | "pull" | "verify";

export async function transferObjects(db: DatabaseSync, root: string, objects: S3Objects, action: Transfer) {
  let cursor = "";
  let count = 0;
  let bytes = 0;
  let uploaded = 0;
  const select = db.prepare(`SELECT upload_id, sha256, byte_length, storage_mode, blob_relpath, data_base64
    FROM platform_uploads WHERE upload_id > ? ORDER BY upload_id LIMIT 8`);
  for (;;) {
    const rows = select.all(cursor) as unknown as ObjectRow[];
    if (!rows.length) break;
    for (const row of rows) {
      const ref = reference(row);
      if (action === "push") {
        const local = localObject(root, row);
        if (!local) throw new ObjectError("missing");
        // Missing is the only condition permitting a write. A conflicting
        // object indicates the wrong namespace or damaged storage.
        try { await objects.get(ref); }
        catch (error) {
          if (!(error instanceof ObjectError) || error.reason !== "missing") throw error;
          await objects.put(ref, local);
          uploaded++;
        }
      } else {
        const remote = await objects.get(ref);
        if (action === "pull" && row.storage_mode === "fs_sha256") cacheObject(root, row, remote);
        if (!localObject(root, row)?.equals(remote)) throw new ObjectError("corrupt");
      }
      bytes += row.byte_length;
      cursor = row.upload_id;
      count++;
    }
  }
  return { action, count, bytes, uploaded };
}

export async function pushModel(objects: S3Objects, file: string) {
  const info = statSync(file);
  if (!info.isFile() || info.size > 65_536) throw new ObjectError("corrupt");
  const data = readFileSync(file);
  const model = validateModel(JSON.parse(data.toString("utf8")));
  const digest = sha256(data);
  await objects.put({ kind: "model", sha256: digest }, data);
  return { sha256: digest, version: model.version, bytes: data.length };
}

export async function pullModel(objects: S3Objects, digest: string, file: string) {
  if (existsSync(file)) throw new Error("Choose an unused output path");
  const bytes = await objects.get({ kind: "model", sha256: digest });
  const model = validateModel(JSON.parse(bytes.toString("utf8")));
  atomicWrite(file, bytes);
  return { sha256: digest, version: model.version, bytes: bytes.length };
}

export async function administer([action, arg, output, ...extra]: string[], env = process.env) {
  const objects = objectStore(env);
  if (!objects || extra.length) throw new ObjectError("configuration");
  if (action === "push-model" && arg && !output) return pushModel(objects, arg);
  if (action === "pull-model" && arg && output) return pullModel(objects, arg, output);
  if (arg || (action !== "push" && action !== "pull" && action !== "retry" && action !== "verify"))
    throw new ObjectError("configuration");
  const pg = postgresFromEnv(env);
  const path = env["BOTCAMP_PLATFORM_DB_PATH"] ?? "";
  if (!pg && (!path || path === ":memory:" || !statSync(path).isFile())) throw new ObjectError("configuration");
  const root = pg ? resolve(pg.blobDirectory ?? ".botcamp-data/pg-" + pg.schema + ".blobs") : resolve(path) + ".blobs";
  const db = pg ? openPostgres({ ...pg, createSchema: false, bootstrap: false }) :
    new DatabaseSync(path, { readOnly: true });
  try {
    if (action === "retry") {
      const select = db.prepare("SELECT 1 FROM platform_uploads WHERE upload_id = ?");
      return await retryRemovals(objects, root, id => !!select.get(id));
    }
    return await transferObjects(db, root, objects, action);
  } finally { db.close(); }
}

if (import.meta.main) {
  administer(process.argv.slice(2)).then(summary => {
    process.stdout.write(JSON.stringify(summary) + "\n");
  }).catch((error: unknown) => {
    // JSON parser and driver messages may include snippets of private state.
    process.stderr.write((error instanceof ObjectError ? error.message : "Object maintenance failed") + "\n");
    process.exitCode = 1;
  });
}
