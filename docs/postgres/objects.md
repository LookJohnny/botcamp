# 私有附件与 BotRank 模型的 S3 存储

SQLite 和 PostgreSQL 均可选配。默认值 `BOTCAMP_OBJECT_STORE=local`，保留原来的 `.blobs`、内联字节及本地模型文件。切换存储模式没有数据库 DDL。只有服务管理员能配置私有存储或指定模型。用户和助手继续走已有的上传、消息授权、下载和运行器输入入口。

## 存储边界

* `platform_uploads` 继续保存所有者、对话关联、SHA-256、字节数和本地相对路径。正文索引与摘要仍在数据库。API 不向客户端签发对象 URL。
* 上传先校验身份、文件名、类型和 2 MiB 上限，写入私有对象，再读回比对长度与 SHA-256，随后重新检查会话和对话成员权限，写入本机缓存和数据库。对象服务不可用时新上传失败，调用方可以重试。运行中的进程不会自动转入仅写本地的模式。
* HTTP 上传和下载用异步请求。下载先检查授权，命中本机校验通过的内容时无需访问对象服务。冷缓存使用签名 GET，重新确认授权后原子落盘。错误内容不会发给用户。同步运行器读取和模型初始化在需要网络时使用隔离工作线程，等待有上限，期间调用线程会阻塞。
* 本机缓存仍由哈希去重。对象键为 `<prefix>/uploads/<upload_id>.blob`，两次独立上传相同内容时各有一份对象，撤回一份不影响另一份。消息撤回或机器人删除完成数据库提交后才清理相应对象。其他节点尚存的缓存不能再通过失效的上传 ID 获取。管理员须按保留策略另行清理各节点孤立文件、对象历史版本及备份。
* 模型键为 `<prefix>/models/<sha256>.json`。这里支持 BotRank 的结构化排序模型，最大 64 KiB。大语言模型权重和推理服务保留原接入方式。不会从对象服务读取可执行程序。
* 对象模式使用持久的写穿缓存，部署时仍须规划本机磁盘。在线下载、缓存和管理命令仅处理附件及上述模型。单独的设备同步或数据库导入可能只带来本地文件，需先补齐这些对象再给其他实例读。部署间复制同一数据库后，若将各自独立运行，必须换独立的对象前缀。

## 对象服务配置

使用私有且已创建的 bucket 和专用服务身份。多个 API 副本应指向同一数据库和同一 bucket、prefix，缓存目录允许彼此独立。将存储凭证注入后端运行环境，勿写入源码、前端或日志。客户端不会读取 AWS 默认凭证链、EC2 实例身份或命令行配置。只有显式选择 ECS 模式时才读取任务身份。

| 变量 | 约定 |
| --- | --- |
| `BOTCAMP_OBJECT_STORE` | `s3` 开启，`local` 或不设置保持本地 |
| `BOTCAMP_S3_ENDPOINT` | HTTPS 服务根地址，证书有效，支持 path-style 和 SigV4。仅本机测试允许 `http://127.0.0.1:端口` 或 `http://[::1]:端口`。不跟随重定向 |
| `BOTCAMP_S3_BUCKET` | 3 到 63 位小写 ASCII 字母、数字、点和短横线 |
| `BOTCAMP_S3_PREFIX` | 一级或两级目录名，每级由 1 到 128 个英文字母、数字、下划线或短横线组成。只用一个 `/` 分隔两级，不加首尾斜杠。默认 `botcamp` |
| `BOTCAMP_S3_REGION` | 与服务签名区域一致，默认 `us-east-1` |
| `BOTCAMP_S3_CREDENTIALS` | 默认 `static`，自托管服务沿用原配置。AWS 托管任务选 `ecs` |
| `BOTCAMP_S3_ACCESS_KEY_ID`、`BOTCAMP_S3_SECRET_ACCESS_KEY` | `static` 下必须显式提供一对密钥 |
| `BOTCAMP_S3_SESSION_TOKEN` | `static` 下可随密钥一并提供临时令牌，变更或到期前需自行更新并重启 |
| `BOTCAMP_S3_TIMEOUT_MS` | 每个请求 100 至 30000 毫秒，默认 4000。一次写入另有一次读取校验 |
| `BOTCAMP_PG_BLOB_DIR` | PostgreSQL 的附件缓存目录。默认 `.botcamp-data/pg-<schema>.blobs`。SQLite 固定为数据库路径追加 `.blobs` |

服务身份仅需在指定 `uploads/` 路径上 GetObject、PutObject、DeleteObject，在 `models/` 上 GetObject。模型发布者另需在模型路径上 PutObject。无需开放公有读写。迁移源缺失对象应返回 404，若某服务对缺失对象统一返回 403，迁移会停止，应由运维为迁移身份设置该前缀下判断存在性所需的权限。建议启用存储端加密。服务目录及其上级目录必须由受信的管理员控制。

## ECS 任务身份

托管应用使用 `BOTCAMP_OBJECT_STORE=s3` 和 `BOTCAMP_S3_CREDENTIALS=ecs`。设置本区私有桶，精确选择区域、端点和前缀。运行任务角色负责访问对象，启动执行角色另行管理。启用版本控制时，撤回后的删除会产生删除标记，旧版本按保留约定另行清理。

| 站点 | `BOTCAMP_S3_REGION` | `BOTCAMP_S3_ENDPOINT` | `BOTCAMP_S3_PREFIX` |
| --- | --- | --- | --- |
| 中国 | `cn-northwest-1` | `https://s3.cn-northwest-1.amazonaws.com.cn` | `attachments/cn` |
| 美国 | `us-east-1` | `https://s3.us-east-1.amazonaws.com` | `attachments/us` |

