import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createDb, migrate, exec, rows } from '../apps/server/src/db.js';
import { initialize } from '../apps/server/src/foundation.js';
import { createApp } from '../apps/server/src/app.js';
import { MailGateway } from '../apps/server/src/integrations/mailer.js';
import { unseal } from '../apps/server/src/integrations/configuration.js';
import type { Transport } from '../apps/server/src/integrations/transport.js';
import { testConfig } from './helpers.js';

const config = testConfig(); const db = createDb(config); let app: FastifyInstance; let cookie = '';
const ak = 'FakeBOSAccessKey123456'; const sk = 'FakeBOSSecretKey123456789'; const token = 'FakeMailProjectToken1234567890123456789';
const storage = { endpoint: 'https://bj.bcebos.com', bucket: 'foundation-test-bucket', prefix: 'foundation-test', max_upload_mb: 1 };
const objects = new Map<string, Buffer>(); let bosWrites = 0; let mailRequests = 0; let mailMode = 'accept'; const sentKeys: string[] = [];
const provider: Transport = async (address, init) => {
  const url = new URL(address); const headers = init.headers as Record<string, string>;
  if (url.hostname.endsWith('.bcebos.com')) {
    assert.match(headers.authorization, /^bce-auth-v1\//);
    if (init.method === 'HEAD') return new Response(null, { status: 200 });
    if (init.method === 'PUT') { assert.equal(headers['x-bce-object-acl'], 'private'); objects.set(url.pathname, Buffer.from(init.body as ArrayBuffer)); bosWrites++; return new Response(null, { status: 200 }); }
    if (init.method === 'GET') { const bytes = objects.get(url.pathname); return new Response(bytes ? new Uint8Array(bytes).buffer : null, { status: bytes ? 200 : 404 }); }
    if (init.method === 'DELETE') { objects.delete(url.pathname); return new Response(null, { status: 204 }); }
  }
  assert.equal(url.href, 'https://mail.moyuu.ink/v1/send'); assert.equal(headers.authorization, `Bearer ${token}`); assert.equal(init.method, 'POST');
  mailRequests++; sentKeys.push(headers['idempotency-key']); await new Promise(resolve => setTimeout(resolve, 25));
  if (mailMode === 'timeout') throw new Error('simulated provider timeout');
  return new Response(JSON.stringify({ id: 'gateway-message-accepted' }), { status: mailMode === 'bad-status' ? 200 : 202 });
};
async function call(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, auth = cookie) { return app.inject({ method, url, headers: { cookie: auth, 'x-admin-request': '1', 'content-type': 'application/json' }, payload: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }); }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR3cAAAAASUVORK5CYII=', 'base64');
async function upload(bytes: Buffer, name = 'sample.png') {
  const boundary = 'foundation-integration-boundary';
  return app.inject({ method: 'POST', url: '/api/uploads', headers: { cookie, 'x-admin-request': '1', 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]) });
}
before(async () => {
  await migrate(db); await initialize(db, config);
  await exec(db, 'DELETE FROM admin_assets'); await exec(db, 'DELETE FROM admin_mail_deliveries');
  await exec(db, "UPDATE admin_integrations SET enabled=0,config_json=JSON_OBJECT(),secrets_json=JSON_OBJECT()");
  app = await createApp(db, config, { logger: false, integrationTransport: provider }); await app.ready();
  const response = await call('POST', '/api/auth/login', { username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD }, ''); assert.equal(response.statusCode, 200);
  cookie = String(response.headers['set-cookie']).split(';')[0];
});
after(async () => { await app?.close(); await db.end(); });
describe('第三方配置与项目共享服务', { concurrency: false }, () => {
  it('新增菜单和数据统计权限正确，第三方服务初始停用', async () => {
    const nav = (await call('GET', '/api/navigation')).json().data; assert.equal(nav.filter((m: { kind: string }) => m.kind === 'page').length, 17);
    assert.ok(nav.some((m: { component: string }) => m.component === 'statistics')); assert.ok(nav.some((m: { component: string }) => m.component === 'integrations'));
    const info = (await call('GET', '/api/integrations')).json().data; assert.equal(info.storage.enabled, false); assert.equal(info.mail.enabled, false);
    assert.equal((await call('POST', '/api/integrations/storage/test')).statusCode, 503);
    assert.equal((await call('GET', '/api/integrations', undefined, '')).statusCode, 401);
  });
  it('BOS配置校验、凭据加密落库及脱敏读取', async () => {
    assert.equal((await call('PUT', '/api/integrations/storage', { enabled: true, config: { ...storage, endpoint: 'http://127.0.0.1:9000' }, secrets: {} })).statusCode, 400);
    assert.equal((await call('PUT', '/api/integrations/storage', { enabled: true, config: storage, secrets: {} })).statusCode, 400);
    const response = await call('PUT', '/api/integrations/storage', { enabled: true, config: storage, secrets: { access_key_id: ak, access_key_secret: sk } }); assert.equal(response.statusCode, 200, response.body);
    const info = await call('GET', '/api/integrations'); assert.ok(!info.body.includes(ak)); assert.ok(!info.body.includes(sk)); assert.equal(info.json().data.storage.secrets_configured.access_key_secret, true);
    const [stored] = await rows<{ secrets_json: Record<string, string> }>(db, "SELECT secrets_json FROM admin_integrations WHERE kind='storage'");
    assert.ok(!JSON.stringify(stored).includes(sk)); assert.equal(unseal(stored.secrets_json.access_key_secret, config.CONFIG_ENCRYPTION_KEY), sk);
    assert.throws(() => unseal(stored.secrets_json.access_key_secret, '0'.repeat(64)), /无法解密/);
  });
  it('空凭据保留已有密钥，连接检查只读且不写对象', async () => {
    assert.equal((await call('PUT', '/api/integrations/storage', { enabled: true, config: storage, secrets: { access_key_id: '', access_key_secret: '' } })).statusCode, 200);
    const before = bosWrites; assert.equal((await call('POST', '/api/integrations/storage/test')).statusCode, 200); assert.equal(bosWrites, before);
  });
  it('上传记录归属、私有ACL和字节数，原始对象键不返回浏览器', async () => {
    const response = await upload(png); assert.equal(response.statusCode, 200, response.body); const asset = response.json().data;
    assert.equal(asset.content_type, 'image/png'); assert.equal(asset.byte_size, png.length); assert.equal(asset.object_key, undefined);
    const read = await call('GET', asset.url); assert.equal(read.statusCode, 200, read.body); assert.deepEqual(read.rawPayload, png);
    const login = await call('POST', '/api/auth/login', { username: 'accept_reader', password: 'Test-Reader-Password-813!' }, ''); assert.equal(login.statusCode, 200);
    const other = String(login.headers['set-cookie']).split(';')[0]; assert.equal((await call('GET', asset.url, undefined, other)).statusCode, 404); assert.equal((await call('GET', asset.url, undefined, '')).statusCode, 401);
    assert.equal((await call('PUT', '/api/integrations/mail', { enabled: false, config: { project_name: 'x' }, secrets: {} }, other)).statusCode, 403);
  });
  it('伪装文件与超大上传在写入BOS前被拒绝，停用即时生效', async () => {
    const before = bosWrites; assert.equal((await upload(Buffer.from('<svg onload="alert(1)"/>'), 'fake.png')).statusCode, 400);
    assert.equal((await upload(Buffer.alloc(1024 * 1024 + 1))).statusCode, 413); assert.equal(bosWrites, before);
    await call('PUT', '/api/integrations/storage', { enabled: false, config: storage, secrets: {} }); assert.equal((await upload(png)).statusCode, 503);
    await call('PUT', '/api/integrations/storage', { enabled: true, config: storage, secrets: {} });
  });
  it('邮件网关配置不回显项目令牌，仅使用既有网关合同', async () => {
    assert.equal((await call('PUT', '/api/integrations/mail', { enabled: true, config: { project_name: '隔离验收' }, secrets: { project_token: token } })).statusCode, 200);
    const info = await call('GET', '/api/integrations'); assert.ok(!info.body.includes(token)); assert.equal(info.json().data.mail.secrets_configured.project_token, true);
    const test = await call('POST', '/api/integrations/mail/test', { to: 'acceptance@example.com', idempotency_key: randomUUID() }); assert.equal(test.statusCode, 200, test.body); assert.equal(test.json().data.status, 'accepted');
  });
  it('发信幂等，同键不同内容被拒绝，并发不重复发送', async () => {
    const mailer = new MailGateway(db, config.CONFIG_ENCRYPTION_KEY, provider); const message = { to: 'reader@example.com', subject: '测试', text: '本地受控提供方', idempotency_key: `business-event-${randomUUID()}` }; const before = mailRequests;
    const results = await Promise.allSettled([mailer.sendMessage(message), mailer.sendMessage(message)]); assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(mailRequests, before + 1);
    const repeated = await mailer.sendMessage(message); assert.equal(repeated.status, 'accepted'); assert.equal(mailRequests, before + 1);
    await assert.rejects(mailer.sendMessage({ ...message, text: '另一份内容' }), /同一发信标识/);
  });
  it('只有202和有效回执才记受理，超时沿用原标识重试', async () => {
    const mailer = new MailGateway(db, config.CONFIG_ENCRYPTION_KEY, provider); const message = { to: 'reader@example.com', subject: '失败验收', text: '超时后同键重试', idempotency_key: `timeout-${randomUUID()}` };
    mailMode = 'bad-status'; await assert.rejects(mailer.sendMessage(message), /未确认受理/);
    mailMode = 'timeout'; await assert.rejects(mailer.sendMessage(message), /尚未确认/);
    const [uncertain] = await rows<{ status: string }>(db, 'SELECT status FROM admin_mail_deliveries WHERE idempotency_key=?', [message.idempotency_key]); assert.equal(uncertain.status, 'uncertain');
    mailMode = 'accept'; assert.equal((await mailer.sendMessage(message)).status, 'accepted'); assert.deepEqual(sentKeys.slice(-3), [message.idempotency_key, message.idempotency_key, message.idempotency_key]);
  });
  it('第三方原始凭据、邮件正文和对象签名不进入操作日志', async () => {
    const logs = JSON.stringify(await rows(db, 'SELECT * FROM admin_operation_logs'));
    for (const secret of [ak, sk, token, '超时后同键重试', 'bce-auth-v1/']) assert.ok(!logs.includes(secret));
    const [delivery] = await rows<Record<string, unknown>>(db, 'SELECT * FROM admin_mail_deliveries LIMIT 1'); assert.equal(delivery.text, undefined); assert.equal(delivery.subject, undefined);
  });
  it('清空凭据需要先停用，清空后不再调用第三方', async () => {
    assert.equal((await call('PUT', '/api/integrations/mail', { enabled: true, config: { project_name: '隔离验收' }, secrets: {}, clear_credentials: true })).statusCode, 400);
    assert.equal((await call('PUT', '/api/integrations/mail', { enabled: false, config: { project_name: '隔离验收' }, secrets: {}, clear_credentials: true })).statusCode, 200);
    const info = (await call('GET', '/api/integrations')).json().data; assert.equal(info.mail.secrets_configured.project_token, false);
    const before = mailRequests; await assert.rejects(new MailGateway(db, config.CONFIG_ENCRYPTION_KEY, provider).sendMessage({ to: 'test@example.com', subject: 'test', text: 'test', idempotency_key: randomUUID() }), /尚未启用/); assert.equal(mailRequests, before);
    await call('PUT', '/api/integrations/storage', { enabled: false, config: storage, secrets: {}, clear_credentials: true });
  });
});

