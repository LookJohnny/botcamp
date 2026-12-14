// Synthetic clients only. No command-line endpoint, identity or credential.
// PostgreSQL uses the loopback-only test sandbox and fresh isolated schemas.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {monitorEventLoopDelay, performance} from "node:perf_hooks";
import process from "node:process";
import {DatabaseSync} from "node:sqlite";
import {clearInterval, setInterval} from "node:timers";
import {setTimeout as wait} from "node:timers/promises";
import {parseArgs} from "node:util";
import {isolatedPair, eventually} from "../../deploy/aws/isolated-pair.mjs";

const {values} = parseArgs({options: {
  ...Object.fromEntries(["environment","site","tier","concurrency","seconds","max-errors","max-age-ms",
    "outage-ms","outage-messages","pattern","hot-percent"].map(name=>[name,{type:"string"}])),
  sse:{type:"boolean"}, postgres:{type:"boolean"},
}});
assert.equal(values.environment,"isolated","Only --environment isolated is supported");
const tier = values.tier ?? "smoke";
const site = values.site ?? "both";
const pattern = values.pattern ?? "shared";
assert.ok(["smoke","100","1000"].includes(tier) && ["cn","us","both"].includes(site));
assert.ok(["shared","independent","mixed"].includes(pattern));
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
const outageMessages = bounded("outage-messages",1,1,200);
const sse = values.sse ?? false;
assert.ok(outage || (!sse && !values["outage-messages"]), "recovery options require an outage");
const origins = site==="both" ? 2 : 1;
assert.ok(pattern==="shared" || concurrency%origins===0,"Use equal client counts per site");
assert.ok(pattern==="mixed" || !values["hot-percent"],"hot-percent requires mixed");
const slots = pattern==="shared" ? 1 : concurrency/origins;
const hotSlots = pattern==="mixed" ? Math.round(slots*bounded("hot-percent",20,1,99)/100) : 0;
assert.ok(pattern!=="mixed" || (hotSlots>=2 && hotSlots<slots),"Need at least two hot and one independent session per site");
const projects = slots-Math.max(0,hotSlots-1);
const path = "/v1/platform/region";
const report = {tier, site, concurrency, seconds, outage, outageMessages:outage?outageMessages:0,
  pattern, projects, hotSlots, sse, maxErrors, maxAge, synthetic:true, sites:{}, ok:false};
const cleanup = [];
const rounded = n=>Math.round(n*100)/100;
function latency(times) {
  times.sort((a,b)=>a-b);
  const at = p=>times[Math.ceil(times.length*p)-1] ?? null;
  return {successes:times.length,p50Ms:at(.5),p95Ms:at(.95),p99Ms:at(.99),maxMs:at(1)};
}
const summary = series=>Object.fromEntries(Object.entries(series).map(([kind,t])=>[kind,latency(t)]));
function cpu() {
  try {
    const raw = readFileSync("/sys/fs/cgroup/cpu.stat","utf8");
    const entries = Object.fromEntries(raw.trim().split("\n").map(line=>line.split(/\s+/)));
    const values = [entries.usage_usec, entries.nr_periods, entries.nr_throttled, entries.throttled_usec].map(Number);
    return values.every(Number.isFinite) ? values : null;
  } catch { return null; }
}
function cpuChange(first,last) {
  if (!first || !last) return null;
  const [use,periods,throttled,delay] = last.map((n,i)=>n-first[i]);
  return {usageMs:rounded(use/1000), periods, throttled, throttledMs:rounded(delay/1000)};
}

