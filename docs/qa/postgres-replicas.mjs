// Two independently launched gateway CLIs, an isolated non-admin database,
// no shared in-process stores. Run after building @botcamp/api.
import {strict as assert} from "node:assert";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import process from "node:process";
import {fileURLToPath,URL} from "node:url";
import {setTimeout,clearTimeout} from "node:timers";
import console from "node:console";
import {createInterface} from "node:readline";
import {postgresSandbox} from "./postgres-sandbox.mjs";
import {openPostgres,pgNative} from "../../services/api/dist/storage/postgres.js";
import {PostgresTasks} from "../../services/api/dist/storage/pg-async.js";
import {rankContext} from "../../services/api/dist/storage/pg-runtime.js";
import {atomic} from "../../services/api/dist/botrank/store.js";

const root=mkdtempSync(join(tmpdir(),"bc-replica-"));
const site=postgresSandbox(root);
const {schema,url,blobDirectory}=site.options;
const cli=fileURLToPath(new URL("../../services/api/dist/cli.js",import.meta.url));
const children=new Set();
const auth="/v1/platform/auth/",rank="/v1/platform/botrank";
const tasks=new PostgresTasks(site.options),other=new PostgresTasks(site.options);
async function start(){
  const proc=spawn(process.execPath,[cli],{cwd:root,stdio:["ignore","pipe","inherit"],
    env:{BOTCAMP_PG_TEST_DIAGNOSTICS:process.env.BOTCAMP_PG_TEST_DIAGNOSTICS,PATH:process.env.PATH,HOME:root,PORT:"0",HOST:"127.0.0.1",BOTCAMP_DISABLE_DEMO_SEED:"true",
      BOTCAMP_STORAGE_DRIVER:"postgres",BOTCAMP_POSTGRES_SCHEMA:schema,BOTCAMP_POSTGRES_URL:url,
      BOTCAMP_PG_BLOB_DIR:blobDirectory,BOTCAMP_CLEAN_WORKSPACE:"true"}});
  children.add(proc);
  proc.once("exit",()=>children.delete(proc));
  const kill=setTimeout(()=>proc.kill("SIGKILL"),60000);
  try {
    for await(const line of createInterface({input:proc.stdout})){
      const info=JSON.parse(line);
      if(info.event==="botcamp_api_started"){
        assert.equal(info.platform_db_path,"postgres:"+schema);
        const call=async(path,token,body,expected=200)=>{
          const res=await globalThis.fetch(info.url+path,{method:body?"POST":"GET",
            headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},
            ...(body?{body:JSON.stringify(body)}:{}),signal:globalThis.AbortSignal.timeout(30000)});
          if(res.status!==expected && process.env.BOTCAMP_PG_TEST_DIAGNOSTICS==="1")console.error((await res.clone().json()).error?.message);
          assert.equal(res.status,expected,path.split("?")[0]+" returned "+res.status);
          return res.json();
        };
        const health=await call("/healthz");
        assert.equal(health.storage_backend.driver,"postgres");
        assert.equal(health.storage_backend.rls_migration_ready,true);
        assert.equal((await call("/readyz")).ready,true);
        return {proc,call,base:info.url};
      }
    }
    throw Error("Gateway failed to start");
  } finally {clearTimeout(kill);}
}
async function stop(proc,signal="SIGTERM"){
  if(!children.has(proc))return;
  const done=once(proc,"exit");
  proc.kill(signal);
  await done;
}
async function ticketStatus(node,ticket){
  const res=await globalThis.fetch(node.base+"/v1/platform/events?ticket="+ticket,{
    headers:{accept:"text/event-stream"},signal:globalThis.AbortSignal.timeout(8000)});
  await res.body?.cancel();
  return res.status;
}
const register=(node,handle)=>node.call(auth+"register",null,{handle,display_name:handle,
  password:randomBytes(24).toString("hex")+"Aa9!"},201);
