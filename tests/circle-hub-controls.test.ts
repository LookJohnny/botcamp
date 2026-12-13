import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import type { CircleDraft, CircleHubAction, CirclePolicy } from "../packages/contracts/src/index.js";

let store: PlatformStore;
let founder: string;
let supplier: string;
let buyer: string;
let reviewer: string;

const policy: CirclePolicy = {
  template: "trade", admission: "open", region: "any", city: "", tags: ["家居"],
  fields: [{ name: "品类", required: true, match: "exact" }],
  kinds: ["supply", "demand"], autoMatch: true, moderate: true, rules: "禁用词：代刷流量。",
};
const supply: CircleDraft = {
  kind: "supply", city: "杭州", fields: { 品类: "保温杯" }, title: "杭州工厂可提供不锈钢保温杯",
  body: "支持按样定制包装，可提供样品，起订五百件。",
};
const demand: CircleDraft = {
  kind: "demand", city: "上海", fields: { 品类: "保温杯" }, title: "采购不锈钢保温杯",
  body: "上海采购五千件，需要定制包装，十天内寄样。",
};
const run = (actor: string, action: CircleHubAction) => store.circleHub(actor, action);
const denied = expect.objectContaining({ httpStatus: 403 });
const missing = expect.objectContaining({ httpStatus: 404 });

beforeEach(() => {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "TestFixtureOnly-034!",
  }).actor.actor_id;
  founder = register("hub_founder");
  supplier = register("hub_supplier");
  buyer = register("hub_buyer");
  reviewer = register("hub_reviewer");
});
afterEach(() => store?.close());

function circle() {
  const result = run(founder, { kind: "create", confirmed: true, policy, name: "家居外贸圈", description: "供需对接" });
  if (!result.circle) throw new Error("Expected a circle");
  const circleId = result.circle.id;
  const scope = { circleId, confirmed: true } as const;
  const view = (actor: string) => run(actor, { circleId, kind: "view" });
  const publish = (actor: string, draft: CircleDraft) => {
    const home = run(actor, { ...scope, kind: "publish", draft });
    const card = home.listings.find(c => c.mine && c.title === draft.title);
    if (!card) throw new Error("Expected an author-visible listing");
    return card;
  };
  for (const actor of [supplier, buyer, reviewer]) run(actor, { ...scope, kind: "join" });
  return { scope, view, publish };
}

