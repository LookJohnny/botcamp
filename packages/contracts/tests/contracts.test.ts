import { describe, expect, it } from "vitest";
import { CONTRACTS_PACKAGE, definePackageBoundary } from "../src/index.js";

describe("@botcamp/contracts", () => {
  it("exposes an immutable universal package boundary descriptor", () => {
    expect(CONTRACTS_PACKAGE.name).toBe("@botcamp/contracts");
    expect(CONTRACTS_PACKAGE.layer).toBe("package");
    expect(CONTRACTS_PACKAGE.runtimeTarget).toBe("universal");
    expect(Object.isFrozen(CONTRACTS_PACKAGE)).toBe(true);
  });

  it("creates frozen boundary descriptors without mutating the input", () => {
    const input = {
      name: "@botcamp/example" as const,
      layer: "package" as const,
      runtimeTarget: "universal" as const,
      contractLifecycle: "scaffold" as const,
      responsibility: "Example boundary",
    };

    const descriptor = definePackageBoundary(input);
    expect(descriptor).toEqual(input);
    expect(descriptor).not.toBe(input);
    expect(Object.isFrozen(descriptor)).toBe(true);
  });
});
