# 施工任务单 TASK-V07-STEP7：真实 PostgreSQL 17 非超管角色 RLS 完整策略修复与实库验收

- **所属阶段**：v0.7 真机实测修复闭环 — Step 7（共 3 步：Step 7 → Step 8 → Step 9）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考文件**：
  - [001_governance_and_rls.sql](file:///Users/johnnyliu/Desktop/botcamp/services/api/migrations/001_governance_and_rls.sql)
  - [002_agent_profiles_and_data_plane_v07.sql](file:///Users/johnnyliu/Desktop/botcamp/services/api/migrations/002_agent_profiles_and_data_plane_v07.sql)
- **关联验收项**：`AT-02`（跨组织与个人域硬隔离）、`AT-11`（撤权即刻不可见）、`AT-35`（两阶段显式域裁剪 + RLS 纵深防护命中索引零锁死）

---

## 1. 真机复现的 P0 缺陷描述

在本机真实 **PostgreSQL 17.11**（`/opt/homebrew/bin/postgres`）上执行 `001` 与 `002` 两份 SQL 迁移后，创建非超级用户应用角色 `botcamp_app` 并执行：
```sql
SET LOCAL ROLE botcamp_app;
SET LOCAL app.principal_id = 'pr_alice';
SELECT count(*) FROM resource_domains; -- 实际返回 0（应为 1）！
SELECT count(*) FROM domain_objects;   -- 实际返回 0（应为 1，SubPlan One-Time Filter: false）！
```
**根本原因**：
1. `001_governance_and_rls.sql` 对 `resource_domains`、`grants` 开启了 `ENABLE & FORCE ROW LEVEL SECURITY`，`002_agent_profiles_and_data_plane_v07.sql` 对 `agent_duty_versions` 开启了 `ENABLE & FORCE ROW LEVEL SECURITY`，但**均漏写了这三张表自身的 `CREATE POLICY`**！在真实 PostgreSQL 中，开启 RLS 而无 Policy 等价于默认拒绝非超管的一切读写，连带导致依赖 `EXISTS (SELECT 1 FROM resource_domains ...)` 的 `domain_objects`、`task_scoped_grants`、`staging_manifests` 子查询全部恒为 `false`。
2. 现有 `CREATE POLICY` 仅定义了 `USING (...)` 而缺少写入校验 `WITH CHECK (...)`，且未覆盖共享会话成员（`shared_conversation`）表结构。

---

## 2. 必须完成的修复规格（防 PostgreSQL RLS 循环递归死锁！）

> **架构防坑警告**：在真实 PostgreSQL 中，如果表 A（`resource_domains`）的 RLS Policy 子查询读表 B（`grants`），而表 B（`grants`）的 RLS Policy 子查询又读表 A（`resource_domains`），PostgreSQL 执行查询时会直接抛出致命错误：
> `ERROR: infinite recursion detected in policy for relation "resource_domains"`！
> **必须使用受控 `SECURITY DEFINER` 只读辅助函数（显式固定 `SET search_path = public, pg_temp`）或无环归属结构彻底避免 RLS 递归死锁！**

### 2.1 修复 `001_governance_and_rls.sql` 与 `002_agent_profiles_and_data_plane_v07.sql`

1. **补齐共享会话成员表 `shared_conversation_memberships`**（在 `001_governance_and_rls.sql` 中）：
   ```sql
   CREATE TABLE IF NOT EXISTS shared_conversation_memberships (
     resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
     principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE,
     joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     PRIMARY KEY (resource_domain_id, principal_id)
   );
   CREATE INDEX IF NOT EXISTS idx_shared_conv_members_principal
     ON shared_conversation_memberships (principal_id, resource_domain_id);
   ```
2. **编写安全无递归的 RLS 辅助判定函数**（`STABLE SECURITY DEFINER SET search_path = public, pg_temp`）：
   - 例如 `app_current_principal_id() RETURNS TEXT`（安全读取 `NULLIF(current_setting('app.principal_id', true), '')`）；
   - `app_can_access_domain(target_domain_id TEXT) RETURNS BOOLEAN`：判断 `app_current_principal_id()` 非空，且满足以下任一条件：
     1) 是该个人域的 `owner_principal_id`；
     2) 是该组织域 `organization_id` 的 `organization_memberships` 成员；
     3) 是该共享会话域 `shared_conversation_memberships` 的成员；
     4) 在 `grants` 表中拥有针对该 `target_domain_id` 未撤销（`revoked_at IS NULL`）且未过期（`expires_at IS NULL OR expires_at > NOW()`）的有效授权。
   - `app_can_manage_domain(target_domain_id TEXT) RETURNS BOOLEAN`：判断当前主体是否为该个人域 `owner_principal_id`、该组织域成员或共享会话成员（用于写操作 `WITH CHECK`，防止仅持只读单对象 `Grant` 的外部受托人篡改域本身或其他对象）。
   - `app_can_read_domain_object(target_domain_id TEXT, target_obj_id TEXT) RETURNS BOOLEAN`：若属于域拥有者/组织成员/共享会话成员则可读；若仅靠 `grants` 访问，则精确校验 `g.target_object_id = '*' OR g.target_object_id = target_obj_id`！**确保细粒度单对象 `Grant`（如仅授权 `doc_1`）绝不会让受托人在 SQL 层看到同域下的 `doc_2`（`AT-04`、`AT-11`）**！
   - 将上述只读判定函数的 `EXECUTE` 权限授予 `PUBLIC`（或应用角色），同时不在函数内做任何数据修改。
