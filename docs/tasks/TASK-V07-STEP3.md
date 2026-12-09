# 施工任务单 TASK-V07-STEP3：双向受控数据平面、双层凭证隔离与防路径穿越/敏感密钥过滤采集

- **所属阶段**：v0.7 Step 3 / 共 6 步（对应 `PRD-v0.7.md` 第 7、9.7、9.9、14 章）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：[PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md)、[v07-core.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/contracts/src/v07-core.ts)、[managed-workspace.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/runner/src/managed-workspace.ts)
- **关联发布验收项**：
  - `AT-04`（勾选引用清单严格限定范围，未授权附件与其他历史不可读）
  - `AT-11`（中途撤权立即阻断下载并吊销在途短期令牌）
  - `AT-20`（密钥原文零入库/零入日志，敏感文件过滤脱敏告警）
  - `AT-34`（设备配对凭证与短期 `TaskScopedGrantToken` 双层隔离、防 Prompt 注入横向越权、`../../` 与符号链接逃逸拦截、`.env*`/私钥敏感文件采集过滤）

---

## 1. 任务目标

补齐云端协作服务与本地 Runner 之间的**双向受控数据平面（Scoped Data Plane）**：
1. 在服务端建立**控制平面设备凭证（`DeviceControlCredential`）**与**数据平面短期任务令牌（`TaskScopedGrantToken`）**的硬隔离鉴权机制，彻底阻断本地 Agent 遭遇恶意帖子 Prompt 注入后借 Runner 设备身份横向拉取该用户名下其他会话消息或组织文档；
2. 在本地 Runner 建立防路径穿越/防符号链接逃逸的 `inputs/` 限额挂载器，以及自动剔除 `.env*`、`*.pem`、私钥块等敏感密钥文件的 `outputs/` 显式采集器，并与 `/v1` 受控数据平面 API 端到端打通。

---

## 2. 必须完成的模块与接口规格

### 2.1 `@botcamp/policy`：双层凭证签发与受控数据平面鉴权器（`packages/policy`）

新建 `packages/policy/src/scoped-data-plane.ts` 并在 `packages/policy/src/index.ts` 中导出 `ScopedDataPlaneAuthorizer`：

1. **控制平面设备凭证（`DeviceControlCredential`）**：
   - `issueDeviceControlCredential(params: { device_id: string; owner_principal_id: string })`:
     - 返回 `{ raw_token: string; claims: DeviceControlCredentialClaims }`；服务端仅保存 `sha256(raw_token)` 摘要，不存明文 token（`AT-20`）。
   - `verifyDeviceControlOperation(rawToken: string, op: "heartbeat" | "claim_dispatch_envelope" | "report_runner_status")`:
     - 校验通过返回 `DeviceControlCredentialClaims`；若 token 无效或属于 `task_scoped_grant` 则抛 `401/403`。
   - **硬性防越权守卫**：若调用方持 `DeviceControlCredential` 尝试调用任何数据面方法（如读取引用、搜索或上传产物），必须立即抛出 `BotCampApiError(API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN, 403, "Device control credentials cannot access business data plane.")`（`AT-34`）。

2. **短期任务级能力令牌（`TaskScopedGrantToken`）**：
   - `mintTaskScopedGrant(params: { resource_domain_id: string; grantee_principal_id: string; task_id: string; attempt_id: string; execution_generation: number; permission_profile: ExecutionPermissionProfile; allowed_citation_ids: readonly string[]; ttl_ms?: number; now_ms?: number })`:
     - 先通过关联的 `PolicyEngine` 核验委托主体或资源域有效性；
     - 动态生成高熵短期 `raw_token`（服务端仅存 `token_sha256`），生成隔离上传前缀 `artifacts/${resource_domain_id}/${task_id}/${attempt_id}/`，返回 `{ raw_token: string; claims: TaskScopedGrantClaims }`。
   - `authorizeCitationFetch(params: { raw_token: string; citation_id: string; current_latest_generation?: number; now_ms?: number })`:
     - 校验：① 必须是有效的 `task_scoped_grant`（拒绝设备控制凭证）；② 未被吊销且未过期（`now_ms < Date.parse(expires_at)`）；③ 若传入 `current_latest_generation` 且 `claims.execution_generation < current_latest_generation`，抛 `409 STALE_EXECUTION_GENERATION`；④ **`citation_id` 必须严格包含在 `claims.allowed_citation_ids` 白名单中**（不在白名单内立即抛 `403 FORBIDDEN_RESOURCE_DOMAIN`，阻断横向读取同一用户的其他消息/附件，`AT-04`、`AT-34`）；⑤ **实时回调 `PolicyEngine` 复核目标 `citation_id` 在 `claims.resource_domain_id` 下仍存在且未被撤权**（支持中途撤权毫秒级生效，`AT-11`）。
   - `authorizeArtifactUpload(params: { raw_token: string; relative_upload_path: string; byte_length: number; max_upload_bytes?: number; current_latest_generation?: number; now_ms?: number })`:
     - 校验令牌有效未吊销未过期；
     - 若 `claims.permission_profile === "read_only_probe"`，拒绝上传产物（抛 `403 POLICY_VIOLATION`）；
     - 规范化校验 `relative_upload_path` 无 `..` 或绝对路径，拼装并返回受控对象存储键 `${claims.artifact_upload_prefix}${safeRelPath}`（禁止暴露永久公共 URL）。
   - `revokeByAttempt(attemptId: string)` 与 `revokeByObjectAccessLoss(resourceDomainId: string, objectId?: string)`：
     - 支持任务停止（`AT-10`）或资料撤权（`AT-11`）时立即吊销相关在途短期令牌。

