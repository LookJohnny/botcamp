import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { collaborationEndpoint, type CircleHubView, type CirclePolicy, type V55Home } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const release of cleanup.splice(0).reverse()) await release();
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "botcamp-circle-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const db = join(root, "platform.sqlite");
  const gateway = new BotCampApiGateway({
    deploymentMode: "saas", platformDbPath: db, cleanWorkspaceBootstrap: true,
    autoSeedPlatform: false, allowDevImpersonation: false,
  });
  cleanup.push(() => gateway.close());
  const server = gateway.createNodeHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local test endpoint");
  const apiUrl = "http://127.0.0.1:" + address.port;
  const store = gateway.platformStore;
  const account = (handle: string) => {
    const { session_token: token } = store.registerHumanAccount({
      handle, display_name: handle, password: "Circle-Synthetic!123",
    });
    const http = async (path: string, body?: object, status = 200) => {
      const response = await fetch(apiUrl + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const data: unknown = await response.json();
      expect(response.status, JSON.stringify(data).slice(0, 250)).toBe(status);
      if (status === 200) expect(response.headers.get("cache-control")).toContain("no-store");
      return data;
    };
    const hub = (body: object, status?: number) => http("/v1/platform/circle-hub", body, status) as Promise<CircleHubView>;
    const cli = (local: boolean, command: string, data: object) => runCollabCli([
      command, ...(local ? ["--db-path", db] : ["--api-url", apiUrl]), "--token", token,
      "--json", JSON.stringify(data),
    ]);
    const bridge = (circleIds?: string[]) => new LocalReverseMcpBridge({
      apiUrl, collaboration: { sessionToken: token, projectIds: [], readOpportunities: true, ...(circleIds ? {circleIds} : {}) },
    });
    return { token, handle, hub, http, cli, bridge };
  };
  const owner = account("circle_host");
  const guest = account("circle_guest");
  const create = async (name: string) => {
    const policy: CirclePolicy = {
      template: "buddy", region: "only", city: "杭州", tags: ["网球"], admission: "open", fields: [],
      rules: "认真约球", kinds: ["buddy", "event"], autoMatch: true, moderate: true,
    };
    const created = await owner.hub({kind: "create", confirmed: true, name, description: "网球约伴", policy});
    if (!created.circle) throw new Error("Missing circle");
    return created.circle.id;
  };
  return { owner, guest, apiUrl, create, store, root };
}

function call(bridge: LocalReverseMcpBridge, name: string, args: object = {}) {
  return bridge.handleMcpJsonRpcMessage({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  });
}

const forbidden = {error: {data: {http_status: 403}}};

it("keeps circle reads consistent across HTTP and both CLI transports, requiring confirmation for writes", async () => {
  const { owner, guest, create } = await fixture();
  const circleId = await create("杭州网球约伴");
  const view = { kind: "view", circleId };
  const home = await owner.hub(view);
  expect(home.governance?.members.map(m => m.handle)).toEqual([owner.handle]);
  for (const local of [true, false]) {
    expect(await owner.cli(local, "circle", view)).toEqual({ ok: true, data: home });
    expect(await guest.cli(local, "circle", { kind: "join", circleId })).toMatchObject({ok:false});
  }
  const result = await guest.cli(true, "circle", { kind: "join", circleId, confirmed: true });
  expect(result).toMatchObject({ok:true, data:{circle:{role:"member"}}});
  expect(await guest.cli(false, "circle", view)).toEqual({ok:true, data:await guest.hub(view)});
  const revoke = {kind:"remove", handle:guest.handle, confirmed:true, circleId};
  expect(await guest.cli(false, "circle", revoke)).toMatchObject({ok:false,error:{http_status:403}});
  await owner.hub(revoke);
  expect((await owner.hub(view)).governance?.removed).toContain(guest.handle);
});

