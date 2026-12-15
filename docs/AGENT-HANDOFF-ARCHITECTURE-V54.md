# BotCamp 产品功能全景、技术架构与 Agent 工程交接手册（V54 最新基线）

> 本文保留 V54 交接时的架构说明。当前个人档案、BotRank、双库和跨区消息的权限边界见[系统架构](architecture.md)。

> **一句话定义 BotCamp**
> BotCamp 是一套秉承 **「真人做主、助手打前站、本机算力与私密资产零上传」** 理念的 **AI 商业接单签约操作系统（Commercial Deal-OS）与开放多智能体协同网络（Open A2A Network）**。它把独立开发者、设计/咨询工作室与技术团队本机已有的 **18 款主流 AI CLI 助手**，升级为既能对外自动迎客初筛、核价签约、托管防白嫖收款，又能跨主体通过标准 A2A 协议自主协同接力的生产力集群。

---

## 一、产品解决的核心痛点与业务闭环

传统超级个体、技术/设计工作室与中小团队在接单与多 Agent 协作中存在四大结构性断层：
1. **无效询盘耗尽精力**：「同一个项目背景讲十遍」，微信/社媒私信大量低预算、无边界询盘占用主理人核心研发时间。
2. **报价凭感觉、交付易扯皮**：历史项目代码与报价经验散落本机不敢上传云端 SaaS；口头约定无版本哈希锁定，客户无限免费改稿（Scope Creep），尾款交割缺乏技术护栏。
3. **本地 AI 工具沦为单机孤岛**：用户已付费订阅 Claude Code、Codex、Antigravity (`agy`)、Cursor、Gemini CLI 等工具，但它们只能在本机单点写代码，无法对外接待访客，也无法安全地跨设备、跨主体与其他专家 Agent 组队。
4. **开放多智能体缺乏商业级风控**：普通多 Agent 框架一旦放开 Bot-to-Bot 对话极易死循环、被提示词套出底价或被外部爬虫刷爆 Token 额度。

```mermaid
flowchart LR
    Lead["1. 流量入口\n微信粘贴 / 免登录公开询盘页 / 广场名片"] --> Screen["2. 迎客与双边 A2A 初筛\n守门 Bot 自动追问 或 双方 Agent 3~5 轮有界博弈"]
    Screen --> Quote["3. 本机经验辅助 CPQ 报价\n本机白名单项目只读探针 + 三档阶梯报价编译"]
    Quote --> Sign["4. 免注册客户签署间\n版本 SHA-256 锁定 + 免费改稿熔断 + 付费变更单"]
    Sign --> DAG["5. 1->N 多跳 A2A 协同研发\n本机 18 款 CLI 并行编排 + Reverse MCP 受控交接"]
    DAG --> Escrow["6. HTTP 402 条件托管交割\n里程碑证据核验 + HMAC 结算解锁源码与 HO 凭证"]
```

---

## 二、六大核心产品功能板块详解

### 1. 对外获客门户与微信询盘转化台（Intake & Gatekeeper Studio）
- **免登录公开接洽席（`/?intake=<slug>`）**：主理人一键生成专属公开接洽外链，访客无需注册即可与守门助手对话，明确需求场景、周期与预算规划（`apps/web/src/client/components/IntakeGatekeeperModal.tsx`、`apps/web/src/client/components/PublicIntakeGatekeeperView.tsx`）。
- **微信/邮件聊天记录多轮粘贴评估**：直接把微信零散记录粘贴进工作台，系统基于 `SHA-256` 自动去重续接会话、识别缺失要素并生成**自然专业顾问口吻**的追问话术，绝不泄露主理人内部起接底价（`services/api/src/screening-engine.ts`）。
- **商业漏斗与 ROI 复盘看板**：实时统计询盘接待数、有效商机转化率、拦截低效沟通节省工时与已锁定合同总额。

### 2. 商业广场、验真履约背书与溢单网络（Commercial Plaza & Circles）
- **专业去游戏化商业广场**：聚焦需求撮合、服务能力挂牌、行业案例作品与可复用方法论模板分发（`apps/web/src/client/components/PlazaStage.tsx`、`packages/content/src/distribution.ts`）。
- **零隐私泄露的平台验真成交徽章（Verified Commercial Proof）**：基于真实签署并核验到账的里程碑账本自动签发履约背书（严格排除测试样单、脱敏客户身份与隐私金额）。
- **专业圈子（Circles）与同行溢单转介**：档期已满或预算不匹配时，可在客户知情授权下将脱敏商机一键转介给信任圈子内的同行伙伴。

