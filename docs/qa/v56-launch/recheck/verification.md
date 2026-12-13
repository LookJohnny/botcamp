# H00–H11　重新冻结与核验

2026-12-13 UTC · [bb062bb 候选](candidate.json) · 原始记录在本机 `out/qa/v56-followup.ZMjaLb88/r3`，不入库。可移植的摘要见本目录 JSON。未解析线上身份，未写入外部站点。仅在本地 work 提交。以下按源码和诊断包分别归档。

## 源码与工程

- 复核[初始交接](../H00/baseline.md)。自 4430767 继续，64ebdfd 修注册、监控和中继并加入隔离测试，ad5dfe7 补 Linux 测试，a4c91c9 修跨站起草，bb062bb 分离内联附件与模型输出格式，修复显式修订时缺少上稿正文，补心跳与中继边界测试。[首次及修正后结果](cases.md) 分开记录。冻结时 git status 为空。证据提交不改变制品。复现必须使用候选完整提交，不能从后续记录提交重建并套用此摘要。
- 临时版本 1.8.0-preview.2。重新查询远端同名 v 标签返回空。H01 [构建策略](../H01/release-policy.md)无变动，工程测试重新覆盖。清单与锁文件 SHA-256 和上轮一致。实际线上配置仍为空。无推送、标签、Release、工作流触发或授权变更。
- Linux amd64，4 核配额，32 GiB。Node 24.22.3、pnpm 10.34.9。隔离 HOME，不读个人 CLI，会话和数据库只在各测试私有目录。check.log 确认冻结安装、依赖清单逐字比对、净室 238 个生产依赖 0 违规、类型、lint、构建和 Vitest。109 个文件，822 通过，0 失败，3 项 macOS 跳过，96.44 秒。上轮 805 通过，本轮多 17 条。Web 仍有体积较大分块提示。缺专用 agy 身份，CI 不能记为全渠道通过。
- Bash 脚本语法通过。两个 Terraform 根目录在已有锁定提供方、无远端后端的目录运行 fmt、validate 和 mock test，分别 8 与 6 通过。平台工具 14 项、监控 6 项、回环 HTTPS 双站与准入 3 项、负载脚本 4 项和含附件成对恢复 1 项均通过。PG17.12 实例定向 5 项、区域导入 3 项通过。定向重跑不再加进 Vitest 总数。汇总器的固定无模型和无 PG 提示指默认工作流，模型及两份 PG 导入另核了原始记录。

### 复现入口

使用 Node 24、PG17 的 bin 路径、隔离 HOME、Caddy、Chromium 和 Playwright。该容器以 tini 回收测试子进程。按顺序执行，不并行压测与构建。

```bash
set -euo pipefail
export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2
pnpm install --frozen-lockfile
pnpm generate:manifest
git diff --exit-code -- third-party/dependency-manifest.json
tini -s -- pnpm check
for f in deploy/aws/*.sh deploy/backup-region.sh deploy/verify-regions.sh scripts/*.sh; do bash -n "$f"; done
python3 -B docs/qa/platform/test_harness.py
python3 -B docs/qa/v56-launch/H10/monitor.py
node --test --test-reporter=tap deploy/aws/verify-pair.mjs deploy/aws/verify-ingress.mjs
node --test --test-reporter=tap docs/qa/v56-launch/H10/{load.test,paired-restore}.mjs
pnpm exec vitest run --testTimeout=60000 --reporter=verbose --silent=false tests/step7-live-postgres-rls.test.ts tests/v09-step5-scoped-grants-and-dual-storage.test.ts
node --test --test-reporter=tap deploy/aws/postgres/rehearse.test.mjs
BOTCAMP_V55_SCALE=1 pnpm exec vitest run tests/v55-discovery-scale.test.ts --reporter=verbose --silent=false
python3 -B docs/qa/v56-admission.py
for script in v56-web v56-experience v54-user-journeys v55-user-journeys; do node "docs/qa/$script.mjs"; done
```

J2 使用 [A9](../H11/journeys.md) 的临时测试副本，将 git archive 来源改为候选提交。模型输入、失败样本、耗时与复现见 [Q1](model-cases.md) 和 [M2](sales.md)。

