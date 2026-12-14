import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { RegionRelay, assertRegionLock, type RelayConfig } from "../services/api/src/a2a/region-relay.js";

const databases: DatabaseSync[] = [];
const secret = randomBytes(32).toString("hex");
const cn: RelayConfig = { region: "cn", peerUrl: "https://us.invalid", secret, concurrency: 4 };
const us: RelayConfig = { region: "us", peerUrl: "https://cn.invalid", secret, concurrency: 2 };

function db() {
  const result = new DatabaseSync(":memory:");
  databases.push(result);
  return result;
}

function transport(exchange: (packet: unknown) => unknown) {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    Response.json(await exchange(JSON.parse(String(init.body)))));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const store of databases.splice(0)) if (store.isOpen) store.close();
});

it("drains a pre-upgrade queue in v1, rejects mixed versions and preserves the original cutover", async () => {
  const source = db(), destination = db();
  const oldCn = { ...cn, concurrency: 1 };
  const oldUs = { ...us, concurrency: 1 };
  assertRegionLock(source, oldCn);
  source.exec(`CREATE TABLE region_outbox(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, payload TEXT,
      state TEXT DEFAULT 'pending', done INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
      retry_after INTEGER DEFAULT 0);`);
  source.prepare("INSERT INTO region_outbox(id,payload) VALUES (?,?)").run(randomUUID(), '"legacy"');
  expect(() => new RegionRelay(source, cn, vi.fn())).toThrow(/Drain/);
  const original = new RegionRelay(source, oldCn, vi.fn());
  const received = vi.fn();
  let peer = new RegionRelay(destination, oldUs, received);
  transport(packet => peer.handle(packet));
  expect(original.backlog()).toEqual({ pending: 1, oldestAgeMs: null, maxAttempts: 0 });
  await original.flush();
  expect(received).toHaveBeenCalledWith("legacy");
  original.close();

  const sender = new RegionRelay(source, cn, vi.fn());
  expect(() => assertRegionLock(source, oldCn)).toThrow(/mismatch/);
  expect(() => assertRegionLock(source, { ...cn, peerUrl: "https://another.invalid" })).toThrow(/mismatch/);
  const id = sender.enqueue({ projectId: "A" });
  await sender.flush();
  expect(sender.status(id)).toBe("pending");
  await expect(sender.query({ type: "search", query: "" })).rejects.toMatchObject({ httpStatus: 503 });
  expect(received).toHaveBeenCalledTimes(1);
  const wrongHistory = new RegionRelay(db(), us, vi.fn());
  transport(packet => wrongHistory.handle(packet));
  await sender.flush();
  expect(sender.status(id)).toBe("pending");
  peer.close();
  peer = new RegionRelay(destination, us, received);
  transport(packet => peer.handle(packet));
  vi.useFakeTimers();
  vi.advanceTimersByTime(1_001);
  await sender.flush();
  expect(sender.status(id)).toBe("delivered");
  expect(received).toHaveBeenCalledTimes(2);
  expect(sender.backlog()).toEqual({ pending: 0, oldestAgeMs: 0, maxAttempts: 0 });
});

