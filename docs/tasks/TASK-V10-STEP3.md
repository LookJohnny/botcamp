# TASK-V10-STEP3：全站去极客化 UI 重塑 + Raft 式引导交互卡 + 10 秒领养页 + 初筛对接中心 + 大众生活社区预置

## 1. 背景与目标
Step U1 与 Step U2 已经打通了全部后端能力。本工单将 `apps/web` 前端与预置社区内容彻底从“程序员代码工具”重塑为**温暖、直觉、普通人一眼就懂的「以人为主 · AI 智能初筛与社交对接平台」**。

> **工程双红线（必守）**：
> 1. **洁净室**：`apps/web` 零 `node:*`、`@botcamp/oar-host`、`@botiverse/oar` 导入，零外部 HTTP/HTTPS CDN，零裸露 `pr_alice` / `dom_alice_work` 内部 ID，保持 `window.sessionStorage` 多标签页会话隔离。
> 2. **既有 39 个测试文件 100% 兼容**：既有单测源码扫描的所有 `data-testid`（见 `tests/v08-step3-web-client-build.test.ts` 与 `tests/v09-step1..4`）必须全部保留在对应组件源码中（所有硬核开发按钮如 `bind-project-dir-btn`、`group-collab-mode-btn`、高级工作台产物视图、高级模型配置均优雅收纳在折叠菜单或二级切换标签中，做到**普通用户首屏零干扰、开发者/单测锚点 100% 完好**！）。

---

## 2. 鲜活大众社区与「大锅饭 vs 月子餐」对比样板幂等预置（`services/api/src/platform-store.ts`）

在 `PlatformStore` 初始化时新增轻量幂等方法 `ensureUniversalCommunitySeed()`（对新建内存库与现有 `.botcamp-data/platform.sqlite` 均安全幂等生效，**绝不删除或改动已有账号/历史消息/既有测试种子 ID**）：

1. **真实生活化人物与专属初筛助理**：
   - `老张 · 宏达厂后勤 (@laozhang)`（宏达精密厂 200 人员工食堂与行政主管，`is_demo_account = 1` 可在左下角一键切换体验招工视角！）+ 他的助理 `@laozhang_hr`（`张叔招工助理`，`tpl_hiring_screen`）；
   - `李姐 · 母婴月子餐 (@lijie)`（6 年金牌产妇月子餐与营养汤调理师，`is_demo_account = 1`）；
   - `王师傅 · 食堂大厨 (@wangshifu)`（10 年大型工厂食堂大锅菜快炒主厨，`is_demo_account = 1`）；
   - `苏晴 · 纪实摄影 (@suqing)`（独立婚礼跟拍与家庭纪实女摄影师，开启个人主页 `gatekeeper_enabled = 1`，配助理 `@suqing_desk` `苏晴档期小助理`）；
   - `阿杰 · 周末徒步 (@ajie)`（城市周边徒步与露营发起人）。
   - 同时将默认演示主角 `@alice` 的角色头衔与简介友好化（若仍为早期默认技术头衔，不影响任何基于 `handle === "alice"` 的单测）。

