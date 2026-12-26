import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMailDelivery } from '../mail-delivery.mjs';
import { loadServiceConfig } from '../config.mjs';
import { createLicensingService } from '../service.mjs';

const token = 'isolated-test-project-token-not-a-real-credential';
const endpoint = 'https://mail.example.test/v1/send';
const message = { messageId: 'email_fixture_20261206', email: 'isolated@example.test', purpose: 'register', code: '123456', expiresAt: '2026-12-06T12:10:00.000Z' };
const json = value => Response.json(value);

test('both mail protocols submit the intended body once with a stable idempotency key', async () => {
  const received = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    received.push({ body: JSON.parse(body), headers: req.headers, path: req.url, method: req.method });
    res.writeHead(202, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'provider-fixture-uuid', accepted: true }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const fetchImpl = (url, options) => {
      assert.equal(url.href, endpoint); assert.equal(options.redirect, 'error');
      return fetch('http://127.0.0.1:' + server.address().port + url.pathname, options);
    };
    await createMailDelivery({ endpoint, token, fetchImpl })(message);
    await createMailDelivery({ endpoint, token, protocol: 'project-mail', fetchImpl })({ ...message, purpose: 'recover', unexpectedPrivateField: 'never-send-this' });
    assert.equal(received.length, 2);
    for (const request of received) {
      assert.equal(request.method, 'POST'); assert.equal(request.path, '/v1/send');
      assert.equal(request.headers.authorization, 'Bearer ' + token);
      assert.equal(request.headers['idempotency-key'], message.messageId);
      assert(!JSON.stringify(request.body).includes(token)); assert(!JSON.stringify(request.body).includes('never-send-this'));
    }
    assert.deepEqual(received[0].body, message);
    assert.equal(received[1].body.to, message.email); assert.match(received[1].body.subject, /启动台.*找回账户/);
    assert(received[1].body.text.includes(message.code)); assert(received[1].body.text.includes(message.expiresAt));
    assert.equal(received[1].body.from, undefined); assert.equal(received[1].body.html, undefined);
  } finally { server.closeAllConnections(); await new Promise(async resolve => (await server.close(resolve))); }
});

test('mail endpoints, protocol names and project tokens are validated before any request', () => {
  for (const bad of ['http://mail.example.test/v1/send', 'https://user:secret@mail.example.test/v1/send', endpoint + '?secret=x', endpoint + '#x', 'invalid'])
    assert.throws(() => createMailDelivery({ endpoint: bad, token }), /HTTPS/);
  assert.throws(() => createMailDelivery({ endpoint, token, protocol: 'resend' }), /协议/);
  for (const bad of ['short', 'a'.repeat(32) + '\n', 'x'.repeat(2049)]) assert.throws(() => createMailDelivery({ endpoint, token: bad }), /认证/);
  for (const bad of ['!'.repeat(43), 'a'.repeat(129)]) assert.throws(() => createMailDelivery({ endpoint, token: bad, protocol: 'project-mail' }), /认证/);
});

test('invalid recipients and verification contents never reach a mail provider', async () => {
  let calls = 0; const deliver = createMailDelivery({ endpoint, token, fetchImpl: async () => { calls++; return json({ accepted: true }); } });
  for (const changes of [{ email: 'a@example.test,b@example.test' }, { email: '<a@example.test>' }, { email: 'a\r\nBcc:b@example.test' },
    { purpose: 'billing' }, { code: 123456 }, { code: '123456\n' }, { messageId: 'x\r\nInjected:1' }, { messageId: 123 }, { expiresAt: 'invalid' }])
    await assert.rejects(deliver({ ...message, ...changes }), /内容无效/);
  assert.equal(calls, 0);
});

test('malformed, HTML, oversized and unconfirmed success responses cannot report mail accepted', async () => {
  const responses = [() => json({ accepted: false }), () => json([]), () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    () => new Response('{"accepted":true}', { headers: { 'Content-Type': 'text/html' } }),
    () => json({ accepted: true, padding: 'x'.repeat(1024) }), () => new Response(null, { status: 204 })];
  for (const make of responses) {
    let calls = 0;
    await assert.rejects(createMailDelivery({ endpoint, token, fetchImpl: async () => { calls++; return make(); } })(message), /未确认/);
    assert.equal(calls, 1);
  }
  for (const [status, value] of [[200, { id: 'fixture' }], [202, { id: '' }], [202, { accepted: true }], [202, { id: 'unsafe\nvalue' }]])
    await assert.rejects(createMailDelivery({ endpoint, token, protocol: 'project-mail', fetchImpl: async () => Response.json(value, { status }) })(message), /未确认/);
});

