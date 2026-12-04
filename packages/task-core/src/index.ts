import { definePackageBoundary } from "@botcamp/contracts";

export const TASK_CORE_PACKAGE = definePackageBoundary({
  name: "@botcamp/task-core",
  layer: "package",
  runtimeTarget: "universal",
  contractLifecycle: "scaffold",
  responsibility:
    "Task, Attempt, and Action state transitions, three-way decision separation, dependencies, and terminal monotonicity.",
});
