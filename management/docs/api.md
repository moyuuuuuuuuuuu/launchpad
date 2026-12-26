# API 合同

接口与前端同域，前缀 `/api`。成功 HTTP 200：

```json
{ "code": "success", "data": {}, "requestId": "req-1" }
```

失败使用对应 HTTP 状态码：400 参数/状态无效、401 未登录或会话失效、403 无权限、404 不存在、409 重复或仍被引用、415 内容类型无效、429 限流、500 内部错误。

```json
{ "code": "auth.forbidden", "message": "没有此操作的权限", "requestId": "req-1" }
```

管理接口使用登录后的 HttpOnly Cookie，写操作必须有 `X-Admin-Request: 1`，JSON接口使用 `Content-Type: application/json`；DELETE/退出登录也发送空对象 `{}`。只有 `/uploads` 使用单文件multipart表单。不启用跨域访问，不向浏览器返回原始会话凭证。例外是下文异常服务上报接口，它有独立 Bearer 服务鉴权及 202 受理回执，不接受浏览器直连或借用管理员 Cookie。

## 接口

| 方法与路径 | 权限 | 请求/说明 |
| --- | --- | --- |
| GET /public/settings | 公开 | 仅返回网站名称、标题和Logo |
| POST /auth/login | 公开 | `username,password`；每IP 15分钟10次，账号失败达到10次暂缓登录 |
| GET /auth/me | 登录 | `id,username,display_name,is_super_admin,session_id,permissions`，超管权限为 `["*"]` |
| POST /auth/logout | 登录 | 撤销当前会话 |
| PUT /auth/profile | 登录 | `display_name` |
| POST /auth/password | 登录 | `current_password,new_password`；新密码12～128位，撤销全部会话 |
| GET /navigation | 登录 | 当前管理员可见的扁平菜单，含 `parent_id` |
| GET /admins | admins.read | 分页管理员列表，含角色ID和名称，不含密码摘要 |
| POST /admins | admins.write | `username,display_name,password,enabled,role_ids` |
| PUT /admins/:id | admins.write | 同上，`password`可省略；禁止修改超级管理员 |
| DELETE /admins/:id | admins.write | 不能删除当前账号或超级管理员 |
| GET /roles/options | admins.write | 管理员编辑中的角色选项 |
| GET /roles | roles.read | 分页角色列表，含 `permission_codes,member_count` |
| POST /roles | roles.write | `name,description,enabled,permission_codes` |
| PUT /roles/:id | roles.write | 同上，授权立即影响现有会话 |
| DELETE /roles/:id | roles.write | 仍有关联管理员时返回409 |
| GET /permissions/options | roles.read | 角色授权中的全部权限选项 |
| GET /permissions | permissions.read | 分页权限目录 |
| POST /permissions | permissions.write | `code,name,module,description,enabled` |
| PUT /permissions/:code | permissions.write | `name,module,description,enabled`，权限码不可变 |
| DELETE /permissions/:code | permissions.write | 内置或被引用权限禁止删除 |
| GET /menus | menus.read | `{items,components,icons}`，完整菜单及页面/图标白名单 |
| POST /menus | menus.write | 见下面菜单结构 |
| PUT /menus/:id | menus.write | 同上；校验循环、目录、路径和页面权限 |
| DELETE /menus/:id | menus.write | 仍有子菜单时返回409 |
| GET /operation-logs | operation-logs.read | 分页操作日志，仅摘要，不含请求体 |
| GET /login-logs | login-logs.read | 分页登录记录，包含成功及失败 |
| GET /sessions | sessions.read | 仅有效会话，不含原始token或token摘要 |
| DELETE /sessions/:id | sessions.write | 立即撤销，返回 `{self,message}` |
| GET /settings | settings.read | `site_name,admin_title,logo_data` |
| PUT /settings | settings.write | 同上；Logo为空或PNG/JPEG/WebP Data URL，最大256KB |
| GET /integrations | integrations.read | BOS和邮件脱敏配置、凭据配置状态、加密密钥就绪状态 |
| PUT /integrations/storage | integrations.write | `enabled,config:{endpoint,bucket,prefix,max_upload_mb},secrets:{access_key_id?,access_key_secret?},clear_credentials?` |
| PUT /integrations/mail | integrations.write | `enabled,config:{project_name},secrets:{project_token?},clear_credentials?` |
| POST /integrations/storage/test | integrations.test | 只读检查已保存的BOS连接，不创建存储桶或修改ACL |
| POST /integrations/mail/test | integrations.test | `to,idempotency_key`（UUID）；最多每IP每小时3次，返回网关受理信息 |
| POST /uploads | assets.upload | 唯一multipart接口，单个 `file`；上限由BOS配置决定，最大20MB |
| GET /uploads/:id/content | 登录及归属校验 | 返回当前管理员自己的文件字节；PDF按附件下载 |
| GET /exceptions/status | exceptions.read | 告警与邮件就绪状态、投递计数、限流/丢弃计数及最近受理时间 |
| GET /exceptions | exceptions.read | 仅当前部署的分页异常组；status=all/warning/error/fatal，可筛category，q搜索错误码/摘要 |
| GET /exceptions/:id | exceptions.read | 异常组与最近50条已脱敏事件，不含原始消息 |
| GET /exception-deliveries | exceptions.read | 分页通知状态；status=all/pending/sending/accepted/uncertain/failed，不返回邮件凭据或冻结正文 |
| POST /exception-deliveries/:id/retry | exceptions.retry | 沿用冻结消息及幂等键；已受理或有效发送租约中的任务拒绝重试 |
| GET /exception-settings | exceptions.configure | 告警开关、固定收件人、后台根地址、安全摘要和诊断白名单 |
| PUT /exception-settings | exceptions.configure | `enabled,recipients,admin_url,message_templates,context_values`；启用前须配置可解密的邮件网关 |
| POST /exceptions/browser | 登录 | 基座自身采集：`event_id,occurred_at,kind,module?`，kind=script/promise/resource/vue/router；服务端填充可信元数据 |

