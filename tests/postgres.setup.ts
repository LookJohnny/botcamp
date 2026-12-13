// Opt-in regression replay. The normal pnpm test command never changes stores.
import type * as Store from "../services/api/src/platform-store.js";
import type * as SQLite from "node:sqlite";
import {afterAll, expect, vi} from "vitest";
import {mkdtempSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve, join,dirname} from "node:path";
import {randomUUID} from "node:crypto";
import {openPostgres,pgNative,isPostgres} from "../services/api/src/storage/postgres.js";
const url=process.env.BOTCAMP_PG_APP_URL??process.env.BOTCAMP_TEST_POSTGRES_URL??"";
let postgresStores=0,legacyFiles=0;
if(!url)throw new Error("Set BOTCAMP_TEST_POSTGRES_URL to an isolated test cluster");
const schemas=new Map<string,string>();
const dir=mkdtempSync(join(tmpdir(),"bc-pg-suite-"));
// These lower-level suites instantiate a bare database without a PlatformStore.
// Only substitute their isolated, in-memory fixtures. Real file upgrades and
// SQLite-only backup assertions keep their original on-disk implementation.
vi.mock("node:sqlite",async original=>{
  const lib=await original<typeof SQLite>();
  const bare=/\/(?:v55-discovery|v55-circle-scopes|bc08-bc09-handoff-and-governance|circle-governance)\.test\.ts$/;
  return {...lib,DatabaseSync:new Proxy(lib.DatabaseSync,{
    construct(target,args){
      if(args[0]!==":memory:" || !bare.test(expect.getState().testPath??""))return Reflect.construct(target,args);
      const schema="test_"+randomUUID().replaceAll("-","");
      const db=openPostgres({url,schema,createSchema:"exclusive"});
      schemas.set(schema,schema);
      postgresStores++;
      return db;
    },
  })};
});
vi.mock("../services/api/src/platform-store.js",async original=>{
  const lib=await original<typeof Store>();
  class PgTestStore extends lib.PlatformStore {
    constructor(options?:Store.PlatformStoreOptions){
      const {dbPath,...rest}=options??{};
      // These fixtures deliberately create an old SQLite database first,
      // then inspect the on-disk SQLite upgrade with a second SQLite handle.
      if(dbPath && existsSync(dbPath)){ super(options); legacyFiles++;return; }
      if(rest.postgres){super(options);postgresStores++;return;}
      const key=!dbPath||dbPath===":memory:"?randomUUID():resolve(dbPath);
      const schema=schemas.get(key)??"test_"+randomUUID().replaceAll("-","");
      schemas.set(key,schema);
      const blobDirectory=dbPath && dbPath!==":memory:"? dirname(key):join(dir,schema);
      super({...rest,postgres:{url,schema,blobDirectory}});
      if(!isPostgres(this.getDatabaseHandle())) throw new Error("Expected PostgreSQL");
      postgresStores++;
      if(dbPath && dbPath!==":memory:"){
        vi.stubEnv("BOTCAMP_STORAGE_DRIVER","postgres");
        vi.stubEnv("BOTCAMP_POSTGRES_SCHEMA",schema);
        vi.stubEnv("BOTCAMP_POSTGRES_URL",url);
        vi.stubEnv("BOTCAMP_PG_BLOB_DIR",blobDirectory);
      }
    }
  }
  return {...lib,PlatformStore:PgTestStore};
});
afterAll(()=>{
  vi.unstubAllEnvs();
  console.info("PG replay stores",postgresStores,"SQLite upgrade fixtures",legacyFiles);
  for(const schema of schemas.values()){
    const db=openPostgres({url,schema,bootstrap:false,createSchema:false});
    try{pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');}finally{db.close();}
  }
  rmSync(dir,{recursive:true,force:true});
},120000);
