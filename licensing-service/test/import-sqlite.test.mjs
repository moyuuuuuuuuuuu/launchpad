import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createLegacySqlite } from './fixtures/legacy-sqlite.mjs';
import { testDatabase } from './mysql-fixture.mjs';
import { importSqliteDatabase } from '../import-sqlite.mjs';
import { openLicensingDatabase } from '../database.mjs';
import { createLicensingService } from '../service.mjs';
import { hashPassword, sha256, proofBytes, deviceId } from '../auth-crypto.mjs';

const at = Date.parse('2027-01-10T00:00:00.000Z'), password = 'isolated-legacy-import-password', token = 'x'.repeat(43);
const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = device.publicKey.export({ format: 'jwk' });
async function fixture(run, version = 5) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'launchpad-sqlite-import-')), filename = path.join(directory, 'licensing.sqlite'), database = testDatabase(directory);
  const sqlite = createLegacySqlite(filename, version);
  const id = 'acct_' + 'a'.repeat(32), deviceID = deviceId(publicKey);
  sqlite.prepare("UPDATE meta SET value=? WHERE key='clock'").run(String(at));
  sqlite.prepare("INSERT INTO accounts VALUES(?,?,?,?,'active',?,NULL,NULL)").run(id, 'legacy@example.test', await hashPassword(password), sha256('legacy-recovery-secret'), at);
  sqlite.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sha256(token), id, at, at + 7 * 86400000);
  sqlite.prepare("INSERT INTO periods VALUES(?,?,?,?,'annual','paid',?,?,?,1,6900,'CNY')").run('legacy-period', id, 'legacy', 'paid-transaction', '2027-01-01T00:00:00.000Z', '2028-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');
  sqlite.prepare("INSERT INTO devices VALUES(?,?,?,?,'active',8,'issued',?,?)").run(deviceID, id, JSON.stringify(publicKey), '原设备', at, at);
  if (version >= 5) {
    sqlite.prepare("INSERT INTO meta VALUES(?,?)").run('management-pricing-v1', JSON.stringify({ version: 12, launchedAt: '2027-01-01T00:00:00.000Z', monthlyAmountFen: 900, managed: true }));
    sqlite.prepare("INSERT INTO manual_subscriptions(id,account_id,request_id,fingerprint,plan,state,starts_at,ends_at,anchor_day,counts_for_fallback,operator,reason,created_at) VALUES(?,?,?,?,'monthly','revoked',?,?,1,0,'fixture','history',?)").run('legacy-grant', id, 'legacy-request-001', 'a'.repeat(64), '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', at);
    sqlite.prepare("INSERT INTO purchase_orders(id,account_id,provider,merchant_order_id,request_id,fingerprint,plan,price_id,amount_fen,currency,state,created_at,expires_at,ledger_tag) VALUES(?,?,?,?,'pending-request',?,'annual','legacy-price',6900,'CNY','pending',?,?,?)").run('order_' + 'a'.repeat(32), id, 'legacy', 'a'.repeat(32), 'b'.repeat(64), at, at + 900000, 'c'.repeat(64));
    sqlite.prepare("INSERT INTO payment_notifications(id,provider,event_id,type,merchant_order_id,transaction_id,payload,fingerprint,state,received_at,updated_at,retry_at) VALUES(?,'legacy','pending-event','paid',?,'pending-transaction',?,?,'pending',?,?,?)").run('notice_' + 'a'.repeat(32), 'a'.repeat(32), '{"retained":"exact receipt bytes"}', 'd'.repeat(64), at, at, at);
  }
  sqlite.close();
  const options = { dataDir: directory, database, privateKey: signing.privateKey, keyId: 'legacy', authPepper: 'isolated-legacy-import-pepper-2027', issuer: 'https://license.example.test', now: () => at, paymentWorker: false,
    releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }] };
  try { await run({ directory, filename, database, options, id, deviceID }); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

test('offline SQLite import preserves hashes, sessions, paid coverage, device revision and managed pricing', async () => fixture(async x => {
  const before = await readFile(x.filename);
  await assert.rejects(createLicensingService(x.options), /先停服务并执行 MySQL 导入/);
  const imported = await importSqliteDatabase(x.filename, x.database);
  assert.equal(imported.counts.accounts, 1); assert.equal(imported.counts.manual_subscriptions, 1); assert.equal(imported.counts.purchase_orders, 1); assert.equal(imported.counts.payment_notifications, 1); assert.equal(imported.duplicate, false);
  assert.deepEqual(await readFile(x.filename), before);
  assert.equal((await importSqliteDatabase(x.filename, x.database)).duplicate, true);
  const service = await createLicensingService(x.options);
  try {
    const account = await service.getAccount(token); assert.equal(account.email, 'legacy@example.test'); assert.equal(account.entitlement.access, 'subscription');
    const login = await service.login({ email: account.email, password }); assert.equal(login.account.id, x.id);
    const challenge = await service.challenge({ publicKey, action: 'refresh' });
    const signature = sign('sha256', proofBytes(challenge), { key: device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const refreshed = await service.refresh({ challengeId: challenge.id, signature }); assert.equal(refreshed.revision, 8); assert.equal(refreshed.entitlement.fallback.featureVersion, '1.0');
    const settings = await service.adminBusinessSettings(); assert.equal(settings.version, 12); assert.equal(settings.monthlyAmountFen, 900);
    await assert.rejects(importSqliteDatabase(x.filename, x.database), { code: 'ELAUNCHPADINUSE' });
  } finally { await service.close(); }
}));

for (const version of [1, 2, 3, 4]) test('legacy SQLite schema ' + version + ' imports without inventing later records', async () => fixture(async x => {
  const result = await importSqliteDatabase(x.filename, x.database); assert.equal(result.sourceVersion, version);
  const store = await openLicensingDatabase(x.database);
  try {
    for (const name of ['purchase_orders', 'payment_notifications', 'manual_subscriptions']) assert.equal((await store.db.prepare('SELECT COUNT(*) n FROM licensing_' + name).get()).n, 0);
    assert.equal((await store.db.prepare('SELECT revision FROM licensing_devices WHERE id=?').get(x.deviceID)).revision, 8);
  } finally { await store.close(); }
}, version));

test('import refuses occupied MySQL business tables and preserves unrelated admin tables', async () => fixture(async x => {
  const store = await openLicensingDatabase(x.database);
  try {
    await store.db.exec('CREATE TABLE ' + x.database.tablePrefix + 'admin_sentinel(value INT)');
    await store.db.exec('INSERT INTO ' + x.database.tablePrefix + 'admin_sentinel VALUES(7)');
    await store.db.prepare('INSERT INTO licensing_rates VALUES(?,?,?)').run('existing', at, 1);
    await assert.rejects(importSqliteDatabase(x.filename, x.database), /已有数据/);
    assert.equal((await store.db.prepare('SELECT COUNT(*) n FROM licensing_accounts').get()).n, 0);
    await store.db.prepare('DELETE FROM licensing_rates').run();
    await importSqliteDatabase(x.filename, x.database);
    assert.equal((await store.db.prepare('SELECT value FROM ' + x.database.tablePrefix + 'admin_sentinel').get()).value, 7);
  } finally { await store.close(); }
}));

test('failed row conversion rolls back every imported business table', async () => fixture(async x => {
  const store = await openLicensingDatabase(x.database);
  try {
    await store.db.exec('ALTER TABLE licensing_devices ADD CONSTRAINT reject_import_device CHECK(revision<0)');
    await assert.rejects(importSqliteDatabase(x.filename, x.database));
    assert.equal((await store.db.prepare('SELECT COUNT(*) n FROM licensing_accounts').get()).n, 0);
    assert.equal(await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='sqlite-import-v1'").get(), undefined);
    await store.db.exec('ALTER TABLE licensing_devices DROP CHECK reject_import_device');
    assert.equal((await importSqliteDatabase(x.filename, x.database)).ok, true);
  } finally { await store.close(); }
}));

test('unsupported SQLite schemas and extra business objects are preserved instead of silently omitted', async () => fixture(async x => {
  const legacy = new DatabaseSync(x.filename);
  legacy.exec('CREATE TABLE custom_business_record(value TEXT)'); legacy.close();
  const before = await readFile(x.filename);
  await assert.rejects(importSqliteDatabase(x.filename, x.database), /未支持的表/); assert.deepEqual(await readFile(x.filename), before);
  const edited = new DatabaseSync(x.filename); edited.exec('PRAGMA user_version=99'); edited.close();
  await assert.rejects(importSqliteDatabase(x.filename, x.database), /版本或完整性/);
}));
