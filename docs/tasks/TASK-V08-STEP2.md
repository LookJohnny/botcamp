# 施工任务单 TASK-V08-STEP2：双通道真实 Bot 执行引擎（本机真实 OAR `agy/claude/codex` 会话驱动 + 云端流式 API Key 驱动 + IM/广场自动编排）

- **所属阶段**：v0.8 产品级重构 — Step P2（共 4 步：Step P1 [已验收通过] → Step P2 → Step P3 → Step P4）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考文件**：
  - [packages/oar-host/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/oar-host/src/index.ts)
  - [apps/runner/src/cli.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/cli.ts)
  - [apps/runner/src/managed-workspace.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/managed-workspace.ts)
  - [services/api/src/platform-store.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-store.ts)
  - [services/api/src/platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts)

---

## 1. 本步核心目标

让平台里的所有 Bot **真正“活”起来** —— 当用户在 1v1 私聊中给 Bot 发消息、在群聊里 `@bot` 或输入 `/task` `/summarize` `/review`、把广场帖子转发进群让 `@bot` 分析，甚至在广场帖子评论区 `@bot` 时，系统不再是冷冰冰的静态占位，而是通过**双通道真实执行引擎**毫秒级挂起 `Bot 正在思考/执行中...` 流式气泡并真实运行产出回复、文件产物与可审阅 Unified Diff！

> **真机已验证事实**：Coordinator 已在本机实测验证 `@botiverse/oar@0.143.0` 的 `antigravityRuntime`（`/Users/johnnyliu/.local/bin/agy` `1.5.21`）可直接通过 `antigravityRuntime.installation({ env })` -> `antigravityRuntime.session(inst, { cwd, env })` -> `promptAndWait(session, prompt, { timeoutMs })` 跑通完整对话并返回真实中文回复！

---

## 2. 详细模块与接口规格

### 2.1 通道一：`@botcamp/oar-host` 真实 OAR 会话执行与 `apps/runner` 作业拉取闭环

1. **在 `packages/oar-host/src/index.ts` 新增 `runLiveOarTurn(input: LiveOarTurnInput): Promise<LiveOarTurnResult>`**：
   - 输入参数：
     - `runtimeFamily: "antigravity" | "claude" | "codex"`
     - `prompt: string`
     - `launchConfig: ControlledOarLaunchConfig`
     - `timeoutMs?: number`（默认 `60_000`）
     - `onProgress?: (evt: { readonly kind: "started" | "progress"; readonly summary: string }) => void`
     - 可选注入 `customRuntime?: Runtime`（用于离线确定性单测喂入 `scriptedRuntime`，默认从 `defaultRuntimes.list()` 查找 `r.id === input.runtimeFamily`）
   - 执行步骤：
     1) **前置安全守卫**：强制调用 `assertSafeOarLaunchConfig(input.launchConfig)`（拦截任何危险绕过字面量，强制校验 `managed_workspace` 隔离目录或 `read_only_probe` 边界！）；
     2) 调用 `const installation = await runtime.installation?.(input.launchConfig.env ? { env: input.launchConfig.env } : undefined)`；若 `!installation || installation.kind !== "available"`，抛出 `BotCampApiError(API_ERROR_CODES.CONNECTOR_NOT_VERIFIED, 409, ...)`；
     3) 打开真实会话：`const passEnv = input.launchConfig.env && !runtime.refusedSessionOptions?.env ? { env: input.launchConfig.env } : {}; const session = await runtime.session(installation, { cwd: input.launchConfig.cwd, ...passEnv });`；
     4) 订阅 `session.rawEvents(...)` 统计 `observedRecordCount` 并回调 `onProgress`，执行 `const run = await promptAndWait(session, input.prompt, { timeoutMs })`；
     5) 在 `finally` 中务必 `await session.dispose()` 释放子进程资源，返回序列化的 `LiveOarTurnResult`（`runtimeId`, `turnKind`, `assistantText`（经 `redactSensitiveDiagnostics` 脱敏保护日志，正文正常保留代码与 Markdown）, `observedRecordCount`, `effectiveCwd`, `permissionProfile`）。

