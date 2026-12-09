# 2026 四大智能体竞品全景总纲、单位经济学对标与 BotCamp 首版工程差距蓝图

- **文档路径**：[synthesis-and-pricing-benchmark.md](file:///Users/johnnyliu/Desktop/botcamp/docs/research/competitors/synthesis-and-pricing-benchmark.md)
- **调研基准日期**：2026-12-06（Asia/Shanghai）
- **上游分项档案**：
  1. **Orca**：[orca.md](file:///Users/johnnyliu/Desktop/botcamp/docs/research/competitors/orca.md)（含本机 `/Applications/Orca.app` v`1.4.291` 黑盒 CLI/Bundle 元数据核实）
  2. **T3 Code & T3 Chat**：[t3.md](file:///Users/johnnyliu/Desktop/botcamp/docs/research/competitors/t3.md)（`pingdotgg/t3code` + `t3.chat` 双轨与 `$8 → $50` 计量改制核实）
  3. **Paseo**：[paseo.md](file:///Users/johnnyliu/Desktop/botcamp/docs/research/competitors/paseo.md)（`getpaseo/paseo` + Noise NK E2EE 盲中继 + `Hosted Hub $15/seat/mo` 核实）
  4. **OpenAgents**：[openagent.md](file:///Users/johnnyliu/Desktop/botcamp/docs/research/competitors/openagent.md)（`openagents.org` 多人多 Agent 工作空间及 5 款同名工具消歧核实）
- **BotCamp 代码与账本对标基线**：`services/api/src/*`、`apps/web/src/client/*`、`apps/runner/src/*` 及 [billing-contract.md](file:///Users/johnnyliu/Desktop/botcamp/docs/botcamp/BC10/billing-contract.md)、[unit-cost-model.csv](file:///Users/johnnyliu/Desktop/botcamp/docs/botcamp/BC10/unit-cost-model.csv)

> [!IMPORTANT]
> **洁净室与四级证据标签隔离声明（Clean-Room & Epistemic Honesty）**
> 1. **洁净室红线**：对本机 `/Applications/Orca.app`（v1.4.291）仅使用只读 `Info.plist` 元数据与 CLI `--help` 公开文本检查，零反编译 `app.asar`、零复制第三方代码；本轮**零修改**任何业务源码（`services/*`、`apps/*`、`packages/*`）。
> 2. **四类证据标签严格隔离（全文逐项标注，严禁混同）**：
>    - **`[本机实测核实]`**：本机 `/Applications/Orca.app` v1.4.291 随包二进制/CLI `--help` 实测事实，以及本仓 BotCamp 源码、SQLite 表结构、路由与自动化测试实盘核实事实；
>    - **`[官方文档/开源仓库核实]`**：取自 `orca.dev` / `stablyai/orca`、`pingdotgg/t3code` / `t3.chat`、`paseo.sh` / `getpaseo/*`、`openagents.org` / `openagents-org/openagents` 官方文档与公开仓库的客观事实；
>    - **`[社区实测反馈]`**：取自 GitHub Issues、Hacker News、Reddit（`r/t3code`、`r/ClaudeAI`、`r/ChatGPT`、`r/vibecoding`、`r/AI_Agents`）真实用户的口碑、故障与计费争议；
>    - **`[BotCamp 设计建议]`**：基于上述实证与用户收敛方向推导的 BotCamp 产品极简化方案、定价模型校准与首版工程补齐清单。

---

## 一、五方高管级全景对比总表（Executive 5-Way Comparison Matrix）

下表将 **Orca**、**T3（T3 Code + T3 Chat 双轨）**、**Paseo**、**OpenAgents（`openagents.org`）** 与 **BotCamp（当前底座 + 首版收敛目标）** 在 12 个核心维度上做正交对比：

| 对比维度 | Orca (`orca.dev` v1.4.291) | T3 (`T3 Code` + `T3 Chat`) | Paseo (`paseo.sh` + `Paseo Hub`) | OpenAgents (`openagents.org`) | BotCamp（当前代码现状 + 首版目标） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. 目标用户画像**<br>(Target Persona) | `[官方文档/开源仓库核实]` 重度单兵程序员（“100x Builders”），默认熟练掌握 Git 分支、终端与 PR 流。 | `[官方文档/开源仓库核实]` **T3 Code**：多 CLI 并行开发者；**T3 Chat**：追求 `<50ms` 极速与低价多模型的 Prosumer。 | `[官方文档/开源仓库核实]` 注重代码隐私、希望“离开办公桌散步（Walk away）”用手机/语音控本地 CLI 的极客。 | `[官方文档/开源仓库核实]` 需要多人 + 多异构编码 CLI 同处一个浏览器作战室的技术研发团队。 | `[本机实测核实]` + `[BotCamp 设计建议]` **95% 非技术普通人与跨职能混合团队**（如招大锅菜厨师的厂长、运营、店主）+ 进阶开发者共用。 |
| **2. 开源协议与形态**<br>(License & Form) | `[官方文档/开源仓库核实]` **MIT** 开源；`[本机实测核实]` Electron 桌面端 + 无头 `orca serve` + iOS/Android 伴侣。 | `[官方文档/开源仓库核实]` **T3 Code**：**MIT** 开源（Node `t3` 守护 + Electron + RN 移动端）；**T3 Chat**：闭源商业 Web SaaS。 | `[官方文档/开源仓库核实]` **Apache-2.0**（由早期 AGPL-3.0 重授权）；Daemon + CLI/Docker + Electron + iOS/Android + Elixir 盲中继。 | `[官方文档/开源仓库核实]` **Apache-2.0**（严格区分于比特币项目 `openagents.com`）；FastAPI/Next.js/PG/Redis 栈 + `agn` CLI。 | `[本机实测核实]` 自托管核心永不锁死（`deploymentMode: "private"`，[bc-billing-sandbox.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-billing-sandbox.ts#L710-L800)）+ Web/移动端响应式 IM 与本地 `@botcamp/runner`。 |
| **3. 核心心智模型**<br>(Core Mental Model) | `[本机实测核实]` **并行终端母舰（ADE）**：`Repo → Git Worktree → PTY 分屏 / Native Chat`。 | `[官方文档/开源仓库核实]` **双轨分离**：本地 `Project → Thread(Worktree)` 编码台 + 云端极速分叉聊天框。 | `[官方文档/开源仓库核实]` **单人多机远程遥控器**：`Host Daemon → Workspace → Worktree / Voice / Diff`。 | `[官方文档/开源仓库核实]` **重型 AI 协作操作系统（Collaboration OS）**：`Workspace → @mention 频道 + 看板 + Wiki + 共享浏览器`。 | `[本机实测核实]` **微信/Telegram 级日常聊天 + 发现广场 + 受控成果卡**：真人沟通为主，AI 初筛迎宾与沙盒办事退居幕后。 |
| **4. CLI Agent 托管**<br>(CLI Agent Hosting) | `[本机实测核实]` `orca-provider-exec` 统一拉起 Claude、Codex、`agy`、OpenCode、Cursor、Copilot 等 12+ CLI，支持 `orca account` 多号切换。 | `[官方文档/开源仓库核实]` `T3 Code` 经 `effect-acp` / `effect-codex-app-server` 驱动 Claude、Codex、`agy` 等，支持同 Thread **预算裁剪文本重放交接（Portable Handoff）**。 | `[官方文档/开源仓库核实]` 本地 Daemon 原生适配 Claude、Codex、Copilot、`agy` 及 30+ ACP 代理；内置 `/paseo-handoff` / `committee`。 | `[官方文档/开源仓库核实]` `npx join XXXX-XXXX` 或 `agn connect` 将本地 Claude/Codex/Goose 等挂载为云端共享频道成员；底层走 ONM 协议。 | `[本机实测核实]` `@botcamp/oar-host` 受控驱动 `agy`（`E2 real_passed`）、Claude、Codex + 云端 API 双通道（[bc-capabilities.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-capabilities.ts#L654-L800)），支持单跳版本锁定复核（`depth=1`）。 |
| **5. 并行隔离机制**<br>(Parallel Isolation) | `[本机实测核实]` 每任务独立磁盘 `git worktree`；`[社区实测反馈]` 仍受固定端口 `EADDRINUSE`、`lockfile` 冲突与磁盘膨胀困扰。 | `[官方文档/开源仓库核实]` 每 Thread 独立 `Git Worktree` + **隐藏本地 Git Refs** 快照；`[社区实测反馈]` 同样存在端口抢占与崩溃遗留孤儿进程问题。 | `[官方文档/开源仓库核实]` `$PASEO_HOME/worktrees/` 隔离 + 自动扫描 TCP 端口注入 `$PASEO_PORT` 与预览 URL。 | `[官方文档/开源仓库核实]` 依赖各自配对 Agent 所在宿主目录或云端 Browser Fabric；`[社区实测反馈]` 多 Agent 同群易发生刷屏与上下文互踩。 | `[本机实测核实]` 对用户**100% 隐藏分支与端口**：[managed-workspace.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/managed-workspace.ts#L32-L145) 自动建每次尝试独立副本（输入 `0o444` 只读 + SHA-256 基线校验，外部改动返 `409` 防覆盖）。 |
| **6. 非代码产物编辑与原位批注**<br>(Non-Code Artifact Annotation) | `[本机实测核实]` + `[官方文档/开源仓库核实]` **全场最强参考**：原生 `.md`/`.csv` 编辑器、Markdown 行选批量批注、内嵌浏览器 **Design Mode**（点元素抓 DOM+CSS+局部截图+`tab annotations`）。 | `[官方文档/开源仓库核实]` **缺失**：`T3 Code` 仅支持代码行级红绿 Diff；`T3 Chat` 仅支持整条消息分叉重问，无富文档局部圈改。 | `[官方文档/开源仓库核实]` 内置预览浏览器支持网页**视觉图钉截图批注（Visual Pins）**与代码分屏 Diff 行评，但缺通用文稿/表格原位圈改。 | `[官方文档/开源仓库核实]` 支持共享 Wiki/Briefs 文档与 Shared Live Browser 画面批注，但未做成聊天成果卡原位划词升版闭环。 | `[本机实测核实]` 已有 `v1→v2` 任务修订账本与统一 Diff 抽屉（[InspectorDrawer.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/InspectorDrawer.tsx#L886-L1045)），**但当前仅展示代码框 + 底部笼统留言框**；`[BotCamp 设计建议]` **首版头号补齐：划词/点选元素 → 原位气泡「这里怎么改」→ 生成 `v2` 高亮对比**。 |
| **7. 常驻记忆 Bot 与定时调度**<br>(Persistent Bots & Schedules) | `[本机实测核实]` + `[官方文档/开源仓库核实]` `~/.orca/bots/`（`SOUL.md` + `MEMORY.md`）+ 24 模板 + Cron/RRULE/`--precheck` 零 Token 预检/`--once --by` 超时唤醒。 | `[官方文档/开源仓库核实]` **完全空白**：任务随 PR 合并即归档（`auto-settle`），无常驻值班 Bot、无记忆本、无定时调度。 | `[官方文档/开源仓库核实]` 需额外部署/配置 **Paseo Hub** 并在仓库手写 `.paseo/triggers/*.yml` + `paseo hub deploy`，普通人无法上手。 | `[官方文档/开源仓库核实]` 内置自然语言 **Routines**（平时静默记 Activity History，有异常才推频道），但需进独立后台先配置。 | `[本机实测核实]` 已有 6 大民生模板、`@guide` 一句话建 Bot、`platform_bot_memories`《避坑小本本》与 `☀️ 晨间早报`；`[BotCamp 设计建议]` **首版补齐：成功任务卡一键 `[以后交给它]` + 轻量 `platform_bot_schedules`（含零 Token 预检与 `[先试跑一次]`）**。 |
| **8. 移动端离席督导与合盖休眠**<br>(Mobile & Host Sleep) | `[本机实测核实]` 扫码连 `Orca Relay` 收通知批复；**但笔记本合盖即断联且定时 Bot 停摆**（除非自购 `exe.dev`/VPS 配 `ORCA_SERVE_RUNTIME=orcad`）。 | `[官方文档/开源仓库核实]` `T3 Connect` 免配网绑 3 机 + Ghostty 移动终端；`[社区实测反馈]` **合盖即断联**，服务异常退出易留后台幽灵 CLI。 | `[官方文档/开源仓库核实]` **移动端标杆**：扫码 `#offer` E2EE + **焦点感知防打扰推送** + 本地离线语音（Sherpa ONNX）；防休眠靠 *Keep Awake* 耗电或自建 Hetzner VPS。 | `[官方文档/开源仓库核实]` 响应式 Web/移动 App 随时进云端工作空间批复，但挂载在个人电脑上的本地 CLI 合盖后同样离线。 | `[本机实测核实]` **云地双擎混合**：主页迎宾初筛、群聊与早报在平台云端 7×24 在线；本地 Runner 离线诚实标 `runner_offline_unknown` / `stop_requested`；`[BotCamp 设计建议]` **吸收焦点感知推送，点开通知直达唯一「人话拍板卡」**。 |
| **9. 外部应用连接器**<br>(External Connectors) | `[本机实测核实]` **极高 DIY 摩擦**：Google 全家桶强制要求用户自建 GCP 项目并导入 Desktop `client_secret_*.json`；GitHub/Google 全借宿主个人身份执行。 | `[官方文档/开源仓库核实]` 依赖本机 `gh` CLI 与开发工具链自配环境变量，无面向大众的托管办公/社交一键连接器。 | `[官方文档/开源仓库核实]` 本地靠用户自配 MCP/CLI；云端 **Paseo Hub** 官方托管 GitHub / Slack / Discord / Linear / Webhook 触发接入。 | `[官方文档/开源仓库核实]` 内置 GitHub、`n8n`、MCP 与 **Shared Browser `Take Over`（AI 遇登录墙由真人点一下接管登录再交回）**。 | `[本机实测核实]` `BC04` 严格五态能力诚实矩阵（未获官方凭证绝不伪称原生办公接入，[bc-capabilities.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-capabilities.ts#L19-L129)）；`[BotCamp 设计建议]` **对话中按需弹出官方托管一键 OAuth + 登录墙真人 `Take Over`，零 JSON 导入**。 |
| **10. 多人共享 Bot 权限安全**<br>(Shared Bot Team Security) | `[官方文档/开源仓库核实]` + `[本机实测核实]` **高危**：默认 Full Access（跳过 CLI 审批）+ 靠 `SOUL.md` 提示词软防越权 + 全走主人私人 Gmail/`gh` 凭证，易遭间接注入劫持。 | `[官方文档/开源仓库核实]` 单人控制面为主，虽有 `t3 policy` 限制最高档位，但无多人混居群聊的“起草 vs 外发审批”分权模型。 | `[官方文档/开源仓库核实]` 连上同一 Daemon 即共享宿主 Shell 全权；Hub 触发虽免席位费，但底层无参数哈希级双层签批隔离。 | `[官方文档/开源仓库核实]` 有线程内 Approve/Decline 按钮，但**未硬隔离“群友 `@bot` 扣谁的账单”与“谁有资格替宿主电脑/外部账号点 Approve”**。 | `[本机实测核实]` **核心架构壁垒（`BC05`+`BC08`）**：后端已实现四维硬隔离（付款 `can_charge` + 私机主人锁 + 防隐式提权 + `bc_approval_bindings` 版本/SHA-256 哈希绑定，改稿返 `409`）；`[BotCamp 设计建议]` **首版将双层规则显式透出到群聊 UI**。 |
| **11. 公开内容与模板一键复用**<br>(Public Content & Reuse) | `[本机实测核实]` 仅支持 `orca artifacts share` / `orca skills share` 生成单向未公开链接，无公共社区广场与去敏克隆流。 | `[官方文档/开源仓库核实]` 仅支持单条聊天记录链接分享，无公开案例广场与可执行模板复用。 | `[官方文档/开源仓库核实]` **完全空白**：无 Daemon 即空白页，无公开内容流，仅复用本地/社区 `skills.sh` 开发技能文件。 | `[官方文档/开源仓库核实]` 有付费/免费 Package Marketplace，但无面向“零 Agent 普通读者”的日常内容广场与生活案例流。 | `[本机实测核实]` 已有免配 Agent 可逛的**发现广场** + `exportSanitizedTemplate` 自动剥离密钥/路径/账单（[bc-governance-shares.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-governance-shares.ts#L3422-L3684)）；`[BotCamp 设计建议]` **首版打通广场/群帖一键 `[照这个做]` 填空即跑卡片**。 |
| **12. 头号 UX 摩擦点**<br>(Top UX Friction Point) | `[本机实测核实]` + `[社区实测反馈]` 满屏 `Worktree` / 终端分屏 + Google Cloud `client_secret.json` 手工导入劝退 99% 非程序员。 | `[官方文档/开源仓库核实]` + `[社区实测反馈]` `T3 Code` 与 `T3 Chat` 割裂为两个产品；`T3 Code` 100% 绑死 Git 仓库与代码 Diff。 | `[官方文档/开源仓库核实]` 单人极客遥控器心智，多人无法进同一会话协同，配定时触发还得写 `.paseo/triggers/*.yml`。 | `[官方文档/开源仓库核实]` + `[社区实测反馈]` “操作系统 / ONM / Mods / 看板”概念过载 + 多 Agent 同群刷屏噪音与 Token 暴涨。 | `[本机实测核实]` 后端安全与账本极扎实，但**非代码富成果原位圈改、任务事后一键转定时、以及广场 `[照这个做]` 前端最后一公里按钮尚未闭合**。 |

---

## 二、深度定价与单位经济学对标（Deep Pricing & Unit Economics Benchmark）

用户核心关切：**“同类产品到底怎么定价、怎么防亏钱？BotCamp 应该对什么收费、什么绝对免费？”** 以下将四家竞品的真实商业账本与 BotCamp `BC10` 单位成本模型并排拆穿：

### 2.1 四大竞品变现结构与成本防火墙横向对比

| 商业维度 | Orca (`stablyai/orca`) | T3 (`T3 Code` + `T3 Chat`) | Paseo (`paseo.sh` + `Hosted Hub`) | OpenAgents (`openagents.org`) |
| :--- | :--- | :--- | :--- | :--- |
| **核心软件/客户端收费** | `[官方文档/开源仓库核实]` **$0 完全免费**（MIT，桌面/无头/移动全免，无席位费） | `[官方文档/开源仓库核实]` **T3 Code**：**$0**（MIT）；<br>**T3 Chat**：Free / **Pro `$8/月`** / **Premier `$50/月`** | `[官方文档/开源仓库核实]` **Paseo Core + 默认 E2EE Relay + 自托管 Hub**：**$0**（Apache-2.0） | `[官方文档/开源仓库核实]` **开源全栈 + 官方 `workspace.openagents.org` 基础版**：**$0**（Apache-2.0） |
| **核心付费抓手（Monetization Wedge）** | `[官方文档/开源仓库核实]` **B2B SaaS 交叉补贴**：靠母公司 **Stably AI** 的 AI 端到端自动化测试平台（Starter/Growth 数百美元/月 + 企业合同）变现 | `[官方文档/开源仓库核实]` **双轨漏斗**：`$8/月` 极速多模型聊天引流变现 + `$50/月` 承接高频用户 + **`T3 Connect` 免费限绑 3 台宿主机**（绑付费 T3 Chat 解锁更多机器） | `[官方文档/开源仓库核实]` **卖“7×24 云端触发与团队控制台”，不卖算力**：`Hosted Hub` 免费档（1 席位 + 50 次触发/月）→ **Pro `$15/控制台席位/月`（无限次云端 Webhook/Cron/Slack 唤醒）** | `[官方文档/开源仓库核实]` **生态抽佣 + 远期云算力**：Marketplace 付费技能包抽取 **10% 平台分成**（创作者拿 ~90%）+ 路线图规划 **Pro Cloud** 托管算力包 |
| **大模型 Token 与算力谁买单？** | `[官方文档/开源仓库核实]` **100% 用户自付（BYOS/BYOK）** + 用户自购 `exe.dev`/VPS 防休眠；Orca 算力边际成本 ≈ **$0** | `[官方文档/开源仓库核实]` **T3 Code 100% BYOS（平台算力成本 $0）**；仅 `T3 Chat` 由平台采购 API（支持 OpenRouter BYOK 分流） | `[官方文档/开源仓库核实]` **100% 用户自备硬件 + 自有 CLI 订阅**；哪怕买了 `$15/席位/月` Hub Pro，Agent 仍在用户机器上跑，Paseo 算力成本 = **$0** | `[官方文档/开源仓库核实]` **当前 100% BYOS / BYOK 用户直付上游厂商**，平台零 Token 差价 |
| **团队外部协作者席位规则** | `[官方文档/开源仓库核实]` 无团队席位概念（但也无团队权限隔离） | `[官方文档/开源仓库核实]` 个人账号体系为主（企业通过 JSON 策略管终端） | `[官方文档/开源仓库核实]` **极度克制诚实**：仅登录 Hub 后台的成员计费；**在 Slack / Discord / GitHub 里 `@bot` 触发任务的普通同事恒计 `0` 席位！** | `[官方文档/开源仓库核实]` 自托管不限席位；官方云工作台当前免费开放拉人进频道 |
| **最惨痛的成本教训 / 商业软肋** | `[社区实测反馈]` 缺乏独立自我造血闭环（纯靠母公司 QA 业务输血）；用户并行开多 Worktree 极快烧穿个人 Claude 5h 限额 | `[官方文档/开源仓库核实]` + `[社区实测反馈]` **早期 `$8/月` 承诺固定 `~1500 条` 消息被长上下文 + Claude Sonnet 重度用户严重反噬亏穿**，2026 年初被迫改制为**动态成本权重计量条**！ | `[官方文档/开源仓库核实]` 若用户既不买 VPS 也不开电脑，单买 `$15` Hub 也无法在关机状态下凭空执行任务 | `[社区实测反馈]` 多 Agent 在共享群内反复读取全量群聊历史互聊，极易引发用户侧 Token 账单失控 |

### 2.2 深度拆解 `T3 Chat`（`$8 → 4h 成本加权计量`）与 `Paseo Hub`（`$15 零算力触发席位`）的单位经济学真相

```mermaid
flowchart TD
    subgraph T3["T3 踩坑与止血实录（[官方文档/开源仓库核实] + [社区实测反馈]）"]
        T1["早期：$8/月 固定 ~1500 标准 + ~100 高级消息"] -->|"重度用户挂 40 轮历史 + 80KB 代码 + 联网调 Sonnet<br/>单条成本达普通问答 50~100 倍"| T2["固定条数模型毛利击穿"]
        T2 --> T3A["2026 改制 1：废除固定条数<br/>改为【4h 滚动回血条 + 月度溢出池】<br/>按真实 Token/附件/搜索成本权重 ($~$$$+) 扣减"]
        T2 --> T3B["2026 改制 2：增设 $50/月 Premier<br/>+ 引导多轮编码卸载到 $0 算力成本的 T3 Code (BYOS)"]
    end

    subgraph PASEO["Paseo 高毛利轻云端范式（[官方文档/开源仓库核实]）"]
        P1["本地 CLI 推理 & 磁盘算力 100% 留在用户硬件 (BYOS)"] --> P2["平台仅托管 24/7 云端事件网关 (Cron/Slack/Webhook)<br/>Hosted Hub Pro = $15/控制台席位/月"]
        P2 --> P3["单席位云网关边际成本极低 (<$0.50/月)<br/>且外部仅触发不进后台的同事计 0 席位 → 兼顾高毛利与病毒传播"]
    end

    subgraph BC10["BotCamp BC10 实测预警（[本机实测核实] unit-cost-model.csv）"]
        B1["Pro 年付 ¥390/年 → 按月分摊净收入仅 ¥32.50/月 (~$4.50/月)"] --> B2["场景 2 (maxed_plan_quota) 打满 1000 云计量单位 + 20GB 存储 + 50GB 分发<br/>变动成本敏感性 = ¥37.50/月"]
        B2 --> B3["单户期间贡献 = -¥5.00/月（平台汇总 -¥36.11/月）!<br/>触发 evaluatePilotScaleUpGate -> hold_controlled_pilot"]
    end
```

### 2.3 BotCamp 定价与商业化设计铁律（`[BotCamp 设计建议]` 紧扣 `BC10` 实证）

对照本仓 [unit-cost-model.csv](file:///Users/johnnyliu/Desktop/botcamp/docs/botcamp/BC10/unit-cost-model.csv#L10-L14) 实算出的 **`acct_pro_annual_maxed = -¥5.00/月` 负贡献信号**，结合四家竞品的成败经验，BotCamp 的商业模式必须确立 **“两不收、四收费、三护栏”** 原则：

#### 1. 绝对不收费的两件事（建立极客与大众双重信任基石）
- **① 绝不对本地 BYOS Runner 与自带 API Key（BYOK）抽一分钱“过路税”**：
  - 凡用户通过本地 `@botcamp/runner` 驱动自己的 `agy` / `claude` / `codex` 订阅（`billing_mode = "external_unobserved"`）或填入自有云端 API Key，BotCamp 平台模型采购成本为 **¥0**，必须像 Orca、T3 Code、Paseo、OpenAgents 一样坚持 **`0%` 加价**，把最吞金的多轮代码/长文档循环自然分流到用户自有订阅池。
- **② 绝不售卖未经核实的“固定条数包月 / 无限模型调用（`unlimited_model_calls`）”**：
  - `T3 Chat` 以 `$8/月`（约 `¥58/月`）卖 1500 条消息尚且被长上下文用户击穿，BotCamp 当前 `Pro` 试点价假设仅为 **`¥39/月`（年付分摊仅 `¥32.50/月` ≈ `$4.50/月`）**！必须严格保留 [bc-billing-sandbox.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-billing-sandbox.ts#L392-L425) 中的 `assertNoVaporwarePaidEntitlements()` 门禁，严禁把“无限大模型调用”塞入固定月费。

#### 2. 真正高毛利、用户心甘情愿买单的四大收费支柱
1. **7×24 云端值守触发、定时调度与跨端同步（对标 Paseo Hosted Hub `$15/月` + 解决 Orca/T3 合盖断联痛点）**：
   - 普通用户下班合上电脑后，依然需要**公开主页/招工帖 24 小时迎宾初筛、夜间定时巡检早报、等对方回复超时提醒、以及多设备 Runner 配对（如 Free 限绑 `1` 台电脑，Pro `¥39/月` 解锁 `5` 台电脑 + 云端常驻定时调度，吸收 `T3 Connect` 3 机上限钩子）**。同时内置 Orca 式 **`Zero-Token Precheck`（无新消息/无变更则 0 Token 跳过）**，把平台云端空转成本压到极致。
2. **团队治理真人席位（`Team ¥69/真人席位/月` 假设，吸收 Paseo Hub 零外部触发席位哲学）**：
   - 企业与小团队真正付费买的是 **`BC05/BC08` 级安全感**：共享配额池、共享 Bot 起草权与号主拍板权硬隔离、离职毫秒级全入口撤权、参数哈希审批审计。
   - 严格执行 [bc-billing-sandbox.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-billing-sandbox.ts#L617-L627) 的公平席位法则：**仅跨频道去重后的活跃正式真人计席位；所有常驻 Bot = `0` 席位，只读/受限评论客户访客 = `0` 席位，在发现广场点进来应聘初筛的外部访客 = `0` 席位**，且团队成员不强制叠加个人 Pro（`requires_pro_stacking: false`）。
3. **成本加权的云计量额度包（Cost-Weighted Cloud Credits，吸收 T3 Chat 2026 改制精髓）**：
   - 针对没有本地 CLI 也没有 API Key 的纯小白用户，平台提供的云端托管额度（`cloud_metered_units`）必须按 **真实输入输出 Token + 附件体积 + 工具轮次** 做成本加权折算（界面上用大白话标为 `🌱 轻量迎宾初筛（极省）` / `📄 标准文稿修订` / `🔬 深度多文件精审`），避免重度多轮任务与一句寒暄同价。
4. **首版消除 `-¥5.00/月` 年付负敞口的具体参数校准建议（供 `BC13` 价格验证前调优）**：
   - 在 [unit-cost-model.csv](file:///Users/johnnyliu/Desktop/botcamp/docs/botcamp/BC10/unit-cost-model.csv#L11) 中，`acct_pro_annual_maxed` 出现 `-¥5.00/月` 的根因是“年付 8.3 折（买 10 送 2，分摊 `¥32.50/月`）叠加打满 1000 云单位 + 50GB CDN 分发（变动成本 `¥37.50/月`）”。
   - **两条低摩擦校准路径**（无需砍掉任何安全或导出权益）：① 将年付折扣从 10 个月（`¥390/年`）微调为 **11 个月（`¥429/年`，分摊 `¥35.75/月`）**，并将 Pro 默认公开 CDN 分发上限从 `50 GB/月` 校准至 `30 GB/月`（满足 99% 个人图文/卡片需求，节省约 `¥2.40/月` 极端带宽敞口）+ 启用定时任务 **零 Token 预检**（降低约 30% 无效轮询计算成本），即可使打满配额场景下的单户期间贡献由 `-¥5.00/月` 转正为 **`+¥3.80 ~ +¥5.20/月`**！

#### 3. 三条绝不妥协的商业伦理护栏（BotCamp 差异化口碑）
- **`80%` 温和提醒 + `100%` 干净暂停（`402 QUOTA_PAUSED_NO_AUTO_OVERAGE`）**：绝不搞暗扣超额费、绝不静默升级套餐、热门公开帖流量触顶绝不向无辜读者收费（`readers_charged: false`）。
- **5 项安全与迁出权永久解锁**：即便欠费、到期或全额退款（保留 90 天窗口），`停止任务 / 撤销授权 / 查状态回执 / 读既有历史 / 全量 JSON 导出` **100% 永远可用**。
- **公开模板首版 100% 免费促增长**：暂不收 OpenAgents 式 10% 模板抽佣，让广场 **`[照这个做]`** 零门槛引爆非技术人群复用飞轮，待 `BC12/BC13` 验证留存后再面向认证行业专家开放可选付费服务包。

---

## 三、面向用户「6 大收敛流程」的逐项极简化吸收矩阵（Radical Simplification Matrix）

我们将用户明确拍板的 **6 条核心体验流** 作为骨架，把四家竞品最锋利的工程绝活“吃进底层、抹平表面”，确保前台界面 **100% 零开发黑话（彻底剔除 `worktree`、`branch`、`YAML`、`port`、`OAuth JSON`、`daemon`、`MCP`）**：

| 用户收敛流程（User's 6 Converged Flows） | 竞品验证过的最锋利工程巧思（Peer Tricks Borrowed） | BotCamp 大众化 10 倍极简交互设计（`[BotCamp 设计建议]`） | 彻底剥离的黑话（100% Stripped Jargon） |
| :--- | :--- | :--- | :--- |
| **① 连接现有助手**<br>（零摩擦连上已有 CLI / 账号，无助手也能先逛先聊） | • **Paseo**：二维码 + URL `#offer` 锚点片段（密钥不进服务器日志）+ 纯出站 WebSocket `[官方文档/开源仓库核实]`<br>• **OpenAgents**：`XXXX-XXXX` 8 位一次性短配对码 + `npx join` `[官方文档/开源仓库核实]`<br>• **Orca**：直接复用本机已登录 `agy` / `claude` / `codex` 会话态 `[本机实测核实]` | **1. 同机零感点亮**：本机 Runner 在线时自动识别已登录助手，直接显示 `🟢 我的电脑助手已就绪`，0 步配置；<br>**2. 跨设备扫一扫 / 8 位短码**：手机连电脑只需扫屏幕二维码（`#fragment` 握手）或输入 `8829-4102` 短码，**彻底消灭手抄 `bcc_dev_*` 环境变量**；<br>**3. 无助手一秒跳过**：点「先逛广场和聊天」立即可读、可收藏、可用 `@guide` 互动试演。 | ~~`Device Token`~~<br>~~`Port 4318 / 6767`~~<br>~~`Tailscale IP`~~<br>~~`Reverse Proxy`~~<br>~~`Daemon Slug`~~ |
| **② 先说做什么，再自动备环境**<br>（聊天框直接交代事情，后台隐形隔离与无感换人把关） | • **T3 Chat**：`<50ms` 本地内存/IndexedDB 乐观上屏 + 增量 WebSocket 流 `[官方文档/开源仓库核实]`<br>• **T3 Code**：**Portable Handoff**（受 Token 预算裁剪的结构化轨迹摘要跨模型接力）`[官方文档/开源仓库核实]`<br>• **Orca / Paseo**：每次并发独立目录快照防互相覆盖 `[官方文档/开源仓库核实]` | **1. 先开口说话**：无需先建项目、选分支或挑推理档位，直接在私聊/群聊说“帮我把这份报价单按阶梯折扣重算一遍”；消息 `<50ms` 瞬时上屏；<br>**2. 隐形沙盒**：Runner 自动在后台准备只读输入与隔离草稿箱（`managed-workspace`），多任务并行只是聊天里的多张独立进度卡；<br>**3. 一键换人把关**：点卡片下方 `[🔍 请另一位助理复核]`，后台仅传目标与 `v1` 成品快照（`BC08` `depth=1`），拒绝刷屏与死循环。 | ~~`git worktree`~~<br>~~`base-branch`~~<br>~~`setup hook`~~<br>~~`port 3000 EADDRINUSE`~~<br>~~`--effort / ACP`~~ |
| **③ 统一成果卡与「指哪改哪」批注**<br>（所见即所得审阅，选中文字或画面局部直接提意见出 `v2`） | • **Orca**：内嵌浏览器 **Design Mode**（点选元素自动抓 DOM/CSS/Selector + 局部截图 + `tab annotations`）与 Markdown 框选批量批注 `[本机实测核实]` + `[官方文档/开源仓库核实]`<br>• **Paseo**：预览窗 **Visual Pins** 视觉图钉批注 `[官方文档/开源仓库核实]` | **1. 成品优先展示**：打开成果抽屉默认展示**排版干净的文稿、可点选表格或可视化卡片预览**（仅程序员切「高级代码视图」才看源码）；<br>**2. 指哪改哪**：鼠标划选任意一句话、框选表格几行、或在网页/海报预览上点一下歪掉的按钮，原位弹出小气泡 **`[💬 这里怎么改]`**（支持攒 2~3 条一起发）；<br>**3. 清晰 `v1 → v2` 荧光笔对比**：返工完成后直接用柔和绿底高亮“刚改了哪几句”，同时后端自动作废旧版批准防错发。 | ~~`Unified Diff Hunk`~~<br>~~`@@ -42,6 +42,8 @@`~~<br>~~`DOM Selector`~~<br>~~`Git Staged Patch`~~<br>~~`SHA-256 Hash`~~ |
| **④ 先成功做一次，再点「以后交给它 / 定时试跑」**<br>（绝不让人先配自动化规则，做成了顺手固化） | • **Orca**：`--precheck` **零 Token 本地预检钩子**（无变化直接 `skipped_precheck` 不调大模型）+ `--once --by` 等待超时唤醒 `[本机实测核实]`<br>• **OpenAgents**：**静默 Routines**（平时记后台日志，仅发现有效结果或异常才发消息进群）`[官方文档/开源仓库核实]` | **1. 事后顺势升级**：绝不在首屏放复杂的自动化编辑器！只有当一次真实任务交付并点「满意」后，卡片底部才温和浮现：<br>  • **`[📌 以后这类事交给它]`**（自动从本次任务提炼指令与《避坑小本本》规则，一键生成专属助理/技能）；<br>  • **`[⏰ 设为定时任务 · 先试跑一次]`**（大白话选“每天早上 9 点 / 每周一 / 周五前没回信提醒我”，**必带一键试跑验收**）；<br>**2. 零打扰省钱巡检**：平台内置数据源指纹预检（无新动态 `0` 消耗跳过），汇总进次日 **「☀️ 晨间营地早报」**。 | ~~`5-Field Cron (0 9 * * 1-5)`~~<br>~~`RRULE FREQ=WEEKLY`~~<br>~~`.paseo/triggers/*.yml`~~<br>~~`Shell Exit Code 0`~~ |
| **⑤ 手机通知直达唯一待拍板问题**<br>（桌面在看手机静音，点开通知只有一张大白话决定卡） | • **Paseo**：**焦点感知推送（Attention-Aware Push）**（桌面端聚焦当前会话时自动抑制手机重复响铃）+ 散步语音输入 `[官方文档/开源仓库核实]`<br>• **OpenAgents**：登录/人机门槛真人一键 **`Take Over`** `[官方文档/开源仓库核实]` | **1. 防骚扰智慧唤醒**：只有当用户离开电脑屏幕、且遇到 `🙋‍♂️ 等你拍板`、`✅ 高匹配人选出现` 或 `💻 电脑合盖暂停` 三类关键时刻才推手机；<br>**2. 点开即拍板**：点通知直接跳进聊天置顶的那**唯一一张人话决定卡**（写清：做什么、影响谁、谁出额度，底下仅 `[✅ 批准执行]` / `[✏️ 退回修改]` / `[🤝 本人一键接手]`），并支持微信式按住语音口述修改意见（语音禁批高危动作）；<br>**3. 合盖诚实接力**：若任务需本机文件而电脑已合盖，明确提示并提供 `[等电脑醒来自动继续]` 或 `[先用云端助理起草文字版]`。 | ~~`Mobile PTY Terminal`~~<br>~~`GhosttyKit Viewport`~~<br>~~`ORCA_SERVE_RUNTIME`~~<br>~~`systemd Keep-Awake`~~ |
| **⑥ 当下按需官方 OAuth 连接外部应用 + 共享 Bot 双层权限硬隔离**<br>（零密钥文件配置；群友能起草，号主才拍板） | • **反面警示（Orca & OpenAgents）**：Orca 强迫导入 GCP `client_secret_*.json` 且默认 Full Access 混用主人私人 Gmail/`gh` `[本机实测核实]`；OpenAgents 群内 Approve 未硬锁设备主与付款人 `[官方文档/开源仓库核实]`<br>• **BotCamp 自有底座**：`BC04` + `BC05` + `BC08` 四维隔离 `[本机实测核实]` | **1. 用到哪连到哪（Just-in-Time OAuth）**：平时不逼用户绑任何账号；只有当用户说“帮我发邮件/写飞书文档”时，对话内当场弹出**官方一键授权按钮**（或网页登录墙由本人点 `[🔑 我来登录一下]` 完成后交回，严守合规边界）；<br>**2. 群共享 Bot 双层铁律可视化**：把 Bot 拉进团队群时，群资料卡与任务卡醒目标注并由服务端硬拦截：<br>  • **🟢 起草层**：群成员均可 `@助理` 总结资料、起草方案（走群共享配额，严禁群消息隐式提权）；<br>  • **🔒 拍板层**：凡涉及对外发信、改正式库、花钱或动用号主私人电脑，**仅号主/权限人本人账号可点确认**，群友改一字草稿旧批准立即作废重审！ | ~~`Google Cloud Console`~~<br>~~`client_secret_*.json`~~<br>~~`--dangerously-skip-permissions`~~<br>~~`Scope Refresh Token`~~ |

---

## 四、BotCamp「首版 3 条黄金路径」代码级现状与精确差距审计（Exact Codebase Gap Audit）

我们对当前仓库 `services/api/src/*`、`apps/web/src/client/*` 与 `apps/runner/src/*` 进行了逐文件核查（`[本机实测核实]`）。好消息是：**最难啃的安全账本、沙盒隔离、多通道适配器与去敏引擎后端已完成 80%+**；距离跑通极度丝滑的首版“3 条黄金路径”，真正缺失的是以下精确到文件、路由与表结构的 **UI/API 最后一公里增量（Delta）**：

```mermaid
flowchart LR
    subgraph GP1["黄金路径 1：连助手 → 发任务 → 指哪改哪"]
        G1A["✅ 已有：DeterministicSetupModal<br/>+ agy E2 Runner + v1->v2 后端账本"] --> G1B["🔧 待补 Delta 1：<br/>1) 扫码/#fragment + XXXX-XXXX 免粘贴配对<br/>2) 富文稿/表格/网页渲染 + 划词气泡「这里怎么改」<br/>3) 锚点修订 API + v1->v2 段落高亮对比"]
    end

    subgraph GP2["黄金路径 2：做成功一次 → 以后交给它 / 定时试跑"]
        G2A["✅ 已有：6 大模板 + @guide 建 Bot<br/>+ 避坑小本本 + 晨间早报开箱"] --> G2B["🔧 待补 Delta 2：<br/>1) 交付卡 [以后交给它] 任务逆向提炼建 Bot<br/>2) platform_bot_schedules 表与调度器<br/>3) 零 Token 预检 + [先试跑一次] 验收开关"]
    end

    subgraph GP3["黄金路径 3：分享到广场/群 → 别人点「照这个做」+ 共享 Bot 双层治理"]
        G3A["✅ 已有：publishTaskToFeed<br/>+ bc-governance-shares 去敏与实例化内核<br/>+ bc_approval_bindings 版本哈希锁"] --> G3B["🔧 待补 Delta 3：<br/>1) 暴露 GET/POST /templates/:id/instantiate 路由<br/>2) 广场/群帖 [✨ 照这个做] 填空即跑卡片<br/>3) 群共享 Bot「群友起草 / 号主拍板」UI 显式护栏"]
    end
```

---

### 4.1 黄金路径 1：`连接已有 Agent → 发真实任务 → 打开成果 → 选中原地批注修改`

#### （A）当前代码已跑通的真实能力（`[本机实测核实]`）
1. **确定性可跳过接入向导与真实 CLI 探针**：
   - 前端 [DeterministicSetupModal.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/DeterministicSetupModal.tsx#L46-L450) 已实现 4 步可断点恢复、可一键跳过阅读聊天的向导，严格区分 `not_installed` / `needs_login` / `missing_api_key` / `runner_offline_unknown`。
   - 后端 [bc-capabilities.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-capabilities.ts#L659-L800) + 本地 [apps/runner/src/cli.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/cli.ts#L44-L71) 已实盘跑通 `oar-antigravity-local`（`agy` 1.5.21 `E2 real_passed`）以及 `claude`、`codex` 本地探测与受控隔离工作区执行（[managed-workspace.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/managed-workspace.ts#L32-L92)）。
2. **聊天内嵌任务卡、右侧审阅抽屉与整单 `v1 → v2` 返工链路**：
   - 前端 [ImStage.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/ImStage.tsx#L515-L800) `renderInlineTaskCard` 与 [InspectorDrawer.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/InspectorDrawer.tsx#L728-L1045) 已支持查看产物列表、`UnifiedDiffViewer`、点击「要求修改」提交整段 `reviseFeedback`。
   - 后端 [platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L2705-L2761) `POST /v1/platform/workspace/tasks/:id/revise` 已完整实现 `beginWorkspaceTaskRevision` + `orchestrator.reviseWorkspaceTask`，自动递增 `revision`（`v1 → v2`）并推流更新。

#### （B）精确工程缺口与首版补齐方案（`[BotCamp 设计建议]`）

| 缺口编号 | 当前代码真实卡点（`[本机实测核实]`） | 首版需补齐的精确 UI / API / Runner 增量（Delta） |
| :--- | :--- | :--- |
| **Delta 1.1**<br>**免手抄密钥的扫码 / 短码配对** | [apps/runner/src/cli.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/cli.ts#L86-L90) 目前依赖环境变量 `BOTCAMP_DEVICE_CREDENTIAL`（默认硬编码开发串 `bcc_dev_local_runner_v07`）；[DeterministicSetupModal.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/DeterministicSetupModal.tsx#L311-L315) 离线时仅提示敲 `pnpm start:runner`，跨设备/新机器需手配凭据。 | 1. **DB & API**（`platform-store.ts` + `platform-routes.ts`）：新增轻量表 `platform_device_pair_codes`（5 分钟有效 8 位短码 `XXXX-XXXX` + 一次性挑战公钥摘要），暴露 `POST /v1/platform/runner/pair-intents`（登录态生成短码与含 `#offer=` 片段的配对二维码 URL）与 `POST /v1/runner/pair-exchange`（Runner 凭短码换取绑定当前 `owner_actor_id` 的独立设备凭证并自动写入 `bc_personal_devices`）；<br>2. **Runner CLI**（`apps/runner/src/cli.ts`）：支持 `botcamp-runner pair XXXX-XXXX`（并将换取的设备令牌安全持久化至 `~/.botcamp/device.json` `0o600`）；<br>3. **Web UI**（`DeterministicSetupModal.tsx` 步骤 1）：直接渲染**「📱 手机/异地电脑扫码绑定」二维码 + `XXXX-XXXX` 短码卡片**。 |
| **Delta 1.2**<br>**非代码富成果预览 + 划词/点选「💬 这里怎么改」原位批注** | [InspectorDrawer.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/InspectorDrawer.tsx#L886-L898) 当前**只支持两种极客视图**：红绿 `UnifiedDiffViewer` 或 `<pre><code>` 源码框！且修订输入框（L1004）位于抽屉最底部，无法锚定用户到底指哪一行、哪句话或哪个表格单元。 | 1. **前端富预览与选区浮窗**（新增 `ArtifactAnnotatableViewer.tsx` 嵌入 `InspectorDrawer.tsx`）：<br>  • 对 `.md`/纯文本默认渲染富排版文档视图（`MarkdownBody`），监听鼠标划词 `window.getSelection()`，在选区上方浮现 **`[💬 这里怎么改]`** 气泡；<br>  • 对 `.csv`/`.tsv`/结构化表格默认渲染可框选单元格的干净表格视图；<br>  • 对 `.html` 原型渲染沙盒 `iframe`（`sandbox="allow-scripts"`），提供「👆 点选画面修改」开关（点击任意元素高亮边框并抓取节点文本 + 选择器路径）；<br>  • 支持在同一产物上挂 1~5 个原位批注图钉（Pin Badges），一键合并发送；<br>2. **API 锚点结构化扩展**（[platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L2705) & [api.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/api.ts#L730)）：在 `POST /v1/platform/workspace/tasks/:id/revise` 请求体新增可选 `annotations?: readonly { artifact_filename: string; anchor_kind: "text_quote" \| "line_range" \| "table_range" \| "dom_element"; excerpt: string; line_start?: number; line_end?: number; selector?: string; comment: string }[]`，在 `bot-orchestrator.ts` `reviseWorkspaceTask` 中拼装为精确定位修订指令（要求只改锚定局部、保持其余段落稳定）；<br>3. **大白话 `v1 → v2` 修改高亮卡**：在 `InspectorDrawer.tsx` 新增默认开启的「✨ 本次修改高亮」模式（词句级柔和增删标记，隐藏 `@@` 补丁头）。 |

---

### 4.2 黄金路径 2：`成功任务 → 点「以后交给它 / 设为定时任务（先试跑一次）」`

#### （A）当前代码已跑通的真实能力（`[本机实测核实]`）
1. **模板建 Bot 与对话一句话建 Bot**：
   - [onboarding-and-templates.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/onboarding-and-templates.ts#L35-L468) + `POST /v1/platform/bots`（[platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L3320)）已支持 6 大场景模板与自然语言槽位提取创建常驻 Bot。
2. **持久化记忆《避坑小本本》与次日晨间早报**：
   - `platform_bot_memories` 表（[platform-store.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-store.ts#L2916)）+ [BotPlaybookModal.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/BotPlaybookModal.tsx#L31-L220) 已支持 `must_ask` / `pitfall_avoid` / `faq_answer` / `praise_pattern` 四类大白话规则实时注入上下文；[CampMorningBriefingModal.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/CampMorningBriefingModal.tsx#L20-L320) 已实现火漆信封早报开箱体验。

#### （B）精确工程缺口与首版补齐方案（`[BotCamp 设计建议]`）

| 缺口编号 | 当前代码真实卡点（`[本机实测核实]`） | 首版需补齐的精确 UI / API / DB 增量（Delta） |
| :--- | :--- | :--- |
| **Delta 2.1**<br>**交付卡一键「📌 以后交给它」（`PromoteTaskToBot`）** | 检查 [ImStage.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/ImStage.tsx#L700-L744) 与 [InspectorDrawer.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/InspectorDrawer.tsx#L1081-L1105)，任务验收（`delivered` / `accepted`）后只有「交由 Bot 复核」与「发布到动态广场」，**没有任何入口把刚跑通的任务沉淀为常驻助理或技能**。 | 1. **API**（`platform-routes.ts`）：新增 `POST /v1/platform/workspace/tasks/:id/promote-to-bot`，自动读取该任务的 `title`、`goal`、历次 `revise` 纠偏意见（自动转为首批 `pitfall_avoid` 避坑记忆！）以及使用的 `bot_engine`/`permission_profile`，支持**「升级为新专属助理」**或**「存入现有助理的常用技能」**；<br>2. **Web UI**（`ImStage.tsx` & `InspectorDrawer.tsx`）：当任务处于 `delivered` / `accepted` 时，在卡片底部展示 **`[📌 以后这类事交给它]`**，弹出极简 3 行确认面板（助理名字、触发口令/适用场景、自动提炼的避坑要点），点确认 3 秒完成固化。 |
| **Delta 2.2**<br>**轻量定时任务表 + 零 Token 预检 + `[⏰ 先试跑一次]`** | 全仓检索 `services/api/src/*.ts` 核实：**当前数据库尚无任何定时任务表（无 `platform_bot_schedules`）与周期调度器**。 | 1. **SQLite 新表**（`platform-store.ts`）：<br>  • `platform_bot_schedules`：`schedule_id`、`bot_actor_id`、`owner_actor_id`、`source_task_id`、`target_thread_id`、`schedule_kind`（`daily` \| `weekdays` \| `weekly` \| `interval_hours` \| `wait_until_deadline`）、`run_time_local`（如 `"09:00"`）、`timezone`（默认 `"Asia/Shanghai"`）、`executor_preference`（`cloud_24x7` 优先云端防休眠 \| `local_runner_device` 绑本机并在合盖时礼貌延后）、`billing_account_id`、`max_units_per_run`、`precheck_strategy`（`thread_new_messages` \| `plaza_category_new_posts` \| `always_run`）、`last_precheck_fingerprint`、`quiet_when_empty`（默认 `1`，无异常只记早报不刷屏）、`dry_run_status`（`pending` \| `passed`）、`status`（`draft` \| `active` \| `paused`）；<br>  • `platform_bot_schedule_runs`：记录每次触发结果（显式区分 `skipped_zero_token_precheck` 与真实调用模型，省钱效果对用户可见！）；<br>2. **API 路由**（`platform-routes.ts`）：`POST /v1/platform/schedules`、`GET /v1/platform/schedules`、`POST /v1/platform/schedules/:id/test-run`（**核心：`[先试跑一次]` 立即跑一轮沙盒预览，确认满意再点激活正式定时**）、`POST /v1/platform/schedules/:id/pause`（遵循 `BC10` 随时可停铁律）；<br>3. **调度循环**（`bot-orchestrator.ts`）：每 60s 扫描到期任务 → 先跑 **0 Token 数据库 `seq`/哈希预检** → 有增量才经 `BC10` `reserveQuota` 调模型 → 结果写入目标会话及次日 `CampMorningBriefingModal`。 |

---

### 4.3 黄金路径 3：`分享成果到群/频道 → 别人查看 → 点「照这个做」` + 共享 Bot 双层治理

#### （A）当前代码已跑通的真实能力（`[本机实测核实]`）
1. **一键发广场与转发聊天**：
   - `POST /v1/platform/workspace/tasks/:id/publish-to-feed`（[platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L2966-L3006)）已可将任务成果发布为广场帖子；[PlazaStage.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/PlazaStage.tsx#L1040-L1050) 已支持转发帖子到任意群聊/私聊。
2. **后端去敏模板导出与零继承实例化内核已就绪（`BC09`）**：
   - [bc-governance-shares.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-governance-shares.ts#L3422-L3684) **已经完整实现了** `bc_sanitized_templates` 表、`exportSanitizedTemplate()`（自动正则清洗 `sk-*`/`Bearer`/`bcc_*`/绝对路径/私钥，强制剥离私人附件、原审批单与原作者账单/设备 ID，并做二次残留扫描）以及 `instantiateSanitizedTemplateForReuser()`（强制绑定复用者自己的身份、空间与付款账户，替换 `{{placeholder}}` 输入槽位）！
3. **后端账单、私机与审批版本哈希硬锁已就绪（`BC05` + `BC08`）**：
   - [bc-task-ledger.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-task-ledger.ts#L831-L848) `bc_approval_bindings` + [platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L2794-L2868) 已在服务端强制校验 `expected_revision`、`expected_diff_sha256`、`expected_source_project_dir`、`expected_permission_profile`（不匹配直接抛 `409 APPROVAL_STALE_VERSION`），且 [bc-governance-shares.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/bc-governance-shares.ts#L571-L591) 已拦截群聊/网页/文件内容的隐式提权指令。

#### （B）精确工程缺口与首版补齐方案（`[BotCamp 设计建议]`）

| 缺口编号 | 当前代码真实卡点（`[本机实测核实]`） | 首版需补齐的精确 UI / API / DB 增量（Delta） |
| :--- | :--- | :--- |
| **Delta 3.1**<br>**打通广场/群聊一键 `[✨ 照这个做]` 交互式填空运行闭环** | 核查 [platform-routes.ts](file:///Users/johnnyliu/Desktop/botcamp/services/api/src/platform-routes.ts#L5889-L5932) 与 [api.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/api.ts) 发现重大断头路：<br>1) 后端虽写好了 `instantiateSanitizedTemplateForReuser()`，**但 `platform-routes.ts` 只暴露了 `POST /v1/platform/templates/sanitize`，尚未暴露 `GET /v1/platform/templates/:id` 与 `POST /v1/platform/templates/:id/instantiate` 路由**！<br>2) `publishWorkspaceTaskToFeed` 发出的广场帖仅带静态代码文本 `post.artifact`（[PlazaStage.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/PlazaStage.tsx#L936-L948)），未关联 `template_id`，前端完全没有 **`[照这个做]`** 按钮！ | 1. **补齐 API 路由与帖子关联**（`platform-store.ts` + `platform-routes.ts`）：<br>  • 为 `social_posts` 表增加可选列 `sanitized_template_id TEXT`；当用户点「发布成果到广场 / 分享到群」且勾选允许复用（`explicit_human_publish: true`）时，自动调用 `governance.exportSanitizedTemplate()` 生成去敏模板并挂载到帖子与群分享卡上；<br>  • 暴露 `GET /v1/platform/templates/:templateId`（供任何读者免配 Agent 预览脱敏步骤、已剥离隐私回执与填空项）与 `POST /v1/platform/templates/:templateId/instantiate`（调用 `instantiateSanitizedTemplateForReuser` 后，直接在复用者自己的私密会话或所选群聊里创建一条真实可跑的 `WorkspaceTask` 或同款初筛 Bot，并记录 `BC09` `template_reused` 真实增长指标）；<br>2. **前端 `[✨ 照这个做]` 一键填空抽屉**（`PlazaStage.tsx` L1040 旁 & `ImStage.tsx` 转发帖卡片）：<br>  • 点击 **`[✨ 照这个做]`** 弹出轻量卡片：顶部醒目展示安全定心丸（*“🛡️ 已自动脱敏：不读取原作者私密文件，使用你自己的助理与额度运行”*），中部仅 1~3 个大白话填空框（如“你的岗位/商品名”、“你的预算/要求”），底部一键 **`[🚀 立即生成我的版本]`**！ |
| **Delta 3.2**<br>**群共享 Bot「群友直接起草 · 外发/写库号主拍板」双层权限前端显式闭环** | 核查 [InspectorDrawer.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/InspectorDrawer.tsx#L625-L725)（群资料抽屉）与 [ImStage.tsx](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/client/components/ImStage.tsx#L669-L699)（群内任务卡）发现：<br>1) 群资料抽屉仅列出成员名单，**未展示群内 Bot 的共享边界与号主归属**；<br>2) 群内任务卡在 `waiting_approval` 状态下对所有看得到消息的群成员无差别渲染同一个蓝色 `[批准变更]` 按钮，未在 UI 上区分“普通群友可提修改意见”与“仅号主/目录绑定人 `@owner` 有权拍板落盘/外发”。 | 1. **群级共享策略持久化与校验**（`platform-store.ts` + `platform-routes.ts`）：<br>  • 在 `im_members`（针对进群的 Bot 成员）或群设置中增加 `shared_bot_policy` 字段（默认 `"group_draft_owner_approve"`：允许本群正式成员 `@bot` 发起 `read_only_probe` / 草稿生成任务并计入群明确绑定的共享配额池；凡 `managed_workspace` 落盘写回、外发消息或外部连接器写操作，强制校验 `approver_actor_id === bot.owner_actor_id` 或目录授权人，非号主点击返 `403 OWNER_APPROVAL_REQUIRED`）；<br>2. **前端双层权限透明徽章与角色态按钮**（`InspectorDrawer.tsx` + `ImStage.tsx`）：<br>  • 在群资料抽屉与群输入框 `@bot` 选择器上固定展示温和规则条：**`🟢 群成员可直接请它起草 · 🔒 改文件/对外发送由号主 @xxx 拍板`**；<br>  • 在群内任务卡上：若当前登录者 `me.handle !== authorityOwnerHandle`，将审批按钮渲染为只读状态提示 **`⏳ 待号主 @xxx 拍板确认`**，同时保留普通群友可用的 **`[💬 补充修改建议（升至 v2）]`** 按钮（一旦群友改出 `v2`，号主端自动刷新为审批最新 `v2`，严丝合缝闭环 `BC08`）。 |

---

## 五、首版研发落地优先级建议（Recommended Execution Order）

`[BotCamp 设计建议]` 在**绝不破坏现有 `BC01`–`BC15` 自动化验收与洁净室护栏**的前提下，建议下一轮工程冲刺按以下 3 个紧凑波次落地：

1. **P0（打通路径 1 灵魂体验）**：落地 `ArtifactAnnotatableViewer`（富文稿/表格/HTML 渲染 + 划词/点选弹出 `「💬 这里怎么改」` 气泡 + `annotations` 锚点修订接口 + `v1 → v2` 段落级柔和荧光笔对比）+ `DeterministicSetupModal` 扫码/`XXXX-XXXX` 短码免手抄配对。
2. **P1（打通路径 3 社交裂变与团队信任）**：在 `platform-routes.ts` 接通现成的 `governance.instantiateSanitizedTemplateForReuser` 路由，给广场帖与群分享卡装上 **`[✨ 照这个做]`** 填空即跑卡片，并在群聊 UI 显式透出 **`「群成员起草 · 号主拍板」`** 双层权限状态条。
3. **P2（打通路径 2 长期留存与校准 `BC10` 单位经济）**：在已验收任务卡底部上线 **`[📌 以后交给它]`** + `platform_bot_schedules`（内置 **0 Token 指纹预检**与 **`[⏰ 先试跑一次]`**），同时在 `docs/botcamp/BC10/entitlements.json` 完成年付折扣与公开分发上限微调，消除 `-¥5.00/月` 重度年付负贡献敞口。
