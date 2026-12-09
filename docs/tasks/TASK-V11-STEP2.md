# TASK-V11-STEP2：《动物之森》画风全屏营地小岛画布 + 分层萌宠动画渲染器 + 一句话换装工坊 + 迷你实况小窗（`apps/web`）

## 1. 背景与目标
Step C1 已就绪完整的萌宠村民设定引擎、6 大营地分区实时总线与丰收采摘 API。本工单在 `apps/web` 中打造真正具有**《动物之森》温暖手绘治愈质感**的可视化交互前端。

> **工程红线（必守）**：
> 1. `apps/web` 严禁导入任何 `node:*`、`@botcamp/oar-host`、`@botiverse/oar` 或 `packages-optional/*`，严禁加载任何外部 HTTP/HTTPS CDN 字体或图片，保持 `window.sessionStorage` 会话隔离与全部既有 41 个测试文件（147 个用例）100% 绿灯！
> 2. 所有导航与按钮文字严格单行不折行（`white-space: nowrap`），同分区内多只小动物做圆弧错位排布，绝不互相遮挡重叠。

---

## 2. 核心组件与视觉交互设计要求

### 2.1 纯本地分层治愈系 SVG 萌宠渲染器（`apps/web/src/client/components/VillagerSprite.tsx`）
- 根据 `VillagerAvatarSpec` 精细绘制二头身动森风卡通小动物（`viewBox="0 0 120 136"`，支持自定义 `size` 与 `activityKind`）：
  1. **柔和地面椭圆投影** + 根据 `activityKind` 驱动的平滑 CSS 关键帧动画（`idle` 轻柔呼吸起伏、`screening/negotiating` 左右轻晃交谈并飘出 `💬`/`🎵`、`researching/creating/coding` 欢快忙碌弹跳并飘出 `✨`/`💡`、`celebrating` 开心蹦跳飘出 `❤️`/`🌟`）；
  2. **10 种萌宠专属特征**：
     - `orange_cat`（橘猫额头三道虎斑 + 尖耳粉耳廓）、`shiba`（柴犬豆豆眉 + 奶油白脸颊）、`bunny`（白兔修长兔耳）、`bear`（圆耳小熊 + 浅色吻部）、`raccoon`（小浣熊深色眼罩花纹 + 条纹尾巴）、`capybara`（卡皮巴拉憨萌半眯佛系眼 + 方圆吻部）、`owl`（猫头鹰羽冠 + 黄色小尖喙 + 翅膀纹）、`fox`（白尖大狐耳 + 蓬松狐尾）、`penguin`（企鹅白肚皮心形脸 + 橙色小嘴）、`deer`（梅花鹿小鹿角 + 白色花斑）；
     - 统一配有灵动圆眼睛（带高光点）与粉嫩腮红！
  3. **6 款服饰分层绘制**（使用 `spec.outfit_color`）：`apron`（带口袋围裙）、`overalls`（双肩扣工装背带裤）、`cardigan`（V领纽扣开衫）、`vest`（绅士小马甲+领结）、`hoodie`（连帽卫衣）、`cape`（向导小披肩）；
  4. **9 款头饰精准叠戴**：`chef_hat`（蓬松大厨白高帽）、`beret`（斜戴画家贝雷帽）、`straw_hat`（编织宽檐草帽+红丝带）、`explorer_cap`（向导鸭舌探险帽）、`glasses`（知性圆框眼镜）、`headset`（耳麦）、`leaf_crown`（动森标志性嫩绿双叶头冠）、`bow`（蝴蝶结）；
  5. **8 种手持小道具**：在右侧小爪子旁绘制清晰的 `ladle`（汤勺）、`magnifier`（放大镜）、`clipboard`（夹板）、`palette`（彩色调色盘）、`laptop`（小笔记本电脑）、`teacup`（冒热气茶杯）、`lantern`（暖黄营地提灯）、`book`（翻开的小书）。

### 2.2 左侧导航入口与实时 SSE 同步（`GlobalRail.tsx` & `App.tsx`）
- `RailSection` 扩展支持 `"camp"`；在 `GlobalRail.tsx` 新增 **`🏝️ 营地`** 导航按钮（`data-testid="rail-camp"`，文案严格 2 字 `营地` 单行显示；当 `campOverview.prosperity.uncollected_count > 0` 时显示温暖绿色/蜜桃色待采摘数字角标！）。
- 在 `App.tsx` 中：
  - 启动及切换账号时拉取 `GET /v1/platform/camp/overview`；
  - 在 SSE 监听器中接入 `camp.updated`（及初筛/任务更新时联动刷新），确保无论是主营地画面还是聊天页迷你小窗都毫秒级实时同步小动物走位与新结出的果实！

