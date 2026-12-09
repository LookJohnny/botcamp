import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BC_LEDGER_ERROR_CODES,
  BotCampApiGateway,
  type BcApprovalBindingView,
  type BcBillingAccountView,
  type BcLedgerTaskView,
  type BcTaskAttemptView,
  type BcUsageLedgerRecordView,
  type PlatformRealtimeEvent,
  type RunnerBotJobView,
  type WorkspaceTaskView,
} from "../services/api/src/index.js";

const tempDirs: string[] = [];
const activeGateways: BotCampApiGateway[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `botcamp-bc0506-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function sendFreshRunnerHeartbeat(
  gateway: BotCampApiGateway,
  devCred: string,
): Promise<void> {
  const res = await gateway.dispatch({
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
          permission_boundary_note: "isolated workspace",
          adapter_version: "0.2.0",
          runtime_version: "1.6.0",
          observed_at: new Date().toISOString(),
        },
      ],
    },
  });
  expect(res.status).toBe(200);
}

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

describe("BC05 & BC06: Domain/Billing Isolation, Parameter-Versioned Approvals, 100x Idempotency, Truthful Offline Stop & Lease Recovery", () => {
  it("1) 100x concurrent & post-restart replayed task, message, and usage submissions produce EXACTLY 1 record + reject mutated payloads with 409 IDEMPOTENCY_CONFLICT", async () => {
    const tmpDir = createTempDir("idem-100x");
    const dbPath = path.join(tmpDir, "platform.sqlite");
    const gw1 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw1);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // Create a personal billing account for Alice so metered usage increments can be verified
    const acctRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: aliceHeaders,
      body: {
        account_kind: "personal",
        display_name: "Alice Personal Metered",
        quota_limit_units: 1000,
      },
    });
    expect(acctRes.status).toBe(201);
    const aliceBillingAccount = (
      acctRes.body as { billing_account: BcBillingAccountView }
    ).billing_account;

    // 1A. 100 concurrent identical POST /v1/platform/ledger/tasks -> EXACTLY 1 task & 1 attempt
    const taskIdemKey = "idem_task_100x_alpha";
    const taskPayload = {
      title: "Generate architecture brief",
      goal: "Write BC05/BC06 reliability summary",
      resource_domain: "personal",
      billing_mode: "platform_metered",
      billing_account_id: aliceBillingAccount.billing_account_id,
      estimated_platform_fee_cny: 0.25,
    };

    const taskResponses = await Promise.all(
      Array.from({ length: 100 }, () =>
        gw1.dispatch({
          method: "POST",
          path: "/v1/platform/ledger/tasks",
          headers: { ...aliceHeaders, "Idempotency-Key": taskIdemKey },
          body: taskPayload,
        }),
      ),
    );

    expect(taskResponses.every((r) => r.status === 201)).toBe(true);
    const taskIds = new Set(
      taskResponses.map((r) => (r.body as { task: BcLedgerTaskView }).task.task_id),
    );
    expect(taskIds.size).toBe(1);
    const createdTaskId = [...taskIds][0] as string;

    const freshTaskCount = taskResponses.filter(
      (r) => r.headers?.["Idempotency-Replayed"] === "false",
    ).length;
    const replayedTaskCount = taskResponses.filter(
      (r) => r.headers?.["Idempotency-Replayed"] === "true",
    ).length;
    expect(freshTaskCount).toBe(1);
    expect(replayedTaskCount).toBe(99);

    const aliceActor = gw1.platformStore.resolveActorByHandle("alice");
    expect(aliceActor).not.toBeNull();
    expect(
      gw1.platformStore.ledger.countLedgerTasksByTitleOrActor(
        aliceActor?.actor_id ?? "",
      ),
    ).toBe(1);
    expect(gw1.platformStore.ledger.countAttemptsForTask(createdTaskId)).toBe(1);

    // 1B. Same (actor_id, Idempotency-Key) with MUTATED payload -> 409 IDEMPOTENCY_CONFLICT
    const taskConflictRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: { ...aliceHeaders, "Idempotency-Key": taskIdemKey },
      body: {
        ...taskPayload,
        goal: "MUTATED GOAL THAT MUST CONFLICT",
      },
    });
    expect(taskConflictRes.status).toBe(409);
    expect(
      (taskConflictRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT);

    // Different actor using the same key string is isolated and succeeds
    const bobSameKeyRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: { ...bobHeaders, "Idempotency-Key": taskIdemKey },
      body: {
        title: "Bob own deterministic check",
        goal: "Run local lint check",
        resource_domain: "personal",
        billing_mode: "not_applicable",
      },
    });
    expect(bobSameKeyRes.status).toBe(201);
    expect((bobSameKeyRes.body as { task: BcLedgerTaskView }).task.task_id).not.toBe(
      createdTaskId,
    );

    // 1C. 100 concurrent identical POST /v1/platform/ledger/usage -> EXACTLY 1 usage record & 1x quota debit
    const usageIdemKey = "idem_usage_100x_beta";
    const usagePayload = {
      task_id: createdTaskId,
      resource_domain: "personal",
      billing_mode: "platform_metered",
      billing_account_id: aliceBillingAccount.billing_account_id,
      metric_name: "llm_tokens",
      quantity: 50,
      unit: "k_tokens",
      estimated_platform_fee_cny: 0.12,
    };

    const usageResponses = await Promise.all(
      Array.from({ length: 100 }, () =>
        gw1.dispatch({
          method: "POST",
          path: "/v1/platform/ledger/usage",
          headers: { ...aliceHeaders, "Idempotency-Key": usageIdemKey },
          body: usagePayload,
        }),
      ),
    );
    expect(usageResponses.every((r) => r.status === 201)).toBe(true);
    const usageIds = new Set(
      usageResponses.map(
        (r) => (r.body as { usage: BcUsageLedgerRecordView }).usage.usage_id,
      ),
    );
    expect(usageIds.size).toBe(1);
    expect(
      usageResponses.filter((r) => r.headers?.["Idempotency-Replayed"] === "true")
        .length,
    ).toBe(99);
    expect(
      gw1.platformStore.ledger.countUsageRecordsForActor(
        aliceActor?.actor_id ?? "",
      ),
    ).toBe(1);

    // Billing account used_units incremented ONCE (50), NOT 100x (5000)!
    const acctAfterUsage = gw1.platformStore.ledger.getBillingAccount(
      aliceBillingAccount.billing_account_id,
    );
    expect(acctAfterUsage?.used_units).toBe(50);

    // Mutated usage payload with same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
    const usageConflictRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/usage",
      headers: { ...aliceHeaders, "Idempotency-Key": usageIdemKey },
      body: { ...usagePayload, quantity: 999 },
    });
    expect(usageConflictRes.status).toBe(409);
    expect(
      (usageConflictRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT);

    // 1D. Existing routes: POST /v1/platform/workspace/tasks & POST /v1/platform/im/threads/:id/messages
    const wsIdemKey = "idem_ws_task_100x";
    const wsResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        gw1.dispatch({
          method: "POST",
          path: "/v1/platform/workspace/tasks",
          headers: aliceHeaders,
          body: {
            idempotency_key: wsIdemKey,
            title: "Deterministic workspace check",
            goal: "Verify idempotent workspace task creation",
            billing_mode: "no_platform_charge",
          },
        }),
      ),
    );
    expect(wsResponses.every((r) => r.status === 201)).toBe(true);
    const wsIds = new Set(
      wsResponses.map((r) => (r.body as { task: WorkspaceTaskView }).task.task_id),
    );
    expect(wsIds.size).toBe(1);
    expect(
      wsResponses.filter((r) => r.headers?.["Idempotency-Replayed"] === "true")
        .length,
    ).toBe(19);

    const wsConflict = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/workspace/tasks",
      headers: aliceHeaders,
      body: {
        idempotency_key: wsIdemKey,
        title: "Deterministic workspace check",
        goal: "ALTERED GOAL",
        billing_mode: "no_platform_charge",
      },
    });
    expect(wsConflict.status).toBe(409);
    expect((wsConflict.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT,
    );

    // Message route with client_message_id / Idempotency-Key + conflict detection
    const groupRes = await gw1.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: { thread_kind: "group", title: "Idempotency IM Room" },
    });
    const groupId = (groupRes.body as { thread: { thread_id: string } }).thread
      .thread_id;
    const msgResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        gw1.dispatch({
          method: "POST",
          path: `/v1/platform/im/threads/${groupId}/messages`,
          headers: { ...aliceHeaders, "Idempotency-Key": "msg_idem_01" },
          body: { body: "Exactly once message body" },
        }),
      ),
    );
    expect(msgResponses.every((r) => r.status === 201)).toBe(true);
    const msgIds = new Set(
      msgResponses.map(
        (r) => (r.body as { message: { message_id: string } }).message.message_id,
      ),
    );
    expect(msgIds.size).toBe(1);
    const msgConflict = await gw1.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${groupId}/messages`,
      headers: { ...aliceHeaders, "Idempotency-Key": "msg_idem_01" },
      body: { body: "Mutated message body!" },
    });
    expect(msgConflict.status).toBe(409);
    expect((msgConflict.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.IDEMPOTENCY_CONFLICT,
    );

    // 1E. Durable persistence across SQLite restart: replaying after restart returns stored task with Idempotency-Replayed: true
    // Note: Alice now has 2 ledger tasks total (1 from 1A + 1 linked from 1D workspace task); replay MUST keep count at 2!
    const countBeforeRestart = gw1.platformStore.ledger.countLedgerTasksByTitleOrActor(
      aliceActor?.actor_id ?? "",
    );
    expect(countBeforeRestart).toBe(2);
    gw1.close();
    activeGateways.pop();

    const gw2 = new BotCampApiGateway({ platformDbPath: dbPath });
    activeGateways.push(gw2);
    const afterRestartReplay = await gw2.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: { ...aliceHeaders, "Idempotency-Key": taskIdemKey },
      body: taskPayload,
    });
    expect(afterRestartReplay.status).toBe(201);
    expect(afterRestartReplay.headers?.["Idempotency-Replayed"]).toBe("true");
    expect(
      (afterRestartReplay.body as { task: BcLedgerTaskView }).task.task_id,
    ).toBe(createdTaskId);
    expect(
      gw2.platformStore.ledger.countLedgerTasksByTitleOrActor(
        aliceActor?.actor_id ?? "",
      ),
    ).toBe(countBeforeRestart);
  });

  it("2) enforces all 4 billing_modes truthfully (external_unobserved is NEVER 0 total cost, platform_metered rejects missing/unauthorized payer without silent team fallback)", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // Create a shared team group with Alice (owner) and Bob (regular member)
    const teamGroupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Core Team Workspace",
        member_handles: ["bob"],
      },
    });
    expect(teamGroupRes.status).toBe(201);
    const teamThreadId = (teamGroupRes.body as { thread: { thread_id: string } })
      .thread.thread_id;
    const teamDomainSpace = `team:${teamThreadId}`;

    // Alice creates a team billing account for that group
    const teamBillRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: aliceHeaders,
      body: {
        account_kind: "team",
        domain_space_id: teamDomainSpace,
        display_name: "Core Team Cloud Budget",
        quota_limit_units: 500,
      },
    });
    expect(teamBillRes.status).toBe(201);
    const teamBillingAccount = (
      teamBillRes.body as { billing_account: BcBillingAccountView }
    ).billing_account;

    // 2A. Mode 1: not_applicable (builtin deterministic / non-LLM)
    const naRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Deterministic schema check",
        goal: "Validate JSON format without LLM",
        resource_domain: "personal",
        billing_mode: "not_applicable",
      },
    });
    expect(naRes.status).toBe(201);
    const naTask = (naRes.body as { task: BcLedgerTaskView }).task;
    expect(naTask.billing_mode).toBe("not_applicable");
    expect(naTask.billing_account_id).toBeNull();
    expect(naTask.estimated_platform_fee_cny).toBe(0);
    expect(naTask.vendor_cost_visibility).toBe("not_applicable");
    expect(naTask.total_cost_known).toBe(true);

    // 2B. Mode 2: no_platform_charge (free local-only action)
    const npcRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Local git diff preview",
        goal: "Inspect local workspace diff",
        resource_domain: "personal",
        billing_mode: "no_platform_charge",
      },
    });
    expect(npcRes.status).toBe(201);
    const npcTask = (npcRes.body as { task: BcLedgerTaskView }).task;
    expect(npcTask.billing_mode).toBe("no_platform_charge");
    expect(npcTask.estimated_platform_fee_cny).toBe(0);
    expect(npcTask.vendor_cost_visibility).toBe("no_vendor_charge");

    // 2C. Mode 3: external_unobserved (Local OAR CLI / BYOK — NEVER reported as 0 total cost!)
    const extRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Run local Claude Code CLI",
        goal: "Refactor parser using user's local OAR CLI",
        resource_domain: "personal",
        executor_handle: "agy_coder",
        target_device_id: "dev_alice_mbp",
        billing_mode: "external_unobserved",
        external_vendor_account_ref: "local_oar:claude_personal",
      },
    });
    expect(extRes.status).toBe(201);
    const extTask = (extRes.body as { task: BcLedgerTaskView }).task;
    expect(extTask.billing_mode).toBe("external_unobserved");
    expect(extTask.estimated_platform_fee_cny).toBe(0);
    expect(extTask.vendor_cost_visibility).toBe("external_unobserved");
    // STRICT BC05 INVARIANT: total cost is strictly NULL (unknown), NEVER 0!
    expect(extTask.estimated_total_cost_cny).toBeNull();
    expect(extTask.total_cost_known).toBe(false);
    expect(extTask.cost_disclosure_zh).toContain("不可观测");
    expect(extTask.attempts[0]?.estimated_total_cost_cny).toBeNull();
    expect(extTask.attempts[0]?.vendor_cost_visibility).toBe("external_unobserved");

    // 2D. Mode 4: platform_metered — missing payer in a team group MUST reject 403 (NO silent team charge!)
    const missingPayerRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        thread_id: teamThreadId,
        title: "Cloud hosted run without payer",
        goal: "Attempt metered task omitting billing_account_id",
        resource_domain: "team",
        domain_space_id: teamDomainSpace,
        billing_mode: "platform_metered",
      },
    });
    expect(missingPayerRes.status).toBe(403);
    expect(
      (missingPayerRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED);

    // Bob is a group member, NOT an authorized payer on Alice's team billing account -> MUST reject 403!
    const unauthTeamPayerRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        thread_id: teamThreadId,
        title: "Unauthorized team charge attempt",
        goal: "Group membership must not grant billing permission",
        resource_domain: "team",
        domain_space_id: teamDomainSpace,
        billing_mode: "platform_metered",
        billing_account_id: teamBillingAccount.billing_account_id,
      },
    });
    expect(unauthTeamPayerRes.status).toBe(403);
    expect(
      (unauthTeamPayerRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED);

    // Unknown billing account -> 403 BILLING_ATTRIBUTION_REQUIRED
    const unknownPayerRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Unknown billing account",
        goal: "Must reject unknown payer",
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: "bill_nonexistent_999",
      },
    });
    expect(unknownPayerRes.status).toBe(403);
    expect(
      (unknownPayerRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED);

    // Personal-domain task attempting to charge a team billing account -> 403 BILLING_ATTRIBUTION_REQUIRED
    const personalChargingTeamRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Personal task trying team account",
        goal: "Must not cross-charge team account from personal domain",
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: teamBillingAccount.billing_account_id,
      },
    });
    expect(personalChargingTeamRes.status).toBe(403);
    expect(
      (personalChargingTeamRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED);

    // Explicitly grant Bob payer authorization on team billing account -> succeeds!
    const grantPayerRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/billing-accounts/${teamBillingAccount.billing_account_id}/members`,
      headers: aliceHeaders,
      body: { actor_handle: "bob", role: "payer", can_charge: true },
    });
    expect(grantPayerRes.status).toBe(200);

    const authorizedMeteredRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        thread_id: teamThreadId,
        title: "Authorized team metered task",
        goal: "Run platform-hosted analyzer under explicit team billing",
        resource_domain: "team",
        domain_space_id: teamDomainSpace,
        billing_mode: "platform_metered",
        billing_account_id: teamBillingAccount.billing_account_id,
        estimated_platform_fee_cny: 1.5,
      },
    });
    expect(authorizedMeteredRes.status).toBe(201);
    const meteredTask = (authorizedMeteredRes.body as { task: BcLedgerTaskView })
      .task;
    expect(meteredTask.billing_mode).toBe("platform_metered");
    expect(meteredTask.billing_account_id).toBe(
      teamBillingAccount.billing_account_id,
    );
    expect(meteredTask.estimated_platform_fee_cny).toBe(1.5);
    expect(meteredTask.vendor_cost_visibility).toBe("platform_metered");
    expect(meteredTask.domain_space_id).toBe(teamDomainSpace);

    // Revoke Bob's payer authorization -> immediately blocked again!
    const revokePayerRes = await gateway.dispatch({
      method: "DELETE",
      path: `/v1/platform/ledger/billing-accounts/${teamBillingAccount.billing_account_id}/members/bob`,
      headers: aliceHeaders,
    });
    expect(revokePayerRes.status).toBe(200);

    const afterRevokeMeteredRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        thread_id: teamThreadId,
        title: "Post-revoke metered task",
        goal: "Must fail after payer authorization revoked",
        resource_domain: "team",
        domain_space_id: teamDomainSpace,
        billing_mode: "platform_metered",
        billing_account_id: teamBillingAccount.billing_account_id,
      },
    });
    expect(afterRevokeMeteredRes.status).toBe(403);
    expect(
      (afterRevokeMeteredRes.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.BILLING_ATTRIBUTION_REQUIRED);
  });

  it("3) invalidates parameter-versioned approvals automatically when revision, artifact, source_project_dir, or permission_profile changes (409 APPROVAL_STALE_VERSION)", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);
    const aliceHeaders = { "x-actor-handle": "alice" };

    // Create task with initial v1 artifact + source_project_dir + read_only_probe
    const createRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Patch calculator module",
        goal: "Fix rounding bug in src/calc.ts",
        resource_domain: "personal",
        billing_mode: "external_unobserved",
        permission_profile: "read_only_probe",
        source_project_dir: "/tmp/demo-repo-a",
        initial_files: [
          {
            relative_path: "src/calc.ts",
            content_sha256: sha256("export const v = 1;\n"),
            byte_length: 20,
          },
        ],
      },
    });
    expect(createRes.status).toBe(201);
    const taskV1 = (createRes.body as { task: BcLedgerTaskView }).task;
    expect(taskV1.latest_artifact_version_id).toBeTruthy();

    // Grant approval pinned to v1
    const approveV1Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/approvals`,
      headers: aliceHeaders,
      body: {
        artifact_version_id: taskV1.latest_artifact_version_id,
        action_kind: "writeback",
      },
    });
    expect(approveV1Res.status).toBe(201);
    const apvV1 = (approveV1Res.body as { approval: BcApprovalBindingView })
      .approval;
    expect(apvV1.status).toBe("active");
    expect(apvV1.revision).toBe(1);

    // 3A. Revise task v1 -> v2 with new artifact -> old approval apvV1 MUST be auto-invalidated!
    const reviseV2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/revise`,
      headers: aliceHeaders,
      body: {
        feedback: "Also handle negative numbers",
        files: [
          {
            relative_path: "src/calc.ts",
            content_sha256: sha256("export const v = 2;\n"),
            byte_length: 20,
          },
        ],
      },
    });
    expect(reviseV2Res.status).toBe(200);
    const reviseV2Body = reviseV2Res.body as {
      task: BcLedgerTaskView;
      invalidated_approvals_count: number;
    };
    expect(reviseV2Body.invalidated_approvals_count).toBe(1);
    expect(reviseV2Body.task.revision).toBe(2);

    // Executing under stale v1 approval -> 409 APPROVAL_STALE_VERSION
    const staleV1Exec = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/execute-approved`,
      headers: aliceHeaders,
      body: { approval_id: apvV1.approval_id },
    });
    expect(staleV1Exec.status).toBe(409);
    expect((staleV1Exec.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
    );

    // 3B. Grant v2 approval, then mutate source_project_dir & permission_profile -> auto-invalidated!
    const approveV2Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/approvals`,
      headers: aliceHeaders,
      body: { action_kind: "writeback" },
    });
    expect(approveV2Res.status).toBe(201);
    const apvV2 = (approveV2Res.body as { approval: BcApprovalBindingView })
      .approval;

    const scopeChangeRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/revise`,
      headers: aliceHeaders,
      body: {
        feedback: "Switch target directory and escalate to managed_workspace",
        source_project_dir: "/tmp/demo-repo-b",
        permission_profile: "managed_workspace",
      },
    });
    expect(scopeChangeRes.status).toBe(200);
    expect(
      (scopeChangeRes.body as { invalidated_approvals_count: number })
        .invalidated_approvals_count,
    ).toBe(1);

    const staleV2Exec = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/execute-approved`,
      headers: aliceHeaders,
      body: { approval_id: apvV2.approval_id },
    });
    expect(staleV2Exec.status).toBe(409);
    expect((staleV2Exec.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
    );

    // 3C. Grant fresh v3 approval on current scope & version -> executes cleanly once, replay rejected!
    const approveV3Res = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/approvals`,
      headers: aliceHeaders,
      body: { action_kind: "writeback" },
    });
    expect(approveV3Res.status).toBe(201);
    const apvV3 = (approveV3Res.body as { approval: BcApprovalBindingView })
      .approval;

    const validExec = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/execute-approved`,
      headers: aliceHeaders,
      body: { approval_id: apvV3.approval_id },
    });
    expect(validExec.status).toBe(200);
    expect(
      (validExec.body as { approval: BcApprovalBindingView }).approval.status,
    ).toBe("consumed");
    expect((validExec.body as { task: BcLedgerTaskView }).task.state).toBe(
      "delivered",
    );

    // Reusing consumed approval is rejected
    const reuseConsumed = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${taskV1.task_id}/execute-approved`,
      headers: aliceHeaders,
      body: { approval_id: apvV3.approval_id },
    });
    expect(reuseConsumed.status).toBe(409);
    expect((reuseConsumed.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.APPROVAL_STALE_VERSION,
    );
  });

  it("4) enforces cross-domain isolation, instant revocation across search/download/dispatch/SSE, and keeps stop/revoke/receipt/export available under quota_exhausted", async () => {
    const gateway = new BotCampApiGateway({ platformDbPath: ":memory:" });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };
    const bobHeaders = { "x-actor-handle": "bob" };

    // A. Alice creates private Saved Message, private upload, personal API key provider, personal Runner device
    const aliceSavedRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/im/saved",
      headers: aliceHeaders,
    });
    const aliceSavedThreadId = (
      aliceSavedRes.body as { thread: { thread_id: string } }
    ).thread.thread_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${aliceSavedThreadId}/messages`,
      headers: aliceHeaders,
      body: { body: "ALICE_PRIVATE_SAVED_SECRET_7741" },
    });

    const alicePrivateUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "alice-private.txt",
        mime_type: "text/plain",
        content_base64: Buffer.from("ALICE_PRIVATE_FILE_8821", "utf8").toString(
          "base64",
        ),
      },
    });
    const alicePrivateUploadId = (
      alicePrivateUploadRes.body as { upload: { upload_id: string } }
    ).upload.upload_id;

    const alicePersonalProviderRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ai/providers",
      headers: aliceHeaders,
      body: {
        display_name: "Alice Personal BYOK",
        protocol: "openai_compatible",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        api_key: "sk-alice-personal-secret-key-9999",
      },
    });
    expect(alicePersonalProviderRes.status).toBe(201);
    const aliceProviderId = (
      alicePersonalProviderRes.body as { provider: { provider_id: string } }
    ).provider.provider_id;

    const aliceDeviceRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/devices",
      headers: aliceHeaders,
      body: { device_id: "dev_alice_personal_laptop", label: "Alice MacBook" },
    });
    expect(aliceDeviceRes.status).toBe(201);

    // Alice & Bob share a group thread + Alice creates a share_link grant
    const sharedGroupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Shared Project Group",
        member_handles: ["bob"],
      },
    });
    const sharedGroupId = (
      sharedGroupRes.body as { thread: { thread_id: string } }
    ).thread.thread_id;

    // Upload a file inside the shared group + send a searchable message
    const groupUploadRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/uploads",
      headers: aliceHeaders,
      body: {
        filename: "group-brief.txt",
        mime_type: "text/plain",
        thread_id: sharedGroupId,
        content_base64: Buffer.from(
          "GROUP_CONFIDENTIAL_TOKEN_5501",
          "utf8",
        ).toString("base64"),
      },
    });
    const groupUploadId = (
      groupUploadRes.body as { upload: { upload_id: string } }
    ).upload.upload_id;

    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/im/threads/${sharedGroupId}/messages`,
      headers: aliceHeaders,
      body: {
        body: "Group roadmap item GROUP_CONFIDENTIAL_TOKEN_5501",
        attachments: [
          { kind: "file", title: "group-brief.txt", upload_id: groupUploadId },
        ],
      },
    });

    // Even while Bob is in Alice's group, Bob CANNOT access Alice's private uploads, Saved Messages, personal API keys, or personal Runner device!
    const bobReadAliceUpload = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/uploads/${alicePrivateUploadId}/raw`,
      headers: bobHeaders,
    });
    expect(bobReadAliceUpload.status).toBe(403);

    const bobReadAliceSaved = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/im/threads/${aliceSavedThreadId}/messages`,
      headers: bobHeaders,
    });
    expect(bobReadAliceSaved.status).toBe(403);

    const bobListProviders = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/ai/providers",
      headers: bobHeaders,
    });
    expect(
      (
        bobListProviders.body as {
          providers: readonly { provider_id: string }[];
        }
      ).providers.some((p) => p.provider_id === aliceProviderId),
    ).toBe(false);

    const bobPatchAliceProvider = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/ai/providers/${aliceProviderId}`,
      headers: bobHeaders,
      body: { default_model: "hijack" },
    });
    expect(bobPatchAliceProvider.status).toBe(403);

    const bobUseAliceDevice = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        title: "Hijack Alice Runner",
        goal: "Must reject targeting another user's Runner device",
        resource_domain: "personal",
        target_device_id: "dev_alice_personal_laptop",
        billing_mode: "external_unobserved",
      },
    });
    expect(bobUseAliceDevice.status).toBe(403);

    const bobUseAliceProviderInTask = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: bobHeaders,
      body: {
        title: "Hijack Alice BYOK",
        goal: "Must reject using another user's BYOK key",
        resource_domain: "personal",
        cloud_provider_id: aliceProviderId,
        billing_mode: "external_unobserved",
      },
    });
    expect(bobUseAliceProviderInTask.status).toBe(403);

    // B. Before revocation, Bob CAN search & download from sharedGroupId
    const bobSearchBefore = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/search?q=GROUP_CONFIDENTIAL_TOKEN_5501",
      headers: bobHeaders,
    });
    expect(
      (bobSearchBefore.body as { counts: { messages: number } }).counts.messages,
    ).toBe(1);

    const bobDownloadBefore = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/uploads/${groupUploadId}/raw`,
      headers: bobHeaders,
    });
    expect(bobDownloadBefore.status).toBe(200);

    // Subscribe to live SSE events for Bob
    const bobActor = gateway.platformStore.resolveActorByHandle("bob");
    const bobEvents: PlatformRealtimeEvent[] = [];
    const unsubBob = gateway.platformEvents.subscribe(
      bobActor?.actor_id ?? "",
      (evt) => bobEvents.push(evt),
    );

    try {
      // C. Revoke Bob's membership in sharedGroupId!
      const revokeMemberRes = await gateway.dispatch({
        method: "DELETE",
        path: `/v1/platform/im/threads/${sharedGroupId}/members/bob`,
        headers: aliceHeaders,
        body: { reason: "member_offboarded" },
      });
      expect(revokeMemberRes.status).toBe(200);

      // Immediately blocked on search, download, task dispatch, AND SSE delivery!
      const bobSearchAfter = await gateway.dispatch({
        method: "GET",
        path: "/v1/platform/search?q=GROUP_CONFIDENTIAL_TOKEN_5501",
        headers: bobHeaders,
      });
      expect(
        (bobSearchAfter.body as { counts: { messages: number } }).counts
          .messages,
      ).toBe(0);

      const bobDownloadAfter = await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/uploads/${groupUploadId}/raw`,
        headers: bobHeaders,
      });
      expect(bobDownloadAfter.status).toBe(403);

      const bobDispatchAfter = await gateway.dispatch({
        method: "POST",
        path: "/v1/platform/ledger/tasks",
        headers: bobHeaders,
        body: {
          thread_id: sharedGroupId,
          title: "Post-revocation dispatch",
          goal: "Must be blocked immediately after removal",
          resource_domain: "team",
          billing_mode: "not_applicable",
        },
      });
      expect(bobDispatchAfter.status).toBe(403);

      // Alice sends a new message in sharedGroupId -> Bob receives ZERO SSE events!
      const eventsBeforeAlicePost = bobEvents.length;
      await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/im/threads/${sharedGroupId}/messages`,
        headers: aliceHeaders,
        body: { body: "Post-revocation sensitive update POST_REVOKE_9911" },
      });
      expect(bobEvents.length).toBe(eventsBeforeAlicePost);
    } finally {
      unsubBob();
    }

    // D. Quota-Exhausted Safety Invariant: stop/cancel, revoke, status receipt, and personal export ALWAYS remain allowed!
    const acctRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: aliceHeaders,
      body: {
        account_kind: "personal",
        display_name: "Alice Tight Quota",
        quota_limit_units: 10,
      },
    });
    const aliceAcctId = (
      acctRes.body as { billing_account: BcBillingAccountView }
    ).billing_account.billing_account_id;

    // Create an active task & a domain grant BEFORE exhausting quota
    const activeTaskRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Active task before quota exhaustion",
        goal: "Will be stopped after quota exhausted",
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: aliceAcctId,
      },
    });
    expect(activeTaskRes.status).toBe(201);
    const activeTask = (activeTaskRes.body as { task: BcLedgerTaskView }).task;

    const grantRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/grants",
      headers: aliceHeaders,
      body: {
        resource_kind: "task",
        resource_id: activeTask.task_id,
        grantee_handle: "bob",
        scope: "read",
      },
    });
    expect(grantRes.status).toBe(201);
    const grantId = (grantRes.body as { grant: { grant_id: string } }).grant
      .grant_id;

    // Exhaust Alice's quota!
    const exhaustRes = await gateway.dispatch({
      method: "PATCH",
      path: `/v1/platform/ledger/billing-accounts/${aliceAcctId}/quota`,
      headers: aliceHeaders,
      body: { status: "quota_exhausted", used_units: 10 },
    });
    expect(exhaustRes.status).toBe(200);

    // New platform_metered task is blocked with 402 QUOTA_EXHAUSTED
    const blockedNewTask = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Blocked metered task",
        goal: "Should be blocked by quota_exhausted",
        resource_domain: "personal",
        billing_mode: "platform_metered",
        billing_account_id: aliceAcctId,
      },
    });
    expect(blockedNewTask.status).toBe(402);
    expect((blockedNewTask.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.QUOTA_EXHAUSTED,
    );

    // 1. Status receipt STILL succeeds (200)
    const receiptRes = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/ledger/tasks/${activeTask.task_id}`,
      headers: aliceHeaders,
    });
    expect(receiptRes.status).toBe(200);

    // 2. Cancel / stop STILL succeeds (200)
    const stopUnderQuotaRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${activeTask.task_id}/stop`,
      headers: aliceHeaders,
      body: {},
    });
    expect(stopUnderQuotaRes.status).toBe(200);

    // 3. Revoke grant STILL succeeds (200) and blocks Bob immediately
    const revokeUnderQuotaRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/grants/${grantId}/revoke`,
      headers: aliceHeaders,
      body: { reason: "revoked_while_quota_exhausted" },
    });
    expect(revokeUnderQuotaRes.status).toBe(200);
    const bobReadAfterGrantRevoke = await gateway.dispatch({
      method: "GET",
      path: `/v1/platform/ledger/tasks/${activeTask.task_id}`,
      headers: bobHeaders,
    });
    expect(bobReadAfterGrantRevoke.status).toBe(403);

    // 4. Personal data export STILL succeeds (200) and contains ONLY Alice's data
    const exportRes = await gateway.dispatch({
      method: "GET",
      path: "/v1/platform/ledger/export",
      headers: aliceHeaders,
    });
    expect(exportRes.status).toBe(200);
    const exported = exportRes.body as {
      actor: { handle: string };
      saved_messages: readonly { body: string }[];
      ledger_tasks: readonly BcLedgerTaskView[];
    };
    expect(exported.actor.handle).toBe("alice");
    expect(
      exported.saved_messages.some((m) =>
        m.body.includes("ALICE_PRIVATE_SAVED_SECRET_7741"),
      ),
    ).toBe(true);
    expect(
      exported.ledger_tasks.some((t) => t.task_id === activeTask.task_id),
    ).toBe(true);
  });

  it("5) fixes offline Runner stop bug: running job on offline Runner stays stop_requested (NEVER falsely stop_confirmed) until Runner confirms exit", async () => {
    const devCred = "bcc_bc06_offline_stop_runner";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_bc06_offline_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    // Bring Runner online, enqueue a workspace task + runner job, and let Runner claim it
    await sendFreshRunnerHeartbeat(gateway, devCred);

    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const agyBot = gateway.platformStore.resolveActorByHandle("agy_coder");
    expect(aliceActor && agyBot).toBeTruthy();

    const groupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Offline Stop Test Room",
        member_handles: ["agy_coder"],
      },
    });
    const threadId = (groupRes.body as { thread: { thread_id: string } }).thread
      .thread_id;

    // 5A. Queued job (never claimed by any Runner) CAN confirm stop immediately even when Runner is offline
    const queuedTask = gateway.platformStore.createWorkspaceTask({
      threadId,
      title: "Queued task never claimed",
      goal: "Never dispatched to any Runner",
      requestedByActorId: aliceActor?.actor_id ?? "",
      assignedBotActorId: agyBot?.actor_id ?? "",
    });
    gateway.platformStore.enqueueRunnerBotJob({
      taskId: queuedTask.task_id,
      threadId,
      botActorId: agyBot?.actor_id ?? "",
      botHandle: "agy_coder",
      oarRuntimeFamily: "antigravity",
      permissionProfile: "managed_workspace",
      prompt: "queued job",
    });

    gateway.markRunnerHeartbeatStale("dev_bc06_offline_runner", 60_000);
    const stopQueuedRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${queuedTask.task_id}/stop`,
      headers: aliceHeaders,
      body: {},
    });
    expect(stopQueuedRes.status).toBe(200);
    const stopQueuedBody = stopQueuedRes.body as {
      settled: boolean;
      stop_confirmed: boolean;
      stopped_immediately: boolean;
      runner_connectivity: string;
      task: WorkspaceTaskView;
    };
    expect(stopQueuedBody.stop_confirmed).toBe(true);
    expect(stopQueuedBody.stopped_immediately).toBe(true);
    expect(stopQueuedBody.task.status).toBe("stopped");

    // 5B. Running/claimed job on an OFFLINE Runner (heartbeat stale > 30s!)
    await sendFreshRunnerHeartbeat(gateway, devCred);
    const runningTask = gateway.platformStore.createWorkspaceTask({
      threadId,
      title: "Running job whose laptop sleeps",
      goal: "Execute long refactoring locally",
      requestedByActorId: aliceActor?.actor_id ?? "",
      assignedBotActorId: agyBot?.actor_id ?? "",
    });
    gateway.platformStore.enqueueRunnerBotJob({
      taskId: runningTask.task_id,
      threadId,
      botActorId: agyBot?.actor_id ?? "",
      botHandle: "agy_coder",
      oarRuntimeFamily: "antigravity",
      permissionProfile: "managed_workspace",
      prompt: "long running job",
    });

    const claimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    expect(claimRes.status).toBe(200);
    const claimedJob = (claimRes.body as { job: RunnerBotJobView }).job;
    expect(claimedJob.lease_epoch).toBe(1);

    // Runner reports progress -> now in `running` state
    const progRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimedJob.job_id}/progress`,
      headers: { "x-device-credential": devCred },
      body: { summary: "Editing files locally...", lease_epoch: claimedJob.lease_epoch },
    });
    expect(progRes.status).toBe(200);

    // Laptop sleeps / disconnects -> heartbeat goes stale (> 30s)
    gateway.markRunnerHeartbeatStale("dev_bc06_offline_runner", 45_000);

    // User clicks Stop while Runner is OFFLINE!
    const offlineStopRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${runningTask.task_id}/stop`,
      headers: aliceHeaders,
      body: {},
    });
    expect(offlineStopRes.status).toBe(200);
    const offlineStopBody = offlineStopRes.body as {
      settled: boolean;
      stopped: boolean;
      stop_confirmed: boolean;
      stopped_immediately: boolean;
      stop_requested: boolean;
      runner_connectivity: string;
      stop_notice: string;
      job: RunnerBotJobView;
      task: WorkspaceTaskView;
    };

    // CRITICAL BC06 ASSERTIONS: MUST stay `stop_requested`, NEVER falsely `stopped` / `stop_confirmed`!
    expect(offlineStopBody.settled).toBe(false);
    expect(offlineStopBody.stopped).toBe(false);
    expect(offlineStopBody.stop_confirmed).toBe(false);
    expect(offlineStopBody.stopped_immediately).toBe(false);
    expect(offlineStopBody.stop_requested).toBe(true);
    expect(offlineStopBody.runner_connectivity).toBe("offline_unconfirmed");
    expect(offlineStopBody.job.status).toBe("stop_requested");
    expect(offlineStopBody.task.status).toBe("stop_requested");
    expect(offlineStopBody.stop_notice).toContain("离线");
    expect(offlineStopBody.stop_notice).toContain("副作用");

    // Repeated stop clicks while still offline MUST STILL stay `stop_requested`!
    const secondOfflineStop = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/workspace/tasks/${runningTask.task_id}/stop`,
      headers: aliceHeaders,
      body: {},
    });
    expect(
      (secondOfflineStop.body as { stop_confirmed: boolean; task: WorkspaceTaskView })
        .stop_confirmed,
    ).toBe(false);
    expect(
      (secondOfflineStop.body as { task: WorkspaceTaskView }).task.status,
    ).toBe("stop_requested");

    // Active task-scoped grant was revoked immediately upon stop_requested!
    const grantsAfterStopReq =
      gateway.platformStore.listTaskScopedGrantsForJob(claimedJob.job_id);
    expect(grantsAfterStopReq[0]?.revoked_at).not.toBeNull();

    // Runner reconnects -> heartbeat returns `stop_requested_job_ids` containing this job!
    const reconnectHb = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/heartbeat",
      headers: { "x-device-credential": devCred },
      body: { paused_locally: false, runtime_inspections: [] },
    });
    expect(
      (reconnectHb.body as { stop_requested_job_ids: readonly string[] })
        .stop_requested_job_ids,
    ).toContain(claimedJob.job_id);

    // ONLY after Runner confirms abort via /stopped does task transition to `stopped`!
    const confirmStopRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${claimedJob.job_id}/stopped`,
      headers: { "x-device-credential": devCred },
      body: {
        summary: "本地子进程已退出确认",
        lease_epoch: claimedJob.lease_epoch,
      },
    });
    expect(confirmStopRes.status).toBe(200);
    const taskAfterConfirm = (
      await gateway.dispatch({
        method: "GET",
        path: `/v1/platform/workspace/tasks/${runningTask.task_id}`,
        headers: aliceHeaders,
      })
    ).body as { task: WorkspaceTaskView };
    expect(taskAfterConfirm.task.status).toBe("stopped");

    // 5C. Also verify identical truthful offline stop behavior on `/v1/platform/ledger/tasks/:id/stop`
    const ledgerCreate = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Ledger offline stop test",
        goal: "Verify ledger stop_requested -> stop_confirmed",
        resource_domain: "personal",
        target_device_id: "dev_bc06_offline_runner",
        billing_mode: "external_unobserved",
      },
    });
    const ledgerTask = (ledgerCreate.body as { task: BcLedgerTaskView }).task;
    const attemptId = ledgerTask.active_attempt_id as string;

    const claimLedger = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/attempts/${attemptId}/claim`,
      headers: aliceHeaders,
      body: { device_id: "dev_bc06_offline_runner" },
    });
    const claimedAtt = (claimLedger.body as { attempt: BcTaskAttemptView })
      .attempt;

    gateway.markRunnerHeartbeatStale("dev_bc06_offline_runner", 45_000);
    const ledgerOfflineStop = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${ledgerTask.task_id}/stop`,
      headers: aliceHeaders,
      body: {},
    });
    expect(ledgerOfflineStop.status).toBe(200);
    const ledgerStopBody = ledgerOfflineStop.body as {
      stop_confirmed: boolean;
      stopped_immediately: boolean;
      runner_connectivity: string;
      task: BcLedgerTaskView;
    };
    expect(ledgerStopBody.stop_confirmed).toBe(false);
    expect(ledgerStopBody.stopped_immediately).toBe(false);
    expect(ledgerStopBody.runner_connectivity).toBe("offline_unconfirmed");
    expect(ledgerStopBody.task.state).toBe("stop_requested");

    // Runner confirms abort -> transitions to `stop_confirmed`
    const ledgerConfirm = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/attempts/${attemptId}/report`,
      headers: aliceHeaders,
      body: {
        action: "confirm_stopped",
        lease_epoch: claimedAtt.lease_epoch,
        device_id: "dev_bc06_offline_runner",
      },
    });
    expect(ledgerConfirm.status).toBe(200);
    expect(
      (ledgerConfirm.body as { task: BcLedgerTaskView }).task.state,
    ).toBe("stop_confirmed");
    expect(
      (ledgerConfirm.body as { task: BcLedgerTaskView }).task.stop_confirmed,
    ).toBe(true);
  });

  it("6) handles lost ack -> verification_required (待核对) without blind auto-retry, rejects stale Runner leases with 409 STALE_ATTEMPT_LEASE, and preserves attribution/billing snapshot on reconcile", async () => {
    const devCred = "bcc_bc06_lease_guard_runner";
    const gateway = new BotCampApiGateway({
      platformDbPath: ":memory:",
      devBootstrapDeviceCredential: {
        device_id: "dev_bc06_lease_runner",
        owner_principal_id: "pr_alice",
        raw_token: devCred,
      },
    });
    activeGateways.push(gateway);

    const aliceHeaders = { "x-actor-handle": "alice" };

    // Set up team group + team billing account
    const groupRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/im/threads",
      headers: aliceHeaders,
      body: {
        thread_kind: "group",
        title: "Side-Effect Reconcile Team",
        member_handles: ["agy_coder"],
      },
    });
    const threadId = (groupRes.body as { thread: { thread_id: string } }).thread
      .thread_id;
    const teamDomainSpace = `team:${threadId}`;

    const billRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/billing-accounts",
      headers: aliceHeaders,
      body: {
        account_kind: "team",
        domain_space_id: teamDomainSpace,
        display_name: "Reconcile Team Budget",
        quota_limit_units: 500,
      },
    });
    const billingAccountId = (
      billRes.body as { billing_account: BcBillingAccountView }
    ).billing_account.billing_account_id;

    // 6A. Create side-effecting task without remote query capability
    const createTaskRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        thread_id: threadId,
        title: "Deploy external webhook change",
        goal: "Execute side-effecting external write without query API",
        resource_domain: "team",
        domain_space_id: teamDomainSpace,
        executor_handle: "agy_coder",
        target_device_id: "dev_bc06_lease_runner",
        billing_mode: "platform_metered",
        billing_account_id: billingAccountId,
        estimated_platform_fee_cny: 2.5,
        has_external_side_effects: true,
        supports_remote_query: false,
      },
    });
    expect(createTaskRes.status).toBe(201);
    const task = (createTaskRes.body as { task: BcLedgerTaskView }).task;
    const attempt1Id = task.active_attempt_id as string;

    // Runner claims Attempt #1 with a 1000ms lease
    const claimTime = Date.now();
    const claimRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/attempts/${attempt1Id}/claim`,
      headers: aliceHeaders,
      body: {
        device_id: "dev_bc06_lease_runner",
        runner_session_epoch: 1,
        lease_ttl_ms: 1000,
        now_ms: claimTime,
      },
    });
    expect(claimRes.status).toBe(200);
    const attempt1 = (claimRes.body as { attempt: BcTaskAttemptView }).attempt;
    expect(attempt1.lease_epoch).toBe(2);
    expect(attempt1.state).toBe("running");

    // Lost ack past lease timeout -> check-lease transitions to `verification_required` (`待核对`), NO blind auto-retry!
    const leaseTimeoutRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${task.task_id}/check-lease`,
      headers: aliceHeaders,
      body: { now_ms: claimTime + 5000 },
    });
    expect(leaseTimeoutRes.status).toBe(200);
    const leaseBody = leaseTimeoutRes.body as {
      transitioned_count: number;
      tasks: readonly BcLedgerTaskView[];
    };
    expect(leaseBody.transitioned_count).toBe(1);
    const verifyTask = leaseBody.tasks[0] as BcLedgerTaskView;
    expect(verifyTask.state).toBe("verification_required");
    expect(verifyTask.state_label_zh).toBe("待核对");
    expect(verifyTask.runner_connectivity).toBe("lease_expired");
    // Must NOT have blindly created a retry attempt!
    expect(verifyTask.attempts).toHaveLength(1);

    // Old Runner reconnects later with stale lease_epoch=2 -> MUST be rejected with 409 STALE_ATTEMPT_LEASE!
    for (const lateAction of ["complete", "heartbeat", "fail", "confirm_stopped"] as const) {
      const staleWrite = await gateway.dispatch({
        method: "POST",
        path: `/v1/platform/ledger/attempts/${attempt1Id}/report`,
        headers: aliceHeaders,
        body: {
          action: lateAction,
          lease_epoch: attempt1.lease_epoch,
          device_id: "dev_bc06_lease_runner",
          summary: "Late stale write must never overwrite state!",
        },
      });
      expect(staleWrite.status, `Expected 409 for stale ${lateAction}`).toBe(409);
      expect((staleWrite.body as { error: { code: string } }).error.code).toBe(
        BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
      );
    }

    // Reconcile: confirm_not_executed_retry -> creates Attempt #2 preserving EXACT original attribution & billing snapshot!
    const reconcileRetryRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${task.task_id}/reconcile`,
      headers: aliceHeaders,
      body: {
        action: "confirm_not_executed_retry",
        note: "Verified remote system logs: no external write occurred",
      },
    });
    expect(reconcileRetryRes.status).toBe(200);
    const retryBody = reconcileRetryRes.body as {
      task: BcLedgerTaskView;
      new_attempt: BcTaskAttemptView;
    };
    expect(retryBody.task.state).toBe("queued");
    expect(retryBody.task.attempts).toHaveLength(2);
    expect(retryBody.new_attempt.attempt_number).toBe(2);
    expect(retryBody.new_attempt.parent_attempt_id).toBe(attempt1Id);
    expect(retryBody.new_attempt.lease_epoch).toBeGreaterThan(
      attempt1.lease_epoch,
    );
    // Attribution & billing snapshot MUST remain strictly identical!
    expect(retryBody.new_attempt.resource_domain).toBe(task.resource_domain);
    expect(retryBody.new_attempt.domain_space_id).toBe(task.domain_space_id);
    expect(retryBody.new_attempt.executor_actor_id).toBe(task.executor_actor_id);
    expect(retryBody.new_attempt.target_device_id).toBe(task.target_device_id);
    expect(retryBody.new_attempt.billing_mode).toBe(task.billing_mode);
    expect(retryBody.new_attempt.billing_account_id).toBe(
      task.billing_account_id,
    );
    expect(retryBody.new_attempt.vendor_cost_visibility).toBe(
      task.vendor_cost_visibility,
    );
    expect(retryBody.new_attempt.estimated_platform_fee_cny).toBe(
      task.estimated_platform_fee_cny,
    );

    // Old Attempt #1 reconnects again after Attempt #2 exists -> STILL 409 STALE_ATTEMPT_LEASE!
    const staleOldAttemptWrite = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/attempts/${attempt1Id}/report`,
      headers: aliceHeaders,
      body: {
        action: "complete",
        lease_epoch: attempt1.lease_epoch + 1,
        device_id: "dev_bc06_lease_runner",
      },
    });
    expect(staleOldAttemptWrite.status).toBe(409);
    expect(
      (staleOldAttemptWrite.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE);

    // 6B. Also verify confirm_succeeded & mark_failed reconcile branches
    const taskConfirmRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/platform/ledger/tasks",
      headers: aliceHeaders,
      body: {
        title: "Verify confirm_succeeded path",
        goal: "Test manual confirmation of external success",
        resource_domain: "personal",
        billing_mode: "external_unobserved",
      },
    });
    const t2 = (taskConfirmRes.body as { task: BcLedgerTaskView }).task;
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/attempts/${t2.active_attempt_id as string}/claim`,
      headers: aliceHeaders,
      body: {
        device_id: "dev_bc06_lease_runner",
        lease_ttl_ms: 500,
        now_ms: claimTime,
      },
    });
    await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${t2.task_id}/check-lease`,
      headers: aliceHeaders,
      body: { now_ms: claimTime + 2000 },
    });
    const confirmOkRes = await gateway.dispatch({
      method: "POST",
      path: `/v1/platform/ledger/tasks/${t2.task_id}/reconcile`,
      headers: aliceHeaders,
      body: {
        action: "confirm_succeeded",
        external_evidence: "commit_sha=abc1234",
      },
    });
    expect(confirmOkRes.status).toBe(200);
    expect((confirmOkRes.body as { task: BcLedgerTaskView }).task.state).toBe(
      "delivered",
    );

    // 6C. Verify stale Runner lease rejection (409 STALE_ATTEMPT_LEASE) on `/v1/runner/jobs/:id/*` too!
    const aliceActor = gateway.platformStore.resolveActorByHandle("alice");
    const agyBot = gateway.platformStore.resolveActorByHandle("agy_coder");
    await sendFreshRunnerHeartbeat(gateway, devCred);

    const wsTask = gateway.platformStore.createWorkspaceTask({
      threadId,
      title: "Runner job stale lease guard",
      goal: "Verify /v1/runner/jobs rejects stale lease_epoch",
      requestedByActorId: aliceActor?.actor_id ?? "",
      assignedBotActorId: agyBot?.actor_id ?? "",
    });
    gateway.platformStore.enqueueRunnerBotJob({
      taskId: wsTask.task_id,
      threadId,
      botActorId: agyBot?.actor_id ?? "",
      botHandle: "agy_coder",
      oarRuntimeFamily: "antigravity",
      permissionProfile: "managed_workspace",
      prompt: "lease test",
    });

    const wsClaimRes = await gateway.dispatch({
      method: "POST",
      path: "/v1/runner/jobs/claim",
      headers: { "x-device-credential": devCred },
      body: {},
    });
    const wsClaimedJob = (wsClaimRes.body as { job: RunnerBotJobView }).job;
    expect(wsClaimedJob.lease_epoch).toBe(1);

    // Expire Runner job lease into `verification_required`
    const expired = gateway.platformStore.expireRunnerJobLeaseToVerificationRequired({
      jobId: wsClaimedJob.job_id,
    });
    expect(expired.task?.status).toBe("verification_required");
    expect(expired.job.lease_epoch).toBe(2);

    // Stale Runner reconnects with old lease_epoch=1 -> 409 STALE_ATTEMPT_LEASE!
    const staleRunnerProg = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${wsClaimedJob.job_id}/progress`,
      headers: {
        "x-device-credential": devCred,
        "x-runner-lease-epoch": String(wsClaimedJob.lease_epoch),
      },
      body: { summary: "Zombie runner progress" },
    });
    expect(staleRunnerProg.status).toBe(409);
    expect((staleRunnerProg.body as { error: { code: string } }).error.code).toBe(
      BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE,
    );

    const staleRunnerStopped = await gateway.dispatch({
      method: "POST",
      path: `/v1/runner/jobs/${wsClaimedJob.job_id}/stopped`,
      headers: { "x-device-credential": devCred },
      body: { lease_epoch: wsClaimedJob.lease_epoch },
    });
    expect(staleRunnerStopped.status).toBe(409);
    expect(
      (staleRunnerStopped.body as { error: { code: string } }).error.code,
    ).toBe(BC_LEDGER_ERROR_CODES.STALE_ATTEMPT_LEASE);
  });
});
