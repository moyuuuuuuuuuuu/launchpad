import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { signLicense } from './fixtures/test-issuer.mjs';
import { verifyLicense, licenseAllowsVersion } from '../license-credentials.mjs';

// Ephemeral test keys only; never save them to source or use them in production.
const issuer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const otherIssuer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const at = '2027-01-10T00:00:00.000Z';
const claims = { schema: 1, product: 'launchpad-pro', licenseId: 'license-1', subjectId: 'customer-1', deviceId: 'controller-1',
  issuedAt: at, subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0' };
const issue = extra => signLicense({ claims: { ...claims, ...extra }, privateKey: issuer.privateKey, keyId: 'issuer-1' });
const check = (token, extra = {}) => verifyLicense({ token, publicKeys: { 'issuer-1': issuer.publicKey }, deviceId: 'controller-1', at, ...extra });

test('a valid signature grants a device-bound subscription and includes a separate fallback', () => {
  const result = check(issue());
  assert.equal(result.access, 'subscription');
  assert.equal(result.claims.fallbackFeatureVersion, '1.0');
  assert.equal(licenseAllowsVersion(result, '2.0.0'), true);
  assert(Object.isFrozen(result) && Object.isFrozen(result.claims));
});

test('subscription expiry preserves the permanent branch and later patch rights', () => {
  const result = check(issue(), { at: '2028-01-10T00:00:00.000Z' });
  assert.equal(result.access, 'fallback');
  assert.equal(licenseAllowsVersion(result, '1.0.9'), true);
  assert.equal(licenseAllowsVersion(result, '0.9.0'), true);
  assert.equal(licenseAllowsVersion(result, '1.1.0'), false);
});

test('short monthly coverage expires without a permanent license', () => {
  const token = issue({ subscriptionUntil: '2027-02-10T00:00:00.000Z', fallbackFeatureVersion: null });
  const result = check(token, { at: '2027-02-10T00:00:00.000Z' });
  assert.equal(result.access, 'free');
  assert.equal(licenseAllowsVersion(result, '1.0.0'), false);
});

test('a trial credential has a distinct expiry and no implicit fallback', () => {
  const token = issue({ subscriptionUntil: null, trialUntil: '2027-01-17T00:00:00.000Z', fallbackFeatureVersion: null });
  assert.equal(check(token).access, 'trial');
  assert.equal(check(token, { at: '2027-01-17T00:00:00.000Z' }).access, 'free');
});

test('editing a payload or signature cannot extend the subscription', () => {
  const token = issue();
  const edited = token.split('.');
  const content = JSON.parse(Buffer.from(edited[2], 'base64url'));
  content.subscriptionUntil = '2099-01-10T00:00:00.000Z';
  edited[2] = Buffer.from(JSON.stringify(content)).toString('base64url');
  assert.throws(() => check(edited.join('.')), /signature/);
  const signature = token.split('.');
  const bytes = Buffer.from(signature[3], 'base64url');
  bytes[0] ^= 1;
  signature[3] = bytes.toString('base64url');
  assert.throws(() => check(signature.join('.')), /signature/);
});

test('another issuer, unknown key ID and another device cannot activate a license', () => {
  const token = issue();
  assert.throws(() => check(token, { publicKeys: { 'issuer-1': otherIssuer.publicKey } }), /signature/);
  assert.throws(() => check(token, { publicKeys: {} }), /Unknown/);
  assert.throws(() => check(token, { deviceId: 'controller-2' }), /different device/);
});

test('trust roots are explicit and support key rotation', () => {
  const token = signLicense({ claims, privateKey: otherIssuer.privateKey, keyId: 'issuer-2' });
  const result = check(token, { publicKeys: { 'issuer-1': issuer.publicKey, 'issuer-2': otherIssuer.publicKey } });
  assert.equal(result.keyId, 'issuer-2');
  assert.throws(() => check(token, { publicKeys: { 'issuer-1': issuer.publicKey } }), /Unknown/);
});

test('wrong products, unsupported schemas and additional claims are rejected before issuing', () => {
  for (const extra of [{ product: 'other-app' }, { schema: 2 }, { admin: true }, { deviceId: '../device' },
    { issuedAt: '2027-02-30T00:00:00.000Z' }, { fallbackFeatureVersion: '1.0.0' }]) {
    assert.throws(() => issue(extra), /Invalid/);
  }
});

test('malformed, padded and oversized tokens are rejected', () => {
  for (const token of ['', 'lp1', issue() + '=', 'x'.repeat(16385), null]) {
    assert.throws(() => check(token));
  }
  assert.throws(() => check(issue(), { at: '2027-01-09T23:59:59.999Z' }), /issued after/);
});

test('fallback versions compare numerically and never grant pre-release versions', () => {
  const result = check(issue({ subscriptionUntil: null, fallbackFeatureVersion: '1.10' }));
  assert.equal(licenseAllowsVersion(result, '1.9.2'), true);
  assert.equal(licenseAllowsVersion(result, '1.11.0'), false);
  assert.equal(licenseAllowsVersion(result, '1.10.0-beta.1'), false);
  assert.throws(() => licenseAllowsVersion(result, '01.10.0'), /Invalid/);
});

test('the verifier requires P-256 keys and explicit UTC time', () => {
  const incompatible = generateKeyPairSync('ed25519');
  assert.throws(() => signLicense({ claims, keyId: 'bad', privateKey: incompatible.privateKey }), /P-256/);
  assert.throws(() => check(issue(), { at: '2027-01-10' }), /Invalid/);
});

test('plain or serialized client objects cannot impersonate a verified result', () => {
  assert.throws(() => licenseAllowsVersion({ subscriptionActive: true, claims }, '1.0.0'), /verified license/);
  assert.throws(() => licenseAllowsVersion(JSON.parse(JSON.stringify(check(issue()))), '1.0.0'), /verified license/);
});
