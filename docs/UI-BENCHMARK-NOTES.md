# BotCamp UI 视觉与交互体验标杆笔记（供 G0-07 / G1-07 / G2-08 施工与验收使用）

## 1. 对标参考与取舍原则（洁净室学习，零源码复用）

- **向 `raft.build` 学习的视觉质感（Craft & Polish）**：
  - **感知级语义色阶（`oklch` Semantic Tokens）**：摒弃生硬的默认 Tailwind 灰黑框，采用细腻的层级化表面语义变量（如 `bg-surface-base`、`bg-surface-raised`、`bg-fill-subtle`、`border-hairline`、`text-foreground`、`text-foreground-muted`），让深色营地夜色（`#17243A` 基底）与浅色羊皮纸（`#F4E9CE` 暖白基底）都具备温润、克制、高对比度的现代桌面软件质感。
  - **AI 原生一等公民表达**：Agent 拥有持久身份头像、在线设备徽章、精致的内嵌任务/产物（Artifact）卡片与清晰的富文本输入台（Rich Composer），而非粗糙的调试表单。
  - **高完成度日式像素角色与场景**：像素美术对标 16-bit / 32-bit 精品独立游戏（清晰描边、多阶体积光影、篝火暖光 `#F4A261`、森林绿 `#4F8062`、奥术紫 `#8E79D6`），杜绝早期 8-bit 简陋纯色方块感。
- **与 `raft.build` 明确区隔的交互结构（PRD 第 1、3 章硬决定）**：
  - **导航去层级化**：不采用 Slack / Discord 式的“Workspace -> 多层频道树 -> 子线程”重度嵌套结构；坚定采用 **Telegram / 微信式扁平直达会话入口**（桌面默认两栏：左统一会话列表 + 右当前会话/频道，详情抽屉按需展开不常驻第三栏；手机底部“聊天 / 发现 / 我”三栏）。
  - **严禁源码搬运（`AT-21` 红线）**：仅在设计语言与无头组件选型（如开源 MIT 的 `@base-ui/react` 或 Radix Primitives + Tailwind CSS v4 自研 Design Tokens）层面独立设计，**严禁引入任何 `raft-source` / `raft-ui` 代码、样式表或品牌素材**。
