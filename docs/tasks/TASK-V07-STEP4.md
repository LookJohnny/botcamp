# 施工任务单 TASK-V07-STEP4：本地 Runner 透明状态控制面、`127.0.0.1` 鉴权服务与断网物理级子进程组急停

- **所属阶段**：v0.7 Step 4 / 共 6 步（对应 `PRD-v0.7.md` 第 4、5、8、9.8、13、14 章）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：[PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md)、[apps/runner/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/index.ts)、[managed-workspace.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/managed-workspace.ts)
- **关联发布验收项**：
  - `AT-09`（电脑离线/断网保留最后确认状态与待上传事件，不盲目重做未知外部动作）
  - `AT-10`（两段式停止与本地执行终止回执）
  - `AT-19`（Runner 重启/重开代次与 SQLite 队列一致性）
  - `AT-36`（独立运行时打包规格、托盘/本地状态页透明披露活跃任务与工作区路径、断网时点击本机“立即急停”3 秒内终止本地子进程组且不再产生新磁盘写入）

---

## 1. 任务目标

彻底消除本地常驻后台服务的“隐形黑盒”隐患，确保用户对自己的电脑拥有 **100% 不依赖云端网络的物理控制权**：
1. 在 `apps/runner` 实现基于 `node:child_process` 进程组（Process Group）的真实本地子进程监管器，支持一键强杀整个子进程树（含派生的孙进程）；
2. 实现**严格仅绑定 `127.0.0.1`**、带高熵一次性本地鉴权令牌与防浏览器跨站请求伪造（Origin 拦截）的本机 HTTP 状态与物理控制端点（供菜单栏托盘或本机诊断页调用）；
3. 实现离线/在线状态流转、一键“暂停接收新任务（`paused_locally`）”、断网态“立即物理急停（`< 3s`）”与“断开注销本设备”，并定义内置受控运行时的跨平台独立分发清单校验器（免普通用户预装全局 Node 24）。

---

## 2. 必须完成的模块与接口规格

新建 `apps/runner/src/local-control-plane.ts` 并在 `apps/runner/src/index.ts` 中统一导出：

### 2.1 真实本地子进程组监管器（`SubprocessGroupSupervisor`）

1. **`spawnManagedSubprocess(params)`**：
   - 参数：`task_id: string`、`attempt_id: string`、`execution_generation: number`、`permission_profile: ExecutionPermissionProfile`、`workspace_dir: string`、`command: string`、`args: readonly string[]`、`env?: Readonly<Record<string, string>>`。
   - 使用 `child_process.spawn` 启动进程：在 POSIX（macOS / Linux）上强制开启 `detached: true` 建立独立进程组（PGID = `child.pid`），使该 Agent 子进程派生的任何孙进程（如 shell 派生的后台脚本）同属一个进程组。
   - 记录活跃执行快照 `ActiveLocalExecutionSnapshot`：`{ task_id, attempt_id, execution_generation, pid, pgid, permission_profile, workspace_dir, started_at }`。
   - 进程自然退出时自动清理活跃句柄映射，做到零僵尸句柄泄漏（对应第 13 章资源开销目标）。

2. **`emergencyStopAll(options?: { reason?: string; graceMs?: number; maxTimeoutMs?: number })`**：
   - **完全纯本机执行，零外部网络请求依赖**（断外网状态下 100% 可用，`AT-36`）。
   - 对所有当前活跃的子进程组：
     - 先向整个进程组发送优雅终止信号 `process.kill(-pid, "SIGTERM")`（Windows 分支兼容 `taskkill /PID <pid> /T /F`）；
     - 轮询检测进程组内是否仍有存活进程（`process.kill(-pid, 0)` / `process.kill(pid, 0)`），超过 `graceMs`（默认 `120ms`）仍未退出的，立即向整个进程组发送强制信号 `process.kill(-pid, "SIGKILL")`；
     - 等待确认全部进程退出（总上限 `maxTimeoutMs` 默认 `2500ms`，严格 `< 3000ms`），返回 `{ terminated_attempt_ids: readonly string[]; killed_pids: readonly number[]; elapsed_ms: number }`。

---

### 2.2 本机透明状态与物理控制服务（`RunnerLocalControlPlane`）

组合 `RunnerPersistentLedger` + `SubprocessGroupSupervisor`：

