import { readFile, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createHash, createPublicKey, sign, verify } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { privateIPv4 } from './discovery.mjs';
import { validateStep } from './commands.mjs';
import { operationError } from './errors.mjs';
import { createSceneRetirement, retirementKey } from './scene-retirement.mjs';
import { createSceneArchives } from './scene-archives.mjs';

const HEX = /^[a-f0-9]{32}$/, HOST = /^[a-f0-9]{24}$/, OWNER = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_TTL = 4 * 60 * 60 * 1000, MAX_GRANTS = 512, MAX_RECEIPTS = 12000;
const clone = value => structuredClone(value);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function sceneCanonical(value) {
  if (Array.isArray(value)) return '[' + value.map(sceneCanonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + sceneCanonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const digest = value => createHash('sha256').update(sceneCanonical(value)).digest('hex');
const signedBytes = payload => Buffer.from(`launchpad-scene/v1/${payload.kind}\n${sceneCanonical(payload)}`);
export function signSceneEnvelope(payload, privateKey) {
  return { payload, signature: sign('sha256', signedBytes(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url') };
}
export function scenePublicKey(value) {
  try {
    if (!value || value.kty !== 'EC' || value.crv !== 'P-256' || value.d !== undefined ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.x) || !/^[A-Za-z0-9_-]{43}$/.test(value.y)) throw 0;
    const result = { kty: 'EC', crv: 'P-256', x: value.x, y: value.y };
    return createPublicKey({ key: result, format: 'jwk' }).export({ format: 'jwk' });
  } catch { fail('场景电脑身份公钥无效'); }
}
export function verifySceneEnvelope(envelope, publicKey) {
  try {
    if (!envelope?.payload || !['grant', 'request', 'receipt'].includes(envelope.payload.kind) || envelope.payload.version !== 1 ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature)) return false;
    if (Buffer.from(envelope.signature, 'base64url').toString('base64url') !== envelope.signature) return false;
    return verify('sha256', signedBytes(envelope.payload), { key: createPublicKey({ key: scenePublicKey(publicKey), format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(envelope.signature, 'base64url'));
  } catch { return false; }
}
export function scenePeerAddress(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && privateIPv4(url.hostname) && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
  } catch { return false; }
}
function stamp(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value; }
function scope(value) {
  if (!Array.isArray(value) || !value.length || value.length > 30) fail('请明确授权 1–30 个场景步骤');
  const seen = new Set();
  return value.map(entry => {
    if (!Number.isInteger(entry?.index) || entry.index < 0 || entry.index >= 30 || seen.has(entry.index) ||
      !Number.isInteger(entry.attempt) || entry.attempt < 1 || entry.attempt > 100) fail('场景步骤授权范围无效');
    seen.add(entry.index);
    return { index: entry.index, attempt: entry.attempt, step: validateStep(entry.step) };
  }).sort((a, b) => a.index - b.index);
}
function grantPayload(value) {
  if (value?.version !== 1 || value.kind !== 'grant' || !HEX.test(value.id) || !HEX.test(value.jobId) || !HOST.test(value.targetId) ||
    !HOST.test(value.coordinatorId) || value.targetId === value.coordinatorId || typeof value.owner !== 'string' || !OWNER.test(value.owner) ||
    !stamp(value.issuedAt) || !stamp(value.expiresAt) || Date.parse(value.expiresAt) <= Date.parse(value.issuedAt) ||
    Date.parse(value.expiresAt) - Date.parse(value.issuedAt) > MAX_TTL) fail('场景任务委托无效');
  return { version: 1, kind: 'grant', id: value.id, jobId: value.jobId, targetId: value.targetId, coordinatorId: value.coordinatorId,
    coordinatorKey: scenePublicKey(value.coordinatorKey), owner: value.owner, issuedAt: value.issuedAt, expiresAt: value.expiresAt, scope: scope(value.scope) };
}
const receiptKey = (coordinatorId, jobId, index, attempt, coordinatorKeyId) => `${coordinatorId}:${coordinatorKeyId}:${jobId}:${index}:${attempt}`;
const recordKey = record => receiptKey(record.coordinatorId, record.jobId, record.index, record.attempt, record.coordinatorKeyId);

/** Separate trust domain from file mesh. A paired tablet delegates exact operations for one job/attempt. */
export async function createScenePeer({ dataDir, hostId, privateKey, ownerExists, execute, now = Date.now, fetcher = fetch, writeState,
  requestTimeout = 5000, pollInterval = 1000, operationTimeout = 60000, retirement, peerTransport }) {
  if (!HOST.test(hostId)) fail('场景电脑标识无效');
  const publicKey = scenePublicKey(createPublicKey(privateKey).export({ format: 'jwk' }));
  retirement ||= await createSceneRetirement({ dataDir });
  const archives = await createSceneArchives({ dataDir, kind: 'delegations' });
  const filename = path.join(dataDir, 'scene-peer.json');
  let state = { schema: 1, hostId, lastSeenAt: 0, grants: [], receipts: [] }, storageError = '', closed = false, queue = Promise.resolve(), observedAt = 0;
  const active = new Set(), revokedOwners = new Set(), volatileRevocations = new Set(), nonces = new Map(), networkControllers = new Set();
  const ownerActive = owner => !revokedOwners.has(owner) && ownerExists(owner);
  const effectiveNow = () => { observedAt = Math.max(now(), state.lastSeenAt, observedAt); return observedAt; };
  const serialize = task => { const promise = queue.catch(() => {}).then(task); queue = promise; return promise; };
  function checkStorage() { if (closed) fail('控制端正在关闭', 503); if (storageError) fail(storageError, 503); }
  async function atomicWrite(next) {
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    let file;
    try {
      file = await open(temporary, 'wx', 0o600); await file.writeFile(JSON.stringify(next)); await file.sync(); await file.close(); file = null;
      await rename(temporary, filename);
    } finally { await file?.close(); await rm(temporary, { force: true }); }
  }
  async function persist(next) {
    checkStorage();
    next.lastSeenAt = effectiveNow();
    try { await (writeState || atomicWrite)(clone(next)); state = next; }
    catch { storageError = '跨电脑任务记录无法保存，已停止接受新步骤；请保留原文件并检查电脑存储'; fail(storageError, 503); }
  }
  try {
    const text = await readFile(filename, 'utf8');
    if (Buffer.byteLength(text) > 32000000) throw 0;
    const loaded = JSON.parse(text);
    if (loaded?.schema !== 1 || loaded.hostId !== hostId || !Number.isSafeInteger(loaded.lastSeenAt) || loaded.lastSeenAt < 0 ||
      !Array.isArray(loaded.grants) || loaded.grants.length > MAX_GRANTS || !Array.isArray(loaded.receipts) || loaded.receipts.length > MAX_RECEIPTS) throw 0;
    const grantIds = new Set(), requestIds = new Set(), receiptIds = new Set();
    for (const record of loaded.grants) {
      const grant = grantPayload(record.credential?.payload), key = `${grant.owner}:${record.requestId}`;
      if (grant.targetId !== hostId || !verifySceneEnvelope(record.credential, publicKey) ||
        !HEX.test(record.requestId) || !/^[a-f0-9]{64}$/.test(record.fingerprint) || typeof record.revoked !== 'boolean' ||
        grantIds.has(grant.id) || requestIds.has(key)) throw 0;
      grantIds.add(grant.id); requestIds.add(key);
    }
    for (const record of loaded.receipts) {
      if (!HOST.test(record.coordinatorId) || !/^[a-f0-9]{64}$/.test(record.coordinatorKeyId) || !HEX.test(record.jobId) || !Number.isInteger(record.index) || record.index < 0 || record.index >= 30 ||
        !Number.isInteger(record.attempt) || record.attempt < 1 || record.attempt > 100 || !/^[a-f0-9]{64}$/.test(record.fingerprint) ||
        !['running', 'succeeded', 'failed', 'unknown', 'cancelled'].includes(record.status) || typeof record.error !== 'string' || record.error.length > 240 ||
        !stamp(record.updatedAt) || receiptIds.has(recordKey(record))) throw 0;
      receiptIds.add(recordKey(record));
    }
    state = loaded;
    let changed = false;
    for (const record of state.receipts) if (record.status === 'running') { record.status = 'unknown'; changed = true; }
    if (changed) await persist(state);
  } catch (error) { if (error?.code !== 'ENOENT') storageError ||= '跨电脑任务记录无法读取，原文件已保留；跨电脑执行已停用'; }
  const receipt = record => record ? { status: storageError && record.status === 'running' ? 'unknown' : record.status, error: record.error, updatedAt: record.updatedAt } : { status: 'none', error: '', updatedAt: null };
  const groupKey = grant => retirementKey('peer-job', grant.coordinatorId, digest(grant.coordinatorKey), grant.jobId);
  function prepare({ jobId, scene, delegations = [], required, allowExpired = false }) {
    if (!HEX.test(jobId) || !Array.isArray(delegations) || delegations.length > 30) fail('跨电脑任务参数无效');
    const ids = new Set(), result = delegations.map(value => {
      const key = scenePublicKey(value?.publicKey), grant = grantPayload(value?.credential?.payload);
      if (!scenePeerAddress(value.address) || !verifySceneEnvelope(value.credential, key) || sceneCanonical(grant) !== sceneCanonical(value.credential.payload) || grant.jobId !== jobId || grant.targetId === hostId ||
        grant.coordinatorId !== hostId || sceneCanonical(grant.coordinatorKey) !== sceneCanonical(publicKey) || ids.has(grant.targetId)) fail('场景委托与接管电脑或任务不一致');
      if (!allowExpired && (Date.parse(grant.issuedAt) > effectiveNow() + 60000 || Date.parse(grant.expiresAt) <= effectiveNow())) fail('场景委托尚未生效或已过期，请在目标电脑重新授权');
      for (const entry of grant.scope) {
        const step = scene.steps[entry.index];
        if (!step || step.hostId !== grant.targetId || step.type === 'wait' || digest(validateStep(step)) !== digest(entry.step)) fail('场景委托包含不匹配的步骤');
      }
      ids.add(grant.targetId);
      if(value.httpsRequired!==undefined&&typeof value.httpsRequired!=='boolean')fail('场景电脑连接要求无效');
      const target={id:grant.targetId,address:value.address,publicKey:key,httpsRequired:value.httpsRequired===true};
      if(!allowExpired&&peerTransport)peerTransport.resolve(target);
      return { address: new URL(value.address).origin, publicKey: key, credential: { payload: grant, signature: value.credential.signature },...(value.httpsRequired===true?{httpsRequired:true}:{}) };
    });
    const needed = required || scene.steps.map((step, index) => ({ index, attempt: 1 })).filter(entry => scene.steps[entry.index].hostId !== hostId && scene.steps[entry.index].type !== 'wait');
    for (const entry of needed) {
      const step = scene.steps[entry.index];
      if (step.hostId === hostId || step.type === 'wait') continue;
      const grant = result.find(value => value.credential.payload.targetId === step.hostId)?.credential.payload;
      if (!grant?.scope.some(item => item.index === entry.index && item.attempt === entry.attempt)) fail('目标电脑未授权此次步骤尝试，请重新确认任务范围');
    }
    return result;
  }
  async function remote(delegation, op, index, attempt, signal) {
    if (closed) throw Object.assign(new Error('控制端正在关闭'), { outcomeUnknown: true });
    const grant = delegation.credential.payload;
    const payload = { version: 1, kind: 'request', from: hostId, to: grant.targetId, grantId: grant.id, jobId: grant.jobId,
      op, nonce: randomBytes(16).toString('hex'), at: effectiveNow(), ...(op === 'revoke' ? {} : { index, attempt }) };
    const controller = new AbortController(); networkControllers.add(controller);
    try {
      const peer={id:grant.targetId,address:delegation.address,publicKey:delegation.publicKey,httpsRequired:delegation.httpsRequired===true};
      const send=(address,init)=>peerTransport?peerTransport.request(peer,address,init,{legacyFetch:fetcher,maximumResponseBytes:32768}):fetcher(address,init);
      const response = await send(delegation.address + '/api/scene-peer', { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(signSceneEnvelope(payload, privateKey)),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(requestTimeout), ...(signal ? [signal] : [])]) });
      const chunks = []; let length = 0;
      if (response.body) for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 32768) throw new Error('目标电脑回执过大');
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const envelope = JSON.parse(text), result = envelope.payload;
      if (!response.ok || !verifySceneEnvelope(envelope, delegation.publicKey) || result.kind !== 'receipt' || result.from !== grant.targetId ||
        result.to !== hostId || result.request !== payload.nonce || result.jobId !== grant.jobId || result.grantId !== grant.id ||
        !result.result || !['none', 'running', 'succeeded', 'failed', 'unknown', 'cancelled', 'revoked'].includes(result.result.status) ||
        typeof result.result.error !== 'string' || result.result.error.length > 240) throw new Error('目标电脑回执无法验证');
      return result.result;
    } finally { networkControllers.delete(controller); }
  }
  async function executeRemote({ jobId, index, attempt, step, delegations, signal }) {
    const delegation = delegations.find(value => value.credential.payload.targetId === step.hostId);
    if (!delegation || delegation.credential.payload.jobId !== jobId) throw Object.assign(new Error('步骤缺少目标电脑委托'), { outcomeUnknown: true });
    const started = Date.now(); let result, sent = false;
    while (Date.now() - started < operationTimeout) {
      if (signal?.aborted || closed) break;
      try {
        result = await remote(delegation, sent ? 'status' : 'execute', index, attempt, signal); sent = true;
        if (result.status === 'none') { result = await remote(delegation, 'execute', index, attempt, signal); }
        if (result.status === 'succeeded') return { ok: true };
        if (['failed', 'cancelled'].includes(result.status)) throw Object.assign(new Error(result.error || '目标电脑未完成步骤'), { confirmedRemoteFailure: true });
        if (result.status === 'unknown') break;
      } catch (error) {
        if (error.confirmedRemoteFailure) throw error;
        // A lost response is followed by a read; repeated executes share a durable attempt key.
        sent = true;
      }
      try { await delay(pollInterval, undefined, signal ? { signal } : undefined); } catch { break; }
    }
    throw Object.assign(new Error(result?.error || '目标步骤结果尚未确认，请查询回执后再决定重试或跳过'), { outcomeUnknown: true });
  }
  const publicGrant = record => ({ credential: clone(record.credential), revoked: record.revoked || volatileRevocations.has(record.credential.payload.id) });
  async function perform(key, grantId, owner, step) {
    const allowed = await serialize(async () => {
      if (closed || storageError) return false;
      const grant = state.grants.find(item => item.credential.payload.id === grantId);
      if (!grant || grant.revoked || volatileRevocations.has(grantId) || !ownerActive(owner) || Date.parse(grant.credential.payload.expiresAt) <= effectiveNow()) {
        const next = clone(state), entry = next.receipts.find(item => recordKey(item) === key);
        entry.status = 'cancelled'; entry.error = '任务委托已撤销或过期，未执行此步骤'; entry.updatedAt = new Date(effectiveNow()).toISOString();
        await persist(next); return false;
      }
      return true;
    });
    if (!allowed || closed || storageError) return;
    let error = '';
    try { await execute(owner, { key: 'peer-' + digest(key), step }, '跨电脑场景'); }
    catch (cause) { error = operationError(cause, step.type === 'launch' ? 'launch' : ''); }
    if (closed || storageError) return;
    await serialize(async () => {
      if (closed || storageError) return;
      const next = clone(state), entry = next.receipts.find(item => recordKey(item) === key);
      entry.status = error ? 'failed' : 'succeeded'; entry.error = error; entry.updatedAt = new Date(effectiveNow()).toISOString();
      await persist(next);
    });
  }
  return {
    publicKey, prepare, executeRemote,
    async reconcile({ step, index, attempt, delegations, signal }) {
      const delegation = delegations.find(value => value.credential.payload.targetId === step.hostId);
      if (!delegation) fail('步骤缺少目标电脑委托');
      return remote(delegation, 'status', index, attempt, signal);
    },
    async stopDelegations(delegations = []) {
      const results = await Promise.allSettled(delegations.map(value => remote(value, 'revoke')));
      return { revoked: delegations.filter((_, index) => results[index].status === 'fulfilled').map(value => value.credential.payload.targetId),
        pending: delegations.filter((_, index) => results[index].status === 'rejected').map(value => value.credential.payload.targetId) };
    },
    list(owner) { return { grants: state.grants.filter(item => item.credential.payload.owner === owner).map(publicGrant), error: storageError || retirement.summary().error }; },
    summary(owner) {
      const groups = new Map(), running = new Set(state.receipts.filter(value => value.status === 'running').map(value => retirementKey('peer-job', value.coordinatorId, value.coordinatorKeyId, value.jobId)));
      for (const record of state.grants) { const key = groupKey(record.credential.payload); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(record); }
      return { groups: [...groups].filter(([, values]) => values.some(value => value.credential.payload.owner === owner)).map(([key, values]) => ({
        id: values.find(value => value.credential.payload.owner === owner).credential.payload.id, jobId: values[0].credential.payload.jobId,
        coordinatorId: values[0].credential.payload.coordinatorId, owned: values.every(value => value.credential.payload.owner === owner),
        revoked: values.every(value => value.revoked), expired: values.every(value => Date.parse(value.credential.payload.expiresAt) <= effectiveNow()), running: running.has(key),
      })), error: storageError || retirement.summary().error };
    },
    listArchives: (owner, before) => archives.list(owner, before),
    getArchive: (owner, id) => archives.get(owner, id),
    archive(owner, input) {
      return serialize(async () => {
        checkStorage(); retirement.assertHealthy();
        if (!input || !HEX.test(input.requestId) || !Array.isArray(input.ids) || !input.ids.length || input.ids.length > 10 || input.ids.some(id => !HEX.test(id)) || new Set(input.ids).size !== input.ids.length) fail('请选择 1–10 个已撤销的任务范围归档');
        const ids = input.ids.slice().sort(); let record = await archives.find(owner, input.requestId, ids);
        if (!record) {
          const selected = ids.map(id => state.grants.find(value => value.credential.payload.id === id && value.credential.payload.owner === owner));
          if (selected.some(value => !value)) fail('任务范围不存在或不属于此设备', 404);
          const groups = new Set(selected.map(value => groupKey(value.credential.payload)));
          const grants = state.grants.filter(value => groups.has(groupKey(value.credential.payload)));
          if (grants.some(value => value.credential.payload.owner !== owner || !value.revoked)) fail('同一任务仍有其他所有者或未撤销范围，请先结束并撤销任务');
          const records = state.receipts.filter(value => groups.has(retirementKey('peer-job', value.coordinatorId, value.coordinatorKeyId, value.jobId)));
          if (records.some(value => value.status === 'running')) fail('目标步骤尚未返回，请稍后归档');
          const items = [...groups].map(key => {
            const matching = grants.filter(value => groupKey(value.credential.payload) === key), first = matching[0].credential.payload;
            const scopes = new Map();
            for (const value of matching) for (const step of value.credential.payload.scope) {
              const scopeKey = digest({ index: step.index, step: step.step });
              if (!scopes.has(scopeKey)) scopes.set(scopeKey, { index: step.index, step: step.step, attempts: [] });
              const attempts = scopes.get(scopeKey).attempts; if (!attempts.includes(step.attempt)) attempts.push(step.attempt);
            }
            return { jobId: first.jobId, coordinatorId: first.coordinatorId, scope: [...scopes.values()],
              receipts: records.filter(value => retirementKey('peer-job', value.coordinatorId, value.coordinatorKeyId, value.jobId) === key).map(({ index, attempt, status, error, updatedAt }) => ({ index, attempt, status, error, updatedAt })) };
          });
          record = await archives.save(owner, input.requestId, ids, items, [...groups, ...grants.map(value => retirementKey('peer-request', owner, value.requestId))]);
        }
        const preserved = new Set(record.retirementKeys);
        const currentGrants = state.grants.filter(value => preserved.has(groupKey(value.credential.payload)));
        if (currentGrants.some(value => value.credential.payload.owner !== owner || !value.revoked)) fail('任务范围在上次归档后改变，请先结束并撤销任务后重新选择归档');
        if (currentGrants.some(value => !preserved.has(retirementKey('peer-request', owner, value.requestId)))) fail('任务范围在上次归档后增加，请使用新的归档请求保存完整记录');
        if (state.receipts.some(value => value.status === 'running' && preserved.has(retirementKey('peer-job', value.coordinatorId, value.coordinatorKeyId, value.jobId)))) fail('目标步骤尚未返回，请稍后归档');
        await retirement.retire(record.retirementKeys);
        const keys = new Set(record.retirementKeys), next = clone(state);
        next.grants = next.grants.filter(value => !keys.has(groupKey(value.credential.payload)));
        next.receipts = next.receipts.filter(value => !keys.has(retirementKey('peer-job', value.coordinatorId, value.coordinatorKeyId, value.jobId)));
        await persist(next);
        return { archived: record.items.length, archiveId: input.requestId };
      });
    },
    issue(owner, input) {
      return serialize(async () => {
        checkStorage();
        if (!ownerActive(owner)) fail('配对已撤销', 401);
        if (!HEX.test(input?.requestId) || !HEX.test(input.jobId) || !HOST.test(input.coordinatorId) || input.coordinatorId === hostId ||
          !stamp(input.expiresAt)) fail('任务委托请求无效');
        const coordinatorKey = scenePublicKey(input.coordinatorKey), steps = scope(input.scope);
        const fingerprint = digest({ jobId: input.jobId, coordinatorId: input.coordinatorId, coordinatorKey, expiresAt: input.expiresAt, scope: steps });
        const existing = state.grants.find(item => item.credential.payload.owner === owner && item.requestId === input.requestId);
        if (existing) { if (existing.fingerprint !== fingerprint) fail('此委托请求编号已用于其他范围'); return publicGrant(existing); }
        retirement.assertHealthy();
        if (retirement.has(retirementKey('peer-request', owner, input.requestId)) || retirement.has(retirementKey('peer-job', input.coordinatorId, digest(coordinatorKey), input.jobId))) fail('此任务范围已归档，不再签发执行；请创建新任务', 409);
        const at = effectiveNow();
        if (Date.parse(input.expiresAt) <= at || Date.parse(input.expiresAt) - at > MAX_TTL) fail('任务委托有效期须在未来四小时内');
        if (state.grants.length >= MAX_GRANTS) fail('任务委托记录已达上限，请整理任务历史', 409);
        const payload = { version: 1, kind: 'grant', id: randomBytes(16).toString('hex'), jobId: input.jobId, targetId: hostId,
          coordinatorId: input.coordinatorId, coordinatorKey, owner, issuedAt: new Date(at).toISOString(), expiresAt: input.expiresAt, scope: steps };
        const record = { credential: signSceneEnvelope(payload, privateKey), requestId: input.requestId, fingerprint, revoked: false };
        await persist({ ...state, grants: [...state.grants, record] });
        return publicGrant(record);
      });
    },
    revoke(owner, id) {
      if (id === undefined) revokedOwners.add(owner);
      return serialize(async () => {
        const selected = id === undefined ? null : state.grants.find(item => item.credential.payload.owner === owner && item.credential.payload.id === id)?.credential.payload;
        if (id !== undefined && !selected) fail('任务委托不存在', 404);
        const records = state.grants.filter(item => {
          const grant = item.credential.payload;
          return grant.owner === owner && (!selected || (grant.jobId === selected.jobId && grant.coordinatorId === selected.coordinatorId && digest(grant.coordinatorKey) === digest(selected.coordinatorKey)));
        });
        for (const record of records) volatileRevocations.add(record.credential.payload.id);
        if (records.some(record => !record.revoked) && !closed && !storageError) {
          const next = clone(state);
          for (const record of next.grants) if (volatileRevocations.has(record.credential.payload.id)) record.revoked = true;
          await persist(next).catch(() => {});
        }
        return { ok: true, persisted: !storageError, error: storageError };
      });
    },
    async handle(envelope) {
      const message = envelope?.payload;
      if (message?.version !== 1 || message.kind !== 'request' || message.to !== hostId || !HOST.test(message.from) || !HEX.test(message.grantId) ||
        !HEX.test(message.jobId) || !HEX.test(message.nonce) || !Number.isSafeInteger(message.at) || Math.abs(effectiveNow() - message.at) > 60000 ||
        !['execute', 'status', 'revoke'].includes(message.op)) fail('场景电脑请求无效', 403);
      const record = state.grants.find(item => item.credential.payload.id === message.grantId), grant = record?.credential.payload;
      if (!grant || grant.jobId !== message.jobId || grant.coordinatorId !== message.from || !verifySceneEnvelope(envelope, grant.coordinatorKey)) fail('未授权的场景电脑或签名无效', 403);
      for (const [key, at] of nonces) if (effectiveNow() - at > 120000) nonces.delete(key);
      const nonceKey = message.from + ':' + message.nonce;
      if (nonces.has(nonceKey) || nonces.size >= 20000) fail('重复的场景请求或请求过于频繁', 409);
      nonces.set(nonceKey, effectiveNow());
      const result = await serialize(async () => {
        if (message.op === 'revoke') {
          const matches = item => item.credential.payload.jobId === grant.jobId && item.credential.payload.coordinatorId === grant.coordinatorId && digest(item.credential.payload.coordinatorKey) === digest(grant.coordinatorKey);
          for (const item of state.grants.filter(matches)) volatileRevocations.add(item.credential.payload.id);
          if (state.grants.some(item => matches(item) && !item.revoked) && !closed && !storageError) {
            const next = clone(state); for (const item of next.grants.filter(matches)) item.revoked = true;
            await persist(next);
          }
          if (storageError) fail(storageError, 503);
          return { status: 'revoked', error: '' };
        }
        const entry = grant.scope.find(item => item.index === message.index && item.attempt === message.attempt);
        if (!entry) fail('此步骤尝试不在任务委托范围内', 403);
        const coordinatorKeyId = digest(grant.coordinatorKey), key = receiptKey(message.from, message.jobId, entry.index, entry.attempt, coordinatorKeyId);
        const existing = state.receipts.find(item => recordKey(item) === key);
        if (existing && existing.fingerprint !== digest(entry.step)) fail('同一次步骤尝试内容冲突', 409);
        if (existing || message.op === 'status') return receipt(existing);
        checkStorage();
        retirement.assertHealthy();
        if (retirement.has(groupKey(grant))) fail('此任务范围已归档，不会重新执行', 409);
        const current = state.grants.find(item => item.credential.payload.id === grant.id);
        if (Date.parse(grant.expiresAt) <= effectiveNow() && !current.revoked) {
          const next = clone(state); next.grants.find(item => item.credential.payload.id === grant.id).revoked = true;
          await persist(next);
        }
        if (current.revoked || volatileRevocations.has(grant.id) || !ownerActive(grant.owner) || Date.parse(grant.expiresAt) <= effectiveNow()) fail('任务委托已撤销或过期', 403);
        if (active.size >= 4 || state.receipts.length >= MAX_RECEIPTS) fail('目标电脑任务容量已达上限', 409);
        const intent = { coordinatorId: message.from, coordinatorKeyId, jobId: message.jobId, index: entry.index, attempt: entry.attempt,
          fingerprint: digest(entry.step), status: 'running', error: '', updatedAt: new Date(effectiveNow()).toISOString() };
        await persist({ ...state, receipts: [...state.receipts, intent] });
        const task = perform(key, grant.id, grant.owner, entry.step).catch(() => {}).finally(() => active.delete(task));
        active.add(task);
        return receipt(intent);
      });
      return signSceneEnvelope({ version: 1, kind: 'receipt', from: hostId, to: message.from, jobId: message.jobId, grantId: grant.id, request: message.nonce, result }, privateKey);
    },
    close() { closed = true; for (const controller of networkControllers) controller.abort(); return Promise.allSettled([queue, ...active]); },
  };
}
