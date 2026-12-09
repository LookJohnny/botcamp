# BC04：集成验证证据台账（E1 模拟契约与 E2 真实环境实测对照）

- **任务 ID**：`BC04`（接入能力矩阵与适配契约）
- **核验日期**：2026-12-06（Asia/Shanghai；E1/沙盒探针时间窗 `2026-12-05T20:33:29Z` – `2026-12-05T20:44:03Z`；非沙盒宿主 Runner E2 实测回填 `2026-12-05T21:45:00Z`）
- **测试环境快照**：
  - 操作系统：macOS（Darwin）
  - Node.js：`v24.23.0` · pnpm：`10.34.9` · Vitest：`5.1.2` · TypeScript：`5.9.3`
  - OAR 上游基线：`@botiverse/oar@0.143.0`（`Apache-2.0`）
  - 配套能力矩阵：`docs/botcamp/BC04/capabilities.json`
  - 配套源码与测试：`services/api/src/bc-capabilities.ts`、`tests/bc04-capabilities-and-adapter.test.ts`

> **证据纪律声明（遵循指南 §4.2 与 §6.3）**：
> - `E1` 仅证明契约、状态机、错误拦截与模拟流在测试条件下的逻辑成立，**绝不证明第三方服务或账号真实可用**。
> - `E2` 仅证明指定机器、指定版本、指定账号与指定权限条件下的观测事实，**绝不代表所有用户设备或厂商环境通用可用**。
> - 凡缺少合法账号、API Key、CLI 安装或因沙盒限制未跑通真实回合的能力，一律保持 `mock_passed` (`E1`)、`doc_declared` (`E0`)、`unverified` (`E0`) 或 `unsupported`，并归入第 4 节阻塞清单。

---

## 1. 连接器 E1 vs E2 实测总览对照表

