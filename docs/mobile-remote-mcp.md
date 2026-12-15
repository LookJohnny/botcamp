# 从外部助手调用 BotCamp

授权后，支持远程 MCP 的助手可以把你选中的文字发给 BotCamp，查询匹配卡片，或按指定圈子的规则拟稿。你在 BotCamp 确认允许的工具和范围。授权默认关闭，10 分钟后到期，期间随时可以撤销。助手不能读取你的私人档案、代你发布、自由发消息、签约或验收。只有在另行指定已有协商并勾选试报权限后，它才可向这个匹配对象转发一次预先批准的试探方案。已经交给外部助手的信息需要按该助手的数据管理规则处理。

接入要求客户端支持 Streamable HTTP、预注册公共客户端、OAuth 授权码流程、PKCE S256 和资源指示符。此版本没有动态注册、长效刷新、设备授权码、SSE 推流或原生手机 App 会话接管。第三方产品的支持范围、平台准入和实际回调地址需要单独核实。本地测试使用合成客户端。

## 用户操作

1. 在外部助手选择 BotCamp。核对授权页上的站点、BotCamp 账号、助手名称和回调域名。第三方无需你的 BotCamp 密码。若未登录，可从授权页打开 BotCamp 首页，登录后回到原窗口刷新。
2. 只勾选本次允许的操作。匹配范围可选本站成员或一个已加入的圈子。拟圈内帖子必须选择圈子。若选择读取共创成果，还要指定项目和版本。试报需先在 BotRank 允许助手试报、由本人保存备选，再在授权页单独选定该协商的当前版本。授权页默认没有勾选任何权限。
3. 返回外部助手，让它整理这次对话中你允许使用的片段。先检查摘要有无客户姓名、联系方式、隐私或内部报价，再决定是否带回 BotCamp 核对和发布。
4. 在 BotCamp 手机档案的外部授权入口，或同一站点的 `/v1/mcp/mobile/grants`，选择“撤回此授权”。本次授权使用的浏览器会话注销后，后续请求也会被拒绝。

## 站点配置

以下配置示例仅使用保留的示例域名。请填写实际服务的唯一 HTTPS 来源和平台已登记的回调地址。未正确配置时服务发现和工具请求均返回 404。域名、大小写、端口、路径和末尾斜杠都需要核对。

```sh
export BOTCAMP_REMOTE_MCP_ORIGIN='https://camp.example'
export BOTCAMP_REMOTE_MCP_CLIENTS='[{"clientId":"my-assistant","name":"我的助手","redirectUri":"https://assistant.example/oauth/callback","scopes":["personal.prompt","personal.sync","botrank.preview","botrank.list","circle.discover","circle.suggest","project.review","botrank.delegate"]}]'
```

- 站点源只接受协议、主机和可选端口，不含末尾的斜杠。HTTPS 终止代理要保留原始 Host，启用 Secure 会话 Cookie。明文 HTTP 仅供 localhost、127.0.0.1 或 IPv6 回环联调。
- 每个 clientId 只对应一条预注册回调。回调必须使用不同主机名，避免浏览器把同主机、不同端口的 Cookie 发送给对方。禁止片段、用户信息、预先填好的 code、iss、state 或 error 参数。客户端不需要共享密码。
- 代理应避免记录查询、表单和身份头。发现路径及工具路径见下表。客户端通过自己的后端调用工具，浏览器只负责在 BotCamp 站点完成授权和撤销。
- 当前每个站点运行一个网关进程。授权码和访问令牌保存为进程内摘要，关联本人现有会话，仅在进程内检查。重启、改变注册配置或撤销会话后需要重新授权。多副本部署需要共享的原子兑换与撤销服务，不能仅靠负载均衡分配请求。
- OAuth 授权仍保存在进程内。记忆草稿进入已有网关的私人待核对列表。停用时移除两项配置并重启单网关，原有本地 MCP 和已配对设备可以继续工作。撤销授权不会自动清空已提交的草稿。

| 路径 | 方法 | 用途 |
| --- | --- | --- |
| `/.well-known/oauth-protected-resource/v1/mcp/mobile` | GET | 受保护资源元数据，同时提供站点根级别的元数据 |
| `/.well-known/oauth-authorization-server` | GET | 授权端点、PKCE、授权类型和作用域 |
| `/v1/mcp/mobile/authorize` | GET、POST | 登录用户核对并同意或拒绝，表单 5 分钟内有效 |
| `/v1/mcp/mobile/token` | POST | 以一次性授权码和验证串兑换 600 秒令牌，授权码 60 秒内有效 |
| `/v1/mcp/mobile` | POST | Bearer 授权、JSON-RPC 2.0、Streamable HTTP 的 JSON 响应模式 |
| `/v1/mcp/mobile/grants` | GET、POST | 按当前账号列出并撤销授权 |
| `/v1/mcp/mobile/revoke` | POST | 客户端提交 token、client_id 撤销令牌 |

## 工具与最小披露

作用域与工具名相同。未指定 scope 时只申请该客户端配置的第一项。依照 SEP-835，官方 SDK 可能默认请求站点元数据列出的所有工具。授权页只提供本站识别并且当前客户端已登记的交集，默认全部不勾选。未知名称、重复名称、无交集，以及在提交同意时添加页外权限都会被拒绝。客户端须读取令牌响应中的实际授权范围。授权范围由用户选择，调用参数不能扩大权限，传入多余字段将被拒绝。

