# Paseo (`paseo.sh` / `getpaseo/paseo`) 深度竞品拆解与 BotCamp 极简转化报告

- **调研对象**：Paseo（官网 `https://paseo.sh` · 核心仓库 `github.com/getpaseo/paseo` · 中继仓库 `github.com/getpaseo/paseo-relay` · 触发中枢 `github.com/getpaseo/hub` / `hub.paseo.sh`）
- **调研日期**：2026-12-06
- **认识论诚实与证据边界声明（Epistemic Honesty Declaration）**：
  1. 本机核查确认 `/Applications/Paseo.app` **未安装**，本文**绝不伪造任何本机 Electron/iOS 客户端实机跑分、UI 帧率或本地语音延迟实测数据**。
  2. 全文严格区分三类信息标签：
     - **`[官方文档/开源仓库核实]`**：经 `paseo.sh` 官方文档、`github.com/getpaseo/*` 源码仓与发行说明、Apple App Store / Google Play 上架信息交叉核实的客观事实；
     - **`[社区反馈]`**：来自 Hacker News（Show HN 讨论串及多款 Agent 开发环境对比帖）与开源社区的真实开发者评价与痛点反馈；
     - **`[BotCamp 极简转化建议]`**：结合 BotCamp 现有架构（`apps/runner`、`DeterministicSetupModal`、`ImStage` 决定卡、`BC01/BC03/BC05/BC07/BC09` 契约）提炼的 10x 降维吸收方案。

---

## 一、产品定位与核心命题（Product Positioning & Core Thesis）

### 1.1 命名渊源与核心命题 `[官方文档/开源仓库核实]`
- **“离开办公桌去散步（Walk away from your desk）”**：*Paseo* 在西班牙语中意为**“散步、溜达”**。该项目由独立开发者 **Mohamed Boudra**（GitHub `boudra`，无传统 VC 机构绑架的自筹开源项目）发起，最初形态是一个供开发者在户外散步时通过按键语音（Push-to-Talk）与 **Claude Code** 对话讨论代码架构的工具，随后演进为跨设备、多编码 Agent 统一编排环境（Agentic Development Environment, ADE）。
- **核心架构主张**：**隐私优先（Privacy-first）+ 本地自托管守护进程（Self-hosted Daemon）+ 全端原生表面（Desktop / Web / CLI / iOS / Android）**。不强制注册云端账号、零遥测追踪、不把用户源码仓库强行上传到第三方云沙盒，而是直接驱动用户自己机器上已安装并认证的第一方编码 CLI。

### 1.2 全平台客户端与支持的 Agent 生态 `[官方文档/开源仓库核实]`
Paseo 采用 `getpaseo/paseo` TypeScript 单体仓库（Monorepo）构建，围绕后台守护进程连接五类交互表面：

| 层级 / 组件 | 仓库包路径 / 分发形态 | 核心职责 |
|---|---|---|
| **本地/远端守护进程（Daemon）** | `packages/server`（默认端口 `6767`，状态目录 `~/.paseo`） | 管理 Agent 进程生命周期、Git Worktrees、端口探测、WebSocket API 与内置 MCP Server |
| **命令行（CLI）** | `packages/cli`（`@getpaseo/cli`） / Docker `ghcr.io/getpaseo/paseo:latest` | 终端启停任务（`paseo run / ls / attach / send / stop`）、无头部署与扫码配对（`paseo daemon pair`） |
| **桌面端（Desktop）** | `packages/desktop`（Electron：macOS / Windows / Linux） | 内置自动拉起本地 Daemon，提供分屏终端、Diff 审查、内置预览浏览器与插件侧栏 |
| **原生移动端（Mobile）** | `packages/app`（Expo / React Native）<br>• iOS：*Paseo - Remote Coding Agents*（开发者 *Mohamed Boudra Ziani*）<br>• Android：*Paseo - Claude Code & Codex* | 手机端流式查看日志、审批工具权限、语音口述指令、审查代码 Diff 与查看端口预览 |
| **Web 端与中继层** | `packages/website` + `packages/relay`（配套独立 Elixir 仓 `getpaseo/paseo-relay`） | 浏览器直连 UI，以及基于 Curve25519 + Noise NK 的端到端加密盲中继 |

