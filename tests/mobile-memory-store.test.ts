import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { PersonalEntry, PersonalMemory, PersonalView } from "../packages/contracts/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { digest } from "../services/api/src/botrank/store.js";

const gateways: BotCampApiGateway[] = [];
afterEach(() => {
  for (const gateway of gateways.splice(0)) gateway.close();
  vi.useRealTimers();
});

const denied = expect.objectContaining({ httpStatus: 403 });
const stale = expect.objectContaining({ httpStatus: 409 });
const invalid = expect.objectContaining({ httpStatus: 400 });
const day = 86_400_000;
const note: PersonalEntry = { source: "本人填写", basis: "explicit", scope: "private", days: 2,
  kind: "need", text: "杭州周六上午找网球搭子，3.5级，只打单打" };
const matching = { ...note, scope: "matching" as const };
const ref = (row: PersonalMemory) => ({ id: row.id, version: row.version });
function single(view: PersonalView): PersonalMemory {
  expect(view.items).toHaveLength(1);
  const first = view.items[0];
  if (!first) throw Error("Missing entry");
  return first;
}

function setup() {
  const gateway = new BotCampApiGateway({ deploymentMode: "saas", cleanWorkspaceBootstrap: true,
    autoSeedPlatform: false, allowDevImpersonation: false });
  gateways.push(gateway);
  const store = gateway.platformStore, db = store.getDatabaseHandle(), rank = botRankFor(store);
  const user = (handle: string) => store.registerHumanAccount({
    handle, display_name: handle, password: randomUUID() + "mA!1",
  }).actor.actor_id;
  const owner = user("mem_player"), founder = user("mem_organizer");
  const circle = (name: string) => {
    const { circle } = store.circleHub(founder, { kind: "create", name, description: "约球", confirmed: true,
      policy: { template: "buddy", region: "only", city: "杭州", tags: ["网球"], admission: "open", fields: [],
        rules: "周末运动", kinds: ["buddy"], autoMatch: true, moderate: false } });
    if (!circle) throw Error("Missing circle");
    store.circleHub(owner, { kind: "join", confirmed: true, circleId: circle.id });
    return circle.id;
  };
  const list = (circleId?: string) => rank.personal(owner, { kind: "list", circleId });
  const save = (circleId?: string, ...items: object[]) =>
    rank.personal(owner, { kind: "save", items: items.length ? items : [note], circleId, confirmed: true });
  const replace = (row: PersonalMemory, item: object) =>
    rank.personal(owner, { kind: "replace", ...ref(row), item, confirmed: true, circleId: row.circleId });
  const preview = (row: PersonalMemory, circleId?: string) =>
    rank.request(owner, { kind: "preview", circleId, personalRef: ref(row), text: row.text });
  const publish = (draftId: string, circleId: string) => rank.request(owner, { kind: "publish", draftId,
    confirmed: true, circleId, alias: "小陈", summary: "杭州约网球", disclosed: ["city"] });
  return { owner, founder, store, rank, db, circle, user, list, save, replace, preview, publish };
}

