import { describe, expect, it } from "vitest";
import { REWARDS_PACKAGE } from "../src/index.js";

describe("@botcamp/rewards", () => {
  it("declares a universal rewards package boundary", () => {
    expect(REWARDS_PACKAGE.name).toBe("@botcamp/rewards");
    expect(REWARDS_PACKAGE.layer).toBe("package");
    expect(REWARDS_PACKAGE.runtimeTarget).toBe("universal");
  });
});
