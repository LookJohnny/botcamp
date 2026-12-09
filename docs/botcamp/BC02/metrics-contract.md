# BC02：BotCamp 指标契约与事件口径规范（Metrics Contract）

- **版本**：`1.0` · **日期**：`2026-12-06`（Asia/Shanghai）
- **任务 ID**：`BC02`（依赖：`BC00`、`BC01`）
- **方法依据**：`M02`（Google HEART / Goals–Signals–Metrics）、`M05`（Google SRE SLI/SLO）、`M10`（Microsoft 可信实验）、`M11`（AWS 成本优化）
- **配套交付物**：
  - 持久化采集与计算模块：`services/api/src/bc-telemetry.ts`（`BotCampTelemetryLedger` / `TelemetryService`）
  - JSON Schema 契约（Draft 2020-12）：`docs/botcamp/BC02/event-schema.json`
  - 事件验证与实测样本报告：`docs/botcamp/BC02/event-validation.md`
  - 自动化契约测试：`tests/bc02-telemetry-contract.test.ts`
- **证据边界声明**：本文档本身属于 **`E0`（契约与公式定义）**；本地可复现采集、去重、乱序检测、隐私拦截与指标重算验证见 `event-validation.md`（**`E1`**）。在未接入获授权真实用户环境与对账账单前，**不宣称 `E3`（真实用户观察）或 `E4`（真实经营结果）证据**。

---

## 1. BC02 改进卡（依据指南 §4.1）

1. **问题证据**：`docs/botcamp/BC00/current-state.md` §6.1 核实 `/v1/platform/*` 此前仅有内存态 SSE 推送总线（`PlatformEventHub`），缺少持久化指标事件表、逻辑去重约束、真实/测试流量隔离标记、敏感字段写入拦截，也未将系统执行结束（`task_completed`）与用户验收（`outcome_confirmed`）分开统计。
2. **用户结果**：让产品负责人、工程团队与后续 `BC03`–`BC14` 任务基于同一套可重算、防污染、隐私安全的事件契约衡量用户首次价值、内容复用、端到端交付率、邀请协作与真实成本贡献，避免用模拟流量、Bot 自评或幸存者偏差掩盖真实失败。
3. **最小改动**：新增独立可挂载 SQLite 遥测账本模块 `services/api/src/bc-telemetry.ts`（幂等建表 `bc_telemetry_events` 与 `bc_usage_telemetry_events`），配合 JSON Schema 2020-12 契约、8 项核心指标卡片与自动化测试，不破坏现有运行态表结构。
4. **验收证据**：`tests/bc02-telemetry-contract.test.ts` 覆盖用户动作链重建、50 次重复上报去重、测试/模拟流量零混入、乱序与缺失前置事件检查、Bot 自评阻断 `outcome_confirmed` 以及敏感字段/令牌零落盘校验（`E1`）。
5. **风险与恢复**：纯新增独立模块与独立表，不修改现有 `platform-store.ts` 与运行态数据；如需停用或回退，移除模块挂载并丢弃/归档 `bc_telemetry_events` 与 `bc_usage_telemetry_events` 表即可，零费用影响、零外部副作用。
6. **范围限制**：本次在隔离 SQLite 与本地测试环境完成契约与计算引擎验证（`E0` + `E1`）；尚未接入真实生产流量部署与真实用户采样，真实生产遥测开启前仍需符合既有授权与留存合规策略。

---

## 2. 事件契约先于看板（全局数据卫生规则，依据指南 §7.1）

### 2.1 标准事件信封（`bc_telemetry_events`）

每条持久化事件必须满足 `event-schema.json`（`schema_version = "1.0"`），核心字段如下：

