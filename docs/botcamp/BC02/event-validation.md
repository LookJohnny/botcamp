# BC02：遥测事件验证报告与实测样本（Event Validation Evidence）

- **验证日期**：`2026-12-06`（Asia/Shanghai）
- **任务 ID**：`BC02`（指标契约与事件验证）
- **证据范围标签**：**`E1`（隔离内存 SQLite + 自动化契约测试实测）**
- **运行环境**：macOS（Darwin）、Node.js `v24.23.0`（内置 `node:sqlite` `DatabaseSync`）、Vitest `5.1.2`、TypeScript `5.9.3`、ESLint `10.16.0`
- **实现模块**：`services/api/src/bc-telemetry.ts`（`BotCampTelemetryLedger` / `TelemetryService`）
- **测试文件**：`tests/bc02-telemetry-contract.test.ts`
- **契约与 Schema**：`docs/botcamp/BC02/metrics-contract.md`、`docs/botcamp/BC02/event-schema.json`

---

## 1. 可复现验证步骤（Reproducible Commands）

在仓库根目录 `/Users/johnnyliu/Desktop/botcamp` 下执行以下命令即可完整复现 `BC02` 全部本地 `E1` 验证（所有测试均使用隔离内存 SQLite `:memory:`，不修改 `.botcamp-data/platform.sqlite` 也不发起外部网络请求）：

```bash
export PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin

# 1. 运行 BC02 全部 8 项契约与指标自动化测试
pnpm vitest run tests/bc02-telemetry-contract.test.ts

# 2. 对 BC02 新增源码与测试执行严格静态检查
npx eslint services/api/src/bc-telemetry.ts tests/bc02-telemetry-contract.test.ts

# 3. 执行 API 包类型检查（确认 bc-telemetry.ts 零类型错误）
npx tsc -p services/api/tsconfig.json --noEmit
```

---

## 2. 验收项逐条验证结果（`E1`）

