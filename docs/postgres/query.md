# PostgreSQL 查询兼容与验收

应用仍通过现有存储接口读写。HTTP、CLI 和 MCP 复用同一条查询路径和业务权限校验。数据层由 `services/api/src/storage/postgres.ts` 建立会话并选择专属 schema。查询辅助函数使用调用者权限。数据库连接和迁移权限仅供受信任的服务及运维进程使用。

## 方言边界

`pg-query.ts` 的 `translateQuery` 处理单条由应用维护的 SQL，配套函数位于 `pg-query-support.ts`。事务边界由会话管理，建表、索引、视图、触发器和源 DDL 登记由 `pg-schema.ts` 处理。业务参数经驱动独立绑定。转换器不接受用户编写的 SQL。

| SQLite 入口 | PostgreSQL 行为 |
| --- | --- |
| `?` 和 `?NNN` | 规范化为按位置绑定的参数。保留注释和带引号文本中的占位符语义，不在文本内做参数替换 |
| `INSERT INTO t VALUES` | 查业务列并按原顺序展开，排除兼容层元数据，支持 ALTER 后新增的业务列 |
| `INSERT OR IGNORE` | 唯一键冲突时跳过写入，类型、检查约束及外键错误继续上报 |
| `INSERT OR REPLACE` | 以主键为目标原子更新其余业务列及行标识。缺省列使用新行默认值，避免先删后插导致的外键级联。具有独立非主键冲突或依赖删除触发器的新增写法需单独适配 |
| `rowid`、`INDEXED BY`、`CROSS JOIN … ON` | 依次对应持久行标识、交由优化器选择索引、等价内连接。显式查询的 rowid 可见，星号投影隐藏内部列 |
| `json_each`、`json_extract`、`json_set` | 对应现用 JSON 数组拆分、固定路径读取和文本值写入。数字文档编号按 bigint 比较。协商有效期保持 ISO 文本 |
| `unicode_lower`、`instr`、`LIKE`、`COLLATE NOCASE` | 使用 Unicode 规范化、字符位置、大小写无关模式和小写等值比较。跨字符集排序仍受数据库排序规则影响 |
| `strftime`、`unixepoch`、截止时间判断 | ISO 毫秒使用 UTC。查询按语句时间计算，A2A 截止时间使用实际执行时钟 |
| `sqlite_master` 和 `PRAGMA table_info` | 读取当前 schema 的 DDL 登记及实际列定义，不向应用暴露全文向量或内部行标识 |
| `PRAGMA foreign_key_check` | 在当前 schema 遍历真实外键并检查缺失的父记录。覆盖延迟外键、复合主键和可空引用。运维检查应使用具备完整数据可见性的授权账号 |
| `PRAGMA data_version` | 跨区服务使用共享修订表的物理代次标记。每个写入会话都执行修订触发器，日常更新只依赖逐项目修订号，不会导致每次写入都强制全量同步 |

PG 连接自身管理日志、缓存、锁超时和外键。兼容层跳过原有 SQLite 本地调优指令。只读切换映射到 PG 会话事务设置。新增 SQLite 专用函数、表达式、分页或数据类型需要先运行下述编译探针和行为测试。

## 检索

原有中英文分词器继续生成词元。四类搜索表使用带 GIN 索引的生成向量。`__bc_fts_query` 处理应用生成的引号词元、前缀、合取、析取与括号，在消息正文及附件、线程 ID 两类字段之间分别限定权重。读取消息仍要求应用 SQL 独立执行成员、公开范围、拉黑及撤回检查。搜索索引不承担授权职责。

动态排序使用带权重的 PostgreSQL `ts_rank` 并取负值以保留原调用方按升序消费的约定。标题命中可优先于正文。两种数据库的分值尺度、并列排序和分词边界有差异，不能由回归样本推导出线上相关性提升。

## 本地复查

使用空闲、隔离的 PostgreSQL 17 测试库，只向测试进程提供 `BOTCAMP_TEST_POSTGRES_URL`。完整 PG 回放还可通过 `BOTCAMP_PG_APP_URL` 使用同库受限应用角色。不要让这些变量指向生产数据库。

```sh
pnpm build
pnpm exec vitest run tests/pg-query.test.ts tests/pg-query-audit.test.ts
pnpm exec vitest run -c vitest.postgres.config.ts
```

- 单元与数据库对照测试会创建独立随机 schema 并在结束后清理。没有测试 URL 时，仅运行不依赖数据库的用例。
- 编译探针解析 API TypeScript 源文件，捕获独立完整语句，使用真实网关创建表、视图与区域模型。可变长度的 IN 列表以一个参数检查。PG 的 PREPARE 只校验结构、列名、参数类型等，不产生真实交易。字符串拼接、动态 CTE 及运行时分支仍需业务回放。
- 跨区项目回放中，主站之间只在测试明确触发时交换数据。对照站使用正式离线导出器生成的 SQLite 备份，共七次独立导出，核对校验摘要后继续执行 HTTP、CLI 和 MCP 角色断言。默认 SQLite 测试仍通过原生 VACUUM 复制文件。

### 本地验收记录

在 PostgreSQL 17.12 隔离实例，查询测试和编译探针共 13 项通过。该次源代码中 2087 条 SQL 出现位置全部通过 PREPARE，数量包含同语句在不同位置的重复出现。可在上述测试命令加 `--reporter=verbose --silent=false` 查看当前检出版本的数量。第二个数据库连接实际写入与回滚后，首个连接能按项目读到正确修订，重建修订表物理文件后代次改变。区域项目与准入原有的 23 项分别在 PG 回放与默认 SQLite 路径通过。仅本地验证，未访问生产租户。
