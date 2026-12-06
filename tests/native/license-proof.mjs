import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { deviceId, verifyDeviceProof } from '../../agent/device-proof.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), temporary = await mkdtemp(path.join(os.tmpdir(), 'launchpad-native-proof-'));
const run = (command, args) => { const result = spawnSync(command, args, { cwd: root, env: process.env, encoding: 'utf8', timeout: 30000, maxBuffer: 1048576 }); if (result.error) throw result.error; assert.equal(result.status, 0, result.stderr); return result.stdout; };
function check(text, count) {
  const rows = JSON.parse(text); assert.equal(rows.length, count);
  for (const row of rows) {
    assert.equal(row.payload.deviceId, deviceId(row.publicKey)); assert.equal(row.publicKey.d, undefined);
    assert.equal(verifyDeviceProof(row.payload, row.publicKey, row.signature), true);
    if (row.legacySignature) assert.equal(verifyDeviceProof(row.payload, row.publicKey, row.legacySignature), false, 'Android slash-escaped proof must reproduce the original failure');
    assert.equal(verifyDeviceProof({ ...row.payload, issuer: 'changed-host' }, row.publicKey, row.signature), false);
  }
}
try {
  if (process.platform !== 'darwin' || !process.env.JAVA_HOME || !process.env.DEVELOPER_DIR) throw new Error('请在 Mac 上显式设置原生验证所需的 JAVA_HOME 与 DEVELOPER_DIR');
  run(path.join(process.env.JAVA_HOME, 'bin/javac'), ['-d', temporary, 'android/app/src/main/java/com/moyuu/launchpad/EcdsaFormat.java', 'android/app/src/main/java/com/moyuu/launchpad/LicenseCanonical.java', 'tests/native/LicenseProofFixture.java']);
  check(run(path.join(process.env.JAVA_HOME, 'bin/java'), ['-cp', temporary, 'com.moyuu.launchpad.LicenseProofFixture']), 12);
  const executable = path.join(temporary, 'swift-proof'); run('swiftc', ['-swift-version', '5', 'ios/ClientCore.swift', 'tests/native/LicenseProofFixture.swift', '-o', executable]); check(run(executable, []), 4);
  console.log('Native proof interoperability passed: 12 Java codec signatures, 4 Swift Security signatures; malformed challenges/DER rejected. No production key or device Keychain was used.');
} finally { await rm(temporary, { recursive: true, force: true }); }
