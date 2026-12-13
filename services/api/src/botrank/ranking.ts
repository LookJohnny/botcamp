import { computeSemanticEmbedding256, cosineSimilarity256 } from "@botcamp/content";
import type { BotRankIntent, BotRankFacts, CircleDraft, CirclePolicy } from "@botcamp/contracts";
import { effectiveFacts, evaluatePair, preferenceUtility, validField } from "./constraints.js";
import { parseIntent } from "./intent.js";

export interface PairSignal { reputation: number; affinity: number; preference: number }
export interface PairOptions {
  now?: number;
  similarity?: number;
  left?: PairSignal;
  right?: PairSignal;
  strategy?: "harmonic" | "geometric" | "minimum";
}
function clamp(n: number) { return Number.isFinite(n) ? Math.max(0,Math.min(1,n)) : 0; }
function fact(facts:BotRankFacts,key:string) {
  const v=facts[key];
  return typeof v==="number" ? v : undefined;
}
function subjectText(intent:BotRankIntent) {
  return [intent.goal,...intent.needs,...intent.offers].join(" ");
}
function utility(owner:BotRankIntent, peer:BotRankIntent, similarity:number, signal?:PairSignal) {
  const offer=effectiveFacts(peer,owner);
  const fit=preferenceUtility(owner.preferences,offer);
  const sameCity=owner.facts.city && owner.facts.city===offer.city;
  const timing=owner.windows.length && peer.windows.length;
  const load=fact(offer,"load");
  const price=fact(offer,"unit_price")??fact(offer,"call_cost");
  const latency=fact(offer,"delivery_days")??fact(offer,"latency_ms");
  const key=["product","skill","activity","industry","capability"].some(k=>owner.facts[k] && owner.facts[k]===offer[k]);
  // Cost and lead-time have meaning in the caller's units only. Without an
  // explicit reference use a neutral prior, never an implicit exchange rate.
  const reference=owner.role==="demand" ? fact(owner.facts,"unit_price")??fact(owner.facts,"call_cost") : undefined;
  const target=fact(owner.facts,"delivery_days")??fact(owner.facts,"latency_ms");
  const priceFit=price!==undefined && reference && reference>0 && owner.facts.currency===offer.currency ?
    clamp(1-price/(2*reference)):0.5;
  const speed=latency!==undefined && target && target>0 ? clamp(1-latency/(2*target)):0.5;
  const soft=owner.preferences.length ? 0.31:0.07;
  const rating=signal?.reputation??0.5;
  const availability=load===undefined ? (offer.available===true?1:0.5) : clamp(1-load/(load>1?100:1));
  const common=0.23*similarity+0.2*(key?1:0.5)+0.08*(sameCity?1:0.5)+0.08*(timing?1:0.5)
    +0.10*priceFit+0.09*speed+0.1*availability+0.07*(offer.willing===true?1:0.5)+0.05*(offer.verified===true?1:0.5);
  return clamp(soft*fit+(0.72-soft)*common+0.15*rating+0.08*(signal?.preference??0.5)+0.05*(signal?.affinity??0.5));
}
export function combineUtilities(a:number,b:number,strategy:PairOptions["strategy"]="harmonic") {
  a=clamp(a); b=clamp(b);
  if (strategy==="minimum") return Math.min(a,b);
  if (strategy==="geometric") return Math.sqrt(a*b);
  return a+b===0 ? 0 : 2*a*b/(a+b);
}
/** Utilities are internal. A client receives only coarse explanations, never peer feature values. */
export function rankPair(a:BotRankIntent,b:BotRankIntent,options:PairOptions={}) {
  const decision=evaluatePair(a,b,options.now);
  if(decision.status==="VIOLATED")return {...decision,score:0,buyerUtility:0,sellerUtility:0};
  const similarity=clamp(options.similarity??cosineSimilarity256(
    computeSemanticEmbedding256(subjectText(a)),computeSemanticEmbedding256(subjectText(b))));
  const left=utility(a,b,similarity,options.left),right=utility(b,a,similarity,options.right);
  const score=combineUtilities(left,right,options.strategy??(a.domain==="sport"?"minimum":a.domain==="investment"?"geometric":"harmonic"));
  return {...decision,score,buyerUtility:a.role==="supply"?right:left,sellerUtility:a.role==="supply"?left:right};
}

/** The legacy matcher has already enforced the circle's editable schema.
 * Apply text constraints only where a richer domain actually adds information. */
export function circleDecision(a:CircleDraft,b:CircleDraft,policy:CirclePolicy) {
  const text=[a.body,b.body].join(" ");
  const domain=policy.template==="trade" && /定制|单价|交货|交期|包装|delivery|packag|per unit|unit price|样品/iu.test(text)?"trade":
    /KV[ _-]?Cache|未曾负责|从未负责/iu.test(text)?"talent":
    /网球|tennis/iu.test(text) && /单打|双打|singles|doubles|水平差/iu.test(text)?"sport":undefined;
  if(!domain)return;
  const parse=(d:CircleDraft)=>parseIntent(d.body||d.title,{domain,role:d.kind==="supply"?"supply":d.kind==="demand"?"demand":"buddy",
    fields:Object.fromEntries(Object.entries(d.fields).filter(([k,v])=>validField(k)&&v.length<=240)),city:d.city,confirmed:true});
  const left=parse(a),right=parse(b);
  if(policy.region==="any"){
    delete left.facts.city;
    delete right.facts.city;
  }
  return rankPair(left,right);
}
