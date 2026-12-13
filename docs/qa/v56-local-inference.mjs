// Isolated Q1 acceptance. Only the two synthetic identities may authorize jobs.
// Real drafts stop at their respective private previews. Keep raw results in out/.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { LocalBotJobWorker } from "../../apps/runner/dist/bot-job-worker.js";
import { localTextRequest } from "../../apps/runner/dist/v55-text.js";
import { regionDraftPrompt } from "../../services/api/dist/a2a/region-work.js";
import { isolatedPair, eventually } from "../../deploy/aws/isolated-pair.mjs";
import goals from "./v56-model-goals.json" with {type:"json"};

const [, , port, gguf, expectedHash, rounds = "3"] = process.argv;
if (process.argv.length > 6 || !/^[1-9]\d{0,4}$/.test(port) || +port > 65535 ||
    !gguf || !/^[a-f0-9]{64}$/.test(expectedHash) || !/^[13]$/.test(rounds)) {
  throw Error("Usage: node docs/qa/v56-local-inference.mjs PORT GGUF_PATH VERIFIED_SHA256 [1|3]");
}

const sha = data => createHash("sha256").update(data).digest("hex");
const modelHash = createHash("sha256");
for await (const chunk of createReadStream(gguf)) modelHash.update(chunk);
assert.equal(modelHash.digest("hex"), expectedHash);
const base = "http://127.0.0.1:" + port;
const props = await globalThis.fetch(base + "/props", {
  redirect:"error", signal:globalThis.AbortSignal.timeout(5000),
});
assert.ok(props.ok);
const info = await props.json();
assert.equal(realpathSync(info.model_path), realpathSync(gguf));
const model = info.model_alias;
assert.ok(typeof model === "string" && model.trim());
const {seed, temperature} = info.default_generation_settings.params;
assert.equal(temperature, 0);
assert.equal(seed, 55);

process.umask(0o077);
mkdirSync("out/qa", {recursive:true});
const dir = mkdtempSync("out/qa/q1-live-");
const save = (file, text) => writeFileSync(join(dir, file), text, {flag:"wx"});
save("run.json", JSON.stringify({model, sha256:expectedHash, seed, temperature,
  server:info.build_info, rounds:+rounds, templateSha256:sha(info.chat_template)}, null, 2));
process.stdout.write(dir + "\n");

