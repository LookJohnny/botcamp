# BC09：成果分享、去凭证模板与公共内容治理策略（Sharing & Public Content Governance Policy）

- **任务 ID**：`BC09`（成果分享与邀请协作 + 公共内容治理）
- **更新日期**：2026-12-06（Asia/Shanghai）
- **方法依据**：`M02`（Google HEART）、`M03`（微信合理取舍）、`M09`（Slack 自助采用与组织扩展）、`M10`（Microsoft 可信实验）、`M11`（AWS 成本优化）
- **指南与清单依据**：《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§5.2、§8.2、§8.4；`BotCamp_Improvement_Backlog_2026-12-06.json`（`BC09`）
- **权威代码落点**：
  - `services/api/src/bc-governance-shares.ts`（`GovernanceAndSharingService`、`SHARE_REVOCATION_HONESTY_NOTICE`、`sanitizeTemplateText`、`findResidualSensitivePatterns`）
  - 自动化验证：`tests/bc08-bc09-handoff-and-governance.test.ts`（Test #5–#10）
  - 实测证据：`docs/botcamp/BC09/share-reuse-evidence.md`；增长循环指标规范：`docs/botcamp/BC09/growth-loop-metrics.md`
- **证据范围声明**：本策略规范为 **`E0`（策略、权限边界与成本契约定义）**；隔离测试验证结果见 `share-reuse-evidence.md`（**`E1`**）；真实外部用户传播与协作观察标记为 **`E3` 未执行 / 外部阻塞**（未经明确授权不自行发送外部邀请或公开发布）。

---

## 1. BC09 改进卡（依据指南 §4.1）

1. **问题证据**：`docs/botcamp/BC00/current-state.md` 核实此前 `/v1/platform/*` 的社交与成果路径尚未在持久化 SQLite 层完整落地受控分享范围、即时撤销及诚实告知、去凭证公开模板导出、举报/屏蔽/管理员移除/限流治理闭环、公开检索私有零泄露守卫，以及公共附件分发预算防自动扣费机制。
2. **用户结果**：人类用户可将私有任务成果按显式选择的受控范围（受邀访客 / 空间成员 / 公开只读）安全分享或导出为去敏感信息的公共模板；发现滥用可即时举报、屏蔽或由管理员下架；随时一键撤销后续访问并获得诚实边界提示；公开分发达预算上限自动限流暂停而非向读者收费或静默超额扣费。
3. **最小改动**：在 `services/api/src/bc-governance-shares.ts` 中落地 7 张持久化 SQLite 表（`bc_controlled_shares`、`bc_share_access_logs`、`bc_sanitized_templates`、`bc_content_reports`、`bc_actor_blocks`、`bc_moderation_actions`、`bc_publish_rate_windows`、`bc_public_distribution_budgets` 及对账流水 `bc_public_distribution_ledger`），供 Wave 4 零冲突接入。
4. **验收证据**：`tests/bc08-bc09-handoff-and-governance.test.ts`（Test #5–#10）验证禁止自动公开、访客权限不可绕过正式成员、撤销即返 `410 SHARE_REVOKED` + 诚实提示、模板脱敏零残留零继承、发帖 429 限流、举报/屏蔽/管理员移除恢复、公开检索私有零泄露及分发预算 80% 提醒 / 100% 429 暂停（`E1`）。
5. **风险与恢复**：纯独立新增模块与表，零外发真实邮件/消息副作用、零生产费用影响；若发生私有外泄或异常分发成本，可直接调用 `revokeControlledShare` / `moderatePublicContent("admin_remove")` 或将预算 `limit_units` 归零立即止血，并保留审计表供溯源。
6. **范围限制**：严格遵循 `BC09` 停止条件——缺少获授权的真实外部协作者与可分享材料前，**仅做隔离环境测试，绝不自行群发邀请或对外发布**；因此本次不产生 `E3` 真实传播结论。

---

## 2. 禁止自动公开原则与三种受控分享范围

### 2.1 强制默认私有（No Auto-Publish Rule）

