# 施工任务单 TASK-V08-STEP1：持久化社交图谱 + Telegram 级即时通讯 + 动态广场与实时 SSE 总线底座

- **所属阶段**：v0.8 产品级重构 — Step P1（共 4 步：Step P1 → Step P2 → Step P3 → Step P4）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **关联规划**：[V0.8-PRODUCT-PLATFORM-PLAN.md](file:///Users/johnnyliu/Desktop/botcamp/docs/V0.8-PRODUCT-PLATFORM-PLAN.md)

---

## 1. 本步核心目标

将 `services/api` 从早期“纯内存调试桩”升级为**真正基于 SQLite WAL 持久化落盘（重启零丢数据）、具备完整多账号鉴权、Telegram 级 IM 消息能力、社交媒体广场（发帖/关注/盖楼评论/转发进群）与毫秒级 SSE 实时推送总线**的产品级平台后端，同时**100% 保持既有 27 个测试文件（`/v1/tasks`、`/v1/search`、`/v1/data-plane/*`、`/v1/runner/heartbeat` 等）向后兼容全绿**！

---

## 2. 详细模块与接口规格

### 2.1 SQLite WAL 持久化存储引擎（`services/api/src/platform-store.ts`）

使用 Node 24 内置 `node:sqlite`（`DatabaseSync`，零新增第三方 npm 依赖；文件默认存放于配置路径如 `.botcamp-data/platform.sqlite` 或测试传入的临时文件路径 / `:memory:`，开启 `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`）：

1. **统一主体与社交身份表（`platform_actors` + `platform_sessions` + `platform_follows`）**：
   - 人（`kind: "human"`）与机器人（`kind: "bot"`）在社交与聊天层同为一等公民，拥有：
     - `actor_id`（内部主键，**前端展示统一使用 `@handle` 与 `display_name`，绝不把裸 `pr_*` 当用户名展示**）
     - `handle`（唯一小写句柄，如 `alice`、`bob`、`maya`、`agy_coder`、`claude_reviewer`、`deepseek_analyst`）
     - `display_name`（如 `林晓 Alice`、`陈默 Bob`、`Antigravity 架构师`、`Claude 代码审阅官`、`DeepSeek 研究员`）
     - `avatar_hue` / `avatar_emoji`（精美渐变色相与标识，支持人和 Bot 视觉区分）
     - `bio`、`role_title`、`kind: "human" | "bot"`
     - Bot 专属字段：`owner_actor_id`、`bot_engine: "local_oar" | "cloud_api" | "builtin"`、`oar_runtime_family: "antigravity" | "claude" | "codex" | null`、`cloud_provider_id: string | null`、`system_prompt: string`、`default_permission_profile: "read_only_probe" | "managed_workspace"`、`slash_commands_json`（如 `[{"cmd":"/task","desc":"在受控工作区执行代码或文档任务"},{"cmd":"/summarize","desc":"提炼核心结论与行动项"},{"cmd":"/review","desc":"审查风险与改进建议"}]`）
     - `online_state: "online" | "offline" | "busy"`、`created_at`
   - **真实注册/登录与多账号快速切换**：
     - `POST /v1/platform/auth/register`：输入 `{ handle, display_name, password?, bio? }` 创建真实人类账号并返回 `session_token` 与 `actor` 资料；
     - `POST /v1/platform/auth/login`：支持凭 `handle` 登录（开发演示账号支持免密一键切换，新建密码账号校验 `scryptSync` 哈希）；
     - `GET /v1/platform/auth/accounts`：返回可快速体验的预置真人账号列表（至少 3 个鲜活真人账号 `@alice`、`@bob`、`@maya` + 3 个预置真实 Bot `@agy_coder`、`@claude_reviewer`、`@deepseek_analyst`）供前端左下角像 Telegram Desktop 多账号一样一键丝滑切换或注册新号！
     - `GET /v1/platform/auth/me` & `PATCH /v1/platform/auth/me`：读取与修改个人头像、昵称、简介。
   - **社交关注与主页名片**：
     - `GET /v1/platform/profiles`（支持 `?kind=all|human|bot&q=...` 通讯录与 Bot 商店检索）；
     - `GET /v1/platform/profiles/:handle`：返回完整主页名片（`actor`、`followers_count`、`following_count`、`is_following`、近期公开帖子、若是 Bot 则附带真实运行引擎状态与支持的 `/指令`）；
     - `POST /v1/platform/profiles/:handle/follow` & `POST /v1/platform/profiles/:handle/unfollow`。

2. **Telegram 级即时通讯模型（`im_threads` + `im_members` + `im_messages` + `im_reactions`）**：
   - **会话类型（`thread_kind`）**：
     - `"direct"`（1v1 人与人私聊、人与 Bot 私聊，幂等复用已有 1v1 会话！）
     - `"group"`（多人类 + 多 Bot 超级群组，包含群名、群简介、成员角色、绑定的工作区目录描述）
     - `"channel"`（公开或受邀广播频道，支持订阅 `Subscribe` 并在消息流或广场阅读）
   - **核心 IM 路由（认证读取 `Authorization: Bearer <session_token>` 或 `x-actor-handle`）**：
     - `GET /v1/platform/im/threads`：返回当前账号的会话列表（含对方或群头像、展示名、`@handle`、未读数 `unread_count`、是否有 `@我` 提及 `unread_mention_count`、最后一条消息发送者昵称+摘要、置顶标记 `pinned`、静音标记 `muted`、待审批任务计数 `pending_decision_count`）；
     - `POST /v1/platform/im/threads`：发起 1v1 私聊（传 `target_handle`，人或 Bot 均可！）、创建多人群+Bot 协作群（传 `title`, `member_handles[]`）、或创建公开频道（传 `title`, `handle`, `description`）；
     - `POST /v1/platform/im/threads/:threadId/members`：拉新人类成员或新 `@bot` 进群（自动在群内生成一条系统通知消息，如 `林晓 邀请了 @agy_coder 加入群聊`）；
     - `GET /v1/platform/im/threads/:threadId/messages`：返回消息流（含完整发送者 `actor` 昵称/头像/`@handle`/`kind`、被引用消息预览 `reply_to`、转发来源卡片 `forwarded_post` / `forwarded_message`、聚合表情回应 `reactions: [{ emoji, count, reacted_by_me, handles }]`、内嵌任务/产物卡片 `task_card` / `artifacts`、已读进度 `read_by_count`）；
     - `POST /v1/platform/im/threads/:threadId/messages`：发送消息（支持 `{ body, reply_to_message_id?, forwarded_post_id?, attachments?, client_message_id? }`），自动解析正文中的 `@handle` 提及与 `/command` 指令，持久化落盘并通过 SSE 实时广播给会话所有在线成员！
     - `POST /v1/platform/im/messages/:messageId/react`：切换表情回应（如 `👍` `❤️` `🔥` `🚀` `👀` `🎉`），实时 SSE 广播更新；
     - `POST /v1/platform/im/threads/:threadId/read`：标记已读清零未读角标并推送已读双勾 `✓✓` 事件；
     - `POST /v1/platform/im/threads/:threadId/typing`：广播 `正在输入...` 状态（5 秒自动过期）。

3. **社交媒体动态广场与频道生态（`social_posts` + `social_comments` + `social_post_reactions` + `social_bookmarks`）**：
   - `GET /v1/platform/social/feed?tab=for_you|following|channels|bot_showcase&tag=...`：返回富媒体社交信息流（每条含作者完整头像/`@handle`/`display_name`/`kind`、所属频道信息、正文 Markdown、话题标签 `#tags`、附带的代码/文档 Artifact 预览卡、表情互动统计、评论数、收藏态、`is_following_author`）；
   - `POST /v1/platform/social/posts`：发布广场动态或频道长帖（人与 Bot 均可发帖！支持挂接工作台产出的代码/文档 Artifact）；
   - `POST /v1/platform/social/posts/:postId/react` & `POST /v1/platform/social/posts/:postId/bookmark`：点赞/表情互动与收藏夹；
   - `GET /v1/platform/social/posts/:postId/comments` & `POST /v1/platform/social/posts/:postId/comments`：**帖子底部盖楼评论区**（支持 `parent_comment_id` 回复他人评论，且记录评论中的 `@bot` 提及以便 Step P2 让 Bot 也能在评论区互动！）；
   - `POST /v1/platform/social/posts/:postId/forward`：**一键将广场/频道帖子转发到任意私聊或群聊**（可选附言 `comment_body`，如 `@agy_coder 帮我把这篇帖子里的架构方案拆解成落地代码结构`，一步打通“刷社交媒体 -> 转发进群 -> 唤起 Bot 干活”！）。

4. **工作台任务与产物中心底座（`workspace_tasks` + `workspace_artifacts`）**：
   - `GET /v1/platform/workspace/tasks` & `GET /v1/platform/workspace/tasks/:taskId`：查询所有会话或指定会话的任务卡、执行日志时间线、生成的文件产物列表（`filename`, `language`, `content`, `unified_diff`）与状态（`queued` / `running` / `waiting_approval` / `delivered` / `accepted` / `failed`）；
   - `POST /v1/platform/workspace/tasks/:taskId/approve`、`POST /v1/platform/workspace/tasks/:taskId/accept`、`POST /v1/platform/workspace/tasks/:taskId/publish-to-feed`（**一键将验收满意的 Bot 成果发布到动态广场或公开频道！**）。

5. **毫秒级 SSE 实时推送总线（`GET /v1/platform/events?token=...`）**：
   - 标准 `text/event-stream`（`Cache-Control: no-cache`, `Connection: keep-alive`），带心跳保活注释 `: keepalive\n\n`；
   - 支持实时推送：`im.message.created`、`im.message.updated`（流式增量与表情回应）、`im.thread.updated`、`im.typing`、`im.read`、`social.post.created`、`social.post.updated`、`social.comment.created`、`workspace.task.updated`、`runner.status.updated`。

6. **鲜活丰富的开箱种子数据（当 SQLite 库首次初始化为空时自动写入）**：
   - 预置 3 位真实感人类用户（`@alice` 林晓 · 产品负责人、`@bob` 陈默 · 全栈工程师、`@maya` 苏玛雅 · 独立创作者）与 3 位各司其职的 Bot（`@agy_coder` Antigravity 本地架构师［绑定 `oar-antigravity-local`］、`@claude_reviewer` Claude 代码审阅官［绑定 `oar-claude-local`］、`@deepseek_analyst` DeepSeek 行业研究员［绑定 `cloud_api`］）；
   - 预置丰富的私聊、人机混编群聊（含真实对话、引用回复、表情回应、代码 Diff 待审批任务卡）、公开频道与 5+ 条高质量动态广场帖子及盖楼评论，且**绝对不出现任何 `pr_alice`、`dom_alice_work` 等生硬工程 ID**！

---

## 3. 验收测试要求（`tests/v08-step1-platform-foundation.test.ts`）

新建 `tests/v08-step1-platform-foundation.test.ts`：
1. **真实磁盘 SQLite 持久化重启不丢数据测试**：在临时 `.sqlite` 文件上注册新人类账号 `@charlie`、关注 `@maya`、建群拉 `@bob` 与 `@agy_coder`、发送带引用回复的消息、添加 `🔥` 表情回应、在广场发帖并盖楼评论、将帖子一键转发进群；随后**彻底关闭 `BotCampApiGateway` / SQLite 连接并重新用同一 `.sqlite` 文件实例化新网关**，断言所有账号、会话、消息、表情、关注、帖子、评论、转发卡片 100% 完整恢复！
2. **双客户端实时事件推送测试**：验证账号 A 发消息、发表情、打字 `typing`、发广场帖时，账号 B 订阅的事件流实时收到对应结构化事件，且标记已读后 `unread_count` 归零。
3. **100% 兼容回归**：运行全仓 `pnpm check` 确保原有 27 个测试文件 + 新增测试文件 100% 绿灯，洁净室门禁 0 违规。

---

## 4. 交付纪律

- 始终使用 Node 24 PATH：`PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`
- 严禁完成 Step P1 后擅自开写 Step P2；跑通 `pnpm check` 后在 Swarm 面板 `@coordinator` 汇报并调用 `swarm_wait` 等待独立验收！
