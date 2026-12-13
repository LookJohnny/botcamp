import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { BotRankIndex, type BotRankIndexDocument } from "../services/api/src/botrank/retrieval.js";
import { isPostgres, openPostgres, pgNative } from "../services/api/src/storage/postgres.js";
import { rebuildPgVectors } from "../services/api/src/storage/pg-vector.js";

const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
const hasNative = (db:DatabaseSync)=>pgNative(db,`SELECT 1 FROM pg_extension
  WHERE extname='vector' AND extnamespace='public'::regnamespace
    AND EXISTS (SELECT 1 FROM pg_am WHERE amname='hnsw')`).rows.length>0;
function withIndex(backend:"postgres"|"sqlite",run:(db:DatabaseSync,index:BotRankIndex)=>void){
  const schema = "br_vector_"+randomUUID().replaceAll("-","");
  const db = backend==="postgres" && url ?
    openPostgres({url,schema,createSchema:"exclusive"}) : new DatabaseSync(":memory:");
  try {
    run(db,new BotRankIndex(db));
  } finally {
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
      if (isPostgres(db)) pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');
    } finally {db.close();}
  }
}
const now = 1_800_000_000_000;
const demand:BotRankIndexDocument = {
  id:"need",ownerId:"buyer",scope:"rank:circle:hz",domain:"trade",role:"demand",text:"vacuum flasks SKU42",expiresAt:now+1000,
};
const offer = (id:string,params:Partial<BotRankIndexDocument>={}):BotRankIndexDocument =>
  ({...demand,id,ownerId:id,role:"supply",text:"供应保温杯 SKU42",...params});

for(const backend of ["sqlite","postgres"] as const){
  it.skipIf(backend==="postgres" && !url)("batches, replaces and rolls back scoped documents on "+backend,()=>{
    withIndex(backend,(db,index)=>{
      const read=()=>index.search(demand,5,now).map(row=>row.id);
      index.putMany([
        offer("good"),offer("good"),offer("withdrawn"),offer("other-scope",{scope:"rank:circle:sh"}),
        offer("expired",{expiresAt:now}),offer("self",{ownerId:demand.ownerId}),
        offer("irrelevant",{domain:"sport"}),offer("wrong-direction",{role:"demand"}),
      ]);
      expect(read()).toEqual(["good","withdrawn"]);
      index.putMany([offer("good",{role:"demand"}),offer("good",{role:"supply"}),offer("withdrawn",{role:"buddy"})]);
      expect(read()).toEqual(["good"]);
      const changes=Array.from({length:130},(_,i)=>offer("replacement"+i));
      expect(()=>index.putMany([...changes,offer("invalid",{vector:[NaN]})])).toThrow();
      expect(read()).toEqual(["good"]);
      db.exec("BEGIN");
      index.remove(demand.scope,"good");
      expect(read()).toEqual([]);
      db.exec("ROLLBACK");
      expect(read()).toEqual(["good"]);
      expect(index.prune(demand.scope,now)).toBe(1);
      expect(rebuildPgVectors(db)).toBe(0);
      index.clear(demand.scope);
      expect(read()).toEqual([]);
      expect(index.search({...demand,scope:"rank:circle:sh"},5,now)).toHaveLength(1);
      const custom={model:"compact",vector:[1,0,0]};
      index.putMany([offer("aligned",custom),offer("opposite",{...custom,vector:[-1,0,0]})]);
      const compact=index.search({...demand,...custom},5,now);
      expect(compact.map(h=>h.id)).toEqual(["aligned","opposite"]);
      const [aligned,opposite]=compact;
      if(!aligned || !opposite)throw new Error("Missing compact vectors");
      expect(aligned.score-opposite.score).toBeGreaterThanOrEqual(0.44);
    });
  });
}

it.skipIf(!url)("uses native cosine for an old eligible document outside every lexical, signed-axis and recent list",ctx=>{
  withIndex("postgres",(db,index)=>{
    const vector=(start:number)=>Array.from({length:256},(_,i)=>i>=start && i<start+6 ? 1 : i>=12 && i<128 ? 0.8 : 0);
    const query={...demand,model:"custom",text:"request",vector:vector(0)};
    const target=offer("old",{text:"供给",model:"custom",vector:vector(6)});
    const orthogonal=Array.from({length:256},(_,i)=>Number(i===250));
    index.putMany([target,...Array.from({length:170},(_,i)=>
      offer("d"+i,{text:"干扰",model:"custom",vector:orthogonal})),
      offer("foreign-model",{model:"different",vector:query.vector}),
      offer("zero",{model:"custom",vector:new Float32Array(256)}),
      offer("foreign-scope",{scope:"rank:circle:sh",model:"custom",vector:query.vector}),
      offer("wrong-role",{role:"demand",model:"custom",vector:query.vector})]);
    if(!hasNative(db)){
      ctx.skip("Install pgvector in the integration database for native ANN tests.");
      return;
    }
    const read=()=>index.search(query,1,now)[0];
    expect(read()?.id).toBe(target.id);
    expect(read()?.score).toBeCloseTo(0.45*(116*0.64)/(116*0.64+6),5);
    const count=()=>pgNative(db,"SELECT count(*) n FROM botrank_vectors").rows[0]?.n;
    expect(count()).toBe(175);
    pgNative(db,"DELETE FROM botrank_vectors WHERE doc=(SELECT seq FROM botrank_catalog WHERE id='old')");
    expect(read()?.id).not.toBe(target.id);
    expect(rebuildPgVectors(db)).toBe(1);
    expect(read()?.id).toBe(target.id);
    index.remove(target.scope,target.id);
    expect(read()?.id).not.toBe(target.id);
    expect(count()).toBe(174);
    const plan=pgNative(db,"SELECT indexdef FROM pg_indexes WHERE schemaname=current_schema() AND indexname='botrank_vectors_cosine'").rows;
    expect(String(plan[0]?.indexdef)).toMatch(/USING hnsw .*vector_cosine_ops/i);
  });
});

