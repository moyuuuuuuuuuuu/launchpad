CREATE TABLE IF NOT EXISTS admin_integrations (
  kind VARCHAR(20) PRIMARY KEY COMMENT '集成类型：storage对象存储，mail邮件网关',
  enabled BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否启用：1是，0否',
  config_json JSON NOT NULL COMMENT '非敏感配置，不含访问密钥',
  secrets_json JSON NOT NULL COMMENT '使用独立配置密钥加密后的凭据',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间，UTC'
) COMMENT='第三方服务配置'
-- statement-breakpoint
INSERT IGNORE INTO admin_integrations (kind,config_json,secrets_json) VALUES ('storage',JSON_OBJECT(),JSON_OBJECT()),('mail',JSON_OBJECT(),JSON_OBJECT())
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_assets (
  id CHAR(36) PRIMARY KEY COMMENT '文件公开ID，不暴露对象存储键',
  owner_type VARCHAR(32) NOT NULL COMMENT '归属身份类型，底座为admin，业务项目自行扩展',
  owner_id VARCHAR(64) NOT NULL COMMENT '归属身份的项目内ID',
  scene VARCHAR(32) NOT NULL COMMENT '经服务端允许的上传场景',
  bucket VARCHAR(100) NOT NULL COMMENT '上传时使用的BOS存储桶',
  endpoint VARCHAR(150) NOT NULL COMMENT '上传时使用的BOS区域入口',
  object_key VARCHAR(500) NOT NULL COMMENT '服务端生成的私有对象键',
  original_name VARCHAR(180) NOT NULL COMMENT '原始文件名，仅供展示',
  content_type VARCHAR(80) NOT NULL COMMENT '经文件头校验的MIME类型',
  byte_size INT UNSIGNED NOT NULL COMMENT '文件字节数',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间，UTC',
  INDEX idx_asset_owner (owner_type,owner_id,created_at)
) COMMENT='统一上传文件及业务归属'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_mail_deliveries (
  id CHAR(36) PRIMARY KEY COMMENT '发信请求ID',
  idempotency_key VARCHAR(120) NOT NULL UNIQUE COMMENT '调用方提供的稳定幂等标识',
  payload_hash CHAR(64) NOT NULL COMMENT '收件人、主题和正文摘要，用于避免同键不同内容',
  recipient VARCHAR(254) NOT NULL COMMENT '收件邮箱，不存正文',
  status VARCHAR(16) NOT NULL COMMENT 'sending发送中，accepted网关已受理，uncertain结果待确认',
  gateway_message_id VARCHAR(200) NULL COMMENT '网关受理ID，未知为空',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间，UTC',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间，UTC'
) COMMENT='邮件网关幂等请求与受理记录'
-- statement-breakpoint
INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in) VALUES
('integrations.read','查看第三方配置','第三方配置','查看脱敏配置和服务状态',1),
('integrations.write','维护第三方配置','第三方配置','修改对象存储和邮件网关配置',1),
('integrations.test','测试第三方服务','第三方配置','检查BOS连接和发送测试邮件',1),
('assets.upload','上传文件','文件能力','通过统一接口上传允许的文件',1)
-- statement-breakpoint
INSERT IGNORE INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order)
VALUES ((SELECT id FROM (SELECT id FROM admin_menus WHERE path='/system' AND kind='directory' LIMIT 1) AS menu_parent),'第三方配置','page','/integrations','integrations','Setting','integrations.read',90)
