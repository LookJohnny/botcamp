import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BotRankNegotiationAction, BotRankNegotiationView, BotRankTerms,
} from "../packages/contracts/src/botrank-market.js";
import { BotRankNegotiations } from "../services/api/src/botrank/negotiation.js";

const files: string[] = [];
const databases: DatabaseSync[] = [];
const now = Date.parse("2026-10-12T00:00:00Z");
const terms: BotRankTerms = {
  scope: "定制印刷", currency: "CNY", priceMinor: 2200, quantity: 500, unit: "件", deliveryDays: 8,
  quality: "按样品验收", payment: "签收后支付", afterSales: "一年内换货", termDays: 45, agentCostMinor: 30,
};
const slow: BotRankTerms = { ...terms, priceMinor: 1900, deliveryDays: 25 };
const view = { op: "view" } as const;
const open = { op: "open" } as const;
function termsHash(room: BotRankNegotiationView, index = 0) {
  const hash = room.rounds.at(-1)?.proposals[index]?.hash;
  if (!hash) throw new Error("Expected a proposal");
  return hash;
}

function setup(path = ":memory:") {
  let time = now;
  const db = new DatabaseSync(path);
  databases.push(db);
  const engine = new BotRankNegotiations(db, () => time);
  function party(actorId: string, peerId: string, matchId = "trade", human = true) {
    return (action: BotRankNegotiationAction) => engine.act({ actorId, peerId, matchId, human }, action);
  }
  return {
    db, engine, party, buyer: party("b", "s"), seller: party("s", "b"),
    bot: party("b", "s", "trade", false), tick: (ms: number) => { time += ms; },
  };
}
afterEach(() => {
  while (databases.length) databases.pop()?.close();
  while (files.length) rmSync(String(files.pop()), { recursive: true, force: true });
});

