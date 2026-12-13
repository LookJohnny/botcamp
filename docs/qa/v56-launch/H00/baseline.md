# H00 · 交接基线

2026-12-13 东京，Linux amd64，4 CPU，32 GiB 内存。操作者为本地集成 Agent。原检出 `work` 指向远端 main `77a52bc1bd03778c33408b08562fc0113d2bb9ad`，该版本只有 V55。读取远端分支并确认祖先关系后，工作分支仅在本地快进至 `origin/codex/regions-v56` 的 `05082d8f01d50e7f9c3482b0146f2babd3420d8d`，交接源码已在远端独立提交。未改动 main，未推送。

| 核对项 | 结果 |
| --- | --- |
| 工作区 | 快进前后均干净，暂存、未暂存、未跟踪各 0。git diff --check 无输出 |
| 交接完整性 | 按计划相对 8a57d917686b4dac62f87bd5a3bb465090345e55 重算，排除计划及 CSV 后为 80 项，SHA-256 为 `4ab44d9bba444f211b7d6e33c439e6532874aae7308b516a215975f31fdf6ab9`，H00 指定的六个关键路径均存在 |
| 构建输入 | Git tree `f5aca1363271957d566323c41f95244c51baa77d`。git archive 05082d8 的 tar SHA-256 为 `a7beac0d7f8c4ed5ec5bcf927ccb5c6f5b7b546cd34c84129ffc14fa3a8616da`，在临时空目录解包测试 |
| 工具 | Node 24.22.3，Corepack 按仓库固定 pnpm 10.34.9。隔离 HOME，无已登录模型工具。安装冻结锁文件，生成清单逐字节一致。沿用 pnpm 对 protobufjs 安装钩子的默认限制 |
| 首次 pnpm check | 净室、类型、lint、构建均通过。763 通过、1 失败、3 跳过。tests/step4-runner-local-control.test.ts:514 停止后孙进程仍有 PID，容器 PID 1 为 tail，未回收孤儿进程。缺 PG17，仅静态路径 |
| 环境修正 | 验签 Debian trixie 索引并核对包摘要，在用户目录解包 PostgreSQL 17.12、客户端及 tini。tini -s -- pnpm exec vitest run tests/step4-runner-local-control.test.ts tests/step7-live-postgres-rls.test.ts tests/v09-step5-scoped-grants-and-dual-storage.test.ts --testTimeout=60000 为 9/9 通过 |
| 完整复跑 | tini -s -- pnpm check 通过，106 个文件，764 通过、3 条 macOS 平台条件跳过。agy 缺少专用环境，提前返回不算真实调用。node --test deploy/aws/verify-pair.mjs 为 1/1，签名中断、SSE、去重、恢复及反向投递通过 |
| Docker | 未配置代理时 Corepack 解析 npm 失败。通过 BuildKit 临时 CA 和 Node 代理支持成功构建基线诊断镜像。此镜像不作候选制品 |

本地提交已获授权。所有后续工程证据关联 H07。云状态、真实参数、凭据、个人数据及原始日志排除在版本管理之外。
