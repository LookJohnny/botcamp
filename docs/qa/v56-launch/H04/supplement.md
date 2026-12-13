# H04 · 站点信息刷新与账号切换补测

2026-12-13（东京），Linux amd64，Node 24.22.3、pnpm 10.34.9、Python Playwright 与 Chromium 156.0.8078.79。复现基线为 `4430767dbdc799515638cbef5030fbd98db7eb95` 的 Web 源码，对应此前 `1.8.0-preview.2`。修复后的开发构建主脚本 SHA-256 为 `9ac8b0e603091b449f913313082fbe21fbd502cc53344fda9c5fc273d2ade353`。最终候选由 H07 另行冻结核验。本页保留[首次验收](admission.md)之外发现的问题。

只用本机随机端口、临时 SQLite 和合成 CN 账号。账号切换在同一浏览器页完成。共享服务实际执行登录和注册，部分站点信息响应由浏览器测试脚本控制。权限仅限测试库，运维 CLI 只修改当次准入策略。结束后清理临时资料。无真实用户、外部模型或公网操作。

| 用例与预期 | 原例 | 修复后实测 |
| --- | --- | --- |
| R11 · 信息未返回前不允许提交 | Chromium 1320×900，填好注册表单，点击刷新或重新选择注册，延迟站点信息 450 ms。三种策略均短暂启用按钮，发出的 POST 缺少归属字段。关闭时服务端返回 403，邀请与开放时均为 409。无账号创建 | PASS。三次等待期间按钮均禁用，零注册请求。恢复后按真实策略显示。TS 另测联网触发新读取后，迟到的旧响应不能重开注册 |
| R12 · 非法策略应允许重试并保留登录 | 模拟 200 缺策略、未知策略及空对象均启用注册且无提示。404 也启用，503 正确禁用 | PASS。上述三种 200、404、503 均禁用并提供重新核对按钮。390×790 浏览器表单等待后返回残缺策略，重试读取真实邀请模式成功。明确返回 `{"region":null}` 时仍可注册 |
| R13 · 同页登录另一账号不应保留上个账号的注册输入 | 合成账号 A 填注册草稿，改用已有账号 B 登录，再打开注册。用户名、昵称、简介可见，密码框非空，邀请码已清空。无草稿提交 | PASS。相同步骤下五个字段均为空。另测匿名访客在暂停时填写草稿，登录后切到桌面视口重开表单，字段为空 |
| R14 · 反向切换也要清理 | 用户 B 留下登录草稿，改为注册新账号成功，打开登录框后旧用户名与密码框仍非空 | PASS。两项均为空。正常登录成功后两项也均为空。只检查字段是否有内容，未记录密码 |

## 修复与复测

[站点信息读取](../../../../apps/web/src/client/components/region-connection.ts)区分核对中、已确认与读取失败，拒绝迟到响应。只有明确的非区域响应或完整的区域与策略组合可以继续。[注册弹窗](../../../../apps/web/src/client/components/Modals.tsx)提供加载、重试、暂停及登录提示。[应用入口](../../../../apps/web/src/client/App.tsx)按服务地址与账号重建弹窗，避免保留前一个人的输入。首次修复试验发现弹窗与另一组件重复使用 React key，挂载测试及真实浏览器均失败。加独立前缀后重跑以下检查。

```bash
pnpm --filter @botcamp/web typecheck
pnpm --filter @botcamp/web build
pnpm exec eslint apps/web/src/client/App.tsx apps/web/src/client/components/Modals.tsx apps/web/src/client/components/region-connection.ts apps/web/tests/v55-opportunities.test.ts
pnpm exec vitest run apps/web/tests/ --maxWorkers=2
python3 docs/qa/v56-admission.py
```

Web 构建、类型与 lint 通过，Vite 保留大文件告警。[挂载测试](../../../../apps/web/tests/v55-opportunities.test.ts)新增 7 项，Web 共 5 文件 79 项通过，0 失败、0 跳过。[浏览器脚本](../../v56-admission.py)要求已构建 API、系统 Chromium 和 Python Playwright，含延迟、残缺响应、重试、邀请、暂停与跨账号草稿检查，连续 3 次通过。表中额外组合以相同步骤独立检查。无 `/v1/regions/info` 接口的旧服务器仍可登录，使用新客户端注册需要服务器实现该接口。正式域名、真实设备及新候选验收仍交 H07/H09/H11。
