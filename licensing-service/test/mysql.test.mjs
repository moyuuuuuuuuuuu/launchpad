import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openLicensingDatabase } from '../database.mjs';
import { testDatabase } from './mysql-fixture.mjs';

test('MySQL transactions await writes, roll back nested failures and serialize independent connections', async () => {
  const config = testDatabase(randomUUID());
  const a = await openLicensingDatabase(config, () => 1000);
  const b = await openLicensingDatabase(config, () => 900);
  try {
    await a.transaction(async at => {
      assert.equal(at, 1000);
      await a.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('keep', at, 1);
      await assert.rejects(a.transaction(async inner => {
        assert.equal(inner, at);
        await a.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('rollback', at, 2);
        throw new Error('nested failure');
      }), /nested failure/);
    });
    assert.equal(await a.db.prepare('SELECT * FROM licensing_rates WHERE scope=?').get('rollback'), undefined);
    await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? a : b).transaction(async () => {
      const row = await (i % 2 ? a : b).db.prepare('SELECT * FROM licensing_rates WHERE scope=?').get('keep');
      await (i % 2 ? a : b).db.prepare('UPDATE licensing_rates SET hits=? WHERE scope=?').run(row.hits + 1, 'keep');
    })));
    assert.equal((await a.db.prepare('SELECT * FROM licensing_rates WHERE scope=?').get('keep')).hits, 11);
    assert.equal(await b.transaction(at => at), 1000);
    await assert.rejects(a.transaction(async () => {
      await a.db.prepare('DELETE FROM licensing_rates').run();
      throw new Error('outer failure');
    }), /outer failure/);
    assert.equal((await a.db.prepare('SELECT COUNT(*) n FROM licensing_rates').get()).n, 1);
  } finally { await b.close(); await a.close(); }
});

test('missing database configuration fails instead of creating a SQLite database', async () => {
  await assert.rejects(openLicensingDatabase(undefined), /MySQL/);
});
