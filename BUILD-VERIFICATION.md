# 构建与验证

版本更新记录统一保存在 [GitHub Releases](https://github.com/moyuuuuuuuuuuu/launchpad/releases) 的对应标签页面。安装包的 SHA256 校验和、构建结果与尚待真机验证的边界随各版本附件提供；仓库不维护逐版本更新日志。

## 回归检查

```sh
npm ci --prefix agent
npm ci --prefix tests/ui
npm test --prefix agent
npm test --prefix tests/ui
node --test tests/integration/pro-entitlements.mjs
node --test tests/ui/site-commercial.cjs
```

涉及配置、配对、授权或后台任务时，使用隔离临时目录和平台替身验证旧数据兼容、身份与权限边界；不要用真实用户资料构造测试。接口／桥接替身通过不能替代 Android、Windows、Mac 真机验证。

## 覆盖升级与安装资源

- Android 使用原包名和签名，在 `android/` 运行 `./gradlew assembleRelease`。缺少原密钥或不满足 `android/upgrade-baseline.json` 时停止构建，不生成新身份。使用 SDK 的 `apksigner verify --print-certs` 和 `aapt dump badging` 核对实际 APK，并逐文件比对 Web 资源。
- 桌面打包入口见 [电脑端说明](DESKTOP-START.md)。Mac 应用和控制组件遵循 `desktop/mac-signing-baseline.json`；Windows 的签名状态按实际构建说明，不把 Mac 上交叉构建当成 Windows 安装运行。
- 使用 `node tests/native/desktop-resources.mjs` 验证实际 electron-builder 资源规则；需要与 `desktop/package.json` 一致的构建依赖，可通过 `LAUNCHPAD_BUILDER_PACKAGE` 指定其入口。服务脚本与共享界面必须入包，运行配置、配对、私钥和临时文件不得入包。
- 最终安装包应再核对实际解包内容、标识、版本、签名、SHA256 与隔离启动结果。保留原安装包和用户数据，不以卸载清空方式解决升级问题。

## 发布约定

先完成源码与安装包检查，再在 GitHub 标签对应的 Release 维护更新说明、安装步骤、兼容边界和核验附件。README 与官网链接到已存在的真实附件；修复包独立追加时保留原附件、说明对应源码提交，不移动既有版本标签。发布后核对远端源码、标签、附件哈希和 Pages 部署。

详细流程见 [可信版本交付](docs/RELEASE-DELIVERY.md)、[官网维护](docs/WEBSITE.md) 和 [原生客户端说明](android/README.md)。
