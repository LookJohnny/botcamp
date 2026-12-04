import { definePackageBoundary } from "@botcamp/contracts";

export const RUNTIME_EXTENSIONS_PACKAGE = definePackageBoundary({
  name: "@botcamp/runtime-extensions",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "scaffold",
  responsibility:
    "First-party runtime extensions for qwen-office (cloud/desktop), workbuddy, and doubao-work (qualification-gated in G0-06).",
});
