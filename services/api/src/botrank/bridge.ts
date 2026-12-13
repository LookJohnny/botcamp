import type { DatabaseSync } from "node:sqlite";
import type { RankReference } from "@botcamp/contracts";
import { digest, learning } from "./store.js";

export interface LegacyContext {
  viewerId:string;
  peerId:string;
  scope:string;
  domain:"circle"|"opportunity";
  intentId:string;
  candidateId:string;
  matchId:string;
  base:number;
  reason:string;
}
export function scoredLegacy(db:DatabaseSync,context:LegacyContext){
  const l=learning(db);
  const {scope,viewerId,base,matchId}=context;
  const signal=l.signal(context);
  if(signal.hidden)return;
  const {affinity,preference,reputation}=signal;
  const prior=Math.min(1,Math.max(0,base+0.12*(affinity-0.5)+0.12*(preference-0.5)+0.14*(reputation-0.5)));
  const features={base,affinity,preference,reputation};
  const model=l.rescore(viewerId,prior,features,matchId,scope);
  return {score:model.score,reference(position:number):RankReference{
    // The original surfaces poll repeatedly. Coalesce unchanged projections,
    // and never record a view or click just because a refresh was delivered.
    const requestId=digest("projection",matchId,String(position),context.reason,model.modelVersion,
      String(Math.floor(Date.now()/3_600_000)));
    const recommendationId=l.recordRecommendation({...context,position,features,...model,requestId});
    return {recommendationId,matchId};
  }};
}
export function contactEvent(db:DatabaseSync,owner:string,card:string,circle:string,accepted?:string) {
  const scope="circle:"+circle;
  const r=db.prepare(`SELECT id,match_id FROM botrank_recommendations WHERE viewer=? AND scope=? AND domain='circle'
    AND candidate=? AND expires>? ORDER BY exposed DESC,rowid DESC LIMIT 1`).get(owner,scope,card,Date.now());
  if(!r)return;
  if(accepted)learning(db).outcome({viewerId:owner,scope,matchId:String(r.match_id),kind:"accepted",evidenceId:accepted,source:"bilateral"});
  else learning(db).recordFeedback(owner,String(r.id),"contacted");
}
