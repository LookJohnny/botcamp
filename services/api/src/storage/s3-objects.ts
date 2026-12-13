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

interface Config {
  origin: string; region: string; bucket: string; prefix: string;
  access: string; secret: string; timeout: number;
}

export function objectStore(env: NodeJS.ProcessEnv = process.env): S3Objects | undefined {
  const mode = env["BOTCAMP_OBJECT_STORE"] ?? "local";
  if (mode === "local") return;
  const bad = () => new ObjectError("configuration");
  if (mode !== "s3") throw bad();
  const access = env["BOTCAMP_S3_ACCESS_KEY_ID"] ?? "";
  const secret = env["BOTCAMP_S3_SECRET_ACCESS_KEY"] ?? "";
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
      !/^[A-Za-z0-9_.-]{1,128}$/.test(access) || !/^[!-~]{1,512}$/.test(secret) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(region) || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      bucket.includes("..") || !/^[a-zA-Z0-9_-]{1,128}$/.test(prefix) ||
      !Number.isInteger(timeout) || timeout < 100 || timeout > 30_000) throw bad();
  return new S3Objects({ origin: endpoint.origin, bucket, prefix, region, access, secret, timeout });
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

function exchange(c: Config, method: "GET" | "PUT" | "DELETE", path: string, limit: number, body?: Buffer): Promise<Buffer> {
  const url = new URL("/" + c.bucket + "/" + c.prefix + "/" + path, c.origin);
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const digest = sha256(body ?? "");
  const headers = { host: url.host, "x-amz-content-sha256": digest, "x-amz-date": date };
  const names = Object.keys(headers).join(";");
  const canonical = Object.entries(headers).map(([k, v]) => k + ":" + v + "\n").join("");
  const requestHash = sha256([method, url.pathname, "", canonical, names, digest].join("\n"));
  const scope = day + "/" + c.region + "/s3/aws4_request";
  const signingKey = mac(mac(mac(mac("AWS4" + c.secret, day), c.region), "s3"), "aws4_request");
  const signature = mac(signingKey, ["AWS4-HMAC-SHA256", date, scope, requestHash].join("\n")).toString("hex");
  const authorization = "AWS4-HMAC-SHA256 Credential=" + c.access + "/" + scope +
    ", SignedHeaders=" + names + ", Signature=" + signature;
  return new Promise((resolve, reject) => {
    // A single deadline covers DNS, connect and body. Never surface an upstream
    // response body, request headers, bucket path or URL to the caller.
    const send = url.protocol === "https:" ? https : http;
    const fail = (reason: Reason) => reject(new ObjectError(reason));
    const req = send(url, { method, agent: false, headers: {
      ...headers, authorization, ...(body && { "content-length": body.length }),
    }, signal: AbortSignal.timeout(c.timeout) }, res => {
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

async function run(config: Config, op: Operation): Promise<Buffer> {
  if (op.method === "delete") return exchange(config, "DELETE", uploadKey(op.id), 8192);
  const ref = op.ref;
  const path = key(ref);
  if (op.method === "put") {
    await exchange(config, "PUT", path, 8192, verified(ref, Buffer.from(op.data)));
  }
  // A successful PUT or an ETag alone does not establish byte-level integrity.
  return verified(ref, await exchange(config, "GET", path, ref.kind === "model" ? MODEL_LIMIT : ref.size));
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
    const timeout = config.timeout * (op.method === "put" ? 2 : 1) + 1500;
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
  readonly namespace: string;
  constructor(config: Config) {
    this.#config = config;
    this.namespace = sha256(JSON.stringify([config.origin, config.bucket, config.prefix]));
  }
  get(ref: ObjectRef) { return run(this.#config, { method: "get", ref }); }
  getSync(ref: ObjectRef) { return sync(this.#config, { method: "get", ref }); }
  async put(ref: ObjectRef, data: Buffer) { await run(this.#config, { method: "put", ref, data }); }
  putSync(ref: ObjectRef, data: Buffer) { sync(this.#config, { method: "put", ref, data }); }
  async remove(id: string) { await run(this.#config, { method: "delete", id }); }
}
