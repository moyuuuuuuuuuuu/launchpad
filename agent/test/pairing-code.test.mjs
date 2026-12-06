import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPairingCode, PAIRING_TTL } from '../pairing-code.mjs';

function fixture() {
  let at = 1000, sequence = 123456;
  const timers = new Map(), changes = [];
  const clock = { now: () => at, generate: () => String(++sequence),
    schedule: (callback, delay) => { const id = {}; timers.set(id, { callback, delay }); return id; }, cancel: id => timers.delete(id) };
  const codes = createPairingCode({ ...clock, initialCode: '123456', onChange: value => changes.push(value) });
  return { codes, timers, changes, advance: value => { at += value; }, fire() { const [id, timer] = [...timers][0]; timers.delete(id); timer.callback(); } };
}
test('timer rotates at expiry and each snapshot consistently pairs a new code with its expiry', () => {
  const x = fixture(), first = x.codes.snapshot();
  x.advance(PAIRING_TTL); x.fire();
  const next = x.codes.snapshot(); assert.notEqual(next.code, first.code); assert.equal(next.expiresAt, first.expiresAt + PAIRING_TTL);
  assert.equal(x.changes.length, 1); assert.equal(x.timers.size, 1); x.codes.close(); assert.equal(x.timers.size, 0);
});
test('sleeping past multiple periods is repaired on read, and the exact boundary invalidates old code', () => {
  const x = fixture(), first = x.codes.snapshot(); x.advance(PAIRING_TTL - 1); assert.deepEqual(x.codes.snapshot(), first);
  x.advance(1); assert.notEqual(x.codes.snapshot().code, first.code);
  x.advance(3 * PAIRING_TTL); const afterSleep = x.codes.snapshot(); assert.equal(afterSleep.expiresAt, 1000 + 5 * PAIRING_TTL);
  assert.equal(x.changes.length, 2); assert.equal(x.timers.size, 1); x.codes.close();
});
test('early timer callbacks rearm; manual rotation never reuses the immediately preceding code', () => {
  const x = fixture(), first = x.codes.snapshot(); x.fire(); assert.deepEqual(x.codes.snapshot(), first); assert.equal(x.changes.length, 0);
  const next = x.codes.renew(); assert.notEqual(next.code, first.code); assert.equal(x.timers.size, 1); x.codes.close();
  assert.deepEqual(x.codes.snapshot(), { code: '', expiresAt: 0 }); assert.throws(() => x.codes.renew(), /关闭/);
  const generated = ['123456', '234567']; const codes = createPairingCode({ initialCode: '123456', generate: () => generated.shift() });
  assert.equal(codes.renew().code, '234567'); codes.close();
});
