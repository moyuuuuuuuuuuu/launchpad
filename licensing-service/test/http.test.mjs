import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { request as nodeRequest, createServer } from 'node:http';
import { createLicensingService } from '../service.mjs';
import { createLicensingHttpServer, serviceOrigin } from '../http.mjs';
import { loadServiceConfig } from '../config.mjs';
import { startLicensingService } from '../server.mjs';
import { proofBytes } from '../auth-crypto.mjs';

const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), password = 'isolated-http-password-2027';
async function temporary(fn, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-licensing-http-')), mail = []; let app, clock = Date.parse('2027-01-10T00:00:00.000Z');
  const start = async () => {
    if (app) await app.close();
    const service = await createLicensingService({ database: testDatabase(dir), dataDir: dir, privateKey: signing.privateKey, keyId: 'test', authPepper: 'isolated-server-secret-not-production', issuer: 'https://license.example.test',
      releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }], now: () => clock, deliverCode: async value => mail.push(value) });
    app = createLicensingHttpServer({ service, ...options }); const address = await app.listen();
    return 'http://127.0.0.1:' + address.port;
  };
  let base = await start();
  const request = async (route, { method = 'GET', token, headers = {}, input, raw } = {}) => {
    const response = await fetch(base + route, { method, headers: { ...(input !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
      body: raw ?? (input === undefined ? undefined : JSON.stringify(input)) });
    const text = await response.text(); return { status: response.status, headers: response.headers, value: text ? JSON.parse(text) : null };
  };
  const register = async () => {
    const code = await request('/v1/auth/code', { method: 'POST', input: { email: randomBytes(10).toString('hex') + '@example.test', purpose: 'register' } }); assert.equal(code.status, 200);
    const result = await request('/v1/auth/register', { method: 'POST', input: { challengeId: code.value.challengeId, code: mail.at(-1).code, password } }); assert.equal(result.status, 200); return result.value;
  };
  const rawRequest = (route, headers) => new Promise((resolve, reject) => { const req = nodeRequest(base + route, { headers }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }); req.on('error', reject); req.end(); });
  try { await fn({ request, rawRequest, register, mail, get app() { return app; }, advance: ms => { clock += ms; }, restart: async () => { base = await start(); } }); }
  finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}