- **多 Provider 无锁定接入（BYO Subscriptions）** `[官方文档/开源仓库核实]`：
  - **原生直连适配器**：自动探测本机已登录的 **Claude Code**、**Codex**、**GitHub Copilot**、**OpenCode**、**Pi / Oh My Pi (OMP)**、**Antigravity（通过 `agy` CLI 走 ACP）**、**Muse Code**、**fx**、**Hoplite**。
  - **通用 ACP（Agent Client Protocol）目录**：支持接入 **Cursor、Gemini CLI、Cline、Amp、Qwen Code、Kimi、Devin CLI、Hermes** 等 30+ 款遵循 ACP 协议的编码工具。

---

## 二、核心功能与技术架构深度拆解（Verified Feature & Architectural Highlights）

### 2.1 零账号本地 Daemon + 可选 E2EE 盲中继配对机制 `[官方文档/开源仓库核实]`

Paseo 在技术圈口碑最突出的设计，是解决了**“出门在外如何用手机安全连回家里/公司的本地 Agent，既不用把代码传上云，也不用折腾公网 IP 和路由器端口映射”**这一难题：

```mermaid
sequenceDiagram
    participant D as 本地/VPS Paseo Daemon (端口 6767)
    participant R as E2EE 盲中继 (relay.paseo.sh / Elixir OTP)
    participant M as 手机端 Paseo App (iOS / Android)

    Note over D: 首次开启中继生成持久 Curve25519 静态密钥对
    D->>R: 主动发起出站 WebSocket 注册 serverId（无需入站端口映射）
    D-->>M: 终端/桌面展示二维码: https://app.paseo.sh/#offer=<公钥与路由信息>
    Note over D,M: 关键隐私设计：公钥置于 URL # Fragment 中，浏览器绝不发送给 Web 服务器
    M->>R: 扫码解析 #offer，生成临时密钥对并连接对应 serverId
    M<<->>D: 经由中继完成 Noise_NK_25519_ChaChaPoly_SHA256 握手 (e2ee_hello / e2ee_ready)
    M<<->>D: 后续全双工帧采用计数器 Nonce ChaCha20-Poly1305 端到端加密传输
```

- **密码学与架构细节** `[官方文档/开源仓库核实]`：
  1. **默认关闭、显式开启**：中继默认不启用；仅当用户运行 `paseo daemon pair`（或 `paseo --relay` / 桌面端开启远程配对）确认后，Daemon 才会生成持久化 **Curve25519** 密钥对并向中继发起纯出站连接。
  2. **URL `#` Fragment 零泄露传递**：配对链接形如 `https://app.paseo.sh/#offer=...`，利用 HTTP 规范中 `#` 锚点片段不随请求发往服务器的特性，避免静态公钥与配对凭据被 Web 网关日志截留。
  3. **Noise NK 握手与盲管道**：客户端与 Daemon 执行 **`Noise_NK_25519_ChaChaPoly_SHA256`** 握手，中继服务（开源仓库 `getpaseo/paseo-relay`，早期曾采用 Cloudflare Durable Objects，现演进为基于 **Elixir/OTP + Cowboy/Ranch + Syn** 跨节点路由锁定的分布式 WebSocket 中继）仅作为不可信盲管道（Untrusted Blind Pipe），只能观测到 IP、包大小、时间戳与路由 `serverId`，无法解密任何消息、代码补丁或终端输出。
  4. **Tailscale 直连替代路径**：若极客用户拒绝经过任何公共中继，可在初始化时拒绝 Relay，开启 Tailscale 后在手机端 `Settings → Add host → Direct connection` 手动填入 Tailscale IP（`100.x.x.x`）与端口 `6767`。

