# BC04：统一适配器契约与边界规范（Adapter Contract Specification）

- **任务 ID**：`BC04`（接入能力矩阵与适配契约）
- **版本与日期**：1.0 · 2026-12-06（Asia/Shanghai）
- **配套交付物**：
  - 服务端能力注册表与守卫模块：`services/api/src/bc-capabilities.ts`
  - 机器可读能力矩阵：`docs/botcamp/BC04/capabilities.json`
  - E1 模拟与 E2 实测集成证据：`docs/botcamp/BC04/integration-evidence.md`
  - 自动化验收套件：`tests/bc04-capabilities-and-adapter.test.ts`
- **对应方法**：`M04`（Microsoft Human–AI Interaction：展示真实能力、限制、状态与恢复入口）、`M06`（Small CLs）、`M07`（AWS 幂等与待核对语义）

---

## 1. BC04 改进卡（依据指南 §4.1）

1. **问题证据**：`BC00` 现状盘点显示仓库内已有三类异构执行实现（`@botcamp/oar-host`、`services/api/src/cloud-llm-driver.ts`、`@botcamp/runtime-extensions`），但尚缺统一的 §6.3 十一维能力矩阵、未在服务端集中强制拦截 `takeover_existing_session` / 云端 `file_access` / 以通用模型 API 冒充原生办公 Agent 等越界动作，且前端展示需统一收敛至 6 个如实连接徽章（杜绝离线或仅模拟通过时显示虚假“已连接”）。
2. **用户结果**：用户与团队管理员在连接工具或派发任务时，只看到实际支持且有证据支撑的能力；缺失安装、未登录、未配密钥、Runner 离线或产品未核实时，获得诚实状态说明与可执行恢复步骤，不再被虚假“已连接”或静默失败误导。
3. **最小改动**：新增独立模块 `services/api/src/bc-capabilities.ts`（零改动存量核心路由/存储与前端包）及 `docs/botcamp/BC04/` 三份证据与契约文档、配套自动化测试 `tests/bc04-capabilities-and-adapter.test.ts`。
4. **验收证据**：`npx tsc -p services/api/tsconfig.json --noEmit`、`pnpm eslint`、`pnpm verify:clean-room` 及 `pnpm vitest run tests/bc04-capabilities-and-adapter.test.ts`（含本地 HTTP SSE 实测服务 `E1` 与 `@botcamp/oar-host` 实时本机探针 `E2`）。
5. **风险与恢复**：纯增量独立模块与文档，不影响现存 API 路由、SQLite 数据库或正在运行的 Runner 守护进程，零费用影响；如需回退，直接删除本任务新增的 5 个文件即可完整恢复。
6. **范围限制**：受 `BLK-01`（缺外部云模型授权 API Key）、`BLK-02`（本机 Claude 未登录、Codex 未安装）、`BLK-03`（国产办公 Agent 缺官方接口规范与合作账号）及沙盒隔离（阻断 `agy` 语言服务读取 `~/.gemini/antigravity-cli/installation_id`）限制，本次仅对已实测的本机探针给出 `E2` 结论，其余执行态能力诚实保留在 `E1`（`mock_passed`）或 `E0`（`unverified` / `unsupported`）。

---

## 2. 能力状态枚举与渠道 / 会话模式强分离原则

### 2.1 仅允许的 5 种能力状态（严格遵循指南 §6.3）

能力矩阵（`capabilities.json` 与 `ConnectorCapabilityRegistry`）中的每一个单元格**只能**取以下 5 个值之一，并强制绑定证据范围（`E0` / `E1` / `E2`）、版本号（`verified_version`）与证据路径（`evidence_ref`）：

