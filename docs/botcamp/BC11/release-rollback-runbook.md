# BC11：安全发布、迁移与回滚处置手册（Release & Rollback Runbook）

- **任务 ID**：`BC11`（SLO、性能与安全发布演练）
- **版本与日期**：v1.0 · 2026-12-06（Asia/Shanghai）
- **参考原则**：指南 §6.6、`M06`（Google Small CLs）、`M08`（AWS 回滚安全）

---

## 1. 分阶段发布路径与门禁（严禁以功能开关替代测试）

```text
Stage 0: 本地开发与净室检查 (`pnpm check`)
   │  门禁：0 clean-room 违规、0 TS/ESLint 错误、100% build & Vitest 通过
   ▼
Stage 1: 内部自用（Dogfood，独立隔离库）
   │  门禁：零 Sev-0、核心路径（无 Agent 阅读 / 单 Agent 交付 / 停止撤权 / 导出）全通
   ▼
Stage 2: 获授权小范围试点用户（受控灰度，见 BC14 批次上限 ≤ 15 账户）
   │  门禁：按变更风险观察 24–72 小时，核对 SLI、错误预算与数据隔离
   ▼
Stage 3: 扩大发布（仅在 BC12/BC13 真实证据与明确发布授权到位后）
```

> **授权硬约束**：任何生产发布、外部邀请或真实收费上线均须获得产品负责人明确授权；本地 `pnpm check` 绿灯仅形成发布就绪证据（`E1`），不自动授权生产部署。

---

## 2. 数据库与事件格式演进：先扩展、后切换、最后清理（Expand-then-Contract）

1. **阶段 A — 兼容扩展（Expand）**：
   - 新增表统一使用 `CREATE TABLE IF NOT EXISTS`（如 `bc_telemetry_events`、`bc_ledger_*`、`bc_controlled_handoffs`、`bc_controlled_shares`、`bc_sandbox_*`）。
   - 新增列统一设为可空或具安全默认值，并通过幂等 `ensureColumns(...)` 升级（如 `platform_actors.villager_spec_json`、`im_threads.source_project_dir`、`workspace_tasks.apply_status`）。
   - 接口协议保持向后兼容：旧版 Runner（v0.8/v0.9）不传 `lease_epoch` 或 `bc_*` 字段时仍可正常心跳、领取、上报进度与完结；同时新版租约过期后严格按 `409 STALE_ATTEMPT_LEASE` 拦截僵尸回写。
2. **阶段 B — 读写迁移与共存观察（Migrate & Coexist）**：
   - 先部署兼容旧负载的新服务端，持续核验新旧客户端/Runner 共存无回归。
   - 发布前必须执行一次原子在线完整备份包（SQLite + 附件 `.blobs`：推荐使用 CLI `node services/api/dist/cli.js --backup-dir <dir>` 与 `--verify-backup-dir <dir>`，或管理接口 `POST /v1/platform/admin/backup` / `PlatformStore.backupBundleToDir(dir)`；仅在确认无附件文件时才可使用单文件快照 `backupToFile(path)`；PostgreSQL：`pg_dump --format=custom`）。
3. **阶段 C — 另行清理旧结构（Contract）**：
   - 仅在确认所有旧版 Runner 与旧事件消费者下线、且已过安全回退观察期后，才在**独立变更**中移除废弃列或旧协议字段。

---

## 3. 故障恢复决策矩阵：区分可回滚变更与不可逆数据变更

依据指南 §6.6 与 `M08`：**严禁在发生不可逆数据结构/内容变更后，机械把应用切回旧镜像！**

| 故障场景 | 是否允许直接切回旧版本镜像？ | 标准处置流程 |
|---|---|---|
| **纯无状态应用回归**（前端样式缺陷、路由校验 bug、无新 schema 写入） | **允许**（需确认当前 DB 结构与旧镜像兼容） | 1) 切回上一稳定构建产物；2) 验证 `/healthz` 与关键读写接口；3) 补齐回归测试后重新发布 |
| **Sev-0 权限/计费/失控执行缺陷** | **先熔断，再评估回退或向前修复** | 1) 立即停止受影响入口（或暂停 Runner 接单 `/v1/platform/runner/control` `pause`/`emergency_stop`）；2) 保留现场日志与审计表（严禁删日志）；3) 修复并验证隔离回归后再开放 |
| **不可逆数据库结构或错误写入**（如误删行、错误批量覆盖、破坏性表变更） | **严禁机械回滚旧镜像**（旧代码可能无法读取新格式，或继续写入脏数据加剧破坏） | 1) **立即禁用受影响写入路径**（切换只读/维护态，保留导出与状态查询）；<br>2) **路径 A — 向前修复（Forward-Fix）**：若错误范围可精确定位且未破坏历史事实，编写幂等数据修补脚本在隔离拷贝上先验证通过，再执行修补；<br>3) **路径 B — 隔离备份恢复（Backup Restore）**：将发布前 `VACUUM INTO`（或 `pg_dump`）备份恢复至**全新隔离目标路径**，核对关键行数、哈希与核心读写流程 100% 一致后，再原子切换指针并保留受损文件作事后取证 |

