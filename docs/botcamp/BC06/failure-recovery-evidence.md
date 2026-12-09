# BC06：故障注入、幂等重放与离线恢复验证证据（Failure Recovery Evidence）

- **任务 ID**：`BC06`（任务账本与离线、重试、取消）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **运行环境**：macOS (Darwin)，Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，SQLite WAL（`node:sqlite`）
- **当前证据等级**：**`E1`（本服务状态机、100x 并发/重启重放、离线停止与旧租约拦截自动化故障注入全部通过）**；第三方厂商真实外部取消/查询核对标记为 **`E2` 未验证 / 外部阻塞**（见 §3）。

---

## 1. 实际执行的验证命令与输出摘要

```bash
# 1. API 严格类型检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p services/api/tsconfig.json --noEmit

# 2. 根目录（含 tests/*.ts）类型检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p tsconfig.json --noEmit

# 3. ESLint 严格静态检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx eslint services/api/src/bc-task-ledger.ts services/api/src/platform-store.ts services/api/src/platform-routes.ts services/api/src/index.ts tests/bc05-bc06-isolation-and-idempotency.test.ts

# 4. BC05/BC06 核心测试 + v0.9 兼容性回归
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc05-bc06-isolation-and-idempotency.test.ts tests/v09-step1-workspace-loop.test.ts tests/v09-step5-scoped-grants-and-dual-storage.test.ts

# 5. 全量 API/平台 16 个测试文件回归
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run services/api/tests/api.test.ts tests/v08-step1-platform-foundation.test.ts tests/v08-step2-dual-bot-engine.test.ts tests/v08-step4-polish.test.ts tests/v08-step5-smart-group-routing.test.ts tests/v09-step1-workspace-loop.test.ts tests/v09-step2-multi-bot-handoff.test.ts tests/v09-step3-rich-im-search-uploads.test.ts tests/v09-step4-runner-control-and-self-test.test.ts tests/v09-step5-scoped-grants-and-dual-storage.test.ts tests/v10-step1-ai-screening-and-handoff.test.ts tests/v10-step2-zero-jargon-bot-and-guide.test.ts tests/v10-step3-universal-ui-and-community-seed.test.ts tests/v11-step1-cozy-camp-backend.test.ts tests/v13-step1-retention-and-visit-api.test.ts tests/bc05-bc06-isolation-and-idempotency.test.ts
```

- **结果**：全部命令退出码 `0`；`tests/bc05-bc06-isolation-and-idempotency.test.ts` **6 / 6 通过**；`v09-step1` **5 / 5 通过**；`v09-step5` **3 / 3 通过**；全量 16 个平台/API 套件 **63 / 63 通过**（`2.10s`）。

---

## 2. 故障注入场景与实测验证矩阵（`E1`）

