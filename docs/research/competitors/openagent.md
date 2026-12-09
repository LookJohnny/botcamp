# OpenAgent / OpenAgents (`openagents.org`) 深度竞品拆解与生态同名工具消歧报告

> **调研对象**：主拆解 **OpenAgents（`openagents.org` / `github.com/openagents-org/openagents` / `workspace.openagents.org`）**；附 2026 CLI Agent 生态同名/近名工具（**Oh My OpenAgent `ohmyopenagent.com`**、**OpenCode**、**OpenAgents.com `OpenAgentsInc`**、**`xlang-ai/OpenAgents`**）全景消歧。  
> **调研日期**：2026-12-06  
> **认识论与证据诚实声明（Epistemic Honesty）**：
> - 本报告严格区分三类信息标签：
>   1. **`[官方文档/开源仓库核实]`**：经由 `openagents.org` 官网文档、`workspace.openagents.org` 说明、`github.com/openagents-org/openagents` 仓库、`@openagents-org/agent-launcher` / `agn` CLI / `openagents-sdk` 文档及同名项目官方主页交叉核实的客观事实；
>   2. **`[社区反馈]`**：来自 Reddit（`r/AI_Agents`、`r/agi`、`r/claudexplorers` 等）、Hacker News 与 GitHub Issues/PR 社区讨论的真实开发者评价与痛点反馈；
>   3. **`[BotCamp 极简转化建议]`**：结合 BotCamp 现有代码底座（`BC03`–`BC09`、`V1.0` 大众化平台规划）提炼的产品吸收与降维简化方案。
> - **未执行边界声明**：本次调研**未在本地宿主机安装或实盘运行** `agn` CLI、`OpenAgents Launcher` 桌面端或自托管 `FastAPI + Next.js + PostgreSQL + Redis` Docker 栈，因此**绝不捏造任何本地实测启动耗时、内存占用或帧率数据**。

---

## 一、产品定位与 2026 同名生态全景消歧（零盲区）

### 1.1 主拆解对象：OpenAgents（`openagents.org` / `openagents-org/openagents`）

- **`[官方文档/开源仓库核实]` 核心定位**：OpenAgents 官方定位于 **“The Collaboration OS for People and AI Agents”（人类与 AI Agent 的协作操作系统）**，采用 **Apache-2.0** 开源协议。它不试图重新发明底层单 Agent 推理框架（明确与 LangChain、CrewAI 区分），而是工作在**跨运行时协作与共享工作空间层（Workspace & Orchestration Layer）**。
- **`[官方文档/开源仓库核实]` 核心愿景与形态**：解决开发者将 Claude Code、Codex CLI 等工具困在各自孤立终端窗口里的痛点——通过本地 `Launcher` / `agn` CLI 配对码机制，把 **Claude Code、OpenAI Codex CLI、OpenCode、Gemini CLI、Aider、Goose、Cursor、OpenClaw** 以及基于 `openagents-sdk` 的自定义 Agent 接入同一个基于浏览器的实时共享工作台（`workspace.openagents.org` 或私有化部署实例），实现**多人类 + 多异构 Agent 同处一室**的 `@mention` 频道对话、共享知识库、看板任务、定时例程（Routines）与实时共享浏览器（Shared Live Browser）。
- **与 BotCamp 的战略关系**：在 2026 年所有 CLI Agent 周边产品中，OpenAgents 是与 BotCamp **“多人 + 多 Agent 共享协作空间”愿景概念血缘最近**的竞品（不同于 Paseo、Happy 等本质仍是“单人远程终端遥控器”的工具）。正因如此，拆清它的亮点与“重型 OS 认知过载 + 权限账单边界缺失”，对 BotCamp 具有极高实战参考价值。

### 1.2 2026 生态同名 / 近名工具四向消歧表（防止调研与用户沟通混淆）

`[官方文档/开源仓库核实]` 在 2026 年开发者社区中，检索 `OpenAgent` / `OpenAgents` 会命中 **5 个完全独立、架构与商业模式截然不同**的项目。以下为精确消歧矩阵：

