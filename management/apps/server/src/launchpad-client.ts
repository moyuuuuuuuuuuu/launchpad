import { readFile, stat } from 'node:fs/promises';
import type { Config } from './config.js';
import { AppError } from './errors.js';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export type BridgeCall = (action: string, input?: unknown) => Promise<any>;
export async function managementClient(config: Config): Promise<BridgeCall> {
  if (!config.LAUNCHPAD_BRIDGE_TOKEN_FILE) return async () => { throw new AppError(503, 'launchpad.unconfigured', '尚未配置授权业务管理通道'); };
  const filename = resolve(fileURLToPath(new URL('../../../', import.meta.url)), config.LAUNCHPAD_BRIDGE_TOKEN_FILE);
  const info = await stat(filename);
  if (!info.isFile() || info.size > 1024 || process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('管理通道凭据文件权限无效');
  const token = (await readFile(filename, 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('管理通道凭据无效');
  return async (action, input = {}) => {
    try {
      const response = await fetch(`${config.LAUNCHPAD_BRIDGE_URL}/${action}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(input), redirect: 'error', signal: AbortSignal.timeout(5000) });
      let size = 0; const chunks: Uint8Array[] = [];
      for await (const chunk of response.body!) { size += chunk.length; if (size > 2 * 1024 * 1024) throw new Error('response too large'); chunks.push(chunk); }
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!response.ok) throw new AppError(response.status >= 400 && response.status < 500 ? response.status : 503, 'launchpad.rejected', value.error ?? '业务请求未完成');
      return value;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(503, 'launchpad.unavailable', '业务通道暂不可用；写操作请先查询结果，再沿用原请求编号重试');
    }
  };
}
