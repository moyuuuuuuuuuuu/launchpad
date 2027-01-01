import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { signLicense } from './fixtures/test-issuer.mjs';
import { verifyLicense, licenseAllowsVersion } from '../license-credentials.mjs';
import { createLicenseStore } from '../license-store.mjs';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKeys = { issuer: keys.publicKey }, at = '2027-01-10T00:00:00.000Z';
const base = { schema: 2, product: 'launchpad-pro', licenseId: 'license-one', subjectId: 'account-one', deviceId: 'device-one', issuedAt: at,
  subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0', leaseUntil: '2027-02-09T00:00:00.000Z', revision: 1, deviceStatus: 'active', changeReason: 'issued' };
const token = (extra = {}) => signLicense({ claims: { ...base, ...extra }, privateKey: keys.privateKey, keyId: 'issuer' });
const verify = (value, time = at) => verifyLicense({ token: value, publicKeys, deviceId: base.deviceId, at: time });
async function temporary(fn) { const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-license-v2-')); try { await fn(dataDir); } finally { await rm(dataDir, { recursive: true, force: true }); } }

test('lp2 limits current subscription access by a lease while permanent fallback survives service unavailability', () => {
  const credential = token(); assert(credential.startsWith('lp2.'));
  assert.equal(verify(credential).access, 'subscription');
  const expiredLease = verify(credential, '2027-03-10T00:00:00.000Z');
  assert.equal(expiredLease.access, 'fallback'); assert.equal(licenseAllowsVersion(expiredLease, '1.0.99'), true); assert.equal(licenseAllowsVersion(expiredLease, '1.1.0'), false);
  assert.equal(licenseAllowsVersion(verify(credential, '2037-01-10T00:00:00.000Z'), '1.0.1'), true);
});

test('signed revocation disables both latest and fallback rights without depending on subscription expiry', () => {
  const verified = verify(token({ revision: 2, deviceStatus: 'revoked', changeReason: 'seat-release' }));
  assert.equal(verified.access, 'revoked'); assert.equal(licenseAllowsVersion(verified, '1.0.0'), false); assert.equal(licenseAllowsVersion(verified, '2.0.0'), false);
});

test('lp2 rejects invalid revisions, unbounded leases and schema/prefix substitution', () => {
  for (const extra of [{ revision: 0 }, { revision: 1.5 }, { deviceStatus: 'unknown' }, { leaseUntil: '2027-02-10T00:00:00.000Z' }, { leaseUntil: at }, { changeReason: 'raw-client-order' }]) assert.throws(() => token(extra));
  const parts = token().split('.'); parts[0] = 'lp1'; assert.throws(() => verify(parts.join('.')), /signature/);
});

test('cache accepts higher signed snapshots, rejects replay and lp1 downgrade, and survives restart', async () => temporary(async dataDir => {
  const options = { dataDir, publicKeys, version: '1.0.0', now: () => at };
  const store = await createLicenseStore(options);
  assert.equal((await store.activate(base.deviceId, token())).canUsePro, true);
  assert.equal((await store.activate(base.deviceId, token({ revision: 2, deviceStatus: 'revoked', changeReason: 'seat-release' }))).canUsePro, false);
  const restarted = await createLicenseStore(options);
  await assert.rejects(restarted.activate(base.deviceId, token()), /修订/);
  const { leaseUntil, revision, deviceStatus, changeReason, ...oldClaims } = { ...base, schema: 1 };
  const legacy = signLicense({ claims: oldClaims, privateKey: keys.privateKey, keyId: 'issuer' });
  await assert.rejects(restarted.activate(base.deviceId, legacy), /旧版授权/);
  assert.equal((await restarted.status(base.deviceId)).deviceStatus, 'revoked');
}));

test('a higher revision carries a complete ledger snapshot, including a refund missed before a later purchase', async () => temporary(async dataDir => {
  const store = await createLicenseStore({ dataDir, publicKeys, version: '1.0.0', now: () => at });
  await store.activate(base.deviceId, token());
  const refunded = token({ revision: 2, changeReason: 'refund', fallbackFeatureVersion: null, subscriptionUntil: null, leaseUntil: null });
  assert.equal((await store.activate(base.deviceId, refunded)).canUsePro, false);
  const later = token({ revision: 3, changeReason: 'purchase', fallbackFeatureVersion: null });
  assert.equal((await store.activate(base.deviceId, later)).canUsePro, true);
  await assert.rejects(store.activate(base.deviceId, token()), /修订/);
}));

test('same-revision refreshes cannot remove fallback or change membership; cross-account migration needs prior revocation', async () => temporary(async dataDir => {
  let time = at;
  const store = await createLicenseStore({ dataDir, publicKeys, version: '1.0.0', now: () => time });
  await store.activate(base.deviceId, token()); time = '2027-01-10T00:01:00.000Z';
  await assert.rejects(store.activate(base.deviceId, token({ issuedAt: time, fallbackFeatureVersion: null, changeReason: 'refresh' })), /永久回退/);
  await assert.rejects(store.activate(base.deviceId, token({ issuedAt: time, deviceStatus: 'revoked' })), /状态冲突/);
  await assert.rejects(store.activate(base.deviceId, token({ issuedAt: time, revision: 2, subjectId: 'account-two' })), /账户/);
  await store.activate(base.deviceId, token({ issuedAt: time, revision: 2, deviceStatus: 'revoked', changeReason: 'seat-release' }));
  assert.equal((await store.activate(base.deviceId, token({ issuedAt: time, revision: 3, subjectId: 'account-two', licenseId: 'license-two', fallbackFeatureVersion: null }))).canUsePro, true);
}));
