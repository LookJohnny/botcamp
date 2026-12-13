# SQLite 与 PostgreSQL 17 停写迁移

[迁移命令](../../scripts/postgres-migrate.mjs)提供三个操作。导入从已校验的 SQLite 快照创建独立 PostgreSQL schema 和附件目录。校验逐表对比两种存储。导出把 PostgreSQL 当前已提交的业务数据写成新的 BotCamp SQLite 备份包。原数据库、备份和已存在的目标均保留。

**从停写直到完成校验，只允许一个数据源作为业务主库。** `--offline` 表示操作者已停写。脚本不会替你停掉 HTTP 服务、CLI、Runner、定时任务、同步、区域投递或其他实例。数据库事务无法同时冻结对象存储和本地文件系统。迁移期间不要让其他进程访问候选 schema 或修改文件目录。

## 准备

1. 使用与待迁移数据相配套的 BotCamp 版本、Node.js 24、项目指定的 pnpm 和已安装的依赖。在仓库根目录运行 `pnpm --filter @botcamp/api... build`。非常旧的 SQLite 安装应先在一份完整副本上运行当前 SQLite 版本，完成旧表升级并验收，详见 [SQLite 演练](../botrank/migration.md)。
2. 目标为 PostgreSQL 17、UTF-8，使用有权在指定数据库创建 schema 的独立服务角色，移交前核对权限。运行验证使用普通应用角色，无需超级用户或跳过行级权限。服务端通过 `BOTCAMP_POSTGRES_URL` 读取连接地址，勿把连接地址写入脚本、命令参数或迁移报告。仅对可信的本平台快照及其原始建表语句执行迁移。
3. 使用私有存储，并为数据库、WAL、重建索引、文件副本和恢复演练预留空间。下例的 `safe` 是已有的受限目录，`live` 是原 SQLite 文件的绝对路径，`schema` 需要是全新小写标识符。父目录必须存在。备份和附件目录需相互独立，禁止符号链接。备份包含会话、授权、私人价格和个人资料，须加密保管，单独保护校验摘要及迁移报告。
4. 若使用 S3，先按[对象存储说明](objects.md)在源实例配置下运行 `node services/api/dist/storage/object-admin.js pull`，确保所有附件都已回落本地。迁移使用本地副本。目标如需独立运行，分配独立存储前缀，按目标配置执行 `push` 和 `verify`。
5. 单独保存部署配置、区域配对设置和密钥、CLI 私人笔记、模型、Runner 状态、设备数据及其他外部文件。保留原区域归属和配对关系。迁移不授权改变数据地域、开放新访问范围或重放外部交易。

### CLI 私人记忆

SQLite 使用数据库文件所在目录下的 `cli-memory/<ownerActorId>/MEMORY.md`。PostgreSQL 使用 `blobDirectory/cli-memory/<ownerActorId>/MEMORY.md`，其中 `blobDirectory` 为 `BOTCAMP_PG_BLOB_DIR`，缺省为服务工作目录下的 `.botcamp-data/pg-<schema>.blobs`。这些文件不属于 `platform_uploads` 附件清单，双向迁移都需另行保护和复制。

先在停写的源端备份整个 `cli-memory`，保留各用户子目录及文件权限。迁移命令成功后，将副本放入目标上述对应位置，目标目录已有内容时先核对差异，禁止合并覆盖。逐文件核对 SHA-256、所有者、权限和用户目录映射，在受控环境验证原账号可读且未串户。不要把该目录放入 SQLite 备份包内，额外文件会导致官方校验拒绝该包。

## 从 SQLite 导入

先由 SQLite 模式生成新备份。下例不会开启服务或切换流量。

```sh
set -eu
umask 077
: "${safe:?}" "${live:?}" "${BOTCAMP_POSTGRES_URL:?}"
schema=botcamp_candidate
snapshot="$safe/sqlite-before"
blobs="$safe/pg-candidate.blobs"
BOTCAMP_STORAGE_DRIVER=sqlite BOTCAMP_PLATFORM_DB_PATH="$live" \
  node services/api/dist/cli.js --backup-dir "$snapshot"
BOTCAMP_STORAGE_DRIVER=sqlite node services/api/dist/cli.js --verify-backup-dir "$snapshot"
sha256sum "$snapshot/backup-manifest.json"
```

将末行的摘要保存至独立可信记录。备份命令可能更新原库中的最近备份成功时间。将记录中的 64 位小写十六进制值设为 `trusted`，执行以下命令。建议保存每次命令的 JSON 回执。校验必须在目标首次启动及其他写入前完成，登录、曝光等操作都会改变行内容。

```sh
: "${trusted:?}"
node scripts/postgres-migrate.mjs import --offline --schema "$schema" \
  --blobs "$blobs" --bundle "$snapshot" --trusted "$trusted"
node scripts/postgres-migrate.mjs verify --offline --schema "$schema" \
  --blobs "$blobs" --bundle "$snapshot" --trusted "$trusted"
```

核对两次的 `dataSha256`、`tables`、`catalog.ddlSha256`、`inventory` 和 `sequences`。核对完 CLI 私人记忆及其他文件后，候选 API 的部署环境使用 `BOTCAMP_STORAGE_DRIVER=postgres`、`BOTCAMP_POSTGRES_SCHEMA=$schema`、`BOTCAMP_PG_BLOB_DIR=$blobs` 和相同数据库连接配置。仅在受控网络启动候选服务，保持外发动作关闭，验收账号、会话、私聊权限、附件下载、工作台、报价、推荐、协商与重启，再决定是否切换。多实例指向同一份附件和记忆文件时还需确保共享存储与文件访问权限一致。

