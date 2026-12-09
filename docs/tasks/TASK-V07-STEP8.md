# 施工任务单 TASK-V07-STEP8：`@botcamp/oar-host` 真实 OAR `orient()` 深层解包与诚实连接态映射

- **所属阶段**：v0.7 真机实测修复闭环 — Step 8（共 3 步：Step 7 [已验收通过] → Step 8 → Step 9）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考文件**：
  - [packages/oar-host/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/oar-host/src/index.ts)
  - [packages/oar-host/src/permission-guard.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/oar-host/src/permission-guard.ts)
  - [packages/oar-host/tests/oar-host.test.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/oar-host/tests/oar-host.test.ts)
  - `packages/oar-host/node_modules/@botiverse/oar/dist/contracts/{orientation,installation,login}.d.ts`
- **关联验收项**：`AT-03`（真机安装/登录探测绝不伪造已就绪）、`AT-16`（能力诚实披露）、`AT-17`（受控宿主启动边界）

---

## 1. 真机复现的 P0 缺陷描述

在本机（macOS arm64，未安装 `codex` / `claude`，已安装 `/Users/johnnyliu/.local/bin/agy` `1.5.21`）直接调用真实 `@botiverse/oar@0.143.0` `orient()` 时：
1. **外层 `Probe<T>` 掩盖真实未安装状态**：
   - OAR `0.143.0` 的 `RuntimeOrientation.installation` 类型为 `Probe<InstallationSnapshot>`，当本机未安装 `codex` 时，OAR 返回：
     `installation: { kind: "ok", value: { kind: "not_found" } }, auth: { kind: "skipped", because: "not_installed" }`；
   - 当本机已安装 `antigravity`（`agy`）但无法从本地确认登录态时，OAR 返回：
     `installation: { kind: "ok", value: { kind: "available", via: "executable", command: "/Users/johnnyliu/.local/bin/agy", version: "1.5.21" } }, auth: { kind: "ok", value: { kind: "unknown", ... } }`；
   - 现有 `packages/oar-host/src/index.ts` 的 `projectOrientation()` 只读取了外层 `runtime.installation.kind`（恒为 `"ok"`）和 `runtime.auth.kind`，完全丢失了内层 `InstallationSnapshot`（`"available" | "not_found" | "unsupported"`）与 `AuthStatus`（`"logged_in" | "logged_out" | "unknown"`）！
2. **`ControlledOarAdapter.inspectConnection()` 硬编码假阳性**：
   - 现有 `inspectConnection()` 完全没有调用 `probeLocalEnvironment()` 或注入的探测器，而是无条件硬编码返回 `{ state: "available", runtime_installed: true, authenticated: true, model_ready: true }`，导致本机根本没装 `codex`/`claude` 时也会向向导和网关谎报“已安装且已登录可用”，直接违反 `PRD-v0.7.md` 第 4 章与 `AT-03`！

---

## 2. 必须完成的修复规格

### 2.1 深层解包 `projectOrientation()` 与扩展 `ControlledRuntimeProbeSummary`（向后兼容已有测试）

在 `packages/oar-host/src/index.ts` 中：
1. 仔细对照 `@botiverse/oar@0.143.0` 的 `Probe<InstallationSnapshot>` 与 `Probe<AuthStatus>` 精确判别联合类型：
   - **注意 OAR 0.143.0 真实联合标签**：
     - `InstallationSnapshot.kind`：`"available" | "not_found" | "unsupported"`（其中 `"available"` 含 `via: "executable", command, version?` 或 `via: "bundled"`；`"unsupported"` 含 `code` 与 `reason`）；
     - `AuthStatus.kind`：**是 `"logged_in" | "logged_out" | "unknown"`**（注意不是 `"authenticated"`！）。
