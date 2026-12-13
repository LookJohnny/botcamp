import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CircleHubAction, CirclePolicy } from "../packages/contracts/src/index.js";
import { CircleGovernance } from "../services/api/src/circle-governance.js";
import { DistributionService } from "../services/api/src/distribution-service.js";

const policy: CirclePolicy = {
  template: "trade", region: "any", city: "", tags: ["保温杯"], admission: "open",
  fields: [{ name: "目标市场", match: "exact", required: true }],
  rules: "仅限采购与供应", kinds: ["demand", "supply"], autoMatch: true, moderate: true,
};
const settings = { policy, name: "外贸圈", description: "外贸供需", confirmed: true } as const;

const stores: DatabaseSync[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of stores.splice(0)) db.close();
});

function setup(admission: CirclePolicy["admission"] = "open") {
  const db = new DatabaseSync(":memory:");
  stores.push(db);
  db.exec(`
    CREATE TABLE platform_actors(actor_id TEXT PRIMARY KEY, handle TEXT UNIQUE, kind TEXT);
    INSERT INTO platform_actors VALUES ('a','alice','human'),('b','bob','human'),
      ('c','chai','human'),('d','dora','human'),('e','helper','bot');
    CREATE TABLE bc_actor_blocks(blocker_actor_id TEXT, blocked_actor_id TEXT);
    CREATE TABLE social_posts(post_id TEXT PRIMARY KEY);
  `);
  const distribution = new DistributionService({
    db, runInTransaction: fn => fn(),
    host: {
      getActorSnapshot: () => null, canViewerAccessChannel: () => false,
      isActorBlocked: () => false, isPostModeratedRemoved: () => false,
      createStewardBotActor: () => { throw new Error("No public steward for a managed circle"); },
      syncStewardBotPrompt: () => undefined, getPostRowSnapshot: () => null,
      getScreeningMatchedCount: () => 0, getPostUniqueRepliersCount: () => 0,
      getScreeningThreadIdForSession: () => null, listFollowingActorIds: () => new Set(),
    },
  });
  const cleanup = vi.fn();
  const service = new CircleGovernance(db, cleanup);
  const id = service.handle("a", { ...settings, kind: "create", policy: { ...policy, admission } });
  const confirm = { circleId: id, confirmed: true } as const;
  const act = (actor: string, kind: "join" | "leave" | "archive" | "acceptTransfer" | "cancelTransfer") =>
    service.handle(actor, { ...confirm, kind });
  const manage = (actor: string, kind: Extract<CircleHubAction, { handle: string }>["kind"], handle: string) =>
    service.handle(actor, { ...confirm, kind, handle });
  const view = (actor: string) => service.governance(actor, id);
  return { db, distribution, cleanup, service, id, confirm, act, manage, view };
}

const error = (httpStatus: number) => expect.objectContaining({ name: "BotCampApiError", httpStatus });