const publish=draft=>({kind:"publish",draftId:draft.draftId,confirmed:true,alias:"业务联系人",summary:"保温杯",disclosed:["product"]});
let db;
try{
  const first=await start(),second=await start();
  const [seller,buyer]=await Promise.all([register(first,"replica_seller"),register(second,"replica_buyer")]);
  const a=seller.session_token,b=buyer.session_token;
  const A=seller.actor.actor_id,B=buyer.actor.actor_id;
  assert.equal((await first.call(auth+"me",b)).actor.actor_id,B);
  db=openPostgres({...site.options,bootstrap:false});
  const sql=(q,args)=>pgNative(db,q,args).rows;
  const createPost=(node,token,n)=>node.call("/v1/platform/social/posts",token,
    {title:"活动 "+n,body:"周末一起爬山，杭州出发。请联系我确认参加人数和时间。"+n},201);
  for(let i=0;i<4;i++)await createPost(i%2?first:second,a,i);
  const feed="/v1/platform/social/feed?limit=2&tab=for_you";
  const page=await first.call(feed+"&action=refresh",b);
  assert.equal(page.items.length,2);
  assert.ok(page.next_cursor);
  const next=await second.call(feed+"&cursor="+encodeURIComponent(page.next_cursor),b);
  assert.equal(new Set([...page.items,...next.items].map(c=>c.post_id)).size,4);
  // The existing 20 successful posts per 30 seconds limit is shared. An
  // invalid post consumes no quota, even if two nodes accept requests.
  await first.call("/v1/platform/social/posts",a,{body:""},400);
  assert.equal(sql("SELECT count(*) n FROM __bc_post_quota WHERE owner=$1",[A])[0].n,4);
  await Promise.all(Array.from({length:16},(_,i)=>createPost(i%2?first:second,a,i+4)));
  await second.call("/v1/platform/social/posts",a,{body:"达到发帖限制"},429);
  assert.equal(sql("SELECT count(*) n FROM __bc_post_quota WHERE owner=$1",[A])[0].n,20);
  const draft=await first.call(rank,a,{kind:"preview",text:"供应保温杯，单价22元，8天交货，支持定制包装，100个起订"});
  assert.ok(draft.draftId);
  // Test real FORCE RLS. A request cannot see another user's drafts or
  // change the other account, and aborted queries restore the backend.
  const rows=()=>sql("SELECT id FROM br_intents WHERE id=$1",[draft.draftId]);
  assert.equal(rows().length,1);
  atomic(db,()=>rankContext(db,B,"members",()=>{
    assert.equal(rows().length,0);
    assert.deepEqual(sql("SELECT DISTINCT actor_id FROM platform_sessions").map(r=>r.actor_id),[B]);
    assert.equal(sql("DELETE FROM br_intents WHERE id=$1 RETURNING id",[draft.draftId]).length,0);
  }));
  assert.throws(()=>atomic(db,()=>rankContext(db,B,"members",()=>{
    sql("INSERT INTO br_identity VALUES ($1,'members','fake','fake')",[A]);
  })),/row-level security/);
  assert.equal(rows().length,1);
  // Run the same confirmed action repeatedly through both processes.
  const offers=await Promise.all(Array.from({length:12},(_,i)=>(i%2?first:second).call(rank,a,publish(draft))));
  assert.equal(new Set(offers.map(o=>o.intentId)).size,1);
  assert.equal(sql("SELECT COUNT(*) AS n FROM br_intents WHERE status='active'")[0].n,1);
  const need=await second.call(rank,b,{kind:"preview",text:"采购500个保温杯，必须定制包装，单价不能超过20元，10天内交货可接受23元，最晚30天交货"});
  const deal=await first.call(rank,b,publish(need));
  assert.equal(deal.cards.length,1);
  assert.equal(deal.cards[0].status,"SATISFIED");
  const ticket=async()=> (await first.call(auth+"sse-ticket",b,{})).ticket;
  const cross=await ticket();
  assert.equal(await ticketStatus(second,cross),200);
  assert.equal(await ticketStatus(first,cross),401);
  const onceOnly=await ticket();
  assert.deepEqual((await Promise.all([first,second].map(n=>ticketStatus(n,onceOnly)))).sort(),[200,401]);
  const pending=await ticket();
  await stop(first.proc,"SIGKILL");
  const third=await start();
  assert.equal(await ticketStatus(third,pending),200);
  assert.equal((await third.call(rank,b,{kind:"list"})).cards[0].matchId,deal.cards[0].matchId);
  const revoked=(await third.call(auth+"sse-ticket",b,{})).ticket;
  await second.call(auth+"logout",b,{});
  assert.equal(await ticketStatus(third,revoked),401);
  await third.call(rank,b,{kind:"list"},401);

  const grant=await tasks.coordinate("once",async()=>{
    assert.equal(await other.coordinate("once",async()=>false),undefined);
    return true;
  });
  assert.equal(grant,true);
  await assert.rejects(tasks.transaction(async c=>{
    await c.query("UPDATE br_intents SET alias='uncommitted' WHERE owner=$1",[B]);
    throw Error("rollback test");
  }),/rollback test/);
  assert.equal(sql("SELECT id FROM br_intents WHERE alias='uncommitted'").length,0);
  assert.equal(await other.coordinate("once",async()=>true),true);
  sql("INSERT INTO __bc_feed_snapshot VALUES ('expired',$1,'key','[]',0)",[A]);
  const deleted=await Promise.all([tasks.cleanup(),other.cleanup()]);
  assert.ok(deleted[0]+deleted[1]>=1);
  assert.equal(sql("SELECT id FROM __bc_feed_snapshot WHERE id='expired'").length,0);
  site.verify();
  console.log(JSON.stringify({processes:3,accounts:2,duplicatePublishes:offers.length,activeOffers:1,
    confirmedMatches:deal.cards.length,rls:true,sharedPostLimit:true,sharedFeedCursor:true,singleUseTicket:true,revocation:true,
    crashRecovery:true,exclusiveSchedule:true,rollback:true,concurrentExpiry:true}));
}finally{
  await Promise.all([...children].map(c=>stop(c)));
  await Promise.all([tasks.close(),other.close()]);
  db?.close();
  site.close();
  rmSync(root,{recursive:true,force:true});
}
