import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createAgent } from '../server.mjs';
import { lockDataDirectory } from '../data-directory-lock.mjs';
import { signSceneEnvelope } from '../scene-peer.mjs';

const platform = { system: { name: 'Lifecycle fixture', os: 'test' }, actions: [], listInstalledApps: async () => [{ id: 'editor', name: 'Editor', target: '/fixture/editor' }], getAudio: async () => ({ available: false }) };
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-agent-lifecycle-')), agents = [];
  const create = async extra => { const agent = await createAgent({ dataDir, receiveDir: path.join(dataDir, 'received'), discovery: false, platform, pairCode: '123456', ...extra }); agents.push(agent); return agent; };
  try { await fn({ dataDir, create }); }
  finally { await Promise.all(agents.map(agent => agent.close())); await rm(dataDir, { recursive: true, force: true }); }
}
async function until(check) { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 5)); } throw new Error('lifecycle did not settle'); }

test('directory ownership is acquired before config writes and blocks a second agent even on another HTTP port', async () => temporary(async ({ create, dataDir }) => {
  const first = await create();
  await new Promise(done => first.server.listen(0, '127.0.0.1', done));
  const config = await readFile(path.join(dataDir, 'config.json'), 'utf8');
  await assert.rejects(create(), { code: 'ELAUNCHPADINUSE' });
  assert.equal(await readFile(path.join(dataDir, 'config.json'), 'utf8'), config);
  await new Promise(done => first.server.close(done));
  const second = await create();
  assert.equal(second.info().id, first.info().id);
  assert.deepEqual(second.info().publicKey, first.info().publicKey);
}));

test('failed initialization preserves corrupt config and releases ownership for diagnosis or a later retry', async () => temporary(async ({ create, dataDir }) => {
  const filename = path.join(dataDir, 'config.json'); await writeFile(filename, '{keep-original');
  await assert.rejects(create(), SyntaxError);
  assert.equal(await readFile(filename, 'utf8'), '{keep-original');
  const lock = await lockDataDirectory(dataDir); await lock.release();
  await assert.rejects(create(), SyntaxError);
}));

test('a port bind failure and an agent closed before listen both release ownership', async () => temporary(async ({ create }) => {
  const occupied = net.createServer(); await new Promise(done => occupied.listen(0, '127.0.0.1', done));
  try {
    const first = await create();
    const error = await new Promise(resolve => { first.server.once('error', resolve); first.server.listen(occupied.address().port, '127.0.0.1'); });
    assert.equal(error.code, 'EADDRINUSE'); await first.close();
    const second = await create(); await second.close(); await second.close();
    const third = await create(); await third.close();
  } finally { await new Promise(done => occupied.close(done)); }
}));

test('close keeps directory ownership until an in-flight native action settles; restart never replays its uncertain result', async () => temporary(async ({ create }) => {
  let release, calls = 0;
  const pending = new Promise(done => { release = done; });
  const agent = await create({ platform: { ...platform, launchApp: async () => { calls++; await pending; return { mode: 'launched' }; } } });
  try {
    await new Promise(done => agent.server.listen(0, '127.0.0.1', done));
    const address = `http://127.0.0.1:${agent.server.address().port}/api/`;
    const paired = await (await fetch(address + 'pair', { method: 'POST', body: JSON.stringify({ code: '123456' }) })).json();
    const coordinator = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), jobId = randomBytes(16).toString('hex'), coordinatorId = 'a'.repeat(24);
    const { credential } = await agent.scenePeer.issue(paired.deviceId, { requestId: randomBytes(16).toString('hex'), jobId, coordinatorId,
      coordinatorKey: coordinator.publicKey.export({ format: 'jwk' }), expiresAt: new Date(Date.now() + 60000).toISOString(), scope: [{ index: 0, attempt: 1, step: { type: 'launch', value: 'editor' } }] });
    const message = () => signSceneEnvelope({ version: 1, kind: 'request', from: coordinatorId, to: agent.info().id, grantId: credential.payload.id, jobId,
      nonce: randomBytes(16).toString('hex'), at: Date.now(), op: 'execute', index: 0, attempt: 1 }, coordinator.privateKey);
    await agent.scenePeer.handle(message()); await until(() => calls === 1);
    const closing = agent.close(); await until(() => !agent.server.listening);
    await assert.rejects(create(), { code: 'ELAUNCHPADINUSE' });
    release(); await closing;
    const restarted = await create();
    assert.equal((await restarted.scenePeer.handle(message())).payload.result.status, 'unknown');
    assert.equal(calls, 1);
  } finally { release(); }
}));
