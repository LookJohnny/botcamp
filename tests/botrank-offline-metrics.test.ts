import { describe, expect, it } from "vitest";
import type { RankEvent } from "../packages/contracts/src/botrank-learning.js";
import { questions } from "./botrank-offline-corpus.js";
import { outcomeMetrics, quality } from "./botrank-offline-metrics.js";
import type { Assessment } from "./botrank-offline-metrics.js";

describe("BotRank offline evaluation protocol",()=>{
  it("uses a fixed denominator and distinct query/peer judgments across all five domains",()=>{
    const pairs=questions.flatMap(q=>q.candidates.map(c=>JSON.stringify([q.domain,q.seeker,c.person])));
    expect(new Set(pairs).size).toBe(688);
    expect(new Set(questions.map(q=>q.domain)).size).toBe(5);
    expect(questions.every(q=>q.candidates.some(c=>c.expected==="SATISFIED"))).toBe(true);
  });

  it("penalizes an empty rank and distinguishes an explicit conflict from missing evidence",()=>{
    function row(id:string,score:number,expected:Assessment["expected"],actual:Assessment["actual"]="SATISFIED") {
      return {id,score,expected,actual};
    }
    const a=[
      row("a",5,"UNKNOWN"),row("b",3,"VIOLATED"),row("c",4,"SATISFIED"),row("d",0,"SATISFIED","VIOLATED"),
    ];
    const b=[row("a",1,"SATISFIED"),row("b",0,"VIOLATED","VIOLATED")];
    const scores=quality([a,b],3);
    expect(scores).toMatchObject({
      precision:1/3,recall:0.75,mrr:0.75,hits:2,shown:4,topViolationRate:1/4,overclaimed:1,missed:1,
    });
    expect(scores.ndcg).toBeCloseTo((1+(1/Math.log2(3))/(1+1/Math.log2(3)))/2,10);
    expect(quality([[row("v",0,"VIOLATED","VIOLATED")]])).toMatchObject({
      precision:0,ndcg:null,recall:null,mrr:null,allViolationRate:null,
    });
    expect(()=>quality([[...a,...a]])).toThrow();
    expect(()=>quality([a],0)).toThrow();
  });

  it("counts only mature, verified, correctly ordered match events, with all costs in one currency",()=>{
    const event=(kind:RankEvent["kind"],at:number,by:RankEvent["by"]="platform"):RankEvent=>({
      eventId:kind+String(at),kind,by,at,
    });
    const rows=[
      {matchId:"a",exposedAt:5,events:[event("accepted",10),event("confirmed",12),event("delivered",13),event("repeated",17)]},
      {matchId:"a",exposedAt:7,events:[event("confirmed",12),event("delivered",13)]},
      {matchId:"b",exposedAt:5,events:[event("confirmed",10),event("delivered",13),event("refunded",16)]},
      {matchId:"c",exposedAt:5,events:[event("accepted",12),event("delivered",13,"agent"),event("completed",16,"human")]},
      {matchId:"d",exposedAt:5,events:[event("accepted",4),event("confirmed",20)]},
      {matchId:"e",exposedAt:10,events:[event("confirmed",15),event("delivered",16)]},
      {matchId:"f",exposedAt:2,events:[event("delivered",3),event("confirmed",4)]},
    ];
    expect(outcomeMetrics(rows,16,undefined,11)).toMatchObject({
      matured:5,accepted:4,committed:3,completed:2,repeated:0,costPerSuccessfulMatch:null,
    });
    expect(outcomeMetrics(rows,18,new Map([["a",4],["b",3],["c",1],["d",0],["f",2]]),13)).toEqual({
      matured:5,accepted:4,committed:3,completed:1,repeated:1,bilateralAcceptanceRate:0.8,
      successfulMatchRate:0.2,taskCompletionRate:1/3,repeatCollaborationRate:1,costPerSuccessfulMatch:10,
    });
    expect(outcomeMetrics([],1)).toMatchObject({successfulMatchRate:null,taskCompletionRate:null,
      bilateralAcceptanceRate:null,repeatCollaborationRate:null,costPerSuccessfulMatch:null});
  });
});
