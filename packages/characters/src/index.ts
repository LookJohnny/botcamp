import { definePackageBoundary } from "@botcamp/contracts";

export const CHARACTERS_PACKAGE = definePackageBoundary({
  name: "@botcamp/characters",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Duty-to-class mapping, four-layer Bot identity decoupling, layered pixel paper-doll specs, and pluggable portrait generation.",
});
