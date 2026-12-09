# BC05：权限、数据域隔离与付款归属验证证据（Isolation Evidence）

- **任务 ID**：`BC05`（权限、数据域与付款归属）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **运行环境**：macOS (Darwin)，Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，SQLite WAL（`node:sqlite`）
- **当前证据等级**：**`E0`（静态契约与类型检查） + `E1`（本地自动化隔离、撤权、版本化批准与四态计费回归测试）**

---

## 1. 可复现验证命令与实测结果

```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p services/api/tsconfig.json --noEmit

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p tsconfig.json --noEmit

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx eslint services/api/src/bc-task-ledger.ts services/api/src/platform-store.ts services/api/src/platform-routes.ts services/api/src/index.ts tests/bc05-bc06-isolation-and-idempotency.test.ts

PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc05-bc06-isolation-and-idempotency.test.ts tests/v09-step1-workspace-loop.test.ts tests/v09-step5-scoped-grants-and-dual-storage.test.ts
```

- **TypeScript 严格类型检查**：0 错误（`services/api/tsconfig.json` 与根 `tsconfig.json` 均退出码 `0`）。
- **ESLint 静态规则检查**：0 错误、0 警告。
- **核心自动化测试输出**：
  - `tests/bc05-bc06-isolation-and-idempotency.test.ts`：**6 / 6 通过**
  - `tests/v09-step1-workspace-loop.test.ts`：**5 / 5 通过**
  - `tests/v09-step5-scoped-grants-and-dual-storage.test.ts`：**3 / 3 通过**
  - 扩展全量平台回归（16 个后端/API 测试文件）：**63 / 63 通过**（耗时 `2.10s`）。

---

## 2. 逐项验收证据对照表（`E1`）

| 验收项（源自 `BC05` 清单） | 对应测试与代码路径 | 实测观测输出 | 证据标签 |
|---|---|---|---|
| **四态 `billing_mode` 与不可观测外部费用非零约束** | `tests/bc05-bc06-isolation-and-idempotency.test.ts` Test #2；`BcTaskLedger.resolveBillingAttribution` | `not_applicable`（`fee=0, total=0`）、`no_platform_charge`（`fee=0, total=0`）、`external_unobserved`（`estimated_platform_fee_cny=0`, `estimated_total_cost_cny=null`, `total_cost_known=false`, `vendor_cost_visibility="external_unobserved"`，绝不显示总费用为 0）。 | `E1` 通过 |
| **`platform_metered` 缺失/未授权付款方拒绝，绝不静默扣团队账单** | Test #2：`POST /v1/platform/ledger/tasks`（缺 `billing_account_id`、未知账户、普通群成员 `bob` 尝试扣 `alice` 的团队账户、个人域尝试扣团队账户、撤权后再次扣费） | 上述 5 种越权/缺失场景均返回 **`403 BILLING_ATTRIBUTION_REQUIRED`**；仅在 `alice` 显式授予 `bob` `can_charge=true` 后 `bob` 在团队域创建返回 `201`，撤权后立即回落 `403`。 | `E1` 通过 |
| **参数版本化批准与变更后自动失效** | Test #3：`POST /approvals` -> `/revise`（修订 `v1 -> v2`、切换 `source_project_dir` 与 `permission_profile`）-> `/execute-approved` | 修订与范围变更后旧批准自动置 `invalidated`（`invalidated_approvals_count = 1`），使用旧 `approval_id` 执行被拒绝并返 **`409 APPROVAL_STALE_VERSION`**；新版本重新批准后可消费一次，重复消费亦返 `409`。 | `E1` 通过 |
| **跨空间与个人资产隔离** | Test #4：`bob` 与 `alice` 同在 `Shared Project Group` 内，尝试读取 `alice` 的私有上传、个人 `Saved Messages`、个人 BYOK `cloud_llm_providers` 及个人 Runner 设备 `dev_alice_personal_laptop` | 私有上传 `403`、`Saved Messages` `403`、个人 BYOK 在 `GET /ai/providers` 隐藏且 `PATCH`/任务引用返回 `403`、指定他人 Runner 设备派发返回 `403`。 | `E1` 通过 |
| **成员撤权即时阻断全入口（搜索 / 下载 / 派发 / SSE）** | Test #4：`DELETE /v1/platform/im/threads/:id/members/bob` | 撤权前 `bob` 可搜索命中 `1` 条且下载返回 `200`；撤权后立即：搜索命中 `0` 条、下载返回 `403`、同群派发任务返回 `403`、随后 `alice` 发新消息时 `bob` 的 SSE 订阅器收到 `0` 条新事件。 | `E1` 通过 |
| **配额耗尽（`quota_exhausted`）不关闭控制与迁出权** | Test #4：将 `alice` 账户置为 `quota_exhausted` | 新建 `platform_metered` 任务返回 `402 QUOTA_EXHAUSTED`；但 `GET /ledger/tasks/:id`（状态回执）、`POST /ledger/tasks/:id/stop`（取消停止）、`POST /ledger/grants/:id/revoke`（撤权并阻断 `bob` 读取）及 `GET /ledger/export`（仅含 `alice` 本人数据）均返回 **`200 OK`**。 | `E1` 通过 |
| **双层凭证隔离与短期哈希令牌即用即焚** | `tests/v09-step5-scoped-grants-and-dual-storage.test.ts`（3/3） | `DeviceControlCredential` 无法下载数据面附件（`403`）；`bc_pgrant_*` 无法访问业务/控制面（`403`）；SQLite 仅存 `token_sha256` 零明文；完成/急停/撤回后即刻吊销。 | `E1` 通过 |

---

## 3. 未验证范围与诚实边界

1. **PostgreSQL 17 实库共享内存限制**：在当前受限沙盒中 `initdb` 受 `shmget` 限制无法拉起本机 PG17 进程，`v09-step5` 自动执行了 `003_platform_v09_dual_mode.sql` 静态 RLS 门禁（通过）；新增的 `bc_*` 表尚未补写 PostgreSQL `004` 迁移并在独立 PG17 实例上执行 `FORCE ROW LEVEL SECURITY` 实库压测（列入后续 `BC11`）。
2. **第三方厂商真实账单与外部硬上限（`E2` / `E4`）**：本地自动测试仅证明平台自身账本归属与展示逻辑正确；对于 `external_unobserved` 通道（如用户本机 OAR CLI 或 BYOK 厂商密钥），平台不具备查询第三方实时账单或强制封顶厂商扣费的能力，严禁对外宣称“平台可硬限制第三方模型全部消费”。
3. **跨浏览器真实用户会话与多团队生产隔离（`E3` / `E4`）**：本次未进行真实用户试用观察或生产数据迁移。
