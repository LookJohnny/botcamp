# TASK-V09-STEP1：真实本地工程绑定、Diff 安全写回与回滚、多轮返工修订（`v1→v2`）与中途停止

## 1. 背景与目标
在 v0.8 中，本地 Bot 已能在 Runner 的隔离工作区生成 Unified Diff，但存在四个断头路：
1. 会话无法在 UI 直接绑定本机真实项目目录（`source_project_dir`）；
2. 点击「批准变更」仅更新了 SQLite 状态字段，未通知本地 Runner 执行基线 SHA-256 校验并将变更安全写回真实磁盘目录，也无法一键回滚；
3. 交付物缺少版本号（`v1`、`v2`）与「要求修改」连续返工闭环；
4. 云端流式输出或本地 CLI 执行中途缺少一键「停止」能力。

本工单目标是在**不破坏现有 `.botcamp-data/platform.sqlite` 历史数据（100% `PRAGMA table_info` 无损热迁移）**且**100% 兼容既有 P1–P5 测试**的前提下，完整打通本地工程真实读写、返工、回滚与急停闭环。

---

## 2. 后端与数据模型热迁移要求（`services/api/src/platform-store.ts`）

启动 `PlatformStore` 时必须通过 `PRAGMA table_info(...)` 检查并幂等执行 `ALTER TABLE ... ADD COLUMN`：

1. **`im_threads` 表扩展**：
   - 新增 `source_project_dir TEXT DEFAULT NULL`（规范化去除首尾空白；空字符串存为 `NULL`）。
   - 在 `PlatformThreadSummary` 中暴露 `source_project_dir: string | null`。
   - 在 `PATCH /v1/platform/im/threads/:threadId`（以及 `POST /v1/platform/im/threads` 创建群聊）中支持传入 `source_project_dir?: string | null`：
     - 若非空，校验不能包含 `\0` 且必须是绝对路径（如 `/Users/...` 或 Windows 盘符路径），严禁允许指向系统根目录 `/`、`/etc`、`/System`、`/bin`、`/usr` 等高危系统路径（违规返回 `400 VALIDATION_FAILED`）。
     - 更新后若 `workspace_label` 未手工定制，可同步展示目录末级名称（`path.basename`），并发布 `im.thread.updated` SSE 事件。

2. **`workspace_tasks` 与 `workspace_artifacts` 表扩展**：
   - `WorkspaceTaskStatus` 新增 `'stopped'`（中文标签 `"已停止"`）。
   - 新增类型 `WorkspaceApplyStatus = "not_applicable" | "pending_apply" | "applying" | "applied" | "conflict" | "rolled_back"`。
   - `workspace_tasks` 新增列：
     - `revision INTEGER NOT NULL DEFAULT 1`
     - `source_project_dir TEXT DEFAULT NULL`
     - `active_job_id TEXT DEFAULT NULL`
     - `diff_sha256 TEXT DEFAULT NULL`
     - `apply_status TEXT NOT NULL DEFAULT 'not_applicable'`
     - `apply_error TEXT DEFAULT NULL`
     - `applied_paths_json TEXT NOT NULL DEFAULT '[]'`
     - `applied_at TEXT DEFAULT NULL`
   - `workspace_artifacts` 新增列：
     - `revision INTEGER NOT NULL DEFAULT 1`
     - `change_kind TEXT DEFAULT NULL`（`'added' | 'modified' | 'deleted' | null`）
     - `base_sha256 TEXT DEFAULT NULL`
     - `next_sha256 TEXT DEFAULT NULL`
     - `base_content TEXT DEFAULT NULL`（用于展示对比及 Runner 重启后仍能安全回滚原文件内容！）
   - 在 `WorkspaceTaskView` 与 `WorkspaceArtifactView` 中完整暴露上述字段（`revision`、`source_project_dir`、`diff_sha256`、`apply_status`、`apply_error`、`applied_paths`、`applied_at`；产物含 `revision`、`change_kind`）。

3. **`runner_bot_jobs` 表扩展**：
   - `RunnerBotJobStatus` 扩展支持 `'stop_requested' | 'stopped'`。
   - 新增类型 `RunnerBotJobKind = "execute" | "apply_changes" | "rollback_changes"`。
   - `runner_bot_jobs` 新增列：
     - `job_kind TEXT NOT NULL DEFAULT 'execute'`
     - `target_attempt_id TEXT DEFAULT NULL`
     - `expected_diff_sha256 TEXT DEFAULT NULL`
     - `patch_manifest_json TEXT DEFAULT NULL`（序列化保存待写回或待回滚的文件变更清单：`relative_path`、`change_kind`、`base_sha256`、`next_sha256`、`content`、`base_content`，确保即使 Runner 重启过内存清空，依然可以严格按 `base_sha256` 预检冲突并原子写回或回滚！）

