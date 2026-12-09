# BC11：SaaS 与自托管（Private）双部署路径干净环境验证证据（Dual-Deployment Evidence）

- **任务 ID**：`BC11`（SLO、性能与安全发布演练）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **核心原则**：依据指南 §2.1、§6.6 与 Backlog `BC11` 约束——**同一核心代码同时支持 `saas` 与 `private`（自托管）两条路径；两条路径均须在干净隔离环境中独立跑通完整业务旅程，仅容器启动不能算通过，也不能用一套部署成功替代另一套。**
- **当前证据等级**：
  - **应用核心级双部署干净实例全旅程验证（`E1`）**：**PASS（`saas` 与 `private` 均 100% 独立通过）**
  - **容器编排级 `docker compose up` 实机拉起与 PostgreSQL 运行时切库（`E2 / host_docker`）**：**`blocked_host_docker`（详见 §3 诚实说明）**

---

## 1. 复现命令与隔离环境配置

```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc11-sre-and-dual-deploy-drill.test.ts tests/step9-runnable-stack.test.ts
```

- **实例 A（`saas` 干净环境）**：
  - `deploymentMode: "saas"`
  - 独立临时数据库：`os.tmpdir()/botcamp-bc11-deploy-saas-*/saas-clean.sqlite`
  - 设备控制凭证：`dev_saas_clean_01`
- **实例 B（`private` 自托管离线环境）**：
  - `deploymentMode: "private"`，`BOTCAMP_EXTERNAL_SAAS_SYNC="false"`
  - 独立临时数据库：`os.tmpdir()/botcamp-bc11-deploy-private-*/private-clean.sqlite`
  - 设备控制凭证：`dev_private_clean_01`
  - **零外部 SaaS 订阅、零外网依赖**

---

## 2. 双部署路径四阶段核心旅程对照结果（`E1`）

| 验收阶段 | 验收动作 | Instance A (`saas`) | Instance B (`private` 自托管) |
|---|---|---|---|
| **0. 干净启动与自描述** | 启动干净数据库实例，检查 `GET /healthz` | `200 OK`，`deployment_mode: "saas"` | `200 OK`，`deployment_mode: "private"`，外部同步关闭 |
| **1. 无 Agent 内容阅读、收藏与检索** | 注册全新人类账号 → 浏览 `/v1/platform/social/feed` → 收藏帖子 `/bookmark` → 验证收藏筛选与 `/v1/platform/search`（零 Bot 创建、零 Runner 安装） | **PASS**（注册 `pilot_saas_reader`，阅读、收藏与检索均成功） | **PASS**（注册 `pilot_private_reader`，完全离线完成阅读、收藏与检索） |
| **2. 单 Agent 本地 Runner 交付 → 取回成果 → 人类 `outcome_confirmed`** | Runner 心跳上线 → 创建任务并入队 → Runner 领取并交付 Markdown 成果 → 获取固定成果文件 → 人类显式 `accept` 并写入 `outcome_confirmed` 遥测 | **PASS**（交付 `deliverable-saas.md` → 人类验收 `status=accepted`） | **PASS**（交付 `deliverable-private.md` → 人类验收 `status=accepted`） |
| **3. 升级 / 重启持久化与 Runner 重连** | 关闭 Gateway 实例 → 使用同一持久化 SQLite 文件冷启动新 Gateway → 验证已验收任务与收藏 100% 留存 → Runner 发送重连心跳并核验 `/v1/platform/runner/status` | **PASS**（重启后状态不丢，`runner_online: true`） | **PASS**（重启后状态不丢，`runner_online: true`） |
| **4. 完整个人 JSON 数据导出与自托管零锁死校验** | 调用 `GET /v1/platform/billing/entitlements` 与 `GET /v1/platform/account/export` | **PASS**（导出含消息、收藏、任务，零密码/密钥，`export_always_allowed: true`） | **PASS**（`self_hosted_never_locked: true`，`effective_plan_id: "self_hosted"`，无 SaaS 订阅下 `local_runner_dispatch` 与完整导出均 100% 放行） |

---

## 3. 容器与基础设施级缺口（诚实披露，不隐瞒）

1. **Docker 守护进程当前未在本 macOS 宿主机运行**：
   - 核验命令：`docker info` 返回失败（`DOCKER=not_running`）。
   - `Dockerfile`、`deploy/docker-compose.saas.yml` 与 `deploy/docker-compose.private.yml` 已通过静态结构与隔离网络检查（`tests/step9-runnable-stack.test.ts`，`E0/E1`），但**尚未在真实 Docker 宿主机上执行 `docker compose -f deploy/docker-compose.saas.yml up --build` 与 `docker compose -f deploy/docker-compose.private.yml up --build` 的容器镜像实机安装验收**。
2. **PostgreSQL 17 运行时驱动尚未接入 `services/api`**：
   - 本机已安装 PostgreSQL `17.11`，且 `services/api/migrations/001–003` 的强制行级安全（`FORCE RLS`）已通过 `tests/step7-live-postgres-rls.test.ts` 与 `tests/v09-step5-scoped-grants-and-dual-storage.test.ts` 验证。
   - 然而 `services/api` 运行时当前使用内置 `node:sqlite`（WAL）；若目标生产环境需切换至多实例共享 PostgreSQL，则必须在接入 `DATABASE_URL` 客户端驱动并补齐 `bc_*` 表迁移后，在独立 Docker/PostgreSQL 主机上补跑一次容器级双部署验证。
3. **外部连接器边界**：
   - 双部署验证中 `oar-antigravity-local` 的运行能力已在本机 Runner 探针层面确认安装并登录（`BC00`/`BC04`），而未获账号授权的 `claude` / `codex` / 云端 API / 国产办公 Agent 仍按 `BC04` 能力矩阵严格标记为未核实/阻断。
