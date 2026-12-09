import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  BotCampApiGateway,
  type PlatformRunnerStatusView,
  type PlatformStorageBackendMetadata,
  type RunnerBotJobView,
} from "../services/api/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  LocalBotJobWorker,
  buildSanitizedSubprocessEnv,
} from "../apps/runner/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATION_001 = path.join(
  REPO_ROOT,
  "services/api/migrations/001_governance_and_rls.sql",
);
const MIGRATION_002 = path.join(
  REPO_ROOT,
  "services/api/migrations/002_agent_profiles_and_data_plane_v07.sql",
);
const MIGRATION_003 = path.join(
  REPO_ROOT,
  "services/api/migrations/003_platform_v09_dual_mode.sql",
);

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

afterEach(() => {
  while (activeGateways.length > 0) {
    activeGateways.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface RecordedBridgeCall {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
}

function createGatewayBridgeFetch(
  gateway: BotCampApiGateway,
  recorded?: RecordedBridgeCall[],
  interceptor?: (
    reqPath: string,
    method: string,
    headers: Record<string, string>,
  ) => Response | null,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl, "http://127.0.0.1:4020");
    const method = (init?.method ?? "GET").toUpperCase() as
      | "GET"
      | "POST"
      | "PATCH"
      | "PUT"
      | "DELETE";

    const headers: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) {
          headers[k.toLowerCase()] = v;
        }
      } else {
        for (const [k, v] of Object.entries(init.headers)) {
          if (typeof v === "string") {
            headers[k.toLowerCase()] = v;
          }
        }
      }
    }

    const reqPath = `${parsed.pathname}${parsed.search}`;
    recorded?.push(Object.freeze({ method, path: reqPath, headers: { ...headers } }));

    if (interceptor) {
      const intercepted = interceptor(reqPath, method, headers);
      if (intercepted !== null) {
        return intercepted;
      }
    }

    let parsedBody: unknown = undefined;
    if (typeof init?.body === "string" && init.body.trim().length > 0) {
      parsedBody = JSON.parse(init.body) as unknown;
    }

    const res = await gateway.dispatch({
      method,
      path: reqPath,
      headers,
      body: parsedBody,
    });
    return new Response(
      typeof res.body === "string" ? res.body : JSON.stringify(res.body),
      {
        status: res.status,
        headers: {
          "content-type": res.contentType ?? "application/json; charset=utf-8",
        },
      },
    );
  }) as typeof fetch;
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/--[^\n\r]*/g, "");
}

interface PostgresBinaries {
  readonly initdb: string;
  readonly pgCtl: string;
  readonly createdb: string;
  readonly psql: string;
}

function discoverPostgresBinaries(): PostgresBinaries | null {
  const candidates = [
    "/opt/homebrew/opt/postgresql@17/bin",
    "/usr/local/opt/postgresql@17/bin",
    "/usr/lib/postgresql/17/bin",
    ...(process.env["PATH"] ?? "").split(path.delimiter),
  ];
  for (const dir of candidates) {
    if (!dir) {
      continue;
    }
    const initdb = path.join(dir, "initdb");
    const pgCtl = path.join(dir, "pg_ctl");
    const createdb = path.join(dir, "createdb");
    const psql = path.join(dir, "psql");
    if (
      fs.existsSync(initdb) &&
      fs.existsSync(pgCtl) &&
      fs.existsSync(createdb) &&
      fs.existsSync(psql)
    ) {
      return { initdb, pgCtl, createdb, psql };
    }
  }
  return null;
}

function assertProcessOk(res: SpawnSyncReturns<string>, label: string): string {
  if (res.status !== 0) {
    throw new Error(
      `${label} failed (code ${String(res.status)}):\nSTDOUT:\n${res.stdout ?? ""}\nSTDERR:\n${res.stderr ?? ""}`,
    );
  }
  return (res.stdout ?? "").trim();
}

function isSandboxShmgetFailure(output: string): boolean {
  return /shmget|could not create shared memory segment|Operation not permitted/i.test(
    output,
  );
}

