/** Private path-style objects only. No discovery, default credential chain,
 * URL redirects, list operations, public ACLs or client-visible bucket URLs. */
import { createHash, createHmac } from "node:crypto";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { Worker, workerData } from "node:worker_threads";

const LIMIT = 2 * 1024 * 1024;
const MODEL_LIMIT = 65_536;
const reasons = ["unavailable", "missing", "rejected", "corrupt", "configuration"] as const;
type Reason = typeof reasons[number];

export class ObjectError extends Error {
  readonly reason: Reason;
  constructor(reason: Reason) {
    super("Object storage " + reason);
    this.reason = reason;
  }
}

interface Credentials {
  access: string; secret: string; token: string | undefined;
}

interface Config {
  origin: string; region: string; bucket: string; prefix: string;
  identity: Credentials | { relativeUri: string }; timeout: number;
}

function credentials(access: unknown, secret: unknown, token: unknown): Credentials {
  if (typeof access !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(access) ||
      typeof secret !== "string" || !/^[!-~]{1,512}$/.test(secret) ||
      (token !== undefined && (typeof token !== "string" || !/^[!-~]{1,16384}$/.test(token)))) {
    throw new ObjectError("configuration");
  }
  return { access, secret, token };
}

function identity(env: NodeJS.ProcessEnv, origin: string, region: string): Config["identity"] {
  const source = env["BOTCAMP_S3_CREDENTIALS"] ?? "static";
  const access = env["BOTCAMP_S3_ACCESS_KEY_ID"];
  const secret = env["BOTCAMP_S3_SECRET_ACCESS_KEY"];
  const token = env["BOTCAMP_S3_SESSION_TOKEN"];
  if (source === "static") return credentials(access, secret, token);

  // Only explicit ECS task roles. Pin both the source and destination of the
  // session token. Never use an environment-supplied host or an IMDS fallback.
  const relativeUri = env["AWS_CONTAINER_CREDENTIALS_RELATIVE_URI"] ?? "";
  const suffix = region.startsWith("cn-") ? "amazonaws.com.cn" : "amazonaws.com";
  if (source !== "ecs" || access !== undefined || secret !== undefined || token !== undefined ||
      env["AWS_CONTAINER_CREDENTIALS_FULL_URI"] !== undefined ||
      !/^\/v2\/credentials\/[A-Za-z0-9_-]{1,128}$/.test(relativeUri) ||
      origin !== "https://s3." + region + "." + suffix) throw new ObjectError("configuration");
  return { relativeUri };
}

export function objectStore(env: NodeJS.ProcessEnv = process.env): S3Objects | undefined {
  const mode = env["BOTCAMP_OBJECT_STORE"] ?? "local";
  if (mode === "local") return;
  const bad = () => new ObjectError("configuration");
  if (mode !== "s3") throw bad();
  const region = env["BOTCAMP_S3_REGION"] ?? "us-east-1";
  const bucket = env["BOTCAMP_S3_BUCKET"] ?? "";
  const prefix = env["BOTCAMP_S3_PREFIX"] ?? "botcamp";
  const timeout = Number(env["BOTCAMP_S3_TIMEOUT_MS"] ?? 4000);
  let endpoint: URL;
  try { endpoint = new URL(env["BOTCAMP_S3_ENDPOINT"] ?? ""); }
  catch { throw bad(); }
  const loopback = endpoint.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if ((!loopback && endpoint.protocol !== "https:") || endpoint.username || endpoint.password ||
      endpoint.pathname !== "/" || endpoint.search || endpoint.hash ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(region) || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      bucket.includes("..") || !/^[a-zA-Z0-9_-]{1,128}(?:\/[a-zA-Z0-9_-]{1,128})?$/.test(prefix) ||
      !Number.isInteger(timeout) || timeout < 100 || timeout > 30_000) throw bad();
  return new S3Objects({ origin: endpoint.origin, bucket, prefix, region, identity: identity(env, endpoint.origin, region), timeout });
}

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type ObjectRef =
  | { kind: "upload"; id: string; sha256: string; size: number }
  | { kind: "model"; sha256: string };
