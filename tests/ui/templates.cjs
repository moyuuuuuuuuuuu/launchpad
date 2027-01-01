const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const web = path.resolve(__dirname, '../../web');
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
const flush = async () => { for (let i = 0; i < 120; i++) await Promise.resolve(); };

async function setup({ pro = true, failAudio = false, persist } = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost', runScripts: 'outside-only' });
  const w = dom.window, root = w.document.querySelector('#lp-dark');
  for (const file of ['workspace-core.js', 'template-core.js', 'templates.js']) w.eval(fs.readFileSync(path.join(web, file), 'utf8'));
  const state = { devices: [{ id: 'mac', name: 'Mac', os: 'mac', token: 'private-pairing', apps: [] }, { id: 'win', name: 'Windows', os: 'windows', apps: [] }], selected: 0, scenes: [] };
  let writes = 0, blocked = false, demo = false, suspended = false, hook;
  const model = w.LaunchpadWorkspaceCore.createStore(state, { persist: () => { writes++; persist?.(); } });
  const catalogs = { mac: [{ id: 'editor', name: '编辑器', kind: 'path', path: '/not-for-export' }, { id: 'browser', name: '浏览器', kind: 'path' },
    { id: 'folder', name: '项目', kind: 'folder' }, { id: 'docs', name: '文档', kind: 'website' }], win: [{ id: 'helper', name: '辅助应用', kind: 'aumid' }] };
  const audio = { outputs: [{ id: 'headphones', name: '耳机' }], inputs: [{ id: 'mic', name: '麦克风' }], microphone: { available: true } };
  const calls = [], notices = [];let openedScenes=0;
  const api = async (endpoint, method, payload, host) => {
    calls.push({ endpoint, method, payload, host: host.id });
    await hook?.(endpoint,method,payload,host);
    if (endpoint === 'license') return { canUsePro: pro };
    if (endpoint === 'status') return { id: host.id, audio: { available: true } };
    if (endpoint.startsWith('apps?')) return { apps: structuredClone(catalogs[host.id]) };
    if (endpoint === 'audio-devices') { if (failAudio) throw new Error('unavailable'); return structuredClone(audio); }
    if (endpoint === 'apps' && method === 'POST') {
      const item = { id: 'registered-' + catalogs[host.id].length, name: payload.name, kind: payload.kind, path: payload.path };
      catalogs[host.id].push(item); return item;
    }
    throw new Error('Unexpected endpoint ' + endpoint);
  };
  const ui = w.createLaunchpadTemplates({ root, state, devices: () => state.devices, device: () => state.devices[state.selected], api,
    isDemo: () => demo, isSuspended:()=>suspended, toast: (...args) => notices.push(args), showPreferences() {}, openScenes() {openedScenes++;}, workspaceModel: () => model,
    isBusy: () => blocked, onDeployed() {} });
  function input(label) { const element = root.querySelector(`[aria-label="${label}"]`); assert(element, label); return element; }
  function click(label) { const button = [...root.querySelectorAll('.lp-templates-pane button')].find(element => element.textContent === label); assert(button, label); button.click(); return button; }
  const choose = async (label = '开始工作') => { click('配置' + label); await flush(); };
  const select = (label, value) => { const element = input(label); element.value = value; element.dispatchEvent(new w.Event('change')); };
  const preview = async () => { click('预览步骤'); await flush(); };
  const save = async () => { click('保存到当前场景'); await flush(); };
  return { dom, w, root, state, model, ui, calls, catalogs, audio, notices, choose, select, input, click, preview, save,
    writes: () => writes, openedScenes:()=>openedScenes, blocked: value => { blocked = value; },
    pro: value=>{pro=value;},demo: value=>{demo=value;},suspend:()=>{suspended=true;},hook:value=>{hook=value;},
    error: () => root.querySelector('.lp-template-wizard [role="alert"]').textContent };
}

test('saved-flow navigation is available before choosing a template, including for free users',async()=>{
 const x=await setup({pro:false});try{x.click('查看已保存快捷流程');assert.equal(x.openedScenes(),1);assert.equal(x.writes(),0);assert.equal(x.calls.length,0);}finally{x.dom.window.close();}
});

