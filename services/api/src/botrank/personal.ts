import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { personalKinds, personalText, type PersonalAction, type PersonalEntry, type PersonalMemory,
  type PersonalRef, type PersonalView } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import { isPostgres, pgNative } from "../storage/postgres.js";
import { rankContext } from "../storage/pg-runtime.js";
import type { BotRankIndex } from "./retrieval.js";
import { access, atomic, denied, digest, stale, withdraw, type IntentRow } from "./store.js";

type Row = {id:string; version:number; updated:number; expires:number; entry_json:string};
function decode(row:Row):PersonalMemory {
  const entry=JSON.parse(row.entry_json) as PersonalEntry;
  return {...entry,id:row.id,version:row.version,updatedAt:row.updated,expiresAt:row.expires};
}
function sanitize(item:PersonalEntry):PersonalEntry {
  if (!item || !personalKinds.includes(item.kind) ||
    !["explicit","inferred"].includes(item.basis) || !["matching","private"].includes(item.scope) ||
    !Number.isSafeInteger(item.days) || item.days < 1 || item.days > 365) invalid("请核对资料类型、依据、授权和有效期。");
  try {
    return {kind:item.kind,text:personalText(item.text,800),source:personalText(item.source,40),
      basis:item.basis,scope:item.scope,days:item.days};
  } catch { return invalid("请移除敏感信息，检查来源和正文长度。"); }
}
const fingerprint=(v:PersonalEntry)=>digest(v.kind,v.source.normalize("NFKC").toLowerCase(),
  v.text.normalize("NFKC").replace(/\s+/gu," ").toLowerCase());

// A new draft, its publication, a correction and withdrawal serialize by owner.
// No transaction remains open while an optional inference is in flight.
function lock(db:DatabaseSync,owner:string) {
  if (isPostgres(db)) pgNative(db,"SELECT pg_advisory_xact_lock(hashtextextended($1,83901))",[owner]);
}
export function sourceFor(db:DatabaseSync,owner:string,intent:string):PersonalRef|undefined {
  const row=db.prepare("SELECT memory,version FROM br_personal_links WHERE owner=? AND intent=?").get(owner,intent);
  return row ? {id:String(row.memory),version:Number(row.version)} : undefined;
}
function entryFor(db:DatabaseSync,owner:string,ref:PersonalRef) {
  if (!ref || typeof ref.id!=="string" || ref.id.length>80 || !Number.isSafeInteger(ref.version)) invalid("请重新选择资料。");
  const row=db.prepare("SELECT * FROM br_personal WHERE owner=? AND id=? AND version=? AND expires>?")
    .get(owner,ref.id,ref.version,Date.now()) as Row|undefined;
  if(!row) stale("资料已过期、被撤回或已更新，请重新选择。");
  return decode(row);
}
export function matchingSource(db:DatabaseSync,owner:string,ref:PersonalRef,bind=false) {
  if(bind) lock(db,owner);
  const source=entryFor(db,owner,ref);
  if(source.scope!=="matching") denied("请先核对并允许将这条资料用于匹配。");
  return source;
}
function revoke(db:DatabaseSync,index:BotRankIndex,owner:string,id:string) {
  // Use the same withdrawal path as a direct human withdrawal, including
  // stopping unsigned proposals. A signed agreement has its own retention.
  const intents=db.prepare(`SELECT i.* FROM br_personal_links p JOIN br_intents i ON i.id=p.intent
    WHERE p.memory=? AND p.owner=? AND i.owner=? AND i.status IN ('draft','active')`).all(id,owner,owner);
  for(const row of intents) withdraw(db,index,row as unknown as IntentRow);
  db.prepare("DELETE FROM br_personal_links WHERE memory=? AND owner=?").run(id,owner);
}
export function personalRequest(db:DatabaseSync,index:BotRankIndex,owner:string,raw:unknown):PersonalView {
  if (!raw || typeof raw!=="object" || Array.isArray(raw) || JSON.stringify(raw).length>60000)
    invalid("无效的个人档案请求。");
  const a=raw as PersonalAction;
  if (a.kind!=="list" && a.confirmed!==true) denied("请本人确认本次操作。");
  access(db,owner);
  return atomic(db,()=>rankContext(db,owner,"personal",()=>{
    lock(db,owner);
    const now=Date.now();
    for(const row of db.prepare("SELECT id FROM br_personal WHERE owner=? AND expires<=?").all(owner,now)){
      revoke(db,index,owner,String(row.id));
      db.prepare("DELETE FROM br_personal WHERE id=? AND owner=?").run(String(row.id),owner);
    }
    const view=():PersonalView=>{
      const rows=db.prepare("SELECT * FROM br_personal WHERE owner=? ORDER BY updated DESC,id").all(owner) as Row[];
      return {items:rows.map(decode),revision:digest(owner,...rows.map(r=>r.id+"-"+r.version))};
    };
    if(a.kind==="list")return view();
    if(a.kind==="save"){
      if(!Array.isArray(a.items)||!a.items.length||a.items.length>30)invalid("请选择 1 至 30 条资料。");
      let inserted=0;
      for(const rawItem of a.items){
        const item=sanitize(rawItem);
        const result=db.prepare(`INSERT INTO br_personal(id,owner,version,updated,expires,entry_json,fingerprint)
          VALUES(?,?,1,?,?,?,?) ON CONFLICT(owner,fingerprint) DO NOTHING`)
          .run(randomUUID(),owner,now,now+item.days*86_400_000,JSON.stringify(item),fingerprint(item));
        inserted+=Number(result.changes);
      }
      const result=view();
      if(result.items.length>300)invalid("最多保留 300 条资料，请先清理旧资料。");
      return {...result,notice:"新增 "+inserted+" 条，跳过 "+(a.items.length-inserted)+" 条重复资料。"};
    }
    if(a.kind==="clear"){
      const old=view();
      if(a.revision!==old.revision)stale();
      for(const row of old.items)revoke(db,index,owner,row.id);
      db.prepare("DELETE FROM br_personal WHERE owner=?").run(owner);
    } else if(a.kind==="replace"||a.kind==="delete") {
      const row=entryFor(db,owner,a);
      revoke(db,index,owner,row.id);
      if(a.kind==="replace"){
        const item=sanitize(a.item);
        const key=fingerprint(item);
        if(db.prepare("SELECT 1 FROM br_personal WHERE owner=? AND fingerprint=? AND id<>?").get(owner,key,row.id))
          stale("已存在相同资料。");
        if(db.prepare(`UPDATE br_personal SET version=version+1,updated=?,expires=?,entry_json=?,fingerprint=?
          WHERE id=? AND version=? AND owner=?`).run(now,now+item.days*86_400_000,JSON.stringify(item),key,row.id,row.version,owner).changes!==1)stale();
      } else if(db.prepare("DELETE FROM br_personal WHERE id=? AND version=? AND owner=?")
        .run(row.id,row.version,owner).changes!==1)stale();
    } else invalid("未知档案操作。");
    return view();
  }));
}
