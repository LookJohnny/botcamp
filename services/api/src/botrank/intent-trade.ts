import type { BotRankConstraint, BotRankPriceTier } from "@botcamp/contracts";
import { booleanValue, currency, durationDays, inequality, type IntentReader, magnitude, negative } from "./intent-language.js";

const item=/(\d+(?:\.\d+)?)\s*([百千万k]?)\s*(个|件|只|箱|盒|套|双|千克|公斤|克|吨|kg|kilograms?\b|grams?\b|tonnes?\b|tons?\b|g\b|t\b|pcs?\b|units?\b|pieces?\b|box(?:es)?\b|cartons?\b|packs?\b|pairs?\b|sets?\b|(?=(?:insulated|vacuum|thermal|stainless|flasks?|bottles?|tumblers?)\b))/gi;
const min=/起订|最小(?:订购|订单|采购)|最低(?:订单|采购|订购|订货)|\bmoq\b|minimum order/i;
const capacity=/库存|产能|最多可供|最多供应|现货|stock|capacity|up to/i;
const dayPattern=/(\d+(?:\.\d+)?)\s*(天|日(?!期)|周|星期|小时|days?\b|weeks?\b|hrs?\b|hours?\b)/gi;
const money=/(?:(?:CNY|USD|RMB|EUR|JPY|GBP|人民币|[¥$€£])\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:美元|人民币|美金|欧元|英镑|日元|元|CNY|USD|RMB|EUR|JPY|GBP))/gi;
export function priceMatches(s:string) { return [...s.matchAll(money)]; }
/** Canonical spelling only; never convert a price implicitly when agreeing terms. */
export function normalizeTradeUnit(raw:string):string {
  const s=raw.normalize("NFKC").trim().toLowerCase().replace(/^(?:每|per\s+)/,"");
  if(/^(?:kg|公斤|千克|kilograms?)$/.test(s))return "kg";
  if(/^(?:克|g|grams?)$/.test(s))return "g";
  if(/^(?:吨|t|tonnes?|tons?)$/.test(s))return "t";
  if(/^(?:箱|箱装|box|boxes|cartons?)$/.test(s))return "box";
  if(/^(?:套|sets?)$/.test(s))return "set";
  if(/^(?:双|pairs?)$/.test(s))return "pair";
  if(/^(?:包|盒|packs?|packages?)$/.test(s))return "pack";
  if(/^(?:次|次调用|调用|calls?|requests?)$/.test(s))return "call";
  if(/^(?:小时|时|hrs?|hours?)$/.test(s))return "hour";
  if(/^(?:分钟|分|mins?|minutes?)$/.test(s))return "minute";
  if(/^(?:个|件|只|pcs?|pieces?|units?|each|items?|bottles?|flasks?|tumblers?)$/.test(s))return "pcs";
  return s;
}
function unit(s:string) {
  const canonical=normalizeTradeUnit(s);
  return ["g","t"].includes(canonical) ? "kg" : canonical || "pcs";
}
function convert(n:number,u:string) {
  return normalizeTradeUnit(u)==="g" ? n/1000 : normalizeTradeUnit(u)==="t" ? n*1000 : n;
}
function priceBasis(s:string,fallback:string) {
  if(/(?:总价|总预算|总额|整单|预算上限|总计|total price|total budget|lump sum)/i.test(s)) return "total";
  const basis=/(?:每|\/|per\s+)\s*(?:一)?(千克|公斤|件|个|克|套|双|箱|盒|包|只|吨|kg|kilogram|grams?|g\b|tonne|ton|t\b|box|carton|item|piece|pair|set|pc|unit|pack)/i.exec(s)?.[1];
  return basis ? unit(basis) : fallback;
}
function tierFrom(text:string, fallback:string):BotRankPriceTier|undefined {
  const qty=/(?:满|from\s+)?(\d+(?:\.\d+)?\s*[百千万k]?)(?:\s*[件个只]|\s*(?:pcs|units)\b)(?:以上|及以上|起(?!订)|\+|以上按|及以上按|以上单价|及以上单价)/i.exec(text);
  const quote=priceMatches(text)[0];
  if(!qty || !quote) return;
  const minimum=magnitude(qty[1] ?? "");
  if(!(minimum>0)) return;
  return {minimum,unitPrice:Number(quote[1] ?? quote[2]),currency:currency(quote[0]),basis:priceBasis(text,fallback)};
}
const products:Array<[string,RegExp]>=[
  ["保温杯",/保温杯(?!套|刷|袋|垫|配件|盖)|(?:insulated|thermal|vacuum|thermos)(?:[- ](?:steel|water|stainless|travel|coffee|vacuum|insulated))*[- ](?:bottles?|tumblers?|jugs?|mugs?|flasks?)|\bthermos(?:es)?\b/i],
  ["陶瓷杯",/陶瓷杯|ceramic mugs?/i],["包装盒",/包装盒|packaging boxes/i],["纸杯",/纸杯|paper cups?/i],
  ["钢材",/钢材|steel bars?/i],["咖啡豆",/咖啡豆|coffee beans/i],["玩具",/玩具|\btoys?\b/i],
  ["电子元器件",/电子元器件|electronic components/i],["灯具",/灯具|light fixtures?/i],
];
const markets: Array<[string,RegExp]>= [
  ["北美",/北美|north america/i],["欧洲",/欧洲|europe/i],["美国",/美国|USA\b|United States/i],
  ["东南亚",/东南亚|Southeast Asia/i],["欧盟",/欧盟|\bEU\b/i],["中东",/中东|middle east/i],
];
function product(r:IntentReader) {
  for(const [key,keys,aliases] of [["product",["product","品类","商品"],products],["market",["market","目标市场"],markets]] as const){
    const field=r.field(...keys);
    const source=field || r.text;
    const canon=aliases.find(([,re])=>re.test(source));
    if(canon) r.put(key,canon[0],source.match(canon[1])?.[0] ?? source);
    else if(field) {
      const value=key==="market" ? field.replace(/^.{0,24}(?:销往|销至|面向|出口到|出口至|目标市场为|targeting\s+)/i,"") : field;
      if(value) r.put(key,value,field);
    }
    else if(key==="product") {
      const raw=/(?:采购|求购|供应|订购)\s*(?:\d+\s*[千万百]?\s*(?:个|件|只|套|盒|双|公斤|千克|吨|箱))?([\p{L}][\p{L}\d -]{1,22})(?=[,\n。；;]|$)/u.exec(source)?.[1];
      if(raw) r.put(key,raw.trim(),raw);
    }
    if(key==="product" || r.demand) r.eq(key);
  }
}

