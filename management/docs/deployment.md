# 部署与升级

启动台现有 NAS 使用项目根目录的授权服务与后台组合部署，实际入口和保留原数据的升级步骤见 [项目部署说明](../README.md#nas-部署准备与切换) 与 [运行配置迁入记录](../../docs/RUNTIME-SETTINGS-20261226.md)。下方单应用 Compose 是复制为独立新项目的通用方式，不用于替换现有组合栈。

## 默认部署

```sh
sh deploy.sh
```

相当于首次生成独立 `.env`，然后执行 `docker compose up -d --build --wait --wait-timeout 180`。

- `app`：唯一应用容器，Node 同时提供页面和 `/api/*`。
- `mysql`：独立 MySQL，通过 `COMPOSE_PROFILES=database` 启用，不对宿主机暴露端口。
- 只有应用暴露一个端口，默认 `18080`。
- 数据保存在 Compose 的 `mysql-data` 命名卷；Logo 作为受限图片数据存储在数据库，不需要单独上传目录。
- 应用以非 root 用户运行，根文件系统只读。日志输出到容器标准输出，Docker 按大小轮转。

初始化脚本不会覆盖已有 `.env`。首次启动执行迁移并创建超级管理员，后续启动只执行尚未应用的迁移并补充新增内置权限，不会重置密码、网站信息或菜单。更改 `ADMIN_PASSWORD` 不会重置已有管理员密码，请从个人中心修改。

`SESSION_HOURS` 只在数据库尚无会话策略时作为初始值。后续在基础设置维护 1–72 小时的登录有效期，重启不覆盖已保存值，已有会话的固定到期时间不延长。

第三方访问凭据使用 `.env` 的 `CONFIG_ENCRYPTION_KEY` 加密后存入数据库。脚本会生成独立密钥；已有配置缺少该变量时只补充新变量，不覆盖其他配置。密钥必须和数据库一起备份，不能仅修改变量来轮换已有密钥。密钥丢失时仍可登录管理后台，但需重新填写第三方凭据才能使用相关服务。

对象存储和邮件网关初始停用。需要使用时在“第三方配置”保存本项目的独立凭据，再手动启用和验证。BOS上传测试与邮件测试会真实写入存储或发出邮件，页面会明确说明；当前验收使用受控模拟提供方，没有使用现有项目的真实凭据。

首次构建依赖互联网。若 NAS 构建或下载较慢，可以在相同目标架构的电脑/CI 上构建应用镜像，推送到自己的镜像仓库，再在 NAS 设置 `ADMIN_IMAGE`，执行 `docker compose pull app` 和 `docker compose up -d --no-build`。本项目没有预置公共镜像，也没有自动发布流程。

## 复制为新项目

1. 复制源码，不复制 `.git`、`.env`、`node_modules`、`work` 或原项目数据卷。
2. 新建 `.env`，修改 `COMPOSE_PROJECT_NAME` 为该项目唯一名称。
3. 使用独立数据库/账号、独立随机密码、独立端口；修改站点名称和 Logo。
4. 添加自己的页面与 API，再构建部署。

`COMPOSE_PROJECT_NAME` 决定命名卷归属。已有实例不要随意更改，否则会连接到新的空卷；不同项目也不能共用同一个项目名。

## 连接已有 MySQL

先为新项目创建独立数据库和仅能访问该库的账号，再修改 `.env`：

```dotenv
COMPOSE_PROFILES=
DB_HOST=NAS上可达的数据库地址
DB_PORT=3306
DB_NAME=该项目独立库名
DB_USER=该项目受限账号
DB_PASSWORD=该账号密码
```

然后执行 `docker compose up -d --build --wait --wait-timeout 180`。`COMPOSE_PROFILES` 留空时不启动本模板的 MySQL 容器。应用会等待数据库就绪并自动应用本仓库迁移，所以不能指向已有业务数据库。

如果数据库也是其他 Docker 网络中的容器，需要给 `app` 接入可达的外部网络，或使用 NAS 的可达地址和端口。容器里的 `127.0.0.1` 只代表应用容器自身。远程数据库的网络和 TLS 应按实际环境配置；此模板默认设计为 NAS 本机私有数据库网络。

## HTTPS 和反向代理

- Cloudflare Tunnel、NAS 反代或现有入口只需转发到应用一个端口，无需新增 Nginx 容器。
- 正式 HTTPS 入口设置 `COOKIE_SECURE=true`。这时请通过 HTTPS 访问；普通 HTTP 不会发送安全 Cookie。
- `TRUST_PROXY` 只填写实际代理的 IP 或 CIDR，逗号分隔；默认不信任转发头。不得盲目设为任意来源，否则会影响登录来源和限流。
- 仅通过本机 Tunnel 转发时可以把 `APP_BIND=127.0.0.1`；需要局域网访问时使用默认 `0.0.0.0`。
- 前端放在域名根路径 `/`，接口保持 `/api`。本版不支持部署在 `/admin/` 之类的路径前缀下。

`/healthz` 检查进程，`/readyz` 检查数据库连通性。容器健康检查使用 `/readyz`。

## 异常收集与告警

每个项目部署自己的副本。启动时自动应用004至007异常迁移，保留历史表与事件，停用旧数据库上报凭据，并同步告警设置权限说明。`EXCEPTION_APP_ID` 为本项目稳定标识，`APP_RELEASE` 为后台当前发布版本；新项目生成器自动设置独立标识。异常环境由 `EXCEPTION_ENVIRONMENT` 指定，应用直启时未设置或留空跟随 `NODE_ENV`，Compose默认生产环境；预发布部署显式填写staging。

后台“异常告警”默认只收集。生产发信前需启用现有邮件网关，填写固定收件人和 HTTPS 后台根地址，再单独启用告警。服务端每 5 秒处理 MySQL 持久化通知任务，无额外 Worker 容器或 Redis。非生产事件不会自动发送真实邮件；执行器重启后可接管过期任务租约。

后台只保留异常记录、通知记录和告警设置。上报地址与鉴权凭据在受限 `.env` 或部署Secret中配置：

```dotenv
EXCEPTION_REPORT_URL=https://admin.example.com/api/exception-events/v1
EXCEPTION_INGEST_TOKEN=部署初始化生成的64位小写十六进制随机值
```

`npm run setup` 和 `sh deploy.sh` 首次初始化会生成独立凭据；旧环境只补缺失字段，不覆盖既有值或显式空值，不输出明文。上报地址需填写本项目可达的真实入口，默认空值表示暂未配置业务端发送地址。业务服务端使用同名部署变量和Bearer鉴权，浏览器不得获取凭据。凭据为空时拒绝业务端上报，后台自身自动采集仍正常。

更换凭据后，同步更新本项目业务服务端并重建相关容器；仅修改环境文件不会更新已运行实例。后台单应用可执行 `docker compose up -d --no-deps --no-build --force-recreate app`，多实例须全部替换，旧实例停止后旧凭据不再生效。不需要修改数据库或清空事件/任务。生产入口要求HTTPS，反向代理正确设置 `TRUST_PROXY`。详见[异常接入规范](exception-reporting.md)。

异常事件默认保留 30 天；已受理通知和无事件、无待处理任务的异常组至少保留 90 天后分批清理。未完成通知及其幂等记录保留以供人工处理。备份必须包含本项目数据库和配置加密密钥，才能恢复已经冻结的通知凭据。

## Komodo

在 NAS 为新项目新建独立目录和独立 Stack，使用本仓库 `compose.yaml`。先在目录运行一次 `sh deploy.sh` 生成受限 `.env`，或通过受限环境文件提供同名变量；设置唯一的 `COMPOSE_PROJECT_NAME`。

若 Komodo 从源码构建，工作目录必须是仓库根目录。若使用预构建镜像，设置 `ADMIN_IMAGE` 并选择不构建。当前只提供 Compose 兼容配置和操作说明，没有连接、修改或自动部署到任何现有 NAS Stack。

## 升级

1. 记录当前应用镜像 ID、版本和 `.env`，先备份数据库。
2. 更新本项目源码，阅读新增迁移，再执行 `sh deploy.sh`。
3. 检查 `docker compose ps`、`/readyz`，登录核对关键页面。

MySQL DDL 会隐式提交，迁移不是整批原子事务。迁移文件使用校验摘要且按序执行，历史迁移不能修改；新迁移必须考虑中断后可重试和旧版本兼容性。

## 备份与恢复

默认附带数据库时，在项目目录执行：

```sh
mkdir -p backups
umask 077
docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysqldump --single-transaction --no-tablespaces -u"$MYSQL_USER" "$MYSQL_DATABASE"' > backups/database.sql
```

备份还应包含受限 `.env` 和目标应用镜像版本。备份文件包含管理员摘要、会话摘要和日志，应存入受限目录，不提交 Git。

恢复前确认目标是准备恢复的独立数据库，按需要停止应用写入，再通过 MySQL 客户端导入已验证备份。恢复会覆盖数据，不提供自动执行的恢复命令。代码回退不等于数据库回退；不兼容迁移需要配套恢复方案。不得使用 `docker compose down -v` 作为升级或排障步骤。
