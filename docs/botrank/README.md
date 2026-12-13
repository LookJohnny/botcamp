# BotRank 2.0 · 从一句需求到双方验收

下文保留 BotRank 2.0 原始验证口径。双数据库运行配置、真实 PostgreSQL 测试与新增压测见 [PostgreSQL 17 与本地 SQLite](../postgres/README.md)。

**本地开发分支 `feat/botrank-2`，基线 `b5c52c3`。** 这版把条件核验、方案比较、双边确认、交付凭证和反馈接到实际产品。验收使用隔离账号和合成数据。没有向外部服务发布程序，没有发生真实交易。现有客户端仍可使用原来的广场、圈子、机会、询盘和项目接口。

[离线和 HTTP 评估](evaluation.md) · [增量性能](performance.md) · [意图与证据](intent.md) · [分配和协商](market.md) · [信誉和学习](learning.md) · [迁移与恢复](migration.md) · [EigenFlux 对照](eigenflux.md)

## 亲自验证一次采购

在这个分支安装锁定依赖并执行 `pnpm build`。新环境可运行 `BOTCAMP_DISABLE_DEMO_SEED=true pnpm start:api`。已有数据请先按[恢复指南](migration.md)停写、备份、校验和试升级。用两个独立浏览器会话登录同一服务，打开「合作机会 → 智能匹配」。默认范围是本服务登录成员。也可以先加入同一个圈，再从圈内进入。两个范围互相隔离。

1. 工厂输入「供应保温杯，单价22元，8天交货，支持定制包装，100个起订」。核对草稿，只勾选打算披露的字段，写公开简介和化名再分享。
2. 买家输入「采购500个保温杯，必须定制包装，正常情况下单价不能超过20元，如果10天以内可以交货，可以接受23元，最晚30天交货」。确认草稿、范围和助手权限。价格对应交付窗口，条件变动时可以补充或更正。
3. 22 元 8 天和 19 元 25 天均符合。22 元 25 天、起订 1,000 个、不支持定制分别因价格、数量和包装失败。未说明包装时只能先核对。若两家都公开相同口径的价格和交期，前一个方案多付 1,500 元，提前 17 天。
4. 发起协商。本人可以授权一组具体试探方案，随时接管或停止。按圈规核对样品，再由两位签约人确认同一正式方案哈希。验收与签约分开，完成需要双方再次确认。已签条款可从「协议」查看，原需求撤回或退出圈子也能验收。
5. 在推荐卡直接反馈，再查看本次记录。本人「已经完成合作」只记录本人陈述。双方验收或可核验的业务回执才可形成履约证据。

## 代码路径与状态

```mermaid
flowchart TD
  web[Web 智能匹配] --> gateway[平台会话与授权]
  cli[CLI 本地数据库或 HTTPS] --> gateway
  mcp[Runner MCP 工具白名单] --> gateway
  gateway --> svc[BotRankService]
  svc --> draft[私有草稿与证据核对]
  draft -->|本人选择披露并确认| active[有效意图与授权范围]
  active --> index[增量倒排与向量召回]
  index --> check[双边规则与圈规]
  check -->|冲突| reject[淘汰]
  check -->|缺失| ask[待核对与授权追问]
  ask --> draft
  check -->|满足| utility[效用 信誉 关系 排序]
  utility --> slate[去重 推荐追踪 方案比较]
  slate --> allocation[容量预排]
  slate --> neg[试报 与 正式方案]
  neg --> sign[双方确认与资源占用]
  sign --> done[交付与双方验收]
  done --> ledger[可信结果与反馈账本]
  slate --> ledger
  legacy[广场 圈子 合作机会 商业询盘 A2A 项目] --> ledger
  ledger -->|有效凭证| reputation[分主体信誉]
  ledger -->|授权范围内| learn[偏好 关系图 离线训练]
  reputation --> utility
  learn --> utility
```

入口见 [RankAction 和 RankView](../../packages/contracts/src/botrank.ts)、[OpenAPI](../a2a-openapi-v1.json)、[路由](../../services/api/src/platform-routes.ts)、[CLI](../../services/api/src/cli.ts)、[MCP](../../apps/runner/src/a2a-mcp-bridge.ts) 和 [工作台](../../apps/web/src/client/components/BotRankWorkspace.tsx)。核心放在 [services/api/src/botrank](../../services/api/src/botrank)，复用现有 PlatformStore、SQLite 事务、权限和业务回执，浏览器、CLI、助手共享契约。避免另一套用户库或独立向量服务。

