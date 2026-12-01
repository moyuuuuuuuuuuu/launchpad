import test from 'node:test';
import assert from 'node:assert/strict';
import { createAVService } from '../av-service.mjs';

const offer = 'v=0\r\na=fingerprint:sha-256 00:11\r\n';
function fixture(t, options = {}) {
  let time = 1000;
  const peers = new Map(), closed = [];
  const bridge = {
    capabilities: async () => Object.fromEntries(['microphone', 'speaker', 'camera'].map(c => [c, { available: true }])),
    open: async s => { peers.set(s.id, { state: 'connected', ...s }); return offer; },
    close: async id => { closed.push(id); peers.delete(id); },
    status: async id => ({ state: peers.has(id) ? 'connected' : 'closed' }),
    mute: async (id, value) => { peers.get(id).muted = value; },
    ...options,
  };
  const service = createAVService({ bridge, now: () => time, leaseMs: 1000 });
  t.after(() => service.close());
  return { service, peers, closed, advance: n => { time += n; } };
}
test('microphone, camera and speaker are independent leases; closing mic preserves camera', async t => {
  const { service, peers, closed } = fixture(t);
  const camera = await service.start('tablet', { channels: ['camera'], offer });
  const speaker = await service.start('tablet', { channels: ['speaker'], offer });
  const mic = await service.start('tablet', { channels: ['microphone'], offer });
  await service.stop('tablet', mic.id);
  assert.deepEqual(closed, [mic.id]);
  assert.equal(peers.has(camera.id), true);
  assert.equal(peers.has(speaker.id), true);
  assert.equal((await service.heartbeat('tablet', camera.id)).state, 'connected');
});
test('installation requires explicit consent and cannot interrupt the camera lease', async t => {
  const installed=[];
  const f=fixture(t,{capabilities:async()=>({camera:{available:true},microphone:{available:false,installation:{canInstall:true}},speaker:{available:false,installation:{canInstall:true}}}),install:async channel=>{installed.push(channel);return{status:'started'};}});
  const camera=await f.service.start('tablet',{channels:['camera'],offer});
  await assert.rejects(f.service.install('tablet',{channel:'microphone'}),e=>e.status===400);
  await assert.rejects(f.service.install('tablet',{channel:'../../anything',confirmed:true}),e=>e.status===400);
  assert.equal((await f.service.install('tablet',{channel:'microphone',confirmed:true})).status,'started');
  await assert.rejects(f.service.install('tablet',{channel:'speaker',confirmed:true}),e=>e.status===429);
  assert.deepEqual(installed,['microphone']);assert.equal(f.peers.has(camera.id),true);
});
test('reconnecting a microphone does not recreate the existing camera peer', async t => {
  const { service, peers, closed } = fixture(t);
  const camera = await service.start('tablet', { channels: ['camera'], offer });
  const first = await service.start('tablet', { channels: ['microphone'], offer });
  const originalPeer = peers.get(camera.id);
  const second = await service.start('tablet', { channels: ['microphone'], offer });
  assert.notEqual(first.id, second.id);
  assert.equal(peers.get(camera.id), originalPeer);
  assert.deepEqual(closed, [first.id]);
});
test('a tablet cannot take over or mute another tablet session', async t => {
  const { service } = fixture(t);
  const mic = await service.start('one', { channels: ['microphone'], offer });
  await assert.rejects(service.start('two', { channels: ['microphone'], offer }), e => e.status === 409);
  await assert.rejects(service.stop('two', mic.id), e => e.status === 404);
  await assert.rejects(service.mute('two', mic.id, true), e => e.status === 404);
  assert.equal((await service.status('two')).sessions.length, 0);
});
test('mute preserves the session and cannot affect the camera', async t => {
  const { service, peers } = fixture(t);
  const mic = await service.start('tablet', { channels: ['microphone'], offer });
  const camera = await service.start('tablet', { channels: ['camera'], offer });
  await service.mute('tablet', mic.id, true); assert.equal(peers.get(mic.id).muted, true);
  await service.mute('tablet', mic.id, false); assert.equal(peers.get(mic.id).muted, false);
  await assert.rejects(service.mute('tablet', camera.id, true), /静音参数/);
  assert.equal(peers.has(camera.id), true);
});
test('expired and revoked sessions are closed instead of keeping capture alive', async t => {
  const { service, peers, advance } = fixture(t);
  const first = await service.start('tablet', { channels: ['microphone'], offer });
  advance(1001);
  await assert.rejects(service.heartbeat('tablet', first.id), e => e.status === 410);
  assert.equal(peers.has(first.id), false);
  await service.start('tablet', { channels: ['camera'], offer });
  await service.revoke('tablet'); assert.equal(peers.size, 0);
});
test('missing virtual hardware never creates a pretend active session', async t => {
  const { service, peers } = fixture(t, { capabilities: async () => ({ microphone: { available: false, reason: '需要安装驱动' } }) });
  await assert.rejects(service.start('tablet', { channels: ['microphone'], offer }), /需要安装驱动/);
  assert.equal(peers.size, 0);
  assert.equal(service.list().length, 0);
});
test('failed and cancelled negotiation releases the channel reservation', async t => {
  let resolve;
  const { service, peers } = fixture(t, { open: () => new Promise(r => { resolve = r; }) });
  const pending = service.start('tablet', { channels: ['camera'], offer });
  await new Promise(r => setImmediate(r));
  await service.revoke('tablet'); resolve(offer);
  await assert.rejects(pending, /取消/);
  assert.equal(service.list().length, 0); assert.equal(peers.size, 0);
});
test('rejects combined channels and malformed or unencrypted SDP', async t => {
  const { service } = fixture(t);
  for (const channels of [[], ['microphone', 'camera'], ['other']]) await assert.rejects(service.start('tablet', { channels, offer }), /独立通道/);
  for (const invalid of ['', 'v=0\r\n', 'x'.repeat(140000)]) await assert.rejects(service.start('tablet', { channels: ['camera'], offer: invalid }), /协商信息/);
});