test('provider errors are redacted, not retried, and rejected response streams are cancelled', async () => {
  let cancelled = 0, calls = 0;
  const response = new Response(new ReadableStream({ cancel() { cancelled++; } }), { status: 429, headers: { 'Content-Type': 'application/json' } });
  const deliver = createMailDelivery({ endpoint, token, fetchImpl: async () => { calls++; return response; } });
  await assert.rejects(deliver(message), { message: '邮件发送未确认，请稍后重试' }); assert.equal(calls, 1); assert.equal(cancelled, 1);
  await assert.rejects(createMailDelivery({ endpoint, token, fetchImpl: async () => { throw new Error(token + message.code + message.email); } })(message),
    { message: '邮件发送未确认，请稍后重试' });
  const large = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1025)); }, cancel() { cancelled++; } }), { headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(createMailDelivery({ endpoint, token, fetchImpl: async () => large })(message), /未确认/); assert.equal(cancelled, 2);
});

test('timeout covers a response body that stalls after the HTTP headers without a resend', async () => {
  let calls = 0;
  const server = createServer((req, res) => { calls++; req.resume(); res.writeHead(202, { 'Content-Type': 'application/json' }); res.flushHeaders(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    // Leave room for the local connection under concurrent native builds; still stall the body.
    const deliver = createMailDelivery({ endpoint, token, timeoutMs: 1000, fetchImpl: (_url, options) => fetch('http://127.0.0.1:' + server.address().port, options) });
    await assert.rejects(deliver(message), /未确认/); assert.equal(calls, 1);
  } finally { server.closeAllConnections(); await new Promise(async resolve => (await server.close(resolve))); }
});

test('configuration retains the original protocol and explicitly supports the existing project mail service', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'launchpad-mail-config-'));
  try {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    await writeFile(path.join(root, 'issuer.pem'), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    await writeFile(path.join(root, 'pepper'), randomBytes(32).toString('base64url'), { mode: 0o600 });
    await writeFile(path.join(root, 'mail-token'), token, { mode: 0o600 }); await writeFile(path.join(root, 'releases.json'), '[]');
    const config = { database: testDatabase(path.join(root,'data')), mode: 'development', issuer: 'https://license.example.test', dataDir: 'data', keyId: 'fixture', privateKeyFile: 'issuer.pem', authPepperFile: 'pepper', releasesFile: 'releases.json' };
    const filename = path.join(root, 'service.json'), load = async () => { await writeFile(filename, JSON.stringify(config)); return loadServiceConfig(filename); };
    assert.equal((await load()).service.deliverCode, undefined);
    config.mail = { endpoint, tokenFile: 'mail-token' }; assert.equal(typeof (await load()).service.deliverCode, 'function');
    config.mail.protocol = 'project-mail'; assert.equal(typeof (await load()).service.deliverCode, 'function');
    config.mail.protocol = 'unknown'; await assert.rejects(load(), /协议/); config.mail.protocol = 'project-mail';
    config.mail.unrecognized = true; await assert.rejects(load(), /配置/); delete config.mail.unrecognized;
    if (process.platform !== 'win32') { await chmod(path.join(root, 'mail-token'), 0o644); await assert.rejects(load(), /600/); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a provider submission without confirmation cannot leave a usable registration challenge', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'launchpad-mail-unconfirmed-'));
  let service, submitted;
  try {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    service = await createLicensingService({ database: testDatabase(root), dataDir: root, privateKey: keys.privateKey, keyId: 'fixture', authPepper: 'isolated-mail-pepper-not-production', issuer: 'https://license.example.test', paymentWorker: false,
      deliverCode: createMailDelivery({ endpoint, token, fetchImpl: async (_url, options) => { submitted = JSON.parse(options.body); return json({ accepted: false }); } }) });
    await assert.rejects(service.requestCode({ email: message.email, purpose: 'register' }), { status: 503 });
    await assert.rejects(service.register({ challengeId: submitted.messageId, code: submitted.code, password: 'isolated-registration-password-2026' }), { status: 403 });
  } finally { await service?.close(); await rm(root, { recursive: true, force: true }); }
});
