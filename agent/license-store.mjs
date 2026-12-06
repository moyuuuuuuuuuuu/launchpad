import Core from '../web/license-core.js';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { verifyLicense, licenseAllowsVersion } from './license-credentials.mjs';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/;
const MAX_DEVICES = 256; // Local cache bound; the issuer enforces account seats.

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) throw new Error('授权时间无效');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) throw new Error('授权时间无效');
  return date.getTime();
}

/** Local verification/cache only. This never creates a trial or proves payment. */
export async function createLicenseStore({ dataDir, publicKeys = {}, version, now = () => new Date().toISOString() }) {
  const filename = path.join(dataDir, 'licenses.json');
  let state = { schema: 1, lastSeenAt: null, devices: [] }, storageError = '';
  const configured = Object.keys(publicKeys).length > 0;
  try {
    const text = await readFile(filename, 'utf8');
    if (Buffer.byteLength(text) > 4400000) throw new Error('授权缓存过大');
    const loaded = JSON.parse(text);
    if (loaded?.schema !== 1 || !Array.isArray(loaded.devices) || loaded.devices.length > MAX_DEVICES) throw new Error('授权缓存格式无效');
    if (loaded.lastSeenAt !== null) timestamp(loaded.lastSeenAt);
    const seen = new Set();
    for (const record of loaded.devices) {
      if (typeof record?.deviceId !== 'string' || !ID.test(record.deviceId) || seen.has(record.deviceId) || typeof record.token !== 'string' || record.token.length > 16384) throw new Error('授权设备记录无效');
      seen.add(record.deviceId);
    }
    state = loaded;
  } catch (error) {
    if (error.code !== 'ENOENT') storageError = '本机授权缓存无法读取，原文件已保留；请恢复授权或联系支持';
  }
  let queue = Promise.resolve();
  const serialize = task => {
    const operation = queue.catch(() => {}).then(task);
    queue = operation;
    return operation;
  };
  function effectiveTime() {
    return new Date(Math.max(timestamp(now()), state.lastSeenAt === null ? -Infinity : timestamp(state.lastSeenAt))).toISOString();
  }
  async function persist(next) {
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
      await rename(temporary, filename);
      state = next;
    } finally { await rm(temporary, { force: true }); }
  }
  function snapshot(deviceId, at) {
    const base = { configured, version, canUsePro: false, access: 'free', subscriptionUntil: null,
      trialUntil: null, fallbackFeatureVersion: null, licenseId: null, subjectId: null, leaseUntil: null, revision: null, deviceStatus: null, credentialSchema: null, error: storageError };
    if (storageError || !configured || !deviceId) return base;
    const record = state.devices.find(item => item.deviceId === deviceId);
    if (!record) return base;
    try {
      const verified = verifyLicense({ token: record.token, publicKeys, deviceId, at });
      return { ...base, access: verified.access,
        canUsePro: RELEASE.test(version) && licenseAllowsVersion(verified, version),
        subscriptionUntil: verified.claims.subscriptionUntil, trialUntil: verified.claims.trialUntil,
        fallbackFeatureVersion: verified.claims.fallbackFeatureVersion, licenseId: verified.claims.licenseId, subjectId: verified.claims.subjectId,
        leaseUntil: verified.claims.leaseUntil || null, revision: verified.claims.revision || null, deviceStatus: verified.claims.deviceStatus || null, credentialSchema: verified.claims.schema };
    } catch {
      return { ...base, error: '授权凭据校验失败；请检查系统时间或恢复授权' };
    }
  }
  return {
    flush() { return queue.catch(() => {}); },
    status(deviceId) {
      return serialize(async () => {
        const at = effectiveTime();
        const result = snapshot(deviceId, at);
        // A persisted clock floor limits accidental clock rollback across restarts.
        // It is not tamper-proof against someone editing their own app data.
        if (!storageError && state.devices.length && at !== state.lastSeenAt) await persist({ ...state, lastSeenAt: at });
        return result;
      });
    },
    activate(deviceId, token) {
      return serialize(async () => {
        if (storageError) throw new Error(storageError);
        if (!configured) throw new Error('正式授权尚未开放，请稍后再试');
        if (typeof deviceId !== 'string' || !ID.test(deviceId)) throw new Error('控制设备标识无效');
        const at = effectiveTime();
        const incoming = verifyLicense({ token, publicKeys, deviceId, at });
        const previous = state.devices.find(item => item.deviceId === deviceId);
        if (previous) {
          let prior;
          try { prior = verifyLicense({ token: previous.token, publicKeys, deviceId, at }); } catch { /* A valid reissued credential can recover an invalid cache. */ }
          if (prior) {
            Core.assertReplacement(prior,incoming);
          }
        } else if (state.devices.length >= MAX_DEVICES) throw new Error('本机授权缓存数量已达上限，请联系支持');
        await persist({ ...state, lastSeenAt: at, devices: [...state.devices.filter(item => item.deviceId !== deviceId), { deviceId, token }] });
        return snapshot(deviceId, at);
      });
    },
  };
}
