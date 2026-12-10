import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createMacDisplayWake } from '../display-wake.mjs';

function setup(timeoutMs) {
  const children = [];
  const wake = createMacDisplayWake({ timeoutMs, spawnWorker() {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('exit', 0); };
    child.requests = [];
    child.stdin.on('data', chunk => child.requests.push(JSON.parse(chunk.toString())));
    child.reply = (index, value = { ok: true }) => child.stdout.write(JSON.stringify({ id: child.requests[index].id, ...value }) + '\n');
    children.push(child); return child;
  } });
  return { wake, children };
}

test('wake acknowledges promptly but retains one assertion owner across repeated requests until shutdown', async () => {
  const { wake, children } = setup();
  try {
    const first = wake.wake(), child = children[0];
    child.reply(0); await first;
    assert.equal(child.killed, false); assert.equal(child.stdin.destroyed, false);
    const second = wake.wake(), third = wake.wake();
    assert.equal(children.length, 1);
    child.reply(2); child.reply(1); await Promise.all([second, third]);
    assert.equal(child.killed, false, 'acknowledgement must not release the macOS activity assertion');
    wake.close(); assert.equal(child.killed, true);
    await assert.rejects(wake.wake(), /已关闭/);
  } finally { wake.close(); }
});

test('a crashed wake worker rejects outstanding work and the next explicit request starts a fresh owner', async () => {
  const { wake, children } = setup();
  try {
    const first = wake.wake();
    children[0].emit('exit', 2); await assert.rejects(first, /已关闭/);
    const second = wake.wake(); assert.equal(children.length, 2);
    children[1].reply(0); await second;
  } finally { wake.close(); }
});

test('timeouts and service shutdown reject pending requests and stop the assertion owner', async () => {
  const { wake, children } = setup(10);
  try {
    await assert.rejects(wake.wake(), /超时/); assert.equal(children[0].killed, true);
    const next = wake.wake(); wake.close(); await assert.rejects(next, /已关闭/);
    assert.equal(children[1].killed, true);
  } finally { wake.close(); }
});
