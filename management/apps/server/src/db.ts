import mysql, { type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';

export type Executor = Pool | PoolConnection;
function bind(values: unknown[]): (string | number | boolean | Date | Buffer | null)[] {
  return values.map(value => {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date || Buffer.isBuffer(value)) return value;
    throw new Error('不支持的数据库参数类型');
  });
}
export function createDb(config: Config): Pool {
  const pool = mysql.createPool({ host: config.DB_HOST, port: config.DB_PORT, user: config.DB_USER,
    password: config.DB_PASSWORD, database: config.DB_NAME, connectionLimit: 8,
    charset: 'utf8mb4', timezone: 'Z', dateStrings: true, multipleStatements: false,
  });
  pool.on('connection', connection => { connection.query("SET time_zone='+00:00'"); });
  return pool;
}
export async function rows<T = Record<string, unknown>>(db: Executor, sql: string, values: unknown[] = []): Promise<T[]> {
  const [result] = await db.execute<RowDataPacket[]>(sql, bind(values));
  return result as T[];
}
export async function exec(db: Executor, sql: string, values: unknown[] = []): Promise<ResultSetHeader> {
  const [result] = await db.execute<ResultSetHeader>(sql, bind(values));
  return result;
}
export async function transaction<T>(pool: Pool, work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await pool.getConnection();
  try { await connection.beginTransaction(); const result = await work(connection); await connection.commit(); return result; }
  catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}

export async function migrate(pool: Pool): Promise<void> {
  const connection = await pool.getConnection();
  const lock = 'admin_starter_migrations';
  try {
    const [result] = await rows<{ locked: number }>(connection, 'SELECT GET_LOCK(?, 60) AS locked', [lock]);
    if (result?.locked !== 1) throw new Error('无法获取数据库迁移锁');
    await exec(connection, `CREATE TABLE IF NOT EXISTS admin_schema_migrations (
      name VARCHAR(180) PRIMARY KEY COMMENT '迁移文件名', checksum CHAR(64) NOT NULL COMMENT '迁移文件校验摘要',
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '执行时间，UTC'
    ) COMMENT='后台结构迁移记录'`);
    const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
    for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql')).sort()) {
      const sql = await readFile(`${directory}/${name}`, 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const [existing] = await rows<{ checksum: string }>(connection, 'SELECT checksum FROM admin_schema_migrations WHERE name=?', [name]);
      if (existing) {
        if (existing.checksum !== checksum) throw new Error(`已执行的迁移被修改：${name}`);
        continue;
      }
      // MySQL DDL 会隐式提交。迁移应可重入；新增迁移不能修改历史文件。
      for (const statement of sql.split('-- statement-breakpoint').map(s => s.trim()).filter(Boolean)) await exec(connection, statement);
      await exec(connection, 'INSERT INTO admin_schema_migrations (name, checksum) VALUES (?,?)', [name, checksum]);
    }
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {});
    connection.release();
  }
}
