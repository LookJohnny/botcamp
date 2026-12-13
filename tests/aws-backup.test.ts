import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PlatformStore } from "../services/api/src/platform-store.js";

// Every external command uses a synthetic local fixture. The real snapshot and verifier run in Vitest.
const aws = `#!/usr/bin/env node
const fs = require("node:fs"), assert = require("node:assert/strict");
const args = process.argv.slice(2), op = args[1], value = flag => args[args.indexOf(flag)+1];
const { ROOT, FAIL, AWS_REGION } = process.env;
const object = ROOT + "/object";
fs.appendFileSync(ROOT + "/calls", op + "\\n");
assert.equal(args[0], "s3api");
assert.equal(value("--expected-bucket-owner"), "123456789012");
assert.equal(value("--region"), AWS_REGION);
assert.equal(value("--bucket"), "test-private");
if (FAIL === op) {
  console.error("AccessDenied <private diagnostic>");
  process.exit(1);
}
const out = data => console.log(JSON.stringify(data));
switch (op) {
  case "get-bucket-location":
    out({LocationConstraint: FAIL === "location" ? "eu-west-1" : AWS_REGION === "us-east-1" ? null : AWS_REGION});
    break;
  case "get-public-access-block":
    out({PublicAccessBlockConfiguration:{BlockPublicAcls:true, IgnorePublicAcls:true, BlockPublicPolicy:true,
      RestrictPublicBuckets: FAIL !== "public"}});
    break;
  case "create-multipart-upload":
    assert.equal(value("--server-side-encryption"), "AES256");
    assert.equal(value("--checksum-algorithm"), "SHA256");
    out({UploadId:"test-upload"});
    break;
  case "upload-part": {
    assert(!fs.existsSync(require("node:path").join(require("node:path").dirname(value("--body")), "snapshot.tar")));
    const part = fs.readFileSync(value("--body"));
    const sum = require("node:crypto").createHash("sha256").update(part).digest("base64");
    assert.equal(value("--checksum-sha256"), sum);
    if (FAIL === "part-2" && value("--part-number") === "2") process.exit(1);
    fs.appendFileSync(object + ".tmp", part);
    out({ETag:"test", ChecksumSHA256:FAIL === "checksum" ? "wrong" : sum});
    break;
  }
  case "complete-multipart-upload":
    assert.equal(value("--if-none-match"), "*");
    const parts = JSON.parse(fs.readFileSync(value("--multipart-upload").slice(7))).Parts;
    parts.forEach((part, i) => assert.equal(part.PartNumber, i + 1));
    const digest = require("node:crypto").createHash("sha256").update(fs.readFileSync(object + ".tmp")).digest("hex");
    assert(value("--key").endsWith("-" + digest + ".tar"));
    if (FAIL === "conflict") { console.error("PreconditionFailed"); process.exit(1); }
    fs.renameSync(object + ".tmp", object);
    out({Key:value("--key"), Bucket:value("--bucket")});
    break;
  case "abort-multipart-upload": break;
  case "get-object":
    assert.equal(value("--checksum-mode"), "ENABLED");
    fs.copyFileSync(object, args.at(-1));
    out({});
    break;
  default: throw Error("unexpected operation");
}
`;

