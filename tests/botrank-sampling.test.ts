import { afterEach, beforeEach, expect, it } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { sampleProgress } from "../services/api/src/botrank/sampling.js";
import { digest, table } from "../services/api/src/botrank/store.js";

let store: PlatformStore;
let buyer: string, seller: string, outsider: string;

beforeEach(() => {
  store = new PlatformStore({ dbPath: ":memory:", autoSeed: false });
  const user = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: "Sample-confirmation-24!"
  }).actor.actor_id;
  buyer = user("recipient");
  seller = user("factory");
  outsider = user("observer");
});
afterEach(() => store.close());

async function trade(options: { sellerImpression?: boolean; open?: boolean; custom?: boolean; circleId?: string } = {}) {
  const service = botRankFor(store);
  const audience = options.circleId ? { circleId: options.circleId } : {};
  const scope = options.circleId ? "circle:" + options.circleId : "members";
  const db = store.getDatabaseHandle();
  const publish = async (who: string, text: string) => {
    const custom = !options.custom ? {} : who === seller
      ? { domain: "custom", role: "supply", fields: { skill: "PostgreSQL" } }
      : { domain: "custom", role: "demand", constraints: [{ op: "eq", field: "skill", value: "PostgreSQL" }] };
    const { draftId } = await service.request(who, { kind: "preview", ...audience, text, ...custom });
    return service.request(who, { kind: "publish", ...audience, confirmed: true, draftId, summary: text,
      alias: who === buyer ? "采购方" : "供应方", disclosed: [] });
  };
  const supply = await publish(seller, options.custom ? "提供技术服务" : "供应保温杯，单价18元，9天交货，支持定制包装，100个起订");
  const demand = await publish(buyer, options.custom ? "采购技术服务" : "采购600个保温杯，定制包装，单价不超过20元，最晚15天交货");
  const card = demand.cards[0];
  if (!card || card.status !== "SATISFIED") throw Error("Expected a trade eligible for negotiation");
  const { matchId } = card;
  const peerCard = options.sellerImpression === false ? undefined :
    (await service.request(seller, { kind: "list", ...audience })).cards[0];
  const talk = async (action: object) =>
    (await service.request(buyer, { kind: "negotiate", ...audience, matchId, confirmed: true, action })).negotiation;
  const session = options.open === false ? undefined : await talk({ op: "open" });
  const sample = (who: string, op: "sent" | "received" | "view") => sampleProgress(db, who, matchId, op, scope);
  const events = () => db.prepare("SELECT * FROM botrank_events WHERE match_id=? AND kind='sampled'").all(matchId);
  return { db, service, sample, talk, matchId, events, card, peerCard, supply, session };
}

it("requires a trade negotiation and blocks non-participants, wrong roles, invalid verbs and silent delegation", async () => {
  const { sample, events, talk, service, db, matchId } = await trade({ open: false });
  expect(() => sample(outsider, "view")).toThrow();
  expect(() => sample(seller, "sent")).toThrow();
  await talk({ op: "open" });
  expect(() => sample(buyer, "sent")).toThrow();
  expect(() => sample(seller, "received")).toThrow();
  expect(() => sample(buyer, "received")).toThrow();
  expect(() => sample(seller, "other" as "sent")).toThrow();
  expect(() => sampleProgress(db, seller, matchId, "view", "circle:other")).toThrow();
  const action = { kind: "sample", op: "sent", matchId };
  await expect(service.request(seller, action)).rejects.toMatchObject({ httpStatus: 403 });
  await expect(service.request(seller, { ...action, confirmed: true }, () => true, true))
    .rejects.toMatchObject({ httpStatus: 403 });
  expect(events()).toHaveLength(0);
  expect(table(db, "br_samples")).toBe(false);
});

it("reports one bilateral sample on both original cards and never marks an order delivered", async () => {
  const { db, service, matchId, events, session, card, peerCard } = await trade();
  const send = async (who: string, op: string) =>
    (await service.request(who, { kind: "sample", op, matchId, ...(op !== "view" ? { confirmed: true } : {}) }));
  const initial = { role: "supply", sent: false, received: false };
  expect(await send(seller, "view")).toMatchObject({ sample: initial });
  expect(await send(seller, "sent")).toMatchObject({ sample: { ...initial, sent: true } });
  expect(await send(buyer, "view")).toMatchObject({ sample: { role: "demand", sent: true, received: false } });
  expect(events()).toHaveLength(0);
  expect(await send(buyer, "received")).toMatchObject({ sample: { role: "demand", sent: true, received: true } });
  const prior = db.prepare("SELECT * FROM br_samples WHERE match_id=?").get(matchId);
  const receipt = digest("sample-v1", "members", matchId, String(session?.negotiationId), seller,
    String(prior?.sent_at), buyer, String(prior?.received_at));
  expect(prior).toMatchObject({ sender: seller, receiver: buyer, receipt });
  for (const [who, op] of [[seller, "sent"], [buyer, "received"]] as const) {
    const result = await send(who, op);
    expect(result).toMatchObject({ sample: { sent: true, received: true } });
    for (const id of [seller, buyer, receipt]) expect(JSON.stringify(result)).not.toContain(id);
  }
  expect(events()).toHaveLength(2);
  expect(events().every(e => e.evidence === receipt && e.source === "bilateral")).toBe(true);
  for (const [who, row] of [[buyer, card], [seller, peerCard]] as const) {
    const trace = (await service.request(who, { kind: "trace", recommendationId: row?.recommendationId })).trace;
    expect(trace?.events.filter(e => e.kind === "sampled")).toEqual([
      expect.objectContaining({ by: "bilateral", negotiationId: session?.negotiationId }),
    ]);
  }
  for (const tableName of ["botrank_proofs", "botrank_reputation", "botrank_capacity_claims"]) {
    expect(db.prepare("SELECT COUNT(*) n FROM " + tableName).get()?.n).toBe(0);
  }
  expect(db.prepare("SELECT session_json FROM botrank_negotiations WHERE match_id=?").get(matchId)?.session_json)
    .toContain('"state":"open"');
});

