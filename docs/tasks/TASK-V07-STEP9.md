# 施工任务单 TASK-V07-STEP9：可运行全栈入口（API / Runner / Worker）、真实浏览器交互式 Web 应用与容器化对齐

- **所属阶段**：v0.7 真机实测修复闭环 — Step 9（收官步：Step 7 [已验收通过] → Step 8 [已验收通过] → Step 9）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考文件**：
  - [services/api/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/index.ts)
  - [apps/web/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/index.ts)
  - [apps/runner/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/index.ts)
  - [apps/runner/src/local-control-plane.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/local-control-plane.ts)
  - [services/worker/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/services/worker/src/index.ts)
  - [deploy/docker-compose.saas.yml](file:///Users/johnnyliu/Desktop/botcamp/deploy/docker-compose.saas.yml)
  - [deploy/docker-compose.private.yml](file:///Users/johnnyliu/Desktop/botcamp/deploy/docker-compose.private.yml)
  - [scripts/verify-clean-room.ts](file:///Users/johnnyliu/Desktop/botcamp/scripts/verify-clean-room.ts)
- **关联验收项**：`AT-01`, `AT-14`, `AT-15`, `AT-25`..`AT-31`, `AT-36`

---

## 1. 待解决的真机交付缺口

当前仓库全部核心领域引擎与测试均为库函数形态（仅输出 `dist/index.js`），存在 4 处真机运行缺口：
1. `services/api`、`apps/runner`、`services/worker` 缺少可直接通过 `pnpm start:api` / `pnpm start:runner` / `pnpm start:worker` 启动的 CLI 守护进程入口；
2. `apps/web` 仅有状态投影纯函数（`apps/web/src/index.ts`），缺少可在真实浏览器打开并点击交互的前端页面（HTML/CSS/JS）；
3. `BotCampApiGateway` 仅有基础 `/healthz`、`/v1/tasks`、`/v1/search`、`/v1/directory`、`/v1/runner/heartbeat`、`/v1/data-plane/*`，缺少支撑前端完整闭环的会话消息、频道帖子/收藏、设置向导状态与重测、AgentProfile 列表、任务卡与 Diff 审批/验收及静态资源托管路由；
4. `deploy/docker-compose.{saas,private}.yml` 声明了 `build: context: ..`，但仓库根目录缺少 `Dockerfile`，且 compose 文件仍残留 v0.5 已废弃的 `BOTCAMP_EXTERNAL_PORTRAIT_PROVIDER_ENABLED` 环境变量。

---

## 2. 架构红线（施工前必读，违反将触发 `verify:clean-room` 阻断！）

1. **严禁修改任何 `package.json` 的依赖项（`dependencies` / `devDependencies` / `optionalDependencies` / `peerDependencies`）！**
   - `services/api/package.json` 已拥有 `@botcamp/agent-adapter`、`@botcamp/content`、`@botcamp/contracts`、`@botcamp/policy`、`@botcamp/sync`、`@botcamp/task-core`；
   - `apps/runner/package.json` 已拥有 `@botcamp/agent-adapter`、`@botcamp/contracts`、`@botcamp/oar-host`；
   - `apps/web/package.json` 已拥有 `@botcamp/contracts`。
   - 仅允许在 `package.json` 中新增 `"scripts"` 命令（不改变 `pnpm-lock.yaml` 与 `third-party/dependency-manifest.json`）。
2. **严守 `web-runtime-isolation` 与 `core-optional-isolation`**：
   - `apps/web` 下的任何 `.ts` / `.js` / `.html` / `.css` 文件**绝对禁止**出现任何 `node:*`、Node 内置模块名、`@botcamp/oar-host`、`@botiverse/oar` 或 `packages-optional/*`（`@botcamp/characters`、`@botcamp/presentation`、`@botcamp/rewards`）引用！
   - `services/api` 也**不要**引入 `@botcamp/oar-host`；真机 OAR 运行时探测由本机 `apps/runner` 执行并通过 `POST /v1/runner/heartbeat` 上报给 `services/api`（完美契合云端网关 + 本地 Runner 架构边界）！
3. **100% 向后兼容已有 26 个测试文件**：已有 `BotCampApiGateway` 路由行为、双层凭证隔离门禁（`x-device-credential` 仅能访问 `/v1/runner/heartbeat`，`TaskScopedGrantToken` 仅能访问 `/v1/data-plane/*`）必须毫发无损。

---

## 3. 详细交付规格

### 3.1 升级 `BotCampApiGateway`（`services/api/src/index.ts`）与 CLI 入口（`services/api/src/cli.ts`）

1. **修复 HTTP Server 健壮性与静态 Web 托管**：
   - 在 `createNodeHttpServer()` 中安全解析 JSON 请求体（若非空请求体 JSON 格式非法，返回 `400 VALIDATION_FAILED` 标准信封，绝不让未捕获 `SyntaxError` 崩掉进程！）；
   - 支持托管 `apps/web/public/` 下的静态资源（`GET /` 或 `/index.html` 返回 `text/html; charset=utf-8`，`GET /styles.css` 返回 `text/css; charset=utf-8`，`GET /app.js` 返回 `application/javascript; charset=utf-8`，附带 `X-Content-Type-Options: nosniff`，严防 `..` 路径穿越）。
2. **增强 `POST /v1/runner/heartbeat` 载荷接收与状态快照存储**：
   - 保持严格的 `x-device-credential` 鉴权不变；当请求体携带可选 `{ paused_locally?: boolean, active_workspace_roots?: string[], runtime_inspections?: ConnectionInspection[] }` 时，将其安全存入网关内存中的最新 Runner 状态表（按 `device_id` / `owner_principal_id` 索引），供前端“我 / 设置向导”面板展示真实的本机 Runner 在线状态与真实 OAR CLI 探测结果（若尚无 Runner 心跳，则诚实返回 `runner_online: false` 及默认 `device_offline` 提示）。
   - 提供一个仅在本机开发启用（当构造参数或环境变量配置了固定 `devBootstrapDeviceCredential` 时初始化注册）的配对方式，使 `pnpm start:api` 与 `pnpm start:runner` 开箱即可使用同一开发设备凭证（或通过环境变量 `BOTCAMP_DEVICE_CREDENTIAL` 共享）完成真实心跳握手！
3. **补齐支撑前端交互的 `/v1` 协作业务路由（均遵循 `x-principal-id` 鉴权；为方便真实浏览器直接访问同源 UI，仅当构造参数显式开启 `defaultBrowserPrincipalId: "pr_alice"` 且请求未带任何 `x-device-credential` / `Bearer` token 时，允许缺省回退到该演示主体；**默认 `new BotCampApiGateway()` 单元测试不开启缺省回退，确保缺失 `x-principal-id` 仍严格返回 `401`**！）**：
   - `GET /v1/conversations`：返回经 `ConversationListProjector` 计算后的 `{ needs_decision_banner, total_pending_decisions, ordered_conversations }`（严格按 `last_human_or_delivery_at DESC` 排序，顶部独立返回待人类决策横幅）；
   - `GET /v1/conversations/:id/messages`：校验域读权限后返回该会话消息列表及关联的简洁任务卡列表（`task_cards`）；
   - `POST /v1/conversations/:id/messages`（需 `Idempotency-Key`）：向会话追加人类消息（写入 `ConversationSyncEngine` + `TwoStageSearchEngine` 索引，更新会话人类活跃时间）；
   - `GET /v1/tasks`：返回当前主体可见的简洁任务卡列表（含 `permission_profile`、`status_label_zh`、`coalesced_event_count`、`unified_diff` 预览等，无虚假百分比进度条、无奖励弹窗）；
   - `POST /v1/tasks/:id/approve`（需 `Idempotency-Key`）：批准处于 `waiting_approval` 的任务变更（状态流转为 `delivered`，同步清除对应会话的 `pending_decision_count` 横幅项）；
   - `POST /v1/tasks/:id/accept`（需 `Idempotency-Key`）：确认验收处于 `delivered` 的任务成果（状态流转为 `accepted`）；
   - `GET /v1/channels` & `GET /v1/channels/:id/posts`：返回可见频道列表与频道帖子列表；
   - `GET /v1/bookmarks` & `POST /v1/bookmarks`（`POST` 需 `Idempotency-Key`）：读取与新增版本锁定的帖子收藏（调用 `ContentPlatformEngine`）；
   - `GET /v1/setup`、`POST /v1/setup/prompt`、`POST /v1/setup/reprobe`：
     - `GET /v1/setup` 返回 `SetupSessionSnapshot` + 最新 Runner 连接状态 + `runtime_inspections`（来自真实 Runner 心跳上报的 `codex` / `claude` / `antigravity` 探测快照！）；
     - `POST /v1/setup/prompt` 调用 `SetupSessionMachine.handleUserPromptInWizard(prompt)`，诚实返回 `{ is_ai_generated: false, badge: "设置向导", deterministic_guidance }`（拦截密钥粘贴并明确告知未调用大模型）；
     - `POST /v1/setup/reprobe` 根据当前真实 Runner 在线状态与 `runtime_inspections` 实事求是执行 `reprobeCheck`（绝不在无可用已登录 CLI 时伪造通过！）；
   - `GET /v1/agents` & `POST /v1/agents`（`POST` 需 `Idempotency-Key`）：列表展示与轻量创建 `AgentProfile`（默认静态内置头像 `builtin:bot-default-01`、一句话职责 `duty_summary`、`duty_version`、`default_permission_profile: "managed_workspace"`，零职业/等级/孵化仪式负担）。
4. **内置开箱演示种子 `seedInteractiveDemoState()` + 可启动入口 `services/api/src/cli.ts`**：
   - `seedInteractiveDemoState()` 为演示主体 `pr_alice` 初始化：
     1) 3 个会话：`"代码修复协作群"`（含 1 张处于 `waiting_approval` 的 `managed_workspace` 任务卡，带真实可读的 `multiply(a, b)` Unified Diff 预览，自动出现在顶部 **"需要你决定 (1)"** 横幅中）、`"产品研发日常群"`（多条人类讨论消息）、`"跨组织架构对齐群"`；
     2) 2 个公开频道（`"工程架构周刊"`、`"Agent 安全实践"`）与多篇可读技术长帖（支持一键收藏与中文全文检索）；
     3) 1 个轻量 `AgentProfile`（`"本地代码助手"`，`builtin:bot-default-01`，`duty_version: 1`，`managed_workspace`）及诚实的 `SetupSessionMachine` 初始状态。
   - `services/api/src/cli.ts`：读取 `PORT` / `BOTCAMP_API_PORT`（默认 `4020`）、`HOST`（默认 `127.0.0.1`）、`BOTCAMP_DEPLOYMENT_MODE`（`saas` | `private`），若 `BOTCAMP_DISABLE_DEMO_SEED !== "true"` 则加载演示种子并注册开发设备凭证（环境变量 `BOTCAMP_DEV_DEVICE_CREDENTIAL`，默认提供一个清晰的仅本机开发用 `bcc_dev_local_runner_v07` 当 `HOST === "127.0.0.1"` 或显式配置时），监听端口并输出单行结构化启动日志，支持 `SIGINT` / `SIGTERM` 优雅退出。

