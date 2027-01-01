# 启动台

把闲置 Android 平板变成电脑控制台：启动与管理应用、编排快捷流程、控制声音、传递文件。支持 Windows / macOS，日常控制无需注册，配对后在可信局域网使用。

[官网与下载](https://moyuuuuuuuuuuu.github.io/launchpad/) · [下载 0.4.6 Beta 3](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.6-beta.3) · [更新说明](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.6-beta.3) · [使用指南](docs/USAGE.md)

![启动台深色首页：应用卡片、系统操作、媒体与音量控制](docs/images/home-dark-20261211.jpg)

*2026 年 12 月 11 日当前开发版的真实界面，使用演示数据；已发布 Beta 的布局与部分名称可能略有不同。*

## 可以做什么

- **应用入口与切换**：集中添加应用、网站和文件夹，卡片左右浏览、点击启动、长按拖拽排序；应用切换区按住滑动选择、松开确认，移出区域可取消。
- **运行中应用**：查看当前电脑实际运行的桌面应用，支持切换、最小化和正常退出，无需先添加快捷入口；需要保存或应用拒绝退出时，不会强制结束进程。
- **场景与快捷流程**：场景保存应用入口、外观、选中电脑、系统操作顺序与多个快捷流程，支持新建、复制、切换和配置导入导出。切换只更换配置；点击运行才执行流程，支持跨电脑编排、失败暂停、重试或跳过。普通快捷流程执行期间需保持启动台前台运行。
- **系统操作**：锁屏、截图、显示桌面与确认关机，支持按场景调整操作顺序。“唤醒屏幕”需要电脑控制端仍在线，不会代替用户解锁。
- **网络开机与 Windows 开机连接**：按电脑配置网络唤醒，有线网卡、BIOS 和局域网需支持，发送成功不代表已开机。Windows 可手动启用登录前后台服务，提供在线确认等有限能力；桌面控制仍需用户登录。
- **声音控制**：上一首、播放 / 暂停、下一首，配合系统音量、静音与麦克风静音；支持切换系统默认声音输入、输出设备。
- **文字与文件传递**：剪贴板只在点击时读取或写入，不后台监控。文件支持电脑间直传，也可由前台平板逐片中转；电脑直传可在控制服务中继续，平板接收、中转和主动发送需保持前台。保存到平板需明确选择目标或主动保存，电脑接收不覆盖同名文件。
- **个性化界面与屏保**：深浅主题、背景动效、卡片材质和自定义背景图；屏保支持呼吸时钟、极简时钟、纯黑及自定义图片 / 视频。宽屏下的应用切换区可放底部或两侧。
- **账户功能**：邮箱注册、登录和账户资料导出。场景与快捷流程保存在本机，不自动跨手机和平板同步。

以上介绍对应当前可下载的 **0.4.6 Beta 3**；实际控制能力取决于电脑系统权限和设备支持，Mac 相关窗口操作需要辅助功能权限。单文件 8 GB 是协议上限，浏览器导出暂限 512 MB；8 GB 真机传输、硬件网络唤醒及 Windows 登录前服务等仍需目标设备验收，详见 [本版本更新说明](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.6-beta.3)。

## 下载与上手

| 平台 | 安装包 |
| --- | --- |
| Android 8.0+ | [0.4.6 Beta 3 APK · 原版覆盖升级](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.3/launchpad-0.4.6-beta.3-android.apk) |
| Windows x64 | [0.4.6 Beta 3 · Windows x64 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.3/launchpad-companion-0.4.6-beta.3-windows-x64-setup.exe) |
| macOS 13+ · Apple 芯片 | [0.4.6 Beta 3 DMG](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.3/launchpad-companion-0.4.6-beta.3-mac-arm64.dmg) |

1. 电脑安装并打开控制端，平板安装 APK。
2. 两端接入同一可信局域网，在平板发现或手动选择电脑，输入电脑端六位配对码。
3. 添加常用应用，或创建自己的场景。

**升级提示：** Android Beta 沿用原版包名和签名，打开 APK 选择更新即可覆盖原版 0.4.0 / 0.4.4 / 0.4.5 及本次发布前的原版 0.4.6 测试包，保留配对与设置，不要先卸载。历史 0.4.1–0.4.3 的独立“启动台测试版”属于另一应用，不能被本 APK 覆盖。更新电脑端前先从菜单栏 / 托盘退出旧版，Windows 运行新版安装程序并从安装后的目录启动；关闭窗口只会隐藏。Mac 使用固定本地签名、未 Apple 公证；Windows 未签名。

Beta 3 的 Android 构建号为 15，可直接覆盖 Beta 2。Windows 使用全用户安装包，默认安装到 Program Files，沿用当前用户的 AppData 配对与配置；不要先卸载或清除数据。三端的 [SHA256 校验文件](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.3/SHA256SUMS.txt) 与构建验证记录见 Release。

## 界面预览

**快捷流程编排** · 把应用与系统操作按顺序组合。

![快捷流程编辑：应用启动、音量设置与执行顺序](docs/images/scene-editor-20261211.jpg)

<details>
<summary>查看浅色主题与外观设置</summary>

**浅色首页**

![启动台浅色首页](docs/images/home-light-20261211.jpg)

**背景与外观** · 动效、卡片材质、主题和遮罩。

![背景与外观设置抽屉](docs/images/appearance-20261211.jpg)

</details>

## 文档

本仓库维护官网和各平台客户端。授权签发、订单、支付与管理后台在独立的私有仓库维护。详见[代码范围与验证](docs/REPOSITORIES.md)。

[使用与开发指南](docs/USAGE.md) · [构建与验证](BUILD-VERIFICATION.md) · [iOS 工程说明](ios/README.md) · [历史版本](https://github.com/moyuuuuuuuuuuu/launchpad/releases)

连接用于可信局域网；ZeroTier 等私有网络可手动连接，高延迟会影响手势跟手性。详细使用边界与源码运行方式见使用指南。

## 开源协议

本项目采用 [Apache License 2.0](LICENSE) 开源。图标来自 [Lucide](web/vendor/LUCIDE-LICENSE.txt)，第三方图标与依赖保留各自的许可证和版权声明。
