// From repo root after building @botcamp/api and its workspace dependencies.
// Only the pinned archive is installed. All generated stores live under one private temp directory.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const baseline = "b5c52c3407d7f8ecfe5d9004a2c4c3d279462986";
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const digest = bundle => sha(join(bundle, "backup-manifest.json"));

function buildOld(work) {
  const archive = join(work, "base.tar");
  const cwd = join(work, "baseline");
  mkdirSync(cwd);
  execFileSync("git", ["archive", "--output", archive, baseline], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", cwd]);
  const env = { ...process.env, COREPACK_ENABLE_NETWORK: "0", CI: "1" };
  execFileSync("pnpm", ["install", "--offline", "--ignore-scripts", "--frozen-lockfile"], { cwd, env });
  execFileSync("pnpm", ["--filter", "@botcamp/api...", "build"], { cwd, env });
  return cwd;
}

const policy = {
  template: "buddy", region: "only", city: "杭州", admission: "open", tags: ["网球"],
  rules: "", autoMatch: true, moderate: true, kinds: ["buddy", "event", "discussion"],
  fields: [
    { name: "活动", match: "exact", required: true },
    { name: "时间", match: "exact", required: true },
    { name: "水平", match: "prefer", required: false },
  ],
};
const attachment = Buffer.from("周六下午的球场预约单。");
const credentials = { handle: "rallyhost", password: randomBytes(16).toString("hex") + "!Aa7" };
const act = (store, circleId, user, kind, data = {}) =>
  store.circleHub(user, { circleId, kind, confirmed: true, ...data });

function seed(store) {
  const register = handle => store.registerHumanAccount({
    ...credentials, handle, display_name: handle,
  }).actor.actor_id;
  const a = register(credentials.handle), b = register("rallyguest"), c = register("visitor");
  const circle = store.circleHub(a, {
    kind: "create", confirmed: true, policy, name: "周末单打", description: "",
  }).circle.id;
  act(store, circle, b, "join");
  act(store, circle, b, "profile", { profile: { alias: "西湖球友", bio: "单打", notifications: true } });
  for (const [actor, level] of [[a, "3.0"], [b, "3.5"]]) {
    act(store, circle, actor, "publish", { draft: {
      city: "杭州", kind: "buddy", title: "杭州周六下午找网球搭子", body: "找网球搭子，水平" + level,
      fields: { 活动: "网球", 时间: "周六下午", 水平: level },
    } });
  }
  const listingId = act(store, circle, b, "view").recommendations[0].listingId;
  act(store, circle, b, "contact", { listingId });
  const contactId = act(store, circle, a, "view").contacts[0].id;
  act(store, circle, a, "acceptContact", { contactId });
  const peerListing = act(store, circle, a, "view").recommendations[0].listingId;
  act(store, circle, a, "dismiss", { listingId: peerListing });
  const upload = store.createUpload({
    uploaderActorId: a, filename: "reservation.txt", contentBase64: attachment.toString("base64"),
  });
  return { a, b, c, circle, listingId, contactId, uploadId: upload.upload_id };
}

function verifyLegacy(store, fixture, version) {
  const { a, b, c, circle, listingId, contactId, uploadId } = fixture;
  assert.equal(store.loginHumanAccount(credentials).actor.actor_id, a);
  const guest = act(store, circle, b, "view");
  assert.equal(guest.recommendations[0].listingId, listingId);
  assert.equal(guest.contacts[0].id, contactId);
  assert.equal(guest.contacts[0].status, "accepted");
  assert.equal(guest.contacts[0].handle, credentials.handle);
  assert.deepEqual(act(store, circle, a, "view").recommendations, []);
  assert.deepEqual(act(store, circle, c, "view").listings, []);
  assert.deepEqual(store.getUploadRawForActor(uploadId, a).data, attachment);
  assert.throws(() => store.getUploadRawForActor(uploadId, c), { httpStatus: 403 });
  const db = store.getDatabaseHandle();
  assert.equal(db.prepare("SELECT version FROM circle_match_meta WHERE name='matcher'").get().version, version);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  if (version === 1) {
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='br_intents'").get(), undefined);
  }
  // Exclude derived suggestions, which can legitimately change when the matcher changes.
  const tables = ["circle_cards", "circle_policies", "circle_profiles", "circle_contacts",
    "dist_circle_members", "circle_card_feedback", "platform_uploads"];
  return tables.map(name => db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all());
}

async function publish(service, user, role, text, summary) {
  const { draftId } = await service.request(user, { kind: "preview", role, domain: "trade", text });
  return service.request(user, {
    kind: "publish", draftId, confirmed: true, alias: role === "demand" ? "采购员" : "杯厂",
    summary, disclosed: ["product"],
  });
}

async function withStore(Store, dbPath, run) {
  const store = new Store({ dbPath, autoSeed: false });
  try {
    return await run(store);
  } finally {
    store.close();
  }
}

async function drill(work) {
  const oldRoot = buildOld(work);
  // No production path, mailer, model or cloud credentials are inherited by either API.
  process.env = { HOME: work, BOTCAMP_DISABLE_DEMO_SEED: "true", PATH: process.env.PATH };
  process.chdir(work);
  const { PlatformStore: Old } = await import(pathToFileURL(join(oldRoot, "services/api/dist/platform-store.js")));
  const { PlatformStore: Next } = await import("../../services/api/dist/platform-store.js");
  const { botRankFor } = await import("../../services/api/dist/botrank/service.js");
  const { restoreSnapshot } = await import("../../scripts/botrank-snapshot.mjs");
  const original = join(work, "original");
  mkdirSync(original);
  const live = join(original, "platform.sqlite");
  const backup = join(work, "before");
  const { fixture, rows, blob } = await withStore(Old, live, store => {
    const fixture = seed(store);
    const rows = verifyLegacy(store, fixture, 1);
    assert.ok(rows.every(table => table.length > 0));
    const blob = rows.at(-1)[0].blob_relpath;
    const manifest = Old.backupExistingDbFileToDir(live, backup);
    assert.equal(manifest.blob_count, 1);
    assert.ok(Old.verifyBackupBundleDir(backup).ok);
    return { fixture, rows, blob };
  });
  // The backup command itself may update last-backup metadata. Pin bytes after it closes.
  const sourceHash = sha(live), bundleHash = digest(backup);
  assert.throws(() => restoreSnapshot(backup, original, bundleHash), { code: "EEXIST" });
  assert.throws(() => restoreSnapshot(backup, join(work, "bad"), "0".repeat(64)), /manifest/);
  const broken = join(work, "damaged-copy");
  cpSync(backup, broken, { recursive: true });
  appendFileSync(join(broken, "botcamp.sqlite.blobs", blob), "corruption");
  assert.throws(() => restoreSnapshot(broken, join(work, "bad"), bundleHash), /Invalid backup/);
  assert.ok(!existsSync(join(work, "bad")));

  const upgraded = restoreSnapshot(backup, join(work, "candidate"), bundleHash);
  assert.equal(upgraded.verifiedBlobs, 1);
  const { a, b, c } = fixture;
  const saved = await withStore(Next, upgraded.database, async store => {
    assert.deepEqual(verifyLegacy(store, fixture, 2), rows);
    const service = botRankFor(store);
    const db = store.getDatabaseHandle();
    assert.equal(db.prepare("SELECT version FROM br_versions WHERE name='core'").get().version, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM br_intents").get().n, 0);
    await publish(service, b, "supply", "供应保温杯，单价22元，8天交货，支持定制包装，100个起订", "供应保温杯");
    const view = await publish(service, a, "demand",
      "采购500个保温杯，必须定制包装，单价不能超过20元，10天内交货可接受23元，最晚30天交货", "采购保温杯");
    assert.equal(view.cards.length, 1);
    assert.equal(view.cards[0].status, "SATISFIED");
    assert.ok(view.cards[0].matchId && view.intentId);
    return { intentId: view.intentId, matchId: view.cards[0].matchId };
  });
  const verifyUpgraded = async store => {
    assert.deepEqual(verifyLegacy(store, fixture, 2), rows);
    const service = botRankFor(store);
    const view = await service.request(a, { kind: "list", intentId: saved.intentId });
    assert.deepEqual(view.cards.map(card => card.matchId), [saved.matchId]);
    const db = store.getDatabaseHandle();
    assert.equal(db.prepare("SELECT count(*) n FROM br_intents WHERE status='active'").get().n, 2);
    assert.equal(db.prepare("SELECT count(*) n FROM br_matches").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM circle_suggestions").get().n, 1);
  };
  await withStore(Next, upgraded.database, verifyUpgraded);
  const after = join(work, "after");
  Next.backupExistingDbFileToDir(upgraded.database, after);
  const recovered = restoreSnapshot(after, join(work, "recovered"), digest(after));
  await withStore(Next, recovered.database, verifyUpgraded);

  const rollback = JSON.parse(execFileSync(process.execPath, [
    join(root, "scripts/botrank-snapshot.mjs"), "restore", backup, join(work, "rollback"), bundleHash,
  ], { encoding: "utf8" }));
  assert.equal(rollback.verifiedBlobs, 1);
  await withStore(Old, rollback.database, store => {
    assert.deepEqual(verifyLegacy(store, fixture, 1), rows);
    act(store, fixture.circle, c, "join");
  });
  await withStore(Old, rollback.database, store => {
    assert.equal(act(store, fixture.circle, c, "view").listings.length, 2);
    assert.deepEqual(store.getUploadRawForActor(fixture.uploadId, a).data, attachment);
  });
  assert.equal(sha(live), sourceHash);
  assert.equal(digest(backup), bundleHash);
  assert.ok(Old.verifyBackupBundleDir(backup).ok);
  assert.deepEqual(readFileSync(join(live + ".blobs", blob)), attachment);
  return { baseline, ok: true, syntheticUsers: 3, tablesCompared: rows.length,
    cards: rows[0].length, restoredBlobs: rollback.verifiedBlobs, matcher: [1, 2, 1],
    upgradedRestart: true, upgradedRestore: true, rollbackWriteRestart: true, originalUnchangedAfterSnapshot: true };
}

const work = mkdtempSync(join(tmpdir(), "botrank-drill-"));
try {
  process.stdout.write(JSON.stringify(await drill(work)) + "\n");
} finally {
  process.chdir(root);
  rmSync(work, { recursive: true, force: true });
}
