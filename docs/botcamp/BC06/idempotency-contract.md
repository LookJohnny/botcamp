# BC06：请求幂等与意图冲突校验契约（Idempotency Contract）

- **任务 ID**：`BC06`（任务账本与离线、重试、取消）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **证据范围**：`E0`（接口与存储契约） + `E1`（100x 并发/重放、跨重启持久重放与参数篡改 `409` 自动测试）
- **参考方法**：`M07`（AWS 幂等 API：显式表达请求意图，使重试可控；不宣称跨第三方厂商端到端恰好一次执行）
- **核心实现**：`services/api/src/bc-task-ledger.ts`（`BcTaskLedger.executeIdempotent`、`computeIntentFingerprint`、`bc_idempotency_keys`）、`services/api/src/platform-routes.ts`

---

## 1. 幂等键作用域、意图指纹与留存窗口

| 契约要素 | 服务端规范 |
|---|---|
| **请求头 / 请求体字段** | 优先读取 HTTP 请求头 `Idempotency-Key`；兼容请求体字段 `idempotency_key`（消息接口同时兼容 `client_message_id`）。 |
| **复合唯一键（作用域）** | `(actor_id, route_key, idempotency_key)` 持久化为 `bc_idempotency_keys` 主键。不同用户使用同一键名相互隔离，互不干扰。 |
| **意图指纹（`intent_fingerprint`）** | 对 `{ method, path, params: normalizedBusinessParams }` 进行递归键排序的规范化 JSON 序列化（`canonicalizeLedgerJson`，剔除 `undefined` 键），再计算 `SHA-256` 十六进制摘要。 |
| **留存时间窗（TTL）** | 默认 `retention_hours = 72`（`DEFAULT_IDEMPOTENCY_RETENTION_HOURS = 72`，通过响应头 `X-Idempotency-Retention-Hours: 72` 披露）。超出 `expires_at` 后记录自动失效并可被安全清理/复用。 |
| **响应标识头** | 首次提交返回 `Idempotency-Replayed: false`；同键同指纹重放或并发合并返回存储的原始响应并附带 `Idempotency-Replayed: true`。 |
| **冲突拒绝语义** | 同 `(actor_id, route_key, idempotency_key)` 在留存窗内携带**不同 `intent_fingerprint`** 时，立即拒绝并返回 **`HTTP 409 Conflict`**（`error.code = "IDEMPOTENCY_CONFLICT"`），零副作用写入。 |

---

## 2. 已接入幂等账本的关键写入路由

| 路由 | 幂等键要求 | 写入原子性保障 |
|---|---|---|
| `POST /v1/platform/ledger/tasks` | 支持 `Idempotency-Key` / `idempotency_key` | 进程内 `inFlightIdempotent` 并发合并 + SQLite `BEGIN IMMEDIATE` 事务同提交写入 `bc_ledger_tasks`、`bc_task_attempts` 与 `bc_idempotency_keys`。 |
| `POST /v1/platform/ledger/usage` | **必填**（缺失返回 `400 IDEMPOTENCY_KEY_REQUIRED`） | 同事务写入 `bc_idempotent_usage_records`（带 `UNIQUE(actor_id, idempotency_key)`）、扣减 `bc_billing_accounts.used_units`（严格仅扣 1 次）与 `bc_idempotency_keys`。 |
| `POST /v1/platform/workspace/tasks` | 传入 `Idempotency-Key` / `idempotency_key` 时强制生效 | 100x 并发/重放只产生 1 条 `workspace_tasks` 与 1 条关联 `bc_ledger_tasks`；篡改参数返 `409 IDEMPOTENCY_CONFLICT`。 |
| `POST /v1/platform/im/threads/:id/messages` | 传入 `Idempotency-Key` / `idempotency_key` / `client_message_id` 时强制生效 | 重放直接返回既有消息并跳过重复 SSE 广播与 Bot 触发；同键篡改正文/附件返 `409 IDEMPOTENCY_CONFLICT`。 |
| `/v1/tasks`、`/v1/conversations/:id/messages`、`/v1/bookmarks`、`/v1/agents`、`/v1/data-plane/artifacts` | 原有 `IdempotencyCoordinator` 保持 100% 向后兼容 | 既有 `409 IDEMPOTENCY_PARAMETER_CONFLICT` 契约完全保留。 |

---

## 3. 边界诚实声明（本服务幂等 vs 跨厂商外部执行）

- **本服务能够承诺并已测试（`E1`）**：
  - 针对 BotCamp 平台自身的任务创建、尝试创建、消息入库与用量流水记账，在并发重放、网络重试或 API 重启后，同键同指纹保证**最多落盘 1 条本服务记录**，同键不同参数保证 **`409 IDEMPOTENCY_CONFLICT`**。
- **本服务绝不虚假承诺的范围**：
  - 本服务事务提交成功**不能证明**第三方模型接口、本地外部 CLI 或无幂等语义的外部系统端到端“恰好一次”执行。
  - 当派发后的外部执行确认包丢失且连接器无远端查询能力时，平台严格进入 `verification_required`（`待核对`），由人工或外部证据核对后再决定确认成功、标记失败或受控重试，绝不盲目自动重放可能产生副作用的外部动作。
