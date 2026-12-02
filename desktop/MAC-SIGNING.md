# Mac 固定签名与覆盖升级

后续 Mac 版本使用固定的本地代码签名证书、应用标识和控制组件标识。`mac-signing-baseline.json` 仅记录公开证书指纹，`sign-mac.cjs` 在打包时检查固定身份，并给主程序和 `mac-control` 分别指定稳定的 designated requirement。

本机私有签名配置位于 `~/.config/launchpad-build/signing/mac/identity.json`，也可由 `LAUNCHPAD_MAC_SIGNING_PROFILE` 指定。原证书、私钥和专用钥匙串必须持续保留并安全备份，不放入源码或安装包。配置缺失或证书改变时停止打包，不会退回临时签名。

electron-builder 的 `identity: "-"` 只用于进入自定义签名函数；实际发布内容由 `sign-mac.cjs` 使用固定证书签名，最终会验证主程序、原生组件和完整应用，不交付临时签名包。无需把此本地证书添加到系统信任设置，现有隐私授权也不由构建脚本修改。

旧版本只有随内容变化的 cdhash 身份，首次迁移至固定证书后，需要为当前安装的启动台重新授权一次。后续保持相同证书、标识、requirement 并覆盖 `/Applications/启动台控制端.app`，可以延续同一代码身份。构建会验证更新身份兼容性，但没有替代用户在实机完成隐私授权测试。

此证书是本地自签证书，不是 Apple Developer ID；安装包没有 Apple 公证。Apple 对身份稳定性和隐私权限的说明见 [Code Signing Requirements](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/) 与 [TN2206](https://developer.apple.com/library/archive/technotes/tn2206/)。
