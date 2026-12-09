# BC10：套餐权益、用量计费、支付沙盒与单位贡献模型契约（Billing Contract）

- **任务 ID**：`BC10`（套餐权益、用量与支付沙盒）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **依据来源**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§8.1–8.3、§6.2；`BotCamp_Improvement_Backlog_2026-12-06.json`（`BC10`、`billing_state_rule`）
- **核心代码与配置**：
  - `services/api/src/bc-billing-sandbox.ts`（独立 SQLite WAL 模块 `BillingAndEntitlementsSandbox`，待 Wave 4 挂载至 `PlatformStore` 与 `platform-routes.ts`）
  - `docs/botcamp/BC10/entitlements.json`（服务端可配置套餐权益与价格假设表）
  - `docs/botcamp/BC10/unit-cost-model.csv`（§8.3 四场景账户与平台期间贡献表）
  - `tests/bc10-entitlements-and-payment-sandbox.test.ts`（自动化回归与沙盒对账测试）
- **证据范围**：`E0`（静态契约与模型公式）+ `E1`（本地自动化测试、支付沙盒生命周期及 20× 重放对账）；**不包含** `E4` 真实外部收入或实付云/税/渠道账单证据。

---

## 1. BC10 改进卡（依据指南 §4.1）

1. **问题证据**：当前仓库已具备任务账本与四态费用归属（`BC05`/`BC06`），但尚缺独立可配置的套餐权益目录、真人席位去重与加席确认护栏、80%/100% 配额预留释放与非锁死策略、支付沙盒全生命周期幂等对账，以及 §8.3 四场景单位成本贡献模型。
2. **用户结果**：个人与团队用户在免费体验、试点订阅、升降级、超额、试用到期、公共内容被大量转发或集中导出迁出时，能清楚理解“已交付能力 vs 价格假设”、永远不会因超额或停订被锁死停止/撤权/查询/导出权，且不会被未授权静默扣费或强行升级。
3. **最小改动**：新增独立模块 `services/api/src/bc-billing-sandbox.ts`、可配置目录 `docs/botcamp/BC10/entitlements.json`、四场景贡献表 `docs/botcamp/BC10/unit-cost-model.csv`、契约与沙盒验证文档及全量单元测试；不修改其他并行 Worker 拥有的文件，不触发任何真实扣费。
4. **验收证据**：`npx tsc -p services/api/tsconfig.json --noEmit`、`npx eslint`、`pnpm vitest run tests/bc10-entitlements-and-payment-sandbox.test.ts` 与 `pnpm verify:clean-room` 全通过（详见 `docs/botcamp/BC10/payment-sandbox-evidence.md`）。
5. **风险与恢复**：全部表带有 SQLite `CHECK (is_sandbox = 1)` 与 `CHECK (revenue_recognition_class = 'sandbox_test_non_revenue')` 数据库级硬约束，绝不混入 `E4` 真实经营看板；若需停用或回退，仅移除 `bc-billing-sandbox.ts` 与 `docs/botcamp/BC10/` 目录即可，不影响既有核心表与数据。
6. **范围限制**：缺少真实支付商户配置、实测云资源/税率/支付通道费率账单及获授权的真实付费试点客户（`BC13`），本次仅交付 `E0`/`E1` 契约与沙盒验证，**不宣称定价最优、不宣称盈利已验证、不授权真实扣费**。

---

## 2. 套餐与价格假设模型（已交付能力 vs 待验证假设严格分离）

所有配额从服务端 `docs/botcamp/BC10/entitlements.json` 加载，**严禁在客户端硬编码配额数值**。

