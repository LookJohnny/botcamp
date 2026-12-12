# 工程检查、成品与恢复

路径相对 BotCamp 根目录。按本次目标选用。若命令或文件变更，先核对当前脚本并记录等效入口。测试不会自动获得发布、收费、外联或操作生产环境的权限。

## 候选和前置检查

1. 对照 `README.zh-CN.md`、当前版本指南、`docs/qa/*user-acceptance.md`、`docs/botcamp/BC00/evidence-register.json`、`docs/vendors/qualification-tracker.md` 和相应渠道已有的审阅结论。核对功能完整性、权限审批、依赖与许可、可访问性、性能、韧性、用户文档、历史遗留和试点条件。缺报告时按本次适用要求补查。旧文档的数字、结论和平台范围只作基线。
2. 查 `.node-version`、根 `package.json` 的 `packageManager`、锁文件、`.github/workflows/ci.yml` 与 `release-macos.yml`。比对 `BOTCAMP_RELEASE_VERSION`、两个构建脚本、安装器默认版本、桌面元数据、下载链接、更新说明及程序实际输出。区分上一稳定版和待发版，演练用户真正会执行的路径。手动 workflow 输入与 tag 路径可能不同。推送 `v*` 标签可能直接创建或覆盖 Release，禁止用推标签试跑。
3. 环境受限时优先完成静态核对、可运行的隔离子集与已有成品校验。测试工作区包含用户指定的所有候选变更。未经授权不清空工作区、不改锁文件、不覆盖现有构建、数据库、HOME 或真实 Runner 配对。

## CI 与回归

先看测试是否探测宿主或调用真实模型。`tests/v08-step2-dual-bot-engine.test.ts` 检出宿主 agy 时会尝试实际调用。`tests/v48-mainstream-agent-cli-detection.test.ts` 会探测本机工具及账号状态。隔离环境须允许回环通信，避免继承私人配置、模型密钥和已登录的宿主工具。仅改 HOME 不保证隔离系统应用目录。不能满足时选用经核对的离线子集，整套检查记受阻。

在干净的隔离候选副本中对照 CI 执行。当前基线 Node 24 和 pnpm 10.34.9。

```sh
node -v && pnpm -v
pnpm install --frozen-lockfile
pnpm generate:manifest && git diff --exit-code -- third-party/dependency-manifest.json
pnpm check
```

- `generate:manifest` 会改写跟踪文件。只在匹配候选提交的干净副本中运行该行。若候选含未提交清单，另存原始候选清单供对比，或用 `pnpm verify:clean-room` 只读比对。不要用生成后的结果抹去差异。
- `pnpm check` 依次检查净室、类型、ESLint、构建、Vitest。首个错误会短路其余步骤，分别标明实际执行情况。记录退出码、耗时、用例数、相对基线的变化、跳过、条件提前返回和重试。特别核对 `tests/step7-live-postgres-rls.test.ts` 与 agy 测试是否走完实测。源码断言、Node 组件测试与真实 UI 分开统计。
- 如果 `listen EPERM 127.0.0.1` 发生在业务断言之前，先记环境受阻。在获准使用回环的隔离环境重跑相同文件，保留两轮结果，成功项只计一次。
- 查本次引入的未完成分支、演示数据、功能开关、调试输出、类型豁免、依赖清单、NOTICE 及现有依赖审查结论。判断是否影响发布路径。已知重大未决风险列阻断，缺审阅结论写证据缺口。
- V55 在确认 `dist` 来自同一候选后执行以下检查。仅有隔离源码测试条件时可运行下方 Vitest 子集，不能代替整套 CI。

```sh
node docs/qa/v55-user-journeys.mjs
pnpm exec vitest run tests/v55-execution.test.ts tests/v55-projects.test.ts tests/v55-execution-runner.test.ts tests/v55-discovery.test.ts apps/web/tests/v55-opportunities.test.ts
BOTCAMP_V55_SCALE=1 pnpm exec vitest run tests/v55-discovery-scale.test.ts --reporter=verbose --silent=false
```

