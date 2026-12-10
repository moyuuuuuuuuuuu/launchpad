import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function prepareServiceWrapper() {
  const metadata = JSON.parse(await readFile(new URL('./winsw.json', import.meta.url), 'utf8'));
  const target = new URL('./bin/launchpad-service.exe', import.meta.url);
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === metadata.sha256;
  try { if (valid(await readFile(target))) return fileURLToPath(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(metadata.url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error('无法下载固定版本的 Windows 服务组件：' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error('Windows 服务组件 SHA-256 校验失败，停止打包');
  await mkdir(new URL('./bin/', import.meta.url), { recursive: true });
  const temporary = new URL('./bin/launchpad-service.exe.tmp', import.meta.url);
  try { await writeFile(temporary, bytes); await rename(temporary, target); }
  finally { await rm(temporary, { force: true }); }
  return fileURLToPath(target);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(await prepareServiceWrapper());
