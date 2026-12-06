# 账户验证码邮件接入

更新：2026-12-06。NAS 预发布已接通现有 Cloudflare Mail Worker，真实注册验证码测试返回 HTTP 200，邮件服务确认接受发送；用户已确认 Outlook 收件箱实际收到。付款和正式版本目录保持关闭。

用户已在 Cloudflare 添加并部署独立 `LAUNCHPAD_TOKEN_SHA256`。已核对加密机密存在，并用无效收件地址进行不发信的鉴权探测，返回 `400 invalid_message`。随后仅在 NAS 原配置增加 `mail`，以私有文件保存同一项目 token，原签发密钥、认证 pepper、正式版本目录和数据卷保留。发件人为 `启动台 <launchpad@mail.moyuu.ink>`，未读取或替换其他项目的邮件机密。

真实测试经公开 `/v1/auth/code` → NAS → Worker → Resend，只请求了一次注册验证码；返回有效挑战及 10 分钟截止时间，没有创建账户、激活试用或发起付款。NAS 内部探测通过，`emailConfigured: true`、`paymentsEnabled: false`，账户鉴权、Origin 拒绝、关闭正式目录和不存在的购买路径继续通过。Komodo Post Deploy 已保存对应预期，不因邮件按计划启用而误报。

## 复用现有服务

最初在用户登录的 Cloudflare 管理界面只读核查 `moyuu-project-mail` 的活动版本 `592c203f`。它通过 `https://mail.moyuu.ink/v1/send` 接收邮件，将项目 token 的 SHA-256 映射到项目发件地址与提供方，并转交 Resend。后续新增可选启动台分支，代码部署版本为 `ff851572`，用户再提交独立摘要；原项目映射继续保留。

原启动台协议发送 `{messageId,email,purpose,code,expiresAt}`，成功响应为 `{"accepted":true}`。现有 Worker 则接收 `{to,subject,text}`，接受发送后返回 HTTP 202 与非空 `id`。新增 `project-mail` 协议转换，避免把旧请求直接发给现有服务，或把错误响应当作成功。

NAS 现已在包外的服务配置中增加：

```json
{
  "mail": {
    "protocol": "project-mail",
    "endpoint": "https://mail.moyuu.ink/v1/send",
    "tokenFile": "./mail-token"
  }
}
```

这只是配置片段，不能覆盖整个 `service.json`。`mail-token` 必须是仅此项目使用的随机 base64url token，32–128 字符，以私有文件权限保存，不能复用授权签发密钥、认证 pepper、Cloudflare 管理 token 或其他应用的邮件 token。现有 Worker 需要为其 SHA-256 单独配置已核验的发件地址和提供方。不能通过覆盖整份 `PROJECTS_JSON` 或 `PROJECTS_JSON_ADDITIONAL` 丢失其他项目。

项目 token 在仓库外生成并私有保存。接入 NAS 时使用 NAS 临时公钥加密传输，在配置卷内解密校验摘要；token 不进入终端命令、Stack 脚本、源码或日志。配置文件和 token 权限为 400，原配置另存私有备份，传输私钥完成后删除。省略 `mail` 时，注册与邮箱找回返回通道未就绪，不显示代用验证码；省略 `protocol` 保持原启动台协议。

2026-12-06 用户进一步指定邮件复用现有 Cloudflare Mail Worker，收款继续暂缓。接入前从管理界面核对活动版本为 `592c203f`，域名为 `mail.moyuu.ink`；`PROJECTS_JSON`、`PROJECTS_JSON_ADDITIONAL`、`RESEND_API_KEY` 和 `RESEND_MAIL_API_KEY` 均以加密机密存在。当前活动代码通过项目 token 摘要读取发件配置，再调用 Resend `/emails`；邮件适配器与该协议匹配，无需另建独立邮件服务。

未展开／导出既有加密项目表或 Resend 密钥。Worker 的调用日志与仪表板保留当前均开启；代码没有记录请求正文、验证码或 token，提供方日志的保存与退信策略仍需核实，不能声称第三方完全无日志。

## 发送与失败处理

- 注册、找回使用固定中文主题与纯文本正文，只发送收件邮箱、验证码及明确的 UTC 截止时间；不发送密码、恢复密钥、会话或设备证明。发件地址由邮件服务端项目配置决定，客户端不能指定。
- `Idempotency-Key` 使用原挑战编号；现有 Worker 再按项目摘要隔离后交给提供方。单次调用不自动重试，10 秒超时覆盖响应头和正文，不跟随跳转。超时不等于确认未投递，不能直接重发同一流程来规避限流。
- HTTPS 地址禁止内嵌凭据、查询参数与片段；正文响应必须为 JSON，最多 1 KB。原协议要求 `accepted: true`；`project-mail` 要求 HTTP 202 与有效提供方编号。其他响应均按发送未确认处理，不向接口或日志暴露提供方响应、验证码或 token。
- 未确认发送时，服务将该挑战标记不可用并返回 503；即使邮件实际上到达，这个挑战也不能注册或重置账户。用户稍后重新请求新验证码，原邮箱限流继续有效。
- 提供方“接受发送”与收件箱实际收到是两项验收。当前真实链路已确认接受一次测试发送，用户随后确认 Outlook 收到。

## 启用前验收

1. 确认项目独立 token、已验证发件域名、发件地址、可用额度与提供方账号；新增访问权限时走实际确认流程，不显示或导出已有项目机密。
2. 当前预发布已沿用原配置／数据卷启用邮件；NAS 内部探测与公网元数据均确认 `emailConfigured: true`，付款关闭。重新生成 NAS 交接包时显式使用 `--email-configured true`；默认关闭预期用于新环境。
3. 用户明确指定测试收件邮箱并授权发送后，验证注册与找回真实投递、邮件内容、过期和重复请求；使用隔离测试账户，不动真实配对和授权数据。
4. 验证服务端及邮件提供方日志不含正文或验证码，并检查退信、额度及失败提示。失败时移除本项目 `mail` 配置恢复关闭状态，不更改其他应用邮件配置。

`licensing-service/test/mail-delivery.test.mjs` 覆盖两种协议的真实本机 HTTP 请求、输入拒绝、成功响应约束、限长取消、失败脱敏、不重试、正文停滞超时、私有配置兼容与发送未确认后的挑战拒绝。测试只连接 loopback 或替身，不连接真实邮件服务。
