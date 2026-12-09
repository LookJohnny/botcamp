import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import YAML from "yaml";

export type DependencyScope = "dev" | "prod";

export interface PlatformConstraints {
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
}

export interface DependencyManifestEntry {
  readonly name: string;
  readonly version: string;
  readonly scopes: readonly DependencyScope[];
  readonly installed: boolean;
  readonly optional: boolean;
  readonly platformConstraints?: PlatformConstraints;
  readonly license: string;
  readonly integrity: string;
  readonly packageJsonPath: string | null;
  readonly licenseFiles: readonly string[];
  readonly noticeFiles: readonly string[];
}

export interface DependencyManifest {
  readonly schemaVersion: 1;
  readonly project: "botcamp";
  readonly projectLicense: "Apache-2.0";
  readonly lockfile: "pnpm-lock.yaml";
  readonly lockfileSha256: string;
  readonly summary: {
    readonly totalLockedPackages: number;
    readonly installedPackages: number;
    readonly platformSkippedOptionalPackages: number;
    readonly productionPackages: number;
    readonly devOnlyPackages: number;
  };
  readonly dependencies: readonly DependencyManifestEntry[];
}

interface LockfileImporterEntry {
  readonly specifier?: string;
  readonly version?: string;
}

interface LockfileImporter {
  readonly dependencies?: Record<string, LockfileImporterEntry>;
  readonly devDependencies?: Record<string, LockfileImporterEntry>;
  readonly optionalDependencies?: Record<string, LockfileImporterEntry>;
}

interface LockfilePackageMeta {
  readonly resolution?: {
    readonly integrity?: string;
    readonly tarball?: string;
  };
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
}

interface LockfileSnapshot {
  readonly optional?: boolean;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

interface PnpmLockfile {
  readonly lockfileVersion?: string | number;
  readonly importers?: Record<string, LockfileImporter>;
  readonly packages?: Record<string, LockfilePackageMeta>;
  readonly snapshots?: Record<string, LockfileSnapshot>;
}

interface InstalledPackageInfo {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly packageJsonPath: string;
  readonly licenseFiles: readonly string[];
  readonly noticeFiles: readonly string[];
}

const LICENSE_FILE_PATTERN =
  /^(licen[cs]e|copying|unlicense)(\.[a-z0-9_-]+)?$|license\.txt$/i;
const NOTICE_FILE_PATTERN = /^notice(\.[a-z0-9_-]+)?$/i;

function toPosixRelative(rootDir: string, absolutePath: string): string {
  return path.relative(rootDir, absolutePath).split(path.sep).join("/");
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function stripPeerSuffix(snapshotKey: string): string {
  const parenIndex = snapshotKey.indexOf("(");
  return parenIndex === -1 ? snapshotKey : snapshotKey.slice(0, parenIndex);
}

export function parsePackageKey(pkgKey: string): {
  readonly name: string;
  readonly version: string;
} {
  const cleanKey = stripPeerSuffix(pkgKey);
  const lastAt = cleanKey.lastIndexOf("@");
  if (lastAt <= 0) {
    return { name: cleanKey, version: "0.0.0" };
  }
  return {
    name: cleanKey.slice(0, lastAt),
    version: cleanKey.slice(lastAt + 1),
  };
}

function extractSpdxLicense(pkgJson: Record<string, unknown>): string {
  const rawLicense = pkgJson["license"];
  if (typeof rawLicense === "string" && rawLicense.trim().length > 0) {
    return rawLicense.trim();
  }
  if (
    rawLicense !== null &&
    typeof rawLicense === "object" &&
    "type" in rawLicense &&
    typeof (rawLicense as { type?: unknown }).type === "string"
  ) {
    return (rawLicense as { type: string }).type.trim();
  }

  const rawLicenses = pkgJson["licenses"];
  if (Array.isArray(rawLicenses) && rawLicenses.length > 0) {
    const types = rawLicenses
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (
          item !== null &&
          typeof item === "object" &&
          "type" in item &&
          typeof (item as { type?: unknown }).type === "string"
        ) {
          return (item as { type: string }).type.trim();
        }
        return "";
      })
      .filter((t) => t.length > 0);
    if (types.length === 1 && types[0]) {
      return types[0];
    }
    if (types.length > 1) {
      return `(${types.join(" OR ")})`;
    }
  }

