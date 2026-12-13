import { describe, expect, it } from "vitest";
import { questions } from "./botrank-offline-corpus.js";
import type { Example } from "./botrank-offline-corpus.js";
import type { BotRankDomain } from "../packages/contracts/src/botrank-intent.js";
import { parseIntent } from "../services/api/src/botrank/intent.js";
import { rankPair } from "../services/api/src/botrank/ranking.js";
import { DatabaseSync } from "node:sqlite";
import { BotRankIndex } from "../services/api/src/botrank/retrieval.js";

const now=Date.UTC(2026,11,13,12);
const bestSignal={affinity:1,preference:1,reputation:1};

function parse(p:Example,domain:BotRankDomain,actorId:string) {
  return parseIntent(p.text,{...p,domain,actorId,confirmed:true,now});
}
const pairs=questions.flatMap(q=>q.candidates.map(c=>({q,...c})));
describe("independent mixed-language decision pools",()=>{
  it.each(pairs)("$id → $expected", ({q,id,person,expected})=>{
    const a=parse(q.seeker,q.domain,q.id), b=parse(person,q.domain,id);
    const result=rankPair(a,b,{now});
    const context=q.seeker.text+" × "+person.text;
    expect(result.status,context).toBe(expected);
    expect(rankPair(b,a,{now}).status,context).toBe(expected);
    expect(rankPair(a,b,{now}),context).toEqual(result);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(1);
    if(expected==="UNKNOWN") expect(result.missing.length).toBeGreaterThan(0);
    if(expected==="VIOLATED") {
      expect(result.score).toBe(0);
      expect(result.conflicts.length).toBeGreaterThan(0);
    }
    // Neither perfect soft signals nor a synthetic 100% semantic match may
    // promote a violation or an unconfirmed criterion.
    expect(rankPair(a,b,{now,left:bestSignal,right:bestSignal,similarity:1}).status).toBe(expected);
  });

  it("retrieves every eligible peer for these small pools and invalidates expired hits",()=>{
    const db=new DatabaseSync(":memory:");
    try {
      const index=new BotRankIndex(db);
      for (const q of questions) {
        const doc=(p:Example,id:string)=>({id,ownerId:id,domain:q.domain,scope:"rank:"+q.id,
          role:p.role,expiresAt:now+60000,text:p.text});
        const peers=q.candidates.map(c=>doc(c.person,c.id));
        const seeker=doc(q.seeker,q.id);
        seeker.expiresAt+=1;
        index.putMany(peers);
        index.putMany(peers);
        const results=index.search(seeker,32,now);
        expect(results).toHaveLength(q.candidates.length);
        expect(results).toEqual(index.search(seeker,32,now));
        expect(new Set(results.map(r=>r.id))).toEqual(new Set(peers.map(p=>p.id)));
        expect(index.search(seeker,32,now+60000)).toEqual([]);
      }
    } finally {
      db.close();
    }
  });

  it("never promotes an expired intent, including the exact expiry boundary",()=>{
    for(const {q,id,person,expected} of pairs) {
      if(expected!=="SATISFIED") continue;
      const a=parse(q.seeker,q.domain,q.id);
      const b={...parse(person,q.domain,id),expiresAt:now};
      expect(rankPair(a,b,{now:now-1}).status).toBe("SATISFIED");
      expect(rankPair(a,b,{now}).status).toBe("VIOLATED");
      expect(rankPair(b,a,{now:now+1}).status).toBe("VIOLATED");
    }
  });
});