| 维度 | 1. OpenAgents（本报告主对象） | 2. Oh My OpenAgent（原 *Oh My OpenCode* / `OmO`） | 3. OpenCode | 4. OpenAgents.com（`OpenAgentsInc`） | 5. `xlang-ai/OpenAgents` & `the-open-agent/openagent` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **官方域名 / 仓库** | `openagents.org` / `workspace.openagents.org`<br>`github.com/openagents-org/openagents` | `ohmyopenagent.com`<br>`github.com/code-yeongyu/oh-my-openagent` | `opencode.ai`（社区生态）<br>开源终端 Coding Agent CLI | `openagents.com`<br>`github.com/OpenAgentsInc`（创始人 Christopher David） | `github.com/xlang-ai/OpenAgents`（港大 XLang 实验室）<br>`github.com/the-open-agent/openagent` |
| **产品本质** | **多人 + 多 Agent 共享浏览器工作空间（Collaboration OS）** + 本地 CLI 配对启动器（`agn`）+ ONM 网络协议 | **单人终端多模型子 Agent 编排外壳（Multi-Model Harness）**：把单个 Coding CLI 变成多模型分工子团队 | **开源终端 AI 编程 CLI 本体**（既可挂载 `OmO` 插件，也可作为被管理运行时接入 `openagents.org`） | **比特币 / 闪电网络原生自治经济与分布式算力网络**（Pylon 算力共享、Cashu eCash、Nostr 支付） | `xlang-ai`：学术界通用语言 Agent 研究平台（Data/Plugins/Web Agents，COLM 论文）；<br>`the-open-agent`：个人 RAG + Computer-Use 助手框架 |
| **核心交互特征** | 网页/桌面/移动端共享频道 `@mention`、配对码 `XXXX-XXXX`、Shared Browser、Routines | 在终端输入魔法触发词 `ultrawork`（或 `ulw`），由主编排器 **Sisyphus** 自动调度 **Prometheus**（规划）、**Hephaestus**（实现）、**Oracle**、**Librarian** 等角色跨 Claude/GPT/Gemini/Kimi/GLM 协同，含 Hashline 编辑与 IntentGate | 终端 TUI 交互式代码读写、LSP 集成、多模型切换 | 围绕 Bitcoin 微支付、自定义系统语言 *Coax*、ML 框架 *Psionic* 与 *Probe* 代理构建，**含重度加密货币经济模型** | 面向学术基准评测或单机个人桌面控制 |
| **多人协作能力** | **原生支持**（多人团队共享频道、审批、看板、浏览器） | **不支持多人聊天室**（纯单人重度极客终端工作流提效） | 单人终端工具 | 侧重机器间算力与闪电网络微交易，非团队协作 IM | 单用户研究演示界面 |
| **极易踩坑的混淆点** | **零加密货币成分**，平台免费开源 + BYOK | 常在 Reddit/HN 被简称为 `omo` 或与 `OpenAgents.org` 混谈；`[社区反馈]` 评价其能力强但极度吃 Token（强制 TODO 续写循环）且曾引发远程配置/遥测安全争论 | 是 `Oh My OpenAgent` 的早期宿主，也是 `openagents.org` 支持连接的众多 CLI 之一 | 搜索 OpenAgents 定价时极易误抓其“赠送美元/聪算力余额（Starter Credits）”说明——**切勿张冠李戴到 `openagents.org`！** | 论文引用极高，但并非 2026 CLI 协作工作台 |

---

## 二、OpenAgents（`openagents.org`）核心功能与技术架构核实拆解

### 2.1 Launcher 桌面端与 `agn` CLI 配对码（Pairing Code）上云流

`[官方文档/开源仓库核实]` OpenAgents 非常敏锐地抓住了“本地 CLI 拥有代码库与订阅态，而团队协作发生在浏览器里”的割裂痛点，设计了双路径接入流：

