import assert from "node:assert/strict";
import { it } from "vitest";
import { circleMatchPresets } from "../packages/contracts/src/circle-presets.js";
import type { CircleListingKind } from "../packages/contracts/src/circle-hub.js";
import { PlatformStore } from "../services/api/src/platform-store.js";

type Example = [kind:CircleListingKind, text:string, fields:Record<string,string>];
type Scenario = [name:string, preset:string, owner:Example, peer:Example, incompatible:Example];
const buddy = (text:string,活动:string,时间:string,extras:Record<string,string>={}):Example =>
  ["buddy",text,{活动,时间,...extras}];

// Each negative is a valid active listing from a third person. It must be visible in
// the feed and absent from the first member's recommendations in both directions.
const cases:Scenario[]=[
  ["01 台球搭子","同城约伴",
    buddy("杭州周五晚上想找人打台球","台球","周五晚上"),
    buddy("杭州周五20:00找桌球搭子","台球","周五20:00"),
    buddy("杭州周五上午约台球，找球友","台球","周五上午")],
  ["02 成年人相亲","相亲交友",
    ["buddy","杭州相亲，我今年30岁，希望对方28-32岁，交往目标：长期交往",{本人年龄:"30岁",期望年龄:"28-32岁",交往目标:"长期交往"}],
    ["buddy","杭州找相亲对象，我29岁，想找29-35岁，交往目标：长期交往",{本人年龄:"29岁",期望年龄:"29-35岁",交往目标:"长期交往"}],
    ["buddy","杭州相亲，本人31岁，希望对方33-38岁，交往目标：长期交往",{本人年龄:"31岁",期望年龄:"33-38岁",交往目标:"长期交往"}]],
  ["03 成年人喝酒搭子","同城约伴",
    buddy("杭州周六晚上找酒搭子，清吧小酌","喝酒","周六晚上"),
    buddy("杭州周六晚上想约人喝一杯","喝酒","周六晚上"),
    buddy("杭州周六晚上找桌游搭子","桌游","周六晚上")],
  ["04 猎头与候选人","猎头招聘",
    ["demand","上海猎头招聘后端工程师，月薪18-25K/月",{岗位:"后端工程师",月薪:"18-25K/月"}],
    ["supply","杭州求职后端工程师，期望月薪2万/月",{岗位:"后端工程师",月薪:"2万/月"}],
    ["supply","上海应聘后端工程师，月薪26K/月以上",{岗位:"后端工程师",月薪:"26K/月以上"}]],
  ["05 互补合伙人","创业合伙",
    ["buddy","杭州寻找合伙人，行业：教育，我的角色：技术，寻找角色：运营",{行业:"教育",我的角色:"技术",寻找角色:"运营"}],
    ["buddy","上海找合伙人，行业：教育，我的角色：运营，寻找角色：技术",{行业:"教育",我的角色:"运营",寻找角色:"技术"}],
    ["buddy","杭州寻找合伙人，行业：教育，我的角色：运营，寻找角色：财务",{行业:"教育",我的角色:"运营",寻找角色:"财务"}]],
  ["06 投资人与融资方","投融资对接",
    ["supply","上海投资人，关注机器人领域，天使轮，单笔可投50万-200万元",{领域:"机器人",轮次:"天使轮",金额:"50万-200万元"}],
    ["demand","杭州机器人领域创业团队，天使轮融资100万元",{领域:"机器人",轮次:"天使轮",金额:"100万元"}],
    ["demand","上海机器人领域创业团队，天使轮融资300万元",{领域:"机器人",轮次:"天使轮",金额:"300万元"}]],
  ["07 网球水平","同城约伴",
    buddy("杭州周末下午想约网球，水平3.0","网球","周末下午",{水平:"3.0"}),
    buddy("杭州周六下午找网球搭子，水平3.5","网球","周六下午",{水平:"3.5"}),
    buddy("杭州周六下午找网球搭子，水平5.0","网球","周六下午",{水平:"5.0"})],
  ["08 羽毛球补位","同城约伴",
    ["event","杭州周六下午羽毛球双打组局，缺一人",{活动:"羽毛球",时间:"周六下午"}],
    buddy("杭州周六15:00想参加羽毛球组局","羽毛球","周六15:00"),
    ["event","杭州周六下午羽毛球组局，还差队员",{活动:"羽毛球",时间:"周六下午"}]],
  ["09 徒步结伴","同城约伴",
    buddy("杭州周日早上找徒步搭子","徒步","周日早上"),
    buddy("杭州周日8点结伴徒步","徒步","周日8点"),
    buddy("杭州下周日8点找徒步伙伴","徒步","下周日8点")],
  ["10 桌游拼桌","同城约伴",
    buddy("杭州周五19:00-21:00找桌游搭子","桌游","周五19:00-21:00"),
    ["event","杭州周五20:00桌游组局，欢迎报名",{活动:"桌游",时间:"周五20:00"}],
    ["event","杭州周五21:00-23:00桌游组局",{活动:"桌游",时间:"周五21:00-23:00"}]],
  ["11 语言交换","技能交换",
    ["buddy","上海寻找语伴，我能提供：中文，我想学习：英语",{我能提供:"中文",我想学习:"英语"}],
    ["buddy","杭州寻找语伴，我能提供：英语，我想学习：中文",{我能提供:"英语",我想学习:"中文"}],
    ["buddy","杭州找语伴，我能提供：英语，我想学习：法语",{我能提供:"英语",我想学习:"法语"}]],
  ["12 摄影与剪辑互学","技能交换",
    ["buddy","杭州找互学搭子，我能提供：摄影，我想学习：剪辑",{我能提供:"摄影",我想学习:"剪辑"}],
    ["buddy","上海找互学搭子，我能提供：剪辑，我想学习：摄影",{我能提供:"剪辑",我想学习:"摄影"}],
    ["buddy","杭州找互学搭子，我能提供：摄影，我想学习：剪辑",{我能提供:"摄影",我想学习:"剪辑"}]],
  ["13 图书馆自习","同城约伴",
    buddy("杭州周三晚上找自习搭子","自习","周三晚上"),
    buddy("杭州周三19:30一起自习","自习","周三19:30"),
    buddy("杭州周四晚上找自习搭子","自习","周四晚上")],
  ["14 房源与租客","合租租房",
    ["demand","杭州滨江求租，月租2500-3500元/月",{片区:"滨江",月租:"2500-3500元/月"}],
    ["supply","杭州滨江出租一间房，月租3200元/月",{片区:"滨江",月租:"3200元/月"}],
    ["supply","杭州滨江出租次卧，月租3800元/月",{片区:"滨江",月租:"3800元/月"}]],
  ["15 设计外包","服务接单",
    ["demand","杭州寻找设计师，服务：标志设计，预算：3000-5000元",{服务:"标志设计",预算:"3000-5000元"}],
    ["supply","上海承接设计，服务：标志设计，报价4000元",{服务:"标志设计",预算:"4000元"}],
    ["supply","杭州设计师接单，服务：海报设计，报价4000元",{服务:"海报设计",预算:"4000元"}]],
  ["16 二手相机交易","二手交易",
    ["demand","杭州求购二手相机，商品：X100V，预算9000元以下",{商品:"X100V",价格:"9000元以下"}],
    ["supply","上海转让相机，商品：X100V，售价8800元",{商品:"X100V",价格:"8800元"}],
    ["supply","杭州出售相机，商品：X100V，售价9500元",{商品:"X100V",价格:"9500元"}]],
  ["17 外贸定制采购","外贸采购",
    ["demand","上海采购3000个保温杯，目标市场北美",{品类:"保温杯",目标市场:"北美",数量:"3000个"}],
    ["supply","杭州工厂供应保温杯，目标市场北美，1000个起订",{品类:"保温杯",目标市场:"北美",起订量:"1000个"}],
    ["supply","上海供应保温杯，目标市场北美，5000个起订",{品类:"保温杯",目标市场:"北美",起订量:"5000个"}]],
  ["18 同城拼车","拼车出行",
    ["supply","杭州周一上午拼车，司机有空位，起点：滨江，终点：东站",{起点:"滨江",终点:"东站",时间:"周一上午"}],
    ["demand","杭州周一8点求拼车，起点：滨江，终点：东站",{起点:"滨江",终点:"东站",时间:"周一8点"}],
    ["demand","杭州周一上午求拼车，起点：东站，终点：滨江",{起点:"东站",终点:"滨江",时间:"周一上午"}]],
  ["19 夜跑搭子","同城约伴",
    buddy("杭州周三晚上找夜跑搭子","跑步","周三晚上"),
    buddy("杭州周三20:00找人一起跑步","跑步","周三20:00"),
    buddy("杭州周三晚上想找骑行搭子","骑行","周三晚上")],
  ["20 在线家教","服务接单",
    ["demand","上海找家教，服务：英语口语，预算：100-200元/小时",{服务:"英语口语",预算:"100-200元/小时"}],
    ["supply","杭州老师可提供网课，服务：英语口语，报价150元/小时",{服务:"英语口语",预算:"150元/小时"}],
    ["demand","杭州找家教，服务：英语口语，预算：150元/小时",{服务:"英语口语",预算:"150元/小时"}]],
];

