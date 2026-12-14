// Fargate only. The normal image command still starts the local SQLite CLI.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";

const cli = join(import.meta.dirname, "../../services/api/dist/cli.js");
const bundle = join(import.meta.dirname, "rds-ca.pem");

function required(condition) {
  if (!condition) throw Error("Invalid managed gateway configuration");
}

// Keep passwords out of the task definition, command line, logs and EFS.
// A missing setting must never start an unpaired, unseeded SQLite site.
export function managedEnvironment(env, caFile = bundle) {
  const region = env.BOTCAMP_REGION;
  required(region === "cn" || region === "us");
  const home = region === "cn" ? "cn-northwest-1" : "us-east-1";
  const domain = region === "cn" ? "amazonaws.com.cn" : "amazonaws.com";
  const host = env.BOTCAMP_DB_HOST ?? "";
  required(/^[a-z0-9-]+[.][a-z0-9-]+[.]/.test(host) &&
    (host.endsWith("." + home + ".rds." + domain) || host.endsWith(".rds." + home + "." + domain)) &&
    host.split(".").every(label => /^[a-z0-9-]{1,63}$/.test(label)));
  required(env.BOTCAMP_DB_USER === "botcamp_app" && env.BOTCAMP_STORAGE_DRIVER === "postgres" &&
    env.BOTCAMP_POSTGRES_SCHEMA === "botcamp" && env.BOTCAMP_POSTGRES_URL === undefined);
  required(/^[a-f0-9]{64}$/.test(env.BOTCAMP_DB_PASSWORD ?? "") &&
    /^[a-f0-9]{64}$/i.test(env.BOTCAMP_RELAY_SECRET ?? "") &&
    env.BOTCAMP_DB_PASSWORD !== env.BOTCAMP_RELAY_SECRET.toLowerCase() &&
    env.BOTCAMP_RELAY_SECRET_FILE === undefined);
  required(env.BOTCAMP_OBJECT_STORE === "s3" && env.BOTCAMP_S3_CREDENTIALS === "ecs" &&
    env.BOTCAMP_S3_REGION === home && env.BOTCAMP_S3_PREFIX === "attachments/" + region &&
    env.BOTCAMP_S3_ENDPOINT === "https://s3." + home + "." + domain &&
    env.BOTCAMP_S3_BUCKET?.startsWith("botcamp-" + region + "-managed-files-") &&
    env.BOTCAMP_S3_BUCKET.endsWith("-" + home) && env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI);
  required(env.NODE_ENV === "production" && env.BOTCAMP_DEPLOYMENT_MODE === "saas" &&
    env.BOTCAMP_DISABLE_DEMO_SEED === "true" && env.BOTCAMP_COOKIE_SECURE === "true" &&
    ["closed", "invite"].includes(env.BOTCAMP_REGION_ADMISSION) &&
    env.BOTCAMP_PEER_URL?.startsWith("https://") && env.BOTCAMP_PG_BLOB_DIR &&
    env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
  const ca = readFileSync(caFile);
  required(!ca.includes("PRIVATE KEY") && new X509Certificate(ca).ca);

  const uri = new URL("postgresql://" + host + ":5432/botcamp");
  uri.username = env.BOTCAMP_DB_USER;
  uri.password = env.BOTCAMP_DB_PASSWORD;
  uri.searchParams.set("sslmode", "verify-full");
  uri.searchParams.set("sslrootcert", caFile);
  const result = { ...env, BOTCAMP_POSTGRES_URL: uri.href };
  delete result.BOTCAMP_DB_PASSWORD;
  delete result.BOTCAMP_PLATFORM_DB_PATH;
  return result;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    required(!args.length || args[0] === "region-probe" ||
      (args[0] === "admission" && ["status", "set", "revoke"].includes(args[1])));
    // Replace this Linux process, retaining the ECS stop signal and exit status.
    process.execve(process.execPath, [process.execPath, cli, ...args], managedEnvironment(process.env));
  } catch {
    process.stderr.write('{"event":"botcamp_managed_start_failed"}\n');
    process.exitCode = 1;
  }
}
