# BC07：确定性可跳过首次设置向导流程（Onboarding Flow）

- **任务 ID**：`BC07`（首次设置与单 Agent 真实交付 · 前端设置向导部分）
- **版本与日期**：1.0 · 2026-12-06（Asia/Shanghai）
- **对应方法**：`M01`（Working Backwards）、`M03`（微信合理取舍）、`M04`（Microsoft Human–AI Interaction：展示真实能力与限制）、`M06`（Small CLs）
- **配套交付物**：
  - 确定性设置检查向导组件：`apps/web/src/client/components/DeterministicSetupModal.tsx`（`data-testid="deterministic-setup-wizard"`）
  - 评估与断点恢复引擎：`apps/web/src/client/ux-state.ts`（`evaluateSetupChecklist()`、`loadSetupWizardProgress()`、`saveSetupWizardProgress()`）
  - 失败与前提文案审查：`docs/botcamp/BC07/failure-copy-review.md`
  - 首单交付证据与 Wave 4 `E2` 实测槽位：`docs/botcamp/BC07/first-delivery-evidence.md`
  - 自动化验证测试：`tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts`

---

## 1. BC07 前端改进卡（依据指南 §4.1）

1. **问题证据**：既有引导仅停留在 `@guide` 模拟初筛对话与零散的 Runner/模型配置页，缺少一个确定性、可一键跳过、可断点恢复且能自动识别已满足前提的首次接入检查向导；未配模型前容易让用户混淆“内置规则引导”与“已具备真实可执行 Agent”。
2. **用户结果**：已有合法本机 CLI（如已登录的 Antigravity）或云端模型 API Key 的用户，打开向导即可自动跳过已满足步骤、清晰核对数据路径与费用归属，并直达首个低影响只读验证任务；尚无账号或不想配 Agent 的用户可一键跳过进入纯阅读与聊天，绝不被困在配置墙内。
3. **最小改动**：新增独立弹窗组件 `DeterministicSetupModal.tsx` 及纯函数评估器 `evaluateSetupChecklist()`，接入四个自然入口（左侧栏 `open-setup-wizard-btn`、Runner 控制中心弹窗、`ai_engines` 设置页、`@guide` 新手卡片），进度持久化在 `window.sessionStorage`（`bc_setup_wizard_step_v1`）。
4. **验收证据**：`tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` Test #5（覆盖自动跳过已满足前提、离线/未安装/未登录/缺 Key 诚实分级、`bc_setup_wizard_step_v1` 断点恢复与费用/数据边界锚点，`E1`）；真实单 Agent 端到端交付由 Wave 4 在 `first-delivery-evidence.md` 补录 `E2` 实测记录。
5. **风险与恢复**：纯前端弹窗与标签页会话存储，零服务端写入、零费用产生；关闭弹窗或点击「跳过设置，直接阅读与聊天」即可立即退出，随时可从左侧栏恢复。
6. **范围限制**：本前端交付提供 `E1` 确定性状态机与异常流程验证；真实单 Agent 首次交付证据（`E2`）待 Wave 4 Live Runner 实测补齐，真实外部用户试用观察（`E3`）当前为 `not_performed / blocked`。

---

## 2. 四步确定性设置流程（零假 AI 对话、可跳过、可恢复）

```mermaid
flowchart TD
    Entry["入口：左侧栏 / Runner 控制中心 / 模型引擎设置 / @guide 卡片"] --> Restore["读取 sessionStorage: bc_setup_wizard_step_v1"]
    Restore --> AutoEval["实时评估 runnerStatus + aiProviders（不靠手点覆盖探针）"]
    AutoEval --> S1["Step 1：设备连通性检查<br/>(Runner 在线自动标为 ✓ 已自动满足)"]
    S1 --> S2["Step 2：工具与账号核验<br/>(如 oar-antigravity-local=available 自动标为 ✓ 已自动满足)"]
    S2 --> S3["Step 3：数据路径与费用归属确认<br/>(留本机 / 同步平台 / 发往远端；no_platform_charge / external_unobserved / platform_metered)"]
    S3 --> S4["Step 4：发起首个低影响验证任务<br/>(预填只读自检任务，交付后由人类手动验收)"]
    Entry -.->|"随时一键跳过（skip-setup-wizard-btn）"| Skip["直接进入阅读与聊天（零阻断）"]
```

---

## 3. 核心确定性与防误导不变量

| 规范要求（指南 §5.3 / §6.2 / Backlog `BC07`） | 前端实现机制 | 验证方式 |
|---|---|---|
| **无模型时使用确定性设置向导，不假装已有可执行智能助手** | 弹窗标题与副标题显式声明“确定性接入检查向导（非模拟对话）”；无已通过真实探针的通道时，Step 4 阻断发起任务并如实提示缺失前提 | `DeterministicSetupModal.tsx` + Test #5 (`E1`) |
| **已满足前提被自动识别并跳过，不强制生成角色或看完动画** | `evaluateSetupChecklist()` 读取 `runnerStatus` 与 `aiProviders`：当 `runner_online && !paused` 时自动满足 Step 1；当任意本机 CLI 处于 `available && authenticated && model_ready`（如 `oar-antigravity-local`）或存在 `has_api_key` 云端通道时自动满足 Step 2，并把初始推荐步骤直接定位至 `data_and_fee_boundary` | `ux-state.ts` + Test #5 (`E1`) |
| **退出后断点恢复；点击“已完成”绝不替代实际连接检查** | 当前步骤、选中工具、跳过标记与边界确认状态实时写入 `window.sessionStorage["bc_setup_wizard_step_v1"]`，关闭重开精准恢复；Step 1/2 无“手动勾选完成”按钮，仅提供真实 `🔄 立即重新探测连接`（`setup-reprobe-btn`）触发服务端刷新与 Runner `reprobe` | `DeterministicSetupModal.tsx` + Test #5 (`E1`) |
| **一键跳过不锁死无 Agent 用户** | 弹窗底部常驻 `data-testid="skip-setup-wizard-btn"`（`跳过设置，直接阅读与聊天`），随时一键退出并保留阅读、聊天、收藏与搜索全能力 | `DeterministicSetupModal.tsx` + `App.tsx` |
| **明确数据路径且不宣称未实现的端到端加密** | Step 3 展示 `setup-data-path-card`，逐项列清：① 留在本机（原厂 CLI 凭据、控制面令牌、未选中源目录及 `.env`/私钥过滤）；② 同步至平台（消息、任务账本、显式上传附件与 `ArtifactVersion`）；③ 发往远端模型/工具（任务提示词、必要上下文、短期令牌挂载输入） | `DeterministicSetupModal.tsx` |
| **明确费用归属，不可观测外部自费绝不标为零** | Step 3 展示 `setup-fee-attribution-card`，并列说明 `no_platform_charge`（无平台收费）、`external_unobserved`（外部工具自费·平台不可观测，绝不显示为零费用）与 `platform_metered`（平台计量额度，严禁运行/重试途中静默切至团队账户） | `DeterministicSetupModal.tsx` + Test #5 (`E1`) |
