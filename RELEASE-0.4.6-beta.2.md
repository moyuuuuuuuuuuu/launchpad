# 启动台 0.4.6 Beta 2

Android 客户端、macOS Apple 芯片控制端、Windows x64 控制端统一为 `0.4.6-beta.2`。本次是 Beta 预发布，**收款继续关闭**。

## 安卓场景管理修复（含模板修复，2026-12-06）

安卓用户现在请下载 `launchpad-0.4.6-beta.2-scenes-fix-android.apk`，已包含此前模板列表修复。场景管理直接显示各场景中保存的快捷流程，当前场景提供“运行／编辑”，另并列提供“新建快捷流程”和“从模板创建”；模板页固定提供“查看已保存快捷流程”。以前手动创建的场景作为快捷流程保留在原配置中；切换整套场景配置不会执行动作。

沿用原视觉样式、原包名、原签名和 Beta 2 / versionCode 14，直接覆盖安装；未改动原生代码、配置格式、配对及授权逻辑。新包无需再安装早前模板修复包。校验和见 `scenes-fix-SHA256SUMS.txt`，核验报告见 `scenes-fix-build-verification.json`；原附件和 Git 标签均保留。

45 项场景／模板专项与完整 UI 回归通过，涵盖浏览器、Android／iOS 桥接、旧流程可见、编辑与新建入口、模板返回、显式运行、切换不执行，以及繁忙／已失效按钮保护。54 个 APK 界面资源与源码一致，仍需用户在真实安卓设备覆盖安装后复测。

## Windows 启动修复补充（2026-12-06）

Windows 用户请下载 `launchpad-companion-0.4.6-beta.2-windows-x64-startup-fix-setup.exe`。修复旧应用入口使用 `path`／`aumid` 类型时，新配置校验误报“应用入口记录无效”并阻止服务启动的问题。恢复兼容读取，不清空配置、不重建电脑身份或配对；保留原应用标识和启动类型。此包也包含模板列表修复，仍为 Beta 2、原应用编号，Windows 未签名的状态不变。

先从右下角托盘退出旧控制端，再运行修复安装程序覆盖更新。服务启动前面板显示的设备列表是未加载状态，不能据此判断历史配对已丢失。校验和见 `windows-startup-fix-SHA256SUMS.txt`，核验报告见 `windows-startup-fix-build-verification.json`。

已使用旧安装包资源复现同一报错，并核对最终新安装包中的服务可在隔离环境启动、通过 HTTPS 配对鉴权，重启后保留原身份／配对／应用。控制端 359 项中 358 通过，1 项 Windows 原生专项跳过。上述服务测试使用 Mac Node 24 与 Windows 平台替身，实际 Windows 覆盖安装和系统控制仍待用户复测。原始安装包与 Git 标签继续保留。

## 安卓模板修复补充（2026-12-06）

安卓用户请下载 `launchpad-0.4.6-beta.2-template-fix-android.apk`。修复“开始工作”等模板漏掉 Mac `path`／Windows `aumid` 类型应用的问题，并补充文件夹／网站未登记时的提示。电脑端无需为此模板修复更新。原包名、原签名、Beta 2 版本及 versionCode 14 保持，直接覆盖安装，不要卸载。

修复包校验和见 `template-fix-SHA256SUMS.txt`，核验报告见 `template-fix-build-verification.json`。原始三端安装包及原校验附件保留，Git 标签不移动；本补充附件对应后续修复源码提交。收款继续关闭。

## 下载

