import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { rows, exec } from './db.js';
import { write, assertGrant, roleCodes } from './access.js';
import { parse, idSchema, codeSchema, listSchema, pagination, like } from './validation.js';
import { fail } from './errors.js';

const roleSchema = z.strictObject({ name: z.string().trim().min(1).max(50), description: z.string().max(200), enabled: z.boolean(),
  permission_codes: z.array(codeSchema).max(500).refine(v => new Set(v).size === v.length) });
const permissionSchema = z.strictObject({ code: codeSchema, name: z.string().trim().min(1).max(60), module: z.string().trim().min(1).max(40), description: z.string().max(200), enabled: z.boolean() });

export async function rbacRoutes(app: FastifyInstance, db: Pool): Promise<void> {
  app.get('/api/roles', { config: { permission: 'roles.read' } }, async request => {
    const q = parse(listSchema, request.query);
    const values: unknown[] = [like(q.q)];
    let filter = 'WHERE r.name LIKE ?';
    if (['enabled', 'disabled'].includes(q.status)) { filter += ' AND r.enabled=?'; values.push(q.status === 'enabled'); }
    const items = await rows<{ id: number; enabled: number; [key: string]: unknown }>(db, `SELECT r.*,(SELECT COUNT(*) FROM admin_user_roles ur WHERE ur.role_id=r.id) AS member_count FROM admin_roles r ${filter} ORDER BY id DESC${pagination(q)}`, values);
    const grants = await rows<{ role_id: number; permission_code: string }>(db, 'SELECT role_id,permission_code FROM admin_role_permissions');
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_roles r ${filter}`, values);
    return { items: items.map(r => ({ ...r, enabled: Boolean(r.enabled), permission_codes: grants.filter(g => g.role_id === r.id).map(g => g.permission_code) })), total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.get('/api/permissions/options', { config: { permission: 'roles.read' } }, async () => rows(db, 'SELECT code,name,module,enabled FROM admin_permissions ORDER BY module,code'));
  for (const method of ['POST', 'PUT'] as const) {
    app.route({ method, url: method === 'POST' ? '/api/roles' : '/api/roles/:id', config: { permission: 'roles.write', auditAction: method === 'POST' ? '新增角色' : '编辑角色' }, handler: async request => {
      const body = parse(roleSchema, request.body);
      const id = method === 'PUT' ? parse(z.object({ id: idSchema }), request.params).id : undefined;
      const roleId = await write(db, request, 'roles.write', method === 'POST' ? '新增角色' : '编辑角色', async (connection, actor) => {
        if (id) assertGrant(actor, await roleCodes(connection, [id]));
        assertGrant(actor, body.permission_codes);
        if (body.permission_codes.length) {
          const found = await rows(connection, `SELECT code FROM admin_permissions WHERE code IN (${body.permission_codes.map(() => '?').join(',')})`, body.permission_codes);
          if (found.length !== body.permission_codes.length) fail(400, 'permissions.invalid', '所选权限不存在');
        }
        let savedId = id;
        if (id) await exec(connection, 'UPDATE admin_roles SET name=?,description=?,enabled=? WHERE id=?', [body.name, body.description, body.enabled, id]);
        else savedId = (await exec(connection, 'INSERT INTO admin_roles (name,description,enabled) VALUES (?,?,?)', [body.name, body.description, body.enabled])).insertId;
        await exec(connection, 'DELETE FROM admin_role_permissions WHERE role_id=?', [savedId]);
        for (const code of body.permission_codes) await exec(connection, 'INSERT INTO admin_role_permissions (role_id,permission_code) VALUES (?,?)', [savedId, code]);
        request.audit!.target = `角色 #${savedId}`;
        return savedId;
      });
      return { id: roleId };
    } });
  }
  app.delete('/api/roles/:id', { config: { permission: 'roles.write', auditAction: '删除角色' } }, async request => {
    const id = parse(z.object({ id: idSchema }), request.params).id;
    await write(db, request, 'roles.write', '删除角色', async (connection, actor) => {
      assertGrant(actor, await roleCodes(connection, [id]));
      const [count] = await rows<{ total: number }>(connection, 'SELECT COUNT(*) AS total FROM admin_user_roles WHERE role_id=?', [id]);
      if (count.total) fail(409, 'roles.in_use', '角色仍分配给管理员，请先解除关联');
      await exec(connection, 'DELETE FROM admin_roles WHERE id=?', [id]);
      request.audit!.target = `角色 #${id}`;
    });
    return { message: '角色已删除' };
  });

  app.get('/api/permissions', { config: { permission: 'permissions.read' } }, async request => {
    const q = parse(listSchema, request.query);
    const values: unknown[] = [like(q.q), like(q.q), like(q.q)];
    let filter = 'WHERE (code LIKE ? OR name LIKE ? OR module LIKE ?)';
    if (['enabled', 'disabled'].includes(q.status)) { filter += ' AND enabled=?'; values.push(q.status === 'enabled'); }
    const items = await rows<Record<string, unknown>>(db, `SELECT * FROM admin_permissions ${filter} ORDER BY module,code${pagination(q)}`, values);
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_permissions ${filter}`, values);
    return { items: items.map(p => ({ ...p, enabled: Boolean(p.enabled), built_in: Boolean(p.built_in) })), total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.post('/api/permissions', { config: { permission: 'permissions.write', auditAction: '新增权限' } }, async request => {
    const body = parse(permissionSchema, request.body);
    await write(db, request, 'permissions.write', '新增权限', async connection => {
      await exec(connection, 'INSERT INTO admin_permissions (code,name,module,description,enabled) VALUES (?,?,?,?,?)', [body.code, body.name, body.module, body.description, body.enabled]);
      request.audit!.target = body.code;
    });
    return { code: body.code };
  });
  app.put('/api/permissions/:code', { config: { permission: 'permissions.write', auditAction: '编辑权限' } }, async request => {
    const code = parse(z.object({ code: codeSchema }), request.params).code;
    const body = parse(permissionSchema.omit({ code: true }), request.body);
    await write(db, request, 'permissions.write', '编辑权限', async (connection, actor) => {
      assertGrant(actor, [code]);
      const [found] = await rows(connection, 'SELECT code FROM admin_permissions WHERE code=?', [code]);
      if (!found) fail(404, 'permissions.missing', '权限不存在');
      await exec(connection, 'UPDATE admin_permissions SET name=?,module=?,description=?,enabled=? WHERE code=?', [body.name, body.module, body.description, body.enabled, code]);
      request.audit!.target = code;
    });
    return { message: '权限已更新' };
  });
  app.delete('/api/permissions/:code', { config: { permission: 'permissions.write', auditAction: '删除权限' } }, async request => {
    const code = parse(z.object({ code: codeSchema }), request.params).code;
    await write(db, request, 'permissions.write', '删除权限', async (connection, actor) => {
      assertGrant(actor, [code]);
      const [found] = await rows<{ built_in: number }>(connection, 'SELECT built_in FROM admin_permissions WHERE code=?', [code]);
      if (!found) fail(404, 'permissions.missing', '权限不存在');
      if (found.built_in) fail(409, 'permissions.built_in', '系统内置权限不能删除或更改权限码');
      const [usage] = await rows<{ total: number }>(connection, 'SELECT (SELECT COUNT(*) FROM admin_menus WHERE permission_code=?)+(SELECT COUNT(*) FROM admin_role_permissions WHERE permission_code=?) AS total', [code, code]);
      if (usage.total) fail(409, 'permissions.in_use', '权限仍被菜单或角色引用，请先解除关联');
      await exec(connection, 'DELETE FROM admin_permissions WHERE code=?', [code]);
      request.audit!.target = code;
    });
    return { message: '权限已删除' };
  });
}
