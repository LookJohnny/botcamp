import { definePackageBoundary } from "@botcamp/contracts";

export const PRESENTATION_PACKAGE = definePackageBoundary({
  name: "@botcamp/presentation",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Monotonic projection from authoritative task/business events into pixel stage PresentationEvents (zero fabricated progress).",
});
