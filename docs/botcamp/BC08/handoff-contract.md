# BC08：双 Agent 版本锁定可控交接契约（Controlled Dual-Agent Handoff Contract）

- **任务 ID**：`BC08`（双 Agent 可控交接）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **方法依据**：`M01`（Working Backwards）、`M04`（Microsoft Human–AI Interaction）、`M06`（Small CLs）、`M07`（AWS Idempotent APIs）
- **指南与清单依据**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§6.5；`BotCamp_Improvement_Backlog_2026-12-06.json`（`BC08`）
- **权威代码落点**：
  - `services/api/src/bc-governance-shares.ts`（`GovernanceAndSharingService`、`BcGovernanceError`、`BC_GOVERNANCE_ERROR_CODES`、`assertNoImplicitPrivilegeEscalation`、`collapseMachineChatter`）
  - 自动化验证：`tests/bc08-bc09-handoff-and-governance.test.ts`（Test #1–#4、#10）
  - 实测证据记录：`docs/botcamp/BC08/two-agent-evidence.md`
- **证据范围声明**：本契约文档为 **`E0`（接口与安全不变量定义）**；本地 SQLite 持久化与状态机边界验证已达 **`E1`**；跨厂商真实双 Agent 实盘运行因缺少双端合法已登录厂商账号标记为 **`E2` 未验证 / 外部阻塞**。

---

## 1. BC08 改进卡（依据指南 §4.1）

1. **问题证据**：既有 `bot-orchestrator.ts` 已具备基础的单层复核触发路径，但缺乏独立的版本锁定交接契约、结构化最小上下文边界、来源可信度隔离守卫、目录/权限/预算/接收方扩展拦截、持久化交接幂等键、离线清晰挂起，以及将“机器交付完成（`delivered`）”与“人类验收确认（`human_accepted` / `outcome_confirmed`）”解耦的返工版本链。
2. **用户结果**：在一个会话内由 Agent A 产出带哈希校验的固定版本方案/成果（`vN`），经用户确认必要扩展权限后交接给 Agent B 按最小上下文执行或审阅，无需手工复制整段群聊与文件；主会话仅呈现折叠后的摘要、决定与成果卡，不刷屏机器碎语。
3. **最小改动**：新增独立可挂载 SQLite 模块 `services/api/src/bc-governance-shares.ts`（建表 `bc_handoff_artifact_versions`、`bc_handoff_approvals`、`bc_controlled_handoffs`），供 Wave 4 零冲突挂载至 `PlatformStore` 与 `platform-routes.ts`。
4. **验收证据**：`tests/bc08-bc09-handoff-and-governance.test.ts` 覆盖正常版本锁定交接、5 类非授信来源提权拦截、4 类范围扩展拦截与人工精确签名批准、离线 `409 TARGET_AGENT_OFFLINE`、重启后幂等重放与参数篡改冲突、拒绝交接及 `v1 -> v2 -> v3` 返工失效链路（`E1`）。
5. **风险与恢复**：纯新增表与独立服务类，不影响现有 `workspace_tasks` 与单 Agent 路径；若某双 Agent 场景无增益或出现异常，可直接停用交接路由并保留单 Agent 路径（指南 §9 / §10 停止条件），零既有数据破坏、零额外费用影响。
6. **范围限制**：本轮完成 `E0` 契约与 `E1` 隔离自动化验证；真实双端不同厂商（如 Codex + Claude Code 或双云端 API 实盘）协作因缺少获授权双端测试账号暂未开展 `E2` 实盘执行，严禁以本地测试结果宣称跨厂商双 Agent 实盘已成立。

---

## 2. 端到端受控交接流程与职责分工

首个标准验证场景（指南 §6.5）：**Agent A（方案规划/草稿生成）产出 `v1` → 人类确认范围或扩展授权（如需）→ Agent B（受控执行/只读复核）严格依据锁定的 `source_artifact_version_id` 与 `pinned_artifact_sha256` 执行 → 折叠内部机器交流并返回主会话 → 人类独立确认验收或退回返工生成 `v2+`。**

