import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { V55IntentInput, V55Sharing } from "../packages/contracts/src/index.js";
import { resourceTokens } from "../services/api/src/a2a/v55-discovery-rules.js";
import { V55Discovery } from "../services/api/src/a2a/v55-discovery.js";

const apiError = (httpStatus: number) => expect.objectContaining({ name: "BotCampApiError", httpStatus });
const start = Date.parse("2026-12-12T12:00:00Z");
const DAY = 86_400_000;
const open: V55Sharing = {
  audience: "members", prechat: true, relay: ["goal", "offers", "needs", "availability"],
  identity: "alias", expiresAt: new Date(start + DAY * 30).toISOString(),
};
const launch: V55IntentInput = {
  goal: "找 CMO", alias: "星舟", offers: ["试用产品", "工程支持"], needs: ["试用团队", "体验诊断", "长期增长负责人"],
  term: "either", modes: ["workshop", "diagnosis", "cofound"], sharing: open, confirmed: true,
  availability: "本周有空",
};
const community: V55IntentInput = {
  goal: "给成员安排一场实操课", alias: "陶杯", offers: ["社群成员"], needs: ["实操课题"],
  term: "short", modes: ["workshop"], sharing: open, confirmed: true, availability: "本周五",
};
const databases = new Set<DatabaseSync>();
const setup = () => {
  const db = new DatabaseSync(":memory:");
  databases.add(db);
  let time = start;
  const clock = () => time;
  const service = new V55Discovery(db, clock);
  return { db, service, clock, advance: (ms: number) => { time += ms; } };
};
afterEach(() => {
  for (const db of databases) db.close();
  databases.clear();
});

