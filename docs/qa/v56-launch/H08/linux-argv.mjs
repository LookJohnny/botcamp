/* global process, console, fetch, AbortSignal */
// Runs inside the H07 Linux image against the checked H07 portable tarball.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createInterface } from "node:readline";

const shell = "/tmp/usr/local/bin/bash";
const cli = "/tmp/BotCamp-" + process.argv[2] + "-portable/bin/botcamp";
const data = "/tmp/测试 目录 *";
const backup = "/tmp/备份 * dir";
const record = "/tmp/args.json";
// Observe the real Node entry point. Do not replace the API or alter arguments.
fs.writeFileSync("/tmp/observe.mjs", [
  'import fs from "node:fs";',
  'if (process.argv[1]?.endsWith("/services/api/dist/cli.js"))',
  '  fs.writeFileSync("/tmp/args.json", JSON.stringify([process.env.BOTCAMP_PLATFORM_DB_PATH, ...process.argv.slice(2)]));',
].join("\n"));
const env = {
  HOME: "/tmp", PATH: "/usr/local/bin:/usr/bin:/bin", TMPDIR: "/tmp",
  LD_LIBRARY_PATH: "/tmp/usr/lib", NODE_OPTIONS: "--import=file:///tmp/observe.mjs",
};
const version = spawnSync(shell, ["--version"], { env, encoding: "utf8" });
assert.equal(version.status, 0);
assert.match(version.stdout, /version 3\.2\.57\(/);
console.log(version.stdout.split("\n")[0], "Node", process.version);
const server = [cli, "server", "--host", "127.0.0.1", "--port", "0", "--data-dir", data];
const db = data + "/platform.sqlite";
function forwarded(...expected) {
  assert.deepEqual(JSON.parse(fs.readFileSync(record)), expected);
  fs.unlinkSync(record);
}
function command(args, status = 0) {
  const run = spawnSync(shell, args, { env, timeout: 20000, encoding: "utf8" });
  assert.equal(run.status, status, run.stderr);
  return run;
}
assert.match(command([cli, "help"]).stdout, /botcamp collab/);
const live = spawn(shell, server, {
  env, timeout: 20000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "inherit"],
});
const closed = once(live, "close");
try {
  let start;
  for await (const line of createInterface({ input: live.stdout })) {
    if (line.includes("botcamp_api_started")) {
      start = JSON.parse(line);
      break;
    }
  }
  assert.equal(start?.platform_db_path, db);
  assert.match(start.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await fetch(start.url + "/readyz", { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).db_ok, true);
  forwarded(db);
} finally {
  live.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
}
console.log("PASS L1 server no extra args, exact database, ready, clean shutdown");

fs.mkdirSync("/tmp/备份 one dir"); // Force a glob match if the launcher ever loses quoting.
const rejected = command([...server, "--backup-dir", backup, ""], 1);
forwarded(db, "--backup-dir", backup, "");
assert.match(rejected.stderr, /Unknown CLI argument/);
assert.equal(fs.existsSync(backup), false);
const saved = JSON.parse(command([...server, "--backup-dir", backup]).stdout);
forwarded(db, "--backup-dir", backup);
assert.equal(saved.backup_dir, backup);
assert.equal(saved.manifest.complete, true);
assert.equal(JSON.parse(command([...server, "--verify-backup-dir", backup]).stdout).ok, true);
forwarded(db, "--verify-backup-dir", backup);
console.log("PASS L2 trailing empty string rejected by API, literal wildcard directory backed up and verified");

for (const args of [[], ["message", "--json", '{"text":"@青禾 @海星 * 试用"}']]) {
  const result = JSON.parse(command([cli, "collab", ...args], 1).stdout);
  forwarded(null, "collab", ...args);
  assert.equal(result.error.http_status, 400);
  assert.match(result.error.message, args.length ? /Choose exactly one/ : /Unknown action/);
}
assert.equal(JSON.parse(command([cli, "collab", "--help"]).stdout).ok, true);
forwarded(null, "collab", "--help");
console.log("PASS L3 collab empty and Unicode JSON forwarded exactly, expected input errors and help");
