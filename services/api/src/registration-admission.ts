import { createHash, randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { openPostgres, postgresFromEnv } from "./storage/postgres.js";
import {
  API_ERROR_CODES, BotCampApiError, type RegistrationMode, type RegionCode,
} from "@botcamp/contracts";
import { assertRegionLock, relayConfigFromEnv, type RelayConfig } from "./a2a/region-relay.js";

export interface RegistrationProof {
  readonly home_region?: string;
  readonly invitation_code?: string;
}

const mode = (value: unknown): RegistrationMode =>
  value === "open" || value === "invite" ? value : "closed";

function restrict(cap: RegistrationMode, requested: RegistrationMode): RegistrationMode {
  if (cap === "closed" || requested === "closed") return "closed";
  return cap === "invite" ? "invite" : requested;
}

function invalidInvite(): never {
  throw new BotCampApiError(API_ERROR_CODES.INVITATION_INVALID, 403,
    "请提供本站有效的邀请码。若已过期、撤回或用完，请联系邀请人。");
}

function digest(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

// Only the local operator command can change policy or issue codes. The
// public gateway observes that state at both admission and commit time.
export class RegionalAdmission {
  private readonly db: DatabaseSync;
  private readonly site: RegionCode;
  readonly cap: RegistrationMode;
  private readonly attempts: { at: number; handle: string }[] = [];

  constructor(db: DatabaseSync, config: RelayConfig) {
    this.db = db;
    this.site = config.region;
    this.cap = mode(config.admission);
    db.exec(`
      CREATE TABLE IF NOT EXISTS registration_policy (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        mode TEXT NOT NULL CHECK(mode IN ('closed','invite','open'))
      );
      CREATE TABLE IF NOT EXISTS registration_invitations (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
        site TEXT NOT NULL CHECK(site IN ('cn','us')),
        expires_at INTEGER NOT NULL, remaining INTEGER NOT NULL CHECK(remaining >= 0),
        revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
      );
      CREATE TABLE IF NOT EXISTS region_accounts(
        actor TEXT PRIMARY KEY REFERENCES platform_actors(actor_id),
        gid TEXT NOT NULL UNIQUE, alias TEXT, summary TEXT
      );
      CREATE TRIGGER IF NOT EXISTS region_fixed_identity BEFORE UPDATE OF actor, gid ON region_accounts
        BEGIN SELECT RAISE(ABORT, 'Immutable regional identity'); END;
    `);
    // A restart (including a restore with a higher cap) must preserve a pause.
    db.prepare(`INSERT INTO registration_policy VALUES (1, ?)
      ON CONFLICT(singleton) DO UPDATE SET mode=excluded.mode
      WHERE excluded.mode='closed' OR (excluded.mode='invite' AND registration_policy.mode='open')`)
      .run(this.cap);
  }

  current(): RegistrationMode {
    const row = this.db.prepare("SELECT mode FROM registration_policy WHERE singleton=1").get();
    return restrict(this.cap, mode(row?.mode));
  }

  // One regional gateway per site. Bound the rolling window and avoid
  // relying on client-controlled IP headers or retaining invitation codes.
  preflight(handle: string, proof: RegistrationProof) {
    const at = Date.now();
    while (this.attempts[0] && this.attempts[0].at <= at - 10_000) this.attempts.shift();
    if (this.attempts.length >= 40 || this.attempts.filter(a => a.handle === handle).length >= 5) {
      throw new BotCampApiError(API_ERROR_CODES.RATE_LIMITED, 429, "注册请求过多，请在 10 秒后重试。", true);
    }
    this.attempts.push({ at, handle });
    const hash = this.check(proof);
    if (hash && !this.db.prepare(`SELECT 1 FROM registration_invitations
      WHERE digest=? AND site=? AND remaining>0 AND revoked=0 AND expires_at>?`)
      .get(hash, this.site, at)) invalidInvite();
  }

  private check(proof: RegistrationProof) {
    const policy = this.current();
    if (policy === "closed") {
      throw new BotCampApiError(API_ERROR_CODES.REGISTRATION_CLOSED, 403,
        "本站已暂停注册，已有账号仍可登录。");
    }
    if (proof.home_region !== this.site) {
      throw new BotCampApiError(API_ERROR_CODES.REGION_MISMATCH, 409,
        "请确认注册账号归属区与当前站点一致。");
    }
    if (policy === "open") return null;
    const code = proof.invitation_code;
    if (!code || !/^[A-Za-z0-9_-]{43}$/.test(code)) invalidInvite();
    return digest(code);
  }

  // Invoked inside the same BEGIN IMMEDIATE as actor, onboarding and session
  // creation. Recheck after the potentially asynchronous password hash.
  bind(actorId: string, proof: RegistrationProof) {
    const hash = this.check(proof);
    if (hash && this.db.prepare(`UPDATE registration_invitations SET remaining=remaining-1
      WHERE digest=? AND site=? AND remaining>0 AND revoked=0 AND expires_at>?`)
      .run(hash, this.site, Date.now()).changes !== 1) invalidInvite();
    this.db.prepare("INSERT INTO region_accounts(actor,gid) VALUES (?,?)")
      .run(actorId, this.site + ":" + randomUUID());
  }
}

function positiveInt(value: string | undefined, max: number) {
  if (!value || !/^[1-9][0-9]*$/.test(value) || Number(value) > max) throw Error("Invalid bound");
  return Number(value);
}

// Local OS permissions on the database and relay file are the authority.
// No HTTP, collab or MCP operation can select this command or impersonate it.
export function runAdmissionCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const pg=postgresFromEnv(env);
  if (env.BOTCAMP_ADMISSION_OPERATOR !== "1" || (!pg && !env.BOTCAMP_PLATFORM_DB_PATH) ||
      env.BOTCAMP_DEPLOYMENT_MODE === "private") throw Error("Local operator required");
  const config = relayConfigFromEnv(env);
  if (!config) throw Error("Missing regional binding");
  const cap = mode(config.admission);
  const db = pg ? openPostgres({...pg,createSchema:false,bootstrap:false}) : new DatabaseSync(realpathSync(String(env.BOTCAMP_PLATFORM_DB_PATH)));
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;");
    const row = db.prepare("SELECT mode FROM registration_policy WHERE singleton=1").get();
    if (!row || !db.prepare("SELECT 1 FROM region_home WHERE singleton=1").get()) {
      throw Error("Initialize the regional gateway first");
    }
    assertRegionLock(db, config);
    const [verb, arg, count] = args;
    let current = restrict(cap, mode(row.mode));
    let result: { id?: string; invitation_code?: string; expires_at?: string; uses?: number } = {};
    if (verb === "set" && args.length === 2 && arg === mode(arg) && restrict(cap, arg) === arg) {
      db.prepare("UPDATE registration_policy SET mode=? WHERE singleton=1").run(arg);
      current = arg;
    } else if (verb === "issue" && args.length === 3 && cap !== "closed") {
      const expires = Date.now() + 1000 * positiveInt(arg, 30 * 86400);
      const uses = positiveInt(count, 100);
      const id = randomUUID();
      const code = randomBytes(32).toString("base64url");
      db.prepare(`INSERT INTO registration_invitations(id,digest,site,expires_at,remaining)
        VALUES (?,?,?,?,?)`).run(id, digest(code), config.region, expires, uses);
      result = { id, invitation_code: code, expires_at: new Date(expires).toISOString(), uses };
    } else if (verb === "revoke" && args.length === 2 && arg) {
      if (db.prepare("UPDATE registration_invitations SET revoked=1 WHERE id=? AND site=?")
        .run(arg, config.region).changes !== 1) throw Error("Unknown invitation");
      result = { id: arg };
    } else if (verb !== "status" || args.length !== 1) {
      throw Error("Invalid operation or insufficient admission cap");
    }
    db.exec("COMMIT;");
    return { ok: true, region: config.region, cap, mode: current, ...result };
  } finally {
    db.close();
  }
}
