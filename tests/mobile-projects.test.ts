import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { V55Home, V55Project } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { collaborationFor, closeCollaboration, V55Collaboration } from "../services/api/src/a2a/v55-projects.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No server");
  return addr.port;
}

const endpoint = "/v1/platform/collaboration";
const modelName = "test/local";
const first = (h: V55Home) => {
  const project = h.projects[0];
  if (!project) throw Error("No project");
  return project;
};
function manualReply(p: V55Project, text: string) {
  return {kind:"submit-step", projectId:p.id, round:p.round, confirmed:true, stepId:p.manualStep?.id, text};
}

async function setup() {
  vi.useFakeTimers({toFake:["Date"]});
  vi.stubEnv("BOTCAMP_PROJECT_LOCAL_MODEL", undefined);
  vi.stubEnv("BOTCAMP_PROJECT_LOCAL_PORT", undefined);
  vi.stubEnv("BOTCAMP_PROJECT_LOCAL_CONCURRENCY", undefined);
  const gw = new BotCampApiGateway({deploymentMode:"saas", cleanWorkspaceBootstrap:true, autoSeedPlatform:false,
    maintenanceIntervalMs:600_000, allowDevImpersonation:false});
  cleanup.push(() => gw.close());
  const url = "http://127.0.0.1:" + await listen(gw.createNodeHttpServer());
  const store = gw.platformStore;
  const service = collaborationFor(store);
  const person = (handle: string) => {
    const {session_token, actor} = store.registerHumanAccount({
      handle, display_name:handle, password:"A!3"+randomUUID(),
    });
    const request = async (body?: object, status=200) => {
      const res = await fetch(url+endpoint, {
        method: body ? "POST" : "GET",
        headers: {authorization:"Bearer " + session_token,"Content-Type":"application/json"},
        ...(body ? {body:JSON.stringify(body)} : {}),
      });
      const value = await res.json() as V55Home;
      expect(res.status,JSON.stringify(value).slice(0,350)).toBe(status);
      return value;
    };
    return {id:actor.actor_id, token:session_token, request, view:async () => first(await request())};
  };
  const a = person("mobile_host");
  const b = person("mobile_guest");
  const save = (host:boolean) => ({kind:"save", intent:{
    alias:host ? "产品方" : "活动方", goal:host ? "增长" : "实操课",
    offers:host ? ["试用产品"] : ["社群成员"], needs:host ? ["试用团队"] : ["实操课题"],
    availability:"本周", term:"either", modes:["workshop"], confirmed:true,
    proof:"私人材料", sharing:{audience:"members", relay:["goal","offers","needs","availability"], identity:"alias",
      prechat:true, expiresAt:new Date(Date.now()+864000000).toISOString()},
  }});
  await a.request(save(true));
  const listing = await b.request(save(false));
  const opportunityId = listing.discovery.opportunities[0]?.opportunityId;
  const projectId = first(await a.request({kind:"invite",opportunityId,text:"共同准备工作坊"})).id;
  await b.request({kind:"accept",projectId});
  await a.request({kind:"message",projectId,text:"群聊内容不应发给模型"});
  const propose = {kind:"message",projectId,text:"@青禾 @海星 请写活动手册"};
  await a.request(propose);
  const round = {projectId, round:1};
  const grant = {kind:"grant",provider:"manual",confirmed:true,...round};
  const tick = () => {
    vi.setSystemTime(Date.now()+5000);
    service.advanceDue();
  };
  return {a,b,gw,store,service,grant,round,propose,tick,url,person,save};
}

