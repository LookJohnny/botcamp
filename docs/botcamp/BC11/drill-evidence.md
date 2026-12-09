# BC11：兼容性、迁移与备份恢复演练证据（Drill Evidence）

- **任务 ID**：`BC11`（SLO、性能与安全发布演练）
- **演练日期**：2026-12-06（Asia/Shanghai，UTC `2026-12-05T21:31:32Z`）
- **运行环境**：macOS `15.6.1`（Darwin `24.6.0` `arm64`，Apple M2 8 核，16 GB RAM），Node.js `v24.23.0`，Vitest `5.1.2`，SQLite WAL（全部位于 `os.tmpdir()` 隔离目录，**零触碰 `.botcamp-data/platform.sqlite`**）
- **证据范围**：**`E1`（自动化隔离演练全量通过）**；`E2` 跨真实厂商/生产主机演练边界见 §4。

---

## 1. 复现命令与测试结果

```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc11-sre-and-dual-deploy-drill.test.ts
```

- **执行输出摘要**：
  - `Test Files  1 passed (1)`
  - `Tests       5 passed (5)`（耗时 `786 ms`）
  - `npx eslint tests/bc11-sre-and-dual-deploy-drill.test.ts`：退出码 `0`（0 错误、0 警告）

---

## 2. 四项演练逐项核验记录

| 演练编号 | 演练目标 | 实测步骤（见 `tests/bc11-sre-and-dual-deploy-drill.test.ts`） | 实测结果 | 证据等级 |
|---|---|---|---|---|
| **Wave 4 集成挂载回归** | 验证 Wave 2–3 独立模块挂载至 `PlatformStore` 与 HTTP 路由后的全链条行为 | Test #1：实测 `/v1/platform/telemetry/*`（去重、隐私拦截 `422`、Bot 自评阻断 `400`、合成流量剔除）、`/v1/platform/connectors/*`（10 项矩阵 + 真实映射 + `422` 阻断未核实办公 Agent）、`/v1/platform/handoffs/*`、`/v1/platform/shares/*`（撤销即返 `410 SHARE_REVOKED` + 诚实提示）、`/v1/platform/templates/sanitize`、`/v1/platform/moderation/*`（屏蔽与管理员下架实时同步过滤 `/social/feed` 与 `/search`）、`/v1/platform/billing/*` 与 `/v1/platform/account/export`（配额耗尽+降级态仍返回 `200`） | **PASS（全部断言通过）** | `E1` |
| **Drill 1：分段 SLI 性能基线** | 独立测量平台写入、账本受理、状态读取、成果获取、Runner 领取与模拟供应商耗时（每项 `n = 30`） | Test #2：每项连续执行 `30` 次完整 `handleRawHttpRequest` + SQLite WAL 持久化并计算 `min / p50 / p95 / max / mean`，详情见 `performance-baseline.md` | **PASS**（平台侧 5 项 p95 均 `< 4 ms`，与 `mock_provider_exec_ms` 严格分离） | `E1` |
| **Drill 2：新旧版本兼容与租约围栏** | 验证旧版 Runner v0.8/v0.9 负载与新版 v1.3+BC 服务端互通，同时旧僵尸租约被 `409` 安全拦断 | Test #3：模拟 v0.8 Runner 发送不含 `lease_epoch` 与 `bc_*` 字段的心跳、`poll-control`、`claim`、`progress`、`complete`；随后对新作业模拟租约超时递增（`lease_epoch: 1 -> 2`），再用旧 `lease_epoch: 1` 重连上报 | **PASS**：1) 旧负载完整交付成果（`status = delivered`, `artifacts = 1`）；2) 过期僵尸租约返回 **`409 STALE_ATTEMPT_LEASE`**，零状态污染 | `E1` |
| **Drill 3：前向 Schema 迁移 + `VACUUM INTO` 热备与灾难恢复** | 验证 pre-BC 历史库无缝前向升级，并在隔离副本遭受不可逆删表破坏后从快照 100% 恢复 | Test #4：在 `os.tmpdir()` 手工构造不含 `bc_*` 表与新列的 pre-BC 库（含用户 `pre_bc_alice` 历史消息与任务）→ 挂载现行 `BotCampApiGateway` 完成前向迁移 → 写入 BC05 账本、BC09 分享与 BC10 订阅 → 执行 `backupToFile`（`VACUUM INTO`）→ 在临时原库清空 5 张核心表模拟灾难 → 恢复备份至全新路径启动新实例核对全量记录 | **PASS**：1) pre-BC 历史消息与任务 100% 保留；2) 快照字节数 `> 4 KB`；3) 灾难后隔离恢复实例中历史消息、任务、BC05 账本、BC09 公开分享与 BC10 Pro 订阅 100% 恢复一致 | `E1` |

---

## 3. 安全边界核验摘要

- 演练期间 `.botcamp-data/platform.sqlite` 未发生任何写操作或删除；全部临时文件在 `afterEach` 自动销毁。
- `tests/bc05-bc06-isolation-and-idempotency.test.ts`、`tests/bc08-bc09-handoff-and-governance.test.ts` 与 `tests/bc10-entitlements-and-payment-sandbox.test.ts` 与本套件共同构成完整回归防线（详见全量 `pnpm check` 记录）。

---

## 4. 未验证边界与外部前置项（诚实披露）

1. **真实多版本外部 CLI / 生产级多主机压测（`E2`）**：本演练在单台 Apple M2 macOS 上以模拟连接器与本地 SQLite 完成（`E1`）。涉及真实 `claude` / `codex` / 外部云模型长耗时任务中断重连，以及 PostgreSQL 17 主从切换/真实网络抖动下的演练，仍受限于缺少已认证外部测试账号与独立预发集群。
2. **容器级演练缺口**：当前宿主机未运行 Docker 守护进程，详见 `dual-deployment-evidence.md`。
