# 手机合作提醒

到「合作机会 → AI 档案 → 合作提醒」查看本人的待处理项目数。页面可见时约每 30 秒刷新一次，回到前台时也会刷新。关闭页面以后，后台提醒需要服务器和用户双方开启 Web Push。iPhone 请先从 Safari 添加到主屏幕，然后从图标启动，并在本人设备上点「开启本机通知」。

推送只显示「有合作事项待你处理，登录后查看。」点按后回到本站 `/#bc-notifications`。项目邀请、待授权、需要本人回传草稿和验收等事件来自现有项目的 `links().needsAction`。授权、验收和撤回仍应在查看最新版本后由本人执行。被撤回或已处理的事项可能恰好已有通知在途，始终以站内实时状态为准。

## 站点启用

默认关闭，没有变量时也可看站内待办数。需要独立 HTTPS 域名、生产构建的 `/sw.js`，以及实际能从该服务连接到相应浏览器推送服务的网络。先确认流量、部署和数据处理授权。浏览器须支持 Service Worker、Notifications 和 Push API。

- `BOTCAMP_WEB_PUSH_PRIVATE_KEY` 为站点独用的 P-256 私钥标量，32 字节无填充 base64url。可在本机离线生成，通过部署系统的密钥管理注入各 API 进程，重启后保持一致。
- `BOTCAMP_WEB_PUSH_SUBJECT` 使用站点管理员可接收邮件的 `mailto:` 地址，例如 `mailto:ops@example.org`。它会作为 VAPID 联系地址发送给推送服务。

以下命令在本地 shell 中生成一把新密钥，不回显。只在初次启用或有计划的轮换时执行。生产环境应安全保存并分发同一把密钥，避免把它写进版本库、日志或命令行参数。

```bash
export BOTCAMP_WEB_PUSH_PRIVATE_KEY="$(node -e "const k=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});process.stdout.write(k.privateKey.export({format:'jwk'}).d)")"
export BOTCAMP_WEB_PUSH_SUBJECT='mailto:ops@example.org'
```

支持 Apple Web Push、Google FCM 和 Mozilla AutoPush 的标准 HTTPS 订阅地址。其他运营商返回的地址会被拒绝。服务端不跟随重定向。浏览器绑定应用公钥后，服务端使用 [VAPID](https://www.rfc-editor.org/rfc/rfc8292) 签发仅面向对应推送服务的短时签名，发送 [Web Push](https://www.rfc-editor.org/rfc/rfc8030) 空体请求。没有正文、账号、项目标题、审批参数或跳转链接。外部服务仍会看到必要的订阅地址、签发方、网络及时间元数据。站点的自定义 CA、代理日志和第三方可观测工具应排除订阅地址及授权头。

## 授权与可靠性

1. 本人登录后点按开启并确认系统提示。服务端同时检查当前会话、本人、明确操作和部署公钥。当前会话仅保留一个订阅，每个账号最多八个。该浏览器未获准时仍能在站内查看待办。
2. `mobile_subscriptions` 在 SQLite / PostgreSQL 首次使用时自动建表，存放经 AES-256-GCM 加密的地址、接收账号、会话摘要与待办摘要，不存放会话明文副本。用独立用途密钥派生并绑定订阅、账号和会话。更换 VAPID 密钥会使旧订阅失效，用户需要重新订阅。回退旧版本可保留这张附加表，旧版不会发送提醒。恢复备份后先离线核对会话和订阅，防止测试环境沿用生产推送密钥。
3. 使用网关维护任务轮询。每批最多 32 个到期订阅，同时发送最多 8 个。正常每个订阅至少间隔 30 秒，网络错误时指数退避，地址失效后清理。根据账号、项目、轮次和阶段去重，合并同批待办。同一待办等待期间的聊天不会重复提醒。进程在服务已接受、尚未持久化时中断可能重投，通知使用相同 Topic 和 tag 折叠。送达取决于网络、系统策略、设备电量和推送服务，不能替代站内收件箱。
4. 本机可以关闭本次登录的订阅，或本人二次确认关闭全部设备的服务端推送。撤回会终止本进程正在发送的请求。会话已撤回或过期时，维护任务在再次发送前清理该订阅。关闭站点推送配置会停止调度，可重新启用；仍可以由本人移除残留记录。共享设备使用后请退出并从浏览器设置中移除旧的系统授权。
5. `POST /v1/platform/mobile-notify` 与 `bin/botcamp collab mobile-notify` 共用本人授权接口，默认查询 `{"kind":"status"}`。管理动作见 [MobileNotifyAction](../packages/contracts/src/mobile-notify.ts)，均要求本人的有效会话。终端可在登录后通过 `--api-url` 和受保护的会话环境使用状态或撤销操作。开启应由前台浏览器完成，请勿在命令行粘贴订阅地址。本地 MCP 需单独授予 `personal.pendingCount` 才可调用 `personal.pending`，仅返回待办数。项目状态须在获授项目范围内查询，Agent 不可自行授权通知。

## 本地核验

```bash
pnpm exec vitest run tests/mobile-notify.test.ts
pnpm build
python3 docs/qa/mobile-notify.py
```

PostgreSQL 需另外配置隔离库及 `BOTCAMP_PG_APP_URL`，分别使用 Vitest 参数 `-c vitest.postgres.config.ts` 和 Python 参数 `--postgres`。测试使用模拟的浏览器授权和推送服务，校验真实 API、签名、订阅归属、会话撤销、项目待办、重启去重和 Service Worker 点击处理。真机通知显示、锁屏、跳转及运营商投递仍需在获准的目标设备和域名上验证。