it("rolls back both the receipt and earlier attribution if a later write fails", async () => {
  const { db, sample, events } = await trade();
  sample(seller, "sent");
  db.exec(`CREATE TRIGGER sample_failure BEFORE INSERT ON botrank_events
    WHEN NEW.kind='sampled' AND EXISTS(SELECT 1 FROM botrank_events WHERE kind='sampled')
    BEGIN SELECT RAISE(ABORT,'fixture write failed'); END;`);
  expect(() => sample(buyer, "received")).toThrow("fixture write failed");
  expect(sample(seller, "view")).toEqual({ role: "supply", sent: true, received: false });
  expect(events()).toHaveLength(0);
  db.exec("DROP TRIGGER sample_failure");
  sample(buyer, "received");
  expect(events()).toHaveLength(2);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("does not fabricate a missing exposure or backfill a later recommendation", async () => {
  const { sample, events, service, db, matchId } = await trade({ sellerImpression: false });
  sample(seller, "sent");
  sample(buyer, "received");
  expect(events().map(e => e.viewer)).toEqual([buyer]);
  expect(db.prepare("SELECT COUNT(*) n FROM botrank_recommendations WHERE match_id=?").get(matchId)?.n).toBe(1);
  await service.request(seller, { kind: "list" });
  sample(buyer, "received");
  expect(events().map(e => e.viewer)).toEqual([buyer]);
});

it("rejects non-trade parties even when the same two people negotiated terms", async () => {
  const { sample } = await trade({ custom: true });
  expect(() => sample(seller, "sent")).toThrow();
  expect(() => sample(buyer, "view")).toThrow();
});

it.each(["block", "withdraw", "stop", "expire", "peer"])("rechecks %s before confirming receipt", async change => {
  const { sample, events, service, supply, talk, db, matchId } = await trade();
  sample(seller, "sent");
  if (change === "block") store.governance.blockActor({ blocker_actor_id: buyer, blocked_actor_id: seller });
  if (change === "withdraw") await service.request(seller, { kind: "withdraw", intentId: supply.intentId, confirmed: true });
  if (change === "stop") await talk({ op: "stop", version: 1 });
  if (change === "expire") db.prepare(`UPDATE botrank_negotiations
    SET session_json=json_set(session_json,'$.expiresAt','2001-01-01T00:00:00Z') WHERE match_id=?`).run(matchId);
  if (change === "peer") db.prepare("UPDATE botrank_negotiations SET first_owner=? WHERE match_id=?").run(outsider, matchId);
  expect(() => sample(buyer, "received")).toThrow();
  expect(events()).toHaveLength(0);
  expect(db.prepare("SELECT receiver FROM br_samples WHERE match_id=?").get(matchId)?.receiver).toBeNull();
});

it("binds a sample to its circle and cascades record removal when the member leaves", async () => {
  const { circle } = store.circleHub(seller, { kind: "create", confirmed: true, name: "保温杯贸易", description: "交流",
    policy: { template: "trade", region: "any", city: "", tags: ["保温杯"], admission: "open", rules: "",
      kinds: ["supply", "demand"], autoMatch: true, moderate: false, fields: [] } });
  const circleId = circle?.id;
  if (!circleId) throw Error("Expected a trade circle");
  store.circleHub(buyer, { kind: "join", confirmed: true, circleId });
  const { service, sample, db, matchId } = await trade({ circleId });
  const sent = { kind: "sample", op: "sent", matchId, confirmed: true };
  await expect(service.request(seller, sent)).rejects.toMatchObject({ httpStatus: 404 });
  expect(await service.request(seller, { ...sent, circleId })).toMatchObject({ sample: { sent: true } });
  expect(sample(buyer, "view")).toMatchObject({ sent: true, received: false });
  store.circleHub(seller, { kind: "remove", circleId, handle: "recipient", confirmed: true });
  expect(() => sample(buyer, "received")).toThrow();
  expect(() => sample(seller, "view")).toThrow();
  expect(db.prepare("SELECT count(*) n FROM br_samples WHERE match_id=?").get(matchId)?.n).toBe(0);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("can record a shipment after agreeing but does not consume the signed order", async () => {
  const { db, talk, matchId, service, sample } = await trade();
  const proposal = { scope: "定制样品", priceMinor: 1800, currency: "CNY", quantity: 600, unit: "个", deliveryDays: 9 };
  const offer = await talk({ op: "offer", formal: true, proposals: [proposal], version: 1 });
  const hash = offer?.rounds[0]?.proposals[0]?.hash;
  if (!hash) throw Error("No formal offer");
  await talk({ op: "confirm", version: 2, hash });
  const accepted = await service.request(seller, { kind: "negotiate", confirmed: true, matchId,
    action: { op: "confirm", version: 3, hash } });
  expect(accepted.negotiation?.state).toBe("confirmed");
  sample(seller, "sent");
  sample(buyer, "received");
  expect(await talk({ op: "view" })).toMatchObject({ state: "confirmed", version: 4,
    receiptHash: accepted.negotiation?.receiptHash, completedByMe: false, completedByPeer: false });
  expect(db.prepare("SELECT count(*) n FROM botrank_proofs").get()?.n).toBe(0);
});
