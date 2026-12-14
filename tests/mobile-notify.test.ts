import { createECDH, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import type { MobileNotifyView, V55IntentInput } from "../packages/contracts/src/index.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { collaborationFor } from "../services/api/src/a2a/v55-projects.js";
import { mobileNotifyFor, stopMobileNotifications } from "../services/api/src/mobile-notify.js";
import { browserEndpoint } from "../services/api/src/mobile-notify-vapid.js";

const apple = "https://web.push.apple.com/opaque_7-Q";
const google = "https://fcm.googleapis.com/fcm/send/opaque:_7-Q";
const firefox = "https://updates.push.services.mozilla.com/wpush/v2/token_o-1=";
const path = "/v1/platform/mobile-notify";
let gateway: BotCampApiGateway | undefined;
afterEach(() => {
  gateway?.close();
  gateway = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function setup(enabled = true) {
  vi.useFakeTimers({toFake:["Date"]});
  const key = createECDH("prime256v1");
  key.generateKeys();
  vi.stubEnv("BOTCAMP_WEB_PUSH_PRIVATE_KEY", enabled ? Buffer.from(key.getPrivateKey().toString("hex").padStart(64,"0"),"hex").toString("base64url") : "");
  vi.stubEnv("BOTCAMP_WEB_PUSH_SUBJECT", "mailto:operator@example.invalid");
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, {status:201}));
  const api = new BotCampApiGateway({deploymentMode:"saas", cleanWorkspaceBootstrap:true,
    autoSeedPlatform:false, allowDevImpersonation:false, maintenanceIntervalMs:3600000});
  gateway = api;
  const store = api.platformStore;
  const service = mobileNotifyFor(store);
  const collaboration = collaborationFor(store);
  const owner = (handle: string) => {
    const { actor, session_token: session } = store.registerHumanAccount({
      handle, display_name:handle, password:"Notify-test-2026!",
    });
    const id = actor.actor_id;
    const read = () => service.request(id, {kind:"status"}, session);
    const action = (endpoint:string) => ({kind:"subscribe", endpoint, applicationKey:read().publicKey, actorId:id, confirmed:true});
    const subscribe = (endpoint:string) => service.request(id, action(endpoint), session);
    const post = (body: object, suffix = "") => api.dispatch({ method:"POST", path:path + suffix,
      headers:{"content-type":"application/json", authorization:"Bearer " + session}, body });
    return { id, read, session, subscribe, action, post };
  };
  const a = owner("notify_host");
  const b = owner("notify_guest");
  function invite() {
    const request = (host:boolean): V55IntentInput => ({
      alias:host ? "产品方" : "活动方", goal:host ? "增长" : "实操课",
      offers:host ? ["试用产品"] : ["社群成员"], needs:host ? ["试用团队"] : ["实操课题"],
      availability:"本周", term:"either", modes:["workshop"], confirmed:true, proof:"仅匹配用的资料",
      sharing:{audience:"members", relay:["goal","offers","needs","availability"], identity:"alias",
        prechat:true, expiresAt:new Date(Date.now()+864000000).toISOString()},
    });
    collaboration.act(a.id, {kind:"save", intent:request(true)});
    collaboration.act(b.id, {kind:"save", intent:request(false)});
    const opportunityId = collaboration.home(b.id).discovery.opportunities[0]?.opportunityId;
    collaboration.act(a.id, {kind:"invite",opportunityId,text:"仅限本人查看的邀请"});
    const projectId = collaboration.links(a.id)[0]?.id;
    if (!projectId) throw new Error("Expected an invitation");
    return projectId;
  }
  async function tick(seconds = 40) {
    vi.setSystemTime(Date.now() + seconds * 1000);
    await service.sweep();
  }
  return { store, a, b, send, service, invite, tick, collaboration, key };
}

it("permits only canonical endpoints issued by supported browser push services", () => {
  for (const endpoint of [apple, google, firefox]) expect(browserEndpoint(endpoint)).toBe(true);
  for (const endpoint of [null, "", "https://example.invalid/", apple+"?q=1", apple+"#", apple+"/x",
    "https://web.push.apple.com.example.invalid/token", "https://fcm.googleapis.com/fcm",
    "https://web.push.apple.com:443/t", "https://me@web.push.apple.com/t", "http://web.push.apple.com/t",
    "https://web.push.apple.com/"+ "a".repeat(4096)]) expect(browserEndpoint(endpoint)).toBe(false);
});

it("leaves push off unless configured but still counts relevant invitations in the foreground", async () => {
  const {a,b,invite,tick,send} = setup(false);
  invite();
  expect(a.read()).toMatchObject({publicKey:null,pendingCount:0});
  expect(b.read()).toMatchObject({publicKey:null,pendingCount:1});
  expect(() => b.subscribe(apple)).toThrow();
  await tick();
  expect(send).not.toHaveBeenCalled();
});

it("binds a subscription to its human session and never returns an endpoint or accepts a stale actor", async () => {
  const {a,b,store} = setup();
  const body = b.action(apple);
  expect((await a.post(body)).status).toBe(403);
  expect((await b.post({...body,confirmed:false})).status).toBe(403);
  expect((await b.post(body,"?token=ignore")).status).toBe(403);
  expect((await b.post({...body,endpoint:"https://example.invalid/"})).status).toBe(400);
  const res = await b.post(body);
  expect(res.status).toBe(200);
  expect(res.headers?.["cache-control"]).toContain("no-store");
  expect((res.body as MobileNotifyView).subscriptionId).toHaveLength(64);
  expect(JSON.stringify(res.body)).not.toContain(apple);
  expect((await a.post(a.action(apple))).status).toBe(403);
  const rows = store.getDatabaseHandle().prepare("SELECT * FROM mobile_subscriptions").all();
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(apple);
  expect(JSON.stringify(rows)).not.toContain(b.session);
  expect(b.subscribe(apple).subscriptions).toBe(1);
  expect((await a.post({kind:"unsubscribe-all",actorId:a.id,confirmed:true})).status).toBe(200);
  expect(b.read().subscriptions).toBe(1);
  expect((await b.post({kind:"unsubscribe",actorId:b.id,confirmed:true})).status).toBe(200);
  expect(b.read().subscriptions).toBe(0);
});

it("sends only to the invited owner, verifies a bodyless signed wake-up and deduplicates across restarts", async () => {
  const {a,b,invite,tick,key,store,send,collaboration} = setup();
  a.subscribe(google);
  const view = b.subscribe(apple);
  const projectId = invite();
  await tick();
  expect(send).toHaveBeenCalledTimes(1);
  const call = send.mock.calls[0];
  if (!call) throw new Error("Missing notification");
  const [url, init] = call;
  expect(url).toBe(apple);
  expect(init).toMatchObject({method:"POST",redirect:"error",credentials:"omit"});
  expect(init?.body).toBeUndefined();
  const headers = new Headers(init?.headers);
  expect(headers.get("TTL")).toBe("60");
  const auth = headers.get("authorization") ?? "";
  const [jwt, k] = auth.slice("vapid t=".length).split(", k=");
  expect(k).toBe(view.publicKey);
  expect(k).toBe(key.getPublicKey().toString("base64url"));
  const [first, claims, signature] = (jwt ?? "").split(".");
  if (!first || !claims || !signature) throw new Error("Missing VAPID signature");
  expect(JSON.parse(Buffer.from(claims,"base64url").toString())).toEqual({
    aud:"https://web.push.apple.com", sub:"mailto:operator@example.invalid", exp:Math.floor(Date.now()/1000)+3600,
  });
  const publicBytes = key.getPublicKey();
  const pub = createPublicKey({format:"jwk",key:{kty:"EC",crv:"P-256",
    x:publicBytes.subarray(1,33).toString("base64url"),y:publicBytes.subarray(33).toString("base64url")}});
  expect(verify("sha256",Buffer.from(first+"."+claims),{key:pub,dsaEncoding:"ieee-p1363"},
    Buffer.from(signature,"base64url"))).toBe(true);
  stopMobileNotifications(store);
  const restarted = mobileNotifyFor(store);
  vi.setSystemTime(Date.now()+60000);
  await restarted.sweep();
  expect(send).toHaveBeenCalledTimes(1);
  collaboration.act(b.id,{kind:"accept",projectId});
  collaboration.act(a.id,{kind:"message",projectId,text:"@青禾 @海星 请整理工作坊活动手册"});
  vi.setSystemTime(Date.now()+60000);
  await restarted.sweep();
  expect(send).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(send.mock.calls)).not.toContain("工作坊");
  expect(JSON.stringify(send.mock.calls)).not.toContain(projectId);
});