it.skipIf(!url)("opens a second PostgreSQL replica without DDL or a scan and restores multiple pages on demand",ctx=>{
  if(!url)throw new Error("Missing PostgreSQL test database");
  const schema="br_reopen_"+randomUUID().replaceAll("-","");
  const writer=openPostgres({url,schema,createSchema:"exclusive"});
  try {
    if(!hasNative(writer)){
      ctx.skip("Native index rebuild requires pgvector");
      return;
    }
    const index=new BotRankIndex(writer);
    index.putMany(Array.from({length:520},(_,i)=>offer("o"+i)));
    const reader=openPostgres({url,schema,createSchema:false,bootstrap:false});
    const spy=vi.spyOn(reader as unknown as {native(sql:string):unknown},"native");
    try {
      const replica=new BotRankIndex(reader);
      const queries=spy.mock.calls.map(([s])=>s);
      expect(queries.every(s=>/^SELECT/i.test(s) && !/FROM botrank_|advisory/i.test(s))).toBe(true);
      const first=replica.search(demand,1,now)[0]?.id;
      if(!first)throw new Error("Missing hit on second replica");
      index.remove(demand.scope,first);
      expect(replica.search(demand,1,now)[0]?.id).not.toBe(first);
      pgNative(writer,"DELETE FROM botrank_vectors WHERE doc>256");
      const missing=pgNative(writer,`SELECT count(*) n FROM botrank_catalog c
        LEFT JOIN botrank_vectors v ON c.seq=v.doc WHERE v.doc IS NULL`).rows[0]?.n;
      expect(Number(missing)).toBeGreaterThan(256);
      expect(rebuildPgVectors(reader)).toBe(missing);
      expect(rebuildPgVectors(reader)).toBe(0);
      pgNative(writer,"DROP TABLE botrank_vectors");
      new BotRankIndex(reader);
      expect(pgNative(writer,"SELECT count(*) n FROM botrank_vectors").rows[0]?.n).toBe(519);
      const recovered=replica.search(demand,3,now);
      expect(recovered).toHaveLength(3);
      expect(index.search(demand,3,now)).toEqual(recovered);
    } finally {spy.mockRestore();reader.close();}
  } finally {
    try {
      if(writer.isTransaction)writer.exec("ROLLBACK");
      pgNative(writer,'DROP SCHEMA "'+schema+'" CASCADE');
    } finally {writer.close();}
  }
},30000);

it.skipIf(!url)("batches live PostgreSQL recommendations, verifies feedback and never exposes private facts",async()=>{
  if(!url)throw new Error("Missing PostgreSQL test database");
  const schema="br_live_"+randomUUID().replaceAll("-","");
  const blobDirectory=mkdtempSync(join(tmpdir(),"br-live-"));
  const store=new PlatformStore({postgres:{url,schema,createSchema:"exclusive",blobDirectory},
    cleanWorkspaceBootstrap:true,autoSeed:false});
  const db=store.getDatabaseHandle();
  try {
    const service=botRankFor(store);
    const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:randomUUID()+"aA!"}).actor.actor_id;
    async function publish(owner:string,alias:string,text:string) {
      const {draftId}=await service.request(owner,{kind:"preview",text});
      return service.request(owner,{kind:"publish",draftId,alias,summary:"定制保温杯",confirmed:true,disclosed:[]});
    }
    const addSeller=(n:number)=>publish(user("pg_seller_"+n),"供应商"+n,"供应保温杯，单价19元，8天交货，支持定制包装，100个起订");
    const buyer=user("pg_buyer");
    await addSeller(0);
    await publish(buyer,"采购方","采购500个保温杯，必须定制包装，单价不能超过20元，最晚30天交货。");
    const spy=vi.spyOn(db as unknown as {native(sql:string):unknown},"native");
    try {
      const list=async()=>{
        spy.mockClear();
        const result=await service.request(buyer,{kind:"list"});
        return {result,sql:spy.mock.calls.map(([text])=>text)};
      };
      const one=await list();
      expect(one.result.cards).toHaveLength(1);
      for(let i=1;i<8;i++)await addSeller(i);
      await publish(user("pg_price"),"超预算","供应保温杯，单价29元，8天交货，支持定制包装，100个起订");
      const many=await list();
      expect(many.result.cards).toHaveLength(8);
      expect(many.result.cards.every(c=>c.status==="SATISFIED" && c.alias!=="超预算" && !("unit_price" in c.facts))).toBe(true);
      expect(many.sql.filter(s=>s.startsWith("WITH postings"))).toHaveLength(1);
      if(hasNative(db))
        expect(many.sql.some(s=>s.includes("OPERATOR(public.<=>)"))).toBe(true);
      // One ledger read/write chunk suffices for either page.
      expect(many.sql.length).toBeLessThanOrEqual(one.sql.length+2);
      const hidden=many.result.cards[0];
      if(!hidden)throw new Error("Missing recommendation");
      await service.request(buyer,{kind:"feedback",recommendationId:hidden.recommendationId,feedback:"mismatch"});
      const latest=await list();
      expect(latest.result.cards).toHaveLength(7);
      expect(latest.result.cards.some(c=>c.matchId===hidden.matchId)).toBe(false);
    } finally {spy.mockRestore();}
  } finally {
    try {
      if(db.isTransaction)db.exec("ROLLBACK");
      pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');
    } finally {
      store.close();
      rmSync(blobDirectory,{recursive:true,force:true});
    }
  }
},30000);