| 路径 | 运行职责 |
| --- | --- |
| `service.ts → preview.ts → intent*.ts` | 起草和多轮修正。规则与行业词典默认运行。明确授权才将本次文字交给已配置的模型，校验字段、置信度和原文引文。模型不能授予身份、行动权或履约凭证 |
| `store.ts → retrieval.ts → recommend.ts` | 把授权范围、需求类型、领域、所有者和到期时间放入局部索引。廉价候选上限 160，另保留进行中的协商与问题，结果最多 24 张。列表生成时重新核对成员、屏蔽、授权、有效性和圈规版本 |
| `constraints.ts → ranking.ts` | 递归求解三值条件树、时间重叠、币种与计价单位、阶梯价、双方硬条件和条件偏好。先淘汰已知冲突。体育默认取双方较低效用，投融资用几何平均，其他用调和平均，圈主可配置。只返回固定条件标签、选择披露的事实和下一步 |
| `market.ts → market-objectives.ts` | 最大基数、最大权、容量与稳定分配。预排不写库存。对已披露、口径可比的方案计算 Pareto 前沿、加权选择和相对价差与天数差。实际卡片有可信履约样本时以 1 减去履约率后验区间下界估计风险，保守处理小样本 |
| `negotiation-policy.ts → negotiation.ts → sampling.ts → agreements.ts` | 已知效用表支持加权 Nash。私有协商仅使用本人授权备选与对方公开报价。版本、条款哈希、签约与验收回执分别记录。寄样收发双方各自操作，未核验物流。过期、离圈或撤回后仅签约人可取已选条款 |
| `feedback.ts → learning.ts → reputation.ts / graph.ts` | 保存曝光快照、模型、位置、来源和实际结果。Beta 后验按任务、范围、主体、来源和时间统计。授权范围内做个性化 PageRank、共同邻居、加权遍历、协同过滤和链接预测 |
| `learning-dataset.ts → learning-ranker.ts` | 按时间与成熟窗切分、点式学习、偏差权重、模型校验、影子模式、稳定 A/B 分桶和规则回退。模型激活与训练分离。实验和学习均默认关闭 |
| `circle-hub.ts / retrieval-circle.ts / bridge.ts` | 原圈子编辑字段、区间和准入规则先执行。必填精确字段构成倒排键，补充语义与复杂条件。原有合作机会使用 `a2a/v55-discovery.ts` 的披露阶段与双方资格。项目同意和交付来自 `a2a/v55-projects.ts` |
| `distribution-service.ts / plaza.ts / market-commerce.ts` | 原广场保留分组与多样性，按实际下发关联反馈。商业询盘、初筛、旧 A2A 和结算经 `platform-store.ts`、`screening-engine.ts`、`a2a-negotiation.ts` 和 `a2a-settlement.ts` 关联真实业务事件 |

### 标识和权限

- 草稿 ID 在本人确认后成为 Intent ID。修正发布新版本并撤回旧意图。作用域与两个意图 ID 排序后生成稳定的 Match ID，双方一致。每次下发产生 Recommendation ID，旧页面的相同轮询投影可复用。协商单有独立 Negotiation ID。受信事件的 Event ID 是 Outcome ID。交易、回执和唯一键防止双计。旧业务保留原始标识和权限，不能跨范围反查对方资料。
- 原始工作笔记由[本地提取器](../../packages/contracts/src/botrank-capability.ts)在设备处理。用户预览和编辑后选择要提交的摘要。普通自述不能变成已验证证明。已验收的项目只能证明团队成果。双方验收的正式协议可由合作方为条款内的技能出具本人、团队、助手或参与者的分工证明。凭证展示技能、分工和验收日期，不披露合同。撤销会撤回引用它的草稿和发布项。平台验证的是出具关系和签约回执，无法独立审计实际工作内容。
- 人、助手、组织分别累计履约。绑定助手需当前归属本人。未绑定具体助手的服务按帖子隔离。圈主可显式选择在本圈代表该组织提供服务，该圈的组织履约与个人分开，不能作为工商核验依据。圈规可以限制介绍信、指定效用合成、要求签约前确认寄样，或限制助手只能对有双边履约记录的供方试报。
- [exchange.ts](../../services/api/src/botrank/exchange.ts) 为每个用户和范围生成 Ed25519 身份。双方核对接收码和签发码，明确选择导出和导入，签名绑定接收方。只传已分享的简介、化名、角色、领域和授权字段，最长 24 小时。签名提供来源与完整性，**内容不加密**，必须通过可信私密通道转交。导入项仅收件人可读且保持待核对。撤销信需送达，不能远程收回已读文字。未接入自动联盟同步、跨实例合同签署或统一清算。
- 匹配需求原文和结构化私有条件会保存在所选服务端。私有策略、实例签名材料与业务数据一同受数据库访问控制和备份保护。不要把 SQLite 文件、备份或模型密钥公开。撤回会清空该意图的原文与索引，已签协议和必要的业务凭证独立保存。关闭学习会阻断该范围的后续个性化，既有导出模型需退回规则并重训。

## 无界面使用

使用本人会话通过 `BOTCAMP_SESSION_TOKEN` 提供授权，在隔离测试服务运行以下命令。默认只起草，确认发布需本人明确选择 `draftId`、`summary`、`alias`、`disclosed` 和 `confirmed:true`。带 `circleId` 可限定单个圈。同一命令可将 `--api-url` 替换成 `--db-path` 指向本人管理的本地库。

