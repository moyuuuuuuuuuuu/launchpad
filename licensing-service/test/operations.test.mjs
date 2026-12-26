import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createLicensingService } from '../service.mjs';
import { backupLicensingDatabase, restoreLicensingDatabase } from '../operations.mjs';
import { proofBytes } from '../auth-crypto.mjs';
import { testDatabase, testSql } from './mysql-fixture.mjs';

const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), password = 'isolated-database-password-2027';
async function fixture(work) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'launchpad-mysql-operations-')), instances = [], mail = [];
  let clock = Date.parse('2027-01-10T00:00:00.000Z');
  const start = async (dataDir = path.join(root, 'data')) => {
    const service = await createLicensingService({ dataDir, database: testDatabase(dataDir), privateKey: signing.privateKey, keyId: 'test', authPepper: 'isolated-database-pepper-no-production', issuer: 'isolated-test',
      releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }], now: () => clock, paymentWorker: false, deliverCode: async value => mail.push(value) });
    instances.push(service); return service;
  };
  const register = async service => { const challenge = await service.requestCode({ email: 'test@example.test', purpose: 'register' }); return service.register({ challengeId: challenge.challengeId, code: mail.at(-1).code, password }); };
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = keys.publicKey.export({ format: 'jwk' });
  const proof = async (service, action, token) => { const challenge = await service.challenge({ publicKey, action }, token); return { challengeId: challenge.id, name: '测试平板', signature: sign('sha256', proofBytes(challenge), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }; };
  try { await work({ root, start, register, proof, mail, setClock: value => { clock = Date.parse(value); } }); }
  finally { for (const service of instances) await service.close(); await rm(root, { recursive: true, force: true }); }
}

test('MySQL business snapshots preserve payments, sessions, refunds and device revisions without overwriting', async () => fixture(async x => {
  const service = await x.start(), created = await x.register(service);
  const payment = { provider: 'isolated', eventId: 'paid-event', transactionId: 'annual-order', accountId: created.account.id, plan: 'annual', startsAt: '2027-01-10T00:00:00.000Z', endsAt: '2028-01-10T00:00:00.000Z', paidAt: '2027-01-10T00:00:00.000Z', amountFen: 6900, currency: 'CNY' };
  await service.applyVerifiedPayment(payment);
  const active = await service.activate(await x.proof(service, 'activate', created.session.token), created.session.token);
  const backup = path.join(x.root, 'paid.json');
  await backupLicensingDatabase(testDatabase(path.join(x.root, 'data')), backup);
  const original = await readFile(backup); await assert.rejects(backupLicensingDatabase(testDatabase(path.join(x.root, 'data')), backup), { code: 'EEXIST' }); assert.deepEqual(await readFile(backup), original);
  const restoredDir = path.join(x.root, 'restored'); await restoreLicensingDatabase(backup, testDatabase(restoredDir)); const restored = await x.start(restoredDir);
  assert.equal((await restored.getAccount(created.session.token)).email, created.account.email); assert.equal((await restored.applyVerifiedPayment(payment)).duplicate, true);
  await restored.applyVerifiedRefund({ provider: payment.provider, eventId: 'refund', transactionId: payment.transactionId, amountFen: 6900, currency: 'CNY', refundedAt: payment.paidAt, full: true });
  const revoked = await restored.refresh(await x.proof(restored, 'refresh')); assert.equal(revoked.entitlement.access, 'free'); assert(revoked.revision > active.revision);
  assert.equal((await service.getAccount(created.session.token)).entitlement.access, 'subscription');
  await assert.rejects(restoreLicensingDatabase(backup, testDatabase(restoredDir)), /已有数据/);
}));

test('corrupt snapshots fail before changing target business data', async () => fixture(async x => {
  const service = await x.start(); await x.register(service);
  const backup = path.join(x.root, 'good.json'); await backupLicensingDatabase(testDatabase(path.join(x.root, 'data')), backup);
  const value = JSON.parse(await readFile(backup, 'utf8')); value.tables.accounts[0].email = 'changed@example.test'; await writeFile(backup, JSON.stringify(value));
  await assert.rejects(restoreLicensingDatabase(backup, testDatabase(path.join(x.root, 'empty'))), /完整性/);
}));

test('clock rollback across MySQL restart cannot extend a used trial or expired session', async () => fixture(async x => {
  const service = await x.start(), created = await x.register(service), trial = await service.startTrial(await x.proof(service, 'trial', created.session.token), created.session.token);
  x.setClock('2027-01-18T00:00:00.000Z'); assert.equal((await service.refresh(await x.proof(service, 'refresh'))).entitlement.access, 'free'); await service.close();
  x.setClock('2027-01-11T00:00:00.000Z'); const restarted = await x.start(); await assert.rejects(restarted.getAccount(created.session.token), { status: 401 });
  assert.equal((await restarted.refresh(await x.proof(restarted, 'refresh'))).entitlement.trial.active, false); assert.equal(trial.entitlement.trial.endsAt, '2027-01-17T00:00:00.000Z');
}));

test('unknown MySQL schema is preserved and failed startup releases directory ownership', async () => fixture(async x => {
  const service = await x.start(); await service.close(); const db = await testSql(path.join(x.root, 'data'));
  try { await db.prepare('UPDATE licensing_schema_migrations SET version=99').run(); } finally { await db.close(); }
  await assert.rejects(x.start(), /版本/); await assert.rejects(x.start(), /版本/);
}));

test('closing drains in-flight registration before releasing MySQL and directory ownership', async () => fixture(async x => {
  const service = await x.start(), challenge = await service.requestCode({ email: 'test@example.test', purpose: 'register' });
  const pending = service.register({ challengeId: challenge.challengeId, code: x.mail.at(-1).code, password }), closing = service.close();
  await assert.rejects(x.start(), { code: 'ELAUNCHPADINUSE' }); const created = await pending; await closing;
  const restarted = await x.start(); assert.equal((await restarted.getAccount(created.session.token)).email, 'test@example.test');
}));
