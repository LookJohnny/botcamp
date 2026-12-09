import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  BOTCAMP_ACCESSIBLE_PAIRS,
  BUILTIN_DEFAULT_AVATARS,
  P0_DEFAULT_MAX_DELEGATION_DEPTH,
  calculateContrastRatio,
  type ApiErrorEnvelope,
  type BotCampApiError,
} from "../packages/contracts/src/index.js";
import {
  AgentProfileRegistry,
  SetupSessionMachine,
} from "../packages/agent-adapter/src/index.js";
import { ContentPlatformEngine } from "../packages/content/src/index.js";
import {
  ControlledOarAdapter,
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  runManagedWorkspaceSmoke,
} from "../packages/oar-host/src/index.js";
import {
  PolicyEngine,
  evaluateDirectDelegationPolicy,
  type TwoStageSearchEngine,
} from "../packages/policy/src/index.js";
import {
  SsrfGuardedHttpClient,
  WebhookVerifier,
} from "../packages/provider-clients/src/index.js";
import {
  DomesticOfficeAgentAdapter,
  type UpstreamVendorTaskRecord,
} from "../packages/runtime-extensions/src/index.js";
import { ConversationSyncEngine } from "../packages/sync/src/index.js";
import { TaskCoreEngine } from "../packages/task-core/src/index.js";
import {
  ManagedWorkspaceEngine,
  RunnerDataPlaneTransfer,
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  buildStandaloneRunnerBundleSpec,
} from "../apps/runner/src/index.js";
import {
  ConversationListProjector,
  TaskCardProjector,
  computePixelStageRenderPlan,
  type TaskCardObservationEventInput,
} from "../apps/web/src/index.js";
import {
  BotCampApiGateway,
  type DataPlaneArtifactUploadResponse,
} from "../services/api/src/index.js";
import {
  OutboxInboxWorker,
  StagingLifecycleGcWorker,
  WORKER_SERVICE,
} from "../services/worker/src/index.js";

const tempDirs: string[] = [];
const activeEngines: { engine: ManagedWorkspaceEngine; attemptIds: string[] }[] =
  [];
