import { definePackageBoundary } from "@botcamp/contracts";

export const AGENT_ADAPTER_PACKAGE = definePackageBoundary({
  name: "@botcamp/agent-adapter",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "Platform AgentAdapter contract and four-level capability evidence model (frozen in G0-05).",
});
