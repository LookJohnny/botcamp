import type { RankTrace } from "../packages/contracts/src/botrank-learning.js";
import type { BotRankStatus } from "../packages/contracts/src/botrank-intent.js";

export type Assessment = {
  id: string;
  expected: BotRankStatus;
  /** The legacy rule has only "selected" and "not selected". */
  actual: BotRankStatus | "NOT_SELECTED";
  score: number;
};

function ratio(n: number, d: number): number | null {
  return d > 0 ? n/d : null;
}

/** Macro-average query quality. For tied scores, later publication wins, then
 * candidate id. In the fixtures every seeker publishes first and each pool
 * has distinct sequential candidate publication times. */
export function quality(rows: Assessment[][], k = 3) {
  if (!Number.isSafeInteger(k) || k < 1 || !rows.length) throw new Error("Empty pool or invalid cutoff");
  const discount = (rank: number) => 1/Math.log2(rank+2);
  const relevant = (p: Assessment) => p.expected === "SATISFIED";
  let precision = 0, recall = 0, ndcg = 0, reciprocalRank = 0, queriesWithPositives = 0;
  let total = 0, hits = 0, conflicts = 0, missing = 0, shown = 0;
  let missed = 0, unsafe = 0, uncertain = 0, correct = 0, unresolved = 0;
  let visible = 0, overclaimed = 0;
  for (const pool of rows) {
    if (!pool.length || new Set(pool.map(p=>p.id)).size !== pool.length ||
      pool.some(p=>!Number.isFinite(p.score))) throw new Error("Invalid candidates");
    const sorted = pool.map((p,i)=>({...p,created:i})).filter(p=>p.actual==="SATISFIED")
      .sort((a,b)=>b.score-a.score || b.created-a.created || a.id.localeCompare(b.id));
    const top = sorted.slice(0,k);
    const found = top.filter(relevant).length;
    const positives = pool.filter(relevant).length;
    precision += found / k;
    if (positives) {
      queriesWithPositives++;
      recall += found / positives;
      const dcg = top.reduce((sum,p,i)=>sum + (relevant(p) ? discount(i) : 0),0);
      const ideal = pool.filter(relevant).slice(0,k).reduce((sum,_p,i)=>sum + discount(i),0);
      ndcg += dcg / ideal;
      const first = sorted.findIndex(relevant);
      if (first>=0) reciprocalRank += 1/(first+1);
    }
    total += pool.length;
    hits += found;
    conflicts += top.filter(p=>p.expected==="VIOLATED").length;
    missing += top.filter(p=>p.expected==="UNKNOWN").length;
    shown += top.length;
    missed += positives-sorted.filter(relevant).length;
    unsafe += sorted.filter(p=>p.expected==="VIOLATED").length;
    visible += sorted.length;
    overclaimed += sorted.filter(p=>p.expected==="UNKNOWN").length;
    uncertain += pool.filter(p=>p.expected==="UNKNOWN").length;
    unresolved += pool.filter(p=>p.expected==="UNKNOWN" && p.actual==="UNKNOWN").length;
    correct += pool.filter(p=>p.expected===p.actual).length;
  }
  return {
    queries:rows.length, k, total, hits, shown, conflicts, missing,
    precision:precision/rows.length, recall:ratio(recall,queriesWithPositives),
    ndcg:ratio(ndcg,queriesWithPositives), mrr:ratio(reciprocalRank,queriesWithPositives),
    topViolationRate:ratio(conflicts,shown), allViolationRate:ratio(unsafe,visible),
    visible, unsafe, overclaimed, missed, uncertain, unresolved,
    exactDecisions:rows.some(row=>row.some(p=>p.actual==="NOT_SELECTED")) ? null : correct,
  };
}

/** Time-gated, deduplicated *verified* events. Input is one authorized cohort
 * (both views of a match may be present). Costs are total, same-unit per match
 * from a meter, including failed attempts. An incomplete ledger yields null. */
export function outcomeMetrics(
  traces: Pick<RankTrace,"matchId"|"exposedAt"|"events">[],
  asOf: number, costs: ReadonlyMap<string,number> = new Map(), horizon = 90 * 86400_000,
) {
  if (!Number.isFinite(asOf) || !Number.isFinite(horizon) || horizon<=0) throw new Error("Invalid window");
  const groups = new Map<string, {at:number; events:RankTrace["events"]}>();
  for (const trace of traces) {
    if (!trace.matchId || !Number.isFinite(trace.exposedAt)) throw new Error("Invalid trace");
    const existing = groups.get(trace.matchId) ?? {at:trace.exposedAt,events:[]};
    existing.at=Math.min(existing.at,trace.exposedAt);
    existing.events.push(...trace.events);
    groups.set(trace.matchId,existing);
  }
  let matured=0, accepted=0, committed=0, completed=0, repeated=0, cost=0;
  for (const [id,{at,events}] of groups) {
    if (at+horizon>asOf) continue;
    matured++;
    const spend=costs.get(id);
    cost+=spend!==undefined && spend>=0 && Number.isFinite(spend) ? spend : NaN;
    const verified = events.filter(e=>e.at>=at && e.at<at+horizon &&
      (e.by==="platform" || e.by==="bilateral" || e.by==="external"));
    const had=(kind:string)=>verified.some(e=>e.kind===kind);
    if (had("accepted") || had("confirmed")) accepted++;
    if (!had("confirmed")) continue;
    committed++;
    const start=Math.min(...verified.filter(e=>e.kind==="confirmed").map(e=>e.at));
    const delivered=verified.filter(e=>e.kind==="delivered" && e.at>=start);
    if (!delivered.length || had("refunded") || had("cancelled") || had("disputed")) continue;
    completed++;
    const delivery=Math.min(...delivered.map(e=>e.at));
    if (verified.some(e=>e.kind==="repeated" && e.at>delivery)) repeated++;
  }
  return {
    matured, accepted, committed, completed, repeated,
    bilateralAcceptanceRate:ratio(accepted,matured), successfulMatchRate:ratio(completed,matured),
    taskCompletionRate:ratio(completed,committed), repeatCollaborationRate:ratio(repeated,completed),
    costPerSuccessfulMatch:Number.isFinite(cost) ? ratio(cost,completed) : null,
  };
}
