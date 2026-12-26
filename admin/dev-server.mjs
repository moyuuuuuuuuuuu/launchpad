throw new Error('旧单管理员 SQLite 演示入口已停用；请在 management/ 运行 npx tsx tests/serve.ts，使用隔离 MySQL 预览 http://127.0.0.1:36128');
// Historical demo below is retained only as a reference and is never started.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createLicensingService } from '../licensing-service/service.mjs';
import { createAdminHttpServer } from '../licensing-service/admin-http.mjs';
import { hashPassword, proofBytes } from '../licensing-service/auth-crypto.mjs';
import { createAdminCredentialStore } from '../licensing-service/admin-credentials.mjs';

// Explicit local demo: disposable data and independent keys; never loads service config.
if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('后台演示需要 Node.js 24 或以上');
const port = Number(process.env.LAUNCHPAD_ADMIN_DEMO_PORT || 7194);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('演示端口无效');
const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-admin-demo-'));
let service, app, closed = false;
async function close() { if (closed) return; closed = true; try { await app?.close(); await service?.close(); } finally { await rm(dir, { recursive: true, force: true }); } }
try {
  const signing = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), mail = [];
  service = await createLicensingService({ dataDir: dir, privateKey: signing.privateKey, keyId: 'demo',
    authPepper: randomUUID(), issuer: 'https://demo.example.test', paymentWorker: false, deliverCode: async item => mail.push(item) });
  for (const [index, email] of ['alex@example.test', 'lin@example.test', 'demo@example.test'].entries()) {
    const challenge = await service.requestCode({ email, purpose: 'register' });
    const user = await service.register({ challengeId: challenge.challengeId, code: mail.at(-1).code, password: 'isolated-demo-member-password' });
    if (index < 2) {
      service.grantManualSubscription({ email, plan: index ? 'annual' : 'monthly', requestId: randomUUID(), countsForFallback: false, operator: 'demo', reason: '本地演示订阅' });
      const device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const proof = service.challenge({ publicKey: device.publicKey.export({ format: 'jwk' }), action: 'activate' }, user.session.token);
      service.activate({ challengeId: proof.id, signature: sign('sha256', proofBytes(proof), { key: device.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'), name: index ? '工作室 iPad' : '客厅 Android 平板' }, user.session.token);
    }
  }
  const settings = { origin: `http://127.0.0.1:${port}`, username: 'owner', passwordHash: await hashPassword('launchpad-demo-2026') };
  const credentials = await createAdminCredentialStore({ dataDir: dir, ...settings });
  app = createAdminHttpServer({ service, ...settings, ...credentials, development: true });
  await app.listen({ port });
  console.log(`本地演示 http://127.0.0.1:${port} · 账号 owner · 密码 launchpad-demo-2026（临时演示数据）`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => close().catch(() => { process.exitCode = 1; }));
} catch (error) { await close(); throw error; }
