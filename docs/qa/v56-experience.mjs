// Only newly created loopback sites. No address, credential or user parameters.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { log } from "node:console";
import { once } from "node:events";
import { join } from "node:path";
import { isolatedPair } from "../../deploy/aws/isolated-pair.mjs";

const cleanup = [];
try {
  const {sites,start,root} = await isolatedPair({after:f=>cleanup.push(f)});
  await start();
  const users = [];
  for (const site of sites) {
    const handle = "experience_"+site.region;
    const {session_token:token} = await site.session(handle);
    users.push({url:site.origin(),handle,token});
  }
  const child = spawn("python3",["-B",join(import.meta.dirname,"v56-experience.py")],{
    cwd:root, stdio:["pipe","inherit","inherit"], timeout:90000,
  });
  const done = once(child, "exit");
  child.stdin.end(JSON.stringify(users));
  assert.equal((await done)[0],0);
  for (const [index,site] of sites.entries()) {
    const {projects} = await site.api("/v1/platform/region",users[index].token);
    assert.equal(projects.length,1);
    assert.equal(projects[0].work,null);
    assert.equal(projects[0].messages.length,1);
    assert.equal(projects[0].messages[0].status,"delivered");
    assert.equal(projects[0].messages[0].text,"断网期间的新消息");
  }
  log("PASS E5 one delivered message per site, no draft sent, no work started");
} finally {
  for (const close of cleanup) await close();
}