| 枚举值 | 中文标签 | 强制证据范围 | 可证明范围 | 服务端实盘放行策略 |
|---|---|---|---|---|
| `doc_declared` | `文档声明` | `E0` | 公开文档或源码接口声明 | **拒绝**（HTTP `422`） |
| `mock_passed` | `模拟通过` | `E1` | 本地自动测试、模拟服务或脚本运行时通过 | 仅允许 `simulation` 沙盒；**实盘模式拒绝**（HTTP `422`） |
| `real_passed` | `真实通过` | `E2` | 指定版本、账号与环境下的真实授权运行 | **允许**（限定于已验证版本与环境） |
| `unsupported` | `不支持` | `E0` / `E1` / `E2` | 该架构或协议明确不具备该能力 | **一律拒绝**（HTTP `422`） |
| `unverified` | `待核实` | `E0` | 缺少官方规范、资质或测试账号，无法确认 | **一律拒绝**（HTTP `422`） |

> **禁止夸大规则**：
> - `mock_passed` (`E1`) 绝不能作为对外宣称“已支持”或展示 `verified_ready` 的依据。
> - 两个角色使用同一厂商（例如两个 Antigravity 实例或两个 OpenAI 兼容模型实例），不构成跨厂商兼容证据。

### 2.2 五类接入渠道严格隔离（`integration_channel`）

| 渠道枚举 | 中文含义 | 代表连接器 | `native_office_agent` | 核心边界 |
|---|---|---|---|---|
| `authorized_cli_oar` | 可授权本地 CLI（经受控 OAR 宿主） | `oar-antigravity-local`、`oar-claude-local`、`oar-codex-local` | `false` | 需本机 Runner 在线；凭据留在原厂本机；支持受控工作区文件访问 |
| `official_model_api` | 官方通用模型 HTTP API | `cloud-openai-compatible`、`cloud-anthropic-messages` | `false` | 仅做通用推理与文本流式返回；**`file_access: unsupported`**；**绝不等同于原生办公 Agent** |
| `native_office_agent_sdk` | 原生办公 Agent 官方 SDK / OpenAPI | `workbuddy-office`、`qianwen-office`、`doubao-work` | `true` | 必须核实官方开放接口、合作资质与测试账号；未核实前一律阻断 |
| `desktop_automation` | 桌面自动化 / 远控 | `qianwen-office-desktop` | `true` | 高脆弱，必须单列脆弱点与支持范围，禁继承云端保证，不可作“无缝接入”证明 |
| `builtin_deterministic` | 平台内置确定性模块 | `builtin-deterministic-wizard` | `false` | 无需模型与第三方账号（`billing_mode = not_applicable`），不假装成 AI 助手 |

**防混同强制规则（Model API ≠ Native Office Agent）**：
- 调用通义千问（DashScope）或豆包（火山方舟）的 OpenAI 兼容模型 API 属于 `official_model_api`（`native_office_agent: false`）。
- 若任何调用方试图以 `cloud-openai-compatible` 或 `cloud-anthropic-messages` 宣称或冒充“千问办公”“豆包工作”或“WorkBuddy”原生接入，`assertConnectorActionAllowed(..., "claim_native_office_integration")` 或 `claimNativeOfficeAgent: true` 将立即抛出 `BotCampCapabilityError`（HTTP `422`，`code: "CONNECTOR_CAPABILITY_UNSUPPORTED"`）。

### 2.3 会话模式严格隔离（`session_modes`）

每个连接器必须独立声明以下两项会话模式能力，绝不混为一谈：

1. **`create_new_session`（创建新会话）**：由 BotCamp 为指定 `task_id` / `attempt_id` 发起全新受控执行上下文。
2. **`takeover_existing_session`（接管既有会话）**：接管用户在外部 IDE、终端或办公客户端中自行创建的存量会话。

当前全部 10 个连接器的 `takeover_existing_session` 均为 **`unsupported`**；服务端守卫对任何 `takeover_existing_session` 请求一律返回 HTTP `422` 并提示改用 `create_new_session`。

---

## 3. 统一 8 方法适配器生命周期契约（`BcUnifiedAdapterContract`）

定义于 `services/api/src/bc-capabilities.ts`，向上承接平台任务账本与 API 守卫，向下映射至 `@botcamp/agent-adapter`（11 方法底层接口）、`@botcamp/oar-host`、`CloudLlmDriver` 与 `@botcamp/runtime-extensions`：

