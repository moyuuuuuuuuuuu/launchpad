const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const web = path.resolve(__dirname, '../../web');
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

async function setup({ pro = true, persist, failCopy = false, localLicense, unpaired = false } = {}) {
  const dom = new JSDOM(html, { url: 'http://localhost', runScripts: 'outside-only' });
  const w = dom.window, root = w.document.querySelector('#lp-dark');
  w.confirm = () => true;
  for (const filename of ['workspace-core.js', 'workspaces.js']) w.eval(fs.readFileSync(path.join(web, filename), 'utf8'));
  const state = { devices: [{ id: 'mac', name: 'Mac', token: 'keep-pairing', apps: [{ id: 'editor', name: '编辑器' }] }],
    selected: 0, scenes: [{ id: 'work', name: '工作', steps: [{ hostId: 'mac', type: 'launch', value: 'editor', label: '编辑器' }] }], theme: 'dark' };
  if(unpaired)state.devices=[];
  const model = w.LaunchpadWorkspaceCore.createStore(state, { persist: persist || (() => {}) });
  const assets = new Map([
    ['background', { blob: new Blob(['picture'], { type: 'image/png' }), name: 'original.png' }],
    ['screensaver', { blob: new Blob(['video'], { type: 'video/mp4' }), name: 'original.mp4' }],
  ]), calls = [], notices = [], exports = [], flowActions = [];
  let changed = 0, blocked = false;
  const ui = w.createLaunchpadWorkspaces({ root, state, model,localLicense,
    api: async (...args) => { calls.push(args); return { canUsePro: pro }; }, device: () => state.devices[0], isDemo: () => false,
    toast: (...args) => notices.push(args), isBusy: () => blocked, showPreferences() {}, changed: async () => { changed++; },
    runFlow: id => flowActions.push(['run', id]), editFlow: id => flowActions.push(['edit', id]),
    newFlow: () => flowActions.push(['new']), openTemplates: () => flowActions.push(['templates']),
    exportConfiguration: async (name, value) => { exports.push({ name, value }); return { ok: true }; },
    media: { get: async key => assets.get(key) || null,
      put: async (key, blob, name) => { if (failCopy && key.endsWith('-screensaver')) throw new Error('模拟媒体写入失败'); assets.set(key, { blob, name }); },
      remove: async key => { assets.delete(key); } },
  });
  await tick();
  const click = label => { const target = [...root.querySelectorAll('.lp-workspaces-pane button')].find(button => button.textContent === label); assert(target, label); target.click(); return target; };
  return { dom, w, root, state, model, assets, calls, notices, exports, flowActions, ui, click,
    changed: () => changed, blocked: value => { blocked = value; },
    async create(name, duplicate = false) { root.querySelector('[aria-label="新场景名称"]').value = name; click(duplicate ? '复制当前场景' : '新建空白场景'); await tick(); },
    async importFile(value) {
      const field = root.querySelector('[aria-label="选择场景配置文件"]');
      Object.defineProperty(field, 'files', { configurable: true, value: [{ size: Buffer.byteLength(value), text: async () => value }] });
      field.dispatchEvent(new w.Event('change')); await tick();
    },
  };
}

test('scene management lists legacy manual flows and keeps running separate from viewing and switching', async () => {
 const x=await setup({pro:false});try{
  const row=()=>x.root.querySelector('.lp-workspace-flow');
  assert.match(row().textContent,/工作/);assert.deepEqual(x.flowActions,[]);
  row().querySelector('[aria-label="运行快捷流程：工作"]').click();assert.deepEqual(x.flowActions,[['run','work']]);
  row().querySelector('[aria-label="编辑快捷流程：工作"]').click();assert.deepEqual(x.flowActions.at(-1),['edit','work']);
  await x.create('空白');x.click('切换到 空白');await tick();
  assert.match(x.root.querySelector('.lp-workspace-list').textContent,/工作/,'Flow in the inactive default scene stays discoverable');
  assert.equal(x.root.querySelectorAll('[aria-label="运行快捷流程：工作"]').length,0,'Inactive-scene flows cannot run implicitly');
  assert.equal(x.flowActions.length,2);assert.equal(x.calls.length,0);
  x.click('切换到 默认场景');await tick();assert(row().querySelector('[aria-label="运行快捷流程：工作"]'));
 }finally{x.dom.window.close();}
});
test('scene management exposes creation entries and blocks stale or busy flow controls',async()=>{
 const x=await setup();try{
  x.click('从模板创建');x.click('新建快捷流程');assert.deepEqual(x.flowActions,[['templates'],['new']]);
  const stale=x.root.querySelector('[aria-label="运行快捷流程：工作"]');
  x.blocked(true);stale.click();assert.equal(x.flowActions.length,2);x.blocked(false);
  const id=x.model.create('另一个');x.model.switchTo(id);stale.click();assert.equal(x.flowActions.length,2);
  assert.match(x.root.querySelector('.lp-workspaces-pane [role="alert"]').textContent,/场景已改变/);
 }finally{x.dom.window.close();}
});

