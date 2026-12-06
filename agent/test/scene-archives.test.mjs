import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { createSceneJobs } from '../scene-jobs.mjs';
import { createScenePeer, signSceneEnvelope } from '../scene-peer.mjs';
import { createSceneRetirement, retirementKey, atomicSceneJSON } from '../scene-retirement.mjs';
import { createSceneArchives } from '../scene-archives.mjs';

const C = 'a'.repeat(24), T = 'b'.repeat(24), OWNER = 'tablet-one', id = () => randomBytes(16).toString('hex');
const scene = { id: 'work', name: '开始工作', steps: [{ hostId: C, type: 'launch', value: 'editor', token: 'must-not-copy' }] };
async function until(check) { for (let i = 0; i < 300; i++) { if (await check()) return; await new Promise(done => setTimeout(done, 4)); } throw new Error('archive state did not settle'); }
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-scene-archive-')), instances = [], calls = [];
  const retirement = await createSceneRetirement({ dataDir });
  const jobs = async extra => { const value = await createSceneJobs({ dataDir, hostId: C, retirement, authorize: async () => true, ownerExists: () => true,
    execute: async (...args) => { calls.push(args); return { ok: true }; }, ...extra }); instances.push(value); return value; };
  try { await fn({ dataDir, retirement, jobs, calls, instances }); }
  finally { await Promise.all(instances.map(value => value.close())); await retirement.close(); await rm(dataDir, { recursive: true, force: true }); }
}

test('archiving preserves a complete owner-only export and blocks old job/request IDs after restart', async () => temporary(async ({ jobs, calls, retirement, dataDir }) => {
  const service = await jobs(), input = { requestId: id(), jobId: id(), scene };
  const { job } = await service.start(OWNER, input); await until(() => service.get(OWNER, job.id).job.status === 'succeeded');
  const archive = { requestId: id(), ids: [job.id] };
  assert.equal((await service.archive(OWNER, archive)).archived, 1);
  assert.equal(service.list(OWNER).jobs.length, 0);
  assert.equal(retirement.has(retirementKey('job', job.id)), true);
  const exportData = await service.getArchive(OWNER, archive.requestId), text = JSON.stringify(exportData);
  assert.equal(exportData.items[0].scene.name, '开始工作');
  assert(!text.includes('must-not-copy')); assert(!text.includes('retirementKeys')); assert(!text.includes(input.requestId));
  assert.equal((await service.listArchives('tablet-two')).total, 0);
  await assert.rejects(service.getArchive('tablet-two', archive.requestId), { status: 404 });
  await service.archive(OWNER, archive); assert.equal((await service.listArchives(OWNER)).total, 1, 'archive retry does not duplicate files');
  await service.close();
  const reloadedIndex = await createSceneRetirement({ dataDir }), restarted = await jobs({ retirement: reloadedIndex });
  await assert.rejects(restarted.start(OWNER, input), { status: 409 });
  await assert.rejects(restarted.start(OWNER, { ...input, requestId: id() }), { status: 409 });
  await assert.rejects(restarted.start(OWNER, { ...input, jobId: id() }), { status: 409 });
  assert.equal(calls.length, 1);
  assert.equal((await restarted.cancel(OWNER, { jobId: job.id, requestId: id() })).cancelled, true);
  await reloadedIndex.close();
}));

test('active tasks cannot be archived; another pairing cannot archive their records', async () => temporary(async ({ jobs }) => {
  const service = await jobs(), { job } = await service.start(OWNER, { requestId: id(), scene: { ...scene, steps: [{ hostId: C, type: 'wait', value: 60 }] } });
  await assert.rejects(service.archive('tablet-two', { requestId: id(), ids: [job.id] }), { status: 404 });
  await assert.rejects(service.archive(OWNER, { requestId: id(), ids: [job.id] }), /已结束/);
  await service.control(OWNER, job.id, { action: 'stop' });
  await until(() => service.get(OWNER, job.id).job.steps[0].status !== 'running');
  assert.equal((await service.archive(OWNER, { requestId: id(), ids: [job.id] })).archived, 1);
}));

test('a valid 200-task persisted history can release capacity without making any archived request executable again', async () => temporary(async ({ jobs, dataDir, calls }) => {
  const first = await jobs(), { job } = await first.start(OWNER, { requestId: id(), scene });
  await until(() => first.get(OWNER, job.id).job.status === 'succeeded'); await first.close();
  const filename = path.join(dataDir, 'scene-jobs.json'), snapshot = JSON.parse(await readFile(filename, 'utf8')), prototype = snapshot.jobs[0];
  snapshot.jobs = Array.from({ length: 200 }, () => ({ ...structuredClone(prototype), id: id(), requestId: id() }));
  await atomicSceneJSON(filename, snapshot);
  const service = await jobs(), next = { requestId: id(), scene };
  assert.equal(service.list(OWNER).jobs.length, 200);
  await assert.rejects(service.start(OWNER, next), { status: 409 });
  const retired = snapshot.jobs.slice(0, 10); await service.archive(OWNER, { requestId: id(), ids: retired.map(value => value.id) });
  const accepted = await service.start(OWNER, next); await until(() => service.get(OWNER, accepted.job.id).job.status === 'succeeded');
  await assert.rejects(service.start(OWNER, { jobId: retired[0].id, requestId: retired[0].requestId, scene }), { status: 409 });
  assert.equal(calls.length, 2, 'restoring/archiving history never launches its recorded actions');
}));

