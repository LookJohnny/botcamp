import { definePackageBoundary } from "@botcamp/contracts";

export const API_SERVICE_PACKAGE = definePackageBoundary({
  name: "@botcamp/api",
  layer: "service",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Modular monolith business API (/v1 REST, WS/SSE gateway, resource-domain authorization).",
});
