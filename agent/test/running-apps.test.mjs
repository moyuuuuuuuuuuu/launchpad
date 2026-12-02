import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRunningApps } from '../running-apps.mjs';
import { createRunningPlatform } from '../running-platform.mjs';
import { createAgent } from '../server.mjs';

const sample = () => ({ pid: process.pid + 10000, startedAt: '2026-12-02.123', target: '/Applications/Example.app', name: 'Example', active: true, canQuit: true, canMinimize: true, minimized: false });
function fixture() {
  let apps = [sample()]; const calls = [];
  const platform = { system: { os: 'mac', name: 'Test' }, actions: [], listInstalledApps: async () => [],
    listRunningApps: async () => structuredClone(apps),
    controlRunningApp: async (app, action) => { calls.push({ app, action }); return { status: { activate: 'activated', minimize: 'minimized', quit: 'pending' }[action] }; } };
  return { platform, calls, service: createRunningApps(platform), setApps: value => apps = value };
}
test('public running apps expose opaque IDs and no process IDs or executable paths', async () => {
  const f = fixture(); const { apps } = await f.service.list();
  assert.match(apps[0].id, /^[a-f0-9]{32}$/);
  assert.equal(apps[0].canMinimize, true); assert.equal(apps[0].minimized, false);
  for (const field of ['pid', 'target', 'startedAt']) assert.equal(field in apps[0], false);
  await f.service.act(apps[0].id, 'minimize');
  assert.equal(f.calls[0].app.target, sample().target); assert.equal(f.calls[0].action, 'minimize');
});
test('a stale ID cannot act on a restarted application with a reused PID', async () => {
  const f = fixture(); const id = (await f.service.list()).apps[0].id;
  f.setApps([{ ...sample(), startedAt: 'new-start' }]);
  await assert.rejects(f.service.act(id, 'quit'), error => error.status === 409);
  assert.equal(f.calls.length, 0);
});
test('protected apps, missing minimize permission, arbitrary paths and force commands are rejected', async () => {
  const f = fixture();
  f.setApps([{ ...sample(), pid: process.pid }, { ...sample(), pid: process.ppid }, { ...sample(), pid: process.pid + 20000, canQuit: false, canMinimize: false, minimizeReason: '需要辅助功能权限' }]);
  const { apps } = await f.service.list();
  assert.ok(apps.every(app => app.canQuit === false));
  for (const app of apps) await assert.rejects(f.service.act(app.id, 'quit'), /电脑上退出/);
  await assert.rejects(f.service.act(apps[2].id, 'minimize'), /辅助功能/);
  for (const action of ['force', 'shell', '', null]) await assert.rejects(f.service.act(apps[2].id, action), /无效/);
  await assert.rejects(f.service.act('/bin/sh', 'quit'), /无效/); assert.equal(f.calls.length, 0);
});
test('a pending normal quit is not reported as exited, and concurrent actions are rejected', async () => {
  const f = fixture(), id = (await f.service.list()).apps[0].id;
  assert.equal((await f.service.act(id, 'quit')).status, 'pending');
  let release; f.platform.controlRunningApp = () => new Promise(resolve => release = resolve);
  const action = f.service.act(id, 'quit');
  await assert.rejects(f.service.act(id, 'minimize'), error => error.status === 409);
  release({ status: 'pending' }); await action;
  f.platform.controlRunningApp = async () => { throw new Error('refused'); };
  await assert.rejects(f.service.act(id, 'quit'), /refused/);
  await assert.rejects(f.service.act(id, 'quit'), /refused/, 'failed operations release their lock');
});
test('unsupported platforms report an explicit upgrade message', async () => {
  const f = createRunningApps({}); assert.equal(f.supported, false);
  await assert.rejects(f.list(), error => error.status === 501);
});
test('OS commands preserve literal paths as arguments and surface native errors', async () => {
  const calls = [];
  const p = createRunningPlatform({ osName: 'win32', execute: async (file, args) => { calls.push({ file, args }); return { stdout: JSON.stringify({ status: 'minimized' }) }; } });
  const app = { ...sample(), target: 'C:\\Apps\\a $(calc) & b.exe' };
  assert.equal((await p.controlRunningApp(app, 'minimize')).status, 'minimized');
  assert.equal(calls[0].args.at(-1), app.target); assert.equal(calls[0].args.includes('-Command'), false);
  const refused = createRunningPlatform({ osName: 'darwin', execute: async () => ({ stdout: '{"error":"需要辅助功能权限"}' }) });
  await assert.rejects(refused.controlRunningApp(sample(), 'minimize'), /辅助功能/);
  await assert.rejects(p.controlRunningApp(sample(), 'shell'), /无效/); assert.equal(calls.length, 1);
  const oldHelper = createRunningPlatform({ osName: 'darwin', execute: async () => ({ stdout: '{"apps":[]}' }) });
  await assert.rejects(oldHelper.listRunningApps(), /组件版本较旧/);
});
test('running-app HTTP routes require pairing and resolve only IDs from the current OS list', async () => {
  const f = fixture(), dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-running-'));
  const agent = await createAgent({ platform: f.platform, dataDir: dir, receiveDir: path.join(dir, 'received'), discovery: false, pairCode: '123456' });
  await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + agent.server.address().port;
  const post = (route, payload, token = '') => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(payload) });
  try {
    assert.equal((await fetch(base + '/api/running-apps')).status, 401);
    assert.equal((await post('/api/running-apps/action', { appId: 'bad', action: 'quit' })).status, 401);
    const pair = await (await post('/api/pair', { code: '123456' })).json();
    assert.ok(pair.capabilities.includes('runningApps'));
    const list = await (await fetch(base + '/api/running-apps', { headers: { Authorization: 'Bearer ' + pair.token } })).json();
    const result = await post('/api/running-apps/action', { appId: list.apps[0].id, action: 'minimize', pid: 1, target: '/bin/sh' }, pair.token);
    assert.equal(result.status, 200); assert.equal((await result.json()).status, 'minimized');
    assert.equal(f.calls[0].app.target, sample().target);
    f.setApps([]);
    assert.equal((await post('/api/running-apps/action', { appId: list.apps[0].id, action: 'quit' }, pair.token)).status, 409);
  } finally { await new Promise(resolve => agent.server.close(resolve)); await rm(dir, { recursive: true, force: true }); }
});
