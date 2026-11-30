import { test } from 'node:test';
import assert from 'node:assert/strict';
import prefs from '../../web/preferences.js';
import VolumeSync from '../../web/volume-sync.js';
import { macSystemCommand } from '../platform.mjs';
const date = (h, m) => new Date(2026, 10, 30, h, m);
const until = async condition => { for (let i = 0; i < 100; i++) { if (condition()) return; await new Promise(r => setTimeout(r, 5)); } assert.fail('Timed out waiting for volume synchronization'); };
test('automatic theme changes at both boundaries and supports overnight light hours', () => {
  assert.equal(prefs.resolveTheme('auto', false, date(6, 59)), 'dark');
  assert.equal(prefs.resolveTheme('auto', false, date(7, 0)), 'light');
  assert.equal(prefs.resolveTheme('auto', true, date(18, 59)), 'light');
  assert.equal(prefs.resolveTheme('auto', true, date(19, 0)), 'dark');
  assert.equal(prefs.resolveTheme('auto', false, date(2, 0), '20:00', '06:00'), 'light');
  assert.equal(prefs.resolveTheme('auto', true, date(12, 0), '20:00', '06:00'), 'dark');
  assert.equal(prefs.resolveTheme('system', true, date(23, 0)), 'light');
  assert.equal(prefs.resolveTheme('dark', true, date(12, 0)), 'dark');
});
test('custom media accepts supported local formats without accepting SVG or HTML', () => {
  assert.equal(prefs.validImage('image/webp'), true);
  assert.equal(prefs.validImage('image/svg+xml'), false);
  assert.equal(prefs.validScreenMedia('video/mp4'), true);
  assert.equal(prefs.validScreenMedia('text/html'), false);
});
test('Mac system commands do not depend on F11 or a missing screenshot filename', () => {
  assert.deepEqual(macSystemCommand('desktop'), ['/usr/bin/open', ['-a', '/System/Applications/Mission Control.app', '--args', '1']]);
  assert.deepEqual(macSystemCommand('screenshot'), ['/usr/bin/open', ['-a', '/System/Applications/Utilities/Screenshot.app']]);
});
test('volume starts sending while dragging, coalesces slow requests and sends final value last', async () => {
  const sent = [], completed = [], releases = [];
  const target = { id: 'computer-a' };
  const queue = new VolumeSync({ interval: 1, send: (d, value) => { sent.push(value); return new Promise(resolve => releases.push(resolve)); }, confirm: (d, value) => completed.push(value) });
  queue.push(20, target);
  await until(() => sent.length === 1);
  assert.deepEqual(sent, [20]); // no change/release event has occurred
  for (let value = 21; value <= 90; value++) queue.push(value, target);
  queue.push(93, target, true);
  assert.equal(sent.length, 1); // at most one request is in flight
  releases.shift()(); await until(() => sent.length === 2);
  assert.deepEqual(sent, [20, 93]);
  releases.shift()(); await until(() => !queue.active);
  assert.deepEqual(completed, [20, 93]);
});
test('volume queue reports errors and does not replay obsolete values', async () => {
  const errors = [];
  const queue = new VolumeSync({ interval: 1, send: async () => { throw new Error('offline'); }, error: (d, error) => errors.push(error.message) });
  queue.push(50, { id: 'offline-device' }, true); await until(() => !queue.active);
  assert.deepEqual(errors, ['offline']);
});