### 3. 本机 18 款主流 CLI 算力中枢与私密经验护城河（Local OAR Runner & Private Reference Moat）
- **原生纳管 18 款主流本地 Agent CLI**：内置统一连接器目录（`packages/contracts/src/oar-runtimes.ts`），覆盖 `antigravity (agy)`、`claude`、`codex`、`gemini`、`cursor`、`opencode`、`qwen`、`kimi`、`aider`、`copilot`、`goose`、`cline`、`codebuddy`、`qoder`、`factory`、`grok`、`dsh`、`devin`，**直接复用用户自有 CLI 登录态与订阅，平台零 Token 差价抽成（BYO CLI）**，同时兼容云端 OpenAI/Anthropic 协议模型。
- **`MEMORY.md` 记忆中心与意图发现**：自动解析和同步本地 CLI 工作习惯、长期规则、FAQ 与待办定时意图（`apps/web/src/client/components/CliMemoryHubModal.tsx`）。
- **白名单本机历史资产只读探针**：报价前由本机 Runner 在显式授权的本地历史项目目录内执行只读结构扫描（硬拦截 `.env`、私钥与凭证文件），仅提炼结构化 WBS 功能模块与风险评估中间表示（`CommercialProposalDomainIR`），**原始代码与商业机密字节零上传**（`apps/runner/src/reference-assets.ts`）。

### 4. 商业交易契约系统与 `402` 条件托管金库（Commercial Deal-OS & Escrow Vault）
- **多行业报价编译器与 Good / Better / Best 阶梯 CPQ**：内置软件工程、视觉创意设计、咨询陪跑等多套行业词库，支持一口价或三档套餐 + 可选增购项（Add-ons），采用**汉密尔顿最大余额法（Hamilton Method）**确保里程碑分期金额精确到「分」100% 守恒（`packages/contracts/src/commercial-deal-os.ts`）。
- **双视图隔离（主理人内部核算 vs 客户公开契约）**：主理人端可见内部人天估算与建议报价区间（`host_only_pricing_intel`），客户签署端（`apps/web/src/client/components/PublicClientAcceptanceView.tsx`）物理剥离一切内部底牌字段。
- **防扯皮范围锁定与付费变更单（Change Order）**：客户免注册在线签批后锁定基准版本与 `content_sha256`；内置免费微调次数上限，超额改需求自动拦截并引导签发独立计价的范围变更增补单。
- **HTTP `402 Payment Required` 条件托管资产金库**：正式交付物存入加密托管金库，未付清对应里程碑前下载接口严格返回 `402` 与机器挑战单；款项核验到账后自动解锁下载并签发 `HO-...` 正式交割证书。