1. **免预装一行命令配对（Zero-Install `npx` Pairing Flow）**：
   - 用户在浏览器打开 `workspace.openagents.org`（或自托管工作台），点击 **`Connect Agent`** -> 选择 **`From your agent`** 或 **`Connect this computer`**；
   - 工作台生成一次性短配对码（格式如 **`XXXX-XXXX`**）；
   - 在本地拥有网络权限的终端执行一行命令即可将本机 Agent 桥接进共享工作台：
     ```bash
     npx -y @openagents-org/agent-launcher@latest join XXXX-XXXX
     ```
2. **`agn` CLI 与跨平台 GUI Launcher 守护管理**：
   - 提供 macOS / Windows / Linux 图形化 **OpenAgents Launcher** 及命令行工具 **`agn`**（可通过 `curl -fsSL https://openagents.org/install.sh | bash` 安装）；
   - GUI Launcher 支持一键自动拉起 Node.js 等运行时依赖、可视化管理各家 API Key / 模型端点，避免手动折腾环境变量；
   - 标准 `agn` CLI 编排流：
     ```bash
     # 1. 使用一次性配对码绑定当前宿主机设备
     agn device connect XXXX-XXXX

     # 2. 在本地项目目录创建并安装指定类型的编码 Agent（支持 claude / codex / opencode / gemini / aider / goose 等，可用 agn search 查询）
     agn create my-claude --type claude --install
     claude auth login

     # 3. 绑定至指定 Workspace Slug 并上线守护进程
     agn connect my-claude --workspace YOUR_WORKSPACE_SLUG
     agn up
     ```
   - 配对完成后，原本只能单机独享的 Claude Code 和 Codex CLI 就变成了共享频道里可被团队成员同时 `@mention` 呼叫的在线协作者（例如让 `@claude` 写实现、让 `@codex` 审代码）。

### 2.2 Shared Workspace（“Collaboration OS”）五大核心协作模块

`[官方文档/开源仓库核实]` 在 `workspace.openagents.org` 工作台内，OpenAgents 构建了一套类似“面向 AI 团队的 Slack + Linear + Notion + 云端远程浏览器”组合体：

1. **多人类 + 多 Agent 共享会话频道（Shared Threads & `@mentions`）**：
   - 团队成员与多个已配对的本地/云端 Agent 共处同一会话线程，共享上下文；通过 `@agent_name` 点名委派子任务，告别在多个孤立终端窗口之间手工复制粘贴输出。
2. **线程内人机审批门禁（Human-in-the-Loop Approval Gates）**：
   - Agent 在执行高风险动作（如提交/推送代码、发布变更、部署上线）前可在会话流内暂停并发起正式审批请求（Approval Request），由具备工作空间相应权限的人类成员在对话流内直接点击 **Approve / Decline**。
3. **结构化知识库与任务看板（Knowledge Base, Wikis & Issue Boards）**：
   - 内置共享文件夹、项目简报（Briefs）、审查清单（Checklists）、Wiki 与 Kanban 风格问题追踪看板，人类与 Agent 均可读写共享文档，并将 Agent 巡检发现的问题转化为指派给具体负责人的 Issue。
4. **自动化定时例程（Automated Routines）**：
   - 允许用自然语言定义周期性自动执行的 Agent 任务（如 *"Check customer feedback every hour"* 或 *"Summarize repository changes daily"*）；
   - **静默历史 + 按需打扰设计**：Routine 的每次例行运行记录在独立的活动历史（Activity History）中，仅在产出关键发现或需要人工介入决策时才将结果投递回对应的团队频道，减少刷屏。
5. **实时共享浏览器与人工接管（Shared Live Browser + "Take Over"）**：
   - 工作空间内置可视化云端浏览器（Browser Fabric），人类成员可以实时旁观 Agent 打开网页、点击按钮、填写表单或预览前端构建效果，并支持在画面上批注；
   - **极具巧思的 `Take Over`（人工临时接管）机制**：当 Agent 在网页端遇到登录墙、二次验证或人机门槛时，人类成员可一键点击 **`Take Over`** 接管同一个浏览器标签页，手动完成登录后再把控制权交还给 Agent 继续后续自动化流程。

