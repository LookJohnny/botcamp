// Use only temporary test identities. No AWS API calls or inherited credentials.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { hash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { URL } from "node:url";
import { managedEnvironment } from "./start-managed.mjs";
import { objectStore } from "../../services/api/dist/storage/s3-objects.js";

function task(site, root) {
  const home = site === "us" ? "us-east-1" : "cn-northwest-1";
  const suffix = site === "us" ? "amazonaws.com" : "amazonaws.com.cn";
  return {
    PATH: process.env.PATH, HOME: root, NODE_ENV: "production", HOST: "127.0.0.1", PORT: "0",
    BOTCAMP_DEPLOYMENT_MODE: "saas", BOTCAMP_DISABLE_DEMO_SEED: "true", BOTCAMP_COOKIE_SECURE: "true",
    BOTCAMP_DB_HOST: "botcamp-test.fixture." + home + ".rds." + suffix,
    BOTCAMP_DB_USER: "botcamp_app", BOTCAMP_DB_PASSWORD: randomBytes(32).toString("hex"),
    BOTCAMP_PG_BLOB_DIR: join(root, "blobs"), BOTCAMP_POSTGRES_SCHEMA: "botcamp", BOTCAMP_STORAGE_DRIVER: "postgres",
    BOTCAMP_REGION: site, BOTCAMP_PEER_URL: "https://127.0.0.1:1", BOTCAMP_REGION_ADMISSION: "closed",
    BOTCAMP_RELAY_CONCURRENCY: "4", BOTCAMP_RELAY_SECRET: randomBytes(32).toString("hex"),
    BOTCAMP_OBJECT_STORE: "s3", BOTCAMP_S3_CREDENTIALS: "ecs", BOTCAMP_S3_REGION: home,
    BOTCAMP_S3_BUCKET: "botcamp-" + site + "-managed-files-111111111111-" + home,
    BOTCAMP_S3_ENDPOINT: "https://s3." + home + "." + suffix, BOTCAMP_S3_PREFIX: "attachments/" + site,
    AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/test",
  };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bc-managed-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const ca = join(root, "ca.pem");
  const key = join(root, "key.pem");
  execFileSync("openssl", ["req","-new","-x509","-nodes","-newkey","rsa:2048",
    "-keyout",key,"-out",ca,"-days","1","-subj","/CN=localhost",
    "-addext","subjectAltName=DNS:localhost","-addext","basicConstraints=critical,CA:TRUE"],
  {stdio:"ignore", env:{PATH:process.env.PATH, HOME:root}});
  return {root, ca, key};
}

test("both partitions pin PostgreSQL TLS, task identity and site object keys", t => {
  const {root, ca} = fixture(t);
  for (const site of ["us", "cn"]) {
    const env = task(site, root);
    const prepared = managedEnvironment(env, ca);
    assert.ok(objectStore(prepared));
    const url = new URL(prepared.BOTCAMP_POSTGRES_URL);
    assert.equal(url.hostname, env.BOTCAMP_DB_HOST);
    assert.equal(url.username, "botcamp_app");
    assert.equal(url.pathname, "/botcamp");
    assert.equal(url.searchParams.get("sslmode"), "verify-full");
    assert.equal(url.searchParams.get("sslrootcert"), ca);
    assert.equal(prepared.BOTCAMP_DB_PASSWORD, undefined);
    for (const bad of [
      {BOTCAMP_DB_HOST:"untrusted.invalid"}, {BOTCAMP_DB_USER:"botcamp_admin"},
      {BOTCAMP_POSTGRES_URL:"postgresql://localhost/"}, {BOTCAMP_STORAGE_DRIVER:"sqlite"},
      {BOTCAMP_RELAY_SECRET_FILE:"/untrusted"}, {BOTCAMP_RELAY_SECRET:env.BOTCAMP_DB_PASSWORD},
      {BOTCAMP_REGION_ADMISSION:"open"}, {BOTCAMP_COOKIE_SECURE:"false"},
      {BOTCAMP_S3_PREFIX:"attachments/other"}, {BOTCAMP_OBJECT_STORE:"local"},
      {BOTCAMP_S3_CREDENTIALS:"static"}, {AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:undefined},
    ]) assert.throws(()=>managedEnvironment({...env,...bad},ca));
    const invalid = spawnSync(process.execPath,[join(import.meta.dirname,"start-managed.mjs")],
      {env:{...env,BOTCAMP_STORAGE_DRIVER:"sqlite"},encoding:"utf8",timeout:5000});
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,"");
    assert.deepEqual(JSON.parse(invalid.stderr),{event:"botcamp_managed_start_failed"});
  }
});

