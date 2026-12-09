# BC00：BotCamp 现状与证据盘点（Current State Audit）

- **盘点日期**：2026-12-06（Asia/Shanghai，UTC 核验时间戳 `2026-12-05T20:21:36Z`）
- **目标仓库**：`/Users/johnnyliu/Desktop/botcamp`（Git HEAD `0d2bbd1`，根许可证 `Apache-2.0`）
- **核验方法**：仅依据实际源码、SQL 迁移文件、包清单、容器编排文件、第三方依赖清单及本机 CLI / 测试实测结果，未读取任何历史方案文档推断功能。
- **运行环境快照**：macOS（Darwin），Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，PostgreSQL CLI `17.11 (Homebrew)`，Docker Daemon 当前不可用（`docker-daemon-unavailable`）。

---

## 1. BC00 改进卡（依据指南 §4.1）

1. **问题证据**：改进任务清单初始快照将仓库、账号、环境均标为 `not_provided`（`2026-12-06`）。进入工程迭代前，必须区分仓库内已通过本地自动测试（`E1`）、已通过本机真实工具探针（`E2`）与仅有接口契约或尚未实现（`E0` / `planned`）的部分。
2. **用户结果**：让后续执行 Agent 与产品负责人在同一份经核实的事实基线上推进工作，不把模拟测试当作真实厂商接入，也不重复重写已有可用模块。
3. **最小改动**：新增 `docs/botcamp/BC00/` 三份盘点交付物，不修改现有运行时代码，不重启后台守护进程，不触碰 `.botcamp-data/platform.sqlite` 现存数据。
4. **验收证据**：本机执行 `pnpm verify:clean-room`、核心 Vitest 套件与 `@botcamp/oar-host` 实时环境探针，逐项核对源码路径与可复现命令。
5. **风险与恢复**：纯文档新增，零运行时副作用、零外部网络请求、零费用影响；如需回退，直接删除 `docs/botcamp/BC00/` 即可恢复。
6. **范围限制**：受限于缺少外部云模型生产密钥、Codex/Claude 已登录账号、国产办公 Agent 官方凭证、Docker 守护进程、获同意的真实受试者及真实支付商户，本次盘点不产生 `E3`（真实用户观察）或 `E4`（真实经营账单）证据。

---

## 2. 仓库入口、构建验证命令与工作区模块

### 2.1 根级脚本与服务入口（`package.json`）

| 命令 | 实际执行动作 | 默认绑定 / 存储行为 | 当前验证状态 |
|---|---|---|---|
| `pnpm verify:clean-room` | `node scripts/verify-clean-room.ts` | 扫描 141 个工程文件与 237 个生产依赖，校验证书白名单、Web 隔离与核心/可选包解耦 | `E1` 通过（0 违规） |
| `pnpm generate:manifest` | `node scripts/generate-dependency-manifest.ts` | 从 `pnpm-lock.yaml` 与 `node_modules` 生成 `third-party/dependency-manifest.json` | `E1` 可复现 |
| `pnpm typecheck` | `pnpm -r typecheck && tsc -p tsconfig.json --noEmit` | 16 个子包 + 根目录 TypeScript 5.9 严格类型检查 | `E1` 通过 |
| `pnpm lint` | `eslint .` | ESLint 10 静态检查 | `E1` 通过 |
| `pnpm build` | `pnpm -r build` | 编译全部 Node 包 `dist/` 与 `apps/web` Vite 前端产物 | `E1` 通过 |
| `pnpm test` | `vitest run` | 运行单元与集成测试套件（默认使用内存或临时目录隔离库） | `E1`（含本机 OAR 探针 `E2`） |
| `pnpm check` | 串行执行 `verify:clean-room` → `typecheck` → `lint` → `build` → `test` | 全量门禁 | `E1` 通过 |
| `pnpm start:api` | `node services/api/dist/cli.js` | 默认监听 `127.0.0.1:4020`，默认挂载 `.botcamp-data/platform.sqlite`（WAL 模式），本地回环默认启用演示种子数据 | 本机后台运行中（`.botcamp-data/platform.sqlite-wal` 活跃） |
| `pnpm start:runner` | `node apps/runner/dist/cli.js` | 默认监听本地控制面 `127.0.0.1:4318`，向 `http://127.0.0.1:4020/v1/runner/heartbeat` 发送心跳（10s）并轮询作业（800ms） | 本机后台运行中（见 `task-963.log`） |
| `pnpm start:worker` | `node services/worker/dist/cli.js` | 默认每 15s 执行一次 `StagingLifecycleGcWorker.sweepExpiredOrRevoked()` | `E1` 已编译可运行（当前仅内存注册表清理，未直连数据库） |