function quantities(r:IntentReader) {
  const declared=r.field("quantity_unit","数量单位");
  const fromText=(raw:string,key:string,explicit=false)=>{
    const found=Array.from(raw.matchAll(item))[0];
    const n=found ? magnitude((found[1] ?? "")+(found[2] ?? "")) : magnitude(raw);
    const u=declared ?? found?.[3] ?? "pcs";
    const qty=convert(n,u);
    if(!(qty>0) || (unit(u)==="pcs" && !Number.isSafeInteger(qty))){
      r.missing(key);
      return;
    }
    r.put(key,qty,raw,explicit);
    r.put("quantity_unit",unit(u),raw,explicit);
  };
  for(const s of r.parts) {
    if(tierFrom(s,"pcs")) continue;
    // A trailing per-piece price such as 22元一个 is not an order for one.
    const pricedUnit=/(?:人民币|美元|元|CNY|USD)\s*1(?:个|件|只|套|盒|箱|双)(?!起订)/i;
    const amount=s.replace(pricedUnit,"").match(item)?.[0];
    if(amount) {
      const key=min.test(s) ? "moq" : !r.demand && capacity.test(s) ? "capacity" : "quantity";
      fromText(s.replace(pricedUnit,""),key);
    } else if(min.test(s)) {
      const m=/(?:起订量?|MOQ|minimum order)[:\s]*(\d+\s*[千万k]?)/i.exec(s)?.[1];
      if(m) fromText(m,"moq");
    }
  }
  for(const [key,label] of [["quantity","数量"],["moq","起订量"],["capacity","产能"]] as const){
    const raw=r.field(key,label);
    if(raw) fromText(raw,key,true);
  }
  if(r.demand) {
    if(typeof r.facts.moq==="number") r.numeric("moq","lte",r.facts.moq);
  } else {
    if(typeof r.facts.moq==="number") r.numeric("quantity","gte",r.facts.moq);
    if(typeof r.facts.capacity==="number") r.numeric("quantity","lte",r.facts.capacity);
    r.eq("quantity_unit");
  }
}

