// Run from the built candidate root. Each invocation owns two synthetic gateways.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { isolatedPair, eventually } from "../../../../deploy/aws/isolated-pair.mjs";

const run = promisify(execFile);
const digest = data => createHash("sha256").update(data).digest("hex");
const home = "/v1/platform/region";
const saved = "/v1/platform/im/saved";

test("restore both regions with distinct local-only attachments and replay one request", async t => {
  const {cn, us, sites, start, root} = await isolatedPair(t);
  const backup = phase => Promise.all(sites.map(site => site.snapshot(phase)));
  const verify = async (current, baseline = []) => {
    const summaries = [...current, ...baseline].map(dir => dir + ".json");
    const {stdout} = await run("python3", ["-I", resolve("deploy/aws/reconcile.py"), "verify", ...summaries]);
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    assert.equal(result.protocol, 2);
    assert.equal(result.baseline_checked, baseline.length > 0);
    return result;
  };

  await start();
  for (const site of sites) {
    const account = await site.session("restore" + site.region);
    site.owner = account.actor.actor_id;
    site.token = account.session_token;
    site.call = body => site.api(home, site.token, body && {...body, consentTo: site === cn ? "us" : "cn"});
    site.bytes = Buffer.alloc(65536, site === cn ? 1 : 2);
    const {upload} = await site.api("/v1/platform/uploads", site.token, {
      filename: "local.bin", mime_type: "application/octet-stream", content_base64: site.bytes.toString("base64"),
    }, 201);
    assert.equal(upload.sha256, digest(site.bytes));
    site.file = upload.upload_id;
    const {thread} = await site.api(saved, site.token);
    site.route = "/v1/platform/im/threads/" + thread.thread_id + "/messages";
    await site.api(site.route, site.token, {
      body:"local", attachments:[{kind:"file", title:"local.bin", upload_id:site.file}],
    }, 201);
  }

  const card = await us.call({kind:"publish", alias:"restore", summary:""});
  const invitation = await cn.call({kind:"invite", peerId:card.globalId, title:"drill", requestId:"invite"});
  const projectId = invitation.projects[0].id;
  await eventually(() => us.call(), r => r.projects.length === 1);
  await us.call({kind:"join", projectId});
  await eventually(() => cn.call(), r => r.projects[0].state === "active");
  const send = (site, text) => site.call({kind:"message", projectId, text, requestId:text});
  const confirm = async texts => {
    for (const site of sites) {
      const {projects:[room]} = await eventually(() => site.call(), r =>
        r.projects[0].messages.length >= texts.length &&
        r.projects[0].messages.every(m => m.status === "delivered"));
      assert.deepEqual(room.messages.map(m => m.text), texts);
    }
  };
  await send(cn, "first");
  await confirm(["first"]);
  await send(us, "second");
  await confirm(["first","second"]);

  // No further writers. Verify both complete snapshots before stopping the old processes.
  const before = await backup("before");
  const initial = await verify(before);
  for (const [index, dir] of before.entries()) {
    const site = sites[index];
    const broken = join(root, "incomplete-" + site.region);
    mkdirSync(broken);
    for (const name of ["botcamp.sqlite", "backup-manifest.json"]) {
      copyFileSync(join(dir, name), join(broken, name));
    }
    await assert.rejects(site.local(["--verify-backup-dir", broken]), e =>
      e.code === 1 && e.stderr.includes("botcamp_backup_verify_failed") && /blob/i.test(e.stderr));
    const db = new DatabaseSync(join(dir, "botcamp.sqlite"), {readOnly:true});
    try {
      const rows = db.prepare("SELECT sha256 FROM platform_uploads").all();
      assert.deepEqual(rows.map(r => r.sha256), [digest(site.bytes)]);
    } finally { db.close(); }
  }

  const started = performance.now();
  await Promise.all(sites.map(site => site.stop()));
  sites.forEach((site, i) => site.restore(before[i]));
  await start();
  for (const site of sites) {
    const account = await site.session("restore" + site.region, true);
    assert.equal(account.actor.actor_id, site.owner);
    assert.equal(account.homeRegion, site.region);
    site.token = account.session_token;
    const {messages} = await site.api(site.route, site.token);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].sender.actor_id, site.owner);
    assert.equal(messages[0].attachments[0].upload_id, site.file);
    const file = await globalThis.fetch(site.origin() + "/v1/platform/uploads/" + site.file + "/raw", {
      headers:{authorization:"Bearer " + site.token}, redirect:"error",
    });
    assert.equal(file.status, 200);
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.equal(bytes.length, 65536);
    assert.equal(digest(bytes), digest(site.bytes));
  }
  await confirm(["first","second"]);
  const readMs = Math.round(performance.now() - started);
  await send(cn, "first");
  const afterReplay = await verify(await backup("restored"), before);
  assert.deepEqual(afterReplay, {...initial, baseline_checked:true});
  await send(us, "return");
  await confirm(["first","second","return"]);
  const final = await verify(await backup("final"));
  assert.equal(final.cn_to_us, initial.cn_to_us);
  assert.equal(final.us_to_cn, initial.us_to_cn + 1);
  t.diagnostic(JSON.stringify({readMs, verifiedMs:Math.round(performance.now() - started), initial, afterReplay, final,
    sites:sites.map((s,i) => ({site:s.region, sha256:digest(s.bytes),
      createdAt:JSON.parse(readFileSync(join(before[i], "backup-manifest.json"), "utf8")).created_at}))}));
});