  return "UNKNOWN";
}

function collectLegalFiles(pkgDir: string): {
  readonly licenseFiles: readonly string[];
  readonly noticeFiles: readonly string[];
} {
  const licenseFiles: string[] = [];
  const noticeFiles: string[] = [];

  function walk(currentDir: string, depth: number): void {
    if (depth > 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => compareCodePoints(a.name, b.name));

    for (const entry of entries) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.isSymbolicLink()
      ) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        // Scan top-level and known asset/legal directories for embedded notices (e.g., OAR assets/brands/NOTICE.md)
        if (
          depth === 0 ||
          entry.name === "assets" ||
          entry.name === "brands" ||
          entry.name === "licenses" ||
          entry.name === "legal"
        ) {
          walk(fullPath, depth + 1);
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (NOTICE_FILE_PATTERN.test(entry.name)) {
        noticeFiles.push(toPosixRelative(pkgDir, fullPath));
      } else if (LICENSE_FILE_PATTERN.test(entry.name)) {
        licenseFiles.push(toPosixRelative(pkgDir, fullPath));
      }
    }
  }

  walk(pkgDir, 0);
  licenseFiles.sort(compareCodePoints);
  noticeFiles.sort(compareCodePoints);

  return { licenseFiles, noticeFiles };
}

function registerPackageDir(
  rootDir: string,
  pkgDir: string,
  index: Map<string, InstalledPackageInfo>,
): void {
  const pkgJsonFile = path.join(pkgDir, "package.json");
  if (!fs.existsSync(pkgJsonFile)) {
    return;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(pkgJsonFile, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return;
  }

  const name = parsed["name"];
  const version = parsed["version"];
  if (typeof name !== "string" || typeof version !== "string") {
    return;
  }

  const key = `${name}@${version}`;
  const relativePkgJson = toPosixRelative(rootDir, pkgJsonFile);

  const existing = index.get(key);
  if (
    existing &&
    compareCodePoints(existing.packageJsonPath, relativePkgJson) <= 0
  ) {
    return;
  }

  const { licenseFiles, noticeFiles } = collectLegalFiles(pkgDir);
  index.set(key, {
    name,
    version,
    license: extractSpdxLicense(parsed),
    packageJsonPath: relativePkgJson,
    licenseFiles,
    noticeFiles,
  });
}

function scanNodeModulesDir(
  rootDir: string,
  nodeModulesDir: string,
  index: Map<string, InstalledPackageInfo>,
  skipSymlinks: boolean,
): void {
  if (!fs.existsSync(nodeModulesDir)) {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => compareCodePoints(a.name, b.name));

  for (const entry of entries) {
    if (entry.name === ".pnpm" || entry.name.startsWith(".")) {
      continue;
    }
    if (skipSymlinks && entry.isSymbolicLink()) {
      continue;
    }
    const entryPath = path.join(nodeModulesDir, entry.name);
    if (entry.name.startsWith("@")) {
      let scopedEntries: fs.Dirent[];
      try {
        scopedEntries = fs.readdirSync(entryPath, { withFileTypes: true });
      } catch {
        continue;
      }
      scopedEntries.sort((a, b) => compareCodePoints(a.name, b.name));
      for (const scoped of scopedEntries) {
        if (skipSymlinks && scoped.isSymbolicLink()) {
          continue;
        }
        const pkgDir = path.join(entryPath, scoped.name);
        registerPackageDir(rootDir, pkgDir, index);
      }
    } else {
      registerPackageDir(rootDir, entryPath, index);
    }
  }
}

export function scanInstalledPackages(
  rootDir: string,
): Map<string, InstalledPackageInfo> {
  const index = new Map<string, InstalledPackageInfo>();

  const pnpmStoreDir = path.join(rootDir, "node_modules", ".pnpm");
  if (fs.existsSync(pnpmStoreDir)) {
    const storeEntries = fs
      .readdirSync(pnpmStoreDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== "node_modules")
      .sort((a, b) => compareCodePoints(a.name, b.name));

    for (const storeEntry of storeEntries) {
      const innerNodeModules = path.join(
        pnpmStoreDir,
        storeEntry.name,
        "node_modules",
      );
      scanNodeModulesDir(rootDir, innerNodeModules, index, true);
    }
  }

  // Also scan direct real directories in root node_modules (supports flat node_modules fixtures)
  scanNodeModulesDir(rootDir, path.join(rootDir, "node_modules"), index, true);

  return index;
}

function resolveSnapshotKey(
  depName: string,
  depVersionSpec: string,
  snapshots: Record<string, LockfileSnapshot>,
): string {
  const combined = `${depName}@${depVersionSpec}`;
  if (combined in snapshots) {
    return combined;
  }
  if (depVersionSpec in snapshots) {
    return depVersionSpec;
  }
  return combined;
}

function collectScopeReachability(
  lock: PnpmLockfile,
  scope: DependencyScope,
): Set<string> {
  const snapshots = lock.snapshots ?? {};
  const importers = lock.importers ?? {};
  const reachable = new Set<string>();
  const visitedSnapshots = new Set<string>();
  const queue: string[] = [];

  for (const importerData of Object.values(importers)) {
    const depGroups =
      scope === "prod"
        ? [importerData.dependencies, importerData.optionalDependencies]
        : [importerData.devDependencies];

    for (const group of depGroups) {
      if (!group) continue;
      for (const [depName, depInfo] of Object.entries(group)) {
        const version = depInfo.version;
        if (!version || version.startsWith("link:")) {
          continue;
        }
        queue.push(resolveSnapshotKey(depName, version, snapshots));
      }
    }
  }

  while (queue.length > 0) {
    const currentSnapshotKey = queue.pop();
    if (!currentSnapshotKey || visitedSnapshots.has(currentSnapshotKey)) {
      continue;
    }
    visitedSnapshots.add(currentSnapshotKey);
    reachable.add(stripPeerSuffix(currentSnapshotKey));

    const snapshot = snapshots[currentSnapshotKey];
    if (!snapshot) {
      continue;
    }

    for (const group of [snapshot.dependencies, snapshot.optionalDependencies]) {
      if (!group) continue;
      for (const [depName, depVer] of Object.entries(group)) {
        queue.push(resolveSnapshotKey(depName, depVer, snapshots));
      }
    }
  }

  return reachable;
}

function isPlatformFiltered(meta: LockfilePackageMeta): boolean {
  return (
    (Array.isArray(meta.os) && meta.os.length > 0) ||
    (Array.isArray(meta.cpu) && meta.cpu.length > 0)
  );
}

export function buildDependencyManifest(rootDir: string): DependencyManifest {
  const lockfilePath = path.join(rootDir, "pnpm-lock.yaml");
  if (!fs.existsSync(lockfilePath)) {
    throw new Error(`Missing lockfile at ${lockfilePath}`);
  }

  const lockfileRaw = fs.readFileSync(lockfilePath, "utf8");
  const normalizedLockfile = lockfileRaw.replace(/\r\n/g, "\n");
  const lockfileSha256 = createHash("sha256")
    .update(normalizedLockfile, "utf8")
    .digest("hex");

  const parsedLock = (YAML.parse(normalizedLockfile) ?? {}) as PnpmLockfile;
  const lockPackages = parsedLock.packages ?? {};
  const lockSnapshots = parsedLock.snapshots ?? {};

  const prodReachable = collectScopeReachability(parsedLock, "prod");
  const devReachable = collectScopeReachability(parsedLock, "dev");
  const installedIndex = scanInstalledPackages(rootDir);

  const optionalKeys = new Set<string>();
  for (const [snapKey, snapVal] of Object.entries(lockSnapshots)) {
    if (snapVal.optional === true) {
      optionalKeys.add(stripPeerSuffix(snapKey));
    }
  }

  const entries: DependencyManifestEntry[] = [];
  let installedCount = 0;
  let platformSkippedCount = 0;
  let productionCount = 0;
  let devOnlyCount = 0;

  const sortedPackageKeys = Object.keys(lockPackages).sort((a, b) => {
    const parsedA = parsePackageKey(a);
    const parsedB = parsePackageKey(b);
    const byName = compareCodePoints(parsedA.name, parsedB.name);
    return byName !== 0 ? byName : compareCodePoints(parsedA.version, parsedB.version);
  });

  for (const pkgKey of sortedPackageKeys) {
    const meta = lockPackages[pkgKey] ?? {};
    const { name, version } = parsePackageKey(pkgKey);
    const scopes: DependencyScope[] = [];
    if (devReachable.has(pkgKey)) {
      scopes.push("dev");
    }
    if (prodReachable.has(pkgKey)) {
      scopes.push("prod");
    }
    scopes.sort(compareCodePoints);

    if (scopes.includes("prod")) {
      productionCount += 1;
    } else {
      devOnlyCount += 1;
    }

    const installedInfo = installedIndex.get(pkgKey);
    const platformFiltered = isPlatformFiltered(meta);
    const optional = optionalKeys.has(pkgKey) || platformFiltered;
    const isPlatformOptional = optional && platformFiltered;

    let license: string;
    let isRecordedInstalled = false;
    if (isPlatformOptional) {
      // Canonical OS-independent representation so committed manifest never drifts across darwin/linux/win32 runners
      platformSkippedCount += 1;
      license = "PLATFORM_OPTIONAL_NOT_INSTALLED";
    } else if (installedInfo) {
      installedCount += 1;
      isRecordedInstalled = true;
      license = installedInfo.license;
    } else {
      license = "MISSING_ON_DISK";
    }

    const platformConstraints: PlatformConstraints | undefined = platformFiltered
      ? {
          ...(meta.os && meta.os.length > 0 ? { os: [...meta.os] } : {}),
          ...(meta.cpu && meta.cpu.length > 0 ? { cpu: [...meta.cpu] } : {}),
        }
      : undefined;

    entries.push({
      name,
      version,
      scopes,
      installed: isRecordedInstalled,
      optional,
      ...(platformConstraints ? { platformConstraints } : {}),
      license,
      integrity: meta.resolution?.integrity ?? "UNKNOWN_INTEGRITY",
      packageJsonPath:
        isRecordedInstalled && installedInfo ? "package.json" : null,
      licenseFiles:
        isRecordedInstalled && installedInfo ? installedInfo.licenseFiles : [],
      noticeFiles:
        isRecordedInstalled && installedInfo ? installedInfo.noticeFiles : [],
    });
  }

  return {
    schemaVersion: 1,
    project: "botcamp",
    projectLicense: "Apache-2.0",
    lockfile: "pnpm-lock.yaml",
    lockfileSha256,
    summary: {
      totalLockedPackages: entries.length,
      installedPackages: installedCount,
      platformSkippedOptionalPackages: platformSkippedCount,
      productionPackages: productionCount,
      devOnlyPackages: devOnlyCount,
    },
    dependencies: entries,
  };
}

export function serializeDependencyManifest(
  manifest: DependencyManifest,
): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function writeDependencyManifest(
  rootDir: string,
  outputRelPath = "third-party/dependency-manifest.json",
): DependencyManifest {
  const manifest = buildDependencyManifest(rootDir);
  const outputPath = path.join(rootDir, outputRelPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, serializeDependencyManifest(manifest), "utf8");
  return manifest;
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

  const manifest = writeDependencyManifest(rootDir);
  console.log(
    `Generated third-party/dependency-manifest.json: ${manifest.summary.totalLockedPackages} locked (${manifest.summary.installedPackages} installed on disk, ${manifest.summary.productionPackages} production, ${manifest.summary.devOnlyPackages} dev-only, ${manifest.summary.platformSkippedOptionalPackages} platform-optional skipped).`,
  );
}
