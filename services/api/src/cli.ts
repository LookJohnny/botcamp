import type { AddressInfo } from "node:net";
import path from "node:path";
import { BotCampApiGateway, PlatformStore } from "./index.js";

const DEFAULT_PORT = 4020;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL = "bcc_dev_local_runner_v07";
const DEFAULT_LOCAL_DEV_DEVICE_ID = "dev_local_runner_01";
const DEFAULT_DEMO_PRINCIPAL_ID = "pr_alice";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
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

function parseCliOptionValue(
  argv: readonly string[],
  flag: string,
): { readonly present: boolean; readonly value: string | null } {
  const prefix = `${flag}=`;
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === flag) {
      const next = argv[i + 1];
      if (!next || next.trim().length === 0 || next.startsWith("--")) {
        return { present: true, value: null };
      }
      return { present: true, value: next.trim() };
    }
    if (arg.startsWith(prefix)) {
      const val = arg.slice(prefix.length).trim();
      return { present: true, value: val.length > 0 ? val : null };
    }
  }
  return { present: false, value: null };
}

function parsePort(rawValue: string | undefined, fallback: number): number {
  if (!rawValue) {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

const host = (process.env["HOST"] ?? DEFAULT_HOST).trim() || DEFAULT_HOST;
const port = parsePort(
  process.env["PORT"] ?? process.env["BOTCAMP_API_PORT"],
  DEFAULT_PORT,
);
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
const platformDbPath =
  (process.env["BOTCAMP_PLATFORM_DB_PATH"] ?? "").trim() ||
  path.resolve(process.cwd(), ".botcamp-data", "platform.sqlite");

const backupDirFlag = parseCliOptionValue(process.argv, "--backup-dir");
if (backupDirFlag.present) {
  if (!backupDirFlag.value) {
    console.error(
      JSON.stringify({
        ok: false,
        event: "botcamp_backup_failed",
        error: "Option --backup-dir requires a non-empty target directory path.",
      }),
    );
    process.exit(1);
  }
  let backupStore: PlatformStore | null = null;
  try {
    backupStore = new PlatformStore({
      dbPath: platformDbPath,
      autoSeed: false,
    });
    const manifest = backupStore.backupBundleToDir(backupDirFlag.value);
    console.log(
      JSON.stringify({
        ok: true,
        event: "botcamp_backup_completed",
        backup_dir: manifest.bundle_dir,
        manifest,
      }),
    );
    backupStore.close();
    process.exit(0);
  } catch (err) {
    try {
      backupStore?.close();
    } catch {
      // Ignore cleanup error
    }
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

const verifyBackupDirFlag = parseCliOptionValue(
  process.argv,
  "--verify-backup-dir",
);
if (verifyBackupDirFlag.present) {
  if (!verifyBackupDirFlag.value) {
    console.error(
      JSON.stringify({
        ok: false,
        event: "botcamp_backup_verify_failed",
        error: "Option --verify-backup-dir requires a non-empty bundle directory path.",
      }),
    );
    process.exit(1);
  }
  const verification = PlatformStore.verifyBackupBundleDir(
    verifyBackupDirFlag.value,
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
const billingWebhookSecret =
  (process.env["BOTCAMP_BILLING_WEBHOOK_SECRET"] ?? "").trim() || undefined;

const explicitDevCred = (
  process.env["BOTCAMP_DEVICE_CREDENTIAL"] ??
  process.env["BOTCAMP_DEV_DEVICE_CREDENTIAL"] ??
  ""
).trim();
const isLocalLoopback =
  host === "127.0.0.1" || host === "localhost" || host === "::1";
const bootstrapToken =
  explicitDevCred.length > 0
    ? explicitDevCred
    : isLocalLoopback && !disableDemoSeed
      ? DEFAULT_LOCAL_DEV_DEVICE_CREDENTIAL
      : "";
const bootstrapDeviceId =
  (process.env["BOTCAMP_DEVICE_ID"] ?? DEFAULT_LOCAL_DEV_DEVICE_ID).trim() ||
  DEFAULT_LOCAL_DEV_DEVICE_ID;

const gateway = new BotCampApiGateway({
  deploymentMode,
  platformDbPath,
  autoSeedPlatform: !disableDemoSeed,
  cleanWorkspaceBootstrap,
  defaultBrowserPrincipalId: disableDemoSeed
    ? null
    : DEFAULT_DEMO_PRINCIPAL_ID,
  allowDevImpersonation: !disableDemoSeed && isLocalLoopback,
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
