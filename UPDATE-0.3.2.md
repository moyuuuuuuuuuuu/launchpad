# 0.3.2 · 应用管理、Windows 兼容与锁屏连接

三端同步升级：Android 安装 `launchpad-0.3.2-android.apk`；Mac Apple 芯片版安装 DMG；Windows x64 安装 EXE。更新电脑端前从托盘彻底退出旧版。保留原配对与应用配置，APK 沿用原测试签名，不需卸载旧版。

- 修复 Windows PowerShell 输出编码：统一 UTF-8，窗口未置前时的中文提示由 JavaScript 生成，Steam、永劫无间启动成功时不再显示乱码。
- 应用详情新增「从启动台移除」。管理应用中有明确的移除按钮，只删除快捷入口，不卸载电脑上的应用。
- 设备中心的管理窗口新增「新增应用」，添加后返回管理列表；空列表也有新增提示。
- 添加应用窗口打开后聚焦标题，不自动聚焦输入框或弹出键盘。
- 新增主机显示名称：可从平板管理窗口或电脑控制端修改，保存在电脑端并同步服务发现；不修改系统主机名。
- 紧凑模式缩小卡片与间距，宽屏由 4 列变为 6 列，窄屏保留适合触控的布局。
- Windows 发现改为按局域网 IPv4 网卡分别公告，使用唯一 `.local` 主机名；Android 搜索时获取组播锁。Wi-Fi / 虚拟网卡并存时不再只依赖默认组播路由。
- 附近电脑显示「已连接」「已配对 · 未连接」「未配对」。已配对电脑点击直接连接或切换，地址变化仍先校验电脑身份。
- 屏保锁住整个页面滚动，阻止滚轮、触摸与键盘翻页，唤醒后恢复位置。
- Mac 控制端默认开启「锁屏后保持连接」，阻止控制服务运行期间的自动空闲休眠，允许显示器熄灭；退出服务释放保活。唤醒和解锁后重新公告服务。手动睡眠、合盖和断网不在保活范围内。
- Windows EXE 写入启动台图标和版本资源，保留未签名状态；修复 Electron 默认图标。顶部圆形图标按钮统一居中，避免横屏图标偏移。

## 验证范围

22 项自动化检查通过，包括中文路径 / 输出编码、双网卡公告、服务保活生命周期、主机改名的鉴权、输入验证与重启持久化。

独立浏览器测试服务验证了新增与移除应用、改名、无输入框自动聚焦、已连接标识和直接切换、屏保滚动锁及恢复。1280px 宽屏紧凑布局为 6 列，393px 窄屏没有横向溢出，顶部图标与按钮中心重合。

Android 构建与签名校验通过，13 个内置界面文件与源码一致，签名证书与旧版相同。Mac / Windows 各 29 个打包资源与源码一致；Mac 深度签名、DMG 完整性检查通过。Windows EXE 的版本资源为 0.3.2，7 组图标逐项匹配启动台 ICO。

实际运行新版 Mac 控制端，系统显示该进程持有 `NoIdleSleepAssertion`，独立 Bonjour 浏览器可收到新版 `.local` 公告。没有主动锁定用户正在使用的 Mac，锁屏后的完整连接仍需现场复测。

Windows 的真实 Steam / 游戏窗口与跨设备 mDNS、Android 组播锁仍需在 Windows / 平板实机复测。可手动连接而搜不到时，还应检查可信家庭网络中本程序的 UDP 5353 入站规则，无需关闭整个防火墙。当前版本仍使用可信局域网 HTTP。

Mac 为 ad hoc 签名且未 Apple 公证，Windows 安装包未签名；iOS 仍只提供源码，没有可安装 IPA。

技术依据：[PowerShell 编码](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_character_encoding)、[Android NSD](https://developer.android.com/reference/android/net/nsd/NsdManager)、[Electron powerSaveBlocker](https://www.electronjs.org/docs/latest/api/power-save-blocker)。
