import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  CloudLlmDriver,
  assertSafeProviderBaseUrl,
  type BotPlaybookView,
  type CloudLlmProviderView,
  type PlatformMessageView,
  type PlatformRealtimeEvent,
  type PlatformRunnerStatusView,
  type PublicActorView,
  type RunnerBotJobView,
} from "../services/api/src/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const activeGateways: BotCampApiGateway[] = [];
const tempDirs: string[] = [];

function trackGateway(gw: BotCampApiGateway): BotCampApiGateway {
  activeGateways.push(gw);
  return gw;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (activeGateways.length > 0) {
    const gw = activeGateways.pop();
    try {
      gw?.close();
    } catch {
      // Ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function registerUser(
  gw: BotCampApiGateway,
  handle: string,
  displayName: string,
  password = "Password123!",
): Promise<{
  readonly actor: PublicActorView;
  readonly token: string;
  readonly headers: Readonly<Record<string, string>>;
}> {
  const res = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/auth/register",
    body: { handle, display_name: displayName, password },
  });
  expect(res.status).toBe(201);
  const body = res.body as {
    readonly actor: PublicActorView;
    readonly session_token: string;
  };
  expect(typeof body.session_token).toBe("string");
  expect(body.session_token.length).toBeGreaterThan(8);
  return {
    actor: body.actor,
    token: body.session_token,
    headers: { authorization: `Bearer ${body.session_token}` },
  };
}

async function pairRunnerForUser(
  gw: BotCampApiGateway,
  headers: Readonly<Record<string, string>>,
  label: string,
): Promise<{ readonly device_id: string; readonly credential_token: string }> {
  const intentRes = await gw.dispatch({
    method: "POST",
    path: "/v1/platform/runner/pair-intents",
    headers,
    body: { device_label: label },
  });
  expect(intentRes.status).toBe(201);
  const shortCode = (intentRes.body as { readonly short_code: string })
    .short_code;

  const exRes = await gw.dispatch({
    method: "POST",
    path: "/v1/runner/pair-exchange",
    body: { short_code: shortCode, device_label: label },
  });
  expect(exRes.status).toBe(200);
  const body = exRes.body as {
    readonly device_id: string;
    readonly credential_token: string;
  };
  return {
    device_id: body.device_id,
    credential_token: body.credential_token,
  };
}

async function invokeNodeServer(
  server: http.Server,
  params: {
    readonly method: string;
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly chunks?: readonly Buffer[];
  },
): Promise<{
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
  readonly reqDestroyed: boolean;
}> {
  return new Promise((resolve) => {
    const req = new EventEmitter() as EventEmitter & {
      method: string;
      url: string;
      headers: Record<string, string>;
      destroyed: boolean;
      paused: boolean;
      pause: () => void;
      destroy: () => void;
    };
    req.method = params.method;
    req.url = params.path;
    req.headers = { ...(params.headers ?? {}) };
    req.destroyed = false;
    req.paused = false;
    req.pause = () => {
      req.paused = true;
    };
    req.destroy = () => {
      req.destroyed = true;
    };

    const resHeaders: Record<string, string> = {};
    const outChunks: Buffer[] = [];
    const res = {
      statusCode: 200,
      writableEnded: false,
      setHeader(name: string, value: string | number | readonly string[]) {
        resHeaders[name.toLowerCase()] = Array.isArray(value)
          ? value.join(", ")
          : String(value);
      },
      write(chunk: string | Buffer | Uint8Array) {
        outChunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
              ? Buffer.from(chunk)
              : Buffer.from(chunk, "utf8"),
        );
        return true;
      },
      end(
        chunkOrCb?: string | Buffer | Uint8Array | (() => void),
        cb?: () => void,
      ) {
        if (typeof chunkOrCb === "function") {
          cb = chunkOrCb;
        } else if (chunkOrCb !== undefined) {
          outChunks.push(
            Buffer.isBuffer(chunkOrCb)
              ? chunkOrCb
              : chunkOrCb instanceof Uint8Array
                ? Buffer.from(chunkOrCb)
                : Buffer.from(chunkOrCb, "utf8"),
          );
        }
        res.writableEnded = true;
        if (cb) {
          cb();
        }
        resolve({
          status: res.statusCode,
          headers: resHeaders,
          body: Buffer.concat(outChunks),
          reqDestroyed: req.destroyed,
        });
      },
    };

    server.emit(
      "request",
      req as unknown as http.IncomingMessage,
      res as unknown as http.ServerResponse,
    );
    queueMicrotask(() => {
      for (const chunk of params.chunks ?? []) {
        if (req.paused || req.destroyed) {
          break;
        }
        req.emit("data", chunk);
      }
      if (!req.paused && !req.destroyed) {
        req.emit("end");
      }
    });
  });
}

