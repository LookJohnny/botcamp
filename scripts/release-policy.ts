// Node 24, standard library only. The protected job does not install or run candidate code.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { pathToFileURL } from "node:url";

const candidate = "1.8.0-preview.2";
const finalVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const buildVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:preview|rc)\.[1-9]\d*)?$/;

function requireMatch(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

// Never put unrecognized ref names in paths or the workflow environment.
// A historic tag rebuild also stays under the internal candidate's name.
function supported(version: string) {
  const match = buildVersion.exec(version);
  return match !== null && (Number(match[1]) > 1 || (match[1] === "1" && Number(match[2]) >= 8));
}

export function resolveVersion(value = "", ref = "") {
  if (value) {
    requireMatch(supported(value), "Invalid or reserved BOTCAMP_RELEASE_VERSION");
    return value;
  }
  const tag = ref.startsWith("refs/tags/v") && ref.slice("refs/tags/v".length);
  return tag && supported(tag) ? tag : candidate;
}

// CFBundleShortVersionString is numeric. CFBundleVersion admits b/fc suffixes.
export function macBuildNumber(value: string) {
  requireMatch(supported(value), "Expected a supported version");
  const [short, suffix] = value.split("-");
  requireMatch(short && /^\d{1,4}\.\d{1,2}\.\d{1,2}$/.test(short), "Invalid macOS version");
  if (!suffix) return short;
  const [stage, n] = suffix.split(".");
  requireMatch(Number(n) <= 255, "Invalid macOS build number");
  return short + (stage === "preview" ? "b" : "fc") + n;
}

export function portableDocumentation(text: string, commit: string, source?: {
  file: string;
  bundled: (name: string) => boolean;
  inSource: (name: string) => boolean;
}) {
  requireMatch(/^[0-9a-f]{40}$/.test(commit), "Full source commit required for portable docs");
  const root = "](https://github.com/LookJohnny/botcamp/blob/" + commit + "/";
  const pinned = text.replaceAll("](./docs/", root + "docs/")
    .replace(/\]\((?:\.\/)?(?:deploy\/)?aws\//g, root + "deploy/aws/");
  if (!source) return pinned;

  // Keep offline guides and migration tools usable after relocation. Test
  // harnesses and source files omitted from the archive follow its commit.
  return pinned.replace(/\]\((?![a-z][a-z\d+.-]*:|\/)([^\s)#?]+)([?#][^\s)]*)?\)/gi,
    (match, target: string, suffix = "") => {
      const name = posix.join(posix.dirname(source.file), target);
      requireMatch(name !== ".." && !name.startsWith("../"), `Link outside source tree: ${target}`);
      if (source.bundled(name)) return match;
      requireMatch(source.inSource(name), `Broken link in ${source.file}: ${target}`);
      return root + name + suffix + ")";
    });
}

interface Release {
  id: number;
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { id: number; name: string; digest: string; state: string; size: number }[];
}

type GitHub = (...args: string[]) => string;

// Publish only the exact, already-staged H08 draft. Never create or replace
// tags/releases/assets. A missing draft, ambiguous response or absent digest stops here.
export function publish(env: NodeJS.ProcessEnv, api: GitHub) {
  const version = env.RELEASE_VERSION ?? "";
  const commit = env.RELEASE_COMMIT ?? "";
  const digest = env.MANIFEST_SHA256 ?? "";
  const tag = "v" + version;
  requireMatch(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_REPOSITORY === "LookJohnny/botcamp" && env.AUTHORIZE === "PUBLISH", "Manual production dispatch required");
  requireMatch(finalVersion.test(version) && supported(version), "Expected a new final version");
  requireMatch(/^[0-9a-f]{40}$/.test(commit) && /^[0-9a-f]{64}$/.test(digest), "Invalid candidate identity");
  requireMatch(env.APPROVED_RELEASE === tag + "@" + commit + ":" + digest, "Missing or mismatched release approval");

  const repo = "repos/LookJohnny/botcamp";
  const pages: Release[][] = JSON.parse(api(repo + "/releases?per_page=100", "--paginate", "--slurp"));
  const matches = pages.flat().filter(r => r.tag_name === tag);
  const release = matches[0];
  requireMatch(matches.length === 1 && release && Number.isSafeInteger(release.id) &&
    release.prerelease === false && typeof release.draft === "boolean", "Expected one final release");

  const files = ["BotCamp-" + version + "-macos-arm64.dmg", "BotCamp-" + version + "-portable.tar.gz", "install-cloud-or-cli.sh"];
  function asset(name: string) {
    const item = release?.assets.find(a => a.name === name);
    requireMatch(item && item.state === "uploaded" && Number.isSafeInteger(item.id) && item.size > 0, "Missing asset: " + name);
    return item;
  }
  const sums = asset("SHA256SUMS.txt");
  requireMatch(release.assets.length === files.length + 1 && sums.digest === "sha256:" + digest,
    "Unexpected asset or manifest digest");
  const raw = api(repo + "/releases/assets/" + sums.id, "-H", "Accept: application/octet-stream");
  requireMatch(createHash("sha256").update(raw).digest("hex") === digest, "Manifest bytes changed");
  const lines = raw.replace(/\n$/, "").split("\n");
  requireMatch(lines.length === files.length, "Unexpected checksum entries");
  for (const name of files) {
    const hash = asset(name).digest;
    requireMatch(/^sha256:[0-9a-f]{64}$/.test(hash) && lines.includes(hash.slice(7) + "  " + name),
      "Asset digest mismatch: " + name);
  }

  let target = JSON.parse(api(repo + "/git/ref/tags/" + tag)).object;
  if (target.type === "tag" && /^[0-9a-f]{40}$/.test(target.sha)) {
    target = JSON.parse(api(repo + "/git/tags/" + target.sha)).object;
  }
  requireMatch(target.type === "commit" && target.sha === commit, "Tag commit mismatch");
  if (!release.draft) return "Already published with identical checksums";
  const updated: Release = JSON.parse(api(repo + "/releases/" + release.id,
    "--method", "PATCH", "-F", "draft=false", "-f", "make_latest=false"));
  requireMatch(updated.id === release.id && updated.draft === false && updated.tag_name === tag, "Publication not confirmed");
  return "Published the approved draft";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  switch (process.argv[2]) {
    case "build-version":
      console.log(resolveVersion(process.env.BOTCAMP_RELEASE_VERSION));
      break;
    case "mac-build-number":
      console.log(macBuildNumber(resolveVersion(process.env.BOTCAMP_RELEASE_VERSION)));
      break;
    case "ci-version":
      console.log(resolveVersion(process.env.INPUT_VERSION, process.env.GITHUB_REF));
      break;
    case "publish":
      console.log(publish(process.env, (...args) => execFileSync("gh", ["api", ...args],
        { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })));
      break;
    default:
      throw new Error("Expected build-version, mac-build-number, ci-version or publish");
  }
}
