import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
import mysql from 'mysql2/promise';
import { BUSINESS_TABLES } from '../../licensing-service/mysql-schema.mjs';

// Explicit lifecycle for preview servers; importing this file never starts a node:test cleanup hook.
export function isolatedBusinessDatabase(identity) {
  const env = parseEnv(readFileSync(new URL('../work/test.env', import.meta.url), 'utf8'));
  if (env.DB_NAME !== 'launchpad_management_test' || env.DB_USER !== 'launchpad_management_test' || env.DB_HOST !== '127.0.0.1' || Number(env.DB_PORT) !== 34128) throw new Error('仅允许本项目隔离的 MySQL 测试库');
  const container = process.env.LAUNCHPAD_TEST_CONTAINER === '1';
  return { host: container ? 'mysql' : env.DB_HOST, port: container ? 3306 : 34128, database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD,
    tablePrefix: 'lp_preview_' + createHash('sha256').update(identity).digest('hex').slice(0, 12) + '_' };
}
export async function cleanupBusinessDatabase(database) {
  const { tablePrefix, ...config } = database;
  if (config.database !== 'launchpad_management_test' || config.user !== 'launchpad_management_test' || !/^lp_preview_[a-f0-9]{12}_$/.test(tablePrefix)) throw new Error('拒绝清理非本次隔离业务前缀');
  const connection = await mysql.createConnection(config);
  try {
    await connection.query('SET FOREIGN_KEY_CHECKS=0');
    for (const name of [...BUSINESS_TABLES, 'schema_migrations']) await connection.query(`DROP TABLE IF EXISTS \`${tablePrefix}${name}\``);
  } finally { await connection.end(); }
}
