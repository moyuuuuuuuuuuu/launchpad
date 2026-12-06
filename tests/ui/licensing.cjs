const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const { generateKeyPairSync, sign, createHash } = require('node:crypto');
const web = path.resolve(__dirname, '../../web');
const source = fs.readFileSync(path.join(web, 'licensing.js'), 'utf8');
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
const controllerId = 'a'.repeat(32);
const free = { configured: false, canUsePro: false, access: 'free' };
const paid = { configured: true, canUsePro: true, access: 'subscription', controllerId,
  subscriptionUntil: '2028-01-10T00:00:00.000Z', fallbackFeatureVersion: '1.0' };
function setup(api = async () => free, state = {}, extra = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost:43120', runScripts: 'outside-only' });
  const w = dom.window, root = w.document.querySelector('#lp-dark');
  let target = { id: 'computer-1' }, demo = false, saves = 0;
  const notices = [];
  w.eval(source);
  const ui = w.createLaunchpadLicensing({ root, api, state, save: () => saves++, device: () => target,
    isDemo: () => demo, toast: (...args) => notices.push(args), ...extra });
  return { dom, w, root, state, ui, notices, saves: () => saves,
    select(value) { target = value; }, demo(value) { demo = value; } };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('unconfigured installs explain plans without a purchase or activation action', async () => {
  const x = setup();
  try {
    await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-license-pane').textContent, /Pro 尚未开放购买/);
    assert.match(x.root.querySelector('.lp-license-pane').textContent, /月付连续付费覆盖满 12 个月/);
    assert.equal(x.root.querySelector('.lp-license-pane form').hidden, true);
    assert.equal(x.saves(), 0);
  } finally { x.dom.window.close(); }
});

test('verified status shows separate subscription and fallback rights and restores the bound ID', async () => {
  const x = setup(async () => paid);
  try {
    await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-license-details').textContent, /Pro 1.0/);
    assert.equal(x.root.querySelector('.lp-license-pane form').hidden, false);
    assert.equal(x.state.licensingControllerId, controllerId);
    assert.equal(x.saves(), 1);
    await x.ui.refresh();
    assert.equal(x.saves(), 1);
  } finally { x.dom.window.close(); }
});

test('expired subscriptions retain the fallback message instead of showing active Pro', async () => {
  const x = setup(async () => ({ ...paid, canUsePro: false, access: 'fallback' }));
  try {
    await x.ui.refresh();
    assert.equal(x.root.querySelector('.lp-license-card h3').textContent, '免费版');
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /回退版本/);
    assert.match(x.root.querySelector('.lp-license-details').textContent, /Pro 1.0/);
  } finally { x.dom.window.close(); }
});

test('revoked device rights are explained separately from an ordinary subscription expiry', async () => {
  const x = setup(async () => ({ ...paid, canUsePro: false, access: 'revoked', deviceStatus: 'revoked', revision: 2 }));
  try {
    await x.ui.refresh();
    assert.equal(x.root.querySelector('.lp-license-card h3').textContent, '此设备授权已撤销');
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /已解绑或账户已停用/);
    assert.doesNotMatch(x.root.querySelector('.lp-license-details').textContent, /Pro 1.0/);
  } finally { x.dom.window.close(); }
});

test('expired offline leases distinguish paid-through time from latest-version validation', async () => {
  const x = setup(async () => ({ ...paid, canUsePro: false, access: 'fallback', leaseUntil: '2020-01-01T00:00:00.000Z' }));
  try {
    await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /离线验证已过期/);
    assert.match(x.root.querySelector('.lp-license-details').textContent, /订阅有效至/);
    assert.match(x.root.querySelector('.lp-license-details').textContent, /本次离线验证有效至/);
    assert.match(x.root.querySelector('.lp-license-details').textContent, /Pro 1.0/);
  } finally { x.dom.window.close(); }
});

test('offline and older servers do not invent an activation or modify existing configuration', async () => {
  const state = { devices: [{ id: 'computer-1', token: 'preserved' }], scenes: [{ id: 'existing' }] };
  const original = JSON.stringify(state);
  const x = setup(async () => { throw new Error('接口不存在'); }, state);
  try {
    await x.ui.refresh();
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /更新控制端/);
    assert.equal(JSON.stringify(state), original);
  } finally { x.dom.window.close(); }
});