it("sends the next manual work notice only to the expected side and stops immediately after revoke", async () => {
  const {a,b,invite,tick,collaboration,send,service} = setup();
  const projectId = invite();
  collaboration.act(b.id,{kind:"accept",projectId});
  collaboration.act(a.id,{kind:"message",projectId,text:"@青禾 @海星 写一份计划"});
  const grant = {kind:"grant",projectId,round:1,provider:"manual",confirmed:true};
  collaboration.act(a.id,grant);
  collaboration.act(b.id,grant);
  a.subscribe(google);
  b.subscribe(firefox);
  await tick();
  expect(send.mock.calls.map(([url])=>url)).toEqual([google]);
  const stepId = collaboration.home(a.id).projects[0]?.manualStep?.id;
  collaboration.act(a.id,{kind:"submit-step",stepId,projectId,text:"双边分工",confirmed:true,round:1});
  service.request(a.id,{kind:"unsubscribe-all",actorId:a.id,confirmed:true},a.session);
  await tick();
  expect(send.mock.calls.map(([url])=>url)).toEqual([google,firefox]);
  collaboration.act(b.id,{kind:"stop",projectId,round:1});
  await tick();
  expect(b.read().pendingCount).toBe(0);
  expect(send).toHaveBeenCalledTimes(2);
});

