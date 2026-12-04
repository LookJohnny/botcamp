import { definePackageBoundary } from "@botcamp/contracts";

export const SYNC_PACKAGE = definePackageBoundary({
  name: "@botcamp/sync",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Monotonic conversation cursors, offline incremental replay, idempotent deduplication, and revocation cache purging.",
});