for (const [name,preset,owner,peer,incompatible] of cases) {
  it(name,()=>{
    const store=new PlatformStore({dbPath:":memory:",autoSeed:false});
    try {
      const register=(handle:string)=>store.registerHumanAccount({
        handle,display_name:handle,password:"Scenario-synthetic-20!",
      }).actor.actor_id;
      const first=register("alpha");
      const second=register("bravo");
      const third=register("charlie");
      const defaults=circleMatchPresets.find(entry=>entry.label===preset)?.policy;
      assert.ok(defaults);
      const policy={...defaults,city:defaults.region==="only" ? "杭州" : ""};
      const created=store.circleHub(first,{kind:"create",name,policy,description:"",confirmed:true}).circle;
      assert.ok(created);
      const circleId=created.id;
      for (const actor of [second,third]) store.circleHub(actor,{kind:"join",circleId,confirmed:true});
      const view=(actor:string)=>store.circleHub(actor,{kind:"view",circleId});
      const post=(actor:string,[kind,text,fields]:Example)=>{
        const suggestion=store.circleHub(actor,{kind:"suggest",circleId,text}).suggestion;
        assert.ok(suggestion);
        const {draft,missing}=suggestion;
        assert.equal(draft.kind,kind,text);
        assert.equal(draft.city,text.slice(0,2),text);
        for (const [key,value] of Object.entries(fields)) assert.equal(draft.fields[key],value,key+" · "+text);
        assert.deepEqual(missing,[]);
        // Confirm the actual suggestion unchanged. No manual fixes or mocked model.
        const card=store.circleHub(actor,{kind:"publish",circleId,draft,version:created.version,confirmed:true})
          .listings.find(listing=>listing.mine);
        assert.ok(card);
        assert.equal(card.state,"active",card.reason);
        return card.id;
      };
      const mine=post(first,owner);
      const wrong=post(third,incompatible);
      assert.deepEqual(view(first).recommendations,[],"错误推荐给发帖人");
      assert.deepEqual(view(third).notices,[],"不合适的人收到了提醒");
      const other=post(second,peer);
      const home=view(first);
      assert.equal(home.listings.length,3);
      assert.deepEqual(home.recommendations.map(r=>r.listingId),[other]);
      assert.deepEqual(home.notices.map(n=>n.listingId),[other]);
      assert.equal(home.circle?.recommendationCount,1);
      assert.ok(home.recommendations[0]?.reasons.length);
      assert.ok(view(second).recommendations.some(r=>r.listingId===mine));
      assert.ok(!view(third).recommendations.some(r=>r.listingId===mine));
      assert.equal(home.listings.find(p=>p.id===wrong)?.state,"active");
      store.circleHub(second,{kind:"close",listingId:other,circleId,confirmed:true});
      assert.deepEqual(view(first).notices,[]);
      assert.deepEqual(view(first).recommendations,[]);
    } finally {
      store.close();
    }
  });
}

