import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDependencyManifest,
  serializeDependencyManifest,
  writeDependencyManifest,
} from "../scripts/generate-dependency-manifest.ts";
import {
  isAllowedProductionSpdxExpression,
  verifyCleanRoom,
} from "../scripts/verify-clean-room.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const VERIFY_SCRIPT = path.join(REPO_ROOT, "scripts", "verify-clean-room.ts");

const createdTempDirs: string[] = [];

function createCleanFixtureRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "botcamp-clean-room-"));
  createdTempDirs.push(dir);

  fs.writeFileSync(path.join(dir, "LICENSE"), "Apache License, Version 2.0\n");
  fs.writeFileSync(
    path.join(dir, "NOTICE"),
    "BotCamp\nUpstream @botiverse/oar (Apache-2.0)\nPreserves assets/brands/NOTICE.md restrictions.\n",
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify(
      {
        name: "@botcamp/fixture",
        private: true,
        type: "module",
        license: "Apache-2.0",
      },
      null,
      2,
    ) + "\n",
  );

  // Minimal valid pnpm-lock.yaml + on-disk installed MIT production dependency
  fs.writeFileSync(
    path.join(dir, "pnpm-lock.yaml"),
    [
      "lockfileVersion: '9.0'",
      "importers:",
      "  packages/oar-host:",
      "    dependencies:",
      "      safe-runtime-dep:",
      "        specifier: 1.0.0",
      "        version: 1.0.0",
      "packages:",
      "  safe-runtime-dep@1.0.0:",
      "    resolution: {integrity: sha512-c2FmZS1ydW50aW1lLWRlcA==}",
      "snapshots:",
      "  safe-runtime-dep@1.0.0: {}",
      "",
    ].join("\n"),
  );

  const safePkgDir = path.join(dir, "node_modules", "safe-runtime-dep");
  fs.mkdirSync(safePkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(safePkgDir, "package.json"),
    JSON.stringify(
      {
        name: "safe-runtime-dep",
        version: "1.0.0",
        license: "MIT",
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(path.join(safePkgDir, "LICENSE"), "MIT License\n");

  // Clean workspace files
  fs.mkdirSync(path.join(dir, "apps", "web", "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "apps", "web", "package.json"),
    JSON.stringify(
      {
        name: "@botcamp/web",
        private: true,
        type: "module",
        license: "Apache-2.0",
        dependencies: { "@botcamp/contracts": "workspace:*" },
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(dir, "apps", "web", "src", "index.ts"),
    'export const APP = "web";\n',
  );

  fs.mkdirSync(path.join(dir, "packages", "oar-host", "src"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(dir, "packages", "oar-host", "src", "permission-guard.ts"),
    'export const BLOCKED = ["danger-full-access", "dangerously-skip-permissions"] as const;\n',
  );

  fs.mkdirSync(path.join(dir, "packages", "task-core", "src"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(dir, "packages", "task-core", "src", "index.ts"),
    'export const TASK_CORE = "clean";\n',
  );

  writeDependencyManifest(dir);
  return dir;
}

function runVerifyCli(targetDir: string) {
  return spawnSync(process.execPath, [VERIFY_SCRIPT, "--root", targetDir], {
    encoding: "utf8",
  });
}

afterEach(() => {
  while (createdTempDirs.length > 0) {
    const dir = createdTempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("clean-room & safety static gate", () => {
  it("passes on the real BotCamp repository with zero violations", () => {
    const report = verifyCleanRoom(REPO_ROOT);
    expect(report.violations).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.checkedProductionDependencies).toBeGreaterThan(0);

    const cli = runVerifyCli(REPO_ROOT);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain("[clean-room] PASSED");
  });

  it("passes on a clean isolated fixture repository", () => {
    const fixture = createCleanFixtureRepo();
    const report = verifyCleanRoom(fixture);
    expect(report.violations).toEqual([]);
    expect(report.ok).toBe(true);

    const cli = runVerifyCli(fixture);
    expect(cli.status).toBe(0);
  });

  it("validates SPDX license expressions accurately (distinguishing Unlicense from UNLICENSED)", () => {
    expect(isAllowedProductionSpdxExpression("Apache-2.0")).toBe(true);
    expect(isAllowedProductionSpdxExpression("MIT")).toBe(true);
    expect(isAllowedProductionSpdxExpression("(MIT OR Apache-2.0)")).toBe(true);
    expect(isAllowedProductionSpdxExpression("(MIT AND BSD-3-Clause)")).toBe(
      true,
    );
    expect(isAllowedProductionSpdxExpression("Unlicense")).toBe(true);
    expect(isAllowedProductionSpdxExpression("UNLICENSED")).toBe(false);
    expect(isAllowedProductionSpdxExpression("AGPL-3.0")).toBe(false);
    expect(isAllowedProductionSpdxExpression("GPL-3.0-only")).toBe(false);
    expect(isAllowedProductionSpdxExpression("LGPL-2.1")).toBe(false);
    expect(isAllowedProductionSpdxExpression("SSPL-1.0")).toBe(false);
    expect(isAllowedProductionSpdxExpression("FSL-1.1-Apache-2.0")).toBe(false);
    expect(isAllowedProductionSpdxExpression("UNKNOWN")).toBe(false);
  });

  it("BLOCKS Violation #1: injected @raft/sdk dependency or FSL license header (non-zero exit)", () => {
    const fixture = createCleanFixtureRepo();
    fs.writeFileSync(
      path.join(fixture, "packages", "task-core", "src", "leaky.ts"),
      [
        "// Licensed under the Functional Source License, Version 1.1 (FSL-1.1)",
        'import { client } from "@raft/sdk";',
        "export const leak = client;",
        "",
      ].join("\n"),
    );

    const report = verifyCleanRoom(fixture);
    expect(report.ok).toBe(false);
    expect(
      report.violations.some((v) => v.rule === "raft-restricted-source"),
    ).toBe(true);

    const cli = runVerifyCli(fixture);
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("[raft-restricted-source]");
  });

  it("BLOCKS Violation #2: injected AGPL-3.0 production dependency and manifest drift (non-zero exit)", () => {
    const fixture = createCleanFixtureRepo();
    fs.writeFileSync(
      path.join(fixture, "pnpm-lock.yaml"),
      [
        "lockfileVersion: '9.0'",
        "importers:",
        "  packages/oar-host:",
        "    dependencies:",
        "      safe-runtime-dep:",
        "        specifier: 1.0.0",
        "        version: 1.0.0",
        "      copyleft-runtime-dep:",
        "        specifier: 2.0.0",
        "        version: 2.0.0",
        "packages:",
        "  safe-runtime-dep@1.0.0:",
        "    resolution: {integrity: sha512-c2FmZS1ydW50aW1lLWRlcA==}",
        "  copyleft-runtime-dep@2.0.0:",
        "    resolution: {integrity: sha512-Y29weWxlZnQtZGVw==}",
        "snapshots:",
        "  safe-runtime-dep@1.0.0: {}",
        "  copyleft-runtime-dep@2.0.0: {}",
        "",
      ].join("\n"),
    );

    const copyleftDir = path.join(
      fixture,
      "node_modules",
      "copyleft-runtime-dep",
    );
    fs.mkdirSync(copyleftDir, { recursive: true });
    fs.writeFileSync(
      path.join(copyleftDir, "package.json"),
      JSON.stringify(
        {
          name: "copyleft-runtime-dep",
          version: "2.0.0",
          license: "AGPL-3.0",
        },
        null,
        2,
      ) + "\n",
    );

    // First verify manifest drift is caught before regeneration
    const driftReport = verifyCleanRoom(fixture);
    expect(driftReport.ok).toBe(false);
    expect(
      driftReport.violations.some((v) => v.rule === "manifest-drift"),
    ).toBe(true);

    // Regenerate manifest so only the AGPL-3.0 production license violation remains
    writeDependencyManifest(fixture);
    const licenseReport = verifyCleanRoom(fixture);
    expect(licenseReport.ok).toBe(false);
    expect(
      licenseReport.violations.some(
        (v) =>
          v.rule === "license-whitelist" &&
          v.message.includes("copyleft-runtime-dep@2.0.0") &&
          v.message.includes("AGPL-3.0"),
      ),
    ).toBe(true);

    const cli = runVerifyCli(fixture);
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("[license-whitelist]");
  });

  it("BLOCKS Violation #3: apps/web importing @botcamp/oar-host or Node builtins (non-zero exit)", () => {
    const fixture = createCleanFixtureRepo();
    fs.writeFileSync(
      path.join(fixture, "apps", "web", "src", "bad-import.ts"),
      [
        'import { probeLocalEnvironment } from "@botcamp/oar-host";',
        'import fs from "node:fs";',
        "export const bad = [probeLocalEnvironment, fs];",
        "",
      ].join("\n"),
    );

    const report = verifyCleanRoom(fixture);
    expect(report.ok).toBe(false);
    const webViolations = report.violations.filter(
      (v) => v.rule === "web-runtime-isolation",
    );
    expect(webViolations.length).toBeGreaterThanOrEqual(2);
    expect(
      webViolations.some((v) => v.message.includes("@botcamp/oar-host")),
    ).toBe(true);
    expect(webViolations.some((v) => v.message.includes("node:fs"))).toBe(true);

    const cli = runVerifyCli(fixture);
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("[web-runtime-isolation]");
  });

  it("BLOCKS Violation #4: hardcoding dangerously-skip-permissions or danger-full-access outside oar-host guard (non-zero exit)", () => {
    const fixture = createCleanFixtureRepo();
    fs.writeFileSync(
      path.join(fixture, "packages", "task-core", "src", "unsafe.ts"),
      [
        "export const UNSAFE_FLAGS = [",
        '  "--dangerously-skip-permissions",',
        '  "danger-full-access",',
        "];",
        "",
      ].join("\n"),
    );

    const report = verifyCleanRoom(fixture);
    expect(report.ok).toBe(false);
    const permViolations = report.violations.filter(
      (v) => v.rule === "forbidden-permission-bypass",
    );
    expect(permViolations.length).toBe(2);

    const cli = runVerifyCli(fixture);
    expect(cli.status).not.toBe(0);
    expect(cli.stderr).toContain("[forbidden-permission-bypass]");
  });

  it("produces byte-identical dependency manifests across macOS/Linux/Windows platform-optional packages and CRLF/LF lockfiles", () => {
    const createPlatformVariantFixture = (params: {
      readonly installedOptionalPkg: "@esbuild/darwin-arm64" | "@esbuild/linux-x64";
      readonly lineEnding: "\n" | "\r\n";
    }): string => {
      const dir = createCleanFixtureRepo();
      const lockLines = [
        "lockfileVersion: '9.0'",
        "importers:",
        "  packages/oar-host:",
        "    dependencies:",
        "      safe-runtime-dep:",
        "        specifier: 1.0.0",
        "        version: 1.0.0",
        "    optionalDependencies:",
        "      '@esbuild/darwin-arm64':",
        "        specifier: 0.25.0",
        "        version: 0.25.0",
        "      '@esbuild/linux-x64':",
        "        specifier: 0.25.0",
        "        version: 0.25.0",
        "      '@esbuild/win32-x64':",
        "        specifier: 0.25.0",
        "        version: 0.25.0",
        "packages:",
        "  safe-runtime-dep@1.0.0:",
        "    resolution: {integrity: sha512-c2FmZS1ydW50aW1lLWRlcA==}",
        "  '@esbuild/darwin-arm64@0.25.0':",
        "    resolution: {integrity: sha512-ZGFyd2luLWFybTY0}",
        "    os: [darwin]",
        "    cpu: [arm64]",
        "  '@esbuild/linux-x64@0.25.0':",
        "    resolution: {integrity: sha512-bGludXgteDY0}",
        "    os: [linux]",
        "    cpu: [x64]",
        "  '@esbuild/win32-x64@0.25.0':",
        "    resolution: {integrity: sha512-d2luMzIteDY0}",
        "    os: [win32]",
        "    cpu: [x64]",
        "snapshots:",
        "  safe-runtime-dep@1.0.0: {}",
        "  '@esbuild/darwin-arm64@0.25.0':",
        "    optional: true",
        "  '@esbuild/linux-x64@0.25.0':",
        "    optional: true",
        "  '@esbuild/win32-x64@0.25.0':",
        "    optional: true",
        "",
      ];
      fs.writeFileSync(
        path.join(dir, "pnpm-lock.yaml"),
        lockLines.join(params.lineEnding),
      );

      const [scope, pkgName] = params.installedOptionalPkg.split("/");
      const optDir = path.join(dir, "node_modules", scope as string, pkgName as string);
      fs.mkdirSync(optDir, { recursive: true });
      fs.writeFileSync(
        path.join(optDir, "package.json"),
        JSON.stringify(
          {
            name: params.installedOptionalPkg,
            version: "0.25.0",
            license: "MIT",
          },
          null,
          2,
        ) + "\n",
      );
      fs.writeFileSync(path.join(optDir, "LICENSE"), "MIT License\n");
      return dir;
    };

    const darwinFixture = createPlatformVariantFixture({
      installedOptionalPkg: "@esbuild/darwin-arm64",
      lineEnding: "\n",
    });
    const linuxFixture = createPlatformVariantFixture({
      installedOptionalPkg: "@esbuild/linux-x64",
      lineEnding: "\r\n",
    });

    const darwinManifest = buildDependencyManifest(darwinFixture);
    const linuxManifest = buildDependencyManifest(linuxFixture);

    const darwinSerialized = serializeDependencyManifest(darwinManifest);
    const linuxSerialized = serializeDependencyManifest(linuxManifest);

    expect(darwinSerialized).toBe(linuxSerialized);
    expect(darwinManifest.summary.platformSkippedOptionalPackages).toBe(3);
    expect(darwinManifest.summary.installedPackages).toBe(1);

    // Committing the manifest generated on macOS must pass clean-room verification on Linux with zero drift
    fs.mkdirSync(path.join(linuxFixture, "third-party"), { recursive: true });
    fs.writeFileSync(
      path.join(linuxFixture, "third-party", "dependency-manifest.json"),
      darwinSerialized,
      "utf8",
    );
    const crossOsReport = verifyCleanRoom(linuxFixture);
    expect(crossOsReport.violations).toEqual([]);
    expect(crossOsReport.ok).toBe(true);
  });
});
