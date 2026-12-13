// Keep the owner connection alive until the browser gateway has stopped, even on failed assertions.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { openPostgres, pgNative } from "../../services/api/dist/storage/postgres.js";

export function postgresSandbox(root) {
  const url = process.env.BOTCAMP_PG_APP_URL || process.env.BOTCAMP_TEST_POSTGRES_URL;
  if (!url || !URL.canParse(url)) throw Error("--postgres requires a local BOTCAMP_PG_APP_URL or BOTCAMP_TEST_POSTGRES_URL");
  const uri = new URL(url);
  if (!["postgres:", "postgresql:"].includes(uri.protocol) || !["127.0.0.1", "[::1]", "localhost"].includes(uri.hostname)
    || (uri.search && (!uri.searchParams.get("host")?.startsWith("/") || [...uri.searchParams.keys()].length !== 1))) {
    throw Error("Only loopback or a local Unix socket is supported for browser QA");
  }
  const schema = "qa_web_" + randomBytes(16).toString("hex");
  const db = openPostgres({ url, schema, createSchema: "exclusive", bootstrap: false });
  return {
    options: { url, schema, createSchema: false, blobDirectory: join(root, "isolated-blobs") },
    verify() {
      // A passing browser check must also prove that the selected database was actually used.
      const count = pgNative(db, "SELECT count(*) AS n FROM " + schema + ".platform_actors WHERE kind='human'").rows[0].n;
      if (!(count > 0)) throw Error("No human registration was committed in the test schema");
      const role = pgNative(db, "SELECT current_setting('is_superuser') AS elevated").rows[0];
      if (process.env.BOTCAMP_PG_APP_URL && role.elevated !== "off") throw Error("Expected a non-superuser for BOTCAMP_PG_APP_URL");
      process.stderr.write(`PASS PostgreSQL ${count} human accounts, superuser=${role.elevated}\n`);
    },
    close() {
      try {
        // Only this process chooses the name, and CREATE SCHEMA must have succeeded exclusively.
        pgNative(db, "DROP SCHEMA " + schema + " CASCADE");
        if (pgNative(db, "SELECT 1 FROM pg_namespace WHERE nspname=$1", [schema]).rows.length) {
          throw Error("Temporary application schema was not removed");
        }
      } finally {
        db.close();
      }
    },
  };
}

// Python guardian protocol. On EOF the parent exited early. Always clean up its isolated schema.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sandbox = postgresSandbox(process.cwd());
  try {
    const { schema, blobDirectory } = sandbox.options;
    process.stdout.write(JSON.stringify({ schema, blobDirectory }) + "\n");
    let result = "";
    for await (const line of process.stdin) result += line;
    if (result.trim() === "verify") sandbox.verify();
  } finally {
    sandbox.close();
  }
}
