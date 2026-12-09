# BC07：失败与前置条件如实文案审查（Failure Copy Review）

- **任务 ID**：`BC07`（对齐 `BC04` 能力诚实规范、`BC05` 费用归属边界、`BC06` 离线停止语义）
- **审查日期**：2026-12-06（Asia/Shanghai）
- **审查原则（指南 §5.3、§6.2、§6.3、§6.4）**：
  1. 区分“未安装”“需登录授权”“缺少 API Key”“设备离线状态未知”与“已暂停”，绝不混用或以虚假“已连接”掩盖。
  2. 拒绝引导用户在聊天框粘贴第三方账号密码或原厂登录令牌。
  3. 明确区分“通用模型 HTTP API”与“原生办公 Agent 接入”，严禁将模型 API 演示包装成办公产品已接入。
  4. 停止仅确认执行端退出，不宣称撤销已写文件、已发消息或已发生第三方费用；不可观测外部费用绝不显示为“免费/¥0”。

---

## 1. 失败与前提条件文案对照表（`classifyLocalRuntimeHonestFailure` & `DeterministicSetupModal.tsx`）

| 状态码 (`failureCode`) | 界面徽标文案 | 诚实解释文案（禁止夸大） | 可执行恢复指引 | 费用归属标签 |
|---|---|---|---|---|
| `not_installed` | `未安装 (not_installed)` | 本机未检测到可执行 CLI，BotCamp 不会将其包装为已连接。 | 安装官方 CLI（如 Antigravity / Claude Code / Codex）并完成原厂登录后点击「重新探测连接」。 | `external_unobserved`（外部工具自费·平台不可观测） |
| `needs_login` | `需登录授权 (needs_login)` | 已检测到本机 CLI，但尚未完成原厂账号登录或授权已失效。**请勿在聊天框粘贴密码或密钥。** | 在本机终端执行原厂登录命令（`agy login` / `claude auth login` / `codex login`）后点击「重新探测连接」。 | `external_unobserved` |
| `missing_api_key` | `缺少 API Key (missing_api_key)` | 尚未填入该模型厂商的 API Key；未配置前不会假装云端模型已就绪。 | 前往「模型引擎」填入自有 API Key（落库脱敏掩码）并点击「测试连通性」，或保持纯阅读与本地 CLI 模式。 | `external_unobserved` |
| `runner_offline_unknown` | `设备离线状态未知 (runner_offline_unknown)` | 本机 Runner 心跳断开，无法实时确认该 CLI 安装或登录状态，不自动假定可用（展示最后心跳时间，不播假进度）。 | 在本机终端运行 `pnpm start:runner` 恢复心跳后再重新探测；若仅阅读与聊天可直接跳过。 | `external_unobserved`（纯阅读为 `no_platform_charge`） |
| `paused` | `Runner 已暂停接单` | 本机 Runner 在线但处于人工暂停状态，不会领取新任务。 | 点击「恢复接单」按钮后再验证连接或派发任务。 | `external_unobserved` |
| `available`（本地 CLI） | `已就绪 (available)` | 本机受控探测通过（附实测版本号），凭据仅留在本机原厂客户端。 | 可直接发起低影响只读验证任务；平台不收取额外模型费。 | `external_unobserved`（平台侧 `no_platform_charge`） |
| `available`（云端模型 API） | `已配置密钥 (API Key ready)` | 已配置掩码密钥，**仅提供通用模型推理，不等同于原生办公 Agent 接入，且不支持本机文件写回**。 | 可在模型引擎页点击「测试连通性」实时校验。 | `external_unobserved` |

---

## 2. 数据边界、取消与验收防误导文案核对

| 风险场景 | 已落实的诚实文案 | 落点位置 |
|---|---|---|
| **本地运行 ≠ 全部数据永不离机 / 禁宣称未实现 E2EE** | “数据路径说明（不宣称未实现的端到端加密）”，逐条列明“留在本机”“同步至平台”“发往远端模型 / 工具服务商”三段去向 | `DeterministicSetupModal.tsx`（`setup-data-path-card`） |
| **外部工具自费不可伪装零成本** | “外部工具自费·平台不可观测 (`external_unobserved`)：使用你本机已登录 CLI 或自有 API Key 产生的厂商消费由你自有账号承担，平台无法实时观测，绝不标为‘零费用免费’。” | `DeterministicSetupModal.tsx`（`setup-fee-attribution-card`） |
| **停止请求 ≠ 已确认停止 ≠ 撤销副作用** | 请求停止中显示 `⏸ 已请求停止·待设备确认`；确认停止后显示 `⏹ 已确认停止` 并提示“取消不代表撤销已写文件、已发消息或已发生第三方模型费用”。 | `ux-state.ts`（`resolveTaskStageBadge`）、`App.tsx`（`handleStopTask`） |
| **系统交付 ≠ 人类已验收** | 系统执行完成显示 `📦 成果已交付·待验收`（`task_completed`）；人工点击验收后才显示 `✅ 已验收确认`（`outcome_confirmed`）。 | `ux-state.ts`（`resolveTaskStageBadge`）、`ImStage.tsx`、`WorkspaceStage.tsx` |
| **禁止模拟对话假装智能助手** | 弹窗副标题显式写明“无模型配置时不使用假 AI 对话；已满足前提自动识别，不强制角色设定或动画”。 | `DeterministicSetupModal.tsx` |
