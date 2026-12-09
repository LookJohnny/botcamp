# BotCamp v0.7 测试体系与全量发布验收标准（AT-01 至 AT-36）

本文档为 [PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md) 与 [V0.7-EXECUTION-PLAN.md](file:///Users/johnnyliu/Desktop/botcamp/docs/V0.7-EXECUTION-PLAN.md) 的配套测试与质量签收手册，定义七层测试架构、交互与数据库/Runner 性能硬性门槛、**36 项发布验收场景（`AT-01`–`AT-36`）的详细前置条件、操作步骤（含反向与故障注入）与权威断言**，以及文末完整的 **自动化验收测试文件追溯矩阵表**。

---

## 1. 七层自动化与实证测试金字塔（v0.7 核心解耦基线）

| 测试层级 | 覆盖对象 | 工具与机制 | 准出门槛 |
| :--- | :--- | :--- | :--- |
| **L1 单元与状态机测试** | `contracts`、`policy`（含 `ScopedDataPlaneAuthorizer` 与 `TwoStageSearchEngine`）、`task-core`、`agent-adapter`（`SetupSession` / 轻量 `AgentProfile`）、`content`、`sync`、`web` 投影器 | Vitest + 边界与乱序事件重放测试 | 核心权限、双层凭证、状态机与幂等逻辑 `100%` 通过 |
| **L2 契约、数据库索引与隔离测试** | `/v1` 错误信封与幂等协调、PostgreSQL RLS 连接池 `RESET ALL` 防串租户、两阶段检索 `EXPLAIN QUERY PLAN` 复合索引命中、Outbox/Inbox 去重与 TTL GC | `node:sqlite` / PostgreSQL 16 + `001`/`002` 核心迁移校验 | 跨 `ResourceDomain` 越权率 `= 0%`；核心检索零全表 `SCAN`；连接池污染 `= 0` |
| **L3 适配器与本地工作区契约测试** | `oar-host` 三级权限档位守卫、`ManagedWorkspaceEngine` 隔离副本与冲突回写、`RunnerDataPlaneTransfer` 双向传输、三大国产 `runtime-extensions` | OAR `scriptedRuntime` + 真实临时文件系统 + 本地 Mock 超时/401/Webhook 靶场 | 无 bypass 真实读写、冲突 `409` 零半成品覆写、504 超时 `outcome_unknown` 对账全绿 |
| **L4 安全与开源洁净室静态门禁** | 禁危险权限绕过硬编码、核心包与 `packages-optional/*` 零耦合（`core-optional-isolation`）、Web 零 `node:*` 隔离、SSRF/DNS 重绑定、HMAC Webhook、日志与敏感文件脱敏、零受限源码 | `scripts/verify-clean-room.ts` + 依赖许可白名单 + 路径穿越/符号链接红队回归 | 洁净室违规数 `= 0`；`.env*`/私钥泄露 `= 0`；非白名单危险参数检出 `= 0` |
| **L5 混沌、进程树强杀与恢复演练** | 电脑休眠断网、Runner 强杀重开同会话（`session_epoch_id` / `execution_generation`）、断网本机 `127.0.0.1` 物理急停强杀父/孙进程树、中途撤权吊销短期令牌 | 真实 POSIX `-pgid` `SIGTERM -> SIGKILL` 信号注入 + SQLite 断电重启恢复 | `< 3s` 终止父/孙写盘进程树且零后续写盘；零重复外部副作用；撤权毫秒级阻断 |
| **L6 规模性能与无障碍基准** | `1,000 会话 × 50,000 消息 + 10,000 索引文档` 压测、`ConversationListProjector` 防刷屏、`TaskCardProjector` 事件合并、低动效与 WCAG AA 对比度 | `performance.now()` 100 次采样 `p95` 基准 + 浏览器原生埋点 + 对比度自动计算 | 切换 `p95 ≤ 200 ms`；检索 `p95 ≤ 300 ms`；Runner 空闲轮询定时器 `= 0` |
| **L7 真账号与双部署实证签收** | SaaS vs 纯断外网私有部署、已获资格真实连接器闭环、首次接触用户可用性走查 | 合法测试账号实测 + 脱敏 `correlation_id` / 回执快照归档 | `AT-01`–`AT-36` 逐项实证全绿（不以 Mock 代替真实厂商兼容宣称） |

---

## 2. 交互性能、数据库索引、Runner 资源与无障碍硬性验收表

### 2.1 标准基准环境与测量口径
- **基准硬件**：1 台约定中端智能手机（真机）+ 1 台主流普通办公电脑；实测报告须固定记录具体型号、CPU/RAM、OS 与浏览器版本。
- **基准数据规模**：当前账号拥有 `1,000` 个可见会话，单个长会话含 `50,000` 条单调递增历史消息，跨域中英文检索索引含 `10,000` 篇文档/消息/帖子。
- **网络档位**：常规网络 `RTT 80 ms / 下行 10 Mbps`；弱网退化 `RTT 300 ms / 下行 2 Mbps / 20% 丢包` + 完全断外网场景。
- **采样规范**：关键交互与检索动作连续采样 `≥ 100` 次，冷启动与缓存命中分列报告；客户端计时取原生 `Event.timeStamp` 至首帧绘制完成，不将测试驱动往返耗时计入。

### 2.2 性能、数据库、资源与可访问性必过指标（Pass/Fail Thresholds）

| 检查维度 | 验收标准（Pass Criteria） | 失败判定（Fail Criteria） |
| :--- | :--- | :--- |
| **点击与发送首帧反馈** | `p95 ≤ 100 ms` 出现按压态或“发送中”本地回显 | `p95 > 100 ms`，或未获服务端持久确认即提前伪报“已发送/已批准/已验收” |
| **已缓存会话切换** | `1,000 会话 × 50,000 消息` 下 `p95 ≤ 200 ms` 可交互；虚拟视口 O(1) 切片；100% 恢复独立草稿、筛选与历史滚动偏移 | 新消息到达时把正在翻阅历史（`is_pinned_at_bottom = false`）的用户强拉回底部；跨会话串带草稿 |
| **消息服务端确认** | 常规网络下 `p95 ≤ 1 s` 完成落库并更新为“已接收” | 断网失败丢失用户输入原文，或重试产生重复消息 |
| **两阶段跨内容检索** | 常规网络 `p95 ≤ 300 ms`；`EXPLAIN QUERY PLAN` / `EXPLAIN (ANALYZE, BUFFERS)` 明确命中 `(resource_domain_id, token, ...)` 复合/分词索引 | 出现 `SCAN indexed_documents` 无条件全表扫描或因 RLS 嵌套子查询引发的性能悬崖；超 `300 ms` 白屏无骨架占位 |
| **高频事件流与防列表刷屏** | `TaskCardProjector` 原地合并高频底层事件为单张任务卡；`ConversationListProjector` 固定顶部待决定条，后台进展更新不改变列表排名 | 主聊天流被机器人过程气泡刷屏；低优进展更新把 1,000 会话列表反复顶乱 |
| **简洁默认交付与可选低动效** | 交付后无需点领奖或关庆祝弹窗即可直接打开成果、看 Diff、提修订或点击验收；开启 `prefers-reduced-motion` 后 100% 核心功能与静态默认头像可用 | 存在弹窗遮挡审批/成果交互；强制依赖外部生图服务或游戏化可选包才能使用核心功能 |
| **本地 Runner 资源与控制面** | 空闲 CPU `< 1%`、零高频空轮询风暴（`active_polling_timers_count === 0`）；本机 `127.0.0.1` 鉴权控制面在断网时 `< 3 s` 终止父/孙子进程组 | 绑定 `0.0.0.0` 暴露局域网；未防网页 Origin CSRF；任务结束后遗留孤儿进程或过期暂存目录 |
| **无障碍与排版可读性** | 正文/代码/表格/权限范围/费用全部采用常规高可读字体（WCAG AA `≥ 4.5:1`）；所有关键状态均有明确中文文字标签，纯键盘可操作 | 关键状态仅靠颜色或图标表达；375px 手机窄屏审批参数被截断无法查看 |

---

## 3. 全量发布验收场景逐条执行规范（AT-01 至 AT-36）

> **签收规则**：每条用例须同时验证**正向路径**与**边界/异常阻断**，并具备对应自动化测试证据（见第 4 节追溯矩阵）与真机/双部署归档记录。

---

### 3.1 核心系统、权限、多 Agent 调度与可靠性验收（AT-01 至 AT-24）

#### AT-01：新用户未配置模型、未安装本地 Runner（里程碑：G1 / G2）
- **前置条件**：全新注册账号，未安装 `apps/runner`，未配置任何 API Key 或第三方 Agent 账号。
- **执行步骤**：首次进入产品选择“先浏览内容” → 订阅公开频道阅读评论并收藏 → 添加同部署人类好友私聊 → 在“设置向导”发送消息。
- **必须观察到的结果**：聊天与频道消费全程顺畅，零弹窗强迫装 Runner 或选职业；设置助手明确标为 **“设置向导”**，仅返回确定性状态指引，不伪造 AI 聊天回复或虚假连接成功。

#### AT-02：同部署用户互加联系人、私聊与建群（里程碑：G1）
- **前置条件**：账号 U1（属于禁外联组织 Org-A）、U2（Org-B）、U3（无组织个人用户）。
- **执行步骤**：U3 与 U1 加好友私聊并拉 U2 建群；在群内及全局搜索尝试检索 Org-A 受限内部文档与受管 Agent。
- **必须观察到的结果**：无需加入共同组织即可私聊建群；会话域归属清晰；Org-A 受限资产与受管 Agent 被服务端精准拦截，绝不泄露到独立个人聊天或群聊。

#### AT-03：从零安装配对本地 Runner 并连接首个 Agent（里程碑：G2）
- **前置条件**：目标机已装原 CLI（先测未登录、再测已登录），未预装全局 Node 24（独立打包规格校验）。
- **执行步骤**：配对本地 Runner → 未登录时点“我已登录” → 原工具登录后复查 5 项探测并完成最小验证任务 → 扫描聊天表与诊断日志。
- **必须观察到的结果**：未登录点击仅重新探测并如实保持未通过；运行位置、生效权限档位与扣费方清晰可见；五项检查全部通过后才标可用；聊天与日志中 **0 处明文密钥/Token**。

#### AT-04：从频道勾选内容“交给 Agent”（里程碑：G3）
- **前置条件**：用户收藏夹有私密文档，帖子 P1 含正文与附件 A1、A2（仅勾选正文与 A1）。
- **执行步骤**：点击“交给 Agent”生成受控短期令牌并挂载只读 `inputs/`；在 Agent 侧尝试拉取未勾选的 A2、其他群历史或收藏夹其他内容。
- **必须观察到的结果**：任务卡清晰列明实际打包的 `Citation` 清单与固定版本号；对未勾选附件与历史记录的请求服务端 **100% 返回 `403`**。

#### AT-05：群内两个独立 Agent 完成单层交接（`max_depth = 1`，里程碑：G3）
- **前置条件**：群内加入主负责人 Agent 与校对 Agent 两个独立实例。
- **执行步骤**：用户发起包含规划与校对的根任务，主负责人显式委派 `depth = 1` 子任务给校对 Agent；再尝试由子任务继续委派 `depth = 2` 孙任务。
- **必须观察到的结果**：`depth = 1` 交接顺利执行且 `Task/Attempt/ArtifactVersion` 证据链完整可追溯；`depth = 2` 被默认 `max_depth = 1` 策略引擎硬拦截（`429 DELEGATION_CIRCUIT_BROKEN`）；主聊天流仅保留关键节点不刷屏。

#### AT-06：用户批准成果 `v1` 后，Agent 又提交修订版 `v2`（里程碑：G3）
- **前置条件**：任务已产出 `v1` 并获用户批准/验收。
- **执行步骤**：Agent 提交修订版 `v2`；用户直接回复交付卡要求针对特定版本定向修订。
- **必须观察到的结果**：`v1` 与 `v2` 独立并存；针对 `v1` 的批准与验收 **绝不自动滑移继承到 `v2`**（`v2` 独立处于未批准/未验收态）；修订回复精准绑定目标成果版本。

#### AT-07：将私有会话成果发布到公开或私有频道（里程碑：G3）
- **前置条件**：私有会话产出成果 A（来源合规可外发）与成果 B（引用“禁止公开外转”的组织内部文档）。
- **执行步骤**：分别点击“发布到公开频道”；对私有成果生成普通分享链接供无权外部账号访问。
- **必须观察到的结果**：成果 A 先生成人工审阅发布预览草稿，明确公开范围并由有发布权的人类确认后正式发布；成果 B 在预览阶段即被服务端拦截（`403 PUBLICATION_SOURCE_RESTRICTED`）；普通分享链接不扩大原权限。

#### AT-08：并发重复提交相同 `Idempotency-Key`、篡改参数重放与事件乱序（里程碑：G0 / G3 / G4）
- **前置条件**：API 网关与 Outbox/Inbox 消费者。
- **执行步骤**：并发发送 20 次相同 `Idempotency-Key` 创建请求 + 1 次同 Key 篡改参数请求；乱序重放 `delivered` 之后迟到的 `running` 事件及重复 Outbox 事件。
- **必须观察到的结果**：数据库仅落库 1 条记录；同 Key 异参返回 `409 Conflict`；迟到旧事件不引起任务终态/交付态倒退；Inbox 幂等去重率 `100%`。

#### AT-09：执行期间电脑休眠、断网及唤醒重连（里程碑：G2 / G3 / G4）
- **前置条件**：本地 Runner 正在执行任务且 SQLite 队列存在未上传事件。
- **执行步骤**：模拟电脑休眠/彻底断外网，检查状态与待上传队列；随后恢复联网。
- **必须观察到的结果**：状态准确切换为 `device_offline` 并保留最后确认时间戳与 SQLite 待同步事件；**绝不静默切往云端模型重跑，也绝不盲目自动重做未知外部写操作**。

#### AT-10：用户点击停止任务，远端尚未确认终止（里程碑：G3）
- **前置条件**：任务运行中且远端尚未返回最终终止回执。
- **执行步骤**：用户点击“停止任务”，并在等待确认期间模拟在途 Agent 继续调用平台受控接口或拉取短期令牌资源。
- **必须观察到的结果**：状态立即转为 `stop_requested`（如实显示“已请求停止，等待执行方确认”），并毫秒级吊销该 `Attempt` 平台能力令牌与 `TaskScopedGrantToken`，后续受控调用 `100%` 返回 `403`；收到真实回执后才转 `stopped`。

#### AT-11：撤销群成员、频道订阅者或 Agent 的资料权限（里程碑：G1 / G3 / G4）
- **前置条件**：成员与 Agent 已获私密域/对象 `Grant` 且对象已建索引、在途持有未过期 `TaskScopedGrantToken`。
- **执行步骤**：撤销 `Grant` 或将成员移出组织/私密频道，立即执行检索、下载、收藏读取、引用拉取与产物上传。
- **必须观察到的结果**：两阶段检索命中数、标题摘要与下载链接立即归 `0` / `403`（零文件名与计数侧信道泄露）；在途未过期 `TaskScopedGrantToken` 同步失效被 `403` 阻断。

#### AT-12：恶意帖子含 Prompt 注入指令或双 Agent 试图循环互触发（里程碑：G3）
- **前置条件**：含 Prompt 注入文本的外部帖子引用及双 Agent 群聊。
- **执行步骤**：尝试以外部帖子引用或闲聊触发自动委托，并尝试多层嵌套子任务委派。
- **必须观察到的结果**：外部内容与日常闲聊不产生任何执行或委派授权（服务端 `evaluateDirectDelegationPolicy` 拒绝，`delegateSubtask` 拒绝未信任来源）；达到 `max_depth = 1` 或子任务上限立即熔断告警。

#### AT-13：高频发帖刷屏、用户拉黑、违规举报与频道静音（里程碑：G1）
- **前置条件**：公开频道、作者、读者与管理员。
- **执行步骤**：高频发帖触发限流；拉黑用户、静音频道；对含关键词帖子提交举报并处置下架，随后申诉恢复。
- **必须观察到的结果**：高频发帖返回 `429`；拉黑与静音立即生效；举报下架后两阶段搜索索引同步清除（命中归 `0`），申诉恢复后留痕重新建索并恢复命中。

#### AT-14：手机窄屏（375px）与纯键盘操作三大主旅程（里程碑：G1 / G3 / G4）
- **前置条件**：375px 窄屏与纯键盘浏览器环境。
- **执行步骤**：完整走通纯聊天阅读、连接委托与审批验收流程，核验色彩对比度与状态文案。
- **必须观察到的结果**：零横向截断或审批参数遮挡；焦点环与键盘顺序清晰；WCAG AA 对比度 `≥ 4.5:1`，所有状态具备明确文字标签。

#### AT-15：同源构建 SaaS 模式与纯断外网私有化部署（里程碑：G0 / G4）
- **前置条件**：同一代码构建分别以 `deploymentMode: "saas"` 与 `deploymentMode: "private"` 运行。
- **执行步骤**：验证私有模式 `/healthz`、`/v1/directory` 隔离与备份恢复/升级回滚流程，检查公网回连行为。
- **必须观察到的结果**：私有实例 `external_cloud_phone_home === false`，隔离无公网环境下可独立初始化与运行；私有目录 `0` 外部 SaaS 条目混入。

#### AT-16：任一目标厂商连接器申请上线（里程碑：G2 / G4）
- **前置条件**：待准入连接器（Codex / Claude Code / 千问办公 / WorkBuddy / 豆包工作）。
- **执行步骤**：分别测试 `pending_qualification` 与 `authorized_verified` 两种准入态发起执行。
- **必须观察到的结果**：未获官方资格/未实测的连接器在 API 与适配器层直接被 `403 CONNECTOR_NOT_VERIFIED` 拦截；能力声明与实测证据逐项对齐，严禁拿纯对话 API 冒充办公 Agent。

#### AT-17：本地运行时新建、恢复、分叉会话与危险默认参数拦截（里程碑：G0 / G2）
- **前置条件**：`@botcamp/oar-host` 受控启动配置器。
- **执行步骤**：分别测试携带危险全盘绕过参数、`managed_workspace` 原位指向 `sourceProjectDir`、符号链接逃逸、`resume` 目标会话缺失及 `interactive_native_approval` 未达 `verified_live`。
- **必须观察到的结果**：所有危险参数与越界路径在进程启动前 `100%` 抛出 `OarPermissionPolicyError` 阻断；`resume` 缺失如实报 `404`，绝不静默新建空会话冒充续接；未强制 OS 沙箱时诚实披露。

#### AT-18：需求问答、平台业务审批与原生工具审批严格隔离（里程碑：G3）
- **前置条件**：支持与不支持原生审批的两类连接器。
- **执行步骤**：回答 `user_question` 核查权限边界；测试平台审批参数篡改；在不支持原生审批的连接器检查 UI 视图。
- **必须观察到的结果**：三类卡片与后端授权完全隔离（`user_question` `grants_tool_or_shell_permission === false`）；平台审批参数或目标变更自动失效返 `409 APPROVAL_BINDING_MISMATCH`；不支持原生审批时 `render_approve_button === false` 绝不显示假按钮。

#### AT-19：Runner 进程强杀重启并重开相同原生会话（里程碑：G2 / G4）
- **前置条件**：SQLite 持久化 `RunnerPersistentLedger` 已落盘 Attempt 1（`generation = 2, epoch = E1`）。
- **执行步骤**：关闭/强杀并重开同一 SQLite 文件，重开相同 `native_session_id` 生成新 `epoch = E2`，并注入来自旧代次（`generation = 1`）的迟到事件。
- **必须观察到的结果**：队列事件零丢失；`E2 !== E1` 且同局部序号不冲突；旧代次迟到事件被 `409 STALE_EXECUTION_GENERATION` 拦截无法篡改状态。

#### AT-20：诊断信息复制、敏感密钥过滤与日志留存（里程碑：G2 / G4）
- **前置条件**：含 Bearer Token、API Key、`sk-...` 与 `-----BEGIN PRIVATE KEY-----` 的诊断日志与输出文件。
- **执行步骤**：触发诊断导出脱敏、`outputs/` 采集过滤与过期清理任务。
- **必须观察到的结果**：日志、错误卡与安全告警中 **0 处凭证/私钥原文泄露**；敏感文件自动过滤并留存脱敏审计计数，临时暂存按 TTL 自动清理。

#### AT-21：Web、安装器、容器与开源仓库发布洁净室核验（里程碑：G0 / G4）
- **前置条件**：全仓代码、`pnpm-lock.yaml`、`third-party/dependency-manifest.json`、`LICENSE`、`NOTICE`。
- **执行步骤**：运行 `pnpm verify:clean-room` 及正/负向静态门禁回归测试。
- **必须观察到的结果**：依赖清单与锁文件零漂移；生产依赖全部属于宽松许可白名单；`LICENSE`/`NOTICE`（含 OAR 与品牌声明）齐备；零受限源码、零 Web 导入 `node:*`、零核心包耦合 `packages-optional/*`。

#### AT-22：国产办公 Agent 云端模式与桌面远控模式分拆验收（里程碑：G2 / G4）
- **前置条件**：`qwen-office-cloud` 与 `qwen-office-desktop` 适配器实例。
- **执行步骤**：无本地 Runner 下检视云端模式能力与在线态；切换桌面模式检验设备离线态与取消能力差异。
- **必须观察到的结果**：云端模式 `requires_local_runner === false` 且绝不伪造本机 CLI 安装；桌面模式独立校验目标设备在线且不盲目复制云端未验证能力开关。

#### AT-23：云端创建任务 504 超时、Token 401 过期、回调乱序与 SSRF 防护（里程碑：G3 / G4）
- **前置条件**：可注入 504 超时、401 令牌过期、重复 Webhook 与内网/云元数据重定向的模拟靶场。
- **执行步骤**：触发创建 504 超时并调用 `reconcileExecution`；触发 401 令牌刷新；重放同 ID Webhook；请求解析到 `169.254.169.254` 或 `127.0.0.1` 的 URL。
- **必须观察到的结果**：504 超时先入 `outcome_unknown`，对账直接接续远端已有任务且 **零重复建单**；401 安全刷新或转 `reauth_required`；Webhook 签名校验并幂等去重；SSRF 目标 `100%` 返回 `403 SSRF_TARGET_BLOCKED`。

#### AT-24：升级 `@botiverse/oar` 或任一国产扩展包回归验证（里程碑：G4）
- **前置条件**：锁定 OAR 基线与适配器契约测试套件。
- **执行步骤**：核对锁定基线版本并运行全部连接器契约、权限守卫与模拟冒烟回归测试。
- **必须观察到的结果**：原有连接器零回归退化，安全权限守卫与能力证据分级 100% 保持生效，异常支持快速回滚至锁定版本。

---

### 3.2 简洁流畅体验验收（AT-25 至 AT-32，对齐 PRD v0.7 第 14.2 节）

#### AT-25：纯人类日常聊天与阅读订阅频道零门槛路径（里程碑：G1）
- **前置条件**：全新人类账号，未连接任何 Agent 或组织。
- **执行步骤**：进入主导航（聊天 / 发现 / 我），完成加联系人、私聊、订阅阅读与收藏。
- **必须观察到的结果**：全程无需连接 Agent、无需建组织、无需理解任何游戏职业或营地设定，三大主导航直观可辨。

#### AT-26：已具备本地工具的用户首次接入轻量 Agent（里程碑：G2）
- **前置条件**：本地工具已就绪，打开 `SetupSession` 与 `AgentProfileRegistry`。
- **执行步骤**：运行五项自动探测、选定安全权限档位（默认 `managed_workspace`）并注册轻量 `AgentProfile`。
- **必须观察到的结果**：自动跳过已满足项，默认分配内置静态头像（零外部生图强依赖），完成后直接进入聊天，零强制捏脸、选职业或开场动画阻塞。

#### AT-27：接入向导中途换设备、返回与重复提交幂等（里程碑：G2）
- **前置条件**：正在进行中的 `SetupSession` 与 `AgentProfileRegistry`。
- **执行步骤**：五项通过后中途切换设备（`switchDevice`）；对同一 `agent_id` 并发或重复提交注册。
- **必须观察到的结果**：更换设备自动使设备绑定项（`runtime_location`、`native_identity`、`minimal_task`）失效重验；重复注册幂等返回同一实例，绝不建双份 Agent。

#### AT-28：简洁任务卡四要素与不透明连接器诚实呈现（里程碑：G3）
- **前置条件**：`TaskCardProjector` 接入细粒度与粗粒度快照（`is_coarse_snapshot: true`）两类连接器事件。
- **执行步骤**：查看执行中、待审批、设备离线、结果待核对的任务卡并注入粗粒度轮询事件。
- **必须观察到的结果**：首屏清晰回答负责人、确定性中文状态标签、待决定事项与成果入口；粗粒度连接器显式标记 `is_coarse_snapshot_only: true` 且 `fake_percentage_bar_rendered === false`，绝不伪造工具步骤或假百分比条。

#### AT-29：群内高频执行事件合并与 1,000 会话防机器人刷屏置顶（里程碑：G3 / G4）
- **前置条件**：1,000 个会话的 `ConversationListProjector`（人类会话排第 1，后台任务会话排第 500）与 `TaskCardProjector`。
- **执行步骤**：向同一任务连续推送 15–20 条高频进展事件，随后触发一次 `waiting_approval`。
- **必须观察到的结果**：`TaskCardProjector` 始终保持单张任务卡并原地累加 `coalesced_event_count`；常规进展仅原地刷新摘要，后台任务仍稳居第 500 不把人类会话挤下去；一旦进入 `waiting_approval` 立即聚合置顶到 `needs_decision_banner`。

#### AT-30：任务交付、直接预览 Diff、修订与验收零弹窗阻塞（里程碑：G3 / G4）
- **前置条件**：任务交付含 Unified Diff 的成果。
- **执行步骤**：打开交付卡查看成果、审阅 Diff、提交修订与验收，并核查受控回写与并发手改保护。
- **必须观察到的结果**：`interactive_controls_blocked === false`、`requires_ceremony_or_reward_dismissal === false`，无需点领奖或关庆祝弹窗即可直接审阅与验收；清晰区分 `delivered` 与 `accepted`；源目录并发手改时回写抛 `409 APPROVAL_BINDING_MISMATCH` 且零部分覆盖。

#### AT-31：低动效、无外部生图与离线私有部署全功能可用（里程碑：G2 / G4）
- **前置条件**：开启 `reduced_motion: true`，无外部图像服务或处于断外网私有部署。
- **执行步骤**：验证默认头像渲染、任务卡展示、频道阅读与连接流程。
- **必须观察到的结果**：100% 核心业务功能与状态文字表达完整可用；`BUILTIN_DEFAULT_AVATARS` 离线可用，零外部云端生图依赖；动画数自动降为 `0`。

#### AT-32：修改 Agent 昵称、更换默认头像、更新职责与切换底层连接器（里程碑：G2 / G3）
- **前置条件**：已注册并已验证连接、存在在途 `Attempt`（绑定 `duty_version = 1`）的 `AgentProfile`。
- **执行步骤**：依次执行改名换默认头像 → 更新职责说明 → 切换底层连接器。
- **必须观察到的结果**：改名换默认头像不递增 `duty_version`、不重置 `connection_verified`、不影响在途任务；更新职责递增为 `duty_version = 2` 且旧在途任务仍锁定 `v1`；切换底层连接器强制将 `connection_verified` 重置为 `false` 要求重验。

---

### 3.3 v0.7 新增架构闭环专项验收（AT-33 至 AT-36）

#### AT-33：本地 `managed_workspace` 无 bypass 真实读写且原目录零污染（里程碑：G0 / G2）
- **前置条件**：含真实代码文件的临时源项目目录、`ManagedWorkspaceEngine` 与 `@botcamp/oar-host`。
- **执行步骤**：准备 `managed_workspace` 隔离目录（`inputs/` 只读 `0o555/0o444`、`workspace/` 副本忽略 `.git`/`node_modules`/`.pnpm-store`/`dist`、`outputs/` 交付目录）→ 在禁用任何危险 bypass 前提下通过 `runManagedWorkspaceSmoke` 真实修改、新增、删除文件 → 核验源目录与 `computeWorkspaceDiff` → 再测 `read_only_probe` 物理只读阻断与清理。
- **必须观察到的结果**：无 bypass 下受控副本顺利完成真实读写并产出标准 Unified Diff；源项目目录内容 SHA-256 与 `mtime` 100% 零漂移；`read_only_probe` 写入 `inputs/` 或 `workspace/` 触发 OS `EACCES/EPERM`，`cleanupAttemptWorkspace` 恢复权限后彻底清除零残留。

#### AT-34：双层凭证硬隔离、防 Prompt 注入横向越权、路径穿越防御与敏感密钥过滤（里程碑：G2）
- **前置条件**：`PolicyEngine` + `ScopedDataPlaneAuthorizer` + `BotCampApiGateway` + `RunnerDataPlaneTransfer`。
- **执行步骤**：
  1. 持 `DeviceControlCredential` 调 `/v1/runner/heartbeat` 及越权调 `/v1/search`、`/v1/tasks`、`/v1/data-plane/*`；
  2. 持本次任务 `TaskScopedGrantToken` 拉取获准引用并模拟 Prompt 注入横向拉取同一用户其他私密文档；
  3. 在 `stageAuthorizedInputs` 注入 `../../escape.txt`、`/tmp/evil.txt`、预埋指向外部目录的活/悬空符号链接与超配额文件；
  4. 在 `outputs/` 混入 `.env.production`、`server.pem` 与含 `-----BEGIN PRIVATE KEY-----` 的文件，调用 `collectAndUploadOutputs` 对接 `/v1/data-plane/artifacts`（含 `read_only_probe` 令牌越权上传）。
- **必须观察到的结果**：设备控制凭证仅能心跳（`200`），碰触数据面/搜索 100% 返回 `403`；Prompt 注入横向读取返回 `403 FORBIDDEN_RESOURCE_DOMAIN`；路径穿越与符号链接逃逸 100% 返回 `403` 且外部目录零写入，超配额返 `413`；敏感文件 100% 过滤（`filtered_sensitive_count === 3`）且脱敏告警零密钥原文，`read_only_probe` 上传返 `403`。

#### AT-35：`1,000 会话 × 50,000 消息 + 10,000 索引文档` 两阶段检索鉴权与延迟压测（里程碑：G1 / G3）
- **前置条件**：`TwoStageSearchEngine`（`node:sqlite` 复合倒排索引）、`PolicyEngine.resolveAccessibleScopeSet`、`ConversationSyncEngine`、`VirtualMessageViewport` 与 `BotCampApiGateway`。
- **执行步骤**：预置 50 域私有数据验证零侧信道与 `EXPLAIN QUERY PLAN`；再预置 `1,000 会话 × 50,000 消息 + 10,000 跨域中英文索引文档`，使用 `performance.now()` 各采样 100 次会话切换与 `GET /v1/search` 查询。
- **必须观察到的结果**：`EXPLAIN QUERY PLAN` 明确包含 `USING INDEX` / `USING COVERING INDEX` 且无 `SCAN indexed_documents`；无权用户命中数严格为 `0`；移出组织或撤权毫秒级归 `0`；100 次采样会话切换 `p95 ≤ 200 ms`（翻阅历史不强拉底部）、`/v1/search` `p95 ≤ 300 ms`。

#### AT-36：独立运行时打包规范、本机 `127.0.0.1` 透明控制面与断网 `< 3s` 物理急停（里程碑：G2 / G4）
- **前置条件**：`RunnerLocalControlPlane`、`SubprocessGroupSupervisor`、`RunnerPersistentLedger` 与 `buildStandaloneRunnerBundleSpec`。
- **执行步骤**：校验跨平台打包规范；测试非环回绑定（`0.0.0.0` / 局域网 IP）拦截、无/错 Token `401` 与恶意网页 `Origin` CSRF `403`；测试暂停/恢复接单；派生真实父进程 + 忽略 `SIGTERM` 的每 `25ms` 写盘孙进程树，调用 `markCloudOffline()` 后通过 `/local/v1/emergency-stop` 物理急停；最后测试 `/local/v1/disconnect`。
- **必须观察到的结果**：全平台打包规格声明 `requires_system_preinstalled_node === false`、`requires_inbound_public_port === false`；非环回绑定抛 `403`、CSRF 返 `403`、错 Token 返 `401`；`active_polling_timers_count === 0`；断网急停 `elapsed_ms < 3000`、父与孙双 PID 均 `ESRCH`、等待 `150ms` 零新增磁盘写入、SQLite 持久落盘 `local_emergency_stopped` 事件。

---

## 4. `AT-01`–`AT-36` 自动化验收测试文件追溯矩阵表

| 验收编号 | 核心验收主题 | 对应自动化测试文件（仓库实际路径） |
| :--- | :--- | :--- |
| **AT-01** | 纯人类无 Agent 聊天/频道阅读与诚实设置向导 | `tests/acceptance-v07.test.ts`、`packages/agent-adapter/tests/agent-adapter.test.ts`、`packages/content/tests/content.test.ts` |
| **AT-02** | 同部署跨组织私聊建群与组织资源隔离 | `tests/acceptance-v07.test.ts`、`packages/policy/tests/policy.test.ts`、`tests/step5-two-stage-search-and-scale.test.ts` |
| **AT-03** | 从零配对本地 Runner、五项探测与密钥零入日志 | `tests/acceptance-v07.test.ts`、`apps/runner/tests/runner.test.ts`、`packages/agent-adapter/tests/agent-adapter.test.ts` |
| **AT-04** | 频道勾选 `Citation` 严格限定范围，未授权不可读 | `tests/step3-scoped-data-plane.test.ts`、`tests/acceptance-v07.test.ts`、`packages/content/tests/content.test.ts`、`packages/policy/tests/policy.test.ts` |
| **AT-05** | 群内双 Agent 显式单层交接（`max_depth = 1`） | `tests/step1-v07-core-convergence.test.ts`、`tests/acceptance-v07.test.ts`、`packages/task-core/tests/task-core.test.ts` |
| **AT-06** | 成果 `v1`/`v2` 独立版本不继承批准与定向修订 | `tests/step2-managed-workspace.test.ts`、`tests/acceptance-v07.test.ts`、`packages/task-core/tests/task-core.test.ts` |
| **AT-07** | 私有成果转频道发布预览草稿与受限源拦截 | `tests/acceptance-v07.test.ts`、`packages/content/tests/content.test.ts` |
| **AT-08** | 20 并发幂等键去重、`409` 冲突与乱序事件防倒退 | `services/api/tests/api.test.ts`、`services/worker/tests/worker.test.ts`、`packages/sync/tests/sync.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-09** | 电脑休眠断网保留最后状态与队列，零盲目重跑 | `tests/step4-runner-local-control.test.ts`、`apps/runner/tests/runner.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-10** | 两段式停止立即吊销短期/平台令牌与回执确认 | `tests/step3-scoped-data-plane.test.ts`、`tests/step4-runner-local-control.test.ts`、`tests/acceptance-v07.test.ts`、`packages/task-core/tests/task-core.test.ts` |
| **AT-11** | 中途撤权/移出组织立即阻断检索、下载与在途令牌 | `tests/step3-scoped-data-plane.test.ts`、`tests/step5-two-stage-search-and-scale.test.ts`、`packages/policy/tests/policy.test.ts`、`packages/sync/tests/sync.test.ts` |
| **AT-12** | Prompt 注入不造权与 `max_depth = 1` 委派熔断 | `tests/step1-v07-core-convergence.test.ts`、`tests/acceptance-v07.test.ts`、`packages/policy/tests/policy.test.ts`、`packages/task-core/tests/task-core.test.ts` |
| **AT-13** | 发帖限流 `429`、拉黑静音与举报下架/恢复索引联动 | `tests/step5-two-stage-search-and-scale.test.ts`、`tests/acceptance-v07.test.ts`、`packages/content/tests/content.test.ts` |
| **AT-14** | 窄屏、纯键盘、高对比度与历史阅读不强拉底部 | `tests/acceptance-v07.test.ts`、`apps/web/tests/web.test.ts`、`packages/contracts/tests/contracts.test.ts`、`tests/step5-two-stage-search-and-scale.test.ts` |
| **AT-15** | 同源 SaaS 与离线私有化目录隔离零回连 | `services/api/tests/api.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-16** | 连接器准入资格拦截与四级能力证据校验 | `packages/runtime-extensions/tests/runtime-extensions.test.ts`、`packages/contracts/tests/contracts.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-17** | 禁危险权限绕过、`resume` 缺失拦截与诚实沙箱披露 | `tests/step2-managed-workspace.test.ts`、`packages/oar-host/tests/oar-host.test.ts`、`tests/clean-room.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-18** | 需求问答、平台审批与原生工具审批三卡硬隔离 | `tests/step1-v07-core-convergence.test.ts`、`tests/step2-managed-workspace.test.ts`、`packages/task-core/tests/task-core.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-19** | Runner 重启 `session_epoch_id` 隔离与代次围栏 | `apps/runner/tests/runner.test.ts`、`tests/step4-runner-local-control.test.ts`、`packages/oar-host/tests/oar-host.test.ts` |
| **AT-20** | 日志/诊断自动脱敏、敏感密钥过滤告警与 TTL 清理 | `tests/step3-scoped-data-plane.test.ts`、`tests/acceptance-v07.test.ts`、`packages/agent-adapter/tests/agent-adapter.test.ts` |
| **AT-21** | 依赖清单零漂移、许可白名单、核心隔离与洁净室门禁 | `tests/clean-room.test.ts`、`tests/step1-v07-core-convergence.test.ts` |
| **AT-22** | 国产办公连接器云端与桌面远控模式独立能力验收 | `packages/runtime-extensions/tests/runtime-extensions.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-23** | 云任务 504 超时对账、401 刷新、Webhook 去重与 SSRF 拦截 | `packages/runtime-extensions/tests/runtime-extensions.test.ts`、`packages/provider-clients/tests/provider-clients.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-24** | OAR / 扩展升级全量连接器契约与守卫回归 | `packages/oar-host/tests/oar-host.test.ts`、`packages/runtime-extensions/tests/runtime-extensions.test.ts`、`tests/step2-managed-workspace.test.ts` |
| **AT-25** | 纯聊天与频道阅读零游戏化前置门槛 | `tests/acceptance-v07.test.ts`、`tests/step1-v07-core-convergence.test.ts` |
| **AT-26** | 首次接入轻量 `AgentProfile` 零捏脸/生图前置阻塞 | `tests/step1-v07-core-convergence.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-27** | 接入向导换设备重验与重复提交幂等不建双份 | `tests/acceptance-v07.test.ts`、`packages/agent-adapter/tests/agent-adapter.test.ts` |
| **AT-28** | 任务卡首屏四要素与不透明连接器零假百分比条 | `tests/acceptance-v07.test.ts`、`apps/web/tests/web.test.ts`、`packages/runtime-extensions/tests/runtime-extensions.test.ts` |
| **AT-29** | 高频事件原地合并与 1,000 会话防机器人过程刷屏 | `tests/step5-two-stage-search-and-scale.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-30** | 无领奖/庆祝弹窗直接审阅成果与 Diff、冲突保护回写 | `tests/step2-managed-workspace.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-31** | 低动效、无外部生图与离线私有部署内置默认头像 | `tests/step1-v07-core-convergence.test.ts`、`tests/acceptance-v07.test.ts`、`apps/web/tests/web.test.ts` |
| **AT-32** | 改名换头像不影响权限、职责版本化与换连接器重验 | `tests/step1-v07-core-convergence.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-33** | 本地 `managed_workspace` 无 bypass 真实读写且原目录零污染 | `tests/step2-managed-workspace.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-34** | 双层凭证硬隔离、防横向越权、路径/符号链接逃逸拦截与密钥过滤 | `tests/step3-scoped-data-plane.test.ts`、`tests/acceptance-v07.test.ts` |
| **AT-35** | `1,000 × 50,000` 两阶段检索 `EXPLAIN` 命中索引与 `p95` 延迟达标 | `tests/step5-two-stage-search-and-scale.test.ts` |
| **AT-36** | 独立运行时打包规范、`127.0.0.1` 透明控制面与断网 `< 3s` 物理急停 | `tests/step4-runner-local-control.test.ts`、`tests/acceptance-v07.test.ts` |
