# BotCamp 托管双站

每个站点有自己的 Terraform 状态、数据库、证书、对象桶和 EFS。两站只通过 HTTPS 交换已授权的签名消息。与[单机验证栈](../terraform/)分别管理，禁止复用状态或把同一站的数据同时交给两个发布栈写入。

| 配置 | 效果 |
| --- | --- |
| 省略 `application` 或设为 `null` | 只准备 ALB、空目标组和集群、RDS、S3、站点角色与网络规则。无服务，HTTPS 默认返回 404 |
| 设置 `application` | 添加一个 Linux x86_64 Fargate 网关、执行角色、日志组、目标注册、私网出口与 EFS 挂载。仅限指定试点来源，注册默认关闭 |
| `multi_az = true` | 在区内给 RDS 添加同步备用。不会增加应用副本，也不会跨站接管数据 |
| `quiesced_replacement = true` | 仅限已启用应用且人工确认排空的维护窗口，临时缩短 ALB 目标组的等待。默认关闭 |

**即使只创建基础设施也会产生费用。** 预备与应用阶段均需独立核准预算、账号、网络、数据处理范围、切换窗口和恢复演练。此模块没有自动构建、推送、变更 DNS、执行数据库初始化或迁移数据。无需运行真实计划即可执行下文的模拟测试。

## 离线验收

在本目录使用 Terraform 1.12、锁定的 AWS provider 和 Node 24。从完整仓库操作，入口规则读取上级 [Caddyfile](../Caddyfile) 的客户端路径。首次初始化若没有离线 provider 镜像会下载依赖。以下命令禁用远端状态，测试文件使用模拟 provider，不操作 AWS 资源。

```bash
set -euo pipefail
terraform init -backend=false -input=false -lockfile=readonly
terraform fmt -check -recursive
terraform validate
terraform test
terraform test -json -verbose -filter=tests/application.tftest.hcl | node tests/runtime-contract.mjs
```

测试覆盖两分区的基础设施和完整任务配置、镜像摘要、注册上限、密钥范围、受控入口、私网出口、私有卷与对象权限。最后一条把两份模拟任务 JSON 交给[真实启动代码](../start-managed.mjs)与[对象客户端](../../../services/api/src/storage/s3-objects.ts)做配置核验，只在内存中补充临时值。签名刷新见 [ECS 对象测试](../../../tests/postgres-ecs-objects.test.ts)。从仓库根目录执行 `pnpm build`，再以普通用户执行 `BOTCAMP_VERIFY_MANAGED_DB=1 node --test deploy/aws/verify-managed.mjs`。该[脚本](../verify-managed.mjs)需要 Linux、OpenSSL、setsid、PostgreSQL 17 和 pgvector，新建只监听回环地址的 TLS 测试库，覆盖新库、区域 SQLite 备份迁入、重启后旧用户访问以及错误证书拒绝。本地测试无法证明现场可用性、配额、成本、证书、回程网络或容灾。

## 第一阶段 · 每站单独准备

| 归属 | AWS 分区 | 区域 | 本区私有状态桶中的键 |
| --- | --- | --- | --- |
| cn | aws-cn | cn-northwest-1 | botcamp/cn/managed.tfstate |
| us | aws | us-east-1 | botcamp/us/managed.tfstate |

每站使用对应账号和独立短时凭据。状态桶需加密、版本控制、阻止公开访问、启用锁，且独立于附件、日志和备份。分别设置 `TF_DATA_DIR`。示例为美区占位信息，需要用实际已获批准的值替换。中区另建一份，调整分区、域名、区域、账号、网络、证书、来源、桶和键。**不要在输入文件中写入凭据、密码或中继密钥。**

```hcl
# us.tfvars
site               = "us"
account_id         = "111111111111"
vpc_id             = "vpc-00000000000000000"
public_subnet_ids  = ["subnet-11111111111111111", "subnet-22222222222222222"]
private_subnet_ids = ["subnet-33333333333333333", "subnet-44444444444444444"]
certificate_arn    = "arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-1234567890ab"
https_sources      = ["192.0.2.50/32"]
multi_az           = false
```