| 方案（`plan_id`） | 试点报价（CNY） | 年付按月分摊 | 价格/政策状态标签 | 第三方模型费用 | 核心已交付能力（有仓库 `E1` 证据） | 可配置试点配额假设（`pilot_configurable_hypothesis`） |
|---|---|---|---|---|---|---|
| **`free`** | `¥0` | `¥0` | `baseline_free` | **另计**（`model_vendor_fees_included: false`） | 聊天/频道阅读收藏检索、手动多 Agent 协作、本地 Runner 与确定性向导、**停止/撤权/状态回执/历史读取/完整 JSON 导出** | 100 云计量单位/月、1 GB 存储、5 GB 公开分发/月、1 台本地 Runner、1 云并发 |
| **`pro`** | `¥39/月` 或 `¥390/年` | **`¥32.50/月`** | **`unvalidated_hypothesis`** | **另计**（不含无限模型调用） | 含 Free 全部能力 + 多设备本地 Runner 配对 + 更充足个人云与公开分发配额 | 1000 云计量单位/月、20 GB 存储、50 GB 公开分发/月、5 台本地 Runner、3 云并发 |
| **`team`** | `¥69/真人席位/月` 或 `¥690/真人席位/年`（`min_seats: 1`，无最低席位） | **`¥57.50/人/月`** | **`unvalidated_hypothesis`** | **另计**；**团队功能不要求叠加 Pro**；个人私有空间另计 | 含 Free 全部能力 + 团队共享资源域/共享配额池 + 真人席位去重与计费管理员确认治理 + 免费只读/受限评论访客 + 离职全入口即时撤权 | 每席位池化：1500 云计量单位/月、30 GB 存储、100 GB 公开分发/月（按真人席位线性池化） |
| **`self_hosted`** | 核心软件 `¥0`（托管运维/企业支持按实际交付范围另行报价） | `¥0` | `core_free_hypothesis` / **`unvalidated_sustainability_hypothesis`** | **另计**；**永不受 SaaS 订阅锁定** | 私有实例完整聊天/协作/本地 Runner/权限隔离检索/停止/撤权/回执/全量导出 | `enforces_saas_subscription_lockout: false`；配额由实例运营者自控（`null`） |

### 2.1 零画饼规则（Zero Vaporware Rule）

`assertNoVaporwarePaidEntitlements()` 在加载权益目录时对照 `docs/botcamp/BC04/capabilities.json` 执行强制门禁；以下未真实验证项**严禁**进入 `pro` / `team` 收费权益，违规即拒绝启动并返回 **`422 VAPORWARE_ENTITLEMENT_FORBIDDEN`**：

- `BC04` 中处于 `pending_qualification` / `unverified` 的原生办公 Agent：`workbuddy-office`、`qianwen-office`、`doubao-work`、`qianwen-office-desktop`；
- 任何“无限”资源承诺：`unlimited_model_calls`、`unlimited_storage`、`unlimited_agent_concurrency`；
- 尚未交付或无法兑现的声明：`cloud_unattended_third_party_cli`、`end_to_end_encryption`、`strict_zero_overage_third_party_vendor_spend`。

---

## 3. 团队真人席位计量与访客权限护栏

### 3.1 `computeBillableTeamSeats` 席位计算规则

1. **计费对象**：仅统计同一 `team_id` 内 `status === "active"`、且 `actor_kind === "human"`、且 `role IN ('owner', 'admin', 'member')` 的正式执行/编辑/管理成员。
2. **零席位对象**：
   - `actor_kind === "bot"` 与 `actor_kind === "service"` 恒计 **`0` 席位**（但仍受所在团队的云配额与资源预算限制）；
   - `role === "read_only_guest"` 与 `role === "limited_comment_guest"` 恒计 **`0` 席位**；
   - `status IN ('removed', 'suspended')` 离职或停用成员恒计 **`0` 席位**。
3. **同团队跨频道去重**：以 `human_identity_id ?? actor_id` 为去重键；同一真人即使同时加入同一团队下的多个频道/群组并拥有多个角色（如 `owner` + `admin` + `member`），恒计为 **恰好 `1` 个计费席位**。
4. **加席显式确认门禁**：在 SaaS `team` 套餐上，凡新增成员导致去重后计费席位增加（`seat_delta > 0`），或通过 `seat.changed` 回调调增席位，**必须**携带 `billing_admin_confirmed: true`（由有权承担费用的负责人显式确认），否则强制拒绝并返回 **`403 BILLING_CONFIRMATION_REQUIRED`**。新增 Bot、服务账号、访客或将既有真人加入新频道（`seat_delta === 0`）不触发额外加席收费。
5. **访客防越权升级**：`read_only_guest` 仅允许阅读与状态查看；`limited_comment_guest` 仅允许阅读与受限评论；二者调用任务执行、本地 Runner、团队编辑、账单管理或角色自提均返回 **`403 GUEST_ROLE_ESCALATION_FORBIDDEN`**。
6. **团队与个人空间边界**：团队范围已购治理与共享配额不要求成员额外叠加个人 `Pro`（`requires_pro_stacking: false`）；个人私有空间权益与费用独立核算，遵守 `BC05` 资源域隔离。

