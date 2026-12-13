import {randomUUID} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {previewCapabilities, type RankAction, type RankView, type CapabilityProfile} from "@botcamp/contracts";
import {clean,invalid} from "../circle-rules.js";
import type {BotRankNegotiations} from "./negotiation.js";
import type {BotRankIndex} from "./retrieval.js";
import {denied,learning,stale,unavailable,withdraw,type IntentRow} from "./store.js";

interface Attestation {
  id:string; skill:string; contribution:CapabilityProfile["contribution"]; completed:string;
}
function certificate(row:Attestation):CapabilityProfile {
  return {source:"delivery",projectId:row.id,name:row.skill,contribution:row.contribution,completedAt:row.completed.slice(0,10),
    context:"",responsibility:"",result:"",tools:[],verified:true,confidence:0.85};
}
export function verifiedCertificate(db:DatabaseSync,owner:string,profile:CapabilityProfile) {
  const row=db.prepare("SELECT * FROM br_attestations WHERE subject=? AND id=?")
    .get(owner,clean(profile.projectId,128,"能力证明")) as unknown as Attestation|undefined;
  if(!row || row.skill!==profile.name || row.contribution!==profile.contribution)denied("请重新选择本人有效的能力证明。");
  return certificate(row);
}

type AgreementAction=Extract<RankAction,{kind:"agreements"|"agreement"|"attest"|"revokeAttestation"|"credentials"}>;
/** The private agreement inbox survives expiry and leave. It cannot open a new negotiation,
 * read a previous draft, see an unselected quote or grant membership in a circle. */
export function agreementRequest(db:DatabaseSync,talks:BotRankNegotiations,index:BotRankIndex,owner:string,a:AgreementAction):RankView{
  const out:RankView={cards:[],intents:[]};
  if(a.kind==="credentials"){
    const rows=db.prepare("SELECT * FROM br_attestations WHERE subject=? ORDER BY rowid DESC").all(owner);
    return {...out,credentials:(rows as unknown as Attestation[]).map(certificate)};
  }
  if(a.kind==="agreements"){
    const lookup=db.prepare("SELECT skill,contribution FROM br_attestations WHERE issuer=? AND match_id=?");
    out.agreements=[];
    for(const matchId of talks.agreements(owner)){
      const view=talks.agreement(owner,matchId,{op:"view"});
      const round=view?.rounds[0],terms=round?.proposals[0]?.terms;
      if(!view || !round || !terms || (view.state!=="confirmed" && view.state!=="completed"))continue;
      const issued=lookup.get(owner,matchId) as unknown as Pick<Attestation,"skill"|"contribution">|undefined;
      out.agreements.push({matchId,scope:terms.scope,state:view.state,completedByMe:view.completedByMe,at:round.at,...(issued?{issued}:{})});
    }
    return out;
  }
  const matchId=clean(a.matchId,128,"协议");
  const action=a.kind==="agreement"?a.action:{op:"view"} as const;
  if(!action || (a.kind!=="agreement" || action.op!=="view") && a.confirmed!==true)denied();
  const view=talks.agreement(owner,matchId,action);
  if(!view)unavailable();
  const row=db.prepare(`SELECT first_owner,second_owner,json_extract(session_json,'$.deliveries') deliveries
    FROM botrank_negotiations WHERE match_id=?`).get(matchId);
  if(!row)unavailable();
  const peer=String(row.first_owner===owner?row.second_owner:row.first_owner);
  if(a.kind==="agreement"){
    if(action.op==="complete" && view.state==="completed" && view.receiptHash){
      const scope=db.prepare("SELECT scope FROM br_matches WHERE id=?").get(matchId)?.scope;
      // Do not restore a revoked circle's learning history.
      if(scope)for(const viewerId of [owner,peer])learning(db).outcome({viewerId,scope:String(scope),matchId,
        kind:"delivered",negotiationId:view.negotiationId,transactionId:view.negotiationId,source:"bilateral",evidenceId:view.receiptHash});
    }
    return {...out,negotiation:view};
  }
  if(view.state!=="completed" || !view.receiptHash)stale("仅在双方验收后可出具能力证明。");
  const prior=db.prepare("SELECT * FROM br_attestations WHERE issuer=? AND match_id=?").get(owner,matchId);
  if(a.kind==="revokeAttestation"){
    if(!prior)unavailable();
    const affected=db.prepare(`SELECT * FROM br_intents WHERE owner=? AND status IN ('draft','active') AND
      CASE WHEN capability<>'' THEN json_extract(capability,'$.source')='delivery' AND json_extract(capability,'$.projectId')=? ELSE 0 END`)
      .all(peer,String(prior.id));
    for(const item of affected)withdraw(db,index,item as unknown as IntentRow);
    db.prepare("DELETE FROM br_attestations WHERE id=? AND issuer=?").run(String(prior.id),owner);
    return {...out,notice:"已撤销证明，使用该证明的匹配已撤回。"};
  }
  const skill=clean(a.skill,100,"能力");
  const scope=view.rounds[0]?.proposals[0]?.terms.scope??"";
  if(!previewCapabilities(scope).some(c=>c.name===skill) || !["individual","agent","team","participant"].includes(a.contribution))
    invalid("只能确认已验收范围内的能力与真实分工。");
  if(prior && (prior.skill!==skill || prior.contribution!==a.contribution))stale("请先撤销原证明。");
  const completed=(JSON.parse(String(row.deliveries)) as string[]).sort().at(-1);
  if(!completed)unavailable();
  if(!prior)db.prepare("INSERT INTO br_attestations(id,match_id,issuer,subject,skill,contribution,receipt,completed) VALUES(?,?,?,?,?,?,?,?)")
    .run(randomUUID(),matchId,owner,peer,skill,a.contribution,view.receiptHash,completed);
  return {...out,notice:"已向对方出具本次合作的能力证明。"};
}
