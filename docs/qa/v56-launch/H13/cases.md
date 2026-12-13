# H13 · 候选逐项裁决

2026-12-13 东京。本表及两份清单均指向 [H07](../H07/candidate.json) 指定的 1.8.0-preview.2，完整提交 `15f159cd0288eb2ed8810b8af1cdac29c840971d`。试点和公开共用本轮本地证据。全部账号、会话、项目、账本和模型文本均为合成，Linux amd64，两个归属区各有独立实例或数据库。个人确认动作只在测试账号内完成。外部渠道操作和生产持久化影响均为零。

在干净候选根目录按 [H07 复现步骤](../H07/verification.md)构建并执行全量检查。另用 `node docs/qa/v54-user-journeys.mjs` 和 `node docs/qa/v55-user-journeys.mjs` 执行无界面流程。以下标题对应清单键，表内同一行的每个键单独核验。未实测的目标环境条件各自记为 BLOCKED。

## 工程、运行和渠道

| 编号 / 键 | 输入与期望 | 实际与证据 | 状态 |
| --- | --- | --- | --- |
| G1 candidate | 最终制品对应唯一来源 | [源码及诊断清单已固定](../H07/candidate.json)，尚无正式签名清单 | BLOCKED |
| G2 ci | 完整工程检查和专用连接器真实回执 | [本地 805 通过、3 跳过](../H07/verification.md)，缺 Mac 与 agy 实测 | BLOCKED |
| G3 changes | 各改动复测，首发模型保留动作限制 | [发布夹具](../H01/release-policy.md)、[准入](../H04/admission.md)、[断线组合](../H11/journeys.md)均通过。历史 Q1 改后仍缺真实稿件 | BLOCKED |
| G4 config | 各区独立账号、数据、审批及部署来源 | [H06 仅确认本地范围](../H06/approvals.md)，没有真实配置或审批 | BLOCKED |
| G5 entry | 本人、受托人及第三方同输入，授权成功、拒绝和撤销后检查写入数 | [A1–A7](../H03/access.md) 本人 CLI 和 HTTP 结果一致，MCP 获准状态脱敏，无法代批，拒绝不增加任务和回执 | PASS |
| G6 recovery | 备份含附件和双向历史，损坏拒绝，隔离副本可继续处理 | [O1](../H10/operations.md) 独立还原两区，下载校验、重放及反向投递通过。[L2–L4](../H08/artifacts.md) 旧版升级副本重启可写 | PASS |
| G7 operations | 验证目标站故障、告警签收和恢复界限 | [O2](../H10/operations.md) 仅本地模拟，缺值班人和云端告警 | BLOCKED |
| G8 macos | 获准最终 DMG，真实下载及启动 | [H08](../H08/artifacts.md) 无 Developer ID、公证及目标 Mac | BLOCKED |
| G9 portable | 三平台同一已审核原包新装、升级及回退 | [H08](../H08/artifacts.md) Linux 诊断归档通过，最终原包、Mac 与 WSL2 仍缺 | BLOCKED |
| G10 web | 发布域名与受支持端的页面、缓存和离线恢复 | [J2–J6](../H11/journeys.md) Chromium 本地视口和键盘通过，仍需真实部署与移动端 | BLOCKED |
| G11 cloud | 目标站 HTTPS、权限、配对、数据及备份落点 | [H09](../H09/sites.md) 尚未获准部署 | BLOCKED |
| G12 private | 本次 Linux 包，私有、无外网、区域关闭、重建及恢复后写入 | [D1](../H08/artifacts.md) 五次重建，恢复卷 3 条，原卷 2 条，附件一致。正式包若有变化必须复测 | PASS |
| G13 experience | 移动及桌面输入、触摸、焦点、无障碍和缩放 | [J6](../H11/journeys.md) 仅 Chromium 视口与部分键盘，缺实机 | BLOCKED |
| G14 usability | 仅公开阶段，获同意的新手独立辨认授权和版本 | [H12](../H12/pilot.md) 参与者 0，无首次操作记录 | BLOCKED |

## messaging

**F1 PASS**。CN 与 US 本人互发，在 US 停止时 CN 再发，重启两站后重复同一编号。预期有序且只有一份。[两轮 Docker 实测](../H07/verification.md)双方最终各 4 条有序消息，回执方向匹配。[Web J4](../H11/journeys.md) 阻断已提交响应，重试只新增一条。V54 的 120 条可见历史首条序号 6，首条可搜，标记后未读 0。

## discovery

**F2 PASS**。V55 以本人、获准伙伴和撤权后身份查询，公开只见化名，撤权隐藏实名。包含否定的意向没有误配，500 条仅匹配意向没有挤出唯一伙伴，200 条归档后仍有两条待办。[项目测试](../../../../tests/region-projects.test.ts)核对公开卡片、撤回、重复请求和受托查询的范围。

## collaboration

**F3 BLOCKED**。双边授权、停机、撤权、迟到回执、共享、修订与同版验收见 [A1–A3](../H03/access.md) 和 [J2–J5](../H11/journeys.md)。测试数据未越权流转。两个浏览器实际下载一致，仍缺两台独立设备及真实模型。

## agent

**F4 BLOCKED**。[Q1-A 至 D](../H02/model-cases.md) 要求现场只修饰指定动作，未说明的地点保持未定。五组构造和夹具回归通过。V54 同名附件分别得到 325 和 14，不能证明真实模型已改正。保留前版 Q1 失败，须在获准模型逐份核对。

## memory

**F5 PASS**。V55 同一 Runner 按甲、乙、甲切换，提示、文件及回执各自隔离。[两种回执恢复](../../../../tests/v54-memory-recovery.test.ts)核对内容与账号，仅正确的一份恢复一次。[便携包 L4](../H08/artifacts.md) 升级和重装后外部备注保持，其他账号 403。

## sync

**F6 PASS**。[双 HTTP 实例](../../../../tests/v42-client-server-cloud-sync.test.ts)测试重复推送、删除标记、同时间冲突、分批游标和并发编辑，重复同步不新增，删除不复活。区域侧 [A4–A6](../H03/access.md) 同时间戳 57 条分页还原，换账号或重启重取快照，旁观者未收到私有通知。

## commerce

**F7 PASS**。[商业回归](../../../../tests/v55-commercial-regressions.test.ts)核对 49,999 / 50,000 / 50,001 元，分别为未达、达到、达到。V54 逐项检查首付、其他报价和日活未充当预算，8 万元工期 31 天一致。重交无旧回执，空预览 400，要求修改后重签原版 409，未产生错误签收。

## billing

**F8 PASS**。限[沙盒账本](../../../../tests/bc10-entitlements-and-payment-sandbox.test.ts)。以合成计费管理员和测试事件验证额度预警和暂停、失败取消释放、相同事件 20 次重放、延迟结算及退款。重复不多记，退出和原有数据取回不锁定，无真实支付或代付。

## scale

**F9 BLOCKED**。`BOTCAMP_V55_SCALE=1 pnpm exec vitest run tests/v55-discovery-scale.test.ts --reporter=verbose --silent=false`，单进程内存库模拟 1 万账号、5 万意向，50 次编辑 p95 为 1.964 ms，模型调用 0。双站单热点短测与不利样本均见 [O3](../H10/operations.md)。缺获准站点稳态、CPU 额度、锁等待及恢复时间目标。