---

## 4. 四态费用归属、配额预留与永不锁死底线

### 4.1 四态 `billing_mode`（与 `BC05` 对齐）

| `billing_mode` | `vendor_cost_visibility` | `estimated_platform_fee_cny` | `estimated_total_cost_cny` | `total_cost_known` | 对 SaaS 云配额的影响 |
|---|---|---|---|---|---|
| `not_applicable` | `not_applicable` | `0` | `0` | `true` | 不扣减 SaaS 计量额度 |
| `no_platform_charge` | `no_vendor_charge` | `0` | `0` | `true` | 不扣减 SaaS 计量额度 |
| `external_unobserved` | `external_unobserved` | `0` | **`null`（绝不填 `0`）** | **`false`** | 不扣减 SaaS 计量额度；不宣称能硬限制第三方厂商消费 |
| `platform_metered` | `platform_metered` | 非负估算值 | 等于平台估算值 | `true` | 受 `80%` 预警与 `100%` 暂停保护 |

### 4.2 配额预留-结算-释放-修正状态机（`bc_quota_reservations`）

- **`reserveQuota`**：按 `idempotency_key` + `intent_fingerprint` 去重（同键同参幂等返回，同键异参返回 **`409 IDEMPOTENCY_CONFLICT`**）。
  - 达到 **`>= 80%`** 使用率时：持久化写入 `bc_billing_quota_events(event_kind='quota_warning_80pct')` 并在响应返回 `warnings: ["quota_warning_80pct"]`。
  - 达到 **`>= 100%`** 使用率（或订阅处于 `expired` / `canceled_retention` / `past_due_grace`）时：提交写入 `quota_paused_100pct` / `public_distribution_capped` 审计事件并抛出 **`402 QUOTA_PAUSED_NO_AUTO_OVERAGE`**（`auto_overage_charge_attempted: false`、`auto_upgrade_attempted: false`、`readers_charged: false`）。
- **`settleQuota`**：原子扣减 `reserved_*` 并累加实际 `used_*`；若实际用量小于预留量，多余预留额度当场释放。
- **`releaseQuotaOnFailure`**：任务失败（`task_failed` / `timeout` / `upstream_error`）或取消（`task_canceled`）时，立即全额释放 `reserved_*`（`used_*` 保持不变），杜绝容量泄漏，且支持幂等重复调用。
- **`correctQuotaSettlement`**：支持事后账单纠偏（`status = 'corrected'`），按差额修正 `used_*`。

### 4.3 公共内容分发成本归属与零读者收费规则

- 公开分享必须经发布者明确授权（`explicit_publish_consent: true`），未授权时返回 **`403 PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED`**；私聊消息与任务成果绝不自动公开。
- 公共附件存储与 CDN 分发成本归属发布者或其所在团队预算，**绝不向未授权读者收费**（`readers_charged: false`）。
- 成本归属**不等于**自动超额扣款授权：触达分发预算上限后仅置 `public_distribution_paused = 1` 并暂停新增超额分发（返回 `402 QUOTA_PAUSED_NO_AUTO_OVERAGE`），不静默升级套餐，不自动追加扣费。

### 4.4 永不锁死安全与数据迁出底线（`assertActionAllowedUnderPlan`）

无论账户处于 `100%` 配额耗尽、`past_due_grace`（支付失败宽限）、`trial.expired`（试用到期）、`downgraded`（降级）还是 `canceled_retention`（取消/全额退款后的 **90 天保留窗**），以下 5 类操作 **100% 永久放行且不删除用户数据（`data_deleted: false`）**：

1. `stop_task`（停止/取消任务）
2. `revoke_grant`（撤销授权/移出成员）
3. `status_receipt`（查询任务状态回执）
4. `read_existing_history`（读取既有历史与成果版本）
5. `export_account_data`（完整 JSON 数据迁出导出）

