# 新项目如何扩展

## 目录

```text
apps/
  server/src/            Node.js / Fastify / TypeScript
  server/migrations/     按序执行的 MySQL 结构迁移
  web/src/
    components/core/     从 SaiAdmin 精简的 ArtTable 等模板组件
    components/layout/   精简后的侧栏、顶部栏、页签和页面容器
    assets/styles/       SaiAdmin 主题及本项目覆盖
    views/               通用管理、第三方配置、统计壳子、登录、个人中心、异常页
    pages.ts             可注册页面白名单
    store/               内存中的用户、菜单、品牌和页面状态
tests/                   MySQL 集成和浏览器端到端测试
packages/client/         项目前台上传及验证码请求适配
.agents/skills/          项目复用Skill
```

本版保留常用的左侧菜单布局，去掉演示页、聊天、锁屏、通知、主题配置面板、图表、富文本、导出和 PHP 开发工具。需要时在新项目中按需加入，不从底座默认引入。

数据统计仅提供布局与空状态，不包含查询接口或假数字。进入项目后确定用户、业务、文件、邮件或调用等指标的口径，再补权限、查询与图表。无需为了壳子预先引入图表依赖。

异常收集与邮件告警的扩展遵循[语言无关接入规范](exception-reporting.md)和[JSON Schema](contracts/exception-event-v1.schema.json)。PHP、Go、Python、Rust 等项目自行适配其错误处理边界，通过 HTTP/JSON 接入，不要求迁移到 Node.js 或共享数据库。基座的接收端、存储、任务和配置页已实现，不分发各语言客户端。服务端模块在 `server/src/exceptions/`，路由在 `routes-exceptions.ts`；新业务正常拒绝不机械转为异常，需告警的业务状态可在本项目服务端调用 `app.exceptions.enqueue(event)`，外部应用使用独立凭据上报。

## 添加业务功能

以文章管理为例：

1. 在 `apps/server/migrations/` 新增表结构迁移，设置中文表/字段注释。
2. 新建对应路由/业务模块，在 `app.ts` 注册；读取接口设置 `config.permission='articles.read'`，写接口设置 `config.permission='articles.write'` 和 `auditAction`。
3. 写操作通过 `write(db,request,permission,action,callback)` 执行。它获取基础设置单例锁，在事务内重验会话与权限。不要绕开它写关键管理数据；长时间的外部调用不要放在该事务内。
4. 将稳定权限码加入 `foundation.ts` 的初始化注册。项目自定义权限也可从权限管理创建，但创建目录记录不会自动保护接口，接口仍必须显式使用同一个权限码。
5. 新建 `web/src/views/Articles.vue`，接口请求集中使用 `api.ts`；统一列表使用 `useList`、`ListFilters`、`PageTable`。
6. 在前端 `pages.ts` 和后端 `foundation.ts` 的 `components` 注册页面及对应读取权限。
7. 从菜单管理添加页面，再到角色管理授权。菜单只能选择已注册组件，不能执行任意组件路径或远程脚本。
8. 增加相关接口和关键页面流程测试，再复制部署。

`foundation.ts` 当前的 `modules` 同时生成内置权限与默认菜单。新增业务时可单独注册页面/权限与迁移种子，避免让已经运行的实例在每次启动时被重新灌入默认菜单。

## 权限与会话

- 管理员可绑定多个角色，授权取所有启用角色和启用权限的并集。
- 超级管理员由首次初始化创建，使用完整权限；普通接口不允许创建、提升、停用或删除超级管理员。
- 菜单只控制导航，页面读取权限及后端接口权限独立执行；隐藏菜单不撤销权限。
- 非超级管理员不能分配自己没有的权限，也不能维护包含更高权限的角色/账号。
- Session 固定 8 小时，`SESSION_HOURS` 可配置 1～72。会话凭证由服务端随机生成，数据库只保存摘要。
- 密码重置或账号停用会撤销该账号所有会话。本人改密码后也需要重新登录。
- Cookie 不进入 localStorage/sessionStorage。前端内存状态在刷新后重新向服务端获取。

## 表格与界面

直接使用 Element Plus，不新增复杂表单 DSL。SaiAdmin 的 ArtTable 保留分页、列配置、插槽、图片、空状态和滚动功能，移除依赖字典的展示分支。基础主题来自上游，适配覆盖集中在 `foundation.scss`。

后端返回的时间为 UTC，前端按浏览器时区显示。日志按所选日期筛选，API 日期边界见接口合同。分页默认 20，最大 100。

## 迁移与测试

启动自动按文件名执行 `server/migrations/*.sql`，通过 `-- statement-breakpoint` 分隔语句。使用数据库级 advisory lock 避免多个实例同时迁移；已执行迁移的内容发生变化会拒绝启动。

测试执行前必须先运行 `npm run test:db`。`npm test` 只清理专用 `launchpad_management_test` 库内已知的底座表，保留数据库与卷；绝不能通过修改测试保护去连接现有项目库。UI 验收在 API 测试之后运行，使用相同的隔离库。测试服务仅监听本机 36128 端口。

本版管理写操作通过同一单例行锁串行化，适合个人项目管理后台。未来有高频管理写入时，应根据模块锁粒度调整，并保留撤权与会话撤销的竞态测试。
