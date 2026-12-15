import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { macBuildNumber, portableDocumentation, publish, resolveVersion } from "../scripts/release-policy.ts";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const candidate = "1.8.0-rc.1";

it("pins the unbuilt PWA fallback and built client to the same candidate", () => {
  expect(resolveVersion()).toBe(candidate);
  const template = readFileSync("apps/web/public/sw.js", "utf8");
  expect(template).toContain('/* __BOTCAMP_SW_CACHE_BASE__ */ "botcamp-app-shell-v' + candidate + '"');
});

it("keeps builds read-only and isolates production publication in a protected manual job", () => {
  const source = readFileSync(".github/workflows/release-macos.yml", "utf8");
  const build = parse(source);
  expect(build.permissions).toEqual({ contents: "read" });
  expect(source).not.toMatch(/\bwrite\b|GH_TOKEN|gh release|\bpublish\b/);
  expect(source).toContain("actions/upload-artifact");
  expect(source).toContain("scripts/release-policy.ts ci-version");
  const release = parse(readFileSync(".github/workflows/publish-release.yml", "utf8"));
  expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
  expect(release.jobs.publish).toMatchObject({ environment: "production-release", permissions: { contents: "write" } });
  expect(release.jobs.publish.if).toContain("refs/heads/main");
  expect(release.jobs.publish.if).toContain("PUBLISH");
});

function fixture() {
  const version = "1.8.0";
  const commit = "a".repeat(40);
  const tag = "v" + version;
  const names = ["BotCamp-1.8.0-macos-arm64.dmg", "BotCamp-1.8.0-portable.tar.gz", "install-cloud-or-cli.sh"];
  const manifest = names.map(name => sha(name) + "  " + name + "\n").join("");
  const assets = [...names, "SHA256SUMS.txt"].map((name, id) => ({
    id: id + 1, name, state: "uploaded", size: 123, digest: "sha256:" + sha(id === 3 ? manifest : name),
  }));
  const release = { id: 7, tag_name: tag, draft: true, prerelease: false, assets };
  const env = {
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: "LookJohnny/botcamp",
    RELEASE_VERSION: version, RELEASE_COMMIT: commit, MANIFEST_SHA256: sha(manifest),
    AUTHORIZE: "PUBLISH", APPROVED_RELEASE: tag + "@" + commit + ":" + sha(manifest),
  };
  const responses = { manifest, commit, releases: [release] };
  const writes: string[] = [];
  function api(route: string, ...options: string[]) {
    if (options.includes("--method")) {
      writes.push(route);
      return JSON.stringify({ ...release, draft: false });
    }
    if (route.endsWith("/releases?per_page=100")) return JSON.stringify([responses.releases]);
    if (route.endsWith("/releases/assets/4")) return responses.manifest;
    if (route.endsWith("/git/ref/tags/" + tag)) return JSON.stringify({ object: { type: "commit", sha: responses.commit } });
    throw new Error("Unexpected GitHub request");
  }
  return { release, api, responses, writes, env };
}

it.each([
  ["push", "refs/heads/main", candidate],
  ["pull_request", "refs/pull/17/merge", candidate],
  ["workflow_dispatch", "refs/heads/work", candidate],
  ["push", "refs/heads/candidates/1.8.0-rc.1", candidate],
  ["push", "refs/tags/v1.8.0-preview.2", "1.8.0-preview.2"],
  ["push", "refs/tags/v1.8.0-preview.1", "1.8.0-preview.1"],
  ["push", "refs/tags/v1.8.0-rc.1", "1.8.0-rc.1"],
  ["push", "refs/tags/v1.8.0", "1.8.0"],
  ["push", "refs/tags/v1.7.3", candidate],
  ["push", "refs/tags/vunknown/test", candidate],
])("build %s %s has no publication path", (event, ref, expected) => {
  const { env, api, writes } = fixture();
  expect(resolveVersion("", ref)).toBe(expected);
  expect(() => publish({ ...env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref }, api)).toThrow(/dispatch/);
  expect(writes).toEqual([]);
});