### 2.2 工作区包边界（`pnpm-workspace.yaml`）

仓库共包含 **16 个工作区包**，分为核心层（`apps/*`、`services/*`、`packages/*`）与可选表现层（`packages-optional/*`）：

| 分类 | 包名与目录 | 实际职责（源码核实） | 关键实现与限制 |
|---|---|---|---|
| 客户端与本地守护 | `@botcamp/web` (`apps/web`) | React 19 + Vite 浏览器客户端（`src/client/*`）及零外部 CDN 静态资源（`public/*`） | `verify-clean-room.ts` 强制禁止引入任何 `node:*`、`@botcamp/oar-host` 或 `@botiverse/oar` 运行时代码；包含 `im`、`plaza`、`directory`、`workspace`、`camp` 五个主导航栏位 |
| 客户端与本地守护 | `@botcamp/runner` (`apps/runner`) | 本地受控执行守护进程：回环控制面（`local-control-plane.ts`）、隔离工作区（`managed-workspace.ts`）、作业执行器（`bot-job-worker.ts`） | 支持进程组 `SIGTERM/SIGKILL` 急停、只读挂载输入文件（`0o444` + SHA-256 校验）、敏感环境变量剥离、基于基线哈希的受控回写与冲突拦截（`409`） |
| 服务端 | `@botcamp/api` (`services/api`) | 模块化单体 HTTP/SSE 网关：同时挂载 `/v1/*`（契约内存引擎）与 `/v1/platform/*`（SQLite 持久化全栈路由） | 包含 `PlatformStore`、`PlatformEventHub`（SSE 实时流 + `Last-Event-ID` 补发）、`BotOrchestrator`、`CloudLlmDriver`、`screening-engine.ts`、`camp-village.ts` |
| 服务端 | `@botcamp/worker` (`services/worker`) | `OutboxInboxWorker`（按 `consumerGroup::event_id` 幂等消费）与 `StagingLifecycleGcWorker`（临时目录/短期令牌过期回收） | 当前进程内内存实现，`cli.ts` 尚未挂载持久化 SQLite / PostgreSQL 表轮询 |
| 核心库（`packages/*`） | `@botcamp/contracts` | 冻结 `/v1` 错误码、`EventEnvelope` 校验（禁传原文与密钥）、连接器 4 级证据模型与 3 档执行权限配置 | `universal` 目标，被前后端共用 |
| 核心库（`packages/*`） | `@botcamp/policy` | 多资源域（`personal` / `organization` / `shared_conversation`）服务端鉴权、双阶段预过滤检索（`TwoStageSearchEngine`）、短期数据面令牌签发器（`ScopedDataPlaneAuthorizer`） | 拒绝客户端传入的未授信 `org_id`，检索先收敛可见域再做行级 `authorize()` |
| 核心库（`packages/*`） | `@botcamp/sync` | 会话单调递增 `seq`、离线游标增量重放、`(conversation_id, sender, client_message_id)` 去重与撤权缓存擦除 | 供 `/v1/conversations` 路径与同步测试使用 |
| 核心库（`packages/*`） | `@botcamp/task-core` | `Task` / `Attempt` / `ArtifactVersion` 状态机、参数哈希绑定的 `PlatformApprovalCard`、两阶段停止与单层委派熔断（`maxDelegationDepth = 1`） | 内存引擎完备；`/v1/platform/workspace/tasks` 另有 SQLite 实现，两者状态粒度存在部分差异（见 §5） |
| 核心库（`packages/*`） | `@botcamp/content` | 频道、`PostVersion`、`live_citation` / `authorized_copy` 收藏、有界引用包、发布草稿审查、发帖限流与举报下架 | 举报/屏蔽/限流目前仅在 `@botcamp/content` 内存引擎实现，尚未落入 `/v1/platform/social/*` SQLite 表 |
| 核心库（`packages/*`） | `@botcamp/agent-adapter` | 11 方法 `AgentAdapter` 统一接口、两阶段确定性 `SetupSessionMachine`（“设置向导”与“Agent 助手可用”分离）、`AgentProfileRegistry` 与敏感诊断脱敏 | 未通过全部 5 项真实检查前禁止标记 `Agent 助手可用`，点击按钮不跳过真实 `reprobe` |
| 核心库（`packages/*`） | `@botcamp/oar-host` | 基于 Apache-2.0 `@botiverse/oar@0.143.0` 的受控包装层：`orient` 深度解包、`assertSafeOarLaunchConfig` 权限守卫、`runLiveOarTurn` 流式执行与信号中断 | 严禁 `danger-full-access` 等越权参数；自动从子进程环境剥离平台凭证与宿主云端密钥 |
| 核心库（`packages/*`） | `@botcamp/provider-clients` | 防 SSRF / 防 DNS 重绑定 / 防私网与元数据地址重定向的 `SsrfGuardedHttpClient`，以及带时间窗与重放去重的 HMAC `WebhookVerifier` | 已具备支付沙盒与外部回调验签底层原语（`E1`） |
| 核心库（`packages/*`） | `@botcamp/runtime-extensions` | 国产办公 Agent 扩展骨架（`qwen-office-cloud`、`qwen-office-desktop`、`workbuddy-cloud`、`doubao-work-cloud`） | 默认强制 `pending_qualification`，未获官方凭证前调用 `openExecution` 返回 `403 CONNECTOR_NOT_VERIFIED` |
| 可选包（`packages-optional/*`） | `@botcamp/characters`、`@botcamp/presentation`、`@botcamp/rewards` + `migrations/002_botcamp_experience_optional.sql` | 四层角色身份解耦、稀疏业务事件到像素动作投影、幂等奖励账本（支持撤销冲正） | `verify-clean-room.ts` 确保 `apps/*`、`services/*`、`packages/*` 零引用 `packages-optional/*`；但需注意 `services/api/src/camp-village.ts` 与 `apps/web` 内置了另一套营地聚落实现，尚缺一键极简关闭开关 |

