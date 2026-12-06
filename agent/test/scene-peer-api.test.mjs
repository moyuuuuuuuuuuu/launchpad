import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { createAgent } from '../server.mjs';
import { signLicense } from '../license-credentials.mjs';
import { signSceneEnvelope, verifySceneEnvelope } from '../scene-peer.mjs';

const at = '2027-01-10T00:00:00.000Z';
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const id = () => randomBytes(16).toString('hex');
async function until(check) {
  for (let i = 0; i < 400; i++) { const result = await check(); if (result) return result; await new Promise(done => setTimeout(done, 5)); }
  throw new Error('HTTP peer state did not settle');
}
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-scene-peer-api-'));
  const hosts = new Map(), calls = [], launchHooks = new Map(), pendingReleases = [];
  let fetchHook, licenseClock = at;
  const stop = async label => {
    const host = hosts.get(label); if (!host) return;
    const jobsClosed = host.agent.sceneJobs.close(), peerClosed = host.agent.scenePeer.close();
    await Promise.all([jobsClosed, peerClosed]);
    if (host.agent.server.listening) await new Promise(done => host.agent.server.close(done));
  };
  const start = async (label, port = 0) => {
    await stop(label);
    const dir = path.join(dataDir, label); await mkdir(dir, { recursive: true });
    const platform = { system: { os: 'test', name: label }, actions: ['lock', 'volume'], getAudio: async () => ({ available: false }),
      listInstalledApps: async () => [{ id: 'editor', name: 'Editor', target: '/fixture/editor' }, { id: 'game', name: 'Game', target: '/fixture/game' }],
      launchApp: async app => { calls.push({ host: label, type: 'launch', value: app.id }); return launchHooks.has(label) ? launchHooks.get(label)(app) : { mode: 'launched' }; },
      performAction: async (type, value) => { calls.push({ host: label, type, value }); },
      setMicrophoneMuted: async value => { calls.push({ host: label, type: 'micMute', value }); return { muted: value }; } };
    const agent = await createAgent({ dataDir: dir, receiveDir: path.join(dir, 'received'), platform, discovery: false, pairCode: '123456',
      licensePublicKeys: { 'test-only': keys.publicKey }, licenseVersion: '1.0.0', licenseNow: () => licenseClock,
      sceneNow: () => Date.parse(at), sceneTimings: { requestTimeout: 200, pollInterval: 5, operationTimeout: 500 },
      sceneFetch: async (...args) => fetchHook ? fetchHook(...args) : fetch(...args) });
    await new Promise(done => agent.server.listen(port, '127.0.0.1', done));
    const address = `http://127.0.0.1:${agent.server.address().port}`;
    const request = (route, method = 'GET', body, token) => fetch(address + '/api/' + route, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const host = { agent, address, request, dir, port: agent.server.address().port }; hosts.set(label, host); return host;
  };
  const pair = async host => (await host.request('pair', 'POST', { code: '123456', name: '测试平板' })).json();
  const activate = async (host, token) => {
    const credential = signLicense({ claims: { schema: 1, product: 'launchpad-pro', licenseId: 'test-license', subjectId: 'test-customer', deviceId: 'test-controller',
      issuedAt: at, subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: null }, privateKey: keys.privateKey, keyId: 'test-only' });
    assert.equal((await host.request('license', 'POST', { controllerId: 'test-controller', credential }, token)).status, 200);
  };
  const grant = async (target, targetPair, coordinatorPair, jobId, steps, attempts = {}) => {
    const response = await target.request('scene-grants', 'POST', { requestId: id(), jobId, coordinatorId: coordinatorPair.id, coordinatorKey: coordinatorPair.publicKey,
      expiresAt: '2027-01-10T02:00:00.000Z', scope: steps.flatMap((step, index) => step.hostId === targetPair.id && step.type !== 'wait' ? [{ index, attempt: attempts[index] || 1, step }] : []) }, targetPair.token);
    assert.equal(response.status, 200, await response.clone().text());
    const { credential } = await response.json();
    return { address: target.address, publicKey: targetPair.publicKey, credential };
  };
  const job = async (source, paired, jobId) => (await (await source.request(`scene-jobs/${jobId}`, 'GET', undefined, paired.token)).json()).job;
  const pendingLaunch = label => {
    let resolve;
    const promise = new Promise(done => { resolve = done; }); pendingReleases.push(resolve); launchHooks.set(label, () => promise);
    return () => { resolve({ mode: 'launched' }); launchHooks.delete(label); };
  };
  try { await fn({ start, stop, pair, activate, grant, job, calls, pendingLaunch, setFetch: value => { fetchHook = value; }, setLicenseClock: value => { licenseClock = value; } }); }
  finally {
    for (const release of pendingReleases) release({ mode: 'launched' });
    await Promise.all([...hosts.keys()].map(stop)); await rm(dataDir, { recursive: true, force: true });
  }
}