// Create only authorized local fixture accounts. Every project is still bilateral.
// Do not exceed the gateway's 40 registrations per 10 s even with a fast host.
async function prepare({cn,us,sites}) {
  for (let i=0;i<slots;i++) {
    const login = i>0 && i<hotSlots;
    const owner = login ? 0 : i;
    const start = performance.now();
    await Promise.all(sites.map(async s=>{
      const token = (await s.session("load"+s.region+owner,login)).session_token;
      assert.ok(token && !s.clients.some(c=>c.token===token),"each session must be distinct");
      s.clients.push({token,hot:pattern==="shared" || i<hotSlots,projectId:s.clients[owner]?.projectId,
        call:body=>s.api(path,token,{...body,consentTo:s.peer.region})});
    }));
    if (!login) {
      const peer = await us.clients[i].call({kind:"publish",alias:"synthetic",summary:""});
      const {projects:[{id}]} = await cn.clients[i].call({kind:"invite",requestId:"load",peerId:peer.globalId,title:"load"});
      cn.clients[i].projectId = us.clients[i].projectId = id;
      if (projects>32) await wait(Math.max(0,265-(performance.now()-start)));
    }
  }
  const count = (s,state)=>s.db.prepare("SELECT count(*) n FROM region_projects WHERE state=?").get(state).n;
  await eventually(()=>count(us,"invited"), n=>n===projects);
  for (const [i,c] of us.clients.entries()) {
    if (i===0 || i>=hotSlots) await c.call({kind:"join",projectId:c.projectId});
  }
  await eventually(()=>count(cn,"active"), n=>n===projects);
  for (const s of sites) assert.equal(count(s,"active"),projects);
}

async function attachPostgres({root,sites}) {
  const {postgresSandbox} = await import("./postgres-sandbox.mjs");
  const {openPostgres,pgNative} = await import("../../services/api/dist/storage/postgres.js");
  report.storage = "postgres";
  const schemas = new Set();
  for (const site of sites) {
    const sandbox = postgresSandbox(join(root,site.region));
    // Stop the pair before dropping either schema, including on partial startup.
    cleanup.push(()=>sandbox.close());
    const {url,schema,blobDirectory} = sandbox.options;
    assert.ok(!schemas.has(schema),"Expected separate regional schemas");
    schemas.add(schema);
    site.db = openPostgres({url,schema,createSchema:false,bootstrap:false});
    cleanup.unshift(()=>site.db.close());
    pgNative(site.db,"SET default_transaction_read_only=on");
    const status = pgNative(site.db,`SELECT current_schema() AS active,
      current_setting('transaction_read_only') AS reading,
      NOT (rolsuper OR rolbypassrls) AS restricted FROM pg_roles WHERE rolname=current_user`).rows[0];
    assert.ok(status?.active===schema && status.reading==="on","Expected an isolated read-only observer");
    assert.ok(status.restricted,"Use a restricted test role without SUPERUSER or BYPASSRLS");
    Object.assign(site.env,{
      BOTCAMP_STORAGE_DRIVER:"postgres",BOTCAMP_POSTGRES_URL:url,
      BOTCAMP_POSTGRES_SCHEMA:schema,BOTCAMP_PG_BLOB_DIR:blobDirectory,
    });
    site.verifyStorage = sandbox.verify;
  }
}

