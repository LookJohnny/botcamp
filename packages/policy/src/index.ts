import { definePackageBoundary } from "@botcamp/contracts";

export const POLICY_PACKAGE = definePackageBoundary({
  name: "@botcamp/policy",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Server-side Principal, ResourceDomain, Organization, Grant authorization, and delegation/budget policy evaluation.",
});
