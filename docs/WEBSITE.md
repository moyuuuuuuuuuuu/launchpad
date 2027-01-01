# 展示与下载网站

网站位于 `site/`，采用原生 HTML / CSS / JavaScript，无需安装依赖或执行构建。图标、截图、脚本均本地提供，不依赖外部 CDN。正式域名为 https://launcher.moyuu.ink/。

## 本地预览

在仓库根目录运行：

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

访问 `http://127.0.0.1:4173`。页面默认深色，支持浅色主题、四张真实截图轮播、键盘与触屏切换、截图放大，以及系统的减少动态效果偏好。手动切换或键盘操作会停止轮播；可按播放按钮恢复。悬停、切换后台、截图离开可视区域时暂停计时，避免后台持续运行。

## 发布到 NAS

推送到 main 的 site/ 改动触发 Component CI and release。检查下载链接、资源和交互后，构建只含官网静态文件的镜像，按摘要经 Cloudflare Worker 和 NAS 发布网关更新官网。仅修改客户端不会上线官网。纯工作流变更只做预检。

发布后检查首页、canonical、社交卡片、站点地图、截图和现有下载链接。保留上一版镜像和旧静态目录用于恢复。安装包流程见 [平台发布](PLATFORM-RELEASE.md)。

## 更新下载与截图

- 发布新版应用后，修改 `site/index.html` 中的版本标签、更新说明链接与三平台下载地址；使用对应 Release 的真实附件 URL，预发布版本不要使用 `/releases/latest`。
- 系统要求、签名说明、Beta 边界与该版本保持一致。
- 当前四张预览图于 2026-12-11 从开发版客户端（源码 `5ad0b47`）的隔离演示模式截取：首页深浅主题与外观为 1440 × 800，快捷流程编辑为 1440 × 857。图片使用日期文件名，更新时同时替换页面、预加载、Open Graph 与 README 引用，避免旧缓存；下载仍指向已发布的 Beta 3。
- 如需更新截图，将 `docs/images/` 的截图同步到 `site/assets/`；如图片尺寸或名称变化，一并更新 HTML 的 `width` / `height` 与 `site/app.js` 的说明。
- 图标来自项目已使用的 Lucide，许可证位于 `site/assets/LUCIDE-LICENSE.txt`。
- 如更换仓库、账号或域名，同时修改 canonical、Open Graph、`robots.txt` 与 `sitemap.xml`。

版本更新说明统一在标签对应的 GitHub Release 维护。README、官网和使用指南链接到 Release；不再新增仓库根目录的 `RELEASE-*.md`、`UPDATE-*.md` 或独立更新日志。历史标签保持不动，每个新平台版本在发布说明中记录安装包 SHA-256 与提交号。

## 功能介绍核对（2026-12-11）

官网功能说明以实际下载的 `v0.4.6-beta.3` 标签与 Release 为基准，并对照当前客户端实现。补齐运行中应用、网络开机与确认关机、媒体控制、个性化与屏保，以及电脑直传和前台平板中转的区别；说明场景切换与快捷流程执行、手动剪贴板、正常退出应用、Windows 登录前服务和硬件支持边界。开发版截图继续单独标注日期，平台下载范围保持 Android / macOS Apple 芯片 / Windows x64；公开页面继续隐藏商业方案。
