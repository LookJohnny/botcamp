# TASK-V09-STEP4：本机 Runner 物理控制中心面板 & 供应商/Bot 一键连通自检

## 1. 背景与目标
对照 PRD v0.7 第 4、5、8、9.8 章的核心承诺：
- **用户对本机拥有最高物理控制权**：点击左下角 Runner 状态入口即可打开完整本机控制面板，实时查看在线状态、本机各 CLI 运行时健康度、活跃隔离工作区目录，并可一键执行**「暂停接单 / 恢复接单 / 立即物理急停全部执行子进程 / 重新探测本机 CLI 登录态」**；
- **连接前可验证、故障可定位**：配置云端大模型 API Key 或创建/查看任意 Bot 时，支持一键发起真实最小连通性测试（展示毫秒级延迟或脱敏诊断提示，绝不瞎猜可用）。

---

## 2. API 与 Runner 控制面双向闭环（`services/api` + `apps/runner`）

> **兼容性铁律**：严禁破坏 `tests/step4-runner-local-control.test.ts` 中对 `RunnerLocalControlPlane` 独立离线环回控制面的既有契约（包括 `active_polling_timers_count === 0` 及离线急停零网络依赖断言）！

1. **平台级 Runner 状态与控制路由（`services/api/src/platform-routes.ts` & `index.ts`）**：
   - `GET /v1/platform/runner/status`：
     - 返回当前本机 Runner 完整诊断快照：
       - `runner_online: boolean`
       - `device_id: string | null`
       - `paused: boolean`（合并服务端 `desired_paused` 与 Runner 上报的 `paused_locally`）
       - `last_heartbeat_at: string | null`
       - `active_workspace_roots: readonly string[]`
       - `active_jobs: readonly RunnerBotJobView[]`（当前处于 `queued | claimed | running | stop_requested` 的作业摘要）
       - `local_oar_runtimes: readonly ConnectionInspection[]`
   - `POST /v1/platform/runner/control`，请求体 `{ action: "pause" | "resume" | "emergency_stop" | "reprobe", reason?: string }`：
     - **`pause`**：将网关 Runner 控制状态置为 `paused = true`（此时 `/v1/runner/jobs/claim` 不再向 Runner 派发新作业，新排队的本地任务保持 `queued` 等待恢复），向待下发 Runner 控制信箱追加 `"pause"` 指令，并广播 `runner.status.updated` SSE 事件！
     - **`resume`**：将网关 Runner 控制状态置为 `paused = false`，向待下发 Runner 控制信箱追加 `"resume"` 指令，恢复 `/v1/runner/jobs/claim` 派单，并广播 `runner.status.updated` SSE 事件！
     - **`emergency_stop`**：
       1) 立即调用 `BotOrchestrator.emergencyStopAll(reason)`：取消所有正在进行的云端 SSE 流与所有处于 `queued / claimed / running` 的本地 `runner_bot_jobs`（包含主任务与 `depth = 1` 复核任务），将对应聊天气泡收敛为 `final`（追加 `_[已触发紧急停止]_`）、工作台任务收敛为 `stopped`；
       2) 向待下发 Runner 控制信箱追加 `"emergency_stop"` 指令，使在线 Runner 在毫秒级内立即中止所有活跃 `LocalBotJobWorker` 会话并调用 `controlPlane.triggerEmergencyStop(...)` 强杀本机子进程组；
       3) 广播 `runner.status.updated`、`workspace.task.updated` 与 `im.message.updated` SSE 事件，返回 `{ ok: true, action: "emergency_stop", stopped_job_count, stopped_cloud_count, runner_status }`！
     - **`reprobe`**：向待下发 Runner 控制信箱追加 `"reprobe"` 指令（请求 Runner 立即执行一次 `account` 深度探测并回传最新 `runtime_inspections`），返回 `{ ok: true, action: "reprobe", queued: runnerOnline }`。

