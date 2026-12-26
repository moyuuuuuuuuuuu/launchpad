import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openLicensingDatabase } from '../database.mjs';
import { testDatabase } from './mysql-fixture.mjs';

test('a failed savepoint rollback poisons the outer MySQL commit', async () => {
  const store = await openLicensingDatabase(testDatabase(randomUUID()), () => 1000), original = store.db.exec;
  try {
    store.db.exec = async sql => { if (sql.startsWith('ROLLBACK TO ')) throw new Error('fixture rollback failure'); return original(sql); };
    await assert.rejects(store.transaction(async () => {
      try { await store.transaction(async () => { await store.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('nested', 1000, 1); throw new Error('nested failure'); }); } catch {}
      await store.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('outer', 1000, 1);
    }), /不能提交/);
    assert.equal((await store.db.prepare('SELECT COUNT(*) n FROM licensing_rates').get()).n, 0);
  } finally { store.db.exec = original; await store.close(); }
});

test('consistent read-only snapshots do not change the clock and reject writes', async () => {
  let now = 1000;
  const store = await openLicensingDatabase(testDatabase(randomUUID()), () => now);
  try {
    await store.transaction(() => {}); now = 9000;
    assert.equal(await store.snapshot(async () => (await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get()).value), '1000');
    await assert.rejects(store.snapshot(() => store.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('forbidden', now, 1)));
    assert.equal((await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get()).value, '1000');
  } finally { await store.close(); }
});
