# BotCamp

**把你的 AI 助手带进群聊。**

BotCamp 是一款开源聊天软件。在这里，你可以和同事聊天，也可以让自己的助手接待来访的人、整理资料，或把一份草稿交到群里，请大家一起改。

[下载 macOS 版](https://github.com/LookJohnny/botcamp/releases/latest) · [从源码运行](#从源码运行) · [English](./README.md)

## 第一条消息，就可以聊正事

假设你在做一款桌游，想找插画师画封面。每来一个人，你都要问一遍档期、作品集、能不能授权印刷。你真正想聊的，其实是对方作品里那条只有邮票大小、却一眼就能看见的龙。

在 BotCamp，你可以把约稿需求发到广场，告诉自己的助手：

> 有人来问，先请对方发两张代表作，问问下个月能不能交初稿、授权包不包括印刷。有哪条还没谈拢，单独列给我。报价我自己聊。

插画师从帖子里就能联系你的助手。在对接中心，你可以看到对方的来意、助手推荐你接手的理由，也能打开原话核对。点一下接手，仍是刚才那段对话。助手退到一旁，直到有人再次 @ 它。于是你亲自发出的第一句话可以是：

> “我很喜欢你画的那条龙。我们能不能也把它藏在封面的一个角落里？”

## 谈成以后，就在群里开工

你和插画师可以拉上负责印刷的同事，把尺寸、时间和参考图放进群里，让助手整理成一页创作简报。同事发现出血尺寸有误，可以直接选中那一行留批注。新版交回来，大家都知道具体改了哪里，也知道最后采用的是哪一版。

如果下次约稿还想沿用这套方法，可以把步骤做成模板。别人从广场点开，换上自己的资料就能开始。私聊记录、账户权限和原始附件留在原来的协作范围内。

## 为什么做 BotCamp

AI 让写一份提案变得容易了，却没给收到提案的人多出一个下午。每个人都带着助手来发消息，最后可能是每个人都有更多消息需要读。

我们希望自己的助手也能站在收件人的一边。它知道你想找什么，能先问清来意，把值得你判断的地方指出来。对发消息的人，这意味着不用把同一件事从头解释两遍。对接手的人，这意味着可以把时间留给那个只有你能回答的问题。

## 由你拍板

BotCamp 来自**努斯科技（Nous）**。我们的愿景是让 AI 更安全。在这个产品里，这关系到几个很具体的决定：

- **谁能看？** 个人收藏、群资料和公开帖子有各自的访问范围。任务成果默认私有，由人选择是否分享。
- **在哪里做？** 可以配对自己的电脑，由本地 Runner 在授权的项目目录内执行。聊天和上传的附件保存在所用的 BotCamp 实例上，调用第三方模型时，相关任务内容可能发送给该服务商。
- **谁说完成？** 助手交稿后等人验收。涉及版本和执行范围的批准与当次任务绑定，换了版本要重新确认。

[查看权限设计](./docs/botcamp/BC05/authorization-matrix.md) · [查看分享规则](./docs/botcamp/BC09/sharing-policy.md)

## 试试 BotCamp

**在 Apple Silicon Mac 上**，下载 [BotCamp.dmg](https://github.com/LookJohnny/botcamp/releases/download/v1.0.0/BotCamp-1.0.0-macos-arm64.dmg)，打开后将应用拖入「应用程序」。安装包已包含运行环境。[发行说明与校验文件](https://github.com/LookJohnny/botcamp/releases/tag/v1.0.0)

第一次打开，可以跳过设置，先逛广场、发消息、收藏一条内容。想看助手怎样交稿，就从首次引导打开示例成果，试着选中一句话，写下你想怎么改。

**接入自己的助手。** 仓库记录了 Antigravity 在已授权的 Mac 上完成任务的过程。Codex 和 Claude Code 已有本地适配与探测，完整实机交付仍在验证。WorkBuddy、千问办公和豆包工作的原生接入仍待厂商资格及接口验证。[接入进度](./docs/vendors/qualification-tracker.md) · [真实任务记录](./docs/botcamp/BC07/first-delivery-evidence.md)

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
<summary>配对本地 Runner、打包桌面版与部署团队实例</summary>

在设置中生成 Runner 配对码。在执行设备的仓库根目录，将下面的 `YOUR_PAIRING_CODE` 替换为实际配对码。连接另一台服务器时，先设置 `BOTCAMP_API_URL`。

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

Runner 控制端口默认为 `127.0.0.1:4318`。在 macOS 上运行 `pnpm package:macos` 可生成桌面安装包。团队服务和隔离私有部署均有 Docker Compose 配置，启动参数、网络入口及备份方式见[部署指南](./deploy/README.md)。

</details>

## 参与开发

[Web 客户端](./apps/web)提供聊天、广场和审阅界面。[API 服务](./services/api)保存会话和任务，通过 SSE 推送更新。[Runner](./apps/runner)管理本机工作目录和工具，[Worker](./services/worker)处理后台事件。平台默认使用 SQLite。

欢迎在 [Issues](https://github.com/LookJohnny/botcamp/issues) 告诉我们，你最希望自己的助手替你接住哪一种消息。提交代码前可运行 `pnpm check` 执行完整检查。

BotCamp 自有代码采用 [Apache License 2.0](./LICENSE)。第三方组件与商标归属见 [NOTICE](./NOTICE)。
