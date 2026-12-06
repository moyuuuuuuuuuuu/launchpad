# 桌面打包后的隔离验证

更新：2026-12-05。实际构建与运行已完成；不是正式分发或真机覆盖升级验收。

## 使用的内容与隔离范围

使用当前锁定的 electron-builder 26.18.0、Electron 45.5.0、共享界面与服务端源码。Mac arm64 和 Windows x64 的保留缓存压缩包先与 Electron 官方 [SHASUMS256.txt](https://github.com/electron/electron/releases/download/v45.5.0/SHASUMS256.txt) 对照，文件名 / 版本和完整 SHA-256 一致后才使用。

脚本 `tests/integration/desktop-packaged.mjs` 在独立临时目录复制源码、编译原生助手、构建 Mac 应用目录及 Windows NSIS 安装程序。只有临时项目使用 `1.0.0`，用于验证 `app.getVersion()` 触发正式默认 HTTPS；仓库版本仍为 `0.4.6-beta.1`，不是正式版本号已经确定或发布。

Mac 临时包跳过正式签名，原生助手仅临时 ad-hoc 签名；Windows 临时安装程序不签名。没有读取正式签名私钥、改原签名配置、安装到系统、替换已有控制端或运行 Windows 安装程序。应用目录、测试安装程序与临时私钥 / 配置均已在结束时清理，不提供下载。

## 已证明的内容

- 实际打包得到的 ASAR、服务资源和共享界面可用。检查服务核心与界面文件为当前源码字节，私有配置 / 检查点测试样本没有进入资源输出。
- 实际 Mac 应用以独立配置和端口启动，验证的是 `app.isPackaged` 下的资源路径、内置运行时与正式默认 HTTPS，包含身份绑定 TLS。
- 临时签名 lp2 凭据和临时设备私钥完成逐次 Pro 请求；复制配对令牌读取的普通授权状态不会直接获得 Pro 权限。没有进行真实付款、真实账号试用或生产授权签发。
- 后台任务只包含等待步骤，接受后可以停止；未调用应用启动、锁屏、关机、音量、剪贴板等 OS 控制。正常源助手可编译，不代表其全部实际控制权限已经验收。
- 终止并重新启动临时 Mac 进程后，电脑编号、公钥、配对访问和已停止的任务保留；原配置进入私有检查点，没有重建身份。
- Windows x64 的实际 NSIS 安装程序构建成功，检查其未安装资源目录中的 ASAR、服务模块和共享界面；没有将“在 Mac 上交叉构建成功”当成 Windows 运行或覆盖升级成功。
- 仅本机监听时不再发送局域网发现广播，避免广播不可达的回环服务。实际默认 LAN 监听保持原发现流程；组合测试不打开 LAN 端口、不发送多播。

## 运行

需要 Mac、完整 Xcode / Command Line Tools、Node 24、测试界面依赖与版本锁匹配的桌面构建依赖。明确传入已经核验来源的官方校验清单和保留缓存，不重建用户签名身份：

```sh
LAUNCHPAD_ELECTRON_CHECKSUMS=/path/to/SHASUMS256.txt \
LAUNCHPAD_ELECTRON_MAC_ARCHIVE=/path/to/electron-v45.5.0-darwin-arm64.zip \
LAUNCHPAD_ELECTRON_WINDOWS_ARCHIVE=/path/to/electron-v45.5.0-win32-x64.zip \
node tests/integration/desktop-packaged.mjs
```

默认使用 `desktop` 中的构建依赖；也可额外指定 `LAUNCHPAD_BUILDER_PACKAGE=/private/build-check/package.json`，使用隔离安装且版本一致的构建工具。脚本不会发布构建物或启用真实支付。

本轮控制端全量 355 项中 354 通过、1 项 Windows 原生专项跳过。打包测试及回环发现专项通过，源码版本、应用标识和原签名钩子保持；临时进程与目录已清理。

## 仍需完成

Mac 正式签名 / 公证、Windows 签名和实机安装运行、原有应用覆盖升级与系统权限保留、多机与长期使用、历史兼容成套回退包、生产授权 / 发布根和支付部署仍未完成。这些是实际上线门槛，不能用本轮测试代替。
