# TASK-V09-STEP2：群聊多 Bot 单层协同接力与折叠复核回执（`max_depth = 1`）

## 1. 背景与目标
对照 PRD v0.7 第 6 章「P0 单层受控分工（防多 Agent 循环失控）」：
- 群聊中常有多个职责互补的 Bot（如主程 `@agy_coder` 负责编码产出 Diff，审计官 `@agy_reviewer` / `@claude_reviewer` 负责只读代码复核）；
- 平台需要支持 **“主负责人（`depth = 0`）交付成果 → 单层受控委派给群内第二位复核 Bot（`depth = 1`，强制 `read_only_probe`）→ 复核回执折叠在任务卡与详情抽屉内供人类一键拍板（批准或按复核意见返工）”**；
- **铁律**：委派深度硬封顶 `max_depth = 1`（`depth = 1` 的任何执行完成绝不再触发任何下游 Bot），且复核过程折叠收纳于原任务卡与右侧抽屉，不刷屏污染人类主聊天流。

---

## 2. 数据模型与无损热迁移（`services/api/src/platform-store.ts`）

启动 `PlatformStore` 时通过 `PRAGMA table_info(...)` 幂等迁移，零破坏兼容现有 `.botcamp-data/platform.sqlite`：

1. **内置双本地就绪 Bot 补齐（幂等 Upsert）**：
   - 在 `seedDefaultData`（及对已有 demo 库的轻量幂等补种逻辑）中，确保存在 `@agy_reviewer`（显示名：`Antigravity 审计官`，`role_title: "代码安全与架构复核 Bot"`，`bot_engine: "local_oar"`，`oar_runtime_family: "antigravity"`，`connector_id: "oar-antigravity-local"`，`default_permission_profile: "read_only_probe"`，支持 `/review`、`/audit` 指令），并将其幂等加入默认演示群「BotCamp 核心研发协作群」（不改变已有历史消息与群设置）。这样即使本机仅登录了 Antigravity CLI，也能开箱跑通 100% 真实双 Bot 接力！

2. **`im_threads` 表扩展**：
   - 新增列：
     - `collab_mode TEXT NOT NULL DEFAULT 'off'`（取值 `'off' | 'auto_review'`）
     - `reviewer_bot_handle TEXT DEFAULT NULL`（群优先指定的复核 Bot handle；为空时自动优选群内除主责 Bot 外的最佳就绪 Bot）
   - 在 `PlatformThreadSummary` 中暴露 `collab_mode: "off" | "auto_review"` 与 `reviewer_bot_handle: string | null`。
   - `PATCH /v1/platform/im/threads/:threadId` 支持更新 `collab_mode` 与 `reviewer_bot_handle`（校验若指定 `reviewer_bot_handle`，必须是群内已加入的 `bot` 成员；更新后广播 `im.thread.updated`）。

3. **新建 `workspace_task_reviews` 表（单层复核台账）**：
   - 字段定义：
     - `review_id TEXT PRIMARY KEY`
     - `task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE`
     - `revision INTEGER NOT NULL DEFAULT 1`（绑定被复核的任务版本号 `v1/v2`）
     - `delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (delegation_depth = 1)`（数据库级硬约束锁死 `depth = 1`！）
     - `reviewer_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`
     - `triggered_by TEXT NOT NULL CHECK (triggered_by IN ('auto_handoff', 'manual_handoff', 'dual_mention'))`
     - `status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'stopped'))`
     - `verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approved', 'changes_requested', 'comment'))`
     - `summary TEXT NOT NULL DEFAULT ''`
     - `instructions TEXT NOT NULL DEFAULT ''`
     - `job_id TEXT DEFAULT NULL`
     - `created_at TEXT NOT NULL`
     - `updated_at TEXT NOT NULL`
   - 在 `WorkspaceTaskView` 中暴露 `reviews: readonly WorkspaceTaskReviewView[]`（按 `created_at ASC` 排列，包含 `reviewer_bot: PublicActorView`）。

