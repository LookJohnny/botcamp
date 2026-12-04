import { describe, expect, it } from "vitest";
import { orient, defaultRuntimes } from "@botiverse/oar";
import { initialStatus, reduceStatus, statusOf } from "@botiverse/oar/observe";
import { scriptedRuntime } from "@botiverse/oar/testing";
import * as oarHost from "../src/index.js";
import {
  FORBIDDEN_PERMISSION_BYPASS_LITERALS,
  OAR_HOST_PACKAGE,
  OAR_UPSTREAM_BASELINE,
  OarPermissionPolicyError,
  assertSafeOarLaunchConfig,
  probeLocalEnvironment,
  runControlledScriptedSmoke,
} from "../src/index.js";

describe("@botcamp/oar-host OAR baseline smoke tests", () => {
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

    // Ensure returned value is pure serializable JSON without raw Node process/stream handles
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

  it("blocks forbidden permission bypass flags in launchArgs and env", () => {
    expect(() =>
      assertSafeOarLaunchConfig({
        cwd: process.cwd(),
        nativePermissions: "inherit",
        launchArgs: ["--sandbox", "workspace-write"],
      }),
    ).not.toThrow();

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
});