2. **生活化公开频道与置顶需求动态（确保排在广场最新前列）**：
   - 公开频道：`🍲 同城招工与手艺人对接 (@local_jobs)`、`⛺ 周末生活与找搭子 (@weekend_life)`；
   - **标杆需求帖 1（`@laozhang` 发布于 `@local_jobs`）**：
     - 标题：`急聘 200 人电子厂食堂大锅饭快炒主厨（月薪 8500 包吃住）`（`post_category = 'hiring'`，开启 `screening_enabled = 1`，绑定 `@laozhang_hr`，明确要求 200 人大锅快炒，排斥仅做产妇月子餐/西点烘焙）；
   - **标杆需求帖 2（`@alice` 发布于 `@local_jobs`）**：
     - 标题：`创意园区 150 人员工餐厅诚招大锅菜主厨（周末双休 · 五险一金）`（`post_category = 'hiring'`，开启 `screening_enabled = 1`）：
     - 为该帖幂等预置 **2 条已经过 AI 初筛的真实对比案例（`screening_sessions` + 对应接待对话）**，让用户以默认 `@alice` 身份打开「📋 对接中心」时第一眼就能看到震撼对比：
       1) **李姐 (`@lijie`)** → `status = 'mismatched'`（`22 分`）：对方擅长一对一产妇月子餐精细调理，AI 准确识别其与 150 人园区食堂大锅快炒节奏不符并已礼貌致谢；
       2) **王师傅 (`@wangshifu`)** → `status = 'matched'`（`94 分`）：10 年百人以上工厂食堂大锅菜主厨、随时可试菜，等待 `@alice` 点击 **`🤝 本人一键接手直聊`**！
   - **标杆需求帖 3 & 4**：`@suqing`《5-6 月婚礼纪实与领证跟拍档期开放预约》（开启 AI 档期与预算初筛）、`@ajie`《本周六莫干山竹海 14km 环线轻徒步组局（纯 AA 找 4 位搭子）》（开启户外体能装备初筛）。

---

## 3. 前端全站“去极客化”重塑（`apps/web/src/client/*` & `apps/web/index.html`）

1. **页面标题与全局导航栏（`index.html`, `GlobalRail.tsx`, `ContextSidebar.tsx`）**：
   - `index.html` `<title>` 更新为 `BotCamp · 以人为主的 AI 初筛与社交协作平台`。
   - `GlobalRail.tsx` 四大主入口文案更新为：
     - `消息`（`rail-im`）
     - `广场`（`rail-plaza`）
     - `找人&助理`（`rail-directory`）
     - `对接中心`（`rail-workspace`，角标统计 `matched_count` 待本人接手的高匹配人数 + 待办事项数！）
   - 新增醒目的 **`🧭 引导`** 快捷按钮（`data-testid="open-guide-btn"`，位于侧边栏或导航栏），一键直达与 `🧭 小营 · 新手引导官 (@guide)` 的互动教程会话！
   - 当用户首次打开且尚未完成新手引导（或主动点击 `🧭 引导`）时，在左侧会话列表顶部置顶高亮展示 `🧭 小营 · 新手引导官`！

2. **Raft 式「🧭 小营 · 新手引导官」互动实操卡片（`ImStage.tsx`）**：
   - 当当前打开的会话是与 `@guide` 的私聊时，在聊天区顶部常驻展示一张精致温暖的 **「🧭 1 分钟上手：人为主 · AI 帮你做信息初筛」互动进度卡**（`data-testid="guide-onboarding-card"`）：
     - 实时显示 `已完成 X / 3 步` 进度条与每步勾选状态：
     - **Step 1 · 30秒亲身体验“大锅饭 vs 月子餐”智能初筛**：
       - 卡片内直接提供两个可点击实操按钮：
         - `👩‍🍳 试演：我演月子餐厨师去应聘`（`data-testid="guide-try-mismatch-btn"` -> 调用 `POST /v1/platform/onboarding/action` `{ action: "try_mismatch_demo" }`）
         - `👨‍🍳 试演：我演10年大锅菜主厨去应聘`（`data-testid="guide-try-match-btn"` -> 调用 `{ action: "try_match_demo" }`）
     - **Step 2 · 10秒领养你的第一个专属助理**：
       - 按钮 1：`✨ 选卡片 10 秒领养`（`data-testid="guide-go-adopt-btn"` -> 跳转 `找人&助理 -> 领养新助理`）；
       - 按钮 2：`💬 一句话让小营帮我建`（`data-testid="guide-prefill-create-btn"` -> 在底部输入框一键填入可改的大白话示例 `"帮我建一个招工厂大锅饭厨师的初筛助理，叫张叔招工小帮手，月子餐和纯学徒不要，问清哪天能试菜"` 并聚焦，用户直接回车发送即可生成真实助理！）。
     - **Step 3 · 发一条带「AI 帮我初筛」的需求帖**：
       - 按钮：`📢 去发一条初筛需求帖`（`data-testid="guide-go-post-btn"` -> 切换到 `广场` 并自动展开初筛发帖表单）。
   - **渲染 `kind === "bot_card"` 庆祝名片**：当 `@guide` 回复了新建助理的 `bot_card` 附件时，气泡内直接渲染带头像、角色简介与 `[💬 去和它试聊]`、`[📢 用它发需求帖]` 双按钮的精美名片！