V55 脚本使用本机回环、内存库和模型替身。V54 的 `docs/qa/v54-user-journeys.mjs` 要逐项核对输出，`v54-public-pages.mjs` 导出浏览器函数，单独启动模块不能证明页面已测试。万人用例默认较小，启用标志后是单进程 SQLite 内存合成数据。另在获准的隔离目标环境按预期并发测落盘、网络、积压和等待，记录请求量、冷暖启动、失败率和 p95。模型时间另计。不同条件的结果不直接比较。

## 发行物与环境

优先校验实际待发包。在可信清单目录运行 `shasum -a 256 -c SHA256SUMS.txt`，比对候选来源、下载名称、版本和架构。自行重建的包单独标识。必须重建时明确指定版本，使用两个全新的绝对输出目录，打包脚本会清理其暂存路径。示例以 `$VERSION` 为已确认的发行版本，`$RUN_DIR` 为本轮专用绝对路径。

```sh
BOTCAMP_RELEASE_VERSION="$VERSION" BOTCAMP_MACOS_OUT_DIR="$RUN_DIR/mac" pnpm package:macos
BOTCAMP_RELEASE_VERSION="$VERSION" BOTCAMP_PORTABLE_OUT_DIR="$RUN_DIR/portable" bash scripts/build-portable-release.sh
```

- **macos**。在目标 Mac 上核对 DMG 挂载、签名及目标分发要求。临时签名不证明已公证。preview、stage-only、无窗口自检分别标明局限。用独立测试用户从最终镜像安装，首次打开、重复启动、升级、断网重开、退出再启、下载失败后原文件完好。避免旧实例被聚焦造成测错版本。
- **portable**。在无预装项目依赖的受支持环境，从最终归档验证真实入口。可对本地归档调用 `bash scripts/install-cloud-or-cli.sh --mode cli --version "$VERSION" --tarball "$ARCHIVE" --checksums "$SUMS" --install-dir "$RUN_DIR/install" --bin-dir "$RUN_DIR/bin"`。仅用新的临时 HOME 和测试目录，`--dry-run` 只适用于 cloud 模式。核对 `--version`、帮助、空参数、含空格路径、中文 JSON、`collab` 命令、`/readyz`、退出及升级。用独立数据目录和空闲回环端口。检查安装后实际执行的路径。
- **config / web / cloud / private**。对照 `deploy/README.md` 和配置模板核对变量名称、目标服务地址、开关、前后端契约、Runner、Worker 和持久化目录。只记录是否正确配置，禁止打印值。开发机可用无法证明目标环境已配置。公开服务核对域名、HTTPS、前端允许来源、刷新深链接、静态资源、错误页、消息实时更新及重连。私有部署按承诺在断外网环境独立启动、读写、恢复。核对新旧客户端与 Runner 共存。
- **内容与说明**。按实际发布范围核对安装文档、接入指南、演示与真实能力标注、外发内容和费用提示。仅对公开页面核对分享预览、标题、索引策略及说明链接。核对产品指定的隐私、条款、数据导出与删除流程及已有责任人结论，未确认事项转交负责人，不代作合规认定。

## 恢复与上线后观察

读 `docs/botcamp/BC11/release-rollback-runbook.md` 和 `slo-policy.md`。对照 `tests/bc11-sre-and-dual-deploy-drill.test.ts`、`tests/v47-three-round-evolution.test.ts`。

- **recovery**。在上一稳定版的虚构数据中准备消息、任务、已确认成果和非空附件，备份 SQLite 与同级附件目录。验证完整备份清单，升级后检查旧数据、新写入和新旧 Runner。将备份恢复到另一个全新目录，以新进程实际读取附件、比对字节摘要、核对归属和消息顺序并创建新记录。只有数据库文件或备份命令成功不算恢复通过。
- **operations**。在本阶段对应环境验证健康/就绪、可观测性和错误记录。核对一次可控测试故障对应的提示、诊断、恢复和告警记录。预先写出观察窗口、指标分母、负责人、暂停门槛和回退方案。数据格式不兼容时先停止受影响写入，评估向前修复或隔离恢复，不能直接用旧程序覆盖新库。
- **发布后计划**。仅列出经授权上线后待做动作。核对新版本、登录、消息确认、真实成果取回、监控与同步。临时小流量对照上版观察错误、等待和失败原因。跨空间泄露、失控执行、错误归属、重复扣费或数据损坏立即建议暂停扩大并保全证据。修复后复跑原例和受影响回归，等待负责人决定是否恢复。
