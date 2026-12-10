import type { AddressInfo } from "node:net";
import path from "node:path";
import { BotCampApiGateway, PlatformStore } from "./index.js";

const DEFAULT_PORT = 4020;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL = "bcc_dev_local_runner_v07";
const DEFAULT_LOCAL_DEV_DEVICE_ID = "dev_local_runner_01";
const DEFAULT_DEMO_PRINCIPAL_ID = "pr_alice";

interface ParsedCliArgs {
  readonly help: boolean;
  readonly backupDir: string | null;
  readonly verifyBackupDir: string | null;
}

function parseAllCliArgs(argv: readonly string[]): ParsedCliArgs {
  let help = false;
  let backupDir: string | null = null;
  let verifyBackupDir: string | null = null;
  let sawBackupDir = false;
  let sawVerifyBackupDir = false;

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      if (help) {
        throw new Error(`Duplicate option "${arg}".`);
      }
      help = true;
      continue;
    }
    if (arg === "--backup-dir" || arg.startsWith("--backup-dir=")) {
      if (sawBackupDir) {
        throw new Error("Duplicate option --backup-dir.");
      }
      sawBackupDir = true;
      if (arg === "--backup-dir") {
        const next = argv[i + 1];
        if (!next || next.trim().length === 0 || next.startsWith("-")) {
          throw new Error(
            "Option --backup-dir requires a non-empty target directory path.",
          );
        }
        backupDir = next.trim();
        i += 1;
      } else {
        const val = arg.slice("--backup-dir=".length).trim();
        if (val.length === 0) {
          throw new Error(
            "Option --backup-dir requires a non-empty target directory path.",
          );
        }
        backupDir = val;
      }
      continue;
    }
    if (arg === "--verify-backup-dir" || arg.startsWith("--verify-backup-dir=")) {
      if (sawVerifyBackupDir) {
        throw new Error("Duplicate option --verify-backup-dir.");
      }
      sawVerifyBackupDir = true;
      if (arg === "--verify-backup-dir") {
        const next = argv[i + 1];
        if (!next || next.trim().length === 0 || next.startsWith("-")) {
          throw new Error(
            "Option --verify-backup-dir requires a non-empty bundle directory path.",
          );
        }
        verifyBackupDir = next.trim();
        i += 1;
      } else {
        const val = arg.slice("--verify-backup-dir=".length).trim();
        if (val.length === 0) {
          throw new Error(
            "Option --verify-backup-dir requires a non-empty bundle directory path.",
          );
        }
        verifyBackupDir = val;
      }
      continue;
    }
    throw new Error(`Unknown CLI argument: "${arg}". Use --help for usage.`);
  }

  if (sawBackupDir && sawVerifyBackupDir) {
    throw new Error(
      "Options --backup-dir and --verify-backup-dir are mutually exclusive.",
    );
  }
  if (help && (sawBackupDir || sawVerifyBackupDir)) {
    throw new Error(
      "Option --help cannot be combined with --backup-dir or --verify-backup-dir.",
    );
  }

  return { help, backupDir, verifyBackupDir };
}

function parseStrictPort(
  rawPortEnv: string | undefined,
  rawBotcampPortEnv: string | undefined,
  fallback: number,
): number {
  const raw =
    rawPortEnv !== undefined && rawPortEnv.length > 0
      ? rawPortEnv
      : rawBotcampPortEnv !== undefined && rawBotcampPortEnv.length > 0
        ? rawBotcampPortEnv
        : undefined;
  if (raw === undefined) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid PORT value "${raw}": expected a decimal integer between 0 and 65535.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(
      `Invalid PORT value "${raw}": port must be between 0 and 65535.`,
    );
  }
  return parsed;
}

let parsedCli: ParsedCliArgs;
try {
  parsedCli = parseAllCliArgs(process.argv);
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      event: "botcamp_cli_invalid_args",
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
}

