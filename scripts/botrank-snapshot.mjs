// Restore the existing BotCamp backup format without ever replacing a live data directory.
import { createHash } from "node:crypto";
import {
  chmodSync, constants, copyFileSync, lstatSync, mkdirSync, readFileSync,
  readdirSync, realpathSync, rmSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { PlatformStore } from "../services/api/dist/platform-store.js";

function verify(directory, expectedDigest) {
  const manifest = join(directory, "backup-manifest.json");
  if (!lstatSync(manifest).isFile() ||
      createHash("sha256").update(readFileSync(manifest)).digest("hex") !== expectedDigest) {
    throw new Error("Backup manifest does not match the trusted SHA-256.");
  }
  const result = PlatformStore.verifyBackupBundleDir(directory);
  if (!result.ok || result.integrity_check !== "ok") {
    throw new Error("Invalid backup bundle. Inspect it using --verify-backup-dir.");
  }
  return result;
}

function copyTree(source, target) {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const input = join(source, entry.name);
    const output = join(target, entry.name);
    if (entry.isFile()) {
      copyFileSync(input, output, constants.COPYFILE_EXCL);
      chmodSync(output, 0o600);
    } else if (entry.isDirectory()) {
      mkdirSync(output, { mode: 0o700 });
      copyTree(input, output);
    } else {
      throw new Error("Only regular files and directories can be restored.");
    }
  }
}

export function restoreSnapshot(bundle, destination, expectedDigest) {
  if (!bundle || !destination || !/^[a-f0-9]{64}$/.test(expectedDigest)) {
    throw new Error("Expected a backup directory, a NEW directory and a trusted manifest SHA-256.");
  }
  const source = realpathSync(bundle);
  const target = join(realpathSync(dirname(resolve(destination))), basename(resolve(destination)));
  const rel = relative(source, target);
  if (rel !== ".." && !rel.startsWith(".." + sep)) {
    throw new Error("Restore destination must be outside the backup directory.");
  }
  verify(source, expectedDigest);
  // mkdir is exclusive. Never include this operation in the cleanup block.
  mkdirSync(target, { mode: 0o700 });
  try {
    copyTree(source, target);
    const checked = verify(target, expectedDigest);
    return { database: join(target, "botcamp.sqlite"), verifiedBlobs: checked.verified_blob_count };
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [command, source, target, digest] = process.argv.slice(2);
  if (command !== "restore" || process.argv.length !== 6) {
    throw new Error("Usage: node scripts/botrank-snapshot.mjs restore <backup> <new-directory> <manifest-sha256>");
  }
  process.stdout.write(JSON.stringify(restoreSnapshot(source, target, digest)) + "\n");
}
