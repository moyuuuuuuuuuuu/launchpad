ALTER TABLE admin_users MODIFY username VARCHAR(64) NOT NULL COMMENT '管理员登录账号，兼容原启动台身份'
-- statement-breakpoint
ALTER TABLE admin_login_logs MODIFY username VARCHAR(64) NOT NULL COMMENT '尝试登录的账号'
-- statement-breakpoint
ALTER TABLE admin_operation_logs MODIFY username VARCHAR(64) NOT NULL DEFAULT '' COMMENT '操作时账号快照'
