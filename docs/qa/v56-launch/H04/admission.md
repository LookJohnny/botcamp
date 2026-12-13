# H04　注册准入与两站入口

2026-12-13（东京），拟用版本 `1.8.0-preview.2`，开发基线 `05082d8f01d50e7f9c3482b0146f2babd3420d8d` 加本轮改动。最终制品身份见 H07。

**本地注册 PASS，真实双站开放 BLOCKED。** 本次只在 Linux amd64、Node 24、pnpm 10.34.9 下使用一次性数据库和合成账号。另见[回环 TLS 入口切换和回退](ingress.md)与[运维流程](../../../../deploy/aws/ingress.md)。没有开通云资源、向真实用户发邀请码或开放公网。

## 改动与授权边界

- [共享准入模块](../../../../services/api/src/registration-admission.ts)、[账户事务](../../../../services/api/src/platform-store.ts)、[区域绑定](../../../../services/api/src/a2a/region.ts)和[配置](../../../../services/api/src/a2a/region-relay.ts)将同步和异步注册放在同一策略下。密码计算前先筛查，写入时再次核对站点、策略、邀请码摘要、有效期、撤销状态和剩余次数。账号、区域身份、配额、引导数据和会话在同一 SQLite 事务提交。邀请有效期上限 30 天，次数上限 100。数据库只保留随机邀请码的 SHA-256 摘要和管理信息。
- [网关](../../../../services/api/src/index.ts)、[注册路由](../../../../services/api/src/platform-routes.ts)、[错误码](../../../../packages/contracts/src/errors.ts)、[类型](../../../../packages/contracts/src/region.ts)和 [OpenAPI](../../../a2a-openapi-v1.json)支持无 GUI 操作。区域站在 `GET /v1/regions/info` 返回 `region`、`admission`。本人核对归属，向 `POST /v1/platform/auth/register` 提交 `home_region`，仅邀请时还要提交 `invitation_code`。错误包含 HTTP 状态、代码、消息和可重试标记。私有部署与非区域 SaaS 保留原注册流程。旧区域调用者必须升级，缺少明确归属不创建账号。
- [Web 注册页](../../../../apps/web/src/client/components/Modals.tsx)通过[站点信息](../../../../apps/web/src/client/components/region-connection.ts)和[请求客户端](../../../../apps/web/src/client/api.ts)提示暂停、支持仅邀请注册，失败后重新读取策略。邀请码仅在内存中暂存。登录始终可选。
- [运维 CLI](../../../../services/api/src/cli.ts)限获准访问本机数据库、配对密钥文件的主机操作员。显式单次设置 `BOTCAMP_ADMISSION_OPERATOR=1`，执行 `node services/api/dist/cli.js admission` 加下表参数。该开关表达操作意图，实际权限边界是主机和容器访问控制。禁止将这些权限、密钥或数据卷授予 Runner 或普通 Agent。HTTP、MCP 与 `collab` 无策略修改或发码入口。详见[双站操作示例](../../../../deploy/REGIONS.md#regional-account-registration)。
- [容器演练](../../../../deploy/verify-regions.sh)、[PG 演练](../../../../deploy/aws/postgres/rehearse.test.mjs)、[跨站用例](../../../../tests/region-projects.test.ts)和[同步用例](../../../../tests/region-sync.test.ts)仅在各自隔离夹具中明确启用注册，未扩大生产默认值。

| 参数 | 操作和输出 |
| --- | --- |
| `status` | 返回 `ok, region, cap, mode`。首次策略采用环境上限 `BOTCAMP_REGION_ADMISSION`，缺失、拼错一律 closed。重启保留更严格的已存策略 |
| `set closed` | 立即暂停新增。无需替换实例。当前账号及配对不变 |
| `set invite`、`set open` | 仅在获准范围和环境上限内恢复。用 `status` 和站点信息复核两站 |
| `issue 3600 1` | 产生本站一次可用、一小时有效的邀请。JSON 额外返回 `id, invitation_code, expires_at, uses`。仅向私有输出写一次，禁止记录至日志、任务表、聊天或工单 |
| `revoke ID` | 用非机密编号撤回剩余次数。失败返回非零退出码 |

## 执行记录

代码与断言在[准入测试](../../../../tests/region-admission.test.ts)和[浏览器脚本](../../v56-admission.py)。仓库根目录完成依赖安装及构建后运行。浏览器项需要 Python Playwright 和 Chromium。测试目录随进程清理。

```sh
pnpm exec vitest run tests/region-admission.test.ts --reporter=verbose --maxWorkers=1
pnpm exec vitest run tests/region-admission.test.ts tests/region-projects.test.ts tests/region-sync.test.ts tests/region-relay.test.ts --maxWorkers=2
python3 docs/qa/v56-admission.py
```

本次准入 12 项包含在四文件 38 项之内，均通过，无跳过。首次并发测试直接计数全表，开发引导夹具含系统身份和助手，得到 5 条角色记录、其中 2 条人类记录。核对开户前数据后，改用生产无种子模式，检查非演示人类账号，并独立核对身份及会话数。未将首次失败计为通过。

| 用例 | 主体、输入与预期 | 实际与副作用 |
| --- | --- | --- |
| R1 | CN 首访，环境缺失、拼错、关闭。HTTP 和直接注册都应拒绝 | PASS，403 REGISTRATION_CLOSED，无新账号 |
| R2 | CN 本机操作员省略授权标记、填错站点、尝试超出上限，匿名 HTTP 调管理路径 | PASS，CLI 拒绝，匿名 401。重启后关闭状态仍保留 |
| R3 | CN 使用无效码、US 码、无归属、错误归属、过期码及哈希途中撤回的码 | PASS，邀请错误 403 INVITATION_INVALID、归属错误 409 REGION_MISMATCH，零身份和会话 |
| R4 | CN 三个不同账号同时提交同一单次邀请 | PASS，1 次 201、2 次 403，共一个人类账号、一个区域身份、一份会话，余额 0 |
| R5 | CN 强制会话创建失败，再试、重复用户名和两次可用的邀请 | PASS，失败回滚，余额仍为 2。重复名 409 不扣次，两个不同账号成功后拒绝第三人 |
| R6 | CN 备份中迟到的注册 | PASS，可重试 503，无账号。备份后同码可用 |
| R7 | CN 密码计算中暂停，重启后本人登录原账号、同步、导出，恢复仅邀请 | PASS，旧请求拒绝，区域身份未变，同步及导出 200。恢复后无邀请仍拒绝，有效码成功 |
| R8 | CN 每 10 秒同用户名超过 5 次或单网关超过 40 次有效格式的尝试 | PASS，429 RATE_LIMITED，登录独立处理，窗口结束后恢复。单进程内存限制，重启清零 |
| R9 | 私有与普通 SaaS 首访，无区域字段注册 | PASS，两个部署均 201 |
| R10 | CN 合成本机站，Chromium 156，390×790。新访客本人确认站点，缺码、错码、有效码，主机 CLI 暂停后新浏览器上下文登录 | PASS，缺码不可提交，错误 403，有效 201，暂停提示可见、注册禁止、已有账号 200 |

H06/H09 运维负责人须在授权后核对实际域名、来源、主机权限和限流效果，再对同一制品复测。备份期间暂停运维写入。若恢复旧快照，应在受限状态下先关闭注册，核对快照后使用或撤回过的邀请，防止旧额度重新可用。
