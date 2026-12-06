import { test } from 'node:test';
import assert from 'node:assert/strict';
import Core from '../../web/workspace-core.js';

const scene = { id: 'work', name: '开始工作', icon: 'zap', policy: 'pause', steps: [{ hostId: 'mac', type: 'launch', value: 'editor', label: '编辑器' }] };
function fixture(persist = () => {}) {
  const state = { devices: [
    { id: 'mac', name: 'Mac', token: 'pair-token', publicKey: { private: 'not-for-export' }, address: 'http://192.168.1.2', apps: [{ id: 'editor', name: '编辑器', icon: 'code-xml' }] },
    { id: 'win', name: 'Windows', token: 'another-pair-token', apps: [{ id: 'game', name: '游戏' }] },
  ], selected: 1, scenes: [structuredClone(scene)], theme: 'dark', background: 'meteor',
    awake: true, idle: 300, dim: 12, licensingControllerId: 'control-identity', licenseCredential: 'secret-license',
  };
  let sequence = 0;
  const options = { id: () => (++sequence).toString(16).padStart(32, '0'), now: () => '2026-12-05T06:00:00.000Z', persist };
  const store = Core.createStore(state, options);
  return { state, store, options };
}

test('legacy state becomes the default workspace without touching pairing or device settings', () => {
  const { state, store } = fixture();
  assert.equal(store.activeId, 'default');
  assert.equal(store.list().length, 1);
  assert.equal(state.devices[0].token, 'pair-token');
  assert.equal(state.devices[0].apps[0].id, 'editor');
  assert.equal(state.scenes[0].id, 'work');
  assert.equal(state.awake, true);
  assert.equal(store.snapshot().configuration.selectedHostId, 'win');
});

test('system operation ordering is scene-specific, copied and exported while paired WOL settings remain global', () => {
  const {state,store}=fixture();
  state.devices[0].wakeOnLan={enabled:true,mac:'02:11:22:33:44:55',broadcast:'auto',port:9,via:'local'};
  state.systemActionOrder=['desktop','lock','screenshot'];
  const id=store.create('游戏',{fromId:'default'});
  assert.deepEqual(store.snapshot(id).configuration.systemActionOrder,state.systemActionOrder);
  store.switchTo(id);state.systemActionOrder=['lock','desktop','screenshot'];store.capture();
  store.switchTo('default');assert.deepEqual(state.systemActionOrder,['desktop','lock','screenshot']);
  assert.equal(state.devices[0].wakeOnLan.mac,'02:11:22:33:44:55');
  const exported=store.export();assert(!exported.includes('02:11:22:33:44:55'));assert.deepEqual(JSON.parse(exported).configuration.systemActionOrder,state.systemActionOrder);
  const imported=store.import(exported,'导入排序');store.switchTo(imported);assert.deepEqual(state.systemActionOrder,['desktop','lock','screenshot']);assert.equal(state.devices[0].wakeOnLan.enabled,true);
  for(const order of [['lock','lock'],['../shell'],new Array(65).fill('lock')]){const invalid=JSON.parse(exported);invalid.configuration.systemActionOrder=order;assert.throws(()=>store.import(invalid,'坏排序'),/排序配置/);}
  const older=JSON.parse(exported);delete older.configuration.systemActionOrder;assert.deepEqual(Core.validateBackup(older).configuration.systemActionOrder,[]);
});

test('workspaces independently save apps, scenes, theme and selected computer', () => {
  const { state, store } = fixture();
  const id = store.create('游戏'); store.switchTo(id);
  assert.deepEqual(state.devices.map(device => device.apps), [[], []]);
  assert.deepEqual(state.scenes, []);
  state.devices[1].apps = [{ id: 'another-game', name: '新游戏' }];
  state.theme = 'light'; state.selected = 0; store.capture();
  store.switchTo('default');
  assert.equal(state.devices[0].apps[0].id, 'editor');
  assert.equal(state.scenes[0].id, 'work');
  assert.equal(state.theme, 'dark');
  assert.equal(state.selected, 1);
  store.switchTo(id);
  assert.equal(state.devices[1].apps[0].id, 'another-game');
  assert.equal(state.theme, 'light');
  assert.equal(state.selected, 0);
  assert.equal(state.devices[0].token, 'pair-token');
  assert.equal(state.awake, true);
  assert.equal(state.dim, 12);
});