it("limits the bridge to explicitly delegated active circles and pending drafts", async () => {
  const { owner, guest, apiUrl, create, store } = await fixture();
  const circleId = await create("滨江网球");
  const otherId = await create("黄龙网球");
  const view = { circleId };
  const text = "杭州周六上午，滨江找 3.0 网球搭子";
  const task = new LocalReverseMcpBridge({ apiUrl, reverseMcpToken: "synthetic-task-only" });
  expect(await call(task, "circle.view", view)).toMatchObject(forbidden);
  expect(await call(owner.bridge(), "circle.view", view)).toMatchObject(forbidden);
  const granted = [circleId];
  const bridge = owner.bridge(granted);
  granted.push(otherId);
  expect(await call(bridge, "circle.view", { circleId: otherId })).toMatchObject(forbidden);
  expect(await call(bridge, "circle.publish", view)).toMatchObject({error:{data:{code:"HUMAN_CONFIRMATION_REQUIRED"}}});
  expect(await call(bridge, "circle.suggest", {circleId,text,confirmed:true})).toMatchObject(forbidden);
  expect(await call(bridge, "circle.suggest", {circleId,text,useModel:true})).toMatchObject(forbidden);
  await bridge.start();
  cleanup.push(() => bridge.stop());
  const agent = bridge.createLocalClient();
  expect((await agent.listTools()).map(t => t.name)).toEqual(["collaboration.status", "circle.view", "circle.suggest"]);
  const suggestion = await agent.callTool({tool_name:"circle.suggest", arguments:{circleId, text}});
  expect(suggestion.data).toMatchObject({circleId, suggestion:(await owner.hub({kind:"suggest",circleId,text})).suggestion,
    status:"pending_owner_review"});
  expect((await owner.hub({kind:"view",circleId})).listings).toHaveLength(0);
  await owner.hub({kind:"publish", circleId, confirmed:true, draft:{
    title:"杭州周六约网球", body:text, kind:"buddy", city:"杭州", fields:{},
  }});
  const replies = await agent.callTool({tool_name:"circle.view",arguments:view});
  expect(replies.data).toMatchObject({circleId, listings:[{body:text}]});
  expect(JSON.stringify(replies.data)).not.toMatch(/circle_host|governance|profile|contacts|bio|reports|alias|audit|黄龙/);
  await guest.hub({kind:"join",circleId,confirmed:true});
  const member = guest.bridge([circleId]);
  expect(await call(member,"circle.view",view)).toMatchObject({result:{structuredContent:{listings:[{body:text}]}}});
  await owner.hub({kind:"remove",circleId,handle:guest.handle,confirmed:true});
  expect(await call(member,"circle.view",view)).toMatchObject(forbidden);
  expect(await call(member,"circle.suggest",{circleId,text})).toMatchObject(forbidden);
  store.revokeSessionToken(owner.token);
  for (const local of [true,false]) {
    expect(await owner.cli(local,"circle",{kind:"view",circleId})).toMatchObject({ok:false,error:{http_status:401}});
  }
  expect(await call(bridge, "circle.view", view)).toMatchObject({error:{data:{http_status:401}}});
});

