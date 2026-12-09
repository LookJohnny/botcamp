# BC10：支付沙盒、配额护栏与单位贡献模型验证证据（Payment Sandbox Evidence）

- **任务 ID**：`BC10`（套餐权益、用量与支付沙盒）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **运行环境**：macOS（Darwin），Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，SQLite 内存库（`node:sqlite` `DatabaseSync`）
- **当前证据等级**：**`E0`（静态契约、可配置权益目录、四场景贡献公式） + `E1`（本地自动化测试、支付沙盒全生命周期、20× 回调重放幂等与 CSV 数值核对）**
- **严正声明**：本证据文件全部支付与收入记录均属于 **`is_sandbox = true`、`revenue_recognition_class = "sandbox_test_non_revenue"`** 的本地沙盒模拟数据，**严禁作为 `E4` 真实外部营收或已验证盈利结论使用**；本次未接入真实外部支付商户，未产生任何真实扣费。

---

## 1. 实际执行的可复现验证命令与输出

```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p services/api/tsconfig.json --noEmit

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx eslint services/api/src/bc-billing-sandbox.ts tests/bc10-entitlements-and-payment-sandbox.test.ts

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc10-entitlements-and-payment-sandbox.test.ts

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm verify:clean-room
```

### 实测结果摘要

- **`tsc -p services/api/tsconfig.json --noEmit`**：退出码 `0`（0 错误）。
- **`eslint services/api/src/bc-billing-sandbox.ts tests/bc10-entitlements-and-payment-sandbox.test.ts`**：退出码 `0`（0 错误、0 警告）。
- **`pnpm vitest run tests/bc10-entitlements-and-payment-sandbox.test.ts`**：**`7 / 7` 通过**（总耗时 `185ms`，测试执行 `41ms`）。
- **`pnpm verify:clean-room`**：`PASSED`（148 个工程文件扫描、237 个生产依赖核验、**0 违规**）。

---

## 2. 逐项验收证据对照表（`E0` / `E1`）

| 验收项（源自指南 §8.1–8.3 与 `BC10` 清单） | 对应测试与代码路径 | 实测观测结果 | 证据标签 |
|---|---|---|---|
| **可配置权益表、价格假设分离与零画饼门禁** | Test #1；`docs/botcamp/BC10/entitlements.json`、`assertNoVaporwarePaidEntitlements` | 实盘加载 `BC04/capabilities.json` 与 `BC10/entitlements.json` 通过；Pro（`¥39/月`、`¥390/年`，分摊 `¥32.50/月`）与 Team（`¥69/人/月`、`¥690/人/年`，分摊 `¥57.50/人/月`，`min_seats=1`）均显式标 `unvalidated_hypothesis` 且 `model_vendor_fees_included=false`；自托管标 `unvalidated_sustainability_hypothesis`；负向注入 `qianwen-office`、`unlimited_model_calls` 或移除 `export_account_data` 均被拒绝并返 **`422 VAPORWARE_ENTITLEMENT_FORBIDDEN`**。 | `E0` + `E1` 通过 |
| **团队真人席位去重、Bot/访客零席位、防越权与加席确认** | Test #2、#7；`computeBillableTeamSeats`、`addTeamMemberWithSeatGuard`、`removeTeamMember` | Alice 跨 3 个频道/3 个角色（`owner`/`admin`/`member`）+ Bob 跨 2 个频道精确去重为 **2 席位**（抑制 3 条重复记录）；2 个 Bot + 1 个 Service = **0 席位**；2 名访客（`read_only_guest` / `limited_comment_guest`）= **0 席位**；离职成员 = **0 席位**；未传 `billing_admin_confirmed: true` 增席返 **`403 BILLING_CONFIRMATION_REQUIRED`**，确认后自动扩展团队池化配额；访客尝试执行/编辑/自提权限返 **`403 GUEST_ROLE_ESCALATION_FORBIDDEN`**。 | `E1` 通过 |
| **自托管（`private`）无 SaaS 订阅永不停用** | Test #3；`assertActionAllowedUnderPlan`、`reserveQuota` | 在 `deploymentMode: "private"` 且 `bc_sandbox_subscriptions` 为空时，聊天/内容、本地 Runner、搜索、多 Agent 协作、停止、撤权、回执、历史与导出全部返回 `allowed: true, saas_lockout_bypassed: true`；大额配额预留不触发 `402` 锁定。 | `E1` 通过 |
| **80% 预警、100% 暂停无自动超额、失败/取消释放预留、公开分发预算上限与 5 项安全迁出永不锁死** | Test #4、#7；`reserveQuota`、`settleQuota`、`releaseQuotaOnFailure`、`correctQuotaSettlement` | 预留 50 单位后任务失败/取消即时释放至 `reserved_units = 0`（零泄漏）；同幂等键重放不重复预留，异参返 `409 IDEMPOTENCY_CONFLICT`；85% 用量触发 `quota_warning_80pct` 并写入审计表；100% 用量与超 5 GB 公开 CDN 分发均返 **`402 QUOTA_PAUSED_NO_AUTO_OVERAGE`**（`auto_overage_charge_attempted: false`、`readers_charged: false`、`public_distribution_paused: true`），且未显式授权公开发布返 `403 PUBLIC_PUBLISH_EXPLICIT_CONSENT_REQUIRED`；超额/降级/试用到期/取消后 5 项操作（`stop_task`、`revoke_grant`、`status_receipt`、`read_existing_history`、`export_account_data`）全部返回 `allowed: true, data_deleted: false`。 | `E1` 通过 |
| **支付沙盒全生命周期、HMAC 验签、20× 重放幂等与乱序对账** | Test #5、#7；`processSandboxWebhook`、`reconcileSandboxLedger` | 非沙盒请求与原始 SQL `is_sandbox = 0` / 非 `sandbox_test_non_revenue` 写入均被应用层（`403 REAL_PAYMENT_NOT_AUTHORIZED`）和 SQLite `CHECK` 约束双重阻断；错误 HMAC 返 `401 WEBHOOK_SIGNATURE_INVALID`；年付 Pro `¥390` 记 `cash_collected_cny = 390`、`monthly_recognized_revenue_cny = 32.5`、`tax_cny = null`、`payment_channel_fee_cny = null`；同一 `checkout.succeeded` **重放 20 次仅产生 1 张账单**（`replay_count = 20`），异载荷重放返 `409 WEBHOOK_IDEMPOTENCY_CONFLICT`；`payment.failed` 转 `past_due_grace`；`payment.delayed_settled` 既能从宽限期恢复 `active`，又能在晚于 `subscription.canceled` 到达时仅补记财务账单而不复活已取消订阅（`out_of_order_reconciled`）；`subscription.upgraded`/`downgraded`、`seat.changed`、`trial.expired`（零自动扣费）与部分/全额 `refund.succeeded` 全程对账无差异（`reconciliation_ok: true`）。 | `E1` 通过 |
| **§8.3 单位成本贡献引擎与 `unit-cost-model.csv` 四场景逐行精算核验** | Test #6；`computePeriodContribution`、`buildMandatoryFourScenarioContributionModels`、`evaluatePilotScaleUpGate` | 严格验证账户贡献与平台贡献公式、`free_tier_subsidy_cny` 单列且不重复扣除（`free_subsidy_double_deducted: false`）、用户直付 BYOK 费用（`¥45`/`¥180`/`¥900` 及 `external_unobserved`）严格排除出 BotCamp 收支、真实税率/通道费率/云单价保持 `null`/`unknown` 且 `profitability_verified = false`、`ltv_computable = false`、`cac_computable = false`；自动解析 `docs/botcamp/BC10/unit-cost-model.csv` 全部 21 行（17 条账户行 + 4 条平台汇总行），与 TS 引擎数值精确到分一致。 | `E0` + `E1` 通过 |

