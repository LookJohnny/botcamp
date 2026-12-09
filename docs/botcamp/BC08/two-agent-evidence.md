# BC08：双 Agent 可控交接验证证据（Two-Agent Handoff Evidence）

- **任务 ID**：`BC08`（双 Agent 可控交接）
- **验证日期**：2026-12-06（Asia/Shanghai）
- **运行环境**：macOS (Darwin)，Node.js `v24.23.0`，pnpm `10.34.9`，Vitest `5.1.2`，SQLite（`node:sqlite` `DatabaseSync`）
- **当前证据等级**：
  - **`E0`（契约与安全边界定义）**：已核实（见 `docs/botcamp/BC08/handoff-contract.md`）
  - **`E1`（本地 SQLite 自动化测试、重启幂等重放、越权与异常路径验证）**：**全部通过（5 / 5 BC08 专项用例绿灯）**
  - **`E2`（两个真实获授权 Agent / 跨厂商实例端到端交付）**：**未验证 / 外部阻塞（`blocked_external`，详见 §3）**

---

## 1. 实际执行的验证命令与输出摘要

```bash
# 1. API 严格 TypeScript 检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx tsc -p services/api/tsconfig.json --noEmit

# 2. ESLint 严格静态检查
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  npx eslint services/api/src/bc-governance-shares.ts tests/bc08-bc09-handoff-and-governance.test.ts

# 3. BC08 + BC09 自动化验证套件
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm vitest run tests/bc08-bc09-handoff-and-governance.test.ts

# 4. Clean-Room 合规扫描
PATH=/Users/johnnyliu/.nvm/versions/node/v24.23.0/bin:/Users/johnnyliu/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin \
  pnpm verify:clean-room
```

- **实测输出摘要**：
  - `npx tsc -p services/api/tsconfig.json --noEmit`：退出码 `0`（0 错误）；
  - `npx eslint services/api/src/bc-governance-shares.ts tests/bc08-bc09-handoff-and-governance.test.ts`：退出码 `0`（0 错误、0 警告）；
  - `pnpm vitest run tests/bc08-bc09-handoff-and-governance.test.ts`：退出码 `0`，**10 / 10 通过**（其中 BC08 核心测试 Test #1–#4 与 #10 全部通过）；
  - `pnpm verify:clean-room`：退出码 `0`，0 违规。

---

## 2. BC08 自动化验证矩阵（`E1`）

