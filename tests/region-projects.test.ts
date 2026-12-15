import { once } from "node:events";
import { createRequire } from "node:module";
import { isPostgres, pgNative } from "../services/api/src/storage/postgres.js";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { RegionHome, RegionCode } from "../packages/contracts/src/region.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { RegionService } from "../services/api/src/a2a/region.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function pair(concurrency: number) {
  const dir = mkdtempSync(join(tmpdir(), "bc-regions-"));
  cleanups.push(() => rmSync(dir, {recursive:true, force:true}));
  const secret = randomBytes(32).toString("hex");
  async function endpoint(region: RegionCode, platformDbPath = join(dir,region + ".sqlite")) {
    let offline = false;
    let gateway: BotCampApiGateway | undefined;
    let handler: ReturnType<BotCampApiGateway["createNodeHttpServer"]>;
    const server = createServer((req,res) => {
      if (offline && req.url === "/v1/regions/exchange") res.writeHead(503).end();
      else handler.emit("request",req,res);
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("No address");
    const url = "http://127.0.0.1:" + addr.port;
    function store() {
      if (!gateway) throw Error("Gateway is offline");
      return gateway.platformStore;
    }
    function start(peerUrl: string) {
      gateway?.close();
      gateway = new BotCampApiGateway({regionConfig:{region,admission:"open",peerUrl,secret,concurrency}, platformDbPath,
        autoSeedPlatform:false, allowDevImpersonation:false, cleanWorkspaceBootstrap:true});
      handler = gateway.createNodeHttpServer();
    }
    cleanups.push(async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      gateway?.close();
    });
    const request = (path: string, token?: string, body?: object) => fetch(url + path, {
      method: body ? "POST" : "GET", headers: {"content-type":"application/json",
        ...(token ? {authorization:"Bearer " + token} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}),
    });
    function signup(home_region:RegionCode = region, handle="local_handle") {
      return request("/v1/platform/auth/register",undefined,{
        handle, home_region, display_name:"Private nickname", password:"fixture-Only-2026!",
      });
    }
    async function person(handle?:string) {
      const response = await signup(region,handle);
      expect(response.status).toBe(201);
      const {session_token:token, globalId,homeRegion} = await response.json() as {
        session_token:string;globalId:string;homeRegion:string;
      };
      expect(homeRegion).toBe(region);
      expect(globalId.startsWith(region + ":")).toBe(true);
      const cli = (kind = "home", payload:object = {}) =>
        runCollabCli(["region",kind,"--api-url",url,"--token",token,"--json",JSON.stringify(payload)]);
      const home = async (kind = "home", payload?:object) => {
        const result = await cli(kind,payload);
        if (!result.ok) throw Error(JSON.stringify(result.error));
        return result.data as RegionHome;
      };
      const http = (body?:object) => request("/v1/platform/region", token, body);
      return {token, globalId, cli, home, http};
    }
    function events() {
      if (!gateway) throw Error("Gateway is offline");
      return gateway.platformEvents;
    }
    return {url,start,request,signup,person,store,events,disconnect:(value:boolean)=>{offline=value;},
      relay:()=> {
        if (!gateway?.regions) throw Error("Gateway is offline");
        return gateway.regions.relay;
      },
      flush:()=> {
        if (!gateway?.regions) throw Error("Gateway is offline");
        return gateway.regions.pump();
      },
      revoke:(token:string)=>gateway?.platformStore.revokeSessionToken(token)};
  }
  const cn = await endpoint("cn");
  const us = await endpoint("us");
  cn.start(us.url);
  us.start(cn.url);
  const shadowCn = async () => {
    let path = join(dir,randomUUID()+".sqlite");
    if(cn.store().getStorageBackendMetadata().driver==="postgres"){
      // Both endpoints are quiescent between manual pumps. Restore the same
      // owner state into SQLite through the production export and hash checks.
      const db=cn.store().getDatabaseHandle();
      const url=process.env.BOTCAMP_PG_APP_URL??process.env.BOTCAMP_TEST_POSTGRES_URL;
      const namespace=pgNative(db,"SELECT current_schema() AS n").rows[0]?.n;
      const blobs=cn.store().blobStoreDir;
      if(!url || typeof namespace!=="string" || !blobs)throw new Error("Missing test export configuration");
      const {migrate}=createRequire(import.meta.url)("../scripts/postgres-migrate.mjs") as {
        migrate(input:object):{manifestSha256:string};
      };
      const root=mkdtempSync(join(tmpdir(),"bc-region-export-"));
      cleanups.push(()=>rmSync(root,{recursive:true,force:true}));
      const bundle=join(root,"snapshot");
      const exported=migrate({mode:"export",url,namespace,blobs,bundle,offline:true});
      expect(exported.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
      path=join(bundle,"botcamp.sqlite");
    }else{
      cn.store().getDatabaseHandle().prepare("VACUUM INTO ?").run(path);
    }
    const copy = await endpoint("cn",path);
    copy.start(us.url);
    return copy;
  };
  return {cn,us,shadowCn};
}

async function project(concurrency: number) {
  const {cn,us} = await pair(concurrency);
  const a = await cn.person();
  const b = await us.person();
  await b.home("publish",{alias:"Alpine",summary:"Design",consentTo:"cn"});
  const invite = {peerId:b.globalId,title:"Private title",requestId:"invite",consentTo:"us"};
  const projectId = (await a.home("invite",invite)).projects[0]?.id;
  if (!projectId) throw Error("Missing invitation");
  expect((await a.home("invite",invite)).projects).toHaveLength(1);
  await cn.flush();
  expect(await a.cli("message",{projectId,text:"early",consentTo:"us",requestId:"early"}))
    .toMatchObject({ok:false,error:{http_status:409}});
  expect((await b.http({kind:"join",projectId,consentTo:"cn"})).status).toBe(200);
  await us.flush();
  expect((await a.home()).projects[0]?.state).toBe("active");
  return {cn,us,a,b,projectId};
}

it.each([1,4])("fixes the home site, returns only published card fields and rejects a stale invitation (concurrency %i)",async concurrency=>{
  const {cn,us} = await pair(concurrency);
  expect(await (await cn.request("/v1/regions/info")).json()).toEqual({region:"cn",admission:"open"});
  expect((await cn.signup("us")).status).toBe(409);
  const a = await cn.person();
  const b = await us.person();
  expect(a.globalId).not.toBe(b.globalId);
  expect((await cn.request("/v1/platform/region",b.token)).status).toBe(401);
  const search = {query:"艺术",consentTo:"us"};
  expect((await a.home("search",search)).cards).toEqual([]);
  expect(await a.cli("search",{...search,consentTo:"cn"})).toMatchObject({ok:false,error:{http_status:403}});
  const card = {alias:"艺术家",summary:"Paint"};
  expect((await b.http({kind:"publish",...card})).status).toBe(403);
  await b.home("publish",{...card,consentTo:"cn"});
  expect((await a.home("search",search)).cards).toEqual([{...card,globalId:b.globalId}]);
  expect((await a.home("search",{...search,query:"Private"})).cards).toEqual([]);
  expect((await a.home()).cards).toEqual([]);
  us.disconnect(true);
  await a.home("invite",{peerId:b.globalId,title:"test",requestId:"i",consentTo:"us"});
  await b.home("unpublish");
  us.disconnect(false);
  await cn.flush();
  expect((await a.home("search",search)).cards).toEqual([]);
  expect((await a.home()).projects[0]?.delivery).toBe("rejected");
  expect((await b.home()).projects).toEqual([]);
  cn.start(us.url);
  expect((await a.home()).globalId).toBe(a.globalId);
});

it.each([1,4])("replays a disk queue after restart, deduplicates at both ends and fences late writes after close (concurrency %i)",async concurrency=>{
  const metricsToken = randomBytes(16).toString("hex");
  vi.stubEnv("BOTCAMP_METRICS_TOKEN", metricsToken);
  const {cn,us,a,b,projectId} = await project(concurrency);
  const msg = {projectId,text:"界".repeat(4000),requestId:"same",consentTo:"us"};
  const outsider = await cn.person("outside");
  expect(await outsider.cli("message",msg)).toMatchObject({ok:false,error:{http_status:403}});
  expect(await a.cli("message",{...msg,text:msg.text+"!"})).toMatchObject({ok:false,error:{http_status:400}});
  expect(await a.cli("message",{...msg,consentTo:null})).toMatchObject({ok:false,error:{http_status:403}});
  us.disconnect(true);
  await a.home("message",msg);
  await cn.flush();
  expect((await a.home()).projects[0]?.messages[0]?.status).toBe("pending");
  expect((await b.home()).projects[0]?.messages).toHaveLength(0);
  expect((await cn.request("/metrics",a.token)).status).toBe(401);
  const metrics = await (await cn.request("/metrics",metricsToken)).text();
  expect(metrics).toMatch(/^botcamp_region_pending 1$/m);
  expect(metrics).toMatch(/^botcamp_region_oldest_pending_seconds \d+(?:\.\d+)?$/m);
  expect(metrics).toMatch(/^botcamp_region_max_attempts [1-9]\d*$/m);
  for (const value of [a.globalId,b.globalId,projectId,msg.text,metricsToken]) {
    expect(metrics).not.toContain(value);
  }
  expect(await a.cli("message",{...msg,text:"changed"})).toMatchObject({ok:false,error:{http_status:409}});
  cn.start(us.url);
  us.disconnect(false);
  await a.home("message",msg);
  await expect.poll(async()=>{
    await cn.flush();
    return (await a.home()).projects[0]?.messages[0]?.status;
  },{timeout:6000}).toBe("delivered");
  const peer = (await b.home()).projects[0];
  if (!peer) throw Error("Missing project");
  expect(peer.messages).toHaveLength(1);
  expect(peer.messages[0]).toMatchObject({from:"peer",text:msg.text});
  const cleared = await (await cn.request("/metrics",metricsToken)).text();
  expect(cleared).toMatch(/^botcamp_region_pending 0$/m);
  expect(cleared).toMatch(/^botcamp_region_max_attempts 0$/m);
  expect(cleared).toMatch(/^botcamp_region_oldest_pending_seconds 0$/m);
  us.disconnect(true);
  await a.home("message",{...msg,text:"late",requestId:"late"});
  await b.home("close",{projectId});
  await us.flush();
  us.disconnect(false);
  await cn.flush();
  expect((await a.home()).projects[0]).toMatchObject({state:"closed",work:null});
  expect((await b.home()).projects[0]?.messages).toHaveLength(1);
  expect(await a.cli("message",{...msg,requestId:"again"})).toMatchObject({ok:false,error:{http_status:403}});
},15000);

it("rolls back an entire failed message batch, then retries without losing receipts or bypassing project checks",async()=>{
  vi.spyOn(RegionService.prototype,"start").mockImplementation(() => {});
  const {cn,us,a,b,projectId} = await project(4);
  const db = us.store().getDatabaseHandle();
  const receipts = () => db.prepare("SELECT count(*) AS n FROM region_inbox").get()?.n;
  const before = receipts();
  db.exec("CREATE UNIQUE INDEX fail_duplicate_body ON region_messages(body)");
  const message = {projectId,text:"same content",consentTo:"us"};
  await a.home("message",{...message,requestId:"a"});
  await a.home("message",{...message,requestId:"b"});
  await cn.flush();
  expect((await b.home()).projects[0]?.messages).toHaveLength(0);
  expect(receipts()).toBe(before);
  expect(cn.relay().backlog()).toMatchObject({pending:2,maxAttempts:1});
  db.exec("DROP INDEX fail_duplicate_body");
  await cn.flush();
  const messages = (await b.home()).projects[0]?.messages;
  expect(messages).toHaveLength(2);
  const first = messages?.[0];
  if (!first) throw Error("Expected replayed message");
  const relay = cn.relay();
  const body = {type:"message",projectId,from:a.globalId,to:b.globalId,id:first.id,text:first.text,at:first.at};
  const replay = relay.enqueue(body);
  const altered = relay.enqueue({...body,text:"changed"});
  const foreign = relay.enqueue({...body,from:"cn:"+randomUUID(),id:"cn:"+randomUUID()});
  const last = relay.enqueue({...body,id:"cn:"+randomUUID(),at:new Date().toISOString(),text:"last"});
  await cn.flush();
  expect([replay,altered,foreign,last].map(id=>relay.status(id))).toEqual(["delivered","rejected","rejected","delivered"]);
  expect((await b.home()).projects[0]?.messages.map(m=>m.text)).toEqual(["same content","same content","last"]);
  // A full fresh batch with tied timestamps must commit in signed order.
  // Re-send the actual envelopes, as on loss of the batch acknowledgement.
  const at = new Date().toISOString();
  const storedBodies = () => db.prepare("SELECT body FROM region_messages WHERE project=? ORDER BY rowid")
    .all(projectId).map(r=>r.body);
  const previous = storedBodies();
  const fresh = Array.from({length:8},(_,i)=>({...body,id:"cn:"+randomUUID(),at,text:"fresh-"+i}));
  const batch = fresh.map(row=>relay.enqueue(row));
  const transport = vi.spyOn(globalThis,"fetch");
  const sql = isPostgres(db) ? vi.spyOn(db as unknown as {native:(statement:string)=>unknown},"native") : undefined;
  let packet: unknown;
  try {
    await cn.flush();
    packet = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    if (sql) {
      // Count actual writes on the receiving connection, not just HTTP batches.
      for (const table of ["region_messages","region_inbox"]) {
        expect(sql.mock.calls.filter(([statement])=>statement.includes("INSERT INTO "+table))).toHaveLength(1);
      }
    }
  } finally { transport.mockRestore(); sql?.mockRestore(); }
  if (!Array.isArray(packet)) throw Error("Expected signed delivery batch");
  expect(packet).toHaveLength(8);
  expect(batch.map(id=>relay.status(id))).toEqual(Array(8).fill("delivered"));
  const after = receipts();
  const delivered = [...previous,...fresh.map(m=>m.text)];
  expect(storedBodies()).toEqual(delivered);
  const duplicate = await us.request("/v1/regions/exchange",undefined,packet);
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toHaveLength(8);
  expect(receipts()).toBe(after);
  expect(storedBodies()).toEqual(delivered);

  // A policy error should reject only its own event. Once the recipient
  // closes the project the entire next batch must be refused.
  const invalid = relay.enqueue({...body,id:"cn:"+randomUUID(),at,text:""});
  const valid = relay.enqueue({...body,id:"cn:"+randomUUID(),at,text:"after invalid"});
  await cn.flush();
  expect([invalid,valid].map(id=>relay.status(id))).toEqual(["rejected","delivered"]);
  // Force a late receipt error, after business rows and their revision have
  // been written. The outer transaction must undo all three changes.
  const mark = () => db.prepare("SELECT revision FROM temp.region_revisions WHERE project=?").get(projectId)?.revision;
  const revision = mark(), count = receipts();
  const seq = Number(db.prepare("SELECT max(seq) AS n FROM region_inbox").get()?.n);
  db.exec("CREATE UNIQUE INDEX reject_second_receipt ON region_inbox(lane) WHERE seq>"+seq);
  const retry = ["retry-one","retry-two"].map(text=>relay.enqueue({...body,id:"cn:"+randomUUID(),at,text}));
  await cn.flush();
  expect(retry.map(id=>relay.status(id))).toEqual(["pending","pending"]);
  expect(storedBodies()).toEqual([...delivered,"after invalid"]);
  expect(mark()).toBe(revision);
  expect(receipts()).toBe(count);
  db.exec("DROP INDEX reject_second_receipt");
  await cn.flush();
  expect(retry.map(id=>relay.status(id))).toEqual(["delivered","delivered"]);
  await b.home("close",{projectId});
  const closed = fresh.slice(0,2).map(row=>relay.enqueue({...row,id:"cn:"+randomUUID()}));
  await cn.flush();
  expect(closed.map(id=>relay.status(id))).toEqual(["rejected","rejected"]);
  expect(storedBodies()).toEqual([...delivered,"after invalid","retry-one","retry-two"]);
  expect(relay.backlog().pending).toBe(0);
},15000);

it.each([1,4])("restricts MCP to delegated status, preapproved search and local suggestions through logout (concurrency %i)",async concurrency=>{
  const {cn,a,b,projectId} = await project(concurrency);
  const projectIds = [projectId];
  const bridge = new LocalReverseMcpBridge({apiUrl:cn.url,collaboration:{
    sessionToken:a.token,projectIds:[],regional:{projectIds,allowSuggest:true,search:{query:"alpine",consentTo:"us"}},
  }});
  projectIds.push("outside");
  await bridge.start();
  cleanups.push(async()=>{await bridge.stop();});
  const agent = bridge.createLocalClient();
  const rpc = (name:string,args:object) => bridge.handleMcpJsonRpcMessage({
    jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args},
  });
  const forbidden = {error:{data:{http_status:403}}};
  expect((await agent.listTools()).map(t=>t.name)).toContain("region.status");
  expect(await rpc("region.approve",{projectId})).toMatchObject(forbidden);
  expect(await rpc("region.status",{projectId:"outside"})).toMatchObject(forbidden);
  expect(await rpc("region.search",{query:"unapproved"})).toMatchObject(forbidden);
  expect(await rpc("region.search",{})).toMatchObject({result:{structuredContent:{cards:[{alias:"Alpine"}]}}});
  const text = "private local draft";
  const suggestion = await agent.callTool({tool_name:"region.suggest",arguments:{projectId,text}});
  expect(suggestion.data).toMatchObject({status:"pending_owner_review",project:{id:projectId,state:"active"}});
  const status = await agent.callTool({tool_name:"region.status",arguments:{projectId}});
  expect(JSON.stringify([suggestion,status])).not.toMatch(/private|Private|devices|messages|peerId/);
  const mine = await a.home();
  expect(await (await a.http()).json()).toEqual(mine);
  expect(mine.projects[0]?.proposals).toMatchObject([{text}]);
  await cn.flush();
  expect(JSON.stringify(await b.home())).not.toContain(text);
  await a.home("close",{projectId});
  expect(await rpc("region.suggest",{projectId,text})).toMatchObject(forbidden);
  expect(await rpc("region.status",{projectId})).toMatchObject(forbidden);
  cn.revoke(a.token);
  expect(await rpc("region.search",{})).toMatchObject({error:{data:{http_status:401}}});
  expect(await a.cli()).toMatchObject({ok:false,error:{http_status:401}});
  expect((await a.http()).status).toBe(401);
});

it("uses actor-bound sync and history across HTTP and CLI, with owner-only consent and receipt updates", async () => {
  const {cn,us,a,b,projectId} = await project(4);
  const outsider = await cn.person("other_owner");
  await a.home("invite",{peerId:b.globalId,title:"second",requestId:"second",consentTo:"us"});
  await cn.flush();
  const path = "/v1/platform/region/sync";
  const history = "/v1/platform/region/messages?projectId=" + encodeURIComponent(projectId);
  const get = async (cursor = "", action?: object) => {
    const response = await cn.request(path + (cursor ? "?cursor=" + cursor : ""), a.token, action);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return await response.json() as RegionHome & {cursor:string;mode:string;projectIds:string[]};
  };
  const snapshot = await get();
  expect(snapshot.mode).toBe("snapshot");
  expect(snapshot.projects).toHaveLength(2);
  expect(snapshot.cursor).toMatch(/^[a-f0-9]{64}$/);
  expect(await a.cli("sync")).toEqual({ok:true,data:snapshot});
  const unchanged = {mode:"unchanged",region:"cn",globalId:a.globalId,cursor:snapshot.cursor};
  expect(await get(snapshot.cursor)).toEqual(unchanged);
  expect(await a.cli("sync",{cursor:snapshot.cursor})).toEqual({ok:true,data:unchanged});
  expect(await outsider.cli("sync",{cursor:snapshot.cursor})).toMatchObject({
    ok:true,data:{mode:"snapshot",globalId:outsider.globalId,projectIds:[],projects:[]},
  });
  const msg = {kind:"message",projectId,text:"owner message",requestId:"m"};
  expect((await cn.request(path,a.token,msg)).status).toBe(403);
  expect((await cn.request(path,outsider.token,{...msg,consentTo:"us"})).status).toBe(403);
  expect((await cn.request(path+"?cursor=bad",a.token,{...msg,consentTo:"us"})).status).toBe(400);
  expect(await get(snapshot.cursor)).toEqual(unchanged);
  const sent = await get(snapshot.cursor,{...msg,consentTo:"us"});
  expect(sent.mode).toBe("delta");
  expect(sent.projectIds).toHaveLength(2);
  expect(sent.projects).toMatchObject([{id:projectId,messages:[{text:msg.text,status:"pending"}],before:null}]);
  await cn.flush();
  const ack = await get(sent.cursor);
  expect(ack.projects).toMatchObject([{id:projectId,messages:[{text:msg.text,status:"delivered"}]}]);
  const page = await (await cn.request(history,a.token)).json();
  expect(page).toEqual({region:"cn",globalId:a.globalId,projectId,messages:ack.projects[0]?.messages,before:null});
  expect(await a.cli("messages",{projectId,limit:1})).toEqual({ok:true,data:page});
  expect((await cn.request(history,outsider.token)).status).toBe(403);
  expect(await outsider.cli("messages",{projectId})).toMatchObject({ok:false,error:{http_status:403}});
  for (const param of ["limit=0","limit=101","limit=1.5","before=unknown"]) {
    expect((await cn.request(history+"&"+param,a.token)).status).toBe(400);
  }
  const suggested = await get(ack.cursor,{kind:"suggest",projectId,text:"private"});
  expect(suggested.projects).toMatchObject([{id:projectId,proposals:[{text:"private"}]}]);
  const proposalId = suggested.projects[0]?.proposals[0]?.id;
  const dismissed = await get(suggested.cursor,{kind:"dismiss",projectId,proposalId});
  expect(dismissed.projects).toMatchObject([{id:projectId,proposals:[]}]);
  const card = await get(dismissed.cursor,{kind:"publish",consentTo:"us",alias:"Example",summary:""});
  expect(card).toMatchObject({mode:"delta",projects:[],profile:{alias:"Example"}});
  expect(await get(card.cursor,{kind:"search",query:"alpine",consentTo:"us"}))
    .toMatchObject({mode:"delta",projects:[],cards:[{alias:"Alpine"}]});
  cn.start(us.url);
  const reset = await get(card.cursor);
  expect(reset.mode).toBe("snapshot");
  expect(reset.projects).toHaveLength(2);
  expect(reset.cards).toEqual([]);
  cn.revoke(a.token);
  expect((await cn.request(path+"?cursor="+reset.cursor,a.token)).status).toBe(401);
  expect((await cn.request(history,a.token)).status).toBe(401);
  expect(await a.cli("sync",{cursor:reset.cursor})).toMatchObject({ok:false,error:{http_status:401}});
  expect(await a.cli("messages",{projectId})).toMatchObject({ok:false,error:{http_status:401}});
},15000);

type Site = Awaited<ReturnType<typeof pair>>["cn"];

function writes(site: Site) {
  const db = site.store().getDatabaseHandle();
  const count = (table: string) => Number(db.prepare("SELECT count(*) AS n FROM " + table).get()?.n);
  return {
    tasks: count("v55_execution_jobs"), decisions: count("region_decisions"), sent: count("region_outbox"),
    receipts: count("region_inbox"), projects: count("region_projects"), messages: count("region_messages"),
    requests: count("region_requests"), rounds: count("region_work_rounds"),
  };
}

// Synthetic owners and device receipts. Only the model is absent. The two
// gateways, signed exchanges, HTTP clients and job lease checks are real.
function writer(site: Site, globalId: string) {
  const store = site.store();
  const owner = String(store.getDatabaseHandle().prepare("SELECT actor FROM region_accounts WHERE gid=?").get(globalId)?.actor);
  const botId = store.createBotActor({
    ownerActorId: owner, displayName: "Writer", botEngine: "local_oar", oarRuntimeFamily: "codex",
    systemPrompt: "private context", a2aCardVisibility: "private",
  }).actor_id;
  const {device_id: deviceId} = store.exchangeRunnerPairCode({
    shortCode: store.createRunnerPairIntent({ownerActorId:owner}).short_code,
  });
  function claim() {
    const job = store.claimNextRunnerBotJob(deviceId, owner, false, true).job;
    if (!job) throw Error("Missing text job");
    return (assistantText: string) => store.completeRunnerJob({jobId: job.job_id, leaseEpoch: job.lease_epoch, assistantText});
  }
  return {target:{botId,deviceId}, claim};
}

it("keeps owner HTTP and CLI writes equivalent, scopes MCP at preview and blocks unauthorized receipts", async () => {
  // Deliver only on explicit pump calls so a snapshot can never send a second
  // copy of its events. Freeze wall time for exact deadline comparisons.
  vi.spyOn(RegionService.prototype,"start").mockImplementation(() => {});
  vi.useFakeTimers({toFake:["Date"]});
  const {cn,us,shadowCn} = await pair(4);
  const a = await cn.person();
  const b = await us.person();
  const outsider = await cn.person("other_writer");
  const alice = writer(cn,a.globalId);
  const bob = writer(us,b.globalId);
  async function parity(kind: string, fields: object) {
    const copy = await shadowCn();
    // Device poll timestamps live in memory, outside the SQLite snapshot.
    for (const site of [cn,copy]) site.store().v55Execution.notePoll(alice.target.deviceId);
    const http = await a.http({kind,...fields});
    expect(http.status).toBe(200);
    const body = await http.json() as RegionHome;
    const cli = await runCollabCli(["region",kind,"--api-url",copy.url,"--token",a.token,"--json",JSON.stringify(fields)]);
    expect(cli).toEqual({ok:true,data:body});
    expect(writes(copy)).toEqual(writes(cn));
    return body;
  }
  await parity("publish",{alias:"Author",summary:"Design",consentTo:"us"});
  await b.home("publish",{alias:"Artist",summary:"Paint",consentTo:"cn"});
  const invitation = {peerId:b.globalId,title:"Private title",requestId:"invite",consentTo:"us"};
  const invited = await a.home("invite",invitation);
  const projectId = invited.projects[0]?.id;
  if (!projectId) throw Error("Missing project");
  const first = writes(cn);
  expect(await (await a.http({kind:"invite",...invitation})).json()).toEqual(invited);
  expect(writes(cn)).toEqual(first);
  await cn.flush();
  await b.home("join",{projectId,consentTo:"cn"});
  await us.flush();
  const host = {projectId,round:1,consentTo:"us"};
  const guest = {projectId,round:1,consentTo:"cn"};
  await parity("propose",{...host,round:0,goal:"Private goal"});
  await cn.flush();
  await b.home("grant",{...guest,...bob.target});
  await us.flush();
  expect(writes(cn).tasks).toBe(0);
  expect(writes(us).tasks).toBe(0);
  const before = writes(cn);
  expect((await outsider.http({kind:"grant",...host,...alice.target})).status).toBe(403);
  expect(await outsider.cli("grant",{...host,...alice.target})).toMatchObject({ok:false,error:{http_status:403}});
  expect(writes(cn)).toEqual(before);
  await parity("grant",{...host,...alice.target});
  await cn.flush();
  expect(writes(cn).tasks).toBe(1);
  expect(writes(us).tasks).toBe(1);
  alice.claim()("Private design");
  bob.claim()("Private painting");
  const mine = (await a.home()).projects[0]?.work;
  const theirs = (await b.home()).projects[0]?.work;
  expect(mine?.phase).toBe("preview");
  expect(theirs?.phase).toBe("preview");
  const bridge = new LocalReverseMcpBridge({apiUrl:cn.url,collaboration:{
    sessionToken:a.token,projectIds:[],regional:{projectIds:[projectId],allowSuggest:true},
  }});
  await bridge.start();
  cleanups.push(async()=>{await bridge.stop();});
  const rpc = (name:string,args:object) => bridge.handleMcpJsonRpcMessage({
    jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args},
  });
  const status = await rpc("region.status",{projectId});
  expect(status).toMatchObject({result:{structuredContent:{project:{
    phase:mine?.phase,myGranted:true,peerGranted:true,round:1,pending:"pending_owner_share",
  }}}});
  expect(JSON.stringify(status)).not.toMatch(/Private|devices|messages|draft|peerId/);
  const preview = writes(cn);
  for (const action of ["invite","message","grant","share","approve","stop"]) {
    expect(await rpc("region."+action,{projectId})).toMatchObject({error:{data:{http_status:403}}});
  }
  expect(writes(cn)).toEqual(preview);
  await parity("share",{...host,hash:mine?.draft?.hash});
  await b.home("share",{...guest,hash:theirs?.draft?.hash});
  await cn.flush();
  await us.flush();
  const artifact = (await a.home()).projects[0]?.work?.artifact;
  if (!artifact) throw Error("Missing joint revision");
  expect((await b.home()).projects[0]?.work?.artifact).toEqual(artifact);
  await parity("approve",{...host,hash:artifact.hash});
  await b.home("approve",{...guest,hash:artifact.hash});
  await cn.flush();
  await us.flush();
  for (const owner of [a,b]) {
    expect((await owner.home()).projects[0]?.work).toMatchObject({phase:"delivered",artifact});
  }
  await parity("propose",{...host,goal:"Next version"});
  await parity("stop",{projectId,round:2});
  await cn.flush();
  expect((await b.home()).projects[0]?.work).toMatchObject({phase:"stopped",round:2});
  const stopped = writes(cn);
  cn.revoke(a.token);
  expect((await a.http({kind:"approve",...host,hash:artifact.hash})).status).toBe(401);
  expect(await a.cli("grant",{...host,...alice.target})).toMatchObject({ok:false,error:{http_status:401}});
  expect(await rpc("region.status",{projectId})).toMatchObject({error:{data:{http_status:401}}});
  expect(writes(cn)).toEqual(stopped);
// PostgreSQL replay also exports and verifies seven full backup bundles.
},process.env.BOTCAMP_TEST_POSTGRES_URL?120000:15000);