| 字段 | 类型 / 枚举 | 必填 | 契约说明 |
|---|---|---|---|
| `event_id` | `string`（全局唯一） | 是 | 单条上报记录唯一 ID（如 `tevt_<uuid>`） |
| `schema_version` | `"1.0"` | 是 | 固定契约版本，不兼容变更须升版本并演练共存 |
| `event_name` | 13 项标准事件枚举 | 是 | `onboarding.step`、`content.viewed`、`content.saved`、`content.reused`、`task.submitted`、`task.accepted`、`task_completed`、`outcome_confirmed`、`handoff.created`、`share.created`、`share.opened`、`invite.collaboration_completed`、`usage.recorded` |
| `occurred_at` | ISO-8601 UTC 时间戳 | 是 | 动作真实发生时间（业务统计与因果排序的基准时间） |
| `received_at` | ISO-8601 UTC 时间戳 | 是 | 服务端落库时间（用于检测迟到事件、网络滞后与客户端时钟偏移） |
| `environment` | `test` \| `sandbox` \| `local_dev` \| `self_hosted` \| `saas_prod` | 是 | 运行环境标识；真实经营 KPI **默认仅纳入 `saas_prod` 与 `self_hosted`** |
| `is_synthetic` | `boolean` | 是 | 种子演示账号、自动化测试、压测与模拟回放必须显式标为 `true`，**严禁混入真实 KPI 分母** |
| `is_internal` | `boolean` | 否（默认 `false`） | 内部开发/测试/运营自用账号标记，真实 KPI 默认排除 |
| `subject_pseudonym_id` | `psid_<64 hex>` | 是 | 基于服务端盐值的 HMAC-SHA256 匿名化主体标识；**严禁存入原始邮箱、手机号、明文用户名或会话令牌** |
| `source_actor_kind` | `human` \| `bot` \| `system` | 否（默认 `human`） | 区分真实人类、Agent Bot 与平台系统；用于阻断 Bot 自评与隔离非人类主体 |
| `space_domain` | `personal` \| `team` | 是 | 资料域类型，确保个人与团队指标可分群且不串用 |
| `space_id` | `string` | 是 | 所属个人空间或团队空间稳定 ID |
| `object_type` / `object_id` | `string` | 是 | 关联对象类型（`onboarding` / `content` / `task` / `artifact` / `handoff` / `share` / `invite` / `usage` 等）与稳定 ID |
| `outcome` | `succeeded` \| `failed` \| `canceled` \| `pending` \| `blocked_precondition` | 是 | 显式结果态；无厂商账号/资质记为 `blocked_precondition`，区别于平台故障 |
| `source` | `client` \| `server` \| `runner` | 是 | 上报来源，用于客户端与服务端双端计数对账 |
| `logical_dedup_key` | `string` | 是 | 逻辑动作幂等键；数据库唯一约束 `UNIQUE(subject_pseudonym_id, event_name, logical_dedup_key)` 保证重试不重复计数 |
| `correlation_id` | `string \| null` | 否 | 因果链路追踪 ID，用于重建一次用户操作的完整事件流 |
| `cohort_vendor` / `cohort_os` / `cohort_device` | `string \| null` | 否 | 分群切面（厂商、操作系统、设备形态），避免均值掩盖不可用群体 |
| `properties` | 扁平标量键值对象 | 否 | 仅允许结构化引用 ID、步骤名、枚举原因与数值指标；经严格隐私与密钥守卫校验 |

### 2.2 用量事件信封（`bc_usage_telemetry_events`）

除上述公共隔离字段外，用量事件额外强制携带：
- `billing_account_id`（`string | null`：`billing_mode = "platform_metered"` 时必填；其余模式允许为 `null`）
- `billing_mode`（`not_applicable` | `no_platform_charge` | `external_unobserved` | `platform_metered`）
- `resource_kind`（如 `tokens`、`storage_bytes`、`egress_bytes`、`runner_seconds`、`payment_revenue_cents`、`subscription_renewal_cents`、`refund_cents`、`variable_cost_cents`、`free_subsidy_cents`）
- `quantity`（`number | null`：缺失成本或外部不可观测时必须为 `null`，**绝不填 `0` 伪造零成本**）
- `unit`（单位，如 `tokens`、`bytes`、`seconds`、`cny_cents`、`unknown`）
- `cost_status`（`reconciled` | `estimated` | `unknown` | `external_unobserved` | `no_platform_charge` | `not_applicable`）
- `reconciliation_ref`（必填对账依据，如发票号、支付流水号、Runner 作业 ID 或账单批次 ID）
- 逻辑去重：`UNIQUE(subject_pseudonym_id, resource_kind, logical_dedup_key)`。

### 2.3 `task_completed` 与 `outcome_confirmed` 严格分离（指南 §7.1）