3. **补齐全部 8 张强制 RLS 核心表的完整 `CREATE POLICY`（含 `USING` 与 `WITH CHECK`）**：
   - `001_governance_and_rls.sql`：`resource_domains`、`grants`、`domain_objects`、`public_profiles`；
   - `002_agent_profiles_and_data_plane_v07.sql`：`agent_profiles`、`agent_duty_versions`、`task_scoped_grants`、`staging_manifests`。

---

### 2.2 编写实库 + 沙箱双兼容验收测试（`tests/step7-live-postgres-rls.test.ts`）

新建 `tests/step7-live-postgres-rls.test.ts`：
1. **静态完整性必跑断言（任何环境均执行）**：
   - 扫描 `services/api/migrations/*.sql` 中每一个执行了 `ENABLE ROW LEVEL SECURITY` / `FORCE ROW LEVEL SECURITY` 的表名，断言**每一张开启了 RLS 的表都至少存在一条对应的 `CREATE POLICY ... ON <table_name>`**（彻底杜绝未来再出现开启 RLS 却忘写 Policy 的自我锁死事故！）。
2. **本机真实 PostgreSQL 17 实例全链路验收（自动探测 `/opt/homebrew/bin/initdb` & `pg_ctl` & `psql`）**：
   - 测试内尝试在临时目录（`LC_ALL=C`）初始化并启动独立端口（动态空闲端口或 Unix Socket）的真实 PostgreSQL 实例：
     - **沙箱兼容处理**：若当前进程运行在禁止 `shmget` 系统调用的受限沙箱中（捕获 `initdb` 日志含 `shmget` / `Operation not permitted`），打印清晰提示并跳过实库子进程断言，保证标准沙箱内 `pnpm check` 退出码仍为 `0`；**而在允许 `shmget` 的真机环境（`coordinator` 独立真机验收必跑！）中，必须 100% 跑通以下全部实库 SQL 断言**：
       1) 零报错执行 `001_governance_and_rls.sql` 与 `002_agent_profiles_and_data_plane_v07.sql`；
       2) 创建非超管普通角色 `CREATE ROLE botcamp_app LOGIN` 并授予表 `SELECT, INSERT, UPDATE, DELETE` 权限；
       3) `SET LOCAL ROLE botcamp_app; SET LOCAL app.principal_id = 'pr_alice'`：
          - Alice 可正常 `INSERT` 并 `SELECT` 自己的 `resource_domains`（返回 `1`）、`domain_objects`（返回 `1`）、`agent_profiles`（返回 `1`）、`agent_duty_versions`（返回 `1`）、`task_scoped_grants`（返回 `1`）、`staging_manifests`（返回 `1`），且**完全看不到 Bob 的私有域与私有对象（返回 `0`）**；
          - Alice 尝试向 Bob 的 `dom_bob` 越权 `INSERT` `domain_objects` 时，被 PostgreSQL `WITH CHECK` 策略直接报错拒绝（`new row violates row-level security policy`）；
       4) **单对象细粒度 `Grant` 隔离（`AT-04`, `AT-11`）**：Alice 在 `dom_alice` 有 `obj_1` 和 `obj_2` 两个文件，仅给外部用户 `pr_carol` 签发针对 `obj_1` 的 `Grant`；切到 `app.principal_id = 'pr_carol'` 查询 `domain_objects` **仅返回 `obj_1`（`obj_2` 不可见）**；执行 `UPDATE grants SET revoked_at = NOW()` 撤权后，`pr_carol` 再次查询 `domain_objects` 立即返回 `0` 行；
       5) **连接池 `RESET ALL` 防串权校验**：执行 `RESET ALL; SET LOCAL ROLE botcamp_app;`（未设置 `app.principal_id`）查询 `domain_objects`、`resource_domains`、`agent_profiles` 均严格返回 `0` 行；
       6) **`EXPLAIN (ANALYZE, BUFFERS)` 索引验证**：确认带 `resource_domain_id = ANY(...)` 的查询命中 `idx_domain_objects_domain_kind_created` 索引扫描且实际返回 `rows=1`（不再是 `One-Time Filter: false`！）。
   - `afterEach` / `finally` 确保 `pg_ctl -m immediate stop` 并彻底删除临时数据目录。

---

## 3. 自检与交付纪律

1. 若你在真机或沙箱运行，请先跑通：
   `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check`
2. 零新增第三方 npm 依赖，严守洁净室规则。
3. 完成后在 Swarm 消息板 `@coordinator` 汇报修复详情，**停在 Step 7 等待 `coordinator` 在真机 PostgreSQL 17.11 上独立跑完实库验收后再派发 Step 8**！
