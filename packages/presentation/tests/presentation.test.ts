import { describe, expect, it } from "vitest";
import { PRESENTATION_PACKAGE } from "../src/index.js";

describe("@botcamp/presentation", () => {
  it("declares a universal presentation package boundary", () => {
    expect(PRESENTATION_PACKAGE.name).toBe("@botcamp/presentation");
    expect(PRESENTATION_PACKAGE.layer).toBe("package");
    expect(PRESENTATION_PACKAGE.runtimeTarget).toBe("universal");
  });
});
