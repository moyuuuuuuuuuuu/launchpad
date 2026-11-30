# 启动台 0.3.2

把闲置 Android 平板变成 Windows / Mac 的局域网控制台。平板内置离线界面；电脑端在本机执行应用启动、切换和系统操作。

本版修复 Windows 提示乱码与默认图标、应用管理、紧凑布局、附近设备状态、屏保滚动和 Mac 锁屏后的空闲休眠。Android、Mac 和 Windows 发布版本统一为 0.3.2。iPhone / iPad 工程见 [iOS 安装说明](ios/README.md)，当前尚无可安装 IPA。详细变化见 [0.3.2 更新说明](UPDATE-0.3.2.md)。

[下载安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.3.2) · [全部版本](https://github.com/moyuuuuuuuuuuu/launchpad/releases)

| 平台 | 下载 |
| --- | --- |
| Android 8.0+ | [APK 测试包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.3.2/launchpad-0.3.2-android.apk) |
| macOS · Apple 芯片 | [DMG 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.3.2/launchpad-companion-0.3.2-mac-arm64.dmg) |
| Windows · x64 | [EXE 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.3.2/launchpad-companion-0.3.2-windows-x64-setup.exe) |

## 安装和升级

1. 平板安装 `launchpad-0.3.2-android.apk`。最低 Android 8.0；与前版使用相同测试签名，可直接覆盖安装，保留配置。
2. Mac 使用 `launchpad-companion-0.3.2-mac-arm64.dmg`，拖入 Applications 后打开，适用于 Apple 芯片。Windows x64 使用 `launchpad-companion-0.3.2-windows-x64-setup.exe`。
3. 更新电脑端前，从菜单栏 / 托盘中彻底退出旧版；关闭窗口只会隐藏软件。旧命令行版用 Ctrl+C 退出。新版读取原有配对数据。
4. 两台设备连接同一局域网。在平板点「新增设备」，选择自动发现的电脑，再输入电脑端六位配对码。首次配对后才能控制电脑。
5. 搜索不到时，可手动输入电脑端显示的 `http://局域网IP:43120`。配对码十分钟有效，可在电脑端刷新。

Mac 为 ad hoc 签名、未 Apple 公证；Windows 安装包未签名。当前是个人开发测试版。桌面端内置运行环境，无需另外安装 Node.js。

## 0.3.0 的变化

- 采用新的炭黑宽卡片界面，统一主界面、设备中心、应用详情、偏好设置与电脑控制端。
- 设备中心读取真实 CPU、内存和请求响应时间；指标不可用时显示空缺。响应时间包含电脑端处理时间。
- 首页点应用直接打开或切换；点右下角详情或长按进入详情，可查看运行状态及启动记录。
- 新增按电脑保存的应用历史：记录启动、窗口切换、失败原因和时间，支持搜索、结果筛选与再次打开。电脑保留最近 1000 条，历史页展示最近 200 条；清空需确认。
- 电脑端通过 mDNS / DNS-SD 发布 `_launchpad._tcp` 服务；Android 使用系统 NSD 自动发现电脑。首次仍需配对码，已配对电脑会自动重连。
- 电脑地址变化时重新发现，并先验证配对时保存的电脑身份，再发送授权凭证。多网卡电脑优先选择与平板同一子网的地址。电脑端监测网络地址变化并更新服务公告。
- Mac 锁屏改为调用系统锁屏入口，不再模拟 Control+Command+Q。打包后的控制端可检查锁屏组件是否可用。
- 修复 Apifox 等应用报 `Application can't be found`：按 `.app` 路径启动，运行中的应用通过 AppKit 激活。
- 错误提示改为可操作的说明，不再把整段系统命令与路径显示在平板上。

旧版授权升级后可继续使用。请在地址仍有效时至少连接新版电脑端一次，以保存电脑身份。如果升级时电脑 IP 已变化，可从发现列表重新选择并输入配对码，已有应用按钮会按电脑身份保留。

启动历史从本版开始积累，旧版未记录的操作无法补回。

## 显示与个性化

右上角「外观」仍为弹窗：四种粒子效果、卡片材质、自定义背景图片与遮罩强度。PNG / JPEG / WebP / GIF 最大 20 MB。

「偏好设置」包含自动连接、自动发现、操作音效、紧凑模式和四种强调色。「显示与屏保」中可选择深色、浅色、跟随系统或按时间自动（默认 07:00 浅色，19:00 深色），以及四方向、常亮、空闲时间与亮度。

屏保支持呼吸时钟、极简时钟、纯黑、自定义图片 / 静音循环视频；视频支持 MP4 / WebM，最大 64 MB，可设置文字和时钟。首触只唤醒。媒体文件保存在平板本机，清除应用数据会移除。

## 电脑端与使用边界

- 关闭窗口后保留菜单栏 / 托盘，从托盘菜单可彻底退出。「开机启动」指当前用户登录后后台运行。
- Windows 首次运行可能需要允许可信家庭局域网的防火墙访问。自动发现依赖 mDNS，多子网、访客 Wi-Fi、AP 隔离或阻止组播的路由器可能无法发现，手动连接仍可使用。
- 连接使用可信局域网 HTTP，不提供公网控制或云账号；电脑身份验证用于防止自动重连到错误电脑，不替代传输加密。
- Mac 控制端默认启用「锁屏后保持连接」：仅在服务运行时阻止自动空闲休眠，允许锁屏和显示器熄灭；可在电脑端关闭。手动睡眠、合盖或断网时无法保持连接。
- Mac 媒体键可能需要辅助功能权限，电脑端有权限设置入口。系统锁屏采用内部系统入口，未来 macOS 版本可能需要适配。
- Windows 应用置前可能被系统或应用自身限制；多窗口、全屏与所有第三方应用未穷举验证。
- 小米平板与 Windows 实机仍需验证，尤其 Android 服务发现、IP 变化后的完整重连链路、视频解码和登录自启动。具体检查范围见 [构建与校验记录](BUILD-VERIFICATION.md)。
- 外接数字音频设备可能不支持系统音量；读取失败时控件显示不可用。媒体模块发送系统媒体键，暂不读取实际曲目和封面。
- 「体验界面」不控制真实设备，也不写入真实启动历史。

## 从源码运行

控制服务要求 Node.js 20 或更新版本：

```sh
cd agent
npm ci
npm start
```

Mac 原生锁屏组件由源码构建，需安装 Xcode Command Line Tools。在项目根目录执行后再启动控制服务：

```sh
./agent/native/build.sh
```

CLI 端口使用 `PORT`，桌面软件端口使用 `LAUNCHPAD_PORT`，默认均为 43120。CLI 交互模式 `p` 刷新配对码，`r` 撤销全部授权，Ctrl+C 停止。桌面软件中可单独撤销每个平板。

默认电脑数据目录：Mac `~/Library/Application Support/LaunchpadAgent`；Windows `%APPDATA%/LaunchpadAgent`。`config.json` 含授权哈希及电脑身份私钥，`launch-history.json` 为启动历史；不要公开分享该目录。

## 构建与检查

```sh
node --test agent/test/*.test.mjs
```

Android 使用 JDK 17、SDK Platform 35 / Build Tools 35.0.0，设置 `ANDROID_HOME` 后：

```sh
cd android
./gradlew assembleDebug
```

桌面软件：先在 `agent/` 运行 `npm ci`，再运行：

```sh
cd desktop
npm ci
npm run dist:mac
npm run dist:win
```

桌面输出在 `desktop/dist/`。Mac 安装包需在 macOS 构建。完整更新说明见 [电脑端说明](DESKTOP-START.md)。

图标采用 Lucide，许可证随 `web/vendor/LUCIDE-LICENSE.txt` 提供；bonjour-service、Electron 和构建依赖采用各自许可证。

参考：[Android 网络服务发现](https://developer.android.com/develop/connectivity/wifi/use-nsd)、[bonjour-service](https://github.com/onlxltd/bonjour-service)。
