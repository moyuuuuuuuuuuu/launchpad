# 2026-12-26 NAS MySQL 与新后台上线记录

本文记录首次 MySQL 切换。随后已完成 [登录有效期、旧邮件配置迁入与再次部署](RUNTIME-SETTINGS-20261226.md)，当前应用版本以该记录为准。

已按用户授权推送并部署到既有 `launchpad-licensing-staging` Stack。管理后台为 <https://launcher-manager.moyuu.ink>，客户 API 健康入口为 <https://launchpad-api.moyuu.ink/healthz>。管理员为 `moyuu`，使用用户本次指定的密码；密码、数据库密码和加密密钥不进入源码或本文。

## 实际版本与架构

`main` 的应用代码发布提交为 `f485f98fbb19c30988e4b350da02af404ed57a11`。业务 MySQL 迁移首先发布为 `05d8be6da12feed94707a3bfd069969ac0fbcf58`；后续提交只修复后台首次初始化及其回归用例，许可服务源码未改变，沿用已验收的许可镜像。

| 组件 | NAS 镜像 | Docker config ID |
| --- | --- | --- |
| 许可服务，Node 24.23.0 | `launchpad-licensing:05d8be6` | `9f205e90cc83c964c018ccdd14a70729aba46d2cce50d68d0c3e1936762b732d` |
| 管理后台，Node 24.15.0 | `launchpad-management:f485f98` | `ae4ab7c36c0d5b0b61d47f1a771505c24fe8f442535bc2dadbbc5ed71366940c` |
| 项目数据库 | `mysql:8.4` | `ee241324a55f4651d8601d3dcd4a294c5d6c363c46263f7e8d542bbc9c0deacc` |
| 既有 edge，挂载新版代理配置 | `launchpad-licensing-staging:ad3dc0563d938c47-edge` | `7adcbadb31cb9503eaae756b09a6e2c6257383b2aa6fd9b94af2875c3d695bab` |

以上均为 SHA-256，NAS 使用 config ID；本机 containerd 的 manifest/index ID 与它不同。两应用镜像的 `org.opencontainers.image.revision` 及各自 `APP_RELEASE` 已读回，与对应镜像源码提交一致。

- 同一项目、同一环境只有一个 `launchpad_management` MySQL 数据库，许可 `licensing_*` 与后台 `admin_*` 共库，MySQL 不发布宿主端口。业务 schema 为 1，后台完整迁移为 001～010。
- 原配置卷、原数据卷及签发身份保留。新增本项目独立 MySQL 卷和管理通道凭据卷。客户端本地 SQLite/配对存储不在此次变更范围。
- 保留原 Tunnel 路由：客户 API `127.0.0.1:18096`，后台 `127.0.0.1:18097`。后台经 edge 8081 转发到新管理服务 8088，旧 7194 管理监听器不再启用。
- NAS 的 18098 已被其他服务占用，项目专用 `compose.nas.yaml` 用 `ports: !override` 只保留 18096/18097；未停止占用者。仓库通用 Compose 的可选 18098 不是这台 NAS 的实际入口。
- 管理上传上限 24 MiB、超时 65 秒；客户 API 仍为 16 KiB。启用安全 Cookie，后台只信任 loopback 代理地址。

## 数据保留和备份

维护开始记录为 `2026-12-26T09:01:25Z`；公网恢复后的最终代理检查及备份记录完成于 `09:11:07Z`。先停止本 Stack 的旧 edge 和许可服务，旧匹配镜像执行独占 SQLite 一致性备份，并恢复到新目录校验，再归档原配置和整个数据卷。原 SQLite 文件与旧镜像均保留。

停写基线、导入工具返回值及 MySQL 导入后的逐表数量一致。导入工具在一个事务内执行完整行内容规范化比对后才提交，未清理或重新创建真实账户。

| 表（省略 MySQL 的 licensing_ 前缀） | 原记录数 | 导入记录数 |
| --- | ---: | ---: |
| accounts | 2 | 2 |
| devices | 2 | 2 |
| manual_subscriptions | 2 | 2 |
| sessions | 7 | 7 |
| verification | 1 | 1 |
| rates | 2 | 2 |
| device_challenges | 5 | 5 |
| audit | 13 | 13 |
| meta | 1 | 1 |
| trial_devices / periods / refunds / billing_events / device_revocations / purchase_orders / payment_notifications | 各 0 | 各 0 |