### 独立异常上报

每个项目复制自己的后台，不登记应用。业务服务端从部署配置读取 `EXCEPTION_REPORT_URL` 和 `EXCEPTION_INGEST_TOKEN`，向 `POST /api/exception-events/v1` 发送 `Authorization: Bearer <部署凭据>`，不使用管理员Cookie。接收端只认启动时载入的非空凭据，旧数据库凭据不生效；后台不提供凭据生成、查询、启停或轮换接口，旧 `/exception-ingest` 和 `/exception-clients` 接口均已移除。

项目和环境由部署补齐，上报JSON无需携带 `app_id`、`environment`；兼容旧字段时必须一致，否则403。64KiB单事件JSON，生产须HTTPS，不支持压缩和浏览器直连。首次持久化202、同事件同内容重试200、同ID不同内容409；429携带Retry-After。格式、脱敏及邮件规则见[完整接入规范](exception-reporting.md)和[JSON Schema](contracts/exception-event-v1.schema.json)。

`/healthz`（进程）和 `/readyz`（数据库）位于 `/api` 之外，供容器健康检查。

## 列表

通用参数：`page` 默认1、`pageSize` 默认20且最大100、`q` 关键词（最长100）、`status`。

- 管理员、角色、权限：`status=all|enabled|disabled`。
- 登录、操作日志：`status=all|success|failure`，可用 `dateFrom`、`dateTo`（`YYYY-MM-DD`）限定日期。`tzOffset` 为浏览器 `Date.getTimezoneOffset()` 的分钟数（默认0，范围-840～840），日期按该时区的起止日计算；管理页面自动传入。
- 会话：`q` 搜索账号或IP，忽略状态。
- 菜单为树形数据，不分页。

分页数据：`{items:[],total:0,page:1,pageSize:20}`。数据库时间以 UTC 返回，页面按浏览器时区显示。

## 菜单结构

```json
{
  "parent_id": null,
  "title": "管理员管理",
  "kind": "page",
  "path": "/admins",
  "component": "admins",
  "icon": "User",
  "permission_code": "admins.read",
  "sort_order": 10,
  "enabled": true
}
```

`kind=directory` 时 `component=""`、`permission_code=null`。目录按可见子菜单决定是否显示。页面 `component` 必须已注册，`permission_code` 必须等于该页面对应读取权限。`parent_id=null` 表示根级；排序值越小越靠前。路径不能使用登录、个人中心、异常页、API、静态资源等系统保留入口。

## 操作日志

记录写操作（含已进入授权检查的失败写操作）的账号快照、操作名称、对象摘要、路由模板、状态码、IP、请求ID和耗时。登录记录单独存放。不记录密码、Cookie、请求体、Logo内容和原始会话凭证。语法解析失败、跨站请求在业务处理前被拒绝时不保证生成操作日志。
