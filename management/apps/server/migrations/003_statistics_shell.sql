INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in)
VALUES ('statistics.read','查看数据统计','数据统计','访问数据统计页面，业务指标由各项目接入',1)
-- statement-breakpoint
INSERT IGNORE INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order)
VALUES (NULL,'数据统计','page','/statistics','statistics','Grid','statistics.read',0)