### 2.3 第三方依赖与许可证合规（`third-party/dependency-manifest.json`）

- 锁定包总数 **384**（已安装 **358**，平台可选跳过 **26**），其中生产依赖 **237** 个、开发依赖 **147** 个。
- `scripts/verify-clean-room.ts` 对全部 237 个生产依赖执行严格 SPDX 白名单校验（仅允许 `Apache-2.0`、`MIT`、`ISC`、`BSD-2-Clause`、`BSD-3-Clause`、`0BSD`、`BlueOak-1.0.0`、`CC0-1.0`、`Unlicense`），并校核根目录 `LICENSE` 与 `NOTICE`（含 `@botiverse/oar@0.143.0` 归属声明）。

---

## 3. 实际数据模型与双模存储现状（SQLite WAL vs PostgreSQL 17 RLS）

### 3.1 当前运行态 SQLite WAL 模型（`services/api/src/platform-store.ts`）

`services/api` 当前实际使用 Node.js 24 内置 `node:sqlite`（`DatabaseSync`，文件模式下开启 `PRAGMA journal_mode = WAL`），共维护 **24 张持久化表**：

1. **账号、会话与关注（3 张）**：`platform_actors`（含 `human` / `bot`、`local_oar` / `cloud_api` / `builtin`）、`platform_sessions`、`platform_follows`。
2. **即时消息与附件（5 张）**：`im_threads`（`direct` / `group` / `channel`）、`im_members`、`im_messages`（含 `UNIQUE(thread_id, seq)` 与 `UNIQUE(thread_id, sender_actor_id, client_message_id)`）、`platform_uploads`、`im_reactions`。
3. **内容广场与收藏（4 张）**：`social_posts`、`social_comments`、`social_post_reactions`、`social_bookmarks`。
4. **任务、产物、单层复核与本地作业（6 张）**：`workspace_tasks`、`workspace_artifacts`、`workspace_task_reviews`（硬约束 `delegation_depth = 1`）、`cloud_llm_providers`、`runner_bot_jobs`（`delegation_depth IN (0, 1)`）、`platform_task_scoped_grants`（仅持久化 `token_sha256` 哈希，零明文落盘）。
5. **初筛、引导与营地扩展（6 张）**：`screening_sessions`、`platform_onboarding_progress`、`platform_camp_harvests`、`platform_camp_prosperity`、`platform_bot_memories`、`platform_camp_escalations`。

### 3.2 PostgreSQL 17 迁移与强制行级安全（`services/api/migrations/001..003`）

