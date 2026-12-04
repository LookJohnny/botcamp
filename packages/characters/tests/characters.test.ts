import { describe, expect, it } from "vitest";
import { CHARACTERS_PACKAGE } from "../src/index.js";

describe("@botcamp/characters", () => {
  it("declares a universal characters package boundary", () => {
    expect(CHARACTERS_PACKAGE.name).toBe("@botcamp/characters");
    expect(CHARACTERS_PACKAGE.layer).toBe("package");
    expect(CHARACTERS_PACKAGE.runtimeTarget).toBe("universal");
  });
});
