import { describe, expect, it } from "vitest";
import { RUNTIME_EXTENSIONS_PACKAGE } from "../src/index.js";

describe("@botcamp/runtime-extensions", () => {
  it("declares a Node.js runtime-extensions package boundary", () => {
    expect(RUNTIME_EXTENSIONS_PACKAGE.name).toBe("@botcamp/runtime-extensions");
    expect(RUNTIME_EXTENSIONS_PACKAGE.layer).toBe("package");
    expect(RUNTIME_EXTENSIONS_PACKAGE.runtimeTarget).toBe("node");
  });
});
