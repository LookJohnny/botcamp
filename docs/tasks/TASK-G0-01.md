# 施工任务单 TASK-G0-01：Monorepo 工程脚手架、OAR 基线锁定与洁净室合规守卫

- **所属里程碑**：G0（约束验证与契约冻结 — 第 1 步 / 共 42 步）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：`docs/PRD-v0.5.md`（第 1、9、14 章）、`docs/WBS-STEP-BY-STEP.md`（Step G0-01）、`docs/UI-BENCHMARK-NOTES.md`
- **关联发布验收项**：`AT-17`（前置静态防线）、`AT-21`（锁文件一致性、Apache-2.0 归属与零 Raft 受限源码）

---

## 1. 任务目标

在 `/Users/johnnyliu/Desktop/botcamp` 从零搭建生产级全栈 TypeScript（Node.js ≥24 纯 ESM）`pnpm` Monorepo 底座，锁定并验证上游 Apache-2.0 `OAR` 包及全部依赖完整性，落地自有代码许可证与第三方 `NOTICE` 自动盘点脚本，并实现具备正反向单测覆盖的**洁净室与安全红线静态阻断守卫（Clean-Room & Safety Gate）**。

> **注意**：本步严禁提前堆砌未冻结契约的业务接口代码；所有模块必须边界清晰、类型严格、真实跑通编译与测试流水线。

---

## 2. 必须完成的交付项与技术要求

### 2.1 运行时与工具链锁定
1. 本机已装有 `nvm`（当前默认可能为 Node 22），请先确保在 Node.js `≥24`（建议锁定最新 Node 24 LTS）环境下启用 `pnpm`（`corepack enable pnpm`），并在仓库根创建 `.nvmrc` 与 `.node-version`（写入 `24`）。
2. 初始化 Git 仓库（若尚未 `git init`），配置 `.gitignore` 与 `.editorconfig`。
3. 根 `package.json` 必须包含：
   - `"private": true`
   - `"type": "module"`
   - `"license": "Apache-2.0"`
   - `"engines": { "node": ">=24.0.0", "pnpm": ">=9.0.0" }`
   - `"packageManager": "pnpm@..."`（精确版本号）
   - 统一根脚本：`build`、`typecheck`、`lint`、`test`、`verify:clean-room`、`generate:manifest`、`check`（串联 `verify:clean-room` + `typecheck` + `lint` + `build` + `test`）。
4. 根 `tsconfig.base.json` 必须开启严格模式：`strict: true`、`noUncheckedIndexedAccess: true`、`exactOptionalPropertyTypes: true`、`verbatimModuleSyntax: true`、`moduleResolution: "Bundler"` 或 `"NodeNext"`（ESM 严格兼容）。

### 2.2 Monorepo 16 个标准包骨架与架构依赖隔离
严格按照 `docs/PRD-v0.5.md` 第 9 章建立 `pnpm-workspace.yaml` 及以下包目录（统一作用域 `@botcamp/*`，全部声明 `"type": "module"` 与 `"license": "Apache-2.0"`）：

- **应用端**：
  - `apps/web`（`@botcamp/web`）：响应式 Web 前端骨架（预留后续 Tailwind CSS v4 + `oklch` 语义 Design Tokens + Base UI 集成点，**严禁直接依赖 `@botcamp/oar-host` 或 OAR 的 Node 运行时入口**）。
  - `apps/runner`（`@botcamp/runner`）：本地常驻执行服务骨架。
- **服务端**：
  - `services/api`（`@botcamp/api`）：模块化单体业务 API 骨架。
  - `services/worker`（`@botcamp/worker`）：后台异步任务、索引与云连接器 Worker 骨架。
- **共享核心包**：
  - `packages/contracts`（`@botcamp/contracts`）
  - `packages/policy`（`@botcamp/policy`）
  - `packages/task-core`（`@botcamp/task-core`）
  - `packages/agent-adapter`（`@botcamp/agent-adapter`）
  - `packages/oar-host`（`@botcamp/oar-host`）
  - `packages/provider-clients`（`@botcamp/provider-clients`）
  - `packages/runtime-extensions`（`@botcamp/runtime-extensions`）
  - `packages/content`（`@botcamp/content`）
  - `packages/sync`（`@botcamp/sync`）
  - `packages/characters`（`@botcamp/characters`）
  - `packages/presentation`（`@botcamp/presentation`）
  - `packages/rewards`（`@botcamp/rewards`）
- **工程支撑目录**：`deploy/`、`third-party/`、`tests/`、`scripts/`。

每个包必须包含最小可编译的 `src/index.ts` 与对应的基础单元测试，禁止用空脚本 `echo ok` 伪造 `build` 或 `test` 通过。

