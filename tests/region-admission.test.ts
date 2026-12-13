import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { pgNative } from "../services/api/src/storage/postgres.js";
import { runAdmissionCli } from "../services/api/src/registration-admission.js";
import { relayConfigFromEnv } from "../services/api/src/a2a/region-relay.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const account = (handle: string) => ({
  handle, display_name: handle, password: "synthetic-pass-2026", home_region: "cn",
});

function fixture(admission?: string, region = "cn") {
  const root = mkdtempSync(join(tmpdir(), "botcamp-admission-"));
  cleanups.push(() => rmSync(root, {recursive: true, force: true}));
  const env = {
    BOTCAMP_PLATFORM_DB_PATH: join(root, "test.sqlite"),
    BOTCAMP_REGION: region, BOTCAMP_PEER_URL: region === "cn" ? "https://us.invalid" : "https://cn.invalid",
    BOTCAMP_RELAY_SECRET_FILE: join(root, "test.key"), BOTCAMP_ADMISSION_OPERATOR: "1",
    ...(admission === undefined ? {} : {BOTCAMP_REGION_ADMISSION: admission}),
  };
  writeFileSync(env.BOTCAMP_RELAY_SECRET_FILE, randomBytes(32).toString("hex"), {mode: 0o600});
  function start() {
    const regionConfig = relayConfigFromEnv(env);
    if (!regionConfig) throw Error("Missing regional fixture");
    return new BotCampApiGateway({regionConfig, platformDbPath: env.BOTCAMP_PLATFORM_DB_PATH,
      autoSeedPlatform: false, allowDevImpersonation: false, cleanWorkspaceBootstrap: false});
  }
  let gateway = start();
  if(gateway.platformStore.getStorageBackendMetadata().driver==="postgres"){
    const url=process.env.BOTCAMP_PG_APP_URL??process.env.BOTCAMP_TEST_POSTGRES_URL;
    const db=gateway.platformStore.getDatabaseHandle();
    const schema=pgNative(db,"SELECT current_schema() AS n").rows[0]?.n;
    if(!url || typeof schema!=="string")throw new Error("Missing isolated regional PostgreSQL connection");
    Object.assign(env,{BOTCAMP_STORAGE_DRIVER:"postgres",BOTCAMP_POSTGRES_URL:url,BOTCAMP_POSTGRES_SCHEMA:schema});
  }
  cleanups.push(() => gateway.close());
  const operator = (...args: string[]) => runAdmissionCli(args, env);
  const issue = (uses = 1) => {
    const result = operator("issue", "60", String(uses));
    if (!result.invitation_code || !result.id) throw Error("No invitation issued");
    return {id: result.id, invitation_code: result.invitation_code};
  };
  return {
    env, operator, issue,
    get store() { return gateway.platformStore; },
    restart(cap: string) {
      gateway.close();
      env.BOTCAMP_REGION_ADMISSION = cap;
      gateway = start();
    },
    register: (handle: string, other: object = {}) => gateway.dispatch({
      method: "POST", path: "/v1/platform/auth/register", headers: {"content-type":"application/json"},
      body: {...account(handle), ...other},
    }),
    request: (path: string, token?: string) => gateway.dispatch({
      method: "GET", path, headers: token ? {authorization: "Bearer " + token} : {},
    }),
    login: (handle: string) => gateway.dispatch({method:"POST", path:"/v1/platform/auth/login",
      headers:{"content-type":"application/json"}, body:account(handle)}),
  };
}

it.each([undefined, "OPEN", "closed"])("fails closed for admission %s without changing existing accounts", async cap => {
  const site = fixture(cap);
  expect(await site.request("/v1/regions/info")).toMatchObject({body:{region:"cn",admission:"closed"}});
  expect(await site.register("pilot")).toMatchObject({status:403,body:{error:{code:"REGISTRATION_CLOSED"}}});
  expect(() => site.store.registerHumanAccount(account("direct"))).toThrow(/暂停/);
  expect(() => site.operator("set","invite")).toThrow();
  expect(() => site.operator("issue","300","1")).toThrow();
  expect(site.store.resolveActorByHandle("pilot")).toBeNull();
});

it("requires local operator access and clamps the persistent setting on restart", async () => {
  const site = fixture("invite");
  expect(() => runAdmissionCli(["set","open"], {...site.env, BOTCAMP_ADMISSION_OPERATOR:""})).toThrow(/operator/);
  expect(() => runAdmissionCli(["set","closed"], {...site.env, BOTCAMP_REGION:"us"})).toThrow(/mismatch/);
  for (const args of [["set","open"], ["issue","0","1"], ["issue","60","101"], ["issue","10","-1"]]) {
    expect(() => site.operator(...args)).toThrow();
  }
  expect(site.operator("status")).toEqual({ok:true, region:"cn", mode:"invite", cap:"invite"});
  expect(await site.request("/v1/platform/admission")).toMatchObject({status:401});
  site.restart("open");
  expect(site.operator("status").mode).toBe("invite");
  expect(site.operator("set","open").mode).toBe("open");
  site.restart("invalid");
  site.restart("open");
  expect(site.operator("status").mode).toBe("closed");
});

