# 双站入口、注册与回退

本手册供获准的主机运维人员使用。两站分别执行，使用各自账号、域名和批准单。默认不向公众开放。申请注册、对外开放网络和实际发布各自需要负责人批准。不要在单次操作中同时放宽三项。

## 首装及升级

1. 按[部署手册](README.md)维护两站的 DNS A 记录，各自指向本区 EIP。将对端的实际 EIP 填入本站 `peer_ipv4`，把受邀测试来源填入 `https_sources`（最大 /24）。保留 `public_https=null`。检查两站的计划，禁止出现未经批准的替换和销毁。
2. 完成已批准的第二次应用后，在本区管理机用 `terraform -chdir=deploy/aws/terraform output -raw ingress_bootstrap` 核对对端 EIP 和关闭状态。通过获准渠道把这两行原样保存到本区主机的 `/etc/botcamp/ingress.env`。该目录及文件仅 root 可写，权限分别为 0700 和 0600。升级时先核对已有文件及有效策略，保留限制。若现有对端 IP 在旧版 `https_sources`，改用独立字段，完成核对后再移除旧条目。
3. `install.sh` 在磁盘操作前校验文件，systemd 启动时加载。初始注册上限为 `closed`。此文件独立于 EC2 启动数据，停注册、改变来源和入口回退均不替换主机。更换对端 EIP 需同步审核安全组和主机配置。对端 HTTPS 域名、协议版本及数据库绑定仍按[双站升级流程](../REGIONS.md)管理。
4. 使用已核验的同一发布包。首次验证后再提高上限。只能在已批准的维护窗口修改 `ingress.env` 内的上限并执行 `systemctl restart botcamp.service`，重启将恢复试点入口。核对 `status` 和签名探针，再决定是否恢复此前获准的有效模式。

## 入口边界

| 入口 | 允许来源与用途 | 检查 |
| --- | --- | --- |
| TCP 80 | Caddy 自动证书挑战与重定向 | 核对 CAA、证书链、域名、有效期及续期告警。客户端直接使用指定的 HTTPS 地址 |
| TCP 443 | `https_sources` 与固定对端 EIP。交换仅接受该对端的签名 POST | 从受邀来源访问 `https://本站域名/readyz` 并检查 `ready=true`，核对 `/v1/regions/info`。对端执行 `region-probe` |
| TCP 8443 | `public_https.sources` 单独指定。启用时使用 `https://本站域名:8443`，仅提供客户端路由 | 先从获准测试来源核对 `/v1/regions/info`、首页、登录、SSE 重连、Runner 和跨站消息，再决定能否扩量 |
| 内部 | API 4020、指标、服务状态、管理、备份和遥测 | 主机检查 systemd、CloudWatch 和 API 容器内的就绪状态，禁止发布主机端口 |

[受限 Caddyfile](Caddyfile)与[公开覆盖](Caddyfile.public)共用用户路径白名单和本站证书。区域交换始终经 443，按 TCP 来源核实对端，再由 API 验证签名。不要在对端前添加改变来源的转发层。8443 不提供交换或就绪详情。两个入口共用同一区域用户库，浏览器 Cookie 也按同一主机发送。端口不同会改变 Web 存储与 PWA 的来源，需分别验证登录、实际客户端网络对 8443 的支持和原有本地数据，不承诺跨来源迁移。代理关闭访问日志和包含请求详情的错误日志，运维依赖脱敏指标与主动探测。

## 手机记忆同步

试点入口、公开覆盖和托管 ALB 共用两条精确路径。本人登录后通过 `POST /v1/platform/memory-sync` 管理来源、查看草稿并逐条决定是否保存。连接器使用 `POST /v1/memory-sync/inbox` 提交 JSON，授权仅限指定来源和范围的写入。连接器不能代替本人确认，登录 Cookie 也不能替代连接器授权。HTTP 202 仅表示请求已接收，重复提交不会增加相同的待审草稿。