---

### 2.2 `@botcamp/api`：受控数据平面与 Runner 控制网关端点（`services/api`）

在 `services/api/src/index.ts` 的 `BotCampApiGateway` 中集成 `ScopedDataPlaneAuthorizer`（作为 `readonly dataPlane: ScopedDataPlaneAuthorizer` 属性暴露）并扩展路由：

1. **拦截设备凭证访问普通业务路由**：
   - 若请求携带 `x-device-credential` 头访问 `/v1/search`、`/v1/tasks`、`/v1/directory` 或 `/v1/data-plane/*`，除专属控制面路由外一律返回 `403 FORBIDDEN_RESOURCE_DOMAIN`（`AT-34`）。
2. **新增控制平面路由 `POST /v1/runner/heartbeat`**：
   - 仅接受有效的 `x-device-credential` 头，校验 `heartbeat` 权限后返回 `200 { ok: true, device_id, server_time }`。
3. **新增数据平面下行引用拉取路由 `GET /v1/data-plane/citations/{citationId}`**：
   - 仅接受 `authorization: Bearer <task_scoped_token>`（严禁接受 `x-principal-id` 裸调或 `x-device-credential`）；
   - 调用 `dataPlane.authorizeCitationFetch` 通过后，从 `policy` 读取对应 `DomainObjectRecord` 返回 `{ object_id, version, title, content: body_text, content_sha256 }`。
4. **新增数据平面上行产物提交路由 `POST /v1/data-plane/artifacts`**：
   - 仅接受 `authorization: Bearer <task_scoped_token>` + `idempotency-key`；
   - 校验每个上传文件项的 `relative_path`、`content_base64`（或 `content_utf8`）真实计算的 SHA-256 与声明的 `content_sha256` 一致（防传输篡改），调用 `authorizeArtifactUpload` 生成受控存储路径，持久化登记 `StagingManifestRecord`（`direction: "output_collection"`）并返回 `201`。

---

### 2.3 `@botcamp/runner`：防穿越输入挂载与敏感密钥过滤采集器（`apps/runner`）

新建 `apps/runner/src/data-plane-transfer.ts` 并在 `apps/runner/src/index.ts` 中导出 `RunnerDataPlaneTransfer`：

1. **下行安全挂载 `stageAuthorizedInputs(params)`**：
   - 参数包含：`attempt_id`、`inputs_dir`、`raw_task_token`、`citation_items: readonly { citation_id: string; target_relative_path: string }[]`、`fetchCitation: (citationId: string, bearerToken: string) => Promise<{ content: string | Uint8Array; content_sha256: string }>`，以及配额 `max_single_file_bytes`（默认 `10 MiB`）、`max_total_bytes`（默认 `50 MiB`）、`max_file_count`（默认 `64`）。
   - 严格校验：
     - 文件数与累计字节数超配额立即抛 `BotCampApiError(API_ERROR_CODES.POLICY_VIOLATION, 413, ...)`；
     - `target_relative_path` 严禁包含 `..`、绝对路径、盘符、NUL 字节；
     - 写入前逐级执行 `lstatSync` + `realpathSync` 检查：**若 `inputs_dir` 内预先存在指向外部目录的恶意符号链接（Symlink Escape），立即抛 `403 POLICY_VIOLATION` 阻断写入**（`AT-34`）；
     - 核对拉取内容的真实 SHA-256 与服务端返回的 `content_sha256` 一致；
     - 挂载完成后将所有写入文件设为 `0o444`、`inputs_dir` 及子目录设为 `0o555` 物理只读，并返回 `StagingManifestRecord`（`direction: "input_staging"`）。

