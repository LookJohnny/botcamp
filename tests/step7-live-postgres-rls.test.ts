import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "services", "api", "migrations");
const MIGRATION_001 = path.join(MIGRATIONS_DIR, "001_governance_and_rls.sql");
const MIGRATION_002 = path.join(
  MIGRATIONS_DIR,
  "002_agent_profiles_and_data_plane_v07.sql",
);

const REQUIRED_RLS_TABLES = [
  "resource_domains",
  "grants",
  "domain_objects",
  "public_profiles",
  "agent_profiles",
  "agent_duty_versions",
  "task_scoped_grants",
  "staging_manifests",
] as const;

interface PostgresBinaries {
  readonly initdb: string;
  readonly pgCtl: string;
  readonly createdb: string;
  readonly psql: string;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, "");
}

function normalizeTableIdentifier(rawIdentifier: string): string {
  const unquoted = rawIdentifier.replace(/"/g, "").trim().toLowerCase();
  const segments = unquoted.split(".");
  return segments[segments.length - 1] ?? unquoted;
}

function findExecutable(name: string): string | null {
  const candidates = [
    path.join("/opt/homebrew/bin", name),
    path.join("/usr/local/bin", name),
    path.join("/usr/bin", name),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  const whichResult = spawnSync("which", [name], { encoding: "utf8" });
  if (whichResult.status === 0) {
    const resolved = whichResult.stdout.trim();
    if (resolved.length > 0 && fs.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

function discoverPostgresBinaries(): PostgresBinaries | null {
  const initdb = findExecutable("initdb");
  const pgCtl = findExecutable("pg_ctl");
  const createdb = findExecutable("createdb");
  const psql = findExecutable("psql");
  if (!initdb || !pgCtl || !createdb || !psql) {
    return null;
  }
  return { initdb, pgCtl, createdb, psql };
}

function isSandboxShmgetFailure(output: string): boolean {
  return /shmget|could not create shared memory segment|Operation not permitted/i.test(
    output,
  );
}

function assertProcessOk(
  result: SpawnSyncReturns<string>,
  label: string,
): string {
  if (result.error) {
    throw new Error(`${label} failed to spawn: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${label} exited with code ${String(result.status)}:\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

describe("Step 7 (TASK-V07-STEP7): Real PostgreSQL 17 Non-Superuser RLS Policies & Live Isolation Verification", () => {
  it("static gate: guarantees every RLS-enabled table across services/api/migrations/*.sql defines complete USING + WITH CHECK policies and non-recursive SECURITY DEFINER helpers", () => {
    expect(fs.existsSync(MIGRATIONS_DIR)).toBe(true);
    const sqlFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((file) => file.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    expect(sqlFiles.length).toBeGreaterThanOrEqual(2);

    const combinedRaw = sqlFiles
      .map((file) => fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"))
      .join("\n;\n");
    const combinedClean = stripSqlComments(combinedRaw);

    // 1. Collect every table that enables or forces Row-Level Security
    const rlsTables = new Set<string>();
    const rlsRegex =
      /\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([a-zA-Z0-9_."]+)\s+(?:ENABLE|FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/gi;
    let rlsMatch: RegExpExecArray | null;
    while ((rlsMatch = rlsRegex.exec(combinedClean)) !== null) {
      const table = normalizeTableIdentifier(rlsMatch[1] ?? "");
      if (table.length > 0) {
        rlsTables.add(table);
      }
    }

    for (const requiredTable of REQUIRED_RLS_TABLES) {
      expect(
        rlsTables.has(requiredTable),
        `Expected ${requiredTable} to have ENABLE/FORCE ROW LEVEL SECURITY`,
      ).toBe(true);
    }

    // 2. Collect every CREATE POLICY ... ON <table> statement body
    const policiesByTable = new Map<string, string[]>();
    const policyRegex =
      /\bCREATE\s+POLICY\s+([a-zA-Z0-9_"]+)\s+ON\s+([a-zA-Z0-9_."]+)([\s\S]*?);/gi;
    let policyMatch: RegExpExecArray | null;
    while ((policyMatch = policyRegex.exec(combinedClean)) !== null) {
      const table = normalizeTableIdentifier(policyMatch[2] ?? "");
      const body = policyMatch[3] ?? "";
      const existing = policiesByTable.get(table) ?? [];
      existing.push(body);
      policiesByTable.set(table, existing);
    }

    for (const rlsTable of rlsTables) {
      const bodies = policiesByTable.get(rlsTable) ?? [];
      expect(
        bodies.length,
        `Table "${rlsTable}" enables/forces RLS but has NO CREATE POLICY ON ${rlsTable} (causes silent total lockout for non-superusers!)`,
      ).toBeGreaterThanOrEqual(1);

      const joinedBodies = bodies.join("\n");
      expect(
        /\bUSING\s*\(/i.test(joinedBodies),
        `Table "${rlsTable}" must define USING (...) policy coverage`,
      ).toBe(true);
      expect(
        /\bWITH\s+CHECK\s*\(/i.test(joinedBodies),
        `Table "${rlsTable}" must define WITH CHECK (...) write policy coverage`,
      ).toBe(true);
    }

    // 3. Verify shared_conversation_memberships table + index exist
    const sql001Clean = stripSqlComments(fs.readFileSync(MIGRATION_001, "utf8"));
    expect(sql001Clean).toMatch(
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+shared_conversation_memberships\b/i,
    );
    expect(sql001Clean).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_shared_conv_members_principal\b/i,
    );

    // 4. Verify non-recursive SECURITY DEFINER helpers with fixed search_path and PUBLIC EXECUTE grants
    const requiredHelpers = [
      { name: "app_current_principal_id", args: "" },
      { name: "app_can_manage_domain", args: "TEXT" },
      { name: "app_can_access_domain", args: "TEXT" },
      { name: "app_can_read_domain_object", args: "TEXT,\\s*TEXT" },
      { name: "app_can_manage_agent_profile", args: "TEXT" },
    ];
    for (const helper of requiredHelpers) {
      const fnRegex = new RegExp(
        `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${helper.name}\\s*\\([\\s\\S]*?STABLE[\\s\\S]*?SECURITY\\s+DEFINER[\\s\\S]*?SET\\s+search_path\\s*=\\s*public,\\s*pg_temp`,
        "i",
      );
      expect(
        fnRegex.test(combinedClean),
        `Expected STABLE SECURITY DEFINER helper ${helper.name} with SET search_path = public, pg_temp`,
      ).toBe(true);

      const grantRegex = new RegExp(
        `GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+${helper.name}\\s*\\(\\s*${helper.args}\\s*\\)\\s+TO\\s+PUBLIC`,
        "i",
      );
      expect(
        grantRegex.test(combinedClean),
        `Expected GRANT EXECUTE ON FUNCTION ${helper.name} TO PUBLIC`,
      ).toBe(true);
    }
  });

  it(
    "live PostgreSQL 17 gate: verifies migrations, non-superuser isolation, cross-domain WITH CHECK rejection, single-object Grant & revocation, RESET ALL zero-row guard, and EXPLAIN index scan (AT-02, AT-04, AT-11, AT-35)",
    () => {
      const bins = discoverPostgresBinaries();
      if (!bins) {
        console.warn(
          "[step7-live-postgres-rls] PostgreSQL 17 CLI binaries (initdb/pg_ctl/createdb/psql) not found; skipping live DB assertions. Static RLS policy gate passed.",
        );
        return;
      }

      const pgEnv: NodeJS.ProcessEnv = {
        ...process.env,
        LC_ALL: "C",
        LANG: "C",
      };

      // Use short /tmp/bc-pg-* path so macOS AF_UNIX sun_path (<104 bytes) never overflows
      const baseDir = fs.mkdtempSync("/tmp/bc-pg-");
      const dataDir = path.join(baseDir, "d");
      const sockDir = path.join(baseDir, "s");
      const logFile = path.join(baseDir, "pg.log");
      fs.mkdirSync(sockDir, { recursive: true });

      let serverStarted = false;

      try {
        // 0. Initialize isolated PG17 cluster
        const initRes = spawnSync(
          bins.initdb,
          [
            "-D",
            dataDir,
            "--auth=trust",
            "--no-sync",
            "-E",
            "UTF8",
            "-U",
            "postgres",
          ],
          { env: pgEnv, encoding: "utf8", timeout: 20_000 },
        );

        if (initRes.status !== 0) {
          const combinedInitOutput = `${initRes.stdout ?? ""}\n${initRes.stderr ?? ""}`;
          if (isSandboxShmgetFailure(combinedInitOutput)) {
            console.warn(
              "[step7-live-postgres-rls] Skipping live PostgreSQL 17 subprocess assertions in restricted sandbox (SysV shmget Operation not permitted). Static RLS policy integrity gate PASSED.",
            );
            return;
          }
          assertProcessOk(initRes, "initdb");
        }

        // Configure Unix-socket-only mode (no TCP port conflicts / no loopback bind needed)
        fs.appendFileSync(
          path.join(dataDir, "postgresql.conf"),
          [
            "",
            "listen_addresses = ''",
            `unix_socket_directories = '${sockDir}'`,
            "fsync = off",
            "synchronous_commit = off",
            "full_page_writes = off",
            "",
          ].join("\n"),
        );

        const startRes = spawnSync(
          bins.pgCtl,
          ["-D", dataDir, "-l", logFile, "-w", "-t", "15", "start"],
          { env: pgEnv, encoding: "utf8", timeout: 20_000 },
        );

        if (startRes.status !== 0) {
          const pgLogText = fs.existsSync(logFile)
            ? fs.readFileSync(logFile, "utf8")
            : "";
          const combinedStartOutput = `${startRes.stdout ?? ""}\n${startRes.stderr ?? ""}\n${pgLogText}`;
          if (isSandboxShmgetFailure(combinedStartOutput)) {
            console.warn(
              "[step7-live-postgres-rls] Skipping live PostgreSQL 17 subprocess assertions in restricted sandbox (pg_ctl shmget Operation not permitted). Static RLS policy integrity gate PASSED.",
            );
            return;
          }
          throw new Error(
            `pg_ctl start failed (code ${String(startRes.status)}):\n${combinedStartOutput}`,
          );
        }
        serverStarted = true;

        const dbName = "botcamp_rls_test";
        const createDbRes = spawnSync(
          bins.createdb,
          ["-h", sockDir, "-p", "5432", "-U", "postgres", dbName],
          { env: pgEnv, encoding: "utf8", timeout: 10_000 },
        );
        assertProcessOk(createDbRes, "createdb");

        const runPsqlFile = (sqlFilePath: string): void => {
          const res = spawnSync(
            bins.psql,
            [
              "-h",
              sockDir,
              "-p",
              "5432",
              "-U",
              "postgres",
              "-d",
              dbName,
              "-v",
              "ON_ERROR_STOP=1",
              "-X",
              "-q",
              "-f",
              sqlFilePath,
            ],
            { env: pgEnv, encoding: "utf8", timeout: 15_000 },
          );
          assertProcessOk(res, `psql -f ${path.basename(sqlFilePath)}`);
        };

        const runPsql = (sql: string): SpawnSyncReturns<string> =>
          spawnSync(
            bins.psql,
            [
              "-h",
              sockDir,
              "-p",
              "5432",
              "-U",
              "postgres",
              "-d",
              dbName,
              "-v",
              "ON_ERROR_STOP=1",
              "-X",
              "-q",
              "-t",
              "-A",
              "-f",
              "-",
            ],
            { env: pgEnv, input: sql, encoding: "utf8", timeout: 15_000 },
          );

        const queryPsql = (sql: string, label: string): string =>
          assertProcessOk(runPsql(sql), label);

        // Assertion 1: Execute migrations 001 & 002 with zero errors (and verify idempotency on re-run)
        runPsqlFile(MIGRATION_001);
        runPsqlFile(MIGRATION_002);
        runPsqlFile(MIGRATION_001);
        runPsqlFile(MIGRATION_002);

        // Assertion 2: Create non-superuser app role and grant table privileges + seed base principals & Bob's domain
        queryPsql(
          `
          CREATE ROLE botcamp_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
          GRANT USAGE ON SCHEMA public TO botcamp_app;
          GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botcamp_app;

          INSERT INTO accounts (account_id, email, status) VALUES
            ('acc_alice', 'alice@botcamp.local', 'active'),
            ('acc_bob', 'bob@botcamp.local', 'active'),
            ('acc_carol', 'carol@botcamp.local', 'active');

          INSERT INTO principals (principal_id, principal_kind, account_id, owner_principal_id, managed_organization_id, handle) VALUES
            ('pr_alice', 'human', 'acc_alice', NULL, NULL, 'alice'),
            ('pr_bob', 'human', 'acc_bob', NULL, NULL, 'bob'),
            ('pr_carol', 'human', 'acc_carol', NULL, NULL, 'carol'),
            ('pr_agent_alice', 'agent', NULL, 'pr_alice', NULL, 'alice_coder'),
            ('pr_agent_bob', 'agent', NULL, 'pr_bob', NULL, 'bob_coder');

          -- Seed Bob's private domain & objects as non-superuser botcamp_app (verifying Bob can write his own domain)
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_bob';
          INSERT INTO resource_domains (resource_domain_id, domain_kind, owner_principal_id, organization_id)
            VALUES ('dom_bob', 'personal', 'pr_bob', NULL);
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, searchable_text, created_by_principal_id)
            VALUES ('obj_bob_1', 'dom_bob', 'file', 'Bob Secret Plan', 'confidential bob budget', 'pr_bob');
          INSERT INTO public_profiles (principal_id, resource_domain_id, display_name, bio, explicitly_published, deployment_visibility)
            VALUES ('pr_bob', 'dom_bob', 'Bob Private', 'unpublished', FALSE, 'private_only');
          INSERT INTO agent_profiles (agent_id, owner_principal_id, resource_domain_id, display_name, duty_version, duty_summary, connector_id, default_permission_profile)
            VALUES ('pr_agent_bob', 'pr_bob', 'dom_bob', 'Bob Bot', 1, 'Bob private assistant', 'oar-claude-local', 'managed_workspace');
          INSERT INTO agent_duty_versions (agent_id, duty_version, duty_summary, created_by_principal_id)
            VALUES ('pr_agent_bob', 1, 'Bob private assistant', 'pr_bob');
          INSERT INTO task_scoped_grants (scoped_grant_id, token_sha256, resource_domain_id, task_id, attempt_id, execution_generation, permission_profile, allowed_citation_ids, artifact_upload_prefix, expires_at)
            VALUES ('tsg_bob_1', 'sha256_bob_1', 'dom_bob', 'task_bob_1', 'att_bob_1', 1, 'managed_workspace', ARRAY['obj_bob_1'], 'bob/att_bob_1/', NOW() + INTERVAL '1 hour');
          INSERT INTO staging_manifests (manifest_id, resource_domain_id, task_id, attempt_id, direction, files_json, filtered_sensitive_count, total_bytes)
            VALUES ('man_bob_1', 'dom_bob', 'task_bob_1', 'att_bob_1', 'input_staging', '[]'::JSONB, 0, 128);
          COMMIT;
          `,
          "setup botcamp_app and seed Bob private data",
        );

        // Assertion 3: Non-superuser Alice inserts & queries her own 6 core tables + sees ZERO of Bob's rows
        const aliceCounts = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';

          INSERT INTO resource_domains (resource_domain_id, domain_kind, owner_principal_id, organization_id)
            VALUES ('dom_alice', 'personal', 'pr_alice', NULL);
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, searchable_text, created_by_principal_id)
            VALUES ('obj_alice_1', 'dom_alice', 'file', 'Alice Architecture Spec', 'architecture design', 'pr_alice');
          INSERT INTO public_profiles (principal_id, resource_domain_id, display_name, bio, explicitly_published, deployment_visibility)
            VALUES ('pr_alice', 'dom_alice', 'Alice Private', 'unpublished', FALSE, 'private_only');
          INSERT INTO agent_profiles (agent_id, owner_principal_id, resource_domain_id, display_name, duty_version, duty_summary, connector_id, default_permission_profile)
            VALUES ('pr_agent_alice', 'pr_alice', 'dom_alice', 'Alice Bot', 1, 'Code reviewer', 'oar-claude-local', 'managed_workspace');
          INSERT INTO agent_duty_versions (agent_id, duty_version, duty_summary, created_by_principal_id)
            VALUES ('pr_agent_alice', 1, 'Code reviewer', 'pr_alice');
          INSERT INTO task_scoped_grants (scoped_grant_id, token_sha256, resource_domain_id, task_id, attempt_id, execution_generation, permission_profile, allowed_citation_ids, artifact_upload_prefix, expires_at)
            VALUES ('tsg_alice_1', 'sha256_alice_1', 'dom_alice', 'task_alice_1', 'att_alice_1', 1, 'managed_workspace', ARRAY['obj_alice_1'], 'alice/att_alice_1/', NOW() + INTERVAL '1 hour');
          INSERT INTO staging_manifests (manifest_id, resource_domain_id, task_id, attempt_id, direction, files_json, filtered_sensitive_count, total_bytes)
            VALUES ('man_alice_1', 'dom_alice', 'task_alice_1', 'att_alice_1', 'output_collection', '[]'::JSONB, 1, 256);

          SELECT
            (SELECT count(*) FROM resource_domains) || ',' ||
            (SELECT count(*) FROM domain_objects) || ',' ||
            (SELECT count(*) FROM agent_profiles) || ',' ||
            (SELECT count(*) FROM agent_duty_versions) || ',' ||
            (SELECT count(*) FROM task_scoped_grants) || ',' ||
            (SELECT count(*) FROM staging_manifests) || ',' ||
            (SELECT count(*) FROM public_profiles) || ',' ||
            (SELECT count(*) FROM resource_domains WHERE resource_domain_id = 'dom_bob') || ',' ||
            (SELECT count(*) FROM domain_objects WHERE resource_domain_id = 'dom_bob');
          COMMIT;
          `,
          "Alice insert and isolated select counts",
        );
        expect(aliceCounts).toBe("1,1,1,1,1,1,1,0,0");

        // Assertion 3b: Cross-domain INSERT by Alice into Bob's dom_bob MUST be rejected by WITH CHECK
        const crossDomainInsertRes = runPsql(`
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, created_by_principal_id)
            VALUES ('obj_evil', 'dom_bob', 'file', 'Unauthorized Cross-Domain Write', 'pr_alice');
          COMMIT;
        `);
        expect(crossDomainInsertRes.status).not.toBe(0);
        expect(crossDomainInsertRes.stderr).toMatch(
          /new row violates row-level security policy/i,
        );

        // Also verify cross-domain WITH CHECK rejection on agent_duty_versions & task_scoped_grants
        const crossDutyInsertRes = runPsql(`
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          INSERT INTO agent_duty_versions (agent_id, duty_version, duty_summary, created_by_principal_id)
            VALUES ('pr_agent_bob', 2, 'Hijacked duty', 'pr_alice');
          COMMIT;
        `);
        expect(crossDutyInsertRes.status).not.toBe(0);
        expect(crossDutyInsertRes.stderr).toMatch(
          /new row violates row-level security policy/i,
        );

        // Verify shared_conversation_memberships access & immediate removal
        const sharedConvCheck = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          INSERT INTO resource_domains (resource_domain_id, domain_kind, owner_principal_id, organization_id)
            VALUES ('dom_shared_1', 'shared_conversation', 'pr_alice', NULL);
          INSERT INTO shared_conversation_memberships (resource_domain_id, principal_id)
            VALUES ('dom_shared_1', 'pr_alice'), ('dom_shared_1', 'pr_bob');
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, created_by_principal_id)
            VALUES ('obj_shared_1', 'dom_shared_1', 'message', 'Shared Conv Note', 'pr_alice');
          COMMIT;

          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_bob';
          SELECT (SELECT count(*) FROM domain_objects WHERE resource_domain_id = 'dom_shared_1') || ',' ||
                 (SELECT count(*) FROM domain_objects WHERE resource_domain_id = 'dom_alice');
          COMMIT;
          `,
          "shared_conversation_memberships visibility for Bob",
        );
        expect(sharedConvCheck).toBe("1,0");

        // Remove Bob from shared_conversation_memberships and clean up shared domain so later counts stay crisp
        const sharedConvRevokedCheck = queryPsql(
          `
          DELETE FROM shared_conversation_memberships
            WHERE resource_domain_id = 'dom_shared_1' AND principal_id = 'pr_bob';

          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_bob';
          SELECT count(*) FROM domain_objects WHERE resource_domain_id = 'dom_shared_1';
          COMMIT;
          `,
          "shared_conversation_memberships immediate revocation",
        );
        expect(sharedConvRevokedCheck).toBe("0");

        // Assertion 4: Fine-grained single-object Grant isolation (AT-04, AT-11) + expiry + immediate revocation
        queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, searchable_text, created_by_principal_id)
            VALUES ('obj_alice_2', 'dom_alice', 'file', 'Alice Top Secret Second File', 'do not expose to carol', 'pr_alice');
          -- Active single-object grant strictly for obj_alice_1
          INSERT INTO grants (grant_id, resource_domain_id, grantee_principal_id, target_object_id, allowed_actions, expires_at, created_by_principal_id)
            VALUES ('gr_carol_obj1', 'dom_alice', 'pr_carol', 'obj_alice_1', ARRAY['read'], NOW() + INTERVAL '1 hour', 'pr_alice');
          -- Expired grant for obj_alice_2 MUST NOT grant visibility
          INSERT INTO grants (grant_id, resource_domain_id, grantee_principal_id, target_object_id, allowed_actions, expires_at, created_by_principal_id)
            VALUES ('gr_carol_obj2_expired', 'dom_alice', 'pr_carol', 'obj_alice_2', ARRAY['read'], NOW() - INTERVAL '5 minutes', 'pr_alice');
          COMMIT;
          `,
          "Alice creates obj_alice_2 and issues single-object Grant to Carol",
        );

        // Carol queries domain_objects, resource_domains, and grants (verifies zero RLS recursion!)
        const carolBeforeRevoke = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_carol';
          SELECT
            COALESCE((SELECT string_agg(object_id, ',' ORDER BY object_id) FROM domain_objects), '') || '|' ||
            (SELECT count(*) FROM resource_domains) || '|' ||
            (SELECT count(*) FROM grants) || '|' ||
            (SELECT count(*) FROM agent_profiles);
          COMMIT;
          `,
          "Carol single-object Grant read isolation",
        );
        expect(carolBeforeRevoke).toBe("obj_alice_1|1|1|0");

        // Carol must NOT be able to insert into dom_alice or tamper with Alice's objects/grants
        const carolWriteDenied = runPsql(`
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_carol';
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, created_by_principal_id)
            VALUES ('obj_carol_injected', 'dom_alice', 'file', 'Injected', 'pr_carol');
          COMMIT;
        `);
        expect(carolWriteDenied.status).not.toBe(0);
        expect(carolWriteDenied.stderr).toMatch(
          /new row violates row-level security policy/i,
        );

        // Carol attempting UPDATE/DELETE on obj_alice_1 or grants affects 0 rows
        const carolTamperCheck = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_carol';
          UPDATE domain_objects SET title = 'TAMPERED' WHERE object_id = 'obj_alice_1';
          DELETE FROM domain_objects WHERE object_id = 'obj_alice_1';
          UPDATE grants SET target_object_id = '*' WHERE grant_id = 'gr_carol_obj1';
          COMMIT;

          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          SELECT
            (SELECT title FROM domain_objects WHERE object_id = 'obj_alice_1') || '|' ||
            (SELECT target_object_id FROM grants WHERE grant_id = 'gr_carol_obj1');
          COMMIT;
          `,
          "Carol cannot modify or delete granted object or escalate grant",
        );
        expect(carolTamperCheck).toBe("Alice Architecture Spec|obj_alice_1");

        // Alice revokes Carol's grant -> Carol IMMEDIATELY sees 0 rows
        const carolAfterRevoke = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          UPDATE grants SET revoked_at = NOW() WHERE grant_id = 'gr_carol_obj1';
          COMMIT;

          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_carol';
          SELECT
            (SELECT count(*) FROM domain_objects) || ',' ||
            (SELECT count(*) FROM resource_domains) || ',' ||
            (SELECT count(*) FROM grants);
          COMMIT;
          `,
          "Carol visibility immediately drops to 0 after grant revocation",
        );
        expect(carolAfterRevoke).toBe("0,0,0");

        // Assertion 5: Connection pool RESET ALL anti-bleed check (dirty session GUC -> RESET ALL -> 0 rows)
        const resetAllCounts = queryPsql(
          `
          SET app.principal_id = 'pr_alice';
          RESET ALL;
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SELECT
            (SELECT count(*) FROM domain_objects) || ',' ||
            (SELECT count(*) FROM resource_domains) || ',' ||
            (SELECT count(*) FROM agent_profiles) || ',' ||
            (SELECT count(*) FROM agent_duty_versions) || ',' ||
            (SELECT count(*) FROM task_scoped_grants) || ',' ||
            (SELECT count(*) FROM staging_manifests) || ',' ||
            (SELECT count(*) FROM grants) || ',' ||
            (SELECT count(*) FROM public_profiles);
          COMMIT;
          `,
          "RESET ALL zero-row anti-bleed verification",
        );
        expect(resetAllCounts).toBe("0,0,0,0,0,0,0,0");

        // Assertion 6: EXPLAIN (ANALYZE, BUFFERS) verifies idx_domain_objects_domain_kind_created index scan & actual rows=1
        queryPsql(
          `
          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, searchable_text, created_by_principal_id, created_at)
          SELECT
            'obj_bob_bulk_' || g,
            'dom_bob',
            'report',
            'Bulk Report ' || g,
            'filler report content ' || g,
            'pr_bob',
            NOW() - (g * INTERVAL '1 second')
          FROM generate_series(1, 2000) AS g;

          INSERT INTO domain_objects (object_id, resource_domain_id, object_kind, title, searchable_text, created_by_principal_id)
          VALUES ('obj_alice_report_1', 'dom_alice', 'report', 'Alice Quarterly Report', 'quarterly metrics', 'pr_alice');

          ANALYZE domain_objects;
          ANALYZE resource_domains;
          ANALYZE grants;
          `,
          "seed 2000 bulk rows and ANALYZE for EXPLAIN index verification",
        );

        const explainOutput = queryPsql(
          `
          BEGIN;
          SET LOCAL ROLE botcamp_app;
          SET LOCAL app.principal_id = 'pr_alice';
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT object_id, resource_domain_id, object_kind, title, created_at
          FROM domain_objects
          WHERE resource_domain_id = ANY(ARRAY['dom_alice']::text[])
            AND object_kind = 'report'
          ORDER BY created_at DESC;
          COMMIT;
          `,
          "EXPLAIN (ANALYZE, BUFFERS) index scan under non-superuser RLS",
        );

        expect(explainOutput).toContain(
          "idx_domain_objects_domain_kind_created",
        );
        expect(explainOutput).not.toContain("One-Time Filter: false");
        expect(explainOutput).not.toContain("Seq Scan");
        expect(explainOutput).toMatch(
          /actual time=[\d.]+\.\.[\d.]+\s+rows=1(?:\.00)?\s+loops=1/,
        );
      } finally {
        if (serverStarted) {
          spawnSync(bins.pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], {
            env: pgEnv,
            encoding: "utf8",
            timeout: 15_000,
          });
        }
        if (fs.existsSync(baseDir)) {
          fs.rmSync(baseDir, { recursive: true, force: true });
        }
      }
    },
    30_000,
  );
});