| 故障注入场景 | 复现步骤（`tests/bc05-bc06-isolation-and-idempotency.test.ts`） | 实测观测结果 | 证据标签 |
|---|---|---|---|
| **100x 并发任务创建 + 重启后重放** | Test #1A & #1E：`Promise.all` 并发提交 100 次相同 `POST /v1/platform/ledger/tasks`（同 `Idempotency-Key`），随后关闭并重新打开同一 `.sqlite` 文件再次重放 | 100 次并发仅落盘 **1 条任务与 1 条尝试**（1 次 `Idempotency-Replayed: false` + 99 次 `true`）；重启后重放仍返回原 `task_id` 与 `Idempotency-Replayed: true`，新增行数为 `0`。 | `E1` 通过 |
| **100x 并发用量记录防重复扣费** | Test #1C：`Promise.all` 并发提交 100 次 `POST /v1/platform/ledger/usage`（`quantity = 50`） | SQLite `bc_idempotent_usage_records` 仅写入 **1 条**，`bc_billing_accounts.used_units` 精确累加为 **`50`**（绝非 `5000`），99 次返 `Idempotency-Replayed: true`。 | `E1` 通过 |
| **同键篡改参数冲突拦截** | Test #1B/#1C/#1D：在 `ledger/tasks`、`ledger/usage`、`workspace/tasks`、`im/threads/:id/messages` 上用相同 `Idempotency-Key` 篡改 `goal`/`quantity`/`body` | 全部 4 条路径立即拒绝并返回 **`409 IDEMPOTENCY_CONFLICT`**；不同主体（`bob`）使用同键名互不冲突（`201`）。 | `E1` 通过 |
| **排队未派发 vs Runner 离线运行中停止** | Test #5A & #5B & #5C：对 `queued` 任务与已领取运行中但心跳超时 `> 30s`（`markRunnerHeartbeatStale(..., 45_000)`）的作业分别调用 `/workspace/tasks/:id/stop` 与 `/ledger/tasks/:id/stop` | 1) `queued` 立即 `stop_confirmed: true`；<br>2) 离线运行中返回 `stop_confirmed: false`, `stopped_immediately: false`, `runner_connectivity: "offline_unconfirmed"`, `status: "stop_requested"`，并即时吊销 `bc_pgrant_*` 令牌；<br>3) 重复点停止仍保持 `stop_requested`；<br>4) Runner 重连获取 `stop_requested_job_ids` 并上报 `/stopped` / `confirm_stopped` 后才收敛为 `stopped` / `stop_confirmed`。 | `E1` 通过 |
| **确认包丢失 / 租约超时 → `verification_required`** | Test #6A：有外部副作用且 `supports_remote_query = false` 的团队计费任务被领取（`lease_epoch = 2`）后推进时钟触发 `/check-lease` | 任务与 Attempt #1 转入 **`verification_required`（`待核对`）**，**未盲目创建自动重试尝试**（`attempts.length === 1`）。 | `E1` 通过 |
| **旧 Runner 失联重连携带过期租约回写** | Test #6A & #6C：旧 Runner 使用过期 `lease_epoch` 调用 `/ledger/attempts/:id/report`（`complete`/`heartbeat`/`fail`/`confirm_stopped`）及 `/v1/runner/jobs/:id/(progress|stopped)` | 全部被拦截并返回 **`409 STALE_ATTEMPT_LEASE`**，任务与最新状态零污染。 | `E1` 通过 |
| **人工核对与受控重试保持原域/付款快照** | Test #6A & #6B：调用 `/reconcile` 分别验证 `confirm_not_executed_retry`、`confirm_succeeded` | 重试生成 Attempt #2（`parent_attempt_id = attempt1`, `lease_epoch` 严格递增），且 `resource_domain`、`domain_space_id`、`executor_actor_id`、`target_device_id`、`billing_mode`、`billing_account_id` 与费用快照 **100% 保持原样**；`confirm_succeeded` 收敛为 `delivered`。 | `E1` 通过 |
| **在线 OAR 与云端 SSE 中途急停兼容** | `tests/v09-step1-workspace-loop.test.ts` Test #4 & `v09-step4` | 在线本地 OAR 与云端 SSE 均在 `< 1.5s` 内中断并收敛至 `stopped`，既有测试 100% 绿灯。 | `E1` 通过 |

---

## 3. 未验证事项与 `E2` 外部阻塞边界（诚实标注）

依据 `BC06` 验收要求，本交付明确区分已通过的 **`E1` 本服务可靠性与故障注入验证** 与尚未具备条件的 **`E2` 真实外部厂商取消/核对验证**：

1. **`E2` 外部厂商真实取消与对账（`blocked_external`）**：
   - Claude Code（`needs_login`）、Codex（本机未安装）、云端模型生产 API Key（未提供）及国产办公 Agent（`pending_qualification`）均缺少获授权测试账号与真实外部回调环境；
   - 本机 `agy` 在当前沙盒内因 `/Users/johnnyliu/.gemini/antigravity-cli/installation_id` 访问受限无法拉起宿主 CLI 进程（见 `v08-step2` 日志）。
   - 因此，**本次不宣称已通过跨厂商真实 `E2` 远端取消/状态核对**；该部分需在宿主真实已登录环境（由 `BC04` / `BC07` 接入合法测试账号后）独立补跑 `E2` 实测并留档。
2. **PostgreSQL 17 实库 `bc_*` 表与分布式多实例并发**：
   - 当前 `bc_idempotency_keys` / `bc_task_attempts` 落盘于 `PlatformStore` 的 SQLite WAL 事务中（单实例多并发安全）；多节点水平扩展时的 PostgreSQL `004` 迁移与 `SELECT ... FOR UPDATE` 实库压测列入 `BC11`。
