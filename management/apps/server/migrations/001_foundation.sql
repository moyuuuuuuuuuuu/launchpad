CREATE TABLE IF NOT EXISTS admin_users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '管理员ID',
  username VARCHAR(32) NOT NULL UNIQUE COMMENT '登录账号',
  display_name VARCHAR(50) NOT NULL COMMENT '显示名称',
  password_hash VARCHAR(200) NOT NULL COMMENT '密码派生摘要，不保存明文',
  enabled BOOLEAN NOT NULL DEFAULT TRUE COMMENT '是否启用：1是，0否',
  is_super_admin BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否为初始化超级管理员',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间，UTC',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间，UTC'
) COMMENT='后台管理员'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_roles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '角色ID',
  name VARCHAR(50) NOT NULL UNIQUE COMMENT '角色名称',
  description VARCHAR(200) NOT NULL DEFAULT '' COMMENT '职责说明',
  enabled BOOLEAN NOT NULL DEFAULT TRUE COMMENT '是否启用：1是，0否',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间，UTC'
) COMMENT='后台角色'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_permissions (
  code VARCHAR(100) PRIMARY KEY COMMENT '稳定权限码，代码中的授权标识',
  name VARCHAR(60) NOT NULL COMMENT '权限名称',
  module VARCHAR(40) NOT NULL COMMENT '权限所属模块',
  description VARCHAR(200) NOT NULL DEFAULT '' COMMENT '权限用途说明',
  built_in BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否为系统内置权限',
  enabled BOOLEAN NOT NULL DEFAULT TRUE COMMENT '是否启用：1是，0否'
) COMMENT='后台权限目录'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_user_roles (
  user_id INT UNSIGNED NOT NULL COMMENT '管理员ID',
  role_id INT UNSIGNED NOT NULL COMMENT '角色ID',
  PRIMARY KEY (user_id,role_id),
  FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id) REFERENCES admin_roles(id) ON DELETE CASCADE
) COMMENT='管理员角色关联'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_role_permissions (
  role_id INT UNSIGNED NOT NULL COMMENT '角色ID',
  permission_code VARCHAR(100) NOT NULL COMMENT '权限码',
  PRIMARY KEY (role_id,permission_code),
  FOREIGN KEY (role_id) REFERENCES admin_roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_code) REFERENCES admin_permissions(code) ON DELETE CASCADE
) COMMENT='角色权限关联'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_menus (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '菜单ID',
  parent_id INT UNSIGNED NULL COMMENT '父菜单ID，空表示根菜单',
  title VARCHAR(50) NOT NULL COMMENT '菜单显示名称',
  kind VARCHAR(12) NOT NULL COMMENT '节点类型：directory目录，page页面',
  path VARCHAR(120) NOT NULL UNIQUE COMMENT '前端路由路径',
  component VARCHAR(80) NOT NULL DEFAULT '' COMMENT '受前端注册表约束的页面组件标识',
  icon VARCHAR(40) NOT NULL DEFAULT 'Grid' COMMENT '受图标注册表约束的图标标识',
  permission_code VARCHAR(100) NULL COMMENT '访问页面需要的权限码，空表示登录可见',
  sort_order INT NOT NULL DEFAULT 0 COMMENT '排序值，越小越靠前',
  enabled BOOLEAN NOT NULL DEFAULT TRUE COMMENT '是否显示：1是，0否',
  INDEX idx_menu_parent (parent_id),
  FOREIGN KEY (permission_code) REFERENCES admin_permissions(code) ON DELETE RESTRICT
) COMMENT='后台导航菜单'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_sessions (
  id CHAR(36) PRIMARY KEY COMMENT '会话公开ID，不用于认证',
  token_hash CHAR(64) NOT NULL UNIQUE COMMENT '随机会话凭证的摘要',
  user_id INT UNSIGNED NOT NULL COMMENT '管理员ID',
  ip VARCHAR(64) NOT NULL COMMENT '登录来源IP',
  user_agent VARCHAR(300) NOT NULL COMMENT '客户端摘要',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '登录时间，UTC',
  last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近访问时间，UTC',
  expires_at DATETIME NOT NULL COMMENT '固定失效时间，UTC',
  INDEX idx_session_expiry (expires_at),
  FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
) COMMENT='可撤销的管理员登录会话'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_operation_logs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '日志ID',
  user_id INT UNSIGNED NULL COMMENT '操作管理员ID，登录前为空',
  username VARCHAR(32) NOT NULL DEFAULT '' COMMENT '操作时账号快照',
  action VARCHAR(120) NOT NULL COMMENT '操作名称',
  target VARCHAR(200) NOT NULL DEFAULT '' COMMENT '操作对象摘要，不保存请求体',
  method VARCHAR(10) NOT NULL COMMENT '请求方法',
  path VARCHAR(200) NOT NULL COMMENT '路由模板，不含查询参数',
  status_code SMALLINT UNSIGNED NOT NULL COMMENT 'HTTP状态码',
  ip VARCHAR(64) NOT NULL COMMENT '来源IP',
  request_id VARCHAR(64) NOT NULL COMMENT '请求追踪ID',
  duration_ms INT UNSIGNED NOT NULL COMMENT '处理耗时，毫秒',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间，UTC',
  INDEX idx_operation_time (created_at), INDEX idx_operation_actor (user_id,created_at)
) COMMENT='后台操作审计日志'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_login_logs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '日志ID',
  username VARCHAR(32) NOT NULL COMMENT '尝试登录的账号',
  success BOOLEAN NOT NULL COMMENT '是否登录成功：1是，0否',
  reason VARCHAR(60) NOT NULL COMMENT '结果摘要，不保存密码或令牌',
  ip VARCHAR(64) NOT NULL COMMENT '来源IP',
  user_agent VARCHAR(300) NOT NULL COMMENT '客户端摘要',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '登录尝试时间，UTC',
  INDEX idx_login_time (created_at), INDEX idx_login_username (username,created_at)
) COMMENT='后台登录审计日志'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_settings (
  id TINYINT UNSIGNED PRIMARY KEY COMMENT '单例ID，固定为1',
  site_name VARCHAR(50) NOT NULL DEFAULT 'Admin Studio' COMMENT '网站名称',
  admin_title VARCHAR(60) NOT NULL DEFAULT '管理后台' COMMENT '后台标题',
  logo_data MEDIUMTEXT NULL COMMENT 'PNG、JPEG或WebP的Data URL，空使用默认图标',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间，UTC'
) COMMENT='后台基础展示设置'
