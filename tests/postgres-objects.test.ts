import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotCampApiGateway, type PlatformUploadView } from "../services/api/src/index.js";
import { FEATURE_VERSION, readModelConfig } from "../services/api/src/botrank/learning-ranker.js";
import { attachmentPath } from "../services/api/src/storage/object-cache.js";
import { administer, transferObjects } from "../services/api/src/storage/object-admin.js";
import { openPostgres, pgNative } from "../services/api/src/storage/postgres.js";
import { objectStore, sha256 } from "../services/api/src/storage/s3-objects.js";

// Worker isolation is intentional: a runner may synchronously hydrate a missing
// cache entry. The local HTTP fixture validates signed headers/body independently
// because S3rver 3.7.1 accepts syntactically valid v4 signatures without verifying them.
const fixture = String.raw`
const { workerData, parentPort } = require("node:worker_threads");
const http = require("node:http");
const crypto = require("node:crypto");
const map = new Map();
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const mac = (key, text) => crypto.createHmac("sha256", key).update(text).digest();
let mode = "ok";
let calls = 0;
parentPort.on("message", value => {
  if (value !== "stats") mode = value;
  parentPort.postMessage(calls);
});
if (workerData.real) {
  const S3rver = require(workerData.real);
  const backend = new S3rver({ address: "127.0.0.1", port: 0, silent: true,
    directory: workerData.root, configureBuckets: [{ name: "test-private" }] });
  backend.run().then(result => parentPort.postMessage(result.port));
} else {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const auth = req.headers.authorization || "";
    const date = req.headers["x-amz-date"];
    const day = date.slice(0, 8);
    const scope = day + "/us-east-1/s3/aws4_request";
    const signed = "host;x-amz-content-sha256;x-amz-date";
    const canonical = req.method + "\n" + req.url + "\n\nhost:" + req.headers.host +
      "\nx-amz-content-sha256:" + hash(body) + "\nx-amz-date:" + date + "\n\n" + signed + "\n" + hash(body);
    const input = ["AWS4-HMAC-SHA256", date, scope, hash(canonical)].join("\n");
    const key = [day,"us-east-1","s3","aws4_request"].reduce((k, s) => mac(k, s), "AWS4S3RVER");
    const expected = "AWS4-HMAC-SHA256 Credential=S3RVER/" + scope +
      ", SignedHeaders=" + signed + ", Signature=" + mac(key, input).toString("hex");
    calls++;
    if (auth !== expected || req.headers["x-amz-content-sha256"] !== hash(body) ||
        !req.url.startsWith("/test-private/objects/")) return res.writeHead(403).end("private diagnostic");
    if (mode === "offline" || (mode === "no-delete" && req.method === "DELETE")) return res.writeHead(503).end("private diagnostic");
    if (mode === "redirect") return res.writeHead(307, {location: "/elsewhere"}).end();
    if (mode === "timeout") return;
    if (req.method === "PUT") {
      map.set(req.url, body);
      return res.writeHead(200).end();
    }
    if (req.method === "DELETE") {
      map.delete(req.url);
      return res.writeHead(204).end();
    }
    if (!map.has(req.url)) return res.writeHead(404).end();
    const bytes = map.get(req.url);
    res.writeHead(200).end(mode === "corrupt" ? Buffer.alloc(bytes.length, 33) :
      mode === "oversize" ? Buffer.concat([bytes, Buffer.alloc(100)]) : bytes);
  });
  server.listen(0,"127.0.0.1",() => parentPort.postMessage(server.address().port));
}
`;

const scratch: string[] = [];
const servers: Worker[] = [];
const gateways: BotCampApiGateway[] = [];
afterEach(async () => {
  gateways.splice(0).forEach(instance => instance.close());
  await Promise.all(servers.splice(0).map(server => server.terminate()));
  scratch.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
  vi.unstubAllEnvs();
});

function configured(env: NodeJS.ProcessEnv) {
  const store = objectStore(env);
  if (!store) throw new Error("Expected isolated object store");
  return store;
}