function directory(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE platform_actors (actor_id TEXT PRIMARY KEY, handle TEXT, display_name TEXT, kind TEXT);
    INSERT INTO platform_actors VALUES ('alpha','alice','甲本人','human'),('beta','bob','乙本人','human'),
      ('other','others','陌生人','human');
    CREATE TABLE dist_circles (circle_id TEXT PRIMARY KEY, manifesto TEXT, steward_rules_zh TEXT,
      steward_blacklist_json TEXT, steward_custom_blacklist_json TEXT);
    INSERT INTO dist_circles VALUES ('first','','原规则','[]','[]'),('second','','原规则','[]','[]');
    CREATE TABLE dist_circle_members (circle_id TEXT, actor_id TEXT, joined_at TEXT);
    INSERT INTO dist_circle_members VALUES ('first','alpha','1'),('first','beta','2'),
      ('second','alpha','3'),('second','beta','4');
    CREATE TABLE bc_actor_blocks (blocker_actor_id TEXT, blocked_actor_id TEXT);
  `);
}

describe("V55 reciprocal opportunity discovery", () => {
  it("discovers three concrete resources, not titles or one-sided gains, in both update directions", () => {
    const { service } = setup();
    service.save("community", community);
    service.save("analyst", { ...community, offers: ["新手体验研究"], needs: ["真实项目"], modes: ["diagnosis"] });
    service.save("founder", launch);
    service.save("builder", { ...community, offers: ["长期共建增长实验"], needs: ["工程支持"], modes: ["cofound"], term: "long" });
    service.save("unilateral", { ...community, needs: ["线下场地"] });
    const founder = service.list("founder");
    expect(founder.intents[0]?.goal).toBe("找 CMO");
    expect(founder.opportunities.map(o => o.mode).sort()).toEqual(["cofound", "diagnosis", "workshop"]);
    expect(service.list("unilateral").opportunities).toEqual([]);
    const workshop = founder.opportunities.find(o => o.mode === "workshop");
    const reverse = service.list("community").opportunities[0];
    expect(workshop?.mine.offers).toEqual(["试用产品"]);
    expect(workshop?.mine.needs).toEqual(["试用团队"]);
    const longTerm = founder.opportunities.find(o => o.mode === "cofound");
    expect(longTerm?.mine.needs).toEqual(["长期增长负责人"]);
    expect(longTerm?.mine.offers).toEqual(["工程支持"]);
    expect(workshop?.peer).toEqual(reverse?.mine);
    expect(workshop?.mine).toEqual(reverse?.peer);
    expect(workshop?.opportunityId).toBe(reverse?.opportunityId);
    expect(workshop?.peerKey).not.toEqual(reverse?.peerKey);
    expect(workshop).toMatchObject({ method: "rules", status: "verified", rounds: 2, modelCalls: 0, costMinor: 0 });
    expect(service.metrics().prechatParticipants).toBe(6);
    for (const id of ["one", "two"]) {
      service.save(id, { ...community, offers: ["CMO"], needs: ["CMO"] });
      expect(service.list(id).opportunities).toEqual([]);
    }
    service.save("job", { ...community, offers: ["资深产品分析师"], modes: ["diagnosis"] });
    expect(service.list("job").opportunities).toEqual([]);
    service.save("long", { ...launch, term: "long", modes: ["workshop"] });
    expect(service.list("long").opportunities).toEqual([]);
  });

  it("requires topic evidence for each method even when both sides leave all methods enabled", () => {
    const { service } = setup();
    service.save("founder", launch);
    service.save("facilitator", { ...community, term: "either", modes: launch.modes });
    expect(service.list("founder").opportunities.map(o => o.mode)).toEqual(["workshop"]);
    expect(service.list("facilitator").opportunities.map(o => o.mode)).toEqual(["workshop"]);
  });

  it("keeps public browsing pseudonymous even when a matched partner may see the name", () => {
    const { service, db } = setup();
    directory(db);
    const intent = service.save("alpha", {
      ...launch, sharing: { ...open, audience: "public", identity: "recommendation" },
    });
    const visitor = service.list("other");
    expect(visitor.opportunities).toEqual([]);
    expect(visitor.publicIntents[0]?.alias).toBe(launch.alias);
    expect(visitor.publicIntents[0]).not.toHaveProperty("displayName");
    service.save("beta", community);
    const matched = service.list("beta");
    expect(matched.opportunities[0]?.peer.displayName).toBe("甲本人");
    expect(matched.publicIntents[0]).not.toHaveProperty("displayName");
    service.save("alpha", { ...intent, sharing: { ...intent.sharing, identity: "alias" } });
    expect(service.list("beta").opportunities[0]?.peer).not.toHaveProperty("displayName");
  });

  it("resolves person handles case-insensitively while restricting access to that human", () => {
    const { service, db } = setup();
    directory(db);
    db.exec("UPDATE platform_actors SET handle='Qa_Bob' WHERE actor_id='beta'");
    const sharing: V55Sharing = { ...open, audience: "person", target: "@QA_BOB" };
    const original = service.save("alpha", { ...launch, sharing });
    expect(service.save("alpha", { ...launch, sharing: { ...sharing, target: "@qa_bob" } })).toEqual(original);
    service.save("other", community);
    service.save("beta", community);
    expect(service.list("other").opportunities).toEqual([]);
    expect(service.list("beta").opportunities[0]?.status).toBe("verified");
    expect(() => service.save("beta", { ...community, sharing })).toThrow(apiError(400));
  });

  it("does not index negated resources or let parenthetical exclusions add topics", () => {
    const negative = [
      "目前没有试用产品", "我目前无法提供试用产品", "暂时没有试用产品", "现在没有试用产品",
      "尚无试用产品", "并无试用产品", "暂无法提供试用产品", "不能提供试用产品", "不提供试用产品",
      "暂时不需要试用团队", "目前不需要试用团队", "不需要试用团队", "不招试用团队",
      "不接交互设计", "不做留存分析", "我们拒绝试用产品", "无试用产品",
    ];
    for (const direction of ["offers", "needs"] as const) {
      expect(resourceTokens(negative, direction)).toEqual([]);
      expect(resourceTokens([
        "试用产品（暂不提供源码）", "试用产品(不含私有部署)", "试用产品（不提供试用团队）", "试用产品【不含交互设计】",
      ], direction)).toEqual(["exact:试用产品", "topic:trial"]);
    }
    const { service } = setup();
    service.save("b", community);
    service.save("f", { ...launch, offers: ["目前没有试用产品"] });
    service.save("g", { ...launch, needs: ["暂时不需要试用团队"] });
    expect(service.list("b").opportunities).toEqual([]);
  });

  it("extracts specific work before a professional suffix and rejects bare titles", () => {
    expect(resourceTokens(["CMO", "前端工程师", "资深交互设计师", "资深产品分析师"], "offers")).toEqual([]);
    const { service } = setup();
    service.save("designer", { ...launch, offers: ["可提供交互设计的资深交互设计师"],
      needs: ["需要能做全栈开发的工程师"], modes: ["project"] });
    service.save("developer", { ...launch, offers: ["全栈开发"], needs: ["交互设计"], modes: ["project"] });
    expect(service.list("designer").opportunities[0]?.status).toBe("verified");
  });

  it.each([
    { goal: "无法长期合作" }, { availability: "本周五，不接受长期" },
    { offers: ["增长实验", "不做长期"] }, { needs: ["工程支持", "不能长期合作"] },
    { offers: ["只做一次增长实验分享"] }, { goal: "仅单次" }, { goal: "暂不长期合作" },
  ])("respects long-term refusals in %o for both cofound and required long projects", refusal => {
    for (const mode of ["cofound", "project"] as const) {
      const { service } = setup();
      service.save("partner", { ...launch, offers: ["增长实验"], needs: ["工程支持"],
        ...refusal, modes: [mode] });
      service.save("founder", { ...launch, modes: [mode], term: mode === "project" ? "long" : "either" });
      expect(service.list("founder").opportunities).toEqual([]);
    }
  });

  it("permits a one-off project while excluding cofound without relaying the private goal", () => {
    const { service } = setup();
    const modes = ["cofound", "project"] as const;
    service.save("founder", { ...launch, modes });
    service.save("partner", { ...launch, modes, offers: ["增长实验"], needs: ["工程支持"],
      goal: "仅限一次分享", sharing: { ...open, relay: ["offers", "needs", "availability"] } });
    const cards = service.list("founder").opportunities;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ mode: "project", status: "verified", peer: { goal: "" } });
  });

  it.each([
    [["只提供交互设计，不接品牌"], "品牌设计"],
    [["体验诊断", "不做留存分析"], "留存诊断"],
    [["只做数据库，不做前端", "技术实现"], "前端开发"],
    [["交互设计（不含品牌）"], "品牌设计"],
    [["交互设计", "非品牌设计"], "品牌设计"],
  ] as const)("rejects excluded specializations in %j when the only need is %s", (offers, need) => {
    const { service } = setup();
    service.save("provider", { ...launch, offers, needs: ["工程支持"], modes: ["project"] });
    service.save("requester", { ...launch, offers: ["工程支持"], needs: [need], modes: ["project"] });
    expect(service.list("requester").opportunities).toEqual([]);
  });

  it("keeps relevant work and limitations on both cards without relaying unrelated resources", () => {
    const { service } = setup();
    service.save("provider", { ...launch, modes: ["project"], offers: ["交互设计", "不接品牌", "线下场地"],
      needs: ["工程支持", "暂不需要试用团队"] });
    service.save("requester", { ...launch, modes: ["project"], offers: ["工程支持"], needs: ["交互设计", "品牌设计"] });
    const card = service.list("requester").opportunities[0];
    expect(card?.status).toBe("verified");
    expect(card?.mine.needs).toEqual(["交互设计"]);
    expect(card?.peer.offers).toEqual(["交互设计", "不接品牌"]);
    expect(card?.peer.needs).toEqual(["工程支持", "暂不需要试用团队"]);
    expect(service.list("provider").opportunities[0]?.mine).toEqual(card?.peer);
  });

  it("resumes only still-authorized checks on the next UTC day without charging a second time", () => {
    const { service, advance, db } = setup();
    service.save("f", launch);
    for (const id of ["one", "two", "three"]) service.save(id, community);
    service.save("waiting", community);
    const removed = service.save("withdrawn", community);
    service.save("disabled", { ...community, sharing: { ...open, prechat: false } });
    service.save("expires", { ...community, sharing: { ...open, expiresAt: new Date(start + DAY).toISOString() } });
    service.save("paused", community);
    const id = service.list("paused").opportunities[0]?.opportunityId ?? "";
    service.feedback("paused", id, "busy");
    service.remove("withdrawn", removed.intentId);
    expect(service.resumeDue()).toBe(0);
    advance(DAY);
    expect(service.list("waiting").opportunities[0]?.status).toBe("unchecked");
    expect(service.resumeDue()).toBe(1);
    expect(service.resumeDue()).toBe(0);
    expect(service.list("waiting").opportunities[0]?.status).toBe("verified");
    expect(service.list("disabled").opportunities[0]?.status).toBe("unchecked");
    expect(service.list("withdrawn").opportunities).toEqual([]);
    expect(service.list("expires").opportunities).toEqual([]);
    expect(service.metrics().prechatParticipants).toBe(2);
    expect(db.prepare("SELECT count(*) n FROM v55_discovery_retry").get()?.n).toBe(1);
    advance(6 * DAY);
    expect(service.resumeDue()).toBe(1);
    expect(service.list("paused").opportunities[0]?.status).toBe("verified");
    expect(db.prepare("SELECT count(*) n FROM v55_discovery_retry").get()?.n).toBe(0);
  });

  it("projects each audience independently, reveals identity only at the approved stage and rejects stale reads", () => {
    const { db, service, clock } = setup();
    directory(db);
    const own = service.save("alpha", {
      ...launch, localNote: "私有源材料", sharing: { ...open, audience: "person", target: "@bob", identity: "invitation" },
    });
    const other = service.save("beta", {
      ...community, goal: "不展示的计划", proof: "只供平台参考",
      sharing: { ...open, audience: "person", target: "alice", identity: "accepted",
        relay: ["offers", "needs"], assistantFields: ["offers", "needs", "availability"] },
    });
    expect(db.prepare("SELECT 1 FROM v55_discovery_intents WHERE payload LIKE '%私有源材料%'").get()).toBeUndefined();
    const view = service.list("alpha");
    expect(view.opportunities).toHaveLength(1);
    expect(JSON.stringify(view.opportunities)).not.toMatch(/乙本人|不展示的计划|只供平台参考|本周五|beta/);
    expect(service.list("other").opportunities).toEqual([]);
    const id = view.opportunities[0]?.opportunityId ?? "";
    const pair = service.resolve("alpha", id, "invitation");
    expect(pair.peerOwnerId).toBe("beta");
    expect(pair.opportunity.peer.displayName).toBeUndefined();
    expect(pair.peerOpportunity.peer.displayName).toBe("甲本人");
    expect(service.resolve("alpha", id, "accepted").opportunity.peer.displayName).toBe("乙本人");
    expect(() => service.resolve("other", id)).toThrow(apiError(404));
    expect(() => service.remove("other", other.intentId)).toThrow(apiError(404));
    expect(service.save("beta", other)).toEqual(other);
    expect(new V55Discovery(db, clock).resolve("alpha", id).opportunity.peerKey).toBe(pair.opportunity.peerKey);
    const edited = service.save("beta", { ...other, availability: "本周六" });
    expect(edited.version).toBe(2);
    expect(edited.grantVersion).toBe(2);
    expect(() => service.save("beta", other)).toThrow(apiError(409));
    expect(() => service.resolve("alpha", id, "accepted")).toThrow(apiError(404));
    const next = service.list("alpha").opportunities[0];
    expect(next?.peerKey).toBe(pair.opportunity.peerKey);
    service.remove("alpha", own.intentId);
    expect(service.list("beta").opportunities).toEqual([]);
    expect(db.prepare("SELECT 1 FROM v55_discovery_terms WHERE intent=?").get(own.intentId)).toBeUndefined();
  });

  it("separates two circles and aliases, revalidates membership and policy, and respects either user's block", () => {
    const { db, service } = setup();
    directory(db);
    const saveIn = (target: string, owner: string, data: V55IntentInput) =>
      service.save(owner, { ...data, sharing: { ...open, target, audience: "circle" } });
    saveIn("first", "alpha", launch);
    saveIn("second", "beta", { ...community, alias: "另一个化名" });
    expect(service.list("alpha").opportunities).toHaveLength(0);
    saveIn("first", "beta", community);
    saveIn("second", "alpha", launch);
    const both = service.list("alpha").opportunities;
    expect(both).toHaveLength(2);
    expect(new Set(both.map(item => item.peerKey)).size).toBe(2);
    const firstId = both.find(item => item.peer.alias === "陶杯")?.opportunityId ?? "";
    expect(() => saveIn("first", "other", community)).toThrow(apiError(400));
    db.exec("UPDATE dist_circles SET steward_rules_zh='新规则' WHERE circle_id='first'");
    expect(() => service.resolve("alpha", firstId)).toThrow(apiError(404));
    expect(service.list("alpha").opportunities).toHaveLength(1);
    db.exec("INSERT INTO bc_actor_blocks VALUES ('beta','alpha')");
    expect(service.list("alpha").opportunities).toEqual([]);
    db.exec("DELETE FROM bc_actor_blocks; DELETE FROM dist_circle_members WHERE actor_id='alpha'");
    expect(service.list("beta").opportunities).toEqual([]);
  });

  it("keeps matching-only material private, orders public pages, and prunes expired indexes", () => {
    const { db, service, advance } = setup();
    const privateScope: V55Sharing = { ...open, relay: [], audience: "matching", prechat: false };
    expect(() => service.save("private", { ...launch, confirmed: false })).toThrow(apiError(400));
    expect(() => service.save("private", { ...launch, sharing: { ...open, audience: "matching" } })).toThrow(apiError(400));
    const restricted = service.save("private", { ...launch, sharing: privateScope });
    expect(restricted.sharingNotice).toContain("仅建立匹配索引");
    for (const id of ["one", "two", "three"]) {
      service.save(id, { ...community, alias: id, sharing: { ...open, audience: "public", relay: ["goal"] } });
      advance(1);
    }
    const first = service.list("visitor", { limit: 2 });
    expect(first.publicIntents.map(item => item.alias)).toEqual(["three", "two"]);
    expect(first.publicIntents[0]?.offers).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    expect(service.list("visitor", { limit: 2, cursor: first.nextCursor }).publicIntents.map(item => item.alias))
      .toEqual(["one"]);
    service.save("eligible", community);
    expect(service.list("private").opportunities).toEqual([]);
    expect(service.list("eligible").opportunities).toEqual([]);
    service.save("founder", launch);
    const id = service.list("eligible").opportunities[0]?.opportunityId ?? "";
    expect(service.resolve("eligible", id)).toBeDefined();
    advance(31 * DAY);
    expect(() => service.resolve("eligible", id)).toThrow(apiError(404));
    expect(service.list("visitor").publicIntents).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) n FROM v55_discovery_terms").get()?.n).toBe(0);
  });

  it("charges both parties once, prevents invitations before validation, and never charges for reading", () => {
    const { service, advance } = setup();
    const founder = service.save("f", launch);
    for (let n = 0; n < 5; n++) service.save("b" + n, community);
    const list = service.list("f").opportunities;
    expect(list).toHaveLength(5);
    expect(list.filter(op => op.status === "verified")).toHaveLength(3);
    const id = list.find(op => op.status === "unchecked")?.opportunityId ?? "";
    expect(() => service.resolve("f", id)).toThrow(apiError(409));
    expect(() => service.feedback("f", id, "check")).toThrow(apiError(409));
    expect(service.save("f", launch)).toEqual(founder);
    expect(service.metrics().prechatParticipants).toBe(6);
    advance(DAY);
    service.feedback("f", id, "check");
    service.feedback("f", id, "check");
    expect(service.resolve("f", id).opportunity.status).toBe("verified");
    expect(service.metrics().prechatParticipants).toBe(2);
  });

  it("separates missing information, no prechat permission and an actual action", () => {
    const { service } = setup();
    service.save("f", launch);
    service.save("empty", { ...community, availability: "" });
    service.save("later", { ...community, availability: "下周" });
    service.save("narrow", { ...community, sharing: { ...open, assistantFields: ["offers"] } });
    service.save("off", { ...community, sharing: { ...open, prechat: false } });
    for (const actor of ["empty", "later", "narrow"]) {
      const op = service.list(actor).opportunities[0];
      expect(op?.status).toBe("missing");
      expect(() => service.resolve(actor, op?.opportunityId ?? "")).toThrow(apiError(409));
    }
    const off = service.list("off").opportunities[0];
    expect(off?.status).toBe("unchecked");
    expect(off?.rounds).toBe(0);
  });

  it.each([
    ["这周五或下周一", "本周五", "verified"],
    ["这周五或下周一", "下星期一", "verified"],
    ["这周五或下周一", "下周四", "missing"],
    ["这周五或下周一", "下周五", "missing"],
    ["这周五上午或下周一晚上", "本周五晚上", "missing"],
    ["这周五上午或下周一晚上", "下周一夜间", "verified"],
    ["本星期五上午", "本周五早上", "verified"],
    ["仅本周五上午", "仅本周五晚上", "missing"],
    ["上午或下午", "夜间", "missing"],
    ["下午", "下午或晚上", "verified"],
    ["周末两天", "仅工作日", "missing"],
    ["周六日", "工作日", "missing"],
    ["礼拜天", "周末两天", "verified"],
    ["礼拜三", "周六日", "missing"],
    ["下个月", "近期都可", "missing"],
    ["下月", "下周", "missing"],
    ["下个月", "下月周末", "verified"],
    ["本周有空", "本周五", "verified"],
    ["本周有空", "下周", "missing"],
    ["本周有空", "待定", "missing"],
    ["本周有空", "没空", "missing"],
    ["本周有空", "", "missing"],
  ])("checks the intersection of %s and %s as %s", (left, right, expected) => {
    const { service } = setup();
    service.save("f", { ...launch, availability: left });
    service.save("b", { ...community, availability: right });
    expect(service.list("f").opportunities[0]?.status).toBe(expected);
  });

  it("reserves candidate slots for recommendable intents even on saturated topics", () => {
    const { service } = setup();
    service.save("visible", community);
    for (let i = 0; i < 500; i++) {
      service.save("private-" + i, { ...community,
        sharing: { ...open, audience: "matching", relay: [], prechat: false } });
      service.save("partial-" + i, { ...community, sharing: { ...open, relay: ["needs"] } });
    }
    let intent = service.save("f", launch);
    for (let i = 0; i < 10; i++) {
      const card = service.list("f").opportunities;
      expect(card).toHaveLength(1);
      expect(card[0]?.peer.alias).toBe(community.alias);
      expect(service.metrics().lastRanked).toBe(1);
      intent = service.save("f", { ...intent, goal: "寻找伙伴 " + i });
    }
  });

  it("upgrades existing indexes and checked cards without changing valid IDs or charging quota", () => {
    const { service, db, clock } = setup();
    service.save("f", { ...launch, availability: "本周五上午" });
    service.save("same", community);
    const denied = service.save("denied", community);
    const conflict = service.save("conflict", community);
    const hidden = service.save("hidden", { ...community, sharing: { ...open, relay: ["offers"] } });
    const id = service.list("same").opportunities[0]?.opportunityId ?? "";
    // Recreate a database with the old column layout and obsolete positive tokens and checks.
    db.exec(`DROP INDEX v55_recommendable_terms;
      ALTER TABLE v55_discovery_terms DROP COLUMN recommendable`);
    const change = db.prepare("UPDATE v55_discovery_intents SET payload=? WHERE id=?");
    change.run(JSON.stringify({ ...denied, offers: ["目前没有试用团队"] }), denied.intentId);
    change.run(JSON.stringify({ ...conflict, availability: "本周五晚上" }), conflict.intentId);
    const upgraded = new V55Discovery(db, clock);
    expect(upgraded.resolve("same", id).opportunity.status).toBe("verified");
    expect(upgraded.list("denied").opportunities).toEqual([]);
    expect(upgraded.list("conflict").opportunities[0]?.status).toBe("missing");
    expect(upgraded.metrics().prechatParticipants).toBe(6);
    const indexed = db.prepare("SELECT 1 FROM v55_discovery_terms WHERE recommendable=1 AND intent=?");
    expect(indexed.get(hidden.intentId)).toBeUndefined();
    expect(indexed.get(denied.intentId)).toBeUndefined();
    expect(indexed.get(conflict.intentId)).toBeDefined();
  });

  it("rematches edits made during a pause using current grants and both current revisions", () => {
    const { service, db, clock, advance } = setup();
    const founder = service.save("f", launch);
    const partner = service.save("b", community);
    const old = service.list("b").opportunities[0]?.opportunityId ?? "";
    service.feedback("b", old, "busy");
    advance(DAY);
    service.save("f", { ...founder, alias: "新目标" });
    service.save("b", { ...partner, availability: "本周四" });
    advance(6 * DAY - 1);
    expect(service.resumeDue()).toBe(0);
    expect(service.list("b").opportunities).toEqual([]);
    advance(1);
    const restarted = new V55Discovery(db, clock);
    expect(restarted.resumeDue()).toBe(1);
    expect(restarted.resumeDue()).toBe(0);
    expect(restarted.list("f").opportunities[0]?.peer.availability).toBe("本周四");
    expect(restarted.list("b").opportunities[0]).toMatchObject({ status: "verified", peer: { alias: "新目标" } });
    expect(() => restarted.resolve("b", old)).toThrow(apiError(404));
    expect(restarted.metrics().prechatParticipants).toBe(2);
    expect(db.prepare("SELECT 1 FROM v55_discovery_feedback WHERE reason='busy'").get()).toBeUndefined();
  });

  it("restores new intents once without rechecking existing cards or reviving withdrawn grants", () => {
    const { service, advance } = setup();
    service.save("f", launch);
    service.save("b", community);
    const old = service.list("b").opportunities[0]?.opportunityId ?? "";
    service.feedback("f", old, "busy");
    service.save("b", { ...community, alias: "新提议" });
    const removed = service.save("b", { ...community, alias: "撤回" });
    service.remove("b", removed.intentId);
    service.save("b", { ...community, alias: "不再分享", sharing: { ...open, relay: ["needs"] } });
    expect(service.list("f").opportunities).toEqual([]);
    advance(7 * DAY);
    expect(service.resumeDue()).toBe(1);
    expect(service.resumeDue()).toBe(0);
    expect(service.resolve("b", old).opportunity.status).toBe("verified");
    expect(service.list("f").opportunities.map(item => item.peer.alias).sort()).toEqual(["新提议", community.alias]);
    expect(service.metrics()).toMatchObject({ opportunities: 2, prechatParticipants: 2 });
  });

  it("honors a block imposed during a pause even when an edited intent would match", () => {
    const { service, db, advance } = setup();
    directory(db);
    service.save("alpha", launch);
    const before = service.save("beta", community);
    service.feedback("alpha", service.list("alpha").opportunities[0]?.opportunityId ?? "", "busy");
    service.save("beta", { ...before, alias: "更新" });
    db.exec("INSERT INTO bc_actor_blocks VALUES ('beta','alpha')");
    advance(7 * DAY);
    expect(service.resumeDue()).toBe(0);
    expect(service.metrics()).toMatchObject({ opportunities: 0, prechatParticipants: 0 });
    expect(service.list("alpha").opportunities).toEqual([]);
  });

  it("applies direction, a seven-day pause, and a durable block to the respective scopes", () => {
    const { service, advance } = setup();
    service.save("f", { ...launch, modes: ["workshop", "project"] });
    service.save("b", { ...community, modes: ["workshop", "project"], sharing: { ...open, audience: "public" } });
    const both = service.list("f").opportunities;
    expect(both).toHaveLength(2);
    const id = both[1]?.opportunityId ?? "";
    service.feedback("f", both[0]?.opportunityId ?? "", "direction");
    expect(service.list("b").opportunities).toHaveLength(1);
    service.feedback("f", id, "busy");
    expect(service.list("b").opportunities).toEqual([]);
    expect(() => service.resolve("f", id)).toThrow(apiError(404));
    advance(7 * DAY);
    service.feedback("f", id, "block");
    service.save("b", { ...community, alias: "换名" });
    expect(service.list("f").opportunities).toEqual([]);
    expect(service.list("f").publicIntents).toEqual([]);
  });
});