| 事件 | 语义边界 | 允许发射主体 | 是否计入“有效交付用户数”与 Agent 重复价值 |
|---|---|---|---|
| `task_completed` | 系统或 Runner 执行结束（含成功、失败、主动取消） | `server`、`runner`、`bot` | **否**（仅用于端到端执行终态分布与诊断对比） |
| `outcome_confirmed` | 用户明确接受成果，或通过事先声明的客观验收规格（`confirmation_method = "objective_check"` + 非空 `objective_check_spec_id`） | `human`；或满足客观验收条件的 `system`。**严格拒绝 `source_actor_kind = "bot"`（返回 `BOT_SELF_EVAL_FORBIDDEN`），且拒绝把“仅打开预览（`artifact_opened_only`）”上报为确认** | **是** |

### 2.4 隐私与凭据守卫（Privacy & Secret Guard）

写入 `bc_telemetry_events` 与 `bc_usage_telemetry_events` 前执行强制拦截，违规即抛出 `TELEMETRY_PRIVACY_VIOLATION` 且**零字节落盘**（错误文案绝不回显原始密钥）：
1. **禁止键名**：`body`、`message_body`、`raw_body`、`content_body`、`content`、`raw_content`、`message_content`、`text_content`、`file_content`、`file_body`、`file_data`、`system_prompt`、`prompt`、`user_prompt`、`raw_prompt`、`prompt_text`、`chain_of_thought`、`reasoning_trace`、`api_key`、`apikey`、`password`、`passwd`、`passphrase`、`token`（含 `*_token`；仅 `token_count` / `input_tokens` / `output_tokens` / `total_tokens` / `cached_tokens` 数值计数例外）、`secret`、`private_key`、`authorization`、`cookie`、`credential(s)`、`email`、`phone(_number)`、`ip_address`。
2. **禁止值模式**：`sk-*` 模型密钥前缀、`bc_pgrant_*` 短期数据面令牌、`bc_sess_*` 会话令牌、`Bearer <token>`、GitHub/AWS/Slack 凭据前缀（`ghp_` / `gho_` / `github_pat_` / `AKIA...` / `xox*-`）、PEM 私钥头、JWT 串、原始邮箱格式，以及长度超过 `256` 字符的自由文本（强制改传引用 ID）。

### 2.5 阶段主次约束（指南 §7.2）

早期阶段**只选 1–2 个主要结果指标**作为迭代北极星，其余作为诊断或安全/成本护栏，不将全部 8 项设成全员 KPI：
- **Agent 价值验证期（对应 `BC01` `H1`）**：主要结果指标为 **#3 有效交付用户数** + **#6 重复价值（Agent 轨）**；约束护栏为 **#5 端到端交付率**、**#8 平台 SLI 与成本核对**、零跨域/隐私事故。
- **无 Agent 内容验证期（对应 `BC01` `H2`）**：主要结果指标为 **#4 内容重复使用** + **#6 重复价值（内容轨）**；约束护栏为零未授权内容泄露、零强制 Agent 拦截步骤。
- **协作与商业验证期（对应 `BC01` `H3`）**：主要结果指标为 **#7 有效邀请协作** + **#8 账户期间贡献与真实收款**。

---

## 3. 八项最小指标集完整指标卡（依据指南 §7.2）

> 通用排除项（以下 8 张卡片均强制适用）：
> - 排除 `is_synthetic = true`（种子演示、自动化测试、压测）；
> - 排除 `is_internal = true`（内部研发/测试人员账号）；
> - 排除非真实运行环境（`test`、`sandbox`、`local_dev`），默认仅统计 `saas_prod` 与 `self_hosted`；
> - 所有分群均支持按 `space_domain`（`personal` / `team`）、`cohort_vendor`（厂商）、`cohort_os`（操作系统）、`cohort_device`（设备形态）切分，避免整体均值掩盖不可用群体。

---

### 指标 1：首次设置漏斗（`onboarding_funnel`）

- **目标（Goal）**：衡量准备接入 Agent 的用户能否顺畅走完首次设置并拿到第一个确认成果，清晰拆分“缺前置账号”“接入失败”与“结果无价值”。
- **信号（Signals）**：`onboarding.step`（`properties.step` ∈ `setup_started` → `prerequisite_ready` → `auth_verified` → `connection_verified` → `first_outcome_confirmed`）以及同批用户的 `outcome_confirmed`（`outcome = "succeeded"`）。
- **公式（Formula）**：
  - 各阶段相对起点转化率 = `stage_users(s) / started_users`
  - 相邻步骤转化率 = `stage_users(s_i) / stage_users(s_{i-1})`
  - 流失归因人数（针对未到达 `first_outcome_confirmed` 的 `started_users`）分列：`no_account`、`connect_failed`、`no_value`、`other`。