describe("BotCamp v0.9 Step N5 — Task-Scoped Grant Data Plane (AT-34) & Dual-Mode Storage Contract", () => {
  it("enforces dual-tier credential isolation, strips raw upload bytes from /claim, stores hash-only grants in SQLite, and blocks all cross-tier misuse (AT-34)", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-v09-step5-at34-"));
    tempDirs.push(tmpBase);
    const dbPath = path.join(tmpBase, "platform.sqlite");
    const devCred = "bcc_v09_step5_device_cred_01";

    const gateway = new BotCampApiGateway({
      platformDbPath: dbPath,
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_step5_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    // Register runner heartbeat so local_oar jobs enqueue cleanly
    await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": devCred },
      body: {
        paused_locally: false,
        runtime_inspections: [
          {
            connector_id: "oar-antigravity-local",
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: false,
            permission_boundary_note: "isolated test",
            adapter_version: "0.2.0",
            runtime_version: "test",
            observed_at: new Date().toISOString(),
          },
        ],
      },
    });

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // Create a private thread for Alice + @agy_coder, and a separate private thread for Bob
    const aliceThreadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Alice Private Design Room",
        member_handles: ["agy_coder"],
      },
    });
    expect(aliceThreadRes.status).toBe(201);
    const aliceThreadId = (aliceThreadRes.body as { thread: { thread_id: string } })
      .thread.thread_id;

    const bobThreadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: bobHeaders,
      body: {
        thread_kind: "group",
        title: "Bob Secret Vault",
        member_handles: ["agy_coder"],
      },
    });
    expect(bobThreadRes.status).toBe(201);
    const bobThreadId = (bobThreadRes.body as { thread: { thread_id: string } })
      .thread.thread_id;

    // Upload authorized file A in Alice's thread & unrelated file B in Bob's thread
    const specContent = "# Confidential Spec\nToken isolation test payload ALPHA-9981.\n";
    const specB64 = Buffer.from(specContent, "utf8").toString("base64");
    const specSha256 = createHash("sha256").update(specContent, "utf8").digest("hex");

    const uploadARes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "spec.md",
        mime_type: "text/markdown",
        thread_id: aliceThreadId,
        content_base64: specB64,
      },
    });
    expect(uploadARes.status).toBe(201);
    const uploadA = (uploadARes.body as { upload: { upload_id: string; sha256: string } })
      .upload;
    expect(uploadA.sha256).toBe(specSha256);

    const bobSecretB64 = Buffer.from("BOB_TOP_SECRET_9999", "utf8").toString("base64");
    const uploadBRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: bobHeaders,
      body: {
        filename: "bob-secret.txt",
        mime_type: "text/plain",
        thread_id: bobThreadId,
        content_base64: bobSecretB64,
      },
    });
    expect(uploadBRes.status).toBe(201);
    const uploadBId = (uploadBRes.body as { upload: { upload_id: string } }).upload
      .upload_id;

    // Alice sends a message attaching uploadA and mentioning @agy_coder
    const msgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${aliceThreadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "@agy_coder 请审阅附件 spec.md 并给出结论",
        attachments: [
          { kind: "file", title: "spec.md", upload_id: uploadA.upload_id },
        ],
      },
    });
    expect(msgRes.status).toBe(201);
    await gateway.botOrchestrator.waitForIdle();

    // Runner claims job with DeviceControlCredential
    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimedJob = (claimRes.body as { job: RunnerBotJobView | null }).job;
    expect(claimedJob).not.toBeNull();
    if (!claimedJob) {
      throw new Error("Expected claimed job");
    }

    // 1. /claim returns task_grant_token (`bc_pgrant_*`) + metadata-only input_file_manifests (ZERO inline file bytes!)
    const grantToken = claimedJob.task_grant_token ?? "";
    expect(grantToken.startsWith("bc_pgrant_")).toBe(true);
    expect(claimedJob.input_file_manifests).toHaveLength(1);
    const manifestItem = claimedJob.input_file_manifests?.[0];
    expect(manifestItem?.upload_id).toBe(uploadA.upload_id);
    expect(manifestItem?.relative_path).toBe("spec.md");
    expect(manifestItem?.sha256).toBe(specSha256);
    expect(manifestItem?.inline_data_base64).toBeUndefined();
    // Raw upload base64 must NOT appear anywhere in /claim response payload!
    expect(JSON.stringify(claimRes.body)).not.toContain(specB64);

    // 2. SQLite `platform_task_scoped_grants` persists ONLY sha256(token) — ZERO plaintext on disk!
    const inspectDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const grantRows = inspectDb
        .prepare(
          "SELECT grant_id, job_id, token_sha256, allowed_upload_ids_json, revoked_at FROM platform_task_scoped_grants WHERE job_id = ?",
        )
        .all(claimedJob.job_id) as {
        readonly grant_id: string;
        readonly job_id: string;
        readonly token_sha256: string;
        readonly allowed_upload_ids_json: string;
        readonly revoked_at: string | null;
      }[];
      expect(grantRows).toHaveLength(1);
      const expectedSha = createHash("sha256").update(grantToken, "utf8").digest("hex");
      expect(grantRows[0]?.token_sha256).toBe(expectedSha);
      expect(grantRows[0]?.revoked_at).toBeNull();
      expect(JSON.stringify(grantRows)).not.toContain(grantToken);
    } finally {
      inspectDb.close();
    }

    // 3. DeviceControlCredential ALONE on data-plane input download -> 403 FORBIDDEN
    const devCredOnlyInput = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${claimedJob.job_id}/inputs/${uploadA.upload_id}`,
      headers: { "x-device-credential": devCred },
    });
    expect(devCredOnlyInput.status).toBe(403);

    // Mixing x-device-credential WITH x-task-grant-token on data-plane input download -> 403 FORBIDDEN
    const mixedHeadersInput = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${claimedJob.job_id}/inputs/${uploadA.upload_id}`,
      headers: {
        "x-device-credential": devCred,
        "x-task-grant-token": grantToken,
      },
    });
    expect(mixedHeadersInput.status).toBe(403);

    // 4. Unauthorized upload_id (Bob's uploadB) using Alice's valid grant -> 403 FORBIDDEN
    const crossUploadInput = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${claimedJob.job_id}/inputs/${uploadBId}`,
      headers: { "x-task-grant-token": grantToken },
    });
    expect(crossUploadInput.status).toBe(403);

    // Wrong jobId using valid grant -> 403 FORBIDDEN
    const wrongJobInput = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/rjob_wrong_job_999/inputs/${uploadA.upload_id}`,
      headers: { "x-task-grant-token": grantToken },
    });
    expect(wrongJobInput.status).toBe(403);

    // 5. Task-scoped grant token hitting ANY /v1/platform/* or control-plane endpoint -> 403 FORBIDDEN
    const grantOnThreadsBearer = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/threads",
      headers: { authorization: `Bearer ${grantToken}` },
    });
    expect(grantOnThreadsBearer.status).toBe(403);

    const grantOnSearchHeader = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/search?q=spec",
      headers: { "x-task-grant-token": grantToken },
    });
    expect(grantOnSearchHeader.status).toBe(403);

    const grantOnUploadQuery = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/uploads/${uploadA.upload_id}/raw?token=${encodeURIComponent(grantToken)}`,
    });
    expect(grantOnUploadQuery.status).toBe(403);

    const grantOnHeartbeat = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { authorization: `Bearer ${grantToken}` },
      body: {},
    });
    expect(grantOnHeartbeat.status).toBe(403);

    // 6. Completing a job that has an issued grant WITHOUT x-task-grant-token -> 403 FORBIDDEN
    const completeWithoutGrant = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimedJob.job_id}/complete`,
      headers: { "x-device-credential": devCred },
      body: { assistant_text: "Forged completion without grant" },
    });
    expect(completeWithoutGrant.status).toBe(403);

    // 7. Legitimate scoped input download with x-task-grant-token ONLY -> 200 OK + exact content/sha256
    const validInputRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${claimedJob.job_id}/inputs/${uploadA.upload_id}`,
      headers: { "x-task-grant-token": grantToken },
    });
    expect(validInputRes.status).toBe(200);
    const downloaded = validInputRes.body as {
      readonly upload_id: string;
      readonly sha256: string;
      readonly content_base64: string;
    };
    expect(downloaded.upload_id).toBe(uploadA.upload_id);
    expect(downloaded.sha256).toBe(specSha256);
    expect(Buffer.from(downloaded.content_base64, "base64").toString("utf8")).toBe(
      specContent,
    );

    // 8. Expired grant verification fails with 403
    expect(() =>
      gateway.platformStore.verifyTaskScopedGrant({
        rawToken: grantToken,
        expectedJobId: claimedJob.job_id,
        requiredUploadId: uploadA.upload_id,
        nowMs: Date.now() + 20 * 60 * 1000,
      }),
    ).toThrow(/expired/i);
  });

  it("verifies LocalBotJobWorker scoped download + SHA-256 tamper guard + env sanitization + instant revocation on complete, emergency_stop, and retract", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-v09-step5-worker-"));
    tempDirs.push(tmpBase);
    const workspacesDir = path.join(tmpBase, "workspaces");
    const devCred = "bcc_v09_step5_worker_cred_02";

    // Direct unit check on buildSanitizedSubprocessEnv
    const sanitizedDirect = buildSanitizedSubprocessEnv({
      PATH: "/usr/local/bin:/usr/bin",
      SAFE_FLAG: "keep_me",
      BOTCAMP_DEVICE_CREDENTIAL: devCred,
      BOTCAMP_DEV_DEVICE_CREDENTIAL: "bcc_dev_leak",
      BOTCAMP_TASK_GRANT_TOKEN: "bc_pgrant_leak",
      BOTCAMP_RUNNER_LOCAL_TOKEN: "runner_local_leak",
      OPENAI_API_KEY: "sk-openai-leak",
      ANTHROPIC_API_KEY: "sk-ant-leak",
      CUSTOM_API_KEY: "custom-leak",
    });
    expect(sanitizedDirect["PATH"]).toBe("/usr/local/bin:/usr/bin");
    expect(sanitizedDirect["SAFE_FLAG"]).toBe("keep_me");
    expect(sanitizedDirect["BOTCAMP_DEVICE_CREDENTIAL"]).toBeUndefined();
    expect(sanitizedDirect["BOTCAMP_DEV_DEVICE_CREDENTIAL"]).toBeUndefined();
    expect(sanitizedDirect["BOTCAMP_TASK_GRANT_TOKEN"]).toBeUndefined();
    expect(sanitizedDirect["BOTCAMP_RUNNER_LOCAL_TOKEN"]).toBeUndefined();
    expect(sanitizedDirect["OPENAI_API_KEY"]).toBeUndefined();
    expect(sanitizedDirect["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(sanitizedDirect["CUSTOM_API_KEY"]).toBeUndefined();
    expect("BOTCAMP_DEVICE_CREDENTIAL" in sanitizedDirect).toBe(false);

    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_v09_step5_worker",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": devCred },
      body: {
        paused_locally: false,
        runtime_inspections: [
          {
            connector_id: "oar-antigravity-local",
            state: "available",
            runtime_installed: true,
            authenticated: true,
            model_ready: true,
            device_online: true,
            os_sandbox_enforced: false,
            permission_boundary_note: "isolated test",
            adapter_version: "0.2.0",
            runtime_version: "test",
            observed_at: new Date().toISOString(),
          },
        ],
      },
    });

    const aliceHeaders = { "x-actor-handle": "alice" };
    const threadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Worker Scoped Input Loop",
        member_handles: ["agy_coder"],
      },
    });
    const threadId = (threadRes.body as { thread: { thread_id: string } }).thread
      .thread_id;

    // ── A. Normal Worker flow: scoped download, read-only mount, env hygiene, burn-after-complete
    const fileText = "line1: hello scoped grant\nline2: verified sha256\n";
    const uploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "notes.md",
        mime_type: "text/markdown",
        thread_id: threadId,
        content_base64: Buffer.from(fileText, "utf8").toString("base64"),
      },
    });
    expect(uploadRes.status).toBe(201);
    const uploadId = (uploadRes.body as { upload: { upload_id: string } }).upload
      .upload_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "@agy_coder 读取 notes.md 并回报内容",
        attachments: [{ kind: "file", title: "notes.md", upload_id: uploadId }],
      },
    });
    await gateway.botOrchestrator.waitForIdle();

    const bridgeCalls: RecordedBridgeCall[] = [];
    let observedInputContent = "";
    let observedInputMode = 0;
    let observedEnv: Readonly<Record<string, string>> | undefined;

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      env: {
        PATH: process.env["PATH"] ?? "/usr/bin:/bin",
        BOTCAMP_DEVICE_CREDENTIAL: devCred,
        BOTCAMP_TASK_GRANT_TOKEN: "bc_pgrant_must_be_stripped",
        OPENAI_API_KEY: "sk-must-not-reach-oar",
        SAFE_WORKER_TAG: "v09_ok",
      },
      fetchImpl: createGatewayBridgeFetch(gateway, bridgeCalls),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          onTurn({ cwd, env }) {
            observedEnv = env;
            const mountedPath = path.join(cwd, "..", "inputs", "notes.md");
            observedInputContent = fs.readFileSync(mountedPath, "utf8");
            observedInputMode = fs.statSync(mountedPath).mode;
            return "已安全读取并校验 notes.md。";
          },
        }),
      },
    });

    const outcome = await worker.pollOnce();
    expect(outcome.claimed).toBe(true);
    expect(outcome.status).toBe("completed");
    expect(outcome.jobId).not.toBeNull();
    const completedJobId = outcome.jobId as string;

    // Verify input file was mounted read-only (0o444 -> no write bits) with exact bytes
    expect(observedInputContent).toBe(fileText);
    expect(observedInputMode & 0o222).toBe(0);

    // Verify OAR subprocess env had ZERO BotCamp/API credentials
    expect(observedEnv).toBeDefined();
    expect(observedEnv?.["SAFE_WORKER_TAG"]).toBe("v09_ok");
    expect(observedEnv?.["BOTCAMP_DEVICE_CREDENTIAL"]).toBeUndefined();
    expect(observedEnv?.["BOTCAMP_TASK_GRANT_TOKEN"]).toBeUndefined();
    expect(observedEnv?.["OPENAI_API_KEY"]).toBeUndefined();

    // Verify Worker called GET /inputs/:uploadId WITH x-task-grant-token and WITHOUT x-device-credential
    const inputFetchCall = bridgeCalls.find((c) =>
      c.path.startsWith(`/v1/runner/jobs/${completedJobId}/inputs/`),
    );
    expect(inputFetchCall).toBeDefined();
    expect(inputFetchCall?.headers["x-device-credential"]).toBeUndefined();
    const usedGrantToken = inputFetchCall?.headers["x-task-grant-token"] ?? "";
    expect(usedGrantToken.startsWith("bc_pgrant_")).toBe(true);

    // Verify Worker sent x-task-grant-token on /complete
    const completeCall = bridgeCalls.find(
      (c) => c.path === `/v1/runner/jobs/${completedJobId}/complete`,
    );
    expect(completeCall?.headers["x-task-grant-token"]).toBe(usedGrantToken);

    // Verify token is burned IMMEDIATELY after /complete (revoked_at set, replay returns 403!)
    const grantsAfterComplete =
      gateway.platformStore.listTaskScopedGrantsForJob(completedJobId);
    expect(grantsAfterComplete).toHaveLength(1);
    expect(grantsAfterComplete[0]?.revoked_at).not.toBeNull();

    const replayInputAfterComplete = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${completedJobId}/inputs/${uploadId}`,
      headers: { "x-task-grant-token": usedGrantToken },
    });
    expect(replayInputAfterComplete.status).toBe(403);

    const replayCompleteAfterComplete = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${completedJobId}/complete`,
      headers: {
        "x-device-credential": devCred,
        "x-task-grant-token": usedGrantToken,
      },
      body: { assistant_text: "replay attempt" },
    });
    expect(replayCompleteAfterComplete.status).toBe(403);

    // ── B. SHA-256 tamper protection: corrupted download bytes fail job before OAR runs
    const tamperUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "integrity.txt",
        mime_type: "text/plain",
        thread_id: threadId,
        content_base64: Buffer.from("ORIGINAL_INTACT_BYTES", "utf8").toString("base64"),
      },
    });
    const tamperUploadId = (tamperUploadRes.body as { upload: { upload_id: string } })
      .upload.upload_id;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "@agy_coder 检验 integrity.txt",
        attachments: [
          { kind: "file", title: "integrity.txt", upload_id: tamperUploadId },
        ],
      },
    });
    await gateway.botOrchestrator.waitForIdle();

    let tamperTurnRan = false;
    const tamperWorker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: devCred,
      workspacesBaseDir: workspacesDir,
      fetchImpl: createGatewayBridgeFetch(gateway, undefined, (reqPath) => {
        if (reqPath.includes(`/inputs/${tamperUploadId}`)) {
          // Same byte length as ORIGINAL_INTACT_BYTES (21 bytes), tampered content!
          return new Response(
            JSON.stringify({
              upload_id: tamperUploadId,
              filename: "integrity.txt",
              mime_type: "text/plain",
              byte_length: 21,
              sha256: "0000",
              content_base64: Buffer.from("TAMPERED_EVIL_PAYLOAD", "utf8").toString(
                "base64",
              ),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return null;
      }),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          onTurn() {
            tamperTurnRan = true;
            return "should never run";
          },
        }),
      },
    });
    const tamperOutcome = await tamperWorker.pollOnce();
    expect(tamperOutcome.status).toBe("failed");
    expect(tamperOutcome.errorMessage).toMatch(/SHA-256/i);
    expect(tamperTurnRan).toBe(false);

    // ── C. Instant revocation on `emergency_stop`
    const stopUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "stop-test.txt",
        mime_type: "text/plain",
        thread_id: threadId,
        content_base64: Buffer.from("stop-case-content", "utf8").toString("base64"),
      },
    });
    const stopUploadId = (stopUploadRes.body as { upload: { upload_id: string } }).upload
      .upload_id;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "@agy_coder 分析 stop-test.txt",
        attachments: [
          { kind: "file", title: "stop-test.txt", upload_id: stopUploadId },
        ],
      },
    });
    await gateway.botOrchestrator.waitForIdle();

    const claimStopRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    const stopJob = (claimStopRes.body as { job: RunnerBotJobView }).job;
    const stopToken = stopJob.task_grant_token ?? "";
    expect(stopToken.startsWith("bc_pgrant_")).toBe(true);

    // Valid BEFORE emergency_stop
    const beforeStopFetch = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${stopJob.job_id}/inputs/${stopUploadId}`,
      headers: { "x-task-grant-token": stopToken },
    });
    expect(beforeStopFetch.status).toBe(200);

    // Trigger global emergency_stop
    const emergencyRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: aliceHeaders,
      body: { action: "emergency_stop", reason: "step5 grant revocation drill" },
    });
    expect(emergencyRes.status).toBe(200);

    // Token is IMMEDIATELY revoked -> 403!
    const afterStopFetch = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${stopJob.job_id}/inputs/${stopUploadId}`,
      headers: { "x-task-grant-token": stopToken },
    });
    expect(afterStopFetch.status).toBe(403);

    // ── D. Instant revocation on `retractMessage` (physical upload erasure invalidates unexpired grant)
    const retractUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "retract-me.md",
        mime_type: "text/markdown",
        thread_id: threadId,
        content_base64: Buffer.from("retractable-secret", "utf8").toString("base64"),
      },
    });
    const retractUploadId = (
      retractUploadRes.body as { upload: { upload_id: string } }
    ).upload.upload_id;

    const retractMsgRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "@agy_coder 查看 retract-me.md",
        attachments: [
          { kind: "file", title: "retract-me.md", upload_id: retractUploadId },
        ],
      },
    });
    const retractMsgId = (
      retractMsgRes.body as { message: { message_id: string } }
    ).message.message_id;
    await gateway.botOrchestrator.waitForIdle();

    const claimRetractRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    const retractJob = (claimRetractRes.body as { job: RunnerBotJobView }).job;
    const retractToken = retractJob.task_grant_token ?? "";
    expect(retractToken.startsWith("bc_pgrant_")).toBe(true);

    // Accessible BEFORE retract
    const beforeRetractFetch = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${retractJob.job_id}/inputs/${retractUploadId}`,
      headers: { "x-task-grant-token": retractToken },
    });
    expect(beforeRetractFetch.status).toBe(200);

    // Retract the message (physically erases upload + removes upload_id from active grants)
    const doRetract = await gateway.dispatch({
      method: "DELETE",
      path: `/v1/platform/im/messages/${retractMsgId}`,
      headers: aliceHeaders,
    });
    expect(doRetract.status).toBe(200);

    // Even though grant TTL is still 15 min, downloading the retracted upload IMMEDIATELY fails (403/404)
    const afterRetractFetch = await gateway.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${retractJob.job_id}/inputs/${retractUploadId}`,
      headers: { "x-task-grant-token": retractToken },
    });
    expect([403, 404]).toContain(afterRetractFetch.status);
  });

  it("exposes storage_backend metadata on /healthz & /v1/platform/runner/status and validates PostgreSQL 17 003 dual-mode RLS migration", async () => {
    // 1. Verify storage_backend self-description on file-backed SQLite (WAL enabled)
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-v09-step5-storage-"));
    tempDirs.push(tmpBase);
    const dbPath = path.join(tmpBase, "wal-check.sqlite");

    const gateway = new BotCampApiGateway({
      platformDbPath: dbPath,
    });
    activeGateways.push(gateway);

    const healthzRes = await gateway.dispatch({
      method: "GET",
      path: "/healthz",
    });
    expect(healthzRes.status).toBe(200);
    const healthzBody = healthzRes.body as {
      readonly ok: boolean;
      readonly storage_backend: PlatformStorageBackendMetadata;
    };
    expect(healthzBody.ok).toBe(true);
    expect(healthzBody.storage_backend).toEqual({
      driver: "sqlite",
      wal_enabled: true,
      rls_migration_ready: true,
    });

    const runnerStatusRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/runner/status",
      headers: { "x-actor-handle": "alice" },
    });
    expect(runnerStatusRes.status).toBe(200);
    const runnerStatus = runnerStatusRes.body as PlatformRunnerStatusView;
    expect(runnerStatus.storage_backend).toEqual({
      driver: "sqlite",
      wal_enabled: true,
      rls_migration_ready: true,
    });

    // 2. Static integrity check on 003_platform_v09_dual_mode.sql
    expect(fs.existsSync(MIGRATION_003)).toBe(true);
    const sql003Clean = stripSqlComments(fs.readFileSync(MIGRATION_003, "utf8"));

    const requiredTables = [
      "platform_actors",
      "im_threads",
      "im_members",
      "im_messages",
      "platform_uploads",
      "social_posts",
      "social_comments",
      "workspace_tasks",
      "workspace_artifacts",
      "workspace_task_reviews",
      "runner_bot_jobs",
      "platform_task_scoped_grants",
    ];
    for (const table of requiredTables) {
      expect(
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, "i").test(
          sql003Clean,
        ),
        `003 migration missing CREATE TABLE IF NOT EXISTS ${table}`,
      ).toBe(true);
    }

    const rlsProtectedTables = [
      "im_threads",
      "im_members",
      "im_messages",
      "platform_uploads",
      "workspace_tasks",
      "workspace_artifacts",
      "workspace_task_reviews",
      "platform_task_scoped_grants",
    ];
    for (const table of rlsProtectedTables) {
      expect(
        new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, "i").test(
          sql003Clean,
        ),
        `003 migration missing ENABLE ROW LEVEL SECURITY on ${table}`,
      ).toBe(true);
      expect(
        new RegExp(`ALTER\\s+TABLE\\s+${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, "i").test(
          sql003Clean,
        ),
        `003 migration missing FORCE ROW LEVEL SECURITY on ${table}`,
      ).toBe(true);
      const policies = [
        ...sql003Clean.matchAll(
          new RegExp(`CREATE\\s+POLICY\\s+\\w+\\s+ON\\s+${table}\\b[\\s\\S]*?;`, "gi"),
        ),
      ].map((m) => m[0]);
      expect(policies.length).toBeGreaterThan(0);
      const joined = policies.join("\n");
      expect(/\bUSING\s*\(/i.test(joined)).toBe(true);
      expect(/\bWITH\s+CHECK\s*\(/i.test(joined)).toBe(true);
    }

    const requiredHelpers = [
      "app_current_actor_id",
      "app_current_device_id",
      "app_is_im_thread_member",
      "app_can_read_im_thread",
      "app_can_write_im_thread",
      "app_can_access_workspace_task",
    ];
    for (const helper of requiredHelpers) {
      expect(
        new RegExp(
          `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${helper}\\s*\\([\\s\\S]*?STABLE[\\s\\S]*?SECURITY\\s+DEFINER[\\s\\S]*?SET\\s+search_path\\s*=\\s*public,\\s*pg_temp`,
          "i",
        ).test(sql003Clean),
        `003 migration missing STABLE SECURITY DEFINER helper ${helper}`,
      ).toBe(true);
    }
    expect(sql003Clean).toMatch(
      /GRANT\s+SELECT,\s*INSERT,\s*UPDATE,\s*DELETE\s+ON\s+ALL\s+TABLES\s+IN\s+SCHEMA\s+public\s+TO\s+botcamp_app/i,
    );

    // 3. Live PostgreSQL 17 execution gate (runs automatically when PG17 binaries + shmget are available)
    const bins = discoverPostgresBinaries();
    if (!bins) {
      console.warn(
        "[v09-step5] PostgreSQL 17 CLI binaries not found; static 003 dual-mode RLS gate PASSED.",
      );
      return;
    }

    const pgEnv: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C", LANG: "C" };
    const pgBase = fs.mkdtempSync("/tmp/bc-v09-pg-");
    const dataDir = path.join(pgBase, "d");
    const sockDir = path.join(pgBase, "s");
    const logFile = path.join(pgBase, "pg.log");
    fs.mkdirSync(sockDir, { recursive: true });
    let serverStarted = false;

    try {
      const initRes = spawnSync(
        bins.initdb,
        ["-D", dataDir, "--auth=trust", "--no-sync", "-E", "UTF8", "-U", "postgres"],
        { env: pgEnv, encoding: "utf8", timeout: 20_000 },
      );
      if (initRes.status !== 0) {
        const out = `${initRes.stdout ?? ""}\n${initRes.stderr ?? ""}`;
        if (isSandboxShmgetFailure(out)) {
          console.warn(
            "[v09-step5] Skipping live PG17 subprocess in restricted sandbox (shmget). Static 003 RLS gate PASSED.",
          );
          return;
        }
        assertProcessOk(initRes, "initdb");
      }

      fs.appendFileSync(
        path.join(dataDir, "postgresql.conf"),
        `\nlisten_addresses = ''\nunix_socket_directories = '${sockDir}'\nfsync = off\nsynchronous_commit = off\nfull_page_writes = off\n`,
      );
      const startRes = spawnSync(
        bins.pgCtl,
        ["-D", dataDir, "-l", logFile, "-w", "-t", "15", "start"],
        { env: pgEnv, encoding: "utf8", timeout: 20_000 },
      );
      if (startRes.status !== 0) {
        const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
        const out = `${startRes.stdout ?? ""}\n${startRes.stderr ?? ""}\n${logText}`;
        if (isSandboxShmgetFailure(out)) {
          console.warn(
            "[v09-step5] Skipping live PG17 subprocess in restricted sandbox (pg_ctl shmget). Static 003 RLS gate PASSED.",
          );
          return;
        }
        throw new Error(`pg_ctl start failed:\n${out}`);
      }
      serverStarted = true;

      const dbName = "botcamp_v09_dual_test";
      assertProcessOk(
        spawnSync(bins.createdb, ["-h", sockDir, "-p", "5432", "-U", "postgres", dbName], {
          env: pgEnv,
          encoding: "utf8",
          timeout: 10_000,
        }),
        "createdb",
      );

      const runPsqlFile = (filePath: string): void => {
        assertProcessOk(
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
              "-f",
              filePath,
            ],
            { env: pgEnv, encoding: "utf8", timeout: 15_000 },
          ),
          `psql -f ${path.basename(filePath)}`,
        );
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

      // Run 001 + 002 + 003 twice to prove idempotency, then create non-superuser role & re-run 003 for DML grants
      runPsqlFile(MIGRATION_001);
      runPsqlFile(MIGRATION_002);
      runPsqlFile(MIGRATION_003);
      assertProcessOk(
        runPsql(
          "CREATE ROLE botcamp_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;",
        ),
        "create botcamp_app",
      );
      runPsqlFile(MIGRATION_003);

      // Seed Alice + Bob + Alice's private thread, upload, job, and scoped grant as superuser
      assertProcessOk(
        runPsql(`
          INSERT INTO platform_actors (actor_id, handle, display_name, kind)
          VALUES
            ('act_alice', 'alice', 'Alice', 'human'),
            ('act_bob', 'bob', 'Bob', 'human'),
            ('act_agy', 'agy_coder', 'Agy Coder', 'bot');

          INSERT INTO im_threads (thread_id, thread_kind, title, is_public, created_by_actor_id)
          VALUES ('thr_alice_priv', 'group', 'Alice Secret Thread', FALSE, 'act_alice');

          INSERT INTO im_members (thread_id, actor_id, role)
          VALUES ('thr_alice_priv', 'act_alice', 'owner');

          INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body)
          VALUES ('msg_alice_1', 'thr_alice_priv', 1, 'act_alice', 'Top secret roadmap');

          INSERT INTO platform_uploads (upload_id, uploader_actor_id, thread_id, filename, mime_type, byte_length, sha256, data_base64)
          VALUES ('upl_alice_1', 'act_alice', 'thr_alice_priv', 'secret.md', 'text/markdown', 4, 'abcd', 'dGVzdA==');

          INSERT INTO runner_bot_jobs (job_id, thread_id, bot_actor_id, bot_handle, oar_runtime_family, permission_profile, prompt)
          VALUES ('rjob_pg_1', 'thr_alice_priv', 'act_agy', 'agy_coder', 'antigravity', 'managed_workspace', 'Audit');

          INSERT INTO platform_task_scoped_grants (grant_id, job_id, thread_id, device_id, permission_profile, allowed_upload_ids_json, token_sha256, expires_at)
          VALUES ('pgrant_pg_1', 'rjob_pg_1', 'thr_alice_priv', 'dev_pg_1', 'managed_workspace', '["upl_alice_1"]'::JSONB, 'deadbeef', NOW() + INTERVAL '15 minutes');
        `),
        "seed PG17 v0.9 fixtures",
      );

      // Verify RESET ALL returns 0 rows across all RLS-protected tables under botcamp_app
      const zeroAfterReset = assertProcessOk(
        runPsql(`
          SET ROLE botcamp_app;
          RESET ALL;
          SELECT (
            (SELECT COUNT(*) FROM im_threads) +
            (SELECT COUNT(*) FROM im_messages) +
            (SELECT COUNT(*) FROM platform_uploads) +
            (SELECT COUNT(*) FROM platform_task_scoped_grants)
          );
        `),
        "RESET ALL zero-row check",
      );
      expect(zeroAfterReset).toBe("0");

      // Verify Bob sees 0 rows of Alice's private thread, messages, uploads, and grants
      const bobVisibility = assertProcessOk(
        runPsql(`
          SET ROLE botcamp_app;
          BEGIN;
          SET LOCAL app.actor_id = 'act_bob';
          SELECT (
            (SELECT COUNT(*) FROM im_threads WHERE thread_id = 'thr_alice_priv') +
            (SELECT COUNT(*) FROM im_messages WHERE thread_id = 'thr_alice_priv') +
            (SELECT COUNT(*) FROM platform_uploads WHERE upload_id = 'upl_alice_1') +
            (SELECT COUNT(*) FROM platform_task_scoped_grants WHERE grant_id = 'pgrant_pg_1')
          );
          COMMIT;
        `),
        "Bob cross-actor isolation",
      );
      expect(bobVisibility).toBe("0");

      // Verify Bob CANNOT forge an INSERT into Alice's private thread (WITH CHECK rejects!)
      const bobForgeInsert = runPsql(`
        SET ROLE botcamp_app;
        BEGIN;
        SET LOCAL app.actor_id = 'act_bob';
        INSERT INTO im_messages (message_id, thread_id, seq, sender_actor_id, body)
        VALUES ('msg_bob_forged', 'thr_alice_priv', 2, 'act_bob', 'forged');
        COMMIT;
      `);
      expect(bobForgeInsert.status).not.toBe(0);
      expect(bobForgeInsert.stderr).toMatch(/row-level security policy/i);

      // Verify Alice CAN read her own private thread, messages, upload, and grant
      const aliceVisibility = assertProcessOk(
        runPsql(`
          SET ROLE botcamp_app;
          BEGIN;
          SET LOCAL app.actor_id = 'act_alice';
          SELECT (
            (SELECT COUNT(*) FROM im_threads WHERE thread_id = 'thr_alice_priv') +
            (SELECT COUNT(*) FROM im_messages WHERE thread_id = 'thr_alice_priv') +
            (SELECT COUNT(*) FROM platform_uploads WHERE upload_id = 'upl_alice_1') +
            (SELECT COUNT(*) FROM platform_task_scoped_grants WHERE grant_id = 'pgrant_pg_1')
          );
          COMMIT;
        `),
        "Alice own visibility",
      );
      expect(aliceVisibility).toBe("4");
    } finally {
      if (serverStarted) {
        spawnSync(bins.pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], {
          env: pgEnv,
          encoding: "utf8",
          timeout: 10_000,
        });
      }
      fs.rmSync(pgBase, { recursive: true, force: true });
    }
  });
});