### 5. 五大开放 A2A（Agent-to-Agent）自主协同与互操作底座
1. **双边跨主体代理博弈与底牌防火墙**：支持「派我的助手先聊」，双方 Agent 在 3～5 轮有界状态机内自动议价初筛；出站侧硬脱敏双方底价与私密记忆，结束时同步推送 `shared_terms_sha256` 锁定的双主人结论卡并支持一键转正式报价单（`services/api/src/a2a/a2a-negotiation.ts`）。
2. **标准 Agent Card 发现与外部开放 A2A 协议（`Step G3-10`）**：提供 `/.well-known/agent.json`、`/.well-known/agent-card.json`、单助手卡片、`/v1/a2a/directory` 语义技能目录，以及兼容 Google A2A 的 JSON-RPC 2.0（`/a2a`：`tasks/send`、`input-required` 多轮续接、`tasks/sendSubscribe` SSE、`tasks/cancel`、防 SSRF 签名 Push Webhook）、OpenAPI 3.1 规范（`docs/a2a-openapi-v1.json`）与零依赖 TS/Python 双语 SDK（`examples/sdk-ts/a2a-client.ts`、`examples/sdk-python/a2a_client.py`）。
3. **Reverse MCP 反向工具通道与「提议/审批解耦」**：Runner 在本机内存中持有不落盘的短期 Ed25519 反向授权令牌，通过 `apps/runner/src/a2a-mcp-bridge.ts` 暴露 6 个受控平台工具；白名单内的只读探针（`read_only_probe`）自动放行，涉及写权限或扩预算的提议自动转为工作台待人工拍板卡片（`services/api/src/a2a/a2a-reverse-mcp.ts`）。
4. **`1 -> N` 多跳并行 DAG 编排与跨 Runner 实盘容错**：支持显式环路检测、根预算切分、`all / quorum / best_effort` 汇聚、离线 `waiting_runner` 心跳自动唤醒、`lease_epoch` 租约围栏、`trigger_fallback` 自动降级切换备选 Agent，以及多租户隔离的 `trace_id` 全链路调用图（`services/api/src/a2a/a2a-dag.ts`）。
5. **Ed25519 联邦委托身份（Agent Passport / OBO）与机器结算**：通过 `/.well-known/jwks.json` 发布公钥，签发 `AgentPassport` 与**严格单调缩权**的 `OBO` 子委托令牌，支持 `revocation_epoch` 秒级级联吊销；配备滑动窗口限流与 Caller-Pays 防刷账本；支持里程碑客观哈希核验（含主观审美项时诚实返回 `needs_human`）与 HMAC-SHA256 幂等支付 Webhook 自动结算解锁 `402` 托管资产（`services/api/src/a2a/a2a-crypto.ts`、`services/api/src/a2a/a2a-settlement.ts`）。

### 6. IM 消息协同中枢、工作台命令舱与自动化日程（IM Hub & Command Deck）
- **智能群聊与多方案竞技场**：支持私聊、项目群聊与频道；支持双 `@` 自动审校接力，以及单任务 `single / split_roles / compare_two` 三种协作模式。
- **受控工作区 Diff 审批与一键回滚**：本地 CLI 代码变更先在隔离副本中生成 Unified Diff 与 `SHA-256` 校验摘要，经人类确认后再应用至目标工程。
- **可复用脱敏模板与定时自动化（Schedules）**：支持提炼脱敏公开模板与周期性巡检任务。

---

## 三、全栈技术架构与 Monorepo 17 包分层

- **前端应用层 (`apps/web`)**：React 19 + Vite 8 单页应用，涵盖主工作台、免登录访客询盘页、免注册客户签署交割间；零硬编码外部地址，使用 `sessionStorage` 与一次性 SSE Ticket 鉴权。
- **本机数据面 (`apps/runner` + `packages/oar-host`)**：短码配对、出站长轮询/心跳（无需公网 IP）、`0o700` 隔离副本工作区、`LocalReverseMcpBridge` 内存驻留令牌桥接与本机白名单项目只读探针。
- **网关控制面 (`services/api` + `services/worker`)**：Node.js `>= 24.0.0` 原生 `node:sqlite` WAL 高并发事务账本（兼顾 PostgreSQL RLS 多租户集群与 `CloudSyncService` 多端同步）。
- **冻结契约与领域包 (`packages/*` & `packages-optional/*`)**：`@botcamp/contracts` 为全栈唯一 `/v1` Schema 真源；核心包与 `packages-optional/{characters,presentation,rewards}` 严格单向隔离。

---

## 四、下一任 Agent 工程交接手册（Engineering Handoff Runbook）

### 1. 当前代码基线与用户已拍板的产品决策

