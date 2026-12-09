import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildDependencyManifest,
  scanInstalledPackages,
  serializeDependencyManifest,
  type DependencyManifest,
} from "./generate-dependency-manifest.ts";

export type CleanRoomRuleId =
  | "raft-restricted-source"
  | "license-whitelist"
  | "manifest-drift"
  | "legal-notice-missing"
  | "web-runtime-isolation"
  | "forbidden-permission-bypass"
  | "core-optional-isolation";

export interface CleanRoomViolation {
  readonly rule: CleanRoomRuleId;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
}

export interface CleanRoomReport {
  readonly ok: boolean;
  readonly rootDir: string;
  readonly checkedFiles: number;
  readonly checkedProductionDependencies: number;
  readonly violations: readonly CleanRoomViolation[];
}

export const ALLOWED_PRODUCTION_SPDX_LICENSES = new Set<string>([
  "Apache-2.0",
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
]);

const FORBIDDEN_RAFT_PATTERNS: readonly {
  readonly label: string;
  readonly regex: RegExp;
}[] = [
  { label: "raft-source", regex: /\braft-source\b/i },
  { label: "@raft/", regex: /@raft\/[a-z0-9._-]+/i },
  { label: "raft-sdk", regex: /\braft-sdk\b/i },
  { label: "raft-ui", regex: /\braft-ui\b/i },
  { label: "raft-daemon", regex: /\braft-daemon\b/i },
  { label: "@botiverse/raft", regex: /@botiverse\/raft\b/i },
  { label: "FSL-1.1", regex: /\bFSL-1(?:\.\d+)?\b/i },
  { label: "Functional Source License", regex: /Functional\s+Source\s+License/i },
  { label: "BUSL", regex: /\bBUSL(?:-\d+(?:\.\d+)?)?\b/i },
  { label: "Business Source License", regex: /Business\s+Source\s+License/i },
];

const FORBIDDEN_PERMISSION_PATTERNS: readonly {
  readonly label: string;
  readonly regex: RegExp;
}[] = [
  { label: "danger-full-access", regex: /danger-full-access/i },
  {
    label: "dangerously-skip-permissions",
    regex: /dangerously-skip-permissions/i,
  },
];

const PERMISSION_GUARD_ALLOWLIST = new Set<string>([
  "packages/oar-host/src/permission-guard.ts",
]);

const NODE_BUILTIN_MODULES = new Set<string>([
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "readline/promises",
  "repl",
  "sqlite",
  "stream",
  "stream/consumers",
  "stream/promises",
  "stream/web",
  "string_decoder",
  "sys",
  "test",
  "timers",
  "timers/promises",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

const SCANNABLE_EXTENSIONS = new Set<string>([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".css",
  ".html",
  ".txt",
  ".md",
]);

const CODE_EXTENSIONS = new Set<string>([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const IGNORED_DIRS = new Set<string>([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".git",
  ".vitest",
  ".botcamp-data",
]);

function toPosixRelative(rootDir: string, absolutePath: string): string {
  return path.relative(rootDir, absolutePath).split(path.sep).join("/");
}

function collectFilesRecursively(
  dirPath: string,
  extensionFilter?: ReadonlySet<string>,
): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }

  const results: string[] = [];

  function walk(currentDir: string): void {
    const entries = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (!extensionFilter) {
          results.push(fullPath);
        } else {
          const ext = path.extname(entry.name).toLowerCase();
          if (
            extensionFilter.has(ext) ||
            /^(LICENSE|LICENCE|NOTICE|COPYING)$/i.test(entry.name)
          ) {
            results.push(fullPath);
          }
        }
      }
    }
  }

  walk(dirPath);
  return results;
}

/**
 * Evaluates an SPDX license expression against the strict permissive whitelist.
 * Distinguishes OSI public-domain `Unlicense` from proprietary `UNLICENSED`.
 */
