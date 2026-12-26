import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
import { after } from 'node:test';
import mysql from 'mysql2/promise';
import { openLicensingDatabase } from '../database.mjs';
const used = new Map();

// All database tests share the project's restricted, disposable MySQL database.
export function testDatabase(identity = 'mysql-regression') {
  const env = parseEnv(readFileSync(new URL('../../management/work/test.env', import.meta.url), 'utf8'));
  if (env.DB_NAME !== 'launchpad_management_test' || env.DB_USER !== 'launchpad_management_test' || env.DB_HOST !== '127.0.0.1' || Number(env.DB_PORT) !== 34128) throw new Error('只允许本项目独立 MySQL 测试库');
  const host = process.env.LAUNCHPAD_TEST_MYSQL_HOST ?? env.DB_HOST;
  if (!['127.0.0.1', 'host.docker.internal'].includes(host)) throw new Error('测试仅允许本机或本机 Docker 网关');
  const config = { host, port: Number(env.DB_PORT), database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD,
    tablePrefix: 'lt_' + createHash('sha256').update(identity).digest('hex').slice(0, 12) + '_' };
  used.set(config.tablePrefix, config); return config;
}

export async function testSql(identity) {
  const store = await openLicensingDatabase(testDatabase(identity));
  const qualify = sql => sql.replace(/\b(FROM|JOIN|INTO|UPDATE|TABLE|ON|TRIGGER) (meta|accounts|sessions|verification|rates|devices|trial_devices|device_challenges|periods|refunds|billing_events|audit|device_revocations|purchase_orders|payment_notifications|manual_subscriptions)\b/g, '$1 licensing_$2').replace(/\bkey\b/g, 'meta_key');
  return { prepare: sql => store.db.prepare(qualify(sql)), exec: sql => store.db.exec(qualify(sql)), close: () => store.close() };
}

after(async () => {
  for (const config of used.values()) {
    const { tablePrefix, ...connectionConfig } = config;
    const connection = await mysql.createConnection(connectionConfig);
    try {
      const [rows] = await connection.query('SELECT TABLE_NAME n FROM information_schema.tables WHERE TABLE_SCHEMA=?', [config.database]);
      await connection.query('SET FOREIGN_KEY_CHECKS=0');
      for (const row of rows) if (row.n.startsWith(tablePrefix) && /^[a-z0-9_]+$/.test(row.n)) await connection.query('DROP TABLE `' + row.n + '`');
    } finally { await connection.end(); }
  }
});
