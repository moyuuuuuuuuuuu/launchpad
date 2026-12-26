import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, chmod, stat, symlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createLicensingService } from '../service.mjs';
import { hashPassword, checkPassword, proofBytes } from '../auth-crypto.mjs';
import { createAdminHttpServer } from '../admin-http.mjs';
import { loadServiceConfig } from '../config.mjs';
import { startLicensingService } from '../server.mjs';
import { configureAdmin } from '../../deploy/licensing/configure-admin.mjs';
import { initialiseDevelopmentProfile } from '../../deploy/licensing/init-development.mjs';
import { createAdminCredentialStore } from '../admin-credentials.mjs';

const password = 'isolated-admin-password-2026';
const passwordHash = await hashPassword(password);
async function fixture(run, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-'));
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), mail = [];
  const service = await createLicensingService({ database: testDatabase(dir), dataDir: dir, privateKey: keys.privateKey, keyId: 'test',
    authPepper: 'isolated-admin-service-pepper-2026', issuer: 'https://license.example.test',
    now: () => Date.parse('2027-01-10T00:00:00.000Z'), paymentWorker: false, deliverCode: async value => mail.push(value) });
  const code = await service.requestCode({ email: 'member@example.test', purpose: 'register' });
  const member = await service.register({ challengeId: code.challengeId, code: mail[0].code, password });
  let clock = Date.now();
  const app = createAdminHttpServer({ service, origin: 'http://127.0.0.1:7194', development: true,
    username: 'owner', passwordHash, now: () => clock, ...options });
  const address = await app.listen(), base = `http://127.0.0.1:${address.port}`;
  let cookie = '', csrf = '';
  const request = async (route, input, overrides = {}) => {
    const response = await fetch(base + route, { method: input === undefined ? 'GET' : 'POST',
      headers: { Origin: 'http://127.0.0.1:7194', ...(cookie ? { Cookie: cookie } : {}),
        ...(input === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }), ...overrides },
      body: input === undefined ? undefined : JSON.stringify(input) });
    return { status: response.status, headers: response.headers, value: await response.json() };
  };
  const login = async () => {
    const response = await request('/api/login', { username: 'owner', password });
    assert.equal(response.status, 200); cookie = (await response.headers.get('set-cookie')).split(';')[0]; csrf = response.value.csrf;
    return response;
  };
  try { await run({ service, member, request, login, advance: ms => { clock += ms; } }); }
  finally { await app.close(); await service.close(); await rm(dir, { recursive: true, force: true }); }
}