test('switching computers ignores a stale subscription response', async () => {
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const x = setup(async (_, __, ___, target) => target.id === 'computer-1' ? first : free);
  try {
    const pending = x.ui.refresh();
    x.select({ id: 'computer-2' }); await x.ui.refresh();
    release(paid); await pending;
    assert.equal(x.ui.status().configured, false);
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /尚未开放/);
  } finally { x.dom.window.close(); }
});

test('an activation uses the captured target, clears credentials, and persists no credential in UI state', async () => {
  const calls = [], x = setup(async (route, method, payload, target) => {
    calls.push({ route, method, payload, target }); return paid;
  });
  try {
    await x.ui.refresh();
    const input = x.root.querySelector('.lp-license-credential'); input.value = 'official-credential';
    x.root.querySelector('.lp-license-pane form').dispatchEvent(new x.w.Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    assert.equal(calls.at(-1).method, 'POST');
    assert.equal(calls.at(-1).payload.controllerId, controllerId);
    assert.equal(calls.at(-1).target.id, 'computer-1');
    assert.equal(input.value, '');
    assert(!JSON.stringify(x.state).includes('official-credential'));
    assert.equal(x.notices.length, 1);
  } finally { x.dom.window.close(); }
});

test('a mismatched device identity blocks credential submission and preserves the local identity', async () => {
  const state = { licensingControllerId: 'b'.repeat(32) };
  const x = setup(async () => paid, state);
  try {
    await x.ui.refresh();
    assert.equal(x.root.querySelector('.lp-license-pane form').hidden, true);
    assert.equal(state.licensingControllerId, 'b'.repeat(32));
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /重新配对/);
  } finally { x.dom.window.close(); }
});

test('demo and unpaired states make no license request and can recover a disabled refresh control', async () => {
  let release, calls = 0;
  const first = new Promise(resolve => { release = resolve; });
  const x = setup(async () => { calls++; return first; });
  try {
    const pending = x.ui.refresh();
    x.select(null); await x.ui.refresh();
    assert.equal(x.root.querySelector('.lp-license-card button').disabled, false);
    release(paid); await pending;
    x.demo(true); await x.ui.refresh();
    assert.equal(calls, 1);
    assert.match(x.root.querySelector('.lp-license-card [role="status"]').textContent, /不读取/);
    assert.equal(x.saves(), 0);
  } finally { x.dom.window.close(); }
});

