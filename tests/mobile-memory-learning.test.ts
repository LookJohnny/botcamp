import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { MemorySuggestion } from "../packages/contracts/src/personal-agent.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { memorySuggestions, resolveSuggestion } from "../services/api/src/botrank/memory-learning.js";
import { learning } from "../services/api/src/botrank/store.js";
import { collaborationFor } from "../services/api/src/a2a/v55-projects.js";

const gateways: BotCampApiGateway[] = [];
afterEach(() => {
  for (const gateway of gateways.splice(0)) gateway.close();
  vi.useRealTimers();
});

function network() {
  const gateway = new BotCampApiGateway({ deploymentMode: "saas", cleanWorkspaceBootstrap: true,
    autoSeedPlatform: false, allowDevImpersonation: false });
  gateways.push(gateway);
  const store = gateway.platformStore, rank = botRankFor(store);
  const person = (handle: string) => {
    const { actor } = store.registerHumanAccount({ handle, display_name: handle, password: "Aa!7" + randomUUID() });
    return actor.actor_id;
  };
  const publish = async (owner: string, text: string, extra: object = {}, circleId?: string) => {
    const { draftId } = await rank.request(owner, { kind: "preview", text, ...extra, circleId });
    return rank.request(owner, { kind: "publish", confirmed: true, draftId, circleId,
      alias: "合作方", summary: "意向", disclosed: [] });
  };
  return { store, rank, db: store.getDatabaseHandle(), person, publish };
}

const denied = expect.objectContaining({ httpStatus: 403 });
const unavailable = expect.objectContaining({ httpStatus: 409 });

function adopt(rank: ReturnType<typeof botRankFor>, owner: string, suggestion: MemorySuggestion, circleId?: string) {
  const suggestions = () => rank.personal(owner, { kind: "suggestions", circleId });
  const action = { kind: "adopt", suggestionId: suggestion.id, circleId, confirmed: true };
  expect(suggestions()).toMatchObject({ items: [], suggestions: [suggestion] });
  expect(() => rank.personal(owner, { ...action, confirmed: false })).toThrow(denied);
  expect(suggestions().items).toEqual([]);
  // The service re-derives all proposed text and permission fields.
  const saved = rank.personal(owner, { ...action, item: { text: "冒充履约证明", scope: "matching" } });
  const [item] = saved.items;
  if (!item) throw Error("Missing adopted suggestion");
  expect(item).toMatchObject({ ...suggestion.item, scope: "private",
    evidence: { origin: suggestion.origin, observedAt: suggestion.observedAt, verified: suggestion.origin === "outcome" },
    history: [{ event: "adopted", scope: "private" }] });
  expect(item.circleId).toBe(circleId);
  expect(JSON.stringify(saved)).not.toContain(suggestion.id);
  expect(suggestions().suggestions).toEqual([]);
  expect(rank.personal(owner, action).items).toEqual(saved.items);
  expect(() => rank.personal(owner, { kind: "replace", circleId, confirmed: true, id: item.id, version: item.version,
    item: { ...item, scope: "matching" } })).toThrow(denied);
  return { item, action };
}

it("uses only the jointly approved current artifact and forgets the suggestion on a new round", () => {
  const { person, store, db, rank } = network();
  const service = collaborationFor(store);
  const a = person("mem_host"), b = person("mem_guest"), visitor = person("mem_outsider");
  for (const who of [a, b]) {
    service.act(who, { kind: "save", intent: {
      alias: who === a ? "产品方" : "活动方", goal: who === a ? "增长" : "实操课",
      offers: who === a ? ["试用产品"] : ["社群成员"], needs: who === a ? ["试用团队"] : ["实操课题"],
      availability: "本周", term: "either", modes: ["workshop"], confirmed: true,
      proof: "私人材料", sharing: { audience: "members", relay: ["goal", "offers", "needs", "availability"],
        identity: "alias", prechat: true, expiresAt: new Date(Date.now() + 864000000).toISOString() },
    } });
  }
  const opportunityId = service.home(a).discovery.opportunities[0]?.opportunityId;
  service.act(a, { kind: "invite", opportunityId, text: "一起合作" });
  const projectId = service.home(a).projects[0]?.id;
  if (!projectId) throw Error("Expected project");
  service.act(b, { kind: "accept", projectId });
  const message = { kind: "message", projectId, text: "@青禾 @海星 写私人手册" };
  service.act(a, message);
  const base = { projectId, round: 1, confirmed: true };
  for (const who of [a, b]) service.act(who, { ...base, kind: "grant", provider: "manual" });
  for (const who of [a, a, b, a, b]) {
    const step = service.home(who).projects[0]?.manualStep;
    service.act(who, { ...base, kind: "submit-step", stepId: step?.id, text: "私人手册草稿" });
  }
  const hash = service.home(a).projects[0]?.artifact?.hash;
  const approval = { ...base, kind: "approve", hash };
  service.act(a, approval);
  expect(memorySuggestions(db, a)).toEqual([]);
  service.act(b, approval);
  const [result] = memorySuggestions(db, a);
  if (!result) throw Error("Expected delivery suggestion");
  expect(result).toMatchObject({ origin: "outcome", item: { scope: "private", kind: "ability", basis: "inferred" } });
  expect(result.item.text).toContain("参与");
  expect(JSON.stringify(result)).not.toMatch(/私人|手册|草稿|产品方|活动方/);
  for (const secret of [projectId, a, b, hash]) expect(JSON.stringify(result)).not.toContain(secret);
  expect(memorySuggestions(db, visitor)).toEqual([]);
  expect(memorySuggestions(db, b)).toHaveLength(1);
  expect(resolveSuggestion(db, b, result.id)).toBeUndefined();
  expect(resolveSuggestion(db, a, result.id)).toEqual(result);
  expect(db.prepare("SELECT count(*) AS n FROM br_personal").get()?.n).toBe(0);
  const { action } = adopt(rank, a, result);
  expect(() => rank.personal(visitor, action)).toThrow(unavailable);
  expect(() => rank.personal(b, action)).toThrow(unavailable);
  service.act(a, message);
  expect(resolveSuggestion(db, a, result.id)).toBeUndefined();
  expect(rank.personal(a, { kind: "list" }).items).toEqual([]);
  expect(() => rank.personal(a, action)).toThrow(unavailable);
});