| 验收维度（对应 `BC02` 验收条件） | 覆盖测试用例（`tests/bc02-telemetry-contract.test.ts`） | 实测结果 | 证据标签 |
|---|---|---|---|
| **1. 完整动作链重建与幂等挂载** | `attaches idempotently to SQLite, exports TelemetryService alias, and reconstructs a full user action -> event chain` | 双次挂载同一 `DatabaseSync` 幂等建表；完整写入 10 条关联事件（`onboarding.step` → `task.submitted` → `task.accepted` → `task_completed` → `usage.recorded` → `outcome_confirmed` → `handoff.created` → `share.created` → `share.opened` → `invite.collaboration_completed`），`reconstructActionChain` 按因果序完整重建且 `inspectEventIntegrity().healthy === true`。 | `E1` 通过 |
| **2. 模拟、内部与测试流量严格隔离** | `strictly excludes is_synthetic, is_internal, test, sandbox, and local_dev events from real KPI denominators` | 混入 `is_synthetic=true`、`is_internal=true`、`environment="test"`、`environment="local_dev"` 及 `environment="sandbox"` 支付流水后，`computeCoreMetrics` 严格排除全部 5 条非真实事件与 1 条沙盒付费流水；真实有效交付用户数保持 `1`，真实 `gross_revenue_cents` 保持 `0`。 | `E1` 通过 |
| **3. 50 次重复上报仅计 1 次** | `deduplicates 50x duplicate submissions of the same logical_dedup_key so each logical action counts exactly once` | 同一 `(subject_pseudonym_id, event_name, logical_dedup_key)` 与不同 `event_id` 交替以 `client`/`server` 重复上报 50 次：首次返回 `{ inserted: true, duplicate: false }`，其余 49 次返回 `{ inserted: false, duplicate: true }`，SQLite 仅存 1 行（`duplicate_count = 49`）。用量事件 50 次重放同理仅记账 1 次（`3900` 分）。 | `E1` 通过 |
| **4. 乱序/迟到、缺失前置与双端对账** | `detects out-of-order late events, causal timestamp inversions, missing prerequisites, and client/server count divergence` | 准确检出：① 晚到 10 分钟的乱序事件 `task.submitted`（`late_arrival_out_of_order` + `late_arrival`, `lag_ms = 600000`），且 `reconstructActionChain` 按 `occurred_at` 还原真实因果序并不误报缺前置；② 孤立 `outcome_confirmed` 缺少 `["task.submitted", "task.accepted", "task_completed"]`；③ `task_completed` 早于 `task.accepted` 的 `causal_timestamp_inversion`；④ 客户端提交但服务端未受理的 `task_dropped_on_wire` 及 `content.viewed` 双端计数差（client 2 vs server 1）。 | `E1` 通过 |
| **5. `task_completed` 与 `outcome_confirmed` 严格分离 + 禁止 Bot 自评** | `blocks bot self-evaluation from outcome_confirmed and keeps task_completed strictly separated from outcome_confirmed` | `source_actor_kind = "bot"` 或 `confirmation_method = "bot_self_eval"` 发射 `outcome_confirmed` 立即抛出 `BOT_SELF_EVAL_FORBIDDEN`；`artifact_opened_only` 与缺少 `objective_check_spec_id` 的系统上报抛出 `OUTCOME_CONFIRMATION_UNVERIFIED`；携带预声明 `objective_check_spec_id` 的客观验收通过；仅有 `task_completed` 的用户不进入 `weekly_effective_delivery_users` 并单独记录于 `task_completed_only_users_excluded`。 | `E1` 通过 |
| **6. 隐私与凭据守卫零落盘** | `blocks forbidden PII keys, raw message/file content, prompts, and secrets from ever being written into SQLite` | 11 类违规场景（`api_key`、`message_body`、`file_content`、`system_prompt`、`prompt`、`body`/`content`/`password`/`token`/`secret`/`authorization`、普通键内夹带 `bc_pgrant_*` / `bc_sess_*` / `sk-*`、原始邮箱作为 `subject_pseudonym_id`、>256 字符自由文本、用量事件夹带 `Bearer`）全部抛出 `TELEMETRY_PRIVACY_VIOLATION` 且错误文案不回显原始密钥；查询两张 SQLite 表确认 **0 行落盘**。同时确认合法数值计数 `input_tokens`/`output_tokens`/`total_tokens` 与 `task-123` 正常入库无误杀。 | `E1` 通过 |
| **7. §7.2 全部 8 项核心指标精确重算** | `computes all 8 §7.2 metrics accurately across cohorts, windows, repeat value tracks, collaboration, and unknown costs` | 验证全部 8 项指标与 `personal/team` 分群过滤：① 设置漏斗流失原因（`no_account`/`connect_failed`/`no_value`）；② 首次价值时间（`p50_ms=300000`、`p95_ms=600000`、`incomplete_or_abandoned_users=4`）；③ 周有效交付用户数；④ 内容复用（忽略 5 分钟内即时刷新，区分无 Agent 用户与复用路径）；⑤ 端到端交付率（失败/取消/超时均保留在成熟分母 `4`，未成熟批次单列 `1`，前置阻断单列 `1`）；⑥ 第 7–13 天重复价值严格分轨（Agent vs Content）且仅统计满 14 天成熟批次；⑦ 有效邀请协作（点击/注册单列、自开自评排除）；⑧ 经营与可靠性（含实收/续费/退款/变动成本/免费补贴/`external_unobserved`，并验证一旦出现 `cost_status="unknown"`，`account_contribution_cents` 强制返回 `null` 而非填 `0`）。 | `E1` 通过 |
| **8. JSON Schema Draft 2020-12 同步校验** | `keeps docs/botcamp/BC02/event-schema.json (Draft 2020-12) synchronized with bc-telemetry.ts` | 确认 `$schema` 为 `https://json-schema.org/draft/2020-12/schema`，13 项 `event_name` 枚举与 46 项禁止敏感键列表与 `bc-telemetry.ts` 完全一致。 | `E1` 通过 |

---

## 3. 实际生成的事件 JSON 样本（源自 `BotCampTelemetryLedger` 实测落库输出）

以下 JSON 样本由 `services/api/src/bc-telemetry.ts` 在 Node.js `v24.23.0` + 内存 SQLite 中实际写入并回读生成（采用测试盐值 `test-salt-bc02`，主体标识已全部经 HMAC-SHA256 匿名化为 `psid_<64 hex>`，零原文与凭据）：

### 3.1 核心任务执行与人工验收分离链（`task.submitted` → `task.accepted` → `task_completed` → `outcome_confirmed`）

