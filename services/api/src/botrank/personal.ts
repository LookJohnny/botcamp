import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { memorySuggestions, resolveSuggestion } from "./memory-learning.js";
import { maskMemoryText, reviewMemory, type MemorySuggestion, type MemoryEvidence, type MemoryRevision, type MemoryCapture,
  personalKinds, personalText, type PersonalAction, type PersonalEntry, type PersonalMemory,
  type PersonalRef, type PersonalView } from "@botcamp/contracts";
import { invalid } from "../circle-rules.js";
import { isPostgres, pgNative } from "../storage/postgres.js";
import { rankContext } from "../storage/pg-runtime.js";
import type { BotRankIndex } from "./retrieval.js";
import { access, atomic, denied, digest, stale, withdraw, type IntentRow } from "./store.js";

type Row = {id:string; version:number; updated:number; expires:number; entry_json:string};
type Stored = PersonalEntry & Pick<PersonalMemory,"circleId"|"history"|"evidence"> & {adoptedId?:string};
type Event = MemoryRevision["event"];
const day=86_400_000;

// No archive, unselected quote or earlier wording goes into a revision.
// Imports are user statements. Only the server can resolve a receipt and
// even that does not certify a new skill.
function evidence(item:PersonalEntry,now:number,capture?:MemoryCapture,suggestion?:MemorySuggestion,
  fallback:MemoryEvidence["origin"]=item.source==="本人填写"?"manual":"summary"):MemoryEvidence {
  const origin=suggestion?.origin??capture?.origin??fallback;
  const comparison=capture?.comparison;
  const unanchored=origin==="legacy"||(origin==="summary"&&comparison!=="exact");
  const review=reviewMemory(unanchored?undefined:item.text,item.text);
  const verified=origin==="outcome";
  return {origin,...(comparison?{comparison}:{}),observedAt:suggestion?.observedAt??capture?.observedAt??now,confirmedAt:now,
    redactions:capture?.redactions??0,...(capture?.locator?{locator:capture.locator}:{}),verified,
    confidence:verified?1:Math.min(review.confidence,unanchored?0.2:item.basis==="explicit"?0.9:0.5),
    spans:review.evidence.slice(0,32)};
}
function readCapture(item:PersonalEntry,now:number):MemoryCapture|undefined {
  const c=item.capture;
  if(c===undefined)return;
  if(!c || c.reviewed!==true || item.scope!=="private")denied("请先核对内容并存为私有资料，再单独授权。");
  if(!["chat","manual","original","summary","transfer"].includes(c.origin) ||
    (c.comparison!==undefined && (c.origin!=="summary"||!["exact","edited"].includes(c.comparison))) ||
    (c.observedAt!==undefined&&(!Number.isSafeInteger(c.observedAt)||c.observedAt<1||c.observedAt>now+60_000)) ||
    (c.redactions!==undefined&&(!Number.isSafeInteger(c.redactions)||c.redactions<0||c.redactions>800)) ||
    (c.locator!==undefined&&(typeof c.locator!=="string"||!/^(?:p\d{1,8}(?:\+p\d{1,8})?|t\d{1,8}|c\d{1,8}:m\d{1,8}(?:\+m\d{1,8})?)$/u.test(c.locator))))
    invalid("请检查资料来源、时间与原话位置。");
  return c;
}
function decode(row:Row):PersonalMemory & {evidence:MemoryEvidence} {
  const {adoptedId:_,...item}=JSON.parse(row.entry_json) as Stored;
  return {...item,id:row.id,version:row.version,updatedAt:row.updated,expiresAt:row.expires,
    evidence:item.evidence??evidence(item,row.updated,undefined,undefined,"legacy"),
    history:item.history??[{version:row.version,at:row.updated,event:"legacy",scope:item.scope}]};
}
function revision(item:PersonalEntry,event:Event,now:number,previous?:PersonalMemory):MemoryRevision[] {
  return [...(previous?.history??[]).slice(-15),{event,version:(previous?.version??0)+1,at:now,scope:item.scope}];
}
function sanitize(item:PersonalEntry,previous?:PersonalMemory):PersonalEntry {
  if (!item || !personalKinds.includes(item.kind) ||
    !["explicit","inferred"].includes(item.basis) || !["matching","private"].includes(item.scope) ||
    !Number.isSafeInteger(item.days) || item.days < 1 || item.days > 365) invalid("请核对资料类型、依据、授权和有效期。");
  try {
    const text=personalText(item.text,800),source=personalText(item.source,40);
    // People must still be able to revoke older entries under stricter redaction rules.
    const revokeOnly=item.scope==="private"&&previous?.scope==="matching"&&previous.text===text&&
      previous.source===source&&previous.basis===item.basis&&previous.kind===item.kind&&previous.days===item.days;
    if(!revokeOnly&&(maskMemoryText(text)?.count!==0 || maskMemoryText(source)?.count!==0))throw Error();
    return {kind:item.kind,text,source,basis:item.basis,scope:item.scope,days:item.days};
  } catch { return invalid("请移除敏感信息，检查来源和正文长度。"); }
}
const fingerprint=(v:PersonalEntry,circle?:string)=>digest(...(circle?["circle",circle]:[]),
  v.kind,v.source.normalize("NFKC").toLowerCase(),v.text.normalize("NFKC").replace(/\s+/gu," ").toLowerCase());

