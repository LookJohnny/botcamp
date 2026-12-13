import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

type Site = "cn" | "us";
const regions = { cn: "cn-northwest-1", us: "us-east-1" };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Isolate the real coordinator and its local Python dependencies. Only the tiny public
// projection passes from one site to the other through the fake region-probe.
const docker = `#!/bin/bash
set -eu
[[ "$*" == "compose -p botcamp-$BOTCAMP_REGION "* ]]
if [[ "$BOTCAMP_PAIRED_CHECKPOINTS" == 1 ]]; then
  [[ "$*" == *" region-probe --checkpoint" ]]
else
  [[ "$*" == *" region-probe" ]]
fi
if [[ "$FAIL" == network ]]; then
  echo 'private network diagnostic' >&2
  echo '{"ok":false,"code":"PEER_UNAVAILABLE"}'
  exit 1
fi
echo "$PROBE"
`;

const aws = `#!/usr/bin/env node
const fs = require("node:fs"), assert = require("node:assert/strict");
const args = process.argv.slice(2), value = flag => args[args.indexOf(flag)+1];
const { SITE_ROOT, FAIL, AWS_REGION, BOTCAMP_REGION:site } = process.env;
assert.equal(args[0], "s3api");
assert.equal(value("--expected-bucket-owner"), "123456789012");
assert.equal(value("--region"), AWS_REGION);
assert.equal(value("--bucket"), "private-" + site);
fs.appendFileSync(SITE_ROOT + "/calls", args[1] + "\\n");
switch (args[1]) {
  case "get-bucket-location":
    console.log(JSON.stringify({LocationConstraint:AWS_REGION === "us-east-1" ? null : AWS_REGION}));
    break;
  case "get-public-access-block":
    console.log(JSON.stringify({PublicAccessBlockConfiguration:{BlockPublicAcls:true,IgnorePublicAcls:true,
      BlockPublicPolicy:true,RestrictPublicBuckets:true}}));
    break;
  case "put-object": {
    assert.equal(value("--server-side-encryption"), "AES256");
    assert.equal(value("--if-none-match"), "*");
    const body = fs.readFileSync(value("--body")), record = JSON.parse(body);
    assert.equal(record.site, site);
    assert.match(record.pair_id, /^[a-f0-9]{64}$/);
    assert.equal(value("--key"), "backups/" + site + "/pairs/" + record.pair_id + ".json");
    const target = SITE_ROOT + "/indexes/" + record.pair_id + ".json";
    if (FAIL === "denied" || fs.existsSync(target)) {
      console.error((FAIL === "denied" ? "AccessDenied" : "PreconditionFailed") + " private S3 diagnostic");
      process.exit(1);
    }
    fs.writeFileSync(target, body, {flag:"wx"});
    console.log("{}");
    break;
  }
  default: throw Error("unexpected operation");
}
`;

function receipt(site: Site, ageSeconds = 0) {
  const created_at = new Date(Date.now() - ageSeconds * 1000).toISOString();
  const stamp = created_at.replace(/[-:]/g, "").split(".")[0] + "Z";
  const sha256 = (site === "cn" ? "d" : "e").repeat(64);
  const fromCN = {count:3, pending:0, gaps:0, sha256:"b".repeat(64)};
  const fromUS = {count:7, pending:0, gaps:0, sha256:"c".repeat(64)};
  return {
    ok:true, event:"botcamp_s3_backup_uploaded", region:site, bucket:"private-" + site, aws_region:regions[site],
    created_at, sha256, key:`backups/${site}/${stamp}-${sha256}.tar`,
    summary:{ok:true, site, schema:1, protocol:2, pair_sha256:"a".repeat(64),
      outbound:site === "cn" ? fromCN : fromUS, inbound:site === "cn" ? fromUS : fromCN},
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "botcamp-checkpoint-"));
  roots.push(root);
  for (const file of ["checkpoint.py", "backup.py", "reconcile.py"]) {
    copyFileSync(join("deploy/aws", file), join(root, file));
  }
  writeFileSync(join(root, "docker"), docker, {mode:0o700});
  writeFileSync(join(root, "aws"), aws, {mode:0o700});
  writeFileSync(join(root, "backup.sh"), `set -eu
[[ "$*" == "upload --checkpoint" ]]
echo "$RECEIPT"
if [[ "$FAIL" == backup ]]; then exit 1; fi
`);
  const local = (site: Site, file: string) => join(root, site, "checkpoints", file);
  const published = (site: Site) => local(site, "exchange/latest.json");
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  for (const site of ["cn", "us"] as const) {
    mkdirSync(local(site, "exchange"), {recursive:true});
    mkdirSync(join(root, site, "indexes"));
  }
  const run = (site: Site, action: "capture" | "observe", extra: Record<string, string> = {}) => {
    const peer = site === "cn" ? "us" : "cn";
    const checkpoint = existsSync(published(peer)) ? read(published(peer)) : null;
    const result = spawnSync("python3", ["-IB", join(root, "checkpoint.py"), action], {
      encoding:"utf8", env:{
        PATH:root + ":" + process.env.PATH, SITE_ROOT:join(root,site), FAIL:"",
        BOTCAMP_REGION:site, AWS_REGION:regions[site], BOTCAMP_BACKUP_BUCKET:"private-" + site,
        BOTCAMP_BACKUP_BUCKET_OWNER:"123456789012", BOTCAMP_PAIRED_CHECKPOINTS:"1",
        BOTCAMP_REGION_BACKUP_ROOT:join(root,site,"staging"),
        RECEIPT:JSON.stringify(receipt(site)),
        PROBE:JSON.stringify({ok:true,event:"botcamp_peer_verified",region:site,peer,elapsed_ms:42,checkpoint}),
        ...extra,
      },
    });
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("diagnostic");
    const data = JSON.parse(result.stdout);
    expect(result.status).toBe(data.ok ? 0 : 1);
    return data;
  };
  const capture = (site: Site, data = receipt(site)) => {
    expect(run(site,"capture",{RECEIPT:JSON.stringify(data)})).toMatchObject({
      ok:true, event:"botcamp_checkpoint_uploaded", region:site, key:data.key,
    });
  };
  return {root, local, published, read, run, capture};
}