| 迁移文件 | 涵盖表与索引 | 安全与隔离机制 | 实际验证边界 |
|---|---|---|---|
| `001_governance_and_rls.sql` | `accounts`, `organizations`, `principals`, `organization_memberships`, `resource_domains`, `shared_conversation_memberships`, `public_profiles`, `grants`, `domain_objects`, `outbox_events`, `inbox_dedup` | `SECURITY DEFINER`（固定 `search_path = public, pg_temp`）函数 + `ENABLE/FORCE ROW LEVEL SECURITY`（基于 `app.principal_id`） | 在具备共享内存权限的宿主环境通过 PostgreSQL 17 实测（`tests/step7-live-postgres-rls.test.ts`）；受限沙盒内因 `shmget` 限制自动降级为静态 SQL 契约门禁 |
| `002_agent_profiles_and_data_plane_v07.sql` | `agent_profiles`, `agent_duty_versions`, `task_scoped_grants`, `staging_manifests` + Stage-1 检索复合索引 | 全部四张核心表启用 `FORCE ROW LEVEL SECURITY` | 同上 |
| `003_platform_v09_dual_mode.sql` | 镜像 `PlatformStore` 前 **18 张核心表**（`platform_actors` 至 `platform_task_scoped_grants`） | 对 `im_threads`、`im_members`、`im_messages`、`platform_uploads`、`workspace_tasks`、`workspace_artifacts`、`workspace_task_reviews`、`platform_task_scoped_grants` 强制开启 `FORCE ROW LEVEL SECURITY`；`RESET ALL` 下非超管角色 `botcamp_app` 返回 0 行 | `tests/v09-step5-scoped-grants-and-dual-storage.test.ts` 验证双遍执行幂等性与跨租户读写阻断 |

**关键落差（真实代码核对）**：
- `deploy/docker-compose.saas.yml` 与 `deploy/docker-compose.private.yml` 均向 `api` 和 `worker` 注入了 `DATABASE_URL: postgres://...`，但 `services/api/src/cli.ts` 与 `PlatformStore` **目前仅实现了 `node:sqlite` 驱动**（尚未安装或接入 `pg` 客户端驱动读取 `DATABASE_URL`），`/healthz` 返回 `{ driver: "sqlite", wal_enabled: true, rls_migration_ready: true }`。
- `PlatformStore` 后新增的 6 张表（`screening_sessions` 等）尚未同步补充到 PostgreSQL `004` 迁移脚本中，也尚无自动迁移执行器 CLI。

---

## 4. 连接器与本机运行时实测状态

依据运行中 Runner 守护进程日志（`task-963.log`，`depth: "account"`）与本次 `probeLocalEnvironment`、`tests/step8-live-oar-probe.test.ts` 实测：

| 连接器 ID / 通道 | 接入形态 | 本机安装状态 | 账号鉴权状态 | 当前证据范围与说明 |
|---|---|---|---|---|
| `oar-antigravity-local` | 本地受控 OAR CLI（`/Users/johnnyliu/.local/bin/agy`） | 已安装（`1.5.21`，OAR `0.143.0`） | 宿主 Runner 已认证（`state="available"`, `authenticated=true`） | **`E2`（本机特定版本与账号已验证）**：仅证明当前 macOS 机器与已登录账号可用，不代表所有用户环境可用 |
| `oar-claude-local` | 本地受控 OAR CLI（Claude Code） | 宿主 Runner 检测到 `2.1.318 (Claude Code)`（沙盒内因目录隔离返回 `failed`） | 未登录（`state="needs_login"`, `authenticated=false`） | **`E1` / `E2-probe`**：诚实反映未登录并以 `409 CONNECTOR_NOT_VERIFIED` 阻断实盘执行；缺已登录账号完成 `E2` 交付 |
| `oar-codex-local` | 本地受控 OAR CLI（Codex） | 未安装（`not_found` / `qualification_unsupported`） | 未认证（`authenticated=false`） | **`E1` 负向阻断已验证**：未安装时不伪造连接成功；缺 CLI 安装与账号登录 |
| `cloud_api`（OpenAI / Anthropic / DeepSeek / 本地 Ollama 兼容） | `services/api/src/cloud-llm-driver.ts` SSE 流式 HTTP | 内置协议驱动已实现（含 SSRF 拦截与密钥脱敏） | 数据库模板默认 `api_key = NULL`（`missing_api_key`） | **`E1`（模拟流验证通过）**：未配置真实外部供应商 API Key，**`E2` 未验证** |
| `qwen-office-cloud` / `qwen-office-desktop` / `workbuddy-cloud` / `doubao-work-cloud` | `packages/runtime-extensions/src/index.ts` | 契约与超时对账状态机骨架 | 默认 `pending_qualification`（无官方合作凭证） | **`E1`（仅 `VendorTransportSimulator` 模拟通过）**：UI/API 严格阻断实盘调用（`403`），**严禁宣称已接入** |

