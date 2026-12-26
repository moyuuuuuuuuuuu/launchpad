CREATE TABLE IF NOT EXISTS admin_configuration_imports (
  source_key VARCHAR(80) PRIMARY KEY COMMENT '一次性旧配置导入标识',
  result VARCHAR(32) NOT NULL COMMENT 'imported已导入，managed已存在后台维护值，absent旧来源未配置',
  source_fingerprint CHAR(64) NULL COMMENT '来源配置指纹，仅用于核对，不含明文凭据',
  completed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '完成时间，UTC'
) COMMENT='旧配置一次性导入记录，不覆盖后续后台维护值'
