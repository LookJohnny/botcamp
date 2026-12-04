import { definePackageBoundary } from "@botcamp/contracts";

export interface SemanticDesignTokenAnchor {
  readonly colorSpace: "oklch";
  readonly stylingEngine: "tailwind-v4";
  readonly headlessPrimitives: "base-ui";
  readonly referenceHexPalette: Readonly<{
    campNight: "#17243A";
    campfireAmber: "#F4A261";
    forestGreen: "#4F8062";
    arcaneViolet: "#8E79D6";
    parchmentLight: "#F4E9CE";
  }>;
  readonly semanticSlots: readonly [
    "surface-base",
    "surface-raised",
    "fill-subtle",
    "border-hairline",
    "foreground",
    "foreground-muted",
  ];
}

export const WEB_APP_PACKAGE = definePackageBoundary({
  name: "@botcamp/web",
  layer: "app",
  runtimeTarget: "browser",
  contractLifecycle: "scaffold",
  responsibility:
    "Responsive web client (two-column desktop, three-tab mobile, isolated pixel stage; zero Node or oar-host imports).",
});

export const WEB_DESIGN_SYSTEM_ANCHOR: Readonly<SemanticDesignTokenAnchor> =
  Object.freeze({
    colorSpace: "oklch",
    stylingEngine: "tailwind-v4",
    headlessPrimitives: "base-ui",
    referenceHexPalette: Object.freeze({
      campNight: "#17243A",
      campfireAmber: "#F4A261",
      forestGreen: "#4F8062",
      arcaneViolet: "#8E79D6",
      parchmentLight: "#F4E9CE",
    }),
    semanticSlots: Object.freeze([
      "surface-base",
      "surface-raised",
      "fill-subtle",
      "border-hairline",
      "foreground",
      "foreground-muted",
    ] as const),
  });