describe.skipIf(process.platform === "win32")("paired regional S3 checkpoints (offline)", () => {
  it.each([1,2])("converges only after both private indexes exist on relay v%i", protocol => {
    const {root, local, published, read, run, capture} = fixture();
    expect(run("cn","observe")).toMatchObject({status:"WAITING_FOR_LOCAL",peer_ok:1,pair_age_hours:999});
    for (const site of ["cn","us"] as const) {
      const data = receipt(site, site === "cn" ? 7_500 : 6_900);
      data.summary.protocol = protocol;
      capture(site,data);
      expect(statSync(local(site,"candidate.json")).mode & 0o777).toBe(0o600);
      expect(statSync(published(site)).mode & 0o777).toBe(0o644);
      expect(read(published(site))).toEqual({id:expect.stringMatching(/^[a-f0-9]{64}$/),
        proof:expect.stringMatching(/^[a-f0-9]{64}$/), at:Math.floor(Date.parse(data.created_at)/1000), matched:null});
      if (site === "cn") expect(run("cn","observe").status).toBe("WAITING_FOR_PEER");
    }
    expect(run("cn","observe")).toMatchObject({status:"WAITING_FOR_PEER_INDEX",peer_ok:1,pair_age_hours:999});
    expect(existsSync(local("cn","verified.json"))).toBe(false);
    const pair = read(published("cn")).matched;
    expect(pair).toMatch(/^[a-f0-9]{64}$/);
    for (const site of ["us","cn"] as const) {
      const observed = run(site,"observe");
      expect(observed).toMatchObject({ok:true,status:"MATCHED",peer_ok:1,peer_ms:42,pair_age_hours:2,pair_id:pair});
      expect(run(site,"observe")).toEqual(observed);
      expect(read(published(site)).matched).toBe(pair);
      const marker = local(site,"verified.json");
      expect(statSync(marker).mode & 0o777).toBe(0o600);
      expect(read(marker)).toMatchObject({site,pair_id:pair,key:read(local(site,"candidate.json")).key});
      expect(read(join(root,site,"indexes",pair + ".json"))).toEqual(read(marker));
      expect(readFileSync(join(root,site,"calls"),"utf8").match(/put-object/g)).toHaveLength(1);
    }
  }, 15_000);

  it("keeps the previous verified age and marker after a network failure or a divergent receipt", () => {
    const {root, local, read, run, capture} = fixture();
    for (const site of ["cn","us"] as const) capture(site,receipt(site,7_500));
    run("cn","observe");
    run("us","observe");
    expect(run("cn","observe")).toMatchObject({status:"MATCHED",pair_age_hours:2});
    const previous = read(local("cn","verified.json"));
    expect(run("cn","observe",{FAIL:"network"})).toMatchObject({ok:true,peer_ok:0,peer_ms:0,pair_age_hours:2});
    capture("cn");
    const changed = receipt("us");
    changed.summary.inbound.sha256 = "f".repeat(64);
    capture("us",changed);
    expect(run("cn","observe")).toMatchObject({status:"RECEIPT_MISMATCH",peer_ok:1,pair_age_hours:2});
    expect(read(local("cn","verified.json"))).toEqual(previous);
    expect(readdirSync(join(root,"cn","indexes"))).toHaveLength(1);
  }, 15_000);

  it("rejects stale, future, wrong-site or wrong-key receipts and out-of-window peers", () => {
    const {root, published, run, capture} = fixture();
    const valid = receipt("cn");
    for (const [data,code] of [
      [receipt("cn",7 * 3600),"BAD_TIMESTAMP"], [receipt("cn",-600),"BAD_TIMESTAMP"],
      [receipt("us"),"WRONG_SITE"], [{...valid,bucket:"private-us"},"WRONG_SITE"],
      [{...valid,key:valid.key.replace("/cn/","/us/")},"INVALID_BACKUP"],
    ] as const) {
      expect(run("cn","capture",{RECEIPT:JSON.stringify(data)})).toMatchObject({ok:false,code});
      expect(existsSync(published("cn"))).toBe(false);
    }
    capture("cn");
    capture("us",receipt("us",1_200));
    expect(run("cn","observe")).toMatchObject({status:"OUTSIDE_WINDOW",peer_ok:1,pair_age_hours:999});
    expect(existsSync(join(root,"cn","calls"))).toBe(false);
  });

  it("keeps basic peer health available when one site opts out", () => {
    const {root, run, capture} = fixture();
    const off = {BOTCAMP_PAIRED_CHECKPOINTS:"0"};
    expect(run("us","capture",off)).toMatchObject({ok:false,code:"NOT_ENABLED"});
    capture("cn");
    expect(run("us","observe",off)).toMatchObject({ok:true,status:"DISABLED",peer_ok:1,peer_ms:42});
    expect(run("cn","observe")).toMatchObject({ok:true,status:"WAITING_FOR_PEER",peer_ok:1,pair_age_hours:999});
    expect(existsSync(join(root,"us","calls"))).toBe(false);
  });

  it("does not acknowledge a denied S3 index and can finish once access is restored", () => {
    const {root, local, read, published, run, capture} = fixture();
    capture("cn");
    capture("us");
    const denied = run("cn","observe",{FAIL:"denied"});
    expect(denied).toMatchObject({ok:true,peer_ok:1,pair_age_hours:999});
    expect(denied.status).toMatch(/INDEX_FAILED|ACCESS_DENIED/);
    expect(readdirSync(join(root,"cn","indexes"))).toEqual([]);
    expect(read(published("cn")).matched).toBeNull();
    expect(existsSync(local("cn","verified.json"))).toBe(false);
    expect(run("us","observe").status).toBe("WAITING_FOR_PEER_INDEX");
    expect(run("cn","observe").status).toBe("MATCHED");
    expect(run("us","observe").status).toBe("MATCHED");
  });

  it("requires a new capture after a lost index acknowledgment and a conditional S3 conflict", () => {
    const {root, local, published, read, run, capture} = fixture();
    for (const site of ["cn","us"] as const) capture(site,receipt(site,120));
    // Reproduce termination after a successful conditional PUT but before the public rename.
    const before = readFileSync(published("cn"));
    expect(run("cn","observe").status).toBe("WAITING_FOR_PEER_INDEX");
    const original = read(published("cn")).matched;
    writeFileSync(published("cn"),before);
    expect(run("cn","observe")).toMatchObject({ok:true,status:"INDEX_CONFLICT",peer_ok:1,pair_age_hours:999});
    expect(read(published("cn")).matched).toBeNull();
    expect(existsSync(local("cn","verified.json"))).toBe(false);
    expect(readdirSync(join(root,"cn","indexes"))).toEqual([original + ".json"]);
    capture("cn");
    expect(run("cn","observe").status).toBe("WAITING_FOR_PEER_INDEX");
    expect(run("us","observe").status).toBe("MATCHED");
    const recovery = run("cn","observe");
    expect(recovery.status).toBe("MATCHED");
    expect(recovery.pair_id).not.toBe(original);
    expect(readdirSync(join(root,"cn","indexes"))).toHaveLength(2);
  }, 15_000);

  it("isolates malformed or incomplete local verification markers from peer health", () => {
    const {local, run, capture, read} = fixture();
    const marker = {site:"cn",at:Math.floor(Date.now()/1000),pair_id:"a".repeat(64),proof:"b".repeat(64)};
    for (const invalid of [
      "{", JSON.stringify({site:marker.site,at:marker.at}), JSON.stringify({...marker,key:receipt("us").key}),
      JSON.stringify({...marker,key:receipt("cn").key,proof:"incomplete"}),
    ]) {
      writeFileSync(local("cn","verified.json"),invalid);
      expect(run("cn","observe")).toMatchObject({ok:true,peer_ok:1,peer_ms:42,pair_age_hours:999});
    }
    writeFileSync(local("cn","verified.json"),"{");
    capture("cn");
    capture("us");
    expect(run("cn","observe").pair_age_hours).toBe(999);
    expect(run("us","observe").status).toBe("MATCHED");
    const repaired = run("cn","observe");
    expect(repaired).toMatchObject({status:"MATCHED",pair_age_hours:0});
    expect(read(local("cn","verified.json")).pair_id).toBe(repaired.pair_id);
  });

  it("treats non-object probe output as an unconfirmed peer without dropping metrics", () => {
    const {run} = fixture();
    for (const PROBE of ["[]","null","incomplete"]) {
      expect(run("us","observe",{PROBE})).toMatchObject({ok:true,peer_ok:0,peer_ms:0,pair_age_hours:999});
    }
  });

  it.each(["QUEUE_NOT_DRAINED","RECEIPT_GAP","INSUFFICIENT_SPACE","BACKUP_BUSY","ACCESS_DENIED"])(
    "preserves %s from the backup without publishing partial results", code => {
      const {published, run} = fixture();
      const failure = {FAIL:"backup",RECEIPT:JSON.stringify({ok:false,code})};
      expect(run("cn","capture",failure)).toMatchObject({ok:false,code});
      expect(existsSync(published("cn"))).toBe(false);
    });
});
