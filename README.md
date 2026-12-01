# 启动台

把闲置 Android 平板变成电脑控制台：点开应用、切换窗口、控制声音，让一连串操作变成一次点击。支持 Windows / macOS，平板界面离线可用。

[下载 0.4.3 测试版](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.3) · [更新说明](RELEASE-0.4.3.md) · [使用指南](docs/USAGE.md)

![启动台深色首页：应用卡片、系统操作、媒体与音量控制](docs/images/home-dark.jpg)

*当前版本实际截图，使用演示设备与应用数据。*

## 可以做什么

- **应用启动与切换**：Windows / Mac 多设备管理，应用卡片直接拖动，触屏长按排序。
- **一键场景**：组合打开应用、系统操作和声音设置，支持跨电脑编排、暂停与重试。
- **系统与声音控制**：锁屏、截图、显示桌面、媒体控制、音量及输入 / 输出设备切换。
- **内容传递**：双向文字剪贴板、文件传输、网站与文件夹快捷入口。
- **个性化界面**：深浅主题、背景动效、自定义图片与视频屏保，切换条可放底部或两侧。

## 下载与上手

| 平台 | 安装包 |
| --- | --- |
| Android 8.0+ | [0.4.3 APK 测试包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.3/launchpad-0.4.3-android-test.apk) |
| Windows x64 | [0.4.3 EXE 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.3/launchpad-companion-0.4.3-windows-x64-setup.exe) |
| macOS 13+ · Apple 芯片 | [旧版 0.4.0 DMG](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.0/launchpad-companion-0.4.0-mac-arm64.dmg)，不含本轮更新 |

1. 电脑安装并打开控制端，平板安装 APK。
2. 两端接入同一局域网，在平板新增设备，输入电脑端六位配对码；也可手动填写电脑地址。
3. 添加常用应用，或创建自己的场景。

**升级提示：** 更新电脑端前先从托盘退出旧版。Android 0.4.3 可直接覆盖此前的 0.4.1 / 0.4.2“启动台测试版”；与原包名的 0.4.0 可并存，首次安装测试版需要配对，无需卸载旧版。Windows 安装包未签名。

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