## 双站镜像与签名交换

使用 [H07 构建步骤](../H07/verification.md) 的受信任 CA 临时挂载方式，在干净提交分别运行 `bash deploy/aws/package.sh` 及 `docker build --pull --no-cache --build-arg BOTCAMP_RELEASE_VERSION --secret id=proxy_ca,src="$CODEX_PROXY_CERT" -t botcamp-regions:bb062bb-ci .`。打包固定 Caddy 及 Compose 摘要见清单。npm 下载曾有连接重置，由包管理器重试。未变更来源或校验。部署包的 13 份受控文件与 git show 一致，插件与预期摘要一致。校验 images.tar、每个镜像层的内容摘要、配置摘要与本机 Docker image ID，均为 linux/amd64。两次独立构建的 ID 分开保留。

在空的测试 Docker 环境分别将上述应用镜像临时标为 botcamp-regions:ci，执行 `bash deploy/verify-regions.sh --postgres`，结束恢复原标签。用合成配置分别启动两站，经历发布名片、加入、对端离线、重启、同号重发与反向发送。两轮均通过各站有序消息核验、v2 双向回执各 3、每站 11 张区域表的 PG17 导入。打包镜像探测 CN 65 / US 35 ms，无缓存镜像 CN 34 / US 76 ms。快照本身没有附件，O1 另验附件。日志为 botcamp-regions.log、ci-pair/botcamp-regions.log。无站点安装或公网流量。

## H08 诊断包与隔离恢复

按 [H08 命令](../H08/artifacts.md) 改用本轮完整提交、Linux 诊断目录及其新清单摘要。本次由完成全量检查的输出构建便携包，加入源码安装器，先核两项 SHA-256 再测试。payload.log 确认 354 个编译文件、394 个应用与发布条目及 28,909 个非目录条目，AppleDouble 0，四种 Compose 配置通过。

| 用例 | 步骤及输入 | 结果 |
| --- | --- | --- |
| L1 | 隔离用户，含中文空格的路径首装，健康页、未登录限制、退出及安装器 dry-run | 通过，16.78 秒。未实际安装云服务 |
| L2–L4 | 从 1.7.0、1.7.3 原包分别升级、重装、恢复、重启，核对相对及外部备注、附件、历史消息和账号隔离 | 通过，59.61、65.09 秒。错误清单在切换前拒绝。正确包恢复后新消息可读，其他账号 403。两份 736 字节附件 SHA-256 分别为 `a970a0189b9f38d8a90835e5528ab874855e0527459781515d494fe4c1e048fe` 和 `1977d8bbe29227fdb06dcd3be46cf4cfe8318a70d57d3559fbde719ef7c883a0`。见 upgrades.log |
| D1 | 由本次归档启动 private 栈，内部网络，重新创建 API 和 Worker，隔离原卷与恢复副本 | 5 次通过，原卷 2 条，恢复后写入及重启均 3 条，原卷仍 2 条。65,536 字节附件 SHA-256 `ec884ed0adc0139379edc8da354c20dffacfe4b8b9824bb3315d80529c84c799`，备份库 SHA-256 `995c1746d22def2f6ce41b42178b16c9b2f3ff22317f69b57478e0506148a43c`。见 private.log |
| O1 | [独立双站附件](../H10/paired-restore.mjs) 省略附件、再完整导入，两区各自核对、旧请求重放、恢复后反向发送 | 通过。缺附件被拒，内容和摘要一致，重放没有重复业务写入。见 load-restore.log |
| O2 | [监控](../H10/monitor.md) 仅使用本地替身和模拟上报参数 | 6/6 通过。无真实值班签收，见 monitor.log |

三项 Mac 跳过保留。按 [Linux 补测](../H08/linux-portions.md) 将测试副本的 H07 清单换成本次候选并禁止拉取镜像。linux.log 中 Bash 3.2.57 测参数和备份，Swift 6.1.2 Linux Foundation 测下载、配置、临时目录和进程锁，另测只读资源及 DS_Store，L1–L8 全部通过。无 Apple 系统框架、原生 Mac 或 WSL2，不能代替实体平台的签名、公证、装订及首次下载验证。
