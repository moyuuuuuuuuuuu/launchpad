import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { lockDataDirectory } from '../data-directory-lock.mjs';

async function temporary(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-data-lock-'));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
const close = server => new Promise(resolve => server.close(resolve));
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const moduleURL = new URL('../data-directory-lock.mjs', import.meta.url).href;
function child(dir) {
  const source = `import {lockDataDirectory} from ${JSON.stringify(moduleURL)}; let lock; process.stdin.resume(); process.stdin.on('end',async()=>{await lock?.release();process.exit(0)}); try{lock=await lockDataDirectory(process.argv[1]);console.log('LOCKED');}catch(e){console.log(e.code);process.exit(2);}`;
  const processChild = spawn(process.execPath, ['--input-type=module', '-e', source, dir], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = ''; processChild.stderr.on('data', value => { stderr += value; });
  const firstLine = new Promise((resolve, reject) => {
    let text = ''; processChild.stdout.on('data', value => { text += value; if (text.includes('\n')) resolve(text.split('\n')[0]); });
    processChild.once('error', reject); processChild.once('exit', code => { if (!text.includes('\n')) reject(new Error('lock child exited ' + code + ': ' + stderr)); });
  });
  const exited = new Promise(resolve => processChild.once('exit', resolve));
  return { process: processChild, firstLine, exited };
}

test('same directory and symlink aliases cannot be acquired twice; release is idempotent and retains only its port assignment', async () => temporary(async dir => {
  const data = path.join(dir, 'data'); await mkdir(data); await writeFile(path.join(data, 'config.json'), 'preserve');
  const lock = await lockDataDirectory(data);
  try {
    await assert.rejects(lockDataDirectory(data), { code: 'ELAUNCHPADINUSE' });
    const alias = path.join(dir, 'alias'); await symlink(data, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(lockDataDirectory(alias), { code: 'ELAUNCHPADINUSE' });
    assert.equal(await readFile(path.join(data, 'config.json'), 'utf8'), 'preserve');
  } finally { await lock.release(); await lock.release(); }
  const next = await lockDataDirectory(data); await next.release();
  assert.deepEqual((await readdir(data)).sort(), ['.launchpad-instance.json', 'config.json']);
}));

test('initial port collisions pin a different port, which cannot change when the earlier contender exits', async () => temporary(async dir => {
  const a = path.join(dir, 'a'), b = path.join(dir, 'b'); await mkdir(a); await mkdir(b);
  const first = await lockDataDirectory(a);
  let next;
  try {
    const portServer = net.createServer(); await listen(portServer); const secondPort = portServer.address().port; await close(portServer);
    next = await lockDataDirectory(b, { ports: [first.port, secondPort] });
    assert.equal(next.port, secondPort);
    await first.release();
    await assert.rejects(lockDataDirectory(b, { ports: [first.port, secondPort] }), { code: 'ELAUNCHPADINUSE' });
  } finally { await next?.release(); await first.release(); }
}));

test('unrecognized or unresponsive services fail closed instead of bypassing the occupied candidate', async () => temporary(async dir => {
  for (const response of ['HTTP/1.1 400 Bad Request\r\n', null]) {
    const sockets = new Set(), server = net.createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); if (response) socket.end(response); });
    await listen(server);
    await writeFile(path.join(dir, '.launchpad-instance.json'), JSON.stringify({ schema: 1, port: server.address().port }));
    try { await assert.rejects(lockDataDirectory(dir, { ports: [server.address().port, 32001], probeTimeout: 30 }), { code: 'ELAUNCHPADLOCK' }); }
    finally { for (const socket of sockets) socket.destroy(); await close(server); }
  }
}));

test('two independent Node processes cannot own the same directory; SIGKILL releases ownership without stale cleanup', async () => temporary(async dir => {
  const first = child(dir); let second;
  try {
    assert.equal(await first.firstLine, 'LOCKED'); second = child(dir);
    assert.equal(await second.firstLine, 'ELAUNCHPADINUSE'); await second.exited;
    first.process.kill('SIGKILL'); await first.exited;
    const recovered = await lockDataDirectory(dir); await recovered.release();
    assert.deepEqual(await readdir(dir), ['.launchpad-instance.json']);
  } finally { first.process.kill('SIGKILL'); second?.process.kill('SIGKILL'); await first.exited; if (second) await second.exited; }
}));

test('concurrent process contenders produce exactly one owner', async () => temporary(async dir => {
  const children = Array.from({ length: 5 }, () => child(dir));
  try {
    const outcomes = await Promise.all(children.map(value => value.firstLine));
    assert.equal(outcomes.filter(value => value === 'LOCKED').length, 1);
    assert.equal(outcomes.filter(value => value === 'ELAUNCHPADINUSE').length, 4);
  } finally { for (const value of children) value.process.kill('SIGKILL'); await Promise.all(children.map(value => value.exited)); }
}));
