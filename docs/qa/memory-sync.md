# 手机记忆同步和跨区消息复验

本次范围为本地恢复分支，从 `7e038df` 重建。[使用步骤](../memory-sync.md) · [CLI 和 MCP](../memory-sync-cli.md) · [移动端](../../apps/mobile/README.md)

## 验收边界

所有人物和会话均为临时账号和合成内容。两种来源标签用来测试格式、说明和权限，无法证明客户端接通了两家厂商的历史服务。浏览器宽度模拟手机，原生解析器在 Linux 上编译运行。提醒的时钟、权限回调和通知队列使用本机测试替身。Apple 设备、厂商 App 和真实账户的周期任务须分别验证。

- 对话导入根据设备时间筛选最近 12 小时。回包根据助手声明的时钟做本机复核。过期原句不能用于更正当前档案。如果新更正仍在窗口内，会提示可能遗漏的变更。助手的时钟、引用和正文都可能错误。
- 明确禁止保存的发言应排除。明确拒存同一对话上一条时，撤下对应预览候选。混合新增和撤回同一句旧话的回包拒收，要求只保留变更。识别依赖规则，漏掉的拒存语句、改写或假引文仍需人工对照。
- 浏览器预览和本地补录时不上传。勾选发往网关的内容包括引文。测试比对实际请求和后端状态。连接器和 MCP 仅提交待审稿，重复投递不能重复入档。新增默认私有，更正和撤回需要本人选择目标和版本。
- 真实链路中不得把通知触达、任务创建、回复产生、送到待核对箱、本人采纳算作同一步。每一步均需独立核对。

## 在隔离环境重跑

使用 Node 24 和锁定的 pnpm。浏览器用例需要平台测试依赖与 Chromium。PostgreSQL 用例使用临时库、pgvector 和非超级用户，不要指向生产或个人数据。环境准备见 [PostgreSQL](../postgres/README.md)。容器 PID 1 不回收孤儿进程时，可在命令前加 `tini -s --`。

```bash
pnpm install --frozen-lockfile
pnpm check
python3 -B apps/mobile/tests/check.py --require-swift
python3 -B docs/qa/memory-sync-web.py
python3 -B docs/qa/im-search-web.py
python3 -B docs/qa/mobile-sdk.py --sync
python3 -B docs/qa/mobile-sdk.py --sync --node
pnpm test:postgres storage
pnpm test:postgres replay
```

浏览器和 SDK 脚本设置隔离的 `BOTCAMP_PG_APP_URL` 后再加 `--postgres` 重跑。SDK 省略 `--sync` 回归原权限。PostgreSQL 的存储回归另需 Redis 和 S3 测试后端。不要复用真实网关会话。部署路由和冷重启使用本地 Caddy、PostgreSQL 17 与临时 TLS 证书。

```bash
BOTCAMP_VERIFY_MANAGED_DB=1 node --test --test-concurrency=1 \
  deploy/aws/verify-pair.mjs deploy/aws/verify-ingress.mjs \
  deploy/aws/verify-managed.mjs deploy/aws/postgres/rehearse.test.mjs
node --test --test-concurrency=1 docs/qa/v56-launch/H10/{load.test,paired-restore}.mjs
```

### 本地模型

在回环地址单独启动 llama.cpp 的 OpenAI 兼容服务器，禁用云端转发。本次使用 Qwen3-4B-Instruct-2507 Q4_K_M，GGUF 的 SHA-256 为 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`，llama.cpp b13171。固定温度 0、种子 55，每例一次。测试直接调用共享提示词和解析器，逐例保存模型输出、耗时和词元。第二组更换主题和措辞，分别报告。此小样本包含开发期间已知的用例，不能估算真实用户成功率。

```bash
node docs/qa/memory-sync-model.mjs 21981
node docs/qa/memory-sync-generalization.mjs 21981
```

### 双站压力

在已构建的独立测试目录按 [H10](v56-launch/H10/load-analysis.md) 运行。分别使用 20 和 200 个独立会话，20% 热点，另加重放、SSE 和离线重启。下例是 SQLite 高档，PostgreSQL 需添加 `--postgres`。先做 60 秒预检，30 分钟结果单列。

```bash
node docs/qa/v56-load.mjs --environment isolated --site both --tier 1000 \
  --concurrency 200 --pattern mixed --hot-percent 20 --seconds 1800 \
  --outage-ms 3000 --outage-messages 10 --sse --max-errors 1 \
  --max-age-ms 30000 > load.json
node docs/qa/v56-launch/H10/latency.mjs < load.json
```

判定同时核对计划数、实际发起数、两端写入和同步 P95、交付回执、漏失、重复、拒收和恢复。单看负载工具的 `ok` 无法证明达标。重试和故障恢复流量不计入计划操作。两个区域是本机独立进程，未模拟公网跨洲 RTT。吞吐只适用于本次负载、样本和机器。