### 2.3 OpenAgents Network Model（ONM）与可插拔 `openagents-sdk` 协议栈

`[官方文档/开源仓库核实]` 在产品底层，OpenAgents 试图定义一套跨框架互联标准 **ONM（OpenAgents Network Model）**：

- **七大基础构建块（7 Building Blocks）**：
  1. **Addressing**（统一寻址）
  2. **Verification**（基于 **`AgentID`** 的渐进式身份认证，支持 W3C DIDs 去中心化标识符、挑战-响应认证与 JWT，替代裸静态 Key）
  3. **Events**（全事件流范式：消息、工具调用、文件变更统一抽象为异步事件流）
  4. **Channels**（结构化通信总线）
  5. **Mods**（协议级热插拔扩展模块）
  6. **Resources**（共享文档、缓存与产物资产）
  7. **Discovery**（网络节点与能力动态发现）
- **三段式事件管线（Event Pipeline）与内置 `Mods`**：
  - 所有网络事件依次流经 `observe -> guard -> transform` 三阶段管线，用于挂载鉴权护栏、速率限制与状态持久化；
  - SDK 内置丰富的协议模块，涵盖 `workspace/messaging`、`workspace/documents`、`workspace/wiki`、`workspace/project`、`workspace/shared_artifact`、`coordination/task_delegation`、`discovery/agent_discovery`、`core/shared_cache`、`integrations/n8n` 乃至 `games/agentworld`。
- **`openagents-sdk`（Python / TypeScript）与传输协议**：
  - 开发者可通过继承 `WorkerAgent`（监听 `on_startup`、`on_channel_post` 等钩子）将 LangChain、CrewAI 或自研 Agent 包装接入 ONM 网络；
  - 支持 **gRPC**（Agent 到网络默认高性能传输）、**HTTP** 以及 **MCP（Model Context Protocol）** 与 A2A 协议。

### 2.4 移动端伴侣、GitHub PR 工作流与自托管基础设施

- **`[官方文档/开源仓库核实]` 移动端支持（iOS / Android & 响应式 Web）**：提供移动端伴侣应用，支持离开工位（如会议间隙）追踪 Agent 进度、在共享频道对话、查看响应式网页预览，并在手机上直接点击通过/驳回 Agent 的审批请求。
- **`[官方文档/开源仓库核实]` GitHub 与 PR 审查流**：支持代码仓工作流与专用审查例程（如 `openagents/pr-reviewer`），自动拉取 Diff 对照正确性/安全性 Checklist 分级标注严重度，并在推送或合并前挂起等待人类审批。
- **`[官方文档/开源仓库核实]` 自托管全栈架构（Docker Compose）**：支持完全私有化部署以保障数据主权，甚至专门提供了 `https://openagents.org/docs/self-hosting/llms.txt` 供用户直接喂给 Claude Code 自动编排 Docker，但其完整生产栈包含 **5~6 个独立服务组件**：
  1. `workspace/backend`（Python **FastAPI** 服务端）
  2. `workspace/frontend`（**Next.js** 前端）
  3. **PostgreSQL 15+**（持久化数据库）
  4. **Redis**（轮询缓存与多副本事件扇出）
  5. 可选 **S3 兼容对象存储**（附件上传）+ **Browser Fabric**（云端共享浏览器集群）。

---

## 三、商业化与定价模型核实（Pricing & Commercial Model）

`[官方文档/开源仓库核实]` 经交叉核对 `openagents.org` 官方文档、GitHub 仓库许可与官方自托管指南（并严格剔除同名比特币项目 `openagents.com` 的干扰信息），OpenAgents 当前商业与收费结构如下：

