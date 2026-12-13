/** Forked by pg-schema-region.test.ts. Use a second process, connection and
 * real application transaction manager. Only scheduling is driven by IPC. */
import type * as Platform from "../services/api/src/platform-store.js";
import type * as Regional from "../services/api/src/a2a/region.js";
import type { RelayConfig } from "../services/api/src/a2a/region-relay.js";

const built = new URL("../services/api/dist/", import.meta.url);
const { PlatformStore } = await import(new URL("platform-store.js", built).href) as typeof Platform;
const { RegionService } = await import(new URL("a2a/region.js", built).href) as typeof Regional;
let store: Platform.PlatformStore;
let service: Regional.RegionService;
interface Message {
  kind: "open" | "request" | "pump" | "claim" | "close";
  schema: string;
  config: RelayConfig;
  owner: string;
  action: object;
  device: string;
  at?: number;
}
async function handle(m: Message) {
  const { at } = m;
  if (at) await new Promise(resolve => setTimeout(resolve, Math.max(0, at - Date.now())));
  if (m.kind === "open") {
    const url = process.env.BOTCAMP_TEST_POSTGRES_URL;
    if (!url) throw new Error("An isolated PostgreSQL instance is required");
    store = new PlatformStore({
      deploymentMode: "saas", autoSeed: false, cleanWorkspaceBootstrap: true, regionConfig: m.config,
      postgres: { url, schema: m.schema, createSchema: false },
    });
    service = new RegionService(store, m.config);
    return process.pid;
  }
  if (m.kind === "request") return service.request(m.owner, m.action);
  if (m.kind === "pump") return service.pump();
  if (m.kind === "claim") {
    const job = store.claimNextRunnerBotJob(m.device, m.owner, false, true).job;
    return job ? { job_id: job.job_id, lease_epoch: job.lease_epoch } : null;
  }
  service.close();
  store.close();
  return true;
}
process.on("message", (m: Message) => {
  void handle(m).then(value => process.send?.({ ok: true, value }), error =>
    process.send?.({ ok: false, message: error instanceof Error ? error.message : "Regional action failed" }));
});
