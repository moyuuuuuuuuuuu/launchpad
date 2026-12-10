import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { randomBytes, createHash, generateKeyPairSync, verify, createPublicKey, createHmac } from 'node:crypto';
import net from 'node:net';
import https from 'node:https';
import path from 'node:path';
import os from 'node:os';
import { createAgent } from '../server.mjs';
import { createPresenceAgent } from '../presence-agent.mjs';
import { createServiceCoordinator } from '../service-coordinator.mjs';
import { callServiceRpc, serveServiceRpc } from '../service-rpc.mjs';
import { runWindowsService, validateServiceConnection } from '../windows-service.mjs';
import { createPinnedHttpsAgent } from '../tls-identity.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'lp-service-'));
const listen = agent => new Promise((resolve, reject) => { agent.server.once('error', reject); agent.server.listen(0, '127.0.0.1', resolve); });
const secret = randomBytes(32).toString('hex');
const request = (agent, route, token, method = 'GET', body, tls) => {
  const url = (tls ? 'https' : 'http') + '://127.0.0.1:' + agent.server.address().port + '/api/' + route;
  const options = { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' } };
  if (!tls) return fetch(url, { ...options, body: body === undefined ? undefined : JSON.stringify(body) }).then(async res => ({ status: res.status, value: await res.json() }));
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ...options, agent: tls }, res => { const parts = []; res.on('data', part => parts.push(part)); res.on('end', () => resolve({ status: res.statusCode, value: JSON.parse(Buffer.concat(parts)) })); });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
};
for (const secure of [false, true]) test(`pre-login ${secure ? 'pinned HTTPS' : 'retained Beta HTTP'} survives login/logoff with the same identity, token and untouched desktop stores`, async () => {
  const directory = await temp(), version = secure ? '1.0.0' : '0.4.6-beta.2', token = randomBytes(32).toString('hex');
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const config = { configurationSchema: 1, id: randomBytes(12).toString('hex'), identityKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), devices: [{ id: 'existing-controller', name: 'Phone', tokenHash: createHash('sha256').update(token).digest('hex') }], apps: [{ id: 'test-app', name: 'Test', target: 'C:\\test.exe', kind: 'path' }] };
  const original = JSON.stringify(config); await writeFile(path.join(directory, 'config.json'), original);
  const sentinels = ['scene-jobs.json', 'file-jobs.json', 'launch-history.json'];
  // Invalid sentinel JSON proves the presence process does not even open desktop stores.
  for (const name of sentinels) await writeFile(path.join(directory, name), 'desktop-only sentinel');
  let agent, tls;
  try {
    agent = await createPresenceAgent({ dataDir: directory, version, discovery: false }); await listen(agent);
    if (secure) tls = createPinnedHttpsAgent({ publicKey: keys.publicKey.export({ format: 'jwk' }), hostId: config.id });
    assert.equal((await request(agent, 'status', '', 'GET', undefined, tls)).status, 401);
    const challenge = randomBytes(32).toString('hex'), identity = (await request(agent, 'info?challenge=' + challenge, '', 'GET', undefined, tls)).value;
    assert.equal(identity.id, config.id); assert.deepEqual(identity.publicKey, keys.publicKey.export({ format: 'jwk' }));
    assert(verify('sha256', Buffer.from('launchpad:' + config.id + ':' + challenge), { key: createPublicKey({ key: identity.publicKey, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(identity.proof, 'base64')));
    const status = await request(agent, 'status', token, 'GET', undefined, tls);
    assert.equal(status.status, 200); assert.equal(status.value.desktopSession.available, false); assert.equal(status.value.audio.available, false);
    for (const [route, method] of [['launch','POST'], ['action','POST'], ['switcher','POST'], ['clipboard','GET'], ['files','POST'], ['scene-jobs','POST']]) {
      const blocked = await request(agent, route, token, method, method === 'POST' ? { appId: 'test-app', action: 'desktop' } : undefined, tls);
      assert.equal(blocked.status, 423, route); assert.match(blocked.value.error, /登录/);
    }
    await assert.rejects(createAgent({ dataDir: directory, version, discovery: false }), { code: 'ELAUNCHPADINUSE' });
    const certificate = secure ? await readFile(path.join(directory, 'tls-certificate.json'), 'utf8') : null;
    await agent.close(); agent = null;
    assert.equal(await readFile(path.join(directory, 'config.json'), 'utf8'), original);
    for (const name of sentinels) { assert.equal(await readFile(path.join(directory, name), 'utf8'), 'desktop-only sentinel'); await rm(path.join(directory, name)); }
    let launches = 0;
    const platform = { system: { name: 'Windows fixture', os: 'windows' }, actions: ['desktop'], listInstalledApps: async () => [], getAudio: async () => ({ available: true }), launchApp: async () => { launches++; return { mode: 'launched' }; } };
    agent = await createAgent({ dataDir: directory, version, discovery: false, platform }); await listen(agent);
    assert.equal(agent.info().id, config.id); assert.deepEqual(agent.info().publicKey, identity.publicKey);
    assert.equal((await request(agent, 'status', token, 'GET', undefined, tls)).status, 200);
    assert.equal((await request(agent, 'launch', token, 'POST', { appId: 'test-app' }, tls)).status, 200); assert.equal(launches, 1);
    if (secure) assert.equal(await readFile(path.join(directory, 'tls-certificate.json'), 'utf8'), certificate);
    await agent.revokeDevice('existing-controller'); await agent.close(); agent = null;
    agent = await createPresenceAgent({ dataDir: directory, version, discovery: false }); await listen(agent);
    assert.equal((await request(agent, 'status', token, 'GET', undefined, tls)).status, 401, 'desktop revocation remains effective after logoff');
    assert.equal(agent.info().id, config.id);
  } finally { tls?.destroy(); await agent?.close(); await rm(directory, { recursive: true, force: true }); }
});

test('presence refuses to invent an identity if the original configuration is missing', async () => {
  const directory = await temp();
  try { await assert.rejects(createPresenceAgent({ dataDir: directory, version: '0.4.6-beta.2', discovery: false }), { code: 'ENOENT' }); await assert.rejects(readFile(path.join(directory, 'config.json')), { code: 'ENOENT' }); }
  finally { await rm(directory, { recursive: true, force: true }); }
});

test('handoff waits for full close, rejects a second session, reclaims after crash, and never bypasses the directory lock', async () => {
  let time = 0, starts = 0, closes = 0, locked = false, finishClose;
  const coordinator = createServiceCoordinator({ now: () => time, leaseMs: 100,
    startPresence: async () => { if (locked) throw Object.assign(new Error('in use'), { code: 'ELAUNCHPADINUSE' }); starts++; return { close: async () => { closes++; if (finishClose) await finishClose; } }; } });
  const a = 'a'.repeat(32), b = 'b'.repeat(32);
  await coordinator.tick(); assert.equal(coordinator.snapshot().mode, 'pre-login');
  let resolve; finishClose = new Promise(done => resolve = done);
  let claimed = false; const pending = coordinator.dispatch({ op: 'claim', leaseId: a, pid: 123 }).then(() => claimed = true);
  await Promise.resolve(); await Promise.resolve(); assert.equal(claimed, false); resolve(); await pending; finishClose = null;
  assert.equal(closes, 1); assert.equal(coordinator.snapshot().mode, 'desktop');
  await assert.rejects(coordinator.dispatch({ op: 'claim', leaseId: b, pid: 456 }), { code: 'SESSION_BUSY' });
  time = 80; await coordinator.dispatch({ op: 'heartbeat', leaseId: a }); time = 120; await coordinator.tick(); assert.equal(starts, 1);
  locked = true; time = 250; await coordinator.tick(); assert.equal(coordinator.snapshot().mode, 'waiting'); assert.equal(starts, 1);
  locked = false; await coordinator.tick(); assert.equal(starts, 2);
  await coordinator.dispatch({ op: 'claim', leaseId: b, pid: 456 });
  await assert.rejects(coordinator.dispatch({ op: 'release', leaseId: a }), { code: 'LEASE_EXPIRED' });
  await coordinator.dispatch({ op: 'release', leaseId: b }); await coordinator.tick(); assert.equal(starts, 3);
  await coordinator.close(); assert.equal(closes, 3);
});

test('local service RPC mutually authenticates endpoints and rejects replayed, stale and foreign requests', async () => {
  const directory = await temp(), endpoint = path.join(directory, 'rpc.sock'); let calls = 0;
  const server = await serveServiceRpc({ endpoint, secret, dispatch: async request => { calls++; return { mode: request.op }; } });
  const raw = envelope => new Promise(resolve => { const socket = net.createConnection(endpoint); let output = ''; socket.on('connect', () => socket.write(JSON.stringify(envelope) + '\n')); socket.on('data', part => output += part); socket.on('error', () => resolve(output)); socket.on('end', () => resolve(output)); });
  try {
    assert.deepEqual(await callServiceRpc({ endpoint, secret, request: { op: 'status' } }), { mode: 'status' });
    await assert.rejects(callServiceRpc({ endpoint, secret: '0'.repeat(64), request: { op: 'claim' } }), /身份验证/);
    const envelope = at => { const body = JSON.stringify({ id: 'f'.repeat(32), at, request: { op: 'status' } }); return { body, mac: createHmac('sha256', Buffer.from(secret, 'hex')).update('launchpad-service-v1:request:' + body).digest('hex') }; };
    const valid = envelope(Date.now()); assert.match(await raw(valid), /response|body/); assert.equal(await raw(valid), '');
    assert.equal(await raw(envelope(Date.now() - 60000)), ''); assert.equal(calls, 2);
  } finally { await server.close(); await rm(directory, { recursive: true, force: true }); }
});

test('the service runner retains its local endpoint while desktop owns the LAN listener', async () => {
  const directory = await temp(), connection = { endpoint: path.join(directory, 'runner.sock'), secret }; let starts = 0, stops = 0;
  const service = await runWindowsService({ connection, startPresence: async () => { starts++; return { close: async () => stops++ }; } });
  const call = request => callServiceRpc({ ...connection, request });
  try {
    assert.equal((await call({ op: 'status' })).mode, 'pre-login');
    await call({ op: 'claim', leaseId: 'a'.repeat(32), pid: 123 }); assert.equal(stops, 1);
    assert.equal((await call({ op: 'status' })).mode, 'desktop');
    await call({ op: 'release', leaseId: 'a'.repeat(32) }); await service.coordinator.tick(); assert.equal(starts, 2);
  } finally { await service.stop(); await rm(directory, { recursive: true, force: true }); }
});

test('service connection validates Windows local paths, owner SID, secret and fixed pipe namespace', () => {
  const value = { schema: 1, enabled: true, version: '0.4.6-beta.2', ownerSid: 'S-1-5-21-1-2-3-1001', dataDir: 'C:\\Users\\test\\AppData\\Roaming\\LaunchpadAgent', endpoint: '\\\\.\\pipe\\launchpad-service-' + 'a'.repeat(32), secret, port: 43120 };
  assert.equal(validateServiceConnection(value), value);
  for (const changes of [{ dataDir: '\\\\nas\\data' }, { ownerSid: 'S-1-5-18' }, { endpoint: '\\\\.\\pipe\\other' }, { secret: 'short' }, { port: 80 }]) assert.throws(() => validateServiceConnection({ ...value, ...changes }));
});
test('desktop lease uses the packaged agent modules and releases control back to the service', async () => {
  const directory = await temp(), connection = { endpoint: path.join(directory, 'desktop.sock'), secret };
  const service = await runWindowsService({ connection, startPresence: async () => ({ close: async () => {} }) });
  const { createLease } = createRequire(import.meta.url)('../../desktop/windows-service.cjs');
  const lease = await createLease({ connection, resources: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..') });
  try {
    await lease.acquire(); assert.equal(lease.state().running, true); assert.equal(service.coordinator.snapshot().mode, 'desktop');
    await lease.release(); await service.coordinator.tick(); assert.equal(service.coordinator.snapshot().mode, 'pre-login');
  } finally { lease.dispose(); await service.stop(); await rm(directory, { recursive: true, force: true }); }
});
