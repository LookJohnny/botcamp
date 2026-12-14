import {
  createCipheriv, createDecipheriv, createECDH, createPrivateKey, hkdfSync,
  randomBytes, sign, type KeyObject,
} from "node:crypto";

// Endpoints are bearer capabilities. Accept only known browser brokers and never
// forward redirects. The UI never supplies a callback origin or the VAPID subject.
const brokerPaths = new Map([
  ["web.push.apple.com", /^\/[\w-]+$/u],
  ["fcm.googleapis.com", /^\/(?:fcm\/send|wp)\/[\w:-]+$/u],
  ["updates.push.services.mozilla.com", /^\/wpush\/v[12]\/[\w=-]+$/u],
]);

export function browserEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return value === "https://" + url.hostname + url.pathname &&
      brokerPaths.get(url.hostname)?.test(url.pathname) === true;
  } catch {
    return false;
  }
}

const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");

/** RFC 8292. A zero-byte Web Push wake-up has no content coding or payload keys.
 * There is deliberately no supported path to push a title, message or account ID.
 */
export class MobileVapid {
  readonly publicKey: string;
  private readonly signingKey: KeyObject;
  private readonly encryptionKey: Buffer;
  private readonly subject: string;

  static configured(): MobileVapid | null {
    const key = process.env["BOTCAMP_WEB_PUSH_PRIVATE_KEY"];
    const subject = process.env["BOTCAMP_WEB_PUSH_SUBJECT"];
    if (!key || !subject || !/^mailto:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(subject) ||
        subject.length > 256 || !/^[\w-]{43}$/u.test(key)) return null;
    try {
      return new MobileVapid(key, subject);
    } catch {
      return null;
    }
  }

  private constructor(raw: string, subject: string) {
    const key = Buffer.from(raw, "base64url");
    const ec = createECDH("prime256v1");
    ec.setPrivateKey(key);
    const publicBytes = ec.getPublicKey();
    this.subject = subject;
    this.publicKey = publicBytes.toString("base64url");
    this.signingKey = createPrivateKey({ format: "jwk", key: {
      kty: "EC", crv: "P-256", d: raw,
      x: publicBytes.subarray(1, 33).toString("base64url"),
      y: publicBytes.subarray(33).toString("base64url"),
    }});
    this.encryptionKey = Buffer.from(hkdfSync("sha256", key, "", "botcamp-web-push-endpoint-v1", 32));
  }

  seal(endpoint: string, binding: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.encryptionKey, nonce);
    cipher.setAAD(Buffer.from(binding));
    const data = Buffer.concat([cipher.update(endpoint), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64url");
  }

  open(sealed: string, binding: string): string | null {
    try {
      const bytes = Buffer.from(sealed, "base64url");
      const cipher = createDecipheriv("aes-256-gcm", this.encryptionKey, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      cipher.setAAD(Buffer.from(binding));
      const endpoint = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
      return browserEndpoint(endpoint) ? endpoint : null;
    } catch {
      return null;
    }
  }

  async send(endpoint: string, signal: AbortSignal) {
    if (!browserEndpoint(endpoint)) throw new Error("Invalid push service");
    const input = encode({typ: "JWT", alg: "ES256"}) + "." + encode({
      aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: this.subject,
    });
    const signature = sign("sha256", Buffer.from(input), {
      key: this.signingKey, dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", credentials: "omit", signal,
      headers: {
        TTL: "60", Topic: "botcamp-project", Urgency: "normal",
        Authorization: "vapid t=" + input + "." + signature + ", k=" + this.publicKey,
      },
    });
    await response.body?.cancel().catch(() => {});
    return response.status;
  }
}