it("matches project partners by reciprocal roles and overlapping ranges across HTTP, CLI and MCP", async () => {
  const { owner, guest } = await fixture();
  const policy: CirclePolicy = {
    template: "project", region: "any", city: "", tags: ["创业"], admission: "open",
    rules: "按实际可投入时间寻找合作伙伴", kinds: ["buddy", "discussion"], autoMatch: true, moderate: false,
    fields: [
      { name: "行业", required: true, match: "exact" },
      { name: "我的角色", required: true, match: "exact", counterpart: "寻找角色" },
      { name: "寻找角色", required: true, match: "display" },
      { name: "投入时间", required: true, match: "range" },
    ],
  };
  const created = await owner.hub({
    kind: "create", confirmed: true, name: "跨城项目合作伙伴", description: "远程组队", policy,
  });
  if (!created.circle) throw new Error("Missing project circle");
  const circleId = created.circle.id;
  const view = { kind: "view", circleId };
  await guest.hub({ kind: "join", circleId, confirmed: true });
  const post = (title: string, role: string, seeking: string, hours: string, industry = "教育") => ({
    kind: "publish", circleId, confirmed: true,
    draft: {
      title, kind: "buddy", city: role === "技术" ? "上海" : "杭州", body: "远程协作开发课程平台",
      fields: { 行业: industry, 我的角色: role, 寻找角色: seeking, 投入时间: hours },
    },
  });
  await guest.hub(post("技术找产品", "技术", "产品", "10-20小时"));
  const reciprocal = post("产品找技术", "产品", "技术", "15-25小时");
  const oneWay = post("产品找运营", "产品", "运营", "15-25小时");
  expect(await owner.cli(true, "circle", reciprocal)).toMatchObject({ ok: true });
  expect(await owner.cli(false, "circle", oneWay)).toMatchObject({ ok: true });
  await owner.hub(post("投入时间不同", "产品", "技术", "30-40小时"));
  await owner.hub(post("行业不同", "产品", "技术", "15-25小时", "物流"));

  const home = await guest.hub(view);
  expect(home.circle?.policy.fields).toEqual(policy.fields);
  expect(home.listings.filter(item => item.state === "active")).toHaveLength(5);
  const mine = home.listings.find(item => item.mine);
  const partner = home.listings.find(item => item.title === reciprocal.draft.title);
  if (!mine || !partner) throw new Error("Expected both partner listings");
  expect(home.recommendations).toMatchObject([{
    mineId: mine.id, listingId: partner.id,
    reasons: expect.arrayContaining(["行业相符", "我的角色与寻找角色双向相符", "投入时间区间相符"]),
  }]);
  expect(home.notices).toMatchObject([{ circleId, listingId: partner.id }]);
  const hostHome = await owner.hub(view);
  expect(hostHome.stats?.matches).toBe(1);
  expect(hostHome.recommendations).toMatchObject([{ mineId: partner.id, listingId: mine.id }]);
  for (const local of [true, false]) {
    expect(await guest.cli(local, "circle", view)).toEqual({ ok: true, data: home });
  }

  expect(await call(guest.bridge(), "circle.view", { circleId })).toMatchObject(forbidden);
  const bridge = guest.bridge([circleId]);
  await bridge.start();
  cleanup.push(() => bridge.stop());
  const agent = bridge.createLocalClient();
  const read = () => agent.callTool({ tool_name: "circle.view", arguments: { circleId } });
  const response = await read();
  expect(response.data).toMatchObject({ circleId, recommendations: home.recommendations });
  expect(JSON.stringify(response.data)).not.toMatch(/governance|contacts|alias|circle_host|circle_guest/);
  await owner.hub({ kind: "remove", circleId, handle: guest.handle, confirmed: true });
  await expect(read()).rejects.toMatchObject({ statusCode: 403 });
  expect((await owner.hub(view)).recommendations).toEqual([]);
});

it("binds collaboration reads, suggestions and private local goals to their requested circle", async () => {
  const { owner, guest, create, root } = await fixture();
  const circleId = await create("西湖网球");
  await guest.hub({kind:"join",circleId,confirmed:true});
  const publish = async (mine: boolean) => {
    const intent = {
      goal:"周末网球", alias: mine ? "场主" : "组织者", offers:[mine?"活动场地":"活动组织"],
      needs:[mine?"活动组织":"活动场地"], availability:"周末下午", modes:["project"], term:"short",
      ...(mine ? {circleId} : {}), sharing:{audience:"circle", target:circleId, identity:"alias", prechat:true,
        relay:["needs","offers","availability"], expiresAt:new Date(Date.now()+86400_000).toISOString()}, confirmed:true,
    };
    expect(await (mine?owner:guest).cli(mine, "save", {intent})).toMatchObject({ok:true,data:{discovery:{circleId}}});
  };
  await publish(true);
  await publish(false);
  const scoped = await owner.http(collaborationEndpoint({circleId})) as V55Home;
  expect(scoped.discovery.opportunities).toHaveLength(1);
  for (const local of [true,false]) {
    expect(await owner.cli(local, "home", {circleId})).toEqual({ok:true,data:scoped});
  }
  expect(await owner.http(collaborationEndpoint())).toMatchObject({discovery:{opportunities:[],intents:[]}});
  await owner.http("/v1/platform/collaboration/circle", undefined, 400);
  expect(await call(owner.bridge(), "collaboration.status", {circleId})).toMatchObject(forbidden);
  expect(await call(owner.bridge([circleId]), "collaboration.status", {circleId})).toMatchObject({
    result:{structuredContent:{opportunities:[{opportunityId:scoped.discovery.opportunities[0]?.opportunityId}]}},
  });
  const shelf = (change:object) => runCollabCli(["shelf", "--db-path", join(root,"platform.sqlite"),
    "--token", owner.token, "--shelf-file", join(root,"notes.json"), "--json",JSON.stringify(change)]);
  const goal = {id:"draft", original:"网球", goal:"约伴", needs:"球场", offers:"球拍", alias:"球友",
    modes:["project"], term:"short", availability:"周末", proof:""};
  await shelf({kind:"goal", goal});
  await shelf({kind:"goal", goal:{...goal, circleId}});
  expect(await shelf({kind:"deleteGoal", id:goal.id, circleId})).toMatchObject({ok:true,data:{goals:[goal]}});
});
