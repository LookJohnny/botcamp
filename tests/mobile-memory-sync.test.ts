import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {afterEach,expect,it,vi} from "vitest";
import type {MemorySyncView, SyncItem, SyncPacket} from "../packages/contracts/src/index.js";
import {BotCampApiGateway} from "../services/api/src/index.js";
import {botRankFor} from "../services/api/src/botrank/service.js";
import {sweepMemorySync} from "../services/api/src/botrank/memory-sync.js";
import {atomic,migrate} from "../services/api/src/botrank/store.js";
import {isPostgres} from "../services/api/src/storage/postgres.js";
import {rankContext} from "../services/api/src/storage/pg-runtime.js";

const cleanup:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const day=86_400_000;
const denied=expect.objectContaining({httpStatus:403});
const invalid=expect.objectContaining({httpStatus:400});
const stale=expect.objectContaining({httpStatus:409});
const text="我想在杭州找周六上午的网球搭子。";
const claim=(s:string):SyncItem=>({kind:"need",op:"add",basis:"explicit",text:s,quote:s});
const packet=(...items:SyncItem[]):SyncPacket=>({format:"botcamp.sync",version:1,coverage:"current",source:"doubao",items});
const one=packet(claim(text));
const issue={kind:"issue",source:"doubao",days:2,confirmed:true};
const submit=(data:unknown=one)=>({kind:"submit",packet:data,confirmed:true});
const accept=(id:string)=>({kind:"decide",decision:"accept",id,confirmed:true});
const list={kind:"list"};
const receipt={status:"pending_owner_review"};
function required<T>(v:T|undefined):T {
  if (v===undefined) throw new Error("Missing value");
  return v;
}

function setup() {
  const gateway=new BotCampApiGateway({deploymentMode:"saas",cleanWorkspaceBootstrap:true,
    autoSeedPlatform:false,allowDevImpersonation:false});
  cleanup.push(()=>gateway.close());
  const store=gateway.platformStore,rank=botRankFor(store),db=store.getDatabaseHandle();
  function user(handle:string) {
    const {actor,session_token:token}=store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"mA!1"});
    const owner=actor.actor_id;
    return {owner,token,sync:(data:unknown)=>rank.memorySync(owner,data),archive:()=>rank.personal(owner,list).items};
  }
  return {gateway,store,rank,db,a:user("sync_player"),b:user("sync_partner")};
}