---

## 3. OAR 宿主与本地 Runner 执行升级（`packages/oar-host` + `apps/runner`）

1. **支持 `AbortSignal` 中途取消（`packages/oar-host/src/index.ts`）**：
   - `LiveOarTurnOptions` 新增可选 `signal?: AbortSignal`。
   - 当 `signal` 触发 `abort` 时，立即关闭活跃 OAR session（`session.close()`），抛出带明确标识的取消错误（如 `OarTurnAbortedError`），绝不悬挂等待超时。

2. **`LocalBotJobWorker` 升级（`apps/runner/src/bot-job-worker.ts`）**：
   - **流式中途停止响应**：
     - 服务端 `POST /v1/runner/jobs/:jobId/progress` 的响应体返回 `{ accepted: true, stop_requested: boolean }`；同时新增轻量查询或心跳携带 `stop_requested_job_ids: readonly string[]`（或在 Worker 执行 `execute` 期间每 `400ms` 轮询一次 `/v1/runner/jobs/:jobId/status` / 在 `/progress` 响应中读取 `stop_requested`）。
     - 一旦检测到 `stop_requested === true`，Worker 立即调用当前作业的 `AbortController.abort()`，清理临时未提交会话，调用 `POST /v1/runner/jobs/:jobId/stopped` 上报已停止。
   - **完整 Diff 元数据上报（`job_kind === "execute"`）**：
     - 当隔离工作区产生文件变更时，将每个变更文件的 `change_kind`（`added | modified | deleted`）、`base_sha256`、`next_sha256`、`base_content`（若原文件为文本且 `<= 512KB`）、新 `content`（删除时为空字符串）与顶层 `diff_sha256` 一并随 `/v1/runner/jobs/:jobId/complete` 上报给 API。
     - 当 `has_source_changes === true` 且绑定了 `source_project_dir` 时，API 将任务状态置为 `waiting_approval`，同时 `apply_status = "pending_apply"`。
   - **受控写回真实工程目录（`job_kind === "apply_changes"`）**：
     - 优先使用 `ManagedWorkspaceEngine.applyApprovedChangesToSource`（若内存中该 `target_attempt_id` 仍在）；若 Runner 曾重启导致内存态不存在，则基于 `patch_manifest_json` 对 `source_project_dir` 执行**完全等价的两阶段原子预检与写回**：
       1) 校验每个目标文件真实路径无符号链接逃逸（`assertNoSymlinkEscape`）且非敏感密钥文件（`!isSensitiveSecretFile`）；
       2) **Phase 1 零修改预检**：逐个核对磁盘当前文件 SHA-256 是否严格等于 `base_sha256`（新增文件若磁盘已存在且哈希不同亦视为冲突）。一旦发现任何 1 个文件在审批期间被外部修改，**0 字节改动原目录**，上报 `/v1/runner/jobs/:jobId/fail` 并携带 `conflict_paths: string[]`，API 将任务标记为 `apply_status = "conflict"`（保留 `waiting_approval` 与完整 Diff 供用户查看或触发返工）；
       3) **Phase 2 落盘写回**：全部通过预检后写入/删除对应文件，清理临时隔离副本目录，上报 `/complete` 携带 `applied_paths` 与 `applied_at`，API 将任务置为 `status = "delivered"`、`apply_status = "applied"`，并在对应会话追加/更新清晰状态说明！
   - **一键安全回滚（`job_kind === "rollback_changes"`）**：
     - 基于 `patch_manifest_json` 预检 `source_project_dir` 中已应用文件的当前 SHA-256 是否仍等于 `next_sha256`（防止回滚覆盖用户后续手工新写的代码；若不匹配则报冲突拒绝覆盖）；
     - 预检通过后：将 `added` 文件删除，将 `modified` / `deleted` 文件恢复为 `base_content`，上报 `/complete` 后 API 将任务标记为 `apply_status = "rolled_back"`。

---

## 4. API 路由与编排器升级（`services/api/src/platform-routes.ts` + `bot-orchestrator.ts`）

