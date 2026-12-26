import { open, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openLicensingDatabase, databaseFromEnv } from './database.mjs';
import { BUSINESS_TABLES } from './mysql-schema.mjs';
import { canonical } from './auth-crypto.mjs';

const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const ordered = rows => rows.sort((a, b) => { const left = canonical(a), right = canonical(b); return left < right ? -1 : left > right ? 1 : 0; });

/** Consistent business snapshot only. Back up the entire shared database with mysqldump for deployment recovery. */
export async function backupLicensingDatabase(database, destination) {
  const store = await openLicensingDatabase(database, Date.now, { migrate: false });
  try {
    const tables = await store.snapshot(async () => {
      const result = {};
      for (const name of BUSINESS_TABLES) {
        const rows = await store.db.prepare('SELECT * FROM licensing_' + name).all();
        for (const row of rows) delete row.pending_account_id;
        result[name] = ordered(rows);
      }
      return result;
    });
    const data = { format: 'launchpad-business-mysql', version: 1, tables };
    const file = await open(destination, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify({ ...data, sha256: digest(data) }) + '\n'); await file.sync(); }
    finally { await file.close(); }
    return { ok: true };
  } finally { await store.close(); }
}

/** Restores to empty business tables; never replaces admin_* or existing business records. */
export async function restoreLicensingDatabase(backupFile, database) {
  const { sha256, ...data } = JSON.parse(await readFile(backupFile, 'utf8'));
  if (data.format !== 'launchpad-business-mysql' || data.version !== 1 || !data.tables || Object.keys(data.tables).length !== BUSINESS_TABLES.length ||
    BUSINESS_TABLES.some(name => !Array.isArray(data.tables[name])) || digest(data) !== sha256) throw new Error('MySQL 业务备份格式或完整性校验失败');
  const clock = data.tables.meta.find(row => row.meta_key === 'clock')?.value;
  if (typeof clock !== 'string' || !/^\d+$/.test(clock) || !Number.isSafeInteger(Number(clock))) throw new Error('业务备份时钟无效');
  const store = await openLicensingDatabase(database);
  try {
    return await store.transaction(async () => {
      for (const name of BUSINESS_TABLES) {
        const row = await store.db.prepare('SELECT COUNT(*) n FROM licensing_' + name + (name === 'meta' ? " WHERE meta_key<>'clock'" : '')).get();
        if (row.n !== 0) throw new Error('目标 MySQL 业务表已有数据，拒绝覆盖');
      }
      await store.db.prepare('DELETE FROM licensing_meta').run();
      for (const name of BUSINESS_TABLES) {
        const fields = await store.db.prepare('SHOW COLUMNS FROM licensing_' + name).all();
        const allowed = fields.filter(row => !row.Extra.includes('GENERATED')).map(row => row.Field);
        for (const row of data.tables[name]) {
          if (!row || Object.keys(row).length !== allowed.length || allowed.some(key => !Object.hasOwn(row, key))) throw new Error('业务备份字段无效');
          await store.db.prepare('INSERT INTO licensing_' + name + '(' + allowed.map(key => '`' + key + '`').join(',') + ') VALUES(' + allowed.map(() => '?').join(',') + ')').run(...allowed.map(key => row[key]));
        }
        const restored = await store.db.prepare('SELECT * FROM licensing_' + name).all();
        for (const row of restored) delete row.pending_account_id;
        if (canonical(ordered(restored)) !== canonical(ordered(data.tables[name]))) throw new Error('业务备份恢复校验失败，全部回滚');
      }
      return { ok: true };
    });
  } finally { await store.close(); }
}

/** Read-only triage; does not migrate, change the ledger clock, or expose payment payloads. */
export async function inspectPaymentNotifications(database, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['state', 'limit', 'afterId'].includes(key))) throw new Error('通知查询选项无效');
  const { state = 'review', limit = 20, afterId = null } = options;
  if (!['pending', 'applied', 'review', 'all'].includes(state) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || afterId !== null && (typeof afterId !== 'string' || !/^notice_[a-f0-9]{32}$/.test(afterId))) throw new Error('通知查询范围无效');
  const store = await openLicensingDatabase(database, Date.now, { migrate: false });
  try { return await store.snapshot(async () => {
    const counts = { pending: 0, review: 0, applied: 0 };
    for (const row of await store.db.prepare('SELECT state,COUNT(*) n FROM licensing_payment_notifications GROUP BY state').all()) counts[row.state] = row.n;
    const previous = afterId ? await store.db.prepare('SELECT received_at,id FROM licensing_payment_notifications WHERE id=?').get(afterId) : null;
    if (afterId && !previous) throw new Error('通知分页位置不存在');
    const clauses = [], args = [];
    if (state !== 'all') { clauses.push('state=?'); args.push(state); }
    if (previous) { clauses.push('(received_at>? OR (received_at=? AND id>?))'); args.push(previous.received_at, previous.received_at, previous.id); }
    const rows = await store.db.prepare('SELECT id,state,type,received_at,updated_at,attempts,retry_at,reason FROM licensing_payment_notifications' + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') + ' ORDER BY received_at,id LIMIT ?').all(...args, limit);
    const items = rows.map(row => ({ id: row.id, state: row.state, type: row.type, receivedAt: new Date(row.received_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(), attempts: row.attempts, retryAt: row.state === 'pending' ? new Date(row.retry_at).toISOString() : null, reason: row.reason }));
    return { schema: 1, databaseSchema: 1, counts, items, nextAfterId: rows.length === limit ? rows.at(-1).id : null };
  }); } finally { await store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const [operation, filename, ...args] = process.argv.slice(2), database = databaseFromEnv();
    if (operation === 'notifications') {
      const options = {}, flags = new Set();
      const values = [filename, ...args].filter(value => value !== undefined);
      if (values.length % 2) throw new Error('参数无效');
      for (let i = 0; i < values.length; i += 2) {
        const key = ({ '--state': 'state', '--limit': 'limit', '--after': 'afterId' })[values[i]];
        if (!key || flags.has(key)) throw new Error('参数无效'); flags.add(key);
        options[key] = key === 'limit' ? Number(values[i + 1]) : values[i + 1];
      }
      console.log(JSON.stringify(await inspectPaymentNotifications(database, options)));
    } else {
      if (!['backup', 'restore'].includes(operation) || !filename || args.length) throw new Error('参数无效');
      if (operation === 'backup') await backupLicensingDatabase(database, filename);
      else await restoreLicensingDatabase(filename, database);
      console.log('MySQL 业务快照操作完成；整库备份及配置、签发密钥需按部署说明另行保存。');
    }
  } catch { console.error('操作未完成：请核对 MySQL 环境变量、备份完整性及空目标业务表；已有数据不会覆盖。'); process.exitCode = 1; }
}