### 4.5 自托管永不停用契约（`deploymentMode === "private"`）

当实例以 `deploymentMode === "private"`（或 `plan_id === "self_hosted"`）运行时，即使数据库中不存在任何 `bc_sandbox_subscriptions` 记录，核心聊天、内容、手动多 Agent 协作、本地 Runner 执行、权限隔离搜索及上述 5 项控制与迁出动作**永不因缺少官方 SaaS 订阅而停用或降级**（`saas_lockout_bypassed: true`）。

---

## 5. 支付沙盒与回调重放对账契约

### 5.1 严格沙盒隔离（非 `E4` 真实收入）

- 表 `bc_sandbox_subscriptions`、`bc_sandbox_invoices`、`bc_sandbox_webhook_events` 均在 SQLite Schema 层强制声明：
  - `is_sandbox INTEGER NOT NULL DEFAULT 1 CHECK (is_sandbox = 1)`
  - `revenue_recognition_class TEXT NOT NULL DEFAULT 'sandbox_test_non_revenue' CHECK (revenue_recognition_class = 'sandbox_test_non_revenue')`
- 应用层同样阻断任何 `is_sandbox: false` 或非 `sandbox_test_non_revenue` 的请求并返回 **`403 REAL_PAYMENT_NOT_AUTHORIZED`**。
- 支持配置 `webhookSecret` 开启 HMAC-SHA256 + 5 分钟时间窗验签（`timingSafeEqual`），验签失败返回 **`401 WEBHOOK_SIGNATURE_INVALID`**。

### 5.2 回调全生命周期与幂等/乱序规则（`processSandboxWebhook`）

| `event_type` | 状态变更与账务口径 | 关键护栏 |
|---|---|---|
| `checkout.succeeded` | 激活订阅；生成 `charge` 账单，**`cash_collected_cny`（实收现金）与 `monthly_recognized_revenue_cny`（年付除以 12 分摊）严格分列** | 同 `webhook_event_id` 同摘要重放 N 次仅落盘 1 张账单（`duplicate_ignored`）；同 ID 异载荷返 **`409 WEBHOOK_IDEMPOTENCY_CONFLICT`** |
| `payment.failed` | 进入 `past_due_grace`（默认 7 天宽限期），记录 `failed` 账单（实收 ¥0） | 绝不静默扣费，不删数据，5 项安全与迁出操作持续可用 |
| `payment.delayed_settled` | 延迟到账核销：若前态为 `past_due_grace` 则恢复 `active`；若迟到事件晚于更新的 `subscription.canceled`，仅补记 `delayed_settled` 财务账单并标 `out_of_order_reconciled`，**不回退新状态** | 防止乱序回调复活已取消订阅 |
| `subscription.upgraded` | 升级套餐并实时提升配额上限、解除 `public_distribution_paused`，按差额生成 `upgrade_proration` 账单 | 年付/月付分摊口径一致 |
| `subscription.downgraded` | 降级套餐并设置 90 天保留窗 | 不删既有数据；超新上限时仅暂停新增计量，5 项安全/迁出权保留 |
| `seat.changed` | 调整团队席位与池化配额，增席生成 `seat_addition` 账单 | 增席无 `billing_admin_confirmed: true` 返 **`403 BILLING_CONFIRMATION_REQUIRED`** |
| `trial.expired` | 试用结束转 `expired` 并设 90 天保留窗 | **零自动扣费**（`invoice: null`），5 项安全/迁出权保留 |
| `subscription.canceled` | 进入 `canceled_retention` 并设 90 天保留窗 | 保留期内可读可导出，绝不立即删库 |
| `refund.succeeded` | 支持部分退款与全额退款：更新原账单 `refunded_cny`/`status` 并生成负向 `refund` 冲销账单（年付按 `-refund/12` 冲销月度确认收入）；全额退款自动转 `canceled_retention` | 退款与原单、期间贡献完全可对账 |

---

## 6. 单位成本贡献模型与扩量停机门禁（§8.3）

### 6.1 核心核算公式（`computePeriodContribution`）

- **账户期间贡献**：
  `账户期间贡献 = 同期间账户净收入(按月分摊且扣退款折扣) − 可归属变动成本(平台代付模型/计算/存储/分发/支付通道/人工与创始人支持工时/重试失败/备份监控/导出流量)`
