import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash, webcrypto } from 'node:crypto';

const require = createRequire(import.meta.url);
const core = require('../../web/transfer-core.js');
const policySource = await readFile(new URL('../../web/power-policy.js', import.meta.url), 'utf8');
const hubSource = await readFile(new URL('../../web/file-hub.js', import.meta.url), 'utf8');
const minute = 60000, hour = 60 * minute;
const hosts = [1, 2].map(n => ({ id: String(n).repeat(24), name: 'Host ' + n, address: 'http://127.0.0.' + n, publicKey: {} }));
const file = { id: 'a'.repeat(24), name: 'hello.txt', size: 5, sha256: createHash('sha256').update('hello').digest('hex') };

function clock() {
  let time = 0, sequence = 0;
  const tasks = new Map(), document = new EventTarget(); document.hidden = false;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [time])); } static now() { return time; } }
  const sandbox = { Date: Clock, document, crypto: webcrypto, Uint8Array, TextEncoder, console,
    setTimeout(fn, ms = 0) { const id = ++sequence; tasks.set(id, { fn, at: time + ms }); return id; },
    clearTimeout(id) { tasks.delete(id); }, addEventListener() {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox); vm.runInContext(policySource, sandbox);
  const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
  return { sandbox, document, now: () => time, flush,
    async advance(ms) {
      const until = time + ms;
      for (let i = 0; ; i++) {
        assert(i < 100000, 'timer loop must make progress');
        const pending = [...tasks].filter(([, task]) => task.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!pending) break;
        const [id, task] = pending; tasks.delete(id); time = task.at; task.fn(); await flush();
      }
      time = until; await flush();
    },
  };
}

function hubSetup(api = async () => ({ jobs: [] }), probe = async () => ({ capabilities: ['fileMesh'] })) {
  const c = clock(), calls = [], purges = [];
  c.sandbox.LaunchpadTransferCore = core;
  vm.runInContext(hubSource, c.sandbox);
  const power = c.sandbox.createLaunchpadPowerPolicy();
  const hub = c.sandbox.createLaunchpadFileHub({ power, devices: () => hosts, isDemo: () => false,
    probe: async d => { calls.push({ route: 'probe', at: c.now(), host: d.id }); return probe(d); },
    api: async (...args) => { calls.push({ route: args[0], at: c.now() }); return api(...args); },
    shelf: async op => { if (op === 'purge') purges.push(c.now()); return {}; },
  });
  return { ...c, power, hub, calls, purges };
}

test('idle communication uses the original rates, then hourly, then every three hours', async () => {
  const c = clock(), power = c.sandbox.createLaunchpadPowerPolicy(), scans = [], statuses = [];
  power.schedule(3000, () => scans.push(c.now()));
  power.schedule(12000, () => statuses.push(c.now()));
  power.setScreensaver(true);
  await c.advance(30 * minute);
  assert.equal(scans.length, 599); assert.equal(statuses.length, 149);
  assert.equal(power.interval(3000), hour);
  const normalCounts = [scans.length, statuses.length];
  await c.advance(50 * minute);
  assert.deepEqual([scans.length, statuses.length], normalCounts, 'no normal-rate callbacks survive deep idle');
  await c.advance(10 * minute);
  assert.equal(scans.length, normalCounts[0] + 1); assert.equal(statuses.length, normalCounts[1] + 1);
  await c.advance(90 * minute);
  assert.equal(power.interval(3000), 3 * hour);
  const afterThreeHours = scans.length;
  await c.advance(2 * hour);
  assert.equal(scans.length, afterThreeHours);
  await c.advance(hour);
  assert.equal(scans.length, afterThreeHours + 1);
  assert.equal(scans.at(-1) - scans.at(-2), 3 * hour);
});

test('waking checks immediately and starts a fresh half-hour grace period next time', async () => {
  const c = clock(), power = c.sandbox.createLaunchpadPowerPolicy(), calls = [];
  power.schedule(3000, () => calls.push(c.now())); power.setScreensaver(true);
  await c.advance(40 * minute); const count = calls.length;
  power.setScreensaver(false); await c.advance(0);
  assert.equal(calls.length, count + 1); assert.equal(calls.at(-1), c.now());
  power.setScreensaver(true); await c.advance(29 * minute);
  assert.equal(power.interval(3000), 3000); assert(calls.length > count + 500);
});

test('wake and activity changes cannot overlap an outstanding check or revive a paused task', async () => {
  const c = clock(), power = c.sandbox.createLaunchpadPowerPolicy();
  let release, calls = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const task = power.schedule(3000, async () => { calls++; if (calls === 1) await wait; });
  await c.advance(3000); power.setScreensaver(true); power.setScreensaver(false); await c.advance(12000);
  assert.equal(calls, 1);
  task.pause(); release(); await c.flush(); await c.advance(hour); assert.equal(calls, 1);
  task.resume(); await c.advance(0); assert.equal(calls, 2);
  task.dispose(); await c.advance(hour); assert.equal(calls, 2);
});

