# 启动台平台发布

每个标签只发布一个平台。版本必须与标签对应提交中的版本一致。只允许 main 历史中的提交，不能移动或覆盖已发布标签。普通 main 推送不创建软件 Release，官网单独发布。平台包不自动替换现有下载链接、更新目录或授权签名。

| 标签格式 | 版本源 | 发布对象 |
| --- | --- | --- |
| windows-vX.Y.Z | desktop/package.json | Windows x64 NSIS 安装包，当前无 Authenticode 签名 |
| macos-vX.Y.Z | desktop/package.json | Apple Silicon DMG，沿用本机固定证书 |
| android-vX.Y.Z | android/app/build.gradle | 原包名和原签名 APK，升级版须递增 versionCode |
| ios-vX.Y.Z | Xcode MARKETING_VERSION | iPhone 和 iPad 未签名设备 ZIP，不能直接安装 |

允许版本源已有的 -alpha.N、-beta.N 和 -rc.N 后缀，自动标记预发布。桌面端包含 agent 与共享界面。改动共享界面后按受影响的软件分别发标签。保留历史 v 开头的合并版本和已发布安装包。

## Android 和 macOS

在原签名机器上使用全新、干净的 main 检出和 Node 24。预先用已登录的 GitHub CLI 和 Git SSH 确认有该仓发布权限。只从可信 main 构建，旧安装包单独留存。以下命令在仓库根目录执行，每次仅运行所选平台。将 X.Y.Z 换为真实新版本。

```sh
(cd android && ./gradlew :app:assembleRelease)
node tools/client-release.mjs stage android-vX.Y.Z
```

```sh
npm ci --prefix agent --ignore-scripts
npm ci --prefix desktop
npm run dist:mac --prefix desktop
node tools/client-release.mjs stage macos-vX.Y.Z
```

stage 核验本机产物、远端 main、签名和版本，上传单一安装包至草稿并在本地创建含 SHA-256 的附注标签。核对草稿、提交和摘要后，只推送该标签，例如 `git push origin refs/tags/android-vX.Y.Z`。Actions 下载匹配草稿，校验摘要和签名，通过后发布并回读。密钥、签名配置、配对数据均留在原机器。找不到原签名时停止，不生成替代身份。

## Windows 和 iOS

先更新版本并验证 main，创建并推送对应标签，例如 `git tag -a windows-vX.Y.Z -m windows-vX.Y.Z`，再执行 `git push origin refs/tags/windows-vX.Y.Z`。iOS 使用 ios-v 前缀。Actions 只构建、验收并发布指定平台。iOS 仍需使用 Xcode 签名。分支手动运行 Platform packages 只做包验证。

检查 GitHub Release 的提交号、资产名和摘要。若中断，先检查已有标签和草稿，避免重复推送。未通过验收前不要更新官网推荐版本。Android 要在原设备实测覆盖安装，macOS 要检查辅助功能授权和配对，Windows 要检查服务安装与卸载。
