import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  computeSemanticEmbedding256, cosineSimilarity256, deserializeFloat32Embedding,
  extractFts5Tokens, serializeFloat32Embedding,
} from "@botcamp/content";
import type { BotRankRole } from "@botcamp/contracts";
import { isPostgres } from "../storage/postgres.js";
import { analyzeRankImport, ensurePgCatalog, PgCandidateIndex, pgVectorValue, type PgEntry, type Posting } from "../storage/pg-vector.js";

export interface BotRankIndexDocument {
  id: string;
  scope: string;
  ownerId: string;
  domain: string;
  role: BotRankRole;
  /** Only index text whose disclosure is authorized in this scope. */
  text: string;
  expiresAt: number;
  vector?: readonly number[] | Float32Array;
  /** Distinct embedding providers or versions must use different names. */
  model?: string;
}

export interface BotRankHit { id: string; score: number }
type Entry = { revision: number; from: number; until: number; hits: BotRankHit[] };

const digest = (text: string) => createHash("sha256").update(text).digest();
const reciprocal = { supply: "demand", demand: "supply", buddy: "buddy" } as const;

// Bilingual expansion supplements the existing offline embedding. These are
// positive recall hints only; no concept, including a negated one, is evidence.
const concepts: [RegExp, string][] = [
  [/真空杯|保温(?:壶|瓶|杯)|\b(?:thermos|(?:insulated|vacuum) (?:flasks?|tumblers?|bottles?|cups?))\b/, "保温杯"],
  [/定制包装|包装定制|\b(?:custom(?:ized|ised)? packag(?:e|ing)|private label)\b/, "定制包装"],
  [/网球|\btennis\b/, "网球"], [/台球|桌球|\b(?:billiards?|snooker)\b/, "台球"],
  [/羽毛球|\bbadminton\b/, "羽毛球"], [/杭州|\bhangzhou\b/, "杭州"],
  [/上海|\bshanghai\b/, "上海"], [/北美|\bnorth america\b/, "北美"],
  [/天使轮|\bangel (?:round|investment|investors?)\b/, "天使轮"],
  [/(?:ai|人工智能)\s*基础设施|\bai infra(?:structure)?\b/, "人工智能基础设施"],
  [/视频生成|生成视频|\b(?:video generation|text.to.video)\b/, "视频生成"],
  [/数据分析|\bdata analy(?:sis|tics)\b/, "数据分析"],
  [/代码(?:审查|评审)|\bcode review\b/, "代码审查"],
  [/翻译|\btranslat(?:e|or|ion)\b/, "翻译"],
  [/键值缓存|kv\s*[-_ ]?cache/, "键值缓存"],
  [/后端开发|后端工程|\bback.?(?:end) (?:developers?|engineers?)\b/, "后端开发"],
];

function validate(doc: BotRankIndexDocument) {
  const keys = [doc.scope, doc.id, doc.ownerId, doc.domain, doc.model ?? "default"];
  if (keys.some(key => typeof key !== "string" || !key.trim() || key.length > 512 || key.includes("\0"))
    || !Object.hasOwn(reciprocal, doc.role) || typeof doc.text !== "string" || doc.text.length > 16384
    || !Number.isSafeInteger(doc.expiresAt)) throw new TypeError("Invalid retrieval document");
  if (doc.vector !== undefined && (!(Array.isArray(doc.vector) || doc.vector instanceof Float32Array) ||
    !doc.vector.length || doc.vector.length > 4096 || doc.vector.some(v => !Number.isFinite(v)))) {
    throw new TypeError("Expected a finite embedding with 1 to 4096 coordinates");
  }
}

function signature(doc: BotRankIndexDocument) {
  return digest(JSON.stringify([doc.id, doc.scope, doc.ownerId, doc.domain, doc.role, doc.expiresAt,
    doc.model, doc.text, doc.vector])).toString("hex");
}