任务需关联 ECS 任务角色，由 ECS 注入 `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`。不要手工配置该路径、静态密钥、会话令牌或 `AWS_CONTAINER_CREDENTIALS_FULL_URI`。进程只向固定 ECS 任务身份服务请求该相对路径，且只将临时令牌随 SigV4 签名发往配置区域的 AWS S3 HTTPS 端点。任务身份请求上限为 2 秒或更短的对象请求超时，响应上限为 32 KiB。

异步存储客户端在内存中缓存任务身份。剩余有效期不足 5 分钟时，下一次请求触发刷新，并发请求共享一次刷新。同步读取模型及运行器缓存缺失时，独立工作线程在操作内获取身份。身份缺失、过期、格式错误或刷新失败时停止本次远端操作，后续请求可重试。只读缓存命中仍可用。不要在日志中输出临时身份或凭据路径。

## 迁入、校验和回退

先在仓库根目录用 Node.js 24 和 pnpm 构建项目。以下命令复用服务端的存储变量，不启动网关或初始化业务 schema。执行操作时停写，先保留独立可恢复备份。命令失败会返回非零状态，不打印密钥、对象内容或数据库连接串。

1. 为运维进程配置目标对象服务。SQLite 需明确设置 `BOTCAMP_PLATFORM_DB_PATH`。PostgreSQL 需设置 `BOTCAMP_STORAGE_DRIVER=postgres`、`BOTCAMP_POSTGRES_URL`、`BOTCAMP_POSTGRES_SCHEMA`、`BOTCAMP_PG_BLOB_DIR`，选择已存在的业务 schema。
2. 在有完整文件的源节点执行下列命令。逐条检查数据库清单、源文件和目标对象。相同内容直接跳过。缺失对象才补传。发现内容冲突会中止。可按原参数重新运行。

```sh
node services/api/dist/storage/object-admin.js push
node services/api/dist/storage/object-admin.js verify
```

3. 使用一致的存储配置启动 API 副本。新节点可按需加载。为保证完整备份或准备离线运行，在拟备份或回退的节点执行下列命令。恢复会校验远端字节，恢复缺失或损坏的常规缓存文件，拒绝越界路径和符号链接，不改数据库记录。内联内容会与对象比对，数据库损坏需从备份恢复。

```sh
node services/api/dist/storage/object-admin.js pull
node services/api/dist/storage/object-admin.js verify
```

4. 回退时在每个需要保留的节点完成恢复和校验，再设置 `BOTCAMP_OBJECT_STORE=local` 并重启。回到本地模式后优先使用单一写入节点或共享的受控文件系统。回退不会删除远端副本，后续本地撤回也不会再清理原对象服务。旧前缀应保留至回退验证结束并按数据保留约定单独处理。
5. 删除失败时，落盘节点将待清理 ID 保存在 `<缓存目录>/.pending-delete/<命名空间指纹>/`。保持原 endpoint、bucket、prefix，在原节点运行 `node services/api/dist/storage/object-admin.js retry`。命令会拒绝删除当前库仍引用的 ID。数据库与对象服务之间没有分布式事务。异常停机、丢失缓存卷或内存数据库可能遗留未记入队列的孤立对象，需运维对照数据库清单和备份单独核查。该命令不会批量扫描或清空 bucket。

## 模型发布与回退

在本机完成训练及离线评估后，使用有模型写权限的身份上传。命令验证模型格式及特征版本，在标准输出返回摘要。

```sh
node services/api/dist/storage/object-admin.js push-model ./trained.json
node services/api/dist/storage/object-admin.js pull-model "$BOTRANK_MODEL_SHA256" ./new-local-copy.json
```

第二行可选，执行前将 `BOTRANK_MODEL_SHA256` 设为第一行返回的 64 位小写 SHA-256，并选择一个未占用的输出文件路径。应用进程在启动或重载时依照原有的 `BOTRANK_MODEL_MODE` 选择规则、影子、实验或在线模式。设置摘要后优先使用哈希相符的 `BOTRANK_MODEL_FILE`，否则尝试精确摘要对应的对象。读取失败、摘要或结构不符时回到规则基线。未设置摘要时沿用原本地文件方式。回退可切换到之前已验证的摘要，或将模式设为 `rules`。本地模型验证与生产业务成效需要分开评估。

## 本地验收

常规测试使用绑定回环地址的临时服务器校验请求签名和消息摘要。单独安装的 S3rver 可以作为第二套真实 HTTP 对象存储运行。S3rver 3.7.1 不核对 SigV4 的签名值，所以两套测试互为补充。以下命令仅访问本机已安装的依赖，无需云服务。

```sh
BOTCAMP_TEST_S3RVER=/tmp/botcamp-s3-test/node_modules/s3rver \
  pnpm exec vitest run tests/postgres-objects.test.ts tests/postgres-ecs-objects.test.ts
```

ECS 专项将两种传输都接到本机回环服务，使用合成令牌核对两区路径、签名、身份轮换、到期、异常和拒绝错误配置。该项没有访问真实 ECS 身份服务或 AWS 账号。

设置 `BOTCAMP_TEST_POSTGRES_URL` 为隔离的本机测试集群时，还会在随机新建的独占 schema 上验证两个网关跨缓存读取及迁移，结束后清理该 schema。该测试不使用真实客户数据。接口行为和兼容服务的本机运行结果，无法替代特定线上厂商、证书、复制延迟、成本及容量的验证。
