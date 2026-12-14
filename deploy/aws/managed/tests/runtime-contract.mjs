// Pipe the mock terraform test -json -verbose result into this script.
// Only materialize synthetic values for the two declared ECS secrets.
// No network I/O, inherited application settings or actual cloud identity.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { rootCertificates } from "node:tls";
import { URL } from "node:url";
import { managedEnvironment } from "../../start-managed.mjs";
import { objectStore } from "../../../../services/api/src/storage/s3-objects.ts";

const expected = new Set(["cn_gateway", "us_gateway"]);
const cnPlans = new Map();
const dir = mkdtempSync(join(tmpdir(), "botcamp-contract-"));
try {
  const ca = join(dir, "fixture.pem");
  writeFileSync(ca, rootCertificates[0]);
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.includes('"cn_gateway"') && !line.includes('"us_gateway"') && !line.includes('"cn_quiesced_replacement"')) continue;
    const record = JSON.parse(line);
    const run = record["@testrun"];
    if (record.type !== "test_plan") continue;
    if (run === "cn_gateway" || run === "cn_quiesced_replacement") {
      // The provider synthesizes random computed RDS and log-group values.
      // Compare the entire resource inventory and the ECS configuration.
      cnPlans.set(run, Object.fromEntries(record.test_plan.resource_changes.map(
        ({ address, type, change }) => [address, type.startsWith("aws_ecs_") ? change.after : change.actions],
      )));
    }
    if (!expected.has(run)) continue;
    const tasks = record.test_plan.resource_changes.filter(r => r.type === "aws_ecs_task_definition");
    assert.equal(tasks.length, 1);
    const [container] = JSON.parse(tasks[0].change.after.container_definitions);
    assert.deepEqual(container.command, ["node", "deploy/aws/start-managed.mjs"]);
    const env = Object.fromEntries(container.environment.map(({ name, value }) => [name, value]));
    assert.equal(Object.keys(env).length, container.environment.length);
    for (const { name, valueFrom } of container.secrets) {
      assert.match(valueFrom, /^arn:aws(-cn)?:secretsmanager:/);
      assert.equal(env[name], undefined);
      env[name] = randomBytes(32).toString("hex");
    }
    env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI = "/v2/credentials/fixture";
    const configured = managedEnvironment(env, ca);
    assert.equal(configured.BOTCAMP_REGION + "_gateway", run);
    assert.equal(new URL(configured.BOTCAMP_POSTGRES_URL).searchParams.get("sslmode"), "verify-full");
    assert.ok(objectStore(configured));
    expected.delete(run);
    process.stdout.write("PASS " + run + " ECS task → managed entry point → PostgreSQL TLS and S3 task credentials\n");
  }
  assert.equal(expected.size, 0, "Missing mocked site plan");
  assert.equal(cnPlans.size, 2, "Missing baseline or maintenance plan");
  assert.deepEqual(cnPlans.get("cn_quiesced_replacement"), cnPlans.get("cn_gateway"));
  process.stdout.write("PASS quiesced replacement preserves the resource inventory and ECS configuration\n");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
