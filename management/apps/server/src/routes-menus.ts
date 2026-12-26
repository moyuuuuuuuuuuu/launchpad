import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { rows, exec, type Executor } from './db.js';
import { write, type Actor } from './access.js';
import { components, icons } from './foundation.js';
import { parse, idSchema, codeSchema } from './validation.js';
import { fail } from './errors.js';

interface MenuRow { id: number; parent_id: number | null; title: string; kind: string; path: string; component: string; icon: string; permission_code: string | null; sort_order: number; enabled: boolean }
const schema = z.strictObject({ parent_id: idSchema.nullable(), title: z.string().trim().min(1).max(50), kind: z.enum(['directory', 'page']),
  path: z.string().regex(/^\/[a-z][a-z0-9/-]*$/).max(120), component: z.string().max(80), icon: z.enum(icons as [string, ...string[]]),
  permission_code: codeSchema.nullable(), sort_order: z.number().int().min(0).max(99999), enabled: z.boolean() });
async function allMenus(db: Executor): Promise<MenuRow[]> { return (await rows<MenuRow>(db, 'SELECT * FROM admin_menus ORDER BY sort_order,id')).map(m => ({ ...m, enabled: Boolean(m.enabled) })); }
export function visibleMenus(menus: MenuRow[], actor: Actor): MenuRow[] {
  const walk = (parent: number | null, depth: number): MenuRow[] => {
    if (depth > 12) return [];
    const result: MenuRow[] = [];
    for (const menu of menus.filter(m => m.parent_id === parent && m.enabled)) {
      if (menu.permission_code && !actor.is_super_admin && !actor.permissions.includes(menu.permission_code)) continue;
      if (menu.kind === 'directory') { const children = walk(menu.id, depth + 1); if (children.length) result.push(menu, ...children); }
      else result.push(menu);
    }
    return result;
  };
  return walk(null, 0);
}

export async function menuRoutes(app: FastifyInstance, db: Pool): Promise<void> {
  app.get('/api/navigation', async request => visibleMenus(await allMenus(db), request.actor!));
  app.get('/api/menus', { config: { permission: 'menus.read' } }, async () => ({ items: await allMenus(db), components, icons }));
  for (const method of ['POST', 'PUT'] as const) {
    app.route({ method, url: method === 'POST' ? '/api/menus' : '/api/menus/:id', config: { permission: 'menus.write', auditAction: method === 'POST' ? '新增菜单' : '编辑菜单' }, handler: async request => {
      const body = parse(schema, request.body);
      const id = method === 'PUT' ? parse(z.object({ id: idSchema }), request.params).id : undefined;
      const savedId = await write(db, request, 'menus.write', method === 'POST' ? '新增菜单' : '编辑菜单', async connection => {
        if (['/login', '/profile', '/403', '/404', '/api', '/assets'].some(p => body.path === p || body.path.startsWith(`${p}/`))) fail(400, 'menus.reserved', '此路径为系统保留路径');
        if (body.path.endsWith('/') || body.path.includes('//')) fail(400, 'menus.path', '路径不能以斜杠结尾或包含连续斜杠');
        if (body.kind === 'page') {
          const component = components[body.component];
          if (!component || body.permission_code !== component.permission) fail(400, 'menus.component', '请选择已注册页面，并使用该页面对应的访问权限');
        } else if (body.component !== '' || body.permission_code !== null) fail(400, 'menus.directory', '目录不绑定页面组件或权限，由子页面权限决定是否显示');
        const menus = await allMenus(connection);
        if (id && !menus.some(m => m.id === id)) fail(404, 'menus.missing', '菜单不存在');
        if (id && body.kind === 'page' && menus.some(m => m.parent_id === id)) fail(409, 'menus.has_children', '有子菜单的目录不能改为页面');
        let current = body.parent_id;
        const visited = new Set<number>(id ? [id] : []);
        for (let depth = 0; current !== null; depth++) {
          if (visited.has(current) || depth > 8) fail(400, 'menus.cycle', '菜单不能形成循环，层级不能超过9层');
          visited.add(current);
          const parent = menus.find(m => m.id === current);
          if (!parent || parent.kind !== 'directory') fail(400, 'menus.parent', '上级菜单必须是有效目录');
          current = parent.parent_id;
        }
        // 移动目录还会改变整棵子树深度，不能仅验证新上级的祖先链。
        const proposed = new Map(menus.filter(menu => menu.id !== id).map(menu => [menu.id, menu]));
        proposed.set(id ?? 0, { ...body, id: id ?? 0 });
        for (const menu of proposed.values()) {
          let node: MenuRow | undefined = menu; const seen = new Set<number>(); let depth = 0;
          while (node) {
            if (seen.has(node.id) || ++depth > 9) fail(400, 'menus.depth', '调整后菜单会形成循环或超过9层');
            seen.add(node.id); node = node.parent_id === null ? undefined : proposed.get(node.parent_id);
          }
        }
        const values = [body.parent_id, body.title, body.kind, body.path, body.component, body.icon, body.permission_code, body.sort_order, body.enabled];
        let resultId = id;
        if (id) await exec(connection, `UPDATE admin_menus SET parent_id=?,title=?,kind=?,path=?,component=?,icon=?,permission_code=?,sort_order=?,enabled=? WHERE id=?`, [...values, id]);
        else resultId = (await exec(connection, 'INSERT INTO admin_menus (parent_id,title,kind,path,component,icon,permission_code,sort_order,enabled) VALUES (?,?,?,?,?,?,?,?,?)', values)).insertId;
        request.audit!.target = `菜单 #${resultId}`;
        return resultId;
      });
      return { id: savedId };
    } });
  }
  app.delete('/api/menus/:id', { config: { permission: 'menus.write', auditAction: '删除菜单' } }, async request => {
    const id = parse(z.object({ id: idSchema }), request.params).id;
    await write(db, request, 'menus.write', '删除菜单', async connection => {
      const [children] = await rows<{ total: number }>(connection, 'SELECT COUNT(*) AS total FROM admin_menus WHERE parent_id=?', [id]);
      if (children.total) fail(409, 'menus.has_children', '请先删除子菜单');
      const result = await exec(connection, 'DELETE FROM admin_menus WHERE id=?', [id]);
      if (!result.affectedRows) fail(404, 'menus.missing', '菜单不存在');
      request.audit!.target = `菜单 #${id}`;
    });
    return { message: '菜单已删除' };
  });
}
