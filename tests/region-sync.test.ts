import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";

let gateway: BotCampApiGateway | undefined;
afterEach(() => {
  gateway?.close();
  gateway = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function fixture() {
  vi.useFakeTimers();
  gateway = new BotCampApiGateway({
    platformDbPath: ":memory:", cleanWorkspaceBootstrap: true, autoSeedPlatform: false,
    regionConfig: {region:"cn",admission:"open",peerUrl:"https://us.invalid",secret:randomBytes(32).toString("hex")},
  });
  const store = gateway.platformStore;
  const account = store.registerHumanAccount({
    handle:"sync_reader",home_region:"cn",display_name:"Reader",password:"fixture-2026-Sync!",
  });
  const owner = account.actor.actor_id;
  const db = store.getDatabaseHandle();
  const service = gateway.regions;
  if (!service) throw Error("Missing regional service");
  const {globalId} = service.identity(owner);
  // Synthetic bilateral membership. Real handshakes and receipts run separately
  // in region-projects.test.ts. Freeze the clock to exercise tied timestamps.
  const projectId = "cn:" + randomUUID();
  db.prepare(`INSERT INTO region_projects(id,owner,local,peer,title,host,state,updated)
    VALUES (?,?,?,?,?,1,'active',?)`).run(projectId,owner,globalId,"us:"+randomUUID(),"Chat",Date.now());
  const sync = (cursor?: string, input?: object) => service.sync(owner,cursor,input);
  const send = (i: number) => sync(undefined,{kind:"message",projectId,consentTo:"us",text:"body-"+i,requestId:"m-"+i});
  return {owner,store,db,service,projectId,sync,send,globalId,token:account.session_token};
}

it("uses bounded SQL and pages ties in both directions of the delivery log without mutating the database",async()=>{
  const {service,owner,db,projectId,sync,send,globalId} = await fixture();
  for (let i = 0; i < 57; ++i) await send(i);
  const prepare = vi.spyOn(db,"prepare");
  const snapshot = await sync();
  if (snapshot.mode !== "snapshot") throw Error("Expected snapshot");
  const latest = snapshot.projects[0];
  if (!latest?.before) throw Error("Expected a history anchor");
  expect(latest.messages).toHaveLength(50);
  expect(latest.before).toBe(latest.messages[0]?.id);
  expect(prepare.mock.calls.filter(([sql]) => sql.includes("FROM region_messages"))).toHaveLength(1);
  expect(prepare.mock.calls.filter(([sql]) => sql.includes("FROM region_outbox"))).toHaveLength(1);
  const legacy = (await service.request(owner)).projects[0];
  expect(legacy?.messages).toHaveLength(57);
  expect(legacy).not.toHaveProperty("before");
  db.exec("PRAGMA query_only=ON");
  prepare.mockClear();
  const idle = await sync(snapshot.cursor);
  expect(idle).toEqual({mode:"unchanged",region:"cn",globalId,cursor:snapshot.cursor});
  expect(JSON.stringify(idle)).not.toContain("body-");
  expect(prepare.mock.calls.some(([sql]) => /region_(messages|outbox|work_rounds|suggestions)/.test(sql))).toBe(false);
  const older = service.messages(owner,projectId,latest.before,4);
  if (!older.before) throw Error("Missing page anchor");
  const first = service.messages(owner,projectId,older.before,4);
  expect(first.before).toBeNull();
  expect([...first.messages,...older.messages,...latest.messages]).toEqual(legacy?.messages);
  expect(first.messages.map(m => m.text)).toEqual(["body-0","body-1","body-2"]);
  expect(service.messages(owner,projectId,undefined,100).messages).toEqual(legacy?.messages);
  db.exec("PRAGMA query_only=OFF");
  const status = db.prepare("UPDATE region_outbox SET state='delivered',done=1 WHERE seq=20");
  status.run();
  const ack = await sync(snapshot.cursor);
  if (ack.mode !== "delta") throw Error("Expected receipt delta");
  expect(ack.projects[0]?.messages[12]).toMatchObject({text:"body-19",status:"delivered"});
  expect(ack.projects[0]?.delivery).toBe("pending");
});

it("keeps ordered target lists and account-scoped revision snapshots equivalent to the legacy reads",async()=>{
  const {store,service,owner,projectId,sync} = await fixture();
  const other = store.registerHumanAccount({
    handle:"empty_reader",home_region:"cn",display_name:"Other",password:"fixture-Other-2026!",
  }).actor.actor_id;
  service.identity(other);
  const empty = await service.sync(other);
  expect(empty).toMatchObject({mode:"snapshot",projectIds:[],projects:[],devices:[],bots:[]});
  expect(await service.sync(other,empty.cursor)).toMatchObject({mode:"unchanged"});
  const bot = (ownerActorId:string,displayName:string) => store.createBotActor({
    ownerActorId,displayName,botEngine:"local_oar",oarRuntimeFamily:"codex",
    systemPrompt:"private",a2aCardVisibility:"private",
  });
  const device = (ownerActorId:string) => store.exchangeRunnerPairCode({
    shortCode:store.createRunnerPairIntent({ownerActorId}).short_code,
  }).device_id;
  bot(other,"Other");
  device(other);
  bot(owner,"First");
  bot(owner,"Second");
  const first = device(owner), second = device(owner);
  const execution = store.v55Execution;
  const expected = () => ({devices:execution.listDevices(owner),bots:execution.listBots(owner)});
  vi.setSystemTime(Date.now()+60_000);
  execution.notePoll(second);
  const targets = expected();
  const snapshot = await sync(undefined,{kind:"publish",alias:"Owner",summary:"Profile",consentTo:"us"});
  expect(snapshot).toMatchObject({mode:"snapshot",projectIds:[projectId],profile:{alias:"Owner"},...targets});
  expect(execution.listTargets(owner)).toEqual(targets);
  expect(targets.devices).toHaveLength(2);
  expect(targets.bots).toHaveLength(2);
  expect(targets.devices.find(d=>d.device_id===first)?.online).toBe(false);
  expect(targets.devices.find(d=>d.device_id===second)?.online).toBe(true);
  expect(await sync(snapshot.cursor)).toMatchObject({mode:"unchanged"});
  store.revokePairedDeviceCredential({deviceId:first});
  const delta = await sync(snapshot.cursor);
  expect(delta).toMatchObject({mode:"delta",projects:[],...expected()});
  expect((await service.request(owner)).devices).toEqual(expected().devices);
  expect(await sync(delta.cursor,{kind:"unpublish"})).toMatchObject({mode:"delta",profile:null,projects:[]});
});

it("rolls back dispatch, queue, decisions, revisions and retry keys on an outbound insert failure",async()=>{
  const {service,owner,db,projectId,sync,send} = await fixture();
  const first = await send(1);
  const message = {kind:"message",projectId,consentTo:"us",text:"body-1",requestId:"retry"};
  // A real storage error after the queue insert. Neither a retry key nor an
  // unfillable FIFO gap can survive the failed transaction.
  db.exec("CREATE UNIQUE INDEX fail_duplicate_body ON region_messages(body)");
  await expect(service.request(owner,message)).rejects.toThrow(/unique/i);
  db.exec("DROP INDEX fail_duplicate_body");
  expect(await sync(first.cursor)).toMatchObject({mode:"unchanged"});
  for (const table of ["region_outbox","region_requests","region_decisions","region_messages","region_dispatch"]) {
    expect(db.prepare("SELECT count(*) AS n FROM "+table).get()?.n).toBe(1);
  }
  const second = await service.request(owner,message);
  expect(second.projects[0]?.messages).toHaveLength(2);
  expect(await service.request(owner,message)).toEqual(second);
  await expect(service.request(owner,{...message,text:"other"})).rejects.toMatchObject({httpStatus:409});
  expect(db.prepare("SELECT seq FROM region_outbox ORDER BY seq").all()).toEqual([{seq:1},{seq:2}]);
  for (const table of ["region_requests","region_decisions","region_messages","region_dispatch"]) {
    expect(db.prepare("SELECT count(*) AS n FROM "+table).get()?.n).toBe(2);
  }
});

it.each(["expiry","revocation"])("ignores rolled-back changes and redacts work on grant %s without writing during a backup",async reason=>{
  const {service,store,owner,db,projectId,sync} = await fixture();
  const snapshot = await sync(undefined,{kind:"propose",projectId,round:0,goal:"Goal",consentTo:"us"});
  expect(snapshot).toMatchObject({projects:[{work:{phase:"proposal"}}]});
  if (!gateway) throw Error("Missing gateway");
  const hub = gateway.platformEvents;
  const since = hub.getLatestSeq();
  const flush = vi.spyOn(service.relay,"flush").mockResolvedValue(undefined);
  await service.pump();
  const updates = (actor:string) => hub.getEventsSince(since,actor).filter(e=>e.type==="region.updated");
  expect(updates(owner)).toMatchObject([{actor_handle:null,payload:{}}]);
  expect(updates("not-the-owner")).toEqual([]);
  expect(() => store.runAtomicTransaction(() => {
    db.prepare("UPDATE region_projects SET title='rolled back' WHERE id=?").run(projectId);
    throw Error("rollback");
  })).toThrow("rollback");
  db.prepare("UPDATE region_outbox SET attempts=2,retry_after=100").run();
  db.prepare("UPDATE region_work_rounds SET state=state,due=1").run();
  await service.pump();
  expect(updates(owner)).toHaveLength(1);
  expect(await sync(snapshot.cursor)).toMatchObject({mode:"unchanged"});
  const bot = store.createBotActor({ownerActorId:owner,displayName:"Bot",botEngine:"local_oar",
    oarRuntimeFamily:"codex",systemPrompt:"private",a2aCardVisibility:"private"});
  const device = store.exchangeRunnerPairCode({shortCode:store.createRunnerPairIntent({ownerActorId:owner}).short_code});
  const meta = await sync(snapshot.cursor);
  expect(meta).toMatchObject({mode:"delta",projects:[],devices:[{device_id:device.device_id}],bots:[{actor_id:bot.actor_id}]});
  const granted = await sync(meta.cursor,{kind:"grant",projectId,round:1,botId:bot.actor_id,
    deviceId:device.device_id,consentTo:"us"});
  expect(granted).toMatchObject({projects:[{work:{myGranted:true}}]});
  if (reason === "revocation") store.revokePairedDeviceCredential({deviceId:device.device_id});
  else vi.setSystemTime(Date.now()+3_700_000);
  vi.spyOn(store,"isBackupInProgress").mockReturnValue(true);
  flush.mockClear();
  db.exec("PRAGMA query_only=ON");
  await service.pump();
  expect(flush).not.toHaveBeenCalled();
  const delta = await sync(granted.cursor);
  const closed = {projects:[{work:{phase:"stopped",draft:null,myGranted:false}}]};
  expect(delta).toMatchObject({mode:"delta",...closed});
  expect(await sync()).toMatchObject({mode:"snapshot",...closed});
  expect(await sync(delta.cursor)).toMatchObject({mode:"unchanged"});
  expect(await service.request(owner)).toMatchObject(closed);
  db.exec("PRAGMA query_only=OFF");
  expect(db.prepare("SELECT count(*) AS n FROM region_dispatch").get()?.n).toBe(2);
});

it("authenticates idle reads without a last-seen write during backup and still enforces revocation",async()=>{
  const {store,token,db} = await fixture();
  if (!gateway) throw Error("Missing gateway");
  const api = gateway;
  const read = () => api.dispatch({method:"GET",path:"/v1/platform/region/sync",
    headers:{authorization:"Bearer "+token}});
  const lastSeen = () => db.prepare("SELECT last_seen_at FROM platform_sessions WHERE session_token=?")
    .get(token)?.last_seen_at;
  const before = lastSeen();
  vi.setSystemTime(Date.now()+360_000);
  const backup = vi.spyOn(store,"isBackupInProgress").mockReturnValue(true);
  db.exec("PRAGMA query_only=ON");
  expect((await read()).status).toBe(200);
  expect(lastSeen()).toBe(before);
  db.exec("PRAGMA query_only=OFF");
  backup.mockReturnValue(false);
  expect((await read()).status).toBe(200);
  expect(lastSeen()).not.toBe(before);
  store.revokeSessionToken(token);
  backup.mockReturnValue(true);
  expect((await read()).status).toBe(401);
});

it("rechecks the human session after a remote query and does not release cards after revocation",async()=>{
  const {service,store,token} = await fixture();
  vi.spyOn(service.relay,"query").mockImplementation(async () => {
    store.revokeSessionToken(token);
    return {cards:[{globalId:"us:"+randomUUID(),alias:"private-card",summary:""}]};
  });
  if (!gateway) throw Error("Missing gateway");
  const result = await gateway.dispatch({
    path:"/v1/platform/region/sync",method:"POST",
    headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:{kind:"search",query:"",consentTo:"us"},
  });
  expect(result.status).toBe(401);
  expect(JSON.stringify(result.body)).not.toContain("private-card");
});

it("rejects regional writes during a backup before recording an owner decision, then accepts the original request once",async()=>{
  const {store,db,token,send,projectId} = await fixture();
  const pause = vi.spyOn(store,"isBackupInProgress").mockReturnValue(true);
  const message = {kind:"message",projectId,consentTo:"us",text:"body-1",requestId:"m-1"};
  if (!gateway) throw Error("Missing gateway");
  for (const path of ["/v1/platform/region","/v1/platform/region/sync"]) {
    const result = await gateway.dispatch({
      path,method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
      body:message,
    });
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({error:{retryable:true}});
  }
  for (const table of ["region_outbox","region_requests","region_messages","region_decisions"]) {
    expect(db.prepare("SELECT count(*) AS n FROM "+table).get()?.n).toBe(0);
  }
  pause.mockReturnValue(false);
  await send(1);
  expect(db.prepare("SELECT count(*) AS n FROM region_messages").get()?.n).toBe(1);
});
