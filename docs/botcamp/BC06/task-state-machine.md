# BC06：任务与执行尝试状态机、离线停止与租约保护规范（Task State Machine）

- **任务 ID**：`BC06`（任务账本与离线、重试、取消）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **证据范围**：`E0`（状态机与迁移契约） + `E1`（离线停止、租约超时、`verification_required` 核对与旧 Runner 拒绝回归测试）
- **依据来源**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§6.4；`BotCamp_Improvement_Backlog_2026-12-06.json`（`BC06`）
- **核心代码落点**：
  - `services/api/src/bc-task-ledger.ts`（`BcTaskLedger`、`BcLedgerTaskState`、`BcRunnerConnectivity`、`RUNNER_OFFLINE_HEARTBEAT_STALE_MS = 30_000`）
  - `services/api/src/platform-store.ts`（修复 `requestStopRunnerJob` 离线误报缺陷；为 `runner_bot_jobs` 增加单调 `lease_epoch` / `lease_expires_at` 与 `expireRunnerJobLeaseToVerificationRequired`）
  - `services/api/src/index.ts`（`RUNNER_HEARTBEAT_FRESH_MS = 30_000`、转发 `lease_epoch` / `x-runner-lease-epoch`、`BcLedgerError` 信封序列化）

---

## 1. 八态任务与尝试状态机（严格分离设备连通性与执行状态）

`bc_ledger_tasks.state` 与 `bc_task_attempts.state` 严格限定为以下八个权威状态（`workspace_tasks.status` 亦扩展支持 `stop_requested` 与 `verification_required` 并向后兼容既有值）：

| 状态枚举（`BcLedgerTaskState`） | 中文标签 | 语义定义 | 是否终态 |
|---|---|---|---|
| `queued` | `排队中` | 任务或新尝试已持久入库，尚未被任何 Runner 领取。 | 否 |
| `running` | `执行中` | Runner 已通过单调 `lease_epoch` 领取租约并正在执行。 | 否 |
| `awaiting_decision` | `待用户决定` | 执行产出固定版本 `ArtifactVersion` 或变更 Diff，等待人类按版本审批（`bc_approval_bindings`）。 | 否 |
| `stop_requested` | `已请求停止（待确认）` | 用户已请求取消且平台已吊销该次尝试的短期数据面令牌，**尚未收到执行方退出确认**（在线等回执 `online_awaiting_ack` 或离线待重连 `offline_unconfirmed`）。 | 否 |
| `stop_confirmed` | `已确认停止` | 未派发即取消（`queued`），或**已收到 Runner 子进程退出回执**。**明确不宣称撤销已写文件或已发往第三方的外部调用与费用。** | 是 |
| `delivered` | `已交付` | 执行成功交付、版本化批准执行完成，或人工核对确认外部已成功（`confirm_succeeded`）。 | 是（可返工进入新版本） |
| `failed` | `执行失败` | 确定性失败或人工核对标记失败（`mark_failed`）。 | 是 |
| `verification_required` | `待核对` | 有外部副作用且连接器不支持远端查询的 `running` 尝试租约超时/确认包丢失，系统已失效旧租约并**禁止盲目自动重试**，等待人工或外部证据核对（`reconcile`）。 | 否（需 `reconcile` 收敛） |

### 状态转移图

```mermaid
stateDiagram-v2
    [*] --> queued : createLedgerTask (Idempotent)
    queued --> stop_confirmed : stop (never dispatched -> immediate confirm)
    queued --> running : claimAttemptLease (lease_epoch++)
    running --> awaiting_decision : complete (with ArtifactVersion)
    running --> delivered : complete (no approval needed)
    running --> failed : fail (deterministic)
    running --> stop_requested : stop (online_awaiting_ack OR offline_unconfirmed)
    stop_requested --> stop_confirmed : Runner report confirm_stopped / /stopped
    running --> verification_required : lease timeout + side-effects + no remote query (lease_epoch++)
    awaiting_decision --> delivered : execute-approved (version & scope match)
    awaiting_decision --> awaiting_decision : revise (v1->v2, old approvals invalidated)
    verification_required --> delivered : reconcile(confirm_succeeded)
    verification_required --> failed : reconcile(mark_failed)
    verification_required --> queued : reconcile(confirm_not_executed_retry -> Attempt N+1, same domain & billing snapshot)
```