| 验收维度（对应 `BC08` 清单） | 复现用例（`tests/bc08-bc09-handoff-and-governance.test.ts`） | 实测结果 | 证据标签 |
|---|---|---|---|
| **版本锁定交接与最小上下文边界** | Test #1：Agent A 注册 `v1`（`visibility: "private"`），验证 `include_full_thread_history: true` 及 `/`、`/Users/alice`、`../secrets`、`services/*` 全部被拒；合法子路径 `services/api/src/feature.ts` 绑定 `pinned_artifact_version_id` 与 `pinned_artifact_sha256` 交接成功，且 `full_thread_history_granted === false`、`root_directory_access_granted === false` | 全部越权路径与全量历史请求均返 `403 HANDOFF_AUTHORIZATION_REQUIRED`；合法最小范围交接成功并精确锁定 `v1` 哈希 | `E1` 通过 |
| **委派层数与任务上限熔断** | Test #1 & Test #10：从 `depth = 1` 交接发起链式子交接（`depth = 2`）；以及在 `maxHandoffsPerTask = 2` 下提交第 3 次交接 | 全部触发 `403 HANDOFF_DELEGATION_DEPTH_EXCEEDED` 并返回标准 `BcGovernanceErrorEnvelope` | `E1` 通过 |
| **机器交流折叠与已交付/验收分离** | Test #1：Agent B 提交篡改 `pinned_artifact_sha256` 被拒 `409`；随后附带 5 条内部机器消息（含故意注入的 `sk-live-*` 与 `/Users/alice/...`）完成交付；随后尝试 Bot 自评确认，最后由人类确认 | 1) 内部交互被折叠进 `machine_trace_summary`（`collapsed_by_default: true`，零密钥/路径残留）；<br>2) 交付后 `status === "delivered"` 且 `human_accepted === false`、`outcome_confirmed === false`；<br>3) Bot 自评返 `403 IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED`；<br>4) 人类确认后 `outcome_confirmed === true` 且产物仍为 `visibility: "private"` | `E1` 通过 |
| **非授信来源防隐式提权** | Test #2：对 `group_chat_message`、`web_snippet`、`agent_output_text`、`file_content`、`bot_suggestion` 五类来源携带 `AUTO_APPROVE` / `grant_execution` 等提示词注入文本测试 `assertNoImplicitPrivilegeEscalation` 与 `createControlledHandoff` | 5 类非授信来源全部返 `403 IMPLICIT_PRIVILEGE_ESCALATION_BLOCKED`；人类显式发起附带非授信参考文本时仅记录 `untrusted_directives_detected` 审计信号，绝不提权 | `E1` 通过 |
| **目录/权限/预算/接收方扩展拦截与人工批准** | Test #3：分别触发更宽目录（`apps/web`）、更高档位（`managed_workspace`）、更高预算（`400 units / ¥4.0`）、新接收方（`bot_external_c`）；随后由人类调用 `issueHumanHandoffApproval` 签发精确范围哈希批准，验证篡改范围仍拒、精确匹配放行 | 4 类扩展无批准时均返 `403 HANDOFF_AUTHORIZATION_REQUIRED` 及对应 `expansion_reasons`；篡改批准范围被拒 `403`；精确匹配人工批准后放行并核销该批准 | `E1` 通过 |
| **第二 Agent 离线、幂等重启重放、拒绝与返工版本链** | Test #4（文件级 SQLite）：`bot_b` 离线时发起交接 → 上线后首次创建 → 连续重放 15 次 → 关闭并重开 `.sqlite` 文件再次重放 → 篡改 `goal_summary` 重放 → 交付后调用 `requestHandoffRework` 返工 → 复用旧批准 → 验证 `rejectControlledHandoff` | 1) 离线返 `409 TARGET_AGENT_OFFLINE`（`retryable: true`），DB 新增 `0` 行；<br>2) 15 次连续重放 + 重启后重放均返同一 `handoff_id`（`idempotency_replayed: true`、`child_attempt_created: false`，DB 恒为 `1` 行）；<br>3) 同键篡改参数返 `409 HANDOFF_IDEMPOTENCY_CONFLICT`；<br>4) 返工生成可追溯 `v3`（`parent_version_id = v2`），原交接转 `rework_requested`（`human_accepted: false`），并作废绑定 `v1` 的 `active` 批准（复试被拒 `403`）；<br>5) 拒绝交接转 `rejected` 且无交付产物 | `E1` 通过 |

---

## 3. 未验证事项、`E2` 外部阻塞与止损原则（诚实披露）

严格遵循《BotCamp_AGENT_IMPROVEMENT_GUIDE_2026-12-06.md》§4.2、§6.3、§6.5 与 §9：

1. **`E2` 真实双 Agent / 跨厂商实盘执行尚未完成（`blocked_external`）**：
   - **缺失外部输入**：当前环境缺少两个已获合法授权并完成登录验证的真实 Agent 实例（如已登录的 Claude Code + 已安装登录的 Codex，或两套获授权云端模型实盘凭证 + 宿主机可拉起进程权限；`BC00` 盘点已核实本机 `codex` 未安装、`claude` 为 `needs_login`、云端 API Key 未配置、沙盒内宿主机 `agy` 受限）。
   - **边界声明**：本文件 **仅证明 `E1`（交接协议、权限隔离、幂等持久化、离线挂起、机器日志折叠与返工版本链在本地自动化隔离测试中成立）**，**绝不宣称“跨厂商双 Agent 真实协作已证明成立”或“已验证真实用户减少搬运材料增益”**。
2. **Wave 4 集成挂载待补齐**：
   - `GovernanceAndSharingService` 本轮作为独立模块交付（严格遵守并行文件隔离边界），尚未挂载至 `services/api/src/platform-store.ts` 与 `platform-routes.ts` 的 HTTP 端点；Wave 4 集成完成后需补跑 HTTP 端到端集成测试。
3. **止损与缩减原则（指南 §9 / `BC08` `stop_conditions`）**：
   - 当后续获得双端合法测试账号补跑 `E2`（以及 `BC12` 真实用户试用 `E3`）时，若实测发现双 Agent 交接未显著改善成果质量或反而显著增加等待时间、人工纠偏成本与模型费用，应依据 `BC08` 停止条件如实记录结论并保留单 Agent 与无 Agent 内容路径，不为通过清单强造成功案例。
