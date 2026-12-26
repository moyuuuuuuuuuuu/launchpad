import type { Pool } from 'mysql2/promise';
import { rows, exec, transaction } from './db.js';
import { hashPassword } from './password.js';
import type { Config } from './config.js';
import { businessModules } from './launchpad-modules.js';

export const modules = [
  ['statistics', '数据统计'],
  ['admins', '管理员管理'], ['roles', '角色管理'], ['menus', '菜单管理'], ['permissions', '权限管理'],
  ['operation-logs', '操作日志'], ['login-logs', '登录日志'], ['sessions', '在线会话'], ['settings', '基础设置'],
  ['integrations', '第三方配置'],
  ['exceptions', '异常告警'],
] as const;
export const components: Record<string, { title: string; permission: string }> = Object.fromEntries(
  [...modules.map(([key, title]) => [key, { title: key === 'statistics' ? '数据统计' : title, permission: `${key}.read` }]),
    ...businessModules.filter(([key]) => key !== 'settings').map(([key, title]) => [`launchpad-${key}`, { title, permission: `launchpad.${key}.read` }])],
);
export const icons = ['User', 'UserFilled', 'Menu', 'Key', 'Document', 'Monitor', 'Setting', 'FolderOpened', 'Grid'];

export async function initialize(pool: Pool, config: Config): Promise<void> {
  await transaction(pool, async db => {
    await exec(db, "INSERT IGNORE INTO admin_settings (id,site_name,admin_title) VALUES (1,'启动台','启动台管理后台')");
    await rows(db, 'SELECT id FROM admin_settings WHERE id=1 FOR UPDATE');
    await exec(db, 'INSERT IGNORE INTO admin_session_settings (id,session_hours) VALUES (1,?)', [config.SESSION_HOURS]);
    await exec(db, "INSERT IGNORE INTO admin_integrations (kind,config_json,secrets_json) VALUES ('storage',JSON_OBJECT(),JSON_OBJECT()),('mail',JSON_OBJECT(),JSON_OBJECT())");
    for (const [module, title] of modules) {
      const actions = module === 'exceptions' ? ['read', 'configure', 'retry'] : ['statistics', 'operation-logs', 'login-logs'].includes(module) ? ['read'] : ['read', 'write'];
      for (const action of actions) {
        await exec(db, `INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in) VALUES (?,?,?,?,1)`,
          [`${module}.${action}`, `${action === 'read' ? '查看' : action === 'configure' ? '配置' : action === 'retry' ? '重试' : '维护'}${title}`, title, action === 'read' ? '查看列表和详情' : action === 'configure' ? '维护固定收件人、启停告警及安全摘要设置' : '新增、编辑、删除或执行管理操作']);
      }
    }
    const actionNames: Record<string, string> = { state: '启停用户账户', release: '释放设备席位', create: '授予手动订阅', revoke: '撤销手动订阅', write: '维护订阅与价格配置' };
    for (const [module, title, actions] of businessModules) for (const action of actions) {
      await exec(db, 'INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in) VALUES (?,?,?,?,1)',
        [`launchpad.${module}.${action}`, action === 'read' ? `查看${title}` : actionNames[action], '启动台业务', action === 'read' ? `查看${title}列表和详情` : actionNames[action]]);
    }
    await exec(db, `INSERT IGNORE INTO admin_permissions (code,name,module,description,built_in) VALUES
      ('integrations.test','测试第三方服务','第三方配置','检查BOS连接和发送测试邮件',1),
      ('assets.upload','上传文件','文件能力','通过统一接口上传允许的文件',1)`);
    const [count] = await rows<{ total: number }>(db, 'SELECT COUNT(*) AS total FROM admin_users');
    if (count.total > 0) return;
    if (!config.ADMIN_PASSWORD || config.ADMIN_PASSWORD.length < 12 || config.ADMIN_PASSWORD.startsWith('replace-')) {
      throw new Error('首次启动必须设置至少12位的独立 ADMIN_PASSWORD；可先执行 npm run setup');
    }
    await exec(db, `INSERT INTO admin_users (username,display_name,password_hash,is_super_admin) VALUES (?,?,?,1)`,
      [config.ADMIN_USERNAME, '超级管理员', await hashPassword(config.ADMIN_PASSWORD)]);
    const role = await exec(db, 'INSERT INTO admin_roles (name,description) VALUES (?,?)', ['只读管理员', '可以查看各模块，不能修改设置或数据']);
    await exec(db, `INSERT INTO admin_role_permissions (role_id,permission_code) SELECT ?,code FROM admin_permissions WHERE code LIKE '%.read'`, [role.insertId]);
    const root = await exec(db, `INSERT INTO admin_menus (title,kind,path,icon,sort_order) VALUES ('系统管理','directory','/system','Setting',10)`);
    const audit = await exec(db, `INSERT INTO admin_menus (title,kind,path,icon,sort_order) VALUES ('安全审计','directory','/audit','Document',20)`);
    const business = await exec(db, `INSERT INTO admin_menus (title,kind,path,icon,sort_order) VALUES ('业务管理','directory','/business','Grid',5)`);
    for (const [index, [key, title]] of businessModules.filter(([key]) => key !== 'settings').entries()) {
      await exec(db, 'INSERT INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order) VALUES (?,?,?,?,?,?,?,?)',
        [business.insertId, title, 'page', `/launchpad-${key}`, `launchpad-${key}`, 'Grid', `launchpad.${key}.read`, index * 10]);
    }
    const menuIcons: Record<string, string> = { statistics: 'Grid', admins: 'User', roles: 'UserFilled', menus: 'Menu', permissions: 'Key', 'operation-logs': 'Document', 'login-logs': 'Document', sessions: 'Monitor', settings: 'Setting', integrations: 'Setting', exceptions: 'Monitor' };
    for (const [index, [key, title]] of modules.entries()) {
      const parent = key === 'statistics' ? null : ['operation-logs', 'login-logs', 'sessions', 'exceptions'].includes(key) ? audit.insertId : root.insertId;
      if (['statistics', 'integrations', 'exceptions'].includes(key)) {
        const seeded = await rows<{id:number;parent_id:number|null;path:string;component:string;kind:string;permission_code:string}>(db,
          'SELECT id,parent_id,path,component,kind,permission_code FROM admin_menus WHERE path=? OR component=?', [`/${key}`, key]);
        if (seeded.length) {
          const menu = seeded[0];
          if (seeded.length !== 1 || menu.path !== `/${key}` || menu.component !== key || menu.kind !== 'page' || menu.permission_code !== `${key}.read`) throw new Error(`预置菜单与内置页面定义冲突：${key}`);
          if (menu.parent_id === null && parent !== null) await exec(db, 'UPDATE admin_menus SET parent_id=? WHERE id=?', [parent, menu.id]);
          continue;
        }
      }
      await exec(db, 'INSERT INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order) VALUES (?,?,?,?,?,?,?,?)',
        [parent, key === 'statistics' ? '数据统计' : title, 'page', `/${key}`, key, menuIcons[key], `${key}.read`, key === 'statistics' ? 0 : (index + 1) * 10]);
    }
  });
}

