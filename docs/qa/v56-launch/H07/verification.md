# H07 · 构建过程与候选范围

2026-12-13，东京。版本和校验值见 [candidate.json](candidate.json)。用 `git ls-remote origin refs/tags/v1.8.0-preview.2` 核对无同名远端标签。未向远端提交，未建标签、发布草稿或邀请任何用户。仅验证本地合成环境，H06 仍阻断云部署。H08 最终清单未形成。

## 失败与重新冻结

1. 初次集成 d8e0e58，108 文件中 107 个通过，803 项通过、1 失败、3 项 macOS 跳过。原 V55 注册测试将所有未指定请求都设为 503，覆盖了必须先读取的区域信息。复现为未调用 getMe。单独模拟非区域站点正常返回 region=null，工作区读取仍为 503。另加地区接口 503 时阻止注册且仍可登录的测试。保留原断言。客户端与准入测试共 62/62 通过。
2. 6268369 完整工程检查 805 通过，3 项 macOS 跳过。此后在本地受限检出上验证镜像，发现运行用户访问 services/api/dist/cli.js 时 EACCES，原检出目录 0700、文件 0600。双站 AWS 覆盖配置校验也因缺对端 IP 报错。应用镜像现在只对程序树补读和目录遍历权限，运行用户不变，镜像构建时用 node 用户实际执行两条 CLI。演练的临时 AWS 配置仅用文档网段地址，不改变真实部署要求。
3. 完成上述修正后重新冻结到 15f159c，所有旧归档和摘要仅作诊断。未推送的提交链接目前只可通过本地 Git 复核。后续证据提交不改变构建输入，重建必须从 candidate.json 指定的源码提交开始。

## 复现

使用新的隔离 HOME，Node 24 与 Corepack 固定 pnpm。PG17 的 bin 加入 PATH。当前容器的 PID 1 不回收孤儿进程，使用 tini 子收割器，见 [基线](../H00/baseline.md)。在相同候选的干净根目录执行以下检查。

```bash
set -euo pipefail
export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2
pnpm install --frozen-lockfile
pnpm generate:manifest
git diff --exit-code -- third-party/dependency-manifest.json
for f in deploy/aws/*.sh deploy/backup-region.sh deploy/verify-regions.sh scripts/*.sh; do bash -n "$f"; done
python3 -B docs/qa/platform/test_harness.py
tini -s -- pnpm check
node --test deploy/aws/verify-pair.mjs deploy/aws/verify-ingress.mjs
node --test deploy/aws/postgres/rehearse.test.mjs
python3 -B docs/qa/v56-admission.py
node docs/qa/v56-web.mjs
```

- 两个 Terraform 根目录分别执行 fmt -check -recursive、init -backend=false -input=false -lockfile=readonly、validate 和 test。原锁含归档校验，但解压后缺 Linux 的 h1。先在隔离目录通过 terraform providers lock -platform=linux_amd64 核验 HashiCorp 签名，唯一新增为对应平台 h1，保留全部原值和版本。验证栈 8/8、托管 6/6，含 CN/US 各自配对开关。Compose 四组配置解析一致，注册关闭、v2 并发 4、API 不映射端口。
- Docker 构建时保留平台代理。代理 CA 仅在 BuildKit 安装步骤通过 secret 挂载。执行 docker build --pull --no-cache --build-arg BOTCAMP_RELEASE_VERSION --secret id=proxy_ca,src="$CODEX_PROXY_CERT" -t botcamp-regions:ci . 的命令要在具有该变量的环境运行。其他受信任网络可省略 secret。打包脚本支持用 BOTCAMP_BUILD_CA_FILE 指定同一 CA。
- 部署包按 [实施手册](../../../../deploy/aws/README.md) 第四节用干净提交构建。Compose v2.40.3 插件同发布方校验值，Caddy 固定拉取摘要。逐项核对 release.tar 内部署文件与 git show、内嵌插件、两份镜像配置摘要及本机 Docker ID。此包仅用于内部评审，不代表已获生产审批或站点安装成功。
- Web 编译仍有大于 900 kB 的 chunk 提醒。pnpm 依项目默认政策跳过 protobufjs 安装钩子，未放宽脚本权限。无登录的 agy 提前结束，不能计为真实连接器通过。3 项 macOS 条件跳过为 tests/v54-macos-single-instance.test.ts 中的 Bash 参数、设置文件保护和双实例锁。三项均须在 Mac 上补测。

## 冻结后结果

与交接提交相差 86 个文件，没有新增项目依赖。冻结提交的安装、清单比对、Bash 语法、净室、类型、lint 和构建全部通过。清单含 392 项，净室核验 238 个生产依赖，0 违规。相比 H00 的 106 文件、764 项通过，当前 108 文件、805 项通过、0 失败、3 条平台跳过，Vitest 76.18 秒。Python 工具夹具 14/14。本次没有触发远端工作流或修改已有审批设置。

- 真实本地 PG17 的两个文件定向复核 5/5，含非超级用户行级权限撤销。区域演练 3/3。回环 HTTPS 双站、入口切换与回退 3/3。定向重跑不再计入 Vitest 通过数。
- 在空的一次性 Linux Docker 环境拉取 Caddy 后执行 `bash deploy/verify-regions.sh --postgres`。首次使用无缓存 CI 镜像，第二次独立使用 release.tar 所对应的本机应用镜像和相同 Caddy ID，将 CI 标签临时指向该镜像，执行后恢复标签。两次均核对镜像 ID。两个不同构建的 ID 分列于 [candidate.json](candidate.json)，不能互换制品摘要。
- 两次各自通过 CN 与 US 发布名片、加入、停 US、发送、停 CN、两站重启、同编号重发、反向回信及四条有序消息检查。配对 v2，CN→US 3，US→CN 3。签名探测往返耗时依次为 CN 44 / US 30 ms 和 CN 35 / US 30 ms。每次两份离线快照各有 11 张区域表在临时 PG17 导入核对成功，原始快照均无附件，另见[含附件恢复](../H10/operations.md)。已清理演练容器、卷和网络。
- `summary.py ci` 与 `summary.py regions` 均通过。后者按无 PG 的默认工作流固定提示跳过。此处另加 --postgres，已直接核对每站 regional_tables_only 导入结果，未将汇总文字当作 PG 证据。签名、真实连接器、两站批准及目标主机安装仍受阻。
- 原始运行目录为 `out/qa/v56.mVVMIsfc`。两个 Docker 日志为 botcamp-regions.log 和 package-test/botcamp-regions.log。目录不纳入源码。仅 H07 指定提交可用于重现构建输入，后续验证脚本和脱敏报告独立保存。现有发布输入清单不含这些证据目录。