| 连接器 ID | 接入渠道 (`integration_channel`) | 原生办公 Agent | E1（模拟契约 / 本地测试） | E2（真实本机探针 / 授权执行） | 当前如实状态徽章 |
|---|---|---|---|---|---|
| `oar-antigravity-local` | `authorized_cli_oar` | `false` | **通过**：`SimulatedContractAdapter` 8 方法全生命周期 + `runManagedWorkspaceSmoke` 隔离写入 + `ControlledOarAdapter` 门禁 | **宿主实盘交付通过（`E2`）**：非沙盒宿主 Runner (`dev_local_runner_01`, `0.143.0 (antigravity/1.5.21)`, `authenticated=true`) 成功跑通 2 次真实 `@agy_coder /task` 执行（`thr_dm_alice_agy`: `t_accept=360ms`, `t_complete=25,667ms`; `thr_hq_supergroup`: `t_accept=456ms`, `~19,000ms`），`create_new_session` / `launch` / `completion_status` / `file_access` / `credential_storage` / `clean_exit` 升级为 `real_passed` (`E2`)；`streaming_output` / `cancel` / `resume_or_query` / `background_execution` 保持 `mock_passed` (`E1`)，`usage_reporting` 保持 `unverified` (`E0`) | 宿主在线已登录：`verified_ready`；沙盒/未确认登录：`needs_login`；离线：`runner_offline_unknown` |
| `oar-claude-local` | `authorized_cli_oar` | `false` | **通过**：`ControlledOarAdapter` + 权限模式守卫 + 未登录阻断 `409` | **探针通过（`E2`）**：宿主 Runner 实测检出 `claude/2.1.318` 但 `authenticated=false`（沙盒内路径隔离返回 `failed`）；**执行阻塞于 `BLK-02`（未登录）** | 宿主：`needs_login`（沙盒：`not_installed`） |
| `oar-codex-local` | `authorized_cli_oar` | `false` | **通过**：`ControlledOarAdapter` + `nativePermissions="inherit"` 守卫 + 未安装阻断 `409` | **负向探针通过（`E2`）**：实测 `probeLocalEnvironment` 返回 `installationKind="not_found"`、`installed=false`；**执行阻塞于 `BLK-02`（缺 CLI 与账号）** | `not_installed` |
| `cloud-openai-compatible` | `official_model_api` | `false` | **通过**：进程内 HTTP SSE 流式测试桩验证流式增量、产物块提取、`AbortController` 取消、SSRF 拦截与密钥脱敏；`file_access` 与冒充原生办公 Agent 被服务端 `422` 拒绝 | **阻塞于 `BLK-01`**：无已授权外部供应商测试 API Key 与调用预算授权，未发起外部真实请求 | 无密钥：`missing_api_key`；仅模拟：`unverified_product` |
| `cloud-anthropic-messages` | `official_model_api` | `false` | **通过**：进程内 HTTP SSE 测试桩验证 `content_block_delta`/`text_delta` 解析与密钥脱敏；`file_access` 与冒充原生办公 Agent 被服务端 `422` 拒绝 | **阻塞于 `BLK-01`**：无已授权 Anthropic 测试 API Key 与预算授权 | 无密钥：`missing_api_key`；仅模拟：`unverified_product` |
| `workbuddy-office` | `native_office_agent_sdk` | `true` | 仅在 `@botcamp/runtime-extensions` 验证 `pending_qualification` 拒绝实盘执行（`403`）与 `bc-capabilities.ts` 拒绝派发（`422`） | **阻塞于 `BLK-03`**：缺官方开放接口文档、合作应用资质与测试账号（全能力为 `unverified` / `unsupported`） | `unverified_product` |
| `qianwen-office` | `native_office_agent_sdk` | `true` | 同上（`403` / `422` 强制拦截；禁止用通义千问模型 API 替代） | **阻塞于 `BLK-03`**：缺官方开放接口文档、合作资质与测试账号 | `unverified_product` |
| `doubao-work` | `native_office_agent_sdk` | `true` | 同上（`403` / `422` 强制拦截；禁止用豆包通用模型 API 替代） | **阻塞于 `BLK-03`**：缺官方开放接口文档、合作资质与测试账号 | `unverified_product` |
| `qianwen-office-desktop` | `desktop_automation` | `true` | 验证显式登记 5 条桌面自动化脆弱点、`seamless_integration_claim_forbidden=true` 且服务端 `422` 拒绝派发 | **阻塞于 `BLK-03`**：缺官方桌面远控协议与测试环境 | `unverified_product` |
| `builtin-deterministic-wizard` | `builtin_deterministic` | `false` | **通过**：确定性设置向导无模型启动、跳过/恢复、拦截聊天框粘贴密钥 | 不涉及外部第三方厂商（纯本机确定性状态机，`billing_mode=not_applicable`） | `verified_ready` |

---

## 2. E1 模拟契约与自动化验证实测记录

### 2.1 自动化回归与静态门禁命令

1. **BC04 专项测试套件**：
   ```bash
   PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
     pnpm vitest run tests/bc04-capabilities-and-adapter.test.ts
   ```
   - **实测结果（`2026-12-05T20:44:02Z`）**：`Test Files 1 passed (1)`，`Tests 5 passed (5)`，耗时 `1.15s`（其中实时 OAR 探针用例 436ms）。
   - **覆盖断言**：
     - `(a)` 校验 `docs/botcamp/BC04/capabilities.json` 与 `DEFAULT_CONNECTOR_CAPABILITY_REGISTRY` 零漂移；逐格校验 10 个连接器 × 11 项能力 + 2 项会话模式均仅使用 5 种合法状态且满足 `real_passed ↔ E2`、`mock_passed ↔ E1`、`doc_declared/unverified ↔ E0`；验证注册非法声明（如 `official_model_api` 声明 `native_office_agent: true` 或 `real_passed` 仅配 `E1`）时立即抛错。
     - `(b)` 校验 Model API 与 Native Office Agent 严格分离、桌面自动化脆弱点声明、`create_new_session` 与 `takeover_existing_session` 分离，以及用通用模型 API 宣称千问办公/豆包工作被 `422 CONNECTOR_CAPABILITY_UNSUPPORTED` 拒绝。
     - `(c)` 校验 `assertConnectorActionAllowed` 拒绝全部连接器的 `takeover_existing_session`、拒绝云端模型 `file_access`、拒绝未核实国产办公 Agent 派发、拒绝 `live` 模式下直接执行 `mock_passed` 能力；校验 `resolveTruthfulConnectionState` 覆盖全部 6 种如实徽章，且在 Runner 离线或 `mock_only` 下永不返回 `verified_ready` 或 `connected`。
     - `(d)` 校验 `SimulatedContractAdapter` 经 `AdapterContractGuard.wrapAdapter` 跑通完整 8 方法契约（`inspect → createSession(幂等) → resumeSession(未知 ID 拒绝) → streamEvents → requestApproval(422) → requestStop(在线确认 vs 离线保 stop_requested) → collectArtifacts → reconcileAfterCrash(断流保 outcome_unknown & safe_to_auto_retry=false)`）；叠加 `runManagedWorkspaceSmoke` 隔离目录真实文件写入与 `DomesticOfficeAgentAdapter` 默认 `403` 门禁。
     - `(e)` 调用真实 `@botcamp/oar-host` `probeLocalEnvironment` 并映射到如实徽章（详见第 3 节）。

