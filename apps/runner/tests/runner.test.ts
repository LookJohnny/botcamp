import { describe, expect, it } from "vitest";
import { RUNNER_APP_PACKAGE } from "../src/index.js";

describe("@botcamp/runner", () => {
  it("declares a Node.js daemon application boundary", () => {
    expect(RUNNER_APP_PACKAGE.name).toBe("@botcamp/runner");
    expect(RUNNER_APP_PACKAGE.layer).toBe("app");
    expect(RUNNER_APP_PACKAGE.runtimeTarget).toBe("node");
  });
});