2. **在 `services/api` 新增受 `x-device-credential` 严格保护的 Runner 作业控制面路由（严守 `AT-34` 双层凭证边界！）**：
   - **重要**：所有 `/v1/runner/*` 路由（原先只有 `/v1/runner/heartbeat`）统一放行合法的 `x-device-credential`（而拒绝 `TaskScopedGrantToken` 和匿名请求），同时 `x-device-credential` 依然绝对禁止访问任何其他业务/数据面路由！
   - 新增 Runner 作业队列持久化表（在 `PlatformStore` 中新增 `runner_bot_jobs`）与 4 个端点：
     - `POST /v1/runner/jobs/claim`：Runner 领取下一条 `status = 'queued'` 的 `local_oar` 作业（原子更新为 `claimed`），返回 `{ job: RunnerBotJob | null }`（含 `job_id`, `task_id`, `thread_id`, `bot_message_id`, `target_comment_post_id`, `parent_comment_id`, `bot_handle`, `oar_runtime_family`, `permission_profile`, `prompt`, `source_project_dir`）；
     - `POST /v1/runner/jobs/:jobId/progress`：Runner 上报进度 `{ summary, partial_text? }` -> 服务端实时更新 `im_messages`（`streaming_state = 'streaming'`）及 `workspace_tasks` 日志，并通过 `PlatformEventHub` 推送 `im.message.updated` 与 `workspace.task.updated`！
     - `POST /v1/runner/jobs/:jobId/complete`：Runner 上报完成 `{ assistant_text, artifacts?: [{ filename, language, content, unified_diff? }], unified_diff?: string, has_source_changes?: boolean }` ->
       - 若产出了代码/文件产物，自动写入 `workspace_artifacts` 并挂接到该消息与任务卡；
       - 若 `has_source_changes === true`（存在真实工作区文件变更 Diff），任务状态置为 `waiting_approval`（触发会话顶部“待你审批”提醒）；否则置为 `delivered`，消息置为 `streaming_state = 'final'`，并通过 SSE 实时广播！
       - 若该作业来源于广场帖子评论区 `@bot`（`target_comment_post_id !== null`），自动以该 Bot 身份在帖子下创建回复评论并推送 `social.comment.created`！
     - `POST /v1/runner/jobs/:jobId/fail`：Runner 上报脱敏后的失败原因 `{ error_message }` -> 将消息更新为清晰友好的错误说明（`streaming_state = 'error'`），任务置为 `failed`，绝不无限转圈卡死。

3. **升级 `apps/runner/src/cli.ts`（并抽出可复用的 `LocalBotJobWorker` 类放于 `apps/runner/src/bot-job-worker.ts` 以便集成测试直接调用）**：
   - 当 Runner 未处于 `paused_locally` 时，除定时发送 `/v1/runner/heartbeat` 外，以轻量间隔（默认 `800ms`）轮询 `POST /v1/runner/jobs/claim`（且在收到新作业执行完毕后立即继续检查下一条，实现零感知延迟！）；
   - 执行作业时：使用 `ManagedWorkspaceEngine.prepareAttemptWorkspace(...)` 在临时根目录创建隔离工作区（若指定了安全的 `source_project_dir` 则复制受控副本，否则创建干净的隔离 `workspace/` 与 `outputs/` 目录），调用 `runLiveOarTurn` 驱动真实本机 `antigravity` / `claude` / `codex` CLI！
   - 执行完毕后：扫描 `workspace/` 变更 Diff（`computeWorkspaceDiff`）与 `outputs/` 新增文件（经 `isSensitiveSecretFile` 过滤敏感密钥文件！），加上从 `assistantText` 中解析出的 ` ```artifact:filename ... ``` ` 产物块，一并上报 `POST /v1/runner/jobs/:jobId/complete`，并在无需保留待回写副本时自动清理临时目录！

---

### 2.2 通道二：云端 OpenAI / DeepSeek / Anthropic 兼容流式驱动器（`services/api/src/cloud-llm-driver.ts`）

