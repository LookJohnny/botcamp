# TASK-V10-STEP1：广场需求帖 + 个人主页「AI 语义初筛 → 结论卡 → 真人一键接手」后端核心引擎

## 1. 背景与目标
为支撑“以人为主、AI 为辅做语义信息初筛与对接（如招聘工厂 200 人大锅饭快炒厨师时，精准识别并礼貌区分前来应聘的产妇月子餐厨师，把真正对口的大锅菜师傅推荐给招工者本人直接聊）”的核心产品闭环，本工单落地完整的初筛与真人交接后端引擎。

> **兼容性铁律**：
> 1. 所有 SQLite 结构变更必须通过 `CREATE TABLE IF NOT EXISTS` 与 `PRAGMA table_info(...)` 幂等无损热迁移，严禁删除或破坏现有 `.botcamp-data/platform.sqlite`；
> 2. 100% 保持既有 `v0.7` / `v0.8` / `v0.9` 全部 37 个测试文件零回归通过！

---

## 2. 数据模型扩展（`services/api/src/platform-store.ts`）

1. **广场帖子初筛配置（`social_posts` 幂等新增列）**：
   - `post_category TEXT NOT NULL DEFAULT 'general'`（如 `'general' | 'hiring' | 'service' | 'marketplace' | 'event' | 'tech'`）
   - `screening_enabled INTEGER NOT NULL DEFAULT 0`
   - `screening_bot_actor_id TEXT DEFAULT NULL`
   - `screening_goal TEXT NOT NULL DEFAULT ''`（大白话核心要求，如 `"招聘200人员工食堂大锅饭快炒主厨，月薪8500包吃住"`）
   - `screening_questions TEXT NOT NULL DEFAULT ''`（必问问题，如 `"做过多少人规模的大锅菜？最快哪天能试菜上岗？"`）
   - `screening_reject_rules TEXT NOT NULL DEFAULT ''`（不合适情况说明，如 `"仅做过产妇月子餐、精致小炒私房菜、西点烘焙或纯学徒的方向不符"`）
   - 在 `PlatformSocialPostView` 中暴露：
     - `post_category: string`
     - `screening: { enabled: boolean; bot: PublicActorView | null; goal: string; questions: string; reject_rules: string; inquiry_count: number; matched_count: number } | null`
   - `POST /v1/platform/social/posts` 支持传入 `post_category` 与 `screening?: { enabled: boolean; bot_handle?: string; goal?: string; questions?: string; reject_rules?: string }`（若开启 `enabled: true` 且未显式传 `bot_handle`，自动选用作者名下的助理 Bot 或平台默认通用初筛助理 Bot！）。

2. **个人主页「AI 迎宾初筛」配置（`platform_actors` 幂等新增列）**：
   - `gatekeeper_enabled INTEGER NOT NULL DEFAULT 0`
   - `gatekeeper_bot_actor_id TEXT DEFAULT NULL`
   - `gatekeeper_welcome_tip TEXT NOT NULL DEFAULT ''`
   - `gatekeeper_rules TEXT NOT NULL DEFAULT ''`（如 `"先帮我问清对方来意、合作事项与预算，推销广告礼貌回绝"`）
   - 在 `PublicActorView` / `SocialProfileDetailView` 中暴露 `gatekeeper: { enabled: boolean; bot_handle: string | null; welcome_tip: string; rules: string } | null`，并在 `PATCH /v1/platform/profiles/me`（及新增或兼容更新个人设置接口）中支持修改本人 `gatekeeper` 配置！

3. **对接会话扩展（`im_threads` 幂等新增列）**：
   - `is_screening_thread INTEGER NOT NULL DEFAULT 0`
   - `screening_session_id TEXT DEFAULT NULL`
   - 在 `PlatformThreadSummary` 中暴露 `is_screening_thread: boolean` 与 `screening_session: ScreeningSessionView | null`。