2. **上行显式采集与敏感密钥硬过滤 `collectAndUploadOutputs(params)`**：
   - 仅扫描当前尝试的显式 `outputs_dir`（以及可选传入的 `managed_workspace` 已变更文件白名单），**绝不扫描父目录或用户主目录**。
   - **敏感密钥硬过滤器（`isSensitiveSecretFile`）**：
     - 文件名命中以下任一规则时**强制拦截不上传**：`.env`、`.env.*`（但允许显式模板 `.env.example` / `.env.template` 若不含私钥块）、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`id_rsa*`、`id_ed25519*`、`*credentials*.json`、`.npmrc`、`.netrc`；
     - UTF-8 文本内容命中私钥头 `-----BEGIN [A-Z ]*PRIVATE KEY-----` 或高危明文凭证赋值特征（如 `sk-[A-Za-z0-9_-]{16,}`）时同样**强制拦截不上传**；
     - 被拦截文件**计入 `filtered_sensitive_count` 并返回脱敏后的安全告警条目（仅含 `relative_path` 与拦截原因代码，绝不包含文件内容或密钥原文，`AT-20`）**；
   - 对通过过滤的合法产物计算 SHA-256 与字节长度，生成 `StagingManifestRecord`（`direction: "output_collection"`），并支持调用传入的 `uploadArtifacts` 回调（对接 `BotCampApiGateway` 的 `POST /v1/data-plane/artifacts`）。

---

## 3. 工程红线提醒

1. **零新增第三方依赖**；继续遵守 `scripts/verify-clean-room.ts` 全部静态门禁（禁受限代码、禁非白名单处硬编码危险权限标志、禁核心包引用 `packages-optional/*`）。
2. 严格通过 `exactOptionalPropertyTypes: true`、`noUncheckedIndexedAccess: true` 与 ESLint（禁用 `!` 非空断言）。
3. 令牌日志安全：任何抛出的 Error message 或诊断输出中不得打印完整的 `raw_token` 或敏感文件中的私钥内容。

---

## 4. 必须交付的验收测试（`tests/step3-scoped-data-plane.test.ts`）

必须新建 `tests/step3-scoped-data-plane.test.ts`，端到端串联 `PolicyEngine` + `ScopedDataPlaneAuthorizer` + `BotCampApiGateway` + `ManagedWorkspaceEngine` + `RunnerDataPlaneTransfer`，覆盖以下 4 大验收测试：

1. **`AT-34` 双层凭证硬隔离与防 Prompt 注入横向越权**：
   - 用户 Alice 名下有会话 A（含获准引用 `obj_allowed_doc`）和私密会话 B（含私密薪资文件 `obj_secret_payroll`）。
   - 验证 Runner 持 `DeviceControlCredential` 可以调 `POST /v1/runner/heartbeat`（`200`），但调 `GET /v1/search` 或 `GET /v1/data-plane/citations/obj_allowed_doc` 均返回 `403`；
   - 验证受控工作区内进程持本次任务的 `TaskScopedGrantToken` 拉取 `obj_allowed_doc` 成功（`200`），但模拟遭遇 Prompt 注入后尝试拉取同一用户名下的 `obj_secret_payroll` 时，API 100% 返回 `403 FORBIDDEN_RESOURCE_DOMAIN`。
2. **`AT-11` 在途撤权与停止任务即时吊销短期令牌**：
   - 短期令牌首次拉取获准私有帖子引用成功 → 管理员撤销该域 `Grant`（或触发 `revokeByAttempt`）→ 同一未过期的 `TaskScopedGrantToken` 再次请求该引用或尝试上传产物时立即被 `403` 阻断。
3. **`AT-34` 下行输入挂载拦截 `../../` 路径穿越、符号链接逃逸与体积超限**：
   - 验证 `target_relative_path: "../../escape.txt"`、绝对路径 `/tmp/evil.txt`、以及 `inputs/` 下预埋指向外部目录的符号链接 `symlink_dir/payload.txt` 均被 100% 拦截且外部目录零文件写入；验证超配额文件返回 `413`。
4. **`AT-20 / AT-34` 上行显式采集自动剔除 `.env` / `*.pem` / 私钥内容并打通 `/v1/data-plane/artifacts` 幂等上传**：
   - 在 `outputs/` 混合写入合法报告 `summary.md`、`.env.production`、`server.pem` 及内嵌 `-----BEGIN PRIVATE KEY-----` 的 `leak.txt`；
   - 运行 `collectAndUploadOutputs` 对接 `BotCampApiGateway`：断言仅 `summary.md` 被上传登记，`.env.production`、`server.pem`、`leak.txt` 均被拦截（`filtered_sensitive_count === 3`），告警信息不含密钥原文，且 `read_only_probe` 令牌尝试调上传接口被 `403` 拒绝。

### 交付前必跑自检命令
```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check
```
要求：退出码为 `0`，完成后向 `@coordinator` 报告并等待独立验收。