4. **`runner_bot_jobs` 表扩展**：
   - 新增列：
     - `delegation_depth INTEGER NOT NULL DEFAULT 0`
     - `review_id TEXT DEFAULT NULL`
   - 当 `review_id` 非空时：
     - 强制 `delegation_depth = 1` 且强制 `permission_profile = "read_only_probe"`（复核 Bot **绝不允许**修改工作区文件！）；
     - `bot_message_id` 为 `NULL`（不单独刷屏创建聊天气泡，而是将 `progress` / `complete` / `fail` / `stopped` 实时写回 `workspace_task_reviews` 并通过 `workspace.task.updated` + 关联主消息 `im.message.updated` 推送前端折叠卡片实时刷新！）。

---

## 3. 编排器与 API 路由升级（`services/api/src/bot-orchestrator.ts` + `platform-routes.ts`）

1. **复核 Bot 优选器 `pickBestReviewerBot(groupBots, excludePrimaryBotActorId, preferredHandle)`**：
   - 从 `groupBots.filter(b => b.actor_id !== excludePrimaryBotActorId)` 中选取：
     1) 若指定了有效 `preferredHandle` 且在候选列表中，优先选用（若调用方是手动指定）；若是自动接力且 `preferredHandle` 当前未就绪，则回退按就绪优先级挑选；
     2) 就绪优先级与 `pickBestReadyBot` 一致：在线 Runner + `available` 本地 OAR > 在线 Runner + 已安装本地 OAR > 已配置 API Key 的 `cloud_api` > 候选列表首位。
   - **诚实诊断红线**：若选中的复核 Bot 为 `cloud_api` 但未配置 API Key，或 `local_oar` 但 Runner 离线 / 运行时未登录报错，如实将该条 `WorkspaceTaskReview` 标记为 `status = "failed"` 并写入清晰中文诊断说明，**严禁伪造 AI 拟人审阅通过结论**！

2. **三条触发链路统一收敛到 `dispatchSingleHopTaskReview`（硬锁 `delegation_depth = 1`）**：
   - **链路 A（群开启 `collab_mode === "auto_review"` 自动单层接力）**：
     - 当 `depth === 0` 的主责 Bot 在群聊任务中交付了产物或代码 Diff（`task.artifacts.length > 0`）且群内存在至少 1 位其他 Bot 时，自动创建 `triggered_by = "auto_handoff"` 的 `depth = 1` 复核记录并派发给复核 Bot。
   - **链路 B（群聊双 `@Bot` 交接指令，如 `@agy_coder 写个限流器，完成后请 @agy_reviewer 复核`）**：
     - 在 `resolveTargetBotsForThread` / `onHumanThreadMessage` 中：当人类消息在群聊中同时 `@` 了 `>= 2` 位 Bot，且消息文本包含明确交接/复核语义（匹配 `/handoff` 或关键词如 `复核|审阅|审查|review|audit|检查一下|完成后.*@|写完.*@`）时：
       - 第 1 位被 `@` 的 Bot 作为 `depth = 0` 主责执行者立即运行；
       - 第 2 位被 `@` 的 Bot 记为本次任务的挂起交接复核者（`pendingReviewerBot`），待第 1 位 Bot 执行完毕（无论是产出 `artifacts` 还是正文方案）后，自动以 `triggered_by = "dual_mention"`、`delegation_depth = 1` 串行唤醒第 2 位 Bot 对第 1 位的结果做单层复核！
       - （注：若消息不含交接复核语义，如 `"@agy_coder @agy_reviewer 你们分别介绍一下自己"`，仍保持原有并行独立回答行为，100% 兼容既有单测！）
   - **链路 C（UI / API 手动一键交接复核）**：
     - 新增 `POST /v1/platform/workspace/tasks/:taskId/handoff`，请求体 `{ reviewer_bot_handle?: string, instructions?: string }`：
       - 允许对任意含产物或回复的任务发起 `triggered_by = "manual_handoff"`、`delegation_depth = 1` 的单层复核（私聊任务亦可选择任意已注册 Bot 协助复核，群聊默认选群内另一 Bot）；
       - 支持通过 `POST /v1/platform/workspace/tasks/:taskId/stop` 一并停止正在运行中的复核作业。