### 2.3 OAR 基线精确锁定与冒烟验证
1. 在 `packages/oar-host` 中接入上游开源 `OAR` 包（核实 npm 官方发布包名 `oar` / `@botiverse/oar` 对应 `github.com/botiverse/oar`，精确锁定版本号如 `0.143.0` 而非宽泛范围，由 `pnpm-lock.yaml` 固化完整性哈希）。
2. 在 `packages/oar-host` 编写最小真实冒烟测试（使用 Vitest）：
   - 在 Node ≥24 ESM 下成功导入并验证 OAR 公开高价值入口（`orient` 环境探测、`observe` 状态处理、`testing` 下的 `scriptedRuntime`）；
   - 验证 `@botcamp/oar-host` 对外仅暴露平台受控封装类型，不向浏览器端泄漏 Node 子进程句柄。

### 2.4 开源许可证、OAR 品牌 NOTICE 与依赖台账自动化
1. 在仓库根目录创建标准 Apache-2.0 `LICENSE` 文件与根 `NOTICE` 文件（明确包含 BotCamp 版权声明、对上游 `OAR` Apache-2.0 项目的归属说明，以及对其 `packages/oar/assets/brands/NOTICE.md` 厂商品牌限制的保留说明——明确第三方厂商品牌图标不属于我方自有开源授权资产）。
2. 编写脚本 `scripts/generate-dependency-manifest.ts`（绑定 `pnpm generate:manifest`）：
   - 真实扫描当前 `pnpm-lock.yaml` 与实际安装到 `node_modules` 中的所有运行时与开发依赖包（**必须读取每个包实际落盘的 `package.json` 及包内 `LICENSE`/`NOTICE` 文件，不能仅凭猜测填写**）；
   - 生成确定性排序的 `third-party/dependency-manifest.json`，记录包名、精确版本、许可证标识（SPDX）、完整性校验摘要与许可证文件路径。

### 2.5 洁净室与红线静态阻断器（`scripts/verify-clean-room.ts`）
实现 `pnpm verify:clean-room`，执行以下 4 项强制扫描（任一命中立即打印违规详情并以非零状态码退出）：
1. **零 Raft 受限代码阻断（`AT-21`）**：扫描全仓 `package.json`、`pnpm-lock.yaml`、源码 import/字符串及文件头，严禁出现 `raft-source`、`@raft/`、`raft-sdk`、`raft-ui`、`raft-daemon`、`@botiverse/raft` 等受限包，或 `FSL-1.1` / `Functional Source License` / `BUSL` 等竞争限制许可证文本。
2. **依赖许可证白名单门禁**：校验所有**生产运行时依赖（dependencies）**仅允许使用宽松兼容开源协议（如 `Apache-2.0`、`MIT`、`ISC`、`BSD-2-Clause`、`BSD-3-Clause`、`0BSD`、`BlueOak-1.0.0`、`CC0-1.0`）；若出现 `GPL`、`AGPL`、`LGPL`、`SSPL`、`UNLICENSED` 或未知许可证，立即报错阻断；同时核验 `third-party/dependency-manifest.json` 与当前 `pnpm-lock.yaml` 完全同步无漂移。
3. **前端与 Node 运行时隔离门禁**：静态扫描 `apps/web`，严禁直接引用 `oar`（除浏览器明确允许的纯观测类型或经 `@botcamp/contracts` 转发外）、`@botcamp/oar-host`、`child_process`、`node:fs` 等服务端/本机模块。
4. **危险默认权限硬编码阻断（`AT-17` 前置防线）**：扫描 `apps/`、`services/`、`packages/` 源码，禁止除 `packages/oar-host` 权限校验拦截器本身以外的任何业务代码写入 `danger-full-access` 或 `dangerously-skip-permissions` 字面量。

### 2.6 正反向自动化测试（`tests/clean-room.test.ts`）
必须编写自动化测试，在临时目录构造违规夹具（Fixtures）调用合规扫描核心函数，**实测证明以下 4 种违规均被 100% 捕获阻断**：
- 注入模拟 `@raft/sdk` 依赖或 FSL 许可证头；
- 注入模拟 `AGPL-3.0` 生产依赖；
- 在模拟 `apps/web` 代码中 import `@botcamp/oar-host`；
- 在模拟业务包中写入 `dangerously-skip-permissions` 配置。

---

## 3. 施工自检清单（交付验收前必须全部跑通）

施工 Agent 在宣布完成前，必须在 Node ≥24 环境下实跑并贴出以下命令的真实终端输出：
1. `node -v && pnpm -v`（确认 Node ≥24.0.0）
2. `pnpm install --frozen-lockfile`（零报错完成）
3. `pnpm generate:manifest && git status`（确认 `third-party/dependency-manifest.json` 无未提交漂移）
4. `pnpm check`（一次性串行跑通 `verify:clean-room` + `typecheck` + `lint` + `build` + `test`，退出码为 `0`）
