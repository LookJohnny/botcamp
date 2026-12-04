import { describe, expect, it } from "vitest";
import { TASK_CORE_PACKAGE } from "../src/index.js";

describe("@botcamp/task-core", () => {
  it("declares a universal task-core package boundary", () => {
    expect(TASK_CORE_PACKAGE.name).toBe("@botcamp/task-core");
    expect(TASK_CORE_PACKAGE.layer).toBe("package");
    expect(TASK_CORE_PACKAGE.runtimeTarget).toBe("universal");
  });
});