test('two real HTTP agents execute a mixed scene in order using signed per-task scope and no shared tablet tokens', async () => temporary(async ({ start, pair, activate, grant, job, calls, setFetch }) => {
  const source = await start('source'), target = await start('target'), c = await pair(source), t = await pair(target);
  await activate(source, c.token);
  const steps = [{ type: 'launch', value: 'editor', hostId: c.id }, { type: 'launch', value: 'game', hostId: t.id },
    { type: 'volume', value: 30, hostId: c.id }, { type: 'micMute', value: true, hostId: t.id }];
  const jobId = id(), delegated = await grant(target, t, c, jobId, steps), outgoing = [];
  assert(verifySceneEnvelope(delegated.credential, t.publicKey));
  setFetch(async (...args) => { outgoing.push(args[1].body); assert.equal(args[1].headers.Authorization, undefined); return fetch(...args); });
  const input = { requestId: id(), jobId, scene: { id: 'work', name: '开始工作', steps }, delegations: [{ ...delegated, token: t.token }] };
  const accepted = await source.request('scene-jobs', 'POST', input, c.token);
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).job.id, jobId);
  await until(async () => (await job(source, c, jobId)).status === 'succeeded');
  assert.deepEqual(calls, [{ host: 'source', type: 'launch', value: 'editor' }, { host: 'target', type: 'launch', value: 'game' },
    { host: 'source', type: 'volume', value: 30 }, { host: 'target', type: 'micMute', value: true }]);
  await until(async () => (await (await target.request('scene-grants', 'GET', undefined, t.token)).json()).grants[0].revoked);
  assert.equal((await source.request('scene-jobs', 'POST', input, c.token)).status, 200);
  const visible = await job(source, c, jobId);
  assert(!JSON.stringify(visible).includes('signature'));
  assert.equal(visible.targets[0].hostId, t.id);
  const disk = await readFile(path.join(source.dir, 'scene-jobs.json'), 'utf8');
  assert(!disk.includes(t.token)); assert(!disk.includes(c.token));
  assert(outgoing.length >= 3);
  assert(outgoing.every(text => !text.includes(t.token) && !text.includes(c.token)));
}));

test('a lost real HTTP execute response is recovered from the signed receipt without launching twice', async () => temporary(async ({ start, pair, activate, grant, job, calls, setFetch }) => {
  const source = await start('source'), target = await start('target'), c = await pair(source), t = await pair(target);
  await activate(source, c.token);
  const jobId = id(), steps = [{ type: 'launch', value: 'editor', hostId: t.id }], delegated = await grant(target, t, c, jobId, steps);
  let dropped = false;
  setFetch(async (...args) => {
    const response = await fetch(...args);
    if (!dropped && JSON.parse(args[1].body).payload.op === 'execute') { dropped = true; await response.text(); throw new Error('simulated response loss'); }
    return response;
  });
  assert.equal((await source.request('scene-jobs', 'POST', { jobId, requestId: id(), scene: { id: 'work', name: '跨电脑工作', steps }, delegations: [delegated] }, c.token)).status, 200);
  await until(async () => (await job(source, c, jobId)).status === 'succeeded');
  assert.equal(calls.length, 1);
  assert.equal(dropped, true);
}));

test('stopping a mixed HTTP job cancels later steps and revokes delegated authority', async () => temporary(async ({ start, pair, activate, grant, job, calls }) => {
  const source = await start('source'), target = await start('target'), c = await pair(source), t = await pair(target);
  await activate(source, c.token);
  const jobId = id(), steps = [{ type: 'launch', value: 'editor', hostId: t.id }, { type: 'wait', value: 60, hostId: c.id }, { type: 'lock', hostId: t.id }];
  const delegated = await grant(target, t, c, jobId, steps);
  assert.equal((await source.request('scene-jobs', 'POST', { jobId, requestId: id(), scene: { id: 'work', name: '跨电脑工作', steps }, delegations: [delegated] }, c.token)).status, 200);
  await until(async () => (await job(source, c, jobId)).cursor === 1);
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'stop' }, c.token)).status, 200);
  await until(async () => (await job(source, c, jobId)).revocation?.revoked.includes(t.id));
  const grants = await (await target.request('scene-grants', 'GET', undefined, t.token)).json();
  assert.equal(grants.grants[0].revoked, true);
  assert.equal(calls.length, 1);
}));

