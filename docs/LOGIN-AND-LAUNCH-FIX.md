# Android 登录与桌面应用启动修复

2026-12-06，针对 Android 连接 Mac 时“登录按钮恢复后仍未登录”和“已添加应用无法打开”的实际反馈。

## 登录后回到未登录

NAS 只读核查确认：真实账户存在多次成功登录记录，但激活挑战均尝试一次且未通过签名验证，设备席位仍为 0。没有修改账户密码、重建账户或重复发放订阅。

Android `LicenseIdentity` 原来用 `JSONObject.quote` 生成签名规范字符串。[Android JSONStringer 源码](https://android.googlesource.com/platform/libcore/+/refs/heads/main/json/src/main/java/org/json/JSONStringer.java) 会转义 `/`，导致 HTTPS issuer 和 Pro 请求路径的签名字节与服务端不同。此前 Java 签名测试手工构造 JSON，漏掉了真实调用中的转义问题。

现在使用独立的 `LicenseCanonical`，按服务端同样的键排序和字符串编码生成字节，不转义 `/`。Java 测试使用同一个实现生成签名，同时验证旧的斜杠转义字节会失败。

客户端原来把任意已登录请求的 HTTP 403 当作登录过期，会在自动激活验签失败后清除刚登录的会话。现在设备证明、席位等操作的 403 保留会话；401 以及账户查询明确拒绝的 403 仍使会话失效。激活失败不冒充激活成功，错误显示在账户卡片顶部并弹出提示。

## 打开应用失败，切换仍可用

打开应用属于免费功能，不要求账户登录或 Pro。已安装旧 Mac 包中 `agent/focus-mac.js` 缺失，直接复现 `osascript: ... No such file or directory`；应用路径有效也会失败。切换应用使用另一组件，因此可用。

桌面资源白名单已补全 `focus-mac.js`、`focus-windows.ps1`、`audio-windows.ps1`、`switcher-windows.ps1` 和 `tasks-windows.ps1`。构建集成检查同时覆盖这些脚本的实际打包字节，保留私有配置排除规则。

## 交付与验证

- 修复安装包：`work/login-launch-fix-20261206/`，包含 APK、Mac arm64 DMG、Windows x64 NSIS、SHA256SUMS 与 verification.json。保留现有包名、版本标识及 Android／Mac 原签名，不要求卸载。
- 本机 `/Applications/启动台控制端.app` 已使用原签名修复包覆盖更新并重新启动，原 3 台配对保留；升级前后电脑身份、配对及应用配置指纹相同。原程序备份位于同目录的 `previous-mac-app/`，未复制私有数据到安装包。
- 真实 Mac 打包资源执行应用启动路径并激活访达成功；旧包缺失脚本的失败也已复现。
- 账户／界面／打包规则专项 41 项通过，完整 UI 回归通过；真实隔离 HTTP 账户集成 9 项通过，包括旧 Android 字节返回 403、保留登录、修正后同一订阅激活成功；Java 12 组与 Swift 4 组签名互通通过。
- Android 原签名 Release、Mac 原签名 DMG、Windows NSIS 构建通过。核对两种桌面输出的全部根级服务模块、5 个系统脚本、授权公钥及关键共享界面与当前源文件一致，APK 内包含新的规范编码类及当前账户界面。
- Android 未连接调试设备，仍需用户覆盖更新后的真机登录／Pro 同步复测；Windows 未进行目标机执行验收。Mac 仍未公证，Windows 仍未签名。

本次没有重新部署 NAS、发送测试邮件、修改订阅期限或开启收款。Beta 永久回退限制和原有权益判定保持。

## 用户复测确认

用户在收到修复包后确认“没问题了”，并要求继续其余工作。该反馈覆盖本次报告的登录／Pro 和 Mac 应用启动问题，不替代 Windows、iOS、系统保存对话框或长期运行验收。
