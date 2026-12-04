import { definePackageBoundary } from "@botcamp/contracts";

export const REWARDS_PACKAGE = definePackageBoundary({
  name: "@botcamp/rewards",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Server-authoritative RewardPolicy and idempotent RewardLedger accounting with reversal/correction entries.",
});