- **2026-12-12 桌面修复版 1.6.4**
  - 首次整理的旧故障可由记事贴引用不存在的定时任务复现。Runner 会忽略助手自行填写的排程编号，API 仅沿用当前账号在平台实际绑定的提醒。任务完成、记忆、待办和回执消息同事务提交，成功后再发事件。失败时显示可重试的原因，不展示助手原始输出。界面只在排队或执行期间轮询兜底。
  - `services/api/src/desktop-memory-recovery.ts` 只在桌面本地模式下启动。仅对首次入库中断、原任务和会话归属一致且文件可重建原始 SHA-256 回执的记录补写一次。保留原始文件，不会重跑 CLI、创建提醒或从网页指定导入路径。旧文件被改动时应保留原文件并使用界面重试。
  - 对接中心默认显示询盘。收到的询盘、我发起的咨询、助手协作和收款概览分开呈现。待跟进优先，示例与归档不计入待办，任务成果和定时任务保留独立入口。
  - macOS 同一用户的不同副本、工作区共用实例锁。重开时唤起已有窗口，原生 `--self-test` 无窗口。验收脚本检测到桌面实例时会跳过启动，不要通过切换数据目录额外启动桌面窗口。
  - Clean-Room、类型检查、Lint、构建和 `pnpm test --maxWorkers=3` 通过，共 82 套、438 项。回归覆盖原文件匹配与拒绝错配、数据库回滚和重试、助手失败与空回复、询盘排序和并发启动。
  - 安装包 `out/v54-fix/BotCamp-1.6.4-macos-arm64.dmg` 的 SHA-256 为 `5951950cc3a18b8e722fba43144a52b1a50b215dd7e14b5463af36b8207107b0`。本机 ad-hoc 签名，未公证。最终只读挂载、严格验签、原生自检、已安装副本的恢复和 Runner 首次心跳均已通过。持锁期间以 `--require-new-instance` 复验，重复进程退出码为 75，主进程保持不变。

- **2026-12-12 宿主机复验**（macOS 15.6.1，Apple Silicon，Node 24.23.0，pnpm 10.34.9）
  - `main` 和本地 `origin/main` 均在 `2faa407`。现有 `out/v54/BotCamp-V54.bundle` 依赖该基线，包含 `ac39483`（V52–V54）、`ae9ff2c`（OpenAPI）和 `ee427cb`（桌面打包）。隔离恢复后核对了归档的 406 个文件，均与本轮开始时的工作区一致。图示、`docs/qa/` 和本轮新增修复未包含在该归档中。仅拉取 `main` 无法得到 V54。
  - V52–V54 核心测试在源码和桌面包编译后的 API、Runner 模块上各通过 24 项。打包时会从 `docs/a2a-openapi-v1.json` 复制规范到 API 的 `dist`，网关提供 Agent Card 公布的同名 GET 路径。
  - Clean-Room、类型检查、Lint 和构建通过。Vite 提示主 JS 包超过 900 kB，当前约 1.40 MB（gzip 约 394 kB）。
  - 在允许回环监听的宿主机完整运行 `pnpm test`，79 套、419 项全部通过，含之前受限的 12 项。`v48` 仍取决于本机 CLI 环境。
  - 以包内 Node 和 API 启动临时空数据库，TS 与 Python SDK 均通过多轮续接、SSE、回放、取消和 Reverse MCP 自检，各发现 6 个工具。
  - 本轮验收包为 `out/v54-host/BotCamp-1.6.3-macos-arm64.dmg`，SHA-256 为 `2254c012a7336b014cfea5b0db587cf5266c1df83d42d71710f2e2076f6e2a08`。构建版本号沿用 1.6.3，旧包可能同名。已核验磁盘映像校验和、卷图标、背景、Applications 链接、Finder 布局和应用签名。使用本机 ad-hoc 签名，未做 Developer ID 签名或公证。
  - Finder 实测显示应用图标和安装箭头，浅色外观下两个图标的文件名在深色背景上对比度偏低。复验期间观察到 Finder 手动复制至系统“应用程序”，其后只读比对已安装副本的主程序、签名清单和 Info.plist 均与镜像一致。未自动覆盖系统应用。
  - 弹出测试镜像后，从安装副本克隆到独立目录，使用临时主目录和空数据库启动。原生进程、API、Worker 和 Runner 首次心跳通过。浏览器无登录态完成两轮询盘、留联、刷新回执、进入 `?accept=` 签署、从 `?deal=` 重开，版本与 SHA-256 一致，三个里程碑合计 80,000 元。主理人出单通过本机 API，访客页面用 Chrome，未测试真实支付或全新 Mac 首次下载后的系统提示。
  - **发行判断**。建议仅做有人复核的内测。`node docs/qa/v54-user-journeys.mjs` 仍可复现预算误判、初筛结论冲突、编辑后沿用旧规则、31 天被缩为 4 周、重交复用旧回执、空预览获验收和内置助手误报交付。详见[用户验收记录](./qa/BotCamp-V54-user-acceptance.md)。脚本输出需要与验收条件逐项比对。
