# 区域数据迁移演练

此目录保留早期区域表演练。迁移现有服务请用[全平台迁移和反向恢复](../../../docs/postgres/migration.md)，按[验收说明](../../../docs/postgres/README.md)验证实际 PostgreSQL 运行时。

在来源区域的隔离测试机上使用 Node 24 和 PostgreSQL 17 的 `initdb`、`pg_ctl`、`psql`。用普通用户运行，确保本地临时目录加密且有足够空间容纳快照、导出数据和临时数据库。先在源码根目录用合成数据验证。

```sh
pnpm --filter @botcamp/api... build
node --test deploy/aws/postgres/rehearse.test.mjs
```

选取可信的完整离线备份目录，按原始区域、对端 HTTPS 地址和协议执行。下例用于中区并行队列。美区改用 `--region us` 和原中区地址。当前结构的串行队列选择 `--protocol v1`，并行队列选择 `v2`。

```sh
node deploy/aws/postgres/rehearse.mjs \
  --backup /secure/offline/cn/backup-copy \
  --region cn --peer https://us.example.com --protocol v2
```

工具先调用现有 CLI 核验数据库和附件，再核对区域绑定、账号归属和队列格式。至少需要一个已绑定的本区人类账号。每次新建私有 Unix 套接字和临时 PG17 集群，关闭 TCP，忽略数据库连接环境变量。对端地址只用来核对绑定。完成后销毁临时库。若进程被强制中断，需检查本机受保护的 `/tmp/bc-region-pg-*` 残留。

退出码 0 表示 11 张 `region_*` 表的行数、按原始 rowid 排序的 SHA-256 和只读权限检查均通过。JSON 提供每表结果和成员、未授权者及撤权后的检查结果。非零时查看 `stage`。旧结构、错区、错对端、错协议、损坏备份或 PostgreSQL 初始化失败均会终止演练。遇到 `initdb_shared_memory` 时换用具备共享内存的隔离测试机。

演练范围限于区域协作数据。PG 临时角色只验证账号、项目和消息的读取隔离。平台账号主表、会话、凭证、任务、附件原件和其他业务表仍由原平台管理。完整迁移还需要运行时存储适配、实际身份和写入授权、并发与故障恢复验证。演练成功不会改变线上读写路径。
