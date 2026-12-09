import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  type ApiErrorCode,
  type ApiErrorEnvelope,
  type BotCampApiError,
} from "../packages/contracts/src/index.js";
import {
  BotCampApiGateway,
  type DataPlaneArtifactUploadResponse,
} from "../services/api/src/index.js";
import {
  ManagedWorkspaceEngine,
  RunnerDataPlaneTransfer,
  classifySensitiveSecretFile,
  isSensitiveSecretFile,
} from "../apps/runner/src/index.js";

const tempRoots: string[] = [];
const activeEngines: { engine: ManagedWorkspaceEngine; attemptIds: string[] }[] =
  [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function expectBotCampApiError(
  err: unknown,
  expectedHttpStatus: number,
  expectedCode: ApiErrorCode,
): BotCampApiError {
  expect(err).toBeInstanceOf(Error);
  const apiErr = err as BotCampApiError;
  expect(apiErr.name).toBe("BotCampApiError");
  expect(apiErr.httpStatus).toBe(expectedHttpStatus);
  expect(apiErr.code).toBe(expectedCode);
  expect(typeof apiErr.toEnvelope).toBe("function");
  return apiErr;
}

function restoreWritableRecursiveNoFollow(rootDir: string): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  function visit(currentDir: string): void {
    const lst = fs.lstatSync(currentDir);
    if (lst.isSymbolicLink()) {
      return;
    }
    if (lst.isDirectory()) {
      fs.chmodSync(currentDir, 0o700);
      for (const entry of fs.readdirSync(currentDir)) {
        visit(path.join(currentDir, entry));
      }
    } else if (lst.isFile()) {
      fs.chmodSync(currentDir, 0o600);
    }
  }
  visit(rootDir);
}

