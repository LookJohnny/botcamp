/* global URL, fetch, process, Request, Headers */
// Child of mobile-sdk.py only. The browser callback and public client use
// anonymous pipes. No bearer, verifier, callback or browser session is logged.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const input = createInterface({input:process.stdin})[Symbol.asyncIterator]();
const receive = async () => JSON.parse((await input.next()).value);
const send = data => process.stdout.write(JSON.stringify(data) + "\n");
const log = line => send({line});
const direct = new URL("../../node_modules/@modelcontextprotocol/sdk/",import.meta.url);
const sdk = existsSync(direct) ? direct : new URL("../../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/",import.meta.url);
const load = path => import(new URL("dist/esm/"+path+".js",sdk).href);

async function run(){
  const {origin,client,packets} = await receive();
  const granted = packets.length ? ["personal.sync"] : ["botrank.preview","personal.prompt"];
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(client.redirectUri,/^http:\/\/localhost:\d+\/callback$/);
  const {Client} = await load("client/index");
  const {StreamableHTTPClientTransport} = await load("client/streamableHttp");
  const {UnauthorizedError} = await load("client/auth");
  const {InMemoryOAuthClientProvider} = await load("examples/client/simpleOAuthClientProvider");
  const info = JSON.parse(readFileSync(new URL("package.json",sdk),"utf8"));
  log(info.name+" "+info.version+" Node "+process.version);
  const endpoint = new URL("/v1/mcp/mobile",origin);
  const observations=[];
  const observe=async(target,opts)=>{
    const url = new URL(target instanceof Request ? target.url : target);
    assert.equal(url.origin,origin);
    const response = await fetch(target,{...opts,redirect:"manual"});
    const method=opts?.method ?? (target instanceof Request?target.method:"GET");
    const line=method+" "+url.pathname+" "+response.status;
    observations.push(line);
    log(line);
    return response;
  };
  const state = randomBytes(24).toString("base64url");
  const metadata={redirect_uris:[client.redirectUri],response_types:["code"],grant_types:["authorization_code"],
    token_endpoint_auth_method:"none",scope:client.scopes.join(" ")};
  let redirect;
  const oauth=new InMemoryOAuthClientProvider(client.redirectUri,metadata,url=>{redirect=url;});
  oauth.state=()=>state;
  oauth.saveClientInformation({client_id:client.clientId,...metadata});
  const transport = new StreamableHTTPClientTransport(endpoint,{authProvider:oauth,fetch:observe});
  const mcp = new Client({name:"qa-mobile",version:"1"});
  await assert.rejects(mcp.connect(transport),UnauthorizedError);
  assert.equal(redirect?.origin,origin);
  send({authorize:redirect.href});
  const callback=await receive();
  assert.equal(callback.iss,origin);
  assert.equal(callback.state,state);
  await transport.finishAuth(callback.code);
  assert.deepEqual(oauth.tokens().scope.split(" ").sort(),granted);
  const live=new StreamableHTTPClientTransport(endpoint,{authProvider:oauth,fetch:observe});
  await mcp.connect(live);
  assert.equal(mcp.getServerVersion()?.name,"botcamp-mobile");
  log("PASS SDK initialize "+mcp.getServerVersion().name);
  const names=(await mcp.listTools()).tools.map(tool=>tool.name).sort();
  assert.deepEqual(names,granted);
  log("PASS SDK listTools "+names.join(", "));
  if (packets.length) {
    for (const packet of packets) {
      const result=await mcp.callTool({name:"personal.sync",arguments:{packet}});
      assert.ok(!result.isError);
      assert.deepEqual(result.structuredContent,{status:"pending_owner_review"});
      assert.equal(result.content.length,1);
      assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    }
    log("PASS SDK callTool two sources, retry, minimal receipts");
  } else {
    const prompt=await mcp.callTool({name:"personal.prompt",arguments:{source:"测试助手"}});
    assert.ok(prompt.structuredContent.template.includes("测试助手"));
    const preview=await mcp.callTool({name:"botrank.preview",arguments:{text:"杭州周六上午找网球搭子，3.5级，只打单打"}});
    assert.equal(preview.structuredContent.status,"pending_owner_review");
    assert.equal(preview.structuredContent.draft.facts.city,"杭州");
    log("PASS SDK callTool prompt and private tennis preview");
  }
  assert.ok(observations.includes("GET /.well-known/oauth-authorization-server 200"));
  assert.ok(observations.includes("GET /.well-known/oauth-protected-resource/v1/mcp/mobile 200"));
  assert.ok(observations.includes("POST /v1/mcp/mobile/token 200"));
  for (const name of ["botrank.list","project.review","botrank.publish","personal.list","personal.sync.decide"]) {
    await assert.rejects(mcp.callTool({name,arguments:{}}),err => err.code === -32602);
  }
  log("PASS unselected, unregistered and unavailable tools rejected by gateway");
  await mcp.close();
  send({revoke:true});
  assert.equal((await receive()).revoked,true);
  const refused=new Client({name:"qa-revoked",version:"1"});
  const after = new StreamableHTTPClientTransport(endpoint,{
    requestInit:{headers:new Headers({authorization:"Bearer "+oauth.tokens().access_token})},fetch:observe});
  await assert.rejects(refused.connect(after));
  assert.equal(observations.at(-1),"POST /v1/mcp/mobile 401");
  await refused.close();
  log("PASS browser revocation rejected SDK initialization");
}
if(!process.stdin.isTTY && !process.stdout.isTTY) {
  try {await run();} catch(err) {
    // SDK errors can include endpoint parameters. Emit only exception class.
    log("FAIL "+err.name);
    process.exitCode=1;
  } finally {await input.return();process.stdin.destroy();}
}
