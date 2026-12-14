# 手机上的双助手项目

项目在「合作机会 → 邀请与项目」中。普通用户和有配对设备的用户可以自由组合，双方无需使用相同模型。手机手动回传不需要 API 密钥或电脑。使用站点模型时，BotCamp 服务和模型需要保持在线。

## 使用流程

1. 两人核对合作意向并接受邀请。任一方在项目群里同时提及 @青禾 和 @海星，写明共同目标、双方分工及交付要求。
2. 各自打开「授权我的助手」，查看目标与上一版内容，选择执行方式并确认。选择手机手动回传、已配对设备或已配置的站点模型。双方都授权后才开始，每次授权最多 24 小时。
3. 青禾提出分工，双方分别起草，青禾合并，海星复核。手动回传时，打开自己的待办，检查「本步提示词」，自行填写正文或请外部 AI 处理后粘贴结果，点击「确认提交本步」。外部 AI 的账号、历史和费用由本人管理。复制前请移除机密信息，并核对外部助手的隐私设置。
4. 验收时核对合并稿、复核意见及两份贡献。双方确认同一版本后才交付。任一方可在验收前终止执行，验收时可退回修改。修改需要新一轮授权。对方已阅读的信息和主动复制到其他应用的文本无法远程收回。

BotCamp 会检查合并稿中共同目标未提供的部分网址、邮箱或手机号，发现疑点时提示核对。规则不覆盖所有写法，也无法核实事实是否真实。请在验收前自行核对尤其是金额、日期、联系方式及承诺。

## 站点本地模型

默认关闭。若站点管理员已在同一主机或同一容器网络命名空间运行可信的免费本地模型，可在启动前设置以下环境变量。

| 名称 | 值 |
| --- | --- |
| `BOTCAMP_PROJECT_LOCAL_MODEL` | 本地服务接受的模型名，例如管理员给本机模型设置的别名 |
| `BOTCAMP_PROJECT_LOCAL_PORT` | 本机回环端口，范围 1 至 65535 |

仅调用 `http://127.0.0.1:<port>/v1/chat/completions`，禁止重定向，不读取设备配置、个人云模型密钥或其他应用的账户。请勿使用会转发至外部服务或计费的代理。模型需支持无鉴权的 OpenAI 兼容纯文本、关闭工具与推理标签、正常完成时返回 `finish_reason: "stop"`。站点管理员需要自行验证模型资源、上下文窗口、日志保留策略和实际使用成本。

每轮青禾最多请求 3 次，海星最多请求 2 次。每次最多输入 64,000 字符，输出上限 1,536 个 token。模型或端口变更需要重新授权。网关每次维护扫描领取已授权步骤，单实例最多并发 2 次。用户离线后仍可继续。单次 90 秒超时，超时、截断、异常响应或模型配置变更会停止该轮，已派出的任务不自动重发。站点运行模型时，应通过该站点的 HTTPS API 提交授权。

## 人工操作和助手接口

- GUI、CLI、HTTP 共享相同的 [V55Action](../packages/contracts/src/v55.ts) 和[事务服务](../services/api/src/a2a/v55-projects.ts)。使用本人的会话。受邀项目授权与验收始终由本人进行。
- HTTP 使用 `GET /v1/platform/collaboration` 读取项目，`POST` 提交操作。圈内视图使用 `/v1/platform/collaboration/circle?circleId=...`。CLI 使用 `collab home` 读取，`collab grant`、`collab submit-step` 等命令提交，支持 `--api-url`、`--db-path` 或 `--postgres`。含私人文本的操作用 `--json -` 从标准输入读取，避免在进程参数和 shell 历史里写入正文。
- 手动授权请求为 `{"kind":"grant","projectId":"…","round":1,"provider":"manual","confirmed":true}`。若选择 `managed`，还需核对并原样携带 `budget`，其值来自 `home.managedBudget[project.side]`。
- 仅当前处理人看到 `project.manualStep`，包含 `id`、`step`、`prompt` 和 `maxChars`。用 `{"kind":"submit-step","projectId":"…","round":1,"stepId":"…","text":"已核对的正文","confirmed":true}` 回传。步骤标识和轮次都需与本人当前待办相符。重复回传、撤销、过期或版本过时均会被拒绝。收到 409 时重新读取项目，切勿自动套用旧正文。
- MCP 的 `collaboration.status` 在所有者有手动待办时返回 `pending_manual_step`，只展示已委派项目的受限进度。助手可在单独获得提议权限后使用 `collaboration.propose`，不能通过状态接口获得提示词、替本人回传、授权或验收。
- 手动回执只证明该用户提交了这段文本，不证明使用了任何特定厂商。手机待办随原有 `v55_rooms.state` 一起持久化。停止时清除本轮暂存工作，进入验收时把双方贡献转入 `v55_revisions`。已发出的模型调用在重启后会等待原期限到期并停止。原有任务表及设备权限保持兼容。降级前先停止有手机或站点模型参与的待执行轮次，备份数据库，确认没有未完成的手机步骤后再切换版本。

## 本地验证

`pnpm exec vitest run tests/mobile-projects.test.ts tests/v55-projects.test.ts tests/v55-execution.test.ts` 覆盖两种无电脑执行、混合设备、撤回、迟到、重启、版本验收与 CLI/MCP 权限。测试使用合成账号和回环模型响应。可用测试集群运行 `pnpm exec vitest run -c vitest.postgres.config.ts tests/mobile-projects.test.ts`，数据库隔离要求见[数据库手册](postgres/README.md)。