test('duplication captures the latest edits and does not alias the original objects', () => {
  const { state, store } = fixture();
  state.devices[0].apps[0].name = '刚刚改名';
  const id = store.create('工作副本', { fromId: 'default' }); store.switchTo(id);
  assert.equal(state.devices[0].apps[0].name, '刚刚改名');
  state.scenes[0].name = '只改副本'; state.devices[0].apps[0].name = '另一个名称';
  store.switchTo('default');
  assert.equal(state.devices[0].apps[0].name, '刚刚改名');
  assert.equal(state.scenes[0].name, '开始工作');
  const detached = store.snapshot(); detached.configuration.scenes[0].name = '外部修改';
  assert.equal(store.snapshot().configuration.scenes[0].name, '开始工作');
});

test('exports only whitelisted configuration, stripping secrets at every nesting level', () => {
  const { state, store } = fixture();
  state.scenes[0].token = 'scene-secret'; state.scenes[0].steps[0].privateKey = 'step-secret';
  state.devices[0].apps[0].password = 'app-secret';
  const exported = store.export();
  for (const secret of ['pair-token', 'not-for-export', '192.168.1.2', 'control-identity', 'secret-license', 'scene-secret', 'step-secret', 'app-secret']) assert(!exported.includes(secret), secret);
  assert.equal(Core.validateBackup(exported).configuration.scenes[0].steps[0].value, 'editor');
});

test('import creates an independent workspace and never replaces pairing or active configuration', () => {
  const { state, store } = fixture();
  const exported = store.export();
  const id = store.import(exported, '恢复的场景');
  assert.equal(store.activeId, 'default');
  assert.equal(state.devices[0].token, 'pair-token');
  store.switchTo(id);
  assert.equal(state.scenes[0].name, '开始工作');
  assert.equal(state.devices[1].token, 'another-pair-token');
});

test('unpaired host configuration survives capture and can recover after the same host pairs again', () => {
  const { state, store } = fixture();
  const mac = state.devices.shift(); store.capture();
  assert(store.snapshot().configuration.devices.some(device => device.id === 'mac'));
  state.devices.push({ ...mac, token: 'new-pair-token', apps: store.appsForDevice(mac.id) });
  const configuration = store.snapshot().configuration;
  assert.equal(configuration.devices.find(device => device.id === 'mac').apps[0].id, 'editor');
  assert.equal(state.devices.at(-1).token, 'new-pair-token');
});

test('deleting the active workspace restores the protected default workspace', () => {
  const { state, store } = fixture();
  const id = store.create('临时'); store.switchTo(id); store.remove(id);
  assert.equal(store.activeId, 'default');
  assert.equal(state.devices[0].apps[0].id, 'editor');
  assert.throws(() => store.remove('default'), /不能删除/);
  assert.throws(() => store.switchTo('missing'), /不存在/);
});

test('storage failures roll back the whole workspace operation without losing edits or credentials', () => {
  let fail = false;
  const { state, store } = fixture(() => { if (fail) throw new Error('quota exceeded'); });
  const id = store.create('第二个');
  state.scenes[0].name = '未丢失编辑';
  const before = JSON.stringify(state); fail = true;
  assert.throws(() => store.switchTo(id), /quota/);
  assert.equal(JSON.stringify(state), before);
  assert.equal(store.activeId, 'default');
  assert.throws(() => store.create('失败的新建'), /quota/);
  assert.equal(store.list().length, 2);
});

test('malformed stored workspaces remain untouched instead of being silently reset', () => {
  const { state } = fixture(); state.workspaceState.schema = 999;
  const before = JSON.stringify(state);
  assert.throws(() => Core.createStore(state), /原数据已保留/);
  assert.equal(JSON.stringify(state), before);
});

