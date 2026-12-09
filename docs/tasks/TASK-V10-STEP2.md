# TASK-V10-STEP2：零门槛 10 秒领养 Bot 后端 & Raft 式「🧭 小营 · 新手引导官（`@guide`）」互动教程与对话式建 Bot

## 1. 背景与目标
普通用户不需要理解什么是 `@handle`、`System Prompt`、`API Key`、`CLI` 或 `managed_workspace`。本工单落地两个让小白用户 10 秒爱上 BotCamp 的核心引擎：
1. **零门槛 10 秒领养/创建助理 Bot**：提供 6 套接地气的日常生活/工作模板，`POST /v1/platform/bots` 支持**免填英文 `handle`（后端自动生成唯一短标识）、免填底层引擎参数（自动智能绑定当前可用 AI 引擎）、用大白话填“帮我问什么 / 帮我拦什么”即可一键启用**；
2. **学 Raft 的置顶互动引导 Bot ——「🧭 小营 · 新手引导官（`@guide`）」**：
   - 每个人类用户会话列表自动拥有与 `@guide` 的专属对话，内含 **3 步可交互新手进度追踪**；
   - 支持一键点击试演**「👩‍🍳 我演月子餐厨师去应聘大锅饭」vs「👨‍🍳 我演 10 年大锅菜主厨去应聘」**互动沙盒；
   - 支持**直接在 `@guide` 聊天框里用一句大白话创建真实助理 Bot**（例如用户直接发：*“帮我创建一个招工厂大锅饭厨师的助理，叫张叔招工助手，月子餐和学徒不要，问清哪天能试菜”*，`@guide` 当场为用户创建好真实可用的助理 Bot 并返回交互卡片！）。

> **兼容性铁律**：保持 100% SQLite 幂等无损热迁移，且保证既有 38 个测试文件（137 个用例，含所有老版显式传 `handle` / `bot_engine` 的测试）零回归全绿！

---

## 2. 零门槛 10 秒领养 Bot 与场景模板（`services/api`）

1. **内置 6 大生活/协作场景模板（`GET /v1/platform/bots/templates`）**：
   返回只读模板列表 `BotScenarioTemplateView[]`（每项含 `template_id`、`title`、`subtitle`、`category`、`avatar_emoji`、`avatar_hue`、`default_name_suffix`、`default_role_title`、`sample_ask_questions`、`sample_reject_rules`、`sample_welcome`）：
   - `tpl_hiring_screen`：`🍲 招聘找人初筛官`（帮工厂/门店/团队先聊应聘者，过滤工种方向不对口的人选，如区分食堂大锅菜与产妇月子餐）
   - `tpl_rental_idle`：`🏠 租房与闲置接待员`（帮房东/卖家先确认起租时间、人数养宠或诚意价格，挡掉二手贩子恶意压价）
   - `tpl_biz_gatekeeper`：`🤝 商务与客户把关人`（帮手艺人/摄影师/店主问清档期、需求与预算，礼貌回绝群发推销广告）
   - `tpl_event_buddy`：`⛺ 组局找搭子管家`（徒步/球局/拼车报名登记，确认体能装备与时间安排）
   - `tpl_group_secretary`：`📣 社群迎新小秘书`（在群里热情接待新人、解答常见群规问题、汇总讨论重点）
   - `tpl_daily_helper`：`💡 贴心日常百事通`（帮写招工启事、润色通知文案、列采购清单与出主意）

2. **`platform_actors` 幂等扩展助理业务规则列**：
   - 新增列：
     - `bot_template_id TEXT DEFAULT NULL`
     - `bot_ask_questions TEXT NOT NULL DEFAULT ''`
     - `bot_reject_rules TEXT NOT NULL DEFAULT ''`
   - 在 `PublicActorView` 中暴露 `owner_handle: string | null`、`bot_template_id: string | null`、`bot_ask_questions: string`、`bot_reject_rules: string`（这样前端在发需求帖或设置个人主页迎宾选择某个助理 Bot 时，可自动带出该助理预设的提问与排除规则！）。