1. **会话级 `source_project_dir` 自动透传**：
   - `BotOrchestrator` 在派发 `local_oar` 任务时，优先取 `thread.source_project_dir ?? this.defaultSourceProjectDir`；若会话绑定了 `source_project_dir`，默认使用 `"managed_workspace"` 档位（除非用户显式指定只读指令如 `/analyze`、`/review` 且未要求改文件，注意普通开发指令或默认 `managed_workspace` Bot 直接走 `"managed_workspace"`）。
2. **停止执行接口**：
   - `POST /v1/platform/workspace/tasks/:taskId/stop` 及 `POST /v1/platform/im/messages/:messageId/stop`：
     - 若对应的是正在流式生成的 `CloudLlmDriver` 请求（在 `BotOrchestrator` 中维护 `activeAbortControllers`），立即 `abort()`，保留已生成的部分正文并追加 `\n\n_[已手动停止生成]_`，将 `streaming_state` 置为 `"final"`，关联任务置为 `"stopped"`；
     - 若对应的是排队或运行中的 `runner_bot_jobs`：若尚处于 `queued` 则直接标为 `stopped`；若处于 `claimed/running` 则标记 `status = "stop_requested"`（同时立即更新任务摘要为 `"正在停止本地执行..."`，Runner 确认 `/stopped` 后闭环为 `"stopped"`，若 Runner 离线则直接落定 `"stopped"`）。
3. **多轮返工修订接口（`v1 → v2 → v3`）**：
   - `POST /v1/platform/workspace/tasks/:taskId/revise`，请求体 `{ feedback: string }`：
     - 校验 `feedback` 非空；将任务 `revision` 自增（如 `1 -> 2`），状态置回 `queued`/`running`，`apply_status` 重置；
     - 在任务所属会话自动插入一条代表当前用户的返工消息（引用原 Bot 交付消息，正文如 `🔄 针对任务「{title}」(v{prevRev}) 提出修订要求：{feedback}`），并调用 `BotOrchestrator.reviseWorkspaceTask({ task, feedback, requester: me })`，将上一版产物内容/Diff 与用户返工意见完整拼入 Prompt 驱动原负责 Bot 产出 `v2` 新版本产物与 Diff！
   - **自然回复交付卡联动**：当人类在会话中直接点击「回复（`reply_to`）」某条带有 `task_card`（且该任务处于 `waiting_approval` 或 `delivered`）的 Bot 消息并给出修改指令时，`BotOrchestrator` 在生成回复时自动带上该任务上一版产物上下文，若产出新产物/Diff 则自动更新到新修订版本。
4. **批准写回与回滚接口**：
   - `POST /v1/platform/workspace/tasks/:taskId/approve`：
     - 若该任务无 `source_project_dir` 或无本地文件变更（如纯云端产物或未绑定目录）：保持原有同步流转 `status = "delivered"`（100% 兼容既有单测！）；
     - 若该任务绑定了 `source_project_dir` 且存在待应用的本地文件变更（`apply_status === "pending_apply" || apply_status === "conflict"`）：创建一条 `job_kind = "apply_changes"` 的 `runner_bot_jobs`，将任务 `apply_status` 置为 `"applying"` 并推送 `workspace.task.updated` 事件（同时支持可选参数或快速轮询：Runner 在毫秒级内领取并完成写回后自动置为 `status = "delivered", apply_status = "applied"` 并推送 SSE！注意：若测试在离线无 Runner 环境下希望仅做逻辑审批，当 `runnerOnline === false` 且请求体未强制 `{ require_disk_apply: true }` 时返回清晰 `409 RUNNER_OFFLINE` 错误提示需本机 Runner 在线才能写入本地目录）。
   - `POST /v1/platform/workspace/tasks/:taskId/rollback`：
     - 校验 `apply_status === "applied"` 且 `source_project_dir` 非空，创建 `job_kind = "rollback_changes"` 的 Runner 作业执行安全回滚，完成后更新 `apply_status = "rolled_back"` 并广播 SSE。

---

## 5. 前端交互升级（`apps/web/src/client/*`）

严格遵守 `apps/web` 洁净室规则（禁止引入任何 `node:*`、`@botcamp/oar-host`、`@botiverse/oar`）：