2. **Runner 出站通道控制指令捎带同步（`apps/runner/src/bot-job-worker.ts` & `apps/runner/src/cli.ts`）**：
   - 在 `POST /v1/runner/heartbeat` 与 `POST /v1/runner/jobs/claim`（以及新增轻量 `POST /v1/runner/poll-control` 或合并在心跳/轮询响应中）返回 `control_directives: readonly ("pause" | "resume" | "emergency_stop" | "reprobe")[]`！
   - 在 `LocalBotJobWorker` 新增可选回调：
     - `onControlDirective?: (directive: "pause" | "resume" | "emergency_stop" | "reprobe") => Promise<void> | void`
     - 以及公开实例方法 `abortAllActiveJobs(reason?: string): number`（立即遍历触发当前 Worker 内所有活跃作业的 `AbortController.abort()`，确保正在跑的 `runLiveOarTurn` 在毫秒级内关闭会话终止子进程！）；
     - 注意：当 `isPaused() === true` 时，`LocalBotJobWorker` 虽不领取新任务，但仍可每 `800ms` 轻量调用 `/v1/runner/poll-control`（或在 `apps/runner/src/cli.ts` 中保持心跳上报 `paused_locally: true` 而不完全停死出站通道），这样用户在 Web UI 点击「恢复接单」或「重新探测」时，本机守护进程能在 `< 1s` 内自动恢复，无需人工去终端重启 Runner！

---

## 3. 供应商 API Key 与 Bot 一键连通自检路由（`services/api/src/platform-routes.ts`）

1. **云端模型供应商实测路由 `POST /v1/platform/ai/providers/:providerId/test`（同时支持 `POST /v1/platform/ai/providers/test` 免落库预检）**：
   - 支持已保存供应商按 `providerId` 读取已存密钥，也支持请求体覆盖 `{ protocol?, base_url?, default_model?, api_key? }`；
   - 若无有效 `api_key`，直接返回 `200 { ok: false, latency_ms: 0, state: "missing_api_key", summary: "尚未配置 API Key，请先填写密钥后再测试。" }`（不抛未捕获 500）；
   - 若有 `api_key`，通过 `CloudLlmDriver` 发起一次真实最小流式探测请求（`messages: [{ role: "user", content: "Ping. Reply with OK." }]`，超时上限 `10_000ms`），统计真实耗时 `latency_ms`：
     - 成功返回 `200 { ok: true, latency_ms, model, protocol, reply_preview, summary: "连接正常..." }`；
     - 失败返回 `200 { ok: false, latency_ms, model, protocol, summary: redactSensitiveDiagnostics(err.message) }`（**严禁在响应或日志中回显明文 API Key**！）。

2. **Bot 端到端健康自检路由 `POST /v1/platform/bots/:handle/test`**：
   - 若 `bot_engine === "cloud_api"`：调用其绑定的 `cloud_provider_id` + `cloud_model` 执行上述最小真实推理探测并返回 `{ ok, engine: "cloud_api", state, latency_ms, summary, action_hint }`；
   - 若 `bot_engine === "local_oar"`：检查当前本机 Runner 在线态及对应 `connector_id` 的实时 `ConnectionInspection`：
     - `runnerOnline === false` -> `ok: false, state: "device_offline", action_hint: "请启动本机 Runner 守护进程（pnpm start:runner）"`；
     - `inspection.state === "available"` -> `ok: true, state: "available", summary: "本机原生 CLI 已安装且完成认证就绪"`；
     - `inspection.state === "needs_login"` -> `ok: false, state: "needs_login", action_hint` 给出对应 CLI 登录指引（如 `claude auth login` / `agy login` 后点击「重新探测本机 CLI」）；
     - 其他状态如 `qualification_unsupported` / `disconnected` 同样给出诚实中文诊断与操作建议。

---

## 4. 前端交互升级（`apps/web/src/client/*`）

