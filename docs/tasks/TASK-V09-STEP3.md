# TASK-V09-STEP3：Telegram 高频 IM 与内容体验升级（真文件/图片上传挂载 `inputs/`、前置鉴权全局秒搜、「⭐ 我的收藏」、消息编辑/撤回与置顶横幅）

## 1. 背景与目标
为彻底拉齐 Telegram Desktop 级日常高频沟通与知识流转手感，本工单一次性打穿四大核心体验闭环（保持 100% SQLite 无损热迁移兼容现有 `.botcamp-data/platform.sqlite`）：
1. **真实图片/文档/代码文件上传 + 自动只读挂载进本地 Runner `inputs/` 目录喂给 Bot**；
2. **权限前置过滤的全局跨品类秒搜**（跨聊天消息、广场动态、工作台代码产物、联系人与 Bot，严禁向非会话成员泄露命中数或摘要）；
3. **Telegram 标志性「⭐ 我的收藏（Saved Messages）」个人私密收件箱**（每账号独立置顶，支持任意消息/帖子一键收藏沉淀）；
4. **消息精细化操作：消息编辑（`(已编辑)`）、物理擦除撤回（撤回后搜不到原文）与群/频道顶部「📌 置顶消息横幅」**。

---

## 2. 数据模型与无损热迁移（`services/api/src/platform-store.ts`）

启动 `PlatformStore` 时通过 `CREATE TABLE IF NOT EXISTS` 与 `PRAGMA table_info(...)` 幂等迁移：

