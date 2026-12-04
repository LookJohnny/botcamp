import { describe, expect, it } from "vitest";
import { CONTENT_PACKAGE } from "../src/index.js";

describe("@botcamp/content", () => {
  it("declares a universal content package boundary", () => {
    expect(CONTENT_PACKAGE.name).toBe("@botcamp/content");
    expect(CONTENT_PACKAGE.layer).toBe("package");
    expect(CONTENT_PACKAGE.runtimeTarget).toBe("universal");
  });
});
