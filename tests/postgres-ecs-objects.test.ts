import { createHmac, hash } from "node:crypto";
import { once } from "node:events";
import type * as Http from "node:http";
import type { ClientRequest, IncomingMessage, RequestOptions, Server } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { objectStore } from "../services/api/src/storage/s3-objects.js";

// Both transports terminate on the same loopback fixture. No test option can
// replace the real task role host or the regional S3 endpoint in production.
type Request = (url: URL, options: RequestOptions, cb: (res: IncomingMessage) => void) => ClientRequest;
const { role, files } = vi.hoisted(() => ({ role: vi.fn<Request>(), files: vi.fn<Request>() }));
vi.mock("node:http", () => ({ request: role }));
vi.mock("node:https", () => ({ request: files }));

const path = "/v2/credentials/example-task";
const env = {
  BOTCAMP_OBJECT_STORE: "s3", BOTCAMP_S3_CREDENTIALS: "ecs", BOTCAMP_S3_BUCKET: "private-files",
  BOTCAMP_S3_ENDPOINT: "https://s3.cn-northwest-1.amazonaws.com.cn", BOTCAMP_S3_REGION: "cn-northwest-1",
  BOTCAMP_S3_PREFIX: "attachments/cn", AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: path,
};
const bytes = Buffer.from("订单附件");
const ref = { kind: "upload" as const, id: "example", sha256: hash("sha256", bytes), size: bytes.length };
function store(settings: NodeJS.ProcessEnv = env) {
  const instance = objectStore(settings);
  if (!instance) throw new Error("Missing object store");
  return instance;
}

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server?.closeAllConnections();
  server = undefined;
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function task(version: number) {
  return {
    AccessKeyId: "EXAMPLE" + version, SecretAccessKey: "synthetic-key-" + version,
    Token: "token+/=" + version, Expiration: new Date(Date.now() + 3600_000).toISOString(),
  };
}

// Rebuild the canonical request from the bytes received at the server. A token
// sent but omitted from the signature must fail just like an old session.
function authorized(req: IncomingMessage, body: Buffer, account: ReturnType<typeof task>, region: string) {
  const date = String(req.headers["x-amz-date"]);
  const checksum = hash("sha256", body);
  const names = ["host", "x-amz-content-sha256", "x-amz-date", "x-amz-security-token"];
  const headers = names.map(key => key + ":" + req.headers[key] + "\n").join("");
  const request = [req.method, req.url, "", headers, names.join(";"), checksum].join("\n");
  const scope = [date.slice(0, 8), region, "s3", "aws4_request"];
  const input = ["AWS4-HMAC-SHA256", date, scope.join("/"), hash("sha256", request)].join("\n");
  let key = Buffer.from("AWS4" + account.SecretAccessKey);
  for (const field of scope) key = createHmac("sha256", key).update(field).digest();
  const expected = "AWS4-HMAC-SHA256 Credential=" + account.AccessKeyId + "/" + scope.join("/") +
    ", SignedHeaders=" + names.join(";") + ", Signature=" + createHmac("sha256", key).update(input).digest("hex");
  return req.headers.authorization === expected && req.headers["x-amz-security-token"] === account.Token &&
    req.headers["x-amz-content-sha256"] === checksum;
}

