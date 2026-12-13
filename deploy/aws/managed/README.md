# BotCamp 托管基础设施预备栈

这套 Terraform 根配置只供未来的托管阶段使用。当前能运行 BotCamp 的方案见[单机验证栈](../terraform/)。两套配置互不引用，不能共用状态或互相替换。

**这里没有应用部署入口。** 只定义空的 ECS 集群和目标组，没有镜像变量、任务定义、ECS 服务、目标注册或 DNS 切换。ALB 尚无健康后端，不能提供聊天服务。现有应用依赖 SQLite WAL、本地附件目录和进程内状态。直接在无持久卷的任务里运行会有丢失数据的风险。创建空基础设施也会产生 ALB、RDS、存储和托管密钥等费用。只做评估时请停在本地测试或计划。

## 每个归属站点一份独立状态

| 站点 | AWS 分区 | 区域 | 单独的 S3 后端键 |
| --- | --- | --- | --- |
| cn | aws-cn | cn-northwest-1 | botcamp/cn/managed.tfstate |
| us | aws | us-east-1 | botcamp/us/managed.tfstate |

每站使用本区账号、独立凭证、本区私有且启用版本控制的状态桶和独立 `TF_DATA_DIR`。不要把附件、备份和 Terraform 状态放入同一个桶。两区没有互相读取状态、复制数据库、共享文件或自动故障切换的配置。

- **网络。** 每站需要现有 VPC、两个公有与两个私有子网。每个可用区各有一公一私，四个子网均需显式关联路由表。公有子网要求默认路由指向互联网网关，地址块至少 /27。私有子网关闭公有地址自动分配，不能有直接通往互联网网关的路由。两个私有路由表需关联同一可用的本区 S3 网关端点，核对端点策略可访问附件桶。模块读取这些网络配置，不改共享路由。
- **入口。** 在本区 ACM 签发覆盖该站域名的证书。ALB 仅向指定 IPv4 网段（/24 或更窄）开放 TCP 443，拒绝 `/metrics*`。目标是私网 IP 的 HTTP 4020，探针为 `/readyz`。ALB 空闲超时 60 秒，配合[当前 20 秒 SSE 心跳](../../../services/api/src/platform-events.ts)及 [Node 65 秒保活](../../../services/api/src/index.ts)。上线前验证持续推流、断线恢复及任务下线时重连，勿记录带票据的请求 URL。[AWS 空闲超时文档](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html)
- **数据。** RDS PostgreSQL 17 仅允许 API 安全组连接 TCP 5432，要求 TLS，默认单可用区，`multi_az = true` 启用同区备用。40 GiB 加密 gp3、14 天自动备份、删除保护、保留自动备份及最终快照。主密码由 [RDS 在 Secrets Manager 中管理](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html)。应用角色无权读取主密码。S3 附件桶启用版本控制、加密、禁用 ACL、阻止公共访问并拒绝非 TLS 请求。数据库和桶均设置 Terraform 销毁保护。
- **未来任务。** [Fargate](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate-Regions.html) 是空集群的默认容量提供方。预留的[任务角色](https://docs.amazonaws.cn/en_us/AmazonECS/latest/developerguide/task-iam-roles.html)只能经本区端点对本账号 `attachments/<site>/` 前缀执行 GetObject、PutObject、AbortMultipartUpload。没有列桶、删除、跨区或数据库管理权限。应用仍须通过业务层校验访问者、项目与撤权状态，S3 前缀只能划分站点。

## 本地验收

从本目录运行。使用 Terraform 1.12 及锁文件指定的 AWS provider。首次初始化需要获取该 provider，mock 计划使用合成数据，不访问实际 AWS 资源。

```sh
terraform init -backend=false -input=false -lockfile=readonly
terraform fmt -check -recursive
terraform validate
terraform test
```

测试覆盖美区备用、中国区单可用区、证书与来源网段约束、跨可用区要求、私网路由和 S3 端点。通过测试不能证明账号具备服务配额、证书可用、网络连通或数据库可以恢复。

## 真实计划准备

以下为美区占位示例。填入本区实际值后分别保存为 `us.tfvars` 和 `us.tfbackend`。中国区新建独立的 `cn.tfvars` 和 `cn.tfbackend`，同步替换分区、区域、账号、网络、证书、来源、状态桶和键。不要将凭证写进文件。先核对实际账号及状态桶位置，再运行只生成计划的命令。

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

```sh
export AWS_PROFILE=botcamp-us
export TF_DATA_DIR="$PWD/.terraform/us"
terraform init -input=false -reconfigure -lockfile=readonly -backend-config=us.tfbackend
terraform plan -input=false -var-file=us.tfvars
```

## 真正接入前的验收

1. 在共享服务中完成 PostgreSQL 持久层及 S3 附件适配，保留项目授权、幂等、事务和区域锁。为应用创建非管理员数据库身份，核对每个附件的摘要和版本，验证同区恢复。相邻目录的[区域 SQL 演练](../postgres/region.sql)只覆盖部分表。
2. 让多实例共享或协调 SSE 事件、Runner 心跳、租约、任务排程及区域队列。用两实例验证同项目顺序、停止后禁止新派单、回执丢失重放和重启恢复。GUI、CLI 与 MCP 继续经过同一授权服务，在无 GUI 环境验证授权、拒绝、撤权及本人审批。
3. 单独审查并补足任务执行角色、镜像来源、日志、密钥、跨站固定出口及必要的网络访问。现有 API 安全组只允许访问数据库和本区 S3。为新镜像定义任务和服务时使用私有子网、关闭公有 IP，并在发布前验证就绪检查、持续 SSE、回滚及同区数据恢复。通过后再考虑 DNS 切换。