```json
{
  "submitted": {
    "seq": 1,
    "event_id": "tevt_sample_001_task_submitted",
    "schema_version": "1.0",
    "event_name": "task.submitted",
    "occurred_at": "2026-11-20T10:02:00.000Z",
    "received_at": "2026-11-20T10:02:01.000Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_3ad17956a4599fa05e7dc3dbb007d04eb9a352812286fe8526bccb8a0d3519e9",
    "source_actor_kind": "human",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "object_type": "task",
    "object_id": "task_chain_1",
    "outcome": "succeeded",
    "source": "client",
    "logical_dedup_key": "submit:task_chain_1",
    "correlation_id": "corr_action_chain_001",
    "cohort_vendor": "antigravity",
    "cohort_os": "macos",
    "cohort_device": "desktop",
    "properties": {
      "attempt_no": 1
    },
    "duplicate_count": 0
  },
  "accepted": {
    "seq": 2,
    "event_id": "tevt_sample_002_task_accepted",
    "schema_version": "1.0",
    "event_name": "task.accepted",
    "occurred_at": "2026-11-20T10:02:02.000Z",
    "received_at": "2026-11-20T10:02:02.500Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_3ad17956a4599fa05e7dc3dbb007d04eb9a352812286fe8526bccb8a0d3519e9",
    "source_actor_kind": "human",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "object_type": "task",
    "object_id": "task_chain_1",
    "outcome": "succeeded",
    "source": "server",
    "logical_dedup_key": "accept:task_chain_1",
    "correlation_id": "corr_action_chain_001",
    "cohort_vendor": "antigravity",
    "cohort_os": "macos",
    "cohort_device": "desktop",
    "properties": {
      "billing_mode": "no_platform_charge"
    },
    "duplicate_count": 0
  },
  "completed": {
    "seq": 3,
    "event_id": "tevt_sample_003_task_completed",
    "schema_version": "1.0",
    "event_name": "task_completed",
    "occurred_at": "2026-11-20T10:03:00.000Z",
    "received_at": "2026-11-20T10:03:01.000Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_3ad17956a4599fa05e7dc3dbb007d04eb9a352812286fe8526bccb8a0d3519e9",
    "source_actor_kind": "system",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "object_type": "task",
    "object_id": "task_chain_1",
    "outcome": "succeeded",
    "source": "runner",
    "logical_dedup_key": "complete:task_chain_1",
    "correlation_id": "corr_action_chain_001",
    "cohort_vendor": "antigravity",
    "cohort_os": "macos",
    "cohort_device": "desktop",
    "properties": {
      "artifact_version_id": "art_v1",
      "input_tokens": 420,
      "output_tokens": 180
    },
    "duplicate_count": 0
  },
  "outcome_confirmed": {
    "seq": 5,
    "event_id": "tevt_sample_004_outcome_confirmed",
    "schema_version": "1.0",
    "event_name": "outcome_confirmed",
    "occurred_at": "2026-11-20T10:04:00.000Z",
    "received_at": "2026-11-20T10:04:00.500Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_3ad17956a4599fa05e7dc3dbb007d04eb9a352812286fe8526bccb8a0d3519e9",
    "source_actor_kind": "human",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "object_type": "task",
    "object_id": "task_chain_1",
    "outcome": "succeeded",
    "source": "server",
    "logical_dedup_key": "confirm:task_chain_1",
    "correlation_id": "corr_action_chain_001",
    "cohort_vendor": "antigravity",
    "cohort_os": "macos",
    "cohort_device": "desktop",
    "properties": {
      "confirmation_method": "human_acceptance",
      "artifact_version_id": "art_v1"
    },
    "duplicate_count": 0
  }
}
```

### 3.2 有效邀请协作与外部不可观测用量事件样本（`invite.collaboration_completed`、`bc_usage_telemetry_events`）

```json
{
  "invite_collab": {
    "seq": 6,
    "event_id": "tevt_sample_005_invite_collab",
    "schema_version": "1.0",
    "event_name": "invite.collaboration_completed",
    "occurred_at": "2026-11-20T10:09:00.000Z",
    "received_at": "2026-11-20T10:09:00.200Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_5a89ba7c26a9d97670ba029588101fe543d58d4074803404aff7b26dcf1e01c9",
    "source_actor_kind": "human",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "object_type": "share",
    "object_id": "share_1",
    "outcome": "succeeded",
    "source": "server",
    "logical_dedup_key": "collab:share_1:bob",
    "correlation_id": "corr_action_chain_001",
    "cohort_vendor": null,
    "cohort_os": null,
    "cohort_device": null,
    "properties": {
      "collaboration_action": "comment_after_view"
    },
    "duplicate_count": 0
  },
  "usage_event": {
    "seq": 1,
    "usage_event_id": "uevt_sample_001_external_tokens",
    "linked_event_id": "tevt_30e20cab-ba53-43eb-8943-4a32cfdbfe3a",
    "schema_version": "1.0",
    "occurred_at": "2026-11-20T10:03:05.000Z",
    "received_at": "2026-11-20T10:03:06.000Z",
    "environment": "saas_prod",
    "is_synthetic": false,
    "is_internal": false,
    "subject_pseudonym_id": "psid_3ad17956a4599fa05e7dc3dbb007d04eb9a352812286fe8526bccb8a0d3519e9",
    "space_domain": "team",
    "space_id": "space_team_alpha",
    "billing_account_id": null,
    "billing_mode": "external_unobserved",
    "resource_kind": "tokens",
    "quantity": null,
    "unit": "tokens",
    "cost_status": "external_unobserved",
    "reconciliation_ref": "runner_job_chain_1",
    "logical_dedup_key": "usage:task_chain_1",
    "properties": {},
    "duplicate_count": 0
  }
}
```

