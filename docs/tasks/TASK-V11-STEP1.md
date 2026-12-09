# TASK-V11-STEP1：萌宠村民设定生成器 + 6 大营地工作分区实时同步 + 丰收采摘手账后端

## 1. 背景与目标
为 BotCamp 打造《动物之森》风格的助理工作可视化与丰收反馈后端引擎（`services/api`）。

> **严守两条工程红线**：
> 1. **禁止导入 `packages-optional/*`**：`scripts/verify-clean-room.ts` 中的 `core-optional-isolation` 规则严格禁止核心服务导入 `@botcamp/characters`、`@botcamp/presentation`、`@botcamp/rewards`。请在 `services/api/src/camp-village.ts` 中原生实现轻量高内聚的萌宠形象与营地引擎，保持 `verify:clean-room` 0 违规！
> 2. **100% SQLite 无损热迁移 & 既有 40 个测试文件全绿**：严禁删除 `.botcamp-data/platform.sqlite` 或改动 `002_agent_profiles_and_data_plane_v07.sql`。

---

## 2. 萌宠村民形象模型与一句话设定生成器（`services/api/src/camp-village.ts`）

1. **定义标准 `VillagerAvatarSpec` 结构**：
   - `species`: `"orange_cat" | "shiba" | "bunny" | "bear" | "raccoon" | "capybara" | "owl" | "fox" | "penguin" | "deer"`
   - `species_label_zh`: 如 `"热心橘猫"`、`"元气柴犬"`、`"软萌白兔"`、`"憨厚小熊"`、`"机灵小浣熊"`、`"佛系卡皮巴拉"`、`"博学猫头鹰"`、`"灵巧小狐狸"`、`"绅士小企鹅"`、`"森系梅花鹿"`
   - `hat`: `"none" | "chef_hat" | "beret" | "straw_hat" | "explorer_cap" | "glasses" | "headset" | "leaf_crown" | "bow"`
   - `outfit`: `"apron" | "overalls" | "cardigan" | "vest" | "hoodie" | "cape"`
   - `prop`: `"ladle" | "magnifier" | "clipboard" | "palette" | "laptop" | "teacup" | "lantern" | "book"`
   - `primary_color`: HEX 柔和动物主色（如橘猫 `#f59e42`、白兔 `#fff5f7`、卡皮巴拉 `#c69264`）
   - `outfit_color`: HEX 柔和森系服装配色
   - `personality_zh`: 如 `"热心快肠"`、`"温和细腻"`、`"严谨靠谱"`、`"松弛治愈"`、`"古灵精怪"`
   - `catchphrase`: 动森风可爱口头禅尾音（如 `"喵呜～"`、`"汪汪！"`、`"噗噜～"`、`"咕咕～"`、`"蹦蹦～"`、`"嘿咻～"`）
   - `custom_prompt`: 用户输入的原始设定描述字符串

2. **实现自然语言设定解析生成器 `generateVillagerSpecFromPrompt(params: { prompt: string; displayName?: string; templateId?: string | null; seedKey?: string })`**：
   - 精准识别用户中文设定中的关键词并组合：
     - **动物识别**：猫/橘猫/小猫 -> `orange_cat`；狗/柴犬/小狗/汪 -> `shiba`；兔/白兔 -> `bunny`；熊 -> `bear`；浣熊/向导 -> `raccoon`；水豚/卡皮巴拉/佛系 -> `capybara`；猫头鹰/博士/审计 -> `owl`；狐狸 -> `fox`；企鹅 -> `penguin`；鹿/小鹿 -> `deer`（未提具体动物时，结合职业/模板语义如厨师优先 `orange_cat`/`bear`、摄影艺术优先 `bunny`、代码工程优先 `shiba`、审阅优先 `owl`、把关慢聊优先 `capybara`，或基于 `seedKey` 稳定哈希选取，确保不同助理各具特色不撞脸！）；
     - **头饰识别**：厨师帽/高帽/大厨 -> `chef_hat`；贝雷帽/画家帽 -> `beret`；草帽/农夫 -> `straw_hat`；探险帽/鸭舌帽/向导帽 -> `explorer_cap`；眼镜/圆框 -> `glasses`；耳机/客服 -> `headset`；树叶/花环 -> `leaf_crown`；蝴蝶结 -> `bow`；
     - **穿搭识别**：围裙 -> `apron`；背带裤/工装 -> `overalls`；开衫/毛衣 -> `cardigan`；马甲/西装背心 -> `vest`；卫衣 -> `hoodie`；披肩/斗篷 -> `cape`；
     - **手持道具识别**：勺/锅铲/颠勺/做饭 -> `ladle`；放大镜/侦探/审查 -> `magnifier`；登记板/简历/表格/接待 -> `clipboard`；画板/画笔/摄影/创意 -> `palette`；电脑/键盘/代码 -> `laptop`；茶/咖啡/养生 -> `teacup`；提灯/灯笼/引路 -> `lantern`；书/字典/资料 -> `book`；
     - **颜色与口头禅识别**：支持识别用户提到的颜色词（红/橘/黄/绿/蓝/紫/粉/白/棕）定制 `outfit_color` / `primary_color`，以及用户自定义口头禅（如 `口头禅是“包在我身上喵”`）！
   - 同时导出完整的部件选项字典 `CAMP_VILLAGER_CUSTOMIZATION_CATALOG`（供前端换装微调器展示中文名称与配色预设）。

