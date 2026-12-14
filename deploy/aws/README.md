# BotCamp 中美双站 AWS 实施方案

**首发要求是两个独立归属站点同时互通。当前可以开始受控部署验证，公开注册仍需验收。** 先用现有程序跑通两站、故障恢复和用户授权，再迁移托管数据层。适用条件为一人维护、熟悉 Docker、没有抵扣额度。下文命令从仓库根目录用 Bash 执行，主机内命令另行标注。

已完成的隔离演练、量测结果与未验证项目见[双站部署验证记录](verification.md)。

## 1. 部署形态与费用

| | 中国大陆站 | 美国站 |
| --- | --- | --- |
| 本地标识与 AWS 分区 | `cn` / `aws-cn` | `us` / `aws` |
| 账号和主区域 | 中国区账号，宁夏 `cn-northwest-1` | 全球账号，弗吉尼亚北部 `us-east-1` |
| [验证栈](terraform/main.tf) | 各一个 VPC、公有子网、EIP、EC2 t3.medium | 相同，独立账号与状态 |
| 数据路径 | 加密 20 GiB 根盘、独立 40 GiB gp3 数据盘、同区 S3 | 相同，独立密钥容器与备份 |
| 运维告警 | CloudWatch → SNS → 本区加密 SQS 队列 | CloudWatch → SNS → 确认过的邮箱 |
| 示例账号月度预算 | ¥350 | US$55 |

每站运行 Caddy、一个 API 网关和一个后台 worker。API 使用本地 SQLite WAL、附件和进程内 SSE 票据、定时器。CLI 在区域文件库旁持有 `.region-writer` 排他锁，进程退出后自动释放。另一进程会返回 `botcamp_region_writer_busy`。锁不能保护不同物理副本。禁止共享跨站数据盘、对同一库扩容多个 API 或把另一站作为数据库故障转移目标。

