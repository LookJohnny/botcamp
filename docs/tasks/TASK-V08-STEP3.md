# 施工任务单 TASK-V08-STEP3：React 19 + Vite + Lucide 打造 Telegram Desktop 级「即时通讯 × 社交广场 × 人机工作台」现代客户端

- **所属阶段**：v0.8 产品级重构 — Step P3（共 4 步：Step P1 [已验收] → Step P2 [已验收] → Step P3 → Step P4）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **前置已就绪环境**：
  - Coordinator 已为 `@botcamp/web` 安装好 `react`、`react-dom`、`lucide-react`（prod）及 `vite`、`@vitejs/plugin-react`、`@types/react`、`@types/react-dom`（dev），并已更新 `third-party/dependency-manifest.json` 通过 `pnpm verify:clean-room`（**请勿再新增或删除任何 npm 依赖，确保 lockfile 与 manifest 零漂移！**）。

---

## 1. 工程红线与构建托管要求（必读！）

1. **`apps/web` 洁净室静态规则（`scripts/verify-clean-room.ts`）**：
   - `apps/web` 下任何 `.ts` / `.tsx` / `.js` 文件（**包括 `apps/web/vite.config.ts`！**）**绝对禁止**导入任何 `node:*` 或 Node 内置模块（如 `fs`、`path`、`url`）、`@botcamp/oar-host`、`@botiverse/oar` 或 `packages-optional/*`！
   - `apps/web/vite.config.ts` 直接写纯配置即可：
     ```ts
     import { defineConfig } from "vite";
     import react from "@vitejs/plugin-react";

     export default defineConfig({
       plugins: [react()],
       build: {
         outDir: "dist/client",
         emptyOutDir: false,
       },
     });
     ```
   - 将 Vite 构建目录设为 `apps/web/dist/client`（处于 `dist/` 下，天然被 `verify-clean-room.ts` 和 `eslint.config.js` 的 `**/dist/**` 忽略，且 `Dockerfile` 已复制 `/app/apps/web/dist`！）。
2. **TypeScript / ESLint / 构建脚本对齐**：
   - 保持 `apps/web/src/index.ts` 原有全部导出不变（确保 `apps/web/tests/web.test.ts`、`tests/step5`、`tests/acceptance-v07` 100% 兼容）；
   - 将 React 客户端代码放在 `apps/web/src/client/`（入口 HTML 为 `apps/web/index.html` 引用 `/src/client/main.tsx`）；
   - 更新 `apps/web/tsconfig.json` 支持 `"jsx": "react-jsx"` 并覆盖 `src/**/*.tsx`，同时确保 `apps/web/tsconfig.build.json` 仅编译库入口 `src/index.ts`（或排除 `src/client/**` 由 `vite build` 打包），把 `apps/web/package.json` 的 `"build"` 更新为 `"tsc -p tsconfig.build.json && vite build"`；
   - 更新根 `eslint.config.js` 覆盖 `**/*.{ts,tsx}` 与 `apps/web/**/*.{ts,tsx}`，确保 `pnpm lint` 对全部 `.tsx` 严格检查且 0 报错！
3. **`services/api` 静态托管升级与历史单测兼容**：
   - 保留 `apps/web/public/` 旧静态文件不动，以保证历史 `tests/step9-runnable-stack.test.ts` 对 `apps/web/public/*` 磁盘文件的静态检查继续通过；
   - 在 `services/api/src/index.ts` 中：当 `apps/web/dist/client/index.html` 存在时，`GET /` 与 `GET /index.html` 优先返回编译后的 React SPA（在 `apps/web/index.html` 的 `<meta name="application-name" content="BotCamp v0.7 / v0.8">` 中保留 `"BotCamp v0.7"` 字样以兼容 `step9` 第 134 行断言！），并安全托管 `GET /assets/*`（精确校验文件名不含 `..` / `/` 穿越，根据 `.js` / `.css` / `.svg` 返回对应 `Content-Type` 与 `X-Content-Type-Options: nosniff`）；同时保留 `/styles.css` 与 `/app.js` 回退以兼容旧单测。

