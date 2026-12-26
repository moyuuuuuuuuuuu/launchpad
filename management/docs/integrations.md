# 百度 BOS、邮件网关与前台接入

## 配置

“第三方配置”含对象存储和邮件网关两个页签。首版固定支持百度 BOS 与 `https://mail.moyuu.ink/v1/send`，不包含 S3、阿里云 OSS、SMTP 或其他邮件通道。

访问凭据使用服务端 `CONFIG_ENCRYPTION_KEY` 加密后存入 `admin_integrations`。GET接口只返回“是否已配置”，不返回明文、掩码字符串或密文。保存时空值保留已有密钥；明确勾选清空时移除旧凭据，启用状态下须同时补齐新凭据。密钥与数据库一起备份，更换密钥不会自动转换已有密文。

权限分为 `integrations.read`、`integrations.write`、`integrations.test`，另有 `assets.upload`。普通管理员通过角色单独授权；新增能力不会自动授予已经运行实例中的旧角色。

## 对象存储

- 新建项目独立的私有存储桶或受限路径，设置与其匹配的受限 AK/SK，不能复用其他项目凭据。
- Endpoint 使用区域HTTPS入口，例如 `https://bj.bcebos.com`。只接受百度 BOS 的区域域名，不允许任意内网地址或HTTP入口。
- 默认单文件10MB，最多20MB；只接受文件头匹配的PNG、JPEG、WebP、PDF。此校验不等于完整格式解码、恶意文件扫描或业务图片内容审核，项目有需求时应在业务入口增加对应校验。
- 对象键由服务端生成，包含项目路径前缀、身份类型、用户ID、场景、月份和随机文件ID。客户端不能指定任意对象键或覆盖已有文件。
- 上传请求设置私有对象ACL。底座不创建存储桶，也不修改桶级公共权限；启用前仍需确认存储桶的访问策略符合项目要求。
- `admin_assets` 保存文件元数据及归属。读取按文件ID查归属后由服务端代理BOS内容，不把长期凭据或原始对象键发给浏览器。PDF按附件下载。
- 切换到不同Bucket/Endpoint后，旧文件不会自动搬迁；恢复原配置或增加明确的迁移方案后才能读取。不能通过切换配置隐式覆盖旧文件。

签名调用官方 `@baiducloud/sdk` 的 Auth 实现，HTTP传输使用Node原生fetch，保留TLS证书校验、20秒超时和重定向拒绝。读取有响应大小上限；不使用SDK中关闭证书校验的传输实现。

“检查连接”只读访问存储桶，不证明已拥有完整上传/下载权限。“上传测试文件”会实际写入文件并登记当前管理员归属，作为独立操作提供。

## 用户端上传

底座 `/api/uploads` 面向管理员，不能直接供业务用户借用管理员会话。新项目先接入自己的身份认证、场景白名单和资源权限，再复用服务：

```ts
const owner = { type: 'user', id: String(verifiedProjectUser.id) };
const result = await assetStorage.upload(owner, 'avatar', originalName, validatedBytes);
// 项目接口返回result及属于该身份的读取入口，不返回原始对象键。
```

从 `packages/client/index.ts` 导入客户端，指定项目自己的上传接口即可使用 `upload(file,signal)`。`headers` 和 `fetcher` 可适配项目的Bearer或已有请求器；密钥始终留在服务端。头像、投稿、团队共享等场景必须额外执行各自业务授权，底座不自动把所有文件公开。

## 邮件网关

使用项目独立令牌调用现有网关：

- `Authorization: Bearer <项目令牌>`。
- `Idempotency-Key: <业务事件稳定标识>`。
- 请求体仅 `{to,subject,text}`，发件身份由网关按项目令牌控制。
- 只有HTTP 202及有效消息ID才记录为 `accepted`（网关已受理），不等于已确认送达或进入收件箱。

`MailGateway.sendMessage({to,subject,text,idempotency_key})` 保存请求摘要和网关回执到 `admin_mail_deliveries`，不保存正文。重复已受理请求直接返回原记录；同一标识换收件人或内容会被拒绝；并发处理中的请求不会另发。超时或未知回执记为 `uncertain`，明确的参数或鉴权拒绝记为 `failed`，须核对配置后重试。重试不自动新建请求，须沿用原标识，并依赖网关自身幂等合同。结果不确定时不要更换项目令牌或生成新标识来绕过原记录。

服务调用示例：

```ts
await mailGateway.sendMessage({
  to: user.email,
  subject: '验证邮箱',
  text: renderedVerificationMessage,
  idempotency_key: `email-verification-${verificationAttempt.id}`,
});
```

后台“测试邮件”只接受收件邮箱，主题和正文由服务端确定，默认每IP每小时最多3次。它会实际发送邮件，不能用作前台的自由发信入口。

## 前台验证码与通知

`createFoundationClient({emailCodeUrl})` 提供 `requestEmailCode(email,purpose)` 请求适配。此版本没有默认开放验证码/注册/登录接口；具体项目确定需求后，由复用Skill生成符合其身份体系和业务规则的接口、验证码表和消费流程。

验证码至少应有用途白名单、用户/邮箱绑定、短期有效、单次消费、发送间隔、错误次数和频率限制；只保存摘要。通知邮件的收件人和模板由服务端业务事件确定。不得把网关令牌放进前端，或开放匿名的任意收件人、主题与正文发送接口。

网关项目登记、发件人设置、真实云凭据和真实联调需按项目配置。本次验证使用受控提供方，没有创建云资源、上传真实云文件或向外部邮箱发信。

## 异常收集与邮件告警插槽

每个项目复制自己的后台，本项目业务服务端按[异常收集与邮件告警规范 v1](exception-reporting.md)通过HTTPS/JSON上报，不限定PHP、Go、Python、Rust等语言。项目、环境、上报地址 `EXCEPTION_REPORT_URL` 与鉴权凭据 `EXCEPTION_INGEST_TOKEN` 都由部署配置提供；后台仅有异常记录、通知记录和告警设置，不登记应用或管理凭据。浏览器先交给本项目服务端转发，不持有上报或邮件网关凭据。

基座已实现规范中的接收、归组、存储、后台配置、持久化通知任务和重试；业务应用只需遵循规范与 Schema，不提供各语言客户端。不要借用测试邮件接口实现异常发信。默认关闭邮件告警，配置固定收件人及 HTTPS 后台地址后单独启用，仅生产环境发送。

异常通知另外保存冻结的脱敏邮件正文和网关令牌密文，以支持同消息同键重试；当前网关配置变更不改写已经封存的通知。该冻结正文是接收端生成的安全摘要，不是应用上报的原始异常或请求正文。
