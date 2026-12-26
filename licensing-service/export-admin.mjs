import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadServiceConfig } from './config.mjs';
import { createAdminCredentialStore } from './admin-credentials.mjs';

export async function exportAdminCredentials(filename, output) {
  const config = await loadServiceConfig(filename, { requireDatabase: false });
  if (!config.admin) throw new Error('当前服务未配置旧管理员');
  const current = await createAdminCredentialStore({ dataDir: config.service.dataDir, ...config.admin.http });
  await writeFile(output, JSON.stringify({ schema: 1, username: config.admin.http.username, origin: config.admin.http.origin, passwordHash: current.passwordHash }) + '\n', { flag: 'wx', mode: 0o600 });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [filename, output, ...extra] = process.argv.slice(2);
  try { if (!filename || !output || extra.length) throw new Error('用法：node licensing-service/export-admin.mjs <服务配置> <新的私有输出文件>'); await exportAdminCredentials(filename, output); console.log('已导出当前生效的管理员身份；未输出凭据。'); }
  catch { console.error('管理员导出失败，请检查服务配置、文件权限及输出是否已存在；未覆盖原文件。'); process.exitCode = 1; }
}
