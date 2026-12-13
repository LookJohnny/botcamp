import { CircleHub } from "../services/api/src/circle-hub.js";
import { V55Discovery } from "../services/api/src/a2a/v55-discovery.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import type { CircleDraft, CirclePolicy } from "../packages/contracts/src/index.js";

const field = (name: string, match: "exact" | "prefer" | "display" = "exact") =>
  ({name,required:match==="exact",match});
const tennis:CirclePolicy={
  template:"buddy",region:"only",city:"杭州",admission:"open",tags:["网球","单打"],rules:"",
  autoMatch:true,moderate:true,kinds:["buddy","event","discussion"],
  fields:[field("活动"),field("时间"),field("水平","prefer"),field("片区","prefer")],
};
const trade:CirclePolicy={
  template:"trade",region:"any",city:"",admission:"open",tags:["外贸"],rules:"",
  autoMatch:true,moderate:true,kinds:["supply","demand"],
  fields:[field("品类"),field("目标市场","prefer"),field("起订量","display"),field("数量","display"),field("包装","display")],
};
let store:PlatformStore;
let a:string;
let b:string;
let c:string;

beforeEach(()=>{
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  const register=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Ci-Test-Circles-932!"}).actor.actor_id;
  [a,b,c]=[register("julie"),register("brian"),register("zack")];
});
afterEach(()=>{
  store.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setup(name:string,policy:CirclePolicy) {
  const circle=store.circleHub(a,{kind:"create",confirmed:true,policy,name,description:""}).circle;
  if (!circle) throw Error("missing circle");
  const circleId=circle.id;
  const act=(actor:string,kind:string,params:object={})=>store.circleHub(actor,{kind,confirmed:true,circleId,...params});
  const view=(actor:string)=>act(actor,"view");
  const publish=(actor:string,draft:CircleDraft)=>act(actor,"publish",{draft});
  act(b,"join");
  return {act,view,publish,circleId};
}
const play=(city:string,level:string):CircleDraft=>({
  kind:"buddy",city,title:city+"周六下午找网球搭子",body:"希望一起打网球，水平"+level,fields:{活动:"网球",时间:"周六下午",水平:level},
});
const purchase:CircleDraft={kind:"demand",city:"上海",title:"采购保温杯",body:"采购销往欧洲的定制保温杯，要求可提供样品。",
  fields:{品类:"保温杯",目标市场:"欧洲",数量:"3000个"}};
const supply:CircleDraft={kind:"supply",city:"杭州",title:"工厂供应保温杯",body:"提供定制保温杯，可提供样品，支持贴牌。",
  fields:{品类:"保温杯",目标市场:"欧洲",起订量:"1000个"}};

it("separates multiple identities, suggestions, membership, feedback, notices and search by circle",()=>{
  const hz=setup("周末球友",tennis);
  const sh=setup("周末球友",{...tennis,city:"上海"});
  hz.act(b,"profile",{profile:{alias:"滨江新手",bio:"偏爱单打",notifications:false}});
  hz.publish(a,play("杭州市","3.0"));
  hz.publish(b,play("杭州","3.5"));
  sh.publish(a,play("上海","3.0"));
  sh.publish(b,play("上海","3.5"));
  const card=hz.view(a).recommendations[0];
  if (!card) throw Error("missing tennis match");
  expect(hz.view(b).notices).toEqual([]);
  expect(hz.view(b).circle?.recommendationCount).toBeUndefined();
  expect(hz.view(c).circle?.recommendationCount).toBeUndefined();
  expect(hz.view(a).circle?.recommendationCount).toBe(1);
  expect(hz.view(a).notices).toHaveLength(1);
  expect(hz.view(c).listings).toEqual([]);
  expect(hz.view(c).governance).toBeUndefined();
  expect(JSON.stringify(hz.view(a).listings)).toContain("滨江新手");
  expect(JSON.stringify(sh.view(a).listings)).not.toContain("滨江新手");
  expect(()=>hz.publish(a,play("上海","3.0"))).toThrow();
  expect(()=>sh.act(a,"contact",{listingId:card.listingId})).toThrow();
  expect(hz.act(a,"dismiss",{listingId:card.listingId}).recommendations).toEqual([]);
  expect(sh.view(a).recommendations).toHaveLength(1);
  const directory = store.circleHub(a,{kind:"discover"}).circles;
  expect(directory.find(c=>c.id===hz.circleId)?.recommendationCount).toBe(0);
  expect(directory.find(c=>c.id===sh.circleId)?.recommendationCount).toBe(1);
  const results=store.circleHub(c,{kind:"discover",city:"杭州市",query:"网球"});
  expect(results.circles.map(i=>i.id)).toEqual([hz.circleId]);
  expect(results.circles[0]?.activity7d).toBe(2);
  const query="上海 #"+sh.circleId.slice(-6).toUpperCase();
  expect(store.circleHub(c,{kind:"discover",query}).circles.map(i=>i.id)).toEqual([sh.circleId]);
  expect(store.circleHub(c,{kind:"discover",query:"滨江新手"}).circles).toEqual([]);
});

it("keeps industry matches independent of location and applies exact fields, MOQ and same-city ranking",()=>{
  const hub=setup("欧洲家居采购",trade);
  hub.act(c,"join");
  hub.publish(a,purchase);
  hub.publish(b,supply);
  hub.publish(b,{...supply,title:"起订过高",fields:{品类:"保温杯",起订量:"1万个"}});
  hub.publish(b,{...supply,title:"不同品类",fields:{品类:"服饰"}});
  hub.publish(b,purchase);
  expect(hub.view(a).recommendations).toHaveLength(1);
  hub.publish(c,{...supply,city:"上海"});
  const before=hub.view(a);
  expect(before.recommendations).toHaveLength(2);
  expect(before.recommendations[0]?.score).toBe(before.recommendations[1]?.score);
  expect(before.stats?.byKind).toEqual({supply:4,demand:2});
  const local=hub.act(a,"configure",{name:"欧洲家居采购",description:"",policy:{...trade,region:"prefer"},version:1});
  expect(local.recommendations[0]?.reasons).toContain("同城 · 上海");
  expect(local.recommendations).toHaveLength(2);
  expect(()=>hub.act(a,"configure",{name:"采购圈",description:"",policy:trade,version:1})).toThrow();
});

it("pauses prior content on a scope change and retires pending introductions, including after restoring rules",()=>{
  const hub=setup("同城网球",tennis);
  hub.publish(a,play("杭州","3.0"));
  hub.publish(b,play("杭州","3.5"));
  const id=hub.view(a).recommendations[0]?.listingId;
  hub.act(a,"contact",{listingId:id});
  expect(hub.view(b).contacts).toHaveLength(1);
  const reset=hub.act(a,"configure",{name:"上海网球",description:"",policy:{...tennis,city:"上海"},version:1});
  expect(reset.contacts).toEqual([]);
  expect(reset.recommendations).toEqual([]);
  expect(reset.listings).toMatchObject([{mine:true,state:"paused"}]);
  expect(()=>hub.act(a,"release",{listingId:id})).toThrow();
  expect(()=>hub.act(a,"contact",{listingId:id})).toThrow();
  hub.act(a,"configure",{name:"杭州网球",description:"",policy:tennis,version:2});
  expect(hub.view(b).listings).toMatchObject([{mine:true,state:"paused"}]);
  expect(()=>hub.act(b,"publish",{draft:play("杭州","3.5"),version:1})).toThrow();
  hub.publish(b,play("杭州","3.5"));
  expect(hub.view(a).listings.filter(i=>!i.mine)).toHaveLength(1);
});

it("shows aliases first, requires contact acceptance and respects declines",()=>{
  const hub=setup("保温杯供需",trade);
  hub.act(c,"join");
  hub.act(b,"profile",{profile:{alias:"杭州杯厂",bio:"主营保温杯",notifications:true}});
  const id=hub.publish(a,purchase).listings[0]?.id;
  hub.act(b,"contact",{listingId:id});
  hub.act(c,"contact",{listingId:id});
  const incoming=hub.view(a).contacts;
  const requester=incoming?.find(x=>x.alias==="杭州杯厂");
  expect(requester).toMatchObject({bio:"主营保温杯",status:"pending"});
  expect(incoming?.every(x=>!x.handle)).toBe(true);
  expect(()=>hub.act(c,"acceptContact",{contactId:requester?.id})).toThrow();
  hub.act(a,"acceptContact",{contactId:requester?.id});
  expect(hub.view(b).contacts?.[0]?.handle).toBe("julie");
  hub.act(a,"declineContact",{contactId:incoming?.find(x=>x.id!==requester?.id)?.id});
  expect(()=>hub.act(c,"contact",{listingId:id})).toThrow();
  expect(hub.view(c).contacts?.[0]?.handle).toBeUndefined();
});

it("extracts only quoted local model fields with consent, rechecks membership and never publishes", async()=>{
  const hub=setup("零售包装",trade);
  vi.stubEnv("BOTCAMP_CIRCLE_LOCAL_MODEL","synthetic");
  vi.stubEnv("BOTCAMP_CIRCLE_LOCAL_PORT","22194");
  const reply=()=>Response.json({choices:[{message:{content:JSON.stringify({包装:"纸盒",品类:"编造的数据",多余:"纸盒"})}}]});
  const fetch=vi.fn(async()=>reply());
  vi.stubGlobal("fetch",fetch);
  const input={kind:"suggest",circleId:hub.circleId,text:"采购杯子，请用纸盒"};
  await store.circleHubRequest(a,input);
  await expect(store.circleHubRequest(a,{...input,useModel:true})).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  const explicit={...input,useModel:true,confirmed:true};
  const view=await store.circleHubRequest(a,explicit);
  expect(view.suggestion?.draft.fields).toEqual({包装:"纸盒"});
  expect(hub.view(a).listings).toEqual([]);
  fetch.mockRejectedValueOnce(new Error("offline"));
  expect((await store.circleHubRequest(a,explicit)).suggestion).toMatchObject({method:"local-rules",warnings:[expect.stringContaining("模型不可用")]});
  const pending=Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(pending.promise);
  const inFlight=store.circleHubRequest(b,explicit);
  hub.act(b,"leave");
  pending.resolve(reply());
  await expect(inFlight).rejects.toThrow();
});

it("deduplicates directory alerts and applies account blocks to both members in every circle",()=>{
  const stores=[setup("杭州球友甲",tennis),setup("杭州球友乙",tennis)];
  for (const hub of stores) {
    hub.publish(a,play("杭州","3.0"));
    hub.publish(a,play("杭州","3.5"));
    hub.publish(b,play("杭州","3.0"));
    const peer=hub.view(a).recommendations[0];
    expect(hub.view(a).circle?.recommendationCount).toBe(1);
    expect(hub.view(b).circle?.recommendationCount).toBe(2);
    hub.act(a,"contact",{listingId:peer?.listingId});
    expect(hub.view(b).contacts).toHaveLength(1);
  }
  store.governance.blockActor({blocker_actor_id:b,blocked_actor_id:a});
  for (const actor of [a,b]) {
    const directory=store.circleHub(actor,{kind:"discover"});
    expect(directory.circles.map(c=>c.recommendationCount)).toEqual([0,0]);
    for (const hub of stores) {
      const view=hub.view(actor);
      expect(view.listings.every(card=>card.mine)).toBe(true);
      expect(view).toMatchObject({notices:[],recommendations:[],contacts:[]});
    }
  }
});

it("refreshes only derived pairs on a matcher upgrade and never repeats a completed migration",()=>{
  const game=setup("台球约伴",tennis);
  const order=setup("供需对接",trade);
  game.publish(a,{...play("杭州","3.0"),fields:{活动:"台球",时间:"周六下午"}});
  game.publish(b,{...play("杭州","3.0"),fields:{活动:"桌球",时间:"周六下午"}});
  order.publish(a,{...purchase,fields:{品类:"保温杯",数量:"200个"}});
  order.publish(b,{...supply,fields:{品类:"保温杯",起订量:"100箱"}});
  game.act(a,"contact",{listingId:game.view(a).recommendations[0]?.listingId});
  game.act(b,"acceptContact",{contactId:game.view(b).contacts?.[0]?.id});
  game.act(b,"dismiss",{listingId:game.view(b).recommendations[0]?.listingId});
  const db=store.getDatabaseHandle();
  // Old version missed synonyms, and matched conflicting units.
  db.exec(`DROP TABLE circle_match_meta;
    DELETE FROM circle_suggestions;
    INSERT INTO circle_suggestions SELECT l.circle,l.id,r.id,70,'[]' FROM circle_cards l
      JOIN circle_cards r ON l.circle=r.circle
      WHERE json_extract(l.draft,'$.kind')='demand' AND json_extract(r.draft,'$.kind')='supply';`);
  expect(game.view(a).recommendations).toHaveLength(0);
  expect(order.view(a).recommendations).toHaveLength(1);
  const snapshot=()=>["circle_cards","circle_contacts","circle_card_feedback","circle_policies"]
    .map(table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());
  const before=snapshot();
  new CircleHub(db);
  expect(snapshot()).toEqual(before);
  expect(game.view(a).recommendations).toHaveLength(1);
  expect(game.view(a).notices).toHaveLength(1);
  expect(game.view(a).contacts?.[0]?.handle).toBe("brian");
  expect(game.view(b)).toMatchObject({recommendations:[],notices:[]});
  expect(order.view(a)).toMatchObject({recommendations:[],notices:[],stats:{matches:0}});
  db.exec(`CREATE TEMP TRIGGER guard_rematch BEFORE DELETE ON circle_suggestions
    BEGIN SELECT RAISE(ABORT,'repeated migration'); END;`);
  expect(()=>new CircleHub(db)).not.toThrow();
});

it("rolls back both pair deletion and version marker if refreshing pairs fails",()=>{
  const game=setup("球友",tennis);
  game.publish(a,play("杭州","3.0"));
  game.publish(b,play("杭州","3.5"));
  const db=store.getDatabaseHandle();
  db.exec(`DROP TABLE circle_match_meta;
    CREATE TEMP TRIGGER fail_rematch BEFORE INSERT ON circle_suggestions
    BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  expect(()=>new CircleHub(db)).toThrow("interrupted");
  expect(game.view(a).recommendations).toHaveLength(1);
  expect(db.prepare("SELECT * FROM circle_match_meta").all()).toEqual([]);
  db.exec("DROP TRIGGER fail_rematch");
  new CircleHub(db);
  expect(db.prepare("SELECT * FROM circle_match_meta").all()).toHaveLength(1);
});

it("applies global V55 recommendation opt-outs across circles without changing contact consent",()=>{
  const hubs=[setup("同城球友",tennis),setup("同城周末",tennis)];
  for (const hub of hubs) {
    hub.publish(a,play("杭州","3.0"));
    hub.publish(b,play("杭州","3.5"));
    expect(hub.view(a).notices).toHaveLength(1);
    hub.act(a,"contact",{listingId:hub.view(a).recommendations[0]?.listingId});
    hub.act(b,"acceptContact",{contactId:hub.view(b).contacts?.[0]?.id});
  }
  const discovery=new V55Discovery(store.getDatabaseHandle());
  for (const hub of hubs) {
    const circleId=hub.circleId;
    for (const actor of [a,b]) discovery.save(actor,{
      circleId,alias:actor===a?"主持":"伙伴",goal:"共同办活动",
      offers:[actor===a?"活动场地":"活动组织"],needs:[actor===a?"活动组织":"活动场地"],
      term:"short",modes:["project"],availability:"本周六",confirmed:true,
      sharing:{audience:"members",relay:["offers","needs","availability"],prechat:true,identity:"alias",
        expiresAt:new Date(Date.now()+86400000).toISOString()},
    });
    const opportunity=discovery.list(a,{circleId}).opportunities[0];
    if (!opportunity) throw Error("expected scoped opportunity");
    discovery.feedback(a,opportunity.opportunityId,hub===hubs[0]?"busy":"block",circleId);
    if (hub===hubs[0]) expect(hub.view(a).recommendations).toHaveLength(1);
  }
  for (const actor of [a,b]) {
    expect(store.circleHub(actor,{kind:"discover"}).circles.map(i=>i.recommendationCount)).toEqual([0,0]);
    for (const hub of hubs) {
      expect(hub.view(actor)).toMatchObject({recommendations:[],notices:[],contacts:[{status:"accepted"}]});
      expect(hub.view(actor).listings).toHaveLength(2);
    }
  }
  expect(store.isBlockedEitherDirection(a,b)).toBe(false);
  for (const hub of hubs) {
    hub.act(c,"join");
    hub.publish(c,play("杭州","3.5"));
    expect(hub.view(c).recommendations).toHaveLength(2);
    expect(hub.view(a).recommendations).toHaveLength(1);
  }
});

it("suspends a pending invitation during an account block without admitting the recipient",()=>{
  for (const [blocker,blocked] of [[a,b],[b,a]] as const) {
    const circle=store.circleHub(a,{kind:"create",confirmed:true,name:"邀请圈",description:"",
      policy:{...tennis,admission:"invite"}}).circle;
    if (!circle) throw Error("Missing circle");
    const act=(actor:string,kind:string,params:object={})=>store.circleHub(actor,{kind,circleId:circle.id,confirmed:true,...params});
    for (const handle of ["zack","brian"]) act(a,"invite",{handle});
    act(c,"join");act(c,"publish",{draft:play("杭州","3.0")});
    expect(act(b,"view").circle?.status).toBe("invited");
    const block={blocker_actor_id:blocker,blocked_actor_id:blocked};
    store.governance.blockActor(block);
    expect(act(b,"view")).toMatchObject({circle:{status:"outside"},listings:[]});
    expect(()=>act(b,"join")).toThrow("当前无法接受这份邀请");
    expect(act(b,"view").listings).toEqual([]);
    act(a,"revokeInvite",{handle:"brian"});
    store.governance.unblockActor(block);
    expect(()=>act(b,"join")).toThrow();
    act(a,"invite",{handle:"brian"});
    expect(act(b,"join").listings).toHaveLength(1);
  }
});
