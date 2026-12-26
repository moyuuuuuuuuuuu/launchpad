import { before, beforeEach, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import { createDb, migrate, rows, exec } from '../apps/server/src/db.js';
import { initialize } from '../apps/server/src/foundation.js';
import { createApp } from '../apps/server/src/app.js';
import { AppError } from '../apps/server/src/errors.js';
import { ExceptionService } from '../apps/server/src/exceptions/service.js';
import { defaultSettings, type ExceptionEvent } from '../apps/server/src/exceptions/contract.js';
import { MailGateway } from '../apps/server/src/integrations/mailer.js';
import type { Transport } from '../apps/server/src/integrations/transport.js';
import { testConfig } from './helpers.js';
import { ownEvent } from '../apps/server/src/exceptions/own-events.js';
import { tokenHash } from '../apps/server/src/password.js';
import { loadConfig } from '../apps/server/src/config.js';

const config = { ...testConfig(), EXCEPTION_APP_ID: 'exception-test', EXCEPTION_ENVIRONMENT: 'production' as const }, db = createDb(config);
let app: FastifyInstance, root = '', reader = '', credential = '', now = new Date();
let mode: 'accept' | 'timeout' | 'reject' | 'throttle' | 'invalid' = 'accept';
const gatewayToken = 'ExceptionControlledGatewayToken123456789';
const calls: { key: string; authorization: string; body: { to: string; subject: string; text: string } }[] = [];
const receipts = new Map<string, string>();
const provider: Transport = async (url, init) => {
  assert.equal(String(url), 'https://mail.moyuu.ink/v1/send');
  const headers = new Headers(init.headers), key = headers.get('idempotency-key')!;
  calls.push({ key, authorization: headers.get('authorization')!, body: JSON.parse(String(init.body)) });
  if (mode === 'timeout') throw new Error('controlled transport timeout');
  if (mode === 'reject') return new Response('denied', { status: 401 });
  if (mode === 'throttle') return new Response('busy', { status: 429, headers: { 'retry-after': '120' } });
  if (mode === 'invalid') return new Response(JSON.stringify({ wrong: 'receipt' }), { status: 202 });
  if (!receipts.has(key)) receipts.set(key, randomUUID());
  return new Response(JSON.stringify({ id: receipts.get(key) }), { status: 202 });
};
const call = (method: HTTPMethods, url: string, body?: unknown, cookie = root) => app.inject({ method, url, headers: { cookie, 'content-type': 'application/json', 'x-admin-request': '1' }, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) });
const event = (changes: Partial<ExceptionEvent> = {}): ExceptionEvent => ({ schema_version: '1.0', event_id: randomUUID(), occurred_at: now.toISOString(), app_id: 'exception-test', environment: 'production', release: 'v1.0.0', source: 'server', category: 'third_party', severity: 'error', error: { code: 'dependency.failed', type: 'DependencyError', message: 'provider failure', frames: [{ module: 'src/service.php', function: 'send', line: 10 }] }, request: { request_id: randomUUID(), method: 'POST', route: '/orders/:id/confirm', status_code: 502 }, ...changes });
const ingest = (body: unknown, token = credential, more: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/exception-events/v1', remoteAddress: '127.0.0.72', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...more }, payload: JSON.stringify(body) });
const settings = (enabled = true) => ({ enabled, recipients: ['owner@example.com'], admin_url: 'https://admin.example.com', message_templates: { 'dependency.failed': '依赖服务处理失败' }, context_values: { dependency: ['payment'] } });
const enable = async (value = true) => { const response = await call('PUT', '/api/exception-settings', settings(value)); assert.equal(response.statusCode, 200, response.body); };
const count = async (table: string) => (await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM ${table}`))[0].total;
async function configureMail(token = gatewayToken, enabled = true) {
  const response = await call('PUT', '/api/integrations/mail', { enabled, config: { project_name: '受控异常验收' }, secrets: { project_token: token } }); assert.equal(response.statusCode, 200, response.body);
}
before(async () => {
  await migrate(db); await initialize(db, config);
  app = await createApp(db, config, { logger: false, serveWeb: false, integrationTransport: provider, exceptionWorker: false, exceptionClock: () => now });
  app.get('/api/_test/failure', async () => { throw new Error('injected password=PrivatePassword123'); });
  app.get('/api/_test/expected', async () => { throw new AppError(400, 'business.denied', '正常拒绝'); });
  app.get('/api/_test/duplicate', async () => { throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' }); });
  app.get('/api/_test/status', async (_request, reply) => reply.status(503).send({ message: 'unavailable' }));
  await app.ready();
  const login = await call('POST', '/api/auth/login', { username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD }, ''); assert.equal(login.statusCode, 200, login.body); root = String(login.headers['set-cookie']).split(';')[0];
  await exec(db, 'DELETE FROM admin_exception_clients');
  const role = await call('POST', '/api/roles', { name: `异常只读${Date.now()}`, description: '', enabled: true, permission_codes: ['exceptions.read'] });
  const username = `exception_${Date.now().toString().slice(-8)}`;
  const user = await call('POST', '/api/admins', { username, display_name: '异常只读', password: 'Exception-Reader-Password-123!', role_ids: [role.json().data.id], enabled: true }); assert.equal(user.statusCode, 200, user.body);
  const readerLogin = await call('POST', '/api/auth/login', { username, password: 'Exception-Reader-Password-123!' }, ''); reader = String(readerLogin.headers['set-cookie']).split(';')[0];
});
beforeEach(async () => {
  now = new Date(); mode = 'accept'; calls.length = 0; receipts.clear();
  for (const table of ['admin_exception_events', 'admin_exception_deliveries', 'admin_exception_groups', 'admin_exception_budgets']) await exec(db, `DELETE FROM ${table}`);
  await exec(db, "DELETE FROM admin_mail_deliveries WHERE idempotency_key LIKE 'exc:%'");
  await exec(db, 'UPDATE admin_exception_settings SET config_json=?,throttled_count=0,dropped_count=0,last_accepted_at=NULL WHERE id=1', [JSON.stringify(defaultSettings)]);
  await exec(db, 'UPDATE admin_exception_ingest SET token_hash=NULL,enabled=FALSE,rotated_at=NULL WHERE id=1');
  await exec(db, 'DELETE FROM admin_exception_clients');
  credential = config.EXCEPTION_INGEST_TOKEN; assert.ok(/^[a-f0-9]{64}$/.test(credential), '隔离测试部署凭据未初始化');
  await configureMail(); await enable();
});
after(async () => {
  if (root) { await enable(false); await configureMail(gatewayToken, false); }
  await exec(db, 'UPDATE admin_exception_ingest SET token_hash=NULL,enabled=FALSE,rotated_at=NULL WHERE id=1');
  await app?.close(); await db.end();
});

describe('异常收集与邮件告警（隔离MySQL、受控邮件）', { concurrency: false }, () => {
  it('部署凭据、项目作用域及HTTPS边界，管理权限分别校验', async () => {
    assert.equal((await ingest(event(), '')).statusCode, 401);
    assert.equal((await ingest(event({ app_id: 'another-app' }))).statusCode, 403);
    assert.equal((await ingest(event({ environment: 'test' }))).statusCode, 403);
    assert.equal((await ingest(event(), credential, { origin: 'https://example.com' })).statusCode, 403);
    assert.equal((await ingest(event(), credential, { 'content-encoding': 'gzip' })).statusCode, 415);
    assert.equal((await call('GET', '/api/exceptions', undefined, '')).statusCode, 401);
    assert.equal((await call('GET', '/api/exceptions', undefined, reader)).statusCode, 200);
    assert.equal((await call('GET', '/api/exception-settings', undefined, reader)).statusCode, 403);
    assert.equal((await call('PUT', '/api/exception-settings', settings(), reader)).statusCode, 403);
    assert.equal((await call('POST', `/api/exception-deliveries/${randomUUID()}/retry`, {}, reader)).statusCode, 403);
    assert.equal((await ingest(event({ source: 'worker' }))).statusCode, 202);
    for (const path of ['/api/exceptions/status', '/api/exception-settings']) { const state = (await call('GET', path)).body; assert.ok(!state.includes(credential), '接口不得回显部署凭据'); assert.ok(!state.includes('EXCEPTION_INGEST_TOKEN')); }
    const production = await createApp(db, { ...config, NODE_ENV: 'production' }, { logger: false, serveWeb: false, exceptionWorker: false, integrationTransport: provider });
    assert.equal((await production.inject({ method: 'POST', url: '/api/exception-events/v1', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, payload: event() })).statusCode, 400); await production.close();
  });
  it('部署更新替换凭据，旧数据库凭据和管理接口均不再生效', async () => {
    const replacement = 'b'.repeat(64), restarted = new ExceptionService(db, { ...config, EXCEPTION_INGEST_TOKEN: replacement }, provider, () => now);
    await assert.rejects(restarted.receive(event(), credential, '127.0.0.1'), (error: unknown) => error instanceof AppError && error.status === 401);
    assert.equal((await restarted.receive(event(), replacement, '127.0.0.1')).status, 'accepted');
    const legacy = 'a'.repeat(64);
    await exec(db, 'INSERT INTO admin_exception_clients (id,name,app_id,environment,sources_json,token_hash,enabled) VALUES (?,?,?,?,?,?,TRUE)', [randomUUID(), 'legacy', config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT, '["server"]', tokenHash(legacy)]);
    await exec(db, 'UPDATE admin_exception_ingest SET token_hash=?,enabled=TRUE WHERE id=1', [tokenHash(legacy)]);
    assert.equal((await ingest(event(), legacy)).statusCode, 401);
    assert.equal((await call('GET', '/api/exception-clients')).statusCode, 404);
    assert.equal((await call('POST', '/api/exception-clients', {})).statusCode, 404);
    assert.equal((await call('GET', '/api/exception-ingest')).statusCode, 404);
    assert.equal((await call('PATCH', '/api/exception-ingest', { enabled: true })).statusCode, 404);
    assert.equal((await call('POST', '/api/exception-ingest/rotate', {})).statusCode, 404);
    const disabled = await createApp(db, { ...config, EXCEPTION_INGEST_TOKEN: '' }, { logger: false, serveWeb: false, exceptionWorker: false, integrationTransport: provider });
    try {
      assert.equal((await disabled.inject({ method: 'POST', url: '/api/exception-events/v1', headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` }, payload: event() })).statusCode, 401);
      assert.equal((await disabled.inject({ method: 'POST', url: '/api/exceptions/browser', headers: { cookie: root, 'content-type': 'application/json', 'x-admin-request': '1' }, payload: { event_id: randomUUID(), occurred_at: now.toISOString(), kind: 'script' } })).statusCode, 200);
    } finally { await disabled.close(); }
  });
  it('部署地址与凭据校验，允许留空关闭外部上报', () => {
    const base = { NODE_ENV: 'test', DB_PASSWORD: 'ControlledDatabasePassword123' };
    const value = loadConfig({ ...base, EXCEPTION_REPORT_URL: 'https://admin.example.com/api/exception-events/v1', EXCEPTION_INGEST_TOKEN: 'c'.repeat(64) });
    assert.equal(value.EXCEPTION_REPORT_URL, 'https://admin.example.com/api/exception-events/v1');
    assert.equal(loadConfig(base).EXCEPTION_INGEST_TOKEN, '');
    for (const url of ['https://user:pass@admin.example.com/api/exception-events/v1', 'https://admin.example.com/api/exception-events/v1?token=x', 'https://admin.example.com/other', 'javascript:alert(1)']) assert.throws(() => loadConfig({ ...base, EXCEPTION_REPORT_URL: url }), /EXCEPTION_REPORT_URL/);
    assert.throws(() => loadConfig({ ...base, EXCEPTION_INGEST_TOKEN: 'too-short' }), /EXCEPTION_INGEST_TOKEN/);
  });
  it('上报无需填写项目与环境，服务端补齐后与兼容旧字段保持同一事件幂等', async () => {
    const complete = event(), { app_id, environment, ...report } = complete;
    assert.equal((await ingest(report)).statusCode, 202); assert.equal((await ingest(complete)).statusCode, 200);
    const [stored] = await rows<{ content_json: ExceptionEvent }>(db, 'SELECT content_json FROM admin_exception_events');
    assert.equal(stored.content_json.app_id, config.EXCEPTION_APP_ID); assert.equal(stored.content_json.environment, config.EXCEPTION_ENVIRONMENT);
  });
  it('只查询和调度当前部署的异常，遗留其他项目或环境的数据保持隔离', async () => {
    const foreignProject = new ExceptionService(db, { ...config, EXCEPTION_APP_ID: 'legacy-project' }, provider, () => now);
    const foreignEnv = new ExceptionService(db, { ...config, EXCEPTION_ENVIRONMENT: 'staging' }, provider, () => now);
    await foreignProject.capture(event({ app_id: 'legacy-project' })); await foreignProject.schedule();
    await foreignEnv.capture(event({ environment: 'staging' }));
    const [group] = await rows<{ id: string }>(db, "SELECT id FROM admin_exception_groups WHERE app_id='legacy-project'");
    const [delivery] = await rows<{ id: string }>(db, 'SELECT id FROM admin_exception_deliveries');
    assert.equal((await call('GET', '/api/exceptions?environment=staging&app_id=legacy-project')).json().data.total, 0);
    assert.equal((await call('GET', `/api/exceptions/${group.id}`)).statusCode, 404);
    assert.equal((await call('GET', '/api/exception-deliveries')).json().data.total, 0);
    assert.deepEqual((await call('GET', '/api/exceptions/status')).json().data.statuses, []);
    assert.equal((await call('POST', `/api/exception-deliveries/${delivery.id}/retry`, {})).statusCode, 404);
    await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    await enable(false); now = new Date(now.getTime() + 100 * 86400000); await app.exceptions.cleanup();
    assert.equal(await count('admin_exception_groups'), 2); assert.equal(await count('admin_exception_events'), 2);
    assert.equal((await rows<{ status: string }>(db, 'SELECT status FROM admin_exception_deliveries'))[0].status, 'pending');
  });
  it('严格字段、版本、时间、正文大小和浏览器等级校验', async () => {
    for (const input of [{ ...event(), to: 'outsider@example.com' }, { ...event(), schema_version: '2.0' }, { ...event(), event_id: 'bad-id' }, { ...event(), category: 'database' }, event({ source: 'browser', severity: 'fatal' }), event({ occurred_at: new Date(now.getTime() - 25 * 3600000).toISOString() }), event({ occurred_at: new Date(now.getTime() + 6 * 60000).toISOString() })]) assert.equal((await ingest(input)).statusCode, 400);
    assert.equal((await ingest({ ...event(), error: { code: 'test.failure', type: 'Error', message: 'x'.repeat(65536) } })).statusCode, 413);
    assert.equal(await count('admin_exception_events'), 0);
  });
  it('事件幂等与键顺序无关，并发不重复计数，同ID不同内容冲突', async () => {
    const value = event(); const responses = await Promise.all([ingest(value), ingest(Object.fromEntries(Object.entries(value).reverse()))]);
    assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 202]); assert.equal(await count('admin_exception_events'), 1);
    assert.equal((await ingest({ ...value, error: { ...value.error, message: 'different' } })).statusCode, 409);
    assert.equal((await ingest(event({ release: 'v2.0.0' }))).statusCode, 202);
    assert.equal(await count('admin_exception_groups'), 1); assert.equal((await rows<{ total_count: number }>(db, 'SELECT total_count FROM admin_exception_groups'))[0].total_count, 2);
    const group = (await call('GET', '/api/exceptions?category=third_party&status=error')).json().data.items[0];
    assert.equal((await call('GET', `/api/exceptions/${group.id}`, undefined, reader)).json().data.events.length, 2);
  });
  it('接收端使用固定安全摘要，丢弃未允许上下文，不泄露密码、令牌和个人资料', async () => {
    const privateValue = 'PrivatePassword123', email = 'private-user@example.com', id = randomUUID();
    const value = event({ request: { request_id: id, route: `/users/${email}`, method: 'POST' }, context: { password: privateValue, email, sql: "SELECT password FROM users WHERE id=123", dependency: 'payment', retry_count: 2, operation: privateValue } });
    value.error.message = `password=${privateValue}; Bearer ${credential}; mysql://user:pass@db; ${email}`;
    assert.equal((await ingest(value)).statusCode, 202); await app.exceptions.runOnce();
    const output = JSON.stringify(await rows(db, 'SELECT content_json FROM admin_exception_events')) + JSON.stringify(await rows(db, 'SELECT sample_json,message FROM admin_exception_groups')) + JSON.stringify(calls) + JSON.stringify(await rows(db, 'SELECT target FROM admin_operation_logs'));
    for (const text of [privateValue, email, credential, 'mysql://', 'SELECT password']) assert.ok(!output.includes(text), text);
    const content = (await rows<{ content_json: ExceptionEvent }>(db, 'SELECT content_json FROM admin_exception_events'))[0].content_json;
    assert.equal(content.error.message, '依赖服务处理失败'); assert.equal(content.request!.request_id, id); assert.equal(content.request!.route, undefined); assert.deepEqual(content.context, { dependency: 'payment', retry_count: 2 });
    assert.ok(!calls[0].body.text.includes('frames')); assert.equal(calls[0].body.to, 'owner@example.com');
  });
  it('只收集模式、非生产环境、warning和未就绪邮件不会即时发送，启用不补发历史', async () => {
    await enable(false); await ingest(event()); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    await enable(); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    const nonProduction = new ExceptionService(db, { ...config, EXCEPTION_ENVIRONMENT: 'test' }, provider, () => now);
    await nonProduction.capture(event({ environment: 'test' })); await nonProduction.runOnce(); await app.exceptions.capture(event({ severity: 'warning' })); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    await configureMail(gatewayToken, false); await ingest(event()); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    await configureMail(); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
  });
  it('首次、15分钟合并、一次fatal升级及24小时新周期', async () => {
    await ingest(event()); await app.exceptions.runOnce(); assert.equal(calls.length, 1);
    now = new Date(now.getTime() + 60000); await ingest(event()); await app.exceptions.runOnce(); assert.equal(calls.length, 1);
    now = new Date(now.getTime() + 15 * 60000); await app.exceptions.runOnce(); assert.equal(calls.length, 2); assert.ok(calls[1].body.text.includes('本轮次数：1'));
    now = new Date(now.getTime() + 60000); await ingest(event({ severity: 'fatal' })); await app.exceptions.runOnce(); assert.equal(calls.length, 3);
    await ingest(event({ severity: 'fatal' })); await app.exceptions.runOnce(); assert.equal(calls.length, 3);
    now = new Date(now.getTime() + 25 * 3600000); await ingest(event()); await app.exceptions.runOnce();
    assert.equal(calls.length, 4); const kinds = await rows<{ kind: string }>(db, 'SELECT kind FROM admin_exception_deliveries ORDER BY created_at'); assert.deepEqual(kinds.map(k => k.kind), ['first', 'summary', 'escalation', 'first']);
  });
  it('多实例原子配额限制10轮，受抑制事件与warning进入一轮小时摘要', async () => {
    for (let i = 0; i < 12; i++) await app.exceptions.capture(event({ category: 'logic', error: { code: `logic.case${i}`, type: 'Error', message: 'unexpected' } }));
    const second = new ExceptionService(db, config, provider, () => now);
    await Promise.all([app.exceptions.schedule(), second.schedule()]); assert.equal(await count('admin_exception_deliveries'), 10);
    assert.equal(Number((await rows<{ total: string }>(db, 'SELECT SUM(digest_count) AS total FROM admin_exception_groups'))[0].total), 2);
    await app.exceptions.capture(event({ severity: 'warning' })); now = new Date(Math.ceil(now.getTime() / 3600000) * 3600000 + 1000);
    await Promise.all([app.exceptions.schedule(), second.schedule()]); assert.equal(await count('admin_exception_deliveries'), 11);
    assert.equal((await rows<{ body_text: string }>(db, "SELECT body_text FROM admin_exception_deliveries WHERE kind='digest'"))[0].body_text.includes('warning'), true);
    await second.schedule(); assert.equal(await count('admin_exception_deliveries'), 11);
    for (let i = 0; i < 4; i++) await Promise.all([app.exceptions.runOnce(), second.runOnce()]);
    assert.equal(calls.length, 11); assert.equal(new Set(calls.map(c => c.key)).size, 11);
  });
  it('超时为待确认，重试冻结原消息、原收件人和原邮件项目令牌', async () => {
    mode = 'timeout'; await ingest(event()); await app.exceptions.runOnce(); assert.equal(calls.length, 1);
    assert.equal((await rows<{ status: string }>(db, 'SELECT status FROM admin_exception_deliveries'))[0].status, 'uncertain');
    await configureMail('AnotherControlledGatewayToken123456789'); await call('PUT', '/api/exception-settings', { ...settings(), recipients: ['new-owner@example.com'] });
    await ingest(event()); now = new Date(now.getTime() + 6000); mode = 'accept'; await app.exceptions.runOnce();
    assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]);
    const [record] = await rows<{ status: string; gateway_message_id: string }>(db, 'SELECT status,gateway_message_id FROM admin_exception_deliveries'); assert.equal(record.status, 'accepted'); assert.ok(record.gateway_message_id);
    const list = (await call('GET', '/api/exception-deliveries')).body; assert.ok(!list.includes(gatewayToken)); assert.ok(!list.includes('mail_token')); assert.ok(!list.includes('body_text'));
  });
  it('确定拒绝需手工重试，429遵守Retry-After，回执异常不误报受理', async () => {
    mode = 'reject'; await ingest(event()); await app.exceptions.runOnce();
    let [delivery] = await rows<{ id: string; status: string; retry_at: string }>(db, 'SELECT id,status,retry_at FROM admin_exception_deliveries'); assert.equal(delivery.status, 'failed');
    assert.equal((await call('POST', `/api/exception-deliveries/${delivery.id}/retry`, {})).statusCode, 200);
    const [queued] = await rows<{ retry_at: string }>(db, 'SELECT retry_at FROM admin_exception_deliveries WHERE id=?', [delivery.id]);
    now = new Date(Math.max(now.getTime(), Date.parse(queued.retry_at.replace(' ', 'T') + 'Z')));
    mode = 'accept'; await app.exceptions.runOnce(); assert.equal(calls.length, 2); assert.equal(calls[0].key, calls[1].key);
    mode = 'throttle'; await app.exceptions.capture(event({ error: { code: 'dependency.rate_limit', type: 'Error', message: 'rate limit' } })); await app.exceptions.runOnce();
    [delivery] = await rows(db, "SELECT id,status,retry_at FROM admin_exception_deliveries WHERE status='uncertain'"); assert.ok(delivery); const before = calls.length;
    now = new Date(now.getTime() + 119000); await app.exceptions.runOnce(); assert.equal(calls.length, before);
    now = new Date(now.getTime() + 2000); mode = 'invalid'; await app.exceptions.runOnce(); assert.equal(calls.length, before + 1);
    assert.equal((await rows<{ status: string }>(db, 'SELECT status FROM admin_exception_deliveries WHERE id=?', [delivery.id]))[0].status, 'uncertain');
  });
  it('执行器重启后接管过期租约，网关已受理记录不会再次外发', async () => {
    await ingest(event()); await app.exceptions.schedule();
    const [delivery] = await rows<{ id: string; recipient: string; subject: string; body_text: string; mail_token: string }>(db, 'SELECT * FROM admin_exception_deliveries');
    await new MailGateway(db, config.CONFIG_ENCRYPTION_KEY, provider).sendMessage({ to: delivery.recipient, subject: delivery.subject, text: delivery.body_text, idempotency_key: `exc:${delivery.id}` }, delivery.mail_token);
    await exec(db, "UPDATE admin_exception_deliveries SET status='sending',lease_owner=?,lease_until=?,attempts=1 WHERE id=?", [randomUUID(), new Date(now.getTime() - 1000), delivery.id]);
    const restarted = new ExceptionService(db, config, provider, () => now); await restarted.runOnce(); assert.equal(calls.length, 1);
    assert.equal((await rows<{ status: string }>(db, 'SELECT status FROM admin_exception_deliveries'))[0].status, 'accepted');
  });
  it('前一小时积压恢复后不突破当前小时收件人发送上限', async () => {
    for (let i = 0; i < 10; i++) await app.exceptions.capture(event({ error: { code: `logic.backlog${i}`, type: 'Error', message: 'failure' } }));
    await app.exceptions.schedule(); now = new Date(Math.ceil(now.getTime() / 3600000) * 3600000 + 1000);
    for (let i = 0; i < 10; i++) await app.exceptions.capture(event({ error: { code: `logic.current${i}`, type: 'Error', message: 'failure' } }));
    for (let i = 0; i < 8; i++) await app.exceptions.runOnce(); assert.equal(calls.length, 10);
    now = new Date(now.getTime() + 3600000); for (let i = 0; i < 4; i++) await app.exceptions.runOnce(); assert.equal(calls.length, 20);
  });
  it('关闭发生在发送途中时，不确定结果保持暂停，重新启用也不自动重发', async () => {
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    const slow: Transport = async (...args) => { entered(); await held; return provider(...args); };
    mode = 'timeout'; const service = new ExceptionService(db, config, slow, () => now); await ingest(event());
    const running = service.runOnce(); await started; await enable(false); await enable(); release(); await running;
    const [delivery] = await rows<{ status: string; last_error: string }>(db, 'SELECT status,last_error FROM admin_exception_deliveries'); assert.equal(delivery.status, 'failed'); assert.equal(delivery.last_error, 'alerts.disabled');
    mode = 'accept'; now = new Date(now.getTime() + 60000); await app.exceptions.runOnce(); assert.equal(calls.length, 1);
  });
  it('关闭停止待发送任务，重新启用不自动重发旧任务', async () => {
    await ingest(event()); await app.exceptions.schedule(); assert.equal(await count('admin_exception_deliveries'), 1);
    await enable(false); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    await enable(); await app.exceptions.runOnce(); assert.equal(calls.length, 0);
    assert.equal((await rows<{ status: string }>(db, 'SELECT status FROM admin_exception_deliveries'))[0].status, 'failed');
  });
  it('跨实例持久限流并计数，浏览器预算不影响可信服务端预算', async () => {
    const value = event({ source: 'browser' });
    for (let i = 0; i < 60; i++) await app.exceptions.receive(value, credential, '127.0.0.91');
    const replacement = 'd'.repeat(64), second = new ExceptionService(db, { ...config, EXCEPTION_INGEST_TOKEN: replacement }, provider, () => now);
    await assert.rejects(second.receive(value, replacement, '127.0.0.91'), (e: unknown) => e instanceof AppError && e.status === 429);
    assert.equal((await second.receive(event({ source: 'server' }), replacement, '127.0.0.91')).status, 'accepted');
    assert.equal((await rows<{ throttled_count: number }>(db, 'SELECT throttled_count FROM admin_exception_settings'))[0].throttled_count, 1);
  });
  it('基座自动捕获500及明确的503响应，正常拒绝和重复键不收集，浏览器需登录', async () => {
    await enable(false);
    assert.equal(ownEvent(config, new AppError(500, 'business.invariant', '不一致')).category, 'business');
    assert.equal(ownEvent(config, new TypeError('invalid')).category, 'logic');
    assert.equal(ownEvent(config, Object.assign(new Error('connection'), { code: 'ECONNREFUSED' })).category, 'system');
    assert.equal(ownEvent(config, new AppError(502, 'mail.uncertain', 'unknown')).category, 'third_party');
    assert.equal(ownEvent(config, new Error('unclassified')).category, 'unknown');
    const failed = await call('GET', '/api/_test/failure'); assert.equal(failed.statusCode, 500); assert.ok(!failed.body.includes('PrivatePassword123'));
    assert.equal((await call('GET', '/api/_test/expected')).statusCode, 400); assert.equal((await call('GET', '/api/_test/duplicate')).statusCode, 409);
    assert.equal((await call('GET', '/api/_test/status')).statusCode, 503); await app.exceptions.runOnce();
    assert.equal(await count('admin_exception_events'), 2); assert.equal(calls.length, 0);
    const values = await rows<{ content_json: ExceptionEvent }>(db, 'SELECT content_json FROM admin_exception_events');
    assert.ok(values.some(v => v.content_json.request?.request_id === failed.json().requestId)); assert.ok(!JSON.stringify(values).includes('PrivatePassword123'));
    const body = { event_id: randomUUID(), occurred_at: now.toISOString(), kind: 'script', module: 'assets/main.js' };
    assert.equal((await call('POST', '/api/exceptions/browser', body, '')).statusCode, 401);
    assert.equal((await call('POST', '/api/exceptions/browser', body)).statusCode, 200); assert.equal(await count('admin_exception_events'), 3);
    assert.equal((await call('POST', '/api/exceptions/browser', { ...body, severity: 'fatal' })).statusCode, 400);
  });
  it('真实子进程未捕获异常先尽力保存fatal并退出，不将原异常明文写入输出', async () => {
    const code = `import {testConfig} from './tests/helpers.ts'; import {createDb} from './apps/server/src/db.ts'; import {createApp} from './apps/server/src/app.ts'; import {installFatalCapture} from './apps/server/src/exceptions/own-events.ts'; const config={...testConfig(),EXCEPTION_APP_ID:'exception-test',EXCEPTION_ENVIRONMENT:'production'}; const db=createDb(config); const app=await createApp(db,config,{logger:false,serveWeb:false,exceptionWorker:false}); await app.listen({host:'127.0.0.1',port:0}); installFatalCapture(app,config); setTimeout(()=>{throw new Error('FatalPrivatePassword123')},0);`;
    const result = await new Promise<{ status: number | null; output: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
      const timeout = setTimeout(() => { child.kill(); reject(new Error('fatal child process timed out')); }, 10000);
      child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; }); child.on('error', reject); child.on('close', status => { clearTimeout(timeout); resolve({ status, output }); });
    });
    assert.equal(result.status, 1, result.output); assert.ok(!result.output.includes('FatalPrivatePassword123'));
    const [stored] = await rows<{ content_json: ExceptionEvent }>(db, 'SELECT content_json FROM admin_exception_events'); assert.equal(stored.content_json.severity, 'fatal'); assert.ok(!JSON.stringify(stored).includes('FatalPrivatePassword123'));
  });
  it('保留期清理不删除未完成任务或其邮件幂等记录', async () => {
    mode = 'timeout'; await ingest(event()); await app.exceptions.runOnce();
    const older = new Date(now.getTime() - 95 * 86400000);
    await exec(db, 'UPDATE admin_exception_events SET received_at=?', [older]); await exec(db, 'UPDATE admin_exception_groups SET first_seen_at=?,last_seen_at=?', [older, older]);
    await exec(db, 'UPDATE admin_exception_deliveries SET created_at=?', [older]); await exec(db, "UPDATE admin_mail_deliveries SET created_at=? WHERE idempotency_key LIKE 'exc:%'", [older]);
    await app.exceptions.cleanup(); assert.equal(await count('admin_exception_events'), 0); assert.equal(await count('admin_exception_groups'), 1); assert.equal(await count('admin_exception_deliveries'), 1);
    assert.equal((await rows<{ total: number }>(db, "SELECT COUNT(*) AS total FROM admin_mail_deliveries WHERE idempotency_key LIKE 'exc:%'"))[0].total, 1);
    await exec(db, "UPDATE admin_exception_deliveries SET status='accepted',accepted_at=?", [now]); await app.exceptions.cleanup(); assert.equal(await count('admin_exception_deliveries'), 1);
    await exec(db, 'UPDATE admin_exception_deliveries SET accepted_at=?', [older]); await app.exceptions.cleanup(); assert.equal(await count('admin_exception_deliveries'), 0); assert.equal(await count('admin_exception_groups'), 0);
  });
});
