import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OarRuntimeFamily } from "@botcamp/contracts";
import {
  userShellEnvironment,
  type AuthStatus,
  type InstallationSnapshot,
  type Runtime,
} from "@botiverse/oar";
import { scriptedRuntime } from "@botiverse/oar/testing";

const SHELL_ENV_CACHE_TTL_MS = 30_000;
const CLI_PROBE_TIMEOUT_MS = 4_500;
const MAX_SUBPROCESS_TURN_BYTES = 8 * 1024 * 1024;

let cachedLoginShellEnv: {
  readonly expiresAtMs: number;
  readonly env: Readonly<Record<string, string>>;
} | null = null;
let inflightShellEnvPromise: Promise<Readonly<Record<string, string>>> | null =
  null;

export function clearHostAgentCliEnvCache(): void {
  cachedLoginShellEnv = null;
  inflightShellEnvPromise = null;
}

function parseSemverTuple(name: string): readonly [number, number, number] {
  const cleaned = name.replace(/^v/i, "");
  const parts = cleaned.split(".");
  const major = Number.parseInt(parts[0] ?? "0", 10);
  const minor = Number.parseInt(parts[1] ?? "0", 10);
  const patch = Number.parseInt(parts[2] ?? "0", 10);
  return [
    Number.isFinite(major) ? major : 0,
    Number.isFinite(minor) ? minor : 0,
    Number.isFinite(patch) ? patch : 0,
  ];
}

function compareSemverDesc(a: string, b: string): number {
  const [a0, a1, a2] = parseSemverTuple(a);
  const [b0, b1, b2] = parseSemverTuple(b);
  if (b0 !== a0) return b0 - a0;
  if (b1 !== a1) return b1 - a1;
  return b2 - a2;
}

function listSubdirBins(
  parentDir: string,
  subSuffixSegments: readonly string[],
): readonly string[] {
  try {
    if (!fs.existsSync(parentDir)) {
      return [];
    }
    const entries = fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name)
      .sort(compareSemverDesc);
    const results: string[] = [];
    for (const name of entries) {
      const candidate = path.join(parentDir, name, ...subSuffixSegments);
      if (fs.existsSync(candidate)) {
        results.push(candidate);
      }
    }
    return results;
  } catch {
    return [];
  }
}

function codexAppBinDirs(homeDir: string): string[] {
  const roots = [path.join(homeDir, "Applications")];
  // An isolated HOME must not run the host's desktop CLI during discovery.
  if (path.resolve(homeDir) === path.resolve(os.homedir())) {
    roots.push("/Applications");
  }
  return roots.flatMap((root) => {
    const resources = path.join(root, "ChatGPT.app", "Contents", "Resources");
    return [
      path.join(resources, "codex-cli", "CodexCLI.app", "Contents", "MacOS"),
      resources,
      path.join(root, "Codex.app", "Contents", "Resources"),
    ];
  });
}

/**
 * Deterministic filesystem discovery of common macOS / Linux / Windows Agent CLI
 * installation directories that are omitted from `launchd` / GUI `.app` `PATH`
 * (`/usr/bin:/bin:/usr/sbin:/sbin`).
 */
export function collectKnownHostCliBinDirs(
  homeDir: string = os.homedir(),
): readonly string[] {
  const candidates: string[] = [
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, "bin"),
    // Vendor native CLI & desktop app bundle directories
    ...codexAppBinDirs(homeDir),
    path.join(homeDir, ".antigravity", "antigravity", "bin"),
    path.join(homeDir, ".gemini", "antigravity", "bin"),
    path.join(homeDir, "Library", "Application Support", "Antigravity", "bin"),
    "/Applications/Antigravity.app/Contents/Resources/app/bin",
    path.join(homeDir, ".claude", "local"),
    path.join(homeDir, ".claude", "local", "node_modules", ".bin"),
    path.join(homeDir, ".claude", "bin"),
    path.join(homeDir, ".cursor", "bin"),
    "/Applications/Cursor.app/Contents/Resources/app/bin",
    path.join(homeDir, ".opencode", "bin"),
    path.join(homeDir, ".kimi-code", "bin"),
    path.join(homeDir, ".factory", "bin"),
    path.join(homeDir, ".qoder", "bin"),
    path.join(homeDir, ".codeium", "windsurf", "bin"),
    // Node version managers & global package bins (`npm i -g`, `pnpm add -g`, `bun add -g`)
    ...listSubdirBins(path.join(homeDir, ".nvm", "versions", "node"), ["bin"]),
    ...listSubdirBins(path.join(homeDir, ".fnm", "node-versions"), [
      "installation",
      "bin",
    ]),
    ...listSubdirBins(
      path.join(
        homeDir,
        "Library",
        "Application Support",
        "fnm",
        "node-versions",
      ),
      ["installation", "bin"],
    ),
    ...listSubdirBins(
      path.join(homeDir, ".local", "share", "fnm", "node-versions"),
      ["installation", "bin"],
    ),
    path.join(homeDir, ".volta", "bin"),
    path.join(homeDir, ".asdf", "shims"),
    path.join(homeDir, ".local", "share", "mise", "shims"),
    path.join(homeDir, "Library", "pnpm"),
    path.join(homeDir, ".local", "share", "pnpm"),
    path.join(homeDir, ".bun", "bin"),
    path.join(homeDir, ".npm-global", "bin"),
    path.join(homeDir, ".yarn", "bin"),
    path.join(homeDir, ".config", "yarn", "global", "node_modules", ".bin"),
    // Homebrew (Apple Silicon & Intel / Linuxbrew)
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/home/linuxbrew/.linuxbrew/bin",
    // Python / uv / pipx / Conda / Rust / Go bins (`aider`, `kimi`, `goose`, etc.)
    ...listSubdirBins(path.join(homeDir, "Library", "Python"), ["bin"]),
    path.join(homeDir, ".pyenv", "shims"),
    path.join(homeDir, ".pixi", "bin"),
    path.join(homeDir, "miniconda3", "bin"),
    path.join(homeDir, "anaconda3", "bin"),
    "/opt/miniconda3/bin",
    path.join(homeDir, ".cargo", "bin"),
    path.join(homeDir, "go", "bin"),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];

  const seen = new Set<string>();
  const existing: string[] = [];
  for (const dir of candidates) {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    try {
      if (fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()) {
        existing.push(trimmed);
      }
    } catch {
      // Ignore unreadable candidate directory
    }
  }
  return Object.freeze(existing);
}

