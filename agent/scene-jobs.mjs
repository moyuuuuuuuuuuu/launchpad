import { readFile, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { validateScenes } from './commands.mjs';
import { operationError } from './errors.mjs';
import { createSceneRetirement, retirementKey } from './scene-retirement.mjs';
import { createSceneArchives } from './scene-archives.mjs';

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const TERMINAL = new Set(['succeeded', 'stopped']);
const JOB_STATES = new Set(['queued', 'running', 'paused', 'failed', 'interrupted', ...TERMINAL]);
const STEP_STATES = new Set(['pending', 'running', 'succeeded', 'failed', 'unknown', 'skipped']);
const MAX_JOBS = 200;
const clone = value => structuredClone(value);
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function identifier(value) { if (typeof value !== 'string' || !ID.test(value)) fail('任务或设备标识无效'); return value; }
function time(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value; }

/** Persistent, owner-scoped executor. Cross-computer calls require scoped, signed delegation. */
export async function createSceneJobs({ dataDir, hostId, execute, authorize, ownerExists,
  now = () => new Date().toISOString(), writeState, peer, retirement }) {
  identifier(hostId);
  retirement ||= await createSceneRetirement({ dataDir });
  const archives = await createSceneArchives({ dataDir, kind: 'tasks' });
  const filename = path.join(dataDir, 'scene-jobs.json');
  let state = { schema: 1, hostId, jobs: [], cancelled: [] }, storageError = '', closed = false;
  const volatileStops = new Set();
  const revokedOwners = new Set();
  const ownerActive = owner => !revokedOwners.has(owner) && ownerExists(owner);
  let queue = Promise.resolve(), worker = null, waitController = null, waitJobId = null;
  const interruptJob = id => { if (waitJobId === id) waitController?.abort(); };
  const cleanupTasks = new Set();
  const serialize = task => {
    const result = queue.catch(() => {}).then(task);
    queue = result;
    return result;
  };
  function validate(loaded) {
    if (loaded?.schema !== 1 || loaded.hostId !== hostId || !Array.isArray(loaded.jobs) || loaded.jobs.length > MAX_JOBS) throw new Error('任务记录无效');
    const ids = new Set(), requests = new Set();
    for (const job of loaded.jobs) {
      identifier(job.id); identifier(job.owner); identifier(job.requestId);
      const key = `${job.owner}:${job.requestId}`;
      if (ids.has(job.id) || requests.has(key) || !JOB_STATES.has(job.status) || !time(job.createdAt) || !time(job.updatedAt) ||
        typeof job.client !== 'string' || job.client.length > 60 || !Array.isArray(job.steps) || !Array.isArray(job.controls) || job.controls.length > 128) throw new Error('任务记录无效');
      ids.add(job.id); requests.add(key);
      const [scene] = validateScenes([job.scene]);
      if (fingerprint(scene) !== job.fingerprint || job.steps.length !== scene.steps.length ||
        !Number.isInteger(job.cursor) || job.cursor < 0 || job.cursor > job.steps.length) throw new Error('任务场景无效');
      for (const step of job.steps) if (!STEP_STATES.has(step.status) || !Number.isInteger(step.attempts) || step.attempts < 0 || step.attempts > 100 ||
        typeof step.error !== 'string' || step.error.length > 240) throw new Error('任务步骤无效');
      const controlIds = new Set();
      for (const control of job.controls) {
        identifier(control.id);
        if (controlIds.has(control.id) || !/^[a-f0-9]{64}$/.test(control.fingerprint)) throw new Error('控制记录无效');
        controlIds.add(control.id);
      }
      if (job.steps.slice(0, job.cursor).some(step => !['succeeded', 'skipped'].includes(step.status)) ||
        job.steps.slice(job.cursor + 1).some(step => step.status !== 'pending') ||
        (job.status === 'succeeded' && job.cursor !== job.steps.length)) throw new Error('任务进度无效');
      job.scene = scene;
      if (scene.steps.some(step => step.type !== 'wait' && step.hostId !== hostId)) {
        if (!peer) throw new Error('跨电脑执行模块不可用');
        job.delegations = peer.prepare({ jobId: job.id, scene, delegations: job.delegations, required: [], allowExpired: true });
      } else job.delegations = [];
    }
    if (loaded.jobs.filter(job => !TERMINAL.has(job.status)).length > 1) throw new Error('任务并发记录无效');
    loaded.cancelled ??= [];
    if (!Array.isArray(loaded.cancelled) || loaded.cancelled.length > MAX_JOBS) throw new Error('取消记录无效');
    const cancelledIds = new Set();
    for (const record of loaded.cancelled) {
      identifier(record.owner); identifier(record.requestId);
      if (!/^[a-f0-9]{32}$/.test(record.jobId) || cancelledIds.has(record.jobId) || ids.has(record.jobId) || !time(record.at)) throw new Error('取消记录无效');
      cancelledIds.add(record.jobId);
    }
    return loaded;
  }
  async function atomicWrite(next) {
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    let handle;
    try {
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(next));
      await handle.sync();
      await handle.close(); handle = null;
      await rename(temporary, filename);
    } finally { await handle?.close(); await rm(temporary, { force: true }); }
  }
  async function persist(next) {
    if (storageError) fail(storageError, 503);
    try { await (writeState || atomicWrite)(clone(next)); state = next; }
    catch {
      storageError = '任务记录无法保存，已停止继续执行；请保留数据文件并检查电脑存储后重启控制端';
      waitController?.abort();
      fail(storageError, 503);
    }
  }
  try {
    const text = await readFile(filename, 'utf8');
    if (Buffer.byteLength(text) > 24000000) throw new Error('任务记录过大');
    state = validate(JSON.parse(text));
    let changed = false;
    for (const job of state.jobs) {
      if (['queued', 'running'].includes(job.status)) { job.status = 'interrupted'; changed = true; }
      for (const step of job.steps) if (step.status === 'running') { step.status = 'unknown'; changed = true; }
    }
    if (changed) await persist(state);
  } catch (error) {
    if (error.code !== 'ENOENT') storageError ||= '任务记录无法读取，原文件已保留；后台执行已停用，请联系支持';
  }
  const visible = job => {
    const result = clone(job);
    delete result.fingerprint;
    delete result.owner;
    delete result.requestId;
    delete result.controls;
    delete result.delegations;
    result.targets = (job.delegations || []).map(value => ({ hostId: value.credential.payload.targetId, expiresAt: value.credential.payload.expiresAt }));
    if (storageError && !TERMINAL.has(result.status)) {
      result.status = 'interrupted';
      for (const step of result.steps) if (step.status === 'running') step.status = 'unknown';
    }
    if (volatileStops.has(job.id)) { result.status = 'stopped'; result.persisted = false; }
    return result;
  };
  const find = (owner, id) => {
    identifier(owner); identifier(id);
    const job = state.jobs.find(item => item.owner === owner && item.id === id);
    if (!job) fail('任务不存在或不属于此设备', 404);
    return job;
  };
  function checkStorage() { if (closed) fail('控制端正在关闭', 503); if (storageError) fail(storageError, 503); }
  async function requirePro(owner) { retirement.assertHealthy(); if ((await authorize(owner)) !== true) fail('后台执行需要此版本的 Pro 授权', 403); }
  function kick() {
    if (worker || closed || storageError) return;
    worker = run().catch(() => {}).finally(() => {
      worker = null;
      if (!closed && !storageError && state.jobs.some(job => ['queued', 'running'].includes(job.status))) kick();
    });
  }
  function revokeDelegations(job) {
    if (!peer || !job.delegations?.length || closed) return;
    const task = peer.stopDelegations(job.delegations).then(result => serialize(async () => {
      if (closed || storageError) return;
      const next = clone(state), current = next.jobs.find(item => item.id === job.id);
      current.revocation = result;
      await persist(next);
    })).catch(() => {}).finally(() => cleanupTasks.delete(task));
    cleanupTasks.add(task);
  }
  async function run() {
    while (!closed && !storageError) {
      const intent = await serialize(async () => {
        if (closed || storageError) return null;
        const current = state.jobs.find(job => ['queued', 'running'].includes(job.status));
        if (!current) return null;
        const next = clone(state), job = next.jobs.find(item => item.id === current.id);
        job.updatedAt = now();
        if (!ownerActive(job.owner)) { job.status = 'stopped'; await persist(next); return null; }
        if (job.cursor === job.steps.length) { job.status = 'succeeded'; await persist(next); return null; }
        const step = job.steps[job.cursor];
        if (step.status !== 'pending') { job.status = 'interrupted'; await persist(next); return null; }
        if (step.attempts >= 100) { step.status = 'failed'; step.error = '此步骤执行次数已达上限，请跳过或停止任务'; job.status = 'failed'; await persist(next); return null; }
        job.status = 'running'; step.status = 'running'; step.attempts++;
        await persist(next); // Intent must reach storage before invoking the OS.
        return { id: job.id, owner: job.owner, client: job.client, index: job.cursor, attempt: step.attempts, step: job.scene.steps[job.cursor], delegations: job.delegations || [] };
      });
      if (!intent) return;
      if (closed || storageError) return;
      // A pause/stop may have won the queue after the intent was written.
      const stillAllowed = await serialize(() => {
        const job = state.jobs.find(item => item.id === intent.id);
        return !closed && !storageError && job.status === 'running' && ownerActive(intent.owner);
      });
      let error = '', performed = false, outcomeUnknown = false;
      const remote = intent.step.type !== 'wait' && intent.step.hostId !== hostId;
      if (stillAllowed) {
        performed = true;
        try {
          if (intent.step.type === 'wait') {
            waitController = new AbortController(); waitJobId = intent.id;
            await delay(intent.step.value * 1000, undefined, { signal: waitController.signal });
          } else if (remote) {
            waitController = new AbortController(); waitJobId = intent.id;
            await peer.executeRemote({ ...intent, jobId: intent.id, signal: waitController.signal });
          } else await execute(intent.owner, { key: `job-${intent.id}-${intent.index}-${intent.attempt}`, step: intent.step }, intent.client);
        } catch (cause) {
          if (cause.name !== 'AbortError' || remote) error = operationError(cause, intent.step.type === 'launch' ? 'launch' : '');
          outcomeUnknown = remote && (cause.outcomeUnknown === true || cause.name === 'AbortError');
        }
        finally { waitController = null; waitJobId = null; }
      }
      if (closed || storageError) return; // Leave the persisted intent uncertain on restart.
      await serialize(async () => {
        if (closed || storageError) return;
        const next = clone(state), job = next.jobs.find(item => item.id === intent.id), step = job.steps[intent.index];
        job.updatedAt = now();
        if (!performed || (intent.step.type === 'wait' && job.status !== 'running')) {
          step.status = 'pending'; // Pausing a wait restarts its full duration on explicit resume.
          if (!performed) step.attempts--;
        } else if (outcomeUnknown) {
          step.status = 'unknown'; step.error = error;
          if (job.status !== 'stopped') job.status = 'interrupted';
        } else if (error) {
          step.error = error;
          if (job.scene.policy === 'skip') { step.status = 'skipped'; job.cursor++; }
          else { step.status = 'failed'; if (job.status !== 'stopped') job.status = 'failed'; }
        } else { step.status = 'succeeded'; job.cursor++; }
        if (job.cursor === job.steps.length && job.status === 'running') job.status = 'succeeded';
        await persist(next);
        if (job.status === 'succeeded') revokeDelegations(job);
      });
    }
  }
  return {
    list(owner) { identifier(owner); return { jobs: state.jobs.filter(job => job.owner === owner).map(visible).reverse(), error: storageError || retirement.summary().error, limit: MAX_JOBS }; },
    listArchives: (owner, before) => archives.list(owner, before),
    getArchive: (owner, id) => archives.get(owner, id),
    archive(owner, input) {
      return serialize(async () => {
        checkStorage(); identifier(owner); retirement.assertHealthy();
        if (!input || !/^[a-f0-9]{32}$/.test(input.requestId) || !Array.isArray(input.ids) || !input.ids.length || input.ids.length > 10 || input.ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) || new Set(input.ids).size !== input.ids.length) fail('请选择 1–10 个已结束任务归档');
        const ids = input.ids.slice().sort();
        let record = await archives.find(owner, input.requestId, ids);
        if (!record) {
          const jobs = ids.map(id => find(owner, id));
          for (const job of jobs) {
            if (!TERMINAL.has(job.status) || job.steps.some(step => step.status === 'running')) fail('只能归档已结束且当前步骤已返回的任务');
            if (job.delegations?.length && (!job.revocation || job.revocation.pending?.length) && job.delegations.some(value => Date.parse(value.credential.payload.expiresAt) > Date.parse(now()))) fail('目标电脑尚未确认撤销，请重试撤销或等待范围到期后归档');
          }
          record = await archives.save(owner, input.requestId, ids, jobs.map(visible), jobs.flatMap(job => [retirementKey('job', job.id), retirementKey('request', owner, job.requestId)]));
        }
        // A complete archive and exact retired IDs must precede removal of any hot record.
        await retirement.retire(record.retirementKeys);
        const next = clone(state); next.jobs = next.jobs.filter(job => !(job.owner === owner && ids.includes(job.id)));
        await persist(next);
        return { archived: record.items.length, archiveId: input.requestId };
      });
    },
    get(owner, id) { return { job: visible(find(owner, id)), error: storageError }; },
    start(owner, input, client = '') {
      return serialize(async () => {
        checkStorage(); identifier(owner);
        if (!input || typeof input !== 'object') fail('任务请求无效');
        identifier(input.requestId);
        if (input.requestId.length < 16) fail('请使用独立的任务请求编号');
        const [scene] = validateScenes([input.scene]);
        const digest = fingerprint(scene), existing = state.jobs.find(job => job.owner === owner && job.requestId === input.requestId);
        if (existing) { if (existing.fingerprint !== digest || (input.jobId !== undefined && input.jobId !== existing.id)) fail('此请求编号已经用于其他场景'); return { job: visible(existing) }; }
        retirement.assertHealthy();
        if (retirement.has(retirementKey('request', owner, input.requestId))) fail('此请求已归档，不会重新执行；请查看历史或创建新任务', 409);
        const remote = scene.steps.some(step => step.type !== 'wait' && step.hostId !== hostId);
        if (remote && (!peer || !/^[a-f0-9]{32}$/.test(input.jobId))) fail('跨电脑任务需要预留任务编号与单次步骤授权');
        if (input.jobId !== undefined && (typeof input.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(input.jobId))) fail('预留任务编号无效');
        const jobId = input.jobId || randomBytes(16).toString('hex');
        if (retirement.has(retirementKey('job', jobId))) fail('此任务编号已归档或取消，不会重新执行', 409);
        if (state.cancelled.some(record => record.jobId === jobId)) fail('此任务已经取消，迟到的提交不会执行', 409);
        if (state.jobs.some(job => job.id === jobId)) fail('任务编号已经使用', 409);
        const delegations = remote ? peer.prepare({ jobId, scene, delegations: input.delegations }) : [];
        if (!ownerActive(owner)) fail('配对已撤销', 401);
        await requirePro(owner);
        if (!ownerActive(owner)) fail('配对已撤销', 401);
        if (state.jobs.some(job => !TERMINAL.has(job.status))) fail('这台电脑有尚未结束的后台场景，请先处理或停止', 409);
        if (state.jobs.length >= MAX_JOBS) fail('后台任务记录已达上限，请联系支持导出与整理历史', 409);
        const at = now(), job = { id: jobId, owner, requestId: input.requestId, fingerprint: digest, delegations,
          client: String(client).slice(0, 60), scene, status: 'queued', cursor: 0,
          steps: scene.steps.map(() => ({ status: 'pending', attempts: 0, error: '' })), controls: [], createdAt: at, updatedAt: at };
        await persist({ ...state, jobs: [...state.jobs, job] });
        kick();
        return { job: visible(job) };
      });
    },
    cancel(owner, input) {
      return serialize(async () => {
        identifier(owner);
        if (!input || typeof input.jobId !== 'string' || !/^[a-f0-9]{32}$/.test(input.jobId) ||
          typeof input.requestId !== 'string' || !/^[\w-]{16,100}$/.test(input.requestId)) fail('取消请求无效');
        const current = state.jobs.find(job => job.id === input.jobId);
        const cancelled = state.cancelled.find(record => record.jobId === input.jobId);
        if ((current && current.owner !== owner) || (cancelled && cancelled.owner !== owner)) fail('任务不存在或不属于此设备', 404);
        if (cancelled) return { ok: true, cancelled: true, jobId: input.jobId };
        if (!current && retirement.has(retirementKey('job', input.jobId))) return { ok: true, cancelled: true, jobId: input.jobId };
        if (storageError && current) { volatileStops.add(current.id); interruptJob(current.id); revokeDelegations(current); fail(storageError, 503); }
        checkStorage();
        const next = clone(state);
        if (current) {
          const job = next.jobs.find(item => item.id === current.id);
          if (!TERMINAL.has(job.status)) { job.status = 'stopped'; job.updatedAt = now(); }
        } else {
          if (next.cancelled.length >= 128) {
            await retirement.retire(next.cancelled.map(record => retirementKey('job', record.jobId)));
            next.cancelled = [];
          }
          if (next.cancelled.length >= MAX_JOBS) fail('取消记录已达上限，请在电脑端整理任务历史', 409);
          next.cancelled.push({ owner, jobId: input.jobId, requestId: input.requestId, at: now() });
        }
        await persist(next);
        if (current) { interruptJob(current.id); revokeDelegations(current); }
        return { ok: true, cancelled: true, jobId: input.jobId, ...(current ? { job: visible(state.jobs.find(job => job.id === current.id)) } : {}) };
      });
    },
    control(owner, id, input) {
      return serialize(async () => {
        const current = find(owner, id);
        if (!input || !['pause', 'resume', 'retry', 'skip', 'stop', 'reconcile'].includes(input.action)) fail('任务操作无效');
        const { action } = input;
        let control;
        if (action !== 'stop') {
          identifier(input.requestId);
          if (input.requestId.length < 16) fail('请使用独立的任务控制编号');
          control = { id: input.requestId, fingerprint: fingerprint({ action, confirmRepeat: input.confirmRepeat === true, delegations: input.delegations, expectedCursor: input.expectedCursor, expectedAttempt: input.expectedAttempt }) };
          const previous = current.controls.find(item => item.id === control.id);
          if (previous) {
            if (previous.fingerprint !== control.fingerprint) fail('此控制编号已用于其他操作');
            return { job: visible(current) };
          }
          if (current.controls.length >= 128) fail('此任务控制次数已达上限，请停止任务后重新安排', 409);
        }
        // Even broken storage must stop further execution in this process.
        if (action === 'stop' && storageError) { volatileStops.add(current.id); interruptJob(current.id); revokeDelegations(current); return { job: visible(current), error: storageError, persisted: false }; }
        checkStorage();
        if (action !== 'stop' && ((input.expectedCursor !== undefined && input.expectedCursor !== current.cursor) ||
          (input.expectedAttempt !== undefined && input.expectedAttempt !== (current.steps[current.cursor]?.attempts || 0)))) fail('任务进度已改变，请刷新后重新确认操作', 409);
        if (TERMINAL.has(current.status)) { if (action === 'stop') { revokeDelegations(current); return { job: visible(current) }; } fail('此任务已经结束'); }
        const next = clone(state), job = next.jobs.find(item => item.id === id), step = job.steps[job.cursor];
        if (action === 'stop') job.status = 'stopped';
        else if (action === 'pause') { if (['queued', 'running'].includes(job.status)) job.status = 'paused'; }
        else if (action === 'reconcile') {
          if (!peer || !step || step.status !== 'unknown' || job.scene.steps[job.cursor].hostId === hostId || job.scene.steps[job.cursor].type === 'wait') fail('当前步骤没有待查询的跨电脑回执');
          const result = await peer.reconcile({ step: job.scene.steps[job.cursor], index: job.cursor, attempt: step.attempts, delegations: job.delegations });
          if (result.status === 'succeeded') { step.status = 'succeeded'; step.error = ''; job.cursor++; }
          else if (['failed', 'cancelled'].includes(result.status)) { step.status = 'failed'; step.error = result.error || '目标步骤未完成'; }
          else step.error = result.error || '目标步骤结果尚未确认，未重新执行';
          job.status = job.cursor === job.steps.length ? 'succeeded' : 'interrupted';
        } else {
          if (!ownerActive(owner)) fail('配对已撤销', 401);
          await requirePro(owner);
          if (!ownerActive(owner)) fail('配对已撤销', 401);
          if (['queued', 'running'].includes(job.status)) fail('请先暂停或等待当前步骤结束', 409);
          if (step?.status === 'running') fail('当前步骤尚未返回，请等待或停止任务', 409);
          if (action === 'resume') {
            if (step && ['unknown', 'failed'].includes(step.status)) fail('此步骤可能已经产生效果，请明确选择确认重试或跳过');
          } else {
            if (!step || !['unknown', 'failed'].includes(step.status)) fail('当前步骤不需要重试或跳过');
            if (action === 'retry') {
              if (input.confirmRepeat !== true) fail('此步骤可能已执行，请确认允许重复执行');
              if (step.attempts >= 100) fail('此步骤重试次数已达上限');
              step.status = 'pending'; step.error = '';
            } else { step.status = 'skipped'; job.cursor++; }
          }
          if (peer && job.delegations?.length) {
            const required = job.scene.steps.map((item, index) => ({ index, attempt: job.steps[index].attempts + 1 }))
              .filter(entry => entry.index >= job.cursor && job.scene.steps[entry.index].hostId !== hostId && job.scene.steps[entry.index].type !== 'wait');
            if (required.length) job.delegations = peer.prepare({ jobId: job.id, scene: job.scene, delegations: input.delegations || job.delegations, required });
          }
          job.status = job.cursor === job.steps.length ? 'succeeded' : 'queued';
        }
        job.updatedAt = now();
        if (control) job.controls.push(control);
        await persist(next);
        if (['pause', 'stop'].includes(action)) interruptJob(job.id);
        if (['stopped', 'succeeded'].includes(job.status)) revokeDelegations(job);
        kick();
        return { job: visible(job) };
      });
    },
    revoke(owner) {
      // Close the start/resume gate immediately, including while authorization is awaiting I/O.
      revokedOwners.add(owner);
      return serialize(async () => {
        const next = clone(state); let changed = false;
        for (const job of next.jobs) if (job.owner === owner && !TERMINAL.has(job.status)) { job.status = 'stopped'; job.updatedAt = now(); changed = true; }
        if (changed) {
          for (const job of next.jobs) if (job.owner === owner && job.status === 'stopped') interruptJob(job.id);
          if (!storageError) await persist(next).catch(() => {});
          if (storageError) for (const job of next.jobs) if (job.owner === owner && job.status === 'stopped') volatileStops.add(job.id);
          for (const job of next.jobs) if (job.owner === owner && job.status === 'stopped') revokeDelegations(job);
        }
        return { error: storageError };
      });
    },
    close() {
      closed = true; waitController?.abort();
      return Promise.allSettled([queue, worker, ...cleanupTasks]);
    },
  };
}
