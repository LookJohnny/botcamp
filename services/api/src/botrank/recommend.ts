import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BotRankIntent, BotRankPlan, BotRankWeights, RankCard, RankListing, RankView } from "@botcamp/contracts";
import { matchDrafts } from "../circle-rules.js";
import { effectiveFacts, evaluatePair } from "./constraints.js";
import { comparePlans } from "./market.js";
import { rankPair } from "./ranking.js";
import type { BotRankIndex } from "./retrieval.js";
import type { Introduction } from "./exchange.js";
import {
  access, blocked, capabilityOf, circleDraft, decode, digest, disclosedKeys, indexDocument,
  learning, pairKey, publicFacts, unavailable, type Access, type IntentRow,
} from "./store.js";

export function organizationName(db:DatabaseSync,owner:string,scope:string) {
  if(!scope.startsWith("circle:"))return;
  const org=db.prepare(`SELECT c.title FROM dist_circles c JOIN circle_policies p ON p.circle_id=c.circle_id
    WHERE c.creator_actor_id=? AND c.circle_id=? AND p.archived=0`).get(owner,scope.slice(7));
  if(org)return String(org.title);
}
function validAgent(db:DatabaseSync,row:IntentRow) {
  const {agentId,organizationName:name}=decode(row);
  if(name)return !agentId && name===organizationName(db,row.owner,row.scope);
  return !agentId || !!db.prepare("SELECT 1 FROM platform_actors WHERE actor_id=? AND kind='bot' AND owner_actor_id=?").get(agentId,row.owner);
}
export function active(db:DatabaseSync,owner:string,g:Access,id:string) {
  const row=db.prepare("SELECT * FROM br_intents WHERE id=? AND scope=? AND owner=? AND version=? AND status='active' AND expires>?")
    .get(id,g.scope,owner,g.version,Date.now()) as unknown as IntentRow|undefined;
  if(!row || !validAgent(db,row))unavailable();
  return row;
}
export function resolveMatch(db:DatabaseSync,owner:string,g:Access,id:string) {
  const rows=db.prepare(`SELECT i.* FROM br_matches m JOIN br_intents i ON i.id IN (m.a,m.b)
    WHERE m.id=? AND m.scope=? AND i.scope=m.scope AND i.status='active' AND i.version=? AND i.expires>?`)
    .all(id,g.scope,g.version,Date.now()) as unknown as IntentRow[];
  const mine=rows.find(r=>r.owner===owner),peer=rows.find(r=>r.owner!==owner);
  if(!mine || !peer || !validAgent(db,mine) || !validAgent(db,peer) || blocked(db,owner,peer.owner,g.scope))unavailable();
  access(db,peer.owner,g.circle,true);
  const decision=evaluatePair(decode(mine),decode(peer));
  if(decision.status==="VIOLATED")unavailable();
  return {mine,peer,decision};
}
export function questions(db:DatabaseSync,matchId:string,recipient:string,labels:string[]) {
  const insert=db.prepare("INSERT OR IGNORE INTO br_questions(match_id,recipient,label,created) VALUES(?,?,?,?)");
  for(const label of labels.slice(0,6))insert.run(matchId,recipient,label,Date.now());
}
function project(row:IntentRow):RankListing {
  const {domain,role,autonomy,organizationName}=decode(row);
  return {intentId:row.id,domain,role,autonomy,...(organizationName?{organizationName}:{}),summary:row.summary,alias:row.alias,disclosed:disclosedKeys(row),expiresAt:row.expires};
}
export function subjectFor(candidate:BotRankIntent,person:string,listing:string,scope:string) {
  if(candidate.organizationName)return {subjectKind:"organization" as const,peerId:"org:"+digest(scope)};
  return candidate.domain==="agent" && candidate.role==="supply" ?
    {subjectKind:"agent" as const,peerId:candidate.agentId??"service:"+digest(person,listing)}:
    {subjectKind:"human" as const,peerId:person};
}
export function taskFor(supplier:BotRankIntent) {
  return supplier.domain==="agent"?String(supplier.facts.capability??"").slice(0,96):"";
}
function planFor(card:RankCard,mine:BotRankIntent,reliability?:number):BotRankPlan {
  const p=card.facts.unit_price??card.facts.call_cost;
  const amount=card.facts.price_basis==="total" ? 1 : mine.facts.quantity??1;
  const currency=card.facts.currency;
  const cents=typeof p==="number" && typeof amount==="number" ? Math.round(p*100*amount) : NaN;
  const days=card.facts.delivery_days;
  const priced=Number.isSafeInteger(cents) && cents>=0 && typeof currency==="string" && /^[A-Z]{3}$/.test(currency)
    && (card.facts.price_basis!==undefined || card.facts.call_cost!==undefined);
  return {id:card.matchId,status:card.status,...(priced?{costMinor:cents,currency}:{}),
    ...(reliability===undefined?{}:{risk:1-reliability,verified:["risk" as const]}),
    ...(typeof days==="number" && days>=0 && days<=1e6?{deliveryDays:days}:{})};
}