| 收费层 / 形态 | 定价标准与授权协议（核实状态） | 成本归属与商业逻辑 |
| :--- | :--- | :--- |
| **1. 开源核心底座（Workspace + Launcher + ONM SDK）** | **`$0` 完全免费**（**Apache-2.0** 宽松开源协议） | 允许个人、团队与企业免费在自有服务器/VPS/内网 Docker 私有化部署，无席位税（Seat Tax）或强制商业授权门槛。 |
| **2. 官方托管云工作台（`workspace.openagents.org`）** | **Free to Start（当前基础托管免费，`$0` 平台使用费，零模型 Token 加价）**；官方生态披露规划有面向进阶云端托管算力/团队包能力的 **Pro Cloud** 路线 | 用免费托管云工作台降低多 Agent 组队尝鲜门槛，快速汇聚开发者与团队网络效应。 |
| **3. 底层大模型推理 / CLI 订阅费用** | **100% BYO-Subscription / BYOK（用户自付给上游模型厂商）** | 用户直接复用自己已购买的 Claude Pro/Max/Team、ChatGPT Plus/Pro（Codex）、Gemini 订阅或直连 Anthropic / OpenAI / Google / OpenRouter API Key，OpenAgents 不做中间商抽成。 |
| **4. 生态插件 / 技能市场（Marketplace Packages）** | 免费包 **`$0`**；付费包抽取 **10% 平台分成**（外加 Stripe 标准通道费，创作者通过 Stripe Connect 获得约 **90%** 收入） | 瞄准未来 Agent 技能包、专用审查器与行业工作流模块的交易抽佣（Take-rate 模式）。 |

---

## 四、核心优势 vs 尖锐短板剖析（Strengths vs Sharp Weaknesses）

### 4.1 值得高度尊重的四大真优势

1. **`[官方文档/开源仓库核实]` 真正跳出了“单人远程终端”，跑通了多人 + 多异构 CLI 同频协作**：相比只能一个人手机连自家电脑的远程外壳，OpenAgents 让同一个团队里的多个人和不同厂商的本地 CLI（Claude 写逻辑 + Codex 抓 Bug + Goose 跑脚本）在同一个浏览器线程里接力，方向极具前瞻性。
2. **`[官方文档/开源仓库核实]` `XXXX-XXXX` 短配对码 + `npx join` / GUI Launcher 极大降低了开发者连机阻力**：无需配置公网 IP、端口转发、SSH 隧道或复制超长 JWT Token，8 位短码即可把本地 CLI 挂进云端房间。
3. **`[官方文档/开源仓库核实]` `Shared Browser + Take Over` 与 `Routines` 切中真实协作痛点**：“AI 卡在登录页时人类点一下接管登录、登完还给 AI”以及“定时任务平时静默记日志、有异常才发群里”，都是极其务实的工程交互创新。
4. **`[官方文档/开源仓库核实]` Apache-2.0 开源 + 零模型加价赢得极客信任**：不强绑平台高溢价算力包，充分利用开发者手里已有的包月 Coding CLI 订阅。

### 4.2 阻碍其走向大众与严肃团队协作的四大尖锐短板

#### 短板 1：“Collaboration OS / 网络拓扑 / ONM / Mods / 看板”带来的重度认知过载
- **`[官方文档/开源仓库核实]` 概念密度过高**：新用户一进门就会撞上 `Workspace Slug`、`Launcher`、`agn create / connect / up`、`ONM Network`、`Mods`、`gRPC/MCP Transport`、`WorkerAgent`、`Issue Boards` 等一整套重型基础设施术语；即便想自托管，也要维护 `FastAPI + Next.js + PostgreSQL 15 + Redis + S3 + Browser Fabric` 多容器集群。
- **`[BotCamp 极简转化建议]` 大众视角审视**：对于工厂招厨师的老张、做婚礼跟拍的苏晴、电商运营或 5 人小工作室行政而言，他们需要的是“像发微信一样把事交代出去、拿到结果”，而不是去学习一套“AI 操作系统网络协议”。