function encode(doc: BotRankIndexDocument) {
  const normalized = doc.text.normalize("NFKC").toLowerCase();
  const tags = concepts.filter(([pattern]) => pattern.test(normalized)).map(([, value]) => value);
  const words = new Set(extractFts5Tokens(normalized));
  const vector = doc.vector ? Float32Array.from(doc.vector) :
    computeSemanticEmbedding256(normalized + " " + tags.join(" "));
  if (!vector.length || vector.length > 4096 || vector.some(v => !Number.isFinite(v))) {
    throw new TypeError("Expected a finite embedding with 1 to 4096 coordinates");
  }
  const model = JSON.stringify([doc.vector ? "external:" + (doc.model ?? "default") : "offline-v1", vector.length]);
  // Coarse vector recall via signed high-magnitude dimensions. Rerank the
  // union by actual cosine. Never compare two different embedding spaces.
  const axes: number[] = [];
  for (let i = 0; i < vector.length; i++) {
    if (vector[i]) axes.push(i);
  }
  const magnitude = (i: number) => Math.abs(vector[i] ?? 0);
  const keys: [string, number][] = [
    ...tags.map((t): [string, number] => ["concept:" + t, 3]),
    ...[...words].slice(0, 32).map((t): [string, number] => ["word:" + t, 1]),
    ...axes.sort((a,b) => magnitude(b) - magnitude(a)).slice(0, 6)
      .map((i): [string, number] => [model + ":" + i + ":" + Math.sign(vector[i] ?? 0), 0.45]),
  ];
  return { model, vector, keys };
}

function prefix(doc: BotRankIndexDocument, role: BotRankRole) {
  return createHash("sha256").update(JSON.stringify([doc.scope, doc.domain, role]));
}

function pgEncode(doc: BotRankIndexDocument, role: BotRankRole) {
  const {model, vector, keys} = encode(doc);
  const base = prefix(doc, role);
  const terms: Posting[] = keys.map(([key, strength]) =>
    [base.copy().update(key).digest().subarray(0,16).toString("hex"), strength]);
  return {model, vector, terms};
}

