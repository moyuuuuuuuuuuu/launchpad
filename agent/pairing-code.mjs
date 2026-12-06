import { randomInt } from 'node:crypto';

export const PAIRING_TTL = 10 * 60 * 1000;

// In-memory only. Both the timer and reads repair expiry after a suspended process.
export function createPairingCode({ initialCode, now = Date.now, generate = () => String(randomInt(100000, 1000000)), schedule = setTimeout, cancel = clearTimeout, onChange } = {}) {
  let code = initialCode ?? generate(), expiresAt = now() + PAIRING_TTL, timer, closed = false;
  if (!/^[1-9][0-9]{5}$/.test(code)) throw new Error('配对码必须为六位数字');
  const value = () => ({ code, expiresAt });
  function arm() {
    cancel(timer);
    if (!closed) { timer = schedule(() => { if (!closed) { snapshot(); arm(); } }, Math.max(1, expiresAt - now())); timer?.unref?.(); }
  }
  function rotate() {
    if (closed) throw new Error('配对服务已关闭');
    let next;
    do { next = generate(); } while (next === code);
    if (!/^[1-9][0-9]{5}$/.test(next)) throw new Error('配对码必须为六位数字');
    code = next; expiresAt = now() + PAIRING_TTL; arm();
    // Observers (CLI display) cannot interrupt code rotation or pairing checks.
    try { onChange?.(value()); } catch {}
    return value();
  }
  function snapshot() {
    if (!closed && now() >= expiresAt) rotate();
    return closed ? { code: '', expiresAt: 0 } : value();
  }
  arm();
  return { snapshot, renew: rotate, close() { closed = true; cancel(timer); timer = undefined; } };
}