- **分母（Denominator）**：观察窗内触发 `onboarding.step(step = "setup_started")` 的去重真实人类用户数（`subject_pseudonym_id`）。不把未点击接入设置的纯内容用户强行塞入此分母。
- **去重（Deduplication）**：事件层按 `(subject_pseudonym_id, "onboarding.step", logical_dedup_key)` 去重；漏斗各阶段按 `subject_pseudonym_id` 去重计数，且下游阶段人数严格限定为 `setup_started` 分母子集。
- **时间窗（Time Window）**：按设置发起批次（周/试点期）统计，观察至窗口截止 `as_of`。
- **分群（Cohorts）**：`space_domain`（个人/团队）、`cohort_vendor`（Antigravity / Claude Code / Codex / Cloud API）、`cohort_os`（macOS / Windows / Linux）、`cohort_device`（desktop / mobile）。
- **排除项（Exclusions）**：通用排除项；`source_actor_kind = "bot"`；跳过 Agent 设置仅浏览内容的用户。
- **采集来源（Source）**：`client`（发起向导）+ `server`/`runner`（真实前置校验、授权校验、连接探针与成果确认；绝不以用户点击“已完成”按钮替代真实连接检查）。
- **责任人（Owner）**：Onboarding & Connector 负责人（对应 `BC04` / `BC07`）。
- **解读原则**：`no_account`（前置条件不足）不掩盖、也不错归为产品 Bug，但保留在总漏斗与原因拆分中；`connect_failed` 指向 `BC04`/`BC07` 接入摩擦；`no_value` 指向首任务设计或模型质量问题。

---

### 指标 2：首次价值时间（`time_to_first_value`）

- **目标（Goal）**：衡量用户从开始实际使用到拿到第一个真实确认成果所需的时间成本，同时诚实暴露未完成与放弃规模。
- **信号（Signals）**：起点为每名真实人类用户在观察窗内最早的 `onboarding.step(step = "setup_started")`、`task.submitted`、`task.accepted` 或 `content.viewed`；终点为该用户不早于起点的首次 `outcome_confirmed(outcome = "succeeded")`。
- **公式（Formula）**：
  - 单人耗时 $\Delta t_u = t_{\text{first\_confirmed}}(u) - t_{\text{start}}(u)$（毫秒）
  - 报告成功者分布：`p50_ms`（按最近秩 $\lceil 0.50 \cdot N \rceil$）、`p95_ms`（按最近秩 $\lceil 0.95 \cdot N \rceil$）、`min_ms`、`max_ms`、`sample_size`
  - **必须并列报告**：`cohort_users`（总起点人数）、`succeeded_users`（成功人数）、`incomplete_or_abandoned_users`（= `explicitly_abandoned_users` + `still_incomplete_users`）与 `completion_rate = succeeded_users / cohort_users`。
- **分母（Denominator）**：完成率分母为全部 `cohort_users`；分位数（`p50_ms` / `p95_ms`）分母为 `succeeded_users`（且必须与未完成/放弃人数同屏展示）。
- **去重（Deduplication）**：按 `subject_pseudonym_id` 取最早起点与最早确认终点，每名用户最多贡献 1 个样本。
- **时间窗（Time Window）**：按开始使用批次统计（如周批次或试点期），标注统计截止时间 `as_of`。
- **分群（Cohorts）**：`space_domain`、`cohort_vendor`、`cohort_os`、`cohort_device`。
- **排除项（Exclusions）**：通用排除项；无起点记录的孤立事件（同时由 `inspectEventIntegrity` 告警）；仅有 `task_completed` 但未 `outcome_confirmed` 的记录（计入未完成而非成功）。
- **采集来源（Source）**：`client` + `server`（均以 `occurred_at` 计算耗时，不受网络晚到 `received_at` 失真影响）。
- **责任人（Owner）**：核心激活体验负责人（对应 `BC03` / `BC07`）。
- **解读原则**：**绝不能只报告成功者的平均耗时**来掩盖高放弃率；若 `incomplete_or_abandoned_users` 占比高，优先修阻断而非调优成功路径毫秒数。

---

### 指标 3：有效交付用户数（`weekly_effective_delivery_users`）

