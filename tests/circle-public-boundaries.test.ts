import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import type { CirclePolicy, SyncCircleItem } from "../packages/contracts/src/index.js";

let store: PlatformStore;
let owner: string;
let member: string;
const hubPolicy: CirclePolicy = {
  template: "buddy", region: "only", city: "杭州", tags: ["网球", "搭子"], admission: "open",
  fields: [], rules: "真实球友交流", kinds: ["buddy", "event"], autoMatch: true, moderate: true,
};

beforeEach(() => {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  const register = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "OnlyCircleTest2026!",
  }).actor.actor_id;
  owner = register("circle_owner");
  member = register("circle_member");
});
afterEach(() => store?.close());

function managed() {
  const created = store.circleHub(owner, { kind: "create", name: "杭州网球伙伴圈", description: "本地球友",
    policy: hubPolicy, confirmed: true });
  const id = created.circle?.id;
  if (!id) throw Error("Expected managed circle");
  const summary = store.listCircles({ viewerActorId: owner }).joined.find(c => c.circle_id === id);
  if (!summary) throw Error("Expected a joined circle");
  expect(summary.managed).toBe(true);
  return { id, slug: summary.slug };
}

describe("managed communities on the public Plaza and sync boundaries", () => {
  it("shows the joined summary while rejecting legacy writes by ID and slug", () => {
    const { id, slug } = managed();
    const before = store.listCircles({ viewerActorId: member });
    expect(before.discover.some(c => c.circle_id === id)).toBe(false);
    for (const key of [id, slug]) {
      expect(() => store.distribution.joinCircle(key, member)).toThrow();
      expect(() => store.distribution.updateCircleSteward(key, owner, { manifesto: "旧设置" })).toThrow();
      expect(() => store.createSocialPost({ authorActorId: owner, body: "网球约伴", circleId: key })).toThrow();
      expect(store.distribution.buildMilestoneNotices(member, key)).toEqual([]);
    }
    const post = store.createSocialPost({ authorActorId: owner, body: "杭州网球伙伴圈，周末想找网球搭子" });
    expect(post.circle).toBeNull();
    store.circleHub(member, { kind: "join", circleId: id, confirmed: true });
    expect(store.listCircles({ viewerActorId: member }).joined.some(c => c.managed && c.circle_id === id)).toBe(true);
    expect(() => store.distribution.leaveCircle(id, member)).toThrow();
    store.circleHub(owner, { kind: "archive", circleId: id, confirmed: true });
    expect(store.listCircles({ viewerActorId: member }).joined.some(c => c.circle_id === id)).toBe(false);
  });

  it("excludes governance metadata, stale membership snapshots and leave tombstones from legacy sync", () => {
    const { id, slug } = managed();
    store.circleHub(member, { kind: "join", circleId: id, confirmed: true });
    const delta = () => store.cloudSync.pullDelta(member).bundle.circles;
    expect(delta()).toEqual([]);
    const stale: SyncCircleItem = { slug, title: "设备旧副本", manifesto: "旧版", geo_city: null,
      steward_rules_zh: "过期圈规", mineral_tone: "slate", joined: true, member_role: "member",
      updated_at: new Date(Date.now() + 1000).toISOString() };
    const sync = (circle: SyncCircleItem, op: string) => store.cloudSync.pushDelta(member, {
      client_device_id: "fixture", idempotency_key: op, bundle: {
        preferences: null, saved_notes: [], custom_bots: [], tasks: [], read_cursors: [], circles: [circle],
      },
    });
    sync({ ...stale, joined: false, deleted: true }, "stale-leave");
    expect(store.listCircles({ viewerActorId: member }).joined.map(c => c.title)).toContain("杭州网球伙伴圈");
    store.circleHub(member, { kind: "leave", circleId: id, confirmed: true });
    expect(delta()).toEqual([]);
    expect(store.getDatabaseHandle().prepare("SELECT 1 FROM platform_sync_tombstones WHERE entity_kind='circle' AND entity_key=?")
      .get(slug)).toBeUndefined();
    sync(stale, "stale-join");
    expect(store.listCircles({ viewerActorId: member }).joined.some(c => c.circle_id === id)).toBe(false);
    store.getDatabaseHandle().prepare(`INSERT INTO platform_sync_tombstones
      (actor_id, entity_kind, entity_key, deleted_at, sync_seq, payload_json) VALUES (?, 'circle', ?, ?, 1, '{}')`)
      .run(member, slug, stale.updated_at);
    expect(delta()).toEqual([]);
  });

  it("filters before truncating suggestions and keeps buddy matches inside the selected public circle", () => {
    const create = (city: string) => store.createCircle({
      creatorActorId: owner, title: city + "网球圈", manifesto: "寻找本地网球搭子", geo_city: city,
      steward_rules_zh: "文明运动",
    }).circle;
    const hz = create("杭州");
    const sh = create("上海");
    for (const circle of [hz, sh, create("北京")]) {
      store.distribution.joinCircle(circle.circle_id, member);
      for (const authorActorId of [owner, member]) {
        store.createSocialPost({ authorActorId, circleId: circle.circle_id,
          title: circle.geo_city + "周六找网球搭子",
          body: circle.geo_city + "周六下午，水平3.0，找网球搭子一起练习正手发球。请带球拍。" });
      }
    }
    const notices = (circleId: string) => store.getSocialFeed({ viewerActorId: owner, circleId }).notifications;
    expect(notices(hz.circle_id).map(n => n.message_zh)).toEqual([expect.stringContaining("杭州网球圈")]);
    expect(notices(sh.slug).map(n => n.message_zh)).toEqual([expect.stringContaining("上海网球圈")]);
    expect(notices("unknown")).toEqual([]);
  });
});