---

### 3.2 补齐 `apps/runner/src/cli.ts` 与 `services/worker/src/cli.ts`

1. **`apps/runner/src/cli.ts`**：
   - 启动 `RunnerPersistentLedger`（默认内存或 `BOTCAMP_RUNNER_DB_PATH`）与 `RunnerLocalControlPlane`（监听 `127.0.0.1`，端口取 `BOTCAMP_RUNNER_PORT` 默认 `4318`）；
   - 调用 `@botcamp/oar-host` 的 `ControlledOarAdapter` 对本机 `["codex", "claude", "antigravity"]` 执行真实 `inspectConnection()`（支持 `BOTCAMP_OAR_ORIENT_DEPTH` 默认 `"local"` 或 `"account"`）；
   - 向 `BOTCAMP_API_URL`（默认 `http://127.0.0.1:4020`）的 `POST /v1/runner/heartbeat` 发送真实心跳（携带 `x-device-credential` 及 `runtime_inspections`、`paused_locally`、`active_workspace_roots`），并开启可配置的定时心跳（默认 `10_000ms`；当本地执行 `pause` 时自动暂停轮询计时器！）；
   - 输出脱敏后的单行结构化启动 JSON（不打印明文 `localControlToken` 除非显式排障开关开启），处理 `SIGINT` / `SIGTERM` 停止本地 HTTP 控制服务、清理计时器与子进程组后退出。
