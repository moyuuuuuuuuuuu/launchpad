import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export async function createHistory(dataDir) {
  const filename = path.join(dataDir, 'launch-history.json');
  let entries = [];
  try { const data = JSON.parse(await readFile(filename, 'utf8')); if (Array.isArray(data)) entries = data.slice(0, 1000); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('启动历史文件无法读取，请保留文件并检查控制端数据目录'); }
  let saving = Promise.resolve();
  function persist() {
    const data = JSON.stringify(entries);
    saving = saving.catch(() => {}).then(async () => { await writeFile(filename + '.tmp', data, { mode: 0o600 }); await rename(filename + '.tmp', filename); });
    return saving;
  }
  return {
    flush() { return saving.catch(() => {}); },
    async add(entry) { const record = { ...entry, id: randomUUID(), at: new Date().toISOString() }; entries.unshift(record); entries = entries.slice(0, 1000); await persist(); return record; },
    list({ appId, status, limit = 200 } = {}) { const filtered = entries.filter(e => (!appId || e.appId === appId) && (!status || e.status === status)); return { entries: filtered.slice(0, Math.min(1000, Math.max(1, Number(limit) || 200))), total: filtered.length }; },
    async clear() { entries = []; await persist(); }
  };
}