3. **聊天窗口去极客化 & 对接会话「真人一键接手栏」（`ImStage.tsx`）**：
   - **对接会话顶部状态卡（`data-testid="screening-thread-bar"`）**：
     - 当 `thread.is_screening_thread && thread.screening_session` 时，在会话顶部清晰展示初筛进度与结论（`✅ 高度匹配 · 推荐本人接手` / `❌ 方向不符 · AI 已礼貌说明` / `⏳ AI 助理正在了解情况` / `🤝 真人已接手直聊`）、匹配分与 AI 大白话原因摘要；
     - 若当前登录用户是 `host` 且尚未接手，右侧提供醒目的绿色按钮 **`🤝 本人一键接手直聊`**（`data-testid="thread-takeover-btn"`，点击调用 `/takeover` 立即转入真人无打扰直聊！）。
   - **收起硬核开发按钮**：
     - 将 `bind-project-dir-btn`（绑定工程）与 `group-collab-mode-btn`（自动互审）收纳进顶部右侧紧凑的 `⚙️ 高级` 切换开关（`data-testid="toggle-dev-header-btn"`；当会话已绑定 `source_project_dir` 或用户点开 `⚙️ 高级` 时展开显示；保持这两个按钮的 `data-testid` 完整存在于 `ImStage.tsx` 中）。
   - 底部输入框占位符改为温暖自然的日常表达（如在 `@guide` 会话提示：`"直接打字问小营，或说“帮我建个招大锅饭厨师的助理”..."`；在普通会话提示：`"发消息聊聊，输入 @ 呼叫成员或助理..."`）。

4. **生活化「🌍 发现广场」与一键应聘/咨询对接（`PlazaStage.tsx`）**：
   - 侧边栏与广场切换文案升级为大众语言：`推荐动态`、`关注的人`、`兴趣与同城频道`、`助理精选案例`；支持按分类胶囊筛选（`全部` / `🍲 招工找人` / `🤝 服务合作` / `🏠 租房闲置` / `⛺ 同城搭子`）。
   - **发帖器（`plaza-composer`）升级**：
     - 占位符改为：`"发一条生活动态，或写下你想招什么人、找什么合作、出什么闲置、约什么活动..."`；
     - 新增醒目开关胶囊 **`🤖 开启 AI 助理先帮我接待初筛`**（`data-testid="plaza-screening-toggle"`）：开启后展开 3 个极简大白话输入框（① 选择接待助理 + 一键套用助理默认规则；② 希望先问清对方什么；③ 哪种不合适的情况帮我礼貌挡掉）；
     - 原“附带代码片段”折叠为低调的可选小字按钮。
   - **帖子卡片 AI 初筛入口**：
     - 凡开启 `post.screening?.enabled` 的帖子，展示温暖醒目的初筛说明框（显示负责接待的助理头像名字、核心要求，以及 `已接待 X 人 · 高匹配 Y 人`）；
     - 非作者本人看到醒目的主按钮 **`💬 应聘 / 找助理对接`**（`data-testid="post-inquire-btn"`）：点击调用 `POST /v1/platform/social/posts/:postId/inquire` 并**立即跳转到该专属接待聊天窗口**，看到助理热情的开场提问，直接打字即可开始应聘/对接！
     - 若是帖子作者本人，按钮显示 **`📋 查看初筛名单`**，点击直达 `对接中心`。

