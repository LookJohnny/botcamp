import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { RegionHome, RegionCode } from "../packages/contracts/src/region.js";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function pair() {
  const dir = mkdtempSync(join(tmpdir(), "bc-regions-"));
  cleanups.push(() => rmSync(dir, {recursive:true, force:true}));
  const secret = randomBytes(32).toString("hex");
  async function endpoint(region: RegionCode) {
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
    const platformDbPath = join(dir,region + ".sqlite");
    function start(peerUrl: string) {
      gateway?.close();
      gateway = new BotCampApiGateway({regionConfig:{region,peerUrl,secret}, platformDbPath,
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
    return {url,start,request,signup,person,disconnect:(value:boolean)=>{offline=value;},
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
  return {cn,us};
}

async function project() {
  const {cn,us} = await pair();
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

it("fixes the home site, returns only published card fields and rejects a stale invitation",async()=>{
  const {cn,us} = await pair();
  expect(await (await cn.request("/v1/regions/info")).json()).toEqual({region:"cn"});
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

it("replays a disk queue after restart, deduplicates at both ends and fences late writes after close",async()=>{
  const {cn,us,a,b,projectId} = await project();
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

it("restricts MCP to delegated status, preapproved search and local suggestions through logout",async()=>{
  const {cn,a,b,projectId} = await project();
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
