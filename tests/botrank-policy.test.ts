import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { CircleBotRankPolicy, CircleHubView, CirclePolicy, RankView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const base: CirclePolicy = {
  template: "trade", region: "any", city: "", tags: ["制造"], admission: "open", fields: [],
  rules: "保温容器采购", kinds: ["demand", "supply"], autoMatch: true, moderate: false,
};
const strict: CircleBotRankPolicy = {
  strategy: "minimum", allowExchange: false, requireSample: true, requireReceiptHistory: true,
};
const terms = { scope: "保温杯含定制包装", currency: "CNY", priceMinor: 1900, quantity: 500, unit: "个", deliveryDays: 12 };
const title = { name: "保温杯进出口商会", description: "商品打样与贸易撮合", confirmed: true };
const supplier = "供应保温杯，12天交货，19元一个，支持定制包装，起订量200个。";
const demand = "采购500个保温杯，必须定制包装，单价不能超过20元，最晚30天交货。";
let gateway: BotCampApiGateway;
afterEach(() => gateway?.close());

async function setup(botRank?: CircleBotRankPolicy) {
  gateway = new BotCampApiGateway({ deploymentMode: "saas", platformDbPath: ":memory:", autoSeedPlatform: false,
    cleanWorkspaceBootstrap: true, allowDevImpersonation: false });
  const user = (handle: string) => {
    const { session_token: token } = gateway.platformStore.registerHumanAccount({
      handle, display_name: handle, password: randomUUID() + "Az!",
    });
    async function send<T>(path: string, body: object, status = 200) {
      const response = await gateway.dispatch({
        method: "POST", path: "/v1/platform/" + path, headers: { authorization: "Bearer " + token }, body,
      });
      expect(response.status, JSON.stringify(response.body).slice(0, 260)).toBe(status);
      return response.body as T;
    }
    const hub = (body: object, status?: number) => send<CircleHubView>("circle-hub", body, status);
    const rank = (body: object, status?: number) => send<RankView>("botrank", body, status);
    const publish = async (circleId: string, text: string, options: object = {}) => {
      const draft = await rank({ kind: "preview", text, circleId, ...options });
      return rank({ kind: "publish", circleId, draftId: draft.draftId, summary: "保温杯采购与供应",
        alias: handle, disclosed: ["product"], autonomy: "propose", confirmed: true });
    };
    return { hub, rank, publish, handle };
  };
  const owner = user("trade_founder"), seller = user("trade_factory"), buyer = user("trade_buyer");
  const policy = botRank ? { ...base, botRank } : base;
  const { circle } = await owner.hub({ kind: "create", policy, ...title });
  if (!circle) throw new Error("Expected a new circle");
  const circleId = circle.id;
  const join = { kind: "join", circleId, confirmed: true };
  await seller.hub(join);
  await buyer.hub(join);
  const configure = (version: number, policy: object) => ({ kind: "configure", ...title, circleId, version, policy });
  return { circleId, circle, configure, owner, buyer, seller };
}

it("requires a confirmed founder and a current version, rejects malformed settings and preserves legacy clients", async () => {
  const { circleId, circle, configure, owner, seller } = await setup();
  expect(circle.policy).toEqual(base);
  const changing = configure(circle.version, { ...base, botRank: strict });
  await seller.hub(changing, 403);
  await owner.hub({ kind: "promote", circleId, handle: seller.handle, confirmed: true });
  await seller.hub(changing, 403);
  await owner.hub({ ...changing, confirmed: false }, 400);
  for (const botRank of [false, "minimum", null, [], { strategy: "fastest" }, { strategy: 1 },
    { allowExchange: "false" }, { requireReceiptHistory: 1 }, { requireSample: null }, { allowAutoConfirm: true }]) {
    await owner.hub(configure(circle.version, { ...base, botRank }), 400);
  }
  expect((await owner.hub(changing)).circle?.policy.botRank).toEqual(strict);
  await owner.hub(changing, 409);
  const oldClient = await owner.hub(configure(circle.version + 1, { ...base, rules: "更新文字" }));
  expect(oldClient.circle?.policy.botRank).toEqual(strict);
  expect((await seller.hub({ kind: "view", circleId })).circle?.policy.botRank).toEqual(strict);
  expect((await owner.hub(configure(circle.version + 2, { ...base, botRank: {} }))).circle?.policy.botRank).toEqual({});
});

it("enforces dual sample acknowledgement and lets new suppliers earn permission through human negotiations", async () => {
  const { circleId, owner, seller, buyer } = await setup(strict);
  await seller.publish(circleId, supplier);
  const order = await buyer.publish(circleId, demand);
  const first = order.cards[0];
  if (!first) throw new Error("Expected a qualified product match");
  expect(first.status).toBe("SATISFIED");
  const { matchId } = first;
  await seller.rank({ kind: "list", circleId });
  const talk = async (actor: typeof buyer, action: object, status?: number, id = matchId) =>
    (await actor.rank({ kind: "negotiate", circleId, matchId: id, action, confirmed: true }, status)).negotiation;
  const sample = async (actor: typeof buyer, op: string, status?: number) =>
    (await actor.rank({ kind: "sample", circleId, matchId, op, confirmed: true }, status)).sample;
  const grant = { op: "policy", version: 1, policy: { alternatives: [terms] } };
  await talk(buyer, { op: "open" });
  await talk(buyer, grant);
  await buyer.rank({ kind: "feedback", circleId, recommendationId: first.recommendationId, feedback: "completed" });
  await talk(buyer, { op: "delegate", version: 2 }, 403);
  const offer = await talk(seller, { op: "offer", version: 2, formal: true, proposals: [terms] });
  const hash = offer?.rounds[0]?.proposals[0]?.hash;
  if (!hash) throw new Error("Expected an offer hash");
  const confirm = { op: "confirm", version: 3, hash };
  await talk(buyer, confirm, 409);
  await sample(owner, "view", 404);
  await sample(buyer, "received", 409);
  await sample(buyer, "sent", 403);
  expect(await sample(seller, "sent")).toEqual({ role: "supply", sent: true, received: false });
  await sample(seller, "received", 403);
  await talk(seller, confirm, 409);
  expect(await sample(buyer, "received")).toEqual({ role: "demand", sent: true, received: true });
  await sample(buyer, "received");
  const events = (await buyer.rank({ kind: "trace", circleId, recommendationId: first.recommendationId })).trace?.events;
  expect(events?.filter(event => event.kind === "sampled")).toHaveLength(1);
  await talk(buyer, confirm);
  expect((await talk(seller, { ...confirm, version: 4 }))?.state).toBe("confirmed");
  await talk(buyer, { op: "complete", version: 5, hash });

  // First acknowledgement is not a completed transaction. Test another buyer
  // in the same network, without injecting a proof into the reputation table.
  const second = (await owner.publish(circleId, demand)).cards[0];
  if (!second) throw new Error("Expected another qualified product match");
  await talk(owner, { op: "open" }, 200, second.matchId);
  await talk(owner, grant, 200, second.matchId);
  await talk(owner, { op: "delegate", version: 2 }, 403, second.matchId);
  expect((await talk(seller, { op: "complete", version: 6, hash }))?.state).toBe("completed");
  const next = await talk(owner, { op: "delegate", version: 2 }, 200, second.matchId);
  expect(next?.rounds[0]).toMatchObject({ source: "agent", formal: false });
});

it("blocks new external introductions after a founder closes exchange but honors existing revocations", async () => {
  const { circleId, circle, seller, buyer, owner, configure } = await setup();
  const { intentId } = await seller.publish(circleId, supplier);
  const identity = { kind: "identity", circleId };
  const audience = (await buyer.rank(identity)).issuer;
  const destination = { circleId, intentId, audience, confirmed: true };
  const letter = await seller.rank({ ...destination, kind: "export" });
  const grant = { kind: "import", circleId, issuer: letter.issuer, envelope: letter.envelope, confirmed: true };
  await buyer.rank(grant);
  await owner.hub(configure(circle.version, { ...base, botRank: { allowExchange: false } }));
  await buyer.rank(identity, 403);
  await seller.rank({ kind: "export", ...destination }, 403);
  await buyer.rank(grant, 403);
  const revocation = await seller.rank({ ...destination, kind: "revokeExport" });
  const accepted = await buyer.rank({ ...grant, envelope: revocation.envelope });
  expect(accepted.notice).toContain("撤销");
  expect((await seller.rank({ kind: "identity" })).issuer).toBeTruthy();
});

it("applies each founder's own bilateral objective to the same parties without turning preferences into hard filters", async () => {
  const { owner, seller, buyer } = await setup();
  const db = gateway.platformStore.getDatabaseHandle();
  const score = async (strategy: NonNullable<CircleBotRankPolicy["strategy"]>) => {
    const { circle } = await owner.hub({ kind: "create", ...title, policy: { ...base, botRank: { strategy } } });
    if (!circle) throw new Error("Expected circle");
    const circleId = circle.id;
    const join = { kind: "join", circleId, confirmed: true };
    await seller.hub(join);
    await buyer.hub(join);
    await seller.publish(circleId, supplier);
    const result = await buyer.publish(circleId, demand, {
      preferences: [{ weight: 10, rule: { op: "lt", field: "unit_price", value: 15 } }],
    });
    const card = result.cards[0];
    if (!card) throw new Error("Expected recommendation");
    expect(card.status).toBe("SATISFIED");
    const row = db.prepare("SELECT features FROM botrank_recommendations WHERE id=?").get(card.recommendationId);
    const features = JSON.parse(String(row?.features)) as { base: number; bilateral: number };
    expect(card.score).toBe(Math.round(features.base * 100));
    return features;
  };
  const m = await score("minimum"), h = await score("harmonic"), g = await score("geometric");
  expect(m.base).toBeCloseTo(m.bilateral);
  expect(m.base).toBeLessThan(h.base);
  expect(h.base).toBeLessThan(g.base);
  // Min and geometric mean determine the second utility, hence the harmonic mean.
  const other = g.base * g.base / m.base;
  expect(h.base).toBeCloseTo(2 * m.base * other / (m.base + other), 5);
});

it("binds the issuing organization to its founder and keeps personal and organization receipts separate",async()=>{
  const {circleId,owner,buyer,seller}=await setup();
  const preview={kind:"preview",text:supplier,organization:true};
  await seller.rank({...preview,circleId},403);
  await owner.rank(preview,403);
  await owner.rank({...preview,circleId,role:"demand"},403);
  await owner.rank({...preview,circleId,domain:"agent",role:"supply"},403);
  const own=await owner.publish(circleId,supplier,{organization:true});
  expect(own.intents[0]?.organizationName).toBe(title.name);
  const result=await buyer.publish(circleId,demand);
  const first=result.cards[0];
  if(!first)throw new Error("Missing issuer");
  expect(first.organizationName).toBe(title.name);
  const talk=async(who:typeof owner,action:object)=>(await who.rank({
    kind:"negotiate",circleId,matchId:first.matchId,action,confirmed:true})).negotiation;
  await talk(buyer,{op:"open"});
  await owner.rank({kind:"list",circleId});
  const proposal=await talk(owner,{op:"offer",version:1,formal:true,proposals:[terms]});
  const hash=proposal?.rounds[0]?.proposals[0]?.hash;
  if(!hash)throw new Error("Missing proposal");
  await talk(owner,{op:"confirm",version:2,hash});
  await talk(buyer,{op:"confirm",version:3,hash});
  await talk(owner,{op:"complete",version:4,hash});
  await talk(buyer,{op:"complete",version:5,hash});
  const read=async()=> (await buyer.rank({kind:"list",circleId})).cards[0];
  expect((await read())?.samples).toBe(1);
  await owner.rank({kind:"withdraw",circleId,intentId:own.intentId,confirmed:true});
  const personal=await owner.publish(circleId,supplier);
  const p=await read();
  expect(p?.samples).toBe(0);
  expect(p?.organizationName).toBeUndefined();
  await owner.rank({kind:"withdraw",circleId,intentId:personal.intentId,confirmed:true});
  await owner.publish(circleId,supplier,{organization:true});
  expect((await read())?.samples).toBe(1);
});
