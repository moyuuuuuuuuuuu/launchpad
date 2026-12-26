# 中心授权服务：实现、部署与恢复

- 当前代码使用 MySQL，与新管理后台共用本项目、同一环境的一个数据库；业务表为 `licensing_*`，后台表为 `admin_*`。切换与导入见 [MySQL 迁移说明](MYSQL-MIGRATION.md)。
- 2026-12-26 已推送并完成 NAS 真实 SQLite → MySQL 迁移与新后台部署，原用户、设备和订阅完整保留；版本、备份及公网验证见 [本次上线记录](MYSQL-DEPLOYMENT-20261226.md)。
- 对应规则：[产品与收费方案](PRODUCT-AND-PRICING.md)、[开发与上线清单](DEVELOPMENT-ROADMAP.md)。
- 账户、设备证明、3 席位、主动试用、可信账本、签发、撤销、固定订单与通知恢复保留；客户 HTTP 不开放支付或管理方法。真实支付与完整商业上线验收未完成，`paymentsEnabled: false`。
- 新 [管理后台](../management/README.md) 提供权限、业务管理和真实数据统计，通过私有管理通道调用授权服务；旧后台仅为兼容入口，启用管理通道时不再启动旧 Web 管理监听器。

## 1. 模块与运行环境

`licensing-service/` 使用 Node.js 24+、MySQL 8.4、锁定版本的 `mysql2` 和 Node 密码学模块。先执行 `npm ci --prefix licensing-service`；部署包包含依赖锁，容器构建使用 `npm ci`。电脑控制端的运行时不随此次服务端迁移更改。

部署规则固定 Node 24.23.0；本次 Windows 服务回归使用该版本，Linux 文件权限与 Unix 管理通道另用本机缓存的 Node 24.15.0 容器补验。部署默认镜像仍按 `deploy/licensing/runtime.json` 固定版本；Linux 补验不代表验证了另一版本的生产发布。MySQL 业务迁移版本从 1 开始，与旧 SQLite schema 1～5 分开。

| 文件 | 职责 |
| --- | --- |
| `auth-crypto.mjs` | 密码散列、验证码摘要、设备公钥规范化及签名证明 |
| `database.mjs` / `mysql-schema.mjs` | MySQL 连接、业务表迁移、时钟行锁与嵌套保存点 |
| `import-sqlite.mjs` | 停旧服务后一次性只读导入 SQLite，空目标校验及全事务内容核对 |
| `management-bridge.mjs` | 本机私有业务管理通道 |
| `business-settings.mjs` / `admin-statistics.mjs` | 持久化业务配置及真实聚合统计 |
| `service.mjs` | 账户、席位、试用、付款 / 退款账本与签发 |
| `purchase-orders.mjs` | 可信报价冻结、订单去重、确认关单与付款原子入账；不对客户 HTTP 开放 |
| `payment-notifications.mjs` | 已验证回执持久保存、自动恢复、退款优先与核对队列；不对客户 HTTP 开放 |
| `http.mjs` | 仅用户可用的明确路由、来源校验、限流和响应脱敏 |
| `config.mjs` / `server.mjs` | 显式配置、邮件适配器、启动与停止 |
| `operations.mjs` | MySQL 业务 JSON 一致性快照、空目标恢复及只读通知核查 |

账期计算复用 `agent/subscription-policy.mjs`，签名复用 `agent/license-credentials.mjs`，不能维护另一套互相冲突的业务规则。

## 2. 账户与设备流程

1. 用户填写邮箱并请求注册验证码，邮件适配器确认接受发送后才返回挑战编号。未配置或发送失败返回 503，不在接口或日志里显示验证码。
2. 验证码 10 分钟有效、最多 5 次尝试、单次使用。密码为 12–128 字符，使用带独立随机盐的 scrypt 保存；恢复密钥和会话只存摘要。
3. 注册 / 恢复时返回一次随机恢复密钥，客户端应让用户保存。恢复账户会更换密钥、撤销旧会话，保留订单、设备和已购权益。
4. 会话有效 7 天，同账户最多保留 10 个会话；请求使用 `Authorization: Bearer …`，不使用环境 Cookie，也不接受 URL 中的凭据。
5. 控制设备生成自己的 P-256 密钥，私钥保留在原生安全存储。向服务获取挑战，在设备签名后提交试用或激活。
6. 试用由用户明确选择。客户端须在成功连接电脑、身份保存成功后调用；仅注册和登录不计时。服务按账户及已使用的设备公钥记录 7 天试用，不因重复激活延长。
7. 激活和试用在数据库事务里检查 3 个活动席位。电脑不单独计费。解绑保留原设备记录、增加授权修订并生成签名撤销结果。
8. 已激活设备可凭私钥证明刷新，不需要长期保存账户密码或账户会话。刷新也能取回退款或解绑后的签名状态。
9. 迁移到其他账户前，原账户须先解绑。旧 SQLite schema 2 引入的跨账户撤销记录已迁入 MySQL，继续在事务中保留旧账户精确签名撤销凭据，每设备最多 32 个历史账户；激活和后续私钥刷新返回 `priorAccountRevocations` 链。客户端先验证并保存撤销链，再保存更高修订的新授权，修复服务接受但本机保存失败，以及跨过中间账户的恢复。