---

## 4. 在线备份与隔离恢复操作规程（SQLite WAL 基线）

> **铁律**：所有恢复演练必须在 `os.tmpdir()` 或独立演练目录执行，**严禁覆盖或直接修改 `.botcamp-data/platform.sqlite` 等真实用户数据文件！**

1. **发布前原子热备（不中断服务，包含 SQLite 与上传附件）**：
   - **标准生产/含附件基线（必须使用完整 Bundle）**：
     - CLI 离线/热备：`BOTCAMP_PLATFORM_DB_PATH=/path/to/platform.sqlite node services/api/dist/cli.js --backup-dir /path/to/backups/bundle-<timestamp>`（导出一致性 `botcamp.sqlite`、全部 `fs_sha256` 上传附件 `botcamp.sqlite.blobs/...` 与带 SHA-256 校验和的 `backup-manifest.json`）。
     - 管理接口热备：管理员调用 `POST /v1/platform/admin/backup`（或代码层调用 `platformStore.backupBundleToDir(dir)`）。
     - 立即执行完整性验收：`node services/api/dist/cli.js --verify-backup-dir /path/to/backups/bundle-<timestamp>`（核验清单、SQLite `PRAGMA integrity_check`、每份 `.blob` 字节数与 SHA-256，且不含悬空/越界软链接或孤立文件）。
   - **纯数据库单文件检查点（仅适用于确认无上传附件的场景）**：`platformStore.backupToFile("/path/to/backups/platform-<timestamp>.sqlite")`（仅包含 SQLite 快照，不包含 `.blobs` 目录，**严禁将其用于含用户上传附件的灾备恢复**）。
   - 记录备份包路径、清单字节数、`db_sha256`、`blob_count` 及时间戳。
2. **隔离恢复校验清单**：
   - 将整个备份包内的 `botcamp.sqlite` **与同级 `botcamp.sqlite.blobs/` 目录一并**复制到隔离恢复目录（禁止原地覆盖原库或与原库共享硬链接），并确认 `--verify-backup-dir` 返回 `ok: true`。
   - 使用新进程挂载隔离目录内的 `botcamp.sqlite`（`autoSeedPlatform: false`），依次验证：
     1. 历史消息序列（`im_messages`）无缺口、无乱码；
     2. 既有任务与产物（`workspace_tasks`、`workspace_artifacts`）完整可打开；
     3. 已上传附件可通过 `GET /v1/platform/uploads/:uploadId/raw` 实际读回完整正文（返回 `200 OK` 且内容字节与 SHA-256 一致，杜绝 `NOT_FOUND`）；
     4. BC05 账本（`bc_ledger_tasks`）、BC09 分享（`bc_controlled_shares`）、BC10 沙盒订阅（`bc_sandbox_subscriptions`）状态一致；
     5. Runner 重连心跳恢复 `runner_online: true` 且个人 JSON 导出（`GET /v1/platform/account/export`）返回 `200 OK`。

---

## 5. 停止扩大与恢复发布的明确条件

- **立即停止扩大灰度（Stop Expansion）**：
  1. 触发任意一项 §4 Sev-0 事件；
  2. 任一核心 SLI 超过既定失败/退化门槛（如错误预算消耗 ≥ 50% 或 5xx 率连续 15 分钟 > 1%）；
  3. 发现新旧版本兼容破坏、数据迁移报错或账本对账不一致。
- **允许恢复发布（Resume Release）**：
  1. 根因已定位并写入复盘记录；
  2. 已在 `tests/` 补充可复现自动化回归用例且 `pnpm check` 100% 绿灯；
  3. 在隔离环境重新跑通对应演练（版本兼容 / 备份恢复）且负责人书面确认恢复。
