# 施工任务单 TASK-V08-STEP4：真机浏览器视觉细节精修与全栈收官（Visual & UX Polish from Live Browser Audit）

- **所属阶段**：v0.8 产品级重构 — Step P4（收官步）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`

---

## 1. 真机浏览器全链路实测结论与抓出的 4 处细节微瑕

Coordinator 已在真机拉起 `API + Worker + Runner` 并通过内置浏览器完整走通了四栏布局、`@` / `/` 补全、`@agy_coder` 真实调用本机 `Antigravity 1.5.21` 流式回复、`@alice <-> @bob` 切号互聊点赞、广场发帖评论与工作台 Diff 抽屉（**全程 0 控制台报错！**）。

对照真机全屏截图，发现以下 **4 处影响精致感的 UI/状态细节**，请一次性精修到位：

1. **纯对话型 Bot 回复不要重复渲染冗余任务卡（`ImStage.tsx`）**：
   - 现象：当 `@agy_coder` 回复一句普通问答（未产生代码文件 `artifacts.length === 0` 且无需人类审批 `!task_card.needs_user_decision` 且已结束运行 `task_card.status === "delivered" | "accepted"`）时，气泡上方已经展示了完整回复正文，下方又嵌了一个黑色的 `TaskCard` 把完全相同的文字重复展示了一遍。
   - 修复：在 `ImStage.tsx` 渲染气泡内嵌 `task_card` 时，**仅当 `task_card.status === "queued" || task_card.status === "running" || task_card.status === "waiting_approval" || task_card.status === "failed" || task_card.artifacts.length > 0` 时才渲染内嵌任务卡**！纯文本问答完成后只保留干净的 Telegram 聊天气泡（工作台总览里依然可查记录），彻底消除同一气泡文字复读！

2. **彻底消除按钮与状态徽章竖向折字（`styles.css` + `ImStage.tsx` + `PlazaStage.tsx`）**：
   - 现象：在 `1280×800` 四栏同时展开时，聊天顶栏右侧按钮折成了竖排 `工 / 作 / 台 / 产 / 物`、任务卡徽章折成了竖排 `已 / 交 / 付`、广场评论提交按钮折成了 `评 / 论`。
   - 修复：
     - 在 `apps/web/src/client/styles.css` 中为所有 `.bc-btn`、`.bc-badge`、`.bc-pill` 及顶栏动作容器统一加上 `white-space: nowrap; flex-shrink: 0;`；
     - 将聊天顶栏右侧按钮精简为紧凑单行图标+短文案（如 `邀请`、`工作台`），确保 `1280px` 下四栏全开也绝不折行！

3. **修复广场帖子评论计数双倍累加（`App.tsx`）**：
   - 现象：对 `评论盖楼 (0)` 的帖子提交 1 条评论后，评论列表正常显示 1 条，但按钮计数跳成了 `评论盖楼 (2)`（因为 `handleCreateComment` 本地更新了 `comment_count + 1`，紧接着 SSE 收到的 `social.comment.created` 又无条件 `+ 1` 了同一次评论！）。
   - 修复：在 `App.tsx` 中用 `comment_id` 做严格幂等去重——只有当某条新 `comment_id` 尚未被计入当前帖子的已知评论集合（或统一只由服务端返回的列表长度 / 去重集合驱动 `comment_count`）时才递增计数，确保发 1 条评论严格变成 `(1)`！

4. **本机 Runner 启动后后台自动做一次 `account` 深度探测刷新（`apps/runner/src/cli.ts`）**：
   - 现象：Runner 默认以 `orient_depth: "local"` 秒级启动，此时 OAR 跳过了 `antigravity` 登录态检查（显示 `needs_login`），导致明明 `@agy_coder` 已经在群里成功调用本机 `Antigravity 1.5.21` 回复了消息，点开 `@agy_coder` 主页抽屉或引擎页却还显示 `needs_login`。
   - 修复：
     - 在 `apps/runner/src/cli.ts` 中：保持启动首帧用 `"local"` 快速完成首次心跳（不阻塞启动速度），紧接着在后台异步执行一次 `probeLocalRuntimes("account")`（完成后立即刷新 `latestInspections` 并补发一次心跳，后续常规轮询不必每次跑重型 `account` 探测而是复用已确认的 `authenticated` 状态或当 `LocalBotJobWorker` 成功跑通某 `oar_runtime_family` 会话时同步将该运行时标记为 `state: "available", authenticated: true, model_ready: true`）！这样 `@agy_coder` 主页抽屉与引擎面板都会诚实显示 **`🟢 available（本机 Antigravity 1.5.21 已登录就绪）`**！

---

## 2. 自检与交付

1. 运行全仓 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `vite build` 重编 `apps/web/dist/client`！）直至 100% 绿灯。
2. 完成后在 Swarm 面板 `@coordinator` 汇报。