3. **结构化结论提取（`verdict`）与 Prompt 组装**：
   - 组装给 `depth = 1` 复核 Bot 的 Prompt 必须包含：原任务目标、当前版本号 `v{revision}`、主责 Bot `@handle` 的回复摘要、全部产物文件内容与 Unified Diff，以及系统引导：
     `请在审阅首行输出明确结论标签：[VERDICT:APPROVED]（建议通过）、[VERDICT:CHANGES_REQUESTED]（建议修改）或 [VERDICT:COMMENT]（补充建议），随后给出简明扼要的代码/方案复核意见；切勿修改任何磁盘文件。`
   - 解析复核输出首行/正文中的 `[VERDICT:...]` 标签映射为 `approved | changes_requested | comment`（默认回退 `'comment'`，剥离原始裸标签后存入干净可读的 `summary`）。
   - **严禁递归死循环**：复核作业（`delegation_depth === 1`）完成后，只更新 `workspace_task_reviews` 与任务日志并推送 SSE，**绝不再调用任何后续 Bot**！

---

## 4. 前端交互升级（`apps/web/src/client/*`）

1. **群聊顶部「🤝 自动互审」开关胶囊（`ImStage.tsx`）**：
   - 当群聊内包含 `>= 2` 位 Bot 成员时，在顶部操作栏展示 `data-testid="group-collab-mode-btn"`：
     - 关闭态：`🤝 单Bot执行`
     - 开启态（高亮）：`🤝 自动互审`（点击切换 `collab_mode: "auto_review" | "off"`）。
2. **任务卡与右侧抽屉内的「折叠协同复核回执卡」（`ImStage.tsx` + `WorkspaceStage.tsx` + `InspectorDrawer.tsx`）**：
   - 在任务卡操作区新增 **`🔍 交由 Bot 复核`** 按钮（`data-testid="handoff-review-btn"`，支持一键触发或选择复核 Bot）。
   - 当 `task.reviews.length > 0` 时，在任务卡内部与右侧 Diff 抽屉展示紧凑清晰的**协同复核区块**（`data-testid="task-reviews-panel"`）：
     - 顶部摘要条显示：`🤝 @{reviewer.handle} 单层复核 (depth 1/1 · v{rev})` + 结论徽章（`✅ 建议通过` / `⚠️ 建议修改` / `💬 复核意见` / `⏳ 正在审阅...`），支持点击展开/折叠详细复核意见（主聊天气泡默认展示单行/两行摘要可展开，保持主聊天流清爽）；
     - 若复核结论为 `changes_requested`（或任意已完成复核），在复核卡片旁提供 **`⚡ 按复核意见返工`** 快捷按钮（`data-testid="revise-from-review-btn"`），点击后直接将复核意见填入/提交 `POST /revise` 升级 `v2`（由人类点击确认触发，杜绝后台无人值守死循环）！
   - 所有新增按钮严格保持 `white-space: nowrap` 不换行。

---

## 5. 自动化测试与门禁要求

新增集成测试 `tests/v09-step2-multi-bot-handoff.test.ts`，覆盖并断言：
1. **无损热迁移与 `@agy_reviewer` 幂等补种**：旧库升级后 `im_threads` 具备 `collab_mode`、`workspace_task_reviews` 表就绪，且默认协作群同时具备 `@agy_coder` 与 `@agy_reviewer`。
2. **群开启 `auto_review` 自动单层接力（`depth 0 → depth 1` 封顶验证）**：
   - 在群聊开启 `collab_mode: "auto_review"`；人类向 `@agy_coder` 下发编码任务；
   - 验证 `@agy_coder`（`depth = 0`, `managed_workspace`）产出 `v1` Diff 后，编排器自动派发 1 条 `delegation_depth = 1`、`permission_profile = "read_only_probe"` 的复核任务给第二位 Bot；
   - 验证复核 Bot 输出 `[VERDICT:CHANGES_REQUESTED] ...` 后：`task.reviews[0]` 状态为 `completed`、`verdict === "changes_requested"`、主聊天流**未新增垃圾刷屏气泡**（消息总数不变，复核挂载于原 `task_card.reviews`），且**不会继续触发 `depth = 2`（队列无新作业，死循环零发生）**！
3. **双 `@Bot` 交接语句串行编排 vs 普通双 `@Bot` 并行问答区分**：
   - 发送 `"@agy_coder 请生成配置模块，写完请 @claude_reviewer 复核"` 走 `depth = 0 → depth = 1` 串行复核；
   - 发送 `"@agy_coder @agy_reviewer 你们好"` 仍走各自独立 `depth = 0` 回复。
4. **手动 `POST /handoff`（含云端 SSE Reviewer 路径）+ 按复核意见一键触发 `v2` 返工闭环**。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`，确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
