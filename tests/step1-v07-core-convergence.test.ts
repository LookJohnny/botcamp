import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_DEFAULT_AVATARS,
  BotCampApiError,
  CAPABILITY_KEYS,
  P0_DEFAULT_MAX_DELEGATION_DEPTH,
  validatePermissionProfileForConnector,
  type CapabilityDeclaration,
  type CapabilityKey,
  type ConnectorCapabilityManifest,
} from "../packages/contracts/src/index.js";
import { AgentProfileRegistry } from "../packages/agent-adapter/src/index.js";
import { TaskCoreEngine } from "../packages/task-core/src/index.js";
import { writeDependencyManifest } from "../scripts/generate-dependency-manifest.ts";
import { verifyCleanRoom } from "../scripts/verify-clean-room.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function buildTestConnectorManifest(overrides?: {
  readonly connectorId?: string;
  readonly osSandboxEnforced?: boolean;
  readonly nativeApprovalVerifiedLive?: boolean;
}): ConnectorCapabilityManifest {
  const capabilities = {} as Record<CapabilityKey, CapabilityDeclaration>;
  for (const key of CAPABILITY_KEYS) {
    const isNativeApproval = key === "native_approval";
    capabilities[key] = {
      capability: key,
      support:
        isNativeApproval && !overrides?.nativeApprovalVerifiedLive
          ? "unsupported"
          : "supported",
      evidence_level:
        isNativeApproval && !overrides?.nativeApprovalVerifiedLive
          ? "declared"
          : "verified_live",
      adapter_version: "0.7.0",
      runtime_version: "1.0.0",
      platform: "darwin-arm64",
      verified_at: "2026-12-05T00:00:00.000Z",
      limitations: [],
    };
  }

  return {
    connector_id: overrides?.connectorId ?? "oar-claude-local",
    display_name: "Claude Code Local",
    vendor: "Anthropic",
    mode: "local_runner",
    qualification_state: "authorized_verified",
    display_tier: "platform_verified",
    requires_local_runner: true,
    requires_desktop_online: false,
    os_sandbox_enforced: overrides?.osSandboxEnforced ?? false,
    capabilities,
  };
}

