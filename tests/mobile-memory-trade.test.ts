import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { importMemory, reviewMemory } from "../packages/contracts/src/index.js";

// Replayed from the offline Qwen3-4B run on a fictional order. The summarizer
// lost BOTH the regular price and deadline. Neither may be filled by default.
const order="帮我记下这笔采购：我要买500个保温杯，必须定制包装。每个通常不超过20元人民币，10天以内交货可以接受每个23元，最晚30天交货。是同一笔订单。";
const summary="采购500个保温杯，定制包装，10天以内交货，单价不超过23元人民币。";

it("recovers the original conditional order, verifies both branches in BotRank and halts open talks on correction",async()=>{
  const result=reviewMemory(order,summary);
  expect(result.status).toBe("blocked");
  expect(result.issues.map(i=>i.code)).toEqual(expect.arrayContaining(["duration","money"]));
  expect(reviewMemory(undefined,summary).status).toBe("check");
  const original=importMemory(JSON.stringify({messages:[
    {role:"user",content:order},{role:"assistant",content:summary}
  ]}),"文件").items[0];
  if(!original)throw Error("Missing the user's own statement");
  expect(original.item.text).toBe(order);
  expect(reviewMemory(order,original.item.text).status).toBe("ready");
  const g=new BotCampApiGateway({deploymentMode:"saas",cleanWorkspaceBootstrap:true,
    autoSeedPlatform:false,allowDevImpersonation:false});
  try{
    const store=g.platformStore, rank=botRankFor(store);
    const account=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,
      password:randomUUID()+"Aa7!"}).actor.actor_id;
    const buyer=account("evidence_buyer");
    const saved=rank.personal(buyer,{kind:"save",items:[{...original.item,
      capture:{origin:original.origin,locator:original.locator,reviewed:true}}],confirmed:true}).items[0];
    if(!saved)throw Error("missing record");
    const row=rank.personal(buyer,{kind:"replace",id:saved.id,version:saved.version,confirmed:true,
      item:{...original.item,scope:"matching"}}).items[0];
    if(!row)throw Error("missing grant");
    const source={id:row.id,version:row.version};
    const draft=await rank.request(buyer,{kind:"preview",personalRef:source,text:row.text});
    expect(draft.draft?.facts).toMatchObject({quantity:500,custom_packaging:true,currency:"CNY",
      unit_price:20,fast_days:10,price_if_fast:23,delivery_days:30});
    const publish={kind:"publish",confirmed:true,summary:"定制包装保温杯",disclosed:["product"]};
    await rank.request(buyer,{...publish,alias:"采购方",draftId:draft.draftId});
    let open:string|undefined;
    for(const [i,price,days,ok] of [[1,22,8,true],[2,19,25,true],[3,22,25,false],[4,18,31,false]] as const){
      const seller=account("thermos_maker"+i);
      const text="供应保温杯，支持定制包装，人民币"+price+"元一个，最低起订量300个，"+days+"天交货。";
      const preview=await rank.request(seller,{kind:"preview",text});
      const {cards}=await rank.request(seller,{...publish,alias:"工厂"+i,draftId:preview.draftId});
      if(!ok){expect(cards).toEqual([]);continue;}
      expect(cards[0]?.status).toBe("SATISFIED");
      expect(JSON.stringify(cards)).not.toContain(row.id);
      if(!open){
        open=cards[0]?.matchId;
        const talk=await rank.request(seller,{kind:"negotiate",confirmed:true,matchId:open,action:{op:"open"}});
        expect(talk.negotiation?.state).toBe("open");
      }
    }
    if(!open)throw Error("missing negotiation");
    rank.personal(buyer,{kind:"replace",...source,item:{...original.item,text:"采购需求暂缓。"},confirmed:true});
    const record=store.getDatabaseHandle().prepare("SELECT session_json FROM botrank_negotiations WHERE match_id=?").get(open);
    expect(JSON.parse(String(record?.session_json))).toMatchObject({state:"stopped"});
    expect((await rank.request(buyer,{kind:"list"})).intents).toEqual([]);
  }finally{g.close();}
});