const cleanup = [];
try {
  const {cn, us, start, root, sites} = await isolatedPair({after:fn => cleanup.push(fn)});
  await start();
  let pending, heartbeatError;
  let heartbeats = 0;
  const holdFirst = process.env.BOTCAMP_QA_HOLD_FIRST === "1";
  for (const site of sites) {
    const {session_token:token} = await site.session("model" + site.region);
    site.home = body => site.api("/v1/platform/region", token, body &&
      {...body, consentTo:site === cn ? "us" : "cn"});
    site.view = async () => (await site.home()).projects[0]?.work;
    await site.api("/v1/platform/bots", token, {display_name:"Writer", bot_engine:"local_oar",
      oar_runtime_family:"codex", system_prompt:"synthetic"}, 201);
    const {short_code} = await site.api("/v1/platform/runner/pair-intents", token, {device_label:"test"}, 201);
    const device = await site.api("/v1/runner/pair-exchange", null, {short_code});
    const {bots, devices} = await site.home();
    site.target = {botId:bots[0].actor_id, deviceId:devices[0].device_id};
    site.worker = new LocalBotJobWorker({
      apiUrl:site.origin(), deviceCredential:device.credential_token, env:{}, defaultSourceProjectDir:root,
      v55TextSettings:{localModel:model, localPort:port},
      fetchImpl:async (input, init) => {
        if (String(input) === base + "/v1/chat/completions") {
          assert.equal(pending.region, site.region);
          assert.equal(pending.calls++, 0);
          const expected = localTextRequest(model, regionDraftPrompt(pending.goal, site === cn));
          assert.deepEqual(JSON.parse(init.body), expected);
          save(pending.name + ".request.json", init.body);
          const response = await globalThis.fetch(input, init);
          assert.ok(response.ok);
          const raw = await response.clone().text();
          save(pending.name + ".response.json", raw);
          pending.output = JSON.parse(raw).choices[0].message.content.trim();
          pending.requestSha256 = sha(init.body);
          if (pending.holdMs) await wait(pending.holdMs, undefined, {signal:init.signal});
          return response;
        }
        assert.ok(String(input).startsWith(site.origin() + "/v1/runner/"));
        return globalThis.fetch(input, init);
      },
    });
    // Match the CLI cadence and renew only this synthetic Runner's active leases.
    site.renewed = 0;
    const heartbeat = async () => {
      const response = await globalThis.fetch(site.origin() + "/v1/runner/heartbeat", {
        method:"POST", redirect:"error", signal:globalThis.AbortSignal.timeout(10_000),
        headers:{"content-type":"application/json", "x-device-credential":device.credential_token},
        body:JSON.stringify({paused_locally:false, v55_text_only:true, active_workspace_roots:[],
          runtime_inspections:[], active_jobs:site.worker.getActiveJobLeases()}),
      });
      assert.equal(response.status, 200, site.region + " heartbeat");
      const ack = await response.json();
      assert.ok(ack.ok && !ack.paused && ack.device_id === site.target.deviceId);
      assert.ok(Number.isSafeInteger(ack.renewed_job_leases));
      site.renewed += ack.renewed_job_leases;
      heartbeats++;
    };
    await heartbeat();
    let inFlight;
    const timer = globalThis.setInterval(() => {
      if (inFlight || heartbeatError) return;
      inFlight = heartbeat().catch(error => { heartbeatError ??= error; })
        .finally(() => { inFlight = undefined; });
    }, 10_000);
    site.stopHeartbeat = async () => {
      globalThis.clearInterval(timer);
      await inFlight;
    };
    cleanup.unshift(site.stopHeartbeat);
    const db = new DatabaseSync(site.env.BOTCAMP_PLATFORM_DB_PATH, {readOnly:true});
    cleanup.unshift(() => db.close());
    site.count = () => db.prepare("SELECT count(*) n FROM v55_execution_jobs").get().n;
    site.shares = () => db.prepare("SELECT count(*) n FROM region_dispatch WHERE action IN ('share','approve')").get().n;
  }
  const card = await us.home({kind:"publish", alias:"writer", summary:""});
  const invite = await cn.home({kind:"invite", title:"QA", peerId:card.globalId, requestId:"pair"});
  const projectId = invite.projects[0].id;
  await eventually(() => us.home(), h => h.projects.length === 1);
  await us.home({kind:"join", projectId});
  await eventually(() => cn.home(), h => h.projects[0].state === "active");
  let round = 0;
  for (let trial = 1; trial <= +rounds; trial++) {
    for (const [id, goal] of Object.entries(goals)) {
      await cn.home({kind:"propose", projectId, goal, round});
      round++;
      await eventually(us.view, w => w?.round === round);
      await cn.home({kind:"grant", projectId, round, ...cn.target});
      await eventually(us.view, w => w.peerGranted);
      for (const site of sites) assert.equal(site.count(), round - 1);
      await us.home({kind:"grant", projectId, round, ...us.target});
      for (const site of sites) {
        await eventually(site.view, w => w.phase === "running");
        assert.equal(site.count(), round);
        const role = site === cn ? "host" : "guest";
        const name = [trial, id, role].join("-");
        if (heartbeatError) throw heartbeatError;
        const holdMs = holdFirst && round === 1 && site === cn ? 46_000 : 0;
        const before = site.renewed;
        pending = {name, region:site.region, goal, calls:0, holdMs};
        const begin = performance.now();
        const receipt = await site.worker.pollOnce();
        const elapsedMs = Math.round(performance.now() - begin);
        if (heartbeatError) throw heartbeatError;
        const renewed = site.renewed - before;
        if (holdMs) assert.ok(elapsedMs > 45_000 && renewed > 0, "Missing long-run lease renewal");
        assert.equal(receipt.status, "completed", name);
        const work = await eventually(site.view, w => w.phase === "preview");
        assert.equal(pending.calls, 1);
        assert.ok(work.draft.text === pending.output && work.draft.hash === sha(pending.output));
        assert.ok(!work.myShared && !work.peerShared && !work.artifact);
        const record = {trial, id, role, region:site.region, elapsedMs, holdMs, renewed,
          requestSha256:pending.requestSha256, draftSha256:work.draft.hash, phase:work.phase};
        appendFileSync(join(dir, "receipts.jsonl"), JSON.stringify(record) + "\n");
        process.stdout.write(name + " " + elapsedMs + "ms preview\n");
      }
      await cn.home({kind:"stop", projectId, round});
      for (const site of sites) {
        const work = await eventually(site.view, w => w.phase === "stopped");
        assert.equal(work.draft, null);
        assert.equal(site.count(), round);
        assert.equal(site.shares(), 0);
      }
    }
  }
  await Promise.all(sites.map(site => site.stopHeartbeat()));
  if (heartbeatError) throw heartbeatError;
  save("complete.json", JSON.stringify({privateDrafts:round*2, shares:0, approvals:0,
    heartbeats, renewed:cn.renewed + us.renewed, semanticReview:"required"}));
} finally {
  for (const fn of cleanup) await fn();
}