describe("Step 1 (v0.7 Core Convergence): Gamification Decoupling, Lean AgentProfile, Permission Profiles & max_depth=1", () => {
  it("enforces zero gamification dependencies across core apps/services/packages and blocks violations via core-optional-isolation", () => {
    // 1. Verify real repository passes clean-room & core-optional-isolation
    const liveReport = verifyCleanRoom(REPO_ROOT);
    expect(liveReport.ok).toBe(true);
    expect(liveReport.violations).toEqual([]);

    // 2. Verify core migration 002 exists and defines v0.7 tables + FORCE RLS without gamified tables
    const v07MigrationPath = path.join(
      REPO_ROOT,
      "services",
      "api",
      "migrations",
      "002_agent_profiles_and_data_plane_v07.sql",
    );
    expect(fs.existsSync(v07MigrationPath)).toBe(true);
    const sqlText = fs.readFileSync(v07MigrationPath, "utf8");
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS agent_profiles");
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS agent_duty_versions");
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS task_scoped_grants");
    expect(sqlText).toContain("CREATE TABLE IF NOT EXISTS staging_manifests");
    expect(sqlText).toContain(
      "ALTER TABLE agent_profiles FORCE ROW LEVEL SECURITY",
    );
    expect(sqlText).toContain(
      "ALTER TABLE task_scoped_grants FORCE ROW LEVEL SECURITY",
    );
    expect(sqlText).not.toContain("reward_ledger");
    expect(sqlText).not.toContain("summon_sessions");

    // 3. Negative gate check: injecting `@botcamp/characters` into a core service MUST fail `core-optional-isolation`
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-step1-iso-"));
    tempDirs.push(fixture);

    fs.writeFileSync(path.join(fixture, "LICENSE"), "Apache License 2.0\n");
    fs.writeFileSync(
      path.join(fixture, "NOTICE"),
      "@botiverse/oar\nassets/brands/NOTICE.md\n",
    );
    fs.writeFileSync(
      path.join(fixture, "package.json"),
      JSON.stringify({ name: "@botcamp/fixture", private: true, license: "Apache-2.0" }) + "\n",
    );
    fs.writeFileSync(
      path.join(fixture, "pnpm-lock.yaml"),
      "lockfileVersion: '9.0'\nimporters: {}\npackages: {}\nsnapshots: {}\n",
    );
    writeDependencyManifest(fixture);

    fs.mkdirSync(path.join(fixture, "services", "api", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(fixture, "services", "api", "package.json"),
      JSON.stringify({
        name: "@botcamp/api",
        private: true,
        license: "Apache-2.0",
        dependencies: { "@botcamp/characters": "workspace:*" },
      }) + "\n",
    );
    fs.writeFileSync(
      path.join(fixture, "services", "api", "src", "index.ts"),
      'import { CharacterAndSummonManager } from "@botcamp/characters";\nexport const x = CharacterAndSummonManager;\n',
    );

    const brokenReport = verifyCleanRoom(fixture);
    expect(brokenReport.ok).toBe(false);
    expect(
      brokenReport.violations.filter((v) => v.rule === "core-optional-isolation")
        .length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("validates 3-tier ExecutionPermissionProfile honestly and blocks interactive_native_approval when not verified_live (AT-18, AT-33)", () => {
    const manifestWithoutNativeApproval = buildTestConnectorManifest({
      osSandboxEnforced: false,
      nativeApprovalVerifiedLive: false,
    });

    const roCheck = validatePermissionProfileForConnector(
      manifestWithoutNativeApproval,
      "read_only_probe",
    );
    expect(roCheck.isolation_disclosure).toBe("read_only_mounted_inputs");

    const mwCheck = validatePermissionProfileForConnector(
      manifestWithoutNativeApproval,
      "managed_workspace",
    );
    expect(mwCheck.os_sandbox_enforced).toBe(false);
    expect(mwCheck.isolation_disclosure).toBe(
      "managed_workspace_copy_without_os_sandbox",
    );

    // Must reject interactive_native_approval when native_approval is not verified_live!
    expect(() =>
      validatePermissionProfileForConnector(
        manifestWithoutNativeApproval,
        "interactive_native_approval",
      ),
    ).toThrow(BotCampApiError);

    // Once verified_live, interactive_native_approval is permitted
    const verifiedNativeManifest = buildTestConnectorManifest({
      osSandboxEnforced: true,
      nativeApprovalVerifiedLive: true,
    });
    const nativeCheck = validatePermissionProfileForConnector(
      verifiedNativeManifest,
      "interactive_native_approval",
    );
    expect(nativeCheck.isolation_disclosure).toBe(
      "verified_live_native_approval_bridge",
    );
  });

  it("manages lean AgentProfile appearance, versioned duties, and connector switching without affecting in-flight tasks (AT-26, AT-31, AT-32)", () => {
    const registry = new AgentProfileRegistry();
    const tasks = new TaskCoreEngine();
    const claudeManifest = buildTestConnectorManifest({
      connectorId: "oar-claude-local",
    });
    const codexManifest = buildTestConnectorManifest({
      connectorId: "oar-codex-local",
    });

    // 1. Register with zero external AI portrait dependency -> defaults to builtin static avatar (AT-26, AT-31)
    const initial = registry.registerAgentProfile({
      agent_id: "pr_agent_coder",
      owner_principal_id: "pr_alice",
      resource_domain_id: "dom_alice",
      display_name: "代码助手",
      duty_summary: "负责 TypeScript 接口重构与单测编写",
      connector_id: "oar-claude-local",
      connector_manifest: claudeManifest,
      connection_verified: true,
    });
    expect(initial.avatar_ref).toBe(BUILTIN_DEFAULT_AVATARS[0]);
    expect(initial.duty_version).toBe(1);
    expect(initial.default_permission_profile).toBe("managed_workspace");
    expect(initial.connection_verified).toBe(true);

    // Open an in-flight task pinned to duty_version = 1
    const inFlight = tasks.createRootTask({
      resource_domain_id: "dom_alice",
      conversation_id: "conv_1",
      goal: "重构鉴权中间件",
      lead_bot_id: initial.agent_id,
      duty_version: initial.duty_version,
      permission_profile: initial.default_permission_profile,
    });
    expect(inFlight.attempt.duty_version).toBe(1);
    expect(inFlight.attempt.permission_profile).toBe("managed_workspace");

    // 2. Rename & change default avatar -> duty_version MUST stay 1 and connection_verified stays true (AT-32)
    const renamed = registry.updateAppearance({
      agent_id: initial.agent_id,
      display_name: "首席架构助手",
      avatar_ref: BUILTIN_DEFAULT_AVATARS[2],
    });
    expect(renamed.duty_version).toBe(1);
    expect(renamed.connection_verified).toBe(true);

    // 3. Update duty summary -> increments duty_version to 2 while in-flight task remains pinned to v1 (AT-32)
    const updatedDuty = registry.updateDuty({
      agent_id: initial.agent_id,
      actor_principal_id: "pr_alice",
      duty_summary: "负责安全审计与只读代码审查",
    });
    expect(updatedDuty.duty_version).toBe(2);
    expect(
      registry.getDutyVersion(initial.agent_id, 1).duty_summary,
    ).toContain("TypeScript 接口重构");
    expect(inFlight.attempt.duty_version).toBe(1);

    const subsequentTask = tasks.createRootTask({
      resource_domain_id: "dom_alice",
      conversation_id: "conv_1",
      goal: "执行安全审查",
      lead_bot_id: initial.agent_id,
      duty_version: updatedDuty.duty_version,
      permission_profile: "read_only_probe",
    });
    expect(subsequentTask.attempt.duty_version).toBe(2);
    expect(subsequentTask.attempt.permission_profile).toBe("read_only_probe");

    // 4. Switching underlying connector resets connection_verified = false until re-checked (AT-32)
    const switched = registry.switchConnector({
      agent_id: initial.agent_id,
      new_connector_id: "oar-codex-local",
      connector_manifest: codexManifest,
    });
    expect(switched.connector_id).toBe("oar-codex-local");
    expect(switched.connection_verified).toBe(false);
  });

  it("enforces P0 single-layer subtask delegation limit max_depth = 1 by default (AT-05, AT-12)", () => {
    expect(P0_DEFAULT_MAX_DELEGATION_DEPTH).toBe(1);
    const engine = new TaskCoreEngine();

    const root = engine.createRootTask({
      resource_domain_id: "dom_team",
      conversation_id: "conv_group",
      goal: "整理频道周报并校对引用",
      lead_bot_id: "pr_agent_lead",
    });
    expect(root.task.delegation_depth).toBe(0);

    // Depth 1 explicit subtask handoff succeeds (AT-05)
    const child = engine.delegateSubtask({
      parent_task_id: root.task.task_id,
      assignee_bot_id: "pr_agent_verifier",
      goal: "核对周报内引用的三篇帖子版本",
    });
    expect(child.task.delegation_depth).toBe(1);

    // Depth 2 nested recursive delegation is blocked by default P0 circuit breaker (AT-12)
    expect(() =>
      engine.delegateSubtask({
        parent_task_id: child.task.task_id,
        assignee_bot_id: "pr_agent_third",
        goal: "继续向下层层转包",
      }),
    ).toThrow(/exceeds maxDelegationDepth \(1\)/);
  });
});
