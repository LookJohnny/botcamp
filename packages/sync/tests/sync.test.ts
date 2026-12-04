import { describe, expect, it } from "vitest";
import { SYNC_PACKAGE } from "../src/index.js";

describe("@botcamp/sync", () => {
  it("declares a universal sync package boundary", () => {
    expect(SYNC_PACKAGE.name).toBe("@botcamp/sync");
    expect(SYNC_PACKAGE.layer).toBe("package");
    expect(SYNC_PACKAGE.runtimeTarget).toBe("universal");
  });
});