test('untrusted imports reject scripts, invalid values and duplicate identifiers', () => {
  const { store } = fixture();
  const value = JSON.parse(store.export());
  value.configuration.scenes[0].steps[0].type = 'shell';
  assert.throws(() => store.import(value, '脚本'), /不支持/);
  value.configuration.scenes[0].steps[0] = { hostId: 'mac', type: 'volume', value: 101 };
  assert.throws(() => Core.validateBackup(value), /数值/);
  value.configuration.scenes = [];
  value.configuration.devices.push(value.configuration.devices[0]);
  assert.throws(() => Core.validateBackup(value), /重复/);
  assert.throws(() => Core.validateBackup('{bad'), /JSON/);
  assert.throws(() => Core.validateBackup({ schema: 2, type: 'launchpad-workspace' }), /不支持/);
});

test('name collisions, workspace limits and invalid media paths are rejected', () => {
  const { store } = fixture();
  assert.throws(() => store.create('默认场景'), /同名/);
  assert.throws(() => Core.mediaKeys('../secret'), /编号/);
  for (let i = 1; i < 20; i++) store.create(`场景 ${i}`);
  assert.throws(() => store.create('超过上限'), /20/);
  assert.deepEqual(Core.mediaKeys('default'), { background: 'background', screensaver: 'screensaver' });
  assert.equal(Core.mediaKeys('a'.repeat(32)).background, `workspace-${'a'.repeat(32)}-background`);
});

test('Chinese backup size is measured in bytes and rejected before parsing oversized input', () => {
  assert.throws(() => Core.validateBackup('中'.repeat(800000)), /2 MB/);
});

test('default recovery is free, preserves a reversible snapshot, and never imports media references', () => {
  const { state, store } = fixture();
  const backup = JSON.parse(store.export()); backup.configuration.scenes[0].name = '恢复的场景';
  backup.configuration.mediaEnabled = { background: true, screensaver: true };
  store.restoreDefault(backup);
  assert.equal(state.scenes[0].name, '恢复的场景');
  assert.deepEqual(state.workspaceMedia, { background: false, screensaver: false });
  assert.equal(state.devices[0].token, 'pair-token');
  assert.equal(store.list().length, 1);
  store.undoDefaultRestore();
  assert.equal(state.scenes[0].name, '开始工作');
  assert.deepEqual(state.workspaceMedia, { background: true, screensaver: true });
  assert.equal(state.workspaceRecovery, undefined);
});

test('media staging intent survives restart and cannot target default or a live workspace', () => {
  const { state, store, options } = fixture();
  const id = store.reserveId(); store.queueMediaCleanup(id);
  const restartedState = JSON.parse(JSON.stringify(state));
  const restarted = Core.createStore(restartedState, options);
  assert.deepEqual(restarted.pendingMediaCleanup(), [id]);
  assert.throws(() => restarted.queueMediaCleanup('default'), /无效/);
  restarted.create('已提交', { workspaceId: id });
  assert.deepEqual(restarted.pendingMediaCleanup(), []);
  assert.throws(() => restarted.queueMediaCleanup(id), /无效/);
  restarted.remove(id); assert.deepEqual(restarted.pendingMediaCleanup(), [id]);
  restarted.finishMediaCleanup(id); assert.deepEqual(restarted.pendingMediaCleanup(), []);
});

test('template scene insertion validates ownership, persists a complete snapshot, and rolls back failed saves', () => {
  let fail = false;
  const { state, store } = fixture(() => { if (fail) throw new Error('disk full'); });
  store.addScene({ ...structuredClone(scene), id: 'from-template', name: '来自模板' }, 'default');
  assert.equal(state.scenes.length, 2);
  assert.equal(state.workspaceState.items[0].configuration.scenes.length, 2);
  assert.throws(() => store.addScene({ ...scene, id: 'from-template' }), /重复/);
  assert.throws(() => store.addScene({ ...scene, id: 'wrong-workspace' }, 'another-workspace'), /已改变/);
  const before = JSON.stringify(state); fail = true;
  assert.throws(() => store.addScene({ ...structuredClone(scene), id: 'failed' }), /disk full/);
  assert.equal(JSON.stringify(state), before);
});
