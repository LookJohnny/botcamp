# 隔离双站负载演练

在仓库根目录执行 pnpm build 后运行。脚本只接受本地新建的两套一次性网关，独立 SQLite 和回环 HTTPS 中继。禁止输入外部 URL、账号和凭据。每次结束销毁夹具。两个合成用户在一个热点项目，所有动作均由夹具产生。

```sh
node docs/qa/v56-load.mjs --environment isolated
node docs/qa/v56-load.mjs --environment isolated --tier 100 --site both --concurrency 20 --seconds 1800 --outage-ms 3000 --max-age-ms 30000 --max-errors 1
node docs/qa/v56-load.mjs --environment isolated --tier 1000 --site both --concurrency 200 --seconds 1800 --outage-ms 3000 --max-age-ms 30000 --max-errors 1
```

- 站点为 cn、us 或 both，表示施压来源。20 或 200 个逻辑客户端按每秒各一次、分散启动、每三轮两写一读，双方分摊。第 0 轮及后续每十轮遇到写入时以同一编号重复。压力后单独停对端，重复发送同一消息，再启动对端。热点占比 100%。这是队列压力模型，无法代替 H10 的独立会话、Runner、真实域名及跨洋容量验证。
- 每站统计实际业务请求数、错误、成功请求的最近秩 p50/p95/p99、已提交与重复请求数、抽样最大积压及年龄、队列失败尝试次数、拒收、缺失和重复落库数。离线写入及重复包含在请求量中。重启至排空另计时。出现错误阈值、积压超龄或超时即停，任何错误、空目标、漏失、拒收、数据不一致均非零退出。每次读取两边完整消息表核对预期集合与行数。
- 开发自检 H05-L，默认三秒，cn/us 各 6/4 请求，错误、重复落库、漏失均 0。模拟离线 1200 ms，cn 有 1 次重试，恢复 247 ms。正式候选本地复跑见 [H10](../H10/operations.md)。不以合成结果承诺公网规模。
