import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import {
  ControlledOarAdapter,
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  runManagedWorkspaceSmoke,
} from "../packages/oar-host/src/index.js";
import {
  ManagedWorkspaceEngine,
  WorkspaceWriteBackConflictError,
} from "../apps/runner/src/index.js";

const tempRoots: string[] = [];
const activeEngines: { engine: ManagedWorkspaceEngine; attemptIds: string[] }[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function createSampleSourceProject(rootDir: string): string {
  const srcProject = path.join(rootDir, "user-source-project");
  fs.mkdirSync(path.join(srcProject, "src"), { recursive: true });
  fs.mkdirSync(path.join(srcProject, ".git"), { recursive: true });
  fs.mkdirSync(path.join(srcProject, ".pnpm-store"), { recursive: true });

  fs.writeFileSync(
    path.join(srcProject, "src", "math.ts"),
    [
      "export function add(a: number, b: number): number {",
      "  return a - b;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    path.join(srcProject, "src", "legacy.ts"),
    "export const DEPRECATED = true;\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(srcProject, "README.md"),
    "# Sample BotCamp Project\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(srcProject, ".git", "HEAD"),
    "ref: refs/heads/main\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(srcProject, ".pnpm-store", "index.json"),
    "{}\n",
    "utf8",
  );

  return srcProject;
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
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Step 2 (TASK-V07-STEP2): 3-Tier Local Execution Permission Profiles & ManagedWorkspaceEngine", () => {
  it("AT-33: runs real file edits inside managed_workspace via runManagedWorkspaceSmoke without bypass while source project stays 100% untouched", async () => {
    const sandboxRoot = createTempDir("botcamp-step2-mw-");
    const sourceProjectDir = createSampleSourceProject(sandboxRoot);
    const workspacesBaseDir = path.join(sandboxRoot, "runner-workspaces");
    const engine = new ManagedWorkspaceEngine(workspacesBaseDir);
    activeEngines.push({ engine, attemptIds: ["att_mw_01"] });

    const originalMathPath = path.join(sourceProjectDir, "src", "math.ts");
    const originalLegacyPath = path.join(sourceProjectDir, "src", "legacy.ts");
    const originalMathHash = sha256File(originalMathPath);
    const originalMathMtime = fs.statSync(originalMathPath).mtimeMs;

    // 1. Prepare isolated managed_workspace layout
    const layout = engine.prepareAttemptWorkspace({
      attempt_id: "att_mw_01",
      permission_profile: "managed_workspace",
      source_project_dir: sourceProjectDir,
      input_files: [
        {
          relative_path: "citations/issue-42.md",
          content: "# Bug 42\n`add(a, b)` subtracts instead of adding.\n",
        },
      ],
    });

    expect(layout.os_sandbox_enforced).toBe(false);
    expect(layout.os_readonly_inputs_enforced).toBe(true);
    expect(layout.os_readonly_workspace_enforced).toBe(false);
    expect(layout.baseline_file_count).toBe(3); // excludes .git and .pnpm-store
    expect(fs.existsSync(path.join(layout.workspace_dir, ".git"))).toBe(false);
    expect(fs.existsSync(path.join(layout.workspace_dir, ".pnpm-store"))).toBe(
      false,
    );

    // Staged `inputs_dir` MUST be OS-level read-only even in managed_workspace
    expect(() =>
      fs.writeFileSync(path.join(layout.inputs_dir, "tamper.txt"), "blocked"),
    ).toThrow(/EACCES|EPERM/);

    // 2. Execute controlled managed_workspace smoke via oar-host (Claude `acceptEdits`, zero bypass!)
    const smoke = await runManagedWorkspaceSmoke({
      workspaceDir: layout.workspace_dir,
      prompt: "Fix add() in src/math.ts, add src/math.test.ts, remove src/legacy.ts",
      launchConfig: {
        runtimeFamily: "claude",
        claudePermissionMode: "acceptEdits",
        managedWorkspaceRoot: workspacesBaseDir,
        sourceProjectDir,
        osSandboxEnforced: false,
      },
      executeWorkspaceTask: (workspaceDir) => {
        fs.writeFileSync(
          path.join(workspaceDir, "src", "math.ts"),
          [
            "export function add(a: number, b: number): number {",
            "  return a + b;",
            "}",
            "",
          ].join("\n"),
          "utf8",
        );
        fs.writeFileSync(
          path.join(workspaceDir, "src", "math.test.ts"),
          "export const verified = (2 + 3) === 5;\n",
          "utf8",
        );
        fs.unlinkSync(path.join(workspaceDir, "src", "legacy.ts"));
        fs.writeFileSync(
          path.join(layout.outputs_dir, "verification-report.md"),
          "All checks passed inside managed_workspace copy.\n",
          "utf8",
        );
        return "Modified src/math.ts, added src/math.test.ts, removed src/legacy.ts";
      },
    });

    expect(smoke.turnKind).toBe("ended");
    expect(smoke.finalStatusKind).toBe("idle");
    expect(smoke.permissionProfile).toBe("managed_workspace");
    expect(smoke.observedRecordCount).toBeGreaterThan(0);

    // 3. Original source directory content SHA-256 and mtime MUST be 100% untouched
    const integrity = engine.verifySourceDirectoryUntouched("att_mw_01");
    expect(integrity.untouched).toBe(true);
    expect(integrity.content_unchanged).toBe(true);
    expect(integrity.mtime_unchanged).toBe(true);
    expect(integrity.drifted_paths).toEqual([]);
    expect(sha256File(originalMathPath)).toBe(originalMathHash);
    expect(fs.statSync(originalMathPath).mtimeMs).toBe(originalMathMtime);
    expect(fs.existsSync(originalLegacyPath)).toBe(true);

    // 4. computeWorkspaceDiff accurately generates structured changeset & unified diff (AT-30, AT-33)
    const diffReport = engine.computeWorkspaceDiff("att_mw_01");
    expect(diffReport.added_count).toBe(1);
    expect(diffReport.modified_count).toBe(1);
    expect(diffReport.deleted_count).toBe(1);
    expect(
      diffReport.changes.map((c) => `${c.change_kind}:${c.relative_path}`),
    ).toEqual([
      "deleted:src/legacy.ts",
      "added:src/math.test.ts",
      "modified:src/math.ts",
    ]);

    const mathChange = diffReport.changes.find(
      (c) => c.relative_path === "src/math.ts",
    );
    expect(mathChange?.base_sha256).toBe(originalMathHash);
    expect(mathChange?.next_sha256).not.toBe(originalMathHash);
    expect(mathChange?.unified_diff).toContain("--- a/src/math.ts");
    expect(mathChange?.unified_diff).toContain("+++ b/src/math.ts");
    expect(mathChange?.unified_diff).toContain("-  return a - b;");
    expect(mathChange?.unified_diff).toContain("+  return a + b;");

    expect(diffReport.unified_diff).toContain("--- /dev/null");
    expect(diffReport.unified_diff).toContain("+++ b/src/math.test.ts");
    expect(diffReport.outputs_files.map((o) => o.relative_path)).toEqual([
      "verification-report.md",
    ]);
  });

  it("read_only_probe: locks both inputs_dir and workspace_dir with OS read-only bits, blocks writes, and cleans up cleanly without residue", async () => {
    const sandboxRoot = createTempDir("botcamp-step2-ro-");
    const sourceProjectDir = createSampleSourceProject(sandboxRoot);
    const engine = new ManagedWorkspaceEngine(path.join(sandboxRoot, "ws"));

    const layout = engine.prepareAttemptWorkspace({
      attempt_id: "att_ro_01",
      permission_profile: "read_only_probe",
      source_project_dir: sourceProjectDir,
      input_files: [
        {
          relative_path: "prompt-context.txt",
          content: "Read-only audit context\n",
        },
      ],
    });

    expect(layout.os_readonly_inputs_enforced).toBe(true);
    expect(layout.os_readonly_workspace_enforced).toBe(true);

    // Verify OS write permission bits (0o222) are cleared on BOTH inputs_dir and workspace_dir
    expect(fs.statSync(layout.inputs_dir).mode & 0o222).toBe(0);
    expect(fs.statSync(layout.workspace_dir).mode & 0o222).toBe(0);
    const stagedInput = path.join(layout.inputs_dir, "prompt-context.txt");
    const roMathFile = path.join(layout.workspace_dir, "src", "math.ts");
    expect(fs.statSync(stagedInput).mode & 0o222).toBe(0);
    expect(fs.statSync(roMathFile).mode & 0o222).toBe(0);

    // Physical OS kernel rejection when attempting to write to inputs_dir or read-only workspace_dir
    expect(() =>
      fs.writeFileSync(path.join(layout.inputs_dir, "new.txt"), "blocked"),
    ).toThrow(/EACCES|EPERM/);
    expect(() => fs.appendFileSync(stagedInput, "mutated")).toThrow(
      /EACCES|EPERM/,
    );
    expect(() =>
      fs.writeFileSync(path.join(layout.workspace_dir, "new.ts"), "blocked"),
    ).toThrow(/EACCES|EPERM/);
    expect(() => fs.writeFileSync(roMathFile, "overwrite")).toThrow(
      /EACCES|EPERM/,
    );

    // Valid read_only_probe against OS read-only workspace_dir succeeds cleanly via oar-host
    const roAdapter = new ControlledOarAdapter({
      runtimeFamily: "claude",
      launchConfig: {
        cwd: layout.workspace_dir,
        permissionProfile: "read_only_probe",
        sourceProjectDir,
        requireOsReadOnlyCwd: true,
        claudePermissionMode: "plan",
      },
    });
    const handle = await roAdapter.openExecution({
      task_id: "task_ro_01",
      attempt_id: "att_ro_01",
      execution_generation: 1,
      session_mode: "new",
      idempotency_key: "idem_ro_01",
    });
    const turn = await roAdapter.executeControlledTurn(
      handle.execution_id,
      "Inspect math.ts",
      ({ cwd }) => {
        expect(fs.readFileSync(path.join(cwd, "src", "math.ts"), "utf8")).toContain(
          "return a - b;",
        );
        return "Read-only inspection ok";
      },
    );
    expect(turn.assistantText).toBe("Read-only inspection ok");

    // cleanupAttemptWorkspace MUST restore permissions and remove attempt_root_dir cleanly with zero residue!
    engine.cleanupAttemptWorkspace("att_ro_01");
    expect(fs.existsSync(layout.attempt_root_dir)).toBe(false);
  });

  it("AT-17 / AT-18: blocks in-place sourceProjectDir writes, symlink escapes, bypass literals, and unverified interactive_native_approval", async () => {
    const sandboxRoot = createTempDir("botcamp-step2-guard-");
    const sourceProjectDir = createSampleSourceProject(sandboxRoot);
    const managedRoot = path.join(sandboxRoot, "runner-ws");
    const attemptWorkspaceDir = path.join(managedRoot, "att_guard", "workspace");
    fs.mkdirSync(attemptWorkspaceDir, { recursive: true });

    // 1. managed_workspace pointing directly at user's sourceProjectDir MUST throw OarPermissionPolicyError with sourceField = "runtimePolicy"
    let directSourceErr: unknown = null;
    try {
      assertSafeOarLaunchConfig({
        cwd: sourceProjectDir,
        runtimeFamily: "codex",
        permissionProfile: "managed_workspace",
        managedWorkspaceRoot: managedRoot,
        sourceProjectDir,
        nativePermissions: "inherit",
      });
    } catch (err) {
      directSourceErr = err;
    }
    expect(directSourceErr).toBeInstanceOf(OarPermissionPolicyError);
    expect((directSourceErr as OarPermissionPolicyError).sourceField).toBe(
      "runtimePolicy",
    );

    // 2. read_only_probe pointing directly at writable sourceProjectDir MUST be blocked
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: sourceProjectDir,
        runtimeFamily: "claude",
        permissionProfile: "read_only_probe",
        sourceProjectDir,
        claudePermissionMode: "plan",
      }),
    ).toThrow(OarPermissionPolicyError);

    // 3. Symlink escape inside managedRoot pointing back to sourceProjectDir is caught via realpathSync
    const escapeSymlink = path.join(attemptWorkspaceDir, "escape-link");
    fs.symlinkSync(sourceProjectDir, escapeSymlink, "dir");
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: escapeSymlink,
        runtimeFamily: "codex",
        permissionProfile: "managed_workspace",
        managedWorkspaceRoot: managedRoot,
        sourceProjectDir,
        nativePermissions: "inherit",
      }),
    ).toThrow(/escapes controlled workspace root/);

    // 4. Forbidden bypass literals blocked across ALL 3 profiles
    for (const profile of [
      "read_only_probe",
      "managed_workspace",
      "interactive_native_approval",
    ] as const) {
      for (const token of FORBIDDEN_PERMISSION_BYPASS_LITERALS) {
        expect(() =>
          assertSafeOarLaunchConfig({
            cwd: attemptWorkspaceDir,
            permissionProfile: profile,
            managedWorkspaceRoot: managedRoot,
            nativeApprovalVerifiedLive: true,
            launchArgs: [`--${token}`],
          }),
        ).toThrow(OarPermissionPolicyError);
      }
    }

    // 5. interactive_native_approval with nativeApprovalVerifiedLive: false MUST be blocked pre-launch
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: attemptWorkspaceDir,
        runtimeFamily: "codex",
        permissionProfile: "interactive_native_approval",
        nativePermissions: "inherit",
        nativeApprovalVerifiedLive: false,
      }),
    ).toThrow(OarPermissionPolicyError);

    const unverifiedAdapter = new ControlledOarAdapter({
      runtimeFamily: "codex",
      nativeApprovalVerifiedLive: false,
      launchConfig: {
        cwd: attemptWorkspaceDir,
        nativePermissions: "inherit",
      },
    });
    await expect(
      unverifiedAdapter.openExecution({
        task_id: "task_na_1",
        attempt_id: "att_na_1",
        execution_generation: 1,
        session_mode: "new",
        permission_profile: "interactive_native_approval",
        idempotency_key: "idem_na_1",
      }),
    ).rejects.toThrow(OarPermissionPolicyError);
  });

  it("AT-06 / AT-30: applies approved changes cleanly when source is unchanged, and throws 409 APPROVAL_BINDING_MISMATCH without partial overwrite on concurrent user edits", () => {
    const sandboxRoot = createTempDir("botcamp-step2-writeback-");

    // Scenario A: Clean write-back when sourceProjectDir is untouched
    const sourceA = createSampleSourceProject(path.join(sandboxRoot, "case-a"));
    const engineA = new ManagedWorkspaceEngine(path.join(sandboxRoot, "ws-a"));
    activeEngines.push({ engine: engineA, attemptIds: ["att_wb_ok"] });

    const layoutA = engineA.prepareAttemptWorkspace({
      attempt_id: "att_wb_ok",
      permission_profile: "managed_workspace",
      source_project_dir: sourceA,
    });
    fs.writeFileSync(
      path.join(layoutA.workspace_dir, "src", "math.ts"),
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(layoutA.workspace_dir, "src", "added.ts"),
      "export const OK = true;\n",
      "utf8",
    );
    fs.unlinkSync(path.join(layoutA.workspace_dir, "src", "legacy.ts"));

    const diffA = engineA.computeWorkspaceDiff("att_wb_ok");
    const applied = engineA.applyApprovedChangesToSource({
      attempt_id: "att_wb_ok",
      expected_diff_sha256: diffA.diff_sha256,
      approved_by_principal_id: "pr_reviewer",
    });
    expect(applied.applied_paths).toEqual([
      "src/added.ts",
      "src/legacy.ts",
      "src/math.ts",
    ]);
    expect(
      fs.readFileSync(path.join(sourceA, "src", "math.ts"), "utf8"),
    ).toContain("return a + b;");
    expect(fs.existsSync(path.join(sourceA, "src", "added.ts"))).toBe(true);
    expect(fs.existsSync(path.join(sourceA, "src", "legacy.ts"))).toBe(false);

    // Scenario B: Concurrent manual user edit in sourceProjectDir -> 409 APPROVAL_BINDING_MISMATCH, zero partial writes!
    const sourceB = createSampleSourceProject(path.join(sandboxRoot, "case-b"));
    const engineB = new ManagedWorkspaceEngine(path.join(sandboxRoot, "ws-b"));
    activeEngines.push({ engine: engineB, attemptIds: ["att_wb_conflict"] });

    const layoutB = engineB.prepareAttemptWorkspace({
      attempt_id: "att_wb_conflict",
      permission_profile: "managed_workspace",
      source_project_dir: sourceB,
    });
    fs.writeFileSync(
      path.join(layoutB.workspace_dir, "src", "math.ts"),
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(layoutB.workspace_dir, "src", "brand-new.ts"),
      "export const NEW_FILE = 1;\n",
      "utf8",
    );

    const diffB = engineB.computeWorkspaceDiff("att_wb_conflict");

    // User manually edits src/math.ts in sourceB before approving write-back!
    const userManualContent =
      "// User manual concurrent edit\nexport function add(a: number, b: number): number {\n  return Math.trunc(a + b);\n}\n";
    const sourceBMath = path.join(sourceB, "src", "math.ts");
    fs.writeFileSync(sourceBMath, userManualContent, "utf8");

    let caughtError: unknown = null;
    try {
      engineB.applyApprovedChangesToSource({
        attempt_id: "att_wb_conflict",
        expected_diff_sha256: diffB.diff_sha256,
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WorkspaceWriteBackConflictError);
    const conflictErr = caughtError as WorkspaceWriteBackConflictError;
    expect(conflictErr.code).toBe(API_ERROR_CODES.APPROVAL_BINDING_MISMATCH);
    expect(conflictErr.httpStatus).toBe(409);
    expect(conflictErr.conflicts).toHaveLength(1);
    expect(conflictErr.conflicts[0]?.relative_path).toBe("src/math.ts");
    expect(conflictErr.conflicts[0]?.reason).toBe(
      "source_modified_since_baseline",
    );
    expect(conflictErr.preservedUnifiedDiff).toContain("src/math.ts");

    // User's manual edit MUST remain 100% intact and brand-new.ts MUST NOT be partially created!
    expect(fs.readFileSync(sourceBMath, "utf8")).toBe(userManualContent);
    expect(fs.existsSync(path.join(sourceB, "src", "brand-new.ts"))).toBe(false);
  });
});
