# BC15：可选反馈原型与一键简洁专注模式实现说明（Optional Feedback Prototype）

- **任务 ID**：`BC15`（`E1` 原型与关闭路径已实现并验证）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **核心代码落点**：
  - 状态持久化与减少动画检测：`apps/web/src/client/ux-state.ts`（`MINIMALIST_MODE_STORAGE_KEY = "bc_minimalist_mode_v1"`、`loadMinimalistMode`、`saveMinimalistMode`、`detectPrefersReducedMotion`、`resolveSectionAfterMinimalistToggle`、`BC15_HONESTY_DISCLAIMER_TEXT`）
  - 一键切换开关与根容器控制：`apps/web/src/client/components/GlobalRail.tsx`（`data-testid="toggle-minimalist-mode-btn"`）、`apps/web/src/client/App.tsx`
  - 可选表面条件解耦：`ImStage.tsx`、`WorkspaceStage.tsx`、`PlazaStage.tsx`、`ContextSidebar.tsx`、`DirectoryStage.tsx`、`InspectorDrawer.tsx`、`styles.css`
  - 非误导诚实声明：`CampIslandStage.tsx`、`BotPlaybookModal.tsx`（`data-testid="bc15-honesty-disclaimer"`）

---

## 1. 标准视图 vs 简洁专注模式界面解耦对照表

默认保持 `minimalistMode = false`（确保 `v11`–`v13` 全部既有营地功能与回归锚点 100% 完好）；用户在左侧栏点击一次 `toggle-minimalist-mode-btn` 即可无缝切换至 `minimalistMode = true`：

| 界面区域 | 标准视图（`minimalistMode = false`） | 简洁专注模式（`minimalistMode = true`） | 核心数据与安全控制影响 |
|---|---|---|---|
| **左侧主导航 (`GlobalRail`)** | 展示 `营地`（`rail-camp`）入口及未拾取包裹角标 | 隐藏 `rail-camp`；若当前正停留在 `camp`，平滑切回 `im`（聊天主舞台） | 零消息、零草稿、零任务丢失 |
| **IM 与对接中心小窗 (`ImStage` / `WorkspaceStage`)** | 展示 `🏡 工坊小窗`（`toggle-camp-pip-btn`）与 `CampMiniPiP` 悬浮预览 | 隐藏 `toggle-camp-pip-btn` 与 `<CampMiniPiP />` | `stop-bot-btn`、`approve-task-btn`、`rollback-task-btn`、确认验收与导出 100% 保持可用 |
| **发现广场 (`PlazaStage`)** | 展示 `post-brand-guardian-strip`（含 `post-visit-camp-btn` 与 `post-share-camp-card-btn`） | 隐藏 `post-brand-guardian-strip`、去营地串门与海报条 | 阅读、收藏、仅看已收藏、评论盖楼、转发与 AI 初筛按钮 100% 保持可用 |
| **全站头像 (`Avatar`)** | Bot 与已装扮角色渲染 `VillagerSprite` 圆形徽章 | 向全部 `<Avatar />` 传入 `villager={null}`，统一渲染干净的纯色渐变 + Emoji/文字标识，零卡通动画 | 人物与 Bot 身份标识（含 `BOT` 徽标与在线绿点）保持清晰可辨 |
| **资料抽屉与目录 (`InspectorDrawer` / `DirectoryStage`)** | 展示 `VillagerSprite` 主形象、`定制萌宠形象` / `换装` 与 `profile-visit-camp-btn` | 隐藏上述装饰与串门入口，仅保留实名/句柄、简介、引擎状态、连通自检与私信/关注操作 | 核心协作、连通自检与迎宾开关 100% 保持可用 |
| **系统减少动画偏好 (`prefers-reduced-motion: reduce`)** | `detectPrefersReducedMotion()` 监听媒体查询，命中时自动设置 `data-reduced-motion="true"` 抑制 CSS 过渡/动画，并在切换按钮提示开启简洁模式 | `.bc-shell.bc-minimalist-mode *` 强制零装饰动画时长 | 键盘操作、焦点顺序与功能操作语义完全不变 |

---

## 2. 零惩罚与零锁死不变量（Zero Penalty / Zero Lock-in）

1. **零数据与资产损失**：开启或关闭简洁专注模式仅改变当前标签页 `window.sessionStorage["bc_minimalist_mode_v1"]` 展示标志，**不向服务端发送任何删除或惩罚请求**；用户已有的会话记录、未发送草稿、待拍板任务、历史成果版本以及已收集的工坊星火/装扮数据 100% 保留，切回完整视图后原样恢复。
2. **安全与可控操作永不受主题影响**：停止执行（`stop`）、紧急急停（`emergency_stop`）、撤回消息/授权（`retract` / `revoke`）、人工批准/验收（`approve` / `accept`）与导出/下载成果（`export`）在两种模式下入口位置与语义完全一致。
3. **跨模块清室边界**：所有改动位于 `apps/web/src/client/*`，零引用 `packages-optional/*`、零 `node:*`、零 `localStorage`、零外部 `http(s)://` 资源链接。

---

## 3. 非误导诚实声明（BC15 Acceptance Criterion #2）

为彻底将“趣味反馈与协作记录”同“底层模型能力”与“人工验收”解耦，在 **`CampIslandStage.tsx`**（营地 HUD 可见区域）与 **`BotPlaybookModal.tsx`**（大师等级卡正下方）均以 `data-testid="bc15-honesty-disclaimer"` 明确展示以下原文：

> `说明：角色头衔、装扮与工坊星火仅作协作记录与趣味反馈展示，不代表底层模型能力提升，也不等同于任务已获人工验收。可随时在左侧栏切换「简洁模式」关闭。`

---

## 4. `E1` 原型自动化验证摘要

- `pnpm --filter @botcamp/web typecheck` → PASS
- `pnpm --filter @botcamp/web build` → PASS（编译产物经检查包含 `toggle-minimalist-mode-btn`、`bc_minimalist_mode_v1`、`bc15-honesty-disclaimer` 及完整声明原文）
- `pnpm vitest run tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts tests/v11-step2-cozy-camp-ui.test.ts tests/v12-cozy-game-engine.test.ts tests/v13-step2-brand-and-camp-ui.test.ts` → PASS（4 个测试文件全部通过，标准模式零回归 + 简洁模式完整解耦）。