- 任务完成（`completeControlledHandoff`）、产物注册（`registerArtifactVersion`）以及人类验收确认（`confirmHandoffOutcome`）**默认且强制保持 `visibility = "private"`**（SQLite 表约束 `CHECK (visibility = 'private')`）。
- 任何 Bot/系统自动调用或缺少 `explicit_human_publish: true` 的分享/模板导出请求一律返回 **`403 AUTO_PUBLISH_FORBIDDEN`**。
- 分享令牌（`bc_share_*`）仅在创建时一次性返回给发布者，数据库仅落盘 `share_token_sha256` 哈希值，零明文凭据落盘。

### 2.2 分享范围与访客非越权矩阵

| 分享范围（`scope`） | 允许访问主体 | 允许动作（`allowed_actions`） | 严格禁止的正式成员动作（`assertShareActionAllowed` → `403 SHARE_ACCESS_DENIED`） |
|---|---|---|---|
| `invited_viewer` | 仅发布者本人与 `invited_actor_ids` 名单内受邀访客 | `view`；可选 `comment`（当 `allow_guest_comments = true`）；授权列表内 `download_attachment` | `execute_agent`、`write_workspace_files`、`read_private_uploads`、`use_team_billing`（**免费访客绝不能绕过正式成员权限**） |
| `space_members` | 仅所属 `space_id` 经服务端校验的正式成员 | `view`、`comment`、授权列表内 `download_attachment` | 仅凭分享链接不能自动授予空间执行权或付款权（须另经 BC05 域与账单校验） |
| `public_read` | 公开只读（未登录读者亦可阅览，受审核状态、屏蔽与分发预算约束） | `view`、授权列表内 `download_attachment`（受分发预算守卫） | 禁止 `comment`（公开只读分享）、`execute_agent`、`write_workspace_files`、`read_private_uploads`、`use_team_billing` |

### 2.3 即时撤销与诚实边界告知

- 发布者本人或管理员/审核员调用 `revokeControlledShare` 后立即落盘 `revoked_at` 与固定诚实声明 `SHARE_REVOCATION_HONESTY_NOTICE`：
  > **“后续访问权限已撤销；但撤销前已被他人下载或复制的副本无法远程收回。”**
- 撤销后的任意新访问（无论通过 `share_id` 还是 `share_token`，含 `resolveControlledShare`、`recordShareInteraction`、`consumePublicAttachmentDistribution`）立即返回 **`410 SHARE_REVOKED`**，并在错误消息与 `details.honesty_notice` 中显式携带上述声明及 `previously_downloaded_copies_recoverable: false`。
- 超出 `expires_at` 有效期的分享立即返回 **`410 SHARE_EXPIRED`**。

---

## 3. 去凭证公开模板导出策略（`exportSanitizedTemplate`）

公开模板仅保留可复用的公开说明、步骤与结构化输入占位符（`{{key}}`），**强制执行三道隔离防线**：

1. **自动正则脱敏与计数审计（`TemplateRedactionReport`）**：
   - 模型与云端密钥：`sk-*`（含 `sk-proj-*`、`sk-ant-*`、`sk-live-*`）、`ghp_*` / `gho_*` / `github_pat_*`、`AKIA*`、`xox*-*`、`AIza*` 及常见 `api_key=...` / `secret=...` / `password=...` 键值对 → `[REDACTED_API_KEY]` / `[REDACTED_CREDENTIAL]`；
   - Bearer 令牌：`Bearer <token>` → `Bearer [REDACTED_TOKEN]`；
   - BotCamp 会话/数据面/分享令牌：`bc_pgrant_*`、`bc_sess_*`、`bc_share_*`、`bc_*` → `[REDACTED_BOTCAMP_TOKEN]`；
   - PEM 私钥与 JWT → `[REDACTED_PRIVATE_KEY]` / `[REDACTED_JWT]`；
   - 本地宿主路径：`/Users/<name>/...`、`/home/<name>/...`、`C:\Users\<name>\...`、`~/.ssh/...`、`~/.aws/...` → `<YOUR_LOCAL_PATH>`。
2. **结构化剥离原作者绑定与私有附件**：
   - 清空 `private_attachment_ids: []` 与 `inherited_approval_grants: []`；
   - 丢弃 `author_billing_account_id`、`author_device_id`、`author_env_vars` 并记录于 `redaction_report.stripped_author_bindings`；
   - 落盘前执行二次残留检测（`findResidualSensitivePatterns`），若仍检出任何敏感片段则抛出 `400 TEMPLATE_CONTAINS_UNREDACTED_SECRETS` 并中止写入。
