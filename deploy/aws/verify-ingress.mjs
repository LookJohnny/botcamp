// Node 24, built services, OpenSSL, Compose v2.24.4+ and Caddy 2. Loopback only, temporary trust root.
// CADDY_BIN=/absolute/path/to/caddy node --test deploy/aws/verify-ingress.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL } from "node:url";
import { isolatedPair, eventually } from "./isolated-pair.mjs";

test("only the public overlay adds TCP 8443, preserving a closed signup policy and existing mounts", () => {
  function compose(isPublic) {
    const files = ["-f","../docker-compose.region.yml","-f","compose.yml"];
    if (isPublic) files.push("-f","public.yml");
    const env = {
      PATH:process.env.PATH, HOME:process.env.HOME, COMPOSE_DISABLE_ENV_FILE:"1",
      BOTCAMP_DOMAIN:"cn.example.invalid", BOTCAMP_REGION:"cn", CADDY_EMAIL:"qa@example.invalid",
      BOTCAMP_PEER_IPV4:"192.0.2.1", BOTCAMP_PEER_URL:"https://us.example.invalid",
      BOTCAMP_IMAGE:"botcamp:test", BOTCAMP_CADDY_IMAGE:"caddy:2-alpine", BOTCAMP_RELAY_SECRET_FILE:"/tmp/test-absent",
    };
    const args = ["compose", ...files, "config", "--format", "json"];
    return JSON.parse(execFileSync("docker", args, {env, cwd:import.meta.dirname, encoding:"utf8"})).services;
  }
  const pilot = compose(false);
  const clients = compose(true);
  const ports = service => service.ports.map(p => p.published + "/" + p.protocol).sort();
  assert.deepEqual(ports(pilot.caddy), ["443/tcp","80/tcp"]);
  assert.deepEqual(ports(clients.caddy), ["443/tcp","80/tcp","8443/tcp"]);
  assert.equal(pilot.caddy.environment.BOTCAMP_PEER_IPV4,"192.0.2.1");
  assert.ok(clients.caddy.command.includes("/etc/caddy/Caddyfile.public"));
  for (const name of ["api","worker"]) {
    assert.equal(pilot[name].ports,undefined);
    assert.deepEqual(pilot[name],clients[name]);
  }
  assert.equal(pilot.api.environment.BOTCAMP_REGION_ADMISSION,"closed");
  assert.equal(pilot.api.environment.BOTCAMP_COOKIE_SECURE,"true");
  assert.equal(pilot.api.environment.BOTCAMP_ADMISSION_OPERATOR,undefined);
});

const host = "127.0.0.1";
async function reserve() {
  const server = createServer().listen(0, host);
  await once(server, "listening");
  return server;
}

