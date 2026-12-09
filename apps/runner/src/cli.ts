import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ConnectionInspection } from "@botcamp/agent-adapter";
import { ControlledOarAdapter } from "@botcamp/oar-host";
import {
  LocalBotJobWorker,
  RunnerLocalControlPlane,
  RunnerPersistentLedger,
  buildSanitizedOarEnvOverlay,
  connectorIdForRuntimeFamily,
  mergeRuntimeInspectionsWithConfirmedAuth,
  promoteRuntimeInspectionAvailable,
  type RunnerControlDirective,
} from "./index.js";

const DEFAULT_RUNNER_PORT = 4318;
const DEFAULT_API_URL = "http://127.0.0.1:4020";
const DEFAULT_DEVICE_ID = "dev_local_runner_01";
const DEFAULT_DEV_DEVICE_CREDENTIAL = "bcc_dev_local_runner_v07";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 10_000;
const DEFAULT_PAIR_TIMEOUT_MS = 15_000;
const DEFAULT_JOB_POLL_INTERVAL_MS = 800;

function parsePositiveInt(rawValue: string | undefined, fallback: number): number {
  if (!rawValue) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function parseRunnerPort(
  rawValue: string | undefined,
  fallback: number = DEFAULT_RUNNER_PORT,
): number {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

export function resolveRunnerDbPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = (env["BOTCAMP_RUNNER_DB_PATH"] ?? "").trim();
  if (explicit.length > 0) {
    return explicit === ":memory:" ? ":memory:" : path.resolve(explicit);
  }
  const stateDir = (env["BOTCAMP_RUNNER_STATE_DIR"] ?? "").trim();
  if (stateDir.length > 0) {
    return path.join(path.resolve(stateDir), "runner-ledger.sqlite");
  }
  return path.join(os.homedir(), ".botcamp", "runner-ledger.sqlite");
}

export function parseAllowedSourceRoots(
  rawValue: string | undefined,
): readonly string[] {
  if (!rawValue || rawValue.trim().length === 0) {
    return Object.freeze([]);
  }
  const roots = rawValue
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => path.resolve(entry));
  return Object.freeze(roots);
}

export function formatRunnerCliUsage(): string {
  return [
    "BotCamp Local Runner CLI",
    "",
    "Usage:",
    "  node apps/runner/dist/cli.js [options]",
    "  node apps/runner/dist/cli.js pair <short_code|offer_uri> [--once]",
    "",
    "Options:",
    "  -h, --help    Show this help message and exit",
    "  --once        Exit after completing device pairing",
    "",
    "Environment variables:",
    `  BOTCAMP_API_URL                     API gateway URL (default: ${DEFAULT_API_URL})`,
    `  BOTCAMP_RUNNER_PORT                 Loopback control port, 0 for ephemeral (default: ${String(DEFAULT_RUNNER_PORT)})`,
    "  BOTCAMP_RUNNER_DB_PATH              SQLite ledger path or ':memory:' (default: ~/.botcamp/runner-ledger.sqlite)",
    "  BOTCAMP_RUNNER_STATE_DIR            Directory for default runner-ledger.sqlite",
    "  BOTCAMP_RUNNER_PAIR_FILE            Paired credential JSON path (default: ~/.botcamp-runner-device.json)",
    "  BOTCAMP_RUNNER_WORKSPACES_DIR       Isolated attempt workspaces root",
    "  BOTCAMP_RUNNER_SOURCE_DIR           Optional default source project directory",
    "  BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS Optional PATH-delimited allowlist of permitted source roots",
    "  BOTCAMP_OAR_ORIENT_DEPTH            'local' (default) or 'account'",
    `  BOTCAMP_RUNNER_HEARTBEAT_MS         Heartbeat interval in ms (default: ${String(DEFAULT_HEARTBEAT_INTERVAL_MS)})`,
    `  BOTCAMP_RUNNER_JOB_POLL_MS          Job claim poll interval in ms (default: ${String(DEFAULT_JOB_POLL_INTERVAL_MS)})`,
  ].join("\n");
}

function buildProbeEnv(): Readonly<Record<string, string | null>> {
  const localBin = path.join(os.homedir(), ".local", "bin");
  const basePath =
    process.env["PATH"] ?? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
  const segments = basePath.split(path.delimiter);
  const fullPath = segments.includes(localBin)
    ? basePath
    : `${localBin}${path.delimiter}${basePath}`;
  return buildSanitizedOarEnvOverlay({ PATH: fullPath });
}