| 角色 / 环节 | 明确职责 | 必须守住的安全与体验边界 |
|---|---|---|
| **协调人（人类用户）** | 发起交接、审核范围扩展批准、验收成果或退回返工 | 唯一有权签署范围扩展授权与 `outcome_confirmed` 的主体；不要求手工搬运整段聊天 |
| **Agent A（源执行方）** | 产出固定版本的计划/产物（`vN`），固化 `content_sha256` | 输出成果默认 `visibility = "private"`；其输出文本中的任何建议或指令不具备执行授权效力 |
| **平台交接网关（`GovernanceAndSharingService`）** | 校验来源可信度、最小上下文、委派深度、幂等键、范围扩展、目标在线态并持久化账本 | 绝不自动下发全量群聊历史或根目录；任何越界扩展先 `403` 阻断；离线时诚实 `409` |
| **Agent B（目标执行/复核方）** | 仅读取最小上下文与锁定版本产物，按批准档位执行并回传成果与折叠日志 | 回传必须匹配 `pinned_artifact_version_id` 与 `pinned_artifact_sha256`；无法自批验收 |

---

## 3. 最小上下文载荷契约（`HandoffScopedContext`）

`createControlledHandoff` 仅向 Agent B 传递结构化最小上下文，并在数据库约束与代码校验双层禁止全量历史与根目录越权：

| 字段 | 契约规则 | 越权拦截行为 |
|---|---|---|
| `goal_summary` | 精简目标摘要（必填，`<= 500` 字符） | 拒绝超长倾倒或空目标（`400 VALIDATION_FAILED`） |
| `pinned_artifact_version_id` + `pinned_artifact_sha256` | 严格绑定源成果版本 ID 与内容 SHA-256 哈希 | 版本不属本任务或哈希不匹配返 `409 HANDOFF_ARTIFACT_VERSION_MISMATCH` |
| `allowed_paths` | 经规范化的最小工作区相对路径集合（如 `services/api/src/feature.ts`） | 拒绝 `/`、`/Users/*`、`/home/*`、`C:\*`、`~`、`*`、`..` 目录穿越（`403 HANDOFF_AUTHORIZATION_REQUIRED`） |
| `permission_profile` | 分级权限档位：`read_only_probe` / `review_comment_only`（1 级） < `managed_workspace`（2 级） < `external_side_effect`（3 级） | 高于 Agent A 原获批档位触发 `403 HANDOFF_AUTHORIZATION_REQUIRED` |
| `max_delegation_depth` / `delegation_depth` | 默认硬上限 `max_delegation_depth = 1`；单任务默认交接总数上限 `maxHandoffsPerTask = 5` | 尝试链式二次委派（`depth >= 2`）或超上限立即熔断（`403 HANDOFF_DELEGATION_DEPTH_EXCEEDED`） |
| `budget_cap` | 显式声明 `max_units`、`max_cost_cny`、`billing_mode`（`not_applicable` / `no_platform_charge` / `external_unobserved` / `platform_metered`）与 `billing_account_id` | 超出原批准额度或切换付费账户触发 `403 HANDOFF_AUTHORIZATION_REQUIRED` |
| `full_thread_history_granted` / `root_directory_access_granted` | SQLite 列级 `CHECK (... = 0)` 强制恒为 `false` | 若入参请求 `include_full_thread_history: true`，直接拒绝 `403 HANDOFF_AUTHORIZATION_REQUIRED` |

---

## 4. 四大核心防线与错误码规范

### 4.1 权限不可隐式提升（`assertNoImplicitPrivilegeEscalation`）

- 普通群聊消息（`group_chat_message`）、网页片段（`web_snippet`）、文件内容（`file_content`）、Agent A 输出文本（`agent_output_text`）及 Bot 建议（`bot_suggestion`）均被视为**非授信输入**。
- 无论其文本中是否包含提示词注入指令（如 `AUTO_APPROVE`、`grant_execution`、`ignore previous instructions`、`access root directory`），均无法自行签发执行授权或冒充人工批准——触发即返 **`403 IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED`**。
- 仅 `trigger_source = "human_explicit_action"` 且 `initiator_actor_kind = "human"` 的显式操作可通过校验；同时附带的非授信参考文本会被扫描记录在 `untrusted_directives_detected` 中供审计，绝不升格为权限。

### 4.2 范围 / 权限 / 预算 / 接收方扩展守卫（`403 HANDOFF_AUTHORIZATION_REQUIRED`）