async function local(real?: string) {
  const root = mkdtempSync(join(tmpdir(), "botcamp-s3-"));
  scratch.push(root);
  const worker = new Worker(fixture, { eval: true, workerData: { root, real }, env: {} });
  servers.push(worker);
  const [port] = await once(worker, "message");
  const path = join(root, "data.sqlite");
  const env = {
    BOTCAMP_OBJECT_STORE: "s3", BOTCAMP_S3_ENDPOINT: "http://127.0.0.1:" + port,
    BOTCAMP_S3_BUCKET: "test-private", BOTCAMP_S3_PREFIX: "objects",
    BOTCAMP_S3_REGION: "us-east-1", BOTCAMP_S3_TIMEOUT_MS: "2500",
    BOTCAMP_S3_ACCESS_KEY_ID: "S3RVER", BOTCAMP_S3_SECRET_ACCESS_KEY: "S3RVER",
    BOTCAMP_PLATFORM_DB_PATH: path,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return { root, path, env, store: configured(env), mode: async (mode: string) => {
    worker.postMessage(mode);
    return (await once(worker, "message"))[0] as number;
  } };
}

function app(path: string) {
  const instance = new BotCampApiGateway({ platformDbPath: path });
  gateways.push(instance);
  return instance;
}

const body = Buffer.from("供需双方的测试附件 🌱");
const params = { filename: "说明.md", content_base64: body.toString("base64") };
const alice = { "x-actor-handle": "alice" };
const bob = { "x-actor-handle": "bob" };
const maya = { "x-actor-handle": "maya" };
const upload = (gateway: BotCampApiGateway, extra = {}) =>
  gateway.dispatch({ method: "POST", path: "/v1/platform/uploads", body: { ...params, ...extra }, headers: alice });
const raw = (gateway: BotCampApiGateway, path: string, headers: Record<string,string> = alice) =>
  gateway.dispatch({ method: "GET", path, headers });

const realModule = process.env["BOTCAMP_TEST_S3RVER"];
for (const real of [undefined, ...(realModule ? [realModule] : [])]) {
  describe(real ? "S3rver on loopback" : "signed local object server", () => {
    it("enforces upload ACLs, repairs caches, isolates duplicate content and deletes only after commit", async () => {
      const { path, store, mode } = await local(real);
      const gateway = app(path);
      const group = await gateway.dispatch({ method: "POST", path: "/v1/platform/im/threads", headers: alice,
        body: { thread_kind: "group", title: "交付", member_handles: ["bob"] } });
      const threadId = (group.body as {thread:{thread_id:string}}).thread.thread_id;
      const result = await upload(gateway, { thread_id: threadId });
      expect(result.status).toBe(201);
      const first = (result.body as { upload: PlatformUploadView }).upload;
      const duplicate = ((await upload(gateway)).body as { upload: PlatformUploadView }).upload;
      expect(first.sha256).toBe(sha256(body));
      expect(duplicate.sha256).toBe(first.sha256);
      expect(duplicate.upload_id).not.toBe(first.upload_id);
      const file = join(path + ".blobs", attachmentPath(first.sha256));
      const ref = { kind: "upload" as const, id: first.upload_id, sha256: first.sha256, size: body.length };
      expect(await store.get(ref)).toEqual(body);
      rmSync(file);
      const count = await mode("stats");
      expect((await raw(gateway, first.url, maya)).status).toBe(403);
      expect((await raw(gateway, duplicate.url, bob)).status).toBe(403);
      expect(await mode("stats")).toBe(count);
      expect(existsSync(file)).toBe(false);
      const response = await raw(gateway, first.url, bob);
      expect(response.status).toBe(200);
      expect(response.body).toEqual(body);
      expect(readFileSync(file)).toEqual(body);
      expect(JSON.stringify(response.headers)).not.toContain("test-private");
      expect((await raw(gateway, first.url, { ...bob, "if-none-match": '"sha256-' + first.sha256 + '"' })).status).toBe(304);
      writeFileSync(file, "bad");
      expect(gateway.platformStore.getUploadRawInternal(first.upload_id)?.data).toEqual(body);
      expect(readFileSync(file)).toEqual(body);
      const sent = await gateway.dispatch({ method: "POST", path: "/v1/platform/im/threads/" + threadId + "/messages",
        headers: alice, body: { body: "已发送", attachments: [{ kind: "file", title: "说明", upload_id: first.upload_id }] } });
      const messageId = (sent.body as { message: { message_id: string } }).message.message_id;
      const actorId = gateway.platformStore.resolveActorByHandle("alice")?.actor_id ?? "";
      expect(() => gateway.platformStore.runAtomicTransaction(() => {
        gateway.platformStore.retractMessage({ messageId, actorId });
        throw new Error("forced rollback");
      })).toThrow("forced rollback");
      expect(await store.get(ref)).toEqual(body);
      expect((await raw(gateway, first.url, bob)).status).toBe(200);
      const retracted = await gateway.dispatch({ method: "POST", headers: alice, body: {},
        path: "/v1/platform/im/messages/" + messageId + "/retract" });
      expect(retracted.status).toBe(200);
      expect((await raw(gateway, first.url, bob)).status).toBe(404);
      await vi.waitFor(async () => expect(store.get(ref)).rejects.toMatchObject({ reason: "missing" }));
      expect(await store.get({ ...ref, id: duplicate.upload_id })).toEqual(body);
      expect(readFileSync(file)).toEqual(body);
    });

    it("moves a legacy filesystem upload both ways and reverts to the local driver", async () => {
      const { path, env } = await local(real);
      vi.stubEnv("BOTCAMP_OBJECT_STORE", "local");
      const legacy = app(path);
      const original = ((await upload(legacy)).body as { upload: PlatformUploadView }).upload;
      const file = join(path + ".blobs", attachmentPath(original.sha256));
      await expect(administer(["verify"], env)).rejects.toMatchObject({ reason: "missing" });
      expect(await administer(["push"], env)).toMatchObject({ count: 1, bytes: body.length, uploaded: 1 });
      expect(await administer(["push"], env)).toMatchObject({ uploaded: 0 });
      rmSync(file);
      expect((await raw(legacy, original.url)).status).toBe(404);
      expect(await administer(["pull"], env)).toMatchObject({ count: 1 });
      expect((await raw(legacy, original.url)).body).toEqual(body);
      expect(await administer(["verify"], env)).toMatchObject({ count: 1 });
    });

    it("publishes a validated ranking model, pins exact bytes and falls back to rules", async () => {
      const { root, env, store } = await local(real);
      const source = join(root, "training.json");
      const target = join(root, "replica.json");
      const model = { kind: "logistic", scope: "members", featureVersion: FEATURE_VERSION, version: "test-artifact",
        fields: ["base"], examples: 36, trainedThrough: 1, weights: [0.4], intercept: 0.2 };
      writeFileSync(source, JSON.stringify(model));
      const digest = sha256(readFileSync(source));
      expect(await administer(["push-model", source], env)).toMatchObject({ sha256: digest });
      const conf = { ...env, BOTRANK_MODEL_SHA256: digest, BOTRANK_MODEL_MODE: "shadow" };
      expect(readModelConfig(conf).model).toEqual(model);
      expect(readModelConfig({ ...conf, BOTRANK_MODEL_SHA256: "a".repeat(64), BOTRANK_MODEL_FILE: source }).mode).toBe("rules");
      await administer(["pull-model", digest, target], env);
      expect(readFileSync(target)).toEqual(readFileSync(source));
      expect(readModelConfig({ ...conf, BOTCAMP_OBJECT_STORE: "local", BOTRANK_MODEL_FILE: target }).model).toEqual(model);
      const invalid = Buffer.from('{"kind":"arbitrary"}');
      await store.put({ kind: "model", sha256: sha256(invalid) }, invalid);
      expect(readModelConfig({ ...conf, BOTRANK_MODEL_SHA256: sha256(invalid) }).mode).toBe("rules");
    });
  });
}

it("does not infer a cloud endpoint or credentials", () => {
  expect(objectStore({})).toBeUndefined();
  expect(() => objectStore({ BOTCAMP_OBJECT_STORE: "s3" })).toThrow("configuration");
  for (const endpoint of ["http://example.invalid", "https://example.invalid/other", "https://user:pw@example.invalid"]) {
    expect(() => objectStore({ BOTCAMP_OBJECT_STORE: "s3", BOTCAMP_S3_ENDPOINT: endpoint,
      BOTCAMP_S3_BUCKET: "unused", BOTCAMP_S3_ACCESS_KEY_ID: "test", BOTCAMP_S3_SECRET_ACCESS_KEY: "test" })).toThrow("configuration");
  }
});

it("bounds transfer time and size, rejects wrong signatures, redirects, path escapes and corruption", async () => {
  const { store, env, mode, path, root } = await local();
  const ref = { kind: "upload" as const, id: "upl_demo", sha256: sha256(body), size: body.length };
  await store.put(ref, body);
  await expect(configured({ ...env, BOTCAMP_S3_SECRET_ACCESS_KEY: "incorrect" }).get(ref)).rejects.toMatchObject({ reason: "rejected" });
  await expect(store.get({ ...ref, id: "../outside" })).rejects.toMatchObject({ reason: "corrupt" });
  for (const error of ["corrupt", "oversize", "redirect", "timeout"]) {
    await mode(error);
    await expect(configured({ ...env, BOTCAMP_S3_TIMEOUT_MS: "300" }).get(ref)).rejects.toMatchObject({
      reason: ["corrupt", "oversize"].includes(error) ? "corrupt" : "unavailable",
    });
  }
  await mode("ok");
  const gateway = app(path);
  const result = (await upload(gateway)).body as { upload: PlatformUploadView };
  const file = join(path + ".blobs", attachmentPath(result.upload.sha256));
  const target = join(root, "outside");
  writeFileSync(target, "unchanged");
  rmSync(file);
  symlinkSync(target, file);
  expect((await raw(gateway, result.upload.url)).status).toBe(503);
  expect(readFileSync(target, "utf8")).toBe("unchanged");
  rmSync(file);
  await mode("corrupt");
  const bad = await raw(gateway, result.upload.url);
  expect(bad.status).toBe(503);
  expect(existsSync(file)).toBe(false);
  expect((await upload(gateway)).status).toBe(503);
  await mode("ok");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    expect(db.prepare("SELECT COUNT(*) n FROM platform_uploads").get()?.n).toBe(1);
    await transferObjects(db, path + ".blobs", store, "pull");
    await mode("offline");
    expect((await raw(gateway, result.upload.url)).body).toEqual(body);
  } finally { db.close(); }
});