| 方法 | 职责与核心输入 | 返回契约与必须守住的不变量 | 对应 §6.3 能力门禁 |
|---|---|---|---|
| `inspect()` | 实时检测安装、登录/密钥与在线状态 | 返回 `BcAdapterInspectResult` 及 6 态 `TruthfulConnectionState`；离线返回 `runner_offline_unknown`；模拟适配器强制标 `is_simulated: true` 且绝不返回 `verified_ready` | 始终允许（只读观测） |
| `createSession(input)` | 按 `idempotency_key` 与 `session_mode` 启动会话 | 同一 `idempotency_key` 幂等返回既有句柄；先校验 `session_mode`、`launch` 及可选 `file_access` / `claim_native_office_agent`；未授权/未核实直接 `422` 拒之门外 | `create_new_session` 或 `takeover_existing_session` + `launch`（+ `file_access`） |
| `resumeSession(executionId, nativeSessionId)` | 续接 BotCamp 自身追踪的会话句柄 | 找不到目标 `native_session_id` 时**必须显式拒绝**，严禁静默新建空白会话 | `resume_or_query` |
| `streamEvents(executionId)` | 消费结构化执行事件流 | 实时细粒度增量标 `is_coarse_snapshot: false`；厂商轮询状态快照必须标 `is_coarse_snapshot: true`，绝不伪造工具调用明细 | `streaming_output` |
| `requestApproval(executionId, input)` | 传递或记录受控决定（绑定 `parameter_hash`） | 区分 `platform_cooperative`（平台前置审批卡）与 `native_bridge`（原生交互审批）；无 `real_passed` 证据前硬阻断原生审批桥接 | `approval_request` |
| `requestStop(executionId)` | 请求中止正在执行的尝试 | **严格分离 `stop_requested` 与 `stopped`**：仅当执行端确认本地进程退出或远端确认终止才返回 `stopped`；离线/断流保持 `stop_requested`；必须附 `side_effect_disclaimer` 说明不撤销已写文件、已发消息或已发生第三方费用 | `cancel` |
| `collectArtifacts(executionId)` | 收集带 SHA-256 与版本号的固定产物 | 返回 `BcAdapterArtifact[]`（固定 `version` 与 `content_sha256`），交付后进入平台权限域控制，不自动公开 | `completion_status` |
| `reconcileAfterCrash(executionId, idempotencyKey)` | 崩溃、超时或断网重连后的状态核对 | 按 `idempotency_key` 向执行端/远端查账；若无法确认终态，返回 `state: "outcome_unknown"` 且 **`safe_to_auto_retry: false`**，禁止盲目重复创建有副作用的任务 | `resume_or_query` |

### 与底层 `@botcamp/agent-adapter` (`AgentAdapter`) 的映射关系

- `inspect` ↔ `inspectConnection()` + `describe()` + `resolveTruthfulConnectionState()`
- `createSession` ↔ `openExecution(req)` + `deliverInput(executionId, prompt)`
- `resumeSession` ↔ `resume(executionId)` / `openExecution({ session_mode: "resume" })`
- `streamEvents` ↔ `observeEvents(executionId)` / `runLiveOarTurn(onProgress)` / `CloudLlmDriver.streamCompletion(onDelta)`
- `requestApproval` ↔ `answerNativeApproval(...)` / 平台审批卡（`packages/task-core`）
- `requestStop` ↔ `requestStop(executionId)` / `AbortController.abort()` / Runner 进程组急停
- `collectArtifacts` ↔ `ArtifactObservation` / `extractArtifactBlocks` / Runner 受控工作区补丁导出
- `reconcileAfterCrash` ↔ `reconcileExecution(executionId, idempotencyKey)`

---

## 4. `@botiverse/oar`（`@botcamp/oar-host`）与 BotCamp 原生适配层的职责边界

遵照指南 §6.1“**OAR 可替换，不拥有全平台身份与账单权威**”的架构红线，分层边界固化如下：

