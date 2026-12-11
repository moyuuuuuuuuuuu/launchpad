import { constants } from 'node:fs';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { validAdminPasswordHash } from './admin-http.mjs';

// The configuration volume stays read-only. Only the private data directory stores updates.
export async function createAdminCredentialStore({ dataDir, username, origin, passwordHash }) {
  const filename = path.join(dataDir, 'admin-credentials.json');
  let current = passwordHash;
  try {
    if (!(await lstat(filename)).isFile()) throw new Error('管理员凭据必须是普通文件');
    const file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 4096 || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('管理员凭据文件权限或类型无效');
      const saved = JSON.parse(await file.readFile('utf8'));
      if (!saved || Object.keys(saved).sort().join(',') !== 'origin,passwordHash,schema,username' || saved.schema !== 1 || saved.username !== username || saved.origin !== origin || !validAdminPasswordHash(saved.passwordHash)) throw new Error('管理员凭据文件无效或身份不一致');
      current = saved.passwordHash;
    } finally { await file.close(); }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return { passwordHash: current, async persistPassword(nextHash) {
    if (!validAdminPasswordHash(nextHash)) throw new Error('管理员密码摘要无效');
    const temporary = filename + '.' + randomBytes(12).toString('hex') + '.tmp';
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ schema: 1, username, origin, passwordHash: nextHash }) + '\n'); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, filename);
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  } };
}