function flags(r:IntentReader) {
  for(const [key,label,re] of [
    ["custom_packaging","定制包装",/定[制做](?:化|包装|外包装)?|客制化包装|custom(?:i[sz]ed)?[- ](?:packing|packaging|boxes)|customi[sz]ation/i],
    ["sample","样品",/样品|打样|寄样|样件|\bsamples?\b/i],
  ] as const) {
    for(const s of r.parts.filter(x=>re.test(x))){
      if(/是否|尚未|未知|待定|未确认|未说明|待确认|unknown|unspecified|not (?:yet )?specified/i.test(s)){
        if(r.demand) r.missing(key);
        continue;
      }
      if(r.demand && /不要求|无需|不需要|非必须|不强制|可选|也可(?:以)?$|not required|optional/i.test(s)) {
        r.withdraw(key,s);
        continue;
      }
      if(r.demand && /最好|希望能|优先|preferred/i.test(s)){
        r.intent.preferences.push({rule:{op:"eq",field:key,value:true},weight:1});
        continue;
      }
      r.put(key,!negative.test(s) && !/无定制|不做|不提供|不可|无法|不能/.test(s),s);
    }
    const value=r.field(key,label);
    if(value){
      const v=booleanValue(value);
      if(v!==undefined) r.put(key,v,value,true);
      else r.missing(key);
    }
    if(r.demand) r.eq(key);
  }
}

