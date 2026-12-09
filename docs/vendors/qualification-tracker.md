# BotCamp 五大目标连接器与国产办公 Agent 准入追踪台账（Step G0-06）

> **统计与合规准则（PRD 第 10、11、12 章）**：
> 1. 严格区分 **外部厂商资格申请等待耗时** 与 **内部工程适配研发工时**。
> 2. 未取得合法测试账号并完成真实授权任务闭环前，连接器状态强制锁定为 `pending_qualification`（对外显示“待授权验证 / 暂不可接入”，API 层拦截真实派单返回 `403 CONNECTOR_NOT_VERIFIED`）。
> 3. **严禁**将纯大模型 Chat API 包装冒充为办公 Agent 接入；云端模式与桌面远控模式独立核验能力矩阵。

| 目标产品 | 内部扩展 ID | 运行模式 | 当前研发状态 | 证据等级 | 外部阻塞项（独立计时） | 内部已完成工程项 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Codex** | `oar-codex-local` | `local_runner` | 宿主安全封装已就绪 | `mock_passed` / `probed` | 兼容运行环境与真实账号会话续接闭环实测 | 强制 `nativePermissions: "inherit"` 拦截器、缺失会话禁静默新建、断流 `outcome_unknown` |
| **Claude Code** | `oar-claude-local` | `local_runner` | 宿主安全封装已就绪 | `mock_passed` / `probed` | 登录态下真实工具与最小任务闭环实测 | 强制 `dontAsk` 受控模式、禁 `userQuestions: host` 冲突组合、错误标记双检 |
| **千问办公（云端）** | `qwen-office-cloud` | `cloud_worker` | 契约骨架与超时对账通过 | `declared` (`pending_qualification`) | 官方用户应用资格与匹配 OAuth Scopes 审批 | 零假本机 CLI 依赖、504 超时 `outcome_unknown` 幂等查询接续、401 安全刷新 |
| **千问办公（桌面）** | `qwen-office-desktop` | `desktop_remote` | 独立能力配置骨架通过 | `declared` (`pending_qualification`) | 桌面远控权限与在线设备测试账号 | 独立桌面在线状态校验、禁止直接复制云端取消/产物开关 |
| **WorkBuddy** | `workbuddy-cloud` | `cloud_worker` | 契约骨架与准入拦截就绪 | `declared` (`pending_qualification`) | 通用软件平台合作资格与任务权限（不用积分应用替代） | OAuth/OpenAPI 传输封装、两段式取消待确认状态、临时产物受控导入契约 |
| **豆包工作** | `doubao-work-cloud` | `cloud_worker` | 契约骨架与准入拦截就绪 | `declared` (`pending_qualification`) | 完整远程调度执行接口字典与平台级 Token 资格 | 状态快照防伪造（`is_coarse_snapshot: true`）、未获资格硬阻断守卫 |