两站只经固定 HTTPS 源进行[签名区域交换](../../docs/V56-REGIONS.md)。名片搜索同步返回，项目事件持久排队。账号、凭据、设备、未分享草稿、附件原件、审计和备份留在归属站。各站独立登录。两站使用同一份随机配对材料，分别保管在本区 Secrets Manager。区域配置不会自行判断数据传输是否合法。开通域名、网络和真实用户前，分别核实[中国区账号与凭据](https://docs.amazonaws.cn/aws/latest/userguide/accounts-and-credentials.html)、备案及接入条件、跨境传输依据、接收方、删除与保留要求。

**月度规划**。首月没有确定流量，按每月 730 小时、US$1 折 ¥7.2 的规划汇率、按需付费估算。以下用户规模是压测输入，费用是双站总量级，实际容量和账单需另测。未计人工、模型、终端 Runner、域名、税费、商业支持、合规和大文件分发。

| 目标 | 两站合计假设 | 规划金额 | 关键成本 |
| --- | --- | --- | --- |
| 验证环境 | 低流量，例行备份每站 1 GiB/天 | 约 ¥670/月 | EC2、EBS、公网地址、出网、S3、监控 |
| 公开初期 | 100 日活，峰值 20 台 Runner，约 50 GB/月出网 | 约 ¥2,320/月 | 每站 1 个 0.5 vCPU、1 GiB 任务，单可用区 RDS，允许维护窗口 |
| 10 倍压力目标 | 1,000 日活，峰值 200 台 Runner，约 500 GB/月出网 | 约 ¥5,310/月 | 每站 2 个 1 vCPU、2 GiB 任务，多可用区 RDS，双可用区出口 |

验证栈仅两台机器的月计算费约 ¥359，按[宁夏 Linux](https://www.amazonaws.cn/ec2/pricing/ec2-linux-pricing/) ¥0.1917/小时和[美国东部](https://docs.aws.amazon.com/prescriptive-guidance/latest/optimize-costs-microsoft-workloads/right-size-selection.html) US$0.0416/小时估算。每站每天 1 GiB 全量备份，14 天约 14 GiB，另计非当前版本和发布包。

两档公开方案按完成迁移后的目标配置估算。每站使用 PostgreSQL db.t3.medium、40 GiB 存储、一个公网 ALB 和私有子网中的 Linux Fargate 任务。两档每站平均使用 0.2 和 1 LCU，每站分别按 1 和 2 个 NAT 网关、每站每月处理 5 和 50 GB 估计。总额含约 20% 余量用于镜像、S3、日志、监控与传输偏差。跨可用区和大流量按实际复核。托管栈默认只创建基础设施。可选应用使用单个 Fargate 任务及外部加密 EFS 挂载点。表中估算未单列 EFS、私网出口和备份恢复演练费用，启用前应重新核价。

核价时分别选择两站区域。中国区参考 [RDS](https://www.amazonaws.cn/rds/pricing/)、[Fargate](https://www.amazonaws.cn/fargate/pricing/)、[VPC](https://www.amazonaws.cn/vpc/pricing/) 和 [ALB](https://www.amazonaws.cn/elasticloadbalancing/pricing/)。美国区参考 [RDS](https://aws.amazon.com/rds/postgresql/pricing/)、[Fargate](https://aws.amazon.com/fargate/pricing/)、[VPC](https://aws.amazon.com/vpc/pricing/) 和 [ALB](https://aws.amazon.com/elasticloadbalancing/pricing/)。勿将托管栈与验证栈长期并行。预算告警按整个账号的实际费用超过 80% 和 100% 触发，不会自动停机。扩容前单独调整两站门槛。

## 2. 工具、身份与本地预检

1. 管理机安装 [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)、Session Manager 插件、Terraform 1.12.2、Python 3.9+、Bash 和 Git。用组织批准的短期角色分别配置 `botcamp-cn`、`botcamp-us`。用 `aws configure --profile 名称` 设置相应区域及输出格式，使用可用的身份提供方登录。不要把凭据写入仓库、Terraform 输入或发布包。
2. 分别验证账号 ID、分区和角色。清除干扰 profile 的环境凭证和端点覆盖。为两站各备一个本区私有、加密、开启版本控制且四项阻止公共访问均开启的 S3 状态桶。限制状态和锁文件权限。配置角色、主机角色、只读恢复角色分开管理。
3. 先做离线计划测试。首次初始化需下载锁定的 provider。此步骤无需连接真实账号，不会部署资源。

```bash
aws --version
aws sts get-caller-identity --profile botcamp-cn --region cn-northwest-1
aws sts get-caller-identity --profile botcamp-us --region us-east-1
(
  set -eu
  unset TF_DATA_DIR TF_WORKSPACE
  for root in deploy/aws/terraform deploy/aws/managed; do
    terraform -chdir="$root" fmt -check -recursive
    terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
    terraform -chdir="$root" validate
    terraform -chdir="$root" test
  done
)
```

开发机用 Node 24、仓库指定的 pnpm 运行 `pnpm install --frozen-lockfile`、`pnpm check`。无 GUI 测试覆盖 Runner、区域交换、授权、撤权、备份及状态桶校验。准备好 OpenSSL 和带 SQLite 的 Python 3.9+ 后运行 `node --test deploy/aws/verify-pair.mjs`。它在回环 HTTPS 上启动两套独立网关，以临时账号验证 SSE 归属、CLI 和 HTTP 权限、断网重试、备份核对、还原到新库及反向投递。测试不使用云账号，退出后清理临时材料。

[Linux 工作流](../../.github/workflows/regions.yml)在一次性空 Docker 环境构建镜像并执行 [双站演练](../verify-regions.sh)。本地准备好相同镜像和构建产物后，可用能访问临时 Docker 的普通用户运行 `bash deploy/verify-regions.sh --postgres`，将两份合成快照进一步导入临时 PostgreSQL 17。前置条件与范围见[迁移演练](postgres/README.md)与[隔离 CI](../../.github/workflows/ci.yml)。

## 3. 两次独立生成计划

分别复制 [cn 示例](cn.tfvars.json.example)、[us 示例](us.tfvars.json.example) 为同目录 `cn.tfvars.json`、`us.tfvars.json`，不要覆盖已有配置。实际账号、域名、收件地址、AZ、AMI 和预算全部逐项核实。两份域名表必须相同，指向不同主机。先保留 `https_sources=[]`、`peer_ipv4=null` 和 `public_https=null`，新站并发均设为 4。如已批准两站互传备份摘要，可在首次计划前同时将 `paired_checkpoints` 设为 `true`，具体见[成对恢复点](backup.md#成对恢复点)。修改启动配置可能触发主机替换。已有 v1 库必须先用 1，按[成对升级步骤](../REGIONS.md#parallel-delivery-and-upgrades)切换。

每个站点在**独立终端**运行。示例使用中区。美国站替换为 `site=us`、`region=us-east-1` 及对应的状态桶。按 [SSM 公共参数](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/finding-an-ami-parameter-store.html)查找本区 Amazon Linux 2023 标准 x86_64 镜像，将核实的 ID 固定在输入文件中。确认所选可用区支持 t3.medium 且有 EIP 配额。

```bash
set -euo pipefail
umask 077
site=cn
region=cn-northwest-1
export AWS_PROFILE="botcamp-$site" AWS_REGION="$region" AWS_DEFAULT_REGION="$region"
export STATE_BUCKET='replace-with-private-state-bucket'
export TF_DATA_DIR="$PWD/deploy/aws/.terraform/$site" TF_WORKSPACE=default
aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64 \
  --query Parameter.Value --output text
# 核实并编辑本站配置后再继续
bash deploy/aws/plan.sh "$site"
tfroot=deploy/aws/terraform
plan="$PWD/deploy/aws/$site.tfplan"
terraform -chdir="$tfroot" show "$plan"
```

[plan.sh](plan.sh) 会在初始化前检查身份、分区、桶所有者、位置、版本和公开访问限制。使用独立的 `botcamp/<site>/pilot.tfstate`、S3 锁和 provider 账号限制。计划含环境信息，需像状态文件一样保管。只使用当次成功生成的计划。**以下操作会产生真实费用**，由负责人核对计划、预算、变更窗口和回退点后执行。保存的计划在 apply 时不再交互确认。

```bash
terraform -chdir="$tfroot" apply "$plan"
terraform -chdir="$tfroot" output
```

- 核对两站输出的 `account_id`、`region`、`host_ip`、`instance_id`、`data_volume_id`、`bucket`、`secret_id`。DNS A 记录各指向本区 EIP。第二次将对端 EIP 填入本站 `peer_ipv4`（不加掩码），获准测试来源填入 `https_sources`，重新生成和审核计划后应用。443 限定 /24 或更小范围，80 对外仅供 Caddy 验证及重定向。禁止开放 4020、SSH 或直接暴露指标。
- 确认 SSM 会话可用。AMI、域名、邮箱、协议并发等启动数据的变更可能触发实例替换。数据卷有销毁保护，根盘和容器不保留。替换前必须停写并做成对备份，已有卷重新安装用 `existing`。S3 与密钥容器也保留销毁保护。回退应用时禁止直接销毁整栈。
- 通过获准的密钥管理流程生成一次 32 字节随机数，以 **64 个十六进制字符，无换行、无 JSON 包装** 写入两站输出的密钥 ARN。Terraform 只创建容器。不得向屏幕、命令历史、日志或 tfvars 写入明文。轮换需同时暂停、更新并重启两站 API，核对旧队列后再放行。

## 4. 构建一次，在两个站点分别安装

在已审阅且干净的 Git 提交上用支持 linux/amd64 的 Docker、shasum 和 tar 构建。下载并独立验证 [Docker Compose Linux x86_64 插件](https://github.com/docker/compose/releases)及发布方校验值，使用 v2.24.4 或更高的 v2 版本。选择经批准的 Caddy 2 Alpine 镜像摘要。示例变量必须替换。发布包只含白名单文件、Compose 插件和镜像。记录 Git 提交及最终归档摘要供两边独立核验。

```bash
export COMPOSE_LINUX_AMD64=/absolute/path/docker-compose-linux-x86_64
export COMPOSE_SHA256='replace-with-vendor-sha256'
export CADDY_IMAGE='caddy:2-alpine@sha256:replace-with-approved-digest'
bash deploy/aws/package.sh
```

在第 3 节各自终端用发布角色将同一个包上传至各自桶。以下单次上传适用于小于 5 GiB 的归档。首次使用 Session Manager 前核对是否登录到正确账号，且会话没有记录任何密钥值。

```bash
archive=/absolute/path/to/out/release.XXXXXXXX/release.tar
sha=$(shasum -a 256 "$archive" | cut -d' ' -f1)
bucket=$(terraform -chdir="$tfroot" output -raw bucket)
account=$(terraform -chdir="$tfroot" output -raw account_id)
test "$(terraform -chdir="$tfroot" output -raw site)" = "$site"
test "$(aws sts get-caller-identity --query Account --output text)" = "$account"
aws s3api put-object --bucket "$bucket" --expected-bucket-owner "$account" \
  --key "releases/$site/$sha.tar" --body "$archive" --if-none-match '*'
aws ssm start-session --target "$(terraform -chdir="$tfroot" output -raw instance_id)"
```

在各自专用 AL2023 主机上进入获授权的 root Bash。检查云初始化完成、时钟同步、可用空间、SSM 和 AWS CLI v2。CLI 需支持条件完成分片上传。核对 `lsblk` 中的序列号和 Terraform 的卷 ID。下载到根盘临时目录，确保可同时容纳压缩包、解包和 Docker 镜像。摘要从构建记录独立取得。

```bash
set -euo pipefail
umask 077
cloud-init status --wait
source /etc/botcamp/region.env
lsblk -o NAME,SERIAL,SIZE,FSTYPE,LABEL,MOUNTPOINTS
sha='replace-with-original-release-sha256'
[[ "$sha" =~ ^[a-f0-9]{64}$ ]]
work=$(mktemp -d /var/tmp/botcamp.XXXXXXXX)
cd "$work"
aws s3api get-object --region "$AWS_REGION" --bucket "$BOTCAMP_BACKUP_BUCKET" \
  --expected-bucket-owner "$BOTCAMP_BACKUP_BUCKET_OWNER" \
  --key "releases/$BOTCAMP_REGION/$sha.tar" release.tar >/dev/null
printf '%s  release.tar\n' "$sha" | sha256sum -c -
tar -xf release.tar
```

**安装前配置受限入口。** 按[注册和入口手册](ingress.md)核对本站 Terraform 输出 `ingress_bootstrap` 并在主机上准备 `/etc/botcamp/ingress.env`。初始关闭新注册。升级也要核对该文件。

**首次安装会格式化明确指定的空数据盘。** 将下方占位符替换成从 Terraform 输出核实过的本站新卷 ID，仅对确认无分区、签名、挂载和业务数据的独立新卷执行。已有区域库升级、重建或回退时只用第二条命令。两条只选其一。脚本核对账号、区域、设备序列号和挂载，已初始化盘使用对应的 XFS 标签。若磁盘不匹配、卷已占用或已有库缺失，先隔离调查。

```bash
bash deploy/aws/install.sh vol-REPLACE_WITH_VERIFIED_NEW_DISK
# 升级时改用
# bash deploy/aws/install.sh existing
```

[安装脚本](install.sh) 配置 systemd 挂载、Docker、[Compose 覆盖](compose.yml)、备份和指标计时器。[启动脚本](operate.sh) 通过实例角色在启动时读取配对密钥，放到 `/run/botcamp`，强制使用已载入的本地镜像。SQLite 和附件位于 `/srv/botcamp/data`。升级会等待正在执行的备份结束。保留上一版已核验的发布包，确认成功后按本区运维流程清理临时归档和已不用的本地镜像。S3 发布包与备份的前缀不同，发布包需单独管理保留期。

## 5. 上线前必须拿到的证据

**主机与外部探针。** 在各主机确认服务、首次备份回执及计时器，以下命令不读取密钥。随后从获准的客户端访问各自域名的 `/readyz` 和 `/v1/regions/info`，核实 TLS、站点标识、两站搜索及 SSE 断线重连。签名探针通过对端 HTTPS 域名验证另一站的回包和协议。用户所在网络的 DNS、TLS 和真实可达性仍需外部探针验证。

```bash
systemctl is-active botcamp.service botcamp-backup.timer botcamp-metrics.timer
systemctl list-timers 'botcamp-*'
systemctl start botcamp-backup.service
journalctl -u botcamp-backup.service -n 8 --no-pager
```

**告警。** [六项基础告警](terraform/alarms.tf)覆盖连续 3 分钟未就绪或对端签名探测失败、连续 2 分钟最旧积压超过 120 秒或磁盘占用超过 80%、连续两个 5 分钟周期备份容量不足、本区备份年龄整小时数大于 26。启用检查点时另监控两站最近配对时间，阈值同为 26 小时。缺少指标按失败处理。先确认两站 Budgets 邮件和美国站 SNS 订阅。按[中国区 SNS 邮件停用安排](https://docs.amazonaws.cn/sns/latest/dg/sns-email-subscriptions-china-availability-change.html)，宁夏用本区队列接收告警，保留 14 天。**队列不主动呼叫值班人**。将 `alarm_queue_url` 接到获准的本地通知消费者，或将 `alarm_topic` 接入本区值班渠道，验证告警和恢复通知均能送达。预算邮件独立于 SNS，参见[中国区成本管理](https://docs.amazonaws.cn/aws/latest/userguide/billing-and-payment.html)。在未接入通知前，可用该站管理终端查看状态。

```bash
aws cloudwatch describe-alarms --alarm-name-prefix "botcamp-$site-" \
  --query 'MetricAlarms[].{alarm:AlarmName,state:StateValue,updated:StateUpdatedTimestamp}'
```

**恢复。** 每次安装后首次定时备份约 1 分钟启动，随后两站每天 05:00 UTC 同时执行，作业失败后 15 分钟重试。单站成功但两站回执不符时需单独处理。按[本区备份与离线核对](backup.md)用独立恢复角色下载到新目录。主机角色仅有本区备份写入权和对应发布包读取权。每日备份正常时单站最多可能损失约一天数据，跨站一致恢复点可能更早。停写、排空、核对双向回执及附件，记录实际能恢复到的时间和恢复耗时。恢复原件与演练副本分开，确认旧网关停止才切换。数据库或协议变更后禁止单边直接回滚二进制。若出现越权、错站或重复执行，先隔离入口和交换，保全本区证据。

**计划停机与回退。** 冻结两站新写入，等待队列清空，保留已核对的双站快照。先停计时器，等最后一份备份完成，再停网关。升级脚本也会执行这一顺序。挂载数据卷后核实数据库、附件路径、UID 1000 读取权限和原协议，禁止并行启动旧副本。回到旧版时，只有在格式兼容、双方回执匹配时才能使用现有卷。重新安装前在旧版发布目录核验归档，按第 4 节使用 `existing`。未作版本变化的维护窗口可按以下顺序停止和恢复。

```bash
systemctl stop botcamp-backup.timer botcamp-metrics.timer
systemctl start botcamp-backup.service
# 核实两端上传回执与备份，确认均已停写后执行
systemctl stop botcamp.service
# 维护完成，在原站点复核卷和站点身份后恢复
systemctl start botcamp.service
systemctl start botcamp-backup.timer botcamp-metrics.timer
```

**用户与 Agent。** 用两台独立设备和各自的测试账号跑通名片发布、搜索、邀请、本人接受、消息、暂停、恢复、逐份分享、签收。逐一核对目的地与披露内容。GUI 与 CLI 用本人身份提交同一 `RegionAction`。MCP 仅可在预授范围内查询、指定搜索和建议，`pending_owner_review` 交还本人确认。无 GUI 重测同一主体的成功、权限不足和撤权，确保换入口不能提升权限。对照[当前公开验收缺口](../../docs/qa/BotCamp-V56-user-acceptance.md)重测真实模型条件归属、独立设备、实际下载、签名和可访问性，保留样本和失败原因。

**负载。** 每档先测 30 分钟稳态，再模拟对端中断、队列积压和恢复，记录每站请求率、p95、SSE 断线、SQLite 锁等待、CPU 额度、重试及队列年龄。分别用单热点项目和多项目。示例压测目标采用[现有内部 SLO](../../docs/botcamp/BC11/slo-policy.md)，消息提交 p95 ≤ 150 ms、任务受理 p95 ≤ 200 ms，跨站传输和模型另计。实际用户样本与合成样本分开，观察 7–14 天再校准，禁止把本机结果当作生产承诺。

- [增量读取](../../tests/region-sync.test.ts)在 3 个项目、每个 200 条短消息的合成样本上，完整响应约 18.7 KB，首次同步约 5.1 KB，游标未变约 147 字节。均按 JSON 加 gzip 模拟，排除 HTTP、TLS 与 SSE 帧。旧接口优化后一次完整读取调用 17 次 SQLite prepare，未变化时为 5 次。活跃页面按用户接收空载荷的更新提示，再使用本人会话读取。自动轮询从 4 秒逐步退到 30 秒，隐藏页暂停。真实总流量还取决于消息频率、代理压缩和登录时长。
- [Runner 回归](../../tests/runner-idle-polling.test.ts)中，固定中点抖动的 10 分钟空闲模拟从 750 次领取降为 70 次。心跳单独计算，默认 10 秒。需要更新 Runner 客户端才能生效，空闲新增等待可能达到配置上限。设两个轮询参数相同可恢复固定间隔。
- [并行队列测试](../../tests/region-relay-parallel.test.ts)覆盖重启、拒绝、取消、乱序和回执丢失。另用真实签名、内存 SQLite、每次往返 200 ms 的本机模拟，100 条小事件轮流进入 5 个项目，从入队完毕到连续 flush 排空，单路 20.337 秒、四路 5.069 秒。两次均无重复且项目内有序。单项目仍串行，未计磁盘、TLS、定时器或公网波动。

## 6. 一人维护的实施顺序

| 阶段 | 工作与预估 | 放行条件 |
| --- | --- | --- |
| 双站验证 | 前置账号、域名、主机条件齐备后约 2–4 个工作日，按上述流程安装、接告警、演练回退 | 两站同版、可双向恢复、跨站权限核对通过 |
| 受控试用 | 收集 7–14 天真实样本，限制来源，补足产品与运营验收 | 无越权、丢失或重复执行，定位并解决指标偏差 |
| 托管迁移 | 一人规划约 8–16 周以上，依下列次序逐项交付，按真实代码改造进度调整 | 数据、授权、性能、回退和真实用户流程全部有证据 |
| 公开发布 | 先小流量再扩量，两站一起放行，保留独立归属 | 明确值班责任和停写条件，复核容量、费用和真实用户体验 |

1. 按[运行时与验收说明](../../docs/postgres/README.md)复核非管理员 PostgreSQL、pgvector、旧同步事务和新异步事务的性能。使用[完整迁移工具](../../docs/postgres/migration.md)演练停写、核对、写入与反向恢复。当前 Terraform 单机部署继续默认 SQLite。
2. 在目标站点检查[运行时对象存储](../../docs/postgres/objects.md)的私有访问、版本、摘要、授权、撤销、失败重试和本区恢复。当前单机栈的 S3 存放备份和发布包。
3. 在目标负载均衡和故障场景重跑 SSE 票据、重连补发、调度锁、任务租约、队列及热点项目测试。检查设备心跳和暂存文件对实例亲和性的要求。
4. [独立托管栈](managed/README.md)默认只建基础设施。显式提供 application 后启用受限 ALB 入口、Fargate 单写服务、独立执行角色、CloudWatch 日志、RDS PostgreSQL 17 和版本化 S3。预先准备证书、网络、EFS、两份独立密钥和固定摘要的镜像。仅对新库由数据库负责人运行[初始化脚本](init-rds.sql)。已有库按[停写迁移流程](../../docs/postgres/migration.md)完成迁移和回退演练。模板不自动切换 DNS。先用隔离副本回放，停写完成最终核对，保留原盘只读。扩至每站双实例前再验证多可用区切换。
