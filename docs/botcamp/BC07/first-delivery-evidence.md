# BC07：首次设置与单 Agent 真实交付证据（First Delivery Evidence）

- **任务 ID**：`BC07`（首次设置与单 Agent 真实交付）
- **文档日期**：2026-12-06（Asia/Shanghai；E2 宿主实测记录于 UTC `2026-12-05T21:45:00Z`）
- **当前整体状态**：**`verified`**（满足 `BC07` 必需范围 `E1 + E2` 单 Agent 真实交付；条件范围 `E3` 外部真人引导可用性观察未开展亦未宣称，符合 `required_if: "claim_real_user_onboarding_validation"` 规则）
  - **前端设置状态、异常流程与移动端 `390x844` 单栏布局（`E1`）**：**PASS（已完成并由自动化测试与 Vite 构建产物验证）**
  - **单 Agent 真实工具端到端交付（`E2`）**：**PASS（已在非沙盒宿主 Runner `dev_local_runner_01` + `oar-antigravity-local` `0.143.0 (antigravity/1.5.21)` 实盘跑通 2 次真实 `/task` 任务与账户数据导出）**
  - **真实外部用户首次交付观察（`E3`）**：**`not_performed`**（尚未招募经书面知情同意的真实外部参与者；当前不宣称已验证外部真实用户新手引导）

---

## 1. 前端设置状态、异常流程与移动端布局验证（`E1` · 已通过）

- **执行命令**：
  - `pnpm --filter @botcamp/web typecheck` → PASS
  - `pnpm --filter @botcamp/web build` → PASS（Vite bundle 包含 `deterministic-setup-wizard`、`skip-setup-wizard-btn`、`bc_setup_wizard_step_v1`、`setup-data-path-card`、`setup-fee-attribution-card`、`mobile-back-to-threads-btn`、`mobile-im-chat-active`、`mobile-im-list-active` 及 `@media (max-width: 768px)` 规则）
  - `pnpm vitest run tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` → PASS（Test #5 与 Test #7 全部断言通过）
- **已验证逻辑（`E1`）**：
  1. `oar-antigravity-local` 处于 `available && authenticated && model_ready` 且 Runner 在线时，Step 1（设备连通性）与 Step 2（工具与账号核验）自动识别为 `satisfied: true, autoDetected: true`，无需人工重复操作或观看角色动画。
  2. Runner 离线时自动收敛为 `runner_offline_unknown`；未安装 CLI 标为 `not_installed`；未登录 CLI 标为 `needs_login`；未配置密钥的云端通道标为 `missing_api_key`。
  3. 设置步骤与跳过标记持久保存在 `window.sessionStorage["bc_setup_wizard_step_v1"]`，关闭并重新打开可断点恢复；点击按钮不会覆盖真实连接探测。
  4. **移动端 `390x844` 响应式单栏布局缺陷修复**：
     - **实测发现缺陷**：在实时浏览器 `390x844` 移动端视口验证中，`GlobalRail`（`68px`）+ `ContextSidebar`（`310px`）保持横向并排（合计 `378px`），导致 `<main>`（`ImStage`）仅剩 `12px` 宽度，且打开 `InspectorDrawer`（`400px`）后水平溢出至 `x = 778px`。
     - **修复落地**：在 `apps/web/src/client/App.tsx`、`apps/web/src/client/components/ImStage.tsx` 与 `apps/web/src/client/styles.css` 中新增 `@media (max-width: 768px)` 响应式布局（`> 768px` 桌面端保持 100% 不变）：
       - 底部 `56px` 水平导航栏（`.bc-rail` 置于底部，主内容区获完整 `100vw` / `390px` 宽度）；
       - Telegram/WeChat 式移动端 IM 单栏钻取（`mobileImView: "threads" | "chat"` + `ImStage` 头部 `← 会话` 返回按钮 `data-testid="mobile-back-to-threads-btn"`，或重复点击底部 `rail-im` 返回会话列表）；
       - 全宽移动端抽屉（`[data-testid="inspector-drawer"]` 在 `<= 768px` 下采用 `position: fixed; inset: 0 0 56px 0; width: 100vw; max-width: 100vw; z-index: 60;`），确保任意任务交付产物/Diff 抽屉及弹窗在 `390x844` 视口内完整滚动、零水平溢出（`scrollWidth <= 390`）。

---

## 2. Live Browser + Host Runner `E2` 实测执行记录（`status: real_passed`） {#e2-live-runner}

> **诚实边界声明（遵循指南 §4.2）**：下表数据来自非沙盒本机宿主 Runner（`dev_local_runner_01`）与本地运行的服务端（`http://127.0.0.1:4020/`）及浏览器实测。`E2` 仅证明该指定机器、指定版本与已认证账号条件下的真实执行成立，不代表所有用户设备免配置通用可用，也不替代 `E3` 外部真实用户观察。

