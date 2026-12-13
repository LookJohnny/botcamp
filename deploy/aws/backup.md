# BotCamp 区域备份与恢复演练

在各站点所属的 AWS 区域内独立运行。每次上传生成一份完整快照，包含 SQLite 数据库、所有引用的外置附件和校验清单。单独的客户端笔记、Runner 状态、TLS 证书、部署配置和区域密钥需分别保管。恢复工具只创建新目录，不会启动网关、修改在线数据库或切换流量。

| 站点 | AWS_REGION | 对象前缀 | 允许的对端 |
| --- | --- | --- | --- |
| `cn` | `cn-northwest-1` | `backups/cn/` | 绑定的美国站 HTTPS 源 |
| `us` | `us-east-1` | `backups/us/` | 绑定的中国站 HTTPS 源 |

## 运行环境与权限

- 使用 Linux、Bash、Python 3.9+、Docker Compose v2、GNU tar、sha256sum 和支持 [条件完成分片上传](https://docs.aws.amazon.com/cli/latest/reference/s3api/complete-multipart-upload.html)的 AWS CLI v2。服务器无需安装 Node.js。
- 通过服务的 `EnvironmentFile` 或已导出的环境变量设置 `BOTCAMP_REGION`、`AWS_REGION`、`BOTCAMP_BACKUP_BUCKET`、`BOTCAMP_BACKUP_BUCKET_OWNER`（12 位桶所属账号）、`BOTCAMP_PEER_URL` 和 `BOTCAMP_RELAY_CONCURRENCY`。并发为 1 对应 v1，2 至 16 对应 v2。恢复时须匹配快照原有的协议版本和对端。各站分别使用自己的配置和角色。
- 上传还需当前区域 Compose 的运行环境，以及指向本区加密磁盘的绝对路径 `BOTCAMP_REGION_BACKUP_ROOT`。目录仅供备份服务访问。下载还需设置 `BOTCAMP_IMAGE` 为已在本机加载、与快照匹配且可信的 API 镜像。下载验证不需要在线服务或配对密钥。
- 在目标桶上授予两种角色 `s3:GetBucketLocation` 和 `s3:GetBucketPublicAccessBlock`。上传角色仅在本站备份前缀拥有 `s3:PutObject`、`s3:AbortMultipartUpload`。恢复使用独立角色，在该前缀授予 `s3:GetObject`。工具无需列出或删除对象。使用角色的短期授权，不把访问密钥写入部署文件。
- 每次操作都核对桶所属区域和所有者，要求四项阻止公开访问设置均已开启。桶内禁止跨区域复制。模板设置 SSE-S3 加密、版本控制和 [生命周期规则](terraform/storage.tf)。当前对象 14 天后到期，非当前版本保留 1 天，未完成分片 1 天后清理。按需要调整保留期并核算全量快照用量。

## 备份前的容量检查

在运行 API 的区域主机上执行。此命令只读取本地统计，不调用 AWS、不创建快照。首次运行时若暂存目录尚不存在，按最近的已有父目录测量。

```bash
bash deploy/aws/backup.sh capacity
```

退出码为 0 表示完成测量。自动化同时检查 JSON 中的 `capacity_ok`，1 表示两处空间均够用，0 表示至少一处不足。测量异常返回非零退出码。上传在持有本地备份锁时重新测量，空间不足返回 `INSUFFICIENT_SPACE`，在导出快照和调用 S3 前停止。

| JSON 字段 | 含义 |
| --- | --- |
| `snapshot_estimate_bytes` | SQLite 当前页数乘页大小、按路径去重的外置附件字节数，以及文件系统和校验清单开销 |
| `root_free_bytes` / `root_required_bytes` | 主机根盘和 API 容器 `/tmp` 可用量取较小值，需容纳一份快照和余量 |
| `data_free_bytes` / `data_required_bytes` | 主机暂存目录和在线数据存储可用量取较小值，需容纳一份快照、一个 64 MiB 分片和余量 |
| `reserve_bytes` | 512 MiB 与快照估计值 20% 中的较大值，留给写入增长、WAL 和临时开销 |
| `shared_volume` | 两个主机路径位于同一文件系统时为 true。两项需求均显示合并峰值，按一份主机副本加上容器副本或分片中的较大者，再加余量 |

容量估算不锁住生产写入，不能保证作业期间其他进程不会耗尽空间。告警时先查看对应磁盘和历史快照增长，避免删除在线库、附件或 WAL。若备份期间并行检查容量，统计反映当前已用空间，可能暂时无法再容纳另一份快照。

## 上传

在对应站点的运行环境中，从项目根目录执行一次即可。自动化任务和获授权的运维人员使用同一入口。

```bash
bash deploy/aws/backup.sh upload
```

脚本执行 [区域备份](../backup-region.sh)，核对数据库归属，在线导出并校验数据库及附件，复核复制到主机的文件。对象键包含完整归档的 SHA-256，因此对同一份已校验的主机副本按固定顺序读取两遍。第一遍计算 tar 字节流长度和摘要，第二遍边生成边上传，磁盘只暂存一个 64 MiB 分片。每片校验 SHA-256，两遍长度和整包摘要均一致后才使用 `If-None-Match: *` 完成上传。若内容变化，返回 `ARCHIVE_CHANGED` 并尝试中止分片上传。单包上限为 625 GiB。每次重新执行都会生成新快照。相同临时根目录下的并发任务会收到 `BACKUP_BUSY`。

例如已计文件系统开销的 10 GiB 快照，分盘时根盘至少需要 12 GiB 可用空间，数据盘至少需要 12 GiB 加 64 MiB，已占用的生产数据另计。作业正常完成或返回可处理错误时只清理本次创建的临时材料。主机意外停机后，确认没有运行中的任务，再检查残留的隐藏临时目录。单独运行本地备份命令生成的历史文件始终保留。

标准输出是一行 JSON。只有退出码为 0 且 `event` 为 `botcamp_s3_backup_uploaded` 才计作上传成功。保留 `region`、`bucket`、`key`、`sha256`、`bytes` 和清单时间 `created_at` 作为本区恢复记录。回执另含 `parts`、`db_sha256`、`db_bytes`、`blob_count`、`blob_bytes` 及备份前的容量指标。应用自身备份时间只记录本地导出。异常会返回非零退出码、`ok=false`、`stage` 和 `code`。遇到 `ACCESS_DENIED` 时由管理员核对角色和桶所有者，遇到 `KEY_CONFLICT` 时先查已有对象，遇到 `CHECKSUM_MISMATCH` 时停止使用该副本。不要将失败任务或权限撤销后的拒绝计作备份成功。

双站检查点工具调用 `bash deploy/aws/backup.sh upload --checkpoint`。该模式从本次快照直接生成本地回执摘要，遇到未排空的队列或回执序号缺口会在发起分片前停止。上传成功后 JSON 增加 `summary`，供本地配对工具使用。它只证明本地快照通过检查。必须再验证对端才能确认双站恢复点。不要跨站发送完整的上传回执。

## 成对恢复点

每站每分钟通过 `region-probe` 对同一 HTTPS 交换地址发起签名请求，检查站点、协议和本次随机数。即使没有消息也能发现对端离线。主机只向本区 CloudWatch 上报可达性、耗时和其他汇总指标。探测命令无需用户会话，不写项目或业务队列。

自动配对默认关闭。经两站负责人确认摘要传输范围后，两份 Terraform 输入同时设置 `paired_checkpoints=true`。主机由此获得 `BOTCAMP_PAIRED_CHECKPOINTS=1`，并开启配对年龄告警。已有部署需先看计划中的主机替换，在维护窗口按原卷重新安装。只对一站开启无法配对。

1. 安装或启动计时器约一分钟后及每天 05:00 UTC，各站独立备份。上传前要求出站、入站记录没有待确认事件和序号缺口。遇到积压或缺口时退回单站上传并保留旧配对时间。两站同时活跃可能导致本次无法配对。
2. S3 确认后，主机在 `/srv/botcamp/checkpoints` 保存私有候选记录，仅将 `exchange/latest.json` 所在目录只读挂载给 API。经签名探测可向对端返回本次快照标识摘要、绑定双方及协议的双向回执摘要、保守的快照时间和已确认的配对编号。对象键、桶名、消息、事件明细与计数均留在本区。
3. [配对工具](checkpoint.py)要求快照时间相差不超过 15 分钟、候选年龄不超过 6 小时、时钟向前误差不超过 120 秒，且两个方向的回执完全匹配。两站各自条件写入本区 `backups/<site>/pairs/<pair_id>.json`。只有观察到对端也已保存相同编号，才原子更新本站 `verified.json`。计龄从两份快照中较早的时间开始。新配对失败时沿用上一次成功时间，未知或无效时上报 999 小时。

在两站主机分别以运维身份检查。手动演练时先暂停业务写入、保留交换通道，排空队列后在同一窗口分别启动备份。给双方留出至少两轮探测时间。以下命令通过现有 systemd 单元运行，无需手工导出配对密钥。

```bash
systemctl start botcamp-backup.service
journalctl -u botcamp-backup.service -n 8 --no-pager
systemctl start botcamp-metrics.service
journalctl -u botcamp-metrics.service -n 12 --no-pager
```

| 观察结果 | 处理 |
| --- | --- |
| `peer_ok=0` | 核对对端服务、两站域名、证书、来源地址、配对配置和协议。保持原队列和索引。 |
| `WAITING_FOR_LOCAL`、`WAITING_FOR_PEER`、`UPLOADING`、`WAITING_FOR_PEER_INDEX` | 检查双方开关和最近上传作业，等待下一轮探测。 |
| `OUTSIDE_WINDOW` | 候选已超时或时差过大。上次已核对的配对年龄仍然有效。需要新恢复点时校时后双站重新拍快照。 |
| `RECEIPT_MISMATCH`、`STALE_PUBLICATION` | 对照最近变更、回执和队列，必要时双站停写、排空、核对后重新备份。 |
| `INDEX_FAILED`、`INDEX_CONFLICT`、`INVALID_MARKER` | 检查角色、本地文件和本区 S3。条件写入冲突时不可假定成功，重新生成双站快照。新双向确认可修复损坏的本地标记。 |
| 两站 `MATCHED` 且 `pair_id` 一致 | 用独立恢复角色分别取回同编号的本区索引，确认各自的 `site`、一致的 `proof` 与 `at`，按各自 `key` 下载验证。索引与快照适用同一生命周期。 |

配对只说明快照中的区域交换记录吻合。它不能证明两个数据库处于同一全局事务、附件可用或用户已授权恢复。恢复前仍需以下离线校验及负责人确认。还原到其他时间点、切换对端或重新启用配对前，停计时器和网关，隔离旧候选、标记、投影与 `last-upload`，重新创建权限正确的目录并重新验证。不要让还原后的服务沿用旧副本的成功时间。

## 以独立身份下载和验证

使用同区域的隔离主机和恢复角色。准备受保护的加密目录作为父目录，取上传成功记录中的完整 `key` 设置 `BACKUP_KEY`。下面命令要求目标目录尚不存在。

```bash
bash deploy/aws/backup.sh download "${BACKUP_KEY:?}" /srv/botcamp-drills/checkpoint-001
```

下载兼容原有归档。隔离恢复机仍需同时存放完整 tar 和解出的副本。脚本校验对象键中的整包 SHA-256，仅解出预期的普通文件。随后通过断网、只读的本地容器核对数据库站点、对端与协议版本，并执行应用的 `--verify-backup-dir`。只有成功时才发布权限为 0700 的新目录，并输出 `botcamp_s3_backup_verified`。可在断网环境中复查已下载的副本。

```bash
bash deploy/backup-region.sh --verify-offline /srv/botcamp-drills/checkpoint-001
```

**文件校验通过后仍需业务恢复演练。** 参照[区域恢复指南](../REGIONS.md#operations-and-recovery)，协调两站暂停写入、排空队列后各自备份。在隔离环境保留原始副本，复制并同时重命名数据库和附件目录。核对账号、任务、消息顺序、非空附件哈希和两端投递序号。由负责人确认恢复点和切换时间，确保每站只有一个写入实例。禁止将恢复副本直接连回生产对端。

## 两站离线核对回执

在每个站点本地对**已经验证的同一停写检查点**运行下列命令。使用对应站点的 `BOTCAMP_DOMAIN`、`BOTCAMP_REGION` 和 `BOTCAMP_PEER_URL`。工具需要带 SQLite 的 Python 3.9+。它从清单复核数据库大小及哈希，只读打开离线副本，从区域锁识别 v1 或 v2，无需区域密钥或 AWS 凭证。

```bash
umask 077
set -C
python3 -I deploy/aws/reconcile.py export /srv/botcamp-drills/checkpoint-001 > "${BOTCAMP_REGION:?}.json"
```

只有导出成功且退出码为 0 时，才可按获批流程通过加密、可核验来源的通道传递这两份小型汇总。导出仅包含格式、站点、协议编号、站点配对摘要，以及各方向的总数、未完成数、缺口数和整体 SHA-256。哈希按序列号依次覆盖序列号、事件 ID、最终状态和 lane。旧版 v1 缺失的 lane 按空值处理，与升级后保留的历史记录一致。每行 ID、lane、消息、数据库、附件、域名与密钥都留在原站点。工具不发起网络传输，摘要本身不提供来源认证。

在隔离的核对环境中用以下第一条命令比较两个方向。若需验证停写期间的升级或恢复是否保留原始记录，再执行第二条命令，并在末尾提供之前已保存的两份汇总。

```bash
python3 -I deploy/aws/reconcile.py verify cn.json us.json
python3 -I deploy/aws/reconcile.py verify cn.json us.json before-cn.json before-us.json
```

只有 `botcamp_receipts_matched` 且退出码为 0 才表明两个方向均已排空并相互匹配。两站版本必须一致，前后检查点可分别为 v1 和 v2。`QUEUE_NOT_DRAINED` 包括已取消但尚未确认的事件，`RECEIPT_GAP` 表示序号存在缺口，`CN_TO_US_MISMATCH` 或 `US_TO_CN_MISMATCH` 表示发送记录和对端回执不同，`CHECKPOINT_MISMATCH` 表示与原先检查点不符。异常时保持隔离，核实恢复点和双方状态，不得跳号或清空队列。此检查不能替代业务数据与附件校验。