3. **升级 `POST /v1/platform/bots`（兼容极简模式与开发者高级模式）**：
   - **`handle` 变为可选**：若前端未传 `handle` 或传空字符串，服务端自动生成形如 `asst_<ownerHandle前8位>_<4位随机字母数字>` 的唯一合法 `handle`（碰撞时自动重试）；若显式传了 `handle`，仍按原规则校验（100% 兼容老单测！）。
   - **支持大白话参数 `template_id`、`ask_questions`、`reject_rules`**：
     - 当用户未手写专业 `system_prompt` 时，根据所选模板 + `display_name` + `ask_questions` + `reject_rules` 自动组装温暖得体的中文 `system_prompt`、`bio`、`role_title` 与生活化快捷指令！
   - **智能引擎自动绑定（当 `bot_engine` 未传或传 `"auto"` 时）**：
     - 自动检查当前实例环境：
       1) 若已有配置了非空 `api_key` 的云端 Provider -> 自动绑定 `bot_engine = "cloud_api"` 及该 Provider；
       2) 否则若本机 Runner 在线且存在 `available` 的本地运行时（如 `antigravity`） -> 自动绑定 `bot_engine = "local_oar"`、`oar_runtime_family = "antigravity"`、`default_permission_profile = "read_only_probe"`；
       3) 否则绑定 `bot_engine = "builtin"`、`default_permission_profile = "read_only_probe"`。
     - **全天候对话兜底升级（`BotOrchestrator`）**：对于普通用户创建的助理 Bot（特别是 `builtin` 引擎，或通过模板创建的 `read_only_probe` 轻量接待助理在离线无 Runner 时），在普通私聊/群聊被提问时也提供温暖、贴合其 `bot_ask_questions / bot_reject_rules / bio` 人设的确定性/智能回复（在线有真实引擎时优先调用真实引擎！注意：保留原有开发者专属测试 Bot 如显式创建的无模板 `local_oar` `@agy_coder` 与 Step N2/N4 离线诊断单测的原行为不变，确保既有 38 个测试文件 100% 绿灯！）。
   - 创建成功后，若该人类用户的 `platform_onboarding_progress.step2_bot_adopted === 0`，自动将其更新为 `1` 并记录 `adopted_bot_handle`！

---

## 3. Raft 式「🧭 小营 · 新手引导官（`@guide`）」互动教程与对话式建 Bot

1. **内置引导官账号与新手进度表（`services/api/src/platform-store.ts`）**：
   - 幂等补种官方引导官 `@guide`：
     - `actor_id: "act_bot_guide"`、`handle: "guide"`、`display_name: "小营 · 新手引导官"`、`avatar_emoji: "🧭"`、`avatar_hue: 168`、`role_title: "BotCamp 官方向导 · 1 分钟玩转 AI 初筛"`、`bot_engine: "builtin"`。
   - 新建 `platform_onboarding_progress` 表：
     - `actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE`
     - `guide_thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE SET NULL`
     - `step1_demo_done INTEGER NOT NULL DEFAULT 0`（体验过 AI 初筛案例）
     - `step2_bot_adopted INTEGER NOT NULL DEFAULT 0`（已领养/创建首个助理 Bot）
     - `step3_post_published INTEGER NOT NULL DEFAULT 0`（已发布带 AI 初筛的需求动态或开启个人主页迎宾）
     - `adopted_bot_handle TEXT DEFAULT NULL`
     - `updated_at TEXT NOT NULL`
   - **自动置顶引导会话 `ensureGuideOnboardingThread(actorId)`**：
     - 对所有新注册人类账号（`registerHumanAccount`）以及现有存量人类账号（在 `listThreadsForActor` / `getOnboardingState` 时幂等确保），自动确保存在与 `@guide` 的私聊会话（默认 `pinned = 1` 置顶在左侧会话列表顶部），且首条欢迎消息温暖清晰地介绍三步上手玩法，零程序员术语！
   - 当用户通过 `POST /v1/platform/social/posts` 发布开启了 `screening.enabled === true` 的帖子（或通过 `PATCH /v1/platform/profiles/me` 开启 `gatekeeper.enabled === true`）时，自动将 `step3_post_published` 置为 `1`！

2. **新手引导状态与一键互动沙盒路由（`services/api/src/platform-routes.ts`）**：
   - `GET /v1/platform/onboarding/state`：
     - 返回 `{ guide_thread_id, step1_demo_done, step2_bot_adopted, step3_post_published, completed_count, total_steps: 3, is_all_completed, adopted_bot: PublicActorView | null, templates: BotScenarioTemplateView[] }`。
   - `POST /v1/platform/onboarding/action`，请求体 `{ action: "try_mismatch_demo" | "try_match_demo" | "reset_progress" }`：
     - **`try_mismatch_demo`（实操试演 A：扮演产妇月子餐厨师去应聘 200 人工厂大锅饭）**：
       - 在当前用户的 `@guide` 会话中插入一条模拟体验消息：`👩‍🍳【互动试演】假设老张发帖招“200人电子厂食堂大锅饭快炒主厨”，我来应聘：“你好，我做了6年高端产妇月子餐和营养汤，想应聘厨师岗位！”`；
       - `@guide` 立即回复生动直观的演示卡片消息：展示 AI 助理一方面礼貌温和回复应聘者，另一方面向招工者老张输出**【❌ 初筛结论：方向不符（22分）· 擅长一对一产妇月子餐精细调理 vs 岗位需 200 人工业食堂大锅快炒】**，并将 `step1_demo_done` 置为 `1`，广播 `im.message.created` 与 `onboarding.updated` SSE 事件！
     - **`try_match_demo`（实操试演 B：扮演 10 年电子厂大锅菜主厨去应聘）**：
       - 插入模拟应聘消息：`👨‍🍳【互动试演】我来应聘：“我在千人厂食堂干了10年大锅菜主厨，颠大勺快炒出餐稳，后天就能来试菜！”`；
       - `@guide` 立即回复展示**【✅ 初筛结论：高度匹配（95分）· 推荐老张本人一键接手直聊】**，解释点下「本人接手」后助理立即安静退后、两位真人直接对接，并将 `step1_demo_done` 置为 `1`！
     - **`reset_progress`**：重置 3 步状态为 `0` 并发送一条重新开始引导提示。

