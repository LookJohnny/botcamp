# H08 · 安装、升级与恢复

**BLOCKED · 仅本地诊断。** 2026-12-13（东京）在 Linux x86_64 测试 `1.8.0-preview.2`，源码提交 `15f159cd0288eb2ed8810b8af1cdac29c840971d`。本轮使用 H07 在本地构建的便携包和合成账号。尚无经批准的最终清单、Developer ID 签名、公证和装订记录。Mac 与 WSL2 原包安装未执行。

## 制品身份

| 文件 | SHA-256 |
| --- | --- |
| BotCamp-1.8.0-preview.2-portable.tar.gz（46,677,269 字节） | `0e74d54936b16fa806569b9c8e41acf23f40995b61aea4b766e7dd78da24bb4e` |
| install-cloud-or-cli.sh | `2ac212eb19c99e5da9d5309ebf906f5c4fba1c8394d278c6f755fdd5c5adf2a0` |
| SHA256SUMS.txt（本地两项清单） | `8c79f08617053d42c19444ff9d6fb1516ba585268bd3c18459604a16cf5f86e1` |
| 历史发行包 1.7.0 | `a77dc404913c15f06abdcf3b9cf928552019ea3b4cdd72d4aa1e03d21c6bf950` |
| 历史发行包 1.7.3 | `555ba4ffe1f2e26919538adf7f2183e54096d4ec3d8d40c28d93cc489c68a4a9` |

本次运行目录中的 `portable-build.log`、`payload.log`、`upgrades.log` 和 `private.log` 均指向上表归档。共有 31,849 个归档条目，未发现 AppleDouble 文件。文件树核对涉及 28,909 个非目录条目，含 394 个应用和打包条目、354 个编译文件。四份 Compose 配置、安装器和文档引用均通过检查。

## 逐项证据

| 用例 | 输入与预期 | 结果和副作用 |
| --- | --- | --- |
| H08-L1 | 非特权本地账号，在含中文和空格的临时路径首装，验证服务可用及未登录限制 | PASS。启动页、健康及就绪接口正常，退出码 0，未登录访问协作被拒。云安装器只执行 dry-run。脚本计时 21.00 秒 |
| H08-L2 | 从 1.7.0 迁移，保留安装目录下的相对备注、外部备注和附件 | PASS。升级、重装、隔离恢复和恢复副本重启均通过，736 字节附件 SHA-256 为 `a970a0189b9f38d8a90835e5528ab874855e0527459781515d494fe4c1e048fe`。脚本计时 51.08 秒 |
| H08-L3 | 从 1.7.3 迁移，保留调用目录下的相对备注、外部备注和附件 | PASS。同样完成升级、重装、恢复及重启，736 字节附件 SHA-256 为 `1977d8bbe29227fdb06dcd3be46cf4cfe8318a70d57d3559fbde719ef7c883a0`。脚本计时 45.84 秒 |
| H08-L4 | 两条升级路径均注入错误校验值并核实原版本可用，随后使用正确清单 | PASS。两次均在切换前拒绝错误清单。正确升级后迁移前库字节不变，原用户可读写旧、新消息，重装后保留三组原备注。其他账号读取备注返回 403，HTTP 与两种 CLI 读取一致，注销后返回 401。备份包含 SQLite 及一个附件，独立恢复后再次写入且重启可读。三个临时 HOME 均已清理 |
| H08-D1 | 同一 Linux 便携包构建 private 栈，禁止区域交换，验证隔离恢复和重启 | PASS。API 与 Worker 共 5 次在单一内部网络重建，区域信息为空，交换端点返回 404。原库有 2 条消息，恢复副本写入后及重启后有 3 条，回查原库仍为 2 条。附件 65,536 字节，SHA-256 为 `ec884ed0adc0139379edc8da354c20dffacfe4b8b9824bb3315d80529c84c799`。备份含一个附件，数据库 SHA-256 为 `f766b62912458c95a3f7a08e3cfe8d863badd6caec2db56ba898e114871c2baf`。测试容器、卷及网络已移除 |

上述计时取自各脚本起点到清理完成，未包含前置包校验。未测试把旧库转换为区域账号库。

## 复现本地诊断

从上述提交的仓库根目录运行，使用 Node 24、Python 3.10+、本轮原有诊断目录及两份历史发行包和各自校验表。复现时请使用独立临时目录和一次性 Linux Docker 环境。

```bash
set -euo pipefail
export BOTCAMP_SOURCE_COMMIT=15f159cd0288eb2ed8810b8af1cdac29c840971d
test "$(git rev-parse HEAD)" = "$BOTCAMP_SOURCE_COMMIT"
export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2 BOTCAMP_QA_PLATFORM=linux BOTCAMP_QA_DIAGNOSTIC=1
export BOTCAMP_MANIFEST_SHA256=8c79f08617053d42c19444ff9d6fb1516ba585268bd3c18459604a16cf5f86e1
bundle=out/qa/v56.mVVMIsfc/portable
python3 -B docs/qa/platform/payload.py "$bundle"
python3 -B docs/qa/platform/upgrade.py "$bundle" --fresh
for old in 1.7.0 1.7.3; do
  python3 -B docs/qa/platform/upgrade.py "$bundle" --from-version "$old" --legacy-dir "out/qa/previous/$old"
done
RUNNER_TEMP="$(mktemp -d)" bash docs/qa/platform/private.sh "$bundle"
```

## 后续放行条件

发布负责人须在获准的 Mac 上签名、加时间戳、公证并装订，生成并独立审核含最终 DMG、便携包和安装器的清单。按同一批制品在真实下载渠道验证 Mac 首次打开、授权、重启、离线重开，并在 Mac、Linux、WSL2 和私有 Docker 复核全部适用安装与恢复路径。更换制品须按影响重新验收，保留旧安装目录与经过核验的备份，恢复前隔离旧、新实例。