function strongest(hits: BotRankHit[], limit: number) {
  hits.sort((a,b) => b.score-a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return hits.slice(0,limit);
}

/** Candidate generation only. Always re-check authorization, actor blocks and
 * hard constraints against current records after hydration and before exposure. */
export class BotRankIndex {
  private readonly db: DatabaseSync;
  private readonly cache = new Map<string, Entry>();
  private readonly sql;
  private readonly pg?: PgCandidateIndex;

  constructor(db: DatabaseSync) {
    this.db = db;
    const ddl = `
      CREATE TABLE IF NOT EXISTS botrank_catalog (
        seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL,
        domain TEXT NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, model TEXT NOT NULL, embedding BLOB NOT NULL,
        UNIQUE(scope,id)
      );
      CREATE INDEX IF NOT EXISTS botrank_stream ON botrank_catalog(scope,domain,role,seq DESC);
      CREATE INDEX IF NOT EXISTS botrank_expiry ON botrank_catalog(scope,expires);
      CREATE TABLE IF NOT EXISTS botrank_postings (
        term BLOB NOT NULL, doc INTEGER NOT NULL REFERENCES botrank_catalog(seq) ON DELETE CASCADE,
        PRIMARY KEY(term,doc)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS botrank_postings_doc ON botrank_postings(doc);
      CREATE TABLE IF NOT EXISTS botrank_generation(scope TEXT PRIMARY KEY, revision INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS botrank_add AFTER INSERT ON botrank_catalog BEGIN
        INSERT INTO botrank_generation VALUES(NEW.scope,1)
          ON CONFLICT(scope) DO UPDATE SET revision=revision+1;
      END;
      CREATE TRIGGER IF NOT EXISTS botrank_remove AFTER DELETE ON botrank_catalog BEGIN
        UPDATE botrank_generation SET revision=revision+1 WHERE scope=OLD.scope;
      END;
    `;
    if (isPostgres(db)) {
      ensurePgCatalog(db,ddl);
      this.pg = new PgCandidateIndex(db);
    } else db.exec(ddl);
    const filters = "c.scope=? AND c.domain=? AND c.role=? AND c.owner<>? AND c.id<>? AND c.expires>?";
    this.sql = {
      find: db.prepare("SELECT fingerprint FROM botrank_catalog WHERE scope=? AND id=?"),
      insert: db.prepare(`INSERT INTO botrank_catalog(scope,id,owner,domain,role,expires,fingerprint,model,embedding)
        VALUES(?,?,?,?,?,?,?,?,?)`),
      term: db.prepare("INSERT INTO botrank_postings(term,doc) VALUES(?,?)"),
      del: db.prepare("DELETE FROM botrank_catalog WHERE scope=? AND id=?"),
      clear: db.prepare("DELETE FROM botrank_catalog WHERE scope=?"),
      prune: db.prepare("DELETE FROM botrank_catalog WHERE scope=? AND expires<=?"),
      revision: db.prepare("SELECT revision FROM botrank_generation WHERE scope=?"),
      // Even a digest collision cannot cross a scope, role or domain.
      postings: db.prepare(`SELECT p.doc,c.expires FROM botrank_postings p
        CROSS JOIN botrank_catalog c ON c.seq=p.doc WHERE p.term=? AND ${filters}
        ORDER BY p.doc DESC LIMIT ?`),
      recent: db.prepare(`SELECT c.seq AS doc,c.expires FROM botrank_catalog c INDEXED BY botrank_stream
        WHERE ${filters} ORDER BY c.seq DESC LIMIT ?`),
      hydrate: db.prepare(`SELECT c.seq,c.id,c.model,c.embedding FROM json_each(?) ids
        CROSS JOIN botrank_catalog c ON c.seq=ids.value WHERE ${filters}`),
    };
  }

  put(doc: BotRankIndexDocument) { this.putMany([doc]); }

  putMany(documents: Iterable<BotRankIndexDocument>) {
    this.db.exec("SAVEPOINT botrank_index_write");
    try {
      const batch = new Map<string,PgEntry>();
      for (const doc of documents) {
        validate(doc);
        const hash = signature(doc);
        if (this.pg) {
          const {model,vector,terms} = pgEncode(doc,doc.role);
          const key = doc.scope+"\0"+doc.id;
          batch.delete(key);
          batch.set(key,{id:doc.id,owner:doc.ownerId,scope:doc.scope,role:doc.role,domain:doc.domain,
            expires:doc.expiresAt,fingerprint:hash,model,embedding:Buffer.from(serializeFloat32Embedding(vector)).toString("base64"),
            value:this.pg.native ? pgVectorValue(vector) : null,terms:terms.map(t=>t[0])});
          if(batch.size>=128){
            this.pg.write([...batch.values()]);
            batch.clear();
          }
          continue;
        }
        const prior = this.sql.find.get(doc.scope, doc.id);
        if (prior?.fingerprint === hash) continue;
        const {model, vector, keys} = encode(doc);
        if (prior) this.remove(doc.scope, doc.id);
        const row = this.sql.insert.run(doc.scope, doc.id, doc.ownerId, doc.domain, doc.role,
          doc.expiresAt, hash, model, serializeFloat32Embedding(vector));
        const base = prefix(doc, doc.role);
        for (const [key] of keys) {
          this.sql.term.run(base.copy().update(key).digest().subarray(0, 16), row.lastInsertRowid);
        }
      }
      if (this.pg && batch.size) this.pg.write([...batch.values()]);
      this.db.exec("RELEASE botrank_index_write");
    } catch (e) {
      this.db.exec("ROLLBACK TO botrank_index_write; RELEASE botrank_index_write");
      throw e;
    }
  }

  async putBatches(docs: Iterable<BotRankIndexDocument>, batchSize = 100, signal?: AbortSignal) {
    if (this.db.isTransaction || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000)
      throw new TypeError("Background indexing requires independent, bounded batches");
    const queue: BotRankIndexDocument[] = [];
    let indexed=0;
    const flush = () => {
      signal?.throwIfAborted();
      if (this.db.isTransaction) throw new TypeError("Cannot join another writer's transaction");
      this.putMany(queue);
      indexed+=queue.length;
      queue.length = 0;
    };
    for (const doc of docs) {
      signal?.throwIfAborted();
      queue.push(doc);
      if (queue.length === batchSize) {
        flush();
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
    if (queue.length) flush();
    if (this.pg && indexed>=512) analyzeRankImport(this.db);
  }

  remove(scope: string, id: string) { this.sql.del.run(scope, id); }
  clear(scope: string) { this.sql.clear.run(scope); }
  prune(scope: string, now = Date.now()) { return Number(this.sql.prune.run(scope, now).changes); }

  search(doc: BotRankIndexDocument, limit = 100, now = Date.now()): BotRankHit[] {
    validate(doc);
    if (!Number.isSafeInteger(now) || !Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new TypeError("Invalid retrieval time or candidate budget");
    if (doc.expiresAt <= now) return [];
    if (this.pg) {
      const role = reciprocal[doc.role];
      const query = {...pgEncode(doc,role),scope:doc.scope,domain:doc.domain,
        ownerId:doc.ownerId,id:doc.id,role,now,limit};
      // One statement snapshot for all channels. Never cache across PG sessions.
      if (this.db.isTransaction) return strongest(this.pg.search(query),limit);
      this.db.exec("SAVEPOINT botrank_index_read");
      try {
        const hits=strongest(this.pg.search(query),limit);
        this.db.exec("RELEASE botrank_index_read");
        return hits;
      } catch(err) {
        this.db.exec("ROLLBACK TO botrank_index_read; RELEASE botrank_index_read");
        throw err;
      }
    }
    // Outside a transaction only cache committed results. A separate connection
    // changing this scope updates revision atomically with its writes.
    const alreadyOpen = this.db.isTransaction;
    const cacheKey = signature(doc) + ":" + limit;
    if (!alreadyOpen) this.db.exec("SAVEPOINT botrank_index_read");
    try {
      const revision = Number(this.sql.revision.get(doc.scope)?.revision ?? 0);
      const cached = !alreadyOpen && this.cache.get(cacheKey);
      if (cached && cached.revision === revision && cached.from <= now && cached.until > now) {
        return cached.hits.map(hit => ({...hit}));
      }
      const result = this.retrieve(doc, limit, now);
      if (!alreadyOpen) {
        if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value ?? "");
        this.cache.set(cacheKey, {revision, from: now, until: result.until, hits: result.hits});
      }
      return result.hits.map(hit => ({...hit}));
    } finally {
      if (!alreadyOpen) this.db.exec("RELEASE botrank_index_read");
    }
  }

  private retrieve(doc: BotRankIndexDocument, limit: number, now: number) {
    const role = reciprocal[doc.role];
    const filter = [doc.scope, doc.domain, role, doc.ownerId, doc.id, now] as const;
    const shortlist = Math.min(2048, Math.max(128, limit * 3));
    const weights = new Map<number,number>();
    let until = Math.min(doc.expiresAt, now + 30000);
    const recent = this.sql.recent.all(...filter, shortlist);
    if (!recent.length) return { hits: [], until };
    const {model, vector, keys} = encode(doc);
    const base = prefix(doc, role);
    let maxWeight = 0;
    for (const [key, strength] of keys) {
      const term = base.copy().update(key).digest().subarray(0, 16);
      const docs = this.sql.postings.all(term, ...filter, shortlist);
      if (!docs.length) continue;
      // A truncated list means high frequency and its missing older members
      // are NOT negative evidence. Let rare complete lists dominate that bias.
      const weight = strength * (docs.length === shortlist ? 0.01 :
        1 + Math.log((shortlist + 1) / (docs.length + 1)));
      maxWeight += weight;
      for (const candidate of docs) {
        const seq = Number(candidate.doc);
        weights.set(seq, (weights.get(seq) ?? 0) + weight);
        until = Math.min(until, Number(candidate.expires));
      }
    }
    // Include unseen vocabulary for cold starts and small, custom communities.
    for (const candidate of recent) {
      const seq = Number(candidate.doc);
      if (!weights.has(seq)) weights.set(seq, 0);
      until = Math.min(until, Number(candidate.expires));
    }
    const pool = [...weights.keys()].sort((a,b) => (weights.get(b) ?? 0) - (weights.get(a) ?? 0) || b-a)
      .slice(0, shortlist);
    const rows = this.sql.hydrate.all(JSON.stringify(pool), ...filter);
    const hits = rows.map(row => {
      const lexical = (weights.get(Number(row.seq)) ?? 0) / (maxWeight || 1);
      const cosine = row.model === model ? Math.max(0,
        cosineSimilarity256(vector, deserializeFloat32Embedding(row.embedding as Uint8Array))) : 0;
      return {id:String(row.id), score: lexical * 0.55 + cosine * 0.45};
    });
    return {hits:strongest(hits,limit), until};
  }
}
