import { readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { loadServiceConfig } from '../../licensing-service/config.mjs';
import { hashPassword } from '../../licensing-service/auth-crypto.mjs';
import { serviceOrigin } from '../../licensing-service/http.mjs';

/** Explicit operator setup only. Existing credentials and unrelated settings are never replaced. */
export async function configureAdmin({ directory, origin, username = 'owner' }) {
  serviceOrigin(origin);
  if (!/^[A-Za-z0-9_.@-]{1,64}$/.test(username)) throw new Error('管理员账号无效');
  const filename = path.join(directory, 'service.json'), bytes = await readFile(filename), raw = JSON.parse(bytes);
  await loadServiceConfig(filename, {requireDatabase:false});
  if (raw.admin) {
    if (raw.admin.origin !== origin || raw.admin.username !== username || raw.admin.port !== 7194 || raw.admin.host !== '127.0.0.1' || raw.admin.passwordHashFile !== './admin-password.hash') throw new Error('已有后台配置不同，已保留，请先核对');
    return { configured: true, created: false, origin, username };
  }
  const files = ['admin-password.hash', 'admin-bootstrap.json'];
  for (const name of files) {
    try { await lstat(path.join(directory, name)); throw new Error('存在未完成的后台配置，已保留，请先核对'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const suffix = randomBytes(4).toString('hex'), password = randomBytes(24).toString('base64url');
  const backup = 'service.before-admin-' + suffix + '.json', temporary = path.join(directory, '.service.admin-' + suffix + '.tmp');
  await writeFile(path.join(directory, backup), bytes, { flag: 'wx', mode: 0o400 });
  await writeFile(path.join(directory, files[0]), await hashPassword(password) + '\n', { flag: 'wx', mode: 0o400 });
  await writeFile(path.join(directory, files[1]), JSON.stringify({ origin, username, password, createdAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx', mode: 0o400 });
  raw.admin = { origin, host: '127.0.0.1', port: 7194, username, passwordHashFile: './admin-password.hash' };
  await writeFile(temporary, JSON.stringify(raw, null, 2) + '\n', { flag: 'wx', mode: 0o400 });
  await loadServiceConfig(temporary, {requireDatabase:false});
  await rename(temporary, filename);
  return { configured: true, created: true, origin, username, backup, credentialFile: '/config/admin-bootstrap.json' };
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const [origin, username = 'owner', ...extra] = process.argv.slice(2);
    if (!origin || extra.length) throw new Error('请明确提供 HTTPS 后台 origin');
    console.log(JSON.stringify(await configureAdmin({ directory: '/config', origin, username })));
  } catch { console.error('后台未完成配置，原有文件已保留；请检查配置目录、权限和现有后台设置。'); process.exitCode = 1; }
}
