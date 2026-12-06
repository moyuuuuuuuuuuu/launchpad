import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { createScenePeer, scenePeerAddress, signSceneEnvelope, verifySceneEnvelope } from '../scene-peer.mjs';

const C = 'a'.repeat(24), T = 'b'.repeat(24), X = 'c'.repeat(24), JOB = 'd'.repeat(32), OWNER = 'tablet-one';
const identities = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise(done => setTimeout(done, 3)); }
  throw new Error('peer state did not settle');
}
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-scene-peer-'));
  const instances = [], cKeys = identities(), tKeys = identities(), xKeys = identities(), calls = [], owners = new Set([OWNER, 'tablet-two']);
  let clock = Date.parse('2027-01-10T00:00:00.000Z');
  const create = async (id = T, extra = {}) => {
    if (typeof id === 'object') { extra = id; id = T; }
    const dir = path.join(dataDir, id); await mkdir(dir, { recursive: true });
    const peer = await createScenePeer({ dataDir: dir, hostId: id, privateKey: id === C ? cKeys.privateKey : tKeys.privateKey,
      now: () => clock, ownerExists: owner => owners.has(owner), execute: async (...args) => { calls.push(args); return { ok: true }; },
      pollInterval: 2, requestTimeout: 100, operationTimeout: 150, ...extra });
    instances.push(peer); return peer;
  };
  const issue = (peer, extra = {}, owner = OWNER) => peer.issue(owner, { requestId: randomBytes(16).toString('hex'), jobId: JOB, coordinatorId: C,
    coordinatorKey: cKeys.publicKey.export({ format: 'jwk' }), expiresAt: new Date(clock + 3600000).toISOString(),
    scope: [{ index: 0, attempt: 1, step: { type: 'launch', value: 'editor' } }], ...extra });
  const message = (credential, op = 'execute', extra = {}, privateKey = cKeys.privateKey) => signSceneEnvelope({ version: 1, kind: 'request', from: C, to: T,
    grantId: credential.payload.id, jobId: JOB, nonce: randomBytes(16).toString('hex'), at: clock, op,
    ...(op === 'revoke' ? {} : { index: 0, attempt: 1 }), ...extra }, privateKey);
  const wire = target => async (_url, options) => {
    try { return new Response(JSON.stringify(await target.handle(JSON.parse(options.body))), { status: 200 }); }
    catch (error) { return new Response(JSON.stringify({ error: error.message }), { status: error.status || 400 }); }
  };
  const delegation = (peer, credential) => ({ address: 'http://127.0.0.1:12345', publicKey: peer.publicKey, credential });
  const scene = { id: 'work', name: '开始工作', steps: [{ type: 'launch', value: 'editor', hostId: T }] };
  try { await fn({ create, issue, message, wire, delegation, scene, dataDir, calls, owners, cKeys, tKeys, xKeys, setClock: value => { clock = value; }, clock: () => clock }); }
  finally { await Promise.all(instances.map(peer => peer.close())); await rm(dataDir, { recursive: true, force: true }); }
}

test('paired issue creates signed immutable exact scope, with stable idempotent requests and no hidden app paths', async () => temporary(async ({ create, issue, cKeys, dataDir }) => {
  const target = await create(), requestId = '1'.repeat(32), input = { requestId, scope: [{ index: 0, attempt: 1, step: { type: 'launch', value: 'editor', path: '/secret/path', token: 'private-token' } }] };
  const first = await issue(target, input), repeated = await issue(target, input);
  assert.equal(first.credential.payload.id, repeated.credential.payload.id);
  assert(verifySceneEnvelope(first.credential, target.publicKey));
  assert(!verifySceneEnvelope(first.credential, cKeys.publicKey.export({ format: 'jwk' })));
  assert.deepEqual(first.credential.payload.scope[0].step, { type: 'launch', value: 'editor' });
  first.credential.payload.scope[0].step.value = 'mutated';
  assert.equal(target.list(OWNER).grants[0].credential.payload.scope[0].step.value, 'editor');
  assert.equal(target.list('tablet-two').grants.length, 0);
  await assert.rejects(issue(target, { ...input, scope: [{ index: 0, attempt: 2, step: { type: 'launch', value: 'editor' } }] }), /其他范围/);
  const text = await readFile(path.join(dataDir, T, 'scene-peer.json'), 'utf8');
  assert(!text.includes('/secret/path')); assert(!text.includes('private-token'));
  assert.equal((await stat(path.join(dataDir, T, 'scene-peer.json'))).mode & 0o777, 0o600);
}));