// The same people can have independent recommendations in all 20 circles at once.
it("keeps the full set of simultaneous memberships independent in reverse publication order",()=>{
  const store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  try {
    const register=(handle:string)=>store.registerHumanAccount({
      handle,display_name:handle,password:"Scenario-synthetic-20!",
    }).actor.actor_id;
    const alice=register("multi_alice");
    const bob=register("multi_bob");
    const pairs=cases.map(([name,preset,owner,peer])=>{
      const defaults=circleMatchPresets.find(entry=>entry.label===preset)?.policy;
      assert.ok(defaults);
      const policy={...defaults,city:defaults.region==="only" ? "杭州" : ""};
      const circleId=store.circleHub(alice,{kind:"create",name,policy,description:"",confirmed:true}).circle?.id;
      assert.ok(circleId);
      store.circleHub(bob,{kind:"join",circleId,confirmed:true});
      const publish=(actor:string,[,text]:Example)=>{
        const draft=store.circleHub(actor,{kind:"suggest",circleId,text}).suggestion?.draft;
        assert.ok(draft);
        return store.circleHub(actor,{kind:"publish",circleId,draft,confirmed:true}).listings.find(l=>l.mine)?.id;
      };
      const other=publish(bob,peer);
      const mine=publish(alice,owner);
      assert.ok(mine && other);
      return {circleId,other,mine};
    });
    assert.equal(pairs.length,20);
    const directory=()=>store.circleHub(alice,{kind:"discover"}).circles;
    assert.equal(directory().filter(c=>c.recommendationCount===1).length,20);
    for (const {circleId,mine,other} of pairs) {
      const home=store.circleHub(alice,{kind:"view",circleId});
      assert.deepEqual(home.recommendations.map(r=>[r.mineId,r.listingId]),[[mine,other]]);
      assert.deepEqual(home.notices.map(n=>[n.circleId,n.listingId]),[[circleId,other]]);
      assert.ok(home.listings.every(item=>item.circleId===circleId));
    }
    const first=pairs[0];
    assert.ok(first);
    store.circleHub(alice,{kind:"dismiss",circleId:first.circleId,listingId:first.other,confirmed:true});
    assert.equal(directory().filter(c=>c.recommendationCount===1).length,19);
    assert.equal(directory().find(c=>c.id===first.circleId)?.recommendationCount,0);
  } finally {
    store.close();
  }
});