2. **TypeScript 类型检查与 ESLint 静态检查**：
   ```bash
   PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
     npx tsc -p services/api/tsconfig.json --noEmit
   PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
     pnpm eslint services/api/src/bc-capabilities.ts tests/bc04-capabilities-and-adapter.test.ts
   ```
   - **实测结果**：两项均以退出码 `0` 通过（0 报错、0 警告）。

### 2.2 云端模型 SSE 流式契约验证（`#cloud-sse-e1`）

- **环境限制说明**：沙盒策略允许 `127.0.0.1` `listen`，但对出站 TCP `connect(127.0.0.1)` 返回 `EPERM`；因此按仓库测试规范通过 `CloudLlmDriver({ fetchImpl })` 注入进程内标准 `Response(ReadableStream<Uint8Array>)`（`content-type: text/event-stream`）验证真实流式状态机。
- **已验证行为（`E1`）**：
  - `openai_compatible`（`POST /v1/chat/completions`）：解析多帧 `data: {"choices":[{"delta":{"content":...}}]}` 至 `[DONE]`，并自动提取 ```` ```artifact:report.md ```` 产物块。
  - `anthropic_messages`（`POST /v1/messages`）：解析 `event: content_block_delta` / `text_delta` 增量流。
  - 中途取消：收到首帧后触发 `AbortController.abort()`，立即抛出 `CloudLlmAbortedError` 并停止读取。
  - 凭据脱敏：上游返回 `401 Unauthorized key sk-bc04-local-sse-secret-9876543210` 时，异常消息将明文密钥替换为 `[REDACTED_API_KEY]`。
  - SSRF 防护：请求 `http://169.254.169.254/latest/meta-data` 在发起请求前即被 `assertSafeProviderBaseUrl` 以 `400 SSRF_TARGET_BLOCKED` 拦截。

---

## 3. E2 真实本机 CLI 探测与受控执行尝试记录

### 3.1 `@botcamp/oar-host` 实时本机环境探针输出（`2026-12-05T20:33:29Z`）

执行命令：
```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  node -e 'import("./packages/oar-host/dist/index.js").then(async m => {
    const s1 = await m.probeLocalEnvironment({ runtimes: ["antigravity", "claude", "codex"], depth: "local", timeoutMs: 15000 });
    console.log("LOCAL:", JSON.stringify(s1, null, 2));
    const s2 = await m.probeLocalEnvironment({ runtimes: ["antigravity", "claude", "codex"], depth: "account", timeoutMs: 15000 });
    console.log("ACCOUNT:", JSON.stringify(s2, null, 2));
  })'
```

