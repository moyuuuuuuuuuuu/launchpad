import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createAgent } from '../server.mjs';
import { signLicense } from '../license-credentials.mjs';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const at = '2027-01-10T00:00:00.000Z';
const credential = () => signLicense({ claims: { schema: 1, product: 'launchpad-pro', licenseId: 'license-one', subjectId: 'customer-one',
  deviceId: 'controller-one', issuedAt: at, subscriptionUntil: '2027-02-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: null }, privateKey: keys.privateKey, keyId: 'test-only' });
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise(done => setTimeout(done, 5)); }
  throw new Error('HTTP job state did not settle');
}
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-scene-jobs-api-'));
  let agent, clock = at;
  const calls = [];
  const platform = { system: { os: 'test', name: 'Scene Test PC' }, actions: ['lock'], getAudio: async () => ({ available: false }),
    listInstalledApps: async () => [{ id: 'editor', name: 'Editor', target: '/fixture/Editor.app' }],
    launchApp: async app => { calls.push(app.id); return { mode: 'launched' }; }, performAction: async action => { calls.push(action); } };
  const stop = async () => {
    if (!agent) return;
    await agent.sceneJobs.close();
    if (agent.server.listening) await new Promise(done => agent.server.close(done));
  };
  const start = async () => {
    await stop();
    agent = await createAgent({ dataDir, receiveDir: path.join(dataDir, 'received'), platform, discovery: false, pairCode: '123456',
      licensePublicKeys: { 'test-only': keys.publicKey }, licenseVersion: '1.0.0', licenseNow: () => clock });
    await new Promise(done => agent.server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${agent.server.address().port}/api/`;
    const request = async (route, method = 'GET', body, token) => fetch(base + route, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { agent, request };
  };
  try { await fn({ start, dataDir, calls, setClock: value => { clock = value; } }); }
  finally { await stop(); await rm(dataDir, { recursive: true, force: true }); }
}
async function pair(request) { return (await request('pair', 'POST', { code: '123456', name: '测试平板' })).json(); }
async function activate(request, token) {
  const result = await request('license', 'POST', { controllerId: 'controller-one', credential: credential() }, token);
  assert.equal(result.status, 200);
}
const scene = (hostId, steps = [{ type: 'launch', value: 'editor', hostId }]) => ({ id: 'work', name: '开始工作', steps });
const input = value => ({ requestId: 'scene-request-0001', scene: value });

test('HTTP jobs require pairing and Pro; existing free commands remain available', async () => temporary(async ({ start, calls }) => {
  const { request } = await start();
  assert.equal((await request('scene-jobs')).status, 401);
  assert.equal((await request('scene-jobs', 'POST', {})).status, 401);
  const paired = await pair(request);
  assert.equal((await request('scene-jobs', 'POST', input(scene(paired.id)), paired.token)).status, 403);
  assert.equal((await request('execute', 'POST', { key: 'free-command-0001', step: { type: 'launch', value: 'editor' } }, paired.token)).status, 200);
  assert.deepEqual(calls, ['editor']);
}));

test('real HTTP and signed activation run one copied scene, isolate history and recover it after restart', async () => temporary(async ({ start, calls }) => {
  let { request } = await start();
  const paired = await pair(request), other = await pair(request);
  await activate(request, paired.token);
  const body = input(scene(paired.id));
  const [first, repeated] = await Promise.all([request('scene-jobs', 'POST', body, paired.token), request('scene-jobs', 'POST', body, paired.token)]);
  assert.equal(first.status, 200); assert.equal(repeated.status, 200);
  const { job } = await first.json(); assert.equal((await repeated.json()).job.id, job.id);
  await until(async () => (await (await request(`scene-jobs/${job.id}`, 'GET', undefined, paired.token)).json()).job.status === 'succeeded');
  assert.deepEqual(calls, ['editor']);
  assert.equal((await (await request('scene-jobs', 'GET', undefined, other.token)).json()).jobs.length, 0);
  assert.equal((await request(`scene-jobs/${job.id}`, 'GET', undefined, other.token)).status, 404);
  assert.equal((await request(`scene-jobs/${job.id}`, 'POST', { action: 'stop' }, other.token)).status, 404);
  ({ request } = await start());
  const restored = await (await request(`scene-jobs/${job.id}`, 'GET', undefined, paired.token)).json();
  assert.equal(restored.job.status, 'succeeded');
  assert(!JSON.stringify(restored).includes('lp1.'));
  assert(!JSON.stringify(restored).includes(paired.token));
  assert.equal((await request('scene-jobs', 'POST', body, paired.token)).status, 200);
  assert.deepEqual(calls, ['editor']);
}));

test('after signed subscription expiry, history and stop work but new execution/resume do not', async () => temporary(async ({ start, calls, setClock }) => {
  const { request } = await start();
  const paired = await pair(request); await activate(request, paired.token);
  const body = input(scene(paired.id, [{ type: 'wait', value: 60, hostId: paired.id }, { type: 'launch', value: 'editor', hostId: paired.id }]));
  const { job } = await (await request('scene-jobs', 'POST', body, paired.token)).json();
  assert.equal((await request(`scene-jobs/${job.id}`, 'POST', { action: 'pause', requestId: 'pause-request-0001' }, paired.token)).status, 200);
  await until(async () => (await (await request(`scene-jobs/${job.id}`, 'GET', undefined, paired.token)).json()).job.steps[0].status !== 'running');
  setClock('2027-02-11T00:00:00.000Z');
  assert.equal((await request(`scene-jobs/${job.id}`, 'POST', { action: 'resume', requestId: 'resume-request-0001' }, paired.token)).status, 403);
  assert.equal((await request('scene-jobs', 'GET', undefined, paired.token)).status, 200);
  assert.equal((await request(`scene-jobs/${job.id}`, 'POST', { action: 'stop' }, paired.token)).status, 200);
  assert.equal((await request('scene-jobs', 'POST', { ...body, requestId: 'scene-request-0002' }, paired.token)).status, 403);
  assert.deepEqual(calls, []);
}));

test('revoking the paired owner stops a waiting HTTP job before subsequent commands', async () => temporary(async ({ start, calls }) => {
  const { agent, request } = await start();
  const paired = await pair(request); await activate(request, paired.token);
  const body = input(scene(paired.id, [{ type: 'wait', value: 60, hostId: paired.id }, { type: 'lock', hostId: paired.id }]));
  const { job } = await (await request('scene-jobs', 'POST', body, paired.token)).json();
  await agent.revokeDevice(paired.deviceId);
  assert.equal((await request(`scene-jobs/${job.id}`, 'GET', undefined, paired.token)).status, 401);
  assert.equal(agent.sceneJobs.get(paired.deviceId, job.id).job.status, 'stopped');
  assert.deepEqual(calls, []);
}));

test('corrupt background data does not disable pairing, free execution or licensing', async () => temporary(async ({ start, dataDir, calls }) => {
  const original = await start(); await original.agent.close();
  await writeFile(path.join(dataDir, 'scene-jobs.json'), 'invalid-preserve');
  const { request } = await start();
  const paired = await pair(request); await activate(request, paired.token);
  const status = await (await request('scene-jobs', 'GET', undefined, paired.token)).json();
  assert.match(status.error, /原文件已保留/);
  assert.equal((await request('scene-jobs', 'POST', input(scene(paired.id)), paired.token)).status, 503);
  assert.equal((await request('execute', 'POST', { key: 'free-command-0002', step: { type: 'lock' } }, paired.token)).status, 200);
  assert.deepEqual(calls, ['lock']);
  assert.equal(await readFile(path.join(dataDir, 'scene-jobs.json'), 'utf8'), 'invalid-preserve');
}));

test('paired cancellation works without Pro before acceptance and prevents a delayed HTTP start', async () => temporary(async ({ start, calls }) => {
  let { request } = await start(); const paired = await pair(request), other = await pair(request), jobId = 'e'.repeat(32);
  assert.equal((await request('scene-jobs/cancel', 'POST', { jobId, requestId: 'cancel-request-0001' })).status, 401);
  assert.equal((await request('scene-jobs/cancel', 'POST', { jobId, requestId: 'cancel-request-0001' }, paired.token)).status, 200);
  assert.equal((await request('scene-jobs/cancel', 'POST', { jobId, requestId: 'cancel-request-0001' }, other.token)).status, 404);
  await activate(request, paired.token); ({ request } = await start());
  const delayed = await request('scene-jobs', 'POST', { ...input(scene(paired.id)), jobId }, paired.token);
  assert.equal(delayed.status, 409); assert.deepEqual(calls, []);
}));

test('HTTP history archives remain paired-owner-only and preserve replay refusal after agent restart', async () => temporary(async ({ start, calls }) => {
  let { request } = await start(); const paired = await pair(request), other = await pair(request); await activate(request, paired.token);
  const body = input(scene(paired.id)), { job } = await (await request('scene-jobs', 'POST', body, paired.token)).json();
  await until(async () => (await (await request(`scene-jobs/${job.id}`, 'GET', undefined, paired.token)).json()).job.status === 'succeeded');
  const archive = { requestId: 'a'.repeat(32), ids: [job.id] };
  assert.equal((await request('scene-jobs/archive', 'POST', archive, other.token)).status, 404);
  assert.equal((await request('scene-jobs/archive', 'POST', archive, paired.token)).status, 200);
  assert.equal((await (await request('scene-history?kind=tasks', 'GET', undefined, other.token)).json()).archives.length, 0);
  assert.equal((await request('scene-history/' + archive.requestId + '?kind=tasks', 'GET', undefined, other.token)).status, 404);
  const download = await (await request('scene-history/' + archive.requestId + '?kind=tasks', 'GET', undefined, paired.token)).json();
  assert.equal(download.items[0].scene.name, '开始工作'); assert(!JSON.stringify(download).includes('retirementKeys'));
  ({ request } = await start());
  assert.equal((await request('scene-jobs', 'POST', body, paired.token)).status, 409); assert.deepEqual(calls, ['editor']);
}));
