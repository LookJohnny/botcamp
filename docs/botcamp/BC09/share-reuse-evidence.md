# BC09：成果分享、模板复用与公共治理验证证据（Share, Reuse & Governance Evidence）

- **任务 ID**：`BC09`（成果分享与邀请协作 + 公共内容治理）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **运行环境**：macOS (Darwin)，Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，SQLite（`node:sqlite` `DatabaseSync`）
- **当前证据等级**：
  - **`E0`（分享策略、去凭证规则、治理边界与增长指标契约）**：已核实（见 `sharing-policy.md`、`growth-loop-metrics.md`）
  - **`E1`（本地 SQLite 隔离自动化测试：权限控制、即时撤销、模板脱敏、举报/屏蔽/审核/限流、私有检索隔离、分发预算守卫）**：**全部通过（6 / 6 BC09 专项用例绿灯）**
  - **`E3`（获授权真实外部用户的传播、邀请协作与模板复用观察）**：**未执行 / 外部阻塞（`blocked_external`，详见 §3）**

---

## 1. 实际执行的验证命令与输出摘要

```bash
# 1. API 严格 TypeScript 检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p services/api/tsconfig.json --noEmit

# 2. ESLint 严格静态检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx eslint services/api/src/bc-governance-shares.ts tests/bc08-bc09-handoff-and-governance.test.ts

# 3. BC08 + BC09 完整自动化测试套件
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc08-bc09-handoff-and-governance.test.ts

# 4. Clean-Room 合规校验
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm verify:clean-room
```

- **实测结果**：4 条命令均以退出码 `0` 通过；`tests/bc08-bc09-handoff-and-governance.test.ts` **10 / 10 用例全部绿灯**（其中 BC09 专项覆盖 Test #5–#10）。

---

## 2. BC09 隔离自动化验证矩阵（`E1`）