test('failure to save replay protection keeps original task records; a durable backup supports a safe idempotent retry', async () => temporary(async ({ jobs, dataDir, calls }) => {
  let fail = true;
  const retirement = await createSceneRetirement({ dataDir, writeState: async value => {
    if (fail) throw new Error('retirement disk full');
    await atomicSceneJSON(path.join(dataDir, 'scene-retired.json'), value);
  } });
  const service = await jobs({ retirement }), input = { requestId: id(), scene }, { job } = await service.start(OWNER, input);
  await until(() => service.get(OWNER, job.id).job.status === 'succeeded');
  const request = { requestId: id(), ids: [job.id] };
  await assert.rejects(service.archive(OWNER, request), /disk full/);
  assert.equal(service.list(OWNER).jobs.length, 1); assert.equal((await service.listArchives(OWNER)).total, 1);
  assert.equal(retirement.summary().count, 0);
  assert.equal((await service.start(OWNER, input)).job.id, job.id);
  fail = false; await service.archive(OWNER, request);
  assert.equal(service.list(OWNER).jobs.length, 0); assert.equal(calls.length, 1);
  await retirement.close();
}));

test('failure of hot-record removal preserves both backup and replay protection until restart/retry', async () => temporary(async ({ jobs, dataDir }) => {
  let denyRemoval = false;
  const service = await jobs({ writeState: async value => {
    if (denyRemoval && !value.jobs.length) throw new Error('main record disk failure');
    await atomicSceneJSON(path.join(dataDir, 'scene-jobs.json'), value);
  } });
  const input = { requestId: id(), scene }, { job } = await service.start(OWNER, input);
  await until(() => service.get(OWNER, job.id).job.status === 'succeeded'); denyRemoval = true;
  const archive = { requestId: id(), ids: [job.id] };
  await assert.rejects(service.archive(OWNER, archive), { status: 503 });
  assert.equal(service.list(OWNER).jobs.length, 1);
  await service.close();
  const restarted = await jobs({ retirement: await createSceneRetirement({ dataDir }) });
  await restarted.archive(OWNER, archive);
  assert.equal(restarted.list(OWNER).jobs.length, 0);
  await assert.rejects(restarted.start(OWNER, input), { status: 409 });
}));

test('cancelled IDs compact into exact hashes instead of reaching a lifetime 200-request ceiling', async () => temporary(async ({ jobs, dataDir }) => {
  const service = await jobs(), ids = Array.from({ length: 130 }, id);
  for (const jobId of ids) await service.cancel(OWNER, { jobId, requestId: id() });
  const disk = JSON.parse(await readFile(path.join(dataDir, 'scene-jobs.json'), 'utf8'));
  assert.equal(disk.cancelled.length, 2);
  await service.close(); const restarted = await jobs({ retirement: await createSceneRetirement({ dataDir }) });
  await assert.rejects(restarted.start(OWNER, { requestId: id(), jobId: ids[0], scene }), { status: 409 });
  assert.equal((await restarted.cancel(OWNER, { jobId: ids[0], requestId: id() })).cancelled, true);
}));

test('revoked delegation groups archive receipts and refuse a reissued scope for the retired task', async () => temporary(async ({ dataDir, retirement, calls, instances }) => {
  const targetKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), coordinator = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const target = await createScenePeer({ dataDir, hostId: T, privateKey: targetKeys.privateKey, ownerExists: () => true, retirement,
    execute: async (...args) => { calls.push(args); return { ok: true }; } }); instances.push(target);
  const input = { requestId: id(), jobId: id(), coordinatorId: C, coordinatorKey: coordinator.publicKey.export({ format: 'jwk' }),
    expiresAt: new Date(Date.now() + 60000).toISOString(), scope: [{ index: 0, attempt: 1, step: { type: 'launch', value: 'editor' } }] };
  const { credential } = await target.issue(OWNER, input);
  const message = op => signSceneEnvelope({ version: 1, kind: 'request', from: C, to: T, grantId: credential.payload.id, jobId: input.jobId, nonce: id(), at: Date.now(), op, index: 0, attempt: 1 }, coordinator.privateKey);
  await target.handle(message('execute')); await until(async () => (await target.handle(message('status'))).payload.result.status === 'succeeded');
  await assert.rejects(target.archive(OWNER, { requestId: id(), ids: [credential.payload.id] }), /未撤销/);
  await target.revoke(OWNER, credential.payload.id);
  const request = { requestId: id(), ids: [credential.payload.id] }; await target.archive(OWNER, request);
  assert.equal(target.list(OWNER).grants.length, 0);
  const exported = await target.getArchive(OWNER, request.requestId);
  assert.equal(exported.items[0].receipts[0].status, 'succeeded'); assert(!JSON.stringify(exported).includes('signature'));
  await assert.rejects(target.issue(OWNER, { ...input, requestId: id() }), { status: 409 });
  await assert.rejects(target.handle(message('execute')), { status: 403 });
  assert.equal(calls.length, 1);
  await target.issue(OWNER, { ...input, requestId: id(), jobId: id() });
}));