```hcl
# us.tfbackend
bucket              = "replace-with-private-us-state-bucket"
key                 = "botcamp/us/managed.tfstate"
region              = "us-east-1"
allowed_account_ids = ["111111111111"]
encrypt             = true
use_lockfile        = true
```

- 站点使用已有 VPC，开启 DNS 解析和主机名支持。两个可用区各一个公有子网和一个私有子网，四份显式路由表关联。公有子网至少 /27，默认路由指向 Internet Gateway。私网禁用自动公有地址，禁止直连 Internet Gateway。两个私网路由表需关联可用的本区 S3 网关端点。保留 ECR 镜像层下载和本站对象访问所需的端点策略。
- 在本区 ACM 取得匹配该站域名的证书。ALB 只开放 HTTPS 443，`https_sources` 设置客户端来源，限定 IPv4 /24 至 /32。对端的出口地址只写入下一阶段的 `peer_nat_ipv4`。
- RDS 使用 PostgreSQL 17、40 GiB 加密 gp3、强制 TLS、14 天自动备份、保留自动备份、删除保护和最终快照。主密码由 RDS 在 Secrets Manager 中管理。S3 开启版本控制、加密、禁用 ACL、阻止公开和拒绝非 TLS 请求。数据库和桶都有 Terraform 销毁保护。

只有在取得云端操作授权并核实账号后，才在各自终端连接真实后端生成计划。下例止于计划检查，实施前仍需复核具体变更、费用和回退点。

```bash
export AWS_PROFILE=botcamp-us
export TF_DATA_DIR="$PWD/.terraform/us"
terraform init -input=false -reconfigure -lockfile=readonly -backend-config=us.tfbackend
terraform plan -input=false -var-file=us.tfvars
```

## 第二阶段 · 补齐外部依赖

1. **固定出口。** 每个私有路由表已有默认路由到可用的公有 NAT Gateway。每个 NAT 仅绑定一个稳定公网 IPv4，可共用也可各区一个。任务无公网 IP。任务安全组允许出站 TCP 443，因为 ECR、CloudWatch Logs、Secrets Manager 和对端 ALB 的地址会变化。这条出站规则覆盖所有 IPv4 目的地，有域名级限制的站点还应配置独立出口策略。模块不创建 NAT，也不更改共享路由。与对方核对预留 NAT 地址，部署后再与 `gateway.outbound_ipv4` 复核。不要将 ALB 解析出的动态 IP 当作出口地址。
2. **持久目录。** 预建本区独立的加密 EFS，两私有子网各一个挂载目标，绑定专用安全组。接入点目录为 `/botcamp/us` 或 `/botcamp/cn`，强制 UID:GID 为 1000:1000，目录由该用户所有，建议权限 0700。检查文件系统策略，只允许授权角色经对应接入点、加密传输访问，禁用匿名挂载。启用本区备份。模块为挂载安全组新增一条来自 API 安全组的 TCP 2049 规则，须避免与外部规则管理冲突。ECS 使用 TLS 和 IAM 挂载至 `/app/.botcamp-data`，保留私人 CLI 记忆、附件缓存及待清理清单。
3. **密钥。** 在本区 Secrets Manager 中分别准备 `botcamp/<site>/db-password` 和 `botcamp/<site>/relay`。使用默认 Secrets Manager 加密密钥，SecretString 为 32 字节随机材料转成的 64 位小写十六进制原文，无空白、无 JSON。两个数据库密码各自独立，只有配对密钥通过批准的渠道在两站保持相同。执行角色只可读取这两个完整 ARN。容器通过 ECS 注入，任务本身无读取主密码的授权。轮换后需安排服务替换，旧进程不会自动读取新版 SecretString。配对密钥必须双站同步轮换。
4. **数据库。** 获取 `foundation.database_host` 后，在仅限受信操作者的私网初始化会话中准备新库。可临时给专用管理客户端附加 `foundation.api_security_group` 以连接 TCP 5432，完成后移除。使用本区 RDS 根证书校验完整主机名，以数据库所有者连接空的 `botcamp`，执行 `psql -X -f ../init-rds.sql`。脚本安装 vector、创建普通 `botcamp_app` 及其同站独立 `botcamp` schema，要求输入两次相同的应用密码。不要把密码放入命令行或记录终端输入。已初始化库不可重复执行。**旧站迁入时改用 `psql -X -v prepare_import=1 -f ../init-rds.sql`**，此模式只给角色临时授予建 schema 的权限，目标 schema 由导入命令独占创建。迁移使用 `--schema botcamp`，导入后立即由管理员运行 `REVOKE CREATE ON DATABASE botcamp FROM botcamp_app` 并复查权限，验证成功前不开服务。失败时同样撤销临时授权。在副本完成[完整停写迁移](../../../docs/postgres/migration.md)和[对象迁移与校验](../../../docs/postgres/objects.md)，检查原始站点及对端绑定、私人文件归属和新路径。
5. **镜像。** 使用仓库 [Dockerfile](../../../Dockerfile) 在已核验的提交构建本区镜像。只注入已验证的公开 RDS CA 包及其 SHA-256，禁止写入业务密钥。镜像必须先通过本地验证，再经独立的发布审批放入同账号、本区私有 ECR，使用推送后的 manifest 摘要。证书轮换时重新构建并更新摘要。

