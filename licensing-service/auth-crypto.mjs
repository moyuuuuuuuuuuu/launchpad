import { randomBytes, createHash, createHmac, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
export { canonical, deviceKey, deviceId, proofBytes, verifyDeviceProof } from '../agent/device-proof.mjs';

const scrypt = promisify(scryptCallback);
const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };
export const randomToken = () => randomBytes(32).toString('base64url');
export const identifier = prefix => prefix + '_' + randomBytes(16).toString('hex');
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const digestCode = (pepper, ...values) => createHmac('sha256', pepper).update(JSON.stringify(values)).digest('hex');
export function equal(a, b) { if (typeof a !== 'string' || typeof b !== 'string') return false; const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
export function emailAddress(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) invalid('请填写有效邮箱');
  return value.trim().toLowerCase();
}
export function passwordInput(value) { if (typeof value !== 'string' || value.length < 12 || value.length > 128 || Buffer.byteLength(value) > 512) invalid('密码需要 12–128 个字符'); return value; }
export async function hashPassword(value) {
  passwordInput(value); const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(value, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt}$${hash.toString('base64url')}`;
}
export async function checkPassword(value, encoded) {
  if (typeof value !== 'string' || value.length > 128 || Buffer.byteLength(value) > 512) return false;
  const parts = typeof encoded === 'string' ? encoded.split('$') : [];
  if (parts.length !== 6 || parts.slice(0, 4).join('$') !== 'scrypt$32768$8$1' || !/^[a-f0-9]{32}$/.test(parts[4]) || !/^[A-Za-z0-9_-]{86}$/.test(parts[5])) return false;
  const hash = await scrypt(value, parts[4], 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return equal(hash.toString('base64url'), parts[5]);
}