关键原始观测摘要：
- **`#e2-oar-antigravity-local`**（`oar-antigravity-local`）：
  - `agy --version` 返回 `1.5.21`，可执行路径 `/Users/johnnyliu/.local/bin/agy`。
  - `depth: "local"`（`2026-12-05T20:33:29.563Z`）：`installationProbeKind: "ok"`、`installationKind: "available"`、`installed: true`、`detectedVersion: "1.5.21"`、`authKind: "skipped"`（`depth`）。
  - `depth: "account"`（沙盒内 `2026-12-05T20:33:29.923Z`）：`authProbeKind: "ok"`、`authKind: "unknown"`、`authenticated: false`（`authDetail: "agy models ended without saying whether it is signed in"`——沙盒无外网与宿主配置目录访问权）。
  - 宿主非沙盒 Runner 观测（引用 `BC00` `2026-12-05T20:21:55Z`）：`depth: "account"` 返回 `state="available"`、`runtime_installed=true`、`authenticated=true`。
  - **沙盒内尝试最小受控实盘回合（`read_only_probe`，`0o555` 临时只读目录）**：
    ```bash
    # runLiveOarTurn({ runtimeFamily: "antigravity", prompt: "Reply with exactly: BC04_OK",
    #   launchConfig: { cwd: tmpDir(0o555), permissionProfile: "read_only_probe", requireOsReadOnlyCwd: true },
    #   timeoutMs: 10000 })
    ```
    实际输出（`2026-12-05T20:33:59Z`）：
    ```text
    LIVE_TURN_ERR: RequestError: Failed to start Antigravity: language server failed to start:
    open /Users/johnnyliu/.gemini/antigravity-cli/installation_id: operation not permitted;
    Descendant cleanup could not be verified: before_eof ps: read_failed (3 ms, EPERM)
    ```
    **沙盒判定（早期）**：沙盒内仅安装探测与凭据隔离为 `real_passed` (`E2`)，因沙盒 `EPERM` 阻断未升级执行态。
  - **非沙盒宿主 Runner 真实端到端交付实测（`2026-12-05T21:45:00Z`，引用 `docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner`）**：
    - 宿主 Runner：`dev_local_runner_01`（运行于沙盒外，连接 `http://127.0.0.1:4020/`），连接器 `oar-antigravity-local`，版本 `0.143.0 (antigravity/1.5.21)`，`authenticated=true`。
    - **Task 1 (`thr_dm_alice_agy`, `@agy_coder /task ...`)**：HTTP `201`，`t_accept = 360ms`，`t_complete = 25,667ms` (`25.67s`) —— 真实 `agy` CLI 子进程于受控隔离工作区（`0o555` / `read_only_probe`）运行，如实报告目录内容、零幻觉、干净退出。
    - **Task 2 (`thr_hq_supergroup`, `@agy_coder /task ...`)**：HTTP `201`，`t_accept = 456ms`，`t_complete ~19,000ms` (`19s`) —— 群聊协作任务真实执行完成并干净退出。
    - **诚实升级结果**：基于上述非沙盒宿主 Runner `E2` 实测证据，将 `oar-antigravity-local` 的 `session_modes.create_new_session`、`capabilities.launch`、`capabilities.completion_status`、`capabilities.file_access` 与 `capabilities.clean_exit` 升级为 `real_passed` (`E2`，`verified_version: "0.143.0 (antigravity/1.5.21)"`)，引用 `docs/botcamp/BC07/first-delivery-evidence.md#e2-live-runner`；未在本次专项验证的 `streaming_output`、`cancel`、`resume_or_query`、`background_execution` 仍诚实保持 `mock_passed` (`E1`)，`usage_reporting` 保持 `unverified` (`E0`)，`approval_request` 保持 `unsupported`。

- **`#e2-oar-claude-local`**（`oar-claude-local`）：
  - 沙盒内 `which claude` 返回未找到，OAR `orient()` 返回 `installationProbeKind: "failed"`（沙盒隔离）。
  - 宿主非沙盒 Runner 观测（引用 `BC00` `2026-12-05T20:21:38Z`）：检出 `claude/2.1.318 (Claude Code)` 已安装但 `authenticated=false`（`state="needs_login"`），实盘调用被门禁以 `409 CONNECTOR_NOT_VERIFIED` 阻断。
  - **诚实判定**：探针与未登录凭据隔离为 `real_passed` (`E2`)，其余执行态能力为 `mock_passed` (`E1`)，E2 阻塞于账号未登录（`BLK-02`）。

- **`#e2-oar-codex-local`**（`oar-codex-local`）：
  - `which codex` 无输出；`probeLocalEnvironment`（`2026-12-05T20:33:29.563Z`）返回 `installationProbeKind: "ok"`、`installationKind: "not_found"`、`installed: false`、`authSkippedBecause: "not_installed"`、`authenticated: false`。
  - **诚实判定**：缺失 CLI 负向探测为 `real_passed` (`E2`)，映射到 `not_installed` 徽章并阻断实盘执行；其余执行态能力为 `mock_passed` (`E1`)，E2 阻塞于未安装 CLI 与缺账号（`BLK-02`）。

