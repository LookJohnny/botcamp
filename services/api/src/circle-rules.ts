import { API_ERROR_CODES, BotCampApiError, type CircleDraft, type CircleHubView, type CirclePolicy } from "@botcamp/contracts";
import { computeSemanticEmbedding256, cosineSimilarity256, evaluateStewardAdmissionAndQuality, fastEnrichPost } from "@botcamp/content";
import { ratingGap } from "./botrank/intent-domains.js";
import { inferIntent, inferField } from "./circle-intent.js";
import { matchesRange, validRange } from "./circle-range.js";
import { activityFromText, normalizeActivity } from "./circle-activities.js";
import { extractBlacklistFromRules } from "./distribution-service.js";

export function invalid(message: string): never {
  throw new BotCampApiError(API_ERROR_CODES.VALIDATION_FAILED, 400, message);
}
export function clean(raw: unknown, limit: number, field: string, optional = false): string {
  if (typeof raw !== "string" || raw.includes("\0") || raw.trim().length > limit || (!optional && !raw.trim())) {
    invalid("请检查" + field + "，最多 " + limit + " 个字符。");
  }
  return raw.trim();
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
export const cityKey = (s: string) => normalize(s).replace(/市$/,"");

// The paired age fields describe one adult and their preferred age interval.
// Bare ages are also accepted. Do not interpret currencies or durations as ages.
function adultAge(value:string, self:boolean):string {
  const text=value.normalize("NFKC").trim();
  const age=/^(\d{2,3})\s*岁?(?:\s*[-–—~至到]\s*(\d{2,3})\s*岁?|(以上|以下|\+))?$/.exec(text);
  if (!age || Number(age[1])<18 || (self && (age[2] || age[3]))) {
    invalid(self ? "请填写年满 18 岁的本人年龄，例如 30岁。" : "请填写成年人的期望年龄范围，例如 28-32岁。");
  }
  return (age[2] ? age[1]+"-"+age[2] : age[1])+"岁"+(age[3] ?? "");
}

export function parseDraft(raw: CircleDraft, policy: CirclePolicy): CircleDraft {
  if (!raw || !policy.kinds.includes(raw.kind)) invalid("请选择本圈允许的发布类型。");
  const title = clean(raw.title,90,"标题");
  const body = clean(raw.body,2000,"正文",true);
  const city = clean(raw.city,32,"城市",true);
  if (policy.region === "only" && cityKey(policy.city) !== cityKey(city)) {
    invalid("本圈只接受发生活动或履约地点为" + policy.city + "的内容，请确认地点。");
  }
  if (!raw.fields || typeof raw.fields !== "object" || Array.isArray(raw.fields) ||
      Object.keys(raw.fields).some(key => !policy.fields.some(f => f.name === key))) invalid("发布字段已变更，请重新核对。");
  const fields: Record<string,string> = {};
  const agePair=policy.fields.some(f=>f.match==="range" && (
    (f.name==="本人年龄" && f.counterpart==="期望年龄") || (f.name==="期望年龄" && f.counterpart==="本人年龄")
  ));
  for (const field of policy.fields) {
    const value = Object.hasOwn(raw.fields,field.name) ? raw.fields[field.name] : "";
    let label = clean(value,100,field.name,raw.kind === "discussion" || !field.required);
    if (label && agePair && (field.name==="本人年龄" || field.name==="期望年龄")) {
      label=adultAge(label,field.name==="本人年龄");
    }
    if (label && (field.match==="range" || policy.fields.some(f=>f.match==="range" && f.counterpart===field.name)) &&
        !validRange(label)) {
      invalid("请核对"+field.name+"，填写单个数值或从小到大的区间，并注明一致的单位，例如 10-20小时。");
    }
    if (label) fields[field.name] = label;
  }
  return {kind:raw.kind,title,body,city,fields};
}

export function reviewDraft(draft: CircleDraft, policy: CirclePolicy, name: string): string {
  if (!policy.moderate) return "";
  const text = [draft.body,...Object.values(draft.fields)].join("\n");
  const audit = evaluateStewardAdmissionAndQuality({
    title:draft.title, body:text, content_modality:draft.kind === "buddy" ? "demand" :
      draft.kind === "discussion" ? "story" : draft.kind, has_media_or_artifact:false, circle_title:name,
    steward_rules_zh:policy.rules, steward_blacklist:extractBlacklistFromRules(policy.rules),
  });
  if (audit.admission !== "admitted") return audit.steward_audit_note_zh || "请管理员复核内容";
  const terms = /(?:屏蔽词|禁用词)[：:]([^\n。;；]+)/.exec(policy.rules)?.[1]?.split(/[、,，]/) ?? [];
  if (terms.some(t => t.trim() && normalize(draft.title + text).includes(normalize(t)))) return "含圈规限制的词语，等待管理员复核。";
  return "";
}

const datePattern = /(?:(?:本|下|这)?(?:周|星期|礼拜)[一二三四五六日天末]|\d{1,2}月\d{1,2}[日号])/;
const partPattern = /(?:上午|下午|傍晚|晚上|中午|早上|早晨|晚间)/;
const hourPattern = /(?:\d{1,2}|[一二两三四五六七八九十]{1,3})/;
const clockPattern = hourPattern.source + /(?:(?:点|时)(?:半|\d{1,2}分?)?|[:：]\d{2})/.source;
const spanPattern = "(?:" + clockPattern + "|" + hourPattern.source + ")" +
  /[-~～—至到]/.source + partPattern.source + "?(?:" + clockPattern + "|" + hourPattern.source + ")";
const scheduleHint = new RegExp(datePattern.source + partPattern.source + "?(?:" + spanPattern + "|" + clockPattern + ")?");
const minimum = /(?:起订量?|最低订购量|MOQ)\s*[:：]?\s*(\d+(?:\.\d+)?\s*[万千]?\s*(?:件|套|个|箱|只|双|台)?)|(\d+(?:\.\d+)?\s*[万千]?\s*(?:件|套|个|箱|只|双|台)?)\s*起订/gi;

const hints: Record<string,RegExp> = {
  "水平": /(?:水平\s*)?([0-7]\.[05]|初级|中级|高级|新手|入门|进阶|高手)/,
  "目标市场": /北美|欧盟|欧洲|东南亚|中东|南美|非洲|南亚|日本|美国|英国|澳洲|全球/,
  "品类": /保温杯(?!盖|套|刷|袋|配件|垫)|家居用品|服装|鞋帽|电子元器件|玩具|箱包|陶瓷|包装盒|家具|灯具/,
  "数量": /(?:采购|数量|订购|需要)?\s*(\d+(?:\.\d+)?\s*[万千]?\s*(?:件|套|个|箱|只|双|台))/,
  "交期": /(\d+\s*(?:天|周|个月))内?(?:交付|交货|出货|发货)/,
  "认证": /\b(?:CE|FDA|ISO\s?\d{4,5}|RoHS|BSCI|FCC)\b/i,
};

/** Extract only current-input evidence. Ambiguities stay in a draft for its author's review. */
export function suggest(raw: unknown, policy: CirclePolicy, name: string): NonNullable<CircleHubView["suggestion"]> {
  const body = clean(raw,2000,"要整理的内容");
  const title = body.split(/[。\n！!？?]/).find(t => t.trim())?.trim().slice(0,60) || body.slice(0,60);
  const enriched = fastEnrichPost({post_id:"draft",author_actor_id:"self",title,body,now_ms:Date.now()});
  const inferred = inferIntent(body,enriched.content_modality);
  const kind = policy.kinds.includes(inferred) ? inferred :
    policy.kinds.includes("discussion") ? "discussion" : policy.kinds[0] ?? "discussion";
  const city = enriched.geo_city ?? (policy.region === "only" ? policy.city : "");
  const fields: Record<string,string> = {};
  const missing: string[] = [];
  const warnings: string[] = [];
  const minima = [...body.matchAll(minimum)];
  const moq = minima[0];
  const times = [...body.replace(/\s+/g,"").matchAll(new RegExp(scheduleHint,"g"))].map(m=>m[0]);
  const parts = body.split(/[\n，,。;；]+/);
  for (const field of policy.fields) {
    const key = field.name;
    const named = parts.map(s => s.trim()).filter(s => s.startsWith(key + "：") || s.startsWith(key + ":"));
    if (named.length>1 || (key==="起订量" && minima.length>1)) {
      warnings.push(key + "有多个候选值，请核对原文后手动填写。");
      if (field.required && kind !== "discussion") missing.push(key);
      continue;
    }
    const source = key === "数量" ? body.replace(minimum," ") : body;
    const match = Object.hasOwn(hints,key) ? hints[key]?.exec(source) : undefined;
    const inferredValue = key === "起订量" ? moq?.[1] ?? moq?.[2] :
      key === "活动" ? activityFromText(body) :
      key === "时间" ? times.join("、") : key === "片区" ? enriched.geo_district :
      match?.[1] ?? match?.[0] ?? inferField(key,parts,city);
    const value = (named[0] ? named[0].slice(key.length+1) : inferredValue)?.trim();
    if (value && value.length<=100) fields[key] = value;
    else {
      if (value) warnings.push(key + "超过 100 字，请核对原文后手动填写。");
      if (field.required && kind !== "discussion") missing.push(key);
    }
  }
  const draft = {kind,title,body,city,fields};
  const note = reviewDraft(draft,policy,name);
  if (note) warnings.push(note);
  if (inferred !== kind) warnings.push("请核对发布类型，当前圈子不支持自动识别的类型。");
  if (policy.region === "only" && (!enriched.geo_city || cityKey(city) !== cityKey(policy.city))) {
    warnings.push("请确认活动或履约地点为" + policy.city + "。");
  }
  return {draft,missing,warnings,method:"local-rules"};
}

type Slot = { days:string[]; start:number; end:number };
const periods = new Map<string, [number,number]>([
  ["上午",[5,12]], ["中午",[12,13]], ["下午",[13,18]], ["傍晚",[18,19]], ["晚上",[19,24]],
]);

function clockMinutes(value: string, period: string): number | undefined {
  const clock = /^(\d{1,2}|[一二三四五六七八九十]{1,3})(?:(?:点|时|:)(半|\d{1,2})?分?)?$/.exec(value);
  if (!clock?.[1]) return;
  const digits = "零一二三四五六七八九";
  const [tens,ones] = clock[1].split("十");
  let hour = /^\d+$/.test(clock[1]) ? Number(clock[1]) :
    ones === undefined ? digits.indexOf(clock[1]) :
      (tens ? digits.indexOf(tens) : 1)*10 + (ones ? digits.indexOf(ones) : 0);
  const minute = clock[2] === "半" ? 30 : Number(clock[2] ?? 0);
  if (["下午","傍晚","晚上","中午"].includes(period) && hour > 0 && hour < 12) hour += 12;
  if (hour<0 || hour>23 || minute>=60) return;
  return hour*60 + minute;
}

// Decode a single date and a half-open time range. Bare weekdays mean this week.
const timeSlot = new RegExp("^(" + datePattern.source + ")(" + partPattern.source + ")?(.*)$");
const endClock = new RegExp("^(" + partPattern.source + ")?(.+)$");
function slot(value:string): Slot | undefined {
  const parsed = timeSlot.exec(value);
  if (!parsed?.[1]) return;
  const date = parsed[1].replace(/^本/,"").replace(/号$/,"日");
  const days = date.endsWith("末") ? ["六","日"].map(day=>date.slice(0,-1)+day) : [date];
  const period = parsed[2] ?? "";
  if (!parsed[3]) {
    const [from,to] = periods.get(period) ?? [0,24];
    return {days, start:from*60, end:to*60};
  }
  const parts = parsed[3].split(/[-~—至到]/);
  if (parts.length>2 || !parts[0]) return;
  const start = clockMinutes(parts[0],period);
  if (start===undefined) return;
  if (parts.length===1) return {days,start,end:start+1};
  const last = endClock.exec(parts[1] ?? "");
  const end = last?.[2] ? clockMinutes(last[2],last[1] ?? period) : undefined;
  return end!==undefined && end>start ? {days,start,end} : undefined;
}

function matchesTime(a:string,b:string): boolean {
  const slots = (v:string) => v.replace(/星期|礼拜/g,"周").replace(/周天/g,"周日").replace(/这周/g,"本周")
    .replace(/早上|早晨/g,"上午").replace(/晚间/g,"晚上").replace(/两点/g,"二点").split(/[、,，/或]/).filter(Boolean);
  return slots(a).some(left=>slots(b).some(right=>{
    if (left===right) return true;
    const x=slot(left), y=slot(right);
    return !!x && !!y && x.days.some(d=>y.days.includes(d)) && x.start<y.end && y.start<x.end;
  }));
}

function level(value:string) {
  if (/^[0-7](?:\.[05])?$/.test(value)) return {unit:"rating",value:Number(value)};
  const tier = [["入门","新手","初级"],["中级","进阶"],["高级","高手"]].findIndex(group=>group.includes(value));
  return tier<0 ? undefined : {unit:"tier",value:tier};
}

function quantity(value: string | undefined) {
  const m = /^(\d+(?:\.\d+)?)\s*([万千]?)\s*(件|个|台|箱|只|套|双)?$/.exec(value?.trim() ?? "");
  return m ? {count:Number(m[1])*(m[2]==="万"?10000:m[2]==="千"?1000:1),unit:m[3]} : null;
}

// One cache per publish or rule rebuild. Never retain listing text across requests.
export function draftEmbeddings() {
  const cache = new WeakMap<CircleDraft,Float32Array>();
  return (draft:CircleDraft) => {
    let vector = cache.get(draft);
    if (!vector) {
      vector = computeSemanticEmbedding256(draft.title+" "+draft.body);
      cache.set(draft,vector);
    }
    return vector;
  };
}

/** Both inputs have already been restricted to active members of the same circle. */
export function matchDrafts(a: CircleDraft,b: CircleDraft,policy: CirclePolicy,embed=draftEmbeddings(),ratingLimit?:number) {
  if (!policy.autoMatch || !policy.kinds.includes(a.kind) || !policy.kinds.includes(b.kind)) return null;
  const buddy = (a.kind==="buddy" && (b.kind==="buddy" || b.kind==="event")) || (a.kind==="event" && b.kind==="buddy");
  const trade = (a.kind==="supply" && b.kind==="demand") || (a.kind==="demand" && b.kind==="supply");
  if (!trade && !buddy) return null;
  if (policy.region==="only" && [a,b].some(d=>cityKey(d.city)!==cityKey(policy.city))) return null;
  const reasons = [buddy ? "同圈约伴" : "供需互补"];
  let score = 52;
  if (policy.region!=="any" && a.city && cityKey(a.city)===cityKey(b.city)) {
    score+=12;
    reasons.push("同城 · "+a.city);
  }
  if (trade) {
    const [supply,demand] = a.kind==="supply" ? [a,b] : [b,a];
    const min=quantity(supply.fields["起订量"]),order=quantity(demand.fields["数量"]);
    if (min && order) {
      if ((min.unit && order.unit && min.unit!==order.unit) || order.count<min.count) return null;
      reasons.push("达到起订量");
      score+=6;
    }
  }
  let agreements=0;
  for (const f of policy.fields) {
    const read = (draft:CircleDraft, name:string) =>
      Object.hasOwn(draft.fields,name) ? draft.fields[name]?.trim() ?? "" : "";
    const left=read(a,f.name), right=read(b,f.name);
    if (f.required && (!left || !right)) return null;
    if (f.match==="display" || !left || !right) continue;
    if (f.counterpart) {
      const agrees=(actual:string, wanted:string) => f.match==="range" ? matchesRange(actual,wanted) :
        !!wanted && normalize(actual)===normalize(wanted);
      if (!agrees(left,read(b,f.counterpart)) || !agrees(right,read(a,f.counterpart))) return null;
      agreements++;
      score+=15;
      reasons.push(f.name+"与"+f.counterpart+"双向相符");
      continue;
    }
    if (f.match==="range") {
      if (!matchesRange(left,right)) return null;
      agreements++;
      score+=10;
      reasons.push(f.name+"区间相符");
      continue;
    }
    const canonical = buddy && f.name==="活动" ? normalizeActivity : normalize;
    const x=canonical(left), y=canonical(right);
    const timing = f.name==="时间";
    let same = x===y || (timing && matchesTime(x,y));
    let near = false;
    if (buddy && f.name==="水平") {
      const left=level(x), right=level(y);
      if (left && right && left.unit===right.unit) {
        const gap=Math.abs(left.value-right.value);
        same=gap===0;
        // A preference defaults to half a level. Both people must explicitly
        // allow a larger gap. An exact circle rule is never relaxed.
        const tolerance=left.unit==="rating" ? ratingLimit??Math.min(Number(ratingGap(a.body)??0.5),Number(ratingGap(b.body)??0.5)) : 0;
        near=!same && f.match==="prefer" && gap<=tolerance;
        if (!same && !near) return null;
      }
    }
    if (!same && !near && (f.match==="exact" || timing)) return null;
    if (same || near) {
      agreements++;
      score+=f.match==="exact" ? 10 : 5;
      reasons.push(f.name + (same ? "相符" : "相近"));
    }
  }
  const similarity = cosineSimilarity256(embed(a),embed(b));
  if (!agreements && similarity<0.15) return null;
  return {score:Math.min(99,score + Math.round(10*Math.max(0,similarity))), reasons};
}
