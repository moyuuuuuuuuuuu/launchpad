# 启动台

把闲置 Android 平板变成电脑控制台：点开应用、切换窗口、控制声音，让一连串操作变成一次点击。支持 Windows / macOS，平板界面离线可用。

[官网与下载](https://moyuuuuuuuuuuu.github.io/launchpad/) · [下载 0.4.6 Beta](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.6-beta.2) · [更新说明](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.6-beta.2) · [使用指南](docs/USAGE.md)

![启动台深色首页：应用卡片、系统操作、媒体与音量控制](docs/images/home-dark.jpg)

*较早 Beta 的界面截图，使用演示数据；新版布局和部分名称已有调整。*

## 可以做什么

- **应用启动与切换**：Windows / Mac 多设备管理，应用卡片单行横向滑动，长按拖拽排序。
- **场景与快捷流程**：按使用场景组织应用和外观；点击运行才执行流程，支持跨电脑编排、暂停与重试。
- **系统与声音控制**：锁屏、截图、显示桌面、媒体控制、音量及输入 / 输出设备切换。
- **内容传递**：双向文字剪贴板、文件传输、网站与文件夹快捷入口。
- **账户与 Pro 测试**：邮箱注册登录，支持手动授予的订阅激活与账户资料导出；模板部署与电脑后台执行使用 Pro，购买和正式版试用尚未开放。
- **开机与排序**：按电脑配置局域网唤醒，系统操作支持拖拽排序。实际唤醒能力取决于电脑硬件和系统设置。
- **个性化界面**：深浅主题、背景动效、自定义图片与视频屏保，切换条可放底部或两侧。

## 下载与上手

| 平台 | 安装包 |
| --- | --- |
| Android 8.0+ | [0.4.6 Beta APK · 原版覆盖升级](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-0.4.6-beta.2-unified-scenes-android.apk) |
| Windows x64 | [0.4.6 Beta 2 · 启动修复包（已验证 Windows 服务启动）](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-companion-0.4.6-beta.2-windows-x64-startup-fix-setup.exe) |
| macOS 13+ · Apple 芯片 | [0.4.6 Beta DMG](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-companion-0.4.6-beta.2-mac-arm64.dmg) |

1. 电脑安装并打开控制端，平板安装 APK。
2. 两端接入同一局域网，在平板新增设备，输入电脑端六位配对码；也可手动填写电脑地址。
3. 添加常用应用，或创建自己的场景。

**升级提示：** Android Beta 沿用原版包名和签名，打开 APK 选择更新即可覆盖原版 0.4.0 / 0.4.4 / 0.4.5 及本次发布前的原版 0.4.6 测试包，保留配对与设置，不要先卸载。历史 0.4.1–0.4.3 的独立“启动台测试版”属于另一应用，不能被本 APK 覆盖。更新电脑端前先从菜单栏 / 托盘退出旧版，Windows 覆盖安装到原目录，再从该目录启动；关闭窗口只会隐藏。Mac 使用固定本地签名、未 Apple 公证；Windows 未签名。

Windows 请重新下载上方启动修复包，不要重复运行本机已下载的旧 Beta 2 安装包。修复包大小为 122,359,028 字节，SHA256 为 `6d1207a38b9c2cbd550b5b8ef3d41050816fcddb95201bfb91eabd329089c813`；[下载校验文件](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/windows-startup-fix-SHA256SUMS.txt)。覆盖更新后应显示“设备已就绪／连接服务运行中”，原配对和应用入口保留。

## 界面预览

**场景编排** · 把应用与系统操作按顺序组合。

![场景编辑：应用启动、音量设置与执行顺序](docs/images/scene-editor.jpg)

<details>
<summary>查看浅色主题与外观设置</summary>

**浅色首页**

![启动台浅色首页](docs/images/home-light.jpg)

**背景与外观** · 动效、卡片材质、主题和遮罩。

![背景与外观设置抽屉](docs/images/appearance.jpg)

</details>

## 文档

[使用与开发指南](docs/USAGE.md) · [构建与验证](BUILD-VERIFICATION.md) · [iOS 工程说明](ios/README.md) · [历史版本](https://github.com/moyuuuuuuuuuuu/launchpad/releases)

连接用于可信局域网；ZeroTier 等私有网络可手动连接，高延迟会影响手势跟手性。详细使用边界与源码运行方式见使用指南。

## 开源协议

本项目采用 [Apache License 2.0](LICENSE) 开源。图标来自 [Lucide](web/vendor/LUCIDE-LICENSE.txt)，第三方图标与依赖保留各自的许可证和版权声明。
