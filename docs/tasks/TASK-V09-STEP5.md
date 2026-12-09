# TASK-V09-STEP5：短期任务令牌（`Task-Scoped Grant Token`）数据平面防越权闭环 & SQLite/PostgreSQL 双模存储契约收口

## 1. 背景与目标
对照 PRD v0.7 第 9.7 章（`AT-34` 防 Prompt 注入横向越权铁律）与生产部署要求，收口 v0.9 最后一环安全与架构边界：
1. **彻底分离 Runner 控制通道凭证与单任务数据平面令牌**：
   - 控制面凭证 `x-device-credential` **严禁直接携带聊天附件原始字节（`data_base64`）**，也严禁访问任何文件下载路由；
   - Runner 每次通过 `POST /v1/runner/jobs/claim` 领取作业时，服务端动态签发一枚仅存 SHA-256 摘要、短 TTL（默认 15 分钟）、硬绑定 `(job_id, task_id, thread_id, allowed_upload_ids[], permission_profile)` 的 **`Task-Scoped Grant Token`**（前缀 `bc_pgrant_`）；
   - `LocalBotJobWorker` 必须凭 `x-task-grant-token` 按需从受控数据平面路由逐个拉取本次获准挂载的只读附件，并凭该短期令牌上传交付产物；一旦作业完成/失败/急停或原消息被撤回，令牌立即失效吊销（`revoked_at`），横向越权读取任何其他会话附件或调用聊天搜索接口 **100% 返回 `403 FORBIDDEN`**；且严禁将 `deviceCredential` 或 `task_grant_token` 注入本地 OAR 子进程环境变量！
2. **SQLite / PostgreSQL 17 双模生产存储收口**：
   - 抽离清晰的 `PlatformStorageMetadata` / 双驱动契约，并补齐与 v0.9 完整平台表对齐的 PostgreSQL 17 + RLS 迁移脚本 `services/api/migrations/003_platform_v09_dual_mode.sql`（遵循 Step 7 已验证的非递归 `SECURITY DEFINER` 函数规范，`botcamp_app` 非超级用户零自锁）。

---

## 2. 短期任务令牌与受控数据平面（`services/api` + `apps/runner`）

1. **SQLite 无损热迁移新增 `platform_task_scoped_grants` 表（`services/api/src/platform-store.ts`）**：
   - 字段：
     - `grant_id TEXT PRIMARY KEY`
     - `token_sha256 TEXT NOT NULL UNIQUE`（**严禁落盘保存明文 token**！）
     - `job_id TEXT NOT NULL REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE`
     - `task_id TEXT DEFAULT NULL`
     - `thread_id TEXT DEFAULT NULL`
     - `device_id TEXT NOT NULL`
     - `permission_profile TEXT NOT NULL`
     - `allowed_upload_ids_json TEXT NOT NULL DEFAULT '[]'`
     - `expires_at TEXT NOT NULL`
     - `revoked_at TEXT DEFAULT NULL`
     - `created_at TEXT NOT NULL`
   - 签发规则：在 `claimNextRunnerBotJob`（或紧接其后）签发 `bc_pgrant_<32-byte-base64url>`，默认 TTL `15 * 60 * 1000` ms，`allowed_upload_ids` 精确提取自本次作业允许读取的 `upload_id` 列表。
   - **控制信封脱敏瘦身**：`POST /v1/runner/jobs/claim` 返回的 `job` 信封中，新增 `task_grant_token: string` 与轻量元数据清单 `input_file_manifests: readonly { upload_id?: string; relative_path: string; mime_type: string; byte_length: number; sha256: string; inline_data_base64?: string }[]`：
     - 凡是通过 `platform_uploads` 上传的真实会话附件（有 `upload_id`），**在 `/claim` 响应中绝不内联 `data_base64`**，强制由 Worker 凭 `x-task-grant-token` 走数据平面拉取！（仅无 `upload_id` 的纯内存内联小代码片段可保留兼容）。
   - **即时吊销联动**：
     - 当作业进入终态（`completeRunnerBotJob`、`failRunnerBotJob`、`markRunnerJobStopped`、`emergencyStopAllActiveRunnerJobs`）时，自动将该 `job_id` 名下未吊销的 `platform_task_scoped_grants` 标记 `revoked_at = nowIso`；
     - 当某条消息被撤回（`retractMessage`）时，若存在引用其已删附件的活跃短期令牌，拉取该 `upload_id` 立即拒绝（`403` / `404`）！

2. **受控数据平面路由与双向隔离守卫（`services/api/src/platform-routes.ts` & `index.ts`）**：
   - **全局凭证屏障升级**：任何携带 `bc_pgrant_*`（无论是放在 `Authorization: Bearer`、`x-task-grant-token` 还是 `?token=`）访问普通人类/业务路由（如 `/v1/platform/im/*`、`/v1/platform/search`、`/v1/platform/uploads/*`、`/v1/platform/social/*`、`/v1/platform/workspace/*`）一律在网关入口直接拦截返回 **`403 FORBIDDEN`**（与 `x-device-credential` 同等硬隔离）！
   - **新增数据平面下行附件拉取路由**：
     - `GET /v1/runner/jobs/:jobId/inputs/:uploadId`：
       - **拒绝 `x-device-credential`**（仅带设备凭证而不带有效 `x-task-grant-token` 返回 `403 FORBIDDEN`）；
       - 校验 `x-task-grant-token` 的 SHA-256 命中未过期、未吊销的 `platform_task_scoped_grants`，且 `grant.job_id === :jobId`、`allowed_upload_ids` 包含 `:uploadId`，同时核验底层 `platform_uploads` 仍存在（未被消息撤回物理擦除）；
       - 校验通过后返回 `{ upload_id, filename, mime_type, byte_length, sha256, content_base64 }`（或二进制字节）。
   - **数据平面上行产物提交加固**：
     - `POST /v1/runner/jobs/:jobId/complete`：当该作业签发过 `platform_task_scoped_grants` 时，要求请求同时携带有效的 `x-task-grant-token`（绑定当前 `:jobId`、未过期且未吊销），校验通过后落库产物并自动吊销该一次性短期令牌！