2. 升级 `ControlledRuntimeProbeSummary`（保持 `installationKind: string` 和 `authKind: string` 字段存在以兼容已有测试，同时赋予真实语义并补充结构化只读字段，严禁暴露进程句柄或未脱敏凭据）：
   - `id: string`
   - `installationProbeKind: "ok" | "failed" | "timed_out" | "skipped" | "unsupported"`（外层 Probe 状态）
   - `installationKind: "available" | "not_found" | "unsupported" | "failed" | "timed_out" | "skipped"`（解包后的真实安装结论：当外层 `kind === "ok"` 时取 `value.kind`，否则取外层 `kind`）
   - `installed: boolean`（仅当外层 `kind === "ok"` 且内层 `value.kind === "available"` 时为 `true`）
   - `installationVia: "executable" | "bundled" | null`
   - `executableCommand: string | null`
   - `detectedVersion: string | null`
   - `installationReason: string | null`（经 `redactSensitiveDiagnostics` 脱敏后的 `unsupported.reason` 或 `failed.reason`）
   - `authProbeKind: "ok" | "failed" | "timed_out" | "skipped" | "unsupported"`
   - `authKind: "logged_in" | "logged_out" | "unknown" | "skipped" | "failed" | "timed_out" | "unsupported"`（当外层 `kind === "ok"` 时取 `value.kind`，否则取外层 `kind`）
   - `authenticated: boolean`（仅当 `installed === true` 且外层 `auth.kind === "ok"` 且 `auth.value.kind === "logged_in"` 时为 `true`！）
   - `authSkippedBecause: "not_installed" | "logged_out" | "depth" | null`
   - `authDetail: string | null`（经 `redactSensitiveDiagnostics` 脱敏后的 `detail` / `reason`，绝不泄露任何 token、email 明文可按需保留或仅保留 method/source，严禁包含密钥）
3. 在 `ControlledLocalOrientOptions` 中支持可选 `depth?: "local" | "account" | "models"`（默认仍为 `"local"`，保持 `probeLocalEnvironment({ runtimes: [...] })` 默认 `snapshot.depth === "local"` 且无网络副作用）。
4. 导出纯函数 `projectOrientation(orientation: Orientation): ControlledOrientationSnapshot`（便于单元测试直接喂入各类 OAR `Orientation` 边界夹具验证解包逻辑）。

---

### 2.2 升级 `ControlledOarAdapter` 支持真机探测、`antigravity` 运行时与实况门禁

1. **支持 `"codex" | "claude" | "antigravity"`**：
   - 在 `packages/oar-host/src/permission-guard.ts` 的 `ControlledOarLaunchConfig.runtimeFamily` 中支持 `"codex" | "claude" | "antigravity" | "scripted"`；
   - 在 `ControlledOarAdapter` 构造函数中支持 `runtimeFamily: "codex" | "claude" | "antigravity"`（展示名与厂商分别为：`"codex"` -> `"Codex (Local Controlled Host)"` / `"OpenAI"`，`"claude"` -> `"Claude Code (Local Controlled Host)"` / `"Anthropic"`，`"antigravity"` -> `"Antigravity (Local Controlled Host)"` / `"Google"`）。
2. **诚实的 `inspectConnection()` 真机探测（支持可选注入 `probeRuntime` 用于离线单测夹具，默认走真实 `probeLocalEnvironment`）**：
   - 在 `ControlledOarAdapter` 构造参数中增加可选：
     - `orientDepth?: "local" | "account"`（默认 `"local"`）
     - `qualificationState?: ConnectorCapabilityManifest["qualification_state"]`（默认 `"mock_only"`）
     - `probeRuntime?: () => Promise<ControlledRuntimeProbeSummary | null>`（未传时默认调用 `probeLocalEnvironment({ runtimes: [this.runtimeFamily], depth: this.orientDepth, timeoutMs: 10_000 })` 取对应 `runtimeFamily` 条目）
   - `inspectConnection()` 根据真实 `ControlledRuntimeProbeSummary` 严格诚实映射 `ConnectionInspection`（绝不硬编码 `available`！）：
     - 若未找到条目或 `!probe.installed`：
       - 当 `probe?.installationKind === "unsupported"` 时：`state: "qualification_unsupported"`, `runtime_installed: false`, `authenticated: false`, `model_ready: false`；
       - 其他未安装/探测失败情况（如 `not_found`）：`state: "disconnected"`, `runtime_installed: false`, `authenticated: false`, `model_ready: false`；
     - 若 `probe.installed === true` 但 `!probe.authenticated`（例如 `authKind` 为 `"logged_out"`、`"unknown"`、`"skipped"` 等）：
       - `state: "needs_login"`, `runtime_installed: true`, `authenticated: false`, `model_ready: false`；
     - 仅当 `probe.installed === true && probe.authenticated === true`（即 `installation` 为 `"available"` 且 `auth` 为 `"logged_in"`）时：
       - `state: "available"`, `runtime_installed: true`, `authenticated: true`, `model_ready: true`；
     - 若探测到 `probe.detectedVersion`，可在 `runtime_version` 中体现 `${OAR_UPSTREAM_BASELINE.version} (${this.runtimeFamily}/${probe.detectedVersion})`（未探测到则保持 `OAR_UPSTREAM_BASELINE.version`）。
