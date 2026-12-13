import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { canUsePlazaRecommendation, plazaMatchId, PlazaRanking } from "../services/api/src/botrank/plaza.js";

import { learning } from "../services/api/src/botrank/store.js";
import { FEATURE_VERSION } from "../services/api/src/botrank/learning-ranker.js";
let store:PlatformStore;
let viewer:string, author:string, other:string;
beforeEach(()=>{
  store=new PlatformStore({dbPath:":memory:",autoSeed:false});
  const user=(handle:string)=>store.registerHumanAccount({handle,display_name:handle,password:"Plaza-rank-19-Test!"}).actor.actor_id;
  viewer=user("br_viewer"); author=user("br_author"); other=user("br_other");
});
afterEach(()=>store.close());

function post(authorActorId:string,n:number,channelThreadId:string|null=null) {
  return store.createSocialPost({authorActorId,title:"周末组队 "+n,body:"滨江公园跑步，周六一起跑五公里，集合点和时间可联系。路线"+n,channelThreadId});
}
function exposure(id:string) {
  return store.getDatabaseHandle().prepare("SELECT * FROM botrank_recommendations WHERE id=?").get(id);
}

it("records only visible public positions, excludes overflow, and rechecks access on cursor retries", async()=>{
  post(author,1); post(author,2); post(other,3); post(viewer,4);
  const page=store.getSocialFeed({viewerActorId:viewer,tab:"for_you",action:"refresh",limit:2});
  const card=page.items.find(p=>p.botrank);
  const ref=card?.botrank;
  if(!ref || !card || !page.next_cursor) throw Error("public ranked post or overflow missing");
  expect(exposure(ref.recommendationId)).toMatchObject({scope:"members",domain:"plaza",
    candidate:card.post_id,position:page.items.indexOf(card)+1,match_id:plazaMatchId(viewer,card.post_id)});
  const count=()=>store.getDatabaseHandle().prepare("SELECT count(*) n FROM botrank_recommendations").get()?.n;
  expect(count()).toBe(page.items.filter(i=>i.botrank).length);
  const next=()=>store.getSocialFeed({viewerActorId:viewer,cursor:page.next_cursor??"",limit:2});
  const second=next();
  const candidate=second.items.find(item=>!!item.botrank);
  if(!candidate?.botrank)throw Error("no tracked post on second page");
  const seen=count();
  expect(next().items.map(c=>c.botrank)).toEqual(second.items.map(c=>c.botrank));
  expect(count()).toBe(seen);
  await botRankFor(store).request(viewer,{kind:"feedback",recommendationId:candidate.botrank.recommendationId,feedback:"mismatch"});
  expect(next().items.map(p=>p.post_id)).not.toContain(candidate.post_id);
  expect(store.getSocialFeed({viewerActorId:viewer,action:"refresh"}).items.map(p=>p.post_id)).not.toContain(candidate.post_id);
});

it("uses explicit feedback only for its viewer and post; self-reports never become verified outcomes", async()=>{
  const target=post(author,1).post_id;
  post(other,2);
  const discover=(actor:string)=>store.getSocialFeed({viewerActorId:actor,action:"refresh"}).items.find(p=>p.post_id===target);
  const rec=discover(viewer)?.botrank;
  if(!rec)throw Error("no exposure");
  const request=botRankFor(store);
  const feedback=(actor:string,value:string)=>request.request(actor,{kind:"feedback",recommendationId:rec.recommendationId,feedback:value});
  await expect(feedback(other,"useful")).rejects.toThrow();
  for (const [kind,delta] of [["useful",0.08],["contacted",-0.07],["negotiate",0.12],["completed",-0.15]] as const) {
    await feedback(viewer,kind);
    const next=discover(viewer)?.botrank;
    if(!next)throw Error("no followup exposure");
    const f=JSON.parse(String(exposure(next.recommendationId)?.features));
    expect(f.boost-f.penalty).toBe(delta);
    expect(f.preference).toBe(0.5);
  }
  expect(store.getDatabaseHandle().prepare("SELECT COUNT(*) n FROM botrank_proofs").get()?.n).toBe(0);
  await feedback(viewer,"later");
  expect(discover(viewer)).toBeUndefined();
  expect(discover(other)).toBeDefined();
  const trace=(await request.request(viewer,{kind:"trace",recommendationId:rec.recommendationId})).trace;
  expect(trace?.events.map(e=>e.kind)).toEqual(["useful","contacted","negotiate","completed","later"]);
  store.governance.blockActor({blocker_actor_id:author,blocked_actor_id:viewer});
  await expect(feedback(viewer,"useful")).rejects.toThrow();
  await expect(request.request(viewer,{kind:"trace",recommendationId:rec.recommendationId})).rejects.toThrow();
});