```bash
# 从仓库根目录构建。两个变量分别指向本区公开 CA 文件与独立核对的小写摘要。
docker build --platform linux/amd64 --build-arg BOTCAMP_MANAGED=1 \
  --secret id=rds_ca,src="$RDS_CA_FILE" --build-arg RDS_CA_SHA256="$RDS_CA_SHA256" \
  -t botcamp-managed:local .
```

## 第三阶段 · 启用受控应用

在原站配置中追加以下结构，再按相同方式生成和复核计划。示例为合成身份。中国站使用 `arn:aws-cn:`、`cn-northwest-1` 和 `.amazonaws.com.cn`。镜像、密钥、EFS 和数据库均不得从另一分区复用。

```hcl
application = {
  domain                  = "us.botcamp.example"
  peer_domain             = "cn.botcamp.example"
  peer_nat_ipv4           = ["203.0.113.30"]
  image                   = "111111111111.dkr.ecr.us-east-1.amazonaws.com/botcamp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  db_password_secret_arn  = "arn:aws:secretsmanager:us-east-1:111111111111:secret:botcamp/us/db-password-AbC123"
  relay_secret_arn        = "arn:aws:secretsmanager:us-east-1:111111111111:secret:botcamp/us/relay-dEf456"
  data_access_point_id    = "fsap-11111111111111111"
  mount_target_ids        = ["fsmt-22222222222222222", "fsmt-33333333333333333"]
  mount_security_group_id = "sg-44444444444444444"
  admission               = "closed"
  relay_concurrency       = 1
}
```