- **四种远程连接范式横向对比** `[官方文档/开源仓库核实]` + `[BotCamp 极简转化建议]`：

| 连接方式 | 用户操作步骤数 | 网络/防火墙门槛 | 隐私与安全边界 | 对非技术普通用户的友好度 |
|---|---|---|---|---|
| **传统端口映射 / 内网穿透（`frp` / `ngrok`）** | 6–10 步（改光猫/路由、配域名、设鉴权） | 极高（受限于 CGNAT、公司防火墙） | 一旦弱口令暴露端口，等同公网裸奔本机 Shell | 极差（普通人 100% 放弃） |
| **手工复制 Token / 环境变量（如手填 `bcc_*`）** | 4–6 步（查终端、跨设备发微信/备忘录粘贴） | 中（仍需双端网络互通或同局域网） | 令牌极易残留在聊天记录或剪贴板中泄露 | 差（满屏黑话与长串密钥） |
| **Tailscale / WireGuard 组网直连** | 4–5 步（双端装 VPN、登录 tailnet、查 `100.x` IP 填端口） | 低（NAT 穿透成熟，但占用系统 VPN 槽位） | 端到端 WireGuard 加密，不经业务中继 | 中偏低（普通人不懂什么是 `100.x.x.x:6767`） |
| **Paseo 扫码 + `#offer` + Noise NK 盲中继** | **2 步（电脑出码 → 手机一扫即连）** | **零配置（纯出站 WebSocket）** | **中继零知识盲转发**（仅暴露路由元数据） | **开发者中最佳**（但仍暴露“添加 Host / Daemon”概念） |

### 2.2 移动端“散步模式”与本地优先语音控制（STT/TTS） `[官方文档/开源仓库核实]`
- **注意力感知推送（Attention-Aware Push Notifications）**：
  - 通过内置 *Phone notify* 插件（v0.16.1+）与 Daemon 维护的 `push-tokens.json`（经 Expo Push 通道投递），在三类关键节点唤醒手机：**任务完成（`finished`）**、**运行报错（`error`）**、**等待人类权限审批或输入（`permission`，如执行高危 Shell 或写文件确认）**。
  - **防打扰焦点策略**：Daemon 实时感知客户端焦点状态——若用户当前正在桌面端或手机端盯着该 Agent 会话窗口，系统自动抑制冗余推送，仅在真正离开屏幕时发通知。
- **本地优先语音栈（Local-First Voice Control）**：
  - 默认在设备本地 CPU 上通过 **Sherpa ONNX** 运行离线语音识别与合成（集成 **NVIDIA Parakeet** 做 STT 语音转写、**Kokoro** 做 TTS 语音播报），无需额外付费配云端语音 Key；同时也允许按需切换至 OpenAI 兼容的云端语音接口。
  - 语音推理直接复用本机已认证的编码 CLI（如 Claude Code / Codex），通过内部隐藏会话与 MCP stdio 桥接处理口述架构讨论。

### 2.3 并行 Git Worktrees + 自动发现预览 URL + 分屏 Diff + MCP 子 Agent 编排 `[官方文档/开源仓库核实]`
- **并行 Git Worktrees 隔离（`$PASEO_HOME/worktrees/`）**：
  - Paseo 以 **Workspace（工作区）** 而非扁平聊天串组织任务。开启 Worktree 隔离后，每个并发 Agent 自动在独立分支与独立目录（注入 `$PASEO_WORKTREE_PATH`）中改代码，互不踩踏；**Worktrees View** 统一追踪由 Paseo、Claude Code 或原生 `git` 创建的所有工作树及其相对 `HEAD` 的增删行数。