启动后除 `meta` 增加导入标记与 `management-pricing-v1` 两项而变为 3 行外，其余 15 张业务表数量保持。有效订阅去重覆盖 2 人，设备绑定 2 台。原服务配置 SHA-256 保持 `6515d63f00394ee68283b99ea3c24709b69096902c910d28a376750893d878a1`，签发标识仍为 `launchpad-prelaunch-20261206`。

NAS 私有交接目录为 `/volume1/docker/komodo/stacks/launchpad-licensing-staging/releases/management-mysql-20261226`。其中：

- `/data/pre-mysql-05d8be6.sqlite`：原数据卷内的独占旧账本快照；`/data/restore-check-05d8be6` 为新目录恢复校验结果。
- `private/cold-backup/config-and-data.tgz`：原配置/密钥和完整旧数据私有归档，SHA-256 为 `b8a76c20a40c13925ae7e4b0236d34f40ce8cfecbda0a303d5ebfd0de71ceca2`。导入前重新校验摘要并验证 tar 可读。
- `private/cold-backup/mysql-after-migration.sql`：迁移后共用 MySQL 整库一致性备份，包含后台与许可表；使用 `--single-transaction --no-tablespaces --set-gtid-purged=OFF`。
- `private/deployment.env` 与私有备份目录限制访问；未配置 HTTP 文件服务。源码、日志和 Git 不包含这些秘密。
- `audit/` 保存不含身份明细的冻结/导入/启动后聚合值、镜像摘要和检查结果。

## 验证与已解决问题

- 独立发布树重新安装与构建；固定 Node 24.23 Linux 账户客户端 10 项和部署包 7 项，17/17 通过。许可业务之前分批回归与 Linux 平台补验见 [联合验收记录](ADMIN-FOUNDATION-VERIFICATION.md)，不冒称一次全量执行。
- 真实全新后台库暴露迁移预置菜单与首次初始化重复插入 `/integrations`。旧测试在迁移后删除菜单，只手工模拟统计页，遗漏了真实首次路径。修复提交 `f485f98` 对三项明确的迁移预置页严格核对定义后复用并补齐目录归属；冲突仍拒绝并回滚。没有删除生产菜单或清空后台表。
- 修复后使用受限测试库从完整 001～010 迁移开始，包含冲突回滚、首次管理员及完整菜单断言，后台 51/51、类型检查和构建通过；最终后台镜像重新构建、校验并传入 NAS。
- NAS 内指定管理员真实登录、Secure/HttpOnly/SameSite Cookie、17 个完整页面组件、30 天统计及基础/业务配置检查通过。诊断会话退出并确认失效。
- 公网独立 HTTPS 登录与退出、17 菜单、账户/设备/授权列表数量、统计 `[2,2,2,100%]`、订单/通知空列表通过。API 健康 200、未登录 401、错误 Origin 403；邮件已配置、付款关闭、issuer/seat3/trial7 保持。
- 最终线上浏览器逐一打开 17 个实际页面，均加载成功。统计页 3 个 canvas、7 天筛选和累计切换正常，1280 像素视口无页面横向溢出，浏览器控制台无错误。基础配置与上述业务配置一致，全程只读；线上统计页已打开供用户验收。本机截图保存在 `management/work/screenshots/production-statistics.jpg`、`production-settings.jpg`，未纳入 Git。
- 旧账本只读卷检查遇到 WAL sidecar 无法创建的问题，在停止旧写入的前提下让数据卷供 SQLite 管理 sidecar，数据库仍以只读方式打开；随后快照、恢复和归档检查通过。

## 后续部署与边界

Komodo 已保存指向 `source-f485f98` 的 Compose include 与 NAS 专用覆盖文件，秘密通过受保护 env 文件注入。已实际运行一次新 Deploy：Pre Deploy 只核查固定镜像和配置，Post Deploy 只读检查当前 API/后台与端口，不执行 SQLite 导入或旧备份恢复。六个服务中四个持续运行，`init` 与 `management-init` 正常退出并加入 Ignore Services。自动拉取、自动构建、Destroy Before Deploy 和自动更新保持关闭。

这仍是原有预发布环境：月费与正式付费起点保持未配置、真实收款关闭，未切换正式签发根或客户端信任根。BOS、邮件及告警运营项已有后台入口；数据库连接、加密/签发密钥、代理边界等保留部署配置，`SESSION_HOURS` 仍为部署参数。

MySQL 已成为业务事实来源，不能直接切回旧 SQLite 镜像。后续回退须使用兼容 MySQL 的代码及一致恢复点，核对恢复点后的业务写入；不得删除卷或清空真实业务表。