- **任务与日志。** 一个 Linux Fargate 任务，0.5 vCPU、1 GiB，执行 `node deploy/aws/start-managed.mjs`。任务首次启动及滚动替换时等待稳定状态。ECS 部署失败触发熔断，已有成功部署时可自动回滚。始终保持期望任务数 1，更新策略先停后起，存在维护窗口。不要手动启动第二个持续写入的任务。Worker CLI 仅维护本进程临时条目，不承担持久队列调度。CloudWatch Logs 保留 14 天，禁用 ECS Exec。停用应用会保留日志组，再启用前需将原组导入对应 Terraform 资源。
- **入口与授权。** ECS 自动注册 4020 私网 IP 目标。ALB 与容器都检查 `/readyz`。探针直接访问私网目标，不对客户端提供。监听器先匹配域名和对端 NAT 来源的 `POST /v1/regions/exchange`，业务层还会验证签名、站点与授权。对端来源的其他请求被拒绝。试点客户只允许客户端白名单，其他请求默认 404。ALB 空闲超时 60 秒，验证 20 秒 SSE 心跳、断线重连和任务下线恢复。注册上限默认 `closed`，仅支持另行核准的 `invite`，业务层还可进一步关闭。操作员在独立受控终端设置 `BOTCAMP_ADMISSION_OPERATOR=1` 后才可管理准入。ECS 启动器只接受 `admission status`、`set` 和 `revoke` 子命令。使用已有 CLI 的 `admission issue` 时，在不采集输出的私有管理终端配置同站数据库与配对信息，禁止将邀请码写入 CloudWatch。并发 1 使用原协议，2–16 需要按[双边步骤](../../REGIONS.md#parallel-delivery-and-upgrades)同时启用。
- **任务身份。** 任务使用本区 S3 端点和 ECS 临时身份，仅可在本账号 `attachments/<site>/uploads/` 读写、添加删除标记，在 `attachments/<site>/models/` 只读。禁止列桶、删除对象版本或上传模型。版本清理、独立迁移、模型发布和恢复需单独身份和保留策略。S3、EFS 权限不代替用户、Agent 与项目授权。

## 维护窗口内替换单个任务

ECS 仍先停旧任务再启动新任务。**替换期间服务会中断**，请在批准的维护窗口内操作。顶层变量 `quiesced_replacement` 只调节现有 ALB 目标组的三项参数，不新增资源。它不会自动停写、阻止重连、检查队列或核验授权。

| 设置 | 默认 | 人工确认排空后 |
| --- | ---: | ---: |
| 注销目标时的排空等待上限 | 90 秒 | 5 秒 |
| `/readyz` 探测间隔 | 15 秒 | 6 秒 |
| 连续失败判为不健康的次数 | 3 | 8 |

探测超时保持 5 秒，失败次数随探测频率上调，避免过早判定故障。容器停止超时仍为 60 秒，ECS 健康检查宽限仍为 120 秒，熔断和回滚保持启用。排空等待是上限，无在途请求时可能提前结束。镜像拉取、卷挂载和应用启动都需要时间，表中参数不能推算实际中断时长。

1. 在核准维护、备份与回退方案后，暂停双方新写入并等待双向回执全部确认，再暂停交换和客户端重连。核对两站无积压、在途请求、上传、下载和 SSE 长连接。无法确认排空时保留默认设置，避免提前切断连接。关闭注册本身不能阻止已有账号继续写入。
2. 仅在本次获准替换的计划中临时指定顶层 `quiesced_replacement = true`，不写入长期站点配置。复核目标组原地更新、镜像摘要及单任务先停后起策略。禁止额外启动写入任务。记录旧目标停止接流量、新目标健康和客户端恢复的时间。
3. 替换成功或回滚后，保持流量暂停，去掉临时变量并确认目标组恢复默认值。检查仅一个预期版本的任务稳定运行且目标健康，再按下节核验权限、附件、重连和双向回执，分步恢复流量。恢复失败时继续停写和对账。

离线测试覆盖两站的临时参数、无应用时拒绝启用，以及同站普通和维护计划的资源清单与 ECS 配置一致性。实际切换耗时和恢复效果仍需在获准目标上验证。

## 切换前的验收与回退

1. 核对两站 `gateway` 和 `foundation` 输出、容器版本、目标健康、TLS、日志与告警送达。用获准的测试网络定向解析证书域名至各自 ALB，保留 Host 和证书校验。命令探针使用同任务配置并覆盖命令为 `node deploy/aws/start-managed.mjs region-probe`。核对成对测试账号、双向签名回执、权限拒绝、撤回、SSE 和中继故障恢复。避免在日志中输出会话、票据、个人资料和邀请明文。
2. 通过客户端、CLI 与 MCP 验证同一身份下的 BotRank、助手和圈子。实测 S3 上传及撤回清理、ECS 短期身份轮换、进程替换后的私人文件、任务、附件与数据库记录。演练 RDS 故障恢复、区域内时间点恢复、EFS 和 S3 历史版本成对恢复。确认成本、告警、延迟和持续容量后再申请 DNS 切流。此配置不自动开放公众注册。
3. 回退前暂停新写入和交换，核对消息与附件。镜像回退前验证当前库兼容上版程序。若新库已写入，须核验逆向迁移和完整对账后再切回旧栈，禁止直接覆盖旧卷。只停用应用可在审批后将 `application` 改回 `null`，保留基础设施和外部依赖。扩展到多副本前另验跨进程调度、通知和并发上限。