- **平台期间贡献**：
  `平台期间贡献 = 同期间平台净收入 − (所有付费账户变动成本 + 所有免费账户变动成本) − 未分配共享变动成本`
- **五大核算红线**：
  1. **现金流与分摊收入分离**：年付 `¥390` / `¥2070` 现金流单列 `cash_inflow_cny`，当月确认净收入严格按 `amortized_net_revenue_cny`（`¥32.50` / `¥172.50`）入账；
  2. **免费补贴单列不重复扣除**：`free_tier_subsidy_cny` 作为免费账户变动成本的显式明细项呈现，已包含在 `all_accounts_variable_cost` 中，`free_subsidy_double_deducted: false`；
  3. **用户直付 BYOK 严格排除**：用户直付外部模型厂商的费用归入 `external_user_direct_byok_spend`（含 `external_unobserved` 计数），绝不计入 BotCamp 收入或平台采购成本；
  4. **未知真实费率严禁填零与宣称盈利**：真实税率、支付通道费率及云单价未核实前，实际值字段保持 `null`（CSV 填 `unknown`），仅另列参数化敏感性估算值（`sensitivity_cny`），且 `profitability_verified` 恒为 `false`；
  5. **贡献 ≠ 净利润；无数据不编造 LTV/CAC**：研发、固定运维与获客固定成本另列（`is_net_profit: false`）；无成熟续费数据 `ltv_computable: false`，无归属获客数据 `cac_computable: false`；创始人支持工时显式计入 `support_and_founder_labor_hours`。

### 6.2 扩量停机门禁（`evaluatePilotScaleUpGate`）

- 凡存在以下任一情形，强制返回 `decision: "hold_controlled_pilot"` 且 `auto_scale_authorized: false`：
  - 证据仍为沙盒 / 非 `E4`；
  - 存在任何 `unknown` 实际成本项；
  - 账单对账失败或关键安全控制异常；
  - 免费补贴超预算上限；
  - 重度场景出现负贡献（如 `unit-cost-model.csv` 场景 2 `maxed_plan_quota` 中 `acct_pro_annual_maxed` 敏感性贡献为 `-¥5.00`，提示扩量前必须先调优配额/效率/定价，**绝不通过关闭安全控制来止损**）。

---

## 7. Wave 4 集成挂载指南（供集成阶段参考）

`services/api/src/bc-billing-sandbox.ts` 已设计为零侵入独立模块，Wave 4 只需在 `PlatformStore` 与 `platform-routes.ts` 接入：

1. 在 `PlatformStore` 构造时挂载：
   ```ts
   this.billingSandbox = new BillingAndEntitlementsSandbox({
     db: this.db,
     runInTransaction: (fn) => this.runInTransaction(fn),
     deploymentMode: options.deploymentMode ?? "saas",
   });
   ```
2. 建议路由映射（均归入 `/v1/platform/billing/*`）：
   - `GET /v1/platform/billing/entitlements` -> `getEntitlementsCatalog()`
   - `POST /v1/platform/billing/sandbox/subscriptions` -> `createSandboxSubscription()`
   - `GET /v1/platform/billing/sandbox/subscriptions/:billingAccountId` -> `getSubscription()`
   - `GET /v1/platform/billing/teams/:teamId/seats` -> `computeTeamSeats()`
   - `POST /v1/platform/billing/teams/:teamId/members` -> `addTeamMemberWithSeatGuard()`
   - `POST /v1/platform/billing/quota/check` -> `assertActionAllowedUnderPlan()`
   - `POST /v1/platform/billing/quota/reserve` / `settle` / `release` / `correct`
   - `POST /v1/platform/billing/sandbox/webhooks` -> `processSandboxWebhook()`
   - `GET /v1/platform/billing/sandbox/reconcile` -> `reconcileSandboxLedger()`
   - `POST /v1/platform/billing/contribution/compute` -> `computeAccountContributionFromSandboxLedger()`
3. 错误映射：捕获 `BcBillingSandboxError`，按 `err.httpStatus` 与 `err.toEnvelope(correlationId)` 直接输出标准 JSON 错误信封。
