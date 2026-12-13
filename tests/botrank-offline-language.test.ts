import { describe, expect, it } from "vitest";
import { parseIntent } from "../services/api/src/botrank/intent.js";
import { rankPair } from "../services/api/src/botrank/ranking.js";
import type { BotRankDomain, BotRankStatus } from "../packages/contracts/src/botrank-intent.js";

const now = Date.UTC(2026,11,13,12);
const sat="SATISFIED", violated="VIOLATED", unknown="UNKNOWN";
const samples: [BotRankDomain,string,string,BotRankStatus][]=[];
function check(domain:BotRankDomain,request:string,answers:[string,BotRankStatus][]) {
  for (const [answer,expected] of answers) samples.push([domain,request,answer,expected]);
}

// Unlike the preset comparison, these cases supply no manual role, geography,
// schema or field labels. A true positive must survive English/Chinese input.
check("trade","Buy 350 insulated bottles. Samples and custom packaging required. Unit price at most CNY 18. Delivery within 2 weeks.",[
  ["供应保温杯，支持定制包装，可寄样品，单价18元，14天交货，350个起订",sat],
  ["供应保温杯，支持定制包装，可寄样品，单价18.01元，14天交货，350个起订",violated],
  ["供应保温杯，支持定制包装，可寄样品，单价18元，15天交货，350个起订",violated],
  ["供应保温杯，支持定制包装，可寄样品，单价18元，14天交货，351个起订",violated],
  ["供应保温杯，支持定制包装，可寄样品，单价18元，14天交货，350箱起订",violated],
  ["供应保温杯，支持定制包装，不提供样品，单价18元，14天交货",violated],
  ["供应保温杯，支持定制包装，单价18元，14天交货",unknown],
  ["供应保温杯，支持定制包装，可寄样品，单价18美元，14天交货",violated],
]);
check("trade","采购350个保温杯，单价不能超过18元，必须定制包装，最迟14天交货。",[
  ["Supplier of insulated bottles, custom packaging, CNY 18 each, 2 weeks delivery, MOQ 100 pieces.",sat],
  ["供应保温杯，支持定制包装，100个以上单价21元，300个以上单价18元，14天交货",sat],
  ["供应保温杯，支持定制包装，100个以上单价21元，500个以上单价18元，14天交货",violated],
  ["供应保温杯，支持定制包装，单价18元，交期未确认",unknown],
  ["供应保温杯，支持定制包装，单价18元，336小时交货",sat],
  ["供应保温杯，支持定制包装，单价18元，337小时交货",violated],
  ["供应保温杯，不支持定制包装，单价18元，14天交货",violated],
]);
check("sport","杭州周六上午9点到11点找网球搭子，水平3.5，只打单打，接受水平差0.5以内",[
  ["Hangzhou tennis singles only, Saturday 10:00-11:00, level 4.0",sat],
  ["杭州周六上午11点到12点找网球搭子，水平3.5，单打",violated],
  ["杭州周六上午10点半到11点找网球搭子，水平3.5，只打双打",violated],
  ["杭州周六上午10点半到11点找网球搭子，水平3.5，只打单打",sat],
  ["杭州周六上午10点半到11点找网球搭子，水平4.0，单打，水平差0.2以内",violated],
  ["杭州周六上午10点半到11点找网球搭子，水平待定，单打",unknown],
]);
check("sport","杭州网球单打，水平3.5，2027-01-02T09:00+08:00/2027-01-02T10:00+08:00",[
  ["Hangzhou tennis singles, level 3.5, 2027-01-02T01:30Z/2027-01-02T03:00Z",sat],
  ["Hangzhou tennis singles, level 3.5, 2027-01-02T02:00Z/2027-01-02T03:00Z",violated],
]);
check("talent","上海招聘工程师，要求个人负责过 KV Cache 优化，月薪18-25K/月，14天内到岗",[
  ["上海求职工程师，我曾经负责 KV Cache 优化，月薪2万/月，2周到岗",sat],
  ["上海求职工程师，我从未负责 KV Cache 优化，月薪2万/月，2周到岗",violated],
  ["上海求职工程师，我曾经负责 KV Cache 优化，月薪2万/月，15天到岗",violated],
  ["上海求职工程师，月薪2万/月，14天到岗",unknown],
  ["上海求职工程师，我曾经负责 KV Cache 优化，月薪2万/月，2周到岗，目前不考虑换工作",violated],
]);
check("investment","我是投资人，AI基础设施领域，限杭州，天使轮，单笔可投100-300万元，要求技术团队",[
  ["杭州AI基础设施领域，天使轮，希望融资100万元，有技术团队",sat],
  ["杭州AI基础设施领域，天使轮，希望融资100万元，无技术团队",violated],
  ["杭州AI基础设施领域，天使轮，希望融资100万元",unknown],
  ["上海AI基础设施领域，天使轮，希望融资300万元，有技术团队",violated],
  ["杭州AI基础设施领域，种子轮，希望融资300万元，有技术团队",violated],
]);
check("agent","委托代码审查或翻译，要求授权，延迟小于1秒，每次调用不超过3元",[
  ["承接翻译，已授权，延迟999ms，每次调用3元",sat],
  ["承接代码审查，已授权，延迟999ms，每次调用3元",sat],
  ["承接代码审查，已授权，延迟1000ms，每次调用3元",violated],
  ["承接代码审查，已授权，延迟900ms，每次调用4元",violated],
  ["承接代码审查，未授权，延迟900ms，每次调用3元",violated],
  ["承接代码审查，延迟900ms，每次调用3元",unknown],
  ["承接数据分析，已授权，延迟900ms，每次调用3元",violated],
]);

describe("raw language independent challenge",()=>{
  it.each(samples)("%s | %s × %s → %s",(domain,a,b,expected)=>{
    const query=parseIntent(a,{now,confirmed:true});
    const peer=parseIntent(b,{now,confirmed:true});
    expect(query.domain).toBe(domain);
    expect(peer.domain).toBe(domain);
    expect(rankPair(query,peer,{now}).status).toBe(expected);
  });
  it("replaces the revised price bidirectionally without losing the required service or delivery deadline",()=>{
    const before=parseIntent("采购350个保温杯，必须定制包装，单价不超过20元，最晚14天交货",{now,confirmed:true});
    const changed=parseIntent("单价改为18元以内",{previous:before,now,confirmed:true});
    const lessStrict=parseIntent("单价改为22元以内",{previous:changed,now,confirmed:true});
    const price=parseIntent("供应保温杯，支持定制包装，单价19元，14天交货",{now,confirmed:true});
    expect(rankPair(changed,price,{now}).status).toBe(violated);
    expect(rankPair(before,price,{now}).status).toBe(sat);
    expect(rankPair(lessStrict,price,{now}).status).toBe(sat);
    const late=parseIntent("供应保温杯，支持定制包装，单价16元，15天交货",{now,confirmed:true});
    const wrong=parseIntent("供应保温杯，拒绝定制包装，单价16元，11天交货",{now,confirmed:true});
    for(const query of [before,changed,lessStrict]) {
      expect(rankPair(query,late,{now}).status).toBe(violated);
      expect(rankPair(query,wrong,{now}).status).toBe(violated);
    }
  });
});
