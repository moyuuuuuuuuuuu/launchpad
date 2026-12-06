import { readFile, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const MAX_KEYS = 1000000;
export const retirementKey = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export async function atomicSceneJSON(filename, value) {
  const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
  let file;
  try {
    file = await open(temporary, 'wx', 0o600); await file.writeFile(JSON.stringify(value)); await file.sync(); await file.close(); file = null;
    await rename(temporary, filename);
  } finally { await file?.close(); await rm(temporary, { force: true }).catch(() => {}); }
}
/** Exact, compact replay protection retained independently of visible history. No probabilistic membership. */
export async function createSceneRetirement({ dataDir, writeState }) {
  const filename = path.join(dataDir, 'scene-retired.json');
  let keys = new Set(), error = '', queue = Promise.resolve();
  try {
    const text = await readFile(filename, 'utf8');
    if (Buffer.byteLength(text) > 70000000) throw 0;
    const loaded = JSON.parse(text);
    if (loaded?.schema !== 1 || !Array.isArray(loaded.keys) || loaded.keys.length > MAX_KEYS || loaded.keys.some(key => typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) throw 0;
    keys = new Set(loaded.keys);
    if (keys.size !== loaded.keys.length) throw 0;
  } catch (failure) { if (failure?.code !== 'ENOENT') error = '任务去重保留记录无法读取，原文件已保留；新后台执行已停用，请联系支持'; }
  const assertHealthy = () => { if (error) throw Object.assign(new Error(error), { status: 503 }); };
  return {
    assertHealthy,
    has(key) { return keys.has(key); },
    summary() { return { count: keys.size, limit: MAX_KEYS, error }; },
    retire(values) {
      const task = queue.catch(() => {}).then(async () => {
        assertHealthy();
        if (!Array.isArray(values) || values.some(key => typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) throw new Error('任务去重摘要无效');
        const next = new Set([...keys, ...values]);
        if (next.size > MAX_KEYS) throw new Error('任务去重保留已达安全容量，请联系支持迁移；不会删除旧编号后接受重放');
        if (next.size === keys.size) return;
        await (writeState || (value => atomicSceneJSON(filename, value)))({ schema: 1, keys: [...next] });
        keys = next;
      });
      queue = task; return task;
    },
    close() { return queue.catch(() => {}); },
  };
}
