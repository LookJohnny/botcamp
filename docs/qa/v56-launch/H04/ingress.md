# H04 · 入口切换隔离验收

2026-12-13，拟定版本 `1.8.0-preview.2`，交接基线 `05082d8f01d50e7f9c3482b0146f2babd3420d8d` 加工作区改动。候选身份及复测以 [H07](../H07/candidate.json) 为准。

## 改动和取证

- [区域 Compose](../../../../deploy/docker-compose.region.yml)、[AWS 覆盖](../../../../deploy/aws/compose.yml)、[公开覆盖](../../../../deploy/aws/public.yml)、[试点路由](../../../../deploy/aws/Caddyfile)和[公开路由](../../../../deploy/aws/Caddyfile.public)设置注册上限、受限和公开监听、用户路由及来源受限的区域交换。
- [Terraform 启动参数](../../../../deploy/aws/terraform/main.tf)、[变量](../../../../deploy/aws/terraform/variables.tf)、两站示例及[模拟计划](../../../../deploy/aws/terraform/tests/sites.tftest.hcl)增加独立对端 EIP 与可撤回的公开来源，输出初始关闭的准入配置。EC2 启动数据保持原样。
- [归档](../../../../deploy/aws/package.sh)、[安装](../../../../deploy/aws/install.sh)、[运维](../../../../deploy/aws/operate.sh)、[部署手册](../../../../deploy/aws/README.md)及[操作说明](../../../../deploy/aws/ingress.md)覆盖准入、切换、关闭和恢复。普通用户或受托 Agent 没有主机控制命令入口。
- [复测脚本](../../../../deploy/aws/verify-ingress.mjs)使用[双站夹具](../../../../deploy/aws/isolated-pair.mjs)。Linux amd64，Node 24.22.3，Docker Compose 2.40.3，Caddy 2.11.9。测试二进制取自 `caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0`。未调用 AWS，未签发公网证书，未向用户发送邀请。

## 本机结果

从仓库根目录构建后执行 `CADDY_BIN=/absolute/path/to/caddy node --test deploy/aws/verify-ingress.mjs`，2 项通过，0 失败，0 跳过。站点和账号均为隔离合成样本。第二项使用真实 Web 首页、区域 API 进程、Caddy、SQLite、临时 TLS 证书和回环随机端口，替换域名、证书、上游和监听地址，保留生产路由。回切仅重启 Caddy。临时材料及数据库随测试清理。

| 编号 | 主体及输入 | 预期与实际 | 副作用与状态 |
| --- | --- | --- | --- |
| H04-I1 | 运维，无云凭据，解析默认和公开 Compose | 默认只发布 80、443，公开额外发布 8443。两种配置均默认关闭注册，不把操作者标志注入服务，API 与 Worker 配置相同 | 无容器启动，PASS |
| H04-I2a | 合成美国站经受限入口探测中国站，随后开启独立客户端入口 | 起初客户端端口不可达，开启后两端首页 200，查询到 cn。美国站前后签名探测正常。公开入口交换、内部指标、管理和就绪详情均返回 404 | 只改变回环 TLS 监听，PASS |
| H04-I2b | 合成中国站本人在独立入口注册并用同源 Cookie 发布名片，主机测试主体执行关闭 | 注册 201，Cookie 含 Secure 与 HttpOnly。名片生成 cn 标识，关闭后新账号注册 403，原账号登录 200 | 新账号、名片和策略变更留在本机测试库，PASS |
| H04-I2c | 关闭独立入口，原用户与美国站复测，主机测试主体按受邀模式恢复 | 独立端口不可达，受限入口仍拒绝新注册。原会话读取同一身份、区域同步及账号导出均 200，反向签名探测正常。受邀模式下单次合成码注册 201 | 未清库，未重置配对。邀请码只在测试进程内使用，PASS |

`bash -n` 检查 AWS Shell 脚本、`pnpm exec eslint deploy/aws/verify-ingress.mjs` 和 Terraform 格式检查通过。首次单独校验遇到 Linux 缓存与平台锁文件不匹配，未关闭校验。集成侧补充 Linux 包校验记录后，`terraform -chdir=deploy/aws/terraform validate` 及同目录 `terraform test` 通过，8 项模拟计划全部通过。`separate_public` 验证 443 仍受限、公开 8443 不自动开启注册，`unapproved_public`、`invalid_peer` 验证缺少批准引用及错误对端地址时拒绝计划。未改变真实资源。

## 尚缺

H09 需获准后实测两站 EIP、DNS、证书续期、来源与安全组、SSM 管理、完整镜像及挂载。H11/H13 需在实际网络核对 8443 连通性、PWA 切换来源、真实登录和受控回退。两站均未公开，未验证正式切流或外部流量。准入业务断言见[注册验收](admission.md)。