- **目标（Goal）**：验证 `BC01` 核心假设 `H1` —— 每周究竟有多少真实人类用户通过 BotCamp 获得了真正可用并获验收的交付成果。
- **信号（Signals）**：`outcome_confirmed`（`outcome = "succeeded"`，且 `source_actor_kind = "human"`，或 `source_actor_kind = "system"` 且携带 `confirmation_method = "objective_check"` 与预声明 `objective_check_spec_id`）。
- **公式（Formula）**：
  - 滚动 7 天指标 = `COUNT(DISTINCT subject_pseudonym_id)` where `event_name = "outcome_confirmed"` AND `outcome = "succeeded"` AND `occurred_at ∈ (as_of - 7d, as_of]`
  - 自然周序列（`weekly_buckets`）：按 UTC ISO 周（周一 00:00:00Z 起）统计每周去重有效交付用户数与确认成果总次数。
  - 诊断副指标：`task_completed_only_users_excluded`（仅有 `task_completed` 而无 `outcome_confirmed` 的人数，单独展示以证明未混用）。
- **分母（Denominator）**：绝对去重人数指标（用于周趋势与试点转化追踪）；做渗透率辅助分析时分母明确写为同期活跃提交任务真实用户数。
- **去重（Deduplication）**：事件层按 `(subject_pseudonym_id, "outcome_confirmed", logical_dedup_key)` 去重；用户层按 `subject_pseudonym_id` 每周去重（同一用户一周确认 10 次仍计 1 人）。
- **时间窗（Time Window）**：最近 7 个自然日 `(as_of - 7d, as_of]` 及按 ISO 自然周分桶。
- **分群（Cohorts）**：`space_domain`（个人/团队）、`cohort_vendor`、`cohort_os`、`cohort_device`。
- **排除项（Exclusions）**：通用排除项；纯 `task_completed` 未验收记录；任何 `source_actor_kind = "bot"` 自评（采集层直接拒收）；仅点开成果预览（`artifact_opened_only`）。
- **采集来源（Source）**：`server`（人类在客户端确认后由服务端鉴权落库）或 `server`/`runner`（预声明客观验收检查通过）。
- **责任人（Owner）**：产品与任务交付负责人（对应 `BC01` `H1` / `BC07` / `BC12`）。
- **解读原则**：初期核心假设指标；严禁把在线时长、聊天消息条数或 Bot 回复条数当作成果替代品。

---

### 指标 4：内容重复使用（`content_reuse`）

- **目标（Goal）**：独立验证 `BC01` 假设 `H2` —— 不使用 Agent 的内容路径是否具备“发现/保存 → 主动找回复用”的真实价值。
- **信号（Signals）**：`content.viewed` → `content.saved`（区分收藏类型 `live_citation` / `authorized_copy`）→ `content.reused`（携带 `properties.reuse_path`：`bookmark_reopened`、`search_hit_opened`、`cited_in_message`、`used_in_task`、`shared_forward`）。
- **公式（Formula）**：
  - `reuse_rate = reused_users / saved_users_denominator`
  - 并列报告 `viewed_users`、`saved_users_denominator`、`reused_users`、`non_agent_only_reused_users`（从未发起过任何 Agent 任务的纯内容复用用户数）与 `reuse_paths` 路径分布。
- **分母（Denominator）**：观察窗内至少完成 1 次 `content.saved(outcome = "succeeded")` 的去重真实人类用户数。
- **去重（Deduplication）**：事件层按 `(subject_pseudonym_id, event_name, logical_dedup_key)` 去重；用户层按 `subject_pseudonym_id` 去重，且要求 `content.reused` 匹配同一用户此前已 `content.saved` 的同一 `object_id`。
- **时间窗（Time Window）**：观察窗默认 14 天（配合 5 分钟防误触最小间隔 `content_reuse_min_delay_ms = 300,000 ms`：保存后 5 分钟内的即时刷新记录在 `ignored_immediate_refreshes`，不计入有效复用）。
- **分群（Cohorts）**：`space_domain`、`cohort_os`、`cohort_device`（以及是否纯内容无 Agent 用户）。
- **排除项（Exclusions）**：通用排除项；保存后 `< 5 分钟` 的即时刷新/误触；被推送通知强行拉回但未打开具体内容的曝光；与 Agent 任务指标严格分轨报告。
- **采集来源（Source）**：`server`（收藏/检索命中/引用落库）+ `client`（打开详情，配合服务端对账）。
- **责任人（Owner）**：聊天与内容路径负责人（对应 `BC03` / `BC09`）。
- **解读原则**：**绝不强迫内容用户接入 Agent**；若 `saved_users` 高而 `reused_users` 趋近于 0，说明“只存不用”，应停止扩建复杂发现页推荐流。