3. **Runner Worker 安全升级与子进程环境净化（`apps/runner/src/bot-job-worker.ts`）**：
   - `LocalBotJobWorker` 领取到 `job` 后：
     - 遍历 `job.input_file_manifests`，对含 `upload_id` 的条目携带 `x-task-grant-token: job.task_grant_token` 请求 `GET /v1/runner/jobs/:jobId/inputs/:uploadId`，校验返回的字节长度与 `sha256` 一致后挂载进只读 `inputs/` 目录；
     - 完成作业调用 `POST /v1/runner/jobs/:jobId/complete` 时自动附带 `x-task-grant-token` 请求头；
     - **子进程环境变量净化（防子进程窃取凭证）**：新增 `buildSanitizedSubprocessEnv(baseEnv)`，在传给 `ControlledOarLaunchConfig.env` 前显式剥离 `BOTCAMP_DEVICE_CREDENTIAL`、`BOTCAMP_DEV_DEVICE_CREDENTIAL`、`BOTCAMP_TASK_GRANT_TOKEN`、`OPENAI_API_KEY`（除非明确允许）等平台控制凭证变量，确保即便 OAR 子进程内执行 `env` 命令也读不到 Runner 的设备配对密钥！

---

## 3. SQLite / PostgreSQL 17 双存储契约收口（`services/api`）

1. **PostgreSQL 17 平台层迁移脚本 `services/api/migrations/003_platform_v09_dual_mode.sql`**：
   - 编写规范的 PostgreSQL 17 SQL 迁移文件，创建 v0.8/v0.9 核心平台表（`platform_actors`, `im_threads`, `im_members`, `im_messages`, `platform_uploads`, `social_posts`, `social_comments`, `workspace_tasks`, `workspace_artifacts`, `workspace_task_reviews`, `runner_bot_jobs`, `platform_task_scoped_grants`），为私密会话与私密附件核心表开启 `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`，并使用 `SECURITY DEFINER SET search_path = public, pg_temp` 辅助函数防止非超级用户 `botcamp_app` 递归自锁，授权 `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botcamp_app`。
2. **存储后端自描述接口**：
   - 在 `PlatformStore` 与 `GET /healthz`、`GET /v1/platform/runner/status` 中暴露 `storage_backend: { driver: "sqlite" | "postgres", wal_enabled: boolean, rls_migration_ready: boolean }`。

---

## 4. 自动化测试与门禁要求

新增集成测试 `tests/v09-step5-scoped-grants-and-dual-storage.test.ts`，覆盖并断言：
1. **双层凭证硬隔离与防横向越权（`AT-34` 平台全链路实证）**：
   - Alice 在「群 A」上传 `groupA-spec.md` 触发 `@agy_coder`（生成 `jobA` 与 `grantTokenA`），同时 Alice 在「私密群 B」上传 `groupB-secret.md`（`uploadIdB`）；
   - 验证 `/v1/runner/jobs/claim` 返回的 `jobA` **不包含 `groupA-spec.md` 的明文/Base64 内容**，仅含 `upload_id` 清单与 `task_grant_token`；
   - 验证持 `x-device-credential` 直接请求 `GET /v1/runner/jobs/${jobA}/inputs/${uploadIdA}` 返回 **`403 FORBIDDEN`**；
   - 验证持 `grantTokenA` 请求未授权的 `GET /v1/runner/jobs/${jobA}/inputs/${uploadIdB}`（跨会话横向越权）返回 **`403 FORBIDDEN`**；
   - 验证持 `grantTokenA` 请求 `/v1/platform/im/threads`、`/v1/platform/search?q=...`、`/v1/platform/uploads/${uploadIdB}/raw` 全部返回 **`403 FORBIDDEN`**；
   - 验证 SQLite `platform_task_scoped_grants` 表中仅存 `token_sha256`（全文检索 SQLite 库找不到 `grantTokenA` 明文字符串）！
2. **完整正常挂载交付 + 终态/急停/撤回即时吊销 + 子进程环境变量零凭证泄露**：
   - `LocalBotJobWorker.pollOnce()` 自动凭 `grantTokenA` 拉取 `groupA-spec.md` 校验 SHA-256 挂载至只读 `inputs/`，验证 OAR `onTurn({ env })` 中读取不到 `BOTCAMP_DEVICE_CREDENTIAL`；
   - 作业 `/complete` 完成后，再次用同一 `grantTokenA` 重放拉取 `uploadIdA` 立即返回 **`403 FORBIDDEN`（已吊销）**！
   - 同样验证作业运行中途触发 `emergency_stop` 或撤回源消息后，`grantToken` 立即失效返回 `403/404`。
3. **`003_platform_v09_dual_storage` PostgreSQL 17 实机迁移与 RLS 验证**：
   - 若本机存在 PostgreSQL `initdb`/`pg_ctl`（复用 `tests/step7-live-postgres-rls.test.ts` 的检测方式，若沙箱内 `shmget` 受限则校验 SQL 语法完整性与 RLS 策略覆盖，若可启动 PG 或通过静态+契约双重断言确保 `001` + `002` + `003` 三份迁移在语法、表集合、`FORCE ROW LEVEL SECURITY` 与 `SECURITY DEFINER` 上 100% 闭环）。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`（确保 Step N1–N5 全部既有与新增测试 100% 通过），在 Swarm 面板向 `@coordinator` 汇报。