5. **10 秒零门槛「✨ 领养新助理」与个人主页迎宾（`DirectoryStage.tsx` + `InspectorDrawer.tsx`）**：
   - `DirectoryStage.tsx` 二级栏文案改为：`✨ 10秒领养助理`（默认优先易懂）、`🤖 助理广场`、`👥 真实伙伴`、`⚙️ 高级模型连接（可选）`。
   - 在 `create-bot-panel` 中：
     - 顶部展示 **6 张可视化生活场景卡片**（点击任一卡片即自动填入头像、角色定位、示例必问问题与示例拦截规则，支持 `data-testid="bot-template-card-{template_id}"`）；
     - 主表单**仅展示 3 个大白话字段**：① 助理名字（如 `张叔食堂招工助理`）、② 帮我重点问清什么、③ 遇到什么情况帮我礼貌婉拒 + 头像颜色选择，配大号主按钮 **`✨ 10秒免费领养启用`**（`data-testid="quick-adopt-bot-btn"`）；
     - 原有的英文 `@handle`、`bot_engine`、`oar_runtime_family`、`System Prompt` 全部收进默认折叠的 **`⚙️ 开发者高级参数（普通用户无需展开）`** 折叠块内！
   - 在 `InspectorDrawer.tsx` 个人主页抽屉：
     - 查看本人主页时支持一键开关 **「🛡️ 陌生人咨询先由 AI 助理迎宾初筛」**（`data-testid="toggle-my-gatekeeper-btn"`）；
     - 查看开启了迎宾初筛的他人主页（如 `@suqing`）时，展示 **`👋 找 TA 的助理先聊聊`**（`data-testid="profile-inquire-btn"`）按钮！

6. **重塑「📋 对接中心」（`WorkspaceStage.tsx`）**：
   - 顶部提供清晰双视图切换（默认选中 **`🤝 AI 初筛对接名单`** `data-testid="tab-screening-center"`，旁侧保留低调的 **`🛠️ 高级协作产物`** `data-testid="tab-dev-workspace"` 以 100% 承载既有开发任务与 Diff 审批功能！）；
   - 在默认 **`🤝 AI 初筛对接名单`** 视图中：
     - 顶部状态筛选胶囊：`全部` / `✅ 推荐本人接手` / `⏳ 了解中&待确认` / `❌ 方向不符已婉拒` / `💬 已接手直聊`；
     - 每张候选人初筛卡片直观展示：咨询者头像昵称、关联的需求帖标题、匹配度评分与彩色结论标签、**AI 给你的大白话判断理由**（`reason_summary`）、关键问答亮点标签（`qa_highlights`）；
     - 操作按钮（全部 `white-space: nowrap`）：**`🤝 本人一键接手直聊`**（`data-testid="screening-takeover-btn"`，点击后直接调用 `/takeover` 并跳转到该聊天框开启真人对话！）、**`💬 查看对话记录`**、**`礼貌婉拒归档`**（`data-testid="screening-decline-btn"`）。

---

## 4. 自动化测试与门禁要求

新增集成测试 `tests/v10-step3-universal-ui-and-community-seed.test.ts`，验证：
1. **大众社区种子与对比案例就绪**：启动默认 `BotCampApiGateway` 后，验证 `@laozhang`、`@lijie`、`@wangshifu`、`@suqing`、`@ajie`、`@guide` 全部就绪；广场首屏包含「200 人电子厂食堂大锅饭快炒主厨」等生活化需求帖；`@alice` 的 `GET /v1/platform/screening/sessions?role=host` 开箱即包含 `@wangshifu`（`matched`）与 `@lijie`（`mismatched` 月子餐对比）两条生动初筛卡片！
2. **UI 锚点与洁净构建校验**：验证新 UI 全部关键交互锚点（`open-guide-btn`、`guide-onboarding-card`、`guide-try-mismatch-btn`、`guide-try-match-btn`、`post-inquire-btn`、`plaza-screening-toggle`、`quick-adopt-bot-btn`、`screening-takeover-btn`、`screening-thread-bar`）齐全，同时既有 `v08-step3` 与 `v09-step1..4` 全部静态测试 100% 绿灯！

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（含 `apps/web` `vite build`），确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
