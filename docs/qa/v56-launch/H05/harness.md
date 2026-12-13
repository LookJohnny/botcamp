# H05 便携原包验收和工程结果汇总

2026-12-13 · 开发输入 `05082d8f01d50e7f9c3482b0146f2babd3420d8d` 加集成中的修改 · 目标 `1.8.0-preview.2`。合成负载、停止条件及 H10 命令见[双站负载记录](load.md)。本页仅记录工具验证。最终制品和各目标的裁决归 H07、H08。

## 使用方式

在仓库根目录、干净的原生 Linux、WSL2 或 macOS 主机使用 Node 24、Python 3.10+ 和 Bash。由发布负责人提供同一批原始便携包、安装器和 `SHA256SUMS.txt`。从获准的候选记录独立取得完整源码提交及清单摘要，核对当前检出。不能自行重建后把生成的摘要当作获准值。历史目录应同时包含 1.7.0 和 1.7.3 原始便携包，以及含两条记录的清单。脚本另用 [payload.py](../../platform/payload.py) 中的固定摘要逐包检查。

```bash
set -euo pipefail
export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2
export BOTCAMP_QA_PLATFORM=linux  # 另两台分别用 wsl2 和 macos
export BOTCAMP_SOURCE_COMMIT="${REVIEWED_COMMIT:?}"
export BOTCAMP_MANIFEST_SHA256="${REVIEWED_MANIFEST_SHA256:?}"
test "$(git rev-parse HEAD)" = "$BOTCAMP_SOURCE_COMMIT"
python3 -B docs/qa/platform/payload.py "${ORIGINAL_DIR:?}"
bash docs/qa/platform/check-install.sh "$ORIGINAL_DIR" "${LEGACY_DIR:?}"
# 仅在另备的一次性 Linux Docker 环境，RUNNER_TEMP 指向隔离临时目录
bash docs/qa/platform/private.sh "$ORIGINAL_DIR"
```

- [check-install.sh](../../platform/check-install.sh) 分别调用 [upgrade.py](../../platform/upgrade.py) 的 `--fresh`、`--from-version 1.7.0`、`--from-version 1.7.3`。单独传 `--legacy-dir` 可使用各版本独立目录。成功后临时账号、目录和服务均销毁。仅升级本地数据库，不转换归属站。
- [private.sh](../../platform/private.sh) 和 [container.mjs](../../platform/container.mjs) 校验版本、私有模式和区域交换关闭，用随机 Compose 项目隔离数据，验证五次启动、原卷及恢复副本、消息顺序和 65,536 字节附件。仅清理本次项目的卷。
- 诊断包应单独设置 `BOTCAMP_QA_DIAGNOSTIC=1`。可为 `payload.py` 传 `--application-sha256`、`--payload-sha256` 比较不同平台打包的文件树。两者均不能替代原始归档 SHA-256。
- [v56-platform.yml](../../../../.github/workflows/v56-platform.yml) 仅手动读取指定运行的 `BotCamp-release-bundles`，必须输入已审核版本、清单摘要，并选择对应提交。Linux、私有容器、WSL2 复用同一原始包。没有获准制品时保持受阻。Mac 另在真实设备执行。发布后的 [verify-portable.yml](../../../../.github/workflows/verify-portable.yml) 从仓库变量 `BOTCAMP_PUBLISHED_MANIFEST_SHA256` 或手动输入核对清单，限定在相应版本标签上执行。
- [ci.yml](../../../../.github/workflows/ci.yml) 和 [regions.yml](../../../../.github/workflows/regions.yml) 保留失败退出码。[summary.py](../../platform/summary.py) 将步骤状态、Vitest 计数、TAP 或双站配对回执写入作业摘要。聚合计数可包含静态回退。推送时另查真实 PG17，PR 中此项跳过。CI 不提供获准的 agy、模型或物理设备，须另验。变更 Vitest、Node 或回执输出格式时须同步测试解析器。

## 本轮证据

| 编号 | 输入和预期 | 实际结果及副作用 |
| --- | --- | --- |
| H05-A | Linux x86_64 无凭据，`python3 -B docs/qa/platform/test_harness.py` | 14/14 通过。拒绝空结果、错平台、错版本、篡改、缺项、重复项、历史包替换、PG 回退、单边收据和失败步骤的旧日志。仅本地临时夹具 |
| H05-B | 同机解析四份工作流并执行 Bash 语法检查、ESLint 和 Node 语法检查 | 4 份 YAML、20 段内联 Bash、2 个独立 Bash 脚本及容器 JS 通过。未触发 GitHub 作业，未执行 PowerShell |
| H05-C | `CADDY_BIN=… node --test --test-reporter=tap deploy/aws/verify-pair.mjs deploy/aws/verify-ingress.mjs` | 3/3 通过，回环 HTTPS、隔离两端和入口回切。组合基线日志仅验证 PR 汇总解析，不计入最终候选 |
| H05-D | Linux 本地开发重建，原始历史包升级，合成账号限本机 | 首装、两条升级、重装、独立恢复均通过。各保存 736 字节附件，实测原消息、新写入、外部备注、旧库及注销。损坏清单在切换版本前被拒绝。临时 HOME 已清理 |
| H05-E | 获准的 H07/H08 制品 | 本次工具验证未取得最终制品。各平台正式测试须锁定相同摘要并由 H08 记录 |

H05-D 的诊断包 SHA-256 为 `5ee6bee5df409a5baefc8e1055d6adc33cbc4bba113b4de94cf83b650feec7da`。使用构建中的现有输出和 `BOTCAMP_SKIP_BUILD=1`，仅供定位本次工具测试。历史 1.7.0、1.7.3 的输入与各自发布清单相符，后者以调用目录为相对备注路径。后续产物变化时须重新执行。未授权公开分发、付费测试或生产写入。
