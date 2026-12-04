import { describe, expect, it } from "vitest";
import { POLICY_PACKAGE } from "../src/index.js";

describe("@botcamp/policy", () => {
  it("declares a Node.js authorization policy package boundary", () => {
    expect(POLICY_PACKAGE.name).toBe("@botcamp/policy");
    expect(POLICY_PACKAGE.layer).toBe("package");
    expect(POLICY_PACKAGE.runtimeTarget).toBe("node");
  });
});
