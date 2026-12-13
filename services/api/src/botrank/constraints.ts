import type {
  BotRankConstraint, BotRankDecision, BotRankFacts, BotRankIntent, BotRankPreference,
  BotRankStatus, BotRankValue, BotRankWindow,
} from "@botcamp/contracts";

const labels: Record<string, string> = {
  role:"供需角色",time:"时间",price_if_fast:"条件单价",tiers:"阶梯报价",domain:"需求领域",
  quantity:"数量与起订量", moq:"起订量", quantity_unit:"数量单位", unit_price:"单价",
  currency:"币种", price_basis:"计价单位", delivery_days:"交期", custom_packaging:"定制包装",
  product:"产品品类", market:"目标市场", sample:"样品", format:"单双打", activity:"运动类型", level:"水平",
  city:"地点", industry:"领域", stage:"融资轮次", amount_low:"投资金额", amount_high:"投资金额",
  skill:"所需技能", responsibility:"个人贡献", verified:"能力凭证", willing:"合作意愿", start_days:"到岗时间",
  salary_low:"薪资", salary_high:"薪资", capability:"服务能力", call_cost:"调用价格", latency_ms:"延迟",
  load:"当前负载", authorized:"调用授权", quality:"质量", success_rate:"履约率", available:"可用性",
  technical:"技术能力", capacity:"可用容量", period:"结算周期",
};

export function fieldLabel(field: string) {
  return Object.hasOwn(labels,field) ? labels[field] ?? "自定义条件" : "自定义条件";
}
export function validField(key: unknown): key is string {
  return typeof key === "string" && /^[\p{L}][\p{L}\d_-]{0,62}$/u.test(key)
    && !Object.hasOwn(Object.prototype,key) && key !== "prototype";
}
function scalar(value: unknown): value is BotRankValue {
  return typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.trim().length > 0 && value.length <= 160);
}

/** Validate user-authored schemas at the trust boundary. Bounded trees keep request
 * cost independent of the number of possible alternatives after expansion. */
export function validConstraint(raw: unknown): raw is BotRankConstraint {
  let budget=128;
  function check(value:unknown, depth:number):boolean {
    if (!value || typeof value !== "object" || depth>10 || --budget<0) return false;
    const r=value as Record<string, unknown>;
    const child=(v:unknown)=>check(v,depth+1);
    switch (r.op) {
      case "and": case "or":
        return Array.isArray(r.items) && !!r.items.length && r.items.every(child);
      case "not": return child(r.item);
      case "if": return child(r.when) && child(r.then) && (r.otherwise===undefined || child(r.otherwise));
      case "in": return validField(r.field) && Array.isArray(r.values) && !!r.values.length &&
        r.values.length<=64 && r.values.every(scalar);
      case "between":
        return validField(r.field) && typeof r.low==="number" && Number.isFinite(r.low) &&
          typeof r.high==="number" && Number.isFinite(r.high) && r.low<=r.high &&
          [r.openLow,r.openHigh].every(x=>x===undefined || typeof x==="boolean");
      case "eq": return validField(r.field) && scalar(r.value);
      case "lt": case "lte": case "gt": case "gte":
        return validField(r.field) && typeof r.value==="number" && Number.isFinite(r.value);
      default: return false;
    }
  }
  return check(raw,0);
}
export function validPreference(raw:unknown):raw is BotRankPreference {
  if (!raw || typeof raw!=="object") return false;
  const row=raw as Record<string,unknown>;
  return typeof row.weight==="number" && row.weight>0 && row.weight<=100 && validConstraint(row.rule);
}

const sat="SATISFIED", bad="VIOLATED", unk="UNKNOWN";
type Test = {status: BotRankStatus; fields: string[]};
function verdict(ok:boolean):BotRankStatus { return ok ? sat : bad; }
const comparable=(v: BotRankValue)=>typeof v==="string" ? v.normalize("NFKC").toLowerCase().trim() : v;
function solve(c:BotRankConstraint, facts:BotRankFacts): Test {
  switch (c.op) {
    case "and": case "or": {
      const tests=c.items.map(item=>solve(item,facts));
      const decisive=c.op==="and" ? bad : sat;
      const status=tests.some(t=>t.status===decisive) ? decisive : tests.some(t=>t.status===unk) ? unk :
        (decisive===bad ? sat : bad);
      return { status, fields: tests.filter(t=>t.status===status).flatMap(t=>t.fields) };
    }
    case "not": {
      const child=solve(c.item,facts);
      return {...child,status:child.status===unk ? unk : verdict(child.status===bad)};
    }
    case "if": {
      const when=solve(c.when,facts);
      if (when.status===sat) return solve(c.then,facts);
      const otherwise: Test = c.otherwise ? solve(c.otherwise,facts) : {status:sat,fields:[]};
      if (when.status===bad) return otherwise;
      const then=solve(c.then,facts);
      // An unknown condition can only be ignored if both possible branches agree.
      if (then.status===otherwise.status && then.status!==unk) {
        return {status:then.status,fields:[...then.fields,...otherwise.fields]};
      }
      return when;
    }
  }
  const v=Object.hasOwn(facts,c.field) ? facts[c.field] : undefined;
  const fields=[c.field];
  if (v===undefined || !scalar(v)) return {status:unk,fields};
  if (c.op==="in") return {status:verdict(c.values.some(x=>comparable(x)===comparable(v))),fields};
  if (c.op==="eq") return {status:verdict(comparable(c.value)===comparable(v)),fields};
  if (typeof v!=="number") return {status:unk,fields};
  if (c.op==="between") return {status:verdict((c.openLow ? v>c.low : v>=c.low) && (c.openHigh ? v<c.high : v<=c.high)),fields};
  return {status:verdict(c.op==="gt" ? v>Number(c.value) : c.op==="gte" ? v>=Number(c.value) :
    c.op==="lt" ? v<Number(c.value) : v<=Number(c.value)),fields};
}
export function evaluateConstraint(rule:BotRankConstraint, facts:BotRankFacts):BotRankStatus {
  if (!validConstraint(rule)) throw new TypeError("无效的匹配条件");
  return solve(rule,facts).status;
}

