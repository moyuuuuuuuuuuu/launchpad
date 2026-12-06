(function (scope) {
'use strict';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FEATURE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BETA = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.(0|[1-9]\d*)$/;
const FIELDS = ['schema', 'product', 'licenseId', 'subjectId', 'deviceId', 'issuedAt', 'subscriptionUntil', 'trialUntil', 'fallbackFeatureVersion'];
const LEASE_FIELDS = [...FIELDS, 'leaseUntil', 'revision', 'deviceStatus', 'changeReason'];

function time(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    throw new TypeError(`Invalid ${name}`);
  }
  const result = new Date(value);
  if (!Number.isFinite(result.getTime()) || result.toISOString() !== value) throw new TypeError(`Invalid ${name}`);
  return result.getTime();
}

function normalizeClaims(value) {
  const fields = value?.schema === 2 ? LEASE_FIELDS : FIELDS;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.includes(key)) ||
      fields.some(key => !Object.hasOwn(value, key)) || ![1, 2].includes(value.schema) || value.product !== 'launchpad-pro') {
    throw new TypeError('Invalid license schema or product');
  }
  for (const key of ['licenseId', 'subjectId', 'deviceId']) {
    if (typeof value[key] !== 'string' || !ID.test(value[key])) throw new TypeError(`Invalid ${key}`);
  }
  time(value.issuedAt, 'issuedAt');
  for (const key of ['subscriptionUntil', 'trialUntil']) if (value[key] !== null) time(value[key], key);
  if (value.fallbackFeatureVersion !== null &&
      (typeof value.fallbackFeatureVersion !== 'string' || !FEATURE.test(value.fallbackFeatureVersion) ||
       value.fallbackFeatureVersion.split('.').some(part => !Number.isSafeInteger(Number(part))))) {
    throw new TypeError('Invalid fallback feature version');
  }
  if (value.schema === 2) {
    if (!Number.isSafeInteger(value.revision) || value.revision < 1 || !['active', 'revoked'].includes(value.deviceStatus) ||
      !['issued', 'refresh', 'purchase', 'refund', 'seat-release', 'account-disabled'].includes(value.changeReason)) throw new TypeError('Invalid license revision or device state');
    if (value.leaseUntil !== null) {
      const lease = time(value.leaseUntil, 'leaseUntil'), issued = time(value.issuedAt, 'issuedAt');
      if (lease <= issued || lease - issued > 30 * 86400000 ||
        Math.max(...['subscriptionUntil', 'trialUntil'].map(field => value[field] === null ? -Infinity : time(value[field], field))) < lease)
        throw new TypeError('Invalid subscription lease');
    }
  }
  return Object.fromEntries(fields.map(key => [key, value[key]]));
}

function evaluate(claims, keyId, at) {
  const now = time(at, 'verification time');
  if (time(claims.issuedAt, 'issuedAt') > now) throw new Error('License was issued after the verification time');
  const revoked = claims.schema === 2 && claims.deviceStatus === 'revoked';
  const leaseActive = claims.schema === 1 || claims.leaseUntil !== null && now < time(claims.leaseUntil, 'leaseUntil');
  const subscriptionActive = !revoked && leaseActive && claims.subscriptionUntil !== null && now < time(claims.subscriptionUntil, 'subscriptionUntil');
  const trialActive = !revoked && leaseActive && claims.trialUntil !== null && now < time(claims.trialUntil, 'trialUntil');
  const result = Object.freeze({
    claims: Object.freeze(claims), keyId, subscriptionActive, trialActive, revoked,
    access: revoked ? 'revoked' : subscriptionActive ? 'subscription' : trialActive ? 'trial' : claims.fallbackFeatureVersion ? 'fallback' : 'free',
  });
  return result;
}
function allows(result, version) {
  if (typeof version !== 'string' || !(VERSION.test(version)||BETA.test(version)) || version.replace('-beta.','.').split('.').some(part => !Number.isSafeInteger(Number(part)))) throw new TypeError('Invalid release version');
  if (result.revoked) return false;
  if (result.subscriptionActive || result.trialActive) return true;
  // Beta builds need a current signed subscription/lease; fallback applies only to stable releases.
  if (BETA.test(version) || !result.claims.fallbackFeatureVersion) return false;
  const [major, minor] = version.split('.').map(Number), [a, b] = result.claims.fallbackFeatureVersion.split('.').map(Number);
  return major < a || major === a && minor <= b;
}
function parse(token, deviceId, at, decode) {
  if (typeof token !== 'string' || token.length > 16384 || typeof deviceId !== 'string' || !ID.test(deviceId)) throw new TypeError('Invalid license token or device');
  time(at, 'verification time');
  const parts = token.split('.');
  if (parts.length !== 4 || !['lp1','lp2'].includes(parts[0]) || !KEY_ID.test(parts[1])) throw new TypeError('Invalid license token');
  if (decode(parts[3]).length !== 64) throw new TypeError('Invalid license signature size');
  const claims = normalizeClaims(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(decode(parts[2]))));
  if (parts[0] !== 'lp' + claims.schema || claims.deviceId !== deviceId) throw new TypeError('License protocol or device does not match');
  return evaluate(claims, parts[1], at);
}
function assertReplacement(prior, incoming) {
  const a = prior.claims, b = incoming.claims, wasV2 = a.schema === 2, isV2 = b.schema === 2;
  if (wasV2 && !isV2) throw new Error('此设备已使用新版授权，请恢复最新凭据，不能回放旧版授权');
  if (wasV2 && b.revision < a.revision) throw new Error('此凭据早于本机已保存的授权修订，请恢复最新授权');
  const revised = isV2 && (!wasV2 || b.revision > a.revision);
  if (b.subjectId !== a.subjectId && !(wasV2 && revised && prior.revoked)) throw new Error('此设备已有其他账户授权，请先通过授权服务处理账户迁移');
  if (wasV2 && b.revision === a.revision && b.deviceStatus !== a.deviceStatus) throw new Error('同一授权修订的设备状态冲突');
  if (b.issuedAt < a.issuedAt) throw new Error('此凭据早于本机已保存的授权，请恢复最新授权');
  if (!revised && b.issuedAt === a.issuedAt && JSON.stringify(b) !== JSON.stringify(a)) throw new Error('同一签发时间的授权内容冲突');
  const feature = value => value === null ? [-1,-1] : value.split('.').map(Number), old = feature(a.fallbackFeatureVersion), next = feature(b.fallbackFeatureVersion);
  if (!revised && (next[0] < old[0] || next[0] === old[0] && next[1] < old[1])) throw new Error('新凭据未包含已有永久回退权，请恢复完整授权');
}
function createVerifier({verifySignature, decode}) {
  const verified = new WeakSet();
  return {
    async verify(token, deviceId, at) {
      const result = parse(token, deviceId, at, decode);
      if (await verifySignature(token) !== true) throw new Error('Invalid license signature');
      verified.add(result); return result;
    },
    allows(result, version) { if (!verified.has(result)) throw new TypeError('A verified license result is required'); return allows(result,version); },
  };
}
const api = {normalizeClaims,time,evaluate,allows,parse,createVerifier,assertReplacement};
scope.LaunchpadLicenseCore = api; if (typeof module !== 'undefined') module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