2. **`services/worker/src/cli.ts`**：
   - 启动 `StagingLifecycleGcWorker` 定时清扫循环与健康日志，支持 `SIGINT` / `SIGTERM` 优雅停止。
3. **根 `package.json` `scripts` 补充**（严禁改动依赖！）：
   - `"start:api": "node services/api/dist/cli.js"`
   - `"start:runner": "node apps/runner/dist/cli.js"`
   - `"start:worker": "node services/worker/dist/cli.js"`

---

### 3.3 打造真实可交互、无障碍合规的 `apps/web/public/` 前端应用

在 `apps/web/public/` 下创建 `index.html`、`styles.css`、`app.js`（纯原生现代 ES Module + 高对比度语义化 CSS，零外部 CDN 外链以 100% 满足离线内网私有化 `AT-15` 与 `AT-31`！）：
1. **视觉与响应式布局（严格对齐 `PRD-v0.7.md` 第 3、8、14 章）**：
   - 采用 BotCamp 高对比度暗色/暖色设计语言（深夜蓝 `#0F172A` 基底、浮层 `#1E293B`、羊皮纸白 `#F8FAFC` 主文字、篝火琥珀 `#F59E0B` 强调色、森林绿 `#10B981` 就绪态，所有正文字号对比度 `>= 4.5:1`，遵守 `@media (prefers-reduced-motion: reduce)`）；
   - **桌面端双栏布局**（左侧导航 + 会话/频道列表栏，右侧主内容工作区，**绝不常驻第三栏**）+ **移动端底部三主入口导航栏**（`聊天`、`发现`、`我`），顶部集成全文检索框（实时调用 `GET /v1/search` 展示跨消息/帖子/Agent 命中结果）。