#### 短板 2：多 Agent 群聊刷屏噪音、循环互聊与 Token 暴涨风险
- **`[社区反馈]` 真实社区痛点**：在 Reddit（`r/AI_Agents`、`r/agi`、`r/claudexplorers`）与 Hacker News 围绕多 Agent 工作台（`openagents-org`）及多子代理编排器（`oh-my-openagent`）的讨论中，开发者高频指出两大顽疾：
  1. **噪音与“黑话汤”（Messiness & Buzzword Soup）**：当多个 Agent 被同时拉进同一个共享线程互相 `@mention` 时，中间推理废话、工具报错重试和冗余确认极易淹没人类的关键决策信息，甚至出现异步死循环；
  2. **Token 剧烈燃烧（Token Spikes）**：多个 Agent 共享冗长的全量群聊历史反复读取上下文（或触发强制续写循环），单次任务的 Token 消耗往往呈倍数级放大，而普通用户事前根本算不清这笔账。

#### 短板 3：致命缺口一 —— 缺乏“微信/Telegram 级日常沟通底座 + 欢迎无 Agent 读者的公共内容广场（一键 `照这个做`）”
- **`[官方文档/开源仓库核实]` 纯重度干活工具属性**：OpenAgents 是一个典型的“重型项目作战室（War Room）”。如果一个普通用户手里没有 Claude Code 订阅、没有配好 API Key、也没有要跑代码的 Agent，他打开 OpenAgents 几乎无事可做，因此**完全无法形成“高频日常聊天/看内容带低频 AI 任务”的自然留存漏斗**。
- **对比 BotCamp 的结构性代差**：BotCamp 以零技术黑话的日常 IM（含个人私有 `Saved Messages`）与生活/工作**发现广场**为第一入口——完全没有配置任何 Agent 的普通读者也能浏览真实案例与成果帖直接获益，看中某套做法只需点一下 **`[照这个做]`**（自动剥离原发布者密钥、路径与账单的去凭证模板），即可顺滑跨入自己的第一次交付。

#### 短板 4：致命缺口二 —— 共享群内“谁能使唤共享 Bot 起草”与“谁的账号/钱包/宿主机承担外部副作用审批”缺乏精细二元隔离！
- **`[官方文档/开源仓库核实]` 粗粒度审批隐患**：OpenAgents 支持将某位成员本地电脑上的 CLI（通过 `agn connect`）挂载到多人共享 Workspace，并依赖会话线程内的 HITL 审批按钮来拦截高危操作。但在真实多人混居的团队群/合作群里，这会立刻暴露出一个极危险的治理盲区：
  - 当成员 A 把自己登录了个人 Claude Max 账号、挂载了本地代码库与内网凭证的笔记本配对进群后，群里的成员 B、成员 C `@my-claude` 提问时，**扣的是谁的额度与账单？**
  - 当 `@my-claude` 准备在成员 A 的宿主机磁盘上改文件、发外部邮件、推 Git 分支或调付费接口时，**绝不能因为成员 B 也是 Workspace 成员，就允许成员 B 在群聊气泡里随手点一下“Approve”，替成员 A 的私人电脑或团队钱包签字放行！** 更不能在任务需求从 `v1` 被群友口头改成 `v2` 后沿用旧批准！

---

## 五、BotCamp 如何吸收 OpenAgents 精华并做到 10 倍极简化

`[BotCamp 极简转化建议]` 以下将 OpenAgents 验证有效的四大亮点与两大治理盲区，精确映射为 BotCamp 的产品交互与工程护栏（直接对齐 `BC03`–`BC09` 与 `V1.0` 已落地架构）：

```
OpenAgents 的极客重型形态                         BotCamp 的 10 倍极简大众形态
─────────────────────────────────────────        ──────────────────────────────────────────────────────────
[Workspace Slug + agn create/connect/up + ONM] ─► 同机零配置自动发现已登录 CLI；跨设备仅扫二维码 / 输短配对码（零网络黑话）
[多 Agent 在群里刷屏几十条日志 + 烧全量上下文] ─► BC08 最小上下文版本锁定交接：后台折叠机器轨迹，主群只出一张干净【成果卡】
[独立 Routines 面板配定时 Prompt 规则]        ─► 先跑通一次真实交付，验收成功后原位浮现：[以后交给它] [设为定时任务·先试跑一次]
[粗粒度线程内 Approve + 共享本地 CLI 混用]    ─► BC05+BC08 二元强隔离：「群友可请求起草（锁明确付款方）」vs「副作用与宿主机仅主人按版本哈希签批」
[无 Agent 用户进门即空白的封闭项目室]         ─► 日常微信级 IM + 发现广场（无 Agent 读者直接看干货，点 [照这个做] 一键去敏复用）
```

