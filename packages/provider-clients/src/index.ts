import { definePackageBoundary } from "@botcamp/contracts";

export const PROVIDER_CLIENTS_PACKAGE = definePackageBoundary({
  name: "@botcamp/provider-clients",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Third-party and domestic vendor authentication, transport, rate limiting, SSRF protection, and receipt clients.",
});