本地构建后执行 `node --test deploy/aws/verify-ingress.mjs`。回环 HTTPS 测试会检查两个入口的授权、重投、撤权和切回。托管入口在 [Terraform 模拟测试](managed/tests/application.tftest.hcl)中核对路径。排查同步失败时检查入口是否使用最新白名单，日志中不得记录授权值、草稿正文或本人原话。

## 即时暂停和恢复注册

在本区主机上使用不记录命令输出的授权 root 终端。以下命令不调用云 API。模式受启动上限约束，`closed` 只允许已有账号登录，`invite` 允许使用本站有效邀请码，`open` 仅供明确放行后的注册。提高上限不会自动解除暂停。降低上限会收紧已有策略。入口地址不决定权限。

```bash
cd /opt/botcamp
bash deploy/aws/operate.sh admission status
bash deploy/aws/operate.sh admission set closed
bash deploy/aws/operate.sh admission status
```

恢复受邀模式前先核对授权、上限、受邀范围和原有码的有效期。暂停不会撤销存量邀请码。按需使用签发回执中的 ID 撤回。仅在获准发放时执行以下相关操作。

```bash
bash deploy/aws/operate.sh admission set invite
umask 077
receipt=$(mktemp /run/botcamp/invitation.XXXXXXXX)
bash deploy/aws/operate.sh admission issue 3600 1 > "$receipt"
# 如需撤回，参数为 ID，禁止把明文邀请码放入命令
# bash deploy/aws/operate.sh admission revoke INVITATION_ID
```

签发参数依次为秒数、次数。回执含明文码，仅在获准的本区安全通道内交付，之后删除临时回执。禁止开启命令跟踪、发送到日志、上传票据系统或在聊天中粘贴。禁止给普通用户或受托 Agent 提供 Docker、数据库或主机权限。

## 公开入口和回切

1. H13 明确批准指定候选、站点、预算、来源、时段和回退人后，先在两站独立复核 `public_https`。示例为文档保留地址 `{"approval_ref":"获准记录引用","sources":["198.51.100.10/32"]}`。仅对确实获准的来源放行，保持 443 限制。该字段只关联审批凭证，实际授权由负责人审核。按原计划流程分别生成、审核和应用。核对不会替换实例或卷。
2. 在两台主机上按同批计划核对已加载的镜像和域名，再手工切换。域名和标签必须从独立批准记录取得。仅 Caddy 会重建，存量 SSE 会断开再重连，API、卷和配对信息保持原样。切换后确认实际可达性，不能只看容器状态。

```bash
cd /opt/botcamp
bash deploy/aws/operate.sh ingress public APPROVED_DOMAIN botcamp:APPROVED_FULL_COMMIT
```

3. 先保留原注册限制，在批准的来源范围内验证两站。确有公开注册批准且启动上限为 `open` 时，才能单独执行 `bash deploy/aws/operate.sh admission set open`。记录生效时刻、注册分母、异常和支出。重新启动 botcamp 服务后按受限模式复核，再决定是否恢复已批准的公开入口。
4. 需回切时在两站立即暂停新注册，关闭 8443 并重建仅限试点的 Caddy。即使注册控制失败，也要独立收紧入口和安全组。将 `public_https` 还原为 `null`，审核并按批准的回退计划应用。核实 8443 已不可达、原试点用户仍能登录和同步、队列无异常、双向签名探测正常。发生错区、越权或数据风险时另按应急流程停写、隔离与保全证据。不要清库、删除卷或重置配对。

```bash
bash deploy/aws/operate.sh admission set closed
bash deploy/aws/operate.sh ingress pilot
```

## 本地复测

从源码根目录使用 Node 24 构建，准备 OpenSSL、Docker Compose v2.24.4+ 和支持的 Caddy 2。运行 `CADDY_BIN=/absolute/path/to/caddy node --test deploy/aws/verify-ingress.mjs`。该脚本校验 Compose 合并结果，并在回环地址使用临时 TLS、合成账号和两台区域 API 进程实测路由与回切。云端安全组、真实域名、发行包安装与公网容量需在获准环境另验。