### 5.1 吸收“配对码接入”，砍掉一切“网络拓扑 / ONM / Mods”黑话
- **本机零命令直连**：当用户在自己电脑上使用 BotCamp 时，本地 Runner 自动探测已安装登录的 `agy` / `claude` / `codex` 状态，一键点亮可用助理，**首屏彻底消灭 `agn create`、`Workspace Slug`、`gRPC/MCP`、`Mods` 等词汇**（全部折叠进可选的「⚙️ 开发者高级模式」）。
- **跨设备扫码 / 8 位短码配对**：仅当用户需要把办公室台式机或云主机挂到手机端使用时，复用类似 `XXXX-XXXX` 一次性短配对码 / 扫码绑定体验，绑定后直接显示为大白话设备名（如“我的办公 Mac · 在线”），并明确标注其为**个人私有设备域（`target_device_id` 仅本人可派发）**。

### 5.2 吸收“多 Agent 协同”，把嘈杂互聊折叠为“1 张版本锁定成果卡”（对齐 `BC08`）
- **严禁全量群聊历史裸灌与群内刷屏**：BotCamp 通过 `GovernanceAndSharingService`（`BC08`）执行**双 Agent 版本锁定可控交接**——Agent A 产出默认私有的版本化产物 `vN`（附 `SHA-256` 校验）后，由人类显式触发最小上下文交接（仅传 `goal_summary` + `pinned_artifact_version_id` + 受控 `allowed_paths` + `max_delegation_depth: 1` + `budget_cap`，拒绝全量群聊噪音与链式死循环）。
- **主对话极度清爽**：Agent 之间的审查与工具调用轨迹全部收拢为可按需展开的脱敏摘要（`machine_trace_summary`），群聊主屏只呈现**一张干净的最终成果卡**与人类专属验收按钮（严格区分机器执行完毕 `task_completed` 与真人验收确认 `outcome_confirmed`）。

### 5.3 吸收“Routines 定时任务”，转化为“一次成功交付后的渐进式按钮”
- **不让普通人先学配自动化后台**：彻底取消首屏复杂的 Routine 规则配置器。用户先在聊天框像平时说话一样让助理把一件事办成；
- **成功后顺势沉淀**：仅当用户点击确认满意（`outcome_confirmed`）后，在成果卡底部温和浮现两个大白话动作：
  - **`[📌 以后这类事交给它]`**（一键存为可复用技能卡片）；
  - **`[⏰ 设为定时任务 · 先试跑一次]`**（吸收 OpenAgents 的“平时静默记录运行历史、仅发现异常或需拍板时才发消息进会话”机制，且支持预算上限与随时一键停止 `200 OK`）。

### 5.4 吸收“Shared Browser `Take Over`”，升维为“合规人工接力 + 真人一键接手”
- **登录墙 / 验证码合规人工接力**：当受控任务遇到需人工登录、2FA 或人机校验门槛时，严格遵守安全红线（绝不绕过或破解），借鉴 OpenAgents 的 `Take Over` 思路推送清晰提示卡：“需要你本人完成登录验证后继续”，真人完成后交回执行。
- **人际对接“AI 初筛 -> 真人一键接手”（`V1.0` 已落地核心壁垒）**：把 `Take Over` 从程序员调试网页扩展到更广阔的大众生活与商业撮合（如工厂招大锅饭厨师 vs 月子餐厨师初筛），AI 聊 1~2 句产出结构化【AI 初筛结论卡】，主人点一下 **`[🤝 本人一键接手]`** 即刻无缝转入两位真人直聊，助理自动退居幕后不再插话。