设备标识是 `d_` 加规范化 P-256 公钥的 SHA-256。挑战绑定服务身份、用途、账户、设备、随机数和 5 分钟期限；签名字节以 `launchpad-license-device/v1\n` 开头，随后为键排序的规范 JSON，签名采用 SHA-256 / ECDSA、64 字节 P1363、base64url。

这些机制验证设备是否掌握对应私钥。它们不是硬件远程认证：用户清空安全存储或在修改版客户端生成新密钥，服务不能仅凭公钥证明真实物理设备唯一性。[原生密钥与电脑恢复证明](DEVICE-LICENSE-PROOF.md)、[Pro 短会话与逐次签名](PRO-DEVICE-SESSIONS.md)已首轮接入，并验证复制配对数据、公开会话编号或旧请求不能借用缓存权益；不能把可填写的控制设备 ID 当作防复制措施。

## 3. lp2 授权与离线边界

保留旧 `lp1` 验证，新增 `lp2`：

```text
lp2.<keyId>.<base64url claims>.<base64url P1363 signature>
```

新增字段包括 `leaseUntil`、单调递增的 `revision`、`deviceStatus` 和 `changeReason`。签名包含协议前缀，不能把 lp1 / lp2 混用。生产信任根必须随可信安装包提供，不能直接信任 `/v1/metadata` 返回的任意公钥。

当前实现的联网策略如下，须在公开购买前明确展示并完成平台验收：

- 最新版订阅 / 试用使用权按不超过 30 天的离线验证期签发，且不超过已付到期日 / 试用截止；在线时建议每日刷新。7 天试用不会获得 30 天使用权。
- 验证期过期且不能联网时，保留免费功能及已取得的匹配版本永久回退许可；暂不能凭旧验证期解锁后续版本。
- 永久回退许可本身没有离线到期日。网络错误、超时和原始 401 / 403 响应都不能当作签名撤销，不得因服务不可用删除永久权。
- 只有经信任根验证的更高授权修订能同步退款、解绑或账户停用。客户端拒绝较低修订和 lp2 降回 lp1；同修订刷新不能静默丢失永久权。
- 更高修订是完整权益快照，即使客户端漏收中间退款，也必须以最新快照为准，不能用旧凭据恢复已退款的权益。
- 已解绑设备收到签名撤销后不能继续在该设备使用 Pro，包括旧回退凭据；账户保有的有效权益可在重新激活设备时恢复。

离线设备在收到撤销前无法即时获知解绑 / 退款。设备完全离线且本地状态被人为回滚时，也不能承诺绝对防复制或立即撤销永久凭据。3 席位约束在服务端激活与联网刷新时执行，不作无法证明的 DRM 承诺。

## 4. 用户 HTTP 接口

所有响应 `Cache-Control: no-store`，错误带随机 `requestId`；服务日志只记录请求编号及状态，不记录正文、邮箱、密码、会话或凭据。接口仅绑定 `127.0.0.1` / `::1`，公开部署通过 HTTPS 反向代理。

| 方法 / 路径 | 输入 / 用途 | 认证 |
| --- | --- | --- |
| `GET /healthz` | 基础存活检查 | 无；代理模式仍须合法转发来源 |
| `GET /v1/metadata` | 席位、试用、签发公钥及支付关闭状态 | 无 |
| `GET /v1/releases` | 独立签名的正式安装包目录；未配置时明确不可用 | 无；只读，来源 / 速率限制照常 |
| `POST /v1/auth/code` | `email, purpose: register 或 recover` | 无 |
| `POST /v1/auth/register` | `challengeId, code, password` | 邮箱验证码 |
| `POST /v1/auth/login` | `email, password` | 密码 |
| `POST /v1/auth/recover` | `challengeId, code, password`，或 `email, recoveryKey, password` | 邮箱验证码或恢复密钥 |
| `POST /v1/auth/logout` | 空 JSON 对象 | Bearer 会话 |
| `GET /v1/account` | 账户权益、设备列表、已用席位 | Bearer 会话 |
| `POST /v1/devices/challenge` | `publicKey, action: activate / trial / refresh` | activate / trial 要会话；refresh 要已有设备 |
| `POST /v1/devices/activate` | `challengeId, signature, name` | 会话 + 设备证明 |
| `POST /v1/trial/start` | `challengeId, signature, name` | 会话 + trial 设备证明 |
| `POST /v1/devices/refresh` | `challengeId, signature` | refresh 设备证明 |
| `DELETE /v1/devices/<deviceId>` | 解绑本账户设备并返回签名状态 | Bearer 会话 |

