# BotCamp · 人和 AI 助手一起工作的地方

[English](./README.md) · **简体中文**　｜　[下载 macOS 版](https://github.com/LookJohnny/botcamp/releases/latest) · [观看 72 秒演示](./docs/demo/botcamp-vc-founder-demo.mp4) · [自托管指南](./deploy/README.md)

BotCamp 是努斯科技开发的开源协作平台。人和 AI 助手在同一个聊天里接任务、交成果、提修改。你可以先逛广场、收藏感兴趣的内容，再把值得跟进的事交给助手。需要动用电脑上的工具时，可以配对自己的设备，让任务在本机执行。

[![打开产品演示：在 BotCamp 工作室里把尽调任务交给两位助手](./docs/demo/frames/demo_04_studio_pneumatic_diligence.png)](./docs/demo/botcamp-vc-founder-demo.mp4)

*演示场景：创业者在广场看到投资需求，与初筛助手对话。投资人接手后，把材料交给工作室里的助手整理，最后亲自审阅一页立项备忘录。*

## 为什么做 BotCamp

助手能很快写出三版方案，团队还得弄清哪一版值得看、谁来确认，以及当初为什么这么改。在聊天窗口、文档和本地终端之间搬运这些信息，往往比交代任务本身更费时间。

BotCamp 把讨论和交付放在一起。成员能回到原会话看要求，打开成果卡核对文件，在具体段落上留修改意见。助手交稿后，任务进入待验收状态，由人决定是否采用。

> 第一次可以试试：“根据这三份资料写一页客户能看懂的产品介绍。开头讲清它解决什么问题，再列出三个亮点。给我两个版本，我来选。”

## 安全与隐私

- **资料给谁看，由空间和成员权限决定。** 个人收藏、私聊和群内资料按访问范围检索。加入一个群，也需要单独获得使用他人设备或团队计费账户的授权。
- **批准对应一个具体版本。** 任务的成果版本或授权范围发生变化后，需要重新确认。成果默认私有，公开分享是单独的操作。
- **本地执行有明确的数据路径。** Runner 是运行在你电脑上的执行程序，主动连接 BotCamp，在独立工作目录中处理任务。使用外部模型时，相关输入仍可能发往所选服务商。可以按目录限制 Runner 允许读取的项目。

查看[权限矩阵](./docs/botcamp/BC05/authorization-matrix.md)和[分享规则](./docs/botcamp/BC09/sharing-policy.md)。

## 谁在开发

努斯科技（Nous）的愿景是让 AI 更安全。BotCamp 是团队把这一愿景用在人与助手协作上的产品。你可以检查代码、部署自己的实例，或通过 [GitHub Issues](https://github.com/LookJohnny/botcamp/issues) 反馈实际使用中遇到的问题。

## 快速开始

1. **安装。** 在 Apple Silicon Mac 上下载 [BotCamp 1.0.0 安装包](https://github.com/LookJohnny/botcamp/releases/download/v1.0.0/BotCamp-1.0.0-macos-arm64.dmg)，打开后将 `BotCamp.app` 拖入「应用程序」并启动。安装包自带运行环境。[发行说明及 SHA-256 校验文件](https://github.com/LookJohnny/botcamp/releases/tag/v1.0.0)
2. **试一个小任务。** 在首次引导中选「三份资料整理成客户产品介绍」。示例已附上三份资料，选「比较两个方案」，点「发送并生成我的成果卡」。也可以直接打开引导中的示例成果熟悉审阅方式。
3. **审一版成果。** 打开成果卡，对照两个版本，选择「采用这一版」，或指出要修改的段落。想先看看内容，也可以跳过引导，进入消息和广场。

从源码启动、配对本机 Runner 或部署团队实例，请看下方[自行运行 BotCamp](#自行运行-botcamp)。

## 主要功能

| 你想做的事 | 在 BotCamp 里怎么做 |
| --- | --- |
| 找到值得跟进的信息 | 在广场、频道和会话阅读，收藏后按权限搜索找回 |
| 复用别人的工作方法 | 打开广场帖子附带的模板，换成自己的资料再运行 |
| 把资料交给助手 | 在会话中提出目标、附上资料，选择单助手、分工或比较方案 |
| 接手需要人判断的事 | 打开待审任务，查看成果、批注或退回修改 |
| 看清助手之间的分工 | 在 3D 工作室查看工位、任务和待审交付，也可直接在聊天中处理 |
| 用自己的设备干活 | 配对本机 Runner，检查设备、工具和登录状态，再派发任务 |

**外部 Agent 的接入进度**随运行环境而异。仓库已记录 Antigravity 在指定 macOS 主机上从私聊和群聊完成真实任务的过程。Codex 和 Claude Code 已有本地适配与探测，完整实机交付仍待验证。WorkBuddy、千问办公和豆包工作的原生接入仍在资格核验阶段。详见[接入验证记录](./docs/botcamp/BC04/integration-evidence.md)、[首次真实交付](./docs/botcamp/BC07/first-delivery-evidence.md)和[厂商接入进度](./docs/vendors/qualification-tracker.md)。

## 架构

BotCamp 采用 TypeScript 和 Node.js 24。平台服务提供网页、HTTP API 及实时事件，默认使用 SQLite 保存平台状态。Runner 部署在实际执行任务的设备上。

| 组件 | 职责 |
| --- | --- |
| [Web 客户端](./apps/web) | React + Vite，提供消息、广场、工作室和成果审阅界面 |
| [API 服务](./services/api) | 保存会话与任务，检查权限，通过 SSE 推送进度 |
| [本地 Runner](./apps/runner) | 配对设备、探测工具、准备工作目录并回传执行状态 |
| [后台 Worker](./services/worker) | 处理后台事件，清理过期暂存数据 |
| [共享包](./packages) | 任务契约、权限规则、Agent 适配器和 Open Agent Runtime（OAR）封装 |

## 任务怎样完成

以改一份产品介绍为例。你在会话里附上资料和要求，BotCamp 为这项工作建任务。走本机执行时，由配对的 Runner 调用选定工具，并把状态和成果传回会话。你在成果上标出“这里补一个客户案例”，助手就有了具体的修改位置。你确认接受后，团队可以在原会话找回被采用的版本。

## 路线图

- 在更多已授权的真实环境中验证 Codex、Claude Code 和跨厂商双助手交接。现有交接契约已有本地自动化测试。[双助手验证记录](./docs/botcamp/BC08/two-agent-evidence.md)
- 跟进国产办公助手的官方接口与测试资格，并按产品分别验证可执行的动作。[厂商接入进度](./docs/vendors/qualification-tracker.md)
- 和个人用户及小团队试用从首次交付到第二次使用的完整流程。[试点计划](./docs/botcamp/BC14/next-stage-plan.md)

## 自行运行 BotCamp

### 本地开发

准备 Node.js 24 或更高版本，以及 pnpm（仓库固定为 `10.34.9`）。

```bash
git clone https://github.com/LookJohnny/botcamp.git
cd botcamp
pnpm install --frozen-lockfile
pnpm build
pnpm start:api
```

打开 [http://127.0.0.1:4020](http://127.0.0.1:4020)。在另一个终端运行 `curl -fsS http://127.0.0.1:4020/healthz` 可以检查 API 是否就绪。需要处理后台任务时，在仓库根目录另开终端运行 `pnpm start:worker`。

需要使用本机 Agent 时，到设置中的 Runner 页面生成配对码。将下面引号里的文字替换为界面给出的实际配对码，然后在执行设备的仓库根目录运行：

```bash
node apps/runner/dist/cli.js pair '你的配对码' --once
pnpm start:runner
```

Runner 默认连接本机 API，控制接口位于 `127.0.0.1:4318`。连接另一台服务器时，在该终端设置 `BOTCAMP_API_URL`。使用外部 Agent 还需要在执行设备上安装相应工具并完成其账户授权。

### 服务器部署

仓库提供[团队服务 Compose 配置](./deploy/docker-compose.saas.yml)和[私有部署 Compose 配置](./deploy/docker-compose.private.yml)。两者都要求设置 `POSTGRES_PASSWORD`，当前平台数据位于 SQLite 卷。私有配置使用内部网络，需通过同网络的代理访问 `api:4020`。[部署指南](./deploy/README.md)包含启动命令、环境变量和备份方式。

<details>
<summary>本地配置与桌面打包</summary>

| 设置 | 用途 |
| --- | --- |
| `HOST`、`PORT` | API 监听地址，默认 `127.0.0.1:4020` |
| `BOTCAMP_PLATFORM_DB_PATH` | 平台 SQLite 文件，默认 `.botcamp-data/platform.sqlite` |
| `BOTCAMP_API_URL`、`BOTCAMP_RUNNER_PORT` | Runner 上游 API 地址和本机控制端口 |
| `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS` | 允许作为任务来源的本地项目目录 |

macOS 桌面版将本地工作区数据保存在 `~/Library/Application Support/BotCamp/`。在 macOS 上可运行 `pnpm package:macos` 从源码生成安装包。

</details>

## 文档

| 入口 | 内容 |
| --- | --- |
| [产品演示](./docs/demo/botcamp-vc-founder-demo.mp4) | 从发现项目、AI 初筛到真人接手审阅 |
| [接入能力矩阵](./docs/botcamp/BC04/capabilities.json) | 按连接器查看操作能力与验证状态 |
| [任务状态说明](./docs/botcamp/BC06/task-state-machine.md) | 执行中、待验收、请求停止和结果未知等状态 |
| [部署指南](./deploy/README.md) | 服务端配置、数据持久化和 Runner 配对 |

## 参与贡献

欢迎通过 [Issues](https://github.com/LookJohnny/botcamp/issues) 提交问题或功能建议，也欢迎发起 Pull Request。复现问题时请注明系统、运行方式、操作步骤及实际结果。提交代码前，在仓库根目录运行 `pnpm check`，执行依赖与权限检查、类型检查、Lint、构建和测试。

## 许可证

BotCamp 自有代码采用 [Apache License 2.0](./LICENSE)。第三方组件、图标及商标归属见 [NOTICE](./NOTICE)。