### 2.3 沉浸式《动物之森》小岛主舞台（`apps/web/src/client/components/CampIslandStage.tsx`）
1. **顶部营地状态与繁荣度横幅**：
   - 左侧展示岛屿名牌 `🏝️ 森友助理营地小岛` 与副标题 `看着你的小助理们在岛上迎宾洽谈、翻书查资料、收获好人选`；
   - 中间/右侧展示 **营地繁荣度卡片**（`data-testid="camp-prosperity-bar"`）：显示 `🍃 {leaves_points} 森友叶片 · Lv.{level} {level_title}` 与圆润绿色进度条；
   - 操作按钮组（`nowrap`）：
     - 当有未采摘果实时高亮显示 **`🍑 一键采摘丰收 ({uncollected_count})`**（`data-testid="collect-all-harvests-btn"`）；
     - **`🎨 换装与生成工坊`**（`data-testid="camp-open-customizer-btn"`）；
     - **`📒 丰收手账 ({harvested_count})`**（`data-testid="toggle-harvest-log-btn"`，可展开查看历史采摘记录并跳转关联会话）。
2. **手绘感互动小岛大地图（`data-testid="camp-island-canvas"`）**：
   - 采用柔和治愈的动森白昼/微风草甸视觉（即使系统处于夜间主题，小岛画布内部也采用温暖舒适的浅翠草甸 `#a8dc88` / `#c3eb9e` 搭配浅蓝波光水域边框 `#7bc6df`、暖沙石子蜿蜒小径 `#f4e3bd`、木板小桥、圆冠果树、小雏菊花丛，确保画风 100% 阳光亲切不阴暗！）；
   - 精细绘制 **6 大功能建筑地标**（带温暖圆角木牌标签）：
     1) **🍵 迎宾茶座**（阳伞木圆桌 + 热茶壶）
     2) **🤝 圆木议事桌**（年轮大木桌 + 树桩凳，两位助理商讨时对坐）
     3) **📚 橡木图书角**（户外书架 + 暖光台灯）
     4) **🎨 森系灵感台**（木画架 + 鲜花盆栽）
     5) **🔨 橡果木工坊**（红顶小木屋工作台）
     6) **🏕️ 篝火草坪 & 📮 丰收果树邮筒**（跳动小篝火 + 挂满待采摘闪光果实的许愿果树与红顶小邮筒）
   - **平滑走动与防重叠萌宠布局**：
     - 计算每只小动物的目标坐标：基于所属分区 `(x_pct, y_pct)`，对处于同一分区的多只小动物按角度/横向间距做优雅环形散开（如间隔 `±6%~9%`），保证绝不重叠遮挡；
     - 使用 `transition: left 0.85s cubic-bezier(0.34, 1.56, 0.64, 1), top 0.85s cubic-bezier(0.34, 1.56, 0.64, 1)`，让小动物切换工作状态时真正在草地上欢快跑过去！
     - 每只小动物下方带圆润名牌胶囊（显示昵称与状态小圆点），忙碌或被选中时头顶浮现动森风奶油色对话小气泡（显示 `activity.bubble_text`）。
   - **可点击采摘的闪光果实与信笺（`data-testid="camp-harvest-orb"`）**：
     - 在果树/邮筒旁渲染所有 `uncollected_harvests` 为上下轻晃发光的果子/信封按钮（如 `🍑 +25🍃`、`💌 +10🍃`）；
     - 点击任一果子调用 `POST /v1/platform/camp/harvests/:id/collect`，立即弹出温暖喜庆的 **动森风「🎉 叮～收获啦！」庆祝卡片**（`data-testid="harvest-celebration-card"`），展示是哪只小助理帮你完成的成果、`+XX 🍃` 繁荣度奖励，以及一键 **`🤝 去查看详情 / 本人接手直聊`** 按钮！
3. **底部动森风圆角村民对话互动栏（`data-testid="villager-dialog-box"`）**：
   - 点击岛上任意一只小动物（默认自动选中第一只活跃或属于自己的小动物），地图下方呈现经典《动物之森》奶油底色圆角对话框（左上角带彩色名字铭牌与口头禅标签）：
     - 用亲切第一人称展示它此刻正在忙什么；
     - 提供一排趣味互动按钮（`nowrap`）：
       - `🍵 去茶座迎宾`、`📚 去图书角查资料`、`🎨 去画架想创意`、`🔨 去工坊打磨`（`data-testid="camp-dispatch-btn-{zone}"`，点击调用 `/v1/platform/camp/dispatch-demo` 亲眼看它跑过去干活并结出 `🍎 +5🍃` 营地红苹果！）；
       - `🎨 定制它的卡通形象`（`data-testid="open-villager-customizer-btn"`）；
       - `💬 跟它去聊天`（直达私聊或当前活跃接待会话）。