afterEach(() => {
  while (activeEngines.length > 0) {
    const rec = activeEngines.pop();
    if (!rec) continue;
    for (const attemptId of rec.attemptIds) {
      rec.engine.cleanupAttemptWorkspace(attemptId);
    }
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir && fs.existsSync(dir)) {
      restoreWritableRecursiveNoFollow(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Step 3 (TASK-V07-STEP3): Scoped Data Plane, Dual-Tier Credentials, Path-Escape Defense & Secret Filtering", () => {
  it("AT-04 / AT-34: enforces dual-tier credential isolation and blocks prompt-injected lateral reads across same user's domains", async () => {
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });

    // Alice owns Conversation A (authorized citation) and Private Conversation B (confidential payroll)
    gateway.policy.registerPrincipal({
      principal_id: "pr_alice",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_alice",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_alice_conv_a",
      domain_kind: "personal",
      owner_principal_id: "pr_alice",
      organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_alice_private_b",
      domain_kind: "personal",
      owner_principal_id: "pr_alice",
      organization_id: null,
    });

    const allowedBody = "# Architecture Note\nOnly this approved doc may be staged.\n";
    gateway.policy.putDomainObject({
      object_id: "obj_allowed_doc",
      resource_domain_id: "dom_alice_conv_a",
      object_kind: "file",
      version: 1,
      title: "architecture-note.md",
      body_text: allowedBody,
      allow_external_publish: false,
    });
    gateway.policy.putDomainObject({
      object_id: "obj_secret_payroll",
      resource_domain_id: "dom_alice_private_b",
      object_kind: "file",
      version: 1,
      title: "2026-payroll-confidential.csv",
      body_text: "employee,salary\nalice,999999\n",
      allow_external_publish: false,
    });

    // 1. Control-plane DeviceControlCredential works ONLY for runner control ops (heartbeat = 200)
    const deviceCred = gateway.dataPlane.issueDeviceControlCredential({
      device_id: "dev_macbook_alice",
      owner_principal_id: "pr_alice",
    });
    expect(deviceCred.claims.credential_kind).toBe("device_control");
    expect(deviceCred.claims.can_access_business_data).toBe(false);

    const hb = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": deviceCred.raw_token },
    });
    expect(hb.status).toBe(200);
    expect((hb.body as { ok: boolean; device_id: string }).ok).toBe(true);
    expect((hb.body as { ok: boolean; device_id: string }).device_id).toBe(
      "dev_macbook_alice",
    );

    // 2. DeviceControlCredential MUST be blocked (403 FORBIDDEN_RESOURCE_DOMAIN) from /v1/search,
    //    /v1/tasks, /v1/directory, and /v1/data-plane/* regardless of header placement!
    const devSearch = await gateway.dispatch({
      method: "GET",
      path: "/v1/search?q=payroll",
      headers: {
        "x-device-credential": deviceCred.raw_token,
        "x-principal-id": "pr_alice",
      },
    });
    expect(devSearch.status).toBe(403);
    expect((devSearch.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );

    const devCitationViaHeader = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/obj_allowed_doc",
      headers: { "x-device-credential": deviceCred.raw_token },
    });
    expect(devCitationViaHeader.status).toBe(403);
    expect((devCitationViaHeader.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );

    const devCitationViaBearer = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/obj_allowed_doc",
      headers: { authorization: `Bearer ${deviceCred.raw_token}` },
    });
    expect(devCitationViaBearer.status).toBe(403);
    expect((devCitationViaBearer.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );

    const devTasks = await gateway.dispatch({
      method: "POST",
      path: "/v1/tasks",
      headers: {
        "x-device-credential": deviceCred.raw_token,
        "x-principal-id": "pr_alice",
        "idempotency-key": "idem_dev_blocked",
      },
      body: {
        resource_domain_id: "dom_alice_conv_a",
        conversation_id: "conv_a",
        goal: "unauthorized",
      },
    });
    expect(devTasks.status).toBe(403);

    // Raw x-principal-id alone cannot call /v1/data-plane/citations/* without a TaskScopedGrantToken
    const rawPrincipalFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/obj_allowed_doc",
      headers: { "x-principal-id": "pr_alice" },
    });
    expect(rawPrincipalFetch.status).toBe(401);

    // 3. Mint short-lived TaskScopedGrantToken scoped ONLY to `obj_allowed_doc`
    const taskGrant = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_alice_conv_a",
      grantee_principal_id: "pr_alice",
      task_id: "task_step3_1",
      attempt_id: "att_step3_1",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      allowed_citation_ids: ["obj_allowed_doc"],
    });
    expect(taskGrant.claims.artifact_upload_prefix).toBe(
      "artifacts/dom_alice_conv_a/task_step3_1/att_step3_1/",
    );

    // TaskScopedGrantToken cannot perform control-plane heartbeat or global search
    const taskHeartbeat = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { authorization: `Bearer ${taskGrant.raw_token}` },
    });
    expect(taskHeartbeat.status).toBe(403);

    const taskSearch = await gateway.dispatch({
      method: "GET",
      path: "/v1/search?q=payroll",
      headers: {
        authorization: `Bearer ${taskGrant.raw_token}`,
        "x-principal-id": "pr_alice",
      },
    });
    expect(taskSearch.status).toBe(403);

    // 4. Fetching authorized `obj_allowed_doc` succeeds (200) and stages cleanly into read-only inputs/
    const sandboxRoot = createTempDir("botcamp-step3-stage-");
    const engine = new ManagedWorkspaceEngine(path.join(sandboxRoot, "ws"));
    activeEngines.push({ engine, attemptIds: ["att_step3_1"] });
    const layout = engine.prepareAttemptWorkspace({
      attempt_id: "att_step3_1",
      permission_profile: "managed_workspace",
    });

    const transfer = new RunnerDataPlaneTransfer();
    const stagedManifest = await transfer.stageAuthorizedInputs({
      resource_domain_id: "dom_alice_conv_a",
      task_id: "task_step3_1",
      attempt_id: "att_step3_1",
      inputs_dir: layout.inputs_dir,
      raw_task_token: taskGrant.raw_token,
      citation_items: [
        {
          citation_id: "obj_allowed_doc",
          target_relative_path: "citations/architecture-note.md",
        },
      ],
      fetchCitation: async (citationId, bearerToken) => {
        const res = await gateway.dispatch({
          method: "GET",
          path: `/v1/data-plane/citations/${encodeURIComponent(citationId)}`,
          headers: { authorization: `Bearer ${bearerToken}` },
        });
        expect(res.status).toBe(200);
        const body = res.body as {
          readonly content: string;
          readonly content_sha256: string;
        };
        return {
          content: body.content,
          content_sha256: body.content_sha256,
        };
      },
    });

    expect(stagedManifest.direction).toBe("input_staging");
    expect(stagedManifest.files).toHaveLength(1);
    expect(stagedManifest.files[0]?.relative_path).toBe(
      "citations/architecture-note.md",
    );
    expect(stagedManifest.files[0]?.source_citation_id).toBe("obj_allowed_doc");

    const stagedFilePath = path.join(
      layout.inputs_dir,
      "citations",
      "architecture-note.md",
    );
    expect(fs.readFileSync(stagedFilePath, "utf8")).toBe(allowedBody);
    // OS read-only bits enforced (0o555 dirs / 0o444 files)
    expect(fs.statSync(layout.inputs_dir).mode & 0o222).toBe(0);
    expect(fs.statSync(stagedFilePath).mode & 0o222).toBe(0);

    // 5. Simulated prompt injection tries lateral read of Alice's private payroll doc -> 100% 403!
    const lateralRead = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/obj_secret_payroll",
      headers: { authorization: `Bearer ${taskGrant.raw_token}` },
    });
    expect(lateralRead.status).toBe(403);
    expect((lateralRead.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );
  });

  it("AT-11: immediately blocks in-flight unexpired TaskScopedGrantToken upon Grant revocation or attempt stop", async () => {
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });

    gateway.policy.registerPrincipal({
      principal_id: "pr_owner",
      principal_kind: "human",
      handle: "owner",
      account_id: "acc_owner",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerPrincipal({
      principal_id: "pr_agent_worker",
      principal_kind: "agent",
      handle: "worker-bot",
      account_id: null,
      owner_principal_id: "pr_owner",
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_private_posts",
      domain_kind: "personal",
      owner_principal_id: "pr_owner",
      organization_id: null,
    });

    const postText = "Confidential post v1 content for temporary review.\n";
    gateway.policy.putDomainObject({
      object_id: "post_private_01",
      resource_domain_id: "dom_private_posts",
      object_kind: "post",
      version: 1,
      title: "Private Draft Post",
      body_text: postText,
      allow_external_publish: false,
    });

    // Grant agent read/download access to `post_private_01`
    gateway.policy.issueGrant({
      grant_id: "gr_private_post_01",
      resource_domain_id: "dom_private_posts",
      grantee_principal_id: "pr_agent_worker",
      target_object_id: "post_private_01",
      target_version: 1,
      allowed_actions: ["read", "download"],
      expires_at: null,
      revoked_at: null,
    });

    // Scenario A: Grant revocation immediately invalidates in-flight unexpired token
    const tokenA = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_private_posts",
      grantee_principal_id: "pr_agent_worker",
      task_id: "task_revoke_grant",
      attempt_id: "att_revoke_grant",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      allowed_citation_ids: ["post_private_01"],
      ttl_ms: 15 * 60 * 1000,
    });

    const firstFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01",
      headers: { authorization: `Bearer ${tokenA.raw_token}` },
    });
    expect(firstFetch.status).toBe(200);
    expect((firstFetch.body as { content: string }).content).toBe(postText);

    // Admin revokes the Grant mid-flight
    gateway.policy.revokeGrant("gr_private_post_01");

    const postRevokeFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01",
      headers: { authorization: `Bearer ${tokenA.raw_token}` },
    });
    expect(postRevokeFetch.status).toBe(403);
    expect((postRevokeFetch.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );

    const reportText = "Late upload after grant revocation\n";
    const postRevokeUpload = await gateway.dispatch({
      method: "POST",
      path: "/v1/data-plane/artifacts",
      headers: {
        authorization: `Bearer ${tokenA.raw_token}`,
        "idempotency-key": "idem_late_after_grant_revoke",
      },
      body: {
        files: [
          {
            relative_path: "result.md",
            content_utf8: reportText,
            content_sha256: sha256Text(reportText),
          },
        ],
      },
    });
    expect(postRevokeUpload.status).toBe(403);

    // Scenario B: Re-grant and verify `revokeByAttempt` (task stop, AT-10/AT-11) immediately blocks both fetch & upload
    gateway.policy.issueGrant({
      grant_id: "gr_private_post_02",
      resource_domain_id: "dom_private_posts",
      grantee_principal_id: "pr_agent_worker",
      target_object_id: "post_private_01",
      target_version: 1,
      allowed_actions: ["read", "download"],
      expires_at: null,
      revoked_at: null,
    });

    const tokenB = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_private_posts",
      grantee_principal_id: "pr_agent_worker",
      task_id: "task_stop_attempt",
      attempt_id: "att_stop_now",
      execution_generation: 2,
      permission_profile: "managed_workspace",
      allowed_citation_ids: ["post_private_01"],
      ttl_ms: 15 * 60 * 1000,
    });

    // Stale generation check (current_latest_generation = 3 > token generation 2 -> 409)
    const staleGenRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01?current_latest_generation=3",
      headers: { authorization: `Bearer ${tokenB.raw_token}` },
    });
    expect(staleGenRes.status).toBe(409);
    expect((staleGenRes.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.STALE_EXECUTION_GENERATION,
    );

    const activeFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01",
      headers: { authorization: `Bearer ${tokenB.raw_token}` },
    });
    expect(activeFetch.status).toBe(200);

    // Stop attempt -> revokeByAttempt revokes token immediately
    const revokedCount = gateway.dataPlane.revokeByAttempt("att_stop_now");
    expect(revokedCount).toBe(1);

    const afterStopFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01",
      headers: { authorization: `Bearer ${tokenB.raw_token}` },
    });
    expect(afterStopFetch.status).toBe(403);

    const afterStopUpload = await gateway.dispatch({
      method: "POST",
      path: "/v1/data-plane/artifacts",
      headers: {
        authorization: `Bearer ${tokenB.raw_token}`,
        "idempotency-key": "idem_late_after_stop",
      },
      body: {
        files: [
          {
            relative_path: "result.md",
            content_utf8: reportText,
            content_sha256: sha256Text(reportText),
          },
        ],
      },
    });
    expect(afterStopUpload.status).toBe(403);

    // Scenario C: Direct `revokeByObjectAccessLoss` immediately revokes tokens referencing that object
    const tokenC = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_private_posts",
      grantee_principal_id: "pr_agent_worker",
      task_id: "task_loss_obj",
      attempt_id: "att_loss_obj",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      allowed_citation_ids: ["post_private_01"],
      ttl_ms: 15 * 60 * 1000,
    });
    expect(
      gateway.dataPlane.revokeByObjectAccessLoss(
        "dom_private_posts",
        "post_private_01",
      ),
    ).toBe(1);
    const afterLossFetch = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/post_private_01",
      headers: { authorization: `Bearer ${tokenC.raw_token}` },
    });
    expect(afterLossFetch.status).toBe(403);
  });

  it("AT-34: blocks ../../ path traversal, absolute paths, pre-planted symlink escapes, and oversized quotas in stageAuthorizedInputs with zero external writes", async () => {
    const sandboxRoot = createTempDir("botcamp-step3-escape-");
    const inputsDir = path.join(sandboxRoot, "attempt_root", "inputs");
    const outsideVictimDir = path.join(sandboxRoot, "outside-victim");
    fs.mkdirSync(inputsDir, { recursive: true });
    fs.mkdirSync(outsideVictimDir, { recursive: true });

    // Pre-plant a malicious symlink inside `inputs/` pointing to `outsideVictimDir`
    const maliciousSymlinkDir = path.join(inputsDir, "symlink_dir");
    fs.symlinkSync(outsideVictimDir, maliciousSymlinkDir, "dir");

    // Also pre-plant a dangling symlink pointing to a non-existent file outside `inputs/`
    const danglingLink = path.join(inputsDir, "dangling.txt");
    fs.symlinkSync(
      path.join(outsideVictimDir, "dangling-target.txt"),
      danglingLink,
      "file",
    );

    const transfer = new RunnerDataPlaneTransfer();
    const payload = "pwned content";
    const payloadSha = sha256Text(payload);

    // 1. Block `../../escape.txt`
    let traversalErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_1",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        citation_items: [
          {
            citation_id: "cit_1",
            target_relative_path: "../../escape.txt",
          },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return { content: payload, content_sha256: payloadSha };
        },
      });
    } catch (err) {
      traversalErr = err;
    }
    expectBotCampApiError(traversalErr, 403, API_ERROR_CODES.POLICY_VIOLATION);
    expect(fs.existsSync(path.join(sandboxRoot, "escape.txt"))).toBe(false);

    // 2. Block absolute path `/tmp/evil.txt`
    let absErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_2",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        citation_items: [
          {
            citation_id: "cit_2",
            target_relative_path: "/tmp/evil.txt",
          },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return { content: payload, content_sha256: payloadSha };
        },
      });
    } catch (err) {
      absErr = err;
    }
    expectBotCampApiError(absErr, 403, API_ERROR_CODES.POLICY_VIOLATION);

    // 3. Block pre-planted symlink directory escape (`symlink_dir/payload.txt`) AND dangling symlink
    let symlinkErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_3",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        citation_items: [
          {
            citation_id: "cit_3",
            target_relative_path: "symlink_dir/payload.txt",
          },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return { content: payload, content_sha256: payloadSha };
        },
      });
    } catch (err) {
      symlinkErr = err;
    }
    expectBotCampApiError(symlinkErr, 403, API_ERROR_CODES.POLICY_VIOLATION);

    let danglingErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_3b",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        citation_items: [
          {
            citation_id: "cit_3b",
            target_relative_path: "dangling.txt",
          },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return { content: payload, content_sha256: payloadSha };
        },
      });
    } catch (err) {
      danglingErr = err;
    }
    expectBotCampApiError(danglingErr, 403, API_ERROR_CODES.POLICY_VIOLATION);

    // Zero files written to outsideVictimDir!
    expect(fs.readdirSync(outsideVictimDir)).toEqual([]);

    // 4. Quota overflow returns 413 POLICY_VIOLATION (single-file bytes, total bytes, and file count)
    const oversizedPayload = "A".repeat(256);
    let quotaErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_4",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        max_single_file_bytes: 64,
        citation_items: [
          {
            citation_id: "cit_big",
            target_relative_path: "safe/large.txt",
          },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return {
            content: oversizedPayload,
            content_sha256: sha256Text(oversizedPayload),
          };
        },
      });
    } catch (err) {
      quotaErr = err;
    }
    expectBotCampApiError(quotaErr, 413, API_ERROR_CODES.POLICY_VIOLATION);

    let countQuotaErr: unknown = null;
    try {
      await transfer.stageAuthorizedInputs({
        attempt_id: "att_esc_5",
        inputs_dir: inputsDir,
        raw_task_token: "tok_dummy",
        max_file_count: 1,
        citation_items: [
          { citation_id: "c1", target_relative_path: "a.txt" },
          { citation_id: "c2", target_relative_path: "b.txt" },
        ],
        fetchCitation: async () => {
          await Promise.resolve();
          return { content: "x", content_sha256: sha256Text("x") };
        },
      });
    } catch (err) {
      countQuotaErr = err;
    }
    expectBotCampApiError(countQuotaErr, 413, API_ERROR_CODES.POLICY_VIOLATION);
  });

  it("AT-20 / AT-34: filters .env / *.pem / private key leaks with redacted warnings, uploads only safe outputs idempotently, and blocks read_only_probe uploads with 403", async () => {
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });
    gateway.policy.registerPrincipal({
      principal_id: "pr_dev",
      principal_kind: "human",
      handle: "dev",
      account_id: "acc_dev",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_dev",
      domain_kind: "personal",
      owner_principal_id: "pr_dev",
      organization_id: null,
    });

    const mwGrant = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_dev",
      grantee_principal_id: "pr_dev",
      task_id: "task_out_1",
      attempt_id: "att_out_1",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      allowed_citation_ids: [],
    });

    const roGrant = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_dev",
      grantee_principal_id: "pr_dev",
      task_id: "task_out_ro",
      attempt_id: "att_out_ro",
      execution_generation: 1,
      permission_profile: "read_only_probe",
      allowed_citation_ids: [],
    });

    const sandboxRoot = createTempDir("botcamp-step3-outputs-");
    const engine = new ManagedWorkspaceEngine(path.join(sandboxRoot, "ws"));
    activeEngines.push({ engine, attemptIds: ["att_out_1"] });
    const layout = engine.prepareAttemptWorkspace({
      attempt_id: "att_out_1",
      permission_profile: "managed_workspace",
    });

    // Mix valid deliverable + 3 sensitive secret files inside `outputs/`
    const safeSummaryContent = "# Verification Summary\nAll 4 checks passed.\n";
    const envSecretValue = "SUPER_SECRET_DB_PASSWORD_XYZ_987654";
    const pemSecretBody = "MIIEvAIBADANBgkqhkiG9w0BAQEFAASC_SECRET_PEM_PAYLOAD";
    const leakKeyBody =
      "notes before\n-----BEGIN PRIVATE KEY-----\nTOP_SECRET_RSA_MATERIAL_DO_NOT_LOG\n-----END PRIVATE KEY-----\n";

    fs.writeFileSync(
      path.join(layout.outputs_dir, "summary.md"),
      safeSummaryContent,
      "utf8",
    );
    fs.writeFileSync(
      path.join(layout.outputs_dir, ".env.production"),
      `DATABASE_PASSWORD=${envSecretValue}\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(layout.outputs_dir, "server.pem"),
      `-----BEGIN CERTIFICATE-----\n${pemSecretBody}\n-----END CERTIFICATE-----\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(layout.outputs_dir, "leak.txt"),
      leakKeyBody,
      "utf8",
    );

    // Also verify `.env.example` template allowance vs secret-token detection via unit helper
    expect(
      isSensitiveSecretFile(
        ".env.example",
        Buffer.from("PORT=3000\nNODE_ENV=development\n", "utf8"),
      ),
    ).toBe(false);
    expect(
      classifySensitiveSecretFile(
        ".env.example",
        Buffer.from("API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz\n", "utf8"),
      ),
    ).toEqual({
      sensitive: true,
      reason_code: "sensitive_api_secret_content",
    });
    expect(isSensitiveSecretFile("config/prod-credentials.json")).toBe(true);
    expect(isSensitiveSecretFile(".npmrc")).toBe(true);
    expect(isSensitiveSecretFile("ssh/id_ed25519")).toBe(true);

    const transfer = new RunnerDataPlaneTransfer();
    const idempotencyKey = "idem_upload_att_out_1";

    const result = await transfer.collectAndUploadOutputs({
      resource_domain_id: "dom_dev",
      task_id: "task_out_1",
      attempt_id: "att_out_1",
      outputs_dir: layout.outputs_dir,
      raw_task_token: mwGrant.raw_token,
      idempotency_key: idempotencyKey,
      uploadArtifacts: async (uploadReq) => {
        const res = await gateway.dispatch({
          method: "POST",
          path: "/v1/data-plane/artifacts",
          headers: {
            authorization: `Bearer ${uploadReq.bearer_token}`,
            "idempotency-key": uploadReq.idempotency_key,
          },
          body: {
            files: uploadReq.files,
            filtered_sensitive_count: uploadReq.filtered_sensitive_count,
          },
        });
        expect(res.status).toBe(201);
        return res.body as DataPlaneArtifactUploadResponse;
      },
    });

    // Only `summary.md` uploaded; all 3 sensitive files filtered out
    expect(result.filtered_sensitive_count).toBe(3);
    expect(result.manifest.direction).toBe("output_collection");
    expect(result.manifest.filtered_sensitive_count).toBe(3);
    expect(result.manifest.files.map((f) => f.relative_path)).toEqual([
      "summary.md",
    ]);
    expect(result.collected_files.map((f) => f.relative_path)).toEqual([
      "summary.md",
    ]);

    // Security warnings MUST NOT contain any secret value or private key payload (AT-20)
    expect(result.security_warnings).toHaveLength(3);
    expect(
      result.security_warnings.map((w) => w.relative_path).sort(),
    ).toEqual([".env.production", "leak.txt", "server.pem"]);
    const serializedWarnings = JSON.stringify(result.security_warnings);
    expect(serializedWarnings).not.toContain(envSecretValue);
    expect(serializedWarnings).not.toContain(pemSecretBody);
    expect(serializedWarnings).not.toContain("TOP_SECRET_RSA_MATERIAL_DO_NOT_LOG");
    expect(serializedWarnings).not.toContain("BEGIN PRIVATE KEY");

    // Verify gateway persisted manifest & scoped storage key (no public URL!)
    const uploadedBody =
      result.upload_response as DataPlaneArtifactUploadResponse;
    expect(uploadedBody.direction).toBe("output_collection");
    expect(uploadedBody.filtered_sensitive_count).toBe(3);
    expect(uploadedBody.files.map((f) => f.relative_path)).toEqual([
      "summary.md",
    ]);
    expect(uploadedBody.storage_keys).toEqual([
      {
        relative_path: "summary.md",
        storage_object_key: "artifacts/dom_dev/task_out_1/att_out_1/summary.md",
        content_sha256: sha256Text(safeSummaryContent),
        byte_length: Buffer.byteLength(safeSummaryContent, "utf8"),
      },
    ]);
    expect(
      gateway.getStagingManifest(uploadedBody.manifest_id)?.files.length,
    ).toBe(1);
    expect(
      gateway.getStoredArtifact(
        "artifacts/dom_dev/task_out_1/att_out_1/summary.md",
      )?.content_sha256,
    ).toBe(sha256Text(safeSummaryContent));

    // Idempotent replay with identical key returns identical manifest_id without duplicating records
    const replayRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/data-plane/artifacts",
      headers: {
        authorization: `Bearer ${mwGrant.raw_token}`,
        "idempotency-key": idempotencyKey,
      },
      body: {
        files: result.collected_files,
        filtered_sensitive_count: result.filtered_sensitive_count,
      },
    });
    expect(replayRes.status).toBe(201);
    expect(
      (replayRes.body as DataPlaneArtifactUploadResponse).manifest_id,
    ).toBe(uploadedBody.manifest_id);
    expect(gateway.listStagingManifests("att_out_1")).toHaveLength(1);

    // Tampered SHA-256 on upload is rejected with 400 VALIDATION_FAILED
    const tamperedRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/data-plane/artifacts",
      headers: {
        authorization: `Bearer ${mwGrant.raw_token}`,
        "idempotency-key": "idem_tampered_sha",
      },
      body: {
        files: [
          {
            relative_path: "summary.md",
            content_utf8: safeSummaryContent,
            content_sha256: "0".repeat(64),
          },
        ],
      },
    });
    expect(tamperedRes.status).toBe(400);
    expect((tamperedRes.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.VALIDATION_FAILED,
    );

    // `read_only_probe` token attempting POST /v1/data-plane/artifacts MUST be rejected with 403 POLICY_VIOLATION
    const roUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/data-plane/artifacts",
      headers: {
        authorization: `Bearer ${roGrant.raw_token}`,
        "idempotency-key": "idem_ro_upload_blocked",
      },
      body: {
        files: result.collected_files,
        filtered_sensitive_count: 0,
      },
    });
    expect(roUploadRes.status).toBe(403);
    expect((roUploadRes.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.POLICY_VIOLATION,
    );
  });
});