---

### 指标 5：端到端交付率（`end_to_end_delivery_rate`）

- **目标（Goal）**：诚实度量被平台受理的任务在声明时间窗内端到端可靠交付的比例，杜绝剔除失败/取消或用未成熟批次制造虚高成功率。
- **信号（Signals）**：`task.accepted`（受理批次锚点）→ `task_completed`（`succeeded` / `failed` / `canceled`，超时记 `failure_reason = "timed_out"` 或窗口到期仍无终态）→ `outcome_confirmed`（人工/客观确认子集）。前置条件失败记 `outcome = "blocked_precondition"`。
- **公式（Formula）**：
  - 成熟批次判定：`as_of >= accepted_at + task_completion_window_ms`（默认 `24h = 86,400,000 ms`）。
  - 成熟分母恒等式：`mature_denominator = succeeded + failed + canceled + timed_out`（失败、主动取消、超时**全部保留在分母中**）。
  - `delivery_rate = succeeded / mature_denominator`（执行端到端成功率）
  - `confirmed_delivery_rate = confirmed_succeeded / mature_denominator`（获用户验收的端到端交付率）
  - 未走完 24h 窗口的已受理任务**全部单列**在 `immature_cohort_count`（按提交日期批次 `cohorts_by_date` 标记 `is_mature = false`），不进入成熟分子或分母。
  - 无厂商账号/权限的前置阻断任务单列为 `blocked_precondition_count`，不混入已受理任务分母。
- **分母（Denominator）**：所有进入成熟观察窗的已受理真实任务数（按 `object_id` 去重，不含 `blocked_precondition` 与未成熟批次）。
- **去重（Deduplication）**：按任务 `object_id` 去重；同一任务的重复 `task.accepted` / `task_completed` 上报经 `logical_dedup_key` 抑制。
- **时间窗（Time Window）**：事先声明的完成窗口默认 `24 小时`（可按长任务类型显式声明并在报告中回显 `completion_window_ms`）。
- **分群（Cohorts）**：按提交日期批次 `cohorts_by_date`、`space_domain`、`cohort_vendor`（区分不同厂商失败率）、`cohort_os`、`cohort_device`。
- **排除项（Exclusions）**：通用排除项；未走完观察窗的未成熟任务（单列不混算）；未被平台受理的前置条件不足请求（单列为 `blocked_precondition_count`）。**已被接受任务中的第三方厂商故障必须计入端到端失败，绝不剔除**。
- **采集来源（Source）**：`server`（权威任务受理与终态账本）+ `runner`（执行终态回执）。
- **责任人（Owner）**：任务账本与可靠性负责人（对应 `BC06` / `BC11`）。
- **解读原则**：同时看 `delivery_rate` 与 `confirmed_delivery_rate` 及 `canceled`/`timed_out` 拆分；若某厂商分群失败率远高于均值，必须暴露在分群报告中。

---

### 指标 6：重复价值（`repeat_value`，第 7–13 天，内容与 Agent 分轨）

- **目标（Goal）**：衡量首次体验到真实价值的用户是否在第 2 周（第 7–13 天）自然回来再次获得价值，检验产品粘性而非一次性好奇。
- **信号（Signals）**：
  - **Agent 轨**：首次价值 `t_0` = 最早一次 `outcome_confirmed(outcome = "succeeded")`；复访价值 = 在 `[t_0 + 7d, t_0 + 14d)` 内再次发生 `outcome_confirmed(outcome = "succeeded")`。
  - **内容轨**：首次价值 `t_0` = 最早一次 `content.saved` 或 `content.reused`（`outcome = "succeeded"`）；复访价值 = 在 `[t_0 + 7d, t_0 + 14d)` 内再次发生 `content.viewed`、`content.saved` 或 `content.reused`（`outcome = "succeeded"`）。