test('real Mac and Windows catalog kinds populate only the matching template fields', async () => {
  const x = await setup();
  try {
    await x.choose();
    const values = label => Array.from(x.input(label).options, option => option.value);
    assert.deepEqual(values('工作应用（必选）'), ['', 'editor', 'browser']);
    assert.deepEqual(values('浏览器（可跳过）'), ['', 'editor', 'browser']);
    assert.deepEqual(values('项目文件夹（可跳过）'), ['', 'folder']);
    assert.deepEqual(values('文档或看板网站（可跳过）'), ['', 'docs']);
    x.select('工作应用（必选）', 'editor'); x.select('辅助电脑（可选）', 'win'); await flush();
    assert.deepEqual(values('辅助电脑应用（可跳过）'), ['', 'helper']);
    x.select('辅助电脑应用（可跳过）', 'helper'); await x.preview(); await x.save();
    assert.equal(x.state.scenes.length, 1);
    assert(x.state.scenes[0].steps.some(step => step.hostId === 'win' && step.value === 'helper'));
  } finally { x.dom.window.close(); }
});

test('missing optional shortcuts explain how to register them without inventing catalog entries', async () => {
  const x = await setup();
  try {
    x.catalogs.mac = x.catalogs.mac.filter(app => !['folder', 'website'].includes(app.kind));
    await x.choose();
    assert.match(x.input('项目文件夹（可跳过）').parentElement.textContent, /尚未登记文件夹/);
    assert.match(x.input('文档或看板网站（可跳过）').parentElement.textContent, /尚未登记网站/);
    x.select('工作应用（必选）', 'editor'); await x.preview(); await x.save();
    assert.equal(x.state.scenes.length, 1);
    assert.deepEqual(Array.from(x.state.scenes[0].steps, step => step.value), ['editor']);
  } finally { x.dom.window.close(); }
});

test('preview is read-only; a mock-authorized deployment saves typed configuration without executing it', async () => {
  const x = await setup();
  try {
    const before = JSON.stringify(x.state);
    await x.choose(); x.select('工作应用（必选）', 'editor'); await x.preview();
    assert.equal(JSON.stringify(x.state), before); assert.equal(x.writes(), 0);
    assert.match(x.root.querySelector('.lp-template-preview').textContent, /Mac · 编辑器/);
    await x.save(); assert.equal(x.state.scenes.length, 1); assert.equal(x.writes(), 1);
    assert.equal(x.state.scenes[0].steps[0].value, 'editor');
    assert.match(x.root.querySelector('.lp-template-success').textContent, /尚未执行/);
    assert(x.calls.every(call => ['status', 'license', 'audio-devices'].includes(call.endpoint) || call.endpoint.startsWith('apps?')));
    assert(!JSON.stringify(x.state.scenes).includes('private-pairing') && !JSON.stringify(x.state.scenes).includes('/not-for-export'));
  } finally { x.dom.window.close(); }
});

test('free users can preview but cannot deploy through the Pro template action', async () => {
  const x = await setup({ pro: false });
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor'); await x.preview(); await x.save();
    assert.equal(x.state.scenes.length, 0); assert.equal(x.writes(), 0); assert.match(x.error(), /需要有效 Pro/);
  } finally { x.dom.window.close(); }
});

test('expiry during the final computer refresh cannot save a template using the earlier permission',async()=>{
 const x=await setup();try{await x.choose();x.select('工作应用（必选）','editor');await x.preview();x.hook(endpoint=>{if(endpoint==='status')x.pro(false);});await x.save();assert.equal(x.writes(),0);assert.equal(x.state.scenes.length,0);assert.match(x.error(),/需要有效 Pro/);}finally{x.dom.window.close();}
});

test('background entry, demo entry or a changed pairing during refresh requires a new explicit template review',async()=>{
 for(const change of [x=>x.suspend(),x=>x.demo(true),x=>{x.state.devices[0].token='replacement-pairing';}]){
  const x=await setup();try{await x.choose();x.select('工作应用（必选）','editor');await x.preview();x.hook(endpoint=>{if(endpoint==='status')change(x);});await x.save();assert.equal(x.writes(),0);assert.equal(x.state.scenes.length,0);assert.match(x.error(),/已改变/);}finally{x.dom.window.close();}
 }
});

