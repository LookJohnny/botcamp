# 本机 PostgreSQL、pgvector 与 Redis

[Compose 示例](../docker-compose.postgres.yml) 适合在一台受信主机上新建私有工作区。API 默认仅监听宿主机的 `127.0.0.1:4020`，数据库和 Redis 只在 Compose 内部网络上互通。API 另接普通网桥，允许向外连接。容器间未配置 TLS，跨主机部署需另行设置网络隔离、证书和访问控制。旧工作区不会被自动迁入。

## 初始化

需要 Docker Compose v2、OpenSSL 以及本地镜像 `pgvector/pgvector:pg17`、`redis:8.0-alpine` 和 `botcamp:local-postgres`。建议按核验过的镜像摘要固定版本。可在仓库或解压后的便携包根目录使用 `docker build -t botcamp:local-postgres .` 预构建 API。源码构建需要 Node 24 基础镜像和依赖源，便携包构建使用自带的运行依赖。以下启动命令不拉取镜像。

在仓库或便携包之外生成一次密钥。保留输出的目录路径。后续运行只需把 `BOTCAMP_SECRETS_DIR` 指向原目录，避免再次生成。Compose 本地文件密钥使用绑定挂载，目录权限 0700 保护宿主机文件，容器中不同的运行用户可以读取各自挂载的只读文件。

```sh
set -eu
umask 077
export BOTCAMP_SECRETS_DIR="$(mktemp -d "$HOME/botcamp-secrets.XXXXXXXX")"
for name in admin app redis key; do
  openssl rand -hex 32 > "$BOTCAMP_SECRETS_DIR/$name.pass"
  chmod 0444 "$BOTCAMP_SECRETS_DIR/$name.pass"
done
printf '%s\n' "$BOTCAMP_SECRETS_DIR"
```

在仓库或便携包根目录启动。若端口占用，先设置 `export BOTCAMP_LOCAL_PORT=4021`。确保初始化脚本可被容器内的 postgres 用户读取和执行。

```sh
chmod 0755 deploy/postgres/init-app.sh
export COMPOSE_FILE=deploy/docker-compose.postgres.yml
docker compose config --quiet
docker compose up -d --pull never --no-build --wait
docker compose ps
curl -fsS "http://127.0.0.1:${BOTCAMP_LOCAL_PORT:-4020}/readyz"
```

数据库入口只在空卷上执行 [初始化脚本](init-app.sh)。`admin.pass` 只挂载到数据库容器，用于建立数据库和安装 public.vector。API 使用 `app.pass` 对应的 botcamp_app。该角色拥有 botcamp schema，在数据库级只授予连接和临时表权限，不能创建其他 schema、数据库或角色，也不能绕过行级安全策略。用下列命令核对当前用户、schema、数据库 CREATE 权限、超级用户、行级安全豁免和扩展版本。前两项应为 botcamp_app 和 botcamp，三项权限均为 f。

```sh
docker compose exec -T db sh -ec '
  export PGPASSWORD="$(cat /run/secrets/pg_app)"
  exec psql -X -h 127.0.0.1 -U botcamp_app -d botcamp
' <<'SQL'
SELECT current_user, current_schema(), has_database_privilege(current_database(), 'CREATE'),
       rolsuper, rolbypassrls, (SELECT extversion FROM pg_extension WHERE extname='vector')
FROM pg_roles WHERE rolname=current_user;
SQL
```

Redis 只用 `redis.pass` 的专用账户在一个命名频道上发送失效通知，未持久化业务数据。API 独立使用 `key.pass` 验证通知。更换 PostgreSQL 密码时须先安排停机并在数据库执行密码轮换，单独更换密钥文件不能更新已有数据库角色。API 启动脚本从挂载文件读取连接参数，另行执行的 `docker compose exec` 命令不继承这些参数。

## 数据和恢复

* `docker compose down` 停止服务并保留命名卷。不要加 `-v`。分别备份 pg_data、api_data 和密钥目录。迁移或恢复前停止写入，在独立目标验证数据与附件后再切换。
* 需要导入原 SQLite 数据时先读 [迁移与反向恢复](../../docs/postgres/migration.md)。在有 Node 24 和数据库网络访问的管理机上运行 `scripts/postgres-migrate.mjs`。便携包已编译，无需 pnpm。迁移要创建独立 schema，运行账户默认无此权限。请在独立目标上给迁移账户临时授权，切换前确认 schema 和其中的对象归运行账户所有并收回临时权限。不要将数据库管理员凭据交给 API。
* 默认附件写入 api_data。启用自托管 S3 时按 [对象存储说明](../../docs/postgres/objects.md) 先同步并核验已有文件，再用私有 Compose 覆盖配置向 API 提供 `BOTCAMP_OBJECT_STORE=s3`、HTTPS 服务地址、桶、独立前缀、区域和专用密钥。密钥只应交给 API，可在启动脚本中从额外挂载的密钥文件读取。切换前仍需单独备份对象和本地卷。
* 进一步参考 [向量检索](../../docs/postgres/vector.md)、[Redis 通知](../../docs/postgres/redis.md) 和 [查询与索引](../../docs/postgres/query.md)。
