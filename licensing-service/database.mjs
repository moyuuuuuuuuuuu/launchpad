import { DatabaseSync } from 'node:sqlite';
import { mkdir, open, chmod } from 'node:fs/promises';
import path from 'node:path';
import { lockDataDirectory } from '../agent/data-directory-lock.mjs';

export async function openLicensingDatabase(dataDir, now = Date.now) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lock = await lockDataDirectory(dataDir), filename = path.join(dataDir, 'licensing.sqlite'); let db;
  try {
    const file = await open(filename, 'a', 0o600); await file.close(); await chmod(filename, 0o600);
    db = new DatabaseSync(filename, { enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: false, allowExtension: false });
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > 5) throw new Error('授权数据库版本高于当前服务，原数据已保留，请使用匹配版本');
    if (version === 0) db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      INSERT INTO meta VALUES ('clock','0');
      CREATE TABLE accounts(id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active','disabled')), created_at INTEGER NOT NULL, trial_start INTEGER, trial_end INTEGER) STRICT;
      CREATE TABLE sessions(hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
      CREATE INDEX sessions_account ON sessions(account_id);
      CREATE TABLE verification(id TEXT PRIMARY KEY, email TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN ('register','recover')), digest TEXT NOT NULL,
        expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used_at INTEGER, delivered INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE rates(scope TEXT PRIMARY KEY, window_at INTEGER NOT NULL, hits INTEGER NOT NULL) STRICT;
      CREATE TABLE devices(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), public_key TEXT NOT NULL, name TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active','released')), revision INTEGER NOT NULL CHECK(revision>0), reason TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL) STRICT;
      CREATE INDEX devices_account ON devices(account_id,state);
      CREATE TABLE trial_devices(device_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), started_at INTEGER NOT NULL) STRICT;
      CREATE TABLE device_challenges(id TEXT PRIMARY KEY, device_id TEXT NOT NULL, public_key TEXT NOT NULL, account_id TEXT,
        action TEXT NOT NULL CHECK(action IN ('activate','trial','refresh')), payload TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE periods(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), provider TEXT NOT NULL, external_id TEXT NOT NULL,
        plan TEXT NOT NULL CHECK(plan IN ('monthly','annual')), status TEXT NOT NULL CHECK(status IN ('paid','refunded')), starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, paid_at TEXT NOT NULL,
        anchor_day INTEGER NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen>0), currency TEXT NOT NULL CHECK(currency='CNY'), UNIQUE(provider,external_id)) STRICT;
      CREATE INDEX periods_account ON periods(account_id);
      CREATE TABLE refunds(provider TEXT NOT NULL, external_id TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen>0), currency TEXT NOT NULL CHECK(currency='CNY'), refunded_at TEXT NOT NULL,
        PRIMARY KEY(provider,external_id)) STRICT;
      CREATE TABLE billing_events(provider TEXT NOT NULL, event_id TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('paid','refunded')), fingerprint TEXT NOT NULL,
        account_id TEXT, at INTEGER NOT NULL, PRIMARY KEY(provider,event_id)) STRICT;
      CREATE TABLE audit(id TEXT PRIMARY KEY, account_id TEXT, action TEXT NOT NULL, target TEXT, at INTEGER NOT NULL) STRICT;
      PRAGMA user_version=1; COMMIT;`);
    if(version<2)db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE device_revocations(device_id TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),revision INTEGER NOT NULL,credential TEXT NOT NULL,created_at INTEGER NOT NULL,
        PRIMARY KEY(device_id,account_id)) STRICT;
      PRAGMA user_version=2; COMMIT;`);
    if(version<3)db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE purchase_orders(
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), provider TEXT NOT NULL,
        merchant_order_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        plan TEXT NOT NULL CHECK(plan IN ('monthly','annual')), price_id TEXT NOT NULL,
        amount_fen INTEGER NOT NULL CHECK(amount_fen>0), currency TEXT NOT NULL CHECK(currency='CNY'),
        state TEXT NOT NULL CHECK(state IN ('pending','paid','closed')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        ledger_tag TEXT NOT NULL, renew_at TEXT, anchor_day INTEGER,
        transaction_id TEXT, period_id TEXT REFERENCES periods(id), closed_event_id TEXT, closed_at TEXT,
        UNIQUE(provider,merchant_order_id), UNIQUE(account_id,request_id), UNIQUE(provider,transaction_id), UNIQUE(provider,closed_event_id)
      ) STRICT;
      CREATE UNIQUE INDEX purchase_orders_pending ON purchase_orders(account_id) WHERE state='pending';
      PRAGMA user_version=3; COMMIT;`);
    if(version<4)db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE payment_notifications(
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, event_id TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('paid','refunded')),
        merchant_order_id TEXT NOT NULL, transaction_id TEXT NOT NULL, payload TEXT NOT NULL, fingerprint TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','applied','review')), received_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL, reason TEXT, order_id TEXT REFERENCES purchase_orders(id),
        UNIQUE(provider,event_id)
      ) STRICT;
      CREATE INDEX payment_notifications_ready ON payment_notifications(state,retry_at,received_at,id);
      CREATE INDEX payment_notifications_order ON payment_notifications(provider,merchant_order_id,type,state);
      PRAGMA user_version=4; COMMIT;`);
    if(version<5)db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE manual_subscriptions(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),request_id TEXT NOT NULL UNIQUE,fingerprint TEXT NOT NULL,
        plan TEXT NOT NULL CHECK(plan IN ('monthly','annual')),state TEXT NOT NULL CHECK(state IN ('active','revoked')),starts_at TEXT NOT NULL,ends_at TEXT NOT NULL,
        anchor_day INTEGER NOT NULL,counts_for_fallback INTEGER NOT NULL CHECK(counts_for_fallback IN (0,1)),operator TEXT NOT NULL,reason TEXT NOT NULL,created_at INTEGER NOT NULL,
        revoked_at INTEGER,revoked_by TEXT,revoke_reason TEXT) STRICT;
      CREATE INDEX manual_subscriptions_account ON manual_subscriptions(account_id,state,starts_at);
      PRAGMA user_version=5; COMMIT;`);
    for (const suffix of ['-wal', '-shm']) await chmod(filename + suffix, 0o600).catch(error => { if (error.code !== 'ENOENT') throw error; });
    let closed = false, transactionDepth = 0, transactionTime, savepoint = 0, transactionBroken = false;
    return { db, filename,
      transaction(operation) {
        if (closed) throw new Error('授权服务已关闭');
        if(transactionDepth){
          const name='licensing_'+(++savepoint);db.exec('SAVEPOINT '+name);transactionDepth++;
          try{
            const result=operation(transactionTime);
            if(result&&typeof result.then==='function')throw new Error('授权数据库事务不能包含异步操作');
            db.exec('RELEASE '+name);return result;
          }catch(error){try{db.exec('ROLLBACK TO '+name);db.exec('RELEASE '+name);}catch{transactionBroken=true;}throw error;}
          finally{transactionDepth--;}
        }
        db.exec('BEGIN IMMEDIATE');
        transactionDepth=1;transactionBroken=false;
        try {
          const raw = now(); if (!Number.isSafeInteger(raw) || raw < 0) throw new Error('授权服务时钟无效');
          const at = Math.max(raw, Number(db.prepare("SELECT value FROM meta WHERE key='clock'").get().value));
          transactionTime=at;
          db.prepare("UPDATE meta SET value=? WHERE key='clock'").run(String(at));
          const result = operation(at);
          if (result && typeof result.then === 'function') throw new Error('授权数据库事务不能包含异步操作');
          if(transactionBroken)throw new Error('授权事务未能确认回滚，不能提交');
          db.exec('COMMIT'); return result;
        } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
        finally{transactionDepth=0;transactionTime=undefined;}
      },
      async close() { if (closed) return; closed = true; try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { db.close(); await lock.release(); } },
    };
  } catch (error) { try { db?.close(); } finally { await lock.release(); } throw error; }
}
