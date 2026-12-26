# 服务端统一 MySQL 与旧数据迁移

当前代码中，同一项目、同一环境只使用一个 MySQL 数据库。授权业务使用 `licensing_*` 表，管理后台使用 `admin_*` 表，两个服务使用相同的 `DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER` 和 `DB_PASSWORD`。项目之间、环境之间保持隔离。

客户端本地配置和配对存储不在此次迁移范围内。`licensing-service` 运行时不再创建或读写 SQLite；只有一次性导入工具和用于验证该工具的旧版夹具使用 SQLite。

2026-12-26 已完成代码推送、NAS 真实数据迁移和新后台上线。实际镜像、备份、数据核对与 NAS 端口覆盖见 [上线记录](MYSQL-DEPLOYMENT-20261226.md)；实现与隔离回归见 [联合验收记录](ADMIN-FOUNDATION-VERIFICATION.md)。

## 数据与事务

- MySQL 业务迁移版本从 `1` 开始，与旧 SQLite 的 `1`～`5` 版本号分开。业务迁移有独立校验记录，不修改后台历史迁移。
- 业务操作使用异步 InnoDB 事务。财务时钟行锁在不同连接、不同服务进程间串行业务事务，保留原有幂等、席位限制与时钟下限；内部嵌套操作使用保存点。
- 订单的单个待处理槽位使用生成列及唯一约束，交易号、下单请求、通知事件等保留唯一性约束。
- 业务仍由授权服务处理。后台通过私有管理通道调用它；共用数据库不会把两个 HTTP 调用自动变成一个事务。超时后先核对结果，重试沿用原幂等编号。
- `dataDir` 继续保存本机运行文件、管理 Socket 和兼容管理员凭据。它不再保存新的业务账本；原有配置卷、签发密钥、认证密钥与运行数据卷不能随意删除。

## 新环境

准备本项目独立 `.env`、MySQL 账号和验收过的镜像后，从仓库根目录使用两个 Compose 文件：

```sh
docker compose -p launchpad-licensing-staging --env-file management/.env \
  -f deploy/licensing/compose.staging.yaml \
  -f deploy/licensing/compose.management.yaml up -d --wait
```

合并配置只有一个 `management-mysql` 服务、一个 `DB_NAME`，MySQL 不映射宿主端口。组合部署保留后台域名原 loopback 18097，由新版 edge 配置转发到 management 8088；18098 仍可作为直接内部入口，客户 API 18096 保持。不要把“后台专用数据库”理解为另建一份业务库。原始 `compose.staging.yaml` 及旧 NAS 自动交接工具不再是本版单独部署入口；使用当前合并配置和 [后台部署说明](../management/README.md)。

新环境没有旧 SQLite 文件时，授权服务初始化空业务表，后台按自己的迁移初始化 `admin_*`。已有 SQLite 文件但目标没有导入标记时，启动检查和授权服务都会拒绝启用空业务账本。

## 已有 SQLite 环境

这是一项需要另行部署授权和维护窗口的操作。先完成备份和镜像准备，不在服务仍接收写入时执行导入。

1. 记录旧镜像、实际 Compose 项目名、配置卷和数据卷。使用与旧库匹配的旧工具取得一致性备份，同时备份配置、签发密钥、认证密钥及当前管理员凭据。保留原文件及旧镜像。新 `operations.mjs` 的备份格式为 MySQL JSON，不能用它备份旧 SQLite。
2. 停止旧授权服务及其流量入口，确认不会再有旧进程写入 SQLite。目录占用检查仅辅助发现本机冲突，不能代替维护窗口和对旧容器状态的确认。
3. 配置新镜像和本项目共用 MySQL。目标可以已有 `admin_*` 表，但 `licensing_*` 业务表必须为空，不能先登录或使用新业务服务制造另一套数据。
4. 只启动 MySQL，再以同一 Compose 项目和数据卷运行导入工具。例如，使用当前合并配置：

```sh
docker compose -p launchpad-licensing-staging --env-file management/.env \
  -f deploy/licensing/compose.staging.yaml \
  -f deploy/licensing/compose.management.yaml up -d management-mysql

docker compose -p launchpad-licensing-staging --env-file management/.env \
  -f deploy/licensing/compose.staging.yaml \
  -f deploy/licensing/compose.management.yaml run --rm --no-deps \
  licensing node licensing-service/import-sqlite.mjs /data/licensing.sqlite
```

这里的 `/data/licensing.sqlite` 必须是原数据卷中的真实来源；不要创建一个空 SQLite 文件代替它。导入工具从容器环境读取数据库配置，不需要签发私钥，也不会打印密码摘要、会话或支付原文。

导入工具支持旧 SQLite schema `1`～`5`，只读校验来源完整性和外键，拒绝未支持的表、视图或触发器。它在一个 MySQL 事务内复制数据、逐表核对完整内容并写入来源指纹；中途失败会回滚业务数据，保留旧文件。相同来源重复执行返回 `duplicate: true`，不同来源或非空业务目标会拒绝覆盖。DDL 初始化本身会隐式提交，失败时可能留下空表，可修复原因后重试。

5. 记录导入结果中的逐表数量，核对用户与登录、设备与修订号、订阅账期、订单、支付通知及业务配置。原管理员迁入后台的步骤另外见 [保留原管理员身份](../management/README.md#保留原管理员身份)。
6. 启动新服务，在隔离入口验证后再恢复流量。支付通知执行器会按原规则恢复处理待办，所以启动后的通知状态和业务数量可能正常变化；导入完成时的数量才是迁移基线。不要把旧 SQLite 文件删除作为启动前提，导入标记会允许保留原文件。

## 备份和恢复

正式备份应覆盖整个共用 MySQL 库，包括 `admin_*` 和 `licensing_*`，并另外保存配置加密密钥、签发密钥、认证密钥与必要运行配置。当前合并 Compose 的数据库服务名是 `management-mysql`，可在项目根目录使用下面的整库备份形式；目标文件名应每次独立指定，且不得覆盖已有备份：

```sh
mkdir -p backups
umask 077
docker compose -p launchpad-licensing-staging --env-file management/.env \
  -f deploy/licensing/compose.staging.yaml \
  -f deploy/licensing/compose.management.yaml exec -T management-mysql \
  sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysqldump --single-transaction --no-tablespaces --set-gtid-purged=OFF -u"$MYSQL_USER" "$MYSQL_DATABASE"' \
  > backups/launchpad-YYYYMMDD.sql
```

恢复前必须确认目标库和维护窗口；其他密钥及恢复注意事项见 [后台备份说明](../management/docs/deployment.md#备份与恢复)。

`licensing-service/operations.mjs` 额外提供业务 JSON 快照，用于业务核查与隔离恢复验证：

```sh
# 在已带有正确 DB_* 环境变量的授权服务容器内执行
node licensing-service/operations.mjs backup /data/business-snapshot.json
node licensing-service/operations.mjs notifications --state review --limit 20
```

快照使用只读一致性事务，不推进业务时钟，目标文件已存在时拒绝覆盖。JSON 含有敏感业务资料，应按私有备份管理。恢复调用为 `node licensing-service/operations.mjs restore <快照路径>`，只允许恢复到明确配置的空业务目标；已有记录时会拒绝覆盖。业务快照不包含后台表、密钥和配置，不能代替整库备份。

一旦新 MySQL 接受了业务写入，不能直接切回旧 SQLite 或用旧文件覆盖它。回退需要使用兼容 MySQL 的代码，并核对恢复点之后的订单、退款、授权修订和后台操作。禁止通过删除数据卷、降低修订或清空业务表来回退。
