# PostgreSQL 17 表结构与跨区并发

## 建库路径

`services/api/src/storage/postgres.ts` 为每个应用实例建立专用连接，选定独立 schema。初始化时安装 `pg-schema.ts` 中的 `schemaSupportSql()`。网关和 BotRank 继续调用各自维护的建表与升级语句。驱动经 `splitStatements` 切分，再通过 `translateSchema` 处理单条迁移。转换结果和源结构登记以同一批 PostgreSQL 语句提交。仅支持仓库维护的 SQL 子集，不能接收用户提交的任意建表语句。业务查询见[查询兼容说明](query.md)。

| 源结构 | PostgreSQL 实现及边界 |
| --- | --- |
| `INTEGER`、`REAL`、`BLOB`、`TEXT` | 分别使用 bigint、double precision、bytea 和 text。现有 ISO 时间继续用文本，触发器按 UTC 毫秒处理。商业条款中的 delivery_weeks、locked_delivery_weeks 和 delta_delivery_weeks 保留小数周 |
| 自增键和行标识 | 整数主键接受显式导入或 identity 自动分配。另设 `__bc_rowid` 保存行标识，查询适配层从普通星号投影和无列名写入中排除此内部列 |
| 约束与索引 | 保留检查、唯一、部分索引和删除行为。外键默认即时检查，停写批量迁移可在事务内延后检查 |
| 全文检索 | 四类 FTS5 表使用带 GIN 索引的生成向量。保留应用分词，未索引字段只建查找索引。IM 分别匹配线程 ID 和正文或附件的不同权重，成员与可见范围仍由业务查询校验 |
| 触发器和视图 | 用 PL/pgSQL 行级触发器执行原条件，包含删除回执、书签恢复、摘要版本和区域身份约束。公共圈视图在圈表补列后刷新，仍排除已配置圈规的圈子 |
| 升级与恢复 | `__bc_sqlite_schema` 保留 SQLite 源定义及创建次序。重复建表不会覆盖旧定义。新增列、删除独立列、表改名和删除对象均更新登记。删除列前需显式处理依赖该列的索引、触发器、约束和视图。新类型的迁移需先补充适配和回迁测试 |

**恢复使用[停写迁移流程](migration.md)。** 结构登记只包含定义，无法还原已被删除的业务数据。升级前保留可恢复的数据、对象及配置备份。跨区共享修订表及其触发器只在 PostgreSQL 中持久化。导回 SQLite 后由区域服务重新建立连接级修订状态。

## 多副本区域投递

`services/api/src/a2a/region-relay.ts` 对同一 schema 的入队事务加事务级建议锁，以已提交且保留的发送箱最大序号分配下一号。写事务回滚后即使数据库序列已前进，v1 接收端依然能按连续编号处理。取消和已送达的行保留序号，不能自行清空发送箱。

回执与项目写入遵守相同的事务锁顺序，防止低修订号晚提交造成增量通知遗漏。发送端通过 PostgreSQL 会话级建议锁独占同一通道，取得锁后复读任务。v1 串行处理全队列，v2 按项目通道并行。等待网络时不持有开放事务。连接失效后服务器释放会话锁，存活副本可重新发送。收件箱检查序号、标识、通道和摘要，重放返回已提交的回执。请求或应答丢失时可能发生多次网络发送。

同一区域的副本应共享数据库和 schema、配置相同的对端及协议，使用直连或保持会话绑定的连接池。按事务复用后端连接会破坏会话锁。实际故障切换时长还取决于数据库检测断连的速度，以及投递轮询、超时和重试间隔。

## 本地复核

构建后向测试进程提供隔离测试库的 `BOTCAMP_TEST_POSTGRES_URL`，账号需能创建临时测试 schema。禁止指向生产库。用例生成随机 schema 并在结束时清理。

```sh
pnpm build
pnpm exec vitest run tests/pg-schema.test.ts tests/pg-schema-region.test.ts
pnpm exec vitest run -c vitest.postgres.config.ts tests/v52-*.test.ts -t 'guards all 9'
pnpm exec vitest run tests/region-relay.test.ts tests/region-relay-parallel.test.ts tests/region-sync.test.ts
```

- 不提供数据库地址时，第一组测试只执行切分和本地 SQLite 启动 DDL 采集检查。第二组必须有真实测试库。
- 在本地 PostgreSQL 17.12 上，使用非超级用户、无 `BYPASSRLS` 权限的应用角色复核了结构和跨进程用例。带区域和 BotRank 的一次空库启动快照登记了 182 张源表、223 个显式索引、31 个源触发器和 1 个视图。加上区域修订触发器，共有 38 个应用触发器。该数字仅描述当次启动，额外按需创建的业务表会改变统计。测试逐项核对当前 SQLite 目录，重新执行登记的 DDL 并运行 SQLite 完整性检查。
- 多进程用例让两个 Node 进程连接同一侧的 schema，另一侧使用独立 schema，通过本机回环 HTTP 交换签名消息。并发度 1 和 4 均覆盖回滚后入队、并发重复邀请、重复投递竞争、增量同步、双端授权、单一任务租约、旧租约拒绝、双方预览与验收、强制退出发送进程后接管。
- 这些是本机数据库和合成项目验证。跨地域网络、数据库主从切换、长时间故障、真实业务吞吐和商业效果需要另行验证。