test('idle file hub stops all normal network polling after thirty minutes', async () => {
  const x = hubSetup(); x.power.setScreensaver(true); await x.advance(30 * minute);
  const count = x.calls.length; await x.advance(50 * minute);
  assert.equal(x.calls.length, count);
  x.power.setScreensaver(false); await x.advance(0);
  assert(x.calls.length > count, 'wake refreshes hosts and jobs immediately');
  const awakeCount = x.calls.length; await x.advance(6000); assert(x.calls.length > awakeCount);
  assert.equal(x.purges.length, 1, 'entering and exiting the screensaver never purges transfers');
});

test('online direct-transfer jobs retain short heartbeats and idle backoff returns when done', async () => {
  let done = false;
  const x = hubSetup(async (route, method, input, host) => ({ jobs: route === 'file-mesh/jobs' && host.id === hosts[0].id && !done ?
    [{ id: 'b'.repeat(24), file, targetId: hosts[1].id, targetKind: 'computer', state: 'sending' }] : [] }));
  x.power.setScreensaver(true); await x.advance(31 * minute);
  assert.equal(x.power.interval(3000), 3000);
  const count = x.calls.length; await x.advance(6000); assert(x.calls.length > count);
  done = true; await x.advance(6000); assert.equal(x.power.interval(3000), hour);
  const idleCount = x.calls.length; await x.advance(50 * minute); assert.equal(x.calls.length, idleCount);
});

test('offline and failed jobs do not hold the tablet in fast polling indefinitely', async () => {
  const x = hubSetup(async (route, method, input, host) => ({ jobs: route === 'file-mesh/jobs' && host.id === hosts[0].id ? [
    { id: 'b'.repeat(24), file, targetId: hosts[1].id, targetKind: 'computer', state: 'waiting-relay' },
    { id: 'c'.repeat(24), file, targetId: hosts[0].id, targetKind: 'computer', state: 'failed' },
  ] : [] }), async d => { if (d.id === hosts[1].id) throw Error('offline'); return { capabilities: ['fileMesh'] }; });
  x.power.setScreensaver(true); await x.advance(31 * minute);
  assert.equal(x.power.interval(3000), hour);
  const count = x.calls.length; await x.advance(40 * minute); assert.equal(x.calls.length, count);
});

test('a slow tablet upload continues through screensaver entry and maintains its heartbeat', async () => {
  let release, started;
  const wait = new Promise(resolve => { release = resolve; }), ready = new Promise(resolve => { started = resolve; });
  const x = hubSetup(async route => {
    if (route === 'files') return { id: 'd'.repeat(24), offset: 0, chunkSize: 512 };
    if (route.endsWith('/chunk')) { started(); await wait; return { offset: 5 }; }
    if (route.endsWith('/finish')) return { ...file, id: 'd'.repeat(24) };
    return { jobs: [] };
  });
  const bytes = Buffer.from('hello'), local = { name: file.name, size: 5, slice: (a, b) => ({ arrayBuffer: async () => Uint8Array.from(bytes.subarray(a, b)).buffer }) };
  const transfer = x.hub.sendLocal(local, [hosts[0]]); await ready;
  x.power.setScreensaver(true); await x.advance(31 * minute);
  assert.equal(x.power.interval(3000), 3000); assert.equal(x.purges.length, 1);
  const beats = x.calls.filter(c => c.route === 'file-mesh/presence');
  assert(beats.length > 600); assert.equal(beats.at(-1).at, x.now());
  release(); await transfer; assert.equal(x.hub.localJobs()[0].state, 'done');
  await x.advance(0); assert.equal(x.power.interval(3000), hour);
});

test('native background suspension still stops requests and cancels transfer work', async () => {
  const x = hubSetup(); await x.advance(10000); x.hub.suspend(); await x.flush();
  const count = x.calls.length; await x.advance(4 * hour); assert.equal(x.calls.length, count);
  x.hub.resume(); await x.advance(0); assert(x.calls.length > count);
});