POST 限 JSON 对象、16 KiB、明确字段，不接受压缩正文。Origin 只接受配置来源；`null`、未知来源、异常 Host、重复身份字段和 URL 查询参数被拒绝。原生客户端可不发送 Origin，仍需会话和设备证明。

按真实请求地址持久化限流：120 次 / 分钟，认证入口另限 30 次 / 分钟；邮箱发码 1 次 / 分钟，单邮箱登录 10 次 / 10 分钟，恢复密钥 5 次 / 小时，设备挑战 30 次 / 分钟。重启不会清空额度。密码散列并发最多 2 个；部署代理还应限制连接和上游资源。

`trustProxy: false` 时忽略转发头。开启后只接受本机代理，要求 `X-Forwarded-For` 是代理**覆盖写入**的单一合法地址，拒绝地址链。代理必须保留公开 Host；不得把客户端提供的转发头原样传入。不要配置将所有请求都归为本机或信任任意远端来源的规则。

## 5. 支付适配边界

`applyVerifiedPayment`、`applyVerifiedRefund`、`setAccountState` 只存在于内部核心，**没有用户 HTTP 路由，也没有通用方法调用接口**。

- 支付适配器先验证渠道原始报文签名、商户身份、交易状态、服务端订单金额 / 币种 / 账户 / 套餐，再调用内部方法。客户端的“付款成功”页面不是付款凭证。
- 完整月 / 年账期必须由服务端订单确定，保留 UTC 扣费锚点。金额不会自动换算成天数。
- 事件按渠道 + 事件编号幂等，同一交易的重复成功通知不会再次发放；同编号不同内容拒绝处理。
- 全额退款按原交易金额撤销该付费账期、递增全部相关设备修订、重新计算有效回退权；其他未退款账期仍保留。
- 先收到退款、后收到付款时，保留退款并阻止迟到付款解锁。
- 部分退款、支付争议、按比例转换尚未自动接入，返回需核实状态；不得当成整期付款或完整退款处理。

内部固定订单、原子结算与可信通知恢复已经实现；客户侧购买接口、真实渠道回调、取消续订和自动扣费适配器尚未接入，月付价格也未最终确认。隔离测试账本不是商户联调或真实成交。

## 6. 配置与部署

先运行 `node --version` 确认使用已验证的 Node 24 环境。复制 `licensing-service/config.example.json` 到服务环境自己的配置目录，修改全部占位域名和路径；`releases.example.json` 故意为空，生产模式没有已发布正式版本时拒绝启动。

必需配置：

- `mode` 显式选择 `production` 或 `development`。生产身份是无路径 HTTPS origin；开发 HTTP 只允许本机。
- `dataDir` 是本机私有运行目录，保存目录占用记录、管理 Socket 和兼容管理员凭据；不同进程不能共用它。账户、席位、账期及去重记录已存入 MySQL。原目录若保留 SQLite 且目标无导入标记，会拒绝启动，不能绕过检查启用空账。
- 必须提供 `DB_HOST`、`DB_PORT`（默认 3306）、`DB_NAME`、`DB_USER` 和 `DB_PASSWORD`。授权服务和后台必须指向同一个 schema；与其他项目、测试环境隔离，不连接其他项目的业务库。推荐使用受限 `.env` 或部署 Secret。显式配置文件的 `database` 对象也可用于受控开发/测试，不能把真实凭据提交仓库。
- `privateKeyFile` 为独立 P-256 签发私钥，`keyId` 为其固定标识；`authPepperFile` 为至少 32 字节随机值的 base64url 文本。不得复用 Android 签名或配对私钥。
- POSIX 上私钥、认证密钥和邮件 token 文件权限须为 600；实际密钥不进仓库、安装包或聊天日志。不要用示例 / 测试私钥签发生产授权。
- `releasesFile` 是追加维护的真实正式版本目录；结构为 `{version, channel, releasedAt}` 数组，UTC 时间明确，补丁须有对应已发布功能版本基线。不得删除历史功能版本导致用户失去回退归属。
- 可选 `releaseDistribution` 配置只读安装包交付目录，采用独立发布公钥；与授权目录的原始日期必须相符。签发、验签、客户端版本入口与 Android 直装交付见 [版本与回退交付](RELEASE-DELIVERY.md)。生产根 / 域名、真实历史包与真机安装验收仍未完成。
- `allowedOrigins` 仅列真实账户界面来源。生产示例启用 `trustProxy`，代理必须按上一节配置。
- `mail` 可省略，省略时注册与邮箱恢复明确不可用，不打印代用验证码。
- `pricing` 可省略，省略时新的内部服务端报价入口不可用；显式配置正式付费 `launchedAt` 后，年付按 69 元／首发首次付费年单 49 元计算，月付需要已确认的 `monthlyAmountFen`。价格与资格从服务端配置和账户账本读取，客户不能传入金额；配置不会开放收款，详情见 [订单与价格策略](PURCHASE-ORDERS.md)。

