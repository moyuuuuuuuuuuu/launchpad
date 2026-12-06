import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSceneJobs } from '../scene-jobs.mjs';

const hostId = 'computer-one', owner = 'tablet-one';
const scene = (steps = [{ type: 'launch', value: 'editor', hostId }], extra = {}) => ({ id: 'scene-one', name: '开始工作', icon: 'zap', policy: 'pause', steps, ...extra });
const request = (value, requestId = 'start-request-0001') => ({ scene: value, requestId });
const control = (action, requestId = `${action}-request-0001`, extra = {}) => ({ action, requestId, ...extra });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(check) {
  for (let i = 0; i < 300; i++) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('task state did not settle');
}
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-scene-jobs-'));
  const instances = [], calls = [], owners = new Set([owner, 'tablet-two']);
  let pro = true;
  const create = async (extra = {}) => {
    const jobs = await createSceneJobs({ dataDir, hostId, authorize: async () => pro, ownerExists: id => owners.has(id),
      execute: async (...args) => { calls.push(args); return { ok: true }; }, ...extra });
    instances.push(jobs); return jobs;
  };
  try { await fn({ create, dataDir, calls, owners, setPro: value => { pro = value; } }); }
  finally { await Promise.all(instances.map(jobs => jobs.close())); await rm(dataDir, { recursive: true, force: true }); }
}
const finished = (jobs, id) => until(() => jobs.get(owner, id).job.status === 'succeeded');

test('persists a copied typed scene before invoking the OS and completes in order', async () => temporary(async ({ create, dataDir, calls }) => {
  const jobs = await create({ execute: async (...args) => {
    const disk = JSON.parse(await readFile(path.join(dataDir, 'scene-jobs.json'), 'utf8'));
    const current = disk.jobs[0];
    assert.equal(current.steps[current.cursor].status, 'running');
    calls.push(args); return { ok: true, unexpectedSecret: 'never-stored' };
  } });
  const input = scene([{ type: 'launch', value: 'editor', hostId, token: 'never-copy' }, { type: 'volume', value: 30, hostId }]);
  const { job } = await jobs.start(owner, request(input), '我的平板');
  input.steps[0].value = 'changed-later';
  await finished(jobs, job.id);
  assert.deepEqual(calls.map(args => args[1].step.type), ['launch', 'volume']);
  assert.equal(calls[0][1].step.value, 'editor');
  assert(jobs.get(owner, job.id).job.steps.every(step => step.status === 'succeeded'));
  const text = await readFile(path.join(dataDir, 'scene-jobs.json'), 'utf8');
  assert(!text.includes('never-'));
  assert.equal((await stat(path.join(dataDir, 'scene-jobs.json'))).mode & 0o777, 0o600);
}));

test('concurrent repeated starts execute once; changed content cannot reuse the request ID', async () => temporary(async ({ create, calls, setPro }) => {
  const jobs = await create();
  const results = await Promise.all(Array.from({ length: 8 }, () => jobs.start(owner, request(scene()))));
  assert.equal(new Set(results.map(result => result.job.id)).size, 1);
  await finished(jobs, results[0].job.id);
  assert.equal(calls.length, 1);
  await assert.rejects(jobs.start(owner, request(scene(undefined, { name: 'other' }))), /已经用于/);
  setPro(false);
  assert.equal((await jobs.start(owner, request(scene()))).job.id, results[0].job.id, 'safe idempotent read does not need renewed rights');
}));

test('new jobs require strict Pro, live owner, valid typed inputs and local host scope', async () => temporary(async ({ create, calls, setPro, owners }) => {
  const jobs = await create();
  for (const value of [false, 'true', 1]) { setPro(value); await assert.rejects(jobs.start(owner, request(scene())), /Pro/); }
  setPro(true);
  await assert.rejects(jobs.start(owner, request(scene([{ type: 'launch', value: 'editor', hostId: 'another-computer' }]))), /跨电脑/);
  await assert.rejects(jobs.start(owner, request(scene([{ type: 'shell', value: 'touch /tmp/no', hostId }]))), /操作/);
  await assert.rejects(jobs.start(owner, request(scene(), 'short')), /独立/);
  owners.delete(owner);
  await assert.rejects(jobs.start(owner, request(scene())), /撤销/);
  assert.equal(calls.length, 0);
}));

