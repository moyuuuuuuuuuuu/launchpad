import type { RouteRecordRaw } from 'vue-router';
import { defineComponent, h } from 'vue';
import LaunchpadBusiness from './views/LaunchpadBusiness.vue';
export const pageRegistry: Record<string, { title: string; permission: string; component: NonNullable<RouteRecordRaw['component']> }> = {
  statistics: { title: '数据统计', permission: 'statistics.read', component: () => import('./views/Statistics.vue') },
  admins: { title: '管理员管理', permission: 'admins.read', component: () => import('./views/Admins.vue') },
  roles: { title: '角色管理', permission: 'roles.read', component: () => import('./views/Roles.vue') },
  menus: { title: '菜单管理', permission: 'menus.read', component: () => import('./views/Menus.vue') },
  permissions: { title: '权限管理', permission: 'permissions.read', component: () => import('./views/Permissions.vue') },
  'operation-logs': { title: '操作日志', permission: 'operation-logs.read', component: () => import('./views/OperationLogs.vue') },
  'login-logs': { title: '登录日志', permission: 'login-logs.read', component: () => import('./views/LoginLogs.vue') },
  sessions: { title: '在线会话', permission: 'sessions.read', component: () => import('./views/Sessions.vue') },
  settings: { title: '基础设置', permission: 'settings.read', component: () => import('./views/Settings.vue') },
  integrations: { title: '第三方配置', permission: 'integrations.read', component: () => import('./views/Integrations.vue') },
  exceptions: { title: '异常告警', permission: 'exceptions.read', component: () => import('./views/Exceptions.vue') },
};
for (const [kind, title] of [['accounts', '用户管理'], ['devices', '设备管理'], ['grants', '授权管理'], ['audit', '操作记录'], ['orders', '订单查询'], ['notifications', '支付通知核查']]) {
  pageRegistry[`launchpad-${kind}`] = { title, permission: `launchpad.${kind}.read`, component: defineComponent({ name: `Launchpad${kind}`, setup: () => () => h(LaunchpadBusiness, { kind }) }) };
}

