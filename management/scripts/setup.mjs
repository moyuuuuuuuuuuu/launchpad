import { readFile, writeFile, chmod, appendFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
const target = resolve('.env');
let template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
template = template.replace('replace-with-a-long-random-password', randomBytes(24).toString('hex'))
  .replace('replace-with-another-long-random-password', randomBytes(24).toString('hex'))
  .replace('replace-with-at-least-12-characters', randomBytes(18).toString('base64url'))
  .replace('replace-with-64-hex-character-encryption-key', randomBytes(32).toString('hex'))
  .replace('replace-with-64-hex-character-exception-token', randomBytes(32).toString('hex'));
try { await writeFile(target, template, { flag: 'wx', mode: 0o600 }); await chmod(target, 0o600); console.log('已创建 .env，独立生成了数据库密码和初始管理员密码。请在该文件查看 ADMIN_USERNAME / ADMIN_PASSWORD。'); }
catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const current = parseEnv(await readFile(target, 'utf8')), additions = [];
  if (!Object.hasOwn(current, 'EXCEPTION_REPORT_URL')) additions.push('EXCEPTION_REPORT_URL=');
  if (!Object.hasOwn(current, 'EXCEPTION_INGEST_TOKEN')) additions.push(`EXCEPTION_INGEST_TOKEN=${randomBytes(32).toString('hex')}`);
  if (!Object.hasOwn(current, 'LAUNCHPAD_BRIDGE_URL')) additions.push('LAUNCHPAD_BRIDGE_URL=http://127.0.0.1:7195');
  if (!Object.hasOwn(current, 'LAUNCHPAD_BRIDGE_TOKEN_FILE')) additions.push('LAUNCHPAD_BRIDGE_TOKEN_FILE=./work/bridge/token');
  if (additions.length) { await appendFile(target, `\n${additions.join('\n')}\n`); await chmod(target, 0o600); }
  console.log('.env 已存在，保留原配置和密码；仅补充缺失的异常上报部署配置，不输出凭据。');
}
await import('./init-bridge.mjs');