1. **真实文件与图片上传表 `platform_uploads`**：
   - 字段：
     - `upload_id TEXT PRIMARY KEY`
     - `uploader_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`
     - `thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE`
     - `filename TEXT NOT NULL`（安全清洗 basename，禁止 `..`、`/`、`\`、`\0`；若匹配敏感私钥/环境变量文件如 `.env`、`*.pem`、`id_rsa` 则拒绝上传返回 `400 VALIDATION_FAILED`）
     - `mime_type TEXT NOT NULL`
     - `byte_length INTEGER NOT NULL`（限制单文件 `<= 2 * 1024 * 1024` 即 2 MiB，超限返回 `400 VALIDATION_FAILED`）
     - `sha256 TEXT NOT NULL`
     - `is_image INTEGER NOT NULL DEFAULT 0`
     - `data_base64 TEXT NOT NULL`
     - `text_excerpt TEXT DEFAULT NULL`（若为 UTF-8 文本/代码/Markdown，保存前 64KB 供 Bot 上下文与受控会话内检索使用）
     - `created_at TEXT NOT NULL`
   - 扩展 `PlatformMessageAttachment`：
     - `kind: "image" | "code" | "doc" | "file" | "diff"`
     - 可选字段：`upload_id?: string`、`mime_type?: string`、`byte_length?: number`、`sha256?: string`、`url?: string`（形如 `/v1/platform/uploads/{upload_id}/raw`）。
   - 消息发送时若 `attachments` 引用了 `upload_id`，校验该 `upload_id` 存在且属于当前上传者或当前会话，并将其 `thread_id` 绑定到当前会话；支持单条消息不填文字仅发图片/文件（当 `attachments.length > 0` 时若 `body` 为空，自动容许空 `body` 或填充简短占位说明如 `[附件: filename]` 以便列表预览展示）。

2. **「⭐ 我的收藏（Saved Messages）」支持**：
   - `im_threads` 幂等新增列：
     - `is_saved_messages INTEGER NOT NULL DEFAULT 0`
     - `pinned_message_id TEXT DEFAULT NULL`
   - 对每个 `human` 账号提供幂等方法 `ensureSavedMessagesThread(actorId)`（在 `listThreadsForActor` 时自动确保存在，或调用时惰性创建）：
     - `direct_pair_key = "saved::" + actorId`、`thread_kind = "direct"`、`is_saved_messages = 1`、`title = "我的收藏"`、`avatar_emoji = "⭐"`、`avatar_hue = 45`；
     - 成员**仅有该 `human` 本人 1 人**（`role = "owner"`），任何其他账号请求该 `thread_id` 一律按无权限 `403 FORBIDDEN` 拦截！
   - `PlatformThreadSummary` 暴露 `is_saved_messages: boolean` 与 `pinned_message: PlatformReplyPreview | null`。

3. **消息编辑与物理撤回列（`im_messages` 幂等新增列）**：
   - `edited_at TEXT DEFAULT NULL`
   - `retracted_at TEXT DEFAULT NULL`
   - `PlatformMessageView` 暴露 `edited_at: string | null` 与 `retracted_at: string | null`（以及 `is_retracted: boolean`）。
   - **物理擦除安全要求**：当消息被撤回（`retractMessage`）时，除了设置 `retracted_at = nowIso`，必须在数据库中将 `body` 更新为 `""`、`attachments_json` 更新为 `"[]"`，并删除关联在该消息上的未共享私有 `platform_uploads` 记录，确保撤回后的敏感文本/附件在数据库与全局搜索中 **100% 不再残留或被搜出**！

4. **Runner 作业只读附件下发列（`runner_bot_jobs` 幂等新增列）**：
   - `input_files_json TEXT NOT NULL DEFAULT '[]'`（记录 `relative_path`、`mime_type`、`byte_length`、`sha256`、`data_base64`）。

---

## 3. API 路由与 Runner `inputs/` 挂载升级

1. **上传与鉴权读取路由（`services/api/src/platform-routes.ts` & `index.ts`）**：
   - `POST /v1/platform/uploads`：接收 `{ filename: string, mime_type?: string, content_base64: string, thread_id?: string }`，校验大小与安全文件名后落库，返回 `201 { upload: { upload_id, filename, mime_type, byte_length, sha256, is_image, url } }`。
   - `GET /v1/platform/uploads/:uploadId/raw`（注意在 HTTP 原始请求处理层支持返回二进制 Buffer 与准确 `Content-Type` + `X-Content-Type-Options: nosniff`，支持 `Authorization` 头、`x-actor-handle` 或浏览器 `<img>` 使用的 `?token=<session_token>` 查询参数鉴权）：
     - **严格权限校验**：若该文件已绑定 `thread_id`（且该会话不是公开频道），则请求者必须是该会话成员（若是公开频道或上传者本人未绑定前预览则放行；非成员请求私密群/私聊文件一律返回 `403 FORBIDDEN`）；若关联消息已撤回则返回 `404 NOT_FOUND`！

2. **本地 Runner 只读 `inputs/` 自动挂载（`bot-orchestrator.ts` + `apps/runner/src/bot-job-worker.ts`）**：
   - 当人类发送含附件的消息（或 `reply_to` 引用了一条含附件的消息）触发 Bot 时：
     - **本地 OAR Bot**：`BotOrchestrator` 将附件打包进 `runner_bot_jobs.input_files_json`，并在 Prompt 中明确告知 Bot：`用户随消息附带了以下只读输入文件，已挂载在 ../inputs/（只读目录，对应绝对路径将在运行环境中就绪）：inputs/<filename>`（若为文本/代码文件，同时附带内容摘要方便快速读取）；`LocalBotJobWorker` 领取作业后将 `input_files` 解码为 `Uint8Array` 传入 `ManagedWorkspaceEngine.prepareAttemptWorkspace({ ..., input_files })`，使真实本地 CLI（如 `@agy_coder`）可直接读取隔离环境 `inputs/` 下的真实文件与图片！
     - **云端 API Bot**：对文本/代码类附件将其内容安全拼入用户上下文供模型分析；对图片类附件若为 OpenAI 兼容协议或纯文本协议做优雅兼容描述/多模态结构。

3. **前置鉴权全局秒搜路由（`GET /v1/platform/search`）**：
   - 查询参数：`q`（必填非空搜索词）、`scope?: "all" | "messages" | "posts" | "artifacts" | "actors"`、`thread_id?: string`（可选限定单会话内搜索）、`limit?: number`。
   - **铁律（零侧信道泄密）**：
     - **Messages**：仅在当前用户是成员（`im_members`）或公开频道（`is_public = 1`）的会话中匹配 `retracted_at IS NULL` 的消息（以及附件文件名/`text_excerpt`）！无权访问的私聊/私密群消息**在计数与匹配前即彻底排除**，命中数严格为 `0`！
     - **Artifacts**：仅返回公开无会话关联或当前用户有权访问其所属 `thread_id` 的任务产物！
     - **Posts**：公开广场动态与用户有权访问频道的帖子（匹配标题、正文、`#tags`、产物文件名）。
     - **Actors**：匹配 `@handle`、`display_name`、`role_title`、`bio`。
   - 返回 `{ query, counts: { messages, posts, artifacts, actors, total }, messages, posts, artifacts, actors }`（每条命中附带高亮前后的干净 `snippet`）。

4. **消息编辑、撤回、置顶与一键收藏路由**：
   - `PATCH /v1/platform/im/messages/:messageId`：`{ body: string }`（仅发送者本人可编辑非系统/非已撤回消息；更新 `body`、重算 `mentions`/`commands`、记录 `edited_at`，广播 `im.message.updated`）。
   - `POST /v1/platform/im/messages/:messageId/retract`（兼容 `DELETE /v1/platform/im/messages/:messageId`）：发送者本人或群/频道 `owner`/`admin` 可撤回；物理清空 `body` 与 `attachments_json`、标记 `retracted_at`；若该消息恰为会话 `pinned_message_id` 则自动解除置顶；广播 `im.message.updated` 与 `im.thread.updated`。
   - `POST /v1/platform/im/threads/:threadId/pin-message`：`{ message_id: string | null }`（群/频道要求 `owner`/`admin`，私聊/收藏夹双方均可；校验 `message_id` 属于该会话且未撤回；更新 `im_threads.pinned_message_id` 并广播 `im.thread.updated`）。
   - `POST /v1/platform/im/saved/collect`：`{ message_id?: string, post_id?: string, note?: string }`（确保当前用户的 `⭐ 我的收藏` 会话存在，并将目标消息或广场帖子转发/摘录进 `我的收藏` 会话，广播 `im.message.created`！校验调用者必须有权读取源 `message_id`）。