/**
 * Captures the user's interactive login-shell environment (bounded to 2s, cached for 30s)
 * so GUI-launched desktop apps (`BotCamp.app`) inherit `~/.zprofile` / `~/.zshrc` `PATH`
 * and user CLI home variables without hanging on slow shell plugins.
 */
export async function readCachedUserLoginShellEnv(
  forceRefresh = false,
): Promise<Readonly<Record<string, string>>> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedLoginShellEnv !== null &&
    now < cachedLoginShellEnv.expiresAtMs
  ) {
    return cachedLoginShellEnv.env;
  }
  if (!forceRefresh && inflightShellEnvPromise !== null) {
    return inflightShellEnvPromise;
  }

  inflightShellEnvPromise = (async () => {
    try {
      const captured = await userShellEnvironment({ timeoutMs: 2_000 });
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(captured.env)) {
        if (typeof v === "string") {
          cleaned[k] = v;
        }
      }
      const envObj = Object.freeze(cleaned);
      cachedLoginShellEnv = {
        expiresAtMs: Date.now() + SHELL_ENV_CACHE_TTL_MS,
        env: envObj,
      };
      return envObj;
    } catch {
      const empty = Object.freeze({});
      cachedLoginShellEnv = {
        expiresAtMs: Date.now() + 5_000,
        env: empty,
      };
      return empty;
    } finally {
      inflightShellEnvPromise = null;
    }
  })();

  return inflightShellEnvPromise;
}

export function mergeAugmentedCliPath(params: {
  readonly explicitPath?: string | null | undefined;
  readonly shellPath?: string | undefined;
  readonly processPath?: string | undefined;
  readonly homeDir?: string | undefined;
}): string {
  const orderedSegments: string[] = [];
  const seen = new Set<string>();
  const pushAll = (raw: string | undefined | null): void => {
    if (!raw) return;
    for (const seg of raw.split(path.delimiter)) {
      const trimmed = seg.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        orderedSegments.push(trimmed);
      }
    }
  };

  // If caller explicitly passed a custom `PATH` in `options.env`, keep caller's segments first!
  pushAll(params.explicitPath);
  for (const knownDir of collectKnownHostCliBinDirs(params.homeDir)) {
    if (!seen.has(knownDir)) {
      seen.add(knownDir);
      orderedSegments.push(knownDir);
    }
  }
  pushAll(params.shellPath);
  pushAll(params.processPath);

  return orderedSegments.join(path.delimiter);
}

async function preferNewerCodex(
  homeDir: string,
  searchPath: string,
): Promise<string> {
  // Limit execution to known installations, never every codex on a shell PATH.
  const dirs = [path.join(homeDir, ".local", "bin"), ...codexAppBinDirs(homeDir)]
    .filter((dir) => isExecutableFileSync(path.join(dir, "codex")));
  if (dirs.length < 2) return searchPath;

  const versions = await Promise.all(
    dirs.map(async (dir) => {
      const result = await runBoundedCommand({
        command: path.join(dir, "codex"),
        args: ["--version"],
        env: { HOME: homeDir, PATH: searchPath, TMPDIR: os.tmpdir() },
        timeoutMs: 1_500,
        maxBytes: 4_096,
      });
      const version = result.ok
        ? /^(?:codex(?:-cli)?\s+)?v?(\d+\.\d+\.\d+)\b/im.exec(result.stdout)?.[1]
        : undefined;
      return { dir, version };
    }),
  );
  let best = versions[0];
  for (const candidate of versions) {
    if (
      candidate.version &&
      (!best?.version || compareSemverDesc(candidate.version, best.version) < 0)
    ) {
      best = candidate;
    }
  }
  if (!best || best.dir === dirs[0]) return searchPath;
  const others = searchPath.split(path.delimiter).filter((dir) => dir !== best.dir);
  return [best.dir, ...others].join(path.delimiter);
}