export function isAllowedProductionSpdxExpression(expression: string): boolean {
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    return false;
  }

  // Explicitly forbid known copyleft, source-available, proprietary, or unknown markers
  if (
    trimmed === "UNLICENSED" ||
    trimmed === "UNKNOWN" ||
    trimmed === "MISSING_ON_DISK" ||
    /^SEE\s+LICENSE\s+IN\b/i.test(trimmed)
  ) {
    return false;
  }

  const tokens = trimmed
    .replace(/\(/g, " ( ")
    .replace(/\)/g, " ) ")
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  let cursor = 0;

  function parseOr(): boolean {
    let value = parseAnd();
    while (tokens[cursor] === "OR") {
      cursor += 1;
      const right = parseAnd();
      value = value || right;
    }
    return value;
  }

  function parseAnd(): boolean {
    let value = parseAtom();
    while (tokens[cursor] === "AND") {
      cursor += 1;
      const right = parseAtom();
      value = value && right;
    }
    return value;
  }

  function parseAtom(): boolean {
    const token = tokens[cursor];
    if (!token) {
      return false;
    }
    if (token === "(") {
      cursor += 1;
      const inner = parseOr();
      if (tokens[cursor] !== ")") {
        return false;
      }
      cursor += 1;
      return inner;
    }
    if (token === "OR" || token === "AND" || token === ")") {
      return false;
    }
    cursor += 1;
    // Reject any copyleft or restricted license identifier immediately
    if (
      /^(A?L?GPL|SSPL|FSL|BUSL|UNLICENSED)/i.test(token) ||
      token === "UNKNOWN"
    ) {
      return false;
    }
    return ALLOWED_PRODUCTION_SPDX_LICENSES.has(token);
  }

  const result = parseOr();
  return cursor === tokens.length && result;
}

function scanContentForPatterns(
  fileRelPath: string,
  content: string,
  patterns: readonly { readonly label: string; readonly regex: RegExp }[],
  rule: CleanRoomRuleId,
  detailPrefix: string,
  violations: CleanRoomViolation[],
): void {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const pattern of patterns) {
      if (pattern.regex.test(lineText)) {
        violations.push({
          rule,
          file: fileRelPath,
          line: i + 1,
          message: `${detailPrefix} "${pattern.label}"`,
        });
      }
    }
  }
}

function checkRaftAndRestrictedSources(
  rootDir: string,
  workspaceFiles: readonly string[],
  violations: CleanRoomViolation[],
): number {
  let scanned = 0;

  // Root files to always scan
  const rootTargets = ["package.json", "pnpm-lock.yaml", "LICENSE"];
  for (const rel of rootTargets) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    scanned += 1;
    const content = fs.readFileSync(abs, "utf8");
    scanContentForPatterns(
      rel,
      content,
      FORBIDDEN_RAFT_PATTERNS,
      "raft-restricted-source",
      "Forbidden restricted Raft/FSL/BUSL reference",
      violations,
    );
  }

  for (const absFile of workspaceFiles) {
    const rel = toPosixRelative(rootDir, absFile);
    scanned += 1;
    const content = fs.readFileSync(absFile, "utf8");
    scanContentForPatterns(
      rel,
      content,
      FORBIDDEN_RAFT_PATTERNS,
      "raft-restricted-source",
      "Forbidden restricted Raft/FSL/BUSL reference",
      violations,
    );
  }

  return scanned;
}

function checkLegalNoticeFiles(
  rootDir: string,
  violations: CleanRoomViolation[],
): void {
  const rootLicense = path.join(rootDir, "LICENSE");
  if (!fs.existsSync(rootLicense)) {
    violations.push({
      rule: "legal-notice-missing",
      file: "LICENSE",
      message: "Missing repository root Apache-2.0 LICENSE file.",
    });
  }

  const rootNotice = path.join(rootDir, "NOTICE");
  if (!fs.existsSync(rootNotice)) {
    violations.push({
      rule: "legal-notice-missing",
      file: "NOTICE",
      message:
        "Missing repository root NOTICE file with OAR attribution and brand notice.",
    });
  } else {
    const noticeText = fs.readFileSync(rootNotice, "utf8");
    if (!noticeText.includes("@botiverse/oar")) {
      violations.push({
        rule: "legal-notice-missing",
        file: "NOTICE",
        message: "Root NOTICE file must attribute upstream @botiverse/oar.",
      });
    }
    if (!noticeText.includes("assets/brands/NOTICE.md")) {
      violations.push({
        rule: "legal-notice-missing",
        file: "NOTICE",
        message:
          "Root NOTICE file must preserve OAR assets/brands/NOTICE.md trademark restrictions.",
      });
    }
  }
}