it("keeps receipts across restart and preserves order through cancellations, rejection and a lost ACK", async () => {
  const source = db(), destination = db();
  const received: unknown[] = [];
  const apply = (value: unknown) => {
    if ((value as { n: number }).n === 3) receiver.handle(null); // terminal policy refusal
    received.push(value);
  };
  let receiver = new RegionRelay(destination, us, apply);
  let sender = new RegionRelay(source, cn, vi.fn());
  let lose = true;
  transport(packet => {
    const receipt = receiver.handle(packet);
    if (lose) {
      lose = false;
      throw new Error("simulated lost response");
    }
    return receipt;
  });
  const one = sender.enqueue({ projectId: "A", n: 1 });
  const two = sender.enqueue({ projectId: "A", n: 2 });
  const three = sender.enqueue({ projectId: "A", n: 3 });
  const four = sender.enqueue({ projectId: "A", n: 4 });
  const other = sender.enqueue({ projectId: "B", n: 1 });
  await Promise.all([sender.flush(), sender.flush()]);
  expect(sender.status(other)).toBe("delivered");
  expect(sender.backlog()).toMatchObject({ pending: 4, maxAttempts: 1 });
  sender.cancel(one); // The peer's committed receipt wins.
  sender.cancel(two);
  expect(sender.backlog().pending).toBe(4);
  sender.close();
  receiver.close();
  sender = new RegionRelay(source, { ...cn, concurrency: 2 }, vi.fn());
  receiver = new RegionRelay(destination, us, apply);
  await sender.flush();
  expect([one, two, three, four].map(id => sender.status(id)))
    .toEqual(["delivered", "rejected", "rejected", "delivered"]);
  expect(received).toEqual([{ projectId: "A", n: 1 }, { projectId: "B", n: 1 }, { projectId: "A", n: 4 }]);
  expect(source.prepare("SELECT COUNT(*) AS n FROM region_outbox WHERE payload IS NOT NULL").get()?.n).toBe(0);
  expect(destination.prepare("SELECT COUNT(*) AS n FROM region_inbox").get()?.n).toBe(5);
});

it("binds ordering to the signed predecessor for each project and rejects out-of-order delivery", async () => {
  const sender = new RegionRelay(db(), cn, vi.fn());
  const peer = new RegionRelay(db(), us, () => ({}));
  const packets: unknown[] = [];
  transport(packet => {
    packets.push(packet);
    return peer.handle(packet);
  });
  sender.enqueue({ projectId: "A", n: 1 });
  sender.enqueue({ projectId: "A", n: 2 });
  sender.enqueue({ projectId: "B", n: 1 });
  await sender.flush();
  expect(packets).toHaveLength(3);
  const apply = vi.fn();
  const recovering = new RegionRelay(db(), us, apply);
  const [first, independent, second] = packets;
  expect(() => recovering.handle(second)).toThrow(/could not be confirmed/);
  expect(apply).not.toHaveBeenCalled();
  recovering.handle(independent);
  recovering.handle(first);
  recovering.handle(second);
  recovering.handle(first);
  expect(apply.mock.calls.map(([value]) => value)).toEqual([
    { projectId: "B", n: 1 }, { projectId: "A", n: 1 }, { projectId: "A", n: 2 },
  ]);
  const packet = first as { message: string; mac: string };
  const modified = { ...JSON.parse(Buffer.from(packet.message, "base64").toString()), previous: 10 };
  expect(() => recovering.handle({ ...packet, message: Buffer.from(JSON.stringify(modified)).toString("base64") }))
    .toThrow(/refused/);
});

it("lets other projects arrive during a stalled request and keeps later messages behind a retry", async () => {
  vi.useFakeTimers();
  const blocked = Promise.withResolvers<boolean>();
  const sender = new RegionRelay(db(), cn, vi.fn());
  const apply = vi.fn();
  const peer = new RegionRelay(db(), us, apply);
  let attempt = 0;
  transport(async packet => {
    attempt++;
    if (attempt === 1) {
      await blocked.promise;
      throw new Error("retry");
    }
    if (attempt === 3) throw new Error("retry");
    return peer.handle(packet);
  });
  const first = sender.enqueue({ projectId: "A", n: 1 });
  const later = sender.enqueue({ projectId: "A", n: 2 });
  const stuck = sender.flush();
  await vi.advanceTimersByTimeAsync(1_000);
  const independent = sender.enqueue({ projectId: "B", n: 1 });
  const next = sender.flush();
  await vi.advanceTimersByTimeAsync(1);
  expect(sender.status(independent)).toBe("delivered");
  expect(sender.status(later)).toBe("pending");
  blocked.resolve(true);
  await Promise.all([stuck, next]);
  await sender.flush();
  expect(sender.backlog()).toEqual({ pending: 2, oldestAgeMs: 1_001, maxAttempts: 2 });
  await sender.flush();
  expect(attempt).toBe(3);
  expect(sender.status(first)).toBe("pending");
  vi.advanceTimersByTime(1_000);
  await sender.flush();
  expect(sender.backlog().pending).toBe(0);
  expect(apply.mock.calls.map(([value]) => value)).toEqual([
    { projectId: "B", n: 1 }, { projectId: "A", n: 1 }, { projectId: "A", n: 2 },
  ]);
});

