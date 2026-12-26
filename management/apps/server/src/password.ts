import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 64) as Buffer;
  return `scrypt:${salt}:${key.toString('hex')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (/^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[A-Za-z0-9_-]{86}$/.test(stored)) {
    if (Buffer.byteLength(password) > 512) return false;
    const parts = stored.split('$');
    const key = await new Promise<Buffer>((resolve, reject) => scrypt(password, parts[4], 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, value) => error ? reject(error) : resolve(value)));
    return timingSafeEqual(key, Buffer.from(parts[5], 'base64url'));
  }
  const [algorithm, salt, hex] = stored.split(':');
  if (algorithm !== 'scrypt' || !salt || !hex || hex.length !== 128) return false;
  const key = await derive(password, salt, 64) as Buffer;
  return timingSafeEqual(key, Buffer.from(hex, 'hex'));
}
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
