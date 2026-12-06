# 局域网 TLS：控制端基础与后续接入

更新：2026-12-05。**已接入控制端 HTTPS、Android / iOS 绑定请求、主界面安全配对、常驻续证，以及电脑间文件直传 / 后台流程的身份绑定加密。正式版本默认 HTTPS，启用过 HTTPS 的数据目录会保留要求。未切换已安装 App，也未完成全链路真机上线验收。** 从未迁移的当前 Beta 数据目录仍保留原 HTTP 兼容入口；TLS 失败不自动选择 HTTP。

## 当前实现

- `agent/tls-identity.mjs` 使用电脑现有 P-256 身份密钥签发自签名服务证书，不创建另一套电脑身份，不更换已配对 token、Pro 许可或应用签名。
- 证书为非 CA、仅服务端认证、ECDSA P-256 / SHA-256，保存在数据目录的 `tls-certificate.json`。原目录独占锁保护初始化；原子写入，Mac / Linux 文件权限 0600。坏文件、异机证书、未知格式和时间回拨保留原文件并拒绝 HTTPS 启动。
- 证书有效期 365 天，剩余不超过 30 天时以原身份更新。常驻服务每小时检查，失败每分钟重试；连接和状态读取补查休眠 / 时间变化。公钥指纹保持不变，证书指纹变化。
- `createAgent({transport:'https'})` 使用同一请求处理器，只监听 TLS。最低 TLS 1.2，限制为 ECDHE / AEAD 套件并支持 TLS 1.3；旧协议和向该端口发送的明文 HTTP 被拒绝。API 鉴权、配对限流、逐次设备签名和撤销规则照常执行。
- `createPinnedHttpsAgent` 绑定**事先可信的配对公钥**，支持同身份换证。先通过不携带 HTTP 数据的 TLS 探测读取证书，核对公钥、签名、用途、电脑编号 / DNS 名称和有效期；再以该证书为局部信任锚建立 `rejectUnauthorized:true` 的正式连接，重复核对身份。探测阶段使用 `rejectUnauthorized:false`，但其 socket 不交给 HTTP 请求、不接收令牌 / 正文。没有全局关闭验证或 HTTP 降级。
- 公共信息只增加协议与公钥 / 证书指纹、证书到期日；进程内部的 `agent.transport` 可读取公共证书。私钥不进入 API 响应或日志。