```sh
node services/api/dist/cli.js collab botrank --help
node services/api/dist/cli.js collab botrank --api-url http://127.0.0.1:4020 \
  --json '{"kind":"preview","text":"杭州周六上午打网球，3.5级，只打单打，水平差0.5以内"}'
node services/api/dist/cli.js collab botrank --api-url http://127.0.0.1:4020 \
  --json '{"kind":"list"}'
```

HTTP 入口是 `POST /v1/platform/botrank` 和 `POST /v1/platform/botrank/assistant`。CLI 或客户端只有本人的会话才能进入本人通道。Runner 通过 `collaboration.botrank` 限定 `members`、`circleIds`、`feedback`、`clarify`、`counteroffer`。默认不授予权限。MCP 有 `botrank.list`、`preview`、`feedback`、`ask`、`negotiate`、`allocate`、`arrange` 七种工具。助手没有发布、最终确认、验收和签发证明的操作。平台的助手通道也会重新检查本人会话、意图授权与可见性。模型返回后再次检查会话和圈规。会话失效或越权需停止，409 表示需刷新版本或核对条件。

## 验收结论

[本地验收摘要](../qa/botrank-acceptance.json)对应实现提交 `139f89e`。2026-12-13 在 Linux 运行 `pnpm check`，136 个文件通过，1,962 项通过，3 项 macOS 单实例专项跳过。Chromium 独立会话通过 13 项智能匹配流程、8 项旧圈子流程和 14 项屏幕与主题检查。V55 的 HTTP、CLI、MCP 和撤权验收通过。Web 主包构建仍有体积告警，智能匹配界面按需加载，压缩后约 19.5 kB。完整本地回归并不包含真实云服务、付费模型、公开发布或 macOS 桌面环境。

| 场景 | 已实际运行的验证 |
| --- | --- |
| A 义乌外贸 | 双语候选、条件报价、起订量、样品、阶梯价、计价单位、待核对追问、价差与交期、寄样、正式报价、两次签约和两次验收 |
| B 猎头与人才 | 否定语义、薪资、地点、意愿、到岗、团队与个人。API 从实际测试合同取得 KV Cache 个人分工证明，第三方冒用被拒，撤销后失效 |
| C 网球 | 杭州周六、单打、双方容差与圈规、多人预排。明确放宽只对偏好圈规生效。预排不占名额 |
| D 投融资 | 同一创业资料对多份授权条件分别初筛，一次补充技术能力后两家合适的投资人都能匹配，异地对象被过滤，金额未获披露时不返回 |
| E 助手交易 | 翻译、代码审查、视频、数据分析的价格、负载、延迟与授权。翻译服务通过 API 验收后，绑定助手有履约样本，同一人的另一个助手仍为零。未调用真实外部任务 |

[升级前结果](../qa/botrank-baseline.json)和[升级后结果](../qa/botrank-quality.json)使用同一语料摘要。可直接比较的 560 组中 P@3 从 67.71% 到 82.29%，Recall@3 从 66.80% 到 76.88%，二值 NDCG@3 从 0.8260 到 1，MRR 从 0.875 到 1，前三名硬冲突从 21/90 到 0/79。全量 688 组还含 128 组要求个人凭证的招聘样本。21 账户 HTTP 回放未注入模拟证明，132 项通过、86 项待核实、470 项冲突全部排除。业务指标没有真实成熟样本，均保留为空。

**已发现的失败与取舍。** 把召回预算降到 8 时漏掉了 53/167 个合格项。未知信息不会自动补齐。新行业词汇、复杂长句、双重否定和跨语言表达仍需人工复核。语义索引是轻量本地表示，图模型仅在授权子图重排。单进程 SQLite 并发写入时会排队，密集市场的可行边可能接近全量。多实例扩容需按授权域分片，把同一交易的最终写入交给同一权威节点，并以真实负载复测。当前没有实现跨机强一致库存、分布式图训练或自动生产投放。

本地验证了多条件互斥、双方意愿、可追溯的签约与履约、凭证撤销和有限计算开销。没有用合成数据推断商业转化、复购、长期收益、节省工时或每次成功合作的货币成本。[15 项公开代码对照](eigenflux.md)区分了 EigenFlux 的多来源和分布式投放能力与本实现已运行的双边验证，未做对方线上性能比较。

## 复验

```sh
pnpm check
node docs/qa/botrank-offline.mjs
node docs/qa/botrank-http-bench.mjs
node docs/qa/botrank-migration.mjs
node docs/qa/v55-user-journeys.mjs
python3 docs/qa/botrank-web.py
python3 docs/qa/circles-web.py
python3 docs/qa/ui-consistency.py
```

浏览器脚本需要本地 Chromium 和 Python Playwright。迁移演练要求本机缓存含旧锁文件的依赖。见[基准配置](performance.md)、[三种规模与各指标分母](evaluation.md)、[可选本地模型验证](intent.md)及[训练与回退](learning.md)。
