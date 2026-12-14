import { describe, it, expect } from "vitest";
import { parsePersonalSummary } from "../packages/contracts/src/personal-agent.js";
import { parseIntent } from "../services/api/src/botrank/intent.js";
import { rankPair } from "../services/api/src/botrank/ranking.js";

// Use the same text-only handoff as the app. No manual role, domain, time or price override.
function fromSummary(text:string, kind = "need") {
  const [row] = parsePersonalSummary(JSON.stringify({items:[{kind,text,basis:"explicit"}]}), "千问");
  if(!row) throw new Error("Missing summary");
  return parseIntent(row.text,{confirmed:true});
}
describe("mobile assistant summaries passed to BotRank",()=>{
  const tennis = "I want a tennis partner for singles only, in Hangzhou this Saturday from 10:00 to 12:00. My level is 4.0 and I'm happy to play with partners from level 3.5 to 4.5.";
  const sale = "我要买500个保温杯，必须定制包装。每个通常不超过20元人民币，10天以内交货可以接受每个23元，最晚30天交货。是同一笔订单。";
  it.each([
    ["周六9点到10点","VIOLATED"],["周六9点到11点","SATISFIED"],
    ["周六12点到13点","VIOLATED"],["周日10点到11点","VIOLATED"],
  ])("keeps the English from/to interval separate from %s",(time,status)=>{
    const player = fromSummary("杭州"+time+"网球水平3.5，只打单打");
    expect(rankPair(fromSummary(tennis),player).status).toBe(status);
  });
  it("keeps a parenthesized location separate from a time and respects an explicit doubles exclusion",()=>{
    const personal=fromSummary("本周六（宁波）上午10:00至12:00网球，水平4.0，单打，不涉及双打或团队活动");
    expect(personal.facts.format).toBe("singles");
    expect(personal.windows).toMatchObject([{start:7800,end:7920}]);
    expect(rankPair(personal,fromSummary("宁波周六10:00到11:00，网球4.0级，双打")).status).toBe("VIOLATED");
  });
  it("distinguishes a stated partner range from the speaker's own level",()=>{
    const player=fromSummary("Hangzhou tennis singles on Saturday at 11:00, my level is 4.0, partners from level 3.0 to 4.2");
    expect(player.windows).toMatchObject([{start:7860,end:7861}]);
    expect(player.facts.level).toBe(4);
    expect(fromSummary("网球单打，水平4.0，对方水平在3.0至4.2，水平差1以内").constraints)
      .toContainEqual({op:"between",field:"level",low:3,high:4.2});
    expect(player.constraints).toContainEqual({op:"between",field:"level",low:3,high:4.2});
    expect(rankPair(player,fromSummary("杭州周六上午网球单打，水平4.5")).status).toBe("VIOLATED");
  });
  it("does not read a desired partner range as the speaker's own ability",()=>{
    const player=fromSummary("Hangzhou tennis singles Saturday, looking for partners from level 3.0 to 4.2");
    expect(player.facts.level).toBeUndefined();
    expect(player.constraints).toContainEqual({op:"between",field:"level",low:3,high:4.2});
  });
  it.each([
    [22,8,"SATISFIED"], [23,10,"SATISFIED"], [22,11,"VIOLATED"], [20,30,"SATISFIED"],
    [22,25,"VIOLATED"], [18,31,"VIOLATED"],
  ])("preserves first-person buying intent at %s CNY and %s days",(price,days,status)=>{
    const buyer=fromSummary(sale);
    expect(buyer.role).toBe("demand");
    const offer=fromSummary("我们工厂可以供应保温杯，支持定制包装，人民币"+price+"元一个，最低起订量300个，"+days+"天交货。","offer");
    expect(rankPair(buyer,offer).status).toBe(status);
  });
  it("keeps missing packaging pending, and distinguishes sellers from buyers",()=>{
    const seller=fromSummary("供应保温杯，22元一个，8天交货","offer");
    expect(seller.role).toBe("supply");
    expect(seller.facts.quantity).toBeUndefined();
    expect(rankPair(fromSummary(sale),seller).status).toBe("UNKNOWN");
    expect(fromSummary("我需要买一百件玩具，单价8元以内").role).toBe("demand");
    expect(fromSummary("我要买200个纸杯，单价1元").role).toBe("demand");
  });
});
