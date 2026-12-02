import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createAgent } from '../server.mjs';
import { performAction, shutdownSystemCommand } from '../platform.mjs';

const launches = [], executed = [];
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-api-test-'));
const platform = {
  system: { name: 'Test Mac', os: 'mac' }, actions: ['lock', 'volume', 'shutdown'],
  listInstalledApps: async () => [{ id: 'app-one', name: 'Sample App', target: '/Applications/Sample.app', kind: 'path' }],
  validateCustomApp: async () => { throw new Error('无效应用路径'); },
  launchApp: async app => { launches.push(app.target); return { mode: 'activated' }; },
  getAudio: async () => ({ volume: 33, muted: false, available: true }),
  performAction: async (action, value) => { if (!['lock', 'volume', 'shutdown'].includes(action)) throw new Error('不支持的操作'); executed.push({ action, value }); }
};
const agent = await createAgent({ dataDir, platform, pairCode: '123456', discovery: false });
await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + agent.server.address().port;
after(async () => { await new Promise(resolve => agent.server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); });
const post = (route, payload, token) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(payload) });
let token, deviceId;
test('unauthenticated clients cannot list apps or execute a command', async () => {
  assert.equal((await fetch(base + '/api/apps')).status, 401);
  assert.equal((await post('/api/launch', { appId: 'app-one' })).status, 401);
  assert.equal(launches.length, 0);
});
test('host header and foreign browser origins are rejected', async () => {
  const hostStatus = await new Promise((resolve, reject) => { http.get(base + '/api/info', { headers: { Host: 'malicious.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  assert.equal(hostStatus, 403);
  assert.equal((await fetch(base + '/api/info', { headers: { Origin: 'https://malicious.example' } })).status, 403);
});
test('pair code works and only hashes of credentials persist on the computer', async () => {
  assert.equal((await post('/api/pair', { code: '000000' })).status, 403);
  assert.equal((await post('/api/pair', { code: '你好你好你好' })).status, 403);
  const result = await post('/api/pair', { code: '123456', name: 'Tablet' });
  assert.equal(result.status, 200); const data = await result.json(); token = data.token; deviceId = data.deviceId;
  assert.equal(token.length, 64);
  const disk = await readFile(path.join(dataDir, 'config.json'), 'utf8'); assert.ok(!disk.includes(token)); assert.ok(disk.includes('tokenHash'));
});
test('paired app IDs can launch; arbitrary targets cannot', async () => {
  const list = await (await fetch(base + '/api/apps', { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.equal(list.apps[0].id, 'app-one');
  const launch = await post('/api/launch', { appId: 'app-one' }, token); assert.equal(launch.status, 200); assert.equal((await launch.json()).mode, 'activated');
  assert.deepEqual(launches, ['/Applications/Sample.app']);
  assert.equal((await post('/api/launch', { appId: '/bin/sh', command: 'unexpected' }, token)).status, 404);
  assert.equal(launches.length, 1);
});
test('status and allowed actions work, unsupported commands fail', async () => {
  const status = await (await fetch(base + '/api/status', { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.equal(status.audio.volume, 33);
  assert.equal((await post('/api/action', { action: 'volume', value: 60 }, token)).status, 200);
  assert.equal((await post('/api/action', { action: 'shell' }, token)).status, 400);
  assert.deepEqual(executed, [{ action: 'volume', value: 60 }]);
});
test('real platform rejects malformed action values before invoking OS commands', async () => {
  await assert.rejects(performAction('shell', 'command'), /不支持/);
  await assert.rejects(performAction('volume', '90'), /整数/);
  await assert.rejects(performAction('volume', 120), /整数/);
  await assert.rejects(performAction('mute', 'false'), /布尔/);
  await assert.rejects(performAction('shutdown', false), /确认/);
});
test('shutdown requires explicit confirmation and never forces application termination', async () => {
  const before = executed.length;
  for (const value of [undefined, false, 'true', 1])
    assert.equal((await post('/api/action', { action: 'shutdown', value }, token)).status, 400);
  assert.equal(executed.length, before);
  assert.equal((await post('/api/action', { action: 'shutdown', value: true }, token)).status, 200);
  assert.deepEqual(executed.at(-1), { action: 'shutdown', value: true });
  assert.deepEqual(shutdownSystemCommand('darwin', true), ['/usr/bin/osascript', ['-e', 'tell application "System Events" to shut down']]);
  assert.deepEqual(shutdownSystemCommand('win32', true), ['shutdown.exe', ['/s', '/t', '0']]);
  assert.throws(() => shutdownSystemCommand('linux', true), /不支持/);
});
test('pair codes rotate, credentials can be revoked', async () => {
  agent.renewPairing(); assert.notEqual(agent.pairCode, '123456');
  assert.equal((await post('/api/pair', { code: '123456' })).status, 403);
  const response = await fetch(base + '/api/devices/' + deviceId, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } }); assert.equal(response.status, 200);
  assert.equal((await fetch(base + '/api/status', { headers: { Authorization: 'Bearer ' + token } })).status, 401);
});