test('microphone defaults to unchanged and explicit unmute invalidates the previous preview', async () => {
  const x = await setup();
  try {
    await x.choose('进入会议'); x.select('会议应用（必选）', 'editor'); await x.preview();
    assert(!x.root.querySelector('.lp-template-preview ol').textContent.includes('麦克风'));
    x.select('麦克风状态', 'unmute');
    assert.equal(x.root.querySelector('.lp-template-preview').hidden, true);
    await x.preview(); assert.match(x.root.querySelector('.lp-template-preview ol').textContent, /取消麦克风静音/);
    await x.save(); assert.equal(x.state.scenes[0].steps.find(step => step.type === 'micMute').value, false);
    assert(!x.calls.some(call => ['microphone', 'execute', 'launch', 'action'].includes(call.endpoint)));
  } finally { x.dom.window.close(); }
});

test('a workspace change after preview cannot silently save into a different workspace', async () => {
  const x = await setup();
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor'); await x.preview();
    const id = x.model.create('另一个'); x.model.switchTo(id); await x.save();
    assert.equal(x.state.scenes.length, 0); assert.match(x.error(), /场景已改变/);
    assert.equal(x.model.snapshot('default').configuration.scenes.length, 0);
  } finally { x.dom.window.close(); }
});

test('an application removed after preview blocks deployment without changing the saved state', async () => {
  const x = await setup();
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor'); await x.preview();
    x.catalogs.mac = x.catalogs.mac.filter(app => app.id !== 'editor'); await x.save();
    assert.equal(x.state.scenes.length, 0); assert.equal(x.writes(), 0); assert.match(x.error(), /重新映射/);
  } finally { x.dom.window.close(); }
});

test('changed labels update the preview and require a second explicit confirmation', async () => {
  const x = await setup();
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor'); await x.preview();
    x.catalogs.mac[0].name = '新编辑器'; await x.save();
    assert.equal(x.state.scenes.length, 0); assert.match(x.error(), /请确认后再次保存/);
    assert.match(x.root.querySelector('.lp-template-preview ol').textContent, /新编辑器/);
    await x.save(); assert.equal(x.state.scenes[0].steps[0].label, '新编辑器');
  } finally { x.dom.window.close(); }
});

test('manual path registration is an explicit separate configuration action and never a launch', async () => {
  const x = await setup();
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor'); x.select('要登记的模板位置', 'project');
    x.input('入口名称').value = '新的项目'; x.input('入口路径或网址').value = '/Projects/example';
    x.click('登记入口并选中'); await flush(); await x.preview(); await x.save();
    const registration = x.calls.find(call => call.endpoint === 'apps' && call.method === 'POST');
    assert.equal(registration.payload.kind, 'folder'); assert.equal(registration.host, 'mac');
    assert(x.state.scenes[0].steps.some(step => step.value.startsWith('registered-')));
    assert(!JSON.stringify(x.state.scenes).includes('/Projects/example'));
    assert(!x.calls.some(call => ['execute', 'launch', 'action'].includes(call.endpoint)));
  } finally { x.dom.window.close(); }
});

test('audio listing failures can be skipped and do not prevent an application-only template', async () => {
  const x = await setup({ failAudio: true });
  try {
    await x.choose(); assert.match(x.root.querySelector('.lp-template-wizard [role="status"]').textContent, /声音设备暂不可读/);
    x.select('工作应用（必选）', 'editor'); await x.preview(); await x.save();
    assert.deepEqual(Array.from(x.state.scenes[0].steps, step => step.type), ['launch']);
  } finally { x.dom.window.close(); }
});