type Operation = { method: "get"; ref: ObjectRef } |
  { method: "put"; ref: ObjectRef; data: Uint8Array } | { method: "delete"; id: string };

function uploadKey(id: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ObjectError("corrupt");
  return "uploads/" + id + ".blob";
}

function key(ref: ObjectRef) {
  if (!/^[0-9a-f]{64}$/.test(ref.sha256)) throw new ObjectError("corrupt");
  if (ref.kind === "model") return "models/" + ref.sha256 + ".json";
  if (!Number.isSafeInteger(ref.size) || ref.size < 0 || ref.size > LIMIT) throw new ObjectError("corrupt");
  return uploadKey(ref.id);
}

export function verified(ref: ObjectRef, data: Buffer): Buffer {
  key(ref);
  if ((ref.kind === "upload" ? data.length !== ref.size : data.length > MODEL_LIMIT) ||
      sha256(data) !== ref.sha256) throw new ObjectError("corrupt");
  return data;
}

function mac(k: Buffer | string, text: string) {
  return createHmac("sha256", k).update(text).digest();
}

const TASK_TIMEOUT = 2000;
type TaskCredentials = Credentials & { expires: number };
async function taskCredentials(relativeUri: string, timeout: number): Promise<TaskCredentials> {
  try {
    const url = new URL("http://169.254.170.2" + relativeUri);
    const bytes = await transfer(url, "GET", {}, Math.min(TASK_TIMEOUT, timeout), 32_768);
    const record = JSON.parse(bytes.toString("utf8"));
    const expires = Date.parse(record.Expiration);
    if (typeof record.Token !== "string" || typeof record.Expiration !== "string" ||
        !Number.isFinite(expires) || expires <= Date.now() + timeout + 5000) throw new ObjectError("unavailable");
    return { ...credentials(record.AccessKeyId, record.SecretAccessKey, record.Token), expires };
  } catch {
    // A missing/malformed identity is never evidence that an object is missing.
    throw new ObjectError("unavailable");
  }
}

// Per-store, in-memory cache. Simultaneous uploads share one refresh, including
// its failure. Never reuse an expired identity or serialize a pending request.
function provider({ identity, timeout }: Config): () => Promise<Credentials> {
  if (!("relativeUri" in identity)) return async () => identity;
  let cache: TaskCredentials | undefined;
  let pending: Promise<TaskCredentials> | undefined;
  return async () => {
    if (cache && cache.expires > Date.now() + 300_000) return cache;
    pending ??= taskCredentials(identity.relativeUri, timeout)
      .then(value => cache = value)
      .finally(() => { pending = undefined; });
    return pending;
  };
}

type Method = "GET" | "PUT" | "DELETE";
function exchange(c: Config, auth: Credentials, method: Method, path: string, limit: number, body?: Buffer): Promise<Buffer> {
  const url = new URL("/" + c.bucket + "/" + c.prefix + "/" + path, c.origin);
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const digest = sha256(body ?? "");
  const headers = { host: url.host, "x-amz-content-sha256": digest, "x-amz-date": date,
    ...(auth.token && { "x-amz-security-token": auth.token }) };
  const names = Object.keys(headers).join(";");
  const canonical = Object.entries(headers).map(([k, v]) => k + ":" + v + "\n").join("");
  const requestHash = sha256([method, url.pathname, "", canonical, names, digest].join("\n"));
  const scope = day + "/" + c.region + "/s3/aws4_request";
  const signingKey = mac(mac(mac(mac("AWS4" + auth.secret, day), c.region), "s3"), "aws4_request");
  const signature = mac(signingKey, ["AWS4-HMAC-SHA256", date, scope, requestHash].join("\n")).toString("hex");
  const authorization = "AWS4-HMAC-SHA256 Credential=" + auth.access + "/" + scope +
    ", SignedHeaders=" + names + ", Signature=" + signature;
  return transfer(url, method, { ...headers, authorization }, c.timeout, limit, body);
}