4. **新建 `screening_sessions` 表（AI 初筛与真人接手台账）**：
   - 字段：
     - `session_id TEXT PRIMARY KEY`
     - `source_kind TEXT NOT NULL CHECK (source_kind IN ('post', 'profile'))`
     - `source_post_id TEXT REFERENCES social_posts(post_id) ON DELETE SET NULL`
     - `host_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`（需求发布方 / 主人）
     - `applicant_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`（前来应聘 / 咨询的真人）
     - `assistant_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`（负责接待初筛的助理 Bot）
     - `thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE`
     - `title TEXT NOT NULL`（如 `"应聘咨询：200人员工食堂大锅饭主厨"`）
     - `criteria_summary TEXT NOT NULL DEFAULT ''`
     - `reject_rules TEXT NOT NULL DEFAULT ''`
     - `questions_to_ask TEXT NOT NULL DEFAULT ''`
     - `status TEXT NOT NULL DEFAULT 'collecting' CHECK (status IN ('collecting', 'matched', 'borderline', 'mismatched', 'handed_off', 'declined'))`
     - `status_label_zh TEXT NOT NULL DEFAULT 'AI 正在了解情况'`
     - `match_score INTEGER DEFAULT NULL`（`0..100`）
     - `applicant_summary TEXT NOT NULL DEFAULT ''`（对方自述背景提炼）
     - `reason_summary TEXT NOT NULL DEFAULT ''`（AI 给主人的大白话判断依据，如 `"应聘者擅长一对一产妇月子餐精细调理，与岗位所需的200人工业食堂大锅快炒场景不匹配"`）
     - `qa_highlights_json TEXT NOT NULL DEFAULT '[]'`（关键问答要点数组 `string[]`）
     - `handed_off_at TEXT DEFAULT NULL`
     - `created_at TEXT NOT NULL`
     - `updated_at TEXT NOT NULL`
   - 导出完整的 `ScreeningSessionView`（包含 `host: PublicActorView`、`applicant: PublicActorView`、`assistant_bot: PublicActorView`、`source_post_title: string | null` 等前端直用字段，零裸露内部 ID！）。

---

## 3. 核心业务路由与 AI 语义初筛编排（`platform-routes.ts` + `bot-orchestrator.ts`）

1. **一键发起咨询/应聘对接路由**：
   - **从广场帖子发起**：`POST /v1/platform/social/posts/:postId/inquire`，可选请求体 `{ initial_message?: string }`：
     - 校验调用者不能对接自己发的帖子（本人点击可直接查看该帖收到的初筛列表）；
     - 幂等查找或创建 `(source_post_id, applicant_actor_id)` 对应的专属对接会话（`thread_kind = "group"`、`is_screening_thread = 1`，成员包含：`host`、`applicant`、`assistant_bot`）：
       - 首次创建时，由 `assistant_bot` 自动发送一条热情得体的**开场迎宾消息**（例如：`👋 您好 @{applicant.display_name}！我是 {host.display_name} 的对接助理。关于「{post.title}」，为了帮您双方高效确认是否合适，想先简单请教您：{questions_to_ask}`）；
       - 若调用时附带了非空 `initial_message`，则紧接着以 `applicant` 身份写入该条消息并立即触发 `BotOrchestrator` 执行 AI 语义初筛！
     - 返回 `201/200 { session: ScreeningSessionView, thread: PlatformThreadSummary, created: boolean }`。
   - **从个人主页发起迎宾初筛**：`POST /v1/platform/profiles/:handle/inquire`，可选 `{ initial_message?: string }`：
     - 若目标用户开启了 `gatekeeper_enabled`，幂等创建/复用 `(source_kind = 'profile', host, applicant)` 对接会话并由其迎宾助理开场接待；若未开启则直接打开双方普通私聊。

2. **AI 语义初筛对话编排（`BotOrchestrator` 升级）**：
   - 当在 `is_screening_thread === true` 的对接会话中收到人类消息时：
     - **关键分流（以人为主铁律）**：
       1) 如果 `screening_session.status === "handed_off"`（主人已经点击「本人接手直接聊」）：**除非人类显式 `@assistant_bot` 召唤，否则助理 Bot 保持 100% 安静旁观，绝不插话打断两位真人的直接交流！**
       2) 如果发送者是 `host`（主人自己主动进场说话了）：同样不让助理抢话（除非主人显式 `@assistant_bot`）。
       3) 如果发送者是 `applicant` 且尚未 `handed_off`：**自动唤醒该会话绑定的 `assistant_bot`** 执行语义初筛回复！
   - **结构化初筛 Prompt 与解析**：
     - 注入清晰的初筛系统指令（包含岗位/合作要求 `criteria_summary`、必问项 `questions_to_ask`、排除项 `reject_rules` 以及双方对话历史）：
       - 指导 AI 先用温暖、尊重、生活化的中文回复应聘者/咨询者（严禁居高临下或暴露冰冷系统术语；若方向明显不符，如产妇月子餐厨师应聘 200 人食堂大锅饭，需礼貌解释两者场景差异并感谢对方；若信息还缺关键项如到岗时间，礼貌追问 1 句；若已确认高度吻合，告知已整理重点推荐给 `{host.display_name}` 本人尽快对接）；
       - 同时在回复末尾输出一段可被服务端精准剥离解析的结构化标记块（**剥离后再存入聊天气泡正文，确保应聘者看到的聊天气泡 100% 自然纯人话，零标签泄露！**）：
         ```
         <<<SCREENING_EVAL
         {"status":"matched"|"borderline"|"mismatched"|"collecting","score":88,"applicant_summary":"...","reason_summary":"...","highlights":["..."]}
         SCREENING_EVAL>>>
         ```
     - **全天候可用保障（真实 AI 引擎优先 + 无引擎确定性兜底）**：
       - 若 `assistant_bot` 为 `local_oar` 且本机 Runner 在线就绪（如本机 `Antigravity`），或为已配好密钥的 `cloud_api`，直接走真实大模型推理（只读轻量模式 `read_only_probe`，无需创建重型代码副本，秒级响应！）；
       - 若当前环境既无在线 Runner 也未配任何云端 API Key（或该助理属于 `builtin` 免配置模板助理且无外部引擎在线），提供诚实、精准的规则/语义对比分析器处理初筛标记更新，确保普通用户在任何环境下都能顺畅走完初筛体验！
     - 每次 `screening_sessions` 更新后，实时发布 `screening.session.updated` SSE 事件（通知 `host` 与会话成员），并在达到 `matched / borderline / mismatched` 结论时，自动更新对接中心计数！

