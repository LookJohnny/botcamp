import { definePackageBoundary } from "@botcamp/contracts";

export const WORKER_SERVICE_PACKAGE = definePackageBoundary({
  name: "@botcamp/worker",
  layer: "service",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Asynchronous worker for outbox dispatch, cloud connectors, isolated document indexing, portrait jobs, and reward settlement.",
});