it.each([1,4])("reconciles a delayed grant receipt after an offline stop and a new goal without replaying work (concurrency %i)",async concurrency=>{
  vi.spyOn(RegionService.prototype,"start").mockImplementation(() => {});
  const {cn,us,a,b,projectId} = await project(concurrency);
  const alice = writer(cn,a.globalId);
  const bob = writer(us,b.globalId);
  const host = {projectId,consentTo:"us",round:1};
  await a.home("propose",{...host,round:0,goal:"Old scope"});
  await cn.flush();
  await b.home("grant",{projectId,round:1,consentTo:"cn",...bob.target});
  await us.flush();
  await a.home("grant",{...host,...alice.target});

  // Hold only the first signed peer response, after the US transaction has
  // committed. Both sites have a leased task when the link goes offline.
  const ack = Promise.withResolvers<true>();
  const reconnect = Promise.withResolvers<true>();
  const transport = globalThis.fetch;
  const intercept = vi.spyOn(globalThis,"fetch").mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(us.url+"/v1/regions/exchange");
    const response = await transport(url,init);
    expect(response.ok).toBe(true);
    ack.resolve(true);
    await reconnect.promise;
    return response;
  });
  const pending = cn.flush();
  await Promise.race([ack.promise,pending.then(() => { throw Error("Grant receipt never arrived"); })]);
  us.disconnect(true);
  const oldLocal = alice.claim(), oldRemote = bob.claim();
  const message = {projectId,consentTo:"us",text:"still relevant",requestId:"replay"};
  try {
    await a.home("stop",{projectId,round:1});
    expect(()=>oldLocal("obsolete local")).toThrow();
    await a.home("propose",{...host,goal:"Revised scope"});
    await a.home("message",message);
    expect((await b.home()).projects[0]?.work?.round).toBe(1);
  } finally {
    us.disconnect(false);
    reconnect.resolve(true);
    await pending;
    intercept.mockRestore();
  }
  await cn.flush();
  expect(()=>oldRemote("obsolete remote")).toThrow();
  const stable = [writes(cn),writes(us)];
  const replay = await a.http({kind:"message",...message});
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(await a.home("message",message));
  await cn.flush();
  expect(await a.cli("grant",{...host,...alice.target})).toMatchObject({ok:false,error:{http_status:409}});
  expect((await a.http({kind:"approve",...host,hash:"obsolete"})).status).toBe(409);
  expect([writes(cn),writes(us)]).toEqual(stable);
  for (const site of [cn,us]) expect(writes(site)).toMatchObject({tasks:1,messages:1,rounds:2});
  for (const owner of [a,b]) {
    const room = (await owner.home()).projects[0];
    expect(room?.work).toMatchObject({
      phase:"proposal",round:2,goal:"Revised scope",myGranted:false,peerGranted:false,
      draft:null,artifact:null,myApproved:false,peerApproved:false,
    });
    expect(room?.messages).toMatchObject([{text:message.text,status:"delivered"}]);
  }
},15000);

