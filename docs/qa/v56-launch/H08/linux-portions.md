# H07 / H08 · macOS 跳过项的 Linux 补充实测

2026-12-13（东京），Linux x86_64。**macOS 三项仍为 SKIPPED，正式验收仍为 BLOCKED。** 本次另测可移植部分，计数与 H07 原 Vitest 总数分开。未访问 Apple 服务，未签名、公证、向云端部署或对外发布。

## 对应输入

- 诊断版本 `1.8.0-preview.2`，冻结源码 `15f159cd0288eb2ed8810b8af1cdac29c840971d`。取用 [H07 清单](../H07/candidate.json) 中的本地诊断归档和已打包的 Linux 镜像。可复核该轮清单的 Git 提交为 `4430767dbdc799515638cbef5030fbd98db7eb95`。更换输入须单独记录。
- 便携包 SHA-256 `0e74d54936b16fa806569b9c8e41acf23f40995b61aea4b766e7dd78da24bb4e`，清单 SHA-256 `8c79f08617053d42c19444ff9d6fb1516ba585268bd3c18459604a16cf5f86e1`。两者均先核实。没有最终签名清单。
- `pnpm exec vitest run tests/v54-macos-single-instance.test.ts --reporter=verbose` 单文件重跑 11 通过、0 失败、3 跳过。9 个 JS Blob 事件用例、软链接下 3 个 CLI 的帮助输出及窗口重开静态检查已执行。系统 Bash 参数传递、设置和下载保护、跨工作区实例选举均带 Darwin 条件。
- [独立脚本](linux-portions.py) 使用本地 Docker，运行容器无外网、无主机目录映射、只读根文件系统、UID 1000、可写临时目录。容器退出即销毁，镜像缓存留在本机。未接入真实账户、模型或配对设备。

## Linux 补测结果

以下 8 组均通过。L4 至 L6 以官方 Swift 6.1.2 工具链、Swift 5 语言模式和 `x86_64-unknown-linux-gnu` 目标运行。[测试入口](linux-foundation.swift) 与从冻结提交 `desktop/macos/BotCampMain.swift` 提取的函数一起编译。仅在容器临时文件中选取可移植部分，`Darwin.rename` 按 Linux 符号映射为 `Glibc.rename`，用户锁路径从 `/private/tmp` 改到容器 `/tmp`。正在运行的应用识别和窗口动作未纳入 Linux 测试。配置持久化后主动抛出测试中断，复核原有清理分支。这个中断不会触发真实的 Mac 应用启动失败。

| 编号 | 关联原测和实测输入 | 预期、实测和副作用 | 状态 |
| --- | --- | --- | --- |
| L1 | Bash 参数。Linux musl Bash 3.2.57、Node 24.24.0，诊断包自带启动器，无额外参数，数据路径含中文、空格和星号 | API 收到精确 SQLite 路径，随机回环端口就绪，数据库检查成功，SIGTERM 后退出 0 | PASS |
| L2 | Bash 参数。备份目录存在同模式可匹配的兄弟目录，另传尾部空参数 | 空字符串完整到达 API，按 CLI 规则拒绝且无备份。去除空参数后保留字面星号，实际备份和校验成功 | PASS |
| L3 | Bash 参数。`collab` 空参数、带中文和星号的 JSON、帮助 | 用 [只读参数观察器](linux-argv.mjs) 记录真实 CLI 参数，未替换业务代码。参数逐项一致。缺操作或缺连接目标均正确返回 400，帮助可读。无任务和消息写入 | PASS |
| L4 | 设置和下载保护。5 组无效输入、1 个有效文件、2 个下载临时路径 | 无效输入均被拒绝。丢弃后再提交缺失文件返回 ENOENT，原文件字节不变。成功提交同目录临时文件后目标字节为 A，无遗留临时文件 | PASS |
| L5 | 设置和下载保护。默认路径、空格覆盖、显式默认路径、符号链接、全新自定义目录、已有自定义配置 | 云端地址规范化和本地重置成功后注入中断。两个已有配置文件逐字节保留，默认目录和别名未留下测试配置。仅全新自定义目录按预期保留权限 0600 的文件。未遗留自测目录 | PASS |
| L6 | 跨工作区单实例。4 个并发 Linux 进程，分离 HOME 与工作区，共用用户级锁 | 1 个进程持有两把文件锁，3 个进程识别重复。主进程退出后同工作区可再次获得两把锁，仅生成 1 个工作区锁文件 | PASS |
| L7 | 桌面资源。用冻结提交中的暂存和验证脚本对同一本地诊断包的编译输出执行 Linux 路径 | 暂存 9 个工作区包、233 个 pnpm 目录，去掉写权限后以复制的 Node 启动。API、Runner/Worker 导入、Web 资源、Agent Card、OpenAPI 和 JWKS 断言通过，临时数据库在资源目录外 | PASS |
| L8 | `python3 -B desktop/macos/write_dmg_dsstore.py --self-test` | 16,388 字节、9 条记录、1 个节点，布局元数据自检通过。没有挂载镜像或运行 Finder | PASS |

## 重现与剩余条件

从仓库根目录运行。需要上述已核对本地归档和已加载的相同镜像 ID、相同源提交、Linux amd64 Docker 与 Python 3.10+。官方 Bash 3.2.57 和 Swift 6.1.2 Jammy 镜像用脚本中的摘要锁定。源码通过 Git 读取，核对与上表一致的 H07 输入后运行以下命令。

```bash
python3 -B docs/qa/v56-launch/H08/linux-portions.py launcher
python3 -B docs/qa/v56-launch/H08/linux-portions.py foundation
python3 -B desktop/macos/write_dmg_dsstore.py --self-test
```

本机内核 `Linux 6.18.64 x86_64`，无 WSL2 内核标记、WSLInterop 或 `wsl.exe`，无原生 Apple 框架、`xcodebuild`、`xcrun`、`codesign`、`otool`、`hdiutil`、`spctl`。当前未发现签名或公证所需的 BotCamp 环境变量绑定。未检查私钥或钥匙串。Linux 不能验证系统 Bash 真实宿主、APFS、Finder、AppKit、WebKit、应用重开、Apple 签名链、DMG 首次运行或 Windows 文件系统。仍需 H08 负责人在获准的 Apple Silicon Mac 和 Windows WSL2 分别使用同批最终原包，复跑对应平台的原生测试及新装、升级、重启和恢复。