---

## 3. §8.3 四场景敏感性试算摘要（源自 `docs/botcamp/BC10/unit-cost-model.csv`）

> 下列敏感性数值均基于参数化成本假设（**`actual = unknown`，`profitability_verified = false`，`revenue_recognition_class = sandbox_test_non_revenue`**），且不包含固定研发、固定运维与获客成本（**非净利润**）。

| 场景 ID / 中文名 | 平台现金流入（CNY） | 平台分摊净收入（CNY） | 付费账户敏感性变动成本 | 免费补贴明细（不重复扣） | 未分配共享变动成本 | 平台期间贡献（实际） | 平台期间贡献（敏感性） | 关键治理信号 |
|---|---:|---:|---:|---:|---:|---|---:|---|
| `normal_usage`（正常使用） | `2706.00` | `451.00` | `98.57` | `29.00` | `18.00` | **`unknown`** | `+305.43` | 年付现金 `¥2706` 远高于月度分摊收入 `¥451`，不得将年付现金当当月利润。 |
| `maxed_plan_quota`（用满套餐配额） | `2706.00` | `451.00` | `385.11` | `70.00` | `32.00` | **`unknown`** | **`-36.11`** | **`acct_pro_annual_maxed` 敏感性贡献 `-¥5.00`**；触发 `evaluatePilotScaleUpGate = hold_controlled_pilot`，扩量前必须先校准配额/效率/定价，严禁关闭安全控制止损。 |
| `viral_public_content_forwarding`（公共内容被大量转发） | `246.00` | `246.00` | `99.67` | `8.90` | `26.00` | **`unknown`** | `+111.43` | 发布者分发预算上限（5/50/300 GB）在触顶时自动限流暂停，封顶病毒传播亏损，**零读者收费、零自动超额扣费**。 |
| `bulk_migration_or_export`（集中迁移或数据导出） | `207.00` | `207.00` | `154.57` | `24.50` | `24.00` | **`unknown`** | `+3.93` | 退款取消与团队迁移导出全量放行（不锁死迁出权），出口流量与创始人支持工时（`1.15h`）显著压缩当期贡献，需计入真实运营预算。 |

---

## 4. 未验证事项、外部阻塞与停止边界

1. **真实支付商户与外部收单沙盒（`E2` / `E4` 未验证，外部阻塞）**：本机无第三方支付渠道（如微信支付 / 支付宝 / Stripe）测试商户凭据与回调公网入口；当前仅完成进程内确定性支付沙盒与 HMAC 验签闭环（`E1`）。**在未取得真实支付授权（`BC13`）前，严禁开启生产扣款**。
2. **真实云资源单价、税率与支付通道费率（`E4` 未知项）**：`tax_actual_cny`、`payment_channel_fee_actual_cny`、对象存储/CDN/计算/导出出口真实供应商账单单价当前均为 `unknown`（JSON `null`），因此**不能宣称任何套餐已验证盈利**，也不能计算可信 LTV 或 CAC。
3. **价格假设与自托管商业可持续性未获真实市场验证（`E3` / `E4` 待 `BC13` 验证）**：Pro `¥39/¥390`、Team `¥69/¥690` 及自托管免费核心政策的真实转化率、退款率与续费率尚无外部用户样本。
4. **Wave 4 路由挂载与 PostgreSQL 迁移（待集成阶段完成）**：按并行文件归属规则，本次保持 `services/api/src/bc-billing-sandbox.ts` 为零侵入独立模块，尚未挂载至 `platform-store.ts` / `platform-routes.ts`，也尚未补写 PostgreSQL `FORCE ROW LEVEL SECURITY` 迁移脚本（待 Wave 4 集成及 `BC11` 集中演练）。