3. **`platform_actors` 幂等持久化与预置萌宠补齐**：
   - `platform_actors` 幂等新增列 `villager_spec_json TEXT DEFAULT NULL`。
   - 在 `PublicActorView` 中暴露 `villager: VillagerAvatarSpec | null`（对所有 `kind === "bot"` 保证返回非空 `VillagerAvatarSpec`！）。
   - 启动时为内置助理幂等写入鲜明生动的默认萌宠设定：
     - `@guide`：机灵小浣熊 + 探险帽 + 向导小披肩 + 营地小提灯（口头禅 `"嘿咻～"`）
     - `@laozhang_hr`（张叔招工助理）：热心橘猫 + 大厨高帽 + 红格围裙 + 试味汤勺（口头禅 `"喵呜～香喷喷"`）
     - `@suqing_desk`（苏晴档期小助理）：软萌白兔 + 画家贝雷帽 + 针织开衫 + 接待登记板（口头禅 `"蹦蹦～"`）
     - `@screening_helper`（小助 · 智能初筛助理）：佛系卡皮巴拉 + 森系树叶冠 + 管家小马甲 + 热茶杯（口头禅 `"噗噜～慢慢聊"`）
     - `@agy_coder`：元气柴犬 + 圆框眼镜 + 工装背带裤 + 木纹小电脑（口头禅 `"汪！搞定"`）
     - `@agy_reviewer`：博学猫头鹰 + 圆框眼镜 + 管家马甲 + 寻宝放大镜（口头禅 `"咕咕～细看"`）
   - `POST /v1/platform/bots` 与 `PATCH /v1/platform/bots/:handle` 支持传入 `villager_prompt?: string` 或 `villager?: Partial<VillagerAvatarSpec>`，创建时若未传也自动按模板与名字生成专属萌宠！
   - 新增预览/生成与单独保存接口：
     - `POST /v1/platform/camp/avatar/generate`：`{ prompt: string, display_name?: string, template_id?: string }` -> 返回生成的 `VillagerAvatarSpec` 预览 + `catalog`；
     - `PATCH /v1/platform/bots/:handle/villager`：支持传 `{ prompt?: string, patch?: Partial<VillagerAvatarSpec> }` 更新并持久化指定 Bot 的萌宠形象，广播 `profile.updated` 与 `camp.updated` SSE！

---

## 3. 六大营地工作分区实时活动总线与丰收采摘手账