it("rotates and revokes a source-only key over HTTP, deduplicates concurrent receipts and never publishes on delivery",async()=>{
  const {gateway,db,a,b}=setup();
  const server=gateway.createNodeHttpServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  cleanup.push(async()=>{
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  });
  const addr=server.address();
  if (!addr || typeof addr==="string") throw new Error("Missing server");
  const post=async(path:string,token:string,data:unknown,status:number,contentType="application/json")=>{
    const r=await fetch("http://127.0.0.1:"+addr.port+path,{method:"POST",
      headers:{"content-type":contentType,...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify(data)});
    expect(r.status).toBe(status);
    if (r.ok) expect(r.headers.get("cache-control")).toContain("no-store");
    return await r.json();
  };
  const owner=(data:unknown,status=200,token=a.token,query="")=>
    post("/v1/platform/memory-sync"+query,token,data,status) as Promise<MemorySyncView>;
  const inbox=(key:string,data:unknown,status=202,query="")=>
    post("/v1/memory-sync/inbox"+query,key,data,status);
  await owner(list,401,"");
  await owner(list,403,a.token,"?q=1");
  await owner({...issue,confirmed:false},403);
  const key=required((await owner(issue)).writeKey);
  expect(key).toMatch(/^bcsync_[A-Za-z0-9_-]{43}$/u);
  expect(JSON.stringify(db.prepare("SELECT * FROM br_sync_sources").all())).not.toContain(key);
  await owner(list,401,key);
  await inbox("",one,401);
  await inbox(a.token,one,403);
  await inbox(key,one,401,"?q=1");
  await inbox(key,{...one,source:"chatgpt"},403);
  await inbox(key,{...one,owner:b.owner},400);
  await inbox(key,submit(),400);
  await post("/v1/memory-sync/inbox",key,one,415,"text/plain");
  await post("/v1/memory-sync/inbox",key,{...one,padding:"x".repeat(128*1024)},413);
  const now=Date.now(),iso=(ms:number)=>new Date(ms).toISOString();
  const timed={...one,now:iso(now),items:[
    {...claim("我想找周二的羽毛球搭子。"),at:iso(now-day)},{...claim(text),at:iso(now-1000)}]};
  const receipts=await Promise.all(Array.from({length:6},()=>inbox(key,timed)));
  for (const result of receipts) expect(result).toEqual(receipt);
  const view=await owner(list);
  expect(view.writeKey).toBeUndefined();
  expect(view.pending).toHaveLength(1);
  const draft=required(view.pending[0]);
  expect(draft).toMatchObject({channel:"connector",source:"doubao",item:claim(text)});
  expect(draft.expiresAt-draft.receivedAt).toBe(7*day);
  expect(db.prepare("SELECT payload FROM br_sync_inbox WHERE id=?").get(draft.id)?.payload)
    .not.toMatch(/羽毛球|"at"|"now"/u);
  expect(a.archive()).toEqual([]);
  expect((await owner(list,200,b.token)).pending).toEqual([]);
  await owner(accept(draft.id),409,b.token);
  const next=required((await owner(issue)).writeKey);
  expect(next).not.toBe(key);
  await inbox(key,one,403);
  expect(await inbox(next,one)).toEqual(receipt);
  await owner({kind:"revoke",source:"doubao",confirmed:true});
  await inbox(next,one,403);
  const accepted=await owner(accept(draft.id));
  expect(accepted.pending).toEqual([]);
  await owner(accept(draft.id),409);
  expect(a.archive()).toMatchObject([{text,source:"豆包",scope:"private",days:30,
    evidence:{origin:"summary",verified:false,confidence:0.2,spans:[]}}]);
  expect(JSON.stringify(a.archive())).not.toContain('"quote"');
  expect(db.prepare("SELECT payload FROM br_sync_inbox WHERE id=?").get(draft.id)?.payload).toBeNull();
  expect(b.archive()).toEqual([]);
});

it("uses explicit current versions for corrections and retirement, rolls back stale decisions and revokes existing grants",()=>{
  const {rank,a,b}=setup();
  const first=required(a.sync(submit()).pending[0]);
  expect(()=>a.sync({...accept(first.id),target:{id:randomUUID(),version:1}})).toThrow(invalid);
  expect(()=>a.sync({...accept(first.id),scope:"matching"})).toThrow(invalid);
  a.sync(accept(first.id));
  const record=required(a.archive()[0]);
  const target={id:record.id,version:record.version};
  const correction={...claim("我改为在上海找周日上午的网球搭子。"),op:"update" as const,previous:text};
  const change=required(a.sync(submit(packet(correction))).pending[0]);
  expect(()=>a.sync(accept(change.id))).toThrow(invalid);
  expect(()=>a.sync({...accept(change.id),target:{...target,owner:b.owner}})).toThrow(invalid);
  rank.personal(a.owner,{kind:"replace",...target,item:{...record,scope:"matching"},confirmed:true});
  expect(()=>a.sync({...accept(change.id),target})).toThrow(stale);
  expect(a.sync(list).pending).toEqual([change]);
  expect(a.archive()[0]?.scope).toBe("matching");
  a.sync({...accept(change.id),target:{...target,version:2}});
  const corrected=required(a.archive()[0]);
  expect(corrected).toMatchObject({id:target.id,version:3,scope:"private",text:correction.text,
    evidence:{origin:"summary",verified:false,confidence:0.2,spans:[]}});
  expect(JSON.stringify(corrected)).not.toContain(text);
  const cancel={...claim("我取消找网球搭子的需求。"),op:"retire" as const,previous:correction.text};
  const withdrawal=required(a.sync(submit(packet(cancel))).pending[0]);
  expect(()=>a.sync({...accept(withdrawal.id),target})).toThrow(stale);
  expect(a.archive()).toEqual([corrected]);
  a.sync({...accept(withdrawal.id),target:{...target,version:3}});
  expect(a.archive()).toEqual([]);
  expect(a.sync(submit(packet(cancel))).pending).toEqual([]);
});

it("rejects mixed or unauthorized input atomically and keeps contradictions for review until corrected",()=>{
  const {a}=setup();
  for (const change of [{scope:"matching"},{verified:true},{owner:"other"},{confirmed:true},{target:{id:randomUUID(),version:1}},
    {quote:""},{op:"update"},{text:"我的电话是 13800138000"}]) {
    expect(()=>a.sync(submit({...one,items:[claim(text),{...claim("我想找教练。"),...change}]}))).toThrow(invalid);
  }
  expect(a.sync(list).pending).toEqual([]);
  const wrong={...claim("我想采购500个保温杯。"),quote:"我想采购300个保温杯。"};
  const draft=required(a.sync(submit(packet(wrong))).pending[0]);
  expect(()=>a.sync(accept(draft.id))).toThrow(invalid);
  expect(a.sync(list).pending).toEqual([draft]);
  expect(a.archive()).toEqual([]);
  a.sync({...accept(draft.id),text:wrong.quote});
  expect(a.archive()).toMatchObject([{text:wrong.quote,scope:"private"}]);
});

it("distinguishes no access from no changes, blocks a revoked MCP call during staging and removes expired records",()=>{
  vi.useFakeTimers({toFake:["Date"]});
  const {db,a,rank}=setup();
  const check=(coverage:string)=>expect(a.sync(list).sources.find(s=>s.source==="doubao")).toMatchObject({coverage});
  const ingest=(raw:unknown,alive=()=>true)=>rank.submitMemorySync(a.owner,undefined,raw,alive);
  const key=required(a.sync(issue).writeKey);
  expect(ingest(JSON.stringify({...packet(),coverage:"none"}))).toEqual(receipt);
  check("none");
  expect(ingest(packet())).toEqual(receipt);
  check("current");
  expect(()=>ingest(one,()=>false)).toThrow(denied);
  let checks=0;
  expect(()=>ingest({...one,coverage:"partial"},()=>++checks===1)).toThrow(denied);
  expect(checks).toBeGreaterThan(1);
  check("current");
  expect(a.sync(list).pending).toEqual([]);
  expect(ingest(one)).toEqual(receipt);
  const draft=required(a.sync(list).pending[0]);
  expect(draft.channel).toBe("mcp");
  vi.setSystemTime(Date.now()+2*day);
  expect(()=>rank.receiveMemorySync(key,one)).toThrow(denied);
  vi.setSystemTime(draft.expiresAt);
  expect(()=>a.sync(accept(draft.id))).toThrow(stale);
  sweepMemorySync(db);
  expect(db.prepare("SELECT * FROM br_sync_inbox").all()).toEqual([]);
  expect(db.prepare("SELECT key_hash FROM br_sync_sources").get()?.key_hash).toBeNull();
  expect(a.archive()).toEqual([]);
});

it("limits batches atomically and separates clearing pending content from revoking a connector",()=>{
  const {a,rank,db}=setup();
  const key=required(a.sync(issue).writeKey);
  const entries=(start:number,count:number)=>Array.from({length:count},(_,i)=>claim("我需要网球课程编号 "+(start+i)));
  for (let i=0;i<56;i+=8) a.sync(submit(packet(...entries(i,8))));
  const full=a.sync(submit(packet(...entries(56,4))));
  expect(full.pending).toHaveLength(60);
  expect(()=>a.sync(submit(packet(...entries(59,2))))).toThrow(stale);
  expect(a.sync(list)).toEqual(full);
  const dismissed=required(full.pending[0]);
  a.sync({...accept(dismissed.id),decision:"dismiss"});
  expect(a.sync(submit(packet(dismissed.item))).pending).toHaveLength(59);
  a.sync({kind:"clear",confirmed:true});
  expect(db.prepare("SELECT id FROM br_sync_inbox WHERE payload IS NOT NULL").all()).toEqual([]);
  expect(rank.receiveMemorySync(key,one)).toEqual(receipt);
  expect(a.sync(list).pending).toHaveLength(1);
  expect(a.archive()).toEqual([]);
});

it("keeps circles and personal scope isolated, including old credentials after leave and rejoin",()=>{
  const {a,b,db,store,rank}=setup();
  const {id:circleId}=required(store.circleHub(b.owner,{kind:"create",name:"同步测试网球圈",description:"约球",confirmed:true,
    policy:{template:"buddy",region:"only",city:"杭州",tags:["网球"],admission:"open",fields:[],
      rules:"周末运动",kinds:["buddy"],autoMatch:true,moderate:false}}).circle);
  const join=()=>store.circleHub(a.owner,{kind:"join",circleId,confirmed:true});
  expect(()=>a.sync({...issue,circleId})).toThrow(denied);
  join();
  const key=required(a.sync({...issue,circleId}).writeKey);
  rank.receiveMemorySync(key,one);
  const draft=required(a.sync({...list,circleId}).pending[0]);
  expect(a.sync(list).pending).toEqual([]);
  expect(b.sync({...list,circleId}).pending).toEqual([]);
  expect(()=>a.sync(accept(draft.id))).toThrow(stale);
  if (isPostgres(db)) {
    for (const [owner,scope] of [[a.owner,"members"],[b.owner,"circle:"+circleId]] as const) {
      atomic(db,()=>rankContext(db,owner,scope,()=>{
        expect(db.prepare("SELECT * FROM br_sync_inbox").all()).toEqual([]);
        expect(db.prepare("SELECT * FROM br_sync_sources").all()).toEqual([]);
      }));
    }
  }
  const global=required(a.sync(submit()).pending[0]);
  store.circleHub(a.owner,{kind:"leave",circleId,confirmed:true});
  expect(()=>rank.receiveMemorySync(key,one)).toThrow(denied);
  join();
  expect(()=>rank.receiveMemorySync(key,one)).toThrow(denied);
  expect(a.sync({...list,circleId}).pending).toEqual([]);
  expect(a.sync(list).pending).toEqual([global]);
});

it("runs migrations repeatedly without altering an existing personal archive or pending draft",()=>{
  const {a,rank,db}=setup();
  rank.personal(a.owner,{kind:"save",items:[{...claim(text),scope:"private",days:3,source:"本人填写"}],confirmed:true});
  const before=a.archive();
  const original=a.sync(submit());
  migrate(db);
  migrate(db);
  expect(a.archive()).toEqual(before);
  expect(a.sync(list)).toEqual(original);
});

it("requires a new matching grant after each edit and stops published, pending and in-flight matches on correction or retirement",async()=>{
  const {a,rank,db}=setup();
  const activeText="杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内";
  const update={...claim("上海周日上午找网球搭子，3.5级，只打单打，水平差0.5以内"),op:"update" as const,previous:activeText};
  const retire={...claim("我取消寻找周日上午的网球搭子。"),op:"retire" as const,previous:update.text};
  const add=required(a.sync(submit(packet(claim(activeText)))).pending[0]);
  const grant=(scope:"private"|"matching")=>{
    const row=required(a.archive()[0]);
    rank.personal(a.owner,{kind:"replace",id:row.id,version:row.version,item:{...row,scope},confirmed:true});
  };
  const request=(action:object)=>rank.request(a.owner,action);
  const preview=()=>{
    const row=required(a.archive()[0]);
    return request({kind:"preview",text:row.text,personalRef:{id:row.id,version:row.version}});
  };
  const publish=(draftId?:string)=>request({kind:"publish",draftId,alias:"小陈",summary:"周末网球",disclosed:["city"],confirmed:true});
  const archiveRef=()=>{
    const {id,version}=required(a.archive()[0]);
    return {id,version};
  };
  a.sync(accept(add.id));
  for (const change of [update,retire]) {
    await expect(preview()).rejects.toMatchObject({httpStatus:403});
    grant("matching");
    const draft=required(a.sync(submit(packet(change))).pending[0]);
    const action=accept(draft.id);
    const first=archiveRef();
    grant("private");
    expect(()=>a.sync({...action,target:first})).toThrow(stale);
    await expect(preview()).rejects.toMatchObject({httpStatus:403});
    grant("matching");
    expect((await publish((await preview()).draftId)).intents[0]?.personalBound).toBe(true);
    const pending=await preview();
    const inFlight=preview();
    a.sync({...action,target:archiveRef()});
    await expect(inFlight).rejects.toMatchObject({httpStatus:409});
    await expect(publish(pending.draftId)).rejects.toMatchObject({httpStatus:409});
    expect((await request(list)).intents).toEqual([]);
    expect(db.prepare("SELECT memory FROM br_personal_links WHERE owner=?").all(a.owner)).toEqual([]);
  }
  expect(a.archive()).toEqual([]);
});

it("does not execute owner action getters or accept opt-out text in either old or corrected statements",()=>{
  const {a}=setup();
  let calls=0;
  expect(()=>a.sync({get kind(){calls++;return "list";}})).toThrow(invalid);
  expect(calls).toBe(0);
  for (const op of ["update","retire"]) {
    for (const item of [
      {...claim("请不要分享我的具体安排。"),previous:text,op},
      {...claim("请取消上次的需求。"),previous:"不要保存。这周想找网球搭子。",op},
    ]) expect(()=>a.sync(submit({...one,items:[item]}))).toThrow(invalid);
  }
  expect(a.sync(list).pending).toEqual([]);
});
