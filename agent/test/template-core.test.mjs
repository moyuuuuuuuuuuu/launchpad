import { test } from 'node:test';
import assert from 'node:assert/strict';
import Core from '../../web/template-core.js';

const hosts = [{ id: 'mac', name: 'Mac', online: true, volumeAvailable: true, token: 'do-not-copy' }, { id: 'win', name: 'Windows', online: true, volumeAvailable: true }];
const catalogs = { mac: [
  { id: 'editor', name: '编辑器', kind: 'path', path: '/private/project', token: 'private-app-token' },
  { id: 'browser', name: '浏览器' }, { id: 'folder', name: '项目资料', kind: 'folder' }, { id: 'site', name: '文档', kind: 'website' },
], win: [{ id: 'helper', name: '辅助应用', kind: 'aumid' }] };
const audio = { mac: { outputs: [{ id: 'headphones', name: '耳机' }], inputs: [{ id: 'mic', name: '麦克风' }], microphone: { available: true } } };
const mapping = () => ({ hosts: { primary: 'mac', secondary: null }, targets: { editor: 'editor' }, audio: {}, options: {} });
const build = (id, value, extra = {}) => Core.buildScene(id, value, { hosts, catalogs, audio, sceneId: 'new-scene', ...extra });

test('official templates are reusable, independent copies with no device-specific defaults', () => {
  assert.deepEqual(Core.list().map(template => template.id), ['work', 'meeting', 'game']);
  const first = Core.get('work'); first.targets[0].label = 'changed';
  assert.equal(Core.get('work').targets[0].label, '工作应用');
  const text = JSON.stringify(Core.list());
  assert(!text.includes('/Users/') && !text.includes('token') && !text.includes('192.168.'));
});
test('minimal work mapping skips optional operations and keeps microphone and volume unchanged', () => {
  const result = build('work', mapping());
  assert.deepEqual(result.scene.steps, [{ hostId: 'mac', type: 'launch', value: 'editor', label: '编辑器' }]);
  assert(result.skipped.includes('项目文件夹'));
});
test('work template resolves host-specific apps, folders, websites and a second computer', () => {
  const value = mapping(); value.hosts.secondary = 'win';
  value.targets = { editor: 'editor', browser: 'browser', project: 'folder', docs: 'site', secondaryApp: 'helper' };
  value.audio.output = 'headphones'; value.options.volume = 35;
  const result = build('work', value);
  assert.equal(result.scene.steps[0].type, 'output');
  assert.equal(result.scene.steps[1].value, 35);
  assert(result.scene.steps.some(step => step.type === 'wait' && step.value === 1));
  assert.equal(result.scene.steps.at(-1).hostId, 'win');
  assert.equal(result.scene.steps.at(-1).value, 'helper');
});
test('meeting template never unmutes a microphone unless explicitly selected', () => {
  const value = { hosts: { primary: 'mac' }, targets: { meetingApp: 'editor' }, audio: { output: 'headphones', input: 'mic' }, options: {} };
  assert(!build('meeting', value).scene.steps.some(step => step.type === 'micMute'));
  value.options.micMute = false;
  assert.deepEqual(build('meeting', value).scene.steps.find(step => step.type === 'micMute'), { hostId: 'mac', type: 'micMute', value: false, label: '取消麦克风静音' });
});
test('game template accepts a selected launcher and explicit zero volume or mute', () => {
  const value = { hosts: { primary: 'mac' }, targets: { gameApp: 'editor' }, audio: {}, options: { volume: 0, micMute: true } };
  const steps = build('game', value).scene.steps;
  assert.equal(steps[0].value, 0); assert.equal(steps[1].value, true);
});
test('missing required mappings fail before producing a deployable scene', () => {
  assert.throws(() => build('work', { ...mapping(), hosts: {} }), /主要电脑/);
  assert.throws(() => build('work', { ...mapping(), targets: {} }), /工作应用/);
  assert.throws(() => build('missing', mapping()), /不存在/);
});
test('offline, unknown and unconfirmed computers are rejected', () => {
  const value = mapping(); value.hosts.primary = 'unpaired';
  assert.throws(() => build('work', value), /尚未配对/);
  assert.throws(() => build('work', mapping(), { hosts: [{ ...hosts[0], online: false }] }), /离线/);
  assert.throws(() => build('work', mapping(), { hosts: [{ id: 'mac' }] }), /尚未确认/);
});
test('an optional unused host does not have to be online', () => {
  const value = mapping(); value.hosts.secondary = 'win';
  assert.equal(build('work', value, { hosts: [hosts[0], { ...hosts[1], online: false }] }).scene.steps.length, 1);
});
test('removed, wrong-kind and wrong-host targets cannot be substituted silently', () => {
  for (const targets of [{ editor: 'missing' }, { editor: 'folder' }, { editor: 'helper' }]) assert.throws(() => build('work', { ...mapping(), targets }), /重新映射/);
  const value = mapping(); value.targets.project = 'editor';
  assert.throws(() => build('work', value), /类型不符/);
});
test('native application kinds and legacy catalogs remain compatible without accepting unknown target types', () => {
  for (const kind of [undefined, null, 'app', 'path', 'aumid']) {
    const current = { ...catalogs, mac: [{ id: 'editor', name: '编辑器', kind }] };
    assert.equal(build('work', mapping(), { catalogs: current }).scene.steps[0].value, 'editor');
  }
  for (const kind of ['folder', 'website', 'script', 'command', '', false]) {
    const current = { ...catalogs, mac: [{ id: 'editor', name: '不是应用', kind }] };
    assert.throws(() => build('work', mapping(), { catalogs: current }), /类型不符/);
  }
});
test('stale or unavailable audio must be remapped or skipped', () => {
  const value = mapping(); value.audio.output = 'removed';
  assert.throws(() => build('work', value), /已不可用/);
  value.audio = {}; value.options.volume = 30;
  assert.throws(() => build('work', value, { hosts: [{ ...hosts[0], volumeAvailable: false }] }), /无法设置/);
  const meeting = { hosts: { primary: 'mac' }, targets: { meetingApp: 'editor' }, options: { micMute: false } };
  assert.throws(() => build('meeting', meeting, { audio: {} }), /无法控制麦克风/);
});
test('unknown options, scripts and malformed numeric values are rejected', () => {
  assert.throws(() => build('work', { ...mapping(), shell: 'whoami' }), /无效选项/);
  assert.throws(() => build('work', { ...mapping(), options: { micMute: false } }), /无效选项/);
  for (const volume of [-1, 101, '50', NaN]) assert.throws(() => build('work', { ...mapping(), options: { volume } }), /0–100/);
  assert.throws(() => build('work', { ...mapping(), targets: { editor: '../command' } }), /编号/);
});
test('generated scenes contain only typed operations and no host secrets or filesystem paths', () => {
  const before = JSON.stringify({ hosts, catalogs, audio });
  const result = build('work', mapping());
  const serialized = JSON.stringify(result.scene);
  assert(!serialized.includes('do-not-copy') && !serialized.includes('/private/project') && !serialized.includes('private-app-token'));
  assert.equal(JSON.stringify({ hosts, catalogs, audio }), before);
  assert.equal(result.scene.policy, 'pause');
});
