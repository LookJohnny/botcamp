# BC05：服务端权限矩阵与跨空间隔离规范（Authorization Matrix）

- **任务 ID**：`BC05`（权限、数据域与付款归属）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **证据范围**：`E0`（契约与源码核对） + `E1`（隔离与撤权自动测试，详见 `docs/botcamp/BC05/isolation-evidence.md`）
- **依据来源**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§6.1、§6.2；`BotCamp_Improvement_Backlog_2026-12-06.json`（`BC05`）
- **权威代码落点**：
  - `services/api/src/bc-task-ledger.ts`（`BcTaskLedger`、`BcLedgerError`、`BC_LEDGER_ERROR_CODES`）
  - `services/api/src/platform-store.ts`（`PlatformStore`、`removeMemberFromThread`、`assertCanReadWorkspaceTask`、`listWorkspaceTasksForActor`、`getCloudProviderSecretForActor`、`exportPersonalDataForActor`、`searchPlatform`）
  - `services/api/src/platform-routes.ts`（`/v1/platform/ledger/*`、`/v1/platform/workspace/tasks/*`、`/v1/platform/im/threads/:id/members/:target`、`/v1/platform/ai/providers/*`）
  - `packages/policy/src/index.ts` 与 `packages/policy/src/scoped-data-plane.ts`（双层凭证屏障与预过滤检索）

---

## 1. 四维正交判定原则（核心安全不变量）

BotCamp 服务端严格区分以下四个正交维度，**任意单一维度的成立绝不自动推导其余维度**：

| 维度 | 权威存储位置 | 必须守住的边界 |
|---|---|---|
| **1. 资料域（Resource Domain）** | `bc_ledger_tasks.resource_domain` + `domain_space_id`（`personal:<actor_id>` / `team:<thread_or_org_id>`）；`im_threads` / `im_members` | 个人域仅归属者可读写；入群不授予他人个人上传、`Saved Messages` 或个人工作台任务访问权。 |
| **2. 执行身份与设备（Executor & Device）** | `bc_ledger_tasks.executor_actor_id`、`target_device_id`、`bc_personal_devices` | 成员不得将任务派发至他人名下的个人 Runner 设备或他人私有 BYOK API Key（`403 FORBIDDEN_RESOURCE_DOMAIN`）。 |
| **3. 付款归属（Billing Attribution）** | `bc_billing_accounts`、`bc_billing_account_members.can_charge`、`bc_ledger_tasks.billing_mode` | 群成员身份（`im_members`）不等于付费授权；`platform_metered` 缺失或未获显式授权的 `billing_account_id` 立即返回 `403 BILLING_ATTRIBUTION_REQUIRED`，**绝不静默扣团队账单**。 |
| **4. 参数版本化批准（Approval Binding）** | `bc_approval_bindings`（绑定 `task_id`、`artifact_version_id`、`revision`、`target_scope_hash`、`permission_profile`、`source_project_dir`） | 任务修订（`v1 -> v2`）或范围/权限变更后，旧批准自动失效；复用旧批准强制拒绝（`409 APPROVAL_STALE_VERSION`）。 |

---

## 2. 服务端动作授权矩阵（按入口与主体）