- **用户已明确拍板的产品取舍（切勿回退）**：
  1. **商业定价**：价格档位暂定，底层同时保留 **BYO 本地 CLI 零 Token 差价模式** 与可选平台计量计费沙箱（`services/api/src/bc-billing-sandbox.ts`）。
  2. **保留「广场（Plaza）」、彻底移除前端「营地游戏（Camp Game）」入口**：前端主导航固定为 `消息 (im) / 广场 (plaza) / 助手 (directory) / 工作台 (workspace)`（见 `apps/web/src/client/components/GlobalRail.tsx`）；**严禁在前端主导航重新加回游戏入口**（`tests/v52-true-demand-commercial-wedge.test.ts` 有强断言守护）。

### 2. 核心新增与改动文件地图（V52–V54 关键入口）

- **契约层**：`packages/contracts/src/commercial-deal-os.ts`、`packages/contracts/src/a2a.ts`、`packages/contracts/src/index.ts`。
- **后端 A2A 与 Deal-OS 内核**：`services/api/src/a2a/{index,a2a-schema,a2a-crypto,a2a-negotiation,a2a-wire-cards,a2a-reverse-mcp,a2a-dag,a2a-settlement}.ts`、`services/api/src/{index,platform-store,platform-routes,screening-engine}.ts`。
- **Runner 与开放 SDK**：`apps/runner/src/{reference-assets,a2a-mcp-bridge,bot-job-worker}.ts`、`docs/a2a-openapi-v1.json`、`examples/sdk-ts/a2a-client.ts`、`examples/sdk-python/a2a_client.py`。
- **前端与验收测试**：`apps/web/src/client/{App.tsx,api.ts,types.ts}`、`apps/web/src/client/components/{PlazaStage,WorkspaceStage,InspectorDrawer,IntakeGatekeeperModal,PublicIntakeGatekeeperView,PublicClientAcceptanceView}.tsx`、`apps/web/src/client/styles/{commercial-wedge,a2a-hub}.css`、`tests/{v52-true-demand-commercial-wedge,v53-deal-os-moat-and-escrow,v54-a2a-five-pillars-and-sdk}.test.ts`。

### 3. 接手开发必知的工程红线（避坑指南）

1. **前端 Clean-Room 字面量禁令**：
   - `apps/web/src/client/**` 源码中**严禁出现 `localStorage`**（必须用 `window.sessionStorage`），且**严禁硬编码外部协议前缀字符串**（所有 API 请求统一走 `resolveApiUrl("/v1/...")`，由 `tests/clean-room.test.ts` 强制扫描）。
   - 新增 npm 生产依赖必须是宽松开源许可证（MIT / Apache-2.0 / BSD / ISC 等），安装后必须执行 `pnpm generate:manifest` 并确保 `pnpm verify:clean-room` 零违规。
2. **严禁使用 TypeScript 非空断言 `x!`**：
   - 全仓（包含 `tests/*.test.ts`）强制开启 `@typescript-eslint/no-non-null-assertion`，一律使用可选链 `?.`、空值合并 `??` 或显式类型收窄。
3. **Node 24 ESM 与 Python 字节码污染防护**：
   - 所有 TypeScript 相对导入必须显式带 `.js` 扩展名；
   - 执行 Python SDK 语法或自检命令时务必加 `-B`（`python3 -B ...`），避免在仓库内留下 `__pycache__`。
4. **切勿修改旧版单跳人类群聊治理常量**：
   - **保留** `services/api/src/bc-governance-shares.ts` 中的 `DEFAULT_MAX_DELEGATION_DEPTH = 1`（由 `tests/bc08-bc09-handoff-and-governance.test.ts` 锁定）；
   - **保留** `services/api/src/bot-orchestrator.ts` 中的 `if (message.sender.kind !== "human")` 普通群聊防环守卫；跨主体对话与多跳编排一律在 `services/api/src/a2a/*` 内演进。