test('delegation preparation binds job, target, coordinator identity and typed parameters', async () => temporary(async ({ create, issue, delegation, scene, xKeys, clock }) => {
  const target = await create(), coordinator = await create(C), { credential } = await issue(target);
  const base = delegation(target, credential);
  assert.equal(coordinator.prepare({ jobId: JOB, scene, delegations: [base] }).length, 1);
  const bad = [
    { jobId: 'e'.repeat(32) },
    { scene: { ...scene, steps: [{ ...scene.steps[0], value: 'other' }] } },
    { delegations: [{ ...base, publicKey: xKeys.publicKey.export({ format: 'jwk' }) }] },
    { delegations: [base, base] },
    { delegations: [{ ...base, address: 'http://8.8.8.8' }] },
  ];
  for (const extra of bad) assert.throws(() => coordinator.prepare({ jobId: JOB, scene, delegations: [base], ...extra }));
  assert.throws(() => coordinator.prepare({ jobId: JOB, scene, delegations: [base], required: [{ index: 0, attempt: 2 }] }), /此次步骤/);
  const altered = structuredClone(base); altered.credential.payload.expiresAt = new Date(clock() + 7200000).toISOString();
  assert.throws(() => coordinator.prepare({ jobId: JOB, scene, delegations: [altered] }));
}));

test('invalid signatures, other protocol domains, wrong tasks and steps never invoke the OS', async () => temporary(async ({ create, issue, message, calls, xKeys }) => {
  const target = await create(), { credential } = await issue(target);
  await assert.rejects(target.handle(message(credential, 'execute', {}, xKeys.privateKey)), { status: 403 });
  for (const extra of [{ from: X }, { to: X }, { jobId: 'e'.repeat(32) }, { index: 1 }, { attempt: 2 }, { op: 'shell' }, { kind: 'grant' }])
    await assert.rejects(target.handle(message(credential, 'execute', extra)));
  assert.equal(calls.length, 0);
}));

test('fresh retries share a persisted attempt receipt; exact nonce replay is rejected', async () => temporary(async ({ create, issue, message, calls, dataDir }) => {
  const target = await create({ execute: async (...args) => {
    const disk = JSON.parse(await readFile(path.join(dataDir, T, 'scene-peer.json'), 'utf8'));
    assert.equal(disk.receipts[0].status, 'running'); calls.push(args); return { ok: true };
  } }), { credential } = await issue(target);
  const first = message(credential);
  assert.equal((await target.handle(first)).payload.result.status, 'running');
  await assert.rejects(target.handle(first), { status: 409 });
  await until(async () => (await target.handle(message(credential, 'status'))).payload.result.status === 'succeeded');
  await Promise.all(Array.from({ length: 8 }, () => target.handle(message(credential))));
  assert.equal(calls.length, 1);
  const status = await target.handle(message(credential, 'status'));
  assert(verifySceneEnvelope(status, target.publicKey));
  assert(!JSON.stringify(status).includes('peer-'));
}));

test('reissued identical scope cannot re-execute an already completed attempt', async () => temporary(async ({ create, issue, message, calls }) => {
  const target = await create(), first = await issue(target);
  await target.handle(message(first.credential));
  await until(async () => (await target.handle(message(first.credential, 'status'))).payload.result.status === 'succeeded');
  const second = await issue(target);
  assert.notEqual(first.credential.payload.id, second.credential.payload.id);
  assert.equal((await target.handle(message(second.credential))).payload.result.status, 'succeeded');
  const conflicting = await issue(target, { scope: [{ index: 0, attempt: 1, step: { type: 'lock' } }] });
  await assert.rejects(target.handle(message(conflicting.credential)), { status: 409 });
  assert.equal(calls.length, 1);
}));

