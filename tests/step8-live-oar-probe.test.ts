import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../packages/contracts/src/index.js";
import { SetupSessionMachine } from "../packages/agent-adapter/src/index.js";
import {
  ControlledOarAdapter,
  OAR_UPSTREAM_BASELINE,
  probeLocalEnvironment,
  projectOrientation,
  type ControlledRuntimeProbeSummary,
  type OrientationInput,
} from "../packages/oar-host/src/index.js";

function isBinaryPresentOnHost(
  binaryName: string,
  extraDirs: readonly string[] = [],
): string | null {
  const home = os.homedir();
  const candidates = [
    ...extraDirs.map((dir) => path.join(dir, binaryName)),
    path.join(home, ".local", "bin", binaryName),
    path.join("/opt/homebrew/bin", binaryName),
    path.join("/usr/local/bin", binaryName),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  const whichRes = spawnSync("which", [binaryName], { encoding: "utf8" });
  if (whichRes.status === 0) {
    const found = whichRes.stdout.trim();
    if (found.length > 0 && fs.existsSync(found)) {
      return found;
    }
  }
  return null;
}

describe("Step 8 (TASK-V07-STEP8): @botcamp/oar-host Deep OAR orient() Unwrapping & Honest Connection Mapping", () => {
  it("deterministically unwraps all OAR 0.143.0 Probe<InstallationSnapshot> & Probe<AuthStatus> union branches, redacts secrets, and enforces SetupSession + live openExecution gates (AT-03, AT-16, AT-17)", async () => {
    const fixtureOrientation: OrientationInput = {
      observedAt: "2026-12-05T00:00:00.000Z",
      depth: "account",
      runtimes: [
        // 1. Missing binary: installation ok(not_found) + auth skipped(not_installed)
        {
          id: "codex",
          installation: {
            kind: "ok",
            value: { kind: "not_found" },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "skipped",
            because: "not_installed",
          },
        },
        // 2. Installed executable with unknown auth + secret leak in detail
        {
          id: "antigravity",
          installation: {
            kind: "ok",
            value: {
              kind: "available",
              via: "executable",
              command: "/Users/johnnyliu/.local/bin/agy",
              version: "1.5.21",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "ok",
            value: {
              kind: "unknown",
              source: "agy status",
              detail:
                "Unable to validate token Bearer sk-live-1234567890abcdef locally",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
        },
        // 3. Installed executable but explicitly logged_out
        {
          id: "claude",
          installation: {
            kind: "ok",
            value: {
              kind: "available",
              via: "executable",
              command: "/opt/homebrew/bin/claude",
              version: "2.1.40",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "ok",
            value: {
              kind: "logged_out",
              source: "claude auth status",
              detail: "Not signed in (rejected Bearer sk-live-1234567890abcdef)",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
        },
        // 4. Installed executable and verified logged_in
        {
          id: "codex-ready",
          installation: {
            kind: "ok",
            value: {
              kind: "available",
              via: "executable",
              command: "/usr/local/bin/codex",
              version: "0.42.0",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "ok",
            value: {
              kind: "logged_in",
              source: "codex login status",
              account: {
                credential: "account",
                metering: "plan",
                method: "chatgpt",
                email: "alice@example.com",
              },
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
        },
        // 5. Unsupported installed version (version_unsupported) with secret in reason
        {
          id: "claude-old",
          installation: {
            kind: "ok",
            value: {
              kind: "unsupported",
              code: "version_unsupported",
              via: "executable",
              command: "/usr/local/bin/claude",
              installedVersion: "0.9.0",
              requiredVersion: "2.0.0",
              reason:
                "Installed version 0.9.0 is below 2.0.0; debug Bearer sk-live-1234567890abcdef",
            },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "skipped",
            because: "not_installed",
          },
        },
        // 6. Bundled runtime with depth-skipped auth
        {
          id: "bundled-demo",
          installation: {
            kind: "ok",
            value: { kind: "available", via: "bundled" },
            observedAt: "2026-12-05T00:00:00.000Z",
          },
          auth: {
            kind: "skipped",
            because: "depth",
          },
        },
      ],
    };

    const projected = projectOrientation(fixtureOrientation);
    expect(projected.depth).toBe("account");
    expect(projected.observedAt).toBe("2026-12-05T00:00:00.000Z");
    expect(() => JSON.stringify(projected)).not.toThrow();

    const byId = new Map<string, ControlledRuntimeProbeSummary>(
      projected.runtimes.map((entry) => [entry.id, entry]),
    );

    // 1. not_found + skipped(not_installed)
    const codexMissing = byId.get("codex");
    expect(codexMissing).toBeDefined();
    expect(codexMissing?.installationProbeKind).toBe("ok");
    expect(codexMissing?.installationKind).toBe("not_found");
    expect(codexMissing?.installed).toBe(false);
    expect(codexMissing?.installationVia).toBeNull();
    expect(codexMissing?.executableCommand).toBeNull();
    expect(codexMissing?.detectedVersion).toBeNull();
    expect(codexMissing?.authProbeKind).toBe("skipped");
    expect(codexMissing?.authKind).toBe("skipped");
    expect(codexMissing?.authSkippedBecause).toBe("not_installed");
    expect(codexMissing?.authenticated).toBe(false);

    // 2. available(executable, 1.5.21) + auth ok(unknown) + Bearer token redaction
    const agyUnknown = byId.get("antigravity");
    expect(agyUnknown).toBeDefined();
    expect(agyUnknown?.installationProbeKind).toBe("ok");
    expect(agyUnknown?.installationKind).toBe("available");
    expect(agyUnknown?.installed).toBe(true);
    expect(agyUnknown?.installationVia).toBe("executable");
    expect(agyUnknown?.executableCommand).toBe("/Users/johnnyliu/.local/bin/agy");
    expect(agyUnknown?.detectedVersion).toBe("1.5.21");
    expect(agyUnknown?.authProbeKind).toBe("ok");
    expect(agyUnknown?.authKind).toBe("unknown");
    expect(agyUnknown?.authenticated).toBe(false);
    expect(agyUnknown?.authDetail).toContain("[REDACTED_TOKEN]");
    expect(agyUnknown?.authDetail).not.toContain("sk-live-1234567890abcdef");

    // 3. available(executable) + auth ok(logged_out) + redaction
    const claudeLoggedOut = byId.get("claude");
    expect(claudeLoggedOut?.installed).toBe(true);
    expect(claudeLoggedOut?.authKind).toBe("logged_out");
    expect(claudeLoggedOut?.authenticated).toBe(false);
    expect(claudeLoggedOut?.authDetail).toContain("[REDACTED_TOKEN]");
    expect(claudeLoggedOut?.authDetail).not.toContain("sk-live-1234567890abcdef");

    // 4. available(executable) + auth ok(logged_in)
    const codexReady = byId.get("codex-ready");
    expect(codexReady?.installed).toBe(true);
    expect(codexReady?.authenticated).toBe(true);
    expect(codexReady?.authKind).toBe("logged_in");
    expect(codexReady?.detectedVersion).toBe("0.42.0");
    expect(codexReady?.authDetail).toContain("chatgpt");

    // 5. unsupported(version_unsupported) + redaction
    const claudeOld = byId.get("claude-old");
    expect(claudeOld?.installationKind).toBe("unsupported");
    expect(claudeOld?.installed).toBe(false);
    expect(claudeOld?.detectedVersion).toBe("0.9.0");
    expect(claudeOld?.installationReason).toContain("[REDACTED_TOKEN]");
    expect(claudeOld?.installationReason).not.toContain(
      "sk-live-1234567890abcdef",
    );

    // 6. bundled + skipped(depth)
    const bundled = byId.get("bundled-demo");
    expect(bundled?.installed).toBe(true);
    expect(bundled?.installationVia).toBe("bundled");
    expect(bundled?.authKind).toBe("skipped");
    expect(bundled?.authSkippedBecause).toBe("depth");
    expect(bundled?.authenticated).toBe(false);

    // Verify ControlledOarAdapter.inspectConnection() maps every fixture honestly
    const disconnectedAdapter = new ControlledOarAdapter({
      runtimeFamily: "codex",
      launchConfig: { cwd: process.cwd(), nativePermissions: "inherit" },
      probeRuntime: async () => codexMissing ?? null,
    });
    const disconnectedConn = await disconnectedAdapter.inspectConnection();
    expect(disconnectedConn.state).toBe("disconnected");
    expect(disconnectedConn.runtime_installed).toBe(false);
    expect(disconnectedConn.authenticated).toBe(false);
    expect(disconnectedConn.model_ready).toBe(false);
    expect(disconnectedConn.runtime_version).toBe(OAR_UPSTREAM_BASELINE.version);

    const agyNeedsLoginAdapter = new ControlledOarAdapter({
      runtimeFamily: "antigravity",
      launchConfig: { cwd: process.cwd() },
      probeRuntime: async () => agyUnknown ?? null,
    });
    const agyManifest = agyNeedsLoginAdapter.describe();
    expect(agyManifest.connector_id).toBe("oar-antigravity-local");
    expect(agyManifest.display_name).toBe("Antigravity (Local Controlled Host)");
    expect(agyManifest.vendor).toBe("Google");

    const agyNeedsLoginConn = await agyNeedsLoginAdapter.inspectConnection();
    expect(agyNeedsLoginConn.state).toBe("needs_login");
    expect(agyNeedsLoginConn.runtime_installed).toBe(true);
    expect(agyNeedsLoginConn.authenticated).toBe(false);
    expect(agyNeedsLoginConn.model_ready).toBe(false);
    expect(agyNeedsLoginConn.runtime_version).toBe(
      `${OAR_UPSTREAM_BASELINE.version} (antigravity/1.5.21)`,
    );

    const claudeLoggedOutAdapter = new ControlledOarAdapter({
      runtimeFamily: "claude",
      launchConfig: { cwd: process.cwd(), claudePermissionMode: "plan" },
      probeRuntime: async () => claudeLoggedOut ?? null,
    });
    const claudeLoggedOutConn = await claudeLoggedOutAdapter.inspectConnection();
    expect(claudeLoggedOutConn.state).toBe("needs_login");
    expect(claudeLoggedOutConn.runtime_installed).toBe(true);
    expect(claudeLoggedOutConn.authenticated).toBe(false);

    const unsupportedAdapter = new ControlledOarAdapter({
      runtimeFamily: "claude",
      launchConfig: { cwd: process.cwd(), claudePermissionMode: "plan" },
      probeRuntime: async () => claudeOld ?? null,
    });
    const unsupportedConn = await unsupportedAdapter.inspectConnection();
    expect(unsupportedConn.state).toBe("qualification_unsupported");
    expect(unsupportedConn.runtime_installed).toBe(false);
    expect(unsupportedConn.authenticated).toBe(false);

    const readyAdapter = new ControlledOarAdapter({
      runtimeFamily: "codex",
      qualificationState: "authorized_verified",
      launchConfig: { cwd: process.cwd(), nativePermissions: "inherit" },
      probeRuntime: async () =>
        codexReady ? { ...codexReady, id: "codex" } : null,
    });
    const readyConn = await readyAdapter.inspectConnection();
    expect(readyConn.state).toBe("available");
    expect(readyConn.runtime_installed).toBe(true);
    expect(readyConn.authenticated).toBe(true);
    expect(readyConn.model_ready).toBe(true);
    expect(readyConn.runtime_version).toBe(
      `${OAR_UPSTREAM_BASELINE.version} (codex/0.42.0)`,
    );

    // SetupSessionMachine integration: missing CLI MUST fail runtime_location & native_identity checks and stay "设置向导"
    const setup = new SetupSessionMachine({
      setup_session_id: "setup_step8_1",
      owner_principal_id: "pr_alice",
      initial_device_id: "dev_mac_1",
    });

    const locCheck = await setup.reprobeCheck("runtime_location", async () => {
      const conn = await disconnectedAdapter.inspectConnection();
      return {
        passed: conn.runtime_installed,
        summary: conn.runtime_installed
          ? "CLI 已安装"
          : `CLI 未安装 (state=${conn.state})`,
        adapter_version: conn.adapter_version,
        runtime_version: conn.runtime_version,
      };
    });
    const authCheck = await setup.reprobeCheck("native_identity", async () => {
      const conn = await disconnectedAdapter.inspectConnection();
      return {
        passed: conn.authenticated,
        summary: conn.authenticated
          ? "已登录原生账号"
          : `未通过原生登录验证 (state=${conn.state})`,
        adapter_version: conn.adapter_version,
        runtime_version: conn.runtime_version,
      };
    });
    expect(locCheck.passed).toBe(false);
    expect(authCheck.passed).toBe(false);
    expect(setup.snapshot().header_badge).toBe("设置向导");
    expect(setup.snapshot().assistant_stage).toBe("deterministic_wizard");
    expect(() => setup.completeFirstBotRegistration("bot_fake")).toThrow(
      /Cannot mark Agent Assistant Ready before check "runtime_location" passes/,
    );

    // openExecution({ allow_simulation: false }) MUST throw 409 CONNECTOR_NOT_VERIFIED whenever state !== "available"
    for (const notReadyAdapter of [
      disconnectedAdapter,
      agyNeedsLoginAdapter,
      claudeLoggedOutAdapter,
      unsupportedAdapter,
    ]) {
      await expect(
        notReadyAdapter.openExecution({
          task_id: "task_live_gate",
          attempt_id: "att_live_gate",
          execution_generation: 1,
          session_mode: "new",
          idempotency_key: "idem_live_gate",
          allow_simulation: false,
        }),
      ).rejects.toMatchObject({
        name: "BotCampApiError",
        code: API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        httpStatus: 409,
      });
    }

    // Conversely, when state === "available" and qualificationState === "authorized_verified", allow_simulation: false succeeds
    const liveHandle = await readyAdapter.openExecution({
      task_id: "task_live_ok",
      attempt_id: "att_live_ok",
      execution_generation: 1,
      session_mode: "new",
      idempotency_key: "idem_live_ok",
      allow_simulation: false,
    });
    expect(liveHandle.state).toBe("running");
  });

  it(
    "live host probe: calls real @botiverse/oar@0.143.0 orient() for codex/claude/antigravity and truthfully reflects missing, unsupported, failed, and installed CLIs (AT-03, AT-16)",
    async () => {
      // 1. Deterministic minimal-PATH live probe: guarantees codex is absent from PATH & HOME/.local/bin -> not_found -> disconnected + 409
      const isolatedEmptyHome = fs.mkdtempSync(
        path.join(os.tmpdir(), "bc-oar-empty-home-"),
      );
      const minimalEnv: Readonly<Record<string, string | null>> = {
        PATH: "/usr/bin:/bin",
        HOME: isolatedEmptyHome,
        OAR_CODEX_BIN: null,
      };
      const minimalCodexSnap = await probeLocalEnvironment({
        runtimes: ["codex"],
        depth: "local",
        env: minimalEnv,
        timeoutMs: 15_000,
      });
      expect(minimalCodexSnap.depth).toBe("local");
      expect(minimalCodexSnap.runtimes.length).toBe(1);
      const minimalCodex = minimalCodexSnap.runtimes[0];
      expect(minimalCodex?.id).toBe("codex");
      expect(minimalCodex?.installationKind).toBe("not_found");
      expect(minimalCodex?.installed).toBe(false);
      expect(minimalCodex?.authKind).toBe("skipped");
      expect(minimalCodex?.authSkippedBecause).toBe("not_installed");
      expect(minimalCodex?.authenticated).toBe(false);

      const minimalCodexAdapter = new ControlledOarAdapter({
        runtimeFamily: "codex",
        launchConfig: {
          cwd: process.cwd(),
          nativePermissions: "inherit",
          env: minimalEnv,
        },
      });
      const minimalCodexConn = await minimalCodexAdapter.inspectConnection();
      expect(minimalCodexConn.state).toBe("disconnected");
      expect(minimalCodexConn.runtime_installed).toBe(false);
      expect(minimalCodexConn.authenticated).toBe(false);
      expect(minimalCodexConn.model_ready).toBe(false);

      await expect(
        minimalCodexAdapter.openExecution({
          task_id: "task_codex_minimal_missing",
          attempt_id: "att_codex_minimal_missing",
          execution_generation: 1,
          session_mode: "new",
          idempotency_key: "idem_codex_minimal_missing",
          allow_simulation: false,
        }),
      ).rejects.toMatchObject({
        name: "BotCampApiError",
        code: API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
        httpStatus: 409,
      });
      fs.rmSync(isolatedEmptyHome, { recursive: true, force: true });

      // 2. Live host probe across codex, claude, antigravity using host PATH + ~/.local/bin
      const localBinDir = path.join(os.homedir(), ".local", "bin");
      const currentPath =
        process.env.PATH ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
      const pathWithLocalBin = currentPath
        .split(path.delimiter)
        .includes(localBinDir)
        ? currentPath
        : `${localBinDir}${path.delimiter}${currentPath}`;
      const hostEnv: Readonly<Record<string, string | null>> = {
        PATH: pathWithLocalBin,
      };

      const liveSnapshot = await probeLocalEnvironment({
        runtimes: ["codex", "claude", "antigravity"],
        depth: "local",
        env: hostEnv,
        timeoutMs: 15_000,
      });

      expect(liveSnapshot.depth).toBe("local");
      expect(liveSnapshot.runtimes.length).toBe(3);

      const allowedUnwrappedKinds = new Set([
        "available",
        "not_found",
        "unsupported",
        "failed",
        "timed_out",
      ]);

      for (const entry of liveSnapshot.runtimes) {
        // Must NEVER report the raw outer Probe wrapper label "ok" as installationKind or authKind!
        expect(entry.installationKind).not.toBe("ok");
        expect(allowedUnwrappedKinds.has(entry.installationKind)).toBe(true);
        expect(entry.authKind).not.toBe("ok");
        expect(entry.installed).toBe(
          entry.installationProbeKind === "ok" &&
            entry.installationKind === "available",
        );
        expect(entry.authenticated).toBe(
          entry.installed &&
            entry.authProbeKind === "ok" &&
            entry.authKind === "logged_in",
        );
      }

      const byId = new Map(liveSnapshot.runtimes.map((r) => [r.id, r]));

      // Verify ControlledOarAdapter.inspectConnection() and allow_simulation: false gate for every runtime family
      const runtimeAdapters = [
        new ControlledOarAdapter({
          runtimeFamily: "codex",
          orientDepth: "local",
          launchConfig: {
            cwd: process.cwd(),
            nativePermissions: "inherit",
            env: hostEnv,
          },
        }),
        new ControlledOarAdapter({
          runtimeFamily: "claude",
          orientDepth: "local",
          launchConfig: {
            cwd: process.cwd(),
            claudePermissionMode: "plan",
            env: hostEnv,
          },
        }),
        new ControlledOarAdapter({
          runtimeFamily: "antigravity",
          orientDepth: "local",
          launchConfig: {
            cwd: process.cwd(),
            env: hostEnv,
          },
        }),
      ] as const;

      for (const adapter of runtimeAdapters) {
        const runtimeId = adapter.describe().connector_id.replace(/^oar-/, "").replace(/-local$/, "");
        const entry = byId.get(runtimeId);
        expect(entry).toBeDefined();
        const conn = await adapter.inspectConnection();

        if (entry?.installationKind === "unsupported") {
          expect(entry.installed).toBe(false);
          expect(conn.state).toBe("qualification_unsupported");
          expect(conn.runtime_installed).toBe(false);
          expect(conn.authenticated).toBe(false);
          expect(conn.model_ready).toBe(false);
        } else if (!entry?.installed) {
          expect(conn.state).toBe("disconnected");
          expect(conn.runtime_installed).toBe(false);
          expect(conn.authenticated).toBe(false);
          expect(conn.model_ready).toBe(false);
        } else if (!entry.authenticated) {
          expect(conn.state).toBe("needs_login");
          expect(conn.runtime_installed).toBe(true);
          expect(conn.authenticated).toBe(false);
          expect(conn.model_ready).toBe(false);
        } else {
          expect(conn.state).toBe("available");
          expect(conn.runtime_installed).toBe(true);
          expect(conn.authenticated).toBe(true);
          expect(conn.model_ready).toBe(true);
        }

        if (conn.state !== "available") {
          await expect(
            adapter.openExecution({
              task_id: `task_live_check_${runtimeId}`,
              attempt_id: `att_live_check_${runtimeId}`,
              execution_generation: 1,
              session_mode: "new",
              idempotency_key: `idem_live_check_${runtimeId}`,
              allow_simulation: false,
            }),
          ).rejects.toMatchObject({
            name: "BotCampApiError",
            code: API_ERROR_CODES.CONNECTOR_NOT_VERIFIED,
            httpStatus: 409,
          });
        }
      }

      // Cross-check antigravity (agy) when installed at ~/.local/bin/agy or on PATH
      const agyOnHost = isBinaryPresentOnHost("agy", [localBinDir]);
      const agyEntry = byId.get("antigravity");
      if (agyOnHost !== null && agyEntry?.installationKind === "available") {
        expect(agyEntry.installed).toBe(true);
        expect(agyEntry.installationVia).toBe("executable");
        expect(agyEntry.executableCommand).toContain("agy");
        expect(agyEntry.authenticated).toBe(false);

        const agyAdapter = new ControlledOarAdapter({
          runtimeFamily: "antigravity",
          orientDepth: "local",
          launchConfig: {
            cwd: process.cwd(),
            env: hostEnv,
          },
        });
        const agyConn = await agyAdapter.inspectConnection();
        expect(agyConn.runtime_installed).toBe(true);
        expect(agyConn.authenticated).toBe(false);
        expect(agyConn.model_ready).toBe(false);
        expect(agyConn.state).toBe("needs_login");
        if (agyEntry.detectedVersion) {
          expect(agyConn.runtime_version).toContain(
            `antigravity/${agyEntry.detectedVersion}`,
          );
        }
      }
    },
    25_000,
  );
});
