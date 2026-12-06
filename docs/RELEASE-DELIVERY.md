# 可信版本目录与永久回退交付

更新：2026-12-05。已实现发布端签发、版本匹配、只读分发、下载校验工具，以及客户端“关于”页和 Android / iOS 目录验签、修订保存。Android 直装渠道已接入下载、APK 验签和系统安装确认入口。**真机升级、正式历史安装包、其他平台安装交付、生产公钥和下载域名仍未完成。永久回退交付尚未上线。**

## 功能版本与安装构建

`version` 是正式代码版本，例如 `1.0.3`；`featureVersion` 必须为 `1.0`。订阅到期后按已验签许可选择该功能分支的补丁及更早版本。Beta 不视为正式 Pro。

`releasedAt` 保留代码版本最初发布日期，与授权版本目录一致。重新打包不能改日期，以免改变回退归属。平台安装包另有正整数 `build` 和 `publishedAt`。

Android 回退需要**高于已安装 versionCode、原包名和原签名**的兼容重构包。旧功能可用新构建号重新交付，新的构建号不授予新功能权益；不能指导卸载或直接安装低 versionCode APK。升级推荐缺少实际原签名、签名不符或构建号不满足时，保留明确的 `blocked` 原因。

目录支持 Android universal、Mac arm64 / x64、Windows x64、iOS arm64 的产物描述。条目不证明平台安装或分发资格已通过；尤其不能把 IPA 当作人人可安装的公开回退方案。各平台实际保留数据的回退路径仍须验收。

`web/release-core.js` 共用校验与选择规则。`agent/release-catalog.mjs` 只接受它自己验签得到的不可变目录；Pro 推荐还要求 `verifyLicense` 的真实验签结果，并按推荐时刻重新计算到期状态。免费用户仍可下载最新免费版本，下载不等于 Pro 激活。

## 发布信任

凭据格式 `lpr1.<keyId>.<payload>.<signature>`，采用 P-256 / SHA-256 和固定协议前缀。签名覆盖版本、日期、平台、包名、构建号、大小、SHA-256、发布者声明的安装签名指纹与下载地址。

发布密钥独立于授权签发密钥；服务配置拒绝共用同一公钥。客户端必须随可信安装包取得发布根，不能采信目录接口附带的新根。`web/release-public-keys.json` 当前为空；没有生成生产私钥或信任测试密钥。

目录有递增 `revision`，部署与客户端安装配置包含 `minimumRevision`，低于下限拒绝。客户端还在独立原生存储中确认保存最高修订、内容散列和已观察时间，同修订内容冲突会被拒绝。`generatedAt` / `expiresAt` 的有效期最多 30 天。过期停止新交付，**不撤销永久许可，不删除配置，不限制已安装回退版本的本地使用**。修订存储的真实系统故障 / 升级验收仍待真机完成。

仅允许固定来源的公共 HTTPS 下载，禁止凭据、查询参数、重定向和局域网 / 本机地址。严格校验文件名、扩展名、原包名、构建号、大小和指纹；声明的配置 / 加密协议必须受支持。协议编号是门槛，不能代替真实旧配置迁移测试。

## 部署与接口

从 `licensing-service/release-distribution.example.json` 创建部署私有配置。示例的来源列表为空，刻意不能直接启用生产交付。配置字段为：

| 字段 | 用途 |
| --- | --- |
| `schema` | 固定 1 |
| `catalogFile` | 已签目录文件路径 |
| `publicKeysFile` | 独立发布公钥：keyId 到 SPKI PEM 的映射，不接受私钥 |
| `allowedDownloadOrigins` | 真实、固定、公共 HTTPS 下载来源列表 |
| `minimumRevision` | 已确认目录修订下限，至少 1 |

工具配置路径相对于配置文件；服务配置可将同样结构放入 `releaseDistribution`，路径相对于服务配置。目录 payload 含 `schema/product/revision/generatedAt/expiresAt/releases`；每个版本含 `version/featureVersion/releasedAt/transportProtocol/configurationSchema/artifacts`，产物含 `target/fileName/url/size/sha256/build/packageId/signerSha256/publishedAt`。字段与生产签名流程以核心校验为准。

`GET /v1/releases` 未配置时返回 `{"configured":false,"catalog":null}`；配置后返回签名目录凭据，不附带可替换的信任根。过期返回 503。接口沿用来源、Host、速率限制和日志脱敏；没有客户上传 / 修改目录接口。发布者先签发，再部署并重启，服务核对目录与授权版本原始日期。