---

## 4. 前端交互升级（`apps/web/src/client/*`）

1. **真实文件/图片选择与拖拽上传（`ImStage.tsx`）**：
   - 保留原有粘贴代码片段入口的同时，新增真实文件上传按钮（`data-testid="upload-file-btn"` + 隐藏 `<input type="file" multiple data-testid="file-upload-input" />`）及聊天区拖拽上传支持（`onDragOver` / `onDrop`）；
   - 使用浏览器原生 `FileReader` 读取 Base64 调用 `POST /v1/platform/uploads`，在输入框上方展示待发送附件预览条（图片显示缩略图，文件显示文件名与字节大小，可移除）；
   - 聊天气泡内：图片附件直接渲染清晰圆角图片预览（携带 `?token=...` 鉴权加载），代码/文档/通用文件附件渲染带下载链接与大小标签的文件卡片。
2. **全局跨品类秒搜面板（`ContextSidebar.tsx`）**：
   - 左侧顶部搜索框绑定 `data-testid="global-search-input"`：输入关键词（防抖 180ms）后不仅过滤当前列表，还在侧边栏直接展开分类全局搜索结果面板（`data-testid="global-search-results"`：消息 / 广场帖子 / 代码产物 / 成员&Bot）；
   - 点击任意命中的聊天消息，自动切换到对应会话并滚动高亮定位到该气泡！
3. **「⭐ 我的收藏」入口与一键收藏、编辑、撤回、置顶横幅（`ImStage.tsx` + `PlazaStage.tsx`）**：
   - 会话列表中「⭐ 我的收藏」自带醒目星标头像；
   - 聊天气泡悬浮操作栏新增：
     - `⭐ 收藏`（`data-testid="save-message-btn"`，一键收入「我的收藏」并弹 Toast）；
     - `📌 置顶`（`data-testid="pin-message-btn"`，点击置顶后会话顶部立即出现 Telegram 风格 **`📌 置顶消息横幅`** `data-testid="pinned-message-banner"`，点击横幅定位原消息，右侧 `×` 可取消置顶）；
     - 本人发送的文本气泡显示 `✏️ 编辑`（`data-testid="edit-message-btn"`，内联编辑保存后显示 `已编辑` 标记）与 `↩ 撤回`（`data-testid="retract-message-btn"`，撤回后优雅展示斜体 `"一条消息已撤回"`）；
   - 广场帖子卡片同样提供一键收入「⭐ 我的收藏」按钮。
   - 所有新增按钮保持 `white-space: nowrap` 单行不折行；注意单文件 HTTP 请求体上限在 `services/api/src/index.ts` `readRequestBody` 中适当放宽（例如从默认小体积放宽至 `6 MiB`）以顺畅承载 2 MiB 文件的 Base64 JSON！

---

## 5. 自动化测试与门禁要求

新增集成测试 `tests/v09-step3-rich-im-search-uploads.test.ts`，覆盖并断言：
1. **真实文件与图片上传 + 私密会话鉴权拦截（`403`）+ Runner 只读 `inputs/` 挂载闭环**：
   - Alice 在私密群上传 `architecture.md` 与 `diagram.png` 并发送给 `@agy_coder`；
   - 验证非群成员 Bob 请求 `GET /v1/platform/uploads/:uploadId/raw` 严格返回 `403 FORBIDDEN`，群成员请求返回真实二进制字节与 `Content-Type`；
   - 验证 `LocalBotJobWorker.pollOnce()` 执行时，隔离工作区 `inputs/architecture.md` 与 `inputs/diagram.png` 真实落盘且权限只读，scripted OAR runtime 可直接读取文件内容产出分析回复！
   - 验证上传 `.env` 或超大文件被 `400 VALIDATION_FAILED` 拒绝。
2. **前置鉴权全局搜索（零侧信道泄密）**：
   - Alice 与 Bob 在私密会话发送含稀有密钥词 `"OMEGA_SECRET_9921"` 的消息；
   - Maya 调用 `GET /v1/platform/search?q=OMEGA_SECRET_9921` 返回 `counts.total === 0`、`messages.length === 0`；
   - Alice 调用同一接口准确命中该消息及对应工作台产物与广场帖子。
3. **消息编辑、物理擦除撤回（撤回后搜索归零）与会话置顶横幅**：
   - 编辑消息后 `edited_at` 非空；置顶消息后 `thread.pinned_message` 非空；
   - 撤回该消息后：数据库原始 ` im_messages.body` 已物理清空、`GET /v1/platform/search` 搜原词命中为 `0`、`thread.pinned_message` 自动解除为空！
4. **「⭐ 我的收藏（Saved Messages）」私密隔离与一键收藏**：
   - Alice 一键收藏群消息与广场帖子进入自己的 `我的收藏` 会话；Bob 尝试读取 Alice 的 `我的收藏` 会话返回 `403 FORBIDDEN`。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `vite build`），确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
