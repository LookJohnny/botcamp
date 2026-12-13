# 多实例的 Redis 失效通知

默认 SQLite 安装不需要 Redis。PostgreSQL 模式的 API 可以使用 Redis Pub/Sub，让连接另一台网关的浏览器得知页面已过时。用户数据、权限、推荐状态、协商、票据和交易的一致性都由数据库负责。停用通知或重启 Redis 不会改变业务数据。

## 启用和停用

在连接同一 PostgreSQL 库、同一业务 schema 的 API 实例上，为以下三个变量注入一致的配置。不同租户和测试环境应使用独立的命名空间和密钥。Redis 的频道跨逻辑数据库可见，不能用数据库编号隔离租户。

| 变量 | 用途 |
| --- | --- |
| `BOTCAMP_REDIS_URL` | 独立 Redis 实例的连接地址。支持 `redis://` 和 `rediss://`，数据库仅限默认的 0。生产访问应使用 TLS 和专用账户 |
| `BOTCAMP_REDIS_NAMESPACE` | 1 到 96 个字符，以英文字母或数字开头，可含点、下划线和连字符。频道名为 `botcamp:invalidate:v1:<namespace>` |
| `BOTCAMP_REDIS_SECRET` | 同一组 API 共享的随机密钥，建议由密钥管理器生成 32 个随机字节再编码。配置最短 32 字节。独立于 Redis 账户密码 |

`services/api/src/cli.ts` 在 PostgreSQL 模式下调用 `redisBusFromEnv`。没有设置地址时不创建连接。指定地址却缺少命名空间或密钥时，启动报配置错误，避免落入其他系统的频道。每个进程需要两个连接和各自唯一的节点 ID。Redis 账户应只允许连接、在指定频道上发布及订阅。移除地址并重启 API 即可关闭通知，不需要回滚数据库。轮换密钥期间新旧实例无法接收彼此的通知。

## 从写入到刷新

1. 现有路由在完成业务操作后调用 `PlatformEventHub.publish`。当前实例沿用原有的 SSE 展示和权限检查。由 API 之外的进程直接写入数据库，不会自动进入这个流程。
2. `services/api/src/storage/redis-bus.ts` 只投递刷新提示。原始正文、报价、登录信息、展示名、模型特征和逐人定制的数据都不会加入提示。发送节点、时间、受众、发起人及线程标识以 AES-256-GCM 加密，频道名作为附加认证数据。每条消息使用新随机数。Redis 仍可观察频道、流量、时间和包长。
3. 接收端校验密钥和时间戳，超过 15 秒的时钟差或延迟会被拒绝。近期随机数使用最多 4,096 项的去重表。事件中心忽略自身节点的回声，按受众、线程权限和屏蔽关系分发。远端浏览器只得到空载荷的 `sync.applied` 或 `region.updated`，经当前登录身份重新请求原 API。权限和内容以重新读取的结果为准。
4. 相同目标及访问限制的通知在 100 毫秒内合并。显式接收人超过 1,024 时分包，超过 32,768 时丢弃通知。仅公开帖子、评论和资料更新允许无指定受众的刷新。打字、已读、在线状态等短期信号留在本机。

每个进程最多暂存 256 组待刷新受众，每包不超过 64 KiB。无法连接或队列饱和时可以丢弃提示。网络恢复后自动重连并订阅，不重放停机时的事件。跨节点切换仍使用原 SSE 进程标识及本机历史，不能用作可靠消息队列。需要即时确认时应从原业务 API 查询。程序化接入可用 `bus.status` 检查连接、发送、接收、丢弃和重连计数。关闭网关时也应调用 `bus.close()`。

## 本地验证

测试只在配置了测试专用变量后启用相应集成用例。Redis 必须有本机 `redis-server` 和同目录的 `redis-cli`。测试会用随机端口、临时密码和临时目录启动自己的回环服务，禁用数据持久化，不使用部署连接地址。PostgreSQL URL 指向本机独立测试库，测试创建独占的随机 schema，结束后只清理该 schema。

```sh
export BOTCAMP_TEST_REDIS_SERVER="$(command -v redis-server)"
# 另行设置 BOTCAMP_TEST_POSTGRES_URL 为本机测试库的连接地址
pnpm exec vitest run tests/postgres-redis.test.ts tests/botrank-learning.test.ts
```

实测 Redis 8.0.2、PostgreSQL 17 及两台本机 HTTP 网关。验证了实际发帖、远端 SSE 唤醒、另一实例重新读取、停用 Redis 后继续读写、冷启动与重连、错误密钥、命名空间、去重、权限变化和大受众分批处理。测试也覆盖使用同一 PostgreSQL 的批量曝光、重复请求、撤权与按主体读取信誉。尚未验证跨机房网络、托管 Redis、故障切换集群、生产负载和真实业务转化。

## 验证刷新后的数据

`LearningStore.signals` 每批最多读取 128 项，分别查询当前用户授权的历史反馈和对应主体的信誉。关系图仍只按有授权且有关系记录的用户读取。模型授权只在同一同步事务内复用，授权变更后重新读取。新匹配和原有广场都使用批量路径，`recordRecommendations` 每批最多写 32 项。写入按原位置绑定，重复请求复用原 ID，单页任一项失败时整页回滚。广场下发前重新检查公开性、作者、内容类型与屏蔽关系。

以下独立回归针对 PostgreSQL 业务路径，可在不启用 Redis 的情况下复现。需要本机构建产物、Chromium、Python Playwright、Node 24 和本地测试库。优先使用 `BOTCAMP_PG_APP_URL` 非超级用户，其次使用 `BOTCAMP_TEST_POSTGRES_URL`。每次运行生成独占随机 schema、隔离的临时文件目录并在退出时清理，检查 PostgreSQL 实际写入的人类账号数。不加 `--postgres` 时走原来的 SQLite 流程。

```sh
python3 -B docs/qa/botrank-web.py --postgres
python3 -B docs/qa/circles-web.py --postgres
python3 -B docs/qa/ui-consistency.py --postgres
node docs/qa/v55-user-journeys.mjs --postgres
```
