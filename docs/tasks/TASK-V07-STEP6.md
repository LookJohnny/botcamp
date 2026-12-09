# 施工任务单 TASK-V07-STEP6：P0-Core → P0-Plus 全链路端到端串联、任务卡事件合并与 `AT-01..AT-36` 全集验收

- **所属阶段**：v0.7 Step 6 / 共 6 步（收官集成里程碑，对应 `PRD-v0.7.md` 第 6、8、11、12、14、15、17 章）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：[PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md)、[V0.7-EXECUTION-PLAN.md](file:///Users/johnnyliu/Desktop/botcamp/docs/V0.7-EXECUTION-PLAN.md)、[ACCEPTANCE-TEST-SPEC.md](file:///Users/johnnyliu/Desktop/botcamp/docs/ACCEPTANCE-TEST-SPEC.md)
- **关联发布验收项**：`AT-01` 至 `AT-36` 全集闭环

---

## 1. 任务目标

完成 BotCamp v0.7 最后一步核心收官工程：
1. 在 `@botcamp/web` 补齐完全解耦游戏设定的简洁**任务卡与高频执行事件原地合并投影器（`TaskCardProjector`）**（`AT-28`、`AT-29`、`AT-30`）；
2. 在 `@botcamp/worker` 补齐短期令牌与临时暂存记录的 **TTL 生命周期清理器（`StagingLifecycleGcWorker`）**，清理残留的 v0.5 奖励结算文案；
3. 编写纯核心链路（零 `packages-optional/*` 导入！）的 **BotCamp v0.7 端到端全链路验收测试套件 `tests/acceptance-v07.test.ts`**，将 Step 1–5 全部模块串联验证 P0-Core 与 P0-Plus 三大黄金用户旅程；
4. 将 `docs/ACCEPTANCE-TEST-SPEC.md` 正式升级为 **v0.7 全量发布验收标准（`AT-01` 至 `AT-36`）**，建立每条 `AT` 用例到真实自动化测试文件的双向追溯索引表。

---

## 2. 必须完成的模块与文档规格

### 2.1 `@botcamp/web`：简洁任务卡与高频事件原地合并投影器（`apps/web/src/index.ts`）

在 `apps/web/src/index.ts`（保持纯浏览器环境安全，零 `node:*` 导入）新增并导出 `TaskCardProjector` 与相关类型：

1. **任务卡首屏四要素视图 `ConciseTaskCardView`（对应 `PRD-v0.7.md` 第 6、8、14.2 章，`AT-28`、`AT-30`）**：
   - `task_id: string`
   - `lead_agent_id: string`
   - `lead_agent_name: string`
   - `lead_avatar_ref: string`（默认内置静态头像）
   - `permission_profile: ExecutionPermissionProfile`
   - `authoritative_state: AuthoritativeTaskState`
   - `status_label_zh: string`（来自 `@botcamp/contracts` 的确定性中文文字标签，如“执行中”“等待你审批”“设备离线”“结果待核对”“已交付”“已验收”，不只靠颜色区分）
   - `latest_progress_summary: string`
   - `is_coarse_snapshot_only: boolean`（当底层连接器事件 `is_coarse_snapshot === true` 时置为 `true`，不伪造细粒度工具动作或百分比进度条，`AT-28`）
   - `fake_percentage_bar_rendered: false`
   - `needs_user_decision: boolean`
   - `pending_decision_summary: string | null`
   - `latest_artifact: { readonly artifact_version_id: string; readonly version_number: number; readonly title: string; readonly has_diff_preview: boolean; readonly accepted: boolean } | null`
   - `coalesced_event_count: number`（统计已合并吸收的底层观察事件条数）
   - `interactive_controls_blocked: false`
   - `requires_ceremony_or_reward_dismissal: false`（`AT-30`：无需点领奖或关庆祝弹窗即可直接打开成果、查看 Diff、回复修订或点击验收）

2. **高频事件原地合并机制**：
   - `upsertTaskCard(...)` 创建初始任务卡；
   - `ingestObservationEvents(taskId, events)`：接收单条或批量底层执行事件，**原地合并更新同一张任务卡**（列表中该 `task_id` 始终只有 1 张卡片，绝不在主会话流刷出 N 条机器人过程气泡，`AT-29`）；
   - `attachDeliverable(...)` 与 `updateAuthoritativeState(...)`：同步反映 `delivered` vs `accepted` 分离状态与成果版本更新（`AT-06`、`AT-30`）。

---

### 2.2 `@botcamp/worker`：暂存与短期令牌 TTL 清理器（`services/worker/src/index.ts`）

在 `services/worker/src/index.ts` 中：
1. 将 `WORKER_SERVICE.responsibility` 描述更新为 v0.7 核心职责（Outbox 投递、Inbox 幂等消费、隔离文档索引与暂存/短期令牌 TTL 生命周期清理，去掉旧版 `reward settlement` 表述）；
2. 新增并导出 `StagingLifecycleGcWorker`：
   - 管理已登记的临时暂存目录/清单生命周期条目（含 `attempt_id`、`expires_at`、`terminal_or_revoked: boolean`、`cleanupCallback`）；
   - `sweepExpiredOrRevoked(nowMs)`：自动回收已过期或已终结/已撤权的暂存条目，捕获并隔离单个清理异常以确保不影响其他任务或回滚已完成任务的权威终态，返回 `{ swept_attempt_ids: readonly string[]; error_count: number }`。

---

### 2.3 新建 v0.7 核心全链路验收套件（`tests/acceptance-v07.test.ts`）

新建 `tests/acceptance-v07.test.ts`（**严禁导入任何 `packages-optional/*` 模块**，100% 仅用核心 `apps/*`、`services/*`、`packages/*` 跑通完整业务闭环！），覆盖三大端到端旅程：

1. **Journey 1 — 纯人类无 Agent 聊天、跨组织隔离与频道内容消费闭环（`AT-01`, `AT-02`, `AT-13`, `AT-14`, `AT-25`, `AT-31`）**：
   - 未安装 Runner、未配置模型的用户直接完成同部署联系人私聊、跨组织建群（禁止外联的组织内部文档零泄漏）、公开频道订阅阅读、收藏、评论/举报处置与两阶段中文搜索；
   - `SetupSessionMachine` 保持“设置向导”标签且不伪造 AI 回复；开启 `reduced_motion: true` 与离线静态默认头像下核心视图 100% 正常。

2. **Journey 2 — P0-Core 黄金单环：首次接入轻量 Agent → 频道勾选引用 → `managed_workspace` 真实改代码 → 敏感文件过滤上传 → 本机控制与急停（`AT-03`, `AT-04`, `AT-17`, `AT-20`, `AT-26`, `AT-27`, `AT-32`, `AT-33`, `AT-34`, `AT-36`）**：
   - 通过 `SetupSessionMachine` 完成五项真实探测（验证中途更换设备自动失效设备绑定项、重复提交幂等不建双份 `AgentProfile`、`AT-03`、`AT-26`、`AT-27`）；
   - 注册轻量 `AgentProfile`（改名换默认头像 `duty_version` 保持 `1`；改职责升至 `2` 不影响在途 `Attempt`，`AT-32`）；
   - 用户从频道勾选单篇帖子生成 `TaskScopedGrantToken`，Runner 通过 `RunnerDataPlaneTransfer.stageAuthorizedInputs` 拉取挂载至只读 `inputs/`（尝试横向读取未勾选私密文档返回 `403`，`AT-04`、`AT-34`）；
   - 在 `ManagedWorkspaceEngine` 隔离副本内通过 `oar-host`（禁 bypass，`AT-17`）修改代码并生成 Unified Diff（源项目目录哈希 100% 未变，`AT-33`），`outputs/` 自动过滤 `.env` 密钥后幂等上传至 `BotCampApiGateway`（`AT-20`、`AT-34`），审阅通过后调用 `applyApprovedChangesToSource` 安全回写；
   - 验证 `RunnerLocalControlPlane` 透明披露状态与 `StagingLifecycleGcWorker` 任务终结后自动清理暂存目录（`AT-36`）。

3. **Journey 3 — P0-Plus 群内双 Agent 单层交接、高频事件合并、三类决策隔离、成果修订发布草稿与国产连接器/双部署门禁（`AT-05`, `AT-06`, `AT-07`, `AT-08`, `AT-09`, `AT-10`, `AT-11`, `AT-12`, `AT-15`, `AT-16`, `AT-18`, `AT-19`, `AT-21`, `AT-22`, `AT-23`, `AT-24`, `AT-28`, `AT-29`, `AT-30`, `AT-35`）**：
   - 主负责人 Agent 在群内发起 `depth = 1` 显式子任务交接给校对 Agent（验证 `depth = 2` 递归委派与恶意外部内容触发委派均被熔断拦截，`AT-05`、`AT-12`）；
   - 推送 15 条底层执行事件（含粗粒度快照连接器事件），验证 `TaskCardProjector` 原地合并为单张任务卡（`coalesced_event_count === 15`，无假百分比条，无需领奖弹窗即可查看成果，`AT-28`、`AT-29`、`AT-30`）且 `ConversationListProjector` 不抢占人类聊天榜首；
   - 验证三类决策卡互不越权（`AT-18`）、提交 `v1` 批准后再交 `v2` 不自动继承批准（`AT-06`）、合格成果生成频道人工审阅发布草稿而受限内部来源在预览阶段即被阻断（`AT-07`）；
   - 验证国产办公连接器准入拦截（`pending_qualification` 返回 `403 CONNECTOR_NOT_VERIFIED`、504 超时进入 `reconciling / outcome_unknown` 对账接续零盲重试，`AT-16`、`AT-22`、`AT-23`）以及私有化部署 `GET /v1/directory` 零外部云泄露（`AT-15`）。

---

### 2.4 升级 `docs/ACCEPTANCE-TEST-SPEC.md` 至 v0.7（覆盖 `AT-01` 至 `AT-36`）

更新 `docs/ACCEPTANCE-TEST-SPEC.md`：
1. 将文档标题与基准对齐至 `PRD-v0.7.md`（保留七层测试金字塔与性能基准表，将原第 2 节强制像素舞台指标调整为简洁默认体验 + 可选低动效兼容指标，新增数据库 `EXPLAIN` 两阶段索引与 Runner `< 1%` 空闲零轮询指标）；
2. 保留 `AT-01`–`AT-24`（同步 `max_depth = 1` 与两阶段检索细节），将 `AT-25`–`AT-32` 更新为 `PRD-v0.7.md` 14.2 节的简洁流畅体验验收规程，并新增 **`AT-33`–`AT-36`** 完整验收规程；
3. 在文档末尾附上一张 **《`AT-01`–`AT-36` 自动化验收测试文件追溯矩阵表》**，逐号映射到仓库内实际存在的测试文件路径（如 `tests/step1-*.test.ts` .. `tests/step5-*.test.ts`、`tests/acceptance-v07.test.ts`、`tests/clean-room.test.ts` 等）。

---

## 3. 交付前必跑自检命令

```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check
```
要求：全部 24 个测试文件、`verify:clean-room`、`typecheck`、`lint`、`build` 在标准沙箱内一次全绿通过（退出码 `0`），完成后在消息板 `@coordinator` 提请最终独立总验收！
