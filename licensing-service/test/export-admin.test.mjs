import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { exportAdminCredentials } from '../export-admin.mjs';
import { createAdminCredentialStore } from '../admin-credentials.mjs';
import { hashPassword } from '../auth-crypto.mjs';

test('legacy export uses the current changed password and never overwrites an existing export', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'launchpad-export-admin-'));
  try {
    const old = await hashPassword('isolated-old-admin-password'), current = await hashPassword('isolated-current-admin-password');
    const origin = 'http://127.0.0.1:7194', username = 'fixture';
    const files = { 'key.pem': generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }), 'pepper.txt': randomBytes(32).toString('base64url'), 'releases.json': '[]', 'initial.hash': old };
    for (const [name, value] of Object.entries(files)) await writeFile(join(dir, name), value, { mode: 0o600 });
    const filename = join(dir, 'service.json'), output = join(dir, 'export.json');
    await writeFile(filename, JSON.stringify({ database: testDatabase(dir), mode: 'development', issuer: 'http://127.0.0.1:7193', dataDir: '.', keyId: 'fixture', privateKeyFile: 'key.pem', authPepperFile: 'pepper.txt', releasesFile: 'releases.json', admin: { origin, username, passwordHashFile: 'initial.hash' } }));
    const credentials = await createAdminCredentialStore({ dataDir: dir, origin, username, passwordHash: old }); await credentials.persistPassword(current);
    await exportAdminCredentials(filename, output); const exported = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(exported.passwordHash, current); assert.notEqual(exported.passwordHash, old); assert.equal(exported.username, username);
    await assert.rejects(exportAdminCredentials(filename, output));
    assert.equal(await readFile(output, 'utf8'), JSON.stringify(exported) + '\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
