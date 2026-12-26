# 启动台管理后台

2026-12-26：新的 Common Admin Foundation 后台和授权业务共用本项目独立 MySQL（admin_* / licensing_*），增加订单、支付通知、基础业务配置及真实数据统计图表。菜单、启动和切换步骤见 [新后台说明](../management/README.md)，验证结果见 [验收记录](ADMIN-FOUNDATION-VERIFICATION.md)。下文保留旧单管理员后台及 SQLite 的历史部署记录，不代表当前架构；2026-12-26 已切换 NAS 线上入口，见 [上线记录](MYSQL-DEPLOYMENT-20261226.md)。

2026-12-11。Vue 3 + Element Plus + Vite 页面已部署到 NAS，并通过现有“群晖”Tunnel 开放 [管理后台](https://launcher-manager.moyuu.ink)。配置管理员为 `moyuu`；登录、四类管理查询、退出和公网鉴权边界已验证。其他环境的独立管理监听器默认关闭。部署与备份记录见 [NAS 部署](NAS-DEPLOYMENT.md#2026-12-11-element-plus-管理后台)。

## 功能

- 运行概览：注册用户、正常账户、占用席位的授权设备、订阅覆盖账户数。
- 用户管理：按邮箱或编号搜索、分页、状态筛选、查看权益与设备、停用和启用账户。不能替用户注册或读取密码。
- 设备管理：查询授权设备、所属账户、最近授权刷新时间，填写原因后释放席位。设备列表不表示电脑在线状态，也不执行远程桌面或系统操作。
- 授权管理：查询手动订阅，授予一个自然月或自然年、预约生效、明确选择是否计入回退资格、撤销指定授予。权益计算和幂等规则复用 [手动订阅](MANUAL-SUBSCRIPTIONS.md)。此列表不混入付费订单，不开启收款。
- 操作记录：分页查询账户活动、管理操作及原因。管理员身份由登录会话确定，客户端不能填写操作人。

停用账户会撤销现有用户会话；重新启用后需重新登录。设备释放、权益撤销和账户停用在设备联网刷新后同步，已签发离线凭据的有效期不会被瞬间抹除。

## 本地查看

使用 Node.js 24 或以上。在仓库根目录运行：

```sh
cd admin
npm ci
npm run build
npm run demo
```

打开 `http://127.0.0.1:7194`，演示账号 `owner`，演示密码 `launchpad-demo-2026`。此命令生成独立临时目录、签发密钥和三个虚构账户，不读取真实服务配置、不发送邮件；正常退出清理临时数据。演示凭据只属于此临时演示服务，不能用于正式后台。

开发时另开终端，在 `admin/` 运行 `npm run dev`，访问 `http://127.0.0.1:5174`。Vite 将 `/api` 代理到上述本地演示服务；开发代理仅用于本机，不用于公开部署。

## 接入现有服务

先构建页面，再在服务配置所在目录创建独立管理员密码摘要。命令在交互式终端隐藏密码输入，拒绝覆盖已有文件：

```sh
node licensing-service/admin-password.mjs --output /absolute/private/admin-password.hash
```

在现有 `service.json` 顶层增加：

```json
{
  "admin": {
    "origin": "https://admin.example.com",
    "host": "127.0.0.1",
    "port": 7194,
    "username": "owner",
    "passwordHashFile": "./admin-password.hash"
  }
}
```

`passwordHashFile` 相对服务配置文件解析，Linux 权限为 600 或更严格。管理员密码使用独立 scrypt 摘要，不复用客户账户。用户名允许字母、数字及 `_.@-`，最多 64 个字符；密码长度为 12–128 字符。

不配置 `admin` 时，不启动后台端口。管理端口必须不同于客户接口端口，只允许监听本机。生产访问使用独立 HTTPS 域名反向代理到此端口，保留公开 `Host`，传递原始 `Origin`；页面与 `/api/` 必须同源。管理来源独立于客户接口的 `allowedOrigins`。

NAS 指定入口为 `https://launcher-manager.moyuu.ink`。管理代理使用独立的 `8081 → 7194`，宿主只映射 `127.0.0.1:18097:8081`，由“群晖” Tunnel 转发到 `http://127.0.0.1:18097`。生成交接包时指定 `--email-configured true --admin-configured true`；部署后检查同时验证原 API 和后台页面、未登录管理请求 401，以及两个宿主端口的 loopback 绑定。

首次启用可在新镜像上显式执行 `node deploy/licensing/configure-admin.mjs https://launcher-manager.moyuu.ink moyuu`，需将原配置卷读写挂载到 `/config`。它备份原配置、保留签发身份和邮件设置、生成随机初始密码及摘要，并原子更新配置。初始凭据只写入配置卷中权限 400 的 `/config/admin-bootstrap.json`，不输出密码，也不进入 Stack、部署日志或代码。重复执行保留原管理员；发现不同配置或未完成文件会停止并保留现场。此命令不会自动在普通部署中启用后台。

当前 NAS 的初始登录密码由管理员在自己的 Komodo NAS 终端查看；不要把输出贴入工单、源码或公开日志：

```sh
docker exec launchpad-licensing-staging-licensing-1 cat /config/admin-bootstrap.json
```

首次初始化且未改密时，可使用文件中的 `password` 登录上述 HTTPS 地址。管理员更改过密码后，初始凭据不再是当前密码；已有文件也可能只保留初始化元数据。

## 在页面修改密码

登录后点击右上角“修改密码”，填写当前密码、新密码及确认新密码。新密码须为 12–128 个字符，不能与当前密码相同。验证通过并成功保存后，当前及其他浏览器的全部后台会话立即失效；使用新密码重新登录即可，无需重启服务。

此操作同样校验登录会话、Origin 和 CSRF，每分钟最多尝试 5 次；并发改密只接受一个请求。当前密码错误、两次输入不一致或保存失败均不会替换现有密码。新密码只保存独立 scrypt 摘要，不进入操作日志、浏览器存储或页面构建文件；关闭窗口、退出或修改成功后清空表单。

配置卷继续只读。页面更新的摘要原子写入私有数据目录 `admin-credentials.json`（NAS 为 `/data/admin-credentials.json`，权限 600），存在时优先于配置中的初始摘要，并严格匹配管理员账号和后台来源；损坏、宽松权限或身份不一致时拒绝启动，不自动回退至旧密码。请将此文件随配置和数据库一起安全备份，SQLite 单库备份不包含它。人工恢复或更换管理员时需同时核对该文件，不能只替换初始摘要或直接回退旧镜像。

本机 HTTP 调试必须使用服务 `mode: development`，并将 `admin.origin` 明确设为对应本机地址，例如 `http://127.0.0.1:7194`。不要将开发代理或演示服务用于公网。

后台会话为 8 小时，使用 HttpOnly、SameSite=Strict Cookie，HTTPS 下附加 Secure 和 `__Host-` 前缀；浏览器存储不保存密码或令牌。所有 POST 校验 Origin，登录后再校验 CSRF。登录每分钟最多 10 次、密码校验最多并行 2 次。最多保留 20 个会话；退出、服务重启或更换配置后重启会使旧管理会话失效。首版只有一个配置管理员，没有管理员账户注册、角色权限或多因素认证。

## 验证与打包

```sh
node --test licensing-service/test/admin.test.mjs
cd admin
npm test
```

浏览器回归使用本机 Microsoft Edge、独立临时演示服务和虚构账户，覆盖实际页面操作。运行前先 `npm run build`，7194 端口需空闲。截图写入仓库 `outputs/`，测试报告不进入版本控制。

生成服务部署包前，必须先在 `admin/` 运行 `npm ci` 和 `npm run build`。部署清单包含后台服务模块及三个构建文件：`admin/dist/index.html`、`admin/dist/assets/admin.js`、`admin/dist/assets/admin.css`；不包含 npm 依赖、测试、演示脚本、密码文件或真实数据。页面构建目录不提交 Git，构建完成后再运行原部署打包命令。

此功能不改变数据库 schema，复用现有 schema 5 与审计表。线上部署已单独验证；本地演示和浏览器测试仍只使用隔离虚构账户，不能替代真实授权变更的业务验收。