it("fails closed without approval, for non-final releases, and on any candidate identity drift", () => {
  const { env, api, responses, release, writes } = fixture();
  for (const change of [{ AUTHORIZE: "" }, { APPROVED_RELEASE: "" }, { RELEASE_VERSION: candidate },
    { RELEASE_VERSION: "1.8.0-preview.2" }, { RELEASE_VERSION: "1.7.3" }, { RELEASE_VERSION: "01.8.0" },
    { MANIFEST_SHA256: sha("different") }, { RELEASE_COMMIT: "b".repeat(40) }]) {
    expect(() => publish({ ...env, ...change }, api)).toThrow();
  }
  responses.commit = "b".repeat(40);
  expect(() => publish(env, api)).toThrow(/Tag commit/);
  responses.releases.push(release);
  expect(() => publish(env, api)).toThrow(/one final release/);
  responses.releases.pop();
  responses.manifest += "\n";
  expect(() => publish(env, api)).toThrow(/Manifest bytes/);
  responses.manifest = responses.manifest.slice(0, -1);
  for (const draft of [true, false]) {
    release.draft = draft;
    for (const asset of release.assets) {
      const initial = asset.digest;
      asset.digest = "sha256:" + sha("changed");
      expect(() => publish(env, api)).toThrow(/digest/);
      asset.digest = initial;
    }
  }
  expect(writes).toEqual([]);
});

it("rechecks a matching previously published release on every retry without public writes", () => {
  const { release, api, writes, env } = fixture();
  release.draft = false;
  for (let run = 0; run < 2; run++) expect(publish(env, api)).toContain("Already published");
  expect(writes).toEqual([]);
});

it("the approved path only promotes the specified existing draft in an in-memory simulation", () => {
  const { env, api, writes } = fixture();
  expect(publish(env, api)).toContain("Published");
  expect(writes).toEqual(["repos/LookJohnny/botcamp/releases/7"]);
});

