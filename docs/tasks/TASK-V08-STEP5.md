# 施工任务单 TASK-V08-STEP5：群聊 Bot「智能协同接话模式」+ 引用回复自动触发 + 顶栏一键模式切换

- **背景（真机用户实测反馈）**：
  用户在「BotCamp 核心研发协作群」直接发送自然语言 `“哪位和我汇报一下现在的进程”`（未带 `@agy_coder` 前缀），由于当前 `BotOrchestrator.resolveTargetBotsForThread` 在群聊中强制要求显式 `@bot_handle` 或 `/command`，导致群内在线就绪的 `@agy_coder` 保持沉默未接话；同时，用户直接“引用回复（Reply）”某条 Bot 消息但未手敲 `@bot` 时也未触发该 Bot。

---

## 1. 必须落地的三项产品体验升级（零新增 npm 依赖，保留现有 `.botcamp-data/platform.sqlite` 兼容迁移！）

### 1.1 数据库平滑兼容扩展（`services/api/src/platform-store.ts`）
1. 为 `im_threads` 增加列 `bot_mode TEXT NOT NULL DEFAULT 'smart'`：
   - **重要（热升级兼容已有 `.botcamp-data/platform.sqlite`！）**：除了在 `CREATE TABLE IF NOT EXISTS im_threads` 中声明该列外，务必在 `initializeSchema()` 中检查 `PRAGMA table_info(im_threads)`，若旧库尚无 `bot_mode` 列则自动执行 `ALTER TABLE im_threads ADD COLUMN bot_mode TEXT NOT NULL DEFAULT 'smart'`！确保重启不破坏用户正在使用的 `.botcamp-data/platform.sqlite` 历史数据！
   - `PlatformThreadSummary` 增加字段 `bot_mode: "smart" | "mention_only"`（群聊默认 `"smart"`）。
2. 新增 `PATCH /v1/platform/im/threads/:threadId`（或 `/settings`）路由与 `PlatformStore.updateThreadSettings(threadId, actorId, { bot_mode })`，更新后广播 `im.thread.updated` SSE 事件。

### 1.2 升级群聊 Bot 路由逻辑（`services/api/src/bot-orchestrator.ts`）
在 `resolveTargetBotsForThread(thread, message)` 中，当 `thread.thread_kind === "group"` 且存在群成员 Bot 时，按以下优先级路由（依然严格只响应 `message.sender.kind === "human"`，100% 杜绝 Bot 互聊死循环！）：
1. **显式 `@bot` 提及**：若 `message.mentions` 包含群内某个或多个 Bot 的 `handle`，触发被提及的这些 Bot；
2. **引用回复（Reply Quote）某位 Bot 的消息**：若 `message.reply_to` 存在，且 `reply_to.sender_handle` 是群内某位 Bot，**即使正文没敲 `@bot` 也直接触发该被回复的 Bot**！
3. **斜杠指令（`/task`, `/summarize`, `/review`, `/status`, `/help` 等）**：优先选择群内当前真实就绪（`available` 的 `local_oar` Bot 或已配好 API Key 的 `cloud_api` Bot，兜底首个 Bot）响应；
4. **群聊 `bot_mode === "smart"` 智能协同接话（解决“哪位和我汇报一下现在的进程”无人理睬问题！）**：
   - 若群开启了 `bot_mode === "smart"`（默认开启），且人类消息**没有专门 `@` 群内其他人类成员**（即 `mentionedHumanHandles.length === 0`，防止人类明确对 `@bob` 说话时 Bot 乱插嘴！）：
   - 自动选出群内 **1 位当前最就绪的主力协作者 Bot** 接话（按优先级：① 本机 Runner 在线且 `available` 或已安装的 `local_oar` Bot，如 `@agy_coder`；② 已配置有效 `api_key` 的 `cloud_api` Bot；③ 群内首位 Bot），并为其拼入最近群聊上下文与当前项目任务列表摘要（`store.listWorkspaceTasks()` 中关联本群的任务状态摘要！这样当用户问“哪位和我汇报一下现在的进程”时，Bot 不仅能接话，而且真的知道当前群里有哪些正在审批/已交付的工作台任务进展！！）。

### 1.3 前端群顶栏增加「🤖 智能接话 / 🔕 仅@响应」一键切换胶囊（`ImStage.tsx` & `App.tsx` & `api.ts`）
1. 在群聊且群内含至少 1 位 Bot 时，在 `ImStage.tsx` 顶栏右侧动作区增加一个紧凑不折行的模式切换按钮（`data-testid="group-bot-mode-btn"`）：
   - 当 `thread.bot_mode === "smart"` 时：显示高亮状态 `🤖 智能接话`（悬浮提示：`群内直接提问或引用 Bot 消息将由就绪 Bot 自动回应；点击切换为仅 @Bot 触发`）；
   - 当 `thread.bot_mode === "mention_only"` 时：显示柔和状态 `🔕 仅 @ 触发`（悬浮提示：`仅在 @Bot 或使用 /指令 时触发；点击开启智能接话`）。
2. 输入框 `placeholder` 同步根据模式动态友好提示（如 `smart` 模式下显示：`直接提问由群内就绪 Bot 协同回应，输入 @ 指定成员/Bot，输入 / 唤起指令...`）。

---

## 2. 自动化测试与交付纪律

1. 新建 `tests/v08-step5-smart-group-routing.test.ts`：
   - 验证旧版无 `bot_mode` 列的 SQLite 表经迁移后平滑补齐 `bot_mode = 'smart'` 且不丢历史消息；
   - 验证在群聊（`smart` 模式）发送无 `@` 的 `"哪位和我汇报一下现在的进程"` 时，自动选中就绪的 `@agy_coder`（且上下文包含本群工作台任务进展摘要！），而发送 `"@bob 下班一起吃饭吗"`（明确 `@` 另一位人类）时 Bot 礼貌保持安静不插嘴；
   - 验证切换为 `mention_only` 后普通无 `@` 消息不再触发，但**直接 `reply_to` 引用回复 `@agy_coder` 的历史消息**依然精准触发 `@agy_coder`！
2. **注意：请勿删除或修改工作区下的 `.botcamp-data/` 目录**（用户当前的测试聊天记录正保存在里面！）。
3. 跑通全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `vite build` 更新 `apps/web/dist/client`），完成后 `@coordinator` 汇报！
