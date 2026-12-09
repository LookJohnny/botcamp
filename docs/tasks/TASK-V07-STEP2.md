# 施工任务单 TASK-V07-STEP2：本地三级执行权限档位与 `managed_workspace` 受控工作区副本引擎

- **所属阶段**：v0.7 Step 2 / 共 6 步（对应 `PRD-v0.7.md` 第 5、6、9.6、14 章）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：[PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md)、[V0.7-EXECUTION-PLAN.md](file:///Users/johnnyliu/Desktop/botcamp/docs/V0.7-EXECUTION-PLAN.md)、[v07-core.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/contracts/src/v07-core.ts)
- **关联发布验收项**：`AT-06`（版本独立）、`AT-17`（禁默认 bypass 与受控配置）、`AT-30`（直接审阅成果与 Diff）、`AT-33`（本地 `managed_workspace` 无 bypass 完成真实读写且零污染原目录）

---

## 1. 任务背景与目标

解决 v0.6 遗留的核心工程悖论：**禁用危险默认全盘 bypass 后，若简单对原目录使用非交互 `dontAsk` 模式，会导致本地 Agent 在真实写文件或跑验证时第一步即报错卡死**。

本步骤需在 **不引入任何新第三方生产依赖** 的前提下，升级 `@botcamp/oar-host` 与 `@botcamp/runner`：
1. 在 `oar-host` 层将启动安全守卫与 `ExecutionPermissionProfile`（`read_only_probe` | `managed_workspace` | `interactive_native_approval`）强绑定；
2. 在 `apps/runner` 层实现基于**真实本地文件系统**的 `ManagedWorkspaceEngine`，支持为每次 `Attempt` 创建隔离目录结构（`inputs/` 只读、`workspace/` 受控可写副本、`outputs/` 显式产出），在不触碰用户原始主目录文件的前提下完成真实读写执行、生成结构化变更集与统一文本 Diff 预览，并提供带源基准哈希冲突保护的单向受控回写。

---

## 2. 必须完成的模块与接口规格

### 2.1 升级 `@botcamp/oar-host` 档位感知启动守卫（`packages/oar-host`）

在 `packages/oar-host/src/permission-guard.ts` 与 `packages/oar-host/src/index.ts` 中扩展（保持对既有单测的向后兼容）：

1. **扩展 `ControlledOarLaunchConfig`**：
   - 新增可选字段：
     - `permissionProfile?: ExecutionPermissionProfile`（来自 `@botcamp/contracts`）
     - `sourceProjectDir?: string`（用户原始主项目目录绝对路径）
     - `managedWorkspaceRoot?: string`（Runner 托管工作区根路径，如 `~/.botcamp/workspaces` 或测试临时托管根路径）
     - `nativeApprovalVerifiedLive?: boolean`（标识当前连接器的原生工具审批回路是否已达 `verified_live`）
2. **在 `assertSafeOarLaunchConfig(config)` 中补充三级档位强制校验规则**：
   - **规则 A（禁原位裸写）**：当 `permissionProfile === "managed_workspace"` 时：
     - 必须提供非空的 `managedWorkspaceRoot`；
     - 规范化路径（`path.resolve`）校验 `config.cwd` 必须严格位于 `managedWorkspaceRoot` 子路径下；
     - 若提供了 `sourceProjectDir`，校验 `config.cwd` **严禁等于或直接指向 `sourceProjectDir` 原目录**（违规抛出 `OarPermissionPolicyError`，`sourceField: "runtimePolicy"`）。
   - **规则 B（只读探测约束）**：当 `permissionProfile === "read_only_probe"` 时：
     - 若 `runtimeFamily === "claude"`，仅允许只读受控配置（如 `claudePermissionMode: "plan"` 或受控只读 `dontAsk` 且 `cwd` 指向只读挂载目录），若试图将 `sourceProjectDir` 以可写工作目录传入而未标记只读挂载，抛出 `OarPermissionPolicyError`。
   - **规则 C（原生交互审批准入）**：当 `permissionProfile === "interactive_native_approval"` 且 `config.nativeApprovalVerifiedLive !== true` 时，立即抛出 `OarPermissionPolicyError`（禁止未打通真实原生审批回路前强行启动）。
3. **新增受控副本冒烟执行入口 `runManagedWorkspaceSmoke(...)`**（位于 `packages/oar-host/src/index.ts`）：
   - 接收受控副本 `workspaceDir`、启动配置与模拟任务写文件回调（结合 OAR `scriptedRuntime` + `observe`），先通过 `assertSafeOarLaunchConfig` 校验，再在 `workspaceDir` 内真实写入/修改目标文件并返回观测摘要与终态，证明无 bypass 下受控副本读写链路畅通。

---

### 2.2 实现 `@botcamp/runner` 受控工作区副本与 Diff 回写引擎（`apps/runner`）

新建 `apps/runner/src/managed-workspace.ts` 并在 `apps/runner/src/index.ts` 中统一导出：

1. **核心数据结构**：
   - `WorkspaceSessionLayout`:
     - `attempt_id: string`
     - `permission_profile: "read_only_probe" | "managed_workspace"`
     - `source_project_dir: string | null`
     - `attempt_root_dir: string`（`<managedRoot>/<attempt_id>`）
     - `inputs_dir: string`（`<attempt_root_dir>/inputs`，物理权限设为只读 `0o555`，内含文件设为 `0o444`）
     - `workspace_dir: string`（`<attempt_root_dir>/workspace`；`read_only_probe` 下同样设为只读，禁止写入）
     - `outputs_dir: string`（`<attempt_root_dir>/outputs`）
     - `os_sandbox_enforced: false`（如实披露为受控副本隔离而非内核沙箱）
   - `WorkspaceFileChange`:
     - `relative_path: string`（统一 POSIX `/` 分隔符）
     - `change_kind: "added" | "modified" | "deleted"`
     - `base_sha256: string | null`（拷贝自源项目时的初始 SHA-256）
     - `next_sha256: string | null`（副本执行后的新 SHA-256）
     - `unified_diff: string`（针对 UTF-8 文本文件生成标准可读的 `--- a/<path>` / `+++ b/<path>` 行级差异摘要；二进制文件标记 `Binary files differ`）
   - `WorkspaceDiffReport`:
     - `attempt_id: string`
     - `changes: readonly WorkspaceFileChange[]`
     - `added_count: number`
     - `modified_count: number`
     - `deleted_count: number`
2. **核心方法要求（`ManagedWorkspaceEngine`）**：
   - `prepareAttemptWorkspace(params)`：
     - 创建隔离目录树；拷贝源项目文件至 `workspace_dir` 时自动忽略 `.git`、`node_modules`、`.pnpm-store`、`dist`；记录基准文件清单与每个文件的初始 `base_sha256` 快照；
     - 将传入的只读参考输入写入 `inputs_dir` 并将文件和 `inputs_dir` `chmod` 为只读（若 `permission_profile === "read_only_probe"`，将 `workspace_dir` 及其文件也设为只读）。
   - `computeWorkspaceDiff(attemptId)`：
     - 扫描当前 `workspace_dir` 与初始基准快照对比，准确识别新增（`added`）、修改（`modified`）、删除（`deleted`）文件，生成确定性排序（按 `relative_path` 字典序）的 `WorkspaceDiffReport`。
   - `applyApprovedChangesToSource(params: { attempt_id: string; expected_diff_sha256?: string; selected_paths?: readonly string[] })`：
     - **前置全量冲突预检（原子性保护）**：在真正修改 `source_project_dir` 任何文件前，先逐一核对所有待变更路径在 `source_project_dir` 当前磁盘上的实际 SHA-256 是否仍与准备副本时的 `base_sha256` 完全一致（对于 `added` 文件，确认源目录尚不存在同名冲突文件）；
     - 若发现任一文件在执行期间已被用户在源目录手动修改，**立即抛出 `BotCampApiError`（错误码 `APPROVAL_BINDING_MISMATCH`，HTTP `409`），且源目录不发生任何部分半成品覆盖**；
     - 预检全部通过后，再将批准的新增/修改/删除同步回 `source_project_dir`。
   - `cleanupAttemptWorkspace(attemptId)`：
     - 先恢复只读目录/文件的可写权限位（防止 macOS/Linux 下 `fs.rmSync` 因 `0o555` 只读目录报 `EACCES/EPERM`），再安全递归清理 `<attempt_root_dir>`。

---

## 3. 工程红线与洁净室约束（务必严格遵守）

1. **禁止触发洁净室硬编码阻断**：`scripts/verify-clean-room.ts` 会扫描 `apps/`、`services/`、`packages/` 下所有代码与注释。**除 `packages/oar-host/src/permission-guard.ts` 单一白名单文件外，任何其他源码、注释和单元测试文件中严禁出现那两个上游危险 bypass 标志的原文字面量**（测试中如需构造违规输入，请动态拼接字符串如 `["danger", "full", "access"].join("-")` 或引用已导出的 `FORBIDDEN_PERMISSION_BYPASS_LITERALS` 常量）。
2. **禁止耦合可选游戏化包**：核心包严禁引用 `@botcamp/characters`、`@botcamp/presentation`、`@botcamp/rewards`（受 `core-optional-isolation` 守卫监控）。
3. **TypeScript 与 ESLint 严格规范**：兼容 `exactOptionalPropertyTypes: true`、`noUncheckedIndexedAccess: true`，禁止使用 `!` 非空断言（`@typescript-eslint/no-non-null-assertion`）。
4. **Node 版本要求**：执行构建与测试时务必使用本机 Node `≥24`（例如 `/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin`）。

---

## 4. 施工方必须交付的测试（`tests/step2-managed-workspace.test.ts`）与自检命令

施工完成后，必须新增 `tests/step2-managed-workspace.test.ts` 覆盖以下 4 个真实磁盘场景（均使用 `os.tmpdir()` 临时目录并在 `afterEach` 调用 `cleanupAttemptWorkspace` 彻底清理）：
1. **`AT-33` 隔离副本真实读写与原目录零污染**：创建含初始代码文件的源项目目录 → 准备 `managed_workspace` → 通过 `oar-host` 受控会话在副本内修改已有文件并新建测试文件 → 断言源项目目录内原文件内容与 SHA-256 分毫不差，且 `computeWorkspaceDiff` 准确产出 `modified` + `added` 条目及 `--- a/...` / `+++ b/...` Diff 文本。
2. **`read_only_probe` 物理只读强阻断**：准备 `read_only_probe` 工作区 → 验证尝试向 `inputs_dir` 或只读 `workspace_dir` 写入文件会触发操作系统级只读权限错误（`EACCES` / `EPERM`），且 `cleanupAttemptWorkspace` 能正常恢复权限并清理干净不留残余目录。
3. **`AT-17` 启动守卫拦截原目录裸写与未验证原生审批**：验证 `permissionProfile: "managed_workspace"` 但 `cwd` 直接指向 `sourceProjectDir` 时被 `assertSafeOarLaunchConfig` 拦截；验证 `permissionProfile: "interactive_native_approval"` 且 `nativeApprovalVerifiedLive: false` 时被拦截。
4. **`AT-06 / AT-30` 受控回写成功路径与并发手改冲突保护**：
   - 场景 A：源目录未变时调用 `applyApprovedChangesToSource`，变更准确落入源目录；
   - 场景 B：副本执行期间模拟用户在源目录手动修改了目标文件，调用 `applyApprovedChangesToSource` 必须抛出 `409 APPROVAL_BINDING_MISMATCH`，且用户手动修改的内容完好无损（零部分覆盖）。

### 交付前必跑自检命令
```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check
```
要求：`verify:clean-room`、`typecheck`、`lint`、`build`、`test` 全部一次通过，退出码为 `0`。
