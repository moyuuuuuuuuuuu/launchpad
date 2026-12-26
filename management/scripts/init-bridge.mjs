import { mkdir, writeFile, lstat, readFile, chown, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve, join } from 'node:path';
const directory = resolve(process.argv[2] ?? 'work/bridge');
await mkdir(directory, { recursive: true, mode: 0o700 });
if (process.platform !== 'win32' && ((await lstat(directory)).mode & 0o777) !== 0o700) await chmod(directory, 0o700);
const filename = join(directory, 'token');
try { await writeFile(filename, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 }); }
catch (error) { if (error.code !== 'EEXIST') throw error; }
const info = await lstat(filename);
if (!info.isFile() || info.size > 100 || !/^[a-f0-9]{64}$/.test((await readFile(filename, 'utf8')).trim()) || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('已有管理凭据无效，已保留原文件');
if (process.argv[3] === '--container') { await chown(directory, 1000, 1000); await chown(filename, 1000, 1000); }
console.log('管理通道凭据已就绪，已有值保持不变；未输出凭据。');