3. **主人查询、一键接手与礼貌归档路由**：
   - `GET /v1/platform/screening/sessions`：支持 `?role=host|applicant|all` 与 `?status=...`，返回当前用户相关的全部 `ScreeningSessionView[]` 以及统计计数 `{ total, matched_count, borderline_count, mismatched_count, collecting_count, handed_off_count }`（方便前端导航栏高亮展示“`N` 位高匹配待你接手”！）。
   - `POST /v1/platform/screening/sessions/:sessionId/takeover`（仅 `host` 可调用）：
     - 将状态更新为 `handed_off`（`status_label_zh = "真人已接手直聊"`，`handed_off_at = nowIso`）；
     - 自动把该会话的 `bot_mode` 切换为 `'mention_only'`，并在会话中插入一条温馨系统通知：`"🤝 {host.display_name} 已阅读初筛摘要并本人接手对话，接下来由双方直接沟通（如需助理协助可随时 @呼叫）"`；
     - 可选携带 `{ greeting_message?: string }`，若提供则紧接着以 `host` 本人身份发出首句真人招呼！
     - 广播 `screening.session.updated`、`im.message.created`、`im.thread.updated`。
   - `POST /v1/platform/screening/sessions/:sessionId/decline`（仅 `host` 可调用，可选 `{ polite_note?: string }`）：
     - 将状态置为 `declined`（`status_label_zh = "已礼貌婉拒归档"`），若提供 `polite_note` 则由助理代为礼貌转达。

---

## 4. 自动化测试要求

新增集成测试 `tests/v10-step1-ai-screening-and-handoff.test.ts`，完整覆盖并断言：
1. **标杆场景实证：「工厂 200 人大锅饭主厨招聘」vs「产妇月子餐厨师」&「10 年工厂大锅菜主厨」**：
   - 老张发布带 AI 初筛的招工帖（招 200 人食堂大锅快炒主厨，排斥仅做月子餐/西点）；
   - **案例 A（不匹配拦截）**：李姐点击 `POST /posts/:postId/inquire` 并回复 *"我做了六年高端产妇月子餐和催乳营养汤，想应聘你们厨师"* -> 验证助理气泡回复礼貌自然（**气泡正文零 `<<<SCREENING_EVAL` 原始标签残留**），且 `screening_sessions` 自动更新为 `status === "mismatched"`、`reason_summary` 清晰指出“产妇月子餐 vs 食堂大锅饭”场景差异！
   - **案例 B（高匹配推荐 → 真人一键接手 → 助理退居幕后）**：王师傅发起 `inquire` 并回复 *"我在千人电子厂干了8年大锅菜主厨，颠大勺快炒拿手，后天就能来试菜"* -> 验证 `screening_sessions` 更新为 `status === "matched"`、`match_score >= 80`；老张收到 `screening.session.updated` 事件后调用 `POST /screening/sessions/:id/takeover`（附带真人问候 *"王师傅好！后天上午十点直接来厂里二号食堂试个小炒肉"*）；
   - **真人接手后静音验证**：王师傅随后回复 *"没问题张主任，我带身份证和健康证过去！"* -> 验证 **`assistant_bot` 绝不再自动插话回复**（消息流只有老张和王师傅真人在聊）！
2. **个人主页「AI 迎宾初筛」闭环 + 权限隔离**：
   - 验证开启个人主页 `gatekeeper` 后陌生人调用 `/profiles/:handle/inquire` 进入迎宾初筛会话；非当事第三方（如路人）调用 `/takeover` 或偷看他人私密初筛详情返回 `403 FORBIDDEN`。
3. **存量 SQLite 库无损热迁移验证**。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`，确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