if (parsedCli.help) {
  console.log(
    [
      "BotCamp API Server",
      "",
      "Usage: node services/api/dist/cli.js [options]",
      "",
      "Options:",
      "  --help, -h                         Show this help text and exit",
      "  --backup-dir <dir>                 Create an atomic SQLite + blob backup bundle into <dir> and exit",
      "  --verify-backup-dir <dir>          Verify backup-manifest.json, SQLite integrity, and blob SHA-256 in <dir> and exit",
      "",
      "Environment variables:",
      `  HOST                               Bind address (default: ${DEFAULT_HOST})`,
      `  PORT / BOTCAMP_API_PORT            HTTP port (default: ${String(DEFAULT_PORT)})`,
      "  BOTCAMP_DEPLOYMENT_MODE            saas | private (default: saas)",
      "  BOTCAMP_PLATFORM_DB_PATH           SQLite path (default: .botcamp-data/platform.sqlite)",
      "  BOTCAMP_BACKUP_DIR                 Optional root directory for POST /v1/platform/admin/backup",
      "  BOTCAMP_BACKUP_COOLDOWN_MS         Optional cooldown ms for POST /v1/platform/admin/backup (default: 5000)",
      "  BOTCAMP_METRICS_TOKEN              Optional Bearer token gating GET /metrics",
      "  BOTCAMP_DISABLE_DEMO_SEED          true to boot unseeded with fail-closed auth",
      "  BOTCAMP_ENABLE_DEMO_SEED           true to opt into legacy demo use-case seed (default local boot uses a clean empty workspace)",
      "  BOTCAMP_BILLING_WEBHOOK_SECRET     HMAC secret for sandbox billing webhooks",
      "  BOTCAMP_ALLOW_LOOPBACK_LLM_BASE_URL  true to permit loopback cloud LLM URLs",
      "  BOTCAMP_DEVICE_CREDENTIAL          Optional explicit bootstrap Runner token",
      "  BOTCAMP_DEVICE_ID                  Optional bootstrap Runner device ID",
    ].join("\n"),
  );
  process.exit(0);
}

const platformDbPath =
  (process.env["BOTCAMP_PLATFORM_DB_PATH"] ?? "").trim() ||
  path.resolve(process.cwd(), ".botcamp-data", "platform.sqlite");

if (parsedCli.backupDir !== null) {
  try {
    const manifest = PlatformStore.backupExistingDbFileToDir(
      platformDbPath,
      parsedCli.backupDir,
    );
    console.log(
      JSON.stringify({
        ok: true,
        event: "botcamp_backup_completed",
        backup_dir: manifest.bundle_dir,
        manifest,
      }),
    );
    process.exit(0);
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        event: "botcamp_backup_failed",
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    process.exit(1);
  }
}

if (parsedCli.verifyBackupDir !== null) {
  const verification = PlatformStore.verifyBackupBundleDir(
    parsedCli.verifyBackupDir,
  );
  if (verification.ok) {
    console.log(
      JSON.stringify({
        event: "botcamp_backup_verified",
        ...verification,
      }),
    );
    process.exit(0);
  } else {
    console.error(
      JSON.stringify({
        event: "botcamp_backup_verify_failed",
        ...verification,
      }),
    );
    process.exit(1);
  }
}

const host = (process.env["HOST"] ?? DEFAULT_HOST).trim() || DEFAULT_HOST;
let port: number;
try {
  port = parseStrictPort(
    process.env["PORT"],
    process.env["BOTCAMP_API_PORT"],
    DEFAULT_PORT,
  );
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      event: "botcamp_api_config_error",
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
}
const deploymentMode: "saas" | "private" =
  process.env["BOTCAMP_DEPLOYMENT_MODE"] === "private" ? "private" : "saas";
const isProduction = process.env["NODE_ENV"] === "production";
const explicitEnableDemoSeed =
  process.env["BOTCAMP_ENABLE_DEMO_SEED"] === "true";
const explicitDisableDemoSeed =
  process.env["BOTCAMP_DISABLE_DEMO_SEED"] === "true";
const disableDemoSeed =
  explicitDisableDemoSeed || (isProduction && !explicitEnableDemoSeed);
const enableLegacyDemoSeed = !disableDemoSeed && explicitEnableDemoSeed;
const cleanWorkspaceBootstrap = !disableDemoSeed && !explicitEnableDemoSeed;
const billingWebhookSecret =
  (process.env["BOTCAMP_BILLING_WEBHOOK_SECRET"] ?? "").trim() || undefined;