/** Select only a tier the buyer qualifies for. Never let a bulk discount make
 * an ineligible order look affordable. Neither input object is mutated. */
export function effectiveFacts(candidate:BotRankIntent, requester:BotRankIntent): BotRankFacts {
  if (!candidate.tiers.length) return candidate.facts;
  const qty=requester.facts.quantity;
  const facts={...candidate.facts};
  if (typeof qty!=="number") {
    delete facts.unit_price;
    return facts;
  }
  const selected=candidate.tiers.reduce<BotRankIntent["tiers"][number]|undefined>((best,tier)=>
    tier.minimum<=qty && (!best || tier.minimum>best.minimum) ? tier : best,undefined);
  if (selected) {
    facts.unit_price=selected.unitPrice;
    facts.currency=selected.currency;
    facts.price_basis=selected.basis;
  }
  return facts;
}
export function preferenceUtility(preferences: readonly BotRankPreference[], facts:BotRankFacts): number {
  let total=0, match=0;
  for (const p of preferences) {
    if (!validPreference(p)) throw new TypeError("无效的偏好条件");
    const status=solve(p.rule,facts).status;
    total+=p.weight;
    match+=p.weight*(status===sat ? 1 : status===unk ? 0.5 : 0);
  }
  return total ? match/total : 0.5;
}

const week=7*1440;
function overlap(a:BotRankWindow,b:BotRankWindow):boolean {
  if (a.kind==="absolute" && b.kind==="absolute") return a.start<b.end && b.start<a.end;
  const minutes=(w:BotRankWindow)=>{
    // Epoch day was a Thursday. Anchor the recurring interval to Monday.
    const start=w.kind==="weekly" ? w.start-w.offsetMinutes : w.start/60000+3*1440;
    const length=w.kind==="weekly" ? w.end-w.start : (w.end-w.start)/60000;
    return {start:((start%week)+week)%week,length};
  };
  if (a.week!==undefined && b.week!==undefined && a.week!==b.week) return false;
  const x=minutes(a), y=minutes(b);
  return [-week,0,week].some(offset=>x.start<y.start+y.length+offset && y.start+offset<x.start+x.length);
}

/** Hard failures always dominate missing information. Decision labels come from
 * a closed vocabulary; neither thresholds nor free-text evidence are returned. */
export function evaluatePair(a:BotRankIntent,b:BotRankIntent,now=Date.now()): BotRankDecision {
  const results = new Map<string,BotRankStatus>();
  function record(label:string,status:BotRankStatus) {
    const previous=results.get(label);
    if (!previous || status===bad || (previous===sat && status===unk)) results.set(label,status);
  }
  const buddy=a.role==="buddy" && b.role==="buddy";
  record("供需角色",verdict(buddy || (a.role==="supply" && b.role==="demand") || (b.role==="supply" && a.role==="demand")));
  if (a.actorId && a.actorId===b.actorId) record("不同参与者",bad);
  if (a.domain!==b.domain) record("需求领域",a.domain==="custom" || b.domain==="custom" ? unk : bad);
  if (a.windows.length || b.windows.length) {
    record("时间",!a.windows.length || !b.windows.length ? unk :
      verdict(a.windows.some(l=>b.windows.some(r=>overlap(l,r)))));
  }
  function check(owner:BotRankIntent,other:BotRankIntent) {
    if (owner.expiresAt!==undefined && (!Number.isFinite(owner.expiresAt) || owner.expiresAt<=now)) record("有效期",bad);
    if (owner.facts.willing===false) record("合作意愿",bad);
    if (owner.facts.authorized===false) record("调用授权",bad);
    if (owner.facts.available===false) record("可用性",bad);
    for (const key of owner.missing) record(fieldLabel(key),unk);
    const facts=effectiveFacts(other,owner);
    for (const rule of owner.constraints) {
      const result=solve(rule,facts);
      for (const key of result.fields) record(fieldLabel(key),result.status);
    }
  }
  if(!a.constraints.length && !b.constraints.length && !a.windows.length && !b.windows.length) {
    record("具体合作条件",unk);
  }
  check(a,b);
  check(b,a);
  const keys=(status:BotRankStatus)=>Array.from(results).filter(([,v])=>status===v).map(([k])=>k).sort();
  const conflicts=keys(bad), missing=keys(unk);
  return {status:conflicts.length ? bad : missing.length ? unk : sat,satisfied:keys(sat),missing,conflicts};
}
