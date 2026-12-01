# 平板音视频后端

## 延后功能分支中的免费声音共享

按当前决定，本功能组从主线撤下，留在独立分支继续开发。麦克风、扬声器、相机的现有页面、接口、原生源码和测试一起保留，不向当前主线发布。

扬声器已改为**免驱的系统声音共享**：Windows 使用 miniaudio 的 WASAPI loopback，Mac 14.2 及以上使用 Core Audio tap；48 kHz 双声道 Float32 经现有 WebRTC 发送到平板。不开物理麦克风、不新增系统可选的“平板扬声器”、不更换电脑默认设备，也不自动静音电脑本地播放。Mac 仅在开启时请求系统音频录制权限。关闭通道或切换主机即停止采集，音视频其他通道仍独立。

验证：Windows x64 用户态组件已在 Mac 通过 Zig 0.14.1 交叉编译；Mac helper 已编译为 arm64/x86_64。生成音频模式用于验证 44.1 kHz 到 48 kHz 重采样、非零 PCM、帧边界与 EOF 关闭，不申请系统声音采集权限。Windows 原生运行、Mac 实际系统音频授权和实体平板仍需实测，不能把交叉编译当成 Windows 实机验证。

Windows 构建：`LAUNCHPAD_ZIG=/path/to/zig node agent/native/av/free/build-windows.cjs`；也可在 Windows VS x64 开发者命令行直接执行该 Node 脚本。只构建用户态声音采集程序，无需 WDK、EV 证书或驱动安装。

原自研驱动、相机扩展和首次安装流程作为待办源码留存；尚未完成免费现成组件替换。VB-CABLE 原包有条件允许捆绑，麦克风/扬声器要独立路由；普通 Authenticode 签名的开源驱动不能当成微软内核签名。OBS Windows 虚拟摄像头可作为后续复用候选，但本次用户已决定延后，不声称完成该接入。Mac 相机暂无已核实可免费内置的替代组件。

本轮接通独立通道的会话、Android 授权、WebRTC 收发、Electron 媒体进程和 macOS 原生组件。尚未安装本机驱动，也没有将源码改动覆盖到已安装的控制端或平板。新增 Windows x64 原生组件源码与首次启用安装流程，但尚未在 Windows 编译、完成发布签名或实机验证，不能将其标记为可用成品；iOS 也未实机验证。

## 通道与页面规则

麦克风（平板 → 电脑）、扬声器（电脑 → 平板）、相机（平板 → 电脑）分别建立 RTCPeerConnection 和后端会话。关闭、报错或更改其中一个通道的目标，不重建其他通道。共享默认关闭；从旧版纯界面配置升级时也不会自动打开采集。进入后台会停止三个通道，需要手动重新开启。

保留设备旁三个灰色图标和既有共享菜单；没有添加设备栏右侧入口。「共享设置」定位既有偏好设置的通用分类。图标只有实际连接后才点亮，电脑未安装驱动时返回明确原因。

自动跟随开启时，目标随当前电脑变化；关闭后目标保持不变，可分别手动选择。先停本地采集和旧连接，再为对应通道建立新会话。若旧主机失联，服务端最多在 18 秒租约结束后释放原生资源。

## 信令接口

