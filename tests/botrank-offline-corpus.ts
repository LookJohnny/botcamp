/**
 * Independent, synthetic, manually judged pools. The answer key is a list of
 * candidate numbers (1-based), never calculated from thresholds or a scorer.
 * Every unlisted candidate has a known contradiction. Neither scorer receives
 * the key. The role and supplied fields represent choices already confirmed
 * by a user; every matcher gets the same text and profile.
 */
import type {
  BotRankCapability, BotRankDomain, BotRankRole, BotRankStatus,
} from "../packages/contracts/src/botrank-intent.js";

export interface Example {
  text: string;
  role: BotRankRole;
  fields?: Record<string, string>;
  city?: string;
  capabilities?: BotRankCapability[];
}
export interface Question {
  id: string;
  domain: BotRankDomain;
  preset: string;
  seeker: Example;
  candidates: { id: string; person: Example; expected: BotRankStatus }[];
}

type Key = [Example, number[], number[]];

function pool(prefix: string, domain: BotRankDomain, preset: string, choices: Example[], rows: Key[]): Question[] {
  return rows.map(([seeker, yes, pending], index) => {
    const id = prefix + (index + 1);
    const marks = [...yes, ...pending];
    if (new Set(marks).size !== marks.length || marks.some(n => !choices[n - 1])) {
      throw new Error("Inconsistent key for " + id);
    }
    return {
      id, domain, preset, seeker,
      candidates: choices.map((person, i) => ({
        id: id + "-" + String(i + 1).padStart(2, "0"), person,
        expected: yes.includes(i + 1) ? "SATISFIED" : pending.includes(i + 1) ? "UNKNOWN" : "VIOLATED",
      })),
    };
  });
}

// Trade. Only product and market are supplied by the existing preset.
// All prices, cutoffs, quantities, minimum orders and negations are in prose.
function order(text: string): Example {
  return { text, role: "demand", fields: { 品类: "保温杯", 目标市场: "北美" } };
}
const trade = pool("A", "trade", "外贸采购", [
  "100个起订，22元，8天，支持定制包装",
  "每个19元，25天交货，可定制包装，100个起订",
  "支持定制，22元，25天，起订量100个",
  "18元，15天交货，支持定制包装，1000个起订",
  "单价17元，7天交货，不支持定制包装，100个起订",
  "100个起订，每件17元，7天能交货",
  "300个起订，支持定制包装，单价23元，10天交货",
  "可以定制包装，单价20元，30天交货，100个起订",
  "可定制包装，100个起订，11天交货，单价20.01元",
  "支持定制包装，100个起订，单价23.01元，10天可交货",
  "单价19元，31天发货，支持定制，100个起订",
  "起订量500个，单价20元，8天交货，支持定制包装",
  "100个起订，支持定制包装，单价16元，9天交货",
  "支持定制，100个起订，单价17美元，7天交货",
  "单价17元，7天交货，支持定制包装，100箱起订",
  "400个起订，支持定制包装，7天交货，单价21元",
  "150个起订，支持定制包装，单价19元，14天交货",
  "支持定制包装，100个起订，8天交货，单价19元",
  "100个起订，8天交货，支持定制包装，价格待定",
  "支持定制包装，100个起订，5天交货，单价16元",
].map(detail => ({ ...order("供应北美保温杯，" + detail), role: "supply" })), [
  [order("采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货。"),
    [1,2,7,8,12,13,16,17,18,20], [6,19]],
  [order("北美采购400个保温杯，必须定制包装，正常单价不超过19元，7天内交货可接受22元，最长25天。"),
    [2,13,16,17,18,20], [6,19]],
  [order("订购650个保温杯，必须定制包装，单价21元以内，如果10天内交货，可以接受24元，最晚15天交货。"),
    [1,7,9,10,12,13,16,17,18,20], [6,19]],
  [order("采购1000个保温杯，要求定制包装，单价上限20元，9天内交货可以接受22元，最晚22天交货。"),
    [1,4,12,13,16,17,18,20], [6,19]],
  [order("采购200个保温杯，必须定制包装，正常价格18元以内，14天内交货可接受21元，最长20天。"),
    [9,13,17,18,20], [6,19]],
  [order("采购800个保温杯，必须定制包装，单价不能超过22元，如果8天以内可以交货，可以接受25元，最晚18天交货。"),
    [1,9,12,13,16,17,18,20], [6,19]],
  [order("Buy 500 insulated bottles for North America. Custom packaging required. Unit price up to CNY 20, or CNY 23 if delivered within 10 days. Delivery within 30 days."),
    [1,2,7,8,12,13,16,17,18,20], [6,19]],
  [order("采购300个保温杯，必须定制包装，单价不超过24元，6天内交货可接受25元，最晚9天交货。"),
    [1,13,18,20], [6,19]],
]);