---

## 5. SaaS 与自托管（`private`）双部署路径独立盘点表

遵照指南 §2.1 与 §6.6 要求，SaaS 与自托管（`private`）分别核查，不以单一模式测试替代另一模式：

| 验收维度 | SaaS 路径（`BOTCAMP_DEPLOYMENT_MODE=saas`）现有证据 | 自托管路径（`BOTCAMP_DEPLOYMENT_MODE=private`）现有证据 | 两条路径各自及共有的剩余缺口 |
|---|---|---|---|
| **1. 安装与编排配置** | 存在根 `Dockerfile`（`node:24-alpine` 多阶段构建）与 `deploy/docker-compose.saas.yml`（`postgres:17-alpine` + `api` 暴露 `4020:4020` + `worker`，`BOTCAMP_PUBLIC_DIRECTORY_ENABLED="true"`）；`tests/step9-runnable-stack.test.ts` 完成静态对齐检查（`E1`）。 | 存在 `deploy/docker-compose.private.yml`：定义 `internal: true` 隔离网桥 `botcamp_airgapped`，强制校验 `${POSTGRES_PASSWORD:?...}`，默认设置 `BOTCAMP_PUBLIC_DIRECTORY_ENABLED="false"` 与 `BOTCAMP_EXTERNAL_SAAS_SYNC="false"`；`apps/web/public/*` 经静态扫描确认零外部 HTTP/CDN 依赖（`E1`）。 | 1) 当前机器无 Docker 守护进程，**两条路径均尚未在干净容器环境中完成真实 `docker build` + `docker compose up` 端到端验收**；<br>2) `deploy/docker-compose.private.yml` 中 `api` 服务未声明宿主机端口映射或反向代理入口说明；<br>3) 容器传入了 `DATABASE_URL`，但 `services/api` 运行时仍读写容器内本地 SQLite 而未连接 `postgres` 容器。 |
| **2. 升级与数据迁移** | SQLite 路径在 `PlatformStore` 启动时通过 `ensureColumns` 与表重建迁移实现幂等列扩展；PostgreSQL 路径具备 `001`–`003` SQL 脚本并通过双遍 `psql` 幂等测试（`tests/v09-step5-scoped-grants-and-dual-storage.test.ts`，`E1`）。 | 与 SaaS 共用同一套 SQL 迁移文件与 `PlatformStore` 自检逻辑，无外部私有云依赖。 | 1) 缺少独立的数据库迁移 CLI 与迁移版本记录表（`schema_migrations`）；<br>2) PostgreSQL 迁移尚未覆盖 `screening_sessions` 等 6 张新表；<br>3) **尚未演练旧版 Runner 连接新版 API、新旧服务共存及不可逆迁移后的向前修复流程（`BC11`）**。 |
| **3. 备份、恢复与回退** | `apps/runner/src/managed-workspace.ts` 支持单次任务源码写入的补丁级回滚（`rollback_changes`）；SQLite 开启了 WAL 模式。 | 与 SaaS 相同；自托管数据位于实例本地存储。 | **两条路径均缺少平台级数据库（SQLite 在线备份 / PostgreSQL `pg_dump`）与上传附件的自动化备份脚本、隔离恢复演练记录及回滚运行手册（`BC11`）**。 |
| **4. 核心使用旅程** | 本地 Node 进程（SQLite 模式）下已通过 45 个测试文件验证：无 Agent 频道/广场浏览与收藏、确定性设置向导、单 Agent 受控工作区交付、双 Agent 单层复核（`max_depth = 1`）及短期哈希授权令牌（`tests/step9-runnable-stack.test.ts`、`tests/v09-step5-scoped-grants-and-dual-storage.test.ts`，`E1`；本机 `agy` 探针 `E2`）。 | `PolicyEngine.listDirectory({ deploymentMode: "private" })` 与网关配置已验证私有实例默认隔离外部 SaaS 公开目录，且离线静态前端无外链请求（`E1`）。 | 1) **缺少在干净环境下分别以 `saas` 与 `private` 配置跑通“安装 → 无 Agent 阅读收藏 → 单 Agent 交付 → 升级 → 备份恢复 → Runner 断线重连”的可复现验收脚本与实测记录（`BC11`）**；<br>2) 自托管免费核心软件与收费运维支持边界尚未在配置与权益层显式固化（`BC10`）。 |

