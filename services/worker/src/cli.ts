import fs from "node:fs";
import { StagingLifecycleGcWorker } from "./index.js";

const DEFAULT_SWEEP_INTERVAL_MS = 15_000;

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

export function formatWorkerCliUsage(): string {
  return [
    "BotCamp Background Worker CLI",
    "",
    "Usage:",
    "  node services/worker/dist/cli.js [options]",
    "",
    "Options:",
    "  -h, --help    Show this help message and exit",
    "",
    "Environment variables:",
    "  BOTCAMP_DEPLOYMENT_MODE   'saas' (default) or 'private'",
    `  BOTCAMP_WORKER_SWEEP_MS   GC sweep interval in ms (default: ${String(DEFAULT_SWEEP_INTERVAL_MS)})`,
  ].join("\n");
}

function main(): void {
  const rawCliArgs = process.argv.slice(2);
  const cliArgs = rawCliArgs[0] === "--" ? rawCliArgs.slice(1) : rawCliArgs;
  if (cliArgs.includes("--help") || cliArgs.includes("-h")) {
    console.log(formatWorkerCliUsage());
    return;
  }

  const deploymentMode: "saas" | "private" =
    process.env["BOTCAMP_DEPLOYMENT_MODE"] === "private" ? "private" : "saas";
  const sweepIntervalMs = parsePositiveInt(
    process.env["BOTCAMP_WORKER_SWEEP_MS"],
    DEFAULT_SWEEP_INTERVAL_MS,
  );

  const gcWorker = new StagingLifecycleGcWorker();
  let shuttingDown = false;
  let sweepInFlight = false;

  const runSweep = async (): Promise<void> => {
    if (shuttingDown || sweepInFlight) {
      return;
    }
    sweepInFlight = true;
    try {
      const result = await gcWorker.sweepExpiredOrRevoked();
      if (result.swept_attempt_ids.length > 0 || result.error_count > 0) {
        console.log(
          JSON.stringify({
            event: "botcamp_worker_gc_sweep",
            swept_count: result.swept_attempt_ids.length,
            remaining_count: result.remaining_count,
            error_count: result.error_count,
            timestamp: new Date().toISOString(),
          }),
        );
      }
    } finally {
      sweepInFlight = false;
    }
  };

  const timer = setInterval(() => {
    void runSweep().catch((error: unknown) => {
      console.error(
        JSON.stringify({
          event: "botcamp_worker_gc_sweep_error",
          message: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString(),
        }),
      );
    });
  }, sweepIntervalMs);

  console.log(
    JSON.stringify({
      event: "botcamp_worker_started",
      deployment_mode: deploymentMode,
      sweep_interval_ms: sweepIntervalMs,
      registered_staging_entries: gcWorker.getRegisteredCount(),
      timestamp: new Date().toISOString(),
    }),
  );

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    clearInterval(timer);
    console.log(
      JSON.stringify({
        event: "botcamp_worker_stopping",
        signal,
        timestamp: new Date().toISOString(),
      }),
    );
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  if (process.env["BOTCAMP_EXIT_ON_STDIN_EOF"] === "1") {
    process.stdin.resume();
    process.stdin.on("end", () => shutdown("SIGTERM"));
    process.stdin.on("close", () => shutdown("SIGTERM"));
  }
}

// macOS may launch through /var or /tmp while Node resolves the module under /private.
// Early Node 24 releases need the real-path fallback.
const isMain = import.meta.main ?? (
  process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === import.meta.filename
);
if (isMain) {
  main();
}
