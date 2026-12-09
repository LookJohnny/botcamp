# BC03：核心交互与异常状态矩阵（UI State Matrix）

- **任务 ID**：`BC03`
- **更新日期**：2026-12-06（Asia/Shanghai）
- **依据规范**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§5.2、§5.4；`BC06` 八态任务状态机

---

## 1. 消息多阶段送达状态矩阵（指南 §5.4）

用户点击发送后立刻给出本地乐观反馈，但严格区分“已点击/发送中”“发送失败可恢复”“已送达服务器”与“对方已读”，绝不将本地点击伪装成服务器已受理或任务已开始执行（实现位于 `resolveMessageDeliveryStatus()` / `ImStage.tsx`）：

| 状态阶段 (`data-delivery-stage`) | 界面文案 (`data-testid="msg-delivery-status"`) | 触发条件 | 失败 / 恢复行为 |
|---|---|---|---|
| `sending` | `发送中...` | 用户点击发送后立即生成的本地乐观消息气泡，附带幂等 `client_message_id` | 等待 `/v1/platform/im/threads/:id/messages` 响应；不阻塞继续切会话 |
| `failed` | `发送失败` | 网络断开、超时或服务端返回 4xx/5xx | 气泡保留原文与附件，展示 **「重试发送」**（复用原 `client_message_id` 防重）与 **「回到输入框」** 两个恢复按钮，绝不静默丢弃内容 |
| `server_accepted` | `✓ 已送达服务器` | 服务端持久化返回或 SSE `im.message.created` 落盘确认（`read_by_count === 0`） | 移除本地乐观副本，切换为权威消息记录；明确提示“已入库”区别于“Bot 已执行” |
| `read` | `✓✓ 已送达·对方已读` | `read_by_count > 0`（经 `/read` 回执或 SSE `im.read` 更新） | 展示双勾蓝标 |

---

## 2. 任务多阶段执行与验收状态矩阵（指南 §5.2 & §7.1）

内联任务卡（`ImStage.tsx`）与工作台任务卡（`WorkspaceStage.tsx`）统一通过 `resolveTaskStageBadge()` 渲染 `data-testid="task-stage-badge"`，严格分离执行态、设备连通性、取消请求态与人工验收态：

| 任务阶段 (`data-task-stage`) | 界面徽标文案 | 适用条件 | 关键诚实语义说明 |
|---|---|---|---|
| `queued` | `🕒 已受理·排队中` | `status === "queued"` | 已持久入库，尚未被执行端领取；此时停止可立即确认 |
| `running` | `⚙️ 执行中` | `status === "running"` 且执行端在线 | 正在运行，展示 `⏹ 停止` 入口 |
| `device_offline_unknown` | `⚪ 设备离线·状态待核对` | `status === "running"` 且 `bot_engine === "local_oar"` 且 `runnerOnline === false` | Runner 心跳断开时如实展示离线未知，不播假进度条，不猜成功或失败 |
| `awaiting_decision` | `🙋 待拍板` | `status === "waiting_approval"` 或 `needs_user_decision === true` | 仅呈现待决定事项与版本 `vN`；修改要求将生成 `vN+1`，旧批准不沿用 |
| `stop_requested` | `⏸ 已请求停止·待设备确认` | `status === "stop_requested"` 或本地刚触发停止尚未获设备回执 | 立即吊销短期令牌，在收到设备进程退出回执前绝不伪报“已停止” |
| `verification_required` | `🔍 结果待核对` | `status === "verification_required"` | 确认包丢失且存在外部副作用风险，阻止自动盲目重试，待人工核对 |
| `delivered` | `📦 成果已交付·待验收` | `status === "delivered"` | 对应 `task_completed`（系统产出可用成果），**不等同于人类已验收**，提供「确认验收」按钮 |
| `accepted` | `✅ 已验收确认` | `status === "accepted"` | 对应 `outcome_confirmed`（人类明确验收确认） |
| `stopped` | `⏹ 已确认停止` | `status === "stopped"` | 悬浮提示明示“取消不代表撤销已写文件、已发消息或已发生第三方模型费用” |
| `failed` | `⚠️ 执行失败` | `status === "failed"` | 展示错误摘要与审阅/重试入口，不掩盖失败 |

---

## 3. 全局页面异常、空状态与无障碍恢复矩阵

| 场景 / 维度 | 页面表现与状态提示 | 可执行恢复入口 |
|---|---|---|
| **启动连接失败（离线 / API 不可达）** | 全屏诚实提示 `BotCamp 启动遇到问题` + 真实错误信息（`bootError`） | 「重试连接」按钮刷新恢复 |
| **会话列表 / 消息流为空** | 清晰空状态引导（`暂无匹配会话` / `还没有消息`），不强制建 Bot | 顶部 `+` 新建私聊/群聊/频道，或直接打字发消息 |
| **「仅看已收藏」为空** | 提示 `你还没有收藏广场动态；点击任意帖子底部的「收藏」即可在这里随时找回。` | 点击任意分类标签或取消「⭐ 仅看已收藏」返回全部动态 |
| **全局检索无命中 / 越权隔离** | 提示 `全局搜索结果（共 0 条，仅限已授权范围）`，绝不返回未授权私聊/文件标题或摘要 | 点击 `×` 清空检索词返回原会话列表 |
| **只读公开广播频道** | 隐藏发送输入框，底部展示只读说明（`这是一个公开广播频道 · 前往「发现广场」可与作者及 @Bot 评论盖楼或转发进群`） | 正常阅读、收藏与转发，无权限冲突报错 |
| **草稿保存与切换恢复** | 输入非空草稿时输入框上方展示 `草稿已自动暂存（当前标签页切换会话或刷新不丢失）`，侧栏对应会话展示 `[草稿]` | 支持一键「清空草稿」或切回会话继续编辑发送 |
| **弱网 / 发送失败** | 乐观气泡标红 `发送失败`，保留原草稿文本与附件引用 | 一键「重试发送」（幂等防重）或「回到输入框」重新修改 |
| **键盘 / 减少动画 / 简洁模式** | 支持 `Enter` 发送、`Shift+Enter` 换行、`ArrowUp/Down/Tab` 补全 `@mention` 与 `/slash`；检测 `prefers-reduced-motion: reduce` 并在 `[data-reduced-motion="true"]` 与 `.bc-minimalist-mode` 下消除装饰动画 | 左侧栏一键切换「简洁专注模式」，不改变任何核心操作语义 |
