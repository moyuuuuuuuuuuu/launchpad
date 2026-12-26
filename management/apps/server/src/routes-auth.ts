import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Config } from './config.js';
import { rows, exec, transaction } from './db.js';
import { write, permissionsFor } from './access.js';
import { hashPassword, verifyPassword, tokenHash } from './password.js';
import { parse, passwordSchema, usernameSchema } from './validation.js';
import { fail } from './errors.js';

export async function authRoutes(app: FastifyInstance, db: Pool, config: Config): Promise<void> {
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  const cookie = { path: '/api', httpOnly: true, sameSite: 'strict' as const, secure: config.COOKIE_SECURE };
  app.post('/api/auth/login', { config: { public: true, rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const body = parse(z.strictObject({ username: usernameSchema, password: z.string().min(1).max(128) }), request.body);
    const token = randomBytes(32).toString('hex');
    const result = await transaction(db, async connection => {
      await rows(connection, 'SELECT id FROM admin_settings WHERE id=1 FOR UPDATE');
      const [policy] = await rows<{session_hours:number}>(connection, 'SELECT session_hours FROM admin_session_settings WHERE id=1');
      if (!policy || !Number.isInteger(policy.session_hours) || policy.session_hours < 1 || policy.session_hours > 72) fail(503, 'auth.policy_missing', '登录有效期尚未正确初始化，请检查基础配置');
      const sessionHours = policy.session_hours;
      const [failed] = await rows<{ total: number }>(connection, `SELECT COUNT(*) AS total FROM admin_login_logs WHERE username=? AND success=0 AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)`, [body.username]);
      const [user] = await rows<{ id: number; enabled: number; password_hash: string }>(connection, 'SELECT id,enabled,password_hash FROM admin_users WHERE username=?', [body.username]);
      const valid = await verifyPassword(body.password, user?.password_hash ?? dummyHash);
      const locked = failed.total >= 10;
      const success = Boolean(valid && user?.enabled && !locked);
      await exec(connection, 'INSERT INTO admin_login_logs (username,success,reason,ip,user_agent) VALUES (?,?,?,?,?)',
        [body.username, success, success ? '登录成功' : locked ? '账号尝试次数过多' : '账号或密码错误，或账号已停用', request.ip, (request.headers['user-agent'] ?? '').slice(0, 300)]);
      if (!success) return { success: false, locked, sessionHours };
      if (user.password_hash.startsWith('scrypt$')) await exec(connection, 'UPDATE admin_users SET password_hash=? WHERE id=?', [await hashPassword(body.password), user.id]);
      await exec(connection, 'DELETE FROM admin_sessions WHERE expires_at<=UTC_TIMESTAMP()');
      await exec(connection, `INSERT INTO admin_sessions (id,token_hash,user_id,ip,user_agent,expires_at) VALUES (?,?,?,?,?,?)`,
        [randomUUID(), tokenHash(token), user.id, request.ip, (request.headers['user-agent'] ?? '').slice(0, 300), new Date(Date.now() + sessionHours * 3600000)]);
      return { success: true, locked: false, sessionHours };
    });
    if (!result.success) fail(result.locked ? 429 : 401, result.locked ? 'auth.throttled' : 'auth.invalid', result.locked ? '尝试次数过多，请15分钟后重试' : '账号或密码错误，或账号已停用');
    reply.setCookie('admin_session', token, { ...cookie, maxAge: result.sessionHours * 3600 });
    return { message: '登录成功' };
  });

  app.get('/api/auth/me', async request => {
    const actor = request.actor!;
    return { ...actor, permissions: actor.is_super_admin ? ['*'] : actor.permissions };
  });
  app.post('/api/auth/logout', { config: { auditAction: '退出登录' } }, async (request, reply) => {
    await write(db, request, undefined, '退出登录', async connection => {
      await exec(connection, 'DELETE FROM admin_sessions WHERE id=?', [request.actor!.session_id]);
    });
    reply.clearCookie('admin_session', cookie);
    return { message: '已退出登录' };
  });
  app.put('/api/auth/profile', { config: { auditAction: '修改个人资料' } }, async request => {
    const body = parse(z.strictObject({ display_name: z.string().trim().min(1).max(50) }), request.body);
    await write(db, request, undefined, '修改个人资料', async (connection, actor) => {
      await exec(connection, 'UPDATE admin_users SET display_name=? WHERE id=?', [body.display_name, actor.id]);
      request.audit!.target = `管理员 #${actor.id}`;
    });
    return { message: '个人资料已更新' };
  });
  app.post('/api/auth/password', { config: { auditAction: '修改本人密码', rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const body = parse(z.strictObject({ current_password: z.string().min(1).max(128), new_password: passwordSchema }), request.body);
    await write(db, request, undefined, '修改本人密码', async (connection, actor) => {
      const [user] = await rows<{ password_hash: string }>(connection, 'SELECT password_hash FROM admin_users WHERE id=?', [actor.id]);
      if (!(await verifyPassword(body.current_password, user.password_hash))) fail(400, 'auth.password_mismatch', '当前密码不正确');
      if (body.current_password === body.new_password) fail(400, 'auth.password_unchanged', '新密码不能与当前密码相同');
      await exec(connection, 'UPDATE admin_users SET password_hash=? WHERE id=?', [await hashPassword(body.new_password), actor.id]);
      await exec(connection, 'DELETE FROM admin_sessions WHERE user_id=?', [actor.id]);
      request.audit!.target = `管理员 #${actor.id}，撤销所有登录会话`;
    });
    reply.clearCookie('admin_session', cookie);
    return { message: '密码已修改，请重新登录' };
  });
}