```text
apps/web (浏览器客户端)
  │  只读取投影后的 capabilities.json 与 6 态 TruthfulConnectionState
  │  [硬隔离：verify-clean-room 严禁引入 node:*、@botcamp/oar-host、@botiverse/oar]
  ▼
services/api (平台 API 层：身份、资源域、任务账本、计费、bc-capabilities.ts)
  │  唯一服务端能力准入权威：ConnectorCapabilityRegistry + AdapterContractGuard
  │  • 校验 5 种合法状态与 11 项能力（拒绝 422 CONNECTOR_CAPABILITY_UNSUPPORTED）
  │  • 强制分离 Model API / Native Office Agent / Local CLI / Desktop Automation
  │  • 不依赖 @botcamp/oar-host（仅通过结构化 OarProbeSummaryLike 投影探针结果）
  ├─────────────────────────┬──────────────────────────────┐
  ▼                         ▼                              ▼
apps/runner              services/api                  packages/runtime-extensions
+ packages/oar-host      cloud-llm-driver.ts           (国产办公 Agent 扩展层)
  │  包装 Apache-2.0       │  直连官方模型 HTTP SSE        │  独立于 OAR！
  │  @botiverse/oar        │  (OpenAI / Anthropic 协议)    │  默认 pending_qualification
  │  0.143.0               │  SSRF 守卫 + 密钥脱敏         │  按官方 OpenAPI/OAuth 扩展
  │  • 3 档权限守卫         │  file_access = unsupported   │  超时对账 → outcome_unknown
  │  • 剥离 BOTCAMP_* 密钥  │  native_office_agent = false │  桌面模式与云端模式能力解耦
  │  • 尊重 refusedOptions  │                              │
  ▼                         ▼                              ▼
本地受控 CLI 子进程       第三方模型 HTTP 端点           获授权后的官方办公 Agent 接口
(agy / claude / codex)
```

### 4.1 `@botcamp/oar-host` 的精确职责（可替换执行底座）

1. **进程与环境探测**：调用 `@botiverse/oar` `orient()` 并深度解包 `Probe<InstallationSnapshot>` 与 `Probe<AuthStatus>`，脱敏所有诊断日志。
2. **受控启动守卫**：所有会话启动前必经 `assertSafeOarLaunchConfig`，强制 3 档 `ExecutionPermissionProfile`（`read_only_probe` / `managed_workspace` / `interactive_native_approval`），全面阻断危险越权标志并校验符号链接逃逸与只读目录权限位（`0o555`）。
3. **凭据隔离**：启动子进程前显式清除 `BOTCAMP_DEVICE_CREDENTIAL`、`BOTCAMP_TASK_GRANT_TOKEN` 等平台凭据环境变量，且遵守上游 OAR `refusedSessionOptions`（如 Antigravity 拒绝明文存储 MCP 凭据与 `fork`/`nativePermissions`/`userQuestions`，Claude 拒绝 `nativePermissions`，Codex 拒绝 `modelRequests`）。
4. **明确不归属 OAR 的职责**：用户身份认证、个人/团队 `ResourceDomain` 隔离、审批卡参数哈希绑定、平台计费归属（`not_applicable` / `no_platform_charge` / `external_unobserved` / `platform_metered`）、内容分享权限、国产办公 Agent 接入及云端模型直连。若未来替换 OAR 为其他本地进程驱动，只需替换 `@botcamp/oar-host` 实现，无需改动 `bc-capabilities.ts`、任务账本或上层契约。

---

## 5. 服务端能力强制拦截与如实 UI 连接徽章

### 5.1 服务端拦截契约（`assertConnectorActionAllowed`）

任何不满足能力矩阵约束的请求在服务端均抛出 `BotCampCapabilityError`：
- **HTTP 状态码**：`422`
- **错误码**：`CONNECTOR_CAPABILITY_UNSUPPORTED`
- **响应结构**：包含 `connector_id`、`action`、`capability_status`、`evidence_scope`、`recovery_hint`、`correlation_id`。