it("limits attested work to the subject, preserving team attribution and enforcing revocation", async () => {
  const { person, db, rank, publish } = network();
  const buyer = person("mem_customer"), seller = person("mem_supplier");
  await publish(seller, "提供系统性能调优", { domain: "custom", role: "supply", fields: { skill: "KV Cache" } });
  const deal = await publish(buyer, "采购性能调优服务", { domain: "custom", role: "demand",
    constraints: [{ op: "eq", field: "skill", value: "KV Cache" }] });
  const matchId = deal.cards[0]?.matchId;
  const act = async (who: string, action: object) =>
    (await rank.request(who, { kind: "negotiate", confirmed: true, matchId, action })).negotiation;
  await act(buyer, { op: "open" });
  const offered = await act(seller, { op: "offer", version: 1, formal: true,
    proposals: [{ scope: "KV Cache 未公开条款", priceMinor: 13279, currency: "CNY" }] });
  const hash = offered?.rounds[0]?.proposals[0]?.hash;
  await act(buyer, { op: "confirm", version: 2, hash });
  await act(seller, { op: "confirm", version: 3, hash });
  await act(buyer, { op: "complete", version: 4, hash });
  expect(memorySuggestions(db, seller)).toEqual([]);
  await act(seller, { op: "complete", version: 5, hash });
  expect(memorySuggestions(db, seller)).toEqual([]);
  const proof = { kind: "attest", confirmed: true, matchId, skill: "KV Cache", contribution: "team" };
  await rank.request(buyer, proof);
  const [result] = memorySuggestions(db, seller);
  if (!result) throw Error("Expected credential");
  expect(result.item.text).toMatch(/KV Cache.*团队/);
  expect(JSON.stringify(result)).not.toMatch(/未公开条款|13279|CNY|我负责/);
  expect(memorySuggestions(db, buyer)).toEqual([]);
  const { action, item } = adopt(rank, seller, result);
  await expect(rank.request(seller, { kind: "preview", text: "寻找项目", personalRef: { id: item.id, version: item.version } }))
    .rejects.toMatchObject({ httpStatus: 403 });
  await rank.request(buyer, { kind: "revokeAttestation", confirmed: true, matchId });
  expect(resolveSuggestion(db, seller, result.id)).toBeUndefined();
  expect(rank.personal(seller, { kind: "list" }).items).toEqual([]);
  expect(() => rank.personal(seller, action)).toThrow(unavailable);
  await rank.request(buyer, proof);
  expect(memorySuggestions(db, seller)).toHaveLength(1);
  expect(resolveSuggestion(db, seller, result.id)).toBeUndefined();
});