## 发布工具

`tools/release-delivery.mjs` 管理元数据和下载，不执行安装、替换应用或清理用户数据。所有命令需要固定配置，不从目录导入信任根。

```sh
# manifest 必须来自完成平台签名 / 兼容验收的真实产物。
# 私钥放在仓库外，仅当前用户可读；output 必须是新文件。
node tools/release-delivery.mjs sign --config delivery.json \
  --input manifest.json --private-key-file /private/release-key.pem \
  --key-id release-2026 --output releases.lpr

node tools/release-delivery.mjs verify --config delivery.json

node tools/release-delivery.mjs recommend --config delivery.json \
  --target android-universal --credential-file /private/device-license.txt \
  --license-keys-file license-public-keys.json --device-id DEVICE_ID \
  --installed-build 100 --installed-signer ORIGINAL_CERTIFICATE_SHA256

node tools/release-delivery.mjs download --config delivery.json \
  --version 1.0.3 --target android-universal --directory ./verified-downloads \
  --installed-build 100 --installed-signer ORIGINAL_CERTIFICATE_SHA256
```

版本、构建和路径仅为用法示例，不代表已发布资源。本机构建与签名必须来自实际应用，不能由网页自报。不提供许可时只推荐免费版本；凭据从文件读取，不写在命令行或结果中。

下载限制大小并核对最终 SHA-256，成功后以只创建新文件的原子操作发布。原有同名文件不覆盖；错误、截断、超量、取消、重定向或网络失败清理本轮临时文件，不自动重试。此工具不执行原生安装；Android 客户端的额外 APK 验签见下文，其他平台签名与安装交付仍待完成。

## 验证与剩余工作

15 项目录 / 下载检查通过，涵盖独立根、篡改、过期、修订下限、分支补丁、订阅到期重新计算、撤销、Android 构建和签名、取消及同名文件竞争。真实回环 HTTPS 验证 DNS / TLS 和最终字节；篡改后没有可安装文件残留。使用的是假安装内容，没有执行它们。

4 项服务 / 工具检查覆盖只读接口、未配置、过期、授权目录日期冲突、密钥分离、签发 / 验签及文件保护。没有真实邮件、付款、生产签发或上传。

仍需：Android 真机系统安装、其他平台原生交付；成套历史兼容包及配置备份恢复；原生存储与升级真机验收；各平台保留数据回退与 iOS 持续分发渠道；生产域名、存储和运维。这些均为未完成上线门槛。

```sh
node --test agent/test/release-*.test.mjs
# 服务需要 Node 24：
node --test licensing-service/test/releases.test.mjs
```

## 客户端页面与原生修订记录

“关于”页新增“版本与永久回退”，沿用现有卡片，显示本机构建、最新免费版本、许可匹配的 Pro 补丁和历史条目。不提供未验证安装链接；尚未接入原生下载时明确提示本平台未开放下载。普通网页提示使用安装版；演示模式不读取或写入真实目录。当前生产来源和公钥为空，检查按钮不会伪造可更新状态。

`web/release-client.json` 仅含 `schema:1`、固定 `serviceOrigin`、`allowedDownloadOrigins` 和内置 `minimumRevision`；独立根来自随包的 `release-public-keys.json`。目录操作提供 `config/read/fetch/accept/cancel`，固定 GET `/v1/releases`，不接受网页指定地址、账户会话或任意正文。HTTPS 采用系统证书验证，拒绝重定向；后台取消请求或丢弃过期响应。

流程为：读取原生配置 / 已确认记录 → 固定来源获取目录 → 完整结构 / 来源校验 → 原生验签与修订检查 → 确认保存 → 页面采用。旧缓存也重新验签、检查有效期；过期或公钥已轮换时不冒充当前可用目录，但允许刷新更高修订。CDN 来源变更不会清除已保存的修订下限。

