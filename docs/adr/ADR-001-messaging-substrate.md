# ADR-001：BotCamp 通信与增量同步底座选型冻结（Step G0-02）

- **状态**：已冻结（Accepted）
- **日期**：2026-12-04
- **关联里程碑**：`G0-02`（关联 `AT-02`、`AT-08`、`AT-11`、`AT-15`）

## 1. 背景与评估目标

BotCamp v0.5 同时承载类 Telegram/微信的即时聊天、公开/私有频道订阅、多 Agent 任务卡与双部署（SaaS + 断外网私有化自部署）。按照 PRD 第 9 章与 WBS `G0-02`，我们在统一硬件与业务模型约束下评估两套候选方案：

- **方案 A**：基于 PostgreSQL 单调会话序号（`conversation_seq`）+ 同事务 `outbox_events` + WebSocket/SSE 网关的自研轻量消息与同步层（`@botcamp/sync`）。
- **方案 B**：引入外部 Matrix Client-Server Homeserver 作为底层消息存储与同步传输层，再与业务 PostgreSQL 双写对齐。

## 2. 六维对比评估矩阵

| 评估维度 | 方案 A：PG 单调序号 + Outbox + WS/SSE（入选） | 方案 B：外部 Matrix Homeserver |
| :--- | :--- | :--- |
| **1. 断线游标增量同步** | 原生 `(conversation_id, after_seq)` 严格递增补齐，50,000 条消息写入与 500 条断线重放无空洞、零乱序 | `/sync` Token 机制成熟，但 Room State DAG 同步包体较大，长离线首屏冷启动重 |
| **2. 单会话消息严格保序** | 单表锁/序列分配严格单调 `1..N`，客户端消息 ID 幂等去重一次事务完成 | 联邦 DAG 模型面向最终一致，同毫秒并发事件排序复杂 |
| **3. 动态成员与 `ResourceDomain` 鉴权对齐** | **100% 同库同事务对齐**：消息、任务卡、`Citation`、`Grant` 与 PostgreSQL RLS 共享同一套服务端 `Principal + ResourceDomain` 规则，撤权毫秒级生效 | 需在 Matrix Room Membership 与平台 `ResourceDomain/Grant` 之间做异步双向同步，存在原生 CS API 绕过业务细粒度撤权的风险（违反 `AT-11`） |
| **4. 中文全文检索与前置权限过滤** | PG 分词索引与 `ResourceDomain` 过滤同次查询完成，零侧信道泄密 | 需额外部署同步索引管道并二次同步权限表 |
| **5. 移动端弱网恢复时延** | 仅拉取增量消息与稀疏任务事件引用，载荷小，易达 `p95 ≤ 200ms` 切换预算 | `/sync` 聚合负载偏重，需深度裁剪过滤 |
| **6. 双部署（尤指离线私有化）运维成本** | 仅依赖既有 PostgreSQL + 单体 API/Worker，无额外状态组件，备份/恢复同事务一致（`AT-15`） | 私有部署需额运维 Homeserver 进程、独立库与双库一致性恢复脚本 |

## 3. 架构决策

1. **P0–P1 正式冻结采用方案 A**（PostgreSQL 单调序号 + Outbox/Inbox + WebSocket/SSE 网关 + `@botcamp/sync` 增量重放与撤权清理引擎）。
2. `Task`、`Attempt`、`Approval`、`Acceptance`、`ArtifactVersion`、`RewardLedger` 的权威状态全部位于业务 PostgreSQL 事务账本中，聊天消息仅投影状态引用，绝不以聊天文本替代业务账本。
3. P2 跨独立部署联邦互联启动时，在边界网关层单独设计受控联邦协议，不倒逼 P0 单实例引入双状态库复杂度。