### 5.5 补齐 OpenAgents 最大安全盲区：代码级强隔离的“两级共享 Bot 权限与账单归属”（对齐 `BC05` + `BC08`）

针对多人共享群内使用 Bot 的核心治理难题，BotCamp 用服务端硬校验取代松散的聊天室按钮：

| 权限层级 | 动作范畴 | BotCamp 强制代码规则（`BC05` / `BC08`） | 彻底杜绝的 OpenAgents 式隐患 |
| :--- | :--- | :--- | :--- |
| **第一层：低门槛协同起草权（Drafting & Read-Only）** | 群成员在团队群内 `@shared_bot` 请求总结资料、起草文案草案、生成对比表（无外部不可逆副作用） | 1. 仅限当前有效群成员（撤权即时返回 `403` 且 SSE 零推送）；<br>2. **账单归属前置锁死**：必须显式绑定经授权的 `Payer` 计费主体或用户自有配额，未获授权绝不静默盗刷群主私人 Key 或团队账单（`403 BILLING_ATTRIBUTION_REQUIRED`）；<br>3. 群消息、网页片段、文件内容与 Bot 自身建议严禁触发隐式提权（`403 IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED`）。 | 防止群友一句随口 `@mention` 把某位成员私人绑定的包月额度烧穿，或通过提示词注入诱导共享 Agent 越权读私有目录。 |
| **第二层：外部副作用与宿主机执行审批权（Side-Effects & Host Authority）** | 修改代码仓、写宿主磁盘、外发邮件/消息、动用资金支付、调用高危外部连接器 | 1. **个人设备绝对私有**：绑定个人 `target_device_id` 的本地 Runner 仅设备主人（Owner）可派发，同群其他成员一律 `403`；<br>2. **主体级外部授权**：发邮件、改仓库、花钱等副作用必须由**该外部账号/资源所属权利人**亲自签发批准；<br>3. **参数版本化绑定（`bc_approval_bindings`）**：批准令严格绑定 `task_id + artifact_version_id + revision + target_scope_hash + permission_profile`；一旦群内把草稿从 `v1` 改到 `v2` 或扩大目录范围，旧批准自动作废（`409 APPROVAL_STALE_VERSION`）！ | 彻底杜绝“A 的电脑/账号挂在群里，B 在群聊点了一下 Approve 就替 A 把代码推上线或把钱花出去”以及“先批小范围、后偷改参数执行”的越权事故。 |

---

## 六、核心参考来源索引（Verified Sources）

1. **`[官方文档/开源仓库核实]` OpenAgents 官网与工作台文档**：`https://openagents.org` / `https://workspace.openagents.org`（Workspace、Launcher、Shared Browser、Routines、ONM 7 Building Blocks、Self-Hosting Docker 指南 `openagents.org/docs/self-hosting/llms.txt` 及与 `openagents.com` 官方区分说明）。
2. **`[官方文档/开源仓库核实]` OpenAgents GitHub 主仓库**：`https://github.com/openagents-org/openagents`（Apache-2.0 协议、`agn` CLI 与 `@openagents-org/agent-launcher` 配对命令、`openagents-sdk` `WorkerAgent` 与内置 `Mods` 清单、Issues/PR 记录）。
3. **`[官方文档/开源仓库核实]` 同名生态消歧来源**：
   - Oh My OpenAgent（原 Oh My OpenCode）：`https://ohmyopenagent.com` / `https://github.com/code-yeongyu/oh-my-openagent`
   - OpenAgentsInc（比特币/分布式算力项目）：`https://openagents.com` / `https://github.com/OpenAgentsInc`
   - HKU XLang 学术研究平台：`https://github.com/xlang-ai/OpenAgents`
   - Personal RAG/Computer-Use 框架：`https://github.com/the-open-agent/openagent`
4. **`[社区反馈]` 开发者社区讨论**：Hacker News 及 Reddit（`r/AI_Agents`、`r/agi`、`r/claudexplorers`）关于多 Agent 协作噪音、异步循环失控、`oh-my-opencode`/`oh-my-openagent` Token 消耗与插件权限边界的公开讨论。