3. **零继承实例化（`instantiateSanitizedTemplateForReuser`）**：
   - 模板复用强制绑定复用者自己的 `reuser_actor_id`、`reuser_space_id` 与付款方式（`platform_metered` 必须显式提供复用者自有 `reuser_billing_account_id`）；
   - 恒定返回 `inherits_author_account: false`、`inherits_author_private_files: false`、`inherits_author_billing_account: false`、`inherits_author_approval_grants: false`、`requires_reuser_approval: true`。

---

## 4. 公共内容治理与私有检索零泄露规范（指南 §5.2）

在开放任何公共发布路径前，服务端强制具备以下五项治理能力：

| 治理能力 | 接口与落库表 | 强制规则 |
|---|---|---|
| **举报（Report）** | `reportPublicContent` → `bc_content_reports` | 支持对公开 `share` / `post` / `template` / `comment` 提交 `spam`、`abuse`、`leakage`、`phishing`、`other` 举报，默认状态 `open` |
| **屏蔽（Block / Unblock）** | `blockActor` / `unblockActor` → `bc_actor_blocks` | 屏蔽后立即从屏蔽者的公开 Feed（`filterFeedItemsForViewer`）、检索结果（`filterSearchableItemsForViewer`）与分享解析（`403`）中过滤该作者全部内容；取消屏蔽后恢复（已下架或私有项仍不可见） |
| **管理员移除与恢复（Moderation）** | `moderatePublicContent` → `bc_moderation_actions` | **严格校验角色**：仅 `admin` / `moderator` 可执行，普通 `member` / `guest` 一律返 **`403 MODERATION_FORBIDDEN`**。`admin_remove` 立即将目标从公开 Feed、公开检索、分享解析（`410 CONTENT_REMOVED`）与模板获取中移除，并自动将关联 `open` 举报更新为 `actioned_removed`；`restore` 可恢复误判内容 |
| **公开发布限流（Rate Limit）** | `checkAndConsumePublishRateLimit` → `bc_publish_rate_windows` | 默认单主体每 `60 秒` 最多公开发布 `5` 次（含 `public_read` 分享、公开帖子与公开模板）；超限立即返 **`429 PUBLISH_RATE_LIMITED`**（含 `retry_after_seconds`） |
| **私有内容永不进入公开搜索** | `filterSearchableItemsForViewer` | 在 `surface = "public_search"` / `"public_feed"` 或未登录视角下，严格丢弃一切 `visibility !== "public_read"` 的私有会话、私有任务、未分享产物、`space_members` 与 `invited_viewer` 条目——确保私有标题、摘要与附件命中片段 **零泄露**；同时动态剔除已 `admin_remove`、已 `revoked` 及被屏蔽作者内容 |

---

## 5. 公共附件分发成本归属与预算守卫（指南 §8.2）

严格落实指南 §8.2 关于公共附件分发成本的约束：

1. **归属清晰，绝不向读者收费**：公开附件下载消耗（`consumePublicAttachmentDistribution`）一律记入发布者或所属团队的声明预算（`bc_public_distribution_budgets`，按 `(budget_owner_id, period_key)` 隔离，并由 `bc_public_distribution_ledger.request_id` 幂等去重），**永远不向未授权或匿名读者收费（`reader_charged: false`）**。
2. **80% 预警、100% 暂停，绝不自动扣费或自动升级套餐**：
   - 成本归属 **不等于** 超额扣费授权（默认 `overage_authorized = false`）；
   - 用量达到 `80%`（可配 `warn_threshold_ratio`）时置 `status = "warning_80pct"` 并发出预警；
   - 达到 `100%` 且未获人类显式开启超额授权时，立即置 `status = "throttled_budget_reached"` 并返回 **`429 PUBLIC_DISTRIBUTION_BUDGET_REACHED`**，暂停新增公开附件下载，**不自动扣费、不自动升级套餐**；
   - 仅当真实人类负责人调用 `setPublicDistributionOverageAuthorization` 显式授权（非人类调用返 `403`）后，才允许记录受控超额分发（`is_overage: true`，仍不向读者收费）。
3. **安全控制永不因预算耗尽停摆**：即便预算处于 `throttled_budget_reached`，发布者仍可随时执行撤销分享（`revokeControlledShare`）、下架移除与个人数据导出。
