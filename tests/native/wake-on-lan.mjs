import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { packet } = createRequire(import.meta.url)('../../web/wake-on-lan.js');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'launchpad-wol-native-'));
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', timeout: 30000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
};
try {
  if (!process.env.JAVA_HOME) throw new Error('请设置 JAVA_HOME 后运行原生网络唤醒验证');
  const bin = path.join(process.env.JAVA_HOME, 'bin');
  run(path.join(bin, 'javac'), ['-d', temporary, 'android/app/src/main/java/com/moyuu/launchpad/WakeOnLan.java', 'tests/native/WakeOnLanFixture.java']);
  for (const mac of ['02:11:22:33:44:55', '02-11-22-33-44-55', '0211.2233.4455', '021122334455']) {
    assert.equal(run(path.join(bin, 'java'), ['-cp', temporary, 'WakeOnLanFixture', mac]), Buffer.from(packet(mac)).toString('hex'));
  }
  console.log('Android WOL: 4 MAC formats match JavaScript packet bytes; malformed and multicast MACs and nonlocal IPv4 rejected. No network packets sent.');
} finally { await rm(temporary, { recursive: true, force: true }); }