function transfer(url: URL, method: Method, headers: Record<string, string>, timeout: number, limit: number, body?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // A single deadline covers DNS, connect and body. Never surface an upstream
    // response body, request headers, bucket path or URL to the caller.
    const send = url.protocol === "https:" ? https : http;
    const fail = (reason: Reason) => reject(new ObjectError(reason));
    const req = send(url, { method, agent: false, headers: {
      ...headers, ...(body && { "content-length": body.length }),
    }, signal: AbortSignal.timeout(timeout) }, res => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        res.destroy();
        if (method === "DELETE" && status === 404) resolve(Buffer.alloc(0));
        else fail(status === 404 ? "missing" : status === 403 || status === 401 ? "rejected" : "unavailable");
        return;
      }
      let total = 0;
      const chunks: Buffer[] = [];
      res.on("error", () => fail("unavailable"));
      res.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > limit) {
          fail("corrupt");
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("error", () => fail("unavailable"));
    req.end(body);
  });
}

async function run(config: Config, op: Operation, auth = provider(config)): Promise<Buffer> {
  const send = async (method: Method, path: string, limit: number, body?: Buffer) =>
    exchange(config, await auth(), method, path, limit, body);
  if (op.method === "delete") return send("DELETE", uploadKey(op.id), 8192);
  const ref = op.ref;
  const path = key(ref);
  if (op.method === "put") {
    await send("PUT", path, 8192, verified(ref, Buffer.from(op.data)));
  }
  // A successful PUT or an ETag alone does not establish byte-level integrity.
  return verified(ref, await send("GET", path, ref.kind === "model" ? MODEL_LIMIT : ref.size));
}

interface Job {
  marker: "botcamp-object";
  config: Config;
  op: Operation;
  state: Int32Array;
  bytes: Uint8Array;
}

// A bounded compatibility bridge for existing synchronous runner calls, cache
// misses and model startup. HTTP uploads and reads use the asynchronous path.
function sync(config: Config, op: Operation) {
  const state = new Int32Array(new SharedArrayBuffer(8));
  const bytes = new Uint8Array(new SharedArrayBuffer(op.method === "get" ? LIMIT : 0));
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { marker: "botcamp-object", config, op, state, bytes } satisfies Job,
    execArgv: [], env: {},
  });
  worker.on("error", () => { /* startup failure is bounded by the same deadline */ });
  try {
    const roleTime = "relativeUri" in config.identity ? Math.min(TASK_TIMEOUT, config.timeout) : 0;
    const timeout = (config.timeout + roleTime) * (op.method === "put" ? 2 : 1) + 1500;
    if (Atomics.wait(state, 0, 0, timeout) === "timed-out") throw new ObjectError("unavailable");
    const status = Atomics.load(state, 0);
    if (status !== 1) throw new ObjectError(reasons[-status - 1] ?? "unavailable");
    return Buffer.from(bytes.subarray(0, Atomics.load(state, 1)));
  } finally {
    void worker.terminate();
  }
}

if (workerData?.marker === "botcamp-object") {
  const { state, op, bytes, config } = workerData as Job;
  void run(config, op).then(data => {
    if (op.method === "get") { bytes.set(data); Atomics.store(state, 1, data.length); }
    Atomics.store(state, 0, 1);
  }).catch((error: unknown) => {
    const index = error instanceof ObjectError ? reasons.indexOf(error.reason) : 0;
    Atomics.store(state, 0, -1 - index);
  }).finally(() => Atomics.notify(state, 0));
}

export class S3Objects {
  readonly #config: Config;
  readonly #auth: () => Promise<Credentials>;
  readonly namespace: string;
  constructor(config: Config) {
    this.#config = config;
    this.#auth = provider(config);
    this.namespace = sha256(JSON.stringify([config.origin, config.bucket, config.prefix]));
  }
  get(ref: ObjectRef) { return run(this.#config, { method: "get", ref }, this.#auth); }
  getSync(ref: ObjectRef) { return sync(this.#config, { method: "get", ref }); }
  async put(ref: ObjectRef, data: Buffer) { await run(this.#config, { method: "put", ref, data }, this.#auth); }
  putSync(ref: ObjectRef, data: Buffer) { sync(this.#config, { method: "put", ref, data }); }
  async remove(id: string) { await run(this.#config, { method: "delete", id }, this.#auth); }
}