1. **状态与网络/暂停生命周期**：
   - 维护连接健康状态 `ConnectionHealthState`：`"available" | "device_offline" | "paused_locally" | "disconnected"`，以及 `last_cloud_heartbeat_at: string | null`、`deployment_url: string`、`device_id: string | null`、`recent_uploaded_files: readonly string[]`（最多保留最近 20 条相对路径，零敏感内容）。
   - **空闲零轮询风暴保证（第 13 章）**：控制面纯事件驱动，无后台高频空转轮询定时器，暴露只读指标 `active_polling_timers_count: 0`。
   - `pauseAcceptingDispatches()`：立即将状态切换为 `"paused_locally"`；当处于 `"paused_locally"` 或 `"disconnected"` 时，调用 `acceptManagedDispatch(...)` 必须立即拒绝并抛出 `BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 409, "Runner is paused locally by user and is not accepting new dispatches.")`。
   - `resumeAcceptingDispatches()`：解除本地暂停（根据当前网络连通标志恢复为 `"available"` 或 `"device_offline"`）。
   - `markCloudOffline()` / `markCloudOnline(heartbeatIso?)`：模拟或响应电脑休眠/断网，切换为 `"device_offline"`，完整保留 `last_cloud_heartbeat_at` 与 SQLite `outbound_events` 待上传队列，**绝不将断网直接篡改为任务失败，也绝不自动盲目重跑在途动作**（`AT-09`）。
   - `triggerEmergencyStop(reason?)`：调用 `SubprocessGroupSupervisor.emergencyStopAll` 强杀全部活跃本地子进程组，同时向 `RunnerPersistentLedger` 写入一条本地持久事件（`event_kind: "local_emergency_stopped"`），保证即使断网急停，重连后服务端也能准确收到已停止回执（`AT-10`、`AT-36`）。
   - `disconnectAndRevokeDevice()`：先执行 `triggerEmergencyStop("device_disconnected")`，再将状态置为 `"disconnected"`、清空 `device_id` 会话绑定。

2. **仅监听 `127.0.0.1` 的高熵鉴权本机 HTTP 控制服务器（`startLoopbackServer`）**：
   - 启动时动态生成 32 字节高熵随机 `local_control_token`（内存持有，在桌面端由托盘进程同机读取，绝不发往云端或打入普通日志）。
   - **硬性网卡绑定校验**：`host` 参数默认为 `"127.0.0.1"`；若调用方尝试传入 `"0.0.0.0"`、`"::"` 或任何非环回 IP（仅允许 `"127.0.0.1"` 或 `"::1"`），必须在 `server.listen` 之前立即抛出 `BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 403, "Runner local control server must bind strictly to loopback (127.0.0.1 / ::1).")`！
   - **防跨站请求伪造（Drive-by Localhost CSRF 防护）**：所有请求若带有浏览器 `Origin` 头且不是受信本机壳源（默认拒绝任何 `http://*` / `https://*` 外部网页 `Origin`），立即返回 `403`。
   - **强制本地令牌鉴权**：所有 `/local/v1/*` 路由必须校验请求头 `x-runner-local-token` 与 `local_control_token` 恒定时间比对（`crypto.timingSafeEqual`）一致，缺失或不匹配一律返回 `401`。
   - 支持的 5 个本机控制端点：
     - `GET /local/v1/status` → 返回完整透明快照（连接状态、最后心跳、活跃任务列表及各自 `workspace_dir` 与 `permission_profile`、最近上传文件清单、SQLite 待同步事件数）；
     - `POST /local/v1/pause` → 本机暂停接单（返回最新状态 `paused_locally`）；
     - `POST /local/v1/resume` → 恢复接单；
     - `POST /local/v1/emergency-stop` → 立即物理强杀本地活跃子进程组并返回终止详情（`elapsed_ms`、`killed_pids`）；
     - `POST /local/v1/disconnect` → 急停并断开注销本设备。

---

### 2.3 独立运行时打包与系统服务描述规范（`StandaloneRunnerBundleSpec`）

