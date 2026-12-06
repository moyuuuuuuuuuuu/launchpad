import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync } from 'node:crypto';
import { createLicenseStore } from '../license-store.mjs';
import { signLicense } from '../license-credentials.mjs';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const claims = { schema: 1, product: 'launchpad-pro', licenseId: 'license-1', subjectId: 'customer-1', deviceId: 'controller-1',
  issuedAt: '2027-01-10T00:00:00.000Z', subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0' };
const issue = extra => signLicense({ claims: { ...claims, ...extra }, privateKey: keys.privateKey, keyId: 'test-only' });
async function temporary(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-license-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const options = dataDir => ({ dataDir, publicKeys: { 'test-only': keys.publicKey }, version: '1.6.0', now: () => claims.issuedAt });

test('without production trust roots the store stays free and does not create a license file', async () => temporary(async dataDir => {
  const store = await createLicenseStore({ ...options(dataDir), publicKeys: {} });
  const status = await store.status('controller-1');
  assert.equal(status.configured, false);
  assert.equal(status.canUsePro, false);
  await assert.rejects(store.activate('controller-1', issue()), /尚未开放/);
  await assert.rejects(stat(path.join(dataDir, 'licenses.json')), { code: 'ENOENT' });
}));

test('signed activation persists privately and the status never exposes the credential', async () => temporary(async dataDir => {
  const store = await createLicenseStore(options(dataDir));
  const token = issue();
  const result = await store.activate('controller-1', token);
  assert.equal(result.canUsePro, true);
  assert(!JSON.stringify(result).includes(token));
  assert.equal((await stat(path.join(dataDir, 'licenses.json'))).mode & 0o777, 0o600);
  const reopened = await createLicenseStore(options(dataDir));
  assert.equal((await reopened.status('controller-1')).canUsePro, true);
  assert.equal((await reopened.status('controller-2')).canUsePro, false);
}));

test('expiry and a restarted clock rollback do not prolong newer-version access', async () => temporary(async dataDir => {
  let now = claims.issuedAt;
  const config = { ...options(dataDir), now: () => now };
  let store = await createLicenseStore(config);
  await store.activate('controller-1', issue());
  now = claims.subscriptionUntil;
  const expired = await store.status('controller-1');
  assert.equal(expired.access, 'fallback');
  assert.equal(expired.canUsePro, false);
  now = claims.issuedAt;
  store = await createLicenseStore(config);
  assert.equal((await store.status('controller-1')).canUsePro, false);
  const fallbackBuild = await createLicenseStore({ ...config, version: '1.0.9' });
  assert.equal((await fallbackBuild.status('controller-1')).canUsePro, true);
}));

test('a Beta build accepts an active signed subscription without treating Beta as a fallback release', async () => temporary(async dataDir => {
  const store = await createLicenseStore({ ...options(dataDir), version: '0.4.6-beta.1' });
  const result = await store.activate('controller-1', issue());
  assert.equal(result.access, 'subscription');
  assert.equal(result.canUsePro, true);
  const expired=await createLicenseStore({...options(dataDir),version:'0.4.6-beta.1',now:()=> '2028-01-10T00:00:00.000Z'});assert.equal((await expired.status('controller-1')).canUsePro,false);
}));

test('malformed storage remains untouched and fails closed for paid rights', async () => temporary(async dataDir => {
  const filename = path.join(dataDir, 'licenses.json');
  await writeFile(filename, '{broken', 'utf8');
  const store = await createLicenseStore(options(dataDir));
  const status = await store.status('controller-1');
  assert.equal(status.canUsePro, false);
  assert.match(status.error, /原文件已保留/);
  await assert.rejects(store.activate('controller-1', issue()), /原文件已保留/);
  assert.equal(await readFile(filename, 'utf8'), '{broken');
}));

test('concurrent activations serialize without dropping either controller', async () => temporary(async dataDir => {
  const store = await createLicenseStore(options(dataDir));
  await Promise.all([store.activate('controller-1', issue()), store.activate('controller-2', issue({ deviceId: 'controller-2' }))]);
  const saved = JSON.parse(await readFile(path.join(dataDir, 'licenses.json'), 'utf8'));
  assert.equal(saved.devices.length, 2);
}));

test('older credentials and losing an earned fallback are rejected without changing saved rights', async () => temporary(async dataDir => {
  const store = await createLicenseStore({ ...options(dataDir), now: () => '2027-02-01T00:00:00.000Z' });
  const token = issue({ issuedAt: '2027-01-20T00:00:00.000Z' });
  await store.activate('controller-1', token);
  await assert.rejects(store.activate('controller-1', issue()), /早于/);
  await assert.rejects(store.activate('controller-1', issue({ issuedAt: '2027-01-21T00:00:00.000Z', fallbackFeatureVersion: null })), /回退权/);
  const saved = JSON.parse(await readFile(path.join(dataDir, 'licenses.json'), 'utf8'));
  assert.equal(saved.devices[0].token, token);
}));

test('invalid signature and mismatched device cannot create an activation record', async () => temporary(async dataDir => {
  const store = await createLicenseStore(options(dataDir));
  await assert.rejects(store.activate('controller-2', issue()), /different device/);
  await assert.rejects(store.activate('controller-1', 'not-a-license'));
  await assert.rejects(stat(path.join(dataDir, 'licenses.json')), { code: 'ENOENT' });
}));
