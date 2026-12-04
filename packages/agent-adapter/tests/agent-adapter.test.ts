import { describe, expect, it } from "vitest";
import { AGENT_ADAPTER_PACKAGE } from "../src/index.js";

describe("@botcamp/agent-adapter", () => {
  it("declares a Node.js agent-adapter package boundary", () => {
    expect(AGENT_ADAPTER_PACKAGE.name).toBe("@botcamp/agent-adapter");
    expect(AGENT_ADAPTER_PACKAGE.layer).toBe("package");
    expect(AGENT_ADAPTER_PACKAGE.runtimeTarget).toBe("node");
  });
});