证书编码采用固定版本 `@peculiar/x509@3.1.0` 与 `reflect-metadata@0.2.2`；仅在需要生成 / 更新证书时加载。签名使用 Node WebCrypto，校验与 TLS 使用 Node 的 OpenSSL 实现。没有自行实现密钥交换或证书 ASN.1 编码。库的[官方用法](https://github.com/PeculiarVentures/x509)与 [Node TLS 文档](https://nodejs.org/docs/latest-v20.x/api/tls.html)作为接入依据。

当前运行环境要求 Node 20.19.x 或 Node 22.12 及以上，与依赖的支持范围一致。Node 20.19.0 和 24.22.3 已分别用于测试；桌面安装版的内置 Node 仍需随正式打包验收。本轮依赖锁定后 `npm audit --omit=dev` 返回 0 项已知告警，此结果不替代后续审计和更新。

## 开发与验证

当前 Beta 可在隔离数据目录中显式使用 `LAUNCHPAD_TRANSPORT=https`，以后该目录默认保持 HTTPS。正式版本无需设置协议参数，自动使用 HTTPS，并拒绝 HTTP 覆盖参数。没有替换已安装 Beta。代码测试通过事先可信的测试公钥与公共证书构建绑定客户端，不安装系统 CA，也不绕过浏览器证书警告。

```sh
node --test agent/test/tls-identity.test.mjs agent/test/tls-api.test.mjs
npm test --prefix agent
# 账户服务联调用已验证的 Node 24 运行：
node --test tests/integration/account-client.mjs
```

9 项 TLS 专项覆盖：原身份复用、重启不重写配置、证书续期、公钥不变、损坏 / 替换 / 软链接保留、TLS 1.2 / 1.3、旧 TLS 拒绝、错误证书在 HTTP 请求前拒绝、初始化失败释放目录锁、原配对继续有效，以及 TLS 端口拒绝明文。

真实回环 TCP 代理捕获的 TLS 字节中未出现明文配对码、Bearer token 或操作正文；模拟应用只执行一次。该检查证明测试连接的行为，不代表尚未接入 TLS 的客户端或电脑间连接也已加密。

真实中心签发与账户联调增加 HTTPS 电脑路径：设备证明恢复、许可同步、未证明读取不能借用 lp2 Pro，以及签名解绑撤销均通过。使用测试密钥、模拟账本和临时目录，没有真实邮件、付款、用户数据或电脑操作。

## 原生绑定请求入口

原生桥新增 `secureRequest(id, method, address, token, body, publicKeyJSON, hostID)`，要求事先可信的配对 P-256 公钥及 24 位电脑编号。它不是首次配对时自动信任任意证书的入口。`web/app.js` 的统一请求层已通过 `secure-connection.js` 使用此入口；尚未迁移的默认 HTTP Beta 控制路径保留。

- Android `ComputerTLS` 为每次连接建立独立 `SSLContext`，握手校验叶证书公钥、完整有效期、自签名、非 CA、仅数字签名和服务端认证用途，并匹配 `launchpad-<电脑编号>.local` SAN。只允许 TLS 1.2 / 1.3 和 ECDHE / AEAD 套件。私有动态 IPv4 不充当身份，也不修改全局 TrustManager / HostnameVerifier。API 沿用局域网限制、前台保护、超时、4 MB 响应上限及禁止重定向；请求正文上限与 iOS 对齐为 800 KB。
- iOS `ComputerTLS` 以 CryptoKit 核对公钥与证书自签名，严格读取证书有效期及用途，再用 Security 的 SSL 策略校验绑定的电脑 DNS 身份。仅将匹配的叶证书设为该次信任评估的锚；禁用外部证书下载。每次绑定请求使用独立 ephemeral URLSession，禁用 cookies / 共享凭据缓存，最低 TLS 1.2，禁止重定向；取消和停止会传递给这些子会话。
- 原生旧 LAN 请求入口拒绝未提供电脑身份的 HTTPS 请求，不能绕过绑定接口发送凭据。iOS 账户云服务仍使用安装配置中固定 HTTPS 来源及系统证书验证，单独显式启用 `systemTLS`，不接受 LAN 自签名信任设置。
- 握手失败不会自动选择 HTTP，不会清除配对、重建身份或改写 Pro 许可。已确认的加密连接要求通过本机配对配置持久保存；后续网络失败或 HTTP 发现结果不能解除它。

原生专项在 Mac 上运行临时 Swift / Java 程序连接回环 HTTPS 服务：

```sh
JAVA_HOME=/path/to/retained-jdk DEVELOPER_DIR=/Library/Developer/CommandLineTools \
  node tests/native/computer-tls.mjs
DEVELOPER_DIR=/Library/Developer/CommandLineTools bash ios/tests/run-core.sh
npm test --prefix tests/ui
```

33 项原生 TLS 案例包含正确身份、同公钥新证书、TLS 1.2、错误公钥 / 编号、过期 / 未生效、CA / 错误用途、无效绑定参数、明文和重定向拒绝。被拒绝的证书服务端收到 0 字节 HTTP 应用数据，包括不完整请求头；有效请求准确收到预期令牌与正文。另验证 iOS 同一父传输更换绑定不会复用前次信任、旧入口不能发送未绑定 HTTPS、取消握手能结束请求。没有真实账户、Keychain / Keystore 写入或局域网电脑操作。

Android Java 编译、9 个 iOS 本地核心套件和界面全量检查通过。Java 网络测试使用桌面 JDK，Swift 网络测试使用 macOS 的 URLSession / Security；它们不替代 Android 实际 TLS 提供程序、完整 iOS SDK 编译及真机前后台 / 文件传输验收。[Android TLS 指南](https://developer.android.com/privacy-and-security/security-ssl)、[Apple SSL 策略](https://developer.apple.com/documentation/security/secpolicycreatessl%28_%3A_%3A%29)和[局部信任锚 API](https://developer.apple.com/documentation/security/sectrustsetanchorcertificates%28_%3A_%3A%29)是平台接入依据。

## 主界面、首次信任与持久迁移

安全连接是基础控制能力，不增加 Pro 门槛。

1. 正式版本默认 HTTPS；当前 Beta 首次迁移可显式使用 `LAUNCHPAD_TRANSPORT=https`。桌面地址和 Bonjour / Android NSD / iOS Bonjour 发现带正确协议。没有协议字段的旧服务仍按 HTTP 识别；未知协议被忽略。发现结果不提供身份信任，也不能解除已保存的加密要求。
2. 首次配对选择附近电脑后自动取得公开身份信息，核对两端显示的完整 `sha256/…` 指纹后确认；自动读取不可用时，仍可通过可信方式从实际电脑控制端复制信息。指纹为 P-256 SPKI DER 的 SHA-256，不是易变的证书指纹。信息只含 schema、电脑编号和公钥，没有六位码、token、许可证或私钥。CLI 的 HTTPS 模式也会输出相同公共信息。
3. 正常发现流程无需粘贴；首次核对身份指纹后输入六位码，手动输入仅为备用。只支持已接入绑定入口的 Android / iOS 安装版。没有可信身份或旧版桥接时不发送配对码；此网页入口不会代替原生校验自签名证书，也不要求绕过浏览器警告。
4. 已保存可信公钥的电脑可通过 HTTPS 发现结果迁移地址。客户端先发**无令牌、无操作正文**的绑定 `GET /api/info`，核对返回身份后，保存全局配对记录的 `httpsRequired:true` 与新地址，并等待原生确认落盘，随后才发令牌和原操作。并行请求合并这次验证；原操作的正文在等待前已复制，变更操作不会因响应丢失自动重发。
5. 保存失败保留原地址，并在当前进程中保持已经确认的严格要求；不发后续令牌 / 操作。重试会重新验证并确认保存。正常重新启动从已确认的记录读取要求；新的 HTTP 地址、自动发现和重新配对都不能清除该配对要求。切换场景不改全局身份 / 地址 / 加密标记，场景导入导出也不携带这些凭据。
6. 新安全配对的 token 也需确认保存后才开始状态轮询；保存失败保留原配置、不使用新 token。远端可能已建立配对记录，用户再次明确配对可能新增记录；客户端不自动重复发送配对码或撤销其他配对。
7. 演示模式转入真实配对时，恢复进入演示前的本机配置与场景，再添加 / 替换目标电脑，保留其他电脑的 token、应用、外观和场景。正在执行的演示流程必须先停止；演示参数不会切换为真实电脑动作。

旧 Beta 的 HTTP 配对和公钥来自历史明文连接；迁移不能追溯证明那次连接未被干预。需要重新核实时，应通过可信控制端信息核对完整指纹。未确认迁移的旧 HTTP 配对仍是明确标识的旧版连接；一次 HTTPS 验证失败不会自动请求 HTTP，也不会凭未签名的发现结果持久写入升级要求。正式控制端已拒绝 HTTP 监听，尚未完成客户端旧版入口的全面限制与历史包交付验收。

验证：13 项策略检查、Android / iOS 两条实际页面桥接流程，以及真实控制服务的 HTTP 旧配对 → HTTPS → 配置重新加载联调通过。覆盖保存失败、来源确认、指纹与 Node SPKI 算法一致、令牌发送顺序、配对变化 / 暂停、响应丢失不重发、演示恢复原配置、原配对 token 继续有效与 HTTP 拒绝。原有 6 项中心账户联调也通过，其中 HTTPS 路径已使用统一安全连接层，继续验证设备证明、许可同步和签名解绑。使用临时目录和测试密钥，没有真实付款 / 邮件 / 用户数据。

```sh
node --test tests/ui/secure-connection.cjs tests/ui/secure-connection-app.cjs
node --test tests/integration/secure-connection.mjs
# 中心账户联调需 Node 24：
node --test tests/integration/account-client.mjs
```

真实浏览器检查 320 / 375 / 390 / 430 / 768px 配对弹窗无横向溢出，窄屏正文可滚动且提交按钮可见；沿用原深色 / 紫色样式。Android Java 编译、9 个 iOS 本地核心套件、原生 TLS 33 案例和界面全量检查通过。控制端全量 280 项：279 通过，1 项 Windows 专项跳过。

## 常驻续证与时间修复

`tls-maintenance.mjs` 在 HTTPS listener 启动后维护一个 unref 定时器，合并并发检查。成功后在原端口更新 TLS context、轮换内存中的 session ticket keys，保留身份、配对、许可和已有连接。依据为 [Node TLS API](https://nodejs.org/docs/latest-v20.x/api/tls.html)与 [Agent 异步连接 API](https://nodejs.org/docs/latest-v20.x/api/http.html)。

失败时，仍有效的旧证书继续服务并显示“重试”；证书不可用时，新 TCP 连接被中止，已有 TLS 连接的新操作在鉴权 / 动作前返回 503。关闭立即撤销定时器，等待存储工作结束再释放目录锁；未监听和监听失败不留定时器。桌面恢复 / 解锁会主动检查。长期休眠后的首个连接可能在更新完成前失败，没有明文回退或变更重发。

若误调未来时间并签发新证书，校准时间后点桌面“重试”可显式修复。正常启动、自动检查和唤醒不做此修复。操作先验证原身份，保存 `tls-certificate.json.before-clock-repair-<散列>.json`，再以原密钥签发；坏备份、异物或异机证书拒绝覆盖。备份只有公共证书，不含私钥 / token，不重置许可证时间策略。CLI 校时后可一次性显式设置 `LAUNCHPAD_TLS_REPAIR_CLOCK=1`，继续使用原数据目录。

Node 客户端不把缓存的旧叶证书作为永久 CA。缓存过期不阻止同公钥的新证书通过探测与正式 PKI 校验；两个阶段失败均不释放 HTTP 请求。关闭客户端会取消未完成探测。

Node 20 控制端全量 301 项：300 通过、1 个 Windows 专项跳过。Node 24 的 30 项 TLS 专项与 7 项账户 / 迁移联调通过。覆盖运行中换证、原端口 / 身份 / token、已有连接继续工作、未来连接取得新证书、旧 TLS 1.2 ticket 拒绝恢复、拒绝探测收到 0 HTTP 字节、两阶段身份替换拒绝、关闭 / 目录锁、显式时间修复和换证后的 Pro 同步 / 解绑。使用模拟时间和真实回环，没有改系统时间或等待真实月份。

## 自动读取身份与设备设置

HTTPS 控制端启动时经现有局域网发现广播公开电脑编号 / 公钥。Android、iOS 和 Node 将提示放在 `unverifiedIdentity`，不能当作信任或覆盖已配对公钥。选择附近电脑后自动填入并显示指纹，首次核对完整指纹或可信来源后，才通过原生绑定握手发送配对码。手动粘贴收进备用折叠项。

已配对电脑优先使用保存的身份，连接后自动验证 / 更新，无需重复输入。设备列表的“设置”可查看地址 / 指纹、更新信息、配置每台电脑自动重连，或进入开机设置。自动重连仍受全局自动发现 / 自动连接开关约束。

## 完整上线仍需完成

1. **原生与迁移真机验收**：完整 iOS SDK 编译、Android 实际 TLS 提供程序、Keychain / Keystore 配置落盘、DHCP 换址、重新配对、前后台取消和大文件逐项验证。当前测试不能替代真机。
2. **电脑间与中转真机验收**：文件直传和后台委托已使用下述共享绑定传输；平板中转沿用统一安全请求层。仍需 Mac / Windows 与原生客户端组合实测大文件、换址、取消、中转续传、撤销及证书更新。
3. **正式桌面与升级运行**：正式版本默认 HTTPS 和服务端持久要求已实现，真实 Electron 隔离启动 / 重启通过；仍需打包后的真实长期运行、系统休眠 / 时间变化及多系统升级验收。未替换已安装程序。
4. **浏览器与历史回退**：明确可信浏览器入口及证书策略，不能通过可篡改的远程 HTTP 页面加载所谓安全客户端。历史回退安装包需可信签名、配置兼容和安全连接支持，避免回退重新暴露明文连接。
5. **整体验收**：Mac / Windows 与 Android / iOS 组合、所有控制 / 媒体 / 文件路径、设备解绑、权限边界和长期运行通过后，才能宣称 LAN 加密上线门槛完成。

## 电脑间文件与后台流程

`agent/peer-transport.mjs` 由真实控制服务创建一份，供文件网格和后台流程共用。HTTPS 路径使用前述 `createPinnedHttpsAgent`，绑定文件配对或任务授权中已有的可信 P-256 公钥 / 电脑编号；不转发平板 Bearer token，也不使用全局关闭证书校验的 fetch。只允许局域网 IPv4 的身份查询、文件协议和流程协议，禁止重定向，有正文 / 响应大小与取消边界。

首次向一个 HTTPS 地址提交文件内容或任务委托前，先执行不带令牌的签名身份挑战，再确认写入数据目录 `peer-security.json`，随后发送原请求。记录只含 schema、本机编号、已确认目标编号与 HTTPS 地址，没有密钥、许可、配对 token 或任务凭据；它仅保存传输要求，不能授予文件访问或流程动作权限。原文件签名 / 防重放和任务逐步范围 / 回执 / 撤销仍单独校验。

- 该记录经原子写入与同步保存，权限 0600；保存失败不发送后续正文，当前进程保留严格要求，允许明确重试。
- 目标已要求加密或本机使用 HTTPS 时，不会尝试未知 HTTP 目标。已有确认地址可覆盖过时 HTTP 发现 / 配置；新 HTTPS 地址必须通过原公钥握手与签名挑战。重新登记不能清除旧加密要求。
- 损坏、异机、未知格式或软链接记录保留原物，停用电脑间通信并在桌面显示错误；本机控制、配对、任务历史 / 停止入口继续可用。不能通过自动重建空文件解除要求。
- 取消会终止对应握手 / 请求；关闭终止所有在途网络请求并等待已经开始的存储，再释放服务目录锁。不会发送等待中的文件 / 委托，也不会因不确定响应在传输层重发操作。流程执行的回执查询与有范围的重复保护沿用原机制。
- 未迁移的 HTTP Beta 保留原显式兼容路径；HTTPS 控制端不能向这些目标明文直传或委托。安全模式不是在握手失败后自动选择的降级开关。

验证命令：

```sh
node --test agent/test/peer-transport.test.mjs agent/test/peer-tls-api.test.mjs agent/test/tls-pinned-client.test.mjs
npm test --prefix agent
npm test --prefix tests/ui
# Node 24：
node --test tests/integration/account-client.mjs tests/integration/secure-connection.mjs
```

共享传输 10 项检查和真实 HTTPS 控制服务 4 项联调通过：21 MB 文件直达两台电脑、最终 SHA-256 相同、无平板接收副本；TCP 代理抓取中无明文文件标记 / 配对 token；跨电脑流程按签名范围顺序执行；Pro 到期后查询、停止及撤销继续有效。另覆盖地址被其他身份占用、过时 HTTP 配置重启加载、存储失败 / 损坏、关闭时握手 / 存储清理。Node 20 控制端全量 316 项：315 通过、1 个 Windows 专项跳过；Node 24 的 TLS / 电脑间传输 / 账户与迁移联调共 52 项通过，界面全量回归通过。测试使用临时数据、回环网络和模拟操作，不能视为真实 Windows / Mac 设备或原生中转验收。

## 正式默认协议与控制端重启

`agent/transport-policy.mjs` 从受控构建版本和本机安全记录决定监听协议。无预发布后缀的正式版本默认 HTTPS，即使传入 `LAUNCHPAD_TRANSPORT=http` 也拒绝启动。CLI 使用服务包版本；Electron 显式传入应用版本，不再写死默认 HTTP。未知版本 / 协议拒绝启动。

在服务目录独占保护内，HTTPS 初始化先原子写入 `transport-policy.json`（schema 1、`httpsRequired:true`，无身份秘密），确认后才加载身份 / 创建服务。以后省略协议参数也保持 HTTPS；旧版本留下的 `tls-certificate.json` 同样触发迁移要求，不能借损坏证书启用 HTTP。该记录不会因退出、试用 / 订阅到期或常驻续证被清除。

写入失败会停止启动，不创建新身份或发出配对凭据。设置损坏、未知格式、软链接和目录异物保留原文件，停止服务；不会自动删除或改成 `httpsRequired:false`。修复存储后重试；需要支持处理坏记录时，应先保留完整原数据并验证身份，不要以清空配对 / 安全目录的方式恢复。旧二进制可能不认识新记录，本机拥有全部文件访问权限的人也能改写文件；本机制不宣称能够阻止这两类行为。正式回退包仍必须显式支持此策略。

升级顺序：先升级启动台原生客户端，再升级电脑控制端；保留原包名、签名与数据目录。自动发现会以原可信身份验证新的 HTTPS 地址并保存；关闭发现时，可使用电脑显示的完整 HTTPS 地址核对后配对，重新配对保留已有应用 / 场景。旧客户端无法使用安全入口时，应升级客户端，不要清空电脑身份或开启 HTTP。多电脑直传 / 后台委托涉及的每台电脑都需支持 HTTPS。

浏览器不能用自签名 LAN 页面替代原生绑定请求。CLI 在 HTTPS 模式提示使用 Android / iOS 安装版；不会再把本机 HTTPS 地址称作可直接使用的网页入口，也不引导绕过警告。桌面显示实际加密 / 旧版连接方式，首次配对提示选择电脑并核对指纹；服务未启动时不提供虚假的连接地址。可信浏览器交付路径仍是后续上线工作。

验证：13 项策略 / 服务测试、真实 Electron 45.5.0 启动与无参数重启、临时正式版本入口通过。测试正式入口仅在临时目录修改测试包版本为 `1.0.0`，原工作树版本、已安装软件、自动启动、签名和真实用户数据未变。Node 20 全量 329 项：328 通过、1 项 Windows 专项跳过；Node 24 相关专项 / 账户联调 65 项通过。

```sh
node --test agent/test/transport-policy*.test.mjs
# 指向已经保留的 Electron 二进制，使用隔离临时目录，不安装应用：
LAUNCHPAD_ELECTRON_BINARY=/path/to/Electron node --test tests/integration/desktop-transport.mjs
node --test tests/ui/desktop-security.cjs
```

后续已实际构建并隔离运行 Mac 包，验证包内 HTTPS、逐次 Pro 请求、等待任务停止和重启配对保留；Windows NSIS 构建与资源检查通过。测试包未正式签名或安装，完整范围见 [桌面打包验收](PACKAGED-DESKTOP-VERIFICATION.md)。
