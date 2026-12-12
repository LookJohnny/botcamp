// Run against an installed test copy, after detaching the DMG. Requires Playwright and Chromium or Chrome.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { log } from "node:console";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { verifyPublicPages } from "./v54-public-pages.mjs";

assert.equal(process.platform, "darwin");
assert(process.argv[2], "Usage: node docs/qa/v54-macos-smoke.mjs /path/to/BotCamp.app");
const bundle = realpathSync(process.argv[2]);
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
// Even an older test bundle that ignores --require-new-instance must not open
// alongside a user's running copy. The native lock also covers concurrent starts.
const active = spawnSync("/usr/bin/pgrep", ["-x", "-U", String(process.getuid()), "BotCamp"]);
assert.equal(active.status, 1, active.status === 0
  ? "BotCamp is already running. Desktop smoke test cancelled."
  : "Could not check for a running BotCamp. Desktop smoke test cancelled.");
const { chromium } = createRequire(import.meta.url)("playwright");
const home = realpathSync(mkdtempSync(join(tmpdir(), "botcamp-v54-macos-")));
const data = join(home, "desktop");

function started(service) {
  const file = join(data, "logs", service + ".log");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.startsWith("{")) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; } // Partial log write.
    if (record.event === "botcamp_" + service + "_started") return record;
  }
}

async function waitForDesktop(app) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    assert(app.exitCode !== 75, "Another BotCamp instance holds the desktop lock");
    assert(app.exitCode === null && app.signalCode === null, "Native launcher exited early");
    const api = started("api");
    const runner = started("runner");
    if (api && runner && started("worker")) {
      // Only exercise this process's fresh local workspace. Never fall back to a fixed port.
      assert.equal(realpathSync(api.platform_db_path), join(data, "platform.sqlite"));
      assert.equal(api.workspace_mode, "clean_workspace");
      assert.match(api.url, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(runner.api_url, api.url);
      assert.equal(runner.initial_heartbeat_ok, true, "Runner failed its first heartbeat");
      return api.url;
    }
    await delay(250);
  }
  throw new Error("Timed out waiting for the native API, worker and runner");
}

let browser;
let app;
try {
  app = spawn(join(bundle, "Contents/MacOS/BotCamp"), ["--require-new-instance"], {
    cwd: home,
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home + "/",
      BOTCAMP_DESKTOP_DATA_DIR: data, BOTCAMP_REMOTE_SERVER_URL: "",
    },
    stdio: "ignore",
  });
  await once(app, "spawn");
  const origin = await waitForDesktop(app);
  log("Native launch passed with a fresh database, worker and runner heartbeat.");
  browser = await chromium.launch(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" });
  await verifyPublicPages(browser, origin);
  log("Public intake, guest receipt, proposal and client signature passed.");
} finally {
  try {
    await browser?.close();
  } finally {
    if (app?.pid && app.exitCode === null && app.signalCode === null) {
      const exit = once(app, "exit");
      app.kill("SIGTERM");
      await exit;
      // The supervisor's pipes close on exit. Give the child services time to finish.
      await delay(1500);
    }
    rmSync(home, { recursive: true, force: true });
  }
}
