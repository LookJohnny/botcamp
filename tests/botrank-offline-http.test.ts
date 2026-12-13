import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import type { RankAction, RankView } from "../packages/contracts/src/botrank.js";
import { questions } from "./botrank-offline-corpus.js";
import type { Example } from "./botrank-offline-corpus.js";
import type { BotRankDomain } from "../packages/contracts/src/botrank-intent.js";

/**
 * Repeat the pool experiment over a real loopback gateway, including actual
 * sessions, disclosure filtering, retrieval, recording and card projection.
 * Clients cannot mint personal verifications: the entire talent pool runs
 * without any receipts. Ground truth for those otherwise eligible applicants
 * is therefore "ask", not "fully matched".
 */
it("replays the five pools over HTTP with separate identities, no private work history, and no simulated receipts",async()=>{
  const gateway=new BotCampApiGateway({
    deploymentMode:"saas",platformDbPath:":memory:",cleanWorkspaceBootstrap:true,
    autoSeedPlatform:false,allowDevImpersonation:false,
  });
  const server=gateway.createNodeHttpServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  try {
    const address=server.address();
    if(!address || typeof address==="string") throw new Error("Missing address");
    const endpoint="http://127.0.0.1:"+address.port+"/v1/platform/botrank";
    const actor=(n:number)=>{
      const handle="botrank_trial_"+String(n);
      const {session_token:token}=gateway.platformStore.registerHumanAccount({
        handle,display_name:handle,password:randomBytes(18).toString("hex")+"!Aa1",
      });
      return async (action:RankAction)=>{
        const response=await fetch(endpoint,{
          method:"POST",redirect:"error",headers:{"content-type":"application/json",authorization:"Bearer "+token},
          body:JSON.stringify(action),
        });
        const data=await response.json() as RankView;
        expect(response.status,JSON.stringify(data).slice(0,240)).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");
        return data;
      };
    };
    const seeker=actor(0);
    const peers=Array.from({length:20},(_,i)=>actor(i+1));
    const publish=async (request:typeof seeker,domain:BotRankDomain,person:Example,alias:string)=>{
      const fields={...person.fields,...(person.city ? {city:person.city} : {})};
      const preview=await request({kind:"preview",domain,role:person.role,text:person.text,fields});
      if (!preview.draftId) throw new Error("Missing draft");
      const action:RankAction={kind:"publish",draftId:preview.draftId,confirmed:true,alias,summary:"公开的"+domain+"介绍",disclosed:[]};
      const view=await request(action);
      if (!view.intentId) throw new Error("Missing active intent");
      return {id:view.intentId,action};
    };
    const pools=new Set<string>();
    const counts={SATISFIED:0,VIOLATED:0,UNKNOWN:0};
    for (const q of questions) {
      if(!pools.has(q.domain)) {
        for(const [i,candidate] of q.candidates.entries()) {
          const request=peers[i];
          if (!request) throw new Error("Missing synthetic identity");
          await publish(request,q.domain,candidate.person,"伙伴"+String(i+1));
        }
        pools.add(q.domain);
      }
      const {id,action}=await publish(seeker,q.domain,q.seeker,"委托者"+q.id);
      const [view,repeat]=await Promise.all([seeker({kind:"list",intentId:id}),seeker(action)]);
      expect(repeat.intentId).toBe(id);
      expect(repeat.cards.map(card=>card.matchId)).toEqual(view.cards.map(card=>card.matchId));
      const cards=new Map(view.cards.map(card=>[card.alias,card]));
      expect(cards.size).toEqual(view.cards.length);
      let pass=0;
      for (const [i,candidate] of q.candidates.entries()) {
        const expected=q.domain==="talent" && candidate.expected==="SATISFIED" ? "UNKNOWN" : candidate.expected;
        counts[expected]++;
        const card=cards.get("伙伴"+String(i+1));
        if(expected==="VIOLATED") {
          expect(card,candidate.id).toBeUndefined();
          continue;
        }
        pass++;
        expect(card?.status,candidate.id).toBe(expected);
        expect(card?.facts).toEqual({});
        expect(card?.summary).toBe("公开的"+q.domain+"介绍");
        expect(card?.recommendationId).toBeTruthy();
        if(expected==="UNKNOWN")expect(card?.missing.length).toBeGreaterThan(0);
      }
      expect(view.cards).toHaveLength(pass);
      const first=view.cards[0];
      if(first) {
        const record=await seeker({kind:"trace",recommendationId:first.recommendationId});
        expect(record.trace).toMatchObject({intentId:id,matchId:first.matchId,position:1});
      }
    }
    expect(counts).toEqual({SATISFIED:132,VIOLATED:470,UNKNOWN:86});
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    await gateway.close();
  }
},60000);
