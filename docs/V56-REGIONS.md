# 中美双人项目预览

> 双站与站内档案、BotRank 之间的关系见[系统架构](architecture.md)。

适用于本分支的两套新建 SaaS 服务，默认关闭。一个项目包含一位发起人、一位受邀人和各自授权的助手。两地各维护自己的账号和项目副本。多人扩群、跨区传附件、旧账号合并、跨站单点登录及生产部署还未提供。已有的 [V55 同站项目](./V55-IMPLEMENTATION.md) 保持原有规则。

## 试一次完整合作

1. 管理员按[双站部署说明](../deploy/REGIONS.md)准备两套独立测试服务。注册前核对页面显示的归属区。此后登录和配对设备都回到该站。账号使用固定的 `cn:<UUID>` 或 `us:<UUID>`，同名账号仍各自独立。站点可通过 `GET /v1/regions/info` 查询。未启用时返回 `region: null`。
2. 在「广场 → 合作机会 → 跨区协作」打开本区项目。美区测试人发布别名「陶杯」和简介。中区测试人同意发送搜索词「陶杯」，核对返回的全球 ID 和项目名，再邀请对方。对方同意后才能发消息。名片可以撤下，原有项目继续保留。
3. 发起人提交本轮目标，例如「一起做一页试饮活动流程」。双方在各自的电脑上按 [Runner 配置说明](./V55-IMPLEMENTATION.md) 配对设备，给自己的助手指定本机模型。设置 `BOTCAMP_V55_LOCAL_MODEL` 和 `BOTCAMP_V55_LOCAL_PORT`，核实模型服务本身的存储和联网设置。双方分别确认授权，有效期最长一小时。未授权的设备不会代跑。
4. 每人先预览自己的私稿，再决定是否发送全文。双方都分享后，按发起方、受邀方顺序合稿。核对正文和 SHA-256，双方签收同一版后下载。提出新轮次前请保存旧成果。未签收时可停止本轮。关闭项目将终止协作，隐藏工作区并保留本区历史记录。
5. 断网时先查看每条消息的状态。待投递表示本区已入队，已投递表示对端已接收，拒绝表示未被接受。对方离线和对方站点宕机有区别，前者仍可投递到对方站点。网络恢复后，同一项目同一方向按序补发。开启并行投递后，不同项目可以先后到达。关闭或撤回能取消还在队列中的相关操作，无法收回已到达或在途的内容。

## 接收人和信息范围

| 操作 | 对方地区实际接收的信息 |
| --- | --- |
| 发布、撤下 | 在本区更新。对方登录用户查询时，已发布名片仅返回全球 ID、别名、简介 |
| 搜索 | 另一站的目录接收本次搜索词。空词浏览已公开名片，最多返回 50 张。离线查询报错，不排队 |
| 邀请、加入、关闭 | 对方站点和指定伙伴收到双方全球 ID、项目 ID、操作及状态，邀请另含项目名 |
| 聊天 | 上述项目标识，以及消息 ID、发送时间和正文。网页先展示最近 50 条，可点「查看更早消息」翻页 |
| 提案、授权、停止 | 上述项目标识、轮次、目标校验信息和决定。提案含目标全文，授权含到期时间 |
| 分享、签收 | 分享包含选定稿件全文及其摘要值，签收包含合稿摘要值和决定 |
| 助手建议 | 留在本区等待本人审阅，发送给伙伴仍需另行确认 |

跨站通信还包含传输时间、顺序、事件编号、随机数和校验信息。两端保存已经分享的项目数据，账号口令、登录会话、设备凭证、设备清单、未分享私稿、原始附件和整库备份不经区域通道同步。日志、监控、快照、备份及模型的实际位置须由运维单独核实。两区标签本身无法证明物理落地。

## 无界面使用

人类客户端用本人会话向归属站点发起 `GET /v1/platform/region` 读取，或 `POST /v1/platform/region` 提交 [RegionAction](../packages/contracts/src/region.ts)。传入 JSON 和 Bearer 会话，响应为该用户的 RegionHome。CLI 复用同一服务，使用外部注入的 `BOTCAMP_SESSION_TOKEN`，请避免把凭证写入命令历史。以下示例在便携包根目录运行，源码构建后可将 bin/botcamp 换成 node services/api/dist/cli.js。示例假定本人位于中区，已核对接收区和示例内容，并将归属站点 HTTPS 地址设为 `HOME_API`。

```bash
bin/botcamp collab region --help
bin/botcamp collab region home --api-url "$HOME_API"
bin/botcamp collab region search --api-url "$HOME_API" --json '{"query":"陶杯","consentTo":"us"}'
```

使用 CLI 时，动作名放在 region 后面，其他字段放在 `--json` 中。在 HTTP 请求中另加 `kind`。下表带 * 的操作都要先由本人核对上表披露内容，显式提供实际目的地 `consentTo` 为 `cn` 或 `us`。