async function probeLocalRuntimes(
  orientDepth: "local" | "account",
): Promise<readonly ConnectionInspection[]> {
  const env = buildProbeEnv();
  const preferredCwd = (process.env["BOTCAMP_RUNNER_WORKSPACES_DIR"] ?? "").trim();
  let cwd = os.tmpdir();
  if (preferredCwd.length > 0) {
    try {
      fs.mkdirSync(preferredCwd, { recursive: true });
      fs.accessSync(preferredCwd, fs.constants.W_OK);
      cwd = preferredCwd;
    } catch {
      cwd = os.tmpdir();
    }
  }
  const adapters = [
    new ControlledOarAdapter({
      runtimeFamily: "codex",
      orientDepth,
      launchConfig: { cwd, nativePermissions: "inherit", env },
    }),
    new ControlledOarAdapter({
      runtimeFamily: "claude",
      orientDepth,
      launchConfig: { cwd, claudePermissionMode: "plan", env },
    }),
    new ControlledOarAdapter({
      runtimeFamily: "antigravity",
      orientDepth,
      launchConfig: { cwd, env },
    }),
  ];

  const inspections = await Promise.all(
    adapters.map((adapter) => adapter.inspectConnection()),
  );
  return Object.freeze(inspections);
}

interface SavedRunnerPairRecord {
  readonly device_id: string;
  readonly credential_token: string;
  readonly owner_handle?: string;
  readonly api_url?: string;
  readonly paired_at?: string;
}

function resolveRunnerPairFilePath(): string {
  const custom = (process.env["BOTCAMP_RUNNER_PAIR_FILE"] ?? "").trim();
  if (custom.length > 0) {
    return path.resolve(custom);
  }
  return path.join(os.homedir(), ".botcamp-runner-device.json");
}

