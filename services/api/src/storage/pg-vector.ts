import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { cosineSimilarity256, deserializeFloat32Embedding } from "@botcamp/content";
import { isPostgres, pgNative } from "./postgres.js";

export type Posting = readonly [term: string, strength: number];
export type PgSearch = {
  scope: string; domain: string; role: string; ownerId: string; id: string;
  now: number; terms: Posting[]; vector: Float32Array; model: string; limit: number;
};
export type PgEntry = {
  scope: string; domain: string; role: string; owner: string; id: string;
  expires: number; fingerprint: string; model: string; embedding: string;
  terms: string[]; value: string | null;
};

// New bulk imports can be queried before autovacuum collects statistics.
// Restrict ANALYZE to known relations in the selected application schema.
export function analyzeRankImport(db: DatabaseSync) {
  const names=["botrank_postings","botrank_catalog","botrank_vectors","platform_actors","br_intents"];
  const present=new Set(pgNative(db,`SELECT relname FROM pg_class
    WHERE relnamespace=current_schema()::regnamespace AND relkind='r'`).rows.map(r=>r.relname));
  const tables=names.filter(name=>present.has(name));
  if(tables.length)pgNative(db,"ANALYZE "+tables.join(", "));
}

function catalogReady(db: DatabaseSync) {
  // Do not rewrite triggers, serialize healthy replicas or scan any documents
  // merely because another connection opened the same application schema.
  return pgNative(db,`SELECT 1 WHERE (
    SELECT count(*) FROM pg_class WHERE relnamespace=current_schema()::regnamespace
      AND relname IN ('botrank_catalog','botrank_postings','botrank_generation',
        'botrank_stream','botrank_expiry','botrank_postings_doc')
    )=6 AND (
      SELECT count(*) FROM pg_trigger
      WHERE tgrelid=to_regclass(format('%I.botrank_catalog',current_schema()))
        AND tgname IN ('botrank_add','botrank_remove') AND tgenabled<>'D'
    )=2`).rows.length>0;
}

function lockInstall(db: DatabaseSync) {
  // Also covers constructors inside caller-owned transactions.
  pgNative(db,"SELECT pg_advisory_xact_lock(hashtextextended('botrank-install:'||current_schema(),0))");
}

export function ensurePgCatalog(db: DatabaseSync, ddl: string) {
  if (catalogReady(db)) return;
  db.exec("SAVEPOINT botrank_catalog_install");
  try {
    lockInstall(db);
    if (!catalogReady(db)) db.exec(ddl);
    db.exec("RELEASE botrank_catalog_install");
  } catch (error) {
    db.exec("ROLLBACK TO botrank_catalog_install; RELEASE botrank_catalog_install");
    throw error;
  }
}

// The shared catalogue keeps its portable Float32 bytes. Only this derived
// table depends on the optional extension. Never install an extension at runtime.
function capability(db: DatabaseSync) {
  if (!isPostgres(db)) return;
  return pgNative(db, `SELECT extversion,EXISTS (SELECT 1 FROM pg_index
      WHERE indrelid=to_regclass(format('%I.botrank_vectors',current_schema()))
        AND indexrelid=to_regclass(format('%I.botrank_vectors_cosine',current_schema()))
        AND indisvalid) AS indexed
    FROM pg_extension WHERE extname='vector' AND extnamespace='public'::regnamespace
      AND EXISTS (SELECT 1 FROM pg_am WHERE amname='hnsw')
      AND to_regclass(format('%I.botrank_catalog',current_schema())) IS NOT NULL`).rows[0];
}

export function pgVectorValue(v: Float32Array) {
  // Cosine distance is undefined for zero vectors. They can still match words.
  return v.length === 256 && v.some(x => x !== 0) ? "[" + v.join(",") + "]" : null;
}

function fill(db: DatabaseSync) {
  // Migration and extension activation can run for an existing index. Iterate
  // by primary key to bound the bytes crossing the synchronous worker bridge.
  let cursor: SQLInputValue = null;
  let count = 0;
  for (;;) {
    // Materialize the next page first. Otherwise an anti-join may build a
    // hash of the entire growing vector table for every backfill page.
    const batch = pgNative(db, `WITH page AS MATERIALIZED (
        SELECT c.seq,c.embedding FROM botrank_catalog c
        WHERE ($1::bigint IS NULL OR c.seq>$1) AND octet_length(c.embedding)=1024
        ORDER BY c.seq LIMIT 256
      )
      SELECT p.seq,CASE WHEN present.doc IS NULL THEN p.embedding END AS embedding
      FROM page p LEFT JOIN LATERAL (
        SELECT doc FROM botrank_vectors WHERE doc=p.seq LIMIT 1
      ) present ON TRUE ORDER BY p.seq`,[cursor]).rows;
    if (!batch.length) break;
    const values = batch.flatMap(row => {
      cursor = String(row.seq);
      if (!row.embedding) return [];
      const v = deserializeFloat32Embedding(row.embedding as Uint8Array);
      return [{doc:cursor, value:pgVectorValue(v)}];
    });
    if(values.length)count += pgNative(db, `INSERT INTO botrank_vectors(doc,embedding)
      SELECT c.seq,b.value::public.vector(256)
      FROM jsonb_to_recordset($1::jsonb) b(doc bigint,value text)
      JOIN botrank_catalog c ON c.seq=b.doc
      ON CONFLICT (doc) DO NOTHING`,[JSON.stringify(values)]).changes;
    if (batch.length < 256) break;
  }
  return count;
}