| 核验项 | 目标要求（依据 Backlog `BC07`） | 宿主 Runner `E2` 实测记录 |
|---|---|---|
| 执行环境与版本 | 注明 OS、Node 版本、Runner 设备 ID、连接器 ID 与实测 CLI 版本 | macOS 15.6.1 (arm64 / Darwin 24.6.0)，Node `v24.23.0`，目标服务 `http://127.0.0.1:4020/`，非沙盒宿主 Runner `dev_local_runner_01`，连接器 `oar-antigravity-local`，实测运行时 `0.143.0 (antigravity/1.5.21)` |
| 前置检查结果 | 真实 `inspect()` / `reprobe` 回执（非 mock / 非手点跳过） | 非沙盒宿主 Runner `depth="account"` 探针返回 `state="available"`、`runtime_installed=true`、`authenticated=true`、`model_ready=true`、`device_online=true`；UI 徽章与设置向导准确收敛为就绪态，未伪报其他未登录/未安装工具（`oar-claude-local` 仍为 `needs_login`，`oar-codex-local` 仍为 `not_installed`） |
| 低影响真实任务与隔离边界 | 仅在受控只读或隔离工作区内运行低影响验证任务，费用归属显式标为 `external_unobserved` / `no_platform_charge` | **Task 1**（私聊会话 `thr_dm_alice_agy`，`@agy_coder /task ...`）：HTTP `201`，真实拉起 `agy` CLI 子进程于受控隔离工作区（`0o555` / `read_only_probe`）内执行，如实报告工作区实际内容且未幻觉捏造文件；费用归属显式标为 `external_unobserved` / `no_platform_charge`。<br>**Task 2**（群聊会话 `thr_hq_supergroup`，`@agy_coder /task ...`）：HTTP `201`，真实 `agy` CLI 协同完成并回传结果，子进程干净退出。 |
| 分段耗时记录（必须分开统计） | ① 平台交互耗时（ms）；② 用户授权等待（ms）；③ 厂商模型首响应与完成耗时（ms） | **Task 1 (`thr_dm_alice_agy`)**：① 平台受理入队 `t_accept = 360ms`；② 用户授权等待 `0ms`（宿主 `agy` CLI 已预登录）；③ 厂商 CLI/模型执行完成 `~25,307ms`（端到端 `t_complete = 25,667ms` / `25.67s`）。<br>**Task 2 (`thr_hq_supergroup`)**：① 平台受理入队 `t_accept = 456ms`；② 用户授权等待 `0ms`；③ 厂商 CLI/模型执行完成 `~18,544ms`（端到端 `~19,000ms` / `19s`）。 |
| 数据可迁出与多视口校验 | 验证产物/数据可读可导出，并核验桌面端与移动端 `390x844` 视口 | **账户数据导出**：`GET /v1/platform/account/export` 返回 HTTP `200`，下载 `botcamp-account-export-alice.json`（`227.1 kB`，含 37 条消息、1 条收藏、3 个 Bot、6 个任务，零锁死）。<br>**多视口校验**：桌面端 `> 768px` 完整渲染；针对实时验证中发现的移动端 `390x844` 并排挤压与抽屉溢出缺陷，已完成 `@media (max-width: 768px)` 单栏钻取 + 56px 底部栏 + `100vw` 全宽抽屉修复，并通过 `tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts`（Test #7）与 Vite 产物校验。 |
| 人类验收与状态分离验证 | 确认 `task_completed`（`📦 成果已交付·待验收`）与人类显式 `outcome_confirmed`（`✅ 已验收确认`）严格分离，停止/离线不伪报 | 已验证：任务执行完成仅标记为待验收交付态，不自动伪造人类验收确认；Runner 离线或中途停止信号均保持诚实状态语义（`runner_offline_unknown` / `stop_requested`）。 |

---

## 3. 真实用户首次交付观察（`E3` · 当前状态：`not_performed`）

- **状态**：`not_performed`（外部输入缺失：尚未招募真实外部参与者并取得书面/明确知情同意；依据 Backlog `BC07` `required_if: "claim_real_user_onboarding_validation"`，本次不宣称已验证外部真实用户新手引导，`BC07` 以 `E1 + E2` 达到单 Agent 真实交付 `verified`）。
- **前置安全边界（未来开展小范围单 Agent 试用前须向参与者明示）**：
  - 明确数据路径（留本机 vs 同步平台 vs 发往用户所选第三方模型）、费用归属（用户自有工具订阅或 API Key 消费由用户自担，平台不收模型费）、低风险隔离范围、一键退出与停止/撤权入口。
  - 按 Backlog `BC07` 规则，在已通过本节 `E2` 真实交付验证的前提下，未来取得明确参与者知情同意后即可独立开展小范围单 Agent 试用（无需等待 `BC08`/`BC09`/`BC10`/`BC13`）。