3. **非模拟实况执行门禁（`allow_simulation: false`）**：
   - 在 `ControlledOarAdapter.openExecution(req)` 中，当 `allowSimulation === false` 时（在能力检查通过后或作为前置校验），主动执行 `const conn = await this.inspectConnection()`；若 `conn.state !== "available"`，立即抛出 `BotCampApiError(API_ERROR_CODES.CONNECTOR_NOT_VERIFIED, 409, ...)` 拒绝开启真实会话，明确指出当前连接状态（如 `disconnected` 或 `needs_login`）。
   - 同时确保现有单元测试（默认 `allow_simulation: true` 的 `scriptedRuntime` 测试、`packages/oar-host/tests/oar-host.test.ts`、`tests/acceptance-v07.test.ts` 等）100% 兼容零破坏！

---

### 2.3 编写真机 + 契约夹具双层验收测试（`tests/step8-live-oar-probe.test.ts`）

新建 `tests/step8-live-oar-probe.test.ts`：
1. **OAR `0.143.0` 全分支 `projectOrientation` 与 `inspectConnection` 确定性契约测试**：
   - 覆盖 `not_found` + `skipped(not_installed)` -> `installed: false, state: "disconnected"`；
   - 覆盖 `available(executable, version: "1.5.21")` + `auth: ok(unknown)` -> `installed: true, authenticated: false, state: "needs_login"`；
   - 覆盖 `available(executable)` + `auth: ok(logged_out)` -> `installed: true, authenticated: false, state: "needs_login"`；
   - 覆盖 `available(executable)` + `auth: ok(logged_in)` -> `installed: true, authenticated: true, state: "available"`；
   - 覆盖 `unsupported(version_unsupported)` -> `installed: false, state: "qualification_unsupported"`；
   - 覆盖 `detail` 中含 `Bearer sk-live-1234567890abcdef` 时被 `redactSensitiveDiagnostics` 100% 脱敏；
   - 覆盖 `SetupSessionMachine.reprobeCheck("runtime_location", ...)` 与 `"native_identity"` 接入真实 `ControlledOarAdapter.inspectConnection()` 时：未安装 CLI 返回 `passed: false`（向导绝不推进为 `"Agent 助手可用"`），以及 `openExecution({ allow_simulation: false })` 在非 `"available"` 状态下 100% 抛出 `409 CONNECTOR_NOT_VERIFIED`。
2. **本机真实 `@botiverse/oar@0.143.0` 探测实测断言**：
   - 直接调用真实 `probeLocalEnvironment({ runtimes: ["codex", "claude", "antigravity"], timeoutMs: 15_000 })` 与对应 `ControlledOarAdapter.inspectConnection()`：
     - 验证返回条目解包后的 `installationKind` **绝不再是笼统的外层 `"ok"`**，而是精确属于 `["available", "not_found", "unsupported", "failed", "timed_out"]`；
     - 对照本机实际二进制存在性（通过 `which` / 候选路径核验）：若本机未安装 `codex`（`/opt/homebrew/bin/codex`、`/usr/local/bin/codex`、`~/.local/bin/codex` 及 PATH 均不存在），`probeLocalEnvironment` 必须诚实返回 `installed === false`、`installationKind === "not_found"`，`ControlledOarAdapter({ runtimeFamily: "codex", ... }).inspectConnection()` 必须诚实返回 `runtime_installed === false`、`authenticated === false`、`state === "disconnected"`！
     - 若本机存在 `/Users/johnnyliu/.local/bin/agy`（且注入包含 `~/.local/bin` 的 PATH 或系统已识别），验证 `antigravity` 诚实探测到 `installed === true`、`installationVia === "executable"` 且未确认登录时 `state === "needs_login"`（绝不谎报 `authenticated: true`）。

---

## 3. 自检与交付纪律

1. 运行全量门禁直至退出码为 `0`：
   `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`
2. 零新增第三方 npm 依赖，严守 `verify:clean-room` 全部规则。
3. 完成后在 Swarm 消息板 `@coordinator` 汇报修复详情，并调用 `swarm_wait` 等待 `coordinator` 在宿主真机上独立验收并派发最后的 **Step 9**！
