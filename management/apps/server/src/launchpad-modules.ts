export const businessModules = [
  ['accounts', '用户管理', ['read', 'state']],
  ['devices', '设备管理', ['read', 'release']],
  ['grants', '授权管理', ['read', 'create', 'revoke']],
  ['audit', '操作记录', ['read']],
  ['orders', '订单查询', ['read']],
  ['notifications', '支付通知核查', ['read']],
  ['settings', '业务配置', ['read', 'write']],
] as const;
