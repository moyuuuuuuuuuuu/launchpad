import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createLicensingService } from '../service.mjs';
import { backupLicensingDatabase, restoreLicensingDatabase } from '../operations.mjs';
import { proofBytes } from '../auth-crypto.mjs';
import { verifyLicense } from '../../agent/license-credentials.mjs';

const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), password = 'isolated-database-password-2027';
async function temporary(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'launchpad-licensing-operations-')), instances = [], mail = []; let clock = Date.parse('2027-01-10T00:00:00.000Z');
  const start = async (dataDir = path.join(root, 'data')) => {
    const service = await createLicensingService({ dataDir, privateKey: signing.privateKey, keyId: 'test', authPepper: 'isolated-database-pepper-no-production', issuer: 'isolated-test',
      releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }], now: () => clock, deliverCode: async value => mail.push(value) }); instances.push(service); return service;
  };
  const register = async service => { const challenge = await service.requestCode({ email: 'test@example.test', purpose: 'register' }); return service.register({ challengeId: challenge.challengeId, code: mail.at(-1).code, password }); };
  const device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = device.publicKey.export({ format: 'jwk' });
  const proof = (service, action, token) => { const payload = service.challenge({ publicKey, action }, token); return { challengeId: payload.id, name: '测试平板', signature: sign('sha256', proofBytes(payload), { key: device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }; };
  try { await fn({ root, start, register, proof, mail, setClock: value => { clock = Date.parse(value); }, verify: result => verifyLicense({ token: result.credential, publicKeys: { test: signing.publicKey }, deviceId: result.deviceId, at: new Date(clock).toISOString() }) }); }
  finally { await Promise.all(instances.map(service => service.close())); await rm(root, { recursive: true, force: true }); }
}

test('exclusive backup and new-directory restore preserve paid fallback, refunds, sessions and device revocations', async () => temporary(async x => {
  const service = await x.start(), created = await x.register(service);
  const payment = { provider: 'isolated', eventId: 'paid-event', transactionId: 'annual-order', accountId: created.account.id, plan: 'annual', startsAt: '2027-01-10T00:00:00.000Z', endsAt: '2028-01-10T00:00:00.000Z', paidAt: '2027-01-10T00:00:00.000Z', amountFen: 6900, currency: 'CNY' };
  service.applyVerifiedPayment(payment);
  const activated = service.activate(x.proof(service, 'activate', created.session.token), created.session.token);
  assert.equal(x.verify(activated).claims.fallbackFeatureVersion, '1.0');
  await assert.rejects(backupLicensingDatabase(path.join(x.root, 'data'), path.join(x.root, 'busy.sqlite')), { code: 'ELAUNCHPADINUSE' });
  await service.close();
  const paidBackup = path.join(x.root, 'paid.sqlite'); await backupLicensingDatabase(path.join(x.root, 'data'), paidBackup);
  const original = await readFile(paidBackup); await assert.rejects(backupLicensingDatabase(path.join(x.root, 'data'), paidBackup), { code: 'EEXIST' }); assert.deepEqual(await readFile(paidBackup), original);
  const restoredDir = path.join(x.root, 'restored'); await restoreLicensingDatabase(paidBackup, restoredDir); const restored = await x.start(restoredDir);
  assert.equal(restored.getAccount(created.session.token).seatsUsed, 1); const refreshed = restored.refresh(x.proof(restored, 'refresh')); assert.equal(refreshed.revision, activated.revision); assert.equal(x.verify(refreshed).claims.fallbackFeatureVersion, '1.0');
  assert.equal(restored.applyVerifiedPayment(payment).duplicate, true);
  restored.applyVerifiedRefund({ provider: 'isolated', eventId: 'refund-event', transactionId: 'annual-order', amountFen: 6900, currency: 'CNY', refundedAt: '2027-01-10T00:00:00.000Z', full: true });
  const refunded = restored.refresh(x.proof(restored, 'refresh')); assert(refunded.revision > activated.revision); assert.equal(x.verify(refunded).claims.fallbackFeatureVersion, null);
  restored.releaseDevice(activated.deviceId, created.session.token); await restored.close();
  const refundBackup = path.join(x.root, 'refunded.sqlite'); await backupLicensingDatabase(restoredDir, refundBackup); const finalDir = path.join(x.root, 'final'); await restoreLicensingDatabase(refundBackup, finalDir); const final = await x.start(finalDir);
  assert.equal(x.verify(final.refresh(x.proof(final, 'refresh'))).access, 'revoked'); assert.equal(final.getAccount(created.session.token).entitlement.access, 'free');
  if (process.platform !== 'win32') { assert.equal((await stat(paidBackup)).mode & 0o077, 0); assert.equal((await stat(path.join(finalDir, 'licensing.sqlite'))).mode & 0o077, 0); }
}));

test('restoring rejects existing target directories and invalid backups without touching their contents', async () => temporary(async x => {
  const service = await x.start(); await service.close(); const backup = path.join(x.root, 'good.sqlite'); await backupLicensingDatabase(path.join(x.root, 'data'), backup);
  const existing = path.join(x.root, 'existing'); await mkdir(existing); await writeFile(path.join(existing, 'keep.txt'), 'protected');
  await assert.rejects(restoreLicensingDatabase(backup, existing), { code: 'EEXIST' }); assert.equal(await readFile(path.join(existing, 'keep.txt'), 'utf8'), 'protected');
  const invalid = path.join(x.root, 'invalid.sqlite'); await writeFile(invalid, 'not a database'); const target = path.join(x.root, 'not-created');
  await assert.rejects(restoreLicensingDatabase(invalid, target)); await assert.rejects(stat(target), { code: 'ENOENT' });
}));

test('clock rollback across restart cannot extend a used trial or expired management session', async () => temporary(async x => {
  const service = await x.start(), created = await x.register(service), trial = service.startTrial(x.proof(service, 'trial', created.session.token), created.session.token);
  x.setClock('2027-01-18T00:00:00.000Z'); assert.equal(x.verify(service.refresh(x.proof(service, 'refresh'))).access, 'free'); await service.close();
  x.setClock('2027-01-11T00:00:00.000Z'); const restarted = await x.start(); assert.throws(() => restarted.getAccount(created.session.token), { status: 401 });
  assert.equal(restarted.refresh(x.proof(restarted, 'refresh')).entitlement.trial.active, false); assert.equal(trial.entitlement.trial.endsAt, '2027-01-17T00:00:00.000Z');
}));

test('database schema newer than this service is preserved and its ownership is released after failed startup', async () => temporary(async x => {
  const dir = path.join(x.root, 'future'); await mkdir(dir); const file = path.join(dir, 'licensing.sqlite'), db = new DatabaseSync(file);
  db.exec('CREATE TABLE protected(value TEXT); INSERT INTO protected VALUES(\'keep\'); PRAGMA user_version=99;'); db.close();
  await assert.rejects(x.start(dir), /高于当前/); await assert.rejects(x.start(dir), /高于当前/);
  const checked = new DatabaseSync(file, { readOnly: true }); try { assert.equal(checked.prepare('SELECT value FROM protected').get().value, 'keep'); } finally { checked.close(); }
}));

test('closing waits for an in-flight password hash before releasing database ownership', async () => temporary(async x => {
  const service = await x.start(), challenge = await service.requestCode({ email: 'test@example.test', purpose: 'register' });
  const pending = service.register({ challengeId: challenge.challengeId, code: x.mail.at(-1).code, password }), closing = service.close();
  await assert.rejects(x.start(), { code: 'ELAUNCHPADINUSE' }); const created = await pending; await closing;
  const restarted = await x.start(); assert.equal(restarted.getAccount(created.session.token).email, 'test@example.test');
}));

test('schema-1 backups restore and migrate without changing accounts or inventing device revocations',async()=>temporary(async x=>{
  const service=await x.start(),created=await x.register(service);await service.close();
  const filename=path.join(x.root,'data','licensing.sqlite'),old=new DatabaseSync(filename);
  old.exec('DROP TABLE manual_subscriptions; DROP TABLE payment_notifications; DROP TABLE purchase_orders; DROP TABLE device_revocations; PRAGMA user_version=1; PRAGMA wal_checkpoint(TRUNCATE);');old.close();
  const original=await readFile(filename),backup=path.join(x.root,'old-schema.sqlite');await backupLicensingDatabase(path.dirname(filename),backup);
  assert.deepEqual(await readFile(filename),original,'pre-upgrade backup preserves source schema and bytes');
  const restored=path.join(x.root,'restored-old');await restoreLicensingDatabase(backup,restored);const migrated=await x.start(restored);
  assert.equal(migrated.getAccount(created.session.token).id,created.account.id);
  const checked=new DatabaseSync(path.join(restored,'licensing.sqlite'),{readOnly:true});try{assert.equal(checked.prepare('PRAGMA user_version').get().user_version,5);assert.equal(checked.prepare('SELECT COUNT(*) total FROM device_revocations').get().total,0);assert.equal(checked.prepare('SELECT COUNT(*) total FROM purchase_orders').get().total,0);assert.equal(checked.prepare('SELECT COUNT(*) total FROM payment_notifications').get().total,0);}finally{checked.close();}
}));

test('backup and restore retain signed account-transfer revocations for a device that reconnects later',async()=>temporary(async x=>{
  const service=await x.start(),first=await x.register(service),payment=account=>({provider:'isolated',eventId:account.id,transactionId:account.id,accountId:account.id,plan:'annual',startsAt:'2027-01-10T00:00:00.000Z',endsAt:'2028-01-10T00:00:00.000Z',paidAt:'2027-01-10T00:00:00.000Z',amountFen:6900,currency:'CNY'});
  service.applyVerifiedPayment(payment(first.account));const active=service.activate(x.proof(service,'activate',first.session.token),first.session.token);service.releaseDevice(active.deviceId,first.session.token);
  const code=await service.requestCode({email:'second@example.test',purpose:'register'}),second=await service.register({challengeId:code.challengeId,code:x.mail.at(-1).code,password});service.applyVerifiedPayment(payment(second.account));
  const moved=service.activate(x.proof(service,'activate',second.session.token),second.session.token);assert.equal(moved.priorAccountRevocations.length,1);await service.close();
  const backup=path.join(x.root,'migration.sqlite');await backupLicensingDatabase(path.join(x.root,'data'),backup);const restored=path.join(x.root,'restored-migration');await restoreLicensingDatabase(backup,restored);const after=await x.start(restored);
  const refreshed=after.refresh(x.proof(after,'refresh'));assert.deepEqual(refreshed.priorAccountRevocations,moved.priorAccountRevocations);assert.equal(x.verify(refreshed).claims.subjectId,second.account.id);
}));
