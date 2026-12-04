import { describe, expect, it } from "vitest";
import { WORKER_SERVICE_PACKAGE } from "../src/index.js";

describe("@botcamp/worker", () => {
  it("declares a Node.js worker service boundary", () => {
    expect(WORKER_SERVICE_PACKAGE.name).toBe("@botcamp/worker");
    expect(WORKER_SERVICE_PACKAGE.layer).toBe("service");
    expect(WORKER_SERVICE_PACKAGE.runtimeTarget).toBe("node");
  });
});
