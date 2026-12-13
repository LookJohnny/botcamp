import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { URL } from "node:url";
import { PlatformStore } from "../../../services/api/dist/platform-store.js";
import { RegionService } from "../../../services/api/dist/a2a/region.js";

async function fixture(t, concurrency = 4) {
  const root = mkdtempSync(join(tmpdir(), "regional-drill-"));
  const secret = randomBytes(32).toString("hex");
  function site(region, peer) {
    const config = { region, admission: "open", peerUrl: "https://" + peer + ".invalid", secret, concurrency };
    const store = new PlatformStore({ dbPath: join(root, region + ".sqlite"), regionConfig: config, autoSeed: false });
    const service = new RegionService(store, config);
    const person = handle => store.registerHumanAccount({
      handle, home_region: region, display_name: handle, password: "synthetic!2026",
    }).actor.actor_id;
    const actor = person("pilot");
    const request = (kind, fields = {}) => service.request(actor, { kind, consentTo: peer, ...fields });
    const save = name => {
      const bundle = join(root, name);
      store.backupBundleToDir(bundle);
      return bundle;
    };
    return { service, store, person, request, save };
  }
  const cn = site("cn", "us"), us = site("us", "cn");
  t.after(() => {
    for (const s of [cn, us]) { s.service.close(); s.store.close(); }
    rmSync(root, { recursive: true, force: true });
  });
  // Use the real signed relay and service transactions without an external endpoint.
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = new URL(url).hostname === "us.invalid" ? us : cn;
    return globalThis.Response.json(target.service.exchange(JSON.parse(init.body)));
  });
  const peer = await us.request("publish", { alias: "小队", summary: "" });
  const invitation = { peerId: peer.globalId, requestId: "a", title: "draft" };
  const { projects: [project] } = await cn.request("invite", invitation);
  const projectId = project.id;
  await cn.service.relay.flush();
  await us.request("join", { projectId });
  await us.request("message", { projectId, text: "received", requestId: "reply" });
  await us.service.relay.flush();
  await cn.request("suggest", { projectId, text: "Only the local user reviews me." });
  await cn.request("message", { projectId, text: "private-test\t多语言\n\\.\n\\N\r🎨", requestId: "r" });
  await cn.request("propose", { projectId, round: 0, goal: "plan" });
  await cn.service.request(cn.person("second"), { kind: "invite", ...invitation, consentTo: "us" });
  return { cn, us };
}

function run(backup, region = "cn", peer = "https://us.invalid", protocol = "v2", extra = []) {
  const p = spawnSync(process.execPath, [join(import.meta.dirname, "rehearse.mjs"),
    "--backup", backup, "--region", region, "--peer", peer, "--protocol", protocol, ...extra],
  { encoding: "utf8", env: { PATH: process.env.PATH, PGHOST: "/nonexistent",
    PGSERVICE: "unconfigured", PGPORT: "0", PGDATABASE: "unused" }, timeout: 90_000 });
  assert.equal(p.stdout.includes("private-test"), false);
  assert.equal(p.stderr.includes("private-test"), false);
  const result = JSON.parse(p.stdout);
  assert.equal(p.status, result.ok ? 0 : 1);
  return result;
}

test("migrates all regional tables into private PG17, validates digests and enforces RLS after revocation", async t => {
  const { cn } = await fixture(t);
  const result = run(cn.save("valid"));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.postgres, /^17\./);
  assert.equal(result.tables.length, 11);
  for (const { name, rows, sha256 } of result.tables) {
    assert.ok(rows > 0, name);
    assert.match(sha256, /^[a-f0-9]{64}$/);
  }
  assert.equal(result.tables.find(row => row.name === "region_messages").rows, 2);
  assert.deepEqual(result.access, { member: true, outsider_denied: true, revoked_denied: true });
  t.diagnostic(JSON.stringify({ version: result.postgres, rows: result.tables.map(x => [x.name, x.rows]) }));
});

test("accepts the latest schema in sequential mode, without relabelling a US account", async t => {
  const { us } = await fixture(t, 1);
  const result = run(us.save("sequential"), "us", "https://cn.invalid", "v1");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.region, "us");
});

test("rejects foreign bindings, unverified bundles, schema drift and invalid ownership", async t => {
  const { cn } = await fixture(t);
  const bundle = cn.save("valid");
  assert.equal(run(bundle, "us").stage, "region_binding");
  assert.equal(run(bundle, "cn", "https://other.invalid").stage, "region_binding");
  assert.equal(run(bundle, "cn", "https://us.invalid", "v1").stage, "region_binding");
  assert.equal(run(bundle, "cn", "https://us.invalid", "v2", ["--host", "localhost"]).stage, "arguments");
  appendFileSync(join(bundle, "botcamp.sqlite"), "changed");
  assert.equal(run(bundle).stage, "backup_verification");
  const db = cn.store.getDatabaseHandle();
  // The gateway's TEMP revision table has its own sqlite_sequence.
  const perturb = db.prepare("UPDATE main.sqlite_sequence SET seq=seq+? WHERE name='region_outbox'");
  assert.equal(perturb.run(1).changes, 1);
  assert.equal(run(cn.save("lost-receipt")).stage, "relay");
  assert.equal(perturb.run(-1).changes, 1);
  db.exec("UPDATE region_projects SET owner=(SELECT actor FROM region_accounts WHERE actor<>region_projects.owner LIMIT 1)");
  assert.equal(run(cn.save("wrong-owner")).stage, "identity");
  db.exec("ALTER TABLE region_outbox DROP COLUMN enqueued_at");
  assert.equal(run(cn.save("old-format")).stage, "schema");
});