- **自动端口扫描与预览 URL 映射（Ports & Built-in Browser）**：
  - Daemon 每隔数秒自动扫描本机监听中的 TCP 端口，根据进程工作目录或 Docker Compose 目录自动归属到对应 Workspace，并向子服务注入 `$PASEO_PORT`、`PASEO_URL` 与 `$PASEO_SERVICE_<NAME>_URL`。
  - **Ports 面板**将服务划分为 `Devbox (localhost)`、`Tailnet` 与 `Public`（可调用 Cloudflare Tunnel 或 Tailscale Funnel 暴露临时外网预览链接）。内置浏览器支持直接在预览界面**打视觉图钉/批注截图（Visual Pins & Annotations）**并一键喂回给当前编码 Agent 返工。
- **分屏/行内 Diff 批注与内置多 Agent 技能**：
  - 支持在分屏或行内 Diff 上直接框选代码行写评审意见并回传给 Agent；
  - 通过内置 MCP（`daemon.tools`：`orchestration` / `schedules` / `changeRequests` / `browser`）向编码 Agent 注入编排能力，提供 `/paseo-handoff`（跨模型交接，如 Claude 规划 → Codex 实现）、`/paseo-advisor`（拉起第二模型给独立评审意见）、`/paseo-committee`（多模型会诊排查疑难 Bug），并原生对接 `skills.sh` 与本地 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`。

### 2.4 无头 CLI / VPS 守护管理、防休眠与 Paseo Hub 外部触发器 `[官方文档/开源仓库核实]`
- **应对“合上笔记本电脑任务就断”的两种工程方案**：
  1. **本机防休眠插件（*Keep Awake*）**：在有活跃 Agent 或子 Agent 运行期间，自动调用 macOS/Windows 电源断言或 Linux `systemd` / GNOME 空闲抑制器阻止机器休眠，任务结束后自动释放；
  2. **无头 VPS / 家庭服务器常驻**：在 Hetzner 等 Linux VPS 上通过 `npm install -g @getpaseo/cli` + `systemd` 服务或 `ghcr.io/getpaseo/paseo:latest` Docker 容器常驻运行 `6767` 端口，笔记本合盖后手机依然能随时连上 VPS 上的 Daemon。
- **Paseo Hub（`hub.paseo.sh` / `npx @getpaseo/hub`）**：
  - 位于单个或多个 Paseo Daemon 之上的事件触发层，支持在仓库 `.paseo/triggers/*.yml` 中声明触发规则并通过 `paseo hub deploy` 部署，打通 **GitHub、Linear、Slack、Discord、Cron 定时计划与入站 Webhook** 自动唤醒底层机器上的编码 Agent。

---

## 三、开源许可、定价与商业模式核实（Pricing & Commercial Model）

### 3.1 许可证演进核实 `[官方文档/开源仓库核实]`
- **早期版本**：项目在 Hacker News 首发阶段曾采用传染性较强的 **AGPL-3.0** 协议（部分早期 HN 存档帖仍显示 AGPL-3.0）。
- **当前正式许可**：官方已将核心仓库 **`getpaseo/paseo`**、中继仓库 **`getpaseo/paseo-relay`** 与触发中枢 **`getpaseo/hub`** 全部正式重授权（Relicensed）为宽松的 **Apache License 2.0**，大幅扫清了企业内部部署与二次商业集成的合规障碍。

### 3.2 定价矩阵核实（截至当前官网 `paseo.sh` 公开标准） `[官方文档/开源仓库核实]`

| 模块 / 版本 | 当前价格 | 包含权益与计费边界 | 模型与算力由谁承担 |
|---|---|---|---|
| **Paseo Core 全家桶**<br>（Daemon + Desktop + Web + CLI + iOS/Android App + 默认公共 E2EE Relay `relay.paseo.sh`） | **$0（100% 免费开源 · Apache-2.0）** | 不限连接设备数、不限本地 Worktrees 数、零功能墙、无需注册账号即可使用全部核心客户端与默认加密中继 | **用户自备硬件 + 自有 CLI 订阅/API Key**（零 Token 抽成） |
| **Paseo Hub 自托管版**<br>（`npx @getpaseo/hub` / Docker Compose） | **$0（免费开源 · Apache-2.0）** | 自带嵌入式数据库或外接 PostgreSQL；不限触发运行次数、不限团队席位 | 用户自备服务器与自有模型账号 |
| **Hosted Hub 免费版**<br>（`hub.paseo.sh` 官方云托管触发层） | **$0 / 月**（免信用卡、不过期） | **1 个控制台席位** + **每月 50 次外部事件触发运行**；含 GitHub / Linear / Slack / Discord / 定时任务 / Webhook 托管接入 | Agent 仍在用户自己的本地电脑或自有 VPS Daemon 上跑（官方不卖云主机算力） |
| **Hosted Hub Pro 版**<br>（`hub.paseo.sh` 团队进阶版） | **$15 / 席位 / 月** | **无限次触发运行**、不限席位上限、支持团队成员邀请。<br>**亮点席位规则**：仅登录 Hub 后台的成员与待接受邀请计入付费席位；**仅在 Slack / Discord / GitHub 里触发机器人的普通同事不占付费席位**！ | 同上，算力与大模型费用完全由用户自有设备与账号承担 |

---

## 四、核心优势 vs 尖锐短板剖析（Strengths vs Sharp Weaknesses）

### 4.1 经核实的四大标杆优势
1. **业界最优雅的“零云端源码上传”手机配对体验** `[官方文档/开源仓库核实]` + `[社区反馈]`：二维码 + `#offer` URL 片段 + Curve25519 Noise NK 端到端加密盲中继，做到了“像连蓝牙耳机一样把手机连上本地 CLI”，在 HN 社区与同类工具（Conductor、Superset、OpenChamber、T3 Code）对比中被公认为移动端完整度与隐私设计标杆（GitHub 累计突破 2.6 万 Star）。
2. **真正可离桌散步的移动端完成度与本地语音闭环** `[官方文档/开源仓库核实]` + `[社区反馈]`：不是阉割版只读监控器，而是能在手机上流畅审批工具调用、用 Sherpa ONNX 本地离线语音口述需求、审阅分屏 Diff 并伴随焦点感知防骚扰推送。
3. **纯粹的 BYO-CLI 中立性与并行工程人体工学** `[官方文档/开源仓库核实]`：不强卖二次封装 Token，复用开发者现成的 Claude Max / ChatGPT Plus / Copilot / Antigravity 额度，并用 Git Worktree + 自动端口探测解决了多 Agent 并发改坏同一工作目录的痛点。
4. **克制诚实的 Hub 商业计费边界** `[官方文档/开源仓库核实]`：“只在 Slack/GitHub 触发任务的人不收席位费”与 BotCamp `BC01/BC10`“Bot 不占席位、受限互动访客免费”的公平商业哲学高度一致。

### 4.2 面向大众与团队协作的六大尖锐短板
1. **本质仍是“一个人的远程终端遥控器（1-Person Developer Remote Control）”** `[官方文档/开源仓库核实]`：
   - Paseo 的整个心智模型是**“一个程序员遥控自己名下的多台机器和多个 CLI 进程”**。它没有多人 + 多 Agent 共处的日常聊天群组，没法让产品经理、运营、工厂主管、设计师或客户直接坐在同一个微信/Telegram 式的会话房间里自然对话、接力修改或一键真人工单接手（`takeover`）。
2. **高度绑定“代码仓库 + Git Diff + 终端日志”，缺乏非代码交付物的指点修改闭环** `[官方文档/开源仓库核实]`：
   - 所有评审原语都围绕 Git 分支、Unified/Split 代码补丁、TCP 端口号与 Pull Request 构建。一旦面对普通大众与中小团队90%的真实日常任务——如**招聘语义初筛结论卡（“200人食堂大锅饭快炒厨师 vs 月子餐营养师”）、活动策划文档、报价表格、轻量宣传页的局部指点修改**——普通用户面对满屏 `Worktree`、`Daemon`、`MCP`、`ACP`、`Port 6767` 黑话会瞬间迷失。
3. **“把一次成功经验变成可复用团队助理”的门槛极高** `[官方文档/开源仓库核实]`：
   - 在 Paseo 中若想让某个任务定期执行或供同事触发，用户必须额外部署或注册 **Paseo Hub**，编写 `.paseo/triggers/*.yml` 配置文件并敲命令 `paseo hub deploy` 或配置 Webhook——完全不具备“聊天里刚做成一件事，顺手点一下 `[以后这类事交给它]` / `[设为定时 · 先试跑一次]`”的零配置转化能力。
4. **零内容广场、零“无 Agent 纯读者路径”、零一键脱敏复用（“照这个做”）** `[官方文档/开源仓库核实]`：
   - 没有运行中的 Daemon 和已付费认证的编码 CLI，打开 Paseo 就是一片空白连接页。它完全缺失公开内容频道、免配 Agent 收藏检索留存轨（BotCamp `BC03`）以及自动剥离私钥/路径/账单绑定的公开模板一键复用闭环（BotCamp `BC09`）。
5. **笔记本合盖休眠的运维负担仍转嫁给个人，且底层流稳定性偶有毛刺** `[官方文档/开源仓库核实]` + `[社区反馈]`：
   - 要么开 *Keep Awake* 强行不让笔记本休眠（合盖塞进背包发热耗电或仍被系统强制挂起），要么自己去买 Hetzner VPS、配 `systemd`/Docker、并在无头 Linux 服务器上折腾各种 CLI 的浏览器 OAuth 登录态续期！此外 HN 社区用户亦反馈部分 Provider（如 OpenCode）偶发输出流卡死（stream hangs）及特定 CLI 会话状态恢复（session resumption）存在边界摩擦。
6. **缺乏多人协作下的细粒度权限与费用归属隔离护栏** `[官方文档/开源仓库核实]`：
   - 连上同一个 Paseo Daemon 即等同于共享该宿主机用户态 Shell 与全部本地凭据；缺乏像 BotCamp `BC05` / `PolicyEngine` 那样严格切分**“群里谁可以叫共享助理先起草方案”**与**“涉及外发邮件、花钱、改正式文件时必须由谁的真实账号在绑定参数版本下拍板（`approve_human` + `409 APPROVAL_BINDING_MISMATCH`）”**的双层治理机制。

---

## 五、BotCamp 如何吸收 Paseo 精华并做到 10x 极简降维（`[BotCamp 极简转化建议]`）

BotCamp 的北极星定位是**“以人为主、AI 为辅的大众化聊天内容与多主体协作平台”**。我们绝不把 Paseo 的极客面板（Worktree 列表、端口路由表、YAML 触发器）照搬进首屏，而是将其最硬核的四项工程巧思“消化在幕后、极简在台前”：

| Paseo 的高光原语 | Paseo 仍留给用户的复杂度 | BotCamp 10x 极简降维方案（对应落点模块） |
|---|---|---|
| **扫码 + `#offer` + Noise NK 端到端配对** | 用户仍需理解添加 Host、管理多台 Daemon 与区分 Relay / Tailscale | **「同账号零感自动发现 + 手机扫码一键绑定本机」**<br>1. 桌面端与手机登录同一 BotCamp 账号时，Runner（`apps/runner/src/cli.ts`）通过账户级短期注册自动显示 `🟢 我的电脑在线`，**0 步输入 IP/端口/密钥**；<br>2. 跨设备或命令行无头接入时，在 `DeterministicSetupModal.tsx` 与 `botcamp-runner pair` 提供 Paseo 同款**一次性二维码 + URL `#fragment` 零服务端落盘握手**，彻底消灭手拷 `bcc_dev_*` 令牌！ |
| **焦点感知推送（仅离屏且需介入时唤醒手机）** | 点开通知后仍落入 `Host → Workspace → Worktree → 终端流/Diff` 四层结构寻找上下文 | **「通知直达唯一拍板卡（Notification → 1 Decision Card）」**<br>1. 吸收焦点抑制策略：桌面端正在看当前会话时手机静音；仅在 `approve_human` 待拍板、`ArtifactVersion` 交付就绪或 `device_offline` 异常中断时发推送；<br>2. **点开通知直接定位到该聊天会话置顶的唯一决定卡/成果卡**（大白话展示：改什么、谁出钱、风险范围，底部仅 `[✅ 确认执行]` / `[✏️ 提修改意见]` / `[🤝 本人一键接手]`），并保留参数变更自动触发 `409 APPROVAL_BINDING_MISMATCH` 防篡改重审。 |
| **散步级语音口述输入（Walk-Away Voice UX）** | 需下载 ONNX 语音模型或配置 OpenAI 端点、理解隐藏会话与 MCP 桥接 | **「微信式按住说话 → 自然转任务与批注（语音绝不误触高危审批）」**<br>在 `ImStage.tsx` 输入栏提供零配置「🎙️ 按住说话」（优先调用系统原生/浏览器语音听写，本机 Runner 可选提供离线转写并如实标注语音处理路径）：用户遛弯时按住说一句“帮我把招厨师帖子里加上包吃住、月薪七千”，转写为可确认发送的自然语言任务或返工意见；**安全铁律：语音只能发起草拟或修改建议，任何不可逆外发与扣费拍板仍必须真人手指点击绑定参数的决定卡**。 |
| **Git Worktree 并发隔离 + 诚实加密边界** | 强迫用户管理分支工作树；合盖休眠需自购 VPS；E2EE 中继容易让外行误以为“大模型也看不见代码” | **「幕后隐形沙盒 + 休眠诚实兜底 + 数据路径三段式透明声明」**<br>1. **隐形隔离**：在 `apps/runner/src/managed-workspace.ts` 内部自动用独立快照/临时工作树隔离并发尝试，前台普通用户只看到清爽的 `成果卡 v1 / v2`（开发者按需点开右侧 `InspectorDrawer` 才看代码 Diff）；<br>2. **电脑合盖诚实兜底（`BC01/BC06`）**：绝不转假进度条，明确提示 `💻 你的电脑已合盖休眠（最后确认 14:02）`，并给出一键大白话选择：`[等电脑醒来自动继续]` 或 `[先用云端轻量助理起草文字版]`，无需普通人去租 VPS；<br>3. **诚实区分 E2EE 与平台同步边界（`BC01 Q2` / `BC07 Step 3`）**：在多人共享会话、公开广场与全文检索路径中**绝不虚假宣称 E2EE**；仅针对可选的「1 对 1 本地私密目录直连预览」可引入 Paseo 式 Curve25519 + Noise NK 加密通道，并在 `setup-data-path-card` 中一如既往把「留在本机 / 同步平台 / 发往模型厂商」三段边界写得明明白白。 |

---

## 六、参考来源索引（Primary & Community Sources）
1. `[官方文档/开源仓库核实]` Paseo 官方网站与文档中心：`https://paseo.sh`（涵盖 Daemon、E2EE Relay、Voice、Worktrees、Ports & Previews、MCP Orchestration、Skills 与 Paseo Hub 定价文档）。
2. `[官方文档/开源仓库核实]` GitHub 核心与配套开源仓库：`https://github.com/getpaseo/paseo`（Apache-2.0，由早期 AGPL-3.0 重授权）、`https://github.com/getpaseo/paseo-relay`（Apache-2.0，Elixir/OTP + Noise NK 端到端加密中继）、`https://github.com/getpaseo/hub`（Apache-2.0，外部事件与定时触发中枢）。
3. `[官方文档/开源仓库核实]` 移动应用商店公开页：Apple App Store *Paseo - Remote Coding Agents*（Mohamed Boudra Ziani）、Google Play Store *Paseo - Claude Code & Codex*。
4. `[社区反馈]` Hacker News（`news.ycombinator.com`）Show HN 发布帖及多款编码 Agent 编排器（Conductor / Superset / OpenChamber / T3 Code / Paseo）实战对比讨论串。