it("reserves historical versions and pins all external documentation to a full commit", () => {
  for (const bad of ["1.7.3", "../1.8.0", "1.8.0-rc", "1.8.0\nTEST=1"]) {
    expect(() => resolveVersion(bad)).toThrow(/BOTCAMP_RELEASE_VERSION/);
  }
  expect(() => portableDocumentation("", "main")).toThrow(/commit/);
  const commit = "d".repeat(40);
  for (const name of ["README.md", "README.zh-CN.md", "deploy/README.md", "deploy/REGIONS.md"]) {
    const source = readFileSync(name, "utf8");
    const doc = portableDocumentation(source, commit);
    expect(doc).not.toMatch(/\]\((?:\.\/)?(?:docs|aws|deploy\/aws)\//);
    expect(doc).toContain("github.com/LookJohnny/botcamp/blob/" + commit + "/");
    if (name.startsWith("README")) {
      expect(source).toContain(resolveVersion());
      expect(source).toContain("/releases/tag/v1.7.3");
    }
  }
});

it("pins test-only references in PostgreSQL guides and preserves offline tools, guides and anchors", () => {
  const commit = "a".repeat(40);
  const guides = ["README", "acceptance", "region-load", "migration"];
  const render = (file: string, text: string) => portableDocumentation(text, commit, {
    file,
    bundled: name => name.endsWith(".md") || name.startsWith("scripts/postgres-migrate"),
    inSource: existsSync,
  });
  const docs = guides.map(name => {
    const file = `docs/postgres/${name}.md`;
    return render(file, readFileSync(file, "utf8"));
  }).join("\n");
  const root = "https://github.com/LookJohnny/botcamp/blob/" + commit + "/";
  for (const source of [
    "scripts/test-postgres-local.sh", "vitest.postgres.config.ts", "deploy/aws/postgres/rehearse.test.mjs",
    "tests/botrank-offline-http.test.ts", "deploy/aws/isolated-pair.mjs",
  ]) expect(docs).toContain("](" + root + source + ")");
  expect(docs).toContain("](../../scripts/postgres-migrate.mjs)");
  expect(docs).toContain("](../botrank/migration.md)");
  const file = "docs/postgres/acceptance.md";
  const anchors = "[guide](migration.md#restore) [section](#test) [site](https://example.org/)";
  expect(render(file, anchors)).toBe(anchors);
  expect(render(file, "[test](../../vitest.postgres.config.ts#L1)")).toBe("[test](" + root + "vitest.postgres.config.ts#L1)");
  expect(() => render(file, "[test](../../absent.ts)")).toThrow(/Broken link/);
  expect(() => render(file, "[test](../../../outside.md)")).toThrow(/outside source tree/);
});

it("keeps the public channel independent and rejects unverified or wrongly labelled local candidates", () => {
  const dir = mkdtempSync(join(tmpdir(), "botcamp-policy-"));
  try {
    const env = { PATH: process.env.PATH, HOME: dir, BOTCAMP_RELEASE_VERSION: candidate };
    const install = (...args: string[]) => spawnSync("bash", ["scripts/install-cloud-or-cli.sh", ...args], { env, encoding: "utf8" });
    expect(install("--help").stdout).toContain("public default: 1.7.3");
    expect(install("--version", candidate).stderr).toContain("--tarball and --checksums");
    const name = "BotCamp-" + candidate + "-portable.tar.gz";
    const archive = join(dir, name);
    const sums = join(dir, "SHA256SUMS.txt");
    mkdirSync(join(dir, "pkg/bin"), { recursive: true });
    writeFileSync(join(dir, "pkg/bin/botcamp"), "#!/bin/bash\nexit 0\n");
    writeFileSync(join(dir, "pkg/VERSION"), "1.7.3\n");
    expect(spawnSync("tar", ["-czf", archive, "-C", dir, "pkg"]).status).toBe(0);
    const args = ["--version", candidate, "--tarball", archive, "--checksums", sums];
    const line = sha(readFileSync(archive)) + "  " + name + "\n";
    writeFileSync(sums, line + line);
    expect(install(...args).stderr).toContain("one SHA-256");
    writeFileSync(sums, line);
    expect(install(...args).stderr).toContain("VERSION does not match");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("keeps macOS bundle metadata valid while preserving the full release identifier", () => {
  expect(macBuildNumber("1.8.0-preview.2")).toBe("1.8.0b2");
  expect(macBuildNumber(candidate)).toBe("1.8.0fc1");
  expect(macBuildNumber("1.8.0")).toBe("1.8.0");
  expect(() => macBuildNumber("1.8.0-rc.256")).toThrow(/build number/);
  const plist = readFileSync("desktop/macos/Info.plist", "utf8");
  expect(plist).toContain("<key>BotCampReleaseVersion</key>");
  expect(plist).toContain("__BOTCAMP_RELEASE__");
});

it("requires separate signing approval and stops on failed Apple acceptance in a disconnected fixture", () => {
  const dir = mkdtempSync(join(tmpdir(), "botcamp-notary-"));
  try {
    const log = join(dir, "operations");
    const commit = "b".repeat(40);
    const env = { PATH: dir, HOME: dir, VERSION: candidate, OUT_DIR: dir, PREVIEW: "0", LOG: log };
    for (const tool of ["codesign", "ditto", "spctl", "xcrun", "plutil", "git"]) {
      writeFileSync(join(dir, tool), [
        "#!/bin/bash",
        'echo "' + tool + ' $*" >> "$LOG"',
        tool === "git" ? "echo " + commit : tool === "plutil" ? 'echo "$STATUS"' : "exit 0",
      ].join("\n"), { mode: 0o755 });
    }
    const run = (script: string, extra = {}) => spawnSync("/bin/bash",
      ["-c", "set -euo pipefail; source scripts/macos-signing.sh; " + script],
      { env: { ...env, ...extra }, encoding: "utf8" });
    const mode = { BOTCAMP_MACOS_SIGNING: "developer-id" };
    const approval = { ...mode, BOTCAMP_MACOS_SIGNING_APPROVAL: "sign-and-notarize:" + candidate + ":" + commit };
    expect(run("configure_macos_signing; echo \"$SIGNING_MODE\"").stdout.trim()).toBe("adhoc");
    expect(run("configure_macos_signing", mode).stderr).toContain("Explicit approval");
    expect(run("configure_macos_signing", { ...approval, BOTCAMP_SKIP_BUILD: "1" }).stderr).toContain("complete build");
    expect(run("configure_macos_signing", approval).stderr).toContain("keychain");
    expect(readFileSync(log, "utf8")).not.toMatch(/codesign|xcrun/);
    expect(run("notarize_and_staple fixture.dmg dmg", { BOTCAMP_NOTARY_PROFILE: "fixture", STATUS: "Invalid" }).status).toBe(1);
    expect(readFileSync(log, "utf8")).not.toContain("stapler");
    expect(run("notarize_and_staple fixture.dmg dmg", { BOTCAMP_NOTARY_PROFILE: "fixture", STATUS: "Accepted" }).status).toBe(0);
    expect(readFileSync(log, "utf8")).toMatch(/stapler staple.*\nxcrun stapler validate.*\ncodesign.*\nspctl/);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
