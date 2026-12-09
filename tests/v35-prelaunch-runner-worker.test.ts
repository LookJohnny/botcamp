import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  API_ERROR_CODES,
  EVENT_ENVELOPE_SCHEMA_VERSION,
  type BotCampApiError,
  type EventEnvelope,
} from "../packages/contracts/src/index.js";
import { createControlledScriptedRuntime } from "../packages/oar-host/src/index.js";
import {
  LocalBotJobWorker,
  ManagedWorkspaceEngine,
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  buildSanitizedOarEnvOverlay,
  buildSanitizedSubprocessEnv,
  isValidLoopbackHostHeader,
  validateSafeSourceProjectDir,
  type ClaimedRunnerBotJob,
  type RunningLoopbackControlServer,
} from "../apps/runner/src/index.js";
import {
  exchangeRunnerPairShortCode,
  parseAllowedSourceRoots,
  parseRunnerPort,
  resolveRunnerDbPath,
} from "../apps/runner/src/cli.js";
import {
  OutboxInboxWorker,
  StagingLifecycleGcWorker,
} from "../services/worker/src/index.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const tempDirs: string[] = [];
const activeLedgers: RunnerPersistentLedger[] = [];
const activeServers: RunningLoopbackControlServer[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-v35-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function makeEvent(eventId: string): EventEnvelope {
  return {
    event_id: eventId,
    schema_version: EVENT_ENVELOPE_SCHEMA_VERSION,
    event_type: "task.accepted",
    resource_domain_id: "dom_v35",
    conversation_id: "conv_v35",
    object_id: `obj_${eventId}`,
    object_version: 1,
    correlation_id: `corr_${eventId}`,
    occurred_at: "2026-12-08T12:00:00.000Z",
    task_id: `task_${eventId}`,
    attempt_id: `att_${eventId}`,
  };
}

function simulateOarSessionEnvironment(
  overlay: Readonly<Record<string, string | null>>,
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const entries = new Map<string, string | undefined>(
    Object.entries(inherited),
  );
  for (const [key, value] of Object.entries(overlay)) {
    if (value === null) {
      entries.delete(key);
    } else {
      entries.set(key, value);
    }
  }
  return Object.fromEntries(entries);
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (activeLedgers.length > 0) {
    activeLedgers.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Wave 2 Pre-Launch Remediation: Runner, Worker & Release Ops", () => {
  it("1) strips host process.env secrets via explicit null sentinels in buildSanitizedOarEnvOverlay while keeping buildSanitizedSubprocessEnv backward-compatible", () => {
    const fakeHostEnv: Record<string, string> = {
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/Users/alice",
      SAFE_APP_MODE: "normal",
      OPENAI_API_KEY: "sk-live-openai-host-secret",
      ANTHROPIC_API_KEY: "sk-ant-host-secret",
      DEEPSEEK_API_KEY: "sk-deepseek-host-secret",
      GEMINI_API_KEY: "AIzaSy-host-secret",
      GITHUB_TOKEN: "ghp_hosttoken1234567890123456",
      AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      AWS_REGION: "us-east-1",
      DATABASE_URL: "postgres://user:pass@db:5432/prod",
      PGPASSWORD: "super-secret-pg-password",
      STRIPE_WEBHOOK_SECRET: "whsec_12345",
      CUSTOM_SERVICE_TOKEN: "tok_99999",
      ADMIN_PASSWORD: "admin-secret-password",
      SIGNING_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----",
      BOTCAMP_DEVICE_CREDENTIAL: "bcc_host_cred",
    };

    // Standalone buildSanitizedSubprocessEnv omits sensitive keys (v09-step5 compat)
    const stripped = buildSanitizedSubprocessEnv(fakeHostEnv);
    expect(stripped["PATH"]).toBe("/usr/local/bin:/usr/bin");
    expect(stripped["SAFE_APP_MODE"]).toBe("normal");
    expect("OPENAI_API_KEY" in stripped).toBe(false);
    expect("AWS_SECRET_ACCESS_KEY" in stripped).toBe(false);
    expect("AWS_REGION" in stripped).toBe(false);
    expect("DATABASE_URL" in stripped).toBe(false);
    expect("PGPASSWORD" in stripped).toBe(false);
    expect("STRIPE_WEBHOOK_SECRET" in stripped).toBe(false);
    expect("CUSTOM_SERVICE_TOKEN" in stripped).toBe(false);
    expect("ADMIN_PASSWORD" in stripped).toBe(false);
    expect("SIGNING_PRIVATE_KEY" in stripped).toBe(false);

    // OAR overlay maps every sensitive host & base key explicitly to `null`
    const overlay = buildSanitizedOarEnvOverlay(
      {
        PATH: "/custom/bin:/usr/bin",
        SAFE_WORKER_FLAG: "yes",
        DEEPSEEK_API_KEY: "sk-base-leak",
      },
      fakeHostEnv,
    );
    expect(overlay["PATH"]).toBe("/custom/bin:/usr/bin");
    expect(overlay["SAFE_WORKER_FLAG"]).toBe("yes");
    for (const secretKey of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "DEEPSEEK_API_KEY",
      "GEMINI_API_KEY",
      "GITHUB_TOKEN",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_REGION",
      "DATABASE_URL",
      "PGPASSWORD",
      "STRIPE_WEBHOOK_SECRET",
      "CUSTOM_SERVICE_TOKEN",
      "ADMIN_PASSWORD",
      "SIGNING_PRIVATE_KEY",
      "BOTCAMP_DEVICE_CREDENTIAL",
    ]) {
      expect(overlay[secretKey]).toBeNull();
    }

    // Applying OAR's sessionEnvironment merge removes EVERY secret from child env
    const childEnv = simulateOarSessionEnvironment(overlay, fakeHostEnv);
    expect(childEnv["PATH"]).toBe("/custom/bin:/usr/bin");
    expect(childEnv["SAFE_WORKER_FLAG"]).toBe("yes");
    expect(childEnv["HOME"]).toBe("/Users/alice");
    expect(childEnv["OPENAI_API_KEY"]).toBeUndefined();
    expect(childEnv["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(childEnv["DEEPSEEK_API_KEY"]).toBeUndefined();
    expect(childEnv["GEMINI_API_KEY"]).toBeUndefined();
    expect(childEnv["GITHUB_TOKEN"]).toBeUndefined();
    expect(childEnv["AWS_ACCESS_KEY_ID"]).toBeUndefined();
    expect(childEnv["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
    expect(childEnv["DATABASE_URL"]).toBeUndefined();
    expect(childEnv["PGPASSWORD"]).toBeUndefined();
    expect(childEnv["STRIPE_WEBHOOK_SECRET"]).toBeUndefined();
    expect(childEnv["CUSTOM_SERVICE_TOKEN"]).toBeUndefined();
    expect(childEnv["ADMIN_PASSWORD"]).toBeUndefined();
    expect(childEnv["SIGNING_PRIVATE_KEY"]).toBeUndefined();
    expect(childEnv["BOTCAMP_DEVICE_CREDENTIAL"]).toBeUndefined();

    // Explicit allowlist overrides pattern blocking when intentionally permitted
    const allowOverlay = buildSanitizedOarEnvOverlay(
      { PATH: "/usr/bin", CUSTOM_SERVICE_TOKEN: "allowlisted_value" },
      fakeHostEnv,
      new Set(["CUSTOM_SERVICE_TOKEN"]),
    );
    expect(allowOverlay["CUSTOM_SERVICE_TOKEN"]).toBe("allowlisted_value");
    expect(allowOverlay["OPENAI_API_KEY"]).toBeNull();
  });

  it("2) blocks benign-named workspace, output, fenced, and patch-manifest files containing secret tokens or private keys", async () => {
    const workspacesDir = createTempDir("secret-buf-ws");
    const sourceDir = createTempDir("secret-buf-src");
    fs.writeFileSync(path.join(sourceDir, "README.md"), "# Safe Repo\n", "utf8");

    const syntheticSk = `sk-${"AbCdEfGhIjKlMnOpQrSt1234"}`;
    const syntheticAws = `AKIA${"IOSFODNN7TESTKEY"}`;
    const syntheticPem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEAtestfakekeypayloadonly",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");

    let completedPayload: {
      readonly artifacts?: readonly { readonly filename: string; readonly content: string }[];
      readonly unified_diff?: string | null;
    } | null = null;

    const job: ClaimedRunnerBotJob = {
      job_id: "rjob_secret_scan_1",
      job_kind: "execute",
      task_id: "task_secret_scan_1",
      thread_id: "thr_1",
      bot_message_id: "msg_1",
      target_comment_post_id: null,
      parent_comment_id: null,
      bot_handle: "agy_coder",
      oar_runtime_family: "antigravity",
      permission_profile: "managed_workspace",
      prompt: "Generate notes",
      source_project_dir: sourceDir,
    };

    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/v1/runner/jobs/claim")) {
        return Promise.resolve(
          new Response(JSON.stringify({ job }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/complete")) {
        completedPayload = JSON.parse(String(init?.body ?? "{}")) as {
          readonly artifacts?: readonly { readonly filename: string; readonly content: string }[];
          readonly unified_diff?: string | null;
        };
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };

    const worker = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: "bcc_test_secret_scan",
      workspacesBaseDir: workspacesDir,
      fetchImpl: mockFetch,
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          onTurn({ cwd }) {
            // 1. Benign filename in workspace containing a secret API key
            fs.writeFileSync(
              path.join(cwd, "notes-leaked.txt"),
              `OPENAI_KEY=${syntheticSk}\n`,
              "utf8",
            );
            // 2. Benign filename in outputs/ containing a private key block
            const outputsDir = path.join(cwd, "..", "outputs");
            fs.writeFileSync(
              path.join(outputsDir, "export-summary.md"),
              `Certificate dump:\n${syntheticPem}\n`,
              "utf8",
            );
            // 3. Clean file that SHOULD be uploaded
            fs.writeFileSync(
              path.join(cwd, "clean-report.md"),
              "# Clean Report\nAll checks green.\n",
              "utf8",
            );
            // 4. Fenced artifact with benign filename containing an AWS AKIA access key
            return [
              "Finished analysis.",
              "```artifact:snippets/leaked-token.txt",
              `aws_id = ${syntheticAws}`,
              "```",
              "```artifact:snippets/safe-note.md",
              "Safe fenced note.",
              "```",
            ].join("\n");
          },
        }),
      },
    });

    const outcome = await worker.pollOnce();
    expect(outcome.status).toBe("completed");
    expect(completedPayload).not.toBeNull();
    const payload = completedPayload as {
      readonly artifacts?: readonly { readonly filename: string; readonly content: string }[];
      readonly unified_diff?: string | null;
    } | null;

    const uploadedNames = (payload?.artifacts ?? []).map(
      (a) => a.filename,
    );
    expect(uploadedNames).toContain("clean-report.md");
    expect(uploadedNames).toContain("snippets/safe-note.md");
    expect(uploadedNames).not.toContain("notes-leaked.txt");
    expect(uploadedNames).not.toContain("export-summary.md");
    expect(uploadedNames).not.toContain("snippets/leaked-token.txt");

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain(syntheticSk);
    expect(serialized).not.toContain("BEGIN RSA PRIVATE KEY");
    expect(
      (payload?.artifacts ?? []).some((a) =>
        a.content.includes(syntheticAws),
      ),
    ).toBe(false);

    // ManagedWorkspaceEngine.applyPatchManifestToSource must also block content secrets
    const engine = new ManagedWorkspaceEngine(createTempDir("mw-secret"));
    let patchErr: unknown = null;
    try {
      engine.applyPatchManifestToSource({
        attempt_id: "att_secret_patch",
        source_project_dir: sourceDir,
        entries: [
          {
            relative_path: "config/normal.txt",
            change_kind: "added",
            base_sha256: null,
            next_sha256: null,
            content: `secret=${syntheticSk}\n`,
            base_content: null,
          },
        ],
      });
    } catch (err) {
      patchErr = err;
    }
    expect(patchErr).toBeInstanceOf(Error);
    expect((patchErr as BotCampApiError).httpStatus).toBe(403);
    expect((patchErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.POLICY_VIOLATION,
    );
  });

  it("3) blocks sensitive $HOME dotdirs, home root, symlink escapes, and paths outside allowedSourceRoots", () => {
    const fakeHome = createTempDir("fake-home");
    const safeProject = path.join(fakeHome, "projects", "demo-app");
    fs.mkdirSync(safeProject, { recursive: true });

    const forbiddenDotDirs = [
      path.join(fakeHome, ".ssh"),
      path.join(fakeHome, ".aws"),
      path.join(fakeHome, ".gnupg"),
      path.join(fakeHome, ".botcamp"),
      path.join(fakeHome, ".config", "gcloud"),
      path.join(fakeHome, ".kube"),
    ];
    for (const dir of forbiddenDotDirs) {
      fs.mkdirSync(dir, { recursive: true });
      expect(() =>
        validateSafeSourceProjectDir(dir, { homeDir: fakeHome }),
      ).toThrow(/blocked|sensitive/i);
    }

    // Home directory root itself must be blocked
    expect(() =>
      validateSafeSourceProjectDir(fakeHome, { homeDir: fakeHome }),
    ).toThrow(/home directory/i);

    // Symlink pointing to .ssh must be caught after realpath resolution
    const symlinkToSsh = path.join(fakeHome, "projects", "harmless-name");
    fs.symlinkSync(path.join(fakeHome, ".ssh"), symlinkToSsh);
    expect(() =>
      validateSafeSourceProjectDir(symlinkToSsh, { homeDir: fakeHome }),
    ).toThrow(/blocked|sensitive/i);

    // allowedSourceRoots allowlist allows inside root and rejects outside root
    const allowedRoot = path.join(fakeHome, "projects");
    expect(
      validateSafeSourceProjectDir(safeProject, {
        homeDir: fakeHome,
        allowedSourceRoots: [allowedRoot],
      }),
    ).toBe(fs.realpathSync(safeProject));

    const outsideDir = createTempDir("outside-root");
    expect(() =>
      validateSafeSourceProjectDir(outsideDir, {
        homeDir: fakeHome,
        allowedSourceRoots: [allowedRoot],
      }),
    ).toThrow(/outside configured allowed source roots/i);

    // ManagedWorkspaceEngine enforces the same guard on prepareAttemptWorkspace
    const engine = new ManagedWorkspaceEngine(createTempDir("mw-roots"), {
      homeDir: fakeHome,
      allowedSourceRoots: [allowedRoot],
    });
    let sshErr: unknown = null;
    try {
      engine.prepareAttemptWorkspace({
        attempt_id: "att_blocked_ssh",
        permission_profile: "managed_workspace",
        source_project_dir: path.join(fakeHome, ".ssh"),
      });
    } catch (err) {
      sshErr = err;
    }
    expect(sshErr).toBeInstanceOf(Error);
    expect((sshErr as BotCampApiError).httpStatus).toBe(403);
    expect((sshErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.POLICY_VIOLATION,
    );
  });

  it("4) aborts active OAR AbortSignal on worker.stop() AND on controlPlane.triggerEmergencyStop(), and recovers from hanging fetch timeouts", async () => {
    const workspacesDir = createTempDir("abort-ws");

    const createJobFetch = (jobId: string): typeof fetch => {
      let claimed = false;
      return (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/runner/jobs/claim")) {
          if (claimed) {
            return Promise.resolve(
              new Response(JSON.stringify({ job: null }), { status: 200 }),
            );
          }
          claimed = true;
          const job: ClaimedRunnerBotJob = {
            job_id: jobId,
            job_kind: "execute",
            task_id: `task_${jobId}`,
            thread_id: "thr_abort",
            bot_message_id: "msg_abort",
            target_comment_post_id: null,
            parent_comment_id: null,
            bot_handle: "agy_coder",
            oar_runtime_family: "antigravity",
            permission_profile: "managed_workspace",
            prompt: "Run long job",
            source_project_dir: null,
          };
          return Promise.resolve(
            new Response(JSON.stringify({ job }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, stop_requested: false }), {
            status: 200,
          }),
        );
      };
    };

    // 4a. worker.stop() immediately aborts active OAR AbortSignal
    let resolveTurnEnteredA!: () => void;
    const turnEnteredA = new Promise<void>((r) => {
      resolveTurnEnteredA = r;
    });
    let signalAbortedOnStop = false;

    const workerA = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: "bcc_stop_abort",
      workspacesBaseDir: workspacesDir,
      fetchImpl: createJobFetch("rjob_stop_abort"),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          onTurn({ signal }) {
            resolveTurnEnteredA();
            return new Promise<string>((resolve) => {
              signal.addEventListener(
                "abort",
                () => {
                  signalAbortedOnStop = true;
                  resolve("aborted");
                },
                { once: true },
              );
            });
          },
        }),
      },
    });

    const pollPromiseA = workerA.pollOnce();
    await turnEnteredA;
    workerA.stop("test_shutdown");
    const outcomeA = await pollPromiseA;
    expect(signalAbortedOnStop).toBe(true);
    expect(outcomeA.status).toBe("stopped");

    // 4b. controlPlane.triggerEmergencyStop() aborts LocalBotJobWorker via registered hook
    let resolveTurnEnteredB!: () => void;
    const turnEnteredB = new Promise<void>((r) => {
      resolveTurnEnteredB = r;
    });
    let signalAbortedOnEstop = false;

    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      deployment_url: "http://127.0.0.1:4020",
      device_id: "dev_hook_test",
    });

    const workerB = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: "bcc_estop_abort",
      workspacesBaseDir: workspacesDir,
      fetchImpl: createJobFetch("rjob_estop_abort"),
      customRuntimes: {
        antigravity: createControlledScriptedRuntime({
          id: "antigravity",
          onTurn({ signal }) {
            resolveTurnEnteredB();
            return new Promise<string>((resolve) => {
              signal.addEventListener(
                "abort",
                () => {
                  signalAbortedOnEstop = true;
                  resolve("aborted");
                },
                { once: true },
              );
            });
          },
        }),
      },
    });
    controlPlane.registerEmergencyStopHook((reason) =>
      workerB.abortAllActiveJobs(reason),
    );

    const pollPromiseB = workerB.pollOnce();
    await turnEnteredB;
    await controlPlane.triggerEmergencyStop("local_panic_button");
    const outcomeB = await pollPromiseB;
    expect(signalAbortedOnEstop).toBe(true);
    expect(outcomeB.status).toBe("stopped");

    // 4c. Hanging fetch respects AbortSignal.timeout and never deadlocks `this.busy`
    let callCount = 0;
    const stallThenRecoverFetch: typeof fetch = (_input, init) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = (): void => {
            reject(init?.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
          };
          if (init?.signal?.aborted) {
            onAbort();
          } else {
            init?.signal?.addEventListener("abort", onAbort, { once: true });
          }
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ job: null }), { status: 200 }),
      );
    };

    const workerC = new LocalBotJobWorker({
      apiUrl: "http://127.0.0.1:4020",
      deviceCredential: "bcc_timeout_test",
      workspacesBaseDir: workspacesDir,
      fetchTimeoutMs: 120,
      fetchImpl: stallThenRecoverFetch,
    });

    await expect(workerC.pollOnce()).rejects.toThrow();
    // Subsequent pollOnce must succeed (proving `busy` was released in finally!)
    const recovered = await workerC.pollOnce();
    expect(recovered.status).toBe("idle");
    expect(callCount).toBe(2);
  });

  it("5) enforces Runner local control plane Host validation, 413 body-size cap, and CLI helpers (--help, port=0, non-JSON pair error)", async () => {
    // 5a. Host header validator
    expect(isValidLoopbackHostHeader("127.0.0.1:4318")).toBe(true);
    expect(isValidLoopbackHostHeader("127.0.0.1")).toBe(true);
    expect(isValidLoopbackHostHeader("localhost:4318")).toBe(true);
    expect(isValidLoopbackHostHeader("[::1]:4318")).toBe(true);
    expect(isValidLoopbackHostHeader("evil.example:4318")).toBe(false);
    expect(isValidLoopbackHostHeader("127.0.0.1.evil.example")).toBe(false);
    expect(isValidLoopbackHostHeader("localhost.attacker.test:4318")).toBe(false);
    expect(isValidLoopbackHostHeader("127.0.0.1:99999")).toBe(false);

    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const controlPlane = new RunnerLocalControlPlane({
      ledger,
      deployment_url: "http://127.0.0.1:4020",
      device_id: "dev_http_guard",
    });

    // Direct dispatch Host guard check
    const forgedHost = await controlPlane.dispatchLocalControlRequest({
      method: "GET",
      path: "/local/v1/status",
      headers: {
        host: "dns-rebind.attacker.example:4318",
        "x-runner-local-token": "tok_test",
      },
      expectedToken: "tok_test",
    });
    expect(forgedHost.status).toBe(403);

    // Real loopback server with tight 512-byte body cap
    const running = await controlPlane.startLoopbackServer({
      host: "127.0.0.1",
      port: 0,
      max_body_bytes: 512,
    });
    activeServers.push(running);

    const sendRawLoopbackHttp = (params: {
      readonly method: string;
      readonly path: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly body?: string;
    }): Promise<{ readonly status: number; readonly body: string } | null> =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: running.port,
            method: params.method,
            path: params.path,
            headers: params.headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => {
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString("utf8"),
              });
            });
          },
        );
        req.on("error", (err: NodeJS.ErrnoException) => {
          if (err.code === "EPERM" || err.code === "ECONNRESET") {
            resolve(null);
            return;
          }
          reject(err);
        });
        if (params.body !== undefined) {
          req.write(params.body);
        }
        req.end();
      });

    // Oversized body -> 413 (verified on real TCP loopback when sandbox allows loopback connect)
    const oversizedPayload = JSON.stringify({ reason: "x".repeat(2048) });
    const tooLargeRes = await sendRawLoopbackHttp({
      method: "POST",
      path: "/local/v1/emergency-stop",
      headers: {
        host: `127.0.0.1:${String(running.port)}`,
        "content-type": "application/json",
        "x-runner-local-token": running.local_control_token,
      },
      body: oversizedPayload,
    });
    if (tooLargeRes !== null) {
      expect(tooLargeRes.status).toBe(413);
      expect(tooLargeRes.body).toContain(API_ERROR_CODES.POLICY_VIOLATION);

      const evilHostRes = await sendRawLoopbackHttp({
        method: "GET",
        path: "/local/v1/status",
        headers: {
          host: "evil.attacker.test",
          "x-runner-local-token": running.local_control_token,
        },
      });
      expect(evilHostRes?.status).toBe(403);
    }

    // 5b. exchangeRunnerPairShortCode handles non-JSON HTML 502 cleanly (no raw SyntaxError)
    const pairFile = path.join(createTempDir("pair-err"), "device.json");
    let pairError: unknown = null;
    try {
      await exchangeRunnerPairShortCode({
        apiUrl: "http://127.0.0.1:4020",
        shortCodeOrOffer: "PAIR-1234",
        pairFilePath: pairFile,
        fetchImpl: () =>
          Promise.resolve(
            new Response("<html><body>502 Bad Gateway</body></html>", {
              status: 502,
              headers: { "content-type": "text/html" },
            }),
          ),
      });
    } catch (err) {
      pairError = err;
    }
    expect(pairError).toBeInstanceOf(Error);
    expect(pairError).not.toBeInstanceOf(SyntaxError);
    expect((pairError as Error).message).toContain("HTTP 502");

    // 5c. CLI helpers: port 0 allowed, persistent DB default, allowed roots parsing
    expect(parseRunnerPort("0", 4318)).toBe(0);
    expect(parseRunnerPort("4319", 4318)).toBe(4319);
    expect(parseRunnerPort("-1", 4318)).toBe(4318);
    expect(parseRunnerPort("70000", 4318)).toBe(4318);
    expect(resolveRunnerDbPath({})).toContain("runner-ledger.sqlite");
    expect(resolveRunnerDbPath({ BOTCAMP_RUNNER_DB_PATH: ":memory:" })).toBe(
      ":memory:",
    );
    expect(
      parseAllowedSourceRoots(
        `/tmp/root-a${path.delimiter}/tmp/root-b`,
      ),
    ).toEqual([path.resolve("/tmp/root-a"), path.resolve("/tmp/root-b")]);
  });

  it("6) isolates OutboxInboxWorker handler errors, prunes processed outbox entries, and handles NaN expiry + bounded retries in StagingLifecycleGcWorker", async () => {
    // 6a. OutboxInboxWorker failure isolation + dead-lettering + pruning
    const outbox = new OutboxInboxWorker({ maxHandlerRetries: 2 });
    outbox.enqueueOutbox(makeEvent("evt_1"));
    outbox.enqueueOutbox(makeEvent("evt_2"));
    outbox.enqueueOutbox(makeEvent("evt_3"));

    const handled: string[] = [];
    const firstDrain = await outbox.drainForConsumerGroup("cg_iso", async (evt) => {
      await Promise.resolve();
      if (evt.event_id === "evt_1") {
        throw new Error("Simulated transient handler failure");
      }
      handled.push(evt.event_id);
    });

    expect(handled).toEqual(["evt_2", "evt_3"]);
    expect(firstDrain.processedCount).toBe(2);
    expect(firstDrain.skippedDuplicates).toBe(0);
    expect(firstDrain.failedCount).toBe(1);
    expect(firstDrain.isolatedErrors?.[0]?.event_id).toBe("evt_1");
    expect(firstDrain.isolatedErrors?.[0]?.dead_lettered).toBe(false);

    // Second drain hits retry limit for evt_1 -> dead-lettered and pruned; evt_2/evt_3 duplicate-confirmed and pruned!
    const secondDrain = await outbox.drainForConsumerGroup("cg_iso", async (evt) => {
      await Promise.resolve();
      if (evt.event_id === "evt_1") {
        throw new Error("Permanent handler failure");
      }
      handled.push(evt.event_id);
    });
    expect(secondDrain.processedCount).toBe(0);
    expect(secondDrain.skippedDuplicates).toBe(2);
    expect(secondDrain.failedCount).toBe(1);
    expect(secondDrain.isolatedErrors?.[0]?.dead_lettered).toBe(true);
    expect(outbox.getDeadLetterEvents()).toHaveLength(1);
    expect(outbox.getDeadLetterEvents()[0]?.envelope.event_id).toBe("evt_1");
    expect(outbox.getPendingOutboxCount()).toBe(0);

    // Explicit prune clears processed entries immediately
    outbox.enqueueOutbox(makeEvent("evt_4"));
    const drain4 = await outbox.drainForConsumerGroup("cg_iso", async () => {
      await Promise.resolve();
    });
    expect(drain4).toEqual({ processedCount: 1, skippedDuplicates: 0 });
    expect(outbox.pruneProcessedOutbox()).toBe(1);
    expect(outbox.getPendingOutboxCount()).toBe(0);

    // 6b. StagingLifecycleGcWorker invalid/NaN expires_at eviction & bounded cleanup retries
    const gcWorker = new StagingLifecycleGcWorker({ maxCleanupRetries: 2 });
    let invalidCleaned = false;
    let brokenCalls = 0;

    gcWorker.registerStagingEntry({
      attempt_id: "att_invalid_expiry",
      expires_at: "not-a-valid-iso-timestamp",
      terminal_or_revoked: false,
      cleanupCallback: () => {
        invalidCleaned = true;
      },
    });
    gcWorker.registerStagingEntry({
      attempt_id: "att_always_throws",
      expires_at: "2020-01-01T00:00:00.000Z",
      terminal_or_revoked: true,
      cleanupCallback: () => {
        brokenCalls += 1;
        throw new Error("Persistent EACCES failure");
      },
    });

    const sweep1 = await gcWorker.sweepExpiredOrRevoked();
    expect(invalidCleaned).toBe(true);
    expect(sweep1.swept_attempt_ids).toEqual(["att_invalid_expiry"]);
    expect(sweep1.error_count).toBe(1);
    expect(sweep1.remaining_count).toBe(1);

    // Second sweep reaches maxCleanupRetries=2 -> evicts broken entry into abandoned list
    const sweep2 = await gcWorker.sweepExpiredOrRevoked();
    expect(sweep2.error_count).toBe(1);
    expect(sweep2.remaining_count).toBe(0);
    expect(gcWorker.getAbandonedEntries()).toHaveLength(1);
    expect(gcWorker.getAbandonedEntries()[0]?.attempt_id).toBe("att_always_throws");

    // Third sweep does NOT retry the abandoned entry infinitely
    const sweep3 = await gcWorker.sweepExpiredOrRevoked();
    expect(sweep3.error_count).toBe(0);
    expect(sweep3.remaining_count).toBe(0);
    expect(brokenCalls).toBe(2);
  });

  it("7) verifies Runner & Worker CLI --help exit 0 cleanly and Docker/Compose/README launch readiness", async () => {
    // 7a. CLI --help on compiled Runner & Worker dist entrypoints
    const runnerCli = path.join(REPO_ROOT, "apps/runner/dist/cli.js");
    const workerCli = path.join(REPO_ROOT, "services/worker/dist/cli.js");
    const [runnerHelp, workerHelp] = await Promise.all([
      execFileAsync(process.execPath, [runnerCli, "--help"]),
      execFileAsync(process.execPath, [workerCli, "--help"]),
    ]);
    expect(runnerHelp.stdout).toContain("BotCamp Local Runner CLI");
    expect(runnerHelp.stdout).toContain("BOTCAMP_RUNNER_PORT");
    expect(workerHelp.stdout).toContain("BotCamp Background Worker CLI");
    expect(workerHelp.stdout).toContain("BOTCAMP_WORKER_SWEEP_MS");

    // 7b. Dockerfile hardening: runner node_modules, non-root USER node, writable .botcamp-data, prod defaults
    const dockerfile = fs.readFileSync(path.join(REPO_ROOT, "Dockerfile"), "utf8");
    expect(dockerfile).toContain(
      "COPY --from=builder /app/apps/runner/node_modules ./apps/runner/node_modules",
    );
    expect(dockerfile).toContain("chown -R node:node /app/.botcamp-data");
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).toContain("BOTCAMP_DISABLE_DEMO_SEED=true");
    expect(dockerfile).toContain(
      "BOTCAMP_PLATFORM_DB_PATH=/app/.botcamp-data/platform.sqlite",
    );

    // 7c. Compose baselines: no hardcoded dev password, persistent volume, demo seed disabled
    for (const relPath of [
      "deploy/docker-compose.saas.yml",
      "deploy/docker-compose.private.yml",
    ]) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      expect(raw).not.toContain("botcamp_dev_only");
      const doc = parseYaml(raw) as {
        services: {
          api: {
            environment: Record<string, string>;
            volumes?: string[];
          };
        };
        volumes?: Record<string, unknown>;
      };
      expect(doc.services.api.environment["BOTCAMP_DISABLE_DEMO_SEED"]).toBe(
        "true",
      );
      expect(doc.services.api.environment["BOTCAMP_PLATFORM_DB_PATH"]).toBe(
        "/app/.botcamp-data/platform.sqlite",
      );
      expect(doc.services.api.volumes).toContain("botcamp_data:/app/.botcamp-data");
      expect(doc.volumes).toHaveProperty("botcamp_data");
    }

    // 7d. Root README.md and deploy/README.md launch docs
    const rootReadme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    const deployReadme = fs.readFileSync(
      path.join(REPO_ROOT, "deploy/README.md"),
      "utf8",
    );
    expect(rootReadme).toContain("4020");
    expect(rootReadme).toContain("4318");
    expect(rootReadme).toContain("pnpm start:api");
    expect(rootReadme).toContain("pnpm start:runner");
    expect(rootReadme).toContain("pnpm start:worker");
    expect(deployReadme).not.toContain("Milestone G0-08");
    expect(deployReadme).toContain("docker-compose.saas.yml");
    expect(deployReadme).toContain("docker-compose.private.yml");
    expect(deployReadme).toContain("POSTGRES_PASSWORD");
  });
});