const docker = `#!/usr/bin/env node
const args = process.argv.slice(2), root = process.env.ROOT;
const fs = require("node:fs"), assert = require("node:assert/strict");
const run = (cmd, argv) => {
  const child = require("node:child_process").spawnSync(cmd, argv, {stdio:"inherit", cwd:root});
  process.exit(child.status ?? 1);
};
if (args[0] === "run") {
  assert.equal(args[args.indexOf("--network")+1], "none");
  assert.equal(args[args.indexOf("--pull")+1], "never");
  assert(args.includes("--read-only"));
  const mount = args[args.indexOf("--mount")+1];
  assert(mount.endsWith(",target=/snapshot,readonly"));
  const path = mount.split(",")[1].slice("source=".length);
  run("node", args.slice(args.indexOf("-e")).map(a => a.replaceAll("/snapshot", path)));
}
assert.equal(args[0], "compose");
assert(args.some(arg => arg.endsWith("/aws/compose.yml")));
const [cmd,...argv] = args.slice(args.indexOf("api")+1);
if (argv.at(-1) === "capacity" && ["root-space","data-space"].includes(process.env.FAIL)) {
  console.log(JSON.stringify({db_bytes:4096,blob_count:1,blob_bytes:10,block_size:4096,
    temp_free:process.env.FAIL === "root-space" ? 0 : 2**34,live_free:process.env.FAIL === "data-space" ? 0 : 2**34}));
} else if (argv[1] === "--backup-dir") {
  fs.writeFileSync(root + "/exported","yes");
  fs.cpSync(root + "/bundle",argv[2],{recursive:true});
} else {
  run(cmd, argv);
}
`;

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(region: "cn" | "us" = "cn", relay = "settled") {
  const root = mkdtempSync(join(tmpdir(), "botcamp-aws-"));
  roots.push(root);
  const live = join(root, "platform.sqlite");
  const db = new DatabaseSync(live);
  db.exec(`CREATE TABLE region_home(singleton,region,peer_origin);
    CREATE TABLE region_outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,id,state,done,lane);
    CREATE TABLE region_inbox(seq INTEGER PRIMARY KEY,id,state,lane);
    INSERT INTO region_outbox VALUES(1,'00000000-0000-4000-8000-000000000001','rejected',1,'');
    CREATE TABLE platform_actors(id);
    CREATE TABLE platform_uploads(upload_id,sha256,blob_relpath,byte_length,storage_mode)`);
  if (relay === "pending") db.exec("UPDATE region_outbox SET done=0");
  if (relay === "gap") db.exec("DELETE FROM region_outbox");
  const peer = region === "cn" ? "https://us.test" : "https://cn.test";
  db.prepare("INSERT INTO region_home VALUES(1,?,?)").run(region, (region === "cn" ? "v2:" : "") + peer);
  const hash = createHash("sha256").update("attachment").digest("hex");
  const rel = `sha256/${hash.slice(0,2)}/${hash.slice(2,4)}/${hash}.blob`;
  db.prepare("INSERT INTO platform_uploads VALUES('test',?,?,10,'fs_sha256')").run(hash, rel);
  db.close();
  mkdirSync(dirname(join(live + ".blobs", rel)), { recursive: true });
  writeFileSync(join(live + ".blobs", rel), "attachment");
  PlatformStore.backupExistingDbFileToDir(live, join(root, "bundle"));
  for (const [name, script] of Object.entries({aws, docker})) {
    writeFileSync(join(root,name), script, { mode: 0o700 });
  }
  mkdirSync(join(root, "services/api/dist"), { recursive: true });
  writeFileSync(join(root, "services/api/dist/cli.js"),
    'require("node:assert").equal(process.argv[2], "--verify-backup-dir"); if (process.env.FAIL === "verify") process.exit(1);');
  const env = {
    PATH: root + ":" + process.env.PATH, ROOT: root, BOTCAMP_REGION: region,
    AWS_REGION: region === "cn" ? "cn-northwest-1" : "us-east-1",
    BOTCAMP_BACKUP_BUCKET_OWNER: "123456789012", BOTCAMP_BACKUP_BUCKET: "test-private",
    BOTCAMP_REGION_BACKUP_ROOT: join(root,"staging"), BOTCAMP_IMAGE: "test:local", BOTCAMP_CADDY_IMAGE: "mock:local",
    BOTCAMP_DOMAIN: region + ".test",
    BOTCAMP_PEER_URL: peer, BOTCAMP_PLATFORM_DB_PATH: live, BOTCAMP_RELAY_CONCURRENCY: region === "cn" ? "4" : "1",
  };
  const call = (args: string[], extra = {}) => {
    const result = spawnSync("bash", ["deploy/aws/backup.sh", ...args], { env: {...env,...extra}, encoding:"utf8" });
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("private diagnostic");
    const data = JSON.parse(result.stdout);
    expect(result.status).toBe(data.ok ? 0 : 1);
    return data;
  };
  return {root, live, call, env, target:join(root, "restored"), staging:env.BOTCAMP_REGION_BACKUP_ROOT};
}

