import type { V55Project } from "@botcamp/contracts";
import { collaborationFor } from "./a2a/v55-projects.js";
import { botRankFor } from "./botrank/service.js";
import { resolveMatch } from "./botrank/recommend.js";
import { access, decode, digest } from "./botrank/store.js";
import type { PlatformStore } from "./platform-store.js";

export type TargetTool = "project.review" | "botrank.delegate";
export type Pins = Partial<Record<TargetTool, string>>;
type Target = {tool:TargetTool; label:string; pin:string};

function projectPin(p: V55Project) {
  return digest(p.id,p.round+"",p.artifact?.version+"",p.artifact?.hash ?? "");
}

/** Enumerate through the same owner and block filters as the workbench.
 * The capability refers only to the current merged document, never to a
 * thread, input draft, old version, side prompt or granted model. */
function reviewable(store:PlatformStore, owner:string) {
  return collaborationFor(store).home(owner).projects.filter(p=>
    p.artifact && (p.phase==="review" || p.phase==="delivered"));
}

function relayable(store:PlatformStore, owner:string) {
  const db=botRankFor(store).db;
  // The consent selector is only a hint. The actual send goes through
  // BotRankService and checks both parties, policy, turn, version and budget.
  const rows=db.prepare(`SELECT m.id,m.scope,n.version,n.session_json,p.policy_json,n.first_owner
    FROM botrank_private_policies p
    JOIN botrank_negotiations n ON n.negotiation_id=p.negotiation_id
    JOIN br_matches m ON m.id=n.match_id AND m.negotiation=n.negotiation_id
    WHERE p.actor_id=? AND (n.first_owner=? OR n.second_owner=?)
    AND json_extract(n.session_json,'$.state')='open'
    ORDER BY n.match_id LIMIT 100`).all(owner,owner,owner);
  return rows.flatMap(row=>{
    const matchId=String(row.id), version=Number(row.version);
    const scope=String(row.scope);
    const circleId=scope.startsWith("circle:")?scope.slice(7):undefined;
    const terms=JSON.parse(String(row.policy_json)) as {alternatives?:unknown[]};
    const session=JSON.parse(String(row.session_json)) as {
      expiresAt:string; approvals:unknown[]; rounds:{side:number}[]; maxRounds:number;
    };
    if(!terms.alternatives?.length || !(Date.parse(session.expiresAt)>Date.now()) ||
       session.approvals.some(Boolean) || session.rounds.length>=session.maxRounds ||
       session.rounds.at(-1)?.side===(row.first_owner===owner?0:1))return [];
    try {
      const g=access(db,owner,circleId,true);
      if(g.scope!==scope)return [];
      const {mine,peer,decision}=resolveMatch(db,owner,g,matchId);
      if(decode(mine).autonomy!=="propose" || decision.status!=="SATISFIED")return [];
      const pin=digest(matchId,String(version),scope,String(row.policy_json));
      const label=[g.title ?? "本站成员",mine.summary,peer.alias,peer.summary,"v"+version,matchId.slice(-6)].join(" · ");
      return [{matchId,version,pin,label,circleId}];
    } catch {return [];}
  });
}

export function targets(store:PlatformStore,owner:string,scopes:readonly string[]):Target[] {
  const out:Target[]=[];
  if(scopes.includes("project.review")){
    for(const p of reviewable(store,owner)) {
      out.push({tool:"project.review",pin:projectPin(p),label:
        [p.title,p.peerName,"v"+p.artifact?.version,p.artifact?.hash.slice(0,10)].join(" · ")});
    }
  }
  if(scopes.includes("botrank.delegate")){
    for(const {label,pin} of relayable(store,owner))out.push({tool:"botrank.delegate",label,pin});
  }
  return out;
}

export async function pinnedAction(store:PlatformStore,owner:string,tool:TargetTool,pin:string|undefined,alive:()=>boolean) {
  if(!pin || !alive())throw Error("No authority");
  if(tool==="project.review"){
    const p=reviewable(store,owner).find(item=>projectPin(item)===pin);
    if(!p?.artifact)throw Error("Revision unavailable");
    const {version,hash,text,mineAccepted,peerAccepted}=p.artifact;
    return {phase:p.phase,version,hash,text,mineAccepted,peerAccepted,needsReview:p.phase==="review"&&!mineAccepted};
  }
  const offer=relayable(store,owner).find(item=>item.pin===pin);
  if(!offer)throw Error("Authorization changed");
  const {negotiation}=await botRankFor(store).request(owner,{
    kind:"negotiate",circleId:offer.circleId,matchId:offer.matchId,
    action:{op:"delegate",version:offer.version},
  },alive,true);
  if(!negotiation)throw Error("Could not relay");
  // Never disclose reserves, alternative prices or another participant's messages.
  return {status:"tentative_sent",version:negotiation.version,formal:false};
}