test('a tablet relay keeps its lease through long screensaver sessions and waking does not restart it', async () => {
  let release, started, claims = 0, complete = false;
  const wait = new Promise(resolve => { release = resolve; }), ready = new Promise(resolve => { started = resolve; });
  const job = { id: 'b'.repeat(24), file, targetId: hosts[1].id, targetKind: 'computer', state: 'waiting-relay' };
  const x = hubSetup(async (route, method, input, host) => {
    if (route === 'file-mesh/jobs') return { jobs: host.id === hosts[0].id ? [job] : [] };
    if (route === 'file-mesh/update') { if (input.action === 'claim') claims++; if (input.action === 'done') complete = true; return {}; }
    if (route.startsWith('files/')) return { data: Buffer.from('hello').toString('base64'), offset: 5 };
    if (route === 'file-mesh/relay') {
      if (input.op === 'begin') return { id: 'd'.repeat(24), offset: 0 };
      if (input.op === 'chunk') { started(); await wait; return { offset: 5 }; }
      if (input.op === 'finish') return { ...file, id: 'd'.repeat(24) };
    }
    return {};
  });
  await x.advance(1500); await ready; x.power.setScreensaver(true);
  await x.advance(31 * minute);
  assert.equal(x.power.interval(3000), 3000);
  const leases = x.calls.filter(c => c.route === 'file-mesh/update'); assert(leases.length > 600);
  assert.equal(leases.at(-1).at, x.now());
  x.power.setScreensaver(false); await x.advance(0); assert.equal(claims, 1); assert.equal(x.purges.length, 1);
  release(); await x.flush(); assert.equal(complete, true); assert.equal(claims, 1);
});

test('an hourly check that discovers a new online job restores the short heartbeat immediately', async () => {
  let available = false;
  const x = hubSetup(async (route, method, input, host) => ({ jobs: available && route === 'file-mesh/jobs' && host.id === hosts[0].id ?
    [{ id: 'b'.repeat(24), file, targetId: hosts[1].id, targetKind: 'computer', state: 'sending' }] : [] }));
  x.power.setScreensaver(true); await x.advance(40 * minute); available = true;
  const count = x.calls.length; await x.advance(40 * minute); assert.equal(x.calls.length, count);
  await x.advance(10 * minute); assert.equal(x.power.interval(3000), 3000);
  const resumed = x.calls.length; await x.advance(6000); assert(x.calls.length > resumed);
});

test('failed online relays retry at the normal interval instead of spinning immediately', async () => {
  let claims = 0;
  const x = hubSetup(async (route, method, input, host) => {
    if (route === 'file-mesh/jobs') return { jobs: host.id === hosts[0].id ? [{ id: 'b'.repeat(24), file, targetId: hosts[1].id, targetKind: 'computer', state: 'waiting-relay' }] : [] };
    if (route === 'file-mesh/update' && input.action === 'claim') claims++;
    if (route === 'file-mesh/relay') throw Error('network error');
    return {};
  });
  x.power.setScreensaver(true); await x.advance(15000); assert.equal(claims, 5);
});

const backgroundSource = await readFile(new URL('../../web/background.js', import.meta.url), 'utf8');
test('background stops animation callbacks under the screensaver and with effects disabled', async () => {
  const c = clock(); let callbacks = 0, paints = 0;
  const state = { particles: true, motion: true, background: 'meteor' }, sleeper = { hidden: true };
  const context = new Proxy({}, { get: (_, key) => key === 'clearRect' ? () => paints++ : () => ({ addColorStop() {} }), set: () => true });
  const canvas = { getContext: () => context };
  const root = { clientWidth: 1524, clientHeight: 1016, isConnected: true, dataset: { theme: 'dark' }, querySelector: s => s === '.lp-particles' ? canvas : sleeper };
  Object.assign(c.sandbox, {
    devicePixelRatio: 2, matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: fn => c.sandbox.setTimeout(() => { callbacks++; fn(c.now()); }, 1000 / 144),
    cancelAnimationFrame: id => c.sandbox.clearTimeout(id),
    ResizeObserver: class { constructor(fn) { this.fn = fn; } observe() { this.fn(); } disconnect() {} },
  });
  vm.runInContext(backgroundSource, c.sandbox);
  const atmosphere = c.sandbox.createAtmosphere(root, () => state);
  await c.advance(10000); assert(callbacks > 200 && callbacks < 250); assert.equal(paints, callbacks);
  sleeper.hidden = false; atmosphere.invalidate(); const old = callbacks;
  await c.advance(10000); assert.equal(callbacks, old, 'screensaver causes zero canvas callbacks');
  sleeper.hidden = true; state.particles = false; atmosphere.invalidate(); await c.advance(10000); assert.equal(callbacks, old);
  state.particles = true; state.motion = false; atmosphere.invalidate(); await c.advance(10000); assert.equal(callbacks, old + 1, 'static backgrounds paint only once');
  state.motion = true; atmosphere.invalidate(); await c.advance(100); atmosphere.suspend(); const paused = callbacks;
  await c.advance(10000); assert.equal(callbacks, paused); atmosphere.resume(); await c.advance(100); assert(callbacks > paused);
});