describe("CircleHub controls in the shared platform store", () => {
  it("keeps held content private until approval and removes reports, recommendations and contacts on takedown", () => {
    const { view, publish, scope } = circle();
    publish(buyer, demand);
    const card = publish(supplier, { ...supply, body: supply.body + "另附代刷流量。" });
    const post = { ...scope, listingId: card.id };
    expect(card.state).toBe("held");
    expect(view(buyer).listings.map(p => p.id)).not.toContain(card.id);
    expect(view(founder).stats).toMatchObject({ held: 1, matches: 0 });
    expect(() => run(reviewer, { ...post, kind: "release" })).toThrow(missing);
    run(founder, { ...scope, kind: "promote", handle: "hub_reviewer" });
    run(reviewer, { ...post, kind: "release" });
    run(reviewer, { ...post, kind: "pin" });
    run(reviewer, { ...post, kind: "feature" });
    expect(view(buyer).listings[0]).toMatchObject({ id: card.id, pinned: true, featured: true, state: "active" });
    expect(view(buyer).notices).toMatchObject([{ listingId: card.id, circleId: scope.circleId }]);
    expect(() => run(buyer, { ...post, kind: "hide" })).toThrow(denied);
    expect(() => run(founder, { ...post, kind: "close" })).toThrow(denied);
    run(buyer, { ...post, kind: "contact" });
    run(buyer, { ...post, kind: "report", reason: "内容违规" });
    run(buyer, { ...post, kind: "report", reason: "更新举报原因" });
    expect(view(supplier).reports).toBeUndefined();
    expect(view(reviewer).reports).toEqual([{ listingId: card.id, reason: "更新举报原因" }]);
    expect(view(reviewer).stats).toMatchObject({ matches: 1, reports: 1, held: 0, posts7d: 2, authors7d: 2 });
    const hidden = run(reviewer, { ...post, kind: "hide" });
    expect(hidden.reports).toEqual([]);
    expect(hidden.stats).toMatchObject({ matches: 0, reports: 0, held: 1 });
    expect(hidden.governance?.audit[0]).toMatchObject({ action: "hide", operator: "hub_reviewer" });
    expect(view(buyer)).toMatchObject({ notices: [], recommendations: [], contacts: [] });
    expect(view(supplier).listings.find(p => p.id === card.id)).toMatchObject({ state: "held", pinned: false, featured: false });
    expect(() => run(buyer, { ...post, kind: "contact" })).toThrow(missing);
    run(founder, { ...scope, kind: "demote", handle: "hub_reviewer" });
    expect(view(reviewer).stats).toBeUndefined();
    expect(() => run(reviewer, { ...post, kind: "release" })).toThrow(missing);
  });

  it("checks mute state on author edits, assistant suggestions, publishing and both sides of contact approval", () => {
    const { scope, publish, view } = circle();
    const post = { ...scope, listingId: publish(supplier, supply).id };
    const request = run(buyer, { ...post, kind: "contact" }).contacts?.[0];
    if (!request) throw new Error("Expected a contact request");
    expect(request.handle).toBeUndefined();
    const contact = { ...scope, contactId: request.id, kind: "acceptContact" } as const;
    const target = { ...scope, handle: "hub_buyer" };
    run(founder, { ...target, kind: "mute" });
    const profile = view(buyer).profile;
    if (!profile) throw new Error("Expected member profile");
    expect(view(buyer).canPost).toBe(false);
    expect(() => run(buyer, { ...scope, kind: "suggest", text: "采购保温杯" })).toThrow(denied);
    expect(() => publish(buyer, demand)).toThrow(denied);
    expect(() => run(buyer, { ...scope, kind: "profile", profile: { ...profile, alias: "其他" } })).toThrow(denied);
    run(buyer, { ...scope, kind: "profile", profile: { ...profile, notifications: false } });
    expect(() => run(supplier, contact)).toThrow(denied);
    run(founder, { ...target, kind: "unmute" });
    run(founder, { ...scope, handle: "hub_supplier", kind: "mute" });
    expect(() => run(supplier, contact)).toThrow(denied);
    run(founder, { ...scope, handle: "hub_supplier", kind: "unmute" });
    run(supplier, contact);
    expect(view(buyer).contacts?.[0]?.handle).toBe("hub_supplier");
    expect(view(supplier).contacts?.[0]?.handle).toBe("hub_buyer");
    publish(buyer, demand);
    expect(view(buyer).recommendations).toHaveLength(1);
    expect(view(buyer).notices).toEqual([]);
    expect(view(supplier).notices).toHaveLength(1);
  });

  it.each(["leave", "remove"] as const)("revokes membership, clears mutable circle data on %s and preserves another circle", kind => {
    const home = circle();
    const other = circle();
    for (const { scope, publish } of [home, other]) {
      run(supplier, { ...scope, kind: "profile", profile: { alias: "店主", bio: "家居", notifications: true } });
      const listingId = publish(supplier, supply).id;
      const order = publish(buyer, demand);
      run(buyer, { ...scope, kind: "contact", listingId });
      run(supplier, { ...scope, kind: "contact", listingId: order.id });
      run(supplier, { ...scope, kind: "report", listingId: order.id, reason: "待核实" });
      run(buyer, { ...scope, kind: "report", listingId, reason: "待确认" });
    }
    expect(home.view(supplier).contacts).toHaveLength(2);
    if (kind === "leave") run(supplier, { ...home.scope, kind });
    else run(founder, { ...home.scope, kind, handle: "hub_supplier" });
    const after = home.view(supplier);
    expect(after).toMatchObject({ listings: [], notices: [], recommendations: [] });
    expect(after.profile).toBeUndefined();
    expect(after.governance).toBeUndefined();
    expect(() => home.publish(supplier, supply)).toThrow(denied);
    expect(home.view(buyer)).toMatchObject({ notices: [], recommendations: [], contacts: [] });
    expect(home.view(founder).stats).toMatchObject({ posts7d: 1, matches: 0, reports: 0 });
    expect(other.view(supplier).contacts).toHaveLength(2);
    expect(other.view(founder).stats).toMatchObject({ posts7d: 2, matches: 1, reports: 2 });
    if (kind === "remove") {
      expect(() => run(supplier, { ...home.scope, kind: "join" })).toThrow(denied);
      run(founder, { ...home.scope, kind: "restore", handle: "hub_supplier" });
    }
    const again = run(supplier, { ...home.scope, kind: "join" });
    expect(again.contacts).toEqual([]);
    expect(again.profile?.alias).not.toBe("店主");
    expect(again.listings.some(p => p.mine)).toBe(false);
  });

  it("rolls back a failed departure including the membership, content and management log", () => {
    const { scope, publish, view } = circle();
    const id = publish(supplier, supply).id;
    const baseline = view(founder).governance?.audit;
    const db = store.getDatabaseHandle();
    db.exec(`CREATE TEMP TRIGGER test_cleanup_failure BEFORE DELETE ON circle_cards
      BEGIN SELECT RAISE(ABORT, 'simulated cleanup failure'); END`);
    expect(() => run(founder, { ...scope, kind: "remove", handle: "hub_supplier" }))
      .toThrow("simulated cleanup failure");
    expect(view(founder).governance?.audit).toEqual(baseline);
    expect(view(founder).governance?.removed).toEqual([]);
    expect(view(supplier).listings[0]?.id).toBe(id);
    expect(view(supplier).canPost).toBe(true);
    db.exec("DROP TRIGGER test_cleanup_failure");
    run(founder, { ...scope, kind: "remove", handle: "hub_supplier" });
    expect(view(founder).listings).toEqual([]);
  });

  it("transfers governance only on acceptance and hides archived feeds, leaving departure possible", () => {
    const { scope, publish, view } = circle();
    const post = { ...scope, listingId: publish(supplier, supply).id };
    run(founder, { ...scope, kind: "transfer", handle: "hub_reviewer" });
    expect(view(reviewer).governance?.transferTo).toBe("hub_reviewer");
    expect(() => run(reviewer, { ...post, kind: "feature" })).toThrow(denied);
    run(reviewer, { ...scope, kind: "acceptTransfer" });
    run(reviewer, { ...post, kind: "feature" });
    expect(() => run(founder, { ...scope, kind: "archive" })).toThrow(denied);
    const archived = run(reviewer, { ...scope, kind: "archive" });
    expect(archived.circle?.archived).toBe(true);
    expect(view(buyer).listings).toEqual([]);
    const directory = () => run(buyer, { kind: "discover" }).circles.map(c => c.id);
    expect(directory()).toContain(scope.circleId);
    expect(() => run(buyer, { ...post, kind: "contact" })).toThrow(denied);
    expect(run(buyer, { ...scope, kind: "leave" }).circle?.role).toBeNull();
    expect(directory()).not.toContain(scope.circleId);
  });
});
