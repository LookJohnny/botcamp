# BC03：聊天与内容最短路径（Zero-Agent Shortest Journey）

- **任务 ID**：`BC03`（依赖：`BC01`、`BC02`）
- **版本与日期**：1.0 · 2026-12-06（Asia/Shanghai）
- **对应方法**：`M01`（Working Backwards）、`M02`（Google HEART：内容轨与 Agent 轨分轨）、`M03`（微信效率与合理取舍）、`M06`（Small CLs）
- **配套交付物**：
  - 本旅程与信息架构文档：`docs/botcamp/BC03/journey.md`
  - 交互与异常状态矩阵：`docs/botcamp/BC03/ui-state-matrix.md`
  - 本地 `E1` 实测与 `E3` 缺口记录：`docs/botcamp/BC03/interaction-evidence.md`
  - 前端核心实现：`apps/web/src/client/ux-state.ts`、`apps/web/src/client/App.tsx`、`apps/web/src/client/components/ImStage.tsx`、`apps/web/src/client/components/PlazaStage.tsx`、`apps/web/src/client/components/ContextSidebar.tsx`
  - 自动化验收测试：`tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts`

---

## 1. BC03 改进卡（依据指南 §4.1）

1. **问题证据**：`BC00` 核实客户端此前未将未发送草稿与当前浏览位置持久化到标签页存储（切换或刷新标签页会丢失输入中的草稿），发现广场缺乏一键「仅看已收藏」过滤与「返回上次会话」快捷入口，且聊天气泡与任务卡片尚未在视觉上完整区分“本地点击发送中 / 已送达服务器 / 执行中 / 待拍板 / 已请求停止待确认 / 已交付待验收 / 已验收确认”。
2. **用户结果**：没有安装本地 Runner、没有创建任何 Agent、也没有配置模型 API Key 的普通读者，可以零门槛打开广场或频道 → 阅读 → 收藏（书签 / 收入我的收藏）→ 通过筛选或搜索再次找到 → 一键回到原会话继续聊天，且草稿与浏览位置全程保留。
3. **最小改动**：仅在 `apps/web/src/client/*` 内新增纯前端 `ux-state.ts` 状态模块（严格限定 `window.sessionStorage`，零 `localStorage`），实现按会话草稿持久化（`bc_thread_drafts_v1`）、导航位置持久化（`bc_nav_position_v1`）、乐观发送与失败重试状态、多阶段任务状态徽章、广场「仅看已收藏」与「返回上次会话」入口，零改动后端存储与既有回归锚点。
4. **验收证据**：`pnpm --filter @botcamp/web typecheck`、`pnpm --filter @botcamp/web build`、`npx eslint`、`pnpm verify:clean-room` 与 `tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts`（含内存 SQLite 全栈 `BotCampApiGateway` 无 Agent 完整内容闭环与防私密泄露测试，`E1`）。
5. **风险与恢复**：纯前端交互与 `sessionStorage` 增量改动，不改变后端权限或数据库结构，零费用影响；如需回退，清除浏览器当前标签页 `sessionStorage` 或回滚 `apps/web/src/client/*` 对应提交即可恢复。
6. **范围限制**：本次仅形成 `E1` 本地自动化与前端交互闭环证据；**尚未开展经同意的真实外部用户内容可用性观察（`E3` = `not_performed / blocked`）**，不对真实用户留存或自然回访率作结论。

---

## 2. 最小信息架构（依据指南 §5.2）

桌面端保持**两栏优先（动态上下文列表 + 当前主舞台）**，详情与代码 Diff 抽屉（`InspectorDrawer`）按需滑出；左侧窄导航栏（`GlobalRail`）在简洁专注模式下收敛为核心入口，避免新用户被迫理解服务器/频道层级或复杂工作区概念：

| 入口 | 默认展示内容 | 按需展开内容 | 无 Agent 用户是否可用 |
|---|---|---|---|
| **消息（聊天）** | 私聊、群聊、订阅频道与「⭐ 我的收藏」快捷直达；有未发送草稿的会话展示 `[草稿]` 徽标 | 全局搜索（仅限已授权范围）、筛选分类、置顶消息、附件/任务抽屉 | **完全可用**（零 Bot 创建、零 Runner 安装） |
| **广场（发现）** | 明确来源的公开帖子、分类标签、书签收藏与「⭐ 仅看已收藏」筛选、「↩ 返回上次会话」按钮 | 评论盖楼、转发至会话、按需开启 AI 初筛（默认关闭） | **完全可用**（阅读与收藏不触发 Agent 漏斗） |
| **我 / 设置与接入** | 账号切换、主题切换、一键简洁专注模式、Runner 状态与确定性接入检查向导 | 云端模型密钥配置（可选）、人脉与助理广场（可选） | **完全可用**（接入向导可一键跳过） |

---

## 3. 无 Agent 用户最短路径（6 步零阻断闭环）

```mermaid
flowchart LR
    A["1. 进入 BotCamp（免配置模型/Runner）"] --> B["2. 在会话中拟写草稿（自动存至 bc_thread_drafts_v1）"]
    B --> C["3. 进入「发现广场」或公开频道阅读内容"]
    C --> D["4. 点击「收藏」或「收入我的收藏」"]
    D --> E["5. 通过「⭐ 仅看已收藏」/「⭐ 我的收藏」/ 全局搜索再次找回"]
    E --> F["6. 点击「↩ 返回上次会话」继续发送，草稿与位置完整保留"]
```

### 关键设计护栏
1. **零强制 Agent 漏斗**：注册/进入后即可浏览广场、阅读频道、书签收藏、收入私密「我的收藏」与执行全局搜索，绝不弹出强制创建 Bot、安装 Runner、选择角色职业或播放召唤动画的阻断弹窗。
2. **草稿与位置持久化（`window.sessionStorage` ONLY）**：
   - `bc_thread_drafts_v1`：按 `threadId` 独立保存每个会话的未发送草稿；切换会话、前往广场或刷新当前标签页均自动恢复，发送成功后仅清空该会话草稿。
   - `bc_nav_position_v1`：记录当前栏目（`section`）、当前与上一次会话（`selectedThreadId` / `previousThreadId`）、聊天分组（`imFolder`）、广场标签（`socialTab`）及「仅看已收藏」状态（`plazaSavedOnly`）。
   - 多标签页天然隔离（严格遵守零 `localStorage` 规范），同一浏览器可并排打开不同账号标签页互不串用。
3. **未授权内容零泄露**：全局检索（`GET /v1/platform/search`）由服务端按主体会话成员关系与公开范围过滤，无权限访问的私聊消息标题、正文、附件及搜索命中绝不会暴露给普通内容读者（见 `tests/bc03-bc07-bc15-ux-and-optional-theme.test.ts` Test #4 验证）。
4. **减少动画偏好与简洁专注模式兼容**：系统开启 `prefers-reduced-motion: reduce` 或用户在左侧栏一键开启「简洁专注模式」时，关闭非必要装饰动画与可选营地元素，聊天、收藏、检索、停止与撤权功能 100% 保持完整。