test('customer HTTP flow registers, proves a trial device, releases it and receives a signed revocation on proof refresh', async () => (await temporary(async x => {
  const created = await x.register(), token = created.session.token, keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = keys.publicKey.export({ format: 'jwk' });
  const challenge = await x.request('/v1/devices/challenge', { method: 'POST', token, input: { action: 'trial', publicKey } }); assert.equal(challenge.status, 200);
  const signature = sign('sha256', proofBytes(challenge.value), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const trial = await x.request('/v1/trial/start', { method: 'POST', token, input: { challengeId: challenge.value.id, signature, name: '隔离测试平板' } });
  assert.equal(trial.status, 200); assert.match(trial.value.credential, /^lp2\.test\./); assert.equal(trial.value.entitlement.access, 'trial');
  assert.equal((await x.request('/v1/account', { token })).value.seatsUsed, 1);
  const released = await x.request('/v1/devices/' + trial.value.deviceId, { method: 'DELETE', token }); assert.equal(released.value.status, 'revoked');
  const refresh = await x.request('/v1/devices/challenge', { method: 'POST', input: { action: 'refresh', publicKey } });
  const signed = sign('sha256', proofBytes(refresh.value), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const result = await x.request('/v1/devices/refresh', { method: 'POST', input: { challengeId: refresh.value.id, signature: signed } });
  assert.equal(result.status, 200); assert.equal(result.value.status, 'revoked'); assert(!JSON.stringify(result.value).includes(created.account.email));
  assert.equal((await x.request('/v1/auth/logout', { method: 'POST', token, input: {} })).status, 200);
  assert.equal((await x.request('/v1/account', { token })).status, 401);
})));

test('account export requires bearer authentication, is read only and cannot select another account',async()=>(await temporary(async x=>{
 const a=await x.register(),b=await x.register();assert.equal((await x.request('/v1/account/export')).status,401);
 const result=await x.request('/v1/account/export',{token:a.session.token});assert.equal(result.status,200);assert.equal((await result.headers.get('cache-control')),'no-store');assert.equal(result.value.account.id,a.account.id);assert(!JSON.stringify(result.value).includes(b.account.email));
 assert.equal((await x.request('/v1/account/export?accountId='+b.account.id,{token:a.session.token})).status,400);
 assert.equal((await x.request('/v1/account/export',{method:'POST',token:a.session.token,input:{accountId:b.account.id}})).status,404);
 assert.equal((await x.request('/v1/account/export',{token:a.session.token,headers:{Origin:'https://evil.example.test'}})).status,403);
 assert.equal((await x.request('/v1/metadata')).value.paymentsEnabled,false);
})));

test('billing, refunds, signing and administrator method names are never customer HTTP routes', async () => (await temporary(async x => {
  const created = await x.register();
  for (const name of ['adminOverview','adminSearch','adminAccountDetail','adminSetAccountState','adminReleaseDevice','grantManualSubscription','revokeManualSubscription','inspectManualSubscriptions','grant','revoke','billing', 'payment', 'refund', 'issue', 'admin', 'applyVerifiedPayment', 'applyVerifiedRefund', 'preparePricedPurchaseOrder', 'preparePurchaseOrder', 'getPurchaseOrder', 'settleVerifiedPurchaseOrder', 'closeVerifiedPurchaseOrder', 'acceptVerifiedPaymentNotification', 'getPaymentNotification', 'listPaymentNotifications', 'paymentNotificationSummary', 'processPaymentNotifications', 'retryPaymentNotification', 'setAccountState', 'close', '__proto__']) {
    const response = await x.request('/v1/' + name, { method: 'POST', token: created.session.token, input: { accountId: created.account.id } }); assert.equal(response.status, 404, name);
    assert.equal((await x.request('/v1/'+name,{token:created.session.token})).status,404,name+' cannot be read through customer HTTP');
  }
  assert.equal((await x.request('/v1/account', { token: created.session.token })).value.entitlement.access, 'free');
  assert.equal((await x.request('/v1/metadata')).value.paymentsEnabled, false);
})));

test('origin and Host checks reject untrusted pages; sessions are accepted only in explicit Bearer headers', async () => (await temporary(async x => {
  const good = await x.request('/v1/metadata', { headers: { Origin: 'https://account.example.test' } }); assert.equal(good.status, 200); assert.equal((await good.headers.get('access-control-allow-origin')), 'https://account.example.test');
  assert.equal((await good.headers.get('cache-control')), 'no-store'); assert.equal((await good.headers.get('x-content-type-options')), 'nosniff');
  for (const Origin of ['null', 'https://evil.example.test']) assert.equal((await x.request('/v1/metadata', { headers: { Origin } })).status, 403);
  assert.equal(await x.rawRequest('/v1/metadata', { Host: 'evil.example.test' }), 421);
  assert.equal(await x.rawRequest('/v1/metadata', { Origin: ['https://account.example.test', 'https://account.example.test'] }), 400);
  assert.equal((await x.request('/v1/account?token=secret')).status, 400);
  assert.equal((await x.request('/v1/account', { headers: { Cookie: 'session=' + 'A'.repeat(43) } })).status, 401);
  assert.equal((await x.request('/v1/account', { headers: { Authorization: 'Basic fake' } })).status, 401);
  assert.equal((await x.request('/v1/metadata', { method: 'OPTIONS', headers: { Origin: 'https://account.example.test' } })).status, 204);
}, { allowedOrigins: ['https://account.example.test'] })));

test('JSON boundaries reject unknown fields, malformed roots, unsupported encoding and excessive bodies', async () => (await temporary(async x => {
  for (const raw of ['{', 'null', '[]', '"text"']) assert.equal((await x.request('/v1/auth/login', { method: 'POST', raw })).status, 400);
  assert.equal((await x.request('/v1/auth/login', { method: 'POST', input: { email: 'a@example.test', password, paid: true } })).status, 400);
  assert.equal((await x.request('/v1/auth/login', { method: 'POST', raw: 'x'.repeat(17000) })).status, 413);
  assert.equal((await x.request('/v1/auth/login', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await x.request('/v1/auth/login', { method: 'POST', raw: '{}', headers: { 'Content-Encoding': 'gzip' } })).status, 415);
})));

test('IP throttles persist across restart and spoofed forwarding headers are ignored without trusted proxy mode', async () => (await temporary(async x => {
  for (let index = 0; index < 30; index++) assert.notEqual((await x.request('/v1/auth/login', { method: 'POST', input: {}, headers: { 'X-Forwarded-For': '203.0.113.' + index } })).status, 429);
  await x.restart(); const blocked = await x.request('/v1/auth/login', { method: 'POST', input: {} }); assert.equal(blocked.status, 429); assert.equal((await blocked.headers.get('retry-after')), '60');
  x.advance(60001); assert.equal((await x.request('/v1/auth/login', { method: 'POST', input: {} })).status, 400);
})));

test('trusted loopback proxy requires one overwritten, valid client address', async () => (await temporary(async x => {
  assert.equal((await x.request('/healthz')).status, 400);
  assert.equal((await x.request('/healthz', { headers: { 'X-Forwarded-For': '203.0.113.1, 127.0.0.1' } })).status, 400);
  assert.equal((await x.request('/healthz', { headers: { 'X-Forwarded-For': '203.0.113.1' } })).status, 200);
}, { trustProxy: true })));

test('public service origin requires HTTPS; HTTP is explicit and loopback-only', () => {
  assert.equal(serviceOrigin('https://license.example.test').origin, 'https://license.example.test');
  for (const value of ['http://license.example.test', 'https://license.example.test/', 'https://user:password@license.example.test', 'https://license.example.test/path']) assert.throws(() => serviceOrigin(value));
  assert.throws(() => serviceOrigin('http://license.example.test', true)); assert.equal(serviceOrigin('http://127.0.0.1:7193', true).port, '7193');
});

test('deployment config refuses insecure secrets and fictional production releases; real startup closes and releases its data directory', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-licensing-config-')); let app;
  try {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); const port = probe.address().port; await new Promise(async resolve => (await probe.close(resolve)));
    const config = { database: testDatabase(path.join(dir,'data')), mode: 'development', issuer: 'http://127.0.0.1:' + port, port, dataDir: './data', keyId: 'isolated', privateKeyFile: './signing.pem', authPepperFile: './pepper', releasesFile: './releases.json' };
    const filename = path.join(dir, 'service.json'), save = () => writeFile(filename, JSON.stringify(config));
    await writeFile(path.join(dir, 'signing.pem'), signing.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    await writeFile(path.join(dir, 'pepper'), randomBytes(32).toString('base64url'), { mode: 0o600 }); await writeFile(path.join(dir, 'releases.json'), '[]'); await save();
    assert.equal((await loadServiceConfig(filename)).service.dataDir, path.join(dir, 'data'));
    config.pricing={launchedAt:'2027-01-01T00:00:00.000Z'};await save();assert.deepEqual((await loadServiceConfig(filename)).service.pricing,config.pricing);
    config.pricing.monthlyAmountFen=0;await save();await assert.rejects(loadServiceConfig(filename),/月付价格/);delete config.pricing;await save();
    if (process.platform !== 'win32') { await chmod(path.join(dir, 'pepper'), 0o644); await assert.rejects(loadServiceConfig(filename), /600/); await chmod(path.join(dir, 'pepper'), 0o600); }
    config.mode = 'production'; config.issuer = 'https://license.example.test'; await save(); await assert.rejects(loadServiceConfig(filename), /正式版本/);
    config.mode = 'development'; config.issuer = 'http://127.0.0.1:' + port; config.mail = { endpoint: 'http://mail.example.test', tokenFile: './pepper' }; await save(); await assert.rejects(loadServiceConfig(filename), /HTTPS/);
    delete config.mail; await save(); app = await startLicensingService(filename); assert.equal((await fetch('http://127.0.0.1:' + port + '/healthz')).status, 200); await app.close();
    app = await startLicensingService(filename); assert.equal((await fetch('http://127.0.0.1:' + port + '/v1/metadata')).status, 200);
  } finally { await app?.close(); await rm(dir, { recursive: true, force: true }); }
});