---

## 2. 关键缺陷修复：Runner 离线时禁止伪报已停止（BC00 缺陷闭环）

- **历史缺陷（BC00 定位）**：原 `PlatformStore.requestStopRunnerJob` 在 `runnerOnline === false` 且超时后直接调用 `markRunnerJobStopped`，将 `claimed`/`running` 作业错误标记为 `stopped`（`settled: true`），造成“电脑已断网、平台却谎称已停止”的误导。
- **修复后的权威语义**：
  1. **设备心跳判定**：`RUNNER_HEARTBEAT_FRESH_MS = RUNNER_OFFLINE_HEARTBEAT_STALE_MS = 30_000`（心跳超时 > 30s 视为离线）。
  2. **仅 `queued` 可立即确认停止**：尚未被任何 Runner 领取的排队任务未启动执行，允许立即确认停止（`stop_confirmed: true`, `stopped_immediately: true`, `runner_connectivity: "online" | "offline_not_dispatched"`）。
  3. **已领取/运行中任务绝不伪报已停止**：无论 Runner 在线或离线，对 `claimed`/`running`/`stop_requested` 作业调用 `/stop` 时：
     - 立即吊销短期数据面令牌 `platform_task_scoped_grants`，阻断后续文件下载与回传；
     - 保持 `status = "stop_requested"`、`stop_confirmed = false`、`stopped_immediately = false`；
     - 若 Runner 离线，明确返回 `runner_connectivity: "offline_unconfirmed"` 与诚实提示（停止请求已排队待重连下发，不代表撤销已开始的外部副作用）；
     - 重复点击 `/stop` 仍保持 `stop_requested`，**直到 Runner 重连拉取 `stop_requested_job_ids` 并上报 `/v1/runner/jobs/:jobId/stopped` 或 `/v1/platform/ledger/attempts/:attemptId/report { action: "confirm_stopped" }` 后**，才转为 `stopped` / `stop_confirmed`！

---

## 3. 单调租约纪元（`lease_epoch`）与 `verification_required` 核对路径

1. **防旧 Runner 覆盖新状态（`409 STALE_ATTEMPT_LEASE`）**：
   - 每次 Runner 领取作业/尝试时递增单调 `lease_epoch`（并记录 `runner_session_epoch` 与 `lease_expires_at`）。
   - 当租约超时转入 `verification_required` 或 `reconcile` 创建新尝试（Attempt #N+1）时，旧租约立即失效（`lease_epoch` 递增且 `active_attempt_id` 切换）。
   - 任何休眠恢复或断网重连的旧 Runner 携带旧 `lease_epoch` 调用 `/progress`、`/complete`、`/fail`、`/stopped` 或 `/ledger/attempts/:id/report`，服务端一律拒绝并返回 **`409 STALE_ATTEMPT_LEASE`**。
2. **人工核对与重试不变性（`POST /v1/platform/ledger/tasks/:id/reconcile`）**：
   - 仅允许对处于 `verification_required` 的任务执行：
     - `confirm_succeeded` → `delivered`（附外部证据备注）；
     - `mark_failed` → `failed`；
     - `confirm_not_executed_retry` → 创建新 `Attempt`（`attempt_number + 1`、`parent_attempt_id`、单调更高 `lease_epoch`），并**强制原样继承原任务的 `resource_domain`、`domain_space_id`、`executor_actor_id`、`target_device_id`、`billing_mode`、`billing_account_id`、`vendor_cost_visibility` 与预估费用快照**，绝不因重试静默更换域或付款账户。