describe.skipIf(process.platform === "win32")("regional S3 backup (offline AWS and Docker doubles)", () => {
  it("reports local headroom without writing files or contacting S3", () => {
    const {root,staging,call} = fixture();
    const metrics = call(["capacity"]);
    expect(metrics).toMatchObject({ok:true,event:"botcamp_backup_capacity",capacity_ok:1});
    expect(metrics.snapshot_estimate_bytes).toBeGreaterThan(10);
    expect(metrics.root_required_bytes).toBeGreaterThan(metrics.snapshot_estimate_bytes);
    expect(metrics.data_required_bytes).toBeGreaterThanOrEqual(metrics.snapshot_estimate_bytes + 64 * 1024 ** 2);
    expect(metrics.root_free_bytes).toBeGreaterThanOrEqual(metrics.root_required_bytes);
    expect(metrics.data_free_bytes).toBeGreaterThanOrEqual(metrics.data_required_bytes);
    expect(existsSync(staging)).toBe(false);
    expect(existsSync(join(root,"calls"))).toBe(false);
    expect(existsSync(join(root,"exported"))).toBe(false);
  });

  it("budgets overlapping copies on a shared disk and checks both host disks independently", () => {
    // Use virtual sizes only. The container reports ample scratch and live free space.
    const result = spawnSync("python3",["-I","-B","-c",`
import json, os, sys
from types import SimpleNamespace
from unittest.mock import Mock
sys.path.insert(0, "deploy/aws")
import backup
gb = 1024 ** 3
stage = Mock()
stage.exists.return_value = stage.is_dir.return_value = True
backup.run = lambda *args: json.dumps(dict(db_bytes=10*gb-8*4096,blob_count=0,blob_bytes=0,
                                           block_size=4096,temp_free=100*gb,live_free=100*gb))
backup.os.statvfs = lambda path: SimpleNamespace(f_frsize=4096)
def sample(shared, root_free, data_free):
    stage.stat.return_value.st_dev = os.stat("/").st_dev + int(not shared)
    backup.shutil.disk_usage = lambda path: SimpleNamespace(free=root_free if path=="/" else data_free)
    return backup.capacity(stage)
print(json.dumps([sample(False,12*gb,12*gb+backup.PART_BYTES),
                  sample(False,12*gb-1,100*gb), sample(False,100*gb,12*gb+backup.PART_BYTES-1),
                  sample(True,22*gb-1,22*gb-1), sample(True,22*gb,22*gb)]))
`],{encoding:"utf8"});
    expect(result.status,result.stderr).toBe(0);
    const gb = 1024 ** 3;
    const values = JSON.parse(result.stdout);
    expect(values[0]).toMatchObject({capacity_ok:1,shared_volume:false,reserve_bytes:2*gb,
      root_required_bytes:12*gb,data_required_bytes:12*gb+64*1024**2});
    expect(values[1].capacity_ok).toBe(0);
    expect(values[2].capacity_ok).toBe(0);
    expect(values[3]).toMatchObject({capacity_ok:0,shared_volume:true,root_required_bytes:22*gb,data_required_bytes:22*gb});
    expect(values[4].capacity_ok).toBe(1);
  });

  it.each(["root","data"])("blocks an upload before export if the %s volume is short of space", volume => {
    const {root,call} = fixture();
    const env = {FAIL:volume + "-space"};
    const metrics = call(["capacity"],env);
    expect(metrics).toMatchObject({ok:true,capacity_ok:0});
    expect(metrics[volume + "_free_bytes"]).toBe(0);
    expect(call(["upload"],env)).toMatchObject({
      ok:false,code:"INSUFFICIENT_SPACE",stage:"capacity",capacity_ok:0,
    });
    expect(existsSync(join(root,"calls"))).toBe(false);
    expect(existsSync(join(root,"exported"))).toBe(false);
  });

  it("binds the receipt to the verified checkpoint without including events", () => {
    const {call,root} = fixture();
    const result = call(["upload","--checkpoint"]);
    const manifest = JSON.parse(readFileSync(join(root,"bundle","backup-manifest.json"),"utf8"));
    expect(result).toMatchObject({ok:true,created_at:manifest.created_at,db_sha256:manifest.db_sha256,
      summary:{ok:true,site:"cn",protocol:2,outbound:{count:1,gaps:0,pending:0}}});
    expect(JSON.stringify(result)).not.toMatch(/00000000-0000-|attachment|https:/);
  }, 15_000);

  it.each([["pending","QUEUE_NOT_DRAINED"],["gap","RECEIPT_GAP"]])(
    "rejects a %s checkpoint before multipart initiation", (relay,code) => {
      const {call,root} = fixture("cn",relay);
      expect(call(["upload","--checkpoint"])).toMatchObject({ok:false,stage:"checkpoint",code});
      expect(readFileSync(join(root,"calls"),"utf8")).not.toContain("create-multipart-upload");
    }, 15_000);

  it.each(["success","part-2","mutated"])("streams tiny test parts and handles %s", scenario => {
    const {root,env,call,target} = fixture();
    // Inject a tiny part boundary into the Python module only in this isolated test process.
    const result = spawnSync("python3",["-I","-B","-c",`
import importlib.util, json, os
spec = importlib.util.spec_from_file_location("backup", "deploy/aws/backup.py")
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
backup.PART_BYTES = 8192
original = backup.stream_bundle
def stream(bundle, consume=None):
    if consume and os.environ["FAIL"] == "mutated":
        (bundle / "backup-manifest.json").write_bytes(b"{}")
    return original(bundle, consume)
backup.stream_bundle = stream
try:
    print(json.dumps(backup.main(["upload"])))
except backup.Failure as error:
    print(json.dumps(dict(ok=False, code=error.code)))
`], {env:{...env,FAIL:scenario},encoding:"utf8"});
    expect(result.status,result.stderr).toBe(0);
    const receipt = JSON.parse(result.stdout);
    const calls = readFileSync(join(root,"calls"),"utf8");
    expect(calls.match(/\bupload-part\b/g)?.length).toBeGreaterThanOrEqual(2);
    if (scenario === "success") {
      expect(receipt.parts).toBe(Math.ceil(receipt.bytes / 8192));
      expect(call(["download",receipt.key,target])).toMatchObject({ok:true});
      expect(PlatformStore.verifyBackupBundleDir(target).ok).toBe(true);
    } else {
      expect(receipt.code).toBe(scenario === "mutated" ? "ARCHIVE_CHANGED" : "COMMAND_FAILED");
      expect(calls).toContain("abort-multipart-upload");
      expect(calls).not.toContain("complete-multipart-upload");
      expect(existsSync(join(root,"object"))).toBe(false);
    }
  }, 15_000);

  it.each(["cn","us"] as const)("round trips a %s database and attachment into a private new directory", region => {
    const { root, live, call, target, staging } = fixture(region);
    const before = readFileSync(live);
    const result = call(["upload"]);
    expect(result).toMatchObject({ok:true,region,capacity_ok:1,parts:1,blob_count:1,blob_bytes:10});
    expect(result.created_at).toBeTruthy();
    expect(result.db_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.bytes).toBe(statSync(join(root,"object")).size);
    expect(result.key).toMatch(new RegExp("^backups/" + region + "/"));
    expect(readdirSync(staging)).toEqual([]);
    expect(call(["download",result.key,target])).toMatchObject({ok:true,directory:target});
    expect(statSync(target).mode & 0o777).toBe(0o700);
    expect(PlatformStore.verifyBackupBundleDir(target)).toMatchObject({ok:true,verified_blob_count:1});
    expect(call(["download",result.key,target])).toMatchObject({code:"INVALID_DESTINATION"});
    expect(call(["download",result.key,live])).toMatchObject({code:"INVALID_DESTINATION"});
    expect(readFileSync(live)).toEqual(before);
    expect(call(["download",result.key,join(root,"denied")],{FAIL:"get-object"})).toMatchObject({code:"ACCESS_DENIED"});
  }, 15_000);

  it("rejects incorrect region, account, privacy, peer and protocol before publishing", () => {
    const { root, call } = fixture();
    expect(call(["upload"], {AWS_REGION:"us-east-1"}).code).toBe("WRONG_REGION");
    expect(call(["upload"], {BOTCAMP_BACKUP_BUCKET_OWNER:""}).code).toBe("INVALID_OWNER");
    expect(call(["upload"], {FAIL:"get-bucket-location"}).code).toBe("ACCESS_DENIED");
    expect(call(["upload"], {FAIL:"location"}).code).toBe("WRONG_BUCKET_REGION");
    expect(call(["upload"], {FAIL:"public"}).code).toBe("PUBLIC_ACCESS_NOT_BLOCKED");
    expect(call(["upload"], {BOTCAMP_PEER_URL:"https://wrong.test"}).stage).toBe("capacity");
    expect(call(["upload"], {BOTCAMP_RELAY_CONCURRENCY:"1"}).stage).toBe("capacity");
    expect(readFileSync(join(root,"calls"),"utf8")).not.toContain("create-multipart-upload");
  }, 15_000);

  it.each([["upload-part","ACCESS_DENIED"],["checksum","CHECKSUM_MISMATCH"],["conflict","KEY_CONFLICT"]])(
    "aborts failed multipart uploads on %s", (FAIL,code) => {
      const {root,call,staging} = fixture();
      expect(call(["upload"], {FAIL}).code).toBe(code);
      expect(readFileSync(join(root,"calls"),"utf8")).toContain("abort-multipart-upload");
      expect(existsSync(join(root,"object"))).toBe(false);
      expect(readdirSync(staging)).toEqual([]);
    }, 15_000);

  it("never publishes a cross-region, unverified or corrupt download", () => {
    const {root,call,target} = fixture();
    const {key} = call(["upload"]);
    expect(call(["download",key.replace("/cn/","/us/"),target]).code).toBe("INVALID_KEY");
    expect(call(["download",key,target],{BOTCAMP_RELAY_CONCURRENCY:"1"}).stage).toBe("verify");
    expect(call(["download",key,target],{FAIL:"verify"}).stage).toBe("verify");
    writeFileSync(join(root,"object"),"damaged");
    expect(call(["download",key,target]).code).toBe("CHECKSUM_MISMATCH");
    expect(existsSync(target)).toBe(false);
  }, 15_000);

  it("rejects archives with unrelated files even if their checksums match", () => {
    const {root,call,target} = fixture();
    const object = join(root,"object");
    writeFileSync(join(root,"notes.json"),"{}");
    expect(spawnSync("tar",["-cf",object,"-C",root,"notes.json"]).status).toBe(0);
    const digest = createHash("sha256").update(readFileSync(object)).digest("hex");
    expect(call(["download",`backups/cn/20261213T010101Z-${digest}.tar`,target])).toMatchObject({code:"INVALID_ARCHIVE"});
    expect(existsSync(target)).toBe(false);
  });
});