test('new step attempts need a fresh explicit grant; the previous grant cannot retry a failed operation', async () => temporary(async ({ create, issue, message, calls }) => {
  const target = await create({ execute: async (...args) => { calls.push(args); throw new Error('native permission denied'); } });
  const first = await issue(target); await target.handle(message(first.credential));
  await until(async () => (await target.handle(message(first.credential, 'status'))).payload.result.status === 'failed');
  assert.equal((await target.handle(message(first.credential))).payload.result.status, 'failed');
  await assert.rejects(target.handle(message(first.credential, 'execute', { attempt: 2 })), { status: 403 });
  const retry = await issue(target, { scope: [{ index: 0, attempt: 2, step: { type: 'launch', value: 'editor' } }] });
  await target.handle(message(retry.credential, 'execute', { attempt: 2 }));
  await until(() => calls.length === 2);
}));

test('finite expiry and owner revocation block new operations, while receipts remain readable', async () => temporary(async ({ create, issue, message, calls, setClock, clock }) => {
  const target = await create(), first = await issue(target);
  await assert.rejects(target.revoke('tablet-two', first.credential.payload.id), { status: 404 });
  await target.revoke(OWNER, first.credential.payload.id);
  await assert.rejects(target.handle(message(first.credential)), { status: 403 });
  const second = await issue(target);
  setClock(clock() + 3600001);
  await assert.rejects(target.handle(message(second.credential)), { status: 403 });
  assert.equal((await target.handle(message(second.credential, 'status'))).payload.result.status, 'none');
  const third = await issue(target); await target.revoke(OWNER);
  await assert.rejects(target.handle(message(third.credential)), { status: 403 });
  await assert.rejects(issue(target), { status: 401 });
  assert.equal(calls.length, 0);
}));

test('signed coordinator revocation revokes all issued attempts for its task and preserves other tasks', async () => temporary(async ({ create, issue, message, calls }) => {
  const target = await create(), one = await issue(target), renewed = await issue(target, { scope: [{ index: 0, attempt: 2, step: { type: 'launch', value: 'editor' } }] }), two = await issue(target, { jobId: 'e'.repeat(32) });
  assert.equal((await target.handle(message(one.credential, 'revoke'))).payload.result.status, 'revoked');
  await assert.rejects(target.handle(message(one.credential)), { status: 403 });
  assert.equal(target.list(OWNER).grants.find(item => item.credential.payload.id === renewed.credential.payload.id).revoked, true);
  assert.equal(target.list(OWNER).grants.find(item => item.credential.payload.id === two.credential.payload.id).revoked, false);
  assert.equal(calls.length, 0);
}));

test('observed expiry remains revoked after clock rollback and restart', async () => temporary(async ({ create, issue, message, clock, setClock, calls }) => {
  const target = await create(), { credential } = await issue(target), initial = clock();
  setClock(initial + 3600001);
  await assert.rejects(target.handle(message(credential)), { status: 403 });
  await target.close(); setClock(initial);
  const recovered = await create();
  // The signed request also needs the persisted time floor; correcting it still cannot revive the grant.
  await assert.rejects(recovered.handle(message(credential, 'execute', { at: initial + 3600001 })), { status: 403 });
  assert.equal(recovered.list(OWNER).grants[0].revoked, true);
  assert.equal(calls.length, 0);
}));

test('a native success with a failed result write remains unknown and is never silently replayed', async () => temporary(async ({ create, issue, message, calls, dataDir }) => {
  let writes = 0;
  const target = await create({ writeState: async next => {
    if (++writes === 3) throw new Error('lost result write');
    await writeFile(path.join(dataDir, T, 'scene-peer.json'), JSON.stringify(next));
  } });
  const { credential } = await issue(target); await target.handle(message(credential));
  await until(() => target.list(OWNER).error);
  assert.equal((await target.handle(message(credential, 'status'))).payload.result.status, 'unknown');
  assert.equal(calls.length, 1);
  await target.close();
  const recovered = await create();
  assert.equal((await recovered.handle(message(credential))).payload.result.status, 'unknown');
  assert.equal(calls.length, 1);
}));

test('restart keeps a lost native result unknown and never starts the operation again', async () => temporary(async ({ create, issue, message, calls }) => {
  const pending = deferred(), target = await create({ execute: async (...args) => { calls.push(args); return pending.promise; } });
  try {
    const { credential } = await issue(target); await target.handle(message(credential));
    await until(() => calls.length === 1);
    const closing = target.close(); pending.resolve({ ok: true }); await closing;
    const recovered = await create();
    assert.equal((await recovered.handle(message(credential, 'status'))).payload.result.status, 'unknown');
    assert.equal((await recovered.handle(message(credential))).payload.result.status, 'unknown');
    assert.equal(calls.length, 1);
  } finally { pending.resolve(); }
}));

