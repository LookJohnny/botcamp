/**
 * Node 24, after pnpm build: node docs/qa/botrank-http-bench.mjs
 * Add --postgres for a disposable schema in BOTCAMP_TEST_POSTGRES_URL.
 * One clean child process and temporary store per size. All traffic is
 * authenticated loopback. Unlike a load generator, the client and the API
 * share a single event loop. CPU and RSS include both but exclude the PG server.
 */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath } from "node:url";

const pg=process.argv.includes("--postgres");
const url=process.env.BOTCAMP_PG_APP_URL??process.env.BOTCAMP_TEST_POSTGRES_URL;
const schema="bench_"+randomBytes(12).toString("hex");
if(pg) assert.ok(url,"Expected isolated PostgreSQL test URL");
const sizes=[1000,10000,100000];
const iterations=100, concurrent=4, warmup=8;
const day=86400000;
const mib=2**20;
const since=t=>performance.now()-t;
function cpu(t){
  const usage=process.cpuUsage(t);
  return (usage.system+usage.user)/1000;
}

function aggregate() {
  let ms=0,used=0;
  const samples=[];
  return {
    async run(work){
      const clock=performance.now(),c0=process.cpuUsage();
      const request=async fn=>{
        const start=performance.now();
        const value=await fn();
        samples.push(since(start));
        return value;
      };
      const results=await Promise.all(work.map(request));
      used+=cpu(c0);
      ms+=since(clock);
      return results;
    },
    result(){
      samples.sort((a,b)=>a-b);
      const at=p=>samples[Math.ceil(p*samples.length)-1];
      return {n:samples.length,p50:at(.50),p95:at(.95),p99:at(.99),max:at(1),
        qps:1000*samples.length/ms,cpuMs:used,cpuOneCorePct:100*used/ms};
    },
  };
}

async function serve(path,Gateway){
  const gateway=new Gateway({...(pg?{postgres:{schema,url,blobDirectory:path+".blobs"}}:{platformDbPath:path}),deploymentMode:"saas",autoSeedPlatform:false,
    cleanWorkspaceBootstrap:true,allowDevImpersonation:false});
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  return {
    store:gateway.platformStore,
    async request(account,action){
      const url=base+(action?"/v1/platform/botrank":"/v1/platform/auth/me");
      const response=await globalThis.fetch(url,{
        method:action?"POST":"GET",redirect:"error",signal:globalThis.AbortSignal.timeout(60000),
        headers:{authorization:"Bearer "+account.token,"content-type":"application/json"},
        ...(action?{body:JSON.stringify(action)}:{}),
      });
      const body=await response.json();
      assert.equal(response.status,200,"Unexpected response for "+(action?.kind??"self profile"));
      return body;
    },
    async close(){
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
      await gateway.closeAndDrain();
    },
  };
}