// Opt in only on Linux with local PG17 + pgvector. No address input, ephemeral
// loopback listener, dedicated Unix socket, synthetic SCRAM credentials.
if (process.env.BOTCAMP_VERIFY_MANAGED_DB === "1") for (const mode of ["empty", "import"]) {
test("managed " + mode + " database, TLS and actual gateway cold restart", {timeout:60000}, async t => {
  const {root, ca, key} = fixture(t);
  const env = task("us", root);
  const data = join(root, "pgdata");
  const port = String(20000 + randomBytes(2).readUInt16BE() % 30000);
  const local = {PATH:env.PATH, HOME:root, PGHOST:root, PGPORT:port, PGUSER:"fixture", PGDATABASE:"postgres"};
  const run = (bin,args,options={})=>execFileSync(bin,args,{env:local,encoding:"utf8",timeout:20000,...options});
  assert.match(run("initdb",["--version"]), / 17\./);
  run("initdb",["-D",data,"-U","fixture","--locale=C","--encoding=UTF8","--auth-local=trust","--auth-host=scram-sha-256"]);
  const opts = "-h 127.0.0.1 -k " + root + " -p " + port + " -c ssl=on -c ssl_cert_file=" + ca + " -c ssl_key_file=" + key;
  run("pg_ctl",["-D",data,"-l",join(root,"server.log"),"-o",opts,"-w","start"]);
  try {
    const sql = (query,db="postgres")=>run("psql",["-XAtq","-v","ON_ERROR_STOP=1","-d",db],{input:query}).trim();
    const admin = randomBytes(32).toString("hex");
    sql("CREATE ROLE botcamp_admin LOGIN CREATEROLE PASSWORD '" + admin + "'; CREATE DATABASE botcamp OWNER botcamp_admin;");
    sql("CREATE EXTENSION vector;", "botcamp");
    const tls = {...local,PGHOST:"localhost",PGHOSTADDR:"127.0.0.1",PGUSER:"botcamp_admin",PGDATABASE:"botcamp",
      PGPASSWORD:admin,PGSSLMODE:"verify-full",PGSSLROOTCERT:ca};
    const script = ["psql","-X",...(mode==="import"?["-v","prepare_import=1"]:[]),"-f",join(import.meta.dirname,"init-rds.sql")];
    const init = () => spawnSync("setsid", ["--wait",...script], {
      env:tls,encoding:"utf8",timeout:15000,input:(env.BOTCAMP_DB_PASSWORD+"\n").repeat(2),
    });
    const first = init();
    assert.equal(first.status,0,first.stderr);
    assert.notEqual(init().status,0,"refuse re-initialization");
    const prepared = managedEnvironment(env,ca);
    // Substitute the ephemeral local endpoint only after validating the task.
    const uri = new URL(prepared.BOTCAMP_POSTGRES_URL);
    uri.hostname = "localhost";
    uri.port = port;
    const cli = join(import.meta.dirname,"../../services/api/dist/cli.js");
    const cmd = {...prepared,BOTCAMP_POSTGRES_URL:uri.href};
    const buyer = {handle:"buyerqa",display_name:"Buyer",password:randomBytes(32).toString("hex"),home_region:"us"};
    async function post(base,route,body,status,token) {
      const response = await globalThis.fetch(base+"/v1/platform/"+route,{method:"POST",
        headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},
        body:JSON.stringify(body)});
      assert.equal(response.status,status,route);
      return response.json();
    }
    if (mode === "import") {
      const bundle = join(root,"before");
      const source = {...env,BOTCAMP_PLATFORM_DB_PATH:join(root,"site.sqlite"),
        BOTCAMP_STORAGE_DRIVER:"sqlite",BOTCAMP_OBJECT_STORE:"local",BOTCAMP_REGION_ADMISSION:"open"};
      const old = spawn(process.execPath,[cli],{cwd:root,env:source,stdio:["ignore","pipe","pipe"],timeout:12000});
      const stopped = once(old,"exit");
      try {
        let base;
        for await (const line of createInterface({input:old.stdout})) {
          if (line.includes("botcamp_api_started")) {base=JSON.parse(line).url;break;}
        }
        assert.ok(base);
        const account = await post(base,"auth/register",buyer,201);
        const draft = await post(base,"botrank",{kind:"preview",text:"采购500个保温杯，必须定制包装。"},200,account.session_token);
        await post(base,"botrank",{kind:"publish",draftId:draft.draftId,summary:"采购保温杯",alias:"采购部",
          disclosed:[],confirmed:true},200,account.session_token);
        const text = "希望找杭州的网球搭子";
        const inbox = await post(base,"memory-sync",{kind:"submit",confirmed:true,packet:{
          format:"botcamp.sync",version:1,source:"doubao",coverage:"current",
          items:[{op:"add",kind:"need",basis:"explicit",text,quote:text}],
        }},200,account.session_token);
        assert.equal(inbox.pending.length,1);
      } finally {
        old.kill("SIGTERM");
        assert.equal((await stopped)[0],0);
      }
      run(process.execPath,[cli,"--backup-dir",bundle],{env:source,cwd:root});
      const digest = hash("sha256",readFileSync(join(bundle,"backup-manifest.json")));
      const tool = join(import.meta.dirname,"../../scripts/postgres-migrate.mjs");
      const move = action=>JSON.parse(run(process.execPath,[tool,action,"--offline","--schema","botcamp",
        "--bundle",bundle,"--blobs",cmd.BOTCAMP_PG_BLOB_DIR,"--trusted",digest],{env:cmd,cwd:root}));
      const result = move("import");
      sql("REVOKE CREATE ON DATABASE botcamp FROM botcamp_app;", "botcamp");
      assert.equal(result.dataSha256,move("verify").dataSha256);
      assert.equal(result.protectedTables,18);
      assert.equal(sql(`SELECT count(*) FROM pg_class WHERE relnamespace='botcamp'::regnamespace
        AND relname IN ('br_sync_sources','br_sync_inbox') AND relrowsecurity AND relforcerowsecurity;`, "botcamp"),"2");
    }
    const flags = sql("SELECT rolsuper, rolbypassrls, rolcreaterole, has_database_privilege(rolname, 'botcamp','CREATE') FROM pg_roles WHERE rolname='botcamp_app';");
    assert.equal(flags,"f|f|f|f");
    const mismatch = new URL(uri);
    mismatch.hostname = "127.0.0.1";
    const denied = spawnSync(process.execPath,[cli],{env:{...cmd,BOTCAMP_POSTGRES_URL:mismatch.href},
      timeout:14000,cwd:root,encoding:"utf8"});
    assert.equal(denied.status,1,"a TLS hostname mismatch must fail before accepting requests");
    for (let pass=0;pass<2;pass++) {
      const child = spawn(process.execPath,[cli],{cwd:root,env:cmd,stdio:["ignore","pipe","pipe"],timeout:16000});
      const done = once(child,"exit");
      let stderr="";
      child.stderr.on("data",chunk=>{stderr+=chunk;});
      try {
        let base;
        for await(const line of createInterface({input:child.stdout})) {
          if (line.includes("botcamp_api_started")) {base=JSON.parse(line).url;break;}
        }
        assert.ok(base,"Gateway did not start: "+stderr);
        assert.equal((await globalThis.fetch(base+"/readyz")).status,200);
        const health=await (await globalThis.fetch(base+"/healthz")).json();
        assert.equal(health.storage_backend.driver,"postgres");
        assert.equal(health.storage_backend.rls_migration_ready,true);
        const denied = await globalThis.fetch(base+"/v1/platform/auth/register",{method:"POST",
          headers:{"content-type":"application/json"},
          body:JSON.stringify({handle:"managedtest",display_name:"QA",password:randomBytes(32).toString("hex"),home_region:"us"})});
        assert.equal(denied.status,403);
        // Only the imported buyer may log in. Never create a demo or a rejected user.
        assert.equal(sql("SELECT handle FROM botcamp.platform_actors WHERE kind='human' OR is_demo_account<>0 ORDER BY handle;", "botcamp"),
          mode==="import" ? "buyerqa" : "");
        assert.equal(sql("SELECT count(*) FROM botcamp.region_accounts;", "botcamp"),mode==="import" ? "1" : "0");
        if (mode==="import") {
          const account = await post(base,"auth/login",buyer,200);
          await post(base,"botrank",{kind:"list"},200,account.session_token);
          assert.equal(sql("SELECT count(*) FROM botcamp.br_intents;", "botcamp"),"1");
          const inbox = await post(base,"memory-sync",{kind:"list"},200,account.session_token);
          assert.deepEqual(inbox.pending.map(d => [d.source,d.channel,d.item.text]),[["doubao","manual","希望找杭州的网球搭子"]]);
          assert.equal(sql("SELECT count(*) FROM botcamp.br_personal;", "botcamp"),"0");
        } else {
          assert.equal(sql("SELECT handle,kind,is_demo_account FROM botcamp.platform_actors ORDER BY handle;", "botcamp"),
            "data_helper|bot|0\ndoc_helper|bot|0");
        }
        assert.equal(sql("SELECT count(*) FROM pg_stat_ssl s JOIN pg_stat_activity a USING(pid) WHERE usename='botcamp_app' AND NOT ssl;", "botcamp"),"0");
        assert.equal(existsSync(join(root,".botcamp-data/platform.sqlite")),false);
      } finally {
        child.kill("SIGTERM");
        await done;
      }
    }
  } finally {
    run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
  }
});
}