/**
 * Builds an environment overlay for probing/running local Agent CLIs when the caller
 * did not restrict `env` to an isolated synthetic test fixture:
 * - Preserves explicit `callerEnv` keys (including `null` sentinels!).
 * - Augments `PATH` with login-shell `PATH` + deterministic tool-manager directories
 *   ONLY when `callerEnv` did not supply a deliberately isolated synthetic `PATH`
 *   (or when `augmentPath` is true).
 */
export const AGENT_CLI_USER_AUTH_ENV_KEYS: readonly string[] = Object.freeze([
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "CURSOR_API_KEY",
  "OPENCODE_API_KEY",
  "DASHSCOPE_API_KEY",
  "QWEN_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "KIMI_API_KEY",
  "MOONSHOT_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "XAI_API_KEY",
  "COPILOT_GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "CLINE_API_KEY",
  "QODER_PERSONAL_ACCESS_TOKEN",
  "FACTORY_API_KEY",
  "OLLAMA_API_BASE",
  "OLLAMA_HOST",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
]);

export async function buildAugmentedHostProbeEnv(
  callerEnv?: Readonly<Record<string, string | null>>,
  options?: {
    readonly forceShellRefresh?: boolean;
    readonly augmentExplicitPath?: boolean;
  },
): Promise<Readonly<Record<string, string | null>>> {
  const callerHasExplicitPath =
    callerEnv !== undefined &&
    Object.prototype.hasOwnProperty.call(callerEnv, "PATH");

  // If a caller explicitly passes `env.PATH` (e.g. deterministic isolated-PATH unit tests),
  // honor their exact `env` overlay unless `augmentExplicitPath: true` was requested!
  if (callerEnv !== undefined && callerHasExplicitPath && options?.augmentExplicitPath !== true) {
    return callerEnv;
  }

  const explicitHome =
    typeof callerEnv?.["HOME"] === "string" && callerEnv["HOME"].trim().length > 0
      ? callerEnv["HOME"].trim()
      : null;
  const realHome = os.homedir();
  const isCustomIsolatedHome =
    explicitHome !== null && path.resolve(explicitHome) !== path.resolve(realHome);

  const shellEnv = isCustomIsolatedHome
    ? Object.freeze({} as Record<string, string>)
    : await readCachedUserLoginShellEnv(options?.forceShellRefresh === true);

  const homeDir =
    explicitHome || shellEnv["HOME"] || process.env["HOME"] || realHome;

  const rawCallerPath = callerHasExplicitPath ? callerEnv?.["PATH"] : undefined;
  const mergedPath = mergeAugmentedCliPath({
    explicitPath: typeof rawCallerPath === "string" ? rawCallerPath : undefined,
    shellPath: isCustomIsolatedHome ? undefined : shellEnv["PATH"],
    processPath: isCustomIsolatedHome ? undefined : process.env["PATH"],
    homeDir,
  });

  const merged: Record<string, string | null> = {};
  // Carry over non-BotCamp CLI config directory pointers & user CLI auth vars from login shell
  for (const configKey of [
    "HOME",
    "USER",
    "LOGNAME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "GEMINI_CLI_HOME",
    "QWEN_HOME",
    "QODER_HOME",
    "DSH_HOME",
    "OPENCODE_CONFIG",
    "OPENCODE_CONFIG_DIR",
    "KIMI_INSTALL_DIR",
    ...AGENT_CLI_USER_AUTH_ENV_KEYS,
  ]) {
    const val = isCustomIsolatedHome
      ? undefined
      : (shellEnv[configKey] ?? process.env[configKey]);
    if (typeof val === "string" && val.length > 0) {
      merged[configKey] = val;
    }
  }
  if (!merged["HOME"]) {
    merged["HOME"] = homeDir;
  }
  if (!isCustomIsolatedHome) {
    const pinnedCodex = process.env["OAR_CODEX_BIN"] || shellEnv["OAR_CODEX_BIN"];
    if (pinnedCodex) merged["OAR_CODEX_BIN"] = pinnedCodex;
  }
  if (callerEnv) {
    for (const [k, v] of Object.entries(callerEnv)) {
      merged[k] = v;
    }
  }
  merged["PATH"] =
    callerHasExplicitPath || getEffectiveEnvValue("OAR_CODEX_BIN", merged)
      ? mergedPath
      : await preferNewerCodex(homeDir, mergedPath);
  return Object.freeze(merged);
}

