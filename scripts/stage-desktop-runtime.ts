import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WORKSPACE_PACKAGES = [
  "agent-adapter",
  "content",
  "contracts",
  "oar-host",
  "policy",
  "provider-clients",
  "runtime-extensions",
  "sync",
  "task-core",
] as const;

function assertMacOsSelfContainedNodeBinary(nodeBinaryPath: string): void {
  if (process.platform !== "darwin") {
    return;
  }
  const output = execFileSync("otool", ["-L", nodeBinaryPath], {
    encoding: "utf8",
  });
  const lines = output.split(/\r?\n/).slice(1);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const libPath = trimmed.split(" (")[0]?.trim() ?? "";
    if (
      libPath &&
      !libPath.startsWith("/System/Library/") &&
      !libPath.startsWith("/usr/lib/")
    ) {
      throw new Error(
        `Refusing to bundle non-standalone Node binary (${nodeBinaryPath}): links external dylib "${libPath}". Use an official standalone Node 24 binary.`,
      );
    }
  }
}

function pruneNonTargetPlatformFiles(rootDir: string): void {
  const hostArch = process.arch; // e.g. "arm64" or "x64"
  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          /^(linux|win32|android|freebsd)-(arm64|x64|ia32|arm)/.test(
            entry.name,
          ) ||
          (entry.name === "darwin-x64" && hostArch === "arm64") ||
          (entry.name === "darwin-arm64" && hostArch === "x64")
        ) {
          fs.rmSync(full, { recursive: true, force: true });
          continue;
        }
        walk(full);
      } else if (entry.isFile() && entry.name === "doom.wasm") {
        fs.rmSync(full, { force: true });
      }
    }
  }
  walk(rootDir);
}
function copySanitizedPackageJson(srcPkgPath: string, destPkgPath: string): void {
  const raw = JSON.parse(fs.readFileSync(srcPkgPath, "utf8")) as Record<
    string,
    unknown
  >;
  // Strip `@botcamp/source` custom dev condition so standalone Node uses compiled `./dist/index.js`
  const exportsField = raw["exports"];
  if (exportsField && typeof exportsField === "object") {
    const dotExport = (exportsField as Record<string, unknown>)["."];
    if (dotExport && typeof dotExport === "object") {
      delete (dotExport as Record<string, unknown>)["@botcamp/source"];
    }
  }
  fs.mkdirSync(path.dirname(destPkgPath), { recursive: true });
  fs.writeFileSync(destPkgPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

function copyDirectoryRequired(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Missing required build output directory: ${srcDir}`);
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true, verbatimSymlinks: true });
}

function collectReachablePnpmVirtualDirs(
  pnpmRoot: string,
  entrySymlinkPath: string,
): ReadonlySet<string> {
  const visited = new Set<string>();

  function visitRealDir(realPkgDir: string): void {
    const rel = path.relative(pnpmRoot, realPkgDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return;
    }
    const virtualDir = rel.split(path.sep)[0];
    if (!virtualDir || visited.has(virtualDir)) {
      return;
    }
    visited.add(virtualDir);

    const nmDir = path.join(pnpmRoot, virtualDir, "node_modules");
    if (!fs.existsSync(nmDir)) {
      return;
    }
    for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
      const full = path.join(nmDir, entry.name);
      if (entry.name.startsWith("@") && entry.isDirectory()) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          const subFull = path.join(full, sub.name);
          if (sub.isSymbolicLink()) {
            visitRealDir(fs.realpathSync(subFull));
          }
        }
      } else if (entry.isSymbolicLink()) {
        visitRealDir(fs.realpathSync(full));
      }
    }
  }

  if (fs.existsSync(entrySymlinkPath)) {
    visitRealDir(fs.realpathSync(entrySymlinkPath));
  }
  return visited;
}

function main(): void {
  const targetResourcesDir = process.argv[2];
  const nodeBinaryPath = process.argv[3] ?? process.execPath;

  if (!targetResourcesDir) {
    console.error(
      "Usage: node scripts/stage-desktop-runtime.ts <Contents/Resources> [nodeBinaryPath]",
    );
    process.exit(1);
  }

  const repoRoot = process.cwd();
  const resourcesRoot = path.resolve(targetResourcesDir);
  const appOut = path.join(resourcesRoot, "app");
  const runtimeBinOut = path.join(resourcesRoot, "runtime", "bin");

  fs.rmSync(appOut, { recursive: true, force: true });
  fs.rmSync(path.join(resourcesRoot, "runtime"), {
    recursive: true,
    force: true,
  });
  fs.mkdirSync(appOut, { recursive: true });
  fs.mkdirSync(runtimeBinOut, { recursive: true });

  // 1. Validate & copy standalone Node 24 runtime binary
  assertMacOsSelfContainedNodeBinary(nodeBinaryPath);
  const destNode = path.join(runtimeBinOut, "node");
  if (process.platform === "darwin") {
    execFileSync("/bin/cp", ["-c", nodeBinaryPath, destNode]);
  } else {
    fs.copyFileSync(nodeBinaryPath, destNode);
  }
  fs.chmodSync(destNode, 0o755);

  // 2. Copy root legal notices & package manifest
  for (const rootFile of ["LICENSE", "NOTICE", "package.json"]) {
    const src = path.join(repoRoot, rootFile);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(appOut, rootFile));
    }
  }

  // 3. Stage services (`services/api`, `services/worker`)
  for (const svc of ["api", "worker"] as const) {
    copySanitizedPackageJson(
      path.join(repoRoot, "services", svc, "package.json"),
      path.join(appOut, "services", svc, "package.json"),
    );
    copyDirectoryRequired(
      path.join(repoRoot, "services", svc, "dist"),
      path.join(appOut, "services", svc, "dist"),
    );
  }
  const migrationsDir = path.join(repoRoot, "services", "api", "migrations");
  if (fs.existsSync(migrationsDir)) {
    copyDirectoryRequired(
      migrationsDir,
      path.join(appOut, "services", "api", "migrations"),
    );
  }

  // 4. Stage apps (`apps/web`, `apps/runner`)
  copySanitizedPackageJson(
    path.join(repoRoot, "apps", "web", "package.json"),
    path.join(appOut, "apps", "web", "package.json"),
  );
  copyDirectoryRequired(
    path.join(repoRoot, "apps", "web", "dist", "client"),
    path.join(appOut, "apps", "web", "dist", "client"),
  );
  const webPublic = path.join(repoRoot, "apps", "web", "public");
  if (fs.existsSync(webPublic)) {
    copyDirectoryRequired(
      webPublic,
      path.join(appOut, "apps", "web", "public"),
    );
  }

  copySanitizedPackageJson(
    path.join(repoRoot, "apps", "runner", "package.json"),
    path.join(appOut, "apps", "runner", "package.json"),
  );
  copyDirectoryRequired(
    path.join(repoRoot, "apps", "runner", "dist"),
    path.join(appOut, "apps", "runner", "dist"),
  );

  // 5. Stage internal `@botcamp/*` workspace packages & link root `node_modules/@botcamp/*`
  const rootBotcampScope = path.join(appOut, "node_modules", "@botcamp");
  fs.mkdirSync(rootBotcampScope, { recursive: true });

  for (const pkg of WORKSPACE_PACKAGES) {
    copySanitizedPackageJson(
      path.join(repoRoot, "packages", pkg, "package.json"),
      path.join(appOut, "packages", pkg, "package.json"),
    );
    copyDirectoryRequired(
      path.join(repoRoot, "packages", pkg, "dist"),
      path.join(appOut, "packages", pkg, "dist"),
    );
    const linkPath = path.join(rootBotcampScope, pkg);
    const relTarget = path.relative(
      rootBotcampScope,
      path.join(appOut, "packages", pkg),
    );
    fs.symlinkSync(relTarget, linkPath, "dir");
  }

  // 6. Stage production `.pnpm` virtual store closure for `@botiverse/oar`
  const pnpmSrcRoot = path.join(repoRoot, "node_modules", ".pnpm");
  const oarSymlink = path.join(
    repoRoot,
    "packages",
    "oar-host",
    "node_modules",
    "@botiverse",
    "oar",
  );
  const virtualDirs = collectReachablePnpmVirtualDirs(pnpmSrcRoot, oarSymlink);
  const pnpmDestRoot = path.join(appOut, "node_modules", ".pnpm");
  fs.mkdirSync(pnpmDestRoot, { recursive: true });

  // Use APFS clones for the entire dependency tree. The staging copy is pruned
  // and signed independently of the workspace, including its native modules.
  if (process.platform === "darwin" && virtualDirs.size > 0) {
    const sources = Array.from(virtualDirs, (dir) => path.join(pnpmSrcRoot, dir));
    execFileSync("/bin/cp", ["-cR", ...sources, pnpmDestRoot]);
  } else {
    for (const virtualDir of virtualDirs) {
      copyDirectoryRequired(path.join(pnpmSrcRoot, virtualDir), path.join(pnpmDestRoot, virtualDir));
    }
  }
  pruneNonTargetPlatformFiles(pnpmDestRoot);

  if (fs.existsSync(oarSymlink)) {
    const oarReal = fs.realpathSync(oarSymlink);
    const relFromPnpm = path.relative(pnpmSrcRoot, oarReal);
    const destOarReal = path.join(pnpmDestRoot, relFromPnpm);
    const destBotiverseScope = path.join(
      appOut,
      "packages",
      "oar-host",
      "node_modules",
      "@botiverse",
    );
    fs.mkdirSync(destBotiverseScope, { recursive: true });
    const relOarLink = path.relative(destBotiverseScope, destOarReal);
    fs.symlinkSync(
      relOarLink,
      path.join(destBotiverseScope, "oar"),
      "dir",
    );
  }

  console.log(
    JSON.stringify({
      event: "desktop_runtime_staged",
      resources_dir: resourcesRoot,
      workspace_packages: WORKSPACE_PACKAGES.length,
      pnpm_prod_virtual_dirs: virtualDirs.size,
    }),
  );
}

main();
