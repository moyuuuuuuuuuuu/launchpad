import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { testDatabase } from './mysql-fixture.mjs';
import { inspectServiceDeployment } from '../preflight.mjs';
import { openLicensingDatabase } from '../database.mjs';
import { createLegacySqlite } from './fixtures/legacy-sqlite.mjs';

test('startup preflight checks MySQL without migrations or writes and blocks unimported SQLite', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'launchpad-mysql-preflight-')), database = testDatabase(dir);
  try {
    const filename = path.join(dir, 'service.json');
    await writeFile(path.join(dir, 'key.pem'), generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    await writeFile(path.join(dir, 'pepper'), 'x'.repeat(43), { mode: 0o600 }); await writeFile(path.join(dir, 'releases.json'), '[]');
    await writeFile(filename, JSON.stringify({ mode: 'development', issuer: 'https://license.example.test', dataDir: '.', keyId: 'fixture', privateKeyFile: 'key.pem', authPepperFile: 'pepper', releasesFile: 'releases.json', database }));
    const first = await inspectServiceDeployment(filename); assert.equal(first.ok, true); assert.equal(first.database.engine, 'mysql'); assert.equal(first.database.exists, false);
    const unchanged = await inspectServiceDeployment(filename); assert.equal(unchanged.database.exists, false);
    const store = await openLicensingDatabase(database, () => 1000); await store.transaction(() => {});
    try {
      const ready = await inspectServiceDeployment(filename); assert.equal(ready.ok, true); assert.equal(ready.database.schema, 1);
      assert.equal((await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get()).value, '1000');
      const legacy = createLegacySqlite(path.join(dir, 'licensing.sqlite')); legacy.close();
      const blocked = await inspectServiceDeployment(filename); assert.equal(blocked.ok, false); assert(blocked.issues.some(issue => issue.code === 'SQLITE_IMPORT_REQUIRED'));
    } finally { await store.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