test('history and controls are isolated by pairing; a computer runs only one unsettled scene', async () => temporary(async ({ create }) => {
  const jobs = await create();
  const { job } = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }])));
  assert.equal(jobs.list('tablet-two').jobs.length, 0);
  assert.throws(() => jobs.get('tablet-two', job.id), { status: 404 });
  await assert.rejects(jobs.control('tablet-two', job.id, control('stop')), { status: 404 });
  await assert.rejects(jobs.start('tablet-two', request(scene())), { status: 409 });
  const publicJob = jobs.get(owner, job.id).job;
  for (const key of ['owner', 'requestId', 'fingerprint', 'controls']) assert(!(key in publicJob));
  await jobs.control(owner, job.id, control('stop'));
}));

test('pause preserves a returning operation result and prevents the next operation; expiry still allows stop', async () => temporary(async ({ create, calls, setPro }) => {
  const pending = deferred();
  const jobs = await create({ execute: async (...args) => { calls.push(args); return pending.promise; } });
  try {
    const { job } = await jobs.start(owner, request(scene([{ type: 'launch', value: 'editor', hostId }, { type: 'lock', hostId }])));
    await until(() => calls.length === 1);
    await jobs.control(owner, job.id, control('pause'));
    await assert.rejects(jobs.control(owner, job.id, control('resume')), /尚未返回/);
    pending.resolve({ ok: true });
    await until(() => jobs.get(owner, job.id).job.cursor === 1);
    assert.equal(jobs.get(owner, job.id).job.status, 'paused');
    assert.equal(calls.length, 1);
    setPro(false);
    await assert.rejects(jobs.control(owner, job.id, control('resume')), /Pro/);
    assert.equal((await jobs.control(owner, job.id, control('stop'))).job.status, 'stopped');
    assert.equal((await jobs.control(owner, job.id, control('stop'))).job.status, 'stopped');
  } finally { pending.resolve(); }
}));

test('waiting is cancellable, does not invoke the OS and resumes only on explicit request', async () => temporary(async ({ create, calls }) => {
  const jobs = await create();
  const { job } = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }, { type: 'lock', hostId }])));
  await until(() => jobs.get(owner, job.id).job.steps[0].status === 'running');
  await jobs.control(owner, job.id, control('pause'));
  await until(() => jobs.get(owner, job.id).job.steps[0].status === 'pending');
  assert.equal(calls.length, 0);
  await jobs.control(owner, job.id, control('resume'));
  await until(() => jobs.get(owner, job.id).job.steps[0].attempts === 2);
  await jobs.control(owner, job.id, control('stop'));
  assert.equal(calls.length, 0);
}));

test('failed steps require explicit repeat confirmation; duplicate retry controls never repeat again', async () => temporary(async ({ create, calls }) => {
  const jobs = await create({ execute: async (...args) => { calls.push(args); if (calls.length <= 2) throw new Error('权限被拒绝'); return { ok: true }; } });
  const { job } = await jobs.start(owner, request(scene()));
  await until(() => jobs.get(owner, job.id).job.status === 'failed');
  await assert.rejects(jobs.control(owner, job.id, control('resume')), /可能已经/);
  await assert.rejects(jobs.control(owner, job.id, control('retry')), /确认允许/);
  const retry = control('retry', 'retry-request-0001', { confirmRepeat: true });
  await jobs.control(owner, job.id, retry);
  await until(() => jobs.get(owner, job.id).job.status === 'failed' && calls.length === 2);
  await jobs.control(owner, job.id, retry);
  assert.equal(calls.length, 2);
  await assert.rejects(jobs.control(owner, job.id, control('skip', retry.requestId)), /用于其他操作/);
  await jobs.control(owner, job.id, control('retry', 'retry-request-0002', { confirmRepeat: true }));
  await finished(jobs, job.id);
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map(args => args[1].key)).size, 3);
}));

test('skip policy records an error and continues without retrying the failed operation', async () => temporary(async ({ create, calls }) => {
  const jobs = await create({ execute: async (...args) => { calls.push(args); if (calls.length === 1) throw new Error('目标已移除'); return { ok: true }; } });
  const { job } = await jobs.start(owner, request(scene([{ type: 'launch', value: 'gone', hostId }, { type: 'lock', hostId }], { policy: 'skip' })));
  await finished(jobs, job.id);
  const result = jobs.get(owner, job.id).job;
  assert.equal(result.steps[0].status, 'skipped');
  assert.equal(result.steps[0].error, '目标已移除');
  assert.equal(calls.length, 2);
}));