- **公式（Formula）**：
  - 成熟批次判定：`as_of >= t_0 + 14 天`（完整走过第 7–13 天全部 7 个自然日）。未满 14 天者计入 `immature_cohort_users`，不进入成熟分母。
  - `agent.repeat_value_rate = agent.repeat_value_users_d7_d13 / agent.mature_cohort_users`
  - `content.repeat_value_rate = content.repeat_value_users_d7_d13 / content.mature_cohort_users`
- **分母（Denominator）**：各轨道分别以“首次价值时间距 `as_of` 已满 14 个完整自然日”的同批去重真实人类用户数为分母。
- **去重（Deduplication）**：按 `subject_pseudonym_id` 去重，每名用户在对应轨道仅计算 1 次首值锚点 `t_0` 与 1 次第 7–13 天是否命中。
- **时间窗（Time Window）**：自定义 7 天窗口 `[t_0 + 7d, t_0 + 14d)`（即第 7、8、9、10、11、12、13 天，左闭右开），满 14 天后锁定批次结果。
- **分群（Cohorts）**：严格分轨（`agent` vs `content`），并支持按 `space_domain`、`cohort_vendor`、`cohort_os`、`cohort_device` 下钻。
- **排除项（Exclusions）**：通用排除项；未走完 14 天窗口的未成熟同批用户（单列 `immature_cohort_users`）；Agent 轨严禁把 `task_completed` 或仅打开页面计为重复价值。
- **采集来源（Source）**：`server` 权威持久化事件记录。
- **责任人（Owner）**：产品负责人与试点研究负责人（对应 `BC12` / `BC14`）。
- **解读原则**：**明确标注为自定义第 7–13 天重复价值窗口，严禁与行业常规“单日 D7 留存”直接横向比较**；低样本试点期如实报告“几人中几人复访及原因”，不宣称统计显著或 PMF。

---

### 指标 7：有效邀请协作（`effective_invited_collaboration`）

- **目标（Goal）**：检验 `BC01` 假设 `H3` 的增长前半程 —— 分享成果后是否真正引发了另一名真实人类的实质性协作，而非虚假的链接点击或空注册。
- **信号（Signals）**：
  - 分享发起：`share.created`（`outcome = "succeeded"`）
  - 外部打开与注册（**单独报告，绝不冒充协作**）：`share.opened`（`properties.resulted_in_signup` 标记是否产生注册）
  - 有效协作完成：`invite.collaboration_completed`（`outcome = "succeeded"`，`source_actor_kind = "human"`，`properties.collaboration_action` ∈ `comment_after_view` | `task_takeover` | `template_delivery` | `artifact_review`）
- **公式（Formula）**：
  - `effective_collaboration_rate = shares_with_effective_collaboration / shares_created`
  - 并列单独报告：`share_link_opens`、`distinct_external_openers`、`invite_signups_separate`、`effective_collaborations`、`self_action_excluded_count`、`actions_breakdown`。
- **分母（Denominator）**：观察窗内由真实人类显式发出的去重成果分享/邀请批次数（`share.created` 按 `object_id` 去重）。
- **去重（Deduplication）**：分享转化率分子按 `share_id` 去重；事件层按 `(subject_pseudonym_id, event_name, logical_dedup_key)` 去重。
- **时间窗（Time Window）**：分享发出后的 `7 个自然日`（`invite_collab_window_ms = 604,800,000 ms`）。
- **分群（Cohorts）**：`space_domain`（个人分享 vs 团队内部交接）、`collaboration_action` 类型、`cohort_device`。
- **排除项（Exclusions）**：通用排除项；分享者本人的自发自开或自评自接（`subject_pseudonym_id === creator_pseudonym_id`，单列计入 `self_action_excluded_count`）；`source_actor_kind = "bot"` 的自动回复；**纯点击链接与纯注册绝不计入有效协作**。
- **采集来源（Source）**：`server`（分享令牌签发、受控访问鉴权、评论/接手/模板交付写操作落库）。
- **责任人（Owner）**：分享与协作增长负责人（对应 `BC09` / `BC12`）。
- **解读原则**：单次分享或点击链接不构成网络效应证据；只有外部真实人类持续完成实质协作，才支撑后续团队付费验证。

---

### 指标 8：经营与可靠性（`business_and_reliability`）