describe("Managed circle governance", () => {
  it("validates the full policy, creates distinct same-name circles and prevents stale overwrites", () => {
    const { service, id, distribution, confirm, db, act } = setup();
    const create = { ...settings, kind: "create" } as const;
    expect(distribution.resolveCircleRow(id)).toBeNull();
    const another = service.handle("b", create);
    expect(another).not.toBe(id);
    expect(service.canPost("a", another)).toBe(false);
    expect(() => service.handle("e", create)).toThrow(error(403));
    expect(() => service.handle("a", { ...create, confirmed: false } as unknown as CircleHubAction)).toThrow(error(400));
    const field = { name: "城市", required: false, match: "display" } as const;
    for (const patch of [
      { region: "only", city: "" }, { region: "only", city: "市" }, { tags: Array<string>(9).fill("产品") }, { kinds: [] },
      { fields: [field, field] }, { fields: [{ ...field, name: "__proto__" }] },
      { fields: [{ ...field, name: "toString" }] }, { autoMatch: 1 },
    ]) {
      expect(() => service.handle("a", { ...create, policy: { ...policy, ...patch } as CirclePolicy })).toThrow(error(400));
    }
    expect(db.prepare("SELECT count(*) n FROM dist_circles").get()?.n).toBe(2);
    const update = { ...settings, ...confirm, kind: "configure", version: 1, name: "杭州外贸" } as const;
    act("b", "join");
    expect(() => service.handle("b", update)).toThrow(error(403));
    service.handle("a", update);
    expect(() => service.handle("a", { ...update, name: "错误覆盖" })).toThrow(error(409));
    expect(db.prepare("SELECT title FROM dist_circles WHERE circle_id=?").get(id)?.title).toBe("杭州外贸");
  });

  it("preserves legacy fields and accepts same-name ranges and reciprocal links in either field order", () => {
    const { service, db, id, confirm } = setup();
    const stored = (circleId: string) => {
      const row = db.prepare("SELECT policy_json FROM circle_policies WHERE circle_id=?").get(circleId);
      return JSON.parse(String(row?.policy_json)) as CirclePolicy;
    };
    expect(stored(id)).toEqual(policy);
    const fields: CirclePolicy["fields"] = [
      { name: "月薪", match: "range", required: false },
      { name: "我能提供", match: "exact", required: true, counterpart: "我想学习" },
      { name: "我想学习", match: "display", required: true },
      { name: "本人年龄", match: "display", required: true },
      { name: "期望年龄", match: "range", required: true, counterpart: "本人年龄" },
    ];
    const create = service.handle("a", { ...settings, kind: "create", policy: { ...policy, fields } });
    expect(stored(create).fields).toEqual(fields);
    const reversed = [...fields].reverse();
    service.handle("a", { ...settings, ...confirm, kind: "configure", version: 1,
      policy: { ...policy, fields: reversed.map(f => f.counterpart ? { ...f, counterpart: " " + f.counterpart + " " } : f) },
    });
    expect(stored(id).fields).toEqual(reversed);
  });

  it("rejects invalid field links before creating a circle or updating the policy version", () => {
    const { service, db, id, confirm } = setup();
    const source = { name: "价格", match: "range", required: true, counterpart: "预算" } as const;
    const target = { name: "预算", match: "display", required: true } as const;
    const examples = [
      [source], [source, target, target], [source, { ...target, required: false }],
      [source, { ...target, match: "exact" }], [source, { ...target, counterpart: "价格" }],
      [source, { ...target, match: "range", counterpart: "另一项" }, { ...target, name: "另一项" }],
      [source, { ...target, match: "range", counterpart: "价格" }],
      [source, target, { ...source, name: "运费" }],
      [{ ...source, required: false }, target], [{ ...source, match: "prefer" }, target],
      [{ ...source, match: "display" }, target], [{ ...source, counterpart: "价格" }, target],
      [{ ...source, counterpart: "  " }, target], [{ ...source, counterpart: null }, target],
      [{ ...source, counterpart: 3 }, target],
    ];
    for (const fields of examples) {
      const next = { ...settings, policy: { ...policy, fields } as CirclePolicy };
      expect(() => service.handle("a", { ...next, kind: "create" })).toThrow(error(400));
      expect(() => service.handle("a", { ...next, ...confirm, kind: "configure", version: 1 })).toThrow(error(400));
    }
    expect(db.prepare("SELECT circle_id,version FROM circle_policies").all()).toEqual([{ circle_id: id, version: 1 }]);
    expect(service.governance("a", id).audit.map(record => record.action)).toEqual(["create"]);
  });

  it("keeps requests private, allows withdrawal, and applies each review once", () => {
    const { service, id, act, view, manage } = setup("review");
    act("b", "join");
    act("b", "join");
    expect(view("a").pending).toEqual(["bob"]);
    expect(service.canPost("b", id)).toBe(false);
    expect(() => view("b")).toThrow(error(403));
    expect(() => manage("b", "approve", "bob")).toThrow(error(403));
    act("b", "leave");
    expect(view("a").pending).toEqual([]);
    act("b", "join");
    manage("a", "approve", "@bob");
    expect(() => manage("a", "approve", "bob")).toThrow(error(409));
    act("c", "join");
    expect(view("b")).toEqual({ members: [], audit: [], removed: [], invited: [], pending: [] });
    expect(service.canPost("b", id)).toBe(true);
    manage("a", "promote", "bob");
    expect(view("b").pending).toEqual(["chai"]);
    manage("b", "reject", "chai");
    expect(view("b").pending).toEqual([]);
    expect(service.canPost("c", id)).toBe(false);
    expect(view("a").audit[0]).toMatchObject({ operator: "bob", target: "chai", action: "reject" });
  });

  it("requires an active invitation and revokes outstanding invitations on demotion", () => {
    const { act, manage, view, db } = setup("invite");
    expect(() => act("b", "join")).toThrow(error(403));
    expect(() => manage("a", "invite", "helper")).toThrow(error(404));
    db.exec("INSERT INTO bc_actor_blocks VALUES ('d','a')");
    expect(() => manage("a", "invite", "dora")).toThrow(error(403));
    manage("a", "invite", "bob");
    act("b", "leave");
    expect(view("a").invited).toEqual([]);
    manage("a", "invite", "bob");
    act("b", "join");
    manage("a", "promote", "bob");
    manage("b", "invite", "chai");
    manage("b", "revokeInvite", "chai");
    expect(() => act("c", "join")).toThrow(error(403));
    manage("b", "invite", "chai");
    manage("a", "demote", "bob");
    expect(() => act("c", "join")).toThrow(error(403));
    expect(() => manage("b", "invite", "chai")).toThrow(error(403));
    expect(view("a").invited).toEqual([]);
  });

  it("preserves mutes across rejoining and removes access without reusing membership grants", () => {
    const { act, manage, service, id, db, cleanup, view } = setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    const joined = () => String(db.prepare("SELECT joined_at FROM dist_circle_members WHERE actor_id='c'").get()?.joined_at);
    act("b", "join");
    act("c", "join");
    const initial = joined();
    manage("a", "promote", "bob");
    expect(() => manage("b", "remove", "alice")).toThrow(error(403));
    expect(() => manage("b", "promote", "chai")).toThrow(error(403));
    manage("b", "mute", "chai");
    act("c", "leave");
    act("c", "join");
    expect(joined() > initial).toBe(true);
    expect(service.canPost("c", id)).toBe(false);
    manage("b", "unmute", "chai");
    expect(service.canPost("c", id)).toBe(true);
    manage("b", "remove", "chai");
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(cleanup).toHaveBeenLastCalledWith(id, "c");
    expect(view("a").removed).toEqual(["chai"]);
    expect(() => view("c")).toThrow(error(403));
    expect(() => act("c", "join")).toThrow(error(403));
    manage("a", "restore", "chai");
    expect(service.canPost("c", id)).toBe(false);
    act("c", "join");
    expect(service.canPost("c", id)).toBe(true);
    expect(db.prepare("SELECT member_count n FROM dist_circles").get()?.n).toBe(3);
  });

  it("requires both parties to transfer ownership and invalidates departed or muted targets", () => {
    const { act, manage, db, view } = setup();
    act("b", "join");
    act("c", "join");
    manage("a", "transfer", "bob");
    expect(view("b").transferTo).toBe("bob");
    expect(view("c").transferTo).toBeUndefined();
    expect(() => manage("a", "transfer", "chai")).toThrow(error(409));
    expect(() => act("a", "leave")).toThrow(error(409));
    expect(() => act("a", "acceptTransfer")).toThrow(error(403));
    expect(() => act("c", "acceptTransfer")).toThrow(error(403));
    act("b", "cancelTransfer");
    manage("a", "transfer", "chai");
    act("c", "leave");
    expect(view("a").transferTo).toBeUndefined();
    manage("a", "transfer", "bob");
    manage("a", "mute", "bob");
    expect(() => act("b", "acceptTransfer")).toThrow(error(409));
    manage("a", "unmute", "bob");
    manage("a", "transfer", "bob");
    act("b", "acceptTransfer");
    expect(db.prepare("SELECT creator_actor_id FROM dist_circles").get()?.creator_actor_id).toBe("b");
    expect(view("b").members.filter(m => m.role === "founder").map(m => m.handle)).toEqual(["bob"]);
    expect(() => act("a", "archive")).toThrow(error(403));
    act("a", "leave");
    expect(() => act("b", "leave")).toThrow(error(409));
  });

  it("archives read-only with no pending requests, allowing members to leave", () => {
    const { act, manage, view, service, id } = setup();
    act("b", "join");
    manage("a", "invite", "chai");
    act("a", "archive");
    expect(view("a").invited).toEqual([]);
    expect(service.canPost("a", id)).toBe(false);
    expect(() => act("c", "join")).toThrow(error(409));
    expect(() => manage("a", "promote", "bob")).toThrow(error(409));
    act("b", "leave");
    expect(view("a").members).toHaveLength(1);
  });
});