| 验收条目（对应 `BC09` 清单） | 复现用例（`tests/bc08-bc09-handoff-and-governance.test.ts`） | 实测观测结果 | 证据标签 |
|---|---|---|---|
| **禁止自动公开（No Auto-Publish）** | Test #1 & Test #5：尝试注册非私有产物、由 Bot 创建公开分享、或 `explicit_human_publish: false` 分享 | 全部拒绝并返回 **`403 AUTO_PUBLISH_FORBIDDEN`**；任务完成及人类验收后产物恒保持 `visibility: "private"` | `E1` 通过 |
| **受控范围与访客不可越权** | Test #5 & Test #10：创建 `invited_viewer`、`space_members`、`public_read` 三类分享；校验 SQLite 仅存 `share_token_sha256`；受邀访客尝试 `view`、`comment` 及 4 类正式成员动作（`execute_agent`、`write_workspace_files`、`read_private_uploads`、`use_team_billing`）；验证超期分享 | 1) 陌生人访问受邀/空间分享返 `403 SHARE_ACCESS_DENIED`；<br>2) 受邀访客可查看与受限评论，但 4 类正式成员动作均被拦截 **`403 SHARE_ACCESS_DENIED`**；<br>3) 过期链接立即返 **`410 SHARE_EXPIRED`**；<br>4) 数据库无明文 `share_token` | `E1` 通过 |
| **即时撤销与诚实边界提示** | Test #5：调用 `revokeControlledShare` 后分别以 `share_token` 与 `share_id` 调用 `resolveControlledShare` | 立即返回 **`410 SHARE_REVOKED`**，消息与 `details.honesty_notice` 精确包含 `“后续访问权限已撤销；但撤销前已被他人下载或复制的副本无法远程收回。”`，且 `previously_downloaded_copies_recoverable === false` | `E1` 通过 |
| **去凭证模板导出与零继承复用** | Test #7：导出含 `sk-proj-*`、`sk-live-*`、`Bearer ...`、`bc_pgrant_*`、`bc_sess_*`、`/Users/alice/...`、`/home/alice/...`、`C:\Users\alice\...`、`api_key=...`、2 个私有附件 ID、2 个原 `ApprovalGrant`、原作者账单 ID 与设备 ID 的模板，随后由 Bob 实例化复用 | 1) 导出 JSON 经全量字符串扫描确认 **0 敏感凭据/路径/附件/授权/账单残留**，`redaction_report` 精确计数；<br>2) `inherits_author_account/private_files/billing_account/approval_grants` 全为 `false`；<br>3) Bob 复用 `platform_metered` 未传自有账单返 `400`，绑定 `bill_bob_own` 后成功渲染占位符且 `requires_reuser_approval === true` | `E1` 通过 |
| **增长事件拆分、去重与防虚增** | Test #6：分别上报 `share_opened`（重复重放）、`share_saved`、`template_reused`、合法外部人类 `effective_guest_collaboration`，并注入 `raw_link_click`、发布者自操作、合成流量、内部 QA、Bot 行为 | 1) `raw_link_click` 返 `400 VALIDATION_FAILED`；<br>2) 重复 `logical_dedup_key` 自动去重（`deduplicated: true`）；<br>3) 自操作/合成/内部/Bot 全部被剔出 `effective_guest_collaborations` 并显式记入 `excluded_*`；<br>4) `network_effect_proven` 恒为 `false` | `E1` 通过 |
| **举报、屏蔽、管理员移除恢复与发帖限流** | Test #8：使用虚拟时钟在 60s 内发 5 条公开分享后发第 6 条，随后推进 61s 重试；提交举报；普通成员尝试 `admin_remove`；管理员执行 `admin_remove` 与 `restore`；Bob 屏蔽与取消屏蔽 `human_spammer` | 1) 第 6 次发布立即返 **`429 PUBLISH_RATE_LIMITED`**，超窗后恢复；<br>2) 普通成员下架返 **`403 MODERATION_FORBIDDEN`**；<br>3) 管理员 `admin_remove` 后目标即时从公开 Feed/检索/分享解析（`410 CONTENT_REMOVED`）消失且关联举报转 `actioned_removed`，`restore` 后恢复；<br>4) `blockActor` 即时过滤被屏蔽作者，`unblockActor` 即时恢复 | `E1` 通过 |
| **私有内容永不进入公开搜索** | Test #8 & Test #10：混合私有会话（含私有附件命中）、私有任务、未分享产物、`space_members`、已下架公开分享、被屏蔽作者公开贴与合法公开贴，执行 `filterSearchableItemsForViewer`（`public_search` / `public_feed` / `member_search`） | 公开检索与公开 Feed **仅返回合法公开项**，4 类私有/受限项、1 项管理员移除项、1 项被屏蔽作者项全部剔除，零私有标题/摘要/附件片段泄露；`member_search` 严格遵守本人/空间/受邀三类隔离边界 | `E1` 通过 |
| **公开附件分发预算守卫（80% 警告 / 100% 429 暂停）** | Test #9：为 `team_acme` 配置 `limit_units = 100`、`overage_authorized = false`；匿名读者下载 60（含同 `request_id` 重放）、25、20 单位；非人类尝试开启超额授权；人类开启超额授权后重试；验证超额暂停态下撤权仍可用 | 1) 归属 `team_acme`，`reader_charged === false`、`auto_charge_triggered === false`；<br>2) 同 `request_id` 重放不双计；<br>3) 85/100 触发 `warning_80pct`；<br>4) 85+20 超额时立即返 **`429 PUBLIC_DISTRIBUTION_BUDGET_REACHED`**，落库 `throttled_budget_reached` 且 `used_units` 维持 `85`（零自动扣费）；<br>5) 系统自动开超额返 `403`，人类显式授权后允许受控超额且仍不向读者收费；<br>6) 撤销分享安全控制始终可用 | `E1` 通过 |

---

## 3. 未验证事项与 `E3` 外部阻塞说明（诚实标注）

1. **真实外部传播与协作观察未开展（`E3` `blocked_external`）**：
   - **缺失外部输入**：当前缺少获同意的真实外部协作者、可对外分享的真实脱敏工作材料以及对外发送邀请的明确行动授权（符合 `BC09` `release_authorization` 与 `stop_conditions`：**没有真实授权接收人时，只做隔离测试，不自行发邀请**）。
   - **不可作出的结论**：本次测试仅证明权限、撤销、模板脱敏、治理与分发预算守卫在本地自动化测试中按设计生效（`E1`）；**尚未证明**真实用户愿意主动分享成果、外部访客会持续协作复用模板或存在网络效应。
2. **Wave 4 集成挂载待补齐**：
   - 当前 `GovernanceAndSharingService` 作为独立可挂载 SQLite 模块交付，待 Wave 4 统一接入 `PlatformStore`、`platform-routes.ts` 及前端分享/治理交互入口后，再开展端到端 HTTP 集成回归与受控内部演练。
