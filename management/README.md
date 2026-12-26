# 启动台管理后台

基于 [Common Admin Foundation](https://github.com/moyuuuuuuuuuuu/common-admin-foundation) 的启动台专属后台。来源提交 `1428413a8385380c8273c6740e76abaff6c88bea`，保留底座及上游 MIT 授权。来源仓库没有修改。

后台使用 Vue / Element Plus / Fastify。本项目使用一个独立 MySQL 库：后台表为 `admin_*`，授权业务表为 `licensing_*`；业务仍由 `licensing-service/` 经私有管理通道处理，后台不直接改写业务表或读取签发私钥。

## 页面与配置

共 17 个页面入口，另有个人中心、改密和退出：

- 数据统计：用户、设备、有效订阅人数与覆盖率；新增/累计趋势、订阅构成、设备状态和每日明细，支持 7/30/90 天及自选日期。
- 业务管理：用户管理、设备管理、授权管理、操作记录、订单查询、支付通知核查。
- 系统管理：管理员、角色、菜单、权限、基础设置、第三方配置。
- 安全审计：操作日志、登录日志、在线会话、异常告警。

基础设置包含网站名称、后台标题和 Logo；同页可维护月付金额、正式付费发布时间，查看固定年价、优惠期、试用天数、席位和最长离线授权规则。业务配置独立使用 `launchpad.settings.read/write` 权限，不能仅凭更换 Logo 的权限调整价格。固定产品规则只读，订单及支付通知首轮只读核查。

BOS、邮件网关在第三方配置维护；告警收件人和开关在异常告警维护。基础设置新增登录有效期（1–72 小时），仅影响新登录，已有会话的到期时间保持。`SESSION_HOURS` 只用于首次补齐数据库配置，后续重启不覆盖后台保存的值。数据库连接、配置加密密钥、签发密钥、代理和管理通道凭据仍为启动参数。

组合部署通过 `LAUNCHPAD_MAIL_SOURCE=management` 让业务验证码邮件读取后台当前邮件配置；启停、项目名称和凭据变更在下一次能力查询或发送时生效，不再回退到旧凭据文件。旧环境升级应先完成数据库迁移和后台初始化，再执行一次性导入，最后切换授权服务：

```sh
# 在新管理镜像 /app 内，传入原数据库和原 CONFIG_ENCRYPTION_KEY；/config 只读挂载原配置卷。
node scripts/import-legacy-mail.mjs /config/service.json
```

此命令仅兼容现有固定 `project-mail` 网关，把旧项目凭据加密写入尚未维护的邮件配置，并记录一次性标记。重复执行先检查标记，不再依赖旧文件；后台已有配置时保留其当前值。原文件保持不变，命令不发邮件。运行前须已执行新版本的 `migrate` 和 `initialize`，本命令不会自动建表。整库备份必须包含 `admin_session_settings`、`admin_configuration_imports` 和 `admin_integrations`，并另外保管原加密密钥。

## 本地隔离验收与预览

需要 Node 24+、Docker、Docker Compose v2；Windows 浏览器测试使用已安装的 Edge。在本目录执行：

```sh
npm ci
npm run test:db
npm run check
npm test
npm run build
npm run test:ui
```

数据库仅为本项目独立 `launchpad_management_test`，受限账号同名，宿主端口 `127.0.0.1:34128`。API、UI、容器验收串行使用该库，不连接生产或来源底座数据库。

预览可运行 `npx tsx tests/serve.ts`，访问 `http://127.0.0.1:36128`。账号和随机密码只在本机 `work/test.env` 查看。预览使用同一隔离 MySQL 中随机前缀的业务表、临时签发密钥和 `example.test` 虚构账户，不调用真实邮件或支付；正常退出时清理自身前缀的临时业务表。此入口不用于公开部署。

## 接入本机实际开发服务

```sh
npm run setup
```

首次生成独立 `.env`、加密密钥及 `work/bridge/token`，不覆盖已有值，不输出凭据。将 `.env` 中数据库连接改为本项目专用开发 MySQL，再执行 `npm run dev`（前端 5173，后台 API 8080）。相对凭据路径以 `management/` 为基准。

原授权服务仍按项目现有方式配置 `LAUNCHPAD_LICENSE_CONFIG`，传入与后台相同的 `DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD`，额外设置：

```text
LAUNCHPAD_MANAGEMENT_TOKEN_FILE=<management/work/bridge/token 的绝对路径>
LAUNCHPAD_MANAGEMENT_PORT=7195
```

然后从项目根目录用 Node 24+ 启动 `node licensing-service/server.mjs`。管理通道只监听 `127.0.0.1:7195`，双方共享本项目独立随机凭据。启用此通道后，原单管理员 Web 监听器不再启动；原客户 `/v1/*` 接口与本机受控运营工具保留。

## NAS 部署准备与切换

2026-12-26 已按授权完成 NAS 迁移和上线，见 [实际上线记录](../docs/MYSQL-DEPLOYMENT-20261226.md)。以下为通用部署方式；既有环境后续操作仍需按其数据与维护窗口执行。

1. 备份配置、管理员凭据及旧 SQLite，停止旧服务后使用 MySQL 导入工具迁入空的目标业务表，核对后再启动。新服务发现旧 SQLite 但无导入标记会拒绝启动，防止误启空账。旧 `prepare-nas-deployment.mjs` 的 SQLite 自动恢复入口已停用，使用下方 Compose 和匹配的 MySQL 操作流程。
2. 从项目根目录运行 `npm run setup --prefix management`。使用本项目独立 MySQL 库/账号，授权服务和后台共用一个 `DB_NAME`。设置正式 HTTPS 的 `COOKIE_SECURE=true`，只信任实际代理地址；不要复用其他项目的数据库和凭据。
3. 设置 `LAUNCHPAD_IMAGE`、`LAUNCHPAD_EDGE_IMAGE`、`LAUNCHPAD_ISSUER` 等现有服务变量及独立后台 `ADMIN_IMAGE`。在源码仓库根目录使用两个 Compose 文件，明确保留原项目名：

```sh
docker compose -p launchpad-licensing-staging --env-file management/.env -f deploy/licensing/compose.staging.yaml -f deploy/licensing/compose.management.yaml build management
docker compose -p launchpad-licensing-staging --env-file management/.env -f deploy/licensing/compose.staging.yaml -f deploy/licensing/compose.management.yaml up -d --wait
```

不要把 `management/.env` 的独立项目名用于创建第二套原授权服务实例。原配置卷 `launchpad-licensing-staging-config` 和运行数据卷 `launchpad-licensing-staging-data` 保持原名。新增本项目共用 MySQL 和管理凭据卷，MySQL 不映射宿主端口。

管理容器与授权服务共享网络命名空间，内部管理通道只监听 loopback，不映射到宿主机。组合部署保留后台 `127.0.0.1:18097`，由 edge 8081 转发到新后台 8088；客户接口仍为 `127.0.0.1:18096`，现有域名和 Tunnel 路由保持。通用配置额外提供 18098 直连入口，当前 NAS 专用覆盖不发布该端口。后台根路径 `/` 同时提供页面与 `/api/*`，不使用 `/admin/` 前缀，旧 7194 管理监听器不再启动。管理上传上限 24 MiB，客户 API 的 16 KiB 边界保持。

`management-init` 只在本项目新命名卷中生成独立随机凭据，重启保留原值；运行无网络、只读根文件系统。不要删除或重新生成正在使用的凭据卷。

### 保留原管理员身份

在原服务维护窗口停止旧实例后，使用其当前配置和数据卷，在受控环境执行：

```sh
node licensing-service/export-admin.mjs /config/service.json /private/current-admin.json
```

导出优先读取数据目录中页面改密后的生效摘要，拒绝覆盖已有输出文件，不输出摘要或密码。然后将该文件以只读方式提供给新后台的受控导入命令：

```sh
node --env-file=.env apps/server/dist/import-legacy.js /private/current-admin.json https://launcher-manager.moyuu.ink
```

此命令在 `management/` 或管理镜像的 `/app` 执行；容器部署通过受限环境传入同一后台数据库配置。只允许向已经初始化、但尚未登录或使用的新后台导入一次；不覆盖已经使用的管理员体系。导入前不要登录新后台。首次以原密码成功登录后，服务端转换摘要格式，密码本身不变。导出文件属于敏感资料，移交后按运维流程清理，不进入源码或部署包。

### 业务配置与回退

已有部署价格首次导入保留实际值及未配置状态。后台首次保存前，部署价格变更仍可生效并推进版本；首次保存后，MySQL 中保存的业务配置成为读写来源。修改附带版本和原因，冲突返回 409；重启、备份恢复保留配置，历史冻结报价不改写。配置变更不开启真实支付。

业务修改由授权服务 MySQL 事务及业务审计负责，后台操作日志另记；虽然共用一个库，两次服务调用仍不是一个原子事务。业务通道超时先查询结果，手动订阅重试沿用原授予编号。

回退只切回后台入口和兼容镜像，不用旧业务数据库覆盖已经发生的账户、授权、订单或配置变更。回退单管理员入口会失去新角色权限，需要按维护窗口和既有管理员凭据明确处理。

### 异常与第三方

底座自身接口与已登录页面错误继续使用原异常收集。原授权服务通过 `EXCEPTION_REPORT_URL`、`EXCEPTION_INGEST_TOKEN` 适配同一 HTTP/JSON 合同，只发送固定安全摘要，不发送原始异常文本、客户请求体或凭据；地址留空时不发送。发送为有界的尽力上报，不代替业务账本和支付回执的持久化。真实邮件告警默认关闭。

BOS、邮件网关须填写本项目独立凭据；本轮仅通过受控提供方验证，不发送真实邮件、不上传云文件、不接入真实收款。

更多菜单、权限、配置与验收说明见 [接入评估](../docs/ADMIN-FOUNDATION-MIGRATION.md) 和 [验收记录](../docs/ADMIN-FOUNDATION-VERIFICATION.md)。

旧 `admin/dev-server.mjs` 的 SQLite 演示入口已明确停用，旧页面源码仅用于历史兼容参考。当前后台的 API、浏览器和容器验收均从 `management/` 执行。业务 MySQL 连接、停机导入和 JSON 快照操作见 [MySQL 迁移步骤](../docs/MYSQL-MIGRATION.md) 与 [授权服务说明](../docs/LICENSING-SERVICE.md)。
