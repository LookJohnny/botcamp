# BC09：成果分享与邀请协作增长循环指标口径（Growth Loop Metrics）

- **任务 ID**：`BC09`（依赖对齐：`BC02` 指标契约 + 指南 §7.2、§8.4）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **证据范围**：
  - **`E0`（分步漏斗定义、分母、去重、排除项与反虚增护栏）**：已完成
  - **`E1`（`recordShareInteraction` 与 `getShareGrowthLoopMetrics` 隔离计算验证）**：已通过（见 `tests/bc08-bc09-handoff-and-governance.test.ts` Test #6）
  - **`E3`（真实外部用户传播与协作观察数据）**：**尚未采集（`blocked_external` — 缺获授权外部协作者与公开发布授权）**

---

## 1. 增长循环假设与分步独立测量原则（指南 §8.4）

待验证的候选增长路径（**每一步必须独立测量，绝不能因上线分享按钮或产生单次链接点击就宣称“网络效应已成立”**）：

> `用户获得确认成果（BC07/BC08）` → `人类显式选择分享（share_created）` → `外部读者打开查看（share_opened）` → `收藏或模板复用（share_saved / template_reused）` → `另一名真实外部人类完成实质协作（effective_guest_collaboration）` → `后续复访（BC12）` → `因资源/团队治理需要真实付费（BC13）`

---

## 2. 事件契约与分步指标卡片（对接 `bc_share_access_logs` 与 `BC02`）

| 步骤 | 事件名称（`bc_share_access_logs.event_type`） | 对应 `BC02` 遥测事件 | 严格定义与分母 | 去重与排除规则 |
|---|---|---|---|---|
| **Step 0：显式分享发起** | `bc_controlled_shares` 新增行（`explicit_human_publish = 1`） | `share.created` | 观察窗内由真实人类显式创建的去重分享批次数（排除自动/合成测试） | 按 `share_id` 去重；区分 `invited_viewer` / `space_members` / `public_read` 三类范围 |
| **Step 1：分享被打开（浅层曝光）** | `share_opened` | `share.opened` | 独立记录 `share_opened_count` 与 `distinct_openers`；**仅作触达信号，严禁计入有效协作** | `UNIQUE(share_id, event_type, logical_dedup_key)` 去重；排除发布者本人（`is_self_action = 1`）、合成测试、内部 QA 与 Bot |
| **Step 2：成果收藏** | `share_saved` | `content.saved` | 外部非发布者人类主动收藏该分享成果的次数与去重人数（`distinct_savers`） | 同上去重与排除规则；与纯点击分开报告 |
| **Step 3：去凭证模板复用** | `template_reused` | `content.reused` | 外部人类基于 `exportSanitizedTemplate` 在自有账号/空间下实际实例化运行草稿的次数与去重人数（`distinct_reusers`） | 同上；仅复制文本不等于实例化复用，复用必须经 `instantiateSanitizedTemplateForReuser` |
| **Step 4：有效外部邀请协作（核心验证信号）** | `effective_guest_collaboration` | `invite.collaboration_completed` | 仅当 `actor_kind = "human"`、`actor_id !== publisher_actor_id`、`is_synthetic = false`、`is_internal = false`，且 `collaboration_action` ∈ `{"comment_after_view", "handoff_accepted", "artifact_review", "template_delivery"}` 时计入 | 拒绝将 `raw_link_click`、纯注册、发布者自评、Bot 自动回复或测试脚本写入或计入分子；被剔除事件显式列于 `excluded_self_actions` / `excluded_synthetic_events` / `excluded_internal_events` / `excluded_bot_events` |

---

## 3. 代码级反虚增不变量（`getShareGrowthLoopMetrics`）

1. **环境默认隔离**：默认仅统计 `environments = ["self_hosted", "saas_prod"]`，`test` / `sandbox` / `local_dev` 事件默认归入 `excluded_synthetic_events`，防止本地开发与 CI 自动化测试污染真实经营看板。
2. **四类剔除明示**：指标输出强制同时返回：
   - `excluded_self_actions`（发布者本人自开/自评/自复用）
   - `excluded_synthetic_events`（`is_synthetic = true` 或非生产环境）
   - `excluded_internal_events`（`is_internal = true` 内部账号）
   - `excluded_bot_events`（`actor_kind = "bot" | "system"`）
3. **禁止过早宣告网络效应**：`ShareGrowthLoopMetricsView.network_effect_proven` 在本层硬编码为 `false`，并附固定诚实声明 `honesty_notice`，提醒决策者仅当完成 `BC12` / `BC13` 获授权的真实外部多轮试用与复访观察后，方可人工复盘评估传播效率。

---

## 4. 当前真实数据状态与下一阶段观察前置条件（`E3`）

| 指标项 | 当前 `saas_prod` / `self_hosted` 真实观测值 | 当前隔离测试（`E1`）验证结果 |
|---|---|---|
| 真实外部 `shares_created` | `0`（尚未开启外部试点发布） | 已在 Test #5–#6 验证逻辑与去重 |
| 真实外部 `distinct_openers` | `0`（`E3` 未执行） | 已在 Test #6 验证重放去重与自操作隔离 |
| 真实外部 `distinct_savers` / `distinct_reusers` | `0`（`E3` 未执行） | 已在 Test #6–#7 验证 |
| 真实外部 `effective_guest_collaborations` | `0`（`E3` 未执行） | 已在 Test #6 验证仅非合成异人真实动作入分子 |
| `network_effect_proven` | **`false`（未证明）** | 恒为 `false` |

### 启动 `E3` 真实传播观察的必要前置条件

1. 完成 Wave 4 路由与前端分享/模板 UI 挂载，并通过 `BC11` 权限/公开检索/分发预算发布演练；
2. 取得产品负责人明确授权以及受试用户的知情同意与脱敏可分享材料；
3. 按 `BC12` 实验纪律预先写明观察对象规模、时间窗（如分享后 7 天内有效协作率）、反证与终止条件（发生私有外泄或异常公共分发成本时立即停止并保留证据）。
