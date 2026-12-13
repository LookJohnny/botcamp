import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

const scratch: string[] = [];
afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, {recursive:true, force:true});
});
function run(args:string[], env = {}) {
  const result = spawnSync("python3", ["-I","deploy/aws/reconcile.py",...args], {
    env:{PATH:process.env.PATH,...env}, encoding:"utf8",
  });
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toMatch(/\.invalid|private|00000000-|aaaaaaa|bbbbbbb|\.sqlite/);
  const value = JSON.parse(result.stdout);
  expect(result.status).toBe(value.ok ? 0 : 1);
  return value;
}
function summary(site:"cn"|"us", version:1|2, sql = "", domain = site + ".invalid") {
  const root = mkdtempSync(join(tmpdir(),"botcamp-reconcile-"));
  scratch.push(root);
  const file = join(root,"botcamp.sqlite");
  const db = new DatabaseSync(file);
  const peer = site === "cn" ? "https://us.invalid" : "https://cn.invalid";
  db.exec(`CREATE TABLE region_home(singleton, region, peer_origin);
    CREATE TABLE region_outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, id, state, done, payload);
    CREATE TABLE region_inbox(seq INTEGER PRIMARY KEY, id, state);
    INSERT INTO region_home VALUES (1,'${site}','${version === 2 ? "v2:" : ""}${peer}');`);
  for (const direction of ["cn","us"]) {
    for (const seq of [1,2,3]) {
      const id = "00000000-0000-4000-8000-0000000000" + (direction === "cn" ? "1" : "2") + seq;
      const state = seq === 2 ? "rejected" : "delivered";
      if (site === direction) db.prepare("INSERT INTO region_outbox VALUES(?,?,?,1,NULL)").run(seq,id,state);
      else db.prepare("INSERT INTO region_inbox VALUES(?,?,?)").run(seq,id,state);
    }
  }
  if (version === 2) db.exec(`ALTER TABLE region_outbox ADD COLUMN lane TEXT DEFAULT '';
    ALTER TABLE region_inbox ADD COLUMN lane TEXT DEFAULT ''`);
  if (sql) db.exec(sql);
  db.close();
  const bytes = readFileSync(file);
  writeFileSync(join(root,"backup-manifest.json"), JSON.stringify({
    complete:true, schema_version:1, db_filename:"botcamp.sqlite", db_bytes:bytes.length,
    db_sha256:createHash("sha256").update(bytes).digest("hex"),
  }));
  const data = run(["export",root],{BOTCAMP_REGION:site,BOTCAMP_DOMAIN:domain,BOTCAMP_PEER_URL:peer});
  expect(data.ok).toBe(true);
  expect(readFileSync(file)).toEqual(bytes);
  const result = join(root,"summary.json");
  writeFileSync(result, JSON.stringify(data));
  return result;
}

const parallel = `UPDATE region_outbox SET lane='${"a".repeat(64)}' WHERE seq=3;
  UPDATE region_inbox SET lane='${"a".repeat(64)}' WHERE seq=3;`;
it("compares v1 receipts before and after a quiescent v2 upgrade and excludes row data", () => {
  const oldCn = summary("cn",1), oldUs = summary("us",1);
  const cn = summary("cn",2), us = summary("us",2);
  expect(run(["verify",cn,us,oldCn,oldUs])).toMatchObject({ok:true,baseline_checked:true,cn_to_us:3,us_to_cn:3});
  expect(run(["verify",cn,oldUs]).code).toBe("PROTOCOL_MISMATCH");
  expect(run(["verify",cn,summary("us",2,"","another.invalid")]).code).toBe("PAIR_MISMATCH");
  const nextCn = summary("cn",2,parallel), nextUs = summary("us",2,parallel);
  expect(run(["verify",nextCn,nextUs]).ok).toBe(true);
  expect(run(["verify",nextCn,nextUs,oldCn,oldUs]).code).toBe("CHECKPOINT_MISMATCH");
});
it("rejects outstanding cancellations, holes, truncated tails and same-count discrepancies in either direction", () => {
  const cn = summary("cn",2,parallel), us = summary("us",2,parallel);
  const altered = (sql:string) => summary("cn",2,parallel + sql);
  const check = (sql:string) => run(["verify",altered(sql),us]).code;
  expect(check("UPDATE region_outbox SET done=0 WHERE seq=2")).toBe("QUEUE_NOT_DRAINED");
  expect(check("DELETE FROM region_inbox WHERE seq=2")).toBe("RECEIPT_GAP");
  expect(check("DELETE FROM region_outbox WHERE seq=3")).toBe("RECEIPT_GAP");
  expect(check("UPDATE region_inbox SET state='rejected' WHERE seq=3")).toBe("US_TO_CN_MISMATCH");
  expect(check(`UPDATE region_outbox SET lane='${"b".repeat(64)}' WHERE seq=3`)).toBe("CN_TO_US_MISMATCH");
  expect(check("UPDATE region_outbox SET id='00000000-0000-4000-8000-000000000099' WHERE seq=3")).toBe("CN_TO_US_MISMATCH");
  writeFileSync(cn, JSON.stringify({...JSON.parse(readFileSync(cn,"utf8")), unexpected:"private"}));
  expect(run(["verify",cn,us])).toEqual({ok:false,code:"INVALID_SUMMARY"});
});
