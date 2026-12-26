import type { FastifyRequest } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { rows, transaction, type Executor } from './db.js';
import { tokenHash } from './password.js';
import { fail } from './errors.js';

export interface Actor { id: number; username: string; display_name: string; is_super_admin: boolean; session_id: string; permissions: string[] }
declare module 'fastify' {
  interface FastifyRequest { actor: Actor | null; audit: { action: string; target: string } | null }
}

export async function permissionsFor(db: Executor, userId: number): Promise<string[]> {
  const permissions = await rows<{ code: string }>(db, `SELECT DISTINCT p.code FROM admin_permissions p
    JOIN admin_role_permissions rp ON rp.permission_code=p.code JOIN admin_roles r ON r.id=rp.role_id AND r.enabled=1
    JOIN admin_user_roles ur ON ur.role_id=r.id WHERE ur.user_id=? AND p.enabled=1`, [userId]);
  return permissions.map(p => p.code);
}
export async function authenticate(db: Executor, request: FastifyRequest): Promise<Actor> {
  const token = request.cookies.admin_session;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return fail(401, 'auth.required', '请先登录');
  const [user] = await rows<Omit<Actor, 'permissions'>>(db, `SELECT u.id,u.username,u.display_name,u.is_super_admin,s.id AS session_id
    FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>UTC_TIMESTAMP() AND u.enabled=1`, [tokenHash(token)]);
  if (!user) return fail(401, 'auth.expired', '登录已失效，请重新登录');
  return { ...user, is_super_admin: Boolean(user.is_super_admin), permissions: await permissionsFor(db, user.id) };
}
export function authorize(actor: Actor, permission?: string): void {
  if (permission && !actor.is_super_admin && !actor.permissions.includes(permission)) fail(403, 'auth.forbidden', '没有此操作的权限');
}
export function assertGrant(actor: Actor, permissions: string[]): void {
  if (!actor.is_super_admin && permissions.some(p => !actor.permissions.includes(p))) fail(403, 'auth.escalation', '不能分配或维护超出自身权限的授权');
}
export async function roleCodes(db: Executor, roleIds: number[]): Promise<string[]> {
  if (!roleIds.length) return [];
  const marks = roleIds.map(() => '?').join(',');
  const found = await rows<{ id: number }>(db, `SELECT id FROM admin_roles WHERE id IN (${marks})`, roleIds);
  if (found.length !== roleIds.length) fail(400, 'roles.invalid', '所选角色不存在');
  const codes = await rows<{ permission_code: string }>(db, `SELECT DISTINCT permission_code FROM admin_role_permissions WHERE role_id IN (${marks})`, roleIds);
  return codes.map(c => c.permission_code);
}
export async function assertManageUser(db: Executor, actor: Actor, id: number): Promise<void> {
  const [user] = await rows<{ is_super_admin: number }>(db, 'SELECT is_super_admin FROM admin_users WHERE id=?', [id]);
  if (!user) fail(404, 'admins.missing', '管理员不存在');
  if (user.is_super_admin) fail(403, 'admins.protected', '初始化超级管理员由个人中心维护，不能停用或删除');
  const assigned = await rows<{ role_id: number }>(db, 'SELECT role_id FROM admin_user_roles WHERE user_id=?', [id]);
  assertGrant(actor, await roleCodes(db, assigned.map(r => r.role_id)));
}

// 对权限和会话变更串行化：事务内重新验证当前会话，避免授权已撤销但写入仍继续。
export async function write<T>(pool: Pool, request: FastifyRequest, permission: string | undefined, action: string,
  work: (db: Executor, actor: Actor) => Promise<T>): Promise<T> {
  request.audit = { action, target: '' };
  return transaction(pool, async db => {
    await rows(db, 'SELECT id FROM admin_settings WHERE id=1 FOR UPDATE');
    const actor = await authenticate(db, request);
    request.actor = actor;
    authorize(actor, permission);
    return work(db, actor);
  });
}
