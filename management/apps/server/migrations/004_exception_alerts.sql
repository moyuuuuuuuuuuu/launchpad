CREATE TABLE IF NOT EXISTS admin_exception_settings (
  id TINYINT UNSIGNED PRIMARY KEY COMMENT '单例ID，固定为1',
  config_json JSON NOT NULL COMMENT '告警启用、固定收件人、后台地址和安全摘要映射',
  throttled_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '限流请求累计数',
  dropped_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '内部缓冲丢弃累计数',
  last_accepted_at DATETIME NULL COMMENT '最近一次网关受理时间，UTC',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间，UTC'
) COMMENT='异常告警设置及运行指标'
-- statement-breakpoint
INSERT IGNORE INTO admin_exception_settings (id,config_json) VALUES (1,JSON_OBJECT())
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_exception_clients (
  id CHAR(36) PRIMARY KEY COMMENT '接入凭据ID',
  name VARCHAR(60) NOT NULL COMMENT '接入名称',
  app_id VARCHAR(64) NOT NULL COMMENT '限定项目标识',
  environment VARCHAR(20) NOT NULL COMMENT '限定运行环境',
  sources_json JSON NOT NULL COMMENT '允许的来源枚举',
  token_hash CHAR(64) NOT NULL UNIQUE COMMENT '上报专用令牌摘要，不保存明文',
  enabled BOOLEAN NOT NULL DEFAULT TRUE COMMENT '凭据是否启用',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间，UTC'
) COMMENT='异常收集服务接入凭据'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_exception_groups (
  id CHAR(36) PRIMARY KEY COMMENT '异常组ID',
  fingerprint CHAR(64) NOT NULL UNIQUE COMMENT '稳定分组摘要',
  app_id VARCHAR(64) NOT NULL COMMENT '项目标识',
  environment VARCHAR(20) NOT NULL COMMENT '运行环境',
  source VARCHAR(20) NOT NULL COMMENT '发生来源',
  category VARCHAR(20) NOT NULL COMMENT '异常性质分类',
  severity VARCHAR(10) NOT NULL COMMENT '本活跃周期最高等级',
  error_code VARCHAR(100) NOT NULL COMMENT '安全稳定错误码',
  error_type VARCHAR(160) NOT NULL COMMENT '安全异常类型',
  message VARCHAR(1000) NOT NULL COMMENT '由接收端生成的安全摘要',
  sample_json JSON NOT NULL COMMENT '最近一次脱敏事件',
  total_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '真实发生累计次数，不含重试',
  pending_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '待实时或合并通知次数',
  digest_count BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '待小时摘要次数',
  digest_since DATETIME NULL COMMENT '最早未汇总时间，UTC',
  first_seen_at DATETIME NOT NULL COMMENT '首次接收时间，UTC',
  last_seen_at DATETIME NOT NULL COMMENT '最近接收时间，UTC',
  cycle_started_at DATETIME NOT NULL COMMENT '当前活跃周期起始时间，UTC',
  last_notified_at DATETIME NULL COMMENT '当前周期最近通知封存时间，UTC',
  notified_severity VARCHAR(10) NOT NULL DEFAULT '' COMMENT '最近封存通知等级',
  fatal_notified BOOLEAN NOT NULL DEFAULT FALSE COMMENT '本周期是否已封存fatal通知',
  INDEX idx_exception_group_recent (last_seen_at),
  INDEX idx_exception_group_scope (app_id,environment,last_seen_at)
) COMMENT='异常归组及合并告警状态'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_exception_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY COMMENT '事件内部序号',
  event_id CHAR(36) NOT NULL COMMENT '调用方稳定事件ID',
  app_id VARCHAR(64) NOT NULL COMMENT '项目标识',
  environment VARCHAR(20) NOT NULL COMMENT '运行环境',
  group_id CHAR(36) NOT NULL COMMENT '归组ID',
  payload_hash CHAR(64) NOT NULL COMMENT '规范化原始字段摘要，仅用于冲突校验',
  content_json JSON NOT NULL COMMENT '脱敏事件，不保存原始正文',
  occurred_at DATETIME NOT NULL COMMENT '事件发生时间，UTC',
  received_at DATETIME NOT NULL COMMENT '事件接收时间，UTC',
  UNIQUE KEY uq_exception_event (app_id,environment,event_id),
  INDEX idx_exception_event_group (group_id,received_at),
  INDEX idx_exception_event_retention (received_at),
  FOREIGN KEY (group_id) REFERENCES admin_exception_groups(id)
) COMMENT='异常事件及上报幂等记录'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_exception_deliveries (
  id CHAR(36) PRIMARY KEY COMMENT '稳定投递ID，也是网关幂等标识来源',
  notification_id CHAR(36) NOT NULL COMMENT '同轮通知ID',
  group_id CHAR(36) NULL COMMENT '对应异常组，跨组摘要为空',
  app_id VARCHAR(64) NOT NULL COMMENT '项目标识',
  environment VARCHAR(20) NOT NULL COMMENT '运行环境',
  kind VARCHAR(20) NOT NULL COMMENT '首次、合并、升级或小时摘要',
  recipient VARCHAR(254) NOT NULL COMMENT '冻结的收件人',
  subject VARCHAR(200) NOT NULL COMMENT '冻结的邮件标题',
  body_text TEXT NOT NULL COMMENT '冻结的脱敏纯文本邮件正文',
  mail_token TEXT NOT NULL COMMENT '冻结的网关项目令牌密文',
  status VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT 'pending/sending/accepted/uncertain/failed',
  attempts INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已尝试投递次数',
  retry_at DATETIME NOT NULL COMMENT '下次允许投递时间，UTC',
  retry_until DATETIME NOT NULL COMMENT '本轮自动重试截止时间，UTC',
  lease_owner CHAR(36) NULL COMMENT '执行器租约持有者',
  lease_until DATETIME NULL COMMENT '执行器租约截止时间，UTC',
  gateway_message_id VARCHAR(200) NULL COMMENT '网关受理ID，不代表送达',
  last_error VARCHAR(100) NOT NULL DEFAULT '' COMMENT '受控失败码，不存原始错误内容',
  created_at DATETIME NOT NULL COMMENT '通知封存时间，UTC',
  accepted_at DATETIME NULL COMMENT '网关受理时间，UTC',
  INDEX idx_exception_delivery_due (status,retry_at),
  INDEX idx_exception_delivery_notification (notification_id)
) COMMENT='异常邮件持久化任务及冻结消息'
-- statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_exception_budgets (
  scope_key CHAR(64) NOT NULL COMMENT '限流或通知作用域摘要',
  window_at DATETIME NOT NULL COMMENT '分钟或小时窗口起点，UTC',
  hits INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '窗口内已占用额度',
  PRIMARY KEY (scope_key,window_at)
) COMMENT='跨实例异常接收限流和通知配额'
-- statement-breakpoint
INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in) VALUES
('exceptions.read','查看异常告警','异常告警','查看异常组、事件及通知状态',1),
('exceptions.configure','配置异常告警','异常告警','维护固定收件人、启停告警及接入凭据',1),
('exceptions.retry','重试异常通知','异常告警','使用原消息和幂等标识重试失败通知',1)
-- statement-breakpoint
INSERT IGNORE INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order)
VALUES ((SELECT id FROM (SELECT id FROM admin_menus WHERE path='/audit' AND kind='directory' LIMIT 1) AS menu_parent),'异常告警','page','/exceptions','exceptions','Monitor','exceptions.read',85)