it("models 200 ms round trips across eight projects with bounded concurrency and per-project FIFO", async () => {
  vi.useFakeTimers();
  async function simulate(concurrency: number) {
    const sender = new RegionRelay(db(), { ...cn, concurrency }, vi.fn());
    const apply = vi.fn();
    const peer = new RegionRelay(db(), { ...us, concurrency }, apply);
    let active = 0, peak = 0;
    transport(async packet => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 200));
      active--;
      return peer.handle(packet);
    });
    for (let n = 0; n < 4; n++) {
      for (let i = 0; i < 8; i++) sender.enqueue({ projectId: String(i), n });
    }
    const start = Date.now();
    const drain = Promise.all([sender.flush(), sender.flush()]);
    await vi.runAllTimersAsync();
    await drain;
    expect(sender.backlog().pending).toBe(0);
    for (let i = 0; i < 8; i++) {
      const messages = apply.mock.calls.map(([value]) => value).filter(value => value.projectId === String(i));
      expect(messages.map(value => value.n)).toEqual([0, 1, 2, 3]);
    }
    return { ms: Date.now() - start, peak };
  }
  expect(await simulate(1)).toEqual({ ms: 6_400, peak: 1 });
  expect(await simulate(4)).toEqual({ ms: 1_600, peak: 4 });
});

it("defers deliveries and in-flight acknowledgements during backup and resumes without duplicate effects", async () => {
  const source = db(), destination = db();
  let sourcePaused = false, peerPaused = true;
  const sender = new RegionRelay(source, cn, vi.fn(), () => sourcePaused);
  const apply = vi.fn();
  const receiver = new RegionRelay(destination, us, apply, () => peerPaused);
  let pauseOnAck = false;
  transport(packet => {
    const reply = receiver.handle(packet);
    if (pauseOnAck) sourcePaused = true;
    return reply;
  });
  const id = sender.enqueue({projectId:"A", kind:"one"});
  destination.exec("PRAGMA query_only=ON");
  await sender.probe();
  await sender.flush();
  expect(apply).not.toHaveBeenCalled();
  expect(sender.status(id)).toBe("pending");
  expect(destination.prepare("SELECT count(*) AS n FROM region_inbox").get()?.n).toBe(0);
  destination.exec("PRAGMA query_only=OFF");
  peerPaused = false;
  pauseOnAck = true;
  await sender.flush();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(sender.status(id)).toBe("pending");
  expect(sender.backlog()).toMatchObject({pending:1,maxAttempts:1});
  pauseOnAck = sourcePaused = false;
  await sender.flush();
  expect(sender.status(id)).toBe("delivered");
  expect(apply).toHaveBeenCalledTimes(1);
  expect(destination.prepare("SELECT count(*) AS n FROM region_inbox").get()?.n).toBe(1);
});

it("gives parallel relays a bounded batch per configured slot without breaking a hot project's order", async () => {
  // Four slots share work across lanes. A single 64-event budget cannot keep
  // up with a 200-client two-region workload even at zero network latency.
  const sender = new RegionRelay(db(), cn, vi.fn());
  const received: number[] = [];
  const peer = new RegionRelay(db(), us, value => {
    received.push((value as {index:number}).index);
  });
  transport(packet => peer.handle(packet));
  const expected = Array.from({length:300}, (_, index) => index);
  for (const index of expected) sender.enqueue({projectId:"hot",index});
  await sender.flush();
  expect(received).toEqual(expected.slice(0,256));
  expect(sender.backlog().pending).toBe(44);
  await sender.flush();
  expect(received).toEqual(expected);
  expect(sender.backlog().pending).toBe(0);
});