function checkDependenciesAndManifest(
  rootDir: string,
  violations: CleanRoomViolation[],
): number {
  const lockfilePath = path.join(rootDir, "pnpm-lock.yaml");
  const manifestRelPath = "third-party/dependency-manifest.json";
  const manifestAbsPath = path.join(rootDir, manifestRelPath);

  if (!fs.existsSync(lockfilePath)) {
    violations.push({
      rule: "manifest-drift",
      file: "pnpm-lock.yaml",
      message: "Missing pnpm-lock.yaml lockfile.",
    });
    return 0;
  }

  let computedManifest: DependencyManifest;
  try {
    computedManifest = buildDependencyManifest(rootDir);
  } catch (error) {
    violations.push({
      rule: "manifest-drift",
      file: "pnpm-lock.yaml",
      message: `Failed to build dependency manifest: ${error instanceof Error ? error.message : String(error)}`,
    });
    return 0;
  }

  // Verify manifest file exists and has zero drift
  if (!fs.existsSync(manifestAbsPath)) {
    violations.push({
      rule: "manifest-drift",
      file: manifestRelPath,
      message:
        "Missing third-party/dependency-manifest.json; run `pnpm generate:manifest`.",
    });
  } else {
    const diskRaw = fs
      .readFileSync(manifestAbsPath, "utf8")
      .replace(/\r\n/g, "\n");
    const expectedRaw = serializeDependencyManifest(computedManifest);
    if (diskRaw !== expectedRaw) {
      violations.push({
        rule: "manifest-drift",
        file: manifestRelPath,
        message:
          "third-party/dependency-manifest.json is out of sync with pnpm-lock.yaml / node_modules; run `pnpm generate:manifest`.",
      });
    }
  }

  let prodChecked = 0;
  const hostInstalledIndex = scanInstalledPackages(rootDir);

  for (const dep of computedManifest.dependencies) {
    const depKey = `${dep.name}@${dep.version}`;
    const hostInstalled = hostInstalledIndex.get(depKey);
    const effectiveLicense = hostInstalled ? hostInstalled.license : dep.license;

    // Check ALL dependencies (prod and dev, including host-installed platform-optional binaries) for Raft/FSL/BUSL
    for (const pattern of FORBIDDEN_RAFT_PATTERNS) {
      if (
        pattern.regex.test(dep.name) ||
        pattern.regex.test(dep.license) ||
        pattern.regex.test(effectiveLicense)
      ) {
        violations.push({
          rule: "raft-restricted-source",
          file: hostInstalled?.packageJsonPath ?? dep.packageJsonPath ?? "pnpm-lock.yaml",
          message: `Forbidden restricted dependency or license: ${dep.name}@${dep.version} (${effectiveLicense}) matched "${pattern.label}".`,
        });
      }
    }

    if (!dep.scopes.includes("prod")) {
      continue;
    }

    prodChecked += 1;

    if (!dep.installed && !hostInstalled) {
      if (
        dep.license === "PLATFORM_OPTIONAL_NOT_INSTALLED" &&
        dep.optional &&
        dep.platformConstraints
      ) {
        continue;
      }
      violations.push({
        rule: "license-whitelist",
        file: manifestRelPath,
        message: `Production dependency ${dep.name}@${dep.version} is not installed on disk (${dep.license}).`,
      });
      continue;
    }

    if (!isAllowedProductionSpdxExpression(effectiveLicense)) {
      violations.push({
        rule: "license-whitelist",
        file: hostInstalled?.packageJsonPath ?? dep.packageJsonPath ?? manifestRelPath,
        message: `Disallowed or unknown production dependency license for ${dep.name}@${dep.version}: "${effectiveLicense}".`,
      });
    }
  }

  return prodChecked;
}