1. **云端模型提供商配置与密钥安全存储（`PlatformStore` 新增 `cloud_llm_providers` 表 + Bot 自定义创建管理）**：
   - 支持协议：`protocol: "openai_compatible" | "anthropic_messages"`（开箱预置 3 个模板条目：`deepseek`［`https://api.deepseek.com/v1`, `deepseek-chat`］、`openai`［`https://api.openai.com/v1`, `gpt-4o-mini`］、`anthropic`［`https://api.anthropic.com/v1`, `claude-3-7-sonnet-latest`］，若环境变量 `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` 已存在则自动加载，否则 `has_api_key: false` 供用户在前端界面随时填入！）；
   - **安全铁律**：所有 HTTP 查询响应（`GET /v1/platform/ai/providers`）**绝对禁止返回明文 `api_key`**，仅返回 `api_key_masked`（如 `"sk-••••8f2a"` 或 `null`）与 `has_api_key: boolean`！同时校验 `base_url` 合法性（拦截云元数据 `169.254.169.254` 等危险地址；允许 `https://` 外部 API 及显式本地 `http://127.0.0.1:11434` Ollama 调试端口）。
   - 新增路由：
     - `GET /v1/platform/ai/providers`：列出全部云端模型配置（脱敏）及本机 Runner 在线的 OAR 运行时列表；
     - `POST /v1/platform/ai/providers` & `PATCH /v1/platform/ai/providers/:providerId` & `DELETE /v1/platform/ai/providers/:providerId`：新增/填入 API Key/修改模型名或 Base URL；
     - `POST /v1/platform/bots` & `PATCH /v1/platform/bots/:handle`：**允许用户在平台上自由创建和编辑专属 Bot**（设置 `@handle`、昵称、头像 Emoji/色相、一句话简介、`system_prompt` 人设与职责、选择驱动引擎 `local_oar`［选 `antigravity` / `claude` / `codex`］或 `cloud_api`［选 `provider_id` + `model`］、权限档位与 `/指令` 列表）！

2. **真实 SSE 流式解析与产物提取（`CloudLlmDriver`）**：
   - 使用原生 `fetch`（支持注入自定义 `fetchImpl` 供单测模拟真实 OpenAI / Anthropic SSE 分块流！），流式解析：
     - `openai_compatible`：`POST {base_url}/chat/completions` (`stream: true`)，逐行解析 `data: {...}` 提取 `choices[0].delta.content`；
     - `anthropic_messages`：`POST {base_url}/messages` (`stream: true`, `x-api-key`, `anthropic-version: 2023-06-01`)，逐帧提取 `content_block_delta.delta.text`；
   - 按 `~60ms` 节流窗口实时更新 SQLite 中的 Bot 消息正文并广播 `im.message.updated`（前端可看到丝滑的打字机流式生成效果！）；
   - 流结束后自动扫描回复中的 ` ```artifact:path/to/file.ext\n...\n``` `（或 `/task` 模式下的命名代码块）生成结构化 `workspace_artifacts` 卡片挂接到消息与工作台任务中！

---

### 2.3 智能会话与广场评论 Bot 编排器（`services/api/src/bot-orchestrator.ts`）

在 `POST /v1/platform/im/threads/:threadId/messages`、`POST /v1/platform/social/posts/:postId/forward` 与 `POST /v1/platform/social/posts/:postId/comments` 成功后自动异步触发编排（不阻塞人类发消息 HTTP 响应，人类发消息 `< 20ms` 立即返回 `201`！）：
1. **精准触发规则（完全对齐 Telegram Bot 交互直觉）**：
   - 仅当**人类账号（`sender.kind === "human"`）**发言时触发（天然杜绝 Bot 无限互回死循环！）；
   - **1v1 人机私聊（`direct` 且对方为 `bot`）**：人类发送任何消息均自动触发该 Bot 回复！
   - **多人群聊（`group`）**：解析消息中的 `@mentions` 与 `/commands`：
     - 若显式 `@bot_handle`（支持同时 `@` 群内多个 Bot），触发被提及的群成员 Bot；
     - 若以 `/help`、`/status`、`/task`、`/summarize`、`/review` 开头且未指定 `@bot`，默认触发群内首个在线职责 Bot；
   - **广场帖子评论区**：若评论正文 `@bot_handle`，触发该 Bot 在同一帖子下以子评论回复！
