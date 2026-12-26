import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createLicensingService } from '../service.mjs';
import { createManagementBridge } from '../management-bridge.mjs';

import { openLicensingDatabase } from '../database.mjs';

test('management bridge restricts RPCs and pricing survives restart without repricing frozen orders', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-management-'));
  const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), messages = [];
  const token = randomBytes(32).toString('hex');
  const options = { database: testDatabase(dir), dataDir: dir, privateKey: signing.privateKey, keyId: 'test', authPepper: 'isolated-management-test-pepper-2026',
    issuer: 'https://license.example.test', releases: [{ version: '1.0.0', channel: 'stable', releasedAt: '2026-01-01T00:00:00.000Z' }],
    now: () => Date.parse('2027-01-10T00:00:00.000Z'), deliverCode: async message => messages.push(message), paymentWorker: false };
  let service = await createLicensingService(options), bridge;
  try {
    bridge = createManagementBridge({ service, token });
    const address = await bridge.listen({ port: 0 }), base = `http://127.0.0.1:${address.port}`;
    const call = async (action, input = {}, headers = {}) => {
      const res = await fetch(base + '/' + action, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input) });
      return { status: res.status, value: await res.json() };
    };
    assert.equal((await call('overview', {}, { Authorization: '' })).status, 401);
    assert.equal((await call('overview', {}, { Origin: 'https://evil.example.test' })).status, 403);
    assert.equal((await call('applyVerifiedPayment')).status, 404);
    const original = (await call('settings')).value;
    assert.equal(original.monthlyAmountFen, null); assert.equal(original.launchedAt, null);
    assert.equal(original.seatLimit, 3); assert.equal(original.trialDays, 7);
    const input = { version: original.version, monthlyAmountFen: 900, launchedAt: '2027-01-01T00:00:00.000Z', reason: '隔离测试定价', operator: 'owner' };
    const saved = await call('settings/update', input); assert.equal(saved.status, 200);
    assert.equal((await call('settings/update', input)).status, 409);
    assert.equal((await call('settings/update', { ...input, version: saved.value.version, monthlyAmountFen: -1 })).status, 400);
    const challenge = await service.requestCode({ email: 'management@example.test', purpose: 'register' });
    const user = await service.register({ challengeId: challenge.challengeId, code: messages.at(-1).code, password: 'isolated-management-password' });
    const order = (await service.preparePricedPurchaseOrder({ accountId: user.account.id, provider: 'fixture', requestId: 'first', plan: 'monthly' }));
    assert.equal(order.amountFen, 900);
    const orders = await call('search', { kind: 'orders', q: user.account.email });
    assert.equal(orders.value.total, 1); assert.equal(orders.value.items[0].amountFen, 900);
    const detail = await call('orders/detail', { id: order.id }); assert.equal(detail.value.merchantOrderId, order.merchantOrderId);
    const notice = (await service.acceptVerifiedPaymentNotification({ provider: 'fixture', eventId: 'mismatch', type: 'paid', merchantOrderId: order.merchantOrderId,
      transactionId: 'fixture-transaction', amountFen: 1, currency: 'CNY', paidAt: '2027-01-10T00:00:00.000Z' }));
    (await service.processPaymentNotifications({ limit: 20 }));
    const notices = await call('search', { kind: 'notifications', state: 'review' });
    assert.equal(notices.value.total, 1); assert.equal(notices.value.items[0].reason, 'amount-mismatch');
    assert.equal((await call('notifications/detail', { id: notice.notification.id })).status, 200);
    await call('settings/update', { ...input, version: saved.value.version, monthlyAmountFen: 1200 });
    assert.equal((await service.getPurchaseOrder({ provider: 'fixture', merchantOrderId: order.merchantOrderId })).amountFen, 900);
    assert.equal(service.metadata().paymentsEnabled, false);
    const activity = (await service.adminSearch('audit', { q: 'admin-settings-update' }));
    assert.equal(activity.total, 2); assert.match(activity.items[0].target, /owner/);
    await bridge.close(); bridge = null; await service.close();
    service = await createLicensingService(options);
    assert.equal((await service.adminBusinessSettings()).monthlyAmountFen, 1200);
    assert.equal((await service.adminBusinessSettings()).version, saved.value.version + 1);
  } finally { await bridge?.close(); await service.close(); await rm(dir, { recursive: true, force: true }); }
});

test('deployment pricing revisions advance until management takes ownership', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-settings-revision-'));
  const options = { database: testDatabase(dir), dataDir: dir, privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, keyId: 'test',
    authPepper: randomBytes(32).toString('hex'), issuer: 'https://license.example.test', paymentWorker: false };
  let service;
  try {
    service = await createLicensingService(options); const first = (await service.adminBusinessSettings()); await service.close();
    service = await createLicensingService({ ...options, pricing: { launchedAt: '2027-01-01T00:00:00.000Z', monthlyAmountFen: 900 } });
    const second = (await service.adminBusinessSettings()); assert.equal(second.version, first.version + 1); assert.equal(second.monthlyAmountFen, 900);
    const input = { version: first.version, launchedAt: null, monthlyAmountFen: null, operator: 'fixture', reason: '隔离配置验收' };
    (await assert.rejects(async () => (await service.adminUpdateBusinessSettings(input)), { status: 409 }));
    const saved = (await service.adminUpdateBusinessSettings({ ...input, version: second.version })); await service.close();
    service = await createLicensingService({ ...options, pricing: { launchedAt: '2027-01-01T00:00:00.000Z', monthlyAmountFen: 1200 } });
    assert.equal((await service.adminBusinessSettings()).version, saved.version); assert.equal((await service.adminBusinessSettings()).monthlyAmountFen, null);
  } finally { await service?.close(); await rm(dir, { recursive: true, force: true }); }
});

test('invalid stored business settings fail startup and release the data-directory lock', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-settings-failure-'));
  const options = { database: testDatabase(dir), dataDir: dir, privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, keyId: 'test',
    authPepper: randomBytes(32).toString('hex'), issuer: 'https://license.example.test', paymentWorker: false };
  try {
    const service = await createLicensingService(options); await service.close();
    const db = (await testSql(path.dirname(path.join(dir, 'licensing.sqlite'))));
    try { (await db.prepare('UPDATE meta SET value=? WHERE key=?').run('{invalid', 'management-pricing-v1')); } finally { (await db.close()); }
    await assert.rejects(createLicensingService(options));
    const reopened = await openLicensingDatabase(testDatabase(dir)); await reopened.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