## 从 PostgreSQL 回迁或恢复

若尚未接收任何新写入，可停掉候选服务，使用原版和未改动的原库或[恢复副本](../botrank/migration.md)。**目标已经发生写入时，直接回到旧快照会丢失后续记录。** 请先停写，使用当前 PostgreSQL schema、匹配的附件目录和应用配置，重新导出以下新备份。之后用同一版本的 SQLite 应用在另一处恢复。原始 PostgreSQL 实例在验收完成前应保持可恢复状态。

```sh
rollback="$safe/sqlite-after"
node scripts/postgres-migrate.mjs export --offline --schema "$schema" \
  --blobs "$blobs" --bundle "$rollback"
BOTCAMP_STORAGE_DRIVER=sqlite node services/api/dist/cli.js --verify-backup-dir "$rollback"
```

从可信的导出回执中记录 `manifestSha256` 并设为 `after`。重新比对后，将备份还原到新的工作目录。

```sh
: "${after:?}"
node scripts/postgres-migrate.mjs verify --offline --schema "$schema" \
  --blobs "$blobs" --bundle "$rollback" --trusted "$after"
node scripts/botrank-snapshot.mjs restore "$rollback" "$safe/sqlite-work" "$after"
```

另行恢复 `$safe/sqlite-work/cli-memory` 和配套配置。使用 `BOTCAMP_STORAGE_DRIVER=sqlite` 和 `BOTCAMP_PLATFORM_DB_PATH=$safe/sqlite-work/botcamp.sqlite`，核对新发生的消息、授权、履约、附件和区域待发顺序。先确认外部回执和已执行动作，防止重新投递。

## 执行与失败边界

- [迁移核心](../../scripts/postgres-migrate-core.mjs)从有效 SQLite 目录读取业务表、索引、视图和触发器，处理延迟外键、自引用和动态 BotRank 表。逆向读取驱动维护的 `__bc_sqlite_schema`。先导入数据，再安装触发器，避免重复写入触发器的历史结果。
- SQLite 备份格式版本为 1，`application_id` 和 `user_version` 为 0。有圈子匹配标记时支持 1 或 2，有 BotRank 核心版本表时支持 `core=1`。检查 SQLite 完整性、外键、PG 字段类型、已验证约束、目录对象和可用触发器。保留行级权限，拒绝额外未知的行级策略，以免以过滤后的数据重建全库。
- 每张表按行标识或复合主键排序，按类型和字节长度计入 SHA-256，逐行数与摘要比较。128 行一批，PG 读取使用事务游标。保留 64 位整数、二进制值、空值、空字符串、交货周小数、隐式行号及自增高水位。区域收发序号按已提交的最高编号恢复，避免 PostgreSQL 回滚消耗的序列值造成 v1 待发断号。
- 仅按上传清单搬运附件，核验字节数与 SHA-256，验证内联数据，去重共享文件。FTS5 按逻辑行迁移，数据库各自重建全文索引。保留 embedding 原始字节，目标已安装 pgvector 时可重建派生向量表。运行期 SSE 票据、分页快照、临时修订游标、物理索引、SQLite 影子表不作为跨库业务数据，连接和分页需重新建立。
- 暂不支持第三方自建扩展、无法映射的列、带 NUL 的文本、未登记的 PG 业务表或任意 SQL 方言。失败会以非零状态退出。导入失败时回滚事务，清理本次独占创建的目标。若进程中断、存储故障或发送提交后连接断开，结果可能未确定。保持停写，保留原件和候选副本，先用 `verify` 检查，不要删除有待核实的目标。导出最后才写入完成清单，缺少有效清单的包不可切换。

## 隔离实库验收

运行时只设置指向本机独立测试库的 `BOTCAMP_TEST_POSTGRES_URL`，移除生产连接变量。脚本创建随机专属 schema 和私有临时目录，结束后只清理测试生成的数据。

```sh
pnpm --filter @botcamp/api... build
node docs/qa/postgres-migration.mjs
```

[验收脚本](../qa/postgres-migration.mjs)在 PostgreSQL 17.12、Node.js 24.22.3 上使用非超级用户、无 `BYPASSRLS` 权限的应用角色实际运行通过。使用合成账号和业务数据，不连接区域对端。

| 检查阶段 | 逻辑表 | 行数 | 目录对象 | 校验序列 | 附件 | 强制行级权限表 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SQLite 导入与独立 CLI 校验 | 162 | 92 | 386 | 171 | 1 | 14 |
| PG 写入后导出与复验 | 164 | 99 | 388 | 173 | 2 | 14 |

验证了会话复用、原密码登录、群聊和任务权限、附件拒绝访问、30 天折算为 30/7 周、同一匹配 ID、反馈、私有谈判策略、跨库新增动态表、已删除自增高水位、区域队列回滚、超出 JavaScript 安全整数范围的值、二进制数据、稀疏隐式行号和 2 条派生向量。错误清单摘要、损坏附件、等行数内容变化、不支持的行级权限、已存在的目标、不可表示的文本均被拒绝。测试未覆盖生产大库耗时、异地容灾、运行中双写或外部履约系统。
