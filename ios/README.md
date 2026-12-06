# 启动台 iPhone / iPad 开发版（0.4.6，Build 13）

面向 iOS / iPadOS 16 及以上的通用原生工程，同时支持 iPhone 和 iPad。共享 `../web/` 的当前安卓界面及业务代码，共享界面及电脑端版本使用 0.4.6 Beta 2；iOS 工程保持 Apple 要求的 0.4.6 / build 14。保留原有 `com.moyuu.launchpad.ios` 标识和 Keychain 服务，升级不主动清除配对与设置。

## 功能对齐

| 功能 | iPhone / iPad 实现 |
| --- | --- |
| 配对、电脑身份校验、多电脑管理 | Bonjour 发现、URLSession 局域网桥、CryptoKit P-256 校验、Keychain 保存配置；按 iPhone / iPad 标识配对设备 |
| 应用、网站、文件夹、排序、运行中应用 | 使用安卓同一套界面和电脑 API，支持长按排序、滑动与键盘操作 |
| 场景编排、跨电脑执行、暂停与重试 | 共享场景执行器；离开前台时暂停场景，取消未完成网络请求 |
| 系统操作、媒体、音量、输入 / 输出切换、麦克风 | 使用与安卓一致的电脑端 API |
| 双向文字剪贴板 | UIPasteboard 原生读写，只在主动点击时访问，每次最多 200 KB |
| 多设备文件分发、续传、暂存与接收 | 共享分发器；电脑直传优先，无法直连时前台逐片中转；8 GB 协议上限、512 KB 分片和增量 SHA-256 |
| 本机文件与导出 | 私有磁盘暂存、校验完成后保留、系统“文件”导出器；后台、取消及重启清理未完成分片 |
| 自定义背景、屏保图片与视频 | 原生磁盘媒体存储，最大 64 MB，分片读写和校验；替换失败保留旧素材 |
| 主题、背景动效、常亮、屏保亮度与方向 | 共享主题及省电策略；原生常亮、亮度恢复与方向请求；安全区域适配刘海、横屏和 Home 指示条 |

iOS 没有公开的“把自己最小化”API，首页返回操作不会强制退出应用，请使用系统 Home / 多任务手势。反向竖屏与旋转可能受到机型、方向锁定及系统规则限制；不绕过系统限制。屏保属于应用前台，维持安卓的空闲降频策略；真正进入后台会暂停传输并清理未完成缓存。WebM 等视频格式的播放能力取决于系统 WebKit，优先选用 MP4。

## 本地构建

安装并首次打开完整 Xcode，完成协议与需要的组件安装。无需付费开发者会员即可编译模拟器版本或未签名设备版本：

```sh
xcodebuild -project ios/Launchpad.xcodeproj -scheme Launchpad \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath work/ios-device CODE_SIGNING_ALLOWED=NO build

xcodebuild -project ios/Launchpad.xcodeproj -scheme Launchpad \
  -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath work/ios-simulator CODE_SIGNING_ALLOWED=NO build
```

设备产物：`work/ios-device/Build/Products/Release-iphoneos/Launchpad.app`。模拟器产物：`work/ios-simulator/Build/Products/Debug-iphonesimulator/Launchpad.app`。**未签名设备构建不能直接安装到真机**，也不是可公开分发的 IPA。

## 免费安装到自己的设备

1. 打开 `ios/Launchpad.xcodeproj`，在 Xcode Settings → Apple Accounts 登录自己的 Apple 账号。
2. 在 Launchpad target → Signing & Capabilities 启用 Automatically manage signing，选择自己的 Personal Team。
3. 如标识冲突，使用自己的唯一 Bundle Identifier；之后保持同一个标识和 Team 以便升级。
4. 连接 iPhone / iPad，完成设备提示的信任及开发者模式设置，在 Xcode 选择该设备并运行。
5. 允许本地网络权限，与电脑控制端连接同一可信局域网并配对。

个人免费账号由 Xcode 管理开发签名，无需单独购买证书。Apple 当前规定免费个人签名描述文件有效期为 7 天，过期需要重新构建安装；最多注册 3 台设备、每台最多安装 3 个此类 App。TestFlight / App Store 分发需要 Apple Developer Program 会员。账号密码、证书和描述文件不放入仓库。

## 自动验证

```sh
bash ios/tests/run-core.sh
npm ci --prefix tests/ui --ignore-scripts
npm test --prefix tests/ui
node --test agent/test/ios-media.test.mjs
node ios/tests/run-simulators.mjs
```

原生核心测试覆盖地址限制、分片顺序、SHA-256、导出、空文件、进入后台后的旧请求、清理、重启和媒体安全替换。共享界面测试同时运行浏览器、Android 风格原生桥和真实 iOS JavaScript 桥适配器。模拟器测试会为 iPhone 和 iPad 新建专用测试设备，验证 WKWebView 真实消息回调、原生剪贴板、文件与媒体读写及界面宽度，并在完成后删除自己创建的测试设备。需要先在 Xcode 下载可用 iOS Simulator 运行时；测试目标最低 iOS 17，应用本身最低 iOS 16。

`.github/workflows/ios.yml` 自动构建设备与模拟器版本，并运行两类设备的集成测试。Actions 产物 `launchpad-ios-builds` 为开发构建，`launchpad-ios-test-results` 包含测试结果与截图。不会上传证书、自动签名或发布到 TestFlight。

## 验证边界

配置读取 / 保存保护见 [iOS 本机配置保护](../docs/IOS-STATE-PROTECTION.md)。Keychain 读取失败不会再变成空白配置，保存需原生写入并回读确认；此保护不包含升级前检查点或媒体 / 授权回退。

2026-12-05 本轮源码已在 Xcode 27.2 / iOS SDK 27.2 完整编译：隔离目录中的 Release 未签名设备构建，以及 Debug 模拟器测试均通过。iPhone 18 Pro 与 iPad mini（A20 Pro）专用临时模拟器各通过 5 项测试：真实 WKWebView 文件 / 剪贴板 / 媒体桥接、公开版本配置与隔离环境写入 / 网络阻止、共享界面布局、配置读取失败时停止普通启动，以及显式重读 / 普通刷新 / 网页进程终止回调后的新快照。结果位于 `work/ios-test-results/summary.json` 和对应 `.xcresult`。

版本配置明确返回 iOS 暂不支持下载或直接安装。集成测试只开放 `config` 的随包公开配置读取，其余账户、目录持久化与网络操作仍被阻止，不接触真实 Keychain、账户或配对。测试不代表 iOS 公共分发渠道或真实签名升级已经完成。

编译、自动回归和模拟器通过不能代替真机验证。Bonjour 自动发现及本地网络授权、实际设备旋转和背光、相册 / iCloud 文件选择、系统“文件”导出、跨电脑长时间传输、完整 8 GB 实传仍需连接真实 iPhone / iPad 检查。安装与公开分发方式确定之前，官网不提供声称可直接安装的 iOS 下载按钮。

参考：[Apple 个人账号与免费安装限制](https://developer.apple.com/help/account/basics/about-your-developer-account/)、[开发者会员与分发](https://developer.apple.com/help/account/membership/programs-overview/)、[本地网络权限](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。
