import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createAgent } from '../server.mjs';
import { PAIRING_TTL } from '../pairing-code.mjs';

async function fixture(run) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-pairing-rotation-'));
  let at = Date.now(), sequence = 123456;
  const timers = new Map(), clock = { now: () => at, generate: () => String(++sequence),
    schedule: (callback, delay) => { const id = {}; timers.set(id, { callback, delay }); return id; }, cancel: id => timers.delete(id) };
  let agent;
  try {
    agent = await createAgent({ dataDir, receiveDir: path.join(dataDir, 'received'), discovery: false, pairCode: '123456', pairingClock: clock,
      platform: { system: { name: 'Rotation fixture', os: 'test' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) } });
    await new Promise(done => agent.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + agent.server.address().port;
    const pair = code => fetch(base + '/api/pair', { method: 'POST', body: JSON.stringify({ code }) });
    await run({ agent, dataDir, timers, pair, base, advance: () => { at += PAIRING_TTL; } });
  } finally { await agent?.close(); assert.equal(timers.size, 0); await rm(dataDir, { recursive: true, force: true }); }
}
test('expired code is rejected without a timer tick, new code works, existing trust and identity persist', async () => fixture(async x => {
  const paired = await (await x.pair('123456')).json(), identity = x.agent.info().publicKey;
  const oldConfig = JSON.parse(await readFile(path.join(x.dataDir, 'config.json'), 'utf8'));
  x.advance(); assert.equal((await x.pair('123456')).status, 403);
  const current = x.agent.pairingSnapshot(); assert.match(current.code, /^[1-9][0-9]{5}$/); assert.notEqual(current.code, '123456');
  assert.equal((await x.pair(current.code)).status, 200);
  assert.equal((await fetch(x.base + '/api/status', { headers: { Authorization: 'Bearer ' + paired.token } })).status, 200);
  assert.deepEqual(x.agent.info().publicKey, identity);
  const disk = await readFile(path.join(x.dataDir, 'config.json'), 'utf8'); assert(!disk.includes(current.code));
  assert.equal(JSON.parse(disk).identityKey, oldConfig.identityKey);
  x.agent.renewPairing(); assert.notEqual(x.agent.pairCode, current.code);
  assert.equal((await x.pair(current.code)).status, 403);
}));
test('automatic and manual rotations retain both failed-attempt counts and an active rate limit', async () => fixture(async x => {
  for (let i = 0; i < 4; i++) assert.equal((await x.pair('000000')).status, 403);
  x.advance(); x.agent.pairingSnapshot();
  assert.equal((await x.pair('000000')).status, 403);
  assert.equal((await x.pair(x.agent.pairCode)).status, 429);
  x.agent.renewPairing(); assert.equal((await x.pair(x.agent.pairCode)).status, 429);
}));

test('initialization failure clears the rotation timer and preserves the failing state file', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-pairing-init-')), timers = new Set();
  const filename = path.join(dataDir, 'file-jobs.json');
  try {
    const original = await createAgent({dataDir,receiveDir:path.join(dataDir,'received'),discovery:false,
      platform:{system:{os:'test',name:'Rotation init fixture'},actions:[],listInstalledApps:async()=>[],getAudio:async()=>({available:false})}});
    await original.close();
    await writeFile(filename, '{preserve-invalid');
    await assert.rejects(createAgent({ dataDir, discovery: false, pairingClock: {
      schedule: () => { const id = {}; timers.add(id); return id; }, cancel: id => timers.delete(id),
    } }), SyntaxError);
    assert.equal(timers.size, 0); assert.equal(await readFile(filename, 'utf8'), '{preserve-invalid');
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