it("retries transient broker failures with backoff and drops an expired browser endpoint", async () => {
  const {b,invite,tick,send} = setup();
  b.subscribe(firefox);
  invite();
  send.mockResolvedValueOnce(new Response(null,{status:503})).mockResolvedValueOnce(new Response(null,{status:410}));
  await tick();
  await tick(30);
  expect(send).toHaveBeenCalledTimes(1);
  await tick(31);
  expect(send).toHaveBeenCalledTimes(2);
  expect(b.read().subscriptions).toBe(0);
});

it("allows multiple sessions, rejects unconfirmed removal and aborts a concurrent delivery", async () => {
  const {b,store,invite,service,send} = setup();
  const second = store.loginHumanAccount({handle:"notify_guest",password:"Notify-test-2026!"});
  b.subscribe(apple);
  expect(service.request(b.id,b.action(google),second.session_token).subscriptions).toBe(2);
  expect(() => service.request(b.id,{kind:"unsubscribe-all",actorId:b.id},second.session_token)).toThrow();
  invite();
  send.mockImplementation(async (_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("Cancelled")));
  }));
  const result = service.sweep();
  await service.sweep();
  expect(send).toHaveBeenCalledTimes(2);
  service.request(b.id,{kind:"unsubscribe-all",confirmed:true,actorId:b.id},second.session_token);
  await result;
  expect(send.mock.calls.every(([,init])=>init?.signal?.aborted)).toBe(true);
  expect(b.read().subscriptions).toBe(0);
});

