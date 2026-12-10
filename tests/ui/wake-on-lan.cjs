const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const tick = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
const ethernet = { name: 'Ethernet', mac: '02:AA:BB:CC:DD:EE', address: '192.168.4.20', broadcast: '192.168.7.255', type: 'ethernet' };
function fixture({ direct = false, failSave = false, interfaces = [ethernet], lookup, demo = false } = {}) {
  const dom = new JSDOM('<main id="root"></main>', { runScripts: 'outside-only' }), w = dom.window, root = w.document.querySelector('main');
  for (const name of ['wake-on-lan.js', 'wake-ui.js']) w.eval(fs.readFileSync(path.join(__dirname, '../../web', name), 'utf8'));
  const target = { id: 'target', name: '办公室电脑', wakeOnLan: { enabled: true, mac: '02:11:22:33:44:55', broadcast: '192.168.7.255', port: 9, via: direct ? 'local' : 'relay' } },
    relay = { id: 'relay', name: 'Mac 中转' }, devices = [target, relay], calls = [], sends = [], notices = [];
  let saves = 0, renders = 0;
  const el = (tag, cls, text) => { const node = w.document.createElement(tag); node.className = cls || ''; if (text !== undefined) node.textContent = text; return node; };
  const button = (text, fn, cls) => { const b = el('button', cls, text); b.addEventListener('click', fn); return b; };
  const input = (value, type = 'text') => { const n = el('input'); n.type = type; n.value = value; return n; };
  const select = (entries, value) => { const n = el('select'); for (const [id, text] of entries) { const o = el('option', '', text); o.value = id; n.append(o); } n.value = value; return n; };
  const ui = w.createLaunchpadWakeUI({ root, el, button, input, select, field: (text, control) => { const n = el('label', '', text); n.append(control); return n; },
    modal: () => { root.replaceChildren(); return root; }, closeDialog() {}, device: () => target, devices: () => devices,
    native: direct ? { wakeOnLan() {} } : null, isDemo: () => demo, icons() {}, toast: (...args) => notices.push(args), render: () => renders++,
    wake: { state: () => null, busy: () => false, send: async d => sends.push({ id: d.id, mac: d.wakeOnLan.mac }) },
    persistWake: async () => { saves++; if (failSave) throw new Error('磁盘已满'); },
    api: async (...args) => { calls.push(args); return lookup ? lookup() : { interfaces }; },
  });
  ui.open();
  return { dom, root, target, relay, devices, ui, calls, sends, notices, saves: () => saves, renders: () => renders,
    field: name => root.querySelector('[data-wol="' + name + '"]'), click: text => { const b = [...root.querySelectorAll('button')].find(b => b.textContent === text); assert(b, text); b.click(); return b; } };
}
test('opening settings reads the paired target and fills its only wired adapter without saving or sending', async () => {
  const x = fixture({ direct: true });
  try {
    assert.equal(x.calls.length, 1); assert.equal(x.sends.length, 0); assert.equal(x.saves(), 0);
    await tick();
    assert.equal(x.calls[0][3], x.target); assert.equal(x.field('mac').value, ethernet.mac);
    assert.equal(x.field('broadcast').value, ethernet.broadcast); assert.equal(x.saves(), 0);
    assert.equal(x.root.querySelector('.lp-wol-interface'), null);
    x.click('保存配置'); await tick(); assert.equal(x.target.wakeOnLan.mac, '02:AA:BB:CC:DD:EE');
    assert.equal(x.saves(), 1); assert.equal(x.sends.length, 0); assert.equal(x.relay.wakeOnLan, undefined);
    x.ui.open(); x.click('发送唤醒请求'); await tick(); assert.equal(x.sends[0].id, 'target');
  } finally { x.dom.window.close(); }
});
test('multiple wired adapters require a choice and Wi-Fi or virtual adapters are excluded', async () => {
  const second = { ...ethernet, name: 'USB Ethernet', mac: '02:AA:BB:CC:DD:FF' };
  const x = fixture({ interfaces: [ethernet, second, { ...ethernet, type: 'wireless', name: 'Wi-Fi' }, { ...ethernet, type: 'virtual', name: 'VPN' }] });
  try {
    await tick(); assert.equal(x.field('mac').value, '02:11:22:33:44:55');
    const choices = x.root.querySelectorAll('.lp-wol-interface'); assert.equal(choices.length, 2);
    choices[1].click(); assert.equal(x.field('mac').value, second.mac); assert.equal(x.saves(), 0); assert.equal(x.sends.length, 0);
  } finally { x.dom.window.close(); }
});
test('a wired adapter with several IPv4 addresses is one choice even with Wi-Fi and VPN present', async () => {
  const x = fixture({ interfaces: [ethernet, { ...ethernet, address: '192.168.4.21' }, { ...ethernet, mac: '02:00:00:00:00:01', type: 'wireless' }, { ...ethernet, mac: '02:00:00:00:00:02', type: 'virtual' }] });
  try { await tick(); assert.equal(x.field('mac').value, ethernet.mac); assert.equal(x.root.querySelector('.lp-wol-interface'), null); }
  finally { x.dom.window.close(); }
});
test('old controllers need manual selection; a Wi-Fi-only target is never autofilled', async () => {
  for (const interfaces of [[{ ...ethernet, type: undefined }], [{ ...ethernet, type: 'wireless' }], []]) {
    const x = fixture({ interfaces });
    try {
      await tick(); assert.equal(x.field('mac').value, '02:11:22:33:44:55');
      const choice = x.root.querySelector('.lp-wol-interface');
      assert.equal(!!choice, interfaces.length === 1 && !interfaces[0].type);
      if (choice) { choice.click(); assert.equal(x.field('mac').value, ethernet.mac); }
    } finally { x.dom.window.close(); }
  }
});
test('failed or offline reads preserve saved settings and allow a manual retry', async () => {
  let offline = true;
  const x = fixture({ lookup: async () => { if (offline) throw new Error('电脑离线'); return { interfaces: [ethernet] }; } });
  try {
    await tick(); assert.equal(x.field('mac').value, '02:11:22:33:44:55'); assert.match(x.root.textContent, /电脑离线/);
    offline = false; x.click('重新读取网卡'); await tick(); assert.equal(x.field('mac').value, ethernet.mac);
    assert.equal(x.saves(), 0); assert.equal(x.sends.length, 0);
  } finally { x.dom.window.close(); }
});
test('a late response cannot overwrite edits, a saved form, a removed target or another opening', async () => {
  for (const action of ['edit', 'save', 'remove', 'reopen', 'close']) {
    let resolve;
    const response = new Promise(done => resolve = done);
    const x = fixture({ direct: true, lookup: () => response });
    try {
      const originalMac = x.field('mac');
      if (action === 'edit') { originalMac.value = '02:00:00:00:00:99'; originalMac.dispatchEvent(new x.dom.window.Event('input')); }
      if (action === 'save') { x.click('保存配置'); await tick(); }
      if (action === 'remove') x.devices.shift();
      if (action === 'reopen') x.ui.open(x.relay);
      if (action === 'close') x.root.remove();
      resolve({ interfaces: [ethernet] }); await tick();
      assert.equal(originalMac.value, action === 'edit' ? '02:00:00:00:00:99' : '02:11:22:33:44:55', action);
      assert.equal(x.sends.length, 0);
    } finally { x.dom.window.close(); }
  }
});
test('demo mode does not automatically read real network hardware', async () => {
  const x = fixture({ demo: true });
  try { await tick(); assert.equal(x.calls.length, 0); assert.equal(x.saves(), 0); }
  finally { x.dom.window.close(); }
});
test('iOS/browser choose another paired relay; self/missing relay and bad inputs do not persist', async () => {
  const x = fixture();
  try {
    assert.equal(x.field('via').options[0].disabled, true); assert.equal(x.field('via').value, 'relay');
    x.field('mac').value = 'FF:FF:FF:FF:FF:FF'; x.click('保存配置'); await tick(); assert.equal(x.saves(), 0); assert.match(x.root.querySelector('[role="alert"]').textContent, /单播/);
    x.field('mac').value = '02:11:22:33:44:55'; x.devices.pop(); x.click('保存配置'); await tick(); assert.equal(x.saves(), 0); assert.match(x.root.querySelector('[role="alert"]').textContent, /代发/);
  } finally { x.dom.window.close(); }
});
test('storage failure restores existing configuration, and configuration can be disabled without a valid adapter', async () => {
  const x = fixture({ direct: true, failSave: true });
  try { const original = x.target.wakeOnLan; x.field('mac').value = '02:AA:BB:CC:DD:EE'; x.click('保存配置'); await tick(); assert.equal(x.target.wakeOnLan, original); assert.match(x.root.querySelector('[role="alert"]').textContent, /磁盘已满/); assert.equal(x.renders(), 0); }
  finally { x.dom.window.close(); }
  const y = fixture();
  try { y.field('enabled').checked = false; y.field('mac').value = ''; y.devices.pop(); y.click('保存配置'); await tick(); assert.equal(y.target.wakeOnLan.enabled, false); assert.equal(y.saves(), 1); assert.equal(y.sends.length, 0); }
  finally { y.dom.window.close(); }
});
test('mobile more menu exposes network wake while the selected computer is offline', () => {
  const dom = new JSDOM('<main><header class="lp-top"></header><div class="lp-app-sectiontitle"></div></main>', { runScripts: 'outside-only' });
  try {
    const w = dom.window, root = w.document.querySelector('main'); let invoked = 0;
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    w.matchMedia = () => ({ addEventListener() {} });
    w.eval(fs.readFileSync(path.join(__dirname, '../../web/mobile-layout.js'), 'utf8'));
    w.createLaunchpadMobileLayout({ root, device: () => ({ name: '离线电脑' }), current: () => ({ online: false }), showView() {},
      features: { toolMode: '', wakeCurrent: () => invoked++ }, icon: () => w.document.createElement('span'), icons() {}, manageApps() {} });
    root.querySelector('.lp-mobile-more').click();
    const wake = [...root.querySelectorAll('dialog button')].find(b => b.textContent === '开机');
    assert(wake); assert.equal(wake.disabled, false); wake.click(); assert.equal(invoked, 1); assert.equal(root.querySelector('dialog').open, false);
  } finally { dom.window.close(); }
});
