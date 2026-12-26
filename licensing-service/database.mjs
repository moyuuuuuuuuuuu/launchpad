import mysql from 'mysql2/promise';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { MYSQL_SCHEMA } from './mysql-schema.mjs';

export function mysqlSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !['host', 'database', 'user', 'password'].every(key => typeof input[key] === 'string' && input[key]) ||
    !Number.isInteger(input.port ?? 3306) || (input.port ?? 3306) < 1 || (input.port ?? 3306) > 65535 ||
    Object.keys(input).some(key => !['host', 'port', 'database', 'user', 'password', 'ssl', 'tablePrefix'].includes(key))) throw new Error('必须配置独立的 MySQL 数据库；不再使用 SQLite');
  const tablePrefix = input.tablePrefix ?? 'licensing_';
  if (!/^[a-z][a-z0-9_]{0,23}_$/.test(tablePrefix)) throw new Error('MySQL 表前缀无效');
  return { ...input, port: input.port ?? 3306, tablePrefix };
}

export function databaseFromEnv(env = process.env) {
  return mysqlSettings({ host: env.DB_HOST, port: Number(env.DB_PORT ?? 3306), database: env.DB_NAME, user: env.DB_USER, password: env.DB_PASSWORD });
}

/** InnoDB row locking preserves ledger serialization across service processes. */
export async function openLicensingDatabase(input, now = Date.now, { migrate = true } = {}) {
  const { tablePrefix, ...config } = mysqlSettings(input);
  const pool = mysql.createPool({ ...config, connectionLimit: 8, charset: 'utf8mb4_bin', supportBigNumbers: true,
    bigNumberStrings: false, multipleStatements: false, timezone: 'Z', connectTimeout: 10000 });
  const context = new AsyncLocalStorage(), sqlName = sql => sql.replace(/\blicensing_/g, tablePrefix);
  let closed = false, closing = false, closePromise;
  const active = new Set();
  async function query(sql, args = [], prepared = true) {
    if (closed || closing && !context.getStore()?.active) throw new Error('授权数据库已关闭');
    const state = context.getStore();
    if (state && !state.active) throw new Error('授权事务已结束');
    return (state?.connection ?? pool)[prepared ? 'execute' : 'query'](sqlName(sql), args);
  }
  const db = {
    prepare(sql) { return {
      async get(...args) { return (await query(sql, args))[0][0]; },
      async all(...args) { return (await query(sql, args))[0]; },
      async run(...args) { const [result] = await query(sql, args); return { changes: result.affectedRows, lastInsertRowid: result.insertId }; },
    }; },
    async exec(sql) { await query(sql, [], false); },
  };
  try {
    if (migrate) {
      const connection = await pool.getConnection(), lock = 'lp-schema-' + createHash('sha256').update(config.database + ':' + tablePrefix).digest('hex').slice(0, 40);
      try {
        if ((await connection.query('SELECT GET_LOCK(?,30) acquired', [lock]))[0][0].acquired !== 1) throw new Error('MySQL 业务迁移锁获取失败');
        await connection.query(sqlName('CREATE TABLE IF NOT EXISTS licensing_schema_migrations(version INT PRIMARY KEY, checksum VARCHAR(64) NOT NULL) ENGINE=InnoDB'));
        const checksum = createHash('sha256').update(MYSQL_SCHEMA.join('\n')).digest('hex');
        const [versions] = await connection.query(sqlName('SELECT * FROM licensing_schema_migrations ORDER BY version'));
        if (versions.some(row => row.version !== 1 || row.checksum !== checksum)) throw new Error('MySQL 业务数据库版本或迁移校验不匹配');
        if (!versions.length) {
          // DDL implicitly commits; idempotent statements allow an interrupted migration to resume.
          for (const sql of MYSQL_SCHEMA) await connection.query(sqlName(sql));
          await connection.query(sqlName("INSERT IGNORE INTO licensing_meta(meta_key,value) VALUES('clock','0')"));
          await connection.query(sqlName('INSERT INTO licensing_schema_migrations VALUES(1,?)'), [checksum]);
        }
      } finally { await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => connection.destroy()); connection.release(); }
    } else await pool.query('SELECT 1');
  } catch (error) { await pool.end(); throw error; }

  async function nested(state, operation) {
    const name = 'licensing_sp_' + (++state.savepoint);
    await db.exec('SAVEPOINT ' + name);
    try { const result = await operation(state.at); await db.exec('RELEASE SAVEPOINT ' + name); return result; }
    catch (error) {
      try { await db.exec('ROLLBACK TO SAVEPOINT ' + name); await db.exec('RELEASE SAVEPOINT ' + name); }
      catch { state.broken = true; }
      throw error;
    }
  }
  async function outer(operation, readOnly = false) {
    const connection = await pool.getConnection();
    const state = { connection, active: true, broken: false, savepoint: 0, at: null };
    try {
      if (readOnly) await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      else await connection.beginTransaction();
      return await context.run(state, async () => {
        try {
          const raw = now(); if (!Number.isSafeInteger(raw) || raw < 0) throw new Error('授权服务时钟无效');
          const clock = await db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'" + (readOnly ? '' : ' FOR UPDATE')).get();
          if (!clock || !/^\d+$/.test(clock.value) || !Number.isSafeInteger(Number(clock.value))) throw new Error('授权数据库时钟无效');
          state.at = Math.max(raw, Number(clock.value));
          if (!readOnly) await db.prepare("UPDATE licensing_meta SET value=? WHERE meta_key='clock'").run(String(state.at));
          const result = await operation(state.at);
          if (state.broken) throw new Error('授权事务未能确认回滚，不能提交');
          await connection.commit(); return result;
        } catch (error) { await connection.rollback().catch(() => connection.destroy()); throw error; }
        finally { state.active = false; }
      });
    } finally { connection.release(); }
  }
  return { db, config: { ...config, tablePrefix },
    snapshot(operation) {
      if (closing || closed || context.getStore()) return Promise.reject(new Error('无法开启只读快照'));
      const task = outer(operation, true); active.add(task); task.then(() => active.delete(task), () => active.delete(task)); return task;
    },
    transaction(operation) {
      const state = context.getStore();
      if (state?.active) return nested(state, operation);
      if (closing || closed || state) return Promise.reject(new Error('授权数据库已关闭或事务已结束'));
      const task = outer(operation); active.add(task); task.then(() => active.delete(task), () => active.delete(task)); return task;
    },
    close() { return closePromise ??= (async () => { closing = true; await Promise.allSettled([...active]); closed = true; await pool.end(); })(); },
  };
}
