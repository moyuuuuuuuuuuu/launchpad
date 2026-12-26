import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { lockDataDirectory } from '../agent/data-directory-lock.mjs';
import { openLicensingDatabase, databaseFromEnv } from './database.mjs';
import { BUSINESS_TABLES } from './mysql-schema.mjs';
import { canonical } from './auth-crypto.mjs';

/** Offline, read-only SQLite source; MySQL import commits all business records or none. */
export async function importSqliteDatabase(filename, database) {
  const source = await realpath(path.resolve(filename)), info = await stat(source);
  if (!info.isFile()) throw new Error('SQLite 来源必须为已有数据库文件');
  const lock = await lockDataDirectory(path.dirname(source));
  let sqlite, target;
  try {
    sqlite = new DatabaseSync(source, { readOnly: true, allowExtension: false });
    sqlite.exec('BEGIN');
    const version = sqlite.prepare('PRAGMA user_version').get().user_version;
    if (![1, 2, 3, 4, 5].includes(version) || sqlite.prepare('PRAGMA integrity_check').all().some(row => row.integrity_check !== 'ok') || sqlite.prepare('PRAGMA foreign_key_check').all().length) throw new Error('SQLite 版本或完整性校验失败，原文件已保留');
    const tables = BUSINESS_TABLES.filter(name => !['device_revocations', 'purchase_orders', 'payment_notifications', 'manual_subscriptions'].includes(name) || version >= ({ device_revocations: 2, purchase_orders: 3, payment_notifications: 4, manual_subscriptions: 5 })[name]);
    const objects = sqlite.prepare("SELECT name,type FROM sqlite_schema WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'").all();
    if (objects.length !== tables.length || objects.some(row => row.type !== 'table' || !tables.includes(row.name))) throw new Error('SQLite 存在未支持的表、视图或触发器，拒绝遗漏迁移');
    const compare = (a, b) => { const left = canonical(a), right = canonical(b); return left < right ? -1 : left > right ? 1 : 0; };
    const snapshot = {}, hash = createHash('sha256');
    for (const name of tables) {
      if (!sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(name)) throw new Error('SQLite 业务表缺失');
      const rows = sqlite.prepare('SELECT * FROM ' + name).all().map(row => name === 'meta' ? { meta_key: row.key, value: row.value } : { ...row });
      rows.sort(compare);
      snapshot[name] = rows; hash.update(name + '\n' + canonical(rows) + '\n');
    }
    const clock = snapshot.meta.find(row => row.meta_key === 'clock')?.value;
    if (typeof clock !== 'string' || !/^\d+$/.test(clock) || !Number.isSafeInteger(Number(clock))) throw new Error('SQLite 业务时钟无效');
    const fingerprint = hash.digest('hex');
    target = await openLicensingDatabase(database);
    return await target.transaction(async () => {
      const prior = await target.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='sqlite-import-v1'").get();
      if (prior) {
        if (JSON.parse(prior.value).fingerprint !== fingerprint) throw new Error('MySQL 已导入其他来源，拒绝覆盖');
        return { ok: true, duplicate: true, sourceVersion: version };
      }
      for (const name of BUSINESS_TABLES) {
        const row = await target.db.prepare('SELECT COUNT(*) n FROM licensing_' + name + (name === 'meta' ? " WHERE meta_key<>'clock'" : '')).get();
        if (row.n !== 0) throw new Error('MySQL 业务表已有数据，拒绝覆盖；后台 admin_* 数据可以保留');
      }
      const counts = {};
      await target.db.prepare('DELETE FROM licensing_meta').run();
      for (const name of BUSINESS_TABLES) {
        const rows = snapshot[name] ?? []; counts[name] = rows.length;
        for (const row of rows) {
          const columns = Object.keys(row);
          if (columns.some(column => !/^[a-z_]+$/.test(column))) throw new Error('SQLite 字段无效');
          const sql = 'INSERT INTO licensing_' + name + '(' + columns.map(column => '`' + column + '`').join(',') + ') VALUES(' + columns.map(() => '?').join(',') + ')';
          await target.db.prepare(sql).run(...columns.map(column => row[column]));
        }
        const stored = await target.db.prepare('SELECT * FROM licensing_' + name).all();
        for (const row of stored) delete row.pending_account_id;
        stored.sort(compare);
        if (canonical(stored) !== canonical(rows)) throw new Error('MySQL 导入内容校验失败，全部回滚');
      }
      await target.db.prepare('INSERT INTO licensing_meta VALUES(?,?)').run('sqlite-import-v1', JSON.stringify({ fingerprint, sourceVersion: version, counts }));
      return { ok: true, duplicate: false, sourceVersion: version, counts };
    });
  } finally {
    try { sqlite?.close(); await target?.close(); } finally { await lock.release(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('需要 SQLite 来源路径及 MySQL 环境变量');
    console.log(JSON.stringify(await importSqliteDatabase(process.argv[2], databaseFromEnv())));
  } catch { console.error('SQLite 导入未完成：请先停旧服务，核对来源、MySQL 配置和空业务表；原文件与已有业务数据不会覆盖。'); process.exitCode = 1; }
}