function loadSavedRunnerPairRecord(
  pairFilePath: string,
): SavedRunnerPairRecord | null {
  try {
    if (!fs.existsSync(pairFilePath)) {
      return null;
    }
    const raw = fs.readFileSync(pairFilePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const deviceId =
      typeof parsed["device_id"] === "string" ? parsed["device_id"].trim() : "";
    const credentialToken =
      typeof parsed["credential_token"] === "string"
        ? parsed["credential_token"].trim()
        : "";
    if (deviceId.length === 0 || credentialToken.length === 0) {
      return null;
    }
    return {
      device_id: deviceId,
      credential_token: credentialToken,
      ...(typeof parsed["owner_handle"] === "string"
        ? { owner_handle: parsed["owner_handle"] }
        : {}),
      ...(typeof parsed["api_url"] === "string"
        ? { api_url: parsed["api_url"] }
        : {}),
      ...(typeof parsed["paired_at"] === "string"
        ? { paired_at: parsed["paired_at"] }
        : {}),
    };
  } catch {
    return null;
  }
}

export async function exchangeRunnerPairShortCode(params: {
  readonly apiUrl: string;
  readonly shortCodeOrOffer: string;
  readonly pairFilePath: string;
  readonly fetchImpl?: typeof fetch;
  readonly fetchTimeoutMs?: number;
}): Promise<SavedRunnerPairRecord> {
  const trimmed = params.shortCodeOrOffer.trim();
  const isUriOrOffer = trimmed.includes("#offer=") || trimmed.startsWith("bcoffer_");
  const requestBody = isUriOrOffer
    ? { offer_token: trimmed, device_label: os.hostname() }
    : { short_code: trimmed, device_label: os.hostname() };

  const doFetch = params.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, params.fetchTimeoutMs ?? DEFAULT_PAIR_TIMEOUT_MS);
  const response = await doFetch(`${params.apiUrl}/v1/runner/pair-exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text.trim().length > 0) {
    try {
      const candidate = JSON.parse(text) as unknown;
      if (
        candidate !== null &&
        typeof candidate === "object" &&
        !Array.isArray(candidate)
      ) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {
      if (!response.ok) {
        const snippet = text.trim().replace(/\s+/g, " ").slice(0, 160);
        throw new Error(
          `Pair exchange failed with HTTP ${String(response.status)}${snippet.length > 0 ? `: ${snippet}` : ""}`,
        );
      }
      throw new Error(
        `Pair exchange returned non-JSON response (HTTP ${String(response.status)}).`,
      );
    }
  }
  if (!response.ok) {
    const errMessage =
      parsed["error"] !== null &&
      typeof parsed["error"] === "object" &&
      typeof (parsed["error"] as { message?: unknown }).message === "string"
        ? (parsed["error"] as { message: string }).message
        : `Pair exchange failed with HTTP ${String(response.status)}`;
    throw new Error(errMessage);
  }

  const deviceId =
    typeof parsed["device_id"] === "string" ? parsed["device_id"].trim() : "";
  const credentialToken =
    typeof parsed["credential_token"] === "string"
      ? parsed["credential_token"].trim()
      : "";
  const ownerHandle =
    typeof parsed["owner_handle"] === "string"
      ? parsed["owner_handle"].trim()
      : "";
  if (deviceId.length === 0 || credentialToken.length === 0) {
    throw new Error("Pair exchange response missing device_id or credential_token.");
  }

  const record: SavedRunnerPairRecord = {
    device_id: deviceId,
    credential_token: credentialToken,
    owner_handle: ownerHandle,
    api_url: params.apiUrl,
    paired_at: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(params.pairFilePath), { recursive: true });
  fs.writeFileSync(
    params.pairFilePath,
    `${JSON.stringify(record, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  try {
    fs.chmodSync(params.pairFilePath, 0o600);
  } catch {
    // Ignore chmod on filesystems that do not support POSIX mode bits
  }

  console.log(
    JSON.stringify({
      event: "botcamp_runner_paired",
      device_id: record.device_id,
      owner_handle: record.owner_handle,
      pair_file: params.pairFilePath,
      api_url: params.apiUrl,
      timestamp: record.paired_at,
    }),
  );

  return record;
}

async function main(): Promise<void> {
  const rawCliArgs = process.argv.slice(2);
  const cliArgs =
    rawCliArgs[0] === "--" ? rawCliArgs.slice(1) : rawCliArgs;
  if (cliArgs.includes("--help") || cliArgs.includes("-h")) {
    console.log(formatRunnerCliUsage());
    return;
  }

  let dbPath = resolveRunnerDbPath(process.env);
  if (dbPath !== ":memory:") {
    try {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    } catch {
      dbPath = ":memory:";
    }
  }
  const runnerPort = parseRunnerPort(
    process.env["BOTCAMP_RUNNER_PORT"],
    DEFAULT_RUNNER_PORT,
  );
  const apiUrl = (process.env["BOTCAMP_API_URL"] ?? DEFAULT_API_URL)
    .trim()
    .replace(/\/+$/, "");

  const onceFlag = cliArgs.includes("--once");
  const positionalArgs = cliArgs.filter((arg) => !arg.startsWith("-"));
  const pairFilePath = resolveRunnerPairFilePath();

  let pairedRecord: SavedRunnerPairRecord | null = null;
  if (positionalArgs[0] === "pair" && positionalArgs[1]) {
    pairedRecord = await exchangeRunnerPairShortCode({
      apiUrl,
      shortCodeOrOffer: positionalArgs[1],
      pairFilePath,
    });
    if (onceFlag) {
      return;
    }
  } else if (
    !process.env["BOTCAMP_DEVICE_CREDENTIAL"] &&
    !process.env["BOTCAMP_DEV_DEVICE_CREDENTIAL"]
  ) {
    pairedRecord = loadSavedRunnerPairRecord(pairFilePath);
  }

  const deviceId =
    pairedRecord?.device_id ||
    (process.env["BOTCAMP_DEVICE_ID"] ?? DEFAULT_DEVICE_ID).trim() ||
    DEFAULT_DEVICE_ID;
  const deviceCredential = (
    pairedRecord?.credential_token ??
    process.env["BOTCAMP_DEVICE_CREDENTIAL"] ??
    process.env["BOTCAMP_DEV_DEVICE_CREDENTIAL"] ??
    DEFAULT_DEV_DEVICE_CREDENTIAL
  ).trim();
  const orientDepth: "local" | "account" =
    process.env["BOTCAMP_OAR_ORIENT_DEPTH"] === "account" ? "account" : "local";
  const heartbeatIntervalMs = parsePositiveInt(
    process.env["BOTCAMP_RUNNER_HEARTBEAT_MS"],
    DEFAULT_HEARTBEAT_INTERVAL_MS,
  );
  const jobPollIntervalMs = parsePositiveInt(
    process.env["BOTCAMP_RUNNER_JOB_POLL_MS"],
    DEFAULT_JOB_POLL_INTERVAL_MS,
  );
  const workspacesBaseDir =
    (process.env["BOTCAMP_RUNNER_WORKSPACES_DIR"] ?? "").trim() ||
    path.join(os.tmpdir(), "botcamp-runner-workspaces");
  const defaultSourceProjectDir =
    (process.env["BOTCAMP_RUNNER_SOURCE_DIR"] ?? "").trim() || null;
  const allowedSourceRoots = parseAllowedSourceRoots(
    process.env["BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS"],
  );
  const debugPrintToken =
    process.env["BOTCAMP_RUNNER_DEBUG_PRINT_TOKEN"] === "true";

  const ledger = new RunnerPersistentLedger(dbPath);
  const controlPlane = new RunnerLocalControlPlane({
    ledger,
    deployment_url: apiUrl,
    device_id: deviceId,
    initial_cloud_online: false,
  });

  const loopback = await controlPlane.startLoopbackServer({
    host: "127.0.0.1",
    port: runnerPort,
  });

  const confirmedReadyConnectors = new Set<string>();
  let latestInspections: readonly ConnectionInspection[] =
    mergeRuntimeInspectionsWithConfirmedAuth(
      await probeLocalRuntimes(orientDepth),
      confirmedReadyConnectors,
    );

  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;
  let botJobWorkerRef: LocalBotJobWorker | null = null;

  const stopHeartbeatTimer = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const handleControlDirective = async (
    directive: RunnerControlDirective,
  ): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    if (directive === "pause") {
      controlPlane.pauseAcceptingDispatches();
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "resume") {
      controlPlane.resumeAcceptingDispatches();
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "emergency_stop") {
      botJobWorkerRef?.abortAllActiveJobs("remote_emergency_stop");
      try {
        await controlPlane.triggerEmergencyStop("remote_emergency_stop");
      } catch {
        // Non-fatal stop error
      }
      await sendHeartbeatOnce(false, false);
      return;
    }
    if (directive === "reprobe") {
      try {
        const deepInspections = await probeLocalRuntimes("account");
        if (!shuttingDown) {
          latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
            deepInspections,
            confirmedReadyConnectors,
          );
        }
      } catch {
        // Keep last inspections on transient probe error
      }
      await sendHeartbeatOnce(false, false);
    }
  };

  const sendHeartbeatOnce = async (
    reprobe: boolean,
    processDirectives = true,
  ): Promise<boolean> => {
    if (shuttingDown) {
      return false;
    }
    const status = controlPlane.getStatusSnapshot();
    if (reprobe && !status.paused_locally) {
      try {
        const freshInspections = await probeLocalRuntimes(orientDepth);
        latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
          freshInspections,
          confirmedReadyConnectors,
        );
      } catch {
        // Retain previous inspection snapshot on transient probe error
      }
    }

    const activeWorkspaceRoots = status.active_executions.map(
      (exec) => exec.workspace_dir,
    );

    try {
      const response = await fetch(`${apiUrl}/v1/runner/heartbeat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-device-credential": deviceCredential,
        },
        body: JSON.stringify({
          paused_locally: status.paused_locally,
          active_workspace_roots: activeWorkspaceRoots,
          runtime_inspections: latestInspections,
        }),
        signal: AbortSignal.timeout(DEFAULT_HEARTBEAT_TIMEOUT_MS),
      });
      if (response.ok) {
        controlPlane.markCloudOnline();
        if (processDirectives) {
          try {
            const data = (await response.json()) as {
              readonly control_directives?: readonly RunnerControlDirective[];
            };
            if (Array.isArray(data.control_directives)) {
              for (const directive of data.control_directives) {
                await handleControlDirective(directive);
              }
            }
          } catch {
            // Ignore non-JSON heartbeat body
          }
        }
        return true;
      }
      controlPlane.markCloudOffline();
      return false;
    } catch {
      controlPlane.markCloudOffline();
      return false;
    }
  };

  const initialHeartbeatOk = await sendHeartbeatOnce(false);

  const botJobWorker = new LocalBotJobWorker({
    apiUrl,
    deviceCredential,
    workspacesBaseDir,
    pollIntervalMs: jobPollIntervalMs,
    defaultSourceProjectDir,
    ...(allowedSourceRoots.length > 0 ? { allowedSourceRoots } : {}),
    env: buildProbeEnv(),
    isPaused: () => controlPlane.getStatusSnapshot().paused_locally,
    onControlDirective: (directive) => handleControlDirective(directive),
    onRuntimeTurnSucceeded: (runtimeFamily) => {
      confirmedReadyConnectors.add(connectorIdForRuntimeFamily(runtimeFamily));
      latestInspections = promoteRuntimeInspectionAvailable(
        latestInspections,
        runtimeFamily,
      );
      void sendHeartbeatOnce(false);
    },
  });
  botJobWorkerRef = botJobWorker;
  controlPlane.registerEmergencyStopHook((reason) => {
    botJobWorker.abortAllActiveJobs(reason);
  });
  botJobWorker.start();

  // Keep boot instant with `local` probe, then run one non-blocking `account`-depth
  // refresh in the background so already-logged-in native CLIs upgrade to `available`.
  if (orientDepth === "local") {
    void (async () => {
      try {
        const deepInspections = await probeLocalRuntimes("account");
        if (shuttingDown) {
          return;
        }
        latestInspections = mergeRuntimeInspectionsWithConfirmedAuth(
          deepInspections,
          confirmedReadyConnectors,
        );
        await sendHeartbeatOnce(false);
        console.log(
          JSON.stringify({
            event: "botcamp_runner_account_probe_completed",
            runtime_summary: latestInspections.map((item) => ({
              connector_id: item.connector_id,
              state: item.state,
              runtime_installed: item.runtime_installed,
              authenticated: item.authenticated,
              runtime_version: item.runtime_version,
            })),
            timestamp: new Date().toISOString(),
          }),
        );
      } catch {
        // Keep fast local snapshot if background account probe fails
      }
    })();
  }

  let heartbeatInFlight = false;
  heartbeatTimer = setInterval(() => {
    if (shuttingDown || heartbeatInFlight) {
      return;
    }
    heartbeatInFlight = true;
    const snap = controlPlane.getStatusSnapshot();
    void sendHeartbeatOnce(!snap.paused_locally)
      .catch(() => false)
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, heartbeatIntervalMs);

  console.log(
    JSON.stringify({
      event: "botcamp_runner_started",
      local_control_url: loopback.base_url,
      api_url: apiUrl,
      device_id: deviceId,
      db_path: dbPath,
      orient_depth: orientDepth,
      initial_heartbeat_ok: initialHeartbeatOk,
      heartbeat_interval_ms: heartbeatIntervalMs,
      job_poll_interval_ms: jobPollIntervalMs,
      runtime_summary: latestInspections.map((item) => ({
        connector_id: item.connector_id,
        state: item.state,
        runtime_installed: item.runtime_installed,
        authenticated: item.authenticated,
        runtime_version: item.runtime_version,
      })),
      ...(debugPrintToken
        ? { local_control_token: loopback.local_control_token }
        : { local_control_token_redacted: true }),
      timestamp: new Date().toISOString(),
    }),
  );

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    stopHeartbeatTimer();
    botJobWorker.stop();
    void (async () => {
      console.log(
        JSON.stringify({
          event: "botcamp_runner_stopping",
          signal,
          timestamp: new Date().toISOString(),
        }),
      );
      try {
        await controlPlane.triggerEmergencyStop(`signal_${signal}`);
      } catch {
        // Ignore shutdown stop errors
      }
      try {
        await loopback.close();
      } catch {
        // Ignore close errors
      }
      try {
        ledger.close();
      } catch {
        // Ignore close errors
      }
      process.exit(0);
    })();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  if (process.env["BOTCAMP_EXIT_ON_STDIN_EOF"] === "1") {
    process.stdin.resume();
    process.stdin.on("end", () => shutdown("SIGTERM"));
    process.stdin.on("close", () => shutdown("SIGTERM"));
  }
}

const invokedEntry = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : "";
if (invokedEntry === import.meta.url) {
  void main().catch((err: unknown) => {
    console.error(
      JSON.stringify({
        event: "botcamp_runner_fatal",
        message: err instanceof Error ? err.message : String(err),
        timestamp: new Date().toISOString(),
      }),
    );
    process.exit(1);
  });
}