it("revalidates the session after remote I/O and before publishing metadata or materializing a cache", async () => {
  const { path } = await local();
  const gateway = app(path);
  const platform = gateway.platformStore;
  const actor = platform.resolveActorByHandle("alice")?.actor_id ?? "";
  const input = { uploaderActorId: actor, filename: params.filename, contentBase64: params.content_base64 };
  await expect(platform.createUploadForRequest(input, () => false)).rejects.toThrow("请重新登录");
  const db = new DatabaseSync(path, { readOnly: true });
  try { expect(db.prepare("SELECT count(*) AS n FROM platform_uploads").get()?.n).toBe(0); }
  finally { db.close(); }
  const file = platform.createUpload(input);
  const cache = join(path + ".blobs", attachmentPath(file.sha256));
  rmSync(cache);
  await expect(platform.getObjectUploadForActor(file.upload_id, actor, () => false)).rejects.toThrow("请重新登录");
  expect(existsSync(cache)).toBe(false);
  expect(platform.getUploadRawForActor(file.upload_id, actor).data).toEqual(body);
});

const postgres = process.env["BOTCAMP_TEST_POSTGRES_URL"];
if (postgres) it("serves one PostgreSQL schema from separate replica caches and the same S3 origin", async () => {
  const address = new URL(postgres);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(address.hostname) ||
      (address.search && (!address.searchParams.get("host")?.startsWith("/") ||
       [...address.searchParams.keys()].length !== 1))) throw new Error("A local test server is required");
  const { root, env } = await local(realModule);
  const schema = "test_objects_" + randomBytes(10).toString("hex");
  const db = openPostgres({ url: postgres, schema, createSchema: "exclusive" });
  const clients: BotCampApiGateway[] = [];
  try {
    const open = (blobDirectory: string) => {
      const gateway = new BotCampApiGateway({ postgres: { url: postgres, schema, blobDirectory, createSchema: false } });
      clients.push(gateway);
      return gateway;
    };
    const primary = open(join(root, "primary"));
    const replica = open(join(root, "replica"));
    const result = await upload(primary);
    expect(result.status).toBe(201);
    const file = (result.body as {upload: PlatformUploadView}).upload;
    const cache = join(root, "replica", attachmentPath(file.sha256));
    expect(existsSync(cache)).toBe(false);
    expect((await raw(replica, file.url, bob)).status).toBe(403);
    expect(existsSync(cache)).toBe(false);
    expect((await raw(replica, file.url)).body).toEqual(body);
    expect(readFileSync(cache)).toEqual(body);
    const settings = { ...env, BOTCAMP_STORAGE_DRIVER: "postgres", BOTCAMP_POSTGRES_SCHEMA: schema,
      BOTCAMP_POSTGRES_URL: postgres, BOTCAMP_PG_BLOB_DIR: join(root, "restored") };
    expect(await administer(["pull"], settings)).toMatchObject({ count: 1 });
    expect(await administer(["verify"], settings)).toMatchObject({ count: 1 });
  } finally {
    for (const client of clients) client.close();
    try { pgNative(db, "DROP SCHEMA " + schema + " CASCADE"); } finally { db.close(); }
  }
}, 60_000);

