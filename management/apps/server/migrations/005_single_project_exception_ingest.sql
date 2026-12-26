CREATE TABLE IF NOT EXISTS admin_exception_ingest (
  id TINYINT UNSIGNED PRIMARY KEY COMMENT '本项目上报配置单例，固定为1',
  token_hash CHAR(64) NULL COMMENT '本项目上报凭据摘要，明文仅生成时返回',
  enabled BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否接收本项目业务服务端上报，不影响后台自身采集',
  rotated_at DATETIME NULL COMMENT '最近生成或轮换凭据时间，UTC'
) COMMENT='本项目异常上报配置'
-- statement-breakpoint
INSERT IGNORE INTO admin_exception_ingest (id) VALUES (1)
-- statement-breakpoint
UPDATE admin_exception_clients SET enabled=FALSE WHERE enabled=TRUE