it("replays empty regional SSE hints only to the owner after a disconnected interval",async()=>{
  vi.spyOn(RegionService.prototype,"start").mockImplementation(() => {});
  const {cn,a,projectId} = await project(4);
  const spectator = await cn.person("sse_observer");
  await cn.flush();
  const hub = cn.events();
  const since = hub.getLatestSeq();
  await a.home("suggest",{projectId,text:"Private suggestion"});
  await cn.flush();
  // A broadcast after the targeted event gives both readers a deterministic
  // stopping point. Never infer isolation from a short period of silence.
  hub.publish({type:"profile.updated",targetActorIds:null,payload:{kind:"end-of-check"}});
  const endpoint = cn.url+"/v1/platform/events?since_seq="+since;
  async function replay(token: string) {
    const response = await fetch(endpoint,{
      headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    if (!response.body) throw Error("No SSE stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    try {
      while (!raw.includes('"kind":"end-of-check"')) {
        const {done,value} = await reader.read();
        if (done) throw Error("SSE stream ended before marker");
        raw += decoder.decode(value,{stream:true});
      }
      expect(raw).not.toContain(projectId);
      expect(raw).not.toContain("Private suggestion");
      return raw.split("\n").filter(line=>line.startsWith("data: "))
        .map(line=>JSON.parse(line.slice(6)) as {type:string;payload:unknown})
        .filter(event=>event.type==="region.updated");
    } finally {
      await reader.cancel();
    }
  }
  const events = await replay(a.token);
  expect(events).toHaveLength(1);
  expect(events[0]?.payload).toEqual({});
  expect(await replay(spectator.token)).toEqual([]);
  cn.revoke(a.token);
  expect((await fetch(endpoint,{headers:{authorization:"Bearer "+a.token}})).status).toBe(401);
},15000);