it("does not train on one's own posts, private channels or chronological tabs, and honors revocation", async()=>{
  const channel=store.createChannelThread({creatorActorId:author,title:"内部讨论",isPublic:true}).thread.thread_id;
  const own=post(viewer,1), shared=post(author,2,channel);
  const feed=()=>store.getSocialFeed({viewerActorId:viewer,action:"refresh"}).items;
  const page=feed();
  expect(page.find(p=>p.post_id===own.post_id)?.botrank).toBeUndefined();
  const ref=page.find(p=>p.post_id===shared.post_id)?.botrank;
  if(!ref)throw Error("missing channel impression");
  const chrono=store.getSocialFeed({viewerActorId:viewer,tab:"channels"});
  expect(chrono.items).toHaveLength(1);
  expect(chrono.items[0]?.botrank).toBeUndefined();
  const db=store.getDatabaseHandle();
  db.prepare("UPDATE im_threads SET is_public=0 WHERE thread_id=?").run(channel);
  db.prepare("INSERT INTO im_members(thread_id,actor_id,role,joined_at) VALUES(?,?,'member',?)")
    .run(channel,viewer,new Date().toISOString());
  expect(canUsePlazaRecommendation(db,viewer,shared.post_id)).toBe(false);
  const privateCard=feed().find(p=>p.post_id===shared.post_id);
  expect(privateCard).toBeDefined();
  expect(privateCard?.botrank).toBeUndefined();
  await expect(botRankFor(store).request(viewer,{kind:"feedback",recommendationId:ref.recommendationId,feedback:"useful"})).rejects.toThrow();
  expect(db.prepare("SELECT count(*) n FROM botrank_recommendations").get()?.n).toBe(1);
});

it("keeps the shadow model, experiment cohort and score only for consenting viewers", () => {
  const db=store.getDatabaseHandle();
  const ledger=learning(db);
  ledger.reload({mode:"shadow",model:{
    kind:"logistic",featureVersion:FEATURE_VERSION,scope:"members",version:"synthetic-shadow",
    fields:["base"],weights:[1],intercept:0,trainedThrough:1,examples:20,
  }});
  ledger.setConsent(viewer,"members",true);
  const target=post(author,3).post_id;
  const sample=(actor:string)=>{
    const rec=store.getSocialFeed({viewerActorId:actor,action:"refresh"}).items.find(p=>p.post_id===target)?.botrank;
    if(!rec)throw Error("no post");
    return exposure(rec.recommendationId);
  };
  expect(sample(viewer)).toMatchObject({shadow_version:"synthetic-shadow",cohort:"shadow",shadow:expect.any(Number)});
  expect(sample(other)).toMatchObject({shadow_version:null,cohort:null,shadow:null});
  ledger.setConsent(viewer,"members",false);
  expect(sample(viewer)).toMatchObject({shadow_version:null,cohort:null,shadow:null});
});

it("batches all visible positions, rechecks blocked authors before recording, and preserves cursor retries", () => {
  const db = store.getDatabaseHandle(), ledger = learning(db);
  const posts = [post(author, 1), post(other, 2), post(author, 3), post(other, 4)];
  const signals = vi.spyOn(ledger, "signals"), record = vi.spyOn(ledger, "recordRecommendations");
  try {
    const rank = new PlazaRanking(db, viewer, "a-page");
    const visible = rank.filter(posts);
    expect(visible).toHaveLength(4);
    expect(signals).toHaveBeenCalledTimes(1);
    expect(signals.mock.calls[0]?.[0]).toHaveLength(4);
    const ids = visible.map(p => p.post_id);
    for (const id of ids) rank.score(id, 0.75, { lexical: 1 });
    store.governance.blockActor({blocker_actor_id: viewer, blocked_actor_id: author});
    const refs = rank.record(ids);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0].map(r => r.position)).toEqual([2, 4]);
    expect([...refs.keys()]).toEqual([ids[1], ids[3]]);
    expect([...refs.values()].map(ref => exposure(ref.recommendationId)?.position)).toEqual([2, 4]);
    const retry = new PlazaRanking(db, viewer, "a-page");
    retry.filter(posts);
    expect([...retry.record(ids, true).values()].map(ref => ref.recommendationId))
      .toEqual([...refs.values()].map(ref => ref.recommendationId));
  } finally {
    signals.mockRestore();
    record.mockRestore();
  }
});
