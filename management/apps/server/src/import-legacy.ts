import { readFile, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { loadConfig } from './config.js';
import { createDb, transaction, rows, exec } from './db.js';
import type { Pool } from 'mysql2/promise';

const schema = z.strictObject({ schema: z.literal(1), username: z.string().regex(/^[A-Za-z0-9_.@-]{1,64}$/), origin: z.url(), passwordHash: z.string().regex(/^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[A-Za-z0-9_-]{86}$/) });
export async function importLegacyAdmin(db: Pool, filename: string, expectedOrigin: string) {
  const info = await lstat(filename);
  if (!info.isFile() || info.size > 4096 || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('旧管理员文件类型或权限无效');
  const legacy = schema.parse(JSON.parse(await readFile(filename, 'utf8')));
  if (legacy.origin !== expectedOrigin) throw new Error('旧管理员来源与明确指定的后台来源不一致');
  await transaction(db, async connection => {
    await rows(connection, 'SELECT id FROM admin_settings WHERE id=1 FOR UPDATE');
    const users = await rows<{ id: number; is_super_admin: boolean }>(connection, 'SELECT id,is_super_admin FROM admin_users');
    const [used] = await rows<{ total: number }>(connection, 'SELECT (SELECT COUNT(*) FROM admin_sessions)+(SELECT COUNT(*) FROM admin_login_logs)+(SELECT COUNT(*) FROM admin_operation_logs) AS total');
    if (users.length !== 1 || !users[0].is_super_admin || Number(used.total) !== 0) throw new Error('只能向尚未使用的新后台一次性导入旧管理员');
    await exec(connection, 'UPDATE admin_users SET username=?,display_name=?,password_hash=? WHERE id=?', [legacy.username, '管理员', legacy.passwordHash, users[0].id]);
    await exec(connection, 'INSERT INTO admin_operation_logs (user_id,username,action,target,method,path,status_code,ip,request_id,duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [users[0].id, legacy.username, '导入旧管理员', '当前生效身份；首次登录后转换摘要格式', 'CLI', '/import-legacy', 200, 'local', randomUUID(), 0]);
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [filename, origin, ...extra] = process.argv.slice(2);
  if (!filename || !origin || extra.length) throw new Error('用法：node --env-file=.env apps/server/dist/import-legacy.js <私有凭据文件> <原后台HTTPS来源>');
  let db: Pool | undefined;
  try { db = createDb(loadConfig()); await importLegacyAdmin(db, filename, origin); console.log('已导入当前管理员身份；未输出凭据。'); }
  catch { console.error('管理员导入失败，请核对私有文件、原后台来源与新后台是否尚未使用；未输出凭据。'); process.exitCode = 1; }
  finally { await db?.end(); }
}