let errors = 0;
try {
  const pair = await isolatedPair({after:fn=>cleanup.unshift(fn)});
  const {cn,us,start,sites} = pair;
  if (values.postgres) await attachPostgres(pair);
  await start();
  const targets = sites.filter(s=>site==="both" || site===s.region);
  const expected = new Map();
  for (const s of sites) {
    if (!values.postgres) {
      s.db = new DatabaseSync(s.env.BOTCAMP_PLATFORM_DB_PATH,{readOnly:true,timeout:2000});
      cleanup.unshift(()=>s.db.close());
    }
    s.pending = s.db.prepare("SELECT count(*) n,min(enqueued_at) oldest FROM region_outbox WHERE done=0");
    // The sender timestamp is preserved on the peer. Observe committed inserts
    // incrementally with a read-only cursor, never changing either database.
    s.received = s.db.prepare("SELECT rowid,sent,outbound FROM region_messages WHERE rowid>? ORDER BY rowid");
    s.rowid = 0;
    s.clients = [];
    s.stats = report.sites[s.region] = {requests:0,errors:0,peakQueue:0,oldestMs:0,submitted:0,repeats:0,
      accounts:projects,sessions:slots,activeSessions:targets.includes(s)?slots:0};
    s.times = {message:[],sync:[],repeat:[]};
    s.delivery = [];
    s.peer = s === cn ? us : cn;
    cleanup.unshift(()=>{s.stats.latency=summary(s.times);});
  }
  await prepare(pair);
  if (values.postgres) for (const s of sites) s.verifyStorage();
  // Recovery diagnostics contain counts and timings only. No envelope, user
  // or project IDs are collected. Keep steady-state polling unchanged.
  let outageStart, nextSampleAt = 0;
  function sample(s) {
    const row = s.pending.get();
    s.stats.peakQueue = Math.max(s.stats.peakQueue,row.n);
    s.stats.oldestMs = Math.max(s.stats.oldestMs,row.n ? Date.now()-row.oldest : 0);
    if (outageStart !== undefined && s===targets[0] &&
        (performance.now()>=nextSampleAt || s.stats.oldestMs>maxAge || !row.n)) {
      const head = s.db.prepare("SELECT attempts,retry_after FROM region_outbox WHERE done=0 ORDER BY seq LIMIT 1").get();
      const peerRows = s.peer.db.prepare("SELECT count(*) n FROM region_messages").get().n;
      report.recovery.samples.push({
        elapsedMs:rounded(performance.now()-outageStart), pending:row.n, peerRows,
        ageMs:row.n ? Date.now()-row.oldest : 0, headRetries:head?.attempts ?? 0,
        headDelayMs:head?.retry_after ? head.retry_after-Date.now() : 0,
      });
      nextSampleAt=performance.now()+1000;
    }
    if (s.stats.oldestMs > maxAge) throw Error("backlog age exceeded");
    return row.n;
  }
  function observeDelivery() {
    for (const s of sites) {
      const rows = s.received.all(s.rowid);
      const now = Date.now();
      for (const row of rows) {
        s.rowid = row.rowid;
        if (row.outbound===null) s.peer.delivery.push(now-Date.parse(row.sent));
      }
    }
  }
  async function drain() {
    const started = performance.now();
    for (;;) {
      const sizes = sites.map(sample);
      observeDelivery();
      if (!sizes.some(Boolean)) break;
      assert.ok(performance.now()-started<=maxAge,"drain timeout");
      await wait(50);
    }
    return rounded(performance.now()-started);
  }
  await drain();
  const retries = s=>s.db.prepare("SELECT coalesce(sum(attempts),0) n FROM region_outbox").get().n;
  for (const s of sites) {
    s.initialRetries = retries(s);
    s.stats.peakQueue = s.stats.oldestMs = 0;
    s.proxy = {message:[],sync:[],incomingExchange:[]};
    s.lag = [];
    s.hot = 0;
  }

  // Distinguish late starts, TLS/client latency and time between the fixture's
  // HTTP request and response events. The latter still includes proxy overhead.
  const begin = performance.now();
  const initialCpu = cpu();
  let lastCpu = initialCpu;
  const loop = monitorEventLoopDelay({resolution:10});
  loop.enable();
  const windows = [];
  function currentWindow() {
    const second = Math.floor((performance.now()-begin)/1000);
    if (windows.at(-1)?.second!==second) windows.push({second, clientMaxMs:0, startLateMaxMs:0, proxyMaxMs:0, sampleGapMaxMs:0});
    return windows.at(-1);
  }
  for (const s of sites) {
    s.listener = (req,res)=>{
      const kind = req.url==="/v1/regions/exchange" ? "incomingExchange"
        : req.url===path ? "message" : req.url===path+"/sync" ? "sync" : null;
      if (!kind) return;
      const t = performance.now();
      res.once("finish",()=>{
        const dt = rounded(performance.now()-t);
        s.proxy[kind].push(dt);
        const w = currentWindow();
        w.proxyMaxMs = Math.max(w.proxyMaxMs,dt);
      });
    };
    s.server.prependListener("request",s.listener);
  }
  let halted = false, pollError;
  let lastSample = begin, maxGap = 0;
  function observe() {
    try {
      observeDelivery();
      sites.forEach(sample);
      const now = performance.now();
      const gap = rounded(now-lastSample);
      maxGap = Math.max(maxGap,gap);
      lastSample = now;
      const w = currentWindow();
      w.sampleGapMaxMs = Math.max(w.sampleGapMaxMs,gap);
      const previous = windows.at(-2);
      if (previous && !("cpu" in previous)) {
        const next = cpu();
        previous.cpu = cpuChange(lastCpu,next);
        lastCpu = next;
      }
    } catch (error) { halted=true; pollError=error; }
  }
  const timer = setInterval(observe,50);
  cleanup.unshift(()=>{clearInterval(timer); loop.disable();});
  let steady = true;
  async function measure(s, c, kind, run) {
    const start = performance.now();
    s.stats.requests++;
    if (c.hot) s.hot++;
    try {
      await run();
      const elapsed = rounded(performance.now()-start);
      s.times[kind].push(elapsed);
      if (steady) {
        const w = currentWindow();
        w.clientMaxMs = Math.max(w.clientMaxMs,elapsed);
      }
      return true;
    } catch (error) {
      // Record bounded transport and HTTP categories only, never response bodies.
      const code = error instanceof assert.AssertionError && Number.isInteger(error.actual) &&
        error.actual >= 100 && error.actual <= 599 ? 'HTTP_'+error.actual
        : error?.message === 'HTTPS timeout' ? 'TIMEOUT'
        : ['ECONNRESET','EPIPE','ECONNREFUSED','ETIMEDOUT'].includes(error?.code)
          ? error.code : error instanceof SyntaxError ? 'INVALID_JSON' : 'OTHER';
      const key = kind+'_'+code;
      const counts = s.stats.errorTypes ??= {};
      counts[key] = (counts[key] ?? 0)+1;
      s.stats.errors++;
      errors++;
      return false;
    }
  }
  async function send(s,c,text,repeat) {
    const post = ()=>c.call({kind:"message",projectId:c.projectId,text,requestId:text});
    if (await measure(s,c,"message",post)) {
      expected.set(text,{project:c.projectId,from:s.region});
      s.stats.submitted++;
      if (repeat && await measure(s,c,"repeat",post)) s.stats.repeats++;
    }
    sample(s);
  }

  // Preserve the original alternating schedule for shared mode. Other modes
  // pin one authenticated session to each logical client for the entire run.
  const clients = await Promise.allSettled(Array.from({length:concurrency},async (_,i)=>{
    try {
      for (let round=0;round<seconds;round++) {
        const when = begin + round*1000 + Math.floor(1000*i/concurrency);
        await wait(Math.max(0,when-performance.now()));
        if (halted || errors>=maxErrors || performance.now()>=begin+seconds*1000) break;
        const s = targets[(pattern==="shared"?i+round:i)%targets.length];
        const c = s.clients[pattern==="shared"?0:Math.floor(i/targets.length)];
        const lag = rounded(Math.max(0,performance.now()-when));
        s.lag.push(lag);
        const w = currentWindow();
        w.startLateMaxMs = Math.max(w.startLateMaxMs,lag);
        if (round%3===1) await measure(s,c,"sync",()=>s.api(path+"/sync",c.token));
        else await send(s,c,s.region+"-"+i+"-"+round,round%10===0);
      }
    } catch (err) { halted=true; throw err; }
  }));
  steady = false;
  report.elapsedMs = rounded(performance.now()-begin);
  clearInterval(timer);
  observe();
  loop.disable();
  const finalCpu = cpu();
  currentWindow().cpu = cpuChange(lastCpu,finalCpu);
  report.diagnostics = {
    cpu:cpuChange(initialCpu,finalCpu),
    clientLoopP99Ms:rounded(loop.percentile(99)/1e6),clientLoopMaxMs:rounded(loop.max/1e6),
    slowestWindows:windows.sort((a,b)=>b.clientMaxMs-a.clientMaxMs).slice(0,5),
    plannedOperations:seconds*concurrency, startedOperations:sites.reduce((n,s)=>n+s.lag.length,0),
  };
  for (const s of sites) {
    s.server.off("request",s.listener);
    s.stats.steady = {
      requests:s.stats.requests, errors:s.stats.errors, submitted:s.stats.submitted,repeats:s.stats.repeats,
      hotRequests:s.hot,hotPercent:s.stats.requests?rounded(s.hot*100/s.stats.requests):null,
      requestsPerSecond:rounded(s.stats.requests/Math.max(seconds,report.elapsedMs/1000)),
      latency:summary(s.times), proxy:summary(s.proxy), startLateMs:latency(s.lag),
      pendingAtEnd:s.pending.get().n,peakQueue:s.stats.peakQueue,oldestMs:s.stats.oldestMs,
    };
  }
  if (pollError) throw pollError;
  const failed = clients.find(c=>c.status==="rejected");
  if (failed) throw failed.reason;
  assert.ok(errors<maxErrors,"request error limit exceeded");
  assert.equal(report.diagnostics.startedOperations,report.diagnostics.plannedOperations,"incomplete workload");
  assert.ok(targets.every(s=>s.stats.submitted>0),"empty target");
  report.steadyDrainMs = await drain();
  report.deliverySampleMs = 50;
  report.steadyMaxSampleGapMs = maxGap;
  for (const s of sites) {
    s.stats.steady.deliveryToPeer = latency(s.delivery);
    assert.equal(s.delivery.length,s.stats.submitted,"unobserved delivery");
    s.delivery = [];
    s.steadyRetries = retries(s);
    s.stats.steady.retriesThroughDrain = s.steadyRetries-s.initialRetries;
  }
  if (outage) {
    const s = targets[0];
    const remote = s.peer.clients[0];
    const recovery = report.recovery = {sender:s.region,restarted:s.peer.region};
    if (sse) (await s.peer.subscribe(remote.token)).close();
    await s.peer.stop();
    outageStart=performance.now();
    recovery.samples=[];
    recovery.exchange={};
    const record = (req,res)=>{
      if (req.url!=="/v1/regions/exchange") return;
      res.once("close",()=>{
        const kind = res.writableFinished ? String(res.statusCode) : "aborted";
        const count = recovery.exchange[kind] ??= {responses:0};
        count.responses++;
        count.lastMs = rounded(performance.now()-outageStart);
      });
    };
    s.peer.server.prependListener("request",record);
    cleanup.unshift(()=>s.peer.server.off("request",record));
    let latest;
    for (let i=0;i<outageMessages;i++) {
      const sender = s.clients[i%slots];
      const text = "outage-"+i;
      if (remote.projectId===sender.projectId) latest=text;
      await send(s,sender,text,true);
      assert.ok(errors<maxErrors,"request error limit exceeded");
    }
    await wait(outage);
    recovery.pendingBeforeRestart = sample(s);
    assert.equal(recovery.pendingBeforeRestart,outageMessages,"pending messages during outage");
    const restart = performance.now();
    await s.peer.start(s);
    recovery.gatewayStartMs = rounded(performance.now()-restart);
    recovery.drainMs = await drain();
    report.recoveryMs = rounded(performance.now()-restart);
    outageStart=undefined;
    recovery.pendingAfterDrain = sample(s);
    recovery.retries = retries(s)-s.steadyRetries;
    recovery.deliveryToPeer = latency(s.delivery);
    assert.equal(s.delivery.length,outageMessages);
    if (sse) {
      const reconnect = performance.now();
      const feed = await s.peer.subscribe(remote.token);
      try {
        recovery.sseReconnectMs = rounded(performance.now()-reconnect);
        const sync = await s.peer.api(path+"/sync",remote.token);
        assert.ok(sync.projects.some(p=>p.id===remote.projectId && p.messages.some(m=>m.text===latest)));
        recovery.sseCatchupMs = rounded(performance.now()-reconnect);
      } finally { feed.close(); }
    }
  }
  for (const s of sites) {
    const actual = new Set();
    s.stats.duplicates = s.stats.unexpected = 0;
    for (const row of s.db.prepare("SELECT project,body,outbound FROM region_messages").iterate()) {
      const want = expected.get(row.body);
      if (actual.has(row.body)) s.stats.duplicates++;
      if (!want || row.project!==want.project || (row.outbound!==null)!==(want.from===s.region)) s.stats.unexpected++;
      actual.add(row.body);
    }
    s.stats.missing = 0;
    for (const id of expected.keys()) if (!actual.has(id)) s.stats.missing++;
    s.stats.retries = retries(s);
    s.stats.rejected = s.db.prepare("SELECT count(*) n FROM region_outbox WHERE state='rejected'").get().n;
    for (const key of ["rejected","duplicates","unexpected","missing"]) assert.equal(s.stats[key],0,key);
  }
  assert.equal(errors,0);
  report.ok = true;
} catch (error) {
  report.failure = error.code==="ERR_ASSERTION" ? error.message.split("\n")[0] : error.code ?? error.message;
  process.exitCode=1;
} finally {
  for (const fn of cleanup) {
    try { await fn(); }
    catch {
      report.ok = false;
      report.cleanupFailed = true;
      process.exitCode=1;
    }
  }
  process.stdout.write(JSON.stringify(report)+"\n");
}
