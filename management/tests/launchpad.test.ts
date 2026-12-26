import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, migrate, rows, exec } from '../apps/server/src/db.js';
import { createApp } from '../apps/server/src/app.js';
import { initialize } from '../apps/server/src/foundation.js';
import { testConfig } from './helpers.js';
import { licensingFixture } from './licensing-fixture.mjs';

test('all business menus and configuration use the real private bridge with separate write permissions', async () => {
  const fixture = await licensingFixture(), config = { ...testConfig(), ...fixture.config }, db = createDb(config);
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await migrate(db);
    for (const table of ['admin_assets', 'admin_mail_deliveries', 'admin_integrations', 'admin_sessions', 'admin_operation_logs', 'admin_login_logs', 'admin_user_roles', 'admin_role_permissions', 'admin_menus', 'admin_users', 'admin_roles', 'admin_permissions', 'admin_settings']) await exec(db, `DELETE FROM ${table}`);
    await initialize(db, config); app = await createApp(db, config, { logger: false, exceptionWorker: false });
    let cookie = '';
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, credentials = cookie) => app!.inject({ method, url, headers: { cookie: credentials, 'content-type': 'application/json', 'x-admin-request': '1' }, ...(method === 'GET' ? {} : { payload: JSON.stringify(body ?? {}) }) });
    const login = async (username: string, password: string) => { const response = await call('POST', '/api/auth/login', { username, password }, ''); assert.equal(response.statusCode, 200, response.body); return String(response.headers['set-cookie']).split(';')[0]; };
    assert.equal((await call('GET', '/api/launchpad/orders')).statusCode, 401);
    cookie = await login(config.ADMIN_USERNAME, config.ADMIN_PASSWORD!);
    const navigation = (await call('GET', '/api/navigation')).json().data;
    for (const name of ['数据统计', '用户管理', '设备管理', '授权管理', '操作记录', '订单查询', '支付通知核查', '管理员管理', '角色管理', '菜单管理', '权限管理', '基础设置', '第三方配置', '操作日志', '登录日志', '在线会话', '异常告警']) assert.ok(navigation.some((menu: { title: string }) => menu.title === name), name);
    assert.equal((await call('GET', '/api/launchpad/overview')).json().data.accounts, 2);
    const statistics=(await call('GET','/api/launchpad/statistics?tzOffset=-480')).json().data;
    assert.equal(statistics.summary.users,2);assert.equal(statistics.summary.devices,1);assert.equal(statistics.summary.subscribedUsers,1);assert.equal(statistics.daily.length,30);
    assert.ok(!JSON.stringify(statistics).includes('buyer@example.test'));
    assert.equal((await call('GET','/api/launchpad/statistics?dateFrom=invalid')).statusCode,400);
    const orders = (await call('GET', '/api/launchpad/orders?q=buyer')).json().data;
    assert.equal(orders.total, 1); assert.equal(orders.items[0].amountFen, 6900);
    assert.equal((await call('GET', `/api/launchpad/orders/${fixture.order.id}`)).json().data.email, 'buyer@example.test');
    const notices = (await call('GET', '/api/launchpad/notifications?state=review')).json().data;
    assert.equal(notices.total, 1); assert.equal(notices.items[0].reason, 'amount-mismatch');
    const role = await call('POST', '/api/roles', { name: '业务只读验收', description: '', enabled: true, permission_codes: ['launchpad.accounts.read', 'launchpad.orders.read', 'launchpad.settings.read', 'settings.read'] });
    assert.equal(role.statusCode, 200, role.body);
    await call('POST', '/api/admins', { username: 'business_reader', display_name: '业务只读', password: 'isolated-reader-password', role_ids: [role.json().data.id], enabled: true });
    const reader = await login('business_reader', 'isolated-reader-password');
    assert.equal((await call('GET','/api/launchpad/statistics',undefined,reader)).statusCode,403);
    assert.equal((await call('GET', '/api/launchpad/orders', undefined, reader)).statusCode, 200);
    const state = { id: fixture.users[0].account.id, state: 'disabled', reason: '隔离验收停用' };
    assert.equal((await call('POST', '/api/launchpad/accounts/state', state, reader)).statusCode, 403);
    assert.equal((await call('POST', '/api/launchpad/accounts/state', { ...state, operator: 'spoofed' })).statusCode, 400);
    assert.equal((await call('POST', '/api/launchpad/accounts/state', state)).statusCode, 200);
    assert.equal((await fixture.service.adminAccountDetail({ email: 'member@example.test' })).account.state, 'disabled');
    await call('POST', '/api/launchpad/accounts/state', { ...state, state: 'active' });
    const settings = (await call('GET', '/api/launchpad/settings')).json().data;
    const update = { version: settings.version, launchedAt: null, monthlyAmountFen: 900, reason: '测试月价' };
    assert.equal((await call('POST', '/api/launchpad/settings/update', update, reader)).statusCode, 403);
    const saved = await call('POST', '/api/launchpad/settings/update', update); assert.equal(saved.statusCode, 200, saved.body);
    assert.equal((await call('POST', '/api/launchpad/settings/update', update)).statusCode, 409);
    const publicSettings = (await call('GET', '/api/public/settings', undefined, '')).json().data;
    assert.deepEqual(Object.keys(publicSettings).sort(), ['admin_title', 'logo_data', 'site_name']);
    assert.equal((await fixture.service.adminBusinessSettings()).monthlyAmountFen, 900);
    const events = await fixture.service.adminSearch('audit', { q: 'admin-account-state' });
    assert.ok(events.items.every((event: { target: string }) => JSON.parse(event.target).operator === config.ADMIN_USERNAME));
    const [logs] = await rows<{ total: number }>(db, "SELECT COUNT(*) total FROM admin_operation_logs WHERE action='accounts/state' AND status_code=200"); assert.equal(logs.total, 2);
  } finally { await app?.close(); await db.end(); await fixture.close(); }
});