### 3.3 乱序、缺失前置与客户端/服务端对账实测输出（`inspectEventIntegrity()`）

```json
{
  "healthy": false,
  "inspected_event_count": 4,
  "total_duplicate_deliveries_suppressed": 0,
  "missing_prerequisites": [
    {
      "event_id": "evt_orphan_confirm",
      "event_name": "outcome_confirmed",
      "object_id": "task_orphan",
      "subject_pseudonym_id": "psid_64652918a0ceff3321bb11b1b12b2b04000f0cff2a4cff1fb997915839f1fdc2",
      "missing_prerequisites": [
        "task.submitted",
        "task.accepted",
        "task_completed"
      ],
      "occurred_at": "2026-11-20T11:00:00.000Z"
    }
  ],
  "out_of_order_events": [
    {
      "kind": "late_arrival_out_of_order",
      "object_id": "task_ooo",
      "event_id": "evt_ooo_submitted_late",
      "event_name": "task.submitted",
      "occurred_at": "2026-11-20T10:00:00.000Z",
      "received_at": "2026-11-20T10:10:00.000Z",
      "reference_event_id": "evt_ooo_accepted",
      "reference_event_name": "task.accepted",
      "reference_occurred_at": "2026-11-20T10:00:05.000Z",
      "reference_received_at": "2026-11-20T10:00:06.000Z"
    }
  ],
  "arrival_timing_issues": [
    {
      "kind": "late_arrival",
      "event_id": "evt_ooo_submitted_late",
      "event_name": "task.submitted",
      "object_id": "task_ooo",
      "occurred_at": "2026-11-20T10:00:00.000Z",
      "received_at": "2026-11-20T10:10:00.000Z",
      "lag_ms": 600000
    }
  ],
  "client_vs_server_divergence": [
    {
      "event_name": "task.accepted",
      "client_count": 0,
      "server_count": 1,
      "runner_count": 0,
      "delta_client_minus_server": -1,
      "client_only_object_ids": [],
      "server_only_object_ids": [],
      "diverged": false
    },
    {
      "event_name": "task.submitted",
      "client_count": 2,
      "server_count": 0,
      "runner_count": 0,
      "delta_client_minus_server": 2,
      "client_only_object_ids": [],
      "server_only_object_ids": [],
      "diverged": false
    },
    {
      "event_name": "outcome_confirmed",
      "client_count": 0,
      "server_count": 1,
      "runner_count": 0,
      "delta_client_minus_server": -1,
      "client_only_object_ids": [],
      "server_only_object_ids": [],
      "diverged": false
    }
  ],
  "task_submission_reconciliation": {
    "client_submitted_task_count": 2,
    "server_accepted_task_count": 1,
    "submitted_without_server_accept": [
      "task_dropped_on_wire"
    ],
    "accepted_without_client_submit": [],
    "diverged": true
  }
}
```

---

## 4. 生产遥测边界与发布授权声明（Production Telemetry Boundaries）

1. **当前证据上限为 `E0 + E1`**：本次验证证明了 `BotCampTelemetryLedger` 在本地 Node.js + SQLite 隔离环境中的事件契约、幂等去重、乱序/缺失检查、隐私守卫拦截与 8 项指标重算逻辑成立；**尚未接入生产流量、真实用户行为（`E3`）或外部实付账单（`E4`）**。
2. **并行波次集成边界**：本模块以独立组件（`services/api/src/bc-telemetry.ts`）交付，接受现有 `DatabaseSync` 实例并幂等初始化自有表；将 `TelemetryService` 挂载到 `PlatformStore` 与 `/v1/platform/*` 路由以及前端埋点将在下一集成波次完成（与 `BC03` / `BC06` / `BC10` 协同）。
3. **生产采集前置授权要求（`production_release_authorized: false`）**：
   - 在生产 SaaS 或自托管实例开启遥测持久化前，须明确配置独立轮换的 `pseudonymSalt`（通过服务端安全环境变量注入，严禁在生产环境沿用默认测试盐值）；
   - 自托管实例（`environment = "self_hosted"`）的遥测事件**默认仅保留在实例自身数据库内，严禁未经管理员明确同意向外部 SaaS 上报**；
   - 诊断采集范围、留存周期、用户导出与删除策略须在对外开放试点前完成明确授权与披露；
   - 一旦在任何环境检测到敏感正文或凭据绕过写入，须按 `BC02` 停止条件立即停用对应上报入口并保留审计记录修复。