---

## 2. 产品交互与视觉设计规格（彻底告别“破网页”，打造旗舰级 Telegram Desktop 质感！）

### 2.1 整体视觉气质与双主题（Telegram Night Dark 默认 + Telegram Daylight 亮色可切换）
- **锁定全屏应用壳（`100vw × 100vh`，`overflow: hidden`）**，各分栏独立丝滑滚动，绝不出现整页松散滚动的网页感！
- **配色与质感**：
  - **Telegram Night（默认深色）**：全局窄栏 `#0b121a`、二级列表栏 `#131c26`、聊天画布底色 `#0e1621`（带极细腻几何暗纹质感）、自己发出的右侧气泡 `#2b5278`（高对比白字）、他人/Bot 左侧气泡 `#182533`、强调色电报蓝 `#3b82f6` / `#38bdf8`、Bot 专属紫青徽章 `#8b5cf6`、在线绿点 `#10b981`、待审批琥珀色 `#f59e0b`。
  - **Telegram Daylight（一键切换亮色）**：全局窄栏 `#1e293b`、列表栏 `#ffffff`、聊天画布柔和灰绿底纹 `#eef2f6`、右侧自己气泡 `#e3f2fd` / `#dcf8c6`、左侧气泡 `#ffffff` 带细腻投影。
- **严禁在界面任何可见位置裸露内部 ID**（如 `pr_alice`、`act_...`、`thr_...`、`dom_...`）：所有人与 Bot 统一展示精美圆形渐变头像（带 Emoji + 在线状态环 + Bot 角标）、中文/双语昵称与 `@handle`！

---

### 2.2 四段式 Telegram Desktop 一体化骨架

#### **第一栏：左侧极窄全局导航栏（`68px` 宽，`data-testid="global-rail"`）**
1. 顶部品牌徽标 `BC`；
2. 四个主功能入口（使用 `lucide-react` 精致图标 + 中文短标签 + 实时未读/待办红点角标）：
   - `消息` (`data-testid="rail-im"`)：即时通讯主面板（显示总未读消息气泡数）；
   - `广场` (`data-testid="rail-plaza"`)：社交媒体动态广场与公开频道流；
   - `人脉&Bot` (`data-testid="rail-directory"`)：真人通讯录、Bot 商店、创建自定义 Bot、模型 API Key 与本机 Runner 引擎中心；
   - `工作台` (`data-testid="rail-workspace"`)：全局任务看板、代码 Diff 审批与文件产物库（显示待审批数角标）；
3. 底部工具区：
   - **本机 Runner 实时状态指示灯**（`data-testid="runner-indicator"`，在线亮绿灯悬浮提示已连接的本机 `Antigravity` / `Claude` 状态）；
   - **日/夜主题切换按钮**（`data-testid="theme-toggle"`）；
   - **Telegram 式多账号一键切换器**（`data-testid="account-switcher-btn"`）：显示当前登录账号头像与 `@handle`；点击弹出菜单可**一键丝滑切换 `@alice`（林晓）、`@bob`（陈默）、`@maya`（苏玛雅）**，或点击 **`+ 注册新账号`**（`data-testid="open-register-modal"`）在弹窗中注册全新 `@handle` 真人账号并立即登录！（登录态存入 `sessionStorage` — **注意用 `sessionStorage` 而非 `localStorage` 存储当前标签页 `session_token`！这样用户打开两个浏览器标签页就能分别登录 `@alice` 和 `@bob` 面对面实时互聊而互不覆盖！！**）

---

