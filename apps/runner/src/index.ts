import { definePackageBoundary } from "@botcamp/contracts";

export const RUNNER_APP_PACKAGE = definePackageBoundary({
  name: "@botcamp/runner",
  layer: "app",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Self-hosted local execution daemon (device pairing, SQLite durable queue, leases, and host permission enforcement).",
});
