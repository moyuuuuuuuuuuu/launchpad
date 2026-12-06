import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import Core from '../../web/transfer-core.js';

const source = await readFile(new URL('../../web/file-hub.js', import.meta.url), 'utf8');
function fixture({ failAppend = false, failExport = false, failRemove = false } = {}) {
  const records = new Map(), calls = [];
  const sandbox = { crypto: webcrypto, TextEncoder, Uint8Array, console, clearInterval,
    document: { hidden: false, addEventListener() {} }, addEventListener() {}, LaunchpadTransferCore: Core };
  sandbox.window = sandbox; vm.createContext(sandbox); vm.runInContext(source, sandbox);
  const shelf = async (op, input = {}) => {
    calls.push(op);
    if (op === 'purge') return {};
    if (op === 'begin') { const record = { id: 'a'.repeat(24), ...input, bytes: Buffer.alloc(0), complete: false }; records.set(record.id, record); return { id: record.id }; }
    const record = records.get(input.id); assert(record);
    if (op === 'append') {
      if (failAppend) throw new Error('disk full');
      assert.equal(input.offset, record.bytes.length);
      const bytes = Buffer.from(input.data, 'base64'); assert(bytes.length <= 512 * 1024);
      record.bytes = Buffer.concat([record.bytes, bytes]); return { offset: record.bytes.length };
    }
    if (op === 'finish') {
      assert.equal(record.size, record.bytes.length);
      assert.equal(input.sha256, createHash('sha256').update(record.bytes).digest('hex'));
      record.complete = true; return record;
    }
    if (op === 'export') { assert(record.complete); if (failExport) throw new Error('cancelled'); return { ok: true }; }
    if (op === 'remove') { if (failRemove) throw new Error('cleanup failed'); records.delete(input.id); return { ok: true }; }
    throw new Error('Unexpected operation');
  };
  const hub = sandbox.createLaunchpadFileHub({ api: async () => ({}), devices: () => [], isDemo: () => false, shelf,
    power: { schedule: () => ({ resume() {}, pause() {}, dispose() {}, trigger() {} }), setTransferActive() {} } });
  return { hub, records, calls };
}
test('native workspace export streams checked UTF-8 chunks and cleans its own successful copy', async () => {
  const env = fixture();
  try {
    const result = await env.hub.exportText('launchpad-workspace-default.json', JSON.stringify({ text: '中文'.repeat(120000) }));
    assert.equal(result.ok, true); assert.equal(result.cleanupPending, false);
    assert.equal(env.records.size, 0);
    assert(env.calls.filter(op => op === 'append').length > 1);
    assert.equal(env.hub.busy, false);
  } finally { env.hub.dispose(); }
});
test('an unconfirmed native save retains a complete recoverable configuration copy', async () => {
  const env = fixture({ failExport: true });
  try {
    await assert.rejects(env.hub.exportText('launchpad-workspace-default.json', '{}'), /副本已保留/);
    assert.equal(env.records.size, 1); assert.equal([...env.records.values()][0].complete, true);
    assert.equal(env.hub.busy, false);
  } finally { env.hub.dispose(); }
});
test('a failed staging write removes only its unfinished copy', async () => {
  const env = fixture({ failAppend: true });
  try {
    await assert.rejects(env.hub.exportText('launchpad-workspace-default.json', '{}'), /disk full/);
    assert.equal(env.records.size, 0); assert(!env.calls.includes('export'));
  } finally { env.hub.dispose(); }
});
test('a successful native save reports pending cleanup without claiming the export failed', async () => {
  const env = fixture({ failRemove: true });
  try {
    const result = await env.hub.exportText('launchpad-workspace-default.json', '{}');
    assert.equal(result.ok, true); assert.equal(result.cleanupPending, true);
    await assert.rejects(env.hub.exportText('../outside.json', '{}'), /无效/);
    await assert.rejects(env.hub.exportText('launchpad-workspace-default.json', '中'.repeat(800000)), /2 MB/);
  } finally { env.hub.dispose(); }
});