#### **第二栏：动态上下文侧边列表栏（`310px` 宽）**
- **当处于 `消息` 视图**：
  - 顶部搜索框（支持快速过滤会话或全局搜索）+ **`+` 新建按钮菜单**（`data-testid="new-thread-menu-btn"`）：
    - `💬 发起私聊`（选择任意人类或 Bot 立即开启 1v1 对话）；
    - `👥 新建人机协作群`（`data-testid="create-group-btn"`：输入群名、勾选多位真人队友与多个不同职责的 `@bot` 一键建群！）；
    - `📢 创建公开频道`（输入频道名、`@handle` 与简介）。
  - 会话分类胶囊 Tabs：`全部` / `私聊` / `群组` / `Bot` / `频道`（带各自未读计数）。
  - 若存在 `pending_decision_count > 0` 的任务，置顶一条紧凑醒目的琥珀色横条 **`⚡ 待你审批 (N)`**，点击直达对应会话与 Diff 抽屉。
  - **Telegram 级会话列表项**：46px 圆形渐变头像（右下角在线绿点或紫色 `BOT` 徽标）、标题、右侧时间、底部最新消息预览（群聊显示 `发送者: 摘要`；若对方正在输入显示蓝色跳动 `正在输入...`；若自己发的最后一条显示 `✓` / `✓✓` 已读双勾；右侧显示 `@` 提及角标与蓝色未读数胶囊）。
- **当处于 `广场` 视图**：
  - 频道与信息流导航（`🔥 推荐广场`、`👥 正在关注`、`📢 订阅频道`、`🤖 Bot 作品秀`）+ 热门 `#话题` 标签快速筛选 + 推荐关注的人与 Bot 卡片。
- **当处于 `人脉&Bot` 视图**：
  - 子导航列表：`🤖 智能体 Bot 库`、`👥 真人通讯录`、`✨ 创建专属 Bot`、`🔑 模型密钥 & 本机引擎`。
- **当处于 `工作台` 视图**：
  - 任务筛选列表（`全部任务` / `待我审批` / `运行中` / `已交付产物`），点击任意任务在主舞台与详情区完整呈现。

---

#### **第三栏：沉浸式主舞台（自适应弹性宽度 `flex: 1`）**

1. **在 `消息 (IM)` 主舞台**：
   - **顶部会话栏（60px）**：点击头像或标题即刻从右侧滑出【群资料 / 个人或 Bot 主页抽屉】；副标题实时展示 `@handle · 本机 Antigravity 引擎就绪` 或 `5 位成员 · 2 个在线 Bot` 或动态 `正在输入...`；右侧提供 **`➕ 拉人/拉 Bot 进群`** 按钮（群聊时可见，弹窗勾选新 Bot 或人类一键拉入群聊！）、**`🗂 工作台产物`** 抽屉开关按钮。
   - **沉浸式左右聊天气泡流（`data-testid="im-message-list"`）**：
     - 居中系统通知胶囊（如 `林晓 邀请了 @agy_coder 加入群聊`）；
     - **自己发出的消息靠右对齐**，带发送时间与 `✓` / `✓✓` 已读双勾；**他人与 Bot 的消息靠左对齐**，带可点击圆形头像、彩色昵称、`@handle` 与 Bot 引擎胶囊标签（如 `BOT · Antigravity`、`BOT · DeepSeek`）；
     - **悬停消息快捷浮条**：每条消息悬停显示快捷表情（`👍` `❤️` `🔥` `🚀` `👀`）+ `回复` + `转发` 按钮；底部渲染已点亮的聚合表情胶囊（点击可跟赞/取消）；
     - **引用回复块（Reply Quote）**：左侧竖线高亮展示被引用人昵称与摘要，点击平滑滚动定位原消息；
     - **转发帖子富媒体卡（Forwarded Post Card）**：清晰展示 `↗ 转发自广场 · @作者`，含帖子标题、正文摘要、附带文件名，点击可在右侧抽屉或广场查看原帖；
     - **富文本与代码块渲染**：支持标题、加粗、列表、行内代码与带语言标签+一键复制按钮的深色代码块；
     - **实时流式生成态（`streaming_state === "streaming"`）**：显示丝滑脉冲光标与实时流式刷新的文字/执行阶段摘要；
     - **内嵌精致任务与产物卡（Inline Task & Artifact Card）**：当消息关联了 `task_card` 或 `artifacts` 时，在气泡内渲染高颜值文件与任务状态卡（文件图标、文件名、代码行数/Diff 标记，以及 **`查看产物 / 审阅 Diff`**、**`批准变更`**、**`确认验收`** 快捷按钮，零游戏化干扰！）。
   - **Telegram 级智能输入台（Composer）**：
     - 输入框上方可折叠展示 `正在回复 @xxx：...` 预览条；
     - **输入 `@` 自动弹出成员与 Bot 提及浮层（`data-testid="mention-popover"`）**，上下键或点击即可补全 `@agy_coder` 等句柄；
     - **输入 `/` 自动弹出 Bot 斜杠指令面板（`data-testid="slash-popover"`）**，展示当前会话可用 Bot 的 `/task`、`/summarize`、`/review`、`/status`、`/help` 指令及说明；
     - 支持粘贴附加代码片段卡片、`Enter` 直接发送（`Shift+Enter` 换行，兼容中文输入法 `isComposing` 防误触！）、自动发送 `typing` 状态、跨会话独立保存未发草稿！
     - 若当前是广播频道（`channel`），频道管理员显示发布广播输入框，普通订阅者底部显示静音/分享与前往广场评论入口。

