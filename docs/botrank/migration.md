# BotRank 2.0 的 SQLite 升级和恢复

下文保留 BotRank 2.0 原始验证口径。双数据库运行配置、真实 PostgreSQL 测试与新增压测见 [PostgreSQL 17 与本地 SQLite](../postgres/README.md)。

升级时先停写，保留旧版、原数据目录和已校验的快照，在新目录验证候选版本。回滚时从升级前的快照恢复到另一处空白位置，再用配套的旧版本打开。**回滚会回到快照时间点。** 新版一旦接收真实写入，回滚前应再次停写并单独备份新版，先核对新增订单、授权、协商、交付和消息，避免丢失记录或重复执行。

## 可以直接复现的隔离演练

需要 Node.js 24、项目指定的 pnpm、Git、tar、已安装的工作区依赖、旧提交对象及本机 pnpm 缓存。以下命令在仓库根目录执行。

```sh
pnpm --filter @botcamp/api... build
node docs/qa/botrank-migration.mjs
```

[演练脚本](../qa/botrank-migration.mjs) 固定使用 `b5c52c3407d7f8ecfe5d9004a2c4c3d279462986`。它在私有临时目录用 `git archive` 导出旧提交，通过 `pnpm install --offline --ignore-scripts --frozen-lockfile` 和旧版构建脚本生成服务，再让旧服务写入样本。若本机用了自定义 pnpm 缓存，运行前设置 `npm_config_store_dir` 指向缓存根目录。演练不给 API 传入部署环境变量、外部模型或真实数据库路径。任何断言失败都会返回非零退出码，结束后清理临时目录。

本次在 Linux、Node.js 24.22.3、pnpm 10.34.9 环境运行通过。数据为三个人工注册的测试账号、一个杭州网球圈、两条互相匹配的供需、一次同意联系、一次单侧忽略和一个非空附件。检查覆盖以下操作。

| 阶段 | 实际验证 |
| --- | --- |
| 旧版 | 使用真实登录、圈子、联系和上传接口，在库仍打开时用旧版备份并验证 SQLite 与附件 |
| 升级副本 | 核对 7 张有数据的业务表全部行，验证旧账号登录、联系人、忽略偏好、非成员不可见、附件内容一致和无权读取返回 403 |
| 新版 | 两个旧账号分别预览并确认发布供需，22 元、8 天、可定制的供方进入正式推荐，重启后仍只有 2 个有效意图和 1 个相同 ID 的匹配 |
| 新版灾备 | 用新版再次备份，恢复到独立目录，重放旧功能和新匹配检查 |
| 旧版回滚 | 通过恢复命令行还原升级前快照，旧版可读，第三名用户入圈后重启仍能看到两条供需 |
| 异常 | 目标目录已存在、清单哈希错误、附件内容被改动均拒绝恢复。备份完成后原数据库的 SHA-256 与附件字节保持不变，原备份再次校验通过 |

七张业务表为 `circle_cards`、`circle_policies`、`circle_profiles`、`circle_contacts`、`dist_circle_members`、`circle_card_feedback` 和 `platform_uploads`。核验还执行 `PRAGMA integrity_check` 和 `PRAGMA foreign_key_check`。本次样本仅覆盖上述业务和版本，不足以推断大库升级耗时、跨区域切换或所有历史版本的兼容性。

## 数据变更

- [CircleHub](../../services/api/src/circle-hub.ts) 在初始化时用 SQLite 保存点把 `circle_match_meta.matcher` 从 1 升到 2，重建启用自动匹配的有效圈子的检索数据与 `circle_suggestions`。失败会回滚该保存点，已升级的库重启会跳过重建。派生推荐的分数、顺序和结果可能变化。旧圈子卡片继续遵循原圈子的权限。
- [BotRankService](../../services/api/src/botrank/service.ts) 初始化时调用[建表事务](../../services/api/src/botrank/store.ts)，记录 `br_versions.core=1`，添加意图、匹配、问题与交换等表。检索、协商和反馈等组件分别按需初始化自己的表及索引。旧圈子内容不会自动变为对外发布的新意图。演练确认第一次主动发布前 `br_intents` 为空。
- 回滚使用完整快照。不要通过手动调低版本号、删除新表或直接用旧程序打开已升级的工作库来代替恢复。

## 运维步骤

下面的示例假定已停写，`old` 是旧版构建目录，`live` 是现有 SQLite 文件的绝对路径，`safe` 是数据目录外受限且空间充足的备份与演练目录，当前工作目录是已构建好的新版仓库。真实操作需要先确认备份容量、保留策略和维护窗口。保持网络同步、任务派发、消息投递、支付和外部模型调用关闭，避免副本产生实际业务动作。

```sh
set -eu
umask 077
: "${old:?}" "${live:?}" "${safe:?}"
snapshot="$safe/pre-botrank"
BOTCAMP_PLATFORM_DB_PATH="$live" node "$old/services/api/dist/cli.js" --backup-dir "$snapshot"
node "$old/services/api/dist/cli.js" --verify-backup-dir "$snapshot"
sha256sum "$snapshot/backup-manifest.json"
```

将输出的 64 位 SHA-256 单独保存到可信记录，妥善保护含账号、消息、授权和私有条件的快照。现有备份程序可更新源库里的最近备份成功时间。SQLite 快照包含配套的 `botcamp.sqlite.blobs` 文件集。CLI 私人笔记、Runner 状态、模型文件、独立对象存储和部署密钥需另行备份，并检查与原数据路径的关联，详见[部署和恢复指南](../../deploy/README.md)。

使用可信记录中的摘要设置 `trusted`，保留旧目录和快照。恢复工具会校验源包和复制结果的清单、库文件哈希、完整性与附件，拒绝覆盖现有目录。目标的父目录应位于私有存储，操作期间保持源快照和父目录不被其他进程修改。

```sh
: "${trusted:?}"
node scripts/botrank-snapshot.mjs restore "$snapshot" "$safe/candidate" "$trusted"
```

在受控的隔离环境里，仅将候选服务的 `BOTCAMP_PLATFORM_DB_PATH` 指向 `$safe/candidate/botcamp.sqlite`。首次启动会更新数据库，之后用业务检查和重启校验这个工作副本。原快照的清单只描述备份时刻。确认账户、附件、权限、协商和交付状态都符合预期后再决定切换，避免两个目录同时接收写入。

若需回滚，先停掉候选服务，保留其目录并核对快照时间点之后的写入。在仍有新版工具可用时执行以下命令。

```sh
node scripts/botrank-snapshot.mjs restore "$snapshot" "$safe/rollback" "$trusted"
node "$old/services/api/dist/cli.js" --verify-backup-dir "$safe/rollback"
```

仅在校验通过且后续写入已妥善处理后，使用原版本和配套部署配置打开 `$safe/rollback/botcamp.sqlite` 并核验数据。恢复工具只复制和核验数据，不启动服务、不切换流量。