function isForbiddenWebSpecifier(
  specifier: string,
  isTypeOnlyImport: boolean,
): string | null {
  if (
    specifier === "@botcamp/oar-host" ||
    specifier.startsWith("@botcamp/oar-host/")
  ) {
    return `apps/web cannot import server-only package "${specifier}"`;
  }

  if (specifier === "oar" || specifier.startsWith("oar/")) {
    return `apps/web cannot directly import "${specifier}"`;
  }

  if (
    specifier === "@botiverse/oar" ||
    specifier.startsWith("@botiverse/oar/")
  ) {
    if (isTypeOnlyImport && specifier === "@botiverse/oar/observe") {
      return null;
    }
    return `apps/web cannot import "${specifier}" (only type-only imports from "@botiverse/oar/observe" or types via "@botcamp/contracts" are permitted)`;
  }

  if (specifier.startsWith("node:")) {
    return `apps/web cannot import Node.js built-in "${specifier}"`;
  }

  if (NODE_BUILTIN_MODULES.has(specifier)) {
    return `apps/web cannot import Node.js built-in "${specifier}"`;
  }

  return null;
}

function checkWebRuntimeIsolation(
  rootDir: string,
  violations: CleanRoomViolation[],
): void {
  const webRoot = path.join(rootDir, "apps", "web");
  if (!fs.existsSync(webRoot)) {
    return;
  }

  // 1. Check apps/web/package.json dependencies
  const webPkgPath = path.join(webRoot, "package.json");
  if (fs.existsSync(webPkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(webPkgPath, "utf8")) as Record<
        string,
        unknown
      >;
      for (const section of [
        "dependencies",
        "optionalDependencies",
        "peerDependencies",
        "devDependencies",
      ]) {
        const deps = pkg[section];
        if (!deps || typeof deps !== "object") continue;
        for (const depName of Object.keys(deps as Record<string, unknown>)) {
          if (
            depName === "@botcamp/oar-host" ||
            depName === "@botiverse/oar" ||
            depName === "oar"
          ) {
            violations.push({
              rule: "web-runtime-isolation",
              file: "apps/web/package.json",
              message: `apps/web/package.json must not declare "${depName}" in ${section}.`,
            });
          }
        }
      }
    } catch (error) {
      violations.push({
        rule: "web-runtime-isolation",
        file: "apps/web/package.json",
        message: `Unable to parse apps/web/package.json: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  // 2. Static scan of all apps/web code files
  const webCodeFiles = collectFilesRecursively(webRoot, CODE_EXTENSIONS);
  const staticImportRegex =
    /\b(import|export)\s+(type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g;
  const sideEffectImportRegex = /\bimport\s*["']([^"']+)["']/g;
  const dynamicImportOrRequireRegex =
    /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

  for (const absFile of webCodeFiles) {
    const rel = toPosixRelative(rootDir, absFile);
    const raw = fs.readFileSync(absFile, "utf8");
    // Strip comments while preserving newlines so line numbers stay exact
    const withoutComments = raw
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
      .replace(/\/\/[^\n]*/g, "");

    const lineNumberAt = (index: number): number =>
      withoutComments.slice(0, index).split("\n").length;

    let match: RegExpExecArray | null;

    staticImportRegex.lastIndex = 0;
    while ((match = staticImportRegex.exec(withoutComments)) !== null) {
      const isTypeOnly = Boolean(match[2]);
      const specifier = match[3] ?? "";
      const reason = isForbiddenWebSpecifier(specifier, isTypeOnly);
      if (reason) {
        violations.push({
          rule: "web-runtime-isolation",
          file: rel,
          line: lineNumberAt(match.index),
          message: reason,
        });
      }
    }

    sideEffectImportRegex.lastIndex = 0;
    while ((match = sideEffectImportRegex.exec(withoutComments)) !== null) {
      const specifier = match[1] ?? "";
      const reason = isForbiddenWebSpecifier(specifier, false);
      if (reason) {
        violations.push({
          rule: "web-runtime-isolation",
          file: rel,
          line: lineNumberAt(match.index),
          message: reason,
        });
      }
    }

    dynamicImportOrRequireRegex.lastIndex = 0;
    while (
      (match = dynamicImportOrRequireRegex.exec(withoutComments)) !== null
    ) {
      const specifier = match[1] ?? "";
      const reason = isForbiddenWebSpecifier(specifier, false);
      if (reason) {
        violations.push({
          rule: "web-runtime-isolation",
          file: rel,
          line: lineNumberAt(match.index),
          message: reason,
        });
      }
    }
  }
}

function checkForbiddenPermissionHardcoding(
  rootDir: string,
  workspaceFiles: readonly string[],
  violations: CleanRoomViolation[],
): void {
  for (const absFile of workspaceFiles) {
    const rel = toPosixRelative(rootDir, absFile);
    if (PERMISSION_GUARD_ALLOWLIST.has(rel)) {
      continue;
    }
    const content = fs.readFileSync(absFile, "utf8");
    scanContentForPatterns(
      rel,
      content,
      FORBIDDEN_PERMISSION_PATTERNS,
      "forbidden-permission-bypass",
      "Forbidden hardcoded permission bypass outside packages/oar-host/src/permission-guard.ts:",
      violations,
    );
  }
}

const OPTIONAL_GAMIFICATION_PACKAGES = new Set<string>([
  "@botcamp/characters",
  "@botcamp/presentation",
  "@botcamp/rewards",
]);

function isOptionalGamificationSpecifier(specifier: string): boolean {
  if (OPTIONAL_GAMIFICATION_PACKAGES.has(specifier)) {
    return true;
  }
  for (const pkg of OPTIONAL_GAMIFICATION_PACKAGES) {
    if (specifier.startsWith(`${pkg}/`)) {
      return true;
    }
  }
  return specifier.includes("packages-optional/");
}

/**
 * Enforces PRD v0.7 Core vs. Optional decoupling (`core-optional-isolation`):
 * Core modules (`apps/*`, `services/*`, `packages/*`) and core SQL migrations must NEVER
 * depend on or import optional gamification modules (`@botcamp/characters`,
 * `@botcamp/presentation`, `@botcamp/rewards`, or `packages-optional/*`).
 */
function checkCoreOptionalIsolation(
  rootDir: string,
  violations: CleanRoomViolation[],
): void {
  for (const coreTop of ["apps", "services", "packages"]) {
    const topAbs = path.join(rootDir, coreTop);
    if (!fs.existsSync(topAbs)) continue;

    const pkgJsonFiles = collectFilesRecursively(
      topAbs,
      new Set([".json"]),
    ).filter((file) => path.basename(file) === "package.json");

    for (const pkgFile of pkgJsonFiles) {
      const rel = toPosixRelative(rootDir, pkgFile);
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as Record<
          string,
          unknown
        >;
        for (const section of [
          "dependencies",
          "optionalDependencies",
          "peerDependencies",
          "devDependencies",
        ]) {
          const deps = parsed[section];
          if (!deps || typeof deps !== "object") continue;
          for (const depName of Object.keys(deps as Record<string, unknown>)) {
            if (OPTIONAL_GAMIFICATION_PACKAGES.has(depName)) {
              violations.push({
                rule: "core-optional-isolation",
                file: rel,
                message: `Core workspace package "${rel}" must not declare optional gamification dependency "${depName}" in ${section}.`,
              });
            }
          }
        }
      } catch (error) {
        violations.push({
          rule: "core-optional-isolation",
          file: rel,
          message: `Failed to parse ${rel}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    const codeFiles = collectFilesRecursively(topAbs, CODE_EXTENSIONS);
    const staticImportRegex =
      /\b(import|export)\s+(type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g;
    const sideEffectImportRegex = /\bimport\s*["']([^"']+)["']/g;
    const dynamicImportOrRequireRegex =
      /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

    for (const absFile of codeFiles) {
      const rel = toPosixRelative(rootDir, absFile);
      const raw = fs.readFileSync(absFile, "utf8");
      const withoutComments = raw
        .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
        .replace(/\/\/[^\n]*/g, "");

      const lineNumberAt = (index: number): number =>
        withoutComments.slice(0, index).split("\n").length;

      let match: RegExpExecArray | null;
      staticImportRegex.lastIndex = 0;
      while ((match = staticImportRegex.exec(withoutComments)) !== null) {
        const specifier = match[3] ?? "";
        if (isOptionalGamificationSpecifier(specifier)) {
          violations.push({
            rule: "core-optional-isolation",
            file: rel,
            line: lineNumberAt(match.index),
            message: `Core module "${rel}" cannot import optional gamification module "${specifier}".`,
          });
        }
      }

      sideEffectImportRegex.lastIndex = 0;
      while ((match = sideEffectImportRegex.exec(withoutComments)) !== null) {
        const specifier = match[1] ?? "";
        if (isOptionalGamificationSpecifier(specifier)) {
          violations.push({
            rule: "core-optional-isolation",
            file: rel,
            line: lineNumberAt(match.index),
            message: `Core module "${rel}" cannot import optional gamification module "${specifier}".`,
          });
        }
      }

      dynamicImportOrRequireRegex.lastIndex = 0;
      while (
        (match = dynamicImportOrRequireRegex.exec(withoutComments)) !== null
      ) {
        const specifier = match[1] ?? "";
        if (isOptionalGamificationSpecifier(specifier)) {
          violations.push({
            rule: "core-optional-isolation",
            file: rel,
            line: lineNumberAt(match.index),
            message: `Core module "${rel}" cannot dynamically load optional gamification module "${specifier}".`,
          });
        }
      }
    }
  }

  const coreMigrationsDir = path.join(rootDir, "services", "api", "migrations");
  if (fs.existsSync(coreMigrationsDir)) {
    const sqlFiles = collectFilesRecursively(
      coreMigrationsDir,
      new Set([".sql"]),
    );
    const forbiddenSqlTables = [
      "character_profiles",
      "character_asset_versions",
      "character_generation_jobs",
      "summon_sessions",
      "presentation_events",
      "reward_policies",
      "reward_ledger",
    ];
    for (const sqlFile of sqlFiles) {
      const rel = toPosixRelative(rootDir, sqlFile);
      const raw = fs.readFileSync(sqlFile, "utf8");
      for (const tableName of forbiddenSqlTables) {
        const createRegex = new RegExp(
          `\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableName}\\b`,
          "i",
        );
        if (createRegex.test(raw)) {
          violations.push({
            rule: "core-optional-isolation",
            file: rel,
            message: `Core SQL migration "${rel}" must not create optional gamification table "${tableName}".`,
          });
        }
      }
    }
  }
}

export function verifyCleanRoom(rootDir: string): CleanRoomReport {
  const resolvedRoot = path.resolve(rootDir);
  const violations: CleanRoomViolation[] = [];

  const workspaceFiles: string[] = [];
  for (const topDir of ["apps", "services", "packages", "packages-optional"]) {
    workspaceFiles.push(
      ...collectFilesRecursively(
        path.join(resolvedRoot, topDir),
        SCANNABLE_EXTENSIONS,
      ),
    );
  }

  checkLegalNoticeFiles(resolvedRoot, violations);
  const checkedFiles = checkRaftAndRestrictedSources(
    resolvedRoot,
    workspaceFiles,
    violations,
  );
  const checkedProductionDependencies = checkDependenciesAndManifest(
    resolvedRoot,
    violations,
  );
  checkWebRuntimeIsolation(resolvedRoot, violations);
  checkForbiddenPermissionHardcoding(resolvedRoot, workspaceFiles, violations);
  checkCoreOptionalIsolation(resolvedRoot, violations);

  return {
    ok: violations.length === 0,
    rootDir: resolvedRoot,
    checkedFiles,
    checkedProductionDependencies,
    violations,
  };
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  const rootArgIndex = process.argv.indexOf("--root");
  const rootDir =
    rootArgIndex !== -1 && process.argv[rootArgIndex + 1]
      ? path.resolve(process.argv[rootArgIndex + 1] as string)
      : process.cwd();

  const report = verifyCleanRoom(rootDir);
  if (!report.ok) {
    console.error(
      `[clean-room] FAILED with ${report.violations.length} violation(s):`,
    );
    for (const v of report.violations) {
      const loc = v.line !== undefined ? `${v.file}:${v.line}` : v.file;
      console.error(`  - [${v.rule}] ${loc}: ${v.message}`);
    }
    process.exit(1);
  }

  console.log(
    `[clean-room] PASSED (${report.checkedFiles} files scanned, ${report.checkedProductionDependencies} production dependencies verified, 0 violations).`,
  );
}