服务环境启动（环境文件需提供本项目正确的 `DB_*`，数据库地址须从运行位置可达）：

```sh
npm ci --prefix licensing-service
export LAUNCHPAD_LICENSE_CONFIG=/etc/launchpad-license/service.json
node --env-file=/private/launchpad.env licensing-service/server.mjs
```

NAS 使用当前 [合并 Compose](../management/README.md#nas-部署准备与切换)，包含授权服务、后台及唯一的项目 MySQL。旧 `prepare-nas-deployment.mjs` 不再生成 SQLite 恢复脚本。配置初始化、导出旧管理员等离线工具使用 `loadServiceConfig(..., { requireDatabase: false })`；真实服务启动和预检仍强制验证 MySQL 配置。

收到 SIGTERM / SIGINT 后停止接受新请求，等待当前处理及密码散列 / 数据保存结束，再关闭数据库和目录所有权。启动失败只报告配置、权限、版本或占用检查方向，不输出密钥内容。进程管理、TLS 证书、日志保留和告警须在实际托管环境落实。

文件来源的邮件适配器配置 HTTPS `endpoint` 和独立 `tokenFile`。默认协议 POST `{messageId,email,purpose,code,expiresAt}`，带 Bearer token 和 `Idempotency-Key: messageId`，要求 JSON `{"accepted":true}`。可显式配置 `protocol: "project-mail"`，兼容已核查的现有 `mail.moyuu.ink/v1/send`：转换为固定主题和纯文本正文，要求 HTTP 202 与有效 `id`。10 秒超时覆盖整个响应、不跟随跳转、不自动盲重试；响应必须为 JSON 且不超过 1 KB，失败只返回通用错误。适配器不得记录验证码，并须按 messageId 去重。历史 NAS 项目凭据已接入，测试邮件已由用户确认收到；未来投递仍需按实际回执与收件情况分别判断。配置、测试和启用门槛见 [邮件接入](EMAIL-DELIVERY.md)。

当前后台组合部署设置 `LAUNCHPAD_MAIL_SOURCE=management`，以同一项目的 `CONFIG_ENCRYPTION_KEY` 解密 `admin_integrations` 中的邮件凭据；仅使用上述固定 project-mail 网关。旧凭据先经受控 CLI 加密导入，后续能力查询及每次验证码发送读取后台当前配置，启停与更新即时生效，不再读取或回退旧 `tokenFile`。init 和运行服务都保留该来源设置，旧文件不再是重启前提。未设置该变量时仍使用原文件来源。具体导入、备份及线上核验见 [运行配置迁入](RUNTIME-SETTINGS-20261226.md)；本次迁入未发送真实邮件。

本次迁移测试使用虚构账户和受控邮件捕获器，没有外发真实邮件、创建生产签发密钥或使用商户账号。此前 NAS 联调属于历史记录；本版 MySQL 的真实环境切换须另行授权和验收。

## 7. 备份、导入与恢复

正式备份应保存整个共用 MySQL 库（包括后台和业务表），并另存配置加密密钥、签发私钥、认证密钥及必要运行配置。旧 SQLite 环境必须先停旧服务并用匹配旧版本的工具备份；新操作工具不能拿旧路径当作 MySQL 配置。切换的具体步骤见 [MySQL 迁移说明](MYSQL-MIGRATION.md)。

一次性导入工具 `import-sqlite.mjs <原licensing.sqlite路径>` 从环境读取 `DB_*`。它支持旧 schema 1～5，检查源完整性、外键及已支持对象；拒绝未知版本、额外表/视图/触发器和非空目标业务表。来源只读，目标业务数据在一个事务内导入并逐表核对完整内容；失败回滚，相同来源重复执行幂等。目标的已有后台表可以保留。源目录占用检查不能替代对旧容器停机的确认。

业务操作工具的当前 CLI 如下，须在已配置正确数据库的受控环境或授权服务容器中执行：

```sh
node licensing-service/operations.mjs backup /private/launchpad-business.json
node licensing-service/operations.mjs notifications --state review --limit 20
# 仅在明确配置的空业务目标中恢复；不得对正在使用的业务库执行
node licensing-service/operations.mjs restore /private/launchpad-business.json
```

业务 JSON 快照使用 MySQL 只读一致性事务，不推进业务时钟，目标文件存在时拒绝覆盖；恢复会核对格式和内容校验值，只允许空业务表，保留 `admin_*`。JSON 包含账户、密码摘要、会话、支付通知等敏感数据，必须私有存储。它不包含后台表、配置或密钥，不能替代整库备份。

恢复点之后的订单、退款、解绑和修订可能不在备份中。核对并补齐缺失事件后再恢复公开服务；不能通过删除卷、降低客户端修订或切回旧 SQLite 恢复已经失效的授权。生产备份周期、异地恢复、真实商户对账和密钥丢失流程仍需实际部署验收。

## 8. 已验证与下一步

本次迁移在项目独立 `launchpad_management_test` MySQL 库、临时目录、独立签发密钥及受控邮件/支付输入中验证。服务、后台、UI 和容器的共享数据库测试串行执行，没有连接真实业务库或外发邮件。

服务端测试按批次执行，保留原失败和修复后复验的实际结果：

| 批次 | 环境 | 结果 |
| --- | --- | --- |
| 服务全量首轮 | Windows / Node 24.23.0 | 136 项：132 通过、3 失败、1 平台跳过 |
| 修复与补充定向复验 | Windows / Node 24.23.0 | 36 项：35 通过、0 失败、1 平台跳过 |
| 平台补验 | Linux / Node 24.15.0 容器 | 3 项全部通过 |

首轮的三个问题分别为 Windows 符号链接权限、旧 NAS 工具的离线配置加载和邮件夹具变量；已修正并复验。Windows 的 NAS 只读文件替换与 Unix Socket 用例在 Linux 执行，Linux 还验证了凭据文件的符号链接拒绝。定向批次包含新增的旧 SQLite 未知对象拒绝测试，各批有重叠，不能直接累加为一次完整全量运行报告。

已覆盖注册/找回与会话、3 席位并发限制、设备证明和授权修订、月末账期、订单与支付通知幂等、退款优先、嵌套保存点、故障回滚、进程被杀后恢复、MySQL 快照恢复、SQLite schema 1～5 导入、原始内容保持、非空目标保护，以及真实 HTTP 至电脑控制端链路。后台、统计图表、打包及账户客户端联合验收结果见 [联合验收记录](ADMIN-FOUNDATION-VERIFICATION.md)。

复现命令（Node 24+，仅本项目隔离测试库）：

```sh
npm ci --prefix licensing-service
npm run test:db --prefix management
node --test --test-concurrency=1 licensing-service/test/*.test.mjs
node --test --test-concurrency=1 tests/integration/account-client.mjs
```

账户客户端集成还需要 `tests/ui` 的 JSDOM 测试依赖。不要同时运行其他使用该测试库的后台、UI 或容器验收。客户端安装、真实商户、正式购买、历史交付与跨平台真机升级仍需分别验收，隔离通过不代表商业收款上线。

## 手动授予订阅（收款关闭阶段）

旧 SQLite schema 5 引入的手动订阅台账现已迁入 `licensing_manual_subscriptions`，可通过新后台或 NAS 私有 Unix socket 查询、授予月期／年期、撤销；不向客户 HTTP 开放管理方法，也不伪造支付或订单。资格选项、幂等编号、审计、备份与命令见 [后台手动订阅](MANUAL-SUBSCRIPTIONS.md)。当前模块与依赖锁均随部署清单校验；本版联合验收见 [验收记录](ADMIN-FOUNDATION-VERIFICATION.md)，旧 NAS 记录不代表已经部署本版。

## 账户资料导出

新增只读 `GET /v1/account/export`，现有会话鉴权、账户隔离、明确字段白名单、限流和大小边界；客户端保存路径与范围见 [账户导出](ACCOUNT-EXPORT.md)。不要求 Pro，不提供管理方法、密码或原始支付回执。