test("HTTPS pilot → public → pilot retains sessions, signed regional identity and data", {timeout: 60000}, async t => {
  const {cn, us, root} = await isolatedPair(t);
  cn.env.BOTCAMP_COOKIE_SECURE = "true";
  cn.env.BOTCAMP_DEPLOYMENT_MODE = "saas";
  await cn.start(us);
  const sockets = [await reserve(), await reserve()];
  const [pilot, clients] = sockets.map(socket => "https://" + host + ":" + socket.address().port);
  const tls = " {\n\tbind " + host + "\n\ttls tls.pem tls.key";
  for (const [file, address, origin] of [
    ["Caddyfile", 'https://{$BOTCAMP_DOMAIN}', pilot],
    ["Caddyfile.public", 'https://{$BOTCAMP_DOMAIN}:8443', clients],
  ]) {
    const source = readFileSync(join(import.meta.dirname, file), "utf8");
    assert.ok(source.includes(address + " {"));
    const local = source.replace(address + " {", origin + tls)
      .replace('email "{$CADDY_EMAIL}"', "auto_https off\n\tadmin off")
      .replaceAll("api:4020", new URL(cn.origin()).host);
    writeFileSync(join(root, file), local);
  }
  await Promise.all(sockets.map(socket => new Promise(done => socket.close(done))));
  const ca = readFileSync(join(root, "tls.pem"));
  function call(url, path, body, cookie, writeKey) {
    return new Promise((resolve, reject) => {
      const r = request(url + path, {
        ca, agent:false, method:body ? "POST" : "GET",
        headers:{"Content-Type":"application/json", Origin:url, "Sec-Fetch-Site":"same-origin", ...(cookie ? {cookie} : {}),
          ...(writeKey ? {Authorization:"Bearer "+writeKey} : {})},
      }, res => {
        let reply = "";
        res.on("data", chunk => {reply += chunk;});
        res.on("end", () => resolve({status:res.statusCode, headers:res.headers, reply}));
      });
      r.on("error",reject);
      r.setTimeout(3000,() => r.destroy(Error("HTTPS timeout")));
      r.end(body ? JSON.stringify(body) : undefined);
    });
  }

  let proxy;
  async function stopProxy() {
    if (proxy && proxy.exitCode === null && !proxy.signalCode) {
      const exit = once(proxy,"exit");
      proxy.kill("SIGTERM");
      await exit;
    }
  }
  t.after(stopProxy);
  async function switchTo(file) {
    await stopProxy();
    proxy = spawn(process.env.CADDY_BIN || "caddy", ["run", "--config", file, "--adapter", "caddyfile"], {
      cwd:root, env:{PATH:process.env.PATH, HOME:root, BOTCAMP_PEER_IPV4:host}, stdio:"ignore",
    });
    await once(proxy,"spawn");
    await eventually(async () => {
      assert.equal(proxy.exitCode, null, "Caddy stopped");
      return call(pilot, "/readyz").catch(error => {
        if (error.code !== "ECONNREFUSED") throw error;
      });
    }, response => response?.status === 200);
  }
  const noPublic = () => assert.rejects(call(clients,"/v1/regions/info"),{code:"ECONNREFUSED"});
  const peerConfirmed = async () => assert.equal((await us.local(["region-probe"])).peer,"cn");
  await switchTo("Caddyfile");
  await noPublic();
  await us.start({url:pilot});
  await peerConfirmed();

  await switchTo("Caddyfile.public");
  await peerConfirmed();
  assert.equal(JSON.parse((await call(clients,"/v1/regions/info")).reply).region, "cn");
  for (const url of [clients, pilot]) {
    assert.equal((await call(url,"/")).status,200);
    for (const path of ["/metrics", "/healthz", "/v1/platform/telemetry/metrics", "/v1/platform/admin/backup", "/v1/platform/moderation/admin-action", "/v1/setup"]) {
      assert.equal((await call(url, path)).status,404,path);
    }
  }
  assert.equal((await call(clients, "/readyz")).status,404);
  assert.equal((await call(clients, "/v1/regions/exchange", {})).status,404);
  const auth = "/v1/platform/auth/";
  const account = {handle:"entrytest", display_name:"测试", password:randomBytes(24).toString("hex"), home_region:"cn"};
  const signup = await call(clients, auth+"register", account);
  assert.equal(signup.status,201);
  const cookie = signup.headers["set-cookie"][0];
  assert.ok(cookie.includes("Secure") && cookie.includes("HttpOnly"));
  const session = cookie.split(";")[0];
  const card = await call(clients,"/v1/platform/region",{kind:"publish",alias:"pilot",summary:"synthetic",consentTo:"us"},session);
  assert.equal(card.status,200);
  // Use the same account at the gateway and both AWS entry points. A working
  // home page can otherwise hide a missing client route in the proxy.
  const routes = [
    ["/v1/platform/personal-agent", {kind:"list"}, "items"],
    ["/v1/platform/memory-sync", {kind:"list"}, "pending"],
    ["/v1/platform/botrank", {kind:"list"}, "cards"],
    ["/v1/platform/botrank/assistant", {kind:"list"}, "cards"],
    ["/v1/platform/circle-hub", {kind:"discover"}, "circles"],
  ];
  const failures = [];
  for (const [path, body, key] of routes) {
    for (const [name, url] of [["direct", cn.url], ["pilot", pilot], ["public", clients]]) {
      const r = await call(url, path, body, session);
      if (r.status !== 200) failures.push(name + " " + path + " HTTP " + r.status);
      else assert.ok(Array.isArray(JSON.parse(r.reply)[key]), name + " " + path);
    }
  }
  assert.deepEqual(failures, []);
  // Exercise both exact ingress paths with independent owner and connector
  // credentials. An accepted delivery stays in review even when retried.
  const sync = "/v1/platform/memory-sync", inbox = "/v1/memory-sync/inbox";
  const issue = await call(clients,sync,{kind:"issue",source:"chatgpt",days:1,confirmed:true},session);
  assert.equal(issue.status,200);
  const {writeKey} = JSON.parse(issue.reply);
  const text = "希望找杭州的网球搭子";
  const packet = {format:"botcamp.sync",version:1,source:"chatgpt",coverage:"current",
    items:[{op:"add",kind:"need",basis:"explicit",text,quote:text}]};
  for (const url of [pilot, clients]) {
    assert.equal((await call(url,inbox,packet,session)).status,401);
    assert.equal((await call(url,inbox+"/unknown",packet)).status,404);
    const receipt = await call(url,inbox,packet,undefined,writeKey);
    assert.equal(receipt.status,202);
    assert.deepEqual(JSON.parse(receipt.reply),{status:"pending_owner_review"});
    const drafts = JSON.parse((await call(url,sync,{kind:"list"},session)).reply).pending;
    assert.deepEqual(drafts.map(d => [d.source,d.channel,d.item.text]),[["chatgpt","connector",text]]);
    for (const [path, body] of routes) {
      assert.equal((await call(url, path, body)).status, 401, path);
      assert.equal((await call(url, path + "/unknown", body, session)).status, 404, path);
    }
    assert.equal((await call(url, "/v1/platform/botrank/assistant", {kind:"publish"}, session)).status, 403);
  }
  assert.equal((await call(pilot,sync,{kind:"revoke",source:"chatgpt",confirmed:true},session)).status,200);
  assert.equal((await call(clients,inbox,packet,undefined,writeKey)).status,403);
  const globalId = JSON.parse(card.reply).globalId;
  assert.match(globalId,/^cn:/);
  cn.env.BOTCAMP_ADMISSION_OPERATOR = "1";
  const set = async mode => assert.equal((await cn.local(["admission","set",mode])).mode,mode);
  await set("closed");
  assert.equal((await call(clients,auth+"register",{...account,handle:"blockedtest"})).status,403);
  assert.equal((await call(clients,auth+"login",account)).status,200);

  await switchTo("Caddyfile");
  await noPublic();
  await peerConfirmed();
  assert.equal((await call(pilot,auth+"register",{...account,handle:"blockedtest"})).status,403);
  const home = await call(pilot,"/v1/platform/region",null,session);
  assert.equal(home.status,200);
  assert.equal(JSON.parse(home.reply).globalId,globalId);
  assert.equal((await call(pilot,"/v1/platform/region/sync",null,session)).status,200);
  assert.equal((await call(pilot,"/v1/platform/account/export",null,session)).status,200);
  await set("invite");
  const invitation = await cn.local(["admission","issue","300","1"]);
  const invited = await call(pilot,auth+"register",{...account,handle:"invitedtest",invitation_code:invitation.invitation_code});
  assert.equal(invited.status,201);
});
