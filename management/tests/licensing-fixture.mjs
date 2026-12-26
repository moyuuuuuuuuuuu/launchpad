import { isolatedBusinessDatabase, cleanupBusinessDatabase } from './isolated-business-database.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createLicensingService } from '../../licensing-service/service.mjs';
import { createManagementBridge } from '../../licensing-service/management-bridge.mjs';
import { proofBytes } from '../../licensing-service/auth-crypto.mjs';

export async function licensingFixture({ bridgePort = 0, tokenDirectory } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'launchpad-foundation-test-')), messages = [], token = randomBytes(32).toString('hex');
  const database = isolatedBusinessDatabase(dir);
  let service, bridge;
  try {
    service = await createLicensingService({ database, dataDir: dir, privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
      authPepper: randomBytes(32).toString('hex'), keyId: 'fixture', issuer: 'https://license.example.test', paymentWorker: false,
      releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2026-01-01T00:00:00.000Z' }], deliverCode: async message => messages.push(message) });
    const users = [];
    for (const email of ['member@example.test', 'buyer@example.test']) {
      const challenge = await service.requestCode({ email, purpose: 'register' });
      users.push(await service.register({ challengeId: challenge.challengeId, code: messages.at(-1).code, password: 'isolated-business-password-2026' }));
    }
    const grant = (await service.grantManualSubscription({ email: users[0].account.email, requestId: 'fixture-grant-2026-test', plan: 'monthly', countsForFallback: false, reason: '隔离验收样例', operator: 'fixture' }));
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const challenge = (await service.challenge({ action: 'activate', publicKey: keys.publicKey.export({ format: 'jwk' }) }, users[0].session.token));
    (await service.activate({ challengeId: challenge.id, signature: sign('sha256', proofBytes(challenge), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'), name: '隔离授权设备' }, users[0].session.token));
    const order = (await service.preparePurchaseOrder({ accountId: users[1].account.id, provider: 'fixture', requestId: 'fixture-order', plan: 'annual', priceId: 'fixture-annual', amountFen: 6900, currency: 'CNY', expiresAt: new Date(Date.now() + 10 * 60000).toISOString() }));
    const notice = (await service.acceptVerifiedPaymentNotification({ type: 'paid', provider: 'fixture', eventId: 'fixture-notice', merchantOrderId: order.merchantOrderId, transactionId: 'fixture-transaction', amountFen: 1, currency: 'CNY', paidAt: new Date().toISOString() }));
    (await service.processPaymentNotifications({ limit: 20 }));
    bridge = createManagementBridge({ service, token }); const address = await bridge.listen({ port: bridgePort });
    const tokenFile = tokenDirectory ? path.join(tokenDirectory, 'token') : path.join(dir, 'bridge-token'); await writeFile(tokenFile, token, { mode: 0o600, flag: 'wx' });
    return { service, users, order, grant, notice, dir, config: { LAUNCHPAD_BRIDGE_URL: `http://127.0.0.1:${address.port}`, LAUNCHPAD_BRIDGE_TOKEN_FILE: tokenFile },
      async close() { await bridge.close(); await service.close(); await cleanupBusinessDatabase(database); await rm(dir, { recursive: true, force: true }); } };
  } catch (error) { await bridge?.close(); await service?.close(); await cleanupBusinessDatabase(database); await rm(dir, { recursive: true, force: true }); throw error; }
}
