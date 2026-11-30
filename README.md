# 启动台 0.4.0

把闲置 Android 平板变成 Windows / Mac 的局域网控制台。平板内置离线界面；电脑端在本机执行应用启动、切换和系统操作。

本版新增跨电脑场景、声音输出和麦克风输入设备切换、麦克风静音、应用拖动排序、多选添加、网站 / 文件夹入口、双向文字剪贴板、文件传输及首页应用切换滑动区。Android、Mac、Windows 均需更新到 0.4.0。iPhone / iPad 工程见 [iOS 安装说明](ios/README.md)，当前尚无可安装 IPA。

[下载安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/tag/v0.4.0) · [全部版本](https://github.com/moyuuuuuuuuuuu/launchpad/releases)

| 平台 | 下载 |
| --- | --- |
| Android 8.0+ | [APK 测试包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.0/launchpad-0.4.0-android.apk) |
| macOS 13+ · Apple 芯片 | [DMG 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.0/launchpad-companion-0.4.0-mac-arm64.dmg) |
| Windows · x64 | [EXE 安装包](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.0/launchpad-companion-0.4.0-windows-x64-setup.exe) |

## 安装和升级

1. 平板安装 `launchpad-0.4.0-android.apk`。最低 Android 8.0；与前版使用相同测试签名，可直接覆盖安装，保留配置。
2. Mac 使用 `launchpad-companion-0.4.0-mac-arm64.dmg`，拖入 Applications 后打开，适用于 Apple 芯片。Windows x64 使用 `launchpad-companion-0.4.0-windows-x64-setup.exe`。
3. 更新电脑端前，从菜单栏 / 托盘中彻底退出旧版；关闭窗口只会隐藏软件。旧命令行版用 Ctrl+C 退出。新版读取原有配对数据。
4. 两台设备连接同一局域网。在平板点「新增设备」，选择自动发现的电脑，再输入电脑端六位配对码。首次配对后才能控制电脑。
5. 搜索不到时，可手动输入电脑端显示的 `http://局域网IP:43120`。配对码十分钟有效，可在电脑端刷新。

Mac 为 ad hoc 签名、未 Apple 公证；Windows 安装包未签名。当前是个人开发测试版。桌面端内置运行环境，无需另外安装 Node.js。

## 场景与常用功能

- 首页「我的场景」或顶部「场景」可新建、编辑、复制和删除场景。每一步绑定已配对电脑，支持打开应用 / 网站 / 文件夹、锁屏、唤醒屏幕、切换音频输入 / 输出、音量、麦克风静音和等待。最多 24 个场景，每个 30 步。
- 场景步骤可拖动排序，也可用上移 / 下移按钮调整。执行显示逐步进度；失败默认暂停，可重试、跳过或停止后续步骤。进入后台暂停；应用重新启动后不自动重放中断步骤。重复请求在电脑端 30 分钟内去重，电脑端重启后去重记录不保留。
- 场景在平板本机保存，可在场景页手动备份到当前电脑 / 合并导入。备份只包含电脑 ID 与操作配置，不包含配对凭证。跨电脑执行由前台启动台协调，需要保持启动台前台运行。
- 首页应用区点「排序」后拖动卡片，再点「完成排序」。键盘方向键也可调整；顺序按电脑分别保存。「添加应用」支持多选，已有应用标记为已添加。
- 首页「网站 / 文件夹」添加目标电脑上的快捷入口；网站仅支持 HTTP / HTTPS，文件夹需要完整路径。随后也可以在场景中选择。
- 「声音设备」切换系统默认输出和默认麦克风输入。「麦克风静音」作用于默认输入设备；Mac 优先使用原生静音，不支持时保存输入增益并降为零，取消后恢复。应用单独指定设备时需在对应应用内调整。
- 「唤醒屏幕」仅供控制服务仍在线、电脑锁定且屏幕熄灭时使用；保持锁屏，需要在电脑上自行解锁。不提供系统睡眠或关机后的网络唤醒。
- 首页独立滑动区：按住打开 Mac Command+Tab / Windows Alt+Tab，左右滑动选应用，松开确认，移出区域或取消手势则取消。键盘左右选择，Enter 确认，Escape 取消。断开连接后有服务器和原生组件双重超时释放；Mac 需要辅助功能权限，锁屏时不能切换。
- 「文字剪贴板」提供电脑读取 / 写入、本机读取 / 复制，仅点击时传输，最多 200 KB 文本，不后台监控。
- 「文件传输」每个文件最多 20 MB，分片传送并校验 SHA-256。平板发送的文件保存在电脑「下载 / 启动台传输」，同名文件不会覆盖；接收文件不会自动删除。电脑发送需在电脑控制端选择文件，平板再下载到所选位置；电脑端待发送副本保留 24 小时，原文件保留。已配对平板均可获取电脑明确选择的待发送文件。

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
npm ci --prefix tests/ui
npm test --prefix tests/ui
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
