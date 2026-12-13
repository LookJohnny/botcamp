/**
 * Node 24, after pnpm build. Pass --legacy /path/to/built-b5c52c3
 * for the old scorer, or omit both arguments for the current one.
 * No database, secrets, network, agent calls or real user data.
 */
import { performance } from "node:perf_hooks";
import process from "node:process";
import { log } from "node:console";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { questions } from "../../tests/botrank-offline-corpus.ts";
import { quality, outcomeMetrics } from "../../tests/botrank-offline-metrics.ts";

const legacy = process.argv[2] === "--legacy";
const base = legacy ? process.argv[3] : resolve(import.meta.dirname,"../..");
if (!base) throw new Error("Pass --legacy and the built baseline root");
const fromRoot = path => import(pathToFileURL(resolve(base,path)));
const now=Date.UTC(2026,11,13,12);
const scorePool = await (legacy ? oldEngine() : newEngine());

async function oldEngine() {
  const {suggest,matchDrafts,draftEmbeddings}=await fromRoot("services/api/dist/circle-rules.js");
  const {circleMatchPresets}=await fromRoot("packages/contracts/dist/circle-presets.js");
  return q=>{
    const {policy:template,label}=circleMatchPresets.find(p=>p.label===q.preset);
    const policy={...template,city:template.region==="only" ? q.seeker.city : ""};
    const draft=p=>{
      const d=suggest(p.text,policy,label).draft;
      // Honor the same explicit role and existing preset fields on both sides.
      // matchDrafts only sees approved fields, independent of their origin.
      for (const {name} of policy.fields) {
        if (p.fields?.[name]) d.fields[name]=p.fields[name];
      }
      return {...d,kind:p.role,city:p.city ?? d.city};
    };
    const query=draft(q.seeker);
    const embed=draftEmbeddings();
    return q.candidates.map(({id,person,expected})=>{
      const result=matchDrafts(query,draft(person),policy,embed);
      return {id,expected,actual:result ? "SATISFIED" : "NOT_SELECTED",score:result?.score ?? 0};
    });
  };
}

async function newEngine() {
  const {parseIntent}=await fromRoot("services/api/dist/botrank/intent.js");
  const {rankPair}=await fromRoot("services/api/dist/botrank/ranking.js");
  return q=>{
    const parse=(p,actorId)=>parseIntent(p.text,{...p,domain:q.domain,confirmed:true,actorId,now});
    const query=parse(q.seeker,q.id);
    return q.candidates.map(({id,person,expected})=>{
      const result=rankPair(query,parse(person,id),{now});
      return {id,expected,actual:result.status,score:result.score};
    });
  };
}

// Separate candidate-budget sensitivity from the all-pairs label check.
// Only profile text authorized for this synthetic scope enters retrieval.
async function retrievalAt(limit,fullRows) {
  const {BotRankIndex}=await fromRoot("services/api/dist/botrank/retrieval.js");
  const db=new DatabaseSync(":memory:");
  try {
    const index=new BotRankIndex(db);
    let relevant=0,retained=0;
    const rows=questions.map((q,i)=>{
      const doc=(item,id)=>({id,scope:"rank:"+q.id,ownerId:"actor-"+id,domain:q.domain,role:item.role,
        text:item.text,expiresAt:now+60000});
      index.putMany(q.candidates.map(c=>doc(c.person,c.id)));
      const found=new Set(index.search(doc(q.seeker,q.id),limit,now).map(d=>d.id));
      return fullRows[i].map(pair=>{
        if (pair.expected==="SATISFIED") {
          relevant++;
          if (found.has(pair.id)) retained++;
        }
        return found.has(pair.id) ? pair : {...pair,actual:"NOT_SELECTED",score:0};
      });
    });
    return {limit,relevant,retained,recall:retained/relevant,postFilter:quality(rows)};
  } finally {
    db.close();
  }
}

// The recruiting questionnaires require individual receipts. The old matcher
// cannot consume them. Report a strictly same-input comparison separately, plus
// the removal of just this evidence. A proof-dependent yes becomes unresolved;
// independently contradicted requirements stay contradicted.
const rows=questions.map(scorePool);
const comparable=rows.filter((_,i)=>questions[i].domain!=="talent");
const withoutReceipts=questions.filter(q=>q.domain==="talent").map(q=>scorePool({
  ...q,candidates:q.candidates.map(c=>({...c,person:{...c.person,capabilities:[]},
    expected:c.expected==="SATISFIED"?"UNKNOWN":c.expected})),
}));
const domains=[...new Set(questions.map(q=>q.domain))];
const durations=[];
for (let run=0;run<10;run++) {
  for (const pool of questions) {
    const start=performance.now();
    scorePool(pool);
    durations.push(performance.now()-start);
  }
}
durations.sort((a,b)=>a-b);
const percentile=p=>durations[Math.ceil(p*durations.length)-1];
log(JSON.stringify({
  engine:legacy?"legacy":"botrank",
  sha256:createHash("sha256").update(JSON.stringify(questions)).digest("hex"),
  sameInputs:quality(comparable),
  talentWithoutReceipts:quality(withoutReceipts),
  quality:quality(rows),
  byDomain:Object.fromEntries(domains.map(d=>[d,quality(rows.filter((_,i)=>questions[i].domain===d))])),
  poolScoringMs:{observations:durations.length,p50:percentile(.50),p95:percentile(.95),p99:percentile(.99)},
  retrieval:legacy ? undefined : [await retrievalAt(32,rows),await retrievalAt(8,rows)],
  observedBusinessMetrics:outcomeMetrics([],now),
  mismatches:rows.flat().filter(r=>legacy ? (r.actual==="SATISFIED")!==(r.expected==="SATISFIED") : r.actual!==r.expected),
},null,2));