it("requires a live consent session and distinct human decisions and stops on changed outcomes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { person, publish, rank, db } = network();
  const who = person("mem_buyer");
  for (let index = 0; index < 4; index++) {
    await publish(person("mem_partner_" + index), "供应保温杯，单价19元，8天交货，支持定制包装，100个起订");
  }
  const results = await publish(who, "采购500个保温杯，必须定制包装，单价20元以内，最晚30天交货。");
  const consent = (enabled: boolean) => rank.request(who, { kind: "consent", confirmed: true, enabled });
  const feedback = (recommendationId: string, feedback: string, assistant = false) =>
    rank.request(who, { kind: "feedback", feedback, recommendationId }, () => true, assistant);
  expect(results.cards).toHaveLength(4);
  for (const card of results.cards) await feedback(card.recommendationId, "useful");
  expect(memorySuggestions(db, who)).toEqual([]);
  const { cards } = await consent(true);
  const [a, b, c, d] = cards;
  if (!a || !b || !c || !d) throw Error("Expected 4 live cards");
  expect(memorySuggestions(db, who)).toEqual([]);
  for (const card of cards) {
    await feedback(card.recommendationId, "useful", true);
    await feedback(card.recommendationId, "viewed");
    await feedback(card.recommendationId, "completed");
  }
  expect(memorySuggestions(db, who)).toEqual([]);
  await feedback(a.recommendationId, "useful");
  await feedback(a.recommendationId, "negotiate");
  await feedback(b.recommendationId, "useful");
  expect(memorySuggestions(db, who)).toEqual([]);
  await feedback(c.recommendationId, "negotiate");
  const [result] = memorySuggestions(db, who);
  if (!result) throw Error("Expected preference");
  expect(result).toMatchObject({ origin: "preference", item: { kind: "preference", basis: "inferred", scope: "private" } });
  expect(result.reason).toContain("3 位");
  expect(JSON.stringify(result)).not.toMatch(/19元|20元|保温杯|mem_partner|100个/);
  const { action, item } = adopt(rank, who, result);
  await feedback(d.recommendationId, "useful");
  expect(rank.personal(who, { kind: "list" }).items).toEqual([item]);
  expect(resolveSuggestion(db, who, result.id)?.reason).toContain("4 位");
  await feedback(d.recommendationId, "later");
  expect(resolveSuggestion(db, who, result.id)?.reason).toContain("3 位");
  expect(db.prepare("SELECT id FROM br_personal WHERE owner=?").all(who)).toHaveLength(1);
  await consent(false);
  expect(db.prepare("SELECT id FROM br_personal WHERE owner=?").all(who)).toHaveLength(0);
  expect(rank.personal(who, { kind: "list" }).items).toEqual([]);
  expect(() => rank.personal(who, action)).toThrow(unavailable);
  expect(resolveSuggestion(db, who, result.id)).toBeUndefined();
  const fresh = await consent(true);
  expect(memorySuggestions(db, who)).toEqual([]);
  for (const card of fresh.cards.slice(0, 3)) await feedback(card.recommendationId, "useful");
  const [current] = memorySuggestions(db, who);
  if (!current || !fresh.cards[0]) throw Error("Expected new consent session");
  expect(current.id).not.toBe(result.id);
  learning(db).outcome({ viewerId: who, scope: "members", matchId: fresh.cards[0].matchId,
    kind: "disputed", source: "platform", evidenceId: randomUUID() });
  expect(resolveSuggestion(db, who, current.id)).toBeUndefined();
});

it("keeps circle votes separate, re-checks audience access and expires old evidence", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { person, publish, rank, db, store } = network();
  const founder = person("mem_founder"), who = person("mem_member");
  const { circle } = store.circleHub(founder, { kind: "create", confirmed: true, name: "杭州网球", description: "周末",
    policy: { template: "buddy", region: "only", city: "杭州", tags: ["网球"], admission: "open", fields: [],
      rules: "约球", kinds: ["buddy", "event"], autoMatch: true, moderate: false } });
  if (!circle) throw Error("Expected circle");
  const circleId = circle.id, text = "杭州周六上午网球3.5级，只打单打";
  const players = [person("mem_player1"), person("mem_player2")];
  for (const account of [...players, who])
    store.circleHub(account, { kind: "join", confirmed: true, circleId });
  await publish(founder, text, {}, circleId);
  await rank.request(who, { kind: "consent", circleId, enabled: true, confirmed: true });
  for (const player of players) await publish(player, text, {}, circleId);
  const { cards } = await publish(who, text, {}, circleId);
  expect(cards).toHaveLength(3);
  for (const card of cards)
    await rank.request(who, { kind: "feedback", circleId, recommendationId: card.recommendationId, feedback: "useful" });
  const [suggestion] = memorySuggestions(db, who, circleId);
  if (!suggestion) throw Error("Expected sport preference");
  expect(suggestion.item.text).toContain("运动");
  expect(memorySuggestions(db, who)).toEqual([]);
  expect(resolveSuggestion(db, who, suggestion.id)).toBeUndefined();
  expect(memorySuggestions(db, founder, circleId)).toEqual([]);
  const block = { blocker_actor_id: founder, blocked_actor_id: who };
  store.governance.blockActor(block);
  expect(resolveSuggestion(db, who, suggestion.id, circleId)).toBeUndefined();
  store.governance.unblockActor(block);
  expect(resolveSuggestion(db, who, suggestion.id, circleId)).toEqual(suggestion);
  const { action } = adopt(rank, who, suggestion, circleId);
  expect(rank.personal(who, { kind: "list" }).items).toEqual([]);
  expect(() => rank.personal(who, { ...action, circleId: undefined })).toThrow(unavailable);
  vi.setSystemTime(Date.now() + 30 * 86_400_000);
  expect(() => rank.personal(who, action)).toThrow(unavailable);
  expect(rank.personal(who, { kind: "list", circleId }).items).toEqual([]);
  expect(resolveSuggestion(db, who, suggestion.id, circleId)).toBeUndefined();
  store.circleHub(founder, { kind: "remove", confirmed: true, circleId, handle: "mem_member" });
  expect(() => rank.personal(who, action)).toThrow(denied);
  expect(() => rank.personal(who, { kind: "suggestions", circleId })).toThrow(denied);
  expect(() => memorySuggestions(db, who, circleId)).toThrow(denied);
  expect(() => resolveSuggestion(db, who, suggestion.id, circleId)).toThrow();
});
