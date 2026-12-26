import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createLicensingService } from '../service.mjs';
import { createAgent } from '../../agent/server.mjs';
import { proofBytes } from '../../agent/device-proof.mjs';

test('isolated central issuer and HTTP PC agent require the same device key through purchase, refund, seat release and account transfer', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'launchpad-issuer-agent-')), signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), publicKey = device.publicKey.export({ format: 'jwk' });
  const at = '2027-01-10T00:00:00.000Z', mail = []; let service, agent;
  const signature = payload => sign('sha256', proofBytes(payload), { key: device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  try {
    service = await createLicensingService({ database: testDatabase(path.join(root, 'issuer')), dataDir: path.join(root, 'issuer'), privateKey: signing.privateKey, keyId: 'isolated', authPepper: 'isolated-end-to-end-secret-no-production', issuer: 'https://license.example.test', now: () => Date.parse(at),
      releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2027-01-01T00:00:00.000Z' }], deliverCode: async value => mail.push(value) });
    const register = async email => { const code = await service.requestCode({ email, purpose: 'register' }); return (await service.register({ challengeId: code.challengeId, code: mail.at(-1).code, password: 'isolated-complete-password-2027' })); };
    const first = await register('first@example.test'), second = await register('second@example.test');
    agent = await createAgent({ dataDir: path.join(root, 'pc'), discovery: false, pairCode: '123456', licensePublicKeys: { isolated: signing.publicKey }, licenseVersion: '1.0.0', licenseNow: () => at,
      platform: { system: { name: 'Mock OS PC', os: 'windows' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) } });
    await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
    const request = async (route, input, token) => { const response = await fetch('http://127.0.0.1:' + agent.server.address().port + '/api/' + route, { method: input ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: input ? JSON.stringify(input) : undefined }); return { status: response.status, value: await response.json() }; };
    const paired = (await request('pair', { code: '123456' })).value;
    const restore = async issued => {
      const input = { publicKey, credential: issued.credential, ...(issued.priorAccountRevocation ? { priorAccountRevocation: issued.priorAccountRevocation } : {}) };
      const challenge = await request('license/challenge', input, paired.token); assert.equal(challenge.status, 200);
      return (await request('license', { ...input, controllerId: issued.deviceId, challengeId: challenge.value.id, signature: signature(challenge.value) }, paired.token));
    };
    const prove = async (action, token) => { const challenge = (await service.challenge({ publicKey, action }, token)); return { challengeId: challenge.id, signature: signature(challenge), name: '隔离测试平板' }; };
    // Isolated internal quote and verified-receipt fixture, not a real purchase or customer payment route.
    const order=(await service.preparePurchaseOrder({accountId:first.account.id,provider:'isolated',requestId:'purchase',plan:'annual',priceId:'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:'2027-01-10T00:15:00.000Z'}));
    const paid=(await service.acceptVerifiedPaymentNotification({type:'paid',provider:'isolated',merchantOrderId:order.merchantOrderId,eventId:'paid',transactionId:'annual',paidAt:at,amountFen:6900,currency:'CNY'}));
    (await service.processPaymentNotifications({limit:10}));assert.equal((await service.getPaymentNotification({id:paid.notification.id})).state,'applied');
    const issued = (await service.activate((await prove('activate', first.session.token)), first.session.token));
    const activated = await restore(issued); assert.equal(activated.status, 200); assert.equal(activated.value.canUsePro, true); assert.equal(activated.value.fallbackFeatureVersion, '1.0');
    const refund=(await service.acceptVerifiedPaymentNotification({type:'refunded',provider:'isolated',merchantOrderId:order.merchantOrderId,eventId:'refund',transactionId:'annual',amountFen:6900,currency:'CNY',refundId:'refund-annual',refundedAt:at,full:true}));
    (await service.processPaymentNotifications({limit:10}));assert.equal((await service.getPaymentNotification({id:refund.notification.id})).state,'applied');
    assert.equal((await service.getPurchaseOrder({provider:'isolated',merchantOrderId:order.merchantOrderId})).status,'refunded');
    const refunded = (await service.refresh((await prove('refresh')))), down = await restore(refunded); assert.equal(down.status, 200); assert.equal(down.value.canUsePro, false); assert.equal(down.value.fallbackFeatureVersion, null);
    assert.equal((await restore(issued)).status, 400, 'a fresh device proof cannot replay an old paid revision');
    const released = (await service.releaseDevice(issued.deviceId, first.session.token)); assert.equal((await restore(released)).value.access, 'revoked');
    const moved = (await service.startTrial((await prove('trial', second.session.token)), second.session.token)); assert(moved.priorAccountRevocation);
    const recovered = await restore(moved); assert.equal(recovered.status, 200); assert.equal(recovered.value.access, 'trial'); assert.equal(recovered.value.fallbackFeatureVersion, null); assert.equal(recovered.value.canUsePro, true);
    assert.equal((await service.getAccount(first.session.token)).seatsUsed, 0); assert.equal((await service.getAccount(second.session.token)).seatsUsed, 1);
  } finally { await agent?.close(); await service?.close(); await rm(root, { recursive: true, force: true }); }
});
