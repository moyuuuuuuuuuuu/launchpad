import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { createLicensingService } from '../service.mjs';
import { proofBytes, deviceId } from '../auth-crypto.mjs';
import { verifyLicense, licenseAllowsVersion } from '../../agent/license-credentials.mjs';
import { createLicenseStore } from '../../agent/license-store.mjs';
import { addCalendarMonths } from '../../agent/subscription-policy.mjs';

const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKeys = { test: signing.publicKey }, initial = Date.parse('2027-01-10T00:00:00.000Z');
const password = 'correct-horse-isolated-2027', id = () => randomBytes(16).toString('hex');
const releases = [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }, { version: '1.1.0', channel: 'stable', releasedAt: '2027-02-01T00:00:00.000Z' }];
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-licensing-core-')), instances = [], mail = []; let clock = initial, service;
  const start = async extra => {
    if (service) await service.close();
    service = await createLicensingService({ database: testDatabase(dataDir), dataDir, privateKey: signing.privateKey, keyId: 'test', authPepper: 'isolated-auth-secret-not-production', issuer: 'isolated-service',
      releases, now: () => clock, deliverCode: async value => mail.push(value), ...extra }); instances.push(service); return service;
  };
  const register = async (email = id() + '@example.test') => {
    const challenge = await service.requestCode({ email, purpose: 'register' });
    return (await service.register({ challengeId: challenge.challengeId, code: mail.at(-1).code, password }));
  };
  const device = () => {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = keys.publicKey.export({ format: 'jwk' });
    return { keys, publicKey, id: deviceId(publicKey),
      async proof(action, token, extra = {}) { const challenge = (await service.challenge({ action, publicKey }, token)); return { challengeId: challenge.id,
        signature: sign('sha256', proofBytes({ ...challenge, ...extra }), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'), name: '测试平板' }; },
    };
  };
  const verify = result => verifyLicense({ token: result.credential, publicKeys, deviceId: result.deviceId, at: new Date(clock).toISOString() });
  const payment = (account, extra = {}) => ({ provider: 'isolated-channel', eventId: id(), transactionId: id(), accountId: account.id, plan: 'annual', startsAt: new Date(clock).toISOString(),
    endsAt: addCalendarMonths(new Date(clock).toISOString(), 12), paidAt: new Date(clock).toISOString(), amountFen: 6900, currency: 'CNY', ...extra });
  try { await start(); await fn({ start, register, device, verify, payment, mail, dataDir, get service() { return service; }, clock: () => clock, setClock: value => { clock = typeof value === 'number' ? value : Date.parse(value); } }); }
  finally { await Promise.all((await Promise.all(instances.map(async value => (await value.close()))))); await rm(dataDir, { recursive: true, force: true }); }
}

test('account export isolates owners and includes subscriptions and released seats without secrets or operator notes',async()=>(await temporary(async x=>{
 const a=await x.register(),b=await x.register(),device=x.device();
 (await x.service.grantManualSubscription({email:a.account.email,requestId:'account-export-manual-test-01',plan:'monthly',countsForFallback:false,operator:'INTERNAL-OPERATOR-SECRET',reason:'INTERNAL-REASON-SECRET'}));
 const active=(await x.service.activate(await device.proof('activate',a.session.token),a.session.token));(await x.service.releaseDevice(active.deviceId,a.session.token));
 (await x.service.applyVerifiedPayment(x.payment(b.account)));
 const result=(await x.service.exportAccount(a.session.token)),text=JSON.stringify(result);
 assert.equal(result.type,'launchpad-account-export');assert.equal(result.account.email,a.account.email);assert.equal(result.manualSubscriptions.length,1);assert.equal(result.manualSubscriptions[0].countsForFallback,false);assert.equal(result.paidPeriods.length,0);assert.equal(result.devices[0].state,'released');assert(result.activity.some(row=>row.action==='seat-release'));assert.equal(result.sessions.length,1);
 for(const secret of [password,a.session.token,a.recoveryKey,b.account.email,'password_hash','recovery_hash','public_key','INTERNAL-OPERATOR-SECRET','INTERNAL-REASON-SECRET',active.credential])assert(!text.includes(secret),secret);
 const own=(await x.service.exportAccount(b.session.token));assert.equal(own.paidPeriods.length,1);assert.equal(own.manualSubscriptions.length,0);assert(!JSON.stringify(own).includes(a.account.email));
 (await assert.rejects(async ()=>(await x.service.exportAccount('invalid')),{status:401}));(await x.service.setAccountState(a.account.id,'disabled'));(await assert.rejects(async ()=>(await x.service.exportAccount(a.session.token)),{status:401}));
})));
test('account export is rate limited and refuses oversized history without returning a truncated file',async()=>(await temporary(async x=>{
 const a=await x.register();for(let n=0;n<3;n++)(await x.service.exportAccount(a.session.token));(await assert.rejects(async ()=>(await x.service.exportAccount(a.session.token)),{status:429}));
 const b=await x.register();const db=(await testSql(path.dirname(path.join(x.dataDir,'licensing.sqlite'))));try{(await db.exec('BEGIN'));const insert=db.prepare('INSERT INTO audit VALUES(?,?,?,?,?)');for(let n=0;n<2001;n++)(await insert.run('export-limit-'+n,b.account.id,'fixture',null,x.clock()));(await db.exec('COMMIT'));}finally{(await db.close());}
 (await assert.rejects(async ()=>(await x.service.exportAccount(b.session.token)),{status:413}));assert.equal((await x.service.getAccount(b.session.token)).email,b.account.email);
})));

test('email verification creates an account, hashes secrets and returns a one-time recovery key', async () => (await temporary(async x => {
  const created = await x.register('User@Example.test');
  assert.equal(created.account.email, 'user@example.test'); assert.equal(created.account.seatLimit, 3); assert.equal(created.account.seatsUsed, 0);
  assert.match(created.recoveryKey, /^[A-Za-z0-9_-]{43}$/);
  assert(!JSON.stringify((await x.service.getAccount(created.session.token))).includes(created.recoveryKey));
  const db = (await testSql(path.dirname(path.join(x.dataDir, 'licensing.sqlite'))));
  try {
    const row = (await db.prepare('SELECT password_hash,recovery_hash FROM accounts').get());
    assert(row.password_hash.startsWith('scrypt$32768$8$1$')); assert(!row.password_hash.includes(password)); assert.notEqual(row.recovery_hash, created.recoveryKey);
    assert.notEqual((await db.prepare('SELECT hash FROM sessions').get()).hash, created.session.token);
    assert.notEqual((await db.prepare('SELECT digest FROM verification').get()).digest, x.mail[0].code);
  } finally { (await db.close()); }
})));

test('OTP failures persist their attempt limit, expire, and cannot be replayed', async () => (await temporary(async x => {
  const challenge = await x.service.requestCode({ email: 'one@example.test', purpose: 'register' }), code = x.mail.at(-1).code;
  for (let i = 0; i < 5; i++) await assert.rejects(x.service.register({ challengeId: challenge.challengeId, code: '000000', password }), { status: 403 });
  await assert.rejects(x.service.register({ challengeId: challenge.challengeId, code, password }), { status: 403 });
  x.setClock(x.clock() + 60001);
  const second = await x.service.requestCode({ email: 'one@example.test', purpose: 'register' }), nextCode = x.mail.at(-1).code;
  await x.service.register({ challengeId: second.challengeId, code: nextCode, password });
  await assert.rejects(x.service.register({ challengeId: second.challengeId, code: nextCode, password }), { status: 403 });
})));

test('unconfigured or failed email delivery never returns a pretend verification code', async () => (await temporary(async x => {
  await x.start({ deliverCode: undefined });
  await assert.rejects(x.service.requestCode({ email: 'unavailable@example.test', purpose: 'register' }), { status: 503 });
  await x.start({ deliverCode: async () => { throw new Error('SMTP unavailable'); } });
  await assert.rejects(x.service.requestCode({ email: 'unavailable@example.test', purpose: 'register' }), { status: 503 });
  assert.equal(x.mail.length, 0);
})));

test('password recovery rotates recovery keys and invalidates prior sessions without losing account rights', async () => (await temporary(async x => {
  const created = await x.register();
  const login = await x.service.login({ email: created.account.email, password });
  const recovered = await x.service.recover({ email: created.account.email, recoveryKey: created.recoveryKey, password: 'new-isolated-password-2027' });
  assert.notEqual(recovered.recoveryKey, created.recoveryKey);
  (await assert.rejects(async () => (await x.service.getAccount(created.session.token)), { status: 401 })); (await assert.rejects(async () => (await x.service.getAccount(login.session.token)), { status: 401 }));
  await assert.rejects(x.service.login({ email: created.account.email, password }), { status: 401 });
  assert.equal((await x.service.login({ email: created.account.email, password: 'new-isolated-password-2027' })).account.id, created.account.id);
  await assert.rejects(x.service.recover({ email: created.account.email, recoveryKey: created.recoveryKey, password }), { status: 403 });
})));

test('email recovery rejects an expired code, consumes the replacement once and invalidates old sessions', async () => (await temporary(async x => {
  const created = await x.register(), token = created.session.token;
  x.setClock(x.clock() + 60001); // Registration and recovery share the mailbox send limit.
  const expired = await x.service.requestCode({ email: created.account.email, purpose: 'recover' }), oldCode = x.mail.at(-1).code;
  x.setClock(x.clock() + 600001);
  await assert.rejects(x.service.recover({ challengeId: expired.challengeId, code: oldCode, password: 'replacement-isolated-password-2027' }), { status: 403 });
  assert.equal((await x.service.getAccount(token)).id, created.account.id);
  const next = await x.service.requestCode({ email: created.account.email, purpose: 'recover' }), code = x.mail.at(-1).code;
  const restored = await x.service.recover({ challengeId: next.challengeId, code, password: 'replacement-isolated-password-2027' });
  assert.equal(restored.account.id, created.account.id); assert.notEqual(restored.recoveryKey, created.recoveryKey);
  (await assert.rejects(async () => (await x.service.getAccount(token)), { status: 401 }));
  await assert.rejects(x.service.recover({ challengeId: next.challengeId, code, password }), { status: 403 });
  assert.equal((await x.service.login({ email: created.account.email, password: 'replacement-isolated-password-2027' })).account.id, created.account.id);
})));

test('no formal Pro release means trial cannot consume an account trial or occupy a seat', async () => (await temporary(async x => {
  await x.start({ releases: [] }); const created = await x.register(), device = x.device();
  const proof = await device.proof('trial', created.session.token);
  (await assert.rejects(async () => (await x.service.startTrial(proof, created.session.token)), { status: 503 }));
  const account = (await x.service.getAccount(created.session.token)); assert.equal(account.seatsUsed, 0); assert.equal(account.entitlement.trial.endsAt, null);
  await x.start(); const started = (await x.service.startTrial(await device.proof('trial', created.session.token), created.session.token));
  assert.equal(x.verify(started).access, 'trial');
})));

test('a proof-bound 7-day trial starts only explicitly and does not extend on repeated activation', async () => (await temporary(async x => {
  const account = await x.register(), device = x.device();
  assert.equal((await x.service.getAccount(account.session.token)).entitlement.access, 'free');
  const firstProof = await device.proof('trial', account.session.token), first = (await x.service.startTrial(firstProof, account.session.token));
  assert.equal(x.verify(first).access, 'trial'); assert.equal(first.entitlement.trial.endsAt, '2027-01-17T00:00:00.000Z');
  (await assert.rejects(async () => (await x.service.startTrial(firstProof, account.session.token)), { status: 403 }));
  x.setClock(x.clock() + 86400000);
  const again = (await x.service.startTrial(await device.proof('trial', account.session.token), account.session.token));
  assert.equal(again.entitlement.trial.endsAt, first.entitlement.trial.endsAt);
  x.setClock('2027-01-18T00:00:00.000Z');
  (await assert.rejects(async () => (await x.service.startTrial({ challengeId: 'expired' }, account.session.token)), { status: 403 }));
  const refresh = (await x.service.refresh(await device.proof('refresh')));
  assert.equal(x.verify(refresh).access, 'free');
})));

test('trial reuse on another account is refused for an already used device key', async () => (await temporary(async x => {
  const first = await x.register(), second = await x.register(), device = x.device();
  (await x.service.startTrial(await device.proof('trial', first.session.token), first.session.token)); (await x.service.releaseDevice(device.id, first.session.token));
  const proof = await device.proof('trial', second.session.token);
  (await assert.rejects(async () => (await x.service.startTrial(proof, second.session.token)), { status: 409 }));
  assert.equal((await x.service.getAccount(second.session.token)).entitlement.access, 'free');
})));

test('3-seat limit is transactional and releasing a seat produces a signed revocation before a new device can activate', async () => (await temporary(async x => {
  const account = await x.register(), devices = Array.from({ length: 4 }, () => x.device());
  (await x.service.startTrial(await devices[0].proof('trial', account.session.token), account.session.token));
  const proofs = await Promise.all((await Promise.all(devices.slice(1).map(async device => (await device.proof('activate', account.session.token))))));
  const results = await Promise.allSettled(proofs.map(proof => Promise.resolve().then(async () => (await x.service.activate(proof, account.session.token)))));
  assert.equal(results.filter(value => value.status === 'fulfilled').length, 2); assert.equal(results.filter(value => value.status === 'rejected').length, 1);
  assert.equal((await x.service.getAccount(account.session.token)).seatsUsed, 3);
  const released = (await x.service.releaseDevice(devices[0].id, account.session.token)); assert.equal(x.verify(released).access, 'revoked');
  const failed = results.findIndex(value => value.status === 'rejected') + 1;
  (await x.service.activate(await devices[failed].proof('activate', account.session.token), account.session.token));
  assert.equal((await x.service.getAccount(account.session.token)).seatsUsed, 3);
})));

test('account devices show all active seats and at most twenty released records without deleting historical bindings',async()=>(await temporary(async x=>{
  const account=await x.register();(await x.service.applyVerifiedPayment(x.payment(account.account)));
  const oldest=x.device();
  for(let index=0;index<25;index++){const device=index===0?oldest:x.device();(await x.service.activate(await device.proof('activate',account.session.token),account.session.token));(await x.service.releaseDevice(device.id,account.session.token));x.setClock(x.clock()+1);}
  for(let index=0;index<3;index++){const device=x.device();(await x.service.activate(await device.proof('activate',account.session.token),account.session.token));}
  const view=(await x.service.getAccount(account.session.token));assert.equal(view.seatsUsed,3);assert.equal(view.devices.filter(value=>value.state==='released').length,20);assert.equal(view.devices.length,23);
  assert.equal(x.verify((await x.service.refresh(await oldest.proof('refresh')))).access,'revoked');
})));

test('device proof purpose, account, signature and single-use challenge are enforced', async () => (await temporary(async x => {
  const first = await x.register(), other = await x.register(), device = x.device();
  const wrongOrigin = await device.proof('trial', first.session.token, { issuer: 'another-service' });
  (await assert.rejects(async () => (await x.service.startTrial(wrongOrigin, first.session.token)), { status: 403 }));
  const proof = await device.proof('trial', first.session.token);
  (await assert.rejects(async () => (await x.service.startTrial(proof, other.session.token)), { status: 403 }));
  (await assert.rejects(async () => (await x.service.activate(proof, first.session.token)), { status: 403 }));
  (await x.service.startTrial(proof, first.session.token));
  (await assert.rejects(async () => (await x.service.startTrial(proof, first.session.token)), { status: 403 }));
})));

test('annual paid ledger immediately grants fallback, bounded lease and duplicate events never extend or multiply it', async () => (await temporary(async x => {
  const account = await x.register(), payment = x.payment(account.account), device = x.device();
  assert.equal((await x.service.applyVerifiedPayment(payment)).recorded, true);
  const issued = (await x.service.activate(await device.proof('activate', account.session.token), account.session.token)), verified = x.verify(issued);
  assert.equal(verified.claims.fallbackFeatureVersion, '1.0'); assert.equal(verified.claims.leaseUntil, '2027-02-09T00:00:00.000Z');
  assert.equal((await x.service.applyVerifiedPayment(payment)).duplicate, true);
  assert.equal((await x.service.applyVerifiedPayment({ ...payment, eventId: id() })).duplicate, true);
  (await assert.rejects(async () => (await x.service.applyVerifiedPayment({ ...payment, amountFen: 4900 })), { status: 409 }));
  assert.equal((await x.service.refresh(await device.proof('refresh'))).revision, issued.revision);
})));

test('twelve paid monthly periods qualify; trial, duplicate coverage and refunded terms do not count as extra months', async () => (await temporary(async x => {
  const account = await x.register(), device = x.device();
  for (let month = 0; month < 12; month++) {
    const start = addCalendarMonths('2027-01-10T00:00:00.000Z', month); x.setClock(start);
    (await x.service.applyVerifiedPayment(x.payment(account.account, { plan: 'monthly', startsAt: start, paidAt: start, endsAt: addCalendarMonths(start, 1), amountFen: 900 })));
  }
  // A fresh login is needed because management sessions deliberately expire after seven days.
  const login = await x.service.login({ email: account.account.email, password });
  const active = (await x.service.activate(await device.proof('activate', login.session.token), login.session.token));
  assert.equal(x.verify(active).claims.fallbackFeatureVersion, '1.0');
  x.setClock('2028-01-10T00:00:00.000Z');
  (await x.service.applyVerifiedPayment(x.payment(account.account, { plan: 'monthly', endsAt: '2028-02-10T00:00:00.000Z', amountFen: 900 })));
  assert.equal(x.verify((await x.service.refresh(await device.proof('refresh')))).claims.fallbackFeatureVersion, '1.1');
})));

test('full refund downgrades a higher signed revision and old cached paid credentials cannot restore refunded fallback', async () => (await temporary(async x => {
  const account = await x.register(), payment = x.payment(account.account), device = x.device(); (await x.service.applyVerifiedPayment(payment));
  const paid = (await x.service.activate(await device.proof('activate', account.session.token), account.session.token));
  const clientDir = path.join(x.dataDir, 'client'); await mkdir(clientDir);
  const client = await createLicenseStore({ dataDir: clientDir, publicKeys, version: '1.0.0', now: () => new Date(x.clock()).toISOString() });
  await client.activate(device.id, paid.credential);
  (await x.service.applyVerifiedRefund({ provider: payment.provider, eventId: id(), transactionId: payment.transactionId, amountFen: 6900, currency: 'CNY', full: true, refundedAt: new Date(x.clock()).toISOString() }));
  const refunded = (await x.service.refresh(await device.proof('refresh')));
  assert.equal(x.verify(refunded).claims.fallbackFeatureVersion, null); assert.equal((await client.activate(device.id, refunded.credential)).canUsePro, false);
  await assert.rejects(client.activate(device.id, paid.credential), /修订/);
})));

test('a refund arriving before its payment is retained and prevents delayed payment notification from unlocking Pro', async () => (await temporary(async x => {
  const account = await x.register(), payment = x.payment(account.account);
  const refund = { provider: payment.provider, eventId: id(), transactionId: payment.transactionId, amountFen: 6900, currency: 'CNY', full: true, refundedAt: new Date(x.clock()).toISOString() };
  assert.equal((await x.service.applyVerifiedRefund(refund)).waitingForPayment, true);
  assert.equal((await x.service.applyVerifiedPayment(payment)).refunded, true);
  assert.equal((await x.service.getAccount(account.session.token)).entitlement.access, 'free');
  assert.equal((await x.service.applyVerifiedRefund(refund)).duplicate, true);
  (await assert.rejects(async () => (await x.service.applyVerifiedRefund({ ...refund, eventId: id(), full: false, amountFen: 100 })), { status: 409 }));
})));

test('released-device refresh, cross-account transfer and global trial markers survive a database restart', async () => (await temporary(async x => {
  const first = await x.register(), second = await x.register(), device = x.device();
  (await x.service.applyVerifiedPayment(x.payment(first.account))); (await x.service.applyVerifiedPayment(x.payment(second.account)));
  (await x.service.activate(await device.proof('activate', first.session.token), first.session.token));
  (await assert.rejects(async () => (await x.service.releaseDevice(device.id, second.session.token)), { status: 404 }));
  const released = (await x.service.releaseDevice(device.id, first.session.token)); assert.equal(x.verify(released).access, 'revoked');
  await x.start(); assert.equal(x.verify((await x.service.refresh(await device.proof('refresh')))).access, 'revoked');
  const moved = (await x.service.activate(await device.proof('activate', second.session.token), second.session.token));
  assert(moved.priorAccountRevocation); assert(moved.revision > released.revision); assert.equal(x.verify(moved).claims.subjectId, second.account.id);
  assert.equal((await x.service.getAccount(first.session.token)).seatsUsed, 0); assert.equal((await x.service.getAccount(second.session.token)).seatsUsed, 1);
})));

test('offline subscription lease expiry leaves earned fallback valid, and a later proof refresh restores latest rights during paid coverage', async () => (await temporary(async x => {
  const account = await x.register(), device = x.device(); (await x.service.applyVerifiedPayment(x.payment(account.account)));
  const issued = (await x.service.activate(await device.proof('activate', account.session.token), account.session.token));
  x.setClock('2027-03-10T00:00:00.000Z'); const offline = x.verify(issued);
  assert.equal(offline.access, 'fallback'); assert.equal(licenseAllowsVersion(offline, '1.0.1'), true); assert.equal(licenseAllowsVersion(offline, '1.1.0'), false);
  assert.equal(x.verify((await x.service.refresh(await device.proof('refresh')))).access, 'subscription');
  x.setClock('2029-01-10T00:00:00.000Z'); assert.equal(x.verify((await x.service.refresh(await device.proof('refresh')))).access, 'fallback');
})));

test('account disable/re-enable emits monotonic revocations and management sessions are invalidated', async () => (await temporary(async x => {
  const account = await x.register(), device = x.device(); (await x.service.startTrial(await device.proof('trial', account.session.token), account.session.token));
  (await x.service.setAccountState(account.account.id, 'disabled'));
  (await assert.rejects(async () => (await x.service.getAccount(account.session.token)), { status: 401 }));
  const stopped = (await x.service.refresh(await device.proof('refresh'))); assert.equal(x.verify(stopped).access, 'revoked');
  (await x.service.setAccountState(account.account.id, 'active')); const active = (await x.service.refresh(await device.proof('refresh'))); assert(active.revision > stopped.revision); assert.equal(x.verify(active).access, 'trial');
})));
