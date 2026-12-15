import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { translateQuery } from "../services/api/src/storage/pg-query.js";
import { openPostgres, pgNative, prepareHotRead } from "../services/api/src/storage/postgres.js";

const translate=(sql:string)=>translateQuery(sql,()=>undefined);

describe("SQLite query adapter",()=>{
  it("numbers placeholders independently of quotes and comments",()=>{
    const plan=translate(`SELECT '?;''?' AS evidence, ? AS "why?", /* ? */ ?2 AS charge,
      -- ? order by
      ? AS globalId, ?2 AS same`);
    expect(plan.match(/\$\d+/g)).toEqual(["$1","$2","$3","$2"]);
    expect(plan).toContain("'?;''?'");
    expect(plan).toContain('AS "why?"');
    expect(plan).toContain('AS "globalId"');
  });
  it("rejects invalid or unsupported replacements before a write",()=>{
    expect(()=>translate("INSERT OR REPLACE INTO absent VALUES(?)")).toThrow(/primary key/);
    expect(()=>translate("SELECT 1; SELECT 2")).toThrow(/one SQL/);
    expect(()=>translate("SELECT ?0")).toThrow(/parameter/);
  });
  it("uses explicit fields after ALTER TABLE and does not populate generated metadata",()=>{
    const plan=translateQuery("INSERT INTO actors VALUES(?,?)",()=>({
      columns:["id","__bc_rowid","__bc_fts","nickname"],primary:["id"],
    }));
    expect(plan).toContain('("id","nickname")');
    expect(plan).not.toContain("__bc_");
  });
});

