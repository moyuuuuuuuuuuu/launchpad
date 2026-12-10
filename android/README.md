# Android 覆盖升级构建

直装渠道默认使用 `./gradlew assembleRelease`；商店渠道使用 `./gradlew -PlaunchpadDistribution=store assembleRelease`，移除直接安装权限并关闭应用内 APK 交付。当前源码的正式版本目录与公钥仍未配置，构建通过不代表已有正式更新可下载。渠道和交付边界见 [可信版本交付](../docs/RELEASE-DELIVERY.md)。

Android 应用内交给系统安装前会保存本机加密配置检查点；读取损坏记录或密钥不可用时停止加载与保存，不返回空配置。检查点不是卸载恢复 / 素材备份，真机覆盖升级与恢复仍待验收。详见 [Android 配置恢复](../docs/ANDROID-STATE-RECOVERY.md)。

Android 安装器通过相同包名、兼容签名和版本号判断覆盖升级。启动台固定使用 `com.moyuu.launchpad`，沿用原版 0.4.0 / 0.4.4 的签名。不要卸载旧应用；打开新版 APK 后选择更新，原有配对、应用与设置保留。

构建前安装 JDK 17、Android SDK Platform 35 和 Build Tools 35.0.0。对外发布在本目录运行 `./gradlew assembleRelease`，关闭应用及 WebView 调试；`assembleDebug` 仅供本地调试。两种构建均沿用原签名和包名。`versionCode` 随新版递增，覆盖升级基线记录在 `upgrade-baseline.json`。

签名密钥默认读取 `~/.config/launchpad-build/signing/launchpad.keystore`；也可以通过环境变量 `LAUNCHPAD_ANDROID_KEYSTORE` 指向保留的原版密钥。密钥文件不应提交到仓库或附在安装包中。存储密码与密钥密码可分别由 `LAUNCHPAD_ANDROID_STORE_PASSWORD`、`LAUNCHPAD_ANDROID_KEY_PASSWORD` 设置。

构建会检查证书 SHA-256 与基线是否一致，并检查包名和版本号。缺少密钥时停止构建，不再自动生成当前电脑自己的 debug 密钥。`-PlaunchpadTestPackage` 已停用，避免再次产生独立测试应用。debug / release 均使用同一升级签名配置。

历史 0.4.3“启动台测试版”是另一个包名和签名，不能直接当作原版覆盖。已使用本仓库 0.4.4 原版的设备，可直接升级至 0.4.5 及后续保持相同身份的版本。

本次 GitHub `0.4.6-beta.3` 使用 `versionCode 15`，高于上一公开 Beta 2 的 14。Beta 不改用 `.test` / `.beta` 包名，不会新增一个平行应用。下载 APK 后打开并选择更新；保留原配对、场景与设置，不要先卸载。
