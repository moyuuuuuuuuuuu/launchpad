import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import dgram from 'node:dgram';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWakeSender, wakeInterfaces } from '../wake-on-lan.mjs';
import { readWakeAdapterTypes } from '../wake-adapters.mjs';
import { createAgent } from '../server.mjs';
const wol = createRequire(import.meta.url)('../../web/wake-on-lan.js');
const mac = '02:11:22:33:44:55';
const interfaces = { Ethernet: [{ family: 'IPv4', internal: false, mac, address: '192.168.4.20', netmask: '255.255.252.0' }],
  VPN: [{ family: 'IPv4', internal: false, mac: '00:00:00:00:00:00', address: '10.1.1.2', netmask: '255.255.255.0' }],
  lo: [{ family: 'IPv4', internal: true, mac, address: '127.0.0.1', netmask: '255.0.0.0' }] };
function captureSocket(log) {
  const socket = new EventEmitter();
  socket.bind = (port, ip, callback) => { log.push({ bind: ip }); queueMicrotask(callback); };
  socket.setBroadcast = value => assert.equal(value, true);
  socket.send = (data, port, ip, callback) => { log.push({ data, port, ip }); queueMicrotask(() => callback()); };
  socket.close = () => log.push({ closed: true });
  return socket;
}
test('MAC validation rejects zero/multicast/injection and supports common vendor formats', () => {
  for (const value of [mac, '021122334455', '02-11-22-33-44-55', '0211.2233.4455']) assert.equal(wol.mac(value), mac);
  for (const value of ['00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF', '01:00:5e:00:00:01', '02:11-22:33:44:55', '02:11:22:33:44:55; shutdown', null]) assert.throws(() => wol.mac(value));
  const packet = Buffer.from(wol.packet(mac)); assert.equal(packet.length, 102); assert.equal(packet.subarray(0, 6).toString('hex'), 'ffffffffffff');
  assert.equal(packet.subarray(6).toString('hex'), '021122334455'.repeat(16));
});
test('broadcast derives from real subnet, not a hardcoded /24, and excludes invalid adapters', () => {
  const entries = wakeInterfaces(interfaces); assert.equal(entries.length, 1); assert.equal(entries[0].broadcast, '192.168.7.255');
  for (const mask of ['255.0.255.0', '255.255.255.255', '255.255.255.254']) assert.equal(wakeInterfaces({ x: [{ ...interfaces.Ethernet[0], netmask: mask }] }).length, 0);
  for (const [address,netmask] of [['192.168.4.20','255.0.0.0'],['172.20.1.2','255.224.0.0'],['10.2.3.4','0.0.0.0']]) assert.equal(wakeInterfaces({x:[{...interfaces.Ethernet[0],address,netmask}]}).length,0,'a private host address cannot authorize a subnet extending into public space');
});
test('Windows hardware metadata distinguishes physical Ethernet from renamed Wi-Fi and virtual adapters', async () => {
  const adapters = [
    { Name: '有线网络', HardwareInterface: true, Virtual: false, NdisPhysicalMedium: 14 },
    { Name: 'Ethernet', HardwareInterface: true, Virtual: false, NdisPhysicalMedium: 9 },
    { Name: 'VPN', HardwareInterface: false, Virtual: true, NdisPhysicalMedium: 14 },
    { Name: 'Unknown', HardwareInterface: true, Virtual: false, NdisPhysicalMedium: 0 },
  ];
  const types = await readWakeAdapterTypes({ platform: 'win32', run: async (file, args, options) => {
    assert.equal(file, 'powershell.exe'); assert(options.windowsHide); assert(options.timeout <= 5000);
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le'); assert.match(script, /Get-NetAdapter/);
    return { stdout: JSON.stringify(adapters) };
  } });
  assert.deepEqual([...types], [['有线网络', 'ethernet'], ['Ethernet', 'wireless'], ['VPN', 'virtual'], ['Unknown', 'unknown']]);
  const single = await readWakeAdapterTypes({ platform: 'win32', run: async () => ({ stdout: JSON.stringify(adapters[0]) }) });
  assert.equal(single.get('有线网络'), 'ethernet');
});
test('Mac hardware metadata recognizes USB Ethernet and excludes Wi-Fi, bridges and virtual Ethernet', async () => {
  const SPNetworkDataType = [
    { interface: 'en8', hardware: 'Ethernet', _name: 'AX88179B' },
    { interface: 'en1', hardware: 'AirPort', _name: 'Ethernet' },
    { interface: 'bridge0', hardware: 'Ethernet' },
    { interface: 'feth2985', hardware: 'Ethernet' },
  ];
  const types = await readWakeAdapterTypes({ platform: 'darwin', run: async () => ({ stdout: JSON.stringify({ SPNetworkDataType }) }) });
  assert.deepEqual([...types], [['en8', 'ethernet'], ['en1', 'wireless'], ['bridge0', 'unknown'], ['feth2985', 'unknown']]);
});
test('interface metadata failure remains manual-only and does not affect UDP sending', async () => {
  const sender = createWakeSender({ interfaces: () => interfaces, adapterTypes: async () => { throw new Error('OS query unavailable'); } });
  const entries = await sender.interfaces(); assert.equal(entries[0].mac, mac); assert.equal(entries[0].type, 'unknown');
  const typed = createWakeSender({ interfaces: () => interfaces, adapterTypes: async () => new Map([['Ethernet', 'ethernet']]) });
  assert.equal((await typed.interfaces())[0].type, 'ethernet');
});
test('sender binds each local interface, emits only Magic Packets, limits rates and rejects public/nonlocal destinations', async () => {
  const log = [], sender = createWakeSender({ interfaces: () => interfaces, socket: () => captureSocket(log) });
  assert.deepEqual(await sender.send({ mac, broadcast: 'auto' }), { sent: true, packets: 1, confirmedOnline: false });
  const send = log.find(x => x.data); assert.equal(send.port, 9); assert.equal(send.ip, '192.168.7.255'); assert.equal(log[0].bind, '192.168.4.20');
  assert.deepEqual(send.data, Buffer.from(wol.packet(mac))); assert.equal(log.at(-1).closed, true);
  await assert.rejects(sender.send({ mac }), /频繁/);
  for (const broadcast of ['8.8.8.8', 'localhost', '::1', '127.0.0.1', '192.168.99.255']) await assert.rejects(sender.send({ mac, broadcast }));
  for (const port of [0, 53, 65536, 9.1]) await assert.rejects(sender.send({ mac, port }));
});
test('authenticated relay API sends a real loopback datagram; unauthenticated and revoked clients cannot send or read interfaces', async () => {
  const receiver = dgram.createSocket('udp4'); await new Promise(resolve => receiver.bind(0, '127.0.0.1', resolve));
  // Redirect only the test socket to loopback. No packet reaches the LAN or a real computer.
  const socket = () => {
    const udp = dgram.createSocket('udp4'), bind = udp.bind.bind(udp), send = udp.send.bind(udp);
    udp.bind = (port, address, callback) => bind(port, '127.0.0.1', callback);
    udp.send = (data, port, address, callback) => send(data, receiver.address().port, '127.0.0.1', callback);
    return udp;
  };
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-wol-'));
  const platform = { system: { name: 'Relay fixture', os: 'windows' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) };
  const agent = await createAgent({ dataDir: dir, platform, discovery: false, pairCode: '123456', wakeOnLan: { interfaces: () => interfaces, adapterTypes: async () => new Map([['Ethernet', 'ethernet']]), socket } });
  await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + agent.server.address().port;
  const request = (route, method = 'GET', payload, token) => fetch(base + '/api/' + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: payload ? JSON.stringify(payload) : undefined });
  try {
    assert.equal((await request('wake-on-lan', 'POST', { mac })).status, 401);
    assert.equal((await request('wake-on-lan/interfaces')).status, 401);
    const pair = await (await request('pair', 'POST', { code: '123456' })).json();
    const detected = (await (await request('wake-on-lan/interfaces', 'GET', null, pair.token)).json()).interfaces[0];
    assert.equal(detected.mac, mac); assert.equal(detected.type, 'ethernet');
    const message = new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('UDP not received')), 3000); receiver.once('message', data => { clearTimeout(timer); resolve(data); }); });
    const response = await request('wake-on-lan', 'POST', { mac }, pair.token); assert.equal(response.status, 200); assert.equal((await response.json()).sent, true);
    assert.deepEqual(await message, Buffer.from(wol.packet(mac)));
    assert.equal((await request('wake-on-lan', 'POST', { mac }, pair.token)).status, 429);
    await agent.revokeDevice(pair.deviceId);
    assert.equal((await request('wake-on-lan', 'POST', { mac }, pair.token)).status, 401);
  } finally { receiver.close(); await agent.close(); await rm(dir, { recursive: true, force: true }); }
});
function controllerFixture({ native = true, demo = false } = {}) {
  let time = 0, sequence = 0, online = false, active = true;
  const timers = new Map(), callbacks = new Map(), calls = [], notices = [];
  const target = { id: 'target', name: '工作电脑', wakeOnLan: { enabled: true, mac, via: native ? 'local' : 'relay' } }, relay = { id: 'relay', name: '中转电脑' }, devices = [target, relay];
  const context = { devices: () => devices, statusFor: id => ({ online: id === target.id && online }), callbacks, nextId: () => String(++sequence),
    native: native ? { wakeOnLan(id, json) { calls.push(JSON.parse(json)); callbacks.get(id).resolve({ sent: true }); callbacks.delete(id); } } : null,
    api: async (...args) => { calls.push(args); return { sent: true }; }, checkDevice: async () => {}, now: () => time, active: () => active, isDemo: () => demo,
    schedule: (fn, delay) => { const id = ++sequence; timers.set(id, { fn, at: time + delay }); return id; }, cancel: id => timers.delete(id), notify: (...args) => notices.push(args), waitMs: 9000 };
  const controller = wol.createController(context);
  return { controller, target, relay, devices, calls, notices, context, online: () => online = true, background: () => active = false,
    async advance(ms) { time += ms; const due = [...timers.entries()].filter(([, t]) => t.at <= time); for (const [id, t] of due) if (timers.delete(id)) await t.fn(); await Promise.resolve(); await Promise.resolve(); } };
}
test('offline direct wake deduplicates, confirms only control-endpoint online, and never resends on timeout', async () => {
  const x = controllerFixture(); await x.controller.send(x.target); assert.equal(x.controller.state('target').phase, 'waiting');
  await assert.rejects(x.controller.send(x.target), /处理中/); assert.equal(x.calls.length, 1);
  await x.advance(10000); assert.equal(x.controller.state('target').phase, 'unconfirmed'); assert.equal(x.calls.length, 1);
  await x.controller.send(x.target); x.online(); await x.advance(1000); assert.equal(x.controller.state('target').phase, 'online'); assert.equal(x.calls.length, 2);
});
test('relay routing is explicit, cannot use the powered-off target, and browser/native errors do not silently fall back', async () => {
  const x = controllerFixture({ native: false }); await x.controller.send(x.target); assert.equal(x.calls[0][3], x.relay);
  x.controller.suspend(); assert.equal(x.controller.state('target').phase, 'unconfirmed');
  x.target.wakeOnLan.via = 'target'; await assert.rejects(x.controller.send(x.target), /目标相同/);
  x.target.wakeOnLan.via = 'local'; await assert.rejects(x.controller.send(x.target), /不支持直接/);
  const y = controllerFixture({ demo: true }); await assert.rejects(y.controller.send(y.target), /演示/); assert.equal(y.calls.length, 0);
});
test('re-pair/removal and backgrounding end observation without affecting a different device or resending', async () => {
  const x = controllerFixture(); await x.controller.send(x.target); x.devices.splice(0, 1, { ...x.target, name: 'Replacement' }); await x.advance(1000);
  assert.equal(x.controller.state('target').phase, 'unconfirmed'); assert.equal(x.calls.length, 1);
  const y = controllerFixture(); await y.controller.send(y.target); y.background(); await y.advance(1000); assert.equal(y.controller.state('target').phase, 'unconfirmed');
});
