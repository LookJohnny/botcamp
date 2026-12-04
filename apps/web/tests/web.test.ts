import { describe, expect, it } from "vitest";
import { WEB_APP_PACKAGE, WEB_DESIGN_SYSTEM_ANCHOR } from "../src/index.js";

describe("@botcamp/web", () => {
  it("declares a browser-only application boundary", () => {
    expect(WEB_APP_PACKAGE.name).toBe("@botcamp/web");
    expect(WEB_APP_PACKAGE.layer).toBe("app");
    expect(WEB_APP_PACKAGE.runtimeTarget).toBe("browser");
  });

  it("reserves Tailwind v4, oklch semantic tokens, and Base UI anchors", () => {
    expect(WEB_DESIGN_SYSTEM_ANCHOR.colorSpace).toBe("oklch");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.stylingEngine).toBe("tailwind-v4");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.headlessPrimitives).toBe("base-ui");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.referenceHexPalette.campNight).toBe("#17243A");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.semanticSlots).toContain("surface-base");
  });
});
