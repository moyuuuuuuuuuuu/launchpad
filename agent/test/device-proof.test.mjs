import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLicenseActivationProof, deviceId, proofBytes } from '../device-proof.mjs';
import { createAgent } from '../server.mjs';
import { signLicense } from '../license-credentials.mjs';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), issuer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicKey = keys.publicKey.export({ format: 'jwk' }), id = deviceId(publicKey), at = '2027-01-10T00:00:00.000Z';
const signature = payload => sign('sha256', proofBytes(payload), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const claims = { schema: 2, product: 'launchpad-pro', licenseId: 'license_account-one', subjectId: 'account-one', deviceId: id, issuedAt: at,
  subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0', leaseUntil: '2027-02-09T00:00:00.000Z', revision: 1, deviceStatus: 'active', changeReason: 'issued' };
const credential = (extra = {}) => signLicense({ claims: { ...claims, ...extra }, privateKey: issuer.privateKey, keyId: 'test' });

test('activation proof binds exact credential bundle, pairing, computer and public key, then consumes once', () => {
  const proofs = createLicenseActivationProof({ hostId: 'a'.repeat(24) }), token = credential(), input = { publicKey, credential: token };
  const challenge = proofs.create('owner', input), supplied = { controllerId: id, credential: token, challengeId: challenge.id, signature: signature(challenge) };
  assert.equal(challenge.issuer, 'a'.repeat(24)); assert.equal(challenge.pairingId, 'owner');
  assert.throws(() => proofs.consume('another', supplied), { status: 403 });
  assert.throws(() => proofs.consume('owner', { ...supplied, credential: credential({ revision: 2 }) }), { status: 403 });
  assert.throws(() => proofs.consume('owner', { ...supplied, priorAccountRevocation: 'changed' }), { status: 403 });
  assert.throws(() => proofs.consume('owner', { ...supplied, signature: signature({ ...challenge, issuer: 'b'.repeat(24) }) }), { status: 403 });
  assert.equal(proofs.consume('owner', supplied), id); assert.throws(() => proofs.consume('owner', supplied), { status: 403 });
});

test('activation proof expires, bounds outstanding requests and drops a revoked pairing', () => {
  let clock = Date.now(); const proofs = createLicenseActivationProof({ hostId: 'pc', now: () => clock }), input = { publicKey, credential: 'fixture' };
  const challenges = Array.from({ length: 4 }, () => proofs.create('owner', input)); assert.throws(() => proofs.create('owner', input), { status: 429 });
  clock += 300001; assert.throws(() => proofs.consume('owner', { challengeId: challenges[0].id }), { status: 403 });
  const fresh = proofs.create('owner', input); proofs.revoke('owner'); assert.throws(() => proofs.consume('owner', { challengeId: fresh.id }), { status: 403 });
});

async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-device-proof-')); let agent;
  const start = async () => {
    await agent?.close(); agent = await createAgent({ dataDir, discovery: false, pairCode: '123456', licensePublicKeys: { test: issuer.publicKey }, licenseVersion: '1.1.0', licenseNow: () => at,
      platform: { system: { name: 'Isolated PC', os: 'windows' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) } });
    await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
    return async (route, input, token, method = input === undefined ? 'GET' : 'POST') => {
      const result = await fetch('http://127.0.0.1:' + agent.server.address().port + '/api/' + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: input === undefined ? undefined : JSON.stringify(input) });
      return { status: result.status, value: await result.json() };
    };
  };
  try { await fn(start); } finally { await agent?.close(); await rm(dataDir, { recursive: true, force: true }); }
}
async function restore(request, token, value, priorAccountRevocation) {
  const challenge = await request('license/challenge', { publicKey, credential: value, ...(priorAccountRevocation ? { priorAccountRevocation } : {}) }, token); assert.equal(challenge.status, 200);
  const input = { controllerId: id, credential: value, challengeId: challenge.value.id, signature: signature(challenge.value), ...(priorAccountRevocation ? { priorAccountRevocation } : {}) };
  return { input, result: await request('license', input, token) };
}

test('lp2 restore requires private-key proof; copied request and mismatched credential do not activate another paired client', async () => temporary(async start => {
  const request = await start(), first = (await request('pair', { code: '123456' })).value, other = (await request('pair', { code: '123456' })).value, value = credential();
  assert.equal((await request('license/challenge', { publicKey, credential: value })).status, 401);
  assert.equal((await request('license', { controllerId: id, credential: value }, first.token)).status, 403);
  const { input, result } = await restore(request, first.token, value); assert.equal(result.status, 200); assert.equal(result.value.canUsePro, true);
  assert.equal((await request('license', input, first.token)).status, 403); assert.equal((await request('license', input, other.token)).status, 403);
  assert.equal((await request('license', undefined, other.token)).value.controllerId, null);
  const challenge = (await request('license/challenge', { publicKey, credential: value }, other.token)).value;
  const wrong = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  assert.equal((await request('license', { ...input, challengeId: challenge.id, signature: sign('sha256', proofBytes(challenge), { key: wrong.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') }, other.token)).status, 403);
}));

test('proved native identity can migrate a legacy pairing once, and account migration persists revocation before new subject', async () => temporary(async start => {
  const request = await start(), paired = (await request('pair', { code: '123456' })).value;
  const { leaseUntil, revision, deviceStatus, changeReason, ...legacy } = { ...claims, schema: 1, deviceId: 'legacy-controller' };
  const old = signLicense({ claims: legacy, privateKey: issuer.privateKey, keyId: 'test' });
  assert.equal((await request('license', { controllerId: 'legacy-controller', credential: old }, paired.token)).status, 200);
  assert.equal((await restore(request, paired.token, credential())).result.status, 200);
  const revocation = credential({ revision: 2, deviceStatus: 'revoked', changeReason: 'seat-release' }), next = credential({ revision: 3, subjectId: 'account-two', licenseId: 'license_account-two', fallbackFeatureVersion: null });
  assert.equal((await restore(request, paired.token, next)).result.status, 400);
  const transferred = await restore(request, paired.token, next, revocation); assert.equal(transferred.result.status, 200); assert.equal(transferred.result.value.revision, 3);
  assert.equal((await restore(request, paired.token, credential())).result.status, 400);
}));

test('unsubmitted activation challenges are invalid after agent restart while already verified credentials persist', async () => temporary(async start => {
  let request = await start(); const paired = (await request('pair', { code: '123456' })).value;
  assert.equal((await restore(request, paired.token, credential())).result.status, 200);
  const challenge = (await request('license/challenge', { publicKey, credential: credential() }, paired.token)).value;
  request = await start(); const status = (await request('license', undefined, paired.token)).value; assert.equal(status.canUsePro, false); assert.equal(status.deviceSessionRequired, true); assert.equal(status.fallbackFeatureVersion, '1.0');
  assert.equal((await request('license', { controllerId: id, credential: credential(), challengeId: challenge.id, signature: signature(challenge) }, paired.token)).status, 403);
}));