test('restart preserves an uncertain operation and never automatically replays it', async () => temporary(async ({ create, calls }) => {
  const pending = deferred();
  const original = await create({ execute: async (...args) => { calls.push(args); return pending.promise; } });
  try {
    const { job } = await original.start(owner, request(scene()));
    await until(() => calls.length === 1);
    const closing = original.close(); pending.resolve({ ok: true }); await closing;
    const recovered = await create();
    assert.equal(recovered.get(owner, job.id).job.status, 'interrupted');
    assert.equal(recovered.get(owner, job.id).job.steps[0].status, 'unknown');
    assert.equal(calls.length, 1);
    await assert.rejects(recovered.control(owner, job.id, control('resume')), /可能已经/);
    await recovered.control(owner, job.id, control('skip'));
    assert.equal(recovered.get(owner, job.id).job.status, 'succeeded');
    assert.equal(calls.length, 1);
  } finally { pending.resolve(); }
}));

test('restart restores paused progress and idempotent request/control records', async () => temporary(async ({ create, calls }) => {
  const jobs = await create();
  const { job } = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }])));
  await jobs.control(owner, job.id, control('pause'));
  await until(() => jobs.get(owner, job.id).job.steps[0].status === 'pending');
  await jobs.close();
  const recovered = await create();
  assert.equal(recovered.get(owner, job.id).job.status, 'paused');
  assert.equal((await recovered.start(owner, request(scene([{ type: 'wait', value: 60, hostId }])))).job.id, job.id);
  assert.equal((await recovered.control(owner, job.id, control('pause'))).job.status, 'paused');
  assert.equal(calls.length, 0);
}));

test('storage failure before the intent prevents any OS call; original record remains recoverable', async () => temporary(async ({ create, calls, dataDir }) => {
  let writes = 0;
  const jobs = await create({ writeState: async next => {
    if (++writes === 2) throw new Error('disk full');
    await writeFile(path.join(dataDir, 'scene-jobs.json'), JSON.stringify(next));
  } });
  const { job } = await jobs.start(owner, request(scene()));
  await until(() => jobs.list(owner).error);
  assert.equal(calls.length, 0);
  assert.equal(jobs.get(owner, job.id).job.status, 'interrupted');
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'scene-jobs.json'), 'utf8')).jobs[0].status, 'queued');
  const stop = await jobs.control(owner, job.id, control('stop'));
  assert.equal(stop.persisted, false);
  assert.equal(jobs.get(owner, job.id).job.status, 'stopped');
  assert.equal(jobs.get(owner, job.id).job.persisted, false);
  await assert.rejects(jobs.start(owner, request(scene(), 'start-request-0002')), { status: 503 });
}));

test('lost result persistence halts subsequent steps and restarts with an unknown result', async () => temporary(async ({ create, calls, dataDir }) => {
  let writes = 0;
  const jobs = await create({ writeState: async next => {
    if (++writes === 3) throw new Error('disk full after OS operation');
    await writeFile(path.join(dataDir, 'scene-jobs.json'), JSON.stringify(next));
  } });
  const { job } = await jobs.start(owner, request(scene([{ type: 'lock', hostId }, { type: 'launch', value: 'editor', hostId }])));
  await until(() => jobs.list(owner).error);
  assert.equal(calls.length, 1);
  await jobs.close();
  const recovered = await create();
  assert.equal(recovered.get(owner, job.id).job.steps[0].status, 'unknown');
  assert.equal(calls.length, 1);
  await recovered.control(owner, job.id, control('stop'));
}));

test('corrupt or mismatched records are preserved and disable only background jobs', async () => temporary(async ({ create, dataDir }) => {
  const file = path.join(dataDir, 'scene-jobs.json'), original = '{bad-json-preserve';
  await writeFile(file, original);
  const jobs = await create();
  assert.match(jobs.list(owner).error, /原文件已保留/);
  await assert.rejects(jobs.start(owner, request(scene())), { status: 503 });
  assert.equal(await readFile(file, 'utf8'), original);
}));

test('revocation stops queued follow-up work and retains the current operation result', async () => temporary(async ({ create, calls, owners }) => {
  const pending = deferred();
  const jobs = await create({ execute: async (...args) => { calls.push(args); return pending.promise; } });
  try {
    const { job } = await jobs.start(owner, request(scene([{ type: 'launch', value: 'editor', hostId }, { type: 'lock', hostId }])));
    await until(() => calls.length === 1);
    await jobs.revoke(owner); owners.delete(owner); pending.resolve({ ok: true });
    await until(() => jobs.get(owner, job.id).job.cursor === 1);
    assert.equal(jobs.get(owner, job.id).job.status, 'stopped');
    assert.equal(calls.length, 1);
  } finally { pending.resolve(); }
}));

