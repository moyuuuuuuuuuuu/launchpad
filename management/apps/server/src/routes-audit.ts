import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { rows, exec } from './db.js';
import { write, assertManageUser } from './access.js';
import { parse, listSchema, pagination, like } from './validation.js';
import { fail } from './errors.js';

export async function auditRoutes(app: FastifyInstance, db: Pool): Promise<void> {
  for (const kind of ['operation', 'login'] as const) {
    const path = `${kind}-logs`;
    app.get(`/api/${path}`, { config: { permission: `${path}.read` } }, async request => {
      const q = parse(listSchema, request.query);
      const values: unknown[] = [like(q.q), like(q.q), like(q.q)];
      let filter = `WHERE (username LIKE ? OR ${kind === 'operation' ? 'action' : 'reason'} LIKE ? OR ip LIKE ?)`;
      if (['success', 'failure'].includes(q.status)) {
        filter += kind === 'operation' ? ' AND status_code ' + (q.status === 'success' ? '<400' : '>=400') : ' AND success=?';
        if (kind === 'login') values.push(q.status === 'success');
      }
      if (q.dateFrom && q.dateTo && q.dateFrom > q.dateTo) fail(400, 'logs.date_range', '开始日期不能晚于结束日期');
      const boundary = (day: string, nextDay = false) => new Date(Date.parse(`${day}T00:00:00Z`) + q.tzOffset * 60000 + (nextDay ? 86400000 : 0));
      if (q.dateFrom) { filter += ' AND created_at>=?'; values.push(boundary(q.dateFrom)); }
      if (q.dateTo) { filter += ' AND created_at<?'; values.push(boundary(q.dateTo, true)); }
      const table = `admin_${kind}_logs`;
      const items = await rows<Record<string, unknown>>(db, `SELECT * FROM ${table} ${filter} ORDER BY id DESC${pagination(q)}`, values);
      const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM ${table} ${filter}`, values);
      return { items: items.map(i => kind === 'login' ? { ...i, success: Boolean(i.success) } : i), total: count.total, page: q.page, pageSize: q.pageSize };
    });
  }
  app.get('/api/sessions', { config: { permission: 'sessions.read' } }, async request => {
    const q = parse(listSchema, request.query);
    const filter = 'WHERE s.expires_at>UTC_TIMESTAMP() AND u.enabled=1 AND (u.username LIKE ? OR s.ip LIKE ?)';
    const values = [like(q.q), like(q.q)];
    const items = await rows<{ id: string; [key: string]: unknown }>(db, `SELECT s.id,s.user_id,u.username,u.display_name,s.ip,s.user_agent,s.created_at,s.last_seen_at,s.expires_at FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id ${filter} ORDER BY s.created_at DESC${pagination(q)}`, values);
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id ${filter}`, values);
    return { items: items.map(i => ({ ...i, is_current: i.id === request.actor!.session_id })), total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.delete('/api/sessions/:id', { config: { permission: 'sessions.write', auditAction: '撤销在线会话' } }, async request => {
    const id = parse(z.object({ id: z.uuid() }), request.params).id;
    const self = await write(db, request, 'sessions.write', '撤销在线会话', async (connection, actor) => {
      const [session] = await rows<{ user_id: number }>(connection, 'SELECT user_id FROM admin_sessions WHERE id=?', [id]);
      if (!session) fail(404, 'sessions.missing', '会话已失效或不存在');
      if (!actor.is_super_admin) await assertManageUser(connection, actor, session.user_id);
      await exec(connection, 'DELETE FROM admin_sessions WHERE id=?', [id]);
      request.audit!.target = `管理员 #${session.user_id}，会话 ${id}`;
      return id === actor.session_id;
    });
    return { self, message: '会话已撤销' };
  });
}