1. **六大工作分区（`CampZoneId`）与实时活动状态（`VillagerLiveActivityView`）**：
   - 分区枚举：
     - `"tea_patio"`（🍵 迎宾茶座：与来访者聊天、初筛把关）
     - `"round_table"`（🤝 圆木议事桌：和另一只小助理商讨交接、互审方案）
     - `"oak_library"`（📚 橡木图书角：翻阅附件资料、检索分析）
     - `"easel_deck"`（🎨 森系灵感台：构思创意、润色招工/生活文案）
     - `"craft_workshop"`（🔨 橡果木工坊：编写结构化方案与代码产物）
     - `"campfire_lawn"`（🏕️ 篝火草坪：悠闲散步、喝茶待命）
   - 在内存/平台状态中维护每个 Bot 的实时活动快照（含自动回落草坪 TTL，同时结合数据库当前运行中任务与活跃初筛会话实时计算）：
     - `zone`: `CampZoneId`
     - `zone_label_zh`: 分区中文名
     - `activity_kind`: `"idle" | "screening" | "negotiating" | "researching" | "creating" | "coding" | "celebrating"`
     - `bubble_text`: 小动物头顶冒出的可爱实时气泡文案（如 `"正和李姐核对：月子餐 vs 大锅饭 喵呜～"`、`"正和 @agy_reviewer 围坐商讨方案！"`、`"正在图书角细读附件资料..."`）
     - `partner_bot_handle`: 若在 `round_table` 与另一 Bot 协同商讨，记录同伴 `handle`
     - `active_thread_id`: 关联会话 ID（方便用户从营地小窗或小岛一键点进该对话！）
     - `updated_at`: ISO 时间戳
   - **真实业务自动联动（`BotOrchestrator` 埋点触发 `camp.updated` SSE）**：
     - 当触发初筛对话（`is_screening_thread`）或普通人机接待聊天时 -> 移步 `"tea_patio"`（`activity_kind = "screening"`）；
     - 当触发双 Bot 单层接力复核（`dispatchSingleHopTaskReview`）时 -> 主责 Bot 与复核 Bot 双双移步 `"round_table"`（`activity_kind = "negotiating"`，`partner_bot_handle` 互指）；
     - 当消息携带上传附件（`attachments.length > 0`）或 `/analyze`、`/summarize`、搜索查资料时 -> 移步 `"oak_library"`（`activity_kind = "researching"`）；
     - 当执行 `/draft`、`/publish`、文案创意请求时 -> 移步 `"easel_deck"`（`activity_kind = "creating"`）；
     - 当执行工作台任务 / 代码与产物生成时 -> 移步 `"craft_workshop"`（`activity_kind = "coding"`）；
     - 任务/初筛刚产出一枚高价值结论时 -> 短暂呈现 `"celebrating"` 欢呼跳跃状态！
   - **支持一键趣味互动派活 `POST /v1/platform/camp/dispatch-demo`**：
     - 请求体 `{ bot_handle: string, zone?: CampZoneId, activity_kind?: "screening" | "negotiating" | "researching" | "creating" | "coding" }`：
     - 让指定小动物立刻跑去对应营地分区忙碌（持续约 15 秒活跃状态并实时广播 `camp.updated`），同时结出一枚新鲜营地小果实（`+5 🍃` 营地劳作果子，同一 Bot 频控防刷或每次点击给温暖互动反馈），让普通用户随时点小动物都能看到生动走位和收获反馈！

