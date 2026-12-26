import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { rows, exec } from './db.js';
import { write, roleCodes, assertGrant, assertManageUser } from './access.js';
import { hashPassword } from './password.js';
import { parse, idSchema, usernameSchema, passwordSchema, idsSchema, listSchema, pagination, like } from './validation.js';
import { fail } from './errors.js';

const adminSchema = z.strictObject({ username: usernameSchema, display_name: z.string().trim().min(1).max(50),
  enabled: z.boolean(), role_ids: idsSchema, password: passwordSchema.optional() });

export async function adminRoutes(app: FastifyInstance, db: Pool): Promise<void> {
  app.get('/api/admins', { config: { permission: 'admins.read' } }, async request => {
    const q = parse(listSchema, request.query);
    const values: unknown[] = [like(q.q), like(q.q)];
    let filter = 'WHERE (u.username LIKE ? OR u.display_name LIKE ?)';
    if (q.status === 'enabled' || q.status === 'disabled') { filter += ' AND u.enabled=?'; values.push(q.status === 'enabled'); }
    const items = await rows<{ id: number; [key: string]: unknown }>(db, `SELECT u.id,u.username,u.display_name,u.enabled,u.is_super_admin,u.created_at,u.updated_at FROM admin_users u ${filter} ORDER BY u.id DESC${pagination(q)}`, values);
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_users u ${filter}`, values);
    const assignments = items.length ? await rows<{ user_id: number; role_id: number; name: string }>(db, `SELECT ur.user_id,ur.role_id,r.name FROM admin_user_roles ur JOIN admin_roles r ON r.id=ur.role_id WHERE ur.user_id IN (${items.map(() => '?').join(',')})`, items.map(u => u.id)) : [];
    return { items: items.map(u => ({ ...u, enabled: Boolean(u.enabled), is_super_admin: Boolean(u.is_super_admin), role_ids: assignments.filter(a => a.user_id === u.id).map(a => a.role_id), roles: assignments.filter(a => a.user_id === u.id).map(a => a.name) })), total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.get('/api/roles/options', { config: { permission: 'admins.write' } }, async () => rows(db, 'SELECT id,name,enabled FROM admin_roles ORDER BY id'));
  app.post('/api/admins', { config: { permission: 'admins.write', auditAction: '新增管理员' } }, async request => {
    const body = parse(adminSchema.extend({ password: passwordSchema }), request.body);
    const id = await write(db, request, 'admins.write', '新增管理员', async (connection, actor) => {
      assertGrant(actor, await roleCodes(connection, body.role_ids));
      const result = await exec(connection, 'INSERT INTO admin_users (username,display_name,password_hash,enabled) VALUES (?,?,?,?)',
        [body.username, body.display_name, await hashPassword(body.password), body.enabled]);
      for (const role of body.role_ids) await exec(connection, 'INSERT INTO admin_user_roles (user_id,role_id) VALUES (?,?)', [result.insertId, role]);
      request.audit!.target = `管理员 #${result.insertId}`;
      return result.insertId;
    });
    return { id };
  });
  app.put('/api/admins/:id', { config: { permission: 'admins.write', auditAction: '编辑管理员' } }, async request => {
    const id = parse(z.object({ id: idSchema }), request.params).id;
    const body = parse(adminSchema, request.body);
    await write(db, request, 'admins.write', '编辑管理员', async (connection, actor) => {
      await assertManageUser(connection, actor, id);
      if (actor.id === id && !body.enabled) fail(400, 'admins.self_disable', '不能停用当前登录账号');
      assertGrant(actor, await roleCodes(connection, body.role_ids));
      await exec(connection, 'UPDATE admin_users SET username=?,display_name=?,enabled=? WHERE id=?', [body.username, body.display_name, body.enabled, id]);
      if (body.password) await exec(connection, 'UPDATE admin_users SET password_hash=? WHERE id=?', [await hashPassword(body.password), id]);
      await exec(connection, 'DELETE FROM admin_user_roles WHERE user_id=?', [id]);
      for (const role of body.role_ids) await exec(connection, 'INSERT INTO admin_user_roles (user_id,role_id) VALUES (?,?)', [id, role]);
      if (!body.enabled || body.password) await exec(connection, 'DELETE FROM admin_sessions WHERE user_id=?', [id]);
      request.audit!.target = `管理员 #${id}`;
    });
    return { message: '管理员已更新' };
  });
  app.delete('/api/admins/:id', { config: { permission: 'admins.write', auditAction: '删除管理员' } }, async request => {
    const id = parse(z.object({ id: idSchema }), request.params).id;
    await write(db, request, 'admins.write', '删除管理员', async (connection, actor) => {
      if (actor.id === id) fail(400, 'admins.self_delete', '不能删除当前登录账号');
      await assertManageUser(connection, actor, id);
      await exec(connection, 'DELETE FROM admin_users WHERE id=?', [id]);
      request.audit!.target = `管理员 #${id}`;
    });
    return { message: '管理员已删除' };
  });
}