// Talent. A public statement is not a verified individual contribution.
// Capability receipts are separate from the applicant's self-description.
function job(city: string, salary: string, start: number): Example {
  return { role: "demand", city, fields: { 岗位: "工程师", 月薪: salary },
    text: `招聘工程师，必须有真实的个人KV Cache优化经验，要求可验证的工作证据，限${city}，月薪${salary}，${start}天内到岗` };
}
function candidate(city: string, salary: string, start: number,
  experience: "verified" | "never" | "team" | "claim" | "unwilling" = "verified"): Example {
  const skills = {
    never: "从未负责KV Cache优化",
    team: "团队完成KV Cache优化，个人职责未说明",
    verified: "我曾经负责KV Cache优化",
    claim: "我独立完成KV Cache优化",
    unwilling: "我曾经负责KV Cache优化，但目前不考虑换工作",
  };
  const capabilities: BotRankCapability[] = experience === "never" || experience === "claim" ? [] : [{
    name: "KV Cache优化", contribution: experience === "team" ? "team" : "individual", verified: true,
  }];
  return { role: "supply", city, fields: { 岗位: "工程师", 月薪: salary }, capabilities,
    text: `${city}求职工程师，月薪${salary}，${start}天到岗，${skills[experience]}` };
}
const talent = pool("B", "talent", "猎头招聘", [
  candidate("杭州","20K/月",7), candidate("杭州","18K/月",14),
  candidate("杭州","25K/月",30), candidate("杭州","26K/月",10),
  candidate("杭州","25K/月",15), candidate("杭州","20K/月",7,"never"),
  candidate("杭州","20K/月",7,"team"), candidate("杭州","20K/月",7,"claim"),
  candidate("杭州","20K/月",7,"unwilling"), candidate("上海","20K/月",7),
  candidate("上海","25K/月",21), candidate("杭州","19K/月",21),
  candidate("杭州","19K/月",22), candidate("杭州","24K/月",8),
  candidate("杭州","2万/月",32), candidate("杭州","22K/月",1),
], [
  [job("杭州","18-25K/月",30), [1,2,3,5,12,13,14,16], [7,8]],
  [job("杭州","20-24K/月",14), [1,14,16], [7,8]],
  [job("杭州","18-20K/月",21), [1,2,12], [7,8]],
  [job("杭州","18-30K/月",7), [1,16], [7,8]],
  [job("杭州","19-25K/月",15), [1,5,14,16], [7,8]],
  [job("上海","18-25K/月",21), [10,11], []],
  [job("杭州","20-26K/月",31), [1,3,4,5,14,16], [7,8]],
  [job("杭州","20-26K/月",32), [1,3,4,5,14,15,16], [7,8]],
]);

function player(level: string, gap: string, format = "单打", time = "周六上午", city = "杭州", sport = "网球"): Example {
  const spec = [city + time + "找" + sport + "搭子", level && "水平" + level + "级", format && "只打" + format,
    gap && "接受水平差" + gap + "以内"].filter(Boolean);
  return { text: spec.join("，"), role: "buddy", city, fields: { 活动: sport, 时间: time, ...(level && { 水平: level }) } };
}
const sport = pool("C", "sport", "同城约伴", [
  player("3.5","0.5"), player("3.0","0.5"), player("4.0","0.5"),
  player("2.5","0.5"), player("4.5","0.5"), player("3.5","0.5","双打"),
  player("3.5","0.5","单打","周六下午"), player("3.5","0.5","单打","周日上午"),
  player("3.5","0.5",""), player("","","单打"), player("4.0","0"),
  player("2.0","1.0"), player("3.5","0.5","单打","周六上午","上海"),
  player("3.5","1.0"), player("3.0","1.0"), player("3.5","0"),
  player("3.5","0.5","单打","周六上午","杭州","羽毛球"), player("3.0","0"),
], [
  [player("3.5","0.5"), [1,2,3,14,15,16], [9,10]],
  [player("3.0","0.5"), [1,2,4,14,15,18], [9,10]],
  [player("4.0","0.5"), [1,3,5,11,14], [9,10]],
  [player("2.5","0.5"), [2,4,12,15], [10]],
  [player("3.5","0"), [1,14,16], [9,10]],
  [player("3.5","0.5","双打"), [6], [9]],
  [player("3.5","0.5","单打","周六下午"), [7], []],
  [player("4.5","1.0"), [3,5,14], [10]],
]);

