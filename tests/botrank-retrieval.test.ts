import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { circleMatchPresets } from "../packages/contracts/src/circle-presets.js";
import type { CircleDraft } from "../packages/contracts/src/circle-hub.js";
import { CircleRetrieval } from "../services/api/src/botrank/retrieval-circle.js";
import { BotRankIndex, type BotRankIndexDocument } from "../services/api/src/botrank/retrieval.js";

const when = Date.parse("2026-12-01T12:00:00Z");
const base: BotRankIndexDocument = {
  id: "buyer", ownerId: "owner", text: "采购保温杯", scope: "rank:cluster", domain: "trade",
  role: "demand", expiresAt: when + 1_000_000,
};
function offer(id: string, overrides: Partial<BotRankIndexDocument> = {}): BotRankIndexDocument {
  return {...base, role:"supply", id, ownerId:id, text:"工厂供应保温杯", ...overrides};
}
let db: DatabaseSync;
let index: BotRankIndex;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  index = new BotRankIndex(db);
});
afterEach(() => db.close());

it("isolates scopes, actor, domain, direction and expiry even on repeated cached searches", () => {
  index.putMany([
    offer("target"),offer("target",{scope:"rank:other"}),offer("not-in-scope",{scope:"rank:other"}),
    offer("same",{ownerId:base.ownerId}),offer("wrong",{domain:"other"}),offer("other-buyer",{role:"demand"}),
    offer("expired",{expiresAt:when}),offer("short",{expiresAt:when+1}), offer("target"),
  ]);
  const search = (at:number) => index.search(base,10,at).map(r => r.id);
  expect(search(when)).toEqual(["short","target"]);
  expect(search(when+1)).toEqual(["target"]);
  expect(search(when)).toEqual(["short","target"]);
  expect(search(base.expiresAt)).toEqual([]);
  const result=index.search(base,10,when);
  result.splice(0);
  expect(search(when)).toEqual(["short","target"]);
  expect(index.prune(base.scope,when+1)).toBe(2);
  expect(search(when)).toEqual(["target"]);
  index.clear(base.scope);
  expect(search(when)).toEqual([]);
  expect(index.search({...base,scope:"rank:other"},10,when)).toHaveLength(2);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("atomically replaces postings and prevents cache pollution by rolled-back writes", () => {
  index.put(offer("ok"));
  const original=index.search(base, 10, when);
  db.exec("BEGIN");
  index.remove(base.scope,"ok");
  expect(index.search(base,10,when)).toEqual([]);
  db.exec("ROLLBACK");
  expect(index.search(base,10,when)).toEqual(original);
  expect(() => index.putMany([offer("ok",{role:"buddy"}),offer("bad",{vector:[NaN]})])).toThrow();
  expect(index.search(base,10,when)).toEqual(original);
  index.put(offer("ok",{role:"buddy"}));
  expect(index.search(base,10,when)).toEqual([]);
  expect(index.search({...base,role:"buddy"},10,when).map(r=>r.id)).toEqual(["ok"]);
  index.remove(base.scope,"ok");
  expect(db.prepare("SELECT COUNT(*) n FROM botrank_postings").get()?.n).toBe(0);
});

it("invalidates an earlier result when another connection commits a withdrawal", () => {
  const dir=mkdtempSync(join(tmpdir(),"br-query-"));
  const a=new DatabaseSync(join(dir,"db")), b=new DatabaseSync(join(dir,"db"));
  try {
    a.exec("PRAGMA journal_mode=WAL");
    const read=new BotRankIndex(a), write=new BotRankIndex(b);
    write.put(offer("visible"));
    expect(read.search(base,10,when)).toHaveLength(1);
    b.exec("BEGIN IMMEDIATE");
    write.remove(base.scope,"visible");
    expect(read.search(base,10,when)).toHaveLength(1);
    b.exec("COMMIT");
    expect(read.search(base,10,when)).toEqual([]);
  } finally {
    a.close(); b.close();
    rmSync(dir,{force:true,recursive:true});
  }
});

it("retrieves rare old identifiers before saturated terms and merges bilingual hits once", async () => {
  const shared="工厂供应保温杯，定制包装";
  const rows = Array.from({length: 400},(_,i)=>offer("supplier"+i,{text:shared+" SKU"+i}));
  await index.putBatches(rows, 40);
  const q={...base, text:"Need insulated flasks SKU17 with custom packaging"};
  const hits=index.search(q,10,when);
  expect(hits[0]?.id).toBe("supplier17");
  expect(new Set(hits.map(hit=>hit.id)).size).toBe(hits.length);
  const stop=new AbortController();
  stop.abort();
  await expect(index.putBatches([offer("cancelled")],1,stop.signal)).rejects.toThrow();
  expect(db.prepare("SELECT count(*) n FROM botrank_catalog").get()?.n).toBe(400);
});

it("uses signed vector neighborhoods outside the lexical and recency pools, separated by embedding model", () => {
  const q={...base, text:"compute", vector:[1,0,0], model:"model-A"};
  index.put(offer("nearest",{text:"稀有", vector:[2,0,0], model:"model-A"}));
  index.putMany(Array.from({length: 200},(_,i)=>offer("row"+i,{text:"无关",vector:[-1,0,0],model:"model-A"})));
  index.put(offer("wrong-space",{text:"文本",vector:[1,0,0],model:"model-B"}));
  expect(index.search(q,1,when)[0]).toEqual({id:"nearest",score:1});
  expect(index.search({...q,model:"model-B"},1,when)[0]?.id).toBe("wrong-space");
});

it("keeps the complete exact bucket, removes closed posts and never merges managed and public scopes", () => {
  db.exec(`CREATE TABLE circle_cards(id TEXT PRIMARY KEY, circle TEXT, owner TEXT, state TEXT, draft TEXT)`);
  const circles=new CircleRetrieval(db);
  const policy=circleMatchPresets.find(p=>p.label==="外贸采购")?.policy;
  if (!policy) throw Error("trade preset");
  const circle={id:"local",policy};
  const insert=db.prepare("INSERT INTO circle_cards VALUES(?,?,?,'active',?)");
  function append(id:string,kind:CircleDraft["kind"],product:string){
    const draft={kind,title:"目录",body:"",city:"",fields:{品类:product,目标市场:"北美"}};
    insert.run(id,circle.id,id,JSON.stringify(draft));
    return [...circles.append(circle,{id,draft,owner:id})].flat();
  }
  for(let i=0;i<600;i++) append("m"+i,"supply","Ｍｏｄｅｌ X");
  append("irrelevant","supply","model Y");
  db.exec("UPDATE circle_cards SET state='closed' WHERE id='m0'; DELETE FROM circle_cards WHERE id='m1'");
  const matches=append("buyer","demand","modelx");
  expect(matches).toHaveLength(598);
  expect(matches.map(m=>m.id)).not.toContain("irrelevant");
  expect(db.prepare("SELECT COUNT(*) n FROM botrank_circle_keys").get()?.n).toBe(600);
  index.put(offer("retained"));
  circles.clear(circle.id);
  expect(append("new","demand","modelx")).toEqual([]);
  expect(index.search(base,10,when)).toHaveLength(1);
});

it("rehydrates a replenished order in its granted area only after closing and republishing", () => {
  db.exec("CREATE TABLE circle_cards(id TEXT PRIMARY KEY, circle TEXT, owner TEXT, state TEXT, draft TEXT)");
  const circles=new CircleRetrieval(db);
  const preset=circleMatchPresets.find(p=>p.label==="同城约伴");
  if(!preset)throw Error("buddy preset");
  const policy=preset.policy;
  const insert=db.prepare("INSERT INTO circle_cards VALUES(?,?,?,'active',?)");
  function append(id:string,city:string,owner:string,kind:"event"|"buddy") {
    const draft={kind,title:"本周球友聚会",body:"",city,fields:{活动:"网球",时间:"周六"}};
    insert.run(id,city,owner,JSON.stringify(draft));
    return [...circles.append({id:city,policy:{...policy,city}}, {id,owner,draft})].flat().map(c=>c.id);
  }
  expect(append("slot","杭州","host","event")).toEqual([]);
  expect(append("alternate","上海","host","event")).toEqual([]);
  expect(append("another","杭州","host2","event")).toEqual([]);
  expect(append("visitor","杭州","player","buddy").sort()).toEqual(["another","slot"]);
  db.exec("UPDATE circle_cards SET state='closed' WHERE id='slot'");
  expect(append("reopened","杭州","host","event")).toEqual(["visitor"]);
  expect(append("late","杭州","player","buddy").sort()).toEqual(["another","reopened"]);
  expect(append("away","上海","player","buddy")).toEqual(["alternate"]);
});

it("soft-only circle withdrawal and scope reset invalidate the semantic postings", () => {
  db.exec("CREATE TABLE circle_cards(id TEXT PRIMARY KEY, circle TEXT, owner TEXT, state TEXT, draft TEXT)");
  const circles = new CircleRetrieval(db);
  const policy=circleMatchPresets.find(p=>p.label==="服务接单")?.policy;
  if(!policy)throw Error("project preset");
  const circle={id:"soft",policy:{...policy,fields:[]}};
  const insert=db.prepare("INSERT INTO circle_cards VALUES(?,'soft',?,'active',?)");
  function append(id:string,kind:"demand"|"supply") {
    const draft={kind,title:"字幕翻译",body:"多语言字幕",city:"",fields:{}};
    insert.run(id,id,JSON.stringify(draft));
    return [...circles.append(circle,{id,owner:id,draft})].flat().map(c=>c.id);
  }
  expect(append("a","supply")).toEqual([]);
  expect(append("b","demand")).toEqual(["a"]);
  db.exec("UPDATE circle_cards SET state='held' WHERE id='a'");
  expect(append("c","demand")).toEqual([]);
  db.exec("DELETE FROM circle_cards WHERE id='b'");
  expect(append("d","supply")).toEqual(["c"]);
  circles.clear(circle.id);
  expect(db.prepare("SELECT COUNT(*) n FROM botrank_postings").get()?.n).toBe(0);
});

it("does not mix importer batches into a separately opened transaction", async () => {
  const pending=index.putBatches([offer("first"),offer("remaining")],1);
  db.exec("BEGIN");
  try {
    await expect(pending).rejects.toThrow("transaction");
    expect(db.isTransaction).toBe(true);
  } finally {
    db.exec("ROLLBACK");
  }
  expect(index.search(base,2,when).map(row=>row.id)).toEqual(["first"]);
  expect(()=>index.search({...base,vector:[Infinity]},1,when)).toThrow();
  expect(()=>index.put(offer("oversize",{vector:new Float32Array(4097)}))).toThrow();
});