2. **三大主视图真实端到端交互（附清晰的 `data-testid` 属性便于自动化验收）**：
   - **`聊天` 视图（`data-testid="nav-chat"`）**：
     - 顶部独立固定 **"需要你决定"** 横幅（`data-testid="needs-decision-banner"`），点击可直接跳转到待审批会话；
     - 左侧会话列表（支持切换会话，独立保留各会话输入框草稿不串台！）；
     - 右侧消息流 + 底部发送框（`data-testid="chat-input"` + `data-testid="chat-send-btn"`，真实调用 `POST /v1/conversations/:id/messages` 发送并即时刷新消息列表）；
     - 内嵌简洁版 **v0.7 任务卡**（`data-testid="concise-task-card"`）：清晰展示 `managed_workspace` 档位标签、合并事件计数、可读的 Unified Diff 代码块（`data-testid="task-diff-preview"`），以及 **"批准变更"**（`data-testid="task-approve-btn"`）和 **"确认验收"**（`data-testid="task-accept-btn"`）按钮，点击后真实流转状态并更新横幅计数！
   - **`发现` 视图（`data-testid="nav-discover"`）**：
     - 展示公开频道列表与帖子正文，每篇帖子提供 **"收藏引用"** 按钮（`data-testid="bookmark-post-btn"`），点击后真实调用 `POST /v1/bookmarks` 并在“我的收藏”区域即时展示版本锁定收藏记录。
   - **`我`（设置向导与 Agent 助手管理）视图（`data-testid="nav-me"`）**：
     - 顶部醒目展示诚实的 **"设置向导"** 状态徽章（`data-testid="wizard-badge"`）；
     - 展示本机 **Runner 在线状态** 与 **真实本机 CLI 运行时探测表**（`data-testid="runtime-inspection-list"`，清晰显示 `codex`、`claude`、`antigravity` 的真实 `state`、`runtime_installed`、`authenticated`、`runtime_version` 与权限边界说明！）；
     - 提供 **"重新检测本机环境"** 按钮（`data-testid="wizard-reprobe-btn"`）与向导提问框（验证输入文字或模拟 `sk-...` 时返回确定性向导引导而非伪造大模型回复）；
     - 展示轻量 `AgentProfile` 列表与极简新增表单（名称 + 一句话职责 + 权限档位选择，静态内置头像，零游戏化字段）。