async function loopback(region = "cn-northwest-1") {
  const http = await vi.importActual<typeof Http>("node:http");
  const fixture = { identity: task(1), status: 200, calls: [] as string[] };
  server = http.createServer(async (req, res) => {
    if (req.url === path) {
      if (fixture.status === 408) return;
      res.writeHead(fixture.status).end(JSON.stringify(fixture.identity));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (!authorized(req, body, fixture.identity, region)) return res.writeHead(403).end();
    fixture.calls.push(req.method + " " + req.url);
    res.end(req.method === "GET" ? bytes : undefined);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing loopback port");
  const route: Request = (url, options, cb) =>
    http.request("http://127.0.0.1:" + addr.port + url.pathname, options, cb);
  role.mockImplementation(route);
  files.mockImplementation(route);
  return fixture;
}

it("scopes signed upload, verification and removal to one regional namespace and refreshes without a restart", async () => {
  const fixture = await loopback();
  const objects = store();
  await objects.put(ref, bytes);
  await objects.get(ref);
  expect(role).toHaveBeenCalledTimes(1);
  expect(role.mock.calls[0]?.[0].href).toBe("http://169.254.170.2" + path);
  expect(role.mock.calls[0]?.[1]).toMatchObject({ method: "GET", headers: {} });
  expect(files.mock.calls.every(([url]) => url.origin === env.BOTCAMP_S3_ENDPOINT)).toBe(true);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(fixture.identity.Expiration) - 120_000);
  fixture.identity = task(2);
  await Promise.all([objects.get(ref), objects.get(ref), objects.get(ref)]);
  await objects.remove(ref.id);
  expect(role).toHaveBeenCalledTimes(2);
  expect(fixture.calls).toEqual(["PUT", "GET", "GET", "GET", "GET", "GET", "DELETE"]
    .map(method => method + " /private-files/attachments/cn/uploads/example.blob"));
  expect(JSON.stringify(objects)).toBe(JSON.stringify({ namespace: objects.namespace }));
});

it("keeps US and China keys separate and supports explicit session tokens without role discovery", async () => {
  const fixture = await loopback("us-east-1");
  const settings = { ...env, BOTCAMP_S3_PREFIX: "attachments/us", BOTCAMP_S3_REGION: "us-east-1",
    BOTCAMP_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com" };
  const objects = store(settings);
  expect(objects.namespace).not.toBe(store({ ...settings, BOTCAMP_S3_PREFIX: "attachments/cn" }).namespace);
  await objects.get(ref);
  const explicit = store({ ...settings, BOTCAMP_S3_CREDENTIALS: "static",
    BOTCAMP_S3_ACCESS_KEY_ID: fixture.identity.AccessKeyId, BOTCAMP_S3_SECRET_ACCESS_KEY: fixture.identity.SecretAccessKey,
    BOTCAMP_S3_SESSION_TOKEN: fixture.identity.Token });
  const model = { kind: "model" as const, sha256: ref.sha256 };
  expect(await explicit.get(model)).toEqual(bytes);
  expect(fixture.calls[1]).toBe("GET /private-files/attachments/us/models/" + ref.sha256 + ".json");
  expect(role).toHaveBeenCalledTimes(1);
});

it("does not reuse expired credentials, leak role errors, or interpret role absence as object absence", async () => {
  const fixture = await loopback();
  const objects = store({ ...env, BOTCAMP_S3_TIMEOUT_MS: "300" });
  await objects.get(ref);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(fixture.identity.Expiration) + 1);
  const unavailable = async () => {
    await expect(objects.get(ref)).rejects.toMatchObject({ reason: "unavailable", message: "Object storage unavailable" });
    expect(files).toHaveBeenCalledTimes(1);
  };
  await unavailable();
  fixture.identity = task(2);
  for (const status of [307, 404, 408]) {
    fixture.status = status;
    await unavailable();
  }
  fixture.status = 200;
  for (const invalid of [{ Token: "" }, { Token: "a".repeat(40_000) }, { Expiration: "invalid" }, { AccessKeyId: "" }]) {
    fixture.identity = { ...task(2), ...invalid };
    await unavailable();
  }
  fixture.identity = task(3);
  expect(await objects.get(ref)).toEqual(bytes);
});

it("rejects mixed identities, unsafe paths and endpoint substitution before any request", () => {
  for (const prefix of ["", ".", "x/..", "/us", "x//us", "x/", "x%2fus", "x/y/z", "x\\y", "a".repeat(129)]) {
    expect(() => store({ ...env, BOTCAMP_S3_PREFIX: prefix })).toThrow("configuration");
  }
  for (const relative of ["", "/v1/credentials", path + "/..", path + "?q", "//example.invalid", path + "%2f"]) {
    expect(() => store({ ...env, AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: relative })).toThrow("configuration");
  }
  for (const override of [{ BOTCAMP_S3_ACCESS_KEY_ID: "explicit" }, { BOTCAMP_S3_CREDENTIALS: "default" },
    { AWS_CONTAINER_CREDENTIALS_FULL_URI: "https://example.invalid" },
    { BOTCAMP_S3_ENDPOINT: "https://s3.us-east-1.amazonaws.com" }, { BOTCAMP_S3_ENDPOINT: "http://127.0.0.1" }]) {
    expect(() => store({ ...env, ...override })).toThrow("configuration");
  }
  expect(objectStore({ ...env, BOTCAMP_OBJECT_STORE: "local" })).toBeUndefined();
  expect(role).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
});