const explicitDevCred = (
  process.env["BOTCAMP_DEVICE_CREDENTIAL"] ??
  process.env["BOTCAMP_DEV_DEVICE_CREDENTIAL"] ??
  ""
).trim();
const isLocalLoopback =
  host === "127.0.0.1" || host === "localhost" || host === "::1";
const isExplicitLocalWorkstation =
  process.env["BOTCAMP_LOCAL_WORKSTATION"] === "1";
const bootstrapToken =
  explicitDevCred.length > 0
    ? explicitDevCred
    : isLocalLoopback && (!disableDemoSeed || isExplicitLocalWorkstation)
      ? DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL
      : "";
const bootstrapDeviceId =
  (process.env["BOTCAMP_DEVICE_ID"] ?? DEFAULT_LOCAL_DEV_DEVICE_ID).trim() ||
  DEFAULT_LOCAL_DEV_DEVICE_ID;
const shareBootstrapDeviceOnLocalWorkstation =
  isLocalLoopback && (isExplicitLocalWorkstation || bootstrapToken.length >= 12);

const gateway = new BotCampApiGateway({
  deploymentMode,
  platformDbPath,
  autoSeedPlatform: !disableDemoSeed,
  cleanWorkspaceBootstrap,
  defaultBrowserPrincipalId: disableDemoSeed
    ? null
    : DEFAULT_DEMO_PRINCIPAL_ID,
  allowDevImpersonation: !disableDemoSeed && isLocalLoopback,
  shareBootstrapDeviceOnLocalWorkstation,
  allowUnsignedSandboxWebhooks: !disableDemoSeed && !isProduction,
  ...(billingWebhookSecret !== undefined ? { billingWebhookSecret } : {}),
  ...(bootstrapToken.length >= 12
    ? {
        devBootstrapDeviceCredential: {
          device_id: bootstrapDeviceId,
          owner_principal_id: DEFAULT_DEMO_PRINCIPAL_ID,
          raw_token: bootstrapToken,
        },
      }
    : {}),
});

if (enableLegacyDemoSeed) {
  gateway.seedInteractiveDemoState();
}

const server = gateway.createNodeHttpServer();

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(
    JSON.stringify({
      event: "botcamp_api_stopping",
      signal,
      timestamp: new Date().toISOString(),
    }),
  );
  try {
    gateway.botOrchestrator.emergencyStopAll(
      `API server shutting down (${signal})`,
    );
  } catch {
    // Ignore errors while aborting active runs during shutdown
  }
  gateway.platformEvents.close();
  const forceExitTimer = setTimeout(() => {
    try {
      server.closeAllConnections?.();
    } catch {
      // Ignore connection cleanup errors
    }
    gateway.close();
    process.exit(0);
  }, 2_000);
  forceExitTimer.unref();
  try {
    server.closeIdleConnections?.();
  } catch {
    // Ignore closeIdleConnections errors
  }
  server.close(() => {
    clearTimeout(forceExitTimer);
    gateway.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
if (process.env["BOTCAMP_EXIT_ON_STDIN_EOF"] === "1") {
  process.stdin.resume();
  process.stdin.on("end", () => shutdown("SIGTERM"));
  process.stdin.on("close", () => shutdown("SIGTERM"));
}

server.listen(port, host, () => {
  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? port;
  const boundHost = addr?.address ?? host;
  console.log(
    JSON.stringify({
      event: "botcamp_api_started",
      url: `http://${boundHost}:${String(boundPort)}`,
      deployment_mode: deploymentMode,
      platform_db_path: gateway.platformStore.dbPath,
      workspace_mode: disableDemoSeed
        ? "unseeded"
        : enableLegacyDemoSeed
          ? "demo_seed"
          : "clean_workspace",
      demo_seeded: enableLegacyDemoSeed,
      clean_workspace_bootstrapped: cleanWorkspaceBootstrap,
      dev_runner_pairing_enabled: bootstrapToken.length >= 12,
      dev_runner_device_id:
        bootstrapToken.length >= 12 ? bootstrapDeviceId : null,
      timestamp: new Date().toISOString(),
    }),
  );
});