async function measure(size,dir) {
  const start=performance.now();
  const {BotCampApiGateway}=await import("../../services/api/dist/index.js");
  const {botRankFor}=await import("../../services/api/dist/botrank/service.js");
  const {indexDocument}=await import("../../services/api/dist/botrank/store.js");
  const {BotRankIndex}=await import("../../services/api/dist/botrank/retrieval.js");
  const {parseIntent}=await import("../../services/api/dist/botrank/intent.js");
  const {pgNative,openPostgres}=await import("../../services/api/dist/storage/postgres.js");
  const {analyzeRankImport}=await import("../../services/api/dist/storage/pg-vector.js");
  const {postgresSize}=await import("../../services/api/dist/storage/pg-runtime.js");
  const loadedMs=since(start);
  const path=join(dir,"platform.sqlite");
  if(!pg)closeSync(openSync(path,"wx"));
  else openPostgres({schema,url,createSchema:"exclusive"}).close();
  const sizeOf=db=>(pg?postgresSize(db):statSync(path).size)/mib;
  let initialDbMiB,finalDbMiB;
  try {
  const gw=await serve(path,BotCampApiGateway);
  const accounts=[];
  let buildMs,buildCpuMs;
  try {
    for(let i=0;i<concurrent;i++) {
      const handle="http_buyer_"+String(i);
      const result=gw.store.registerHumanAccount({handle,display_name:handle,password:randomBytes(18).toString("hex")+"!Aa"});
      accounts.push({token:result.session_token,owner:result.actor.actor_id});
    }
    // The production migrations, parser, lexical/vector index and disclosure
    // projection are used. Bulk writers do not need a login or a session.
    botRankFor(gw.store);
    const db=gw.store.getDatabaseHandle();
    const index=new BotRankIndex(db);
    const actor=db.prepare("INSERT INTO platform_actors(actor_id,handle,display_name,kind,created_at,updated_at) VALUES(?,?,?,'human',?,?)");
    const intent=db.prepare(`INSERT INTO br_intents
      (id,owner,scope,version,status,expires,structured,alias,summary,disclosed,created,fingerprint)
      VALUES(?,?,'members',1,'active',?,?,?,?,?,?,?)`);
    const now=Date.now(),expires=now+30*day,stamp=new Date(now).toISOString();
    const seeding=performance.now(),cpu0=process.cpuUsage();
    for(let offset=0;offset<size;offset+=500) {
      const docs=[],offers=[];
      db.exec("BEGIN IMMEDIATE");
      try {
        for(let i=offset;i<Math.min(size,offset+500);i++) {
          const owner="synthetic_factory_"+String(i),id="offer-"+i,alias="工厂"+i;
          if(!pg)actor.run(owner,owner,alias,stamp,stamp);
          const sku=i%3===0?"陶瓷杯":"保温杯";
          const packaging=i%6===1?"不支持定制包装":i%7===1?"包装待定":"可定制包装";
          const summary=`供应${sku}，单价${16+i%9}元，${1+(i*7)%33}天交货，${(i%8+1)*100}个起订，${packaging}`;
          const parsed=parseIntent(summary,{actorId:owner,domain:"trade",role:"supply",confirmed:true,expiresAt:expires,disclosure:"scope"});
          const structured=JSON.stringify(parsed);
          const disclosed=JSON.stringify(Object.keys(parsed.facts));
          const row={id,owner,scope:"members",expires,structured,summary,alias,disclosed};
          if(pg)offers.push({...row,created:now-size+i});
          else intent.run(id,owner,expires,structured,alias,summary,disclosed,now-size+i,id);
          docs.push(indexDocument(row));
        }
        if(pg){
          const payload=JSON.stringify(offers);
          pgNative(db,`INSERT INTO platform_actors(actor_id,handle,display_name,kind,created_at,updated_at)
            SELECT owner,owner,alias,'human',$2,$2 FROM jsonb_to_recordset($1) AS b(owner text,alias text)`,[payload,stamp]);
          pgNative(db,`INSERT INTO br_intents(id,owner,scope,version,status,expires,structured,alias,summary,disclosed,created,fingerprint)
            SELECT id,owner,'members',1,'active',expires,structured,alias,summary,disclosed,created,id
            FROM jsonb_to_recordset($1) AS b(id text,owner text,expires bigint,structured text,alias text,
              summary text,disclosed text,created bigint)`,[payload]);
        }
        index.putMany(docs);
        db.exec("COMMIT");
      } catch(error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    if(pg && !process.argv.includes("--before-analyze"))analyzeRankImport(db);
    buildMs=since(seeding);
    buildCpuMs=cpu(cpu0);
    assert.equal(db.prepare("SELECT COUNT(DISTINCT owner) n FROM br_intents").get().n,size);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM botrank_catalog").get().n,size);
  } finally {
    if(pg)initialDbMiB=sizeOf(gw.store.getDatabaseHandle());
    await gw.close();
  }
  if(!pg)initialDbMiB=sizeOf();
  const opening=performance.now();
  const api=await serve(path,BotCampApiGateway);
  const reopenMs=since(opening);
  let record;
  try {
    let seq=0, successfulCards=0, pendingCards=0, publishCount=0;
    function preview(account){
      const quantity=500+seq++;
      const text=`采购${quantity}个保温杯，必须定制包装，单价不能超过20元，10天内交货可接受23元，最晚30天交货`;
      return api.request(account,{kind:"preview",domain:"trade",role:"demand",text,
        ...(account.id?{previousId:account.id}:{})});
    }
    function publish(account,draft){
      assert.ok(draft.draftId && draft.draft.facts.quantity);
      return api.request(account,{kind:"publish",draftId:draft.draftId,alias:"采购方",
        summary:"采购保温杯，需要定制包装",disclosed:["product","quantity"],confirmed:true});
    }
    function list(account){
      return api.request(account,{kind:"list",intentId:account.id});
    }
    function validate(account,result,order) {
      assert.equal(result.intentId,account.id);
      assert.ok(result.cards.length>0,"Expected recommendations");
      assert.equal(new Set(result.cards.map(c=>c.matchId)).size,result.cards.length);
      assert.ok(result.cards.some(c=>c.status==="SATISFIED"));
      if(!order)return;
      // Independent checks on what was actually returned to the client.
      for (const card of result.cards) {
        assert.ok(card.recommendationId);
        const f=card.facts;
        assert.equal(f.product,"保温杯");
        assert.ok(f.moq<=order.quantity);
        assert.ok(f.delivery_days<=30);
        assert.ok(f.unit_price<=(f.delivery_days<=10?23:20));
        assert.ok(f.custom_packaging!==false);
        if (card.status==="SATISFIED") assert.equal(f.custom_packaging,true);
        else assert.equal(card.status,"UNKNOWN");
      }
    }
    const first=performance.now();
    const cold=await api.request(accounts[0],{kind:"list"});
    const firstListEmptyMs=since(first);
    assert.equal(cold.cards.length,0);
    const get=aggregate(),drafts=aggregate(),writes=aggregate(),reads=aggregate(),parallel=aggregate();
    // Each publish is a revision. The index stays at size + four buyers;
    // exposure rows, withdrawn intent records and receipts accumulate normally.
    let firstPublishMs;
    for(let i=0;i<warmup+iterations;i++) {
      const account=accounts[i%concurrent];
      const timed=async (a,fn)=>i<warmup?fn():(await a.run([fn]))[0];
      const profile=await timed(get,()=>api.request(account));
      assert.equal(profile.actor.actor_id,account.owner);
      const draft=await timed(drafts,()=>preview(account));
      const t=performance.now();
      const write=await timed(writes,()=>publish(account,draft));
      if(i===0)firstPublishMs=since(t);
      assert.ok(write.intentId && write.intentId!==account.id);
      account.id=write.intentId;
      validate(account,write,draft.draft.facts);
      const read=await timed(reads,()=>list(account));
      validate(account,read,draft.draft.facts);
      assert.deepEqual(read.cards.map(c=>c.matchId),write.cards.map(c=>c.matchId));
      if(i>=warmup) {
        publishCount++;
        for (const c of write.cards) {
          if(c.status==="SATISFIED")successfulCards++;
          else pendingCards++;
        }
      }
    }
    for(let round=0;round<iterations/concurrent;round++) {
      const responses=await parallel.run(accounts.map(a=>()=>list(a)));
      responses.forEach((r,i)=>validate(accounts[i],r));
    }
    const db=api.store.getDatabaseHandle();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM br_intents WHERE status='active'").get().n,size+concurrent);
    const exposures=db.prepare("SELECT COUNT(*) n FROM botrank_recommendations").get().n;
    if(pg)finalDbMiB=sizeOf(db);
    record={
      driver:pg?"postgres":"sqlite",analyzed:pg && !process.argv.includes("--before-analyze"),size,node:process.version,buyers:accounts.length,loadedMs,buildMs,buildCpuMs,initialDbMiB,
      reopenMs,firstListEmptyMs,firstPublishMs,warmup,iterations,exposures,
      latencyMs:{getMe:get.result(),preview:drafts.result(),publish:writes.result(),
        list:reads.result(),listFourClients:parallel.result()},
      publishCount,successfulCards,pendingCards,modelMode:"rules",inferenceTokens:0,
      externalInferenceCharge:0,verifiedDeliveries:0,costPerVerifiedDelivery:null,
    };
  } finally {
    await api.close();
  }
  return {...record,finalDbMiB:finalDbMiB??sizeOf(),peakRssMiB:process.resourceUsage().maxRSS/1024};
  } finally {
    if(pg){
      const db=openPostgres({url,schema,bootstrap:false,createSchema:false});
      try{pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');}finally{db.close();}
    }
  }
}

if(process.argv[2]==="--worker") {
  const size=Number(process.argv[3]);
  assert.ok(sizes.includes(size));
  const result=await measure(size,process.cwd());
  process.stdout.write(JSON.stringify(result,(_,v)=>typeof v==="number"?Number(v.toFixed(4)):v)+"\n");
} else {
  const only=process.argv.slice(2).find(a=>!a.startsWith("--"));
  for (const size of only ? [Number(only)] : sizes) {
    assert.ok(sizes.includes(size));
    const dir=mkdtempSync(join(tmpdir(),"botrank-http-"));
    try {
      process.stdout.write(execFileSync(process.execPath,[fileURLToPath(import.meta.url),"--worker",String(size),...(pg?["--postgres"]:[]),...(process.argv.includes("--before-analyze")?["--before-analyze"]:[])],{
        cwd:dir,env:{...(pg?{BOTCAMP_TEST_POSTGRES_URL:url}:{}),HOME:dir,TMPDIR:dir,PATH:process.env.PATH,LANG:"C.UTF-8",BOTCAMP_DISABLE_DEMO_SEED:"true"},
      }));
    } finally {
      rmSync(dir,{force:true,recursive:true});
    }
  }
}
