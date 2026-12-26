import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { hashPassword } from '../auth-crypto.mjs';
import { startLicensingService } from '../server.mjs';
async function availablePort() { const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(async resolve => (await server.close(resolve))); return port; }
test('real service startup preserves customer API and disables old web administration when the private bridge is enabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'launchpad-management-startup-'));
  const names = ['LAUNCHPAD_MANAGEMENT_TOKEN_FILE', 'LAUNCHPAD_MANAGEMENT_PORT', 'EXCEPTION_REPORT_URL'];
  const before = Object.fromEntries(names.map(name => [name, process.env[name]])); let app;
  try {
    const customerPort = await availablePort(), adminPort = await availablePort(), bridgePort = await availablePort();
    const token = randomBytes(32).toString('hex');
    const files = { 'key.pem': generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
      'pepper.txt': randomBytes(32).toString('base64url'), 'releases.json': '[]', 'admin.hash': await hashPassword('isolated-startup-admin-password'), 'bridge-token': token };
    for (const [name, value] of Object.entries(files)) await writeFile(join(dir, name), value, { mode: 0o600 });
    const configFile = join(dir, 'service.json');
    await writeFile(configFile, JSON.stringify({ database: testDatabase(join(dir,'data')), mode: 'development', issuer: `http://127.0.0.1:${customerPort}`, port: customerPort, dataDir: 'data', keyId: 'fixture', privateKeyFile: 'key.pem', authPepperFile: 'pepper.txt', releasesFile: 'releases.json',
      admin: { origin: `http://127.0.0.1:${adminPort}`, username: 'fixture', port: adminPort, passwordHashFile: 'admin.hash' } }));
    process.env.LAUNCHPAD_MANAGEMENT_TOKEN_FILE = join(dir, 'bridge-token'); process.env.LAUNCHPAD_MANAGEMENT_PORT = String(bridgePort); process.env.EXCEPTION_REPORT_URL = '';
    app = await startLicensingService(configFile);
    assert.equal((await fetch(`http://127.0.0.1:${customerPort}/healthz`)).status, 200);
    const response = await fetch(`http://127.0.0.1:${bridgePort}/overview`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: '{}' });
    assert.equal(response.status, 200); assert.equal((await response.json()).accounts, 0);
    await assert.rejects(fetch(`http://127.0.0.1:${adminPort}/api/session`));
  } finally { await app?.close(); for (const name of names) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; } await rm(dir, { recursive: true, force: true }); }
});