const url=process.env.BOTCAMP_TEST_POSTGRES_URL;
describe.runIf(url)("PostgreSQL compatibility with native SQLite reference",()=>{
  const schema="query_"+randomUUID().replaceAll("-","");
  let pg:DatabaseSync;
  let sqlite:DatabaseSync;
  beforeAll(()=>{
    if(!url)throw new Error("Expected an isolated PostgreSQL test database");
    pg=openPostgres({url,schema,createSchema:"exclusive"});
    sqlite=new DatabaseSync(":memory:");
    for (const db of [pg,sqlite]) db.exec(`
      CREATE TABLE offer(
        market TEXT NOT NULL, name TEXT NOT NULL, price REAL, payload TEXT DEFAULT '{}',
        PRIMARY KEY(market,name)
      );
      ALTER TABLE offer ADD COLUMN priority INTEGER DEFAULT 0;
      CREATE INDEX by_market ON offer(market,priority);
    `);
  });
  afterAll(()=>{
    sqlite?.close();
    if(pg){
      try{pgNative(pg,'DROP SCHEMA "'+schema+'" CASCADE');}
      finally{pg.close();}
    }
  });

  it("keeps the PostgreSQL session and reply order across a delayed notification for the preceding query",()=>{
    const session=openPostgres({url:String(url),schema,createSchema:false,bootstrap:false});
    try {
      const pid=pgNative(session,"SELECT pg_backend_pid() AS id").rows[0]?.id;
      // The preceding worker reply can be consumed after its atomic store
      // but before notify(). Reproduce just that wakeup during real PG I/O.
      const wake=vi.spyOn(Atomics,"wait").mockReturnValueOnce("ok");
      try {
        expect(pgNative(session,"SELECT 1 AS value FROM pg_sleep(0.05)").rows).toEqual([{value:1}]);
        expect(wake).toHaveBeenCalled();
      } finally {wake.mockRestore();}
      expect(pgNative(session,"SELECT pg_backend_pid() AS id, 2 AS value").rows).toEqual([{id:pid,value:2}]);
    } finally {session.close();}
  });

  it("bounds connection-local fixed projections and observes revocations and additive migrations",()=>{
    const reader=openPostgres({url:String(url),schema,createSchema:false,bootstrap:false});
    try {
      pg.exec("CREATE TABLE access_binding(id TEXT PRIMARY KEY, owner TEXT); INSERT INTO access_binding VALUES ('one','a'),('two','b')");
      const lookup=prepareHotRead(reader,"SELECT owner FROM access_binding WHERE id=?");
      const count=(db:DatabaseSync)=>pgNative(db,"SELECT count(*) AS n FROM pg_prepared_statements WHERE name LIKE 'bc_hot_%'").rows[0]?.n;
      expect(lookup.get("one")).toEqual({owner:"a"});
      expect(lookup.get("two")).toEqual({owner:"b"});
      expect(count(reader)).toBe(1);
      expect(count(pg)).toBe(0);
      pg.exec("ALTER TABLE access_binding ADD COLUMN detail TEXT; DELETE FROM access_binding WHERE id='one'");
      expect(lookup.get("one")).toBeUndefined();
      expect(lookup.get("two")).toEqual({owner:"b"});
      for(let i=0;i<40;++i){
        const query=prepareHotRead(reader,`SELECT owner, ${i} AS idx FROM access_binding WHERE id=?`);
        expect(query.get("two")).toEqual({owner:"b",idx:i});
      }
      expect(count(reader)).toBe(32);
      expect(lookup.get("one")).toBeUndefined();
    } finally {reader.close();}
  });

  it("replaces using the composite primary key, resets defaults and advances rowid",()=>{
    for(const db of [pg,sqlite]){
      db.prepare("INSERT INTO offer VALUES(?,?,?,?,?)").run("hz","one",1,'{"tag":"old"}',2);
      const before=Number(db.prepare("SELECT rowid FROM offer WHERE name=?").get("one")?.rowid);
      expect(before).toBeGreaterThan(0);
      const skip=db.prepare("INSERT OR IGNORE INTO offer(market,name,price) VALUES(?,?,?)").run("hz","one",9);
      expect(skip.changes).toBe(0);
      db.prepare("INSERT OR REPLACE INTO offer(market,name,price) VALUES(?,?,?)").run("hz","one",8.5);
      expect(db.prepare("SELECT * FROM offer WHERE name=?").get("one")).toEqual({
        name:"one",market:"hz",price:8.5,payload:"{}",priority:0,
      });
      expect(Number(db.prepare("SELECT rowid FROM offer WHERE name=?").get("one")?.rowid)).toBeGreaterThan(before);
    }
  });

  it("keeps counters atomic in upserts and dates as ISO strings",()=>{
    for(const db of [pg,sqlite]){
      const statement=db.prepare(`INSERT INTO offer(market,name,price,priority) VALUES ('sh',?,4.5,1)
        ON CONFLICT(market,name) DO UPDATE SET priority=priority+1,
        price=MAX(0,ROUND(price+excluded.price,2)) WHERE priority<3`);
      for(let i=0;i<4;i++) statement.run("two");
      expect(db.prepare("SELECT price,priority FROM offer WHERE market='sh'").get()).toEqual({price:13.5,priority:3});
      const date="2031-01-02T00:00:00.000Z";
      db.prepare("UPDATE offer SET payload=json_set(payload,'$.expiresAt',?) WHERE name='two'").run(date);
      expect(db.prepare("SELECT json_extract(payload,'$.expiresAt') AS expires FROM offer WHERE name='two'").get()?.expires).toBe(date);
      expect(db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+0.001 seconds') AS next").get(date)?.next)
        .toBe("2031-01-02T00:00:00.001Z");
    }
  });

  it("preserves typed joins, explicit null checks and actual deadline evaluation",()=>{
    for(const db of [pg,sqlite]){
      db.exec("CREATE TABLE queue(seq INTEGER PRIMARY KEY, val TEXT); INSERT INTO queue VALUES(1,NULL),(2,'x');");
      const query=db.prepare(`SELECT c.seq FROM json_each(?) ids CROSS JOIN queue c ON c.seq=ids.value
        WHERE c.val IS ? AND (? IS NULL OR c.seq=?)`);
      expect(query.all("[1,2]",null,null,2)).toEqual([{seq:1}]);
      expect(query.all("[2]","x","set",1)).toEqual([]);
      expect(db.prepare("SELECT seq FROM queue ORDER BY seq LIMIT -1 OFFSET 1").all()).toEqual([{seq:2}]);
    }
    const time=pg.prepare("SELECT __a2a_before_deadline(?) AS alive");
    expect(time.get("invalid")?.alive).toBe(0);
    expect(time.get("infinity")?.alive).toBe(0);
    expect(time.get("2000-01-01T00:00:00Z")?.alive).toBe(0);
    expect(time.get("2999-01-01T00:00:00Z")?.alive).toBe(1);
    const before=Date.now();
    const timestamp=Number(pg.prepare("SELECT unixepoch('subsec') AS now").get()?.now)*1000;
    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThan(Date.now()+1);
  });

  it("keeps table metadata tenant-local and hides generated columns",()=>{
    const names=(db:DatabaseSync)=>db.prepare("PRAGMA table_info(offer)").all().map(({name,type,pk})=>({name,type,pk}));
    expect(names(pg)).toEqual(names(sqlite));
    expect(pg.prepare("SELECT name FROM pragma_table_info('offer') WHERE pk>0 ORDER BY pk").all())
      .toEqual([{name:"market"},{name:"name"}]);
    expect(pg.prepare("SELECT name FROM sqlite_master WHERE tbl_name=? AND type='index'").all("offer")).toEqual([{name:"by_market"}]);
    expect(pg.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get("offer")?.sql).toContain("priority");
    expect(pg.prepare("SELECT * FROM sqlite_master WHERE name='pg_class'").all()).toHaveLength(0);
    expect(pg.prepare("PRAGMA table_info(pg_class)").all()).toHaveLength(0);
  });

  it("checks actual deferred references, composite keys and NULL semantics",()=>{
    pg.exec("CREATE TABLE purchase(id TEXT,market TEXT,name TEXT,FOREIGN KEY(market,name) REFERENCES offer(market,name));");
    pg.exec("BEGIN");
    try{
      pgNative(pg,"SET CONSTRAINTS ALL DEFERRED");
      pg.exec("INSERT INTO purchase VALUES('optional',NULL,'absent'),('pending','bj','absent');");
      const orphan=pg.prepare("SELECT rowid FROM purchase WHERE id='pending'").get()?.rowid;
      expect(pg.prepare("PRAGMA foreign_key_check").all()).toEqual([
        {table:"purchase",rowid:orphan,parent:"offer",fkid:0},
      ]);
      expect(pg.prepare("PRAGMA foreign_key_check(offer)").all()).toEqual([]);
      pg.exec("INSERT INTO offer(market,name) VALUES('bj','absent');");
      expect(pg.prepare("PRAGMA foreign_key_check(purchase)").all()).toEqual([]);
    }finally{pg.exec("ROLLBACK");}
  });

  it("matches scoped FTS tokens and recognizes underscore identifiers independently of content",()=>{
    for(const db of [pg,sqlite]){
      db.exec(`CREATE VIRTUAL TABLE im_messages_fts USING fts5(
        message_id UNINDEXED,thread_id,body_tok,attachment_tok,tokenize = "unicode61 tokenchars '_-'"
      );`);
      const q=db.prepare("INSERT INTO im_messages_fts(message_id,thread_id,body_tok,attachment_tok) VALUES(?,?,?,?)");
      q.run("ok","team_main","杭州","budget");
      q.run("other","team_side","杭州 budget","team_main");
      q.run("misleading","team_main","文字","budget");
      const match=db.prepare("SELECT f.message_id FROM im_messages_fts f WHERE im_messages_fts MATCH ? ORDER BY f.message_id");
      expect(match.all('{body_tok attachment_tok} : ("杭州" AND "bud"*) AND thread_id : ("team_main")'))
        .toEqual([{message_id:"ok"}]);
      expect(match.all('{body_tok attachment_tok} : ("team_main")')).toEqual([{message_id:"other"}]);
    }
  });

  it("ranks recalled documents by field weight and enforces a non-search filter",()=>{
    for(const db of [pg,sqlite]){
      db.exec("CREATE VIRTUAL TABLE dist_posts_fts USING fts5(post_id UNINDEXED,title_tok,body_tok);");
      const q=db.prepare("INSERT INTO dist_posts_fts(post_id,title_tok,body_tok) VALUES(?,?,?)");
      q.run("title","网球","杭州");
      q.run("body","杭州","网球");
      q.run("other","杭州","羽毛球");
      const found=db.prepare(`SELECT post_id,bm25(dist_posts_fts,4,1) AS rank FROM dist_posts_fts
        WHERE dist_posts_fts MATCH ? AND (? IS NULL OR post_id=?) ORDER BY rank ASC`);
      expect(found.all('"网球" OR "tennis"',null,null).map(r=>r.post_id)).toEqual(["title","body"]);
      expect(found.all('"网球"',"body","body").map(r=>r.post_id)).toEqual(["body"]);
    }
  });

  it("observes remote revisions, ignores rolled-back writes and invalidates on a restored generation",()=>{
    if(!url)throw new Error("Expected an isolated PostgreSQL test database");
    pg.exec(`
      CREATE TABLE region_projects(id TEXT PRIMARY KEY, title TEXT);
      INSERT INTO region_projects VALUES ('one','Draft');
      CREATE TEMP TABLE IF NOT EXISTS region_revisions(
        revision INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT UNIQUE NOT NULL
      );
      CREATE TEMP TRIGGER IF NOT EXISTS region_revision_edit AFTER UPDATE ON main.region_projects BEGIN
        INSERT INTO region_revisions(project) SELECT NEW.id WHERE NEW.id IS NOT NULL
        ON CONFLICT(project) DO UPDATE SET revision=excluded.revision;
      END;
    `);
    const writer=openPostgres({url,schema,createSchema:false,bootstrap:false});
    try{
      const generation=()=>pg.prepare("PRAGMA data_version").get()?.data_version;
      const revision=()=>pg.prepare("SELECT revision FROM temp.region_revisions WHERE project=?").get("one")?.revision;
      const before=generation();
      expect(before).toBeTypeOf("number");
      writer.exec("BEGIN;UPDATE region_projects SET title='pending' WHERE id='one';ROLLBACK;");
      expect(revision()).toBeUndefined();
      writer.exec("UPDATE region_projects SET title='first' WHERE id='one'");
      const first=Number(revision());
      expect(first).toBeGreaterThan(0);
      writer.exec("UPDATE region_projects SET title='second' WHERE id='one'");
      expect(Number(revision())).toBeGreaterThan(first);
      expect(generation()).toBe(before);
      pgNative(writer,"TRUNCATE TABLE region_revisions");
      expect(generation()).not.toBe(before);
    }finally{writer.close();}
  });

  it("keeps NFKC, CAS comparison and session read-only transitions working",()=>{
    expect(pg.prepare("SELECT unicode_lower(?) AS value").get("ＡＢＣ")?.value).toBe("abc");
    const nullFlag="SELECT ? IS NULL AS is_missing";
    expect(pg.prepare(nullFlag).get(null)).toEqual(sqlite.prepare(nullFlag).get(null));
    pg.exec("PRAGMA query_only=ON");
    try{
      expect(pg.prepare("PRAGMA query_only").get()?.query_only).toBe(1);
      expect(()=>pg.exec("INSERT INTO queue VALUES(3,NULL)")).toThrow(/read-only/i);
    }finally{pg.exec("PRAGMA query_only=OFF");}
    expect(pg.prepare("PRAGMA query_only").get()?.query_only).toBe(0);
  });
});