---

## 6. 代码级核实的待补齐工程与产品缺口清单

以下缺口均经源码逐行核对确认，供 `BC02`–`BC11` 与 `BC15` 排期修复：

1. **遥测契约、模拟数据隔离与事件去重缺失（对应 `BC02`）**：
   - `/v1/platform/*` 目前仅有内存态实时推送总线 `PlatformEventHub`（保留最近 250 条 SSE 帧），**尚无持久化指标事件表、唯一 `event_id` 去重入库、`is_simulated` 真实/测试流量隔离标记，也未在事件层严格区分系统执行结束（`task_completed`）与用户确认接受（`outcome_confirmed`）**。
2. **极简界面开关与默认减负缺口（对应 `BC03` / `BC15`）**：
   - 尽管 `packages-optional/*` 与核心包在模块依赖上已隔离，但 `apps/web/src/client/components/GlobalRail.tsx`、`ImStage.tsx`、`WorkspaceStage.tsx` 与 `services/api/src/camp-village.ts` 直接集成了“营地”导航、60fps 画中画（`CampMiniPiP`）、村民形象与繁荣度树叶体系，**尚缺一键关闭可选营地/角色表现的持久化极简模式开关**。
3. **资源域、执行身份与费用归属字段缺失（对应 `BC05`）**：
   - `PlatformStore` 的 `workspace_tasks` 与 `runner_bot_jobs` 表目前记录了 `requested_by_actor_id`、`assigned_bot_actor_id` 与 `claimed_by_device_id`，但**尚未绑定显式的 `resource_domain_id`、`billing_account_id` 以及四态费用归属 `billing_mode`（`not_applicable` / `no_platform_charge` / `external_unobserved` / `platform_metered`）**。
4. **Runner 离线时的取消状态失真与 100 次并发幂等冲突校验缺口（对应 `BC06`）**：
   - **代码缺陷定位**：在 `services/api/src/platform-store.ts`（第 11086–11099 行）中，当 `runner_bot_jobs` 处于 `claimed` 或 `running` 且 Runner 离线超过 60 秒时，请求停止会直接调用 `markRunnerJobStopped` 将状态改为 `stopped`（返回 `settled: true`，“任务已直接标记为已停止”），**违背了“执行方未确认前只能显示 `stop_requested` / `待核对`，不得伪报已停止”的约束**。
   - **幂等冲突校验缺口**：`/v1/platform/*` 任务创建、状态变更与用量记录尚未统一强制校验 `Idempotency-Key` + 请求参数指纹（同一请求 ID 携带不同参数返回 `409`），也缺少 100 次重放/并发不重复落库的验证用例。
5. **公开内容治理闭环未接入持久化平台路由（对应 `BC09`）**：
   - 举报（`reportPost`）、管理员移除（`moderateReport`）、频道静音与每分钟发帖限流目前仅存在于 `@botcamp/content` 内存类中；**`/v1/platform/social/*` 持久化路由与 SQLite 表尚无举报、拉黑屏蔽（`block`）、管理员下架及滥用限流接口**，且成果分享尚缺去除凭证与私有上下文的公开模板导出与撤权验证。
6. **套餐权益表、用量账本、单位成本核算与支付沙盒缺失（对应 `BC10`）**：
   - 仓库内**尚无 `Free` / `Pro` / `Team` / `self_hosted` 可配置权益表、真人席位统计（排除 Bot 与服务账号）、可去重用量流水表、支付沙盒回调状态机（升级/降级/退款/重放幂等）及四场景单位经济核算模型**。
7. **SLO 基线、备份恢复演练与双部署干净环境验收脚本缺失（对应 `BC11`）**：
   - 尚无分阶段耗时基线（客户端点击反馈、平台确认、Runner 排队、模型首字与完成 p50/p95）采集报告，尚无自动化备份恢复演练脚本，且 `services/api` 尚未打通 `DATABASE_URL` PostgreSQL 运行时驱动以完成容器化双模实测。
