import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import { isolatedPair, eventually } from "./isolated-pair.mjs";

test("two HTTPS gateways, signed outage/recovery, cursor authorization and paired restore", {timeout: 90000}, async t => {
  const {cn,us,sites,start,root}=await isolatedPair(t);
  const run=promisify(execFile);
  const reconcile=fileURLToPath(new URL("./reconcile.py", import.meta.url));
  const probe=site=>site.local(["region-probe","--checkpoint"]);
  const path="/v1/platform/region";
  const sync=path+"/sync";
  await start();
  for (const node of sites) {
    assert.equal((await node.api("/v1/regions/info")).region,node.region);
    assert.equal((await probe(node)).checkpoint,null);
  }
  const projection={id:"1".repeat(64),proof:"a".repeat(64),at:Math.floor(Date.now()/1000),matched:null};
  writeFileSync(us.env.BOTCAMP_REGION_CHECKPOINT_FILE,JSON.stringify(projection));
  assert.deepEqual((await probe(cn)).checkpoint,projection);
  assert.equal((await cn.local(["region-probe"])).checkpoint,null);
  writeFileSync(us.env.BOTCAMP_REGION_CHECKPOINT_FILE,JSON.stringify({...projection,key:"never-export"}));
  assert.equal((await probe(cn)).checkpoint,null);

  const a=(await cn.session("origin")).session_token;
  const b=(await us.session("remote")).session_token;
  const outsider=(await cn.session("outsider")).session_token;
  const [ownFeed,peerFeed,outsiderFeed] = await Promise.all([cn.subscribe(a),us.subscribe(b),cn.subscribe(outsider)]);
  const card=await us.api(path,b,{kind:"publish",alias:"remote",summary:"test",consentTo:"cn"});
  const invitation=await cn.api(path,a,{kind:"invite",peerId:card.globalId,requestId:"i",title:"drill",consentTo:"us"});
  const projectId=invitation.projects[0].id;
  await eventually(()=>us.api(path,b),home=>home.projects.length===1);
  await us.api(path,b,{kind:"join",projectId,consentTo:"cn"});
  await eventually(()=>cn.api(path,a),home=>home.projects[0].state==="active");
  for (const feed of [ownFeed, peerFeed]) {
    const hints = await eventually(feed.events, events=>events.length>0);
    for (const hint of hints) {
      assert.deepEqual(hint.payload,{});
      assert.equal(hint.actor_handle,null);
    }
    feed.close();
  }
  assert.deepEqual(outsiderFeed.events(),[]);
  outsiderFeed.close();
  const get=async (action,body,token)=>cn.local(["collab","region",action,"--api-url",cn.url,
    "--json",JSON.stringify(body)],token);
  const first=await cn.api(sync,a);
  assert.equal(first.mode,"snapshot");
  assert.equal((await get("sync",{cursor:first.cursor},a)).data.mode,"unchanged");
  await cn.api(path+"/messages?projectId="+projectId,outsider,null,403);
  await assert.rejects(get("messages",{projectId},outsider),error=>JSON.parse(error.stdout).error.http_status===403);

  await us.stop();
  assert.equal(us.origin(),undefined,"Shutdown output must not restore the previous gateway origin");
  let offlineStatus;
  us.server.once("request",(_req,res)=>res.once("finish",()=>{offlineStatus=res.statusCode;}));
  await assert.rejects(probe(cn),error=>error.stderr.includes("botcamp_peer_unconfirmed"));
  assert.equal(offlineStatus,503,"The HTTPS proxy must explicitly signal an unavailable gateway");
  const send=(node,token,text)=>node.api(path,token,{kind:"message",consentTo:node===cn?"us":"cn",
    projectId,text,requestId:text});
  for (const text of ["once","twice","twice"]) await send(cn,a,text);
  const pending=await cn.api(sync+"?cursor="+first.cursor,a);
  assert.equal(pending.mode,"delta");
  assert.equal(pending.projects[0].messages.length,2);
  assert.equal(pending.projects[0].messages[0].status,"pending");
  await us.start(cn);
  assert.equal((await probe(cn)).peer,"us");
  await eventually(()=>cn.api(path,a),r=>r.projects[0].messages.every(m=>m.status==="delivered"));
  const page=(await get("messages",{projectId,limit:1},a)).data;
  assert.equal(page.messages[0].text,"twice");
  assert.equal((await get("messages",{projectId,before:page.before},a)).data.messages[0].text,"once");
  const verify=async (dirs,baseline=[])=>{
    const files=[...dirs,...baseline].map(dir=>dir+".json");
    const result=await run("python3",["-I",reconcile,"verify",...files],{env:{PATH:process.env.PATH},cwd:root});
    assert.equal(JSON.parse(result.stdout).event,"botcamp_receipts_matched");
  };
  const initial=await Promise.all(sites.map(s=>s.snapshot("before")));
  await verify(initial);
  await Promise.all(sites.map(s=>s.stop()));
  sites.forEach((s,i)=>s.restore(initial[i]));
  await start();
  await verify(await Promise.all(sites.map(s=>s.snapshot("after"))),initial);
  const a2=(await cn.session("origin",true)).session_token;
  const b2=(await us.session("remote",true)).session_token;
  assert.equal((await cn.api(sync+"?cursor="+pending.cursor,a2)).mode,"snapshot");
  assert.deepEqual((await us.api(path,b2)).projects[0].messages.map(m=>m.text),["once","twice"]);
  await send(us,b2,"after-restore");
  await eventually(()=>cn.api(path,a2),r=>r.projects[0].messages.some(m=>m.text==="after-restore"));
  await cn.api("/v1/platform/auth/logout",a2,{});
  await assert.rejects(get("sync",{cursor:first.cursor},a2),error=>JSON.parse(error.stdout).error.http_status===401);
  await cn.api(sync,a2,null,401);
  t.diagnostic("Verified direction-bound probes, replay, scoped SSE, CLI and HTTP permissions, both receipt sets and return traffic.");
});