it("isolates identical memories, grants and clear revisions by owner and circle", async () => {
  const { owner, founder, user, circle, rank, list, save, replace, preview, publish } = setup();
  const a = circle("杭州网球东区"), b = circle("杭州网球西区");
  const outsider = user("mem_visitor");
  const personal = single(save());
  const before = save(a), first = single(before), second = single(save(b));
  expect(new Set([personal.id, first.id, second.id]).size).toBe(3);
  expect(single(save(a, { ...matching, text: note.text.replace("3.5", "３．５"), days: 80 }))).toEqual(first);
  expect(rank.personal(founder, { kind: "list", circleId: a }).items).toEqual([]);
  expect(() => rank.personal(outsider, { kind: "save", circleId: a, confirmed: true, items: [note] })).toThrow(denied);
  expect(() => rank.personal(founder, { kind: "delete", circleId: a, confirmed: true, ...ref(first) })).toThrow(stale);
  await expect(preview(first, a)).rejects.toMatchObject({ httpStatus: 403 });
  const granted = single(replace(first, matching));
  await expect(preview(granted)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(preview(granted, b)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(preview(personal, a)).rejects.toMatchObject({ httpStatus: 409 });
  const { draftId } = await preview(granted, a);
  if (!draftId) throw Error("Missing draft");
  const active = await publish(draftId, a);
  expect(active.intents[0]).toMatchObject({ personalBound: true, expiresAt: first.expiresAt });
  const clear = (revision: string) => rank.personal(owner, { kind: "clear", confirmed: true, circleId: a, revision });
  expect(() => clear(before.revision)).toThrow(stale);
  expect(() => clear(list(b).revision)).toThrow(stale);
  expect(clear(list(a).revision).items).toEqual([]);
  expect((await rank.request(owner, { kind: "list", circleId: a })).intents).toEqual([]);
  expect(single(list())).toEqual(personal);
  expect(single(list(b))).toEqual(second);
});

it("deletes stored circle entries and their draft links on departure or removal", async () => {
  const { store, owner, founder, db, circle, save, list, preview } = setup();
  const personal = single(save());
  for (const voluntary of [true, false]) {
    const circleId = circle(voluntary ? "杭州主动离圈" : "杭州圈主移除");
    const source = single(save(circleId, matching));
    const { draftId } = await preview(source, circleId);
    if (!draftId) throw Error("Missing draft");
    const memory = () => db.prepare("SELECT id FROM br_personal WHERE owner=? AND id=?").get(owner, source.id);
    const binding = () => db.prepare("SELECT intent FROM br_personal_links WHERE memory=?").get(source.id);
    expect(memory()?.id).toBe(source.id);
    expect(binding()?.intent).toBe(draftId);
    if (voluntary) store.circleHub(owner, { kind: "leave", confirmed: true, circleId });
    else store.circleHub(founder, { kind: "remove", handle: "mem_player", confirmed: true, circleId });
    expect(memory()).toBeUndefined();
    expect(binding()).toBeUndefined();
    expect(db.prepare("SELECT id FROM br_intents WHERE id=?").get(draftId)).toBeUndefined();
    expect(() => list(circleId)).toThrow(denied);
    expect(() => save(circleId)).toThrow(denied);
    if (voluntary) {
      store.circleHub(owner, { kind: "join", confirmed: true, circleId });
      expect(list(circleId).items).toEqual([]);
    }
  }
  expect(single(list())).toEqual(personal);
});

it("revalidates scope on inherited corrections, draft persistence and publishing legacy links", async () => {
  const { owner, db, rank, circle, save, preview, publish, replace } = setup();
  const a = circle("杭州网球晨练"), b = circle("杭州网球晚练");
  const first = single(save(a, matching)), second = single(save(b, matching));
  const active = await preview(first, a), pending = await preview(first, a);
  if (!active.draftId || !pending.draftId) throw Error("Expected two drafts");
  const { intentId } = await publish(active.draftId, a);
  if (!intentId) throw Error("Missing publication");
  // Simulate old, owner-valid links with the wrong circle. No UI can create them.
  const moved = db.prepare(`UPDATE br_personal_links SET memory=?,version=?
    WHERE owner=? AND intent IN (?,?)`).run(second.id, second.version, owner, pending.draftId, intentId);
  expect(Number(moved.changes)).toBe(2);
  await expect(publish(pending.draftId, a)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(publish(intentId, a)).rejects.toMatchObject({ httpStatus: 409 });
  await expect(rank.request(owner, { kind: "preview", circleId: a, previousId: intentId, text: "改为周日" }))
    .rejects.toMatchObject({ httpStatus: 409 });
  expect(db.prepare("SELECT status FROM br_intents WHERE id=?").get(pending.draftId)?.status).toBe("draft");
  // Revoke between the synchronous preflight and the asynchronous draft result.
  const inFlight = preview(first, a);
  replace(first, note);
  await expect(inFlight).rejects.toMatchObject({ httpStatus: 409 });
  expect(db.prepare("SELECT 1 FROM br_personal_links WHERE memory=?").get(first.id)).toBeUndefined();
});

it("rejects unreviewed imports, forged capture authority and sensitive values without partial saves", () => {
  const { list, save, replace } = setup();
  const capture = { origin: "chat", reviewed: true, locator: "c2:m8", observedAt: Date.now() - day, redactions: 1 };
  const candidate = { ...note, source: "手机摘要", capture };
  expect(() => save(undefined, note, { ...candidate, capture: { ...capture, reviewed: false } })).toThrow(denied);
  expect(() => save(undefined, { ...candidate, scope: "matching" })).toThrow(denied);
  for (const patch of [{ origin: "outcome" }, { origin: "preference" }, { locator: "第三方会话原文" },
    { observedAt: Date.now() + day }, { redactions: -1 }]) {
    expect(() => save(undefined, { ...candidate, capture: { ...capture, ...patch } })).toThrow(invalid);
  }
  for (const secret of ["手机 13800000000", "私人底价 350 元", "联系 test@example.invalid", "微信号 ABC123456"]) {
    expect(() => save(undefined, note, { ...candidate, text: secret })).toThrow(invalid);
    expect(() => save(undefined, { ...candidate, source: secret })).toThrow(invalid);
  }
  expect(list().items).toEqual([]);
  const forged = { ...candidate, circleId: "foreign", adoptedId: "not-a-receipt", verified: true,
    evidence: { origin: "outcome", confidence: 1, verified: true }, history: [{ event: "granted" }] };
  const saved = single(save(undefined, forged));
  expect(saved).toMatchObject({ scope: "private", evidence: { origin: "chat", verified: false,
    locator: capture.locator, observedAt: capture.observedAt, redactions: 1 },
    history: [{ event: "created", scope: "private" }] });
  expect(saved.evidence?.confidence).toBeLessThan(1);
  for (const key of ["capture", "circleId", "adoptedId", "verified"]) expect(saved).not.toHaveProperty(key);
  expect(() => replace(saved, { ...candidate, text: "未经核对的外部摘要",
    capture: { ...capture, reviewed: false } })).toThrow(denied);
  expect(single(list())).toEqual(saved);
});

it("serializes stale writers, never extends expiry on grants and keeps only 16 metadata revisions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { save, list, replace, db } = setup();
  const initial = single(save());
  vi.setSystemTime(Date.now() + day);
  const attempts = await Promise.allSettled([matching, { ...note, text: "想找瑜伽课" }]
    .map(item => Promise.resolve().then(() => replace(initial, item))));
  expect(attempts.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(attempts[1]).toMatchObject({ reason: { httpStatus: 409 } });
  const granted = single(list());
  expect(granted).toMatchObject({ version: 2, scope: "matching", expiresAt: initial.expiresAt, evidence: initial.evidence });
  expect(granted.history?.at(-1)?.event).toBe("granted");
  vi.setSystemTime(Date.now() + 60_000);
  const revoked = single(replace(granted, note));
  expect(revoked.expiresAt).toBe(initial.expiresAt);
  expect(revoked.history?.at(-1)?.event).toBe("revoked");
  const edited = { ...note, text: "上海周日只打羽毛球", source: "手动更新" };
  expect(() => replace(revoked, { ...edited, scope: "matching" })).toThrow(denied);
  let current = single(replace(revoked, edited));
  expect(current.evidence).toMatchObject({ origin: "edit", verified: false });
  expect(current.history?.at(-1)?.event).toBe("edited");
  expect(current.expiresAt).toBe(Date.now() + 2 * day);
  expect(JSON.stringify(current)).not.toMatch(/杭州|网球|本人填写/);
  const stored = db.prepare("SELECT entry_json FROM br_personal WHERE id=?").get(current.id);
  expect(stored?.entry_json).not.toMatch(/杭州|网球|本人填写/);
  for (let i = 0; i < 18; i++) {
    current = single(replace(current, { ...edited, text: "练习羽毛球第 " + i + " 组" }));
  }
  expect(current.version).toBe(22);
  expect(current.history?.map(h => h.version)).toEqual(Array.from({ length: 16 }, (_, i) => i + 7));
  for (const event of current.history ?? []) expect(Object.keys(event).sort()).toEqual(["at", "event", "scope", "version"]);
  expect(JSON.stringify(current)).not.toContain("第 16 组");
  vi.setSystemTime(current.expiresAt);
  expect(list().items).toEqual([]);
});

it("keeps pre-upgrade entries personal and permits revoking a legacy phone number without re-granting it", async () => {
  const { owner, db, circle, list, replace, preview } = setup();
  const circleId = circle("杭州网球旧数据");
  const old = { ...matching, text: "杭州周末网球，手机 13800000000" };
  const id = randomUUID(), updated = Date.now() - day;
  const fingerprint = digest(old.kind, old.source.normalize("NFKC").toLowerCase(),
    old.text.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase());
  db.prepare(`INSERT INTO br_personal(id,owner,version,updated,expires,entry_json,fingerprint)
    VALUES(?,?,?,?,?,?,?)`).run(id, owner, 4, updated, updated + 2 * day, JSON.stringify(old), fingerprint);
  const legacy = single(list());
  expect(legacy).toMatchObject({ id, version: 4, scope: "matching",
    evidence: { origin: "legacy", observedAt: updated, verified: false }, history: [{ event: "legacy", version: 4 }] });
  expect(list(circleId).items).toEqual([]);
  await expect(preview(legacy, circleId)).rejects.toMatchObject({ httpStatus: 409 });
  const revoked = single(replace(legacy, { ...old, scope: "private" }));
  expect(revoked).toMatchObject({ id, version: 5, scope: "private", expiresAt: legacy.expiresAt });
  expect(revoked.history?.at(-1)?.event).toBe("revoked");
  expect(() => replace(revoked, old)).toThrow(invalid);
  const clean = single(replace(revoked, note));
  expect(JSON.stringify(clean)).not.toContain("13800000000");
  expect(single(replace(clean, matching)).scope).toBe("matching");
});

it("distinguishes a user-restored quote from an edited or unanchored model summary",()=>{
  const {save}=setup();
  const summary={...note,source:"千问"};
  const capture={origin:"summary",reviewed:true};
  const {items}=save(undefined,summary,
    {...summary,text:"杭州周二上午找网球搭子",capture:{...capture,comparison:"edited"}},
    {...summary,text:"杭州周六上午找网球搭子",capture:{...capture,comparison:"exact"}});
  expect(items).toHaveLength(3);
  const restored=items.find(i=>i.evidence?.comparison==="exact");
  expect(restored?.evidence?.spans.length).toBeGreaterThan(0);
  for(const m of items){
    expect(m.evidence?.verified).toBe(false);
    if(m!==restored)expect(m.evidence?.spans).toEqual([]);
    for(const span of m.evidence?.spans??[])expect(m.text.slice(span.start,span.end)).toBe(span.quote);
  }
  expect(()=>save(undefined,{...summary,capture:{...capture,origin:"chat",comparison:"exact"}})).toThrow(invalid);
});
