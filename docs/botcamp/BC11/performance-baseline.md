# BC11：性能基线实测报告（Performance Baseline）

- **任务 ID**：`BC11`（SLO、性能与安全发布演练）
- **测量时间**：`2026-12-05T21:31:32.673Z`（2026-12-06 05:31:32 Asia/Shanghai）
- **证据标签**：**`E1`（本机隔离自动化实测基线）**
- **复现命令**：
  ```bash
  PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
    pnpm vitest run tests/bc11-sre-and-dual-deploy-drill.test.ts
  ```
- **代码来源**：`tests/bc11-sre-and-dual-deploy-drill.test.ts`（Test #2：`[BC11_SLI_BASELINE]`）

---

## 1. 测量环境、硬件与起止点声明

| 环境项 | 实测值 |
|---|---|
| 操作系统 | macOS `15.6.1`（Build `24G90` / Darwin `24.6.0`） |
| CPU 与架构 | `Apple M2`（8 核 `arm64`） |
| 宿主机内存 | `16 GB` |
| Node.js / V8 版本 | Node `v24.23.0` / V8 `13.6.233.17-node.66` |
| 存储引擎 | Node 24 内置 `node:sqlite`（`WAL` 模式，`synchronous=NORMAL`，位于 `os.tmpdir()` 隔离文件） |
| 传输与测量边界 | 通过 `BotCampApiGateway.handleRawHttpRequest(...)` 执行完整 JSON 解析、HTTP 头归一化、认证/鉴权、路由分发、SQLite WAL 落盘与响应 JSON 序列化（起止点：请求进入 `handleRawHttpRequest` → 响应 JSON 序列化完成；**不含公网 TCP/TLS RTT、反向代理与浏览器渲染耗时**） |
| 并发与数据量 | 单客户端顺序压力（`n = 30` / 每项 SLI），含标准初始化种子数据 + 基准写入记录 |

---

## 2. 六项分段 SLI 实测结果（`n = 30` / 项）

严格遵守指南 §5.4 与 Backlog `BC11` 要求：**平台自身交互耗时、Runner 轮询领取耗时与模拟供应商执行耗时分开统计**，全部报告 `n`、`min`、`p50`、`p95`、`max（最差可复现值）` 与 `mean`：

| SLI 名称 | 分段归属 | 对应接口 / 动作 | 样本量 `n` | `min (ms)` | `p50 (ms)` | `p95 (ms)` | `max (ms)`（最差可复现） | `mean (ms)` | 备注 |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `message_submit_ms` | 平台核心写入 | `POST /v1/platform/im/threads/:id/messages` | `30` | `0.59` | `0.70` | `1.91` | `2.01` | `0.83` | 含 `seq` 分配、SQLite WAL 落盘与事件发布 |
| `task_accept_ms` | 平台账本受理 | `POST /v1/platform/ledger/tasks`（带独立 `Idempotency-Key`） | `30` | `0.38` | `0.42` | `1.81` | `12.05` | `0.93` | 含意图指纹计算、归属校验与去重事务；`max=12.05ms` 为首样本 JIT/WAL 检查点尖峰 |
| `state_sync_read_ms` | 平台状态读取 | `GET /v1/platform/im/threads/:id/messages?limit=50` | `30` | `1.80` | `1.94` | `3.34` | `13.00` | `2.51` | 含成员鉴权与 50 条消息水合组装 |
| `artifact_fetch_ms` | 成果读取 | `GET /v1/platform/workspace/tasks/:id` | `30` | `0.26` | `0.32` | `0.67` | `0.80` | `0.36` | 含固定版本产物列表与元数据返回 |
| `runner_poll_wait_ms` | Runner 调度领取 | `POST /v1/runner/jobs/claim` | `30` | `0.35` | `0.39` | `0.69` | `0.83` | `0.44` | 含设备控制凭证核验、短期数据面令牌签发与租约递增 |
| `mock_provider_exec_ms` | 模拟供应商执行（隔离段） | 模拟 6 ms 执行耗时 + `POST /v1/runner/jobs/:id/complete` | `30` | `6.74` | `7.78` | `8.97` | `9.31` | `7.87` | **仅为 `E1` 模拟占位段**，用于验证供应商耗时与平台耗时解耦统计 |

---

## 3. 原始机器输出记录（可复现溯源）

```json
{
  "measured_at": "2026-12-05T21:31:32.673Z",
  "environment": {
    "os": "darwin 24.6.0",
    "arch": "arm64",
    "node": "v24.23.0",
    "cpus": 8,
    "cpu_model": "Apple M2",
    "storage": "sqlite_wal_tmpdir",
    "transport": "in_process_raw_http_json_gateway",
    "evidence_scope": "E1"
  },
  "slis": [
    { "sli": "message_submit_ms", "n": 30, "min_ms": 0.59, "p50_ms": 0.7, "p95_ms": 1.91, "max_ms": 2.01, "mean_ms": 0.83 },
    { "sli": "task_accept_ms", "n": 30, "min_ms": 0.38, "p50_ms": 0.42, "p95_ms": 1.81, "max_ms": 12.05, "mean_ms": 0.93 },
    { "sli": "state_sync_read_ms", "n": 30, "min_ms": 1.8, "p50_ms": 1.94, "p95_ms": 3.34, "max_ms": 13, "mean_ms": 2.51 },
    { "sli": "artifact_fetch_ms", "n": 30, "min_ms": 0.26, "p50_ms": 0.32, "p95_ms": 0.67, "max_ms": 0.8, "mean_ms": 0.36 },
    { "sli": "runner_poll_wait_ms", "n": 30, "min_ms": 0.35, "p50_ms": 0.39, "p95_ms": 0.69, "max_ms": 0.83, "mean_ms": 0.44 },
    { "sli": "mock_provider_exec_ms", "n": 30, "min_ms": 6.74, "p50_ms": 7.78, "p95_ms": 8.97, "max_ms": 9.31, "mean_ms": 7.87 }
  ]
}
```

---

## 4. 局限性与未覆盖边界（诚实声明）

1. **不含客户端 UI 渲染与公网网络延迟**：上述数据证明核心 API + SQLite WAL 写入/读取开销极低（p95 < 4 ms），但**尚未覆盖**低性能手机端点击反馈（探索目标 p95 ≤ 100 ms）、弱网丢包/高 RTT 场景及千条以上长对话渲染性能。
2. **不含真实第三方模型 / CLI 耗时**：`mock_provider_exec_ms` 仅含 6 ms 固定模拟延迟，绝不能用于预测真实 Antigravity / Claude Code / Codex / DeepSeek / OpenAI 的首 token 耗时（TTFT）与端到端完成耗时；真实模型耗时须在 `E2/E3` 阶段独立统计并单独展示给用户。
3. **单机单写者基线**：尚未在多并发写压力或 PostgreSQL 17 生产网络拓扑下压测；进入外部扩量前需在目标主机环境复测 `n >= 200` 并发基线。
