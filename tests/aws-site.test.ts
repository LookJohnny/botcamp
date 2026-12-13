import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

function mockPlan(site: "cn" | "us", failure = "") {
  const root = mkdtempSync(join(tmpdir(), "botcamp-plan-"));
  try {
    copyFileSync("deploy/aws/plan.sh", join(root, "plan.sh"));
    const cn = site === "cn";
    const account = cn ? "111111111111" : "222222222222";
    const partition = cn ? "aws-cn" : "aws";
    const region = cn ? "cn-northwest-1" : "us-east-1";
    writeFileSync(join(root, site + ".tfvars.json"), JSON.stringify({
      site: failure === "site" ? "us" : site, account_id: account,
    }));
    writeFileSync(join(root, "commands"), "");
    writeFileSync(join(root, "aws"), `#!/bin/bash
set -eu
[[ "$AWS_REGION" == "${region}" && "$AWS_DEFAULT_REGION" == "$AWS_REGION" ]]
if [[ "$1" == s3api ]]; then
  [[ "$*" == *"--bucket state-bucket --expected-bucket-owner ${account}"* ]]
fi
case "$2" in
  get-caller-identity) echo "arn:${failure === "partition" ? "aws" : partition}:sts::${failure === "account" ? "000000000000" : account}:assumed-role/ops/build" ;;
  get-bucket-location) echo "${failure === "location" ? "eu-west-2" : cn ? region : "None"}" ;;
  get-bucket-versioning) echo "${failure === "versioning" ? "Suspended" : "Enabled"}" ;;
  get-public-access-block) echo '{"PublicAccessBlockConfiguration":{"BlockPublicAcls":true,"IgnorePublicAcls":true,"BlockPublicPolicy":true,"RestrictPublicBuckets":${failure !== "public"}}}' ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(root, "terraform"), `#!/bin/bash
set -eu
[[ "$TF_DATA_DIR" == "$PWD/.terraform/${site}" ]]
echo "$*" >> commands
`, { mode: 0o700 });
    const result = spawnSync("bash", ["plan.sh", site], {
      cwd: root, encoding: "utf8",
      env: { PATH: root + ":" + process.env.PATH, AWS_PROFILE: "test", STATE_BUCKET: "state-bucket" },
    });
    return { status: result.status, error: result.stderr, commands: readFileSync(join(root, "commands"), "utf8") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(["cn", "us"] as const)("creates a site-specific locked %s plan without applying", site => {
  const result = mockPlan(site);
  expect(result.status, result.error).toBe(0);
  const commands = result.commands.trim().split("\n");
  expect(commands).toHaveLength(2);
  expect(commands[0]).toMatch(/^-chdir=terraform init /);
  expect(commands[0]).toContain(`key=botcamp/${site}/pilot.tfstate`);
  expect(commands[0]).toContain("use_lockfile=true");
  expect(commands[0]).toContain("allowed_account_ids=");
  expect(commands[1]).toMatch(/^-chdir=terraform plan /);
  expect(commands[1]).toContain(`/${site}.tfvars.json`);
  expect(commands[1]).toContain(`/${site}.tfplan`);
});

it.each(["site", "partition", "account", "location", "versioning", "public"])(
  "rejects unexpected %s before Terraform can access state",
  failure => {
    const result = mockPlan("cn", failure);
    expect(result.status).not.toBe(0);
    expect(result.commands).toBe("");
  },
);