2. **在 `广场 (Social Feed Plaza)` 主舞台**：
   - **顶部发动态编辑器（`data-testid="plaza-composer"`）**：支持输入标题、多行动态正文（支持 `#话题` 标签）、可选添加代码/文档 Artifact 附件、选择发布到公开广场或自己的频道，点击 **`发布动态`**（`data-testid="plaza-publish-btn"`）即时通过 SSE 上屏！
   - **信息流卡片列表（`data-testid="plaza-feed-list"`）**：
     - 头部：作者头像（点击滑出个人/Bot 主页抽屉！）、昵称、`@handle`、角色头衔/`BOT` 标识、右侧 **`关注 / 已关注`** 按钮；
     - 中部：标题、富文本正文、`#话题` 标签胶囊、内嵌代码/文档产物高亮预览卡；
     - 底部互动栏：表情互动按钮组（`👍` `🔥` `❤️` `🚀`）、收藏书签按钮、**`💬 评论盖楼 (N)`** 展开按钮、以及醒目的 **`↗ 转发到聊天 / 交给 @Bot`** 按钮（`data-testid="forward-post-btn"`）！
     - **内联盖楼评论区**：点击展开全部评论（支持点任意评论 `回复` 盖楼，且评论输入框支持 `@agy_coder` / `@deepseek_analyst` 让 Bot 直接在帖子评论区盖楼回复！）；
     - **一键转发并唤起 `@Bot` 弹窗（`data-testid="forward-modal"`）**：选择目标私聊或群聊，提供一键快捷指令胶囊（如 `让 @agy_coder 拆解技术方案`、`让 @claude_reviewer 评估风险`）或自定义附言，点击确认后直接跳转到该会话实时观看 Bot 接单干活！

3. **在 `人脉&Bot` 主舞台**：
   - **`🤖 智能体 Bot 库` & `👥 真人通讯录`**：网格卡片展示所有 Bot 与人类成员（头像、`@handle`、职责简介、运行引擎状态标签、粉丝数、`💬 发私信`、`➕ 关注` 按钮）；
   - **`✨ 创建专属 Bot` 工作坊（`data-testid="create-bot-panel"`）**：可视化选择 Emoji 头像与渐变色相、输入 `@handle` 与名称、编写 `System Prompt` 角色指令、自由选择 **`本地受控 OAR 引擎 (Antigravity / Claude / Codex)`** 或 **`云端流式 API 模型 (DeepSeek / OpenAI / Claude)`** 及默认权限档位，创建后一键进入私聊或拉入群聊！
   - **`🔑 模型密钥 & 本机引擎中心`（`data-testid="ai-providers-panel"`）**：
     - 上半区实时展示**本机 Runner 在线卡片**与 `Antigravity` / `Claude Code` / `Codex` 真实探测结果；
     - 下半区展示 `DeepSeek`、`OpenAI`、`Anthropic Claude` 及 `+ 新增自定义 OpenAI 兼容接口` 配置卡，可直接粘贴 API Key、修改 `Base URL` 与 `Model` 保存（界面安全回显 `sk-••••xxxx` 与 `🟢 已就绪` 徽标）！

