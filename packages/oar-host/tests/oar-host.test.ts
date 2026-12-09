import { describe, expect, it } from "vitest";
import { orient, defaultRuntimes } from "@botiverse/oar";
import { initialStatus, reduceStatus, statusOf } from "@botiverse/oar/observe";
import { scriptedRuntime } from "@botiverse/oar/testing";
import { BotCampApiError } from "@botcamp/contracts";
import * as oarHost from "../src/index.js";
import {
  ControlledOarAdapter,
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OAR_HOST_PACKAGE,
  OAR_UPSTREAM_BASELINE,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  probeLocalEnvironment,
  runControlledScriptedSmoke,
} from "../src/index.js";

describe("@botcamp/oar-host OAR baseline & controlled adapter safety (G0-05, AT-17, AT-18)", () => {
  it("declares Node-only boundary and pins @botiverse/oar 0.143.0 Apache-2.0", () => {
    expect(OAR_HOST_PACKAGE.name).toBe("@botcamp/oar-host");
    expect(OAR_HOST_PACKAGE.runtimeTarget).toBe("node");
    expect(OAR_UPSTREAM_BASELINE.packageName).toBe("@botiverse/oar");
    expect(OAR_UPSTREAM_BASELINE.version).toBe("0.143.0");
    expect(OAR_UPSTREAM_BASELINE.license).toBe("Apache-2.0");
  });

  it("imports OAR public ESM entrypoints (orient, observe, testing/scriptedRuntime) under Node >=24", () => {
    const majorNodeVersion = Number.parseInt(
      process.versions.node.split(".")[0] ?? "0",
      10,
    );
    expect(majorNodeVersion).toBeGreaterThanOrEqual(24);
    expect(typeof orient).toBe("function");
    expect(typeof defaultRuntimes.list).toBe("function");
    expect(initialStatus.kind).toBe("idle");
    expect(typeof reduceStatus).toBe("function");
    expect(typeof statusOf).toBe("function");
    expect(typeof scriptedRuntime).toBe("function");
  });

  it("runs orient + observe + scriptedRuntime end-to-end and returns only controlled serializable data", async () => {
    const summary = await runControlledScriptedSmoke({
      prompt: "Ping BotCamp OAR host",
      scriptedReply: "Pong from controlled scripted runtime",
      launchConfig: {
        cwd: process.cwd(),
        nativePermissions: "inherit",
      },
    });

    expect(summary.runtimeId).toBe("botcamp-scripted-smoke");
    expect(summary.turnKind).toBe("ended");
    expect(summary.assistantText).toBe("Pong from controlled scripted runtime");
    expect(summary.finalStatusKind).toBe("idle");
    expect(summary.observedRecordCount).toBeGreaterThan(0);

    expect(() => JSON.stringify(summary)).not.toThrow();
    expect("pid" in summary).toBe(false);
    expect("stdout" in summary).toBe(false);
    expect("session" in summary).toBe(false);
  });

  it("probes local environment with OAR orient without leaking raw runtime handles", async () => {
    const snapshot = await probeLocalEnvironment({
      runtimes: ["codex", "claude"],
      timeoutMs: 10_000,
    });

    expect(snapshot.depth).toBe("local");
    expect(typeof snapshot.observedAt).toBe("string");
    expect(snapshot.runtimes.length).toBe(2);
    for (const entry of snapshot.runtimes) {
      expect(["codex", "claude"]).toContain(entry.id);
      expect(typeof entry.installationKind).toBe("string");
      expect(typeof entry.authKind).toBe("string");
    }
    expect(() => JSON.stringify(snapshot)).not.toThrow();
  });

  it("does not re-export raw OAR runtime registries or Node process primitives", () => {
    const exportedKeys = Object.keys(oarHost);
    expect(exportedKeys).not.toContain("defaultRuntimes");
    expect(exportedKeys).not.toContain("codexRuntime");
    expect(exportedKeys).not.toContain("claudeRuntime");
    expect(exportedKeys).not.toContain("orient");
    expect(exportedKeys).not.toContain("scriptedRuntime");
  });

  it("blocks forbidden bypass flags, missing Codex inherit, and conflicting Claude host-question modes (G0-05, AT-17)", () => {
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: process.cwd(),
        runtimeFamily: "codex",
        sessionMode: "new",
        nativePermissions: "inherit",
        launchArgs: ["--sandbox", "workspace-write"],
      }),
    ).not.toThrow();

    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: process.cwd(),
        runtimeFamily: "codex",
        sessionMode: "resume",
      }),
    ).toThrow(OarPermissionPolicyError);

    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: process.cwd(),
        runtimeFamily: "claude",
      }),
    ).toThrow(OarPermissionPolicyError);

    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: process.cwd(),
        runtimeFamily: "claude",
        claudePermissionMode: "dontAsk",
        claudeUserQuestions: "host",
      }),
    ).toThrow(OarPermissionPolicyError);

    for (const token of FORBIDDEN_PERMISSION_BYPASS_LITERALS) {
      expect(() =>
        assertSafeOarLaunchConfig({
          cwd: process.cwd(),
          launchArgs: [`--${token}`],
        }),
      ).toThrow(OarPermissionPolicyError);

      expect(() =>
        assertSafeOarLaunchConfig({
          cwd: process.cwd(),
          env: { OAR_OVERRIDE: token },
        }),
      ).toThrow(OarPermissionPolicyError);
    }
  });

  it("enforces resume non-fallback, stream-break outcome_unknown reconciliation, and hard-disabled native_approval (G0-05, AT-17, AT-18)", async () => {
    const adapter = new ControlledOarAdapter({
      runtimeFamily: "codex",
      launchConfig: {
        cwd: process.cwd(),
        nativePermissions: "inherit",
        osSandboxEnforced: false,
      },
    });

    const inspection = await adapter.inspectConnection();
    expect(inspection.os_sandbox_enforced).toBe(false);
    expect(inspection.permission_boundary_note).toContain("未强制 OS 目录沙箱隔离");

    await expect(
      adapter.openExecution({
        task_id: "t_1",
        attempt_id: "att_1",
        execution_generation: 1,
        session_mode: "resume",
        resume_native_session_id: "nonexistent_session_999",
        idempotency_key: "idem_res_1",
      }),
    ).rejects.toThrow(/refusing to silently create a new blank session/);

    const handle = await adapter.openExecution({
      task_id: "t_2",
      attempt_id: "att_2",
      execution_generation: 1,
      session_mode: "new",
      idempotency_key: "idem_new_1",
    });
    adapter.simulateStreamInterruption(handle.execution_id);

    const rec = await adapter.reconcileExecution(handle.execution_id);
    expect(rec.state).toBe("outcome_unknown");

    await expect(
      adapter.answerNativeApproval(handle.execution_id, "apr_1", "approve"),
    ).rejects.toThrow(BotCampApiError);
  });

  it("enforces ExecutionPermissionProfile launch boundaries (read_only_probe, managed_workspace, interactive_native_approval)", () => {
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: "/tmp/user-repo",
        runtimeFamily: "claude",
        permissionProfile: "managed_workspace",
        claudePermissionMode: "acceptEdits",
      }),
    ).toThrow(/managedWorkspaceRoot/);

    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: "/tmp/user-repo",
        runtimeFamily: "codex",
        permissionProfile: "interactive_native_approval",
        nativePermissions: "inherit",
        nativeApprovalVerifiedLive: false,
      }),
    ).toThrow(/verified_live/);

    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: "/tmp/isolated-ws/att_1/workspace",
        runtimeFamily: "claude",
        permissionProfile: "managed_workspace",
        managedWorkspaceRoot: "/tmp/isolated-ws/att_1/workspace",
        sourceProjectDir: "/tmp/user-repo",
        claudePermissionMode: "acceptEdits",
      }),
    ).not.toThrow();
  });
});
