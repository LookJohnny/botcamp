import { definePackageBoundary } from "@botcamp/contracts";

export const CONTENT_PACKAGE = definePackageBoundary({
  name: "@botcamp/content",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Channels, PostVersion revisions, bookmarks, permission-preserving citations, and safe publication draft rules.",
});