- **目标（Goal）**：以可核对流水与真实运行 SLI 约束增长与补贴，防止把沙盒支付、未对账估算或缺失成本填零当成真实盈利，同时将平台自身可靠性与端到端可靠性并列披露。
- **信号（Signals）**：
  - 经营侧：`bc_usage_telemetry_events`（`payment_revenue_cents`、`subscription_renewal_cents`、`refund_cents`、`variable_cost_cents`、`free_subsidy_cents` 以及非平台收费状态事件），每条强制带 `reconciliation_ref` 与 `billing_mode`。
  - 可靠性侧：`task.accepted`（平台受理 SLI）、成熟任务终态（端到端失败数 `failed + timed_out`）、`blocked_precondition`（前置条件缺失单列）、失败/待定后恢复成功记录（`recovered_task_count`）。
- **公式（Formula）**：
  - `net_revenue_cents = gross_revenue_cents - refunds_cents`（仅纳入 `cost_status = "reconciled"` 且属于真实生产/自托管环境的记录；年付分摊口径在账单层按服务期分摊后入账）
  - `account_contribution_cents`：
    - 若存在任意 `cost_status = "unknown"` 或平台计量记录 `quantity = null`：**强制返回 `null`**，且 `contribution_status = "incomplete_unknown_costs"`（**严禁填 `0` 掩盖缺失成本**，遵循指南 §8.3）
    - 仅当全部变动成本已核对时，返回 `net_revenue_cents - reconciled_variable_cost_cents`（`free_subsidy_cents` 独立单列，不重复扣除）
  - `platform_task_acceptance_sli = accepted_tasks / (accepted_tasks + platform_rejected_non_precondition)`
  - 并列报告 `external_unobserved_event_count`（用户自付外部厂商且平台不可观测，**不计入平台收入、不计入平台成本、也不标为零费用**）、`no_platform_charge_event_count`、`not_applicable_event_count` 与 `excluded_sandbox_or_synthetic_usage_events`。
- **分母（Denominator）**：
  - 经营对账以对应计费周期内经 `reconciliation_ref` 核对的真实外部交易与资源流水为准；
  - 平台受理 SLI 分母为剔除 `blocked_precondition` 后的平台受理请求总数。
- **去重（Deduplication）**：用量流水按 `(subject_pseudonym_id, resource_kind, logical_dedup_key)` 唯一去重，确保支付回调与 Runner 用量重放不重复入账。
- **时间窗（Time Window）**：按计费周期/自然月（经营）与 7–14 天基线窗口（可靠性 SLI/SLO），明确标注 `window_start` 与 `window_end`。
- **分群（Cohorts）**：`space_domain`（个人/团队）、`billing_mode`、`cohort_vendor`。
- **排除项（Exclusions）**：支付沙盒（`environment = "sandbox"`）、自动化测试（`environment = "test"`）、`is_synthetic = true`、`is_internal = true`、口头付费意愿与零元体验单均与真实外部收入严格隔离（单列于 `excluded_sandbox_or_synthetic_usage_events`）。
- **采集来源（Source）**：`server` 权威计费/用量对账账本与任务状态账本。
- **责任人（Owner）**：计费商业化与 SRE 负责人（对应 `BC10` / `BC11` / `BC13` / `BC14`）。
- **解读原则**：跨空间泄露、错误付款归属、重复扣款或敏感信息入日志时立即触发停用与止血，不等待错误预算耗尽；缺少真实成本或续费数据时保留未知，不伪造精确 LTV/CAC 或利润率。

---

## 4. 指标与 BC01 核心假设映射及停止条件

| BC01 假设 | 主衡量指标 | 必配护栏指标 | 停止/暂停触发条件（对应 `BC02` `stop_conditions`） |
|---|---|---|---|
| `H1` 单入口委派与交接 | #3 有效交付用户数、#6 重复价值（Agent 轨） | #1 设置漏斗、#2 首次价值时间、#5 端到端交付率 | 指标分母漂移、客户端/服务端计数未对账或模拟数据混入时，**禁止作出实验结论** |
| `H2` 无 Agent 内容复用 | #4 内容重复使用、#6 重复价值（内容轨） | #8 隐私与权限拦截（0 泄露） | 发现任一消息正文、文件内容、提示词或凭据进入遥测日志时，**立即停止相关采集并修复** |
| `H3` 分享协作与真实付费 | #7 有效邀请协作、#8 实收与账户期间贡献 | #8 未知成本标注与沙盒隔离 | 沙盒/测试数据未隔离或成本未知被填零时，**禁止开展定价与扩量决策** |