3. **在 `@guide` 会话中「一句话自然语言帮你创建真实助理 Bot」（`BotOrchestrator` / 引导编排器）**：
   - 当人类用户在与 `@guide` 的私聊中发送消息时：
     - 若识别到创建/领养助理意图（例如包含 `创建` / `建一个` / `建个` / `领养` / `做个` / `想要一个` / `搞个` + `助理` / `助手` / `机器人` / `初筛` / `bot` 等，或者用户直接描述需求如 *"帮我建个招大锅饭厨师的初筛助理，叫宏达招工官，月子餐不要，问清哪天能试菜"*）：
       - 自动提取（支持结合当前在线 AI 或精准中文槽位提取器）：
         1) 助理昵称 `display_name`（如提取“叫XXX”/“名字是XXX”，未提则按场景给亲切默认名如 `"{用户名}的招工初筛助理"`）；
         2) 匹配最佳 `template_id`（招聘/招工/厨师 -> `tpl_hiring_screen`，租房/闲置 -> `tpl_rental_idle`，摄影/合作/商务 -> `tpl_biz_gatekeeper`，徒步/活动/搭子 -> `tpl_event_buddy` 等）；
         3) 提取 `ask_questions` 与 `reject_rules`；
       - **真实调用 `store.createBotActor(...)` 在数据库创建该用户所属的新助理 Bot**，更新 `step2_bot_adopted = 1`；
       - `@guide` 回复庆祝消息（并在消息 `attachments` 或新增扩展字段/结构化摘要中附带新创建的助理信息，让前端气泡可直接展示该助理名片及「去试聊」「用它发需求帖」按钮）！
     - 若用户发的是其他日常咨询（如 *"这平台怎么用？"*、*"怎么发帖找人？"*），`@guide` 用亲切通俗的大白话解答并引导下一步操作。

---

## 4. 自动化测试要求

新增集成测试 `tests/v10-step2-zero-jargon-bot-and-guide.test.ts`，覆盖并断言：
1. **零门槛 10 秒建 Bot（免 `@handle`、免引擎参数、模板规则自动合成与引擎自动优选）**：
   - 获取 `GET /v1/platform/bots/templates` 确认 6 大生活场景模板齐全且全中文零技术黑话；
   - 新用户仅传 `{ display_name: "老张食堂招工助理", template_id: "tpl_hiring_screen", ask_questions: "做过多少人大锅菜？哪天能试菜？", reject_rules: "只做月子餐或西点的不合适" }`（**不传 `handle`、不传 `bot_engine`、不传 `system_prompt`**）调用 `POST /v1/platform/bots` -> 断言 `201` 创建成功，自动生成合法唯一 `handle`，自动合成 `system_prompt`，暴露 `bot_ask_questions` / `bot_reject_rules`，且立刻可用于发布大锅饭招聘初筛帖并完成初筛闭环！
2. **Raft 式 `@guide` 置顶引导会话 + 3 步进度追踪 + 互动试演按钮**：
   - 新注册用户调用 `GET /v1/platform/im/threads` 确认顶部自动包含置顶的 `小营 · 新手引导官 (@guide)` 会话及首条欢迎指引；
   - 调用 `POST /v1/platform/onboarding/action`（`try_mismatch_demo` 与 `try_match_demo`）-> 断言 `step1_demo_done === true`，`@guide` 会话新增直观的月子餐 vs 大锅饭对比试演消息；
   - 用户创建助理后 `step2_bot_adopted === true`；用户发布开启 `screening` 的广场帖后 `step3_post_published === true`、`is_all_completed === true`！
3. **在 `@guide` 聊天框用一句大白话直接生成真实助理 Bot**：
   - 用户在 `@guide` 会话发送纯自然语言：*"帮我建一个招工厂大锅饭厨师的初筛助理，叫宏达招工小帮手，月子餐和纯学徒不要，问清最快哪天能来试菜"*；
   - 断言无需任何斜杠命令或表单，`PlatformStore` 中真实新增了归属该用户的 `宏达招工小帮手` Bot（准确提取了 `reject_rules` 含月子餐、`ask_questions` 含试菜），`@guide` 回复了创建成功消息，且 `onboarding.step2_bot_adopted === true`！

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`，确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