test('empty volume values and storage failures never create a partial scene', async () => {
  const x = await setup({ persist: () => { throw new Error('模拟存储失败'); } });
  try {
    await x.choose(); x.select('工作应用（必选）', 'editor');
    const enabled = x.input('设置系统音量（默认保持当前）'); enabled.checked = true; enabled.dispatchEvent(new x.w.Event('change'));
    const volume = x.input('模板音量'); volume.value = ''; volume.dispatchEvent(new x.w.Event('input'));
    await x.preview(); assert.match(x.error(), /0–100/); assert.equal(x.state.scenes.length, 0);
    enabled.checked = false; enabled.dispatchEvent(new x.w.Event('change')); await x.preview();
    const before = JSON.stringify(x.state); await x.save(); assert.match(x.error(), /存储失败/); assert.equal(JSON.stringify(x.state), before);
  } finally { x.dom.window.close(); }
});

test('real HTTP and signed activation integrate with template saving on an isolated mock platform', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const os = require('node:os');
  const { generateKeyPairSync } = require('node:crypto');
  const { createAgent } = await import('../../agent/server.mjs');
  const { signLicense } = await import('../../agent/test/fixtures/test-issuer.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-template-http-'));
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const now = '2027-01-10T00:00:00.000Z';
  let agent, dom, executions = 0;
  try {
    agent = await createAgent({ dataDir: dir, receiveDir: path.join(dir, 'received'), discovery: false, pairCode: '123456',
      licensePublicKeys: { 'test-only': keys.publicKey }, licenseVersion: '1.0.0', licenseNow: () => now,
      platform: { system: { os: 'windows', name: 'HTTP 测试电脑' }, actions: [],
        listInstalledApps: async () => [{ id: 'editor', name: '编辑器', target: '/fixture/editor', kind: 'path' }],
        getAudio: async () => ({ available: true }), getAudioDevices: async () => ({ outputs: [], inputs: [], microphone: { available: false } }),
        launchApp: async () => { executions++; throw new Error('Template deployment must not execute'); } } });
    await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${agent.server.address().port}`;
    const paired = await (await fetch(base + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '123456' }) })).json();
    const api = async (endpoint, method, payload) => {
      const response = await fetch(base + '/api/' + endpoint, { method, headers: { Authorization: `Bearer ${paired.token}`, 'Content-Type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error); return value;
    };
    const credential = signLicense({ keyId: 'test-only', privateKey: keys.privateKey, claims: { schema: 1, product: 'launchpad-pro',
      licenseId: 'test-license', subjectId: 'test-customer', deviceId: 'a'.repeat(32), issuedAt: now,
      subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0' } });
    assert.equal((await api('license', 'POST', { controllerId: 'a'.repeat(32), credential })).canUsePro, true);
    dom = new JSDOM(html, { url: base, runScripts: 'outside-only' });
    const w = dom.window, root = w.document.querySelector('#lp-dark');
    for (const file of ['workspace-core.js', 'template-core.js', 'templates.js']) w.eval(fs.readFileSync(path.join(web, file), 'utf8'));
    const state = { devices: [{ id: paired.id, name: paired.name, token: paired.token, apps: [] }], selected: 0, scenes: [] };
    const model = w.LaunchpadWorkspaceCore.createStore(state);
    const ui = w.createLaunchpadTemplates({ root, state, devices: () => state.devices, device: () => state.devices[0], api,
      isDemo: () => false, toast() {}, showPreferences() {}, openScenes() {}, workspaceModel: () => model, isBusy: () => false });
    async function click(label) {
      [...root.querySelectorAll('.lp-templates-pane button')].find(button => button.textContent === label).click();
      for (let i = 0; ui.busy && i < 500; i++) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(ui.busy, false, 'HTTP workflow finishes');
    }
    await click('配置开始工作');
    const selected = root.querySelector('[aria-label="工作应用（必选）"]'); selected.value = 'editor'; selected.dispatchEvent(new w.Event('change'));
    await click('预览步骤'); assert.equal(state.scenes.length, 0);
    await click('保存到当前场景');
    assert.equal(state.scenes.length, 1); assert.equal(state.scenes[0].steps[0].hostId, paired.id);
    assert.equal(state.scenes[0].steps[0].value, 'editor'); assert.equal(executions, 0);
  } finally {
    dom?.window.close();
    if (agent?.server.listening) await new Promise(resolve => agent.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
