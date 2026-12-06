# 启动台复用现有 Mail Worker

更新：2026-12-06。目标 Worker 为用户已有的 `moyuu-project-mail`，公开入口 `https://mail.moyuu.ink/v1/send`。它通过 Resend 发送邮件，不另建邮件服务。

## 本次改动和状态

- 从活动版本 `592c203f` 的实际编辑器读取原代码，仅在原项目匹配之后增加一个可选分支；旧的主项目表、追加项目表、提供方选择与请求／响应协议保留。
- 新分支读取独立的 `LAUNCHPAD_TOKEN_SHA256`。匹配后使用固定发件地址 `启动台 <launchpad@mail.moyuu.ink>` 和现有 `RESEND_MAIL_API_KEY`，客户不能通过正文改变发件地址。
- 兼容分支已通过 Cloudflare 页面部署，活动版本为 `ff851572`。原四项加密机密仍在，未读取或替换它们；日志开关、兼容日期和现有域名保留。原版本可用于回退。
- 用户已添加并部署加密 `LAUNCHPAD_TOKEN_SHA256`；无效收件地址探测返回 `400 invalid_message`，确认同一项目凭据匹配且未调用提供方。NAS 邮件已接通，一次真实注册验证码请求返回 200，确认邮件服务接受发送，收件箱到达仍待用户确认。
- 本机已生成独立随机项目 token，并以 600 权限保存在仓库外私有目录；原 token 不写入 Worker 代码、Wrangler 配置、文档或日志。Cloudflare 仅保存其 SHA-256，NAS 后续使用原 token。任务私有路径标记位于 `/tmp/launchpad-current-mail-project-path`；不要重新生成来覆盖待接通的凭据。

Cloudflare 凭据创建／部署已由用户完成。后续按用户授权把同一项目凭据保存到 NAS：经 NAS 临时公钥加密传输，只在私有配置卷内解密，临时私钥删除，原签发身份与其他业务保留；收款保持关闭。

## 本地验证

```sh
node --test licensing-service/test/mail-worker.test.mjs licensing-service/test/mail-delivery.test.mjs
wrangler deploy --dry-run --config deploy/mail-worker/wrangler.toml --outdir /absolute/new/review-directory
```

使用官方 Wrangler 4.171.0 的 dry-run 已通过；它没有部署任何机密、修改路由或恢复过期的 CLI 登录。实际代码更新使用用户当前已登录的 Cloudflare 管理页，并在部署前按编辑器屏幕行序核对完整 40 行内容与计划修改一致。

邮件 Worker 和适配器专项共 13 项通过，包含原主／追加项目的发件地址与提供方保持、新项目固定发件人、未知凭据拒绝、未配置摘要不启用、错误输入及提供方失败不重试。完整服务／账户／Pro／部署包与新增 Worker 检查合计 123 项通过，全部使用隔离替身，不代表真实收件箱投递成功。

`wrangler.toml` 是可审阅的部署配置，声明保留变量、原兼容日期、Workers 域／自定义域与原日志状态。已有机密必须保留；禁止用新项目覆盖 `PROJECTS_JSON`、`PROJECTS_JSON_ADDITIONAL` 或现有 Resend 密钥。NAS Post Deploy 已保存邮件启用预期且实际检查通过，付款和正式版本目录继续关闭。更新后的部署／邮件专项 20 项通过。