function pricing(r:IntentReader) {
  let conditional=false;
  let comparator: "eq"|"lte"|"lt"|"gte"|"gt"="lte";
  let priceOp: "eq"|"lte"|"lt"|"gte"|"gt"="lte";
  let rushOp: "eq"|"lte"|"lt"|"gte"|"gt"="lte";
  // Preserve strict cutoffs if a correction was about a different attribute.
  for (const row of r.options.previous?.constraints ?? []) {
    const predicate=row.op==="if" ? row.otherwise : row;
    if(predicate && "field" in predicate && predicate.field==="unit_price" && predicate.op==="lt") priceOp="lt";
    if ("field" in row && row.field==="delivery_days" && row.op==="lt") comparator="lt";
    if(row.op==="if" && row.when.op==="lt" && row.when.field==="delivery_days") rushOp="lt";
  }
  const basis=String(r.facts.quantity_unit ?? "pcs");
  const tierList: BotRankPriceTier[]=[];
  for(const s of r.parts) {
    if(/样品费|样品价|样品单价|运费|shipping fee|sample price/i.test(s)) continue;
    const tier=r.demand ? undefined : tierFrom(s,basis);
    if(tier) {
      tierList.push(tier);
      r.evidence("tiers",s);
      continue;
    }
    const days=[...s.matchAll(dayPattern)];
    const prices=priceMatches(s);
    if(!prices.length && /(?:单价|报价|价格|unit price)\s*(?:不得超过|不超过|上限|最多|[:：]|is|of|under|up to)?\s*\d+/i.test(s)
        && !r.field("unit_price","单价","价格","报价")) {
      // An unsupported or absent currency must never silently become yuan.
      r.missing("currency");
    }
    const depends=r.demand && days.length>0 &&
      /如果|假如|若|如能|则|可以?接受|能接受|就接受|加急|快交|\bif\b|\bwhen\b|provided that/i.test(s);
    if(depends) conditional=true;
    for (const m of days) {
      if(/样品|打样|寄样|样件|sample/i.test(s)) continue;
      const n=durationDays(m[0]);
      if(r.demand && /优先|最好|偏好|prefer(?:red)?|ideally/i.test(s) && !depends) {
        r.intent.preferences.push({rule:{op:"lte",field:"delivery_days",value:n},weight:1});
        r.evidence("delivery_days",s);
        continue;
      }
      r.put(depends ? "fast_days" : "delivery_days",n,s);
      if(depends) rushOp=inequality(s,"lte");
      else comparator=inequality(s,"lte");
    }
    for (const part of prices) {
      const n=Number(part[1] ?? part[2]);
      const u=priceBasis(s,basis);
      const currencyKey=currency(part[0]);
      if(u==="total" && typeof r.facts.quantity!=="number") { r.missing("quantity");continue; }
      const perGram=/(?:每|\/)克|(?:\/|per\s+)(?:g|grams?)\b/i.test(s);
      const perTonne=/(?:每|\/)吨|(?:\/|per\s+)(?:t|tonnes?|tons?)\b/i.test(s);
      const value=u==="total" ? n/Number(r.facts.quantity) : perGram ? n*1000 : perTonne ? n/1000 : n;
      if(r.demand && /优先|最好|偏好|prefer(?:red)?|ideally/i.test(s) && !conditional) {
        r.intent.preferences.push({rule:{op:"and",items:[
          {op:"eq",field:"currency",value:currencyKey},{op:"eq",field:"price_basis",value:basis},
          {op:"lte",field:"unit_price",value},
        ]},weight:1});
        r.evidence("unit_price",s);
        continue;
      }
      r.put("currency",currencyKey,s);
      r.put("price_basis",u==="total" ? basis : u,s);
      if(conditional) {
        r.put("price_if_fast",value,s);
        conditional=false;
      } else {
        r.put("unit_price",value,s);
        if (r.demand) priceOp=inequality(s,"lte");
      }
    }
  }
  if(tierList.length) {
    tierList.sort((a,b)=>a.minimum-b.minimum);
    if(tierList.some((t,i)=>t.minimum===tierList[i-1]?.minimum || t.currency!==tierList[0]?.currency || t.basis!==tierList[0]?.basis)) r.missing("tiers");
    else {
      r.intent.tiers=tierList;
      if(r.facts.unit_price===undefined && tierList[0]) r.numeric("quantity","gte",tierList[0].minimum);
    }
  }
  const typedPrice=r.field("unit_price","单价","价格","报价");
  if(typedPrice) {
    priceOp=inequality(typedPrice,priceOp);
    const price=priceMatches(typedPrice)[0];
    r.put("unit_price",price ? Number(price[1] ?? price[2]) : magnitude(typedPrice),typedPrice,true);
    r.put("currency",currency(typedPrice),typedPrice,true);
    r.put("price_basis",priceBasis(typedPrice,basis),typedPrice,true);
  }
  const typedCurrency=r.field("currency","币种");
  if(typedCurrency) r.put("currency",currency(typedCurrency,typedCurrency.toUpperCase()),typedCurrency,true);
  const typedBasis=r.field("price_basis","计价单位");
  if(typedBasis) r.put("price_basis",unit(typedBasis),typedBasis,true);
  const delivery=r.field("delivery_days","交期");
  if(delivery) r.put("delivery_days",durationDays(delivery),delivery,true);
  if(!r.demand) return;
  r.numeric("delivery_days",comparator);
  r.eq("currency");
  r.eq("price_basis");
  const normal=r.facts.unit_price, fast=r.facts.price_if_fast, days=r.facts.fast_days;
  const base: BotRankConstraint|undefined=typeof normal==="number" ?
    {op:priceOp,field:"unit_price",value:normal} : undefined;
  if(typeof fast==="number" && typeof days==="number") {
    r.add({op:"if",when:{op:rushOp,field:"delivery_days",value:days},then:{op:"lte",field:"unit_price",value:fast},
      ...(base ? {otherwise:base} : {})});
    if(!base) r.missing("unit_price");
  } else {
    if(typeof fast==="number" || typeof days==="number") r.missing("price_if_fast");
    if(base) r.add(base);
  }
}

export function parseTrade(r:IntentReader) {
  product(r);
  quantities(r);
  flags(r);
  pricing(r);
  r.place(false);
}