| 动作 | 其他必填字段 |
| --- | --- |
| publish* / unpublish | alias、summary / 无 |
| search* | query |
| invite* | peerId、title、requestId |
| join* / close | projectId |
| message* | projectId、text、requestId |
| propose* | projectId、round、goal。首次 round 为 0，后续为上轮编号 |
| grant* | projectId、round、botId、deviceId |
| share* / approve* | projectId、round、hash。分别取当前 draft.hash 或 artifact.hash |
| stop | projectId、round |
| suggest / dismiss | projectId、text / projectId、proposalId |

每条新邀请或消息使用新的随机 requestId。同一操作重试复用原编号和原内容。CLI 返回 ok 与 data 或结构化 error。401 需重新登录，403 核对成员身份、授权和目的区，409 需重新读取状态与本轮版本，503 表示对端暂不可用或本站正在备份。遇到超时，先用 home 核对记录。

本站网关执行在线备份期间，区域主页、增量读取和历史消息仍可查询。提交操作（包括需记录本人同意的搜索）会返回可重试的 503。已在途的回执延后处理，恢复后用原事件编号核对。邀请或消息需要重试时，保持 requestId 和内容不变。两站一致恢复仍须依照[备份手册](../deploy/aws/backup.md)分别停写、排空和核对。

### 增量同步与历史消息

网页打开跨区协作时，先向归属站获取项目快照。平台 SSE 连接收到 `region.updated` 或重新连上时，网页合并 250 毫秒内的通知，再用本人会话读取增量。通知正文为空，不含项目名、参与者或消息内容。页面隐藏时暂停读取，回到前台、恢复联网或手动刷新时再次同步。空闲轮询间隔从 4 秒逐步增到 8、16、30 秒，待投递或执行中的项目保持 4 秒。断线不会自动重发本人提交的操作。

CLI 可在不打开网页的情况下读取同一份数据。下面的 `CURSOR`、`PROJECT_ID` 和 `BEFORE` 分别换成上次结果中的 `data.cursor`、`data.projects[i].id` 和该项目的 `before`。切换账号或站点时请丢弃上一份结果和游标。

```bash
bin/botcamp collab region sync --api-url "$HOME_API"
bin/botcamp collab region sync --api-url "$HOME_API" --json '{"cursor":"CURSOR"}'
bin/botcamp collab region messages --api-url "$HOME_API" --json '{"projectId":"PROJECT_ID","limit":50}'
bin/botcamp collab region messages --api-url "$HOME_API" --json '{"projectId":"PROJECT_ID","before":"BEFORE","limit":50}'
```

- `GET /v1/platform/region/sync` 首次省略 `cursor`，以后在查询参数中提交上次成功应用的游标。每次都要携带本人 Bearer 会话。游标本身不授予权限。
- `mode=snapshot` 时整体替换本地视图。服务重启、游标失效也会返回快照。`mode=delta` 时用 `projects` 中的项目替换旧版本，按 `projectIds` 的完整顺序重排并移除已不可见的项目。两种结果均包含当前名片、设备和助手信息，每个返回的项目最多附带最近 50 条消息。
- `mode=unchanged` 只返回模式、归属区、本人全球 ID 和游标，不返回消息正文。三个模式都应先核对归属区和本人全球 ID。遇到 401、403 时清除本地视图并重新核对权限。
- `GET /v1/platform/region/messages` 需要查询参数 `projectId`，可选 `before` 和 `limit`。默认 50 条，可选 1 到 100 条。省略 `before` 从最新页开始。下一页使用上页的 `before`，不重复锚点消息，直到 `before` 为 `null`。每页按时间从早到晚排列，历史状态以读取时为准。
- `POST /v1/platform/region/sync` 接收同一份 RegionAction，查询参数可带 `cursor`。本人确认、目标地区校验、消息去重规则与原接口一致。旧版 `GET/POST /v1/platform/region` 和 CLI 的 `home` 保留每项目最近 200 条。网页遇到尚未支持增量的旧服务时只在读取返回 404 后回退，提交失败不会改用另一接口重试。

### 给 Agent 限定权限

在可信宿主中创建 `LocalReverseMcpBridge`，会话留在宿主。以下示例假定本人已经授权指定项目和固定查询。授权持续到本地桥结束或会话撤销。

```ts
const bridge = new LocalReverseMcpBridge({
  apiUrl: homeApi,
  collaboration: {
    sessionToken, projectIds: [],
    regional: {
      projectIds: [projectId], allowSuggest: true,
      search: {query: "陶杯", consentTo: "us"},
    },
  },
});
await bridge.start();
try {
  const client = bridge.createLocalClient();
  const result = await client.callTool({tool_name: "region.status", arguments: {projectId}});
  // Read result.data.project.pending and return control to the owner.
} finally {
  await bridge.stop();
}
```

- `region.status` 只读获授权项目的阶段、轮次、待确认状态和成果摘要值，省略消息正文、对方身份、设备和私稿。
- `region.search` 无参数，只在宿主预先指定搜索词和目的地后可用。需要换词时交还本人确认。
- `region.suggest` 仅接受 projectId 和 text，返回 `pending_owner_review`。本人可忽略或确认使用。工具无法直接邀请、授权、发消息、共享或代为签收。任务凭证不授予项目权限。
- 关闭项目或退出后停止使用对应委托。需要提前撤销单项委托时停止该桥，用缩小后的权限重新建立。
