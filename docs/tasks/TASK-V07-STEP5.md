# 施工任务单 TASK-V07-STEP5：两阶段同事务检索鉴权、中文分词索引引擎与 `1,000 会话 × 50,000 消息` 规模压测

- **所属阶段**：v0.7 Step 5 / 共 6 步（对应 `PRD-v0.7.md` 第 3、8、9.5、12、13、14 章）
- **工作目录**：`/Users/johnnyliu/Desktop/botcamp`
- **参考规范**：[PRD-v0.7.md](file:///Users/johnnyliu/Desktop/botcamp/docs/PRD-v0.7.md)、[packages/policy/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/policy/src/index.ts)、[packages/sync/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/packages/sync/src/index.ts)、[apps/web/src/index.ts](file:///Users/johnnyliu/Desktop/botcamp/apps/web/src/index.ts)
- **关联发布验收项**：
  - `AT-01` / `AT-02`（无 Agent 用户搜索、跨组织隔离与私聊/频道分栏检索）
  - `AT-11`（前置权限过滤零侧信道泄密，撤权或移出私密频道后命中数立即归 `0`）
  - `AT-13`（举报下架同步清除搜索索引，屏蔽与频道静音生效）
  - `AT-29`（1,000 个会话列表中“需要你决定”聚合置顶，低优 Agent 过程更新原地刷新不抢列表顶部）
  - `AT-35`（`1,000 会话 × 50,000 消息` 规模下两阶段检索鉴权命中复合/分词索引、零全表扫描悬崖，已缓存会话切换 `p95 ≤ 200 ms`、检索 `p95 ≤ 300 ms`）

---

## 1. 任务目标

当前 `PolicyEngine.searchAuthorizedObjects` 仍是 `O(N)` 遍历全库所有对象并逐条 `try { authorize() } catch` 的原型实现，在大规模多域场景下会产生严重的全表扫描性能悬崖。

本步骤需落地 `PRD-v0.7.md` 第 9.5 与 13 章的核心性能与安全架构：
1. 实现**两阶段同事务检索鉴权引擎（Stage 1 显式可访问域集合预计算裁剪 + Stage 2 行级策略二次兜底校验）**；
2. 基于 Node ≥24 内置 `node:sqlite` 构建支持中文 CJK Bigram/单字与英文词元的复合倒排索引引擎，支持输出真实 SQLite `EXPLAIN QUERY PLAN` 证明查询走 `(resource_domain_id, token, ...)` 复合索引而非全表 `SCAN`；
3. 实现聊天列表“需要你决定”顶部聚合与防机器人过程刷屏排序器，并在 **1,000 个会话 × 单长会话 50,000 条消息** 的基准数据集上完成 100 次采样 `p95` 延迟与零侧信道泄密压测验收。
4. **附带沙箱兼容增强**：为 Step 4 的 `RunnerLocalControlPlane` 增加同管道内存分发入口 `dispatchLocalRequest(...)`，并在 `tests/step4-runner-local-control.test.ts` 中对禁连沙箱环境（仅当 `fetch("http://127.0.0.1:...")` 因沙箱限制抛出 `EPERM` 时）回退调用 `dispatchLocalRequest`，保留宿主机真实 TCP 测试的同时让受限沙箱内的 `pnpm check` 也能 100% 绿灯通过。

---

## 2. 必须完成的模块与接口规格

### 2.1 `@botcamp/policy`：第一阶段显式可访问域集合裁剪与中文分词两阶段检索引擎（`packages/policy`）

新建 `packages/policy/src/two-stage-search.ts` 并在 `packages/policy/src/index.ts` 导出（同时升级 `PolicyEngine.searchAuthorizedObjects` 与 `BotCampApiGateway` `GET /v1/search` 路由以默认走新引擎）：

1. **在 `PolicyEngine` 中实现 `resolveAccessibleScopeSet(params: { resolved_principal_id: string; action: PolicyAction; nowIso?: string })`**：
   - 维护反向索引映射（主体的个人域、所属组织及组织域、共享会话域成员关系、活跃 `Grants` 按 `grantee_principal_id` 索引），严禁遍历全库无关主体的域或对象！
   - 返回结构 `AccessibleScopeSet`：
     - `principal_id: string`
     - `accessible_domain_ids: readonly string[]`（包含全域可访问域 + 持有细粒度单对象 `Grant` 的候选域，去重排序）
     - `full_domain_ids: ReadonlySet<string>`
     - `object_grants_by_domain: ReadonlyMap<string, ReadonlySet<string>>`
   - 复杂度要求：只与该用户自身关联的域数和 Grant 数成正比，与系统总租户/总会话规模无关。

2. **实现基于 `node:sqlite` 的 `TwoStageSearchEngine`**：
   - **中文 + ASCII 确定性分词器 `tokenizeSearchText(text: string)`**：
     - 对连续 ASCII 字母数字按小写提取词元；
     - 对连续 CJK 汉字序列生成双字二元组（Bigram，如 `"邀请码注册"` → `"邀请"`, `"请码"`, `"码注"`, `"注册"`；单字词保留单字），确保中文短语精确召回且无需引入任何外部 C++ 分词依赖。
   - **底层索引表与复合索引（`DatabaseSync`）**：
     - 存储文档元数据表 `indexed_documents (object_id PRIMARY KEY, resource_domain_id, conversation_id, object_kind, version, title, body_text, status, created_at)`；
     - 倒排词项表 `document_Posting_tokens (resource_domain_id, token, object_kind, object_id, conversation_id, PRIMARY KEY (resource_domain_id, token, object_id))` 并建立显式复合索引；
     - 支持 5 类分类过滤（`category?: "all" | "message" | "post" | "file" | "contact" | "agent"`）以及会话内限定过滤（`conversation_id?: string`）。
   - **两阶段查询执行 `search(params)`**：
     - **Stage 1（索引下推裁剪）**：调用 `policy.resolveAccessibleScopeSet` 获取 `accessible_domain_ids`；若为空直接返回 `{ total_hits: 0, hits: [], query_plan_uses_index: true, scanned_unauthorized_domains: 0 }`；否则构造带 `resource_domain_id IN (?, ...)` 与词元交集的 SQLite 参数化查询（并支持 `explainQueryPlan` 返回真实 `EXPLAIN QUERY PLAN` 详情，验证包含 `SEARCH ... USING` 索引命中且无无条件全表 `SCAN`）；
     - **Stage 2（RLS 等价二次行级守卫）**：对 Stage 1 召回的候选记录逐一调用 `policy.authorize(...)` 校验细粒度单对象 `Grant`、版本约束与组织外联限制（防漏防串权兜底），并剔除 `status === "removed"`（已下架帖子）；**在计算 `total_hits`、截取摘要前完成 100% 权限裁剪**。
   - **实时同步移除接口**：提供 `upsertDocument(...)`、`removeDocument(objectId)`（对接 `ContentPlatformEngine` 举报下架 `AT-13`，申诉恢复后可重新索引），与 `PolicyEngine` 撤权实时联动（撤权后无需全量重建索引，Stage 1 域集合变化 + Stage 2 实时复核立即阻断命中，`AT-11`）。

---

### 2.2 `@botcamp/web` & `@botcamp/sync`：1,000 会话防刷屏列表排序与 50,000 消息窗口化快速切换

在 `apps/web/src/index.ts`（及必要时 `packages/sync/src/index.ts`）中扩展：

1. **聊天列表聚合与防机器人过程刷屏排序器（`ConversationListProjector`，对应第 3、8 章，`AT-29`）**：
   - 输入会话摘要列表（含 `last_human_or_delivery_at`、`last_agent_progress_at`、`pending_decision_count`、`unread_count`、`muted`）；
   - 输出：
     - `needs_decision_banner`: 集中提取所有 `pending_decision_count > 0` 的待拍板事项固定在聊天页顶部；
     - `ordered_conversations`: **严格按人类消息 / 正式交付 / 待决定事件时间戳排序**——当后台 Agent 仅推送常规执行进展（`last_agent_progress_at` 更新而无新人类消息/待决定/最终交付）时，仅原地更新该会话卡片的状态摘要文字，**绝不改变其在列表中的排序名次把其他正常人类会话挤下去**！
2. **50,000 条消息视口窗口切片与缓存会话快速切换（`VirtualMessageViewport`）**：
   - 在 `ConversationWorkspaceStore` 基础上支持绑定缓存会话的 50,000 条有序消息数组，按当前 `scroll_offset_px` 与给定行高/视口高度 O(1) / O(log N) 计算当前可见窗口切片（如可见 30 条 + 上下 overscan 缓冲区），使切换 1,000 个会话（含 50,000 条长会话）无需全量遍历 DOM 节点，实测切换可交互耗时远低于 `200 ms`。

---

### 2.3 Step 4 沙箱回退小幅加固（`apps/runner/src/local-control-plane.ts` & `tests/step4-runner-local-control.test.ts`）

- 在 `RunnerLocalControlPlane` 新增公开方法 `dispatchLocalControlRequest(params: { method: string; path: string; headers?: Readonly<Record<string, string | undefined>>; body?: unknown; expectedToken: string; allowedOrigins?: ReadonlySet<string> })`，与 `startLoopbackServer` 复用**完全同一套** Origin CSRF 拦截、`timingSafeEqual` Token 鉴权与路由处理函数。
- 在 `tests/step4-runner-local-control.test.ts` 封装请求辅助函数：优先真实调用 `fetch(running.base_url + path, init)`；仅当捕获到底层沙箱禁止本地出站连接（`cause.code === "EPERM"` 且地址为 `127.0.0.1`）时，自动委托给 `controlPlane.dispatchLocalControlRequest(...)`，从而在宿主机验证真实 TCP 环回 Socket、在无网沙箱内验证完整鉴权协议与真实子进程树 `-pgid` 强杀，保证 `pnpm check` 在两种环境下均 100% 绿灯。

---

## 3. 工程红线提醒

1. **零新增第三方依赖**（全部使用 Node ≥24 内置 `node:sqlite`、`node:perf_hooks` 等标准库）。
2. 严守 `scripts/verify-clean-room.ts` 静态门禁（禁受限引用、禁非白名单硬编码危险标志、禁核心包引用 `packages-optional/*`）。
3. 基准压测数据构造必须高效（例如使用 SQLite 显式 `BEGIN TRANSACTION ... COMMIT` 批量预置索引数据），保证单测总时长控制在合理几秒内且内存干净释放。

---

## 4. 必须交付的验收测试（`tests/step5-two-stage-search-and-scale.test.ts`）

新建 `tests/step5-two-stage-search-and-scale.test.ts`，覆盖以下 4 大实测验收项：

1. **`AT-11 / AT-35` 两阶段检索鉴权零侧信道泄密与 `EXPLAIN QUERY PLAN` 索引命中验证**：
   - 构建 50 个不同组织/个人的私有域（写入含稀有中文私密词 `"绝密并购底稿2026"` 的 PDF 文本索引与若干公开频道帖子）；
   - 无权用户搜索 `"绝密并购底稿"`：断言返回 `total_hits === 0`、`hits === []`（零文件名或计数泄露）；
   - 授权组织成员搜索 `"绝密并购底稿"`：精确命中目标文档，且 `explainQueryPlan` 输出明确包含 `USING INDEX` / `USING COVERING INDEX`，无全表 `SCAN indexed_documents`；
   - 随后将该成员移出组织（或撤销外部协作者 `Grant`），再次搜索同一关键词，**毫秒级立即返回 `total_hits === 0`**。
2. **`AT-13` 频道帖子举报下架与申诉恢复索引联动**：
   - 发布含关键词 `"限时内测通道"` 的公开频道帖 → 搜索命中 `1` 条 → 用户举报并由管理员处置下架（`removed`）→ 搜索立即返回 `0` 条 → 申诉恢复后重新索引，搜索恢复命中 `1` 条。
3. **`AT-29` 1,000 个会话列表“待决定置顶 + 防机器人后台进展刷屏置顶”验证**：
   - 构造 1,000 个会话，人类私聊会话 `conv_human_top` 排第 1，后台任务会话 `conv_bot_bg` 排第 500；
   - 模拟 `conv_bot_bg` 连续推送 20 次常规执行进展（`progress`）：断言 `conv_bot_bg` 卡片摘要已更新，但其列表排名仍保持在第 500（`conv_human_top` 仍稳居第 1）；
   - 当 `conv_bot_bg` 进入 `waiting_approval`（产生待决定事项）时，断言其立即出现在顶部 `needs_decision_banner` 聚合条中。
4. **`AT-35` `1,000 会话 × 50,000 消息 + 10,000 索引文档` 100 次采样 `p95` 性能基准实测**：
   - 真实灌入 1,000 个会话、1 个含 **50,000 条单调递增消息** 的长会话，以及 **10,000 篇跨域中英文消息/帖子索引**；
   - 使用 `performance.now()` 连续执行 **100 次会话切换（在 50,000 条长会话与其他会话间往返切换并计算可见虚拟窗口、还原各自草稿与滚动偏移）**：计算 `p95` 延迟并断言 **`p95 ≤ 200 ms`**，且正在翻阅历史位置（`is_pinned_at_bottom = false`）时新消息到达不强拉回底部；
   - 使用 `performance.now()` 连续执行 **100 次跨可访问内容中文检索查询**（覆盖 `GET /v1/search?q=...` 完整两阶段鉴权链路）：计算 `p95` 延迟并断言 **`p95 ≤ 300 ms`**。

### 交付前必跑自检命令
```bash
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/usr/local/bin:/usr/bin:/bin pnpm check
```
要求：在标准沙箱内一次跑通全部检查与 23 个测试文件（退出码 `0`），完成后在消息板 `@coordinator` 提请独立验收，严禁提前抢跑 Step 6。