全部接口沿用已有配对 Bearer 凭据和 Origin / LAN Host 检查；SDP 不通过公开接口交换。媒体由 WebRTC 的 DTLS/SRTP 传输，不经过 JSON 信令接口。当前仅配置局域网 host ICE 候选，不使用外部 STUN/TURN。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/av` | 本机能力与此平板自己的会话 |
| POST | `/api/av/install` | `{channel,confirmed:true}`，只启动内置的固定组件安装流程 |
| POST | `/api/av` | `{channels:[单个通道],offer:SDP}`，返回会话 ID 和 answer |
| POST | `/api/av/:id/heartbeat` | 续期并报告连接状态 |
| POST | `/api/av/:id/mute` | 此会话麦克风静音，不关闭连接 |
| DELETE | `/api/av/:id` | 只关闭指定通道 |

每个系统虚拟端点同一时间只允许一个平板占用；其他平板不能查看、关闭或静音别人的会话。撤销配对会关闭该平板的全部通道；控制端退出会停止原生进程。18 秒租约到期后清理，清理周期不超过 2 秒。普通命令行 agent 没有 Electron 媒体桥时，接口明确报告不可用。

电脑端提供受本地窗口校验保护的 `desktop.avState()`、`desktop.disconnectAV(id)`、`desktop.installAudioDriver()`、`desktop.activateCamera()` 接口。首次开启时先查询组件能力：已就绪直接连接；缺少可安装组件时只在既有音视频操作中弹出确认。取消保持关闭；确认后启动电脑系统安装流程，等待真实端点可用才请求采集权限和建立 WebRTC。安装、取消、等待和失败均不关闭其他通道。Windows 的 UAC 由系统处理；代码不绕过用户批准或签名校验。

## Mac 音频组件

`agent/native/av/AudioDriver.cpp` 使用 MIT 的 libASPL（上游及固定提交见 vendor/libaspl/UPSTREAM），注册两个可见设备：

- `启动台 · 平板麦克风`：系统输入，UID `com.moyuu.launchpad.av.microphone`。
- `启动台 · 平板扬声器`：系统输出，UID `com.moyuu.launchpad.av.speaker`。

各有一个隐藏桥接端点，普通声音设备列表和选择接口不会暴露它们。Electron 的专用音频进程经 AudioQueue 写入麦克风或读取扬声器，48 kHz / 双声道 Float32；缓冲欠载输出静音，队列有界。PCM 不落盘。

麦克风虚拟输入带原生静音控制。现有 `/api/microphone` 仍控制**系统默认输入**，对本驱动使用其 CoreAudio mute control。默认输入选为平板麦克风后，已有麦克风静音按钮控制该虚拟输入。应用若单独指定其他输入，仍需在对应应用调整。不会因静音而断开相机或扬声器。

构建：

```sh
sh agent/native/av/build-mac.sh
sh agent/native/av/package-audio.sh
```

安装包生成在 `agent/native/av/build/LaunchpadAudio-1.0.0.pkg`。**安装需要管理员确认，安装脚本会重启 coreaudiod，短暂中断所有 Mac 音频。** 本轮只构建和检查包内容，未执行安装。安装后还需启动包含本轮代码的控制端，再用真实平板验证。

## Mac 相机组件

`CameraExtension.swift` 为 Core Media I/O Camera Extension，提供 `启动台 · 平板相机`。独立接收进程将 WebRTC 解码画面转为 1280×720 BGRA；相机扩展按需在 15 fps 推送。App Group 内使用固定尺寸映射文件和序列号校验，断开时清零，过期画面输出黑帧；不保留视频历史。

```sh
sh agent/native/av/build-camera.sh
```

会生成 universal 相机扩展和通过 Node-API 调用系统扩展激活的原生模块。`LAUNCHPAD_APPLE_TEAM_ID` 决定 Mach service 前缀，`LAUNCHPAD_CAMERA_SIGN_IDENTITY` 可指定扩展签名。正式集成还需要：

1. Apple 授权签名及 provisioning profile，主程序具备 `CameraHost.entitlements`，扩展具备 `CameraExtension.entitlements`，写映射文件的原生进程也需同一 App Group 授权。
2. 扩展放在控制端 `.app/Contents/Library/SystemExtensions/` 内；控制端安装在 `/Applications`。
3. 用户允许相机扩展。`desktop.activateCamera()` 只在主程序签名实际具有系统扩展 entitlement 时发起，报告是否需要系统批准或重启。

现有固定本地自签证书不是 Apple Developer ID；本轮保留现有升级签名身份，不自动更换，也不修改 macOS 安全设置。扩展的开发编译成功不代表系统已经允许加载。

参考：[Apple 相机扩展](https://developer.apple.com/documentation/coremediaio/creating-a-camera-extension-with-core-media-i-o)、[libASPL 上游](https://github.com/gavv/libASPL)。

## Windows 原生组件与安装

源码在 `agent/native/av/windows/`，详细构建步骤和待验证项见该目录的 `README.md`。

- 音频基于 Microsoft SimpleAudioSample（MIT，固定提交见 `UPSTREAM-audio.md`）。独立 WaveRT 麦克风与扬声器端点，固定本地 IOCTL 桥，48 kHz 双声道；环形缓冲有界，欠载或过期输出静音。取消示例正弦波和录音文件。受保护的输出流不转发到平板。
- 系统输入输出名称带 `Launchpad Tablet`；原有声音设备选择接口可枚举这些端点。现有静音接口仍操作系统默认输入，原生桥读取虚拟输入的 mute/volume 状态，将后续 PCM 置零或缩放。此逻辑尚需 Windows 原生验证。
- 相机基于 Microsoft Windows-Camera MediaSource（MIT，固定提交见 `UPSTREAM-camera.md`），使用自己的 COM CLSID 和 Windows 11 `MFCreateVirtualCamera`。1280×720 BGRA 固定文件映射，序列校验；断开清空、超过 1 秒输出黑帧。Windows 10 不提供相机安装入口；音频代码目标为 Windows 10 2004 及以后。
- `AVSetup.cpp` 仅安装随程序携带的固定组件，不接受路径或命令。音频注册独立 root PnP 设备并交给系统驱动安装；相机 DLL 复制到受保护的 Program Files 目录并注册 COM。相机帧文件只允许发起安装的用户写入，FrameServer 的 LocalService 可读。安装用系统 UAC，取消不会进入采集。
- Windows 发布包只内置 `windows/bin/`；构建必须先通过发布签名校验和 SHA-256 清单检查。首启时再次检查文件完整性；不会在启用共享时在线下载驱动。音频安装一次同时提供麦克风、扬声器，后续开关仍各自独立。组件存在时，相机只重新激活，不再次要求管理员安装。

用户点击允许只完成安装或启用授权，不能替代驱动签名。参见 [Microsoft 内核驱动签名要求](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/kernel-mode-code-signing-requirements--windows-vista-and-later-) 和 [虚拟相机接口](https://learn.microsoft.com/en-us/windows/win32/api/mfvirtualcamera/nf-mfvirtualcamera-mfcreatevirtualcamera)。Windows 的编译、签名和真实端点行为均尚未验证。

## Android 与验证

Android 只向内置 `https://launchpad.local` 前台页面授予**已请求且由用户批准**的麦克风或相机资源；未知 WebView 权限一律拒绝。新增 CAMERA、RECORD_AUDIO 声明和运行时授权，拒绝权限不会关闭其他媒体通道。Java 源码已用 JDK 17 和 Android 35 API 编译；尚未在实体平板覆盖安装验证。