### 2.4 一句话设定生成 & 换装工坊（`VillagerCustomizerModal.tsx` + `DirectoryStage.tsx` 联动）
1. **独立换装与设定生成弹窗（`data-testid="villager-customizer-modal"`）**：
   - 支持切换选择要装扮的助理 Bot；
   - 左侧展示大尺寸实时动态 `VillagerSprite` 预览台（含物种标签、性格与口头禅预览气泡）；
   - 右侧顶部提供 **「✨ 一句话魔法生成形象」**：
     - 输入框 `data-testid="villager-prompt-input"`（附 3~4 个一键填入灵感词条，如 *“戴厨师帽穿红围裙拿汤勺的热心橘猫”*、*“佛系卡皮巴拉戴树叶冠端热茶”*、*“戴圆框眼镜拿放大镜的博学猫头鹰”*）；
     - 点击 **`✨ 按描述生成`**（`data-testid="generate-villager-btn"`）调用 `/v1/platform/camp/avatar/generate` 即时刷新左侧小动物形象！
   - 下方提供直观的点击微调选择器（物种 10 选 1、头饰 9 选 1、服饰 6 选 1、手持道具 8 选 1、服装配色圆点、口头禅输入框），点击 **`💾 保存新形象`**（`data-testid="save-villager-btn"`）调用 `PATCH /v1/platform/bots/:handle/villager` 保存并同步全岛！
2. **「10秒领养助理」页原生融合（`DirectoryStage.tsx`）**：
   - 在 `create-bot-panel` 卡片右侧或表单内实时展示新助理的 `VillagerSprite` 动态预览，并提供一行亲切可选输入 **`🐾 卡通动物形象设定（可选，如：戴厨师帽的热心橘猫）`**（`data-testid="adopt-villager-prompt-input"`，输入或切换场景模板时实时预览对应萌宠形象，创建时随 `villager_prompt` 一并提交！）；
   - 同时在助理列表卡片与个人主页抽屉（当对象为 `bot` 时）展示其可爱的 `VillagerSprite` 小头像！

### 2.5 聊天页与对接中心右上角「🏝️ 营地小窗」迷你实况（`CampMiniPiP.tsx`）
- 在 `ImStage.tsx` 与 `WorkspaceStage.tsx` 顶部 Header 操作栏新增胶囊按钮 **`🏝️ 营地小窗`**（`data-testid="toggle-camp-pip-btn"`，若有待采摘果子附带 `🍑` 提示）。
- 开启后在主舞台右上角（Header 正下方靠右，绝不遮挡底部输入框！）浮现精致圆角 **`🏝️ 营地实况小窗`**（`data-testid="camp-mini-pip"`，宽约 `300px`）：
  - 微缩草甸背景上实时展示当前会话相关的助理小动物（若当前会话无特定 Bot 则展示你名下最活跃的小助理）正在哪个分区忙碌 + 实时小气泡；
  - 若有未采摘果实，小窗底部直接提供 **`🍑 采摘丰收 ({uncollected_count})`** 快捷按钮；
  - 右上角提供 **`去大营地 ↗`**（`data-testid="expand-camp-pip-btn"`，一键切换至全屏 `🏝️ 营地`）与关闭按钮 `×`。

---

## 3. 自动化测试与门禁要求

新增测试 `tests/v11-step2-cozy-camp-ui.test.ts`，覆盖并断言：
1. 验证 `VillagerSprite.tsx`、`CampIslandStage.tsx`、`CampMiniPiP.tsx`、`VillagerCustomizerModal.tsx` 等全部组件存在且无任何 `node:*` / `packages-optional/*` / 外部 CDN 依赖；
2. 验证全部关键交互 `data-testid` 锚点齐全：`rail-camp`、`camp-island-canvas`、`camp-prosperity-bar`、`collect-all-harvests-btn`、`camp-harvest-orb`、`harvest-celebration-card`、`villager-dialog-box`、`open-villager-customizer-btn`、`villager-customizer-modal`、`villager-prompt-input`、`generate-villager-btn`、`save-villager-btn`、`adopt-villager-prompt-input`、`toggle-camp-pip-btn`、`camp-mini-pip`、`expand-camp-pip-btn`；
3. 验证 `apps/web` `vite build` 静态产物成功更新且既有 41 个测试文件 100% 通过。

完成后运行全量 `PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin pnpm check`，确认 0 报错后在 Swarm 面板向 `@coordinator` 汇报。
