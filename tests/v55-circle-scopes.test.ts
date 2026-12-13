import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { changeShelf, emptyShelf, type V55IntentInput, type V55Sharing } from "../packages/contracts/src/index.js";
import { V55Discovery } from "../services/api/src/a2a/v55-discovery.js";
import { V55Collaboration } from "../services/api/src/a2a/v55-projects.js";
import type { PlatformStore } from "../services/api/src/platform-store.js";

const day = 86_400_000;
let db: DatabaseSync;
afterEach(() => db.close());

function setup() {
  db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE dist_circles (circle_id TEXT PRIMARY KEY, manifesto TEXT, steward_rules_zh TEXT,
      steward_blacklist_json TEXT, steward_custom_blacklist_json TEXT);
    INSERT INTO dist_circles VALUES ('hz','','','',''),('sh','','','','');
    CREATE TABLE dist_circle_members (circle_id TEXT, actor_id TEXT, joined_at TEXT);
    INSERT INTO dist_circle_members VALUES ('hz','a','1'),('hz','b','2'),('hz','c','3'),('sh','a','4'),('sh','b','5');
    CREATE TABLE platform_actors (actor_id TEXT PRIMARY KEY, handle TEXT, display_name TEXT, kind TEXT);
    INSERT INTO platform_actors VALUES ('b','beta','乙','human'),('x','outsider','外','human');
  `);
  let now = Date.now();
  const clock = () => now;
  const service = new V55Discovery(db, clock);
  function input(owner: string, circleId?: string, share: Partial<V55Sharing> = {}): V55IntentInput {
    const host = owner === "a";
    return {
      ...(circleId ? { circleId } : {}),
      alias: owner, goal: "共同办活动", offers: [host ? "活动场地" : "活动组织"],
      needs: [host ? "活动组织" : "活动场地"], term: "short", modes: ["project"], availability: "本周六",
      confirmed: true, sharing: {
        audience: "members", relay: ["offers", "needs", "availability"], prechat: true,
        identity: "alias", expiresAt: new Date(now + day * 30).toISOString(), ...share,
      },
    };
  }
  function publish(circle: string) {
    for (const owner of ["a","b"]) service.save(owner, input(owner, circle));
    const op = service.list("a", { circleId: circle }).opportunities[0];
    if (!op) throw Error("Missing scoped match");
    return op;
  }
  return { service, clock, input, publish, advance: (ms: number) => { now += ms; } };
}

describe("Circle ownership of V55 opportunities", () => {
  it("requires an exact scope even when both people belong to both circles", () => {
    const { service, input } = setup();
    const old = service.save("a", input("a", undefined, { audience: "circle", target: "hz" }));
    expect(old.circleId).toBe("hz");
    service.save("b", input("b"));
    service.save("b", input("b", "sh"));
    expect(service.list("a").opportunities).toHaveLength(0);
    service.save("b", input("b", "hz"));
    expect(service.list("a", {circleId:"hz"}).opportunities).toMatchObject([{ circleId: "hz" }]);
    expect(service.list("a", {circleId:"sh"}).opportunities).toEqual([]);
    expect(() => service.save("a", input("a", "hz", { audience:"circle", target:"sh" }))).toThrow();
    expect(() => service.save("a", {...old, circleId:"sh", sharing:input("a").sharing})).toThrow();
    expect(() => service.save("a", input("a", "hz"), "sh")).toThrow();
    expect(() => service.remove("a",old.intentId,"sh")).toThrow();
    expect(service.list("a", {circleId:"hz"}).intents).toHaveLength(1);
  });

  it("binds the cursor to its account and circle, and keeps the general public feed separate", () => {
    const { service, input } = setup();
    for (const circle of ["hz", "sh", undefined]) {
      service.save("b", input("b",circle,{ audience:"public" }));
    }
    service.save("c",input("c","hz",{ audience:"public" }));
    const page = service.list("a", {circleId:"hz",limit:1});
    const cursor = page.nextCursor;
    expect(cursor).toBeTruthy();
    expect(page.publicIntents).toMatchObject([{circleId:"hz"}]);
    const more = service.list("a", {circleId:"hz",limit:1,cursor});
    expect(more.publicIntents[0]?.alias).not.toBe(page.publicIntents[0]?.alias);
    expect(more.nextCursor).toBeNull();
    expect(() => service.list("a", {circleId:"sh",cursor})).toThrow();
    expect(() => service.list("b", {circleId:"hz",cursor})).toThrow();
    expect(() => service.list("a", {cursor})).toThrow();
    expect(() => service.list("x", {circleId:"hz"})).toThrow();
    expect(service.list("x").publicIntents).toHaveLength(1);
    expect(service.list("x").publicIntents[0]?.circleId).toBeUndefined();
  });

  it("limits personal sharing to members and invalidates old recipient grants on rejoining", () => {
    const { service, input } = setup();
    expect(() => service.save("a",input("a","hz",{audience:"person",target:"outsider"}))).toThrow();
    service.save("a",input("a","hz",{audience:"person",target:"beta"}));
    for (const actor of ["b","c"]) service.save(actor,input(actor,"hz"));
    expect(service.list("a").opportunities).toMatchObject([{peer:{alias:"b"}}]);
    db.exec("UPDATE dist_circle_members SET joined_at='999' WHERE actor_id='b'");
    service.save("b",input("b","hz"));
    expect(service.list("a").opportunities).toEqual([]);
  });

  it("applies membership, mute, archive and steward policy even to stored IDs and public cards", () => {
    const { service, input, publish } = setup();
    db.exec(`CREATE TABLE circle_policies(circle_id TEXT PRIMARY KEY, archived INTEGER, version INTEGER);
      INSERT INTO circle_policies VALUES ('hz',0,1);
      CREATE TABLE circle_sanctions(circle_id TEXT,actor_id TEXT, muted INTEGER,removed INTEGER);`);
    const op = publish("hz");
    service.save("b",input("b","hz",{ audience:"public" }));
    db.exec("INSERT INTO circle_sanctions VALUES ('hz','b',1,0)");
    expect(() => service.save("b",input("b","hz"))).toThrow();
    expect(() => service.resolve("a",op.opportunityId)).toThrow();
    expect(service.list("a",{circleId:"hz"}).publicIntents).toEqual([]);
    expect(service.list("b",{circleId:"hz"}).opportunities).toEqual([]);
    db.exec("UPDATE circle_sanctions SET muted=0,removed=1");
    expect(() => service.list("b",{circleId:"hz"})).toThrow();
    db.exec("DELETE FROM circle_sanctions; UPDATE circle_policies SET version=2");
    expect(service.list("a",{circleId:"hz"}).publicIntents).toEqual([]);
    expect(() => service.resolve("a",op.opportunityId)).toThrow();
    db.exec("UPDATE circle_policies SET archived=1");
    expect(() => service.list("a",{circleId:"hz"})).toThrow();
    expect(() => service.save("a",input("a","hz"))).toThrow();
  });

  it("isolates partner identifiers, negative feedback and busy retries while honoring an account block", () => {
    const { service, publish, advance } = setup();
    const hz = publish("hz");
    const sh = publish("sh");
    expect(hz.peerKey).not.toBe(sh.peerKey);
    expect(service.list("a").opportunities).toHaveLength(2);
    expect(() => service.feedback("a",hz.opportunityId,"busy","sh")).toThrow();
    service.feedback("a",hz.opportunityId,"busy","hz");
    expect(service.list("a").opportunities).toEqual([sh]);
    advance(7*day);
    service.resumeDue();
    expect(service.list("a").opportunities).toHaveLength(2);
    service.feedback("a",hz.opportunityId,"direction");
    expect(service.list("a").opportunities).toEqual([sh]);
    service.feedback("b",sh.opportunityId,"block");
    expect(service.list("a").opportunities).toEqual([]);
  });

  it("prevents another circle's hot tokens from consuming all 200 ranking slots", () => {
    const { service, input } = setup();
    for (let n=0;n<250;n++) service.save("b",{ ...input("b","sh"), alias: "上海"+n });
    service.save("b",input("b","hz"));
    service.save("a",input("a","hz"));
    expect(service.list("a").opportunities).toMatchObject([{circleId:"hz"}]);
    expect(service.metrics().lastRanked).toBe(1);
  });

  it("migrates explicit legacy targets, keeps valid opportunities, discards mixed pairs and preserves quota", () => {
    const { service, clock, input } = setup();
    for (const owner of ["a","b"]) service.save(owner,input(owner,undefined,{ audience:"circle",target:"hz" }));
    const id = service.list("a").opportunities[0]?.opportunityId ?? "";
    const free = service.save("c",input("c"));
    const count = service.metrics().prechatParticipants;
    db.prepare(`INSERT INTO v55_discovery_pairs SELECT 'mixed',a,?,a_owner,'c',mode,status,score,updated,''
      FROM v55_discovery_pairs WHERE id=?`).run(free.intentId,id);
    db.exec(`
      INSERT INTO v55_discovery_retry VALUES ('mixed',0);
      UPDATE v55_discovery_intents SET payload=json_remove(payload,'$.circleId');
      DROP TRIGGER IF EXISTS v55_member_exit;
      DROP INDEX v55_feed; DROP INDEX v55_scope_owner; DROP INDEX v55_scope_a; DROP INDEX v55_scope_b;
      DROP INDEX v55_recommendable_terms;
      ALTER TABLE v55_discovery_intents DROP COLUMN circle_id;
      ALTER TABLE v55_discovery_pairs DROP COLUMN circle_id;
      ALTER TABLE v55_discovery_terms DROP COLUMN circle_id;
      DROP TABLE v55_discovery_feedback;
      CREATE TABLE v55_discovery_feedback(owner TEXT,peer TEXT,reason TEXT,mode TEXT,until_ms INTEGER,
        PRIMARY KEY(owner,peer,reason,mode));
      INSERT INTO v55_discovery_feedback VALUES ('a','c','direction','project',9999999999999);
    `);
    const upgraded = new V55Discovery(db,clock);
    expect(upgraded.resolve("a",id).opportunity.circleId).toBe("hz");
    expect(upgraded.metrics().prechatParticipants).toBe(count);
    expect(upgraded.list("a").opportunities).toHaveLength(1);
    expect(db.prepare("SELECT 1 FROM v55_discovery_retry WHERE id='mixed'").get()).toBeUndefined();
    expect(upgraded.list("c",{circleId:null}).intents).toHaveLength(1);
    expect(upgraded.save("a",input("a",undefined,{ audience:"circle",target:"hz" })).intentId)
      .toBe(upgraded.list("a").intents[0]?.intentId);
    expect(upgraded.list("a").intents).toHaveLength(1);
  });

  it("filters room actions and links, ending invitations on exit and keeping accepted collaborations", () => {
    const { input } = setup();
    const store = {
      getDatabaseHandle: () => db,
      isBlockedEitherDirection: () => false,
      runAtomicTransaction: (fn: () => void) => fn(),
      v55Execution: { listDevices: () => [], listBots: () => [] },
    };
    const service = new V55Collaboration(store as unknown as PlatformStore);
    for (const circleId of ["hz","sh"]) {
      for (const owner of ["a","b"]) service.act(owner,{kind:"save", intent:input(owner,circleId)}, circleId);
      const opportunityId = service.home("a",undefined,circleId).discovery.opportunities[0]?.opportunityId;
      service.act("a",{kind:"invite", opportunityId,text:"欢迎"},circleId);
    }
    expect(service.home("a").discovery.intents).toEqual([]);
    expect(service.home("a").discovery.opportunities).toEqual([]);
    expect(service.links("b","hz")).toMatchObject([{circleId:"hz"}]);
    expect(service.home("b",undefined,"sh").projects).toMatchObject([{circleId:"sh"}]);
    const projectId = service.links("b","sh")[0]?.id;
    expect(() => service.act("b",{kind:"accept",projectId},"hz")).toThrow();
    service.act("b",{kind:"accept",projectId},"sh");
    db.exec("DELETE FROM dist_circle_members WHERE actor_id='b'");
    expect(service.links("a","hz")).toEqual([]);
    expect(service.home("b").projects).toMatchObject([{circleId:"sh",sourceAvailable:false}]);
    expect(() => service.home("b",undefined,"sh")).toThrow();
  });

  it("drops derived state on exit or policy change without erasing authors' goals or unrelated circles", () => {
    const { publish, clock, input } = setup();
    db.exec(`CREATE TABLE circle_policies(circle_id TEXT PRIMARY KEY, archived INTEGER, version INTEGER);
      INSERT INTO circle_policies VALUES ('hz',0,1);`);
    const live = new V55Discovery(db,clock);
    const hz = publish("hz");
    const sh = publish("sh");
    db.prepare("INSERT INTO v55_discovery_retry VALUES (?,0)").run(hz.opportunityId);
    db.exec("DELETE FROM dist_circle_members WHERE actor_id='a' AND circle_id='hz'");
    expect(db.prepare("SELECT id FROM v55_discovery_retry").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM v55_discovery_terms WHERE intent=?").get(hz.intentId)).toBeUndefined();
    expect(() => live.resolve("b",hz.opportunityId)).toThrow();
    expect(live.resolve("a",sh.opportunityId).opportunity).toEqual(sh);
    // Rejoining even with a recycled timestamp must not resurrect sharing.
    db.exec("INSERT INTO dist_circle_members VALUES ('hz','a','1')");
    const restored = live.list("a",{circleId:"hz"});
    expect(restored.opportunities).toHaveLength(0);
    expect(restored.intents[0]?.sharingNotice).toContain("暂停");
    live.save("a", { ...input("a","hz"), intentId:hz.intentId, version:1 });
    expect(live.list("a",{circleId:"hz"}).opportunities).toHaveLength(1);
    db.exec("UPDATE circle_policies SET version=version+1 WHERE circle_id='hz'");
    expect(db.prepare("SELECT 1 FROM v55_discovery_terms WHERE circle_id='hz'").get()).toBeUndefined();
    expect(live.list("a",{circleId:"hz"}).opportunities).toHaveLength(0);
    expect(live.list("a",{circleId:"sh"}).opportunities).toEqual([sh]);
  });

  it("keeps local drafts independent when IDs collide across circles", () => {
    setup();
    const goal = {id:"draft",original:"",goal:"",offers:"",needs:"",alias:"",availability:"",proof:"",
      modes:[],term:"short" as const};
    let shelf = emptyShelf();
    for (const circleId of ["hz","sh"]) shelf=changeShelf(shelf,{kind:"goal",goal:{...goal,circleId}});
    expect(shelf.goals).toHaveLength(2);
    expect(changeShelf(shelf,{kind:"deleteGoal",id:goal.id,circleId:"hz"}).goals).toEqual([{...goal,circleId:"sh"}]);
  });
});