验证命令：

```sh
npm test --prefix agent
npm test --prefix tests/ui
desktop/node_modules/.bin/electron tests/av/webrtc.cjs
```

服务端和客户端自动检查涵盖独立关闭、重连、目标切换、会话归属、静音、租约过期、撤销配对、权限拒绝，以及授权对话框返回前用户已关闭通道的清理。Electron 实测使用生成的振荡器和画布，确认双向非零音频、静音/恢复、连续视频帧，以及关麦克风后相机继续收帧；未调用实体麦克风或相机。

原生驱动环形缓冲、独立读者、欠载静音、静音/恢复也单独执行验证。系统设置实际列出设备、实体平板的音质/延迟/回声、会议软件兼容性，以及相机扩展正式签名后的加载都仍需安装后实测。

## 当前交付边界

Android 和 Mac 原生组件沿用上述验证结果。Windows 新增源码、固定组件安装器、内置资源打包与发布检查；本机是 Mac，没有 VS/WDK、可用 Windows 构建机或发布签名材料，尚未生成 Windows AV 二进制，也未安装验证。免驱声音共享可单独构建；麦克风和相机的历史自研方案仍缺少签名组件，运行时报告不可用，不会用未签名驱动冒充可用端点。iOS 也尚未做音视频真机验证。

沿用项目可信局域网配对及 HTTP/原生桥信令；媒体使用 WebRTC DTLS/SRTP，不使用公网 STUN/TURN，也没有将现有信令宣称为公网可用的端到端安全通道。

Mac 测试构建位于 `desktop/dist-av-backend/mac-arm64/启动台控制端.app`，没有覆盖 `/Applications` 的现有程序。测试时先从托盘退出旧控制端，避免相同应用身份的单实例机制把请求交给旧程序。相机的系统激活仍要求 Apple 授权签名并安装到 `/Applications`。