test('Free can create and switch workspace configuration without executing computer operations', async () => {
  const x = await setup({pro:false});
  try {
    assert(x.root.querySelector('.lp-workspace-rail').hidden);
    await x.create('游戏');
    assert.equal(x.root.querySelector('.lp-workspace-rail').hidden, false);
    assert.equal(x.model.list().length, 2); assert.equal(x.model.activeId, 'default');
    x.click('切换到 游戏'); await tick();
    assert.equal(x.state.devices[0].apps.length, 0); assert.equal(x.state.scenes.length, 0);
    assert.equal(x.state.devices[0].token, 'keep-pairing'); assert.equal(x.changed(), 1);
    assert.equal(x.calls.length, 0);
    x.click('切换到 默认场景'); await tick();
    assert.equal(x.state.devices[0].apps[0].id, 'editor'); assert.equal(x.state.scenes[0].id, 'work');
  } finally { x.dom.window.close(); }
});

test('scene creation is free without a license or paired PC',async()=>{
  const x=await setup({pro:false,unpaired:true,localLicense:async()=>({canUsePro:true,access:'fallback'})});
  try{await x.create('离线场景');assert.equal(x.model.list().length,2);assert.equal(x.calls.length,0);}finally{x.dom.window.close();}
});
test('the unified scene-page selector remains usable after switching and performs no remote operations', async () => {
  const x = await setup({pro:false});
  try {
    await x.create('游戏');
    const page=x.w.document.createElement('section');page.className='sf-page';x.root.append(page);page.append(x.ui.sceneNavigation());
    const select=page.querySelector('select');select.value=x.model.list().find(item=>item.id!=='default').id;
    select.dispatchEvent(new x.w.Event('change'));await tick();
    assert.equal(x.model.activeId,select.value);assert.equal(select.disabled,false);assert.equal(x.state.scenes.length,0);
    select.value='default';select.dispatchEvent(new x.w.Event('change'));await tick();
    assert.equal(x.state.scenes[0].id,'work');assert.equal(select.disabled,false);assert.equal(x.calls.length,0);
  } finally {x.dom.window.close();}
});
test('revoked Pro rights do not gate free scene management',async()=>{
  let active=true;const x=await setup({pro:true,localLicense:async()=>({canUsePro:active,access:active?'subscription':'revoked'})});
  try{await x.create('原场景');assert.equal(x.model.list().length,2);active=false;await x.create('免费新建');assert.equal(x.model.list().length,3);assert.equal(x.calls.length,0);}finally{x.dom.window.close();}
});

test('copying makes separate media slots and preserves the originals', async () => {
  const x = await setup();
  try {
    await x.create('工作副本', true);
    const id = x.model.list().find(item => item.id !== 'default').id;
    const keys = x.model.mediaKeys(id);
    assert.equal(x.assets.get(keys.background).name, 'original.png');
    assert.equal(x.assets.get(keys.screensaver).name, 'original.mp4');
    assert.equal(x.assets.get('background').name, 'original.png');
    x.click('切换到 工作副本'); await tick();
    assert.equal(x.state.scenes[0].id, 'work');
  } finally { x.dom.window.close(); }
});

