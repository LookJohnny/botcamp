// Two real regional CLI processes, two loopback-only HTTPS origins and fresh restore directories.
// Requires the built workspaces, Python 3.9+, OpenSSL and Node 24. No cloud profiles or Docker.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as forward } from "node:http";
import { createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const cli = resolve(import.meta.dirname, "../../services/api/dist/cli.js");
const reconcile = join(import.meta.dirname, "reconcile.py");
const host = "127.0.0.1";

export async function eventually(read, accepts) {
  for (let trial = 0; trial < 100; trial++) {
    const value = await read();
    if (accepts(value)) return value;
    await wait(150);
  }
  assert.fail("Timed out waiting for delivery");
}

export async function isolatedPair(t) {
  const root = mkdtempSync(join(tmpdir(), "bc-https-"));
  const cert = join(root, "tls.pem");
  const key = join(root, "tls.key");
  const secret = join(root, "relay");
  const base = { PATH: process.env.PATH, HOME: root, NODE_EXTRA_CA_CERTS: cert };
  const sites = [];
  t.after(async () => {
    for (const site of sites) {
      site.server.closeAllConnections();
      site.server.close();
      await site.stop();
    }
    rmSync(root, {recursive:true, force:true});
  });
  writeFileSync(secret, randomBytes(32).toString("hex"), {mode:0o600});
  writeFileSync(join(root, "openssl.cnf"), [
    "[req]", "distinguished_name=dn", "x509_extensions=ext", "prompt=no", "[dn]",
    "CN=botcamp-loopback", "[ext]", "subjectAltName=IP:127.0.0.1", "basicConstraints=critical,CA:TRUE"
  ].join("\n"));
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", key, "-out", cert, "-config", join(root, "openssl.cnf")], {cwd:root,env:base});
  const ca = readFileSync(cert);
  async function site(region) {
    let origin, child;
    const server = createServer({cert:ca, key:readFileSync(key)}, (incoming,res) => {
      if (!origin) {
        incoming.resume();
        return res.writeHead(503).end();
      }
      const upstream = forward(origin + incoming.url, {method:incoming.method,headers:incoming.headers}, response => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      res.on("close", () => upstream.destroy());
      incoming.pipe(upstream);
    });
    server.listen(0,host);
    await once(server,"listening");
    const url = "https://" + host + ":" + server.address().port;
    const env = {...base, PORT:"0", HOST:host, NODE_ENV:"production", BOTCAMP_REGION:region, BOTCAMP_REGION_ADMISSION:"open",
      BOTCAMP_PLATFORM_DB_PATH:join(root, region + ".sqlite"), BOTCAMP_DOMAIN:url.slice(8),
      BOTCAMP_RELAY_SECRET_FILE:secret, BOTCAMP_RELAY_CONCURRENCY:"4", BOTCAMP_DISABLE_DEMO_SEED:"true",
      BOTCAMP_PAIRED_CHECKPOINTS:"1", BOTCAMP_REGION_CHECKPOINT_FILE:join(root,region+".proof")};
    async function start(peer) {
      env.BOTCAMP_PEER_URL = peer.url;
      const gateway = spawn(process.execPath,[cli],{cwd:root,env,stdio:["ignore","pipe","ignore"]});
      child = gateway;
      await new Promise((ready,fail) => {
        const timer = globalThis.setTimeout(() => fail(Error("Gateway startup timeout")),12000);
        gateway.once("exit",()=>{
          if (child === gateway) origin=undefined;
          globalThis.clearTimeout(timer);
          fail(Error("Gateway stopped"));
        });
        gateway.once("error",fail);
        let data = "";
        function startup(chunk) {
          if (child !== gateway || gateway.killed || gateway.exitCode !== null) return;
          data += chunk;
          const line = data.split("\n").slice(0,-1).find(line=>line.includes('"botcamp_api_started"'));
          if (line) {
            // Do not replay an earlier startup line on each later log chunk.
            // In particular SIGTERM prints a shutdown event after stop() has
            // already marked the HTTPS proxy unavailable.
            gateway.stdout.off("data",startup);
            globalThis.clearTimeout(timer);
            origin=JSON.parse(line).url;
            ready();
          }
        }
        gateway.stdout.on("data",startup);
      });
    }
    async function stop() {
      origin=undefined;
      if (child && child.exitCode===null && !child.signalCode) {
        const done=once(child,"exit");
        child.kill("SIGTERM");
        await done;
      }
    }
    function api(path,token,body,status=200) {
      return new Promise((ok,fail)=>{
        const req=request(url+path,{ca,method: body?"POST":"GET",headers:{
          "content-type":"application/json", ...(token?{authorization:"Bearer "+token}:{})}},res=>{
          let reply="";
          res.on("data",data=>{reply+=data;});
          res.on("end",()=>{
            try { assert.equal(res.statusCode,status,path); ok(JSON.parse(reply)); } catch(error){fail(error);}
          });
        });
        req.setTimeout(10000,()=>req.destroy(Error("HTTPS timeout")));
        req.on("error",fail);
        req.end(body?JSON.stringify(body):undefined);
      });
    }
    async function subscribe(token) {
      const {ticket} = await api("/v1/platform/auth/sse-ticket",token,{});
      const req = request(url+"/v1/platform/events?ticket="+encodeURIComponent(ticket),{ca});
      const connected = once(req,"response");
      req.end();
      const [stream] = await connected;
      assert.equal(stream.statusCode,200);
      stream.setEncoding("utf8");
      let frames = "";
      stream.on("data",chunk=>{ frames+=chunk; });
      await eventually(()=>frames,text=>text.includes("event: connected"));
      return {
        events:()=>frames.split("\n\n").slice(0,-1).filter(frame=>frame.includes("event: region.updated\n"))
          .map(frame=>JSON.parse(frame.split("\ndata: ")[1])),
        close:()=>stream.destroy(),
      };
    }
    const local = async (args,token="")=>JSON.parse((await run(process.execPath,[cli,...args],
      {env:{...env,BOTCAMP_SESSION_TOKEN:token},cwd:root,timeout:18000})).stdout);
    const session = (handle,login=false)=>api("/v1/platform/auth/"+(login?"login":"register"),null,
      {handle,password,display_name:handle,home_region:region},login?200:201);
    const snapshot = async stage=>{
      const dir=join(root,stage+region);
      await local(["--backup-dir",dir]);
      assert.equal((await local(["--verify-backup-dir",dir])).valid,true);
      const result=await run("python3",["-I",reconcile,"export",dir],{env,cwd:root});
      writeFileSync(dir+".json",result.stdout);
      return dir;
    };
    const restore = dir=>{
      const file=join(root,region+"-restored.sqlite");
      cpSync(join(dir,"botcamp.sqlite"),file,{errorOnExist:true,force:false});
      const blobs=join(dir,"botcamp.sqlite.blobs");
      if(existsSync(blobs))cpSync(blobs,file+".blobs",{recursive:true});
      env.BOTCAMP_PLATFORM_DB_PATH=file;
    };
    const result={origin:()=>origin,region,server,url,start,stop,api,local,session,snapshot,restore,env,subscribe};
    sites.push(result);
    return result;
  }
  const password=randomBytes(24).toString("hex");
  const cn=await site("cn"), us=await site("us");
  const start=()=>Promise.all([cn.start(us),us.start(cn)]);
  return {cn,us,sites,start,root};
}
