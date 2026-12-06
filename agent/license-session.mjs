import { randomBytes, createHash } from 'node:crypto';
import { deviceKey, deviceId, verifyDeviceProof } from './device-proof.mjs';

const TTL = 15 * 60000, LIMIT = 512;
const fail = (message, code = 'PRO_PROOF_INVALID') => { throw Object.assign(new Error(message), { status: 403, code }); };
export const requestBodyHash = text => createHash('sha256').update(text, 'utf8').digest('hex');
export function proRoute(method, route, input) {
  return method === 'GET' && route === '/api/license' || method === 'POST' &&
    (['/api/scene-jobs', '/api/scene-grants'].includes(route) || /^\/api\/scene-jobs\/[a-f0-9]{32}$/.test(route) && ['resume','retry','skip'].includes(input?.action));
}
export function createLicenseSessions({ hostId, now = Date.now }) {
  const challenges = new Map(), sessions = new Map();
  function time() {
    const at = now();
    for (const [id, row] of challenges) if (row.expires <= at) challenges.delete(id);
    for (const [id, row] of sessions) if (row.expires <= at) sessions.delete(id);
    return at;
  }
  return {
    challenge(owner, controllerId, input) {
      const at = time(), key = deviceKey(input.publicKey);
      if (!controllerId || deviceId(key) !== controllerId) fail('设备身份与此配对授权不匹配');
      if (challenges.size >= 256 || [...challenges.values()].filter(row => row.owner === owner).length >= 4) fail('设备会话请求过多，请稍后重试');
      const id = 'session-proof_' + randomBytes(16).toString('hex');
      const payload = { schema: 1, purpose: 'launchpad-license-session', issuer: hostId, id, action: 'connect', deviceId: controllerId, pairingId: owner,
        nonce: randomBytes(32).toString('base64url'), expiresAt: new Date(at + 300000).toISOString() };
      challenges.set(id, { owner, controllerId, key, payload, expires: at + 300000, attempts: 0 }); return payload;
    },
    connect(owner, controllerId, input) {
      const at = time(), row = challenges.get(input.challengeId);
      if (!row || row.owner !== owner || row.controllerId !== controllerId) fail('设备会话挑战已失效，请重新验证', 'PRO_SESSION_REQUIRED');
      if (++row.attempts >= 5) challenges.delete(input.challengeId);
      if (!verifyDeviceProof(row.payload, row.key, input.signature)) fail('设备会话签名无效');
      challenges.delete(input.challengeId);
      const old = [...sessions].filter(([,value]) => value.owner === owner).sort((a,b) => a[1].expires - b[1].expires);
      // Allow an in-flight request from another view while renewing; never expose a bearer secret.
      while (old.length >= 2) sessions.delete(old.shift()[0]);
      if (sessions.size >= 256) fail('设备会话容量已满，请稍后重试');
      const sessionId = 'session_' + randomBytes(16).toString('hex'), expires = at + TTL;
      sessions.set(sessionId, { owner, controllerId, key: row.key, expires, used: new Set() });
      return { sessionId, deviceId: controllerId, pairingId: owner, issuer: hostId, expiresAt: new Date(expires).toISOString(), serverTime: new Date(at).toISOString(), requestLimit: LIMIT };
    },
    authorize(owner, controllerId, request, proof) {
      const at = time(), payload = proof?.payload, row = sessions.get(payload?.sessionId);
      if (!row || row.owner !== owner || row.controllerId !== controllerId || row.used.size >= LIMIT) fail('设备会话已过期，请重新验证后再操作', 'PRO_SESSION_REQUIRED');
      const fields = ['schema','purpose','issuer','sessionId','deviceId','pairingId','method','route','bodyHash','nonce','expiresAt'];
      if (!payload || Object.keys(payload).length !== fields.length || fields.some(key => !Object.hasOwn(payload,key)) || payload.schema !== 1 ||
        payload.purpose !== 'launchpad-license-request' || payload.issuer !== hostId || payload.deviceId !== controllerId || payload.pairingId !== owner ||
        payload.method !== request.method || payload.route !== request.route || payload.bodyHash !== requestBodyHash(request.body) ||
        !/^[A-Za-z0-9_-]{43}$/.test(payload.nonce || '') || typeof payload.expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(payload.expiresAt) ||
        !(Date.parse(payload.expiresAt) > at && Date.parse(payload.expiresAt) <= Math.min(row.expires, at + 90000)) || !verifyDeviceProof(payload, row.key, proof.signature)) fail('Pro 请求的设备证明无效或内容已改变');
      if (row.used.has(payload.nonce)) fail('此设备请求已经接收，不会再次执行；请查询原操作结果', 'PRO_REQUEST_REPLAY');
      row.used.add(payload.nonce); return true;
    },
    revoke(owner) { for (const [id,row] of challenges) if (row.owner === owner) challenges.delete(id); for (const [id,row] of sessions) if (row.owner === owner) sessions.delete(id); },
    revokeDevice(controllerId) { const owners = new Set([...challenges.values(),...sessions.values()].filter(row => row.controllerId === controllerId).map(row => row.owner)); for (const owner of owners) this.revoke(owner); },
  };
}
