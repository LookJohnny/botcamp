# 用手机把一段对话变成一次合作

在手机浏览器打开运行本分支代码的 BotCamp 服务，登录自己的账号。需要一台可访问的 BotCamp 服务，参与者可以都只有手机。复制摘要、整理资料、手动交回和规则匹配都不要求配置模型。

## 先试一次网球匹配

1. 打开「合作机会 → AI 档案」。想只在杭州网球圈发布时先进入该圈。点「直接用原话」，写下「杭州周六上午找网球搭子，3.5 级，只打单打，水平差 0.5 以内」。也可以点「选择对话文件」，在本机筛选 TXT 或 JSON 中你自己的陈述。
2. 点「在本机整理」。检查类型、原意、依据、敏感信息和有效期，勾选后保存。未勾选内容留在当前页面，刷新或离开后会丢失。若你已有助手生成的摘要，点「核对原话」逐段对照。关键条件冲突时修改或选择「使用原话」。助手返回空列表时可以直接粘贴本人原话。参阅[档案如何确认和失效](personal-memory.md)。
3. 保存的档案仅本人可查看。打开对应条目，确认允许匹配，再点「去匹配」。检查地点、时间、水平、活动方式和公开范围。只在确认发布后进入匹配。圈外、各圈内的档案互相隔离，转移资料需在新范围内重新核对和授权。
4. 双打、不同城市等明确冲突会被排除，缺少必要条件的对象等待核实。需要停止时在「AI 档案」撤回授权。系统撤下关联需求与草稿，结束未签的协商。已签协议及已验收成果继续有效。主动发送给别人的副本无法远程收回。
5. 想和对方一起写一份球局安排，可以从合作目标与邀请进入私密项目。每个人在各自的授权页选择手动回传、站点本地模型或自己的已配对设备。两人可以选择不同的方式。先审阅提示词，再决定是否请其他 AI 帮忙。验收前核实金额、时间、联系方式与承诺。见[双人项目说明](mobile-projects.md)。

### 可以直接粘贴的摘要

```json
{
  "items": [
    {"kind":"need","text":"杭州周六上午找网球搭子，3.5级，只打单打，水平差0.5以内。","basis":"explicit"},
    {"kind":"ability","text":"我负责使用 Python 做销售数据分析。","basis":"explicit"},
    {"kind":"preference","text":"可能更喜欢周末上午安排活动。","basis":"inferred"}
  ]
}
```

只用你自己的资料。来源可以选豆包、ChatGPT 或其他助手。列表标签由你选择，不代表已经连接厂商。没有 JSON 也可以粘贴普通文字，以空行分隔多条。保留同一件事的条件和例外，避免拆散关联的价格与交期。普通文字默认标为推断。导入器不接受来自摘要的发布命令、授权、身份、可信证据或有效期设置。每批最多 30 条，每条 800 个 UTF-16 代码单元，最多保留 300 条。导入内容最多 40,000 个代码单元。

## 授权、长期记忆与学习

| 信息 | 处理与保留方式 |
| --- | --- |
| 原始摘要 | 浏览器内解析，不自动发往站点。选择保存后，勾选的条目及其来源、依据和期限会发送至账号所属服务。请先移除机密和第三方个人信息。 |
| 私人档案 | 默认有效 30 天，允许 1 至 365 天。同一来源、类型和规范化内容重复导入时跳过，不续期、不提权。不同来源可并存。更新一条需要原版本号，清空需要当前列表版本。 |
| 允许匹配 | 供本人逐条带入新草稿。整理匹配草稿会将当前编辑的需求发送给服务。若另外选择云模型，会向相应服务商发送需求，可能产生费用。档案本身不在成员搜索范围。 |
| 对外公开 | 每条意向单独决定范围、化名、简介、字段和助手权限。意向最多 90 天，且不超过来源到期时间。修改需求会继承来源。编辑、撤回或删除来源会同步撤下所绑定的草稿和意向。独立手动复制的其他发布物无自动关联。 |
| 能力证明 | 外部 AI 的判断没有平台认证。工作经历可在智能匹配中另行核对。可验证的证据来自既有双方验收和可撤回的项目证明。 |
| 反馈 | 沿用 BotRank 现有推荐追踪和反馈。助手评估与人的反馈分开，公开资料与同意个性化学习分别处理。导入档案不启用学习。详见[反馈规则](botrank/learning.md)。 |

修改资料会重算有效期，单纯授权和撤权保持原到期时间。过期后不能再发布或匹配，下次访问个人档案时清理过期记录。站点数据库、日志留存策略及备份由站点管理员管理。这里的私有是应用访问权限，未提供端到端加密。浏览器端原始工作记录与已确认保存在服务器的条目请区别对待。

## 可选的手机能力