- Android 使用 no-backup 目录中的独立 `release-catalog-v1.json`，通过 [AtomicFile](https://developer.android.com/reference/android/util/AtomicFile) 在应用锁保护下写入，同步后读回核对，才报告成功。损坏记录停止读取，不以空对象覆盖。元数据不含登录、配对或许可秘密。
- iOS 使用独立 `ThisDeviceOnly` Keychain 项；跨窗口共用观察状态与锁。写入失败保留原记录，在当前进程继续拒绝低于已验证修订的响应；恢复存储后可重试相同目录。发布根轮换不要求删除旧修订记录。
- 本机签名 / 构建信息从原生读取；Android 返回已安装证书散列，iOS 尚未提供安装签名验证时明确保留安装阻止原因。目录展示不授予 Pro，原功能仍依赖原签名许可。

验证：客户端 / 页面及真实 iOS JS 适配器首轮 9 项检查通过；Java 9 项签名 / 协议 / 公钥约束与 Swift 29 项验签、修订、时间、故障、跨窗口、轮换及内置下限检查通过。Android Java 编译和 9 组 iOS 本地核心通过，界面全量回归通过。后续已完成 Xcode 27.2 完整未签名设备编译，iPhone / iPad 临时模拟器各 3 项真实 WKWebView 检查通过，含公开版本配置与隔离环境写入阻止，见 [iOS 验证记录](../ios/README.md)。这些结果不替代真实 Android AtomicFile、iOS Keychain 和前后台网络验收。测试没有写真实 Keychain、账户、配对或用户配置。

```sh
node --test tests/ui/releases.cjs
JAVA_HOME=/path/to/retained-jdk DEVELOPER_DIR=/Library/Developer/CommandLineTools \
  node tests/native/release-catalog.mjs
DEVELOPER_DIR=/Library/Developer/CommandLineTools bash ios/tests/run-core.sh
```

## Android 直装渠道与系统确认

源码已接通“关于 → 版本与永久回退 → 下载 → 校验 → 继续安装”。原生只接受已验签目录中的版本号，安装只接受随机下载标识；网页不能指定 URL、散列或文件路径。目录、构建号和实际已安装签名在下载与交给系统前分别复核。目录过期不撤销已有永久许可。

- 下载采用系统 HTTPS 验证、流式大小 / SHA-256 检查，不跟随重定向。取消和进入后台会断开请求并拒绝迟到结果，失败清理本轮未完成文件。
- 使用官方 `apksig` 校验 APK v2 / v3 签名，实际签名必须同时匹配目录和本机原签名；拒绝仅 v1 签名、可调试 APK、错误包名 / 版本、低构建号、不兼容 SDK 或降低 target SDK 的包。
- 缓存在应用私有 no-backup 目录，随机标识、只创建新文件，有效 24 小时；下次下载清理过期缓存，也可手动移除。它不是永久安装包归档，安装前目录仍需有效。
- 点击安装才交给系统。未允许安装来源时提供独立设置按钮；从设置返回后需再点“继续安装”。只向系统安装程序提供单个 APK 的只读 URI。交给系统不显示“安装成功”，也不卸载旧应用或删除原配置。
- 安装前先保存本机加密配置检查点，失败停止安装；恢复需要原生确认，不回退许可修订或原生媒体。范围和验证见 [Android 配置恢复](ANDROID-STATE-RECOVERY.md)。
- 默认 `direct` 渠道包含安装权限；`-PlaunchpadDistribution=store` 移除 `REQUEST_INSTALL_PACKAGES` 和安装查询，并关闭直装能力。检测到 Google Play 安装来源也关闭直装入口。商店更新走原渠道；这不代表已通过商店审核。[Google Play 权限政策](https://support.google.com/googleplay/android-developer/answer/12085295)

使用保留的 JDK 17、Android SDK 35 和 apksig 8.9.2：

```sh
JAVA_HOME=/path/to/retained-jdk ANDROID_HOME=/path/to/retained-sdk \
  LAUNCHPAD_APKSIG_JAR=/path/to/apksig-8.9.2.jar node tests/native/release-apk.mjs
node --test tests/ui/releases.cjs
```

17 项原生专项使用临时签名密钥、真实签名 / 篡改 APK 和回环 HTTPS，覆盖证书不符、v1-only、截断、超量、重定向、编码、取消、同名文件保护和主机名验证。页面专项 14 项覆盖仅发送版本号、渠道与构建阻止、权限页不自动安装、取消绕过长队列及不误报安装成功。

Android Java 编译、隔离目录中的完整 release APK / D8 / 签名构建通过，商店合并清单和 BuildConfig 确认关闭直装权限与能力；界面全量和 9 组 iOS 核心回归通过。测试构建保留原包名、版本和签名，没有安装应用、更改系统权限或发布。JDK / 构建检查不能替代 Android 真机的 archive 解析、URI 授权、系统确认和覆盖升级验收；iOS 仍未开放安装包下载 / 安装。