function getEffectiveEnvValue(
  key: string,
  envOverlay?: Readonly<Record<string, string | null>>,
): string | undefined {
  if (envOverlay && Object.prototype.hasOwnProperty.call(envOverlay, key)) {
    const v = envOverlay[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
  }
  const hostVal = process.env[key];
  return typeof hostVal === "string" && hostVal.trim().length > 0
    ? hostVal.trim()
    : undefined;
}

function resolveEffectiveHome(
  envOverlay?: Readonly<Record<string, string | null>>,
): string {
  return getEffectiveEnvValue("HOME", envOverlay) ?? os.homedir();
}

function isCustomHomeOverlay(
  home: string,
  envOverlay?: Readonly<Record<string, string | null>>,
): boolean {
  const overlayHome =
    envOverlay && Object.prototype.hasOwnProperty.call(envOverlay, "HOME")
      ? envOverlay["HOME"]
      : undefined;
  if (typeof overlayHome !== "string" || overlayHome.trim().length === 0) {
    return false;
  }
  const hostHome = process.env["HOME"] ?? os.homedir();
  return path.resolve(home) !== path.resolve(hostHome);
}

function resolveEffectiveXdgConfigHome(
  home: string,
  envOverlay?: Readonly<Record<string, string | null>>,
): string {
  if (
    envOverlay &&
    Object.prototype.hasOwnProperty.call(envOverlay, "XDG_CONFIG_HOME")
  ) {
    const v = envOverlay["XDG_CONFIG_HOME"];
    return typeof v === "string" && v.trim().length > 0
      ? v.trim()
      : path.join(home, ".config");
  }
  if (isCustomHomeOverlay(home, envOverlay)) {
    return path.join(home, ".config");
  }
  return (
    getEffectiveEnvValue("XDG_CONFIG_HOME", envOverlay) ??
    path.join(home, ".config")
  );
}

function resolveEffectiveXdgDataHome(
  home: string,
  envOverlay?: Readonly<Record<string, string | null>>,
): string {
  if (
    envOverlay &&
    Object.prototype.hasOwnProperty.call(envOverlay, "XDG_DATA_HOME")
  ) {
    const v = envOverlay["XDG_DATA_HOME"];
    return typeof v === "string" && v.trim().length > 0
      ? v.trim()
      : path.join(home, ".local", "share");
  }
  if (isCustomHomeOverlay(home, envOverlay)) {
    return path.join(home, ".local", "share");
  }
  return (
    getEffectiveEnvValue("XDG_DATA_HOME", envOverlay) ??
    path.join(home, ".local", "share")
  );
}

function buildEffectiveChildEnv(
  envOverlay?: Readonly<Record<string, string | null>>,
): NodeJS.ProcessEnv {
  const strippedKeys = new Set<string>([
    "BOTCAMP_DEVICE_CREDENTIAL",
    "BOTCAMP_DEV_DEVICE_CREDENTIAL",
    "BOTCAMP_TASK_GRANT_TOKEN",
    "BOTCAMP_RUNNER_LOCAL_TOKEN",
    "BOTCAMP_SESSION_TOKEN",
  ]);
  if (envOverlay) {
    for (const [k, v] of Object.entries(envOverlay)) {
      if (v === null) {
        strippedKeys.add(k);
      }
    }
  }
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && !strippedKeys.has(k)) {
      out[k] = v;
    }
  }
  if (envOverlay) {
    for (const [k, v] of Object.entries(envOverlay)) {
      if (typeof v === "string" && !strippedKeys.has(k)) {
        out[k] = v;
      }
    }
  }
  return out;
}