/** Safe after a SQLite import. On a database without public.vector or a
 * BotRank catalog this returns zero and leaves the portable index intact. */
export function rebuildPgVectors(db: DatabaseSync) {
  return installVectors(db,false);
}

function installVectors(db: DatabaseSync, opening: boolean) {
  if (!capability(db)) return 0;
  db.exec("SAVEPOINT botrank_vector_install");
  try {
    lockInstall(db);
    // A second replica may have finished the backfill while we waited.
    if (opening && capability(db)?.indexed) {
      db.exec("RELEASE botrank_vector_install");
      return 0;
    }
    pgNative(db,`CREATE TABLE IF NOT EXISTS botrank_vectors (
      doc BIGINT PRIMARY KEY REFERENCES botrank_catalog(seq) ON DELETE CASCADE,
      embedding public.vector(256)
    )`);
    const n = fill(db);
    pgNative(db,`CREATE INDEX IF NOT EXISTS botrank_vectors_cosine ON botrank_vectors
      USING hnsw (embedding public.vector_cosine_ops)`);
    if(!capability(db)?.indexed)throw new Error("Invalid BotRank vector index, repair it before restarting");
    db.exec("RELEASE botrank_vector_install");
    return n;
  } catch (err) {
    db.exec("ROLLBACK TO botrank_vector_install; RELEASE botrank_vector_install");
    throw err;
  }
}

// One join for the whole batch, including the posting lists. Replacing a
// changed document gets a new sequence number, just as in the local index.
const insertBatch = (native: boolean) => `WITH input AS MATERIALIZED (
    SELECT item, ord FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS b(item,ord)
  ), written AS (
    INSERT INTO botrank_catalog(scope,id,owner,domain,role,expires,fingerprint,model,embedding)
    SELECT item->>'scope',item->>'id',item->>'owner',item->>'domain',item->>'role',
      (item->>'expires')::bigint,item->>'fingerprint',item->>'model',decode(item->>'embedding','base64')
    FROM input ORDER BY ord ON CONFLICT (scope,id) DO NOTHING RETURNING seq,scope,id
  ), changed AS MATERIALIZED (
    SELECT w.seq,i.item FROM written w JOIN input i
      ON w.id=i.item->>'id' AND w.scope=i.item->>'scope'
  )${native ? `, vectors AS (
    INSERT INTO botrank_vectors(doc,embedding)
    SELECT seq,(item->>'value')::public.vector(256) FROM changed
    WHERE octet_length(decode(item->>'embedding','base64'))=1024
  )` : ""}
  INSERT INTO botrank_postings(term,doc)
    SELECT decode(t.term,'hex'),c.seq FROM changed c
      CROSS JOIN LATERAL jsonb_array_elements_text(c.item->'terms') t(term)`;

// Every candidate source enforces the same boundary. Membership, actor blocks,
// authorization and eligibility are checked a second time by the business layer.
const allowed = `c.scope=$1 AND c.domain=$2 AND c.role=$3 AND c.owner<>$4 AND c.id<>$5 AND c.expires>$6`;

// ORDER BY is exactly the distance expression so the planner can use HNSW.
// Small or selective scopes may use the catalog B-tree and an exact sort.
const distance = "v.embedding OPERATOR(public.<=>) $10::public.vector(256)";
const nearest = `SELECT v.doc FROM botrank_vectors v JOIN botrank_catalog c ON c.seq=v.doc
  WHERE ${allowed} AND c.model=$9 AND v.embedding IS NOT NULL ORDER BY ${distance} LIMIT $11`;