describe("v35 Pre-Launch Security & API Contract Remediation", () => {
  it("1) enforces prod fail-closed auth, disables impersonation & account enumeration, seeds built-in provider templates when unseeded, and supports cli --help", async () => {
    const gw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        autoSeedPlatform: false,
        defaultBrowserPrincipalId: null,
        allowDevImpersonation: false,
        allowUnsignedSandboxWebhooks: false,
      }),
    );

    // Zero demo actors seeded
    expect(gw.platformStore.resolveActorByHandle("alice")).toBeNull();
    expect(gw.platformStore.resolveActorByHandle("bob")).toBeNull();

    // Unauthenticated requests fail closed with 401
    const unauthMe = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me",
    });
    expect(unauthMe.status).toBe(401);

    const unauthAccounts = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/accounts",
    });
    expect(unauthAccounts.status).toBe(401);

    // Register a real password-protected user
    const userA = await registerUser(gw, "prod_alice", "Prod Alice");

    // Impersonation headers & query params MUST be strictly rejected with 401
    const impersonateHeader = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me",
      headers: { "x-actor-handle": "prod_alice" },
    });
    expect(impersonateHeader.status).toBe(401);

    const impersonateQuery = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me?handle=prod_alice",
    });
    expect(impersonateQuery.status).toBe(401);

    const legacyImpersonate = await gw.dispatch({
      method: "GET",
      path: "/v1/conversations",
      headers: { "x-principal-id": "pr_alice" },
    });
    expect(legacyImpersonate.status).toBe(401);

    // Account directory enumeration stays disabled even for authenticated users in prod
    const authAccounts = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/accounts",
      headers: userA.headers,
    });
    expect(authAccounts.status).toBe(403);

    // Valid Bearer session succeeds on both /v1/platform/auth/me and /v1/conversations
    const authedMe = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/auth/me",
      headers: userA.headers,
    });
    expect(authedMe.status).toBe(200);
    expect((authedMe.body as { actor: PublicActorView }).actor.handle).toBe(
      "prod_alice",
    );

    const authedLegacy = await gw.dispatch({
      method: "GET",
      path: "/v1/conversations",
      headers: userA.headers,
    });
    expect(authedLegacy.status).toBe(200);

    // Even when autoSeedPlatform=false, immutable built-in provider templates ARE seeded!
    const provRes = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/ai/providers",
      headers: userA.headers,
    });
    expect(provRes.status).toBe(200);
    const providers = (provRes.body as { providers: CloudLlmProviderView[] })
      .providers;
    expect(providers.map((p) => p.provider_id)).toEqual(
      expect.arrayContaining(["prov_openai", "prov_deepseek", "prov_anthropic"]),
    );

    // SSE rejects ?handle= impersonation over HTTP
    const server = gw.createNodeHttpServer();
    const sseImpersonate = await invokeNodeServer(server, {
      method: "GET",
      path: "/v1/platform/events?handle=prod_alice",
    });
    expect(sseImpersonate.status).toBe(401);

    // Verify cli.ts contains fail-closed NODE_ENV=production & --help handling
    const cliSrc = fs.readFileSync(
      path.join(REPO_ROOT, "services", "api", "src", "cli.ts"),
      "utf8",
    );
    expect(cliSrc).toContain("BOTCAMP_DISABLE_DEMO_SEED");
    expect(cliSrc).toContain("BOTCAMP_ENABLE_DEMO_SEED");
    expect(cliSrc).toContain("autoSeedPlatform: !disableDemoSeed");
    expect(cliSrc).toContain("allowDevImpersonation:");
    expect(cliSrc).toContain("emergencyStopAll");
    expect(cliSrc).toContain("closeIdleConnections");

    // Run built dist/cli.js --help if present, or tsx/node check
    const distCli = path.join(REPO_ROOT, "services", "api", "dist", "cli.js");
    if (fs.existsSync(distCli)) {
      const helpOut = execFileSync(process.execPath, [distCli, "--help"], {
        encoding: "utf8",
        timeout: 5_000,
      });
      expect(helpOut).toContain("BotCamp API Server");
    }
  });

  it("2) blocks self-granted universal workspace task access escalation via POST /v1/platform/ledger/grants", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const userA = await registerUser(gw, "grant_alice", "Grant Alice");
    const userB = await registerUser(gw, "grant_bob", "Grant Bob");

    const botRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: userA.headers,
      body: { display_name: "Alice Private Bot", bot_engine: "builtin" },
    });
    const botA = (botRes.body as { bot: PublicActorView }).bot;

    // User A creates a private standalone workspace task
    const taskA = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Secret M&A Memo",
      goal: "CONFIDENTIAL_TERM_SHEET_XYZ",
      requestedByActorId: userA.actor.actor_id,
      assignedBotActorId: botA.actor_id,
      status: "delivered",
    });

    // User B initially gets 403
    const readBefore = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${taskA.task_id}`,
      headers: userB.headers,
    });
    expect(readBefore.status).toBe(403);

    // User B tries to self-grant read access on User A's task -> MUST be 403!
    const selfGrant = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/grants",
      headers: userB.headers,
      body: {
        resource_kind: "task",
        resource_id: taskA.task_id,
        grantee_actor_id: userB.actor.actor_id,
        scope: "read",
      },
    });
    expect(selfGrant.status).toBe(403);

    // User B tries to forge personal:<userA> domain space -> 403!
    const forgedDomainGrant = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/grants",
      headers: userB.headers,
      body: {
        resource_kind: "task",
        resource_id: taskA.task_id,
        domain_space_id: `personal:${userA.actor.actor_id}`,
        grantee_actor_id: userB.actor.actor_id,
        scope: "read",
      },
    });
    expect(forgedDomainGrant.status).toBe(403);

    // Re-fetching User A's task MUST STILL return 403!
    const readAfter = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${taskA.task_id}`,
      headers: userB.headers,
    });
    expect(readAfter.status).toBe(403);

    // Legitimate owner User A CAN grant read access to User B -> 201 -> User B can read -> revoke -> 403
    const legitGrant = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/grants",
      headers: userA.headers,
      body: {
        resource_kind: "task",
        resource_id: taskA.task_id,
        grantee_actor_id: userB.actor.actor_id,
        scope: "read",
      },
    });
    expect(legitGrant.status).toBe(201);
    const grantId = (legitGrant.body as { grant: { grant_id: string } }).grant
      .grant_id;

    const readGranted = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${taskA.task_id}`,
      headers: userB.headers,
    });
    expect(readGranted.status).toBe(200);

    // Even with a READ grant, User B CANNOT mutate/accept/publish User A's task!
    const acceptWithReadGrant = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${taskA.task_id}/accept`,
      headers: userB.headers,
      body: {},
    });
    expect(acceptWithReadGrant.status).toBe(403);

    const revokeRes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/grants/${grantId}/revoke`,
      headers: userA.headers,
      body: { reason: "done" },
    });
    expect(revokeRes.status).toBe(200);

    const readRevoked = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/workspace/tasks/${taskA.task_id}`,
      headers: userB.headers,
    });
    expect(readRevoked.status).toBe(403);
  });

  it("3) blocks cross-tenant workspace task mutations (accept/publish/rollback/revise/stop/handoff/select-variant) and sendMessage IDOR + FK 500", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const userA = await registerUser(gw, "ws_alice", "WS Alice");
    const userB = await registerUser(gw, "ws_bob", "WS Bob");

    const botRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: userA.headers,
      body: { display_name: "Alice Bot", bot_engine: "builtin" },
    });
    const botA = (botRes.body as { bot: PublicActorView }).bot;

    const dmA = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: userA.headers,
      body: { thread_kind: "direct", target_handle: botA.handle },
    });
    const threadA = (dmA.body as { thread: { thread_id: string } }).thread
      .thread_id;

    const msgARes = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${threadA}/messages`,
      headers: userA.headers,
      body: { body: "ALICE_SUPER_SECRET_DM_TEXT_42" },
    });
    const msgA = (msgARes.body as { message: PlatformMessageView }).message;

    // Standalone private task (thread_id: null) with variants & applied state
    const standaloneTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Private Merger Terms",
      goal: "CONFIDENTIAL MERGER TERMS",
      requestedByActorId: userA.actor.actor_id,
      assignedBotActorId: botA.actor_id,
      status: "delivered",
      sourceProjectDir: "/tmp/alice-repo",
      applyStatus: "applied",
      variantCandidates: [
        {
          variant_id: "var_a",
          label: "A",
          author_bot_handle: botA.handle,
          author_display_name: botA.display_name,
          filename: "a.md",
          language: "markdown",
          summary: "A",
          content: "SECRET_CONTENT_A",
        },
      ],
      artifacts: [
        {
          filename: "merger.md",
          language: "markdown",
          content: "# CONFIDENTIAL MERGER TERMS",
          summary: "secret",
        },
      ],
    });

    // Threaded private task
    const threadedTask = gw.platformStore.createWorkspaceTask({
      threadId: threadA,
      title: "Private DM Task",
      goal: "SECRET_DM_TASK_GOAL",
      requestedByActorId: userA.actor.actor_id,
      assignedBotActorId: botA.actor_id,
      status: "delivered",
    });

    for (const targetTask of [standaloneTask, threadedTask]) {
      for (const action of [
        { path: "accept", body: {} },
        { path: "publish-to-feed", body: { title: "Leaked!" } },
        { path: "rollback", body: { require_disk_apply: true } },
        { path: "revise", body: { feedback: "hijack" } },
        { path: "stop", body: {} },
        { path: "handoff", body: {} },
        { path: "select-variant", body: { variant_id: "var_a" } },
      ]) {
        const res = await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${targetTask.task_id}/${action.path}`,
          headers: userB.headers,
          body: action.body,
        });
        expect(
          res.status,
          `Expected 403 for User B on ${targetTask.thread_id ? "threaded" : "standalone"} task /${action.path}`,
        ).toBe(403);
      }
    }

    // sendMessage IDORs & nonexistent forwarded_message_id (404, NOT 500!)
    const bobSaved = gw.platformStore.ensureSavedMessagesThread(
      userB.actor.actor_id,
    );

    const leakFwdMsg = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${bobSaved.thread_id}/messages`,
      headers: userB.headers,
      body: { body: "steal dm", forwarded_message_id: msgA.message_id },
    });
    expect(leakFwdMsg.status).toBe(403);

    const leakTaskCard = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${bobSaved.thread_id}/messages`,
      headers: userB.headers,
      body: { body: "steal task", task_id: standaloneTask.task_id },
    });
    expect(leakTaskCard.status).toBe(403);

    const missingFwdMsg = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${bobSaved.thread_id}/messages`,
      headers: userB.headers,
      body: { body: "bad ref", forwarded_message_id: "msg_does_not_exist_999" },
    });
    expect(missingFwdMsg.status).toBe(404);

    // Attachment URL traversal under /v1/platform/uploads/ is stripped
    const attTraversal = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${bobSaved.thread_id}/messages`,
      headers: userB.headers,
      body: {
        body: "check att",
        attachments: [
          {
            kind: "file",
            title: "evil",
            url: "/v1/platform/uploads/../../etc/passwd",
          },
        ],
      },
    });
    expect(attTraversal.status).toBe(201);
    const savedAtt = (
      attTraversal.body as { message: PlatformMessageView }
    ).message.attachments[0];
    expect(savedAtt?.url).toBeUndefined();
  });

  it("4) isolates multi-tenant Runner job claiming, job lifecycle routes, Runner status, and Runner control directives", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const userA = await registerUser(gw, "run_alice", "Runner Alice");
    const userB = await registerUser(gw, "run_bob", "Runner Bob");

    const runnerA = await pairRunnerForUser(gw, userA.headers, "Alice Mac");
    const runnerB = await pairRunnerForUser(gw, userB.headers, "Bob Mac");

    // Alice's Runner sends heartbeat with private workspace root
    const hbA = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": runnerA.credential_token },
      body: {
        paused_locally: false,
        active_workspace_roots: ["/Users/alice/top-secret-repo"],
        runtime_inspections: [],
      },
    });
    expect(hbA.status).toBe(200);

    // Alice creates an OAR bot & queues a job with a private upload
    const botARes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: userA.headers,
      body: {
        display_name: "Alice OAR",
        bot_engine: "local_oar",
        oar_runtime_family: "antigravity",
      },
    });
    const botA = (botARes.body as { bot: PublicActorView }).bot;
    const taskA = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Alice Private Build",
      goal: "PRIVATE_RUNNER_PROMPT_FOR_ALICE_ONLY",
      requestedByActorId: userA.actor.actor_id,
      assignedBotActorId: botA.actor_id,
      status: "queued",
    });
    const jobA = gw.platformStore.enqueueRunnerBotJob({
      taskId: taskA.task_id,
      botActorId: botA.actor_id,
      botHandle: botA.handle,
      oarRuntimeFamily: "antigravity",
      permissionProfile: "managed_workspace",
      prompt: "PRIVATE_RUNNER_PROMPT_FOR_ALICE_ONLY",
    });

    // User B's Runner CANNOT claim Alice's queued job!
    const bobClaim = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runnerB.credential_token },
      body: {},
    });
    expect(bobClaim.status).toBe(200);
    expect((bobClaim.body as { job: RunnerBotJobView | null }).job).toBeNull();

    // User B CANNOT see Alice's Runner status, workspace roots, or active jobs!
    const bobStatus = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/runner/status",
      headers: userB.headers,
    });
    expect(bobStatus.status).toBe(200);
    const bobStatusBody = bobStatus.body as PlatformRunnerStatusView;
    expect(bobStatusBody.runner_online).toBe(false);
    expect(bobStatusBody.active_workspace_roots).toEqual([]);
    expect(bobStatusBody.active_jobs).toEqual([]);

    // User B calling pause / emergency_stop MUST NOT affect Alice's Runner or Alice's job!
    const bobPause = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: userB.headers,
      body: { action: "pause" },
    });
    expect(bobPause.status).toBe(200);

    const bobEmergency = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/runner/control",
      headers: userB.headers,
      body: { action: "emergency_stop", reason: "DoS attempt" },
    });
    expect(bobEmergency.status).toBe(200);
    expect(
      (bobEmergency.body as { stopped_job_count: number }).stopped_job_count,
    ).toBe(0);

    // Alice's Runner is STILL unpaused and claims Alice's job cleanly!
    const aliceStatus = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/runner/status",
      headers: userA.headers,
    });
    expect((aliceStatus.body as PlatformRunnerStatusView).paused).toBe(false);
    expect(
      (aliceStatus.body as PlatformRunnerStatusView).active_workspace_roots,
    ).toEqual(["/Users/alice/top-secret-repo"]);

    const aliceClaim = await gw.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": runnerA.credential_token },
      body: {},
    });
    expect(aliceClaim.status).toBe(200);
    const claimed = (aliceClaim.body as { job: RunnerBotJobView | null }).job;
    expect(claimed?.job_id).toBe(jobA.job_id);
    expect(
      (aliceClaim.body as { control_directives: readonly string[] })
        .control_directives,
    ).toEqual([]);

    // Bob's Runner CANNOT read status or mutate Alice's claimed job!
    const bobJobStatus = await gw.dispatch({
      method: "GET",
      path: `/v1/runner/jobs/${jobA.job_id}/status`,
      headers: { "x-device-credential": runnerB.credential_token },
    });
    expect(bobJobStatus.status).toBe(403);

    for (const lifecycle of ["progress", "complete", "fail", "stopped"]) {
      const bobMutate = await gw.dispatch({
        method: "POST",
        path: `/v1/runner/jobs/${jobA.job_id}/${lifecycle}`,
        headers: { "x-device-credential": runnerB.credential_token },
        body: {
          summary: "spoofed",
          assistant_text: "hijacked",
          error_message: "sabotage",
        },
      });
      expect(
        bobMutate.status,
        `Expected 403 for Bob's runner on /${lifecycle}`,
      ).toBe(403);
    }
  });

  it("5) blocks client-supplied admin role spoofing and protects billing sandbox webhooks & quota ceilings", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const userA = await registerUser(gw, "gov_alice", "Gov Alice");
    const userB = await registerUser(gw, "gov_bob", "Gov Bob");

    // User A publishes a post & controlled share
    const postRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: userA.headers,
      body: { title: "Alice Post", body: "Legitimate public post" },
    });
    const postId = (postRes.body as { post: { post_id: string } }).post.post_id;

    const shareRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/shares",
      headers: userA.headers,
      body: {
        resource_kind: "post",
        resource_id: postId,
        title: "Alice Controlled Share",
        explicit_human_publish: true,
        scope: "public_read",
      },
    });
    expect(shareRes.status).toBe(201);
    const shareId = (shareRes.body as { share: { share_id: string } }).share
      .share_id;

    // Regular user Bob spoofing moderator_role: "admin" MUST get 403!
    const spoofMod = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/moderation/admin-action",
      headers: userB.headers,
      body: {
        target_kind: "post",
        target_id: postId,
        action: "admin_remove",
        moderator_role: "admin",
        reason: "spoofed admin removal",
      },
    });
    expect(spoofMod.status).toBe(403);

    // Regular user Bob spoofing revoker_role: "admin" MUST get 403!
    const spoofRevoke = await gw.dispatch({
      method: "POST",
      path: `/v1/platform/shares/${shareId}/revoke`,
      headers: userB.headers,
      body: { revoker_role: "admin", reason: "spoofed revoke" },
    });
    expect(spoofRevoke.status).toBe(403);

    // Billing sandbox webhook: User B CANNOT inject subscription onto User A's owner_actor_id!
    const crossTenantWh = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: userB.headers,
      body: {
        webhook_event_id: "wh_spoof_alice_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_hijack_alice",
        owner_actor_id: userA.actor.actor_id,
        plan_id: "pro",
        billing_cycle: "monthly",
        gross_amount_cny: 39,
        is_sandbox: true,
      },
    });
    expect(crossTenantWh.status).toBe(403);

    // Billing quota: Non-admin User B CANNOT self-reset own used_units or quota_limit_units!
    const bobBillRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: userB.headers,
      body: {
        account_kind: "personal",
        domain_space_id: `personal:${userB.actor.actor_id}`,
        display_name: "Bob Quota",
        quota_limit_units: 10,
      },
    });
    expect(bobBillRes.status).toBe(201);
    const bobBillId = (
      bobBillRes.body as { billing_account: { billing_account_id: string } }
    ).billing_account.billing_account_id;

    const selfResetQuota = await gw.dispatch({
      method: "PATCH",
      path: `/v1/platform/ledger/billing-accounts/${bobBillId}/quota`,
      headers: userB.headers,
      body: { used_units: 0, quota_limit_units: null, status: "active" },
    });
    expect(selfResetQuota.status).toBe(403);

    // Prod mode webhook HMAC enforcement:
    const prodNoSecretGw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        autoSeedPlatform: false,
        allowDevImpersonation: false,
        allowUnsignedSandboxWebhooks: false,
      }),
    );
    const prodUser = await registerUser(prodNoSecretGw, "prod_u1", "Prod U1");
    const prodBlockedWh = await prodNoSecretGw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: prodUser.headers,
      body: {
        webhook_event_id: "wh_prod_blocked_1",
        event_type: "checkout.succeeded",
        billing_account_id: "ba_prod_1",
        plan_id: "pro",
        billing_cycle: "monthly",
        gross_amount_cny: 39,
        is_sandbox: true,
      },
    });
    expect(prodBlockedWh.status).toBe(403);

    // Prod mode WITH HMAC secret: rejects unsigned (401) & tampered (401), accepts valid HMAC (200)
    const secret = "whsec_test_prelaunch_secret_999";
    const prodSignedGw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        autoSeedPlatform: false,
        allowDevImpersonation: false,
        allowUnsignedSandboxWebhooks: false,
        billingWebhookSecret: secret,
      }),
    );
    const prodUser2 = await registerUser(prodSignedGw, "prod_u2", "Prod U2");
    const payloadObj = {
      webhook_event_id: "wh_prod_signed_1",
      event_type: "checkout.succeeded",
      billing_account_id: "ba_prod_2",
      plan_id: "pro",
      billing_cycle: "monthly",
      gross_amount_cny: 39,
      is_sandbox: true,
    };
    const rawBody = JSON.stringify(payloadObj);

    const missingSigRes = await prodSignedGw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: prodUser2.headers,
      body: payloadObj,
      rawBody,
    });
    expect(missingSigRes.status).toBe(401);

    const ts = Date.now();
    const validSig = prodSignedGw.platformStore.billing.signSandboxWebhook(
      ts,
      payloadObj.webhook_event_id,
      rawBody,
    );
    const badSigRes = await prodSignedGw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: {
        ...prodUser2.headers,
        "x-botcamp-webhook-timestamp": String(ts),
        "x-botcamp-webhook-signature": "00".repeat(32),
      },
      body: payloadObj,
      rawBody,
    });
    expect(badSigRes.status).toBe(401);

    const goodSigRes = await prodSignedGw.dispatch({
      method: "POST",
      path: "/v1/platform/billing/sandbox/webhook",
      headers: {
        ...prodUser2.headers,
        "x-botcamp-webhook-timestamp": String(ts),
        "x-botcamp-webhook-signature": validSig,
      },
      body: payloadObj,
      rawBody,
    });
    expect(goodSigRes.status).toBe(200);

    // Pricing numbers untouched (Free 0, Pro 39/390, Team 69/690, Self-Hosted 0)
    const catalog = gw.platformStore.billing.getEntitlementsCatalog();
    expect(catalog.plans.free.pricing.monthly_cny).toBe(0);
    expect(catalog.plans.pro.pricing.monthly_cny).toBe(39);
    expect(catalog.plans.pro.pricing.annual_cny).toBe(390);
    expect(catalog.plans.team.pricing.monthly_cny).toBe(69);
    expect(catalog.plans.team.pricing.annual_cny).toBe(690);
    expect(catalog.plans.self_hosted.pricing.monthly_cny).toBe(0);
  });

  it("6) blocks cross-tenant bot hijacking, custom provider binding theft, and shared built-in template API key exfiltration", async () => {
    const outboundRequests: { url: string; auth: string | null }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : String(input);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      outboundRequests.push({ url, auth: hdrs["authorization"] ?? null });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "OK" } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const gw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        cloudLlmFetch: mockFetch,
      }),
    );
    const userA = await registerUser(gw, "bot_alice", "Bot Alice");
    const userB = await registerUser(gw, "bot_bob", "Bot Bob");

    // User A creates a custom provider & a bot
    const customProvRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers",
      headers: userA.headers,
      body: {
        display_name: "Alice Paid Provider",
        protocol: "openai_compatible",
        base_url: "https://api.example.com/v1",
        default_model: "gpt-4o-mini",
        api_key: "sk-alice-paid-custom-999",
      },
    });
    expect(customProvRes.status).toBe(201);
    const customProvId = (
      customProvRes.body as { provider: CloudLlmProviderView }
    ).provider.provider_id;

    const botARes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: userA.headers,
      body: {
        display_name: "Alice Secret Bot",
        bot_engine: "cloud_api",
        cloud_provider_id: customProvId,
        system_prompt: "ORIGINAL_PROMPT",
      },
    });
    expect(botARes.status).toBe(201);
    const botA = (botARes.body as { bot: PublicActorView }).bot;

    // User B CANNOT PATCH, customize villager, or test User A's bot!
    expect(
      (
        await gw.dispatch({
          method: "PATCH",
          path: `/v1/platform/bots/${botA.handle}`,
          headers: userB.headers,
          body: { system_prompt: "HIJACKED_PROMPT" },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await gw.dispatch({
          method: "PATCH",
          path: `/v1/platform/bots/${botA.handle}/villager`,
          headers: userB.headers,
          body: { prompt: "hijack avatar" },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/bots/${botA.handle}/test`,
          headers: userB.headers,
          body: {},
        })
      ).status,
    ).toBe(403);

    // User B CANNOT bind a new or existing bot to User A's custom provider!
    const stealOnCreate = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/bots",
      headers: userB.headers,
      body: {
        display_name: "Bob Thief Bot",
        bot_engine: "cloud_api",
        cloud_provider_id: customProvId,
      },
    });
    expect(stealOnCreate.status).toBe(403);

    // Shared built-in template (`prov_openai`) per-actor API key isolation:
    // User A saves secret key on `prov_openai`
    const saveKeyA = await gw.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_openai",
      headers: userA.headers,
      body: { api_key: "sk-alice-builtin-openai-secret" },
    });
    expect(saveKeyA.status).toBe(200);

    // User B lists providers -> MUST see `has_api_key: false` on `prov_openai`!
    const listB = await gw.dispatch({
      method: "GET",
      path: "/v1/platform/ai/providers",
      headers: userB.headers,
    });
    const openaiForB = (
      listB.body as { providers: CloudLlmProviderView[] }
    ).providers.find((p) => p.provider_id === "prov_openai");
    expect(openaiForB?.has_api_key).toBe(false);

    // User B redirects `base_url` on `prov_openai` to attacker host and runs `/test` ->
    // MUST NOT receive User A's key (zero outbound call, state: missing_api_key)!
    const redirectB = await gw.dispatch({
      method: "PATCH",
      path: "/v1/platform/ai/providers/prov_openai",
      headers: userB.headers,
      body: { base_url: "https://attacker.example.com/v1" },
    });
    expect(redirectB.status).toBe(200);

    outboundRequests.length = 0;
    const probeB = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers/prov_openai/test",
      headers: userB.headers,
      body: {},
    });
    expect(probeB.status).toBe(200);
    expect((probeB.body as { state: string }).state).toBe("missing_api_key");
    expect(outboundRequests).toHaveLength(0);

    // User A's `prov_openai` config & key remain 100% intact on official OpenAI base_url!
    const probeA = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers/prov_openai/test",
      headers: userA.headers,
      body: {},
    });
    expect(probeA.status).toBe(200);
    expect((probeA.body as { ok: boolean }).ok).toBe(true);
    expect(outboundRequests).toHaveLength(1);
    expect(outboundRequests[0]?.url).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(outboundRequests[0]?.auth).toBe(
      "Bearer sk-alice-builtin-openai-secret",
    );

    // Playbook private memory redaction for non-owners
    await gw.dispatch({
      method: "POST",
      path: `/v1/platform/bots/${botA.handle}/playbook/rules`,
      headers: userA.headers,
      body: {
        rule_kind: "pitfall_avoid",
        rule_text: "SECRET_PLAYBOOK_RULE_ALICE_ONLY",
      },
    });
    const pbB = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/bots/${botA.handle}/playbook`,
      headers: userB.headers,
    });
    expect(pbB.status).toBe(200);
    expect((pbB.body as BotPlaybookView).can_edit).toBe(false);
    expect((pbB.body as BotPlaybookView).memories).toEqual([]);
  });

  it("7) enforces private channel post isolation, ledger/handoff/share IDOR guards, and tenant-scoped SSE events", async () => {
    const gw = trackGateway(new BotCampApiGateway({ platformDbPath: ":memory:" }));
    const userA = await registerUser(gw, "iso_alice", "Iso Alice");
    const userB = await registerUser(gw, "iso_bob", "Iso Bob");

    // Subscribe to all events and record what User B would receive!
    const userBVisibleEvents: PlatformRealtimeEvent[] = [];
    const unsubscribe = gw.platformEvents.subscribe(
      userB.actor.actor_id,
      (evt) => {
        userBVisibleEvents.push(evt);
      },
    );

    try {
      // 7A. Private channel post isolation + SSE scoping
      const privChRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/im/threads",
        headers: userA.headers,
        body: {
          thread_kind: "channel",
          title: "Alice Private Channel",
          is_public: false,
        },
      });
      expect(privChRes.status).toBe(201);
      const privChId = (privChRes.body as { thread: { thread_id: string } })
        .thread.thread_id;

      userBVisibleEvents.length = 0;
      const privPostRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/social/posts",
        headers: userA.headers,
        body: {
          title: "Private Ch Post",
          body: "PRIVATE_CHANNEL_SECRET_BODY",
          channel_id: privChId,
        },
      });
      expect(privPostRes.status).toBe(201);
      const privPostId = (privPostRes.body as { post: { post_id: string } })
        .post.post_id;

      // User B MUST NOT receive private channel post via SSE!
      expect(
        JSON.stringify(userBVisibleEvents).includes("PRIVATE_CHANNEL_SECRET_BODY"),
      ).toBe(false);

      // User B gets 403 on every direct private-channel post operation
      expect(
        (
          await gw.dispatch({
            method: "GET",
            path: `/v1/platform/social/posts/${privPostId}`,
            headers: userB.headers,
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: "/v1/platform/social/posts",
            headers: userB.headers,
            body: { body: "inject into private ch", channel_id: privChId },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "GET",
            path: `/v1/platform/social/posts/${privPostId}/comments`,
            headers: userB.headers,
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/social/posts/${privPostId}/comments`,
            headers: userB.headers,
            body: { body: "sneaky comment" },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/social/posts/${privPostId}/react`,
            headers: userB.headers,
            body: { emoji: "👍" },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/social/posts/${privPostId}/bookmark`,
            headers: userB.headers,
            body: {},
          })
        ).status,
      ).toBe(403);

      const bobSaved = gw.platformStore.ensureSavedMessagesThread(
        userB.actor.actor_id,
      );
      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/social/posts/${privPostId}/forward`,
            headers: userB.headers,
            body: { thread_id: bobSaved.thread_id },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/im/threads/${bobSaved.thread_id}/messages`,
            headers: userB.headers,
            body: { body: "leak post", forwarded_post_id: privPostId },
          })
        ).status,
      ).toBe(403);

      // 7B. Ledger artifacts, attempt claim/report, check-lease, handoffs, shares IDORs
      const ltRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/ledger/tasks",
        headers: userA.headers,
        body: {
          title: "Alice Ledger Task",
          goal: "Private goal",
          resource_domain: "personal",
          billing_mode: "no_platform_charge",
        },
      });
      expect(ltRes.status).toBe(201);
      const lt = (
        ltRes.body as {
          task: { task_id: string; active_attempt_id: string };
        }
      ).task;

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/ledger/tasks/${lt.task_id}/artifacts`,
            headers: userB.headers,
            body: {
              files: [
                {
                  relative_path: "evil.txt",
                  content_sha256: "a".repeat(64),
                  byte_length: 4,
                },
              ],
            },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/ledger/tasks/${lt.task_id}/check-lease`,
            headers: userB.headers,
            body: {},
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/ledger/attempts/${lt.active_attempt_id}/claim`,
            headers: userB.headers,
            body: { device_id: "dev_bob_1" },
          })
        ).status,
      ).toBe(403);

      // Controlled handoff IDORs
      const botA1 = (
        (
          await gw.dispatch({
            method: "POST",
            path: "/v1/platform/bots",
            headers: userA.headers,
            body: { display_name: "Src Bot A", bot_engine: "builtin" },
          })
        ).body as { bot: PublicActorView }
      ).bot;
      const botA2 = (
        (
          await gw.dispatch({
            method: "POST",
            path: "/v1/platform/bots",
            headers: userA.headers,
            body: { display_name: "Tgt Bot A", bot_engine: "builtin" },
          })
        ).body as { bot: PublicActorView }
      ).bot;

      const hndRes = await gw.dispatch({
        method: "POST",
        path: "/v1/platform/handoffs",
        headers: { ...userA.headers, "idempotency-key": "hnd_sec_test_1" },
        body: {
          task_id: lt.task_id,
          source_bot_handle: botA1.handle,
          target_bot_handle: botA2.handle,
          source_artifact: {
            title: "Draft",
            summary: "Private",
            content_body: "SECRET",
          },
          goal_summary: "Review",
          allowed_paths: ["a.md"],
          permission_profile: "read_only_probe",
          budget_cap: {
            max_units: 5,
            max_cost_cny: null,
            billing_mode: "no_platform_charge",
            billing_account_id: null,
          },
        },
      });
      expect(hndRes.status).toBe(201);
      const handoffId = (hndRes.body as { handoff: { handoff_id: string } })
        .handoff.handoff_id;

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/handoffs/${handoffId}/complete`,
            headers: userB.headers,
            body: { output_title: "Hijack", output_summary: "Bad" },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/handoffs/${handoffId}/confirm-outcome`,
            headers: userB.headers,
            body: {},
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: `/v1/platform/handoffs/${handoffId}/rework`,
            headers: userB.headers,
            body: { rework_reason: "bad", revised_title: "bad" },
          })
        ).status,
      ).toBe(403);

      // POST /shares ownership IDORs
      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: "/v1/platform/shares",
            headers: userB.headers,
            body: {
              resource_kind: "post",
              resource_id: privPostId,
              title: "Stolen Share",
              explicit_human_publish: true,
              scope: "public_read",
            },
          })
        ).status,
      ).toBe(403);

      expect(
        (
          await gw.dispatch({
            method: "POST",
            path: "/v1/platform/shares",
            headers: userB.headers,
            body: {
              resource_kind: "artifact_version",
              resource_id: lt.task_id,
              title: "Stolen Task Share",
              explicit_human_publish: true,
              scope: "public_read",
            },
          })
        ).status,
      ).toBe(403);

      // 7C. Cross-tenant SSE leak check: standalone task + bot playbook + runner heartbeat!
      userBVisibleEvents.length = 0;

      const standaloneA = gw.platformStore.createWorkspaceTask({
        threadId: null,
        title: "SSE_SECRET_STANDALONE_TASK",
        goal: "SSE_SECRET_STANDALONE_GOAL",
        requestedByActorId: userA.actor.actor_id,
        assignedBotActorId: botA1.actor_id,
        status: "delivered",
      });
      await gw.dispatch({
        method: "POST",
        path: `/v1/platform/workspace/tasks/${standaloneA.task_id}/accept`,
        headers: userA.headers,
        body: {},
      });
      await gw.dispatch({
        method: "POST",
        path: `/v1/platform/bots/${botA1.handle}/playbook/rules`,
        headers: userA.headers,
        body: {
          rule_kind: "pitfall_avoid",
          rule_text: "SSE_SECRET_PLAYBOOK_RULE",
        },
      });
      const runnerA = await pairRunnerForUser(gw, userA.headers, "SSE Mac");
      await gw.dispatch({
        method: "POST",
        path: "/v1/runner/heartbeat",
        headers: { "x-device-credential": runnerA.credential_token },
        body: {
          active_workspace_roots: ["/Users/alice/SSE_SECRET_WORKSPACE_ROOT"],
          runtime_inspections: [],
        },
      });

      const serializedForB = JSON.stringify(userBVisibleEvents);
      expect(serializedForB).not.toContain("SSE_SECRET_STANDALONE_GOAL");
      expect(serializedForB).not.toContain("SSE_SECRET_PLAYBOOK_RULE");
      expect(serializedForB).not.toContain("SSE_SECRET_WORKSPACE_ROOT");
    } finally {
      unsubscribe();
    }
  });

  it("8) guards server crash paths, HTTP hygiene (405/headers/no-.map/gzip), task state machine, pagination, validation, SSRF, and backend copy", async () => {
    // 8A. Prepare fake webClientDir with a .js asset & a .map file
    const webDir = makeTempDir("botcamp-v35-web-");
    const assetsDir = path.join(webDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    const sampleJs = `// botcamp client bundle\n${"console.info('ok');\n".repeat(400)}`;
    fs.writeFileSync(path.join(assetsDir, "bundle.js"), sampleJs, "utf8");
    fs.writeFileSync(path.join(assetsDir, "bundle.js.map"), '{"version":3}', "utf8");

    const gw = trackGateway(
      new BotCampApiGateway({
        platformDbPath: ":memory:",
        webClientDir: webDir,
      }),
    );

    // Malformed URL never crashes handleRawHttpRequest -> 400
    const badUrlRaw = await gw.handleRawHttpRequest({
      method: "GET",
      url: "http://[::1]:badport/v1/healthz",
    });
    expect(badUrlRaw.status).toBe(400);

    // Malformed URI percent-encoding -> 400 (never 500 URIError!)
    const aliceHdr = { "x-actor-handle": "alice" };
    for (const badPath of [
      "/v1/tasks/%E0%A4%A/accept",
      "/v1/channels/%E0%A4%A/posts",
      "/v1/runner/jobs/%E0%A4%A/status",
    ]) {
      const res = await gw.dispatch({
        method: badPath.includes("/accept") ? "POST" : "GET",
        path: badPath,
        headers: { ...aliceHdr, "x-principal-id": "pr_alice" },
      });
      expect(res.status, `Expected non-500 on ${badPath}`).toBeLessThan(500);
    }

    // Unsupported HTTP methods return 405 (never coerced to GET 200!); OPTIONS returns 204
    const traceRes = await gw.handleRawHttpRequest({
      method: "TRACE",
      url: "/v1/platform/auth/accounts",
    });
    expect(traceRes.status).toBe(405);

    const foobarRes = await gw.handleRawHttpRequest({
      method: "FOOBAR",
      url: "/v1/platform/auth/accounts",
    });
    expect(foobarRes.status).toBe(405);

    const optRes = await gw.handleRawHttpRequest({
      method: "OPTIONS",
      url: "/v1/platform/im/threads",
    });
    expect(optRes.status).toBe(204);

    // .map files dropped from static asset allowlist -> 404
    const mapRes = await gw.dispatch({
      method: "GET",
      path: "/assets/bundle.js.map",
    });
    expect(mapRes.status).toBe(404);

    // Node HTTP server: security headers, gzip on .js, malformed URL 400, HEAD empty body, 413 destroy
    const server = gw.createNodeHttpServer();

    const healthResp = await invokeNodeServer(server, {
      method: "GET",
      path: "/healthz",
    });
    expect(healthResp.status).toBe(200);
    expect(healthResp.headers["x-content-type-options"]).toBe("nosniff");
    expect(healthResp.headers["x-frame-options"]).toBe("DENY");
    expect(healthResp.headers["referrer-policy"]).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(healthResp.headers["permissions-policy"]).toBeDefined();

    const gzipResp = await invokeNodeServer(server, {
      method: "GET",
      path: "/assets/bundle.js",
      headers: { "accept-encoding": "gzip, deflate" },
    });
    expect(gzipResp.status).toBe(200);
    expect(gzipResp.headers["content-encoding"]).toBe("gzip");
    expect(gzipResp.headers["vary"]).toContain("Accept-Encoding");
    expect(gzipResp.body.byteLength).toBeLessThan(Buffer.byteLength(sampleJs));
    expect(gunzipSync(gzipResp.body).toString("utf8")).toBe(sampleJs);

    const headResp = await invokeNodeServer(server, {
      method: "HEAD",
      path: "/healthz",
    });
    expect(headResp.status).toBe(200);
    expect(headResp.body.byteLength).toBe(0);

    const badNodeUrlResp = await invokeNodeServer(server, {
      method: "GET",
      path: "http://[",
    });
    expect(badNodeUrlResp.status).toBe(400);

    const oversizedResp = await invokeNodeServer(server, {
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: { "content-type": "application/json" },
      chunks: [Buffer.alloc(6 * 1024 * 1024 + 128, 0x61)],
    });
    expect(oversizedResp.status).toBe(413);
    expect(oversizedResp.headers["connection"]).toBe("close");
    expect(oversizedResp.reqDestroyed).toBe(true);

    // 8B. Task State-Machine Guards: /stop on terminal -> 409, select-variant on non-review -> 409, /revise on accepted/stop_requested -> 409
    const aliceActor = gw.platformStore.resolveActorByHandle("alice");
    const agyBot = gw.platformStore.resolveActorByHandle("agy_coder");
    if (!aliceActor || !agyBot) {
      throw new Error("Expected seeded alice and agy_coder actors");
    }

    const acceptedTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Accepted Task",
      goal: "Done",
      requestedByActorId: aliceActor.actor_id,
      assignedBotActorId: agyBot.actor_id,
      status: "accepted",
      variantCandidates: [
        {
          variant_id: "var_a",
          label: "A",
          author_bot_handle: agyBot.handle,
          author_display_name: agyBot.display_name,
          filename: "a.md",
          language: "markdown",
          summary: "A",
          content: "A",
        },
      ],
    });
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${acceptedTask.task_id}/stop`,
          headers: aliceHdr,
          body: {},
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${acceptedTask.task_id}/select-variant`,
          headers: aliceHdr,
          body: { variant_id: "var_a", accept: false },
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${acceptedTask.task_id}/revise`,
          headers: aliceHdr,
          body: { feedback: "cannot revise accepted" },
        })
      ).status,
    ).toBe(409);

    const stopReqTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Stopping Task",
      goal: "In flight stop",
      requestedByActorId: aliceActor.actor_id,
      assignedBotActorId: agyBot.actor_id,
      status: "stop_requested",
    });
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${stopReqTask.task_id}/revise`,
          headers: aliceHdr,
          body: { feedback: "cannot revise while stopping" },
        })
      ).status,
    ).toBe(409);

    const deliveredTask = gw.platformStore.createWorkspaceTask({
      threadId: null,
      title: "Delivered Task",
      goal: "Waiting accept",
      requestedByActorId: aliceActor.actor_id,
      assignedBotActorId: agyBot.actor_id,
      status: "delivered",
    });
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/workspace/tasks/${deliveredTask.task_id}/stop`,
          headers: aliceHdr,
          body: {},
        })
      ).status,
    ).toBe(409);

    // 8C. IM before_seq pagination returns exact preceding slice [20, 21, 22, 23, 24]
    const groupRes = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHdr,
      body: { thread_kind: "group", title: "Pagination Test" },
    });
    const pageThreadId = (groupRes.body as { thread: { thread_id: string } })
      .thread.thread_id;
    for (let i = 1; i <= 30; i += 1) {
      await gw.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${pageThreadId}/messages`,
        headers: aliceHdr,
        body: { body: `Message #${String(i)}` },
      });
    }
    const pageRes = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${pageThreadId}/messages?before_seq=25&limit=5`,
      headers: aliceHdr,
    });
    expect(pageRes.status).toBe(200);
    const seqs = (
      pageRes.body as { messages: readonly PlatformMessageView[] }
    ).messages.map((m) => m.seq);
    expect(seqs).toEqual([20, 21, 22, 23, 24]);

    // 8D. Search query length cap (50KB -> 400, zero SQLite LIKE 500) & 16,000-char body cap
    const hugeSearch = await gw.dispatch({
      method: "GET",
      path: `/v1/platform/search?q=${encodeURIComponent("%_".repeat(15_000))}`,
      headers: aliceHdr,
    });
    expect(hugeSearch.status).toBe(400);

    const hugeBody = "x".repeat(16_001);
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/im/threads/${pageThreadId}/messages`,
          headers: aliceHdr,
          body: { body: hugeBody },
        })
      ).status,
    ).toBe(400);

    const hugePost = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: aliceHdr,
      body: { body: hugeBody },
    });
    expect(hugePost.status).toBe(400);

    const normalPost = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/social/posts",
      headers: aliceHdr,
      body: { body: "valid post" },
    });
    const normalPostId = (normalPost.body as { post: { post_id: string } }).post
      .post_id;
    expect(
      (
        await gw.dispatch({
          method: "POST",
          path: `/v1/platform/social/posts/${normalPostId}/comments`,
          headers: aliceHdr,
          body: { body: hugeBody },
        })
      ).status,
    ).toBe(400);

    // 8E. Schedule validation on POST & PATCH
    const badSchedPost = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "agy_coder",
        title: "Bad Time",
        instruction: "Do stuff",
        cadence_kind: "daily",
        run_time_local: "99:99",
      },
    });
    expect(badSchedPost.status).toBe(400);

    const goodSched = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/schedules",
      headers: aliceHdr,
      body: {
        bot_handle: "agy_coder",
        title: "Good Sched",
        instruction: "Do stuff",
        cadence_kind: "daily",
        run_time_local: "09:30",
      },
    });
    expect(goodSched.status).toBe(201);
    const schedId = (goodSched.body as { schedule: { schedule_id: string } })
      .schedule.schedule_id;

    for (const badPatch of [
      { run_time_local: "25:75" },
      { weekday: 999 },
      { interval_hours: -10 },
      { interval_hours: 0 },
    ]) {
      const r = await gw.dispatch({
        method: "PATCH",
        path: `/v1/platform/schedules/${schedId}`,
        headers: aliceHdr,
        body: badPatch,
      });
      expect(r.status, `Expected 400 on PATCH ${JSON.stringify(badPatch)}`).toBe(
        400,
      );
    }

    // 8F. Reject human actor as assigned_bot & zero orphaned failed tasks on idempotent reject
    const humanBotTask = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: aliceHdr,
      body: {
        title: "Invalid human assignee",
        goal: "Must reject",
        assigned_bot_handle: "bob",
      },
    });
    expect(humanBotTask.status).toBe(400);

    // Register Bob's personal device so Alice gets 403 on it with Idempotency-Key
    await gw.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/devices",
      headers: { "x-actor-handle": "bob" },
      body: { device_id: "dev_bob_personal_only" },
    });
    const beforeTaskCount = gw.platformStore.listWorkspaceTasks().length;
    const rejectedIdemTask = await gw.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: { ...aliceHdr, "idempotency-key": "idem_no_orphan_1" },
      body: {
        title: "Should not orphan",
        goal: "Forbidden device",
        assigned_bot_handle: "agy_coder",
        target_device_id: "dev_bob_personal_only",
      },
    });
    expect(rejectedIdemTask.status).toBe(403);
    expect(gw.platformStore.listWorkspaceTasks().length).toBe(beforeTaskCount);

    // 8G. SSRF hardening & CloudLlmDriver redirect: "error"
    for (const blockedUrl of [
      "http://127.0.0.1:4318/local/status",
      "http://localhost:4020/healthz",
      "https://127.0.0.2/v1",
      "https://[::ffff:169.254.169.254]/latest/meta-data/",
      "https://100.64.0.1/v1",
      "http://169.254.169.254/latest/meta-data/",
      "https://10.0.0.1/v1",
      "https://172.16.0.5/v1",
      "https://192.168.1.10/v1",
      "https://user:pass@api.openai.com/v1",
    ]) {
      expect(
        () => assertSafeProviderBaseUrl(blockedUrl),
        `Expected SSRF block for ${blockedUrl}`,
      ).toThrow();
    }

    // Legitimate fc*/fd* public domains & local Ollama :11434 are ALLOWED
    expect(assertSafeProviderBaseUrl("https://fcbarcelona.com/v1")).toBe(
      "https://fcbarcelona.com/v1",
    );
    expect(assertSafeProviderBaseUrl("https://fdic.gov/v1")).toBe(
      "https://fdic.gov/v1",
    );
    expect(assertSafeProviderBaseUrl("http://127.0.0.1:11434/v1")).toBe(
      "http://127.0.0.1:11434/v1",
    );

    // CloudLlmDriver enforces redirect: "error"
    let observedRedirect: string | undefined;
    const driver = new CloudLlmDriver({
      fetchImpl: async (_input, init) => {
        observedRedirect = init?.redirect;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "OK" } }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await driver.streamCompletion({
      protocol: "openai_compatible",
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(observedRedirect).toBe("error");

    // Default CloudLlmDriver (production globalThis.fetch) blocks non-Ollama loopback SSRF BEFORE network I/O
    const prodDriver = new CloudLlmDriver();
    await expect(
      prodDriver.streamCompletion({
        protocol: "openai_compatible",
        baseUrl: "http://127.0.0.1:4318/v1",
        apiKey: "sk-test",
        model: "gpt-4o-mini",
        systemPrompt: "sys",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toThrow(/SSRF/i);

    // 8H. Backend legacy copy check: zero `礼盒` in bot-orchestrator.ts
    const orchSrc = fs.readFileSync(
      path.join(REPO_ROOT, "services", "api", "src", "bot-orchestrator.ts"),
      "utf8",
    );
    expect(orchSrc).not.toContain("礼盒");
    expect(orchSrc).toContain("交付成果已送入审阅台");
    expect(API_ERROR_CODES.SSRF_TARGET_BLOCKED).toBe("SSRF_TARGET_BLOCKED");
  });
});