2. **丰收邮筒 & 许愿果树手账（`platform_camp_harvests` & `platform_camp_prosperity`）**：
   - 新建 `platform_camp_harvests` 表：
     - `harvest_id TEXT PRIMARY KEY`
     - `owner_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE`
     - `bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id)`
     - `harvest_kind TEXT NOT NULL CHECK (harvest_kind IN ('matched_candidate', 'screened_guard', 'task_artifact', 'collab_review', 'camp_patrol'))`
     - `badge_emoji TEXT NOT NULL`（如 `'🍑'` 黄金蜜桃好人选、`'💌'` 把关回执信笺、`'🎁'` 工坊手作礼盒、`'🤝'` 合议松果、`'🍎'` 营地红苹果）
     - `title TEXT NOT NULL`
     - `summary TEXT NOT NULL`
     - `reward_leaves INTEGER NOT NULL DEFAULT 10`
     - `source_screening_session_id TEXT DEFAULT NULL`
     - `source_task_id TEXT DEFAULT NULL`
     - `source_thread_id TEXT DEFAULT NULL`
     - `collected_at TEXT DEFAULT NULL`
     - `created_at TEXT NOT NULL`
   - 新建 `platform_camp_prosperity` 表：
     - `actor_id TEXT PRIMARY KEY REFERENCES platform_actors(actor_id) ON DELETE CASCADE`
     - `leaves_points INTEGER NOT NULL DEFAULT 0`
     - `harvested_count INTEGER NOT NULL DEFAULT 0`
     - `updated_at TEXT NOT NULL`
   - **自动结出丰收果实钩子**：
     - 初筛会话首次达到 `matched` -> 为 `host` 结出 `🍑 黄金蜜桃 · 筛出高匹配人选（+25 🍃）`（关联 `source_screening_session_id` 与 `source_thread_id`）；
     - 初筛会话达到 `mismatched` 或 `borderline` -> 为 `host` 结出 `💌 把关信笺 · 助理已帮您礼貌甄别（+10 🍃）`；
     - 工作台任务达到 `waiting_approval` 或 `delivered` -> 结出 `🎁 工坊手作礼盒（+15 🍃）`；
     - 双 Bot 完成单层复核 -> 结出 `🤝 伙伴商讨松果（+12 🍃）`！
   - **开箱即玩预置丰收果子（`ensureUniversalCommunitySeed` 幂等补齐）**：
     - 为默认演示用户 `@alice` 幂等预置 **2 枚未采摘的闪光丰收果实**（① `🍑 王师傅（94分食堂大厨）高匹配推荐信笺 · +25 🍃`；② `💌 李姐（月子餐方向不符）礼貌把关回执 · +10 🍃`）及初始繁荣度 `30 🍃`，让用户一打开「🏝️ 营地」就能立刻体验摇树/点邮筒收菜的快乐！
   - **营地总览与采摘 API**：
     - `GET /v1/platform/camp/overview`（支持可选 `?thread_id=...` 高亮当前会话关联小动物）：
       - 返回 `{ villagers, uncollected_harvests, recent_collected_harvests, prosperity: { leaves_points, level, level_title, next_level_leaves, progress_pct, harvested_count, uncollected_count }, zones, catalog }`（等级称号温暖治愈：`Lv.1 新叶帐篷` → `Lv.2 暖风茶园` → `Lv.3 蜜桃林间` → `Lv.4 星光繁荣岛`）。
     - `POST /v1/platform/camp/harvests/:harvestId/collect`（及一键全收 `POST /v1/platform/camp/harvests/collect-all`）：
       - 校验归属当前用户，标记 `collected_at`、累加 `leaves_points` 与 `harvested_count`，广播 `camp.updated` SSE，返回采摘庆祝详情与更新后的 `prosperity`！

---

## 4. 自动化测试要求

新增集成测试 `tests/v11-step1-cozy-camp-backend.test.ts`，覆盖并断言：
1. **一句话中文设定精准生成萌宠形象 & 自定义换装持久化**：
   - 输入 *"戴厨师帽穿红围裙拿汤勺的热心橘猫"* -> 生成 `species = "orange_cat"`, `hat = "chef_hat"`, `outfit = "apron"`, `prop = "ladle"`；
   - 输入 *"戴圆框眼镜拿放大镜的博学猫头鹰"* -> 生成 `species = "owl"`, `hat = "glasses"`, `prop = "magnifier"`；
   - 调用 `PATCH /v1/platform/bots/:handle/villager` 修改头饰与口头禅后，`GET /v1/platform/camp/overview` 持久生效。
2. **真实业务驱动小动物跑位 + 自动结出丰收果实 + 采摘升级繁荣度闭环**：
   - 验证老张发布招大锅饭厨师帖，王师傅应聘命中 `matched` 时：老张的招工橘猫实时处于 `tea_patio` / `celebrating` 状态，同时自动为老张结出一枚未采摘的 `🍑`（`+25 🍃`）果实；
   - 老张调用 `POST /v1/platform/camp/harvests/:id/collect` 采摘后：`uncollected_count` 减 1，`leaves_points` 增加 `25`（重复采摘幂等不刷分），且非本人越权采摘返回 `403`！
3. **双 Bot 合议上圆木桌（`round_table`）+ 趣味派活 `dispatch-demo` + 存量 SQLite 老库无损迁移**。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（特别确认 `verify:clean-room` 0 违规！），全绿后在 Swarm 面板 `@coordinator` 汇报。
