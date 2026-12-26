# 项目前台与服务端接入

以下是底座的接入位置和容易遗漏的边界。先定位来源仓库并读当前 `docs/integrations.md`，不把示例接口当成目标项目已经存在的实现。

## 基础结构

- `001_foundation.sql`：管理员、角色、权限、菜单、会话、日志、设置与迁移记录。
- `002_integrations.sql`：加密第三方配置、文件归属、邮件幂等受理记录。
- `003_statistics_shell.sql`：统计页面入口与读取权限，不创建业务指标表。
- `004_exception_alerts.sql`：异常事件/归组、独立上报凭据、告警设置、持久化投递和跨实例配额。
- `005_single_project_exception_ingest.sql`：本项目单例上报凭据，停用旧应用登记凭据且保留历史数据。
- `006_exception_ingest_deployment_config.sql`：停用旧数据库凭据，改用部署环境中的上报地址与鉴权凭据，历史表保留。
- `007_exception_settings_permission_description.sql`：将告警设置权限说明同步为收件人、启停和安全摘要维护，不改变授权关系。

新项目默认复制完整迁移链。已有项目只适配需要的结构，检查是否已经有用户、文件、配置或通知表，避免重复建模。业务用户不等于管理员，文件归属中 `owner_type` 和 `owner_id` 必须对应目标身份体系。

## 百度 BOS

服务在 `apps/server/src/integrations/assets.ts` 和 `bos.ts`。前台客户端在 `packages/client/index.ts`。

1. 服务端从当前已验证身份建立 `AssetOwner`，允许的 `scene` 由业务入口确定。
2. 按业务选择允许的文件类型、大小、审核或验证要求。底座默认只接受 PNG、JPEG、WebP、PDF 的文件头，不替代业务图片内容审核或完整文件格式解码。
3. 调用 `AssetStorage.upload(owner,scene,name,bytes)`；返回文件ID和安全展示元数据，再由目标路由返回适合该身份的读取入口。
4. 读取先查项目资源授权，再调用 `read(id,owner)`。涉及团队共享、投稿或公开发布时在项目层明确增加授权，不跳过所属关系校验。
5. 客户端 `createFoundationClient({uploadUrl,headers,fetcher})` 可适配同域 Cookie、Bearer 或项目请求器。原始底座 `/api/uploads` 仅接受管理员会话，不能直接供业务用户借用。

首版仅百度 BOS，不自动切换 S3、OSS、COS 或公共读权限。对象按服务端生成的路径写入，上传时设置私有对象ACL，访问密钥不发送到前台。

## 现有邮件网关

固定入口 `https://mail.moyuu.ink/v1/send`，协议以 `MailGateway` 实现和现有网关为准：Bearer 项目令牌、`Idempotency-Key`、JSON `{to,subject,text}`；只有 HTTP 202 且有效 `id` 才记为网关已受理。受理不等于最终送达。

`MailGateway.sendMessage` 要求调用方提供与业务事件绑定的稳定幂等标识。同一标识不能换内容。超时保留结果不确定状态，重试使用同一标识，不能为重试生成新标识。后台测试邮件入口仅用于管理员验证，不作为前台验证码接口。

若项目需要验证码，生成属于该项目的服务和接口，落实用途白名单、邮箱与用户绑定、有效期、发送间隔、错误次数、一次性消费、并发控制和返回合同。`createFoundationClient({emailCodeUrl})` 的 `requestEmailCode(email,purpose)` 只是请求适配，不能代替这些业务规则。

网关的项目登记、令牌生成和发件人配置属于独立外部操作。没有覆盖该动作的授权时只准备接入配置，并明确剩余步骤。

## 异常收集与邮件告警规范

先读来源仓库 `docs/exception-reporting.md`、`docs/contracts/exception-event-v1.schema.json` 和 JSON 请求示例。它们定义语言无关的 HTTP/JSON 合同，分类固定为业务、逻辑、第三方服务、系统和未知异常，来源和严重等级独立。保留 PHP、Go、Python、Rust 等目标项目的身份体系与错误处理边界，不强制引入 TypeScript 客户端或共享数据库。

每个项目复制自己的后台和独立数据库，只收集本项目当前部署环境异常；不得实现应用登记或跨项目统一异常平台。项目和环境由 `EXCEPTION_APP_ID`、`EXCEPTION_ENVIRONMENT` 决定；业务端无需填写。地址 `EXCEPTION_REPORT_URL` 和鉴权凭据 `EXCEPTION_INGEST_TOKEN` 只放部署配置，初始化自动生成独立凭据，旧环境只补缺失字段。后台仅保留异常记录、通知记录和告警设置，不增加上报配置页面或凭据管理API；更换凭据需更新业务端并重建相关容器，后台自身采集不依赖上报凭据。

基座已实现异常接收、存储、后台与告警调度，本项目不同语言业务端仅定义接入规则，不附带各语言客户端。接入仍需目标任务授权，不自动改造其他项目。遵守固定收件人、双重脱敏、有界异步上报、稳定事件幂等、同类合并、邮件总量上限及网关结果不确定时同键重试的规则；浏览器通过本项目服务端转发，不持有上报或邮件网关凭据。告警默认关闭，真实发信按任务授权。
