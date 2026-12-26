# NAS／Komodo／Cloudflare Tunnel 部署

2026-12-26：现已迁移到项目共用 MySQL 和新管理后台，原公网域名、配置卷和签发身份保留。当前运行版本、私有备份、数据保留与 Komodo 新部署方式见 [本次上线记录](MYSQL-DEPLOYMENT-20261226.md)。旧 SQLite 自动交接生成器已停用，不应执行下方历史生成/恢复命令。

## 2026-12-11 及更早历史记录

更新：2026-12-11。用户指定 NAS 承载后端，现有 Komodo 与 Cloudflare 已登录。此文区分预发布联通检查和可售生产服务。

## 历史状态

- Element Plus [管理后台](https://launcher-manager.moyuu.ink) 已部署到同一 Stack，配置管理员 `moyuu`，通过“群晖”Tunnel 转发至 `http://127.0.0.1:18097`。公网 HTTPS、页面与资源完整性、未登录 401、未知来源 403、HTTP 308 跳转，以及 NAS 内真实管理员登录／查询／退出均通过。详见末尾 2026-12-11 记录与 [后台使用说明](ADMIN.md)。
- 已通过管理界面确认群晖 NAS 为 x86_64，Docker 数据目录在 `/volume1/docker`，Komodo 连接正常；现有“群晖”Tunnel 健康。
- 独立 [launchpad-licensing-staging Stack](https://komodo.moyuu.ink/stacks/6b142bd8c991c9a5e5f6bc5f) 已实际构建并运行，最终 Post Deploy 全部通过。其他 Stack、数据库、已有 Tunnel 路由和凭据未修改。
- 用户已确认开放预发布 API，域名 [launchpad-api.moyuu.ink](https://launchpad-api.moyuu.ink/healthz) 已经“群晖”Tunnel 指向 `http://127.0.0.1:18096`，Cloudflare 自动创建对应 CNAME，原有 21 条路由保留。源站发布地址已核对为 `127.0.0.1:18096`，本机经 NAS 的 LAN IP 连接该端口失败；没有路由器端口映射。
- NAS 上已通过镜像清单、服务健康、代理 200、未登录账户 401、未知 Origin 403、购买路径 404 和关闭付款／邮件的检查；已通过正常停止、SQLite 一致性备份、新目录恢复、原库字节不变与再次启动后的同一代理检查。当前是预发布部署成功，不能表述为商业收款已上线。
- 正式购买、真实邮件、生产签发根、正式安装包目录尚未开放。月付价格仍待确认。
- 已从外网通过正常 TLS 校验验证 HTTPS 健康、metadata、鉴权和 Origin 边界、付款／邮件关闭、正式目录未配置以及 `no-store`／HSTS。仅针对该子域名新增 HTTP → HTTPS 308 规则，实测保留路径、查询参数与 POST 方法；没有打开全站的全局 HTTPS 开关。

## 部署包与固定运行时

使用 Node 24.23.0 执行：

```sh
node tools/package-licensing-service.mjs --output /absolute/new/bundle
node tools/prepare-nas-deployment.mjs /absolute/new/nas-kit
```

两个目标均须不存在，不覆盖已有包。当前打包器按明确名单生成 48 个文件（含后台服务、凭据持久化模块与已构建页面），以及逐文件 SHA-256 清单；打包前须先在 `admin/` 执行 `npm ci` 和 `npm run build`。包内有独立包元数据、启动入口和 Docker 构建排除规则。配置、密钥、数据库、配对、测试和其他未审阅文件不进入镜像。启动前核对文件集合、内容和配置；完整性校验不能替代可信传输或发行签名。

`prepare-nas-deployment.mjs` 生成预发布用 Compose、代码归档、构建脚本、部署后检查和本机交接页面。交接页只含此次代码，不含密钥；如通过本机 HTTP 提供，只监听 loopback，完成传输后关闭。构建脚本先核对归档 SHA-256，然后在 NAS 本地构建两个带清单标识的镜像，并在无网络、只读容器里再次验证部署文件。不推送镜像注册表，也不要求提交或推送当前工作树。

包含 Element Plus 页面时，内嵌归档可能超过 Komodo `sh -c` 的单参数长度上限。此时生成交接包时加 `--archive-url https://可信下载主机/固定版本/bundle.tar.gz`，将生成的 `bundle.tar.gz` 原字节上传至该地址后再部署。工具只接受无凭据、查询或片段的 HTTPS URL，下载及重定向仅允许 HTTPS，继续校验本地产生的归档 SHA-256；不能把另一轮重新打包的文件上传后沿用旧摘要。该选项不自动上传、创建远端分支或发布 Release。

服务镜像基于官方 `node:24.23.0-bookworm-slim`，代理基于官方 `nginx:stable-alpine`，两者均已从官方 registry 读取并固定 OCI index 的 SHA-256，记录在 `deploy/licensing/runtime.json` 与 Dockerfile。标签只用于说明；改为其他仓库下载时仍要求同一固定摘要。官方 Node 下载地址和 SHA-256 也在该文件；已独立下载 macOS arm64 发行包、校验后运行，系统 Node 未替换。

NAS 访问 Docker Hub 的直接连接探测超时；现有镜像代理能够返回清单，但实际镜像层下载停滞。已取消本次卡住的构建与代理下载，不重启 Docker daemon、不修改 NAS 的全局镜像源。备用 [Docker 官方 ECR 分发](https://gallery.ecr.aws/docker/library/node)同样须保持固定摘要；若下载层仍不可用，使用下述离线导入方式。

`tools/cache-licensing-images.py NEW_DIRECTORY` 可在能访问官方仓库的机器下载 `linux/amd64` 的两套官方镜像，不要求本机启动 Docker。依次验证固定 index、平台清单、config、各层压缩 SHA-256 和解压后的 diffID，生成最小 Docker load 归档。下载认证仅为公开镜像的短时 pull token，不写入输出、日志或 NAS 凭据；中断保留临时产物，不把不完整归档当成成功。

离线交接使用 `prepare-nas-deployment.mjs NEW_DIRECTORY --preloaded-images IMAGES_JSON --image-origin PRIVATE_LAN_ORIGIN`。生成器再次核验完整官方摘要链，镜像导入脚本使用事先确定的归档 SHA-256，并核对加载后的 Docker image ID。后续构建只用这两个已核验的本地标签，禁止自动拉取；构建无网络，每项最多 10 分钟，失败保留明确日志。临时局域网文件服务只可提供这两个官方归档，限制 NAS 来源 IP，传输后关闭；不提供项目目录、配置、密钥、数据库或任意文件下载。

本次两份官方归档已实际通过局域网导入 NAS，归档 SHA-256 与加载后的 image ID 均匹配，临时局域网服务已关闭。首次 Linux 构建还发现 macOS tar 会带 AppleDouble 隐藏元数据；保留完整性拒绝，改为归档时禁止附带系统元数据，并增加直接读取 tar 原始头的检查，防止 macOS 自己的列表命令隐藏这些条目。修正后完整 Linux 镜像构建通过。

首次成功部署的源文件清单 SHA-256 为 `a37bfcd88df9c403347660f3adaeb21d1dd6d3d6dbd7d15ea5b6309e59ccee92`，对应本地镜像 `launchpad-licensing-staging:a37bfcd88df9c403` 与 `:a37bfcd88df9c403-edge`，保留作为上一版。

2026-12-06 00:23 的 Komodo 更新已将新增邮件协议兼容部署到同一预发布 Stack，配置和数据仍使用原有两个卷。该版清单 SHA-256 为 `7af17a6a7413205a7916081c92c72824bb639ab6a787828b67f94f0a5a4dbab8`，镜像为 `launchpad-licensing-staging:7af17a6a7413205a` 与 `:7af17a6a7413205a-edge`。实际构建、完整性校验、Compose 更新与 Post Deploy 通过；完整流程 34.5 秒。代码未提交／推送，镜像只在用户 NAS 本地生成，清单不代表正式发行签名。

本轮预发布探测新增明确拒绝邮件、付款或正式目录被意外启用的检查；真实本机 HTTP 反例验证这些情况会导致探测失败，服务／账户／Pro／部署包合计 110 项通过。部署后的公网复验确认 HTTPS 200、未登录账户 401、未知 Origin 403、购买路径 404、HTTP 308 保留路径和查询，邮件／付款／正式目录全部关闭。仅部署兼容代码，没有配置项目密钥、发送真实邮件或改动邮件 Worker，详见 [邮件接入](EMAIL-DELIVERY.md)。

2026-12-06 00:36 已进一步部署服务端价格策略，最新清单为 `8b0253726550effd1cc3fb836c7d25bdd08d3c2b3be4a065419b7cbb57b75cce`，镜像为 `launchpad-licensing-staging:8b0253726550effd` 与 `:8b0253726550effd-edge`。构建、完整性、容器更新和 Post Deploy 全部通过，耗时 35.3 秒；原数据卷、配置、开发签发身份与公网路由保留，上一版镜像保留。

价格代码沿用本地 118 项回归通过的内容，未配置正式付费起点、月费、商户或活动。更新后的外网探测再次确认 HTTPS 健康 200、未登录账户 401、未知 Origin 403、购买路径 404，邮件／付款／正式目录关闭。临时代码交接页和 loopback 服务已关闭，没有真实邮件、付款、生产签发或客户端生产根切换。

## 2026-12-06 邮件接入更新

用户完成 Cloudflare 独立邮件摘要配置后，NAS 已在原配置卷增加 `project-mail` 配置及 400 权限的 `mail-token`，原配置保存在 `/config/service.before-mail-1b694a3f.json`。原签发私钥、认证 pepper、正式版本目录和数据卷保持，镜像仍为上述 `8b0253726550effd`。传输使用 NAS 临时公钥加密，仅 NAS 解密取得 token，完成后删除临时私钥；终端命令、Stack 配置和源码没有 token 原文。

仅重启本 Stack 的 Node 与代理。公开 `/v1/auth/code` 的一次注册测试返回 200 和有效挑战，确认 Worker／Resend 接受发送；收件箱到达仍待用户确认。当前 `emailConfigured: true`，`paymentsEnabled: false`，正式版本目录关闭，没有创建账户或发起试用。之前各节“邮件关闭”是接入前的历史部署状态。

Komodo Post Deploy 已保存启用邮件的预期，并在 NAS 原容器内通过完整实检（状态 0），继续严格核对 loopback 发布、公开 Host、鉴权、Origin、付款和正式目录。重新生成这个已启用邮件环境的交接包时使用：

```sh
node tools/prepare-nas-deployment.mjs /absolute/new/private-kit --email-configured true
```

缺省仍按新环境邮件关闭检查，不能只打印状态而忽略意外启用。工具不将邮件 token 打包，也不会覆盖卷内配置。需关闭邮件时，先核对并通过私有临时文件原子恢复上述配置备份，再按 Node、代理顺序重启，只对本 Stack 操作；同步把 Post Deploy 预期改回 false。保留邮件凭据供后续恢复，不删除签发身份或数据卷。

## 2026-12-06 账户与订阅管理部署

01:22:34 已部署新清单 `b5ef78fe6e357afe4b751bc052bf7250ed66106eebdbe84e40b2df0993916856`，40 个审阅文件；镜像 `launchpad-licensing-staging:b5ef78fe6e357afe` 与同标签 `-edge`。构建、初始化、健康检查及 Post Deploy 四阶段全部通过，耗时 34.6 秒。邮件保持启用，付款及正式版本目录保持关闭。

升级前已停止本 Stack 服务做一致性备份，旧 schema 4 快照保存在 `/data/pre-manual-subscriptions-schema4-1b694a3f.sqlite`，随后恢复服务再执行部署。升级至 schema 5 后，NAS 实检确认原账户、会话、设备、账期、账单事件、订单和支付通知的行数与快照相同；新增手动授予表为空，没有替用户创建账户或授予真实订阅。配置与邮件机密、开发签发身份、Tunnel 路由和其他 NAS 应用保留。

首次部署暴露了旧初始化对“恰好四个文件”的限制，邮件 token 和私有配置备份会导致拒绝。已修复为仅允许既有核心文件、私有邮件 token 及已知格式的邮件前备份，并额外完整校验服务配置；未知文件、软链接、宽松权限、部分配置和不同身份仍拒绝。修复后的真实初始化、完整部署及 14 项针对性回归通过，没有通过清空配置／换密钥解决。

管理命令使用 `/data/operator.sock`，仅数据卷所属用户可访问（600），没有新增 TCP／公网管理入口。NAS 真实管理命令对不存在的测试邮箱返回明确 404，证明通道已工作，未创建测试账户或发送额外邮件。部署清单、schema 5、原记录计数、私有 socket、邮件配置和代理探测复核状态为 0。使用说明见 [后台手动订阅](MANUAL-SUBSCRIPTIONS.md)。

schema 5 不能由旧 schema 4 镜像直接打开。旧镜像保留仅用于受控恢复；需核对备份之后新增账户／订阅后再恢复到新目录，不覆盖现库或直接降级。上述快照仍在同一 NAS 卷内，不能替代异机备份。

## 网络与存储

```text
Cloudflare HTTPS → 现有群晖 Tunnel → NAS 127.0.0.1:18096
  → 非 root Nginx :8080 → 同网络命名空间 Node 127.0.0.1:7193
```

- 服务本身只监听 loopback；代理与服务共用该 Stack 的网络命名空间。既有 NAS 网络与路由保持原样。
- HTTP Host 保留公开域名。代理只在受控的本机 Tunnel 入口读取 `CF-Connecting-IP`，覆盖写入单一 `X-Forwarded-For`；服务继续验证代理地址、Host、Origin、请求边界与持久限流。不要将源站直接发布到 LAN／公网后仍信任该头。
- 新卷 `launchpad-licensing-staging-config` 和 `launchpad-licensing-staging-data` 与其他服务隔离。SQLite 保存在 NAS Docker 的本机卷；不能把同一数据库共享给另一台主机或多个实例。
- 初始化容器无网络，服务与代理非 root、只读根文件系统、删除 capabilities，配置内存限制；不挂载 Docker socket、宿主根目录或其他业务数据。当前群晖内核明确报告 PIDs 限制不受支持，Compose 的 `pids_limit` 在该 NAS 上没有生效，不能把配置值当作已落实的隔离保证；生产资源限制仍需针对实际内核验收。
- `init` 成功退出属于正常行为，Komodo 的 Ignore Services 应选择 `init`。Pre Pull Images、Pre Build Images、Destroy Before Deploy 和自动更新均关闭；构建在显式 Pre Deploy 中完成。
- Node 容器健康检查访问自身 API。Komodo Periphery 实际运行在独立 bridge 网络中，其 `127.0.0.1` 不是 NAS 宿主机；Post Deploy 改为对本 Stack 的 Node 容器执行只读探测，访问同命名空间代理 `:8080`，同时严格核对宿主端口发布为 `127.0.0.1:18096`。验证健康、metadata、未登录账户 401、未知 Origin 403 和购买路径不存在；没有对其他应用执行命令。Tunnel 最终连通仍需另行验证。
- Nginx 以非 root、只读根目录运行，所有 HTTP／代理／FastCGI／uWSGI／SCGI 临时路径均指向自身 `/tmp`，不通过放开根文件系统写入解决启动问题。
- 代理探测使用 `node:http` 明确发送公开 Host。已实际发现 Node 24 的 `fetch` 在本机地址请求中不按预期保留自定义 Host，导致 421；没有放宽服务 Host 校验。新增真实 socket 检查，防止将这种探测错误当成代理故障。

## 预发布初始化与正式切换

当前初始化脚本仅接受 `--development`，创建独立随机 P-256 密钥和认证密钥，标识明确为 `development-do-not-trust`，正式版本目录为空。既有完整配置重复启动只核查，不重新生成；部分写入、不同身份、生产配置或不明文件会停止并保留。密钥和配置仅卷内当前服务用户可读，不进入环境变量或日志。

未配置邮件时注册／邮箱恢复返回不可用；不打印验证码。空正式版本目录不能消耗正式 Pro 试用，支付始终关闭。客户端生产信任根不会因部署此服务而改变。

预发布连通不能直接改名成为生产服务。生产须使用独立正式配置／数据卷、正式签发根和发布根、真实正式版本及历史回退包、真实邮件与商户适配，并落实销售主体、客服、隐私和退款说明。生产模式没有已发布正式版本时拒绝启动，不以当前 Beta 冒充正式 Pro。配置和公钥切换须经过对应客户端验证；不覆盖预发布或用户已有数据。

新增 Tunnel 公网路由会扩大公开访问范围。本次在私有服务和恢复验收后，已取得用户针对 `launchpad-api.moyuu.ink` → “群晖”Tunnel → `http://127.0.0.1:18096` 的当次确认，再保存路由并验证外网；没有更改已有路由或 Tunnel token。

HTTP 探测发现原设置会直接返回接口，因此新增一条专用 [HTTPS 规则](https://dash.cloudflare.com/8ef55721821be36a8e59eca14245b38d/moyuu.ink/rules/redirect-rules/7b45a17efa104a2fbba1b7b366779098)。条件为 `(http.host eq "launchpad-api.moyuu.ink" and not ssl)`，动态目标为 `concat("https://launchpad-api.moyuu.ink", http.request.uri.path)`，状态码 308，保留查询字符串；规则已启用，免费额度由 0/10 变为 1/10。仅该主机的 HTTP 请求匹配，不改变其他站点行为。[Cloudflare 单一重定向说明](https://developers.cloudflare.com/rules/url-forwarding/single-redirects/create-dashboard/)。

## 备份、更新与恢复

停止此 Stack 的 Node 服务后，用匹配镜像中的 `licensing-service/operations.mjs backup` 对该数据卷做一致性备份；数据库忙时拒绝操作。备份含账户和账单记录，应写入专用私有备份目录，不通过交接页面或公开下载提供。配置卷中的签发私钥、认证密钥、keyId、正式版本目录需另行安全备份。

恢复仅面向新目录／新卷，完整性和 schema 校验通过后隔离启动，核对恢复点后的订单、退款、解绑和授权修订。没有完成对账前不得恢复公开流量。不能直接复制运行中的单个 SQLite 文件，不能用旧镜像读取更高 schema，不能自动删除卷、降低修订或恢复旧配对。

`komodo-staging-recovery.sh` 为独立、手动执行的预发布演练，不放入每次部署的自动流程。它先核对当前预发布镜像，仅停止本 Stack 的代理与 Node；临时容器无网络，使用原卷，在新私有目录创建快照和恢复库，并验证 schema 4、账户／会话／设备／账期／订单／通知等表计数及原库字节不变。恢复库由匹配服务成功打开后关闭，再启动原服务与代理并复验。失败也尝试启动原服务，不覆盖原库、不切换至恢复库、不删除数据卷。

该演练已在 NAS 实际通过，输出 `backup:true, restore:true, countsMatch:true, originalUnchanged:true`，再次代理探测通过，演练状态 0。快照位于同一预发布卷内，只用于本次恢复验证，不能替代异机／离线生产备份。没有创建真实用户、测试邮件或真实支付；真实商户数据恢复及恢复点对账仍未验收。

当前本机真实子进程已验证：独立部署包启动、待处理可信回执重启恢复、HTTP 原账户订阅、正常停止、实际 CLI 备份／恢复及同一会话继续有效。新增 7 项部署专项与已有后端／账户／Pro 矩阵共 102 项通过。CLI 兼容 `/tmp` 等链接路径，避免命令无操作却返回成功。NAS Linux 的实际部署与预发布恢复结果如上；正式生产门槛继续保留。

可选 systemd 与独立 TLS Nginx 模板保留在 `deploy/licensing/`，不是本次群晖部署入口，也没有声称已安装或经过 Linux systemd 验收。

## Pro 激活部署补充

2026-12-06 01:35:34 更新清单 `1fcd7ca510b7b2378d1bfe73d128e6e16877b193eca760823496cc8cb0893311`，镜像 `launchpad-licensing-staging:1fcd7ca510b7b237` 与 `-edge`，四阶段部署 35.0 秒通过，schema 5 保持。随后在 NAS 私有配置卷生成独立 `launchpad-prelaunch-20261206` 签发密钥，原开发密钥保留，原配置备份在 `/config/service.before-pro-4c1b3e9a.json`，认证 pepper、邮件凭据、版本目录与真实数据保留。初始化已重跑验证可接受并保留此身份，后续重部署不会重建密钥。

配置仍明确为预发布开发环境，付款和正式目录保持关闭；客户端与电脑只内置独立新公钥。使用实际新签发身份的 NAS 隔离注册／赠送／激活／到期／撤销链路通过，真实库计数未变、无额外邮件。指纹、安装包和使用方法见 [Pro 激活](PRO-ACTIVATION.md)。当前配置可回滚到私有备份，但已经签发的许可会依赖新公钥／私钥；不能在已有用户激活后随意删除或替换该身份。

## 2026-12-06 账户资料导出部署与缓存恢复

- 新部署清单为 `b642d68ee2889a010ce7b63d60a7e27f0bc3a1870bcd81e7e1d480ebbe86cc6f`，40 个受控文件。继续使用同一 Stack、配置和数据卷，数据库仍为 schema 5，邮件开启、付款关闭；没有改 Tunnel 或其他 NAS 应用。
- 首次预检查发现原固定基础镜像缓存已不存在，在更改服务前停止；官方镜像在线拉取随后超时。最终从保留的既有服务／代理镜像提取原始基础层，与之前固定的官方配置 SHA-256 及完整层前缀核对，Docker 装载后 ID 完全一致。Node 配置为 `223d29a9310af711a8ce0f8c735f6388794920047b3e6f61aed2edf8ef0f08cf`（5 层），代理为 `0f08911480c0dd1430bf13985cd24b372c3d7e4a5e2e81856e8cfdc6f420a60f`（8 层）。没有升级运行时或以旧业务镜像冒充新的官方根；只恢复相同运行时缓存，临时恢复卷随后移除。
- 更新前停止本 Stack 后完成当前 schema 5 的一致性备份 `/data/pre-account-export-b642d68e.sqlite`（600），恢复原服务后再执行 Compose 更新。该备份仍在同一 NAS，不能当作异地备份；旧镜像及原签发／认证／邮件配置保留。
- 首次更新的新服务启动正常，附加探测使用 fetch 时没有按预期保留代理 Host，返回了错误主机响应。改为和现有探测相同的显式 HTTP Host；没有放宽服务端主机检查。新增模拟反例验证功能标识缺失时探测失败，专项 7 项通过。
- 最终实际部署时间为北京时间 2026-12-06 12:27:31，4 个阶段全部通过，3.0 秒。预部署已移除只用于首次更新的备份条件，重复部署验收通过。旧完整备份保留。
- Post Deploy 确认 `127.0.0.1:18096`、服务健康、邮件已配置、付款关闭、账户导出已启用、未登录导出 401、未知来源 403、付款路径 404。公网 HTTPS 验收另行执行，预发布签发根保持。
- 实际 NAS 新镜像使用独立临时数据库、临时签发身份和内存邮件替身，完成注册、手动月期赠送、HTTP 导出、账户匹配、秘密／内部备注排除及未登录拒绝，状态 0；没有读取真实账户资料文件或发送邮件，临时数据已清理。
- 真实账户的只读管理核查确认 Pro 仍有效、已用 1 个席位、截止仍为 `2027-01-05T18:02:05.938Z`（北京时间 2027-01-06 02:02:05.938），未重复授予或延长。
- 新 Android 覆盖更新包位于 `work/account-export-preview-20261206/`，签名、资源和校验和已核对，包含前次登录修复；本轮不要求再次更新已修好的 Mac 控制端。iOS 未签名构建不能视为已交付安装包；系统保存对话框仍待真机验收。

## 2026-12-11 Element Plus 管理后台

- 北京时间 10:57:35 启动的 Komodo 部署在 46.2 秒内完成，预部署、Compose 校验、容器更新和 Post Deploy 四阶段均通过。代码提交为 `4c2e43b`，47 文件部署清单 SHA-256 为 `2457eaf46c8ef0c24e146274b50262f81137eda6f1ca3209a80993aa50a1aa15`；服务镜像 `launchpad-licensing-staging:2457eaf46c8ef0c2`，代理镜像为同标签加 `-edge`。原镜像保留。
- 沿用原配置与数据卷。升级前停止本 Stack 并完成 `/data/pre-admin-2457eaf4.sqlite` 一致性备份，再恢复原容器继续更新。备份完整性和 schema 5 已复核；原配置备份为 `/config/service.before-admin-e393b8a3.json`，逐项比较确认除了新增 `admin` 外原配置完全一致，保留签发、认证和邮件身份。服务恢复后的正常注册／会话／限流活动会改变部分表计数，不能把运行中的全表计数与备份完全相等当作验收条件。
- 按用户当次确认创建 `moyuu`，随机初始凭据仅存于配置卷的 `/config/admin-bootstrap.json`，摘要为 `/config/admin-password.hash`，两文件权限均实检为 400。NAS 内通过真实 Nginx 入口完成登录、会话、概览、用户／设备／授权／审计查询和退出；只输出验证结果，没有输出密码、Cookie、CSRF 或真实账户明细。此次部署验收没有创建客户账户或执行授予、撤销、停用等业务写操作。
- 原固定基础镜像缓存再次缺失，从保留的旧业务镜像恢复完全相同的官方配置和基础层前缀，校验 ID 后装载；没有升级运行时。后台包内嵌脚本超过 Linux 单参数长度限制，因此改为下载固定提交的 [部署归档](https://github.com/moyuuuuuuuuuuu/launchpad/blob/e55290f1807469dc4d7326cb6c380ac0e406779d/deploy/licensing/bundles/admin-2457eaf4.tar.gz)，位于独立 `codex/admin-deploy-bundle` 分支，归档 SHA-256 为 `ad9b5af6532300a9c7170a8cbdce53385d33a233c48707d2cc5ab90f02b3752f`。NAS 直连 GitHub 超时，实际使用已有 `github.moyuu.ink` 加速通道，下载后仍严格校验该摘要，再无网络构建并验证完整文件清单。两次失败均发生在原服务和配置变更之前。
- 新增“群晖”Tunnel 第 23 条路由：`launcher-manager.moyuu.ink` → `http://127.0.0.1:18097`，Cloudflare 自动创建 CNAME 指向既有 Tunnel `846f343c-3510-4609-88ec-eac024e5dd32`。原 22 条路由保留。宿主仅增加 loopback `18097 → 8081 → 7194`，原 API 的 `18096 → 8080 → 7193` 保留；不用路由器开放端口。使用单级子域名匹配已有 Universal SSL，无需新增付费证书。
- 新增独立 [Launchpad Manager HTTPS 规则](https://dash.cloudflare.com/8ef55721821be36a8e59eca14245b38d/moyuu.ink/rules/redirect-rules/740687121dbc4b8997d1bb0f9d23117b)：仅匹配 `http://launcher-manager.moyuu.ink/*`，308 到相同 HTTPS 主机，保留路径、查询和请求方法。规则免费额度为 2/10，原 API 专用规则未修改。
- 公网正常 TLS 校验通过：HTML 200、JS/CSS 与部署包 SHA-256 相同、`no-store` 与 HSTS、未登录会话和概览 401、未知 Origin 403；HTTP GET／POST 实测 308 并保留路径和查询。原 API 健康、邮件启用、付款关闭、账户导出和鉴权保持。没有发起邮件或支付；此后台不把预发布签发服务改成可售生产服务。

## 2026-12-11 页面修改管理员密码

- 北京时间 11:58:27 启动的 Komodo 部署四阶段通过，耗时 40.5 秒。功能提交 `e3d1b55`，整合后源码 `c1452f3`；部署清单 SHA-256 为 `ad3dc0563d938c471714d0a7d5e86b5f3119b8024efab143102a5793c1e07820`，共 48 文件。服务镜像 `launchpad-licensing-staging:ad3dc0563d938c47`，代理为同标签加 `-edge`，继续使用已验证的同一官方运行时缓存。
- 部署前停止本 Stack 完成 `/data/pre-admin-password-ad3dc056.sqlite` 一致性备份，再恢复原容器继续更新。沿用现有配置与数据卷，不更改当前管理员密码、签发密钥、邮件、Tunnel 或付款设置；数据库仍为 schema 5。
- [部署归档](https://github.com/moyuuuuuuuuuuu/launchpad/blob/b9cbd28d46aacd9ff6c26a795171e9acfcd043eb/deploy/licensing/bundles/admin-password-page-20261211.tar.gz)使用固定提交，经已有 GitHub 加速域名下载，归档 SHA-256 为 `23ee42c4f3f42db7cb8934ec4fe95e082b15a797eb894f914540903ba8f1c633`。下载、无网络构建及完整文件清单验证均通过。
- 登录后右上角“修改密码”要求当前密码和两次新密码。成功写入私有 `/data/admin-credentials.json` 后，立即撤销全部后台会话，不需要服务重启。配置卷保持只读；新的摘要文件须另行安全备份，SQLite 单库快照不包含它。恢复和回退必须同时核对当前管理员摘要，避免重新启用过期初始凭据。详见 [后台说明](ADMIN.md#在页面修改密码)。
- 隔离 Linux 服务与打包回归 129 项、Edge 浏览器两条完整流程均通过，覆盖真实页面改密、其他浏览器退出、旧密码拒绝、新密码登录、服务重启后持久化、写入失败和并发／限流边界。线上用当前凭据成功登录，确认新表单可见后取消并退出，没有通过再次更改真实密码来验收功能。