function query(native: boolean) {
  return `WITH postings AS MATERIALIZED (
      SELECT t.ord,(t.item->>1)::float8 AS strength,ARRAY(
        SELECT p.doc FROM botrank_postings p JOIN botrank_catalog c ON c.seq=p.doc
        WHERE p.term=decode(t.item->>0,'hex') AND ${allowed}
        ORDER BY p.doc DESC LIMIT $8
      ) AS docs FROM jsonb_array_elements($7::jsonb) WITH ORDINALITY AS t(item,ord)
    ), weighted AS MATERIALIZED (
      SELECT ord,docs,strength * CASE WHEN cardinality(docs)=$8 THEN 0.01
        ELSE 1+ln(($8::float8+1)/(cardinality(docs)+1)) END AS weight
      FROM postings WHERE cardinality(docs)>0
    ), scores AS MATERIALIZED (
      SELECT d.doc,SUM(w.weight ORDER BY w.ord) AS weight FROM weighted w
      CROSS JOIN LATERAL unnest(w.docs) d(doc) GROUP BY d.doc
    ), recent AS (
      SELECT c.seq AS doc FROM botrank_catalog c WHERE ${allowed} ORDER BY c.seq DESC LIMIT $8
    ), shortlist AS (
      SELECT doc FROM (
        SELECT doc,weight FROM scores UNION ALL
        SELECT r.doc,0 FROM recent r WHERE NOT EXISTS (SELECT 1 FROM scores s WHERE s.doc=r.doc)
      ) q ORDER BY weight DESC,doc DESC LIMIT $8
    ), pool AS (
      SELECT doc FROM shortlist ${native ? "UNION (" + nearest + ")" : ""}
    )
    SELECT c.id,coalesce(s.weight/(SELECT sum(weight ORDER BY ord) FROM weighted),0) AS lexical,
      ${native ? `CASE WHEN c.model=$9 AND v.embedding IS NOT NULL
        THEN greatest(0,1-(${distance})) ELSE 0 END AS cosine` : "c.model,c.embedding"}
    FROM pool JOIN botrank_catalog c ON c.seq=pool.doc LEFT JOIN scores s ON s.doc=c.seq
      ${native ? "LEFT JOIN botrank_vectors v ON v.doc=c.seq" : ""}
    WHERE ${allowed}`;
}

export class PgCandidateIndex {
  private readonly db: DatabaseSync;
  readonly native: boolean;
  private readonly iterative: boolean;

  constructor(db: DatabaseSync) {
    this.db = db;
    const extension = capability(db);
    this.native = !!extension;
    const [major=0,minor=0] = String(extension?.extversion ?? "0").split(".").map(Number);
    this.iterative = major > 0 || minor >= 8;
    if (extension && !extension.indexed) installVectors(db,true);
  }

  /** Caller holds a savepoint around all batches. Lock scopes consistently
   * before the replacement step to serialize competing updates to the same id. */
  write(batch: PgEntry[]) {
    if (!batch.length) return;
    const keys = JSON.stringify(batch.map(({id,scope,fingerprint}) => ({id,scope,fingerprint})));
    pgNative(this.db,`SELECT pg_advisory_xact_lock(k) FROM (
      SELECT DISTINCT hashtextextended(current_schema()||':'||scope,0) AS k
      FROM jsonb_to_recordset($1::jsonb) t(scope text) ORDER BY 1
    ) locks`,[keys]);
    pgNative(this.db,`DELETE FROM botrank_catalog c
      USING jsonb_to_recordset($1::jsonb) i(scope text,id text,fingerprint text)
      WHERE c.scope=i.scope AND c.id=i.id AND c.fingerprint<>i.fingerprint`,[keys]);
    pgNative(this.db,insertBatch(this.native),[JSON.stringify(batch)]);
  }

  search(input: PgSearch) {
    const {scope,domain,role,ownerId,id,now,terms,vector,model,limit} = input;
    const native = this.native && pgVectorValue(vector);
    const shortlist = Math.min(2048,Math.max(128,limit*3));
    const params: SQLInputValue[] = [scope,domain,role,ownerId,id,now,JSON.stringify(terms),shortlist];
    if (native) params.push(model,native,Math.min(1000,Math.max(40,limit)));
    // PG estimates 100 JSON terms and can spend longer compiling the plan
    // than executing this bounded lookup. pgvector 0.8 can keep scanning
    // after the audience/role filter. Neither setting survives the transaction.
    pgNative(this.db,"SET LOCAL jit=off" +
      (native && this.iterative ? "; SET LOCAL hnsw.iterative_scan='strict_order'" : ""));
    return pgNative(this.db,query(!!native),params).rows.map(row => {
      const cosine = native ? Number(row.cosine) : row.model === model ? Math.max(0,
        cosineSimilarity256(vector,deserializeFloat32Embedding(row.embedding as Uint8Array))) : 0;
      return {id:String(row.id),score:Number(row.lexical)*0.55+cosine*0.45};
    });
  }
}