// A new draft, its publication, a correction and withdrawal serialize by owner.
// No transaction remains open while an optional inference is in flight.
function lock(db:DatabaseSync,owner:string) {
  if (isPostgres(db)) pgNative(db,"SELECT pg_advisory_xact_lock(hashtextextended($1,83901))",[owner]);
}
// Called in the same transaction as opting out. Suggestions cannot be
// matched. A separate human edit strips adoptedId and becomes a new statement.
export function forgetLearnedPreferences(db:DatabaseSync,owner:string,circle?:string) {
  lock(db,owner);
  db.prepare(`DELETE FROM br_personal WHERE owner=?
    AND COALESCE(json_extract(entry_json,'$.circleId'),'')=?
    AND json_extract(entry_json,'$.adoptedId') IS NOT NULL
    AND json_extract(entry_json,'$.evidence.origin')='preference'`).run(owner,circle??"");
}
export function sourceFor(db:DatabaseSync,owner:string,intent:string):PersonalRef|undefined {
  const row=db.prepare("SELECT memory,version FROM br_personal_links WHERE owner=? AND intent=?").get(owner,intent);
  return row ? {id:String(row.memory),version:Number(row.version)} : undefined;
}
function entryFor(db:DatabaseSync,owner:string,ref:PersonalRef,circle?:string) {
  if (!ref || typeof ref.id!=="string" || ref.id.length>80 || !Number.isSafeInteger(ref.version)) invalid("请重新选择资料。");
  const row=db.prepare("SELECT * FROM br_personal WHERE owner=? AND id=? AND version=? AND expires>?")
    .get(owner,ref.id,ref.version,Date.now()) as Row|undefined;
  if(!row) stale("资料已过期、被撤回或已更新，请重新选择。");
  const result=decode(row);
  if(result.circleId!==circle)stale("这条资料不属于当前范围。");
  return result;
}
export function matchingSource(db:DatabaseSync,owner:string,ref:PersonalRef,circle:string|undefined,bind=false) {
  if(bind) lock(db,owner);
  const source=entryFor(db,owner,ref,circle);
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
  if (a.kind!=="list" && a.kind!=="suggestions" && a.confirmed!==true) denied("请本人确认本次操作。");
  const {circleId}=a;
  const partition=circleId?{circleId}:{};
  const grant=access(db,owner,circleId);
  return atomic(db,()=>rankContext(db,owner,grant.scope,()=>{
    lock(db,owner);
    access(db,owner,circleId);
    const now=Date.now();
    const remove=(id:string)=>{
      revoke(db,index,owner,id);
      if(db.prepare("DELETE FROM br_personal WHERE id=? AND owner=?").run(id,owner).changes!==1)stale();
    };
    for(const row of db.prepare("SELECT id FROM br_personal WHERE owner=? AND expires<=?").all(owner,now))
      remove(String(row.id));
    const derived=db.prepare(`SELECT id,json_extract(entry_json,'$.adoptedId') AS suggestion
      FROM br_personal WHERE owner=? AND COALESCE(json_extract(entry_json,'$.circleId'),'')=?
      AND json_extract(entry_json,'$.adoptedId') IS NOT NULL`).all(owner,circleId??"");
    if(derived.length){
      const valid=new Set(memorySuggestions(db,owner,circleId,true).map(s=>s.id));
      for(const row of derived)if(!valid.has(String(row.suggestion)))remove(String(row.id));
    }
    const view=():PersonalView=>{
      const rows=db.prepare(`SELECT * FROM br_personal WHERE owner=?
        AND COALESCE(json_extract(entry_json,'$.circleId'),'')=? ORDER BY updated DESC,id`).all(owner,circleId??"") as Row[];
      return {...partition,items:rows.map(decode),revision:digest(owner,grant.scope,...rows.map(r=>r.id+"-"+r.version))};
    };
    if(a.kind==="list")return view();
    if(a.kind==="suggestions"){
      const result=view(), existing=new Set(result.items.map(row=>fingerprint(row,circleId)));
      return {...result,suggestions:memorySuggestions(db,owner,circleId).filter(s=>!existing.has(fingerprint(s.item,circleId)))};
    }
    if(a.kind==="save"||a.kind==="adopt"){
      const suggestion=a.kind==="adopt"?resolveSuggestion(db,owner,a.suggestionId,circleId):undefined;
      if(a.kind==="adopt"&&!suggestion)stale("来源已改变或不可用，请刷新建议。");
      const items=a.kind==="save"?a.items:suggestion?[suggestion.item]:[];
      if(!Array.isArray(items)||!items.length||items.length>30)invalid("请选择 1 至 30 条资料。");
      let inserted=0;
      for(const rawItem of items){
        const item=sanitize(rawItem);
        const capture=readCapture(rawItem,now);
        const stored:Stored={...item,...partition,evidence:evidence(item,now,capture,suggestion),
          history:revision(item,suggestion?"adopted":"created",now),...(suggestion?{adoptedId:suggestion.id}:{})};
        const result=db.prepare(`INSERT INTO br_personal(id,owner,version,updated,expires,entry_json,fingerprint)
          VALUES(?,?,1,?,?,?,?) ON CONFLICT(owner,fingerprint) DO NOTHING`)
          .run(randomUUID(),owner,now,now+item.days*day,JSON.stringify(stored),fingerprint(item,circleId));
        inserted+=Number(result.changes);
      }
      const count=db.prepare("SELECT COUNT(*) AS n FROM br_personal WHERE owner=?").get(owner);
      if(Number(count?.n)>300)invalid("最多保留 300 条资料，请先清理旧资料。");
      return {...view(),notice:"新增 "+inserted+" 条，跳过 "+(items.length-inserted)+" 条重复资料。"};
    }
    if(a.kind==="clear"){
      const old=view();
      if(a.revision!==old.revision)stale();
      for(const row of old.items)remove(row.id);
    } else if(a.kind==="replace"||a.kind==="delete") {
      const row=entryFor(db,owner,a,circleId);
      if(a.kind==="delete")remove(row.id);
      else {
        const item=sanitize(a.item,row);
        readCapture(a.item,now);
        const edited=item.text!==row.text || item.kind!==row.kind || item.source!==row.source ||
          item.basis!==row.basis || item.days!==row.days;
        const derived=row.evidence?.origin==="outcome"||row.evidence?.origin==="preference";
        if(derived&&item.text===row.text)denied("仅可将核对过的个人陈述用于匹配。");
        if(edited&&item.scope!=="private")denied("修改后须先保存为私有资料，再单独授权。");
        if(!edited&&item.scope===row.scope)return view();
        const key=fingerprint(item,circleId);
        if(db.prepare("SELECT 1 FROM br_personal WHERE owner=? AND fingerprint=? AND id<>?").get(owner,key,row.id))
          stale("已存在相同资料。");
        const event=edited?"edited":item.scope==="matching"?"granted":"revoked";
        const stored:Stored={...item,...partition,history:revision(item,event,now,row),
          evidence:edited?evidence(item,now,undefined,undefined,"edit"):row.evidence};
        revoke(db,index,owner,row.id);
        if(db.prepare(`UPDATE br_personal SET version=version+1,updated=?,expires=?,entry_json=?,fingerprint=?
          WHERE id=? AND version=? AND owner=?`).run(now,edited?now+item.days*day:row.expiresAt,
            JSON.stringify(stored),key,row.id,row.version,owner).changes!==1)stale();
      }
    } else invalid("未知档案操作。");
    return view();
  }));
}