在同一模块中提供确定性打包元数据构造与校验器 `buildStandaloneRunnerBundleSpec(platform: "darwin-arm64" | "darwin-x64" | "win32-x64" | "linux-x64")`：
- 声明 `bundled_node_runtime_version`（如 `"24.23.0"`，`requires_system_preinstalled_node: false`）、代码签名/公证要求（macOS `apple_notarization_required: true` + `LaunchAgent` 路径模板，Windows `authenticode_signing_required: true`，Linux `systemd_user_unit` 模板），以及默认纯出站 TLS 模式（`requires_inbound_public_port: false`），为 G2/G4 安装器构建与 `AT-36` 合规检查提供统一结构化依据。

---

## 3. 工程红线提醒

1. **零新增第三方依赖**；严守 `scripts/verify-clean-room.ts` 全部静态门禁规则。
2. 测试结束（`afterEach`）必须确保所有启动的测试子进程与 `127.0.0.1` HTTP Server 均已 `close()` 干净，绝不遗留孤儿进程或占用端口导致测试挂起。
3. 严格通过 `exactOptionalPropertyTypes: true`、`noUncheckedIndexedAccess: true` 与 ESLint（禁用 `!` 非空断言）。

---

## 4. 必须交付的验收测试（`tests/step4-runner-local-control.test.ts`）

新建 `tests/step4-runner-local-control.test.ts`，在真实进程与真实 `127.0.0.1` Socket 上验证以下 4 大场景：

1. **本机环回绑定安全、Token 鉴权与防网页跨站 CSRF 拦截**：
   - 验证传入 `host: "0.0.0.0"` 或 `"192.168.1.10"` 直接在绑定前抛 `403 POLICY_VIOLATION`；
   - 启动真实 `127.0.0.1:0` 服务后，验证无 `x-runner-local-token` 或错误 Token 访问 `/local/v1/status` / `/local/v1/emergency-stop` 返回 `401`；
   - 验证携带恶意网页 `Origin: https://attacker.example`（即使猜中路径）访问 `/local/v1/emergency-stop` 被 `403` 阻断。
2. **`AT-36` 状态透明展示与本机一键暂停/恢复接单（`paused_locally`）**：
   - 通过真实 `fetch("http://127.0.0.1:<port>/local/v1/status")` 读取在线状态、活跃工作区路径与 `active_polling_timers_count === 0`；
   - 调用 `POST /local/v1/pause` 后状态变为 `paused_locally`，此时尝试向 Runner 派发新任务立即被 `409` 拒绝；调用 `POST /local/v1/resume` 后恢复接单成功。
3. **`AT-09 / AT-10 / AT-36` 断外网状态下物理级急停 `< 3 秒` 强杀子进程树（父进程 + 派生孙进程）且零后续写盘**：
   - 使用 `process.execPath`（Node 自身）启动一个真实的受管父子进程树：**父进程再 `spawn` 一个孙进程，孙进程每 `25ms` 向临时工作区文件追加一行时间戳并将自己的孙 PID 写入 pidfile**（且故意忽略 `SIGTERM` 或延时退出，迫使监管器升级动用进程组 `-pgid` `SIGKILL` 验证硬杀能力！）；
   - 等待确认父进程和孙进程均已真实运行并产生磁盘写入后，调用 `markCloudOffline()` 模拟电脑彻底断外网；
   - 通过本机 `POST http://127.0.0.1:<port>/local/v1/emergency-stop` 触发物理急停：
     - 断言响应耗时 `elapsed_ms < 3000`；
     - 断言父进程 PID **与孙进程 PID** 均已彻底不存在（`process.kill(pid, 0)` 抛出 `ESRCH`）；
     - 记录急停时刻的文件字节大小，等待 `150ms` 后再次读取，断言**文件字节数与 SHA-256 完全不再增长（零后续磁盘写入）**；
     - 断言 SQLite `RunnerPersistentLedger` 待上传队列已可靠落盘 `local_emergency_stopped` 事件，供网络恢复后对账上报。
4. **`AT-36` 独立运行时打包规范与设备断开注销闭环**：
   - 校验 `buildStandaloneRunnerBundleSpec` 各平台描述满足 `requires_system_preinstalled_node === false` 与 `requires_inbound_public_port === false`；
   - 验证 `POST /local/v1/disconnect` 自动终止在途进程并将状态切为 `disconnected`。

### 交付前必跑自检命令
```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check
```
要求：退出码为 `0`，完成后在消息板 `@coordinator` 提请独立验收，严禁提前抢跑 Step 5。