1. **本机 Runner 物理控制中心弹窗（`Modals.tsx` / `GlobalRail.tsx` / `App.tsx`）**：
   - 点击左下角 `[data-testid="runner-indicator"]` 打开完整的 **「🖥 本机 Runner 控制与运行时诊断中心」**（`data-testid="runner-control-modal"`）：
     - 顶部状态总览卡：显示在线徽章（`🟢 在线接单中` / `⏸ 本机已暂停接单` / `⚪ 离线未连接`）、设备 ID、最近心跳时间；
     - **物理控制三键区**（单行 `nowrap`）：
       1) `data-testid="runner-toggle-pause-btn"`：`⏸ 暂停接单` / `▶️ 恢复接单`；
       2) `data-testid="runner-emergency-stop-btn"`：`🛑 立即物理急停`（醒目危险色按钮，一键强杀活跃作业并同步提示停止数量）；
       3) `data-testid="runner-reprobe-btn"`：`🔄 重新探测 CLI`；
     - **本机运行时健康矩阵**：逐行展示 `Antigravity`、`Claude Code`、`Codex` 的版本号、真实状态胶囊（`available` / `needs_login` / `qualification_unsupported`）、工作区隔离边界说明与未登录时的终端引导命令；
     - **当前活跃工作区任务列表**：实时展示 `active_jobs` / `active_workspace_roots`（空闲时显示 `"当前无活跃本地执行进程，CPU 零空转待命中"`）。
   - 监听 `runner.status.updated` SSE 事件实时刷新左下角指示灯（暂停态显示琥珀色提示）与控制面板数据！
2. **供应商与 Bot 一键连通自检按钮（`DirectoryStage.tsx` / `InspectorDrawer.tsx` / `Modals.tsx`）**：
   - 在「人脉 & Bot → 云端模型网关配置」卡片及弹窗中新增 **`⚡ 测试连通性`** 按钮（`data-testid="test-provider-btn"`），点击后内联展示实测延迟与结果摘要；
   - 在右侧 Bot 主页抽屉（`InspectorDrawer.tsx`）与 Bot 卡片中新增 **`🩺 连通自检`** 按钮（`data-testid="test-bot-btn"`），点击后直接显示实测状态与下一步引导建议。

---

## 5. 自动化测试与门禁要求

新增集成测试 `tests/v09-step4-runner-control-and-self-test.test.ts`，覆盖并断言：
1. **Web 控制面板 `pause → resume` 全闭环**：
   - 调用 `POST /v1/platform/runner/control` `{ action: "pause" }` 后，验证新下发的本地 Bot 任务保持 `queued`、`LocalBotJobWorker.pollOnce()` 不领取新任务且通过控制指令同步进入暂停态；
   - 调用 `{ action: "resume" }` 后，验证 Worker 自动同步恢复并立即领取执行刚才排队的任务！
2. **一键 `emergency_stop` 物理急停闭环（`< 1.5s` 双杀活跃本地 OAR + 云端 SSE）**：
   - 同时启动一个阻塞中的本地 OAR 任务与一个慢速云端 SSE 流；
   - 调用 `POST /v1/platform/runner/control` `{ action: "emergency_stop" }`：验证 `< 1.5s` 内两者 `AbortSignal` 全部触发中止、所有在途任务状态收敛为 `stopped`、聊天气泡收敛为 `final`、且本地子进程组监督器同步收到急停指令！
3. **`reprobe` 重探测指令下发与状态刷新闭环**。
4. **供应商 API Key 与 Bot 一键连通自检（含明文密钥零泄露断言）**：
   - 缺 Key、鉴权报错（模拟上游返回含 `sk-secret-xyz` 的错误报文，验证响应中密钥被 100% 脱敏掩码！）、连通成功（返回真实 `latency_ms` 与 `reply_preview`），以及 `local_oar` Bot 在离线 / `needs_login` / `available` 三种状态下的精准诊断。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `vite build`），确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
