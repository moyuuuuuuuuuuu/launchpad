import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '../../licensing-service/auth-crypto.mjs';
import { createDb, migrate, rows, exec } from '../apps/server/src/db.js';
import { initialize } from '../apps/server/src/foundation.js';
import { createApp } from '../apps/server/src/app.js';
import { importLegacyAdmin } from '../apps/server/src/import-legacy.js';
import { testConfig } from './helpers.js';
import { hashPassword as foundationHash } from '../apps/server/src/password.js';

test('current legacy administrator imports once, keeps the password, then upgrades its hash at login', async () => {
  const config = testConfig(), db = createDb(config), dir = await mkdtemp(join(tmpdir(), 'launchpad-identity-test-'));
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    await migrate(db);
    for (const table of ['admin_assets', 'admin_mail_deliveries', 'admin_integrations', 'admin_sessions', 'admin_operation_logs', 'admin_login_logs', 'admin_user_roles', 'admin_role_permissions', 'admin_menus', 'admin_users', 'admin_roles', 'admin_permissions', 'admin_settings']) await exec(db, `DELETE FROM ${table}`);
    await initialize(db, config);
    const password = 'isolated-current-legacy-password', filename = join(dir, 'admin.json'), origin = 'https://manager.example.test';
    const username = 'legacy-administrator@' + 'x'.repeat(35);
    await writeFile(filename, JSON.stringify({ schema: 1, username, origin, passwordHash: await hashPassword(password) }), { mode: 0o600 });
    await assert.rejects(importLegacyAdmin(db, filename, 'https://wrong.example.test'));
    await importLegacyAdmin(db, filename, origin);
    await assert.rejects(importLegacyAdmin(db, filename, origin));
    app = await createApp(db, config, { logger: false, exceptionWorker: false });
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json', 'x-admin-request': '1' }, payload: { username, password } });
    assert.equal(response.statusCode, 200, response.body);
    const [user] = await rows<{ password_hash: string }>(db, 'SELECT password_hash FROM admin_users WHERE username=?', [username]);
    assert.match(user.password_hash, /^scrypt:/);
    // Restore an unused test administrator for the browser suite; never touch a real database.
    await exec(db, 'DELETE FROM admin_sessions'); await exec(db, 'DELETE FROM admin_login_logs'); await exec(db, 'DELETE FROM admin_operation_logs');
    await exec(db, 'UPDATE admin_users SET username=?,password_hash=? WHERE is_super_admin=1', [config.ADMIN_USERNAME, await foundationHash(config.ADMIN_PASSWORD!)]);
  } finally { await app?.close(); await db.end(); await rm(dir, { recursive: true, force: true }); }
});