test('admin sessions reject customer credentials, foreign origins, missing CSRF, expiry and logout reuse', async () => (await fixture(async x => {
  assert.equal((await x.request('/api/overview')).status, 401);
  assert.equal((await x.request('/api/overview', undefined, { Authorization: `Bearer ${x.member.session.token}` })).status, 401);
  assert.equal((await x.request('/api/login', { username: 'owner', password: 'wrong-password' })).status, 401);
  assert.equal((await x.request('/api/login', { username: 'owner', password }, { Origin: '' })).status, 403);
  const login = await x.login();
  assert.match((await login.headers.get('set-cookie')), /HttpOnly/);
  assert.match((await login.headers.get('set-cookie')), /SameSite=Strict/);
  assert.equal((await x.request('/api/accounts/search', {}, { Origin: 'https://evil.example.test' })).status, 403);
  assert.equal((await x.request('/api/accounts/search', {}, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await x.request('/api/overview')).value.accounts, 1);
  assert.equal((await x.request('/api/logout', {})).status, 200);
  assert.equal((await x.request('/api/overview')).status, 401);
  await x.login(); x.advance(8 * 3600000 + 1);
  assert.equal((await x.request('/api/overview')).status, 401);
})));

test('password validation and rate limits preserve the authenticated session and never write invalid credentials', async () => (await fixture(async x => {
  await x.login(); const next = 'isolated-next-password-2026';
  for (const input of [
    { currentPassword: password, newPassword: 'short', confirmPassword: 'short' },
    { currentPassword: password, newPassword: next, confirmPassword: 'different-password' },
    { currentPassword: password, newPassword: password, confirmPassword: password },
    { currentPassword: password, newPassword: next, confirmPassword: next, username: 'spoofed' },
    { currentPassword: 'wrong-password', newPassword: next, confirmPassword: next },
  ]) assert.equal((await x.request('/api/password', input)).status, 400);
  assert.equal((await x.request('/api/session')).status, 200);
  const input = { currentPassword: password, newPassword: next, confirmPassword: next };
  assert.equal((await x.request('/api/password', input)).status, 429);
  x.advance(60001); assert.equal((await x.request('/api/password', input)).status, 200);
}, { persistPassword: async () => {} })));

test('concurrent password changes are serialized and login cannot create a session during a pending change', async () => {
  let entered, release; const saving = new Promise(resolve => { entered = resolve; }), gate = new Promise(resolve => { release = resolve; }); let writes = 0;
  await fixture(async x => {
    await x.login(); const next = 'isolated-concurrent-password';
    const input = { currentPassword: password, newPassword: next, confirmPassword: next };
    const pending = x.request('/api/password', input);
    try {
      await saving;
      assert.equal((await x.request('/api/password', input)).status, 409);
      assert.equal((await x.request('/api/login', { username: 'owner', password })).status, 429);
    } finally { release(); }
    assert.equal((await pending).status, 200); assert.equal(writes, 1);
    assert.equal((await x.request('/api/session')).status, 401);
    assert.equal((await x.request('/api/login', { username: 'owner', password: next })).status, 200);
  }, { persistPassword: async () => { writes++; entered(); await gate; } });
});

test('failed password persistence keeps the old login and sessions usable and hides internal errors', async () => (await fixture(async x => {
  await x.login(); const next = 'isolated-failed-save-password';
  const result = await x.request('/api/password', { currentPassword: password, newPassword: next, confirmPassword: next });
  assert.equal(result.status, 500); assert.doesNotMatch(JSON.stringify(result.value), /PRIVATE_FAILURE|scrypt\$|isolated-/);
  assert.equal((await x.request('/api/session')).status, 200);
  assert.equal((await x.request('/api/login', { username: 'owner', password: next })).status, 401);
  assert.equal((await x.request('/api/login', { username: 'owner', password })).status, 200);
}, { persistPassword: async () => { throw Error('PRIVATE_FAILURE'); } })));

test('private password overrides reject invalid files and mismatched administrator identities', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-store-'));
  const options = { dataDir: dir, username: 'owner', origin: 'https://admin.example.test', passwordHash };
  const filename = path.join(dir, 'admin-credentials.json');
  try {
    const initial = await createAdminCredentialStore(options), next = await hashPassword('isolated-stored-password');
    assert.equal(initial.passwordHash, passwordHash); await initial.persistPassword(next);
    assert.equal((await createAdminCredentialStore(options)).passwordHash, next);
    if (process.platform !== 'win32') {
      assert.equal((await stat(filename)).mode & 0o777, 0o600);
      await chmod(filename, 0o644); await assert.rejects(createAdminCredentialStore(options)); await chmod(filename, 0o600);
    }
    await assert.rejects(createAdminCredentialStore({ ...options, username: 'another' }));
    await assert.rejects(createAdminCredentialStore({ ...options, origin: 'https://other.example.test' }));
    await writeFile(filename, '{}'); await assert.rejects(createAdminCredentialStore(options));
    if (process.platform !== 'win32') {
      await rm(filename); await symlink(path.join(dir, 'missing.json'), filename);
      await assert.rejects(createAdminCredentialStore(options));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('admin user search, grant retries, device release, revoke and account state use the real service without leaking secrets', async () => (await fixture(async x => {
  await x.login();
  const users = await x.request('/api/accounts/search', { q: 'member@', page: 1, pageSize: 10 });
  assert.equal(users.status, 200); assert.equal(users.value.total, 1);
  assert.equal(users.value.items[0].state, 'active');
  assert.equal((await x.request('/api/accounts/search', { page: -1 })).status, 400);
  assert.equal((await x.request('/api/accounts/state', { state: 'disabled', reason: 'invalid input' })).status, 400);
  assert.equal((await x.request('/api/devices/release', { reason: 'invalid input' })).status, 400);
  const input = { email: x.member.account.email, requestId: randomUUID(), plan: 'monthly', countsForFallback: false, reason: '赠送测试' };
  const grant = await x.request('/api/grants/create', input);
  assert.equal(grant.status, 200); assert.equal(grant.value.grant.operator, 'owner');
  assert.equal((await x.request('/api/grants/create', input)).value.duplicate, true);
  assert.equal((await x.request('/api/grants/create', { ...input, operator: 'spoofed' })).status, 400);
  const device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proof = (await x.service.challenge({ publicKey: device.publicKey.export({ format: 'jwk' }), action: 'activate' }, x.member.session.token));
  const active = (await x.service.activate({ challengeId: proof.id, signature: sign('sha256', proofBytes(proof), { key: device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'), name: '测试平板' }, x.member.session.token));
  const devices = await x.request('/api/devices/search', { q: '测试平板' });
  assert.equal(devices.value.total, 1); assert.equal(devices.value.items[0].email, x.member.account.email);
  assert.equal((await x.request('/api/devices/release', { id: active.deviceId, reason: '更换设备' })).status, 200);
  assert.equal((await x.service.getAccount(x.member.session.token)).seatsUsed, 0);
  assert.equal((await x.request('/api/grants/revoke', { email: input.email, grantId: grant.value.grant.id, reason: '测试结束' })).status, 200);
  assert.equal((await x.service.getAccount(x.member.session.token)).entitlement.access, 'free');
  assert.equal((await x.request('/api/accounts/state', { id: x.member.account.id, state: 'disabled', reason: '风险核对' })).status, 200);
  (await assert.rejects(async () => (await x.service.getAccount(x.member.session.token)), { status: 401 }));
  const detail = await x.request('/api/accounts/detail', { email: input.email });
  assert.equal(detail.value.account.state, 'disabled');
  assert.equal(detail.value.grants[0].state, 'revoked');
  assert.equal((await x.request('/api/accounts/state', { id: x.member.account.id, state: 'active', reason: '已核实' })).status, 200);
  const audit = await x.request('/api/audit/search', {});
  assert(audit.value.items.some(row => row.action === 'admin-device-release' && row.target.includes('owner')));
  for (const value of [users.value, devices.value, detail.value, audit.value]) {
    assert.doesNotMatch(JSON.stringify(value), /password_hash|recovery_hash|public_key|credential|scrypt\$/);
  }
  assert.equal(x.service.metadata().paymentsEnabled, false);
})));

async function freePort() {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(async resolve => (await server.close(resolve))); return port;
}
test('configured administrator password changes revoke every session and survive a restart with read-only configuration', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-change-')); let app;
  try {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), port = await freePort(), adminPort = await freePort();
    await writeFile(path.join(dir, 'signing.pem'), keys.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o400 });
    await writeFile(path.join(dir, 'pepper'), 'B'.repeat(43), { mode: 0o400 });
    await writeFile(path.join(dir, 'admin.hash'), passwordHash, { mode: 0o400 });
    await writeFile(path.join(dir, 'releases.json'), '[]', { mode: 0o400 });
    const origin = `http://127.0.0.1:${adminPort}`, filename = path.join(dir, 'service.json');
    const config = JSON.stringify({ database: testDatabase(path.join(dir,'data')), mode: 'development', issuer: `http://127.0.0.1:${port}`, port, dataDir: './data', keyId: 'test', privateKeyFile: './signing.pem', authPepperFile: './pepper', releasesFile: './releases.json', admin: { origin, port: adminPort, username: 'moyuu', passwordHashFile: './admin.hash' } });
    await writeFile(filename, config, { mode: 0o400 });
    const request = async (route, input, headers = {}) => { const response = await fetch(origin + route, { method: input === undefined ? 'GET' : 'POST', headers: { Origin: origin, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: input === undefined ? undefined : JSON.stringify(input) }); return { status: response.status, cookie: (await response.headers.get('set-cookie'))?.split(';')[0], value: await response.json() }; };
    app = await startLicensingService(filename);
    const first = await request('/api/login', { username: 'moyuu', password }), second = await request('/api/login', { username: 'moyuu', password });
    const headers = { Cookie: first.cookie, 'X-CSRF-Token': first.value.csrf }, next = 'isolated-new-admin-password-2026';
    const input = { currentPassword: password, newPassword: next, confirmPassword: next };
    assert.equal((await request('/api/password', input)).status, 401);
    assert.equal((await request('/api/password', input, { ...headers, Origin: 'https://evil.example.test' })).status, 403);
    assert.equal((await request('/api/password', input, { ...headers, 'X-CSRF-Token': '' })).status, 403);
    assert.equal((await request('/api/password', { ...input, currentPassword: 'wrong-password' }, headers)).status, 400);
    assert.equal((await request('/api/session', undefined, headers)).status, 200);
    const changed = await request('/api/password', input, headers);
    assert.equal(changed.status, 200); assert.equal(changed.value.reauthenticate, true);
    assert.equal((await request('/api/session', undefined, headers)).status, 401);
    assert.equal((await request('/api/session', undefined, { Cookie: second.cookie })).status, 401);
    assert.equal((await request('/api/login', { username: 'moyuu', password })).status, 401);
    assert.equal((await request('/api/login', { username: 'moyuu', password: next })).status, 200);
    assert.equal(await readFile(filename, 'utf8'), config); assert.equal(await readFile(path.join(dir, 'admin.hash'), 'utf8'), passwordHash);
    const saved = await readFile(path.join(dir, 'data/admin-credentials.json'), 'utf8');
    assert(!saved.includes(next)); assert(!saved.includes(password));
    assert(await checkPassword(next, JSON.parse(saved).passwordHash));
    await app.close(); app = await startLicensingService(filename);
    assert.equal((await request('/api/login', { username: 'moyuu', password: next })).status, 200);
    assert.equal((await request('/api/login', { username: 'moyuu', password })).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
  } finally { await app?.close(); await rm(dir, { recursive: true, force: true }); }
});
test('optional admin configuration validates independent secrets, serves built assets and closes both listeners', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-config-')); let app;
  try {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), port = await freePort(), adminPort = await freePort();
    await writeFile(path.join(dir, 'signing.pem'), keys.privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
    await writeFile(path.join(dir, 'pepper'), 'A'.repeat(43), { mode: 0o600 });
    await writeFile(path.join(dir, 'admin.hash'), passwordHash, { mode: 0o600 });
    await writeFile(path.join(dir, 'releases.json'), '[]');
    const config = { database: testDatabase(path.join(dir,'data')), mode: 'development', issuer: `http://127.0.0.1:${port}`, port, dataDir: './data', keyId: 'test', privateKeyFile: './signing.pem', authPepperFile: './pepper', releasesFile: './releases.json' };
    const filename = path.join(dir, 'service.json'), save = () => writeFile(filename, JSON.stringify(config));
    await save(); assert.equal((await loadServiceConfig(filename)).admin, undefined);
    config.admin = { origin: `http://127.0.0.1:${adminPort}`, port: adminPort, username: 'owner', passwordHashFile: './admin.hash' };
    await save(); assert.equal((await loadServiceConfig(filename)).admin.http.username, 'owner');
    config.admin.host = '0.0.0.0'; await save(); await assert.rejects(loadServiceConfig(filename), /后台监听/);
    delete config.admin.host; config.admin.port = port; await save(); await assert.rejects(loadServiceConfig(filename), /后台监听/);
    config.admin.port = adminPort; await save();
    await writeFile(path.join(dir, 'admin.hash'), 'plaintext-password'); await assert.rejects(loadServiceConfig(filename), /密码摘要/);
    await writeFile(path.join(dir, 'admin.hash'), passwordHash);
    app = await startLicensingService(filename);
    const base = `http://127.0.0.1:${adminPort}`;
    assert.equal((await fetch(base + '/api/session')).status, 401);
    const page = await fetch(base + '/'); assert.equal(page.status, 200); assert.match(await page.text(), /启动台/);
    assert.match((await (await fetch(base + '/assets/admin.js')).headers.get('content-type')), /javascript/);
    assert.match((await (await fetch(base + '/assets/admin.css')).headers.get('content-type')), /css/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
    await app.close(); await assert.rejects(fetch(base + '/api/session'));
    app = await startLicensingService(filename); assert.equal((await fetch(base + '/api/session')).status, 401);
  } finally { await app?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('login throttling and HTTPS cookies apply to the independent administrator identity', async () => {
  const app = createAdminHttpServer({ service: {}, origin: 'https://admin.example.test', username: 'owner', passwordHash });
  try {
    const { port } = await app.listen(), base = `http://127.0.0.1:${port}`;
    const login = () => fetch(base + '/api/login', { method: 'POST', headers: { Origin: 'https://admin.example.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password }) });
    const response = await login(); assert.equal(response.status, 200);
    assert.match((await response.headers.get('set-cookie')), /^__Host-launchpad-admin=.*; Secure$/);
    for (let i = 0; i < 9; i++) assert.equal((await login()).status, 200);
    const limited = await login(); assert.equal(limited.status, 429); assert.equal((await limited.headers.get('retry-after')), '60');
    assert.throws(() => createAdminHttpServer({ service: {}, origin: 'http://admin.example.test', username: 'owner', passwordHash }), /HTTPS/);
  } finally { await app.close(); }
});

test('password setup writes only a salted hash and refuses to overwrite an existing secret', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-password-'));
  try {
    const file = path.join(dir, 'admin.hash'), command = fileURLToPath(new URL('../admin-password.mjs', import.meta.url));
    const execute = value => spawnSync(process.execPath, [command, '--output', file], { input: value + '\n', encoding: 'utf8' });
    const first = execute(password); assert.equal(first.status, 0, first.stderr);
    assert(!first.stdout.includes(password)); assert(!first.stderr.includes(password));
    const original = await readFile(file, 'utf8'); assert(await checkPassword(password, original.trim()));
    assert.equal(execute('another-isolated-admin-password').status, 1);
    assert.equal(await readFile(file, 'utf8'), original);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('NAS admin setup preserves issuing identity and settings, validates the next init and never rotates an existing admin', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-nas-admin-'));
  try {
    const issuer = 'https://license.example.test', origin = 'https://launcher-manager.moyuu.ink', username = 'moyuu';
    await initialiseDevelopmentProfile(dir, issuer);
    const original = JSON.parse(await readFile(path.join(dir, 'service.json'))), signing = await readFile(path.join(dir, 'issuer.pem'));
    const result = await configureAdmin({ directory: dir, origin, username }); assert.equal(result.created, true);
    const updated = JSON.parse(await readFile(path.join(dir, 'service.json'))), bootstrap = JSON.parse(await readFile(path.join(dir, 'admin-bootstrap.json')));
    assert.equal(updated.admin.origin, origin); assert.equal(bootstrap.username, 'moyuu');
    assert(await checkPassword(bootstrap.password, (await readFile(path.join(dir, 'admin-password.hash'), 'utf8')).trim()));
    assert(!JSON.stringify(result).includes(bootstrap.password));
    const { admin, ...retained } = updated; assert.deepEqual(retained, original);
    assert.deepEqual(await readFile(path.join(dir, 'issuer.pem')), signing);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, result.backup))), original);
    assert.equal((await initialiseDevelopmentProfile(dir, issuer)).created, false);
    assert.equal((await configureAdmin({ directory: dir, origin, username })).created, false);
    await assert.rejects(configureAdmin({ directory: dir, origin: 'https://another.example.test', username }), /已有后台/);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'admin-bootstrap.json'))), bootstrap);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