- [Android 8.0+ APK](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-0.4.6-beta.2-scenes-fix-android.apk)
- [macOS 13+ Apple 芯片 DMG](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-companion-0.4.6-beta.2-mac-arm64.dmg)
- [Windows x64 安装程序](https://github.com/moyuuuuuuuuuuu/launchpad/releases/download/v0.4.6-beta.2/launchpad-companion-0.4.6-beta.2-windows-x64-startup-fix-setup.exe)
- 同页附件提供 `SHA256SUMS.txt` 与 `build-verification.json`。

## 升级

Android 包名保持 `com.moyuu.launchpad`，签名沿用原版，`versionCode` 从 13 升为 **14**。直接打开 APK 选择“更新”，不要先卸载。现有配对、应用入口、场景和设置不主动清除；历史独立 `.test` 应用仍属于另一个包。

电脑端先从菜单栏／托盘退出旧版，再覆盖安装。Mac 保持 `com.moyuu.launchpad.companion` 及原固定本地签名和控制组件身份，未 Apple 公证；Windows 仍未签名。本次不提供 Intel Mac 包或已签名 iOS IPA；iOS 源码继续保留原标识，工程为 0.4.6 / build 14。

客户端与电脑端建议一并更新，旧控制端不包含此次预发布 Pro 信任根。升级不会自动重新配对或购买。

## 本次变化

- **场景与快捷流程**：原工作区统一为使用场景，一个场景内可有多个快捷流程。切换只更换配置，点击运行才执行电脑动作；场景配置管理免费，不自动跨手机／平板同步。
- **布局与排序**：保留原有主题和视觉风格，精简手机首页，整合控制／场景／文件入口。应用可从管理界面移除，系统操作支持手动拖拽排序。
- **账户与 Pro**：接通真实邮箱验证码、注册／登录、恢复密钥与设备席位。作者可通过后台手动授予测试订阅，客户端激活并同步到已配对电脑。模板部署和电脑后台执行使用 Pro；到期保留配置及已有任务的查询、导出和停止能力。
- **登录修复**：修正 Android 设备签名中的斜杠转义兼容问题；设备证明失败不再误清除有效登录，错误提示更易看到。
- **应用启动修复**：补齐桌面安装包漏带的 Mac 启动及 Windows 系统脚本。打开应用属于免费功能，不要求 Pro。
- **账户和任务导出**：免费导出本人的账户、设备和订阅记录；不包含密码、令牌、私钥或内部备注。修复原生任务／委托归档的保存路径，只有系统确认保存才报告成功。
- **配对与连接**：配对码每 10 分钟自动更换，保留手动刷新；已有配对不受换码影响。新增身份绑定 HTTPS 与记住安全连接后防降级、证书续期及配置恢复保护。
- **开机**：按电脑配置局域网唤醒，Android 安装版可直接发送；网页／iOS 使用其他在线已配对电脑代发。需要目标电脑硬件、网卡及系统设置支持，发送唤醒包不代表电脑已开机。

## 当前开放范围

免费日常控制无需注册。账户功能需要联网；注册不会扣费，不自动领取试用或续订。当前仅通过作者手动授予的订阅测试 Pro，没有购买入口；赠送体验不计入永久回退资格。

正式版月付／年付与永久回退方案仍在准备。Beta 不属于永久回退版本，正式历史安装包交付和正式版试用尚未开放，不把本次 Beta 当作正式收费版。

## 验证与 Beta 边界

登录／Pro 与 Mac 应用启动修复已获得用户复测确认；自动化覆盖账户、订阅、TLS、文件与任务权限、配置保护、界面和安装资源。本次三端产物另行核对版本、原签名及实际包内容，详细结果见附件。

Windows 真机控制、新版 Android 系统文件保存／取消、跨设备长期任务／传输、真实关机唤醒和完整兼容回退仍需继续验收；不能把编译或隔离测试当作这些真机结果。Mac 固定本地签名、Windows 未签名的状态没有改变，安装包请从本 Release 获取并核对校验和。

[使用指南](docs/USAGE.md) · [账户与授权](docs/ACCOUNT-AND-LICENSE.md) · [账户资料导出](docs/ACCOUNT-EXPORT.md) · [开机设置](docs/WAKE-ON-LAN.md) · [反馈问题](https://github.com/moyuuuuuuuuuuu/launchpad/issues)