必拒场景清单：
1. 在任意连接器上请求 `takeover_existing_session` → `422`（引导改用 `create_new_session`）。
2. 在 `cloud-openai-compatible` 或 `cloud-anthropic-messages` 上请求 `file_access` → `422`（引导改用本机受控 CLI 或显式上传只读附件）。
3. 在 `cloud-openai-compatible` 或 `cloud-anthropic-messages` 上以 `claimNativeOfficeAgent: true` / `claim_native_office_integration` 冒充千问办公、豆包工作或 WorkBuddy → `422`。
4. 向 `workbuddy-office`、`qianwen-office`、`doubao-work`、`qianwen-office-desktop` 派发任何任务或能力动作 → `422`（未取得官方资质前，即使 `simulation` 模式亦拒绝）。
5. 在 `live` 模式下对仅处于 `mock_passed` (`E1`)、`doc_declared` (`E0`) 或 `unverified` (`E0`) 的能力发起执行 → `422`（明确区分 `E1` 演练与 `E2` 实盘）。

### 5.2 六态如实 UI 连接徽章（`resolveTruthfulConnectionState`）

系统彻底移除含糊的 `"connected"` 状态，UI 与 API 仅允许输出以下 6 种徽章之一：

| 徽章枚举 | 中文展示 | `can_dispatch_live` | 触发条件 |
|---|---|---|---|
| `verified_ready` | `已验证可用` | `true` | 仅当真实探测（非 `mock_only`）确认在线、已安装且已认证，或云端密钥已通过真实 E2 校验，或为内置确定性向导 |
| `needs_login` | `需在原客户端登录` | `false` | 本地 CLI 已安装但未登录（如 `oar-claude-local` `2.1.318`）或沙盒/环境无法确认登录态 |
| `not_installed` | `未安装本地工具` | `false` | 本机未找到对应 CLI 可执行文件（如 `oar-codex-local` `not_found`）或探针失败 |
| `missing_api_key` | `缺少授权 API 密钥` | `false` | 云端通用模型通道未配置 API Key |
| `runner_offline_unknown` | `本机 Runner 离线（状态待确认）` | `false` | 本地 Runner 心跳超时或离线；保留 `last_confirmed_at`，绝不伪报已连接，也不自动判任务失败 |
| `unverified_product` | `产品接入待核实（未开放）` | `false` | 国产办公 Agent（`pending_qualification`）、未知连接器、或仅通过 `mock_only` (`E1`) / 未经 E2 连通验证的通道 |

---

## 6. 国产办公 Agent 独立扩展规范（WorkBuddy / 千问办公 / 豆包工作）

遵照指南 §6.3 与 Backlog `BC04` 停止条件，国产办公 Agent 必须作为独立于 OAR 的一等扩展（`@botcamp/runtime-extensions` + `bc-capabilities.ts`）按以下门禁推进：

1. **名称与产品身份重新核实**：不得根据既有产品名假设开放接口存在；接入前必须书面归档目标产品的确切官方名称、当前版本、开放平台文档链接、OAuth Scopes 与账号资格要求。
2. **合法授权红线**：缺官方资质或合法接口时，保持 `unverified` / `pending_qualification` 并记入阻塞项（`BLK-03`）；**严禁使用逆向抓包、模拟登录 Cookie 注入或规避授权的桌面外挂替代**。
3. **Model API 严格解耦**：即使企业已在 BotCamp 配置了通义千问（DashScope）或豆包（火山方舟）模型 API Key，界面上仍须将“通用模型 API”与“千问办公 / 豆包工作原生接入”分栏展示，后者继续显示 `unverified_product`。
4. **云端模式与桌面模式独立验收**：如某厂商同时提供云端 OpenAPI 与桌面远控客户端，两者必须注册为独立 `connector_id`（例如 `qianwen-office` 与 `qianwen-office-desktop`）；桌面端必须按 `desktop_automation` 渠道显式列出脆弱点（UI 漂移、系统权限弹窗、锁屏中断、非原子取消），且不得继承云端的取消或产物导出状态。
5. **准入升级条件（`unverified` → `real_passed`）**：必须完成①官方开放文档归档（`E0`）→ ②模拟传输与超时对账测试（`E1`）→ ③使用获授权测试账号与受控测试数据逐项验证启动、流式/轮询、终态、查询、取消、产物、凭据与退出的真实执行日志（`E2`），方可在 `capabilities.json` 与 `bc-capabilities.ts` 中逐格升级对应能力状态。