describe("Persistent bilateral negotiations", () => {
  it("keeps approvals tied to one formal revision and a separate delivery acknowledgement", () => {
    const { buyer, seller, bot, party, db } = setup();
    expect(() => buyer(view)).toThrow();
    const start = buyer(open);
    expect(seller(open).negotiationId).toEqual(start.negotiationId);
    expect(() => party("c", "s")(view)).toThrow();
    expect(() => party("b", "c")(view)).toThrow();
    const tentative = seller({ op: "offer", formal: false, proposals: [terms], version: 1 });
    expect(() => buyer({ op: "confirm", hash: termsHash(tentative), version: 2 })).toThrow();
    const offer = buyer({ op: "offer", formal: true, proposals: [terms, slow], version: 2 });
    const accepted = buyer({ op: "confirm", hash: termsHash(offer), version: 3 });
    expect(accepted.confirmedByMe).toBe(true);
    expect(() => seller({ op: "confirm", hash: termsHash(offer, 1), version: 4 })).toThrow();
    const revised = seller({ op: "offer", formal: true, proposals: [slow], version: 4 });
    expect(revised.confirmedByPeer).toBe(false);
    expect(() => buyer({ op: "confirm", hash: termsHash(offer), version: 5 })).toThrow();
    const hash = termsHash(revised);
    expect(() => bot({ op: "confirm", hash, version: 5 })).toThrow();
    expect(() => buyer({ op: "confirm", hash, version: 4 })).toThrow();
    buyer({ op: "confirm", hash, version: 5 });
    const signed = seller({ op: "confirm", hash, version: 6 });
    expect(signed.state).toBe("confirmed");
    expect(signed.receiptHash).toMatch(/^[0-9a-f]{64}$/);
    expect(buyer(view).receiptHash).toBe(signed.receiptHash);
    expect(() => seller({ op: "offer", formal: true, proposals: [terms], version: 7 })).toThrow();
    expect(() => bot({ op: "complete", hash, version: 7 })).toThrow();
    expect(buyer({ op: "complete", hash, version: 7 }).state).toBe("confirmed");
    expect(seller({ op: "complete", hash, version: 8 }).state).toBe("completed");
    expect(db.prepare("SELECT COUNT(*) AS n FROM botrank_negotiations").get()?.n).toBe(1);
  });

  it("pre-screens approved delegated terms again against both current intents", () => {
    const { buyer, engine } = setup();
    buyer(open);
    buyer({ op: "policy", version: 1, policy: { alternatives: [terms, slow] } });
    const agent = { actorId: "b", peerId: "s", matchId: "trade", human: false };
    for (const status of ["UNKNOWN", "VIOLATED"] as const) {
      expect(() => engine.act({ ...agent, checkTerms: () => status },
        { op: "delegate", version: 2 })).toThrow();
      expect(buyer(view).rounds).toHaveLength(0);
    }
    const round = engine.act({ ...agent, checkTerms: t => t.deliveryDays === 25 ? "SATISFIED" : "VIOLATED" },
      { op: "delegate", version: 2 });
    expect(round.rounds.at(-1)?.proposals[0]?.terms).toEqual(slow);
    expect(round.myPolicy).toBeUndefined();
  });

  it("uses approved alternatives, never leaks reserves and respects human takeover", () => {
    const { buyer, seller, bot } = setup();
    buyer(open);
    expect(() => bot({ op: "delegate", version: 1 })).toThrow();
    buyer({ op: "policy", policy: {
      currency: "CNY", maxPriceMinor: 2173, minQuantity: 500, maxDeliveryDays: 30, alternatives: [terms, slow],
    }, version: 1 });
    for (const peer of [bot, seller]) {
      const prior = peer(view);
      expect(prior.myPolicy).toBeUndefined();
      expect(JSON.stringify(prior)).not.toContain("2173");
    }
    expect(() => buyer({ op: "offer", formal: true, proposals: [terms], version: 2 })).toThrow();
    const sent = bot({ op: "delegate", version: 2 });
    expect(sent.rounds[0]).toMatchObject({ formal: false, source: "agent", proposals: [{ terms: slow }] });
    expect(sent.myPolicy).toBeUndefined();
    expect(() => bot({ op: "delegate", version: 3 })).toThrow();
    buyer({ op: "takeover", version: 3 });
    expect(buyer(view).myPolicy).toMatchObject({ maxPriceMinor: 2173 });
    expect(buyer(view).myPolicy?.alternatives).toBeUndefined();
    const high = seller({ op: "offer", formal: true, proposals: [terms], version: 4 });
    expect(() => bot({ op: "delegate", version: 5 })).toThrow();
    expect(() => buyer({ op: "confirm", version: 5, hash: termsHash(high) })).toThrow();
    expect(JSON.stringify(seller(view))).not.toContain("2173");
    expect(buyer({ op: "stop", version: 5 }).state).toBe("stopped");
    expect(() => seller({ op: "offer", formal: true, proposals: [slow], version: 6 })).toThrow();
    expect(buyer(open).state).toBe("stopped");
  });

  it("checks live intent constraints again before accepting a formal offer", () => {
    const { buyer, seller, engine } = setup();
    buyer(open);
    const offer = seller({ op: "offer", formal: true, version: 1, proposals: [terms] });
    for (const status of ["UNKNOWN", "VIOLATED"] as const) {
      expect(() => engine.act({ actorId: "b", peerId: "s", matchId: "trade", human: true, checkTerms: () => status },
        { op: "confirm", hash: termsHash(offer), version: 2 })).toThrow();
    }
    expect(buyer(view).confirmedByMe).toBe(false);
  });

  it("rejects malformed public fields, missing units and non-comparable monetary limits", () => {
    const { buyer } = setup();
    buyer(open);
    for (const value of [{ ...terms, maxPriceMinor: 99 }, { ...terms, currency: "UNKNOWN" },
      { ...terms, unit: "" }, { ...terms, quantity: -3 }, { ...terms, priceMinor: 12.4 }]) {
      expect(() => buyer({ op: "offer", proposals: [value as BotRankTerms], formal: true, version: 1 })).toThrow();
    }
    expect(() => buyer({ op: "policy", policy: { maxPriceMinor: 99 }, version: 1 })).toThrow();
    expect(buyer(view).rounds).toHaveLength(0);
  });

  it("bounds communication, time and rounds without retaining rejected changes", () => {
    const { seller, buyer, party, tick } = setup();
    buyer({ ...open, maxRounds: 1, ttlSeconds: 2 });
    const offer = seller({ op: "offer", formal: true, proposals: [terms], version: 1 });
    expect(() => buyer({ op: "offer", formal: false, proposals: [slow], version: 2 })).toThrow();
    expect(buyer(view).budgetUsed).toBe(offer.budgetUsed);
    tick(2000);
    expect(buyer(view).state).toBe("expired");
    expect(() => seller({ op: "confirm", hash: termsHash(offer), version: 2 })).toThrow();
    const other = party("b", "s", "other");
    other({ ...open, tokenBudget: 2 });
    expect(() => other({ op: "offer", formal: true, proposals: [terms], version: 1 })).toThrow();
    expect(other(view).budgetUsed).toBe(0);
  });

  it("does not republish a duplicated set of terms by changing their order", () => {
    const { buyer } = setup();
    buyer(open);
    buyer({ op: "offer", formal: false, proposals: [terms, slow], version: 1 });
    expect(() => buyer({ op: "offer", formal: false, proposals: [slow, terms], version: 2 })).toThrow();
    expect(buyer(view).version).toBe(2);
  });

  it.each(["slot", "quantity"] as const)("atomically reserves %s after both approvals across connections", meter => {
    const dir = mkdtempSync(join(tmpdir(), "botrank-neg-"));
    files.push(dir);
    const file = join(dir, "trade.sqlite");
    const a = setup(file), b = setup(file);
    const submitted = (session: ReturnType<typeof setup>, client: string) => {
      const s = session.party("s", client, client);
      const c = session.party(client, "s", client);
      s(open);
      s({ op: "policy", version: 1, policy: {
        resource: { key: "stock", capacity: meter === "slot" ? 1 : 700, meter },
      } });
      c({ op: "policy", version: 2, policy: { resource: { key: "my-resources", capacity: 1, meter: "slot" } } });
      const hash = termsHash(s({ op: "offer", version: 3, formal: true, proposals: [terms] }));
      s({ op: "confirm", version: 4, hash });
      return { s, c, hash, sign: () => c({ op: "confirm", version: 5, hash }) };
    };
    const first = submitted(a, "one"), second = submitted(b, "two");
    const count = () => b.db.prepare("SELECT COUNT(*) AS n FROM botrank_capacity_claims").get()?.n;
    expect(count()).toBe(0);
    expect(first.sign().state).toBe("confirmed");
    expect(() => second.sign()).toThrow();
    expect(count()).toBe(2); // The losing buyer's own reservation was rolled back.
    expect(second.c(view).confirmedByMe).toBe(false);
    first.c({ op: "complete", hash: first.hash, version: 6 });
    expect(count()).toBe(2);
    first.s({ op: "complete", hash: first.hash, version: 7 });
    if (meter === "quantity") {
      expect(count()).toBe(1);
      expect(() => second.sign()).toThrow();
    } else {
      expect(count()).toBe(0);
      expect(second.sign().state).toBe("confirmed");
    }
  });

  it("allows only signatories to finish a binding agreement after the intent expires", () => {
    const { buyer, seller, engine, tick, db } = setup();
    buyer({ ...open, ttlSeconds: 1 });
    seller({ op: "policy", version: 1, policy: {
      maxPriceMinor: 2888, currency: "CNY", resource: { key: "appointment", capacity: 1, meter: "slot" },
    } });
    const hash = termsHash(seller({ op: "offer", formal: true, version: 2, proposals: [terms, slow] }));
    buyer({ op: "confirm", version: 3, hash });
    expect(engine.agreements("b")).toEqual([]);
    seller({ op: "confirm", version: 4, hash });
    tick(5000);
    engine.stopPending("trade");
    expect(engine.agreements("s")).toEqual(["trade"]);
    expect(engine.agreement("unrelated", "trade", view)).toBeUndefined();
    const receipt = engine.agreement("s", "trade", view);
    expect(receipt?.state).toBe("confirmed");
    expect(receipt?.rounds[0]?.proposals).toHaveLength(1);
    expect(receipt?.myPolicy).toBeUndefined();
    const count = () => db.prepare("SELECT COUNT(*) n FROM botrank_capacity_claims").get()?.n;
    engine.agreement("b", "trade", { op: "complete", version: 5, hash });
    expect(count()).toBe(1);
    expect(engine.agreement("s", "trade", { op: "complete", version: 6, hash })?.state).toBe("completed");
    expect(count()).toBe(0);
  });
  it("revocation cannot leave an unconfirmed proposal usable", () => {
    const { buyer, seller, engine } = setup();
    buyer(open);
    const hash = termsHash(seller({ op: "offer", formal: true, version: 1, proposals: [terms] }));
    buyer({ op: "confirm", version: 2, hash });
    engine.stopPending("trade");
    engine.stopPending("trade");
    expect(seller(view)).toMatchObject({ state: "stopped", confirmedByPeer: false });
    expect(engine.agreement("b", "trade", view)).toBeUndefined();
    expect(() => seller({ op: "confirm", version: 4, hash })).toThrow();
  });

  it("opens an existing WAL database, migrates twice, and checks pre/post migration backups", async () => {
    const dir = mkdtempSync(join(tmpdir(), "botrank-upgrade-"));
    files.push(dir);
    const path = join(dir, "existing.sqlite");
    const legacy = new DatabaseSync(path);
    databases.push(legacy);
    legacy.exec("PRAGMA journal_mode=WAL; CREATE TABLE legacy_proposals(id TEXT PRIMARY KEY); INSERT INTO legacy_proposals VALUES('prior')");
    const before = join(dir, "before.sqlite"), after = join(dir, "after.sqlite");
    await backup(legacy, before);
    const { seller, buyer } = setup(path);
    buyer(open);
    seller({ op: "policy", version: 1, policy: {
      minPriceMinor: 1880, currency: "CNY", resource: { key: "stock", capacity: 800, meter: "quantity" },
    } });
    const hash = termsHash(seller({ op: "offer", formal: true, version: 2, proposals: [terms] }));
    buyer({ op: "confirm", version: 3, hash });
    const receipt = seller({ op: "confirm", version: 4, hash });
    expect(setup(path).buyer(view).receiptHash).toBe(receipt.receiptHash);
    await backup(legacy, after);
    for (const file of [before, after]) {
      const copy = new DatabaseSync(file, { readOnly: true });
      databases.push(copy);
      expect(copy.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(copy.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0);
      expect(copy.prepare("SELECT id FROM legacy_proposals").get()?.id).toBe("prior");
      const hasTables = Boolean(copy.prepare("SELECT 1 FROM sqlite_master WHERE name='botrank_negotiations'").get());
      expect(hasTables).toBe(file === after);
      if (hasTables) {
        expect(copy.prepare("SELECT units FROM botrank_capacity_claims").get()?.units).toBe(500);
        expect(copy.prepare("SELECT json_extract(session_json,'$.receiptHash') AS h FROM botrank_negotiations").get()?.h)
          .toBe(receipt.receiptHash);
        expect(copy.prepare("SELECT COUNT(*) n FROM botrank_private_policies").get()?.n).toBe(1);
      }
    }
  });

  it("cooperates with an enclosing business transaction and its rollback", () => {
    const { db, buyer } = setup();
    db.exec("BEGIN IMMEDIATE");
    buyer(open);
    db.exec("ROLLBACK");
    expect(() => buyer(view)).toThrow();
  });
});