test('revocation wins over a concurrent start waiting for the authorization result', async () => temporary(async ({ create, calls }) => {
  const pending = deferred(), checking = deferred();
  const jobs = await create({ authorize: async () => { checking.resolve(); return pending.promise; } });
  try {
    const starting = jobs.start(owner, request(scene()));
    await checking.promise;
    const revoking = jobs.revoke(owner);
    pending.resolve(true);
    await assert.rejects(starting, { status: 401 });
    await revoking;
    assert.equal(calls.length, 0);
    assert.equal(jobs.list(owner).jobs.length, 0);
  } finally { pending.resolve(false); }
}));

test('revocation remains effective and lets pairing revocation proceed when the job file cannot be written', async () => temporary(async ({ create, calls, dataDir }) => {
  const jobs = await create({ writeState: async next => {
    if (next.jobs.some(job => job.status === 'stopped')) throw new Error('job disk failure');
    await writeFile(path.join(dataDir, 'scene-jobs.json'), JSON.stringify(next));
  } });
  const { job } = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }, { type: 'lock', hostId }])));
  const result = await jobs.revoke(owner);
  assert.match(result.error, /无法保存/);
  assert.equal(jobs.get(owner, job.id).job.status, 'stopped');
  assert.equal(jobs.get(owner, job.id).job.persisted, false);
  assert.equal(calls.length, 0);
}));

test('durable cancellation reserves an unknown job ID so delayed or changed start requests cannot execute after restart', async () => temporary(async ({ create, calls }) => {
  const jobs = await create(), jobId = 'e'.repeat(32), cancellation = { jobId, requestId: 'cancel-request-0001' };
  assert.equal((await jobs.cancel(owner, cancellation)).cancelled, true);
  assert.equal((await jobs.cancel(owner, cancellation)).cancelled, true);
  await assert.rejects(jobs.cancel('tablet-two', cancellation), { status: 404 });
  await assert.rejects(jobs.start(owner, { ...request(scene()), jobId }), { status: 409 });
  await jobs.close();
  const recovered = await create();
  await assert.rejects(recovered.start(owner, { ...request(scene(), 'changed-start-0001'), jobId }), { status: 409 });
  assert.equal(calls.length, 0);
}));

test('cancelling a possibly accepted job stops it without Pro and rejects other owners', async () => temporary(async ({ create, calls, setPro }) => {
  const jobs = await create();
  const { job } = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }, { type: 'lock', hostId }])));
  const input = { jobId: job.id, requestId: 'cancel-request-0001' };
  await assert.rejects(jobs.cancel('tablet-two', input), { status: 404 });
  setPro(false);
  assert.equal((await jobs.cancel(owner, input)).job.status, 'stopped');
  assert.equal(calls.length, 0);
}));

test('stale progress preconditions cannot retry a different step or attempt after a delayed user action', async () => temporary(async ({ create, calls }) => {
  const jobs = await create({ execute: async (...args) => { calls.push(args); throw new Error('native failed'); } });
  const { job } = await jobs.start(owner, request(scene()));
  await until(() => jobs.get(owner, job.id).job.status === 'failed');
  for (const extra of [{ expectedCursor: 1, expectedAttempt: 1 }, { expectedCursor: 0, expectedAttempt: 0 }])
    await assert.rejects(jobs.control(owner, job.id, control('retry', 'retry-stale-0001', { confirmRepeat: true, ...extra })), { status: 409 });
  assert.equal(calls.length, 1);
  await jobs.control(owner, job.id, control('retry', 'retry-fresh-0001', { confirmRepeat: true, expectedCursor: 0, expectedAttempt: 1 }));
  await until(() => calls.length === 2 && jobs.get(owner, job.id).job.status === 'failed');
}));

test('cancelling an old completed task cannot interrupt another task waiting on that computer', async () => temporary(async ({ create, calls }) => {
  const jobs = await create(), first = await jobs.start(owner, request(scene()));
  await finished(jobs, first.job.id);
  const second = await jobs.start(owner, request(scene([{ type: 'wait', value: 60, hostId }, { type: 'lock', hostId }]), 'start-request-0002'));
  await until(() => jobs.get(owner, second.job.id).job.steps[0].status === 'running');
  await jobs.cancel(owner, { jobId: first.job.id, requestId: 'cancel-request-0001' });
  // Flush queued settlement without waiting for the full one-minute operation.
  await new Promise(done => setTimeout(done, 20));
  assert.equal(jobs.get(owner, second.job.id).job.cursor, 0);
  assert.equal(jobs.get(owner, second.job.id).job.steps[0].status, 'running');
  assert.equal(calls.length, 1);
  await jobs.control(owner, second.job.id, control('stop'));
}));
