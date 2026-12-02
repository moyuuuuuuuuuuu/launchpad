const { JSDOM } = require('jsdom');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const source = fs.readFileSync(path.resolve(__dirname, '../../web/running-apps.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => resolve = done); return { promise, resolve }; };
const app = (id, name = id) => ({ id, name, canQuit: true, canMinimize: true, active: false, minimized: false });
function fixture(demo = false) {
  const dom = new JSDOM('<div id="lp-dark"><div class="lp-app-sectiontitle"></div><div class="lp-foot"></div></div>', { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; w.CSS = { escape: value => value }; w.eval(source);
  const hosts = [{ id: 'mac', name: 'Mac', apps: [{ name: 'A' }, { name: 'B' }] }, { id: 'win', name: 'Win', apps: [{ name: 'C' }] }];
  let selected = 0, actionResponse = async () => ({ status: 'pending' });
  const lists = new Map([['mac', [app('a', 'A'), app('b', 'B')]], ['win', [app('c', 'C')]]]), calls = [], notices = [];
  const root = w.document.querySelector('#lp-dark');
  const context = { root, state: { runningAppsLayout: 'grid' }, devices: () => hosts, device: () => hosts[selected], isDemo: () => demo, save() {}, touch() {}, icons() {}, toast: text => notices.push(text),
    icon: () => w.document.createElement('i'),
    api: async (route, method, payload, host) => { calls.push({ route, method, payload, host }); return route === 'running-apps' ? { apps: lists.get(host.id) } : actionResponse(payload, host); },
    selectDevice: id => { selected = hosts.findIndex(host => host.id === id); tasks.update(); }, showView: () => tasks.hide() };
  const tasks = w.createLaunchpadRunningApps(context); tasks.show();
  return { dom, w, root, tasks, lists, calls, notices, setAction: fn => actionResponse = fn, q: selector => root.querySelector(selector), cards: () => [...root.querySelectorAll('.lp-task-card')] };
}
function gesture(f, node, dx, dy, cancel = false) {
  for (const [type, x, y] of [['pointerdown', 200, 200], ['pointermove', 200 + dx, 200 + dy], [cancel ? 'pointercancel' : 'pointerup', 200 + dx, 200 + dy]]) {
    const event = new f.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); Object.defineProperty(event, 'pointerId', { value: 1 }); node.dispatchEvent(event);
  }
}
(async () => {
  const f = fixture();
  try {
    await tick(); assert.equal(f.cards().length, 2);
    f.q('.lp-task-close').click(); await tick();
    assert.equal(f.cards().length, 2, 'pending exit must retain the card'); assert.equal(f.cards()[0].dataset.pending, 'true');
    assert.ok(f.notices.at(-1).includes('仍在运行'));
    const wait = deferred(); f.setAction(() => wait.promise);
    f.q('.lp-task-minimize').click(); await tick();
    f.q('.lp-running-host').value = 'win'; f.q('.lp-running-host').dispatchEvent(new f.w.Event('change')); await tick();
    assert.equal(f.cards()[0].dataset.appId, 'c');
    wait.resolve({ status: 'minimized' }); await tick();
    assert.equal(f.cards()[0].dataset.minimized, 'false', 'late response from the old host cannot alter the new host');
    assert.equal(f.calls.find(call => call.payload?.action === 'minimize').host.id, 'mac');
    f.lists.set('win', [{ ...app('c', 'C'), canMinimize: false, minimizeReason: '需要辅助功能权限' }]);
    f.q('.lp-running-refresh').click(); await tick();
    const before = f.calls.filter(call => call.route.endsWith('/action')).length;
    gesture(f, f.q('.lp-task-open'), 120, 0); await tick();
    assert.equal(f.calls.filter(call => call.route.endsWith('/action')).length, before); assert.match(f.notices.at(-1), /辅助功能/);
    assert.equal(f.q('.lp-task-minimize').disabled, true);
  } finally { f.dom.window.close(); }
  const demo = fixture(true);
  try {
    await tick();
    gesture(demo, demo.q('.lp-task-open'), 120, 0); await tick();
    assert.equal(demo.cards()[0].dataset.minimized, 'true'); assert.equal(demo.cards().length, 2);
    demo.q('.lp-task-open').click(); await tick(); assert.equal(demo.cards()[0].dataset.minimized, 'false');
    gesture(demo, demo.q('.lp-task-open'), -120, 0, true); await tick(); assert.equal(demo.cards().length, 2);
    gesture(demo, demo.q('.lp-task-open'), -120, 0); await tick(); assert.equal(demo.cards().length, 1);
    demo.tasks.setLayout('stack');
    gesture(demo, demo.q('.lp-task-open'), 0, 120); await tick(); assert.equal(demo.cards()[0].dataset.minimized, 'true');
    demo.q('.lp-task-open').click(); await tick();
    gesture(demo, demo.q('.lp-task-open'), 0, -120); await tick(); assert.equal(demo.cards().length, 0); assert.equal(demo.q('.lp-running-empty').hidden, false);
    assert.equal(demo.calls.length, 0, 'demo gestures never call the control API');
  } finally { demo.dom.window.close(); }
  console.log('Running-app UI passed: grid/stack gestures, minimize/restore, pending quit, host isolation, missing permission, cancellation and empty state.');
})().catch(error => { console.error(error); process.exitCode = 1; });
