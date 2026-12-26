# SaiAdmin 前端来源

- 上游：<https://github.com/saithink/saiadmin6.x>
- 基线提交：`b697986e7838dab87463c7597b2787cb3c0d1a7d`
- 使用目录：`saiadmin-artd`，前端框架为 Art Design Pro，组件库为 Element Plus。
- 保留官方的布局结构、主题 SCSS 和 ArtTable 表格组件。导航、页签、请求及登录适配为此底座的精简实现；删除演示、业务页面和不需要的依赖。
- 原始 ArtTable 的字典展示分支不纳入本版；字典属于项目扩展。基础主题覆盖在 foundation.scss 中维护。
- 后端为独立 Node.js 实现，不包含 SaiAdmin PHP 后端、PHP 代码生成器、数据库维护或定时任务模块。
- 上游 MIT 授权见 `licenses/SaiAdmin-MIT.txt`、`licenses/ArtDesignPro-MIT.txt`。升级应显式核对差异，不能自动跟随上游主分支。