| 资源 / 操作入口 | 个人所有者（Owner） | 同群普通成员（Member） | 获显式 Payer 授权成员 | 仅持 `share_link` / 访客 | 已撤权 / 非成员 | `quota_exhausted` 时行为 |
|---|---|---|---|---|---|---|
| **个人 `Saved Messages` 读写** (`GET /im/saved`, `/im/threads/:savedId/messages`) | 允许 | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **允许** |
| **个人私有未绑定上传** (`GET /uploads/:id/raw`) | 允许 | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **允许** |
| **个人自定义 BYOK 云端密钥** (`GET/PATCH/DELETE/POST test /ai/providers/:id`) | 允许 | **隐藏 / 拒绝 `403`** | **隐藏 / 拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **允许** |
| **个人 Runner 设备目标派发** (`POST /ledger/tasks` with `target_device_id`) | 允许 | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | **拒绝 `403`** | 非 `platform_metered` 允许；`platform_metered` 拦截 `402` |
| **团队群会话消息/上传读取与搜索** (`GET /im/threads/:id/messages`, `/uploads/:id/raw`, `/search`) | 允许 | 允许 | 允许 | **拒绝 `403`**（除非显式对象授权） | **立即拒绝 `403` / 0 命中** | **允许** |
| **团队群 SSE 实时推送** (`GET /events`, `PlatformEventHub`) | 接收 | 接收 | 接收 | 不接收 | **撤权后 0 帧推送** | **允许** |
| **团队域 `platform_metered` 任务派发** (`POST /ledger/tasks`) | 需有账户 `can_charge=1` | **拒绝 `403 BILLING_ATTRIBUTION_REQUIRED`** | 允许（锁入任务快照） | **拒绝 `403`** | **拒绝 `403`** | **拦截 `402 QUOTA_EXHAUSTED`** |
| **版本化批准签发与受控执行** (`POST /ledger/tasks/:id/approvals`, `/execute-approved`, `/workspace/tasks/:id/approve`) | 允许（校验最新版本与范围哈希） | 团队任务允许（需为当前成员且匹配版本） | 同左 | **拒绝 `403`** | **拒绝 `403`** | 已有范围校验照常，过旧版本返回 `409 APPROVAL_STALE_VERSION` |
| **停止 / 取消任务** (`POST /ledger/tasks/:id/stop`, `/workspace/tasks/:id/stop`) | **始终允许 `200`** | 团队任务 **始终允许 `200`** | **始终允许 `200`** | **拒绝 `403`** | **拒绝 `403`** | **始终允许 `200`（绝不因超额失控）** |
| **撤销授权 / 移出成员** (`POST /ledger/grants/:id/revoke`, `DELETE /im/threads/:id/members/:target`) | **始终允许 `200`** | 仅可退群（自撤） | 仅可退群（自撤） | **拒绝 `403`** | **拒绝 `403`** | **始终允许 `200`** |
| **任务状态回执查询** (`GET /ledger/tasks/:id`) | **始终允许 `200`** | 团队任务 **始终允许 `200`** | **始终允许 `200`** | 仅未撤销 `read` 授权允许 | **拒绝 `403`** | **始终允许 `200`** |
| **个人数据导出** (`GET /ledger/export`) | **始终允许 `200`**（仅含本人域数据） | 仅导出本人数据 | 仅导出本人数据 | 仅导出本人数据 | 仅导出本人数据 | **始终允许 `200`（防锁定迁出权）** |

---

## 3. 撤权即时生效覆盖面

调用 `DELETE /v1/platform/im/threads/:threadId/members/:target` 或 `POST /v1/platform/ledger/grants/:grantId/revoke` 后，服务端在同一 SQLite 事务内完成：

1. **成员表清理**：删除 `im_members(thread_id, actor_id)`，同时把 `bc_domain_access_grants` 中匹配该线程/域的授权置为 `revoked_at = NOW()`；
2. **检索阻断**：`PlatformStore.searchPlatform` 在 Stage-1 预先查询当前 `im_members`，被撤权成员对原群消息、附件摘要与工作台产物的搜索计数与结果立即降为 `0`；
3. **下载阻断**：`PlatformStore.getUploadRawForActor` 与任务短期令牌 `verifyTaskScopedGrant` 实时重检成员与撤权状态，返回 `403 FORBIDDEN_RESOURCE_DOMAIN`；
4. **任务派发阻断**：`BcTaskLedger.createLedgerTask` 校验 `host.isThreadMember(threadId, requestedByActorId)`，被撤权成员在原群内派发任务立即返回 `403`；
5. **实时 SSE 阻断**：`im.message.created`、`im.thread.updated` 与 `workspace.task.updated` 仅按当前 `getThreadMemberActorIds(threadId)` 定向扇出，撤权后后续事件对被移除成员零推送。

> **诚实边界说明**：撤权可以即时阻止一切**后续**平台读取、检索、下载、派发与实时推送，但**无法远程抹除对方此前已经下载到本地磁盘的副本**。