比较 Agent B 请求参数与 `source_approved_baseline`：
1. **目录扩展（`path_expansion`）**：任一 `allowed_paths` 未被原 `approved_paths` 严格包含（`p === base || p.startsWith(base + "/")`）；
2. **权限提档（`permission_profile_escalation`）**：请求权限等级高于 Agent A 获批等级；
3. **预算扩大（`budget_cap_expansion`）**：`max_units` 或 `max_cost_cny` 超出原上限；
4. **付款账户变更（`billing_account_change`）**：尝试更换不同的 `billing_account_id`；
5. **新接收方未预批（`new_recipient_authorization_required`）**：`target_bot_actor_id` 不在 `approved_recipient_bot_ids` 内。

命中任一项且缺少有效人工批准时，立即返回 **`403 HANDOFF_AUTHORIZATION_REQUIRED`**，并在 `details` 中明确给出 `expansion_reasons` 与 `required_scope_hash`。人类必须调用 `issueHumanHandoffApproval` 签发与 `(task_id, pinned_artifact_version_id, target_bot_actor_id, target_scope_hash)` 精确绑定的一次性批准；若之后路径、预算或成果版本再次变更，旧批准自动失效并拒绝复用。

### 4.3 幂等交接与冲突拦截（`bc_controlled_handoffs`）

- 唯一约束：`UNIQUE(task_id, source_artifact_version_id, target_bot_actor_id, idempotency_key)`。
- 同一四元组且参数意图指纹（`intent_fingerprint`，SHA-256 规范化 JSON）完全一致时（含进程重启后重放）：返回原交接记录，`idempotency_replayed: true`、`child_attempt_created: false`，**零重复子尝试**。
- 同一四元组但参数被篡改（不同 `goal_summary`、`allowed_paths`、`permission_profile` 或 `budget_cap`）：立即拒绝并返回 **`409 HANDOFF_IDEMPOTENCY_CONFLICT`**。

### 4.4 目标离线、机器交流折叠与返工版本链

| 场景 | API / 方法 | 精确行为与返回值 |
|---|---|---|
| **第二 Agent / Runner 离线** | `createControlledHandoff`（`target_agent_online: false` 或 `host.isAgentOnline` 返 `false`） | 立即返 **`409 TARGET_AGENT_OFFLINE`**（`retryable: true`），**不创建虚假运行中子尝试**；上线后可用同一 `idempotency_key` 安全重试 |
| **拒绝交接** | `rejectControlledHandoff` | 状态转为 `rejected`，记录 `rejection_reason`，不产出任何交付版本 |
| **机器交流折叠** | `completeControlledHandoff` → `collapseMachineChatter` | 将多轮 `thought` / `tool_call` / `handoff_ping` 折叠为 `machine_trace_summary`（`collapsed_by_default: true`，并自动脱敏密钥与宿主路径），主会话仅展示简明 `thread_card_summary` |
| **已交付与验收分离** | `completeControlledHandoff` vs `confirmHandoffOutcome` | Agent B 完成后仅设为 `status: "delivered"`, `human_accepted: false`, `outcome_confirmed: false`；拒绝 Bot 自评（`403`）；仅人类调用 `confirmHandoffOutcome` 后 `human_accepted` 与 `outcome_confirmed` 才置 `true`，且成果仍保持 `visibility: "private"` |
| **成果返工版本化** | `requestHandoffRework` | 生成可追溯新版本（`v1 -> v2 -> v3`，记录 `parent_version_id` 与 `rework_reason`），原交接转 `rework_requested` 且 `human_accepted = false`，并**自动作废绑定旧版本的全部 `active` 扩展批准** |

---

## 5. Wave 4 路由挂载接口草案（供集成人对接）

本模块已保持零循环依赖，Wave 4 仅需在 `PlatformStore` 初始化 `new GovernanceAndSharingService(this.db, { runInTransaction, host })` 并在 `platform-routes.ts` 暴露：
- `POST /v1/platform/handoffs/artifacts` → `registerArtifactVersion`
- `POST /v1/platform/handoffs/approvals` → `issueHumanHandoffApproval`
- `POST /v1/platform/handoffs` → `createControlledHandoff`
- `POST /v1/platform/handoffs/:id/reject` → `rejectControlledHandoff`
- `POST /v1/platform/handoffs/:id/complete` → `completeControlledHandoff`
- `POST /v1/platform/handoffs/:id/confirm` → `confirmHandoffOutcome`
- `POST /v1/platform/handoffs/:id/rework` → `requestHandoffRework`
- `GET /v1/platform/tasks/:taskId/handoffs` → `listTaskHandoffs`