test('target restart makes the in-flight result uncertain even with skip policy; repeating requires new explicit scope', async () => temporary(async ({ start, pair, activate, grant, job, calls, pendingLaunch }) => {
  const source = await start('source'); let target = await start('target');
  const c = await pair(source), t = await pair(target); await activate(source, c.token);
  const release = pendingLaunch('target'), jobId = id(), steps = [{ type: 'launch', value: 'editor', hostId: t.id }, { type: 'lock', hostId: c.id }];
  const delegated = await grant(target, t, c, jobId, steps);
  assert.equal((await source.request('scene-jobs', 'POST', { jobId, requestId: id(), scene: { id: 'work', name: '跨电脑工作', policy: 'skip', steps }, delegations: [delegated] }, c.token)).status, 200);
  await until(() => calls.length === 1);
  const closed = target.agent.scenePeer.close(); release(); await closed;
  target = await start('target', target.port);
  await until(async () => (await job(source, c, jobId)).status === 'interrupted');
  const interrupted = await job(source, c, jobId);
  assert.equal(interrupted.steps[0].status, 'unknown'); assert.equal(interrupted.cursor, 0);
  assert.equal(calls.length, 1);
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'resume', requestId: id() }, c.token)).status, 400);
  const read = await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'reconcile', requestId: id() }, c.token);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).job.steps[0].status, 'unknown');
  const retry = { action: 'retry', requestId: id(), confirmRepeat: true };
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', retry, c.token)).status, 400, 'old grant cannot authorize attempt two');
  const renewed = await grant(target, t, c, jobId, steps, { 0: 2 });
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { ...retry, delegations: [renewed] }, c.token)).status, 200);
  await until(async () => (await job(source, c, jobId)).status === 'succeeded');
  assert.deepEqual(calls.map(call => call.type), ['launch', 'launch', 'lock']);
}));

test('target pairing revocation blocks a previously signed delegation and leaves later coordinator steps untouched', async () => temporary(async ({ start, pair, activate, grant, job, calls }) => {
  const source = await start('source'), target = await start('target'), c = await pair(source), t = await pair(target);
  await activate(source, c.token);
  const jobId = id(), steps = [{ type: 'launch', value: 'editor', hostId: t.id }, { type: 'lock', hostId: c.id }];
  const delegated = await grant(target, t, c, jobId, steps);
  await target.agent.revokeDevice(t.deviceId);
  assert.equal((await source.request('scene-jobs', 'POST', { jobId, requestId: id(), scene: { id: 'work', name: '跨电脑工作', steps }, delegations: [delegated] }, c.token)).status, 200);
  await until(async () => (await job(source, c, jobId)).status === 'interrupted');
  assert.equal(calls.length, 0);
  assert.equal((await job(source, c, jobId)).steps[0].status, 'unknown', 'an unsigned denial is not a verified execution outcome');
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'stop' }, c.token)).status, 200);
}));

test('coordinator restart can reconcile a completed target receipt without Pro or repeating it, while remaining steps stay paused', async () => temporary(async ({ start, stop, pair, activate, grant, job, calls, pendingLaunch, setLicenseClock }) => {
  let source = await start('source'); const target = await start('target'), c = await pair(source), t = await pair(target);
  await activate(source, c.token);
  const release = pendingLaunch('target'), jobId = id(), steps = [{ type: 'launch', value: 'editor', hostId: t.id }, { type: 'lock', hostId: c.id }];
  const delegated = await grant(target, t, c, jobId, steps);
  assert.equal((await source.request('scene-jobs', 'POST', { jobId, requestId: id(), scene: { id: 'work', name: '跨电脑工作', steps }, delegations: [delegated] }, c.token)).status, 200);
  await until(() => calls.length === 1);
  await stop('source'); release();
  await until(async () => JSON.parse(await readFile(path.join(target.dir, 'scene-peer.json'), 'utf8')).receipts[0].status === 'succeeded');
  setLicenseClock('2029-01-10T00:00:00.000Z');
  source = await start('source');
  assert.equal((await job(source, c, jobId)).steps[0].status, 'unknown');
  assert.equal((await (await source.request('license', 'GET', undefined, c.token)).json()).canUsePro, false);
  const response = await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'reconcile', requestId: id() }, c.token);
  assert.equal(response.status, 200);
  const result = (await response.json()).job;
  assert.equal(result.steps[0].status, 'succeeded'); assert.equal(result.cursor, 1); assert.equal(result.status, 'interrupted');
  assert.equal(calls.length, 1);
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'resume', requestId: id() }, c.token)).status, 403);
  assert.equal((await source.request(`scene-jobs/${jobId}`, 'POST', { action: 'stop' }, c.token)).status, 200);
}));

test('file trust alone cannot call the scene peer endpoint; unauthenticated tablets cannot issue scope', async () => temporary(async ({ start, pair, calls }) => {
  const source = await start('source'), target = await start('target'), c = await pair(source), t = await pair(target);
  assert.equal((await target.request('scene-grants')).status, 401);
  assert.equal((await target.request('scene-grants', 'POST', {})).status, 401);
  const registration = await target.request('file-mesh/peers', 'POST', { peers: [{ id: c.id, name: c.name, address: source.address, publicKey: c.publicKey }] }, t.token);
  assert.equal(registration.status, 200);
  const config = JSON.parse(await readFile(path.join(source.dir, 'config.json'), 'utf8'));
  const payload = { version: 1, kind: 'request', from: c.id, to: t.id, grantId: id(), jobId: id(), nonce: id(), at: Date.parse(at), op: 'execute', index: 0, attempt: 1 };
  const response = await target.request('scene-peer', 'POST', signSceneEnvelope(payload, config.identityKey));
  assert.equal(response.status, 403);
  assert.equal(calls.length, 0);
}));
