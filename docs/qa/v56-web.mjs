// Two synthetic users, actual HTTP job claims, synthetic text generation only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { LocalBotJobWorker } from "../../apps/runner/dist/bot-job-worker.js";
import { isolatedPair } from "../../deploy/aws/isolated-pair.mjs";

const cleanup = [];
try {
  const {sites,start,root} = await isolatedPair({after:f=>cleanup.push(f)});
  await start();
  const users = [];
  const workers = [];
  for (const site of sites) {
    const handle = "browser"+site.region;
    const {session_token:token} = await site.session(handle);
    const url = site.origin();
    await site.api("/v1/platform/bots",token,{display_name:"Writer",bot_engine:"local_oar",
      oar_runtime_family:"codex",system_prompt:"synthetic"},201);
    const {short_code} = await site.api("/v1/platform/runner/pair-intents",token,{device_label:"test"},201);
    const device = await site.api("/v1/runner/pair-exchange",null,{short_code});
    const worker = new LocalBotJobWorker({
      apiUrl:url,deviceCredential:device.credential_token,env:{},defaultSourceProjectDir:root,
      v55TextSettings:{localPort:"9911",localModel:"fixture"},
      fetchImpl:async (input,init)=>{
        if (String(input)==="http://127.0.0.1:9911/v1/chat/completions") {
          return globalThis.Response.json({choices:[{finish_reason:"stop",message:{
            role:"assistant",content:site.region==="cn"?"甲方测试正文":"乙方测试正文",
          }}]});
        }
        assert.ok(String(input).startsWith(url+"/v1/runner/"));
        return globalThis.fetch(input,init);
      },
    });
    users.push({url,token,handle});
    workers.push(worker);
  }
  const child = spawn("python3",["-B",join(import.meta.dirname,"v56-web.py")],
    {stdio:["pipe","inherit","inherit"],timeout:120000});
  child.stdin.end(JSON.stringify(users));
  const done = once(child,"exit");
  try {
    while (child.exitCode===null && !child.signalCode) {
      for (const worker of workers) await worker.pollOnce();
      await wait(350);
    }
    assert.equal((await done)[0],0);
  } finally {
    if (child.exitCode===null) child.kill();
  }
} finally {
  for (const fn of cleanup) await fn();
}
