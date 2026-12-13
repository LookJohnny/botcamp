// Synthetic clients only. No endpoint, identity or credential can be supplied.
import assert from "node:assert/strict";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isolatedPair, eventually } from "../../deploy/aws/isolated-pair.mjs";

const {values} = parseArgs({options: Object.fromEntries(
  ["environment","site","tier","concurrency","seconds","max-errors","max-age-ms","outage-ms"]
    .map(name => [name, {type:"string"}]))});
assert.equal(values.environment, "isolated", "Only --environment isolated is supported");
const tier = values.tier ?? "smoke";
const site = values.site ?? "both";
assert.ok(["smoke","100","1000"].includes(tier) && ["cn","us","both"].includes(site));
function bounded(name, fallback, min, max) {
  const n = Number(values[name] ?? fallback);
  assert.ok(Number.isSafeInteger(n) && n >= min && n <= max, name);
  return n;
}
const concurrency = bounded("concurrency", {smoke:2,100:20,1000:200}[tier],1,200);
const seconds = bounded("seconds", tier === "smoke" ? 3 : 1800,1,3600);
const maxErrors = bounded("max-errors",1,1,100);
const maxAge = bounded("max-age-ms",30000,100,120000);
const outage = bounded("outage-ms",1200,0,30000);
const path = "/v1/platform/region";
const report = {tier, site, concurrency, seconds, outage, maxErrors, maxAge, synthetic:true, sites:{}, ok:false};
const cleanup = [];
const quantile = (values, p) => values.sort((a,b)=>a-b)[Math.ceil(values.length*p)-1] ?? null;
let errors = 0;
try {
  const {cn,us,start,sites} = await isolatedPair({after:fn=>cleanup.unshift(fn)});
  await start();
  for (const s of sites) {
    s.token = (await s.session("load"+s.region)).session_token;
    s.db = new DatabaseSync(s.env.BOTCAMP_PLATFORM_DB_PATH,{readOnly:true,timeout:2000});
    cleanup.unshift(()=>s.db.close());
    s.stats = report.sites[s.region] = {requests:0,errors:0,peakQueue:0,oldestMs:0,submitted:0,repeats:0};
    s.times = {message:[],sync:[],repeat:[]};
    cleanup.unshift(()=>{
      s.stats.latency = Object.fromEntries(Object.entries(s.times).map(([kind,t])=>[kind,{
        successes:t.length,p50Ms:quantile(t,.5),p95Ms:quantile(t,.95),p99Ms:quantile(t,.99),
      }]));
    });
    s.peer = s === cn ? us : cn;
    s.call = body=>s.api(path,s.token,{...body,consentTo:s.peer.region});
  }
  const peer = await us.call({kind:"publish",alias:"synthetic",summary:""});
  const {projects:[{id:projectId}]} = await cn.call({kind:"invite",requestId:"load",peerId:peer.globalId,title:"load"});
  await eventually(()=>us.api(path,us.token),home=>home.projects.length===1);
  await us.call({kind:"join",projectId});
  await eventually(()=>cn.api(path,cn.token),home=>home.projects[0].state==="active");
  const targets = sites.filter(s=>site==="both" || site===s.region);
  const expected = new Set();
  function sample(s) {
    const row = s.db.prepare("SELECT count(*) n,min(enqueued_at) oldest FROM region_outbox WHERE done=0").get();
    s.stats.peakQueue = Math.max(s.stats.peakQueue,row.n);
    s.stats.oldestMs = Math.max(s.stats.oldestMs,row.n ? Date.now()-row.oldest : 0);
    if (s.stats.oldestMs > maxAge) throw Error("backlog age exceeded");
    return row.n;
  }
  async function measure(s, kind, run) {
    const begin = Date.now();
    s.stats.requests++;
    try {
      await run();
      s.times[kind].push(Date.now()-begin);
      return true;
    } catch {
      s.stats.errors++;
      errors++;
      return false;
    }
  }
  async function send(s, text, repeat) {
    const post = ()=>s.call({kind:"message",projectId,text,requestId:text});
    if (await measure(s,"message",post)) {
      expected.add(text);
      s.stats.submitted++;
      if (repeat && await measure(s,"repeat",post)) s.stats.repeats++;
    }
    sample(s);
  }
  // Pace each logical client at one operation per second, stagger starts.
  const begin = Date.now();
  let halted = false;
  const clients = await Promise.allSettled(Array.from({length:concurrency}, async (_,i)=>{
    try {
      for (let round=0;round<seconds;round++) {
        const when = begin + round*1000 + Math.floor(1000*i/concurrency);
        await wait(Math.max(0,when-Date.now()));
        if (halted || errors>=maxErrors || Date.now()>=begin+seconds*1000) break;
        const s = targets[(i+round)%targets.length];
        if (round%3===1) await measure(s,"sync",()=>s.api(path+"/sync",s.token));
        else await send(s, s.region+"-"+i+"-"+round, round%10===0);
      }
    } catch (err) { halted=true; throw err; }
  }));
  const failed = clients.find(c=>c.status==="rejected");
  if (failed) throw failed.reason;
  report.elapsedMs = Date.now()-begin;
  assert.ok(errors<maxErrors,"request error limit exceeded");
  assert.ok(targets.every(s=>s.stats.submitted>0),"empty target");
  async function drain() {
    const started = Date.now();
    while(sites.map(sample).some(Boolean)) {
      assert.ok(Date.now()-started<=maxAge,"drain timeout");
      await wait(100);
    }
  }
  await drain();
  if (outage) {
    const s = targets[0];
    await s.peer.stop();
    await send(s,"outage",true);
    await wait(outage);
    assert.ok(sample(s)>0,"expected pending message during outage");
    const restart = Date.now();
    await s.peer.start(s);
    await drain();
    report.recoveryMs = Date.now()-restart;
  }
  for (const s of sites) {
    const messages = s.db.prepare("SELECT body FROM region_messages WHERE project=?").all(projectId);
    const actual = new Set(messages.map(m=>m.body));
    s.stats.duplicates = messages.length-actual.size;
    s.stats.missing = [...expected].filter(id=>!actual.has(id)).length;
    s.stats.retries = s.db.prepare("SELECT sum(attempts) n FROM region_outbox").get().n;
    s.stats.rejected = s.db.prepare("SELECT count(*) n FROM region_outbox WHERE state='rejected'").get().n;
    assert.equal(s.stats.rejected,0);
    assert.equal(s.stats.duplicates,0);
    assert.deepEqual(actual,expected);
  }
  assert.equal(errors,0);
  report.ok = true;
} catch (error) {
  report.failure = error.code ?? error.message;
  process.exitCode=1;
} finally {
  for (const fn of cleanup) await fn();
  process.stdout.write(JSON.stringify(report)+"\n");
}
