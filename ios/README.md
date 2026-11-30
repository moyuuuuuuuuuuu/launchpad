# 启动台 iPhone / iPad 工程（0.3.1）

这是原生 iOS 工程源码，最低 iOS / iPadOS 16，支持 iPhone 与 iPad。它复用 `../web/` 界面，电脑端继续使用 0.3.0。

当前工作机没有完整 Xcode、iPhoneOS SDK 或可用的 iOS 签名证书，所以尚未完成 iOS 构建、真机安装或完整运行验证。本目录不是可直接安装的 IPA。

## 个人自用安装

1. 在 Mac 安装完整 Xcode，首次打开并完成其要求的组件安装。
2. 打开 `Launchpad.xcodeproj`。保留同级的 `../web/` 文件夹，工程会把它作为离线界面资源打包。
3. 在 Xcode 的账号设置中登录你自己的 Apple Account。账号和密码只在本机 Xcode 中输入。
4. 选择 Launchpad target → Signing & Capabilities，勾选 Automatically manage signing，选择你的 Personal Team。
5. 如提示 Bundle Identifier 冲突，改成自己的唯一名称，例如 `com.yourname.launchpad`。
6. 用数据线连接 iPhone / iPad，按设备提示完成信任与开发者模式设置；在 Xcode 选择该设备并运行。
7. 首次请求本地网络权限时允许启动台访问，电脑控制端与设备连接同一局域网，再选择电脑输入配对码。

个人账号安装需要按 Apple 的要求定期重新签名。之后加入 Apple Developer Program，可使用同一工程配置团队签名并上传 TestFlight，无需重写界面。

## 已准备的原生功能

- WKWebView 加载应用内置界面，主导航限制在应用资源目录。
- URLSession 局域网 API 桥，只接受私有 IPv4 地址和规定请求方法，拒绝跳转到其他地址。
- Keychain 保存本机配置和凭证，不同步到其他设备。
- Network.framework 搜索 `_launchpad._tcp` 服务，建立短暂 TCP 连接以解析可达 IPv4 地址。
- CryptoKit 校验电脑身份，兼容电脑控制端的 P-256 签名；不依赖本地页面是否提供 WebCrypto。
- 前台常亮、屏保调暗、方向请求和后台亮度恢复。
- 原生确认 / 改名对话框，以及与 Android 相同的搜索 loading 和顶部提示样式。

## 验证边界

共享核心 `ClientCore.swift` 已用本机 macOS SDK 编译检查，P-256 身份校验和局域网地址校验通过。UIKit / WKWebView 外壳只做 Swift 语法检查，Info.plist 和 Xcode 工程结构已解析检查。

本机使用 Network 框架的发现探测未返回电脑，不能据此确认 iOS 自动发现可用；后续需要用 iPhone / iPad 真机验证和排查。

iOS SDK 编译、签名、Bonjour 实机发现、文件选择、本地媒体持久化、旋转、常亮和设备权限流程都尚未验证。请先在 Xcode 用真机验证后，再考虑 TestFlight 分发。

参考：[Apple 开发者账号与个人设备测试](https://developer.apple.com/help/account/basics/about-your-developer-account/)、[Apple Developer Program](https://developer.apple.com/help/account/membership/programs-overview)、[本地网络权限](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。