test('corrupt replay index is preserved and disables new background execution, while stop/history stay available', async () => temporary(async ({ dataDir, jobs }) => {
  const filename = path.join(dataDir, 'scene-retired.json'); await writeFile(filename, '{preserve-corruption');
  const retirement = await createSceneRetirement({ dataDir }), service = await jobs({ retirement });
  assert.match(service.list(OWNER).error, /原文件已保留/);
  await assert.rejects(service.start(OWNER, { requestId: id(), scene }), { status: 503 });
  assert.equal((await service.cancel(OWNER, { jobId: id(), requestId: id() })).cancelled, true);
  assert.equal(await readFile(filename, 'utf8'), '{preserve-corruption');
}));

test('retrying a failed scope archive cannot remove a newly authorized attempt omitted by the earlier backup', async () => temporary(async ({ dataDir, instances, calls }) => {
  let deny = true;
  const retirement = await createSceneRetirement({ dataDir, writeState: async value => {
    if (deny) throw new Error('retirement disk full'); await atomicSceneJSON(path.join(dataDir, 'scene-retired.json'), value);
  } });
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), coordinator = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const target = await createScenePeer({ dataDir, hostId: T, privateKey: keys.privateKey, retirement, ownerExists: () => true,
    execute: async () => { calls.push('executed'); return { ok: true }; } }); instances.push(target);
  const jobId = id(), issue = attempt => target.issue(OWNER, { requestId: id(), jobId, coordinatorId: C, coordinatorKey: coordinator.publicKey.export({ format: 'jwk' }),
    expiresAt: new Date(Date.now() + 60000).toISOString(), scope: [{ index: 0, attempt, step: { type: 'launch', value: 'editor' } }] });
  const first = await issue(1); await target.revoke(OWNER, first.credential.payload.id);
  const archive = { requestId: id(), ids: [first.credential.payload.id] };
  await assert.rejects(target.archive(OWNER, archive), /disk full/);
  const second = await issue(2), message = op => signSceneEnvelope({ version: 1, kind: 'request', from: C, to: T, grantId: second.credential.payload.id, jobId,
    nonce: id(), at: Date.now(), op, index: 0, attempt: 2 }, coordinator.privateKey);
  await target.handle(message('execute')); await until(async () => (await target.handle(message('status'))).payload.result.status === 'succeeded');
  deny = false;
  await assert.rejects(target.archive(OWNER, archive), /范围.*改变/);
  assert.equal(target.list(OWNER).grants.length, 2);
  await target.revoke(OWNER, second.credential.payload.id);
  await assert.rejects(target.archive(OWNER, archive), /范围.*增加/);
  const fresh = { requestId: id(), ids: [second.credential.payload.id] }; await target.archive(OWNER, fresh);
  assert.equal((await target.getArchive(OWNER, fresh.requestId)).items[0].receipts[0].attempt, 2);
  assert.equal(calls.length, 1); await retirement.close();
}));

test('archives paginate within the paired owner and downloads omit internal retirement hashes', async () => temporary(async ({ dataDir }) => {
  const archives = await createSceneArchives({ dataDir, kind: 'tasks' });
  for (let i = 0; i < 22; i++) await archives.save(OWNER, id(), [i], [{ name: 'record-' + i }], [retirementKey('job', String(i))]);
  const first = await archives.list(OWNER); assert.equal(first.archives.length, 20); assert(first.next);
  const second = await archives.list(OWNER, first.next); assert.equal(second.archives.length, 2); assert.equal(second.next, null);
  assert.equal((await archives.list('another-tablet')).total, 0);
  assert(!JSON.stringify(await archives.get(OWNER, first.archives[0].id)).includes('retirementKeys'));
  assert.equal((await readdir(path.join(dataDir, 'scene-history', 'tasks'))).length, 22);
}));