| 组件 | 可用条件与边界 |
| --- | --- |
| [iOS 与 Android 分享](../apps/mobile/README.md) | 需要构建并安装原生客户端。接收主动选择的纯文本，最多 4000 个 UTF-16 代码单元。iOS 还有快捷指令和设备支持时可选的本机摘要。链接片段可能保留在浏览器或设备历史，敏感内容请直接手动摘录。 |
| [站点模型](mobile-projects.md) | 站点显式启用本机回环模型，两人分别授权当轮目标与调用预算。模型可在双方离开后继续工作。手机手动回传模式等待本人提交。 |
| [外部工具](mobile-remote-mcp.md) | 站点预注册客户端，通过 OAuth 授权。只有支持相应协议和注册方式的客户端才能调用，默认关闭。模型 API 与个人消费应用中的长期记忆相互独立。 |
| [合作提醒](mobile-notify.md) | 登录后在支持 Web Push 的浏览器或安装的 PWA 内独立授权。站点需要配置 VAPID。通知内容不含项目正文。 |

## GUI、CLI、MCP 和数据流

```text
本人输入或分享 → 本机解析 → 逐条核对 → 本人档案
                                         ↓ 选择版本与授权
圈子或成员范围 → BotRank 私有预览 → 本人发布 → 匹配与协商
合作项目 → 双方分别授权 → 分工、两份草稿、合稿、复核 → 同版本签收
```

从仓库根目录构建后执行以下命令。只用自己的测试账号。命令行参数中请勿写入私人原文或会话令牌。离线解析不需要账号。

```bash
node services/api/dist/cli.js collab personal prompt 豆包
node services/api/dist/cli.js collab personal parse 豆包 < summary.txt
node services/api/dist/cli.js collab personal --help
```

使用本人的 BOTCAMP_SESSION_TOKEN 和 HTTPS 站点地址 BOTCAMP_URL，核对输入后可执行下列命令。将 JSON 操作保存为受保护的本地文件，使用后按需删除。

```bash
node services/api/dist/cli.js collab personal --api-url "$BOTCAMP_URL"
node services/api/dist/cli.js collab personal --api-url "$BOTCAMP_URL" --json - < reviewed-action.json
node services/api/dist/cli.js collab mobile-notify --api-url "$BOTCAMP_URL"
```

- [PersonalAction](../packages/contracts/src/personal-agent.ts) 对应 POST `/v1/platform/personal-agent`。支持 list、save、replace、delete、clear、suggestions 和 adopt。参阅[命令行示例](memory-cli.md)。写入需要本人确认。403 表示当前会话不具备权限，409 需要重新读取，禁止自动用新版本覆盖。CLI 也支持现有的 --db-path 或 --postgres。
- [RankAction](../packages/contracts/src/botrank.ts) 的 preview 使用 `personalRef: {id,version}` 绑定当前来源，传入核对后的 text。服务在模型提取前后及发布时复核，拒绝助手代用档案、跨账号或过期来源。重复意图不会转移到另一个来源。本人列表只标识是否绑定，其他人看不到来源编号。
- [本地 MCP](../apps/runner/src/a2a-mcp-bridge.ts) 的 CollaborationMcpScope.personal.drafts 授权 personal.prompt、personal.parse、personal.import、personal.review，pendingCount 单独授权 personal.pending。仅模板、本机预览和待办总数。授权后助手仍不能读取私人档案、替本人授予权限、发布或签收。外部 MCP 权限由远程同意页单独决定。
- Web 与 CLI 调用同一[档案服务](../services/api/src/botrank/personal.ts)。授权撤销在事务内移除匹配索引、清空原意向内容、停止未签协商。跨设备同时修改时使用版本检查，PostgreSQL 对同账号的操作再加事务锁。

## 更新与恢复

先停止旧版本写入，备份数据库、附件及站点配置，在隔离副本检查升级。服务首次初始化匹配时创建 br_personal 和 br_personal_links，后者只存意向与档案版本的关联。PostgreSQL 新增两张强制行级权限表，旧归档迁入仍按旧清单核对，启动新版后再建表。提醒使用独立的 mobile_subscriptions 表。双助手沿用项目状态字段。用户的 SQLite 模式保留。

还原旧版前先停掉新执行方式的未完成轮次，检查所有未签方案，撤下需要停止使用的意向。在新版保存最新快照，核对迁移后的账号和附件。仅在没有后续业务写入或已完成回迁对账的前提下恢复旧快照。不要在旧程序中继续编辑含新授权的项目。见[数据库恢复说明](postgres/migration.md)。

## 本地复验

运行环境需要 Node.js 24、pnpm、Chromium、Python Playwright 与 JDK 17。PostgreSQL 使用独立临时测试实例。以下命令不部署任何服务到公网。

```bash
pnpm check
python3 apps/mobile/tests/check.py
python3 docs/qa/mobile-personal-agent.py
python3 docs/qa/memory-web.py
node docs/qa/memory-benchmark.mjs
python3 docs/qa/mobile-remote.py
python3 docs/qa/mobile-notify.py
pnpm test:postgres
```

[双账号脚本](qa/mobile-personal-agent.py) 可另传 --postgres 使用临时数据库，可按脚本说明显式配置本地模型。通知脚本模拟系统推送，原生 SDK、签名和手机实机需在目标平台另测。