it("rejects missing, foreign, expired and revoked invitations, including a revocation during hashing", async () => {
  const site = fixture("invite");
  const peer = fixture("invite","us");
  const invite = site.issue();
  const other = peer.issue();
  for (const input of [{}, {invitation_code:"bad"}, other]) {
    const response = await site.register("first", input);
    expect(response).toMatchObject({status:403,body:{error:{code:"INVITATION_INVALID"}}});
    expect(JSON.stringify(response.body)).not.toContain(other.invitation_code);
  }
  for (const home_region of ["us", undefined]) {
    expect(await site.register("foreign", {...invite,home_region})).toMatchObject({
      status:409,body:{error:{code:"REGION_MISMATCH"}},
    });
  }
  const started = site.store.registerHumanAccountAsync({...account("late"),...invite});
  site.operator("revoke",invite.id);
  await expect(started).rejects.toMatchObject({code:"INVITATION_INVALID"});
  expect(() => site.store.registerHumanAccount({...account("late"),...invite})).toThrow(/邀请码/);
  const expired = site.issue();
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(Date.now() + 61_000);
  expect((await site.register("expired",expired)).status).toBe(403);
  const db = site.store.getDatabaseHandle();
  expect(db.prepare("SELECT * FROM region_accounts").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM platform_sessions").all()).toEqual([]);
  expect(JSON.stringify(db.prepare("SELECT * FROM registration_invitations").all()))
    .not.toContain(invite.invitation_code);
});

it("atomically binds one invite to one actor, identity and session despite concurrent applicants", async () => {
  const site = fixture("invite");
  const invite = site.issue();
  const responses = await Promise.all(["one","two","three"].map(handle => site.register(handle, invite)));
  expect(responses.map(r => r.status).sort()).toEqual([201,403,403]);
  const db = site.store.getDatabaseHandle();
  expect(db.prepare("SELECT remaining FROM registration_invitations").get()).toEqual({remaining:0});
  expect(db.prepare("SELECT count(*) AS n FROM platform_actors WHERE kind='human' AND is_demo_account=0").get()).toEqual({n:1});
  for (const table of ["region_accounts","platform_sessions"]) {
    expect(db.prepare("SELECT count(*) AS n FROM " + table).get()).toEqual({n:1});
  }
  const winner = responses.find(r => r.status === 201)?.body as {globalId:string;actor:{actor_id:string}};
  expect(db.prepare("SELECT gid FROM region_accounts WHERE actor=?").get(winner.actor.actor_id))
    .toEqual({gid:winner.globalId});
  expect(JSON.stringify(responses)).not.toContain(invite.invitation_code);
});

it("does not spend invitations on failed sessions or duplicate handles and preserves use limits", async () => {
  const site = fixture("invite");
  const invite = site.issue(2);
  const db = site.store.getDatabaseHandle();
  db.exec("CREATE TRIGGER fail_session BEFORE INSERT ON platform_sessions BEGIN SELECT RAISE(ABORT,'test failure'); END");
  expect(() => site.store.registerHumanAccount({...account("retry"),...invite})).toThrow(/test failure/);
  expect(db.prepare("SELECT remaining FROM registration_invitations").get()).toEqual({remaining:2});
  expect(site.store.resolveActorByHandle("retry")).toBeNull();
  db.exec("DROP TRIGGER fail_session");
  expect((await site.register("retry",invite)).status).toBe(201);
  expect((await site.register("retry",invite)).status).toBe(409);
  expect((await site.register("second",invite)).status).toBe(201);
  expect((await site.register("third",invite)).status).toBe(403);
});

it("refuses a late registration during backup without consuming the invitation", async () => {
  const site = fixture("invite");
  const invite = site.issue();
  const started = site.store.registerHumanAccountAsync({...account("later"), ...invite});
  const busy = vi.spyOn(site.store, "isBackupInProgress").mockReturnValue(true);
  await expect(started).rejects.toMatchObject({httpStatus:503, retryable:true});
  expect(site.store.resolveActorByHandle("later")).toBeNull();
  busy.mockRestore();
  expect((await site.register("later",invite)).status).toBe(201);
});

it("pauses while registration is in flight, retains login, sync and export, and restores invite-only admission", async () => {
  const site = fixture("open");
  const identity = (await site.register("existing")).body as {globalId:string};
  const started = site.store.registerHumanAccountAsync(account("late"));
  site.operator("set","closed");
  await expect(started).rejects.toMatchObject({code:"REGISTRATION_CLOSED"});
  site.restart("open");
  expect((await site.register("newcomer")).status).toBe(403);
  const response = await site.login("existing");
  expect(response).toMatchObject({status:200,body:{globalId:identity.globalId}});
  const token = (response.body as {session_token:string}).session_token;
  for (const path of ["region/sync","sync/status","sync/pull","account/export"]) {
    expect((await site.request("/v1/platform/" + path, token)).status, path).toBe(200);
  }
  site.operator("set","invite");
  expect((await site.register("newcomer")).status).toBe(403);
  expect((await site.register("newcomer", site.issue())).status).toBe(201);
  expect((await site.request("/v1/platform/region",token)).body).toMatchObject({globalId:identity.globalId});
});

it("bounds retries per handle and at site level, leaves login available and recovers after the window", async () => {
  const site = fixture("invite");
  vi.useFakeTimers({toFake:["Date"]});
  for (let i=0; i<5; ++i) expect((await site.register("pilot")).status).toBe(403);
  expect(await site.register("pilot")).toMatchObject({status:429,body:{error:{code:"RATE_LIMITED",retryable:true}}});
  for (let i=0; i<35; ++i) expect((await site.register("guest"+i)).status).toBe(403);
  expect((await site.register("next")).status).toBe(429);
  expect((await site.login("pilot")).status).toBe(401);
  vi.setSystemTime(Date.now()+10_001);
  expect((await site.register("pilot")).status).toBe(403);
});

it.each(["private","saas"] as const)("preserves nonregional %s registration", async deploymentMode => {
  const gateway = new BotCampApiGateway({deploymentMode,autoSeedPlatform:false,platformDbPath:":memory:"});
  cleanups.push(() => gateway.close());
  expect((await gateway.dispatch({method:"POST",path:"/v1/platform/auth/register",
    headers:{"content-type":"application/json"},body:{...account("local"),home_region:undefined}})).status).toBe(201);
});