it("keeps the v1 FIFO boundary at 64 events and delivers the 65th on the next flush", async () => {
  const sender = new RegionRelay(db(), { ...cn, concurrency: 1 }, vi.fn());
  const received: unknown[] = [];
  const peer = new RegionRelay(db(), { ...us, concurrency: 1 }, value => { received.push(value); });
  transport(packet => peer.handle(packet));
  const messages = Array.from({ length: 65 }, (_, index) => ({ projectId: String(index % 2), index }));
  const ids = messages.map(message => sender.enqueue(message));
  await sender.flush();
  expect(received).toEqual(messages.slice(0, 64));
  expect(sender.backlog()).toMatchObject({ pending: 1, maxAttempts: 0 });
  expect(ids.map(id => sender.status(id))).toEqual([...Array(64).fill("delivered"), "pending"]);
  await sender.flush();
  expect(received).toEqual(messages);
  expect(sender.backlog().pending).toBe(0);
  expect(ids.every(id => sender.status(id) === "delivered")).toBe(true);
});

it("limits an outage to exactly 64 of 300 ready lanes and drains every lane once after recovery", async () => {
  const source = db(), destination = db();
  const sender = new RegionRelay(source, cn, vi.fn());
  const received: number[] = [];
  const peer = new RegionRelay(destination, us, value => {
    received.push((value as { index: number }).index);
  });
  const failed = vi.fn(() => { throw Error("offline"); });
  transport(failed);
  const expected = Array.from({ length: 300 }, (_, index) => index);
  const ids = expected.map(index => sender.enqueue({ projectId: "project-" + index, index }));
  await sender.flush();
  expect(failed).toHaveBeenCalledTimes(64);
  expect(sender.backlog()).toMatchObject({ pending: 300, maxAttempts: 1 });
  expect(source.prepare("SELECT attempts, count(*) AS n FROM region_outbox GROUP BY attempts ORDER BY attempts").all())
    .toEqual([{ attempts: 0, n: 236 }, { attempts: 1, n: 64 }]);
  expect(received).toHaveLength(0);

  transport(packet => peer.handle(packet));
  await sender.flush();
  expect(sender.backlog().pending).toBe(44);
  await sender.flush();
  expect(sender.backlog().pending).toBe(0);
  expect(ids.every(id => sender.status(id) === "delivered")).toBe(true);
  expect(received.sort((a, b) => a - b)).toEqual(expected);
  expect(destination.prepare("SELECT count(*) AS n FROM region_inbox WHERE state='delivered'").get()?.n).toBe(300);
});

it("batches only adjacent chat in an advertised lane and replays lost receipts exactly once", async () => {
  const sender = new RegionRelay(db(), cn, vi.fn());
  const apply = vi.fn();
  const peer = new RegionRelay(db(), us, apply);
  const chat = (n: number) => ({ projectId: "P", type: "message", n });
  const packets: unknown[][] = [];
  transport(packet => {
    const ack = peer.handle(packet);
    if (Array.isArray(packet)) {
      packets.push(packet);
      if (packets.length === 1) return (ack as unknown[]).slice(1);
    }
    return ack;
  });
  const ids = Array.from({length: 12}, (_, i) => sender.enqueue(chat(i)));
  const cancelled = sender.enqueue(chat(12));
  sender.cancel(cancelled);
  const work = { projectId: "P", type: "work" };
  sender.enqueue(work);
  sender.enqueue(chat(13));
  await sender.flush();
  expect(ids.map(id => sender.status(id))).toEqual(["delivered", ...Array(11).fill("pending")]);
  expect(packets.map(group => group.length)).toEqual([8]);
  expect(apply).toHaveBeenCalledTimes(9);
  await sender.flush();
  expect(sender.backlog().pending).toBe(0);
  expect(ids.every(id => sender.status(id) === "delivered")).toBe(true);
  expect(sender.status(cancelled)).toBe("rejected");
  expect(packets.map(group => group.length)).toEqual([8, 8, 2]);
  expect(apply.mock.calls.map(([body]) => body)).toEqual([
    ...Array.from({length:12}, (_, i) => chat(i)), work, chat(13),
  ]);
  const [batch] = packets;
  if (!batch) throw Error("No batch");
  const other = new RegionRelay(db(), us, vi.fn());
  expect(() => other.handle([...batch].reverse())).toThrow(/refused/);
  expect(() => other.handle([...batch, ...batch])).toThrow(/refused/);
  expect(() => other.handle([batch[0], {}])).toThrow(/refused/);
});