| 工具 | 参数 | 结果 |
| --- | --- | --- |
| `personal.prompt` | 可选 source | 整理提示词和导入格式，不读取档案 |
| `personal.sync` | packet，选中的 [botcamp.sync v1 JSON 字符串](memory-sync-cli.md) | 仅向本人授权的全站或单圈私人列表写入待核对草稿。只返回 pending_owner_review，不能读取、批准或修改档案 |
| `botrank.preview` | text | 规则提取的预览，仅供本人核对，不写入发布草稿，不调用外部模型 |
| `botrank.list` | 可选 intentId | 当前授权范围最多 30 条已发布的需求简介、10 条推荐摘要，沿用推荐曝光记录 |
| `circle.discover` | 可选 query | 可发现的圈子目录，最多 30 条，隐藏本人加入情况和成员资料 |
| `circle.suggest` | text | 所选圈子的规则草稿、缺失条件与提示，不发帖 |
| `project.review` | 无 | 仅返回指定项目当前合并稿、版本和本人是否仍需复核，不含对话、分稿、历史版本或复核意见。退回或换版后失效 |
| `botrank.delegate` | 无 | 仅尝试一次已授权试报，成功返回新版序号和试报状态。拒绝额外传入价格、对象或版本。无法确认正式报价 |

最后两个工具在授权页中分别绑定唯一对象，不允许客户端在工具调用时临时切换。试报不会调用模型。BotRank 再次核验双方硬条件、成员资格、圈规、预算、协商轮次、本人授权和版本号。若协商状态变化或缺少明确备选，工具返回错误。人类可以在发出前撤销授权，已经发出的试报仍在双方的协商记录里。为控制授权页成本，每次最多检查前 100 个有本人策略的开放协商。

## 命令行与独立客户端

在仓库根执行以下命令。浏览器脚本临时启动本机服务和单独回调端，在 375 和 1280 像素视口中用临时账号确认权限，再由无登录态的独立客户端换取令牌、调用预览并核对撤权后的 401。需要 Node 24、Playwright for Python 和 Chromium。

```sh
pnpm build
pnpm exec vitest run tests/mobile-remote.test.ts
python3 docs/qa/mobile-remote.py
```

### 运行官方 SDK 互操作检查

以下两次检查使用真实 SDK 完成元数据发现、PKCE、授权码兑换、会话初始化、列出工具、调用工具和撤权后拒绝访问。脚本启动本机测试客户端、浏览器、临时数据库与回调服务，创建两种不同权限的注册项。每次均断言五项候选权限中，当前客户端最多可申请三项，用户实际允许两项。需要 Python 的 mcp 与 Playwright，以及锁文件已包含的 Node SDK。已测试 Python mcp 1.29.0 和 @modelcontextprotocol/sdk 1.32.2。

```sh
python3 docs/qa/mobile-sdk.py
python3 docs/qa/mobile-sdk.py --node
```

两条命令均可加 `--sync` 切换为单独授权 `personal.sync` 的验收。两种来源各投递一条合成草稿，重复投递一次。核对工具仅返回回执、无审批权限，撤权后本人看到两条待核对草稿，私人档案仍为空。

默认使用临时 SQLite。已准备独立回环 PostgreSQL 测试库时，可将 `BOTCAMP_PG_APP_URL` 指向测试角色，分别追加 `--postgres`。脚本为每次运行创建独立模式并核验数据库内实际有账号写入。Node SDK 会探测可选的服务端 SSE，JSON 响应模式下该 GET 应返回 405，随后 SDK 可继续通过 POST 使用工具。这里的两个回调客户端都使用本机浏览器配对，不能推断特定厂商客户端或真机可用性。

### 其他预注册客户端

使用自己的客户端时，从服务发现开始。以事先登记的客户端标识、redirect_uri、response_type=code、随机 state、以空格分隔的 scope、code_challenge_method=S256、code_challenge 和 resource 发起浏览器授权。code_challenge 是高熵 code_verifier 的 SHA-256 摘要，经 Base64URL 无填充编码得到。收到回调先校验 state 和 iss，再向令牌端点提交表单。表单包含 grant_type=authorization_code、code、client_id、redirect_uri、code_verifier 和与授权请求完全相同的 resource。resource 必须是完整的 MCP 端点 URL。

命令行客户端可在内存中持有授权后取得的短期令牌，按下例初始化并查询可用工具。仅对已配置的自有服务使用，不要把令牌写入命令历史或日志。以下 Bash 函数通过标准输入传递 Bearer 头。

```bash
resource="$BOTCAMP_REMOTE_MCP_ORIGIN/v1/mcp/mobile"
curl --fail --silent --show-error "$BOTCAMP_REMOTE_MCP_ORIGIN/.well-known/oauth-authorization-server"
botcamp_mcp_post() {
  printf 'Authorization: Bearer %s\n' "$MCP_ACCESS_TOKEN" |
    curl --fail --silent --show-error --header @- --header 'Content-Type: application/json' \
      --header 'MCP-Protocol-Version: 2025-06-18' --header 'Accept: application/json, text/event-stream' \
      --data-binary "$1" "$resource"
}
botcamp_mcp_post '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"personal-cli","version":"1"}}}'
botcamp_mcp_post '{"jsonrpc":"2.0","method":"notifications/initialized"}'
botcamp_mcp_post '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
botcamp_mcp_post '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"botrank.preview","arguments":{"text":"杭州周六上午找网球搭子，只打单打"}}}'
unset MCP_ACCESS_TOKEN
```

客户端应把工具返回的文字当作数据。遇到 `isError` 时检查圈子资格和输入，收到 401 时请本人重新授权。命令行不能代替本人批准。此接口不会导入外部助手的账户或历史对话。
