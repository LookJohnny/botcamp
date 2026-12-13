import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const cli = resolve(import.meta.dirname, "../services/api/dist/cli.js");
const children = new Set<ChildProcess>();
let directory: string;
let database: string;
let key: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "botcamp-region-writer-"));
  database = join(directory, "data", "platform.sqlite");
  key = join(directory, "relay.key");
  writeFileSync(key, randomBytes(32).toString("hex"), { mode: 0o600 });
});

async function stop(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit");
  child.kill(signal);
  await exit;
}

afterEach(async () => {
  await Promise.all([...children].map(child => stop(child, "SIGKILL")));
  children.clear();
  rmSync(directory, { recursive: true, force: true });
});

function env(file: string, regional = true) {
  return {
    NODE_ENV: "production", HOST: "127.0.0.1", PORT: "0", HOME: directory,
    BOTCAMP_PLATFORM_DB_PATH: file,
    ...(regional ? {
      BOTCAMP_REGION: "cn", BOTCAMP_PEER_URL: "https://us.invalid", BOTCAMP_RELAY_SECRET_FILE: key,
    } : {}),
  };
}

async function start(file: string, regional = true) {
  const child = spawn(process.execPath, [cli], { cwd: directory, env: env(file, regional) });
  children.add(child);
  await new Promise<void>((ready, reject) => {
    let stdout = "", stderr = "";
    child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
      if (stdout.includes("botcamp_api_started")) ready();
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Startup failed: " + stderr)));
  });
  return child;
}

function invoke(file: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: directory, env: env(file), timeout: 8_000, encoding: "utf8",
  });
}

it("rejects a second regional writer, permits online backup and releases on exit or crash", async () => {
  const first = await start(database);
  const alias = join(directory, "alias.sqlite");
  symlinkSync(database, alias);
  for (const file of [database, alias]) {
    const second = invoke(file);
    expect(second.status).toBe(1);
    expect(second.stderr).toContain("botcamp_region_writer_busy");
  }
  const bundle = join(directory, "snapshot");
  expect(invoke(database, "--backup-dir", bundle).status).toBe(0);
  expect(invoke(database, "--verify-backup-dir", bundle).status).toBe(0);
  expect(existsSync(join(bundle, "botcamp.sqlite.region-writer"))).toBe(false);
  await stop(first, "SIGTERM");
  const restarted = await start(database);
  await stop(restarted, "SIGKILL");
  await start(database);
}, 30_000);

it("does not claim a sidecar for standalone file databases or in-memory regional gateways", async () => {
  await start(database, false);
  expect(existsSync(database + ".region-writer")).toBe(false);
  await start(":memory:");
  await start(":memory:");
  expect(existsSync(join(directory, ":memory:.region-writer"))).toBe(false);
}, 20_000);