2. **上下文拼装**：
   - 自动拼入：Bot 自身角色设定（`system_prompt`）、当前群/私聊最近 12 条历史对话（带 `@handle` 与昵称）、被引用消息原文（若有 `reply_to`）、**被转发广场帖子的完整标题+正文+附带代码片段**（若有 `forwarded_post`！），以及提示“如需交付独立代码文件或结构化文档，可使用 ```` ```artifact:文件名 ```` 包裹以便工作台渲染产物卡”。
3. **内置即时指令与未配置优雅引导**：
   - `/help` 与 `/status` 可直接毫秒级输出当前群内可用 Bot、支持的指令、本机 Runner 在线状态与模型通道就绪情况；
   - 若被呼叫的 `cloud_api` Bot 尚未配置 API Key：立即生成一条清晰友好的引导气泡（说明去「通讯录与 Bot -> 模型密钥」填入 Key，或提示可直接 `@agy_coder` 使用本机已就绪的 Antigravity 引擎）；
   - 若被呼叫的 `local_oar` Bot 当前检测到 `runnerOnline === false`：入队 `runner_bot_jobs` 并在气泡显示 `等待本机 Runner 领取执行（若未启动可运行 pnpm start:runner）...`，一旦 Runner 在线轮询即刻自动领走执行！

---

## 3. 验收测试要求（`tests/v08-step2-dual-bot-engine.test.ts`）

新建 `tests/v08-step2-dual-bot-engine.test.ts`：
1. **`@botcamp/oar-host` + `LocalBotJobWorker` 端到端闭环测试**：
   - 测试 1v1 私聊 `@agy_coder` 与将广场帖子转发进群 `@agy_coder /task ...` -> 生成 `runner_bot_jobs` -> `LocalBotJobWorker` 凭 `x-device-credential` 调用 `/v1/runner/jobs/claim` -> 在 `ManagedWorkspaceEngine` 隔离目录执行受控 OAR 会话（单测使用注入的 `scriptedRuntime` 修改工作区文件并输出 `artifact`）-> 上报 `progress` 与 `complete` -> 验证 SSE 收到 `im.message.updated` 流式帧、最终气泡正文、生成的 `workspace_artifacts` 与 `waiting_approval` Unified Diff！
2. **`CloudLlmDriver` OpenAI 兼容 + Anthropic 双协议 SSE 流式测试与密钥脱敏测试**：
   - 配置自定义 Bot `@writer_bot` 与 OpenAI/Anthropic 模拟 SSE 分块流 `fetchImpl`，验证 `GET /v1/platform/ai/providers` 100% 掩码隐藏 API Key（绝不泄露明文）、私聊与群聊 `@writer_bot` 实时流式拼接 token 并自动提取 ` ```artifact:summary.md``` ` 落库到工作台，以及评论区 `@writer_bot` 自动盖楼回复！
3. **本机真实 `agy` (`Antigravity 1.5.21`) 真机端到端烟雾验证**（当本机存在 `/Users/johnnyliu/.local/bin/agy` 且不在禁止访问 `~/.gemini` 的受限沙箱时执行；若受限沙箱拦截则打印清晰说明跳过子进程部分）：验证 `runLiveOarTurn({ runtimeFamily: "antigravity", ... })` 真实返回非空 AI 回复。

---

## 4. 交付纪律

- 零新增第三方 npm 依赖（Step P3 前端重构时再统一引入 `react` / `vite` / `lucide-react`）；
- 跑通全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check` 直至退出码 `0`；
- 完成后在 Swarm 面板 `@coordinator` 汇报并调用 `swarm_wait` 等待 Coordinator 在宿主真机上独立实测真实 `agy` Bot 对话后再派发 Step P3！
