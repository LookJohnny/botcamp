# H01 · V56 构建与发布规则

2026-12-13，开发基线 `05082d8f01d50e7f9c3482b0146f2babd3420d8d`，内部候选 `1.8.0-preview.2`。本项本地检查 **PASS**。最终制品身份见 H07、H08，公开放行取决于 H13。未发标签、未执行 GitHub 写入、未向 Apple 提交制品。

## 构建和下载渠道

- `.github/workflows/release-macos.yml` 的令牌仅有读取内容的权限。手动构建及 `v*` 标签构建只上传内部 Actions 制品 `BotCamp-release-bundles`。普通分支和 PR 没有发布任务。合法的 preview、rc 和最终版本名只用于构建，未知或历史标签回到内部候选名。手动填写非法版本会提前失败。
- `scripts/release-policy.ts` 集中管理构建版本。DMG 与便携脚本将解析结果传给 Web，复用不匹配的 Web 构建会报错。Dockerfile 同样调用该解析器，`deploy/aws/package.sh` 传入构建版本。验收前显式设置 `export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2`，为两类包分别指定新的绝对输出目录。
- 安装器的公开默认版本仍为 1.7.3。它忽略打包进程遗留的版本变量。验收使用获准清单及其对应的原始安装器，在临时账号下传入 `--version "$BOTCAMP_RELEASE_VERSION" --tarball "$ARCHIVE" --checksums "$SUMS" --install-dir "$TEST_ROOT/app" --bin-dir "$TEST_ROOT/bin"`。先独立核对清单和安装器本身。候选缺少本地包、校验条目重复、摘要错误或包内版本错误均应停止。
- 两份 README 和包内的部署、区域说明引用的外部文档锁定到完整提交。默认取 Git HEAD，从源码归档打包需给出对应的 `BOTCAMP_SOURCE_COMMIT`。不打包 AWS 状态、参数或工作目录。正式分发前还需确认该提交的文档可访问。

## 本地用例与复现

Linux x86_64、Node 24、pnpm 10.34.9，使用隔离 HOME。测试主体为无外部授权的本地进程。GitHub 由内存函数替代，Apple 工具由临时目录内的模拟命令替代。

| 编号 | 输入、预期及实际结果 | 持久化影响 | 状态与证据 |
| --- | --- | --- | --- |
| R1 | 分支、PR、手动、preview、rc、最终、历史及未知标签均无发布路径。构建工作流权限只读 | 公开写入 0 次 | PASS，`tests/v56-release-policy.test.ts` 的构建矩阵 |
| R2 | 缺审批、非正式版本、标签提交变化、重复草稿、校验清单变化、任意文件换包均拒绝。同摘要已发布版本重复执行两次均无修改 | 模拟写入 0 次 | PASS，同文件的授权及重试用例 |
| R3 | 仅完整授权且内容一致的已有正式草稿可进入更新分支 | 仅内存记录一次指定草稿更新，外部写入 0 次 | PASS，同文件的 approved path |
| R4 | 固定提交链接、1.7.3 下载默认值、候选必须具备原包和清单、重复摘要与错误版本拒装。用 9.9.9 请求复用其他版本的 Web 产物时脚本返回 1，输出目录为空 | 临时安装路径，错误时未切换活动版本 | PASS，同文件文档与安装用例、便携脚本保护检查 |
| R5 | 预览元数据为 `1.8.0`、`1.8.0b2`、`1.8.0-preview.2`。拒绝缺审批、跳过完整构建和缺少身份。模拟公证失败时未装订，模拟接受后执行装订及复核 | 临时夹具，无真实签名或提交 | PASS，同文件的 macOS 用例 |

```bash
export BOTCAMP_RELEASE_VERSION=1.8.0-preview.2
pnpm exec vitest run tests/v56-release-policy.test.ts tests/v55-portable-upgrade.test.ts --reporter=verbose
pnpm exec vitest run tests/r10-closeout-fixes.test.ts -t 'Backup Worker succeeds' --reporter=verbose
pnpm exec eslint scripts/release-policy.ts tests/v56-release-policy.test.ts
for f in scripts/*.sh deploy/aws/package.sh; do bash -n "$f" || exit 1; done
```

完整专项集 21/21 通过，其中新增 16 项，既有便携升级 5 项。第二条单独执行安装回退等联合用例，1 项通过、5 项因名称筛选跳过。ESLint、专项 TypeScript、Bash 语法和两个 plist 的 XML 解析均通过。真实 macOS 构建、Developer ID 签名、公证和目标云验收仍受阻。

## H08 和 H13 交接

1. 默认 DMG 只使用临时签名。获准向 Apple 提交应用及镜像后，签名负责人须在干净的 Apple Silicon Mac 上通过钥匙串准备 Developer ID Application 身份和公证配置，设置 `BOTCAMP_DEVELOPER_ID_APPLICATION`、`BOTCAMP_NOTARY_PROFILE`、空的 `BOTCAMP_MACOS_OUT_DIR`、`BOTCAMP_MACOS_SIGNING=developer-id` 和与审批匹配的 `BOTCAMP_MACOS_SIGNING_APPROVAL`。后者的格式为 `sign-and-notarize:<版本>:<完整提交>`。运行 `pnpm package:macos`。不使用复用、预览、仅暂存或仅封装模式。核对输出目录内两份公证回执、装订结果、系统验签、独立设备首装及离线重开。公证回执保留在受控位置。
2. 仅在正式版本已通过双站验收、负责人批准分发并授权维护标签和草稿后，核对正式标签指向及不可变的原始制品。所有版本、签名或内容变化均需重新冻结并复测。草稿仅含同版本的 arm64 DMG、portable.tar.gz、`install-cloud-or-cli.sh` 及按这三项文件生成的 `SHA256SUMS.txt`。清单每行使用小写 SHA-256、两个空格和文件名。封存草稿与标签，禁止并发改动。
3. 由仓库负责人预先保护 `main` 和正式标签，设置 `production-release` 环境仅允许受保护的 main，指定独立审核人并禁止自审。只在该环境中配置一次性 `APPROVED_RELEASE`，格式为 `v<最终版本>@<完整提交>:<最终清单 SHA-256>`。无法落实保护规则时保持禁用。
4. 仅获准发布的负责人可从 main 手动执行 `.github/workflows/publish-release.yml`，填写同版身份及明确放行指令。任务只可公开既有匹配草稿，不创建标签、不替换资产、不更新 latest。它核对标签提交、下载的清单字节及 GitHub 返回的所有文件摘要。缺少摘要、权限或唯一草稿时停止并复核。发布后撤下本次批准配置，另行核对实际下载及回退入口。GitHub 令牌触发的发布事件不保证启动后续工作流。