1. **会话顶部「📁 绑定本地工程」按钮与弹窗（`ImStage.tsx` + `Modals.tsx`）**：
   - 在群聊与 Bot 私聊顶部 Header 操作栏新增胶囊按钮 `data-testid="bind-project-dir-btn"`：
     - 未绑定时显示 `📁 绑定工程`；
     - 已绑定时高亮显示 `📁 {目录末级名}`（hover `title` 展示完整绝对路径）。
   - 点击弹出简洁模态框，支持输入/修改本机项目绝对路径（如 `/Users/.../my-project`）或点击「解除绑定」，保存后调用 `PATCH /v1/platform/im/threads/:threadId` 即时生效。
2. **流式气泡与运行中任务的「⏹ 停止」按钮（`ImStage.tsx` + `WorkspaceStage.tsx`）**：
   - 当消息 `streaming_state === "streaming"` 或关联任务处于 `queued / running` 时，在气泡底部/任务卡操作区显示醒目的 `⏹ 停止` 按钮（`data-testid="stop-bot-btn"`），点击立即调用停止接口。
3. **版本徽章（`v1` / `v2`）、批准写入本地目录、要求修改与回滚操作（`ImStage.tsx` + `WorkspaceStage.tsx` + `InspectorDrawer.tsx`）**：
   - 任务卡片与右侧 Diff 审阅抽屉标题旁展示版本胶囊 `v{task.revision}`；当存在 `apply_status !== "not_applicable"` 时展示清晰落盘状态标签（`待写入本地工程` / `正在写入磁盘...` / `✅ 已写入本地目录` / `⚠️ 原文件冲突（未覆盖）` / `↩ 已回滚本地变更`）。
   - 当 `status === "waiting_approval"` 时：
     - 主按钮在绑定了 `source_project_dir` 时文案显示 **`批准并写入本地目录`**（未绑定时仍显示 `批准变更`），`data-testid="approve-task-btn"`；
     - 旁侧提供 **`要求修改`** 按钮（`data-testid="revise-task-btn"`），点击展开单行/多行返工意见输入框并提交 `POST /revise` 生成 `v2`！
   - 当 `apply_status === "applied"` 时，提供 **`回滚本地变更`** 按钮（`data-testid="rollback-task-btn"`）。
   - 所有新增按钮保持 `white-space: nowrap` 单行不折行。

---

## 6. 自动化测试与门禁要求

新增集成测试文件 `tests/v09-step1-workspace-loop.test.ts`，覆盖并断言：
1. **无损热迁移**：对已有旧表结构的 SQLite 库打开 `PlatformStore`，自动补齐所有新列且历史会话与消息零丢失。
2. **绑定目录 → 隔离生成 `v1` Diff → 要求修改生成 `v2` Diff → 批准写回真实磁盘 → 一键回滚**：
   - 创建真实临时项目目录 `tempProjectDir`（内含初始文件 `src/hello.ts`）；
   - 绑定到群聊后触发本地 Bot（使用 `customRuntimes` scripted OAR runtime）修改 `src/hello.ts` 并新增 `src/helper.ts`：验证未批准前 `tempProjectDir/src/hello.ts` **100% 未被修改**，任务为 `v1` + `waiting_approval` + `pending_apply`；
   - 调用 `POST /v1/platform/workspace/tasks/:taskId/revise` 传入返工意见，验证任务升级为 `v2` 并产出更新后的 `v2` Diff；
   - 调用 `POST /approve`，Runner `pollOnce()` 执行 `apply_changes` 后，断言磁盘 `tempProjectDir/src/hello.ts` 与 `src/helper.ts` 内容已真实更新，`apply_status === "applied"`；
   - 调用 `POST /rollback`，Runner `pollOnce()` 执行 `rollback_changes` 后，断言 `tempProjectDir/src/hello.ts` 恢复初始内容、`src/helper.ts` 已移除，`apply_status === "rolled_back"`！
3. **写回前外部修改冲突保护（零覆盖）**：
   - 当任务处于 `waiting_approval` 期间，人为修改磁盘上的 `tempProjectDir/src/hello.ts`，随后调用 `POST /approve` 并由 Runner 执行：断言原磁盘手改内容 **100% 保留未被覆盖**，任务 `apply_status === "conflict"` 且 `apply_error` 指明冲突文件路径。
4. **流式中途停止（本地 OAR 与云端 SSE 双路径）**：
   - 验证执行中调用 `POST /stop` 可在 `< 1.5s` 内中断 `AbortSignal`，气泡收敛为 `final`、任务状态收敛为 `stopped`。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `vite build`、`verify:clean-room`、Typecheck、Lint 与全部测试文件），确认 `0` 错误后在 Swarm 面板向 `@coordinator` 汇报。
