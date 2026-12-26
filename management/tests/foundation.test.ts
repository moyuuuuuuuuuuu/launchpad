import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { createDb, migrate, rows, exec } from '../apps/server/src/db.js';
import { initialize } from '../apps/server/src/foundation.js';
import { createApp } from '../apps/server/src/app.js';
import { testConfig } from './helpers.js';

const config = testConfig();
const db = createDb(config);
let app: FastifyInstance;
let root = '';
let reader = '';
let delegated = '';
let readerId = 0;
let roleId = 0;
const readerPassword = 'Test-Reader-Password-813!';
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, cookie = root) {
  return app.inject({ method, url, headers: { 'content-type': 'application/json', 'x-admin-request': '1', cookie }, payload: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
}
async function login(username: string, password: string) {
  const response = await call('POST', '/api/auth/login', { username, password }, '');
  assert.equal(response.statusCode, 200, response.body);
  const setCookie = response.headers['set-cookie'];
  const value = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  assert.match(value, /HttpOnly/); assert.match(value, /SameSite=Strict/);
  return value.split(';')[0];
}
async function createRole(name: string, codes: string[]) {
  const response = await call('POST', '/api/roles', { name, description: '隔离测试角色', enabled: true, permission_codes: codes });
  assert.equal(response.statusCode, 200, response.body); return response.json().data.id as number;
}
async function createAdmin(username: string, role: number) {
  const response = await call('POST', '/api/admins', { username, display_name: `验收 ${username}`, password: readerPassword, role_ids: [role], enabled: true });
  assert.equal(response.statusCode, 200, response.body); return response.json().data.id as number;
}
before(async () => {
  // Rebuild only this guarded disposable database's admin tables, including migration history.
  // A row reset after migrate hides menu seeds inserted by migrations 002/003/004.
  const connection = await db.getConnection();
  try {
    const tables = await rows<{ name: string }>(connection, "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE' AND LEFT(TABLE_NAME,6)='admin_'", [config.DB_NAME]);
    await connection.query('SET FOREIGN_KEY_CHECKS=0');
    for (const { name } of tables) {
      assert.match(name, /^admin_[a-z0-9_]+$/);
      await connection.query(`DROP TABLE \`${name}\``);
    }
  } finally { await connection.query('SET FOREIGN_KEY_CHECKS=1'); connection.release(); }
  await migrate(db);
  const seeds = await rows<{component:string}>(db,"SELECT component FROM admin_menus WHERE kind='page' ORDER BY component");
  assert.deepEqual(seeds.map(row=>row.component),['exceptions','integrations','statistics']);
  // A conflicting seed must abort and roll back the bootstrap user/directories, not be ignored.
  await exec(db,"UPDATE admin_menus SET permission_code='statistics.read' WHERE component='integrations'");
  await assert.rejects(initialize(db,config),/预置菜单与内置页面定义冲突：integrations/);
  const [rolledBack]=await rows<{total:number}>(db,'SELECT COUNT(*) total FROM admin_users');assert.equal(rolledBack.total,0);
  const [seedCount]=await rows<{total:number}>(db,'SELECT COUNT(*) total FROM admin_menus');assert.equal(seedCount.total,3);
  await exec(db,"UPDATE admin_menus SET permission_code='integrations.read' WHERE component='integrations'");
  await initialize(db, { ...config, SESSION_HOURS: 6 });
  const [pages]=await rows<{total:number}>(db,"SELECT COUNT(*) total FROM admin_menus WHERE kind='page'");assert.equal(pages.total,17);
  app = await createApp(db, config, { logger: false, serveWeb: true }); await app.ready();
});
after(async () => { await app?.close(); await db.end(); });

describe('通用后台真实 MySQL 集成', { concurrency: false }, () => {
  it('全新库完整迁移后初始化复用三项预置菜单，17页完整且归属正确', async () => {
    const menus=await rows<{component:string;parent:string|null}>(db,"SELECT m.component,p.path AS parent FROM admin_menus m LEFT JOIN admin_menus p ON p.id=m.parent_id WHERE m.component IN ('statistics','integrations','exceptions') ORDER BY m.component");
    assert.deepEqual(menus,[{component:'exceptions',parent:'/audit'},{component:'integrations',parent:'/system'},{component:'statistics',parent:null}]);
    const migrationFiles=(await readdir(new URL('../apps/server/migrations/',import.meta.url))).filter(name=>name.endsWith('.sql')).sort();
    const migrations=await rows<{name:string}>(db,'SELECT name FROM admin_schema_migrations ORDER BY name');assert.deepEqual(migrations.map(row=>row.name),migrationFiles);
    const [admins]=await rows<{total:number}>(db,'SELECT COUNT(*) total FROM admin_users');assert.equal(admins.total,1);
  });
  it('未登录接口拒绝访问，写请求拒绝跨站形式，缺失API不返回页面', async () => {
    for (const path of ['admins', 'roles', 'menus', 'permissions', 'operation-logs', 'login-logs', 'sessions', 'settings', 'integrations']) assert.equal((await call('GET', `/api/${path}`, undefined, '')).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: config.ADMIN_PASSWORD } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'GET', url: '/.env' })).statusCode, 404);
    for (const url of ['/api%2fadmins', '/%61pi/admins', '/api/../api/admins']) assert.notEqual((await call('GET', url, undefined, '')).statusCode, 200);
    const publicInfo = await call('GET', '/api/public/settings', undefined, ''); assert.deepEqual(Object.keys(publicInfo.json().data).sort(), ['admin_title', 'logo_data', 'site_name']);
  });
  it('登录签发HttpOnly会话，数据库和响应不暴露原始凭证', async () => {
    const failed = await call('POST', '/api/auth/login', { username: 'admin', password: 'wrong-credential' }, ''); assert.equal(failed.statusCode, 401);
    root = await login(config.ADMIN_USERNAME, config.ADMIN_PASSWORD!);
    const me = await call('GET', '/api/auth/me'); assert.equal(me.statusCode, 200); assert.deepEqual(me.json().data.permissions, ['*']);
    const [session] = await rows<{ token_hash: string }>(db, 'SELECT token_hash FROM admin_sessions LIMIT 1');
    assert.notEqual(session.token_hash, root.split('=')[1]); assert.equal(session.token_hash.length, 64);
    assert.equal((await call('GET', '/api/not-an-endpoint')).statusCode, 404);
    assert.match((await call('GET', '/admins')).headers['content-type'] ?? '', /text\/html/);
  });
  it('初始化幂等，不覆盖已有账号、设置或用户调整的菜单', async () => {
    await exec(db, "UPDATE admin_settings SET site_name='幂等验收' WHERE id=1");
    const [countBefore] = await rows<{ total: number }>(db, 'SELECT COUNT(*) AS total FROM admin_menus');
    await initialize(db, { ...config, ADMIN_PASSWORD: 'different-password-never-applied' });
    const [countAfter] = await rows<{ total: number }>(db, 'SELECT COUNT(*) AS total FROM admin_menus'); assert.equal(countAfter.total, countBefore.total);
    assert.equal((await call('GET', '/api/settings')).json().data.site_name, '幂等验收');
    const valid = await login(config.ADMIN_USERNAME, config.ADMIN_PASSWORD!); await call('POST', '/api/auth/logout', {}, valid);
  });
  it('登录有效期首次继承部署值，重启不覆盖；已用后台升级时也能导入', async () => {
    assert.equal((await call('GET','/api/settings/session')).statusCode,200);
    assert.equal((await call('GET','/api/settings/session')).json().data.session_hours,6);
    await initialize(db,{...config,SESSION_HOURS:12});
    assert.equal((await call('GET','/api/settings/session')).json().data.session_hours,6);
    await exec(db,'DELETE FROM admin_session_settings WHERE id=1');
    await initialize(db,{...config,SESSION_HOURS:5});
    assert.equal((await call('GET','/api/settings/session')).json().data.session_hours,5);
    assert.equal((await call('GET','/api/auth/me')).json().data.username,config.ADMIN_USERNAME);
    assert.equal((await call('PUT','/api/settings/session',{session_hours:6})).statusCode,200);
    const publicInfo=(await call('GET','/api/public/settings',undefined,'')).json().data;
    assert.deepEqual(Object.keys(publicInfo).sort(),['admin_title','logo_data','site_name']);
  });
  it('保存登录有效期后新登录的Cookie与数据库到期一致，已有会话不延长或缩短', async () => {
    const current=(await call('GET','/api/auth/me')).json().data;
    const [original]=await rows<{expires_at:string}>(db,'SELECT expires_at FROM admin_sessions WHERE id=?',[current.session_id]);
    const credentials:string[]=[];
    try {
      for(const [hours,ip] of [[3,'127.0.0.77'],[1,'127.0.0.78']] as const){
        const updated=await call('PUT','/api/settings/session',{session_hours:hours});assert.equal(updated.statusCode,200,updated.body);
        const started=Date.now();
        const login=await app.inject({method:'POST',url:'/api/auth/login',remoteAddress:ip,headers:{'content-type':'application/json','x-admin-request':'1'},payload:{username:config.ADMIN_USERNAME,password:config.ADMIN_PASSWORD}});
        const completed=Date.now();
        assert.equal(login.statusCode,200,login.body);const header=String(login.headers['set-cookie']);assert.match(header,new RegExp(`Max-Age=${hours*3600}(?:;|$)`));
        const credential=header.split(';')[0];credentials.push(credential);
        const me=(await call('GET','/api/auth/me',undefined,credential)).json().data;
        const [expires]=await rows<{expires:number}>(db,'SELECT UNIX_TIMESTAMP(expires_at)*1000 expires FROM admin_sessions WHERE id=?',[me.session_id]);
        // The stored DATETIME has whole-second precision; bound it by the real request window.
        assert.ok(Number(expires.expires)>=started+hours*3600000-1000&&Number(expires.expires)<=completed+hours*3600000+1000);
      }
      const [unchanged]=await rows<{expires_at:string}>(db,'SELECT expires_at FROM admin_sessions WHERE id=?',[current.session_id]);assert.equal(unchanged.expires_at,original.expires_at);
      assert.equal((await call('GET','/api/auth/me',undefined,credentials[0])).statusCode,200);
      const audit=await rows(db,"SELECT target FROM admin_operation_logs WHERE action='更新登录有效期' AND status_code=200");assert.ok(audit.length>=3);
    }finally{await call('PUT','/api/settings/session',{session_hours:6});for(const credential of credentials)await call('POST','/api/auth/logout',{},credential);}
  });
  it('登录有效期配置校验范围和权限，拒绝未登录及只读账号写入', async () => {
    assert.equal((await call('GET','/api/settings/session',undefined,'')).statusCode,401);
    assert.equal((await call('PUT','/api/settings/session',{session_hours:1},'')).statusCode,401);
    for(const value of [0,73,1.5,'6',null])assert.equal((await call('PUT','/api/settings/session',{session_hours:value})).statusCode,400);
    assert.equal((await call('PUT','/api/settings/session',{session_hours:6,DB_PASSWORD:'unexpected'})).statusCode,400);
    const role=await createRole('登录设置只读',['settings.read']);await createAdmin('session_reader',role);
    const login=await app.inject({method:'POST',url:'/api/auth/login',remoteAddress:'127.0.0.79',headers:{'content-type':'application/json','x-admin-request':'1'},payload:{username:'session_reader',password:readerPassword}});assert.equal(login.statusCode,200);
    const readonly=String(login.headers['set-cookie']).split(';')[0];
    try{assert.equal((await call('GET','/api/settings/session',undefined,readonly)).json().data.session_hours,6);assert.equal((await call('PUT','/api/settings/session',{session_hours:12},readonly)).statusCode,403);}finally{await call('POST','/api/auth/logout',{},readonly);}
    assert.equal((await call('GET','/api/settings/session')).json().data.session_hours,6);
  });
  it('管理员和角色增改查，普通账号只能访问已授权接口', async () => {
    roleId = await createRole('验收只读角色', ['admins.read']); readerId = await createAdmin('accept_reader', roleId); reader = await login('accept_reader', readerPassword);
    const list = await call('GET', '/api/admins', undefined, reader); assert.equal(list.statusCode, 200); assert.equal(list.json().data.items.find((i: { id: number }) => i.id === readerId).role_ids[0], roleId);
    assert.equal((await call('GET', '/api/roles', undefined, reader)).statusCode, 403);
    assert.equal((await call('POST', '/api/admins', { username: 'evil', password: readerPassword }, reader)).statusCode, 403);
    const nav = (await call('GET', '/api/navigation', undefined, reader)).json().data;
    assert.deepEqual(nav.filter((m: { kind: string }) => m.kind === 'page').map((m: { component: string }) => m.component), ['admins']);
    assert.equal((await call('GET', '/api/admins?q=%27%20OR%201%3D1%20--')).json().data.total, 0);
  });
  it('角色授权、停用与权限停用对已有会话立即生效', async () => {
    let response = await call('PUT', `/api/roles/${roleId}`, { name: '验收只读角色', description: '', enabled: true, permission_codes: ['admins.read', 'permissions.read'] }); assert.equal(response.statusCode, 200);
    assert.equal((await call('GET', '/api/permissions', undefined, reader)).statusCode, 200);
    response = await call('PUT', '/api/permissions/permissions.read', { name: '查看权限管理', module: '权限管理', description: '', enabled: false }); assert.equal(response.statusCode, 200);
    assert.equal((await call('GET', '/api/permissions', undefined, reader)).statusCode, 403);
    await call('PUT', '/api/permissions/permissions.read', { name: '查看权限管理', module: '权限管理', description: '', enabled: true });
    await call('PUT', `/api/roles/${roleId}`, { name: '验收只读角色', description: '', enabled: false, permission_codes: ['admins.read'] });
    assert.equal((await call('GET', '/api/admins', undefined, reader)).statusCode, 403);
    await call('PUT', `/api/roles/${roleId}`, { name: '验收只读角色', description: '', enabled: true, permission_codes: ['admins.read'] });
  });
  it('超级管理员保护、重复账号与权限引用保护', async () => {
    const [rootUser] = await rows<{ id: number }>(db, 'SELECT id FROM admin_users WHERE is_super_admin=1');
    assert.equal((await call('DELETE', `/api/admins/${rootUser.id}`)).statusCode, 400);
    assert.equal((await call('PUT', `/api/admins/${rootUser.id}`, { username: 'admin', display_name: 'x', role_ids: [], enabled: false })).statusCode, 403);
    assert.equal((await call('DELETE', '/api/permissions/admins.read')).statusCode, 409);
    assert.equal((await call('DELETE', `/api/roles/${roleId}`)).statusCode, 409);
    assert.equal((await call('POST', '/api/admins', { username: 'accept_reader', display_name: '重复', enabled: true, role_ids: [], password: readerPassword })).statusCode, 409);
    assert.equal((await call('POST', '/api/admins', { username: 'accept_escalation', display_name: '越权', enabled: true, role_ids: [], password: readerPassword, is_super_admin: true })).statusCode, 400);
  });
  it('委派管理员不能创建更高权限角色、修改高权限账号或撤销超管会话', async () => {
    const codes = ['admins.read', 'admins.write', 'roles.read', 'roles.write', 'permissions.read', 'permissions.write', 'sessions.read', 'sessions.write'];
    const delegatedRole = await createRole('验收委派角色', codes); await createAdmin('accept_delegate', delegatedRole); delegated = await login('accept_delegate', readerPassword);
    assert.equal((await call('POST', '/api/roles', { name: '越权角色', description: '', enabled: true, permission_codes: ['menus.write'] }, delegated)).statusCode, 403);
    assert.equal((await call('PUT', '/api/permissions/menus.write', { name: '越权编辑', module: '菜单', description: '', enabled: true }, delegated)).statusCode, 403);
    const [session] = await rows<{ id: string }>(db, 'SELECT s.id FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE u.is_super_admin=1 LIMIT 1');
    assert.equal((await call('DELETE', `/api/sessions/${session.id}`, {}, delegated)).statusCode, 403);
    const highRole = await createRole('验收高级角色', ['menus.read']); const highId = await createAdmin('accept_higher', highRole);
    assert.equal((await call('DELETE', `/api/admins/${highId}`, {}, delegated)).statusCode, 403);
  });
  it('自定义权限增改删，内置权限码保持稳定', async () => {
    assert.equal((await call('POST', '/api/permissions', { code: 'articles.read', name: '查看文章', module: '文章', description: '', enabled: true })).statusCode, 200);
    assert.equal((await call('PUT', '/api/permissions/articles.read', { name: '浏览文章', module: '内容', description: '', enabled: true })).statusCode, 200);
    assert.equal((await call('DELETE', '/api/permissions/articles.read')).statusCode, 200);
    assert.equal((await call('PUT', '/api/permissions/admins.read', { code: 'changed.read', name: '查看', module: '账号', description: '', enabled: true })).statusCode, 400);
  });
  it('菜单增改删、循环检测和组件白名单', async () => {
    const initial = (await call('GET', '/api/menus')).json().data.items;
    const base = { parent_id: null, title: '验收目录', kind: 'directory', path: '/acceptance-dir', component: '', icon: 'FolderOpened', permission_code: null, sort_order: 90, enabled: true };
    const created = await call('POST', '/api/menus', base); assert.equal(created.statusCode, 200, created.body); const id = created.json().data.id;
    assert.equal((await call('PUT', `/api/menus/${id}`, { ...base, parent_id: id })).statusCode, 400);
    const child = { ...base, parent_id: id, title: '验收页面', kind: 'page', path: '/acceptance-page', component: 'admins', permission_code: 'admins.read' };
    const result = await call('POST', '/api/menus', child); assert.equal(result.statusCode, 200, result.body); const childId = result.json().data.id;
    assert.equal((await call('DELETE', `/api/menus/${id}`)).statusCode, 409);
    assert.equal((await call('POST', '/api/menus', { ...child, path: '/unknown-component', component: 'https://example.com/a.js' })).statusCode, 400);
    assert.equal((await call('POST', '/api/menus', { ...child, path: '/wrong-permission', permission_code: 'settings.read' })).statusCode, 400);
    assert.equal((await call('POST', '/api/menus', { ...base, path: '/login' })).statusCode, 400);
    const directory2 = await call('POST', '/api/menus', { ...base, parent_id: id, path: '/nested-dir' }); const nestedId = directory2.json().data.id;
    assert.equal((await call('PUT', `/api/menus/${id}`, { ...base, parent_id: nestedId })).statusCode, 400);
    await call('DELETE', `/api/menus/${nestedId}`); await call('DELETE', `/api/menus/${childId}`); await call('DELETE', `/api/menus/${id}`);
    const deep: number[] = [];
    for (let level = 0; level < 9; level++) { const node = await call('POST', '/api/menus', { ...base, title: `层级验收${level}`, parent_id: deep.at(-1) ?? null, path: `/depth-${level}` }); assert.equal(node.statusCode, 200, node.body); deep.push(node.json().data.id); }
    const outer = await call('POST', '/api/menus', { ...base, path: '/depth-outer' }); const outerId = outer.json().data.id;
    assert.equal((await call('PUT', `/api/menus/${deep[0]}`, { ...base, parent_id: outerId, path: '/depth-0' })).statusCode, 400);
    for (const node of deep.reverse()) await call('DELETE', `/api/menus/${node}`);
    await call('DELETE', `/api/menus/${outerId}`);
    assert.equal((await call('GET', '/api/menus')).json().data.items.length, initial.length);
  });
  it('基础设置保存、公开品牌信息和Logo格式校验', async () => {
    const settings = { site_name: 'Admin Studio', admin_title: '管理后台', logo_data: '' };
    assert.equal((await call('PUT', '/api/settings', { ...settings, logo_data: 'data:image/svg+xml;base64,PHN2Zz4=' })).statusCode, 400);
    assert.equal((await call('PUT', '/api/settings', { ...settings, logo_data: 'data:image/png;base64,YWJj' })).statusCode, 400);
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR3cAAAAASUVORK5CYII=';
    assert.equal((await call('PUT', '/api/settings', { ...settings, logo_data: png })).statusCode, 200);
    assert.equal((await call('GET', '/api/public/settings', undefined, '')).json().data.logo_data, png);
    assert.equal((await call('PUT', '/api/settings', settings)).statusCode, 200);
  });
  it('撤销会话、停用账号和重置密码撤销已有凭证', async () => {
    let current = (await call('GET', '/api/auth/me', undefined, reader)).json().data;
    assert.equal((await call('DELETE', `/api/sessions/${current.session_id}`)).statusCode, 200);
    assert.equal((await call('GET', '/api/auth/me', undefined, reader)).statusCode, 401);
    reader = await login('accept_reader', readerPassword);
    await call('PUT', `/api/admins/${readerId}`, { username: 'accept_reader', display_name: '验收只读账号', enabled: false, role_ids: [roleId] });
    assert.equal((await call('GET', '/api/auth/me', undefined, reader)).statusCode, 401);
    await call('PUT', `/api/admins/${readerId}`, { username: 'accept_reader', display_name: '验收只读账号', enabled: true, role_ids: [roleId] });
    reader = await login('accept_reader', readerPassword);
    await call('PUT', `/api/admins/${readerId}`, { username: 'accept_reader', display_name: '验收只读账号', enabled: true, role_ids: [roleId], password: 'Test-Reader-New-Password-814!' });
    assert.equal((await call('GET', '/api/auth/me', undefined, reader)).statusCode, 401);
    reader = await login('accept_reader', 'Test-Reader-New-Password-814!');
    assert.equal((await call('POST', '/api/auth/password', { current_password: 'wrong', new_password: readerPassword }, reader)).statusCode, 400);
    const changed = await call('POST', '/api/auth/password', { current_password: 'Test-Reader-New-Password-814!', new_password: readerPassword }, reader); assert.equal(changed.statusCode, 200);
    assert.equal((await call('GET', '/api/auth/me', undefined, reader)).statusCode, 401);
    reader = await login('accept_reader', readerPassword);
    current = (await call('GET', '/api/auth/me', undefined, reader)).json().data;
    await exec(db, 'UPDATE admin_sessions SET expires_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 SECOND) WHERE id=?', [current.session_id]);
    assert.equal((await call('GET', '/api/auth/me', undefined, reader)).statusCode, 401);
    assert.equal((await call('GET', '/api/sessions')).json().data.items.some((i: { id: string }) => i.id === current.session_id), false);
  });
  it('登录与操作日志保存成功/失败，过滤有效，不包含密码、Cookie或会话凭证', async () => {
    const logins = await call('GET', '/api/login-logs?status=failure'); assert.ok(logins.json().data.total > 0); assert.ok(logins.json().data.items.every((i: { success: boolean }) => !i.success));
    const operations = await call('GET', '/api/operation-logs?status=failure'); assert.ok(operations.json().data.total > 0); assert.ok(operations.json().data.items.every((i: { status_code: number }) => i.status_code >= 400));
    const serialized = JSON.stringify(await rows(db, 'SELECT * FROM admin_operation_logs')) + JSON.stringify(await rows(db, 'SELECT * FROM admin_login_logs'));
    for (const secret of [config.ADMIN_PASSWORD!, readerPassword, root.split('=')[1], 'Test-Reader-New-Password-814!']) assert.ok(!serialized.includes(secret));
    assert.ok(!serialized.includes('password_hash')); assert.ok(!serialized.includes('token_hash'));
    const info = await rows<{ TABLE_COMMENT: string }>(db, "SELECT TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND LEFT(TABLE_NAME,6)='admin_'", [config.DB_NAME]); assert.ok(info.every(t => t.TABLE_COMMENT));
  });
  it('登录账号限流达到阈值后返回429', async () => {
    let response;
    for (let i = 0; i < 12; i++) response = await app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '127.0.0.88', headers: { 'content-type': 'application/json', 'x-admin-request': '1' }, payload: { username: 'not_exists_user', password: 'invalid-password' } });
    assert.equal(response!.statusCode, 429);
  });
  it('日志日期按浏览器时区计算边界，参数上限有效，字段注释完整', async () => {
    for (const time of ['2026-01-01 15:59:59', '2026-01-01 16:00:00', '2026-01-02 15:59:59', '2026-01-02 16:00:00']) await exec(db, 'INSERT INTO admin_login_logs (username,success,reason,ip,user_agent,created_at) VALUES (?,?,?,?,?,?)', ['boundary_probe', true, '日期边界验收', '127.0.0.1', '', time]);
    const response = await call('GET', '/api/login-logs?q=boundary_probe&dateFrom=2026-01-02&dateTo=2026-01-02&tzOffset=-480');
    assert.equal(response.statusCode, 200); assert.equal(response.json().data.total, 2);
    assert.equal((await call('GET', '/api/login-logs?dateFrom=2026-01-03&dateTo=2026-01-01')).statusCode, 400);
    assert.equal((await call('GET', '/api/admins?pageSize=101')).statusCode, 400);
    const columns = await rows<{ COLUMN_COMMENT: string }>(db, "SELECT COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND LEFT(TABLE_NAME,6)='admin_'", [config.DB_NAME]);
    assert.ok(columns.length > 50); assert.ok(columns.every(c => c.COLUMN_COMMENT));
  });
});