---

### 3.4 补齐根 `Dockerfile` 并对齐 `deploy/docker-compose.{saas,private}.yml`

1. 在仓库根目录创建多阶段 `Dockerfile`（基于 `node:24-alpine`）：
   - `builder` 阶段：`corepack enable` -> 复制 workspace `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml` -> `pnpm install --frozen-lockfile` -> 复制源码执行 `pnpm build`；
   - 运行阶段：暴露 `4020` 端口，`ENV HOST=0.0.0.0 PORT=4020`，默认 `CMD ["node", "services/api/dist/cli.js"]`（同时保留 `apps/web/public` 静态文件与 `services/worker/dist/cli.js` 供 `worker` 服务覆盖 `command` 启动）。
2. 更新 `deploy/docker-compose.saas.yml` 与 `deploy/docker-compose.private.yml`：
   - 升级注释为 `BotCamp v0.7`，数据库镜像对齐 `postgres:17-alpine`；
   - **彻底删除废弃的 `BOTCAMP_EXTERNAL_PORTRAIT_PROVIDER_ENABLED` 环境变量**；
   - 为 `api` 与 `worker` 显式声明 `command: ["node", "services/api/dist/cli.js"]` 与 `command: ["node", "services/worker/dist/cli.js"]`。

---

### 3.5 编写自动化验收测试（`tests/step9-runnable-stack.test.ts`）

新建 `tests/step9-runnable-stack.test.ts`（兼容标准沙箱与真机运行）：
1. 验证 `Dockerfile` 存在且包含多阶段 `node:24-alpine` 构建与 `services/api/dist/cli.js` 启动入口，且 `deploy/docker-compose.{saas,private}.yml` 不再包含 `BOTCAMP_EXTERNAL_PORTRAIT_PROVIDER_ENABLED` 且正确配置 `api` / `worker` 启动命令；
2. 验证 `services/api/dist/cli.js`、`apps/runner/dist/cli.js`、`services/worker/dist/cli.js` 均已由 `tsc` 编译产物生成，且 `apps/web/public/{index.html,styles.css,app.js}` 存在且零外部 HTTP/CDN 资源外链（100% 离线可用，`AT-15`）；
3. 通过 `BotCampApiGateway`（开启演示种子）端到端测试全部新增交互路由：
   - 静态资源 `GET /`、`GET /styles.css`、`GET /app.js` 返回 `200` 与正确 MIME 类型，恶意 `/../../package.json` 返回 `404`；
   - 非法 JSON 请求体返回 `400` 标准错误信封（进程零崩溃）；
   - Runner 凭 `x-device-credential` 发送含 `runtime_inspections` 的 `POST /v1/runner/heartbeat` 后，`GET /v1/setup` 即时反映真实的 `runner_online: true` 与 `runtime_inspections`；
   - 会话列表 `GET /v1/conversations` 顶部返回 `needs_decision_banner`（`total_pending_decisions === 1`）-> 发送消息 `POST /v1/conversations/:id/messages` -> 检索 `GET /v1/search` 命中新消息 -> 审批任务 `POST /v1/tasks/:id/approve` 后 `total_pending_decisions` 降为 `0` -> 验收任务 `POST /v1/tasks/:id/accept` 流转为 `accepted` -> 收藏频道帖子 `POST /v1/bookmarks` -> 向导防套取密钥拦截 `POST /v1/setup/prompt`。

---

## 4. 自检与交付纪律

1. 运行全量门禁直至退出码为 `0`（特别确认 `verify:clean-room` 对新增 `apps/web/public/*` 扫描零违规！）：
   `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`
2. 完成后在 Swarm 消息板 `@coordinator` 汇报交付详情并调用 `swarm_wait`；随后 `coordinator` 将在宿主真机上**同时拉起 `pnpm start:api` 与 `pnpm start:runner` 真实双守护进程，并驱动内置真实浏览器打开 `http://127.0.0.1:4020` 逐页点击完成最终全栈真机验收**！