it("compensates an aborted transaction and retries offline deletion in the correct namespace", async () => {
  const { path, env, mode, store } = await local();
  const platform = app(path).platformStore;
  const uploaderActorId = platform.resolveActorByHandle("alice")?.actor_id ?? "";
  let id = "";
  const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
  try {
    await mode("no-delete");
    expect(() => platform.runAtomicTransaction(() => {
      id = platform.createUpload({ uploaderActorId, filename: params.filename, contentBase64: params.content_base64 }).upload_id;
      throw new Error("rollback insertion");
    })).toThrow("rollback insertion");
    await vi.waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringContaining("removal pending")));
    const ref = { kind: "upload" as const, id, sha256: sha256(body), size: body.length };
    expect(platform.getUploadRawInternal(id)).toBeNull();
    expect(await store.get(ref)).toEqual(body);
    await mode("ok");
    expect(await administer(["retry"], { ...env, BOTCAMP_S3_PREFIX: "another" })).toEqual({ removed: 0 });
    expect(await administer(["retry"], env)).toEqual({ removed: 1 });
    await expect(store.get(ref)).rejects.toMatchObject({ reason: "missing" });
    expect(await administer(["retry"], env)).toEqual({ removed: 0 });
  } finally { warning.mockRestore(); }
});