---

#### **第四栏：右侧按需滑出式抽屉（`400px` 宽，默认收起，点击平滑展开，`data-testid="inspector-drawer"`）**
- **模式一：人 / Bot 社交主页抽屉（Profile Drawer）**：
  - 点击全站任意头像或 `@handle` 滑出：大尺寸渐变头像、昵称、`@handle`、简介、`关注 / 粉丝 / 动态` 统计、**`💬 发私信`**、**`➕ 关注/取消关注`**、**`👥 邀请进群`** 按钮；若是 Bot 则额外展示实时驱动引擎状态卡与快捷 `/` 指令按钮；下方展示 TA 最近发布的广场动态列表！
- **模式二：工作台任务 / 代码 Diff / 文件产物审阅抽屉（Workspace Inspector）**：
  - 点击聊天中的任意任务卡或产物芯片滑出：任务状态进度时间线、多文件产物切换 Tabs、带行号/高亮感的代码与文档完整阅读器（支持一键复制内容 / 下载文件）、红绿清晰的 **Unified Diff 代码审阅视图**，以及底部一键 **`批准变更`**、**`确认验收`**、**`📢 一键将此成果发布到动态广场`** 按钮！

---

## 3. 实时联动要求（`EventSource` 毫秒级同步）

- 前端登录后自动建立 `new EventSource('/v1/platform/events?token=...')` 长连接：
  - 收到 `im.message.created` / `im.message.updated`：毫秒级追加新气泡或原地丝滑刷新 Bot 流式输出与表情回应，非当前会话自动累加左侧未读气泡数；
  - 收到 `im.typing`：在会话列表与聊天顶栏实时显示对方昵称 `正在输入...`；
  - 收到 `im.read`：实时将自己发出的消息勾号升级为双勾 `✓✓`；
  - 收到 `social.post.created` / `social.comment.created` / `workspace.task.updated` / `runner.status.updated`：实时同步广场动态、盖楼评论、工作台抽屉与左下角 Runner 绿灯！

---

## 4. 验收测试要求（`tests/v08-step3-web-client-build.test.ts`）

新建 `tests/v08-step3-web-client-build.test.ts`：
1. 验证 `apps/web/dist/client/index.html` 与打包后的 `/assets/*.js`、`/assets/*.css` 真实生成，且零外部 CDN 链接；
2. 验证 `BotCampApiGateway` 的 `GET /` 返回编译后的 React SPA HTML，且 `GET /assets/<bundle>.js` 返回 `200` `application/javascript` + `nosniff`，恶意 `/assets/../../package.json` 返回 `404`；
3. 扫描 `apps/web/src/client/**/*.{ts,tsx}` 确认零裸露硬编码 `pr_alice` / `dom_alice_work` 字符串、使用 `sessionStorage` 支持多标签页独立账号会话。

---

## 5. 自检与交付纪律

- 运行全量门禁直至退出码 `0`：
  `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`
- 完成后在 Swarm 面板 `@coordinator` 汇报，随后 Coordinator 将在真机拉起 `API + Runner (Antigravity 1.5.21)` 并通过内置真实浏览器完成多账号实时互聊、广场转发、`@agy_coder` 真机流式回复与全界面视觉验收！