function isExecutableFileSync(candidatePath: string): boolean {
  try {
    const st = fs.statSync(candidatePath);
    if (!st.isFile()) {
      return false;
    }
    if (process.platform !== "win32") {
      fs.accessSync(candidatePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(
  binaryNames: readonly string[],
  envOverlay?: Readonly<Record<string, string | null>>,
  extraCandidatePaths: readonly string[] = [],
  overrideEnvVar?: string,
): string | null {
  if (overrideEnvVar) {
    const explicitBin = getEffectiveEnvValue(overrideEnvVar, envOverlay);
    if (explicitBin && isExecutableFileSync(explicitBin)) {
      return explicitBin;
    }
  }

  const searchPath =
    getEffectiveEnvValue("PATH", envOverlay) ?? process.env["PATH"] ?? "";
  const dirs = searchPath
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter((d) => d.length > 0);

  for (const binName of binaryNames) {
    for (const dir of dirs) {
      const full = path.join(dir, binName);
      if (isExecutableFileSync(full)) {
        return full;
      }
      if (process.platform === "win32") {
        for (const ext of [".exe", ".cmd", ".bat"]) {
          if (isExecutableFileSync(`${full}${ext}`)) {
            return `${full}${ext}`;
          }
        }
      }
    }
  }

  for (const candidate of extraCandidatePaths) {
    if (isExecutableFileSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

interface BoundedCommandResult {
  readonly ok: boolean;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

function runBoundedCommand(params: {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
  readonly onStdoutChunk?: (text: string) => void;
}): Promise<BoundedCommandResult> {
  const timeoutMs = Math.max(250, params.timeoutMs ?? CLI_PROBE_TIMEOUT_MS);
  const maxBytes = params.maxBytes ?? 256 * 1024;
  const isPosix = process.platform !== "win32";

  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    let child;
    try {
      child = spawn(params.command, [...params.args], {
        cwd: params.cwd ?? os.tmpdir(),
        env: params.env,
        detached: isPosix,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      resolve({
        ok: false,
        code: null,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        timedOut: false,
      });
      return;
    }

    const killTree = (): void => {
      const pid = child.pid;
      if (typeof pid === "number" && pid > 1) {
        if (isPosix) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            // Ignore already-exited group
          }
        }
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Ignore already-exited pid
        }
      }
    };

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      resolve({
        ok: !timedOut && code === 0,
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
      });
    };

    const onAbort = (): void => {
      killTree();
      finish(null);
    };

    if (params.signal) {
      if (params.signal.aborted) {
        killTree();
        finish(null);
        return;
      }
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      finish(null);
    }, timeoutMs);
    timer.unref();

    child.stdout?.on("data", (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (stdoutBytes < maxBytes) {
        const slice = buf.subarray(0, Math.max(0, maxBytes - stdoutBytes));
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
        params.onStdoutChunk?.(slice.toString("utf8"));
      } else {
        killTree();
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (stderrBytes < maxBytes) {
        const slice = buf.subarray(0, Math.max(0, maxBytes - stderrBytes));
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      }
    });

    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

function hasNonEmptyFile(filePath: string, minBytes = 3): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

function readJsonKeysSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!hasNonEmptyFile(filePath, 2)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function hasAnyEnvKey(
  keys: readonly string[],
  envOverlay?: Readonly<Record<string, string | null>>,
): string | null {
  for (const key of keys) {
    if (getEffectiveEnvValue(key, envOverlay)) {
      return key;
    }
  }
  return null;
}

const COMMON_PROVIDER_ENV_KEYS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "DASHSCOPE_API_KEY",
  "MOONSHOT_API_KEY",
  "XAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "OLLAMA_API_BASE",
  "OLLAMA_HOST",
] as const;

/**
 * Supplemental credential/config readiness check for runtimes where upstream OAR's
 * `authStatus` is either `"unsupported"` (`opencode`, `dsh`) or only checks vendor OAuth
 * while ignoring local `settings.json` / environment API keys (`claude`, `qwen`, `kimi`).
 * Never reads or returns secret values — only checks existence / non-empty key names.
 */
export function evaluateSupplementalRuntimeAuth(
  runtimeFamily: OarRuntimeFamily,
  envOverlay?: Readonly<Record<string, string | null>>,
): { readonly authenticated: boolean; readonly source: string | null } {
  const home = resolveEffectiveHome(envOverlay);
  const xdgConfig = resolveEffectiveXdgConfigHome(home, envOverlay);
  const xdgData = resolveEffectiveXdgDataHome(home, envOverlay);

  if (runtimeFamily === "opencode") {
    const authJson = readJsonKeysSafe(path.join(xdgData, "opencode", "auth.json"));
    if (authJson && Object.keys(authJson).length > 0) {
      return { authenticated: true, source: "opencode/auth.json" };
    }
    const cfgDir =
      getEffectiveEnvValue("OPENCODE_CONFIG_DIR", envOverlay) ??
      path.join(xdgConfig, "opencode");
    const cfgJson =
      readJsonKeysSafe(path.join(cfgDir, "opencode.json")) ??
      readJsonKeysSafe(path.join(cfgDir, "config.json"));
    if (cfgJson && Object.keys(cfgJson).length > 0) {
      return { authenticated: true, source: "opencode.json" };
    }
    const hitKey = hasAnyEnvKey(
      ["OPENCODE_API_KEY", ...COMMON_PROVIDER_ENV_KEYS],
      envOverlay,
    );
    if (hitKey) {
      return { authenticated: true, source: `env:${hitKey}` };
    }
    return { authenticated: false, source: null };
  }

  if (runtimeFamily === "dsh") {
    const dshHome =
      getEffectiveEnvValue("DSH_HOME", envOverlay) ?? path.join(home, ".dsh");
    if (
      hasNonEmptyFile(path.join(dshHome, ".credentials.yaml"), 8) ||
      hasNonEmptyFile(path.join(dshHome, ".env"), 8)
    ) {
      return { authenticated: true, source: ".dsh/.credentials" };
    }
    const hitKey = hasAnyEnvKey(["DEEPSEEK_API_KEY"], envOverlay);
    if (hitKey) {
      return { authenticated: true, source: `env:${hitKey}` };
    }
    return { authenticated: false, source: null };
  }

  if (runtimeFamily === "claude") {
    const hitKey = hasAnyEnvKey(
      [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_OAUTH_TOKEN",
      ],
      envOverlay,
    );
    if (hitKey) {
      return { authenticated: true, source: `env:${hitKey}` };
    }
    const claudeDir =
      getEffectiveEnvValue("CLAUDE_CONFIG_DIR", envOverlay) ??
      path.join(home, ".claude");
    const settings = readJsonKeysSafe(path.join(claudeDir, "settings.json"));
    if (settings) {
      if (
        typeof settings["apiKeyHelper"] === "string" &&
        settings["apiKeyHelper"].trim().length > 0
      ) {
        return { authenticated: true, source: "claude/settings.json(apiKeyHelper)" };
      }
      const settingsEnv = settings["env"];
      if (settingsEnv && typeof settingsEnv === "object" && !Array.isArray(settingsEnv)) {
        const envRec = settingsEnv as Record<string, unknown>;
        for (const k of [
          "ANTHROPIC_API_KEY",
          "ANTHROPIC_AUTH_TOKEN",
          "CLAUDE_CODE_OAUTH_TOKEN",
        ]) {
          if (typeof envRec[k] === "string" && envRec[k].trim().length > 0) {
            return { authenticated: true, source: `claude/settings.json(${k})` };
          }
        }
      }
    }
    return { authenticated: false, source: null };
  }

  if (runtimeFamily === "qwen") {
    const qwenHome =
      getEffectiveEnvValue("QWEN_HOME", envOverlay) ?? path.join(home, ".qwen");
    if (hasNonEmptyFile(path.join(qwenHome, "oauth_creds.json"), 12)) {
      return { authenticated: true, source: ".qwen/oauth_creds.json" };
    }
    const hitKey = hasAnyEnvKey(
      [
        "DASHSCOPE_API_KEY",
        "QWEN_API_KEY",
        "QWEN_TOKEN_PLAN_API_KEY",
        "OPENAI_API_KEY",
      ],
      envOverlay,
    );
    if (hitKey) {
      return { authenticated: true, source: `env:${hitKey}` };
    }
    return { authenticated: false, source: null };
  }

  if (runtimeFamily === "kimi") {
    const hitKey = hasAnyEnvKey(["KIMI_API_KEY", "MOONSHOT_API_KEY"], envOverlay);
    if (hitKey) {
      return { authenticated: true, source: `env:${hitKey}` };
    }
    if (
      hasNonEmptyFile(path.join(home, ".kimi", "credentials.json"), 10) ||
      hasNonEmptyFile(path.join(home, ".kimi-code", "credentials.json"), 10)
    ) {
      return { authenticated: true, source: ".kimi/credentials.json" };
    }
    return { authenticated: false, source: null };
  }

  return { authenticated: false, source: null };
}

interface CustomCliAdapterSpec {
  readonly id: "gemini" | "cursor" | "aider" | "copilot" | "goose" | "cline";
  readonly brandName: string;
  readonly overrideEnvVar: string;
  readonly binaryNames: readonly string[];
  readonly extraCandidates: (home: string) => readonly string[];
  readonly versionArgs: readonly string[];
  readonly parseVersion: (output: string) => string | null;
  readonly checkAuth: (params: {
    readonly command: string;
    readonly home: string;
    readonly envOverlay?: Readonly<Record<string, string | null>>;
    readonly childEnv: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
  }) => Promise<AuthStatus>;
  readonly buildPromptArgs: (
    command: string,
    prompt: string,
  ) => readonly string[];
}

function extractFirstVersionToken(raw: string): string | null {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  if (!firstLine) return null;
  const semver = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(firstLine);
  return semver?.[1] ?? firstLine.slice(0, 48);
}

const CUSTOM_MAINSTREAM_CLI_SPECS: readonly CustomCliAdapterSpec[] = [
  {
    id: "gemini",
    brandName: "Gemini CLI",
    overrideEnvVar: "OAR_GEMINI_BIN",
    binaryNames: ["gemini"],
    extraCandidates: (home) => [path.join(home, ".local", "bin", "gemini")],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ home, envOverlay }) => {
      const geminiDir =
        getEffectiveEnvValue("GEMINI_CLI_HOME", envOverlay) ??
        path.join(home, ".gemini");
      if (hasNonEmptyFile(path.join(geminiDir, "oauth_creds.json"), 16)) {
        return { kind: "logged_in", source: ".gemini/oauth_creds.json" };
      }
      const accounts = readJsonKeysSafe(
        path.join(geminiDir, "google_accounts.json"),
      );
      if (
        accounts &&
        typeof accounts["active"] === "string" &&
        accounts["active"].trim().length > 0
      ) {
        return { kind: "logged_in", source: ".gemini/google_accounts.json" };
      }
      const hitKey = hasAnyEnvKey(
        [
          "GEMINI_API_KEY",
          "GOOGLE_API_KEY",
          "GOOGLE_GENERATIVE_AI_API_KEY",
          "GOOGLE_APPLICATION_CREDENTIALS",
        ],
        envOverlay,
      );
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      return {
        kind: "logged_out",
        source: ".gemini/oauth_creds.json",
        detail: "Gemini CLI installed; run `gemini` in terminal to sign in.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => ["-p", prompt],
  },
  {
    id: "cursor",
    brandName: "Cursor Agent",
    overrideEnvVar: "OAR_CURSOR_BIN",
    binaryNames: ["cursor-agent"],
    extraCandidates: (home) => [
      path.join(home, ".cursor", "bin", "cursor-agent"),
      path.join(home, ".local", "bin", "cursor-agent"),
      "/Applications/Cursor.app/Contents/Resources/app/bin/cursor-agent",
    ],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ command, home, envOverlay, childEnv, timeoutMs }) => {
      const hitKey = hasAnyEnvKey(["CURSOR_API_KEY"], envOverlay);
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      const xdgConfig = resolveEffectiveXdgConfigHome(home, envOverlay);
      for (const rel of [
        path.join(home, ".cursor", "auth.json"),
        path.join(home, ".cursor", "cli-config.json"),
        path.join(xdgConfig, "cursor", "auth.json"),
      ]) {
        const parsed = readJsonKeysSafe(rel);
        if (
          parsed &&
          (typeof parsed["accessToken"] === "string" ||
            typeof parsed["apiKey"] === "string" ||
            typeof parsed["authToken"] === "string" ||
            typeof parsed["email"] === "string")
        ) {
          return { kind: "logged_in", source: path.basename(rel) };
        }
      }
      const statusRes = await runBoundedCommand({
        command,
        args: ["status"],
        env: childEnv,
        timeoutMs: Math.min(timeoutMs, 3_500),
      });
      const out = `${statusRes.stdout}\n${statusRes.stderr}`;
      if (
        statusRes.ok &&
        /\blogged in\b|\bauthenticated\b/i.test(out) &&
        !/\bnot logged in\b|\bunauthenticated\b/i.test(out)
      ) {
        return { kind: "logged_in", source: "cursor-agent status" };
      }
      return {
        kind: "logged_out",
        source: "cursor-agent status",
        detail: "Cursor Agent installed; run `cursor-agent login` to authenticate.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => ["-p", prompt],
  },
  {
    id: "aider",
    brandName: "Aider",
    overrideEnvVar: "OAR_AIDER_BIN",
    binaryNames: ["aider"],
    extraCandidates: (home) => [path.join(home, ".local", "bin", "aider")],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ home, envOverlay }) => {
      const hitKey = hasAnyEnvKey(COMMON_PROVIDER_ENV_KEYS, envOverlay);
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      for (const cfg of [
        path.join(home, ".aider.conf.yml"),
        path.join(home, ".aider", "oauth-keys.env"),
      ]) {
        if (hasNonEmptyFile(cfg, 8)) {
          return { kind: "logged_in", source: path.basename(cfg) };
        }
      }
      return {
        kind: "logged_out",
        source: "~/.aider.conf.yml",
        detail: "Aider installed; configure ~/.aider.conf.yml or a model API key.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => [
      "--yes-always",
      "--no-auto-commits",
      "--no-git",
      "--message",
      prompt,
    ],
  },
  {
    id: "copilot",
    brandName: "GitHub Copilot CLI",
    overrideEnvVar: "OAR_COPILOT_BIN",
    binaryNames: ["copilot"],
    extraCandidates: (home) => [path.join(home, ".local", "bin", "copilot")],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ home, envOverlay }) => {
      const hitKey = hasAnyEnvKey(
        ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
        envOverlay,
      );
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      const xdgConfig = resolveEffectiveXdgConfigHome(home, envOverlay);
      for (const cfg of [
        path.join(home, ".copilot", "config.json"),
        path.join(xdgConfig, "github-copilot", "hosts.json"),
        path.join(xdgConfig, "github-copilot", "apps.json"),
        path.join(xdgConfig, "gh", "hosts.yml"),
      ]) {
        if (hasNonEmptyFile(cfg, 10)) {
          return { kind: "logged_in", source: path.basename(cfg) };
        }
      }
      return {
        kind: "logged_out",
        source: "~/.copilot/config.json",
        detail: "GitHub Copilot CLI installed; run `copilot login` to authenticate.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => ["-p", prompt],
  },
  {
    id: "goose",
    brandName: "Goose CLI",
    overrideEnvVar: "OAR_GOOSE_BIN",
    binaryNames: ["goose"],
    extraCandidates: (home) => [path.join(home, ".local", "bin", "goose")],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ home, envOverlay }) => {
      const xdgConfig = resolveEffectiveXdgConfigHome(home, envOverlay);
      if (
        hasNonEmptyFile(path.join(xdgConfig, "goose", "config.yaml"), 10) ||
        hasNonEmptyFile(path.join(xdgConfig, "goose", "secrets.yaml"), 10)
      ) {
        return { kind: "logged_in", source: "goose/config.yaml" };
      }
      const hitKey = hasAnyEnvKey(COMMON_PROVIDER_ENV_KEYS, envOverlay);
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      return {
        kind: "logged_out",
        source: "goose/config.yaml",
        detail: "Goose CLI installed; run `goose configure` to set up a provider.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => ["run", "--no-session", "-t", prompt],
  },
  {
    id: "cline",
    brandName: "Cline CLI",
    overrideEnvVar: "OAR_CLINE_BIN",
    binaryNames: ["cline"],
    extraCandidates: (home) => [path.join(home, ".local", "bin", "cline")],
    versionArgs: ["--version"],
    parseVersion: extractFirstVersionToken,
    checkAuth: async ({ home, envOverlay }) => {
      const hitKey = hasAnyEnvKey(
        ["CLINE_API_KEY", ...COMMON_PROVIDER_ENV_KEYS],
        envOverlay,
      );
      if (hitKey) {
        return { kind: "logged_in", source: `env:${hitKey}` };
      }
      const xdgConfig =
        getEffectiveEnvValue("XDG_CONFIG_HOME", envOverlay) ??
        path.join(home, ".config");
      for (const cfg of [
        path.join(home, ".cline", "data", "secrets.json"),
        path.join(home, ".cline", "data", "globalState.json"),
        path.join(xdgConfig, "cline", "auth.json"),
      ]) {
        if (hasNonEmptyFile(cfg, 8)) {
          return { kind: "logged_in", source: path.basename(cfg) };
        }
      }
      return {
        kind: "logged_out",
        source: "~/.cline",
        detail: "Cline CLI installed; run `cline auth` to sign in.",
      };
    },
    buildPromptArgs: (_cmd, prompt) => ["-y", prompt],
  },
];

function createCustomMainstreamCliRuntime(spec: CustomCliAdapterSpec): Runtime {
  const probeInstallation = async (options?: {
    readonly env?: Readonly<Record<string, string | null>> | undefined;
  }): Promise<InstallationSnapshot> => {
    const home = resolveEffectiveHome(options?.env);
    const binPath = findExecutableOnPath(
      spec.binaryNames,
      options?.env,
      spec.extraCandidates(home),
      spec.overrideEnvVar,
    );
    if (!binPath) {
      return { kind: "not_found" };
    }
    const childEnv = buildEffectiveChildEnv(options?.env);
    const verRes = await runBoundedCommand({
      command: binPath,
      args: spec.versionArgs,
      env: childEnv,
      timeoutMs: CLI_PROBE_TIMEOUT_MS,
    });
    if (verRes.timedOut) {
      return {
        kind: "available",
        via: "executable",
        command: binPath,
      };
    }
    const combined = `${verRes.stdout}\n${verRes.stderr}`.trim();
    if (!verRes.ok && combined.length === 0) {
      return { kind: "not_found" };
    }
    const detectedVersion = spec.parseVersion(combined);
    return {
      kind: "available",
      via: "executable",
      command: binPath,
      ...(detectedVersion ? { version: detectedVersion } : {}),
    };
  };

  const buildBoundSessionRuntime = (boundCommand: string | null): Runtime =>
    scriptedRuntime({
      id: spec.id,
      brand: { name: spec.brandName, icon: "" },
      model: `${spec.id}-cli`,
      async turn(turn) {
        const envOverlay = turn.options.env;
        const home = resolveEffectiveHome(envOverlay);
        const commandToRun =
          boundCommand ??
          findExecutableOnPath(
            spec.binaryNames,
            envOverlay,
            spec.extraCandidates(home),
            spec.overrideEnvVar,
          );
        if (!commandToRun) {
          throw new Error(
            `CLI executable for "${spec.id}" was not found on PATH.`,
          );
        }
        const childEnv = buildEffectiveChildEnv(envOverlay);
        const res = await runBoundedCommand({
          command: commandToRun,
          args: spec.buildPromptArgs(commandToRun, turn.input),
          cwd: turn.options.cwd,
          env: childEnv,
          timeoutMs: 120_000,
          maxBytes: MAX_SUBPROCESS_TURN_BYTES,
          signal: turn.signal,
          onStdoutChunk: (chunk) => {
            if (chunk.length > 0 && !turn.signal.aborted) {
              turn.say(chunk);
            }
          },
        });
        if (turn.signal.aborted) {
          return;
        }
        if (!res.ok) {
          const detail = (
            res.stderr ||
            res.stdout ||
            `exit code ${String(res.code)}`
          ).trim();
          throw new Error(`${spec.brandName} failed: ${detail.slice(0, 600)}`);
        }
        if (res.stdout.trim().length === 0 && res.stderr.trim().length > 0) {
          turn.say(res.stderr.trim());
        }
      },
    });

  const templateRuntime = buildBoundSessionRuntime(null);

  const wrapped: Runtime = {
    ...templateRuntime,
    id: spec.id,
    brand: { name: spec.brandName, icon: "" },
    verifiedPlatforms: ["darwin", "linux", "win32"],
    installation: probeInstallation,
    authStatus: async (installation, options) => {
      if (installation.via !== "executable") {
        return { kind: "unknown", detail: "not an executable installation" };
      }
      const home = resolveEffectiveHome(options?.env);
      const childEnv = buildEffectiveChildEnv(options?.env);
      return spec.checkAuth({
        command: installation.command,
        home,
        ...(options?.env ? { envOverlay: options.env } : {}),
        childEnv,
        timeoutMs: options?.timeoutMs ?? CLI_PROBE_TIMEOUT_MS,
      });
    },
    session: async (installation, sessionOptions) => {
      const perSessionRuntime = buildBoundSessionRuntime(
        installation.via === "executable" ? installation.command : null,
      );
      return perSessionRuntime.session(
        { kind: "available", via: "bundled" },
        sessionOptions,
      );
    },
  };

  return wrapped;
}

export function createExtendedMainstreamCliRuntimes(): readonly Runtime[] {
  return Object.freeze(
    CUSTOM_MAINSTREAM_CLI_SPECS.map((spec) =>
      createCustomMainstreamCliRuntime(spec),
    ),
  );
}