/** Real localhost transport, synthetic model. No user data, external service or account model. */
async function model(respond: (i: number) => Promise<string | undefined>) {
  const calls: {path?:string | undefined; auth?:string | undefined; body:Record<string,unknown>}[] = [];
  const port = await listen(createServer(async (req,res) => {
    let body = "";
    for await (const data of req) body += data;
    const i = calls.length;
    calls.push({path:req.url,auth:req.headers.authorization,body:JSON.parse(body) as Record<string,unknown>});
    const content = await respond(i);
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify({choices:[{finish_reason:content?"stop":"length",message:{role:"assistant",content}}]}));
  }));
  vi.stubEnv("BOTCAMP_PROJECT_LOCAL_MODEL",modelName);
  vi.stubEnv("BOTCAMP_PROJECT_LOCAL_PORT",String(port));
  return calls;
}

describe("No-device collaboration", () => {
  it("returns exactly the human's pending work, joins both drafts and binds approvals across HTTP, CLI and MCP", async () => {
    const {a,b,service,grant,round,url,person} = await setup();
    expect(await a.request()).toMatchObject({bots:[],devices:[]});
    expect(await b.request()).toMatchObject({bots:[],devices:[]});
    await a.request({...grant,confirmed:false},403);
    await a.request({...grant,deviceId:"not-allowed"},400);
    await a.request(grant);
    expect((await a.view()).manualStep).toBeUndefined();
    await b.request(grant);
    const plan = await a.view();
    expect(plan.manualStep).toMatchObject({step:"plan",maxChars:12000});
    expect(plan.manualStep?.prompt).toContain("请写活动手册");
    expect(plan.manualStep?.prompt).not.toMatch(/群聊内容|私人材料/);
    expect((await b.view()).manualStep).toBeUndefined();
    expect(service.links(a.id)).toMatchObject([{needsAction:true,round:1}]);
    expect(service.links(b.id)).toMatchObject([{needsAction:false}]);
    const bridge = new LocalReverseMcpBridge({apiUrl:url,collaboration:{sessionToken:a.token,projectIds:[plan.id]}});
    const rpc = (name:string,args:object) => bridge.handleMcpJsonRpcMessage({
      jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args},
    });
    const status = JSON.stringify(await rpc("collaboration.status",{}));
    expect(status).toContain("pending_manual_step");
    expect(status).not.toMatch(/请写活动手册|stepId|manualStep|prompt|私人材料/);
    const input = manualReply(plan, "青禾写体验，海星写报名");
    expect(await rpc("collaboration.submit-step",input)).toHaveProperty("error");
    await person("outsider").request(input,403);
    await b.request(input,409);
    await a.request({...input,confirmed:false},403);
    await a.request({...input,text:"x".repeat(12001)},400);
    const cli = await runCollabCli(["submit-step","--api-url",url,"--token",a.token,"--json",JSON.stringify(input)]);
    expect(cli).toMatchObject({ok:true,data:{projects:[{phase:"writing",manualStep:{step:"draftA"}}]}});
    await a.request(input,409);
    const x = await a.view();
    const y = await b.view();
    expect(x.manualStep?.id).not.toEqual(y.manualStep?.id);
    const draft = manualReply(x,"分组试用");
    await b.request(draft,409);
    await a.request(draft);
    expect((await a.view()).manualStep).toBeUndefined();
    expect(JSON.stringify(await b.view())).not.toContain("分组试用");
    await b.request(manualReply(y,"报名细节"));
    const merge = await a.view();
    expect(merge.manualStep?.prompt).toMatch(/分组试用.*报名细节/);
    await a.request(manualReply(merge,"工作坊说明"));
    const review = await b.view();
    expect(review.manualStep?.prompt).toContain("工作坊说明");
    await b.request(manualReply(review,"复核完毕"));
    const done = await a.view();
    expect(done).toMatchObject({phase:"review",myGrant:null,artifact:{
      text:"工作坊说明",review:"复核完毕",contributions:[{method:"manual"},{method:"manual"}],
    }});
    const vote = {kind:"approve",...round,hash:done.artifact?.hash};
    await a.request({...vote,hash:"stale"},409);
    expect(first(await a.request(vote)).phase).toBe("review");
    expect(first(await b.request(vote)).phase).toBe("delivered");
  });

  it("rejects late responses after withdrawal and expiry, including a previous round's work", async () => {
    const {a,b,round,grant,propose,tick} = await setup();
    await a.request(grant);
    await b.request(grant);
    const work = manualReply(await a.view(),"分工");
    await b.request({kind:"stop",...round});
    await a.request(work,409);
    expect((await a.view()).manualStep).toBeUndefined();
    await b.request({...propose,text:propose.text+"。每步不超过5字。"});
    await a.request({...grant,round:2});
    await b.request({...grant,round:2});
    await a.request({...work,round:2},409);
    const plan = await a.view();
    expect(plan.manualStep?.maxChars).toBe(5);
    await a.request(manualReply(plan,"文本超过五个字"),400);
    vi.setSystemTime(Date.now()+86400001);
    expect((await a.view()).manualStep).toBeUndefined();
    await a.request(manualReply(plan,"正文"),409);
    tick();
    expect((await a.view()).phase).toBe("stopped");
  });

  it("processes five bounded on-host calls, never exposing private chat or using any external account", async () => {
    const {a,b,grant,tick,service,gw} = await setup();
    await a.request({...grant,provider:"managed"},409);
    const replies = ["各自分工","独立稿一","独立稿二","综合成果","复核合格"];
    const calls = await model(async i => replies[i]);
    const budgets = (await a.request()).managedBudget;
    expect(budgets).toMatchObject({host:{maxCalls:3},guest:{maxCalls:2}});
    const auto = {...grant,provider:"managed"};
    await a.request({...auto,budget:{...budgets?.host,maxCalls:4}},409);
    await a.request({...auto,budget:budgets?.host});
    tick();
    expect(calls).toHaveLength(0);
    await b.request({...auto,budget:budgets?.guest});
    // No human API polling after the two grants. Advance only the regular gateway maintenance hook.
    for (let i=0;i<5;i++) {
      vi.setSystemTime(Date.now()+5000);
      gw.runMaintenanceSweep();
      service.advanceDue();
      await vi.waitFor(() => {
        const db = gw.platformStore.getDatabaseHandle();
        const row = db.prepare("SELECT state FROM v55_rooms WHERE id=?").get(grant.projectId);
        if (i < 4) expect(String(row?.["state"])).toContain(replies[i]);
        else {
          // Private mobile inputs and queued outputs are cleared on conversion to a joint revision.
          expect(JSON.parse(String(row?.["state"]))).not.toHaveProperty("mobile");
          const revision = db.prepare("SELECT body FROM v55_revisions WHERE room_id=? AND version=1").get(grant.projectId);
          expect(JSON.parse(String(revision?.["body"]))).toMatchObject({review:replies[i]});
        }
      }, {timeout:3000});
    }
    tick();
    expect(calls).toHaveLength(5);
    for (const c of calls) {
      expect(c.path).toBe("/v1/chat/completions");
      expect(c.auth).toBeUndefined();
      expect(c.body).toMatchObject({model:modelName,stream:false,max_tokens:1536});
      expect(JSON.stringify(c.body)).not.toMatch(/群聊内容|私人材料|tools|Bearer|projectId/);
    }
    const p = await a.view();
    expect(p).toMatchObject({phase:"review",myGrant:null,artifact:{text:"综合成果",review:"复核合格",
      contributions:[{method:"managed"},{method:"managed"}]}});
    expect(JSON.stringify(p)).not.toContain("configId");
  });

  it("withdraws a running model grant without accepting late content or issuing a retry", async () => {
    const {a,b,grant,tick,round} = await setup();
    const delayed = Promise.withResolvers<string>();
    const calls = await model(() => delayed.promise);
    await a.request({...grant,provider:"managed",budget:(await a.request()).managedBudget?.host});
    await b.request(grant);
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    tick();
    await b.request({kind:"stop",...round});
    delayed.resolve("迟到的分工");
    await new Promise(resolve=>setTimeout(resolve,40));
    tick();
    expect(calls).toHaveLength(1);
    const p = await a.view();
    expect(p.phase).toBe("stopped");
    expect(JSON.stringify(p)).not.toContain("迟到的分工");
  });

  it("queues the second draft until a slot is free, keeping both original 90 second limits", async () => {
    const {a,b,grant,store,tick} = await setup();
    const draftA = Promise.withResolvers<string>();
    const draftB = Promise.withResolvers<string>();
    const calls = await model(async i => ["分工",draftA.promise,draftB.promise,"成稿","复核"][i]);
    const budgets = (await a.request()).managedBudget;
    if (!budgets) throw Error("No managed budget");
    await a.request({...grant,provider:"managed",budget:budgets.host});
    await b.request({...grant,provider:"managed",budget:budgets.guest});
    const state = () => {
      const row = store.getDatabaseHandle().prepare("SELECT state FROM v55_rooms WHERE id=?").get(grant.projectId);
      return JSON.parse(String(row?.["state"]));
    };
    tick();
    await vi.waitFor(() => expect(state().phase).toBe("writing"));
    tick();
    const started = Date.now();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    tick();
    expect(state().mobile.draftB.startedAt).toBeUndefined();
    vi.setSystemTime(started+46_000);
    draftA.resolve("甲稿");
    await vi.waitFor(() => expect(state().mobile.draftA.output?.text).toBe("甲稿"));
    tick();
    const next = Date.now();
    expect(state().mobile.draftB.startedAt).toBe(next);
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    vi.setSystemTime(next+54_000);
    draftB.resolve("乙稿");
    await vi.waitFor(() => expect(state().phase).toBe("merging"));
    tick();
    await vi.waitFor(() => expect(state().phase).toBe("reviewing"));
    tick();
    await vi.waitFor(() => expect(state().phase).toBe("review"));
    expect(calls).toHaveLength(5);
    expect((await a.view()).artifact?.text).toBe("成稿");
  });

  it("allows two concurrent drafts only on an explicitly configured two-slot model and cancels both", async () => {
    const {a,b,grant,tick,round} = await setup();
    vi.stubEnv("BOTCAMP_PROJECT_LOCAL_CONCURRENCY","2");
    const drafts = Promise.withResolvers<string>();
    const calls = await model(async i => i===0 ? "分工" : drafts.promise);
    const budgets = (await a.request()).managedBudget;
    if (!budgets) throw Error("No managed budget");
    await a.request({...grant,provider:"managed",budget:budgets.host});
    await b.request({...grant,provider:"managed",budget:budgets.guest});
    tick();
    await vi.waitFor(async () => expect((await a.view()).phase).toBe("writing"));
    tick();
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    await b.request({kind:"stop",...round});
    drafts.resolve("已撤权的输出");
    tick();
    const p = await a.view();
    expect(p).toMatchObject({phase:"stopped",myGrant:null,artifact:null});
    expect(JSON.stringify(p)).not.toContain("已撤权的输出");
    expect(calls).toHaveLength(3);
  });

  it("falls back to one slot on invalid configuration and never extends the first grant while queued", async () => {
    const {a,b,grant,tick} = await setup();
    vi.stubEnv("BOTCAMP_PROJECT_LOCAL_CONCURRENCY","3");
    const draft = Promise.withResolvers<string>();
    const calls = await model(async i => i===0 ? "分工" : draft.promise);
    const budgets = (await a.request()).managedBudget;
    if (!budgets) throw Error("No managed budget");
    const expiry = Date.now()+86_400_000;
    await a.request({...grant,provider:"managed",budget:budgets.host});
    vi.setSystemTime(expiry-30_000);
    await b.request({...grant,provider:"managed",budget:budgets.guest});
    tick();
    await vi.waitFor(async () => expect((await a.view()).phase).toBe("writing"));
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    tick();
    vi.setSystemTime(expiry);
    draft.resolve("过期后的正文");
    await vi.waitFor(async () => expect((await b.view()).phase).toBe("stopped"));
    tick();
    const p = await b.view();
    expect(p.messages.at(-1)?.text).toContain("授权过期");
    expect(p).toMatchObject({myGrant:null,artifact:null});
    expect(calls).toHaveLength(2);
  });

  it("serves another waiting room before the next draft and rechecks revocation while queued", async () => {
    const {a,b,person,grant,save,store,tick,round} = await setup();
    const c = person("third_owner");
    const listing = await c.request(save(false));
    const opportunityId = listing.discovery.opportunities[0]?.opportunityId;
    const invitation = await a.request({kind:"invite",opportunityId,text:"第二场"});
    const projectId = invitation.projects.find(p=>p.opportunityId===opportunityId)?.id;
    if (!projectId) throw Error("No second project");
    await c.request({kind:"accept",projectId});
    await a.request({kind:"message",projectId,text:"@青禾 @海星 请写第二场的通知"});
    const firstPlan = Promise.withResolvers<string>();
    const secondPlan = Promise.withResolvers<string>();
    const calls = await model(async i => i===0 ? firstPlan.promise : secondPlan.promise);
    const budgets = (await a.request()).managedBudget;
    if (!budgets) throw Error("No managed budget");
    const hostGrant = {...grant,provider:"managed",budget:budgets.host};
    const peerGrant = {...grant,provider:"managed",budget:budgets.guest};
    await a.request(hostGrant);
    await b.request(peerGrant);
    vi.setSystemTime(Date.now()+100);
    await a.request({...hostGrant,projectId});
    await c.request({...peerGrant,projectId});
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(JSON.stringify(calls[0])).toContain("请写活动手册");
    const other = new V55Collaboration(store);
    cleanup.push(() => other.close());
    vi.setSystemTime(Date.now()+5000);
    other.advanceDue();
    firstPlan.resolve("第一场分工");
    await vi.waitFor(async () => expect((await b.view()).phase).toBe("writing"));
    expect(calls).toHaveLength(1);
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(JSON.stringify(calls[1])).toContain("请写第二场的通知");
    await b.request({kind:"stop",...round});
    await c.request({kind:"stop",projectId,round:1});
    secondPlan.resolve("迟到的第二场分工");
    tick();
    expect((await a.request()).projects.map(p=>p.phase)).toEqual(["stopped","stopped"]);
    expect(calls).toHaveLength(2);
  });

  it("discards a result exactly at the request deadline, independently of maintenance", async () => {
    const {a,b,grant,tick} = await setup();
    const late = Promise.withResolvers<string>();
    const calls = await model(() => late.promise);
    await a.request({...grant,provider:"managed",budget:(await a.request()).managedBudget?.host});
    await b.request(grant);
    tick();
    const deadline = Date.now()+90_000;
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    vi.setSystemTime(deadline);
    late.resolve("超时输出不可用");
    await vi.waitFor(async () => expect((await a.view()).phase).toBe("stopped"));
    const p = await b.view();
    expect(p.messages.at(-1)?.text).toContain("超时");
    expect(p).toMatchObject({plan:"",myGrant:null,artifact:null});
    tick();
    expect(calls).toHaveLength(1);
  });

  it("rejects a changed model before dispatch and stops rather than sending to it", async () => {
    const {a,b,grant,tick} = await setup();
    const calls = await model(async () => "never");
    await a.request({...grant,provider:"managed",budget:(await a.request()).managedBudget?.host});
    await b.request(grant);
    vi.stubEnv("BOTCAMP_PROJECT_LOCAL_MODEL","unexpected");
    tick();
    expect(calls).toHaveLength(0);
    expect((await a.view()).phase).toBe("stopped");
  });

  it("does not replay an in-flight generation after the project service restarts", async () => {
    const {a,b,grant,tick,store} = await setup();
    const delayed = Promise.withResolvers<string>();
    const calls = await model(() => delayed.promise);
    await a.request({...grant,provider:"managed",budget:(await a.request()).managedBudget?.host});
    await b.request(grant);
    tick();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    closeCollaboration(store);
    const resumed = collaborationFor(store);
    vi.setSystemTime(Date.now()+10_000);
    resumed.advanceDue();
    delayed.resolve("旧进程未完成的分工");
    vi.setSystemTime(Date.now()+90_001);
    resumed.advanceDue();
    await new Promise(resolve=>setTimeout(resolve,30));
    expect(calls).toHaveLength(1);
    expect(await a.view()).toMatchObject({phase:"stopped",plan:"",myGrant:null});
  });

  it("flags unverified links and keeps the same review and return decision for both parties", async () => {
    const {a,b,grant,propose,round} = await setup();
    await a.request({kind:"stop",...round});
    await a.request({...propose,text:propose.text+"。写一段48字左右的通知，不得包含网址。每步不超过220字。"});
    for (const actor of [a,b]) await actor.request({...grant,round:2});
    await a.request(manualReply(await a.view(),"分工"));
    await b.request(manualReply(await b.view(),"乙报名"));
    await a.request(manualReply(await a.view(),"甲试用"));
    const merge = await a.view();
    expect(merge.manualStep?.prompt).toContain("不得杜撰网址");
    expect(merge.manualStep?.prompt).toContain("成品篇幅目标为 48 字");
    expect(merge.manualStep?.prompt).not.toContain("约 132 字");
    await a.request(manualReply(merge,"报名请见 https://example.org/event"));
    await b.request(manualReply(await b.view(),"需要确认地址"));
    const review = (await a.view()).artifact;
    expect(review?.cautions).toHaveLength(2);
    expect((await b.view()).artifact?.cautions).toEqual(review?.cautions);
    expect(review?.mineAccepted).toBe(false);
    const revise = first(await b.request({kind:"revise",round:2,projectId:round.projectId,hash:review?.hash}));
    expect(revise.phase).toBe("stopped");
    expect(revise.previous[0]?.cautions).toEqual(review?.cautions);
  });

  it("does not publish or repeat incomplete model output", async () => {
    const {a,b,grant,tick} = await setup();
    const calls = await model(async () => undefined);
    await a.request({...grant,provider:"managed",budget:(await a.request()).managedBudget?.host});
    await b.request(grant);
    tick();
    await vi.waitFor(async () => expect((await a.view()).phase).toBe("stopped"));
    tick();
    expect(calls).toHaveLength(1);
    expect((await a.view()).plan).toBe("");
  });

  it("retains paired-device checks in a mixed project and cancels the pending Runner step", async () => {
    const {a,b,grant,round,store,tick} = await setup();
    const ownerActorId = b.id;
    const botId = store.createBotActor({ownerActorId,displayName:"设备助手",botEngine:"local_oar",
      oarRuntimeFamily:"codex",a2aCardVisibility:"private",systemPrompt:"设备端私有资料"}).actor_id;
    const pair = store.createRunnerPairIntent({ownerActorId});
    const device = store.exchangeRunnerPairCode({shortCode:pair.short_code});
    const selection = {...round,kind:"grant",provider:"local",deviceId:device.device_id,botId};
    await a.request(selection,403);
    await b.request(selection);
    await a.request(grant);
    await a.request(manualReply(await a.view(),"分工"));
    const db = store.getDatabaseHandle();
    const row = db.prepare("SELECT job_id FROM v55_execution_jobs WHERE peer_owner_id=?").get(a.id);
    const id = String(row?.["job_id"]);
    expect(store.v55Execution.activeGrant(store.getRunnerBotJob(id))?.provider).toBe("local");
    await a.request({kind:"stop",...round});
    tick();
    expect(store.v55Execution.read(id).status).toBe("canceled");
  });
});