test('a failed media copy rolls back only the new slots and retains source configuration', async () => {
  const x = await setup({ failCopy: true });
  try {
    await x.create('失败副本', true);
    assert.equal(x.model.list().length, 1); assert.equal(x.model.activeId, 'default');
    assert.deepEqual([...x.assets.keys()], ['background', 'screensaver']);
    assert.equal(x.state.devices[0].token, 'keep-pairing');
    assert.match(x.root.querySelector('.lp-workspaces-pane [role="alert"]').textContent, /媒体写入失败/);
  } finally { x.dom.window.close(); }
});

test('a failed configuration save cleans cloned media without losing the original', async () => {
  let writes = 0;
  const x = await setup({ persist: () => { if (++writes === 2) throw new Error('模拟磁盘空间不足'); } });
  try {
    await x.create('保存失败', true);
    assert.equal(x.model.list().length, 1);
    assert.deepEqual([...x.assets.keys()], ['background', 'screensaver']);
    assert.match(x.root.querySelector('.lp-workspaces-pane [role="alert"]').textContent, /空间不足/);
  } finally { x.dom.window.close(); }
});

test('free users retain export and reversible default restoration without a Pro purchase', async () => {
  const x = await setup({ pro: false });
  try {
    assert.equal(x.root.querySelector('.lp-workspace-create button').disabled, false);
    x.click('导出配置'); await tick();
    assert.equal(x.exports.length, 1); assert(!x.exports[0].value.includes('keep-pairing'));
    const backup = JSON.parse(x.exports[0].value); backup.configuration.scenes[0].name = '导入后的场景';
    await x.importFile(JSON.stringify(backup));
    assert.equal([...x.root.querySelectorAll('button')].find(b=>b.textContent==='导入为新场景').disabled, false);
    x.click('恢复到默认场景'); await tick();
    assert.equal(x.state.scenes[0].name, '导入后的场景');
    assert.equal(x.state.devices[0].token, 'keep-pairing');
    x.click('撤销上次默认配置恢复'); await tick();
    assert.equal(x.state.scenes[0].name, '工作');
    assert.equal(x.model.list().length, 1);
  } finally { x.dom.window.close(); }
});

test('running operations prevent switching and deletion before any configuration change', async () => {
  const x = await setup();
  try {
    await x.create('游戏'); x.blocked(true);
    x.click('切换到 游戏'); await tick();
    assert.equal(x.model.activeId, 'default');
    x.click('删除场景'); await tick();
    assert.equal(x.model.list().length, 2);
    assert.match(x.root.querySelector('.lp-workspaces-pane [role="alert"]').textContent, /先结束/);
  } finally { x.dom.window.close(); }
});

test('deletion removes only its workspace media and keeps default media and pairing', async () => {
  const x = await setup();
  try {
    await x.create('工作副本', true);
    x.click('删除场景'); await tick();
    assert.equal(x.model.list().length, 1);
    assert.deepEqual([...x.assets.keys()], ['background', 'screensaver']);
    assert.equal(x.state.devices[0].token, 'keep-pairing');
    assert.equal(x.model.pendingMediaCleanup().length, 0);
  } finally { x.dom.window.close(); }
});

test('malformed import is rejected without changing scenes or credentials', async () => {
  const x = await setup();
  try {
    const before = JSON.stringify(x.state);
    await x.importFile('{bad JSON');
    assert.equal(JSON.stringify(x.state), before);
    assert.match(x.root.querySelector('.lp-workspaces-pane [role="alert"]').textContent, /JSON/);
  } finally { x.dom.window.close(); }
});

test('a delayed earlier file selection cannot replace the latest import preview', async () => {
  const x = await setup({ pro: false });
  let release;
  try {
    const older = JSON.parse(x.model.export()); older.configuration.scenes[0].name = '旧选择';
    const newer = JSON.parse(x.model.export()); newer.configuration.scenes[0].name = '最后选择';
    const field = x.root.querySelector('[aria-label="选择场景配置文件"]');
    Object.defineProperty(field, 'files', { configurable: true, value: [{ size: 10, text: () => new Promise(resolve => { release = resolve; }) }] });
    field.dispatchEvent(new x.w.Event('change')); await tick();
    await x.importFile(JSON.stringify(newer));
    release(JSON.stringify(older)); await tick();
    x.click('恢复到默认场景'); await tick();
    assert.equal(x.state.scenes[0].name, '最后选择');
  } finally { x.dom.window.close(); }
});