it("rejects an invalid endpoint binding before sending", async () => {
  const {a,b,invite,store,tick,send} = setup();
  a.subscribe(google);
  b.subscribe(apple);
  const db = store.getDatabaseHandle();
  db.prepare("UPDATE mobile_subscriptions SET sealed=(SELECT sealed FROM mobile_subscriptions WHERE owner=?) WHERE owner=?")
    .run(a.id,b.id);
  invite();
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(b.read().subscriptions).toBe(0);
  expect(a.read().subscriptions).toBe(1);
});

it("permits only scoped pending counts for agents and honors session changes on CLI and MCP", async () => {
  const {store,b,invite,send} = setup();
  const api = gateway;
  if (!api) throw new Error("Missing test gateway");
  const apiUrl="http://127.0.0.1:6100";
  send.mockImplementation(async (url,init) => {
    expect(String(url)).toBe(apiUrl+path);
    const res = await api.dispatch({method:"POST",path,headers:Object.fromEntries(new Headers(init?.headers)),
      body:JSON.parse(String(init?.body))});
    return Response.json(res.body,{status:res.status});
  });
  invite();
  b.subscribe(apple);
  const cli = () => runCollabCli(["mobile-notify","--api-url",apiUrl,"--token",b.session]);
  expect(await cli()).toMatchObject({ok:true,data:{pendingCount:1,subscriptions:1}});
  const tool = (pendingCount:boolean, args:object = {}) => {
    const bridge = new LocalReverseMcpBridge({apiUrl,collaboration:{
      sessionToken:b.session,projectIds:[],personal:{pendingCount},
    }});
    return bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.pending",arguments:args}});
  };
  expect(await tool(false)).toHaveProperty("error");
  expect(await tool(true,{kind:"unsubscribe-all"})).toHaveProperty("error");
  const answer = await tool(true);
  expect(answer).toMatchObject({result:{structuredContent:{pendingCount:1}}});
  expect(JSON.stringify(answer)).not.toMatch(/subscription|publicKey|actorId|apple.com|仅限本人/);
  store.revokeSessionToken(b.session);
  expect(await cli()).toMatchObject({ok:false,error:{code:"UNAUTHORIZED",http_status:401}});
  expect(await tool(true)).toHaveProperty("error");
});

it("rechecks logout before attempting any notification", async () => {
  const {b,invite,store,tick,send} = setup();
  b.subscribe(apple);
  invite();
  store.revokeSessionToken(b.session);
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(store.getDatabaseHandle().prepare("SELECT 1 FROM mobile_subscriptions").get()).toBeUndefined();
});

it("ignores push data on the lock screen, opens only the authenticated site and ignores unrelated tags", async () => {
  interface Event { data?:unknown; notification?: {tag:string;close():void}; waitUntil(p:Promise<unknown>):void }
  const showNotification = vi.fn(async () => {});
  const openWindow = vi.fn(async () => {});
  const callbacks = new Map<string, (e:Event)=>void>();
  runInNewContext(readFileSync(new URL("../apps/web/public/sw.js",import.meta.url),"utf8"), {
    URL, self:{registration:{showNotification},location:{origin:"https://site.example"},
      clients:{openWindow},addEventListener:(name:string,fn:(ev:Event)=>void)=>callbacks.set(name,fn)},
  });
  const pending:Promise<unknown>[]=[];
  const waitUntil=(p:Promise<unknown>)=>{pending.push(p);};
  callbacks.get("push")?.({waitUntil,data:"private personal content"});
  expect(showNotification).toHaveBeenCalledWith("BotCamp",{body:"有合作事项待你处理，登录后查看。",tag:"botcamp-project"});
  const close = vi.fn();
  callbacks.get("notificationclick")?.({waitUntil, notification:{tag:"other",close}});
  expect(openWindow).not.toHaveBeenCalled();
  callbacks.get("notificationclick")?.({waitUntil, notification:{tag:"botcamp-project",close}});
  await Promise.all(pending);
  expect(close).toHaveBeenCalledOnce();
  expect(openWindow).toHaveBeenCalledWith("https://site.example/#bc-notifications");
});