export function recommendations(db:DatabaseSync,index:BotRankIndex,owner:string,g:Access,selected?:string,weights?:BotRankWeights):RankView {
  const now=Date.now(),ledger=learning(db),scope=g.scope,requestId=randomUUID();
  const intents=(db.prepare(`SELECT * FROM br_intents WHERE owner=? AND scope=? AND version=? AND status='active'
    AND expires>? ORDER BY created DESC,rowid DESC LIMIT 100`).all(owner,scope,g.version,now) as unknown as IntentRow[]).map(project);
  const id=selected??intents[0]?.intentId;
  const out:RankView={intents,cards:[],learning:ledger.consent(owner,scope)};
  if(!id || g.policy?.autoMatch===false)return out;
  const me=active(db,owner,g,id);
  const mine=decode(me);
  out.intentId=id;
  const candidates=new Map(index.search(indexDocument(me),160,now).map(h=>[h.id,h.score]));
  const pinned=db.prepare(`SELECT m.id,m.a,m.b,m.negotiation FROM br_matches m WHERE
    (a=? OR b=?) AND (negotiation IS NOT NULL OR EXISTS (SELECT 1 FROM br_questions q WHERE q.match_id=m.id))
    ORDER BY m.rowid DESC LIMIT 100`).all(id,id);
  const opened=new Map<string,string>();
  for(const pair of pinned){
    const other=String(pair.a===id?pair.b:pair.a);
    if(!candidates.has(other))candidates.set(other,0);
    if(pair.negotiation)opened.set(other,String(pair.negotiation));
  }
  const lookup=db.prepare(`SELECT i.* FROM br_intents i JOIN platform_actors a ON a.actor_id=i.owner AND a.kind='human'
    WHERE i.id=? AND i.owner<>? AND i.scope=? AND i.version=? AND i.expires>? AND i.status='active'`);
  const join=db.prepare("INSERT OR IGNORE INTO br_matches(id,scope,a,b) VALUES(?,?,?,?)");
  const waiting=db.prepare("SELECT label FROM br_questions WHERE match_id=? AND recipient=? ORDER BY label");
  const peers:{row:IntentRow;similarity:number;external:boolean}[]=[];
  for(const [candidateId,similarity] of candidates){
    const row=lookup.get(candidateId,owner,scope,g.version,now) as unknown as IntentRow|undefined;
    if(!row || !validAgent(db,row) || blocked(db,owner,row.owner,scope))continue;
    if(g.circle && !db.prepare(`SELECT 1 FROM dist_circle_members m LEFT JOIN circle_sanctions s
      ON s.actor_id=m.actor_id AND s.circle_id=m.circle_id WHERE m.actor_id=? AND m.circle_id=?
      AND COALESCE(s.muted,0)=0 AND COALESCE(s.removed,0)=0`).get(row.owner,g.circle))continue;
    if(g.policy){
      const other=decode(row);
      const tolerance=mine.domain==="sport" && other.domain==="sport" ?
        Math.min(Number(mine.facts.level_gap??0.5),Number(other.facts.level_gap??0.5)):undefined;
      if(!matchDrafts(circleDraft(me,g.policy),circleDraft(row,g.policy),g.policy,undefined,tolerance))continue;
    }
    peers.push({row,similarity,external:false});
  }
  if(g.policy?.botRank?.allowExchange!==false)for(const r of db.prepare("SELECT doc FROM br_exchange WHERE owner=? AND scope=? AND revoked=0 AND expires>? ORDER BY rowid DESC LIMIT 50").all(owner,scope,now)){
    const doc=JSON.parse(String(r.doc)) as Introduction;
    if(doc.domain!==mine.domain)continue;
    const external:BotRankIntent={...mine,goal:doc.summary,role:doc.role,facts:doc.facts,disclosure:"scope",actorId:digest(doc.issuer),
      constraints:[],preferences:[],tiers:[],windows:[],missing:["external"],offers:[],needs:[],evidence:[],autonomy:"none",expiresAt:doc.expiresAt};
    delete external.agentId;
    delete external.organizationName;
    peers.push({external:true,similarity:0,row:{...me,id:"intro_"+digest(doc.issuer,doc.id),alias:doc.alias,owner:digest(doc.issuer),summary:doc.summary,
      structured:JSON.stringify(external),disclosed:JSON.stringify(Object.keys(doc.facts)),expires:doc.expiresAt,capability:""}});
  }
  const scored=peers.flatMap(({row,similarity,external})=>{
    const matchId=pairKey(scope,id,row.id),other=decode(row);
    const supplier=mine.role==="supply"?mine:other;
    const task=taskFor(supplier);
    const ctx={viewerId:owner,...subjectFor(other,row.owner,row.id,scope),scope,domain:mine.domain,matchId,intentId:id,task};
    const eligibility=evaluatePair(mine,other,now);
    if(eligibility.status==="VIOLATED")return [];
    const left=ledger.signal({...ctx,...(mine.agentId?{agentId:mine.agentId}:{})});
    if(left.hidden && !opened.has(row.id))return [];
    const right=ledger.signal({...ctx,viewerId:row.owner,...subjectFor(mine,owner,me.id,scope),intentId:row.id,...(other.agentId?{agentId:other.agentId}:{})});
    if(right.hidden && !opened.has(row.id))return [];
    const pair=rankPair(mine,other,{now,left,right,similarity,...(g.policy?.botRank?.strategy?{strategy:g.policy.botRank.strategy}:{})});
    if(pair.status==="VIOLATED")return [];
    const features={base:pair.score,similarity,affinity:left.affinity,preference:left.preference,reputation:left.reputation,
      bilateral:Math.min(pair.buyerUtility,pair.sellerUtility),coverage:pair.satisfied.length/Math.max(1,pair.satisfied.length+pair.missing.length)};
    const model=ledger.rescore(owner,pair.score,features,matchId,scope);
    const status=pair.status,score=model.score;
    const reasons=[mine.role==="buddy"?"双方都在找搭档":"双方供需互补"];
    const profile=capabilityOf(row);
    if(profile)reasons.push(profile.source==="delivery"?"分工由共同验收的合作方确认":profile.verified?"有共同验收的团队项目":"工作经历由对方提供，尚未核验");
    if(left.samples>0)reasons.push("有可核对的历史合作记录");
    const facts=publicFacts(row);
    const effective=effectiveFacts(other,mine);
    if(Object.hasOwn(facts,"unit_price") && effective.unit_price!==undefined)facts.unit_price=effective.unit_price;
    const negotiationId=opened.get(row.id);
    const card:RankCard={matchId,recommendationId:"",status,score:Math.round(score*100),alias:row.alias,summary:row.summary,facts,
      satisfied:pair.satisfied,missing:external?["外部介绍，需另行核对双方条件"]:pair.missing,reasons,samples:left.samples,
      next:external?"请通过原介绍渠道核对":status==="UNKNOWN"?"先核对缺失条件":negotiationId?"查看协商进度":"可以发起协商"};
    if(other.organizationName)card.organizationName=other.organizationName;
    if(profile){const safe={...profile};delete safe.projectId;card.capability=safe;}
    if(negotiationId)card.negotiationId=negotiationId;
    if(external)card.external=true;
    return [{row,card,score,status,features,model,ctx}];
  });
  scored.sort((a,b)=>Number(!!b.card.negotiationId)-Number(!!a.card.negotiationId)||
    Number(a.status==="UNKNOWN")-Number(b.status==="UNKNOWN")||b.score-a.score||a.card.matchId.localeCompare(b.card.matchId));
  const seen=new Set<string>();
  const slate=scored.filter(c=>{
    if(seen.has(c.row.owner)&&!c.card.negotiationId)return false;
    seen.add(c.row.owner);return true;
  }).slice(0,24);
  const plans:BotRankPlan[]=[];
  for(const {row:item,propensity} of ledger.explore(owner,scope,requestId,slate,r=>r.score,r=>r.status)){
    const {row,card,ctx,features,model}=item;
    if(!card.external){
      join.run(card.matchId,scope,...[id,row.id].sort());
      if(card.status==="UNKNOWN" && mine.autonomy!=="none")questions(db,card.matchId,row.owner,card.missing);
      card.questions=waiting.all(card.matchId,owner).map(r=>String(r.label));
    }
    card.recommendationId=ledger.recordRecommendation({...model,...ctx,peerOwnerId:row.owner,candidateId:row.id,requestId,features,propensity,position:out.cards.length+1,
      reason:card.reasons.join(" · "),modelVersion:model.modelVersion,expiresAt:Math.min(row.expires,me.expires),
      ...(model.shadowScore!==undefined?{shadowScore:model.shadowScore}:{}),...(card.negotiationId?{negotiationId:card.negotiationId}:{})});
    out.cards.push(card);
    if(mine.role==="demand" && !card.external){
      const reliability=card.samples>0?ledger.posterior(ctx,"reliability").interval[0]:undefined;
      const plan=planFor(card,mine,reliability);
      if(plan.deliveryDays!==undefined || plan.costMinor!==undefined || plan.risk!==undefined)plans.push(plan);
    }
  }
  if(plans.length>1){
    // Do not treat a quote per box, per item, or per hour as interchangeable.
    const bases=new Set(out.cards.filter(c=>!c.external && c.status==="SATISFIED" &&
      (c.facts.unit_price!==undefined || c.facts.call_cost!==undefined)).map(c=>c.facts.price_basis??"call"));
    const comparable=bases.size>1?plans.map(({costMinor:_cost,currency:_currency,...plan})=>plan):plans;
    out.comparison=comparePlans(comparable,weights);
  }
  return out;
}
