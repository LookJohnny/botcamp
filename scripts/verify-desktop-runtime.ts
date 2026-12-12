// Run with the embedded Node binary from a read-only copy of Resources/app.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { A2AAgentCard } from "../packages/contracts/src/index.js";
import type * as Api from "../services/api/src/index.js";

const dataDir = process.argv[2];
assert(dataDir && path.isAbsolute(dataDir), "Expected a temporary data directory");
const app = process.cwd();
assert.equal(fs.realpathSync(process.execPath), path.resolve(app, "../runtime/bin/node"));
assert(Number(process.versions.node.split(".")[0]) >= 24, "Expected Node 24 or later");
const entry = (dir: string) => {
  fs.accessSync(path.join(app, dir, "dist/cli.js"));
  return pathToFileURL(path.join(app, dir, "dist/index.js")).href;
};
const [api, runner, worker] = await Promise.all([
  import(entry("services/api")) as Promise<typeof Api>,
  import(entry("apps/runner")),
  import(entry("services/worker")),
]);
assert.equal(typeof runner.LocalBotJobWorker, "function");
assert.equal(typeof worker.OutboxInboxWorker, "function");

const gateway = new api.BotCampApiGateway({
  autoSeedPlatform: false,
  platformDbPath: path.join(dataDir, "smoke.sqlite"),
});
async function get(url: string) {
  const response = await gateway.dispatch({
    method: "GET",
    path: url,
    headers: { host: "127.0.0.1:4020" },
  });
  assert.equal(response.status, 200, `Bundled gateway failed GET ${url}`);
  return response.body;
}

try {
  const health = (await get("/readyz")) as { ready: boolean };
  assert.equal(health.ready, true);
  const html = await get("/");
  assert(typeof html === "string" && html.includes('id="root"'));
  for (const url of ["/?intake=preview", "/?deal=preview", "/?accept=preview"]) {
    assert.equal(await get(url), html, `Missing web entry ${url}`);
  }
  const assets = Array.from(
    html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g),
    (match) => match[1] ?? "",
  );
  assert(assets.some(url => url.endsWith(".js")), "Missing web entry script");
  assert(assets.some(url => url.endsWith(".css")), "Missing web stylesheet");
  for (const url of assets) {
    const body = await get(url);
    assert(typeof body === "string" && body.length > 0, `Empty asset ${url}`);
  }
  const card = (await get("/.well-known/agent-card.json")) as A2AAgentCard;
  assert(card.documentationUrl && card.authentication.jwksUri);
  const spec = await get(new URL(card.documentationUrl).pathname);
  const source = new URL("../docs/a2a-openapi-v1.json", import.meta.url);
  assert.deepEqual(spec, JSON.parse(fs.readFileSync(source, "utf8")));
  const jwks = (await get(new URL(card.authentication.jwksUri).pathname)) as {
    keys: unknown[];
  };
  assert(Array.isArray(jwks.keys) && jwks.keys.length > 0);
  console.log("Desktop bundle verified: API, Runner/Worker imports, web assets, Agent Card, OpenAPI and JWKS.");
} finally {
  gateway.close();
}
