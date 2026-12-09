# BC05：数据对象关系与付款归属契约（Resource & Billing Contract）

- **任务 ID**：`BC05`（权限、数据域与付款归属）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **证据范围**：`E0`（表结构与状态契约） + `E1`（自动化验证通过，详见 `docs/botcamp/BC05/isolation-evidence.md`）
- **依据来源**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§6.2、§8.2；`BotCamp_Improvement_Backlog_2026-12-06.json`（`billing_state_rule`、`BC05`）
- **核心实现**：`services/api/src/bc-task-ledger.ts`、`services/api/src/platform-store.ts`

---

## 1. 六类不可变核心对象模型

为避免“一条聊天消息 = 一次任务 = 一次进程运行”的状态混叠，服务端在 SQLite WAL 中显式分离六类持久化对象：

| 概念对象 | 持久化表名 | 主键与不可变关系 | 核心职责 |
|---|---|---|---|
| **Message** | `im_messages` | `message_id`（关联 `thread_id`, `seq`, `client_message_id`） | 会话聊天内容与引用，不直接等于一次任务或计费事件。 |
| **Task** | `bc_ledger_tasks`（与 `workspace_tasks` 1:1 关联） | `task_id`（`workspace_task_id` UNIQUE） | 用户目标、资源域（`resource_domain` + `domain_space_id`）、执行者、设备、费用归属模式、当前版本与状态机权威视图。 |
| **Attempt** | `bc_task_attempts` | `attempt_id`（`UNIQUE(task_id, attempt_number)`，`parent_attempt_id`） | 单次实际执行尝试，固化不可变资源域/执行者/设备/费用快照，并携带单调递增 `lease_epoch` 与 `runner_session_epoch`。 |
| **ArtifactVersion** | `bc_artifact_versions` | `artifact_version_id`（`UNIQUE(task_id, version_number)`） | 固定版本的交付产物清单、`content_sha256`、`target_scope_hash`、`permission_profile` 与 `source_project_dir`。 |
| **ApprovalGrant** | `bc_approval_bindings` | `approval_id`（外键 `task_id`） | 强绑定 `(task_id, artifact_version_id, revision, target_scope_hash, permission_profile, source_project_dir)` 的人类批准记录。 |
| **UsageLedgerRecord** | `bc_idempotent_usage_records` | `usage_id`（`UNIQUE(actor_id, idempotency_key)`） | 带幂等键与 `intent_fingerprint` 的去重用量事实流水，并与 `bc_billing_accounts` 核对。 |

---

## 2. 四态费用归属契约（`billing_mode`）

每个 `Task`、`Attempt` 与 `UsageLedgerRecord` 必须显式落盘 `billing_mode` 与 `vendor_cost_visibility`：

| `billing_mode` | 适用场景 | `billing_account_id` 要求 | `estimated_platform_fee_cny` | `estimated_total_cost_cny` | `vendor_cost_visibility` | `total_cost_known` | 强制行为约束 |
|---|---|---|---|---|---|---|---|
| **`not_applicable`** | 内置确定性规则、格式校验、无需模型的动作 | `null`（不要求） | `0` | `0` | `"not_applicable"` | `true` | 不得因缺少模型账户或付费账户而阻塞。 |
| **`no_platform_charge`** | 纯本地确定性操作或免费基础平台能力 | `null`（不要求） | `0` | `0` | `"no_vendor_charge"` | `true` | 明确区分“平台不收费”与“缺失计费字段”。 |
| **`external_unobserved`** | 本地 OAR CLI（`antigravity` / `claude` / `codex`）或用户自有 BYOK Key（用户直接向厂商付费） | `null`（由 `external_vendor_account_ref` 标注外部账户引用） | `0` | **`null`（严禁填 `0`！）** | `"external_unobserved"` | **`false`** | **绝不渲染或回报为零总成本**；中文披露显式说明平台费用 ¥0、第三方厂商费用由用户自有账户结算且平台不可观测，**不宣称平台能硬限制厂商全部消费**。 |
| **`platform_metered`** | 平台托管计量模型或云端计算/存储资源 | **必填且必须已授权** | 非负预估平台费用 | 等于平台计量费用 | `"platform_metered"` | `true` | 缺少 `billing_account_id`、账户不存在、个人域跨扣团队账户或发起人无 `can_charge = 1` 授权时，**一律拒绝并返回 `403 BILLING_ATTRIBUTION_REQUIRED`**；**绝不因为用户在群里就静默扣团队账户**。 |

---

## 3. 参数版本化批准契约（`bc_approval_bindings`）

1. **签发锚点**：调用 `POST /v1/platform/ledger/tasks/:taskId/approvals` 时，系统将批准与当前任务快照的六元组锁定：
   - `task_id`
   - `artifact_version_id`
   - `revision`
   - `target_scope_hash = SHA256(canonicalJson({ source_project_dir, permission_profile, artifact_content_sha256, target_paths }))`
   - `permission_profile`
   - `source_project_dir`
2. **自动失效触发点**：
   - 调用 `POST /v1/platform/ledger/tasks/:taskId/artifacts`（产出新版本产物）；
   - 调用 `POST /v1/platform/ledger/tasks/:taskId/revise` 或 `POST /v1/platform/workspace/tasks/:taskId/revise`（修订版本号、`source_project_dir` 或 `permission_profile`）；
   - 调用 `PATCH /v1/platform/im/threads/:threadId` 修改群绑定的 `source_project_dir`。
   上述任一变更发生时，同一 SQLite 事务内自动将所有 `status = 'active'` 的旧批准更新为 `status = 'invalidated'` 并记录 `invalidation_reason` 与 `invalidated_at`。
3. **执行强拦截**：调用 `POST /v1/platform/ledger/tasks/:taskId/execute-approved`（或在 `POST /v1/platform/workspace/tasks/:taskId/approve` 携带 `approval_id` / `expected_revision` / `expected_diff_sha256` / `expected_source_project_dir` / `expected_permission_profile`）时，如任一绑定项失配或批准已失效/已消费，强制拒绝并返回 **`409 APPROVAL_STALE_VERSION`**。

---

## 4. `quota_exhausted` 控制面安全底线

当 `bc_billing_accounts.status === 'quota_exhausted'` 或 `used_units >= quota_limit_units` 时：

- **阻断**：新的 `platform_metered` 任务创建/派发返回 **`402 QUOTA_EXHAUSTED`**（附带 `always_allowed_operations` 列表）。
- **永久保留且绕过配额检查（HTTP `200`）**：
  1. 取消 / 停止任务（`POST /v1/platform/ledger/tasks/:id/stop`、`POST /v1/platform/workspace/tasks/:id/stop`）
  2. 撤销授权 / 移出成员（`POST /v1/platform/ledger/grants/:id/revoke`、`DELETE /v1/platform/im/threads/:id/members/:target`）
  3. 任务状态回执查询（`GET /v1/platform/ledger/tasks/:id`）
  4. 个人数据迁出导出（`GET /v1/platform/ledger/export`）
- **不变性**：重试、返工与 `verification_required` 人工核对后的重试（`confirm_not_executed_retry`）严格继承原任务的 `resource_domain`、`domain_space_id`、`executor_actor_id`、`target_device_id` 与 `billing_mode` / `billing_account_id` 快照，**运行或重试途中严禁静默切换至他人或团队账户**。