test('intent persistence failure prevents native effects and keeps the earlier record intact', async () => temporary(async ({ create, issue, message, calls, dataDir }) => {
  const target = await create({ writeState: async next => {
    if (next.receipts.length) throw new Error('disk full');
    await writeFile(path.join(dataDir, T, 'scene-peer.json'), JSON.stringify(next));
  } });
  const { credential } = await issue(target);
  await assert.rejects(target.handle(message(credential)), { status: 503 });
  assert.equal(calls.length, 0);
  assert.equal(JSON.parse(await readFile(path.join(dataDir, T, 'scene-peer.json'), 'utf8')).receipts.length, 0);
  const result = await target.revoke(OWNER, credential.payload.id);
  assert.equal(result.persisted, false);
}));

test('corrupt peer state is preserved; no new grants or steps are accepted', async () => temporary(async ({ create, issue, dataDir }) => {
  await mkdir(path.join(dataDir, T), { recursive: true });
  const filename = path.join(dataDir, T, 'scene-peer.json'); await writeFile(filename, 'invalid-preserve');
  const target = await create();
  assert.match(target.list(OWNER).error, /原文件已保留/);
  await assert.rejects(issue(target), { status: 503 });
  assert.equal(await readFile(filename, 'utf8'), 'invalid-preserve');
}));

test('coordinator recovers a dropped execute response by reading its signed receipt without repeating the OS action', async () => temporary(async ({ create, issue, wire, delegation, calls }) => {
  const target = await create(), { credential } = await issue(target), transport = wire(target); let dropped = false;
  const coordinator = await create(C, { fetcher: async (...args) => {
    const response = await transport(...args);
    if (!dropped && JSON.parse(args[1].body).payload.op === 'execute') { dropped = true; throw new Error('lost response'); }
    return response;
  } });
  await coordinator.executeRemote({ jobId: JOB, index: 0, attempt: 1, step: { type: 'launch', value: 'editor', hostId: T }, delegations: [delegation(target, credential)] });
  assert.equal(calls.length, 1);
}));

test('coordinator rejects forged receipts and reports an uncertain outcome rather than claiming completion', async () => temporary(async ({ create, issue, delegation }) => {
  const target = await create(), { credential } = await issue(target);
  const coordinator = await create(C, { operationTimeout: 15, fetcher: async (_url, options) => {
    const request = JSON.parse(options.body).payload;
    return new Response(JSON.stringify({ payload: { version: 1, kind: 'receipt', from: T, to: C, jobId: JOB, grantId: request.grantId, request: request.nonce, result: { status: 'succeeded', error: '' } }, signature: 'bad' }));
  } });
  await assert.rejects(coordinator.executeRemote({ jobId: JOB, index: 0, attempt: 1, step: { hostId: T }, delegations: [delegation(target, credential)] }), error => error.outcomeUnknown === true);
}));

test('public/private address and key restrictions exclude Internet hosts, paths, credentials, redirects and private JWKs', async () => temporary(async ({ create, issue, cKeys, clock }) => {
  for (const value of ['http://8.8.8.8', 'http://example.test', 'file:///tmp/x', 'http://127.0.0.1/api/x', 'http://user:pass@127.0.0.1', 'http://127.0.0.1/?x=1', 'http://127.0.0.1/#x']) assert.equal(scenePeerAddress(value), false, value);
  for (const value of ['http://127.0.0.1:1234', 'http://192.168.1.20:43120', 'https://10.0.0.20']) assert.equal(scenePeerAddress(value), true, value);
  const target = await create();
  await assert.rejects(issue(target, { coordinatorKey: cKeys.privateKey.export({ format: 'jwk' }) }), /公钥无效/);
  await assert.rejects(issue(target, { expiresAt: new Date(clock() + 4 * 3600000 + 1).toISOString() }), /四小时/);
  await assert.rejects(issue(target, { scope: [{ index: 0, attempt: 1, step: { type: 'shell', value: 'x' } }] }), /操作/);
}));