const canonical = value => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
function nativeDevice() {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = keys.publicKey.export({ format: 'jwk' }), deviceId = 'd_' + createHash('sha256').update(canonical(publicKey)).digest('hex');
  const calls = [];
  return { publicKey, deviceId, calls, async invoke(operation, input) {
    calls.push({ operation, input });
    return operation === 'public' ? { publicKey, deviceId } : { signature: sign('sha256', Buffer.from('launchpad-license-device/v1\n' + canonical(input)), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
  } };
}
function nativeSetup(api, device, state = {}) {
  const x = setup(api, state, { licenseIdentity: device.invoke }); x.w.LaunchpadNative = { licenseIdentity() {} }; x.w.TextEncoder = TextEncoder;
  x.w.eval(fs.readFileSync(path.join(web, 'transfer-core.js'), 'utf8'));
  return x;
}
function activationChallenge(target, payload, device) {
  return { schema: 1, purpose: 'launchpad-license-activation', issuer: target.id, id: 'activation_' + 'a'.repeat(32), action: 'restore', deviceId: device.deviceId, pairingId: target.deviceId,
    nonce: 'A'.repeat(43), credentialHash: createHash('sha256').update(canonical({ credential: payload.credential, priorAccountRevocation: payload.priorAccountRevocation ?? null })).digest('hex'), expiresAt: new Date(Date.now() + 300000).toISOString() };
}

test('lp2 UI restoration signs the exact computer challenge and stores only the native public identity', async () => {
  const device = nativeDevice(), calls = [], target = { id: 'a'.repeat(24), deviceId: 'b'.repeat(16), token: 'paired-token', address: 'http://127.0.0.1:43120' };
  const x = nativeSetup(async (route, method, payload, captured) => {
    calls.push({ route, method, payload, captured });
    if (route === 'license/challenge') return activationChallenge(captured, payload, device);
    return { ...paid, controllerId: method === 'POST' ? device.deviceId : controllerId, deviceProofSupported: true };
  }, device);
  try {
    x.select(target); await x.ui.refresh(); assert.equal(x.state.licensingControllerId, device.deviceId);
    x.root.querySelector('.lp-license-credential').value = 'lp2.isolated.fixture';
    x.root.querySelector('.lp-license-pane form').dispatchEvent(new x.w.Event('submit', { bubbles: true, cancelable: true })); await flush();
    assert.equal(calls.length, 3); assert.equal(calls[1].route, 'license/challenge'); assert.equal(calls[2].route, 'license'); assert.equal(calls[2].payload.controllerId, device.deviceId);
    const { verifyDeviceProof } = await import('../../agent/device-proof.mjs'); assert.equal(verifyDeviceProof(device.calls.find(call => call.operation === 'sign').input, device.publicKey, calls[2].payload.signature), true);
    assert(!JSON.stringify(x.state).includes('lp2.isolated')); assert.equal(x.notices.length, 1);
  } finally { x.dom.window.close(); }
});

test('a changed credential hash or pairing in a PC challenge never reaches native signing or activation', async () => {
  for (const change of [{ credentialHash: 'f'.repeat(64) }, { pairingId: 'other-pairing' }]) {
    const device = nativeDevice(), calls = [], x = nativeSetup(async (route, method, payload, target) => {
      calls.push(route); return route === 'license/challenge' ? { ...activationChallenge(target, payload, device), ...change } : { ...paid, deviceProofSupported: true };
    }, device);
    try {
      await x.ui.refresh(); x.root.querySelector('.lp-license-credential').value = 'lp2.isolated.fixture';
      x.root.querySelector('.lp-license-pane form').dispatchEvent(new x.w.Event('submit', { bubbles: true, cancelable: true })); await flush();
      assert.equal(device.calls.filter(call => call.operation === 'sign').length, 0); assert.deepEqual(calls, ['license', 'license/challenge']); assert.match(x.root.querySelector('.lp-license-pane .lp-error').textContent, /挑战不匹配/);
    } finally { x.dom.window.close(); }
  }
});

test('switching PCs while obtaining a challenge cancels an unsubmitted lp2 activation', async () => {
  const device = nativeDevice(), calls = []; let complete;
  const x = nativeSetup(async (route, method, payload, target) => {
    calls.push(route); if (route === 'license/challenge') return new Promise(resolve => { complete = () => resolve(activationChallenge(target, payload, device)); });
    return { ...paid, deviceProofSupported: true };
  }, device);
  try {
    await x.ui.refresh(); x.root.querySelector('.lp-license-credential').value = 'lp2.isolated.fixture'; x.root.querySelector('.lp-license-pane form').dispatchEvent(new x.w.Event('submit', { bubbles: true, cancelable: true })); await flush();
    x.select({ id: 'another-pc' }); complete(); await flush(); assert.deepEqual(calls, ['license', 'license/challenge']); assert.equal(device.calls.filter(call => call.operation === 'sign').length, 0); assert.equal(x.notices.length, 0);
  } finally { x.dom.window.close(); }
});

test('lp2 requires native identity support and never falls back to a copyable random device ID', async () => {
  const calls = [], x = setup(async (route, method) => { calls.push([route, method]); return { ...paid, deviceProofSupported: true }; });
  try {
    await x.ui.refresh(); x.root.querySelector('.lp-license-credential').value = 'lp2.isolated.fixture'; x.root.querySelector('.lp-license-pane form').dispatchEvent(new x.w.Event('submit', { bubbles: true, cancelable: true })); await flush();
    assert.deepEqual(calls, [['license', 'GET']]); assert.match(x.root.querySelector('.lp-license-pane .lp-error').textContent, /更新原生平板端/);
  } finally { x.dom.window.close(); }
});