it("rolls back an interrupted message batch and falls back to a single delivery before retrying", async () => {
  const sender = new RegionRelay(db(), cn, vi.fn());
  const destination = db();
  destination.exec("CREATE TABLE received(n INTEGER UNIQUE)");
  let interrupt = true;
  const peer = new RegionRelay(destination, us, input => {
    const { n } = input as { n: number };
    destination.prepare("INSERT INTO received VALUES (?)").run(n);
    if (n === 3 && interrupt) throw Error("interrupted");
  });
  const sizes: number[] = [];
  transport(packet => {
    sizes.push(Array.isArray(packet) ? packet.length : 1);
    return peer.handle(packet);
  });
  for (let n = 0; n < 5; n++) sender.enqueue({ projectId: "P", type: "message", n });
  await sender.flush();
  expect(sizes).toEqual([1, 4]);
  expect(sender.backlog().pending).toBe(4);
  expect(destination.prepare("SELECT n FROM received").all()).toEqual([{n:0}]);
  interrupt = false;
  await sender.flush();
  expect(sizes).toEqual([1, 4, 1, 3]);
  expect(sender.backlog().pending).toBe(0);
  expect(destination.prepare("SELECT n FROM received ORDER BY n").all()).toEqual([0,1,2,3,4].map(n => ({n})));
});

it("does not send batches to an older v2 peer and recovers from a peer downgrade", async () => {
  const sender = new RegionRelay(db(), cn, vi.fn());
  const apply = vi.fn();
  const peer = new RegionRelay(db(), us, apply);
  let legacy = true;
  const lengths: number[] = [];
  transport(packet => {
    lengths.push(Array.isArray(packet) ? packet.length : 1);
    if (!legacy) return peer.handle(packet);
    if (Array.isArray(packet)) throw Error("Old receiver");
    const ack = peer.handle(packet) as {message: string};
    const data = JSON.parse(Buffer.from(ack.message, "base64").toString());
    delete data.messageBatch;
    const message = Buffer.from(JSON.stringify(data)).toString("base64");
    const mac = createHmac("sha256", Buffer.from(secret, "hex"))
      .update("botcamp.regions.v2\n").update(message).digest("hex");
    return { message, mac };
  });
  const send = () => sender.enqueue({ projectId: "P", type: "message" });
  for (let n = 0; n < 4; n++) send();
  await sender.flush();
  expect(lengths).toEqual([1,1,1,1]);
  legacy = false;
  send();
  await sender.flush();
  legacy = true;
  send(); send(); send();
  await sender.flush();
  expect(sender.backlog().pending).toBe(3);
  await sender.flush();
  expect(lengths).toEqual([1,1,1,1,1,3,1,1,1]);
  expect(apply).toHaveBeenCalledTimes(8);
  expect(sender.backlog().pending).toBe(0);
});

it("delivers the valid prefix and other lanes when a restored chat row cannot be read", async () => {
  const source = db();
  const sender = new RegionRelay(source, cn, vi.fn());
  const peer = new RegionRelay(db(), us, vi.fn());
  transport(packet => peer.handle(packet));
  const send = (projectId: string) => sender.enqueue({ projectId, type: "message" });
  send("A");
  await sender.flush();
  const prefix = send("A"), broken = send("A"), next = send("A"), other = send("B");
  source.prepare("UPDATE region_outbox SET payload='{' WHERE id=?").run(broken);
  await sender.flush();
  expect([prefix, broken, next, other].map(id => sender.status(id)))
    .toEqual(["delivered", "pending", "pending", "delivered"]);
  expect(sender.backlog()).toMatchObject({ pending: 2, maxAttempts: 1 });
  expect(source.prepare("SELECT payload FROM region_outbox WHERE id=?").get(broken)?.payload).toBe("{");
});
