import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicSceneJSON } from './scene-retirement.mjs';

const LIMIT = 1024 * 1024, ID = /^[a-f0-9]{32}$/;
const prefix = owner => createHash('sha256').update(owner).digest('hex').slice(0, 32);
const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
/** Local, owner-scoped durable archives. Archive first, retire IDs second, remove hot records last. */
export async function createSceneArchives({ dataDir, kind }) {
  if (!['tasks', 'delegations'].includes(kind)) throw new Error('历史归档类型无效');
  const directory = path.join(dataDir, 'scene-history', kind); await mkdir(directory, { recursive: true, mode: 0o700 });
  function name(owner, id) { if (!ID.test(id)) throw new Error('历史归档编号无效'); return prefix(owner) + '-' + id + '.json'; }
  async function read(owner, id) {
    const filename = path.join(directory, name(owner, id));
    const info = await stat(filename);
    if (!info.isFile() || info.size > LIMIT) throw new Error('历史归档文件无效或过大，原文件已保留');
    const record = JSON.parse(await readFile(filename, 'utf8'));
    if (record?.schema !== 1 || record.kind !== kind || !Array.isArray(record.items) || !Array.isArray(record.retirementKeys) ||
      !/^[a-f0-9]{64}$/.test(record.fingerprint) || !Number.isFinite(Date.parse(record.archivedAt))) throw new Error('历史归档内容无效，原文件已保留');
    return record;
  }
  function publicRecord(record) { return { schema: 1, kind: 'launchpad-scene-' + kind + '-history', archivedAt: record.archivedAt, items: record.items }; }
  return {
    async find(owner, requestId, input) {
      try {
        const record = await read(owner, requestId);
        if (record.fingerprint !== digest(input)) throw new Error('归档请求编号已用于其他记录');
        return record;
      } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async save(owner, requestId, input, items, retirementKeys) {
      const record = { schema: 1, kind, archivedAt: new Date().toISOString(), fingerprint: digest(input), items, retirementKeys };
      if (Buffer.byteLength(JSON.stringify(record)) > LIMIT) throw new Error('本批归档超过 1 MB，请减少所选记录数量后重试');
      await atomicSceneJSON(path.join(directory, name(owner, requestId)), record);
      return record;
    },
    async list(owner, before = '') {
      const start = prefix(owner) + '-', files = (await readdir(directory)).filter(value => value.startsWith(start) && /^[a-f0-9]{32}-[a-f0-9]{32}\.json$/.test(value));
      const records = await Promise.all(files.map(async filename => {
        const info = await stat(path.join(directory, filename));
        return { id: filename.slice(33, -5), bytes: info.size, at: info.mtime.toISOString() };
      }));
      records.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      const after = before ? records.findIndex(value => value.id === before) : -1;
      if (before && after < 0) throw new Error('历史分页位置已失效，请重新刷新');
      const page = records.slice(after + 1, after + 21);
      return { archives: page, next: after + 21 < records.length ? page.at(-1)?.id || null : null, total: records.length };
    },
    async get(owner, id) {
      try { return publicRecord(await read(owner, id)); }
      catch (error) { if (error.code === 'ENOENT') throw Object.assign(new Error('历史归档不存在或不属于此设备'), { status: 404 }); throw error; }
    },
  };
}
