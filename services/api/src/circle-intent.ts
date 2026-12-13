import type { CircleListingKind } from "@botcamp/contracts";
import { activityIntent } from "./circle-activities.js";
import { validRange } from "./circle-range.js";

const seeks = /招聘|招募人才|急招|在招|求购|采购|求供应|需要供应|找供应商|求租|求拼车|找(?:设计师|家教|老师|司机|投资人|房源)|寻(?:找|求)(?:设计师|家教|老师|司机|投资人|房源)|寻求投资|(?:寻求|计划|拟|轮|希望|准备|想要?)融资|融资需求|委托/;
const offers = /求职|应聘|找工作|找岗位|投递简历|出售|转让|出租|承接|接单|可提供|供应|供货|可投|我是投资人|单笔投资|寻(?:找|求)项目|(?:司机|车主)有空位|有车找人/;
const companions = /(?:找|招|寻|求).{0,8}(?:合伙人|联合创始人|语伴)|相亲|征婚|技能互换|语言交换|我想学习[：:]|寻找角色[：:]/;
const negative = /不打算|不接受|不是|不想|不要|不再|不需要|不考虑|无意|谢绝|拒绝|暂停|已停止|不(?:招聘|求职|出售|出租|采购|融资|投资|相亲|求购|找|打|喝|约)/;

/** Conflicting roles require an author decision. Never prefer a buyer just because
 * the seller also mentions their customers in the description. */
export function inferIntent(body:string, fallback:string):CircleListingKind {
  const activity=activityIntent(body);
  if (activity) return activity;
  const parts=body.split(/[，,。！？!?；;\n]|而是/);
  const positive=parts.filter(part=>!negative.test(part)).join("，");
  const seeker=seeks.test(positive);
  const provider=offers.test(positive.replace(/求供应|需要供应|找供应商/g,""));
  if (seeker && provider) return "discussion";
  if (seeker) return "demand";
  if (provider) return "supply";
  if (companions.test(positive)) return "buddy";
  if (parts.some(part=>negative.test(part))) return "discussion";
  return fallback==="supply" || fallback==="demand" || fallback==="event" ? fallback : "discussion";
}

const numbers = new Map([
  ["本人年龄",/(?:本人|我)(?:今年|年龄|是)?\s*(\d{1,3}\s*岁)/],
  ["期望年龄",/(?:希望对方|期望对方|想找|期望年龄|对方年龄)\s*(?:在|是)?\s*(.+)/],
  ["月薪",/(?:月薪|薪资|薪酬)\s*(?:为|是)?\s*(.+)/],
  ["金额",/(?:单笔可投|投资金额|投资额|可投|融资金额|融资额|融资)\s*(?:为|是)?\s*(.+)/],
  ["月租",/(?:月租金?|租金|房租)\s*(?:为|是)?\s*(.+)/],
  ["预算",/(?:报价|预算|收费)\s*(?:为|是)?\s*(.+)/],
  ["价格",/(?:售价|标价|报价|价格|预算)\s*(?:为|是)?\s*(.+)/],
]);
const labels = new Map([
  ["交往目标",/(长期交往|稳定交往|认真交往|普通朋友|结婚)/],
  ["岗位",/(?:招聘|急招|在招|求职|应聘|岗位是)\s*([\p{L}\d+#. ]{2,30})$/u],
  ["轮次",/(种子轮|天使轮|(?:Pre[- ]?)?[A-H]\+?轮|战略轮)/i],
  ["领域",/^([\p{L}\d]{2,16})领域/u],
  ["行业",/^([\p{L}\d]{2,16})行业/u],
  ["我的角色",/(?:我负责|我是|本人负责)(.{1,12}?)(?:合伙人)?$/],
  ["寻找角色",/(?:寻找|想找|找|招募)(?:到)?(?:一名|一位|一个)?(.{1,12}?)(?:合伙人|联合创始人)$/],
  ["我能提供",/(?:我会|我能教|我可以教)(.{1,15})$/],
  ["我想学习",/(?:想学|希望学)(?:习)?(.{1,15})$/],
]);

/** Only propose values tied to an active field. Keep multiple candidates for manual review. */
export function inferField(key:string, parts:string[], city:string) {
  const numeric=numbers.get(key);
  const pattern=numeric ?? labels.get(key);
  if (!pattern) return;
  const candidates=new Set<string>();
  for (const part of parts) {
    let text=part.trim();
    if (negative.test(text)) continue;
    if (city && text.startsWith(city)) text=text.slice(city.length).replace(/^市/,"").trim();
    if (key==="领域" || key==="行业") {
      text=text.replace(/^(?:主要|长期|重点)?(?:专注|关注|聚焦|从事|深耕|看好|投资|布局)(?:于)?/,"").trim();
    }
    const value=pattern.exec(text)?.[1]?.trim();
    if (value && (!numeric || validRange(value))) candidates.add(value);
  }
  return candidates.size===1 ? [...candidates][0] : undefined;
}
