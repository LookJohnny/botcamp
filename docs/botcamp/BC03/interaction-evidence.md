# BC03：交互验证与证据记录（Interaction Evidence）

- **任务 ID**：`BC03`（聊天与内容最短路径）
- **记录日期**：2026-12-06（Asia/Shanghai）
- **当前状态**：`E1` 本地自动化与前端构建闭环已通过（`verified_e1`）；**`E3` 真实外部用户内容可用性观察：`not_performed / blocked`**（尚未招募经同意的外部受试者，绝不编造用户观察数据）。

---

## 1. 测试环境与版本快照

- **操作系统**：macOS (Darwin)
- **运行时**：Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，Vite `8.4.1`，React `19.3.1`
- **隔离方式**：测试全程使用内存 SQLite（`platformDbPath: ":memory:"`）与内存 `StorageLike` 模拟 `window.sessionStorage`，零改动运行中 `.botcamp-data/platform.sqlite`，零外部网络请求。

---

## 2. 实际执行的 `E1` 验证命令与结果

| 序号 | 验证命令 | 验证范围 | 结果 | 证据标签 |
|---|---|---|---|---|
| 1 | `pnpm --filter @botcamp/web typecheck` | TypeScript 5.9 严格类型检查（含 `ux-state.ts`、`ImStage.tsx`、`PlazaStage.tsx`、`ContextSidebar.tsx`、`App.tsx`） | PASS（0 errors） | `E1` |
| 2 | `pnpm --filter @botcamp/web build` | Vite 8 生产包编译（`apps/web/dist/client/assets/index-*.js` & `.css`） | PASS（476ms，2234 modules） | `E1` |
| 3 | `npx eslint apps/web/src tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` | 静态规范检查 | PASS（0 errors, 0 warnings） | `E1` |
| 4 | `pnpm verify:clean-room` | 148 个工程文件 + 237 个生产依赖清室门禁 | PASS（0 violations） | `E1` |
| 5 | `pnpm vitest run tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` | 6 项端到端与单元测试（清室、`bc_thread_drafts_v1` / `bc_nav_position_v1`、多阶段消息/任务状态、无 Agent 读者内容闭环与防私密泄露、BC07/BC15 联动） | PASS（6/6 tests，71ms） | `E1` |
| 6 | `pnpm vitest run tests/v08-step3-web-client-build.test.ts tests/v08-step4-polish.test.ts tests/v10-step3-universal-ui-and-community-seed.test.ts tests/v11-step2-cozy-camp-ui.test.ts tests/v12-cozy-game-engine.test.ts tests/v13-step2-brand-and-camp-ui.test.ts` | 既有前端全量回归门禁 | PASS（17/17 tests，零回归） | `E1` |

---

## 3. `E1` 核心验收点核对清单

| BC03 验收标准（来源：Backlog JSON） | 核验结果 | 对应实测锚点 |
|---|---|---|
| 无需创建团队、安装 Runner 或选择模型即可进入允许访问的内容 | **PASS (`E1`)** | `tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` Test #4：新注册账号 `@reader_zero` 零 Bot 零 Runner 直接拉取广场、收藏、收入我的收藏并检索 |
| 阅读、收藏、返回和基础检索在本地测试可完成，并保留草稿及位置 | **PASS (`E1`)** | Test #2 & #4 验证 `bc_thread_drafts_v1` 跨切线程/刷新保留草稿、`bc_nav_position_v1` 保留 `previousThreadId` 与 `plazaSavedOnly`、`plaza-saved-filter-btn` 与 `return-previous-thread-btn` 存在 |
| 未经授权的标题、摘要、附件和搜索命中不泄露 | **PASS (`E1`)** | Test #4 验证 `@alice` 与 `@laozhang` 的私密消息关键词 `ZERO_AGENT_SECRET_9912` 对 `@reader_zero` 全局检索返回 `counts.total === 0` |
| 没有为主题、角色或动画添加必经步骤；关闭动效不损失功能 | **PASS (`E1`)** | Test #6 验证 `toggle-minimalist-mode-btn` 与 `prefers-reduced-motion: reduce` 完整保留聊天/收藏/检索/任务停止控制 |
| 明确区分本地点击发送中、已送达服务器、执行中、待拍板、已请求停止待确认、已交付待验收与已验收 | **PASS (`E1`)** | Test #3 验证 `resolveMessageDeliveryStatus` 与 `resolveTaskStageBadge` 全阶段枚举与文案 |

---

## 4. 交互延迟说明（诚实标注探索目标与测量范围）

- 指南 §5.4 提出的“本地点击反馈 `p95 ≤ 100 ms`、缓存会话切换 `p95 ≤ 200 ms`”属于**内部工程探索目标，非已达成的对外 SLA**。
- 本次测试中，本地乐观气泡写入内存状态与 `sessionStorage` 读写在单帧同步路径内完成（Node/Vitest 纯逻辑路径 < 2 ms），全栈内存 SQLite 检索与收藏端到端耗时在 71 ms 套件内完成；**真实浏览器低性能手机/弱网设备上的端到端渲染 p50/p95 尚未采样**，留待 `BC11` 性能基线与真机实测补充。

---

## 5. `E3` 真实外部用户内容观察记录（当前状态：`not_performed / blocked`）

| 字段 | 当前状态 |
|---|---|
| 观察状态 | **`not_performed`（外部阻塞：缺少经同意的真实外部读者参与者）** |
| 阻塞说明 | 遵循指南 §1 与 §4.2，未获外部联系与观察授权前不主动联系用户，也不以内部自测冒充真实用户观察。 |
| 计划观察指标（获授权后填写） | 参与者匿名编号、同意范围、无指导完成“打开内容→阅读→收藏→搜索找回→返回原会话”人数（分子/分母）、求助次数、放弃原因与恢复时间。 |
| 影响判断 | 依据 Backlog `early_observation_rule`，`E3` 未完成**不阻塞**本地 `E1` 工程实现与后续可控单 Agent 验证，但在补齐 `E3` 前不得宣称“真实用户已验证内容路径”。 |
