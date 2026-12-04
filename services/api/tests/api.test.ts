import { describe, expect, it } from "vitest";
import { API_SERVICE_PACKAGE } from "../src/index.js";

describe("@botcamp/api", () => {
  it("declares a Node.js service boundary", () => {
    expect(API_SERVICE_PACKAGE.name).toBe("@botcamp/api");
    expect(API_SERVICE_PACKAGE.layer).toBe("service");
    expect(API_SERVICE_PACKAGE.runtimeTarget).toBe("node");
  });
});
