import { describe, expect, it } from "vitest";
import { PROVIDER_CLIENTS_PACKAGE } from "../src/index.js";

describe("@botcamp/provider-clients", () => {
  it("declares a Node.js provider-clients package boundary", () => {
    expect(PROVIDER_CLIENTS_PACKAGE.name).toBe("@botcamp/provider-clients");
    expect(PROVIDER_CLIENTS_PACKAGE.layer).toBe("package");
    expect(PROVIDER_CLIENTS_PACKAGE.runtimeTarget).toBe("node");
  });
});