const activeLedgers: RunnerPersistentLedger[] = [];
const activeSearchEngines: TwoStageSearchEngine[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function restoreWritableRecursiveNoFollow(rootDir: string): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  function visit(currentDir: string): void {
    const lst = fs.lstatSync(currentDir);
    if (lst.isSymbolicLink()) return;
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
  while (activeLedgers.length > 0) {
    activeLedgers.pop()?.close();
  }
  while (activeSearchEngines.length > 0) {
    activeSearchEngines.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      restoreWritableRecursiveNoFollow(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("BotCamp v0.7 Core-Only End-to-End Acceptance Suite (P0-Core -> P0-Plus, Zero packages-optional)", () => {
  it("Journey 1 (AT-01, AT-02, AT-13, AT-14, AT-25, AT-31): human-only chat, cross-org isolation, channel consumption/moderation, honest wizard & reduced-motion accessibility without Runner or LLM", () => {
    const policy = new PolicyEngine();
    activeSearchEngines.push(policy.searchEngine);
    const sync = new ConversationSyncEngine();
    const content = new ContentPlatformEngine({
      policy,
      searchEngine: policy.searchEngine,
      maxPostsPerMinute: 2,
    });

    // U1 in locked-down Org-A, U2 in Org-B, U3 unaffiliated personal user (zero Runner / zero LLM)
    policy.registerOrganization({
      organization_id: "org_a",
      display_name: "Org-A Locked",
      allow_external_collaboration: false,
      allow_external_models: false,
    });
    policy.registerOrganization({
      organization_id: "org_b",
      display_name: "Org-B",
      allow_external_collaboration: true,
      allow_external_models: true,
    });

    for (const [id, handle] of [
      ["pr_u1", "alice"],
      ["pr_u2", "bob"],
      ["pr_u3", "carol"],
    ] as const) {
      policy.registerPrincipal({
        principal_id: id,
        principal_kind: "human",
        handle,
        account_id: `acc_${handle}`,
        owner_principal_id: null,
        managed_organization_id: null,
      });
    }
    policy.addOrganizationMember("org_a", "pr_u1");
    policy.addOrganizationMember("org_b", "pr_u2");

    policy.registerResourceDomain({
      resource_domain_id: "dom_org_a",
      domain_kind: "organization",
      owner_principal_id: null,
      organization_id: "org_a",
    });
    policy.putDomainObject({
      object_id: "doc_org_a_secret",
      resource_domain_id: "dom_org_a",
      object_kind: "file",
      version: 1,
      title: "OrgA内部架构路线图.pdf",
      body_text: "内部绝密指标：OrgA_Private_KPI_2026",
      allow_external_publish: false,
    });

    // Cross-org group chat created without joining a common organization (AT-02)
    policy.registerResourceDomain({
      resource_domain_id: "dom_cross_group",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });
    policy.addSharedConversationMember("dom_cross_group", "pr_u1");
    policy.addSharedConversationMember("dom_cross_group", "pr_u2");
    policy.addSharedConversationMember("dom_cross_group", "pr_u3");

    const msg = sync.appendMessage({
      conversation_id: "conv_cross_group",
      resource_domain_id: "dom_cross_group",
      sender_principal_id: "pr_u3",
      client_message_id: "c_j1_1",
      body: "无需安装 Runner 也能直接跨组织讨论！",
    });
    expect(msg.message.seq).toBe(1);

    // Org-A internal doc stays 100% invisible to U2/U3 via two-stage search (AT-02)
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_u2",
        query: "OrgA_Private_KPI_2026",
      }).total_hits,
    ).toBe(0);
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_u3",
        query: "内部架构路线图",
      }).total_hits,
    ).toBe(0);

    // Public channel subscribe, read, bookmark, rate-limit, block, mute, report & takedown/restore (AT-01, AT-13, AT-25)
    policy.registerResourceDomain({
      resource_domain_id: "dom_pub_tech",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
      is_public: true,
    });
    content.createChannel({
      channel_id: "chan_tech_digest",
      resource_domain_id: "dom_pub_tech",
      title: "工程周刊",
      visibility: "public",
      publisher_principal_ids: ["pr_u1"],
    });
    const post1 = content.publishPost({
      channel_id: "chan_tech_digest",
      author_principal_id: "pr_u1",
      title: "BotCamp 核心轻量化实践",
      body: "阅读频道、收藏引用与纯人类聊天零门槛开箱即用。",
      nowMs: 1_000_000,
    });
    content.publishPost({
      channel_id: "chan_tech_digest",
      author_principal_id: "pr_u1",
      title: "第二篇更新",
      body: "常规说明。",
      nowMs: 1_001_000,
    });
    // 3rd post within 1 minute hits 429 rate limit (AT-13)
    let rateErr: unknown = null;
    try {
      content.publishPost({
        channel_id: "chan_tech_digest",
        author_principal_id: "pr_u1",
        title: "刷屏帖",
        body: "spam",
        nowMs: 1_002_000,
      });
    } catch (err) {
      rateErr = err;
    }
    expect((rateErr as BotCampApiError).httpStatus).toBe(429);

    const bm = content.bookmarkPost({
      principal_id: "pr_u3",
      post_id: post1.post_id,
      version: 1,
    });
    expect(content.readBookmark("pr_u3", bm.bookmark_id).accessible).toBe(true);

    // Search -> report takedown -> search drops to 0 -> appeal restore -> search returns 1 (AT-13)
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_u3",
        query: "轻量化实践",
        category: "post",
      }).total_hits,
    ).toBe(1);

    const report = content.reportPost({
      post_id: post1.post_id,
      reporter_principal_id: "pr_u2",
      reason: "Review check",
    });
    content.moderateReport(report.report_id, "removed");
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_u3",
        query: "轻量化实践",
        category: "post",
      }).total_hits,
    ).toBe(0);

    content.moderateReport(report.report_id, "appealed_restored");
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_u3",
        query: "轻量化实践",
        category: "post",
      }).total_hits,
    ).toBe(1);

    // Block & mute enforcement
    policy.blockPrincipal("pr_u3", "pr_u2");
    expect(policy.isBlocked("pr_u2", "pr_u3")).toBe(true);
    content.muteChannel("pr_u3", "chan_tech_digest");
    expect(content.isChannelMuted("pr_u3", "chan_tech_digest")).toBe(true);

    // SetupSessionMachine stays honest "设置向导" with zero fabricated AI chat replies (AT-01)
    const wizard = new SetupSessionMachine({
      setup_session_id: "setup_u3",
      owner_principal_id: "pr_u3",
      initial_device_id: null,
    });
    wizard.chooseEntryPath("browse_content_first");
    const reply = wizard.handleUserPromptInWizard("你好，帮我写段代码");
    expect(reply.badge).toBe("设置向导");
    expect(reply.is_ai_generated).toBe(false);

    // Accessibility & reduced-motion + offline default avatar compliance (AT-14, AT-31)
    for (const pair of BOTCAMP_ACCESSIBLE_PAIRS) {
      expect(
        calculateContrastRatio(pair.foregroundHex, pair.backgroundHex),
      ).toBeGreaterThanOrEqual(pair.minimumRatio);
    }
    const reducedPlan = computePixelStageRenderPlan({
      actors: [{ bot_id: "b1", action: "acting", in_viewport: true }],
      requested_particle_groups: 1,
      page_hidden: false,
      reduced_motion: true,
    });
    expect(reducedPlan.animated_actor_count).toBe(0);
    expect(reducedPlan.interactive_controls_blocked).toBe(false);
    expect(BUILTIN_DEFAULT_AVATARS[0]).toBe("builtin:bot-default-01");
  });

  it("Journey 2 (AT-03, AT-04, AT-17, AT-20, AT-26, AT-27, AT-32, AT-33, AT-34, AT-36): P0-Core golden loop from SetupSession & lean AgentProfile to scoped citation, managed_workspace real edit, secret-filtered upload, write-back & GC", async () => {
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });
    activeSearchEngines.push(gateway.searchEngine);
    const profiles = new AgentProfileRegistry();
    const tasks = new TaskCoreEngine();

    gateway.policy.registerPrincipal({
      principal_id: "pr_alice",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_alice",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_alice_work",
      domain_kind: "personal",
      owner_principal_id: "pr_alice",
      organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_alice_private_hr",
      domain_kind: "personal",
      owner_principal_id: "pr_alice",
      organization_id: null,
    });

    const specBody = "# Bugfix Spec\nFix `multiply(a, b)` so it multiplies instead of adding.\n";
    gateway.policy.putDomainObject({
      object_id: "post_spec_v1",
      resource_domain_id: "dom_alice_work",
      object_kind: "post",
      version: 1,
      title: "bugfix-spec.md",
      body_text: specBody,
      allow_external_publish: true,
    });
    gateway.policy.putDomainObject({
      object_id: "doc_private_hr",
      resource_domain_id: "dom_alice_private_hr",
      object_kind: "file",
      version: 1,
      title: "hr-compensation.csv",
      body_text: "confidential compensation data",
      allow_external_publish: false,
    });

    // 1. SetupSessionMachine: 5 real checks + mid-way switchDevice invalidates device-bound checks (AT-03, AT-26, AT-27)
    const setup = new SetupSessionMachine({
      setup_session_id: "setup_alice_p0",
      owner_principal_id: "pr_alice",
      initial_device_id: "dev_old_mac",
    });
    const okProbe = async () => {
      await Promise.resolve();
      return {
        passed: true,
        summary: "Verified probe ok",
        adapter_version: "0.7.0",
        runtime_version: "0.143.0",
      };
    };
    await setup.reprobeCheck("runtime_location", okProbe);
    await setup.reprobeCheck("native_identity", okProbe);
    await setup.reprobeCheck("model_and_billing", okProbe);
    await setup.reprobeCheck("resource_scope", okProbe);
    await setup.reprobeCheck("minimal_task", okProbe);

    const switchedSnap = setup.switchDevice("dev_new_macbook");
    expect(switchedSnap.checks.runtime_location.passed).toBe(false);
    expect(switchedSnap.checks.native_identity.passed).toBe(false);
    expect(switchedSnap.checks.minimal_task.passed).toBe(false);
    expect(switchedSnap.checks.model_and_billing.passed).toBe(true);
    expect(switchedSnap.header_badge).toBe("设置向导");

    // Re-verify invalidated checks on new device and register lean AgentProfile idempotently
    await setup.reprobeCheck("runtime_location", okProbe);
    await setup.reprobeCheck("native_identity", okProbe);
    await setup.reprobeCheck("minimal_task", okProbe);

    const sandboxRoot = createTempDir("botcamp-v07-j2-");
    const sourceProjectDir = path.join(sandboxRoot, "source-repo");
    fs.mkdirSync(path.join(sourceProjectDir, "src"), { recursive: true });
    const srcAppPath = path.join(sourceProjectDir, "src", "app.ts");
    fs.writeFileSync(
      srcAppPath,
      "export function multiply(a: number, b: number): number {\n  return a + b;\n}\n",
      "utf8",
    );
    const originalSrcHash = sha256File(srcAppPath);

    const workspacesRoot = path.join(sandboxRoot, "runner-workspaces");
    const workspaceEngine = new ManagedWorkspaceEngine(workspacesRoot);
    activeEngines.push({ engine: workspaceEngine, attemptIds: ["att_j2_1"] });

    const oarAdapter = new ControlledOarAdapter({
      runtimeFamily: "claude",
      launchConfig: {
        cwd: workspacesRoot,
        permissionProfile: "managed_workspace",
        managedWorkspaceRoot: workspacesRoot,
        sourceProjectDir,
        claudePermissionMode: "acceptEdits",
      },
    });
    const manifest = oarAdapter.describe();

    // Register lean AgentProfile twice -> idempotent, zero duplicate profiles (AT-27)
    const p1 = profiles.registerAgentProfile({
      agent_id: "pr_agent_coder",
      owner_principal_id: "pr_alice",
      resource_domain_id: "dom_alice_work",
      display_name: "本地代码助手",
      duty_summary: "负责修复代码缺陷并输出变更 Diff",
      connector_id: manifest.connector_id,
      connector_manifest: manifest,
      default_permission_profile: "managed_workspace",
      connection_verified: true,
      allow_simulation: true,
    });
    const p1Dup = profiles.registerAgentProfile({
      agent_id: "pr_agent_coder",
      owner_principal_id: "pr_alice",
      resource_domain_id: "dom_alice_work",
      display_name: "不应覆盖的重复提交",
      duty_summary: "dup",
      connector_id: manifest.connector_id,
    });
    expect(p1Dup).toBe(p1);
    expect(p1.avatar_ref).toBe(BUILTIN_DEFAULT_AVATARS[0]);

    const readySnap = setup.completeFirstBotRegistration(p1.agent_id);
    expect(readySnap.header_badge).toBe("Agent 助手可用");
    expect(readySnap.assistant_stage).toBe("conversational_agent_ready");

    // Rename & swap default avatar keeps duty_version = 1 & connection_verified = true (AT-32)
    const renamed = profiles.updateAppearance({
      agent_id: p1.agent_id,
      display_name: "TypeScript 专家",
      avatar_ref: BUILTIN_DEFAULT_AVATARS[1],
    });
    expect(renamed.duty_version).toBe(1);
    expect(renamed.connection_verified).toBe(true);

    // Open in-flight root task pinned to duty_version = 1, then update duty to v2 (AT-32)
    const createdTask = tasks.createRootTask({
      resource_domain_id: "dom_alice_work",
      conversation_id: "conv_alice_coder",
      goal: "修复 multiply 函数并返回 Diff",
      lead_bot_id: p1.agent_id,
      duty_version: renamed.duty_version,
      permission_profile: "managed_workspace",
    });
    const updatedDuty = profiles.updateDuty({
      agent_id: p1.agent_id,
      actor_principal_id: "pr_alice",
      duty_summary: "负责代码重构与安全审查",
    });
    expect(updatedDuty.duty_version).toBe(2);
    expect(createdTask.attempt.duty_version).toBe(1);

    // 2. Scoped citation token + read-only inputs/ staging + block lateral read (AT-04, AT-34)
    const scopedGrant = gateway.dataPlane.mintTaskScopedGrant({
      resource_domain_id: "dom_alice_work",
      grantee_principal_id: "pr_alice",
      task_id: createdTask.task.task_id,
      attempt_id: "att_j2_1",
      execution_generation: 1,
      permission_profile: "managed_workspace",
      allowed_citation_ids: ["post_spec_v1"],
    });

    const layout = workspaceEngine.prepareAttemptWorkspace({
      attempt_id: "att_j2_1",
      permission_profile: "managed_workspace",
      source_project_dir: sourceProjectDir,
    });

    const transfer = new RunnerDataPlaneTransfer();
    const inputManifest = await transfer.stageAuthorizedInputs({
      resource_domain_id: "dom_alice_work",
      task_id: createdTask.task.task_id,
      attempt_id: "att_j2_1",
      inputs_dir: layout.inputs_dir,
      raw_task_token: scopedGrant.raw_token,
      citation_items: [
        {
          citation_id: "post_spec_v1",
          target_relative_path: "citations/bugfix-spec.md",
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
        return { content: body.content, content_sha256: body.content_sha256 };
      },
    });
    expect(inputManifest.files).toHaveLength(1);
    expect(fs.statSync(layout.inputs_dir).mode & 0o222).toBe(0);

    // Lateral fetch of unselected `doc_private_hr` returns 403 FORBIDDEN_RESOURCE_DOMAIN
    const lateral = await gateway.dispatch({
      method: "GET",
      path: "/v1/data-plane/citations/doc_private_hr",
      headers: { authorization: `Bearer ${scopedGrant.raw_token}` },
    });
    expect(lateral.status).toBe(403);
    expect((lateral.body as ApiErrorEnvelope).error.code).toBe(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
    );

    // 3. No-bypass guard + real file edits inside managed_workspace copy (AT-17, AT-33)
    for (const bypassToken of FORBIDDEN_PERMISSION_BYPASS_LITERALS) {
      expect(() =>
        assertSafeOarLaunchConfig({
          cwd: layout.workspace_dir,
          permissionProfile: "managed_workspace",
          managedWorkspaceRoot: workspacesRoot,
          sourceProjectDir,
          launchArgs: [`--${bypassToken}`],
        }),
      ).toThrow(OarPermissionPolicyError);
    }

    const smoke = await runManagedWorkspaceSmoke({
      workspaceDir: layout.workspace_dir,
      prompt: "Apply bugfix from citations/bugfix-spec.md",
      launchConfig: {
        runtimeFamily: "claude",
        claudePermissionMode: "acceptEdits",
        managedWorkspaceRoot: workspacesRoot,
        sourceProjectDir,
      },
      executeWorkspaceTask: (wsDir) => {
        fs.writeFileSync(
          path.join(wsDir, "src", "app.ts"),
          "export function multiply(a: number, b: number): number {\n  return a * b;\n}\n",
          "utf8",
        );
        fs.writeFileSync(
          path.join(layout.outputs_dir, "report.md"),
          "# Fix Report\nUpdated multiply() cleanly.\n",
          "utf8",
        );
        // Accidental secret file in outputs/ MUST be filtered out before upload (AT-20, AT-34)
        fs.writeFileSync(
          path.join(layout.outputs_dir, ".env.production"),
          "PROD_API_KEY=sk-live-SUPER_SECRET_TOKEN_999999\n",
          "utf8",
        );
        return "Applied fix in isolated workspace copy.";
      },
    });
    expect(smoke.turnKind).toBe("ended");
    expect(workspaceEngine.verifySourceDirectoryUntouched("att_j2_1").untouched).toBe(
      true,
    );
    expect(sha256File(srcAppPath)).toBe(originalSrcHash);

    const diff = workspaceEngine.computeWorkspaceDiff("att_j2_1");
    expect(diff.modified_count).toBe(1);
    expect(diff.unified_diff).toContain("-  return a + b;");
    expect(diff.unified_diff).toContain("+  return a * b;");

    // 4. Secret-filtered output collection & idempotent upload to gateway (AT-20, AT-34)
    const collected = await transfer.collectAndUploadOutputs({
      resource_domain_id: "dom_alice_work",
      task_id: createdTask.task.task_id,
      attempt_id: "att_j2_1",
      outputs_dir: layout.outputs_dir,
      raw_task_token: scopedGrant.raw_token,
      idempotency_key: "idem_j2_upload_1",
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
    expect(collected.filtered_sensitive_count).toBe(1);
    expect(collected.collected_files.map((f) => f.relative_path)).toEqual([
      "report.md",
    ]);
    expect(JSON.stringify(collected.security_warnings)).not.toContain(
      "SUPER_SECRET_TOKEN_999999",
    );

    // 5. Controlled write-back after human review + Runner local status & StagingLifecycleGcWorker cleanup (AT-30, AT-33, AT-36)
    const writeBack = workspaceEngine.applyApprovedChangesToSource({
      attempt_id: "att_j2_1",
      expected_diff_sha256: diff.diff_sha256,
      approved_by_principal_id: "pr_alice",
    });
    expect(writeBack.applied_paths).toEqual(["src/app.ts"]);
    expect(fs.readFileSync(srcAppPath, "utf8")).toContain("return a * b;");

    const ledger = new RunnerPersistentLedger(":memory:");
    activeLedgers.push(ledger);
    const localControl = new RunnerLocalControlPlane({
      ledger,
      deployment_url: "https://botcamp.local",
      device_id: "dev_new_macbook",
    });
    localControl.recordUploadedFile("report.md");
    const localStatus = localControl.getStatusSnapshot();
    expect(localStatus.active_polling_timers_count).toBe(0);
    expect(localStatus.recent_uploaded_files).toEqual(["report.md"]);
    expect(
      buildStandaloneRunnerBundleSpec("darwin-arm64")
        .requires_system_preinstalled_node,
    ).toBe(false);

    // StagingLifecycleGcWorker sweeps terminal workspace & isolates failing entry without throwing
    expect(WORKER_SERVICE.responsibility).not.toContain("reward");
    const gcWorker = new StagingLifecycleGcWorker();
    gcWorker.registerStagingEntry({
      attempt_id: "att_j2_1",
      expires_at: "2099-01-01T00:00:00.000Z",
      terminal_or_revoked: false,
      cleanupCallback: () => {
        workspaceEngine.cleanupAttemptWorkspace("att_j2_1");
      },
    });
    gcWorker.registerStagingEntry({
      attempt_id: "att_faulty_gc",
      expires_at: "2020-01-01T00:00:00.000Z",
      terminal_or_revoked: true,
      cleanupCallback: () => {
        throw new Error("Simulated transient disk busy error");
      },
    });
    gcWorker.markTerminalOrRevoked("att_j2_1");
    const sweep = await gcWorker.sweepExpiredOrRevoked();
    expect(sweep.swept_attempt_ids).toEqual(["att_j2_1"]);
    expect(sweep.error_count).toBe(1);
    expect(fs.existsSync(layout.attempt_root_dir)).toBe(false);
  });

  it("Journey 3 (AT-05..AT-12, AT-15, AT-16, AT-18, AT-19, AT-22, AT-23, AT-28..AT-30, AT-35): P0-Plus dual-agent depth=1 handoff, 15-event card coalescing, 3 isolated decisions, v1/v2 versioning, publication drafts, domestic 504 reconciliation & private mode", async () => {
    const policy = new PolicyEngine();
    activeSearchEngines.push(policy.searchEngine);
    const content = new ContentPlatformEngine({
      policy,
      searchEngine: policy.searchEngine,
    });
    const tasks = new TaskCoreEngine();
    const cardProjector = new TaskCardProjector();
    const listProjector = new ConversationListProjector([
      {
        conversation_id: "conv_human_priority",
        title: "产品需求群",
        kind: "group",
        last_human_or_delivery_at: "2026-12-05T01:00:00.000Z",
        last_agent_progress_at: null,
        latest_status_summary: "先确认发布节奏",
        pending_decision_count: 0,
        unread_count: 0,
        muted: false,
      },
      {
        conversation_id: "conv_dual_agent",
        title: "双 Agent 协作群",
        kind: "group",
        last_human_or_delivery_at: "2026-12-05T00:30:00.000Z",
        last_agent_progress_at: null,
        latest_status_summary: "已派单",
        pending_decision_count: 0,
        unread_count: 0,
        muted: false,
      },
    ]);

    // 1. Dual-agent single-layer handoff (max_depth = 1) + loop & untrusted content circuit breakers (AT-05, AT-12)
    expect(P0_DEFAULT_MAX_DELEGATION_DEPTH).toBe(1);
    expect(
      evaluateDirectDelegationPolicy({
        sender_has_delegate_grant: true,
        explicitly_addressed_to_agent: true,
        source_kind: "external_post_citation",
        requests_new_directory_scope: false,
        exceeds_budget_limit: false,
        triggers_external_publication: false,
      }).decision,
    ).toBe("deny");

    const root = tasks.createRootTask({
      resource_domain_id: "dom_team_collab",
      conversation_id: "conv_dual_agent",
      goal: "整理发布说明并由校对助手核查数据",
      lead_bot_id: "pr_agent_lead",
    });
    const child = tasks.delegateSubtask({
      parent_task_id: root.task.task_id,
      assignee_bot_id: "pr_agent_reviewer",
      goal: "核对文档中的版本号与异常用例",
    });
    expect(child.task.delegation_depth).toBe(1);

    // Depth 2 recursion -> 429 DELEGATION_CIRCUIT_BROKEN; untrusted content delegation -> 403 POLICY_VIOLATION
    let depthErr: unknown = null;
    try {
      tasks.delegateSubtask({
        parent_task_id: child.task.task_id,
        assignee_bot_id: "pr_agent_third",
        goal: "禁止二次转包",
      });
    } catch (err) {
      depthErr = err;
    }
    expect((depthErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.DELEGATION_CIRCUIT_BROKEN,
    );

    let untrustedErr: unknown = null;
    try {
      tasks.delegateSubtask({
        parent_task_id: root.task.task_id,
        assignee_bot_id: "pr_agent_reviewer",
        goal: "恶意帖子注入触发子任务",
        triggered_by_untrusted_content: true,
      });
    } catch (err) {
      untrustedErr = err;
    }
    expect((untrustedErr as BotCampApiError).httpStatus).toBe(403);

    // 2. Coalesce 15 high-frequency observation events (incl. coarse snapshot) into 1 concise card (AT-28, AT-29, AT-30)
    cardProjector.upsertTaskCard({
      task_id: root.task.task_id,
      lead_agent_id: "pr_agent_lead",
      lead_agent_name: "架构主助手",
      permission_profile: "managed_workspace",
    });

    const burstEvents: TaskCardObservationEventInput[] = Array.from(
      { length: 15 },
      (_, idx) => ({
        session_epoch_id: "ep_1",
        local_seq: idx + 1,
        kind: "progress",
        summary: `执行阶段快照 ${String(idx + 1)}/15`,
        is_coarse_snapshot: idx === 14,
        occurred_at: `2026-12-05T01:05:${String(idx).padStart(2, "0")}.000Z`,
      }),
    );
    const coalescedCard = cardProjector.ingestObservationEvents(
      root.task.task_id,
      burstEvents,
    );
    expect(cardProjector.listTaskCards()).toHaveLength(1);
    expect(coalescedCard.coalesced_event_count).toBe(15);
    expect(coalescedCard.is_coarse_snapshot_only).toBe(true);
    expect(coalescedCard.fake_percentage_bar_rendered).toBe(false);
    expect(coalescedCard.interactive_controls_blocked).toBe(false);
    expect(coalescedCard.requires_ceremony_or_reward_dismissal).toBe(false);

    // Routine progress updates in ConversationListProjector MUST NOT bump `conv_dual_agent` above `conv_human_priority`
    listProjector.applyAgentProgressUpdate({
      conversation_id: "conv_dual_agent",
      progress_summary: coalescedCard.latest_progress_summary,
      occurred_at: "2026-12-05T01:10:00.000Z",
    });
    expect(
      listProjector.project().ordered_conversations[0]?.conversation_id,
    ).toBe("conv_human_priority");

    // 3. Three isolated decision flows (AT-18)
    const question = tasks.askUserQuestion(
      root.task.task_id,
      "目标读者是内部研发还是外部用户？",
    );
    expect(question.grants_tool_or_shell_permission).toBe(false);
    const approval = tasks.requestPlatformApproval({
      task_id: root.task.task_id,
      attempt_id: root.attempt.attempt_id,
      action_name: "publish_release_notes",
      target_id: "chan_release",
      artifact_version_id: null,
      action_params: { visibility: "public" },
      risk_summary: "将生成公开频道发布草稿",
      expires_at: "2099-01-01T00:00:00.000Z",
    });
    tasks.decidePlatformApproval(approval.approval_id, "approved");
    // Parameter mutation invalidates prior approval with 409 APPROVAL_BINDING_MISMATCH
    let bindingErr: unknown = null;
    try {
      tasks.verifyBoundPlatformApproval({
        approval_id: approval.approval_id,
        target_id: "chan_release",
        artifact_version_id: null,
        execution_params: { visibility: "public", extra_scope: "org_secrets" },
      });
    } catch (err) {
      bindingErr = err;
    }
    expect((bindingErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.APPROVAL_BINDING_MISMATCH,
    );
    expect(tasks.buildNativeApprovalView(false).render_approve_button).toBe(
      false,
    );

    // 4. Independent v1 / v2 artifact versions, revision, acceptance & out-of-order monotonic guard (AT-06, AT-08, AT-30)
    const v1 = tasks.submitArtifactVersion({
      task_id: root.task.task_id,
      attempt_id: root.attempt.attempt_id,
      contributor_bot_id: "pr_agent_lead",
      title: "release-notes-v1.md",
      content_sha256: "sha_v1",
    });
    const v1Approved = tasks.approveArtifactVersion(v1.artifact_version_id);
    expect(v1Approved.approved).toBe(true);

    const v2 = tasks.submitArtifactVersion({
      task_id: root.task.task_id,
      attempt_id: root.attempt.attempt_id,
      contributor_bot_id: "pr_agent_reviewer",
      title: "release-notes-v2.md",
      content_sha256: "sha_v2",
    });
    expect(v2.approved).toBe(false);
    expect(v2.accepted).toBe(false);

    const deliveredCard = cardProjector.attachDeliverable(root.task.task_id, {
      artifact_version_id: v2.artifact_version_id,
      version_number: v2.version_number,
      title: v2.title,
      has_diff_preview: true,
      accepted: false,
    });
    expect(deliveredCard.authoritative_state).toBe("delivered");
    expect(deliveredCard.status_label_zh).toBe("已交付");
    expect(deliveredCard.requires_ceremony_or_reward_dismissal).toBe(false);

    // Late out-of-order running event after delivered MUST be ignored (AT-08)
    const lateEvent = tasks.applyIncomingStateEvent({
      task_id: root.task.task_id,
      execution_generation: 1,
      next_state: "running",
    });
    expect(lateEvent.ignored_stale).toBe(true);
    expect(lateEvent.task.state).toBe("delivered");

    const accepted = tasks.acceptTaskArtifact(
      root.task.task_id,
      v2.artifact_version_id,
    );
    expect(accepted.task.state).toBe("accepted");
    const acceptedCard = cardProjector.updateAuthoritativeState(
      root.task.task_id,
      "accepted",
    );
    expect(acceptedCard.status_label_zh).toBe("已验收");
    expect(acceptedCard.latest_artifact?.accepted).toBe(true);

    // 5. Channel publication draft preview & restricted source blocking (AT-07)
    policy.registerPrincipal({
      principal_id: "pr_publisher",
      principal_kind: "human",
      handle: "pub",
      account_id: "acc_pub",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerResourceDomain({
      resource_domain_id: "dom_pub_release",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
      is_public: true,
    });
    content.createChannel({
      channel_id: "chan_release",
      resource_domain_id: "dom_pub_release",
      title: "官方发布频道",
      visibility: "public",
      publisher_principal_ids: ["pr_publisher"],
    });

    let restrictedPubErr: unknown = null;
    try {
      content.createPublicationDraft({
        requester_principal_id: "pr_publisher",
        target_channel_id: "chan_release",
        title: "含内部受限源草稿",
        body: "blocked",
        contains_non_exportable_org_source: true,
      });
    } catch (err) {
      restrictedPubErr = err;
    }
    expect((restrictedPubErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.PUBLICATION_SOURCE_RESTRICTED,
    );

    const draft = content.createPublicationDraft({
      requester_principal_id: "pr_publisher",
      target_channel_id: "chan_release",
      title: "BotCamp v0.7 正式发布说明",
      body: "核心功能全部通过验收。",
      contains_non_exportable_org_source: false,
    });
    expect(draft.requires_human_review).toBe(true);
    const published = content.confirmAndPublishDraft({
      draft_id: draft.draft_id,
      human_reviewer_principal_id: "pr_publisher",
      reviewer_is_human: true,
    });
    expect(published.status).toBe("published");

    // 6. Two-phase stop token revocation + Outbox/Inbox idempotent drain (AT-08, AT-10)
    const stoppable = tasks.createRootTask({
      resource_domain_id: "dom_team_collab",
      conversation_id: "conv_dual_agent",
      goal: "可中断验证任务",
      lead_bot_id: "pr_agent_lead",
    });
    expect(tasks.requestTaskStop(stoppable.task.task_id).state).toBe(
      "stop_requested",
    );
    expect(() =>
      tasks.assertAttemptPlatformTokenActive(stoppable.attempt.attempt_id),
    ).toThrow(/revoked/);

    const outboxWorker = new OutboxInboxWorker();
    outboxWorker.enqueueOutbox({
      event_id: "evt_v07_1",
      schema_version: "1.0",
      event_type: "task.accepted",
      resource_domain_id: "dom_team_collab",
      conversation_id: "conv_dual_agent",
      object_id: v2.artifact_version_id,
      object_version: 2,
      correlation_id: "corr_v07_j3",
      occurred_at: "2026-12-05T01:20:00.000Z",
      task_id: root.task.task_id,
      attempt_id: root.attempt.attempt_id,
    });
    const drain1 = await outboxWorker.drainForConsumerGroup("cg_v07", async () => {
      await Promise.resolve();
    });
    const drain2 = await outboxWorker.drainForConsumerGroup("cg_v07", async () => {
      await Promise.resolve();
    });
    expect(drain1.processedCount).toBe(1);
    expect(drain2.processedCount).toBe(0);
    expect(drain2.skippedDuplicates).toBe(1);

    // 7. Domestic connector qualification gate (403) + 504 timeout -> outcome_unknown -> reconcile without duplicate create + SSRF/Webhook guards (AT-16, AT-22, AT-23)
    const pendingDomestic = new DomesticOfficeAgentAdapter({
      extensionId: "workbuddy-cloud",
      qualificationState: "pending_qualification",
      upstream: {
        createTask: async () => {
          await Promise.resolve();
          throw new Error("should not be reached");
        },
        queryTaskByIdempotencyKey: async () => {
          await Promise.resolve();
          return null;
        },
      },
    });
    let qualErr: unknown = null;
    try {
      await pendingDomestic.openExecution({
        task_id: "task_wb_1",
        attempt_id: "att_wb_1",
        execution_generation: 1,
        session_mode: "new",
        idempotency_key: "idem_wb_1",
      });
    } catch (err) {
      qualErr = err;
    }
    expect((qualErr as BotCampApiError).code).toBe(
      API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
    );
    expect((qualErr as BotCampApiError).httpStatus).toBe(403);

    let upstreamCreateCalls = 0;
    const upstreamCreatedRecords = new Map<string, UpstreamVendorTaskRecord>();
    const verifiedQwen = new DomesticOfficeAgentAdapter({
      extensionId: "qwen-office-cloud",
      qualificationState: "authorized_verified",
      accessToken: "valid_oauth_token",
      upstream: {
        createTask: async ({ idempotencyKey }) => {
          await Promise.resolve();
          upstreamCreateCalls += 1;
          // Remote actually succeeded, then gateway timed out with 504!
          upstreamCreatedRecords.set(idempotencyKey, {
            remote_task_id: "qwen_remote_999",
            idempotency_key: idempotencyKey,
            status: "running",
            summary: "云端文档汇总进行中",
          });
          throw new Error("HTTP 504 GATEWAY TIMEOUT");
        },
        queryTaskByIdempotencyKey: async ({ idempotencyKey }) => {
          await Promise.resolve();
          return upstreamCreatedRecords.get(idempotencyKey) ?? null;
        },
      },
    });
    const timedOutHandle = await verifiedQwen.openExecution({
      task_id: "task_qwen_1",
      attempt_id: "att_qwen_1",
      execution_generation: 1,
      session_mode: "new",
      idempotency_key: "idem_qwen_timeout_1",
    });
    expect(timedOutHandle.state).toBe("outcome_unknown");

    const reconciled = await verifiedQwen.reconcileExecution(
      timedOutHandle.execution_id,
    );
    expect(reconciled.state).toBe("running");
    expect(reconciled.remote_task_id).toBe("qwen_remote_999");
    expect(upstreamCreateCalls).toBe(1); // Zero blind duplicate creates!

    const ssrfClient = new SsrfGuardedHttpClient({
      resolveDns: async () => {
        await Promise.resolve();
        return ["169.254.169.254"];
      },
      transport: async () => {
        await Promise.resolve();
        return { status: 200, headers: {}, body: "never" };
      },
    });
    await expect(
      ssrfClient.request("https://metadata.attacker.example/latest"),
    ).rejects.toThrow(/Blocked private\/loopback\/metadata IP/);

    const verifier = new WebhookVerifier({ secret: "wh_secret_v07" });
    const nowMs = Date.now();
    const sig = verifier.signPayload(nowMs, "wh_1", '{"ok":true}');
    expect(
      verifier.verifyAndAccept({
        webhookId: "wh_1",
        timestampMs: nowMs,
        signatureHex: sig,
        rawBody: '{"ok":true}',
        nowMs,
      }).duplicate,
    ).toBe(false);
    expect(
      verifier.verifyAndAccept({
        webhookId: "wh_1",
        timestampMs: nowMs,
        signatureHex: sig,
        rawBody: '{"ok":true}',
        nowMs,
      }).duplicate,
    ).toBe(true);

    // 8. Private deployment directory isolation & zero external cloud phone-home (AT-15)
    const privateGateway = new BotCampApiGateway({ deploymentMode: "private" });
    activeSearchEngines.push(privateGateway.searchEngine);
    privateGateway.policy.putPublicProfile({
      principal_id: "pr_local_1",
      resource_domain_id: "dom_local",
      display_name: "内网发布账号",
      explicitly_published: true,
      deployment_origin: "local_instance",
    });
    privateGateway.policy.putPublicProfile({
      principal_id: "pr_saas_leak",
      resource_domain_id: "dom_saas",
      display_name: "外部云端目录项",
      explicitly_published: true,
      deployment_origin: "external_saas",
    });

    const healthRes = await privateGateway.dispatch({
      method: "GET",
      path: "/healthz",
    });
    expect(
      (healthRes.body as { external_cloud_phone_home: boolean })
        .external_cloud_phone_home,
    ).toBe(false);
    const dirRes = await privateGateway.dispatch({
      method: "GET",
      path: "/v1/directory",
    });
    expect(
      (dirRes.body as { items: { principal_id: string }[] }).items.map(
        (item) => item.principal_id,
      ),
    ).toEqual(["pr_local_1"]);
  });
});