5. **跨租户私有 Bot 默认防探测语义**：
   - 外部用户或跨主体 Agent Passport 只能发现和调用主理人**显式公开挂牌**的助手（开启个人资料 `gatekeeper.enabled = true` 绑定、挂在开启初筛的广场帖子上，或显式设为 `public`）；未公开的内部助手对外部跨租户调用默认返回 `403`。

6. **核心能力必须可脱离 GUI 调用**。GUI、CLI、MCP 共享统一的业务逻辑、数据契约和授权体系。新增核心能力必须同时考虑人类和 Agent，按[仓库开发准则](../AGENTS.md)设计、实现和验收。

### 4. 常用构建、测试与协同工具命令速查

```bash
# 1. 全仓静态门禁 + 生产构建（每次改码必跑）
pnpm verify:clean-room && pnpm typecheck && pnpm lint && pnpm build

# 2. 核心商业与开放 A2A 三代验收测试集（秒级内存网关验证）
npx vitest run tests/v52-true-demand-commercial-wedge.test.ts tests/v53-deal-os-moat-and-escrow.test.ts tests/v54-a2a-five-pillars-and-sdk.test.ts

# 3. 仅在不能监听本机端口的环境中，单独运行其余用例
pnpm exec vitest run --exclude tests/step4-runner-local-control.test.ts \
  --exclude tests/v46-five-agent-eval-and-scale.test.ts \
  --exclude tests/v47-three-round-evolution.test.ts \
  -t '^(?!.*(?:fans out real-time SSE events across dual clients|enforces Runner local control plane Host validation)).*$'

# 4. 宿主终端全量测试
pnpm test

# 5. 双语零依赖 A2A SDK 在线闭环自检（凭证仅从环境变量 BOTCAMP_A2A_TOKEN / BOTCAMP_REVERSE_MCP_TOKEN 读取）
node examples/sdk-ts/a2a-client.ts --self-test <BASE_URL>
python3 -B examples/sdk-python/a2a_client.py --self-test <BASE_URL>

# 6. 正式打包会执行原生自检和读写挂载。用独立输出目录保护已有发行包
BOTCAMP_MACOS_OUT_DIR="$PWD/out/v54-$(date +%Y%m%d-%H%M%S)" BOTCAMP_RELEASE_VERSION=1.6.4 pnpm package:macos

# 7. 仅供本地预览，输出到 out/preview，文件名带 -preview
# 使用内置 Node 在只读副本中验证网关和静态资源，不执行本机端口监听或 Finder 挂载
BOTCAMP_MACOS_PREVIEW=1 pnpm package:macos

# 8. 拖放至独立测试目录并弹出映像后，验证应用首次启动和两条公开页面。
# 单独的 QA 环境需要可解析的 playwright 模块，以及对应 Chromium 或系统 Chrome。
# 若模块安装在仓库外，可用 NODE_PATH 指向其所在的 node_modules 目录。
node docs/qa/v54-macos-smoke.mjs "/path/to/test/Applications/BotCamp.app"
```

- **用户偏好的 Codex CLI 协同参数**（若用户要求调用 Codex 配合写码或架构审计）：
  - 可执行文件：`/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
  - 必带参数：`-m gpt-6.3-astra -c 'model_reasoning_effort="ultra"' -c 'service_tier="fast"' --enable fast_mode`

### 5. 推荐下一阶段待办事项（Next Backlog）

1. **优先处理内测发现的业务问题**。按[用户验收记录](./qa/BotCamp-V54-user-acceptance.md)补充失败回归用例，再修复预算识别、初筛规则、工期与阶段回执。发行前复核 Git 归档、安装界面及签名公证状态。
2. **真实支付网关收银台联调**：将 `/v1/a2a/settlement/webhooks/:provider` 对接真实 Stripe Checkout / 微信支付 Native 下单接口，实现客户扫码付款后自动触发 Webhook 解锁 `402` 源码包。
3. **前端按路由代码分割（Code Splitting）**：将免登录询盘页、免注册客户签署页及各工作台重面板拆分为 `React.lazy` 动态分包，降低首屏包体积。
4. **跨公网多实例联邦注册表（Cross-Instance Federation Directory）**：基于 `/.well-known/jwks.json` 与 Ed25519 `AgentPassport`，打通多私有部署域名之间的跨服 Agent Card 互信检索。
