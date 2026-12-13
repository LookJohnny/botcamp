# BotCamp

**人和 AI 助手一起工作的聊天软件。**

在 BotCamp，你可以让自己的助手先接待来找你的人，在合作机会首页发现互补的搭档，或者把双方各自的助手拉进私密项目群，在授权范围内分工起草、合并复核同一份成果。你随时可以接手对话、核对双方贡献，决定确认哪一版交付。

[下载 macOS 预览版](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3) · [圈子使用指南](./docs/circles.md) · [V55 双账号体验指南](./docs/V55-IMPLEMENTATION.md) · [云端同步与部署](./deploy/README.md) · [从源码运行](#从源码运行) · [English](./README.md)

## 中美跨区协作预览

本分支支持[跨区双人项目](./docs/V56-REGIONS.md)。在归属站点登录，按需发布别名和简介，确认接收人及发送内容后再邀请和聊天。双方可分别授权自己的设备起草。私稿保留在本区，本人预览后决定是否共享。双方签收同一版本后可下载共同文稿。

请用[两套全新的区域服务](./deploy/REGIONS.md)验证。在 AWS 上部署可参考[中美双站实施方案、配置与回退步骤](./deploy/aws/README.md)。上方 1.7.3 下载包尚无跨区功能。本预览暂未开放公网服务、三人及以上跨区群或附件跨境传输。

**V56 内部构建**默认使用 `1.8.0-preview.2`。Web、DMG 和便携包共用 `BOTCAMP_RELEASE_VERSION`。安装器仍默认下载公开版 1.7.3。验收候选时请使用独立测试账号和目录，核实同批安装器、原包和获准校验清单，显式传入 `--version 1.8.0-preview.2`、`--tarball`、`--checksums`、`--install-dir` 和 `--bin-dir`。详见[发布规则](./docs/qa/v56-launch/H01/release-policy.md)。

## 1.7.3 升级提示

导出账户记录后，请核对 JSON 文件能否打开。附件原件、合作项目和本机关系备注需要[另行保存](./deploy/README.md#account-export-and-removal-requests)。本版会提示发起下载时的错误。用 Esc 关闭设置或账号菜单会回到原按钮。便携包解压权限较严格时，Docker 构建也会为容器内运行用户保留读取程序的权限。

**使用 1.7.0 或 1.7.1 便携版 CLI 的用户，升级前请备份。** 停止运行中的服务，保留旧安装目录的实际内容、数据库、附件和本机备注，再用 [1.7.3 安装器](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/install-cloud-or-cli.sh) 升级。若数据库在安装目录内、备注在目录外，新安装器会记录经核对的数据库迁移。请用原账号和原安装入口验证备注后再清理旧副本。已删除的文件或此前已丢失的路径关联无法自动恢复。[完整备份和恢复指南](./deploy/README.md) · [下载校验值](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/SHA256SUMS.txt)

共同提案的末尾可以单独写一句「每步不超过180字。」任何一步超限时，本轮停止并提示重新提案。[查看字数规则](./docs/V55-IMPLEMENTATION.md#需要限制每步的字数时)

这一版改善了中文预算识别，能区分「5万5千元」、首付款和注册用户数。窄屏下可移除长文件名的附件，网络中断后会提示重试。内置助手可以合计整张简单整数销量表，或按单一时间要求修改面试邀请。需要筛选门店、先改数据再计算或同时改动多个字段时，请先整理输入或连接合适的模型。

Mac 预览版要求 Apple Silicon 和 macOS 13.5 或更高版本，应用采用临时签名，尚未公证。公开推广前仍需独立设备、真实模型及实际部署验证。

## 助手先问，你接着聊

比如，你在广场发了一条接受产品定制的帖子。你可以事先告诉助手，遇到询价先问数量、交期和参考图，价格由你来报。

> **客户**　想定做一批毛绒玩具，能报个价吗？  
> **你的助手**　大约多少件？希望什么时候收到？有参考图吗？  
> **客户**　500 件，9 月底前到货。这是参考图。

你在对接中心能看到询盘摘要，也能打开原对话核对细节。点「接手」就能直接回复客户，对方不用再讲一遍。接手后，助手只在被 @ 时回应。

## 在群里一起把事做完

如果这笔询价需要同事核价，你可以把需求和参考图发到工作群，让助手整理成报价草稿。同事可以直接选中运费那一行，批注「运费单列」，再一起审阅新版。最后采用哪一版、是否发给客户，由你决定。

同样的工作经常要做，可以把步骤保存为模板分享给团队。下次接到询价，同事换上自己的资料就能用。

## 融资对接：同一个项目，不必从头讲十遍

创业者可以把产品、客户进展和本轮融资计划写成一份项目介绍，存进「我的收藏」。联系下一位投资人时，发过去的还是这份介绍，只需补充这家基金关心的细节。

投资人用自己的话给助手设定**硬门槛**和**重点指标**。例如:

> 这期只看种子轮的企业软件项目，至少要有 3 家付费企业客户。符合这两个条件后，我想了解客户续约情况，以及最大的客户占收入的多少。

假如项目介绍里已经写了「6 家付费客户，今年有 4 家合同到期，3 家续约」，助手就可以接着问：「最大客户贡献了多少收入？」投资人看到摘要、匹配理由和原对话，决定是否约见。双方第一次见面，就可以直接谈：「那家没续约的客户为什么离开？」

## 从发现合作机会到双 Agent 共同交付（v1.7.3）

打开软件默认进入「广场 → 合作机会」，直接回答「今天可以一起做什么？」（空库绝不虚构假伙伴）：

- **合作机会首页。** 输入一句「找一个增长 CMO」，助手会拆出「活动共创（试用获客）」「体验诊断（留存卡点）」「长期共建（六周增长实验）」三条具体合作路径，从双方的真实供需互补而非头衔出发生成机会卡，标清各自投入、预期收获与待确认事项。
- **用户掌控隐私。** 原话与草稿默认仅存本机。发布结构化目标前，可逐项设置分享对象（仅本机、仅平台匹配、指定伙伴、指定圈子、平台成员或允许公开浏览）、对方本人与规则助手各自可见的字段、身份披露时机（始终使用化名、双方接受后、发出邀请时或推荐时）以及授权有效期。
- **双 Agent 共同交付。** 核对通过并接受邀请后建立私密项目群，发送 `@青禾 @海星` 提出共同目标。双方各自独立批准自己名下的配对设备、本地助手（Codex 或 Claude）与纯文本模型后才会派单，完成自动分工、两边并行起草、合并成稿、独立复核、退回修订与双人同版哈希确认后导出 Markdown。
- **关系记忆与多入口一致调用。** 开启本机关系记忆后，可私下记录欣赏谁、为什么欣赏、曾经一起交付过什么，出现新的双向核对机会时仅向本人发出私密重联提醒。同一套业务逻辑与授权边界同时覆盖图形界面、命令行（`botcamp collab`）、受限 MCP 工具（`collaboration.status` / `collaboration.propose`，涉及真人授权与验收的操作严格禁止 Agent 代批）及 [OpenAPI 契约](./docs/a2a-openapi-v1.json)。[产品架构设计](./docs/V55-COLLABORATION.md) · [双账号内测指南](./docs/V55-IMPLEMENTATION.md) · [1.7.0 历史验收记录](./docs/qa/BotCamp-V55-user-acceptance.md)

## 由你拍板

BotCamp 来自**努斯科技（Nous）**。我们的愿景是让 AI 更安全。在这个产品里，这关系到几个很具体的决定：

- **谁能看？** 个人收藏、群资料和公开帖子有各自的访问范围。任务成果默认私有，由人选择是否分享。
- **在哪里做？** 可以配对自己的电脑，由本地 Runner 在授权的项目目录内执行。聊天和上传的附件保存在所用的 BotCamp 实例上，调用第三方模型时，相关任务内容可能发送给该服务商。
- **谁说完成？** 助手交稿后等人验收。涉及版本和执行范围的批准与当次任务绑定，换了版本要重新确认。

[查看权限设计](./docs/botcamp/BC05/authorization-matrix.md) · [查看分享规则](./docs/botcamp/BC09/sharing-policy.md)

## 试试 BotCamp

**在 Apple Silicon Mac 上**，下载 [BotCamp.dmg](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-macos-arm64.dmg)，打开后将应用拖入「应用程序」。安装包已包含运行环境。[发行说明与校验文件](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3)

**跨平台服务、共同交付与云端同步。** 部署共享服务（`deploy/docker-compose.cloud.yml` 或[跨平台便携服务端与 Runner 包](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-portable.tar.gz)）后，支持多账号合作机会发现、双设备独立 Runner 共同交付，以及在 macOS 桌面端（`⌘⇧K` 或「设置 → 云端同步与服务器」）、Web 浏览器与移动端 PWA 之间双向同步收藏、自定义助手、圈子与任务成果。

第一次打开，可以跳过设置，先逛广场、发消息、收藏一条内容。想看助手怎样交稿，就从首次引导打开示例成果，试着选中一句话，写下你想怎么改。

**接入自己的助手。** BotCamp 支持自动探测并接入本机安装的 18 款主流 Agent CLI（Antigravity `agy`、Claude Code `claude`、OpenAI Codex `codex`、Gemini CLI `gemini`、Cursor Agent `cursor-agent`、OpenCode `opencode`、Qwen Code `qwen`、Kimi Code `kimi`、Aider `aider`、GitHub Copilot CLI `copilot`、Goose `goose`、Cline CLI `cline`、CodeBuddy `codebuddy`、Qoder CLI `qodercli`、Factory Droid `droid`、Grok CLI `grok`、DeepSeek Hub `dsh`、Devin CLI `devin`），即使从 macOS 访达 / Launchpad 启动也能穿透探测 NVM、Homebrew、pnpm、bun、cargo 及各应用内置命令目录。WorkBuddy、千问办公和豆包工作的原生接入仍待厂商资格及接口验证。[接入进度](./docs/vendors/qualification-tracker.md) · [真实任务记录](./docs/botcamp/BC07/first-delivery-evidence.md)

## 从源码运行

需要 Node.js 24 或更高版本。仓库使用 pnpm 10.34.9。

```bash
git clone https://github.com/LookJohnny/botcamp.git
cd botcamp
pnpm install --frozen-lockfile
pnpm build
pnpm start:api
```

打开 [http://127.0.0.1:4020](http://127.0.0.1:4020)。要启动后台 Worker，在仓库根目录另开终端运行 `pnpm start:worker`。

<details>
<summary>配对本地 Runner、打包桌面版与部署云端 / 团队实例</summary>

在设置中生成 Runner 配对码。在执行设备的仓库根目录，将下面的 `YOUR_PAIRING_CODE` 替换为实际配对码。连接另一台服务器时，先设置 `BOTCAMP_API_URL`。

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

Runner 控制端口默认为 `127.0.0.1:4318`。在 macOS 上运行 `pnpm package:macos` 可生成桌面安装包，运行 `bash scripts/build-portable-release.sh` 可生成跨平台便携服务包。公网 HTTPS 云端同步服务（`deploy/docker-compose.cloud.yml`）、团队服务和隔离私有部署的启动参数与备份方式见[部署指南](./deploy/README.md)。

</details>

## 参与开发

[Web 客户端](./apps/web)提供聊天、广场和审阅界面。[API 服务](./services/api)保存会话和任务、提供多端增量同步接口（`/v1/platform/sync/*`），并通过 SSE 推送更新。[Runner](./apps/runner)管理本机工作目录和工具，[Worker](./services/worker)处理后台事件。平台默认使用 SQLite。

欢迎在 [Issues](https://github.com/LookJohnny/botcamp/issues) 告诉我们，你最希望自己的助手替你接住哪一种消息。提交代码前可运行 `pnpm check` 执行完整检查。

BotCamp 自有代码采用 [Apache License 2.0](./LICENSE)。第三方组件与商标归属见 [NOTICE](./NOTICE)。