function founder(amount: string, city = "杭州", stage = "天使轮", industry = "AI基础设施"): Example {
  return { role: "demand", city, fields: { 轮次: stage, 领域: industry, ...(amount && { 金额: amount }) },
    text: `${city}${industry}领域，${stage}，${amount ? "希望融资" + amount : "融资金额未定"}` };
}
function investor(amount: string, city = "杭州", stage = "天使轮"): Example {
  return { role: "supply", city, fields: { 轮次: stage, 领域: "AI基础设施", 金额: amount },
    text: `我是投资人，只投AI基础设施领域，${stage}，单笔可投${amount}，限${city}` };
}
const funding = pool("D", "investment", "投融资对接", [
  founder("100万元"), founder("200万元"), founder("200.01万元"),
  founder("100万元","杭州","种子轮"), founder("50万元","上海"), founder("100万元","上海"),
  founder("50万元"), founder("49.99万元"), founder("80万元"), founder(""),
  founder("300万元"), founder("120万元"), founder("100万美元"),
  founder("100万元","杭州","天使轮","机器人"), founder("100万元","杭州","A轮"), founder("150万元"),
], [
  [investor("50-200万元"), [1,2,7,9,12,16], [10]],
  [investor("100-300万元"), [1,2,3,11,12,16], [10]],
  [investor("40-100万元"), [1,7,8,9], [10]],
  [investor("50-100万元","上海"), [5,6], []],
  [investor("80-120万元"), [1,9,12], [10]],
  [investor("50-100万元","杭州","A轮"), [15], []],
  [investor("120-199万元"), [12,16], [10]],
  [investor("150-250万元"), [2,3,16], [10]],
]);

// Agent costs are CNY per call. Missing load is deliberately not zero load.
function task(service: string, budget: number, latency: number, load: string): Example {
  return { role: "demand", text: `委托${service}，每次调用最多${budget}元，延迟不超过${latency}ms，负载不超过${Number(load)*100}%`,
    fields: { 服务: service, 预算: budget+"元以下" } };
}
function agent(service: string, fee: number, latency: number, load: string): Example {
  return { role: "supply",
    text: `承接${service}，每次调用${fee}元，延迟${latency}ms` + (load && "，负载" + Number(load)*100 + "%"),
    fields: { 服务: service, 预算: fee+"元" } };
}
const agents = pool("E", "agent", "服务接单", [
  agent("翻译",1,90,"0.6"), agent("翻译",2,100,"0.7"), agent("翻译",1,101,"0.6"),
  agent("翻译",1,99,"0.71"), agent("翻译",1,90,""),
  agent("代码审查",3,230,"0.5"), agent("代码审查",4,120,"0.9"), agent("代码审查",5,160,"0.4"),
  agent("代码审查",2,140,""),
  agent("视频生成",20,2500,"0.7"), agent("视频生成",15,3000,"0.4"), agent("视频生成",21,2400,"0.6"),
  agent("数据分析",10,400,"0.1"), agent("数据分析",8,450,"0.5"), agent("数据分析",9,500,"0.5"),
  agent("数据分析",9,500,"0.51"),
], [
  [task("翻译",2,100,"0.7"), [1,2], [5]],
  [task("翻译",1,110,"0.8"), [1,3,4], [5]],
  [task("代码审查",5,230,"0.7"), [6,8], [9]],
  [task("代码审查",4,200,"0.9"), [7], [9]],
  [task("视频生成",20,2500,"0.7"), [10], []],
  [task("视频生成",21,3000,"0.6"), [11,12], []],
  [task("数据分析",10,500,"0.5"), [13,14,15], []],
  [task("数据分析",9,450,"0.5"), [14], []],
]);

export const questions = [...trade, ...talent, ...sport, ...funding, ...agents];