### 3.2 上游 `@botiverse/oar@0.143.0` 拒绝选项核实记录（`#oar-refused-options`）

执行命令（`2026-12-05T20:34:28Z`）：检查 `defaultRuntimes.list()` 中 `antigravity`、`claude`、`codex` 的 `refusedSessionOptions`：
- **`antigravity`**：明确拒绝 `modelRequests`（无已验证用量/请求捕获）、`fork`、`endTurnProcessesOnAbort`、`mcpServerCredentials`（Antigravity 会话库会明文落盘 MCP 密钥）、`nativePermissions`、`userQuestions`、`disallowedTools`、`systemPrompt`。
- **`claude`**：明确拒绝 `endTurnProcessesOnAbort`、`nativePermissions`、`goals`、`sessionLogUpload`。
- **`codex`**：明确拒绝 `modelRequests`、`effortFallback`、`userConfiguration`、`sessionLogUpload`。

上述限制均已逐条映射至 `docs/botcamp/BC04/capabilities.json` 的对应能力单元格说明中，防止上层过度承诺。

---

## 4. E2 明确阻塞清单（缺少账号 / 资质 / 环境）

以下厂商或能力在满足唯一最小外部输入前**严禁**将矩阵状态升级为 `real_passed` (`E2`)，亦不得在 UI 展示 `verified_ready`：

| 阻塞编号 | 涉及连接器 | 当前最高证据 | 阻塞原因（实测核实） | 解锁所需的唯一最小外部输入 |
|---|---|---|---|---|
| **BLK-01** | `cloud-openai-compatible`、`cloud-anthropic-messages` | `E1`（进程内 SSE 流测试） | 缺少已获授权的外部供应商测试 API Key 与调用费用上限 | 提供至少一个获授权测试 API Key 与明确单次预算上限（且打通后仍仅标为通用模型 API，绝不冒充办公 Agent）。 |
| **BLK-02 (Claude)** | `oar-claude-local` | `E2` 探针 / `E1` 契约 | 宿主已装 `claude/2.1.318` 但 `authenticated=false`（`needs_login`） | 在测试机终端以合法订阅测试账号执行 `claude auth login`，再跑最小受控只读任务留存 E2 输出。 |
| **BLK-02 (Codex)** | `oar-codex-local` | `E2` 负向探针 / `E1` 契约 | 本机未安装 `codex` CLI（`not_found`）且无测试账号 | 在测试机安装官方 `codex` CLI 并完成 `codex login`，再执行最小受控任务留存 E2 输出。 |
| **BLK-03** | `workbuddy-office`、`qianwen-office`、`doubao-work`、`qianwen-office-desktop` | `E0`（仅 `pending_qualification` 骨架与拦截测试） | 缺少目标产品官方 OpenAPI / OAuth 规范、合作应用资质、客户端密钥与测试账号 | 取得各厂商最新官方开放平台文档、合法合作凭证与授权测试账号；未取得前保持 `unverified_product`，禁用逆向或规避授权方式。 |
| **ENV-SANDBOX-AGY（已由宿主 Runner 解决基础执行）** | `oar-antigravity-local`（基础交付已通过 `E2`；流式切片与中途取消待专项 `E2`） | `E2` 宿主真实交付（`launch` / `completion_status` / `file_access` / `clean_exit` / `credential_storage` / `create_new_session` 为 `real_passed`） | 非沙盒宿主 Runner `dev_local_runner_01` 已完成 2 次真实 `agy 1.5.21` 端到端交付（见 `BC07/first-delivery-evidence.md`）；仅沙盒内单测仍受 `EPERM` 限制，且 `streaming_output` 帧级采样与中途 `cancel` 尚未单独做宿主 E2 专项压测 | 如需进一步将 `oar-antigravity-local` 的 `streaming_output` 与 `cancel` 升级为 `real_passed`，在非沙盒宿主 Runner 补跑帧级增量捕获与中途取消专项实验；`usage_reporting` 因上游 OAR 0.143.0 拒绝 `modelRequests` 维持 `unverified`。 |
